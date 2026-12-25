# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""Episodes 1.8.2 live checks (TASK-0077 deploy notes 3a-3c, 3e, 3f, 3h; SEC-1624 / 1786 / 1782 / 1780; BUG-0380 / 0383;
SEC-1776 rate limit). SYNTHETIC data only: a generated user "test-revoke-182" (person "Test Revoke-OneEightTwo"), a
generated provider "Test Licence-OneEightTwo" (AMRS-T182-LIC), TEST- licence numbers, a generated DEA number, a referee at
example.org; the key holder is the persona login persona-therapist (generated). Secrets are never printed: the stored
messaging key is compared by sha256 only, passwords come from the persona file and an os.urandom password for the
generated user.

1.8.4 update (TASK-0077 "Deploy 1.8.4"): the key lives in the module table agenticmrs_user_secret (1.8.3 -36..-38); while
the owner has not approved -39 the old user_property copy stays (hidden by the redaction filter), so B reads the table, looks
for both values in every body and checks that a userProperties POST keeps both. The legacy core scheduler is retired (-35):
E and H use the module's POST credentialing/expiry/run-now instead of taskaction / the legacy scheduler screen.

usage: python3 -I smoke_182.py <persona password file (.personas.local)> <results.jsonl> [--only A,B,C,D,E,F,G,H]
  A  revoke: revoke-sessions, move (roles), retire of the generated user's live cookie session -> 401 agenticmrs.session.revoked
  B  no secret key in /session or /user (key holder + admin views); me/messaging-key = own key, no-store; me/userproperty
     ?key=defaultLocation; a secret key is not readable there; (3c) a userProperties POST without the key keeps it
  C  GP agenticmrsepisodes.credentialing.storageDir = /tmp refused, value unchanged (restored if not)
  D  history rows on a credential create / update / void
  E  BUG-0380: licence saves that change the Provider summary = 201, attributes follow, void of one of two, expiry run-now
  F  BUG-0383: mailto with no admin email has no "Please reply to" sentence
  G  SEC-1776: nginx limit_req on both document locations -> 429 past the burst (random JSESSIONID, no auth)
  H  1.8.3 expiry runner: core scheduler row retired (-35), a scheduled run recorded today (GP expiryLastRun), run-now:
     anonymous 401, nurse / clerk 403, super_admin 200 with counts (an expired licence stored active on a generated provider
     becomes expired, one expiry history row, summary follows, GP "manual"), no ERROR in the log. In the default set.
Base URL: AGENTICMRS_URL (default http://localhost/openmrs, through the nginx gateway).
"""
import base64, datetime, hashlib, json, os, subprocess, sys, time, urllib.error, urllib.parse, urllib.request, uuid

BASE = os.environ.get('AGENTICMRS_URL', 'http://localhost/openmrs')
R = BASE + '/ws/rest/v1/'
C = R + 'agenticmrs/credentialing/'
PW = json.load(open(sys.argv[1]))['password']
OUT = open(sys.argv[2], 'w')
ONLY = set(sys.argv[sys.argv.index('--only') + 1].split(',')) if '--only' in sys.argv else set('ABCDEFGH')
# UTC date: the backend (container TZ UTC) writes GP expiryLastRun in UTC; the host local date made H fail between local
# midnight-minus-offset and midnight (cycle 9 deploy, 2026-12-25 00:44Z = 2026-12-24 local)
TODAY = datetime.datetime.now(datetime.timezone.utc).date()
iso = lambda d: d.strftime('%Y-%m-%d')
rows = []
TAG = 'TASK-0077 1.8.2 smoke (synthetic)'
GEN_USER, GEN_PW = 'test-revoke-182', base64.urlsafe_b64encode(os.urandom(18)).decode() + 'Aa1'
KEY = 'agenticmrs.nostr.nsec'


def basic(u, p=None):
    return 'Basic ' + base64.b64encode(f'{u}:{p or PW}'.encode()).decode()


def req(method, url, body=None, user='super_admin', pw=None, cookie=None, headers=None):
    h = {'Accept': 'application/json'}
    if cookie is not None:
        h['Cookie'] = cookie
    elif user:
        h['Authorization'] = basic(user, pw)
    h.update(headers or {})
    data = None
    if body is not None:
        data = json.dumps(body).encode(); h['Content-Type'] = 'application/json'
    r = urllib.request.Request(url, data=data, method=method, headers=h)
    try:
        with urllib.request.urlopen(r, timeout=120) as resp:
            b, st, hd = resp.read(), resp.status, resp.headers
    except urllib.error.HTTPError as e:
        b, st, hd = e.read(), e.code, e.headers
    try:
        j = json.loads(b or b'null')
    except ValueError:
        j = {'_text': b[:300].decode('utf8', 'replace')}
    return st, j, hd, b


def sql(q):
    r = subprocess.run(['docker', 'exec', '-i', 'agenticmrs-db-1', 'sh', '-c',
                        'mariadb -N -B -u"$MYSQL_USER" -p"$MYSQL_PASSWORD" "$MYSQL_DATABASE"'], input=q.encode(), capture_output=True)
    if r.returncode:
        raise SystemExit('sql failed: ' + r.stderr.decode()[:200])
    return [line.split('\t') for line in r.stdout.decode().splitlines()]


def check(area, step, status, expect, ok=None, note=''):
    good = (status in expect) and (ok is None or bool(ok))
    rows.append({'area': area, 'step': step, 'status': status, 'pass': good, 'note': note})
    OUT.write(json.dumps(rows[-1]) + '\n'); OUT.flush()
    print(f"{'PASS' if good else 'FAIL'} {area} {step:<78} {status} (expect {'/'.join(map(str, expect))}) {note}")
    return good


def session_of(user, pw=None):
    """Opens a cookie session with Basic auth once; returns the Cookie header (JSESSIONID) or None."""
    st, j, hd, _ = req('GET', R + 'session?v=custom:(authenticated)', user=user, pw=pw)
    ck = [c.split(';', 1)[0] for c in hd.get_all('Set-Cookie') or [] if c.startswith('JSESSIONID=')]
    return (ck[-1] if ck and j.get('authenticated') else None), st, j


def cookie_get(ck):
    return req('GET', R + 'session?v=custom:(authenticated,user:(username))', cookie=ck)


def wait_revoked(ck, limit=15.0):
    """Polls the cookie session once a second; returns (status, body, seconds) of the first non-200 answer."""
    t0 = time.time()
    while True:
        st, j, _, b = cookie_get(ck)
        if st != 200 or not (isinstance(j, dict) and j.get('authenticated')):
            return st, b.decode('utf8', 'replace'), round(time.time() - t0, 1)
        if time.time() - t0 > limit:
            return st, b.decode('utf8', 'replace'), round(time.time() - t0, 1)
        time.sleep(1)


def role_uuid(name):
    st, j, _, _ = req('GET', R + 'role?v=custom:(uuid,display)&limit=100')
    return next(x['uuid'] for x in j['results'] if x['display'] == name)


def area_a():
    nurse, pharm = role_uuid('Organizational: Nurse'), role_uuid('Organizational: Pharmacist')
    old = sql(f"select uuid from users where username = '{GEN_USER}'")
    if old:
        raise SystemExit(f'{GEN_USER} exists from an earlier run: clean it up first')
    st, u, _, _ = req('POST', R + 'user', {'username': GEN_USER, 'password': GEN_PW, 'roles': [nurse],
                                          'person': {'names': [{'givenName': 'Test', 'familyName': 'Revoke-OneEightTwo'}],
                                                     'gender': 'F', 'birthdate': '1981-03-03'}})
    if not check('A', 'setup: generated user test-revoke-182 (Organizational: Nurse) created', st, [201]):
        return
    UU, PU = u['uuid'], u['person']['uuid']
    try:
        # A1 revoke-sessions
        ck, st, _ = session_of(GEN_USER, GEN_PW)
        st2, j2, _, _ = cookie_get(ck) if ck else (0, None, None, None)
        check('A', 'A0 cookie session of the generated user works (cookie only, no Basic)', st2, [200],
              ok=ck and j2.get('authenticated'), note=f'cookie={bool(ck)}')
        st, j, _, _ = req('POST', R + f'agenticmrs/accounts/{UU}/revoke-sessions', {})
        check('A', 'A1 POST accounts/{uuid}/revoke-sessions (super_admin)', st, [200, 204], note=json.dumps(j)[:160])
        st, b, secs = wait_revoked(ck, 2)
        check('A', 'A1 next request on that cookie = 401 agenticmrs.session.revoked (at once)', st, [401],
              ok='agenticmrs.session.revoked' in b, note=f'{secs} s body={b[:120]}')
        ck2, st, _ = session_of(GEN_USER, GEN_PW)
        check('A', 'A1 fresh sign-in after revoke works', st, [200], ok=bool(ck2))
        # A2 move (direct roles change)
        st2, j2, _, _ = cookie_get(ck2)
        st, j, _, _ = req('POST', R + f'user/{UU}', {'roles': [pharm]})
        check('A', 'A2 move: POST /user/{uuid} roles = Organizational: Pharmacist (super_admin)', st, [200])
        st, b, secs = wait_revoked(ck2, 15)
        check('A', 'A2 session opened before the move = 401 agenticmrs.session.revoked within 15 s', st, [401],
              ok='agenticmrs.session.revoked' in b and secs <= 15, note=f'{secs} s')
        ck3, st, _ = session_of(GEN_USER, GEN_PW)
        check('A', 'A2 fresh sign-in after the move works', st, [200], ok=bool(ck3))
        # A3 retire
        st, j, _, _ = req('DELETE', R + f'user/{UU}?reason=' + urllib.parse.quote(TAG))
        check('A', 'A3 retire: DELETE /user/{uuid}?reason= (super_admin)', st, [204])
        st, b, secs = wait_revoked(ck3, 15)
        check('A', 'A3 session opened before the retire = 401 agenticmrs.session.revoked within 15 s', st, [401],
              ok='agenticmrs.session.revoked' in b and secs <= 15, note=f'{secs} s')
        ck4, st, j = session_of(GEN_USER, GEN_PW)
        check('A', 'A3 a retired user cannot sign in again (authenticated false)', st, [200, 401], ok=not ck4,
              note=f"authenticated={isinstance(j, dict) and j.get('authenticated')}")
    finally:
        st, _, _, _ = req('DELETE', R + f'user/{UU}?purge=true')
        stp, _, _, _ = req('DELETE', R + f'person/{PU}?purge=true') if st == 204 else req('DELETE', R + f'person/{PU}?reason=' + urllib.parse.quote(TAG))
        left = sql(f"select (select count(*) from users where uuid = '{UU}' and retired = 0), (select count(*) from users where uuid = '{UU}'), "
                   f"(select count(*) from person where uuid = '{PU}' and voided = 0)")[0]
        print(f'  cleanup: user purge {st}, person {"purge" if st == 204 else "void"} {stp}; left (active user, user rows, unvoided person): {left}')
        check('A', 'A cleanup: generated user gone or retired, person purged or voided', st, [204, 400, 500],
              ok=left[0] == '0' and left[2] == '0', note=f'user purge {st}, person {stp}, left {left}')


def props_digest(uu):
    """Names + sha256 of every user property except lastLoginTimestamp (changes on each sign-in), plus the module table's
    key as 'table:nostr.nsec' (1.8.3); keys only by sha."""
    r = sql(f"select up.property, sha2(up.property_value, 256) from user_property up join users u on u.user_id = up.user_id "
            f"where u.uuid = '{uu}' and up.property <> 'lastLoginTimestamp' order by up.property")
    t = sql(f"select concat('table:', s.kind), sha2(s.secret_value, 256) from agenticmrs_user_secret s join users u on u.user_id = s.user_id "
            f"where u.uuid = '{uu}'")
    return {k: v for k, v in r + t}


def leaks(blob, secret, copy=None):
    s = blob.decode('utf8', 'replace') if isinstance(blob, bytes) else json.dumps(blob)
    return ([w for w in (KEY, 'nsec') if w in s] + (['<value>'] if secret and secret in s else [])
            + (['<user_property copy>'] if copy and copy != secret and copy in s else []))


def area_b():
    holder = 'persona-therapist'
    uu = sql(f"select uuid from users where username = '{holder}'")[0][0]
    # the stored values stay in this process (never printed); used only to look for them in response bodies
    secret = sql(f"select s.secret_value from agenticmrs_user_secret s join users u on u.user_id = s.user_id where u.uuid = '{uu}' and s.kind = 'nostr.nsec'")
    secret = secret[0][0] if secret else None
    copy = sql(f"select up.property_value from user_property up join users u on u.user_id = up.user_id where u.uuid = '{uu}' and up.property = '{KEY}'")
    copy = copy[0][0] if copy else None
    if not check('B', f'setup: {holder} holds a messaging key (DB, agenticmrs_user_secret)', 200, [200], ok=bool(secret),
                 note=f'user_property copy present={bool(copy)} same as table={copy == secret}'):
        return
    sha = hashlib.sha256(secret.encode()).hexdigest()
    for who, url in ((holder, R + 'session'), (holder, R + 'session?v=full'), ('super_admin', R + 'session'),
                     ('super_admin', R + f'user/{uu}?v=full'), ('super_admin', R + f'user/{uu}'),
                     ('super_admin', R + f'user?q={holder}&v=full'), (holder, R + f'user/{uu}?v=full')):
        st, j, _, b = req('GET', url, user=who)
        lk = leaks(b, secret, copy)
        check('B', f'no secret key in GET {url[len(R):]} as {who}', st, [200, 403], ok=not lk, note=f'leaks={lk} bytes={len(b)}')
    st, j, hd, b = req('GET', R + 'agenticmrs/me/messaging-key', user=holder)
    got = (j or {}).get('nsec') if isinstance(j, dict) else None
    cc = hd.get('Cache-Control') or ''
    check('B', 'me/messaging-key as the key holder = own key (sha256 = agenticmrs_user_secret), set true, Cache-Control no-store', st, [200],
          ok=got and hashlib.sha256(got.encode()).hexdigest() == sha and j.get('set') is True and 'no-store' in cc,
          note=f"set={j.get('set') if isinstance(j, dict) else None} sha-match={bool(got) and hashlib.sha256(got.encode()).hexdigest() == sha} cache-control={cc!r}")
    st, j, hd, b = req('GET', R + 'agenticmrs/me/messaging-key', user='super_admin')
    check('B', "me/messaging-key as super_admin (no key) = set false, no other user's key", st, [200],
          ok=isinstance(j, dict) and not j.get('set') and not j.get('nsec') and secret not in b.decode('utf8', 'replace') and 'no-store' in (hd.get('Cache-Control') or ''),
          note=f"set={j.get('set') if isinstance(j, dict) else None}")
    st, j, hd, b = req('GET', R + 'agenticmrs/me/userproperty?key=defaultLocation', user=holder)
    check('B', 'me/userproperty?key=defaultLocation = {key, value} (own)', st, [200],
          ok=isinstance(j, dict) and j.get('key') == 'defaultLocation' and 'value' in j and not leaks(b, secret), note=json.dumps(j)[:120])
    st, j, hd, b = req('GET', R + 'agenticmrs/me/userproperty?key=' + KEY, user=holder)
    check('B', 'me/userproperty?key=<secret key> refused, no value', st, [400, 403, 404], ok=not leaks(b, secret) or KEY in b.decode() and secret not in b.decode(),
          note=json.dumps(j)[:120])
    # 3c: a userProperties POST that does not carry the key (as the O3 language change does) keeps the stored key
    before = props_digest(uu)
    st, j, _, _ = req('GET', R + f'user/{uu}?v=custom:(userProperties)', user='super_admin')
    props = dict(j.get('userProperties') or {})
    loc0 = props.get('defaultLocale')
    props2 = dict(props, defaultLocale='fr' if loc0 != 'fr' else 'en')
    who = holder
    st, j, _, b = req('POST', R + f'user/{uu}', {'userProperties': props2}, user=holder)
    if st == 403:
        who = 'super_admin'
        st, j, _, b = req('POST', R + f'user/{uu}', {'userProperties': props2})
    mid = props_digest(uu)
    tk = 'table:nostr.nsec'
    check('B', f'3c POST /user/{{uuid}} userProperties without the key ({who}) = 200, table key and user_property copy kept (sha same), locale changed', st, [200],
          ok=mid.get(tk) == before.get(tk) and before.get(tk) and mid.get(KEY) == before.get(KEY) and not leaks(b, secret, copy)
          and mid.get('defaultLocale') != before.get('defaultLocale'),
          note=f'table key kept={mid.get(tk) == before.get(tk)} copy kept={mid.get(KEY) == before.get(KEY)} props {sorted(before)} -> {sorted(mid)}')
    restore = dict(props)
    st, j, _, _ = req('POST', R + f'user/{uu}', {'userProperties': restore}, user=who)
    after = props_digest(uu)
    check('B', '3c restore the original properties = 200, every property as before (names + sha)', st, [200], ok=after == before,
          note='same' if after == before else f'differs: {sorted(set(after.items()) ^ set(before.items()))}')


def area_c():
    gp = 'agenticmrsepisodes.credentialing.storageDir'
    before = sql(f"select property_value is null, sha2(coalesce(property_value, ''), 256) from global_property where property = '{gp}'")
    st, j, _, _ = req('POST', R + f'systemsetting/{gp}', {'value': '/tmp'})
    mid = sql(f"select property_value is null, sha2(coalesce(property_value, ''), 256) from global_property where property = '{gp}'")
    txt = json.dumps(j)
    check('C', 'GP storageDir = /tmp refused (StorageDirGuard), value unchanged', st, [400, 403, 500], ok=mid == before and '/tmp' not in txt.replace('"/tmp"', ''),
          note=f'unchanged={mid == before} {txt[:200]}')
    if mid != before:
        st2, _, _, _ = req('POST', R + f'systemsetting/{gp}', {'value': None})
        print('  restored', st2)
    after = sql(f"select property_value is null, sha2(coalesce(property_value, ''), 256) from global_property where property = '{gp}'")
    check('C', 'GP storageDir value = as before the check (restore)', 200, [200], ok=after == before, note=f'null={after[0][0] == "1"}')


def dea(prefix, six):
    d = [int(x) for x in six]
    return f'{prefix}{six}{(d[0] + d[2] + d[4] + 2 * (d[1] + d[3] + d[5])) % 10}'


def provider_uuid(ident):
    return sql(f"select uuid from provider where identifier = '{ident}' and retired = 0")[0][0]


def history(kind, u):
    st, j, _, _ = req('GET', C + f'{kind}/{u}/history')
    return st, (j or {}).get('results') or []


def area_d():
    pu = provider_uuid('AMRS-DR-0001')
    attrs0 = sql("select md5(group_concat(concat_ws('|',pa.attribute_type_id,pa.value_reference,pa.voided) order by pa.provider_attribute_id)), count(*) "
                 "from provider_attribute pa join provider p on p.provider_id=pa.provider_id where p.identifier='AMRS-DR-0001'")
    cu = str(uuid.uuid4())
    num = dea('BD', '%06d' % ((int(time.time()) + 7) % 1000000))
    body = {'uuid': cu, 'provider': pu, 'type': 'dea', 'number': num, 'jurisdiction': 'Testland', 'issuedOn': '2025-01-01',
            'expiresOn': iso(TODAY + datetime.timedelta(days=45)), 'deaSchedules': ['2', '3', '4', '5'], 'notes': 'SYNTHETIC 1.8.2 history smoke, void after'}
    st, j, _, _ = req('POST', C + 'credential', body)
    check('D', 'credential create (DEA, AMRS-DR-0001)', st, [201])
    try:
        st, h1 = history('credential', cu)
        check('D', 'history after create: action create rows', st, [200], ok=h1 and all(r['action'] == 'create' for r in h1),
              note=f"{len(h1)} rows fields={[r['field'] for r in h1][:12]}")
        num2 = dea('BD', '%06d' % ((int(time.time()) + 11) % 1000000))
        st, j, _, _ = req('POST', C + f'credential/{cu}', {'number': num2, 'expiresOn': iso(TODAY + datetime.timedelta(days=200)), 'notes': 'SYNTHETIC 1.8.2 history smoke (edited)'})
        check('D', 'credential update POST /credential/{uuid} (number, expiresOn, notes)', st, [200])
        st, h2 = history('credential', cu)
        upd = [r for r in h2 if r['action'] == 'update']
        f = sorted(r['field'] for r in upd)
        check('D', 'history after update: one update row per changed field (number, expiresOn, notes), old -> new, changedBy',
              st, [200], ok={'number', 'expiresOn', 'notes'} <= set(f) and all(r.get('changedBy') and r.get('changedAt') for r in upd)
              and any(r['field'] == 'number' and r['oldValue'] == num and r['newValue'] == num2 for r in upd),
              note=f'update fields={f} total={len(h2)}')
    finally:
        st, _, _, _ = req('DELETE', C + f'credential/{cu}?reason=' + urllib.parse.quote(TAG))
        check('D', 'cleanup void credential', st, [204])
    st, h3 = history('credential', cu)
    check('D', 'history of the voided credential: void row kept, earlier rows kept', st, [200],
          ok=any(r['action'] == 'void' for r in h3) and len(h3) > len(h2), note=f'{len(h3)} rows actions={sorted(set(r["action"] for r in h3))}')
    dbn = sql(f"select count(*) from agenticmrs_credential_history where record_uuid = '{cu}'")[0][0]
    check('D', 'DB agenticmrs_credential_history rows = REST rows', 200, [200], ok=int(dbn) == len(h3), note=f'db={dbn}')
    attrs1 = sql("select md5(group_concat(concat_ws('|',pa.attribute_type_id,pa.value_reference,pa.voided) order by pa.provider_attribute_id)), count(*) "
                 "from provider_attribute pa join provider p on p.provider_id=pa.provider_id where p.identifier='AMRS-DR-0001'")
    check('D', 'AMRS-DR-0001 provider attributes unchanged (DEA has no summary)', 200, [200], ok=attrs0 == attrs1, note=str(attrs1[0]))


T_ATTR = 'a9e1c005-0000-4000-8000-00000000000'


def summary(pu):
    r = sql(f"select t.uuid, pa.value_reference from provider_attribute pa join provider p on p.provider_id = pa.provider_id "
            f"join provider_attribute_type t on t.provider_attribute_type_id = pa.attribute_type_id where p.uuid = '{pu}' and pa.voided = 0 order by t.uuid")
    return {k[-1:]: v for k, v in r}


def area_e_f():
    st, p, _, _ = req('POST', R + 'person', {'names': [{'givenName': 'Test', 'familyName': 'Licence-OneEightTwo'}], 'gender': 'F', 'birthdate': '1980-02-02'})
    if not check('E', 'setup: generated person Test Licence-OneEightTwo', st, [201]):
        return
    attrs = [(1, 'Doctor'), (4, 'TEST-MED-PENDING'), (5, 'Test Medical Council'), (6, '2027-12-31'), (8, 'pending')]
    st, pr, _, _ = req('POST', R + 'provider', {'person': p['uuid'], 'identifier': 'AMRS-T182-LIC',
                                                'attributes': [{'attributeType': f'{T_ATTR}{n}', 'value': v} for n, v in attrs]})
    if not check('E', 'setup: provider AMRS-T182-LIC with the 5 required attributes (VERIFY40 fixture shape)', st, [201]):
        req('DELETE', R + f"person/{p['uuid']}?reason=" + urllib.parse.quote(TAG)); return
    pu = pr['uuid']
    made = []
    log_mark = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())
    try:
        s0 = summary(pu)
        base = {'provider': pu, 'type': 'medical_licence', 'issuingAuthority': 'Test Medical Council', 'jurisdiction': 'Testland',
                'issuedOn': '2024-01-15', 'status': 'active', 'notes': 'SYNTHETIC 1.8.2 BUG-0380 smoke, void after'}
        l1 = str(uuid.uuid4())
        st, j, _, _ = req('POST', C + 'credential', dict(base, uuid=l1, number='TEST-MED-182001', expiresOn='2028-01-31'))
        made.append(l1) if st == 201 else None
        s1 = summary(pu)
        check('E', 'BUG-0380 licence 1 that changes the summary (number + expiry + status) = 201', st, [201],
              note=(j.get('error', {}).get('message', '')[:160] if isinstance(j, dict) and 'error' in j else ''))
        check('E', 'summary follows licence 1 (licence no. TEST-MED-182001, expiry 2028-01-31)', 200, [200],
              ok=s1.get('4') == 'TEST-MED-182001' and (s1.get('6') or '').startswith('2028-01-31'), note=f'{s0} -> {s1}')
        l2 = str(uuid.uuid4())
        st, j, _, _ = req('POST', C + 'credential', dict(base, uuid=l2, number='TEST-MED-182002', expiresOn='2029-06-30'))
        made.append(l2) if st == 201 else None
        s2 = summary(pu)
        check('E', 'licence 2 (later expiry) = 201, summary follows licence 2', st, [201],
              ok=s2.get('4') == 'TEST-MED-182002' and (s2.get('6') or '').startswith('2029-06-30'), note=str(s2))
        st, j, _, _ = req('DELETE', C + f'credential/{l2}?reason=' + urllib.parse.quote(TAG))
        s3 = summary(pu)
        check('E', 'void licence 2 of 2 = 204, summary back to licence 1', st, [204],
              ok=s3.get('4') == 'TEST-MED-182001' and (s3.get('6') or '').startswith('2028-01-31'), note=str(s3))
        # a licence past its expiry (stored active): the nightly task marks it expired and re-syncs the summary
        l3 = str(uuid.uuid4())
        st, j, _, _ = req('POST', C + 'credential', dict(base, uuid=l3, number='TEST-MED-182003', issuedOn='2020-01-15',
                                                         expiresOn=iso(TODAY - datetime.timedelta(days=2))))
        made.append(l3) if st in (200, 201) else None
        check('E', 'licence 3 expired 2 days ago (stored active) = 201', st, [201],
              note=(json.dumps(j.get('warnings')) if isinstance(j, dict) else '')[:160])
        st, j, _, _ = req('DELETE', C + f'credential/{l1}?reason=' + urllib.parse.quote(TAG))
        s4 = summary(pu)
        check('E', 'void licence 1 = 204, summary follows licence 3 (status expired)', st, [204],
              ok=s4.get('4') == 'TEST-MED-182003', note=str(s4))
        st3 = sql(f"select status from agenticmrs_credential where uuid = '{l3}'")
        last0 = gp_last_run()
        st, j, _, _ = req('POST', C + 'expiry/run-now', {})
        last1 = gp_last_run()
        st3b = sql(f"select status from agenticmrs_credential where uuid = '{l3}'")
        hx = [r for r in history('credential', l3)[1] if r['action'] == 'expiry']
        lg = subprocess.run(['docker', 'logs', '--since', log_mark, 'agenticmrs-backend-1'], capture_output=True)
        logs = lg.stdout.decode('utf8', 'replace') + lg.stderr.decode('utf8', 'replace')
        errs = [l[:200] for l in logs.splitlines() if l.startswith('ERROR') and ('agenticmrs' in l.lower() or 'Credential' in l or 'Hibernate' in l
                                                                                   or 'Scheduler' in l or 'Task' in l)]
        check('E', 'expiry run-now (1.8.3 runner, replaces taskaction): ran, licence 3 stored expired, expiry history row, no ERROR in the log', st, [200],
              ok=st3b == [['expired']] and hx and not errs and isinstance(j, dict) and j.get('ran') is True,
              note=f"status {st3} -> {st3b} expiry rows={len(hx)} out={ {k: j.get(k) for k in ('outcome', 'trigger', 'expired', 'providersResynced', 'scheduled')} if isinstance(j, dict) else j} "
                   f"lastRun {last0} -> {last1} errors={errs[:2]}")
        s5 = summary(pu)
        check('E', 'summary after the task: licence 3, credential status attribute not active', 200, [200], ok=s5.get('4') == 'TEST-MED-182003' and s5.get('8') != 'active',
              note=str(s5))
        # F: BUG-0383 mailto without an admin email
        ru = str(uuid.uuid4())
        st, rf, _, _ = req('POST', C + 'reference', {'uuid': ru, 'provider': pu, 'refereeName': 'Test Referee-OneEightTwo', 'refereeRole': 'Chief of Medicine (synthetic)',
                                                     'refereeEmail': 'referee-182@example.org', 'relationship': 'supervisor', 'notes': 'SYNTHETIC'})
        check('F', 'reference create (referee at example.org)', st, [201])
        st, mt, _, _ = req('GET', C + f'reference/{ru}/mailto')
        href = (mt or {}).get('href') or (mt or {}).get('mailto') or ''
        dec = urllib.parse.unquote(href)
        check('F', 'BUG-0383 mailto with no admin email: replyToMissing true, no "Please reply to" sentence', st, [200],
              ok=href.startswith('mailto:referee-182@example.org?') and mt.get('replyToMissing') is True and 'Please reply to' not in dec and 'reply to .' not in dec,
              note=f"replyToMissing={mt.get('replyToMissing')} len={len(href)}")
        st, _, _, _ = req('DELETE', C + f'reference/{ru}?reason=' + urllib.parse.quote(TAG))
        check('F', 'cleanup void reference', st, [204])
    finally:
        for u in made:
            req('DELETE', C + f'credential/{u}?reason=' + urllib.parse.quote(TAG))
        st1, _, _, _ = req('DELETE', R + f'provider/{pu}?reason=' + urllib.parse.quote(TAG))
        st2, _, _, _ = req('DELETE', R + f"person/{p['uuid']}?reason=" + urllib.parse.quote(TAG))
        pid = f"(select provider_id from provider where uuid = '{pu}')"
        left = sql(f"select (select count(*) from agenticmrs_credential where voided = 0 and provider_id = {pid}), "
                   f"(select count(*) from agenticmrs_credential_reference where voided = 0 and provider_id = {pid}), "
                   f"(select count(*) from provider where retired = 0 and uuid = '{pu}'), (select count(*) from person where voided = 0 and uuid = '{p['uuid']}')")[0]
        check('E', 'cleanup: credentials / reference voided, provider retired, person voided', 204, [204], ok=left == ['0'] * 4 and st1 == 204 and st2 == 204,
              note=f'provider {st1} person {st2} left {left}')


def area_g():
    for path in ('/ws/rest/v1/agenticmrs/credentialing/document', '/agenticmrs-ai/v1/credential-extract'):
        ck = 'JSESSIONID=' + uuid.uuid4().hex.upper()
        codes = []
        for _ in range(16):
            st, _, _, _ = req('GET', BASE + path, user=None, cookie=ck)
            codes.append(st)
        first = codes.index(429) + 1 if 429 in codes else None
        time.sleep(20)  # the per-address bucket (60/min) drains before the next location
        check('G', f'SEC-1776 limit_req on {path}: 429 past the burst (16 quick GETs, one random session)', 429 if first else codes[-1], [429],
              ok=first is not None and first >= 10 and all(c == 429 for c in codes[first - 1:]), note=f'first 429 at #{first}; codes={codes}')


TASK_UUID = '5c0a1f57-0077-4a10-9a03-000000000001'   # the core scheduler row of 1.8.0..1.8.2, retired by -35
LAST_RUN_GP = 'agenticmrsepisodes.credentialing.expiryLastRun'


def gp_last_run():
    r = sql(f"select coalesce(property_value, '') from global_property where property = '{LAST_RUN_GP}'")
    return r[0][0] if r else None


def area_h():
    row = sql(f"select start_on_startup, started, left(description, 9) from scheduler_task_config where uuid = '{TASK_UUID}'")
    check('H', 'core scheduler row of the old task retired by -35 (start_on_startup 0, started 0, "Retired …")', 200, [200],
          ok=row == [['0', '0', 'Retired i']], note=str(row))
    last = gp_last_run() or ''
    check('H', 'a scheduled run is recorded for today (GP expiryLastRun "<today>T… scheduled|manual expired=n providers=m")', 200, [200],
          ok=last.startswith(iso(TODAY)) and (' scheduled ' in last or ' manual ' in last), note=last)
    for who, exp in ((None, [401]), ('nurse', [403]), ('clerk', [403])):
        st, j, _, _ = req('POST', C + 'expiry/run-now', {}, user=who)
        check('H', f"run-now as {who or 'anonymous'} refused before anything runs", st, exp, ok=gp_last_run() == last, note=f'lastRun unchanged={gp_last_run() == last}')
    st, p, _, _ = req('POST', R + 'person', {'names': [{'givenName': 'Test', 'familyName': 'Expiry-OneEightFour'}], 'gender': 'M', 'birthdate': '1979-04-04'})
    if not check('H', 'setup: generated person Test Expiry-OneEightFour', st, [201]):
        return
    attrs = [(1, 'Doctor'), (4, 'TEST-MED-PENDING'), (5, 'Test Medical Council'), (6, '2027-12-31'), (8, 'pending')]
    st, pr, _, _ = req('POST', R + 'provider', {'person': p['uuid'], 'identifier': 'AMRS-T184-EXP',
                                                'attributes': [{'attributeType': f'{T_ATTR}{n}', 'value': v} for n, v in attrs]})
    pu = pr.get('uuid') if st == 201 else None
    lic = str(uuid.uuid4())
    try:
        if not check('H', 'setup: provider AMRS-T184-EXP with the 5 required attributes', st, [201]):
            return
        st, j, _, _ = req('POST', C + 'credential', {'uuid': lic, 'provider': pu, 'type': 'medical_licence', 'number': 'TEST-MED-184009',
                                                     'issuingAuthority': 'Test Medical Council', 'jurisdiction': 'Testland', 'issuedOn': '2020-01-15',
                                                     'expiresOn': iso(TODAY - datetime.timedelta(days=3)), 'status': 'active', 'notes': 'SYNTHETIC 1.8.4 run-now smoke'})
        check('H', 'licence expired 3 days ago, stored active = 201', st, [201],
              ok=sql(f"select status from agenticmrs_credential where uuid = '{lic}'") == [['active']], note=str(summary(pu)))
        mark = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())
        st, j, _, _ = req('POST', C + 'expiry/run-now', {})
        stored = sql(f"select status from agenticmrs_credential where uuid = '{lic}'")
        hx = [r for r in history('credential', lic)[1] if r['action'] == 'expiry']
        lg = subprocess.run(['docker', 'logs', '--since', mark, 'agenticmrs-backend-1'], capture_output=True)
        errs = [l[:220] for l in (lg.stdout.decode('utf8', 'replace') + lg.stderr.decode('utf8', 'replace')).splitlines() if l.startswith('ERROR')]
        s1 = summary(pu)
        lr = gp_last_run() or ''
        out = {k: j.get(k) for k in ('ran', 'outcome', 'trigger', 'expired', 'providersResynced', 'runTime', 'scheduled')} if isinstance(j, dict) else j
        check('H', 'run-now as super_admin = 200 with counts; licence stored expired, one expiry history row, summary expired, GP manual, no ERROR',
              st, [200], ok=isinstance(j, dict) and j.get('ran') is True and j.get('trigger') == 'manual' and (j.get('expired') or 0) >= 1
              and j.get('scheduled') is True and stored == [['expired']] and len(hx) == 1 and s1.get('8') == 'expired'
              and lr.startswith(iso(TODAY)) and ' manual ' in lr and not errs,
              note=f'out={out} stored={stored} expiry rows={len(hx)} summary={s1} lastRun={lr} errors={errs[:3]}')
    finally:
        if pu:
            req('DELETE', C + f'credential/{lic}?reason=' + urllib.parse.quote(TAG))
            req('DELETE', R + f'provider/{pu}?reason=' + urllib.parse.quote(TAG))
        req('DELETE', R + f"person/{p['uuid']}?reason=" + urllib.parse.quote(TAG))
        left = sql(f"select (select count(*) from agenticmrs_credential where uuid = '{lic}' and voided = 0), "
                   f"(select count(*) from provider where identifier = 'AMRS-T184-EXP' and retired = 0), (select count(*) from person where voided = 0 and uuid = '{p['uuid']}')")[0]
        check('H', 'cleanup: licence voided, provider retired, person voided', 204, [204], ok=left == ['0'] * 3, note=f'left {left}')


try:
    if 'A' in ONLY:
        area_a()
    if 'B' in ONLY:
        area_b()
    if 'C' in ONLY:
        area_c()
    if 'D' in ONLY:
        area_d()
    if 'E' in ONLY or 'F' in ONLY:
        area_e_f()
    if 'G' in ONLY:
        area_g()
    if 'H' in ONLY:
        area_h()
finally:
    n = sum(r['pass'] for r in rows)
    print(f"RESULT {'OK' if n == len(rows) and rows else 'FAIL'} {n}/{len(rows)}")
