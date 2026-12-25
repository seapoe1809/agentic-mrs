#!/usr/bin/env python3
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""ui-tester VERIFY37 (BUG-0364 on episodes 1.7.9): REST probes of the "slot still open at the renewal" rule, dev DB only,
generated patients only ("Ivo Zzvk...", outpatient, Acetaminophen every hour, 170 min old).

  python3 -I tests/e2e/tools/verify37_data.py setup <tag> <run dir> <key,key,...>  -> <run dir>/v33-<tag>.json (one patient per key)
  python3 -I tests/e2e/tools/verify37_data.py gb <tag> <run dir>   given before: Given on the open slot on the old order, then Renew;
                                                                  slot reads given once, a 2nd Given / Not given is refused
  python3 -I tests/e2e/tools/verify37_data.py fq <tag> <run dir>   frequency change every hour -> every 3 h: old open slot not listed,
                                                                  a dose for it is refused with the "Refresh the list" words
  python3 -I tests/e2e/tools/verify37_data.py bf <tag> <run dir>   renew just before the dose time: own slot, due now, on-time Given on the new order
  python3 -I tests/e2e/tools/verify37_data.py af <tag> <run dir>   the same with the renewal just after the dose time (REST twin of the phone run)
Rows -> <run dir>/results/v37-rest.jsonl (flow, check, pass, detail).
"""
import datetime, json, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import verify32_data as v  # noqa: E402
import verify33_data as w  # noqa: E402
import verify35_data as x  # noqa: E402

OUTPATIENT = '44c3efb0-2583-4c80-a79e-1f756a03c0a1'
MAR_ET = '5c0a1f57-0074-4a10-9a01-000000000001'
C = '3a7d0174-0000-4000-8000-000000000'
Q3H = '336ebdb5-e985-47cf-8mc2-4e8b2ffe0a83'
PW = json.load(open(os.path.join(v.ROOT, 'tests', 'e2e', '.personas.local')))['password']
NURSE, DOCTOR = f'nurse:{PW}', f'doctor:{PW}'
hm = lambda s: s[11:16]
epoch = lambda s: datetime.datetime.fromisoformat(s.replace('Z', '+00:00').replace('+0000', '+00:00')).timestamp()


def rec(run, flow, check, ok, detail):
    os.makedirs(os.path.join(run, 'results'), exist_ok=True)
    row = {'ts': v.ts(v.now()), 'flow': flow, 'check': check, 'pass': bool(ok), 'detail': detail}
    open(os.path.join(run, 'results', 'v37-rest.jsonl'), 'a').write(json.dumps(row) + '\n')
    print(('PASS ' if ok else 'FAIL ') + flow + ': ' + check)
    if not ok:
        print('   ', json.dumps(detail)[:900])


def load(tag, run):
    return json.load(open(os.path.join(run, f'v33-{tag}.json')))


def setup(tag, run, keys):
    v.CARE_IN = v.CARE_OUT
    s = x.Set35(tag, run)
    for key in keys.split(','):
        s.patient(key, datetime.datetime(1981, 5, 4), 15)
        s.orders(key, s.t0 - w.M(170), [('acet', 'acet', v.Q1H, '')])
    s.save()
    print(tag, {k: p['name'] for k, p in s.d['patients'].items()})


def mar(p):
    frm = (v.now() - datetime.timedelta(hours=24)).strftime('%Y-%m-%dT%H:%M:%S.000%%2B0000')
    return v.must(*v.call('GET', f"agenticmrs/mar?patient={p['uuid']}&from={frm}", auth=NURSE), 'mar')


def brief(j):
    return [{'order': str(i.get('order'))[:8], 'dose': i.get('dose'), 'slots': [f"{hm(s['scheduled'])} {s['status']}{' E' if s.get('earlierOrder') else ''} {str(s.get('order'))[:8]} d{s.get('dose')}"
                                                                          for s in i.get('slots', []) if s['status'] != 'later']} for i in j.get('results', [])]


def open_slot(j):
    """The slot that is due now (its window open) on the first item."""
    for i in j.get('results', []):
        for s in i.get('slots', []):
            if s['status'] == 'due_now':
                return i, s
    return None, None


def revise(d, key, dose=1, freq=v.Q1H):
    p = d['patients'][key]
    old = p['orders'].get('new') or p['orders']['acet']
    o = {'type': 'drugorder', 'action': 'REVISE', 'previousOrder': old, 'patient': p['uuid'], 'careSetting': v.CARE_OUT, 'orderer': None,
         'drug': v.DRUGS['acet'], 'quantity': 10, 'quantityUnits': v.TABLET, 'numRefills': 0, 'urgency': 'ROUTINE',
         'dosingType': 'org.openmrs.SimpleDosingInstructions', 'dose': dose, 'doseUnits': v.TABLET, 'route': v.ORAL, 'frequency': freq,
         'asNeeded': False, 'duration': 5, 'durationUnits': v.DAYS, 'instructions': 'VERIFY37 ui-tester (synthetic)'}
    _, s = v.call('GET', 'session?v=custom:(currentProvider:(uuid))', auth=DOCTOR)
    o['orderer'] = s['currentProvider']['uuid']
    e = v.must(*v.call('POST', 'encounter', {'patient': p['uuid'], 'encounterType': v.ET_ORDER, 'visit': p['visit'], 'location': OUTPATIENT,
                                            'encounterDatetime': v.ts(v.now() - datetime.timedelta(seconds=5)), 'orders': [o],
                                            'encounterProviders': [{'provider': o['orderer'], 'encounterRole': v.ROLE_CLINICIAN}]}, auth=DOCTOR), 'revise')
    new = e['orders'][0]['uuid'] if e.get('orders') else v.sql(f"select o.uuid from orders o join orders p on p.order_id = o.previous_order_id where p.uuid = '{old}'")[0][0]
    p['orders']['new'] = new
    p['revisedAt'] = v.ts(v.now())
    d.setdefault('order', []).append(new)
    return new


def dose(p, order, sched, outcome='given', amount=1, at=None):
    at = at or v.now()
    members = [{'concept': C + '101', 'value': C + ('011' if outcome == 'given' else '012')}, {'concept': C + '106', 'value': sched}]
    members.append({'concept': C + '103', 'value': amount} if outcome == 'given' else {'concept': C + '102', 'value': C + '027'})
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


def save(d, run):
    json.dump(d, open(os.path.join(run, f"v33-{d['tag']}.json"), 'w'), indent=1)


def renew_given_now(tag, run, key, flow):
    """Renew (REST, same dose) while a slot is due now, then an on-time Given now on the new order."""
    d = load(tag, run)
    p = d['patients'][key]
    j0 = mar(p)
    _, s0 = open_slot(j0)
    rec(run, flow, 'precondition: a due-now slot of the order before the renewal' + (' (its time still ahead)' if flow == 'BF' else ' (its time passed)'),
        s0 is not None and ((epoch(s0['scheduled']) > v.now().timestamp()) == (flow == 'BF')), brief(j0))
    if not s0:
        return
    sched = s0['scheduled']
    new = revise(d, key)
    save(d, run)
    j1 = mar(p)
    it = next((i for i in j1['results'] if i.get('order') == new), None)
    sl = [s for s in (it or {}).get('slots', []) if s['scheduled'] == sched]
    rec(run, flow, f'after the renewal at {hm(p["revisedAt"])}: the {hm(sched)} slot is listed once, own (earlierOrder false, order = new), due now',
        len(sl) == 1 and sl[0].get('earlierOrder') is False and sl[0].get('order') == new and sl[0]['status'] == 'due_now', {'revisedAt': p['revisedAt'], 'after': brief(j1)})
    r = dose(p, new, sched)
    st = stored(r['uuid']) if r['status'] == 201 else None
    before = v.ts(v.now()) < sched.replace('Z', '.000+0000') if 'Z' in sched else False
    warn = 'SLOT_OPEN_AT_RENEWAL' in (st or {}).get('flat', '')
    rec(run, flow, f'on-time Given now for {hm(sched)}: 201 on the new order, ON_TIME, dose 1, ' + ('own slot (renewed before the dose time: no SLOT_OPEN_AT_RENEWAL)' if flow == 'BF' else 'SLOT_OPEN_AT_RENEWAL'),
        r['status'] == 201 and st and st['order'] == new and st['m'].get('107') == '041' and (warn != (flow == 'BF')) and float(st['m'].get('103', 0)) == 1, {'save': r, 'st': st, 'before': before})
    j2 = mar(p)
    it2 = next((i for i in j2['results'] if i.get('order') == new), None)
    sl2 = [s for s in (it2 or {}).get('slots', []) if s['scheduled'] == sched]
    rec(run, flow, f'{hm(sched)} slot then reads given, once', len(sl2) == 1 and sl2[0]['status'] == 'given', brief(j2))
    r2 = dose(p, new, sched, 'not_given')
    rec(run, flow, 'a Not given for the same slot after: refused (400)', r2['status'] == 400, r2)


def gb(tag, run):
    flow = 'GB'
    d = load(tag, run)
    p = d['patients']['gb']
    old = p['orders']['acet']
    j0 = mar(p)
    _, s0 = open_slot(j0)
    rec(run, flow, 'precondition: a due-now slot', s0 is not None, brief(j0))
    if not s0:
        return
    sched = s0['scheduled']
    r0 = dose(p, old, sched)
    st0 = stored(r0['uuid']) if r0['status'] == 201 else None
    rec(run, flow, f'Given before the renewal on the old order ({hm(sched)}): 201, stored on the old order', r0['status'] == 201 and st0 and st0['order'] == old, {'save': r0, 'st': st0})
    new = revise(d, 'gb')
    save(d, run)
    j1 = mar(p)
    it = next((i for i in j1['results'] if i.get('order') == new), None)
    sl = [s for i in j1['results'] for s in i.get('slots', []) if s['scheduled'] == sched]
    rec(run, flow, f'after the renewal at {hm(p["revisedAt"])}: the {hm(sched)} slot reads given, listed once', len(sl) == 1 and sl[0]['status'] == 'given' and it is not None, brief(j1))
    for shape, order in (('obs.order = new order', new), ('obs.order = old order', old)):
        r = dose(p, order, sched)
        rec(run, flow, f'a 2nd Given ({shape}): refused 400', r['status'] == 400, r)
        r = dose(p, order, sched, 'not_given')
        rec(run, flow, f'a Not given ({shape}): refused 400', r['status'] == 400, r)


def fq(tag, run):
    flow = 'FQ'
    d = load(tag, run)
    p = d['patients']['fq']
    old = p['orders']['acet']
    if p['orders'].get('new'):  # re-run of the checks after a parse error: the revision is done, keep its slot
        new, sched = p['orders']['new'], p['sched']
    else:
        j0 = mar(p)
        _, s0 = open_slot(j0)
        rec(run, flow, 'precondition: a due-now slot (every hour)', s0 is not None, brief(j0))
        if not s0:
            return
        sched = p['sched'] = s0['scheduled']
        new = revise(d, 'fq', 1, Q3H)
        save(d, run)
    j1 = mar(p)
    it = next((i for i in j1['results'] if i.get('order') == new), None)
    allsl = [s for i in j1['results'] for s in i.get('slots', [])]
    listed = [s for s in allsl if s['scheduled'] == sched]
    near = [s for s in (it or {}).get('slots', []) if not s.get('earlierOrder') and abs(epoch(s['scheduled']) - epoch(sched)) < 90 * 60]
    rec(run, flow, f'every hour -> every 3 h at {hm(p["revisedAt"])}: the old {hm(sched)} slot is not listed; the new order has its own nearby slot',
        not listed and len(near) == 1 and near[0]['scheduled'] != sched, {'near': near, 'after': brief(j1)})
    for shape, order in (('obs.order = new order', new), ('obs.order = old order', old)):
        r = dose(p, order, sched)
        words = 'Refresh the list' in r['message'] and 'dose is now the' in r['message']
        rec(run, flow, f'Given now for the old {hm(sched)} slot ({shape}): 400 orderNotActive, "... dose is now the HH:MM dose ... Refresh the list"',
            r['status'] == 400 and 'orderNotActive' in str(r['code']) and words, r)


def missed22(run):
    """verify34 missed with the order 22 h old: its 02:30Z slot is 12-24 h old and after activation between 00:30Z and 02:30Z (and 22:30Z-00:30Z)."""
    s = x.Set35('missed', run)
    s.patient('missed', datetime.datetime(1981, 5, 4), 23)
    s.orders('missed', s.t0 - w.H(22), [('aml', 'aml', v.OD, '')])
    m = s.d['patients']['missed']
    a = v.must(*v.call('POST', 'encounter', {'patient': m['uuid'], 'encounterType': v.ET_ADMIT, 'visit': m['visit'], 'location': v.WARD1,
                                            'encounterDatetime': v.ts(s.t0 - w.H(22)),
                                            'encounterProviders': [{'provider': s.prov, 'encounterRole': v.ROLE_CLINICIAN}]}), 'admission')
    s.d['encounter'].append(a['uuid'])
    s.save()
    print(m['name'], m['uuid'])


if __name__ == '__main__':
    a = sys.argv
    {'setup': lambda: setup(a[2], a[3], a[4]), 'gb': lambda: gb(a[2], a[3]), 'fq': lambda: fq(a[2], a[3]),
     'bf': lambda: renew_given_now(a[2], a[3], 'bf', 'BF'), 'af': lambda: renew_given_now(a[2], a[3], 'af', 'AF'),
     'missed22': lambda: missed22(a[2])}[a[1]]()
