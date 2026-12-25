# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""ai-gateway HTTP server (stdlib). Reached via the O3 nginx gateway at /openmrs/agenticmrs-ai/ (prefix stripped).

GET /v1/status, POST /v1/assist (ADR 0006, contract v2); GET|PUT /v1/settings (assistant engine, TASK-0019);
GET /healthz (no session, liveness only). GET /v1/authz/<name> (nginx auth_request: 204 / 401 / 403, SEC-1781). TASK-0023: POST /v1/transcribe (audio/wav -> local speech-to-text, BUG-0395: dedicated ASR + guard) and
POST /v1/chart-assist (few words + chart facts -> draft note sections), app/charting.py. TASK-0075: POST /v1/med-label
(one label photo -> structured extraction only, app/medlabel.py). TASK-0077: POST /v1/credential-extract (one PDF/JPEG/PNG
credential document -> structured extraction only, app/credextract.py).
"""
import hashlib
import json
import sys
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from . import assistant, charting, credextract, engine as engines, medlabel

MAX_BODY = 16 * 1024


def log(**fields):
    # Redacted by construction: callers pass only intent, tool names, source, latency, model, fallback reason.
    sys.stdout.write(json.dumps({"ts": round(time.time(), 3), **fields}) + "\n")
    sys.stdout.flush()


def audit(event, persona, status, result, data=None, size=None):
    """One audit line per staff-document call (SEC-1599): who, when (ts), which document (sha256 + byte size) and the
    outcome. Never content, never a field value; the user is the OpenMRS user uuid from the session check."""
    log(event=event + "_audit", user=(persona or {}).get("user"), status=status, result=result,
        sha256=hashlib.sha256(data).hexdigest() if data is not None else None,
        bytes=len(data) if data is not None else size)


def _names(items):
    """Privilege/role names from the REST session's user (default rep: [{uuid, display}]; some reps add name)."""
    out = set()
    for x in items if isinstance(items, list) else []:
        n = (x.get("display") or x.get("name")) if isinstance(x, dict) else None
        if isinstance(n, str):
            out.add(n)
    return frozenset(out)


MAX_CACHE_S = 5.0   # SEC-0122: upper bound for session.cache_seconds, whatever the config says


class SessionChecker:
    """Forward the caller's Cookie to OpenMRS /ws/rest/v1/session; reuse a good answer for a few seconds (in memory).

    check() returns None (not authenticated) or {"privileges": frozenset, "roles": frozenset, "user": uuid} for persona
    filtering (TASK-0018). A session without user privileges/roles gives empty sets: only tools needing no privilege
    (fail closed).

    SEC-0122 (revocation): the backend ends a revoked / retired / role-changed session itself (SessionRevokeFilter:
    /ws/rest/v1/session answers 401 or authenticated:false), so the gateway only has to ask again soon enough.
    cache_seconds is clamped to MAX_CACHE_S; check(fresh=True) always asks the backend (used for every staff-document,
    label, settings and nginx authz call); a refused answer (401, authenticated:false, backend down) drops the cached
    entry for that cookie, so the next read-only call is refused too instead of riding the cache.
    """

    def __init__(self, cfg, opener=None):
        s = cfg["session"]
        try:
            ttl = float(s.get("cache_seconds", 2))
        except (TypeError, ValueError):
            ttl = 0.0
        self.url, self.timeout = s["check_url"], float(s.get("timeout_s", 5))
        self.ttl = min(max(ttl, 0.0), MAX_CACHE_S)
        self.opener = opener or self._fetch
        self.cache, self.lock = {}, threading.Lock()

    def _fetch(self, cookie):
        req = urllib.request.Request(self.url, headers={"Cookie": cookie, "Accept": "application/json"})
        with urllib.request.urlopen(req, timeout=self.timeout) as r:
            return json.loads(r.read())

    def check(self, cookie, fresh=False):
        if not cookie:
            return None
        key = hashlib.sha256(cookie.encode()).hexdigest()
        now = time.monotonic()
        if not fresh:
            with self.lock:
                hit = self.cache.get(key)
                if hit and hit[0] > now:
                    return hit[1]
        try:
            body = self.opener(cookie)
            persona = None
            if isinstance(body, dict) and body.get("authenticated") is True:
                user = body.get("user") if isinstance(body.get("user"), dict) else {}
                persona = {"privileges": _names(user.get("privileges")), "roles": _names(user.get("roles")),
                           "user": user.get("uuid") if isinstance(user.get("uuid"), str) else None}
        except Exception:  # 401 (revoked / signed out), backend down, bad JSON -> not authenticated (fail closed)
            persona = None
        with self.lock:
            if persona is None:
                self.cache.pop(key, None)   # revocation seen once = seen for every later call with this cookie
            elif self.ttl > 0:
                if len(self.cache) > 1000:
                    self.cache.clear()
                self.cache[key] = (now + self.ttl, persona)
        return persona

    def ok(self, cookie):
        return self.check(cookie) is not None


def upload_may_use(cfg, persona):
    """nginx auth_request for POST .../agenticmrs/credentialing/document (SEC-1781): the caller holds ALL
    features.credentialing_upload.privileges (mirror of the module's checkCanManage: View + Manage Credentials) or a
    superuser role. Fail closed: no list = nobody. The module still checks again; this only keeps unauthenticated /
    unprivileged bodies out of nginx and Tomcat."""
    feat = (cfg.get("features") or {}).get("credentialing_upload") or {}
    privs = feat.get("privileges") if isinstance(feat, dict) else None
    if set(persona.get("roles") or ()) & set((cfg.get("persona") or {}).get("superuser_roles") or ()):
        return True
    if not isinstance(privs, list) or not privs:
        return False
    return set(privs) <= set(persona.get("privileges") or ())


# GET /v1/authz/<name>: 204 allowed, 401 no session, 403 no privilege. Called by nginx auth_request BEFORE it reads
# the request body (agenticmrs-locations.inc.template), always with a fresh session check.
AUTHZ = {"credential-extract": lambda cfg, persona: credextract.may_use(cfg, persona),
         "credentialing-upload": upload_may_use}


def make_handler(cfg, prompt, checker, assist_fn=None, store=None, health=None, chart_prompts=None,
                 transcribe_fn=None, chart_fn=None, label_fn=None, label_prompt=None, label_key=None,
                 cred_fn=None, cred_prompt=None):
    chart_prompts = chart_prompts if chart_prompts is not None else charting.load_prompts(cfg)
    transcribe_fn = transcribe_fn or charting.transcribe
    chart_fn = chart_fn or charting.chart_assist
    label_fn = label_fn or medlabel.med_label
    label_prompt = label_prompt if label_prompt is not None else medlabel.load_prompt(cfg)
    label_key = medlabel.load_key(cfg) if label_key is None else label_key  # K: read once; missing -> 503 med_label_off
    cred_fn = cred_fn or credextract.extract
    cred_prompt = cred_prompt if cred_prompt is not None else credextract.load_prompt(cfg)
    assist_fn = assist_fn or assistant.assist
    store = store or engines.Store(cfg)
    health = health or engines.Health(cfg, assistant._provider)
    superuser_roles = set((cfg.get("persona") or {}).get("superuser_roles") or ())

    def settings_body(persona, refresh=False):
        info = store.info()
        names = assistant.route(cfg, info["engine"])
        return {**info, "choices": [{"id": e, "available": assistant.engine_available(cfg, e)} for e in engines.ENGINES],
                "canEdit": bool(set(persona["roles"]) & superuser_roles), "mode": cfg.get("mode"),
                "assistantEnabled": bool(cfg["features"]["assistant"].get("enabled")),
                "order": [engines.engine_of(cfg, n) or n for n in names] + ["rules"],
                "engines": health.engines(refresh)}
    max_chars = int(cfg["features"]["assistant"].get("max_message_chars", 2000))

    class Handler(BaseHTTPRequestHandler):
        server_version = "agenticmrs-ai-gateway/1"
        sys_version = ""

        def log_message(self, *args):  # default access log off; structured, redacted log() only
            pass

        def _send(self, code, body):
            data = json.dumps(body).encode()
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def _persona(self, fresh=False):
            persona = checker.check(self.headers.get("Cookie", ""), fresh=fresh)
            if persona is None:
                self._send(401, {"error": "unauthenticated"})
            return persona

        def _allowed(self):
            """Tools the caller may be offered (persona), or None after sending 401."""
            # SEC[P2|AUTHZ|SEC-0123]: tool offer is filtered by the session user's privileges (TASK-0018; OpenMRS re-checks every write), but there is no per-user rate limit and no audit row of assistant use; add before production
            persona = self._persona()
            if persona is None:
                return None
            return assistant.allowed_tools(cfg, persona["privileges"], persona["roles"])

        def _json_body(self, limit=MAX_BODY):
            """Parsed JSON request body, or None after sending 415/413/400."""
            # JSON-only: browsers can't send application/json cross-site without a CORS preflight (CSRF guard).
            if not (self.headers.get("Content-Type") or "").lower().startswith("application/json"):
                self._send(415, {"error": "content_type"})
                return None
            try:
                n = int(self.headers.get("Content-Length") or 0)
            except ValueError:
                n = -1
            if n <= 0 or n > limit:
                self._send(413 if n > limit else 400, {"error": "body_size"})
                return None
            try:
                return json.loads(self.rfile.read(n))
            except ValueError:
                self._send(400, {"error": "invalid_json"})
                return None

        def do_GET(self):
            path = self.path.split("?", 1)[0]
            if path == "/healthz":
                return self._send(200, {"ok": True})
            if path.startswith("/v1/authz/"):
                return self._authz(path[len("/v1/authz/"):])
            if path == "/v1/status":
                persona = self._persona()
                if persona is not None:
                    allowed = assistant.allowed_tools(cfg, persona["privileges"], persona["roles"])
                    body = assistant.status(cfg, allowed, store.get())
                    body["features"].update(charting.flags(cfg))  # TASK-0023: transcribe, chartAssist
                    # TASK-0075: the phone offers "Check the label" only when on AND this user may use it
                    body["features"]["medLabel"] = medlabel.flag(cfg) and bool(label_key) and medlabel.may_use(cfg, persona)
                    # TASK-0077: Credentialing offers "Scan document" only when on AND this user may use it
                    body["features"]["credentialExtract"] = credextract.flag(cfg) and cred_prompt is not None and \
                        credextract.may_use(cfg, persona)
                    self._send(200, body)
                return
            if path == "/v1/settings":
                persona = self._persona()
                if persona is not None:
                    self._send(200, settings_body(persona, refresh="refresh=1" in self.path.partition("?")[2]))
                return
            self._send(404, {"error": "not_found"})

        def do_PUT(self):
            path = self.path.split("?", 1)[0]
            if path != "/v1/settings":
                return self._send(404, {"error": "not_found"})
            persona = self._persona(fresh=True)   # SEC-0122: an engine switch never rides a cached session
            if persona is None:
                return
            # SEC[P2|AUTHZ|SEC-0240]: engine switch is allowed by role NAME (persona.superuser_roles, e.g. System Developer) from a fresh session check (SEC-0122) — no dedicated privilege, no audit row of who switched, no re-auth; it changes where clinical messages are sent (claude-code = cloud, SEC-0125). Before production: a dedicated O3 privilege, audit log, and claude-code removed
            if not set(persona["roles"]) & superuser_roles:
                return self._send(403, {"error": "forbidden"})
            req = self._json_body()
            if req is None:
                return
            choice = req.get("engine") if isinstance(req, dict) else None
            if choice not in engines.ENGINES:
                return self._send(400, {"error": "invalid_engine"})
            if not assistant.engine_available(cfg, choice):
                return self._send(409, {"error": "engine_unavailable"})
            try:
                store.set(choice)
            except OSError:
                return self._send(500, {"error": "state_write"})
            log(event="settings", engine=choice)
            self._send(200, settings_body(persona))

        def do_POST(self):
            path = self.path.split("?", 1)[0]
            # SEC[P2|AUTHZ|SEC-0481]: /v1/transcribe and /v1/chart-assist accept ANY valid session — no privilege check (suggested: same as draft_clinical_note: Add Encounters + Add Observations), no per-user rate limit, no audit row; harden before production
            if path == "/v1/transcribe":
                return self._transcribe()
            if path == "/v1/chart-assist":
                return self._chart_assist()
            if path == "/v1/med-label":
                return self._med_label()
            if path == "/v1/credential-extract":
                return self._credential_extract()
            if path != "/v1/assist":
                return self._send(404, {"error": "not_found"})
            allowed = self._allowed()
            if allowed is None:
                return
            req = self._json_body()
            if req is None:
                return
            message = req.get("message") if isinstance(req, dict) else None
            context = req.get("context") if isinstance(req, dict) else None
            if context is None:
                context = {}
            if not isinstance(message, str) or not message.strip() or len(message) > max_chars \
                    or not isinstance(context, dict):
                return self._send(400, {"error": "invalid_request"})
            body, meta = assist_fn(cfg, prompt, message, context, allowed=allowed, engine=store.get())
            health.note(meta)
            log(event="assist", engine=store.get(), **meta)
            self._send(200, body)

        def _transcribe(self):
            """TASK-0023: raw audio/wav body (the phone converts MediaRecorder audio to 16 kHz mono PCM WAV)."""
            if self._persona() is None:
                return
            # audio/wav is not a CORS "simple" content type: a cross-site form can't send it without a preflight (CSRF)
            if (self.headers.get("Content-Type") or "").lower().split(";")[0].strip() not in ("audio/wav", "audio/x-wav"):
                return self._send(415, {"error": "content_type"})
            limit = int(charting.feature(cfg, "transcribe").get("max_bytes", 4000000))
            try:
                n = int(self.headers.get("Content-Length") or 0)
            except ValueError:
                n = -1
            if n <= 0 or n > limit:
                return self._send(413 if n > limit else 400, {"error": "body_size"})
            # SEC[P2|PHI-AT-REST|SEC-0471]: dictation audio is PHI; it is held in memory only and passed to the local speech recogniser (BUG-0395: asr/server.py on 127.0.0.1, or Ollama when audio_llm_allowed) and never written to disk by the gateway or the bundled recogniser, never logged; a swapped-in recogniser's (whisper.cpp / speaches) own request handling / logging is not reviewed and there is no per-user rate limit on this CPU/GPU-heavy endpoint — review before production
            code, body, meta = transcribe_fn(cfg, chart_prompts.get("transcribe"), self.rfile.read(n))
            log(event="transcribe", status=code, **meta)
            self._send(code, body)

        def _chart_assist(self):
            """TASK-0023: draft note sections from a few words + chart facts the phone sends. Draft only, no write."""
            if self._persona() is None:
                return
            req = self._json_body(limit=64 * 1024)
            if req is None:
                return
            code, body, meta = chart_fn(cfg, chart_prompts.get("chart_assist"), req, engine=store.get())
            health.note(meta)
            log(event="chart_assist", engine=store.get(), status=code, **meta)
            self._send(code, body)

        def _authz(self, name):
            """nginx auth_request target (no body is ever read here): 204 / 401 / 403, fresh session check."""
            rule = AUTHZ.get(name)
            if rule is None:
                return self._send(404, {"error": "not_found"})
            persona = self._persona(fresh=True)
            if persona is None:
                log(event="authz", check=name, status=401)
                return
            if not rule(cfg, persona):
                log(event="authz", check=name, status=403, user=persona.get("user"))
                return self._send(403, {"error": "forbidden"})
            self.send_response(204)
            self.send_header("Cache-Control", "no-store")
            self.end_headers()

        def _credential_extract(self):
            """TASK-0077 item 5: raw application/pdf | image/jpeg | image/png body (<= 10 MB). Extraction only."""
            persona = self._persona(fresh=True)   # SEC-0122: never a cached session for a staff document
            if persona is None:
                return
            # SEC[P2|AUTHZ|SEC-1599]: narrowed 2026-12-24: one credential_extract_audit line per call (user uuid, ts, sha256, size, status, result; no content) and an nginx limit_req / limit_conn on /agenticmrs-ai/v1/credential-extract (per client IP). Left: the audit line goes to the gateway's stdout log (local file, no hash chain, not shipped off-host) and the rate limit is per IP, not per user (one NAT = one bucket); the privilege check uses a fresh session check (SEC-0122 fixed). Before production: per-user quota in the gateway and audit rows in an append-only store (owner: setup)
            if not credextract.may_use(cfg, persona):
                audit("credential_extract", persona, 403, "forbidden")
                return self._send(403, {"error": "forbidden"})
            ctype = (self.headers.get("Content-Type") or "").lower().split(";")[0].strip()
            # application/pdf and image/* are not CORS "simple" types: a cross-site form can't post them (CSRF guard);
            # multipart/form-data is deliberately NOT accepted for that reason. No JSON/base64 variant (10 MB raw).
            if ctype not in credextract.MIME:
                audit("credential_extract", persona, 415, "content_type")
                return self._send(415, {"error": "content_type"})
            limit = credextract.max_bytes(cfg)
            try:
                n = int(self.headers.get("Content-Length") or 0)
            except ValueError:
                n = -1
            if n <= 0 or n > limit:
                code, err = (413, "too_large") if n > limit else (400, "body_size")
                audit("credential_extract", persona, code, err, size=n)
                return self._send(code, {"error": err})
            # SEC[P2|PHI-AT-REST|SEC-1600]: the credential document is staff PII (name, licence / DEA numbers, sometimes DOB, address, signature): retention NONE here — held in memory for this request only, passed to poppler on a pipe, to Ollama in the request body / to Claude Code on stdin, never written to disk or logged by the gateway (tests/test_credential_extract.py NoDocumentAtRest); storing the file is the credentialing module's job (agenticmrs/credentials/, TASK-0077 item 1). Ollama's and Claude Code's own request handling/logging are not reviewed (as SEC-0471) — review before production
            data = self.rfile.read(n)
            code, body, meta = cred_fn(cfg, cred_prompt, data, ctype, engine=store.get())
            health.note(meta)
            log(event="credential_extract", engine=store.get(), status=code, **meta)
            audit("credential_extract", persona, code, ("readable" if body.get("readable") else
                                                        body.get("reason") or "unreadable") if code == 200 else
                  body.get("error") or "error", data=data)
            del data
            self._send(code, body)

        def _med_label(self):
            """TASK-0075 §2: raw image/jpeg|image/png body, or application/json {"image": base64}. Extraction only."""
            persona = self._persona(fresh=True)   # SEC-0122: the signed token carries this user; never a cached session
            if persona is None:
                return
            # SEC[P2|AUTHZ|SEC-1541]: /v1/med-label checks features.med_label.privileges (AgenticMRS: Administer Medications) from a fresh session check (SEC-0122) but has no per-user rate limit on this GPU/cloud-heavy endpoint and no audit row of who sent a label photo; add both before production
            if not medlabel.may_use(cfg, persona):
                return self._send(403, {"error": "forbidden"})
            # SEC-1563: the dose context (?order=<uuid>&patient=<uuid>) is required and signed into the token (v2); it is
            # checked for shape only, before the body is read, and never reaches the model or the log
            try:
                order, patient = medlabel.parse_context(self.path.partition("?")[2])
            except medlabel.Invalid as e:
                return self._send(400, {"error": str(e)})
            ctype = (self.headers.get("Content-Type") or "").lower().split(";")[0].strip()
            limit = medlabel.max_bytes(cfg)
            # image/* and application/json are not CORS "simple" types: a cross-site form can't post them (CSRF guard);
            # multipart/form-data is deliberately NOT accepted for that reason.
            if ctype in medlabel.MIME:
                try:
                    n = int(self.headers.get("Content-Length") or 0)
                except ValueError:
                    n = -1
                if n <= 0 or n > limit:
                    return self._send(413 if n > limit else 400, {"error": "too_large" if n > limit else "body_size"})
                image, declared = self.rfile.read(n), ctype
            elif ctype == "application/json":
                req = self._json_body(limit=(limit * 4) // 3 + 1024)
                if req is None:
                    return
                try:
                    image, declared = medlabel.decode_json_image(req), None
                except medlabel.Invalid as e:
                    return self._send(400, {"error": str(e)})
            else:
                return self._send(415, {"error": "content_type"})
            # SEC[P2|PHI-AT-REST|SEC-1542]: the label photo is PHI (patient name/ID on pharmacy labels): retention NONE — held in memory for this request only, passed to Ollama in the request body / to Claude Code on stdin, never written to disk or logged by the gateway (tests/test_medlabel.py NoImageAtRest); Ollama's and Claude Code's own request handling/logging are not reviewed (as SEC-0471) — review before production
            code, body, meta = label_fn(cfg, label_prompt, image, declared, engine=store.get(), key=label_key,
                                        user=persona.get("user"), order=order, patient=patient)
            del image
            health.note(meta)
            log(event="med_label", engine=store.get(), status=code, **meta)
            self._send(code, body)

    return Handler


def main():
    cfg = assistant.load_config()
    prompt = assistant.load_prompt(cfg)
    checker = SessionChecker(cfg)
    store = engines.Store(cfg)
    srv = ThreadingHTTPServer((cfg["server"]["host"], cfg["server"]["port"]),
                              make_handler(cfg, prompt, checker, store=store))
    log(event="start", **{k: v for k, v in assistant.status(cfg, engine=store.get()).items() if k != "tools"},
        prompt=prompt["version"], med_label_key=bool(medlabel.load_key(cfg)), med_label_decoder=medlabel.Image is not None,
        bind=f'{cfg["server"]["host"]}:{cfg["server"]["port"]}')
    srv.serve_forever()


if __name__ == "__main__":
    main()
