# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""Assistant engine switch (TASK-0019, ADR 0006 "Engine switch"): medgemma | claude-code | auto.

config.yaml `engine.default` is the default; a choice saved from the phone app's Settings (PUT /v1/settings) is kept in
a small gitignored JSON state file next to the gateway and wins until deleted. Endpoints and models stay in config.yaml.
Engines map to the existing providers (engine.providers): medgemma -> local (Ollama), claude-code -> cloud (Claude Code).
"""
import json
import os
import shutil
import subprocess
import tempfile
import threading
import time
import urllib.request

ENGINES = ("medgemma", "claude-code", "auto")
DEFAULT_PROVIDERS = {"medgemma": "local", "claude-code": "cloud"}


def engine_cfg(cfg):
    return cfg.get("engine") or {}


def provider_of(cfg, engine):
    """Provider key (config.yaml providers.*) for an engine id; None for auto/unknown."""
    return (engine_cfg(cfg).get("providers") or DEFAULT_PROVIDERS).get(engine)


def engine_of(cfg, provider):
    """Engine id for a provider key (local -> medgemma, cloud -> claude-code); None when not mapped."""
    for e, p in (engine_cfg(cfg).get("providers") or DEFAULT_PROVIDERS).items():
        if p == provider:
            return e
    return None


def default_engine(cfg):
    ec = engine_cfg(cfg)
    e = ec.get("default", "auto")
    if os.environ.get("AGENTICMRS_ENV") == "production":
        e = ec.get("production_default", "medgemma")  # owner 2026-12-04: MedGemma is the production engine
    return e if e in ENGINES else "auto"


def state_path(cfg):
    rel = os.environ.get("AI_GATEWAY_STATE") or engine_cfg(cfg).get("state_file") or "state/settings.json"
    return rel if os.path.isabs(rel) else os.path.join(cfg.get("_base") or ".", rel)


class Store:
    """The saved engine choice (thread-safe; read once at start, written atomically on change)."""

    def __init__(self, cfg, path=None):
        self.cfg, self.path, self.lock = cfg, path or state_path(cfg), threading.Lock()
        self.saved, self.updated_at = None, None
        try:
            with open(self.path, encoding="utf-8") as fh:
                d = json.load(fh)
            if isinstance(d, dict) and d.get("engine") in ENGINES:
                self.saved, self.updated_at = d["engine"], d.get("updatedAt")
        except (OSError, ValueError):
            pass  # no state file / unreadable -> config default

    def get(self):
        with self.lock:
            return self.saved or default_engine(self.cfg)

    def info(self):
        with self.lock:
            return {"engine": self.saved or default_engine(self.cfg), "default": default_engine(self.cfg),
                    "saved": self.saved is not None, "updatedAt": self.updated_at}

    def set(self, engine):
        if engine not in ENGINES:
            raise ValueError("engine")
        stamp = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
        with self.lock:
            os.makedirs(os.path.dirname(self.path), exist_ok=True)
            fd, tmp = tempfile.mkstemp(dir=os.path.dirname(self.path), prefix=".settings-")
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                json.dump({"engine": engine, "updatedAt": stamp}, fh)
            os.replace(tmp, self.path)
            self.saved, self.updated_at = engine, stamp


class Health:
    """Per-engine reachability: a cheap probe (cached) plus the outcome of the last real assist call."""

    def __init__(self, cfg, provider_check, opener=None, runner=None):
        self.cfg, self.provider_check = cfg, provider_check
        self.opener = opener or self._get_json
        self.runner = runner or self._run
        self.ttl = float(engine_cfg(cfg).get("probe_cache_s", 15))
        self.timeout = float(engine_cfg(cfg).get("probe_timeout_s", 3))
        self.lock, self.cache, self.last = threading.Lock(), {}, {}

    def _get_json(self, url):
        with urllib.request.urlopen(url, timeout=self.timeout) as r:
            return json.loads(r.read())

    def _run(self, cmd):
        return subprocess.run(cmd, capture_output=True, text=True, timeout=self.timeout, stdin=subprocess.DEVNULL)

    def note(self, meta):
        """Record the last real outcome per engine from an assist log meta (provider + fallbacks; no message text)."""
        now = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
        with self.lock:
            for fb in meta.get("fallbacks") or []:
                prov, _, reason = fb.partition(":")
                e = engine_of(self.cfg, prov)
                if e:
                    self.last[e] = {"ok": False, "reason": reason, "at": now}
            e = engine_of(self.cfg, meta.get("provider"))
            if e:
                self.last[e] = {"ok": True, "latencyMs": meta.get("latency_ms"), "at": now}

    def _probe_medgemma(self, p):
        t0 = time.monotonic()
        try:
            tags = self.opener(p["endpoint"].rstrip("/") + "/api/tags")
        except Exception:
            return {"status": "unreachable"}
        ms = int((time.monotonic() - t0) * 1000)
        names = {m.get("name") for m in (tags.get("models") or []) if isinstance(m, dict)} if isinstance(tags, dict) else set()
        return {"status": "ready" if p["model"] in names else "model_missing", "latencyMs": ms}

    def _probe_claude(self, p):
        exe = shutil.which(os.environ.get("AI_GATEWAY_CLAUDE_BIN") or p.get("command") or "claude")
        if not exe:
            return {"status": "not_installed"}
        t0 = time.monotonic()
        try:
            r = self.runner([exe, "--version"])
        except (OSError, subprocess.TimeoutExpired):
            return {"status": "unreachable"}
        # Only proves the CLI runs; the login is proven by the last real call (lastCall).
        return {"status": "ready" if r.returncode == 0 else "unreachable",
                "latencyMs": int((time.monotonic() - t0) * 1000)}

    def probe(self, engine, refresh=False):
        prov = provider_of(self.cfg, engine)
        with self.lock:
            hit = self.cache.get(engine)
            if hit and not refresh and hit[0] > time.monotonic():
                return dict(hit[1])
        try:
            p = self.provider_check(self.cfg, prov)
            res = self._probe_claude(p) if engine == "claude-code" else self._probe_medgemma(p)
        except Exception:  # ProviderError: disabled by config / not allowed in this environment
            res = {"status": "disabled"}
        with self.lock:
            self.cache[engine] = (time.monotonic() + self.ttl, res)
        return dict(res)

    def engines(self, refresh=False):
        out = []
        for e in ("medgemma", "claude-code"):
            prov = provider_of(self.cfg, e)
            p = (self.cfg.get("providers") or {}).get(prov) or {}
            row = {"id": e, "provider": prov, "model": p.get("model") or (p.get("runner") if e == "claude-code" else None),
                   "local": e == "medgemma", "devOnly": bool(p.get("dev_only")), **self.probe(e, refresh)}
            with self.lock:
                if e in self.last:
                    row["lastCall"] = dict(self.last[e])
            out.append(row)
        return out
