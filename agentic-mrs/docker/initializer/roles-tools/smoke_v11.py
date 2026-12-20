# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""TASK-0073 cycle 7a live smoke: order.complete on roles v10+; since 2026-12-20 (episodes 1.7.2, BUG-0330) Mark done / Undo go
through the module endpoints POST /agenticmrs/order/{uuid}/complete | /undo-complete (the stock fulfillerdetails path
is kept below only for the SEC-1521 residual rows). Original description:

usage: python3 -I smoke_v11.py <persona password file (.personas.local)> <results.jsonl>

Setup (admin): one generated patient without an active visit / orders, an admin visit and ONE order encounter (orderer =
the doctor's provider) with four orders (Other C = untouched, for the refusal checks): Other A (testorder on CIEL 5622 "Other", the phone's free-text Other order),
Other B (same, fulfiller status RECEIVED + comment set by admin first, for the "restore the earlier value" Undo) and a
drug order (Acetaminophen, Simple dosing).
  nurse      GET /order/{A}?v=custom:(uuid,fulfillerStatus,fulfillerComment) = 200 (look before a resend); Mark done
             POST /order/{A}/fulfillerdetails/ {COMPLETED, "Done by … · …"} = 2xx and reads back; same POST again
             (duplicate tap) = 2xx, unchanged; Undo {fulfillerStatus:null, fulfillerComment:null} = 2xx but NOTHING
             changes (CORE row, verified 2026-12-20: core 2.9.0 OrderServiceImpl.updateOrderFulfillerStatus sets status /
             comment / accession only when non-null, so null can never clear them; the row FAILS if core starts clearing,
             so the phone can be told). Probes on A (recorded, informational): status "" ; comment "" only ;
             {RECEIVED, ""}. Other C (untouched): bad status "DONE" = 400 and C stays null.
             Other B: Mark done, Undo with the earlier value {RECEIVED, earlier comment} = 2xx, reads back RECEIVED.
  known      nurse Mark done on the DRUG order over REST = 2xx (SEC-1521: Edit Orders is not limited by order type; the
             phone never shows Mark done on drug rows, display only), then cleared by admin.
  others     pharmacist / lab_tech hold Edit Orders since v4 (fulfiller PATCH on dispense / lab work): recorded as KNOWN
             if 2xx (the phone shows them no order.complete, display only, SEC-1521); clerk = 403 on C and C stays null.
             doctor GET = 200 (reads the Done-by line).
Cleanup (always): order fulfiller state cleared by SQL on this run's own orders (REST cannot clear it), the order encounter + visit voided (voids the orders). Synthea
patients only. Credentials on curl's stdin config, never printed. Exit 0 only if every row passed (KNOWN rows pass).
"""
import datetime, json, subprocess, sys, uuid

GW, DB = 'agenticmrs-gateway-1', 'agenticmrs-db-1'
REST = 'http://localhost/openmrs/ws/rest/v1/'
# SEC[P2|SECRETS|SEC-0007]: dev-default admin credentials used for the local dev stack only (same as Makefile); read from a secret store before any shared use
ADMIN = 'admin:Admin123'
pw = json.load(open(sys.argv[1]))['password']
out = open(sys.argv[2], 'a')
RUN = datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ')
TAG = 'TASK-0073 smoke_v11 (synthetic)'
ET_ORDER = '39da3525-afe4-45ff-8977-c53b7b359158'
ROLE_CLINICIAN = '240b26f9-dd88-4172-823d-4a8bfeb7841f'
CARE_OUT, CARE_IN = '6f0c9a92-6f24-11e3-af88-005056821db0', 'c365e560-c3ec-11e3-9c1a-0800200c9a66'
C_OTHER = '5622AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'  # CIEL 5622 "Other" (phone: free-text Other order = testorder on it)
DRUG = 'dfd36a48-1946-454c-bc04-8dc7cada7120'  # Acetaminophen 325 mg
DOSE_UNITS, ROUTE, FREQUENCY = '1513AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', '160240AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', '136ebdb7-e989-47cf-8ec2-4e8b2ffe0ab3'
DURATION_UNITS = '1072AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
now = lambda: datetime.datetime.now(datetime.timezone.utc)
ts = lambda d: d.strftime('%Y-%m-%dT%H:%M:%S.000+0000')
FD = 'order/{}/fulfillerdetails/'
READ = 'order/{}?v=custom:(uuid,fulfillerStatus,fulfillerComment)'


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


def short(d):
    if isinstance(d, dict) and 'error' in d:
        e = d['error']
        if isinstance(e, dict):
            g = e.get('globalErrors') or []
            if g:
                return f"{g[0].get('code')}: {(g[0].get('message') or '')[:180]}"
            return (e.get('message') or '')[:220]
        return str(e)[:220]
    if isinstance(d, dict) and 'fulfillerStatus' in d:
        return f"fulfillerStatus={d.get('fulfillerStatus')!r} fulfillerComment={d.get('fulfillerComment')!r}"
    return str(d)[:220]


results, ok = [], True


def rec(who, path, step, code, expect, data=None, check=None, known=None):
    """expect 'ok' (2xx) or an int / tuple; check = (bool, why). known = text: a pass recorded as KNOWN (display-only limit)."""
    global ok
    exp = expect if isinstance(expect, tuple) else ((expect,) if isinstance(expect, int) else None)
    passed = (200 <= code < 300) if exp is None else code in exp
    if passed and check is not None and not check[0]:
        data, code, passed = {'error': {'message': 'content check failed: ' + check[1]}}, 299, False
    row = {'ts': now().isoformat(timespec='seconds'), 'run': RUN, 'persona': who, 'path': path, 'step': step,
           'status': code, 'expect': '2xx' if exp is None else list(exp), 'pass': passed, 'body': short(data)}
    if known and passed:
        row['known'] = known
    ok &= passed
    out.write(json.dumps(row) + '\n'); out.flush(); results.append(row)
    tag = ('KNOWN' if known and passed else 'PASS ') if passed else 'FAIL '
    print(tag + f" {who:10} {path:15} {step:84} {code} (expect {row['expect']})  {row['body'][:150]}")
    return passed


def A(login):
    return ADMIN if login == 'admin' else f'{login}:{pw}'


def read(order, auth=ADMIN):
    c, d = call('GET', READ.format(order), auth=auth)
    return c, d, ((d or {}).get('fulfillerStatus'), (d or {}).get('fulfillerComment')) if isinstance(d, dict) else (None, None)


created = {'visit': [], 'encounter': [], 'order': []}


def provider_of(login):
    _, s = call('GET', 'session?v=custom:(currentProvider:(uuid,display),user:(uuid,display))', auth=A(login))
    return ((s or {}).get('currentProvider') or {}).get('uuid'), ((s or {}).get('user') or {}).get('display')


def pick_patient():
    for q in ('Ma', 'An', 'Jo', 'Le', 'Ro', 'Sa', 'Da', 'Ka', 'Mi', 'Ch'):
        _, pts = call('GET', f'patient?q={q}&limit=40&v=custom:(uuid)')
        for p in (pts or {}).get('results') or []:
            u = p['uuid']
            _, v = call('GET', f'visit?patient={u}&includeInactive=false&v=custom:(uuid)')
            if (v or {}).get('results'):
                continue
            _, o = call('GET', f'order?patient={u}&v=custom:(uuid)&limit=5')
            if (o or {}).get('results'):
                continue
            return u
    raise SystemExit('no patient without an active visit / active orders')


def cleanup():
    print('--- cleanup (admin)')
    ids = lambda xs: ','.join("'%s'" % x for x in xs if all(ch in '0123456789abcdef-' for ch in x)) or 'null'
    if created['order']:  # REST cannot clear a fulfiller status (core ignores null): this run's own synthetic orders only
        subprocess.run(['docker', 'exec', '-i', DB, 'sh', '-c', 'mysql -uroot -p"${MYSQL_ROOT_PASSWORD:-openmrs}" openmrs -N'],
                       input=f"update orders set fulfiller_status = null, fulfiller_comment = null where uuid in ({ids(created['order'])});".encode(),
                       capture_output=True)
        print('  fulfiller state cleared (SQL) on', len(created['order']), 'orders')
    for e in created['encounter']:
        print('  encounter', e, call('DELETE', f'encounter/{e}?reason=TASK-0073%20smoke_v11')[0])
    for v in created['visit']:
        print('  visit', v, call('DELETE', f'visit/{v}?reason=TASK-0073%20smoke_v11')[0])
    left = subprocess.run(['docker', 'exec', '-i', DB, 'sh', '-c', 'mysql -uroot -p"${MYSQL_ROOT_PASSWORD:-openmrs}" openmrs -N'],
                          input=(f"select (select count(*) from orders where (voided = 0 or fulfiller_status is not null) and uuid in ({ids(created['order'])})),"
                                 f"(select count(*) from encounter where voided = 0 and uuid in ({ids(created['encounter'])})),"
                                 f"(select count(*) from visit where voided = 0 and uuid in ({ids(created['visit'])}));").encode(),
                          capture_output=True).stdout.decode().split()
    print('  left after cleanup (open or fulfiller-set orders, open encounters, open visits):', left)
    return left


_, vt = call('GET', 'visittype?v=custom:(uuid,display)')
VISIT_TYPE = next((x['uuid'] for x in vt['results'] if x['display'] == 'Facility Visit'), vt['results'][0]['uuid'])
_, locs = call('GET', 'location?tag=Visit%20Location&v=custom:(uuid)&limit=1')
LOCATION = locs['results'][0]['uuid']
PROV, NAME = {}, {}
for l in ('doctor', 'nurse', 'pharmacist', 'lab_tech', 'clerk'):
    PROV[l], NAME[l] = provider_of(l)
patient = pick_patient()
print('setup', json.dumps({'run': RUN, 'location': LOCATION, 'patient': patient, 'orderer': PROV['doctor']}))


def setup_orders():
    c, v = call('POST', 'visit', {'patient': patient, 'visitType': VISIT_TYPE, 'location': LOCATION,
                                  'startDatetime': ts(now() - datetime.timedelta(minutes=30))})
    if c != 201:
        raise SystemExit(f'admin visit failed {c} {short(v)}')
    created['visit'].append(v['uuid'])
    ua, ub, uc, ud = (str(uuid.uuid4()) for _ in range(4))
    other = lambda u, words: {'uuid': u, 'type': 'testorder', 'action': 'NEW', 'patient': patient, 'careSetting': CARE_OUT,
                              'orderer': PROV['doctor'], 'concept': C_OTHER, 'urgency': 'ROUTINE', 'instructions': f'{words} ({TAG})'}
    drug = {'uuid': ud, 'type': 'drugorder', 'action': 'NEW', 'patient': patient, 'careSetting': CARE_IN, 'orderer': PROV['doctor'],
            'drug': DRUG, 'dosingType': 'org.openmrs.SimpleDosingInstructions', 'dose': 1, 'doseUnits': DOSE_UNITS, 'route': ROUTE,
            'frequency': FREQUENCY, 'asNeeded': False, 'duration': 3, 'durationUnits': DURATION_UNITS, 'quantity': 6,
            'quantityUnits': DOSE_UNITS, 'numRefills': 0, 'instructions': f'1 tablet twice daily for 3 days ({TAG})'}
    body = {'patient': patient, 'encounterType': ET_ORDER, 'visit': v['uuid'], 'location': LOCATION,
            'encounterDatetime': ts(now() - datetime.timedelta(minutes=5)),
            'encounterProviders': [{'provider': PROV['doctor'], 'encounterRole': ROLE_CLINICIAN}], 'obs': [],
            'orders': [other(ua, 'Dressing change left forearm'), other(ub, 'Wound swab before dressing'),
                       other(uc, 'Elevate the left arm'), drug]}
    c, e = call('POST', 'encounter', body)
    if c != 201:
        raise SystemExit(f'admin order encounter failed {c} {short(e)}')
    created['encounter'].append(e['uuid'])
    created['order'] += [ua, ub, uc, ud]
    return ua, ub, uc, ud


try:
    A_, B_, C_, D_ = setup_orders()
    stamp = lambda who: f"Done by {NAME[who]} · {now().isoformat(timespec='seconds').replace('+00:00', 'Z')}"

    # --- nurse: Mark done + Undo on Other A through the module (BUG-0330, episodes 1.7.1+; the phone's path since then) ---
    MC = 'agenticmrs/order/{}/'
    c, d, st = read(A_, A('nurse'))
    rec('nurse', 'ORDER_COMPLETE', 'GET order A = 200, fulfiller empty', c, 200, d, (st == (None, None), f'state {st}'))
    cu = str(uuid.uuid4())
    c, d = call('POST', MC.format(A_) + 'complete', {'uuid': cu}, A('nurse'))
    ev = ((d or {}).get('event') or {}).get('uuid') if isinstance(d, dict) else None
    rec('nurse', 'ORDER_COMPLETE', 'POST /agenticmrs/order/A/complete {uuid} (Mark done) = 200, done', c, 200, d,
        (isinstance(d, dict) and d.get('done') is True and d.get('fulfillerStatus') == 'COMPLETED', short(d)))
    c, d, st = read(A_, A('nurse'))
    rec('nurse', 'ORDER_COMPLETE', 'read back A = COMPLETED (no comment sent)', c, 200, d, (st[0] == 'COMPLETED', f'state {st}'))
    c, d = call('POST', MC.format(A_) + 'complete', {'uuid': cu}, A('nurse'))
    rec('nurse', 'ORDER_COMPLETE', 'same client uuid again (double tap / resend) = 200, same event', c, 200, d,
        (isinstance(d, dict) and (d.get('event') or {}).get('uuid') == ev, short(d)))
    c, d = call('GET', MC.format(A_) + 'completion', auth=A('doctor'))
    rec('doctor', 'ORDER_COMPLETE', 'doctor GET /completion = 200, Done by the nurse (event user)', c, 200, d,
        (isinstance(d, dict) and d.get('done') is True and (d.get('event') or {}).get('action') == 'COMPLETED'
         and bool(((d.get('event') or {}).get('user') or {}).get('display')), short(d)))
    c, d = call('POST', MC.format(A_) + 'undo-complete', {'event': ev}, A('nurse'))
    undo_code, undo_body = c, d
    rec('nurse', 'ORDER_COMPLETE', 'UNDO POST /agenticmrs/order/A/undo-complete {event} = 200', c, 200, d)
    c, d, st = read(A_, A('nurse'))
    undo_state = st
    rec('nurse', 'ORDER_COMPLETE', 'read back A after Undo = null / null (the module restores null; stock core could not)', c, 200, d,
        (st == (None, None), f'state {st}'))
    probes = {}
    for label, body in (('status "" + comment ""', {'fulfillerStatus': '', 'fulfillerComment': ''}),):
        c, d = call('POST', FD.format(A_), body, A('nurse'))
        c2, d2, st = read(A_)
        probes[label] = {'status': c, 'body': short(d), 'readBack': st}
        print(f'PROBE nurse      A stock fulfillerdetails {label:24} -> {c} {short(d)[:90]} | reads back {st}')
    c, d = call('POST', FD.format(C_), {'fulfillerStatus': 'DONE', 'fulfillerComment': 'x'}, A('nurse'))
    rec('nurse', 'ORDER_COMPLETE', 'stock path: bad status "DONE" on C = 400', c, 400, d)
    c, d, st = read(C_)
    rec('admin', 'ORDER_COMPLETE', 'C after the bad status = still null / null (nothing stored)', c, 200, d, (st == (None, None), f'state {st}'))

    # --- Undo restores the earlier value (Other B, RECEIVED set first by admin on the stock path) ---
    earlier = f'Received for swab ({TAG})'
    c, d = call('POST', FD.format(B_), {'fulfillerStatus': 'RECEIVED', 'fulfillerComment': earlier})
    rec('admin', 'setup', 'admin sets B = RECEIVED + comment (earlier value)', c, 'ok', d)
    c, d = call('POST', MC.format(B_) + 'complete', {'uuid': str(uuid.uuid4())}, A('nurse'))
    evb = ((d or {}).get('event') or {}).get('uuid') if isinstance(d, dict) else None
    rec('nurse', 'ORDER_COMPLETE', 'Mark done B via the module (was RECEIVED) = 200', c, 200, d)
    c, d = call('POST', MC.format(B_) + 'undo-complete', {'event': evb}, A('nurse'))
    c2, d2, st = read(B_, A('nurse'))
    rec('nurse', 'ORDER_COMPLETE', 'UNDO B = 200, reads back the earlier RECEIVED + comment', c, 200, d,
        (st == ('RECEIVED', earlier), f'state {st}'))
    c, d = call('POST', MC.format(D_) + 'complete', {'uuid': str(uuid.uuid4())}, A('nurse'))
    rec('nurse', 'ORDER_COMPLETE', 'module Mark done on the DRUG order = 400 drugOrder (SEC-1521 closed for the module path)', c, 400, d,
        (isinstance(d, dict) and 'drugOrder' in short(d), short(d)))

    # --- SEC-1521 known: nurse completes a DRUG order over REST ---
    c, d = call('POST', FD.format(D_), {'fulfillerStatus': 'COMPLETED', 'fulfillerComment': stamp('nurse')}, A('nurse'))
    c2, d2, st = read(D_)
    rec('nurse', 'ORDER_COMPLETE', 'Mark done on the DRUG order over REST (phone never offers it)', c, 'ok', d,
        (st[0] == 'COMPLETED', f'state {st}'), known='SEC-1521: Edit Orders not limited by order type (display only)')

    # --- other personas (on the untouched Other C) ---
    c, d = call('POST', 'agenticmrs/order/{}/complete'.format(C_), {'uuid': str(uuid.uuid4())}, A('clerk'))
    rec('clerk', 'ORDER_COMPLETE', 'clerk POST /agenticmrs/order/C/complete = 403', c, 403, d)
    c, d = call('POST', FD.format(C_), {'fulfillerStatus': 'COMPLETED', 'fulfillerComment': stamp('clerk')}, A('clerk'))
    rec('clerk', 'ORDER_COMPLETE', 'clerk POST fulfillerdetails C (stock path) = 403', c, 403, d)
    c, d, st = read(C_)
    rec('admin', 'ORDER_COMPLETE', 'C after the clerk = still null / null (nothing stored)', c, 200, d, (st == (None, None), f'state {st}'))
    c, d = call('POST', FD.format(B_), {'fulfillerStatus': 'COMPLETED', 'fulfillerComment': stamp('clerk')}, A('clerk'))
    c2, d2, st = read(B_)
    rec('clerk', 'ORDER_COMPLETE', 'clerk POST fulfillerdetails B = 403, B stays RECEIVED', c, 403, d, (st == ('RECEIVED', earlier), f'state {st}'))
    for who in ('pharmacist', 'lab_tech'):
        c, d = call('POST', FD.format(C_), {'fulfillerStatus': 'COMPLETED', 'fulfillerComment': stamp(who)}, A(who))
        if c == 403:
            rec(who, 'ORDER_COMPLETE', f'{who} POST fulfillerdetails C = 403', c, 403, d)
        else:
            rec(who, 'ORDER_COMPLETE', f'{who} POST fulfillerdetails C (holds Edit Orders since v4; phone shows no Mark done)', c, 'ok', d,
                known='SEC-1521 class: Edit Orders held for dispense / lab fulfiller updates; order.complete = 0 (display only)')
    print('PROBES', json.dumps(probes, ensure_ascii=False))
    print('UNDO-NULL', json.dumps({'status': undo_code, 'body': short(undo_body), 'readBack': undo_state}))
finally:
    left = cleanup()
print(f"RESULT {'OK' if ok and left == ['0', '0', '0'] else 'FAIL'} {sum(r['pass'] for r in results)}/{len(results)}"
      f" (known {sum(1 for r in results if r.get('known'))}), cleanup {'clean' if left == ['0', '0', '0'] else left}")
sys.exit(0 if ok and left == ['0', '0', '0'] else 1)
