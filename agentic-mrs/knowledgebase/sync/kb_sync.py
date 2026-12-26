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
# TASK-0062: KB_SYNC_OUT writes the generated files somewhere else (e.g. a temp dir for `make gates` while the live stack
# must not change: generated/frontend/agenticmrs-config.json is bind-mounted into the running frontend).
OUT = os.environ.get("KB_SYNC_OUT") or os.path.join(KB, "sync", "generated")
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
            # TASK-0038 #5: optional age limit (field shown only for patients younger than this many months)
            mam = f.get("maxAgeMonths")
            if mam is not None and not (isinstance(mam, int) and not isinstance(mam, bool) and 0 < mam <= 216): errors.append(f"{rel}: {w}: maxAgeMonths must be an integer 1-216")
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

def kb_auth():
    # SEC[P2|SECRETS|SEC-0480]: dev default admin credentials for the live concept checks (as load_providers.py); production must use a service account from a secret store
    return base64.b64encode(f"{os.environ.get('AGENTICMRS_USER', 'admin')}:{os.environ.get('AGENTICMRS_PASSWORD', 'Admin123')}".encode()).decode()

def live_concept_units(ciel_ids):
    """{ciel: units} from the running OpenMRS, or None when it is not reachable (offline check stays usable)."""
    base = os.environ.get("AGENTICMRS_URL", "http://localhost/openmrs").rstrip("/") + "/ws/rest/v1/concept/"
    auth = kb_auth()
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

def range_concept(r):
    """Concept uuid of a reference-range row: CIEL-shaped from `ciel`, else the local `concept_uuid` (TASK-0043)."""
    return ciel_uuid(r["ciel"]) if r.get("ciel") else r.get("concept_uuid")

def synced_ranges(labs):
    """Rows pushed to OpenMRS as concept reference ranges: per-row status draft is held back until signed off."""
    return [r for r in labs.get("ranges", []) if r.get("status", labs.get("status")) != "draft" and range_concept(r)]

def check_lab_units(labs):
    ranges = [r for r in labs.get("ranges", []) if r.get("ciel")]
    live = None if os.environ.get("KB_OFFLINE") else live_concept_units(sorted({r["ciel"] for r in ranges}))
    if live is None:
        print("SKIP   lab units vs concepts: OpenMRS not reachable (set AGENTICMRS_URL, or run make kb-verify on a running system)"); return
    local = [r for r in labs.get("ranges", []) if r.get("concept_uuid") and not r.get("ciel") and LAB_UUID_RX.match(str(r["concept_uuid"]))]
    have_local = live_concepts([r["concept_uuid"] for r in local]) or {}
    for r in local:   # TASK-0043: local (non-CIEL) concepts, e.g. urine ACR; checked the same way
        c = have_local.get(r["concept_uuid"])
        if c is None: warnings.append(f"reference-ranges.json: {r['test']} concept {r['concept_uuid']} not in the running dictionary"); continue
        if (c.get("units") or "").strip().lower() != str(r.get("units", "")).strip().lower():
            errors.append(f"reference-ranges.json: {r['test']} units '{r.get('units')}' but concept units '{c.get('units')}' (fix the concept or the knowledgebase; human sign-off)")
    for r in ranges:
        have = live.get(r["ciel"])
        if have is None: warnings.append(f"reference-ranges.json: CIEL {r['ciel']} {r['test']} not in the running dictionary"); continue
        if have.strip().lower() == str(r.get("units", "")).strip().lower(): continue
        msg = f"reference-ranges.json: {r['test']} (CIEL {r['ciel']}) units '{r.get('units')}' but concept units '{have}'"
        if r["ciel"] in UNIT_WAIVERS: print(f"UNITS  {msg} -- WAIVED: {UNIT_WAIVERS[r['ciel']]}")
        else: errors.append(msg + " (fix the concept or the knowledgebase; human sign-off)")

# ---- Owner request 2026-12-04: per-persona button visibility (ui/buttons.json) -> frontend config `buttons` ----
BTN_RX = re.compile(r"^[a-z][A-Za-z]*\.[a-z][A-Za-z]*$")

# TASK-0060: button catalogue. Every entry (buttons = persona switches, catalogue = no switch yet, nav = navigation only)
# carries these fields, so the owner can design persona access from screen / location / function.
BTN_FIELDS = ("id", "label", "screen", "route", "location", "function", "writes", "endpoint", "privileges", "gated", "sources")
NAV_FIELDS = ("id", "label", "screen", "route", "location", "function", "writes", "sources")
UI_SRC = os.path.join(REPO, "src", "frontend", "esm-agenticmrs-ui", "src")
BUTTONS_TS = os.path.join(UI_SRC, "shell", "buttons.ts")

def code_button_ids(path=BUTTONS_TS):
    """BUTTON_IDS from shell/buttons.ts (the ids the phone gates with useShowButton), or None if the file is absent."""
    try:
        with open(path, encoding="utf-8") as f: src = f.read()
    except OSError:
        return None
    m = re.search(r"BUTTON_IDS\s*=\s*\[(.*?)\]\s*as\s+const", src, re.S)
    if not m: return None
    body = re.sub(r"//[^\n]*", "", m.group(1))
    return re.findall(r"'([^']+)'", body)

def code_button_privileges(path=os.path.join(UI_SRC, "shell", "button-privileges.ts")):
    """BUTTON_PRIVILEGES from shell/button-privileges.ts as {id: [[priv, ...], ...]}, or None if absent/unparsable."""
    try:
        with open(path, encoding="utf-8") as f: src = f.read()
    except OSError:
        return None
    consts = {m.group(1): m.group(2) for m in re.finditer(r"const\s+([A-Z_]+)\s*=\s*(\[[^\]]*\]);", src)}
    m = re.search(r"BUTTON_PRIVILEGES[^=]*=\s*\{(.*?)\n\};", src, re.S)
    if not m: return None
    out = {}
    for line in re.sub(r"//[^\n]*", "", m.group(1)).splitlines():
        hit = re.match(r"\s*'([^']+)':\s*(\[.*\]),?\s*$", line)
        if not hit: continue
        val = hit.group(2)
        for k, v in consts.items(): val = re.sub(rf"\b{k}\b", v, val)
        try: out[hit.group(1)] = json.loads(val.replace("'", '"'))
        except ValueError: return None
    return out

def check_button_entry(rel, e, fields, gated):
    w = f"{rel}: {e.get('id')!r}"
    for k in fields:
        v = e.get(k)
        if v is None or (isinstance(v, str) and not v.strip()) or (k == "sources" and not v):
            errors.append(f"{w}: missing '{k}'")
    if "gated" in fields and e.get("gated") is not gated:
        errors.append(f"{w}: gated must be {str(gated).lower()} in '{rel.split('.')[-1]}'")
    pr = e.get("privileges", [])
    if not isinstance(pr, list) or not all(isinstance(a, list) and a and all(isinstance(p, str) and p.strip() for p in a) for a in pr):
        errors.append(f"{w}: privileges must be a list of alternatives, each a non-empty list of privilege names")
    if not isinstance(e.get("sources", []), list) or not all(isinstance(s, str) for s in e.get("sources", [])):
        errors.append(f"{w}: sources must be a list of file paths")
    elif os.path.isdir(UI_SRC):
        gone = [s for s in e.get("sources", []) if not os.path.exists(os.path.join(UI_SRC, s))]
        if gone: warnings.append(f"{w}: source file(s) not found {gone} (moved? update the catalogue)")

def check_buttons(b, code_ids=None):
    rel = "buttons.json"
    ids = [x.get("id") for x in b.get("buttons", [])]
    cat = [x.get("id") for x in b.get("catalogue", [])]
    nav = [x.get("id") for x in b.get("nav", [])]
    for i in ids + cat + nav:
        if not BTN_RX.match(str(i)): errors.append(f"{rel}: bad button id {i!r} (area.action)")
    if len(set(ids)) != len(ids): errors.append(f"{rel}: duplicate button ids")
    every = ids + cat + nav
    dups = sorted({i for i in every if every.count(i) > 1})
    if dups: errors.append(f"{rel}: ids used more than once across buttons / catalogue / nav: {dups}")
    for e in b.get("buttons", []): check_button_entry(f"{rel} buttons", e, BTN_FIELDS, True)
    for e in b.get("catalogue", []):
        check_button_entry(f"{rel} catalogue", e, BTN_FIELDS, False)
        if e.get("gated_by") is not None and e["gated_by"] not in ids:
            errors.append(f"{rel}: catalogue {e.get('id')!r} gated_by {e['gated_by']!r} is not a persona switch in 'buttons'")
    for e in b.get("nav", []): check_button_entry(f"{rel} nav", e, NAV_FIELDS, False)
    # every id the phone gates (BUTTON_IDS) must be catalogued as a switch; a switch the code does not gate yet is a warning
    code = code_button_ids() if code_ids is None else code_ids
    if code is None:
        warnings.append(f"{rel}: shell/buttons.ts not found, BUTTON_IDS not compared")
    else:
        lost = sorted(set(code) - set(ids))
        if lost: errors.append(f"{rel}: BUTTON_IDS in shell/buttons.ts missing from 'buttons' (gated switches): {lost}")
        ahead = sorted(set(ids) - set(code))
        if ahead: warnings.append(f"{rel}: switches not in BUTTON_IDS yet (code to follow): {ahead}")
    # privileges of a switch should say what shell/button-privileges.ts hides it on (drift = warning; the code decides)
    cp = code_button_privileges() if code_ids is None else None
    norm = lambda p: sorted(sorted(a) for a in p or [])
    for e in b.get("buttons", []) if cp is not None else []:
        if e.get("id") in cp and isinstance(e.get("privileges"), list) and norm(e["privileges"]) != norm(cp[e["id"]]):
            warnings.append(f"{rel}: {e['id']!r} privileges {e['privileges']} differ from shell/button-privileges.ts {cp[e['id']]}")
    if b.get("default") not in (0, 1): errors.append(f"{rel}: default must be 0 or 1")
    for e in b.get("buttons", []):  # TASK-0059: optional per-switch default (0 = hidden for users matching no persona)
        if "default" in e and (e["default"] not in (0, 1) or isinstance(e["default"], bool)):
            errors.append(f"{rel}: {e.get('id')!r} default must be 0 or 1")
    if "personas" in b:  # TASK-0062: one source: the persona files next to buttons.json
        errors.append(f"{rel}: inline 'personas' array: remove it; personas come from knowledgebase/ui/<persona>.json (one per file)")

# ---- TASK-0062: persona files (knowledgebase/ui/<persona>.json, PERSONAS.md) -> buttons config `personas` ----
# Not personas: the catalogue, the proposed (not built) buttons, the owner's upload.
PERSONA_SKIP = ("buttons.json", "proposed-buttons.json")
PERSONA_ID_RX = re.compile(r"^[a-z][A-Za-z0-9_]{1,40}$")
SIGN_MODES = ("direct", "cosign", "none")            # PERSONAS.md 2.5: direct > cosign > none
COSIGN_MODES = ("hold_until_cosigned",)               # PERSONAS.md 5 / 12 (active-then-cosign needs the owner's say-so)
ORDER_TYPES = ("lab", "order_set", "drug", "other", "referral", "consult")
NOTE_TYPES = ("visit", "progress", "hand-over", "consult", "referral", "discharge", "nursing", "pharmacy", "admin", "all")
# TASK-0066: the server scopes of /agenticmrs/orderack (episodes module 1.3.0 OrderAck.SCOPES). The persona file says
# which ones the persona acknowledges in (`acknowledge_scope_keys`, next to the free-text `acknowledge_scope`), so the
# phone holds no persona -> scope map. nurse = any order at the work location; pharmacist = drug orders (verification);
# lab = test orders (received); clerk = referral / follow-up orders (ready to book).
ACK_SCOPE_KEYS = ("nurse", "pharmacist", "lab", "clerk")

def persona_files(ui_dir=os.path.join(KB, "ui")):
    """ui/*.json except the catalogue files, in PERSONAS.md order (unknown files after, by name). Paths relative to KB."""
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    from gen_button_catalogue import persona_file_names  # noqa: E402
    return ["ui/" + f for f in persona_file_names(ui_dir)]

def load_personas():
    return [dict(load(rel), _file=rel) for rel in persona_files()]

def proposed_ids():
    """ids in ui/proposed-buttons.json (status 'proposed', so not read through load())."""
    try:
        with open(os.path.join(KB, "ui", "proposed-buttons.json"), encoding="utf-8") as f:
            return [e.get("id") for e in json.load(f).get("buttons", [])]
    except (OSError, ValueError) as e:
        errors.append(f"ui/proposed-buttons.json: cannot read ({e})"); return []

def _str_list(v): return isinstance(v, list) and all(isinstance(x, str) and x.strip() for x in v)

def check_personas(b, personas, proposed, code_ids=None):
    """PERSONAS.md 2-3: show == every switch (and BUTTON_IDS), 1/0 only, unique ids, roles, proposed_show, policy enums."""
    ids = [x.get("id") for x in b.get("buttons", [])]
    code = code_button_ids() if code_ids is None else code_ids
    every_id = set(ids) | set(code or [])
    pids = [p.get("id") for p in personas]
    if set(proposed) & set(ids): errors.append(f"ui/proposed-buttons.json: already switches in buttons.json, delete here: {sorted(set(proposed) & set(ids))}")
    by_role = {}
    for p in personas:
        w = f"{p.get('_file', 'ui/?.json')}: persona {p.get('id')!r}"
        if not PERSONA_ID_RX.match(str(p.get("id"))) or pids.count(p.get("id")) > 1: errors.append(f"{w}: bad or duplicate id")
        if not p.get("roles") or not _str_list(p["roles"]): errors.append(f"{w}: roles (existing O3 role names) required")
        if len(set(p.get("roles") or [])) != len(p.get("roles") or []): errors.append(f"{w}: duplicate role names")
        if "roles_note" in p and not (isinstance(p["roles_note"], str) and p["roles_note"].strip()): errors.append(f"{w}: roles_note must be text")
        for r in p.get("roles") or []: by_role.setdefault(r, []).append(p.get("id"))
        show = p.get("show") if isinstance(p.get("show"), dict) else {}
        if not show: errors.append(f"{w}: show (1/0 per button id) required")
        if set(show) - every_id: errors.append(f"{w}: show has ids that are not buttons / BUTTON_IDS {sorted(set(show) - every_id)}")
        if every_id - set(show): errors.append(f"{w}: show is missing 1/0 for {sorted(every_id - set(show))}")
        if any(v not in (0, 1) or isinstance(v, bool) for v in show.values()): errors.append(f"{w}: every show value must be 1 or 0")
        ps = p.get("proposed_show", {})
        if not isinstance(ps, dict): errors.append(f"{w}: proposed_show must be an object"); ps = {}
        if set(ps) - set(proposed): errors.append(f"{w}: proposed_show ids not in proposed-buttons.json {sorted(set(ps) - set(proposed))}")
        if set(proposed) - set(ps): errors.append(f"{w}: proposed_show is missing 1/0 for {sorted(set(proposed) - set(ps))}")
        if any(v not in (0, 1) or isinstance(v, bool) for v in ps.values()): errors.append(f"{w}: every proposed_show value must be 1 or 0")
        op = p.get("order_policy")
        if not isinstance(op, dict): errors.append(f"{w}: order_policy required"); op = {}
        if op.get("sign") not in SIGN_MODES: errors.append(f"{w}: order_policy.sign must be one of {'/'.join(SIGN_MODES)}")
        ot = op.get("order_types", [])
        if not isinstance(ot, list) or set(ot) - set(ORDER_TYPES): errors.append(f"{w}: order_policy.order_types must be from {ORDER_TYPES}")
        if op.get("sign") == "none" and ot: errors.append(f"{w}: order_policy.sign none with order_types {ot}")
        if op.get("sign") == "cosign" and not op.get("cosigners"): errors.append(f"{w}: order_policy.sign cosign needs cosigners (persona ids)")
        if "cosign_mode" in op and op["cosign_mode"] not in COSIGN_MODES: errors.append(f"{w}: order_policy.cosign_mode must be one of {COSIGN_MODES}")
        for k in ("can_cosign_for", "cosigners", "supervises", "supervisor_personas"):
            if k in op and (not isinstance(op[k], list) or set(op[k]) - set(pids)): errors.append(f"{w}: order_policy.{k} must list persona ids {sorted(pids)}")
        if not isinstance(op.get("requires_supervisor", False), bool): errors.append(f"{w}: order_policy.requires_supervisor must be true/false")
        if op.get("requires_supervisor") and not op.get("supervisor_personas"): errors.append(f"{w}: requires_supervisor needs supervisor_personas")
        np_ = p.get("note_policy")
        if not isinstance(np_, dict): errors.append(f"{w}: note_policy required"); np_ = {}
        nt = np_.get("note_types")
        if not isinstance(nt, list) or set(nt) - set(NOTE_TYPES): errors.append(f"{w}: note_policy.note_types must be from {NOTE_TYPES}")
        if not isinstance(np_.get("visit_diagnoses"), bool): errors.append(f"{w}: note_policy.visit_diagnoses must be true/false")
        ack = p.get("acknowledge_scope")
        if not isinstance(ack, list) or (ack and not _str_list(ack)): errors.append(f"{w}: acknowledge_scope must be a list of text")
        keys = p.get("acknowledge_scope_keys")
        if not isinstance(keys, list) or any(k not in ACK_SCOPE_KEYS for k in keys) or len(set(keys)) != len(keys):
            errors.append(f"{w}: acknowledge_scope_keys must be a list of distinct scope keys from {ACK_SCOPE_KEYS}"); keys = []
        if show.get("order.acknowledge") == 1 and not keys:
            errors.append(f"{w}: show order.acknowledge is 1, so acknowledge_scope_keys must name its scope(s) from {ACK_SCOPE_KEYS}")
        if show.get("order.acknowledge") == 0 and keys:  # kept for later (e.g. clerk, SEC-REVIEW-2026-12-18 R1); unused while 0
            warnings.append(f"{w}: acknowledge_scope_keys {keys} kept but unused while show order.acknowledge is 0")
        if keys and isinstance(ack, list) and not ack: errors.append(f"{w}: acknowledge_scope_keys set but acknowledge_scope (what it means) is empty")
        # derived.catalogue_via_gates is a reference for the owner; drift = warning (PERSONAS.md 1: regenerate)
        via = [c["id"] for c in b.get("catalogue", []) if c.get("gated_by") and show.get(c["gated_by"]) == 1]
        have = (p.get("derived") or {}).get("catalogue_via_gates")
        if have is not None and sorted(have) != sorted(via):
            warnings.append(f"{w}: derived.catalogue_via_gates out of date (+{sorted(set(via) - set(have))} -{sorted(set(have) - set(via))})")
    for r, who in sorted(by_role.items()):
        if len(who) > 1: warnings.append(f"ui personas {who} share role {r!r}: a user with it gets the merge of both (PERSONAS.md 2.4 / 2.5)")

def persona_config(p):
    """One persona as the phone reads it (shell/buttons.ts, shell/persona-policy.ts). Display only."""
    return {"id": p["id"], "label": p.get("label", p["id"]), "roles": p["roles"], "show": p["show"],
            "order_policy": p.get("order_policy", {}), "note_policy": p.get("note_policy", {}),
            "acknowledge_scope": p.get("acknowledge_scope", []),
            "acknowledge_scope_keys": p.get("acknowledge_scope_keys", [])}

def buttons_config(b, personas=None):
    personas = b.get("personas", []) if personas is None else personas
    return {"default": b.get("default", 1), "ids": [x["id"] for x in b.get("buttons", [])],
            "defaults": {x["id"]: x["default"] for x in b.get("buttons", []) if x.get("default") in (0, 1)},
            "personas": [persona_config(p) for p in personas]}

# ---- TASK-0038 #5: WHO growth LMS tables (clinical/growth-who.json) -> bundled by the phone UI (lazy chunk) ----
def check_growth(g):
    rel = "growth-who.json"
    if g.get("status") not in ("draft", "approved"): errors.append(f"{rel}: status must be draft|approved")
    if g.get("status") == "approved" and not (g.get("approved_by") and g.get("approved_on")): errors.append(f"{rel}: approved needs approved_by + approved_on")
    d = g.get("display") or {}
    for k in ("show_under_years", "low_centile", "high_centile", "extreme_z", "chart_band_z"):
        if not isinstance(d.get(k), (int, float)): errors.append(f"{rel}: display.{k} must be a number")
    if isinstance(d.get("low_centile"), (int, float)) and isinstance(d.get("high_centile"), (int, float)) and not 0 < d["low_centile"] < d["high_centile"] < 100:
        errors.append(f"{rel}: display centiles must satisfy 0 < low < high < 100")
    for ind in ("wfa", "lhfa", "bfa", "hcfa"):
        for sex in ("M", "F"):
            rows = ((g.get("tables") or {}).get(ind) or {}).get(sex)
            if not rows: errors.append(f"{rel}: tables.{ind}.{sex} missing"); continue
            last = -1
            for r in rows:
                if len(r) != 4 or not all(isinstance(x, (int, float)) for x in r) or r[0] <= last or r[2] <= 0 or r[3] <= 0:
                    errors.append(f"{rel}: tables.{ind}.{sex} bad row {r!r} (need [ageDays ascending, L, M>0, S>0])"); break
                last = r[0]

# ---- TASK-0039 #6: childhood immunization schedules (clinical/immunization-schedule.json) -> bundled by the phone UI ----
AGE_RE = re.compile(r"^\d+[dwmy]$")
def age_days(a):
    if not AGE_RE.match(str(a)): return 0
    n, u = int(a[:-1]), a[-1]
    return n * {"d": 1, "w": 7, "m": 30.44, "y": 365.25}[u]

def check_immunizations(g):
    rel = "immunization-schedule.json"
    if g.get("status") not in ("draft", "approved"): errors.append(f"{rel}: status must be draft|approved")
    if g.get("status") == "approved" and not (g.get("approved_by") and g.get("approved_on")): errors.append(f"{rel}: approved needs approved_by + approved_on")
    if not g.get("sources"): errors.append(f"{rel}: sources (citations) required")
    sch = g.get("schedules") or {}
    if g.get("default_schedule") not in sch: errors.append(f"{rel}: default_schedule must be a key of schedules")
    if not AGE_RE.match(str(g.get("overdue_grace", "4w"))): errors.append(f"{rel}: overdue_grace must be like 4w")
    for sid, s in sch.items():
        ids = set()
        for se in s.get("series", []):
            where = f"{rel}: {sid}/{se.get('id')}"
            if se.get("id") in ids: errors.append(f"{where}: duplicate series id")
            ids.add(se.get("id"))
            if not isinstance(se.get("ciel"), list) or not all(re.fullmatch(r"\d+", str(c)) for c in se["ciel"]): errors.append(f"{where}: ciel must be a list of CIEL codes")
            # TASK-0040/0043: `uuids` = vaccine concepts without a CIEL code (36-char uuid or CIEL-shaped uuid);
            # a dose's `record` / `record_after.record` = the concept Give records, one of this series' ciel / uuids.
            uuids = se.get("uuids", [])
            if not isinstance(uuids, list) or not all(isinstance(u, str) and LAB_UUID_RX.match(u) for u in uuids):
                errors.append(f"{where}: uuids must be a list of concept uuids"); uuids = []
            cie = [str(c) for c in se.get("ciel") or [] if re.fullmatch(r"\d+", str(c))]
            allowed = set(cie) | set(uuids) | {ciel_uuid(c) for c in cie}
            def check_record(val, at):
                if not isinstance(val, str) or val not in allowed:
                    errors.append(f"{at}: {val!r} must be one of the series' ciel / uuids ({', '.join(sorted(set(cie) | set(uuids))) or 'none'})")
            last = 0
            for i, d in enumerate(se.get("doses", [])):
                if d.get("dose") != i + 1: errors.append(f"{where}: doses must be numbered 1..n in order")
                if "record" in d: check_record(d["record"], f"{where} dose {d.get('dose')}: record")
                if "record_after" in d:
                    ra, at = d["record_after"], f"{where} dose {d.get('dose')}: record_after"
                    if not isinstance(ra, dict) or set(ra) != {"age", "record"}:
                        errors.append(f"{at} must be {{\"age\": \"1y\", \"record\": \"<ciel or uuid>\"}}")
                    else:
                        if not AGE_RE.match(str(ra["age"])): errors.append(f"{at}: age {ra['age']!r} must be like 6w, 9m, 5y")
                        check_record(ra["record"], f"{at}.record")
                for k in ("due", "due_until", "latest", "min_interval"):
                    if k in d and not AGE_RE.match(str(d[k])): errors.append(f"{where} dose {d.get('dose')}: {k} {d[k]!r} must be like 6w, 9m, 5y")
                if "due" not in d: errors.append(f"{where} dose {d.get('dose')}: due missing"); continue
                due = age_days(d["due"])
                if due < last: errors.append(f"{where} dose {d.get('dose')}: due earlier than the previous dose")
                last = due
                if "due_until" in d and age_days(d["due_until"]) < due: errors.append(f"{where} dose {d.get('dose')}: due_until before due")
                if "latest" in d and age_days(d["latest"]) < due: errors.append(f"{where} dose {d.get('dose')}: latest before due")

# ---- BUG-0078: medicine order defaults (clinical/order-defaults.json) -> bundled by the phone UI ----
CIEL_CODE_RX = re.compile(r"^\d+$")
def check_order_defaults(g):
    rel = "order-defaults.json"
    if g.get("status") not in ("draft", "approved"): errors.append(f"{rel}: status must be draft|approved")
    if g.get("status") == "approved" and not (g.get("approved_by") and g.get("approved_on")): errors.append(f"{rel}: approved needs approved_by + approved_on")
    if not g.get("sources"): errors.append(f"{rel}: sources (citations) required")
    for i, r in enumerate(g.get("form_routes", [])):
        if not (CIEL_CODE_RX.match(str(r.get("form", ""))) and CIEL_CODE_RX.match(str(r.get("route", "")))): errors.append(f"{rel}: form_routes[{i}] form/route must be CIEL codes")
    ch = g.get("chips") or {}
    for k in ("dose_units", "routes", "duration_units", "dispensing_units"):
        bad = [x for x in ch.get(k, []) if not CIEL_CODE_RX.match(str(x))]
        if bad: errors.append(f"{rel}: chips.{k} must be CIEL codes, not {bad}")
    if not all(isinstance(x, str) and x.strip() for x in ch.get("frequencies", [])): errors.append(f"{rel}: chips.frequencies must be the server's frequency names")
    for i, d in enumerate(ch.get("durations", [])):
        if not (isinstance(d.get("value"), (int, float)) and d["value"] > 0 and CIEL_CODE_RX.match(str(d.get("unit", "")))): errors.append(f"{rel}: chips.durations[{i}] needs value > 0 + unit CIEL code")
    # TASK-0089: the phone silently turns the large-count dose notice off on a bad value, so catch it here
    lc = g.get("large_count_notice")
    if lc is not None:
        if not isinstance(lc, dict): errors.append(f"{rel}: large_count_notice must be an object")
        else:
            m, forms = lc.get("max_per_dose"), lc.get("forms")
            if isinstance(m, bool) or not isinstance(m, (int, float)) or not 0 < m < float("inf"): errors.append(f"{rel}: large_count_notice.max_per_dose must be a number > 0")
            if not (isinstance(forms, list) and forms and all(isinstance(x, str) and x.strip() for x in forms)): errors.append(f"{rel}: large_count_notice.forms must list at least one form")
    sentences = g.get("order_sentences", [])
    # dose content is clinical: none may ship before sign-off
    if sentences and g.get("status") != "approved": errors.append(f"{rel}: order_sentences need clinical sign-off (status approved) before any is added")
    for i, x in enumerate(sentences):
        if not (x.get("drug") or x.get("concept")): errors.append(f"{rel}: order_sentences[{i}] needs drug or concept")
        if not (isinstance(x.get("dose"), (int, float)) and x["dose"] > 0): errors.append(f"{rel}: order_sentences[{i}] dose must be > 0")
        if not x.get("dose_unit") or not x.get("frequency"): errors.append(f"{rel}: order_sentences[{i}] needs dose_unit + frequency")

# ---- TASK-0040: lab catalog (labs/lab-catalog.json): unit-duplicate aliases + quick-order lab sets -> frontend config ----
LAB_UUID_RX = re.compile(r"^(\d+A+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$")

def live_concepts(uuids):
    """{uuid: {units, retired}} from the running OpenMRS (None for 404), or None when unreachable."""
    if os.environ.get("KB_OFFLINE"): return None
    base = os.environ.get("AGENTICMRS_URL", "http://localhost/openmrs").rstrip("/") + "/ws/rest/v1/concept/"
    auth = kb_auth()
    out = {}
    for u in uuids:
        req = urllib.request.Request(base + u + "?v=custom:(units,retired)", headers={"Authorization": "Basic " + auth, "Accept": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=5) as r: out[u] = json.loads(r.read() or b"{}")
        except urllib.error.HTTPError as e:
            if e.code == 404: out[u] = None; continue
            return None
        except (urllib.error.URLError, OSError, ValueError):
            return None
    return out

def check_lab_catalog(c):
    rel = "lab-catalog.json"
    if not c: return
    if not c.get("sources"): errors.append(f"{rel}: sources (citations) required")
    kept, hidden, refs = set(), {}, []
    def concept(x, where):
        u = (x or {}).get("uuid", "")
        if not LAB_UUID_RX.match(u): errors.append(f"{where}: bad concept uuid {u!r}"); return None
        if CIEL_RX.match(u) and x.get("ciel") is not None and ciel_uuid(x["ciel"]) != u: errors.append(f"{where}: uuid {u} does not match ciel {x['ciel']}")
        refs.append((u, x.get("units"), where)); return u
    for a in c.get("aliases", []):
        where = f"{rel}: aliases/{a.get('analyte')}"
        k = concept(a.get("keep"), where + " keep")
        if k: kept.add(k)
        if not a.get("hide"): errors.append(f"{where}: hide list empty")
        for h in a.get("hide", []):
            u = concept(h, where + " hide")
            if u in hidden: errors.append(f"{where}: {u} hidden twice")
            if u: hidden[u] = k
    for u in kept & set(hidden): errors.append(f"{rel}: {u} is both kept and hidden")
    ids = set()
    for st in c.get("sets", []):
        where = f"{rel}: sets/{st.get('id')}"
        if st.get("id") in ids or not re.fullmatch(r"[a-z][a-z0-9-]{1,40}", str(st.get("id"))): errors.append(f"{where}: id must be unique kebab-case")
        ids.add(st.get("id"))
        if not UUID_RX.match(str(st.get("uuid", ""))): errors.append(f"{where}: bad set uuid")
        if not st.get("name"): errors.append(f"{where}: name required")
        if not st.get("tests"): errors.append(f"{where}: tests required")
        for t in st.get("tests", []):
            u = concept(t, f"{where} {t.get('label')}")
            if not t.get("label"): errors.append(f"{where}: every test needs a label")
            if u in hidden: errors.append(f"{where}: {t.get('label')} uses hidden alias {u}; use {hidden[u]}")
        for d in st.get("derived", []):
            if d.get("from_uuid") not in {t.get("uuid") for t in st.get("tests", [])}: errors.append(f"{where}: derived {d.get('label')} from_uuid must be one of the set's tests")
        for m in st.get("missing", []):
            if not m.get("label") or not (m.get("loinc") or m.get("ciel")): errors.append(f"{where}: missing items need label + loinc or ciel")
    live = live_concepts(sorted({u for u, _, _ in refs}))
    if live is None:
        print("SKIP   lab catalog vs concepts: OpenMRS not reachable"); return
    for u, units, where in refs:
        have = live.get(u)
        if have is None: errors.append(f"{where}: concept {u} not in the running dictionary"); continue
        if have.get("retired"): warnings.append(f"{where}: concept {u} is retired")
        if units and (have.get("units") or "").strip().lower() != str(units).strip().lower():
            errors.append(f"{where}: units {units!r} but concept units {have.get('units')!r}")

def lab_catalog_config(c):
    """Served frontend config: labAliases {hiddenUuid: keptUuid}; labSets (status travels with them, the phone shows 'Draft')."""
    aliases = {h["uuid"]: a["keep"]["uuid"] for a in c.get("aliases", []) for h in a.get("hide", [])}
    sets = [{"id": s["id"], "uuid": s["uuid"], "name": s["name"], "status": c.get("status", "draft"),
             "tests": [{"uuid": t["uuid"], "label": t["label"], **({"panel": True} if t.get("panel") else {})} for t in s.get("tests", [])],
             "derived": [{"label": d["label"], "fromUuid": d["from_uuid"]} for d in s.get("derived", [])],
             "missing": [{"label": m["label"]} for m in s.get("missing", [])]} for s in c.get("sets", [])]
    return aliases, sets

# ---- TASK-0046 / ADR 0010: critical-result notification record (labs/critical-notification.json) -> frontend config ----
CRIT_NOTIFY_KEYS = {"group": "N/A", "person": "Text", "method": "Coded", "read_back": "Boolean", "note": "Text"}

def check_critical_notification(c):
    rel = "critical-notification.json"
    if not c: return
    if not c.get("sources"): errors.append(f"{rel}: sources (citations) required")
    known = initializer_concepts(c.get("concepts_file"))
    rec = c.get("record") or {}
    for k, dtype in CRIT_NOTIFY_KEYS.items():
        u = rec.get(k)
        row = known.get(u) if u else None
        if row is None: errors.append(f"{rel}: record.{k} {u!r} not in {c.get('concepts_file')}"); continue
        if row.get("Data type") != dtype: errors.append(f"{rel}: record.{k} {u} is {row.get('Data type')}, expected {dtype}")
    group = known.get(rec.get("group")) or {}
    members = set(filter(None, (group.get("Members") or "").split(";")))
    for k in CRIT_NOTIFY_KEYS:
        if k != "group" and rec.get(k) and rec[k] not in members: errors.append(f"{rel}: record.{k} is not a member of the group concept")
    answers = set(filter(None, ((known.get(rec.get("method")) or {}).get("Answers") or "").split(";")))
    ids = set()
    for m in c.get("methods", []):
        where = f"{rel}: methods/{m.get('id')}"
        if m.get("id") in ids or not re.fullmatch(r"[a-z][a-z0-9-]{1,40}", str(m.get("id"))): errors.append(f"{where}: id must be unique kebab-case")
        ids.add(m.get("id"))
        if m.get("uuid") not in answers: errors.append(f"{where}: uuid {m.get('uuid')!r} is not an answer of the method concept")
        if not m.get("label"): errors.append(f"{where}: label required")
        if not isinstance(m.get("verbal"), bool): errors.append(f"{where}: verbal must be true|false")
    if not c.get("methods"): errors.append(f"{rel}: methods required")
    if c.get("default_method") not in ids: errors.append(f"{rel}: default_method must be one of the method ids")
    if not isinstance(c.get("read_back_expected_for_verbal"), bool): errors.append(f"{rel}: read_back_expected_for_verbal must be true|false")

def critical_notification_config(c):
    """Served frontend config `criticalNotification` (status travels with it, the phone may show 'Draft')."""
    if not c: return {}
    rec = c.get("record", {})
    return {"status": c.get("status", "draft"), "groupConcept": rec.get("group"), "personConcept": rec.get("person"),
            "methodConcept": rec.get("method"), "readBackConcept": rec.get("read_back"), "noteConcept": rec.get("note"),
            "methods": [{"id": m["id"], "uuid": m["uuid"], "label": m["label"], "verbal": m["verbal"]} for m in c.get("methods", [])],
            "defaultMethod": c.get("default_method"), "readBackExpectedForVerbal": c.get("read_back_expected_for_verbal", True)}

# ---- TASK-0048 / ADR 0012: guardian relationship + guardian phone + guardian consent (clinical/guardian-consent.json) ----
GUARDIAN_KEYS = {"group": "N/A", "decision": "Coded", "scope": "Coded", "given_by": "Text", "verification": "Coded", "note": "Text"}
ID_KEBAB = re.compile(r"[a-z][a-z0-9-]{1,40}")

def check_guardian_consent(c):
    rel = "guardian-consent.json"
    if not c: return
    if not c.get("sources"): errors.append(f"{rel}: sources (citations) required")
    known = initializer_concepts(c.get("concepts_file"))
    rec = c.get("record") or {}
    for k, dtype in GUARDIAN_KEYS.items():
        row = known.get(rec.get(k) or "")
        if row is None: errors.append(f"{rel}: record.{k} {rec.get(k)!r} not in {c.get('concepts_file')}"); continue
        if row.get("Data type") != dtype: errors.append(f"{rel}: record.{k} {rec[k]} is {row.get('Data type')}, expected {dtype}")
    members = set(filter(None, ((known.get(rec.get("group") or "") or {}).get("Members") or "").split(";")))
    for k in GUARDIAN_KEYS:
        if k != "group" and rec.get(k) and rec[k] not in members: errors.append(f"{rel}: record.{k} is not a member of the group concept")
    def answers_of(k): return set(filter(None, ((known.get(rec.get(k) or "") or {}).get("Answers") or "").split(";")))
    for lst, q in (("decisions", "decision"), ("scopes", "scope"), ("verification_methods", "verification")):
        ids, ans = set(), answers_of(q)
        if not c.get(lst): errors.append(f"{rel}: {lst} required")
        for a in c.get(lst, []):
            where = f"{rel}: {lst}/{a.get('id')}"
            if a.get("id") in ids or not ID_KEBAB.fullmatch(str(a.get("id"))): errors.append(f"{where}: id must be unique kebab-case")
            ids.add(a.get("id"))
            if a.get("uuid") not in ans: errors.append(f"{where}: uuid {a.get('uuid')!r} is not an answer of the {q} concept")
            if not a.get("label"): errors.append(f"{where}: label required")
        if lst == "decisions" and "given" not in ids: errors.append(f"{rel}: decisions must include 'given'")
        if lst == "scopes":
            for a in c.get(lst, []):
                if not isinstance(a.get("dpdp_s9_exempt"), bool): errors.append(f"{rel}: scopes/{a.get('id')}: dpdp_s9_exempt must be true|false")
        if lst == "verification_methods" and c.get("default_verification") not in ids:
            errors.append(f"{rel}: default_verification must be one of the verification_methods ids")
    age = c.get("child_under_years")
    if not isinstance(age, int) or isinstance(age, bool) or not 1 <= age <= 21: errors.append(f"{rel}: child_under_years must be an integer 1..21")
    if not UUID_RX.match(str(c.get("phone_attribute_type", ""))): errors.append(f"{rel}: phone_attribute_type must be a uuid")
    types, ids = c.get("relationship_types") or [], set()
    if not types: errors.append(f"{rel}: relationship_types required")
    for t in types:
        where = f"{rel}: relationship_types/{t.get('id')}"
        if t.get("id") in ids or not ID_KEBAB.fullmatch(str(t.get("id"))): errors.append(f"{where}: id must be unique kebab-case")
        ids.add(t.get("id"))
        if not UUID_RX.match(str(t.get("uuid", ""))): errors.append(f"{where}: bad uuid {t.get('uuid')!r}")
        if t.get("guardian_side") not in ("A", "B"): errors.append(f"{where}: guardian_side must be A|B")
        if not t.get("label"): errors.append(f"{where}: label required")

def guardian_config(c):
    """Served frontend config `guardian` (status travels with it, the phone may show 'Draft')."""
    if not c: return {}
    rec = c.get("record", {})
    pick = lambda lst, *extra: [dict({"id": a["id"], "uuid": a["uuid"], "label": a["label"]}, **{k: a[k] for k in extra if k in a})
                                for a in c.get(lst, [])]
    return {"status": c.get("status", "draft"), "childUnderYears": c.get("child_under_years", 18),
            "relationshipTypes": [{"id": t["id"], "uuid": t["uuid"], "guardianSide": t["guardian_side"], "label": t["label"]}
                                  for t in c.get("relationship_types", [])],
            "phoneAttributeType": c.get("phone_attribute_type"),
            # SEC[P2|PHI-ACCESS|SEC-1192]: guardian consent is a draft record only: nothing enforces it (messages / sharing / AI paths do not check the latest 'withdrawn' or 'refused' decision), any user with Add Observations can record it, and no protected-child / restricted-guardian rule exists — enforce per scope and scope the writers before production
            "consent": {"groupConcept": rec.get("group"), "decisionConcept": rec.get("decision"), "scopeConcept": rec.get("scope"),
                        "givenByConcept": rec.get("given_by"), "verificationConcept": rec.get("verification"), "noteConcept": rec.get("note"),
                        "decisions": pick("decisions"), "scopes": pick("scopes", "dpdp_s9_exempt"),
                        "verificationMethods": pick("verification_methods"), "defaultVerification": c.get("default_verification")}}

# ---- TASK-0072 / ADR 0017: internal consult services + membership attribute + urgency labels (clinical/consult-services.json) ----
CONSULT_URGENCIES = ("ROUTINE", "URGENT", "EMERGENCY")  # fixed by the server (Consult.URGENCIES); only labels live in the KB
CONSULT_CONFIG_XML = os.path.join(REPO, "src", "backend-modules", "agenticmrs-episodes", "omod", "src", "main", "resources", "config.xml")
CONCEPT_DATATYPE = "org.openmrs.customdatatype.datatype.ConceptDatatype"

def gp_default(name, path=CONSULT_CONFIG_XML):
    """Default value of a module global property in config.xml (None if absent)."""
    try:
        text = open(path, encoding="utf-8").read()
    except OSError:
        return None
    m = re.search(r"<property>\s*" + re.escape(name) + r"\s*</property>\s*<defaultValue>(.*?)</defaultValue>", text, re.S)
    return m.group(1).strip() if m else None

def check_consult_services(c):
    rel = "consult-services.json"
    if not c: return
    if not c.get("sources"): errors.append(f"{rel}: sources (citations) required")
    known = initializer_concepts(c.get("concepts_file"))
    set_uuid = c.get("concept_set")
    row = known.get(set_uuid or "")
    if row is None: errors.append(f"{rel}: concept_set {set_uuid!r} not in {c.get('concepts_file')}"); row = {}
    elif row.get("Data class") != "ConvSet": errors.append(f"{rel}: concept_set must be Data class ConvSet")
    members = [m for m in (row.get("Members") or "").split(";") if m]
    ids, uuids, active = set(), set(), []
    if not c.get("services"): errors.append(f"{rel}: services required")
    for s in c.get("services", []):
        where = f"{rel}: services/{s.get('id')}"
        if s.get("id") in ids or not ID_KEBAB.fullmatch(str(s.get("id"))): errors.append(f"{where}: id must be unique kebab-case")
        ids.add(s.get("id"))
        u = str(s.get("uuid", ""))
        if not UUID_RX.match(u) or u in uuids: errors.append(f"{where}: bad or duplicate uuid {u!r}")
        uuids.add(u)
        if not s.get("label"): errors.append(f"{where}: label required")
        if not isinstance(s.get("active", True), bool): errors.append(f"{where}: active must be true|false")
        if s.get("snomed") is not None and not re.fullmatch(r"\d{6,18}", str(s["snomed"])): errors.append(f"{where}: snomed must be a SNOMED CT id")
        crow = known.get(u)
        if crow is None: errors.append(f"{where}: uuid not in {c.get('concepts_file')}"); continue
        retired = (crow.get("Void/Retire") or "").strip().lower() == "true"
        if retired == s.get("active", True): errors.append(f"{where}: active={s.get('active', True)} but the concept row Void/Retire={crow.get('Void/Retire')!r}")
        if s.get("active", True): active.append(u)
    if members != active: errors.append(f"{rel}: concept_set Members must be exactly the active services, in order")
    att = c.get("membership_attribute_type") or {}
    if not UUID_RX.match(str(att.get("uuid", ""))): errors.append(f"{rel}: membership_attribute_type.uuid must be a uuid")
    if not att.get("name"): errors.append(f"{rel}: membership_attribute_type.name required")
    mx = att.get("max", 10)
    if not isinstance(mx, int) or isinstance(mx, bool) or not 1 <= mx <= 50: errors.append(f"{rel}: membership_attribute_type.max must be 1..50")
    # the module's config.xml defaults must point at the same set and attribute type (else the services list is empty)
    for gp, want in (("agenticmrsepisodes.consult.serviceConceptSetUuid", set_uuid),
                     ("agenticmrsepisodes.consult.serviceAttributeTypeUuid", att.get("uuid"))):
        have = gp_default(gp)
        if have is not None and have != want: errors.append(f"{rel}: config.xml default of {gp} is {have!r}, the knowledgebase says {want!r}")
    urg = [u.get("id") for u in c.get("urgencies", [])]
    if tuple(urg) != CONSULT_URGENCIES: errors.append(f"{rel}: urgencies ids must be exactly {list(CONSULT_URGENCIES)} (server enum)")
    for u in c.get("urgencies", []):
        if not u.get("label"): errors.append(f"{rel}: urgencies/{u.get('id')}: label required")
    if c.get("default_urgency") not in urg: errors.append(f"{rel}: default_urgency must be one of the urgencies ids")

def consult_attribute_rows(c):
    """Initializer attributetypes row: the provider attribute type 'Consult service' (Concept datatype)."""
    att = (c or {}).get("membership_attribute_type")
    if not att: return []
    return [[att["uuid"], "", "Provider", att["name"], att.get("description", ""), 0, att.get("max", 10), CONCEPT_DATATYPE, "", "", ""]]

def consult_config(c):
    """Served frontend config `consult`: urgency labels (the services list comes from GET /agenticmrs/consult/services)."""
    if not c: return {}
    return {"status": c.get("status", "draft"),
            "urgencies": [{"id": u["id"], "label": u["label"]} for u in c.get("urgencies", [])],
            "defaultUrgency": c.get("default_urgency", "ROUTINE")}

# ---- TASK-0074 / TASK-0075, ADR 0018: medication administration rules (clinical/medication-administration.json) ----
MAR_GP = "agenticmrsepisodes.mar.config"
MAR_MODES = ("off", "ai_label", "optional", "required_for_high_alert")   # fixed by the server (MarConfig)
MAR_WINDOWS = ("time_critical", "more_often_than_q4h", "more_than_daily", "daily_or_less", "stat")
MAR_COUNTS = {"OD": 1, "HS": 1, "BD": 2, "TDS": 3, "QID": 4}               # doses per day of the named keys
MAR_CONCEPT_RX = re.compile(r"^(\d+A+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$")
HHMM = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")
MAR_STRIP = ("description", "sources")

def _mins(t): return int(t[:2]) * 60 + int(t[3:])

def _words_ok(v): return isinstance(v, list) and all(isinstance(w, str) and w.strip() and w == w.strip().lower() for w in v)

def check_medication_administration(c, cross=None):
    rel = "medication-administration.json"
    if not c: return
    if not c.get("sources"): errors.append(f"{rel}: sources (citations) required")
    try:
        import zoneinfo
        zoneinfo.ZoneInfo(str(c.get("timezone")))
    except Exception:  # noqa: BLE001
        errors.append(f"{rel}: timezone must be an IANA zone (e.g. Asia/Kolkata)")
    w = c.get("windows_minutes") or {}
    for k in MAR_WINDOWS:
        if not isinstance(w.get(k), int) or isinstance(w.get(k), bool) or w.get(k) <= 0: errors.append(f"{rel}: windows_minutes.{k} must be a whole number > 0")
    if all(isinstance(w.get(k), int) for k in MAR_WINDOWS):
        if not w["time_critical"] <= w["more_than_daily"] <= w["daily_or_less"]: errors.append(f"{rel}: windows must widen: time_critical <= more_than_daily <= daily_or_less (CMS 30/60/120)")
        if w["more_often_than_q4h"] > w["more_than_daily"]: errors.append(f"{rel}: more_often_than_q4h window must not be wider than more_than_daily")
    for k in ("due_soon_minutes", "late_entry_max_hours", "recorded_late_minutes", "undo_minutes", "own_correction_hours"):
        if not isinstance(c.get(k), int) or isinstance(c.get(k), bool) or c.get(k) <= 0: errors.append(f"{rel}: {k} must be a whole number > 0")
    if not isinstance(c.get("future_skew_minutes"), int) or not 0 <= c.get("future_skew_minutes") <= 10: errors.append(f"{rel}: future_skew_minutes must be 0..10")
    times = c.get("standard_times") or {}
    if not times: errors.append(f"{rel}: standard_times required")
    for k, v in times.items():
        if not isinstance(v, list) or not v or not all(isinstance(t, str) and HHMM.match(t) for t in v):
            errors.append(f"{rel}: standard_times.{k} must be a list of HH:MM"); continue
        if sorted(set(v)) != v: errors.append(f"{rel}: standard_times.{k} must be sorted with no repeats")
        m = re.fullmatch(r"q(\d+)h", k)
        if m:
            h = int(m.group(1))
            if 24 % h or len(v) != 24 // h: errors.append(f"{rel}: standard_times.{k} must have {24 // h if h and 24 % h == 0 else '24/h'} times")
            elif any((_mins(v[(i + 1) % len(v)]) - _mins(v[i])) % 1440 != h * 60 for i in range(len(v))): errors.append(f"{rel}: standard_times.{k} must be every {h} h")
        elif k in MAR_COUNTS and len(v) != MAR_COUNTS[k]: errors.append(f"{rel}: standard_times.{k} must have {MAR_COUNTS[k]} times")
    one = c.get("one_time_keys") or []
    if not _str_list(one): errors.append(f"{rel}: one_time_keys must be a list of keys")
    for name, key in (c.get("frequency_map") or {}).items():
        if name != name.strip().lower(): errors.append(f"{rel}: frequency_map key {name!r} must be lower-case")
        if key not in times and key not in one: errors.append(f"{rel}: frequency_map.{name} -> {key!r} is not a standard_times or one_time key")
    for fpd, key in (c.get("frequency_per_day_fallback") or {}).items():
        try: float(fpd)
        except ValueError: errors.append(f"{rel}: frequency_per_day_fallback key {fpd!r} must be a number")
        if key not in times: errors.append(f"{rel}: frequency_per_day_fallback.{fpd} -> {key!r} is not a standard_times key")
        elif key in MAR_COUNTS and float(fpd) != MAR_COUNTS[key]: errors.append(f"{rel}: frequency_per_day_fallback.{fpd} -> {key} has {MAR_COUNTS[key]} doses a day")
    if not HHMM.match(str(c.get("less_than_daily_time", ""))): errors.append(f"{rel}: less_than_daily_time must be HH:MM")
    routes = c.get("routes") or {}
    if "intravenous" not in routes: errors.append(f"{rel}: routes.intravenous required (IV <-> non-IV route change is a hard stop)")
    for g, us in routes.items():
        if not isinstance(us, list) or not us or not all(MAR_CONCEPT_RX.match(str(u)) for u in us): errors.append(f"{rel}: routes.{g} must be a list of concept uuids")
    for sec in ("time_critical", "high_alert"):
        s = c.get(sec) or {}
        if not isinstance(s.get("drug_concepts"), list) or not all(MAR_CONCEPT_RX.match(str(u)) for u in s.get("drug_concepts", [])): errors.append(f"{rel}: {sec}.drug_concepts must be a list of concept uuids")
        if not s.get("classes"): errors.append(f"{rel}: {sec}.classes required")
        for k in s.get("classes", []):
            if not k.get("name") or not _words_ok(k.get("words")) or not k.get("words"): errors.append(f"{rel}: {sec}.classes {k.get('name')!r}: name + lower-case words required")
            for r in k.get("routes", []) or []:
                if r not in routes: errors.append(f"{rel}: {sec}.classes {k.get('name')!r}: unknown route group {r!r}")
    tc = (c.get("time_critical") or {}).get("more_often_than_hours")
    if not isinstance(tc, (int, float)) or isinstance(tc, bool) or tc <= 0: errors.append(f"{rel}: time_critical.more_often_than_hours must be > 0 (CMS / ISMP: 4)")
    pd = c.get("paediatric") or {}
    if not isinstance(pd.get("age_years_below"), int) or not 1 <= pd.get("age_years_below") <= 21: errors.append(f"{rel}: paediatric.age_years_below must be 1..21")
    if not MAR_CONCEPT_RX.match(str(pd.get("weight_concept", ""))): errors.append(f"{rel}: paediatric.weight_concept must be a concept uuid")
    wd = pd.get("weight_max_age_days") or {}
    for k in ("under_1_year", "default"):
        if not isinstance(wd.get(k), int) or wd.get(k) <= 0: errors.append(f"{rel}: paediatric.weight_max_age_days.{k} must be > 0")
    sc = c.get("second_check") or {}
    if tuple(sc.get("modes") or ()) != MAR_MODES: errors.append(f"{rel}: second_check.modes must be exactly {list(MAR_MODES)} (server)")
    if sc.get("mode") not in MAR_MODES: errors.append(f"{rel}: second_check.mode must be one of {list(MAR_MODES)}")
    lc = c.get("label_check") or {}
    for k in ("extracted_max_chars", "field_max_chars"):
        if not isinstance(lc.get(k), int) or lc.get(k) <= 0: errors.append(f"{rel}: label_check.{k} must be > 0")
    for k in ("filler_words", "salt_words"):
        if not _words_ok(lc.get(k)): errors.append(f"{rel}: label_check.{k} must be lower-case words")
    sv = lc.get("spelling_variants")
    if not isinstance(sv, dict) or not all(isinstance(k, str) and isinstance(v, str) and k == k.strip().lower() and v == v.strip().lower() and k != v for k, v in sv.items()):
        errors.append(f"{rel}: label_check.spelling_variants must map lower-case words to a different lower-case word")
    elif any(v in sv for v in sv.values()): errors.append(f"{rel}: label_check.spelling_variants targets must not be variants themselves")
    for k in ("form_groups", "route_groups"):
        if not isinstance(lc.get(k), list) or not all(_words_ok(g) and g for g in lc.get(k, [])): errors.append(f"{rel}: label_check.{k} must be lists of lower-case words")
    if gp_default(MAR_GP) is None: errors.append(f"{rel}: config.xml declares no global property {MAR_GP}")

def mar_gp_value(c, cross):
    """The JSON the module reads (global property agenticmrsepisodes.mar.config): this file minus description /
    sources, plus the active allergy classes of allergy-cross-reactivity.json (single source for both)."""
    v = {k: x for k, x in c.items() if k not in MAR_STRIP}
    v["allergy_classes"] = [{"name": k["name"], "aliases": k.get("aliases", []), "members": k.get("members", [])}
                            for k in (cross or {}).get("classes", []) if k.get("active", True)]
    return json.dumps(v, separators=(",", ":"), ensure_ascii=False, sort_keys=True)

def mar_gp_xml(c, cross):
    from xml.sax.saxutils import escape
    return ("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n"
            "<!-- Generated by knowledgebase/sync/kb_sync.py from knowledgebase/clinical/medication-administration.json (+ allergy-cross-reactivity.json).\n"
            "     Do not edit; change the knowledgebase and run make kb-sync. MPL 2.0 + Healthcare Disclaimer (LICENSE). -->\n"
            "<config>\n  <globalProperties>\n    <globalProperty>\n"
            f"      <property>{MAR_GP}</property>\n"
            f"      <value>{escape(mar_gp_value(c, cross))}</value>\n"
            f"      <description>MAR rules (TASK-0074, ADR 0018), status {escape(str(c.get('status')))} version {escape(str(c.get('version')))}; generated by kb-sync</description>\n"
            "    </globalProperty>\n  </globalProperties>\n</config>\n")

# ---- TASK-0077 / ADR 0019: credentialing types + alert thresholds + reference mail template (credentialing/*.json) ----
CRED_GP = "agenticmrsepisodes.credentialing.config"
CRED_STATUSES = ("active", "pending", "expired", "suspended", "revoked")                     # fixed by the server
CRED_SCHEDULES = ("2", "2N", "3", "3N", "4", "5")                                           # 21 CFR 1308 / DEA forms
CRED_APP_STATUSES = ("draft", "submitted", "in_review", "approved", "denied", "withdrawn")
CRED_REF_STATUSES = ("not_requested", "requested", "received", "declined")
CRED_ENUMS = {"number_check": ("none", "dea", "npi"), "jurisdiction": ("required", "optional", "none"),
              "expires": ("required", "optional", "none"), "provider_summary": (None, "licence", "npi"),
              "market": ("US", "IN", "ANY")}
CRED_MIMES = ("application/pdf", "image/jpeg", "image/png")                                  # magic-byte checked by the server
CRED_MAX_BYTES = 10 * 1024 * 1024                                                            # server hard cap
CRED_PLACEHOLDERS = {"provider", "referee", "organisation", "reply_to", "sender"}
CRED_ID = re.compile(r"^[a-z][a-z0-9_]{1,49}$")
CRED_STRIP = ("description", "sources")
# Provider attribute keys the server writes from a saved licence / NPI record (attribute-types.json, approved 2026-12-03)
CRED_ATTRS = ("license_number", "license_authority", "license_expiry", "credential_status", "verified_on", "npi")

def _ids_ok(rel, what, items):
    ids = [x.get("id") for x in items or []]
    if not items: errors.append(f"{rel}: {what} required")
    for i in ids:
        if not isinstance(i, str) or not CRED_ID.match(i): errors.append(f"{rel}: {what} id {i!r} must be lower_snake_case")
    if len(set(ids)) != len(ids): errors.append(f"{rel}: {what} ids must be unique")
    for x in items or []:
        if not isinstance(x.get("label"), str) or not x.get("label").strip(): errors.append(f"{rel}: {what} {x.get('id')!r} needs a label")

def check_credentialing(t, a, att):
    rel, rel_a = "credential-types.json", "alerts.json"
    if t:
        if not t.get("sources"): errors.append(f"{rel}: sources (citations) required")
        for k, fixed in (("statuses", CRED_STATUSES), ("dea_schedules", CRED_SCHEDULES),
                         ("application_statuses", CRED_APP_STATUSES), ("reference_statuses", CRED_REF_STATUSES)):
            if tuple(t.get(k) or ()) != fixed: errors.append(f"{rel}: {k} must be exactly {list(fixed)} (server)")
        _ids_ok(rel, "types", t.get("types"))
        _ids_ok(rel, "verification_methods", t.get("verification_methods"))
        _ids_ok(rel, "application_kinds", t.get("application_kinds"))
        for x in t.get("types") or []:
            for k, allowed in CRED_ENUMS.items():
                if x.get(k) not in allowed: errors.append(f"{rel}: type {x.get('id')!r} {k} must be one of {list(allowed)}")
            for k in ("number_required", "schedules"):
                if not isinstance(x.get(k), bool): errors.append(f"{rel}: type {x.get('id')!r} {k} must be true or false")
            if x.get("number_check") in ("dea", "npi") and x.get("number_required") is not True: errors.append(f"{rel}: type {x.get('id')!r}: a checked number must be required")
            if x.get("schedules") and x.get("number_check") == "npi": errors.append(f"{rel}: type {x.get('id')!r}: NPI has no schedules")
        if sum(1 for x in t.get("types") or [] if x.get("provider_summary") == "npi") > 1: errors.append(f"{rel}: at most one type may have provider_summary npi")
        if not any(x.get("provider_summary") == "licence" for x in t.get("types") or []): errors.append(f"{rel}: at least one type needs provider_summary licence")
        m = t.get("recredentialing_months")
        if not isinstance(m, int) or isinstance(m, bool) or not 1 <= m <= 36: errors.append(f"{rel}: recredentialing_months must be 1..36 (NCQA: at least every 36 months)")
        lim = t.get("limits") or {}
        for k, hi in (("number_max", 64), ("text_max", 255), ("notes_max", 2048), ("phone_max", 50)):
            if not isinstance(lim.get(k), int) or isinstance(lim.get(k), bool) or not 1 <= lim.get(k) <= hi: errors.append(f"{rel}: limits.{k} must be 1..{hi} (column size)")
        d = t.get("documents") or {}
        if not isinstance(d.get("max_bytes"), int) or isinstance(d.get("max_bytes"), bool) or not 1 <= d.get("max_bytes") <= CRED_MAX_BYTES: errors.append(f"{rel}: documents.max_bytes must be 1..{CRED_MAX_BYTES} (server cap 10 MB)")
        mt = d.get("mime_types")
        if not isinstance(mt, list) or not mt or any(x not in CRED_MIMES for x in mt) or len(set(mt)) != len(mt): errors.append(f"{rel}: documents.mime_types must be a non-empty subset of {list(CRED_MIMES)}")
    if a:
        th = a.get("thresholds_days")
        if not isinstance(th, list) or not th or not all(isinstance(x, int) and not isinstance(x, bool) and 1 <= x <= 730 for x in th):
            errors.append(f"{rel_a}: thresholds_days must be whole days 1..730")
        elif sorted(set(th), reverse=True) != th: errors.append(f"{rel_a}: thresholds_days must be largest first with no repeats")
        if not isinstance(a.get("include_expired"), bool): errors.append(f"{rel_a}: include_expired must be true or false")
        lb = a.get("expired_lookback_days")
        if not isinstance(lb, int) or isinstance(lb, bool) or not 1 <= lb <= 3650: errors.append(f"{rel_a}: expired_lookback_days must be 1..3650")
        rr = a.get("reference_request") or {}
        for k, hi in (("subject", 200), ("body", 4000)):
            v = rr.get(k)
            if not isinstance(v, str) or not v.strip() or len(v) > hi: errors.append(f"{rel_a}: reference_request.{k} must be text of 1..{hi} characters"); continue
            bad = set(re.findall(r"\{([^{}]*)\}", v)) - CRED_PLACEHOLDERS
            if bad: errors.append(f"{rel_a}: reference_request.{k} unknown placeholders {sorted(bad)} (allowed {sorted(CRED_PLACEHOLDERS)})")
            if k == "subject" and ("\n" in v or "\r" in v): errors.append(f"{rel_a}: reference_request.subject must be one line")
    keys = {x.get("key"): x.get("uuid") for x in (att or {}).get("types", [])}
    for k in CRED_ATTRS:
        if not keys.get(k): errors.append(f"attribute-types.json: credentialing needs the Provider attribute type {k!r}")
    if gp_default(CRED_GP) is None: errors.append(f"{rel}: config.xml declares no global property {CRED_GP}")

def cred_gp_value(t, a, att):
    """The JSON the module reads (global property agenticmrsepisodes.credentialing.config): both files minus
    description / sources, plus the Provider attribute type uuids the server writes (attribute-types.json)."""
    keys = {x["key"]: x["uuid"] for x in (att or {}).get("types", []) if x.get("key") in CRED_ATTRS}
    v = {"types": {k: x for k, x in t.items() if k not in CRED_STRIP},
         "alerts": {k: x for k, x in a.items() if k not in CRED_STRIP},
         "provider_attributes": keys}
    return json.dumps(v, separators=(",", ":"), ensure_ascii=False, sort_keys=True)

def cred_gp_xml(t, a, att):
    from xml.sax.saxutils import escape
    return ("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n"
            "<!-- Generated by knowledgebase/sync/kb_sync.py from knowledgebase/credentialing/credential-types.json + alerts.json (+ attribute-types.json uuids).\n"
            "     Do not edit; change the knowledgebase and run make kb-sync. MPL 2.0 + Healthcare Disclaimer (LICENSE). -->\n"
            "<config>\n  <globalProperties>\n    <globalProperty>\n"
            f"      <property>{CRED_GP}</property>\n"
            f"      <value>{escape(cred_gp_value(t, a, att))}</value>\n"
            f"      <description>Credentialing types, alerts and reference template (TASK-0077, ADR 0019), status {escape(str(t.get('status')))}/{escape(str(a.get('status')))} version {escape(str(t.get('version')))}/{escape(str(a.get('version')))}; generated by kb-sync</description>\n"
            "    </globalProperty>\n  </globalProperties>\n</config>\n")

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
    # TASK-0062: the personas come from ui/<persona>.json (one per file); `btn` below = catalogue + those personas
    personas = load_personas()
    check_personas(btn, personas, proposed_ids())
    btn = dict(btn, personas=personas)
    # TASK-0060: readable view docs/design/button-catalogue.md (written by kb-sync below; a drifted page is a warning)
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import gen_button_catalogue as btn_doc  # noqa: E402
    try:
        btn_current = btn_doc.is_current(btn)
    except Exception as e:  # noqa: BLE001
        btn_current = True; errors.append(f"buttons.json: cannot render docs/design/button-catalogue.md ({e!r})")
    if check_only and not btn_current: warnings.append("buttons.json: docs/design/button-catalogue.md is out of date (run make kb-sync)")
    check_growth(load("clinical/growth-who.json"))
    check_immunizations(load("clinical/immunization-schedule.json"))
    check_order_defaults(load("clinical/order-defaults.json"))
    check_lab_units(labs)
    cat = load("labs/lab-catalog.json")
    check_lab_catalog(cat)
    crit_notify = load("labs/critical-notification.json")
    check_critical_notification(crit_notify)
    guardian = load("clinical/guardian-consent.json")
    check_guardian_consent(guardian)
    consult = load("clinical/consult-services.json")
    check_consult_services(consult)
    mar = load("clinical/medication-administration.json")
    cross = load("clinical/allergy-cross-reactivity.json")
    check_medication_administration(mar, cross)
    cred_types = load("credentialing/credential-types.json"); cred_alerts = load("credentialing/alerts.json")
    check_credentialing(cred_types, cred_alerts, att)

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
    # BUG-0081: billing-module stock modes to retire (uuid must not also be a knowledgebase mode; need_uuid rejects dups)
    rs = pm.get("retire_stock", {})
    for m in rs.get("modes", []): need_uuid("payment-modes.json retire_stock", m, seen)
    if rs.get("modes") and rs.get("status") not in ("draft", "approved"): errors.append("payment-modes.json: retire_stock.status must be draft|approved")
    if rs.get("status") == "draft": warnings.append(f"payment-modes.json: retire_stock is draft ({len(rs.get('modes', []))} stock modes retired; needs billing sign-off, BUG-0081)")

    for r in labs.get("ranges", []):
        need_uuid("reference-ranges.json", r, seen)
        # TASK-0043: a row is keyed by `ciel` (CIEL concept) OR `concept_uuid` (local concept, e.g. urine ACR), never both;
        # per-row `status` (draft|approved, absent = the file's) -- draft rows are validated but NOT synced to OpenMRS.
        if ("ciel" in r) == ("concept_uuid" in r): errors.append(f"reference-ranges.json: {r.get('test')} needs exactly one of ciel / concept_uuid")
        elif "ciel" in r and not (isinstance(r["ciel"], int) and r["ciel"] > 0): errors.append(f"reference-ranges.json: {r.get('test')} ciel must be a CIEL number")
        elif "concept_uuid" in r and not LAB_UUID_RX.match(str(r["concept_uuid"])): errors.append(f"reference-ranges.json: {r.get('test')} bad concept_uuid {r['concept_uuid']!r}")
        if r.get("status", labs.get("status")) not in ("draft", "approved"): errors.append(f"reference-ranges.json: {r.get('test')} status must be draft|approved")
        if r.get("status") == "draft": warnings.append(f"reference-ranges.json: {r.get('test')} is draft (not synced; needs clinical sign-off)")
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
        [[m["uuid"], "" if m.get("active", True) else "true", m["name"], ""] for m in pm["modes"]] +
        # BUG-0081: retire (never delete) the billing module's stock modes; Initializer skips fill on retire, so idempotent
        # SEC[P3|PAYMENT|SEC-1221]: retire_stock rows are synced (and applied by kb-reload / kb-watch) while retire_stock.status is "draft". Draft lab ranges are held back (synced_ranges), but this billing-config change goes live with only a kb-check warning and no sign-off. Hold draft retire_stock rows back like draft ranges (same class as SEC-0012) (owner: knowledgebase)
        [[m["uuid"], "true", m["name"], ""] for m in pm.get("retire_stock", {}).get("modes", [])])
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
    for r in synced_ranges(labs):
        # SEC[P3|INPUT|SEC-0016]: Criteria is evaluated server-side as a Velocity expression; only the validated sex (M|F) may be interpolated — never free-text KB fields (template injection)
        crit = "$patient.getAge() >= 18" + (f' && $patient.getGender() == "{r["sex"]}"' if r.get("sex") else "")
        label = f"AgenticMRS adult {r['test']}" + (f" ({r['sex']})" if r.get("sex") else "")
        lab_rows.append([r["uuid"], range_concept(r), label, num(r["absolute"][0]), num(r["critical"][0]), num(r["normal"][0]),
                         num(r["normal"][1]), num(r["critical"][1]), num(r["absolute"][1]), crit])
    files["conceptreferencerange/agenticmrs-adult-labs.csv"] = csv_text(
        ["Uuid", "Concept Numeric uuid", "Label", "Absolute low", "Critical low", "Normal low", "Normal high", "Critical high", "Absolute high", "Criteria"], lab_rows)
    # provider credential attribute types
    files["attributetypes/agenticmrs-provider-credentials.csv"] = csv_text(
        ["Uuid", "Void/Retire", "Entity name", "Name", "Description", "Min occurs", "Max occurs", "Datatype classname", "Datatype config", "Preferred handler classname", "Handler config"],
        [[t["uuid"], "", "Provider", t["name"], t.get("description", ""), t.get("min", 0), t.get("max", 1), DATATYPES[t["datatype"]], "", "", ""] for t in att["types"]])
    # TASK-0072: provider attribute type "Consult service" (service membership; ADR 0017)
    files["attributetypes/agenticmrs-consult-services.csv"] = csv_text(
        ["Uuid", "Void/Retire", "Entity name", "Name", "Description", "Min occurs", "Max occurs", "Datatype classname", "Datatype config", "Preferred handler classname", "Handler config"],
        consult_attribute_rows(consult))
    # TASK-0074: MAR rules -> global property agenticmrsepisodes.mar.config (Initializer globalproperties domain)
    files["globalproperties/agenticmrs-mar.xml"] = mar_gp_xml(mar, cross)
    # TASK-0077: credentialing -> global property agenticmrsepisodes.credentialing.config (Initializer globalproperties domain)
    files["globalproperties/agenticmrs-credentialing.xml"] = cred_gp_xml(cred_types, cred_alerts, att)

    # frontend (O3 config): currency + brand. Served at /openmrs/spa/agenticmrs-config.json
    fe = {"@openmrs/esm-billing-app": {"defaultCurrency": cur},
          "@openmrs/esm-styleguide": {"logo": {"src": "/openmrs/spa/agenticmrs-logo.svg", "alt": "AgenticMRS"}},
          "@openmrs/esm-login-app": {"logo": {"src": "/openmrs/spa/agenticmrs-logo.svg", "alt": "AgenticMRS"}},
          # Vitals+ field set (TASK-0024): served live, an admin edit + make kb-sync needs no frontend rebuild
          "@agenticmrs/esm-agenticmrs-ui": {"flowsheet": flowsheet_config(fs), "buttons": buttons_config(btn),
                                             # TASK-0040: unit-duplicate lab concepts to hide + quick-order lab sets
                                             "labAliases": lab_catalog_config(cat)[0], "labSets": lab_catalog_config(cat)[1],
                                             # TASK-0046 / ADR 0010: critical-result notification record (obs group concepts + methods)
                                             "criticalNotification": critical_notification_config(crit_notify),
                                             # TASK-0048 / ADR 0012: guardian relationship types, guardian phone attribute, consent record
                                             "guardian": guardian_config(guardian),
                                             # TASK-0072 / ADR 0017: consult urgency labels (services come from the REST list)
                                             "consult": consult_config(consult)}}
    files["frontend/agenticmrs-config.json"] = json.dumps(fe, indent=2) + "\n"

    for rel, text in files.items():
        path = os.path.join(OUT, os.path.dirname(rel), os.path.basename(rel))
        os.makedirs(os.path.dirname(path), exist_ok=True)
        old = open(path, encoding="utf-8").read() if os.path.exists(path) else None
        if old != text:
            open(path, "w", encoding="utf-8").write(text); print("wrote  ", os.path.relpath(path, KB))
        else:
            print("same   ", os.path.relpath(path, KB))
    print(("wrote  " if btn_doc.write(btn) else "same   "), os.path.relpath(btn_doc.OUT, KB))
    print(f"kb-sync: {len(services)} services x {sum(1 for m in pm['modes'] if m.get('active', True))} payment modes @ {rate} {cur}/unit, "
          f"{len(lab_rows)} lab ranges, {len(att['types'])} credential fields, "
          f"{sum(len(g['fields']) for g in flowsheet_config(fs)['groups'])} flowsheet fields, "
          f"{len(btn.get('buttons', []))} buttons x {len(btn.get('personas', []))} personas "
          f"(+ {len(btn.get('catalogue', []))} catalogued without a switch, {len(btn.get('nav', []))} navigation)")
    return 0

if __name__ == "__main__":
    sys.exit(main("--check" in sys.argv))
