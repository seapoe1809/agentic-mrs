#!/usr/bin/env python3
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""ui-tester VERIFY47-B fixtures (SYNTHETIC; cleanup = verify43_data.py cleanup <run> v47b-<tag>, then `sweep` below).
usage: python3 -I tests/e2e/tools/verify47b_data.py setup <tag> <run dir>  -> v47b-<tag>.json
         python3 -I tests/e2e/tools/verify47b_data.py sweep <run dir>        -> anything named ZZV47B / Fortysevenb still active
  Staff without a login: D (records due yesterday / today / tomorrow, dates = server day), O (one overdue application only),
  S (one record due in 20 days), K (one active record per type), E (empty: scan, refused saves, references).
  Staff with a login (made by persona-credentialer, temporary password dropped): L. Patient P: visit + active amoxicillin order."""
import datetime, json, os, sys, uuid
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import verify40_data as w  # noqa: E402
import verify43_data as d  # noqa: E402

d.WORDS = 'VERIFY47-B ui-tester (synthetic)'
NOTE = d.WORDS
iso = lambda n: (w.TODAY + datetime.timedelta(days=n)).isoformat()


def setup(tag, run):
    os.makedirs(run, exist_ok=True)
    reg = d.Reg(run, f'v47b-{tag}')
    T = tag.upper()
    fx = {'tag': tag, 'today': iso(0)}
    for k, word in (('D', 'Dues'), ('O', 'Overdue'), ('S', 'Soon'), ('K', 'Kinds'), ('E', 'Empty')):
        p = w.person_provider(f'Fortysevenb{word}{T}', f'ZZV47B-{k}-{T}')
        reg.add('person', p['person'])
        reg.add('provider', p['provider'])
        fx[k] = p

    def cred(k, typ, **b):
        u = str(uuid.uuid4())
        body = {'uuid': u, 'provider': fx[k]['provider'], 'type': typ, 'status': 'active', 'notes': NOTE, **b}
        c, j = w.cred('POST', 'credential', body)
        d.v.must(c, j, f'credential {k} {typ}')
        reg.add('credential', u)
        return u

    def app(k, due, kind='recredentialing', org='Test General Hospital'):
        u = str(uuid.uuid4())
        c, j = w.cred('POST', 'application', {'uuid': u, 'provider': fx[k]['provider'], 'kind': kind, 'organisation': org, 'status': 'submitted', 'nextDueOn': iso(due), 'notes': NOTE})
        d.v.must(c, j, f'application {k}')
        return u

    J = {'jurisdiction': 'Testland'}
    fx['D']['rec'] = {
        'credYesterday': cred('D', 'bls', issuedOn=iso(-700), expiresOn=iso(-1)),
        'credToday': cred('D', 'acls', issuedOn=iso(-700), expiresOn=iso(0)),
        'credTomorrow': cred('D', 'malpractice_insurance', number='TEST-POL-47', issuedOn=iso(-360), expiresOn=iso(1), **J),
        'appYesterday': app('D', -1), 'app5': app('D', -5, 'payer_enrolment', 'Test Payer'), 'appTomorrow': app('D', 1, 'hospital_privileges', 'Test Clinic')}
    fx['O']['rec'] = {'app3': app('O', -3)}
    fx['S']['rec'] = {'cred20': cred('S', 'bls', issuedOn=iso(-700), expiresOn=iso(20))}
    fx['K']['rec'] = {
        'medical_licence': cred('K', 'medical_licence', number='TEST-MED-47', issuingAuthority='Test Medical Board', issuedOn=iso(-400), expiresOn=iso(600), **J),
        'nmc_registration': cred('K', 'nmc_registration', number='TEST-NMC-47', issuedOn=iso(-400), verifiedOn=iso(-3), verificationMethod='manual'),
        'board_certification': cred('K', 'board_certification', issuedOn=iso(-400)),
        'bls': cred('K', 'bls', issuedOn=iso(-10), expiresOn=iso(600)),
        'malpractice_insurance': cred('K', 'malpractice_insurance', issuedOn=iso(-10), expiresOn=iso(600)),
        'hospital_privileges': cred('K', 'hospital_privileges', issuedOn=iso(-10)),
        'other': cred('K', 'other', issuedOn=iso(-10))}
    c, j = d.call('POST', 'agenticmrs/credentialing/provider', {'uuid': str(uuid.uuid4()), 'givenName': 'Zzstaff', 'familyName': f'Fortysevenb{T}', 'identifier': f'ZZV47B-L-{T}',
                                                              'persona': 'nurse', 'birthdate': '1982-02-02'}, who='persona-credentialer')
    d.v.must(c, {k: v for k, v in (j or {}).items() if k != 'account'}, 'staff L')
    for k in ('provider', 'person'):
        reg.add(k, j[k]['uuid'])
    reg.add('user', j['account']['uuid'])
    fx['L'] = {'provider': j['provider']['uuid'], 'name': j['provider']['display'], 'username': j['account']['username']}
    pid, ident = d.patient(reg, f'Zzvkfortysevenb{T}')
    vis = d.visit(reg, pid)
    doc = d.provider_of('doctor')
    o = d.drug(pid, doc, 'amox', 'due dose', when=d.now() - datetime.timedelta(hours=2))
    c, e = d.encounter(reg, 'doctor', pid, vis, [(doc, d.CLIN)], [o], when=d.now() - datetime.timedelta(hours=2))
    d.v.must(c, e, 'order')
    fx['P'] = {'uuid': pid, 'name': f'Ivo Zzvkfortysevenb{T}', 'identifier': ident, 'visit': vis}
    licence(fx['E']['name'], os.path.join(run, 'cred-docs', f'licence-{tag}.pdf'))
    json.dump(fx, open(os.path.join(run, f'v47b-{tag}.json'), 'w'), indent=1)
    print(json.dumps(fx, indent=1))


def licence(name, out, number='TEST-MED-004747'):
    """A synthetic licence PDF with a text layer, in the staff member's own name (no holder-name warning)."""
    sys.path.insert(0, os.path.join(d.v.ROOT, 'docker', 'ai-gateway'))
    from tests import minipdf  # noqa: E402
    lines = [x for x in ['STATE MEDICAL BOARD OF TESTLAND', 'Physician and Surgeon License', '', 'This is to certify that', f'Dr. {name}',
                      'is licensed to practise medicine in the State of Testland.', '', f'License Number:  {number}', 'State:  Testland',
                      'Date of Issue:  15 Jan 2024', 'Expiration Date:  March 31, 2028', 'SYNTHETIC TEST DOCUMENT - NOT A REAL LICENSE'] if x]
    os.makedirs(os.path.dirname(out), exist_ok=True)
    open(out, 'wb').write(minipdf.text_pdf([lines]))


def sweep(run):
    v = d.v
    print('active providers:', v.sql("select uuid, identifier from provider where retired = 0 and identifier like 'ZZV47B%'"))
    print('active users:', v.sql("select uuid, username from users where retired = 0 and username like '%fortysevenb%'"))
    print('active persons:', v.sql("select p.uuid, n.family_name from person p join person_name n on n.person_id = p.person_id where p.voided = 0 and n.voided = 0 and (n.family_name like 'Fortysevenb%' or n.family_name like 'Zzvkfortysevenb%')"))
    print('active templates:', v.sql("select uuid, name from order_template where retired = 0 and name like 'ZZ V47B%'"))
    for t in ('agenticmrs_credential', 'agenticmrs_credential_application', 'agenticmrs_credential_reference', 'agenticmrs_credential_document'):
        print(t, v.sql(f"select count(*) from {t} x join provider p on p.provider_id = x.provider_id where x.voided = 0 and p.identifier like 'ZZV47B%'"))


if __name__ == '__main__':
    a = sys.argv
    {'setup': lambda: setup(a[2], a[3]), 'sweep': lambda: sweep(a[2])}[a[1]]()
