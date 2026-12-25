# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""Episodes 1.8.2 live check (d) of the TASK-0077 deploy notes (SEC-1594): a fhir2 DELETE of a MAR dose Encounter or of
its Outcome Observation is refused with 400 (or 403 by privilege) and an OperationOutcome text that names no HAPI code,
no Java class and no org.openmrs package; the dose rows stay identical. SYNTHETIC (Synthea) patients only.

Live-safe: it makes its own visit, order encounter and one dose (the smoke_v12 / smoke_v13 helpers), and the smoke_v12
cleanup voids all of it. Nothing else is written. No patient merge / void (that is smoke_v14, clone only).
usage: python3 smoke_182_fhir.py <persona password file (.personas.local)> <results.jsonl>
"""
import os, sys

_here = os.path.dirname(os.path.abspath(__file__))
exec(compile(open(os.path.join(_here, 'smoke_v12.py')).read().split('\ntry:\n')[0], os.path.join(_here, 'smoke_v12.py'), 'exec'))
_v13 = open(os.path.join(_here, 'smoke_v13.py')).read()
_v13 = _v13.split("\nTAG = 'SEC-1531 smoke_v13 (synthetic)'\n")[1].split('\nSNAPS = {}\n')[0]
exec(compile(_v13, os.path.join(_here, 'smoke_v13.py'), 'exec'))
TAG = 'TASK-0077 1.8.2 smoke_182_fhir (synthetic)'
INTERNALS = ('HAPI-', 'org.openmrs', 'org.hibernate', 'java.', 'Exception', 'ca.uhn', '.java:')

SNAPS = {}
try:
    VIS = visit_for(PAT, T_VISIT)
    O, orders = {}, []
    O['acet'], o = drug_order('acet', PAT, Q1H, words='every hour, acet'); orders.append(o)
    c, e = encounter(PAT, VIS, ET_ORDER, T_ORDER, orders=orders)
    if c != 201:
        raise SystemExit(f'order encounter failed {c} {short(e)}')
    FROM, TO = T0 - H(3), T0 + H(3)
    c, Du = due('nurse', PAT, FROM, TO)
    c, d, D = dose('nurse', PAT, VIS, O['acet'], now() - MIN(1), given(slot(Du, O['acet'], 'now')))
    rec('nurse', 'setup', 'fresh dose D (ACET) = 201', c, 201, d)
    if c != 201:
        raise SystemExit('no dose D')
    SNAPS['D'] = Snap(D)
    outcome = sql(f"select o.uuid from obs o join concept c on c.concept_id = o.concept_id where c.uuid = '{P}101' "
                  f"and o.encounter_id = {SNAPS['D'].e}")[0][0]
    for who, path in (('admin', f'Encounter/{D}'), ('admin', f'Observation/{outcome}'), ('doctor', f'Encounter/{D}')):
        s0 = SNAPS['D'].read()
        c, d = call('DELETE', path, auth=A(who), base=FHIR)
        t = text(d)
        leaks = [w for w in INTERNALS if w in t]
        oo = isinstance(d, dict) and d.get('resourceType') == 'OperationOutcome'
        print(f'      {who} DELETE {path.split("/")[0]}: {c} OperationOutcome={oo} leaks={leaks} text={t[:300]}')
        unchanged = SNAPS['D'].read() == s0
        expect = (400,) if who == 'admin' else (400, 403)
        rec(who, 'd', f'fhir2 DELETE {path.split("/")[0]} of dose D = {"/".join(map(str, expect))} OperationOutcome, no internals, D unchanged',
            c, expect, d, (oo and not leaks and unchanged, f'OperationOutcome={oo} leaks={leaks} D changed={SNAPS["D"].diff()}'))
    rec('admin', 'final', 'D rows identical to the first snapshot', 200, 200, None, (SNAPS['D'].diff() == [], f"D {SNAPS['D'].diff()}"))
finally:
    left = cleanup()
clean = left == ['0', '0', '0', '0']
print(f"RESULT {'OK' if ok and clean else 'FAIL'} {sum(r['pass'] for r in results)}/{len(results)}, cleanup {'clean' if clean else left}")
