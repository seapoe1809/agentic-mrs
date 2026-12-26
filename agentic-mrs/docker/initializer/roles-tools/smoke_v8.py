# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""TASK-0070 cycle 4 live smoke: pending orders (cosign) + order acknowledgement, agenticmrsepisodes 1.4.0.
Runbook step 8 for roles v8 is smoke_v7.py (regression, unchanged paths) followed by this script.

usage: python3 -I smoke_v8.py <persona password file (.personas.local)> <results.jsonl> [--module]
  --module  before roles v8 (module just deployed, v7 roles): admin (superuser + provider) submits, super_admin
            (superuser, eligible) cosigns / returns, admin withdraws; the v7 doctor (no Cosign Orders) is an
            ineligible cosigner (400); order-ack POST / DELETE / pending per scope as admin.
  default   roles v8: nurse submits (cosigner type-ahead by last name, ineligible pharmacist / lab tech / clerk / self =
            400, direct order = 403 and nothing stored), doctor cosigns (orderer = doctor, the nurse = second encounter
            provider), return (reason required) + resend + edit and cosign (changes recorded), mid-level cosigns,
            super_admin overrides (Cosign Any Order), withdraw, wrong-user / no-privilege refusals; order-ack per scope.
Synthea patients only (picked with no active visit and no active orders); admin opens a visit per patient. Cleanup
(always, all over REST, nothing deleted by SQL): acks undone by the login that made them, cosigned encounters + visits
voided (voids their orders), requests still open withdrawn by their sender; the rows stay in their final state, and the
agenticmrs.lastCosigner user property is put back as it was. HTTP through the gateway container;
credentials on curl's stdin config, never printed. Exit 0 only if every row passed.
TASK-0072 (2026-12-19): since cycle 5 (episodes 1.5.x, ADR 0016) a mid-level cosign needs a supervising doctor, so the
default mode sets the midlevel's agenticmrs.defaultSupervisor to the doctor first and puts it back as it was at the end
(before, the run passed only when another run had left a supervisor set).
"""
import datetime, json, subprocess, sys, uuid

GW, DB = 'agenticmrs-gateway-1', 'agenticmrs-db-1'
REST = 'http://localhost/openmrs/ws/rest/v1/'
# SEC[P2|SECRETS|SEC-0007]: dev-default admin credentials used for the local dev stack only (same as Makefile); read from a secret store before any shared use
ADMIN = 'admin:Admin123'
pw = json.load(open(sys.argv[1]))['password']
out = open(sys.argv[2], 'a')
MODULE = '--module' in sys.argv
RUN = datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ')
TAG = 'TASK-0070 smoke_v8 (synthetic)'
ET_ORDER = '39da3525-afe4-45ff-8977-c53b7b359158'
ROLE_CLINICIAN = '240b26f9-dd88-4172-823d-4a8bfeb7841f'
CARE_OUT, CARE_IN = '6f0c9a92-6f24-11e3-af88-005056821db0', 'c365e560-c3ec-11e3-9c1a-0800200c9a66'
DRUG = 'dfd36a48-1946-454c-bc04-8dc7cada7120'  # Acetaminophen 325 mg
C_HB = '21AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'  # Haemoglobin (test order)
# Simple dosing (values the phone sends; seen on live drug orders): Tablet, Oral, frequency 136ebdb7 (order_frequency), Days
DOSE_UNITS, ROUTE, FREQUENCY = '1513AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', '160240AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', '136ebdb7-e989-47cf-8ec2-4e8b2ffe0ab3'
DURATION_UNITS = '1072AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
now = lambda: datetime.datetime.now(datetime.timezone.utc)
ts = lambda d: d.strftime('%Y-%m-%dT%H:%M:%S.000+0000')


def call(method, url, body=None, auth=ADMIN):
    full = url if url.startswith('http') else REST + url
    cmd = ['docker', 'exec', '-i', GW, 'curl', '-s', '-X', method, '-w', '\n%{http_code}', '-K', '-', '-H', 'Accept: application/json']
    if body is not None:
        cmd += ['-H', 'Content-Type: application/json', '--data-binary', json.dumps(body)]  # synthetic data only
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
        return (e.get('message') or '')[:220] if isinstance(e, dict) else str(e)[:220]
    return str(d)[:220]


results, ok = [], True


def rec(who, path, step, code, expect, data=None, check=None):
    """expect 'ok' (2xx), or an int / tuple of ints (refusal codes). check = (bool, why) on a 2xx."""
    global ok
    if check is not None and 200 <= code < 300 and not check[0]:
        data, code = {'error': {'message': 'content check failed: ' + check[1]}}, 299
    exp = expect if isinstance(expect, tuple) else ((expect,) if isinstance(expect, int) else None)
    passed = (200 <= code < 300 and code != 299) if exp is None else code in exp
    row = {'ts': now().isoformat(timespec='seconds'), 'run': RUN, 'mode': 'module' if MODULE else 'v8', 'persona': who,
           'path': path, 'step': step, 'status': code, 'expect': '2xx' if exp is None else list(exp), 'pass': passed}
    if not passed or exp is not None:
        row['body'] = short(data)
    ok &= passed
    out.write(json.dumps(row) + '\n'); out.flush(); results.append(row)
    print(('PASS ' if passed else 'FAIL ') + f"{who:11} {path:22} {step:62} {code} (expect {row['expect']})"
          + ('' if passed and exp is None else '  ' + row.get('body', '')))
    return passed


def A(login):
    return ADMIN if login == 'admin' else f'{login}:{pw}'


created = {'visit': [], 'encounter': [], 'pending': {}, 'ack': {}}  # pending / ack: uuid -> login that made it


def provider_of(login):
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


def drug(patient, prov, text='1 tablet twice daily for 3 days'):
    # TASK-0071: the phone's shape (orders.resource.ts buildNewOrderPayload). Episodes 1.5.x (SEC-1473 / SEC-1483) take
    # Simple dosing only, so the old FreeText row (dosingInstructions) is refused at submit; the text goes to instructions.
    return {'type': 'drugorder', 'action': 'NEW', 'patient': patient, 'careSetting': CARE_IN, 'orderer': prov, 'drug': DRUG,
            'dosingType': 'org.openmrs.SimpleDosingInstructions', 'dose': 1, 'doseUnits': DOSE_UNITS, 'route': ROUTE,
            'frequency': FREQUENCY, 'asNeeded': False, 'duration': 3, 'durationUnits': DURATION_UNITS, 'quantity': 6,
            'quantityUnits': DOSE_UNITS, 'numRefills': 0, 'instructions': f'{text} ({TAG})'}


def test(patient, prov, urgency='ROUTINE'):
    return {'type': 'testorder', 'action': 'NEW', 'patient': patient, 'careSetting': CARE_OUT, 'orderer': prov,
            'concept': C_HB, 'urgency': urgency}


def basket(patient, visit, prov, orders):
    return {'patient': patient, 'encounterType': ET_ORDER, 'visit': visit, 'location': LOCATION,
            'encounterProviders': [{'provider': prov, 'encounterRole': ROLE_CLINICIAN}], 'obs': [], 'orders': orders}


def submit(login, cosigner, b, step, expect='ok', puid=None, prev=None, check_msg=None):
    body = {'uuid': puid or str(uuid.uuid4()), 'cosigner': cosigner, 'note': TAG, 'basket': b}
    if prev:
        body['previousPendingOrder'] = prev
    c, d = call('POST', 'agenticmrs/pendingorder', body, A(login))
    chk = None
    if expect == 'ok':
        chk = (isinstance(d, dict) and d.get('status') == 'PENDING' and d.get('uuid') == body['uuid'], 'status PENDING, client uuid kept')
    elif check_msg and isinstance(d, dict):
        chk = None
        if check_msg not in json.dumps(d):
            c = 299 if 200 <= c < 300 else c
    rec(login, 'PENDING_ORDER_SUBMIT', step, c, expect, d, chk)
    if 200 <= c < 300 and isinstance(d, dict) and d.get('uuid'):
        if d['uuid'] not in created['pending']:
            created['pending'][d['uuid']] = login
        return d
    return None


def decide(login, puid, action, body, step, expect='ok', check=None):
    c, d = call('POST', f'agenticmrs/pendingorder/{puid}/{action}', body, A(login))
    rec(login, 'PENDING_ORDER_DECIDE' if action != 'withdraw' else 'PENDING_ORDER_SUBMIT', step, c, expect, d,
        check(d) if (check and 200 <= c < 300) else None)
    if 200 <= c < 300 and isinstance(d, dict) and (d.get('encounter') or {}).get('uuid'):
        if d['encounter']['uuid'] not in created['encounter']:
            created['encounter'].append(d['encounter']['uuid'])
    return c, d


def check_cosigned(login, d, orderer, submitter_prov, n_orders):
    """the real orders: orderer = the cosigning provider; the submitter = a second encounter provider."""
    enc = (d.get('encounter') or {}).get('uuid')
    orders = d.get('orders') or []
    ok1 = len(orders) == n_orders and not d.get('alreadyCosigned') and (d.get('pendingOrder') or {}).get('status') == 'COSIGNED'
    rec(login, 'PENDING_ORDER_DECIDE', f'cosign reply: COSIGNED, {n_orders} order(s), encounter', 200 if ok1 and enc else 299, 'ok', d)
    for o in orders:
        c, od = call('GET', f"order/{o['uuid']}?v=custom:(uuid,orderer:(uuid),encounter:(uuid),action,voided)")
        rec('admin', 'PENDING_ORDER_DECIDE', f"real {o.get('type')} {o.get('orderNumber')}: orderer = cosigner", c, 'ok', od,
            (((od or {}).get('orderer') or {}).get('uuid') == orderer and ((od or {}).get('encounter') or {}).get('uuid') == enc,
             f'orderer {((od or {}).get("orderer") or {}).get("uuid")} expected {orderer}'))
    c, ed = call('GET', f'encounter/{enc}?v=custom:(uuid,encounterProviders:(provider:(uuid),encounterRole:(uuid)))')
    provs = [((x.get('provider') or {}).get('uuid')) for x in (ed or {}).get('encounterProviders') or []]
    rec('admin', 'PENDING_ORDER_DECIDE', 'encounter providers = [cosigner, submitter]', c, 'ok', ed,
        (orderer in provs and submitter_prov in provs, f'providers {provs}'))


def ack_flow(login, scope, order_uuid, location=None, expect='ok', step_extra=''):
    q = f'agenticmrs/orderack/pending?scope={scope}' + (f'&location={location}' if location else '') + '&limit=200'
    c, d = call('GET', q, auth=A(login))
    listed = isinstance(d, dict) and order_uuid in [x.get('uuid') for x in d.get('results') or []]
    rec(login, 'ORDER_ACK', f'pending?scope={scope} lists the order{step_extra}', c, expect if expect != 'ok' else 'ok', d,
        (listed, f'order not in the {scope} pending list (total {(d or {}).get("totalCount") if isinstance(d, dict) else "?"})') if expect == 'ok' else None)
    au = str(uuid.uuid4())
    c, d = call('POST', 'agenticmrs/orderack', {'uuid': au, 'order': order_uuid, 'scope': scope, 'note': TAG}, A(login))
    rec(login, 'ORDER_ACK', f'POST orderack scope={scope}{step_extra}', c, expect, d,
        (isinstance(d, dict) and d.get('uuid') == au, 'client uuid kept') if expect == 'ok' else None)
    if not (200 <= c < 300):
        return None
    created['ack'][au] = login
    c, d = call('POST', 'agenticmrs/orderack', {'uuid': au, 'order': order_uuid, 'scope': scope}, A(login))
    rec(login, 'ORDER_ACK', f'POST orderack again (same uuid) = same row', c, 'ok', d,
        (isinstance(d, dict) and d.get('uuid') == au, 'same uuid'))
    c, d = call('GET', q, auth=A(login))
    gone = isinstance(d, dict) and order_uuid not in [x.get('uuid') for x in d.get('results') or []]
    rec(login, 'ORDER_ACK', f'pending?scope={scope} no longer lists it', c, 'ok', d, (gone, 'still listed'))
    c, d = call('GET', f'agenticmrs/orderack?order={order_uuid}', auth=A(login))
    rec(login, 'ORDER_ACK', 'GET orderack?order= shows the ack', c, 'ok', d,
        (au in [x.get('uuid') for x in (d or {}).get('results') or []], 'ack not listed'))
    return au


def undo(login, au, step='DELETE orderack (undo own)', expect='ok'):
    c, d = call('DELETE', f'agenticmrs/orderack/{au}?reason=smoke', auth=A(login))
    rec(login, 'ORDER_ACK', step, c, expect, d)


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
            print('  pending', pu, d['status'], 'withdraw', call('POST', f'agenticmrs/pendingorder/{pu}/withdraw', {'reason': 'TASK-0070 clean-up'}, auth=A(who))[0])


def cleanup():
    print('--- cleanup (admin)')
    for au, who in created['ack'].items():  # only the login that acknowledged can undo it
        print('  ack void', au, call('DELETE', f'agenticmrs/orderack/{au}?reason=smoke%20cleanup', auth=A(who))[0])
    for e in created['encounter']:
        print('  encounter', e, call('DELETE', f'encounter/{e}?reason=TASK-0070%20smoke_v8')[0])
    for v in created['visit']:
        _, es = call('GET', f'encounter?visit={v}&v=custom:(uuid)')
        for x in (es or {}).get('results') or []:
            if x['uuid'] not in created['encounter']:
                print('  encounter (visit)', x['uuid'], call('DELETE', f"encounter/{x['uuid']}?reason=TASK-0070%20smoke_v8")[0])
        print('  visit', v, call('DELETE', f'visit/{v}?reason=TASK-0070%20smoke_v8')[0])
    ids = lambda xs: ','.join("'%s'" % x for x in xs if all(ch in '0123456789abcdef-' for ch in x))
    withdraw_open()
    back = [put_property(uid, 'agenticmrs.lastCosigner', before) for uid, before in LAST_COSIGNER.items()]
    if not MODULE:  # TASK-0072: the midlevel's supervisor back as it was
        c, d = call('POST', 'agenticmrs/me/supervisor', {'supervisor': SUP_BEFORE}, A('midlevel'))
        print('  midlevel supervisor put back', c)
        back.append(c == 200)
    left = sql(f"select (select count(*) from agenticmrs_pending_order p where p.status in ('PENDING','RETURNED') and p.uuid in ({ids(created['pending']) or 'null'}) and not exists (select 1 from agenticmrs_pending_order n where n.previous_pending_order_id = p.pending_order_id)),"
               f"(select count(*) from agenticmrs_order_ack where voided = 0 and uuid in ({ids(created['ack']) or 'null'})),"
               f"(select count(*) from encounter where voided = 0 and uuid in ({ids(created['encounter']) or 'null'})),"
               f"(select count(*) from visit where voided = 0 and uuid in ({ids(created['visit']) or 'null'}));").split()
    left.append(str(back.count(False)))
    print('  left after cleanup (open requests, unvoided acks, open encounters, open visits, properties not put back):', left, '| kept in their final state: requests', len(created['pending']), 'acks', len(created['ack']))
    return left


_, vt = call('GET', 'visittype?v=custom:(uuid,display)')
VISIT_TYPE = next((x['uuid'] for x in vt['results'] if x['display'] == 'Facility Visit'), vt['results'][0]['uuid'])
_, locs = call('GET', 'location?tag=Visit%20Location&v=custom:(uuid)&limit=1')
LOCATION = locs['results'][0]['uuid']
LOGINS = ['admin', 'super_admin'] + ([] if MODULE else ['doctor', 'midlevel', 'nurse', 'pharmacist', 'lab_tech', 'clerk'])
if MODULE:
    LOGINS.append('doctor')
PROV, USER = {}, {}
for l in LOGINS:
    PROV[l], USER[l] = provider_of(l)
LAST_COSIGNER = {}
for l in LOGINS:
    v = sql(f"select up.property_value from user_property up join users u on u.user_id = up.user_id where u.uuid = '{USER[l]}' and up.property = 'agenticmrs.lastCosigner';").strip()
    LAST_COSIGNER[USER[l]] = v or None
SUP_BEFORE = None
if not MODULE:  # TASK-0072: cycle 5 rule, a mid-level cosign needs a supervising doctor
    SUP_BEFORE = sql(f"select up.property_value from user_property up join users u on u.user_id = up.user_id where u.uuid = '{USER['midlevel']}' and up.property = 'agenticmrs.defaultSupervisor';").strip() or None
    _c, _d = call('POST', 'agenticmrs/me/supervisor', {'supervisor': PROV['doctor']}, A('midlevel'))
    if _c != 200:
        raise SystemExit(f'midlevel supervisor setup failed {_c} {short(_d)}')
patients = pick_patients(2 if MODULE else 5)
print('setup', json.dumps({'run': RUN, 'mode': 'module' if MODULE else 'v8', 'location': LOCATION, 'patients': patients,
                           'providers': PROV}))


def module_flow():
    sub, cos = 'admin', 'super_admin'
    p0, p1 = patients
    v0, v1 = admin_visit(p0), admin_visit(p1)
    c, d = call('GET', 'agenticmrs/pendingorder/cosigners?q=lo', auth=A(sub))
    rec(sub, 'PENDING_ORDER_SUBMIT', f"cosigners?q=lo (super_admin listed: {PROV[cos] in [x.get('uuid') for x in (d or {}).get('results') or []]}, info)", c, 'ok', d)
    c, d = call('GET', 'agenticmrs/pendingorder/cosigners?q=l', auth=A(sub))
    rec(sub, 'PENDING_ORDER_SUBMIT', 'cosigners?q=l (1 letter) = 400', c, 400, d)
    submit(sub, PROV['doctor'], basket(p0, v0, PROV[sub], [test(p0, PROV[sub])]), 'submit naming the v7 doctor (no Cosign Orders) = 400', 400)
    submit(sub, PROV[sub], basket(p0, v0, PROV[sub], [test(p0, PROV[sub])]), 'submit naming yourself = 400', 400)
    a = submit(sub, PROV[cos], basket(p0, v0, PROV[sub], [test(p0, PROV[sub]), drug(p0, PROV[sub])]), 'submit A (test + drug) -> super_admin')
    if not a:
        return
    again = submit(sub, PROV[cos], basket(p0, v0, PROV[sub], [test(p0, PROV[sub]), drug(p0, PROV[sub])]), 're-POST A (same uuid) = same row', puid=a['uuid'])
    c, d = call('GET', f'agenticmrs/pendingorder?patient={p0}', auth=A(sub))
    rec(sub, 'PENDING_ORDER_READ', 'GET ?patient= has exactly 1 row (idempotent)', c, 'ok', d, ((d or {}).get('totalCount') == 1, f"totalCount {(d or {}).get('totalCount')}"))
    c, d = call('GET', 'agenticmrs/pendingorder?cosigner=me&status=PENDING', auth=A(cos))
    rec(cos, 'PENDING_ORDER_READ', 'GET ?cosigner=me lists A', c, 'ok', d, (a['uuid'] in [x['uuid'] for x in (d or {}).get('results') or []], 'A not listed'))
    c, d = call('GET', f"agenticmrs/pendingorder/{a['uuid']}", auth=A(cos))
    rec(cos, 'PENDING_ORDER_READ', 'GET /{uuid}: lines from the dictionary + SUBMITTED event', c, 'ok', d,
        (len((d or {}).get('lines') or []) == 2 and [e.get('action') for e in (d or {}).get('events') or []] == ['SUBMITTED'], 'lines / events'))
    decide(sub, a['uuid'], 'cosign', {}, 'submitter cosigns own = 403', 403)
    c, d = decide(cos, a['uuid'], 'cosign', {}, 'super_admin cosigns A')
    if 200 <= c < 300:
        check_cosigned(cos, d, PROV[cos], PROV[sub], 2)
        c2, d2 = decide(cos, a['uuid'], 'cosign', {}, 'cosign A again = alreadyCosigned, nothing new',
                        check=lambda x: (x.get('alreadyCosigned') is True and x['encounter']['uuid'] == d['encounter']['uuid'], 'alreadyCosigned'))
        test_order = next(o['uuid'] for o in d['orders'] if o.get('type') == 'testorder')
        drug_order = next(o['uuid'] for o in d['orders'] if o.get('type') == 'drugorder')
        c, dd = call('GET', f'agenticmrs/pendingorder/cosigners/default?visit={v0}', auth=A(sub))
        rec(sub, 'PENDING_ORDER_SUBMIT', 'cosigners/default?visit= = the provider on the visit', c, 'ok', dd,
            (((dd or {}).get('cosigner') or {}).get('uuid') == PROV[cos] and (dd or {}).get('source') == 'visit', f'{short(dd)}'))
        # order-ack, all four scopes as admin (superuser)
        au = ack_flow(sub, 'lab', test_order)
        if au:
            undo(sub, au)
            c, d = call('GET', 'agenticmrs/orderack/pending?scope=lab&limit=200', auth=A(sub))
            rec(sub, 'ORDER_ACK', 'after undo the lab pending list has it again', c, 'ok', d,
                (test_order in [x.get('uuid') for x in (d or {}).get('results') or []], 'not back'))
        au = ack_flow(sub, 'pharmacist', drug_order)
        au = ack_flow(sub, 'nurse', test_order, LOCATION)
        c, d = call('POST', 'agenticmrs/orderack', {'order': drug_order, 'scope': 'lab'}, A(sub))
        rec(sub, 'ORDER_ACK', 'scope lab on a drug order = 400', c, 400, d)
        c, d = call('GET', 'agenticmrs/orderack/pending?scope=nurse', auth=A(sub))
        rec(sub, 'ORDER_ACK', 'nurse scope without location = 400', c, 400, d)
    # return, resend, edit and cosign, withdraw
    b = submit(sub, PROV[cos], basket(p1, v1, PROV[sub], [drug(p1, PROV[sub])]), 'submit B (drug) -> super_admin')
    if not b:
        return
    decide(cos, b['uuid'], 'return', {}, 'return without a reason = 400', 400)
    decide(cos, b['uuid'], 'return', {'reason': 'Dose unclear (smoke)'}, 'return B with a reason',
           check=lambda x: (x.get('status') == 'RETURNED' and x.get('returnReason'), 'RETURNED + reason'))
    decide(cos, b['uuid'], 'return', {'reason': 'again'}, 'return B again = unchanged',
           check=lambda x: (x.get('status') == 'RETURNED', 'RETURNED'))
    decide(cos, b['uuid'], 'cosign', {}, 'cosign a RETURNED row = 400', 400)
    r = submit(sub, PROV[cos], basket(p1, v1, PROV[sub], [drug(p1, PROV[sub])]), 'resend B as C (previousPendingOrder)', prev=b['uuid'])
    if r:
        edited = basket(p1, v1, PROV[cos], [drug(p1, PROV[cos], '1 tablet three times daily for 3 days')])
        c, d = decide(cos, r['uuid'], 'cosign', {'basket': edited}, 'edit and cosign C (dosing changed)',
                      check=lambda x: (bool(((x.get('pendingOrder') or {}).get('changes') or {}).get('changed')), 'changes recorded'))
        if 200 <= c < 300:
            check_cosigned(cos, d, PROV[cos], PROV[sub], 1)
    w = submit(sub, PROV[cos], basket(p1, v1, PROV[sub], [test(p1, PROV[sub], 'STAT')]), 'submit D (test) -> super_admin')
    if w:
        decide(cos, w['uuid'], 'withdraw', {'reason': 'smoke'}, 'cosigner withdraws = 403 (submitter only)', 403)
        decide(sub, w['uuid'], 'withdraw', {'reason': 'smoke'}, 'submitter withdraws D',
               check=lambda x: (x.get('status') == 'WITHDRAWN', 'WITHDRAWN'))
        decide(cos, w['uuid'], 'cosign', {}, 'cosign a WITHDRAWN row = 400', 400)


def v8_flow():
    n, doc, mid, sa = 'nurse', 'doctor', 'midlevel', 'super_admin'
    pa, pc, pd, pe, pf = patients
    va, vc, vd, ve, vf = [admin_visit(p) for p in patients]
    # cosigner type-ahead (family name "Login" for all dev persona logins)
    c, d = call('GET', 'agenticmrs/pendingorder/cosigners?q=lo', auth=A(n))
    got = [x.get('uuid') for x in (d or {}).get('results') or []]
    rec(n, 'PENDING_ORDER_SUBMIT', 'cosigners?q=lo: doctor + midlevel, no nurse / pharmacist / lab / clerk', c, 'ok', d,
        (PROV[doc] in got and PROV[mid] in got and not {PROV[x] for x in (n, 'pharmacist', 'lab_tech', 'clerk')} & set(got),
         f'got {got}'))
    lbl = {x.get('uuid'): x.get('label') for x in (d or {}).get('results') or []}
    rec(n, 'PENDING_ORDER_SUBMIT', f"cosigner labels: doctor={lbl.get(PROV[doc])!r} midlevel={lbl.get(PROV[mid])!r}", c, 'ok', d,
        (lbl.get(PROV[doc]) == 'Doctor', 'doctor label'))
    c, d = call('GET', 'agenticmrs/pendingorder/cosigners?q=LOG', auth=A(n))
    rec(n, 'PENDING_ORDER_SUBMIT', 'cosigners?q=LOG (case-insensitive prefix)', c, 'ok', d,
        (PROV[doc] in [x.get('uuid') for x in (d or {}).get('results') or []], 'doctor missing'))
    c, d = call('GET', 'agenticmrs/pendingorder/cosigners?q=zz', auth=A(n))
    rec(n, 'PENDING_ORDER_SUBMIT', 'cosigners?q=zz = empty', c, 'ok', d, ((d or {}).get('results') == [], 'not empty'))
    c, d = call('GET', 'agenticmrs/pendingorder/cosigners?q=l', auth=A(n))
    rec(n, 'PENDING_ORDER_SUBMIT', 'cosigners?q=l (1 letter) = 400', c, 400, d)
    for bad in ('pharmacist', 'lab_tech', 'clerk', n):
        submit(n, PROV[bad], basket(pa, va, PROV[n], [test(pa, PROV[n])]), f'submit naming {bad} = 400 (not eligible / self)', 400)
    # direct order = 403, nothing stored
    _, before = call('GET', f'order?patient={pa}&v=custom:(uuid)')
    c, d = call('POST', 'encounter', {'patient': pa, 'encounterType': ET_ORDER, 'visit': va, 'location': LOCATION,
                                      'encounterProviders': [{'provider': PROV[n], 'encounterRole': ROLE_CLINICIAN}],
                                      'orders': [{k: v for k, v in test(pa, PROV[n]).items() if k != 'action'}]}, A(n))
    rec(n, 'ORDER_CREATE', 'nurse direct order POST /encounter = 403', c, 403, d)
    if 200 <= c < 300 and isinstance(d, dict):
        created['encounter'].append(d['uuid'])
    _, after = call('GET', f'order?patient={pa}&v=custom:(uuid)')
    rec(n, 'ORDER_CREATE', 'nurse direct order: nothing stored', 200 if len((after or {}).get('results') or []) == len((before or {}).get('results') or []) else 299, 'ok', after)
    for who in ('pharmacist', 'lab_tech', 'clerk', doc):
        submit(who, PROV[mid], basket(pa, va, PROV[who], [test(pa, PROV[who])]), f'{who} submits (no Submit privilege) = 403', 403)
    for who in ('pharmacist', 'lab_tech', 'clerk'):
        c, d = call('GET', 'agenticmrs/pendingorder/cosigners?q=lo', auth=A(who))
        rec(who, 'PENDING_ORDER_READ', 'cosigners?q=lo = 403', c, 403, d)
        c, d = call('GET', 'agenticmrs/pendingorder?submitter=me', auth=A(who))
        rec(who, 'PENDING_ORDER_READ', 'GET ?submitter=me = 403', c, 403, d)
    # A: nurse -> doctor, doctor cosigns
    a = submit(n, PROV[doc], basket(pa, va, PROV[n], [test(pa, PROV[n]), drug(pa, PROV[n])]), 'nurse submits A (test + drug) -> doctor')
    if a:
        c, d = call('GET', 'agenticmrs/pendingorder?submitter=me&status=PENDING,RETURNED', auth=A(n))
        rec(n, 'PENDING_ORDER_READ', 'Sent list ?submitter=me lists A', c, 'ok', d, (a['uuid'] in [x['uuid'] for x in (d or {}).get('results') or []], 'missing'))
        c, d = call('GET', 'agenticmrs/pendingorder?cosigner=me&status=PENDING', auth=A(doc))
        rec(doc, 'PENDING_ORDER_READ', 'cosign inbox ?cosigner=me lists A', c, 'ok', d, (a['uuid'] in [x['uuid'] for x in (d or {}).get('results') or []], 'missing'))
        c, d = call('GET', f'order?patient={pa}&v=custom:(uuid)')
        rec('admin', 'PENDING_ORDER_SUBMIT', 'nothing active before cosign', c, 'ok', d, (not (d or {}).get('results'), 'orders exist'))
        decide(n, a['uuid'], 'cosign', {}, 'nurse cosigns own = 403', 403)
        decide(mid, a['uuid'], 'cosign', {}, 'midlevel cosigns A named to doctor = 403', 403)
        decide(mid, a['uuid'], 'return', {'reason': 'x'}, 'midlevel returns A named to doctor = 403', 403)
        decide('pharmacist', a['uuid'], 'cosign', {}, 'pharmacist cosigns = 403', 403)
        c, d = decide(doc, a['uuid'], 'cosign', {}, 'doctor cosigns A')
        if 200 <= c < 300:
            check_cosigned(doc, d, PROV[doc], PROV[n], 2)
            c, dd = call('GET', 'agenticmrs/pendingorder?submitter=me&status=PENDING', auth=A(n))
            rec(n, 'PENDING_ORDER_READ', 'Sent list (PENDING) no longer lists A', c, 'ok', dd, (a['uuid'] not in [x['uuid'] for x in (dd or {}).get('results') or []], 'still listed'))
            c, dd = call('GET', f'agenticmrs/pendingorder/cosigners/default?visit={va}', auth=A(n))
            rec(n, 'PENDING_ORDER_SUBMIT', 'cosigners/default?visit= = the doctor on the visit', c, 'ok', dd,
                (((dd or {}).get('cosigner') or {}).get('uuid') == PROV[doc] and (dd or {}).get('source') == 'visit', short(dd)))
            test_order = next(o['uuid'] for o in d['orders'] if o.get('type') == 'testorder')
            drug_order = next(o['uuid'] for o in d['orders'] if o.get('type') == 'drugorder')
            # order acknowledgement per scope
            au = ack_flow(n, 'nurse', test_order, LOCATION)
            if au:
                undo('pharmacist', au, "pharmacist undoes the nurse's ack = refused", (400, 403))
                undo(n, au)
            ack_flow('pharmacist', 'pharmacist', drug_order)
            c, d2 = call('POST', 'agenticmrs/orderack', {'order': drug_order, 'scope': 'lab'}, A('lab_tech'))
            rec('lab_tech', 'ORDER_ACK', 'scope lab on a drug order = 400', c, 400, d2)
            ack_flow('lab_tech', 'lab', test_order)
            for who in ('clerk', doc, mid):
                c, d2 = call('POST', 'agenticmrs/orderack', {'order': test_order, 'scope': 'nurse'}, A(who))
                rec(who, 'ORDER_ACK', 'POST orderack (no Acknowledge Orders) = 403', c, 403, d2)
            c, d2 = call('GET', 'agenticmrs/orderack/pending?scope=clerk', auth=A('clerk'))
            rec('clerk', 'ORDER_ACK', 'pending?scope=clerk = 403', c, 403, d2)
            c, d2 = call('GET', f'agenticmrs/orderack?order={test_order}', auth=A(doc))
            rec(doc, 'ORDER_ACK', 'doctor reads "Acknowledged by" (Get Orders)', c, 'ok', d2)
    # B: return (reason), resend as C, edit and cosign
    b = submit(n, PROV[doc], basket(pc, vc, PROV[n], [drug(pc, PROV[n])]), 'nurse submits B (drug) -> doctor')
    if b:
        decide(doc, b['uuid'], 'return', {}, 'doctor returns B without a reason = 400', 400)
        decide(doc, b['uuid'], 'return', {'reason': 'Dose too high for weight (smoke)'}, 'doctor returns B with a reason',
               check=lambda x: (x.get('status') == 'RETURNED' and 'Dose' in (x.get('returnReason') or ''), 'RETURNED + reason'))
        c, d = call('GET', 'agenticmrs/pendingorder?submitter=me&status=RETURNED', auth=A(n))
        rec(n, 'PENDING_ORDER_READ', "nurse's Returned list shows B with the reason", c, 'ok', d,
            (any(x['uuid'] == b['uuid'] and x.get('returnReason') for x in (d or {}).get('results') or []), 'missing'))
        decide(doc, b['uuid'], 'cosign', {}, 'doctor cosigns a RETURNED row = 400', 400)
        submit(doc, PROV[mid], basket(pc, vc, PROV[doc], [drug(pc, PROV[doc])]), 'doctor resends the nurse\'s B = 403', 403, prev=b['uuid'])
        r = submit(n, PROV[doc], basket(pc, vc, PROV[n], [drug(pc, PROV[n], '1 tablet once daily for 3 days')]), 'nurse edits + resends B as C (previousPendingOrder)', prev=b['uuid'])
        if r:
            edited = basket(pc, vc, PROV[doc], [drug(pc, PROV[doc], '1 tablet twice daily for 2 days')])
            c, d = decide(doc, r['uuid'], 'cosign', {'basket': edited}, 'doctor edits and cosigns C',
                          check=lambda x: (bool(((x.get('pendingOrder') or {}).get('changes') or {}).get('changed')), 'changes recorded'))
            if 200 <= c < 300:
                check_cosigned(doc, d, PROV[doc], PROV[n], 1)
                c, dd = call('GET', f"agenticmrs/pendingorder/{r['uuid']}", auth=A(n))
                rec(n, 'PENDING_ORDER_READ', 'C history: SUBMITTED, EDITED, COSIGNED', c, 'ok', dd,
                    ([e.get('action') for e in (dd or {}).get('events') or []][-2:] == ['EDITED', 'COSIGNED'] or
                     {'EDITED', 'COSIGNED'} <= {e.get('action') for e in (dd or {}).get('events') or []},
                     str([e.get('action') for e in (dd or {}).get('events') or []])))
    # D: midlevel cosigns
    dmid = submit(n, PROV[mid], basket(pd, vd, PROV[n], [test(pd, PROV[n])]), 'nurse submits D (test) -> midlevel')
    if dmid:
        decide(doc, dmid['uuid'], 'cosign', {}, 'doctor cosigns D named to midlevel = 403', 403)
        c, d = decide(mid, dmid['uuid'], 'cosign', {}, 'midlevel cosigns D')
        if 200 <= c < 300:
            check_cosigned(mid, d, PROV[mid], PROV[n], 1)
    # E: super_admin override (Cosign Any Order)
    e = submit(n, PROV[doc], basket(pe, ve, PROV[n], [test(pe, PROV[n])]), 'nurse submits E (test) -> doctor')
    if e:
        c, d = decide(sa, e['uuid'], 'cosign', {}, 'super_admin cosigns E named to doctor (Cosign Any Order)')
        if 200 <= c < 300:
            check_cosigned(sa, d, PROV[sa], PROV[n], 1)
    # F: withdraw
    f = submit(n, PROV[doc], basket(pf, vf, PROV[n], [test(pf, PROV[n])]), 'nurse submits F (test) -> doctor')
    if f:
        decide(doc, f['uuid'], 'withdraw', {}, 'doctor withdraws F = 403 (submitter only)', 403)
        decide(n, f['uuid'], 'withdraw', {'reason': 'smoke'}, 'nurse withdraws F', check=lambda x: (x.get('status') == 'WITHDRAWN', 'WITHDRAWN'))
        decide(doc, f['uuid'], 'cosign', {}, 'doctor cosigns a WITHDRAWN row = 400', 400)
        c, d = call('GET', 'agenticmrs/pendingorder?cosigner=me&status=PENDING', auth=A(doc))
        rec(doc, 'PENDING_ORDER_READ', 'inbox no longer lists F', c, 'ok', d, (f['uuid'] not in [x['uuid'] for x in (d or {}).get('results') or []], 'listed'))


left = None
try:
    module_flow() if MODULE else v8_flow()
finally:
    left = cleanup()
n_ok = sum(1 for r in results if r['pass'])
clean = left == ['0', '0', '0', '0', '0']
print(f"RESULT {'OK' if ok and clean else 'FAIL'}: {n_ok}/{len(results)} rows passed, cleanup {'clean' if clean else left} (run {RUN})")
sys.exit(0 if ok and clean else 1)
