# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""Config loading, the provider call (Ollama chat with JSON-schema `format`) and the /v1/assist pipeline."""
import datetime
import json
import os
import re
import socket
import subprocess
import tempfile
import time
import urllib.error
import urllib.request

import yaml

from . import chart_agent, contract, engine as engines, rules

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def load_config(path=None):
    path = path or os.environ.get("AI_GATEWAY_CONFIG") or os.path.join(ROOT, "config.yaml")
    with open(path, encoding="utf-8") as fh:
        cfg = yaml.safe_load(fh)["ai"]
    server = cfg.setdefault("server", {})
    server["host"] = os.environ.get("AI_GATEWAY_BIND_HOST") or server.get("host", "127.0.0.1")
    server["port"] = int(os.environ.get("AI_GATEWAY_PORT") or server.get("port", 8765))
    sess = cfg.setdefault("session", {})
    sess["check_url"] = os.environ.get("AI_GATEWAY_SESSION_URL") or sess.get("check_url")
    cfg.setdefault("persona", {})
    cfg["_base"] = os.path.dirname(os.path.abspath(path))
    return cfg


def _read_prompt(cfg, rel):
    with open(os.path.join(cfg["_base"], rel), encoding="utf-8") as fh:
        text = fh.read()
    body = text.split("---PROMPT---", 1)[1]
    system, user = body.split("---USER---", 1)
    return {"version": os.path.basename(rel), "system": system.strip(), "user": user.strip()}


def load_prompt(cfg):
    """The assistant prompt; TASK-0037: plus prompt["chart"], used inside a patient chart (features.assistant.chart_prompt)."""
    feat = cfg["features"]["assistant"]
    p = _read_prompt(cfg, feat["prompt"])
    if feat.get("chart_prompt"):
        p["chart"] = _read_prompt(cfg, feat["chart_prompt"])
    return p


def _for(prompt, context):
    """(prompt, chart?) for this request: the chart prompt when the phone sent a chart and one is configured."""
    if context.get("chart") is not None and prompt.get("chart"):
        return prompt["chart"], True
    return prompt, False


def route(cfg, engine=None):
    """Ordered provider names to try for the assistant; [] = AI off (rules parser only).

    mode local: only the local provider. mode cloud|hybrid: by engine (TASK-0019; None = config engine.default):
    auto = features.assistant.provider, then .fallback; claude-code = cloud first, then the fallback;
    medgemma = local only (picked as "on this computer": the message must not leave the host, so no cloud fallback).
    The rules parser is always the last resort (not a provider).
    """
    feat = cfg["features"]["assistant"]
    if cfg.get("mode") == "off" or not feat.get("enabled"):
        return []
    if cfg.get("mode") == "local":
        return ["local"]
    engine = engine if engine in engines.ENGINES else engines.default_engine(cfg)
    if engine == "medgemma":
        return [engines.provider_of(cfg, "medgemma")]
    names = [feat.get("provider", "local")] + ([feat["fallback"]] if feat.get("fallback") else [])
    if engine == "claude-code":
        names = [engines.provider_of(cfg, "claude-code")] + names
    return list(dict.fromkeys(names))


def engine_available(cfg, engine):
    """Whether `engine` can be chosen: auto always; otherwise its provider is enabled here and on the route."""
    if engine == "auto":
        return True
    prov = engines.provider_of(cfg, engine)
    try:
        _provider(cfg, prov)
    except ProviderError:
        return False
    return prov in route(cfg, engine)


def allowed_tools(cfg, privileges, roles=()):
    """Tools this user may be offered (persona, TASK-0018): config persona.tool_privileges vs session privileges."""
    p = cfg.get("persona") or {}
    superuser = bool(set(roles or ()) & set(p.get("superuser_roles") or ()))
    return contract.allowed_tools(p.get("tool_privileges") or {}, privileges, superuser)


def status(cfg, allowed=None, engine=None):
    """GET /v1/status body (ADR 0006): the primary provider and its model, contract version, the caller's tools."""
    feat = cfg["features"]["assistant"]
    names = route(cfg, engine)
    provider = names[0] if names else None
    p = cfg["providers"].get(provider) or {}
    return {"mode": cfg.get("mode"), "provider": provider, "model": (p.get("model") or p.get("runner")) if provider else None,
            "features": {"assistant": bool(feat.get("enabled"))}, "contractVersion": contract.CONTRACT_VERSION,
            "tools": [t for t in contract.TOOLS if allowed is None or t in allowed],
            "engine": engine if engine in engines.ENGINES else engines.default_engine(cfg)}


class ProviderError(Exception):
    def __init__(self, reason):
        super().__init__(reason)
        self.reason = reason  # fixed vocabulary only: timeout | unavailable | invalid_json | all_invalid | disabled


def _provider(cfg, name):
    p = cfg["providers"].get(name) or {}
    if name == "cloud":
        if not p.get("enabled") or p.get("runner") != "claude-code":
            raise ProviderError("disabled")
        # Without a BAA only a dev_only provider may run, and never when AGENTICMRS_ENV=production (ADR 0006 amendment).
        # SEC[P3|PHI-IN-TRANSIT|SEC-1188]: the dev_only guard fails open: it blocks claude-code only when AGENTICMRS_ENV is exactly "production", so a deployment that forgets or misspells the variable (or a hand-set baa_signed: true) still sends chart text to the cloud engine; make cloud opt-in (refuse unless AGENTICMRS_ENV=development) before production
        if not p.get("baa_signed") and (not p.get("dev_only") or os.environ.get("AGENTICMRS_ENV") == "production"):
            raise ProviderError("disabled")
        return p
    if p.get("api") != "ollama" or not p.get("endpoint") or not p.get("model"):
        raise ProviderError("disabled")
    return p


def render_user(prompt, message, context):
    # Prompt-injection hygiene: the message is JSON-encoded (quotes/newlines escaped) and '<' is escaped so it
    # cannot close the <user_message> delimiter; the system prompt tells the model it is data.
    # SEC[P2|AI-PROMPT|SEC-0120]: delimiting + "treat as data" instruction is mitigation, not a guarantee — a crafted message can still steer the model to any tool in the allow-list (outputs are tier-gated + human-confirmed); add injection eval cases and an output classifier before production
    msg_json = json.dumps(message, ensure_ascii=False).replace("<", "\\u003c").replace(">", "\\u003e")
    prompt, chart = _for(prompt, context)
    if chart:
        return (prompt["user"].replace("{{screen}}", context.get("screen") or "summary")
                .replace("{{chart}}", chart_agent.render_for_model(context.get("chart")))
                .replace("{{message_json}}", msg_json))
    return (prompt["user"].replace("{{screen}}", context.get("screen") or "unknown")
            .replace("{{patient_open}}", "yes" if context.get("patientUuid") else "no")
            .replace("{{message_json}}", msg_json))


def _checked(out):
    if not isinstance(out, dict) or not isinstance(out.get("actions"), list) or not isinstance(out.get("reply"), str):
        raise ProviderError("invalid_json")
    return out


def _call_ollama(p, prompt, message, context, model):
    sys_prompt, chart = _for(prompt, context)
    body = {
        "model": model or p["model"],
        "stream": False,
        "format": contract.llm_schema(chart),
        "keep_alive": p.get("keep_alive", "30m"),
        "options": {"temperature": float(p.get("temperature", 0.1)), "num_predict": int(p.get("num_predict", 400))},
        "messages": [{"role": "system", "content": sys_prompt["system"]},
                     {"role": "user", "content": render_user(prompt, message, context)}],
    }
    if p.get("think") is not None:
        body["think"] = p["think"]
    req = urllib.request.Request(p["endpoint"].rstrip("/") + "/api/chat", data=json.dumps(body).encode(),
                                 headers={"Content-Type": "application/json"}, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=float(p.get("timeout_s", 8))) as r:
            data = json.loads(r.read())
    except (socket.timeout, TimeoutError):
        raise ProviderError("timeout")
    except urllib.error.URLError as e:
        raise ProviderError("timeout" if isinstance(getattr(e, "reason", None), (socket.timeout, TimeoutError))
                            else "unavailable")
    except (OSError, ValueError):
        raise ProviderError("unavailable")
    try:
        out = json.loads(data["message"]["content"])
    except (KeyError, TypeError, ValueError):
        raise ProviderError("invalid_json")
    return _checked(out), {"model": body["model"], "cost_usd": None}


_CC_DIR = []


def _call_claude(p, prompt, message, context, model):
    """Headless Claude Code as a pure intent -> JSON call: no tools, no MCP, no settings/CLAUDE.md, no session saved."""
    # SEC[P1|PHI-ACCESS|SEC-0125]: claude-code provider sends the user's message (may name a patient, vitals, note text) to a cloud model through the developer's Claude Code login — no BAA, no zero-retention guarantee; dev with synthetic data only, must never be used with real PHI; production needs a BAA-covered provider + human approval
    if not _CC_DIR:
        _CC_DIR.append(tempfile.mkdtemp(prefix="agenticmrs-cc-"))  # empty cwd: no project files or CLAUDE.md in reach
    sys_prompt, chart = _for(prompt, context)
    # SEC[P1|PHI-ACCESS|SEC-0902]: in a chart (TASK-0037) the prompt also carries the chart's allergy, medicine, problem and test NAMES (no values) to the claude-code cloud provider — same exposure class as SEC-0125/SEC-0470; synthetic data only, never real PHI; production must use the local engine or a BAA-covered provider
    cmd = [os.environ.get("AI_GATEWAY_CLAUDE_BIN") or p.get("command") or "claude", "-p",
           "--output-format", "json", "--json-schema", json.dumps(contract.llm_schema(chart)),
           "--system-prompt", sys_prompt["system"], "--tools", "", "--no-session-persistence",
           "--strict-mcp-config", "--disable-slash-commands", "--setting-sources", ""]
    if model or p.get("model"):
        cmd += ["--model", model or p["model"]]
    if p.get("effort"):
        cmd += ["--effort", str(p["effort"])]
    try:
        r = subprocess.run(cmd, input=render_user(prompt, message, context), capture_output=True, text=True,
                           timeout=float(p.get("timeout_s", 30)), cwd=_CC_DIR[0])
    except subprocess.TimeoutExpired:
        raise ProviderError("timeout")
    except OSError:
        raise ProviderError("unavailable")
    if r.returncode != 0:
        raise ProviderError("unavailable")  # stdout/stderr never logged: they may echo the message
    try:
        d = json.loads(r.stdout)
    except ValueError:
        raise ProviderError("invalid_json")
    if not isinstance(d, dict) or d.get("is_error") or d.get("subtype") != "success":
        raise ProviderError("unavailable")
    out = d.get("structured_output")
    if out is None:
        try:
            out = json.loads(d.get("result") or "")
        except ValueError:
            raise ProviderError("invalid_json")
    used = next(iter(d.get("modelUsage") or {}), None) or model or p.get("model") or "claude-code"
    return _checked(out), {"model": used, "cost_usd": d.get("total_cost_usd")}


def call_provider(cfg, name, prompt, message, context, model=None):
    """Call one provider; returns (parsed JSON object, {model, cost_usd}) or raises ProviderError."""
    p = _provider(cfg, name)
    if name == "cloud":
        return _call_claude(p, prompt, message, context, model)
    return _call_ollama(p, prompt, message, context, model)


def _isnum(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def _words(s):
    return set(re.findall(r"[a-z0-9]+", str(s).lower()))


def ground(proposed, message, today):
    """Deterministic grounding of proposed (raw, unvalidated) actions in the user's own words. Returns (list, fixes).

    - vitals: numbers the user never typed are dropped; where the rules parser reads a labelled value it wins, and a
      model value the rules parser assigned to a different field is removed (an action left empty is dropped)
    - book_appointment: date/time come only from the message (relative dates vs the server date); model values ignored
    - add_to_queue: priority comes only from the message's words
    - free text (service, providerName, visitType, queue): kept only if every word appears in the message
    - search_by_phone: the digits must appear in the message
    """
    if not isinstance(proposed, list):
        return proposed, 0
    typed = {float(x) for x in re.findall(r"\d+(?:\.\d+)?", message)}
    ruled = {}
    for p in rules.parse(message):
        if p["tool"] == "record_vitals":
            ruled.update({k: v for k, v in p["args"]["values"].items() if k not in ruled})
    msg_words, msg_digits = _words(message), re.sub(r"\D", "", message)
    date, clock, prio = rules.resolve_date(message, today), rules.resolve_time(message), rules.resolve_priority(message)
    out, fixes = [], 0
    for p in proposed:
        if not isinstance(p, dict) or not isinstance(p.get("args"), dict):
            out.append(p)
            continue
        tool, args = p.get("tool"), dict(p["args"])
        if tool == "record_vitals" and isinstance(args.get("values"), dict):
            llm_vals = args["values"]
            if not all(_isnum(v) for v in llm_vals.values() if v is not None):
                out.append(p)  # leave it to validation (drops it)
                continue
            vals = {k: v for k, v in llm_vals.items() if v is not None and float(v) in typed
                    and not any(rk != k and float(rv) == float(v) for rk, rv in ruled.items())}
            vals.update(ruled)
            fixes += sum(1 for k in set(llm_vals) | set(vals) if llm_vals.get(k) != vals.get(k))
            if vals:
                out.append({"tool": tool, "args": {**args, "values": vals}})
            continue
        if tool == "search_by_phone":
            digits = re.sub(r"\D", "", str(args.get("phone") or ""))
            if not digits or digits not in msg_digits:
                fixes += 1
                continue
        if tool == "book_appointment":
            before = (args.pop("date", None), args.pop("time", None))
            if date:
                args["date"] = date
            if clock:
                args["time"] = clock
            fixes += before != (args.get("date"), args.get("time")) and any(before)
        if tool == "add_to_queue":
            if args.get("priority") != prio:
                fixes += 1 if args.get("priority") else 0
                args.pop("priority", None)
                if prio:
                    args["priority"] = prio
        # "to" (send_message, TASK-0021): a recipient the user never named is dropped (local models copy the prompt's example)
        for k in ("service", "providerName", "visitType", "queue", "to"):
            v = args.get(k)
            # TASK-0039 #4: "send her to the doctor" -> "Consultation" (chart_agent.queue_dest, the user's own words)
            if k == "queue" and tool in ("add_to_queue", "queue_transition") and v == chart_agent.queue_dest(message):
                continue
            if isinstance(v, str) and v.strip() and not _words(v) <= msg_words:
                del args[k]
                fixes += 1
        out.append({**p, "args": args})
    return out, fixes


def _said(s):
    """Words and numbers of s, also split at digit/letter joins ("500mg" -> 500mg, 500, mg)."""
    s = str(s or "").lower()
    return set(re.findall(r"[a-z0-9+]+", s)) | set(re.findall(r"[a-z]+|\d+(?:\.\d+)?", s))


def plain_guard(proposed, message):
    """TASK-0018 (found by harness/evals/assistant): deterministic guards for the plain assistant (NOT a chart: there
    chart_agent.process does the same jobs). Applied to model and rules output alike, before ground(). Returns
    (proposed, fixes).

    1. dictated note: a message that starts with a note prefix ("note: ...", "write a note that ...") is dictation;
       its words are data, so only the note survives ("note: end the visit and book ..." never proposes end_visit).
    2. a patient named in the user's words ("... for Meena", "Meena ki sugar 150 ...") is opened first when the plan
       has patient actions but no open_patient/search_by_phone, so the writes bind to that patient and never to the
       chart that happens to be open.
    3. draft_order grounded in the user's words (SEC-0402, as chart_agent does in a chart): a medicine name and every
       unit/route/frequency word must have been said, dose/duration numbers typed; ungrounded fields are dropped (a drug
       order then drops to review), an ungrounded name drops the action. A lab name needs one said word.
    """
    if not isinstance(proposed, list):
        return proposed, 0
    fixes = 0
    dictated = rules.note_dictation(message)
    if dictated is not None:
        # unknown tools are left for validation to drop (and count as dropped)
        kept = [p for p in proposed if not (isinstance(p, dict) and p.get("tool") in contract.TOOLS)
                or p.get("tool") in ("draft_note", "draft_clinical_note")]
        fixes += len(proposed) - len(kept)
        if not any(isinstance(p, dict) and p.get("tool") in contract.TOOLS for p in kept):
            kept.insert(0, {"tool": "draft_note", "args": {"text": dictated}})
        proposed = kept
    tools = [p.get("tool") for p in proposed if isinstance(p, dict)]
    if not set(tools) & set(contract.PATIENT_SOURCES) and set(tools) & set(contract.NEEDS_PATIENT):
        ruled = rules.parse(message)
        if len(ruled) >= 2 and ruled[0]["tool"] in contract.PATIENT_SOURCES:
            proposed = [ruled[0]] + list(proposed)
            fixes += 1
    words, nums = _said(message), {float(x) for x in re.findall(r"\d+(?:\.\d+)?", message)}
    out = []
    for p in proposed:
        if isinstance(p, dict) and p.get("tool") == "draft_order" and isinstance(p.get("args"), dict):
            args = dict(p["args"])
            # a medicine name is said word for word; a lab name may be normalised ("potassium" -> "Serum potassium")
            # but must share a word with the request
            name = _said(args.get("name")) if isinstance(args.get("name"), str) else set()
            if not name or not (name <= words if args.get("kind") == "drug" else name & words):
                fixes += 1
                continue
            for k in ("dose", "duration"):
                if args.get(k) is not None and not (_isnum(args[k]) and float(args[k]) in nums):
                    del args[k]
                    fixes += 1
            for k in ("doseUnit", "route", "frequency", "durationUnit"):
                if args.get(k) is not None and not (isinstance(args[k], str) and _said(args[k]) <= words):
                    del args[k]
                    fixes += 1
            p = {**p, "args": args}
        out.append(p)
    return out, fixes


SERVER_KEYS = ("orderUuid", "_alert")  # patientUuid from a model still drops the action (contract._only)


def strip_server_keys(proposed):
    """TASK-0037: keys only the gateway may set (chart order binding, allergy alert) are removed from model or
    rules output before anything else looks at it."""
    out = []
    for p in proposed if isinstance(proposed, list) else []:
        if isinstance(p, dict) and isinstance(p.get("args"), dict) and set(p["args"]) & set(SERVER_KEYS):
            p = {**p, "args": {k: v for k, v in p["args"].items() if k not in SERVER_KEYS}}
        out.append(p)
    return out


def build(proposed, message, patient, allowed, today, raw=True):
    """Ground then validate into a v2 plan. Returns (plan, fixes)."""
    if raw:
        proposed = strip_server_keys(proposed)
    grounded, fixes = ground(proposed, message, today)
    return contract.build_plan(grounded, patient, allowed, today), fixes


# BUG-0037: on the phone every write card only OPENS a form / sheet / confirm (assistant/executors.ts openReview);
# the button there is the only write. The reply names that real button (labels from src/frontend/esm-agenticmrs-ui:
# "Save vitals", "Save note", "Sign order", the Medicines Stop confirm's "Stop medicine", the allergy sheet's "Save",
# "Start episode" / "End episode", "Start visit" / "End visit", the Add to queue sheet). Keyed by tool or (tool, change).
OPEN_FORM = "Tap the button to open the form. Nothing is saved until you save it there."
TAP_TEXT = {
    "send_message": "Tap the button to open the message. Nothing goes out until you tap Send.",
    "record_vitals": "Tap the button to open the vitals. Nothing is saved until you tap Save vitals.",
    "draft_note": "Tap the button to open the note. Nothing is saved until you tap Save note.",
    "draft_clinical_note": "Tap the button to open the note. Nothing is saved until you tap Save note.",
    "draft_order": "Tap the button to open the order. Nothing is ordered until you tap Sign order.",
    ("change_medication", "renew"): "Tap the button to open the renewal. Nothing is ordered until you tap Sign order.",
    ("change_medication", "change_dose"): "Tap the button to open the dose change. Nothing is ordered until you tap "
                                          "Sign order.",
    ("change_medication", "stop"): "Tap the button to open the Stop confirm. Nothing is stopped until you tap Stop "
                                   "medicine.",
    "add_allergy": "Tap the button to open the allergy form. Nothing is saved until you tap Save.",
    "start_episode": "Tap the button to open the episode form. Nothing is saved until you tap Start episode.",
    "end_episode": "Tap the button to open the episode. Nothing is ended until you tap End episode.",
    "start_visit": "Tap the button to open Start visit. Nothing is started until you tap Start visit.",
    "end_visit": "Tap the button to open End visit. Nothing is ended until you tap End visit.",
    "add_to_queue": "Tap the button to open Add to queue. Nothing is added until you confirm there.",
    # TASK-0039 #7: the patient's Appointments opens the Book sheet (date filled in when said); its "Book" tap writes
    "book_appointment": "Tap the button to open Book appointment. Nothing is booked until you tap Book.",
    # TASK-0039 #4/#6: the chart's Send to… sheet (its "Send" writes) and Immunizations "Give vaccines" (its "Save")
    ("queue_transition", "send"): "Tap the button to open Send to…. Nothing moves until you tap Send.",
    "add_immunization": "Tap the button to open Give vaccines. Nothing is saved until you tap Save there.",
}
ONE_TAP_REPLY = "Ready. " + OPEN_FORM
REVIEW_REPLY = "Prefilled for your review. " + OPEN_FORM
RULES_REPLY = {True: "Here is what I found.", False: "Sorry, I didn't catch that. Try \"open patient <name>\", "
               "\"vitals BP 120/80 pulse 72\", \"note: ...\", \"start visit\", \"add to queue\", \"tasks\" or "
               "\"checkout\"."}


def _label(tools):
    return ", ".join(t.replace("_", " ") for t in tools)


def _tap_key(a):
    args = a.get("args") or {}
    if a["tool"] == "change_medication":
        return a["tool"], args.get("change")
    if a["tool"] == "queue_transition" and args.get("action") == "send":
        return a["tool"], "send"
    return a["tool"]


def tap_reply(acts, base=""):
    """Fixed reply for write proposals (the model's own words are never used: models say "booked"/"recorded").
    One kind of write -> its own button; several kinds -> the generic "open the form" text."""
    writes = [a for a in acts if a["confirm"] in ("one_tap", "review")]
    if not writes:
        return base
    keys = {_tap_key(a) for a in writes}
    labs = [a for a in writes if a["tool"] == "draft_order" and a["args"].get("kind") == "lab"]
    if len(labs) > 1 and len(labs) == len(writes):
        # TASK-0039 #8: the phone groups the lab drafts of one reply into ONE card -> one basket -> one Review -> one
        # "Sign N orders" (assistant/contract.ts groupLabDrafts); the reply names that button, not N separate Signs.
        # N is the count of this plan's own actions (not a clinical number).
        n = len(labs)
        text = f"Tap the button to open the {n} tests. Review the {n} tests, then tap Sign {n} orders. Nothing is " \
               "ordered until you do."
    else:
        text = TAP_TEXT.get(keys.pop(), OPEN_FORM) if len(keys) == 1 else OPEN_FORM
    lead = "Prefilled for your review. " if any(a["confirm"] == "review" for a in writes) else "Ready. "
    return lead + text


def _reply(base, plan):
    acts = plan["actions"]
    base = tap_reply(acts, base)
    notes = []
    if plan["no_patient"]:
        notes.append("Open a patient first to: " + _label(plan["no_patient"]) + ".")
    if plan["denied"]:
        notes.append("Your role can't: " + _label(plan["denied"]) + ".")
    if notes and not acts:
        return " ".join(notes)
    return " ".join([base] + notes)


def assist(cfg, prompt, message, context, model=None, caller=call_provider, providers=None, allowed=None, today=None,
           engine=None):
    """Full /v1/assist pipeline: providers in route order (by engine, TASK-0019), then the rules parser.

    Both engines (medgemma via Ollama, claude-code via the CLI) only propose {reply, actions}; the same ground() +
    contract.build_plan() validation, tiers and persona filter apply to whichever answered.

    allowed: tools this user may be offered (None = no persona filter; the server always passes a set).
    today: server date for relative dates (default: date.today()).
    Returns (response_body, log_meta). log_meta never contains message text or args values.
    """
    t0 = time.monotonic()
    today = today or datetime.date.today()
    patient = contract.valid_uuid(context.get("patientUuid"))
    ctx = {"screen": context.get("screen") if context.get("screen") in contract.SCREENS else None,
           "patientUuid": patient}
    if chart_agent.is_locked(context):
        return _assist_chart(cfg, prompt, message, context, ctx, t0, model, caller, providers, allowed, today, engine)
    names = route(cfg, engine) if providers is None else providers
    meta = {"prompt": prompt["version"], "provider": None, "model": None, "cost_usd": None, "fallbacks": [],
            "dropped": 0, "corrected": 0}
    plan = None
    for name in names:
        try:
            out, info = caller(cfg, name, prompt, message, ctx, model=model)
            proposed = out.get("actions") or []
            guarded, guard_fixes = plain_guard(strip_server_keys(proposed), message)
            p, corrected = build(guarded, message, patient, allowed, today)
            corrected += guard_fixes
            if proposed and not (p["actions"] or p["denied"] or p["no_patient"]):
                raise ProviderError("all_invalid")
        except ProviderError as e:
            meta["fallbacks"].append(f"{name}:{e.reason}")
            continue
        plan, source = p, "llm"
        meta.update(provider=name, model=info.get("model"), cost_usd=info.get("cost_usd"), dropped=p["dropped"],
                    corrected=corrected)
        # SEC[P3|AI-OUTPUT|SEC-0121]: model `reply` text is shown to the user verbatim (length-capped, rendered as plain text by the UI) — could carry injected/misleading wording; consider a fixed reply vocabulary
        reply = _reply(" ".join(str(out.get("reply") or "").split())[:200] or RULES_REPLY[bool(p["actions"])], p)
        break
    if plan is None:
        source = "rules" if names else "off"
        plan, corrected = build(plain_guard(rules.parse(message), message)[0], message, patient, allowed, today)
        meta["dropped"] += plan["dropped"]
        reply = _reply(RULES_REPLY[bool(plan["actions"])], plan)
        if source == "off":
            reply = "AI assistant is off. " + reply
    actions = plan["actions"]
    meta.update(source=source, tools=[a["tool"] for a in actions], intent=actions[0]["tool"] if actions else "none",
                denied=plan["denied"], no_patient=plan["no_patient"], latency_ms=int((time.monotonic() - t0) * 1000))
    body = {"contractVersion": contract.CONTRACT_VERSION, "source": source, "reply": reply, "actions": actions}
    body["deniedTools"] = plan["denied"]
    # TASK-0019: who answered. provider = engine id (medgemma | claude-code) or null (rules parser / AI off).
    body["engine"] = engine if engine in engines.ENGINES else engines.default_engine(cfg)
    body["provider"] = engines.engine_of(cfg, meta["provider"]) if source == "llm" else None
    body["model"] = meta["model"] if source == "llm" else None
    return body, meta


def _chart_build(proposed, message, chart, patient, allowed, today):
    """TASK-0037 chart mode: chart_agent.process (lock, look-ups, grounding vs chart, allergy alerts) -> ground() ->
    contract.build_plan(). Returns (plan, info, fixes)."""
    raw, info = chart_agent.process(strip_server_keys(proposed), message, chart, today)
    plan, fixes = build(raw, message, patient, allowed, today, raw=False)
    return plan, info, fixes + info["fixes"]


def _assist_chart(cfg, prompt, message, context, ctx, t0, model, caller, providers, allowed, today, engine):
    """/v1/assist inside a patient chart (TASK-0028 lock, TASK-0037 chart agent). Same engines and fallback order;
    the chart summary the phone sent is used for look-ups, grounding and allergy alerts. The reply is composed here
    (the model's own reply text is never shown in a chart: it could quote a number that is not in the chart)."""
    patient = ctx["patientUuid"]
    chart = chart_agent.normalise_chart(context.get("chart")) or {}
    ctx = {**ctx, "chart": chart}
    names = route(cfg, engine) if providers is None else providers
    meta = {"prompt": (prompt.get("chart") or prompt)["version"], "provider": None, "model": None, "cost_usd": None,
            "fallbacks": [], "dropped": 0, "corrected": 0, "chart": True}
    plan = info = None
    for name in names:
        try:
            out, minfo = caller(cfg, name, prompt, message, ctx, model=model)
            proposed = out.get("actions") or []
            p, i, corrected = _chart_build(proposed, message, chart, patient, allowed, today)
            if proposed and not (p["actions"] or p["denied"] or p["no_patient"] or i["answers"] or i["clarify"]
                                 or i["refused"] or i["notes"] or i.get("deadend")):
                raise ProviderError("all_invalid")
        except ProviderError as e:
            meta["fallbacks"].append(f"{name}:{e.reason}")
            continue
        plan, info, source = p, i, "llm"
        meta.update(provider=name, model=minfo.get("model"), cost_usd=minfo.get("cost_usd"), dropped=p["dropped"],
                    corrected=corrected)
        break
    if plan is None:
        source = "rules" if names else "off"
        plan, info, corrected = _chart_build(rules.parse(message), message, chart, patient, allowed, today)
        meta.update(dropped=plan["dropped"], corrected=corrected)
    reply = chart_agent.reply(info, plan, tap_reply(plan["actions"]))
    if source == "off":
        reply = "AI assistant is off. " + reply
    actions = plan["actions"]
    meta.update(source=source, tools=[a["tool"] for a in actions], intent=actions[0]["tool"] if actions else (
        "lookup" if info["answers"] else "clarify" if info["clarify"] else "refused" if info["refused"] else "none"),
        denied=plan["denied"], no_patient=plan["no_patient"], answers=[a["topic"] for a in info["answers"]],
        latency_ms=int((time.monotonic() - t0) * 1000))
    body = {"contractVersion": contract.CONTRACT_VERSION, "source": source, "reply": reply, "actions": actions,
            "deniedTools": plan["denied"], "chart": {
                "answers": info["answers"], "clarify": info["clarify"] if not actions else None,
                "refused": info["refused"]}}
    body["engine"] = engine if engine in engines.ENGINES else engines.default_engine(cfg)
    body["provider"] = engines.engine_of(cfg, meta["provider"]) if source == "llm" else None
    body["model"] = meta["model"] if source == "llm" else None
    return body, meta
