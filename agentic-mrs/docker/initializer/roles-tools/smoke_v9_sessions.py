# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""BUG-0311 two-session smoke (agenticmrsepisodes 1.5.2): the supervisor and lastCosigner are read fresh from the DB,
not from the session's cached User. Sibling of smoke_v9.py (TASK-0071).

usage: python3 -I smoke_v9_sessions.py <persona password file (.personas.local)> <results.jsonl>

Real signed-in sessions: each session = one JSESSIONID (basic auth only on the sign-in call; every later call of that
session sends the cookie and no credentials, so the server uses the User cached in that session's UserContext).
  midlevel A sets supervisor = doctor; midlevel B (signed in before the set) sees the doctor; B clears it (null);
  A GET me/supervisor = null / reason notSet; A cosign of a nurse's pending order = 400 "Choose your supervising doctor
  first…", still PENDING; B sets another eligible supervisor (not the doctor); A GET = that one; A cosign = COSIGNED,
  3 encounter providers, the B choice in "Supervising provider" (not the doctor).
  nurse A / B: B submits to the midlevel -> A cosigners/default = midlevel (lastUsed); A submits to the doctor ->
  B cosigners/default = doctor (lastUsed).
  control (known, not a pass/fail): A's own GET /session userProperties = the sign-in copy (shows the test really ran on
  a stale session copy).
Cleanup (always): sessions signed out, encounters + visits voided, open requests withdrawn by the sender
(rows kept, nothing deleted by SQL), nurse lastCosigner put back over REST, midlevel agenticmrs.defaultSupervisor CLEARED. Synthea patients only. Credentials / cookies go on curl's stdin
config, never printed. Exit 0 only if every non-known row passed.
"""
import datetime, json, subprocess, sys, uuid

GW, DB = 'agenticmrs-gateway-1', 'agenticmrs-db-1'
REST = 'http://localhost/openmrs/ws/rest/v1/'
# SEC[P2|SECRETS|SEC-0007]: dev-default admin credentials used for the local dev stack only (same as Makefile); read from a secret store before any shared use
ADMIN = 'admin:Admin123'
pw = json.load(open(sys.argv[1]))['password']
out = open(sys.argv[2], 'a')
RUN = datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ')
TAG = 'BUG-0311 smoke_v9_sessions (synthetic)'
ET_ORDER = '39da3525-afe4-45ff-8977-c53b7b359158'
ROLE_CLINICIAN = '240b26f9-dd88-4172-823d-4a8bfeb7841f'
ROLE_SUP = '5c0a1f57-0071-4a10-9a05-000000000001'
CARE_OUT = '6f0c9a92-6f24-11e3-af88-005056821db0'
C_HB = '21AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
SUP_KEY, LAST_KEY = 'agenticmrs.defaultSupervisor', 'agenticmrs.lastCosigner'
now = lambda: datetime.datetime.now(datetime.timezone.utc)
ts = lambda d: d.strftime('%Y-%m-%dT%H:%M:%S.000+0000')


def A(login):
    return ADMIN if login == 'admin' else f'{login}:{pw}'


class Session:
    """One signed-in session (cookie jar of one JSESSIONID). auth only for the sign-in call."""

    def __init__(self, login, name):
        self.login, self.name, self.cookie = login, name, None
        c, d = self.call('GET', 'session?v=custom:(authenticated,user:(uuid),currentProvider:(uuid))', auth=A(login))
        if c != 200 or not (d or {}).get('authenticated') or not self.cookie:
            raise SystemExit(f'sign-in {name} failed {c}')
        self.user, self.provider = d['user']['uuid'], (d.get('currentProvider') or {}).get('uuid')
        c2, d2 = self.call('GET', 'session?v=custom:(authenticated,user:(uuid))')
        if c2 != 200 or not (d2 or {}).get('authenticated') or d2['user']['uuid'] != self.user:
            raise SystemExit(f'session {name}: cookie-only call is not authenticated ({c2})')

    def call(self, method, url, body=None, auth=None):
        return call(method, url, body, auth=auth, sess=self)

    def close(self):
        if self.cookie:
            c, _ = self.call('DELETE', 'session')
            print(f'  sign-out {self.name}', c)


def call(method, url, body=None, auth=ADMIN, sess=None):
    full = url if url.startswith('http') else REST + url
    cmd = ['docker', 'exec', '-i', GW, 'curl', '-s', '-D', '-', '-X', method, '-w', '\n%{http_code}', '-K', '-',
           '-H', 'Accept: application/json']
    if body is not None:
        cmd += ['-H', 'Content-Type: application/json', '--data-binary', json.dumps(body)]  # synthetic data only
    cmd.append(full)
    cfg = ''
    if auth:
        cfg += f'user = "{auth}"\n'
    if sess is not None and sess.cookie:
        cfg += f'header = "Cookie: JSESSIONID={sess.cookie}"\n'
    r = subprocess.run(cmd, input=cfg.encode(), capture_output=True, check=True).stdout.decode()
    rest, _, code = r.rpartition('\n')
    # headers block(s) first (-D -), then the body
    head, body_text = '', rest
    while body_text.startswith('HTTP/'):
        h, sep, body_text = body_text.partition('\r\n\r\n')
        head += h + '\n'
        if not sep:
            break
    if sess is not None:
        for line in head.splitlines():
            if line.lower().startswith('set-cookie:') and 'JSESSIONID=' in line:
                sess.cookie = line.split('JSESSIONID=', 1)[1].split(';', 1)[0].strip()
    try:
        data = json.loads(body_text) if body_text.strip() else None
    except ValueError:
        data = body_text[:300]
    return int(code), data


def sql(q):
    r = subprocess.run(['docker', 'exec', '-i', DB, 'sh', '-c', 'mysql -uroot -p"${MYSQL_ROOT_PASSWORD:-openmrs}" openmrs -N'],
                       input=q.encode(), capture_output=True)
    if r.returncode:
        print('  SQL error', r.stderr.decode()[:300])
    return r.stdout.decode()


def prop(user_uuid, key):
    return sql(f"select up.property_value from user_property up join users u on u.user_id = up.user_id"
               f" where u.uuid = '{user_uuid}' and up.property = '{key}';").strip() or None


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
    """expect 'ok' (2xx), or an int / tuple of ints. check = (bool, why)."""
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
    print(('KNOWN ' if known else ('PASS ' if passed else 'FAIL ')) + f"{who:11} {path:20} {step:78} {code} (expect {row['expect']})"
          + ('' if passed and exp is None and not known else '  ' + row.get('body', '')))
    return passed


created = {'visit': [], 'encounter': [], 'pending': {}}
sessions = []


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


def basket(patient, visit, nurse_prov):
    return {'patient': patient, 'encounterType': ET_ORDER, 'visit': visit, 'location': LOCATION,
            'encounterProviders': [{'provider': nurse_prov, 'encounterRole': ROLE_CLINICIAN}], 'obs': [],
            'orders': [{'type': 'testorder', 'action': 'NEW', 'patient': patient, 'careSetting': CARE_OUT,
                        'orderer': nurse_prov, 'concept': C_HB, 'urgency': 'ROUTINE'}]}


def submit(sess, cosigner, patient, visit, step):
    pu = str(uuid.uuid4())
    c, d = sess.call('POST', 'agenticmrs/pendingorder',
                     {'uuid': pu, 'cosigner': cosigner, 'note': TAG, 'basket': basket(patient, visit, sess.provider)})
    rec(sess.name, 'PENDING_ORDER_SUBMIT', step, c, 'ok', d, (isinstance(d, dict) and d.get('status') == 'PENDING', short(d)))
    if 200 <= c < 300:
        created['pending'][pu] = sess.login
        return pu
    return None


def enc_providers(euuid):
    _, ed = call('GET', f'encounter/{euuid}?v=custom:(uuid,encounterProviders:(voided,provider:(uuid),encounterRole:(uuid)))')
    return [((x.get('provider') or {}).get('uuid'), (x.get('encounterRole') or {}).get('uuid'))
            for x in (ed or {}).get('encounterProviders') or [] if not x.get('voided')]


def sup_of(d):
    return ((d or {}).get('supervisor') or {}).get('uuid') if isinstance(d, dict) else None


def default_cosigner(d):
    return (((d or {}).get('cosigner') or {}).get('uuid'), (d or {}).get('source')) if isinstance(d, dict) else (None, None)


_, vt = call('GET', 'visittype?v=custom:(uuid,display)')
VISIT_TYPE = next((x['uuid'] for x in vt['results'] if x['display'] == 'Facility Visit'), vt['results'][0]['uuid'])
_, locs = call('GET', 'location?tag=Visit%20Location&v=custom:(uuid)&limit=1')
LOCATION = locs['results'][0]['uuid']


def flow():
    global NURSE_USER, MID_USER
    # sign in: 2 midlevel sessions + 2 nurse sessions, all BEFORE any write (each caches its User at sign-in)
    mA, mB = Session('midlevel', 'midlevel-A'), Session('midlevel', 'midlevel-B')
    nA, nB = Session('nurse', 'nurse-A'), Session('nurse', 'nurse-B')
    sessions.extend([mA, mB, nA, nB])
    MID_USER, NURSE_USER = mA.user, nA.user
    LAST_BEFORE[NURSE_USER] = prop(NURSE_USER, LAST_KEY)
    rec('admin', 'SESSIONS', 'midlevel A / B and nurse A / B: 4 distinct cookie-only sessions', 200, 'ok', None,
        (len({s.cookie for s in sessions}) == 4 and mA.user == mB.user and nA.user == nB.user, 'cookies not distinct'))
    _, dd = call('GET', 'session?v=custom:(currentProvider:(uuid))', auth=A('doctor'))
    doc, mid = ((dd or {}).get('currentProvider') or {}).get('uuid'), mA.provider
    # another eligible supervisor: from the midlevel's own candidate list, not the doctor, not the midlevel
    _, pd = call('GET', f'provider/{doc}?v=custom:(person:(preferredName:(familyName)))')
    fam = (((pd or {}).get('person') or {}).get('preferredName') or {}).get('familyName') or ''
    other, other_label = None, None
    for q in [fam[:2], 'Te', 'Cl', 'Ad', 'Su', 'Lo']:
        _, d = mA.call('GET', f'agenticmrs/supervisor/candidates?q={q}')
        for x in (d or {}).get('results') or [] if isinstance(d, dict) else []:
            if x.get('uuid') not in (doc, mid):
                other, other_label = x['uuid'], f"{x.get('display')} · {x.get('label')}"
                break
        if other:
            break
    rec('midlevel-A', 'SUPERVISOR_SELECT', f'a second eligible supervisor found ({other_label})', 200 if other else 299, 'ok',
        None if other else {'error': {'message': 'no second candidate'}})
    if not other:
        return
    p0, p1 = patients
    v0, v1 = admin_visit(p0), admin_visit(p1)

    # --- supervisor set in A is seen by B
    c, d = mA.call('POST', 'agenticmrs/me/supervisor', {'supervisor': doc})
    rec('midlevel-A', 'SUPERVISOR_SELECT', 'A POST me/supervisor = doctor -> 200', c, 'ok', d, (sup_of(d) == doc, short(d)))
    c, d = mB.call('GET', 'agenticmrs/me/supervisor')
    rec('midlevel-B', 'SUPERVISOR_SELECT', 'B (signed in before the set) GET me/supervisor = doctor', c, 'ok', d,
        (sup_of(d) == doc, short(d)))
    # --- B clears; A sees notSet
    c, d = mB.call('POST', 'agenticmrs/me/supervisor', {'supervisor': None})
    rec('midlevel-B', 'SUPERVISOR_SELECT', 'B POST me/supervisor null -> 200 cleared', c, 'ok', d,
        (isinstance(d, dict) and d.get('supervisor') is None, short(d)))
    rec('admin', 'DB', f'DB {SUP_KEY} after B cleared = none', 200, 'ok', None,
        (prop(MID_USER, SUP_KEY) in (None, ''), f'db {prop(MID_USER, SUP_KEY)!r}'))
    c, d = mA.call('GET', 'agenticmrs/me/supervisor')
    rec('midlevel-A', 'SUPERVISOR_SELECT', 'A GET me/supervisor after B cleared = null, reason notSet', c, 'ok', d,
        (isinstance(d, dict) and d.get('supervisor') is None and d.get('reason') == 'notSet' and d.get('required') is True, short(d)))
    c, d = mA.call('GET', 'session?v=custom:(user:(userProperties))')
    cached = (((d or {}).get('user') or {}).get('userProperties') or {}).get(SUP_KEY) if isinstance(d, dict) else None
    rec('midlevel-A', 'CONTROL', f'control: A session copy of {SUP_KEY} = {"doctor (stale, as expected)" if cached == doc else repr(cached)}',
        c, 'ok', {'error': {'message': f'session copy {"stale" if cached == doc else "not stale"}'}}, known='control')
    # --- nurse B submits to the midlevel; nurse A's default cosigner = midlevel (lastCosigner fresh)
    pu1 = submit(nB, mid, p0, v0, 'nurse B submits a test order to the midlevel')
    c, d = nA.call('GET', 'agenticmrs/pendingorder/cosigners/default')
    rec('nurse-A', 'PENDING_ORDER_SUBMIT', 'nurse A cosigners/default after B used the midlevel = midlevel (lastUsed)', c, 'ok', d,
        (default_cosigner(d) == (mid, 'lastUsed'), f'got {default_cosigner(d)}'))
    if not pu1:
        return
    # --- A cosign with no supervisor (cleared in B) = 400
    c, d = mA.call('POST', f'agenticmrs/pendingorder/{pu1}/cosign', {})
    msg = ((d or {}).get('error') or {}).get('message') if isinstance(d, dict) else ''
    rec('midlevel-A', 'PENDING_ORDER_DECIDE', 'A cosign after B cleared = 400 "Choose your supervising doctor first…"', c, 400, d,
        ('choose your supervising doctor first' in (msg or '').lower(), f'message {msg!r}'))
    _, g = call('GET', f'agenticmrs/pendingorder/{pu1}', auth=A('nurse'))
    rec('nurse', 'PENDING_ORDER_READ', 'still PENDING after the refusal', 200, 'ok', g,
        (isinstance(g, dict) and g.get('status') == 'PENDING', short(g)))
    # --- B sets another eligible supervisor; A sees it and its cosign records it
    c, d = mB.call('POST', 'agenticmrs/me/supervisor', {'supervisor': other})
    rec('midlevel-B', 'SUPERVISOR_SELECT', 'B POST me/supervisor = the second supervisor -> 200', c, 'ok', d, (sup_of(d) == other, short(d)))
    c, d = mA.call('GET', 'agenticmrs/me/supervisor')
    rec('midlevel-A', 'SUPERVISOR_SELECT', 'A GET me/supervisor = the second supervisor (B\'s choice)', c, 'ok', d,
        (sup_of(d) == other, short(d)))
    c, d = mA.call('POST', f'agenticmrs/pendingorder/{pu1}/cosign', {})
    enc_u = ((d or {}).get('encounter') or {}).get('uuid') if isinstance(d, dict) else None
    rec('midlevel-A', 'PENDING_ORDER_DECIDE', 'A cosign -> COSIGNED', c, 'ok', d,
        (isinstance(d, dict) and (d.get('pendingOrder') or {}).get('status') == 'COSIGNED' and bool(enc_u), short(d)))
    if enc_u:
        created['encounter'].append(enc_u)
        pr = enc_providers(enc_u)
        rec('admin', 'PENDING_ORDER_DECIDE', 'cosigned encounter: 3 providers, B\'s choice as Supervising provider, not the doctor', 200, 'ok', None,
            (len(pr) == 3 and {mid, nB.provider, other} == {p for p, _ in pr} and (other, ROLE_SUP) in pr and doc not in {p for p, _ in pr},
             f'providers {pr}'))
    # --- nurse A submits to the doctor; nurse B's default = doctor
    submit(nA, doc, p1, v1, 'nurse A submits a test order to the doctor')
    c, d = nB.call('GET', 'agenticmrs/pendingorder/cosigners/default')
    rec('nurse-B', 'PENDING_ORDER_SUBMIT', 'nurse B cosigners/default after A used the doctor = doctor (lastUsed)', c, 'ok', d,
        (default_cosigner(d) == (doc, 'lastUsed'), f'got {default_cosigner(d)}'))
    rec('admin', 'DB', f'DB nurse {LAST_KEY} = doctor', 200, 'ok', None,
        (prop(NURSE_USER, LAST_KEY) == doc, f'db {prop(NURSE_USER, LAST_KEY)!r}'))
    # --- A (stale copy) clears; B sees it (write from the stale session goes to a fresh user, no 500)
    c, d = mA.call('POST', 'agenticmrs/me/supervisor', {'supervisor': None})
    rec('midlevel-A', 'SUPERVISOR_SELECT', 'A (stale copy) POST me/supervisor null -> 200', c, 'ok', d,
        (isinstance(d, dict) and d.get('supervisor') is None, short(d)))
    c, d = mB.call('GET', 'agenticmrs/me/supervisor')
    rec('midlevel-B', 'SUPERVISOR_SELECT', 'B GET me/supervisor after A cleared = null, notSet', c, 'ok', d,
        (isinstance(d, dict) and d.get('supervisor') is None and d.get('reason') == 'notSet', short(d)))


LAST_BEFORE = {}
NURSE_USER = MID_USER = None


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
            print('  pending', pu, d['status'], 'withdraw', call('POST', f'agenticmrs/pendingorder/{pu}/withdraw', {'reason': 'BUG-0311 clean-up'}, auth=A(who))[0])


def cleanup():
    print('--- cleanup (admin)')
    for s in sessions:
        try:
            s.close()
        except Exception as e:  # keep cleaning
            print('  sign-out failed', s.name, type(e).__name__)
    for e in created['encounter']:
        print('  encounter', e, call('DELETE', f'encounter/{e}?reason=BUG-0311%20smoke')[0])
    for v in created['visit']:
        _, es = call('GET', f'encounter?visit={v}&v=custom:(uuid)')
        for x in (es or {}).get('results') or []:
            print('  encounter (visit)', x['uuid'], call('DELETE', f"encounter/{x['uuid']}?reason=BUG-0311%20smoke")[0])
        print('  visit', v, call('DELETE', f'visit/{v}?reason=BUG-0311%20smoke')[0])
    ids = lambda xs: ','.join("'%s'" % x for x in xs if all(ch in '0123456789abcdef-' for ch in x))
    withdraw_open()
    restored = {uid: put_property(uid, LAST_KEY, before) for uid, before in LAST_BEFORE.items()}
    c, d = call('POST', 'agenticmrs/me/supervisor', {'supervisor': None}, auth=A('midlevel'))
    print('  midlevel me/supervisor cleared', c, short(d))
    mu = MID_USER or ''
    left = sql(f"select (select count(*) from agenticmrs_pending_order p where p.status in ('PENDING','RETURNED') and p.uuid in ({ids(created['pending']) or 'null'}) and not exists (select 1 from agenticmrs_pending_order n where n.previous_pending_order_id = p.pending_order_id)),"
               f"(select count(*) from encounter where voided = 0 and uuid in ({ids(created['encounter']) or 'null'})),"
               f"(select count(*) from visit where voided = 0 and uuid in ({ids(created['visit']) or 'null'})),"
               f"(select count(*) from user_property up join users u on u.user_id = up.user_id where u.uuid = '{mu}'"
               f" and up.property = '{SUP_KEY}' and up.property_value <> '');").split()
    print('  left after cleanup (open requests, open encounters, open visits, midlevel supervisor set):', left,
          '| nurse lastCosigner restored:', restored)
    return left, all(restored.values())


patients = pick_patients(2)
print('setup', json.dumps({'run': RUN, 'location': LOCATION, 'patients': patients}))
try:
    flow()
finally:
    left, restored = cleanup()
    if left != ['0', '0', '0', '0'] or not restored:
        ok = False
        print('cleanup NOT clean')
n = [r for r in results if not r.get('known')]
print(f"rows {sum(1 for r in n if r['pass'])}/{len(n)}, known {sum(1 for r in results if r.get('known'))}")
print('RESULT', 'OK' if ok else 'FAIL')
sys.exit(0 if ok else 1)
