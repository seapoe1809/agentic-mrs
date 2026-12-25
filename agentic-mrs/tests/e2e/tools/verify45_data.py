#!/usr/bin/env python3
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""ui-tester VERIFY45 fixture for BUG-0397 (SYNTHETIC; cleanup = verify43_data.py cleanup <run> dose-<tag>).
usage: python3 -I tests/e2e/tools/verify45_data.py <tag> <run dir>  -> dose-<tag>.json
  N: patient without orders or allergies (new orders); R: an active "Amoxicillin 500mg, 500 Tablet" order by doctor (renew /
  change dose); C: a nurse request for the same, waiting for `doctor` to cosign."""
import datetime, json, os, sys, uuid
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import verify43_data as d  # noqa: E402

tag, run = sys.argv[1], sys.argv[2]
d.WORDS = 'VERIFY45 ui-tester (synthetic)'
reg = d.Reg(run, f'dose-{tag}')
prov = {l: d.provider_of(l) for l in ('doctor', 'nurse')}
fx = {}


def order(pid, who):
    o = d.drug(pid, prov[who], 'amox', 'BUG-0397 dose = strength', freq=d.v.BD)
    o.update(dose=500, quantity=5000)
    return o


for k in 'NRC':
    pid, ident = d.patient(reg, f'Zzvkfortyfive{k}{tag.upper()}')
    fx[k] = {'uuid': pid, 'visit': d.visit(reg, pid)}
c, e = d.encounter(reg, 'doctor', fx['R']['uuid'], fx['R']['visit'], [(prov['doctor'], d.CLIN)], [order(fx['R']['uuid'], 'doctor')],
                   when=d.now() - datetime.timedelta(hours=1))
d.v.must(c, e, 'order')
fx['R']['order'] = e['orders'][0]['uuid']
o = order(fx['C']['uuid'], 'nurse')
o.pop('uuid')
pu = str(uuid.uuid4())
c, po = d.call('POST', 'agenticmrs/pendingorder', {'uuid': pu, 'cosigner': prov['doctor'], 'note': d.WORDS, 'basket': {
    'patient': fx['C']['uuid'], 'encounterType': d.v.ET_ORDER, 'visit': fx['C']['visit'], 'location': d.LOC(),
    'encounterProviders': [{'provider': prov['nurse'], 'encounterRole': d.CLIN}], 'obs': [], 'orders': [o]}}, who='nurse')
d.v.must(c, po, 'pending')
reg.add('pending', pu)
fx['C']['pending'] = pu
json.dump(fx, open(os.path.join(run, f'dose-{tag}.json'), 'w'), indent=1)
print(json.dumps(fx))
