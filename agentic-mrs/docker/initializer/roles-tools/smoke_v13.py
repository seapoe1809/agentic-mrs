# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""SEC-1531 live smoke on episodes 1.7.5 (MarFlushGuard): checks 1-10, 13 and the API part of 14 of
harness/board/SEC-REVIEW-2026-12-22.md. Generated patients only.

usage: python3 smoke_v13.py <persona password file (.personas.local)> <results.jsonl>

Uses the helpers and patient pick of smoke_v12.py (everything above its 'try:'). Every refusal row compares full DB rows
(encounter, obs, encounter_provider of the dose, the note, order and record counts) before and after, and needs the
expected status AND the guard's own error; a 403 never passes. "control" rows send the same request at an ordinary
record, to show that the login and the request shape do reach the write. Cleanup as smoke_v12, always.
"""
import os, sys, threading

_here = os.path.dirname(os.path.abspath(__file__))
_src = open(os.path.join(_here, 'smoke_v12.py')).read()
exec(compile(_src.split('\ntry:\n')[0], os.path.join(_here, 'smoke_v12.py'), 'exec'))
TAG = 'SEC-1531 smoke_v13 (synthetic)'
FHIR = BASE + 'ws/fhir2/R4/'
H = lambda n: datetime.timedelta(hours=n)
MIN = lambda n: datetime.timedelta(minutes=n)


def table(name, where):
    return sorted(map(tuple, sql(f'select * from {name} where {where}')))


class Snap:
    """Full rows of encounter e, followed by primary key, so a row moved to another encounter still shows."""
    def __init__(self, e):
        self.e = f"(select encounter_id from encounter where uuid = '{e}')"
        self.o = [r[0] for r in sql(f'select obs_id from obs where encounter_id = {self.e}')] or ['0']
        self.p = [r[0] for r in sql(f'select encounter_provider_id from encounter_provider where encounter_id = {self.e}')] or ['0']
        self.first = self.read()
        assert self.first[0] and (self.o != ['0'] or self.p != ['0']), 'empty snapshot'

    def read(self):
        return (table('encounter', f'encounter_id = {self.e}'),
                table('obs', f"encounter_id = {self.e} or obs_id in ({','.join(self.o)})"),
                table('encounter_provider', f"encounter_id = {self.e} or encounter_provider_id in ({','.join(self.p)})"))

    def diff(self):
        n = self.read()
        return [t for t, a, b in zip(('encounter', 'obs', 'encounter_provider'), self.first, n) if a != b]


def counts(p):
    """Orders, encounters, obs of the patient (voided or not)."""
    pid = f"(select person_id from person where uuid = '{p}')"
    return sql(f'select (select count(*) from orders where patient_id = {pid}), (select count(*) from encounter where patient_id = {pid}), '
               f'(select count(*) from obs where person_id = {pid})')[0]


def text(d):
    return json.dumps(d)[:4000] if d is not None else ''


def refused(who, area, step, method, url, body, statuses, base=REST):
    n0, s0 = counts(PAT), [(k, s.read()) for k, s in SNAPS.items()]
    c, d = call(method, url, body, auth=A(who), base=base)
    n1 = counts(PAT)
    changed = [k for k, r in s0 if SNAPS[k].read() != r]
    guard = 'dose record' in text(d).lower() or 'agenticmrs.mar' in text(d)
    print('      answer:', c, text(d)[:330])
    rec(who, area, step, c, statuses, d, (not changed and n0 == n1 and guard, f'rows changed={changed} counts {n0}->{n1} guard error={guard}'))
    return c, d


def order_row(u):
    return sql(f"select order_action, voided, date_stopped is not null, (select uuid from encounter e where e.encounter_id = o.encounter_id) from orders o where uuid = '{u}'")[0]


def test_order(**extra):
    return {'type': 'testorder', 'action': 'NEW', 'patient': PAT, 'careSetting': CARE_OUT, 'orderer': PROV['doctor'], 'concept': C_OTHER,
            'urgency': 'ROUTINE', 'instructions': f'probe ({TAG})', **extra}


def fhir_enc(etype, when, uid=None):
    e = {'resourceType': 'Encounter', 'status': 'unknown', 'class': {'system': 'http://terminology.hl7.org/CodeSystem/v3-ActCode', 'code': 'AMB'},
         'type': [{'coding': [{'system': 'http://fhir.openmrs.org/code-system/encounter-type', 'code': etype}]}],
         'subject': {'reference': f'Patient/{PAT}'}, 'participant': [{'individual': {'reference': f"Practitioner/{PROV['doctor']}"}}],
         'period': {'start': when.strftime('%Y-%m-%dT%H:%M:%S+00:00')}, 'location': [{'location': {'reference': f'Location/{LOCATION}'}}],
         'partOf': {'reference': f'Encounter/{VIS}'}}
    return dict(e, id=uid) if uid else e


def note(login, words):
    c, e = encounter(PAT, VIS, ET_NOTE, now() - MIN(3), obs=[{'concept': TEXT_CONCEPT, 'value': f'{words} ({TAG})'}],
                     providers=[{'provider': PROV[login], 'encounterRole': ROLE_CLINICIAN}], auth=A(login))
    if c != 201:
        raise SystemExit(f'note failed {c} {short(e)}')
    return e['uuid']


SNAPS = {}
NEW_ENC = []
try:
    VIS = visit_for(PAT, T_VISIT)
    O, orders = {}, []
    for k in ('acet', 'met', 'aml', 'lis', 'pred'):
        O[k], o = drug_order(k, PAT, Q1H, words=f'every hour, {k}'); orders.append(o)
    c, e = encounter(PAT, VIS, ET_ORDER, T_ORDER, orders=orders)
    if c != 201:
        raise SystemExit(f'order encounter failed {c} {short(e)}')
    OENC = e['uuid']
    FROM, TO = T0 - H(3), T0 + H(3)
    c, Du = due('nurse', PAT, FROM, TO)
    c, d, D = dose('nurse', PAT, VIS, O['acet'], now() - MIN(1), given(slot(Du, O['acet'], 'now')))
    rec('nurse', 'setup', 'fresh dose D (ACET) = 201', c, 201, d)
    if c != 201:
        raise SystemExit('no dose D')
    N = note('nurse', 'Visit Note N')
    NC = note('nurse', 'Visit Note NC for the control rows')
    SNAPS.update(D=Snap(D), N=Snap(N))
    outcome = sql(f"select o.uuid from obs o join concept c on c.concept_id = o.concept_id where c.uuid = '{P}101' and o.encounter_id = {SNAPS['D'].e}")[0][0]
    prow = sql(f"select uuid from encounter_provider where encounter_id = {SNAPS['D'].e}")[0][0]
    early = ts(now() - H(3))

    # ---- 1-4 clerk through POST /visit/V
    v = lambda enc: ('POST', f'visit/{VIS}', {'encounters': [enc]})
    before = sql(f"select encounter_datetime from encounter where uuid = '{NC}'")
    c, d = call(*v({'uuid': NC, 'encounterDatetime': ts(now() - H(2))}), auth=A('clerk'))
    after = sql(f"select encounter_datetime from encounter where uuid = '{NC}'")
    print(f'control clerk: the same request re-dating an ordinary note -> {c}, row changed: {before != after} (SEC-1484, known open)')
    rec('clerk', 'control', 'POST /visit/V reaches the write for this login (ordinary note NC)', c, 200, d)
    refused('clerk', '1', 'visit: re-date D = 400', *v({'uuid': D, 'encounterDatetime': early}), 400)
    refused('clerk', '2a', 'visit: retype D to Visit Note = 400', *v({'uuid': D, 'encounterType': ET_NOTE}), 400)
    # 2b as written in the review has no void reason: core's RequireVoidReason handler answers 500 before the flush guard
    # runs (seen 2026-12-22), so it proves only that nothing is stored. 2c sends a reason and must get the guard's 400.
    s0 = SNAPS['D'].read()
    c, d = call(*v({'uuid': D, 'voided': True}), auth=A('clerk'))
    rec('clerk', '2b', 'visit: void D without a reason = refused by core (500) or the guard (400), D unchanged', c, (400, 500), d,
        (SNAPS['D'].read() == s0 and (c == 400 or 'void reason is required' in text(d)), f"changed {SNAPS['D'].diff()} {text(d)[:200]}"))
    refused('clerk', '2c', 'visit: void D with a void reason = 400 from the guard', *v({'uuid': D, 'voided': True, 'voidReason': 'smoke'}), 400)
    refused('clerk', '3', 'visit: Outcome obs of D moved into N, voided = 400', *v({'uuid': N, 'obs': [{'uuid': outcome, 'voided': True}]}), 400)
    refused('clerk', '4', 'visit: provider row of D moved to N = 400', *v({'uuid': N, 'encounterProviders': [{'uuid': prow, 'encounter': N}]}), 400)

    # ---- 5, 13 doctor through POST /order
    c, d = call('POST', 'order', test_order(encounter=NC), auth=A('doctor'))
    rec('doctor', 'control', 'POST /order with the same test order on the ordinary note NC = 201', c, 201, d)
    if c == 201:
        created['order'].append(d['uuid'])
        call('DELETE', f"order/{d['uuid']}?reason=smoke")  # one active test order per concept
    refused('doctor', '5', 'order: nested encounter re-dates D = 400, no new order', 'POST', 'order', test_order(encounter={'uuid': D, 'encounterDatetime': early}), 400)
    refused('doctor', '13', 'order: test order placed on D = 400, no new order', 'POST', 'order', test_order(encounter=D), 400)

    # ---- 6 doctor through FHIR
    err = tuple(x for x in range(400, 600) if x not in (401, 403, 404, 405, 415))
    c, d = call('POST', 'Encounter', fhir_enc(ET_NOTE, now() - MIN(5)), auth=A('doctor'), base=FHIR)
    fid = d.get('id') if isinstance(d, dict) else None
    if c in (200, 201) and fid:
        created['encounter'].append(fid)
    rec('doctor', 'control', 'FHIR POST /Encounter of an ordinary Visit Note', c, (200, 201), {'uuid': fid} if fid else d)
    if fid:
        c, d = call('PUT', f'Encounter/{fid}', fhir_enc(ET_NOTE, now() - H(2), fid), auth=A('doctor'), base=FHIR)
        rec('doctor', 'control', 'FHIR PUT re-dates that ordinary Visit Note', c, 200, {'uuid': fid} if c == 200 else d)
        fo = lambda enc: {'resourceType': 'Observation', 'status': 'final', 'code': {'coding': [{'code': TEXT_CONCEPT}]}, 'subject': {'reference': f'Patient/{PAT}'},
                          'encounter': {'reference': f'Encounter/{enc}'}, 'effectiveDateTime': now().strftime('%Y-%m-%dT%H:%M:%S+00:00'), 'valueString': f'probe ({TAG})'}
        c, d = call('POST', 'Observation', fo(fid), auth=A('doctor'), base=FHIR)
        rec('doctor', 'control', 'FHIR POST /Observation into that ordinary note', c, (200, 201), {'uuid': d.get('id')} if c in (200, 201) else d)
        refused('doctor', '6a', 'FHIR POST /Encounter of the dose type = error, no new row', 'POST', 'Encounter', fhir_enc(ET_MAR, now() - MIN(5)), err, FHIR)
        refused('doctor', '6b', 'FHIR PUT /Encounter/D re-dated = error', 'PUT', f'Encounter/{D}', fhir_enc(ET_MAR, now() - H(3), D), err, FHIR)
        refused('doctor', '6c', 'FHIR POST /Observation into D = error, no new row', 'POST', 'Observation', fo(D), err, FHIR)

    # ---- 7 the due list still reads given
    sd = slot(Du, O['acet'], 'now')
    c, Dn = due('nurse', PAT, FROM, TO)
    r = next((x for x in (Dn or {}).get('results') or [] if x.get('order') == O['acet']), {})
    s = next((x for x in r.get('slots') or [] if x.get('scheduled') == sd), {})
    print('      slot:', json.dumps(s)[:400])
    rec('nurse', '7', 'GET /mar: the slot of D still reads given', c, 200, Dn, (D in json.dumps(s.get('record') or {}) and SNAPS['D'].diff() == [], f"slot {json.dumps(s)[:160]} changed {SNAPS['D'].diff()}"))

    # ---- 8 two Givens at the same moment
    sm, res = slot(Dn, O['met'], 'now'), [None, None]
    gate = threading.Barrier(2)
    def give(i):
        gate.wait(); res[i] = dose('nurse', PAT, VIS, O['met'], now(), given(sm))
    th = [threading.Thread(target=give, args=(i,)) for i in (0, 1)]
    [t.start() for t in th]; [t.join() for t in th]
    cs = sorted(x[0] for x in res)
    bad = next((x[1] for x in res if x[0] != 201), None)
    n = sql(f"select count(distinct e.encounter_id) from encounter e join obs o on o.encounter_id = e.encounter_id join orders r on r.order_id = o.order_id where r.uuid = '{O['met']}' and e.voided = 0 and o.voided = 0")[0][0]
    rec('nurse', '8', 'two Givens for one slot at once = one 201 + one 400 duplicate, one stored dose', cs[1], 400, bad,
        (cs == [201, 400] and n == '1', f'statuses {cs} stored {n}'), want_code='agenticmrs.mar.duplicate')

    # ---- 9 ordinary work
    for who, k in (('nurse', 'aml'), ('doctor', 'lis')):
        c, d, x = dose(who, PAT, VIS, O[k], now(), given(slot(Dn, O[k], 'now')))
        rec(who, '9', f'{who} records a dose = 201', c, 201, d)
        c, d = call('DELETE', f'encounter/{x}?reason=Entered%20in%20error%20(smoke)', auth=A(who))
        z = sql(f"select e.voided, (select count(*) from obs where encounter_id = e.encounter_id and voided = 0) from encounter e where uuid = '{x}'")
        rec(who, '9', f'{who} marks the own dose entered in error = 204, dose and obs voided', c, (200, 204), d, (z == [['1', '0']], f'{z}'))
    for who in ('nurse', 'doctor'):
        x = note(who, 'edit probe')
        ob = sql(f"select o.uuid from obs o join encounter e on e.encounter_id = o.encounter_id where e.uuid = '{x}'")[0][0]
        c, d = call('POST', f'encounter/{x}', {'obs': [{'uuid': ob, 'value': f'edited ({TAG})'}]}, auth=A(who))
        z = sql(f"select o.voided, left(o.value_text, 6) from obs o join encounter e on e.encounter_id = o.encounter_id where e.uuid = '{x}' order by o.obs_id")
        rec(who, '9', f'{who} edits the text of a note = 200, stored', c, 200, d, (['0', 'edited'] in z and len(z) == 2 and z[0][0] == '1', f'{z}'))

    # ---- 14 orders (API part)
    def sign(step, area_orders, before=None):
        """The phone: a new Order encounter with one order."""
        c, e = encounter(PAT, VIS, ET_ORDER, now(), orders=area_orders, auth=A('doctor'))
        u = ((e or {}).get('orders') or [{}])[0].get('uuid') if c == 201 else None
        if u:
            created['order'].append(u)
        return c, e, u
    act = lambda o, **x: dict({k: w for k, w in o.items() if k not in ('uuid', 'dateActivated')}, **x)
    _, base_new = drug_order('mtz', PAT, Q1H, words='new medicine')
    c, e, m1 = sign('new', [act(base_new)])
    rec('doctor', '14', 'phone: sign a new medicine order = 201, active', c, 201, e, (bool(m1) and order_row(m1)[:3] == ['NEW', '0', '0'], f'{m1 and order_row(m1)}'))
    c, e, m2 = sign('renew', [act(base_new, action='REVISE', previousOrder=m1)])
    rec('doctor', '14', 'phone: renew it (REVISE) = 201, old one stopped', c, 201, e, (bool(m2) and order_row(m2)[:3] == ['REVISE', '0', '0'] and order_row(m1)[2] == '1', 'state'))
    conc = lambda u: sql(f"select c.uuid from orders o join concept c on c.concept_id = o.concept_id where o.uuid = '{u}'")[0][0]
    stop = lambda u, k: {'type': 'drugorder', 'action': 'DISCONTINUE', 'previousOrder': u, 'drug': DRUGS[k], 'concept': conc(u), 'patient': PAT,
                         'careSetting': CARE_IN, 'orderer': PROV['doctor'], 'orderReasonNonCoded': f'smoke stop ({TAG})'}
    c, e, x = sign('stop', [stop(O['acet'], 'acet')])
    rec('doctor', '14', 'phone: stop ACET, which has dose D = 201, stopped, D unchanged', c, 201, e,
        (order_row(O['acet'])[2] == '1' and SNAPS['D'].diff() == [], f"{order_row(O['acet'])} D changed {SNAPS['D'].diff()}"))
    # full system: the order basket posts into an existing Order encounter of today
    ce, today = encounter(PAT, VIS, ET_ORDER, now(), auth=A('doctor'))
    rec('doctor', '14', "full system: today's Order encounter = 201", ce, 201, today)
    T = today['uuid']
    def basket(step, body, check):
        c, d = call('POST', 'order', dict(body, encounter=T), auth=A('doctor'))
        if c == 201:
            created['order'].append(d['uuid'])
        rec('doctor', '14', step, c, 201, d, (c == 201 and check(d['uuid']), 'order state'))
        return d['uuid'] if c == 201 else None
    _, b2 = drug_order('acet5', PAT, Q1H, words='basket')
    b1 = basket('full system: new medicine through POST /order = 201, active', act(b2), lambda u: order_row(u) == ['NEW', '0', '0', T])
    basket('full system: renew it (REVISE) = 201, old one stopped', act(b2, action='REVISE', previousOrder=b1), lambda u: order_row(u) == ['REVISE', '0', '0', T] and order_row(b1)[2] == '1')
    metdoses = [Snap(q[2]) for q in res if q[0] == 201]
    basket('full system: stop MET, which has a dose = 201, stopped, dose unchanged', stop(O['met'], 'met'),
           lambda u: order_row(O['met'])[2] == '1' and len(metdoses) == 1 and metdoses[0].diff() == [])

    # ---- 10 the clerk ends the visit
    c, d = call('POST', f'visit/{VIS}', {'stopDatetime': ts(now())}, auth=A('clerk'))
    st = sql(f"select date_stopped is not null from visit where uuid = '{VIS}'")
    rec('clerk', '10', 'clerk ends visit V = 200, stopped, D unchanged', c, 200, d, (st == [['1']] and SNAPS['D'].diff() == [], f"{st} D changed {SNAPS['D'].diff()}"))
    rec('admin', 'final', 'D and N rows identical to the first snapshot', 200, 200, None, (SNAPS['D'].diff() == [] and SNAPS['N'].diff() == [], f"D {SNAPS['D'].diff()} N {SNAPS['N'].diff()}"))
finally:
    left = cleanup()
    rest = sql(f"select (select count(*) from orders o join person p on p.person_id = o.patient_id where p.uuid = '{PAT}' and o.voided = 0 and o.date_created >= '{T0:%Y-%m-%d %H:%M:%S}'), "
               f"(select count(*) from encounter e join person p on p.person_id = e.patient_id where p.uuid = '{PAT}' and e.voided = 0 and e.date_created >= '{T0:%Y-%m-%d %H:%M:%S}'), "
               f"(select count(*) from obs o join person p on p.person_id = o.person_id where p.uuid = '{PAT}' and o.voided = 0 and o.date_created >= '{T0:%Y-%m-%d %H:%M:%S}')")[0]
    print('  live rows made in this run (orders, encounters, obs):', rest)
clean = left == ['0', '0', '0', '0'] and rest == ['0', '0', '0']
print(f"RESULT {'OK' if ok and clean else 'FAIL'} {sum(r['pass'] for r in results)}/{len(results)}, cleanup {'clean' if clean else (left, rest)}")
sys.exit(0 if ok and clean else 1)
