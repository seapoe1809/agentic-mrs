#!/usr/bin/env python3
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""Verify the running OpenMRS matches the knowledgebase (via REST).

Checks: payment modes, billable services, prices (= units x rate), lab concepts exist / are numeric / units match,
provider attribute types, providers, persona role names (TASK-0062: knowledgebase/ui/<persona>.json `roles`). Exit 1 on mismatch; unit mismatches are reported for human review.
"""
import json, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from load_providers import api, KB  # noqa: E402
from kb_sync import UNIT_WAIVERS  # noqa: E402  (BUG-0003: one waiver list for kb-check and kb-verify)

def kb(rel): return json.load(open(os.path.join(KB, rel), encoding="utf-8"))

def main():
    bad, notes = [], []
    rates = kb("billing/unit-rates.json"); cur = rates["active_currency"]; rate = rates["rates"][cur]["per_unit"]
    services = kb("billing/work-units.json")["codes"] + kb("billing/modifiers.json")["modifiers"]
    pm = kb("billing/payment-modes.json")
    for m in pm["modes"]:
        if not api("GET", f"/billing/paymentMode/{m['uuid']}", allow_404=True): bad.append(f"payment mode missing: {m['name']}")
    # BUG-0081: the ACTIVE payment modes must be exactly the knowledgebase's active modes (no stock duplicates)
    want = {m["uuid"]: m["name"] for m in pm["modes"] if m.get("active", True)}
    live = {m["uuid"]: m.get("name") for m in (api("GET", "/billing/paymentMode?v=custom:(uuid,name,retired)") or {}).get("results", [])
            if not m.get("retired")}
    for u in sorted(set(live) - set(want)): bad.append(f"payment mode active but not in knowledgebase: {live[u]} {u} (add to retire_stock)")
    for u in sorted(set(want) - set(live)): bad.append(f"knowledgebase payment mode not active: {want[u]} {u}")
    for s in services:
        if not s.get("active", True): continue
        svc = api("GET", f"/billing/billableService/{s['uuid']}?v=full", allow_404=True)
        if not svc: bad.append(f"billable service missing: {s['code']}"); continue
        want = round(s["units"] * rate, 2)
        prices = {round(float(p.get("price", 0)), 2) for p in svc.get("servicePrices", [])}
        if prices != {want}: bad.append(f"{s['code']}: prices {sorted(prices)} != {want} ({s['units']} u x {rate} {cur})")
    labs = kb("labs/reference-ranges.json")
    for r in labs["ranges"]:
        # TASK-0043: draft rows are not synced (nothing to verify); local concepts are keyed by concept_uuid
        if r.get("status", labs.get("status")) == "draft": continue
        if not r.get("ciel"):
            c = api("GET", f"/concept/{r['concept_uuid']}?v=full", allow_404=True)
            if not c: bad.append(f"lab concept {r['concept_uuid']} ({r['test']}) not in dictionary"); continue
            if (c.get("units") or "").strip().lower() != r["units"].strip().lower(): bad.append(f"UNITS {r['concept_uuid']} {r['test']}: knowledgebase '{r['units']}' vs OpenMRS '{c.get('units')}'")
            continue
        c = api("GET", f"/concept/{r['ciel']}{'A' * (36 - len(str(r['ciel'])))}?v=full", allow_404=True)
        if not c: bad.append(f"lab concept CIEL:{r['ciel']} ({r['test']}) not in dictionary"); continue
        if c.get("datatype", {}).get("display") != "Numeric": bad.append(f"CIEL:{r['ciel']} is not numeric"); continue
        # BUG-0003: case-insensitive units check; a real mismatch fails unless waived pending a human decision
        if (c.get("units") or "").strip().lower() != r["units"].strip().lower():
            msg = f"UNITS CIEL:{r['ciel']} {r['test']}: knowledgebase '{r['units']}' vs OpenMRS '{c.get('units')}'"
            if r["ciel"] in UNIT_WAIVERS: notes.append(f"{msg} -- WAIVED: {UNIT_WAIVERS[r['ciel']]}")
            else: bad.append(msg + " (fix the concept or the knowledgebase; human sign-off)")
    # TASK-0024: every flowsheet concept (fields, unit options, choice answers, score totals/groups) is in the dictionary
    fs = kb("clinical/flowsheet-fields.json"); refs = set()
    for g in fs.get("groups", []):
        refs.add(g.get("groupConcept"))
        for f in g.get("fields", []):
            refs |= {f.get("concept")} | {o.get("concept") for o in f.get("unitOptions", [])}
            if f.get("type") == "choice": refs |= {o.get("value") for o in f.get("options", [])}
        for s in g.get("scores", []): refs |= {s.get("totalConcept"), s.get("groupConcept")}
    for u in sorted(r for r in refs if r):
        if not api("GET", f"/concept/{u}?v=custom:(uuid)", allow_404=True): bad.append(f"flowsheet concept missing: {u} (restart backend so Initializer loads docker/initializer/concepts)")
    for t in kb("credentialing/attribute-types.json")["types"]:
        if not api("GET", f"/providerattributetype/{t['uuid']}", allow_404=True): bad.append(f"provider attribute type missing: {t['name']}")
    for p in kb("credentialing/providers.json")["providers"]:
        # SEC[P4|INPUT|SEC-0015]: identifier interpolated into query string without urlencode (load_providers.py encodes it) — encode
        hits = [x for x in api("GET", f"/provider?q={p['identifier']}")["results"] if p["identifier"] in x.get("display", "")]
        if not hits: notes.append(f"provider not loaded yet: {p['identifier']} (run make seed)")
    # TASK-0062: persona roles are existing role names; a persona none of whose roles exists matches nobody (FAIL), an
    # intended role not created yet (e.g. Organizational: Pharmacist until cycle 2) is a NOTE
    from gen_button_catalogue import persona_file_names  # noqa: E402
    live_roles = {r.get("display") for r in (api("GET", "/role?v=custom:(display)&limit=100") or {}).get("results", [])}
    for f in persona_file_names():
        pr = kb(f"ui/{f}")
        have = [r for r in pr.get("roles", []) if r in live_roles]
        if not have: bad.append(f"persona {pr.get('id')}: none of its roles exist on the server {pr.get('roles')}")
        for r in pr.get("roles", []):
            if r not in live_roles: notes.append(f"persona {pr.get('id')}: role {r!r} not on the server yet (matches via {have})")
    for n in notes: print("NOTE", n)
    for b in bad: print("FAIL", b, file=sys.stderr)
    print(f"kb-verify: {len(services)} services @ {rate} {cur}/unit, {len(bad)} failures, {len(notes)} notes")
    return 1 if bad else 0

if __name__ == "__main__":
    sys.exit(main())
