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
- Long histories (TASK-0047): --visits 0 loads every Synthea encounter that has mapped vitals/labs (default: the last 4),
  --since-years N limits that to the N years before the patient's latest encounter, --immunizations also files Synthea
  CVX vaccines (static CVX -> CIEL table below, unmapped ones are counted and skipped) through fhir2 /Immunization.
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
ENC_IMM = "29c02aff-9a93-46c9-bf6f-48b552fcb1fa"            # Immunization (reference distro)
CLINICIAN_ROLE = "240b26f9-dd88-4172-823d-4a8bfeb7841f"    # encounter role Clinician (reference distro)
KB_PROVIDERS = os.path.join(os.path.dirname(os.path.abspath(__file__)), "../../knowledgebase/credentialing/providers.json")
VISITS_PER_PATIENT = 4                                     # --visits (0 = all)
SINCE_YEARS = 0                                            # --since-years (0 = whole exported history)
LOAD_IMMUNIZATIONS = False                                 # --immunizations
DOCTOR = None                                              # provider uuid for Immunization encounters (knowledgebase doctor)


INTEGER_CONCEPTS = set()                                   # numerics with allowDecimal=false, read at startup


def ciel(n):
    return n if isinstance(n, str) else f"{n}" + "A" * (36 - len(str(n)))


# LOINC code -> (CIEL concept, expected unit from Synthea, kind)
VITALS = {"29463-7": (5089, "kg"), "8302-2": (5090, "cm"), "8867-4": (5087, "/min"), "9279-1": (5242, "/min"),
          "39156-5": (1342, "kg/m2"), "8480-6": (5085, "mm[Hg]"), "8462-4": (5086, "mm[Hg]"),
          "8310-5": (5088, "Cel"), "2708-6": (5092, "%"), "59408-5": (5092, "%")}
LABS = {"2339-0": (887, "mg/dL"), "2345-7": (887, "mg/dL"), "4548-4": (159644, "%"), "2947-0": (1132, "mmol/L"),
        "2951-2": (1132, "mmol/L"), "6298-4": (1133, "mmol/L"), "2823-3": (1133, "mmol/L"),
        "2069-3": (1134, "mmol/L"), "2075-0": (1134, "mmol/L"), "718-7": (21, "g/dL"),
        # TASK-0047: long-history chronic-care labs, only where the dictionary has a concept in Synthea's unit
        "2160-0": (164364, "mg/dL"), "38483-4": (164364, "mg/dL"), "33914-3": (161133, "mL/min/{1.73_m2}"),
        "49765-1": (159497, "mg/dL"), "17861-6": (159497, "mg/dL"), "20565-8": (1135, "mmol/L"), "2028-9": (1135, "mmol/L"),
        "14959-1": ("8530eea9-f3c8-44d5-a560-b7314d878232", "mg/g"),   # urine albumin/creatinine ratio (spot)
        "6690-2": (678, "10*3/uL"), "4544-3": (1015, "%"), "787-2": (851, "fL")}
VITALS["9843-4"] = (5314, "cm")                            # head circumference (paediatric growth)
# CVX -> CIEL vaccine concept (answers of CIEL 984 "Immunizations", which the O3 immunization widget offers).
# Approximations: Td/Tdap -> "Diptheria tetanus booster"; PCV13/PPSV23 -> "Pneumococcal vaccine". No CIEL answer
# (influenza, varicella, hepatitis A, HPV, MCV4, zoster, COVID-19 ...): counted as immunizations_unmapped.
CVX = {"08": 782, "43": 782, "10": 1422, "20": 781, "106": 781, "107": 781, "49": 5261, "133": 82215, "33": 82215,
       "152": 82215, "116": 83531, "119": 83531, "122": 83531, "03": 159701, "113": 17, "09": 17, "115": 17,
       "110": 1686}

lock = threading.Lock()
stats = {"patients_created": 0, "patients_skipped": 0, "conditions": 0, "conditions_unmapped": 0,
         "allergies": 0, "allergies_unmapped": 0, "visits": 0, "encounters": 0, "obs": 0,
         "immunizations": 0, "immunizations_unmapped": 0, "conditions_recoded": 0, "errors": 0}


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


def rest_all(path, params):
    """All pages of a REST list (the server pages results; long histories have hundreds of visits)."""
    out = []
    while True:
        page = api("GET", path + "?" + urllib.parse.urlencode({**params, "limit": 100, "startIndex": len(out)}))
        out += page["results"]
        if not page["results"] or not any(l.get("rel") == "next" for l in page.get("links", [])):
            return out


def fhir_all(path, params):
    """All entries of a fhir2 search, following the bundle's next links."""
    bundle = api("GET", path + "?" + urllib.parse.urlencode(params), fhir=True)
    out = bundle.get("entry", [])
    while True:
        nxt = next((l["url"] for l in bundle.get("link", []) if l.get("relation") == "next"), None)
        if not nxt:
            return out
        bundle = api("GET", nxt.split("/ws/fhir2/R4", 1)[1], fhir=True)
        out += bundle.get("entry", [])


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
_misresolved = {}                                          # SNOMED code -> concept uuid the pre-TASK-0047 loader used


def snomed(coding):
    """SNOMED coding -> OpenMRS concept coding (by uuid), or None if the dictionary has no (unambiguous) mapping.

    fhir2 silently stores a null concept for unknown codes, so we resolve up front and skip misses."""
    c = next((c for c in coding if "snomed" in c.get("system", "")), None)
    if not c:
        return None
    code = c["code"]
    with lock:
        cached = _concepts.get(code, False)
    if cached is False:
        # A SNOMED code can be mapped to several concepts (e.g. 44054006 type 2 diabetes is SAME-AS "Diabetes mellitus,
        # type 2" but NARROWER-THAN "Erectile dysfunction associated with type 2 diabetes"): prefer the SAME-AS one,
        # else accept a single unambiguous hit (e.g. 46177005 ESRD -> "Chronic Renal Insufficiency, Stage V").
        hits = api("GET", "/concept?" + urllib.parse.urlencode({"source": "SNOMED CT", "code": code, "v": "custom:(uuid,"
                   "mappings:(conceptReferenceTerm:(code,conceptSource:(name)),conceptMapType:(name)))"}))["results"]
        cached = next((h["uuid"] for h in hits for m in h["mappings"] if m["conceptMapType"]["name"] == "SAME-AS"
                       and m["conceptReferenceTerm"]["code"] == code
                       and m["conceptReferenceTerm"]["conceptSource"]["name"] == "SNOMED CT"),
                      hits[0]["uuid"] if len(hits) == 1 else None)
        with lock:
            _concepts[code] = cached
            if hits and hits[0]["uuid"] != cached:
                _misresolved[code] = hits[0]["uuid"]   # what loads before TASK-0047 picked (first hit)
    return {"code": cached, "display": c.get("display")} if cached else None


def problem_list(bundle):
    """[(concept coding, Synthea Condition)] once per concept, social findings left out."""
    out, seen = [], set()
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
        out.append((cd, c))
    return out


def post_condition(pid, cd, c):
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


def load_conditions(bundle, pid):
    for cd, c in problem_list(bundle):
        post_condition(pid, cd, c)


def heal_conditions(bundle, pid):
    """Already-loaded patient: re-code conditions the pre-TASK-0047 loader filed under a non-SAME-AS concept (e.g. type 2
    diabetes as "Erectile dysfunction associated with type 2 diabetes"): void the wrong one, add the right one."""
    plist = problem_list(bundle)
    wanted = {cd["code"] for cd, _ in plist}
    wrong = set()
    for c in resources(bundle, "Condition"):
        sc = next((x for x in c.get("code", {}).get("coding", []) if "snomed" in x.get("system", "")), None)
        if sc and _misresolved.get(sc["code"]) and _misresolved[sc["code"]] not in wanted:
            wrong.add(_misresolved[sc["code"]])
    if not wrong:
        return
    have = {}
    for e in fhir_all("/Condition", {"patient": pid, "_count": 100}):
        for x in e.get("resource", {}).get("code", {}).get("coding", []):   # coded-less rows (free text / OperationOutcome) skip
            if not x.get("system"):
                have.setdefault(x.get("code"), []).append(e["resource"]["id"])
    for concept in wrong & set(have):
        for cid in have[concept]:
            api("DELETE", f"/Condition/{cid}", fhir=True)   # fhir2 voids
            bump("conditions_recoded")
    if wrong & set(have):
        for cd, c in plist:
            if cd["code"] not in have:
                post_condition(pid, cd, c)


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
    vaccines = {}
    if LOAD_IMMUNIZATIONS:
        for im in resources(bundle, "Immunization"):
            cvx = im["vaccineCode"]["coding"][0]["code"]
            enc = ref_id(im.get("encounter", {}).get("reference", ""))
            if cvx not in CVX or not enc:
                bump("immunizations_unmapped")
                continue
            vaccines.setdefault(enc, []).append((CVX[cvx], im.get("occurrenceDateTime")))
    encs = {e["id"]: e for e in resources(bundle, "Encounter")}
    chosen = sorted((e for e in set(by_enc) | set(vaccines) if e in encs), key=lambda e: encs[e]["period"]["start"])
    if SINCE_YEARS and chosen:
        last = epoch(encs[chosen[-1]]["period"]["start"])
        chosen = [e for e in chosen if epoch(encs[e]["period"]["start"]) >= last - SINCE_YEARS * 365.25 * 86400]
    if VISITS_PER_PATIENT:
        chosen = chosen[-VISITS_PER_PATIENT:]
    # Existing visits keyed by start instant: re-runs fill in visits that lack encounters, never duplicate.
    existing = {epoch(v["startDatetime"]): v for v in rest_all("/visit", {
        "patient": puuid, "includeInactive": "true", "v": "custom:(uuid,startDatetime,encounters:(uuid,encounterType:(uuid)))"})}
    have_imm = set()
    if vaccines:
        for e in fhir_all("/Immunization", {"patient": puuid, "_count": 100}):
            r = e["resource"]
            for c in r["vaccineCode"].get("coding", []):
                if r.get("occurrenceDateTime"):   # fhir2 answers in UTC, Synthea in local time: compare instants
                    have_imm.add((c.get("code"), epoch(r["occurrenceDateTime"])))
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
                vals = by_enc.get(eid, {}).get(kind)
                if not vals or etype in have:
                    continue
                api("POST", "/encounter", {"patient": puuid, "visit": visit["uuid"], "encounterType": etype,
                                           "location": LOCATION, "encounterDatetime": start,
                                           "obs": [{"person": puuid, "concept": ciel(c), "obsDatetime": start,
                                                    "value": round(v) if c in INTEGER_CONCEPTS else round(v, 2)}
                                                   for c, v in vals.items()]})
                bump("encounters")
                bump("obs", len(vals))
            todo = [(c, at or start) for c, at in vaccines.get(eid, []) if (ciel(c), epoch(at or start)) not in have_imm]
            if todo and ENC_IMM not in have:
                # fhir2 files each dose in the visit's Immunization encounter and needs exactly one Clinician on it
                # (see seed_scenarios.ensure_immunization); create that encounter first.
                api("POST", "/encounter", {"patient": puuid, "visit": visit["uuid"], "encounterType": ENC_IMM,
                                           "location": LOCATION, "encounterDatetime": start,
                                           "encounterProviders": [{"provider": DOCTOR, "encounterRole": CLINICIAN_ROLE}]})
                bump("encounters")
            for c, at in todo:
                api("POST", "/Immunization", {
                    "resourceType": "Immunization", "status": "completed", "vaccineCode": {"coding": [{"code": ciel(c)}]},
                    "patient": {"type": "Patient", "reference": f"Patient/{puuid}"},
                    "encounter": {"type": "Encounter", "reference": f"Encounter/{visit['uuid']}"},
                    "location": {"type": "Location", "reference": f"Location/{LOCATION}"},
                    "performer": [{"actor": {"type": "Practitioner", "reference": f"Practitioner/{DOCTOR}"}}],
                    "occurrenceDateTime": at}, fhir=True)
                have_imm.add((ciel(c), epoch(at)))
                bump("immunizations")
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


# SEC[P3|PHI-ACCESS|SEC-1201]: the loader accepts any FHIR R4 bundle directory and never checks the input is Synthea output (no synthetic marker / identifier-system check, no refusal of real-looking exports); a real EHR export pointed at it lands in the dev stack, where screenshots (SEC-0491) and the cloud AI engine (SEC-0125) can carry it out. Refuse bundles without the Synthea markers unless an explicit override is given (owner: setup)
def load_file(path):
    bundle = json.load(open(path))
    p = resources(bundle, "Patient")[0]
    name = next((n for n in p.get("name", []) if n.get("use") == "official"), p["name"][0])
    hits = api("GET", "/Patient?" + urllib.parse.urlencode({"family": name["family"], "given": name["given"][0],
                                                             "birthdate": p["birthDate"]}), fhir=True).get("entry", [])
    if hits:
        bump("patients_skipped")
        heal_conditions(bundle, hits[0]["resource"]["id"])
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
    global VISITS_PER_PATIENT, SINCE_YEARS, LOAD_IMMUNIZATIONS, DOCTOR
    ap = argparse.ArgumentParser()
    ap.add_argument("fhir_dir")
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--workers", type=int, default=4)
    ap.add_argument("--visits", type=int, default=VISITS_PER_PATIENT, help="latest N Synthea encounters per patient (0 = all)")
    ap.add_argument("--since-years", type=int, default=0, help="only encounters within N years of the latest one (0 = all)")
    ap.add_argument("--immunizations", action="store_true", help="also load CVX-mapped Synthea immunizations")
    a = ap.parse_args()
    VISITS_PER_PATIENT, SINCE_YEARS, LOAD_IMMUNIZATIONS = a.visits, a.since_years, a.immunizations
    if LOAD_IMMUNIZATIONS:
        providers = {p["identifier"]: p["uuid"] for p in api("GET", "/provider?v=custom:(uuid,identifier)&limit=100")["results"]}
        with open(KB_PROVIDERS) as f:
            DOCTOR = next((providers[p["identifier"]] for p in json.load(f)["providers"] if p["category"] == "Doctor"
                           and p["credential_status"] == "verified" and p["identifier"] in providers), None)
        if not DOCTOR:
            raise SystemExit("--immunizations needs a knowledgebase doctor on the server: run `make seed` first")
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
