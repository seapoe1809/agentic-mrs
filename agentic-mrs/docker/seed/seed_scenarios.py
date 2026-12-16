#!/usr/bin/env python3
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""Clinical-workflow scenario patients (TASK-0039 item 18), all synthetic, all obviously fictitious.

  python3 -I docker/seed/seed_scenarios.py [--verify-only] [--refresh]

Four dedicated test patients (given name "Test", family "Scenario-*", address "Example St", phone 555-019x):
  Scenario-DMHTN   F 58  T2DM + essential hypertension; HbA1c x4 on CIEL 159644 (the concept the knowledgebase
                         reference range and the phone read), serum creatinine x4 on CIEL 790 (rising, last 2 above
                         normal), BP x4, active Metformin 1000mg + Amlodipine 5mg; appointment today.
                         TASK-0041/0043: enrolled in "NCD care (NP-NCD)" (state "NCD on treatment"; Initializer program,
                         looked up by uuid; earlier runs' "Outpatient Diabetes Education Program" enrolment is kept)
                         since the first review; every
                         review visit has a signed Visit Note (Subjective/Objective/Assessment/Plan, Clinician provider)
                         with coded visit diagnoses T2DM (primary) + HTN (secondary), both confirmed; ENDED medicines for
                         the order history: Atenolol 50mg (12 m ago, DISCONTINUED at the 6 m review), Amoxicillin 500mg
                         (6 m review, 7 days, auto-expired) and Glybenclamide Co 5mg (9 m review, 195 days, expired ~75 d
                         before the first-seed day); 3 typed records (attachments, caption prefix "[Type yyyy-mm-dd]"):
                         2 PDF (Lab report, Referral) + 1 PNG (Photo), generated in this script, obviously fake
  Scenario-Child   M     born 14 months before the FIRST seed run; growth (weight, length, head circumference) at
                         birth, 6 w, 10 w, 14 w, 6 m, 9 m, 12 m; immunizations given at birth, 6 w and 10 w only
                         (14 w and 9 m doses missing = partial / overdue)
  Scenario-CritK   M 66  drug allergy Penicillins (Hives, Moderate); potassium 4.3 last month and a CRITICAL 7.2 today
                         (backend flags HH from the knowledgebase range; nothing acknowledges it)
  Scenario-Triage  F 34  visit today, Vitals today with abnormal values (BP 168/104, P 118, T 38.7, RR 24, SpO2 92),
                         waiting in Outpatient Triage (Not Urgent, started 15 min before the run)
TASK-0042 ward scenarios (bedmanagement beds W1-01..06 on Ward 1, W2-01..03 on Ward 2, bed type "General"):
  Scenario-Ward          M 71  admitted to Ward 1 three days before the first run, bed W1-01, vitals + signed ward-round
                               note (pneumonia), serum potassium test order IN_PROGRESS (lab "In progress")
  Scenario-WardTransfer  F 49  admitted to Ward 1 two days before, bed W1-02, TRANSFER request to Ward 2, serum potassium
                               test order ORDERED (lab "To do")
  Scenario-WardAdmit     M 62  open outpatient visit, Visit Note with an ADMIT disposition to Ward 1 (request waiting)
  Their visits stay open across days. A test order completed/declined in a lab walk is replaced on the next run; a
  discharged / admitted scenario is NOT reset (end the visit by hand, then re-run to start a new stay / request).

TASK-0048 guardians (ADR 0012; fictitious people, not patients; guardian = person A, child = person B):
  Test Scenario-Guardian  F 31  Guardian/Ward of Test Scenario-Child, phone 555-0197 on her own Telephone Number
                                attribute, plus ONE "care: given" consent obs group on the child (no encounter,
                                verification in person, given by = her person uuid)
  Test Scenario-Parent    M 42  Parent/Child of the TASK-0047 child Lynn917 Halvorson124 (looked up, skipped if absent),
                                phone 555-0198
--refresh (TASK-0048): add-only top-up for time-windowed tests, after the normal run: CritK gets a NEW critical
  potassium (Lab Results encounter in today's visit) when it has no unacknowledged critical potassium in the last
  72 h; Triage gets NEW vitals when its newest vitals are over 1 h old. Nothing is voided, edited or deleted.
History (conditions, past visits (dated relative to the first-seed day), labs, growth, vaccines, medicines, allergy) is created once. "Today" items (DMHTN
appointment, CritK critical potassium visit, Triage visit + vitals + queue entry) are created once per local day;
the previous day's still-open scenario visits / queue entries are closed first. Re-running the same day adds nothing.
No concepts, roles or privileges are created or changed: everything is looked up and the run stops if one is missing.
Env: same as seed_workflow.py (AGENTICMRS_URL, AGENTICMRS_USER, AGENTICMRS_PASSWORD, SEED_LOCATION).
"""
import argparse, json, os, struct, sys, urllib.error, urllib.request, uuid as uuidlib, zlib
from datetime import datetime, timedelta

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))   # -I drops the script dir from sys.path
import seed_workflow as sw                                         # noqa: E402  (shared REST helpers + constants)
from seed_workflow import api, q, iso, past, parse, ciel, ApiError  # noqa: E402

TAG = sw.TAG
CLINICIAN_ROLE = "240b26f9-dd88-4172-823d-4a8bfeb7841f"   # encounter role Clinician (reference distro)
IDGEN_SOURCE = "8549f706-7e85-4c1d-9424-217d50a2988b"   # Generator for OpenMRS ID (reference distro)
ENC_VITALS, ENC_LABS, ENC_ORDER, ENC_IMM = ("67a71486-1a54-468f-ac3e-7091a9a79584", sw.ENC_LABS, sw.ENC_ORDER,
                                            "29c02aff-9a93-46c9-bf6f-48b552fcb1fa")
C = {k: ciel(v) for k, v in dict(
    sbp=5085, dbp=5086, pulse=5087, temp=5088, weight=5089, height=5090, spo2=5092, rr=5242, headc=5314,
    hba1c=159644, creat=790, potassium=1133, dm2=142473, htn=140987, pneumonia=114100, penicillins=162297, hives=111061,
    moderate=1499, bcg=886, opv=783, hepb=782, dtp=781, rota=83531, pcv=82215, mr=162586).items()}
DRUGS = [("405bf055-32ff-405c-b041-4e4543f66e99", "Metformin 1000mg", "Twice daily", 1000),
         ("00a789ff-da44-42b9-b929-3a069d98d3e1", "Amlodipine 5mg", "Once daily", 5)]

# TASK-0041: ended medicines (drug name, start months before anchor, how it ends, dose, frequency, reason)
#   ("stop", m) = DISCONTINUE order at the m-month review; ("days", n) = duration n days (server sets autoExpireDate).
PAST_DRUGS = [("Atenolol 50mg", 12, ("stop", 6), 50, "Once daily", "Changed to amlodipine at review (synthetic)"),
              ("Glybenclamide Co 5mg", 9, ("days", 195), 5, "Once daily", None),
              ("Amoxicillin 500mg", 6, ("days", 7), 500, "Thrice daily", None)]
# TASK-0043: NCD care (NP-NCD, India) program from docker/initializer (schema); looked up by uuid, never created here.
# The earlier "Outpatient Diabetes Education Program" enrolment (TASK-0041 runs) is left as it is.
DMHTN_PROGRAM = "ff3f5d8a-ff54-4370-b392-2eac87b281a6"         # NCD care (NP-NCD)
DMHTN_PROGRAM_STATE = "8eb7eda8-1b30-4531-afd8-acef5fbf1837"   # workflow "NCD care status" -> "NCD on treatment"
# Visit note per review (months ago -> Subjective, Objective, Assessment, Plan). Fictitious, for app testing only.
DMHTN_NOTES = {
    12: ("Synthetic test note. Thirsty, tired for 2 months. No chest pain.", "BP 156/96. Weight 82 kg. HbA1c 9.1 %.",
         "Type 2 diabetes, poorly controlled. Hypertension, not at target.",
         "Continue atenolol. Diet and walking advice. Enrol in diabetes education. Review in 3 months with HbA1c."),
    9: ("Synthetic test note. Feels better, walking daily. Sore throat last week, settled.", "BP 148/92. Weight 81 kg. HbA1c 8.4 %.",
        "Type 2 diabetes improving. Hypertension, not at target.",
        "Start glybenclamide for 6 months. Home BP diary. Review in 3 months."),
    6: ("Synthetic test note. Cough and fever for 3 days. Tired on atenolol.", "BP 142/90. Weight 80.2 kg. HbA1c 7.9 %. Chest clear.",
        "Type 2 diabetes improving. Hypertension, not at target. Acute bronchitis.",
        "Stop atenolol. Amoxicillin for 7 days. Kidney test again in 3 months (creatinine rising). Review in 3 months."),
    3: ("Synthetic test note. No new complaints. Takes medicines most days.", "BP 138/88. Weight 79.5 kg. HbA1c 7.4 %. Creatinine 118.",
        "Type 2 diabetes near target. Hypertension improving. Creatinine above normal.",
        "Start metformin and amlodipine. Creatinine and HbA1c again in 3 months. Next visit in 3 months."),
}
# Typed records (TASK-0041 #9 caption prefix): (record word, days before anchor, caption text, kind)
DMHTN_RECORDS = [("Lab report", 92, "HbA1c and creatinine from outside lab (synthetic test document)", "pdf"),
                 ("Referral", 182, "Eye check referral letter (synthetic test document)", "pdf"),
                 ("Photo", 90, "Foot check photo (synthetic test image)", "png")]

PATIENTS = {
    "DMHTN": {"family": "Scenario-DMHTN", "gender": "female", "age_days": 58 * 365 + 40, "phone": "555-0190"},
    "Child": {"family": "Scenario-Child", "gender": "male", "age_days": 427, "phone": "555-0191"},
    "CritK": {"family": "Scenario-CritK", "gender": "male", "age_days": 66 * 365 + 100, "phone": "555-0192"},
    "Triage": {"family": "Scenario-Triage", "gender": "female", "age_days": 34 * 365 + 200, "phone": "555-0193"},
    # TASK-0042: ward / inpatient scenarios (their visits stay open across days: never closed by close_stale)
    "Ward": {"family": "Scenario-Ward", "gender": "male", "age_days": 71 * 365 + 30, "phone": "555-0194"},
    "WardTransfer": {"family": "Scenario-WardTransfer", "gender": "female", "age_days": 49 * 365 + 150, "phone": "555-0195"},
    "WardAdmit": {"family": "Scenario-WardAdmit", "gender": "male", "age_days": 62 * 365 + 75, "phone": "555-0196"},
}
WARD_KEYS = ("Ward", "WardTransfer", "WardAdmit")
# Wards (Admission Location tag, reference distro) and the beds this script adds (bedmanagement): ward -> (prefix, rows, cols)
WARD_1, WARD_2 = "184ac7d9-225a-41f8-bac7-c87b1327e1b0", "5a7f3c53-6bb4-448b-a966-5e65b397b9f3"   # Ward 1, Ward 2
WARD_BEDS = {WARD_1: ("W1", 2, 3), WARD_2: ("W2", 1, 3)}
BED_TYPE = ("General", "General", "Synthetic scenario bed type (AgenticMRS seed)")   # displayName max 10 chars
CARE_INPATIENT = "c365e560-c3ec-11e3-9c1a-0800200c9a66"
TEST_ORDER_TYPE = "52a447d3-a64a-11e3-9aeb-50e549534c5e"
# Ward scenario clinical content (fictitious): Ward = pneumonia day 3 on the ward, in bed W1-01, potassium IN_PROGRESS;
# WardTransfer = admitted 2 days ago (bed W1-02), transfer request Ward 1 -> Ward 2, potassium ORDERED (lab "To do");
# WardAdmit = outpatient visit today with an ADMIT disposition to Ward 1 (request waiting).
WARD_NOTE = ("Synthetic test note. Day 3 on the ward. Cough less, eating better. No chest pain.",
             "T 37.9, P 92, RR 20, SpO2 95 % on air, BP 128/78. Crackles right base, fewer than on admission.",
             "Community-acquired pneumonia, improving.",
             "Continue antibiotics. Serum potassium today. Walk on the ward. Review discharge tomorrow.")
WARD_VITALS = [("sbp", 128), ("dbp", 78), ("pulse", 92), ("temp", 37.9), ("rr", 20), ("spo2", 95), ("weight", 68.0)]
# TASK-0048 / ADR 0012: fictitious guardians (knowledgebase/clinical/guardian-consent.json holds the same uuids)
REL_GUARDIAN = "2b8aaf80-1057-42a0-ac07-939d01f56837"   # Guardian/Ward (Initializer, TASK-0031); A = guardian
REL_PARENT = "8d91a210-c2cc-11de-8d13-0010c6dffd0f"     # core Parent/Child; A = parent
LONG_HISTORY_CHILD = ("98d72e20-7b10-445c-89db-99b42c20a11c", "Lynn917", "Halvorson124")   # TASK-0047 Synthea child
# child key ("Child" = scenario patient, "LongChild" = TASK-0047) -> guardian person (never a patient)
GUARDIANS = {
    "Child": {"family": "Scenario-Guardian", "gender": "F", "age_years": 31, "phone": "555-0197", "type": REL_GUARDIAN,
              "consent": True},
    "LongChild": {"family": "Scenario-Parent", "gender": "M", "age_years": 42, "phone": "555-0198", "type": REL_PARENT,
                  "consent": False},
}
CONSENT = {"group": "6a1d9e70-0000-4000-8000-000000000020", "decision": "6a1d9e70-0000-4000-8000-000000000010",
           "scope": "6a1d9e70-0000-4000-8000-000000000011", "given_by": "6a1d9e70-0000-4000-8000-000000000012",
           "verification": "6a1d9e70-0000-4000-8000-000000000013", "note": "6a1d9e70-0000-4000-8000-000000000014",
           "given": "6a1d9e70-0000-4000-8000-000000000001", "care": "6a1d9e70-0000-4000-8000-00000000000a",
           "in-person": "6a1d9e70-0000-4000-8000-000000000005"}
# DMHTN history: months ago -> (HbA1c %, creatinine umol/L, SBP, DBP, weight kg)
DMHTN_HISTORY = [(12, 9.1, 84, 156, 96, 82.0), (9, 8.4, 92, 148, 92, 81.0), (6, 7.9, 103, 142, 90, 80.2),
                 (3, 7.4, 118, 138, 88, 79.5)]
# Child: days after birth -> (weight kg, length cm, head circumference cm, vaccines given [(concept key, dose no.)])
CHILD_VISITS = [(0, 3.2, 49.5, 34.3, [("bcg", 1), ("opv", 1), ("hepb", 1)]),
                (42, 4.9, 56.0, 38.0, [("dtp", 1), ("opv", 2), ("rota", 1), ("pcv", 1)]),
                (70, 5.8, 58.8, 39.3, [("dtp", 2), ("opv", 3), ("rota", 2)]),
                (98, 6.5, 61.5, 40.6, []),            # 14 w doses NOT given (partial schedule)
                (183, 7.6, 66.5, 43.1, []), (274, 8.5, 70.4, 44.6, []), (365, 9.1, 73.6, 45.6, [])]

stats = {k: 0 for k in ("patients", "phones", "conditions", "allergies", "visits", "visits_closed", "encounters", "obs",
                        "drug_orders", "immunizations", "queue_entries", "queue_entries_ended", "appointments",
                        "program_enrolments", "visit_notes", "visit_diagnoses", "past_drug_orders",
                        "discontinued_orders", "records", "bed_types", "beds", "bed_assignments", "admissions",
                        "transfer_requests", "admit_requests", "test_orders", "guardians", "guardian_phones",
                        "relationships", "consents", "refreshed_criticals", "refreshed_vitals", "skipped_existing",
                        "errors")}


def now():
    return datetime.now().astimezone()


# ── Patients ─────────────────────────────────────────────────────────────────

def find_patient(key):
    spec = PATIENTS[key]
    hits = api("GET", "/Patient" + q(family=spec["family"], given="Test", _summary="data"), fhir=True).get("entry", [])
    return hits[0]["resource"] if hits else None


def ensure_patient(key, today):
    spec = PATIENTS[key]
    p = find_patient(key)
    if p:
        stats["skipped_existing"] += 1
    else:
        oid = api("POST", f"/idgen/identifiersource/{IDGEN_SOURCE}/identifier", {})["identifier"]
        p = api("POST", "/Patient", {
            "resourceType": "Patient", "identifier": [{"use": "official", "type": {"text": "OpenMRS ID"}, "value": oid}],
            "name": [{"use": "official", "family": spec["family"], "given": ["Test"]}], "gender": spec["gender"],
            "birthDate": (today - timedelta(days=spec["age_days"])).strftime("%Y-%m-%d"),
            "address": [{"use": "home", "line": ["1 Example St"], "city": "Testville", "country": "Testland"}]}, fhir=True)
        stats["patients"] += 1
    birth = datetime.strptime(p["birthDate"], "%Y-%m-%d").astimezone()
    # History is anchored to the first-seed day (= birthDate + age_days), so later runs find the same visits.
    pt = {"uuid": p["id"], "key": key, "birth": birth, "anchor": birth + timedelta(days=spec["age_days"])}
    attrs = api("GET", f"/person/{pt['uuid']}/attribute" + q(v="custom:(value,attributeType:(uuid),voided)"))["results"]
    if not any(a["attributeType"]["uuid"] == sw.PHONE_ATTR and not a.get("voided") for a in attrs):
        api("POST", f"/person/{pt['uuid']}/attribute", {"attributeType": sw.PHONE_ATTR, "value": spec["phone"]})
        stats["phones"] += 1
    return pt


# ── Visits / encounters (idempotent by visit start day + encounter type) ─────

def visits_of(pt):
    return api("GET", "/visit" + q(patient=pt["uuid"], includeInactive="true",
                                   v="custom:(uuid,startDatetime,stopDatetime,encounters:(uuid,encounterType:(uuid),voided))"))["results"]


def ensure_visit_on(pt, start, stop=None):
    """One visit per patient per calendar day; past visits are created closed (start..stop)."""
    for v in visits_of(pt):
        if parse(v["startDatetime"]).astimezone().date() == start.astimezone().date():   # server answers in UTC
            stats["skipped_existing"] += 1
            return v
    body = {"patient": pt["uuid"], "visitType": sw.VISIT_TYPE, "location": sw.LOCATION, "startDatetime": iso(past(start))}
    if stop:
        body["stopDatetime"] = iso(stop)
    v = api("POST", "/visit", body)
    v["encounters"] = []
    stats["visits"] += 1
    return v


def ensure_encounter(pt, visit, etype, at, obs, providers=None, location=None):
    """Create the encounter of this type in this visit once; returns its uuid (existing or new)."""
    have = [e for e in visit.get("encounters", []) if e["encounterType"]["uuid"] == etype and not e.get("voided")]
    if have:
        stats["skipped_existing"] += 1
        return have[0]["uuid"]
    body = {"patient": pt["uuid"], "visit": visit["uuid"], "encounterType": etype, "location": location or sw.LOCATION,
            "encounterDatetime": iso(past(at)),
            "obs": [{"person": pt["uuid"], "concept": C[k], "obsDatetime": iso(past(at)), "value": val} for k, val in obs]}
    if providers:
        body["encounterProviders"] = providers
    enc = api("POST", "/encounter", body)
    visit.setdefault("encounters", []).append({"uuid": enc["uuid"], "encounterType": {"uuid": etype}})
    stats["encounters"] += 1
    stats["obs"] += len(obs)
    return enc["uuid"]


def close_stale(pt, midnight):
    for v in api("GET", "/visit" + q(patient=pt["uuid"], includeInactive="false", v="custom:(uuid,startDatetime)"))["results"]:
        start = parse(v["startDatetime"])
        if start < midnight:
            api("POST", f"/visit/{v['uuid']}", {"stopDatetime": iso(min(start + timedelta(hours=4), midnight - timedelta(seconds=1)))})
            stats["visits_closed"] += 1
    for e in api("GET", "/queue-entry" + q(patient=pt["uuid"], isEnded="false", v="custom:(uuid,startedAt)"))["results"]:
        start = parse(e["startedAt"])
        if start < midnight:
            api("POST", f"/queue-entry/{e['uuid']}", {"endedAt": iso(min(start + timedelta(hours=4), midnight - timedelta(seconds=1)))})
            stats["queue_entries_ended"] += 1


def day_at(d, hour, minute=0):
    return d.replace(hour=hour, minute=minute, second=0, microsecond=0)


# ── Clinical history ─────────────────────────────────────────────────────────

def ensure_condition(pt, key, onset):
    have = api("GET", "/Condition" + q(patient=pt["uuid"], _summary="data"), fhir=True).get("entry", [])
    if any(c.get("code") == C[key] for e in have for c in e["resource"].get("code", {}).get("coding", [])):
        stats["skipped_existing"] += 1
        return
    api("POST", "/Condition", {
        "resourceType": "Condition", "subject": {"reference": f"Patient/{pt['uuid']}"}, "code": {"coding": [{"code": C[key]}]},
        "clinicalStatus": {"coding": [{"system": "http://terminology.hl7.org/CodeSystem/condition-clinical", "code": "active"}]},
        "verificationStatus": {"coding": [{"system": "http://terminology.hl7.org/CodeSystem/condition-ver-status", "code": "confirmed"}]},
        "onsetDateTime": onset.strftime("%Y-%m-%d")}, fhir=True)
    stats["conditions"] += 1


def ensure_allergy(pt):
    have = api("GET", f"/patient/{pt['uuid']}/allergy" + q(v="custom:(uuid,allergen:(codedAllergen:(uuid)))")).get("results", [])  # 204 when none
    if any(((a.get("allergen") or {}).get("codedAllergen") or {}).get("uuid") == C["penicillins"] for a in have):
        stats["skipped_existing"] += 1
        return
    api("POST", f"/patient/{pt['uuid']}/allergy", {
        "allergen": {"allergenType": "DRUG", "codedAllergen": {"uuid": C["penicillins"]}}, "severity": {"uuid": C["moderate"]},
        "reactions": [{"reaction": {"uuid": C["hives"]}}], "comment": f"Synthetic scenario allergy {TAG}"})
    stats["allergies"] += 1


def ensure_drug_orders(pt, visit, at, doctor, role):
    active = api("GET", "/order" + q(patient=pt["uuid"], careSetting=sw.CARE_OUTPATIENT, status="ACTIVE", v="default"))["results"]
    have = {(o.get("drug") or {}).get("uuid") for o in active}
    todo = [d for d in DRUGS if d[0] not in have]
    if not todo:
        stats["skipped_existing"] += 1
        return
    freqs = {f["display"]: f["uuid"] for f in api("GET", "/orderfrequency" + q(v="custom:(uuid,display)"))["results"]}
    enc = ensure_encounter(pt, visit, ENC_ORDER, at, [], [{"provider": doctor, "encounterRole": role}])
    for drug, name, freq, dose in todo:
        api("POST", "/order", {"type": "drugorder", "action": "NEW", "patient": pt["uuid"], "careSetting": sw.CARE_OUTPATIENT,
                               "encounter": enc, "orderer": doctor, "drug": drug, "dateActivated": iso(past(at)),
                               "dosingType": "org.openmrs.SimpleDosingInstructions", "dose": dose, "doseUnits": ciel(161553),
                               "route": ciel(160240), "frequency": freqs[freq], "quantity": 90, "quantityUnits": ciel(1513),
                               "numRefills": 2, "asNeeded": False,
                               "dosingInstructions": f"Synthetic scenario order ({name}) {TAG}"})
        stats["drug_orders"] += 1


def ensure_immunization(pt, visit, vaccine, dose, when, doctor):
    have = api("GET", "/Immunization" + q(patient=pt["uuid"], _count=100, _summary="data"), fhir=True).get("entry", [])
    day = when.strftime("%Y-%m-%d")
    for e in have:
        r = e["resource"]
        if (r.get("occurrenceDateTime") or "")[:10] == day and any(c.get("code") == C[vaccine] for c in r["vaccineCode"].get("coding", [])):
            stats["skipped_existing"] += 1
            return
    # fhir2 files the dose in the visit's Immunizations encounter and requires exactly one Clinician provider on it;
    # without one it saves the obs, answers 422, and every later Immunization GET for the patient fails. Create it first.
    ensure_encounter(pt, visit, ENC_IMM, when, [], [{"provider": doctor, "encounterRole": CLINICIAN_ROLE}])
    api("POST", "/Immunization", {
        "resourceType": "Immunization", "status": "completed",
        "vaccineCode": {"coding": [{"code": C[vaccine]}]},
        "patient": {"type": "Patient", "reference": f"Patient/{pt['uuid']}"},
        "encounter": {"type": "Encounter", "reference": f"Encounter/{visit['uuid']}"},
        "location": {"type": "Location", "reference": f"Location/{sw.LOCATION}"},
        "performer": [{"actor": {"type": "Practitioner", "reference": f"Practitioner/{doctor}"}}],
        "occurrenceDateTime": past(when).isoformat(timespec="seconds"),   # FHIR wants +hh:mm "lotNumber": f"TEST-LOT-{dose:02d}",
        "protocolApplied": [{"doseNumberPositiveInt": dose}]}, fhir=True)
    stats["immunizations"] += 1


def ensure_queue(pt, visit, queue_name, status, priority, at):
    qu = next(x for x in api("GET", "/queue" + q(v="custom:(uuid,display,allowedStatuses:(uuid,display),allowedPriorities:(uuid,display))"))["results"]
              if x["display"] == queue_name)
    existing = api("GET", "/queue-entry" + q(patient=pt["uuid"], v="custom:(uuid,endedAt,queue:(uuid),visit:(uuid))"))["results"]
    if any((e.get("visit") or {}).get("uuid") == visit["uuid"] for e in existing):
        stats["skipped_existing"] += 1
        return
    api("POST", "/queue-entry", {"queue": {"uuid": qu["uuid"]}, "patient": {"uuid": pt["uuid"]}, "visit": {"uuid": visit["uuid"]},
                                 "status": {"uuid": next(s["uuid"] for s in qu["allowedStatuses"] if s["display"] == status)},
                                 "priority": {"uuid": next(s["uuid"] for s in qu["allowedPriorities"] if s["display"] == priority)},
                                 "startedAt": iso(past(at)), "sortWeight": 0})
    stats["queue_entries"] += 1


def ensure_appointment(pt, start, doctor):
    svc = [s for s in api("GET", "/appointmentService/all/default") if s["name"] == sw.APPT_SERVICE_NAME]
    if not svc:
        print("  appointment service missing: appointment skipped")
        return
    day0 = start.replace(hour=0, minute=0, second=0, microsecond=0)
    found = [a for a in api("POST", "/appointments/search", {"startDate": iso(day0), "endDate": iso(day0 + timedelta(days=1, seconds=-1))})
             if a["patient"]["uuid"] == pt["uuid"]]
    if found:
        stats["skipped_existing"] += 1
        return
    api("POST", "/appointment", {"patientUuid": pt["uuid"], "serviceUuid": svc[0]["uuid"], "locationUuid": sw.LOCATION,
                                 "startDateTime": iso(start), "endDateTime": iso(start + timedelta(minutes=20)),
                                 "appointmentKind": "Scheduled", "status": "Scheduled",
                                 "providers": [{"uuid": doctor, "response": "ACCEPTED"}],
                                 "comments": f"Synthetic scenario: diabetes + hypertension review {TAG}"})
    stats["appointments"] += 1


def a_doctor():
    providers = {p["identifier"]: p["uuid"] for p in api("GET", "/provider" + q(v="custom:(uuid,identifier)", limit=100))["results"]}
    for p in sw.kb_json("credentialing/providers.json")["providers"]:
        if p["category"] == "Doctor" and p["credential_status"] == "verified" and p["identifier"] in providers:
            return providers[p["identifier"]]
    raise SystemExit("No knowledgebase doctor on the server: run `make seed` first")


# ── TASK-0041: program, signed notes + visit diagnoses, ended medicines, typed records ──

def ensure_program(pt, program_uuid, state_uuid, enrolled):
    """Enrol once (by program uuid) with the given workflow state from the enrolment date."""
    try:
        prog = api("GET", f"/program/{program_uuid}" + q(v="custom:(uuid,display,retired)"))
    except ApiError:
        prog = None
    if not prog or prog.get("retired"):
        print(f"  program {program_uuid} missing on the server: enrolment skipped (handoff to schema, do not create here)")
        return
    have = api("GET", "/programenrollment" + q(patient=pt["uuid"], v="custom:(uuid,voided,program:(uuid))"))["results"]
    if any(e["program"]["uuid"] == program_uuid and not e.get("voided") for e in have):
        stats["skipped_existing"] += 1
        return
    body = {"patient": pt["uuid"], "program": program_uuid, "location": sw.LOCATION, "dateEnrolled": iso(past(enrolled))}
    if state_uuid:
        body["states"] = [{"state": state_uuid, "startDate": iso(past(enrolled))}]
    api("POST", "/programenrollment", body)
    stats["program_enrolments"] += 1


def note_text(s, o, a, p):
    """Same layout the phone writes (clinical-note.resource.ts SECTION_HEADINGS, one heading per line). The seed tag
    goes before the first heading, where the phone's section parser ignores it (Plan stays clean)."""
    return f"{TAG}\nSubjective:\n{s}\n\nObjective:\n{o}\n\nAssessment:\n{a}\n\nPlan:\n{p}"


def ensure_signed_note(pt, visit, at, text, dx, doctor, location=None):
    """Visit Note encounter (phone config type + concept + Clinician role) carrying the coded visit diagnoses."""
    etype, concept, role = sw.phone_note_config()
    if any(e["encounterType"]["uuid"] == etype and not e.get("voided") for e in visit.get("encounters", [])):
        stats["skipped_existing"] += 1
        return
    enc = api("POST", "/encounter", {
        "patient": pt["uuid"], "visit": visit["uuid"], "encounterType": etype, "location": location or sw.LOCATION,
        "encounterDatetime": iso(past(at)), "encounterProviders": [{"provider": doctor, "encounterRole": role}],
        "obs": [{"person": pt["uuid"], "concept": concept, "obsDatetime": iso(past(at)), "value": text}],
        "diagnoses": [{"patient": pt["uuid"], "diagnosis": {"coded": C[k]}, "certainty": "CONFIRMED", "rank": r} for k, r in dx]})
    visit.setdefault("encounters", []).append({"uuid": enc["uuid"], "encounterType": {"uuid": etype}})
    stats["visit_notes"] += 1
    stats["visit_diagnoses"] += len(dx)


def all_orders(pt):
    return api("GET", "/order" + q(patient=pt["uuid"], careSetting=sw.CARE_OUTPATIENT, status="any", limit=100,
                                   v="custom:(uuid,action,voided,dateActivated,dateStopped,autoExpireDate,drug:(uuid,display),previousOrder:(uuid))"))["results"]


def ensure_past_drug(pt, visits, name, start_m, end, dose, freq, reason, doctor, role):
    drugs = [d for d in api("GET", "/drug" + q(q=name, v="custom:(uuid,display,concept:(uuid))"))["results"] if d["display"] == name]
    if not drugs or start_m not in visits:
        print(f"  drug '{name}' or its visit missing: skipped")
        return
    drug = drugs[0]
    v, at = visits[start_m]
    day = lambda o: parse(o["dateActivated"]).astimezone().date()   # noqa: E731
    mine = [o for o in all_orders(pt) if (o.get("drug") or {}).get("uuid") == drug["uuid"] and not o.get("voided")]
    new = next((o for o in mine if o["action"] == "NEW" and day(o) == at.date()), None)
    if new:
        stats["skipped_existing"] += 1
    else:
        freqs = {f["display"]: f["uuid"] for f in api("GET", "/orderfrequency" + q(v="custom:(uuid,display)"))["results"]}
        enc = ensure_encounter(pt, v, ENC_ORDER, at, [], [{"provider": doctor, "encounterRole": role}])
        body = {"type": "drugorder", "action": "NEW", "patient": pt["uuid"], "careSetting": sw.CARE_OUTPATIENT,
                "encounter": enc, "orderer": doctor, "drug": drug["uuid"], "dateActivated": iso(past(at)),
                "dosingType": "org.openmrs.SimpleDosingInstructions", "dose": dose, "doseUnits": ciel(161553),
                "route": ciel(160240), "frequency": freqs[freq], "asNeeded": False, "numRefills": 0,
                "quantity": 30, "quantityUnits": ciel(1513), "dosingInstructions": f"Synthetic scenario past order ({name}) {TAG}"}
        if end[0] == "days":
            body.update(duration=end[1], durationUnits=ciel(1072))
        new = api("POST", "/order", body)
        stats["past_drug_orders"] += 1
    if end[0] != "stop":
        return
    if new.get("dateStopped"):   # already discontinued (GET /order?status=any does not list DISCONTINUE orders)
        stats["skipped_existing"] += 1
        return
    sv, sat = visits[end[1]]
    enc = ensure_encounter(pt, sv, ENC_ORDER, sat, [], [{"provider": doctor, "encounterRole": role}])
    api("POST", "/order", {"type": "drugorder", "action": "DISCONTINUE", "previousOrder": new["uuid"], "patient": pt["uuid"],
                           "careSetting": sw.CARE_OUTPATIENT, "encounter": enc, "orderer": doctor, "drug": drug["uuid"],
                           "concept": drug["concept"]["uuid"], "dateActivated": iso(past(sat)), "orderReasonNonCoded": reason})
    stats["discontinued_orders"] += 1


def synthetic_png():
    """64x64 grey-blue test pattern with a cross (no text, no likeness): obviously not a clinical photo."""
    rows = b"".join(b"\x00" + bytes(c for x in range(64) for c in ((40, 40, 40) if x in (31, 32) or y in (31, 32) else (150, 170, 200 - 2 * y)))
                    for y in range(64))
    chunk = lambda t, d: struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xffffffff)   # noqa: E731
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 64, 64, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b"")


def synthetic_pdf(title):
    """One-page PDF saying it is a synthetic test document."""
    lines = ["SYNTHETIC TEST DOCUMENT - NOT A REAL PATIENT", "Patient: Test Scenario-DMHTN (fictitious)", title, "AgenticMRS seed data"]
    text = "BT /F1 14 Tf 50 780 Td 18 TL " + " ".join(f"({ln.replace('(', '').replace(')', '')}) '" for ln in lines) + " ET"
    objs = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
            f"<< /Length {len(text)} >>\nstream\n{text}\nendstream", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"]
    out, offs = b"%PDF-1.4\n", []
    for i, o in enumerate(objs, 1):
        offs.append(len(out))
        out += f"{i} 0 obj\n{o}\nendobj\n".encode()
    xref = len(out)
    out += f"xref\n0 {len(objs) + 1}\n0000000000 65535 f \n".encode() + b"".join(f"{o:010d} 00000 n \n".encode() for o in offs)
    return out + f"trailer\n<< /Size {len(objs) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()


def ensure_record(pt, caption, filename, data, mime):
    have = api("GET", "/attachment" + q(patient=pt["uuid"], includeEncounterless="true", v="custom:(uuid,comment)")).get("results", [])
    if any(a.get("comment") == caption for a in have):
        stats["skipped_existing"] += 1
        return
    b = uuidlib.uuid4().hex
    parts = [(f'--{b}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n').encode() for k, v in (("fileCaption", caption), ("patient", pt["uuid"]))]
    parts.append(f'--{b}\r\nContent-Disposition: form-data; name="file"; filename="{filename}"\r\nContent-Type: {mime}\r\n\r\n'.encode() + data + b"\r\n")
    req = urllib.request.Request(sw.ROOT + "/ws/rest/v1/attachment", method="POST", data=b"".join(parts) + f"--{b}--\r\n".encode(),
                                 headers={"Authorization": "Basic " + sw.AUTH, "Content-Type": f"multipart/form-data; boundary={b}", "Accept": "application/json"})
    try:
        urllib.request.urlopen(req, timeout=120).read()
    except urllib.error.HTTPError as e:
        raise ApiError(f"POST /attachment -> HTTP {e.code}") from None
    stats["records"] += 1


# ── TASK-0042: wards, beds, inpatients, ADT requests, lab test orders ────────
# Same REST calls as the phone ward screen (resources/ward.resource.ts) and desktop ward app: emrapi configuration for
# encounter types / disposition concepts, an encounter per ADT step, bedmanagement for beds. Nothing is hard-coded
# that the server can answer; the two wards and bed numbers are this script's choice (synthetic test layout).

def concept_by_code(code):
    """'CIEL:168619' -> concept uuid on this server (disposition answers are not all CIEL-uuid shaped)."""
    src, num = code.split(":", 1)
    hits = api("GET", "/concept" + q(source=src, code=num, v="custom:(uuid)"))["results"]
    if not hits:
        raise ApiError(f"concept {code} missing")
    return hits[0]["uuid"]


def adt_config():
    c = api("GET", "/emrapi/configuration" + q(v="custom:(admissionEncounterType:(uuid),transferWithinHospitalEncounterType:(uuid),"
                                                  "exitFromInpatientEncounterType:(uuid),transferRequestEncounterType:(uuid),"
                                                  "clinicianEncounterRole:(uuid),dispositions,dispositionDescriptor:(dispositionSetConcept:(uuid),"
                                                  "dispositionConcept:(uuid),internalTransferLocationConcept:(uuid),admissionLocationConcept:(uuid)))"))
    d = c["dispositionDescriptor"]
    disp = {x["type"]: concept_by_code(x["conceptCode"]) for x in c.get("dispositions", []) if x.get("type") in ("ADMIT", "TRANSFER")}
    return {"admission": c["admissionEncounterType"]["uuid"], "transfer": c["transferWithinHospitalEncounterType"]["uuid"],
            "discharge": c["exitFromInpatientEncounterType"]["uuid"], "transfer_request": c["transferRequestEncounterType"]["uuid"],
            "role": c["clinicianEncounterRole"]["uuid"], "disp_set": d["dispositionSetConcept"]["uuid"],
            "disp": d["dispositionConcept"]["uuid"], "xfer_loc": d["internalTransferLocationConcept"]["uuid"],
            "adm_loc": d["admissionLocationConcept"]["uuid"], "admit_answer": disp["ADMIT"], "transfer_answer": disp["TRANSFER"]}


def ensure_bed_type():
    if any(t.get("name") == BED_TYPE[0] for t in api("GET", "/bedtype").get("results", [])):
        stats["skipped_existing"] += 1
        return
    api("POST", "/bedtype", {"name": BED_TYPE[0], "displayName": BED_TYPE[1], "description": BED_TYPE[2]})
    stats["bed_types"] += 1


def bed_layout(ward):
    return api("GET", f"/admissionLocation/{ward}" + q(v="custom:(bedLayouts:(bedNumber,bedId,bedUuid,status,patients:(uuid)))")).get("bedLayouts") or []


def ensure_beds(ward):
    prefix, rows, cols = WARD_BEDS[ward]
    have = {b["bedNumber"] for b in bed_layout(ward) if b.get("bedNumber")}
    n = 0
    for r in range(1, rows + 1):
        for c in range(1, cols + 1):
            n += 1
            number = f"{prefix}-{n:02d}"
            if number in have:
                stats["skipped_existing"] += 1
                continue
            api("POST", "/bed", {"bedNumber": number, "bedType": BED_TYPE[0], "row": r, "column": c, "status": "AVAILABLE",
                                 "locationUuid": ward})
            stats["beds"] += 1


def ensure_in_bed(pt, ward, number, encounter):
    beds = bed_layout(ward)
    if any(p.get("uuid") == pt["uuid"] for b in beds for p in b.get("patients") or []):
        stats["skipped_existing"] += 1
        return
    free = [b for b in beds if not b.get("patients")]
    bed = next((b for b in free if b["bedNumber"] == number), free[0] if free else None)
    if not bed:
        print(f"  no free bed on ward {ward}: {pt['key']} not put in a bed")
        return
    api("POST", f"/beds/{bed['bedId']}", {"patientUuid": pt["uuid"], "encounterUuid": encounter})
    stats["bed_assignments"] += 1


def open_visit(pt):
    vs = api("GET", "/visit" + q(patient=pt["uuid"], includeInactive="false",
                                 v="custom:(uuid,startDatetime,encounters:(uuid,encounterType:(uuid),voided))"))["results"]
    return vs[0] if vs else None


def ensure_open_visit(pt, start):
    """The scenario's open visit (kept open across days); a new one starts after any earlier visit (no overlap)."""
    v = open_visit(pt)
    if v:
        stats["skipped_existing"] += 1
        return v
    stops = [parse(x["stopDatetime"]) for x in visits_of(pt) if x.get("stopDatetime")]
    if stops and max(stops) >= start:
        start = max(stops) + timedelta(minutes=1)
    v = api("POST", "/visit", {"patient": pt["uuid"], "visitType": sw.VISIT_TYPE, "location": sw.LOCATION, "startDatetime": iso(past(start))})
    v["encounters"] = []
    stats["visits"] += 1
    return v


def has_type(visit, etype):
    return next((e["uuid"] for e in visit.get("encounters", []) if e["encounterType"]["uuid"] == etype and not e.get("voided")), None)


def ensure_admission(pt, visit, at, ward, adt, doctor):
    """Admission encounter on the ward (what desktop/phone "Admit" writes). Returns its uuid, or None once discharged."""
    if has_type(visit, adt["discharge"]):
        print(f"  {pt['key']}: discharged in this visit (UI walk): not re-admitted; end the visit, then re-run to start a new stay")
        return None
    enc = has_type(visit, adt["admission"])
    if enc:
        stats["skipped_existing"] += 1
        return enc
    enc = api("POST", "/encounter", {"patient": pt["uuid"], "visit": visit["uuid"], "encounterType": adt["admission"], "location": ward,
                                     "encounterDatetime": iso(past(at)), "encounterProviders": [{"provider": doctor, "encounterRole": adt["role"]}]})["uuid"]
    visit.setdefault("encounters", []).append({"uuid": enc, "encounterType": {"uuid": adt["admission"]}})
    stats["admissions"] += 1
    return enc


def ensure_transfer_request(pt, visit, at, from_ward, to_ward, adt, doctor):
    """Transfer Request encounter with the disposition obs group (same body as the phone's buildTransferRequestBody)."""
    if has_type(visit, adt["transfer_request"]) or has_type(visit, adt["transfer"]) or has_type(visit, adt["discharge"]):
        stats["skipped_existing"] += 1
        return
    when = iso(past(at))
    api("POST", "/encounter", {"patient": pt["uuid"], "visit": visit["uuid"], "encounterType": adt["transfer_request"], "location": from_ward,
                               "encounterDatetime": when, "encounterProviders": [{"provider": doctor, "encounterRole": adt["role"]}],
                               "obs": [{"person": pt["uuid"], "concept": adt["disp_set"], "obsDatetime": when, "groupMembers": [
                                   {"person": pt["uuid"], "concept": adt["xfer_loc"], "obsDatetime": when, "value": to_ward},
                                   {"person": pt["uuid"], "concept": adt["disp"], "obsDatetime": when, "value": adt["transfer_answer"]}]}]})
    stats["transfer_requests"] += 1


def ensure_admit_request(pt, visit, at, ward, adt, doctor):
    """Visit Note with an ADMIT disposition to the ward (what a desktop clinician's disposition writes): one per open visit."""
    etype, concept, role = sw.phone_note_config()
    if has_type(visit, etype) or has_type(visit, adt["admission"]):
        stats["skipped_existing"] += 1
        return
    when = iso(past(at))
    text = note_text("Synthetic test note. Fever and cough for 5 days, breathless on walking.", "T 38.6, P 108, RR 26, SpO2 91 % on air.",
                     "Community-acquired pneumonia with low oxygen.", "Admit to Ward 1. Oxygen, antibiotics, chest X-ray.")
    enc = api("POST", "/encounter", {
        "patient": pt["uuid"], "visit": visit["uuid"], "encounterType": etype, "location": sw.LOCATION, "encounterDatetime": when,
        "encounterProviders": [{"provider": doctor, "encounterRole": role}],
        "obs": [{"person": pt["uuid"], "concept": concept, "obsDatetime": when, "value": text},
                {"person": pt["uuid"], "concept": adt["disp_set"], "obsDatetime": when, "groupMembers": [
                    {"person": pt["uuid"], "concept": adt["disp"], "obsDatetime": when, "value": adt["admit_answer"]},
                    {"person": pt["uuid"], "concept": adt["adm_loc"], "obsDatetime": when, "value": ward}]}],
        "diagnoses": [{"patient": pt["uuid"], "diagnosis": {"coded": C["pneumonia"]}, "certainty": "PROVISIONAL", "rank": 1}]})
    visit.setdefault("encounters", []).append({"uuid": enc["uuid"], "encounterType": {"uuid": etype}})
    stats["admit_requests"] += 1


def ensure_test_order(pt, visit, at, doctor, role, fulfiller_status, ward):
    """One open serum potassium test order (inpatient) activated in the last 6 days (phone worklist window = 7 days).
    A completed / declined one (lab walk done) is replaced on the next run; an open one is never touched."""
    since = (now() - timedelta(days=6)).strftime("%Y-%m-%d")
    orders = api("GET", "/order" + q(patient=pt["uuid"], careSetting=CARE_INPATIENT, orderTypes=TEST_ORDER_TYPE, activatedOnOrAfterDate=since,
                                     v="custom:(uuid,voided,action,dateStopped,fulfillerStatus,concept:(uuid))"))["results"]
    if any(o["concept"]["uuid"] == C["potassium"] and not o.get("voided") and not o.get("dateStopped") and o["action"] != "DISCONTINUE"
           and o.get("fulfillerStatus") not in ("COMPLETED", "DECLINED", "EXCEPTION") for o in orders):
        stats["skipped_existing"] += 1
        return
    enc = api("POST", "/encounter", {"patient": pt["uuid"], "visit": visit["uuid"], "encounterType": ENC_ORDER, "location": ward,
                                     "encounterDatetime": iso(past(at)), "encounterProviders": [{"provider": doctor, "encounterRole": role}]})
    o = api("POST", "/order", {"type": "testorder", "action": "NEW", "patient": pt["uuid"], "careSetting": CARE_INPATIENT,
                               "encounter": enc["uuid"], "orderer": doctor, "concept": C["potassium"], "urgency": "ROUTINE",
                               "dateActivated": iso(past(at)), "instructions": f"Synthetic scenario test order {TAG}"})
    stats["test_orders"] += 1
    if fulfiller_status:
        api("POST", f"/order/{o['uuid']}/fulfillerdetails/", {"fulfillerStatus": fulfiller_status,
                                                               "fulfillerComment": "Sample received (synthetic)"})


def seed_ward(pts, t, midnight, doctor, role):
    adt = sw.step("emrapi configuration", adt_config)
    if not adt:
        return
    sw.step("bed type", ensure_bed_type)
    for ward in WARD_BEDS:
        sw.step("beds", ensure_beds, ward)

    # Ward: admitted 3 days ago to Ward 1, bed W1-01, vitals + ward-round note today, potassium IN_PROGRESS.
    p = pts["Ward"]
    v = sw.step("visit", ensure_open_visit, p, day_at(midnight - timedelta(days=3), 12))
    if v:
        adm = sw.step("admission", ensure_admission, p, v, parse(v["startDatetime"]) + timedelta(minutes=90), WARD_1, adt, doctor)
        if adm:
            sw.step("bed", ensure_in_bed, p, WARD_1, "W1-01", adm)
            sw.step("vitals", ensure_encounter, p, v, ENC_VITALS, day_at(midnight, 7), WARD_VITALS, None, WARD_1)
            sw.step("note", ensure_signed_note, p, v, day_at(midnight, 8, 30), note_text(*WARD_NOTE), [("pneumonia", 1)], doctor, WARD_1)
        sw.step("test order", ensure_test_order, p, v, t - timedelta(minutes=30), doctor, role, "IN_PROGRESS", WARD_1)

    # WardTransfer: admitted 2 days ago to Ward 1, bed W1-02, transfer request to Ward 2, potassium ORDERED (lab "To do").
    p = pts["WardTransfer"]
    v = sw.step("visit", ensure_open_visit, p, day_at(midnight - timedelta(days=2), 16))
    if v:
        adm = sw.step("admission", ensure_admission, p, v, parse(v["startDatetime"]) + timedelta(minutes=60), WARD_1, adt, doctor)
        if adm:
            sw.step("bed", ensure_in_bed, p, WARD_1, "W1-02", adm)
            sw.step("transfer request", ensure_transfer_request, p, v, max(t - timedelta(hours=1), parse(v["startDatetime"]) + timedelta(hours=2)),
                    WARD_1, WARD_2, adt, doctor)
        sw.step("test order", ensure_test_order, p, v, t - timedelta(minutes=20), doctor, role, None, WARD_1)

    # WardAdmit: outpatient visit, clinician's note with an ADMIT disposition to Ward 1 (waiting on the ward's Requests tab).
    p = pts["WardAdmit"]
    v = sw.step("visit", ensure_open_visit, p, t - timedelta(minutes=90))
    if v:
        sw.step("admit request", ensure_admit_request, p, v, parse(v["startDatetime"]) + timedelta(minutes=30), WARD_1, adt, doctor)


# ── TASK-0048: guardian (ADR 0012) ───────────────────────────────────────────

def long_history_child():
    """The TASK-0047 Synthea child, by uuid, else by name; None when seed-long-history has not run."""
    u, given, family = LONG_HISTORY_CHILD
    try:
        p = api("GET", f"/patient/{u}" + q(v="custom:(uuid,voided)"))
        if not p.get("voided"):
            return {"uuid": u}
    except ApiError:
        pass
    hits = api("GET", "/Patient" + q(family=family, given=given, _summary="data"), fhir=True).get("entry", [])
    return {"uuid": hits[0]["resource"]["id"]} if hits else None


def ensure_guardian(child, spec, today):
    """Fictitious guardian person (A) linked to the child (B) once; the phone sits on the guardian, never the child."""
    name = f"Test {spec['family']}"
    rels = api("GET", "/relationship" + q(person=child["uuid"], v="custom:(uuid,voided,relationshipType:(uuid),"
                                                                   "personA:(uuid,display),personB:(uuid))"))["results"]
    rel = next((r for r in rels if not r.get("voided") and r["relationshipType"]["uuid"] == spec["type"]
                and r["personB"]["uuid"] == child["uuid"] and r["personA"]["display"] == name), None)
    if rel:
        gid = rel["personA"]["uuid"]
        stats["skipped_existing"] += 1
    else:
        found = [p for p in api("GET", "/person" + q(q=spec["family"], v="custom:(uuid,display,voided)"))["results"]
                 if p["display"] == name and not p.get("voided")]
        if found:
            gid = found[0]["uuid"]
        else:
            gid = api("POST", "/person", {
                "names": [{"givenName": "Test", "familyName": spec["family"], "preferred": True}],
                "gender": spec["gender"],
                "birthdate": (today - timedelta(days=365 * spec["age_years"])).strftime("%Y-%m-%d"),
                "attributes": [{"attributeType": sw.PHONE_ATTR, "value": spec["phone"]}]})["uuid"]
            stats["guardians"] += 1
            stats["guardian_phones"] += 1
        born = api("GET", f"/person/{child['uuid']}" + q(v="custom:(birthdate)"))["birthdate"][:10]
        rel = api("POST", "/relationship", {"personA": gid, "relationshipType": spec["type"], "personB": child["uuid"],
                                            "startDate": born})
        stats["relationships"] += 1
    attrs = api("GET", f"/person/{gid}/attribute" + q(v="custom:(value,attributeType:(uuid),voided)"))["results"]
    if not any(a["attributeType"]["uuid"] == sw.PHONE_ATTR and not a.get("voided") for a in attrs):
        api("POST", f"/person/{gid}/attribute", {"attributeType": sw.PHONE_ATTR, "value": spec["phone"]})
        stats["guardian_phones"] += 1
    return {"guardian": gid, "relationship": rel["uuid"]}


def ensure_consent(child, guardian_uuid, at):
    """One 'care: given' consent group on the child (person-level, no encounter) unless the child already has one."""
    have = api("GET", "/obs" + q(patient=child["uuid"], concept=CONSENT["group"], v="custom:(uuid)"))["results"]
    if have:
        stats["skipped_existing"] += 1
        return have[0]["uuid"]
    when = iso(past(at))
    member = lambda k, val: {"person": child["uuid"], "concept": CONSENT[k], "obsDatetime": when, "value": val}
    g = api("POST", "/obs", {"person": child["uuid"], "concept": CONSENT["group"], "obsDatetime": when, "groupMembers": [
        member("decision", CONSENT["given"]), member("scope", CONSENT["care"]), member("given_by", guardian_uuid),
        member("verification", CONSENT["in-person"]), member("note", "Synthetic test consent (AgenticMRS seed)")]})
    stats["consents"] += 1
    return g["uuid"]


def seed_guardians(pts, t, midnight):
    out = {}
    for key, spec in GUARDIANS.items():
        child = pts["Child"] if key == "Child" else sw.step("long-history child", long_history_child)
        if not child:
            print(f"  guardian {key}: child not found (run make seed-long-history), skipped", file=sys.stderr)
            continue
        g = sw.step(f"guardian {key}", ensure_guardian, child, spec, midnight)
        if g and spec["consent"]:
            g["consent"] = sw.step("consent", ensure_consent, child, g["guardian"], t - timedelta(minutes=5))
        if g:
            out[key] = dict(child=child["uuid"], **g)
    return out


# ── TASK-0048 --refresh: add-only top-up of time-windowed scenario data ──────

def today_open_visit(pt, midnight):
    return next((v for v in visits_of(pt) if not v.get("stopDatetime") and parse(v["startDatetime"]) >= midnight), None)


def refresh(pts, t, midnight):
    # CritK: a NEW unacknowledged critical potassium when none is left in the 72 h window (acknowledged ones stay).
    p = pts["CritK"]
    open_k = [r for r in api("GET", "/agenticmrs/criticalresult" + q(patient=p["uuid"], unacknowledged="true", windowHours=72,
                                                                       v="custom:(obs:(concept:(uuid)))"))["results"]
              if (r.get("obs") or {}).get("concept", {}).get("uuid") == C["potassium"]]
    v = today_open_visit(p, midnight)
    if not open_k and v:
        at = iso(past(t - timedelta(minutes=2)))
        api("POST", "/encounter", {"patient": p["uuid"], "visit": v["uuid"], "encounterType": ENC_LABS, "location": sw.LOCATION,
                                   "encounterDatetime": at, "obs": [{"person": p["uuid"], "concept": C["potassium"],
                                                                     "obsDatetime": at, "value": 7.2}]})
        stats["refreshed_criticals"] += 1
    # Triage: NEW vitals when the newest are over 1 h old (the queue entry stays as it is).
    p = pts["Triage"]
    newest = api("GET", "/Observation" + q(patient=p["uuid"], code=C["sbp"], _sort="-date", _count=1, _summary="data"),
                 fhir=True).get("entry", [])
    newest_at = datetime.fromisoformat(newest[0]["resource"]["effectiveDateTime"].replace("Z", "+00:00")) if newest else None
    v = today_open_visit(p, midnight)
    if v and (newest_at is None or t - newest_at > timedelta(hours=1)):
        at = iso(past(t - timedelta(minutes=2)))
        vit = [("sbp", 168), ("dbp", 104), ("pulse", 118), ("temp", 38.7), ("rr", 24), ("spo2", 92)]
        api("POST", "/encounter", {"patient": p["uuid"], "visit": v["uuid"], "encounterType": ENC_VITALS, "location": sw.LOCATION,
                                   "encounterDatetime": at,
                                   "obs": [{"person": p["uuid"], "concept": C[k], "obsDatetime": at, "value": val} for k, val in vit]})
        stats["refreshed_vitals"] += 1


# ── Scenarios ────────────────────────────────────────────────────────────────

def seed(refresh_mode=False):
    t = now()
    midnight = t.replace(hour=0, minute=0, second=0, microsecond=0)
    t = max(t, midnight + timedelta(hours=1))   # keep "today" items on today for runs just after midnight (past() clamps)
    doctor, role = a_doctor(), sw.phone_note_config()[2]
    print(f"Seeding TASK-0039 scenario patients ({midnight:%Y-%m-%d}) at {sw.ROOT} ...")
    pts = {k: sw.step(f"patient {k}", ensure_patient, k, midnight) for k in PATIENTS}
    if not all(pts.values()):
        raise SystemExit("could not create/find the scenario patients")
    for k, p in pts.items():
        if k not in WARD_KEYS:   # inpatient stays and waiting requests keep their open visit across days
            sw.step("close stale", close_stale, p, midnight)

    # DM + HTN: conditions, 4 quarterly reviews (HbA1c, creatinine, BP, weight), medicines, appointment today.
    p = pts["DMHTN"]
    sw.step("condition", ensure_condition, p, "dm2", midnight - timedelta(days=365 * 6))
    sw.step("condition", ensure_condition, p, "htn", midnight - timedelta(days=365 * 8))
    last, reviews = None, {}
    for months, a1c, cr, sbp, dbp, wt in DMHTN_HISTORY:
        d = day_at(p["anchor"] - timedelta(days=30 * months), 10)
        v = sw.step("visit", ensure_visit_on, p, d, d + timedelta(minutes=45))
        if not v:
            continue
        sw.step("vitals", ensure_encounter, p, v, ENC_VITALS, d + timedelta(minutes=5), [("sbp", sbp), ("dbp", dbp), ("pulse", 78), ("weight", wt)])
        sw.step("labs", ensure_encounter, p, v, ENC_LABS, d + timedelta(minutes=20), [("hba1c", a1c), ("creat", cr)])
        sw.step("note", ensure_signed_note, p, v, d + timedelta(minutes=35), note_text(*DMHTN_NOTES[months]), [("dm2", 1), ("htn", 2)], doctor)
        last = (v, d + timedelta(minutes=30))
        reviews[months] = last
    if last:
        sw.step("orders", ensure_drug_orders, p, last[0], last[1], doctor, role)
    for drug in PAST_DRUGS:
        sw.step("past order", ensure_past_drug, p, reviews, *drug, doctor, role)
    if 12 in reviews:
        sw.step("program", ensure_program, p, DMHTN_PROGRAM, DMHTN_PROGRAM_STATE, reviews[12][1])
    for word, days, text, kind in DMHTN_RECORDS:
        caption = f"[{word} {(p['anchor'] - timedelta(days=days)):%Y-%m-%d}] {text}"
        data, fname, mime = (synthetic_pdf(text), "synthetic-test-document.pdf", "application/pdf") if kind == "pdf" else \
                            (synthetic_png(), "synthetic-test-image.png", "image/png")
        sw.step("record", ensure_record, p, caption, fname, data, mime)
    sw.step("appointment", ensure_appointment, p, max(day_at(midnight, 11), t + timedelta(minutes=30)), doctor)

    # Child: growth at every visit, UIP doses at birth / 6 w / 10 w only.
    p = pts["Child"]
    for days, wt, ln, hc, vaccines in CHILD_VISITS:
        d = day_at(p["birth"] + timedelta(days=days), 10)
        if d >= midnight:
            continue
        v = sw.step("visit", ensure_visit_on, p, d, d + timedelta(minutes=45))
        if not v:
            continue
        sw.step("growth", ensure_encounter, p, v, ENC_VITALS, d + timedelta(minutes=5), [("weight", wt), ("height", ln), ("headc", hc)])
        for vaccine, dose in vaccines:
            sw.step("immunization", ensure_immunization, p, v, vaccine, dose, d + timedelta(minutes=15), doctor)

    # Critical potassium + penicillin allergy: normal K last month, critical K today (unacknowledged).
    p = pts["CritK"]
    sw.step("allergy", ensure_allergy, p)
    d = day_at(p["anchor"] - timedelta(days=30), 9)
    v = sw.step("visit", ensure_visit_on, p, d, d + timedelta(minutes=40))
    if v:
        sw.step("labs", ensure_encounter, p, v, ENC_LABS, d + timedelta(minutes=10), [("potassium", 4.3), ("creat", 101)])
    v = sw.step("visit", ensure_visit_on, p, t - timedelta(minutes=50))
    if v:
        sw.step("labs", ensure_encounter, p, v, ENC_LABS, t - timedelta(minutes=40), [("potassium", 7.2), ("creat", 126)])

    # Triage: arrived 15 min ago, abnormal vitals taken at the desk, waiting in Outpatient Triage.
    p = pts["Triage"]
    v = sw.step("visit", ensure_visit_on, p, t - timedelta(minutes=15))
    if v:
        sw.step("vitals", ensure_encounter, p, v, ENC_VITALS, t - timedelta(minutes=12),
                [("sbp", 168), ("dbp", 104), ("pulse", 118), ("temp", 38.7), ("rr", 24), ("spo2", 92), ("weight", 61.0), ("height", 158.0)])
        sw.step("queue", ensure_queue, p, v, "Outpatient Triage", "Waiting", "Not Urgent", t - timedelta(minutes=15))

    # TASK-0042: beds, inpatient, transfer request, ADMIT request, lab test orders.
    seed_ward(pts, t, midnight, doctor, role)
    # TASK-0048: fictitious guardians + one consent record.
    guardians = seed_guardians(pts, t, midnight)
    if refresh_mode:
        sw.step("refresh", refresh, pts, now(), midnight)
    stats["errors"] += sw.stats["errors"]
    print(json.dumps({"guardians": guardians}))
    print(json.dumps(stats))


def verify_wards():
    """TASK-0042 facts the phone ward / lab screens read (same endpoints)."""
    try:
        wards = {w["ward"]["display"]: f"{w['occupiedBeds']}/{w['totalBeds']} beds occupied" for w in
                 api("GET", "/admissionLocation" + q(v="custom:(ward:(display),totalBeds,occupiedBeds)"))["results"]}
        beds = {w: [(b["bedNumber"], b["status"], [p.get("display") for p in b.get("patients") or []]) for b in
                    api("GET", f"/admissionLocation/{w}" + q(v="custom:(bedLayouts:(bedNumber,status,patients:(display)))")).get("bedLayouts") or []
                    if b.get("patients")] for w in WARD_BEDS}
        inpatients = [(a["patient"]["display"], (a.get("currentInpatientLocation") or {}).get("display"),
                       (a.get("firstAdmissionOrTransferEncounter") or {}).get("encounterDatetime", "")[:16],
                       (a.get("currentInpatientRequest") or {}).get("dispositionType")) for a in
                      api("GET", "/emrapi/inpatient/admission" + q(v="custom:(patient:(display),currentInpatientLocation:(display),"
                                                                    "firstAdmissionOrTransferEncounter:(encounterDatetime),currentInpatientRequest:(dispositionType))"))["results"]
                      if "Scenario-" in a["patient"]["display"]]
        requests = [(r["dispositionType"], r["patient"]["display"], (r.get("dispositionLocation") or {}).get("display")) for r in
                    api("GET", "/emrapi/inpatient/request" + q(dispositionType="ADMIT,TRANSFER", v="custom:(dispositionType,patient:(display),dispositionLocation:(display))"))["results"]
                    if "Scenario-" in r["patient"]["display"]]
        since = (now() - timedelta(days=7)).strftime("%Y-%m-%d")
        tests = [(o["patient"]["display"], o["concept"]["display"], o.get("fulfillerStatus") or "ORDERED") for o in
                 api("GET", "/order" + q(orderTypes=TEST_ORDER_TYPE, activatedOnOrAfterDate=since, excludeCanceledAndExpired="true",
                                         excludeDiscontinueOrders="true", limit=100, v="custom:(fulfillerStatus,patient:(display),concept:(display))"))["results"]
                 if "Scenario-" in o["patient"]["display"]]
        return {"wards": wards, "occupied_beds": beds, "inpatients": inpatients, "requests": requests, "lab_worklist": tests}
    except ApiError as e:
        return f"ERROR {e}"


def verify():
    """Counts over REST/FHIR, per scenario patient."""
    midnight = now().replace(hour=0, minute=0, second=0, microsecond=0)
    out = {}
    for key in PATIENTS:
        p = find_patient(key)
        if not p:
            out[key] = "MISSING"
            continue
        u = p["id"]
        obs = api("GET", "/Observation" + q(patient=u, _count=200, _summary="data"), fhir=True).get("entry", [])
        by = {}
        for e in obs:
            code = e["resource"]["code"]["coding"][0]["code"]
            by[code] = by.get(code, 0) + 1
        hh = sum(1 for e in obs for i in e["resource"].get("interpretation", []) for c in i.get("coding", []) if c.get("code") in ("HH", "LL"))
        meds = [e["resource"].get("medicationReference", {}).get("display") for e in
                api("GET", "/MedicationRequest" + q(patient=u, _count=50, _summary="data"), fhir=True).get("entry", [])
                if e["resource"].get("status") == "active"]
        r = {"name": f"Test {PATIENTS[key]['family']}", "uuid": u, "birthDate": p["birthDate"],
             # fhir2 also answers encounter diagnoses as Condition (category encounter-diagnosis): count problem-list rows only
             "conditions": sum(1 for e in api("GET", "/Condition" + q(patient=u, _summary="data"), fhir=True).get("entry", [])
                               if any(c.get("code") == "problem-list-item" for k in e["resource"].get("category", []) for c in k.get("coding", []))),
             "allergies": len(api("GET", f"/patient/{u}/allergy").get("results", [])),
             "visits": len(visits_of({"uuid": u})),
             "hba1c_159644": by.get(C["hba1c"], 0), "creatinine_790": by.get(C["creat"], 0),
             "potassium_1133": by.get(C["potassium"], 0), "critical_HH_LL": hh,
             "bp_systolic": by.get(C["sbp"], 0), "weight": by.get(C["weight"], 0), "length": by.get(C["height"], 0), "head_circ": by.get(C["headc"], 0),
             "active_meds": meds,
             "immunizations": len(api("GET", "/Immunization" + q(patient=u, _count=100, _summary="data"), fhir=True).get("entry", [])),
             "open_queue": [(e["queue"]["display"], e["status"]["display"], e["priority"]["display"]) for e in
                            api("GET", "/queue-entry" + q(patient=u, isEnded="false", v="custom:(queue:(display),status:(display),priority:(display))"))["results"]],
             "programs": [e["program"]["display"] + (" (completed)" if e.get("dateCompleted") else "") for e in
                          api("GET", "/programenrollment" + q(patient=u, v="custom:(voided,dateCompleted,program:(display))"))["results"] if not e.get("voided")],
             "visit_diagnoses": sum(len([d for d in e.get("diagnoses") or [] if not d.get("voided")]) for v in
                                    api("GET", "/visit" + q(patient=u, includeInactive="true", v="custom:(encounters:(voided,diagnoses:(voided)))"))["results"]
                                    for e in v["encounters"] if not e.get("voided")),
             "notes_with_plan": sum(1 for e in obs if "\nPlan:\n" in str(e["resource"].get("valueString", ""))),
             "ended_meds": [f"{o['drug']['display']} ended {(o.get('dateStopped') or o.get('autoExpireDate'))[:10]}" for o in all_orders({"uuid": u})
                            if o["action"] != "DISCONTINUE" and not o.get("voided") and o.get("drug") and
                            ((o.get("dateStopped") or o.get("autoExpireDate") or "9999") < now().strftime("%Y-%m-%d"))],
             "records": [a.get("comment") for a in api("GET", "/attachment" + q(patient=u, includeEncounterless="true", v="custom:(comment)")).get("results", [])],
             "appointments_today": sum(1 for a in api("POST", "/appointments/search", {"startDate": iso(midnight), "endDate": iso(midnight + timedelta(days=1, seconds=-1))})
                                       if a["patient"]["uuid"] == u)}
        out[key] = {k: v for k, v in r.items() if v not in (0, [], None)}
    out["wards"] = verify_wards()
    print(json.dumps(out, indent=1))
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--verify-only", action="store_true")
    ap.add_argument("--refresh", action="store_true", help="TASK-0048: add-only fresh critical K (CritK) + vitals (Triage)")
    a = ap.parse_args()
    if not a.verify_only:
        seed(a.refresh)
    verify()
    if stats["errors"]:
        sys.exit(1)


if __name__ == "__main__":
    main()
