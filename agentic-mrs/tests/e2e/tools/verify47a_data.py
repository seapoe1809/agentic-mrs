#!/usr/bin/env python3
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""ui-tester VERIFY47-A fixtures (SYNTHETIC only; void / retire, never purge).
  python3 -I tests/e2e/tools/verify47a_data.py setup <tag> <run dir>    -> v47a-<tag>.json
  python3 -I tests/e2e/tools/verify47a_data.py missed <tag> <run dir>   -> adds MS (order 20 h old; run between 00:00Z and 02:00Z)
  python3 -I tests/e2e/tools/verify47a_data.py bare|unbare <tag> <run dir>
  python3 -I tests/e2e/tools/verify47a_data.py cleanup <tag> <run dir>  -> withdraw / void / retire everything of that tag
Staff (own logins, dev persona password): D cosigner doctor, X doctor to block, N nurse, B nurse to block, Y mid-level.
Patients: AL (4 or more allergies, one severe), NR (never recorded), ST (stops), RE (returned, voided), AK (acknowledge),
SM (0.125 / 0.0625 mg), CH (14 kg child), SU (admitted, results), OR (order form, blocked ordering)."""
import datetime, json, os, sys, uuid
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import verify43_data as d  # noqa: E402

v = d.v
d.WORDS = 'VERIFY47A ui-tester (synthetic)'
OUTPATIENT = '44c3efb0-2583-4c80-a79e-1f756a03c0a1'
d._loc['v'] = OUTPATIENT  # the nurse acknowledge list is per visit location
A = lambda n: str(n) + 'A' * (36 - len(str(n)))
MG, IV, TID = A(161553), A(160242), '136ebdb7-e989-47cf-8ec6-4e8b2ffe0ab5'
Q6H = '136ebdb7-e989-47ct-8ec2-4e8b6ffe0ab1'
LEVO, AMLO = '762b4267-6ce6-4de7-8342-7d415fedda6b', '43615798-db46-4e2a-95a8-182ead4da45b'  # no strength, form Tablet
ET_LAB, ET_VIT = '3596fafb-6f6f-4396-8c87-6e63a0f1bd71', '67a71486-1a54-468f-ac3e-7091a9a79584'
H = lambda n: datetime.timedelta(hours=n)


def person(reg, family, birth='1979-03-03', gender='M'):
    pid, ident = d.patient(reg, family)
    if birth != '1979-03-03':
        v.must(*d.call('POST', f'person/{pid}', {'birthdate': birth, 'birthdateEstimated': False, 'gender': gender}), 'birthdate')
    return pid, ident


def mk(pid, prov, drug, dose, unit, freq, words, route=v.ORAL, prn=None, when=None, qty=10):
    o = d.drug(pid, prov, 'aml', words, when=when, freq=freq)
    o.update(drug=drug, dose=dose, doseUnits=unit, route=route, quantity=qty)
    if prn:
        o.update(asNeeded=True, asNeededCondition=prn)
    return o


def order(reg, who, pid, vis, prov, orders, when=None):
    c, e = d.encounter(reg, who, pid, vis, [(prov, d.CLIN)], orders, when=when)
    return [o['uuid'] for o in orders] if c == 201 else f'FAILED {c} {d.code_of(e)} {str(e)[:300]}'


def pend(reg, who, prov, cosigner, pid, vis, orders):
    pu = str(uuid.uuid4())
    body = {'uuid': pu, 'cosigner': cosigner, 'note': d.WORDS, 'basket': {
        'patient': pid, 'encounterType': v.ET_ORDER, 'visit': vis, 'location': d.LOC(),
        'encounterProviders': [{'provider': prov, 'encounterRole': d.CLIN}], 'obs': [], 'orders': [{k: x for k, x in o.items() if k != 'uuid'} for o in orders]}}
    c, j = d.call('POST', 'agenticmrs/pendingorder', body, who=who)
    if c in (200, 201):
        reg.add('pending', pu)
        reg.add('pendingby', [who, pu])
        return pu
    return f'FAILED {c} {d.code_of(j)} {str(j)[:300]}'


def stopline(pid, prov, prev, reason='Side effect (synthetic)'):
    return {k: x for k, x in d.stop(pid, prov, prev, 'aml', reason).items() if k != 'drug'}


def allergy(reg, pid, concept, sev):
    a = v.must(*d.call('POST', f'patient/{pid}/allergy', {'allergen': {'allergenType': 'OTHER' if concept in (162538, 162542) else 'FOOD' if concept in (162172, 162175) else 'DRUG', 'codedAllergen': {'uuid': A(concept)}},
                                                         'severity': {'uuid': A(sev)}, 'reactions': [{'reaction': {'uuid': v.REACTION}}], 'comment': d.WORDS}), f'allergy {concept}')
    reg.add('allergy', [pid, a['uuid']])


def ob(pid, concept, value, when):
    return {'concept': A(concept) if isinstance(concept, int) else concept, 'value': value, 'person': pid, 'obsDatetime': d.ts(when)}


def setup(tag, run):
    os.makedirs(run, exist_ok=True)
    reg, T = d.Reg(run, f'v47a-{tag}'), tag.upper()
    fx = {'tag': tag, 'prov': {l: d.provider_of(l) for l in ('doctor', 'nurse', 'midlevel', 'pharmacist')}}
    for k, fam, role in (('D', 'Cosigner', 'Organizational: Doctor'), ('X', 'Blocked', 'Organizational: Doctor'), ('N', 'Nurse', 'Organizational: Nurse'),
                         ('B', 'Blockednurse', 'Organizational: Nurse'), ('Y', 'Midlevel', 'Organizational: Mid-level Provider')):
        s = d.staff(reg, f'{fam}-FortySeven{T}', f'AMRS-V47A{k}-{T}', f'test-v47a-{k.lower()}-{tag}', role)
        fx[k] = {x: s[x] for x in ('provider', 'name', 'login', 'person')}
    D, N = fx['D'], fx['N']
    dp, np = D['provider'], N['provider']
    for k in ('AL', 'NR', 'ST', 'RE', 'AK', 'SM', 'CH', 'SU', 'OR'):
        pid, ident = person(reg, f'Zzvkfortyseven{k}{T}', '2023-06-01' if k == 'CH' else '1979-03-03')
        fx[k] = {'uuid': pid, 'ident': ident, 'name': f'Ivo Zzvkfortyseven{k}{T}', 'visit': d.visit(reg, pid, 50 if k == 'SU' else 20 if k in ('SM', 'CH') else 3)}
        fx[k]['id'] = int(v.sql(f"select person_id from person where uuid = '{pid}'")[0][0])
    fx['cfg'] = {'etOrder': v.ET_ORDER, 'clin': d.CLIN}
    # H1 / H5
    for c, s in ((162172, 1500), (162297, 1499), (162538, 1498), (162175, 1499), (162542, 1498)):
        allergy(reg, fx['AL']['uuid'], c, s)
    for k, n in (('NR', ('acet', 'met', 'ibu', 'vitc', 'eso')), ('AL', ('ome', 'amox'))):
        p = fx[k]
        p['pend'] = {x: pend(reg, N['login'], np, dp, p['uuid'], p['visit'], [d.drug(p['uuid'], np, x, f'cosign {x}')]) for x in n}
    # H2 / H18
    p = fx['ST']
    o = [d.drug(p['uuid'], dp, x, f'stop {x}') for x in ('ome', 'eso', 'metco', 'ibu', 'acet')]
    p['orders'] = dict(zip(('ome', 'eso', 'metco', 'ibu', 'acet'), order(reg, D['login'], p['uuid'], p['visit'], dp, o)))
    # BUG-0406
    p = fx['RE']
    p['pend'] = pend(reg, N['login'], np, dp, p['uuid'], p['visit'], [d.drug(p['uuid'], np, 'aml', 'to return')])
    # H7
    p = fx['AK']
    pid, doc = p['uuid'], fx['prov']['doctor']
    free = mk(pid, doc, v.DRUGS['met'], None, None, None, 'free text')
    for k in ('dose', 'doseUnits', 'route', 'frequency', 'duration', 'durationUnits'):
        free.pop(k)
    free.update(dosingType='org.openmrs.FreeTextDosingInstructions', dosingInstructions='Half a tablet at night if dizzy', instructions=None)
    ords = {'plain': mk(pid, doc, v.DRUGS['aml'], 5, MG, v.OD, 'plain'), 'prn': mk(pid, doc, v.DRUGS['para'], 1, v.TABLET, Q6H, 'prn', prn='pain'),
            'free': free, 'small': mk(pid, doc, LEVO, 0.0625, MG, v.BD, 'small iv', route=IV), 'bare': mk(pid, doc, v.DRUGS['ome'], 20, MG, v.OD, 'bare')}
    p['orders'] = {}
    for k, x in ords.items():
        r = order(reg, 'doctor', pid, p['visit'], doc, [x], when=d.now() - H(1))
        p['orders'][k] = r[0] if isinstance(r, list) else r
    # BUG-0407 / 0408
    t = d.now() - H(19)
    for k in ('SM', 'CH'):
        p = fx[k]
        c, e = d.encounter(reg, 'admin', p['uuid'], p['visit'], [(dp, d.CLIN)], et=v.ET_ADMIT, when=t)
        x = {'a125': mk(p['uuid'], dp, AMLO, 0.125, MG, v.BD, 'small', when=t), 'l0625': mk(p['uuid'], dp, LEVO, 0.0625, MG, v.BD, 'smaller', when=t)}
        if k == 'CH':
            x.pop('a125')
            c, e = d.encounter(reg, 'admin', p['uuid'], p['visit'], [(np, d.CLIN)], et=ET_VIT, obs=[ob(p['uuid'], 5089, 14, d.now() - H(2))], when=d.now() - H(2))
            p['weight'] = c
        r = order(reg, D['login'], p['uuid'], p['visit'], dp, list(x.values()), when=t)
        p['orders'] = dict(zip(x, r)) if isinstance(r, list) else r
    p = fx['SM']
    p['pend'] = pend(reg, N['login'], np, dp, p['uuid'], p['visit'], [mk(p['uuid'], np, v.DRUGS['ond'], 0.0625, MG, v.BD, 'small cosign')])
    # O5 on cosign
    p = fx['OR']
    p['pend'] = {n: pend(reg, N['login'], np, dp, p['uuid'], p['visit'], [mk(p['uuid'], np, v.DRUGS[k], int(n), v.TABLET, v.BD, f'{n} tablets', qty=int(n) * 10)])
                 for n, k in (('10', 'para'), ('11', 'vitc'), ('1000', 'metco'), ('500', 'amox'))}
    # H21: the same large dose sent to X, who is blocked later
    p['pendX'] = pend(reg, N['login'], np, fx['X']['provider'], p['uuid'], p['visit'], [mk(p['uuid'], np, v.DRUGS['para'], 1000, v.TABLET, v.BD, 'to blocked X', qty=100)])
    # BUG-0404 / 0409
    p = fx['SU']
    pid, vis, t = p['uuid'], p['visit'], d.now()
    who = [(dp, d.CLIN)]
    enc = lambda et, obs, when: d.encounter(reg, 'admin', pid, vis, who, et=et, obs=obs, when=when)
    p['enc'] = {}
    for k, r in (('admit', enc(v.ET_ADMIT, [], t - H(48))), ('lab1', enc(ET_LAB, [ob(pid, 1133, 6.8, t - H(40)), ob(pid, 21, 14, t - H(40))], t - H(40))),
                 ('lab2', enc(ET_LAB, [ob(pid, 1133, 4.2, t - H(4)), ob(pid, 21, 14.2, t - H(4)), ob(pid, 161447, 'Positive', t - H(4))], t - H(4))),
                 ('panel', enc(ET_LAB, [{'concept': A(5473), 'person': pid, 'obsDatetime': d.ts(t - H(20)), 'groupMembers': [
                     ob(pid, 1132, 140, t - H(20)), ob(pid, 1133, 5.1, t - H(20)), ob(pid, 1134, 101, t - H(20))]}], t - H(20))),
                 ('note', enc(d.ET_NOTE, [ob(pid, d.NOTE_TEXT, 'Zzvk note words stay out of results (synthetic)', t - H(3)), ob(pid, 790, 81.25, t - H(3))], t - H(3)))):
        p['enc'][k] = r[1]['uuid'] if r[0] == 201 else f'FAILED {r[0]} {str(r[1])[:300]}'
    json.dump(fx, open(os.path.join(run, f'v47a-{tag}.json'), 'w'), indent=1)
    s = json.dumps(fx, indent=1)
    print(s)
    print('FAILED rows:', s.count('FAILED'))


def missed(tag, run):
    reg, T = d.Reg(run, f'v47a-{tag}'), tag.upper()
    f = os.path.join(run, f'v47a-{tag}.json')
    fx = json.load(open(f))
    dp = fx['D']['provider']
    pid, ident = person(reg, f'Zzvkfortysevenmissedalongfamilyname{T}')
    vis = d.visit(reg, pid, 21)
    d.encounter(reg, 'admin', pid, vis, [(dp, d.CLIN)], et=v.ET_ADMIT, when=d.now() - H(20))
    r = order(reg, fx['D']['login'], pid, vis, dp, [mk(pid, dp, LEVO, 0.0625, MG, v.BD, 'missed', when=d.now() - H(20))], when=d.now() - H(20))
    fx['MS'] = {'uuid': pid, 'ident': ident, 'visit': vis, 'name': f'Ivo Zzvkfortysevenmissedalongfamilyname{T}', 'orders': r}
    json.dump(fx, open(f, 'w'), indent=1)
    print(fx['MS'])


def bare(tag, run, on=True):
    """H7: a structured drug order with no unit, route or frequency. Core refuses it over REST (400), so the three columns of
    this ONE synthetic order (made over REST by setup) are emptied, and put back by `unbare` before the cleanup."""
    f = os.path.join(run, f'v47a-{tag}.json')
    fx = json.load(open(f))
    p = fx['AK']
    w = f"where order_id = (select order_id from orders where uuid = '{p['orders']['bare']}' and patient_id = {int(p['id'])})"
    if on and 'bareWas' not in p:
        p['bareWas'] = [int(x) for x in v.sql(f'select dose_units, route, frequency from drug_order {w}')[0]]
        json.dump(fx, open(f, 'w'), indent=1)
    a = ('null', 'null', 'null') if on else p['bareWas']
    v.sql(f'update drug_order set dose_units = {a[0]}, route = {a[1]}, frequency = {a[2]} {w}')
    print(v.sql(f'select dose, dose_units, route, frequency from drug_order {w}'))


def cleanup(tag, run):
    f = os.path.join(run, f'created-43-v47a-{tag}.json')
    for who, pu in json.load(open(f)).get('pendingby', []):
        _, j = d.call('GET', f'agenticmrs/pendingorder/{pu}')
        if (j or {}).get('status') in ('PENDING', 'RETURNED'):
            print('  withdraw', pu, d.call('POST', f'agenticmrs/pendingorder/{pu}/withdraw', {'reason': 'VERIFY47A cleanup'}, who=who)[0])
    if 'bareWas' in json.load(open(os.path.join(run, f'v47a-{tag}.json')))['AK']:  # only when `bare` was used
        bare(tag, run, False)
    for who, cu in json.load(open(f)).get('consultby', []):
        print('  consult', cu, d.call('POST', f'agenticmrs/consult/{cu}/withdraw', {'reason': 'VERIFY47A cleanup'}, who=who)[0])
    d.cleanup(run, (f'v47a-{tag}',))


if __name__ == '__main__':
    {'setup': setup, 'missed': missed, 'bare': bare, 'unbare': lambda t, r: bare(t, r, False), 'cleanup': cleanup}[sys.argv[1]](sys.argv[2], sys.argv[3])
