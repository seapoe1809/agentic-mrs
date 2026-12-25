#!/usr/bin/env python3
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""ui-tester VERIFY40 (TASK-0077 credentialing, episodes 1.8.1, bundle 0d2b5d03cc36, roles v12). Dev DB only, SYNTHETIC only:
fictitious staff "Test Verify-Forty" / "Test Alerts-Forty" (generated persons + providers, retired after), fictitious boards in
the fictitious state "Testland", TEST- numbers, a generated DEA number, referees at example.org.

  python3 tests/e2e/tools/verify40_data.py docs <run dir>          -> <run dir>/cred-docs/ (needs Pillow: not -I; renderer of
      harness/evals/credential-extract/gen.py): licence.pdf (text layer), dea20.jpg (valid check digit, expires today + 20 d),
      deabad.jpg (wrong check digit), letter.pdf, big.png (10.5 MB, PNG magic), photo.heic (fake HEIC bytes)
  python3 -I tests/e2e/tools/verify40_data.py setup <tag> <run dir> -> <run dir>/v40-<tag>.json: provider X (empty, the phone adds
      to it) and provider A with REST records: Malpractice insurance expired 24 days ago (a licence would hit BUG-0380), Recredentialing application due in
      45 days, BLS expiring in 80 days (the phone's DEA in ~20 days makes the 4th level)
  python3 -I tests/e2e/tools/verify40_data.py rest <tag> <run dir>  -> REST + ai-gateway access matrix for every persona login
      (results/v40-rest.jsonl)
  python3 -I tests/e2e/tools/verify40_data.py state <tag> <run dir> -> prints the stored credentialing rows of X (DB, JSON)
  python3 -I tests/e2e/tools/verify40_data.py cleanup <run dir>     -> voids every credentialing row of the v40-*.json providers,
      retires the providers, voids the persons, and checks
"""
import datetime, hashlib, http.cookiejar, io, json, os, sys, urllib.error, urllib.request, uuid
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import verify32_data as v  # noqa: E402

PW = json.load(open(os.path.join(v.ROOT, 'tests', 'e2e', '.personas.local')))['password']
SA = f'super_admin:{PW}'
C = 'agenticmrs/credentialing'
BASE = 'http://localhost/openmrs'
iso = lambda d: d.strftime('%Y-%m-%d')


def server_today():
    """The server's calendar day (UTC, from the HTTP Date header): the credentialing module counts days left in UTC, so a
    fixture made on the host's local date (or before 00:00 UTC) would disagree with the server (VERIFY43: 5 day-count fails).
    Fallback: the UTC date of this machine."""
    import email.utils
    try:
        with urllib.request.urlopen(urllib.request.Request(f'{BASE}/ws/rest/v1/session', method='HEAD'), timeout=10) as r:
            return email.utils.parsedate_to_datetime(r.headers['Date']).astimezone(datetime.timezone.utc).date()
    except Exception:  # noqa: BLE001
        return datetime.datetime.now(datetime.timezone.utc).date()


# Fixture dates are absolute (stored in the fixture JSON as dates, not as "N days"); specs compute the expected day counts
# from the server's date at assertion time (tests/e2e/specs/server-date.ts), never from this value.
TODAY = server_today()


def dea_number(prefix, six, bad=False):
    d = [int(c) for c in six]
    chk = (d[0] + d[2] + d[4] + 2 * (d[1] + d[3] + d[5])) % 10
    return f"{prefix}{six}{(chk + 3) % 10 if bad else chk}"


def docs(run):
    sys.path.insert(0, os.path.join(v.ROOT, 'harness', 'evals', 'credential-extract'))
    import gen  # noqa: E402  synthetic certificate renderer (Pillow)
    from tests import minipdf  # noqa: E402  (gen put docker/ai-gateway on the path)
    out = os.path.join(run, 'cred-docs')
    os.makedirs(out, exist_ok=True)
    name = 'Test Verify-Forty'
    exp20 = TODAY + datetime.timedelta(days=20)
    good, bad = dea_number('BV', '402718'), dea_number('BV', '402718', bad=True)
    lic = [("STATE MEDICAL BOARD OF TESTLAND", "title", 44, ()), ("Physician and Surgeon License", "head", 34, ()), ("", "body", 20, ()),
           ("This is to certify that", "body", 26, ()), (f"Dr. {name}", "name", 44, ()),
           ("is licensed to practise medicine in the State of Testland.", "body", 24, ()), ("", "body", 20, ()),
           ("License Number:  TEST-MED-004040", "field", 30, ()), ("State:  Testland", "field", 30, ()),
           ("Date of Issue:  15 Jan 2024", "field", 30, ()), ("", "body", 60, ()), ("Expiration Date:  March 31, 2028", "field", 30, ()),
           ("SYNTHETIC TEST DOCUMENT - NOT A REAL LICENSE", "small", 20, ())]

    def dea_lines(num):
        return [("CONTROLLED SUBSTANCE REGISTRATION CERTIFICATE", "title", 34, ()), ("UNITED STATES DEPARTMENT OF JUSTICE", "head", 26, ()),
                ("DRUG ENFORCEMENT ADMINISTRATION", "head", 30, ()), ("SYNTHETIC TEST DOCUMENT - NOT A REAL REGISTRATION", "small", 20, ()),
                ("", "body", 20, ()), (f"DEA REGISTRATION NUMBER:  {num}", "field", 30, ()), ("SCHEDULES:  2, 2N, 3, 3N, 4, 5", "field", 30, ()),
                ("BUSINESS ACTIVITY:  PRACTITIONER", "field", 26, ()), ("ISSUE DATE:  02-15-2024", "field", 30, ()), ("", "body", 20, ()),
                (name.upper(), "name", 36, ()), ("100 TEST STREET, TESTVILLE, TESTLAND 00000", "field", 24, ()), ("", "body", 60, ()),
                (f"EXPIRATION DATE:  {exp20.strftime('%m-%d-%Y')}", "field", 30, ()), ("FEE PAID:  $888", "field", 24, ())]
    letter = [("TEST GENERAL HOSPITAL", "title", 40, ()), ("Department of Medicine - 1 Test Avenue, Testville, Testland", "small", 20, ()),
              ("", "body", 20, ()), ("December 1, 2026", "body", 24, ()), ("To the Credentialing Committee,", "body", 24, ()),
              (f"I am pleased to recommend Dr. {name} for clinical privileges.", "body", 24, ()), ("Sincerely,", "body", 24, ()),
              ("Test Referee-Forty, MD", "name", 30, ()), ("Chief of Medicine, Test General Hospital (synthetic)", "body", 24, ())]
    open(os.path.join(out, 'licence.pdf'), 'wb').write(minipdf.text_pdf([gen.lines_text({'lines': lic})]))
    for fn, num, seed in (('dea20.jpg', good, 4001), ('deabad.jpg', bad, 4002)):
        img, _ = gen.render({'lines': dea_lines(num)}, seed)
        open(os.path.join(out, fn), 'wb').write(gen.jpeg_bytes(img))
    open(os.path.join(out, 'letter.pdf'), 'wb').write(minipdf.text_pdf([gen.lines_text({'lines': letter})]))
    big = b'\x89PNG\r\n\x1a\n' + os.urandom(11_010_048 - 8)  # 10.5 MB: refused on the phone before any upload
    open(os.path.join(out, 'big.png'), 'wb').write(big)
    open(os.path.join(out, 'photo.heic'), 'wb').write(b'\x00\x00\x00\x18ftypheic\x00\x00\x00\x00mif1heic' + os.urandom(4000))
    truth = {'licence': {'number': 'TEST-MED-004040', 'jurisdiction': 'Testland', 'issuedOn': '2024-01-15', 'expiresOn': '2028-03-31'},
             'dea20': {'number': good, 'expiresOn': iso(exp20), 'issuedOn': '2024-02-15', 'deaSchedules': ['2', '2N', '3', '3N', '4', '5']},
             'deabad': {'number': bad}, 'holder': name}
    json.dump(truth, open(os.path.join(out, 'truth.json'), 'w'), indent=1)
    print(json.dumps(truth), sorted(os.listdir(out)))


def cred(method, url, body=None, auth=SA):
    return v.call(method, f'{C}/{url}', body, auth=auth)


def person_provider(family, ident):
    p = v.must(*v.call('POST', 'person', {'names': [{'givenName': 'Test', 'familyName': family}], 'gender': 'F', 'birthdate': '1980-02-02'}), 'person')
    # the 5 required provider attributes (knowledgebase/credentialing/attribute-types.json min_occurs 1), synthetic values
    T = 'a9e1c005-0000-4000-8000-00000000000'
    attrs = [(1, 'Doctor'), (4, 'TEST-MED-PENDING'), (5, 'Test Medical Council'), (6, '2027-12-31'), (8, 'pending')]
    pr = v.must(*v.call('POST', 'provider', {'person': p['uuid'], 'identifier': ident,
                                             'attributes': [{'attributeType': f'{T}{n}', 'value': val} for n, val in attrs]}), 'provider')
    return {'person': p['uuid'], 'provider': pr['uuid'], 'name': f'Test {family}', 'identifier': ident}


def setup(tag, run):
    os.makedirs(run, exist_ok=True)
    f = os.path.join(run, f'v40-{tag}.json')
    d = {'tag': tag, 'today': iso(TODAY), 'X': None, 'A': None, 'records': {}}
    d['X'] = person_provider('Verify-Forty', f'AMRS-V40-{tag.upper()}')
    json.dump(d, open(f, 'w'), indent=1)
    d['A'] = person_provider('Alerts-Forty', f'AMRS-V40A-{tag.upper()}')
    json.dump(d, open(f, 'w'), indent=1)
    A = d['A']['provider']
    day = lambda n: iso(TODAY + datetime.timedelta(days=n))
    r = {}
    # not a licence type: saving a licence that changes the Provider summary is 500 on 1.8.1 (BUG-0380)
    c, j = cred('POST', 'credential', {'uuid': str(uuid.uuid4()), 'provider': A, 'type': 'malpractice_insurance', 'number': 'TEST-POL-004041',
                                       'issuingAuthority': 'Test Mutual Professional Liability Insurance Co.', 'jurisdiction': 'Testland',
                                       'issuedOn': day(-3 * 365), 'expiresOn': day(-24), 'status': 'active', 'notes': 'VERIFY40 synthetic'})
    r['expired'] = v.must(c, j, 'expired insurance')['uuid']
    c, j = cred('POST', 'application', {'uuid': str(uuid.uuid4()), 'provider': A, 'kind': 'recredentialing', 'organisation': 'Test General Hospital',
                                        'submittedOn': day(-10), 'status': 'submitted', 'nextDueOn': day(45), 'notes': 'VERIFY40 synthetic'})
    r['app45'] = v.must(c, j, 'application')['uuid']
    c, j = cred('POST', 'credential', {'uuid': str(uuid.uuid4()), 'provider': A, 'type': 'bls', 'issuedOn': day(-640), 'expiresOn': day(80),
                                       'status': 'active', 'notes': 'VERIFY40 synthetic'})
    r['bls80'] = v.must(c, j, 'bls')['uuid']
    d['records'] = r
    # absolute dates of A's records: the spec counts days from these and the server's date at assertion time
    d['dates'] = {'expired': day(-24), 'app45': day(45), 'bls80': day(80)}
    json.dump(d, open(f, 'w'), indent=1)
    print(json.dumps(d, indent=1))


def session_cookie(user):
    cj = http.cookiejar.CookieJar()
    op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(cj))
    import base64
    rq = urllib.request.Request(f'{BASE}/ws/rest/v1/session', headers={'Authorization': 'Basic ' + base64.b64encode(f'{user}:{PW}'.encode()).decode(), 'Accept': 'application/json'})
    op.open(rq).read()
    return op


def raw(op, method, url, data=None, ctype=None):
    rq = urllib.request.Request(url, data=data, method=method, headers={'Accept': 'application/json', **({'Content-Type': ctype} if ctype else {})})
    try:
        r = op.open(rq)
        return r.status, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()[:400]


def multipart(fields, fname, data, mime):
    b = uuid.uuid4().hex
    out = io.BytesIO()
    for k, val in fields.items():
        out.write(f'--{b}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{val}\r\n'.encode())
    out.write(f'--{b}\r\nContent-Disposition: form-data; name="file"; filename="{fname}"\r\nContent-Type: {mime}\r\n\r\n'.encode() + data + b'\r\n')
    out.write(f'--{b}--\r\n'.encode())
    return out.getvalue(), f'multipart/form-data; boundary={b}'


def rest(tag, run):
    d = json.load(open(os.path.join(run, f'v40-{tag}.json')))
    X, A = d['X']['provider'], d['A']['provider']
    os.makedirs(os.path.join(run, 'results'), exist_ok=True)
    out = open(os.path.join(run, 'results', 'v40-rest.jsonl'), 'a')
    personas = json.load(open(os.path.join(v.ROOT, 'tests', 'e2e', 'personas', 'personas.json')))['personas']
    png = open(os.path.join(v.ROOT, 'harness', 'evals', 'credential-extract', 'docs', 'board-clean.png'), 'rb').read()
    allowed = {'super_admin', 'persona-clinicadmin', 'persona-sysadmin'}  # roles v12: System Administrator; System Developer = superuser
    cred_uuid = d['records']['bls80']
    fails = 0
    for p in personas:
        u = p['username']
        try:
            op = session_cookie(u)
        except Exception as e:  # noqa: BLE001
            out.write(json.dumps({'user': u, 'step': 'session', 'pass': False, 'detail': str(e)[:200]}) + '\n')
            fails += 1
            continue
        want_ok = u in allowed
        R = f'{BASE}/ws/rest/v1/{C}'
        probes = [('GET config', 'GET', f'{R}/config', None, None), ('GET providers', 'GET', f'{R}/providers', None, None),
                  ('GET provider/A', 'GET', f'{R}/provider/{A}', None, None), ('GET alerts', 'GET', f'{R}/alerts', None, None),
                  ('GET credential?provider=A', 'GET', f'{R}/credential?provider={A}', None, None),
                  ('GET credential/{bls}', 'GET', f'{R}/credential/{cred_uuid}', None, None),
                  ('GET application?provider=A', 'GET', f'{R}/application?provider={A}', None, None),
                  ('GET reference?provider=A', 'GET', f'{R}/reference?provider={A}', None, None),
                  ('GET document?provider=A', 'GET', f'{R}/document?provider={A}', None, None)]
        # writes only for the refused logins (the allowed ones write on the phone): an invalid body, so even a wrong 2xx stores nothing
        writes = [('POST credential (bad type)', 'POST', f'{R}/credential', json.dumps({'provider': X, 'type': 'no_such_type'}).encode(), 'application/json'),
                  ('POST credential/check', 'POST', f'{R}/credential/check', json.dumps({'provider': X, 'type': 'dea', 'number': 'BV0000000'}).encode(), 'application/json'),
                  ('POST document (png, provider X)', 'POST', f'{R}/document', *multipart({'provider': X, 'title': 'VERIFY40 refused upload'}, 'v40.png', png, 'image/png')),
                  ('DELETE credential/{bls}', 'DELETE', f'{R}/credential/{cred_uuid}?reason=VERIFY40%20must%20be%20refused', None, None),
                  ('POST ai credential-extract (png)', 'POST', f'{BASE}/agenticmrs-ai/v1/credential-extract', png, 'image/png')]
        for step, m, url, data, ct in probes + ([] if want_ok else writes):
            st, body = raw(op, m, url, data, ct)
            ok = (st == 200) if want_ok else (st == 403)
            fails += 0 if ok else 1
            row = {'user': u, 'roles': p['roles'], 'step': step, 'status': st, 'expect': 200 if want_ok else 403, 'pass': ok, 'body': '' if ok else body.decode('utf8', 'replace')[:200]}
            out.write(json.dumps(row) + '\n')
            print(f"{'ok  ' if ok else 'FAIL'} {u:20s} {step:34s} {st}")
        st, body = raw(op, 'GET', f'{BASE}/agenticmrs-ai/v1/status')
        try:
            fe = json.loads(body or b'{}').get('features', {}).get('credentialExtract')
        except ValueError:
            fe = None
        ok = st == 200 and (fe is True) == want_ok
        fails += 0 if ok else 1
        out.write(json.dumps({'user': u, 'step': 'ai /status features.credentialExtract', 'status': st, 'value': fe, 'expect': want_ok, 'pass': ok}) + '\n')
        print(f"{'ok  ' if ok else 'FAIL'} {u:20s} {'ai status credentialExtract':34s} {st} {fe}")
    left = v.sql(f"select count(*) from agenticmrs_credential_document dd join provider p on p.provider_id = dd.provider_id where p.uuid = '{X}'")
    bls = cred('GET', f'credential/{cred_uuid}')[1]
    ok = left == [['0']] and isinstance(bls, dict) and bls.get('uuid') == cred_uuid
    fails += 0 if ok else 1
    out.write(json.dumps({'step': 'refused writes stored nothing (X documents 0, bls not voided)', 'pass': ok, 'detail': {'docs': left, 'bls': (bls or {}).get('status') if isinstance(bls, dict) else bls}}) + '\n')
    out.write(json.dumps({'summary': 'v40-rest', 'failures': fails}) + '\n')
    print('failures', fails)


def state(tag, run):
    d = json.load(open(os.path.join(run, f'v40-{tag}.json')))
    pid = f"(select provider_id from provider where uuid = '{d['X']['provider']}')"
    q = lambda t, cols: [dict(zip(cols.split(','), r)) for r in v.sql(f"select {cols} from {t} where provider_id = {pid} order by date_created")]
    print(json.dumps({'credential': q('agenticmrs_credential', 'uuid,credential_type,number,expires_on,status,voided'),
                      'document': q('agenticmrs_credential_document', 'uuid,file_name,mime_type,size_bytes,credential_id,reference_id,application_id,voided,void_reason,extraction_accepted,extraction_json'),
                      'reference': q('agenticmrs_credential_reference', 'uuid,referee_name,status,requested_on,received_on,voided'),
                      'application': q('agenticmrs_credential_application', 'uuid,kind,status,next_due_on,voided')}, indent=1))


def cleanup(run):
    for f in sorted(os.listdir(run)):
        if not (f.startswith('v40-') and f.endswith('.json')):
            continue
        d = json.load(open(os.path.join(run, f)))
        print('---', f)
        for key in ('X', 'A'):
            pp = d.get(key)
            if not pp:
                continue
            nm = v.sql(f"select n.family_name from person_name n join person p on p.person_id = n.person_id where p.uuid = '{pp['person']}'")
            if not nm or not nm[0][0].endswith('-Forty'):
                raise SystemExit('refusing: not a VERIFY40 person')
            pid = f"(select provider_id from provider where uuid = '{pp['provider']}')"
            for table, kind in (('agenticmrs_credential_document', 'document'), ('agenticmrs_credential', 'credential'),
                                ('agenticmrs_credential_application', 'application'), ('agenticmrs_credential_reference', 'reference')):
                for (u,) in v.sql(f"select uuid from {table} where voided = 0 and provider_id = {pid}"):
                    print(' ', kind, u, cred('DELETE', f'{kind}/{u}?reason=VERIFY40%20cleanup')[0])
            print('  provider', pp['identifier'], v.call('DELETE', f"provider/{pp['provider']}?reason=VERIFY40%20cleanup")[0])
            print('  person', pp['name'], v.call('DELETE', f"person/{pp['person']}?reason=VERIFY40%20cleanup")[0])
            print('  left (unvoided credential, application, reference, document; provider unretired; person unvoided):', v.sql(
                f"select (select count(*) from agenticmrs_credential where voided = 0 and provider_id = {pid}),"
                f"(select count(*) from agenticmrs_credential_application where voided = 0 and provider_id = {pid}),"
                f"(select count(*) from agenticmrs_credential_reference where voided = 0 and provider_id = {pid}),"
                f"(select count(*) from agenticmrs_credential_document where voided = 0 and provider_id = {pid}),"
                f"(select count(*) from provider where retired = 0 and uuid = '{pp['provider']}'),"
                f"(select count(*) from person where voided = 0 and uuid = '{pp['person']}')"))


if __name__ == '__main__':
    a = sys.argv
    {'docs': lambda: docs(a[2]), 'setup': lambda: setup(a[2], a[3]), 'rest': lambda: rest(a[2], a[3]), 'state': lambda: state(a[2], a[3]),
     'cleanup': lambda: cleanup(a[2])}[a[1]]()
