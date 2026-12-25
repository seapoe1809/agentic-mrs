#!/usr/bin/env python3
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""ui-tester VERIFY33 fixtures (BUG-0340 / 0341 / 0342 on episodes 1.7.5), dev DB only, generated patients only ("Ivo Zzvk...").

  python3 -I tests/e2e/tools/verify33_data.py setup <tag> <run dir>   -> <run dir>/v33-<tag>.json (one patient per case)
  python3 -I tests/e2e/tools/verify33_data.py lis <tag> <run dir>     -> adds a two-slot order to the verify32 fixture's P
  python3 -I tests/e2e/tools/verify33_data.py orders <tag> <run dir>  -> only the two order-regression patients
  python3 -I tests/e2e/tools/verify33_data.py cleanup <run dir>       -> voids all of it, verify32 fixtures included, and checks
"""
import datetime, json, os, random, string, sys, uuid
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import verify32_data as v  # noqa: E402

IDGEN, OPENMRS_ID = '8549f706-7e85-4c1d-9424-217d50a2988b', '05a29f94-c0ed-11e2-94be-8c13b969e334'
WEIGHT = '5089AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
CAUSE = '9272a14b-7260-4353-9e5b-5787b5dead9d'
H, D, M = (lambda n: datetime.timedelta(hours=n)), (lambda n: datetime.timedelta(days=n)), (lambda n: datetime.timedelta(minutes=n))


class Set:
    def __init__(self, tag, run):
        self.f = os.path.join(run, f'v33-{tag}.json')
        self.d = {'tag': tag, 'patients': {}, 'visit': [], 'encounter': [], 'order': [], 'obs': []}
        self.t0 = v.now()
        _, vt = v.call('GET', 'visittype?v=custom:(uuid,display)')
        self.vt = next((x['uuid'] for x in vt['results'] if x['display'] == 'Facility Visit'), vt['results'][0]['uuid'])
        _, locs = v.call('GET', 'location?tag=Visit%20Location&v=custom:(uuid)&limit=1')
        self.loc = locs['results'][0]['uuid']
        pw = json.load(open(os.path.join(v.ROOT, 'tests', 'e2e', '.personas.local')))['password']
        _, s = v.call('GET', 'session?v=custom:(currentProvider:(uuid))', auth=f'doctor:{pw}')
        self.prov = s['currentProvider']['uuid']

    def save(self):
        self.d['ward'] = v.WARD1
        json.dump(self.d, open(self.f, 'w'), indent=1)

    def patient(self, key, birth):
        fam = 'Zzvk' + ''.join(random.choice(string.ascii_lowercase) for _ in range(6))
        _, i = v.call('POST', f'idgen/identifiersource/{IDGEN}/identifier', {})
        p = v.must(*v.call('POST', 'patient', {'person': {'names': [{'givenName': 'Ivo', 'familyName': fam}], 'gender': 'M', 'birthdate': birth.strftime('%Y-%m-%d')},
                                              'identifiers': [{'identifier': i['identifier'], 'identifierType': OPENMRS_ID, 'location': self.loc, 'preferred': True}]}), 'patient')
        self.d['patients'][key] = {'uuid': p['uuid'], 'name': f'Ivo {fam}', 'orders': {}}
        self.save()
        vis = v.must(*v.call('POST', 'visit', {'patient': p['uuid'], 'visitType': self.vt, 'location': self.loc, 'startDatetime': v.ts(self.t0 - H(15))}), 'visit')
        self.d['visit'].append(vis['uuid'])
        self.d['patients'][key]['visit'] = vis['uuid']
        self.save()

    def orders(self, key, when, specs):
        pt = self.d['patients'][key]
        out = []
        for name, drug, freq, kind in specs:
            u = str(uuid.uuid4())
            pt['orders'][name] = u
            self.d['order'].append(u)
            o = {'uuid': u, 'type': 'drugorder', 'action': 'NEW', 'patient': pt['uuid'], 'careSetting': v.CARE_IN, 'orderer': self.prov, 'drug': v.DRUGS[drug],
                 'quantity': 10, 'quantityUnits': v.TABLET, 'numRefills': 0, 'urgency': 'STAT' if kind == 'STAT' else 'ROUTINE', 'dateActivated': v.ts(when)}
            if kind == 'FREE':
                o.update({'dosingType': 'org.openmrs.FreeTextDosingInstructions', 'dosingInstructions': 'One tablet when the drain is changed (VERIFY33 synthetic)'})
            else:
                o.update({'dosingType': 'org.openmrs.SimpleDosingInstructions', 'dose': 1, 'doseUnits': v.TABLET, 'route': v.ORAL, 'frequency': freq,
                          'asNeeded': kind == 'PRN', 'duration': 5, 'durationUnits': v.DAYS, 'instructions': 'VERIFY33 ui-tester (synthetic)'})
                if kind == 'PRN':
                    o['asNeededCondition'] = 'pain'
            out.append(o)
        e = v.must(*v.call('POST', 'encounter', {'patient': pt['uuid'], 'encounterType': v.ET_ORDER, 'visit': pt['visit'], 'location': self.loc, 'encounterDatetime': v.ts(when),
                                                'orders': out, 'encounterProviders': [{'provider': self.prov, 'encounterRole': v.ROLE_CLINICIAN}]}), 'orders')
        self.d['encounter'].append(e['uuid'])
        self.save()

    def weight(self, key, kg, age):
        pt = self.d['patients'][key]
        o = v.must(*v.call('POST', 'obs', {'person': pt['uuid'], 'concept': WEIGHT, 'value': kg, 'obsDatetime': v.ts(self.t0 - age)}), 'weight')
        self.d['obs'].append(o['uuid'])
        pt['weight'] = {'kg': kg, 'at': v.ts(self.t0 - age), 'ageHours': age.total_seconds() / 3600}
        self.save()


def setup(tag, run):
    s = Set(tag, run)
    t = s.t0
    adult = datetime.datetime(1981, 5, 4)
    q1 = t - M(31)
    s.patient('none', adult)      # nothing due now: once daily started now, plus as needed
    s.orders('none', t - M(2), [('vitc', 'vitc', v.OD, ''), ('para', 'para', v.Q4H, 'PRN')])
    s.patient('stat', adult)      # only a STAT order 14 h old, never given
    s.orders('stat', t - H(14), [('ond', 'ond', v.OD, 'STAT')])
    s.patient('mix', adult)       # every kind of count
    s.orders('mix', t - H(14), [('met', 'met', v.BD, ''), ('ond', 'ond', v.OD, 'STAT'), ('ibu', 'ibu', None, 'FREE')])
    s.orders('mix', t - M(100), [('acet', 'acet', v.Q1H, '')])
    s.orders('mix', q1, [('aml', 'aml', v.Q1H, ''), ('eso', 'eso', v.Q1H, '')])
    m = s.d['patients']['mix']
    a = v.must(*v.call('POST', 'encounter', {'patient': m['uuid'], 'encounterType': v.ET_ADMIT, 'visit': m['visit'], 'location': v.WARD1, 'encounterDatetime': v.ts(t - H(14)),
                                            'encounterProviders': [{'provider': s.prov, 'encounterRole': v.ROLE_CLINICIAN}]}), 'admission')
    s.d['encounter'].append(a['uuid'])
    s.patient('dead', adult)
    s.orders('dead', q1, [('acet', 'acet', v.Q1H, '')])
    c, d = v.call('POST', f"person/{s.d['patients']['dead']['uuid']}", {'dead': True, 'deathDate': v.ts(t - M(1)), 'causeOfDeath': CAUSE})
    v.must(c, d, 'mark deceased')
    kid, inf = t - D(8 * 365), t - D(210)
    for key, birth, kg, age in (('kid45d', kid, 24.5, D(45)), ('kid30d2h', kid, 24.5, D(30) + H(2)), ('kid10d', kid, 25.1, D(10)), ('kidNone', kid, None, None),
                                ('inf8d', inf, 7.9, D(8) + H(3)), ('inf29d', inf, 7.4, D(29)), ('inf5d', inf, 8.1, D(5))):
        s.patient(key, birth)
        if kg:
            s.weight(key, kg, age)
        s.orders(key, q1, [('acet', 'acet', v.Q1H, ''), ('oxy', 'oxy', v.Q1H, '')])
    order_patients(s, adult, q1)
    print(tag, {k: p['name'] for k, p in s.d['patients'].items()})


def order_patients(s, adult, q1):
    # order regression: outpatient orders, because the full system lists only those
    v.CARE_IN = v.CARE_OUT
    for key in ('phone', 'full'):
        s.patient(key, adult)
        s.orders(key, q1, [('acet', 'acet', v.Q1H, ''), ('aml', 'aml', v.OD, ''), ('ome', 'ome', v.OD, '')]
                 # the as-needed order only for the renewal probe: the order test signs Paracetamol itself
                 + ([('para', 'para', v.Q4H, 'PRN')] if s.d['tag'].startswith('extra') else []))


def orders(tag, run):
    s = Set(tag, run)
    order_patients(s, datetime.datetime(1981, 5, 4), s.t0 - M(31))
    print(tag, {k: p['name'] for k, p in s.d['patients'].items()})


def missed(tag, run):
    # one daily medicine whose 08:00 (India time) dose today was never recorded; meaningful between 20:00 and 08:00 India time
    s = Set(tag, run)
    s.patient('missed', datetime.datetime(1981, 5, 4))
    s.orders('missed', s.t0 - H(14), [('aml', 'aml', v.OD, '')])
    print(s.d['patients']['missed'])


def lis(tag, run):
    """A second verify32 fixture P gets one more order (Lisinopril 10 mg): every hour from 100 min ago = one overdue + one due slot."""
    fx = json.load(open(os.path.join(run, f'fixtures-{tag}.json')))
    s = Set(f'lis-{tag}', run)
    s.d['patients']['P'] = {'uuid': fx['P']['uuid'], 'name': fx['P']['name'], 'visit': fx['P']['visit'], 'orders': {}, 'shared': True}
    drug = v.sql("select uuid, name from drug where retired = 0 and name = 'Lisinopril 10 mg' limit 1")[0]
    v.DRUGS['lis'] = drug[0]
    s.orders('P', s.t0 - M(100), [('lis', 'lis', v.Q1H, '')])
    s.d['lisName'] = drug[1]
    s.save()
    print(drug[1])


def cleanup(run):
    v.cleanup(run)
    for f in sorted(os.listdir(run)):
        if not f.startswith('v33-') or not f.endswith('.json'):
            continue
        d = json.load(open(os.path.join(run, f)))
        mine = [p for p in d['patients'].values() if not p.get('shared')]
        print('---', f)
        for p in mine:
            nm = v.sql(f"select n.given_name, n.family_name from person_name n join person p on p.person_id = n.person_id where p.uuid = '{p['uuid']}' and n.voided = 0")
            if nm and not nm[0][1].startswith('Zzvk'):
                raise SystemExit('refusing: not a VERIFY33 patient')
            for (e,) in v.sql(f"select e.uuid from encounter e join person p on p.person_id = e.patient_id where e.voided = 0 and p.uuid = '{p['uuid']}'"):
                c = v.call('DELETE', f'encounter/{e}?reason=VERIFY33%20cleanup')[0]
                if c not in (200, 204):
                    print('  encounter', e, c)
            for (o,) in v.sql(f"select o.uuid from obs o join person p on p.person_id = o.person_id where o.voided = 0 and o.obs_group_id is null and p.uuid = '{p['uuid']}'"):
                v.call('DELETE', f'obs/{o}?reason=VERIFY33%20cleanup')
            v.call('DELETE', f"visit/{p['visit']}?reason=VERIFY33%20cleanup")
            print('  patient', p['name'], v.call('DELETE', f"patient/{p['uuid']}?reason=VERIFY33%20cleanup")[0])
        ids = ','.join("'%s'" % p['uuid'] for p in mine) or "''"
        sub = f'(select person_id from person where uuid in ({ids}))'
        print('  left (patients, visits, encounters, orders, obs):', v.sql(
            f"select (select count(*) from patient where voided = 0 and patient_id in {sub}), (select count(*) from visit where voided = 0 and patient_id in {sub}),"
            f"(select count(*) from encounter where voided = 0 and patient_id in {sub}), (select count(*) from orders where voided = 0 and patient_id in {sub}),"
            f"(select count(*) from obs where voided = 0 and person_id in {sub})"))


if __name__ == '__main__':
    {'missed': lambda: missed(sys.argv[2], sys.argv[3]), 'setup': lambda: setup(sys.argv[2], sys.argv[3]), 'orders': lambda: orders(sys.argv[2], sys.argv[3]), 'lis': lambda: lis(sys.argv[2], sys.argv[3]), 'cleanup': lambda: cleanup(sys.argv[2])}[sys.argv[1]]()
