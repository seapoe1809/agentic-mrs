# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""TASK-0071 cycle 5 live smoke: supervising doctor for mid-level providers (agenticmrsepisodes 1.5.1, ADR 0016).
Handoffs step 4 + SEC-1483 + the SEC-1481 documenting step. Roles v8 (no v9).

usage: python3 -I smoke_v9.py <persona password file (.personas.local)> <results.jsonl>

  candidates   midlevel GET /agenticmrs/supervisor/candidates?q=<2 letters of the doctor's family name>: doctor listed,
               midlevel not; q=<1 letter> = 400
  me           midlevel POST /agenticmrs/me/supervisor own provider / nurse provider = 400; doctor = 200; GET shape;
               then cleared (null) for the cosign step
  encounter    midlevel POST /encounter (Order + 1 test order) without a Supervising-provider entry = 400
               globalErrors[0].code agenticmrs.supervisor.required + nothing stored; with the entry = 201 (2 providers);
               midlevel Visit Note without = 400, with = 201; doctor order without = 201; midlevel vitals without = 201
  cosign       nurse submits a pending order to the midlevel; midlevel cosign = 400 (no supervisor, still PENDING);
               me/supervisor = doctor; cosign = COSIGNED with 3 encounter providers (cosigner, submitter, supervisor)
  SEC-1483     nurse submit with "drug": {"uuid": ..., "name": "x"} = 400 "orders[0].drug must be a uuid string",
               nothing stored
  SEC-1481     (known, documenting) midlevel FHIR Encounter (Visit Note) with no supervisor = 201: fhir2 bypasses the
               guard; recorded as known, not a failure
Cleanup (always): created encounters + visits voided, open requests withdrawn by the sender (rows kept,
nothing deleted by SQL), nurse lastCosigner put back over REST,
midlevel agenticmrs.defaultSupervisor CLEARED (ui-tester starts fresh). Synthea patients only (no active visit, no
active orders). Credentials on curl's stdin config, never printed. Exit 0 only if every non-known row passed.
"""
import datetime, json, subprocess, sys, uuid

GW, DB = 'agenticmrs-gateway-1', 'agenticmrs-db-1'
REST, FHIR = 'http://localhost/openmrs/ws/rest/v1/', 'http://localhost/openmrs/ws/fhir2/R4/'
# SEC[P2|SECRETS|SEC-0007]: dev-default admin credentials used for the local dev stack only (same as Makefile); read from a secret store before any shared use
ADMIN = 'admin:Admin123'
pw = json.load(open(sys.argv[1]))['password']
out = open(sys.argv[2], 'a')
RUN = datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ')
TAG = 'TASK-0071 smoke_v9 (synthetic)'
ET = {'vitals': '67a71486-1a54-468f-ac3e-7091a9a79584', 'note': 'd7151f82-c1f3-4152-a605-2f9ea7414a79',
      'order': '39da3525-afe4-45ff-8977-c53b7b359158'}
ROLE_CLINICIAN = '240b26f9-dd88-4172-823d-4a8bfeb7841f'
ROLE_SUP = '5c0a1f57-0071-4a10-9a05-000000000001'
CARE_OUT, CARE_IN = '6f0c9a92-6f24-11e3-af88-005056821db0', 'c365e560-c3ec-11e3-9c1a-0800200c9a66'
DRUG = 'dfd36a48-1946-454c-bc04-8dc7cada7120'  # Acetaminophen 325 mg
C_HB, C_WEIGHT, C_NOTE = '21AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', '5089AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', '162169AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
now = lambda: datetime.datetime.now(datetime.timezone.utc)
ts = lambda d: d.strftime('%Y-%m-%dT%H:%M:%S.000+0000')


def call(method, url, body=None, auth=ADMIN, ctype='application/json'):
    full = url if url.startswith('http') else REST + url
    cmd = ['docker', 'exec', '-i', GW, 'curl', '-s', '-X', method, '-w', '\n%{http_code}', '-K', '-', '-H', 'Accept: application/json']
    if body is not None:
        cmd += ['-H', f'Content-Type: {ctype}', '--data-binary', json.dumps(body)]  # synthetic data only
    cmd.append(full)
    r = subprocess.run(cmd, input=f'user = "{auth}"\n'.encode(), capture_output=True, check=True).stdout.decode()
    text, _, code = r.rpartition('\n')
    try:
        data = json.loads(text) if text.strip() else None
    except ValueError:
        data = text[:300]
    return int(code), data


def sql(q):
    r = subprocess.run(['docker', 'exec', '-i', DB, 'sh', '-c', 'mysql -uroot -p"${MYSQL_ROOT_PASSWORD:-openmrs}" openmrs -N'],
                       input=q.encode(), capture_output=True)
    if r.returncode:
        print('  SQL error', r.stderr.decode()[:300])
    return r.stdout.decode()


def short(d):
    if isinstance(d, dict) and 'error' in d:
        e = d['error']
        if isinstance(e, dict):
            g = e.get('globalErrors') or []
            if g:
                return f"{g[0].get('code')}: {(g[0].get('message') or '')[:180]}"
            return (e.get('message') or '')[:220]
        return str(e)[:220]
    return str(d)[:220]


results, ok = [], True


def rec(who, path, step, code, expect, data=None, check=None, known=False):
    """expect 'ok' (2xx), or an int / tuple of ints. check = (bool, why) on a 2xx (or on the refusal body)."""
    global ok
    exp = expect if isinstance(expect, tuple) else ((expect,) if isinstance(expect, int) else None)
    passed = (200 <= code < 300) if exp is None else code in exp
    if passed and check is not None and not check[0]:
        data, code, passed = {'error': {'message': 'content check failed: ' + check[1]}}, 299, False
    row = {'ts': now().isoformat(timespec='seconds'), 'run': RUN, 'persona': who, 'path': path, 'step': step,
           'status': code, 'expect': '2xx' if exp is None else list(exp), 'pass': passed}
    if known:
        row['known'] = known
    if not passed or exp is not None or known:
        row['body'] = short(data)
    if not known:
        ok &= passed
    out.write(json.dumps(row) + '\n'); out.flush(); results.append(row)
    print(('KNOWN ' if known else ('PASS ' if passed else 'FAIL ')) + f"{who:9} {path:20} {step:70} {code} (expect {row['expect']})"
          + ('' if passed and exp is None and not known else '  ' + row.get('body', '')))
    return passed


def A(login):
    return ADMIN if login == 'admin' else f'{login}:{pw}'


created = {'visit': [], 'encounter': [], 'pending': {}}


def session_of(login):
    _, s = call('GET', 'session?v=custom:(currentProvider:(uuid),user:(uuid))', auth=A(login))
    return ((s or {}).get('currentProvider') or {}).get('uuid'), ((s or {}).get('user') or {}).get('uuid')


def pick_patients(n):
    found = []
    for q in ('Ma', 'An', 'Jo', 'Le', 'Ro', 'Sa', 'Da', 'Ka', 'Mi', 'Ch'):
        _, pts = call('GET', f'patient?q={q}&limit=40&v=custom:(uuid)')
        for p in (pts or {}).get('results') or []:
            u = p['uuid']
            if u in found:
                continue
            _, v = call('GET', f'visit?patient={u}&includeInactive=false&v=custom:(uuid)')
            if (v or {}).get('results'):
                continue
            _, o = call('GET', f'order?patient={u}&v=custom:(uuid)&limit=5')
            if (o or {}).get('results'):
                continue
            found.append(u)
            if len(found) == n:
                return found
    raise SystemExit('not enough patients without an active visit / active orders')


def admin_visit(patient):
    c, v = call('POST', 'visit', {'patient': patient, 'visitType': VISIT_TYPE, 'location': LOCATION,
                                  'startDatetime': ts(now() - datetime.timedelta(minutes=30))})
    if c != 201:
        raise SystemExit(f'admin visit failed {c} {short(v)}')
    created['visit'].append(v['uuid'])
    return v['uuid']


def providers(me, sup=None):
    p = [{'provider': me, 'encounterRole': ROLE_CLINICIAN}]
    if sup:
        p.append({'provider': sup, 'encounterRole': ROLE_SUP})
    return p


def test_order(patient, prov):
    return {'type': 'testorder', 'concept': C_HB, 'patient': patient, 'careSetting': CARE_OUT, 'orderer': prov}


def enc(patient, visit, etype, prov, sup=None, orders=None, obs=None):
    b = {'patient': patient, 'encounterType': etype, 'location': LOCATION, 'visit': visit,
         'encounterDatetime': ts(now() - datetime.timedelta(minutes=10)), 'encounterProviders': providers(prov, sup),
         'obs': obs or []}
    if orders:
        b['orders'] = orders
    return b


def counts(patient, visit):
    """(non-voided encounters on the visit, orders of the patient) straight from the DB."""
    r = sql(f"select (select count(*) from encounter e join visit v on v.visit_id = e.visit_id where e.voided = 0 and v.uuid = '{visit}'),"
            f"(select count(*) from orders o join patient p on p.patient_id = o.patient_id join person pe on pe.person_id = p.patient_id"
            f" where pe.uuid = '{patient}');").split()
    return tuple(int(x) for x in r) if len(r) == 2 else (-1, -1)


def post_enc(login, step, body, expect='ok', check_code=None):
    c, e = call('POST', 'encounter', body, A(login))
    chk = None
    if expect == 'ok':
        chk = (isinstance(e, dict) and bool(e.get('uuid')), 'encounter uuid')
    elif check_code:
        g = (((e or {}).get('error') or {}).get('globalErrors') or [{}]) if isinstance(e, dict) else [{}]
        if g[0].get('code') != check_code:
            c = 299 if c == 400 else c
    rec(login, 'ENCOUNTER_CREATE', step, c, expect, e, chk)
    if 200 <= c < 300 and isinstance(e, dict) and e.get('uuid'):
        created['encounter'].append(e['uuid'])
        return e['uuid']
    return None


def enc_providers(euuid):
    _, ed = call('GET', f'encounter/{euuid}?v=custom:(uuid,encounterProviders:(voided,provider:(uuid),encounterRole:(uuid)))')
    return [((x.get('provider') or {}).get('uuid'), (x.get('encounterRole') or {}).get('uuid'))
            for x in (ed or {}).get('encounterProviders') or [] if not x.get('voided')]


def nothing_stored(login, step, before, patient, visit):
    after = counts(patient, visit)
    rec(login, 'ENCOUNTER_CREATE', f'{step}: nothing stored (encounters, orders {before} -> {after})',
        200 if after == before else 299, 'ok', {'error': {'message': f'{before} -> {after}'}} if after != before else None)


_, vt = call('GET', 'visittype?v=custom:(uuid,display)')
VISIT_TYPE = next((x['uuid'] for x in vt['results'] if x['display'] == 'Facility Visit'), vt['results'][0]['uuid'])
_, locs = call('GET', 'location?tag=Visit%20Location&v=custom:(uuid)&limit=1')
LOCATION = locs['results'][0]['uuid']
PROV, USER = {}, {}
for l in ('doctor', 'midlevel', 'nurse'):
    PROV[l], USER[l] = session_of(l)
LAST_COSIGNER = {}
for l in ('nurse',):
    v = sql(f"select up.property_value from user_property up join users u on u.user_id = up.user_id where u.uuid = '{USER[l]}' and up.property = 'agenticmrs.lastCosigner';").strip()
    LAST_COSIGNER[USER[l]] = v or None
SUP_BEFORE = sql(f"select up.property_value from user_property up join users u on u.user_id = up.user_id where u.uuid = '{USER['midlevel']}' and up.property = 'agenticmrs.defaultSupervisor';").strip() or None
patients = pick_patients(4)
print('setup', json.dumps({'run': RUN, 'location': LOCATION, 'patients': patients, 'providers': PROV,
                           'midlevel supervisor before': SUP_BEFORE}))


def flow():
    doc, mid, nur = PROV['doctor'], PROV['midlevel'], PROV['nurse']
    # --- candidates
    _, pd = call('GET', f'provider/{doc}?v=custom:(person:(preferredName:(familyName)))')
    fam = (((pd or {}).get('person') or {}).get('preferredName') or {}).get('familyName') or ''
    q2 = fam[:2]
    c, d = call('GET', f'agenticmrs/supervisor/candidates?q={q2}', auth=A('midlevel'))
    ids = [x.get('uuid') for x in (d or {}).get('results') or []] if isinstance(d, dict) else []
    rec('midlevel', 'SUPERVISOR_SELECT', f'candidates?q={q2}: doctor listed, midlevel not ({len(ids)} rows)', c, 'ok', d,
        (doc in ids and mid not in ids, f'doctor in={doc in ids} midlevel in={mid in ids}'))
    rec('midlevel', 'SUPERVISOR_SELECT', f'candidates row shape (label {next((x.get("label") for x in d.get("results") if x.get("uuid") == doc), None)!r})'
        if isinstance(d, dict) and doc in ids else 'candidates row shape', c, 'ok', d,
        (isinstance(d, dict) and all(k in (d.get('results') or [{}])[0] for k in ('uuid', 'display', 'familyName', 'identifier', 'label')), 'row keys'))
    c, d = call('GET', f'agenticmrs/supervisor/candidates?q={q2[:1]}', auth=A('midlevel'))
    rec('midlevel', 'SUPERVISOR_SELECT', 'candidates?q=<1 letter> = 400', c, 400, d)
    c, d = call('GET', f'agenticmrs/supervisor/candidates?q={q2}', auth=A('doctor'))
    ids = [x.get('uuid') for x in (d or {}).get('results') or []] if isinstance(d, dict) else []
    rec('doctor', 'SUPERVISOR_SELECT', 'candidates as doctor: never lists yourself', c, 'ok', d, (doc not in ids, 'self listed'))
    # --- me/supervisor
    c, d = call('GET', 'agenticmrs/me/supervisor', auth=A('midlevel'))
    rec('midlevel', 'SUPERVISOR_SELECT', 'GET me/supervisor: required, role configured', c, 'ok', d,
        (isinstance(d, dict) and d.get('required') is True and (d.get('encounterRole') or {}).get('uuid') == ROLE_SUP, short(d)))
    c, d = call('GET', 'agenticmrs/me/supervisor', auth=A('doctor'))
    rec('doctor', 'SUPERVISOR_SELECT', 'GET me/supervisor as doctor: required false', c, 'ok', d,
        (isinstance(d, dict) and d.get('required') is False, short(d)))
    c, d = call('POST', 'agenticmrs/me/supervisor', {'supervisor': mid}, A('midlevel'))
    rec('midlevel', 'SUPERVISOR_SELECT', 'POST me/supervisor = own provider -> 400', c, 400, d)
    c, d = call('POST', 'agenticmrs/me/supervisor', {'supervisor': nur}, A('midlevel'))
    rec('midlevel', 'SUPERVISOR_SELECT', 'POST me/supervisor = nurse provider -> 400', c, 400, d)
    c, d = call('POST', 'agenticmrs/me/supervisor', {'supervisor': doc}, A('midlevel'))
    rec('midlevel', 'SUPERVISOR_SELECT', 'POST me/supervisor = doctor -> 200', c, 'ok', d,
        (isinstance(d, dict) and ((d.get('supervisor') or {}).get('uuid')) == doc, short(d)))
    c, d = call('POST', 'agenticmrs/me/supervisor', {'supervisor': None}, A('midlevel'))
    rec('midlevel', 'SUPERVISOR_SELECT', 'POST me/supervisor null -> cleared (for the cosign step)', c, 'ok', d,
        (isinstance(d, dict) and d.get('supervisor') is None, short(d)))
    # --- encounters
    p0, p1, p2, p3 = patients
    v0, v1, v2 = admin_visit(p0), admin_visit(p1), admin_visit(p2)
    before = counts(p0, v0)
    post_enc('midlevel', 'midlevel order (1 test) WITHOUT supervisor = 400 supervisor.required',
             enc(p0, v0, ET['order'], mid, orders=[test_order(p0, mid)]), 400, 'agenticmrs.supervisor.required')
    nothing_stored('midlevel', 'midlevel order without supervisor', before, p0, v0)
    before = counts(p0, v0)
    post_enc('midlevel', 'midlevel order with the NURSE as Supervising provider = 400 supervisor.ineligible',
             enc(p0, v0, ET['order'], mid, sup=nur, orders=[test_order(p0, mid)]), 400, 'agenticmrs.supervisor.ineligible')
    nothing_stored('midlevel', 'midlevel order with nurse as supervisor', before, p0, v0)
    e = post_enc('midlevel', 'midlevel order WITH Supervising provider = doctor -> 201',
                 enc(p0, v0, ET['order'], mid, sup=doc, orders=[test_order(p0, mid)]))
    if e:
        pr = enc_providers(e)
        rec('admin', 'ENCOUNTER_CREATE', f'that encounter has both providers {len(pr)}', 200, 'ok', None,
            ((mid, ROLE_CLINICIAN) in pr and (doc, ROLE_SUP) in pr, f'providers {pr}'))
    before = counts(p0, v0)
    post_enc('midlevel', 'midlevel Visit Note WITHOUT supervisor = 400 supervisor.required',
             enc(p0, v0, ET['note'], mid, obs=[{'concept': C_NOTE, 'value': TAG}]), 400, 'agenticmrs.supervisor.required')
    nothing_stored('midlevel', 'midlevel note without supervisor', before, p0, v0)
    post_enc('midlevel', 'midlevel Visit Note WITH supervisor -> 201',
             enc(p0, v0, ET['note'], mid, sup=doc, obs=[{'concept': C_NOTE, 'value': TAG}]))
    post_enc('midlevel', 'midlevel vitals WITHOUT supervisor -> 201 (not enforced)',
             enc(p0, v0, ET['vitals'], mid, obs=[{'concept': C_WEIGHT, 'value': 70.5}]))
    post_enc('doctor', 'doctor order WITHOUT supervisor -> 201 (unaffected)',
             enc(p1, v1, ET['order'], doc, orders=[test_order(p1, doc)]))
    post_enc('doctor', 'doctor Visit Note WITHOUT supervisor -> 201 (unaffected)',
             enc(p1, v1, ET['note'], doc, obs=[{'concept': C_NOTE, 'value': TAG}]))
    # --- SEC-1481 (documenting, known): fhir2 Encounter by a midlevel, no supervisor
    fenc = {'resourceType': 'Encounter', 'status': 'unknown',
            'class': {'system': 'http://terminology.hl7.org/CodeSystem/v3-ActCode', 'code': 'AMB'},
            'type': [{'coding': [{'system': 'http://fhir.openmrs.org/code-system/encounter-type', 'code': ET['note']}]}],
            'subject': {'reference': f'Patient/{p1}'},
            'participant': [{'individual': {'reference': f'Practitioner/{mid}'}}],
            'period': {'start': (now() - datetime.timedelta(minutes=5)).strftime('%Y-%m-%dT%H:%M:%S+00:00')},
            'location': [{'location': {'reference': f'Location/{LOCATION}'}}],
            'partOf': {'reference': f'Encounter/{v1}'}}
    c, d = call('POST', FHIR + 'Encounter', fenc, A('midlevel'), 'application/fhir+json')
    rec('midlevel', 'FHIR_ENCOUNTER', 'SEC-1481 documenting: midlevel FHIR Visit Note encounter, no supervisor (expected 201 = gap)',
        c, 'ok', d if not (200 <= c < 300) else {'error': {'message': f"created {d.get('id') if isinstance(d, dict) else '?'}: fhir2 bypasses SupervisorGuard"}},
        known='SEC-1481')
    if 200 <= c < 300 and isinstance(d, dict) and d.get('id'):
        created['encounter'].append(d['id'])
    # --- SEC-1483: nested drug object = 400, nothing stored
    bad = {'patient': p2, 'encounterType': ET['order'], 'visit': v2, 'location': LOCATION,
           'encounterProviders': providers(nur), 'obs': [],
           'orders': [{'type': 'drugorder', 'action': 'NEW', 'patient': p2, 'careSetting': CARE_IN, 'orderer': nur,
                       'drug': {'uuid': DRUG, 'name': 'x'}, 'dosingType': 'org.openmrs.FreeTextDosingInstructions',
                       'dosingInstructions': f'1 tablet ({TAG})'}]}
    pu = str(uuid.uuid4())
    c, d = call('POST', 'agenticmrs/pendingorder', {'uuid': pu, 'cosigner': doc, 'note': TAG, 'basket': bad}, A('nurse'))
    msg = ((d or {}).get('error') or {}).get('message') if isinstance(d, dict) else ''
    rec('nurse', 'PENDING_ORDER_SUBMIT', 'SEC-1483 nested "drug": {uuid, name} = 400 orders[0].drug must be a uuid string', c, 400, d,
        ('orders[0].drug must be a uuid string' in (msg or ''), f'message {msg!r}'))
    n = sql(f"select count(*) from agenticmrs_pending_order where uuid = '{pu}';").strip()
    rec('admin', 'PENDING_ORDER_SUBMIT', f'SEC-1483: nothing stored ({n} rows)', 200 if n == '0' else 299, 'ok',
        None if n == '0' else {'error': {'message': f'{n} rows'}})
    if n != '0':
        created['pending'][pu] = 'nurse'
    # --- midlevel cosign: 400 until me/supervisor is set, then COSIGNED with 3 providers
    pu = str(uuid.uuid4())
    good = {'patient': p2, 'encounterType': ET['order'], 'visit': v2, 'location': LOCATION,
            'encounterProviders': providers(nur), 'obs': [],
            'orders': [{'type': 'testorder', 'action': 'NEW', 'patient': p2, 'careSetting': CARE_OUT, 'orderer': nur,
                        'concept': C_HB, 'urgency': 'ROUTINE'}]}
    c, d = call('POST', 'agenticmrs/pendingorder', {'uuid': pu, 'cosigner': mid, 'note': TAG, 'basket': good}, A('nurse'))
    rec('nurse', 'PENDING_ORDER_SUBMIT', 'nurse submits a test order to the midlevel', c, 'ok', d,
        (isinstance(d, dict) and d.get('status') == 'PENDING', short(d)))
    if 200 <= c < 300:
        created['pending'][pu] = 'nurse'
        c, d = call('POST', f'agenticmrs/pendingorder/{pu}/cosign', {}, A('midlevel'))
        msg = ((d or {}).get('error') or {}).get('message') if isinstance(d, dict) else ''
        rec('midlevel', 'PENDING_ORDER_DECIDE', 'midlevel cosign with no supervisor = 400 "Choose your supervising doctor first"', c, 400, d,
            ('supervising doctor' in (msg or '').lower(), f'message {msg!r}'))
        _, g = call('GET', f'agenticmrs/pendingorder/{pu}', auth=A('nurse'))
        rec('nurse', 'PENDING_ORDER_READ', 'still PENDING after the refusal', 200, 'ok', g,
            (isinstance(g, dict) and g.get('status') == 'PENDING', short(g)))
        c, d = call('POST', 'agenticmrs/me/supervisor', {'supervisor': doc}, A('midlevel'))
        rec('midlevel', 'SUPERVISOR_SELECT', 'POST me/supervisor = doctor -> 200', c, 'ok', d)
        c, d = call('POST', f'agenticmrs/pendingorder/{pu}/cosign', {}, A('midlevel'))
        enc_u = ((d or {}).get('encounter') or {}).get('uuid') if isinstance(d, dict) else None
        rec('midlevel', 'PENDING_ORDER_DECIDE', 'midlevel cosign with supervisor -> COSIGNED', c, 'ok', d,
            (isinstance(d, dict) and (d.get('pendingOrder') or {}).get('status') == 'COSIGNED' and bool(enc_u), short(d)))
        if enc_u:
            created['encounter'].append(enc_u)
            pr = enc_providers(enc_u)
            provs = {p for p, _ in pr}
            rec('admin', 'PENDING_ORDER_DECIDE', f'cosigned encounter: 3 providers (midlevel, nurse, doctor as Supervising)', 200, 'ok', None,
                (len(pr) == 3 and {mid, nur, doc} == provs and (doc, ROLE_SUP) in pr, f'providers {pr}'))
            for o in (d.get('orders') or []):
                _, od = call('GET', f"order/{o['uuid']}?v=custom:(orderer:(uuid))")
                rec('admin', 'PENDING_ORDER_DECIDE', f"order {o.get('orderNumber')}: orderer = midlevel", 200, 'ok', od,
                    (((od or {}).get('orderer') or {}).get('uuid') == mid, short(od)))


def put_property(uid, key, value):
    """User property back to its value from before the run, over REST (the POST replaces the whole map, so the rest is sent along)."""
    c, d = call('GET', f'user/{uid}?v=custom:(userProperties)')
    props = (d or {}).get('userProperties') if isinstance(d, dict) else None
    if c != 200 or props is None:
        print('  property', key, 'not read', c)
        return False
    if props.get(key) != value:
        props = {k: v for k, v in props.items() if k != key}
        if value is not None:
            props[key] = value
        print('  property', key, 'put back', call('POST', f'user/{uid}', {'userProperties': props})[0])
        c, d = call('GET', f'user/{uid}?v=custom:(userProperties)')
        props = (d or {}).get('userProperties') or {}
    return props.get(key) == value


def withdraw_open():
    """Requests of this run that are still open: withdrawn by their sender. Cosigned, withdrawn and already re-sent ones stay as they are (kept, never deleted)."""
    for pu, who in created['pending'].items():
        _, d = call('GET', f'agenticmrs/pendingorder/{pu}', auth=A(who))
        if isinstance(d, dict) and d.get('status') in ('PENDING', 'RETURNED'):
            print('  pending', pu, d['status'], 'withdraw', call('POST', f'agenticmrs/pendingorder/{pu}/withdraw', {'reason': 'TASK-0071 clean-up'}, auth=A(who))[0])


def cleanup():
    print('--- cleanup (admin)')
    for e in created['encounter']:
        print('  encounter', e, call('DELETE', f'encounter/{e}?reason=TASK-0071%20smoke_v9')[0])
    for v in created['visit']:
        _, es = call('GET', f'encounter?visit={v}&v=custom:(uuid)')
        for x in (es or {}).get('results') or []:
            print('  encounter (visit)', x['uuid'], call('DELETE', f"encounter/{x['uuid']}?reason=TASK-0071%20smoke_v9")[0])
        print('  visit', v, call('DELETE', f'visit/{v}?reason=TASK-0071%20smoke_v9')[0])
    ids = lambda xs: ','.join("'%s'" % x for x in xs if all(ch in '0123456789abcdef-' for ch in x))
    withdraw_open()
    back = [put_property(uid, 'agenticmrs.lastCosigner', before) for uid, before in LAST_COSIGNER.items()]
    c, d = call('POST', 'agenticmrs/me/supervisor', {'supervisor': None}, A('midlevel'))
    print('  midlevel me/supervisor cleared', c, short(d))
    left = sql(f"select (select count(*) from agenticmrs_pending_order p where p.status in ('PENDING','RETURNED') and p.uuid in ({ids(created['pending']) or 'null'}) and not exists (select 1 from agenticmrs_pending_order n where n.previous_pending_order_id = p.pending_order_id)),"
               f"(select count(*) from encounter where voided = 0 and uuid in ({ids(created['encounter']) or 'null'})),"
               f"(select count(*) from visit where voided = 0 and uuid in ({ids(created['visit']) or 'null'})),"
               f"(select count(*) from user_property up join users u on u.user_id = up.user_id where u.uuid = '{USER['midlevel']}'"
               f" and up.property = 'agenticmrs.defaultSupervisor' and up.property_value <> '');").split()
    left.append(str(back.count(False)))
    print('  left after cleanup (open requests, open encounters, open visits, midlevel supervisor set, properties not put back):', left, '| requests kept in their final state:', len(created['pending']))
    return left


try:
    flow()
finally:
    left = cleanup()
    if left != ['0', '0', '0', '0', '0']:
        ok = False
        print('cleanup NOT clean')
n = [r for r in results if not r.get('known')]
print(f"rows {sum(1 for r in n if r['pass'])}/{len(n)}, known {sum(1 for r in results if r.get('known'))}")
print('RESULT', 'OK' if ok else 'FAIL')
sys.exit(0 if ok else 1)
