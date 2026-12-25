# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""TASK-0077 live smoke of credentialing (episodes 1.8.0 / 1.8.1 / 1.8.2 + roles v12 + gateway locations). SYNTHETIC data only.
1.8.2 (SEC-1784): an accept with the gateway sha256 of another file = 400 extractionInvalid; the server keeps only the fields that equal the
saved credential (holderName = the staff member's name); the rest are in extraction.notKept. The two accept rows check that.
Gateway SEC-1781 (deployed with 1.8.4): nginx checks every POST /document with auth_request against the ai-gateway, which reads
the session COOKIE only (as the phone sends it). Uploads therefore use a cookie session; one extra row checks that a
Basic-auth-only upload gets nginx's 401 {"error":"unauthenticated"} before the body is read.

usage: python3 smoke_cred.py <persona password file (.personas.local)> <results.jsonl> [--extract IMAGE]   (no -I: Pillow)
  Provider: AMRS-DR-0001 from knowledgebase/credentialing/providers.json (fictitious roster).
  super_admin: GET /config; POST /credential (DEA, generated number with a valid check digit); POST /document with a
  generated PNG (owner = the credential) and a generated ~2 MB PDF (over the old 1 MB nginx limit); 10.5 MB = 400
  fileTooLarge from the module (not 413 from nginx); GET /document/{uuid}/file (sha256 equal); GET /alerts; POST
  /reference (referee at example.org) + GET /reference/{uuid}/mailto; 1.8.1: a generated PDF letter uploaded on the
  reference marks it received (receivedOn = server today); POST /document/{uuid}/extraction (accepted false = 400
  extractionNotAccepted, accepted true = 200 with acceptedBy; fields = the --extract result mapped as the phone does, else
  fixed synthetic values); then DELETE everything (void). Stored files are checked on disk by the caller (sha256 in notes).
  nurse: GET /config, GET /providers, POST /credential, POST /document, GET /document/{uuid}/file, POST extraction,
  /v1/credential-extract = 403.
  --extract IMAGE: one POST /openmrs/agenticmrs-ai/v1/credential-extract as super_admin on a generated synthetic image.
  Base URL: AGENTICMRS_URL (default http://localhost/openmrs, i.e. through the nginx gateway). Passwords never printed.
"""
import base64, hashlib, io, json, os, sys, time, urllib.error, urllib.request, uuid

BASE = os.environ.get('AGENTICMRS_URL', 'http://localhost/openmrs')
C = BASE + '/ws/rest/v1/agenticmrs/credentialing'
PW = json.load(open(sys.argv[1]))['password']
OUT = open(sys.argv[2], 'w')
EXTRACT = sys.argv[sys.argv.index('--extract') + 1] if '--extract' in sys.argv else None
rows = []


def auth(u):
    return 'Basic ' + base64.b64encode(f'{u}:{PW}'.encode()).decode()


def req(user, method, url, body=None, ctype=None, cookie=None, raw=False):
    h = {'Accept': 'application/json'}
    if cookie:
        h['Cookie'] = cookie
    else:
        h['Authorization'] = auth(user)
    data = None
    if body is not None:
        if isinstance(body, (bytes, bytearray)):
            data = bytes(body); h['Content-Type'] = ctype
        else:
            data = json.dumps(body).encode(); h['Content-Type'] = 'application/json'
    r = urllib.request.Request(url, data=data, method=method, headers=h)
    try:
        with urllib.request.urlopen(r, timeout=300) as resp:
            b = resp.read(); st = resp.status; hd = dict(resp.headers)
    except urllib.error.HTTPError as e:
        b = e.read(); st = e.code; hd = dict(e.headers)
    if raw:
        return st, b, hd
    try:
        return st, json.loads(b or b'null'), hd
    except ValueError:
        return st, {'_text': b[:200].decode('utf8', 'replace')}, hd


_COOKIES = {}


def cookie_of(user):
    """A cookie session (JSESSIONID) opened once with Basic auth, as the phone holds one; reused for the uploads."""
    if user not in _COOKIES:
        st, s, hd = req(user, 'GET', BASE + '/ws/rest/v1/session')
        _COOKIES[user] = '; '.join(c.split(';')[0] for k, c in hd.items() if k.lower() == 'set-cookie') or ''
    return _COOKIES[user]


def upload(user, mp, ct):
    return req(user, 'POST', C + '/document', mp, ct, cookie=cookie_of(user))


def check(step, persona, status, expect, ok=None, note=''):
    p = (status in expect) if ok is None else ok
    rows.append({'step': step, 'persona': persona, 'status': status, 'expect': '/'.join(map(str, expect)), 'pass': p, 'note': note})
    OUT.write(json.dumps(rows[-1]) + '\n'); OUT.flush()
    print(f"{'PASS' if p else 'FAIL'} {persona:11s} {step:44s} {status} (expect {'/'.join(map(str, expect))}) {note}")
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
    s = d[0] + d[2] + d[4] + 2 * (d[1] + d[3] + d[5])
    return f'{prefix}{six}{s % 10}'


def png_bytes():
    from PIL import Image, ImageDraw
    im = Image.new('RGB', (320, 200), 'white'); dr = ImageDraw.Draw(im)
    dr.text((10, 10), 'SYNTHETIC TEST DOCUMENT - NOT A REAL DEA REGISTRATION', fill='black')
    dr.text((10, 40), 'Holder: Test Doctor-One', fill='black')
    b = io.BytesIO(); im.save(b, 'PNG'); return b.getvalue()


def pdf_bytes(pad):
    body = b'%PDF-1.4\n% SYNTHETIC TEST DOCUMENT (TASK-0077 smoke), not a real record\n'
    body += b'% ' + b'x' * pad + b'\n'
    body += (b'1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n'
             b'3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n')
    return body


kb = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', '..', 'knowledgebase', 'credentialing', 'providers.json')))
P = next(p for p in kb['providers'] if p['identifier'] == 'AMRS-DR-0001')
A = 'super_admin'
created = {'credential': [], 'document': [], 'reference': []}
try:
    st, cfg, _ = req(A, 'GET', C + '/config')
    check('config', A, st, [200], ok=(st == 200 and cfg.get('configured') is True), note=f"configured={cfg.get('configured')} kbStatus={cfg.get('kbStatus')} maxBytes={cfg.get('documents', {}).get('maxBytes')}")
    st, pr, _ = req(A, 'GET', C + '/providers?q=' + P['identifier'])
    res = [r for r in (pr.get('results') or []) if (r['provider'].get('identifier') == P['identifier'])]
    check('providers?q=identifier', A, st, [200], ok=(st == 200 and len(res) == 1), note=f'{len(res)} match')
    PU = res[0]['provider']['uuid']
    # DEA: 2nd letter = holder's last-name initial (Doctor-One -> D); six generated digits + check digit
    num = dea('B' + P['family'][0].upper(), '%06d' % (int(time.time()) % 1000000))
    cu = str(uuid.uuid4())
    body = {'uuid': cu, 'provider': PU, 'type': 'dea', 'number': num, 'jurisdiction': 'Testland',
            'issuedOn': '2025-01-01', 'expiresOn': time.strftime('%Y-%m-%d', time.gmtime(time.time() + 45 * 86400)),
            'deaSchedules': ['2', '3', '4', '5'], 'notes': 'SYNTHETIC smoke record (TASK-0077), void after'}
    st, cr, _ = req(A, 'POST', C + '/credential', body)
    if st == 201:
        created['credential'].append(cu)
    check('credential create (DEA)', A, st, [201], note=f"type={cr.get('type')} effectiveStatus={cr.get('effectiveStatus')} daysLeft={cr.get('daysLeft')} alertLevel={cr.get('alertLevel')} warnings={[w.get('code') for w in cr.get('warnings') or []]}")
    st, cr2, _ = req(A, 'POST', C + '/credential', body)
    check('credential create same uuid (retry-safe)', A, st, [200], ok=(st == 200 and cr2.get('uuid') == cu))
    st, bad, _ = req(A, 'POST', C + '/credential', dict(body, uuid=str(uuid.uuid4()), number=num[:-1] + str((int(num[-1]) + 1) % 10)))
    codes = [g.get('code') for g in (bad.get('error') or {}).get('globalErrors') or []]
    check('credential bad DEA check digit', A, st, [400], ok=(st == 400 and any('deaCheckDigit' in (c or '') for c in codes)), note=str(codes))
    # documents
    png = png_bytes()
    mp, ct = multipart({'provider': PU, 'credential': cu, 'title': 'SYNTHETIC DEA (smoke)'}, 'dea-smoke.png', png, 'image/png')
    st, d1, _ = upload(A, mp, ct)
    if st == 201:
        created['document'].append(d1['uuid'])
    check('document upload PNG (credential)', A, st, [201], ok=(st == 201 and d1.get('sha256') == hashlib.sha256(png).hexdigest()), note=f"{len(png)} B mime={d1.get('mimeType')}")
    pdf = pdf_bytes(2 * 1024 * 1024)
    mp, ct = multipart({'provider': PU, 'title': 'SYNTHETIC PDF (smoke)'}, 'smoke.pdf', pdf, 'application/pdf')
    st, d2, _ = upload(A, mp, ct)
    if st == 201:
        created['document'].append(d2['uuid'])
    check('document upload PDF ~2 MB (provider)', A, st, [201], ok=(st == 201 and d2.get('sha256') == hashlib.sha256(pdf).hexdigest()), note=f"{len(pdf)} B mime={d2.get('mimeType')}")
    big = pdf_bytes(int(10.5 * 1024 * 1024))
    mp, ct = multipart({'provider': PU, 'title': 'SYNTHETIC oversize'}, 'big.pdf', big, 'application/pdf')
    st, d3, _ = upload(A, mp, ct)
    codes = [g.get('code') for g in (d3.get('error') or {}).get('globalErrors') or []] if isinstance(d3, dict) and isinstance(d3.get('error'), dict) else []
    if st == 201:
        created['document'].append(d3['uuid'])
    check('document 10.5 MB refused by module', A, st, [400], ok=(st == 400 and any('fileTooLarge' in (c or '') for c in codes)), note=f'{len(big)} B {codes}')
    if created['document']:
        st, b, hd = req(A, 'GET', C + f"/document/{created['document'][0]}/file", raw=True)
        check('document download PNG', A, st, [200], ok=(st == 200 and hashlib.sha256(b).hexdigest() == hashlib.sha256(png).hexdigest() and 'no-store' in hd.get('Cache-Control', '')), note=f"ct={hd.get('Content-Type')} nosniff={hd.get('X-Content-Type-Options')}")
    st, al, _ = req(A, 'GET', C + '/alerts?provider=' + PU)
    mine = [r for r in al.get('results') or [] if r.get('record', {}).get('uuid') == cu]
    check('alerts (provider)', A, st, [200], ok=(st == 200 and len(mine) == 1 and mine[0].get('level') == '60'), note=f"counts={al.get('counts')} mine={[(m.get('level'), m.get('daysLeft')) for m in mine]}")
    st, alall, _ = req(A, 'GET', C + '/alerts')
    check('alerts (all)', A, st, [200], note=f"counts={alall.get('counts')}")
    ru = str(uuid.uuid4())
    st, rf, _ = req(A, 'POST', C + '/reference', {'uuid': ru, 'provider': PU, 'refereeName': 'Test Referee-One', 'refereeRole': 'Medical Director (synthetic)',
                                                  'refereeEmail': 'referee-one@example.org', 'relationship': 'supervisor', 'notes': 'SYNTHETIC smoke'})
    if st == 201:
        created['reference'].append(ru)
    check('reference create', A, st, [201], note=f"status={rf.get('status')}")
    st, mt, _ = req(A, 'GET', C + f'/reference/{ru}/mailto')
    href = mt.get('href') or ''
    check('reference mailto', A, st, [200], ok=(st == 200 and href.startswith('mailto:referee-one@example.org?') and 'subject=' in href and 'body=' in href), note=f"replyToMissing={mt.get('replyToMissing')} len={len(href)}")
    # 1.8.1: a reference letter (owner = the reference) marks the reference received, same transaction
    letter = pdf_bytes(4096).replace(b'(TASK-0077 smoke)', b'(TASK-0077 smoke, reference letter)')
    mp, ct = multipart({'provider': PU, 'reference': ru, 'title': 'SYNTHETIC reference letter (smoke)'}, 'letter.pdf', letter, 'application/pdf')
    st, d4, _ = upload(A, mp, ct)
    if st == 201:
        created['document'].append(d4['uuid'])
    own = (d4.get('owner') or {}) if isinstance(d4, dict) else {}
    check('reference letter upload', A, st, [201], ok=(st == 201 and own.get('kind') == 'reference' and own.get('uuid') == ru and d4.get('sha256') == hashlib.sha256(letter).hexdigest()),
          note=f"{len(letter)} B owner={own.get('kind')} sha256={(d4.get('sha256') or '')[:12] if isinstance(d4, dict) else ''}")
    st, rf2, _ = req(A, 'GET', C + f'/reference/{ru}')
    today = alall.get('today')
    check('reference received after letter', A, st, [200], ok=(st == 200 and rf2.get('status') == 'received' and rf2.get('receivedOn') == today and len(rf2.get('documents') or []) == 1),
          note=f"status={rf2.get('status')} receivedOn={rf2.get('receivedOn')} today={today} letters={len(rf2.get('documents') or [])}")
    st, pv, _ = req(A, 'GET', C + '/provider/' + PU)
    check('provider detail', A, st, [200], note=f"credentials={len(pv.get('credentials') or [])} documents={len(pv.get('documents') or [])} references={len(pv.get('references') or [])}")
    # nurse: no credentialing privileges
    N = 'nurse'
    for step, m, u, b in [('config', 'GET', C + '/config', None), ('providers', 'GET', C + '/providers', None),
                          ('credential list', 'GET', C + '/credential?provider=' + PU, None),
                          ('credential create', 'POST', C + '/credential', dict(body, uuid=str(uuid.uuid4())))]:
        st, x, _ = req(N, m, u, b)
        check(f'nurse {step}', N, st, [403])
    mp, ct = multipart({'provider': PU}, 'n.png', png, 'image/png')
    st, x, _ = upload(N, mp, ct)
    check('nurse document upload', N, st, [403])
    st, x, _ = req(A, 'POST', C + '/document', mp, ct)  # Basic auth only, no cookie
    check('document upload with Basic auth only (no session cookie) = 401 at the gateway (SEC-1781)', A, st, [401],
          ok=isinstance(x, dict) and x.get('error') == 'unauthenticated', note=json.dumps(x)[:80])
    if created['document']:
        st, x, _ = req(N, 'GET', C + f"/document/{created['document'][0]}/file", raw=True)
        check('nurse document download', N, st, [403])
        st, x, _ = req(N, 'POST', C + f"/document/{created['document'][0]}/extraction", {'accepted': True, 'engine': 'x', 'model': 'x', 'fields': {}})
        check('nurse extraction accept', N, st, [403])
    # extract
    exres = None
    if EXTRACT:
        img = open(EXTRACT, 'rb').read()
        mime = 'image/png' if img[:8] == b'\x89PNG\r\n\x1a\n' else 'image/jpeg'
        for who, exp in (('nurse', [403]), (A, [200])):
            st, s, hd = req(who, 'GET', BASE + '/ws/rest/v1/session')
            ck = '; '.join(c.split(';')[0] for k, c in hd.items() if k.lower() == 'set-cookie') or ''
            t0 = time.time()
            st, ex, _ = req(who, 'POST', BASE + '/agenticmrs-ai/v1/credential-extract', img, mime, cookie=ck)
            f = ex.get('fields') or {} if isinstance(ex, dict) else {}
            if who == A and st == 200:
                exres = ex
            check(f'credential-extract ({os.path.basename(EXTRACT)})', who, st, exp,
                  note=(f"readable={ex.get('readable')} engine={ex.get('engine')} model={ex.get('model')} local={ex.get('local')} source={ex.get('source')} "
                        f"doc_type={f.get('doc_type')} number={f.get('number')} holder={f.get('holder_name')} expires={f.get('expires_on')} issued={f.get('issued_on')} "
                        f"{round(time.time() - t0, 1)} s") if st == 200 else str(ex)[:120])
    # extraction accept on the PNG document (the user pressed Save on the AI pre-fill)
    if created['document']:
        du = created['document'][0]
        if exres and exres.get('readable'):
            f = exres.get('fields') or {}
            m = {'number': 'number', 'holder_name': 'holderName', 'issuing_authority': 'issuingAuthority', 'jurisdiction': 'jurisdiction',
                 'issued_on': 'issuedOn', 'expires_on': 'expiresOn', 'dea_schedules': 'deaSchedules'}
            fields = {v: f[k] for k, v in m.items() if f.get(k) is not None}
            conf = {m[k]: v for k, v in (exres.get('confidence') or {}).items() if k in m and m[k] in fields}
            eng, mod = exres.get('engine') or 'unknown', exres.get('model') or 'unknown'
        else:
            fields = {'type': 'dea', 'number': num, 'holderName': 'Test Doctor-One', 'expiresOn': body['expiresOn'], 'deaSchedules': ['2', '3', '4', '5']}
            conf = {'number': 0.9}
            eng, mod = 'smoke', 'synthetic'
        xb = {'accepted': False, 'engine': eng, 'model': mod, 'fields': fields, 'confidence': conf}
        st, x, _ = req(A, 'POST', C + f'/document/{du}/extraction', xb)
        codes = [g.get('code') for g in (x.get('error') or {}).get('globalErrors') or []] if isinstance(x, dict) else []
        check('extraction accepted=false refused', A, st, [400], ok=(st == 400 and any('extractionNotAccepted' in (c or '') for c in codes)), note=str(codes))
        gsha = (exres or {}).get('sha256')  # the gateway read the eval JPEG, not this PNG: a mismatch must be refused
        if gsha:
            st, x, _ = req(A, 'POST', C + f'/document/{du}/extraction', dict(xb, accepted=True, sha256=gsha))
            codes = [g.get('code') for g in (x.get('error') or {}).get('globalErrors') or []] if isinstance(x, dict) else []
            check('1.8.2 accept with the sha256 of another file refused', A, st, [400], ok=any('extractionInvalid' in (c or '') for c in codes), note=str(codes))
            gsha = None
        st, x, _ = req(A, 'POST', C + f'/document/{du}/extraction', dict(xb, accepted=True))
        xe = (x.get('extraction') or {}) if isinstance(x, dict) else {}
        # 1.8.2 (SEC-1784): kept = the sent fields that equal the saved credential (the DEA record owning the PNG)
        same = lambda k, v: (k == 'holderName' and str(v).strip().lower() == 'test doctor-one') or (
            k in body and (str(v).strip().lower() == str(body[k]).strip().lower() if not isinstance(v, list) else set(v) == set(body[k])))
        want_kept = {k: v for k, v in fields.items() if same(k, v)}
        kept, notkept = xe.get('fields') or {}, set(xe.get('notKept') or [])
        check('extraction accept', A, st, [200], ok=(st == 200 and kept == want_kept and notkept == set(fields) - set(want_kept)
                                                    and bool(xe.get('acceptedBy')) and bool(xe.get('acceptedOn')) and xe.get('sha256') == gsha),
              note=f"engine={xe.get('engine')} kept={sorted(kept)} notKept={sorted(notkept)} sha256 bound={xe.get('sha256') == gsha and bool(gsha)} "
                   f"acceptedBy={(xe.get('acceptedBy') or {}).get('display')}")
        st, x, _ = req(A, 'GET', C + f'/document/{du}')
        check('document shows accepted extraction', A, st, [200], ok=(st == 200 and (x.get('extraction') or {}).get('fields') == want_kept
                                                                       and set((x.get('extraction') or {}).get('notKept') or []) == notkept))
        st, x, _ = req(A, 'GET', C + f'/credential/{cu}')
        check('extraction did not change the credential', A, st, [200], ok=(st == 200 and x.get('number') == num and x.get('expiresOn') == body['expiresOn']),
              note=f"number kept={x.get('number') == num}")
finally:
    for d in created['document']:
        st, _, _ = req(A, 'DELETE', C + f'/document/{d}?reason=smoke%20cleanup')
        check('cleanup void document', A, st, [204])
    for r in created['reference']:
        st, _, _ = req(A, 'DELETE', C + f'/reference/{r}?reason=smoke%20cleanup')
        check('cleanup void reference', A, st, [204])
    for c in created['credential']:
        st, _, _ = req(A, 'DELETE', C + f'/credential/{c}?reason=smoke%20cleanup')
        check('cleanup void credential', A, st, [204])
    if created['credential']:
        st, x, _ = req(A, 'GET', C + f"/credential/{created['credential'][0]}")
        check('voided credential = 404', A, st, [404])
    n = sum(1 for r in rows if r['pass'])
    print(f"RESULT {'OK' if n == len(rows) else 'FAIL'} {n}/{len(rows)}")
