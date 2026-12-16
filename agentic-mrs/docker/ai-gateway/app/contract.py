# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""ADR 0006 contract v2 (TASK-0018): tools, strict argument validation, confirmation tiers, ordered action plans.

The model only proposes [{tool, args}]. Everything a user sees or acts on (id, tier, summary, patientUuid,
patientFrom, appointment date/time, queue priority) is set here, deterministically. Tiers are policy, never taken
from model output.
"""
import datetime
import math
import re

CONTRACT_VERSION = 2

SCREENS = ("today", "patients", "tasks", "more", "summary", "vitals", "notes", "checkout", "appointments", "queue",
           "orders", "results", "messages", "allergies", "medicines", "problems", "visits")
PATIENT_SCREENS = ("summary", "vitals", "notes", "checkout", "orders", "results", "allergies", "medicines", "problems",
                   "visits")
# TASK-0045 (TASK-0042 #16): finishing a visit or a stay. Each opens a chart sheet / form on the phone (executors.ts
# FINISH_ROUTES); its own tap is the only write. Chosen by the gateway from the user's words (chart_agent.finish_targets),
# never offered to the model (not in the LLM schema enums).
FINISH_SCREENS = ("visit-summary", "discharge-summary", "med-review", "handover", "admit")
FINISH_LABELS = {"visit-summary": "Open the visit summary to print or share",
                 "discharge-summary": "Open the discharge summary (review, save, print)",
                 "med-review": "Open Medicines to review them",
                 "handover": "Open the hand-over (SBAR) form",
                 "admit": "Open Admit to ward (pick the ward, then confirm)"}
MODEL_SCREENS = SCREENS
MODEL_PATIENT_SCREENS = PATIENT_SCREENS
SCREENS = SCREENS + FINISH_SCREENS
PATIENT_SCREENS = PATIENT_SCREENS + FINISH_SCREENS
# TASK-0037: in-chart list filters the phone already supports (results?flagged=1 / ?new=1); results screen only
SCREEN_FILTERS = ("flagged", "new")
VITAL_KEYS = ("systolic", "diastolic", "pulse", "temperature", "respiratoryRate", "spo2", "weight", "height")
# TASK-0024 Vitals+: point-of-care glucose and fluid volumes (mL) = flowsheet field ids (knowledgebase/clinical/
# flowsheet-fields.json). Always the review tier: the vitals form opens prefilled, the human picks unit/timing and saves.
FLOWSHEET_KEYS = ("glucose", "oralIntake", "ivIntake", "urineOutput", "drainOutput", "emesisOutput")
VOLUME_KEYS = FLOWSHEET_KEYS[1:]
VITAL_KEYS = VITAL_KEYS + FLOWSHEET_KEYS
PRIORITIES = ("normal", "urgent", "emergency")
QUEUE_ACTIONS = ("call", "done")
# TASK-0039 #4: "send" = hand the queued patient to another queue (the phone's Send to… sheet opens prefilled; its Send
# tap writes POST queue-entry/transition). Set only by the chart agent from the user's words (never in the LLM schema).
QUEUE_SEND = "send"
# TASK-0039 #6: add_immunization opens the Immunizations "Give vaccines" sheet with these vaccines ticked; its Save writes.
MAX_VACCINES = 10

# ADR 0006 v2 tiers. auto = read/navigation (the phone still waits for one card tap, TASK-0038 #7). one_tap = the bot
# fills everything; the card tap opens the prefilled form and only the form's own Save writes (BUG-0037, TASK-0018).
# review = same write tool but required info is missing: opens the prefilled form. No tier writes from the card.
TIERS = {
    "open_patient": "auto",
    "open_screen": "auto",
    "show_tasks": "auto",
    "open_checkout": "auto",
    "search_by_phone": "auto",
    "record_vitals": "one_tap",
    "draft_note": "one_tap",
    "start_visit": "one_tap",
    "end_visit": "one_tap",
    "check_in_appointment": "one_tap",
    "book_appointment": "one_tap",
    "add_to_queue": "one_tap",
    "queue_transition": "one_tap",
    # TASK-0021: drafts a text to a colleague; the phone opens Messages prefilled and only the human's Send tap sends.
    # Not patient-bound (no patientUuid/patientFrom); the recipient is matched to the staff list on the phone.
    "send_message": "one_tap",
    # TASK-0020 (clinician). review_labs = read (opens results, flagged first). draft_clinical_note opens the note form
    # prefilled; draft_order opens the order form prefilled. Their ONE human tap is the form's Save note / Sign order;
    # the assistant never saves a note or signs an order.
    "review_labs": "auto",
    "draft_clinical_note": "one_tap",
    "draft_order": "one_tap",
    # TASK-0037 (chart agent). Each opens the chart's own form/sheet prefilled; its Sign order / Save tap is the only
    # write. change_medication = renew / change dose / stop ONE active medicine (bound to the chart's order id by the
    # gateway, never by the model); add_allergy; start/end an episode of care.
    "change_medication": "one_tap",
    "add_allergy": "one_tap",
    "start_episode": "one_tap",
    "end_episode": "one_tap",
    # TASK-0039 #6: always review (the sheet's date / dose / lot are checked by the human; its "Save N vaccines" writes)
    "add_immunization": "review",
}
TOOLS = tuple(TIERS)
# Tools only the gateway proposes (deterministically from the user's words); never in a model's JSON schema.
GATEWAY_ONLY_TOOLS = ("add_immunization",)
WRITE_TOOLS = tuple(t for t, tier in TIERS.items() if tier != "auto")
# Patient for these comes from context.patientUuid or an earlier open_patient/search_by_phone (patientFrom) -
# never from the model. No patient -> the action is dropped and the reply says so.
NEEDS_PATIENT = ("record_vitals", "draft_note", "start_visit", "end_visit", "check_in_appointment",
                 "book_appointment", "add_to_queue", "queue_transition", "review_labs", "draft_clinical_note",
                 "draft_order", "change_medication", "add_allergy", "start_episode", "end_episode", "add_immunization")
# Patient-optional: patientUuid/patientFrom attached when known, kept without one (v1 behaviour).
PATIENT_OPTIONAL = ("open_checkout", "open_screen")
PATIENT_SOURCES = ("open_patient", "search_by_phone")

UUID_RE = re.compile(r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")
CONCEPT_UUID_RE = re.compile(r"^[0-9A-Za-z-]{36}$")
PHONE_RE = re.compile(r"^\+?[\d\s-]+$")
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
TIME_RE = re.compile(r"^([01]\d|2[0-3]):([0-5]\d)$")
MAX_QUERY, MAX_FILTER, MAX_NOTE, MAX_NAME = 100, 60, 4000, 60
MAX_MESSAGE = 2000
MAX_ACTIONS = 6
# Sanity cap only (rejects garbage such as 1e9); clinical ranges live in the knowledgebase and the vitals form.
MAX_VITAL = 1000
MAX_VOLUME = 20000  # mL; same purpose (garbage filter), for fluid volumes (TASK-0024)


class Invalid(ValueError):
    pass


def _str(v, name, max_len, required=True):
    if v is None and not required:
        return None
    if not isinstance(v, str):
        raise Invalid(f"{name}: not a string")
    v = " ".join(v.split()) if name != "text" else v.strip()
    if not v and required:
        raise Invalid(f"{name}: empty")
    if len(v) > max_len:
        raise Invalid(f"{name}: too long")
    return v or None


def _only(args, allowed):
    if not isinstance(args, dict):
        raise Invalid("args: not an object")
    if set(args) - set(allowed):
        raise Invalid("args: unknown keys")


def _num(v, cap=MAX_VITAL):
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v):
        raise Invalid("value: not a number")
    if v <= 0 or v >= cap:
        raise Invalid("value: out of sanity range")
    return int(v) if float(v).is_integer() else round(float(v), 1)


def _enum(v, name, allowed):
    if v is None:
        return None
    if not isinstance(v, str) or v.strip().lower() not in allowed:
        raise Invalid(f"{name}: not allowed")
    return v.strip().lower()


def _category(v):
    """TASK-0038 #17: allergy category, any case in -> the phone's word out ("Medicine", "Food", ...)."""
    low = _enum(v, "category", tuple(c.lower() for c in ALLERGY_CATEGORIES))
    return next((c for c in ALLERGY_CATEGORIES if c.lower() == low), None)


def _phone(v):
    v = _str(v, "phone", 30)
    digits = re.sub(r"\D", "", v)
    if not PHONE_RE.match(v) or not 6 <= len(digits) <= 20:
        raise Invalid("phone: not a phone number")
    return ("+" if v.startswith("+") else "") + digits


def _date(v):
    if v is None:
        return None
    if not isinstance(v, str) or not DATE_RE.match(v):
        raise Invalid("date: not YYYY-MM-DD")
    try:
        datetime.date.fromisoformat(v)
    except ValueError:
        raise Invalid("date: not a date")
    return v


def _time(v):
    if v is None:
        return None
    if not isinstance(v, str) or not TIME_RE.match(v):
        raise Invalid("time: not HH:MM")
    return v


def _drop_none(d):
    return {k: v for k, v in d.items() if v is not None}


def validate_args(tool, args):
    """Return cleaned args for `tool` or raise Invalid. patientUuid/patientFrom are never accepted from the model."""
    if tool == "open_patient":
        _only(args, ("query",))
        return {"query": _str(args.get("query"), "query", MAX_QUERY)}
    if tool == "open_screen":
        _only(args, ("screen", "filter"))
        if args.get("screen") not in SCREENS:
            raise Invalid("screen: not allowed")
        f = _enum(args.get("filter"), "filter", SCREEN_FILTERS)
        return {"screen": args["screen"], **({"filter": f} if f and args["screen"] == "results" else {})}
    if tool == "show_tasks":
        _only(args, ("filter",))
        f = _str(args.get("filter"), "filter", MAX_FILTER, required=False)
        return {"filter": f} if f else {}
    if tool in ("open_checkout", "end_visit", "check_in_appointment"):
        _only(args, ())
        return {}
    if tool == "search_by_phone":
        _only(args, ("phone",))
        return {"phone": _phone(args.get("phone"))}
    if tool == "record_vitals":
        _only(args, ("values",))
        values = args.get("values")
        if not isinstance(values, dict) or not values:
            raise Invalid("values: empty")
        if set(values) - set(VITAL_KEYS):
            raise Invalid("values: unknown keys")
        clean = {k: _num(values[k], MAX_VOLUME if k in VOLUME_KEYS else MAX_VITAL) for k in VITAL_KEYS if values.get(k) is not None}
        if not clean:
            raise Invalid("values: empty")
        return {"values": clean}
    if tool == "draft_note":
        _only(args, ("text",))
        return {"text": _str(args.get("text"), "text", MAX_NOTE)}
    if tool == "start_visit":
        _only(args, ("visitType",))
        return _drop_none({"visitType": _str(args.get("visitType"), "visitType", MAX_NAME, required=False)})
    if tool == "book_appointment":
        _only(args, ("service", "date", "time", "providerName"))
        return _drop_none({"service": _str(args.get("service"), "service", MAX_NAME, required=False),
                           "date": _date(args.get("date")), "time": _time(args.get("time")),
                           "providerName": _str(args.get("providerName"), "providerName", MAX_NAME, required=False)})
    if tool == "add_to_queue":
        _only(args, ("queue", "priority"))
        return _drop_none({"queue": _str(args.get("queue"), "queue", MAX_NAME, required=False),
                           "priority": _enum(args.get("priority"), "priority", PRIORITIES)})
    if tool == "queue_transition":
        _only(args, ("action", "queue", "priority"))
        a = _enum(args.get("action"), "action", QUEUE_ACTIONS + (QUEUE_SEND,))
        if not a:
            raise Invalid("action: required")
        if a != QUEUE_SEND:
            if args.get("queue") is not None or args.get("priority") is not None:
                raise Invalid("queue/priority: only with action send")
            return {"action": a}
        return _drop_none({"action": a, "queue": _str(args.get("queue"), "queue", MAX_NAME, required=False),
                           "priority": _enum(args.get("priority"), "priority", PRIORITIES)})
    if tool == "add_immunization":
        _only(args, ("vaccines", "date"))
        vs = args.get("vaccines")
        if not isinstance(vs, list) or not 1 <= len(vs) <= MAX_VACCINES:
            raise Invalid("vaccines: 1-%d required" % MAX_VACCINES)
        clean = []
        for v in vs:
            if not isinstance(v, dict):
                raise Invalid("vaccines: not an object")
            _only(v, ("name", "concept", "doseNumber"))
            c = v.get("concept")
            # OpenMRS concept uuid: dashed UUID or the 36-char CIEL form ("1686AAAA…")
            if c is not None and not (isinstance(c, str) and CONCEPT_UUID_RE.match(c)):
                raise Invalid("vaccines.concept: not a concept uuid")
            d = v.get("doseNumber")
            if d is not None and not (isinstance(d, int) and not isinstance(d, bool) and 1 <= d <= 9):
                raise Invalid("vaccines.doseNumber: 1-9")
            clean.append(_drop_none({"name": _str(v.get("name"), "name", MAX_NAME), "concept": c, "doseNumber": d}))
        return _drop_none({"vaccines": clean, "date": _date(args.get("date"))})
    if tool == "send_message":
        _only(args, ("to", "text"))
        # SEC[P2|AI-OUTPUT|SEC-0220]: model-drafted message text may carry patient details from the user's words into a clinician message; it is only a draft the human edits and sends, but no PHI filter/warning exists — add a content check before production
        to = _str(args.get("to"), "to", MAX_NAME)
        # staff only: a patient / pronoun recipient is refused (patients are never messaged from the app)
        if set(re.findall(r"[a-z]+", to.lower())) & {"patient", "patients", "pt", "him", "her", "them", "family"}:
            raise Invalid("to: not a staff member")
        return {"to": to, "text": _str(args.get("text"), "text", MAX_MESSAGE)}
    if tool == "review_labs":
        _only(args, ())
        return {}
    if tool == "draft_clinical_note":
        _only(args, NOTE_SECTIONS)
        clean = {k: _section(args.get(k), k) for k in NOTE_SECTIONS}
        clean = _drop_none(clean)
        if not clean:
            raise Invalid("sections: empty")
        return clean
    if tool == "draft_order":
        # drug name, dose, route, frequency and duration are grounded in the user's words before this (SEC-0402 fixed,
        # TASK-0018): assistant.plain_guard outside a chart, chart_agent.process inside one
        kind = _enum(args.get("kind"), "kind", ORDER_KINDS)
        if not kind:
            raise Invalid("kind: required")
        if kind == "lab":
            _only(args, ("kind", "name", "urgency"))
            u = _enum(args.get("urgency"), "urgency", URGENCIES)
            # routine is the form's default: keep only "stat", so a model's filled-in default is not a user choice
            return _drop_none({"kind": kind, "name": _str(args.get("name"), "name", MAX_NAME),
                               "urgency": u if u == "stat" else None})
        _only(args, ("kind", "name", "dose", "doseUnit", "route", "frequency", "duration", "durationUnit"))
        return _drop_none({
            "kind": kind, "name": _str(args.get("name"), "name", MAX_NAME),
            "dose": _qty(args.get("dose"), "dose"), "doseUnit": _str(args.get("doseUnit"), "doseUnit", 30, required=False),
            "route": _str(args.get("route"), "route", 30, required=False),
            "frequency": _str(args.get("frequency"), "frequency", 40, required=False),
            "duration": _qty(args.get("duration"), "duration"),
            "durationUnit": _str(args.get("durationUnit"), "durationUnit", 20, required=False)})
    if tool == "change_medication":
        _only(args, ("name", "change", "dose", "doseUnit", "frequency", "orderUuid"))
        change = _enum(args.get("change"), "change", MED_CHANGES)
        if not change:
            raise Invalid("change: required")
        out = {"name": _str(args.get("name"), "name", MAX_NAME), "change": change}
        if change == "change_dose":
            out.update(_drop_none({"dose": _qty(args.get("dose"), "dose"),
                                   "doseUnit": _str(args.get("doseUnit"), "doseUnit", 30, required=False),
                                   "frequency": _str(args.get("frequency"), "frequency", 40, required=False)}))
        # orderUuid is set by the gateway from the chart the phone sent (chart_agent.ground_chart), never by the model
        if args.get("orderUuid") is not None:
            if not valid_uuid(args.get("orderUuid")):
                raise Invalid("orderUuid: not a uuid")
            out["orderUuid"] = args["orderUuid"]
        return out
    if tool == "add_allergy":
        _only(args, ("allergen", "reaction", "severity", "category"))
        # TASK-0038 #17: category (Medicine / Food / Environment / Other) prefills the allergy sheet; the clinician can
        # change it before Save. Set by chart_agent from the allergen words (or a valid model value), never required.
        return _drop_none({"allergen": _str(args.get("allergen"), "allergen", MAX_NAME),
                           "reaction": _str(args.get("reaction"), "reaction", MAX_NAME, required=False),
                           "severity": _enum(args.get("severity"), "severity", SEVERITIES),
                           "category": _category(args.get("category"))})
    if tool == "start_episode":
        _only(args, ("name",))
        return _drop_none({"name": _str(args.get("name"), "name", MAX_NAME, required=False)})
    if tool == "end_episode":
        _only(args, ())
        return {}
    raise Invalid("tool: unknown")


# TASK-0037 chart tools
MED_CHANGES = ("renew", "change_dose", "stop")
SEVERITIES = ("mild", "moderate", "severe")
ALLERGY_CATEGORIES = ("Medicine", "Food", "Environment", "Other")  # the phone allergy sheet's words


# TASK-0020 clinician tools
NOTE_SECTIONS = ("subjective", "objective", "assessment", "reasoning", "plan")
MAX_SECTION = 2000
ORDER_KINDS = ("lab", "drug")
URGENCIES = ("routine", "stat")
# a drug order is complete enough for one_tap only with all of these (else review); the phone still makes the
# clinician check every value on the review card and tap Sign order. No value is ever suggested by the gateway.
DRUG_FIELDS = ("dose", "doseUnit", "route", "frequency", "duration", "durationUnit")


def _section(v, name):
    if v is None:
        return None
    if not isinstance(v, str):
        raise Invalid(f"{name}: not a string")
    v = v.strip()
    if len(v) > MAX_SECTION:
        raise Invalid(f"{name}: too long")
    return v or None


def _qty(v, name):
    """Optional positive number as said by the user (sanity cap only; no clinical range here)."""
    if v is None:
        return None
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) or v <= 0 or v >= 100000:
        raise Invalid(f"{name}: not a positive number")
    return int(v) if float(v).is_integer() else round(float(v), 3)


def tier(tool, args, today=None):
    """Server-side tier. Writes missing required info drop to review (prefilled form) instead of one_tap."""
    t = TIERS[tool]
    if tool == "book_appointment":
        d = args.get("date")
        if not d or (today and d < today.isoformat()):
            return "review"
    if tool == "draft_order" and args.get("kind") == "drug" and any(args.get(k) is None for k in DRUG_FIELDS):
        return "review"
    if tool == "record_vitals" and set(args.get("values") or ()) & set(FLOWSHEET_KEYS):
        return "review"  # TASK-0024: glucose unit/timing and fluid entries are checked on the form
    # TASK-0037: no chart order to bind to, or a dose change without the new dose -> the form, filled in by the human
    if tool == "change_medication" and (not args.get("orderUuid") or (
            args.get("change") == "change_dose" and args.get("dose") is None)):
        return "review"
    if tool == "add_allergy" and not args.get("severity"):
        return "review"
    if args.get("_alert"):
        return "review"  # TASK-0037: an allergy conflict is never one tap
    return t


_VITAL_LABELS = {"systolic": "SBP", "diastolic": "DBP", "pulse": "Pulse", "temperature": "Temp",
                 "respiratoryRate": "RR", "spo2": "SpO2", "weight": "Wt", "height": "Ht",
                 "glucose": "Glucose", "oralIntake": "Oral in", "ivIntake": "IV in", "urineOutput": "Urine out",
                 "drainOutput": "Drain out", "emesisOutput": "Emesis"}


def _summary(tool, args, confirm="auto"):
    if tool == "open_patient":
        return f"Open patient: {args['query']}"
    if tool == "search_by_phone":
        return f"Find patient by phone: {args['phone']}"
    if tool == "open_screen":
        return FINISH_LABELS.get(args["screen"]) or f"Go to {args['screen'].capitalize()}"
    if tool == "show_tasks":
        return f"Show tasks: {args['filter']}" if args.get("filter") else "Show my tasks"
    if tool == "open_checkout":
        return "Open checkout"
    suffix = " (review)" if confirm == "review" else ""
    if tool == "record_vitals":
        v = args["values"]
        bp = "systolic" in v and "diastolic" in v
        parts = [f"BP {v['systolic']}/{v['diastolic']}"] if bp else []
        parts += [f"{_VITAL_LABELS[k]} {v[k]}" for k in VITAL_KEYS
                  if k in v and not (bp and k in ("systolic", "diastolic"))]
        return f"Record vitals{suffix}: " + ", ".join(parts)
    if tool == "draft_note":
        t = args["text"]
        return f"Save note{suffix}: " + (t if len(t) <= 60 else t[:57] + "...")
    if tool == "start_visit":
        return "Start visit" + (f": {args['visitType']}" if args.get("visitType") else "") + suffix
    if tool == "end_visit":
        return "End visit" + suffix
    if tool == "check_in_appointment":
        return "Check in today's appointment" + suffix
    if tool == "book_appointment":
        bits = [args.get("service") or "Appointment"]
        if args.get("date"):
            bits.append(args["date"] + (f" {args['time']}" if args.get("time") else ""))
        else:
            bits.append("pick a date")
        if args.get("providerName"):
            bits.append("with " + args["providerName"])
        return f"Book{suffix}: " + ", ".join(bits)
    if tool == "add_to_queue":
        q = args.get("queue") or "queue"
        return f"Add to {q}" + (f" ({args['priority']})" if args.get("priority") else "") + suffix
    if tool == "queue_transition":
        if args["action"] == QUEUE_SEND:
            return f"Send to {args.get('queue') or 'the next queue'}" + (
                f" ({args['priority']})" if args.get("priority") else "") + suffix
        return ("Call next: this patient" if args["action"] == "call" else "Mark queue visit done") + suffix
    if tool == "add_immunization":
        names = ", ".join(v["name"] + (f" dose {v['doseNumber']}" if v.get("doseNumber") else "") for v in args["vaccines"])
        return f"Give vaccines{suffix}: {names}" + (f", given {args['date']}" if args.get("date") else "")
    if tool == "send_message":
        t = args["text"]
        return f"Message {args['to']}{suffix}: " + (t if len(t) <= 60 else t[:57] + "...")
    if tool == "review_labs":
        return "Review lab results (flagged first)"
    if tool == "draft_clinical_note":
        a = args.get("assessment") or next(args[k] for k in NOTE_SECTIONS if args.get(k))
        a = " ".join(a.split())
        return "Clinician note (review, then Save): " + (a if len(a) <= 60 else a[:57] + "...")
    if tool == "draft_order":
        if args["kind"] == "lab":
            line = args["name"] + (" (STAT)" if args.get("urgency") == "stat" else "")
            return f"Lab order to sign{suffix}: {line}"
        bits = [args["name"]]
        if args.get("dose") is not None:
            bits.append(f"{args['dose']}{(' ' + args['doseUnit']) if args.get('doseUnit') else ''}")
        bits += [args[k] for k in ("route", "frequency") if args.get(k)]
        if args.get("duration") is not None:
            bits.append(f"for {args['duration']} {args.get('durationUnit') or ''}".strip())
        return f"Medicine order to sign{suffix}: " + " ".join(bits)
    if tool == "change_medication":
        verb = {"renew": "Renew", "change_dose": "Change dose", "stop": "Stop"}[args["change"]]
        line = args["name"]
        if args["change"] == "change_dose" and args.get("dose") is not None:
            line += f" -> {args['dose']}{(' ' + args['doseUnit']) if args.get('doseUnit') else ''}"
            line += f" {args['frequency']}" if args.get("frequency") else ""
        return f"{verb} (order to sign{', review' if confirm == 'review' else ''}): {line}"
    if tool == "add_allergy":
        bits = [args["allergen"]] + [args[k] for k in ("reaction", "severity") if args.get(k)]
        return f"Add allergy{suffix}: " + ", ".join(bits)
    if tool == "start_episode":
        return "Start episode" + (f": {args['name']}" if args.get("name") else "") + suffix
    if tool == "end_episode":
        return "End the open episode" + suffix
    return tool


def build_action(tool, args, patient_uuid=None, today=None):
    """Validate one proposed action -> {tool, args, summary, confirm} (no id/patientFrom: see build_plan)."""
    if tool not in TIERS:
        raise Invalid("tool: unknown")
    args = dict(args) if isinstance(args, dict) else args
    # TASK-0037: an allergy alert is attached by the gateway (chart_agent), never accepted from the model output
    alert = args.pop("_alert", None) if isinstance(args, dict) else None
    clean = validate_args(tool, args if args is not None else {})
    if tool in NEEDS_PATIENT + ("open_checkout",) and patient_uuid:
        clean["patientUuid"] = patient_uuid
    confirm = tier(tool, {**clean, "_alert": alert}, today)
    summary = _summary(tool, clean, confirm)
    out = {"tool": tool, "args": clean, "summary": ("ALLERGY ALERT: " + alert + ". " + summary) if alert else summary,
           "confirm": confirm}
    if alert:
        out["alert"] = alert
    return out


def _key(a):
    return repr((a["tool"], sorted(a["args"].items(), key=lambda kv: kv[0])))


def build_plan(proposed, patient_uuid=None, allowed_tools=None, today=None, max_actions=MAX_ACTIONS):
    """Validate an ordered list of {tool, args} into a v2 action plan.

    - invalid / unknown / duplicate actions are dropped (counted in `dropped`)
    - patient binding: patient-scoped tools bind to the most recent earlier open_patient/search_by_phone in the plan
      (patientFrom = its id); otherwise to context patientUuid; otherwise they are dropped (`no_patient`)
    - persona: tools not in `allowed_tools` (None = no filter) are dropped (`denied`); actions bound to a dropped
      patient source are dropped with it (never re-bound to the context patient)
    Returns {"actions", "dropped", "no_patient": [tool], "denied": [tool]}.
    """
    items, dropped, seen = [], 0, set()
    for p in proposed if isinstance(proposed, list) else []:
        try:
            if not isinstance(p, dict) or set(p) - {"tool", "args"}:
                raise Invalid("action: bad shape")
            a = build_action(p.get("tool"), p.get("args"), None, today)
        except Invalid:
            dropped += 1
            continue
        k = _key(a)
        if k in seen:
            continue
        seen.add(k)
        items.append(a)

    # patient binding, in plan order
    no_patient, src = [], None
    for a in items:
        if a["tool"] in PATIENT_SOURCES:
            src = a
            continue
        scoped = a["tool"] in NEEDS_PATIENT or a["tool"] == "open_checkout" or (
            a["tool"] == "open_screen" and a["args"]["screen"] in PATIENT_SCREENS)
        if not scoped:
            continue
        if src is not None:
            a["_from"] = src
        elif patient_uuid and a["tool"] != "open_screen":
            a["args"]["patientUuid"] = patient_uuid
        elif a["tool"] in NEEDS_PATIENT:
            a["_drop"] = "no_patient"
            no_patient.append(a["tool"])

    # persona filter (the OpenMRS server stays the authority; this only hides what would be refused)
    denied = []
    for a in items:
        if "_drop" not in a and allowed_tools is not None and a["tool"] not in allowed_tools:
            a["_drop"] = "denied"
            denied.append(a["tool"])
    for a in items:
        if "_drop" not in a and "_from" in a and "_drop" in a["_from"]:
            a["_drop"] = "source_dropped"

    kept = [a for a in items if "_drop" not in a]
    if len(kept) > max_actions:
        dropped += len(kept) - max_actions
        kept = kept[:max_actions]
    ids = {}
    for i, a in enumerate(kept, 1):
        ids[id(a)] = f"a{i}"
    out = []
    for a in kept:
        src_a = a.pop("_from", None)
        if src_a is not None:
            if id(src_a) not in ids:  # its source was capped away
                dropped += 1
                continue
            a["patientFrom"] = ids[id(src_a)]
        out.append({"id": ids[id(a)], **a})
    return {"actions": out, "dropped": dropped, "no_patient": list(dict.fromkeys(no_patient)),
            "denied": list(dict.fromkeys(denied))}


def build_actions(proposed, patient_uuid=None, max_actions=MAX_ACTIONS, allowed_tools=None, today=None):
    """v1-compatible wrapper: (actions, dropped_count). Actions dropped for missing patient / persona count as dropped."""
    plan = build_plan(proposed, patient_uuid, allowed_tools, today, max_actions)
    return plan["actions"], plan["dropped"] + len(plan["no_patient"]) + len(plan["denied"])


def allowed_tools(tool_privileges, privileges, superuser=False):
    """Tools a user may be offered. tool_privileges: {tool: [required O3 privilege, ...]} from config.yaml.

    A tool missing from the map is NOT allowed (fail closed); [] means no privilege needed.
    """
    if superuser:
        return frozenset(t for t in TOOLS if t in tool_privileges)
    have = set(privileges or ())
    return frozenset(t for t in TOOLS if t in tool_privileges and set(tool_privileges[t] or ()) <= have)


def llm_schema(chart=False):
    """JSON schema passed to the model (no patientUuid, tier, summary, id, date: those are server-side).

    chart=True (TASK-0037, the assistant inside one patient's chart): only this patient's tools, plus three answers the
    gateway turns into text deterministically: lookup_chart (answered from the chart the phone sent), clarify (a
    question back), other_patient (the user named someone else -> refused by the chart lock).
    """
    def tool(name, args_schema):
        return {"type": "object", "additionalProperties": False, "required": ["tool", "args"],
                "properties": {"tool": {"type": "string", "enum": [name]}, "args": args_schema}}

    def obj(props, required=()):
        return {"type": "object", "additionalProperties": False, "properties": props, "required": list(required)}

    s = {"type": "string"}
    vitals = obj({k: {"type": "number"} for k in VITAL_KEYS})
    schema = {
        "type": "object",
        "additionalProperties": False,
        "required": ["reply", "actions"],
        "properties": {
            "reply": s,
            "actions": {"type": "array", "maxItems": MAX_ACTIONS, "items": {"anyOf": [
                tool("open_patient", obj({"query": s}, ["query"])),
                tool("search_by_phone", obj({"phone": s}, ["phone"])),
                tool("open_screen", obj({"screen": {"type": "string", "enum": list(MODEL_SCREENS)}}, ["screen"])),
                tool("show_tasks", obj({"filter": s})),
                tool("open_checkout", obj({})),
                tool("record_vitals", obj({"values": vitals}, ["values"])),
                tool("draft_note", obj({"text": s}, ["text"])),
                tool("start_visit", obj({"visitType": s})),
                tool("end_visit", obj({})),
                tool("check_in_appointment", obj({})),
                # date/time are resolved by the gateway from the user's own words, never taken from the model
                tool("book_appointment", obj({"service": s, "providerName": s})),
                tool("add_to_queue", obj({"queue": s, "priority": {"type": "string", "enum": list(PRIORITIES)}})),
                tool("queue_transition", obj({"action": {"type": "string", "enum": list(QUEUE_ACTIONS)}},
                                             ["action"])),
                tool("send_message", obj({"to": s, "text": s}, ["to", "text"])),
                tool("review_labs", obj({})),
                tool("draft_clinical_note", obj({k: s for k in NOTE_SECTIONS})),
                tool("draft_order", obj({"kind": {"type": "string", "enum": list(ORDER_KINDS)}, "name": s,
                                         "urgency": {"type": "string", "enum": list(URGENCIES)},
                                         "dose": {"type": "number"}, "doseUnit": s, "route": s, "frequency": s,
                                         "duration": {"type": "number"}, "durationUnit": s}, ["kind", "name"])),
            ]}},
        },
    }
    if chart:
        items = schema_items(schema)
        keep = [i for i in items if i["properties"]["tool"]["enum"][0] in CHART_LLM_TOOLS]
        enum = lambda vals: {"type": "string", "enum": list(vals)}
        keep[[i["properties"]["tool"]["enum"][0] for i in keep].index("open_screen")]["properties"]["args"] = obj(
            {"screen": enum(MODEL_PATIENT_SCREENS), "filter": enum(SCREEN_FILTERS)}, ["screen"])
        keep += [
            tool("change_medication", obj({"name": s, "change": enum(MED_CHANGES), "dose": {"type": "number"},
                                           "doseUnit": s, "frequency": s}, ["name", "change"])),
            tool("add_allergy", obj({"allergen": s, "reaction": s, "severity": enum(SEVERITIES),
                                     "category": enum(ALLERGY_CATEGORIES)}, ["allergen"])),
            tool("start_episode", obj({"name": s})),
            tool("end_episode", obj({})),
            tool("lookup_chart", obj({"topic": enum(LOOKUP_TOPICS), "term": s}, ["topic"])),
            tool("clarify", obj({"question": s}, ["question"])),
            tool("other_patient", obj({"name": s}, ["name"])),
        ]
        items[:] = keep
    return schema


def valid_uuid(v):
    return v if isinstance(v, str) and UUID_RE.match(v) else None


valid_patient_uuid = valid_uuid


def schema_items(schema):
    return schema["properties"]["actions"]["items"]["anyOf"]


# TASK-0037: tools offered to the model inside a chart (the patient is fixed: no patient lookups, no app-wide lists)
# BUG-0036: add_to_queue too (the Summary opens its Add to queue sheet; that sheet's own tap is the only write)
# TASK-0039 #7/#8: book_appointment too (the patient's Appointments opens the Book sheet with the date the gateway resolved
# from the user's words, e.g. "in 3 months"; its Book tap is the only write)
CHART_LLM_TOOLS = ("open_screen", "record_vitals", "draft_note", "start_visit", "end_visit", "add_to_queue",
                   "book_appointment", "review_labs", "draft_clinical_note", "draft_order", "send_message",
                   "open_checkout")
# answers the gateway gives itself (never sent to the phone as actions)
LOOKUP_TOPICS = ("allergies", "medications", "labs", "vitals", "conditions", "episode", "visit", "changes")
PSEUDO_TOOLS = ("lookup_chart", "clarify", "other_patient")
