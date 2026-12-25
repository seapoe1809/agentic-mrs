#!/usr/bin/env python3
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""ui-tester VERIFY46 fixtures (SYNTHETIC; cleanup = verify43_data.py cleanup <run> v46-<tag>).
usage: python3 -I tests/e2e/tools/verify46_data.py <tag> <run dir>  -> v46-<tag>.json
  NL / NH: a visit + episode each; the spec writes a mid-level note on the phone (supervisor = doctor, provider_id LOWER than the
      author / supervisor = X, a synthetic doctor whose provider_id is HIGHER). RL / RH: the same notes over REST, providers posted
      in the other order. NM: a doctor's plain note, a note with only a Supervising provider, a note with two Clinicians.
  C500 / C1: nurse requests (500 / 1 Tablet of Amoxicillin 500mg) to doctor; M500 / M1: the same to midlevel."""
import datetime, json, os, sys, uuid
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import verify43_data as d  # noqa: E402

tag, run = sys.argv[1], sys.argv[2]
d.WORDS = 'VERIFY46 ui-tester (synthetic)'
T = tag.upper()
reg = d.Reg(run, f'v46-{tag}')
prov = {l: d.provider_of(l) for l in ('doctor', 'nurse', 'midlevel')}
fx = {'prov': prov}
X = d.staff(reg, f'Supervisor-FortySix{T}', f'AMRS-V46X-{T}', f'test-v46-x-{tag}', 'Organizational: Doctor')
fx['X'] = {k: X[k] for k in ('provider', 'name', 'login')}
ids = {r[1]: int(r[0]) for r in d.v.sql("select provider_id, uuid from provider where uuid in ('%s')" % "','".join([*prov.values(), X['provider']]))}
fx['provider_id'] = {'doctor': ids[prov['doctor']], 'midlevel': ids[prov['midlevel']], 'X': ids[X['provider']]}
assert ids[prov['doctor']] < ids[prov['midlevel']] < ids[X['provider']]
_, progs = d.call('GET', 'program?v=custom:(uuid,name)&limit=50')
EP = next(p['uuid'] for p in progs['results'] if p['name'] == 'Episode of care')
for k in ('NL', 'NH', 'RL', 'RH', 'NM', 'C500', 'C1', 'M500', 'M1', 'V1', 'V2'):
    pid, _ = d.patient(reg, f'Zzvkfortysix{k}{T}')
    fx[k] = {'uuid': pid, 'visit': d.visit(reg, pid), 'name': f'Ivo Zzvkfortysix{k}{T}'}
for k in ('NL', 'NH', 'NM'):  # voided with the patient
    c, e = d.call('POST', 'programenrollment', {'patient': fx[k]['uuid'], 'program': EP, 'dateEnrolled': d.ts(d.now() - datetime.timedelta(days=20)),
                                                'dateCompleted': d.ts(d.now() - datetime.timedelta(days=10))})
    d.v.must(c, e, 'episode')


def note(k, who, provs, words):
    c, e = d.encounter(reg, who, fx[k]['uuid'], fx[k]['visit'], provs, et=d.ET_NOTE, when=d.now() - datetime.timedelta(minutes=5),
                       obs=[{'concept': d.NOTE_TEXT, 'value': words, 'person': fx[k]['uuid'], 'obsDatetime': d.ts(d.now() - datetime.timedelta(minutes=5))}])
    return e['uuid'] if c in (200, 201) else f'FAILED {c} {d.code_of(e)} {str(e)[:200]}'


M, S = (prov['midlevel'], d.CLIN), d.SUP_ROLE
fx['RL']['note'] = note('RL', 'midlevel', [(prov['doctor'], S), M], 'REST note, supervisor lower id, sent first (synthetic)')
fx['RH']['note'] = note('RH', 'midlevel', [M, (X['provider'], S)], 'REST note, supervisor higher id (synthetic)')
fx['NM']['plain'] = note('NM', 'doctor', [(prov['doctor'], d.CLIN)], 'Plain doctor note (synthetic)')
fx['NM']['onlySup'] = note('NM', 'nurse', [(prov['doctor'], S)], 'Only a supervising provider (synthetic)')
fx['NM']['two'] = note('NM', 'nurse', [(prov['doctor'], d.CLIN), (prov['nurse'], d.CLIN)], 'Two clinicians (synthetic)')


def pend(k, cos, dose):
    o = d.drug(fx[k]['uuid'], prov['nurse'], 'amox', 'BUG-0397 cosign', freq=d.v.BD)
    o.update(dose=dose, quantity=dose * 10)
    o.pop('uuid')
    pu = str(uuid.uuid4())
    c, po = d.call('POST', 'agenticmrs/pendingorder', {'uuid': pu, 'cosigner': prov[cos], 'note': d.WORDS, 'basket': {
        'patient': fx[k]['uuid'], 'encounterType': d.v.ET_ORDER, 'visit': fx[k]['visit'], 'location': d.LOC(),
        'encounterProviders': [{'provider': prov['nurse'], 'encounterRole': d.CLIN}], 'obs': [], 'orders': [o]}}, who='nurse')
    if c in (200, 201):
        reg.add('pending', pu)
        return pu
    return f'FAILED {c} {d.code_of(po)} {str(po)[:200]}'


for k, cos, dose in (('C500', 'doctor', 500), ('C1', 'doctor', 1), ('M500', 'midlevel', 500), ('M1', 'midlevel', 1), ('V1', 'doctor', 1), ('V2', 'doctor', 1)):
    fx[k]['pending'] = pend(k, cos, dose)
for k in ('V1', 'V2'):  # numeric id: the stock admin page (Restore Patient)
    fx[k]['id'] = int(d.v.sql(f"select person_id from person where uuid = '{fx[k]['uuid']}'")[0][0])
json.dump(fx, open(os.path.join(run, f'v46-{tag}.json'), 'w'), indent=1)
print(json.dumps(fx, indent=1))
