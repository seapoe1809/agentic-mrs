# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""AI-assisted charting (TASK-0023, ADR 0006 amendment "Charting"): /v1/transcribe and /v1/chart-assist.

transcribe: WAV audio -> text with the LOCAL audio-capable model (MedGemma 2 via Ollama). Speech never leaves the host:
only a providers.* entry with api: ollama is accepted, whatever the engine switch says.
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
    return out


def flags(cfg):
    """Feature flags for GET /v1/status (the phone hides/greys the mic and "Draft with AI" when off)."""
    on = cfg.get("mode") != "off"
    return {"transcribe": on and bool(feature(cfg, "transcribe").get("enabled")),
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


def call_transcribe(cfg, prompt, wav_bytes):
    """Local speech-to-text: audio -> Ollama (audio-capable model; Ollama loads it on first use = lazy)."""
    feat = feature(cfg, "transcribe")
    name = feat.get("provider") or "local"
    p = assistant._provider(cfg, name)
    if p.get("api") != "ollama":  # speech stays on this computer: a cloud runner is never used for audio
        raise assistant.ProviderError("disabled")
    model = feat.get("model") or p["model"]
    body = {"model": model, "stream": False, "keep_alive": p.get("keep_alive", "30m"),
            "options": {"temperature": 0, "num_predict": int(feat.get("num_predict", 600))},
            "messages": [{"role": "user", "content": prompt["system"],
                          "images": [base64.b64encode(wav_bytes).decode("ascii")]}]}
    if p.get("think") is not None:
        body["think"] = False
    text = _post_ollama(p, body, float(feat.get("timeout_s", 60)))
    return clean_transcript(text), model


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


def transcribe(cfg, prompt, wav_bytes, caller=None):
    """POST /v1/transcribe pipeline. Returns (status, body, meta). meta has no text (redacted logs)."""
    t0 = time.monotonic()
    feat = feature(cfg, "transcribe")
    meta = {"feature": "transcribe", "provider": None, "model": None, "audio_s": None, "chars": 0, "reason": None}
    if cfg.get("mode") == "off" or not feat.get("enabled") or prompt is None:
        meta["reason"] = "disabled"
        return 503, {"error": "transcribe_off"}, meta
    try:
        meta["audio_s"] = round(check_wav(wav_bytes, float(feat.get("max_seconds", 120))), 1)
    except Invalid as e:
        meta["reason"] = str(e)
        return (413 if str(e) == "too_long" else 400), {"error": str(e)}, meta
    try:
        text, model = (caller or call_transcribe)(cfg, prompt, wav_bytes)
        text = strip_placeholders(text)  # BUG-0007
    except assistant.ProviderError as e:
        meta["reason"] = e.reason
        return 503, {"error": "transcribe_unavailable", "reason": e.reason}, meta
    meta.update(provider=feat.get("provider") or "local", model=model, chars=len(text),
                latency_ms=int((time.monotonic() - t0) * 1000))
    return 200, {"text": text, "model": model, "local": True, "audioSeconds": meta["audio_s"],
                 "latencyMs": meta["latency_ms"]}, meta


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
