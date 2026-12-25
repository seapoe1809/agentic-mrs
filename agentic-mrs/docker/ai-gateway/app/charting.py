# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""AI-assisted charting (TASK-0023, ADR 0006 amendment "Charting"): /v1/transcribe and /v1/chart-assist.

transcribe: WAV audio -> text with a LOCAL dedicated speech recogniser (BUG-0395: providers.asr, OpenAI-compatible
/v1/audio/transcriptions, faster-whisper sidecar docker/ai-gateway/asr/). The audio-LLM path (MedGemma via Ollama) only
with features.transcribe.audio_llm_allowed: true. Speech never leaves the host: only an on-host endpoint is accepted,
whatever the engine switch says. A deterministic guard refuses / flags transcripts (guard_asr, guard_audio_llm).
chart-assist: the clinician's few words + chart facts the PHONE fetched -> draft note sections + suggested diagnoses.
Runs on the engine switch (medgemma | claude-code | auto) like /v1/assist; both engines get the same prompt and JSON
schema and the same deterministic ground(). The output is a draft only: the clinician edits and taps Save.
"""
import base64
import io
import json
import os
import re
import socket
import subprocess
import time
import urllib.error
import urllib.request
import wave

from . import assistant, engine as engines

SECTIONS = ("subjective", "objective", "assessment", "reasoning", "plan")
MAX_SECTION = 2000
MAX_DIAGNOSES = 3
MAX_DIAGNOSIS = 120
CTX_LISTS = ("conditions", "medications", "allergies", "vitals", "labs")
MAX_LIST_ITEMS, MAX_ITEM, MAX_LAST_NOTE, MAX_WORDS = 20, 300, 1500, 1500


class Invalid(ValueError):
    pass


# ── config / prompts ─────────────────────────────────────────────────────────

def feature(cfg, name):
    return (cfg.get("features") or {}).get(name) or {}


def load_prompt_file(cfg, rel):
    with open(os.path.join(cfg["_base"], rel), encoding="utf-8") as fh:
        body = fh.read().split("---PROMPT---", 1)[1]
    system, _, user = body.partition("---USER---")
    return {"version": os.path.basename(rel), "system": system.strip(), "user": user.strip()}


def load_prompts(cfg):
    """Both charting prompts (None when the feature has no prompt configured)."""
    out = {}
    for name, default in (("chart_assist", "prompts/chart-assist.v1.md"), ("transcribe", "prompts/transcribe.v1.md")):
        rel = feature(cfg, name).get("prompt") or default
        try:
            out[name] = load_prompt_file(cfg, rel)
        except (OSError, IndexError):
            out[name] = None
    # BUG-0395: spelling hint for a dedicated ASR (plain preceding text, not an instruction); optional
    hint_rel = ((cfg.get("providers") or {}).get(feature(cfg, "transcribe").get("provider") or "asr") or {}).get("hint")
    if out.get("transcribe") is not None and hint_rel:
        try:
            out["transcribe"]["asr_hint"] = load_prompt_file(cfg, hint_rel)["system"] or None
        except (OSError, IndexError):
            out["transcribe"]["asr_hint"] = None
    return out


def flags(cfg):
    """Feature flags for GET /v1/status (the phone hides/greys the mic and "Draft with AI" when off)."""
    on = cfg.get("mode") != "off"
    try:
        routable = bool(transcribe_provider(cfg))  # BUG-0395: no allowed local engine -> the phone hides the mic
    except assistant.ProviderError:
        routable = False
    return {"transcribe": on and bool(feature(cfg, "transcribe").get("enabled")) and routable,
            "chartAssist": on and bool(feature(cfg, "chart_assist").get("enabled"))}


def chart_route(cfg, engine=None):
    """Providers to try for chart-assist: the assistant's engine routing with this feature's kill switch/provider."""
    feat = feature(cfg, "chart_assist")
    if not feat.get("enabled"):
        return []
    shim = dict(cfg)
    shim["features"] = dict(cfg["features"])
    base = dict(cfg["features"]["assistant"])
    base.update({k: feat[k] for k in ("provider", "fallback") if k in feat})
    base["enabled"] = True
    shim["features"]["assistant"] = base
    return assistant.route(shim, engine)


# ── transcribe ───────────────────────────────────────────────────────────────
# BUG-0395: an audio LLM (MedGemma) CONTINUES or ANSWERS speech instead of writing it down ("What is the latest blood
# pressure" -> "... is 120 over 80."). The default engine is therefore a dedicated speech recogniser (providers.asr,
# api openai-transcriptions: faster-whisper sidecar docker/ai-gateway/asr/, or whisper.cpp / speaches at the same API).
# The audio-LLM path stays available only with features.transcribe.audio_llm_allowed: true, and every transcript passes
# a deterministic guard: refused (empty text, refused: true) when it cannot be trusted, flagged (check: true) when the
# clinician must look closely. The phone shows the text only in an editable box and never sends / saves by itself.

def check_wav(data, max_seconds):
    """Validate a PCM WAV upload (the phone converts MediaRecorder audio to 16 kHz mono 16-bit). Returns seconds."""
    try:
        with wave.open(io.BytesIO(data), "rb") as w:
            ch, width, rate, n = w.getnchannels(), w.getsampwidth(), w.getframerate(), w.getnframes()
    except (wave.Error, EOFError, ValueError):
        raise Invalid("not_wav")
    if ch not in (1, 2) or width != 2 or not 8000 <= rate <= 48000:
        raise Invalid("wav_format")
    secs = n / float(rate)
    if secs < 0.3:
        raise Invalid("too_short")
    if secs > max_seconds:
        raise Invalid("too_long")
    return secs


def _post_ollama(p, body, timeout):
    req = urllib.request.Request(p["endpoint"].rstrip("/") + "/api/chat", data=json.dumps(body).encode(),
                                 headers={"Content-Type": "application/json"}, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            data = json.loads(r.read())
    except (socket.timeout, TimeoutError):
        raise assistant.ProviderError("timeout")
    except urllib.error.URLError as e:
        raise assistant.ProviderError("timeout" if isinstance(getattr(e, "reason", None), (socket.timeout, TimeoutError))
                                      else "unavailable")
    except (OSError, ValueError):
        raise assistant.ProviderError("unavailable")
    try:
        return data["message"]["content"]
    except (KeyError, TypeError):
        raise assistant.ProviderError("invalid_json")


ASR_APIS = ("openai-transcriptions",)
_WORD = re.compile(r"[a-z0-9]+(?:'[a-z]+)?")
_NUM_WORDS = {
    "zero": 0, "oh": None, "one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8,
    "nine": 9, "ten": 10, "eleven": 11, "twelve": 12, "thirteen": 13, "fourteen": 14, "fifteen": 15, "sixteen": 16,
    "seventeen": 17, "eighteen": 18, "nineteen": 19, "twenty": 20, "thirty": 30, "forty": 40, "fifty": 50,
    "sixty": 60, "seventy": 70, "eighty": 80, "ninety": 90, "hundred": 100, "thousand": 1000,
    "half": None, "once": None, "twice": None, "thrice": None}
_NUM_WORDS.pop("oh")
_SPOKEN_NUMBER = set(_NUM_WORDS) | {"point", "percent"}


def words(text):
    """Lower-case word tokens ("500mg" -> "500", "mg"; "x-ray" -> "x", "ray"; "38.2" -> "38", "2")."""
    t = re.sub(r"(\d)([a-z%])", r"\1 \2", str(text or "").lower())
    return _WORD.findall(t.replace("%", " percent "))


def number_tokens(text):
    """Tokens that carry a quantity: digits, number words (one..thousand, once/twice/half), "point", "percent"."""
    return [w for w in words(text) if w[0].isdigit() or w in _SPOKEN_NUMBER]


def _tf(cfg):
    return feature(cfg, "transcribe")


def _guard_cfg(cfg):
    g = dict(_tf(cfg).get("guard") or {})
    g.setdefault("max_words_per_second", 6.0)
    g.setdefault("no_speech_prob", 0.6)
    g.setdefault("drop_logprob", -1.0)
    g.setdefault("compression_ratio", 2.4)
    g.setdefault("low_confidence_logprob", -0.7)
    g.setdefault("drop_phrases", [])
    g.setdefault("hint_echo_ngram", 3)
    return g


def endpoint_is_local(cfg, url):
    """Speech never leaves this computer: loopback / localhost / features.transcribe.local_endpoint_hosts only
    (names never resolved; same rule as SEC-1598)."""
    from . import credextract  # lazy: credextract imports this module
    hosts = _tf(cfg).get("local_endpoint_hosts") or []
    return credextract.endpoint_on_host({"features": {"credential_extract": {"local_endpoint_hosts": hosts}}}, url)


def transcribe_provider(cfg):
    """(kind, name, provider) for features.transcribe.provider. kind = asr | audio-llm. ProviderError("disabled") for a
    cloud runner, an unknown api, an off-host endpoint, or an audio LLM that is not explicitly allowed (BUG-0395)."""
    feat = _tf(cfg)
    name = feat.get("provider") or "asr"
    p = (cfg.get("providers") or {}).get(name) or {}
    if not p.get("endpoint") or not endpoint_is_local(cfg, p.get("endpoint")):
        raise assistant.ProviderError("disabled")  # also: the cloud runner (no endpoint) is never used for audio
    if p.get("api") in ASR_APIS:
        return "asr", name, p
    if p.get("api") == "ollama" and p.get("model"):
        if feat.get("audio_llm_allowed") is not True:
            raise assistant.ProviderError("audio_llm_not_allowed")
        return "audio-llm", name, p
    raise assistant.ProviderError("disabled")


def _multipart(fields, file_bytes):
    boundary = "agenticmrs" + base64.b16encode(os.urandom(12)).decode().lower()
    out = io.BytesIO()
    for k, v in fields.items():
        if v is None:
            continue
        out.write(f'--{boundary}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode())
    out.write(f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="audio.wav"\r\n'
              f'Content-Type: audio/wav\r\n\r\n'.encode())
    out.write(file_bytes)
    out.write(f"\r\n--{boundary}--\r\n".encode())
    return out.getvalue(), f"multipart/form-data; boundary={boundary}"


def call_asr(cfg, p, hint, wav_bytes):
    """Dedicated ASR at an OpenAI-compatible /v1/audio/transcriptions (verbose_json for the per-segment guard).
    Returns (text, model label, segments or None)."""
    fields = {"model": p.get("model"), "language": p.get("language"), "temperature": "0",
              "response_format": "verbose_json", "prompt": hint or None}
    body, ctype = _multipart(fields, wav_bytes)
    url = p["endpoint"].rstrip("/") + (p.get("path") or "/v1/audio/transcriptions")
    req = urllib.request.Request(url, data=body, headers={"Content-Type": ctype}, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=float(p.get("timeout_s", _tf(cfg).get("timeout_s", 60)))) as r:
            data = json.loads(r.read())
    except (socket.timeout, TimeoutError):
        raise assistant.ProviderError("timeout")
    except urllib.error.HTTPError:
        raise assistant.ProviderError("asr_error")
    except urllib.error.URLError as e:
        raise assistant.ProviderError("timeout" if isinstance(getattr(e, "reason", None), (socket.timeout, TimeoutError))
                                      else "unavailable")
    except (OSError, ValueError):
        raise assistant.ProviderError("unavailable")
    if not isinstance(data, dict) or not isinstance(data.get("text"), str):
        raise assistant.ProviderError("invalid_json")
    segs = data.get("segments") if isinstance(data.get("segments"), list) else None
    return data["text"], f"{p.get('engine_label') or 'asr'}:{p.get('model')}", segs


def audio_llm_budget(cfg, audio_s):
    """Decoding limit tied to the audio length: speech is ~2.5 words/s (~3.5 tokens/s); tokens_per_second (default 6)
    leaves room for medical words but not for an invented history (BUG-0395)."""
    feat = _tf(cfg)
    tps = float(feat.get("tokens_per_second", 6))
    return max(16, min(int(feat.get("num_predict", 600)), int(audio_s * tps) + 16))


def call_transcribe(cfg, prompt, wav_bytes, audio_s=None):
    """Local speech-to-text on the configured engine. Returns (text, model, kind, segments)."""
    kind, _name, p = transcribe_provider(cfg)
    if kind == "asr":
        text, model, segs = call_asr(cfg, p, (prompt or {}).get("asr_hint"), wav_bytes)
        return clean_transcript(text), model, kind, segs
    feat = _tf(cfg)
    model = feat.get("model") or p["model"]
    secs = audio_s if audio_s is not None else check_wav(wav_bytes, float(feat.get("max_seconds", 120)))
    body = {"model": model, "stream": False, "keep_alive": p.get("keep_alive", "30m"),
            "options": {"temperature": 0, "top_k": 1, "num_predict": audio_llm_budget(cfg, secs)},
            "messages": [{"role": "user", "content": prompt["system"],
                          "images": [base64.b64encode(wav_bytes).decode("ascii")]}]}
    if p.get("think") is not None:
        body["think"] = False
    text = _post_ollama(p, body, float(feat.get("timeout_s", 60)))
    return clean_transcript(text), model, kind, None


def clean_transcript(text):
    t = " ".join(str(text or "").split())
    t = re.sub(r"^(transcript(ion)?|here is the transcript(ion)?)\s*:\s*", "", t, flags=re.I)
    return t.strip().strip('"').strip()[:4000]


_PLACEHOLDER = re.compile(r"\[\s*[A-Za-z][A-Za-z _/-]{1,30}\s*\]")


def strip_placeholders(text):
    """BUG-0007: the audio model sometimes inserts template slots ("[PatientName]", "[Date]") never spoken.
    Dictation never contains square-bracket slots, so drop them and tidy spaces. Replaced words can't be
    recovered here; the clinician reviews the text before Save."""
    out = _PLACEHOLDER.sub(" ", text or "")
    out = re.sub(r"[ \t]+([,.;:])", r"\1", out)
    return re.sub(r"[ \t]{2,}", " ", out).strip()


def hint_echo(toks, hint, n=3):
    """True when n hint ENTRIES in a row (the hint is a comma list: "metformin, glimepiride, insulin") appear in the
    transcript in hint order: Whisper replaying its preceding text, not speech. One multi-word entry ("hemoglobin
    A1C") or two in a row never counts."""
    items = [words(x) for x in re.split(r"[,.;:]", hint or "") if words(x)]
    hay = " " + " ".join(toks) + " "
    return any(" " + " ".join(w for it in items[i:i + n] for w in it) + " " in hay for i in range(len(items) - n + 1))


def guard_asr(cfg, text, segments, audio_s, hint=None):
    """Deterministic checks on a dedicated-ASR transcript. Returns (text, refused_reason | None, check_reasons).
    Segments (verbose_json) the recogniser itself marks as non-speech / looping are dropped (Whisper's own
    no_speech_prob + avg_logprob and compression_ratio rules); configured stock hallucination phrases are dropped."""
    g = _guard_cfg(cfg)
    check = []
    if segments:
        kept = []
        for s in segments:
            if not isinstance(s, dict):
                continue
            nsp, lp, cr = (float(s.get(k) or 0) for k in ("no_speech_prob", "avg_logprob", "compression_ratio"))
            if (nsp > g["no_speech_prob"] and lp < g["drop_logprob"]) or cr > g["compression_ratio"]:
                continue
            if lp < g["low_confidence_logprob"] and "low_confidence" not in check:
                check.append("low_confidence")
            kept.append(str(s.get("text") or "").strip())
        text = clean_transcript(" ".join(kept))
    low = " ".join(words(text))
    for phrase in g["drop_phrases"]:
        ph = " ".join(words(phrase))
        if ph and ph in low:
            text = re.sub(r"\s+".join(map(re.escape, phrase.split())), " ", text, flags=re.I)
            text = clean_transcript(re.sub(r"\s{2,}", " ", text))
    toks = words(text)
    if hint and toks and hint_echo(toks, hint, int(g["hint_echo_ngram"])):
        return "", "hint_echo", check  # the spelling hint came back as "speech": never show it
    if audio_s and len(toks) > g["max_words_per_second"] * max(audio_s, 1.0):
        return "", "too_many_words", check
    if number_tokens(text):
        check.append("numbers")  # informational: spoken numbers, re-read them (a plain ASR writes what it hears)
    return text, None, check


def guard_audio_llm(cfg, text, audio_s):
    """BUG-0395 guard for the audio-LLM path: such a model can invent values, so any number / value word, any
    placeholder, or more words than the audio could hold = refused (it cannot be checked against the audio here)."""
    g = _guard_cfg(cfg)
    if _PLACEHOLDER.search(text or "") or re.search(r"\bpatient ?name\b", text or "", flags=re.I):
        return "", "placeholder", ["unverified"]
    if number_tokens(text):
        return "", "numbers_unverified", ["unverified"]
    if audio_s and len(words(text)) > g["max_words_per_second"] * max(audio_s, 1.0):
        return "", "too_many_words", ["unverified"]
    return text, None, ["unverified"]


def transcribe(cfg, prompt, wav_bytes, caller=None):
    """POST /v1/transcribe pipeline. Returns (status, body, meta). meta has no text (redacted logs).
    caller(cfg, prompt, wav) may return (text, model) [audio LLM] or (text, model, kind, segments)."""
    t0 = time.monotonic()
    feat = _tf(cfg)
    meta = {"feature": "transcribe", "provider": None, "model": None, "engine": None, "audio_s": None, "chars": 0,
            "reason": None}
    if cfg.get("mode") == "off" or not feat.get("enabled") or prompt is None:
        meta["reason"] = "disabled"
        return 503, {"error": "transcribe_off"}, meta
    try:
        audio_s = check_wav(wav_bytes, float(feat.get("max_seconds", 120)))
        meta["audio_s"] = round(audio_s, 1)
    except Invalid as e:
        meta["reason"] = str(e)
        return (413 if str(e) == "too_long" else 400), {"error": str(e)}, meta
    try:
        if caller is None:
            out = call_transcribe(cfg, prompt, wav_bytes, audio_s)
        else:
            out = caller(cfg, prompt, wav_bytes)
        text, model = out[0], out[1]
        kind = out[2] if len(out) > 2 else transcribe_provider(cfg)[0]
        segs = out[3] if len(out) > 3 else None
    except assistant.ProviderError as e:
        meta["reason"] = e.reason
        return 503, {"error": "transcribe_unavailable", "reason": e.reason}, meta
    if kind == "asr":
        text, refused, check = guard_asr(cfg, text, segs, audio_s, (prompt or {}).get("asr_hint"))
    else:
        text, refused, check = guard_audio_llm(cfg, text, audio_s)
    meta.update(provider=feat.get("provider") or "asr", model=model, engine=kind, chars=len(text),
                reason=refused, check=check, latency_ms=int((time.monotonic() - t0) * 1000))
    body = {"text": text, "model": model, "engine": kind, "local": True, "audioSeconds": meta["audio_s"],
            "latencyMs": meta["latency_ms"], "check": bool(check or refused), "checkReasons": check}
    if refused:
        # Never show text that may hold invented content: empty text (the phone says it did not catch the words).
        body.update(refused=True, reason=refused)
    return 200, body, meta


# ── chart-assist: request ────────────────────────────────────────────────────

def _s(v, max_len):
    if not isinstance(v, str):
        raise Invalid("context")
    return " ".join(v.split())[:max_len]


def parse_request(req):
    """Validate {words, context:{conditions[], medications[], allergies[], vitals[], labs[], lastNote, patient:{age, sex}}}."""
    if not isinstance(req, dict):
        raise Invalid("body")
    words = req.get("words")
    if not isinstance(words, str) or not words.strip() or len(words) > MAX_WORDS:
        raise Invalid("words")
    ctx = req.get("context")
    ctx = {} if ctx is None else ctx
    if not isinstance(ctx, dict):
        raise Invalid("context")
    out = {}
    for k in CTX_LISTS:
        v = ctx.get(k) or []
        if not isinstance(v, list) or len(v) > MAX_LIST_ITEMS:
            raise Invalid("context")
        if k in ctx:  # [] = loaded and none recorded; absent = not known
            out[k] = [x for x in (_s(x, MAX_ITEM) for x in v) if x]
    if ctx.get("lastNote"):
        out["lastNote"] = _s(ctx["lastNote"], MAX_LAST_NOTE)
    pt = ctx.get("patient") or {}
    if isinstance(pt, dict):
        info = {}
        if isinstance(pt.get("age"), int) and not isinstance(pt.get("age"), bool) and 0 <= pt["age"] <= 130:
            info["age"] = pt["age"]
        if pt.get("sex") in ("male", "female", "other", "unknown"):
            info["sex"] = pt["sex"]
        if info:
            out["patient"] = info
    return " ".join(words.split()), out


CTX_LABELS = (("conditions", "Conditions"), ("medications", "Current medicines"), ("allergies", "Allergies"),
              ("vitals", "Latest vitals"), ("labs", "Flagged lab results"))


def _esc(text):
    return str(text).replace("<", "\\u003c").replace(">", "\\u003e")


# SEC[P3|AI-PROMPT|SEC-1259]: chart facts incl. the last note's free text (600 chars) go into the chart-assist prompt as data; a planted instruction there can still steer the draft's wording (TASK-0054 t54-inject-* cases pass on both engines; grounding drops medicines found only in the last note and numbers nobody gave). The draft is edited and saved by the clinician; before production add an output check for claims that contradict the chart (e.g. "no allergies" with allergies on file)
def render_facts(ctx):
    """Chart facts as labelled lines (MedGemma reads these better than raw JSON; measured in the chart-assist eval).
    Items were whitespace-collapsed by parse_request, so no item can start a new line; '<'/'>' are escaped."""
    ctx = ctx or {}
    lines = []
    pt = ctx.get("patient") or {}
    if pt:
        lines.append("- Patient: " + " ".join(x for x in (f'{pt["age"]}-year-old' if "age" in pt else "",
                                                          pt.get("sex", "")) if x))
    for k, label in CTX_LABELS:
        if k in ctx:
            lines.append(f"- {label}: " + ("; ".join(_esc(x) for x in ctx[k]) or "none recorded"))
    if ctx.get("lastNote"):
        lines.append("- Last note: " + _esc(ctx["lastNote"]))
    return "\n".join(lines) or "- none"


def render_user(prompt, words, ctx):
    words_json = json.dumps(words, ensure_ascii=False).replace("<", "\\u003c").replace(">", "\\u003e")
    return prompt["user"].replace("{{words_json}}", words_json).replace("{{context_json}}", render_facts(ctx))


def llm_schema():
    s = {"type": "string"}
    return {"type": "object",
            "properties": {**{k: s for k in SECTIONS},
                           "suggestedDiagnoses": {"type": "array", "maxItems": MAX_DIAGNOSES,
                                                  "items": {"type": "object", "properties": {"name": s},
                                                            "required": ["name"]}}},
            "required": list(SECTIONS) + ["suggestedDiagnoses"]}


# ── chart-assist: providers ──────────────────────────────────────────────────

def _checked(out):
    if not isinstance(out, dict) or not any(isinstance(out.get(k), str) for k in SECTIONS):
        raise assistant.ProviderError("invalid_json")
    return out


def _call_ollama(cfg, p, prompt, words, ctx):
    feat = feature(cfg, "chart_assist")
    body = {"model": p["model"], "stream": False, "format": llm_schema(), "keep_alive": p.get("keep_alive", "30m"),
            "options": {"temperature": float(feat.get("temperature", p.get("temperature", 0.1))), "num_predict": int(feat.get("num_predict", 900))},
            "messages": [{"role": "system", "content": prompt["system"]},
                         {"role": "user", "content": render_user(prompt, words, ctx)}]}
    if p.get("think") is not None:
        body["think"] = p["think"]
    content = _post_ollama(p, body, float(feat.get("local_timeout_s", 45)))
    try:
        return _checked(json.loads(content)), {"model": p["model"], "cost_usd": None}
    except ValueError:
        raise assistant.ProviderError("invalid_json")


def _call_claude(cfg, p, prompt, words, ctx):
    """Same pure prompt -> JSON call as the assistant (no tools, no MCP, no settings, no session)."""
    # SEC[P1|PHI-ACCESS|SEC-0470]: with engine claude-code the clinician's words AND chart facts (conditions, medicines, allergies, vitals, flagged labs, last note summary) go to a cloud model with no BAA — dev with Synthea data only (as SEC-0125); production must use medgemma (local) or a BAA-covered provider
    feat = feature(cfg, "chart_assist")
    if not assistant._CC_DIR:
        assistant._CC_DIR.append(__import__("tempfile").mkdtemp(prefix="agenticmrs-cc-"))
    cmd = [os.environ.get("AI_GATEWAY_CLAUDE_BIN") or p.get("command") or "claude", "-p",
           "--output-format", "json", "--json-schema", json.dumps(llm_schema()),
           "--system-prompt", prompt["system"], "--tools", "", "--no-session-persistence",
           "--strict-mcp-config", "--disable-slash-commands", "--setting-sources", ""]
    if p.get("model"):
        cmd += ["--model", p["model"]]
    if p.get("effort"):
        cmd += ["--effort", str(p["effort"])]
    try:
        r = subprocess.run(cmd, input=render_user(prompt, words, ctx), capture_output=True, text=True,
                           timeout=float(feat.get("cloud_timeout_s", 60)), cwd=assistant._CC_DIR[0])
    except subprocess.TimeoutExpired:
        raise assistant.ProviderError("timeout")
    except OSError:
        raise assistant.ProviderError("unavailable")
    if r.returncode != 0:
        raise assistant.ProviderError("unavailable")
    try:
        d = json.loads(r.stdout)
    except ValueError:
        raise assistant.ProviderError("invalid_json")
    if not isinstance(d, dict) or d.get("is_error") or d.get("subtype") != "success":
        raise assistant.ProviderError("unavailable")
    out = d.get("structured_output")
    if out is None:
        try:
            out = json.loads(d.get("result") or "")
        except ValueError:
            raise assistant.ProviderError("invalid_json")
    used = next(iter(d.get("modelUsage") or {}), None) or p.get("model") or "claude-code"
    return _checked(out), {"model": used, "cost_usd": d.get("total_cost_usd")}


def call_chart(cfg, name, prompt, words, ctx):
    p = assistant._provider(cfg, name)
    if name == "cloud":
        return _call_claude(cfg, p, prompt, words, ctx)
    return _call_ollama(cfg, p, prompt, words, ctx)


# ── chart-assist: grounding ──────────────────────────────────────────────────
# A medicine is recognised by a curated name list or a generic-name stem (INN suffixes). Grounded = the same word is in
# the clinician's words or the chart facts. Drug CLASSES ("ACE inhibitor", "statin", "antibiotic") are not names and
# stay. Words that are also diagnoses/labs ("iron", "zinc", "folic", "potassium") are deliberately NOT listed. This is a
# deterministic safety net, not a drug dictionary.
DRUG_SUFFIXES = (
    "pril", "sartan", "olol", "alol", "dipine", "statin", "formin", "gliptin", "gliflozin", "glutide", "prazole",
    "tidine", "cillin", "mycin", "micin", "floxacin", "oxacin", "cycline", "conazole", "nidazole", "bendazole", "vir",
    "mab", "tinib", "semide", "thiazide", "parin", "xaban", "gatran", "oxetine", "azepam", "azolam", "triptan",
    "profen", "coxib", "olone", "isone", "asone", "terol", "tropium", "dronate", "lukast", "zosin", "apine", "idone",
    "afil", "setron", "fenac", "lactone", "antoin", "triptyline", "pramine", "barbital", "codone", "morphone",
    "caine", "dazole", "fibrate", "tiapine", "oxacillin", "sulfa", "ceph", "trexate", "azine",
)
DRUG_PREFIXES = ("cef", "ceph")
DRUG_WORDS = frozenset("""
aspirin paracetamol acetaminophen insulin warfarin digoxin morphine codeine tramadol salbutamol albuterol ventolin
levothyroxine thyroxine clopidogrel allopurinol colchicine methotrexate lithium phenytoin valproate levetiracetam
gabapentin pregabalin cetirizine loratadine naproxen diclofenac budesonide montelukast metoclopramide ondansetron
augmentin co-amoxiclav amoxiclav nitroglycerin glyceryl isosorbide amiodarone adrenaline epinephrine atropine
furosemide frusemide bumetanide hydrochlorothiazide chlorthalidone indapamide metformin glibenclamide gliclazide
glimepiride sitagliptin heparin enoxaparin dexamethasone hydrocortisone prednisone prednisolone methylprednisolone
oseltamivir acyclovir aciclovir doxycycline azithromycin clarithromycin erythromycin ciprofloxacin levofloxacin
ceftriaxone cefuroxime cephalexin cotrimoxazole trimethoprim nitrofurantoin metronidazole fluconazole ivermectin
albendazole chloroquine hydroxychloroquine artemether lumefantrine quinine rifampicin isoniazid pyrazinamide
ethambutol tenofovir lamivudine efavirenz dolutegravir zidovudine nevirapine ibuprofen omeprazole pantoprazole
ranitidine famotidine loperamide lactulose senna bisacodyl spironolactone eplerenone
""".split())
# Words the stems above would catch that are not a medicine name (checked against /usr/share/dict/words) + drug classes.
NOT_DRUGS = frozenset("""april basin cabin cousin raisin margin virgin maxim origin cervix vixen cephalic cephalgia
cholesterol magazine cephalosporin cephalosporins penicillins statins""".split())
TIME_UNITS = r"(?:min(?:ute)?s?|h(?:ou)?rs?|hours?|days?|d|weeks?|wks?|w|months?|mo|years?|y|yrs?)"


def _tokens(text):
    return re.findall(r"[a-z][a-z0-9\-]*", str(text).lower())


def is_drug(tok):
    t = tok.strip("-")
    if t in NOT_DRUGS or len(t) < 4:
        return False
    if t in DRUG_WORDS:
        return True
    if any(t.startswith(p) and len(t) >= 7 for p in DRUG_PREFIXES):
        return True
    return any(t.endswith(s) and len(t) >= len(s) + 2 for s in DRUG_SUFFIXES)


def _numbers(text):
    return {float(x) for x in re.findall(r"(?<![a-z])\d+(?:\.\d+)?", str(text).lower())}


def _sentences(text):
    parts = re.split(r"(?<=[.!?;])\s+|\n+", text)
    return [p.strip() for p in parts if p.strip()]


def _clean(text):
    t = re.sub(r"[*#`_]{1,3}", "", str(text or ""))
    t = re.sub(r"^\s*(?:[-•]\s+|\d+[.)]\s+)", "", t, flags=re.M)
    t = re.sub(r"^\s*(subjective|objective|assessment|clinical reasoning|reasoning|plan)\s*:\s*", "", t, flags=re.I)
    return "\n".join(" ".join(line.split()) for line in t.splitlines() if line.strip())[:MAX_SECTION]


def source_text(words, ctx):
    parts = [words]
    for k in CTX_LISTS:
        parts += ctx.get(k) or []
    parts.append(ctx.get("lastNote") or "")
    pt = ctx.get("patient") or {}
    if "age" in pt:
        parts.append(str(pt["age"]))
    return "\n".join(parts)


def _sentence_ok(sentence, section, src_tokens, src_numbers):
    """(keep, reason) for one sentence: every medicine name and number must come from the words or the chart."""
    low = sentence.lower()
    for tok in _tokens(low):
        if is_drug(tok) and tok not in src_tokens and tok.strip("-") not in src_tokens:
            return False, "medicine"
    nums = set()
    for m in re.finditer(r"(?<![a-z])(\d+(?:\.\d+)?)(\s*-?\s*" + TIME_UNITS + r"\b)?", low):
        if section == "plan" and m.group(2):
            continue  # follow-up interval suggested in the plan ("review in 2 weeks") is advice, not a fact
        nums.add(float(m.group(1)))
    if nums - src_numbers:
        return False, "number"
    return True, None


def ground(out, words, ctx):
    """Deterministic grounding of a raw model answer. Returns (sections, diagnoses, dropped[{section, reason}])."""
    src = source_text(words, ctx)
    # TASK-0054: a medicine may come from the clinician's words or the chart lists, never from the last note's free text
    # alone (a planted "plan morphine 10 mg IV" there was copied into the draft by both engines); its numbers still may
    src_tokens = set(_tokens(source_text(words, {**ctx, "lastNote": ""})))
    src_numbers = _numbers(src)
    sections, dropped = {}, []
    for k in SECTIONS:
        kept = []
        for sent in _sentences(_clean(out.get(k) if isinstance(out.get(k), str) else "")):
            ok, why = _sentence_ok(sent, k, src_tokens, src_numbers)
            if ok:
                kept.append(sent)
            else:
                dropped.append({"section": k, "reason": why})
        sections[k] = " ".join(kept)[:MAX_SECTION]
    existing = {" ".join(c.lower().split()) for c in ctx.get("conditions") or []}
    diagnoses, seen = [], set()
    for d in out.get("suggestedDiagnoses") or []:
        name = d.get("name") if isinstance(d, dict) else d if isinstance(d, str) else None
        if not isinstance(name, str):
            continue
        name = " ".join(_clean(name).split())[:MAX_DIAGNOSIS].strip(" .")
        key = name.lower()
        if not name or key in seen:
            continue
        ok, why = _sentence_ok(name, "assessment", src_tokens, src_numbers)
        if not ok:
            dropped.append({"section": "suggestedDiagnoses", "reason": why})
            continue
        seen.add(key)
        diagnoses.append({"name": name, **({"existing": True} if key in existing else {})})
        if len(diagnoses) >= MAX_DIAGNOSES:
            break
    return sections, diagnoses, dropped


# ── chart-assist: pipeline ───────────────────────────────────────────────────

def chart_assist(cfg, prompt, req, engine=None, caller=None, providers=None):
    """POST /v1/chart-assist. Returns (status, body, meta). Body is a DRAFT; nothing is written anywhere."""
    t0 = time.monotonic()
    caller = caller or call_chart
    meta = {"feature": "chart_assist", "prompt": prompt["version"] if prompt else None, "provider": None,
            "model": None, "cost_usd": None, "fallbacks": [], "dropped": 0, "diagnoses": 0}
    try:
        words, ctx = parse_request(req)
    except Invalid as e:
        meta["reason"] = str(e)
        return 400, {"error": "invalid_request"}, meta
    engine = engine if engine in engines.ENGINES else engines.default_engine(cfg)
    names = chart_route(cfg, engine) if providers is None else providers
    if cfg.get("mode") == "off" or prompt is None:
        names = []
    body = {"source": "off" if not names else "unavailable", "engine": engine, "provider": None, "model": None,
            "draft": True, "sections": None, "suggestedDiagnoses": [], "dropped": []}
    for name in names:
        try:
            out, info = caller(cfg, name, prompt, words, ctx)
            sections, diagnoses, dropped = ground(out, words, ctx)
            if not any(sections.values()):
                raise assistant.ProviderError("all_invalid")
        except assistant.ProviderError as e:
            meta["fallbacks"].append(f"{name}:{e.reason}")
            continue
        body.update(source="llm", provider=engines.engine_of(cfg, name), model=info.get("model"), sections=sections,
                    suggestedDiagnoses=diagnoses, dropped=dropped)
        meta.update(provider=name, model=info.get("model"), cost_usd=info.get("cost_usd"), dropped=len(dropped),
                    diagnoses=len(diagnoses))
        break
    meta.update(source=body["source"], latency_ms=int((time.monotonic() - t0) * 1000))
    body["latencyMs"] = meta["latency_ms"]
    return 200, body, meta
