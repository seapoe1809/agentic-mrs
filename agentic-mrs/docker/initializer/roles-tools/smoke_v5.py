# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""TASK-0064 v5 runbook step 8 (extended): every persona login's real phone write paths as REST calls, allowed AND refused.

usage: python3 -I smoke_v5.py <persona password file (.personas.local)> <results.jsonl> [--calibrate]
  Logins: doctor, midlevel, nurse, clerk, lab_tech, pharmacist (the 7 `login-*` users minus super_admin = superuser).
  Every path is a write-path-privileges.json path id. A persona-allowed path must succeed (2xx); a path the persona
  must not have must be refused with 403. One synthetic (Synthea) patient per persona, picked with no active visit.
  Admin sets up what the persona needs but does not make (lab order, drug order, queue entry, allergy to delete) and
  voids / deletes EVERYTHING created at the end (also on error). HTTP through the gateway container (host curl needs an
  approval); credentials go on curl's stdin config, never on the command line; the password is never printed.
  --calibrate: same calls, but refused-path rows are informational (for a run on today's wide roles, before apply).
Exit 0 only if every allowed path succeeded and every refused path got 403 (KNOWN rows never fail the run).
"""
import datetime, json, os, subprocess, sys, tempfile, time, uuid, zlib, struct

GW = 'agenticmrs-gateway-1'
REST, FHIR = 'http://localhost/openmrs/ws/rest/v1/', 'http://localhost/openmrs/ws/fhir2/R4/'
# SEC[P2|SECRETS|SEC-0007]: dev-default admin credentials used for the local dev stack only (same as Makefile); read from a secret store before any shared use
ADMIN = 'admin:Admin123'
pw = json.load(open(sys.argv[1]))['password']
out = open(sys.argv[2], 'a')
CALIBRATE = '--calibrate' in sys.argv
RUN = datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ')
GW_DIR = f'/tmp/agenticmrs-smoke-v5-{RUN}'

# metadata (read 2026-12-19 from the dev server, admin GET; CIEL + RefApp demo uuids)
ET = {'vitals': '67a71486-1a54-468f-ac3e-7091a9a79584', 'note': 'd7151f82-c1f3-4152-a605-2f9ea7414a79',
      'order': '39da3525-afe4-45ff-8977-c53b7b359158'}
C_WEIGHT, C_NOTE, C_HB = '5089AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', '162169AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', '21AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
ALLERGENS = ['71617AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', '73667AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', '162298AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
             '162301AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', '162305AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', '162299AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA']
SEV_MILD, REACTION = '1498AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', '121629AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
CARE_OUT, CARE_IN = '6f0c9a92-6f24-11e3-af88-005056821db0', 'c365e560-c3ec-11e3-9c1a-0800200c9a66'
QUEUE = 'd692a223-e140-11ee-bad2-0242ac120002'  # Outpatient Triage
Q_WAITING, Q_INSERVICE, Q_PRIO = ('51ae5e4d-b72b-4912-bf31-a17efb690aeb', 'ca7494ae-437f-4fd0-8aae-b88b9a2ba47d',
                                  'f4620bfa-3625-4883-bd3f-84c2cce14470')
ROLE_CLINICIAN = '240b26f9-dd88-4172-823d-4a8bfeb7841f'
DRUG = 'dfd36a48-1946-454c-bc04-8dc7cada7120'  # Acetaminophen 325 mg
FULFILLER_URL = 'http://fhir.openmrs.org/ext/medicationrequest/fulfillerstatus'

now = lambda: datetime.datetime.now(datetime.timezone.utc)
ts = lambda d: d.strftime('%Y-%m-%dT%H:%M:%S.000+0000')


def call(method, url, body=None, auth=ADMIN, ctype='application/json', form=None):
    """one curl in the gateway container. form = list of ('-F'|'--form-string', 'k=v') for multipart."""
    cmd = ['docker', 'exec', '-i', GW, 'curl', '-s', '-X', method, '-w', '\n%{http_code}', '-K', '-']
    if form is not None:
        for flag, kv in form:
            cmd += [flag, kv]
    elif body is not None:
        cmd += ['-H', 'Content-Type: ' + ctype, '--data-binary', json.dumps(body)]  # synthetic data only
    cmd.append(url if url.startswith('http') else REST + url)
    r = subprocess.run(cmd, input=f'user = "{auth}"\n'.encode(), capture_output=True, check=True).stdout.decode()
    text, _, code = r.rpartition('\n')
    try:
        data = json.loads(text) if text.strip() else None
    except ValueError:
        data = text[:300]
    return int(code), data


def short(d):
    if isinstance(d, dict) and 'error' in d:
        e = d['error']
        if not isinstance(e, dict):
            return str(e)[:200]
        extra = json.dumps({k: e[k] for k in ('fieldErrors', 'globalErrors') if e.get(k)})[:300]
        return ((e.get('message') or '')[:200] + (' ' + extra if extra != '{}' else ''))
    if isinstance(d, dict) and d.get('resourceType') == 'OperationOutcome':
        return '; '.join((i.get('diagnostics') or '')[:150] for i in d.get('issue') or [])
    return str(d)[:200]


results, ok = [], True


def rec(persona, path, step, code, expect, data=None, known=None):
    """expect 'ok' (2xx) or 403. KNOWN rows (parked owner decisions) never fail the run."""
    global ok
    # a refusal is 403, or a privilege error that the REST converter / HAPI FHIR wraps as 400 / 500 (still refused by
    # the server's privilege check: body says 'Privileges required'); recorded as refusedAs so it stays visible
    wrapped = expect == 403 and code in (400, 500) and 'Privileges required' in json.dumps(data or '')
    passed = (200 <= code < 300) if expect == 'ok' else (code == expect or wrapped)
    row = {'ts': now().isoformat(timespec='seconds'), 'run': RUN, 'persona': persona, 'path': path, 'step': step,
           'status': code, 'expect': '2xx' if expect == 'ok' else expect, 'pass': passed}
    if not passed or known or wrapped:
        row['body'] = short(data)
    if wrapped:
        row['refusedAs'] = f'{code} wrapping a privilege error'
    if known:
        row['known'] = known
    elif expect != 'ok' and CALIBRATE:
        row['calibrate'] = 'refused-path row informational (roles not applied)'
    else:
        ok &= passed
    out.write(json.dumps(row) + '\n'); out.flush(); results.append(row)
    print(('PASS ' if passed else ('KNOWN ' if known else ('INFO ' if expect != 'ok' and CALIBRATE else 'FAIL '))) +
          f"{persona:10} {path:24} {step:42} {code} (expect {row['expect']})" + ('' if passed else '  ' + row.get('body', '')))
    return passed


def P(login):
    return f'{login}:{pw}'


created = {'dispense': [], 'attachment': [], 'allergy': [], 'queue': [], 'encounter': [], 'visit': []}


def provider_of(login):
    _, s = call('GET', 'session', auth=P(login))
    return ((s or {}).get('currentProvider') or {}).get('uuid')


def pick_patients(n):
    """Synthea patients with no active visit (admin read)."""
    found = []
    for q in ('Ma', 'An', 'Jo', 'Le', 'Ro', 'Sa'):
        _, pts = call('GET', f'patient?q={q}&limit=30&v=custom:(uuid,display)')
        for p in (pts or {}).get('results') or []:
            if p['uuid'] in found:
                continue
            _, v = call('GET', f"visit?patient={p['uuid']}&includeInactive=false&v=custom:(uuid)")
            if not (v or {}).get('results'):
                found.append(p['uuid'])
            if len(found) == n:
                return found
    raise SystemExit('not enough patients without an active visit')


def free_allergen(patient):
    _, a = call('GET', f'patient/{patient}/allergy?v=custom:(allergen:(codedAllergen:(uuid)))')
    have = {((x.get('allergen') or {}).get('codedAllergen') or {}).get('uuid') for x in (a or {}).get('results') or []}
    return [c for c in ALLERGENS if c not in have]


def allergy_body(allergen):
    return {'allergen': {'allergenType': 'DRUG', 'codedAllergen': {'uuid': allergen}}, 'severity': {'uuid': SEV_MILD},
            'reactions': [{'reaction': {'uuid': REACTION}}], 'comment': 'TASK-0064 v5 smoke (synthetic)'}


def enc_body(patient, visit, etype, obs, provider, orders=None):
    b = {'patient': patient, 'encounterType': etype, 'location': LOCATION, 'visit': visit,
         'encounterDatetime': ts(now() - datetime.timedelta(minutes=15)), 'obs': obs}
    if provider:
        b['encounterProviders'] = [{'provider': provider, 'encounterRole': ROLE_CLINICIAN}]
    if orders:
        b['orders'] = orders
    return b


def test_order(patient, provider):
    return {'type': 'testorder', 'concept': C_HB, 'patient': patient, 'careSetting': CARE_OUT, 'orderer': provider}


def png_bytes():
    raw = b'\x00\xff\xff\xff'  # 1x1 white RGB, filter byte 0
    chunk = lambda t, d: struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
    return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', 1, 1, 8, 2, 0, 0, 0))
            + chunk(b'IDAT', zlib.compress(raw)) + chunk(b'IEND', b''))


def pdf_bytes():
    objs = [b'<< /Type /Catalog /Pages 2 0 R >>', b'<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
            b'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 72 72] >>']
    body, offs = b'%PDF-1.4\n', []
    for i, o in enumerate(objs, 1):
        offs.append(len(body)); body += b'%d 0 obj\n' % i + o + b'\nendobj\n'
    x = len(body)
    body += b'xref\n0 %d\n0000000000 65535 f \n' % (len(objs) + 1) + b''.join(b'%010d 00000 n \n' % o for o in offs)
    return body + b'trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n' % (len(objs) + 1, x)


def stage_files():
    d = tempfile.mkdtemp(prefix='smoke-v5-')
    open(os.path.join(d, 'smoke-v5.png'), 'wb').write(png_bytes())
    open(os.path.join(d, 'smoke-v5.pdf'), 'wb').write(pdf_bytes())
    subprocess.run(['docker', 'exec', GW, 'mkdir', '-p', GW_DIR], check=True)
    for f in ('smoke-v5.png', 'smoke-v5.pdf'):
        subprocess.run(['docker', 'cp', '-q', os.path.join(d, f), f'{GW}:{GW_DIR}/{f}'], check=True)


def upload(login, patient, visit, kind):
    f, mime = ('smoke-v5.png', 'image/png') if kind == 'png' else ('smoke-v5.pdf', 'application/pdf')
    form = [('--form-string', f'fileCaption=TASK-0064 v5 smoke {kind} (synthetic)'), ('--form-string', f'patient={patient}')]
    if visit:
        form.append(('--form-string', f'visit={visit}'))
    form.append(('-F', f'file=@{GW_DIR}/{f};type={mime}'))
    code, d = call('POST', 'attachment', auth=P(login), form=form)
    if 200 <= code < 300 and isinstance(d, dict) and d.get('uuid'):
        created['attachment'].append(d['uuid'])
    return code, d


def visit_flow(login, patient, can_clinical, can_order, can_remove_allergy):
    """doctor / midlevel / nurse / clerk: visit start -> encounters -> allergy -> order -> queue -> attachments -> end."""
    prov = provider_of(login)
    code, v = call('POST', 'visit', {'patient': patient, 'visitType': VISIT_TYPE, 'location': LOCATION,
                                     'startDatetime': ts(now() - datetime.timedelta(minutes=30))}, P(login))
    rec(login, 'VISIT_CREATE', 'visit.start POST /visit', code, 'ok', v)
    if not (200 <= code < 300):
        code, v = call('POST', 'visit', {'patient': patient, 'visitType': VISIT_TYPE, 'location': LOCATION,
                                         'startDatetime': ts(now() - datetime.timedelta(minutes=30))})
    visit = v['uuid']; created['visit'].append(visit)
    if can_clinical:
        code, e = call('POST', 'encounter', enc_body(patient, visit, ET['vitals'], [{'concept': C_WEIGHT, 'value': 70.5}], prov), P(login))
        rec(login, 'ENCOUNTER_CREATE', 'vitals.save POST /encounter + obs', code, 'ok', e)
        if 200 <= code < 300:
            created['encounter'].append(e['uuid'])
    code, e = call('POST', 'encounter', enc_body(patient, visit, ET['note'], [{'concept': C_NOTE, 'value': 'TASK-0064 v5 smoke note (synthetic)'}], prov), P(login))
    rec(login, 'ENCOUNTER_CREATE', 'note.save POST /encounter + obs', code, 'ok', e)
    if 200 <= code < 300:
        created['encounter'].append(e['uuid'])
    al = free_allergen(patient)
    code, a = call('POST', f'patient/{patient}/allergy', allergy_body(al[0]), P(login))
    rec(login, 'ALLERGY_SAVE', 'allergy.add POST /patient/{p}/allergy', code, 'ok' if can_clinical else 403, a)
    if 200 <= code < 300:
        created['allergy'].append((patient, a['uuid']))
    if can_clinical:
        aid = a['uuid'] if 200 <= code < 300 else None
        if aid is None:
            _, a2 = call('POST', f'patient/{patient}/allergy', allergy_body(al[1])); aid = a2['uuid']
            created['allergy'].append((patient, aid))
        code, d = call('DELETE', f'patient/{patient}/allergy/{aid}', auth=P(login))
        rec(login, 'ALLERGY_VOID', 'allergy.delete DELETE /patient/{p}/allergy/{a}', code, 'ok' if can_remove_allergy else 403, d)
    code, e = call('POST', 'encounter', enc_body(patient, visit, ET['order'], [], prov or ADMIN_PROVIDER,
                                               [test_order(patient, prov or ADMIN_PROVIDER)]), P(login))
    rec(login, 'ORDER_CREATE', 'order.new POST /encounter + testorder', code, 'ok' if can_order else 403, e)
    if 200 <= code < 300:
        created['encounter'].append(e['uuid'])
    code, q = call('POST', 'visit-queue-entry', {'visit': {'uuid': visit}, 'queueEntry': {
        'status': {'uuid': Q_WAITING}, 'priority': {'uuid': Q_PRIO}, 'queue': {'uuid': QUEUE},
        'patient': {'uuid': patient}, 'startedAt': ts(now() - datetime.timedelta(minutes=5))}}, P(login))
    rec(login, 'QUEUE_ADD', 'queue.add POST /visit-queue-entry', code, 'ok', q)
    qe = qe_uuid(q)
    if qe:
        created['queue'].append(qe)
        code, t = call('POST', 'queue-entry/transition', {'queueEntryToTransition': qe, 'newStatus': Q_INSERVICE,
                                                          'transitionDate': (now() - datetime.timedelta(minutes=2)).strftime('%Y-%m-%dT%H:%M:%S.000Z')}, P(login))
        rec(login, 'QUEUE_TRANSITION', 'queue.callIn POST /queue-entry/transition', code, 'ok', t)
        if isinstance(t, dict) and t.get('uuid'):
            created['queue'].append(t['uuid'])
    for kind in ('png', 'pdf'):
        code, d = upload(login, patient, visit, kind)
        rec(login, 'ATTACHMENT_UPLOAD_VISIT', f'record.add POST /attachment ({kind})', code, 'ok', d)
    code, d = call('GET', f'attachment?patient={patient}&includeEncounterless=true', auth=P(login))
    n = len((d or {}).get('results') or []) if isinstance(d, dict) else 0
    rec(login, 'ATTACHMENT_LIST', f'record list GET /attachment ({n} rows)', code, 'ok', d,
        known=None if login != 'clerk' else 'clerk Get Observations not granted (BUG-0113, owner decision parked)')
    # queue VisitWithQueueEntriesSaveHandler sets endedAt = stopDatetime on the open entry; the DB stores whole seconds,
    # so a stop within ~1 s of the transition fails 'endedAt should be after the startedAt date' (400, a timing artefact
    # seen on the pre-apply wide roles too). Keep >= 3 s between the transition and the stop.
    time.sleep(4)
    code, d = call('POST', f'visit/{visit}', {'stopDatetime': ts(now() - datetime.timedelta(seconds=1))}, P(login))
    rec(login, 'VISIT_END', 'visit.end POST /visit/{v} stopDatetime', code, 'ok', d)
    return visit


def qe_uuid(q):
    """POST /visit-queue-entry answers the legacy visit-queue-entry shape: queueEntry.uuid, else the top-level uuid."""
    if not isinstance(q, dict):
        return None
    return ((q.get('queueEntry') or {}).get('uuid')) or q.get('uuid')


def admin_visit(patient):
    _, v = call('POST', 'visit', {'patient': patient, 'visitType': VISIT_TYPE, 'location': LOCATION,
                                  'startDatetime': ts(now() - datetime.timedelta(minutes=30))})
    created['visit'].append(v['uuid'])
    return v['uuid']


def admin_queue(patient, visit):
    _, q = call('POST', 'visit-queue-entry', {'visit': {'uuid': visit}, 'queueEntry': {
        'status': {'uuid': Q_WAITING}, 'priority': {'uuid': Q_PRIO}, 'queue': {'uuid': QUEUE},
        'patient': {'uuid': patient}, 'startedAt': ts(now() - datetime.timedelta(minutes=5))}})
    qe = qe_uuid(q)
    created['queue'].append(qe)
    return qe


def admin_allergy(patient, allergen):
    _, a = call('POST', f'patient/{patient}/allergy', allergy_body(allergen))
    created['allergy'].append((patient, a['uuid']))
    return a['uuid']


def transition(login, qe, expect='ok'):
    code, t = call('POST', 'queue-entry/transition', {'queueEntryToTransition': qe, 'newStatus': Q_INSERVICE,
                                                      'transitionDate': (now() - datetime.timedelta(minutes=2)).strftime('%Y-%m-%dT%H:%M:%S.000Z')}, P(login))
    rec(login, 'QUEUE_TRANSITION', 'queue.callIn POST /queue-entry/transition', code, expect, t)
    if isinstance(t, dict) and t.get('uuid'):
        created['queue'].append(t['uuid'])


def lab_flow(patient):
    login = 'lab_tech'
    visit = admin_visit(patient)
    _, e = call('POST', 'encounter', enc_body(patient, visit, ET['order'], [], ADMIN_PROVIDER, [test_order(patient, ADMIN_PROVIDER)]))
    created['encounter'].append(e['uuid'])
    order = e['orders'][0]['uuid']
    qe = admin_queue(patient, visit)
    al = admin_allergy(patient, free_allergen(patient)[0])
    code, d = call('POST', f'order/{order}/fulfillerdetails/', {'fulfillerStatus': 'IN_PROGRESS'}, P(login))
    rec(login, 'ORDER_FULFILLER', 'lab.start POST /order/{o}/fulfillerdetails', code, 'ok', d)
    code, d = call('POST', f"encounter/{e['uuid']}", {'obs': [{'concept': C_HB, 'value': 13.1, 'order': order, 'person': patient,
                                                               'obsDatetime': ts(now() - datetime.timedelta(minutes=4))}]}, P(login))
    rec(login, 'ENCOUNTER_UPDATE', 'lab.enterResults POST /encounter/{e} obs', code, 'ok', d)
    code, d = call('POST', f'order/{order}/fulfillerdetails/', {'fulfillerStatus': 'COMPLETED'}, P(login))
    rec(login, 'ORDER_FULFILLER', 'lab.enterResults fulfiller COMPLETED', code, 'ok', d)
    transition(login, qe)
    for kind in ('png', 'pdf'):
        code, d = upload(login, patient, visit, kind)
        rec(login, 'ATTACHMENT_UPLOAD_VISIT', f'result.add POST /attachment ({kind})', code, 'ok', d)
    code, d = call('GET', f'attachment?patient={patient}&includeEncounterless=true', auth=P(login))
    rec(login, 'ATTACHMENT_LIST', f"result list GET /attachment ({len((d or {}).get('results') or []) if isinstance(d, dict) else 0} rows)", code, 'ok', d)
    # refused
    code, d = call('POST', f'patient/{patient}/allergy', allergy_body(free_allergen(patient)[0]), P(login))
    rec(login, 'ALLERGY_SAVE', 'must-not: allergy add', code, 403, d)
    if 200 <= code < 300:
        created['allergy'].append((patient, d['uuid']))
    code, d = call('DELETE', f'patient/{patient}/allergy/{al}', auth=P(login))
    rec(login, 'ALLERGY_VOID', 'must-not: allergy delete', code, 403, d)
    code, d = call('POST', 'encounter', enc_body(patient, visit, ET['order'], [], ADMIN_PROVIDER, [test_order(patient, ADMIN_PROVIDER)]), P(login))
    rec(login, 'ORDER_CREATE', 'must-not: order save (Add Orders)', code, 403, d)
    if 200 <= code < 300:
        created['encounter'].append(d['uuid'])
    code, d = call('POST', 'visit', {'patient': SPARE, 'visitType': VISIT_TYPE, 'location': LOCATION,
                                     'startDatetime': ts(now() - datetime.timedelta(minutes=3))}, P(login))
    rec(login, 'VISIT_CREATE', 'must-not: visit start (Add Visits, spare patient)', code, 403, d)
    if 200 <= code < 300:
        created['visit'].append(d['uuid'])
    return visit, e['uuid']


def pharm_flow(patient):
    login = 'pharmacist'
    prov = provider_of(login)
    visit = admin_visit(patient)
    drug_order = {'type': 'drugorder', 'drug': DRUG, 'patient': patient, 'careSetting': CARE_IN, 'orderer': ADMIN_PROVIDER,
                  'dosingType': 'org.openmrs.FreeTextDosingInstructions', 'dosingInstructions': 'TASK-0064 v5 smoke (synthetic)'}
    code, e = call('POST', 'encounter', enc_body(patient, visit, ET['order'], [], ADMIN_PROVIDER, [drug_order]))
    if not (200 <= code < 300):
        raise SystemExit('admin drug order setup failed: %s %s' % (code, short(e)))
    created['encounter'].append(e['uuid'])
    order = e['orders'][0]['uuid']
    qe = admin_queue(patient, visit)
    al = admin_allergy(patient, free_allergen(patient)[0])
    code, mr = call('GET', FHIR + f'MedicationRequest/{order}', auth=P(login))
    rec(login, 'DISPENSE_READ', 'dispense list GET MedicationRequest/{o}', code, 'ok', mr)
    code, d = call('GET', FHIR + f'MedicationDispense?patient={patient}', auth=P(login))
    rec(login, 'DISPENSE_READ', 'dispense history GET MedicationDispense', code, 'ok', d)
    base = {'resourceType': 'MedicationDispense', 'authorizingPrescription': [{'reference': f'MedicationRequest/{order}', 'type': 'MedicationRequest'}],
            'medicationReference': (mr or {}).get('medicationReference'), 'subject': (mr or {}).get('subject'),
            'whenHandedOver': now().strftime('%Y-%m-%dT%H:%M:%S+00:00'), 'whenPrepared': now().strftime('%Y-%m-%dT%H:%M:%S+00:00')}
    if prov:
        base['performer'] = [{'actor': {'reference': f'Practitioner/{prov}'}}]
    for step, extra in (('dispense.pause MedicationDispense on-hold', {'status': 'on-hold'}),
                        ('dispense.dispense MedicationDispense completed', {'status': 'completed', 'substitution': {'wasSubstituted': False}})):
        code, d = call('POST', FHIR + 'MedicationDispense', dict(base, **extra), P(login), ctype='application/fhir+json')
        rec(login, 'DISPENSE_CREATE', step, code, 'ok', d)
        if 200 <= code < 300 and isinstance(d, dict) and d.get('id'):
            created['dispense'].append(d['id'])
    for step, val in (('dispense.pause PATCH MedicationRequest ON_HOLD', 'ON_HOLD'), ('dispense resume PATCH status null', None)):
        code, d = call('PATCH', FHIR + f'MedicationRequest/{order}', {'extension': [{'url': FULFILLER_URL, 'valueCode': val}]},
                       P(login), ctype='application/merge-patch+json')
        rec(login, 'MEDREQ_FULFILLER_PATCH', step, code, 'ok', d)
    code, e2 = call('POST', 'encounter', enc_body(patient, visit, ET['note'], [{'concept': C_NOTE, 'value': 'TASK-0064 v5 smoke pharmacist note (synthetic)'}], prov), P(login))
    rec(login, 'ENCOUNTER_CREATE', 'note.save POST /encounter + obs', code, 'ok', e2)
    if 200 <= code < 300:
        created['encounter'].append(e2['uuid'])
    code, a = call('POST', f'patient/{patient}/allergy', allergy_body(free_allergen(patient)[0]), P(login))
    rec(login, 'ALLERGY_SAVE', 'allergy.add POST /patient/{p}/allergy', code, 'ok', a)
    if 200 <= code < 300:
        created['allergy'].append((patient, a['uuid']))
    code, e3 = call('POST', 'encounter', enc_body(patient, visit, ET['order'], [], prov or ADMIN_PROVIDER, [test_order(patient, prov or ADMIN_PROVIDER)]), P(login))
    rec(login, 'ORDER_CREATE', 'order.new (SEC-1354 exception) POST /encounter', code, 'ok', e3)
    if 200 <= code < 300:
        created['encounter'].append(e3['uuid'])
    transition(login, qe)
    # refused
    code, d = call('POST', 'visit', {'patient': SPARE, 'visitType': VISIT_TYPE, 'location': LOCATION,
                                     'startDatetime': ts(now() - datetime.timedelta(minutes=3))}, P(login))
    rec(login, 'VISIT_CREATE', 'must-not: visit start (Add Visits, spare patient)', code, 403, d)
    if 200 <= code < 300:
        created['visit'].append(d['uuid'])
    code, d = call('DELETE', f'patient/{patient}/allergy/{al}', auth=P(login))
    rec(login, 'ALLERGY_VOID', 'must-not: allergy delete', code, 403, d)
    code, d = call('POST', f"encounter/{e['uuid']}", {'obs': [{'concept': C_WEIGHT, 'value': 71, 'person': patient,
                                                               'obsDatetime': ts(now() - datetime.timedelta(minutes=4))}]}, P(login))
    rec(login, 'ENCOUNTER_UPDATE', 'must-not: edit existing encounter', code, 403, d)
    return order, e['uuid']


def clerk_refusals(lab_enc, drug_order, patient_with_order):
    login = 'clerk'
    code, d = call('POST', f'encounter/{lab_enc}', {'obs': [{'concept': C_HB, 'value': 9.9, 'person': patient_with_order[0],
                                                             'obsDatetime': ts(now() - datetime.timedelta(minutes=4))}]}, P(login))
    rec(login, 'ENCOUNTER_UPDATE', 'must-not: lab result into existing encounter', code, 403, d)
    code, d = call('POST', FHIR + 'MedicationDispense', {
        'resourceType': 'MedicationDispense', 'status': 'completed', 'subject': {'reference': f'Patient/{patient_with_order[1]}'},
        'authorizingPrescription': [{'reference': f'MedicationRequest/{drug_order}'}], 'medicationReference': {'reference': f'Medication/{DRUG}'},
        'whenHandedOver': now().strftime('%Y-%m-%dT%H:%M:%S+00:00')}, P(login), ctype='application/fhir+json')
    rec(login, 'DISPENSE_CREATE', 'must-not: dispense', code, 403, d)
    if 200 <= code < 300 and isinstance(d, dict) and d.get('id'):
        created['dispense'].append(d['id'])


def cleanup():
    print('--- cleanup (admin)')
    for x in created['dispense']:
        print('  dispense', x, call('DELETE', FHIR + f'MedicationDispense/{x}')[0])
    for x in created['attachment']:
        print('  attachment', x, call('DELETE', f'attachment/{x}?reason=TASK-0064%20v5%20smoke')[0])
    for p, x in created['allergy']:
        print('  allergy', x, call('DELETE', f'patient/{p}/allergy/{x}?reason=TASK-0064%20v5%20smoke')[0])
    # queue entries: everything open or ended on the run's visits (transitions mint new entries)
    seen = set(created['queue'])
    for v in created['visit']:
        _, qs = call('GET', f'queue-entry?visit={v}&v=custom:(uuid)')
        seen |= {q['uuid'] for q in (qs or {}).get('results') or []}
    for x in sorted(x for x in seen if x):
        print('  queue-entry', x, call('DELETE', f'queue-entry/{x}?reason=TASK-0064%20v5%20smoke')[0])
    # encounters (voids their obs and orders), incl. the attachment encounters the module made
    encs = set(created['encounter'])
    for v in created['visit']:
        _, es = call('GET', f'encounter?visit={v}&v=custom:(uuid)')
        encs |= {e['uuid'] for e in (es or {}).get('results') or []}
    for x in sorted(encs):
        print('  encounter', x, call('DELETE', f'encounter/{x}?reason=TASK-0064%20v5%20smoke')[0])
    for x in created['visit']:
        print('  visit', x, call('DELETE', f'visit/{x}?reason=TASK-0064%20v5%20smoke')[0])
    subprocess.run(['docker', 'exec', GW, 'rm', '-rf', GW_DIR])


_, vt = call('GET', 'visittype?v=custom:(uuid,display)')
VISIT_TYPE = next((x['uuid'] for x in vt['results'] if x['display'] == 'Facility Visit'), vt['results'][0]['uuid'])
_, locs = call('GET', 'location?tag=Visit%20Location&v=custom:(uuid)&limit=1')
LOCATION = locs['results'][0]['uuid']
ADMIN_PROVIDER = provider_of('doctor')  # a real provider for admin-made orders (orderer is client-set, SEC-1354)
patients = pick_patients(7)
SPARE = patients[6]  # no visit; only the must-not visit starts target it
print('setup', json.dumps({'run': RUN, 'visitType': VISIT_TYPE, 'location': LOCATION, 'patients': patients,
                           'calibrate': CALIBRATE}))
stage_files()
try:
    visit_flow('doctor', patients[0], True, True, True)
    visit_flow('midlevel', patients[1], True, True, True)
    visit_flow('nurse', patients[2], True, True, False)
    visit_flow('clerk', patients[3], False, False, False)
    lab_visit, lab_enc = lab_flow(patients[4])
    drug_order, _ = pharm_flow(patients[5])
    clerk_refusals(lab_enc, drug_order, (patients[4], patients[5]))
finally:
    cleanup()
n_allowed = sum(1 for r in results if r['expect'] == '2xx' and not r.get('known'))
n_refused = sum(1 for r in results if r['expect'] == 403)
print(f"allowed {sum(1 for r in results if r['expect'] == '2xx' and not r.get('known') and r['pass'])}/{n_allowed}, "
      f"refused {sum(1 for r in results if r['expect'] == 403 and r['pass'])}/{n_refused}, "
      f"known {sum(1 for r in results if r.get('known'))}")
print('RESULT', 'OK' if ok else 'FAIL')
sys.exit(0 if ok else 1)
