#!/usr/bin/env python3
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""ui-tester VERIFY43 (episodes 1.9.2, roles v13, bundle a05eec76249b). SYNTHETIC data only; void / retire, never purge.

  python3 -I tests/e2e/tools/verify43_data.py setup <tag> <run dir>   -> phone fixture v43-<tag>.json: a generated patient
      "Ivo Zzvkfortythree<TAG>" (visit, amoxicillin allergy, 7 drug orders + 1 WBC test order by `doctor`, acks by nurse /
      pharmacist / lab_tech, one nurse ack undone), a synthetic doctor X "Test Orderer-FortyThree" with a login
      test-v43-x-<tag> (Organizational: Doctor, dev persona password, expired licence + expired DEA), X's own order, a nurse
      pending order naming X, mid-level encounters (order + note) under X and one under `doctor`.
  python3 -I tests/e2e/tools/verify43_data.py rest43 <run dir>        -> REST rows (TASK-0078 stale / return / withdraw,
      TASK-0085 rows 1-3 + 5 on synthetic Z / N, TASK-0083 X vs Y, TASK-0086 credentialer writes, TASK-0084 name clash);
      results/v43-rest.jsonl
  python3 -I tests/e2e/tools/verify43_data.py rest <tag> <run dir>    -> the VERIFY40-42 credentialing REST + ai-gateway matrix,
      20 logins (roles v13: persona-credentialer allowed), 429 retried (results/v41-429.jsonl)
  python3 -I tests/e2e/tools/verify43_data.py cleanup <run dir> [tag ...] -> void / retire every created-43-<tag>.json record
"""
import datetime, json, os, sys, time, uuid
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import verify32_data as v  # noqa: E402
import verify40_data as w  # noqa: E402
import verify41_data as v41  # noqa: E402

PW = w.PW
SUP_ROLE = '5c0a1f57-0071-4a10-9a05-000000000001'
CLIN = v.ROLE_CLINICIAN
ET_NOTE = 'd7151f82-c1f3-4152-a605-2f9ea7414a79'
NOTE_TEXT = '162169AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
WBC = '678AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
ID_TYPE = '05a29f94-c0ed-11e2-94be-8c13b969e334'
WORDS = 'VERIFY43 ui-tester (synthetic)'
PAUSE = float(os.environ.get('V43_PAUSE', '0.25'))  # shared gateway rate limit: space the calls out


def call(method, url, body=None, who='admin'):
    time.sleep(PAUSE)
    auth = v.ADMIN if who == 'admin' else f'{who}:{PW}'
    return v.call(method, url, body, auth=auth)


def code_of(j):
    e = (j or {}).get('error') if isinstance(j, dict) else None
    if not isinstance(e, dict):
        return None
    g = e.get('globalErrors') or []
    return (g[0].get('code') if g else None) or e.get('code')


now = v.now
ts = v.ts


class Reg:
    def __init__(self, run, name):
        self.f = os.path.join(run, f'created-43-{name}.json')
        self.d = json.load(open(self.f)) if os.path.exists(self.f) else {k: [] for k in (
            'encounter', 'visit', 'patient', 'allergy', 'credential', 'ordertemplate', 'provider', 'user', 'person', 'pending', 'ack', 'ordering')}

    def add(self, k, val):
        self.d.setdefault(k, []).append(val)
        json.dump(self.d, open(self.f, 'w'), indent=1)


def provider_of(user):
    _, s = call('GET', 'session?v=custom:(user:(uuid),currentProvider:(uuid))', who=user)
    return ((s or {}).get('currentProvider') or {}).get('uuid')


def patient(reg, family):
    _, ao = call('GET', 'idgen/autogenerationoption?v=full')
    opt = next(x for x in ao['results'] if (x.get('identifierType') or {}).get('uuid') == ID_TYPE and x.get('automaticGenerationEnabled'))
    _, ident = call('POST', f"idgen/identifiersource/{opt['source']['uuid']}/identifier", {})
    pid = str(uuid.uuid4())
    c, p = call('POST', 'patient', {'uuid': pid, 'person': {'uuid': pid, 'names': [{'givenName': 'Ivo', 'familyName': family}], 'gender': 'M',
                                                           'birthdate': '1979-03-03', 'birthdateEstimated': True},
                                   'identifiers': [{'identifier': ident['identifier'], 'identifierType': ID_TYPE, 'location': LOC(), 'preferred': True}]})
    v.must(c, p, 'patient')
    reg.add('patient', pid)
    return pid, ident['identifier']


_loc = {}


def LOC():
    if 'v' not in _loc:
        _, locs = call('GET', 'location?tag=Visit%20Location&v=custom:(uuid,display)&limit=1')
        _loc['v'] = locs['results'][0]['uuid']
    return _loc['v']


def VTYPE():
    if 'vt' not in _loc:
        _, vt = call('GET', 'visittype?v=custom:(uuid,display)')
        _loc['vt'] = next((x['uuid'] for x in vt['results'] if x['display'] == 'Facility Visit'), vt['results'][0]['uuid'])
    return _loc['vt']


def visit(reg, pid, hours=3):
    vtype = VTYPE()
    vv = v.must(*call('POST', 'visit', {'patient': pid, 'visitType': vtype, 'location': LOC(), 'startDatetime': ts(now() - datetime.timedelta(hours=hours))}), 'visit')
    reg.add('visit', vv['uuid'])
    return vv['uuid']


def drug(pid, prov, key, words, when=None, freq=v.BD):
    o = {'uuid': str(uuid.uuid4()), 'type': 'drugorder', 'action': 'NEW', 'patient': pid, 'careSetting': v.CARE_OUT, 'orderer': prov,  # outpatient: chart Orders + Summary list the configured (outpatient) care setting
         'drug': v.DRUGS[key], 'dosingType': 'org.openmrs.SimpleDosingInstructions', 'dose': 1, 'doseUnits': v.TABLET, 'route': v.ORAL,
         'frequency': freq, 'asNeeded': False, 'duration': 5, 'durationUnits': v.DAYS, 'quantity': 10, 'quantityUnits': v.TABLET,
         'numRefills': 0, 'instructions': f'{words} ({WORDS})'}
    if when:
        o['dateActivated'] = ts(when)
    return o


def stop(pid, prov, prev, key, reason):
    return {'type': 'drugorder', 'action': 'DISCONTINUE', 'previousOrder': prev, 'patient': pid, 'careSetting': v.CARE_OUT, 'orderer': prov,
            'drug': v.DRUGS[key], 'orderReasonNonCoded': reason}


def encounter(reg, who, pid, vis, providers, orders=(), obs=(), et=v.ET_ORDER, when=None):
    body = {'patient': pid, 'encounterType': et, 'visit': vis, 'location': LOC(), 'encounterDatetime': ts(when or (now() - datetime.timedelta(seconds=20))),
            'encounterProviders': [{'provider': p, 'encounterRole': r} for p, r in providers], 'obs': list(obs), 'orders': list(orders)}
    c, e = call('POST', 'encounter?v=custom:(uuid,orders:(uuid,action,dateStopped))', body, who=who)
    if c in (200, 201):
        reg.add('encounter', e['uuid'])
    return c, e


def staff(reg, family, ident, login, role):
    """person + provider (the 5 required credential attributes) + a login on that person (dev persona password)."""
    pp = w.person_provider(family, ident)
    reg.add('person', pp['person'])
    reg.add('provider', pp['provider'])
    _, roles = call('GET', 'role?v=custom:(uuid,display)&limit=100')
    ru = next(r['uuid'] for r in roles['results'] if r['display'] == role)
    u = v.must(*call('POST', 'user', {'username': login, 'password': PW, 'roles': [ru], 'person': pp['person']}), f'user {login}')
    reg.add('user', u['uuid'])
    pp.update({'login': login, 'user': u['uuid']})
    return pp


def lic_key():
    _, cfg = w.cred('GET', 'config')
    types = cfg.get('credentialTypes') or cfg.get('types') or []
    return next((t.get('key') or t.get('code') or t.get('id') for t in types if t.get('providerSummary') == 'licence'), 'licence')


def expired_creds(reg, prov, tag):
    past = (w.TODAY - datetime.timedelta(days=12)).isoformat()  # server (UTC) day, not the host's local date
    out = {}
    for typ in (lic_key(), 'dea'):
        cu = str(uuid.uuid4())
        b = {'uuid': cu, 'provider': prov, 'type': typ, 'jurisdiction': 'Testland', 'issuedOn': '2020-01-01', 'expiresOn': past, 'notes': WORDS}
        if typ == 'dea':
            six = '%06d' % (int(time.time() * 1000) % 1000000)
            b['number'] = w.dea_number('BZ', six) if hasattr(w, 'dea_number') else None
            b['deaSchedules'] = ['2', '3']
        else:
            b['number'] = f'DEV-TEST-LIC-V43{tag.upper()}'
        c, j = w.cred('POST', 'credential', b)
        if c in (200, 201):
            reg.add('credential', cu)
        out[typ] = (c, (j or {}).get('effectiveStatus') if isinstance(j, dict) else str(j)[:200])
    return out


def ack(reg, who, order, scope):
    au = str(uuid.uuid4())
    c, j = call('POST', 'agenticmrs/orderack', {'order': order, 'scope': scope, 'uuid': au}, who=who)
    if c in (200, 201):
        reg.add('ack', [who, (j or {}).get('uuid', au)])
    return c, (j or {}).get('uuid', au)


def setup(tag, run):
    os.makedirs(run, exist_ok=True)
    reg = Reg(run, tag)
    T = tag.upper()
    prov = {l: provider_of(l) for l in ('doctor', 'nurse', 'midlevel')}
    pid, ident = patient(reg, f'Zzvkfortythree{T}')
    vis = visit(reg, pid)
    a = v.must(*call('POST', f'patient/{pid}/allergy', {'allergen': {'allergenType': 'DRUG', 'codedAllergen': {'uuid': v.AMOX_CONCEPT}},
                                                       'severity': {'uuid': v.SEVERE}, 'reactions': [{'reaction': {'uuid': v.REACTION}}], 'comment': WORDS}), 'allergy')
    reg.add('allergy', [pid, a['uuid']])
    t0 = now() - datetime.timedelta(hours=2)
    keys = [('acet', 'A1 acked by nurse'), ('met', 'A2 acked by pharmacist'), ('ibu', 'A3 nurse ack undone'), ('aml', 'A4 no ack'),
            ('ome', 'S1 request stop on Orders'), ('eso', 'S2 request stop on Medicines'), ('vitc', 'S3 request stop on Summary')]
    orders = [drug(pid, prov['doctor'], k, wd, t0) for k, wd in keys]
    wbc = {'uuid': str(uuid.uuid4()), 'type': 'testorder', 'action': 'NEW', 'patient': pid, 'careSetting': v.CARE_OUT, 'orderer': prov['doctor'],
           'concept': WBC, 'urgency': 'ROUTINE', 'dateActivated': ts(t0), 'instructions': f'L1 acked by lab ({WORDS})'}
    c, e = encounter(reg, 'doctor', pid, vis, [(prov['doctor'], CLIN)], orders + [wbc], when=t0)
    v.must(c, e, 'doctor orders')
    O = {k: o['uuid'] for (k, _), o in zip(keys, orders)}
    O['wbc'] = wbc['uuid']
    acks = {'A1 nurse': ack(reg, 'nurse', O['acet'], 'nurse'), 'A2 pharmacist': ack(reg, 'pharmacist', O['met'], 'pharmacist'),
            'L1 lab_tech': ack(reg, 'lab_tech', O['wbc'], 'lab'), 'A3 nurse': ack(reg, 'nurse', O['ibu'], 'nurse')}
    undo = call('DELETE', f"agenticmrs/orderack/{acks['A3 nurse'][1]}?reason=VERIFY43%20undo", who='nurse')[0]
    # synthetic doctor X with a login
    X = staff(reg, f'Orderer-FortyThree{T}', f'AMRS-V43X-{T}', f'test-v43-x-{tag}', 'Organizational: Doctor')
    X['expired'] = expired_creds(reg, X['provider'], tag)
    c, e = encounter(reg, X['login'], pid, vis, [(X['provider'], CLIN)], [drug(pid, X['provider'], 'para', 'XO1 by X (stop while blocked)', freq=v.OD)])
    X['order'] = ((e or {}).get('orders') or [{}])[0].get('uuid') if c == 201 else f'FAILED {c} {code_of(e)}'
    # nurse pending order naming X (blocked cosign + Return)
    pu = str(uuid.uuid4())
    basket = {'patient': pid, 'encounterType': v.ET_ORDER, 'visit': vis, 'location': LOC(),
              'encounterProviders': [{'provider': prov['nurse'], 'encounterRole': CLIN}], 'obs': [],
              'orders': [drug(pid, prov['nurse'], 'ond', 'PX nurse asks X to cosign', freq=v.OD)]}
    for o in basket['orders']:
        o.pop('uuid', None)
    c, po = call('POST', 'agenticmrs/pendingorder', {'uuid': pu, 'cosigner': X['provider'], 'note': WORDS, 'basket': basket}, who='nurse')
    if c in (200, 201):
        reg.add('pending', pu)
    X['pending'] = pu if c in (200, 201) else f'FAILED {c} {code_of(po)} {str(po)[:200]}'
    # mid-level encounters under X (order + note) and under `doctor`
    sup = {}
    for who_sup, sprov in (('X', X['provider']), ('doctor', prov['doctor'])):
        c1, e1 = encounter(reg, 'midlevel', pid, vis, [(prov['midlevel'], CLIN), (sprov, SUP_ROLE)],
                           [drug(pid, prov['midlevel'], 'metco' if who_sup == 'X' else 'amox', f'mid-level order under {who_sup}', freq=v.OD)])
        c2, e2 = encounter(reg, 'midlevel', pid, vis, [(prov['midlevel'], CLIN), (sprov, SUP_ROLE)], et=ET_NOTE,
                           obs=[{'concept': NOTE_TEXT, 'value': f'Mid-level note under {who_sup} ({WORDS})', 'person': pid, 'obsDatetime': ts(now() - datetime.timedelta(seconds=10))}])
        sup[who_sup] = {'order': (e1 or {}).get('uuid') if c1 == 201 else f'FAILED {c1} {code_of(e1)} {str(e1)[:200]}',
                        'note': (e2 or {}).get('uuid') if c2 == 201 else f'FAILED {c2} {code_of(e2)} {str(e2)[:200]}'}
    _, pn = call('GET', f'patient/{pid}?v=custom:(person:(display))')
    fx = {'tag': tag, 'at': ts(now()), 'P': {'uuid': pid, 'name': pn['person']['display'], 'identifier': ident, 'visit': vis}, 'orders': O,
          'acks': acks, 'undo': undo, 'X': X, 'supervised': sup, 'prov': prov}
    json.dump(fx, open(os.path.join(run, f'v43-{tag}.json'), 'w'), indent=1)
    print(json.dumps(fx, indent=1))


# ------------------------------------------------------------------------------------------------ REST lane
ROWS = []


def rec(out, area, step, who, st, ok, note=''):
    ROWS.append({'area': area, 'step': step, 'persona': who, 'status': st, 'pass': bool(ok), 'note': str(note)[:400]})
    out.write(json.dumps(ROWS[-1]) + '\n')
    out.flush()
    print(f"{'PASS' if ok else 'FAIL'} {area:9s} {who:18s} {step[:90]:90s} {st} {str(note)[:140]}")


def rest43(run):
    os.makedirs(os.path.join(run, 'results'), exist_ok=True)
    out = open(os.path.join(run, 'results', 'v43-rest.jsonl'), 'a')
    t = 'r' + uuid.uuid4().hex[:4]
    T = t.upper()
    reg = Reg(run, t)
    prov = {l: provider_of(l) for l in ('doctor', 'nurse', 'midlevel', 'super_admin')}
    pid, _ = patient(reg, f'Zzvkfortythree{T}')
    vis = visit(reg, pid)
    R = lambda *a, **k: rec(out, *a, **k)
    try:
        # ---------- TASK-0078: stale at cosign / return / withdraw ----------
        ro = [drug(pid, prov['doctor'], k, f'R {k}') for k in ('acet', 'met', 'ibu')]
        c, e = encounter(reg, 'doctor', pid, vis, [(prov['doctor'], CLIN)], ro)
        got = {x['uuid'] for x in (e or {}).get('orders') or []}
        o = [x['uuid'] for x in ro if x['uuid'] in got]  # by the client uuid (the reply lists orders in any order)
        R('0078', 'doctor signs 3 NEW drug orders', 'doctor', c, c == 201 and len(o) == 3, o)

        def stop_req(order, key, cos=prov['doctor'], who='nurse', wprov=prov['nurse']):
            pu = str(uuid.uuid4())
            b = {'patient': pid, 'encounterType': v.ET_ORDER, 'visit': vis, 'location': LOC(),
                 'encounterProviders': [{'provider': wprov, 'encounterRole': CLIN}], 'obs': [],
                 'orders': [{k: x for k, x in stop(pid, wprov, order, key, 'Side effect (synthetic)').items() if k != 'drug'}]}  # as the phone: no drug / concept
            c, j = call('POST', 'agenticmrs/pendingorder', {'uuid': pu, 'cosigner': cos, 'note': WORDS, 'basket': b}, who=who)
            if c in (200, 201):
                reg.add('pending', pu)
            return c, j, pu

        c, j, p1 = stop_req(o[0], 'acet')
        R('0078', 'nurse stop request A = 200 PENDING', 'nurse', c, c in (200, 201) and (j or {}).get('status') == 'PENDING', (j or {}).get('status'))
        c, e = encounter(reg, 'doctor', pid, vis, [(prov['doctor'], CLIN)], [stop(pid, prov['doctor'], o[0], 'acet', 'doctor stopped it directly')])
        R('0078', 'doctor stops the same order directly = 201', 'doctor', c, c == 201, code_of(e))
        c, j = call('POST', f'agenticmrs/pendingorder/{p1}/cosign', {}, who='doctor')
        R('0078', 'stale at cosign = 400 stopNotActive', 'doctor', c, c == 400 and 'stopNotActive' in str(code_of(j)), code_of(j))
        c, j = call('GET', f'agenticmrs/pendingorder/{p1}', who='doctor')
        R('0078', 'stale request still PENDING after the refusal', 'doctor', c, (j or {}).get('status') == 'PENDING', (j or {}).get('status'))
        c, j = call('POST', f'agenticmrs/pendingorder/{p1}/return', {'reason': 'Already stopped (synthetic)'}, who='doctor')
        R('0078', 'doctor returns the stale request = 200 RETURNED', 'doctor', c, c == 200 and (j or {}).get('status') == 'RETURNED', (j or {}).get('status'))
        c, j, p2 = stop_req(o[1], 'met')
        c, j = call('POST', f'agenticmrs/pendingorder/{p2}/return', {'reason': 'Keep it (synthetic)'}, who='doctor')
        _, oo = call('GET', f'order/{o[1]}?v=custom:(dateStopped)')
        R('0078', 'return a stop request = RETURNED, order stays active', 'doctor', c, c == 200 and (j or {}).get('status') == 'RETURNED' and not (oo or {}).get('dateStopped'), (j or {}).get('status'))
        c, j, p3 = stop_req(o[2], 'ibu')
        c, j = call('POST', f'agenticmrs/pendingorder/{p3}/withdraw', {'reason': 'Asked by mistake (synthetic)'}, who='nurse')
        _, oo = call('GET', f'order/{o[2]}?v=custom:(dateStopped)')
        R('0078', 'nurse withdraws a stop request = WITHDRAWN, order stays active', 'nurse', c, c == 200 and (j or {}).get('status') == 'WITHDRAWN' and not (oo or {}).get('dateStopped'), (j or {}).get('status'))
        c, j, p4 = stop_req(o[2], 'ibu', who='pharmacist', wprov=provider_of('pharmacist'))
        R('0078', 'info: pharmacist stop request (pharmacist signs directly on the phone)', 'pharmacist', c, True, (j or {}).get('status') if isinstance(j, dict) else j)
        if c in (200, 201):
            call('POST', f'agenticmrs/pendingorder/{p4}/withdraw', {'reason': 'cleanup'}, who='pharmacist')

        # ---------- TASK-0085: synthetic Z (doctor), N (nurse) ----------
        Z = staff(reg, f'Zorder-FortyThree{T}', f'AMRS-V43Z-{T}', f'test-v43-z-{t}', 'Organizational: Doctor')
        N = staff(reg, f'Nurse-FortyThree{T}', f'AMRS-V43N-{T}', f'test-v43-n-{t}', 'Organizational: Nurse')
        CZ, CN = f"agenticmrs/credentialing/provider/{Z['provider']}", f"agenticmrs/credentialing/provider/{N['provider']}"
        c, e = encounter(reg, Z['login'], pid, vis, [(Z['provider'], CLIN)], [drug(pid, Z['provider'], 'aml', 'Z first order')])
        ZO = ((e or {}).get('orders') or [{}])[0].get('uuid')
        R('0085', 'Z (active) NEW order = 201', Z['login'], c, c == 201, code_of(e))
        ex = expired_creds(reg, Z['provider'], t)
        R('0085', 'Z expired licence + expired DEA stored', 'super_admin', 200, all(x[0] == 201 and x[1] == 'expired' for x in ex.values()), ex)
        c, s = call('GET', 'agenticmrs/ordering/status', who=Z['login'])
        codes = sorted(n.get('code') for n in (s or {}).get('notices') or [])
        R('0085', 'row 2: expired licence + DEA: canOrder true, notices licenceExpired + deaExpired', Z['login'], c, (s or {}).get('canOrder') is True and 'licenceExpired' in codes and 'deaExpired' in codes, codes)
        c, e = encounter(reg, Z['login'], pid, vis, [(Z['provider'], CLIN)], [drug(pid, Z['provider'], 'oxy', 'Z controlled substance with expired DEA')])
        R('0085', 'row 2: expired licence + DEA: NEW (oxycodone) = 201', Z['login'], c, c == 201, code_of(e))
        c, al = w.cred('GET', 'alerts')
        hit = [a for a in ((al or {}).get('results') or []) if Z['provider'] in json.dumps(a)]
        R('0085', 'row 2: credentialing alerts list Z (expired)', 'super_admin', c, c == 200 and len(hit) >= 1, [a.get('kind') or a.get('level') or a.get('status') for a in hit][:4])
        # pending naming Z, submitted while Z is active
        pz = str(uuid.uuid4())
        bz = {'patient': pid, 'encounterType': v.ET_ORDER, 'visit': vis, 'location': LOC(), 'encounterProviders': [{'provider': prov['nurse'], 'encounterRole': CLIN}],
              'obs': [], 'orders': [{k: x for k, x in drug(pid, prov['nurse'], 'vitc', 'nurse asks Z').items() if k != 'uuid'}]}
        c, j = call('POST', 'agenticmrs/pendingorder', {'uuid': pz, 'cosigner': Z['provider'], 'note': WORDS, 'basket': bz}, who='nurse')
        if c in (200, 201):
            reg.add('pending', pz)
        R('0085', 'nurse sends an order for cosign naming Z (active) = 200', 'nurse', c, c in (200, 201), code_of(j))
        # row 1: not credentialed
        c, x = call('POST', CZ + '/ordering', {'privileges': 'not_credentialed', 'reason': 'Privileges suspended (VERIFY43 synthetic)'}, who='super_admin')
        R('0085', 'row 1: mark Z not credentialed = 200', 'super_admin', c, c == 200 and (x or {}).get('state') == 'not_credentialed', (x or {}).get('state'))
        c, e = encounter(reg, Z['login'], pid, vis, [(Z['provider'], CLIN)], [drug(pid, Z['provider'], 'eso', 'blocked')])
        R('0085', 'row 1: not credentialed NEW = 400 providerNotCredentialed (message names Z, no stack)', Z['login'], c,
          c == 400 and code_of(e) == 'agenticmrs.ordering.providerNotCredentialed' and 'Exception' not in json.dumps(e), (code_of(e), str(((e or {}).get('error') or {}).get('globalErrors', [{}])[0].get('message'))[:160]))
        c, e = encounter(reg, Z['login'], pid, vis, [(Z['provider'], CLIN)], [stop(pid, Z['provider'], ZO, 'aml', 'stop while blocked (synthetic)')])
        R('0085', 'row 1: not credentialed DISCONTINUE = 201', Z['login'], c, c == 201, code_of(e))
        c, j = call('POST', f'agenticmrs/pendingorder/{pz}/cosign', {}, who=Z['login'])
        R('0085', 'row 3: blocked Z cosign = 400 cosignerNotPrivileged', Z['login'], c, c == 400 and code_of(j) == 'agenticmrs.ordering.cosignerNotPrivileged', code_of(j))
        c, j = call('GET', f'agenticmrs/pendingorder/{pz}', who=Z['login'])
        R('0085', 'row 3: pending stays PENDING', Z['login'], c, (j or {}).get('status') == 'PENDING', (j or {}).get('status'))
        c, cs = call('GET', f"agenticmrs/pendingorder/cosigners?q=Zorder-FortyThree{T}", who='nurse')
        R('0085', 'row 3: blocked Z not in /pendingorder/cosigners', 'nurse', c, c == 200 and Z['provider'] not in json.dumps(cs), len((cs or {}).get('results') or []))
        c, cs = call('GET', f"agenticmrs/supervisor/candidates?q=Zorder-FortyThree{T}", who='midlevel')
        R('0085', 'row 3: blocked Z not in /supervisor/candidates', 'midlevel', c, c == 200 and Z['provider'] not in json.dumps(cs), len((cs or {}).get('results') or []))
        c, e = encounter(reg, 'midlevel', pid, vis, [(prov['midlevel'], CLIN), (Z['provider'], SUP_ROLE)], [drug(pid, prov['midlevel'], 'ome', 'mid-level, blocked supervisor')])
        R('0085', 'row 3: mid-level NEW with blocked supervisor Z = 400 supervisorNotPrivileged', 'midlevel', c, c == 400 and code_of(e) == 'agenticmrs.ordering.supervisorNotPrivileged', code_of(e))
        c, j = call('POST', f'agenticmrs/pendingorder/{pz}/return', {'reason': 'Ordering off (VERIFY43 synthetic)'}, who=Z['login'])
        R('0085', 'row 3: blocked Z Return = 200 RETURNED', Z['login'], c, c == 200 and (j or {}).get('status') == 'RETURNED', (j or {}).get('status'))
        # nurse N blocked
        c, x = call('POST', CN + '/ordering', {'privileges': 'not_credentialed', 'reason': 'VERIFY43 synthetic nurse'}, who='super_admin')
        R('0085', 'mark nurse N not credentialed = 200', 'super_admin', c, c == 200, (x or {}).get('state'))
        bn = {'patient': pid, 'encounterType': v.ET_ORDER, 'visit': vis, 'location': LOC(), 'encounterProviders': [{'provider': N['provider'], 'encounterRole': CLIN}],
              'obs': [], 'orders': [{k: x for k, x in drug(pid, N['provider'], 'vitc', 'blocked nurse').items() if k != 'uuid'}]}
        c, j = call('POST', 'agenticmrs/pendingorder', {'uuid': str(uuid.uuid4()), 'cosigner': prov['doctor'], 'note': WORDS, 'basket': bn}, who=N['login'])
        R('0085', 'row 3: blocked nurse N NEW for cosign = 400 submitterNotPrivileged', N['login'], c, c == 400 and code_of(j) == 'agenticmrs.ordering.submitterNotPrivileged', code_of(j))
        c, j, pn = stop_req(o[1], 'met', who=N['login'], wprov=N['provider'])
        R('0085', 'blocked nurse N stop-only request = 200 (DISCONTINUE never refused)', N['login'], c, c in (200, 201), code_of(j))
        if c in (200, 201):
            call('POST', f'agenticmrs/pendingorder/{pn}/withdraw', {'reason': 'cleanup'}, who=N['login'])
        c, x = call('POST', CN + '/ordering', {'privileges': 'credentialed', 'reason': 'VERIFY43 restore'}, who='super_admin')
        R('0085', 'row 5: nurse N credentialed again = 200 active', 'super_admin', c, c == 200 and (x or {}).get('state') == 'active', (x or {}).get('state'))
        # deactivated
        c, x = call('POST', CZ + '/ordering', {'privileges': 'credentialed', 'reason': 'VERIFY43 restore'}, who='super_admin')
        c, x = call('POST', CZ + '/deactivate', {'reason': 'Left the clinic (VERIFY43 synthetic)'}, who='super_admin')
        R('0085', 'row 1: deactivate Z = 200 deactivated', 'super_admin', c, c == 200 and (x or {}).get('state') == 'deactivated', (x or {}).get('state'))
        c, e = encounter(reg, Z['login'], pid, vis, [(Z['provider'], CLIN)], [drug(pid, Z['provider'], 'eso', 'deactivated')])
        R('0085', 'row 1: deactivated NEW = 400 providerDeactivated', Z['login'], c, c == 400 and code_of(e) == 'agenticmrs.ordering.providerDeactivated', code_of(e))
        c, x = call('POST', CZ + '/deactivate', {'reason': 'double tap'}, who='super_admin')
        _, h0 = call('GET', CZ + '/history', who='super_admin')
        R('0085', 'deactivate again = 200, no new history row', 'super_admin', c, c == 200 and sum(1 for r in (h0 or {}).get('results') or [] if r.get('action') == 'deactivate' and r.get('field') == 'active') == 1, c)
        c, x = call('POST', CZ + '/reactivate', {'reason': 'Back (VERIFY43 synthetic)'}, who='super_admin')
        R('0085', 'row 1: reactivate Z = 200 active', 'super_admin', c, c == 200 and (x or {}).get('state') == 'active', (x or {}).get('state'))
        c, e = encounter(reg, Z['login'], pid, vis, [(Z['provider'], CLIN)], [drug(pid, Z['provider'], 'eso', 'reactivated')])
        R('0085', 'row 1: reactivated NEW = 201', Z['login'], c, c == 201, code_of(e))
        c, h = call('GET', CZ + '/history', who='super_admin')
        acts = [(r.get('action'), r.get('field')) for r in (h or {}).get('results') or []]
        R('0085', 'row 5: history has ordering x2, deactivate, reactivate + reason rows; no uuid-only text', 'super_admin', c,
          acts.count(('ordering', 'orderingPrivileges')) == 2 and ('deactivate', 'active') in acts and ('reactivate', 'active') in acts and acts.count(('ordering', 'reason')) + acts.count(('deactivate', 'reason')) + acts.count(('reactivate', 'reason')) >= 4, acts)
        # credentialer may turn ordering off (holds Manage Credentials)
        c, x = call('POST', CZ + '/ordering', {'privileges': 'not_credentialed', 'reason': 'Credentialer test (VERIFY43)'}, who='persona-credentialer')
        R('0086', 'credentialer marks Z not credentialed = 200', 'persona-credentialer', c, c == 200 and (x or {}).get('state') == 'not_credentialed', (x or {}).get('state'))
        c, x = call('POST', CZ + '/ordering', {'privileges': 'credentialed', 'reason': 'Credentialer restore (VERIFY43)'}, who='persona-credentialer')
        R('0086', 'credentialer marks Z credentialed = 200', 'persona-credentialer', c, c == 200 and (x or {}).get('state') == 'active', (x or {}).get('state'))
        c, x = call('POST', CZ + '/deactivate', {'reason': 'Credentialer (VERIFY43)'}, who='persona-credentialer')
        R('0086', 'info: credentialer deactivate Z (proxy Manage Providers, SEC-1811)', 'persona-credentialer', c, c in (200, 403), (x or {}).get('state') if c == 200 else code_of(x))
        if c == 200:
            c2, _ = call('POST', CZ + '/reactivate', {'reason': 'Credentialer restore (VERIFY43)'}, who='persona-credentialer')
            R('0086', 'credentialer reactivate Z = 200', 'persona-credentialer', c2, c2 == 200)
        c, s = call('GET', 'agenticmrs/ordering/status', who=Z['login'])
        R('0085', 'row 5: Z ends active (canOrder true)', Z['login'], c, (s or {}).get('canOrder') is True and (s or {}).get('state') == 'active', (s or {}).get('state'))

        # ---------- TASK-0083: supervisor/signed X (Z) vs Y (doctor) ----------
        c1, e1 = encounter(reg, 'midlevel', pid, vis, [(prov['midlevel'], CLIN), (Z['provider'], SUP_ROLE)], [drug(pid, prov['midlevel'], 'metco', 'mid-level under Z')])
        c2, e2 = encounter(reg, 'midlevel', pid, vis, [(prov['midlevel'], CLIN), (Z['provider'], SUP_ROLE)], et=ET_NOTE,
                           obs=[{'concept': NOTE_TEXT, 'value': f'note under Z ({WORDS})', 'person': pid, 'obsDatetime': ts(now() - datetime.timedelta(seconds=5))}])
        c3, e3 = encounter(reg, 'midlevel', pid, vis, [(prov['midlevel'], CLIN), (prov['doctor'], SUP_ROLE)], [drug(pid, prov['midlevel'], 'ond', 'mid-level under doctor')])
        R('0083', 'mid-level signs order + note under Z, order under doctor = 201 x3', 'midlevel', (c1, c2, c3), (c1, c2, c3) == (201, 201, 201), [code_of(x) for x in (e1, e2, e3)])
        E = [x.get('uuid') for x in (e1, e2, e3) if isinstance(x, dict)]
        c, s = call('GET', 'agenticmrs/supervisor/signed', who=Z['login'])
        zr = {r['uuid']: r.get('kind') for r in (s or {}).get('results') or []}
        R('0083', 'Z sees its order + note (kinds order / note), not the doctor one', Z['login'], c, len(E) == 3 and zr.get(E[0]) == 'order' and zr.get(E[1]) == 'note' and E[2] not in zr, zr)
        c, s = call('GET', 'agenticmrs/supervisor/signed', who='doctor')
        dr = {r['uuid'] for r in (s or {}).get('results') or []}
        R('0083', 'doctor sees its own, not Z\'s', 'doctor', c, len(E) == 3 and E[2] in dr and E[0] not in dr and E[1] not in dr, len(dr))
        row = next((r for r in (s or {}).get('results') or [] if r['uuid'] == (E[2] if len(E) == 3 else '')), {})
        R('0083', 'row shape: patient, signedBy mid-level, orders, no note text', 'doctor', c, bool(row.get('patient', {}).get('display')) and row.get('signedBy') and row.get('orders') and 'note under' not in json.dumps(s), {k: row.get(k) for k in ('kind', 'obsCount')})
        for who in ('nurse', 'clerk', 'midlevel', 'persona-credentialer'):
            c, s = call('GET', 'agenticmrs/supervisor/signed', who=who)
            R('0083', f'{who} GET supervisor/signed = 200 empty (or 403 without Get Encounters)', who, c, (c == 200 and (s or {}).get('results') == []) or c == 403, (c, len((s or {}).get('results') or []) if isinstance(s, dict) else s))
        c, s = call('GET', 'agenticmrs/supervisor/signed?since=yesterday', who='doctor')
        R('0083', 'bad since = 400', 'doctor', c, c == 400, code_of(s))
        c, s = call('GET', f"agenticmrs/supervisor/signed?supervisor={Z['provider']}", who='doctor')
        R('0083', 'supervisor= = 400', 'doctor', c, c == 400, code_of(s))
        c, s = call('GET', 'agenticmrs/supervisor/signed', who='persona-noaccess')
        R('0083', 'persona-noaccess (no Get Encounters) = 403 (or 401)', 'persona-noaccess', c, c in (401, 403), c)
        c, s = call('GET', 'agenticmrs/supervisor/signed?since=2020-01-01T00:00:00Z', who='doctor')
        R('0083', 'since older than 90 days clamped (echo)', 'doctor', c, c == 200 and (s or {}).get('since', '') > '2026-09', (s or {}).get('since'))

        # ---------- TASK-0086: credentialer REST ----------
        cr = 'persona-credentialer'
        reads = [('patient', f'patient/{pid}'), ('visit', f'visit/{vis}'), ('encounter', f'encounter/{E[0] if E else ""}'), ('order', f'order/{o[1]}'),
                 ('obs', f'obs?patient={pid}&limit=5'), ('allergy', f'patient/{pid}/allergy'), ('credentialing providers', 'agenticmrs/credentialing/providers')]
        for nm, u in reads:
            c, _ = call('GET', u, who=cr)
            R('0086', f'credentialer read {nm} = 200', cr, c, c in (200, 204), c)
        writes = [
            ('POST encounter (order)', 'POST', 'encounter', {'patient': pid, 'encounterType': v.ET_ORDER, 'visit': vis, 'location': LOC(), 'encounterDatetime': ts(now() - datetime.timedelta(seconds=30)),
                                                           'orders': [drug(pid, prov['doctor'], 'acet', 'credentialer must be refused')]}),
            ('POST order (with encounter)', 'POST', 'order', dict(drug(pid, prov['doctor'], 'acet', 'credentialer must be refused'), encounter=E[0] if E else None)),
            ('POST obs', 'POST', 'obs', {'person': pid, 'concept': '5089AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', 'obsDatetime': ts(now()), 'value': 70}),
            ('POST allergy', 'POST', f'patient/{pid}/allergy', {'allergen': {'allergenType': 'DRUG', 'codedAllergen': {'uuid': v.AMOX_CONCEPT}}}),
            ('POST patient edit', 'POST', f'person/{pid}', {'gender': 'F'}),
            ('POST visit', 'POST', 'visit', {'patient': pid, 'visitType': VTYPE(), 'location': LOC(), 'startDatetime': ts(now() - datetime.timedelta(minutes=5))}),
            ('POST pendingorder', 'POST', 'agenticmrs/pendingorder', {'uuid': str(uuid.uuid4()), 'cosigner': prov['doctor'], 'basket': bz}),
            ('POST orderack', 'POST', 'agenticmrs/orderack', {'order': o[1], 'scope': 'nurse', 'uuid': str(uuid.uuid4())}),
            ('POST ordertemplate', 'POST', 'ordertemplates/orderTemplate', {'name': 'ZZ V43 refused', 'description': 'x', 'concept': WBC, 'template': '{}'}),
            ('POST user', 'POST', 'user', {'username': 'zz-v43-refused', 'password': PW, 'roles': [], 'person': {'names': [{'givenName': 'Zz', 'familyName': 'Refused'}], 'gender': 'U'}}),
            ('POST provider', 'POST', 'provider', {'person': pid, 'identifier': 'ZZ-V43-REFUSED'}),
            ('POST systemsetting', 'POST', 'systemsetting', {'property': 'zz.v43.refused', 'value': 'x'}),
            ('POST role', 'POST', 'role', {'name': 'ZZ V43 refused', 'description': 'x'}),
            ('POST mar administration (encounter)', 'POST', 'encounter', {'patient': pid, 'encounterType': '5c0a1f57-0074-4a10-9a01-000000000001', 'visit': vis, 'location': LOC(), 'obs': []}),
            ('POST consult', 'POST', 'agenticmrs/consult', {'patient': pid, 'question': 'refused'}),
            ('POST visit note encounter', 'POST', 'encounter', {'patient': pid, 'encounterType': ET_NOTE, 'visit': vis, 'location': LOC(),
                                                              'obs': [{'concept': NOTE_TEXT, 'value': 'credentialer must be refused', 'person': pid}]}),
        ]
        for nm, m, u, b in writes:
            c, j = call(m, u, b, who=cr)
            R('0086', f'credentialer {nm} = 403', cr, c, c == 403, code_of(j) or (str(j)[:120] if c != 403 else ''))
        c, j = call('GET', f"agenticmrs/ordering/status", who=cr)
        R('0086', 'info: credentialer /ordering/status (no provider)', cr, c, c in (200,), (j or {}).get('state') if isinstance(j, dict) else j)
        # credential add / edit by the credentialer
        cu = str(uuid.uuid4())
        c, j = call('POST', 'agenticmrs/credentialing/credential', {'uuid': cu, 'provider': Z['provider'], 'type': 'bls', 'issuedOn': '2025-01-01', 'expiresOn': '2027-01-01', 'notes': WORDS}, who=cr)
        if c in (200, 201):
            reg.add('credential', cu)
        R('0086', 'credentialer adds a BLS credential = 201', cr, c, c == 201, code_of(j))
        c, j = call('POST', f'agenticmrs/credentialing/credential/{cu}', {'notes': WORDS + ' edited'}, who=cr)
        R('0086', 'credentialer edits it = 200', cr, c, c == 200, code_of(j))

        # ---------- TASK-0084 BUG-0386 (known): a name reused after retire ----------
        nm = f'ZZ V43 name clash {T} (synthetic)'
        body = {'name': nm, 'description': WORDS, 'concept': WBC, 'template': json.dumps({'type': 'agenticmrs/order/template/test/v1', 'agenticmrs': {'v': 1, 'kind': 'lab', 'urgency': 'ROUTINE', 'instructions': WORDS, 'replaces': None}})}
        c, j = call('POST', 'ordertemplates/orderTemplate', body, who='super_admin')
        t1 = (j or {}).get('uuid')
        if t1:
            reg.add('ordertemplate', t1)
        c2, j2 = call('POST', 'ordertemplates/orderTemplate', body, who='super_admin')
        if (j2 or {}).get('uuid'):
            reg.add('ordertemplate', j2['uuid'])
        R('0084', 'known BUG-0386: same name while active = 500 Duplicate entry (recorded, not re-filed)', 'super_admin', (c, c2), c == 201 and c2 >= 400, str((j2 or {}).get('error', {}).get('message', ''))[:160])
        c, _ = call('POST', 'ordertemplates/orderTemplate', dict(body, name=nm + ' x'), who='doctor')
        R('0084', 'doctor create = 403', 'doctor', c, c == 403)
        for who in ('nurse', 'clerk', 'persona-credentialer'):
            c, _ = call('POST', 'ordertemplates/orderTemplate', dict(body, name=nm + ' ' + who), who=who)
            R('0084', f'{who} create = 403', who, c, c == 403)
    finally:
        n = sum(r['pass'] for r in ROWS)
        print(f'RESULT {n}/{len(ROWS)}')
        out.write(json.dumps({'summary': 'v43-rest', 'pass': n, 'total': len(ROWS)}) + '\n')


# ------------------------------------------------------------------------------------------------ matrix (20 logins)
def matrix(tag, run):
    """verify40_data.rest with roles v13: persona-credentialer holds View + Manage Credentials."""
    src = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'verify40_data.py')).read()
    old = "allowed = {'super_admin', 'persona-clinicadmin', 'persona-sysadmin'}"
    assert old in src, 'verify40_data.rest changed'
    ns = dict(w.__dict__)
    exec(compile(src.split('def rest(tag, run):')[1].split('\ndef state(')[0].join(['def rest(tag, run):', '']).replace(
        old, "allowed = {'super_admin', 'persona-clinicadmin', 'persona-sysadmin', 'persona-credentialer'}"), 'verify43-rest', 'exec'), ns)
    ns['raw'] = v41.raw429
    w.raw = v41.raw429
    ns['rest'](tag, run)
    with open(os.path.join(run, 'results', 'v41-429.jsonl'), 'a') as f:
        for r in v41.LOG:
            f.write(json.dumps(r) + '\n')
        f.write(json.dumps({'summary': 'v43 matrix 429 retries', 'count': len(v41.LOG)}) + '\n')
    print('429 retries during the matrix:', len(v41.LOG))


# ------------------------------------------------------------------------------------------------ cleanup
def cleanup(run, only=()):
    for f in sorted(os.listdir(run)):
        if not (f.startswith('created-43-') and f.endswith('.json')):
            continue
        if only and f[len('created-43-'):-5] not in only:
            continue
        d = json.load(open(os.path.join(run, f)))
        print('---', f)
        for pu in d.get('pending', []):
            c, j = call('GET', f'agenticmrs/pendingorder/{pu}')
            if (j or {}).get('status') == 'PENDING':
                print('  withdraw pending', pu, call('POST', f'agenticmrs/pendingorder/{pu}/withdraw', {'reason': 'VERIFY43 cleanup'}, who='nurse')[0])
        for p in d.get('provider', []):  # leave every synthetic provider active + credentialed, then retire
            for path, b in (('ordering', {'privileges': 'credentialed', 'reason': 'VERIFY43 cleanup'}), ('reactivate', {'reason': 'VERIFY43 cleanup'})):
                call('POST', f'agenticmrs/credentialing/provider/{p}/{path}', b, who='super_admin')
        for who, a in d.get('ack', []):
            call('DELETE', f'agenticmrs/orderack/{a}?reason=VERIFY43%20cleanup', who=who)
        vis = d.get('visit', [])
        ids = lambda xs: ','.join("'%s'" % x for x in xs if all(ch in '0123456789abcdef-' for ch in x)) or "''"
        extra = [r[0] for r in v.sql(f"select e.uuid from encounter e join visit vv on vv.visit_id = e.visit_id where e.voided = 0 and vv.uuid in ({ids(vis)})")]
        for e in list(dict.fromkeys(d.get('encounter', []) + extra)):
            print('  encounter', e, call('DELETE', f'encounter/{e}?reason=VERIFY43%20cleanup')[0])
        for pid, a in d.get('allergy', []):
            print('  allergy', a, call('DELETE', f'patient/{pid}/allergy/{a}')[0])
        for vv in vis:
            print('  visit', vv, call('DELETE', f'visit/{vv}?reason=VERIFY43%20cleanup')[0])
        for c in d.get('credential', []):
            print('  credential', c, w.cred('DELETE', f'credential/{c}?reason=VERIFY43%20cleanup')[0])
        for t in d.get('ordertemplate', []):
            print('  template', t, call('DELETE', f'ordertemplates/orderTemplate/{t}?reason=VERIFY43%20cleanup', who='super_admin')[0])
        for p in d.get('provider', []):
            pidq = f"(select provider_id from provider where uuid = '{p}')"
            for table, kind in (('agenticmrs_credential_document', 'document'), ('agenticmrs_credential', 'credential'),
                                ('agenticmrs_credential_application', 'application'), ('agenticmrs_credential_reference', 'reference')):
                for (u,) in v.sql(f"select uuid from {table} where voided = 0 and provider_id = {pidq}"):
                    print('  ', kind, u, w.cred('DELETE', f'{kind}/{u}?reason=VERIFY43%20cleanup')[0])
            print('  provider', p, call('DELETE', f'provider/{p}?reason=VERIFY43%20cleanup')[0])
        for u in d.get('user', []):
            print('  user', u, call('DELETE', f'user/{u}?reason=VERIFY43%20cleanup')[0])
        for p in d.get('patient', []):
            print('  patient', p, call('DELETE', f'patient/{p}?reason=VERIFY43%20cleanup')[0])
        for p in d.get('person', []):
            print('  person', p, call('DELETE', f'person/{p}?reason=VERIFY43%20cleanup')[0])
        print('  left (encounters, visits, patients, providers, users, templates):', v.sql(
            f"select (select count(*) from encounter e join visit vv on vv.visit_id = e.visit_id where e.voided = 0 and vv.uuid in ({ids(vis)})),"
            f"(select count(*) from visit where voided = 0 and uuid in ({ids(vis)})),"
            f"(select count(*) from patient where voided = 0 and patient_id in (select person_id from person where uuid in ({ids(d.get('patient', []))}))),"
            f"(select count(*) from provider where retired = 0 and uuid in ({ids(d.get('provider', []))})),"
            f"(select count(*) from users where retired = 0 and uuid in ({ids(d.get('user', []))})),"
            f"(select count(*) from order_template where retired = 0 and uuid in ({ids(d.get('ordertemplate', []))}))"))


if __name__ == '__main__':
    a = sys.argv
    {'setup': lambda: setup(a[2], a[3]), 'rest43': lambda: rest43(a[2]), 'rest': lambda: matrix(a[2], a[3]), 'cleanup': lambda: cleanup(a[2], a[3:])}[a[1]]()
