#!/usr/bin/env python3
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""ui-tester VERIFY45: live refusal shapes of POST /ws/rest/v1/password on a new SYNTHETIC login (added as
persona-credentialer). Passwords live in memory only: never printed or written. Prints keys, message text and sizes.
usage: python3 -I tests/e2e/tools/verify45_pw.py <run dir>   (cleanup: verify43_data.py cleanup <run dir> staff-pwrest)"""
import base64, json, os, secrets, string, sys, time, urllib.error, urllib.request, uuid
REST = 'http://localhost/openmrs/ws/rest/v1'
HERE = os.path.dirname(os.path.abspath(__file__))
PW = os.environ.get('AGENTICMRS_DEV_PERSONA_PASSWORD') or json.load(open(os.path.join(HERE, '..', '.personas.local')))['password']


def call(m, url, body, user, pw):
    r = urllib.request.Request(f'{REST}/{url}', data=None if body is None else json.dumps(body).encode(), method=m, headers={
        'Authorization': 'Basic ' + base64.b64encode(f'{user}:{pw}'.encode()).decode(), 'Content-Type': 'application/json', 'Accept': 'application/json'})
    try:
        with urllib.request.urlopen(r, timeout=60) as x:
            return x.status, x.headers.get('Content-Type'), x.read().decode()
    except urllib.error.HTTPError as e:
        return e.code, e.headers.get('Content-Type'), e.read().decode()


def strong():
    return 'Zz' + ''.join(secrets.choice(string.ascii_letters) for _ in range(12)) + '47'


run = sys.argv[1]
sfx = ''.join(secrets.choice(string.ascii_uppercase) for _ in range(4))
c, _, t = call('POST', 'agenticmrs/credentialing/provider', {'uuid': str(uuid.uuid4()), 'givenName': 'Zzstaff', 'familyName': f'Fortyfivepw{sfx}',
               'identifier': f'ZZV45-PW-{sfx}', 'persona': 'nurse', 'birthdate': '1980-02-02'}, 'persona-credentialer', PW)
j = json.loads(t)
assert c == 201, (c, t[:300])
json.dump({'provider': [j['provider']['uuid']], 'user': [j['account']['uuid']], 'person': [j['person']['uuid']]}, open(f'{run}/created-43-staff-pwrest.json', 'w'))
user, temp = j['account']['username'], j['account']['temporaryPassword']
good = strong()
out = []


def shape(case, old, new, asuser=user, aspw=None):
    st, ct, b = call('POST', 'password', {'oldPassword': old, 'newPassword': new}, asuser, aspw or temp)
    try:
        d = json.loads(b) if b.strip() else None
    except ValueError:
        d = 'not json'
    leak = [n for n, v in (('old', old), ('new', new), ('temp', temp)) if v and len(v) > 5 and v in b]
    row = {'case': case, 'status': st, 'contentType': ct, 'bytes': len(b)}
    if isinstance(d, dict):
        row['topLevelKeys'] = list(d)
        row['message'] = d.get('message')
        row['localizedMessage'] = d.get('localizedMessage')
        row['errors'] = d.get('errors') if not isinstance(d.get('errors'), (dict, list)) else type(d['errors']).__name__
        e = d.get('error')
        row['error'] = None if not isinstance(e, dict) else {'keys': list(e), 'message': e.get('message'), 'code': e.get('code'),
            'globalErrors': [{k: g.get(k) for k in ('code', 'message')} for g in e.get('globalErrors') or []], 'fieldErrors': list((e.get('fieldErrors') or {}))}
        row['hasStackTrace'] = 'stackTrace' in b
    else:
        row['body'] = 'empty' if d is None else d
    row['passwordInBody'] = leak
    for k in ('message', 'localizedMessage'):
        if any(v and len(v) > 2 and v in str(row.get(k)) for v in (old, new, temp)):
            row[k] = '<contains a password: withheld>'
    out.append(row)
    print(json.dumps(row))


shape('wrong old password', 'Wrong' + strong(), good)
shape('new = old', temp, temp)
shape('too short (4: Aa1x)', temp, 'Aa1x')
shape('missing upper case', temp, 'zz' + ''.join(secrets.choice(string.ascii_lowercase) for _ in range(10)) + '47')
shape('missing lower case', temp, 'ZZ' + ''.join(secrets.choice(string.ascii_uppercase) for _ in range(10)) + '47')
shape('missing digit', temp, 'Zz' + ''.join(secrets.choice(string.ascii_letters) for _ in range(12)))
shape('only digits', temp, '4' + ''.join(secrets.choice(string.digits) for _ in range(12)))
shape('new = username', temp, user)
shape('empty new', temp, '')
shape('empty old', '', good)
st, _, b = call('GET', 'session', None, user, temp)
print('flag after the refusals:', json.loads(b)['user'].get('userProperties', {}).get('forcePassword'))
st, _, b = call('GET', 'systemsetting?q=security.password&v=custom:(property,value)', None, user, temp)
print('rules read as the new nurse login:', st, len(b), [x['property'] for x in json.loads(b).get('results', [])] if st == 200 else json.loads(b).get('error', {}).get('message', '')[:120])
shape('success', temp, good)
print('old password after:', json.loads(call('GET', 'session', None, user, temp)[2]).get('authenticated'))
s = json.loads(call('GET', 'session', None, user, good)[2])
print('new password after:', s.get('authenticated'), 'flag:', (s.get('user') or {}).get('userProperties', {}).get('forcePassword'))
json.dump(out, open(f'{run}/results/password-shapes.json', 'w'), indent=1)
