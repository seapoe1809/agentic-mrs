# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""AI label check (TASK-0075 §2): POST /v1/med-label. One JPEG/PNG photo of a medicine label -> structured EXTRACTION.

CLAUDE.md rule 3: the model only copies printed text into a fixed JSON schema. It is never told the order or the patient
(the order / patient uuids of the dose context are only signed into the token, never put in a prompt)
and never asked whether anything matches; there is no "match" field. The MAR module (1.7.0) compares deterministically.
Any timeout, refusal, unparsable or schema-invalid output becomes legible:false (reason says why); a partial answer is
never passed on. Engine: the engine switch (medgemma -> the local vision provider, claude-code -> providers.cloud), the
same routing as chart-assist. The image is held in memory only: no file, no temp file, no log line carries it (the
log meta below is counts and fixed-vocabulary words only; tests/test_medlabel.py proves both).
"""
import base64
import binascii
import hashlib
import hmac
import io
import json
import os
import pathlib
import re
import secrets
import struct
import subprocess
import time
import warnings

from . import assistant, charting, engine as engines

# SEC[P4|DEPENDENCY|SEC-1571]: the re-encode (SEC-1556 fix) decodes untrusted photos in-process with Pillow (libjpeg / libpng / zlib): a decoder CVE runs in the gateway process (host user in dev, host networking). Pixel limit + format pin + real-size check bound it; not sandboxed (no subprocess / seccomp) and the host process uses whatever Pillow the host has (container pins 11.0.0). Before production: pinned Pillow in the container only, CVE watch (dependabot / pip-audit), decode in a sandboxed worker (owner: setup)
try:  # SEC-1556: decode + re-encode every photo (Pillow); without it the feature is off (fail closed)
    from PIL import Image, ImageOps
except ImportError:  # pragma: no cover - the Dockerfile and host.sh both need Pillow
    Image = ImageOps = None

CONTRACT = "med-label.v1"
TEXT_FIELDS = {"drug_name": 80, "generic_name": 80, "form": 40, "route": 40, "patient_name": 80,
               "patient_identifier": 40}
FIELDS = ("drug_name", "generic_name", "strength", "form", "route", "patient_name", "patient_identifier", "expiry")
UNITS = ("mg", "mcg", "g", "mL", "units", "IU", "mEq", "mmol", "%", "mg/mL", "mcg/mL", "g/mL", "units/mL", "mEq/mL",
         "mmol/mL", "mg/5 mL", "mcg/hr", "mg/hr")
_UNIT_KEY = {u.lower().replace(" ", ""): u for u in UNITS}
_UNIT_KEY.update({"µg": "mcg", "μg": "mcg", "ug": "mcg", "unit": "units", "u": "units", "ml": "mL", "iu": "IU",
                  "µg/ml": "mcg/mL", "μg/ml": "mcg/mL", "ug/ml": "mcg/mL", "µg/hr": "mcg/hr", "ug/hr": "mcg/hr",
                  "mcg/h": "mcg/hr", "mg/h": "mg/hr", "unit/ml": "units/mL", "u/ml": "units/mL"})
MONTHS = {m: i + 1 for i, m in enumerate("jan feb mar apr may jun jul aug sep oct nov dec".split())}
_EXP_WORDS = re.compile(r"^\s*(?:exp(?:iry|\.|iration)?(?:\s*date)?|use\s*by|use\s*before|best\s*before|bb)\s*[:.]?\s*", re.I)
MIME = {"image/jpeg": "jpeg", "image/png": "png"}
MIN_SIDE, MAX_SIDE = 64, 4096
TOKEN_VERSION = 2  # v2 (SEC-1563): the payload also binds the dose context (order + patient uuid)
UUID_RE = re.compile(r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}")
CONTEXT_KEYS = ("order", "patient")
KEY_BYTES = 32
DEFAULT_KEY_FILE = "../data/secrets/med-label-hmac.key"  # relative to config.yaml; created by `make secrets`


class Invalid(ValueError):
    pass


def feature(cfg):
    return charting.feature(cfg, "med_label")


def max_bytes(cfg):
    return int(feature(cfg).get("max_bytes", 1048576))


def flag(cfg):
    return cfg.get("mode") != "off" and bool(feature(cfg).get("enabled"))


def key_path(cfg):
    """Path of the HMAC key file K (never its value): env AI_GATEWAY_MED_LABEL_KEY_FILE, else
    features.med_label.token_key_file (relative to config.yaml), else DEFAULT_KEY_FILE."""
    p = os.environ.get("AI_GATEWAY_MED_LABEL_KEY_FILE") or feature(cfg).get("token_key_file") or DEFAULT_KEY_FILE
    return os.path.join(cfg.get("_base") or ".", p)


# SEC[P2|SECRETS|SEC-1570]: the med-label HMAC key K is a plaintext 32-byte file (docker/data/secrets/med-label-hmac.key, `make secrets`, mode 640 / dir 750 so the backend's container uid can read it via group_add) shared by the ai-gateway and the MAR module: no rotation (the gateway reads it once at start, the module on each labelled dose save via a GP path (SEC-1562); rotating = new file + restart both, tokens in flight then fail as not_done), no key id in the token, no secret store / KMS, readable by every process of the owning host user and group and by anyone with the host disk or a backup of docker/data. Before production: a secret store (Vault / KMS / docker secret with uid mapping), a key id + overlap window for rotation, mode 600 owned by the service uid (owner: setup; TASK-0075)
def load_key(cfg):
    """K (bytes) or None when missing / unreadable / shorter than 32 bytes: then the feature is off (503). Read once,
    never logged, never returned."""
    try:
        k = pathlib.Path(key_path(cfg)).read_bytes()
    except OSError:
        return None
    return k if len(k) >= KEY_BYTES else None


def may_use(cfg, persona):
    """Caller holds ALL features.med_label.privileges (or a superuser role). Fail closed: no list = nobody."""
    privs = feature(cfg).get("privileges")
    if set(persona.get("roles") or ()) & set((cfg.get("persona") or {}).get("superuser_roles") or ()):
        return True
    if not isinstance(privs, list):
        return False
    return set(privs) <= set(persona.get("privileges") or ())


def load_prompt(cfg):
    try:
        return charting.load_prompt_file(cfg, feature(cfg).get("prompt") or "prompts/med-label.v2.md")
    except (OSError, IndexError):
        return None


# ── image ────────────────────────────────────────────────────────────────────

def decode_json_image(req):
    """{"image": "<base64>" | "data:image/jpeg;base64,..."} -> bytes."""
    if not isinstance(req, dict) or not isinstance(req.get("image"), str) or set(req) - {"image"}:
        raise Invalid("invalid_request")
    s = req["image"]
    if s.startswith("data:"):
        s = s.partition(",")[2]
    try:
        return base64.b64decode(s, validate=True)
    except (binascii.Error, ValueError):
        raise Invalid("invalid_image")


def _png_size(b):
    if len(b) < 24 or b[12:16] != b"IHDR":
        raise Invalid("invalid_image")
    return struct.unpack(">II", b[16:24])


def _jpeg_size(b):
    i = 2
    while i + 9 < len(b):
        if b[i] != 0xFF:
            raise Invalid("invalid_image")
        marker = b[i + 1]
        if marker in (0xD8, 0x01) or 0xD0 <= marker <= 0xD7:
            i += 2
            continue
        seg = struct.unpack(">H", b[i + 2:i + 4])[0]
        if 0xC0 <= marker <= 0xCF and marker not in (0xC4, 0xC8, 0xCC):
            h, w = struct.unpack(">HH", b[i + 5:i + 9])
            return w, h
        i += 2 + seg
    raise Invalid("invalid_image")


def check_image(data, cfg, declared=None):
    """Validate size, type (magic bytes; must equal the declared type if any) and dimensions. Returns (mime, w, h)."""
    if not data:
        raise Invalid("invalid_image")
    if len(data) > max_bytes(cfg):
        raise Invalid("too_large")
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        mime, (w, h) = "image/png", _png_size(data)
    elif data[:3] == b"\xff\xd8\xff":
        mime, (w, h) = "image/jpeg", _jpeg_size(data)
    else:
        raise Invalid("invalid_image")
    if declared and declared != mime:
        raise Invalid("invalid_image")
    if not (MIN_SIDE <= w <= MAX_SIDE and MIN_SIDE <= h <= MAX_SIDE):
        raise Invalid("image_dimensions")
    return mime, w, h


def reencode(data, mime):
    """SEC-1556: decode the photo with Pillow (pixel limit = MAX_SIDE^2; DecompressionBombWarning is an error), check
    the REAL decoded size, apply the EXIF orientation, then re-encode a clean baseline JPEG with no EXIF / ICC / XMP /
    comments / trailing bytes. Only these new bytes reach a model. Returns (jpeg_bytes, w, h) or raises Invalid."""
    if Image is None:
        raise Invalid("no_decoder")
    Image.MAX_IMAGE_PIXELS = MAX_SIDE * MAX_SIDE
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            src = Image.open(io.BytesIO(data), formats=[MIME[mime].upper()])
            w, h = src.size
            if not (MIN_SIDE <= w <= MAX_SIDE and MIN_SIDE <= h <= MAX_SIDE):
                raise Invalid("image_dimensions")
            src.load()
            img = ImageOps.exif_transpose(src)
    except Invalid:
        raise
    except (Image.DecompressionBombError, Image.DecompressionBombWarning):
        raise Invalid("image_dimensions")
    except Exception:  # truncated / corrupt / polyglot stream: Pillow raises many types (OSError, SyntaxError, ...)
        raise Invalid("invalid_image")
    if img.mode in ("RGBA", "LA", "PA") or (img.mode == "P" and "transparency" in img.info):
        rgba = img.convert("RGBA")
        img = Image.new("RGB", rgba.size, (255, 255, 255))
        img.paste(rgba, mask=rgba.getchannel("A"))
    elif img.mode != "RGB":
        img = img.convert("RGB")
    out = io.BytesIO()
    img.save(out, "JPEG", quality=90)  # no exif= / icc_profile= arguments: nothing but pixels
    return out.getvalue(), img.width, img.height


# ── dose context (SEC-1563; spec: TASK-0075 "Token bound to order + patient") ─────────────────────────────────

def parse_context(query):
    """Query string of POST /v1/med-label -> (order, patient). Exactly `order` and `patient`, each once, each
    uuid-shaped (8-4-4-4-12 hex); anything else (missing, repeated, extra keys, other shapes) raises
    Invalid("invalid_context"). The gateway only BINDS them into the token; it never checks them against OpenMRS (the
    MAR module compares them with the dose's order + the encounter's patient) and never shows them to the model."""
    from urllib.parse import parse_qs
    try:
        q = parse_qs(query or "", keep_blank_values=True, strict_parsing=bool(query), max_num_fields=4)
    except ValueError:
        raise Invalid("invalid_context")
    if set(q) != set(CONTEXT_KEYS) or any(len(q[k]) != 1 for k in CONTEXT_KEYS):
        raise Invalid("invalid_context")
    order, patient = q["order"][0], q["patient"][0]
    if not (is_uuid(order) and is_uuid(patient)):
        raise Invalid("invalid_context")
    return order, patient


def is_uuid(v):
    return isinstance(v, str) and UUID_RE.fullmatch(v) is not None


# ── signed extraction token (SEC-1553; spec: TASK-0075 "Signed extraction token") ─────────────────────────────

def _b64u(b):
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode("ascii")


def _unb64u(s):
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def canonical(payload):
    """Canonical JSON: sorted keys, no spaces, UTF-8 (non-ASCII kept as UTF-8, not \\u escapes)."""
    return json.dumps(payload, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False).encode("utf-8")


def sign(key, label, legible, engine, model, user, image, order, patient, now=None, nonce=None):
    """token = base64url(payload) + "." + base64url(HMAC-SHA256(K, payload)), base64url WITHOUT padding.
    payload = {v: 2, label, legible, engine, model, user, order, patient, iat, nonce (128-bit hex), img (sha256 hex of
    the image bytes as the caller sent them)}. order / patient = the dose context the phone sent (uuid-shaped, checked
    by parse_context). The MAC is over the exact payload bytes the token carries (verify those, then parse)."""
    if not (is_uuid(order) and is_uuid(patient)):
        raise Invalid("invalid_context")
    payload = {"v": TOKEN_VERSION, "label": label, "legible": bool(legible), "engine": engine, "model": model,
               "user": user, "order": order, "patient": patient, "iat": int(time.time() if now is None else now),
               "nonce": nonce or secrets.token_hex(16), "img": hashlib.sha256(image).hexdigest()}
    body = canonical(payload)
    return _b64u(body) + "." + _b64u(hmac.new(key, body, hashlib.sha256).digest())


def verify(key, token):
    """Reference verifier (the MAR module implements its own, plus user / order / patient / iat / nonce checks). Returns
    the payload dict or None (also for v1 tokens and v2 without a uuid-shaped order / patient). Constant-time MAC
    compare."""
    try:
        p, _, m = token.partition(".")
        body, mac = _unb64u(p), _unb64u(m)
    except (AttributeError, ValueError, binascii.Error):
        return None
    if not hmac.compare_digest(mac, hmac.new(key, body, hashlib.sha256).digest()):
        return None
    try:
        out = json.loads(body.decode("utf-8"))
    except ValueError:
        return None
    if not isinstance(out, dict) or out.get("v") != TOKEN_VERSION:
        return None
    return out if is_uuid(out.get("order")) and is_uuid(out.get("patient")) else None


# ── schema ───────────────────────────────────────────────────────────────────

def llm_schema():
    """What the model must return (flat: MedGemma via Ollama fills a flat schema reliably; nested anyOf it did not)."""
    s = lambda n: {"type": ["string", "null"], "maxLength": n}  # noqa: E731
    conf = {"type": "object", "additionalProperties": False,
            "properties": {k: {"type": "number", "minimum": 0, "maximum": 1} for k in FIELDS},
            "required": list(FIELDS)}
    props = {"legible": {"type": "boolean"}, **{k: s(n) for k, n in TEXT_FIELDS.items()},
             "strength_value": {"type": ["number", "null"]}, "strength_unit": {"type": ["string", "null"], "maxLength": 16},
             "strength_text": {"type": ["string", "null"], "maxLength": STRENGTH_TEXT_MAX},
             "expiry_text": {"type": ["string", "null"], "maxLength": 40}, "confidence": conf}
    return {"type": "object", "additionalProperties": False, "properties": props, "required": list(props)}


def _date(y, m, d=None):
    y = y + 2000 if y < 100 else y
    if not (2000 <= y <= 2100 and 1 <= m <= 12) or (d is not None and not 1 <= d <= 31):
        return None
    return f"{y:04d}-{m:02d}" + (f"-{d:02d}" if d is not None else "")


def parse_expiry(text):
    """Printed expiry text -> "YYYY-MM-DD" | "YYYY-MM" | None. Deterministic (the model only copies the text; MedGemma
    dropped printed days when asked to convert, eval 2026-12-19). Ambiguous day/month orders (03/04/2027: India
    DD/MM vs US MM/DD) -> None, never a guess."""
    if not text:
        return None
    t = _EXP_WORDS.sub("", text).strip().lower().rstrip(".")
    t = re.sub(r"\s+", " ", t)
    m = re.fullmatch(r"(\d{4})[-/.](\d{1,2})(?:[-/.](\d{1,2}))?", t)
    if m:
        return _date(int(m[1]), int(m[2]), int(m[3]) if m[3] else None)
    m = re.fullmatch(r"(\d{1,2})[-/.](\d{4}|\d{2})", t)
    if m:
        return _date(int(m[2]), int(m[1]))
    m = re.fullmatch(r"(\d{1,2})[-/. ]([a-z]{3})[a-z]*[-/. ,]*(\d{4}|\d{2})", t)
    if m and m[2] in MONTHS:
        return _date(int(m[3]), MONTHS[m[2]], int(m[1]))
    m = re.fullmatch(r"([a-z]{3})[a-z]*[-/. ]*(\d{1,2})?,?[-/. ]*(\d{4})", t)
    if m and m[1] in MONTHS:
        return _date(int(m[3]), MONTHS[m[1]], int(m[2]) if m[2] else None)
    m = re.fullmatch(r"(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})", t)
    if m:
        a, b, y = int(m[1]), int(m[2]), int(m[3])
        if a == b:
            return _date(y, a, b)
        if a > 12 >= b:
            return _date(y, b, a)  # DD/MM/YYYY
        if b > 12 >= a:
            return _date(y, a, b)  # MM/DD/YYYY
    return None


STRENGTH_TEXT_MAX = 60
_STRENGTH_TEXT_OK = re.compile(r"[0-9A-Za-z\u00b5\u03bc.,/+%() \t-]*")
_SHARED_DEN = re.compile(r"^(.*?)\s*(?:/|\bper\b)\s*(?:\d+(?:\.\d+)?)?\s*(?:ml|l)\s*$", re.I)
_COMPONENT = re.compile(r"\s*\d{1,3}(?:,\d{3})+(?:\.\d+)?\s*[a-z%\u00b5\u03bc]*\s*|\s*\d+(?:\.\d+)?\s*[a-z%\u00b5\u03bc]*\s*", re.I)
_VOLUME = {"ml", "l"}


def is_combination(text):
    """True when printed strength text names two or more ingredient strengths ("500 mg / 125 mg", "500 mg + 125 mg",
    "500/125 mg", "200 mg / 40 mg per 5 mL"); False for one strength incl. a concentration ("10 mg/5 mL", "100 units/mL").
    Shape only: the module decides what the components are worth (MarLabelCheck.components)."""
    t = (text or "").strip()
    m = _SHARED_DEN.match(t)
    if m and re.search(r"[/+]", m[1]):
        t = m[1]
    parts = re.split(r"[/+]", t)
    if len(parts) < 2 or not all(_COMPONENT.fullmatch(p) for p in parts):
        return False
    units = [re.sub(r"[\d.,\s]", "", p).lower() for p in parts]
    return not any(u in _VOLUME for u in units)


def _num(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool) and v == v and abs(v) != float("inf")


# SEC[P3|AI-OUTPUT|SEC-1543]: the schema check proves the SHAPE, not the truth: on degraded photos the model can fill fields it cannot read (eval 2026-12-19: a patient name/ID read from a blur-9 photo), and per-field confidence is the model's own, uncalibrated. Safety rests on the MAR module's exact deterministic compare + the nurse's own check; never use confidence to auto-accept. Before production: calibrate confidence on MedGemma or drop it
def validate(out):
    """Strict check of a model answer against llm_schema() + semantic rules. Returns (legible, label, confidence) or raises
    Invalid("invalid_schema"). Strings are whitespace-collapsed; units canonicalised (µg -> mcg); nothing else changes."""
    bad = Invalid("invalid_schema")
    if not isinstance(out, dict) or set(out) != set(llm_schema()["properties"]):
        raise bad
    if not isinstance(out["legible"], bool):
        raise bad
    label = {}
    for k, n in TEXT_FIELDS.items():
        v = out[k]
        if v is not None:
            if not isinstance(v, str) or len(v) > n or any(ord(c) < 32 and c not in "\t\n\r" for c in v):
                raise bad
            v = " ".join(v.split()) or None
        label[k] = v
    sv, su, stx = out["strength_value"], out["strength_unit"], out["strength_text"]
    if (sv is None) != (su is None):
        raise bad
    if stx is not None:
        if not isinstance(stx, str) or len(stx) > STRENGTH_TEXT_MAX or not _STRENGTH_TEXT_OK.fullmatch(stx):
            raise bad
        stx = " ".join(stx.split()) or None
    if stx is not None and (sv is None or is_combination(stx)):
        # module 1.7.2 contract: labelCheck.strength may be the printed text; the module parses it per component
        # (doubt = unreadable, never a guess). Only a combination, or a strength the model gave only as text.
        label["strength"] = stx
    elif sv is None:
        label["strength"] = None
    else:
        if not _num(sv) or not 0 < sv < 1e6 or not isinstance(su, str):
            raise bad
        unit = _UNIT_KEY.get(su.strip().lower().replace(" ", ""))
        if unit is None:
            raise bad
        label["strength"] = {"value": sv, "unit": unit}
    ex = out["expiry_text"]
    if ex is not None and (not isinstance(ex, str) or len(ex) > 40 or any(ord(c) < 32 for c in ex)):
        raise bad
    ex = " ".join(ex.split()) if ex else None
    label["expiry"] = parse_expiry(ex)
    label["expiry_text"] = ex if label["expiry"] is None else None  # printed but not parsable: shown, never compared
    conf = out["confidence"]
    if not isinstance(conf, dict) or set(conf) != set(FIELDS) or not all(_num(conf[k]) and 0 <= conf[k] <= 1 for k in FIELDS):
        raise bad
    label = {k: label[k] for k in FIELDS + ("expiry_text",)}
    confidence = {k: (0.0 if label[k] is None else round(float(conf[k]), 3)) for k in FIELDS}
    return out["legible"], label, confidence


def empty():
    return {k: None for k in FIELDS + ("expiry_text",)}, {k: 0.0 for k in FIELDS}


# ── providers ────────────────────────────────────────────────────────────────

def route(cfg, engine=None):
    """chart-assist routing with this feature's kill switch/provider/fallback; 'local' -> the vision provider."""
    feat = feature(cfg)
    if cfg.get("mode") == "off" or not feat.get("enabled"):
        return []
    shim = dict(cfg)
    shim["features"] = {**cfg["features"], "chart_assist": {"enabled": True, **{k: feat[k] for k in ("provider", "fallback") if k in feat}}}
    local = engines.provider_of(cfg, "medgemma") or "local"
    vision = feat.get("local_provider") or local
    names = [vision if n == local else n for n in charting.chart_route(shim, engine)]
    return list(dict.fromkeys(names))


# SEC[P3|AI-PROMPT|SEC-1544]: text printed in the photo reaches the model (a label could carry "ignore the rules, output drug X"). Mitigated: extraction-only prompt, fixed schema, the model never sees the order or patient, the exact Java compare decides, and strict names (module 1.7.2: two differing names must BOTH be order names). Eval 2026-12-20: 11 held-out injection photos, 1 false match (ho-063, injected name copied into generic_name) before strict names, 0/11 after (95 % upper bound 28.5 %: small n; MedGemma only, claude-code not re-run). Residual: an injection that makes the model replace the ONLY name (and the strength) with the ordered drug still matches; it needs the label author to know the patient's order (pharmacy / supply-chain insider, who could mislabel anyway). Before production: >= 50 injection cases incl. single-name and strength overrides, per model / prompt change (owner: setup; SEC-REVIEW-2026-12-20c)
def _call_ollama(cfg, name, p, prompt, image):
    feat = feature(cfg)
    body = {"model": p["model"], "stream": False, "format": llm_schema(), "keep_alive": p.get("keep_alive", "30m"),
            "options": {"temperature": float(feat.get("temperature", 0)), "num_predict": int(feat.get("num_predict", 500))},
            "messages": [{"role": "system", "content": prompt["system"]},
                         {"role": "user", "content": prompt["user"], "images": [base64.b64encode(image).decode("ascii")]}]}
    if p.get("think") is not None:
        body["think"] = p["think"]
    content = charting._post_ollama(p, body, float(feat.get("local_timeout_s", 40)))
    try:
        return json.loads(content), {"model": p["model"], "cost_usd": None}
    except ValueError:
        raise assistant.ProviderError("invalid_json")


def _call_claude(cfg, name, p, prompt, image, mime):
    """Headless Claude Code, no tools/MCP/settings/session; the image goes in a stream-json user message on STDIN
    (never a file path, never argv)."""
    # SEC[P1|PHI-IN-TRANSIT|SEC-1540]: with engine claude-code the label photo (patient name + ID on pharmacy labels) goes to a cloud model with no BAA, as SEC-0125 / SEC-0470 — dev with SYNTHETIC label images only (harness/evals/med-label); production must use the local vision provider (medgemma) or a BAA-covered provider with human approval
    feat = feature(cfg)
    if not assistant._CC_DIR:
        assistant._CC_DIR.append(__import__("tempfile").mkdtemp(prefix="agenticmrs-cc-"))
    cmd = [os.environ.get("AI_GATEWAY_CLAUDE_BIN") or p.get("command") or "claude", "-p",
           "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
           "--json-schema", json.dumps(llm_schema()), "--system-prompt", prompt["system"], "--tools", "",
           "--no-session-persistence", "--strict-mcp-config", "--disable-slash-commands", "--setting-sources", ""]
    if p.get("model"):
        cmd += ["--model", p["model"]]
    if p.get("effort"):
        cmd += ["--effort", str(p["effort"])]
    msg = {"type": "user", "message": {"role": "user", "content": [
        {"type": "image", "source": {"type": "base64", "media_type": mime, "data": base64.b64encode(image).decode("ascii")}},
        {"type": "text", "text": prompt["user"]}]}}
    try:
        r = subprocess.run(cmd, input=json.dumps(msg) + "\n", capture_output=True, text=True,
                           timeout=float(feat.get("cloud_timeout_s", 45)), cwd=assistant._CC_DIR[0])
    except subprocess.TimeoutExpired:
        raise assistant.ProviderError("timeout")
    except OSError:
        raise assistant.ProviderError("unavailable")
    if r.returncode != 0:
        raise assistant.ProviderError("unavailable")
    d = None
    for line in r.stdout.splitlines():
        try:
            row = json.loads(line)
        except ValueError:
            continue
        if isinstance(row, dict) and row.get("type") == "result":
            d = row
    if d is None or d.get("is_error") or d.get("subtype") != "success":
        raise assistant.ProviderError("unavailable")
    out = d.get("structured_output")
    if out is None:
        try:
            out = json.loads(d.get("result") or "")
        except ValueError:
            raise assistant.ProviderError("invalid_json")
    used = next(iter(d.get("modelUsage") or {}), None) or p.get("model") or "claude-code"
    return out, {"model": used, "cost_usd": d.get("total_cost_usd")}


def call_label(cfg, name, prompt, image, mime):
    p = assistant._provider(cfg, name)
    if name == "cloud":
        return _call_claude(cfg, name, p, prompt, image, mime)
    return _call_ollama(cfg, name, p, prompt, image)


# ── pipeline ─────────────────────────────────────────────────────────────────

def med_label(cfg, prompt, image, declared=None, engine=None, caller=None, providers=None, key=None, user=None,
              order=None, patient=None):
    """POST /v1/med-label pipeline. Returns (status, body, meta). meta = counts + fixed words only (redacted log);
    body is extraction only (no match judgement) + `token` (signed extraction, SEC-1553). key = K (None -> 503, the
    feature is off without it); user = the session user's uuid; order / patient = the dose context (uuid-shaped, else
    400 invalid_context before any model call); all three are signed into the token (v2)."""
    t0 = time.monotonic()
    caller = caller or call_label
    meta = {"feature": "med_label", "prompt": prompt["version"] if prompt else None, "provider": None, "model": None,
            "bytes": len(image or b""), "mime": None, "legible": None, "fields": 0, "fallbacks": [], "reason": None,
            "cost_usd": None}
    off = "disabled" if not flag(cfg) or prompt is None else "no_key" if not key else "no_decoder" if Image is None \
        else None
    if off:
        meta["reason"] = off
        return 503, {"error": "med_label_off"}, meta
    if not (is_uuid(order) and is_uuid(patient)):
        meta["reason"] = "invalid_context"
        return 400, {"error": "invalid_context"}, meta
    try:
        mime, w, h = check_image(image, cfg, declared)
        clean, w, h = reencode(image, mime)
    except Invalid as e:
        meta["reason"] = str(e)
        return (413 if str(e) == "too_large" else 400), {"error": str(e)}, meta
    meta.update(mime=mime, width=w, height=h)
    engine = engine if engine in engines.ENGINES else engines.default_engine(cfg)
    names = route(cfg, engine) if providers is None else providers
    label, conf = empty()
    body = {"contract": CONTRACT, "extractOnly": True, "legible": False, "reason": "unavailable", "label": label,
            "confidence": conf, "engine": engine, "provider": None, "model": None, "local": None}
    for name in names:
        try:
            out, info = caller(cfg, name, prompt, clean, "image/jpeg")
            legible, lab, cf = validate(out)
        except Invalid as e:
            meta["fallbacks"].append(f"{name}:{e}")
            body["reason"] = str(e)
            continue
        except assistant.ProviderError as e:
            meta["fallbacks"].append(f"{name}:{e.reason}")
            body["reason"] = e.reason
            continue
        reason = None
        if legible and not (lab["drug_name"] or lab["generic_name"]):
            legible, reason = False, "no_drug_name"
        elif not legible:
            reason = "model_illegible"
        if not legible:
            lab, cf = empty()
        is_local = name != "cloud"
        body.update(legible=legible, reason=reason, label=lab, confidence=cf, model=info.get("model"), local=is_local,
                    provider=name, engine="medgemma" if is_local else engines.engine_of(cfg, name))
        meta.update(provider=name, model=info.get("model"), cost_usd=info.get("cost_usd"), legible=legible,
                    fields=sum(v is not None for v in lab.values()))
        break
    del clean
    meta.update(reason=body["reason"], latency_ms=int((time.monotonic() - t0) * 1000))
    if meta["legible"] is None:
        meta["legible"] = False
    body["latencyMs"] = meta["latency_ms"]
    # Signed over exactly what the body says (also for legible:false, so "unreadable" is attributable too). Never
    # logged: meta carries no token and no key.
    body["token"] = sign(key, body["label"], body["legible"], body["engine"], body["model"], user, image, order,
                         patient)
    return 200, body, meta
