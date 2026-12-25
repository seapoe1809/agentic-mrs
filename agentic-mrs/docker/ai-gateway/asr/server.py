# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""Local speech recogniser for ai-gateway /v1/transcribe (BUG-0395): faster-whisper behind the OpenAI-compatible
`POST /v1/audio/transcriptions` (multipart: file, model, prompt, language, temperature, response_format), the same API
whisper.cpp's server, speaches and LocalAI expose, so any of them can replace this file by changing
config.yaml providers.asr.endpoint / path only.

A dedicated ASR decodes acoustics into words; unlike an audio LLM (MedGemma, BUG-0395) it does not continue or answer
the text. Runs OFFLINE: the model is loaded from providers.asr.server.model_dir with local_files_only (downloaded once
by `make asr-setup`); HF_HUB_OFFLINE=1 is set before huggingface_hub is imported.

Binds to 127.0.0.1 only (the gateway is the only client). Audio is held in memory and never written or logged.
Usage (venv from `make asr-setup`): python -m asr.server [--download]   (cwd docker/ai-gateway)
"""
import email.parser
import email.policy
import io
import json
import os
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import yaml

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
MAX_BODY = 8 * 1024 * 1024


def log(**fields):
    sys.stdout.write(json.dumps({"ts": round(time.time(), 3), "svc": "asr", **fields}) + "\n")
    sys.stdout.flush()


def load_settings(path=None):
    path = path or os.environ.get("AI_GATEWAY_CONFIG") or os.path.join(ROOT, "config.yaml")
    with open(path, encoding="utf-8") as fh:
        cfg = yaml.safe_load(fh)["ai"]
    name = ((cfg.get("features") or {}).get("transcribe") or {}).get("provider") or "asr"
    p = (cfg.get("providers") or {}).get(name) or {}
    s = dict(p.get("server") or {})
    base = os.path.dirname(os.path.abspath(path))
    s["model"] = p.get("model") or "small.en"
    s["model_dir"] = os.path.normpath(os.path.join(base, s.get("model_dir") or "../data/asr-models"))
    s["port"] = int(os.environ.get("AI_ASR_PORT") or s.get("port") or 8767)
    return s


def parse_multipart(content_type, body):
    """multipart/form-data -> {name: bytes}. stdlib only (cgi is gone in Python 3.13)."""
    msg = email.parser.BytesParser(policy=email.policy.HTTP).parsebytes(
        b"Content-Type: " + content_type.encode("latin-1") + b"\r\n\r\n" + body)
    if not msg.is_multipart():
        raise ValueError("not multipart")
    out = {}
    for part in msg.iter_parts():
        name = part.get_param("name", header="content-disposition")
        if name:
            out[name] = part.get_payload(decode=True) or b""
    return out


class Engine:
    def __init__(self, s, download=False):
        if not download:
            os.environ["HF_HUB_OFFLINE"] = "1"  # offline: never reach the network once the model is on disk
        from faster_whisper import WhisperModel  # noqa: E402 (after HF_HUB_OFFLINE)
        self.s = s
        self.lock = threading.Lock()
        t = time.monotonic()
        self.model = WhisperModel(s["model"], device=s.get("device", "cpu"), compute_type=s.get("compute_type", "int8"),
                                  cpu_threads=int(s.get("cpu_threads", 8)), download_root=s["model_dir"],
                                  local_files_only=not download, revision=s.get("revision") or None)
        log(event="model_loaded", model=s["model"], seconds=round(time.monotonic() - t, 1))

    def _hint(self, prompt):
        """The OpenAI `prompt` field (spelling hint). hint_as: hotwords (default; faster-whisper re-sends it with every
        30 s window, so long dictation keeps drug spellings) | initial_prompt (first window only)."""
        if not prompt:
            return {}
        return {"initial_prompt": prompt} if self.s.get("hint_as") == "initial_prompt" else {"hotwords": prompt}

    def transcribe(self, wav, prompt=None, language=None, temperature=0.0):
        with self.lock:  # one decode at a time (CPU bound)
            segs, info = self.model.transcribe(
                io.BytesIO(wav), language=language or self.s.get("language") or None,
                beam_size=int(self.s.get("beam_size", 5)), temperature=float(temperature or 0.0),
                condition_on_previous_text=False, **self._hint(prompt),
                vad_filter=bool(self.s.get("vad_filter", True)))
            segments = [{"id": i, "start": round(sg.start, 2), "end": round(sg.end, 2), "text": sg.text,
                         "avg_logprob": round(sg.avg_logprob, 4), "no_speech_prob": round(sg.no_speech_prob, 4),
                         "compression_ratio": round(sg.compression_ratio, 3)} for i, sg in enumerate(segs)]
        return {"text": " ".join(sg["text"].strip() for sg in segments).strip(), "language": info.language,
                "duration": round(info.duration, 2), "segments": segments}


def make_handler(engine, model_name):
    class H(BaseHTTPRequestHandler):
        server_version = "agenticmrs-asr"

        def log_message(self, *a):
            pass

        def _send(self, code, obj):
            data = json.dumps(obj).encode()
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self):
            if self.path == "/healthz":
                return self._send(200, {"ok": True, "model": model_name})
            if self.path == "/v1/models":
                return self._send(200, {"data": [{"id": model_name, "object": "model"}]})
            self._send(404, {"error": "not_found"})

        def do_POST(self):
            if self.path.split("?")[0] not in ("/v1/audio/transcriptions", "/inference"):
                return self._send(404, {"error": "not_found"})
            try:
                n = int(self.headers.get("Content-Length") or 0)
            except ValueError:
                n = -1
            if n <= 0 or n > MAX_BODY:
                return self._send(413, {"error": "body_size"})
            try:
                form = parse_multipart(self.headers.get("Content-Type") or "", self.rfile.read(n))
            except (ValueError, TypeError):
                return self._send(400, {"error": "multipart"})
            if not form.get("file"):
                return self._send(400, {"error": "file"})
            t = time.monotonic()
            try:
                out = engine.transcribe(form["file"], prompt=form.get("prompt", b"").decode("utf-8", "replace"),
                                        language=form.get("language", b"").decode() or None,
                                        temperature=float(form.get("temperature", b"0") or 0))
            except Exception as e:  # undecodable audio etc.; never echo content
                log(event="transcribe", status=400, error=type(e).__name__)
                return self._send(400, {"error": "audio"})
            log(event="transcribe", status=200, audio_s=out["duration"], chars=len(out["text"]),
                ms=int((time.monotonic() - t) * 1000))
            fmt = form.get("response_format", b"json").decode()
            self._send(200, out if fmt == "verbose_json" else {"text": out["text"]})
    return H


def main(argv):
    s = load_settings()
    if "--download" in argv:  # make asr-setup: fetch the public weights once, then run offline
        Engine(s, download=True)
        print(f"asr: model {s['model']} ready in {s['model_dir']}")
        return 0
    engine = Engine(s)
    # SEC[P3|AUTHN|SEC-1871]: no auth on the local ASR port (127.0.0.1 only; any local process can use CPU here) and no request queue cap beyond the decode lock; restrict to the gateway (unix socket or token) before production
    httpd = ThreadingHTTPServer(("127.0.0.1", s["port"]), make_handler(engine, s["model"]))
    log(event="listening", port=s["port"], model=s["model"])
    httpd.serve_forever()
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
