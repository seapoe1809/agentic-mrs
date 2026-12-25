#!/usr/bin/env python3
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""Seed TODAY's synthetic clinic workflow on the existing Synthea patients (TASK-0016, wiring plan W-03 / W-11).

  python3 -I docker/seed/seed_workflow.py [--patients N] [--verify-only]

What it creates, all on Synthea patients (names with digits) and all with obviously fictitious content:
  - a visit today at the session location for N adult patients (default 12), plus a Visit Note for those seen
  - queue entries in the existing queues: Waiting / In Service / Finished Service (ended)
  - appointments today (some checked in) and tomorrow
  - bills: PENDING and PAID. Line items = knowledgebase billable services (work units + outpatient modifiers);
    prices are the knowledgebase-generated cashier item prices read back from the server, never typed here
  - active drug orders (medicines summary)
  - a demo patient flag (patientflags module; skipped cleanly if the module is absent)
  - >100 lab results today (Lab Results encounters), a few outside the knowledgebase critical range so the
    BACKEND sets interpretation HH/LL from the concept reference ranges (exercises the W-01 paging)
  - W-11: synthetic phone numbers 555-01xx (reserved fictional range) as the "Telephone Number" attribute

"Today" is the local day of the machine running this script (the phone's day), computed at run time.
Arrival / queue times are spread over the last 3 h before the run (never before midnight, never in the future);
a same-day re-run moves still-open seeded queue entries older than that window into it (no "waiting 14 h").
Idempotent: everything is looked up first; a re-run the same day creates nothing new. On a later day it
closes the previous day's still-open seeded visits / queue entries and seeds a fresh day.
Env: AGENTICMRS_URL (default http://localhost/openmrs), AGENTICMRS_USER / AGENTICMRS_PASSWORD (dev defaults),
SEED_LOCATION (location uuid, default Outpatient Clinic).
"""
import argparse, base64, csv, json, os, random, re, sys, urllib.error, urllib.parse, urllib.request
from datetime import datetime, timedelta

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.normpath(os.path.join(HERE, "..", ".."))
KB = os.path.join(REPO, "knowledgebase")
KB_GEN = os.path.join(KB, "sync", "generated")
PHONE_CFG = os.path.join(REPO, "src", "frontend", "esm-agenticmrs-ui", "src", "config-schema.ts")

# SEC[P2|PHI-IN-TRANSIT|SEC-0404]: default http:// URL sends Basic-auth admin credentials in cleartext — require https for non-localhost
ROOT = os.environ.get("AGENTICMRS_URL", "http://localhost/openmrs").rstrip("/")
# SEC[P2|SECRETS|SEC-0405]: dev default admin credentials; production must use a service account from a secret store
AUTH = base64.b64encode(f"{os.environ.get('AGENTICMRS_USER', 'admin')}:{os.environ.get('AGENTICMRS_PASSWORD', 'Admin123')}".encode()).decode()

# Reference-distro metadata (same constants as load_synthea.py); queues/statuses are looked up by name.
LOCATION = os.environ.get("SEED_LOCATION", "44c3efb0-2583-4c80-a79e-1f756a03c0a1")   # Outpatient Clinic
VISIT_TYPE = "7b0f5697-27e3-40c4-8bae-f4049abfb4ed"                                  # Facility Visit
ENC_LABS = "3596fafb-6f6f-4396-8c87-6e63a0f1bd71"                                    # Lab Results
ENC_ORDER = "39da3525-afe4-45ff-8977-c53b7b359158"                                   # Order
CARE_OUTPATIENT = "6f0c9a92-6f24-11e3-af88-005056821db0"
PHONE_ATTR = "14d4f066-15f5-102d-96e4-000c29c2a5d7"                                  # Telephone Number
CASH_POINT_NAME = "OPD Cash Point"
APPT_SERVICE_NAME = "Outpatient Department"
FLAG_NAME = "DEMO seeded test patient"
TAG = "[AgenticMRS synthetic seed]"
# Patients made by the e2e specs ("Uitest46 Critlab46" ...) also carry digits, but are not demo patients: the specs set
# up their own visits / orders on them, and seeding them put test names and critical results on the demo day.
FIXTURE_GIVEN = re.compile(r"uitest", re.I)


def ciel(n):
    return f"{n}" + "A" * (36 - len(str(n)))


# Fictitious medicines for the summary (common generics in the reference dictionary), looked up by name.
DRUGS = [("Amlodipine 5mg", "Once daily", 5), ("Acetaminophen 325 mg", "Thrice daily", 650),
         ("Amoxicillin 500mg", "Thrice daily", 500), ("Atenolol 50mg", "Once daily", 50)]
NOTES = ["Synthetic demo note: fictitious follow-up for app testing. Feels well, no new complaints. Plan: continue current care.",
         "Synthetic demo note: fictitious visit for app testing. Reviewed today's test results. Plan: review again next week.",
         "Synthetic demo note: fictitious consultation for app testing. Discussed diet and exercise. Plan: routine follow-up."]

stats = {k: 0 for k in ("visits", "visits_closed", "visits_repaired", "queue_entries", "queue_entries_ended", "queue_times_refreshed", "appointments",
                        "appointments_checked_in", "bills_pending", "bills_paid", "bill_line_items", "drug_orders",
                        "flags_defined", "visit_notes", "lab_encounters", "lab_obs", "phones", "skipped_existing", "errors")}


class ApiError(Exception):
    pass


def api(method, path, body=None, fhir=False):
    url = path if path.startswith("http") else ROOT + ("/ws/fhir2/R4" if fhir else "/ws/rest/v1") + path
    ctype = "application/fhir+json" if fhir else "application/json"
    req = urllib.request.Request(url, method=method, data=json.dumps(body).encode() if body is not None else None,
                                 headers={"Authorization": "Basic " + AUTH, "Content-Type": ctype, "Accept": ctype})
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            raw = r.read()
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as e:
        body_text = e.read().decode(errors="replace")[:500]
        # SEC[P4|LOGGING|SEC-0406]: opt-in SEED_DEBUG echoes server error bodies; synthetic data only, never enable against real records
        if os.environ.get("SEED_DEBUG"):
            print(body_text, file=sys.stderr)
        err = ApiError(f"{method} {path.split('?')[0]} -> HTTP {e.code}")
        err.body = body_text                      # kept in memory only, for known-error checks (e.g. queue duplicate)
        raise err from None


def q(**kw):
    return "?" + urllib.parse.urlencode(kw)


def iso(dt):
    """OpenMRS REST datetime with the local UTC offset, e.g. 2026-12-03T09:20:00.000-0500."""
    return dt.strftime("%Y-%m-%dT%H:%M:%S.000") + dt.strftime("%z")


def past(dt):
    """Clamp to just before now: OpenMRS rejects visit/encounter times in the future (early-morning runs)."""
    return min(dt, datetime.now().astimezone() - timedelta(seconds=1))


def parse(ts):
    return datetime.strptime(ts, "%Y-%m-%dT%H:%M:%S.%f%z")


def step(label, fn, *a):
    try:
        return fn(*a)
    except ApiError as e:
        print(f"  {label}: {e}", file=sys.stderr)
        stats["errors"] += 1


# ── Static inputs: knowledgebase + phone module config ───────────────────────

def kb_json(rel):
    with open(os.path.join(KB, rel)) as f:
        return json.load(f)


def kb_reference_ranges():
    """concept uuid -> list of KB rows (the same CSV Initializer loads as concept reference ranges)."""
    out = {}
    with open(os.path.join(KB_GEN, "conceptreferencerange", "agenticmrs-adult-labs.csv")) as f:
        for r in csv.DictReader(f):
            out.setdefault(r["Concept Numeric uuid"], []).append(r)
    return out


def phone_note_config():
    """Visit Note encounter type + note concept: defaults from the phone module's config-schema.ts."""
    src = open(PHONE_CFG).read()
    block = src[src.index("visitNote: {"):]
    def default(key):
        return re.search(key + r":\s*{[^}]*?_default:\s*'([^']+)'", block, re.S).group(1)
    return default("encounterTypeUuid"), default("noteConceptUuid"), default("encounterRoleUuid")


# ── Server metadata ──────────────────────────────────────────────────────────

def load_meta():
    m = {}
    m["queues"] = {x["display"]: x for x in api("GET", "/queue" + q(v="custom:(uuid,display,allowedStatuses:(uuid,display),allowedPriorities:(uuid,display))"))["results"]}
    providers = {p["identifier"]: p["uuid"] for p in api("GET", "/provider" + q(v="custom:(uuid,identifier)", limit=100))["results"]}
    roster = [p for p in kb_json("credentialing/providers.json")["providers"]]
    docs = [providers[p["identifier"]] for p in roster if p["category"] == "Doctor" and p["credential_status"] == "verified" and p["identifier"] in providers]
    nurses = [providers[p["identifier"]] for p in roster if p["category"] == "Nurse" and p["identifier"] in providers]
    if not docs:
        raise SystemExit("No knowledgebase doctors on the server: run `make seed` (load_providers.py) first")
    m["doctors"], m["cashier"] = docs, ensure_cashier()
    m["cash_point"] = next(c["uuid"] for c in api("GET", "/billing/cashPoint")["results"] if c["name"] == CASH_POINT_NAME)
    # Work units + outpatient modifiers from the knowledgebase; prices = the KB-generated cashier item prices on the server.
    services = {s["shortName"]: s for s in api("GET", "/billing/billableService" + q(v="full", limit=100))["results"]}
    m["prices"] = {}
    for item in kb_json("billing/work-units.json")["codes"] + kb_json("billing/modifiers.json")["modifiers"]:
        s = services.get(item["code"])
        if item.get("active") and s:
            m["prices"][item["code"]] = {pp["paymentMode"]["uuid"]: pp for pp in s["servicePrices"] if not pp.get("retired")}
            m["prices"][item["code"]]["_service"] = s["uuid"]
    m["op_codes"] = [c["code"] for c in kb_json("billing/work-units.json")["codes"] if c["active"] and c["setting"] == "outpatient"]
    m["op_modifiers"] = [c["code"] for c in kb_json("billing/modifiers.json")["modifiers"] if c["active"] and "outpatient" in c["applies_to"]]
    m["note_type"], m["note_concept"], m["note_role"] = phone_note_config()
    m["ranges"] = kb_reference_ranges()
    m["int_concepts"] = {c for c in m["ranges"] if not api("GET", f"/concept/{c}" + q(v="custom:(allowDecimal)")).get("allowDecimal", True)}
    svc = [s for s in api("GET", "/appointmentService/all/default") if s["name"] == APPT_SERVICE_NAME]
    m["appt_service"] = svc[0]["uuid"] if svc else None
    m["frequencies"] = {f["display"]: f["uuid"] for f in api("GET", "/orderfrequency" + q(v="custom:(uuid,display)"))["results"]}
    m["drugs"] = []
    for name, freq, dose in DRUGS:
        hits = [d for d in api("GET", "/drug" + q(q=name.split()[0], v="custom:(uuid,display,concept:(uuid))", limit=50))["results"] if d["display"] == name]
        if hits and freq in m["frequencies"]:
            m["drugs"].append((hits[0], m["frequencies"][freq], dose))
    mods = {x["uuid"] for x in api("GET", "/module" + q(v="custom:(uuid,started)"))["results"] if x.get("started", True)}
    m["flags_module"] = "patientflags" in mods
    return m


def payment_modes():
    """KB payment modes present on the server, in KB order (Cash first)."""
    with open(os.path.join(KB_GEN, "paymentmodes", "agenticmrs-paymentmodes.csv")) as f:
        return [(r["Uuid"], r["Name"]) for r in csv.DictReader(f) if not r.get("Void/Retire")]


# ── Patients ─────────────────────────────────────────────────────────────────

def pick_patients(n, today):
    """Adult Synthea patients (family names carry digits; e2e fixture patients left out), stable order by uuid."""
    cutoff = (today - timedelta(days=365 * 20)).strftime("%Y-%m-%d")
    out, url = [], "/Patient" + q(birthdate=f"le{cutoff}", _count=100, _summary="data")
    while url and len(out) < 400:
        b = api("GET", url, fhir=True)
        for e in b.get("entry", []):
            p = e["resource"]
            name = (p.get("name") or [{}])[0]
            fam = name.get("family", "")
            if FIXTURE_GIVEN.match(" ".join(name.get("given") or [])):
                continue
            if any(ch.isdigit() for ch in fam) and p.get("gender") in ("male", "female"):
                out.append({"uuid": p["id"], "gender": "M" if p["gender"] == "male" else "F", "name": fam})
        url = next((l["url"] for l in b.get("link", []) if l["relation"] == "next"), None)
    out.sort(key=lambda p: p["uuid"])
    if len(out) < n:
        raise SystemExit(f"Only {len(out)} adult Synthea patients found; run `make seed-patients` first")
    return out[:n]


def ensure_phone(p, i):
    attrs = api("GET", f"/person/{p['uuid']}/attribute" + q(v="custom:(uuid,value,attributeType:(uuid),voided)"))["results"]
    mine = [a for a in attrs if a["attributeType"]["uuid"] == PHONE_ATTR and not a.get("voided")]
    if mine:
        p["phone"] = mine[0]["value"]
        stats["skipped_existing"] += 1
        return
    # reserved fictional range (skill synthea-fixtures), below the scenario patients' 555-019x; first number from i that
    # nobody has: the picked list can shift, and the phone search needs one patient per number
    p["phone"] = next((n for n in (f"555-01{(i + k) % 90:02d}" for k in range(90))
                       if not api("GET", "/patient" + q(q=n, limit=1, v="custom:(uuid)"))["results"]), None)
    if not p["phone"]:
        raise ApiError("no free 555-01xx number left")
    api("POST", f"/person/{p['uuid']}/attribute", {"attributeType": PHONE_ATTR, "value": p["phone"]})
    stats["phones"] += 1


# ── Visits, queue, encounters ────────────────────────────────────────────────

def close_stale(p, midnight, counts=stats):
    """End open queue entries / stop open visits started before today (an earlier seed), so today is fresh.

    A visit may not stop before its own last activity. Stopping every visit at start + 4 h cut off patients who were
    transferred to another queue later than that, and the server then refuses every change to such an entry
    (400 queue.entry.error.cannotStartAfterVisitStopDate), so it stayed open for good. So: entries first, then the visit
    at max(start + 4 h, last entry, last encounter). A visit an older seed already cut short is moved to just after the
    entry's start, so the entry can be ended.
    """
    def end_of(start):
        return past(max(start + timedelta(minutes=1), min(start + timedelta(hours=4), midnight - timedelta(seconds=1))))

    visits = api("GET", "/visit" + q(patient=p["uuid"], includeInactive="false",
                                      v="custom:(uuid,startDatetime,encounters:(encounterDatetime,voided))"))["results"]
    stale = {v["uuid"]: v for v in visits if parse(v["startDatetime"]) < midnight}
    last = {}                                     # stale visit uuid -> latest queue activity
    for e in api("GET", "/queue-entry" + q(patient=p["uuid"], limit=100,
                                            v="custom:(uuid,startedAt,endedAt,visit:(uuid,stopDatetime))"))["results"]:
        visit = e.get("visit") or {}
        start, end = parse(e["startedAt"]), parse(e["endedAt"]) if e.get("endedAt") else None
        if not end and (start < midnight or visit.get("uuid") in stale):
            end, stop = end_of(start), parse(visit["stopDatetime"]) if visit.get("stopDatetime") else None
            if stop and stop <= start:
                end = start + timedelta(minutes=1)
                api("POST", f"/visit/{visit['uuid']}", {"stopDatetime": iso(end)})
                counts["visits_repaired"] = counts.get("visits_repaired", 0) + 1
            elif stop:
                end = min(end, stop)
            api("POST", f"/queue-entry/{e['uuid']}", {"endedAt": iso(end)})
            counts["queue_entries_ended"] += 1
        if visit.get("uuid") in stale and end:
            last[visit["uuid"]] = max(end, last.get(visit["uuid"], end))
    for uuid, v in stale.items():
        times = [parse(x["encounterDatetime"]) for x in v.get("encounters", []) if not x.get("voided")]
        stop = max([end_of(parse(v["startDatetime"])), *times, *([last[uuid]] if uuid in last else [])])
        api("POST", f"/visit/{uuid}", {"stopDatetime": iso(stop)})
        counts["visits_closed"] += 1


def ensure_visit(p, at, midnight):
    vs = api("GET", "/visit" + q(patient=p["uuid"], includeInactive="true", fromStartDate=iso(midnight),
                                  v="custom:(uuid,startDatetime,stopDatetime,encounters:(uuid,encounterType:(uuid),voided))"))["results"]
    if vs:
        stats["skipped_existing"] += 1
        return vs[0]
    v = api("POST", "/visit", {"patient": p["uuid"], "visitType": VISIT_TYPE, "location": LOCATION, "startDatetime": iso(past(at))})
    stats["visits"] += 1
    v["encounters"] = []
    return v


def enc_count(visit, etype):
    return sum(1 for e in visit.get("encounters", []) if e["encounterType"]["uuid"] == etype and not e.get("voided"))


def lab_value(m, concept, gender, rng, critical=None):
    rows = [r for r in m["ranges"][concept] if "getGender" not in r["Criteria"] or f'"{gender}"' in r["Criteria"]]
    r = rows[0]
    f = lambda k: float(r[k]) if r[k] != "" else None
    lo, hi = f("Normal low"), f("Normal high")
    if critical == "high":
        val = f("Critical high") + 0.1 * (f("Absolute high") - f("Critical high"))
    elif critical == "low":
        val = f("Critical low") - 0.25 * (f("Critical low") - f("Absolute low"))
    else:
        val = lo + (hi - lo) * rng.uniform(0.2, 0.8)
    return round(val) if concept in m["int_concepts"] else round(val, 1)


# Which patients get a critical result (index -> (concept, direction)); concepts must have KB critical limits.
CRITICAL = {2: (ciel(1133), "high"), 5: (ciel(887), "low"), 8: (ciel(1132), "low")}
REPEAT_PANEL = [ciel(887), ciel(1132), ciel(1133)]


def ensure_labs(m, p, i, visit, at, rng):
    have = enc_count(visit, ENC_LABS)
    panels = [(at, list(m["ranges"]))]
    if i < 4:                                     # repeat chemistry later in the day for a few patients
        panels.append((at + timedelta(minutes=30), REPEAT_PANEL))
    for n, (when, concepts) in enumerate(panels):
        if n < have:
            stats["skipped_existing"] += 1
            continue
        crit = CRITICAL.get(i) if n == 0 else None
        obs = [{"person": p["uuid"], "concept": c, "obsDatetime": iso(past(when)),
                "value": lab_value(m, c, p["gender"], rng, crit[1] if crit and crit[0] == c else None)} for c in concepts]
        api("POST", "/encounter", {"patient": p["uuid"], "visit": visit["uuid"], "encounterType": ENC_LABS,
                                   "location": LOCATION, "encounterDatetime": iso(past(when)), "obs": obs})
        stats["lab_encounters"] += 1
        stats["lab_obs"] += len(obs)


def ensure_note(m, p, i, visit, at):
    if enc_count(visit, m["note_type"]):
        stats["skipped_existing"] += 1
        return
    api("POST", "/encounter", {"patient": p["uuid"], "visit": visit["uuid"], "encounterType": m["note_type"],
                               "location": LOCATION, "encounterDatetime": iso(past(at)),
                               "encounterProviders": [{"provider": m["doctors"][i % len(m["doctors"])], "encounterRole": m["note_role"]}],
                               "obs": [{"person": p["uuid"], "concept": m["note_concept"], "obsDatetime": iso(past(at)),
                                        "value": f"{NOTES[i % len(NOTES)]} {TAG}"}]})
    stats["visit_notes"] += 1


def ensure_queue(m, p, visit, queue_name, status, priority, at, ended_at=None, window_start=None):
    existing = api("GET", "/queue-entry" + q(patient=p["uuid"], v="custom:(uuid,startedAt,endedAt,queue:(uuid),visit:(uuid))"))["results"]
    window_start = window_start or at
    qu_uuid = m["queues"][queue_name]["uuid"]
    # skip if this visit is queued, or the patient is still waiting in this queue (server rejects duplicates)
    mine = [e for e in existing if (e.get("visit") or {}).get("uuid") == visit["uuid"]]
    if mine or any((e.get("queue") or {}).get("uuid") == qu_uuid and not e.get("endedAt") for e in existing):
        # same-day re-run later in the day: an entry of today's seeded visit still open and older than the window
        # (e.g. seeded at 08:00, re-run at 22:00) moves to its slot in the current window; idempotent within the window
        for e in mine:
            if not e.get("endedAt") and e.get("startedAt") and parse(e["startedAt"]) < window_start - REFRESH_SLACK:
                api("POST", f"/queue-entry/{e['uuid']}", {"startedAt": iso(past(at))})
                stats["queue_times_refreshed"] += 1
        stats["skipped_existing"] += 1
        return
    qu = m["queues"][queue_name]
    st = next(s["uuid"] for s in qu["allowedStatuses"] if s["display"] == status)
    pr = next(s["uuid"] for s in qu["allowedPriorities"] if s["display"] == priority)
    body = {"queue": {"uuid": qu["uuid"]}, "status": {"uuid": st}, "priority": {"uuid": pr}, "patient": {"uuid": p["uuid"]},
            "visit": {"uuid": visit["uuid"]}, "startedAt": iso(past(at)), "sortWeight": 0}
    try:
        entry = api("POST", "/queue-entry", body)
    except ApiError as e:
        if "queue.entry.error.duplicate" in getattr(e, "body", ""):   # already waiting in this queue (e.g. from a test run)
            stats["skipped_existing"] += 1
            return
        raise
    if ended_at:                                  # endedAt can't be set on create, only on update
        api("POST", f"/queue-entry/{entry['uuid']}", {"endedAt": iso(past(ended_at))})
    stats["queue_entries"] += 1


# ── Billing ──────────────────────────────────────────────────────────────────

def ensure_bill(m, p, i, paid, midnight, modes):
    bills = api("GET", "/billing/bill" + q(patientUuid=p["uuid"], v="custom:(uuid,dateCreated,voided,status,lineItems:(uuid,price,quantity))"))["results"]
    bill = next((b for b in bills if not b.get("voided") and parse(b["dateCreated"]) >= midnight), None)
    mode_uuid = modes[i % min(3, len(modes))][0] if paid else modes[0][0]   # Cash / Card / UPI
    if bill:
        stats["skipped_existing"] += 1
    else:
        codes = [m["op_codes"][i % len(m["op_codes"])]]
        if i % 2 == 0 and m["op_modifiers"]:               # a modifier the KB allows for outpatient work
            codes.append(m["op_modifiers"][(i // 2) % len(m["op_modifiers"])])
        lines = []
        for n, code in enumerate(codes):
            price = m["prices"].get(code, {}).get(mode_uuid)
            if not price:
                raise ApiError(f"no KB price for {code} / payment mode {mode_uuid}")
            lines.append({"billableService": m["prices"][code]["_service"], "quantity": 1, "price": price["price"],
                          "priceName": price["name"], "priceUuid": price["uuid"], "lineItemOrder": n, "status": "PENDING"})
        bill = api("POST", "/billing/bill", {"cashPoint": m["cash_point"], "cashier": m["cashier"], "patient": p["uuid"],
                                             "lineItems": lines, "payments": [], "status": "PENDING"})
        stats["bill_line_items"] += len(lines)
        stats["bills_paid" if paid else "bills_pending"] += 1
    if paid and bill.get("status") != "PAID":
        total = sum(float(li["price"]) * li.get("quantity", 1) for li in bill["lineItems"])
        api("POST", f"/billing/bill/{bill['uuid']}", {"payments": [{"amount": total, "amountTendered": total, "attributes": [],
                                                                    "instanceType": mode_uuid}]})


def ensure_cashier():
    """billing only accepts payments from a user who is a provider: give the dev admin's person a provider record."""
    sess = api("GET", "/session" + q(v="custom:(user:(person:(uuid)),currentProvider:(uuid))"))
    if sess.get("currentProvider"):
        return sess["currentProvider"]["uuid"]
    person = sess["user"]["person"]["uuid"]
    mine = [x for x in api("GET", "/provider" + q(v="custom:(uuid,person:(uuid))", limit=100))["results"]
            if (x.get("person") or {}).get("uuid") == person]
    if mine:
        return mine[0]["uuid"]
    # Required credential attributes (knowledgebase attribute types) filled with obviously fictitious dev values.
    fake = {"category": "Other", "license_number": "TEST-DEV-000000", "license_authority": "Test (dev seed only)",
            "license_expiry": (datetime.now() + timedelta(days=365)).strftime("%Y-%m-%d"), "credential_status": "pending"}
    attrs = [{"attributeType": t["uuid"], "value": fake[t["key"]]} for t in kb_json("credentialing/attribute-types.json")["types"]
             if t["min"] > 0 and t["key"] in fake]
    # SEC[P3|AUTHZ|SEC-0151]: dev seed makes the admin super-user a provider (cashier) so seeded bills can be paid (billing requires the paying user to be a provider); production cashiers are real staff accounts
    return api("POST", "/provider", {"person": person, "identifier": "DEV-ADMIN-CASHIER", "attributes": attrs})["uuid"]


# ── Orders, appointments, flags ──────────────────────────────────────────────

def ensure_drug_orders(m, p, i, visit, at):
    active = api("GET", "/order" + q(patient=p["uuid"], careSetting=CARE_OUTPATIENT, status="ACTIVE",
                                     v="default"))["results"]   # custom:(drug) fails when test orders are active
    have = {(o.get("drug") or {}).get("uuid") for o in active}
    wanted = [m["drugs"][(i + k) % len(m["drugs"])] for k in range(2)] if m["drugs"] else []
    todo = [d for d in wanted if d[0]["uuid"] not in have]
    if not todo:
        stats["skipped_existing"] += 1
        return
    enc = api("POST", "/encounter", {"patient": p["uuid"], "visit": visit["uuid"], "encounterType": ENC_ORDER,
                                     "location": LOCATION, "encounterDatetime": iso(past(at)),
                                     "encounterProviders": [{"provider": m["doctors"][0], "encounterRole": m["note_role"]}]})
    for drug, freq, dose in todo:
        api("POST", "/order", {"type": "drugorder", "action": "NEW", "patient": p["uuid"], "careSetting": CARE_OUTPATIENT,
                               "encounter": enc["uuid"], "orderer": m["doctors"][0], "drug": drug["uuid"],
                               "concept": drug["concept"]["uuid"], "dosingType": "org.openmrs.SimpleDosingInstructions",
                               "dose": dose, "doseUnits": ciel(161553), "route": ciel(160240), "frequency": freq,
                               "duration": 30, "durationUnits": ciel(1072), "quantity": 30, "quantityUnits": ciel(1513),
                               "numRefills": 0, "asNeeded": False, "dosingInstructions": f"Synthetic demo order {TAG}"})
        stats["drug_orders"] += 1


def ensure_appointment(m, p, i, start, check_in):
    if not m["appt_service"]:
        return
    day0 = start.replace(hour=0, minute=0, second=0, microsecond=0)
    found = [a for a in api("POST", "/appointments/search", {"startDate": iso(day0), "endDate": iso(day0 + timedelta(days=1, seconds=-1))})
             if a["patient"]["uuid"] == p["uuid"] and a["service"]["uuid"] == m["appt_service"]]
    if found:
        stats["skipped_existing"] += 1
        appt = found[0]
    else:
        appt = api("POST", "/appointment", {"patientUuid": p["uuid"], "serviceUuid": m["appt_service"], "locationUuid": LOCATION,
                                            "startDateTime": iso(start), "endDateTime": iso(start + timedelta(minutes=20)),
                                            "appointmentKind": "Scheduled", "status": "Scheduled",
                                            "providers": [{"uuid": m["doctors"][i % len(m["doctors"])], "response": "ACCEPTED"}],
                                            "comments": f"Synthetic demo appointment {TAG}"})
        stats["appointments"] += 1
    if check_in and appt.get("status") == "Scheduled":
        api("POST", f"/appointments/{appt['uuid']}/status-change", {"toStatus": "CheckedIn", "onDate": iso(min(start, datetime.now().astimezone()))})
        stats["appointments_checked_in"] += 1


def ensure_flag(m, flagged):
    """Demo flag (no clinical logic): matches seeded patients by their fictional phone number."""
    if not m["flags_module"]:
        print("  patientflags module not running: flags skipped")
        return
    # Only our own fictional numbers go into the flag's SQL (values read back from the server are re-checked).
    numbers = ",".join(f"'{p['phone']}'" for p in flagged if re.fullmatch(r"555-01\d\d", p.get("phone") or ""))
    if not numbers:
        return
    criteria = ("select p.patient_id from patient p join person_attribute a on a.person_id = p.patient_id "
                "join person_attribute_type t on t.person_attribute_type_id = a.person_attribute_type_id "
                f"where t.uuid = '{PHONE_ATTR}' and a.voided = 0 and a.value in ({numbers})")
    flags = api("GET", "/patientflags/flag" + q(v="custom:(uuid,name,criteria)"))["results"]
    flag = next((f for f in flags if f["name"] == FLAG_NAME), None)
    body = {"name": FLAG_NAME, "criteria": criteria, "evaluator": "org.openmrs.module.patientflags.evaluator.SQLFlagEvaluator",
            "message": f"DEMO flag on synthetic test data - not a clinical alert {TAG}", "enabled": True}
    if not flag:
        api("POST", "/patientflags/flag", body)
        stats["flags_defined"] += 1
    elif flag.get("criteria") != criteria:
        api("POST", f"/patientflags/flag/{flag['uuid']}", body)


# ── Main ─────────────────────────────────────────────────────────────────────

# TASK-0039 #18 follow-up: arrivals spread over the LAST few hours, not from clinic open (08:00), so a late run
# doesn't show "waiting 14 h". Never before today's midnight, never in the future.
WINDOW = timedelta(hours=3)          # earliest arrival = now - 3 h
REFRESH_SLACK = timedelta(minutes=30)  # a re-run within 30 min moves nothing (the window start moves with the clock)
LAST_ARRIVAL = timedelta(minutes=40)  # latest arrival = now - 40 min (labs/notes/orders follow within minutes)


def clinic_window(now, midnight):
    """(first arrival, span) for today's seeded patients: [max(midnight + 1 min, now - 3 h), now - 40 min]."""
    first = max(midnight + timedelta(minutes=1), now - WINDOW)
    return first, max(now - LAST_ARRIVAL - first, timedelta(0))


def seed(n):
    now = datetime.now().astimezone()
    midnight = now.replace(hour=0, minute=0, second=0, microsecond=0)
    first, span = clinic_window(now, midnight)
    m = load_meta()
    modes = payment_modes()
    pts = pick_patients(n + 4, midnight)            # n with a visit today, 4 more with an appointment tomorrow
    today_pts, later_pts = pts[:n], pts[n:]
    print(f"Seeding {midnight:%Y-%m-%d} workflow for {n} Synthea patients at {ROOT} ...")
    for i, p in enumerate(pts):
        step("phone", ensure_phone, p, i)
    flagged = [today_pts[1], today_pts[4], today_pts[7]]
    step("flag", ensure_flag, m, flagged)
    for i, p in enumerate(today_pts):
        rng = random.Random(f"{midnight:%Y%m%d}-{p['uuid']}")
        at = first + span * i / n
        step("close stale", close_stale, p, midnight)
        visit = step("visit", ensure_visit, p, at, midnight)
        if not visit:
            continue
        step("labs", ensure_labs, m, p, i, visit, at + timedelta(minutes=1), rng)
        if 4 <= i <= 9:                              # seen by a clinician: In Service + Finished
            step("note", ensure_note, m, p, i, visit, at + timedelta(minutes=2))
        if i % 3 == 0:
            step("orders", ensure_drug_orders, m, p, i, visit, at + timedelta(minutes=3))
        if i < 4:
            step("queue", ensure_queue, m, p, visit, "Outpatient Consultation", "Waiting", "Urgent" if i == 2 else "Not Urgent", at, None, first)
        elif i < 7:
            step("queue", ensure_queue, m, p, visit, "Outpatient Consultation", "In Service", "Not Urgent", at, None, first)
        elif i < 10:
            step("queue", ensure_queue, m, p, visit, "Outpatient Triage", "Finished Service", "Not Urgent", at, at + timedelta(minutes=4), first)
        else:
            step("queue", ensure_queue, m, p, visit, "Outpatient Triage", "Waiting", "Not Urgent", at, None, first)
        if i < 10:
            step("bill", ensure_bill, m, p, i, i >= 6, midnight, modes)
        if i < 6:
            step("appointment", ensure_appointment, m, p, i, max(at - timedelta(minutes=10), midnight), i < 3)
    for k, p in enumerate(later_pts + today_pts[7:9]):
        step("appointment", ensure_appointment, m, p, k, midnight + timedelta(days=1, hours=9, minutes=30 * k), False)
    print(json.dumps(stats))
    return today_pts, midnight


def verify(today_pts, midnight):
    """Same REST calls as the phone app (docs/schema/connections.yaml C-005/7/8/9/10/14/15/21/23/82)."""
    day = midnight.strftime("%Y-%m-%d")
    c = {}
    c["C-005 visits today"] = len(api("GET", "/visit" + q(includeInactive="true", fromStartDate=iso(midnight), limit=100, v="custom:(uuid)"))["results"])
    qe = api("GET", "/queue-entry" + q(isEnded="false", limit=100, v="custom:(uuid,status:(display))"))["results"]
    c["C-007 open queue entries"] = {s: sum(1 for e in qe if e["status"]["display"] == s) for s in {e["status"]["display"] for e in qe}}
    c["C-008 PENDING bills"] = len(api("GET", "/billing/bill" + q(status="PENDING", limit=100, v="custom:(uuid)"))["results"])
    c["PAID bills"] = len(api("GET", "/billing/bill" + q(status="PAID", limit=100, v="custom:(uuid)"))["results"])
    labs, crit, url = 0, 0, "/Observation" + q(category="laboratory", date=f"ge{day}", _sort="-date", _count=100, _summary="data")
    while url:
        b = api("GET", url, fhir=True)
        for e in b.get("entry", []):
            o = e["resource"]
            labs += 1
            codes = {cd.get("code") for i in o.get("interpretation", []) for cd in i.get("coding", [])}
            crit += bool(codes & {"HH", "LL", "AA"})
        url = next((l["url"] for l in b.get("link", []) if l["relation"] == "next"), None)
    c["C-009 lab obs today (paged)"], c["C-009 critical (HH/LL/AA)"] = labs, crit
    flags = meds = notes = bills_full = 0
    for p in today_pts:
        try:
            flags += len(api("GET", "/patientflags/patientflag" + q(patient=p["uuid"], v="custom:(uuid,message,voided,flag:(display))"))["results"])
        except ApiError:
            pass
        mr = api("GET", "/MedicationRequest" + q(patient=p["uuid"], _count=100, _summary="data"), fhir=True)
        meds += sum(1 for e in mr.get("entry", []) if e["resource"].get("status") == "active")
        notes += len(api("GET", "/encounter" + q(patient=p["uuid"], encounterType=phone_note_config()[0], order="desc", limit=20, v="custom:(uuid)"))["results"])
        bills_full += len(api("GET", "/billing/bill" + q(patientUuid=p["uuid"], v="full"))["results"])
    c["C-014 patient flags (seeded patients)"], c["C-015 active MedicationRequest (seeded patients)"] = flags, meds
    c["C-021 Visit Note encounters (seeded patients)"], c["C-023 bills by patient (seeded patients)"] = notes, bills_full
    appts = api("POST", "/appointments/search", {"startDate": iso(midnight), "endDate": iso(midnight + timedelta(days=2, seconds=-1))})
    c["C-082 appointments today+tomorrow"] = {s: sum(1 for a in appts if a["status"] == s) for s in {a["status"] for a in appts}}
    found = 0
    for p in today_pts:
        hits = api("GET", "/patient" + q(q=p.get("phone", "-"), limit=50, v="custom:(uuid)"))["results"]
        found += any(h["uuid"] == p["uuid"] for h in hits)
    c["C-010 phone search hits"] = f"{found}/{len(today_pts)}"
    pat = api("GET", f"/personattributetype/{PHONE_ATTR}" + q(v="custom:(searchable)"))
    if not pat.get("searchable"):
        print("WARNING: Telephone Number is not searchable; restart the backend so Initializer applies "
              "docker/initializer/personattributetypes (W-11)", file=sys.stderr)
    print(json.dumps(c, indent=1))
    return c


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--patients", type=int, default=12)
    ap.add_argument("--verify-only", action="store_true")
    a = ap.parse_args()
    if a.verify_only:
        now = datetime.now().astimezone()
        midnight = now.replace(hour=0, minute=0, second=0, microsecond=0)
        pts = pick_patients(a.patients + 4, midnight)[:a.patients]
        for p in pts:
            attrs = api("GET", f"/person/{p['uuid']}/attribute" + q(v="custom:(value,attributeType:(uuid))"))["results"]
            p["phone"] = next((x["value"] for x in attrs if x["attributeType"]["uuid"] == PHONE_ATTR), None)
        verify(pts, midnight)
        return
    pts, midnight = seed(a.patients)
    verify(pts, midnight)
    if stats["errors"]:
        sys.exit(1)


if __name__ == "__main__":
    main()
