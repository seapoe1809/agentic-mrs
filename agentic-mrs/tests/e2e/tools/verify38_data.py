#!/usr/bin/env python3
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""ui-tester VERIFY38 (BUG-0365 on episodes 1.7.10): a NEW drug order that names a stopped order of the same drug as
previousOrder must not inherit its doses or missed slots. REST probes, dev DB only, generated patients only ("Ivo Zzvk...").

  python3 -I tests/e2e/tools/verify38_data.py setup <tag> <run dir> [keys]  -> <run dir>/v33-<tag>.json, outpatient orders:
      nw  Acetaminophen every hour, 170 min ago      (late Given on the first slot, rest missed; Stop; NEW naming it)
      np  Paracetamol 500 mg every 4 h as needed, 60 min ago (Given 10 min ago; Stop; NEW naming it; the phone gives on B)
      rs  Acetaminophen every hour, 170 min ago      (REVISE twin of nw: carries)
      rp  Paracetamol as needed, 60 min ago          (REVISE twin of np: carries, Given after it = tooSoon)
  python3 -I tests/e2e/tools/verify38_data.py nw <tag> <run dir>
  python3 -I tests/e2e/tools/verify38_data.py np <tag> <run dir>
  python3 -I tests/e2e/tools/verify38_data.py rs <tag> <run dir>
  python3 -I tests/e2e/tools/verify38_data.py rp <tag> <run dir>
  python3 -I tests/e2e/tools/verify38_data.py label <run dir>  -> checks obs 118 takenForOrder on the L rows of results/v33.jsonl
Rows -> <run dir>/results/v38-rest.jsonl (flow, check, pass, detail).
"""
import datetime, json, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import verify32_data as v  # noqa: E402
import verify33_data as w  # noqa: E402
import verify35_data as x  # noqa: E402

OUTPATIENT = '44c3efb0-2583-4c80-a79e-1f756a03c0a1'
MAR_ET = '5c0a1f57-0074-4a10-9a01-000000000001'
C = '3a7d0174-0000-4000-8000-000000000'
PW = json.load(open(os.path.join(v.ROOT, 'tests', 'e2e', '.personas.local')))['password']
NURSE, DOCTOR = f'nurse:{PW}', f'doctor:{PW}'
hm = lambda s: s[11:16]
epoch = lambda s: datetime.datetime.fromisoformat(s.replace('Z', '+00:00').replace('+0000', '+00:00')).timestamp()


def rec(run, flow, check, ok, detail):
    os.makedirs(os.path.join(run, 'results'), exist_ok=True)
    row = {'ts': v.ts(v.now()), 'flow': flow, 'check': check, 'pass': bool(ok), 'detail': detail}
    open(os.path.join(run, 'results', 'v38-rest.jsonl'), 'a').write(json.dumps(row) + '\n')
    print(('PASS ' if ok else 'FAIL ') + flow + ': ' + check)
    if not ok:
        print('   ', json.dumps(detail)[:1200])


def load(tag, run):
    return json.load(open(os.path.join(run, f'v33-{tag}.json')))


def save(d, run):
    json.dump(d, open(os.path.join(run, f"v33-{d['tag']}.json"), 'w'), indent=1)


def setup(tag, run, keys='nw,np,rs,rp'):
    v.CARE_IN = v.CARE_OUT
    s = x.Set35(tag, run)
    adult = datetime.datetime(1981, 5, 4)
    for key, name, freq, ago, kind in (('nw', 'acet', v.Q1H, w.M(170), ''), ('np', 'para', v.Q4H, w.M(60), 'PRN'),
                                       ('rs', 'acet', v.Q1H, w.M(170), ''), ('rp', 'para', v.Q4H, w.M(60), 'PRN')):
        if key not in keys.split(','):
            continue
        s.patient(key, adult, 15)
        s.orders(key, s.t0 - ago, [(name, name, freq, kind)])
        s.d['patients'][key]['activated'] = v.ts(s.t0 - ago)
    s.save()
    print(tag, {k: p['name'] for k, p in s.d['patients'].items()})


def mar(p):
    frm = (v.now() - datetime.timedelta(hours=24)).strftime('%Y-%m-%dT%H:%M:%S.000%%2B0000')
    return v.must(*v.call('GET', f"agenticmrs/mar?patient={p['uuid']}&from={frm}", auth=NURSE), 'mar')


def brief(j):
    return [{'order': str(i.get('order'))[:8], 'dose': i.get('dose'), 'warnings': i.get('warnings'), 'prn': i.get('prn'),
             'records': [f"{r.get('outcome')} {str(r.get('order'))[:8]}{' E' if r.get('earlierOrder') else ''}" for r in i.get('records', [])],
             'slots': [f"{hm(s['scheduled'])} {s['status']}{' E' if s.get('earlierOrder') else ''} {str(s.get('order'))[:8]}"
                       for s in i.get('slots', []) if s['status'] != 'later']} for i in j.get('results', [])]


def provider():
    _, s = v.call('GET', 'session?v=custom:(currentProvider:(uuid))', auth=DOCTOR)
    return s['currentProvider']['uuid']


def drug_body(p, name, freq, prn, action, previous=None, dose=1):
    o = {'type': 'drugorder', 'action': action, 'patient': p['uuid'], 'careSetting': v.CARE_OUT, 'orderer': provider(),
         'drug': v.DRUGS[name], 'quantity': 10, 'quantityUnits': v.TABLET, 'numRefills': 0, 'urgency': 'ROUTINE',
         'dosingType': 'org.openmrs.SimpleDosingInstructions', 'dose': dose, 'doseUnits': v.TABLET, 'route': v.ORAL, 'frequency': freq,
         'asNeeded': prn, 'duration': 5, 'durationUnits': v.DAYS, 'instructions': 'VERIFY38 ui-tester (synthetic)'}
    if prn:
        o['asNeededCondition'] = 'pain'
    if previous:
        o['previousOrder'] = previous
    return o


def order_enc(d, p, orders, back=5):
    prov = orders[0]['orderer'] if orders else provider()
    c, j = v.call('POST', 'encounter', {'patient': p['uuid'], 'encounterType': v.ET_ORDER, 'visit': p['visit'], 'location': OUTPATIENT,
                                        'encounterDatetime': v.ts(v.now() - datetime.timedelta(seconds=back)), 'orders': orders,
                                        'encounterProviders': [{'provider': prov, 'encounterRole': v.ROLE_CLINICIAN}]}, auth=DOCTOR)
    if c in (200, 201):
        d['encounter'].append(j['uuid'])
    return c, j


def stop(d, run, flow, p, name):
    old = p['orders'][name]
    concept = v.sql(f"select c.uuid from drug d join concept c on c.concept_id = d.concept_id where d.uuid = '{v.DRUGS[name]}'")[0][0]
    o = {'type': 'drugorder', 'action': 'DISCONTINUE', 'previousOrder': old, 'patient': p['uuid'], 'careSetting': v.CARE_OUT,
         'orderer': provider(), 'concept': concept, 'drug': v.DRUGS[name], 'orderReasonNonCoded': 'VERIFY38 synthetic stop'}
    c, j = order_enc(d, p, [o], back=60)
    stopped = v.sql(f"select date_stopped is not null from orders where uuid = '{old}'")
    rec(run, flow, f'Stop the old order (DISCONTINUE): {c}, old order stopped', c == 201 and stopped and stopped[0][0] == '1', {'status': c, 'stopped': stopped, 'err': str(j)[:300] if c != 201 else ''})
    return c == 201


def new_naming(d, run, flow, p, name, freq, prn):
    """POST /order (stock REST) with action NEW + previousOrder = the stopped order, inside a fresh order encounter."""
    old = p['orders'][name]
    c0, e = order_enc(d, p, [], back=30)
    if c0 != 201:
        rec(run, flow, 'order encounter for POST /order', False, {'status': c0, 'err': str(e)[:300]})
        return None
    body = drug_body(p, name, freq, prn, 'NEW', old)
    body['encounter'] = e['uuid']
    c, j = v.call('POST', 'order', body, auth=DOCTOR)
    new = j.get('uuid') if c == 201 and isinstance(j, dict) else None
    via = 'POST /order'
    if not new:  # record the refusal, then try the encounter form (also stock REST)
        rec(run, flow, 'info: stock POST /order refused NEW + previousOrder', True, {'status': c, 'err': str(j)[:600]})
        c, j = order_enc(d, p, [body | {'encounter': None}])
        new = (j.get('orders') or [{}])[0].get('uuid') if c == 201 else None
        via = 'POST /encounter orders[]'
    row = v.sql(f"select o.order_action, p.uuid, o.date_activated from orders o left join orders p on p.order_id = o.previous_order_id where o.uuid = '{new}'") if new else []
    rec(run, flow, f'stock REST accepts a NEW order naming the stopped order as previousOrder ({via}): 201, order_action NEW, previous_order = old',
        bool(new) and row and row[0][0] == 'NEW' and row[0][1] == old, {'status': c, 'row': row, 'err': '' if new else str(j)[:600]})
    if new:
        p['orders']['new'] = new
        p['newAt'] = v.ts(v.now())
        d['order'].append(new)
        save(d, run)
    return new


def dose(p, order, sched=None, outcome='given', amount=1, at=None, reason=None):
    at = at or v.now()
    members = [{'concept': C + '101', 'value': C + ('011' if outcome == 'given' else '012')}]
    if sched:
        members.append({'concept': C + '106', 'value': sched})
    members.append({'concept': C + '103', 'value': amount} if outcome == 'given' else {'concept': C + '102', 'value': C + '027'})
    if reason:
        members.append({'concept': C + '109', 'value': reason})
    body = {'patient': p['uuid'], 'visit': p['visit'], 'location': OUTPATIENT, 'encounterType': MAR_ET, 'encounterDatetime': v.ts(at),
            'obs': [{'concept': C + '100', 'order': order, 'groupMembers': members}]}
    c, j = v.call('POST', 'encounter', body, auth=NURSE)
    err = (j or {}).get('error', {}) if isinstance(j, dict) else {}
    g = (err.get('globalErrors') or [{}])[0] if isinstance(err, dict) else {}
    return {'status': c, 'uuid': (j or {}).get('uuid') if isinstance(j, dict) else None, 'code': g.get('code') or err.get('code'),
            'message': (g.get('message') or err.get('message') or '')[:400]}


def stored(enc):
    j = v.must(*v.call('GET', f'encounter/{enc}?v=custom:(obs:(order:(uuid),concept:(uuid),groupMembers:(concept:(uuid),value)))'), 'stored')
    g = next((o for o in j['obs'] if o['concept']['uuid'] == C + '100'), j['obs'][0])
    m = {}
    for mm in g.get('groupMembers', []):
        val = mm['value']
        m[mm['concept']['uuid'][-3:]] = str(val.get('uuid') or val.get('display')).replace(C, '') if isinstance(val, dict) else val
    return {'order': (g.get('order') or {}).get('uuid'), 'm': m, 'flat': json.dumps(m)}


def item(j, order):
    return next((i for i in j.get('results', []) if i.get('order') == order), None)


def nw(tag, run, flow='NW', action='NEW'):
    """Scheduled: late Given on the first missed slot of A, the others missed; Stop A; NEW B naming A (or REVISE twin)."""
    d = load(tag, run)
    key = 'nw' if action == 'NEW' else 'rs'
    p = d['patients'][key]
    a = p['orders']['acet']
    j0 = mar(p)
    od = [s for s in (j0['results'][0]['slots'] if j0.get('results') else []) if s['status'] == 'overdue']
    rec(run, flow, 'precondition: >= 3 overdue slots on A', len(od) >= 3, brief(j0))
    if len(od) < 3:
        return
    g = od[0]
    gat = datetime.datetime.fromtimestamp(epoch(g['scheduled']) + 5 * 60, datetime.timezone.utc)
    r = dose(p, a, g['scheduled'], at=gat)
    rec(run, flow, f'late Given on A for {hm(g["scheduled"])} (at +5 min): 201', r['status'] == 201, r)
    missed = [s['scheduled'] for s in od[1:]]
    if action == 'NEW':
        if not stop(d, run, flow, p, 'acet'):
            return
        b = new_naming(d, run, flow, p, 'acet', v.Q1H, False)
    else:
        c, e = order_enc(d, p, [drug_body(p, 'acet', v.Q1H, False, 'REVISE', a)])
        b = (e.get('orders') or [{}])[0].get('uuid') if c == 201 else None
        rec(run, flow, 'REVISE B naming A (what the phone sends for Renew): 201', bool(b), {'status': c, 'err': '' if b else str(e)[:400]})
        if b:
            p['orders']['new'] = b
            d['order'].append(b)
            save(d, run)
    if not b:
        return
    j1 = mar(p)
    it = item(j1, b)
    allsl = [s for i in j1.get('results', []) for s in i.get('slots', [])]
    carried = [s for s in (it or {}).get('slots', []) if s.get('earlierOrder')]
    earlier_recs = [r for r in (it or {}).get('records', []) if r.get('earlierOrder') or r.get('order') == a]
    listed_missed = [s for s in allsl if s['scheduled'] in missed]
    if action == 'NEW':
        rec(run, flow, 'MAR: B is listed, A is not (stopped)', it is not None and item(j1, a) is None, brief(j1))
        rec(run, flow, 'MAR: B has no "earlier order" slot (earlierOrder true) and none of A\'s missed slots is listed', it is not None and not carried and not listed_missed,
            {'carried': carried, 'missedListed': [hm(s['scheduled']) for s in listed_missed], 'b': brief(j1)})
        rec(run, flow, 'MAR: B lists no record of A (A\'s Given is not B\'s)', it is not None and not earlier_recs, {'records': (it or {}).get('records')})
        early = [s for s in (it or {}).get('slots', []) if epoch(s['scheduled']) < epoch(p['newAt']) - 1800]
        rec(run, flow, 'MAR: no slot of B before B\'s start (beyond the 30 min window)', it is not None and not early, [hm(s['scheduled']) + ' ' + s['status'] for s in early])
        rec(run, flow, 'MAR: B warns SAME_DRUG_OTHER_ORDER (A\'s dose of the same drug within 24 h)', it is not None and 'SAME_DRUG_OTHER_ORDER' in (it.get('warnings') or []), {'warnings': (it or {}).get('warnings')})
        m = missed[-1]
        for shape, order in (('obs.order = B', b), ('obs.order = A (stopped)', a)):
            r = dose(p, order, m, 'not_given')
            rec(run, flow, f'late Not given for A\'s missed {hm(m)} slot ({shape}): refused 400', r['status'] == 400, r)
        dn = next((s for s in (it or {}).get('slots', []) if s['status'] == 'due_now' and not s.get('earlierOrder')), None)
        if dn:
            r = dose(p, b, dn['scheduled'])
            st = stored(r['uuid']) if r['status'] == 201 else None
            rec(run, flow, f'Given on B\'s own {hm(dn["scheduled"])} slot: 201 on B, warning SAME_DRUG_OTHER_ORDER, no SLOT_OF_RENEWED_ORDER / SLOT_OPEN_AT_RENEWAL',
                r['status'] == 201 and st and st['order'] == b and 'SAME_DRUG_OTHER_ORDER' in st['flat'] and 'SLOT_OF_RENEWED_ORDER' not in st['flat'] and 'SLOT_OPEN_AT_RENEWAL' not in st['flat'], {'save': r, 'st': st})
        else:
            rec(run, flow, 'info: B has no due-now slot right now (Given on B not tried)', True, brief(j1))
    else:
        rec(run, flow, 'REVISE twin: A\'s missed slots are carried onto B (earlierOrder, order = A)', it is not None and len(carried) >= len(missed) - 1 and all(s['order'] == a for s in carried), {'carried': [hm(s['scheduled']) for s in carried], 'missed': [hm(s) for s in missed], 'b': brief(j1)})
        gs = [s for s in allsl if s['scheduled'] == g['scheduled']]
        gr = [r for r in (it or {}).get('records', []) if r.get('earlierOrder') and r.get('order') == a and r.get('outcome') == 'given']
        rec(run, flow, f'REVISE twin: A\'s Given ({hm(g["scheduled"])}) is carried as an earlier-order record on B, and its slot is not offered again', len(gr) == 1 and not [s for s in gs if s['status'] != 'given'],
            {'records': (it or {}).get('records'), 'slots': [hm(s['scheduled']) + ' ' + s['status'] for s in gs]})
        r = dose(p, b, g['scheduled'])
        rec(run, flow, f'REVISE twin: a 2nd Given for {hm(g["scheduled"])} on B: refused 400', r['status'] == 400, r)
    p['bAt'] = v.ts(v.now())
    save(d, run)


def np_(tag, run, flow='NP', action='NEW'):
    d = load(tag, run)
    key = 'np' if action == 'NEW' else 'rp'
    p = d['patients'][key]
    a = p['orders']['para']
    r = dose(p, a, at=v.now() - datetime.timedelta(minutes=10), reason='Pain 5/10 (synthetic)')
    rec(run, flow, 'as-needed Given on A 10 min ago: 201', r['status'] == 201, r)
    j0 = mar(p)
    i0 = item(j0, a)
    rec(run, flow, 'precondition: A counts it (givenLast24h 1, nextAllowedAt set)', i0 and (i0.get('prn') or {}).get('givenLast24h') == 1 and (i0.get('prn') or {}).get('nextAllowedAt'), {'prn': (i0 or {}).get('prn')})
    if action == 'NEW':
        if not stop(d, run, flow, p, 'para'):
            return
        b = new_naming(d, run, flow, p, 'para', v.Q4H, True)
    else:
        c, e = order_enc(d, p, [drug_body(p, 'para', v.Q4H, True, 'REVISE', a)])
        b = (e.get('orders') or [{}])[0].get('uuid') if c == 201 else None
        rec(run, flow, 'REVISE B naming A (phone Renew): 201', bool(b), {'status': c, 'err': '' if b else str(e)[:400]})
        if b:
            p['orders']['new'] = b
            d['order'].append(b)
            save(d, run)
    if not b:
        return
    j1 = mar(p)
    it = item(j1, b)
    prn = (it or {}).get('prn') or {}
    recs = (it or {}).get('records', [])
    if action == 'NEW':
        rec(run, flow, 'MAR: B as needed: givenLast24h 0, no prn.last, no nextAllowedAt, not limitReached',
            it is not None and prn.get('givenLast24h') == 0 and prn.get('last') is None and not prn.get('nextAllowedAt') and not prn.get('limitReached'), {'prn': prn})
        rec(run, flow, 'MAR: B lists no "earlier order" record (A\'s dose not carried)', it is not None and not any(r.get('earlierOrder') or r.get('order') == a for r in recs), {'records': recs})
        rec(run, flow, 'MAR: B warns SAME_DRUG_OTHER_ORDER (the Check other order badge)', it is not None and 'SAME_DRUG_OTHER_ORDER' in (it.get('warnings') or []), {'warnings': (it or {}).get('warnings')})
        # the phone gives on B (verify38-bugs.spec.ts N38); REST Given on the twin patient happens there too
    else:
        rec(run, flow, 'REVISE twin: B carries A\'s dose (givenLast24h 1, prn.last on A / earlierOrder, nextAllowedAt set)',
            it is not None and prn.get('givenLast24h') == 1 and (prn.get('last') or {}).get('order') == a and prn.get('nextAllowedAt'), {'prn': prn, 'records': recs})
        r = dose(p, b, reason='Pain 6/10 (synthetic)')
        rec(run, flow, 'REVISE twin: a Given on B now = 400 tooSoon (too soon after the renewal), words name the earlier order',
            r['status'] == 400 and 'tooSoon' in str(r['code']) and 'earlier order' in r['message'], r)
    save(d, run)


def label(run):
    """L rows of verify36-bugs.spec.ts: obs 118 JSON carries takenForOrder = the order the photo was sent / token bound for."""
    rows = [json.loads(l) for l in open(os.path.join(run, 'results', 'v33.jsonl'))]
    for cfg in sorted({r.get('cfg') for r in rows if r.get('flow') == 'L'}):
        sent = next((r for r in rows if r.get('flow') == 'L' and r.get('cfg') == cfg and r['check'].startswith('photo sent')), None)
        saved = next((r for r in rows if r.get('flow') == 'L' and r.get('cfg') == cfg and r['check'].startswith('saved:')), None)
        if not sent or not saved:
            rec(run, 'LBL', f'{cfg}: L rows present', False, {'sent': bool(sent), 'saved': bool(saved)})
            continue
        ml = (sent['detail'].get('ml') or [{}])[-1]
        st = saved['detail'].get('st') or {}
        raw = (st.get('m') or {}).get('118')
        try:
            lab = json.loads(raw) if isinstance(raw, str) else raw
        except ValueError:
            lab = None
        keys = list(lab.keys()) if isinstance(lab, dict) else []
        ok = isinstance(lab, dict) and lab.get('takenForOrder') == ml.get('tokOrder') == ml.get('qOrder') and lab.get('takenForOrder') == st.get('order')
        rec(run, 'LBL', f'{cfg}: obs 118 takenForOrder = the order the photo was taken for (token order = ?order = obs.order, the earlier order)', ok,
            {'takenForOrder': (lab or {}).get('takenForOrder') if isinstance(lab, dict) else None, 'tokOrder': ml.get('tokOrder'), 'qOrder': ml.get('qOrder'), 'obsOrder': st.get('order'), 'keys': keys})
        rec(run, 'LBL', f'{cfg}: obs 118 keys sorted, no token stored', isinstance(lab, dict) and keys == sorted(keys) and 'token' not in keys,
            {'keys': keys, 'raw': str(raw)[:400]})


if __name__ == '__main__':
    a = sys.argv
    {'setup': lambda: setup(a[2], a[3], *a[4:5]), 'nw': lambda: nw(a[2], a[3]), 'rs': lambda: nw(a[2], a[3], 'RS', 'REVISE'),
     'np': lambda: np_(a[2], a[3]), 'rp': lambda: np_(a[2], a[3], 'RP', 'REVISE'), 'label': lambda: label(a[2])}[a[1]]()
