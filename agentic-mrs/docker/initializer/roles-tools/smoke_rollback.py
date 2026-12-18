# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""TASK-0057 rollback smoke: the 3 S1 paths from the ui-tester re-run (BUG-0110/0111/0112), as REST probes per persona.

usage: python3 -I smoke_rollback.py <persona password file (.personas.local)> <results.jsonl>
1. persona-frontdesk starts a visit (POST /visit)            -> expect 201 (BUG-0110)
2. admin adds an encounter to it; persona-labtech saves a result into that existing encounter
   (POST /encounter/{enc} with obs, the lab "Save results" call)  -> expect 200 (BUG-0112)
3. persona-nurse ends the visit (POST /visit/{v} stopDatetime)    -> expect 200 (BUG-0111)
4. TASK-0058 endpoints unauthenticated -> 401; session privilege counts per persona.
Everything created is voided at the end (admin). Synthea patients only. HTTP via the gateway container.
"""
import datetime, json, subprocess, sys

GW, BASE = 'agenticmrs-gateway-1', 'http://localhost/openmrs/ws/rest/v1/'
# SEC[P2|SECRETS|SEC-0007]: dev-default admin credentials used for the local dev stack only (same as Makefile); read from a secret store before any shared use
ADMIN = 'admin:Admin123'
pw = json.load(open(sys.argv[1]))['password']
out = open(sys.argv[2], 'a')
now = datetime.datetime.now(datetime.timezone.utc)
ts = lambda d: d.strftime('%Y-%m-%dT%H:%M:%S.000+0000')


def call(method, path, body=None, auth=ADMIN):
    cmd = ['docker', 'exec', '-i', GW, 'curl', '-s', '-X', method, '-H', 'Content-Type: application/json',
           '-w', '\n%{http_code}']
    if auth:
        cmd += ['-K', '-']  # credentials on stdin config, not on the command line
    if body is not None:
        cmd += ['--data-binary', json.dumps(body)]  # synthetic data only, no secrets
    cmd.append(BASE + path)
    stdin = f'user = "{auth}"\n' if auth else ''
    r = subprocess.run(cmd, input=stdin.encode(), capture_output=True, check=True).stdout.decode()
    text, _, code = r.rpartition('\n')
    try:
        data = json.loads(text) if text.strip() else None
    except ValueError:
        data = text[:300]
    return int(code), data


def rec(step, persona, code, expect, extra=None):
    row = {'ts': datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='seconds'), 'step': step,
           'persona': persona, 'status': code, 'expect': expect, 'pass': code == expect}
    if extra:
        row.update(extra)
    out.write(json.dumps(row) + '\n'); out.flush()
    print(('PASS ' if row['pass'] else 'FAIL ') + json.dumps(row))
    return row['pass']


P = lambda name: f'persona-{name}:{pw}'
ok = True
# setup lookups (admin)
_, vt = call('GET', 'visittype?v=default')
visit_type = vt['results'][0]['uuid']
_, locs = call('GET', 'location?tag=Visit%20Location&v=default')
location = locs['results'][0]['uuid']
_, et = call('GET', 'encountertype?v=default')
enc_type = next((e['uuid'] for e in et['results'] if 'lab' in e['display'].lower()), et['results'][0]['uuid'])
concept = None
for c in ('21AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', '5089AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'):
    code, d = call('GET', 'concept/' + c)
    if code == 200:
        concept = c; break
_, pts = call('GET', 'patient?q=Ma&limit=20&v=default')
patient = None
for p in pts['results']:
    _, v = call('GET', f"visit?patient={p['uuid']}&includeInactive=false&v=default")
    if not v['results']:
        patient = p['uuid']; break
print('setup', json.dumps({'visitType': visit_type, 'location': location, 'encounterType': enc_type,
                           'concept': concept, 'patient': patient}))
created = {}
try:
    code, v = call('POST', 'visit', {'patient': patient, 'visitType': visit_type, 'location': location,
                                     'startDatetime': ts(now - datetime.timedelta(minutes=10))}, P('frontdesk'))
    ok &= rec('frontdesk start visit (BUG-0110)', 'frontdesk', code, 201)
    if code != 201:
        code, v = call('POST', 'visit', {'patient': patient, 'visitType': visit_type, 'location': location,
                                         'startDatetime': ts(now - datetime.timedelta(minutes=10))})
    created['visit'] = v['uuid']
    code, e = call('POST', 'encounter', {'patient': patient, 'encounterType': enc_type, 'location': location,
                                         'visit': v['uuid'], 'encounterDatetime': ts(now - datetime.timedelta(minutes=5))})
    created['encounter'] = e['uuid']
    code, d = call('POST', 'encounter/' + e['uuid'], {'obs': [{'concept': concept, 'value': 12.5, 'person': patient,
                                                               'obsDatetime': ts(now - datetime.timedelta(minutes=4))}]},
                   P('labtech'))
    ok &= rec('labtech save result into existing encounter (BUG-0112)', 'labtech', code, 200,
              None if code == 200 else {'body': str(d)[:300]})
    code, d = call('POST', 'visit/' + v['uuid'], {'stopDatetime': ts(now - datetime.timedelta(minutes=1))}, P('nurse'))
    ok &= rec('nurse end visit (BUG-0111)', 'nurse', code, 200, None if code == 200 else {'body': str(d)[:300]})
    for path in ('agenticmrs/me/userproperty', 'agenticmrs/me/npub'):
        code, _ = call('POST', path, {}, None)
        ok &= rec('TASK-0058 unauth ' + path, 'none', code, 401)
    for name in ('physician', 'nurse', 'therapist', 'frontdesk', 'cashier', 'labtech', 'pharmacist', 'clinicadmin'):
        code, s = call('GET', 'session?v=custom:(user:(roles:(display),privileges:(display)))', None, P(name))
        u = (s or {}).get('user') or {}
        rec('session ' + name, name, code, 200, {'roles': [r['display'] for r in u.get('roles') or []],
                                                 'privileges': len(u.get('privileges') or [])})
finally:
    if 'encounter' in created:
        print('void encounter', call('DELETE', 'encounter/' + created['encounter'] + '?reason=setup%20smoke')[0])
    if 'visit' in created:
        print('void visit', call('DELETE', 'visit/' + created['visit'] + '?reason=setup%20smoke')[0])
print('RESULT', 'OK' if ok else 'FAIL')
sys.exit(0 if ok else 1)
