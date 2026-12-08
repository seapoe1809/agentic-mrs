# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""TASK-0037: the assistant inside ONE patient's chart ("chart agent").

The phone reads the chart with the user's own session and sends a small summary (context.chart); the gateway never
reads the chart itself (ADR 0006). The model sees only NAMES from it (no values), and proposes tools. Everything a user
reads or acts on is decided here, deterministically:
- lookup_chart -> an answer built from the chart the phone sent (numbers and drug names can only come from there);
- clarify -> the model's question, kept only if it invents no number;
- other_patient / open_patient / search_by_phone -> the chart lock refuses the whole plan (SEC-0800, server side);
- change_medication -> bound to ONE active chart medicine (its order id comes from the chart, never from the model);
- drug orders, renewals and dose changes -> checked against the chart allergies (same drug or same class) and
  dropped to the review tier with an ALLERGY ALERT;
- numbers in writes must be in the user's words (vitals, doses, note text); names must be in the words or the chart.
Nothing here writes: every write stays a proposal the phone shows for a human Confirm / Save / Sign tap.
"""
import json
import os
import re

from . import contract

MAX_ITEMS = 40
MAX_TEXT = 120
LOCK_REPLY = "In this chart I only work on this patient. Leave the chart to ask about someone else."
CANT_REPLY = ("I can't do that here. I can record vitals, draft notes and orders, renew or change a medicine, add an "
              "allergy, start or end an episode, or look something up in this chart.")
APP_WIDE = ("open_patient", "search_by_phone", "show_tasks")

# Words that name the same test / vital (lookup matching only; no clinical values or ranges here).
LAB_TERMS = {
    "potassium": ("k", "k+", "potassium"), "sodium": ("na", "sodium"), "chloride": ("cl", "chloride"),
    "creatinine": ("creat", "creatinine", "cr", "scr"), "urea": ("urea", "bun"),
    "hemoglobin": ("hb", "hgb", "haemoglobin", "hemoglobin"), "glucose": ("sugar", "glucose", "fbs", "rbs", "ppbs"),
    "hba1c": ("a1c", "hba1c", "glycated", "glycosylated"), "inr": ("inr",), "tsh": ("tsh", "thyroid"),
    "egfr": ("egfr", "gfr"), "cholesterol": ("cholesterol", "ldl", "hdl", "lipid", "lipids"),
    "platelets": ("platelet", "platelets", "plt"), "wbc": ("wbc", "tlc", "leukocytes"),
    "bilirubin": ("bilirubin",), "albumin": ("albumin",), "alt": ("alt", "sgpt"), "ast": ("ast", "sgot"),
}
VITAL_TERMS = {
    "bp": ("bp", "blood pressure", "pressure"), "pulse": ("pulse", "hr", "heart rate"),
    "spo2": ("spo2", "sats", "sat", "oxygen", "saturation", "o2"), "temperature": ("temp", "temperature", "fever"),
    "weight": ("weight", "wt"), "height": ("height", "ht"), "respiratory rate": ("rr", "respiratory", "resp"),
    "glucose": ("sugar", "glucose", "grbs", "cbg"), "bmi": ("bmi",),
}
# A medicine change must be backed by the user's own verb (English or Hindi-English); otherwise it is dropped
# (e.g. "dispense the insulin" is not a renewal). Deterministic intent check on top of the model's choice.
CHANGE_VERBS = {
    "renew": {"renew", "renewal", "refill", "continue", "repeat", "extend", "reorder", "re", "chalu", "jari", "rakho"},
    "stop": {"stop", "discontinue", "hold", "band", "bandh", "dc", "cease", "withdraw", "off"},
    "change_dose": {"increase", "decrease", "reduce", "raise", "lower", "up", "change", "titrate", "double", "halve",
                    "badha", "badhao", "ghata", "ghatao", "kam", "zyada", "make", "switch", "dose", "bump", "adjust"},
}
NAV_WORDS = {"open", "show", "go", "pull", "view", "see", "display", "list", "bring", "take", "navigate", "switch",
             "kholo", "dikhao", "dikha", "screen", "page", "tab"}
GENERIC = {"what", "whats", "which", "is", "are", "was", "were", "he", "she", "they", "on", "the", "a", "an", "any",
           "her", "his", "their", "medicines", "medicine", "medications", "medication", "meds", "drugs", "drug",
           "labs", "lab", "results", "result", "allergies", "allergy", "all", "latest", "last", "recent", "current",
           "vitals", "vital", "problems", "conditions", "diagnoses", "list", "taking", "does", "have", "has", "do",
           "value", "level", "test", "tha", "kya", "kitna", "hai", "time", "previous", "known", "of", "to", "for",
           "allergic", "none", "recorded", "episode", "visit", "open", "currently", "now", "today", "status"}
SEV_WORDS = {"mild": "mild", "moderate": "moderate", "severe": "severe", "serious": "severe", "life-threatening": "severe",
             "anaphylaxis": None}


def _words(s):
    return re.findall(r"[a-z0-9+]+", str(s or "").lower())


def _wset(s):
    return set(_words(s))


def _nums(s):
    return {float(x) for x in re.findall(r"\d+(?:\.\d+)?", str(s or ""))}


def _s(v, n=MAX_TEXT):
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        v = str(v)
    if not isinstance(v, str):
        return None
    v = " ".join(v.split())[:n]
    return v or None


# ---------------------------------------------------------------------------------------------------------------
# chart summary the phone sends (context.chart). Absent list = not loaded (unknown); [] = none recorded.

def normalise_chart(raw):
    """Validate/trim the phone's chart summary. Returns a dict (possibly empty) or None when not a chart."""
    if not isinstance(raw, dict):
        return None
    out = {}
    p = raw.get("patient") if isinstance(raw.get("patient"), dict) else {}
    pat = {k: _s(p.get(k), 60) for k in ("name", "sex")}
    if isinstance(p.get("age"), int) and 0 <= p["age"] <= 130:
        pat["age"] = p["age"]
    out["patient"] = {k: v for k, v in pat.items() if v is not None}

    def rows(key, fields):
        v = raw.get(key)
        if not isinstance(v, list):
            return
        items = []
        for r in v[:MAX_ITEMS]:
            if isinstance(r, str):
                r = {fields[0]: r}
            if not isinstance(r, dict):
                continue
            row = {f: _s(r.get(f)) for f in fields}
            if row[fields[0]]:
                items.append({k: x for k, x in row.items() if x is not None})
        out[key] = items

    if isinstance(raw.get("allergies"), list):
        out["allergies"] = []
        for r in raw["allergies"][:MAX_ITEMS]:
            r = {"allergen": r} if isinstance(r, str) else r
            if not isinstance(r, dict) or not _s(r.get("allergen")):
                continue
            a = {"allergen": _s(r["allergen"])}
            sev = (_s(r.get("severity"), 20) or "").lower()
            if sev in contract.SEVERITIES:
                a["severity"] = sev
            rx = r.get("reactions")
            rx = rx if isinstance(rx, list) else [rx]
            rx = ", ".join(x for x in (_s(y, 40) for y in rx[:6]) if x)
            if rx:
                a["reactions"] = rx
            out["allergies"].append(a)
    if _s(raw.get("allergyStatus")) in ("none", "unknown", "recorded"):
        out["allergyStatus"] = raw["allergyStatus"]
    rows("medications", ("name", "dose", "route", "frequency", "id"))
    for m in out.get("medications", []):
        if m.get("id") and not contract.valid_uuid(m["id"]):
            del m["id"]
    rows("labs", ("test", "value", "unit", "flag", "date"))
    rows("vitals", ("name", "value", "unit", "date"))
    rows("conditions", ("name",))
    for key in ("episode", "visit"):
        v = raw.get(key)
        if v is None and key in raw:
            out[key] = None
        elif isinstance(v, dict):
            out[key] = {k: x for k, x in ((f, _s(v.get(f))) for f in ("title", "type", "since")) if x}
    return out


def is_locked(context):
    """In a chart (TASK-0028): the phone sends the open patient and either `chart` or `locked: true`."""
    return bool(contract.valid_uuid(context.get("patientUuid"))) and (
        isinstance(context.get("chart"), dict) or context.get("locked") is True)


def render_for_model(chart):
    """Names only (no values, dates or ids): enough to pick a tool and a medicine, nothing a model could misquote."""
    if not chart:
        return "(no chart summary was sent)"

    def names(key, f, extra=None):
        if key not in chart:
            return "not loaded"
        v = [r[f] + (f" ({extra(r)})" if extra and extra(r) else "") for r in chart[key]]
        return "; ".join(v) if v else "none recorded"

    lines = [
        "Allergies: " + names("allergies", "allergen"),
        "Active medicines: " + names("medications", "name"),
        "Lab tests on file: " + ("; ".join(dict.fromkeys(r["test"] for r in chart["labs"])) if chart.get("labs")
                                 else ("none recorded" if "labs" in chart else "not loaded")),
        "Vitals on file: " + ("; ".join(dict.fromkeys(r["name"] for r in chart["vitals"])) if chart.get("vitals")
                              else ("none recorded" if "vitals" in chart else "not loaded")),
        "Problems: " + names("conditions", "name"),
        "Episode of care: " + (("open: " + (chart["episode"].get("title") or "untitled")) if chart.get("episode")
                               else ("none open" if "episode" in chart else "not loaded")),
        "Visit: " + ("open" if chart.get("visit") else ("none open" if "visit" in chart else "not loaded")),
    ]
    # SEC[P2|AI-PROMPT|SEC-0901]: chart text (free-text allergen/medicine/problem names typed by any user) is placed in the model prompt; it is JSON-escaped and marked as data, but a crafted chart entry can still steer the model like the message can (SEC-0120). Outputs stay deterministic-gated; add chart-injection eval cases + output classifier before production
    return json.dumps("\n".join(lines), ensure_ascii=False).replace("<", "\\u003c").replace(">", "\\u003e")


# ---------------------------------------------------------------------------------------------------------------
# allergy classes (knowledgebase/clinical/allergy-cross-reactivity.json, status draft: needs clinical sign-off)

_CLASSES = []


def allergy_classes():
    if not _CLASSES:
        path = os.environ.get("AI_GATEWAY_ALLERGY_CLASSES") or os.path.join(
            os.path.dirname(os.path.abspath(__file__)), "..", "..", "..", "knowledgebase", "clinical",
            "allergy-cross-reactivity.json")
        try:
            with open(path, encoding="utf-8") as fh:
                data = json.load(fh)
            _CLASSES.extend({"name": c["name"], "words": {w.lower() for w in c["members"] + c.get("aliases", [])}}
                            for c in data.get("classes", []) if c.get("active", True))
        except (OSError, ValueError, KeyError, TypeError):
            _CLASSES.append({"name": "_none", "words": set()})  # same-name matching still works
    return _CLASSES


def _classes_of(name):
    w = _wset(name)
    return {c["name"] for c in allergy_classes() if w & c["words"]}


def _allergy_line(a):
    bits = [x for x in (a.get("severity"), a.get("reactions")) if x]
    return a["allergen"] + (f" ({'; '.join(bits)})" if bits else "")


def allergy_conflict(chart, drug):
    """The chart allergy a drug hits (same word or same class), as display text; None when none / not loaded."""
    if not chart or not chart.get("allergies") or not drug:
        return None
    dw, dc = {w for w in _wset(drug) if len(w) > 3}, _classes_of(drug)
    for a in chart["allergies"]:
        aw = {w for w in _wset(a["allergen"]) if len(w) > 3}
        if (dw & aw) or (dc & _classes_of(a["allergen"])):
            return _allergy_line(a)
    return None


# ---------------------------------------------------------------------------------------------------------------
# look-ups: answered from the chart only

def _canon(term, vocab):
    t = " ".join(_words(term))
    if not t:
        return None
    for key, syn in vocab.items():
        if t == key or t in syn or any(re.search(r"\b" + re.escape(s) + r"\b", t) for s in syn if len(s) > 2):
            return key
    return None


def _match_rows(rows, field, term, vocab):
    key = _canon(term, vocab)
    syn = set(vocab.get(key, ())) | ({key} if key else set())
    out = []
    for r in rows:
        name = " ".join(_words(r[field]))
        nw = set(name.split())
        if (syn and (nw & syn or any(len(s) > 3 and s in name for s in syn))) or (
                not key and _wset(term) and _wset(term) <= nw):
            out.append(r)
    return out


def _lab_text(r):
    v = r["test"] + ": " + str(r.get("value", "")) + (" " + r["unit"] if r.get("unit") else "")
    if r.get("flag") and r["flag"].lower() not in ("normal", "n"):
        v += f" ({r['flag'].lower()})"
    return v + (f", {r['date']}" if r.get("date") else "")


def _vital_text(r):
    return f"{r['name']} {r.get('value', '')}{(' ' + r['unit']) if r.get('unit') else ''}" + (
        f" on {r['date']}" if r.get("date") else "")


def _med_text(m):
    return " ".join(x for x in (m["name"], m.get("dose"), m.get("route"), m.get("frequency")) if x)


def answer(chart, topic, term=None):
    """Deterministic answer to a chart look-up. Every number and name in it comes from `chart`."""
    term = _s(term, 60)
    if topic == "labs":
        if "labs" not in chart:
            return "I couldn't read the labs for this chart. Open Results to check."
        rows = sorted(chart["labs"], key=lambda r: r.get("date") or "", reverse=True)
        if term and _canon(term, {"_flag": ("abnormal", "flagged", "high", "low", "critical")}) != "_flag" \
                and " ".join(_words(term)) not in ("labs", "lab", "results", "latest", "recent", "all"):
            hit = _match_rows(rows, "test", term, LAB_TERMS)
            if not hit:
                return f"No {term} result in this chart."
            text = _lab_text(hit[0]) + "."
            if len(hit) > 1:
                text += f" Previous: {hit[1].get('value', '')}" + (f" on {hit[1]['date']}" if hit[1].get("date") else "") + "."
            return text
        flagged = [r for r in rows if (r.get("flag") or "normal").lower() not in ("normal", "n")]
        if term and flagged is not None and _canon(term, {"_flag": ("abnormal", "flagged", "high", "low", "critical")}):
            return ("Flagged labs: " + "; ".join(_lab_text(r) for r in flagged[:6]) + ".") if flagged else \
                "No flagged labs in this chart."
        if not rows:
            return "No lab results in this chart."
        return "Latest labs: " + "; ".join(_lab_text(r) for r in (flagged or rows)[:6]) + "."
    if topic == "vitals":
        if "vitals" not in chart:
            return "I couldn't read the vitals for this chart. Open Vitals to check."
        rows = sorted(chart["vitals"], key=lambda r: r.get("date") or "", reverse=True)
        if term and " ".join(_words(term)) not in ("vitals", "vital", "latest", "all"):
            hit = _match_rows(rows, "name", term, VITAL_TERMS)
            return (_vital_text(hit[0]) + ".") if hit else f"No {term} recorded in this chart."
        return ("Latest vitals: " + "; ".join(_vital_text(r) for r in rows[:8]) + ".") if rows else \
            "No vitals recorded in this chart."
    if topic == "medications":
        if "medications" not in chart:
            return "I couldn't read the medicines for this chart. Open Medicines to check."
        meds = chart["medications"]
        if term and " ".join(_words(term)) not in ("medicines", "medications", "meds", "drugs", "medicine", "all"):
            hit = [m for m in meds if {w for w in _wset(term) if len(w) > 3} & _wset(m["name"])]
            if hit:
                return "Yes: " + "; ".join(_med_text(m) for m in hit) + " (active)."
            return f"No: {term} is not on the active medicine list."
        return ("Active medicines: " + "; ".join(_med_text(m) for m in meds) + ".") if meds else \
            "No active medicines recorded."
    if topic == "allergies":
        if "allergies" not in chart:
            return "I couldn't read the allergies for this chart. Open Allergies to check."
        al = chart["allergies"]
        if term and " ".join(_words(term)) not in ("allergies", "allergy", "any", "all", "drug allergies"):
            direct = [a for a in al if {w for w in _wset(term) if len(w) > 3} & _wset(a["allergen"])]
            if direct:
                return "Yes: allergic to " + "; ".join(_allergy_line(a) for a in direct) + "."
            hit = allergy_conflict(chart, term)
            if hit:
                return f"No allergy to {term} itself is recorded, but allergic to {hit}: same drug class."
            return f"No recorded allergy to {term}." + (
                f" Recorded allergies: {'; '.join(_allergy_line(a) for a in al)}." if al else "")
        if al:
            return "Allergies: " + "; ".join(_allergy_line(a) for a in al) + "."
        return "No known allergies (recorded)." if chart.get("allergyStatus") == "none" else "No allergies recorded."
    if topic == "conditions":
        if "conditions" not in chart:
            return "I couldn't read the problem list for this chart."
        c = chart["conditions"]
        if term and " ".join(_words(term)) not in ("problems", "conditions", "diagnoses", "all"):
            hit = [x for x in c if {w for w in _wset(term) if len(w) > 3} & _wset(x["name"])]
            return ("Yes: " + "; ".join(x["name"] for x in hit) + " is on the problem list.") if hit else \
                f"No: {term} is not on the active problem list."
        return ("Active problems: " + "; ".join(x["name"] for x in c) + ".") if c else "No active problems recorded."
    if topic == "episode":
        if "episode" not in chart:
            return "I couldn't read the episodes for this chart."
        e = chart["episode"]
        return (f"Open episode: {e.get('title') or 'untitled'}" + (f", since {e['since']}" if e.get("since") else "")
                + ".") if e else "No episode is open."
    if topic == "visit":
        if "visit" not in chart:
            return "I couldn't read the visit for this chart."
        v = chart["visit"]
        return (f"A visit is open: {v.get('type') or 'visit'}" + (f", since {v['since']}" if v.get("since") else "")
                + ".") if v else "No visit is open."
    return None


# ---------------------------------------------------------------------------------------------------------------
# names in the message that are not this patient (lock backstop when the model misses it)

_OTHER = re.compile(r"(?:\b(?:for|of)\s+(?:patient\s+)?|\bpatient\s+)(?P<n>[A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)\b|"
                    r"\b(?P<p>[A-Z][a-z]+)'s\b")
_NOT_NAMES = {"Dr", "Doctor", "Nurse", "Today", "Tomorrow", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday",
              "Saturday", "Sunday", "OPD", "IPD", "BP", "The", "This", "Her", "His", "Him", "She", "He", "Patient",
              "Me", "Now", "Review", "Bed", "Ward", "CBC", "BMP", "CMP", "Lab", "Labs", "Sign", "Diabetes", "Hypertension",
              "Asthma", "January", "February", "March", "April", "May", "June", "July", "August", "September",
              "October", "November", "December", "Bhai", "Ji", "Sir", "Madam", "Uska", "Iska", "Unka"}


def other_patient_named(message, chart):
    """A capitalised name after 'for'/'of'/'patient' or before "'s" that shares no word with the chart patient's name.
    Only used when the phone sent the patient's name; otherwise the model's other_patient signal decides."""
    name = ((chart or {}).get("patient") or {}).get("name")
    if not name:
        return None
    mine = {w.lower() for w in re.findall(r"[A-Za-z]+", name)}  # "Asha482 Example" -> asha, example
    for m in _OTHER.finditer(message or ""):
        n = m.group("n") or m.group("p")
        words = [w for w in n.split() if w not in _NOT_NAMES]
        drugs = set()
        for med in (chart or {}).get("medications") or []:
            drugs |= _wset(med["name"])
        if words and not ({w.lower() for w in words} & mine) and not ({w.lower() for w in words} & drugs):
            return " ".join(words)
    return None


# ---------------------------------------------------------------------------------------------------------------
# the plan

def _med_matches(chart, name):
    words = {w for w in _wset(name) if len(w) > 3 and w not in ("tablet", "tab", "tabs", "capsule", "dose", "the")}
    return [m for m in chart.get("medications") or [] if words & _wset(m["name"])]


def _grounded_words(text, message, chart_words=frozenset()):
    return _wset(text) <= (_wset(message) | chart_words)


def process(proposed, message, chart, today=None):
    """Chart-mode post-processing of raw proposed [{tool, args}] (model or rules), BEFORE contract validation.

    Returns (actions_for_contract, info) with info = {answers:[{topic, term, text}], clarify, refused, notes:[], fixes}.
    """
    info = {"answers": [], "clarify": None, "refused": None, "notes": [], "fixes": 0}
    proposed = [p for p in (proposed if isinstance(proposed, list) else []) if isinstance(p, dict)]
    msg_nums, msg_words = _nums(message), _wset(message)
    chart = chart or {}
    chart_text = json.dumps(chart)
    chart_nums = _nums(re.sub(r"\d{4}-\d{2}-\d{2}", " ", chart_text))

    # 1. the lock: another patient anywhere in the plan (or named in the message) -> refuse everything.
    # "record BP for Asha" in Asha's chart: an open_patient for THIS patient's own name is just dropped.
    mine = {w for w in _wset(((chart.get("patient") or {}).get("name") or "")) if not w.isdigit()}
    mine |= {re.sub(r"\d+", "", w) for w in mine}
    proposed = [p for p in proposed if not (
        p.get("tool") in ("open_patient", "other_patient") and isinstance(p.get("args"), dict) and mine
        and {re.sub(r"\d+", "", w) for w in _wset(p["args"].get("query") or p["args"].get("name"))} <= mine)]
    other = next((p for p in proposed if p.get("tool") in ("other_patient", "open_patient", "search_by_phone")), None)
    named = other_patient_named(message, chart)
    if other or named:
        info["refused"] = "other_patient"
        return [], info

    out = []
    for p in proposed:
        tool, args = p.get("tool"), p.get("args") if isinstance(p.get("args"), dict) else {}
        if tool == "lookup_chart":
            topic = args.get("topic")
            term = args.get("term") if isinstance(args.get("term"), str) else None
            # the term must be the user's: a model-made term ("none recorded") would answer a question nobody asked;
            # generic words ("what medicines is he on") mean the whole list
            core = [w for w in _words(term) if w not in GENERIC] if term else []
            term = " ".join(core) if core and set(core) <= msg_words else None
            if topic in contract.LOOKUP_TOPICS:
                text = answer(chart, topic, term)
                if text and all(t["text"] != text for t in info["answers"]):
                    info["answers"].append({"topic": topic, "term": _s(term, 60), "text": text})
            continue
        if tool == "clarify":
            q = _s(args.get("question"), 200)
            # a question that brings in a number the user/chart never gave is dropped (grounding)
            if q and _nums(q) <= (msg_nums | chart_nums):
                info["clarify"] = q if q.endswith("?") else q.rstrip(".") + "?"
            else:
                info["fixes"] += 1
            continue
        if tool == "open_screen" and not (msg_words & NAV_WORDS) and len(proposed) > 1:
            info["fixes"] += 1  # a screen the user never asked to open, added next to another step
            continue
        if tool in APP_WIDE or (tool == "open_screen" and args.get("screen") not in contract.PATIENT_SCREENS):
            info["fixes"] += 1
            info["notes"].append("chart_only")
            continue
        if tool == "change_medication":
            args = dict(args)
            name = args.get("name")
            if not (CHANGE_VERBS.get(args.get("change")) or set()) & msg_words:
                info["fixes"] += 1  # the user never asked to renew / stop / change a dose
                continue
            if "medications" in chart:
                hits = _med_matches(chart, name)
                if not hits:
                    info["clarify"] = info["clarify"] or (
                        f"{_s(name, 40) or 'That medicine'} is not on the active medicine list. Which medicine do you mean?")
                    info["fixes"] += 1
                    continue
                if len(hits) > 1:
                    info["clarify"] = "Which one: " + " or ".join(_med_text(m) for m in hits[:3]) + "?"
                    continue
                args["name"] = hits[0]["name"]
                if hits[0].get("id"):
                    args["orderUuid"] = hits[0]["id"]
            elif not (isinstance(name, str) and _grounded_words(name, message)):
                info["fixes"] += 1
                continue
            relative = re.search(r"\bby\s+\d|\b\d+(?:\.\d+)?\s*(?:mg|units?|iu|mcg|ml)?\s+(?:more|less|extra|zyada|kam)\b",
                                 message or "", re.I)
            for k in ("dose",):
                if args.get(k) is not None and (relative or not isinstance(args[k], (int, float))
                                                or float(args[k]) not in msg_nums):
                    del args[k]
                    info["fixes"] += 1
            for k in ("doseUnit", "frequency"):
                if isinstance(args.get(k), str) and not _grounded_words(args[k], message):
                    del args[k]
                    info["fixes"] += 1
            if args.get("change") in ("renew", "change_dose"):
                hit = allergy_conflict(chart, args.get("name"))
                if hit:
                    args["_alert"] = "allergic to " + hit
            out.append({"tool": tool, "args": args})
            continue
        if tool == "draft_order":
            args = dict(args)
            name = args.get("name")
            if not (isinstance(name, str) and _grounded_words(name, message, _med_words(chart))):
                info["fixes"] += 1
                continue
            for k in ("dose", "duration"):
                if args.get(k) is not None and (not isinstance(args[k], (int, float)) or float(args[k]) not in msg_nums):
                    del args[k]
                    info["fixes"] += 1
            for k in ("doseUnit", "route", "frequency", "durationUnit"):
                if isinstance(args.get(k), str) and not _grounded_words(args[k], message):
                    del args[k]
                    info["fixes"] += 1
            if args.get("kind") == "drug":
                hit = allergy_conflict(chart, name)
                if hit:
                    args["_alert"] = "allergic to " + hit
            out.append({"tool": tool, "args": args})
            continue
        if tool == "add_allergy":
            args = dict(args)
            if not (isinstance(args.get("allergen"), str) and _grounded_words(args["allergen"], message)):
                info["fixes"] += 1
                continue
            sev = next((SEV_WORDS[w] for w in _words(message) if SEV_WORDS.get(w)), None)
            if args.get("severity") != sev:
                info["fixes"] += 1 if args.get("severity") else 0
                args.pop("severity", None)
                if sev:
                    args["severity"] = sev
            if isinstance(args.get("reaction"), str) and not _grounded_words(args["reaction"], message):
                del args["reaction"]
                info["fixes"] += 1
            out.append({"tool": tool, "args": args})
            continue
        if tool == "start_episode":
            args = dict(args)
            if isinstance(args.get("name"), str) and not _grounded_words(args["name"], message):
                del args["name"]
                info["fixes"] += 1
            out.append({"tool": tool, "args": args})
            continue
        if tool == "record_vitals" and not msg_nums:
            # "record the BP" with no numbers: ask, never guess a value
            info["clarify"] = info["clarify"] or "Which values did you measure? Say the readings, for example the BP and pulse."
            info["fixes"] += 1
            continue
        if tool in ("draft_note", "draft_clinical_note"):
            text = " ".join(str(v) for v in args.values() if isinstance(v, str))
            if not _nums(text) <= (msg_nums | chart_nums):
                info["fixes"] += 1
                continue  # a note must not carry a number nobody said
        out.append(p)
    return out, info


def _med_words(chart):
    w = set()
    for m in (chart or {}).get("medications") or []:
        w |= _wset(m["name"])
    return frozenset(w)


def reply(info, plan, base):
    """Chart-mode reply: fixed wording + chart answers + a grounded question. The model's own reply is not shown."""
    if info.get("refused"):
        return LOCK_REPLY
    parts = [a["text"] for a in info["answers"]]
    alerts = [a["alert"] for a in plan["actions"] if a.get("alert")]
    if alerts:
        parts.append("Warning: " + "; ".join(dict.fromkeys(alerts)) + ". Review before you sign.")
    if plan["actions"] and any(a["confirm"] != "auto" for a in plan["actions"]):
        parts.append(base)
    if info.get("clarify") and not plan["actions"]:
        parts.append(info["clarify"])
    if "chart_only" in info["notes"] and not plan["actions"] and not parts:
        parts.append(LOCK_REPLY)
    if not parts and not plan["actions"]:
        parts.append(CANT_REPLY)
    if plan["no_patient"]:
        parts.append("Open a patient first.")
    if plan["denied"]:
        parts.append("Your role can't: " + ", ".join(t.replace("_", " ") for t in plan["denied"]) + ".")
    return " ".join(parts) or "Here you go."
