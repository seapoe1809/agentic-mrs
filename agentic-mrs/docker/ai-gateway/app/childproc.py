# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""Run an untrusted-input CLI (poppler) as a limited child, safely from a threaded server (SEC-1788).

No pre-exec hook (subprocess preexec_fn is documented as unsafe with threads): the resource limits are set by a tiny wrapper interpreter
(`python -I -S -c ...`) that then exec()s the tool, so the limits apply to the tool itself. The child gets its own
session (process group, killed as a whole on timeout / overflow), stdin and stdout pipes only, stderr discarded, a
minimal env and cwd /. stdout is read with a byte cap: past `max_out` bytes the child is killed (the parent never holds
more than max_out + one chunk). Data goes to the child on a PIPE only, never to a file.
"""
import os
import shutil
import signal
import subprocess
import sys
import threading

# Runs in the child before exec: argv[1] = cpu seconds, argv[2] = address-space bytes, argv[3:] = the tool + args.
# RLIMIT_AS is not settable on macOS (ValueError): skipped there, the CPU / FSIZE / time / output caps still apply.
_WRAPPER = (
    "import os, resource, signal, sys\n"
    "for s in ('SIGPIPE', 'SIGXFSZ'):\n"   # Python ignores these at startup; give the tool the default (die) back
    "    if hasattr(signal, s):\n"
    "        signal.signal(getattr(signal, s), signal.SIG_DFL)\n"
    "cpu, mem = int(sys.argv[1]), int(sys.argv[2])\n"
    "resource.setrlimit(resource.RLIMIT_CPU, (cpu, cpu))\n"
    "try:\n"
    "    resource.setrlimit(resource.RLIMIT_AS, (mem, mem))\n"
    "except (ValueError, OSError):\n"
    "    if sys.platform != 'darwin':\n"
    "        raise\n"
    "resource.setrlimit(resource.RLIMIT_FSIZE, (0, 0))\n"   # the child may not write any file
    "resource.setrlimit(resource.RLIMIT_CORE, (0, 0))\n"
    "try:\n"
    "    os.execv(sys.argv[3], sys.argv[3:])\n"
    "except OSError:\n"
    "    os._exit(127)\n"
)

CHUNK = 65536
# stderr of every child: one /dev/null descriptor opened at import (no per-call open, the child's messages are dropped)
_DEVNULL = os.open(os.devnull, os.O_WRONLY)


class Timeout(Exception):
    pass


class TooLarge(Exception):
    pass


def _kill(proc):
    if proc.returncode is not None:  # already reaped: its pid / group id may belong to someone else now
        return
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except (ProcessLookupError, PermissionError):
        pass


def _feed(proc, data):
    try:
        proc.stdin.write(data)  # a PIPE to the child, not a file
    except (BrokenPipeError, OSError, ValueError):
        pass  # the child stopped reading (bad input / killed): its exit code decides
    finally:
        try:
            proc.stdin.close()
        except (BrokenPipeError, OSError):
            pass


def run(cmd, data, *, cpu_s, memory_bytes, timeout_s, max_out, env, cwd="/"):
    """-> (returncode, stdout bytes). Raises OSError (tool not found), Timeout, TooLarge."""
    tool = shutil.which(cmd[0], path=env.get("PATH")) if os.sep not in cmd[0] else cmd[0]
    if not tool or not os.access(tool, os.X_OK):
        raise FileNotFoundError(cmd[0])
    argv = [sys.executable, "-I", "-S", "-c", _WRAPPER, str(int(cpu_s)), str(int(memory_bytes)), tool, *cmd[1:]]
    proc = subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=_DEVNULL,
                            env=env, cwd=cwd, close_fds=True, start_new_session=True)
    fired = threading.Event()

    def on_timeout():
        fired.set()
        _kill(proc)
    timer = threading.Timer(timeout_s, on_timeout)
    timer.daemon = True
    feeder = threading.Thread(target=_feed, args=(proc, data), daemon=True)
    timer.start()
    feeder.start()
    out, size, over = [], 0, False
    try:
        while True:
            chunk = proc.stdout.read1(CHUNK) if hasattr(proc.stdout, "read1") else proc.stdout.read(CHUNK)
            if not chunk:
                break
            size += len(chunk)
            if size > max_out:
                over = True
                _kill(proc)
                break
            out.append(chunk)
        proc.wait()
    finally:
        timer.cancel()
        proc.stdout.close()
        if proc.poll() is None:
            _kill(proc)
            proc.wait()
        feeder.join(1)
    if over:
        raise TooLarge(cmd[0])
    if fired.is_set():
        raise Timeout(cmd[0])
    if proc.returncode == 127:
        raise FileNotFoundError(cmd[0])
    return proc.returncode, b"".join(out)
