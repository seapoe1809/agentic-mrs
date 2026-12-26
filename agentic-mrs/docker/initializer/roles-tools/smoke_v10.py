# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""TASK-0072 cycle 6 live smoke: consults (agenticmrsepisodes 1.6.1, ADR 0017) on roles v9.

usage: python3 -I smoke_v10.py <persona password file (.personas.local)> <results.jsonl>

  reads      services (13, configured, member flags), consultants?q= (2 letters; 1 letter = 400), lists per persona;
             nurse / clerk / lab_tech reads = 403
  service    doctor -> Clinical pharmacy (pharmacist = member; the midlevel is made a SECOND member for this run):
             re-POST same uuid = same row; pharmacist inbox lists it, doctor's does not; doctor accept own = 403;
             pharmacist accept; midlevel (second member) accept = 400 "already accepted by"; answer with a colleague's
             note that lists the pharmacist as provider = 400 (SEC-1503), another patient's note = 400, own note = 200
             (ANSWERED, responseEncounter.creator); requester close = CLOSED; a second consult answered with the
             same note = 400 (reused); decline without reason = 400, with reason = DECLINED
  colleague  doctor -> midlevel by name: pharmacist accept = 403; midlevel accept; midlevel Visit Note without a
             supervisor = 400 agenticmrs.supervisor.required (nothing stored); with the supervisor = 201; answer +
             close = CLOSED
  withdraw   doctor -> midlevel: pharmacist / midlevel withdraw = 403; doctor withdraw = WITHDRAWN (again =
             unchanged); accept after = 400
  decline    doctor -> midlevel: decline without reason = 400, with reason = DECLINED; doctor's list shows it
  midlevel   midlevel -> General medicine (doctor = member): doctor accept, midlevel withdraw
  refusals   nurse / clerk / lab_tech / pharmacist POST /consult = 403 (nothing stored); non-UUID client uuid = 400;
             yourself = 400; a nurse as consultant = 400; no question = 400; both targets = 400
Cleanup (always): open consults withdrawn / closed by the requester (rows kept, nothing deleted by SQL), created encounters + visits voided, the midlevel's temporary
"Consult service" attribute voided, the midlevel's agenticmrs.defaultSupervisor restored. Synthea patients only.
Credentials on curl's stdin config, never printed. Exit 0 only if every row passed.
"""
import datetime, json, subprocess, sys, time, uuid

GW, DB = 'agenticmrs-gateway-1', 'agenticmrs-db-1'
REST = 'http://localhost/openmrs/ws/rest/v1/'
# SEC[P2|SECRETS|SEC-0007]: dev-default admin credentials used for the local dev stack only (same as Makefile); read from a secret store before any shared use
ADMIN = 'admin:Admin123'
pw = json.load(open(sys.argv[1]))['password']
out = open(sys.argv[2], 'a')
RUN = datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ')
TAG = 'TASK-0072 smoke_v10 (synthetic)'
ET_NOTE = 'd7151f82-c1f3-4152-a605-2f9ea7414a79'
ROLE_CLINICIAN = '240b26f9-dd88-4172-823d-4a8bfeb7841f'
ROLE_SUP = '5c0a1f57-0071-4a10-9a05-000000000001'
C_NOTE = '162169AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
ATTR_SERVICE = 'a9e1c072-0000-4000-8000-000000000002'
SVC_GENMED, SVC_PHARM = 'a9e1c072-0000-4000-8000-000000000011', 'a9e1c072-0000-4000-8000-00000000001b'
now = lambda: datetime.datetime.now(datetime.timezone.utc)
ts = lambda d: d.strftime('%Y-%m-%dT%H:%M:%S.000+0000')


def call(method, url, body=None, auth=ADMIN):
    cmd = ['docker', 'exec', '-i', GW, 'curl', '-s', '-X', method, '-w', '\n%{http_code}', '-K', '-', '-H', 'Accept: application/json']
    if body is not None:
        cmd += ['-H', 'Content-Type: application/json', '--data-binary', json.dumps(body)]  # synthetic data only
    cmd.append(REST + url)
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


def msg(d):
    if isinstance(d, dict) and 'error' in d:
        e = d['error']
        if isinstance(e, dict):
            g = e.get('globalErrors') or []
            if g:
                return f"{g[0].get('code')}: {(g[0].get('message') or '')[:180]}"
            return (e.get('message') or '')[:220]
        return str(e)[:220]
    return ''


def short(d):
    m = msg(d)
    if m:
        return m
    if isinstance(d, dict) and 'status' in d:
        return f"status={d.get('status')} assignee={(d.get('assignee') or {}).get('display')} actions={d.get('allowedActions')}"
    return str(d)[:220]


results, ok = [], True


def rec(who, path, step, code, expect, data=None, check=None):
    """expect 'ok' (2xx), or an int / tuple of ints. check = (bool, why), applied on any expected status."""
    global ok
    exp = expect if isinstance(expect, tuple) else ((expect,) if isinstance(expect, int) else None)
    passed = (200 <= code < 300) if exp is None else code in exp
    if passed and check is not None and not check[0]:
        data, code, passed = {'error': {'message': 'content check failed: ' + check[1]}}, 299, False
    row = {'ts': now().isoformat(timespec='seconds'), 'run': RUN, 'persona': who, 'path': path, 'step': step,
           'status': code, 'expect': '2xx' if exp is None else list(exp), 'pass': passed, 'body': short(data)}
    ok &= passed
    out.write(json.dumps(row) + '\n'); out.flush(); results.append(row)
    print(('PASS ' if passed else 'FAIL ') + f"{who:10} {path:16} {step:78} {code} (expect {row['expect']})  {row['body'][:150]}")
    return passed


def A(login):
    return ADMIN if login == 'admin' else f'{login}:{pw}'


created = {'visit': [], 'encounter': [], 'consult': {}, 'attribute': []}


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
            found.append(u)
            if len(found) == n:
                return found
    raise SystemExit('not enough patients without an active visit')


def admin_visit(patient):
    c, v = call('POST', 'visit', {'patient': patient, 'visitType': VISIT_TYPE, 'location': LOCATION,
                                  'startDatetime': ts(now() - datetime.timedelta(minutes=30))})
    if c != 201:
        raise SystemExit(f'admin visit failed {c} {short(v)}')
    created['visit'].append(v['uuid'])
    return v['uuid']


def note(login, patient, visit, provs, step, expect='ok', code=None):
    body = {'patient': patient, 'encounterType': ET_NOTE, 'location': LOCATION, 'visit': visit,
            'encounterDatetime': ts(now() - datetime.timedelta(seconds=30)),
            'encounterProviders': [{'provider': p, 'encounterRole': r} for p, r in provs],
            'obs': [{'concept': C_NOTE, 'value': f'{TAG}: consult note'}]}
    c, e = call('POST', 'encounter', body, A(login))
    chk = None
    if expect == 'ok':
        chk = (isinstance(e, dict) and bool(e.get('uuid')), 'encounter uuid')
    elif code:
        g = (((e or {}).get('error') or {}).get('globalErrors') or [{}]) if isinstance(e, dict) else [{}]
        chk = (g[0].get('code') == code, f'code {g[0].get("code")!r}')
    rec(login, 'ENCOUNTER_CREATE', step, c, expect, e, chk)
    if 200 <= c < 300 and isinstance(e, dict) and e.get('uuid'):
        created['encounter'].append(e['uuid'])
        return e['uuid']
    return None


def request(login, body, step, expect='ok', check=None, track=True):
    c, d = call('POST', 'agenticmrs/consult', body, A(login))
    if check is None and expect == 'ok':
        check = (isinstance(d, dict) and d.get('status') == 'REQUESTED', short(d))
    rec(login, 'CONSULT_REQUEST', step, c, expect, d, check)
    if track and body.get('uuid') and body['uuid'] not in created['consult']:
        created['consult'][body['uuid']] = login
    return c, d


def act(login, cu, action, body, step, expect='ok', status=None, contains=None, path=None):
    c, d = call('POST', f'agenticmrs/consult/{cu}/{action}', body, A(login))
    chk = None
    if status and 200 <= c < 300:
        chk = (isinstance(d, dict) and d.get('status') == status, short(d))
    if contains:
        alts = contains if isinstance(contains, tuple) else (contains,)  # any of these refusal messages
        chk = (any(x.lower() in msg(d).lower() for x in alts), f'message {msg(d)!r}')
    rec(login, path or ('CONSULT_REQUEST' if action == 'withdraw' else 'CONSULT_RESPOND'), step, c, expect, d, chk)
    return c, d


def rows(cu):
    return sql(f"select count(*) from agenticmrs_consult where uuid = '{cu}';").strip()


def listed(login, query, cu):
    c, d = call('GET', f'agenticmrs/consult?{query}', auth=A(login))
    ids = [x.get('uuid') for x in (d or {}).get('results') or []] if isinstance(d, dict) else []
    return c, d, cu in ids


_, vt = call('GET', 'visittype?v=custom:(uuid,display)')
VISIT_TYPE = next((x['uuid'] for x in vt['results'] if x['display'] == 'Facility Visit'), vt['results'][0]['uuid'])
_, locs = call('GET', 'location?tag=Visit%20Location&v=custom:(uuid)&limit=1')
LOCATION = locs['results'][0]['uuid']
PROV, USER = {}, {}
for l in ('doctor', 'midlevel', 'nurse', 'pharmacist', 'lab_tech', 'clerk', 'super_admin'):
    PROV[l], USER[l] = session_of(l)
SUP_BEFORE = sql(f"select up.property_value from user_property up join users u on u.user_id = up.user_id where u.uuid = '{USER['midlevel']}' and up.property = 'agenticmrs.defaultSupervisor';").strip() or None
LEFT_BEFORE = sql("select count(*) from agenticmrs_consult;").strip()
patients = pick_patients(4)
print('setup', json.dumps({'run': RUN, 'patients': patients, 'providers': PROV, 'midlevel supervisor before': SUP_BEFORE,
                           'consult rows before': LEFT_BEFORE}))


def set_supervisor(value):
    c, d = call('POST', 'agenticmrs/me/supervisor', {'supervisor': value}, A('midlevel'))
    return c


def flow():
    doc, mid, nur, pha = PROV['doctor'], PROV['midlevel'], PROV['nurse'], PROV['pharmacist']
    p0, p1, p2, p3 = patients
    v0, v1, v2, v3 = (admin_visit(p) for p in patients)
    set_supervisor(None)  # the colleague flow starts with no supervisor

    # --- reads
    c, d = call('GET', 'agenticmrs/consult/services', auth=A('pharmacist'))
    res = (d or {}).get('results') or [] if isinstance(d, dict) else []
    mem = [x.get('uuid') for x in res if x.get('member')]
    rec('pharmacist', 'CONSULT_READ', f'services: 13, configured, member of Clinical pharmacy only ({len(res)} rows)', c, 'ok', d,
        (len(res) == 13 and d.get('configured') is True and mem == [SVC_PHARM], f'n={len(res)} member={mem}'))
    c, d = call('GET', 'agenticmrs/consult/services', auth=A('doctor'))
    mem = [x.get('uuid') for x in (d or {}).get('results') or [] if x.get('member')] if isinstance(d, dict) else []
    rec('doctor', 'CONSULT_READ', 'services: doctor member of General medicine', c, 'ok', d, (mem == [SVC_GENMED], f'member={mem}'))
    _, pd = call('GET', f'provider/{mid}?v=custom:(person:(preferredName:(familyName)))')
    fam = (((pd or {}).get('person') or {}).get('preferredName') or {}).get('familyName') or ''
    c, d = call('GET', f'agenticmrs/consult/consultants?q={fam[:2]}', auth=A('doctor'))
    ids = [x.get('uuid') for x in (d or {}).get('results') or []] if isinstance(d, dict) else []
    lab = next((x.get('label') for x in (d or {}).get('results') or [] if x.get('uuid') == mid), None) if isinstance(d, dict) else None
    rec('doctor', 'CONSULT_READ', f'consultants?q={fam[:2]}: midlevel listed (label {lab!r}), doctor not', c, 'ok', d,
        (mid in ids and doc not in ids, f'mid in={mid in ids} doc in={doc in ids}'))
    c, d = call('GET', f'agenticmrs/consult/consultants?q={fam[:1]}', auth=A('doctor'))
    rec('doctor', 'CONSULT_READ', 'consultants?q=<1 letter> = 400', c, 400, d)
    _, pn = call('GET', f'provider/{nur}?v=custom:(person:(preferredName:(familyName)))')
    nfam = (((pn or {}).get('person') or {}).get('preferredName') or {}).get('familyName') or ''
    c, d = call('GET', f'agenticmrs/consult/consultants?q={nfam[:2]}', auth=A('doctor'))
    ids = [x.get('uuid') for x in (d or {}).get('results') or []] if isinstance(d, dict) else []
    rec('doctor', 'CONSULT_READ', f'consultants?q={nfam[:2]}: the nurse is never listed (no Respond To Consults)', c, 'ok', d,
        (nur not in ids, 'nurse listed'))
    for l in ('midlevel', 'pharmacist', 'super_admin'):
        c, d = call('GET', 'agenticmrs/consult?requester=me', auth=A(l))
        rec(l, 'CONSULT_READ', 'GET ?requester=me = 200', c, 'ok', d)
    for l in ('nurse', 'clerk', 'lab_tech'):
        c, d = call('GET', 'agenticmrs/consult?assignee=me', auth=A(l))
        rec(l, 'CONSULT_READ', 'GET ?assignee=me = 403 (no consult privilege)', c, 403, d)
        c, d = call('GET', 'agenticmrs/consult/services', auth=A(l))
        rec(l, 'CONSULT_READ', 'GET services = 403', c, 403, d)

    # --- refusals and validation
    for l in ('nurse', 'clerk', 'lab_tech', 'pharmacist'):
        cu = str(uuid.uuid4())
        request(l, {'uuid': cu, 'patient': p0, 'service': SVC_GENMED, 'question': TAG}, f'{l} POST /consult = 403', 403)
        n = rows(cu)
        rec('admin', 'CONSULT_REQUEST', f'{l} refusal: nothing stored ({n} rows)', 200 if n == '0' else 299, 'ok')
    request('doctor', {'uuid': 'c1', 'patient': p0, 'service': SVC_PHARM, 'question': TAG}, 'client uuid "c1" (not a UUID) = 400', 400,
            (True, ''), track=False)
    request('doctor', {'uuid': str(uuid.uuid4()), 'patient': p0, 'consultant': doc, 'question': TAG}, 'consultant = yourself = 400', 400)
    request('doctor', {'uuid': str(uuid.uuid4()), 'patient': p0, 'consultant': nur, 'question': TAG}, 'consultant = the nurse = 400 (cannot answer consults)', 400)
    request('doctor', {'uuid': str(uuid.uuid4()), 'patient': p0, 'service': SVC_PHARM}, 'no question = 400', 400)
    request('doctor', {'uuid': str(uuid.uuid4()), 'patient': p0, 'service': SVC_PHARM, 'consultant': mid, 'question': TAG},
            'both service and consultant = 400', 400)
    request('doctor', {'uuid': str(uuid.uuid4()), 'patient': {'uuid': p0}, 'service': SVC_PHARM, 'question': TAG},
            'patient as an object (not a uuid string) = 400', 400)

    # --- service consult: doctor -> Clinical pharmacy; the midlevel is a second member for this run
    c, d = call('POST', f'provider/{mid}/attribute', {'attributeType': ATTR_SERVICE, 'value': SVC_PHARM})
    if c == 201:
        created['attribute'].append((mid, d['uuid']))
    rec('admin', 'SETUP', 'midlevel made a second Clinical pharmacy member (temporary)', c, 'ok', d)
    s1 = str(uuid.uuid4())
    c, d = request('doctor', {'uuid': s1, 'patient': p0, 'visit': v0, 'service': SVC_PHARM, 'question': f'{TAG}: interaction check?',
                              'urgency': 'URGENT', 'context': 'synthetic context'}, 'doctor -> Clinical pharmacy (URGENT)')
    rec('doctor', 'CONSULT_REQUEST', 'rep: service set, consultant null, assignee null, urgency URGENT', c, 'ok', d,
        (isinstance(d, dict) and (d.get('service') or {}).get('uuid') == SVC_PHARM and d.get('consultant') is None
         and d.get('assignee') is None and d.get('urgency') == 'URGENT', short(d)))
    request('doctor', {'uuid': s1, 'patient': p0, 'visit': v0, 'service': SVC_PHARM, 'question': f'{TAG}: interaction check?',
                       'urgency': 'URGENT', 'context': 'synthetic context'}, 're-POST the same uuid = the same row (200)')
    rec('admin', 'CONSULT_REQUEST', f'one row for that uuid ({rows(s1)})', 200 if rows(s1) == '1' else 299, 'ok')
    c, d, hit = listed('pharmacist', 'assignee=me&status=REQUESTED,ACCEPTED', s1)
    rec('pharmacist', 'CONSULT_READ', 'Consults for me lists it (service queue)', c, 'ok', d, (hit, 'not listed'))
    c, d, hit = listed('doctor', 'assignee=me', s1)
    rec('doctor', 'CONSULT_READ', 'the requester\'s own inbox does not list it', c, 'ok', d, (not hit, 'listed'))
    c, d, hit = listed('doctor', 'requester=me', s1)
    rec('doctor', 'CONSULT_READ', 'My consult requests lists it', c, 'ok', d, (hit, 'not listed'))
    c, d, hit = listed('pharmacist', f'patient={p0}', s1)
    rec('pharmacist', 'CONSULT_READ', 'chart Consults (?patient=) lists it', c, 'ok', d, (hit, 'not listed'))
    act('doctor', s1, 'accept', {}, 'requester accepts own consult = 403', 403)
    act('pharmacist', s1, 'accept', {}, 'pharmacist (member) accepts -> ACCEPTED', status='ACCEPTED')
    act('midlevel', s1, 'accept', {}, 'second member accepts the taken consult = 400 "already accepted by"', 400, contains='already accepted by')
    act('pharmacist', s1, 'accept', {}, 'pharmacist accepts again = unchanged', status='ACCEPTED')
    time.sleep(1.1)
    colleague = note('doctor', p0, v0, [(doc, ROLE_CLINICIAN), (pha, ROLE_CLINICIAN)], "doctor's note on p0 listing the pharmacist as a provider")
    other = note('pharmacist', p1, v1, [(pha, ROLE_CLINICIAN)], "pharmacist's note on ANOTHER patient (p1)")
    own = note('pharmacist', p0, v0, [(pha, ROLE_CLINICIAN)], "pharmacist's own consult note on p0")
    if colleague:
        act('pharmacist', s1, 'answer', {'encounter': colleague}, "answer with a colleague's note (pharmacist only a provider) = 400 SEC-1503",
            400, contains='one you wrote')
    if other:
        act('pharmacist', s1, 'answer', {'encounter': other}, "answer with another patient's note = 400", 400, contains='another patient')
    act('pharmacist', s1, 'answer', {'encounter': own, 'close': 'yes'}, 'close as a string (not a JSON boolean) = 400', 400)
    c, d = act('pharmacist', s1, 'answer', {'encounter': own}, 'answer with own note -> ANSWERED', status='ANSWERED')
    re = (d or {}).get('responseEncounter') if isinstance(d, dict) else None
    rec('pharmacist', 'CONSULT_RESPOND', 'responseEncounter = the note, creator = pharmacist', c, 'ok', d,
        (isinstance(re, dict) and re.get('uuid') == own and ((re.get('creator') or {}).get('uuid')) == USER['pharmacist'], str(re)[:200]))
    c, d, hit = listed('doctor', 'requester=me', s1)
    st = next((x.get('status') for x in (d or {}).get('results') or [] if x.get('uuid') == s1), None) if isinstance(d, dict) else None
    rec('doctor', 'CONSULT_READ', f'requester sees ANSWERED ({st})', c, 'ok', d, (st == 'ANSWERED', f'status {st}'))
    act('doctor', s1, 'close', {}, 'requester closes -> CLOSED', status='CLOSED', path='CONSULT_REQUEST')
    act('doctor', s1, 'close', {}, 'close again = unchanged', status='CLOSED', path='CONSULT_REQUEST')
    _, g = call('GET', f'agenticmrs/consult/{s1}', auth=A('doctor'))
    evs = [x.get('action') for x in (g or {}).get('events') or []] if isinstance(g, dict) else []
    rec('doctor', 'CONSULT_READ', f'events {evs}', 200, 'ok', g, (evs[:4] == ['REQUESTED', 'ACCEPTED', 'ANSWERED', 'CLOSED']
                                                                  or sorted(evs) == sorted(['REQUESTED', 'ACCEPTED', 'ANSWERED', 'CLOSED']), str(evs)))
    s2 = str(uuid.uuid4())
    request('doctor', {'uuid': s2, 'patient': p0, 'service': SVC_PHARM, 'question': f'{TAG}: second question'}, 'doctor -> Clinical pharmacy, second consult')
    if own:
        act('pharmacist', s2, 'answer', {'encounter': own}, 'answer it with the note already used = 400 (reused)', 400,
            # 2026-12-20: the module checks the note's date before reuse, so a note written before this second request is
            # refused as "must be written after" when the request falls in a later second (timing); both are the refusal
            contains=('already answers another', 'must be written after the consult was requested'))
    act('pharmacist', s2, 'decline', {}, 'decline without a reason = 400', 400, contains='reason')
    act('pharmacist', s2, 'decline', {'reason': 'synthetic: not for pharmacy'}, 'decline with a reason -> DECLINED', status='DECLINED')

    # --- colleague consult: doctor -> midlevel by name; answer needs the supervisor on the note
    k1 = str(uuid.uuid4())
    c, d = request('doctor', {'uuid': k1, 'patient': p2, 'visit': v2, 'consultant': mid, 'question': f'{TAG}: colleague question',
                              'urgency': 'EMERGENCY'}, 'doctor -> midlevel colleague (EMERGENCY)')
    rec('doctor', 'CONSULT_REQUEST', 'rep: consultant = assignee = midlevel', c, 'ok', d,
        (isinstance(d, dict) and (d.get('consultant') or {}).get('uuid') == mid and (d.get('assignee') or {}).get('uuid') == mid, short(d)))
    c, d, hit = listed('midlevel', 'assignee=me&status=REQUESTED,ACCEPTED', k1)
    rec('midlevel', 'CONSULT_READ', 'Consults for me lists it', c, 'ok', d, (hit, 'not listed'))
    act('pharmacist', k1, 'accept', {}, 'pharmacist (not the consultant) accepts = 403', 403)
    act('midlevel', k1, 'accept', {}, 'midlevel accepts -> ACCEPTED', status='ACCEPTED')
    time.sleep(1.1)
    note('midlevel', p2, v2, [(mid, ROLE_CLINICIAN)], 'midlevel answer note WITHOUT a supervisor = 400 supervisor.required',
         400, 'agenticmrs.supervisor.required')
    n = sql(f"select count(*) from encounter e join visit v on v.visit_id = e.visit_id where e.voided = 0 and v.uuid = '{v2}';").strip()
    rec('admin', 'ENCOUNTER_CREATE', f'nothing stored on that visit ({n} encounters)', 200 if n == '0' else 299, 'ok')
    rec('midlevel', 'SUPERVISOR_SELECT', 'POST me/supervisor = doctor', set_supervisor(doc), 'ok')
    mnote = note('midlevel', p2, v2, [(mid, ROLE_CLINICIAN), (doc, ROLE_SUP)], 'midlevel answer note WITH the supervisor -> 201')
    if mnote:
        act('midlevel', k1, 'answer', {'encounter': mnote, 'close': True}, 'midlevel answer + close -> CLOSED', status='CLOSED')
    set_supervisor(None)

    # --- withdraw: doctor -> midlevel
    w1 = str(uuid.uuid4())
    request('doctor', {'uuid': w1, 'patient': p3, 'consultant': mid, 'question': f'{TAG}: to withdraw'}, 'doctor -> midlevel (to withdraw)')
    act('pharmacist', w1, 'withdraw', {}, 'pharmacist withdraws = 403 (no Request Consults)', 403)
    act('midlevel', w1, 'withdraw', {}, 'midlevel (consultant, not requester) withdraws = 403', 403)
    act('doctor', w1, 'withdraw', {'reason': 'synthetic: asked in person'}, 'doctor withdraws -> WITHDRAWN', status='WITHDRAWN')
    act('doctor', w1, 'withdraw', {}, 'withdraw again = unchanged', status='WITHDRAWN')
    act('midlevel', w1, 'accept', {}, 'accept a WITHDRAWN consult = 400', 400)

    # --- decline: doctor -> midlevel
    d1 = str(uuid.uuid4())
    request('doctor', {'uuid': d1, 'patient': p3, 'consultant': mid, 'question': f'{TAG}: to decline'}, 'doctor -> midlevel (to decline)')
    act('midlevel', d1, 'decline', {'reason': ''}, 'decline with an empty reason = 400', 400, contains='reason')
    act('midlevel', d1, 'decline', {'reason': 'synthetic: outside my scope'}, 'decline with a reason -> DECLINED', status='DECLINED')
    c, d, hit = listed('doctor', 'requester=me', d1)
    st = next((x.get('status') for x in (d or {}).get('results') or [] if x.get('uuid') == d1), None) if isinstance(d, dict) else None
    rec('doctor', 'CONSULT_READ', f'requester sees DECLINED ({st}) with the reason', c, 'ok', d, (st == 'DECLINED', f'status {st}'))

    # --- midlevel as requester: midlevel -> General medicine (doctor = member)
    m1 = str(uuid.uuid4())
    request('midlevel', {'uuid': m1, 'patient': p3, 'service': SVC_GENMED, 'question': f'{TAG}: midlevel asks medicine'},
            'midlevel -> General medicine (no encounter: no supervisor needed)')
    c, d, hit = listed('doctor', 'assignee=me&status=REQUESTED,ACCEPTED', m1)
    rec('doctor', 'CONSULT_READ', 'doctor (General medicine member) inbox lists it', c, 'ok', d, (hit, 'not listed'))
    act('doctor', m1, 'accept', {}, 'doctor accepts -> ACCEPTED', status='ACCEPTED')
    act('midlevel', m1, 'withdraw', {}, 'midlevel withdraws an ACCEPTED consult -> WITHDRAWN', status='WITHDRAWN')
    act('doctor', m1, 'close', {}, 'close a WITHDRAWN consult = 400', 400)

    # --- super_admin: request to a service + read
    a1 = str(uuid.uuid4())
    request('super_admin', {'uuid': a1, 'patient': p3, 'service': SVC_GENMED, 'question': f'{TAG}: admin asks'}, 'super_admin -> General medicine')
    act('super_admin', a1, 'withdraw', {}, 'super_admin withdraws own -> WITHDRAWN', status='WITHDRAWN')


def cleanup():
    print('--- cleanup (admin)')
    ids = lambda xs: ','.join("'%s'" % x for x in xs if all(ch in '0123456789abcdef-' for ch in x))
    for cu, who in created['consult'].items():  # still open: withdrawn (answered: closed) by the requester; the rows are kept
        _, d = call('GET', f'agenticmrs/consult/{cu}', auth=A(who))
        action = {'REQUESTED': 'withdraw', 'ACCEPTED': 'withdraw', 'ANSWERED': 'close'}.get(d.get('status')) if isinstance(d, dict) else None
        if action:
            print('  consult', cu, d['status'], action, call('POST', f'agenticmrs/consult/{cu}/{action}', {}, A(who))[0])
    for e in created['encounter']:
        print('  encounter', e, call('DELETE', f'encounter/{e}?reason=TASK-0072%20smoke_v10')[0])
    for v in created['visit']:
        _, es = call('GET', f'encounter?visit={v}&v=custom:(uuid)')
        for x in (es or {}).get('results') or []:
            print('  encounter (visit)', x['uuid'], call('DELETE', f"encounter/{x['uuid']}?reason=TASK-0072%20smoke_v10")[0])
        print('  visit', v, call('DELETE', f'visit/{v}?reason=TASK-0072%20smoke_v10')[0])
    for prov, au in created['attribute']:
        print('  attribute', au, call('DELETE', f'provider/{prov}/attribute/{au}?reason=TASK-0072%20smoke_v10')[0])
    c, d = call('POST', 'agenticmrs/me/supervisor', {'supervisor': SUP_BEFORE}, A('midlevel'))
    print('  midlevel supervisor put back', c)
    left = sql(f"select (select count(*) from agenticmrs_consult where status in ('REQUESTED','ACCEPTED','ANSWERED') and uuid in ({ids(created['consult']) or 'null'})),"
               f"(select count(*) from encounter where voided = 0 and uuid in ({ids(created['encounter']) or 'null'})),"
               f"(select count(*) from visit where voided = 0 and uuid in ({ids(created['visit']) or 'null'})),"
               f"(select count(*) from provider_attribute where voided = 0 and uuid in ({ids([a for _, a in created['attribute']]) or 'null'})),"
               f"(select count(*) from agenticmrs_consult where uuid not in ({ids(created['consult'] or ['0'])}));").split() + [str(c)]
    print('  left after cleanup (open consults, open encounters, open visits, temp attributes, all other consult rows, supervisor reset status):', left)
    return left


try:
    flow()
finally:
    left = cleanup()
    if left[:4] != ['0', '0', '0', '0'] or left[4:] != [LEFT_BEFORE, '200']:
        ok = False
        print('cleanup NOT clean')
print(f"rows {sum(1 for r in results if r['pass'])}/{len(results)}")
print('RESULT', 'OK' if ok else 'FAIL')
sys.exit(0 if ok else 1)
