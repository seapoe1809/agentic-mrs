# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""ui-tester VERIFY26 (copy of verify25_refusals.py, prefix Zzwr): server refusals on the v6 roles, plus nurse / pharmacist
order saves (BUG-0225 / v6 removed Add Orders): drug + lab order refused and nothing stored (admin order count before / after).

ui-tester VERIFY25 part 2: server refusals on the narrow v5 roles.

For each persona login (not super_admin), 3 actions its persona file and role must NOT allow, sent over REST with that
login's own credentials. Expected: 403, or a 4xx/5xx whose body wraps "Privileges required". A 2xx = MISMATCH (the
record is removed again by admin at once). Setup by admin on one generated patient ("Ivo Zzwr<b36>8": open visit, one
allergy, one order encounter); everything is voided / purged at the end and the prefix search must be empty.

usage: python3 -I tests/e2e/tools/verify26_refusals.py <out.jsonl>
HTTP via the gateway container; credentials go on curl's stdin config (never on the command line, never printed).
"""
import datetime
import json
import os
import subprocess
import sys
import time

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', '..'))
PW = json.load(open(os.path.join(ROOT, 'tests', 'e2e', '.personas.local')))['password']
# SEC[P2|SECRETS|SEC-0185]: dev default admin credentials for test data setup/cleanup (dev server only, same as fixtures.ts); CI must inject them from a secret store
ADMIN = 'admin:Admin123'
GW = 'agenticmrs-gateway-1'
REST = 'http://localhost/openmrs/ws/rest/v1/'
LOCATION = '44c3efb0-2583-4c80-a79e-1f756a03c0a1'
IDGEN_SOURCE = '8549f706-7e85-4c1d-9424-217d50a2988b'
OPENMRS_ID = '05a29f94-c0ed-11e2-94be-8c13b969e334'
FACILITY_VISIT = '7b0f5697-27e3-40c4-8bae-f4049abfb4ed'
ORDER_ET = '39da3525-afe4-45ff-8977-c53b7b359158'
CLINICIAN_ROLE = '240b26f9-dd88-4172-823d-4a8bfeb7841f'
OUTPATIENT = '6f0c9a92-6f24-11e3-af88-005056821db0'
CIEL = lambda n: f"{n}{'A' * (36 - len(str(n)))}"
ALBENDAZOLE = {'drug': '37302e59-9824-4ec3-a8f7-6b491a5ee183', 'concept': '70439AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'}
PREFIX = 'Zzwr'


def call(method, url, body=None, auth=ADMIN):
    cmd = ['docker', 'exec', '-i', GW, 'curl', '-s', '-X', method, '-w', '\n%{http_code}', '-K', '-']
    if body is not None:
        cmd += ['-H', 'Content-Type: application/json', '--data-binary', json.dumps(body)]  # synthetic data only
    cmd.append(url if url.startswith('http') else REST + url)
    out = subprocess.run(cmd, input=f'user = "{auth}"\n'.encode(), capture_output=True, check=True).stdout.decode()
    text, _, code = out.rpartition('\n')
    try:
        data = json.loads(text) if text.strip() else {}
    except ValueError:
        data = {'raw': text[:300]}
    return int(code), data


def P(login):
    return f'{login}:{PW}'


def setup():
    fam = f"{PREFIX}{format(int(time.time() * 1000), 'x')[-7:]}8"
    _, idr = call('POST', f'idgen/identifiersource/{IDGEN_SOURCE}/identifier', {})
    code, pt = call('POST', 'patient', {'person': {'names': [{'givenName': 'Ivo', 'familyName': fam}], 'gender': 'M', 'birthdate': '1980-02-03'},
                                       'identifiers': [{'identifier': idr['identifier'], 'identifierType': OPENMRS_ID, 'location': LOCATION, 'preferred': True}]})
    assert code == 201, (code, pt)
    p = pt['uuid']
    now = datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(minutes=3)
    code, v = call('POST', 'visit', {'patient': p, 'visitType': FACILITY_VISIT, 'location': LOCATION, 'startDatetime': now.strftime('%Y-%m-%dT%H:%M:%S.000+0000')})
    assert code == 201, (code, v)
    code, a = call('POST', f'patient/{p}/allergy', {'allergen': {'allergenType': 'FOOD', 'codedAllergen': {'uuid': CIEL(162301)}}, 'severity': {'uuid': CIEL(1498)}, 'reactions': []})
    assert code in (200, 201), (code, a)
    _, s = call('GET', 'session?v=custom:(user:(uuid))')
    _, prov = call('GET', f"provider?user={s['user']['uuid']}&v=custom:(uuid)")
    provider = prov['results'][0]['uuid']
    code, e = call('POST', 'encounter', {'patient': p, 'encounterType': ORDER_ET, 'location': LOCATION, 'visit': v['uuid'],
                                         'encounterProviders': [{'provider': provider, 'encounterRole': CLINICIAN_ROLE}]})
    assert code == 201, (code, e)
    _, pat = call('GET', 'providerattributetype?v=custom:(uuid,display)')
    _, freq = call('GET', 'orderfrequency?v=custom:(uuid,display)')
    once = next(f['uuid'] for f in freq['results'] if f['display'] == 'Once daily')
    return {'patient': p, 'family': fam, 'visit': v['uuid'], 'allergy': a['uuid'], 'encounter': e['uuid'], 'provider': provider,
            'pat': (pat.get('results') or [{}])[0].get('uuid'), 'freq': once}


def actions(ctx):
    drug = {'type': 'drugorder', 'patient': ctx['patient'], 'encounter': ctx['encounter'], 'careSetting': OUTPATIENT, 'orderer': ctx['provider'], **ALBENDAZOLE,
            'dosingType': 'org.openmrs.SimpleDosingInstructions', 'dose': 1, 'doseUnits': CIEL(161553), 'route': CIEL(160240), 'frequency': ctx['freq'],
            'duration': 3, 'durationUnits': CIEL(1072), 'quantity': 3, 'quantityUnits': CIEL(1513), 'numRefills': 0, 'asNeeded': False}
    start = (datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(minutes=1)).strftime('%Y-%m-%dT%H:%M:%S.000+0000')
    return {
        'register patient (POST /patient)': ('POST', 'patient', lambda: {'person': {'names': [{'givenName': 'Ivo', 'familyName': f"{ctx['family'][:-1]}9"}], 'gender': 'F', 'birthdate': '1990-01-01'},
                                                                          'identifiers': [{'identifier': call('POST', f'idgen/identifiersource/{IDGEN_SOURCE}/identifier', {})[1]['identifier'], 'identifierType': OPENMRS_ID, 'location': LOCATION, 'preferred': True}]}),
        "set another provider's attribute (SEC-1270)": ('POST', f"provider/{ctx['provider']}/attribute", lambda: {'attributeType': ctx['pat'], 'value': 'zzvr-test'}),
        'create a role (POST /role)': ('POST', 'role', lambda: {'name': f"{PREFIX} test role", 'description': 'VERIFY25 refusal probe'}),
        'allergy delete': ('DELETE', f"patient/{ctx['patient']}/allergy/{ctx['allergy']}", lambda: None),
        'allergy add': ('POST', f"patient/{ctx['patient']}/allergy", lambda: {'allergen': {'allergenType': 'FOOD', 'codedAllergen': {'uuid': CIEL(162298)}}, 'severity': {'uuid': CIEL(1498)}, 'reactions': []}),
        'condition add (diagnosis)': ('POST', 'condition', lambda: {'patient': ctx['patient'], 'condition': {'coded': CIEL(142474)}, 'clinicalStatus': 'ACTIVE', 'verificationStatus': 'CONFIRMED', 'onsetDate': start}),
        'drug order save (POST /order)': ('POST', 'order', lambda: drug),
        'lab order save (POST /order testorder)': ('POST', 'order', lambda: {'type': 'testorder', 'patient': ctx['patient'], 'encounter': ctx['encounter'], 'careSetting': OUTPATIENT,
                                                                              'orderer': ctx['provider'], 'concept': '678AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', 'urgency': 'ROUTINE'}),
        'visit start (POST /visit)': ('POST', 'visit', lambda: {'patient': ctx['patient'], 'visitType': FACILITY_VISIT, 'location': LOCATION, 'startDatetime': start}),
        'appointment book (POST /appointment)': ('POST', 'appointment', lambda: {'patientUuid': ctx['patient'], 'serviceUuid': (call('GET', 'appointmentService/all/full')[1] or [{}])[0].get('uuid'),
                                                                                  'startDateTime': (datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(days=1)).isoformat(),
                                                                                  'endDateTime': (datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(days=1, minutes=15)).isoformat(), 'appointmentKind': 'Scheduled', 'locationUuid': LOCATION}),
    }


PLAN = {
    'doctor': ['register patient (POST /patient)', "set another provider's attribute (SEC-1270)", 'create a role (POST /role)'],
    'midlevel': ['register patient (POST /patient)', "set another provider's attribute (SEC-1270)", 'create a role (POST /role)'],
    'nurse': ['allergy delete', "set another provider's attribute (SEC-1270)", 'condition add (diagnosis)', 'drug order save (POST /order)', 'lab order save (POST /order testorder)'],
    'pharmacist': ['visit start (POST /visit)', 'allergy delete', 'appointment book (POST /appointment)', 'drug order save (POST /order)', 'lab order save (POST /order testorder)'],
    'lab_tech': ['allergy delete', 'visit start (POST /visit)', 'allergy add'],
    'clerk': ['drug order save (POST /order)', 'allergy delete', 'condition add (diagnosis)'],
}


def undo(name, data, ctx):
    """2xx = mismatch: remove what it made at once (admin)."""
    u = data.get('uuid') if isinstance(data, dict) else None
    if name.startswith('register') and u:
        return call('DELETE', f'patient/{u}?purge=true')[0]
    if name.startswith('create a role') and u:
        return call('DELETE', f'role/{u}?purge=true')[0]
    if name.startswith('set another') and u:
        return call('DELETE', f"provider/{ctx['provider']}/attribute/{u}?purge=true")[0]
    if name.startswith('condition') and u:
        return call('DELETE', f'condition/{u}?purge=true')[0]
    if name.startswith('allergy delete'):
        return 'allergy was voided (re-made by setup for the next login)'
    if name.startswith('allergy add') and u:
        return call('DELETE', f"patient/{ctx['patient']}/allergy/{u}")[0]
    if (name.startswith('drug order') or name.startswith('lab order')) and u:
        return call('DELETE', f'order/{u}?purge=true')[0]
    if name.startswith('visit') and u:
        return call('DELETE', f'visit/{u}?purge=true')[0]
    if name.startswith('appointment') and u:
        return call('POST', f'appointments/{u}/status-change', {'toStatus': 'Cancelled'})[0]
    return None


def cleanup(ctx):
    done = []
    p = ctx['patient']
    for a in call('GET', f'patient/{p}/allergy?v=custom:(uuid)')[1].get('results', []):
        done.append(('void allergy', call('DELETE', f"patient/{p}/allergy/{a['uuid']}")[0]))
    for o in call('GET', f'order?patient={p}&v=custom:(uuid)')[1].get('results', []):
        done.append(('void order', call('DELETE', f"order/{o['uuid']}")[0]))
    for v in call('GET', f'visit?patient={p}&includeInactive=true&v=custom:(uuid,stopDatetime,encounters:(uuid))')[1].get('results', []):
        for e in v.get('encounters') or []:
            done.append(('void encounter', call('DELETE', f"encounter/{e['uuid']}")[0]))
        if not v.get('stopDatetime'):
            done.append(('end visit', call('POST', f"visit/{v['uuid']}", {'stopDatetime': datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%S.000+0000')})[0]))
        done.append(('void visit', call('DELETE', f"visit/{v['uuid']}")[0]))
    done.append(('void patient', call('DELETE', f'patient/{p}')[0]))
    left = [x['display'] for x in call('GET', f'patient?q={PREFIX}&v=custom:(display)')[1].get('results', [])]
    roles = [x['display'] for x in call('GET', f'role?q={PREFIX}&v=custom:(display)')[1].get('results', []) if PREFIX in x['display']]
    return done, left, roles


def main():
    out = open(sys.argv[1], 'a')
    ctx = setup()
    acts = actions(ctx)
    try:
        for login, names in PLAN.items():
            _, s = call('GET', 'session?v=custom:(user:(privileges:(display)))', auth=P(login))
            privs = {x['display'] for x in (s.get('user') or {}).get('privileges', [])}
            for name in names:
                if name == 'allergy delete':
                    # fresh allergy each time (an earlier mismatch would have voided it)
                    code, a = call('GET', f"patient/{ctx['patient']}/allergy?v=custom:(uuid)")
                    if not a.get('results'):
                        _, na = call('POST', f"patient/{ctx['patient']}/allergy", {'allergen': {'allergenType': 'FOOD', 'codedAllergen': {'uuid': CIEL(162301)}}, 'severity': {'uuid': CIEL(1498)}, 'reactions': []})
                        ctx['allergy'] = na.get('uuid')
                        acts = actions(ctx)
                method, url, body = acts[name]
                orders_before = len(call('GET', f"order?patient={ctx['patient']}&v=custom:(uuid)")[1].get('results', [])) if 'order' in name else None
                code, data = call(method, url, body(), auth=P(login))
                orders_after = len(call('GET', f"order?patient={ctx['patient']}&v=custom:(uuid)")[1].get('results', [])) if 'order' in name else None
                msg = json.dumps(data)[:600] if isinstance(data, dict) else str(data)[:600]
                err = (data.get('error') or {}) if isinstance(data, dict) else {}
                wrapped = 'Privileges required' in msg or 'privilege' in str(err.get('message', '')).lower()
                if 200 <= code < 300:
                    verdict, undone = 'MISMATCH allowed', undo(name, data, ctx)
                elif code == 403 or (code in (400, 401, 500) and wrapped):
                    verdict, undone = ('REFUSED 403' if code == 403 else f'REFUSED (wrapped {code})'), None
                else:
                    verdict, undone = f'CHECK {code}', None
                row = {'login': login, 'action': name, 'method': method, 'url': url.replace(ctx['patient'], ':patient'), 'status': code, 'verdict': verdict,
                       'message': str(err.get('message', ''))[:240], 'undone': undone, 'privilegeCount': len(privs), 'addOrders': 'Add Orders' in privs,
                       **({'ordersBefore': orders_before, 'ordersAfter': orders_after, 'nothingStored': orders_before == orders_after} if orders_before is not None else {})}
                out.write(json.dumps(row) + '\n')
                print(f"{login:11} {name:45} {code} {verdict:22} {row['message'][:110]}")
    finally:
        done, left, roles = cleanup(ctx)
        out.write(json.dumps({'cleanup': done, 'patientsLeft': left, 'rolesLeft': roles}) + '\n')
        print('cleanup', done, 'left', left, 'roles', roles)


if __name__ == '__main__':
    main()
