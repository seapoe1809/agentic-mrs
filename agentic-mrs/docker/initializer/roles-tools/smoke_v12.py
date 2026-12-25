# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""TASK-0074 / TASK-0075 / BUG-0330 live smoke on episodes 1.7.4 (written on 1.7.2) + roles v11: MAR doses, the signed label token end to
end, the SEC-1551 / SEC-1552 negatives and the module order-complete endpoints.
1.7.4 / gateway v2 (SEC-1563): every med-label call sends the dose context (?order=&patient=); the token is bound to it.
Rows: token for another order / another patient -> not_done + LABEL_TOKEN_CONTEXT; correctly signed v1 token (re-signed
in memory with the dev key, never printed) -> not_done + LABEL_TOKEN_INVALID; right context -> match; replay of the same
token on the same order (after the first dose was voided) -> not_done + LABEL_TOKEN_INVALID; no / bad context -> 400.

usage: python3 smoke_v12.py <persona password file (.personas.local)> <results.jsonl>   (no -I: needs Pillow, often in the user site)

Setup (admin, generated data only): an adult Synthea patient P without an active visit / orders and a child patient C
(2-16 y, no weight in 30 days, no active visit); a visit each started 15 h ago, an Admission encounter for P at the visit
location (ward list), a Drug allergy to Amoxicillin for P, ONE order encounter for P (orderer = the doctor's provider,
dateActivated 14 h ago) with: ACET1 Acetaminophen 325 mg OD (label match + duplicate), ACET2..5 (Paracetamol 100 / 300 mg,
Ibuprofen Co, Metformin Co: one active order per drug) every hour for the replay / other-user / tamper / mismatch rows (ACET2 also
carries the doctor's dose for the void rules: its q1h slot is always open, see the MAR rules section), MET Metformin 1000 mg BD
(late dose, dose / route refusals), PRN Paracetamol 500 mg q4h as needed, STAT
Ondansetron urgency STAT, AMOX Amoxicillin 500 mg OD (allergy), OXY Oxycodone OD (high-alert), OTHER_A / OTHER_B
(testorder on CIEL 5622 for Mark done); for C: OXYC Oxycodone OD (child high-alert).
Label photos: harness/evals/med-label/gen.py renders synthetic labels (no patient fields) in memory; posted as JSON
base64 to the ai-gateway /v1/med-label with the persona's session cookie (curl config on stdin, never printed).
Cleanup (always): every dose voided (admin), Visit Note / admission / order encounters voided, visits voided, allergy
voided, fulfiller state null (by the module undo; SQL fallback on this run's orders only). Nonce rows (24 h) and the
append-only completion events stay (they name only this run's voided orders). Exit 0 only if every row passed.
"""
import base64, datetime, io, json, os, random, subprocess, sys, uuid

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.normpath(os.path.join(HERE, '..', '..', '..'))
sys.path.insert(0, os.path.join(ROOT, 'harness', 'evals', 'med-label'))
import gen  # noqa: E402  (synthetic label renderer, Pillow)

GW, DB = 'agenticmrs-gateway-1', 'agenticmrs-db-1'
BASE = 'http://localhost/openmrs/'
REST = BASE + 'ws/rest/v1/'
# SEC[P2|SECRETS|SEC-0007]: dev-default admin credentials used for the local dev stack only (same as Makefile); read from a secret store before any shared use
ADMIN = 'admin:Admin123'
pw = json.load(open(sys.argv[1]))['password']
out = open(sys.argv[2], 'a')
RUN = datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ')
TAG = 'TASK-0074 smoke_v12 (synthetic)'
P = '3a7d0174-0000-4000-8000-000000000'
ET_MAR, ET_ORDER, ET_NOTE, ET_ADMIT = '5c0a1f57-0074-4a10-9a01-000000000001', '39da3525-afe4-45ff-8977-c53b7b359158', \
    'd7151f82-c1f3-4152-a605-2f9ea7414a79', 'e22e39fd-7db2-45e7-80f1-60fa0d5a4378'
ROLE_CLINICIAN = '240b26f9-dd88-4172-823d-4a8bfeb7841f'
CARE_OUT, CARE_IN = '6f0c9a92-6f24-11e3-af88-005056821db0', 'c365e560-c3ec-11e3-9c1a-0800200c9a66'
C_OTHER = '5622AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
TABLET, ORAL, IV = '1513AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', '160240AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', '160242AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
DAYS = '1072AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
OD, BD, Q4H = '136ebdb7-e989-47cf-8ec2-4e8b2ffe0ab3', '08c71152-c552-42e7-b094-f510ff44e9cb', '136ebdb1-e984-47cf-8ec2-4e6b2ffe0ab8'
# 'Due now' rows use every hour (q1h: slots at :30Z with a +-30 min window, so one slot is always open; the kb's OD slot
# 08:00 IST = 02:30Z +-120 min is open only 00:30-04:30Z; setup 2026-12-20, the 1.7.4 r1 run at 15:04Z failed on that)
Q1H = '636ebdb4-e988-37cf-8ec2-4e9b2ffe8ab3'
DRUGS = {'acet': 'dfd36a48-1946-454c-bc04-8dc7cada7120', 'met': '405bf055-32ff-405c-b041-4e4543f66e99',
         'para': 'fbf74fd6-b37c-4325-86cb-dcaf4aabed81', 'ond': '9762b8c0-bdba-49ed-ae32-0290a04e8ab9',
         'amox': 'a8355c83-31db-4089-a962-512e35097ef0', 'oxy': '5668deaf-9459-42df-bea8-db378f0d38f6',
         # core allows one active order per drug: the label replay / other-user / tamper / mismatch rows use other drugs
         'acet2': '88ebec22-c9c9-4e5a-8111-f44a70c7f2a0', 'acet3': '4607589d-1293-45c9-98db-283da2bef419',
         'acet4': 'f05dd6ca-43d0-45ea-93ef-8d82483bbdc9', 'acet5': '721497f0-dcf4-4f05-8fe7-e2e487b0d774',
         # 1.7.4 token-context rows (SEC-1563): replay (Amlodipine 5mg = the gen.py amlodipine label), other order, other
         # patient, v1 token
         'aml': '00a789ff-da44-42b9-b929-3a069d98d3e1', 'lis': 'e6bd712f-5fb7-4704-8cc3-f26b7f710d20',
         'mtz': '24de32d2-6d1f-4e53-b047-93e6729228c4', 'pred': '78e814ac-0974-41cc-8283-4487ccf32370'}
AMOX_CONCEPT = '71160AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
SEVERE, REACTION = '1500AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', '143264AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
TEXT_CONCEPT = '162169AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'  # "Text of encounter note" (free text), for the SEC-1551 obs.order probe
now = lambda: datetime.datetime.now(datetime.timezone.utc)
ts = lambda d: d.strftime('%Y-%m-%dT%H:%M:%S.000+0000')
iso = lambda s: datetime.datetime.strptime(s.replace('Z', '+0000')[:19] + s.replace('Z', '+0000')[-5:], '%Y-%m-%dT%H:%M:%S%z')


def _curl(args, config, stdin_extra=''):
    cmd = ['docker', 'exec', '-i', GW, 'curl', '-s', '-K', '-'] + args
    return subprocess.run(cmd, input=(config + stdin_extra).encode(), capture_output=True, check=True).stdout.decode()


def call(method, url, body=None, auth=ADMIN, base=REST, cookie=None, raw_json=None):
    args = ['-X', method, '-w', '\n%{http_code}', '-H', 'Accept: application/json']
    cfg = f'user = "{auth}"\n' if cookie is None else f'header = "Cookie: {cookie}"\n'
    data = raw_json if raw_json is not None else (json.dumps(body) if body is not None else None)
    if data is not None:  # synthetic data only; body in the curl config (stdin), never in argv
        args += ['-H', 'Content-Type: application/json']
        cfg += 'data-binary = "' + data.replace('\\', '\\\\').replace('"', '\\"') + '"\n'
    r = _curl(args + [base + url], cfg)
    text, _, code = r.rpartition('\n')
    try:
        d = json.loads(text) if text.strip() else None
    except ValueError:
        d = text[:300]
    return int(code), d


def sql(q):
    r = subprocess.run(['docker', 'exec', '-i', DB, 'sh', '-c', 'mysql -uroot -p"${MYSQL_ROOT_PASSWORD:-openmrs}" openmrs -N -B'],
                       input=q.encode(), capture_output=True)
    return [line.split('\t') for line in r.stdout.decode().splitlines() if line.strip()]


def code_of(d):
    if isinstance(d, dict) and isinstance(d.get('error'), dict):
        g = d['error'].get('globalErrors') or []
        return (g[0].get('code') if g else None) or d['error'].get('code')
    return None


def short(d):
    if isinstance(d, dict) and 'error' in d:
        e = d['error']
        if isinstance(e, dict):
            g = e.get('globalErrors') or []
            if g:
                return f"{g[0].get('code')}: {(g[0].get('message') or '')[:170]}"
            return (e.get('message') or '')[:200]
        return str(e)[:200]
    if isinstance(d, dict) and 'fulfillerStatus' in d:
        ev = d.get('event') or {}
        return f"fulfillerStatus={d.get('fulfillerStatus')!r} done={d.get('done')} canUndo={d.get('canUndo')} event={ev.get('action')}"
    if isinstance(d, dict) and 'uuid' in d:
        return 'uuid=' + d['uuid']
    return str(d)[:200]


results, ok = [], True


def rec(who, area, step, code, expect, data=None, check=None, want_code=None):
    """expect 'ok' (2xx) or an int / tuple; want_code = the 400 error code; check = (bool, why)."""
    global ok
    exp = expect if isinstance(expect, tuple) else ((expect,) if isinstance(expect, int) else None)
    passed = (200 <= code < 300) if exp is None else code in exp
    if passed and want_code and code_of(data) != want_code:
        passed, data = False, {'error': {'message': f'error code {code_of(data)!r}, want {want_code!r}: {short(data)}'}}
    if passed and check is not None and not check[0]:
        data, passed = {'error': {'message': 'content check failed: ' + check[1]}}, False
    row = {'ts': now().isoformat(timespec='seconds'), 'run': RUN, 'persona': who, 'area': area, 'step': step,
           'status': code, 'expect': '2xx' if exp is None else list(exp), 'pass': passed, 'body': short(data)}
    ok &= passed
    out.write(json.dumps(row) + '\n'); out.flush(); results.append(row)
    print(('PASS ' if passed else 'FAIL ') + f"{who:10} {area:13} {step:86} {code} {row['body'][:140]}")
    return passed


def known(who, area, step, fixed, defect, detail, what):
    """A documented open defect (SEC tag): FIXED when the safe behaviour shows, KNOWN when exactly the defect shows,
    FAIL for anything else. Both FIXED and KNOWN pass, so the regression rows stay usable; the report names KNOWN."""
    global ok
    state = 'FIXED' if fixed else ('KNOWN' if defect else 'FAIL')
    row = {'ts': now().isoformat(timespec='seconds'), 'run': RUN, 'persona': who, 'area': area, 'step': step,
           'pass': state != 'FAIL', 'state': state, 'body': detail}
    if state == 'KNOWN':
        row['known'] = f'{area}: {what}'
    ok &= row['pass']
    out.write(json.dumps(row) + '\n'); out.flush(); results.append(row)
    print(f"{state:5} {who:10} {area:13} {step:86} {detail[:140]}")


def A(login):
    return ADMIN if login == 'admin' else f'{login}:{pw}'


created = {'visit': [], 'encounter': [], 'dose': [], 'order': [], 'allergy': []}


def provider_of(login):
    _, s = call('GET', 'session?v=custom:(currentProvider:(uuid,display),user:(uuid,display))', auth=A(login))
    return ((s or {}).get('currentProvider') or {}).get('uuid'), ((s or {}).get('user') or {}).get('uuid')


def cookie_of(login):
    """A real session (the ai-gateway checks the cookie with /session). Credentials on curl's stdin config."""
    r = _curl(['-D', '-', '-o', '/dev/null', REST + 'session?v=custom:(authenticated)'], f'user = "{A(login)}"\n')
    for line in r.splitlines():
        if line.lower().startswith('set-cookie:') and 'JSESSIONID=' in line:
            return line.split(':', 1)[1].strip().split(';')[0]
    raise SystemExit(f'no session cookie for {login}')


# ---------- synthetic label photos (gen.py) ----------
gen.DRUGS['acetaminophen'] = ('Acetaminophen', ['Acetaminophen'], (325, 'mg'), 'Tablet', 'Oral')


def label_jpeg(drug, seed):
    rng = random.Random(seed)
    rows = gen.build_rows(rng, drug, gen.DRUGS[drug][2], None, ('Exp: 2028-06-30', '2028-06-30'), 'manufacturer')
    lab, _ = gen.draw_label(rows, rng)
    canvas, _, _ = gen.on_table(lab, rng)
    buf = io.BytesIO()
    canvas.save(buf, 'JPEG', quality=90)
    return buf.getvalue()


def med_label(cookie, img, order=None, patient=None, query=None):
    """v2 gateway (SEC-1563): the dose context goes as ?order=<uuid>&patient=<uuid>; query overrides (bad-context rows)."""
    q = query if query is not None else f'order={order}&patient={patient}'
    return call('POST', 'agenticmrs-ai/v1/med-label' + (('?' + q) if q else ''), base=BASE, cookie=cookie,
                raw_json=json.dumps({'image': base64.b64encode(img).decode()}))


def payload_of(tok):
    body = tok.partition('.')[0]
    try:
        return json.loads(base64.urlsafe_b64decode(body + '=' * (-len(body) % 4)))
    except ValueError:
        return {}


def as_v1(tok):
    """A correctly signed v1 token from a v2 one: drop order / patient, v = 1, re-sign with the dev key K (read from
    docker/data/secrets, never printed). Canonical JSON + base64url as docker/ai-gateway/app/medlabel.py."""
    import hashlib, hmac
    p = payload_of(tok)
    p.pop('order', None); p.pop('patient', None); p['v'] = 1
    key = open(os.path.join(ROOT, 'docker', 'data', 'secrets', 'med-label-hmac.key'), 'rb').read()
    body = json.dumps(p, sort_keys=True, separators=(',', ':'), ensure_ascii=False, allow_nan=False).encode('utf-8')
    b64 = lambda b: base64.urlsafe_b64encode(b).decode().rstrip('=')
    return b64(body) + '.' + b64(hmac.new(key, body, hashlib.sha256).digest())


def tamper(tok):
    body, _, mac = tok.partition('.')
    raw = base64.urlsafe_b64decode(body + '=' * (-len(body) % 4))
    raw = raw[:-1] + b' }'  # still valid JSON, one byte more: the MAC no longer verifies
    return base64.urlsafe_b64encode(raw).decode().rstrip('=') + '.' + mac


# ---------- data ----------
def pick_patients():
    rows = sql("select pe.uuid, timestampdiff(YEAR, pe.birthdate, now()) from patient p join person pe on pe.person_id = p.patient_id "
               "where p.voided = 0 and pe.voided = 0 and pe.dead = 0 and pe.birthdate is not null "
               "and not exists (select 1 from visit v where v.patient_id = p.patient_id and v.voided = 0 and v.date_stopped is null) "
               "and not exists (select 1 from orders o where o.patient_id = p.patient_id and o.voided = 0 and o.date_stopped is null "
               "and (o.auto_expire_date is null or o.auto_expire_date > now())) "
               "and not exists (select 1 from allergy a where a.patient_id = p.patient_id and a.voided = 0) "
               "order by p.patient_id")
    adult = next(u for u, age in rows if int(age) >= 30)
    wt = "(select concept_id from concept where uuid = '5089AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')"
    kids = sql("select pe.uuid from patient p join person pe on pe.person_id = p.patient_id where p.voided = 0 and pe.dead = 0 "
               "and pe.birthdate between date_sub(now(), interval 16 year) and date_sub(now(), interval 2 year) "
               "and not exists (select 1 from visit v where v.patient_id = p.patient_id and v.voided = 0 and v.date_stopped is null) "
               f"and not exists (select 1 from obs o where o.person_id = p.patient_id and o.voided = 0 and o.concept_id = {wt} "
               "and o.obs_datetime > date_sub(now(), interval 30 day)) order by p.patient_id limit 1")
    return adult, kids[0][0]


def visit_for(patient, start):
    c, v = call('POST', 'visit', {'patient': patient, 'visitType': VISIT_TYPE, 'location': LOCATION, 'startDatetime': ts(start)})
    if c != 201:
        raise SystemExit(f'admin visit failed {c} {short(v)}')
    created['visit'].append(v['uuid'])
    return v['uuid']


def drug_order(key, patient, freq, dose=1, prn=False, urgency='ROUTINE', words=''):
    u = str(uuid.uuid4())
    created['order'].append(u)
    o = {'uuid': u, 'type': 'drugorder', 'action': 'NEW', 'patient': patient, 'careSetting': CARE_IN, 'orderer': PROV['doctor'],
         'drug': DRUGS[key], 'dosingType': 'org.openmrs.SimpleDosingInstructions', 'dose': dose, 'doseUnits': TABLET, 'route': ORAL,
         'frequency': freq, 'asNeeded': prn, 'duration': 5, 'durationUnits': DAYS, 'quantity': 10, 'quantityUnits': TABLET,
         'numRefills': 0, 'urgency': urgency, 'dateActivated': ts(T_ORDER), 'instructions': f'{words} ({TAG})'}
    if prn:
        o['asNeededCondition'] = 'pain'
    return u, o


def other_order(patient, words):
    u = str(uuid.uuid4())
    created['order'].append(u)
    return u, {'uuid': u, 'type': 'testorder', 'action': 'NEW', 'patient': patient, 'careSetting': CARE_OUT, 'orderer': PROV['doctor'],
               'concept': C_OTHER, 'urgency': 'ROUTINE', 'dateActivated': ts(T_ORDER), 'instructions': f'{words} ({TAG})'}


def encounter(patient, visit, etype, when, orders=(), obs=(), providers=None, auth=ADMIN):
    body = {'patient': patient, 'encounterType': etype, 'visit': visit, 'location': LOCATION, 'encounterDatetime': ts(when),
            'obs': list(obs), 'orders': list(orders)}
    body['encounterProviders'] = providers if providers is not None else [{'provider': PROV['doctor'], 'encounterRole': ROLE_CLINICIAN}]
    c, e = call('POST', 'encounter', body, auth=auth)
    if c == 201:
        created['encounter'].append(e['uuid'])
    return c, e


# ---------- doses ----------
def m(n, value):
    return {'concept': P + n, 'value': value}


def dose(login, patient, visit, order, when, members, euid=None):
    """POST /encounter (Medication administration); members = list of m(...). Returns (code, body, encounter uuid)."""
    euid = euid or str(uuid.uuid4())
    body = {'uuid': euid, 'patient': patient, 'visit': visit, 'location': LOCATION, 'encounterType': ET_MAR,
            'encounterDatetime': ts(when), 'obs': [{'concept': P + '100', 'order': order, 'groupMembers': members}]}
    c, d = call('POST', 'encounter', body, auth=A(login))
    if c == 201:
        created['dose'].append(euid)
    return c, d, euid


def given(sched=None, amount=1, extra=()):
    ms = [m('101', P + '011'), m('103', amount)]
    if sched:
        ms.append(m('106', sched))
    return ms + list(extra)


def stored(euid):
    """concept suffix -> value (coded uuid suffix / text / number) of the dose's group members (DB read)."""
    rows = sql("select c.uuid, coalesce((select uuid from concept where concept_id = o.value_coded), o.value_text, o.value_numeric, "
               "o.value_datetime) from obs o join concept c on c.concept_id = o.concept_id join encounter e on e.encounter_id = o.encounter_id "
               f"where e.uuid = '{euid}' and o.voided = 0 and o.obs_group_id is not null")
    return {cu[-3:]: (v[-3:] if v and v.startswith(P) else v) for cu, v in rows if cu.startswith(P)}


def due(login, patient, frm, to):
    q = f'agenticmrs/mar?patient={patient}&from={ts(frm).replace("+", "%2B")}&to={ts(to).replace("+", "%2B")}'
    return call('GET', q, auth=A(login))


def slot(due_body, order, mode, t=None):
    """mode 'now' = the slot whose window holds t (default now); 'late' = an unrecorded slot that ended more than 2 h ago.
    t is only passed by the offline check of the slot choice (tests/e2e/artifacts/setup-smoke-v12-fix/check_slot_choice.py)."""
    r = next((x for x in (due_body or {}).get('results') or [] if x.get('order') == order), None)
    if not r:
        return None
    t = t or now()
    for s in r.get('slots') or []:
        if s.get('record'):
            continue
        if mode == 'now' and iso(s['windowStart']) <= t <= iso(s['windowEnd']):
            return s['scheduled']
        if mode == 'late' and iso(s['scheduled']) + datetime.timedelta(hours=2) < t - datetime.timedelta(minutes=5):
            return s['scheduled']
    return None


def cleanup():
    print('--- cleanup (admin)')
    ids = lambda xs: ','.join("'%s'" % x for x in xs if all(ch in '0123456789abcdef-' for ch in x)) or 'null'
    for e in created['dose']:
        c, _ = call('DELETE', f'encounter/{e}?reason=TASK-0074%20smoke_v12%20cleanup')
        print('  dose', e, c)
    for a in created['allergy']:
        print('  allergy', a[1], call('DELETE', f'patient/{a[0]}/allergy/{a[1]}')[0])
    for o in created.get('complete', []):  # fulfiller state: module undo first (admin may undo any)
        call('POST', f'agenticmrs/order/{o}/undo-complete', {})
    if created['order']:
        sql(f"update orders set fulfiller_status = null, fulfiller_comment = null where uuid in ({ids(created['order'])});")
    for e in created['encounter']:
        print('  encounter', e, call('DELETE', f'encounter/{e}?reason=TASK-0074%20smoke_v12%20cleanup')[0])
    for v in created['visit']:
        print('  visit', v, call('DELETE', f'visit/{v}?reason=TASK-0074%20smoke_v12%20cleanup')[0])
    left = sql(f"select (select count(*) from orders where (voided = 0 or fulfiller_status is not null) and uuid in ({ids(created['order'])})),"
               f"(select count(*) from encounter where voided = 0 and uuid in ({ids(created['encounter'] + created['dose'])})),"
               f"(select count(*) from visit where voided = 0 and uuid in ({ids(created['visit'])})),"
               f"(select count(*) from allergy where voided = 0 and uuid in ({ids([a[1] for a in created['allergy']])}));")
    left = left[0] if left else ['?']
    print('  left after cleanup (orders open or fulfiller set, encounters, visits, allergies):', left)
    return left


_, vt = call('GET', 'visittype?v=custom:(uuid,display)')
VISIT_TYPE = next((x['uuid'] for x in vt['results'] if x['display'] == 'Facility Visit'), vt['results'][0]['uuid'])
_, locs = call('GET', 'location?tag=Visit%20Location&v=custom:(uuid)&limit=1')
LOCATION = locs['results'][0]['uuid']
PROV, USER = {}, {}
for login in ('doctor', 'nurse', 'midlevel', 'pharmacist', 'lab_tech', 'clerk', 'admin'):
    PROV[login], USER[login] = provider_of(login)
_t = now()
if _t.minute >= 48:  # q1h windows end at :00Z; the 'now' slots must stay open for the whole run (about 4 min)
    _w = (60 - _t.minute) * 60 - _t.second + 20
    print(f'waiting {_w} s for the next q1h window'); import time; time.sleep(_w)
T0 = now()
T_VISIT, T_ORDER = T0 - datetime.timedelta(hours=15), T0 - datetime.timedelta(hours=14)
PAT, KID = pick_patients()
print('setup', json.dumps({'run': RUN, 'location': LOCATION, 'patient': PAT, 'child': KID, 'orderer': PROV['doctor']}))

try:
    # ================= setup =================
    VIS = visit_for(PAT, T_VISIT)
    VISK = visit_for(KID, T_VISIT)
    c, e = encounter(PAT, VIS, ET_ADMIT, T_VISIT + datetime.timedelta(minutes=5))
    rec('admin', 'setup', 'Admission encounter for P at the visit location (ward list)', c, 201, e)
    c, a = call('POST', f'patient/{PAT}/allergy', {'allergen': {'allergenType': 'DRUG', 'codedAllergen': {'uuid': AMOX_CONCEPT}},
                                                   'severity': {'uuid': SEVERE}, 'reactions': [{'reaction': {'uuid': REACTION}}],
                                                   'comment': TAG})
    rec('admin', 'setup', 'Drug allergy Amoxicillin for P', c, (200, 201), a)
    if c in (200, 201):
        created['allergy'].append((PAT, a['uuid']))
    O = {}
    orders = []
    for i in range(1, 6):
        O[f'acet{i}'], o = drug_order('acet' if i == 1 else f'acet{i}', PAT, Q1H, words=f'every hour, label row #{i}'); orders.append(o)
    O['met'], o = drug_order('met', PAT, BD, words='Metformin 1000 mg twice daily'); orders.append(o)
    O['prn'], o = drug_order('para', PAT, Q4H, prn=True, words='Paracetamol 500 mg every 4 h as needed for pain'); orders.append(o)
    O['stat'], o = drug_order('ond', PAT, OD, urgency='STAT', words='Ondansetron STAT'); orders.append(o)
    O['amox'], o = drug_order('amox', PAT, Q1H, words='Amoxicillin 500 mg every hour'); orders.append(o)
    O['oxy'], o = drug_order('oxy', PAT, Q1H, words='Oxycodone every hour'); orders.append(o)
    for k in ('aml', 'lis', 'mtz', 'pred'):  # SEC-1563 token-context rows
        O[k], o = drug_order(k, PAT, Q1H, words=f'every hour, token context row {k}'); orders.append(o)
    O['otherA'], o = other_order(PAT, 'Dressing change left forearm'); orders.append(o)
    O['otherB'], o = other_order(PAT, 'Elevate the left arm'); orders.append(o)
    c, e = encounter(PAT, VIS, ET_ORDER, T_ORDER, orders=orders)
    if c != 201:
        raise SystemExit(f'order encounter failed {c} {short(e)}')
    O['oxyc'], o = drug_order('oxy', KID, Q1H, words='Oxycodone every hour (child)')
    c, e = encounter(KID, VISK, ET_ORDER, T_ORDER, orders=[o])
    if c != 201:
        raise SystemExit(f'child order encounter failed {c} {short(e)}')
    act = sql(f"select uuid, date_activated from orders where uuid = '{O['met']}'")
    print('setup orders', json.dumps(O), 'met dateActivated', act)

    # ================= MAR: due list =================
    FROM, TO = T0 - datetime.timedelta(hours=14), T0 + datetime.timedelta(hours=6)
    c, D = due('nurse', PAT, FROM, TO)
    kinds = {x['order']: (x.get('kind'), x.get('highAlert'), len(x.get('slots') or [])) for x in (D or {}).get('results') or []}
    want = {O['acet1']: 'SCHEDULED', O['met']: 'SCHEDULED', O['prn']: 'PRN', O['stat']: 'ONE_TIME', O['oxy']: 'SCHEDULED'}
    rec('nurse', 'MAR due', 'GET /agenticmrs/mar?patient = 200, configured, OD/BD SCHEDULED, PRN, STAT ONE_TIME, oxycodone highAlert', c, 200, D,
        (bool(D) and D.get('configured') is True and all(kinds.get(k, (None,))[0] == v for k, v in want.items())
         and kinds.get(O['oxy'], (0, False))[1] is True and O['otherA'] not in kinds,
         f"configured={(D or {}).get('configured')} kinds={ {k[:8]: v for k, v in kinds.items()} }"))
    c, W = call('GET', f'agenticmrs/mar?location={LOCATION}', auth=A('nurse'))
    rec('nurse', 'MAR ward', 'GET /agenticmrs/mar?location = 200 and lists P (Admission at the location)', c, 200, W,
        (any(((r.get('patient') or {}).get('uuid')) == PAT for r in (W or {}).get('results') or []), 'P not on the ward list'))
    s_acet = slot(D, O['acet1'], 'now')
    s_met_now, s_met_late = slot(D, O['met'], 'now'), slot(D, O['met'], 'late')
    s_amox, s_oxy = slot(D, O['amox'], 'now'), slot(D, O['oxy'], 'now')
    print('slots', json.dumps({'acet': s_acet, 'met_now': s_met_now, 'met_late': s_met_late, 'amox': s_amox, 'oxy': s_oxy}))

    # ================= label flow: tokens =================
    ck = {x: cookie_of(x) for x in ('nurse', 'doctor')}
    img_ok, img_bad = label_jpeg('acetaminophen', 7401), label_jpeg('hydroxyzine', 7402)
    c, d = med_label(ck['nurse'], img_ok, query='')
    rec('nurse', 'label', 'POST med-label without ?order=&patient= = 400 invalid_context (v2 gateway)', c, 400, d,
        ((d or {}).get('error') == 'invalid_context', f'{d}'))
    c, d = med_label(ck['nurse'], img_ok, query=f'order=not-a-uuid&patient={PAT}')
    rec('nurse', 'label', 'POST med-label with a non-uuid order = 400 invalid_context', c, 400, d,
        ((d or {}).get('error') == 'invalid_context', f'{d}'))
    c, L1 = med_label(ck['nurse'], img_ok, O['acet1'], PAT)
    rec('nurse', 'label', 'POST ai-gateway /v1/med-label (synthetic Acetaminophen 325 mg label, ACET1 context) = 200 + token', c, 200, L1,
        (isinstance(L1, dict) and bool(L1.get('token')) and L1.get('legible') is True, f"legible={(L1 or {}).get('legible')} reason={(L1 or {}).get('reason')}"))
    tok1 = (L1 or {}).get('token') or 'missing.token'
    p1 = payload_of(tok1)
    rec('nurse', 'label', 'token payload v = 2, order = ACET1, patient = P, user = the nurse', 200, 200, None,
        (p1.get('v') == 2 and p1.get('order') == O['acet1'] and p1.get('patient') == PAT and p1.get('user') == USER['nurse'],
         f"v={p1.get('v')} order={p1.get('order') == O['acet1']} patient={p1.get('patient') == PAT}"))
    print('label read', json.dumps({k: (L1 or {}).get(k) for k in ('engine', 'model', 'legible', 'label')}, ensure_ascii=False))
    c, L2 = med_label(ck['doctor'], img_ok, O['acet3'], PAT)
    rec('doctor', 'label', 'doctor POST med-label (ACET3 context) = 200 + token (signed for the doctor)', c, 200, L2, (bool((L2 or {}).get('token')), 'no token'))
    tok_doc = (L2 or {}).get('token') or 'missing.token'
    c, L3 = med_label(ck['nurse'], img_bad, O['acet5'], PAT)
    rec('nurse', 'label', 'nurse POST med-label (synthetic hydrOXYzine 25 mg label, ACET5 context) = 200 + token', c, 200, L3, (bool((L3 or {}).get('token')), 'no token'))
    tok_bad = (L3 or {}).get('token') or 'missing.token'
    c, L4 = med_label(ck['nurse'], label_jpeg('acetaminophen', 7403), O['acet4'], PAT)
    tok_t = (L4 or {}).get('token') or 'missing.token'
    img_aml, img_lis = label_jpeg('amlodipine', 7404), label_jpeg('lisinopril', 7405)
    c, LR = med_label(ck['nurse'], img_aml, O['aml'], PAT)
    rec('nurse', 'label', 'nurse POST med-label (synthetic amLODIPine 5 mg label, AML context) = 200 + token', c, 200, LR,
        (bool((LR or {}).get('token')) and (LR or {}).get('legible') is True, f"legible={(LR or {}).get('legible')}"))
    tok_r = (LR or {}).get('token') or 'missing.token'
    c, LO = med_label(ck['nurse'], img_lis, O['acet1'], PAT)  # signed for ACET1, used on LIS
    tok_o = (LO or {}).get('token') or 'missing.token'
    rec('nurse', 'label', 'nurse POST med-label (Lisinopril label, signed for ACET1) = 200 + token', c, 200, LO, (bool((LO or {}).get('token')), 'no token'))
    c, LP = med_label(ck['nurse'], label_jpeg('metronidazole', 7406), O['mtz'], KID)  # right order, other patient
    tok_p = (LP or {}).get('token') or 'missing.token'
    rec('nurse', 'label', 'nurse POST med-label (MTZ order, signed for the child C) = 200 + token', c, 200, LP, (bool((LP or {}).get('token')), 'no token'))
    c, LV = med_label(ck['nurse'], label_jpeg('prednisone', 7407), O['pred'], PAT)
    tok_v1 = as_v1((LV or {}).get('token') or 'missing.token')
    rec('nurse', 'label', 'nurse POST med-label (PRED context) = 200; re-signed as a v1 token', c, 200, LV,
        (payload_of(tok_v1).get('v') == 1 and 'order' not in payload_of(tok_v1), 'v1 re-sign failed'))
    lbl = lambda t: m('118', json.dumps({'token': t}))
    for x in ('pharmacist',):
        c, d = med_label(cookie_of(x), img_ok, O['acet1'], PAT)
        rec(x, 'label', 'pharmacist POST med-label = 403 (no Administer Medications)', c, 403, d)
    nonce_used = lambda tok: sql(f"select count(*) from agenticmrs_label_token_nonce where nonce = '{payload_of(tok).get('nonce') or 'x'}'")[0][0]

    # 1. match (right context)
    c, d, E1 = dose('nurse', PAT, VIS, O['acet1'], now(), given(s_acet, extra=[lbl(tok1)]))
    st = stored(E1) if c == 201 else {}
    rec('nurse', 'label', 'Given ACET1 on time with the nurse token (ACET1 + P context) = 201, stored label result = match', c, 201, d,
        (st.get('116') == '061' and 'LABEL_MATCH' in (st.get('111') or ''), f"116={st.get('116')} 111={st.get('111')} 117={st.get('117')}"))
    # 2. token for another order (SEC-1563)
    c, d, E2 = dose('nurse', PAT, VIS, O['lis'], now(), given(slot(D, O['lis'], 'now'), extra=[lbl(tok_o)]))
    st = stored(E2) if c == 201 else {}
    rec('nurse', 'label', 'token signed for ACET1 used on LIS = 201, stored not_done + LABEL_TOKEN_CONTEXT', c, 201, d,
        (st.get('116') == '064' and 'LABEL_TOKEN_CONTEXT' in (st.get('111') or '') and 'LABEL_TOKEN_INVALID' not in (st.get('111') or ''),
         f"116={st.get('116')} 111={st.get('111')}"))
    rec('admin', 'label', "the other-order token's nonce was not consumed", 200, 200, None, (nonce_used(tok_o) == '0', f'rows {nonce_used(tok_o)}'))
    # 3. token for another patient (SEC-1563)
    c, d, E2b = dose('nurse', PAT, VIS, O['mtz'], now(), given(slot(D, O['mtz'], 'now'), extra=[lbl(tok_p)]))
    st = stored(E2b) if c == 201 else {}
    rec('nurse', 'label', 'token for MTZ but signed for patient C, used on P = 201, stored not_done + LABEL_TOKEN_CONTEXT', c, 201, d,
        (st.get('116') == '064' and 'LABEL_TOKEN_CONTEXT' in (st.get('111') or ''), f"116={st.get('116')} 111={st.get('111')}"))
    # 4. correctly signed v1 token
    c, d, E2c = dose('nurse', PAT, VIS, O['pred'], now(), given(slot(D, O['pred'], 'now'), extra=[lbl(tok_v1)]))
    st = stored(E2c) if c == 201 else {}
    rec('nurse', 'label', 'correctly signed v1 token on PRED = 201, stored not_done + LABEL_TOKEN_INVALID', c, 201, d,
        (st.get('116') == '064' and 'LABEL_TOKEN_INVALID' in (st.get('111') or '') and 'LABEL_TOKEN_CONTEXT' not in (st.get('111') or ''),
         f"116={st.get('116')} 111={st.get('111')}"))
    # 5. replay: same token, same context, after the first dose was voided
    s_aml = slot(D, O['aml'], 'now')
    c, d, ER1 = dose('nurse', PAT, VIS, O['aml'], now(), given(s_aml, extra=[lbl(tok_r)]))
    st = stored(ER1) if c == 201 else {}
    rec('nurse', 'label', 'Given AML with its own token (right context) = 201, stored match', c, 201, d,
        (st.get('116') == '061', f"116={st.get('116')} 111={st.get('111')} 117={st.get('117')}"))
    c, d = call('DELETE', f'encounter/{ER1}?reason=Entered%20in%20error%20(smoke%20replay)', auth=A('nurse'))
    rec('nurse', 'label', 'nurse voids that AML dose (setup for the replay) = 204', c, (200, 204), d)
    c, d, E2d = dose('nurse', PAT, VIS, O['aml'], now(), given(s_aml, extra=[lbl(tok_r)]))
    st = stored(E2d) if c == 201 else {}
    rec('nurse', 'label', 'replayed AML token on AML again = 201, stored not_done (LABEL_TOKEN_INVALID)', c, 201, d,
        (st.get('116') == '064' and 'LABEL_TOKEN_INVALID' in (st.get('111') or ''), f"116={st.get('116')} 111={st.get('111')}"))
    # 6. another user's token
    c, d, E3 = dose('nurse', PAT, VIS, O['acet3'], now(), given(slot(D, O['acet3'], 'now'), extra=[lbl(tok_doc)]))
    st = stored(E3) if c == 201 else {}
    rec('nurse', 'label', "the doctor's token (ACET3 context) used by the nurse on ACET3 = 201, stored not_done", c, 201, d,
        (st.get('116') == '064', f"116={st.get('116')} 111={st.get('111')} 117={st.get('117')}"))
    # 7. tampered
    c, d, E4 = dose('nurse', PAT, VIS, O['acet4'], now(), given(slot(D, O['acet4'], 'now'), extra=[lbl(tamper(tok_t))]))
    st = stored(E4) if c == 201 else {}
    rec('nurse', 'label', 'tampered token on ACET4 = 201, stored not_done', c, 201, d,
        (st.get('116') == '064', f"116={st.get('116')} 117={st.get('117')}"))
    # 5. mismatch label
    s5 = slot(D, O['acet5'], 'now')
    c, d, _ = dose('nurse', PAT, VIS, O['acet5'], now(), given(s5, extra=[lbl(tok_bad)]))
    rec('nurse', 'label', 'hydrOXYzine label on the Acetaminophen order ACET5 = 400 labelMismatch', c, 400, d, want_code='agenticmrs.mar.labelMismatch')
    c, d, E5 = dose('nurse', PAT, VIS, O['acet5'], now(), given(s5, extra=[lbl(tok_bad), m('120', P + '071'),
                                                                            m('121', 'Checked the box by hand: smoke test')]))
    st = stored(E5) if c == 201 else {}
    rec('nurse', 'label', 'same token + "I checked, it\'s correct" + note = 201, stored mismatch', c, 201, d,
        (st.get('116') == '062', f"116={st.get('116')} 117={st.get('117')}"))
    # 6. high-alert, AI down / no label
    c, d, _ = dose('nurse', PAT, VIS, O['oxy'], now(), given(s_oxy))
    rec('nurse', 'label', 'high-alert Oxycodone Given without a label check = 400 labelCheckRequired', c, 400, d, want_code='agenticmrs.mar.labelCheckRequired')
    c, d, E6 = dose('nurse', PAT, VIS, O['oxy'], now(), given(s_oxy, extra=[m('121', 'Label check unavailable')]))
    st = stored(E6) if c == 201 else {}
    rec('nurse', 'label', 'high-alert Given with not_done + reason (obs 121) = 201, stored not_done + HIGH_ALERT', c, 201, d,
        (st.get('116') == '064' and 'HIGH_ALERT' in (st.get('111') or ''), f"116={st.get('116')} 111={st.get('111')}"))

    # ================= MAR rules =================
    c, d, _ = dose('nurse', PAT, VIS, O['acet1'], now(), given(s_acet))
    rec('nurse', 'MAR', 'Given ACET1 again for the same slot = 400 duplicate', c, 400, d, want_code='agenticmrs.mar.duplicate')
    c, d, _ = dose('nurse', PAT, VIS, O['met'], iso(s_met_late) + datetime.timedelta(hours=2), given(s_met_late))
    rec('nurse', 'MAR', 'late BD dose (2 h after the slot) without a reason = 400 timingReasonRequired', c, 400, d, want_code='agenticmrs.mar.timingReasonRequired')
    c, d, E7 = dose('nurse', PAT, VIS, O['met'], iso(s_met_late) + datetime.timedelta(hours=2), given(s_met_late, extra=[m('108', 'Patient off the ward for imaging')]))
    st = stored(E7) if c == 201 else {}
    rec('nurse', 'MAR', 'late BD dose with a timing reason = 201, stored Late (107 = 043)', c, 201, d, (st.get('107') == '043', f"107={st.get('107')} 111={st.get('111')}"))
    c, d, E8 = dose('nurse', PAT, VIS, O['prn'], now(), [m('101', P + '011'), m('103', 1), m('109', 'Pain 5/10')])
    rec('nurse', 'MAR', 'PRN Paracetamol Given (for pain) = 201', c, 201, d)
    c, d, _ = dose('nurse', PAT, VIS, O['prn'], now(), [m('101', P + '011'), m('103', 1), m('109', 'Pain 6/10')])
    rec('nurse', 'MAR', 'PRN again within 4 h = 400 tooSoon', c, 400, d, want_code='agenticmrs.mar.tooSoon')
    c, d, E9 = dose('nurse', PAT, VIS, O['stat'], now(), [m('101', P + '011'), m('103', 1)])
    rec('nurse', 'MAR', 'STAT Ondansetron Given = 201', c, 201, d)
    c, d, _ = dose('nurse', PAT, VIS, O['stat'], now(), [m('101', P + '011'), m('103', 1)])
    rec('nurse', 'MAR', 'STAT again = 400 duplicate', c, 400, d, want_code='agenticmrs.mar.duplicate')
    c, d, _ = dose('nurse', PAT, VIS, O['amox'], now(), given(s_amox))
    rec('nurse', 'MAR', 'Amoxicillin with a recorded Amoxicillin allergy, no reason = 400 allergyReasonRequired', c, 400, d, want_code='agenticmrs.mar.allergyReasonRequired')
    c, d, _ = dose('nurse', PAT, VIS, O['amox'], now(), given(s_amox, extra=[m('114', P + '053')]))
    rec('nurse', 'MAR', 'allergy reason "Other" without text = 400 allergyReasonRequired', c, 400, d, want_code='agenticmrs.mar.allergyReasonRequired')
    c, d, E10 = dose('nurse', PAT, VIS, O['amox'], now(), given(s_amox, extra=[m('114', P + '052')]))
    st = stored(E10) if c == 201 else {}
    rec('nurse', 'MAR', 'allergy reason "Will monitor" = 201, ALLERGY_MATCH stored', c, 201, d, ('ALLERGY_MATCH' in (st.get('111') or ''), f"111={st.get('111')}"))
    c, d, _ = dose('nurse', KID, VISK, O['oxyc'], now(), given(slot(due('nurse', KID, FROM, TO)[1], O['oxyc'], 'now'),
                                                                extra=[m('112', 'Weight not available'), m('121', 'Label check unavailable')]))
    rec('nurse', 'MAR', 'child, no weight in 30 days, high-alert Oxycodone (with reasons) = 400 paediatricWeight', c, 400, d, want_code='agenticmrs.mar.paediatricWeight')
    c, d, _ = dose('nurse', PAT, VIS, O['met'], now(), given(s_met_now, amount=2))
    rec('nurse', 'MAR', 'dose given 2 tablets, order 1 = 400 doseMismatch', c, 400, d, want_code='agenticmrs.mar.doseMismatch')
    c, d, _ = dose('nurse', PAT, VIS, O['met'], now(), given(s_met_now, extra=[m('104', IV), m('112', 'Cannot swallow')]))
    rec('nurse', 'MAR', 'oral order given IV (with a reason) = 400 routeChange', c, 400, d, want_code='agenticmrs.mar.routeChange')
    for x in ('clerk', 'pharmacist', 'lab_tech'):
        c, d, _ = dose(x, PAT, VIS, O['met'], now(), given(s_met_now))
        rec(x, 'MAR', f'{x} records a dose = 403', c, 403, d)
    n = sql(f"select count(*) from encounter e join encounter_type t on t.encounter_type_id = e.encounter_type and t.uuid = '{ET_MAR}' "
            f"join person p on p.person_id = e.patient_id where p.uuid = '{PAT}' and e.voided = 0 and e.creator in "
            f"(select user_id from users where uuid in ('{USER['clerk']}','{USER['pharmacist']}','{USER['lab_tech']}'))")
    rec('admin', 'MAR', 'nothing stored by clerk / pharmacist / lab_tech', 200, 200, None, (n and n[0][0] == '0', f'rows {n}'))
    # The doctor's dose (for the void rules below) goes on ACET2, an every-hour order: its q1h slot (:30Z +-30 min) is always
    # open, and the start-of-run wait keeps it open for the whole run. Setup 2026-12-23: it was on MET (BD, 02:30Z / 14:30Z
    # +-60 min, order 14 h old), which has no slot the doctor can record outside the BD windows except the nurse's late one
    # (r1 of the 1.7.6 deploy at 13:28Z: 400 "Choose which dose time", 3 void rows after it failed as a knock-on).
    s_doc = slot(D, O['acet2'], 'now')
    c, d, E11 = dose('doctor', PAT, VIS, O['acet2'], now(), given(s_doc))
    rec('doctor', 'MAR', 'doctor Given ACET2 (every hour, open slot) = 201 (doctors may record doses)', c, 201, d,
        (bool(s_doc), 'no open ACET2 slot'))
    c, d = call('DELETE', f'encounter/{E8}?reason=Entered%20in%20error%20(smoke)', auth=A('nurse'))
    rec('nurse', 'MAR', 'nurse voids her own PRN dose (< 24 h) = 204', c, (200, 204), d)
    c, d = call('DELETE', f'encounter/{E11}?reason=Entered%20in%20error%20(smoke)', auth=A('nurse'))
    rec('nurse', 'MAR', "nurse voids the doctor's dose = 403 (needs Correct Medication Administration)", c, 403, d)
    c, d = call('DELETE', f'encounter/{E11}?reason=Entered%20in%20error%20(smoke)')
    rec('admin', 'MAR', "admin voids the doctor's dose = 204", c, (200, 204), d)
    v = sql(f"select voided from encounter where uuid in ('{E8}','{E11}') order by uuid")
    rec('admin', 'MAR', 'both voided records read voided = 1', 200, 200, None, ([r[0] for r in v] == ['1', '1'], f'{v}'))

    # ================= SEC-1551 / SEC-1552 negatives =================
    fake = [{'concept': P + '100', 'order': O['acet2'], 'groupMembers': [m('101', P + '011'), m('103', 1)]}]
    c, d = encounter(PAT, VIS, ET_NOTE, now(), obs=fake, providers=[{'provider': PROV['nurse'], 'encounterRole': ROLE_CLINICIAN}], auth=A('nurse'))
    rec('nurse', 'SEC-1551', 'Visit Note carrying an obs-pinned dose group (fake Given) = 400 invalid', c, 400, d, want_code='agenticmrs.mar.invalid')
    c, d = call('POST', 'obs', {'person': KID, 'concept': TEXT_CONCEPT, 'obsDatetime': ts(now()), 'value': f'probe ({TAG})', 'order': O['met']})
    if c == 201:
        call('DELETE', f"obs/{d['uuid']}?reason=smoke")
    rec('admin', 'SEC-1551', "obs on the child pinned to P's drug order = 400 invalid", c, 400, d, want_code='agenticmrs.mar.invalid')
    etype = lambda e: sql(f"select t.uuid from encounter e join encounter_type t on t.encounter_type_id = e.encounter_type where e.uuid = '{e}'")[0][0]
    edate = lambda e: sql(f"select encounter_datetime from encounter where uuid = '{e}'")[0][0]
    c, d = call('POST', f'encounter/{E1}', {'encounterType': ET_NOTE}, auth=A('nurse'))
    rec('nurse', 'SEC-1552', 'retype a dose record into a Visit Note = 400 noEdit', c, 400, d, want_code='agenticmrs.mar.noEdit')
    t1 = etype(E1)
    # SEC-1580 (fixed in episodes 1.7.3, live 2026-12-20): a refused dose edit must persist nothing
    rec('admin', 'SEC-1580', 'after the refused retype the dose record still reads Medication administration', 200, 200, None,
        (t1 == ET_MAR, f'type now {t1}'))
    c, d, ER = dose('nurse', PAT, VIS, O['acet5'], now(), given(s5, extra=[m('121', 'Checked by hand (retype probe)')]))
    if c != 201:  # acet5 slot already given: use a PRN dose instead (any dose record works)
        c, d, ER = dose('nurse', PAT, VIS, O['prn'], now() - datetime.timedelta(minutes=1), [m('101', P + '012'), m('102', P + '021')])
    rec('nurse', 'SEC-1552', 'a second dose record for the time-move probe = 201', c, 201, d)
    before = edate(ER)
    c, d = call('POST', f'encounter/{ER}', {'encounterDatetime': ts(now() - datetime.timedelta(minutes=30))}, auth=A('nurse'))
    after = edate(ER)
    # SEC-1581 (fixed in episodes 1.7.3, live 2026-12-20): the SEC-1552 no-edit list holds over REST
    rec('nurse', 'SEC-1581', 'move a dose record in time = 400 noEdit, time unchanged', c, 400, d,
        (after == before, f'{before} -> {after}'), want_code='agenticmrs.mar.noEdit')
    c, NOTE = encounter(PAT, VIS, ET_NOTE, now(), providers=[{'provider': PROV['nurse'], 'encounterRole': ROLE_CLINICIAN}], auth=A('nurse'))
    rec('nurse', 'SEC-1552', 'plain Visit Note (setup for the retype-in probe) = 201', c, 201, NOTE)
    if c == 201:
        c, d = call('POST', f"encounter/{NOTE['uuid']}", {'encounterType': ET_MAR}, auth=A('nurse'))
        t2 = etype(NOTE['uuid'])
        rec('nurse', 'SEC-1581', 'retype a Visit Note into Medication administration = 400 noEdit, type unchanged', c, 400, d,
            (t2 == ET_NOTE, f'type {t2}'), want_code='agenticmrs.mar.noEdit')
    st = stored(E1)
    rec('admin', 'SEC-1552', 'dose record E1 obs unchanged (label result still match)', 200, 200, None, (st.get('116') == '061', f'{st.get("116")}'))

    # ================= order complete (BUG-0330) =================
    created['complete'] = [O['otherA'], O['otherB']]
    oread = lambda o: sql(f"select coalesce(fulfiller_status, 'NULL'), coalesce(fulfiller_comment, 'NULL') from orders where uuid = '{o}'")[0]
    cu = str(uuid.uuid4())
    c, d = call('POST', f"agenticmrs/order/{O['otherA']}/complete", {'uuid': cu}, auth=A('nurse'))
    evA = ((d or {}).get('event') or {}).get('uuid')
    rec('nurse', 'complete', 'nurse Mark done Other A via the module = 200, done + COMPLETED event', c, 200, d,
        ((d or {}).get('done') is True and (d or {}).get('fulfillerStatus') == 'COMPLETED' and ((d or {}).get('event') or {}).get('action') == 'COMPLETED', short(d)))
    c, d2 = call('POST', f"agenticmrs/order/{O['otherA']}/complete", {'uuid': cu}, auth=A('nurse'))
    rec('nurse', 'complete', 'same client uuid again (double tap) = 200, the same event', c, 200, d2, (((d2 or {}).get('event') or {}).get('uuid') == evA, short(d2)))
    ev = sql(f"select count(*) from agenticmrs_order_completion_event e join orders o on o.order_id = e.order_id where o.uuid = '{O['otherA']}'")
    rec('admin', 'complete', 'one COMPLETED event row in agenticmrs_order_completion_event', 200, 200, None, (ev and ev[0][0] == '1', f'{ev}'))
    c, d = call('GET', f"agenticmrs/order/{O['otherA']}/completion", auth=A('doctor'))
    rec('doctor', 'complete', 'doctor GET /completion = 200, Done by the nurse', c, 200, d,
        (((((d or {}).get('event') or {}).get('user') or {}).get('uuid')) == USER['nurse'], short(d)))
    c, d = call('POST', f"agenticmrs/order/{O['otherA']}/undo-complete", {'event': evA}, auth=A('nurse'))
    rec('nurse', 'complete', 'nurse Undo = 200, fulfillerStatus null in the answer', c, 200, d, ((d or {}).get('fulfillerStatus') is None and (d or {}).get('done') is False, short(d)))
    st = oread(O['otherA'])
    rec('admin', 'complete', 'UNDO TO NULL: orders row reads fulfiller_status NULL + comment NULL', 200, 200, None, (st == ['NULL', 'NULL'], f'{st}'))
    c, d = call('GET', f"order/{O['otherA']}?v=custom:(uuid,fulfillerStatus,fulfillerComment)", auth=A('nurse'))
    rec('nurse', 'complete', 'stock GET /order reads fulfillerStatus null', c, 200, d, ((d or {}).get('fulfillerStatus') is None and (d or {}).get('fulfillerComment') is None, short(d)))
    c, d = call('POST', f"agenticmrs/order/{O['otherB']}/complete", {'uuid': str(uuid.uuid4())}, auth=A('nurse'))
    evB = ((d or {}).get('event') or {}).get('uuid')
    rec('nurse', 'complete', 'nurse Mark done Other B = 200', c, 200, d)
    c, d = call('POST', f"agenticmrs/order/{O['otherB']}/undo-complete", {'event': evB}, auth=A('doctor'))
    rec('doctor', 'complete', "doctor undoes the nurse's Mark done = 403 (no Undo Any Order Completion)", c, 403, d)
    rec('admin', 'complete', 'B still COMPLETED after the refused undo', 200, 200, None, (oread(O['otherB'])[0] == 'COMPLETED', f"{oread(O['otherB'])}"))
    c, d = call('POST', f"agenticmrs/order/{O['otherB']}/undo-complete", {'event': evB})
    rec('admin', 'complete', 'admin undo (Undo Any Order Completion) = 200', c, 200, d)
    rec('admin', 'complete', 'B reads fulfiller_status NULL after the admin undo', 200, 200, None, (oread(O['otherB']) == ['NULL', 'NULL'], f"{oread(O['otherB'])}"))
    c, d = call('POST', f"agenticmrs/order/{O['met']}/complete", {'uuid': str(uuid.uuid4())}, auth=A('nurse'))
    rec('nurse', 'complete', 'Mark done on a DRUG order via the module = 400 drugOrder', c, 400, d, want_code='agenticmrs.orderComplete.drugOrder')
    c, d = call('POST', f"agenticmrs/order/{O['otherA']}/complete", {'uuid': str(uuid.uuid4())}, auth=A('clerk'))
    rec('clerk', 'complete', 'clerk Mark done = 403', c, 403, d)
    rec('admin', 'complete', 'A still NULL after the clerk', 200, 200, None, (oread(O['otherA']) == ['NULL', 'NULL'], f"{oread(O['otherA'])}"))
    for x in ck:
        call('DELETE', 'session', base=REST, cookie=ck[x])
finally:
    left = cleanup()
clean = left == ['0', '0', '0', '0']
print(f"RESULT {'OK' if ok and clean else 'FAIL'} {sum(r['pass'] for r in results)}/{len(results)} (known {sum(1 for r in results if r.get('known'))}), cleanup {'clean' if clean else left}")
sys.exit(0 if ok and clean else 1)
