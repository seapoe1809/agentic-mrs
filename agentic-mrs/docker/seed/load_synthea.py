#!/usr/bin/env python3
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""Load Synthea FHIR R4 bundles (synthetic patients only) into the running stack.

  python3 -I docker/seed/load_synthea.py <synthea output/fhir dir> [--limit N] [--workers N]

- Patient, Condition, AllergyIntolerance -> fhir2 (/ws/fhir2/R4).
- Vitals + a few labs from the most recent Synthea encounters -> REST visit + Vitals / Lab Results
  encounters with obs (fhir2 has no transaction-bundle import and REST ignores nested visit encounters).
- LOINC -> CIEL mapping is a static table below (the reference distro has almost no LOINC mappings);
  only units that match the CIEL concept are loaded, nothing is converted.
- Idempotent: a patient is "already loaded" if fhir2 finds the same family + given name + birth date (Synthea
  names carry numeric suffixes, so they are unique); existing patients are skipped, missing visits are filled in.
Env: AGENTICMRS_URL (default http://localhost/openmrs), AGENTICMRS_USER / AGENTICMRS_PASSWORD (dev defaults).
"""
import argparse, base64, glob, json, os, sys, threading, urllib.error, urllib.parse, urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime

# SEC[P2|PHI-IN-TRANSIT|SEC-0050]: default http:// URL sends Basic-auth admin credentials in cleartext — require https for non-localhost
ROOT = os.environ.get("AGENTICMRS_URL", "http://localhost/openmrs").rstrip("/")
# SEC[P2|SECRETS|SEC-0051]: dev default admin credentials; production must use a service account from a secret store
AUTH = base64.b64encode(f"{os.environ.get('AGENTICMRS_USER', 'admin')}:{os.environ.get('AGENTICMRS_PASSWORD', 'Admin123')}".encode()).decode()

IDGEN_SOURCE = "8549f706-7e85-4c1d-9424-217d50a2988b"      # Generator for OpenMRS ID (reference distro)
LOCATION = "44c3efb0-2583-4c80-a79e-1f756a03c0a1"          # Outpatient Clinic
VISIT_TYPE = "7b0f5697-27e3-40c4-8bae-f4049abfb4ed"        # Facility Visit
ENC_VITALS = "67a71486-1a54-468f-ac3e-7091a9a79584"
ENC_LABS = "3596fafb-6f6f-4396-8c87-6e63a0f1bd71"
VISITS_PER_PATIENT = 4


INTEGER_CONCEPTS = set()                                   # numerics with allowDecimal=false, read at startup


def ciel(n):
    return f"{n}" + "A" * (36 - len(str(n)))


# LOINC code -> (CIEL concept, expected unit from Synthea, kind)
VITALS = {"29463-7": (5089, "kg"), "8302-2": (5090, "cm"), "8867-4": (5087, "/min"), "9279-1": (5242, "/min"),
          "39156-5": (1342, "kg/m2"), "8480-6": (5085, "mm[Hg]"), "8462-4": (5086, "mm[Hg]"),
          "8310-5": (5088, "Cel"), "2708-6": (5092, "%"), "59408-5": (5092, "%")}
LABS = {"2339-0": (887, "mg/dL"), "2345-7": (887, "mg/dL"), "4548-4": (159644, "%"), "2947-0": (1132, "mmol/L"),
        "2951-2": (1132, "mmol/L"), "6298-4": (1133, "mmol/L"), "2823-3": (1133, "mmol/L"),
        "2069-3": (1134, "mmol/L"), "2075-0": (1134, "mmol/L"), "718-7": (21, "g/dL")}

lock = threading.Lock()
stats = {"patients_created": 0, "patients_skipped": 0, "conditions": 0, "conditions_unmapped": 0,
         "allergies": 0, "allergies_unmapped": 0, "visits": 0, "encounters": 0, "obs": 0, "errors": 0}


def bump(k, n=1):
    with lock:
        stats[k] += n


class ApiError(Exception):
    pass


def api(method, path, body=None, fhir=False):
    url = ROOT + ("/ws/fhir2/R4" if fhir else "/ws/rest/v1") + path
    ctype = "application/fhir+json" if fhir else "application/json"
    req = urllib.request.Request(url, method=method, data=json.dumps(body).encode() if body is not None else None,
                                 headers={"Authorization": "Basic " + AUTH, "Content-Type": ctype, "Accept": ctype})
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            raw = r.read()
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as e:
        # SEC[P4|LOGGING|SEC-0052]: opt-in SEED_DEBUG echoes server error bodies; synthetic data only, never enable against real records
        if os.environ.get("SEED_DEBUG"):
            print(e.read().decode(errors="replace")[:300], file=sys.stderr)
        raise ApiError(f"{method} {path.split('?')[0]} -> HTTP {e.code}") from None


def resources(bundle, rtype):
    return [e["resource"] for e in bundle["entry"] if e["resource"]["resourceType"] == rtype]


def ref_id(ref):
    return ref.split(":")[-1].split("/")[-1]


def build_patient(p, openmrs_id):
    name = next((n for n in p.get("name", []) if n.get("use") == "official"), p["name"][0])
    addr = p.get("address", [{}])[0]
    return {
        "resourceType": "Patient",
        "identifier": [
            {"use": "official", "type": {"text": "OpenMRS ID"}, "value": openmrs_id},
        ],
        "name": [{"use": "official", "family": name["family"], "given": name["given"][:2]}],
        "gender": p["gender"],
        "birthDate": p["birthDate"],
        "address": [{"use": "home", "line": addr.get("line", []), "city": addr.get("city"),
                     "state": addr.get("state"), "postalCode": addr.get("postalCode"), "country": addr.get("country")}],
    }


_concepts = {}


def snomed(coding):
    """SNOMED coding -> OpenMRS concept coding (by uuid), or None if the dictionary has no mapping.

    fhir2 silently stores a null concept for unknown codes, so we resolve up front and skip misses."""
    c = next((c for c in coding if "snomed" in c.get("system", "")), None)
    if not c:
        return None
    code = c["code"]
    with lock:
        cached = _concepts.get(code, False)
    if cached is False:
        hits = api("GET", "/concept?" + urllib.parse.urlencode({"source": "SNOMED CT", "code": code}))["results"]
        cached = hits[0]["uuid"] if hits else None
        with lock:
            _concepts[code] = cached
    return {"code": cached, "display": c.get("display")} if cached else None


def load_conditions(bundle, pid):
    seen = set()
    for c in resources(bundle, "Condition"):
        disp = c["code"].get("text") or c["code"]["coding"][0].get("display", "")
        if "(finding)" in disp or "(situation)" in disp:
            continue  # social-determinant findings clutter the problem list
        cd = snomed(c["code"]["coding"])
        if not cd:
            bump("conditions_unmapped")  # no SNOMED->concept mapping in this concept dictionary
            continue
        if cd["code"] in seen:
            continue
        seen.add(cd["code"])
        status = c.get("clinicalStatus", {}).get("coding", [{}])[0].get("code", "active")
        body = {"resourceType": "Condition", "subject": {"reference": f"Patient/{pid}"}, "code": {"coding": [cd]},
                "clinicalStatus": {"coding": [{"system": "http://terminology.hl7.org/CodeSystem/condition-clinical",
                                               "code": "active" if status == "active" else "inactive"}]},
                "verificationStatus": {"coding": [{"system": "http://terminology.hl7.org/CodeSystem/condition-ver-status",
                                                   "code": "confirmed"}]},
                "onsetDateTime": c.get("onsetDateTime"), "recordedDate": c.get("recordedDate")}
        if c.get("abatementDateTime"):
            body["abatementDateTime"] = c["abatementDateTime"]
        try:
            api("POST", "/Condition", body, fhir=True)
            bump("conditions")
        except ApiError:
            bump("errors")


def load_allergies(bundle, pid):
    for a in resources(bundle, "AllergyIntolerance"):
        cd = snomed(a["code"]["coding"])
        if not cd:
            bump("allergies_unmapped")
            continue
        body = {"resourceType": "AllergyIntolerance", "patient": {"reference": f"Patient/{pid}"},
                "code": {"coding": [cd]}, "category": a.get("category", ["environment"])[:1],
                "criticality": a.get("criticality", "low"), "type": "allergy",
                "clinicalStatus": {"coding": [{"system": "http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical",
                                               "code": "active"}]},
                "verificationStatus": {"coding": [{"system": "http://terminology.hl7.org/CodeSystem/allergyintolerance-verification",
                                                   "code": "confirmed"}]}}
        try:
            api("POST", "/AllergyIntolerance", body, fhir=True)
            bump("allergies")
        except ApiError:
            bump("allergies_unmapped")


def obs_values(o):
    """Yield (loinc, value, unit) for an Observation incl. BP panel components."""
    parts = o.get("component", []) if "component" in o else [o]
    for p in parts:
        if "valueQuantity" in p:
            yield p["code"]["coding"][0]["code"], p["valueQuantity"].get("value"), p["valueQuantity"].get("code") or p["valueQuantity"].get("unit")


def load_visits(bundle, puuid):
    by_enc = {}
    for o in resources(bundle, "Observation"):
        enc = o.get("encounter", {}).get("reference")
        if not enc:
            continue
        for code, val, unit in obs_values(o):
            for table, kind in ((VITALS, "vitals"), (LABS, "labs")):
                if code in table and unit == table[code][1] and val is not None:
                    by_enc.setdefault(ref_id(enc), {"vitals": {}, "labs": {}})[kind][table[code][0]] = val
    encs = {e["id"]: e for e in resources(bundle, "Encounter")}
    chosen = sorted((e for e in by_enc if e in encs), key=lambda e: encs[e]["period"]["start"])[-VISITS_PER_PATIENT:]
    # Existing visits keyed by start instant: re-runs fill in visits that lack encounters, never duplicate.
    existing = {epoch(v["startDatetime"]): v for v in api("GET", "/visit?" + urllib.parse.urlencode(
        {"patient": puuid, "includeInactive": "true", "v": "custom:(uuid,startDatetime,encounters:(uuid,encounterType:(uuid)))"}))["results"]}
    for eid in chosen:
        period = encs[eid]["period"]
        start, stop = period["start"], period.get("end", period["start"])
        try:
            visit = existing.get(epoch(start))
            have = {e["encounterType"]["uuid"] for e in visit["encounters"]} if visit else set()
            if not visit:
                visit = api("POST", "/visit", {"patient": puuid, "visitType": VISIT_TYPE, "location": LOCATION,
                                               "startDatetime": start, "stopDatetime": stop})
                bump("visits")
            for kind, etype in (("vitals", ENC_VITALS), ("labs", ENC_LABS)):
                vals = by_enc[eid][kind]
                if not vals or etype in have:
                    continue
                api("POST", "/encounter", {"patient": puuid, "visit": visit["uuid"], "encounterType": etype,
                                           "location": LOCATION, "encounterDatetime": start,
                                           "obs": [{"person": puuid, "concept": ciel(c), "obsDatetime": start,
                                                    "value": round(v) if c in INTEGER_CONCEPTS else round(v, 2)}
                                                   for c, v in vals.items()]})
                bump("encounters")
                bump("obs", len(vals))
        except ApiError as e:
            print(f"  visit skipped: {e}", file=sys.stderr)
            bump("errors")


def epoch(ts):
    for fmt in ("%Y-%m-%dT%H:%M:%S.%f%z", "%Y-%m-%dT%H:%M:%S%z"):
        try:
            return int(datetime.strptime(ts, fmt).timestamp())
        except ValueError:
            pass
    raise ValueError(ts)


def load_file(path):
    bundle = json.load(open(path))
    p = resources(bundle, "Patient")[0]
    name = next((n for n in p.get("name", []) if n.get("use") == "official"), p["name"][0])
    hits = api("GET", "/Patient?" + urllib.parse.urlencode({"family": name["family"], "given": name["given"][0],
                                                             "birthdate": p["birthDate"]}), fhir=True).get("entry", [])
    if hits:
        bump("patients_skipped")
        load_visits(bundle, hits[0]["resource"]["id"])  # self-heal partially loaded patients
        return
    oid = api("POST", f"/idgen/identifiersource/{IDGEN_SOURCE}/identifier", {})["identifier"]
    created = api("POST", "/Patient", build_patient(p, oid), fhir=True)
    pid = created["id"]
    load_conditions(bundle, pid)
    load_allergies(bundle, pid)
    load_visits(bundle, pid)
    bump("patients_created")


def safe_load(path):
    try:
        load_file(path)
    except ApiError as e:
        print(f"  {os.path.basename(path)[:12]}...: {e}", file=sys.stderr)
        bump("errors")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("fhir_dir")
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--workers", type=int, default=4)
    a = ap.parse_args()
    files = sorted(f for f in glob.glob(os.path.join(a.fhir_dir, "*.json"))
                   if not os.path.basename(f).startswith(("hospitalInformation", "practitionerInformation")))
    if a.limit:
        files = files[:a.limit]
    if not files:
        raise SystemExit(f"no Synthea bundles in {a.fhir_dir}")
    for c in {v[0] for v in list(VITALS.values()) + list(LABS.values())}:
        if not api("GET", f"/concept/{ciel(c)}?v=custom:(allowDecimal)").get("allowDecimal", True):
            INTEGER_CONCEPTS.add(c)
    print(f"Loading {len(files)} Synthea patients into {ROOT} ...")
    with ThreadPoolExecutor(max_workers=a.workers) as ex:
        list(ex.map(safe_load, files))
    print(json.dumps(stats))
    if stats["errors"] and not stats["patients_created"] + stats["patients_skipped"]:
        sys.exit(1)


if __name__ == "__main__":
    main()
