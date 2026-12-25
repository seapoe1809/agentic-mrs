# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""TASK-0086 live smoke of the credentialer persona (roles v13). SYNTHETIC data only. Run AFTER roles v13 + the
persona-credentialer login exist, never during a ui-tester run.

usage: python3 smoke_credentialer.py <persona password file (.personas.local)> <results.jsonl>   (no -I needed; stdlib only)
  persona-credentialer (cookie session for uploads, SEC-1781):
    session roles == [Organizational: Credentialer], holds View + Manage Credentials, no write privilege besides them;
    credentialing: GET /config, /providers?q=AMRS-DR-0001, POST /credential (DEA, generated number), POST
    /credential/{uuid} (edit notes), POST /document (generated PDF on the credential), GET /document/{uuid}/file
    (sha256), POST /document/{uuid}/extraction (accepted, synthetic fields), POST /reference + GET mailto, GET /alerts;
    chart read: GET /patient?q=, /patient/{uuid}?v=full, /encounter?patient=, /obs?patient=, /order?patient=,
    /patient/{uuid}/allergy, /attachment?patient=  = 200;
    must fail 403: POST /order, POST /encounter, POST /obs, POST /agenticmrs/pendingorder, POST /user (create),
    POST /user/{own} roles, POST /role/{own role} description, POST /provider (create). Every refused body is
    harmless if it were accepted (own roles / own description re-sent; anything created is voided in cleanup).
  nurse: GET credentialing /config = 403 (unchanged by v13).
  Cleanup: credentialer voids its own document / reference / credential (Manage Credentials); anything a 403 row
  unexpectedly created is voided / retired as super_admin. Base URL: AGENTICMRS_URL (default http://localhost/openmrs).
  Passwords never printed.
"""
import base64, hashlib, io, json, os, sys, time, urllib.error, urllib.request, uuid

BASE = os.environ.get('AGENTICMRS_URL', 'http://localhost/openmrs')
R = BASE + '/ws/rest/v1'
C = R + '/agenticmrs/credentialing'
PW = json.load(open(sys.argv[1]))['password']
OUT = open(sys.argv[2], 'w')
U, A, N = 'persona-credentialer', 'super_admin', 'nurse'
ROLE = 'Organizational: Credentialer'
ROLE_UUID = '5c0a1f57-0086-4a10-9a01-000000000001'
WRITE_PREFIXES = ("Add ", "Edit ", "Delete ", "Remove ", "Manage ", "Purge ", "Create ", "Assign ", "Task: ", "Form Entry",
                  "App: ", "Upload ", "Import ", "AgenticMRS: ")
CRED = {'AgenticMRS: View Credentials', 'AgenticMRS: Manage Credentials'}
rows = []
_COOKIES = {}


def req(user, method, url, body=None, ctype=None, cookie=None, raw=False):
    h = {'Accept': 'application/json'}
    if cookie:
        h['Cookie'] = cookie
    else:
        h['Authorization'] = 'Basic ' + base64.b64encode(f'{user}:{PW}'.encode()).decode()
    data = None
    if body is not None:
        if isinstance(body, (bytes, bytearray)):
            data = bytes(body); h['Content-Type'] = ctype
        else:
            data = json.dumps(body).encode(); h['Content-Type'] = 'application/json'
    r = urllib.request.Request(url, data=data, method=method, headers=h)
    try:
        with urllib.request.urlopen(r, timeout=300) as resp:
            b, st, hd = resp.read(), resp.status, dict(resp.headers)
    except urllib.error.HTTPError as e:
        b, st, hd = e.read(), e.code, dict(e.headers)
    if raw:
        return st, b, hd
    try:
        return st, json.loads(b or b'null'), hd
    except ValueError:
        return st, {'_text': b[:200].decode('utf8', 'replace')}, hd


def cookie_of(user):
    if user not in _COOKIES:
        st, s, hd = req(user, 'GET', R + '/session')
        _COOKIES[user] = '; '.join(c.split(';')[0] for k, c in hd.items() if k.lower() == 'set-cookie') or ''
    return _COOKIES[user]


def check(step, persona, status, expect, ok=None, note=''):
    p = (status in expect) if ok is None else ok
    rows.append({'step': step, 'persona': persona, 'status': status, 'expect': '/'.join(map(str, expect)), 'pass': p, 'note': note})
    OUT.write(json.dumps(rows[-1]) + '\n'); OUT.flush()
    print(f"{'PASS' if p else 'FAIL'} {persona:20s} {step:52s} {status} (expect {'/'.join(map(str, expect))}) {note}")
    return p


def multipart(fields, fname, fbytes, fmime):
    b = '----amrs' + uuid.uuid4().hex
    out = io.BytesIO()
    for k, v in fields.items():
        out.write(f'--{b}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode())
    out.write(f'--{b}\r\nContent-Disposition: form-data; name="file"; filename="{fname}"\r\nContent-Type: {fmime}\r\n\r\n'.encode())
    out.write(fbytes); out.write(f'\r\n--{b}--\r\n'.encode())
    return out.getvalue(), f'multipart/form-data; boundary={b}'


def dea(prefix, six):
    d = [int(x) for x in six]
    return f'{prefix}{six}{(d[0] + d[2] + d[4] + 2 * (d[1] + d[3] + d[5])) % 10}'


def pdf_bytes():
    return (b'%PDF-1.4\n% SYNTHETIC TEST DOCUMENT (TASK-0086 credentialer smoke), not a real record\n'
            b'1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n'
            b'3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n')


ref = lambda x: (x or {}).get('uuid')
kb = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', '..', 'knowledgebase', 'credentialing', 'providers.json')))
P = next(p for p in kb['providers'] if p['identifier'] == 'AMRS-DR-0001')
created = {'credential': [], 'document': [], 'reference': []}
stray = []  # (path, uuid) created by a row that should have been refused
try:
    # session
    st, s, _ = req(U, 'GET', R + '/session?v=custom:(authenticated,user:(uuid,person:(uuid),roles:(display),privileges:(display)))')
    user = s.get('user') or {}
    roles = sorted(r['display'] for r in user.get('roles') or [])
    privs = {p['display'] for p in user.get('privileges') or []}
    writes = sorted(x for x in privs if x.startswith(WRITE_PREFIXES) and x not in CRED)
    check('session roles + privileges', U, st, [200], ok=(st == 200 and roles == [ROLE] and CRED <= privs and not writes),
          note=f'roles={roles} privileges={len(privs)} writesOutsideCred={writes}')
    MY_UUID = user.get('uuid')
    MY_PERSON = (user.get('person') or {}).get('uuid')
    # credentialing writes
    st, cfg, _ = req(U, 'GET', C + '/config')
    check('credentialing config', U, st, [200], ok=(st == 200 and cfg.get('configured') is True))
    st, pr, _ = req(U, 'GET', C + '/providers?q=' + P['identifier'])
    res = [r for r in (pr.get('results') or []) if r['provider'].get('identifier') == P['identifier']]
    check('credentialing providers?q=', U, st, [200], ok=(st == 200 and len(res) == 1))
    PU = res[0]['provider']['uuid']
    num = dea('B' + P['family'][0].upper(), '%06d' % ((int(time.time()) + 7) % 1000000))
    cu = str(uuid.uuid4())
    body = {'uuid': cu, 'provider': PU, 'type': 'dea', 'number': num, 'jurisdiction': 'Testland', 'issuedOn': '2025-01-01',
            'expiresOn': time.strftime('%Y-%m-%d', time.gmtime(time.time() + 45 * 86400)), 'deaSchedules': ['2', '3', '4', '5'],
            'notes': 'SYNTHETIC credentialer smoke (TASK-0086), void after'}
    st, cr, _ = req(U, 'POST', C + '/credential', body)
    if st == 201:
        created['credential'].append(cu)
    check('credential add (DEA)', U, st, [201], note=f"effectiveStatus={cr.get('effectiveStatus')}")
    # partial update (TASK-0077 contract): only the changed field; re-sending uuid / provider / type is a 400 for every login
    st, ce, _ = req(U, 'POST', C + f'/credential/{cu}', {'notes': 'SYNTHETIC credentialer smoke (TASK-0086), edited'})
    check('credential edit (notes)', U, st, [200], ok=(st == 200 and (ce.get('notes') or '').endswith('edited')))
    pdf = pdf_bytes()
    mp, ct = multipart({'provider': PU, 'credential': cu, 'title': 'SYNTHETIC DEA (credentialer smoke)'}, 'cred-smoke.pdf', pdf, 'application/pdf')
    st, d1, _ = req(U, 'POST', C + '/document', mp, ct, cookie=cookie_of(U))
    if st == 201:
        created['document'].append(d1['uuid'])
    check('document upload PDF (cookie session)', U, st, [201], ok=(st == 201 and d1.get('sha256') == hashlib.sha256(pdf).hexdigest()))
    if created['document']:
        du = created['document'][0]
        st, b, hd = req(U, 'GET', C + f'/document/{du}/file', raw=True)
        check('document download', U, st, [200], ok=(st == 200 and hashlib.sha256(b).hexdigest() == hashlib.sha256(pdf).hexdigest()))
        xb = {'accepted': True, 'engine': 'smoke', 'model': 'synthetic',
              'fields': {'number': num, 'holderName': 'Test Doctor-One', 'expiresOn': body['expiresOn']}, 'confidence': {'number': 0.9}}
        st, x, _ = req(U, 'POST', C + f'/document/{du}/extraction', xb)
        check('extraction accept', U, st, [200], ok=(st == 200 and bool(((x or {}).get('extraction') or {}).get('acceptedBy'))))
    ru = str(uuid.uuid4())
    st, rf, _ = req(U, 'POST', C + '/reference', {'uuid': ru, 'provider': PU, 'refereeName': 'Test Referee-Two', 'refereeRole': 'Medical Director (synthetic)',
                                                  'refereeEmail': 'referee-two@example.org', 'relationship': 'supervisor', 'notes': 'SYNTHETIC smoke'})
    if st == 201:
        created['reference'].append(ru)
    check('reference add', U, st, [201])
    st, mt, _ = req(U, 'GET', C + f'/reference/{ru}/mailto')
    check('reference mailto', U, st, [200], ok=(st == 200 and (mt.get('href') or '').startswith('mailto:referee-two@example.org?')))
    st, al, _ = req(U, 'GET', C + '/alerts')
    check('alerts', U, st, [200], note=f"counts={al.get('counts')}")
    # chart read
    st, pts, _ = req(U, 'GET', R + '/patient?q=Test&v=custom:(uuid)&limit=10')
    pts = [p['uuid'] for p in (pts.get('results') or [])]
    check('patient search', U, st, [200], ok=(st == 200 and bool(pts)), note=f'{len(pts)} found')
    PT, ENC, ORD, OBS = None, None, None, None
    for pu in pts:
        st_o, od, _ = req(U, 'GET', R + f'/order?patient={pu}&v=full&limit=1')
        st_e, en, _ = req(U, 'GET', R + f'/encounter?patient={pu}&v=full&limit=1')
        st_b, ob, _ = req(U, 'GET', R + f'/obs?patient={pu}&v=full&limit=50')
        # a numeric leaf obs, so the copied body passes ObsValidator and only authorization can refuse it (REST validates
        # before the service's @Authorized check: a null-value group obs gives 400, which proves nothing)
        num_obs = [o for o in (ob.get('results') or []) if isinstance(o.get('value'), (int, float)) and not o.get('groupMembers')]
        if (od.get('results') or []) and (en.get('results') or []) and num_obs:
            PT, ORD, ENC, OBS = pu, od['results'][0], en['results'][0], num_obs[0]
            break
    check('find a synthetic patient with orders + encounters + obs (reads)', U, 200 if PT else 0, [200], note=f'patient={PT}')
    if PT:
        for step, path in [('patient full', f'/patient/{PT}?v=full'), ('encounters', f'/encounter?patient={PT}'),
                           ('obs', f'/obs?patient={PT}&limit=5'), ('orders', f'/order?patient={PT}'),
                           ('allergies', f'/patient/{PT}/allergy'), ('attachments', f'/attachment?patient={PT}&includeEncounterless=true')]:
            st, _, _ = req(U, 'GET', R + path)
            # allergies: 204 = no allergy list recorded for the patient (same answer for super_admin); 403 still fails
            check(f'chart read: {step}', U, st, [200, 204] if step == 'allergies' else [200])
        # must be refused (403): bodies copied from existing synthetic records, so only authorization can refuse them
        ob = {'type': ORD.get('type') or 'testorder', 'patient': PT, 'concept': ref(ORD.get('concept')), 'encounter': ref(ENC),
              'orderer': ref(ORD.get('orderer')), 'careSetting': ref(ORD.get('careSetting')), 'action': 'NEW', 'urgency': 'ROUTINE'}
        if ob['type'] == 'drugorder':
            ob.update({'drug': ref(ORD.get('drug')), 'dosingType': ORD.get('dosingType'), 'dose': ORD.get('dose'), 'doseUnits': ref(ORD.get('doseUnits')),
                       'route': ref(ORD.get('route')), 'frequency': ref(ORD.get('frequency')), 'quantity': ORD.get('quantity'),
                       'quantityUnits': ref(ORD.get('quantityUnits')), 'numRefills': 0})
        st, x, _ = req(U, 'POST', R + '/order', ob)
        if st in (200, 201):
            stray.append(('/order', x.get('uuid')))
        check('order create refused', U, st, [403], note=json.dumps(x)[:100] if st != 403 else '')
        st, x, _ = req(U, 'POST', R + '/encounter', {'patient': PT, 'encounterType': ref(ENC.get('encounterType')), 'location': ref(ENC.get('location')),
                                                     'encounterDatetime': time.strftime('%Y-%m-%dT%H:%M:%S.000+0000', time.gmtime(time.time() - 60))})
        if st in (200, 201):
            stray.append(('/encounter', x.get('uuid')))
        check('encounter create refused', U, st, [403], note=json.dumps(x)[:100] if st != 403 else '')
        val = OBS.get('value')
        st, x, _ = req(U, 'POST', R + '/obs', {'person': PT, 'concept': ref(OBS.get('concept')), 'encounter': ref(OBS.get('encounter')),
                                               'obsDatetime': OBS.get('obsDatetime'), 'value': ref(val) if isinstance(val, dict) else val})
        if st in (200, 201):
            stray.append(('/obs', x.get('uuid')))
        check('obs create refused', U, st, [403], note=json.dumps(x)[:100] if st != 403 else '')
        st, x, _ = req(U, 'POST', R + f"/obs/{OBS['uuid']}", {'comment': 'SYNTHETIC smoke edit must be refused'})
        check('obs edit refused', U, st, [403], note=json.dumps(x)[:100] if st != 403 else '')
        # the controller's body shape (smoke_v8.py submit / basket), so the service's Submit Orders For Cosign check decides
        pb = {'uuid': str(uuid.uuid4()), 'patient': PT, 'cosigner': ref(ORD.get('orderer')), 'note': 'SYNTHETIC credentialer smoke (TASK-0086)',
              'basket': {'patient': PT, 'encounterType': ref(ENC.get('encounterType')), 'location': ref(ENC.get('location')),
                         'encounterProviders': [], 'obs': [], 'orders': [ob]}}
        st, x, _ = req(U, 'POST', R + '/agenticmrs/pendingorder', pb)
        if st in (200, 201):
            stray.append(('/agenticmrs/pendingorder', x.get('uuid')))
        check('pending order (cosign) submit refused', U, st, [403], note=json.dumps(x)[:100] if st != 403 else '')
    # admin writes
    st, x, _ = req(U, 'POST', R + '/user', {'username': 'zzsmoke-cred-' + uuid.uuid4().hex[:6], 'password': 'Zz' + uuid.uuid4().hex + '9',
                                            'person': {'names': [{'givenName': 'Test', 'familyName': 'Refused'}], 'gender': 'U'}, 'roles': []})
    if st in (200, 201):
        stray.append(('/user', x.get('uuid')))
    check('user create refused', U, st, [403], note=json.dumps(x)[:100] if st != 403 else '')
    if MY_UUID:
        st, x, _ = req(U, 'POST', R + f'/user/{MY_UUID}', {'roles': [ROLE_UUID]})  # own roles re-sent: harmless if accepted
        check('own user roles edit refused', U, st, [403], note=json.dumps(x)[:100] if st != 403 else '')
    st, rl, _ = req(U, 'GET', R + f'/role/{ROLE_UUID}?v=full')
    st, x, _ = req(U, 'POST', R + f'/role/{ROLE_UUID}', {'description': rl.get('description')})  # same text: harmless if accepted
    check('role edit refused', U, st, [403], note=json.dumps(x)[:100] if st != 403 else '')
    st, x, _ = req(U, 'POST', R + '/provider', {'person': MY_PERSON, 'identifier': 'ZZSMOKE-' + uuid.uuid4().hex[:6]})
    if st in (200, 201):
        stray.append(('/provider', x.get('uuid')))
    check('provider create refused', U, st, [403], note=json.dumps(x)[:100] if st != 403 else '')
    # nurse regression
    st, _, _ = req(N, 'GET', C + '/config')
    check('nurse credentialing config (unchanged)', N, st, [403])
finally:
    for d in created['document']:
        st, _, _ = req(U, 'DELETE', C + f'/document/{d}?reason=smoke%20cleanup')
        check('cleanup void document', U, st, [204])
    for r in created['reference']:
        st, _, _ = req(U, 'DELETE', C + f'/reference/{r}?reason=smoke%20cleanup')
        check('cleanup void reference', U, st, [204])
    for c in created['credential']:
        st, _, _ = req(U, 'DELETE', C + f'/credential/{c}?reason=smoke%20cleanup')
        check('cleanup void credential', U, st, [204])
    for path, u in stray:
        if u:
            st, _, _ = req(A, 'DELETE', R + f'{path}/{u}?reason=TASK-0086%20smoke%20stray')
            check(f'cleanup stray {path} (should not exist)', A, st, [204], ok=False)
    n = sum(1 for r in rows if r['pass'])
    print(f"RESULT {'OK' if n == len(rows) else 'FAIL'} {n}/{len(rows)}")
