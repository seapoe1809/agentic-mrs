#!/usr/bin/env python3
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""Knowledgebase -> OpenMRS Initializer config.

  kb_sync.py --check      validate knowledgebase/*.json only
  kb_sync.py              validate + write sync/generated/<initializer-domain>/agenticmrs-*.{csv,json}

The backend mounts each generated/<domain> folder at
/openmrs/distribution/openmrs_config/<domain>/agenticmrs (docker/compose.agenticmrs.yml);
Initializer loads changed files on backend start (checksum based).
"""
import base64, csv, datetime, io, json, os, re, sys, urllib.error, urllib.request, uuid

KB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REPO = os.path.dirname(KB)
OUT = os.path.join(KB, "sync", "generated")
NS = uuid.UUID("a9e1c0ff-0000-4000-8000-000000000000")
UUID_RX = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
DATATYPES = {"FreeText": "org.openmrs.customdatatype.datatype.FreeTextDatatype",
             "Date": "org.openmrs.customdatatype.datatype.DateDatatype",
             "Float": "org.openmrs.customdatatype.datatype.FloatDatatype",
             "Boolean": "org.openmrs.customdatatype.datatype.BooleanDatatype"}
errors, warnings = [], []

def load(rel):
    p = os.path.join(KB, rel)
    try:
        d = json.load(open(p, encoding="utf-8"))
    except Exception as e:  # noqa: BLE001
        errors.append(f"{rel}: cannot parse JSON ({e})"); return {}
    for k in ("version", "status"):
        if k not in d: errors.append(f"{rel}: missing '{k}'")
    if d.get("status") not in ("draft", "approved"): errors.append(f"{rel}: status must be draft|approved")
    if d.get("status") == "approved" and not (d.get("approved_by") and d.get("approved_on")):
        errors.append(f"{rel}: approved files need approved_by + approved_on")
    if d.get("status") == "draft": warnings.append(f"{rel}: status draft (needs human sign-off before production)")
    return d

def need_uuid(rel, item, seen):
    u = item.get("uuid", "")
    if not UUID_RX.match(u): errors.append(f"{rel}: bad uuid {u!r} on {item}")
    elif u in seen: errors.append(f"{rel}: duplicate uuid {u}")
    seen.add(u)

def csv_text(header, rows):
    buf = io.StringIO(); w = csv.writer(buf, lineterminator="\n"); w.writerow(header); w.writerows(rows); return buf.getvalue()

def ciel_uuid(n): s = str(n); return s + "A" * (36 - len(s))

def num(x): return "" if x is None else (str(int(x)) if float(x).is_integer() else str(x))

# ---- TASK-0024: Vitals+ flowsheet (clinical/flowsheet-fields.json) -> frontend config ----
VITAL_KEYS = ("systolicBloodPressure", "diastolicBloodPressure", "pulse", "temperature", "respiratoryRate",
              "oxygenSaturation", "weight", "height")
FIELD_TYPES = ("vital", "number", "choice", "score")
LEVELS = ("critical", "warning", "info", "success", "neutral")
ID_RX = re.compile(r"^[a-z][A-Za-z0-9]{1,40}$")
CIEL_RX = re.compile(r"^\d+A+$")

def initializer_concepts(rel):
    """uuid -> row of the hand-kept Initializer concepts CSV (docker/initializer/concepts/...)."""
    p = os.path.join(REPO, rel or "")
    if not rel or not os.path.exists(p):
        errors.append(f"flowsheet-fields.json: concepts_file {rel!r} not found"); return {}
    return {r["Uuid"]: r for r in csv.DictReader(open(p, encoding="utf-8"))}

def check_flowsheet(fs):
    rel = "flowsheet-fields.json"
    known = initializer_concepts(fs.get("concepts_file"))
    def concept(ref, where, unit=None, dtype=None):
        if not isinstance(ref, str) or not (UUID_RX.match(ref) or CIEL_RX.match(ref)):
            errors.append(f"{rel}: {where}: bad concept {ref!r}"); return
        if CIEL_RX.match(ref): return  # existing CIEL concept in the distro dictionary (kb-verify checks it live)
        row = known.get(ref)
        if row is None: errors.append(f"{rel}: {where}: concept {ref} not in {fs.get('concepts_file')}"); return
        if unit is not None and (row.get("Units") or "").lower() != unit.lower():
            errors.append(f"{rel}: {where}: unit {unit!r} != concept units {row.get('Units')!r}")
        if dtype and row.get("Data type") != dtype:
            errors.append(f"{rel}: {where}: concept {ref} is {row.get('Data type')}, expected {dtype}")
    gids, fids = set(), set()
    for g in fs.get("groups", []):
        gid = g.get("id")
        if not ID_RX.match(str(gid)) or gid in gids: errors.append(f"{rel}: bad or duplicate group id {gid!r}")
        gids.add(gid)
        if not isinstance(g.get("order"), int) or not isinstance(g.get("enabled"), bool): errors.append(f"{rel}: {gid}: order (int) and enabled (bool) required")
        if g.get("groupConcept"): concept(g["groupConcept"], f"{gid}.groupConcept", dtype="N/A")
        types = {}
        for f in g.get("fields", []):
            fid, t, w = f.get("id"), f.get("type"), f"{gid}.{f.get('id')}"
            if not ID_RX.match(str(fid)) or fid in fids: errors.append(f"{rel}: bad or duplicate field id {fid!r}")
            fids.add(fid); types[fid] = t
            if t not in FIELD_TYPES: errors.append(f"{rel}: {w}: type must be one of {FIELD_TYPES}"); continue
            if not isinstance(f.get("order"), int) or not isinstance(f.get("enabled"), bool): errors.append(f"{rel}: {w}: order (int) and enabled (bool) required")
            if t == "vital":
                if f.get("vitalsKey") not in VITAL_KEYS: errors.append(f"{rel}: {w}: vitalsKey must be one of {VITAL_KEYS}")
                # TASK-0027: optional entry limits (research §5), in the concept's unit; the phone uses the narrower of these and the server's absolute range
                if ("min" in f or "max" in f) and not (all(isinstance(f.get(k), (int, float)) for k in ("min", "max")) and f["min"] < f["max"]):
                    errors.append(f"{rel}: {w}: vital min < max required")
                continue
            if t == "number":
                opts = f.get("unitOptions") or [{"unit": f.get("unit"), "concept": f.get("concept"), "min": f.get("min"), "max": f.get("max"), "decimals": f.get("decimals", 0)}]
                for o in opts:
                    lo, hi = o.get("min"), o.get("max")
                    if not all(isinstance(x, (int, float)) for x in (lo, hi)) or lo >= hi: errors.append(f"{rel}: {w} ({o.get('unit')}): min < max required")
                    if not isinstance(o.get("decimals", 0), int) or not 0 <= o.get("decimals", 0) <= 3: errors.append(f"{rel}: {w}: decimals 0-3")
                    if not o.get("unit"): errors.append(f"{rel}: {w}: unit required")
                    concept(o.get("concept"), w, unit=o.get("unit") or "", dtype="Numeric")
                if f.get("unitOptions") and f.get("defaultUnit") not in [o.get("unit") for o in opts]: errors.append(f"{rel}: {w}: defaultUnit must be one of unitOptions")
                if f.get("io") not in (None, "in", "out"): errors.append(f"{rel}: {w}: io must be in|out")
                ca = f.get("confirmAbove")
                if ca is not None and not (isinstance(ca, (int, float)) and all(o.get("min", 0) < ca < o.get("max", 0) for o in opts)):
                    errors.append(f"{rel}: {w}: confirmAbove must be inside min..max")
                os_ = f.get("offScale")
                if os_ is not None and not (isinstance(os_, dict) and os_.get("low") and os_.get("high")):
                    errors.append(f"{rel}: {w}: offScale needs low and high labels")
            else:
                opts = f.get("options") or []
                vals = [o.get("value") for o in opts]
                if len(opts) < 2 or len(set(map(str, vals))) != len(vals): errors.append(f"{rel}: {w}: >= 2 distinct options required")
                if t == "score":
                    if not all(isinstance(v, int) and not isinstance(v, bool) and v >= 0 for v in vals): errors.append(f"{rel}: {w}: score options must be integers >= 0")
                    concept(f.get("concept"), w, dtype="Numeric")
                else:
                    for v in vals: concept(v, f"{w} option")
                    concept(f.get("concept"), w, dtype="Coded")
        for sc in g.get("scores", []):
            w = f"{gid}.scores.{sc.get('id')}"
            items = sc.get("items") or []
            if not items or any(types.get(i) != "score" for i in items): errors.append(f"{rel}: {w}: items must be score fields of this group"); continue
            fmap = {f["id"]: f for f in g["fields"]}
            lo = sum(min(o["value"] for o in fmap[i]["options"]) for i in items)
            hi = sum(max(o["value"] for o in fmap[i]["options"]) for i in items)
            bands = sorted(sc.get("bands") or [], key=lambda b: b.get("min", 0))
            if not bands or bands[0].get("min") != lo or bands[-1].get("max") != hi: errors.append(f"{rel}: {w}: bands must cover {lo}-{hi}")
            for a, b in zip(bands, bands[1:]):
                if b.get("min") != a.get("max", 0) + 1: errors.append(f"{rel}: {w}: bands must be contiguous, no overlap ({a.get('label')} / {b.get('label')})")
            for b in bands:
                if b.get("level") not in LEVELS or not b.get("label"): errors.append(f"{rel}: {w}: band needs label and level in {LEVELS}")
            if sc.get("totalConcept"): concept(sc["totalConcept"], f"{w}.totalConcept", dtype="Numeric")
            if sc.get("groupConcept"): concept(sc["groupConcept"], f"{w}.groupConcept", dtype="N/A")
    bmi = fs.get("bmi")
    if bmi is not None:
        stds = bmi.get("standards") or {}
        if bmi.get("activeStandard") not in stds: errors.append(f"{rel}: bmi.activeStandard must be one of {list(stds)}")
        for k, sd in stds.items():
            mins = [b.get("min") for b in sd.get("bands", [])]
            if not mins or not all(isinstance(m, (int, float)) for m in mins) or mins != sorted(mins) or len(set(mins)) != len(mins) or mins[0] != 0:
                errors.append(f"{rel}: bmi.standards.{k}: bands need ascending numeric min starting at 0")
            if not sd.get("label") or any(b.get("level") not in LEVELS or not b.get("label") for b in sd.get("bands", [])):
                errors.append(f"{rel}: bmi.standards.{k}: label, and band label + level in {LEVELS}, required")
    for pr in fs.get("presets", []):
        if not pr.get("locations") or not all(UUID_RX.match(l) for l in pr["locations"]): errors.append(f"{rel}: preset {pr.get('id')}: location uuids required")
        if set(pr.get("groups", [])) - gids or not pr.get("groups"): errors.append(f"{rel}: preset {pr.get('id')}: unknown or empty groups")

def flowsheet_config(fs):
    """Frontend config: enabled groups/fields only, sorted by order (an admin reorders by editing `order`)."""
    by = lambda xs: sorted((x for x in xs if x.get("enabled", True)), key=lambda x: x.get("order", 0))
    groups = []
    for g in by(fs.get("groups", [])):
        fields = [{k: v for k, v in f.items() if k not in ("enabled", "order")} for f in by(g.get("fields", []))]
        on = {f["id"] for f in fields}
        scores = [s for s in g.get("scores", []) if set(s["items"]) <= on]
        if fields:
            groups.append({**{k: v for k, v in g.items() if k not in ("enabled", "order", "fields", "scores")}, "fields": fields, **({"scores": scores} if scores else {})})
    on = {g["id"] for g in groups}
    presets = [{"id": p["id"], "label": p.get("label", p["id"]), "locations": p["locations"], "groups": [x for x in p["groups"] if x in on]}
               for p in fs.get("presets", []) if p.get("enabled", True)]
    out = {"version": fs.get("version"), "status": fs.get("status"), "groups": groups, "presets": presets}
    if fs.get("bmi"): out["bmi"] = fs["bmi"]  # TASK-0027: BMI cut-offs per market
    return out

# ---- BUG-0003: knowledgebase lab units vs the live concept units (case-insensitive) ----
# Known mismatches waiting on a human reference-data decision: printed every run, not failed. Remove when resolved.
UNIT_WAIVERS: dict = {}  # BUG-0003 closed 2026-12-06: owner chose 10^3/mL (server concept units) for CIEL 729; waiver removed

def live_concept_units(ciel_ids):
    """{ciel: units} from the running OpenMRS, or None when it is not reachable (offline check stays usable)."""
    base = os.environ.get("AGENTICMRS_URL", "http://localhost/openmrs").rstrip("/") + "/ws/rest/v1/concept/"
    # SEC[P2|SECRETS|SEC-0480]: dev default admin credentials for the live units check (as load_providers.py); production must use a service account from a secret store
    auth = base64.b64encode(f"{os.environ.get('AGENTICMRS_USER', 'admin')}:{os.environ.get('AGENTICMRS_PASSWORD', 'Admin123')}".encode()).decode()
    out = {}
    for n in ciel_ids:
        req = urllib.request.Request(base + ciel_uuid(n) + "?v=custom:(units)", headers={"Authorization": "Basic " + auth, "Accept": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=5) as r: out[n] = json.loads(r.read() or b"{}").get("units")
        except urllib.error.HTTPError as e:
            if e.code == 404: out[n] = None; continue
            return None
        except (urllib.error.URLError, OSError, ValueError):
            return None
    return out

def check_lab_units(labs):
    ranges = [r for r in labs.get("ranges", []) if r.get("ciel")]
    live = None if os.environ.get("KB_OFFLINE") else live_concept_units(sorted({r["ciel"] for r in ranges}))
    if live is None:
        print("SKIP   lab units vs concepts: OpenMRS not reachable (set AGENTICMRS_URL, or run make kb-verify on a running system)"); return
    for r in ranges:
        have = live.get(r["ciel"])
        if have is None: warnings.append(f"reference-ranges.json: CIEL {r['ciel']} {r['test']} not in the running dictionary"); continue
        if have.strip().lower() == str(r.get("units", "")).strip().lower(): continue
        msg = f"reference-ranges.json: {r['test']} (CIEL {r['ciel']}) units '{r.get('units')}' but concept units '{have}'"
        if r["ciel"] in UNIT_WAIVERS: print(f"UNITS  {msg} -- WAIVED: {UNIT_WAIVERS[r['ciel']]}")
        else: errors.append(msg + " (fix the concept or the knowledgebase; human sign-off)")

# ---- Owner request 2026-12-04: per-persona button visibility (ui/buttons.json) -> frontend config `buttons` ----
BTN_RX = re.compile(r"^[a-z][A-Za-z]*\.[a-z][A-Za-z]*$")

def check_buttons(b):
    rel = "buttons.json"
    ids = [x.get("id") for x in b.get("buttons", [])]
    for i in ids:
        if not BTN_RX.match(str(i)): errors.append(f"{rel}: bad button id {i!r} (area.action)")
    if len(set(ids)) != len(ids): errors.append(f"{rel}: duplicate button ids")
    if b.get("default") not in (0, 1): errors.append(f"{rel}: default must be 0 or 1")
    pids = set()
    for p in b.get("personas", []):
        w = f"{rel}: persona {p.get('id')!r}"
        if not ID_RX.match(str(p.get("id"))) or p.get("id") in pids: errors.append(f"{w}: bad or duplicate id")
        pids.add(p.get("id"))
        if not p.get("roles") or not all(isinstance(r, str) and r.strip() for r in p["roles"]): errors.append(f"{w}: roles (existing O3 role names) required")
        show = p.get("show") or {}
        if set(show) - set(ids): errors.append(f"{w}: unknown buttons {sorted(set(show) - set(ids))}")
        if set(ids) - set(show): errors.append(f"{w}: missing 1/0 for {sorted(set(ids) - set(show))}")
        if any(v not in (0, 1) or isinstance(v, bool) for v in show.values()): errors.append(f"{w}: every button must be 1 or 0")

def buttons_config(b):
    return {"default": b.get("default", 1), "ids": [x["id"] for x in b.get("buttons", [])],
            "personas": [{"id": p["id"], "roles": p["roles"], "show": p["show"]} for p in b.get("personas", [])]}

def main(check_only):
    seen = set()
    rates = load("billing/unit-rates.json"); wu = load("billing/work-units.json")
    mods = load("billing/modifiers.json"); pm = load("billing/payment-modes.json")
    labs = load("labs/reference-ranges.json"); att = load("credentialing/attribute-types.json")
    prov = load("credentialing/providers.json")
    fs = load("clinical/flowsheet-fields.json")
    check_flowsheet(fs)
    btn = load("ui/buttons.json")
    check_buttons(btn)
    check_lab_units(labs)

    cur = rates.get("active_currency")
    if cur not in rates.get("rates", {}): errors.append(f"unit-rates.json: active_currency {cur!r} has no rate")
    for c, r in rates.get("rates", {}).items():
        if not isinstance(r.get("per_unit"), (int, float)) or r["per_unit"] <= 0: errors.append(f"unit-rates.json: {c} per_unit must be > 0")
    rate = rates.get("rates", {}).get(cur, {}).get("per_unit", 0)
    dec = rates.get("rates", {}).get(cur, {}).get("decimals", 2)

    codes = set()
    services = [("work-units.json", c, "outpatient/inpatient") for c in wu.get("codes", [])] + \
               [("modifiers.json", m, "modifier") for m in mods.get("modifiers", [])]
    for rel, s, _ in services:
        need_uuid(rel, s, seen)
        if not re.fullmatch(r"[A-Z]{2,4}-[A-Z0-9]{2,5}", s.get("code", "")): errors.append(f"{rel}: bad code {s.get('code')!r}")
        if s.get("code") in codes: errors.append(f"{rel}: duplicate code {s.get('code')}")
        codes.add(s.get("code"))
        if not isinstance(s.get("units"), (int, float)) or s["units"] < 0: errors.append(f"{rel}: {s.get('code')} units must be >= 0")
    for m in pm.get("modes", []): need_uuid("payment-modes.json", m, seen)

    for r in labs.get("ranges", []):
        need_uuid("reference-ranges.json", r, seen)
        lo, hi = r.get("normal", [None, None])
        if lo is None or hi is None or lo >= hi: errors.append(f"reference-ranges.json: {r.get('test')} normal range invalid")
        cl, ch = r.get("critical", [None, None]); al, ah = r.get("absolute", [None, None])
        if cl is not None and cl > lo: errors.append(f"reference-ranges.json: {r['test']} critical low above normal low")
        if ch is not None and ch < hi: errors.append(f"reference-ranges.json: {r['test']} critical high below normal high")
        if al is not None and cl is not None and al > cl: errors.append(f"reference-ranges.json: {r['test']} absolute low above critical low")
        if r.get("sex") not in (None, "M", "F"): errors.append(f"reference-ranges.json: {r['test']} sex must be M|F")

    keys = set()
    for t in att.get("types", []):
        need_uuid("attribute-types.json", t, seen)
        if t.get("datatype") not in DATATYPES: errors.append(f"attribute-types.json: {t.get('key')} datatype must be one of {list(DATATYPES)}")
        keys.add(t.get("key"))
    today = datetime.date.today().isoformat(); ids = set()
    for p in prov.get("providers", []):
        if p.get("identifier") in ids: errors.append(f"providers.json: duplicate identifier {p.get('identifier')}")
        ids.add(p.get("identifier"))
        for k in ("license_number", "license_authority", "license_expiry", "credential_status", "category"):
            if not p.get(k): errors.append(f"providers.json: {p.get('identifier')} missing {k}")
        if p.get("license_expiry", "9999") < today and p.get("credential_status") == "verified":
            errors.append(f"providers.json: {p['identifier']} licence expired {p['license_expiry']} but status 'verified'")
        if p.get("license_expiry", "9999") < today: warnings.append(f"providers.json: {p['identifier']} licence EXPIRED {p['license_expiry']}")

    for w in warnings: print("WARN", w)
    for e in errors: print("FAIL", e, file=sys.stderr)
    if errors: print(f"kb: {len(errors)} errors"); return 1
    if check_only: print("kb-check: ok"); return 0

    files = {}
    # payment modes
    files["paymentmodes/agenticmrs-paymentmodes.csv"] = csv_text(["Uuid", "Void/Retire", "Name", "Attributes"],
        [[m["uuid"], "" if m.get("active", True) else "true", m["name"], ""] for m in pm["modes"]])
    # billable services (work units + modifiers)
    svc_rows, price_rows = [], []
    for rel, s, kind in services:
        active = s.get("active", True)
        svc_rows.append([s["uuid"], "" if active else "true", f"{s['code']} {s['name']} ({num(s['units'])} u)", s["code"], "", "", "Enabled" if active else "Disabled"])
        if not active: continue
        price = f"{s['units'] * rate:.{dec}f}"
        for m in pm["modes"]:
            if not m.get("active", True): continue
            price_rows.append([str(uuid.uuid5(NS, f"price:{s['code']}:{m['uuid']}")), "", f"{s['code']} - {m['name']}", price, m["uuid"], "", s["uuid"]])
    files["billableservices/agenticmrs-workunits.csv"] = csv_text(["Uuid", "Void/Retire", "Service Name", "Short Name", "Concept", "Service Type", "Service Status"], svc_rows)
    files["cashieritemprices/agenticmrs-prices.csv"] = csv_text(["Uuid", "Void/Retire", "Name", "Price", "Payment Mode", "Stock Item", "Billable Service"], price_rows)
    # runtime key/values (read by future agenticmrs billing engine and AI gateway)
    kv = {"agenticmrs.billing.currency": cur, "agenticmrs.billing.currencySymbol": rates["rates"][cur].get("symbol", cur),
          "agenticmrs.billing.unitRate": str(rate), "agenticmrs.billing.ratesEffectiveFrom": rates.get("effective_from", "")}
    for _, s, _ in services: kv[f"agenticmrs.billing.units.{s['code']}"] = num(s["units"])
    files["jsonkeyvalues/agenticmrs-billing.json"] = json.dumps(kv, indent=2, ensure_ascii=False) + "\n"
    # lab reference ranges (adult)
    lab_rows = []
    for r in labs["ranges"]:
        # SEC[P3|INPUT|SEC-0016]: Criteria is evaluated server-side as a Velocity expression; only the validated sex (M|F) may be interpolated — never free-text KB fields (template injection)
        crit = "$patient.getAge() >= 18" + (f' && $patient.getGender() == "{r["sex"]}"' if r.get("sex") else "")
        label = f"AgenticMRS adult {r['test']}" + (f" ({r['sex']})" if r.get("sex") else "")
        lab_rows.append([r["uuid"], ciel_uuid(r["ciel"]), label, num(r["absolute"][0]), num(r["critical"][0]), num(r["normal"][0]),
                         num(r["normal"][1]), num(r["critical"][1]), num(r["absolute"][1]), crit])
    files["conceptreferencerange/agenticmrs-adult-labs.csv"] = csv_text(
        ["Uuid", "Concept Numeric uuid", "Label", "Absolute low", "Critical low", "Normal low", "Normal high", "Critical high", "Absolute high", "Criteria"], lab_rows)
    # provider credential attribute types
    files["attributetypes/agenticmrs-provider-credentials.csv"] = csv_text(
        ["Uuid", "Void/Retire", "Entity name", "Name", "Description", "Min occurs", "Max occurs", "Datatype classname", "Datatype config", "Preferred handler classname", "Handler config"],
        [[t["uuid"], "", "Provider", t["name"], t.get("description", ""), t.get("min", 0), t.get("max", 1), DATATYPES[t["datatype"]], "", "", ""] for t in att["types"]])

    # frontend (O3 config): currency + brand. Served at /openmrs/spa/agenticmrs-config.json
    fe = {"@openmrs/esm-billing-app": {"defaultCurrency": cur},
          "@openmrs/esm-styleguide": {"logo": {"src": "/openmrs/spa/agenticmrs-logo.svg", "alt": "AgenticMRS"}},
          "@openmrs/esm-login-app": {"logo": {"src": "/openmrs/spa/agenticmrs-logo.svg", "alt": "AgenticMRS"}},
          # Vitals+ field set (TASK-0024): served live, an admin edit + make kb-sync needs no frontend rebuild
          "@agenticmrs/esm-agenticmrs-ui": {"flowsheet": flowsheet_config(fs), "buttons": buttons_config(btn)}}
    files["frontend/agenticmrs-config.json"] = json.dumps(fe, indent=2) + "\n"

    for rel, text in files.items():
        path = os.path.join(OUT, os.path.dirname(rel), os.path.basename(rel))
        os.makedirs(os.path.dirname(path), exist_ok=True)
        old = open(path, encoding="utf-8").read() if os.path.exists(path) else None
        if old != text:
            open(path, "w", encoding="utf-8").write(text); print("wrote  ", os.path.relpath(path, KB))
        else:
            print("same   ", os.path.relpath(path, KB))
    print(f"kb-sync: {len(services)} services x {sum(1 for m in pm['modes'] if m.get('active', True))} payment modes @ {rate} {cur}/unit, "
          f"{len(lab_rows)} lab ranges, {len(att['types'])} credential fields, "
          f"{sum(len(g['fields']) for g in flowsheet_config(fs)['groups'])} flowsheet fields, "
          f"{len(btn.get('buttons', []))} buttons x {len(btn.get('personas', []))} personas")
    return 0

if __name__ == "__main__":
    sys.exit(main("--check" in sys.argv))
