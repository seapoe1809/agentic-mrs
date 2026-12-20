#!/usr/bin/env python3
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""ui-tester VERIFY32 fixtures (TASK-0074 MAR + BUG-0330 Mark done), dev DB only, Synthea / generated data only.

  python3 -I tests/e2e/tools/verify32_data.py setup <tag> <run dir>     -> <run dir>/fixtures-<tag>.json
  python3 -I tests/e2e/tools/verify32_data.py labels <run dir>          -> <run dir>/labels/*.png (synthetic, gen.py)
  python3 -I tests/e2e/tools/verify32_data.py dose <run dir> <enc uuid> -> stored dose obs (suffix -> value), JSON
  python3 -I tests/e2e/tools/verify32_data.py cleanup <run dir>         -> voids everything listed in created-*.json

Setup (admin REST through the gateway container, bodies on curl's stdin): an adult Synthea patient P and a child K with no
open visit / active orders / allergies (K: no weight in 30 days); a visit each; an Admission encounter at Ward 1 (ward
list); a drug allergy Amoxicillin for P; drug orders on P (q1h set activated now-31 min so exactly one slot is due now,
BD metformin activated 14 h ago = overdue, PRN paracetamol, STAT ondansetron, high-alert oxycodone / tramadol), four
"Other" test orders for Mark done (D completed by the stock fulfillerdetails path = a lab-bench completion), Oxycodone
q1h on K. Two test drugs (Oxycodone 5mg, Tramadol 50mg: high-alert with a strength, for the label compare) are created
once and retired on cleanup.
"""
import datetime, json, os, random, subprocess, sys, uuid

ROOT = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', '..'))
GW, DB = 'agenticmrs-gateway-1', 'agenticmrs-db-1'
BASE = 'http://localhost/openmrs/'
REST = BASE + 'ws/rest/v1/'
# SEC[P2|SECRETS|SEC-0007]: dev-default admin credentials used for the local dev stack only (same as Makefile); read from a secret store before any shared use
ADMIN = 'admin:Admin123'
TAG = os.environ.get('V32_WORDS', 'VERIFY32 ui-tester (synthetic)')  # gallery runs: V32_WORDS=synthetic
P = '3a7d0174-0000-4000-8000-000000000'
ET_ORDER, ET_ADMIT = '39da3525-afe4-45ff-8977-c53b7b359158', 'e22e39fd-7db2-45e7-80f1-60fa0d5a4378'
ROLE_CLINICIAN = '240b26f9-dd88-4172-823d-4a8bfeb7841f'
CARE_OUT, CARE_IN = '6f0c9a92-6f24-11e3-af88-005056821db0', 'c365e560-c3ec-11e3-9c1a-0800200c9a66'
C_OTHER = '5622AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
TABLET, ORAL, DAYS = '1513AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', '160240AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', '1072AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
OD, BD, Q4H, Q1H = ('136ebdb7-e989-47cf-8ec2-4e8b2ffe0ab3', '08c71152-c552-42e7-b094-f510ff44e9cb',
                    '136ebdb1-e984-47cf-8ec2-4e6b2ffe0ab8', '636ebdb4-e988-37cf-8ec2-4e9b2ffe8ab3')
WARD1 = '184ac7d9-225a-41f8-bac7-c87b1327e1b0'
DRUGS = {'acet': 'dfd36a48-1946-454c-bc04-8dc7cada7120', 'met': '405bf055-32ff-405c-b041-4e4543f66e99',
         'para': 'fbf74fd6-b37c-4325-86cb-dcaf4aabed81', 'ond': '9762b8c0-bdba-49ed-ae32-0290a04e8ab9',
         'amox': 'a8355c83-31db-4089-a962-512e35097ef0', 'oxy': '5668deaf-9459-42df-bea8-db378f0d38f6',
         'metco': '721497f0-dcf4-4f05-8fe7-e2e487b0d774', 'aml': '00a789ff-da44-42b9-b929-3a069d98d3e1',
         'eso': 'ce6b9fe4-6cbc-495e-8744-20a9cb48f1cf', 'ome': 'c10cc9b5-c1ec-4d73-9192-9dc6b40e16f9',
         'ibu': 'f05dd6ca-43d0-45ea-93ef-8d82483bbdc9', 'vitc': 'c5e1437f-e7d9-4016-8ceb-ce70056b6c8e'}
TEST_DRUGS = {'oxy5': ('Oxycodone 5mg', '5mg', '5668deaf-9459-42df-bea8-db378f0d38f6'),
              'tram': ('Tramadol 50mg', '50mg', '85000244-5a6c-4ad5-98c1-49f7eaf69fc5')}
AMOX_CONCEPT, SEVERE, REACTION = '71160AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', '1500AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', '143264AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
now = lambda: datetime.datetime.now(datetime.timezone.utc)
ts = lambda d: d.strftime('%Y-%m-%dT%H:%M:%S.000+0000')


def _curl(args, config):
    cmd = ['docker', 'exec', '-i', GW, 'curl', '-s', '-K', '-'] + args
    return subprocess.run(cmd, input=config.encode(), capture_output=True, check=True).stdout.decode()


def call(method, url, body=None, auth=ADMIN):
    args = ['-X', method, '-w', '\n%{http_code}', '-H', 'Accept: application/json']
    cfg = f'user = "{auth}"\n'
    if body is not None:  # synthetic data only; body in the curl config (stdin), never in argv
        data = json.dumps(body)
        args += ['-H', 'Content-Type: application/json']
        cfg += 'data-binary = "' + data.replace('\\', '\\\\').replace('"', '\\"') + '"\n'
    r = _curl(args + [REST + url], cfg)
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


def must(c, d, what, ok=(200, 201)):
    if c not in ok:
        raise SystemExit(f'{what} failed {c} {str(d)[:400]}')
    return d


def test_drug(key):
    name, strength, like = TEST_DRUGS[key]
    # the drug table has no description column: a test drug is found again by name + the VERIFY32 retire reason / creator run
    rows = sql(f"select uuid from drug where name = '{name}' and retired = 0 and date_created > date_sub(now(), interval 1 day)")
    if rows:
        return rows[0][0]
    concept = sql(f"select c.uuid from drug d join concept c on c.concept_id = d.concept_id where d.uuid = '{like}'")[0][0]
    d = must(*call('POST', 'drug', {'name': name, 'concept': concept, 'strength': strength, 'dosageForm': TABLET, 'combination': False,
                                   'description': 'VERIFY32 ui-tester test drug (synthetic, retire after)'}), f'drug {name}')
    return d['uuid']


def pick_patients(skip):
    sk = ','.join("'%s'" % s for s in skip) or "''"
    base = ("from patient p join person pe on pe.person_id = p.patient_id where p.voided = 0 and pe.voided = 0 and pe.dead = 0 "
            f"and pe.birthdate is not null and pe.uuid not in ({sk}) "
            "and not exists (select 1 from visit v where v.patient_id = p.patient_id and v.voided = 0 and v.date_stopped is null) "
            "and not exists (select 1 from orders o where o.patient_id = p.patient_id and o.voided = 0 and o.date_stopped is null "
            "and (o.auto_expire_date is null or o.auto_expire_date > now())) "
            "and not exists (select 1 from allergy a where a.patient_id = p.patient_id and a.voided = 0) ")
    adult = sql("select pe.uuid " + base + "and timestampdiff(YEAR, pe.birthdate, now()) between 30 and 80 order by p.patient_id desc limit 1")[0][0]
    wt = "(select concept_id from concept where uuid = '5089AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')"
    kid = sql("select pe.uuid " + base + "and pe.birthdate between date_sub(now(), interval 16 year) and date_sub(now(), interval 2 year) "
              f"and not exists (select 1 from obs o where o.person_id = p.patient_id and o.voided = 0 and o.concept_id = {wt} "
              "and o.obs_datetime > date_sub(now(), interval 30 day)) order by p.patient_id desc limit 1")[0][0]
    return adult, kid


def setup(tag, run):
    os.makedirs(run, exist_ok=True)
    created_f = os.path.join(run, f'created-{tag}.json')
    created = {'visit': [], 'encounter': [], 'order': [], 'allergy': [], 'drug': []}
    skip = []
    for f in os.listdir(run):
        if f.startswith('fixtures-'):
            fx = json.load(open(os.path.join(run, f)))
            skip += [fx['P']['uuid'], fx['K']['uuid']]
    _, vt = call('GET', 'visittype?v=custom:(uuid,display)')
    vtype = next((x['uuid'] for x in vt['results'] if x['display'] == 'Facility Visit'), vt['results'][0]['uuid'])
    _, locs = call('GET', 'location?tag=Visit%20Location&v=custom:(uuid,display)&limit=1')
    vloc = locs['results'][0]['uuid']
    _, s = call('GET', 'provider?q=doctor&v=custom:(uuid,display,person:(display))')
    prov = {}
    pw = json.load(open(os.path.join(ROOT, 'tests', 'e2e', '.personas.local')))['password']
    for login in ('doctor', 'nurse'):
        _, ss = call('GET', 'session?v=custom:(currentProvider:(uuid),user:(uuid,display,person:(display)))', auth=f'{login}:{pw}')
        prov[login] = (ss.get('currentProvider') or {}).get('uuid')
    t0 = now()
    t_visit, t_old, t_q1h, t_stat = t0 - datetime.timedelta(hours=15), t0 - datetime.timedelta(hours=14), \
        t0 - datetime.timedelta(minutes=31), t0 - datetime.timedelta(minutes=3)
    pat, kid = pick_patients(skip)
    for k in TEST_DRUGS:
        DRUGS[k] = test_drug(k)
        created['drug'].append(DRUGS[k])

    def save():
        json.dump(created, open(created_f, 'w'), indent=1)

    def visit(p):
        v = must(*call('POST', 'visit', {'patient': p, 'visitType': vtype, 'location': vloc, 'startDatetime': ts(t_visit)}), 'visit')
        created['visit'].append(v['uuid']); save()
        return v['uuid']

    def enc(p, v, et, when, orders=(), loc=None):
        body = {'patient': p, 'encounterType': et, 'visit': v, 'location': loc or vloc, 'encounterDatetime': ts(when),
                'orders': list(orders), 'encounterProviders': [{'provider': prov['doctor'], 'encounterRole': ROLE_CLINICIAN}]}
        e = must(*call('POST', 'encounter', body), f'encounter {et}')
        created['encounter'].append(e['uuid']); save()
        return e['uuid']

    O = {}

    def drug(key, p, freq, when, prn=False, urgency='ROUTINE', words=''):
        u = str(uuid.uuid4())
        O[key] = u
        created['order'].append(u)
        o = {'uuid': u, 'type': 'drugorder', 'action': 'NEW', 'patient': p, 'careSetting': CARE_IN, 'orderer': prov['doctor'],
             'drug': DRUGS[key if key in DRUGS else key.split('_')[0]], 'dosingType': 'org.openmrs.SimpleDosingInstructions', 'dose': 1,
             'doseUnits': TABLET, 'route': ORAL, 'frequency': freq, 'asNeeded': prn, 'duration': 5, 'durationUnits': DAYS,
             'quantity': 10, 'quantityUnits': TABLET, 'numRefills': 0, 'urgency': urgency, 'dateActivated': ts(when),
             'instructions': f'{words} ({TAG})'}
        if prn:
            o['asNeededCondition'] = 'pain'
        return o

    def other(key, p, words):
        u = str(uuid.uuid4())
        O[key] = u
        created['order'].append(u)
        return {'uuid': u, 'type': 'testorder', 'action': 'NEW', 'patient': p, 'careSetting': CARE_OUT, 'orderer': prov['doctor'],
                'concept': C_OTHER, 'urgency': 'ROUTINE', 'dateActivated': ts(t_old), 'instructions': f'{words} ({TAG})'}

    VP, VK = visit(pat), visit(kid)
    enc(pat, VP, ET_ADMIT, t_visit + datetime.timedelta(minutes=5), loc=WARD1)
    enc(kid, VK, ET_ADMIT, t_visit + datetime.timedelta(minutes=5), loc=WARD1)
    a = must(*call('POST', f'patient/{pat}/allergy', {'allergen': {'allergenType': 'DRUG', 'codedAllergen': {'uuid': AMOX_CONCEPT}},
                                                     'severity': {'uuid': SEVERE}, 'reactions': [{'reaction': {'uuid': REACTION}}],
                                                     'comment': TAG}), 'allergy')
    created['allergy'].append([pat, a['uuid']]); save()
    old = [drug('met', pat, BD, t_old, words='Metformin 1000 mg twice daily'),
           drug('para', pat, Q4H, t_old, prn=True, words='Paracetamol 500 mg every 4 h as needed for pain'),
           other('otherA', pat, 'Dressing change left forearm'), other('otherB', pat, 'Elevate the left arm'),
           other('otherC', pat, 'Wound check right leg'), other('otherD', pat, 'Bladder scan')]
    enc(pat, VP, ET_ORDER, t_old, orders=old)
    q1 = [drug(k, pat, Q1H, t_q1h, words=w) for k, w in (
        ('acet', 'Acetaminophen 325 mg every hour'), ('aml', 'Amlodipine every hour'), ('amox', 'Amoxicillin every hour (allergy)'),
        ('eso', 'Esomeprazole every hour'), ('ibu', 'Ibuprofen every hour'), ('metco', 'Metformin Co every hour'),
        ('ome', 'Omeprazole every hour'), ('oxy', 'Oxycodone every hour'), ('oxy5', 'Oxycodone 5 mg every hour'),
        ('tram', 'Tramadol 50 mg every hour'), ('vitc', 'Vitamin C every hour'))]
    enc(pat, VP, ET_ORDER, t_q1h, orders=q1)
    enc(pat, VP, ET_ORDER, t_stat, orders=[drug('ond', pat, OD, t_stat, urgency='STAT', words='Ondansetron STAT')])
    kid_o = drug('oxy_k', kid, Q1H, t_q1h, words='Oxycodone every hour (child)')
    kid_o['drug'] = DRUGS['oxy']
    enc(kid, VK, ET_ORDER, t_q1h, orders=[kid_o])
    # D: completed on the lab bench (stock path, no completion event) -> no "Done by" line on the phone
    c, d = call('POST', f"order/{O['otherD']}/fulfillerdetails", {'fulfillerStatus': 'COMPLETED', 'fulfillerComment': 'Completed on the bench'})
    must(c, d, 'fulfillerdetails D')
    names = {u: (call('GET', f'patient/{u}?v=custom:(person:(display))')[1] or {}).get('person', {}).get('display') for u in (pat, kid)}
    fx = {'tag': tag, 'at': ts(t0), 'visitLocation': vloc, 'ward': WARD1, 'P': {'uuid': pat, 'name': names.get(pat), 'visit': VP},
          'K': {'uuid': kid, 'name': names.get(kid), 'visit': VK}, 'orders': O, 'drugs': DRUGS}
    json.dump(fx, open(os.path.join(run, f'fixtures-{tag}.json'), 'w'), indent=1)
    print(json.dumps(fx, indent=1))


def labels(run):
    sys.path.insert(0, os.path.join(ROOT, 'harness', 'evals', 'med-label'))
    import gen  # noqa: E402  synthetic label renderer (Pillow)
    gen.DRUGS['oxycodone'] = ('oxyCODONE HCl', ['Oxycodone'], (5, 'mg'), 'Tablet', 'Oral')
    out = os.path.join(run, 'labels')
    os.makedirs(out, exist_ok=True)
    for name, drug, seed in (('oxycodone-5mg', 'oxycodone', 3201), ('tramadol-50mg', 'tramadol', 3202), ('trazodone-50mg', 'trazodone', 3203),
                             ('oxycodone-5mg-b', 'oxycodone', 3204), ('tramadol-50mg-b', 'tramadol', 3205), ('trazodone-50mg-b', 'trazodone', 3206)):
        rng = random.Random(seed)
        rows = gen.build_rows(rng, drug, gen.DRUGS[drug][2], None, ('Exp: 2028-06-30', '2028-06-30'), 'manufacturer')
        lab, _ = gen.draw_label(rows, rng)
        canvas, _, _ = gen.on_table(lab, rng)
        canvas.save(os.path.join(out, f'{name}.png'), 'PNG')
    print(sorted(os.listdir(out)))


def dose(enc):
    rows = sql("select c.uuid, coalesce((select uuid from concept where concept_id = o.value_coded), o.value_text, o.value_numeric, "
               "o.value_datetime), o.voided from obs o join concept c on c.concept_id = o.concept_id join encounter e on e.encounter_id = o.encounter_id "
               f"where e.uuid = '{enc}' and o.obs_group_id is not null")
    ev = sql(f"select voided, coalesce(void_reason, '') from encounter where uuid = '{enc}'")
    out = {cu[-3:]: (v[-3:] if v and v.startswith(P) else v) for cu, v, vd in rows if cu.startswith(P) and vd == '0'}
    out['_encounterVoided'] = ev[0][0] if ev else None
    out['_voidReason'] = ev[0][1] if ev else None
    print(json.dumps(out))


def cleanup(run):
    ids = lambda xs: ','.join("'%s'" % x for x in xs if all(ch in '0123456789abcdef-' for ch in x)) or "''"
    for f in sorted(os.listdir(run)):
        if not f.startswith('created-'):
            continue
        cr = json.load(open(os.path.join(run, f)))
        print('---', f)
        pats = list({a[0] for a in cr['allergy']})
        fx = os.path.join(run, f.replace('created-', 'fixtures-'))
        if os.path.exists(fx):
            j = json.load(open(fx))
            pats = list({j['P']['uuid'], j['K']['uuid']} | set(pats))
        # every dose (Medication administration) of these patients in this run's visits, whoever recorded it
        doses = [r[0] for r in sql("select e.uuid from encounter e join visit v on v.visit_id = e.visit_id join encounter_type t on "
                                   "t.encounter_type_id = e.encounter_type where t.uuid = '5c0a1f57-0074-4a10-9a01-000000000001' and e.voided = 0 "
                                   f"and v.uuid in ({ids(cr['visit'])})")]
        for e in doses:
            print('  dose', e, call('DELETE', f'encounter/{e}?reason=VERIFY32%20cleanup')[0])
        for o in cr['order']:
            call('POST', f'agenticmrs/order/{o}/undo-complete', {})
        if cr['order']:
            sql(f"update orders set fulfiller_status = null, fulfiller_comment = null where uuid in ({ids(cr['order'])});")
        # other encounters made in the visits by the spec (notes etc.)
        extra = [r[0] for r in sql(f"select e.uuid from encounter e join visit v on v.visit_id = e.visit_id where e.voided = 0 and v.uuid in ({ids(cr['visit'])})")]
        for e in list(dict.fromkeys(cr['encounter'] + extra)):
            print('  encounter', e, call('DELETE', f'encounter/{e}?reason=VERIFY32%20cleanup')[0])
        for a in cr['allergy']:
            print('  allergy', a[1], call('DELETE', f'patient/{a[0]}/allergy/{a[1]}')[0])
        for v in cr['visit']:
            print('  visit', v, call('DELETE', f'visit/{v}?reason=VERIFY32%20cleanup')[0])
        left = sql(f"select (select count(*) from orders where (voided = 0 or fulfiller_status is not null) and uuid in ({ids(cr['order'])})),"
                   f"(select count(*) from encounter e join visit v on v.visit_id = e.visit_id where e.voided = 0 and v.uuid in ({ids(cr['visit'])})),"
                   f"(select count(*) from visit where voided = 0 and uuid in ({ids(cr['visit'])})),"
                   f"(select count(*) from allergy where voided = 0 and uuid in ({ids([a[1] for a in cr['allergy']])}));")
        print('  left (orders open/fulfiller, encounters, visits, allergies):', left[0] if left else '?')
        for u in cr.get('drug', []):
            if sql(f"select retired from drug where uuid = '{u}'") == [['0']]:
                print('  retire drug', u, call('DELETE', f'drug/{u}?reason=VERIFY32%20cleanup')[0])


def fixnames(run, tag):
    f = os.path.join(run, f'fixtures-{tag}.json')
    fx = json.load(open(f))
    for k in ('P', 'K'):
        fx[k]['name'] = (call('GET', f"patient/{fx[k]['uuid']}?v=custom:(person:(display))")[1] or {}).get('person', {}).get('display')
    json.dump(fx, open(f, 'w'), indent=1)
    print(fx['P']['name'], '|', fx['K']['name'])


if __name__ == '__main__':
    cmd = sys.argv[1]
    if cmd == 'setup':
        setup(sys.argv[2], sys.argv[3])
    elif cmd == 'labels':
        labels(sys.argv[2])
    elif cmd == 'dose':
        dose(sys.argv[3])
    elif cmd == 'fixnames':
        fixnames(sys.argv[2], sys.argv[3])
    elif cmd == 'cleanup':
        cleanup(sys.argv[2])
