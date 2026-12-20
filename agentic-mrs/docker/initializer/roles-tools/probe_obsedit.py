# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""TASK-0074 live probe: stock obs edits through the episodes guards (SupervisorGuard + MarGuard advice).

usage: python3 -I probe_obsedit.py <persona password file (.personas.local)> obs|enc [login ...]
  obs: POST /obs/{uuid} {"value": ...}                       (core voids the obs and saves a replacement)
  enc: POST /encounter/{uuid} {"obs": [{"uuid", "value"}]}   (obs edit nested in an encounter update)
Default logins: nurse doctor admin clerk (obs), nurse doctor admin lab_tech (enc).
One visit (admin); per login: admin makes a Visit Note with one free-text obs on a Synthea patient (no active visit), the login
edits the text, then the obs rows of that encounter are read back from the DB (voided, value). Expectation for
nurse / doctor / admin: 200 (stock core behaviour, as on episodes 1.6.1 for POST /obs). Cleanup (admin): encounters and
visits voided. Generated data only; credentials go to curl on stdin, never in argv.
"""
import datetime, json, subprocess, sys

GW, DB = 'agenticmrs-gateway-1', 'agenticmrs-db-1'
REST = 'http://localhost/openmrs/ws/rest/v1/'
# SEC[P2|SECRETS|SEC-0007]: dev-default admin credentials used for the local dev stack only (same as Makefile); read from a secret store before any shared use
ADMIN = 'admin:Admin123'
pw = json.load(open(sys.argv[1]))['password']
MODE = sys.argv[2]
LOGINS = sys.argv[3:] or (['nurse', 'doctor', 'admin', 'clerk'] if MODE == 'obs' else ['nurse', 'doctor', 'admin', 'lab_tech'])
ET_NOTE = 'd7151f82-c1f3-4152-a605-2f9ea7414a79'
ROLE_CLINICIAN = '240b26f9-dd88-4172-823d-4a8bfeb7841f'
TEXT_CONCEPT = '162169AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
TAG = 'TASK-0074 probe_obsedit (synthetic)'
RUN = datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ')
ts = lambda d: d.strftime('%Y-%m-%dT%H:%M:%S.000+0000')
now = lambda: datetime.datetime.now(datetime.timezone.utc)
A = lambda login: ADMIN if login == 'admin' else f'{login}:{pw}'


def call(method, url, body=None, auth=ADMIN):
    args = ['docker', 'exec', '-i', GW, 'curl', '-s', '-K', '-', '-X', method, '-w', '\n%{http_code}', '-H', 'Accept: application/json']
    cfg = f'user = "{auth}"\n'
    if body is not None:
        args += ['-H', 'Content-Type: application/json']
        cfg += 'data-binary = "' + json.dumps(body).replace('\\', '\\\\').replace('"', '\\"') + '"\n'
    r = subprocess.run(args + [REST + url], input=cfg.encode(), capture_output=True, check=True).stdout.decode()
    text, _, code = r.rpartition('\n')
    try:
        return int(code), (json.loads(text) if text.strip() else None)
    except ValueError:
        return int(code), text[:300]


def sql(q):
    r = subprocess.run(['docker', 'exec', '-i', DB, 'sh', '-c', 'mysql -uroot -p"${MYSQL_ROOT_PASSWORD:-openmrs}" openmrs -N -B'],
                       input=q.encode(), capture_output=True)
    return [line.split('\t') for line in r.stdout.decode().splitlines() if line.strip()]


def msg(d):
    if isinstance(d, dict) and isinstance(d.get('error'), dict):
        e = d['error']
        g = e.get('globalErrors') or []
        return (g[0].get('code') + ': ' + (g[0].get('message') or '')) if g else (e.get('message') or '')[:200]
    return ''


def uuid_ok(x):
    return all(ch in '0123456789abcdef-' for ch in x)


_, vt = call('GET', 'visittype?v=custom:(uuid,display)')
VISIT_TYPE = next((x['uuid'] for x in vt['results'] if x['display'] == 'Facility Visit'), vt['results'][0]['uuid'])
_, locs = call('GET', 'location?tag=Visit%20Location&v=custom:(uuid)&limit=1')
LOCATION = locs['results'][0]['uuid']
_, s = call('GET', 'session?v=custom:(currentProvider:(uuid))', auth=A('doctor'))
PROVIDER = s['currentProvider']['uuid']
PAT = sql("select pe.uuid from patient p join person pe on pe.person_id = p.patient_id where p.voided = 0 and pe.voided = 0 "
          "and pe.dead = 0 and timestampdiff(YEAR, pe.birthdate, now()) >= 30 and not exists (select 1 from visit v where "
          "v.patient_id = p.patient_id and v.voided = 0 and v.date_stopped is null) order by p.patient_id limit 1")[0][0]
print('setup', json.dumps({'run': RUN, 'mode': MODE, 'patient': PAT, 'location': LOCATION}))
created = {'encounter': [], 'visit': []}
results = []
try:
    c, v = call('POST', 'visit', {'patient': PAT, 'visitType': VISIT_TYPE, 'location': LOCATION, 'startDatetime': ts(now() - datetime.timedelta(hours=1))})
    if c != 201:
        raise SystemExit(f'visit {c} {msg(v)}')
    created['visit'].append(v['uuid'])
    for login in LOGINS:
        c, e = call('POST', 'encounter', {'patient': PAT, 'encounterType': ET_NOTE, 'visit': v['uuid'], 'location': LOCATION,
                                          'encounterDatetime': ts(now() - datetime.timedelta(minutes=5)),
                                          'encounterProviders': [{'provider': PROVIDER, 'encounterRole': ROLE_CLINICIAN}],
                                          'obs': [{'concept': TEXT_CONCEPT, 'value': f'probe note {login} ({TAG})'}]})
        if c != 201:
            raise SystemExit(f'encounter {c} {msg(e)}')
        created['encounter'].append(e['uuid'])
        ob = e['obs'][0]['uuid']
        new = f'probe note {login} edited ({TAG})'
        if MODE == 'obs':
            c, d = call('POST', f'obs/{ob}', {'value': new}, auth=A(login))
            what = 'POST /obs/{uuid} value'
        else:
            c, d = call('POST', f"encounter/{e['uuid']}", {'obs': [{'uuid': ob, 'value': new}]}, auth=A(login))
            what = 'POST /encounter/{uuid} obs edit'
        rows = sql("select o.voided, substring_index(o.value_text, ' (', 1) from obs o join encounter en on en.encounter_id = o.encounter_id "
                   f"where en.uuid = '{e['uuid']}' order by o.obs_id")
        stored = any(r[0] == '0' and r[1].endswith('edited') for r in rows) and any(r[0] == '1' for r in rows)
        results.append({'run': RUN, 'mode': MODE, 'login': login, 'status': c, 'error': msg(d), 'rows': rows, 'edit_stored': stored})
        print(f"{login:8} {what} -> {c} {('[' + msg(d)[:160] + ']') if msg(d) else ''}")
        print(f"         rows (voided, value): {rows}  edit stored (old voided + new row): {stored}")
finally:
    print('--- cleanup (admin)')
    for e in created['encounter']:
        print('  encounter', e, call('DELETE', f'encounter/{e}?reason=TASK-0074%20probe%20cleanup')[0])
    for v in created['visit']:
        print('  visit', v, call('DELETE', f'visit/{v}?reason=TASK-0074%20probe%20cleanup')[0])
    ids = ','.join("'%s'" % x for x in created['encounter'] if uuid_ok(x)) or 'null'
    vids = ','.join("'%s'" % x for x in created['visit'] if uuid_ok(x)) or 'null'
    left = sql(f"select (select count(*) from encounter where voided = 0 and uuid in ({ids})), (select count(*) from visit where voided = 0 and uuid in ({vids}))")
    print('left (encounters, visits):', left[0] if left else '?')
print('JSON', json.dumps(results))
