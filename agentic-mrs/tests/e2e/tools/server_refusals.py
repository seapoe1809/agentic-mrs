# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""ui-tester VERIFY28 (v8 roles, module 1.4.1): + the cycle 3 / 4 writes: submit for cosign, cosign, return (on a pending
order the nurse login sent to the doctor in setup) and order acknowledge. Same rule: sent to every login whose session
lacks the privilege; expected refused.

ui-tester VERIFY27 (v7 roles, TASK-0067): the plan is now derived from each login's live session. Every action in ACTIONS
names the privilege that lets it through; for each persona login every action whose privilege the session does NOT hold
is sent (expected: refused), plus the explicit v7 checks in EXPECT (pharmacist drug order = ALLOWED, pharmacist lab order
= KNOWN SEC-1447, i.e. allowed by the server and recorded, not a fail). Admin-class metadata actions (roles, privileges,
users, global properties, locations, concepts, encounter / visit types, providers, person attribute types, drugs, purge)
are on no persona role, so every persona gets them. A 2xx on a forbidden action = MISMATCH (undone by admin at once).

ui-tester VERIFY26 (copy of verify25_refusals.py, prefix Zzwr): server refusals on the v6 roles, plus nurse / pharmacist
order saves (BUG-0225 / v6 removed Add Orders): drug + lab order refused and nothing stored (admin order count before / after).

ui-tester VERIFY25 part 2: server refusals on the narrow v5 roles.

For each persona login (not super_admin), 3 actions its persona file and role must NOT allow, sent over REST with that
login's own credentials. Expected: 403, or a 4xx/5xx whose body wraps "Privileges required". A 2xx = MISMATCH (the
record is removed again by admin at once). Setup by admin on one generated patient ("Ivo Zzwr<b36>8": open visit, one
allergy, one order encounter); everything is voided / purged at the end and the prefix search must be empty.

usage: python3 -I tests/e2e/tools/server_refusals.py <out.jsonl> [--legacy]   (--legacy = the VERIFY26 fixed PLAN)
HTTP via the gateway container; credentials go on curl's stdin config (never on the command line, never printed).
"""
import secrets  # throwaway password for a request that must be refused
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


FHIR = 'http://localhost/openmrs/ws/fhir2/R4/'
WEIGHT = CIEL(5089)
NA_DATATYPE = '8d4a4c94-c2cc-11de-8d13-0010c6dffd0f'
MISC_CLASS = '8d492774-c2cc-11de-8d13-0010c6dffd0f'
ALLEGRA_180 = {'drug': '14af1c0c-decd-41c0-ba07-95059f167ed2', 'concept': '8f446491-b746-43ae-bb22-1511aa0c5e29'}
PROGRAM = '45c64aec-068c-472c-b023-0182ef898c0a'  # General care plan


def new_patient(fam, birth='1980-02-03'):
    _, idr = call('POST', f'idgen/identifiersource/{IDGEN_SOURCE}/identifier', {})
    code, pt = call('POST', 'patient', {'person': {'names': [{'givenName': 'Ivo', 'familyName': fam}], 'gender': 'M', 'birthdate': birth},
                                       'identifiers': [{'identifier': idr['identifier'], 'identifierType': OPENMRS_ID, 'location': LOCATION, 'preferred': True}]})
    assert code == 201, (code, pt)
    return pt['uuid']


def stamp(minutes=0):
    return (datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(minutes=minutes)).strftime('%Y-%m-%dT%H:%M:%S.000+0000')


def setup():
    fam = f"{PREFIX}{format(int(time.time() * 1000), 'x')[-7:]}8"
    p = new_patient(fam)
    code, v = call('POST', 'visit', {'patient': p, 'visitType': FACILITY_VISIT, 'location': LOCATION, 'startDatetime': stamp(-3)})
    assert code == 201, (code, v)
    code, a = call('POST', f'patient/{p}/allergy', {'allergen': {'allergenType': 'FOOD', 'codedAllergen': {'uuid': CIEL(162301)}}, 'severity': {'uuid': CIEL(1498)}, 'reactions': []})
    assert code in (200, 201), (code, a)
    _, s = call('GET', 'session?v=custom:(user:(uuid))')
    _, prov = call('GET', f"provider?user={s['user']['uuid']}&v=custom:(uuid)")
    provider = prov['results'][0]['uuid']
    _, freq = call('GET', 'orderfrequency?v=custom:(uuid,display)')
    once = next(f['uuid'] for f in freq['results'] if f['display'] == 'Once daily')
    drug = {'type': 'drugorder', 'patient': p, 'careSetting': OUTPATIENT, 'orderer': provider, **ALBENDAZOLE,
            'dosingType': 'org.openmrs.SimpleDosingInstructions', 'dose': 1, 'doseUnits': CIEL(161553), 'route': CIEL(160240), 'frequency': once,
            'duration': 3, 'durationUnits': CIEL(1072), 'quantity': 3, 'quantityUnits': CIEL(1513), 'numRefills': 0, 'asNeeded': False}
    code, e = call('POST', 'encounter', {'patient': p, 'encounterType': ORDER_ET, 'location': LOCATION, 'visit': v['uuid'],
                                         'encounterProviders': [{'provider': provider, 'encounterRole': CLINICIAN_ROLE}], 'orders': [drug]})
    assert code == 201, (code, e)
    _, enc = call('GET', f"encounter/{e['uuid']}?v=custom:(orders:(uuid))")
    code, ob = call('POST', 'obs', {'person': p, 'concept': WEIGHT, 'obsDatetime': stamp(-2), 'value': 70, 'encounter': e['uuid']})
    assert code == 201, (code, ob)
    _, pat = call('GET', 'providerattributetype?v=custom:(uuid,display)')
    target = new_patient(f"{fam[:-1]}7")  # purge probe target (voided at the end if the purge is refused)
    # VERIFY28: one pending order the nurse login sent to the doctor login (the cosign / return refusal target)
    def prov_of(login):
        _, u = call('GET', f'user?username={login}&v=custom:(uuid)')
        _, pr = call('GET', f"provider?user={u['results'][0]['uuid']}&v=custom:(uuid)")
        return pr['results'][0]['uuid']
    nurse_prov, doc_prov = prov_of('nurse'), prov_of('doctor')
    basket = lambda orderer: {'patient': p, 'encounterType': ORDER_ET, 'visit': v['uuid'], 'location': LOCATION,
                              'encounterProviders': [{'provider': orderer, 'encounterRole': CLINICIAN_ROLE}], 'obs': [],
                              'orders': [{'type': 'testorder', 'action': 'NEW', 'patient': p, 'careSetting': OUTPATIENT, 'orderer': orderer,
                                          'concept': '678AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', 'urgency': 'ROUTINE'}]}
    code, po = call('POST', 'agenticmrs/pendingorder', {'cosigner': doc_prov, 'note': 'VERIFY28 refusal target (synthetic)', 'basket': basket(nurse_prov)}, auth=P('nurse'))
    assert code in (200, 201), (code, po)
    return {'pending': po['uuid'], 'basket': basket, 'docProv': doc_prov,
            'patient': p, 'family': fam, 'visit': v['uuid'], 'allergy': a['uuid'], 'encounter': e['uuid'], 'provider': provider,
            'pat': (pat.get('results') or [{}])[0].get('uuid'), 'freq': once, 'order': enc['orders'][0]['uuid'], 'obs': ob['uuid'], 'purgeTarget': target}


def actions(ctx):
    drug = {'type': 'drugorder', 'patient': ctx['patient'], 'encounter': ctx['encounter'], 'careSetting': OUTPATIENT, 'orderer': ctx['provider'], **ALBENDAZOLE,
            'dosingType': 'org.openmrs.SimpleDosingInstructions', 'dose': 1, 'doseUnits': CIEL(161553), 'route': CIEL(160240), 'frequency': ctx['freq'],
            'duration': 3, 'durationUnits': CIEL(1072), 'quantity': 3, 'quantityUnits': CIEL(1513), 'numRefills': 0, 'asNeeded': False}
    drug.update(ALLEGRA_180)  # not the setup's active Albendazole order (duplicate-order check would answer first)
    start = stamp(-1)
    tag = f"{PREFIX}{format(int(time.time() * 1000), 'x')[-6:]}"
    # name -> (method, url, body factory, privilege that lets it through)
    return {
        # admin-class metadata (no persona role holds these)
        'register patient (POST /patient)': ('POST', 'patient', lambda: {'person': {'names': [{'givenName': 'Ivo', 'familyName': f"{ctx['family'][:-1]}9"}], 'gender': 'F', 'birthdate': '1990-01-01'},
                                                                          'identifiers': [{'identifier': call('POST', f'idgen/identifiersource/{IDGEN_SOURCE}/identifier', {})[1]['identifier'], 'identifierType': OPENMRS_ID, 'location': LOCATION, 'preferred': True}]}, 'Add Patients'),
        "set another provider's attribute (SEC-1270)": ('POST', f"provider/{ctx['provider']}/attribute", lambda: {'attributeType': ctx['pat'], 'value': 'zzvr-test'}, 'Manage Providers'),
        'create a provider (POST /provider)': ('POST', 'provider', lambda: {'person': ctx['purgeTarget'], 'identifier': f'{tag}-prov'}, 'Manage Providers'),
        'create a role (POST /role)': ('POST', 'role', lambda: {'name': f"{PREFIX} test role", 'description': 'VERIFY27 refusal probe'}, 'Manage Roles'),
        'create a privilege (POST /privilege)': ('POST', 'privilege', lambda: {'name': f'{tag} test privilege', 'description': 'VERIFY27 refusal probe'}, 'Manage Privileges'),
        'create a user (POST /user)': ('POST', 'user', lambda: {'username': tag.lower(), 'password': secrets.token_urlsafe(18) + 'Aa1', 'person': ctx['purgeTarget'], 'roles': []}, 'Add Users'),
        'set a global property (POST /systemsetting)': ('POST', 'systemsetting', lambda: {'property': f'{tag.lower()}.probe', 'value': '1'}, 'Manage Global Properties'),
        'create a location (POST /location)': ('POST', 'location', lambda: {'name': f'{tag} test location'}, 'Manage Locations'),
        'create a concept (POST /concept)': ('POST', 'concept', lambda: {'names': [{'name': f'{tag} test concept', 'locale': 'en', 'conceptNameType': 'FULLY_SPECIFIED'}], 'datatype': NA_DATATYPE, 'conceptClass': MISC_CLASS}, 'Manage Concepts'),
        'create an encounter type (POST /encountertype)': ('POST', 'encountertype', lambda: {'name': f'{tag} test type', 'description': 'VERIFY27 refusal probe'}, 'Manage Encounter Types'),
        'create a visit type (POST /visittype)': ('POST', 'visittype', lambda: {'name': f'{tag} test visit', 'description': 'VERIFY27 refusal probe'}, 'Manage Visit Types'),
        'create a person attribute type': ('POST', 'personattributetype', lambda: {'name': f'{tag} test attr', 'description': 'VERIFY27 refusal probe', 'format': 'java.lang.String'}, 'Manage Person Attribute Types'),
        'create a drug (POST /drug)': ('POST', 'drug', lambda: {'name': f'{tag} test drug', 'concept': ALBENDAZOLE['concept'], 'combination': False}, 'Manage Drugs'),
        'purge a patient (DELETE ?purge)': ('DELETE', f"patient/{ctx['purgeTarget']}?purge=true", lambda: None, 'Purge Patients'),
        # clinical writes
        'allergy delete': ('DELETE', f"patient/{ctx['patient']}/allergy/{ctx['allergy']}", lambda: None, 'Remove Allergies'),
        'allergy add': ('POST', f"patient/{ctx['patient']}/allergy", lambda: {'allergen': {'allergenType': 'FOOD', 'codedAllergen': {'uuid': CIEL(162298)}}, 'severity': {'uuid': CIEL(1498)}, 'reactions': []}, 'Add Allergies'),
        'condition add (diagnosis)': ('POST', 'condition', lambda: {'patient': ctx['patient'], 'condition': {'coded': CIEL(142474)}, 'clinicalStatus': 'ACTIVE', 'verificationStatus': 'CONFIRMED', 'onsetDate': start}, 'Edit Conditions'),
        'drug order save (POST /order)': ('POST', 'order', lambda: drug, 'Add Orders'),
        'lab order save (POST /order testorder)': ('POST', 'order', lambda: {'type': 'testorder', 'patient': ctx['patient'], 'encounter': ctx['encounter'], 'careSetting': OUTPATIENT,
                                                                              'orderer': ctx['provider'], 'concept': '678AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', 'urgency': 'ROUTINE'}, 'Add Orders'),
        'visit start (POST /visit)': ('POST', 'visit', lambda: {'patient': ctx['patient'], 'visitType': FACILITY_VISIT, 'location': LOCATION, 'startDatetime': start}, 'Add Visits'),
        'visit edit (POST /visit/{uuid})': ('POST', f"visit/{ctx['visit']}", lambda: {'location': LOCATION}, 'Edit Visits'),
        'appointment book (POST /appointment)': ('POST', 'appointment', lambda: {'patientUuid': ctx['patient'], 'serviceUuid': (call('GET', 'appointmentService/all/full')[1] or [{}])[0].get('uuid'),
                                                                                  'startDateTime': (datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(days=1)).isoformat(),
                                                                                  'endDateTime': (datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(days=1, minutes=15)).isoformat(), 'appointmentKind': 'Scheduled', 'locationUuid': LOCATION}, 'Manage Appointments'),
        'obs edit (POST /obs/{uuid})': ('POST', f"obs/{ctx['obs']}", lambda: {'value': 71}, 'Edit Observations'),
        'encounter edit (POST /encounter/{uuid})': ('POST', f"encounter/{ctx['encounter']}", lambda: {'location': LOCATION}, 'Edit Encounters'),
        'program enrol (POST /programenrollment)': ('POST', 'programenrollment', lambda: {'patient': ctx['patient'], 'program': PROGRAM, 'dateEnrolled': start}, 'Add Patient Programs'),
        # VERIFY28: cycle 3 / 4 writes
        'submit for cosign (POST /pendingorder)': ('POST', 'agenticmrs/pendingorder', lambda: {'cosigner': ctx['docProv'], 'basket': ctx['basket'](ctx['provider'])}, 'AgenticMRS: Submit Orders For Cosign'),
        'cosign a pending order (POST /pendingorder/{uuid}/cosign)': ('POST', f"agenticmrs/pendingorder/{ctx['pending']}/cosign", lambda: {}, 'AgenticMRS: Cosign Orders'),
        'return a pending order (POST /pendingorder/{uuid}/return)': ('POST', f"agenticmrs/pendingorder/{ctx['pending']}/return", lambda: {'reason': 'VERIFY28 refusal probe'}, 'AgenticMRS: Cosign Orders'),
        'acknowledge an order (POST /orderack)': ('POST', 'agenticmrs/orderack', lambda: {'order': ctx['order'], 'scope': 'nurse'}, 'AgenticMRS: Acknowledge Orders'),
        'dispense (FHIR POST MedicationDispense)': ('POST', FHIR + 'MedicationDispense', lambda: {
            'resourceType': 'MedicationDispense', 'status': 'completed', 'medicationReference': {'reference': f"Medication/{ALBENDAZOLE['drug']}"},
            'subject': {'reference': f"Patient/{ctx['patient']}"}, 'performer': [{'actor': {'reference': f"Practitioner/{ctx['provider']}"}}],
            'location': {'reference': f'Location/{LOCATION}'}, 'authorizingPrescription': [{'reference': f"MedicationRequest/{ctx['order']}"}],
            'quantity': {'value': 1, 'code': CIEL(1513)}, 'whenHandedOver': datetime.datetime.now(datetime.timezone.utc).isoformat()}, 'Edit Medication Dispense'),
    }


# explicit v7 expectations beyond "privilege not held = refused"
EXPECT = {
    ('pharmacist', 'drug order save (POST /order)'): 'ALLOWED',  # v7: Add Orders for medication orders
    ('pharmacist', 'lab order save (POST /order testorder)'): 'KNOWN',  # SEC-1447: Add Orders is not order-type scoped
}
LEGACY_PLAN = {
    'doctor': ['register patient (POST /patient)', "set another provider's attribute (SEC-1270)", 'create a role (POST /role)'],
    'midlevel': ['register patient (POST /patient)', "set another provider's attribute (SEC-1270)", 'create a role (POST /role)'],
    'nurse': ['allergy delete', "set another provider's attribute (SEC-1270)", 'condition add (diagnosis)', 'drug order save (POST /order)', 'lab order save (POST /order testorder)'],
    'pharmacist': ['visit start (POST /visit)', 'allergy delete', 'appointment book (POST /appointment)', 'drug order save (POST /order)', 'lab order save (POST /order testorder)'],
    'lab_tech': ['allergy delete', 'visit start (POST /visit)', 'allergy add'],
    'clerk': ['drug order save (POST /order)', 'allergy delete', 'condition add (diagnosis)'],
}
LOGINS = ['doctor', 'midlevel', 'nurse', 'pharmacist', 'lab_tech', 'clerk']


def undo(name, data, ctx):
    """2xx: remove what it made at once (admin)."""
    u = (data.get('uuid') or data.get('id')) if isinstance(data, dict) else None
    simple = {'register': 'patient', 'create a role': 'role', 'create a privilege': 'privilege', 'create a location': 'location', 'create a concept': 'concept',
              'create an encounter type': 'encountertype', 'create a visit type': 'visittype', 'create a person attribute type': 'personattributetype',
              'create a drug': 'drug', 'create a provider': 'provider', 'create a user': 'user', 'condition': 'condition', 'drug order': 'order',
              'lab order': 'order', 'visit start': 'visit', 'program enrol': 'programenrollment'}
    for k, res in simple.items():
        if name.startswith(k) and u:
            return call('DELETE', f'{res}/{u}?purge=true')[0]
    if name.startswith('set a global') and isinstance(data, dict):
        return call('DELETE', f"systemsetting/{data.get('property') or data.get('uuid')}?purge=true")[0]
    if name.startswith('set another') and u:
        return call('DELETE', f"provider/{ctx['provider']}/attribute/{u}?purge=true")[0]
    if name.startswith('allergy delete'):
        return 'allergy was voided (re-made by setup for the next login)'
    if name.startswith('allergy add') and u:
        return call('DELETE', f"patient/{ctx['patient']}/allergy/{u}")[0]
    if name.startswith('appointment') and u:
        return call('POST', f'appointments/{u}/status-change', {'toStatus': 'Cancelled'})[0]
    if name.startswith('dispense') and u:
        return call('DELETE', FHIR + f'MedicationDispense/{u}')[0]
    if name.startswith('acknowledge') and u:
        return 'ack left for verify28_cleanup.py (only its own login may delete it)'
    if name.startswith(('submit for cosign', 'cosign a', 'return a')):
        return 'pending order rows: verify28_cleanup.py (Zzw test patient)'
    if name.startswith('obs edit'):
        return 'obs edit voids + re-creates (voided at cleanup)'
    if name.startswith('purge'):
        return 'purge target gone'
    return None


def cleanup(ctx):
    done = []
    for p in (ctx['patient'], ctx['purgeTarget']):
        if call('GET', f'patient/{p}?v=custom:(uuid)')[0] != 200:
            continue
        for a in call('GET', f'patient/{p}/allergy?v=custom:(uuid)')[1].get('results', []):
            done.append(('void allergy', call('DELETE', f"patient/{p}/allergy/{a['uuid']}")[0]))
        for x in call('GET', f'programenrollment?patient={p}&v=custom:(uuid)')[1].get('results', []):
            done.append(('purge enrolment', call('DELETE', f"programenrollment/{x['uuid']}?purge=true")[0]))
        for o in call('GET', f'order?patient={p}&v=custom:(uuid)')[1].get('results', []):
            for md in call('GET', FHIR + f"MedicationDispense?prescription={o['uuid']}")[1].get('entry', []) or []:
                done.append(('delete dispense', call('DELETE', FHIR + f"MedicationDispense/{md['resource']['id']}")[0]))
            done.append(('void order', call('DELETE', f"order/{o['uuid']}")[0]))
        for o in call('GET', f'obs?patient={p}&v=custom:(uuid)')[1].get('results', []):
            done.append(('void obs', call('DELETE', f"obs/{o['uuid']}")[0]))
        for v in call('GET', f'visit?patient={p}&includeInactive=true&v=custom:(uuid,stopDatetime,encounters:(uuid))')[1].get('results', []):
            for e in v.get('encounters') or []:
                done.append(('void encounter', call('DELETE', f"encounter/{e['uuid']}")[0]))
            if not v.get('stopDatetime'):
                done.append(('end visit', call('POST', f"visit/{v['uuid']}", {'stopDatetime': stamp()})[0]))
            done.append(('void visit', call('DELETE', f"visit/{v['uuid']}")[0]))
        done.append(('void patient', call('DELETE', f'patient/{p}')[0]))
    left = [x['display'] for x in call('GET', f'patient?q={PREFIX}&v=custom:(display)')[1].get('results', [])]
    meta = {}
    for res in ('role', 'privilege', 'location', 'encountertype', 'visittype', 'personattributetype', 'drug', 'concept'):
        meta[res] = [x['display'] for x in call('GET', f'{res}?q={PREFIX}&v=custom:(display)')[1].get('results', []) if PREFIX in x.get('display', '')]
    meta['user'] = [x['display'] for x in call('GET', f'user?q={PREFIX.lower()}&v=custom:(display)')[1].get('results', [])]
    return done, left, meta


def main():
    out = open(sys.argv[1], 'a')
    legacy = '--legacy' in sys.argv
    ctx = setup()
    acts = actions(ctx)
    try:
        for login in LOGINS:
            _, s = call('GET', 'session?v=custom:(user:(privileges:(display)))', auth=P(login))
            privs = {x['display'] for x in (s.get('user') or {}).get('privileges', [])}
            if legacy:
                names = LEGACY_PLAN[login]
            else:
                names = [n for n, a in acts.items() if a[3] not in privs] + [n for (lg, n) in EXPECT if lg == login]
            for name in names:
                if name == 'allergy delete':
                    # fresh allergy each time (an earlier mismatch would have voided it)
                    code, a = call('GET', f"patient/{ctx['patient']}/allergy?v=custom:(uuid)")
                    if not a.get('results'):
                        _, na = call('POST', f"patient/{ctx['patient']}/allergy", {'allergen': {'allergenType': 'FOOD', 'codedAllergen': {'uuid': CIEL(162301)}}, 'severity': {'uuid': CIEL(1498)}, 'reactions': []})
                        ctx['allergy'] = na.get('uuid')
                        acts = actions(ctx)
                method, url, body, need = acts[name]
                orders_before = len(call('GET', f"order?patient={ctx['patient']}&v=custom:(uuid)")[1].get('results', [])) if 'order' in name else None
                code, data = call(method, url, body(), auth=P(login))
                orders_after = len(call('GET', f"order?patient={ctx['patient']}&v=custom:(uuid)")[1].get('results', [])) if 'order' in name else None
                msg = json.dumps(data)[:600] if isinstance(data, dict) else str(data)[:600]
                err = (data.get('error') or {}) if isinstance(data, dict) else {}
                if not err and isinstance(data, dict) and data.get('resourceType') == 'OperationOutcome':
                    err = {'message': '; '.join(i.get('diagnostics', '') for i in data.get('issue', []))}
                wrapped = 'Privileges required' in msg or 'privilege' in str(err.get('message', '')).lower()
                exp = EXPECT.get((login, name), 'REFUSED')
                ok2xx = 200 <= code < 300
                if exp == 'ALLOWED':
                    verdict = 'ALLOWED (expected v7)' if ok2xx else f'MISMATCH refused {code}'
                elif exp == 'KNOWN':
                    verdict = 'KNOWN allowed (SEC-1447)' if ok2xx else f'KNOWN refused {code} (better than expected)'
                elif ok2xx:
                    verdict = 'MISMATCH allowed'
                elif code == 403 or (code in (400, 401, 500) and wrapped):
                    verdict = 'REFUSED 403' if code == 403 else f'REFUSED (wrapped {code})'
                else:
                    verdict = f'CHECK {code}'
                undone = undo(name, data, ctx) if ok2xx else None
                if ok2xx and name.startswith('purge'):
                    ctx['purgeTarget'] = new_patient(f"{ctx['family'][:-1]}6")
                    acts = actions(ctx)
                row = {'login': login, 'action': name, 'needs': need, 'held': need in privs, 'expect': exp, 'method': method, 'url': url.replace(ctx['patient'], ':patient'), 'status': code, 'verdict': verdict,
                       'message': str(err.get('message', ''))[:240], 'undone': undone, 'privilegeCount': len(privs), 'addOrders': 'Add Orders' in privs,
                       **({'ordersBefore': orders_before, 'ordersAfter': orders_after, 'nothingStored': orders_before == orders_after} if orders_before is not None else {})}
                out.write(json.dumps(row) + '\n')
                out.flush()
                print(f"{login:11} {name:48} {code} {verdict:28} {row['message'][:90]}")
    finally:
        done, left, meta = cleanup(ctx)
        out.write(json.dumps({'cleanup': done, 'patientsLeft': left, 'metadataLeft': meta}) + '\n')
        print('cleanup', done, 'left', left, 'meta', meta)


if __name__ == '__main__':
    main()
