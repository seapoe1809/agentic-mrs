#!/usr/bin/env python3
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""README screenshot fixtures (docs/readme-draft/shots.yaml). Dev DB only, SYNTHETIC only: the seeded "Test Scenario-*"
patients, generated fictitious staff ("Test Asha-Readme", "Test Ben-Readme", "Test Orderer-Readme"), test numbers, the
fictitious state "Testland". Every row it makes is listed in <run>/readme-created.json and is voided / retired / withdrawn by
`cleanup` (never purged). `setup` is idempotent: a fixture that is still live is reused, a missing or retired one is made again.

  python3 -I tests/e2e/tools/readme_shots_data.py setup   <run dir> [part ...]   -> <run dir>/readme-fixture.json
  python3 -I tests/e2e/tools/readme_shots_data.py status  <run dir>              -> what is live (JSON)
  python3 -I tests/e2e/tools/readme_shots_data.py cleanup <run dir>              -> void / retire / withdraw everything recorded
Parts (default all): base visit orders ack cosign stop supervised consult templates blocked cred mar
  base        patients by name (DMHTN, CritK, Ward), persona providers, the doctor / nurse npub (messenger route)
  visit       an open visit on DMHTN (New order, Request stop, notes; voided by cleanup)
  orders      doctor's synthetic Omeprazole order on DMHTN (encounter, no visit)
  ack         nurse acknowledges it (clinician/07)
  cosign      nurse pending NEW order on DMHTN, cosigner = doctor (clinician/04)
  stop        nurse stop request (DISCONTINUE the Omeprazole order, "Synthetic: patient reports dizziness") (clinician/05)
  supervised  mid-level note on DMHTN with the doctor as supervisor (clinician/06)
  consult     doctor -> Clinical pharmacy consult on DMHTN (documentation/03)
  templates   one medicine + one lab order template (clinician/01, 02)
  blocked     synthetic doctor "Test Orderer-Readme" + own login, ordering = Not credentialed (clinician/03); the shared doctor
              login is never touched. The login is printed as a username only; its password is the dev persona password.
  cred        two fictitious staff with credentials (licence < 90 days, DEA, expired BLS, application, reference) (credentialing/*)
  mar         tools/verify32_data.py setup g in <run>/mar (MAR patient P: Oxycodone due, "Dressing change left forearm") (nursing/*)
"""
import datetime, json, os, subprocess, sys, uuid
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import verify32_data as v  # noqa: E402
import verify40_data as w  # noqa: E402
import verify43_data as x  # noqa: E402

WORDS = 'README screenshot (synthetic)'
PHARMACY = 'a9e1c072-0000-4000-8000-00000000001b'
NPUB_ATTR = 'a9e1c021-0000-4000-8000-000000000001'  # provider attribute 'Nostr public key' (make seed-nostr)
PATIENTS = {'DMHTN': 'Test Scenario-DMHTN', 'CRITK': 'Test Scenario-CritK', 'WARD': 'Test Scenario-Ward'}
call = x.call
HEX = set('0123456789abcdef-')
ids = lambda xs: ','.join("'%s'" % u for u in xs if u and set(u) <= HEX) or "''"


class Run:
    def __init__(self, run):
        os.makedirs(run, exist_ok=True)
        self.run = run
        self.cf = os.path.join(run, 'readme-created.json')
        self.ff = os.path.join(run, 'readme-fixture.json')
        self.created = json.load(open(self.cf)) if os.path.exists(self.cf) else {}
        self.fx = json.load(open(self.ff)) if os.path.exists(self.ff) else {}

    def add(self, kind, val):
        self.created.setdefault(kind, [])
        if val not in self.created[kind]:
            self.created[kind].append(val)
        json.dump(self.created, open(self.cf, 'w'), indent=1)

    def put(self, key, val):
        self.fx[key] = val
        self.fx['at'] = v.ts(v.now())
        json.dump(self.fx, open(self.ff, 'w'), indent=1)


class Sink:
    """Stands in for verify43_data.Reg (that helper's own record file is not used; Run.add records everything)."""
    def add(self, k, val):
        pass


def one(q):
    r = v.sql(q)
    return r[0][0] if r and r[0] else None


# ------------------------------------------------------------------------------------------------ parts
def base(R):
    pats = {}
    for k, name in PATIENTS.items():
        _, j = call('GET', f"patient?q={name.replace(' ', '%20')}&v=custom:(uuid,display)&limit=10")
        hit = [p for p in (j or {}).get('results', []) if p['display'].endswith(' - ' + name)]
        pats[k] = {'uuid': hit[0]['uuid'], 'name': name} if hit else None
    prov = {u: x.provider_of(u) for u in ('doctor', 'nurse', 'midlevel', 'pharmacist')}
    # Nostr public keys (npub, public by design) for the /messages/{npub} route; never the secret key
    npub = {}
    for u in ('doctor', 'nurse'):
        npub[u] = one("select pa.value_reference from provider_attribute pa join provider_attribute_type t on t.provider_attribute_type_id = pa.attribute_type_id "
                      f"join provider p on p.provider_id = pa.provider_id where p.uuid = '{prov[u]}' and pa.voided = 0 and t.uuid = '{NPUB_ATTR}' limit 1")
    R.put('patients', pats)
    R.put('prov', prov)
    R.put('npub', npub)
    return pats, prov


def visit(R, pats):
    # an open visit on DMHTN: without one, New order opens "Start a visit to place an order?" over the screen
    u = R.fx.get('visit')
    pid = pats['DMHTN']['uuid']
    if u and one(f"select count(*) from visit where uuid = '{u}' and voided = 0 and date_stopped is null") == '1':
        return
    u = x.visit(Sink(), pid)
    R.add('visit', u)
    R.put('visit', u)


def order_live(o):
    return bool(o) and one(f"select count(*) from orders where uuid = '{o}' and voided = 0 and date_stopped is null") == '1'


def encounter(R, who, pid, providers, orders=(), obs=(), et=v.ET_ORDER, ago=30):
    body = {'patient': pid, 'encounterType': et, 'location': x.LOC(), 'encounterDatetime': v.ts(v.now() - datetime.timedelta(seconds=ago)),
            'encounterProviders': [{'provider': p, 'encounterRole': r} for p, r in providers], 'obs': list(obs), 'orders': list(orders)}
    c, e = call('POST', 'encounter?v=custom:(uuid,orders:(uuid))', body, who=who)
    if c in (200, 201):
        R.add('encounter', e['uuid'])
    return c, e


def orders(R, pats, prov):
    o = (R.fx.get('order') or {}).get('uuid')
    if order_live(o):
        return o
    pid = pats['DMHTN']['uuid']
    d = x.drug(pid, prov['doctor'], 'ome', '', freq=v.OD)
    d['instructions'] = '1 tablet once a day before breakfast (synthetic)'
    c, e = encounter(R, 'doctor', pid, [(prov['doctor'], x.CLIN)], [d])
    v.must(c, e, 'doctor order on DMHTN')
    R.put('order', {'uuid': d['uuid'], 'drug': 'Omeprazole Co 20mg', 'encounter': e['uuid']})
    return d['uuid']


def ack(R, order):
    a = R.fx.get('ack')
    if a and one(f"select count(*) from agenticmrs_order_ack where uuid = '{a}' and voided = 0") == '1':
        return a
    c, a = x.ack(Sink(), 'nurse', order, 'nurse')
    if c in (200, 201):
        R.add('ack', ['nurse', a])
        R.put('ack', a)
    else:
        print('ack', c, a)
    return a


def pending_live(pu):
    if not pu:
        return False
    _, j = call('GET', f'agenticmrs/pendingorder/{pu}')
    return (j or {}).get('status') == 'PENDING'


def cosign(R, pats, prov):
    if pending_live(R.fx.get('pendingNew')):
        return
    pid = pats['DMHTN']['uuid']
    o = x.drug(pid, prov['nurse'], 'vitc', '', freq=v.OD)
    o['instructions'] = '1 tablet once a day (synthetic)'
    o.pop('uuid', None)
    pu = str(uuid.uuid4())
    basket = {'patient': pid, 'encounterType': v.ET_ORDER, 'location': x.LOC(), 'encounterProviders': [{'provider': prov['nurse'], 'encounterRole': x.CLIN}],
              'obs': [], 'orders': [o]}
    c, j = call('POST', 'agenticmrs/pendingorder', {'uuid': pu, 'cosigner': prov['doctor'], 'note': 'Started per protocol (synthetic)', 'basket': basket}, who='nurse')
    v.must(c, j, 'pending NEW order')
    R.add('pending', pu)
    R.put('pendingNew', pu)


def stop(R, pats, prov, order):
    if pending_live(R.fx.get('pendingStop')):
        return
    pid = pats['DMHTN']['uuid']
    line = {k: val for k, val in x.stop(pid, prov['nurse'], order, 'ome', 'Synthetic: patient reports dizziness').items() if k != 'drug'}
    pu = str(uuid.uuid4())
    basket = {'patient': pid, 'encounterType': v.ET_ORDER, 'location': x.LOC(), 'encounterProviders': [{'provider': prov['nurse'], 'encounterRole': x.CLIN}],
              'obs': [], 'orders': [line]}
    c, j = call('POST', 'agenticmrs/pendingorder', {'uuid': pu, 'cosigner': prov['doctor'], 'note': 'Please review today (synthetic)', 'basket': basket}, who='nurse')
    v.must(c, j, 'pending stop request')
    R.add('pending', pu)
    R.put('pendingStop', pu)


def supervised(R, pats, prov):
    e = R.fx.get('supervised')
    if e and one(f"select count(*) from encounter where uuid = '{e}' and voided = 0 and encounter_datetime > date_sub(now(), interval 6 day)") == '1':
        return
    pid = pats['DMHTN']['uuid']
    obs = [{'concept': x.NOTE_TEXT, 'value': 'Follow-up: sugars better on the current plan; recheck HbA1c in 3 months (synthetic).', 'person': pid,
            'obsDatetime': v.ts(v.now() - datetime.timedelta(hours=5))}]
    c, j = encounter(R, 'midlevel', pid, [(prov['midlevel'], x.CLIN), (prov['doctor'], x.SUP_ROLE)], obs=obs, et=x.ET_NOTE, ago=5 * 3600)  # before the open visit, so the nurse's cosigner prefill is the doctor of the visit
    v.must(c, j, 'mid-level note under doctor')
    R.put('supervised', j['uuid'])


def consult(R, pats):
    cu = R.fx.get('consult')
    if cu:
        _, j = call('GET', f'agenticmrs/consult/{cu}', who='doctor')
        if (j or {}).get('status') in ('REQUESTED', 'requested', 'OPEN', 'open', 'PENDING'):
            return
    cu = str(uuid.uuid4())
    c, j = call('POST', 'agenticmrs/consult', {'uuid': cu, 'patient': pats['DMHTN']['uuid'], 'service': PHARMACY, 'urgency': 'ROUTINE',
                                               'question': 'Please review metformin and glibenclamide doses with the latest kidney function (synthetic).'}, who='doctor')
    v.must(c, j, 'consult')
    R.add('consult', cu)
    R.put('consult', cu)


TEMPLATES = {
    'drug': {'name': 'Paracetamol 500 mg, 1 tablet every 4 hours when needed (synthetic)', 'drug': v.DRUGS['para'],
             'template': {'type': 'https://openmrs.org/order/template/drug/simple/v1', 'dosingType': 'org.openmrs.SimpleDosingInstructions',
                          'dosingInstructions': {'dose': [{'value': 1, 'default': True}],
                                                 'units': [{'valueCoded': v.TABLET, 'value': 'Tablet', 'default': True}],
                                                 'route': [{'valueCoded': v.ORAL, 'value': 'Oral', 'default': True}],
                                                 'frequency': [{'valueCoded': v.Q4H, 'value': 'Every four hours', 'default': True}],
                                                 'asNeeded': True, 'asNeededCondition': 'pain or fever'},
                          'agenticmrs': {'v': 1, 'kind': 'drug', 'duration': 3, 'durationUnits': v.DAYS, 'replaces': None}}},
    'lab': {'name': 'White blood cells, routine (synthetic)', 'concept': x.WBC,
            'template': {'type': 'agenticmrs/order/template/test/v1', 'agenticmrs': {'v': 1, 'kind': 'lab', 'urgency': 'ROUTINE', 'replaces': None}}},
}


def templates(R):
    out = dict(R.fx.get('templates') or {})
    for k, t in TEMPLATES.items():
        u = out.get(k)
        if u and one(f"select count(*) from order_template where uuid = '{u}' and retired = 0") == '1':
            continue
        # order_template.name is UNIQUE incl. retired rows (BUG-0386): reuse an active row with the name, rename a retired holder
        rows = v.sql(f"select uuid, retired from order_template where name = '{t['name'].replace(chr(39), '')}'")
        act = [r[0] for r in rows if r[1] == '0']
        if act:
            out[k] = act[0]
            R.add('ordertemplate', act[0])
            continue
        for r in rows:
            call('POST', f'ordertemplates/orderTemplate/{r[0]}', {'name': f"{t['name']} (old version {w.iso(w.TODAY)} {r[0][:8]})"}, who='super_admin')
        body = {'name': t['name'], 'description': 'Synthetic example', 'template': json.dumps(t['template'])}
        if k == 'drug':
            body['drug'] = t['drug']
            body['concept'] = one(f"select c.uuid from drug d join concept c on c.concept_id = d.concept_id where d.uuid = '{t['drug']}'")
        else:
            body['concept'] = t['concept']
        c, j = call('POST', 'ordertemplates/orderTemplate', body, who='super_admin')
        v.must(c, j, f'template {k}')
        out[k] = j['uuid']
        R.add('ordertemplate', j['uuid'])
    R.put('templates', out)


def blocked(R):
    b = R.fx.get('blocked')
    if b and one(f"select count(*) from users where uuid = '{b['user']}' and retired = 0") == '1' \
            and one(f"select count(*) from provider where uuid = '{b['provider']}' and retired = 0") == '1':
        pass
    else:
        tag = datetime.datetime.now(datetime.timezone.utc).strftime('%m%d%H%M')
        reg = Sink()
        b = x.staff(reg, 'Orderer-Readme', f'AMRS-README-B{tag}', f'test-readme-blocked-{tag}', 'Organizational: Doctor')
        for k in ('person', 'provider', 'user'):
            R.add(k, b[k])
    c, j = call('POST', f"agenticmrs/credentialing/provider/{b['provider']}/ordering",
                {'privileges': 'not_credentialed', 'reason': 'Licence renewal not yet verified (synthetic)'}, who='super_admin')
    print('blocked ordering', c, (j or {}).get('privileges') if isinstance(j, dict) else j)
    R.add('ordering', b['provider'])
    R.put('blocked', {k: b[k] for k in ('person', 'provider', 'user', 'login', 'name')})


def cred(R):
    out = dict(R.fx.get('cred') or {})
    td = w.TODAY
    day = lambda n: w.iso(td + datetime.timedelta(days=n))
    lic = x.lic_key()
    staff = {'A': ('Asha-Readme', 'AMRS-README-CA', [
        (lic, {'number': 'TEST-MED-2027-0045', 'issuingAuthority': 'Testland Medical Council', 'jurisdiction': 'Testland', 'issuedOn': day(-5 * 365 + 45), 'expiresOn': day(45)}),
        ('dea', {'number': w.dea_number('BA', '271828'), 'jurisdiction': 'Testland', 'issuedOn': day(-700), 'expiresOn': day(400), 'deaSchedules': ['2', '2N', '3', '3N', '4', '5']}),
        ('bls', {'issuedOn': day(-740), 'expiresOn': day(-10)})]),
        'B': ('Ben-Readme', 'AMRS-README-CB', [
            (lic, {'number': 'TEST-NUR-2027-0080', 'issuingAuthority': 'Testland Nursing Council', 'jurisdiction': 'Testland', 'issuedOn': day(-3 * 365 + 80), 'expiresOn': day(80)})])}
    for k, (fam, ident, creds) in staff.items():
        s = out.get(k)
        if s and one(f"select count(*) from provider where uuid = '{s['provider']}' and retired = 0") == '1':
            continue
        pp = w.person_provider(fam, ident if not one(f"select count(*) from provider where identifier = '{ident}'") != '0' else f"{ident}-{uuid.uuid4().hex[:4].upper()}")
        R.add('person', pp['person'])
        R.add('provider', pp['provider'])
        for typ, b in creds:
            cu = str(uuid.uuid4())
            c, j = w.cred('POST', 'credential', dict(b, uuid=cu, provider=pp['provider'], type=typ, status='active', notes=WORDS))
            print('credential', k, typ, c, (j or {}).get('effectiveStatus') if isinstance(j, dict) else str(j)[:200])
            if c in (200, 201):
                R.add('credential', cu)
        if k == 'A':
            c, j = w.cred('POST', 'application', {'uuid': str(uuid.uuid4()), 'provider': pp['provider'], 'kind': 'recredentialing', 'organisation': 'Test General Hospital',
                                                  'submittedOn': day(-10), 'status': 'submitted', 'nextDueOn': day(60), 'notes': WORDS})
            print('application', c)
            if c in (200, 201):
                R.add('application', j['uuid'])
            c, j = w.cred('POST', 'reference', {'uuid': str(uuid.uuid4()), 'provider': pp['provider'], 'refereeName': 'Test Referee-Readme',
                                                'refereeEmail': 'referee.readme@example.org', 'relationship': 'Head of department (synthetic)', 'notes': WORDS})
            print('reference', c)
            if c in (200, 201):
                R.add('reference', j['uuid'])
        out[k] = pp
    R.put('cred', out)


def mar(R):
    run = os.path.join(R.run, 'mar')
    f = os.path.join(run, 'fixtures-g.json')
    if os.path.exists(f):
        fx = json.load(open(f))
        if one(f"select count(*) from visit where uuid = '{fx['P'].get('visit')}' and voided = 0 and date_stopped is null") == '1':
            R.put('mar', {'P': fx['P']['uuid'], 'visit': fx['P']['visit']})
            return
        os.rename(f, f + '.old')  # its rows stay listed in created-g.json for cleanup
    env = dict(os.environ, V32_WORDS='synthetic')
    r = subprocess.run([sys.executable, '-I', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'verify32_data.py'), 'setup', 'g', run],
                       env=env, capture_output=True, text=True)
    print(r.stdout[-600:], r.stderr[-600:])
    fx = json.load(open(f))
    R.put('mar', {'P': fx['P']['uuid'], 'visit': fx['P']['visit']})


PARTS = ['base', 'visit', 'orders', 'ack', 'cosign', 'stop', 'supervised', 'consult', 'templates', 'blocked', 'cred', 'mar']


def setup(run, parts):
    R = Run(run)
    parts = parts or PARTS
    pats, prov = base(R)
    if not pats.get('DMHTN'):
        raise SystemExit('Test Scenario-DMHTN not found: run make seed-scenarios first')
    order = None
    for p in parts:
        try:
            if p == 'orders' or (p in ('ack', 'stop') and not order):
                order = orders(R, pats, prov)
            if p == 'visit':
                visit(R, pats)
            elif p == 'ack':
                ack(R, order)
            elif p == 'cosign':
                cosign(R, pats, prov)
            elif p == 'stop':
                stop(R, pats, prov, order)
            elif p == 'supervised':
                supervised(R, pats, prov)
            elif p == 'consult':
                consult(R, pats)
            elif p == 'templates':
                templates(R)
            elif p == 'blocked':
                blocked(R)
            elif p == 'cred':
                cred(R)
            elif p == 'mar':
                mar(R)
        except SystemExit as e:  # one part failing must not stop the others; the spec skips shots whose fixture is missing
            print(f'PART {p} FAILED: {e}')
            R.put(f'failed_{p}', str(e)[:300])
        else:
            R.fx.pop(f'failed_{p}', None)
            R.put('ok_' + p, True)
    print(json.dumps({k: val for k, val in R.fx.items() if k != 'blocked'}, indent=1))
    print('blocked login:', (R.fx.get('blocked') or {}).get('login'), '(dev persona password)')


def status(run):
    R = Run(run)
    cr = R.created
    print(json.dumps({
        'pending PENDING': one(f"select count(*) from agenticmrs_pending_order where status = 'PENDING' and uuid in ({ids(cr.get('pending', []))})"),
        'encounters live': one(f"select count(*) from encounter where voided = 0 and uuid in ({ids(cr.get('encounter', []))})"),
        'templates live': one(f"select count(*) from order_template where retired = 0 and uuid in ({ids(cr.get('ordertemplate', []))})"),
        'providers live': one(f"select count(*) from provider where retired = 0 and uuid in ({ids(cr.get('provider', []))})"),
        'users live': one(f"select count(*) from users where retired = 0 and uuid in ({ids(cr.get('user', []))})"),
        'credentials live': one(f"select count(*) from agenticmrs_credential where voided = 0 and uuid in ({ids(cr.get('credential', []))})"),
        'acks live': one(f"select count(*) from agenticmrs_order_ack where voided = 0 and uuid in ({ids([a[1] for a in cr.get('ack', [])])})"),
    }, indent=1))


def cleanup(run):
    R = Run(run)
    cr = R.created
    why = 'README%20screenshots%20cleanup'
    for pu in cr.get('pending', []):
        if pending_live(pu):
            print('  withdraw pending', pu, call('POST', f'agenticmrs/pendingorder/{pu}/withdraw', {'reason': 'README screenshots cleanup'}, who='nurse')[0])
    for cu in cr.get('consult', []):
        print('  withdraw consult', cu, call('POST', f'agenticmrs/consult/{cu}/withdraw', {'reason': 'README screenshots cleanup'}, who='doctor')[0])
    for who, a in cr.get('ack', []):
        print('  undo ack', a, call('DELETE', f'agenticmrs/orderack/{a}?reason={why}', who=who)[0])
    for p in cr.get('provider', []):  # active + credentialed first, then retired
        for path, b in (('ordering', {'privileges': 'credentialed', 'reason': 'README cleanup'}), ('reactivate', {'reason': 'README cleanup'})):
            call('POST', f'agenticmrs/credentialing/provider/{p}/{path}', b, who='super_admin')
    for e in cr.get('encounter', []):
        print('  encounter', e, call('DELETE', f'encounter/{e}?reason={why}')[0])
    for u in cr.get('visit', []):
        for (e,) in v.sql(f"select e.uuid from encounter e join visit vv using (visit_id) where e.voided = 0 and vv.uuid = '{u}'"):
            print('  encounter', e, call('DELETE', f'encounter/{e}?reason={why}')[0])
        print('  visit', u, call('DELETE', f'visit/{u}?reason={why}')[0])
    for kind in ('credential', 'application', 'reference'):
        for u in cr.get(kind, []):
            print(' ', kind, u, w.cred('DELETE', f'{kind}/{u}?reason={why}')[0])
    for p in cr.get('provider', []):
        pidq = f"(select provider_id from provider where uuid = '{p}')"
        for table, kind in (('agenticmrs_credential_document', 'document'), ('agenticmrs_credential', 'credential'),
                            ('agenticmrs_credential_application', 'application'), ('agenticmrs_credential_reference', 'reference')):
            for (u,) in v.sql(f"select uuid from {table} where voided = 0 and provider_id = {pidq}"):
                print(' ', kind, u, w.cred('DELETE', f'{kind}/{u}?reason={why}')[0])
    for t in cr.get('ordertemplate', []):
        print('  template', t, call('DELETE', f'ordertemplates/orderTemplate/{t}?reason={why}', who='super_admin')[0])
    for p in cr.get('provider', []):
        print('  provider', p, call('DELETE', f'provider/{p}?reason={why}')[0])
    for u in cr.get('user', []):
        print('  user', u, call('DELETE', f'user/{u}?reason={why}')[0])
    for p in cr.get('person', []):
        print('  person', p, call('DELETE', f'person/{p}?reason={why}')[0])
    if os.path.isdir(os.path.join(run, 'mar')):
        r = subprocess.run([sys.executable, '-I', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'verify32_data.py'), 'cleanup', os.path.join(run, 'mar')],
                           capture_output=True, text=True)
        print(r.stdout[-1500:], r.stderr[-400:])
    status(run)
    if os.path.exists(R.ff):  # the next setup makes fresh fixtures
        os.rename(R.ff, R.ff + '.cleaned-' + datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ'))


if __name__ == '__main__':
    a = sys.argv
    if len(a) < 3:
        raise SystemExit(__doc__)
    {'setup': lambda: setup(a[2], a[3:]), 'status': lambda: status(a[2]), 'cleanup': lambda: cleanup(a[2])}[a[1]]()
