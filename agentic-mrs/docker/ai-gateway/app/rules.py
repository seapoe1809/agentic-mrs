# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""Rules-based fallback parser: message -> ordered proposed [{tool, args}] (ADR 0006, contract v2 / TASK-0018).

Used when AI is off, the feature is disabled, the model is down/slow, or its JSON is invalid. Output goes through the
same contract validation as model output. Also home of the deterministic resolvers the gateway applies to model output
too: appointment date/time (relative dates against the server date), queue priority.

Multi-step: the message is split into clauses on , ; "and" "then" "also"; each clause is parsed; consecutive vitals
clauses are merged; a note clause takes the rest of the message. "for <Capitalised Name>" in a write clause becomes an
open_patient before it (the gateway then binds the write to it via patientFrom).
"""
import datetime
import re

NUM = r"(\d{1,3}(?:\.\d{1,2})?)"
VOL = r"(\d{1,5})(?![\d.])"  # TASK-0024: fluid volumes in mL (whole numbers, up to 5 digits)
_POLITE = re.compile(
    r"^(?:(?:please|pls|plz|kindly|ok(?:ay)?|hey|hi|hello|bot|assistant|can you|could you|would you|will you|"
    r"i want to|i wanna|i need to|i'd like to|let's|lets|do the needful and|just)[\s,]+)+", re.I)
_TRAIL = re.compile(r"[\s,.!?]*(?:please|pls|kindly|for me|now|thanks|thank you)?[\s.!?]*$", re.I)
# TASK-0037: Hindi-English (Hinglish) request endings: "... kar do", "... karo", "... kar dijiye", "... jaldi"
_HI_TRAIL = re.compile(r"[\s,.!?]*(?:(?:jaldi\s+)?(?:kar(?:\s*)(?:do|dena|dijiye|dijie|de)|karo|kijiye|karna\s+hai|chahiye)"
                       r"(?:\s+(?:please|pls|na|ji|jaldi))*)[\s.!?]*$", re.I)

_VITALS = [
    ("bp", re.compile(r"\b(?:bp|b\.p\.|blood\s*pressure)\b(?:\s*(?:is|of|was|=|:|-))*\s*(\d{2,3})\s*(?:/|over|by|\\)\s*(\d{2,3})", re.I)),
    ("bp", re.compile(r"(?<![\d.])(\d{2,3})\s*/\s*(\d{2,3})(?![\d.])")),
    ("pulse", re.compile(r"\b(?:pulse(?:\s*rate)?|heart\s*rate|hr|pr)\b(?:\s*(?:is|of|was|=|:|-))*\s*" + NUM, re.I)),
    ("temperature", re.compile(r"\b(?:temp(?:erature)?)\b(?:\s*(?:is|of|was|=|:|-))*\s*" + NUM, re.I)),
    ("respiratoryRate", re.compile(r"\b(?:rr|resp(?:iratory)?(?:\s*rate)?|respirations?|breathing\s*rate)\b(?:\s*(?:is|of|was|=|:|-))*\s*" + NUM, re.I)),
    ("spo2", re.compile(r"\b(?:spo2|sp\s*o2|o2\s*sat(?:uration)?s?|sats?|saturation|oxygen(?:\s*saturation)?)\b(?:\s*(?:is|of|was|=|:|-))*\s*" + NUM, re.I)),
    ("weight", re.compile(r"\b(?:weight|wt)\b(?:\s*(?:is|of|was|=|:|-))*\s*" + NUM, re.I)),
    ("height", re.compile(r"\b(?:height|ht)\b(?:\s*(?:is|of|was|=|:|-))*\s*" + NUM, re.I)),
    # TASK-0024 Vitals+: point-of-care glucose and fluid volumes (flowsheet field ids)
    ("glucose", re.compile(r"\b(?:(?:blood\s*)?(?:glucose|sugar)|grbs|cbg|rbs|fbs|bsl)\b(?:\s*(?:level|is|of|was|=|:|-))*\s*" + NUM, re.I)),
    ("oralIntake", re.compile(r"\b(?:oral(?:\s*(?:intake|fluids?))?|po\s*intake)\b(?:\s*(?:is|of|was|=|:|-))*\s*" + VOL, re.I)),
    ("ivIntake", re.compile(r"\biv(?:\s*fluids?)?(?:\s*intake)?\b(?:\s*(?:is|of|was|=|:|-))*\s*" + VOL, re.I)),
    ("urineOutput", re.compile(r"\b(?:urine(?:\s*output)?|uo)\b(?:\s*(?:is|of|was|=|:|-))*\s*" + VOL, re.I)),
    ("drainOutput", re.compile(r"\bdrain(?:\s*output)?\b(?:\s*(?:is|of|was|=|:|-))*\s*" + VOL, re.I)),
    ("emesisOutput", re.compile(r"\b(?:emesis|vomit(?:us|ed)?)\b(?:\s*(?:is|of|was|=|:|-))*\s*" + VOL, re.I)),
]
_VITALS_WORD = re.compile(r"\bvitals?\b|\bvital\s*signs\b", re.I)

_NOTE = re.compile(
    r"^(?:note\s*[:\-]\s*|(?:record|write|add|make|take|draft|create|start|jot(?:\s*down)?)\s+(?:a\s+|the\s+|an?\s+)?"
    r"(?:quick\s+|short\s+|clinical\s+|progress\s+|visit\s+)?note\b\s*(?:that|saying|says|:|-|,)?\s*)(.*)$", re.I | re.S)
_TASKS = re.compile(r"\b(?:tasks?|to-?dos?|worklist|work\s*list|pending\s+work)\b", re.I)
_CHECKOUT = re.compile(r"\b(?:check\s*-?\s*out|bill(?:ing)?|invoice|payment|collect\s+(?:payment|fees?)|cashier)\b", re.I)
_SCREEN_ALIASES = {
    "today": "today", "home": "today", "dashboard": "today",
    "patients": "patients", "patient list": "patients", "patients list": "patients",
    "more": "more", "settings": "more", "menu": "more",
    "summary": "summary", "patient summary": "summary", "chart": "summary",
    "notes": "notes", "vitals": "vitals",
    "appointments": "appointments", "appointment list": "appointments", "appointments list": "appointments",
    "schedule": "appointments", "calendar": "appointments", "bookings": "appointments",
    "queue": "queue", "queues": "queue", "waiting list": "queue", "waiting room": "queue", "service queue": "queue",
    "orders": "orders", "order list": "orders", "lab orders": "orders",
    "results": "results", "lab results": "results", "test results": "results", "reports": "results",
    "messages": "messages", "inbox": "messages",
    # TASK-0037: chart lists
    "allergies": "allergies", "allergy list": "allergies", "medicines": "medicines", "medications": "medicines",
    "meds": "medicines", "medication list": "medicines", "medicine list": "medicines", "problems": "problems",
    "problem list": "problems", "conditions": "problems", "diagnoses": "problems", "visits": "visits",
    "visit history": "visits",
}
# TASK-0021: "message Dr Rao: can you see bed 4" / "tell Nurse Asha that ..." -> send_message (a draft; the human taps Send)
_MESSAGE = re.compile(r"^(?i:send\s+(?:a\s+)?(?:message|text|msg)\s+to|message|msg|text|tell|ping)\s+"
                      r"((?:(?i:Dr\.?|Doctor|Nurse|Sister)\s+)?[A-Z][\w.'-]*(?:\s+[A-Z][\w.'-]*){0,2})"
                      r"\s*(?::|,|\s-\s|\s+(?i:that|saying)\b)\s*(.+)$", re.S)
_NAV = r"(?:open|find|show(?:\s+me)?|search(?:\s+for)?|pull\s+up|go\s+to|goto|look\s*up|bring\s+up|get|load|display|navigate\s+to|switch\s+to|view|check)"
_ALIAS_RX = "|".join(sorted((re.escape(k) for k in _SCREEN_ALIASES), key=len, reverse=True))
_SCREEN = re.compile(r"^(?:" + _NAV + r"\s+)?(?:the\s+|my\s+|today'?s\s+|his\s+|her\s+|their\s+)?(" + _ALIAS_RX +
                     r")(?:\s+(?:screen|page|tab|list))?(?:\s+(?:for\s+)?today)?"
                     r"(?:\s+(?:for|of)\s+(?:this|the)\s+patient)?$", re.I)
_WAITING = re.compile(r"\b(?:who(?:'s|\s+is|\s+are)?|what(?:'s|\s+is)?|anyone|anybody)\s+(?:still\s+)?waiting\b", re.I)
_PATIENT = re.compile(
    r"^(?:" + _NAV + r"\s+)?(?:the\s+)?(?:(?:file|chart|record|details)\s+(?:of|for)\s+)?"
    r"(?:patient|pt\.?)\s*(?:(?:named|called|name|by\s+name|by\s+id|id|number|no\.?|with\s+id|with\s+name|:|#|-)\s*)*(.+)$"
    r"|^" + _NAV + r"\s+(?!the\s+)(.+?)(?:'s)?\s+(?:file|chart|record)$"
    r"|^" + _NAV + r"\s+(?!(?:the|my|a|an)\b)(.+)$", re.I)
# words that, if they were "the patient", mean the parse was wrong
_NOT_A_NAME = re.compile(r"^(?:the|a|an|my|me|it|this|that|all|everything|list|screen|page|him|her|them|next|"
                         r"this patient|the patient|patient)$", re.I)

_PRONOUN = r"(?:him|her|them|it|the\s+patient|this\s+patient|patient|pt)"
_NAME_BODY = r"[A-Z][A-Za-z'.-]+(?:\s+[A-Z][A-Za-z'.-]+){0,3}"


def _nm(n=""):
    """Capitalised patient-name group; numbered when one regex has it in several alternatives."""
    return f"(?P<name{n}>{_NAME_BODY})"


_NAME = _nm()
_NAME_STOP = re.compile(r"^(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|Mon|Tue|Tues|Wed|Thu|Thur|"
                        r"Thurs|Fri|Sat|Sun|Today|Tomorrow|Tonight|Next|This|Dr|Doctor|Triage|Queue|Jan|Feb|Mar|Apr|"
                        r"May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec|January|February|March|April|June|July|August|"
                        r"September|October|November|December|OPD|IPD|BP|Him|Her|Them|The|A|An)\b")
_FOR_NAME = re.compile(r"\s+(?:for|of)\s+(?:patient\s+)?" + _NAME + r"(?='s\b|\b)(?:'s)?")

_PHONE_NUM = r"(\+?\d[\d\s-]{4,24}\d)"
_PHONE = re.compile(r"\b(?:phone|mobile|cell|contact|tel|telephone|whatsapp)\b(?:\s*(?:number|no\.?|#))?\s*"
                    r"(?:is|of|:|-|=)?\s*" + _PHONE_NUM, re.I)
_PHONE_LONG = re.compile(r"(?<![\w-])(\+?\d[\d\s-]{8,24}\d)(?![\w-])")  # bare number: needs >= 10 digits

_CALL = re.compile(r"^(?:call|call\s+in|send\s+in|bring\s+in)(?:\s+(?:" + _PRONOUN + r"|" + _NAME + r"))?"
                   r"(?:\s+(?:in|now|next|for\s+consult(?:ation)?|to\s+(?:the\s+)?(?:room|consult(?:ation)?)))*$")
_CALL_I = re.compile(r"^(?:call|call\s+in|send\s+in|bring\s+in)\b", re.I)
_DONE = re.compile(
    r"^(?:mark|set)\s+(?:(?:" + _PRONOUN + r"|" + _nm(1) + r")\s+)?(?:as\s+)?(?:done|complete(?:d)?|finished|served|seen)"
    r"(?:\s+in\s+(?:the\s+)?queue)?$"
    r"|^(?:queue|queue\s+visit|consult(?:ation)?)\s+(?:is\s+)?(?:done|complete(?:d)?|finished)$"
    r"|^(?:done|finished)\s+with\s+(?:" + _PRONOUN + r"|" + _nm(2) + r")$"
    r"|^(?:remove|take)\s+(?:(?:" + _PRONOUN + r"|" + _nm(3) + r")\s+)?(?:from|off|out\s+of)\s+(?:the\s+)?queue$")
_QUEUE_ADD = re.compile(
    r"^(?:add|put|send|move|place|queue)\s+(?:(?:" + _PRONOUN + r"|" + _NAME + r")\s+)?"
    r"(?:(?:to|in|into|on|for)\s+(?:the\s+)?(?P<q>[A-Za-z][A-Za-z -]{0,40}?)?)?\s*(?:queue)?"
    r"(?:\s+(?:as\s+)?(?:an?\s+)?(?:urgent(?:ly)?|emergency|priority|normal|high\s+priority)(?:\s+case)?)?$")
# BUG-0036: Hindi-English "isko (triage) queue mein daal do", "line mein laga do", "queue me add kar do" (the "kar do"
# ending is already cut by _HI_TRAIL; "daal do" / "laga do" are matched here)
_QUEUE_ADD_HI = re.compile(
    r"^(?:(?:" + _PRONOUN + r"|isko|ise|inko|unko|usko|use|patient\s+ko|mareez\s+ko|marij\s+ko)\s+)?"
    r"(?:(?P<q>[a-z][a-z -]{0,30}?)\s+)?(?:queue|line)\s+(?:me|mein|main|mai|mei|par|pe)"
    r"(?:\s+(?:add|daal|dal|daalo|dalo|laga|lagao|lagaa|bhej|bhejo|bhejiye|rakh|rakho))?"
    r"(?:\s+(?:do|de|dena|dijiye|dijie))?(?:\s+(?:urgent(?:ly)?|emergency|jaldi))?$", re.I)
_PRIORITY = [("emergency", re.compile(r"\bemergenc(?:y|ies)\b|\bcritical\b|\bstat\b", re.I)),
             ("urgent", re.compile(r"\burgent(?:ly)?\b|\bhigh\s+priority\b|\bpriority\b|\basap\b", re.I)),
             ("normal", re.compile(r"\bnormal\s+priority\b|\bnon-?urgent\b|\broutine\b", re.I))]
_START_VISIT = re.compile(r"^(?:start|begin|open|create|new)\s+(?:(?:a|an|the|new)\s+)*"
                          r"(?:(?P<type>[A-Za-z][\w-]*(?:\s+[A-Za-z][\w-]*)?)\s+)?visit"
                          r"(?:\s+for\s+(?:" + _PRONOUN + r"|" + _NAME + r"))?$")
_VISIT_TYPE_STOP = re.compile(r"^(?:a|an|the|new|his|her|their|this)$", re.I)
_END_VISIT = re.compile(r"^(?:end|close|stop|finish|complete|discharge\s+and\s+end)\s+(?:the\s+|this\s+|his\s+|her\s+|"
                        r"their\s+)?(?:current\s+|active\s+|ongoing\s+)?visit(?:\s+(?:for|of)\s+(?:" + _PRONOUN + r"|"
                        + _NAME + r"))?$")
# TASK-0018 eval: "check her in" / "check Ravi in" (was read as open_patient "her in")
_CHECK_IN = re.compile(r"^(?:check(?:\s|-)?in|check\s+(?:" + _PRONOUN + r"|" + _nm(3) + r")\s+in|mark\s+(?:as\s+)?arrived|arrive)\s*(?:(?:" + _PRONOUN + r"|" + _NAME +
                       r")\s*)?(?:(?:for|to)\s+(?:(?:his|her|their|the|today'?s|this)\s+)*appointment)?$")
_BOOK = re.compile(r"^(?:book|schedule|make|fix|set\s+up|add|create|give)\s+(?:(?:" + _PRONOUN + r"|" + _NAME +
                   r")\s+)?(?:(?:an|a|the|new)\s+)*(?P<svc>[A-Za-z][\w -]*?\s+)?"
                   r"(?:appointment|appt|follow[\s-]?up|revisit)\b(?P<rest>.*)$")
_PROVIDER = re.compile(r"\bwith\s+((?:Dr\.?|Doctor)\s+[A-Za-z][\w.'-]*(?:\s+[A-Z][\w.'-]*)?)")

_WEEKDAYS = ("mon", "tue", "wed", "thu", "fri", "sat", "sun")
_MONTHS = ("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec")
_NUMWORDS = {"a": 1, "an": 1, "one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7,
             "eight": 8, "nine": 9, "ten": 10, "twelve": 12}
_MON_RX = r"(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|" \
          r"oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)"
_DATE_ISO = re.compile(r"\b(\d{4})-(\d{2})-(\d{2})\b")
_DATE_DM = re.compile(r"\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?" + _MON_RX + r"\b,?(?:\s+(\d{4}))?", re.I)
_DATE_MD = re.compile(r"\b" + _MON_RX + r"\s+(\d{1,2})(?:st|nd|rd|th)?\b,?(?:\s+(\d{4}))?", re.I)
_DATE_REL = re.compile(r"\b(day\s+after\s+tomorrow|tomorrow|tmrw|tmr|today|tonight|next\s+week)\b", re.I)
# "in 3 days" / "in 2 weeks"; TASK-0039 #7: also months ("follow-up in 3 months", "after 6 weeks", "3 months later",
# Hindi-English "3 mahine baad" / "2 hafte baad"). Months are calendar months (day clamped to the month's end).
_N = r"(\d{1,3}|a|an|one|two|three|four|five|six|seven|eight|nine|ten|twelve)"
_UNIT = r"(days?|din|weeks?|hafte|hafta|months?|mahine|mahina)"
_DATE_IN = re.compile(r"\b(?:in|after)\s+" + _N + r"\s+" + _UNIT + r"\b|\b" + _N + r"\s+" + _UNIT +
                      r"\s+(?:later|baad|from\s+now|time)\b", re.I)
_DATE_WD = re.compile(r"\b(?:(next|this|coming|on)\s+)?(mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?|sun)"
                      r"(?:day)?\b", re.I)
_TIME_MER = re.compile(r"\b(\d{1,2})(?:[:.](\d{2}))?\s*(a\.?m\.?|p\.?m\.?)(?![a-z])", re.I)
_TIME_24 = re.compile(r"\b(?:at\s+)?([01]?\d|2[0-3]):([0-5]\d)\b", re.I)
_TIME_AT = re.compile(r"\bat\s+(\d{1,2})(?:\s*o'?clock)?\b(?![:./\d])", re.I)
_TIME_WORD = re.compile(r"\b(noon|midday)\b", re.I)


def resolve_date(text, today):
    """First date expression in `text` -> YYYY-MM-DD, resolved against the server date `today`; None if none.

    Weekday names mean the next such day after today ("Monday" on a Monday = in 7 days; "next Friday" on a
    Wednesday = in 2 days). Month-name dates without a year roll to next year when already past. Numeric d/m dates are
    not resolved (ambiguous D/M vs M/D, clashes with BP) -> the action drops to review.
    """
    found = []
    for rx, kind in ((_DATE_ISO, "iso"), (_DATE_DM, "dm"), (_DATE_MD, "md"), (_DATE_REL, "rel"), (_DATE_IN, "in"),
                     (_DATE_WD, "wd")):
        for m in rx.finditer(text or ""):
            found.append((m.start(), kind, m))
    for _, kind, m in sorted(found, key=lambda f: f[0]):
        d = _one_date(kind, m, today)
        if d:
            return d.isoformat()
    return None


def _one_date(kind, m, today):
    try:
        if kind == "iso":
            return datetime.date(int(m.group(1)), int(m.group(2)), int(m.group(3)))
        if kind in ("dm", "md"):
            day, mon, year = (m.group(1), m.group(2), m.group(3)) if kind == "dm" else (m.group(2), m.group(1),
                                                                                         m.group(3))
            month = _MONTHS.index(mon[:3].lower()) + 1
            d = datetime.date(int(year) if year else today.year, month, int(day))
            if not year and d < today:
                d = d.replace(year=today.year + 1)
            return d
        if kind == "rel":
            w = " ".join(m.group(1).lower().split())
            return today + datetime.timedelta(days={"day after tomorrow": 2, "tomorrow": 1, "tmrw": 1, "tmr": 1,
                                                    "today": 0, "tonight": 0, "next week": 7}[w])
        if kind == "in":
            n, unit = (m.group(1), m.group(2)) if m.group(1) else (m.group(3), m.group(4))
            n, unit = n.lower(), unit.lower()
            n = int(n) if n.isdigit() else _NUMWORDS[n]
            if unit.startswith(("month", "mahin")):
                y, mo = divmod(today.month - 1 + n, 12)
                y, mo = today.year + y, mo + 1
                last = (datetime.date(y + mo // 12, mo % 12 + 1, 1) - datetime.timedelta(days=1)).day
                return datetime.date(y, mo, min(today.day, last))
            return today + datetime.timedelta(days=n * (7 if unit.startswith(("week", "haft")) else 1))
        if kind == "wd":
            target = _WEEKDAYS.index(m.group(2)[:3].lower())
            ahead = (target - today.weekday()) % 7 or 7
            return today + datetime.timedelta(days=ahead)
    except (ValueError, KeyError):
        return None
    return None


def resolve_time(text):
    """First clock time in `text` -> HH:MM, or None. "at 3" (no am/pm) with hour 1-7 is read as afternoon."""
    t = re.sub(r"\bat\s+(\d{1,2})\.(\d{2})\b", r"at \1:\2", text or "")
    for rx, kind in ((_TIME_MER, "mer"), (_TIME_24, "24"), (_TIME_WORD, "word"), (_TIME_AT, "at")):
        m = rx.search(t)
        if not m:
            continue
        if kind == "word":
            return "12:00"
        h = int(m.group(1))
        mi = 0 if kind == "at" else int(m.group(2) or 0)
        if kind == "mer":
            if not 1 <= h <= 12:
                continue
            pm = m.group(3).lower().startswith("p")
            h = (h % 12) + (12 if pm else 0)
        elif 1 <= h <= 7 and (kind == "at" or len(m.group(1)) == 1):
            h += 12  # clinic hours: "at 3" / "3:30" without am/pm = afternoon
        if h > 23 or mi > 59:
            continue
        return f"{h:02d}:{mi:02d}"
    return None


def resolve_priority(text):
    """Queue priority from the user's own words (never from the model): emergency > urgent > normal; None if unsaid."""
    for name, rx in _PRIORITY:
        if rx.search(text or ""):
            return name
    return None


def _clean(msg):
    m = " ".join(msg.strip().split())
    m = _POLITE.sub("", m)
    m = _TRAIL.sub("", m)
    m = _HI_TRAIL.sub("", m)
    return m.strip(" ,.")


def _vitals(msg):
    values = {}
    for key, rx in _VITALS:
        if key == "bp" and "systolic" in values:
            continue
        if key != "bp" and key in values:
            continue
        m = rx.search(msg)
        if not m:
            continue
        if key == "bp":
            values["systolic"], values["diastolic"] = int(m.group(1)), int(m.group(2))
        else:
            v = float(m.group(1))
            values[key] = int(v) if v.is_integer() else v
    return values


def _name(m):
    n = next((v for k, v in (m.groupdict() if m else {}).items() if k.startswith("name") and v), None)
    return n if n and not _NAME_STOP.match(n) else None


def _with_patient(name, action):
    return ([{"tool": "open_patient", "args": {"query": name}}] if name else []) + [action]


# TASK-0018 eval: Hindi-English possessive "Ravi ka BP 140/90 ...", "Meena ki sugar 150 ..." names the patient
# (before: the vitals bound to whichever chart was open)
_HI_POSS = re.compile(r"^" + _NAME + r"\s+(?:ka|ki|ke)\b\s*")


def _split_for_name(clause):
    """'start a visit for Ravi Kumar' -> ('start a visit', 'Ravi Kumar'); no capitalised name -> (clause, None)."""
    m = _FOR_NAME.search(clause)
    if not m:
        h = _HI_POSS.match(clause)
        if h and not _NAME_STOP.match(h.group("name")):
            return clause[h.end():].strip(), h.group("name")
    if not m or _NAME_STOP.match(m.group("name")):
        return clause, None
    return (clause[:m.start()] + clause[m.end():]).strip(), m.group("name")


def _parse_write(clause):
    """New v2 write/visit/queue/appointment intents for one clause, or None."""
    clause = clause[:1].lower() + clause[1:]  # "Start a visit for Ravi" -> verbs lower case, names keep capitals
    low = clause.lower()
    m = _PHONE.search(clause)
    if not m:
        m = _PHONE_LONG.search(clause)
        m = m if m and len(re.sub(r"\D", "", m.group(1))) >= 10 else None
    if m and len(re.sub(r"\D", "", m.group(1))) >= 6:
        return [{"tool": "search_by_phone", "args": {"phone": m.group(1).strip()}}]

    m = _BOOK.match(clause)
    if m:
        base, name = _split_for_name(clause)
        name = name or _name(m)
        args = {}
        svc = (m.group("svc") or "").strip()
        if svc and not re.fullmatch(r"(?:" + _PRONOUN + r"|new|an?|the)", svc, re.I) and not _NAME_STOP.match(svc) \
                and svc != (name or ""):
            args["service"] = svc
        p = _PROVIDER.search(clause)
        if p:
            args["providerName"] = p.group(1)
        return _with_patient(name, {"tool": "book_appointment", "args": args})

    base, fname = _split_for_name(clause)
    for rx, build in (
            (_END_VISIT, lambda mm: {"tool": "end_visit", "args": {}}),
            (_START_VISIT, lambda mm: {"tool": "start_visit", "args": (
                {"visitType": mm.group("type")} if mm.group("type") and not _VISIT_TYPE_STOP.match(mm.group("type"))
                else {})}),
            (_CHECK_IN, lambda mm: {"tool": "check_in_appointment", "args": {}}),
            (_DONE, lambda mm: {"tool": "queue_transition", "args": {"action": "done"}}),
            (_CALL, lambda mm: {"tool": "queue_transition", "args": {"action": "call"}}),
    ):
        for text in (clause, base):
            mm = rx.match(text)
            if mm:
                return _with_patient(fname or _name(mm), build(mm))
    if _CALL_I.match(clause) and len(clause.split()) <= 4:
        return [{"tool": "queue_transition", "args": {"action": "call"}}]

    for text in (clause, base):
        mm = _QUEUE_ADD.match(text)
        if mm and (re.search(r"\bqueue\b", low) or mm.group("q")):
            q = (mm.group("q") or "").strip()
            args = {}
            q = re.sub(r"^(?:the\s+)?queue\s+(?:for|of)\s+", "", q, flags=re.I)  # "the queue for triage" -> triage
            if q and q.lower() not in ("queue", "the queue", "waiting", "waiting list", "line"):
                args["queue"] = re.sub(r"\s+queue$", "", q, flags=re.I)
            pr = resolve_priority(clause)
            if pr:
                args["priority"] = pr
            if not args.get("queue") and not re.search(r"\bqueue\b|\bline\b|\bwaiting\b", low):
                break  # "add vitals" etc. is not a queue request
            return _with_patient(fname or _name(mm), {"tool": "add_to_queue", "args": args})
    mm = _QUEUE_ADD_HI.match(clause)
    if mm:
        q = (mm.group("q") or "").strip()
        args = {"queue": q} if q and q.lower() not in ("the", "is", "isko", "ko") else {}
        pr = resolve_priority(clause)
        if pr:
            args["priority"] = pr
        return [{"tool": "add_to_queue", "args": args}]
    return None


def _parse_one(clause):
    """One clause -> list of {tool, args} (v1 intents + v2 tools); [] when nothing is recognised."""
    msg = _clean(clause)
    if not msg:
        return []
    w = _parse_write(msg)
    if w:
        return w
    cw = _chart_write(msg)
    if cw:
        return cw

    values = _vitals(msg)
    if values:
        _, name = _split_for_name(msg)
        return _with_patient(name, {"tool": "record_vitals", "args": {"values": values}})

    if _WAITING.search(msg):
        return [{"tool": "open_screen", "args": {"screen": "queue"}}]

    screen = _SCREEN.match(msg)
    if screen:
        return [{"tool": "open_screen", "args": {"screen": _SCREEN_ALIASES[screen.group(1).lower()]}}]

    if _VITALS_WORD.search(msg) and len(msg.split()) <= 5:
        return [{"tool": "open_screen", "args": {"screen": "vitals"}}]

    if _TASKS.search(msg) and len(msg.split()) <= 8:
        f = re.search(r"\b(overdue|pending|urgent|today'?s?|open|completed|done)\b", msg, re.I)
        return [{"tool": "show_tasks", "args": {"filter": f.group(1).lower().rstrip("'s")} if f else {}}]

    if _CHECKOUT.search(msg) and len(msg.split()) <= 8:
        return [{"tool": "open_checkout", "args": {}}]

    # TASK-0037: "check his labs" / "review the results" = this patient's labs, never a patient called "his labs"
    if re.match(r"^(?:check|review|see|look\s+at|show(?:\s+me)?|go\s+through)\s+(?:his|her|their|the|all)?\s*"
                r"(?:(?:abnormal|flagged|latest|recent|new)\s+)?(?:labs?|lab\s+results|results|reports)$", msg, re.I):
        return [{"tool": "review_labs", "args": {}}]
    pm = _PATIENT.match(msg)
    if pm:
        query = next(g for g in pm.groups() if g)
        query = re.sub(r"^(?:named|called)\s+", "", query.strip(" ,.:#-"), flags=re.I)
        query = re.sub(r"\s+(?:please|pls|kindly)$", "", query, flags=re.I)
        query = re.sub(r"'s$", "", query)
        # TASK-0018 eval: "check her in" is not a patient called "her in"
        if query and not _NOT_A_NAME.match(query) and not re.match(r"(?i)(?:him|her|them|his|their)\b", query) \
                and len(query) <= 100:
            return [{"tool": "open_patient", "args": {"query": query}}]
    return []


# ---------------------------------------------------------------------------------------------------------------
# TASK-0037: chart intents (look-ups answered from the chart by the gateway, medicine changes, allergies, episodes,
# lab orders). Words only; every value is grounded again by chart_agent.process.

_Q_START = re.compile(r"^(?:is|are|does|do|did|has|have|any|what|what's|whats|which|when|how|kya|koi)\b", re.I)
_PRON = r"(?:she|he|they|the\s+patient|this\s+patient|patient|pt|her|him|his|woh|ye|yeh|isko|usko|unko)"
_LAB_WORDS = (r"potassium|sodium|chloride|creatinine|creat|urea|bun|hemoglobin|haemoglobin|hb|hgb|sugar|glucose|fbs|"
              r"rbs|a1c|hba1c|inr|tsh|egfr|gfr|cholesterol|ldl|hdl|lipids?|platelets?|wbc|bilirubin|albumin|sgpt|"
              r"sgot|alt|ast|k\+?|na")
_VITAL_WORDS = r"bp|blood\s+pressure|pulse|heart\s+rate|hr|spo2|sats?|oxygen|temp(?:erature)?|weight|height|rr|bmi"
_LOOK_LAB = re.compile(r"\b(?:last|latest|recent|previous|current|today'?s|her|his|the)?\s*(" + _LAB_WORDS +
                       r")\b(?:\s+(?:level|value|result))?", re.I)
_LOOK_VITAL = re.compile(r"\b(" + _VITAL_WORDS + r")\b", re.I)
_ON_DRUG = re.compile(r"\b(?:" + _PRON + r"\s+)?(?:on|taking|le\s+rah[ae]|leti|leta)\s+(?:any\s+)?([a-z][a-z-]{3,})", re.I)
_ALLERGIC_TO = re.compile(r"\ballergic\s+(?:to\s+)?([a-z][a-z -]{2,40}?)(?:\?|$|,|\s+(?:and|with|causing|gives|reaction))"
                          r"|\b([a-z][a-z-]{2,30})\s+(?:se|ki|ka)\s+allergy\b", re.I)
_ADD_ALLERGY = re.compile(r"^(?:add|record|note|document|enter|log|put)\s+(?:an?\s+|new\s+)?(?:drug\s+)?allerg(?:y|ies)\s*"
                          r"(?:to|:|-|for)?\s*(?P<a>[a-z][a-z -]{1,40}?)\s*(?:$|,|\(|\s+(?:with|causing|reaction|-))"
                          r"|^(?:" + _PRON + r"\s+)?(?:is|has\s+(?:an?\s+)?)\s*allergic\s+to\s+(?P<b>[a-z][a-z -]{1,40}?)\s*(?:$|,|\s+(?:with|causing|gives|-))"
                          r"|^(?:" + _PRON + r"\s+)?(?:ko\s+)?(?P<c>[a-z][a-z-]{2,30})\s+(?:se\s+)?allergy\s+hai\b", re.I)
_REACTIONS = re.compile(r"\b(anaphylaxis|rash|hives|urticaria|itching|swelling|angioedema|wheeze|wheezing|"
                        r"vomiting|nausea|diarrh(?:o)?ea|cough|breathlessness|blisters|sjs)\b", re.I)
_MED_RENEW = re.compile(r"^(?:renew|refill|continue|repeat|extend|re-?order)\s+(?:the\s+|her\s+|his\s+)?"
                        r"(?P<n>[a-z][a-z-]{3,}(?:\s+[a-z][a-z-]{3,})?)$"
                        r"|^(?P<n2>[a-z][a-z-]{3,})\s+(?:renew|refill|continue|repeat)$", re.I)
_MED_STOP = re.compile(r"^(?:stop|discontinue|hold|d/?c)\s+(?:the\s+|her\s+|his\s+)?(?P<n>[a-z][a-z-]{3,})$"
                       r"|^(?P<n2>[a-z][a-z-]{3,})\s+(?:band|stop|bandh)$", re.I)
_MED_DOSE = re.compile(r"^(?:increase|decrease|reduce|raise|lower|up|change|make|switch|titrate|bump)\s+"
                       r"(?:the\s+|her\s+|his\s+)?(?P<n>[a-z][a-z-]{3,})(?:\s+dose)?\s+(?:to|at)\s+"
                       r"(?P<d>\d+(?:\.\d+)?)\s*(?P<u>mg|mcg|g|ml|units?|iu)?(?:\s+(?P<f>od|bd|bid|tds|tid|qid|hs|"
                       r"once\s+daily|twice\s+daily|daily|at\s+night))?$"
                       r"|^(?P<n2>[a-z][a-z-]{3,})\s+(?:ko\s+)?(?P<d2>\d+(?:\.\d+)?)\s*(?P<u2>mg|mcg|g|ml|units?|iu)?"
                       r"(?:\s+(?P<f2>od|bd|tds|hs))?\s+(?:kar|karo|badha|ghata)", re.I)
_EPISODE_START = re.compile(r"^(?:start|open|begin|create|new)\s+(?:a\s+|an\s+|new\s+)*(?:(?P<n>[a-z][a-z -]{1,40}?)\s+)?"
                            r"episode(?:\s+(?:of\s+care\s+)?(?:for|of)\s+(?P<n2>[a-z][a-z -]{1,40}))?$", re.I)
_EPISODE_END = re.compile(r"^(?:end|close|finish|complete|stop)\s+(?:the\s+|this\s+|her\s+|his\s+)?(?:current\s+|open\s+)?"
                          r"episode(?:\s+of\s+care)?$", re.I)
_LAB_ORDER = re.compile(r"^(?:order|send|do|get|request|run|check)\s+(?:a\s+|an\s+|the\s+|for\s+)?"
                        r"(?P<l>(?:stat\s+)?[A-Za-z0-9][\w+/-]*(?:\s+[A-Za-z0-9][\w+/-]*){0,3})"
                        r"(?:\s+(?:test|panel|stat|urgently|now))*$", re.I)
_LAB_ORDER_OK = re.compile(r"\b(?:cbc|bmp|cmp|lft|kft|rft|hba1c|a1c|tsh|inr|pt|lipid|urine|ua|ecg|x-?ray|culture|"
                           r"electrolytes|potassium|sodium|creatinine|glucose|sugar|fbs|ppbs|rbs|hemoglobin|hb|esr|crp|"
                           r"troponin|d-dimer|ferritin|b12|vitamin|panel|profile|function|count|test|abg|lytes)\b", re.I)


# TASK-0038 #6: "what changed since the last visit?" (same words as the phone's chart-changes.ts isWhatChangedQuestion;
# the phone answers the short form itself, the gateway answers it inside a longer question)
_SINCE_VISIT = re.compile(r"\bsince\s+(?:the\s+|my\s+|her\s+|his\s+|their\s+)?(?:last|previous|prior)\s+"
                          r"(?:visit|time|consult(?:ation)?)\b", re.I)
_CHANGED = re.compile(r"\b(?:what(?:'?s| is| has)?\s+(?:changed|new|happened|different)|(?:anything|something)\s+new|"
                      r"any\s+(?:changes|updates)|changes|updates|kya\s+(?:badla|naya))\b", re.I)

_NAMES_A_THING = re.compile(r"\b(?:in|with|about|for)\s+(?:the\s+|her\s+|his\s+|their\s+)?(?!him\b|her\b|them\b|"
                            r"this\b|the\s+patient\b|patient\b)[a-z]", re.I)


def _lookup(msg, raw=""):
    """Question about this chart -> [lookup_chart] (answered by the gateway from the chart), else None."""
    low = msg.lower().strip()
    question = raw.rstrip().endswith("?") or (re.match(r"^(?:last|latest|recent|previous|current)\b", low)
                                              and not re.search(r"\d", low)) or _Q_START.match(msg) or re.search(r"\b(?:kya|kitna|kitni|kab|konsi|kaunsi)\b", low)
    since = bool(_CHANGED.search(msg) and _SINCE_VISIT.search(msg))  # "anything new since the last visit, labs..."
    if not question and not since:
        return None
    if _CHANGED.search(msg) and (_SINCE_VISIT.search(msg) or (len(low.split()) <= 7 and not _NAMES_A_THING.search(msg))):
        return [{"tool": "lookup_chart", "args": {"topic": "changes"}}]
    if re.search(r"\ballerg", low):
        m = _ALLERGIC_TO.search(msg)
        term = (m.group(1) or m.group(2)).strip() if m else None
        return [{"tool": "lookup_chart", "args": {"topic": "allergies", **({"term": term} if term else {})}}]
    m = _ON_DRUG.search(msg)
    if m and m.group(1).lower() not in ("the", "this", "that", "any", "medicine", "medicines", "meds", "medications",
                                         "drugs", "list", "episode", "visit"):
        return [{"tool": "lookup_chart", "args": {"topic": "medications", "term": m.group(1)}}]
    if re.search(r"\b(?:meds|medicines|medications|drugs|dawai|dawaiyan)\b", low):
        return [{"tool": "lookup_chart", "args": {"topic": "medications"}}]
    m = _LOOK_LAB.search(msg)
    if m and re.search(r"\b(?:" + _LAB_WORDS + r")\b", low):
        return [{"tool": "lookup_chart", "args": {"topic": "labs", "term": m.group(1)}}]
    if re.search(r"\b(?:abnormal|flagged)\b.*\b(?:labs?|results?)\b|\blabs?\b", low):
        return [{"tool": "lookup_chart", "args": {"topic": "labs", **({"term": "abnormal"} if re.search(r"abnormal|flagged", low) else {})}}]
    m = _LOOK_VITAL.search(msg)
    if m:
        return [{"tool": "lookup_chart", "args": {"topic": "vitals", "term": m.group(1)}}]
    if re.search(r"\bvitals?\b", low):
        return [{"tool": "lookup_chart", "args": {"topic": "vitals"}}]
    if re.search(r"\b(?:problems|conditions|diagnos[ie]s|problem\s+list)\b", low):
        return [{"tool": "lookup_chart", "args": {"topic": "conditions"}}]
    if re.search(r"\bepisode\b", low):
        return [{"tool": "lookup_chart", "args": {"topic": "episode"}}]
    if re.search(r"\bvisit\b", low):
        return [{"tool": "lookup_chart", "args": {"topic": "visit"}}]
    return None


def _chart_write(clause):
    """One clause -> [medicine change | allergy | episode | lab order] or None (TASK-0037)."""
    c = clause.strip()
    m = _ADD_ALLERGY.match(c)
    if m:
        allergen = (m.group("a") or m.group("b") or m.group("c")).strip()
        args = {"allergen": allergen}
        r = _REACTIONS.search(clause)
        if r:
            args["reaction"] = r.group(1).lower()
        sev = re.search(r"\b(mild|moderate|severe)\b", clause, re.I)
        if sev:
            args["severity"] = sev.group(1).lower()
        return [{"tool": "add_allergy", "args": args}]
    m = _MED_DOSE.match(c)
    if m:
        args = {"name": m.group("n") or m.group("n2"), "change": "change_dose", "dose": float(m.group("d") or m.group("d2"))}
        if m.group("u") or m.group("u2"):
            args["doseUnit"] = (m.group("u") or m.group("u2")).lower()
        if m.group("f") or m.group("f2"):
            args["frequency"] = (m.group("f") or m.group("f2")).lower()
        return [{"tool": "change_medication", "args": args}]
    m = _MED_RENEW.match(c)
    if m and (m.group("n") or m.group("n2")).lower() not in ("visit", "episode", "note", "order", "orders"):
        return [{"tool": "change_medication", "args": {"name": m.group("n") or m.group("n2"), "change": "renew"}}]
    m = _MED_STOP.match(c)
    if m and (m.group("n") or m.group("n2")).lower() not in ("visit", "episode", "recording"):
        return [{"tool": "change_medication", "args": {"name": m.group("n") or m.group("n2"), "change": "stop"}}]
    if _EPISODE_END.match(c):
        return [{"tool": "end_episode", "args": {}}]
    m = _EPISODE_START.match(c)
    if m:
        n = (m.group("n") or m.group("n2") or "").strip()
        return [{"tool": "start_episode", "args": {"name": n} if n and n.lower() not in ("new", "an", "a") else {}}]
    m = _LAB_ORDER.match(c)
    if m and _LAB_ORDER_OK.search(m.group("l")):
        name = re.sub(r"^stat\s+|\s+(?:stat|urgently|now|today)$", "", m.group("l"), flags=re.I)
        args = {"kind": "lab", "name": name}
        if re.search(r"\bstat\b|\burgent", clause, re.I):
            args["urgency"] = "stat"
        return [{"tool": "draft_order", "args": args}]
    return None


_SEP = re.compile(r"\s*(?:;|,|\band\s+then\b|\bthen\b|\band\b|\balso\b|&)\s*", re.I)


def note_dictation(message):
    """TASK-0018: the dictated text when the whole message is a note ("note: ...", "write a note that ..."), else None.
    Everything after the prefix is the note's words (data), never further requests."""
    msg = _clean(message or "")
    m = _NOTE.match(msg) if msg else None
    return m.group(1).strip() or None if m else None


def parse(message):
    """Return an ordered list of {tool, args} (unvalidated) for the message; [] when nothing is recognised."""
    msg = _clean(message or "")
    if not msg:
        return []
    sm = _MESSAGE.match(msg)
    if sm and sm.group(2).strip():
        return [{"tool": "send_message", "args": {"to": sm.group(1).strip(), "text": sm.group(2).strip()}}]
    look = _lookup(msg, message)
    if look:  # TASK-0037: a question about this chart (answered from the chart by the gateway)
        return look
    if _ADD_ALLERGY.match(msg):  # TASK-0037: an allergy keeps its reaction/severity clauses
        return _chart_write(msg)
    note = _NOTE.match(msg)
    if note:  # whole message is a note: keep its commas/"and"s
        text = note.group(1).strip()
        return [{"tool": "draft_note", "args": {"text": text}}] if text else [
            {"tool": "open_screen", "args": {"screen": "notes"}}]

    spans, pos = [], 0
    for m in _SEP.finditer(msg):
        spans.append((pos, m.start()))
        pos = m.end()
    spans.append((pos, len(msg)))

    out = []
    for start, end in spans:
        clause = msg[start:end]
        if not clause.strip():
            continue
        nm = _NOTE.match(_clean(clause))
        if nm:  # a note takes the rest of the message
            off = msg.find(nm.group(1), start) if nm.group(1) else -1
            text = msg[off:].strip(" ,.") if off >= 0 else ""
            out.append({"tool": "draft_note", "args": {"text": text}} if text else
                       {"tool": "open_screen", "args": {"screen": "notes"}})
            break
        found = _parse_one(clause)
        prev = out[-1] if out else None
        # TASK-0037: "order CBC, BMP and lipid panel" -> one lab order per listed test
        if not found and prev and prev["tool"] == "draft_order" and prev["args"].get("kind") == "lab" \
                and _LAB_ORDER_OK.search(clause) and len(clause.split()) <= 4:
            found = _chart_write("order " + _clean(clause))
        for a in found or []:
            prev = out[-1] if out else None
            if a["tool"] == "record_vitals" and prev and prev["tool"] == "record_vitals":
                prev["args"]["values"] = {**prev["args"]["values"], **{k: v for k, v in a["args"]["values"].items()
                                                                       if k not in prev["args"]["values"]}}
                continue
            out.append(a)
    if any(a["tool"] == "record_vitals" for a in out):
        out = [a for a in out if a != {"tool": "open_screen", "args": {"screen": "vitals"}}]
    return out
