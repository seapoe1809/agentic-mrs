# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""TASK-0067 roles v7 runbook step 8 (extended): every persona login's real phone write paths as REST calls, allowed AND
refused. smoke_v6.py plus the v7 owner rules (TASK-0067, 2026-12-19):
  - READ_BASELINE: every non-superuser login reads the TASK-0067 section 1 set (patient, person, visits, encounters, obs,
    orders, allergies, conditions, programs, relationships, care settings, queue entries, queues, ward / beds,
    attachments, MedicationDispense, appointments) and the emrapi ADT config names the types (View Metadata Via Mapping).
  - clerk: ward admit / transfer / discharge (the clerk assigns and frees the bed itself: BED_ASSIGN / BED_UNASSIGN),
    register a generated patient (idgen + POST /patient) and edit it (PERSON_SAVE), admin note, uploads / photo as v6.
    Refused (final clerk.json: no Edit Observations / Edit Encounters): edit of its own note (ENCOUNTER_UPDATE), obs edit
    (OBS_EDIT), lab result into an existing encounter; and as v6 allergy, order, dispense, episode.
  - pharmacist: drug order save (ORDER_CREATE_DRUG) + stop (ORDER_DISCONTINUE_DRUG) allowed; a lab / test order save is
    allowed by the server too: recorded as KNOWN, the display-only limit (order_types ["drug"] on the phone), SEC-1447.
  - nurse / lab tech: order entry still refused (no Add Orders).
Files carry 'smoke-v7' / 'TASK-0067 v7 smoke' so leftovers are attributable; cleanup purges complex obs and the patient.

v6 (2026-12-19, after ui-tester VERIFY25) on top of smoke_v5.py (archive/, TASK-0068): every REST call sends Accept: application/json like the
phone (curl's */* hid the clerk attachment 500, BUG-0228); episode start + care plan add WITH attributes and episode end
(BUG-0222); emrapi ADT config + inpatient lists as the login (types must not be null) and ward admission request / admit
/ transfer request / transfer accept / discharge incl. freeing the bed (BUG-0224); clerk admin note / Records upload
(201 + JSON uuid) / list / patient photo (BUG-0228); nurse and pharmacist order save REFUSED and nothing stored
(BUG-0225 / SEC-1354 closed); pharmacist dispense / pause / close (declined) + fulfiller PATCH via Edit Orders.

usage: python3 -I smoke_v7.py <persona password file (.personas.local)> <results.jsonl> [--calibrate]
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
GW_DIR = f'/tmp/agenticmrs-smoke-v7-{RUN}'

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
DRUG2 = 'f05dd6ca-43d0-45ea-93ef-8d82483bbdc9'  # Ibuprofen Co 400mg (refusal tests: no duplicate of the admin's DRUG order)
FULFILLER_URL = 'http://fhir.openmrs.org/ext/medicationrequest/fulfillerstatus'

now = lambda: datetime.datetime.now(datetime.timezone.utc)
ts = lambda d: d.strftime('%Y-%m-%dT%H:%M:%S.000+0000')


def call(method, url, body=None, auth=ADMIN, ctype='application/json', form=None, accept=None):
    """one curl in the gateway container. form = list of ('-F'|'--form-string', 'k=v') for multipart.
    v6: Accept as the phone sends it (openmrsFetch: application/json; FHIR: application/fhir+json)."""
    full = url if url.startswith('http') else REST + url
    acc = accept or ('application/fhir+json' if full.startswith(FHIR) else 'application/json')
    cmd = ['docker', 'exec', '-i', GW, 'curl', '-s', '-X', method, '-w', '\n%{http_code}', '-K', '-', '-H', 'Accept: ' + acc]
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


def rec(persona, path, step, code, expect, data=None, known=None, check=None):
    """expect 'ok' (2xx) or 403. KNOWN rows (parked owner decisions) never fail the run. check: (bool, why) content
    condition on a 2xx (v6: e.g. the emrapi config must name the ADT types, the upload must answer JSON with a uuid)."""
    global ok
    if check is not None and 200 <= code < 300 and not check[0]:
        data = {'error': {'message': 'content check failed: ' + check[1]}}
        code = 299
    # a refusal is 403, or a privilege error that the REST converter / HAPI FHIR wraps as 400 / 500 (still refused by
    # the server's privilege check: body says 'Privileges required'); recorded as refusedAs so it stays visible
    wrapped = expect == 403 and code in (400, 500) and 'Privileges required' in json.dumps(data or '')
    passed = (200 <= code < 300 and code != 299) if expect == 'ok' else (code == expect or wrapped)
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


created = {'dispense': [], 'attachment': [], 'allergy': [], 'queue': [], 'encounter': [], 'visit': [], 'obs': [],
           'enrollment': [], 'bed': [], 'patient': []}


def provider_of(login):
    _, s = call('GET', 'session', auth=P(login))
    return ((s or {}).get('currentProvider') or {}).get('uuid')


def pick_patients(n):
    """Synthea patients with no active visit, no open episode / care plan enrollment and not on a ward (admin read)."""
    _, adm = call('GET', 'emrapi/inpatient/admission?v=custom:(patient:(uuid))')
    admitted = {((x.get('patient') or {}).get('uuid')) for x in (adm or {}).get('results') or []}
    found = []
    for q in ('Ma', 'An', 'Jo', 'Le', 'Ro', 'Sa', 'Da', 'Ka'):
        _, pts = call('GET', f'patient?q={q}&limit=30&v=custom:(uuid,display)')
        for p in (pts or {}).get('results') or []:
            if p['uuid'] in found or p['uuid'] in admitted:
                continue
            _, v = call('GET', f"visit?patient={p['uuid']}&includeInactive=false&v=custom:(uuid)")
            if (v or {}).get('results'):
                continue
            _, en = call('GET', f"programenrollment?patient={p['uuid']}&v=custom:(dateCompleted,voided,program:(uuid))")
            if any(not x.get('dateCompleted') and not x.get('voided') and (x.get('program') or {}).get('uuid') in EPISODE_PROGRAMS
                   for x in (en or {}).get('results') or []):
                continue
            found.append(p['uuid'])
            if len(found) == n:
                return found
    raise SystemExit('not enough patients without an active visit / open episode')


def free_allergen(patient):
    _, a = call('GET', f'patient/{patient}/allergy?v=custom:(allergen:(codedAllergen:(uuid)))')
    have = {((x.get('allergen') or {}).get('codedAllergen') or {}).get('uuid') for x in (a or {}).get('results') or []}
    return [c for c in ALLERGENS if c not in have]


def allergy_body(allergen):
    return {'allergen': {'allergenType': 'DRUG', 'codedAllergen': {'uuid': allergen}}, 'severity': {'uuid': SEV_MILD},
            'reactions': [{'reaction': {'uuid': REACTION}}], 'comment': 'TASK-0067 v7 smoke (synthetic)'}


def cuid(body):
    """v6: client uuids on the encounter and on each new obs, as the phone sends them (TASK-0052, ADR 0014). REST then
    looks each obs uuid up before creating it (ObsService.getObsByUuid = Get Observations): the clerk admin note 400 of
    VERIFY25 (BUG-0228) only shows with them."""
    body['uuid'] = str(uuid.uuid4())
    for o in body.get('obs') or []:
        o.setdefault('uuid', str(uuid.uuid4()))
        for g in o.get('groupMembers') or []:
            g.setdefault('uuid', str(uuid.uuid4()))
    return body


def enc_body(patient, visit, etype, obs, provider, orders=None):
    b = {'patient': patient, 'encounterType': etype, 'location': LOCATION, 'visit': visit,
         'encounterDatetime': ts(now() - datetime.timedelta(minutes=15)), 'obs': obs}
    if provider:
        b['encounterProviders'] = [{'provider': provider, 'encounterRole': ROLE_CLINICIAN}]
    if orders:
        b['orders'] = orders
    return cuid(b)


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
    d = tempfile.mkdtemp(prefix='smoke-v7-')
    open(os.path.join(d, 'smoke-v7.png'), 'wb').write(png_bytes())
    open(os.path.join(d, 'smoke-v7.pdf'), 'wb').write(pdf_bytes())
    subprocess.run(['docker', 'exec', GW, 'mkdir', '-p', GW_DIR], check=True)
    for f in ('smoke-v7.png', 'smoke-v7.pdf'):
        subprocess.run(['docker', 'cp', '-q', os.path.join(d, f), f'{GW}:{GW_DIR}/{f}'], check=True)


def upload(login, patient, visit, kind):
    f, mime = ('smoke-v7.png', 'image/png') if kind == 'png' else ('smoke-v7.pdf', 'application/pdf')
    form = [('--form-string', f'fileCaption=TASK-0067 v7 smoke {kind} (synthetic)'), ('--form-string', f'patient={patient}')]
    if visit:
        form.append(('--form-string', f'visit={visit}'))
    form.append(('-F', f'file=@{GW_DIR}/{f};type={mime}'))
    code, d = call('POST', 'attachment', auth=P(login), form=form)
    if 200 <= code < 300 and isinstance(d, dict) and d.get('uuid'):
        created['attachment'].append(d['uuid'])
    return code, d


# v6 metadata (admin GET 2026-12-19; config-schema.ts defaults = live frontend config)
EPISODE_PROGRAM, CAREPLAN_GENERAL, CAREPLAN_ONCOLOGY = ('b6a91e34-324c-4a29-b525-438fc91530c9',
                                                       '45c64aec-068c-472c-b023-0182ef898c0a', 'd15aba8b-07e5-41a1-a3ff-f920549481fb')
EPISODE_PROGRAMS = {EPISODE_PROGRAM, CAREPLAN_GENERAL, CAREPLAN_ONCOLOGY}
AT_TITLE, AT_CP_DESC, AT_CP_GOAL = ('aa0cc5aa-e955-44b4-b870-8d5e10073ce0', 'fa0261af-d830-4252-bc73-cbd3ad7b2f92',
                                    'ea2c961a-042d-427b-b35b-d80255fe2584')
PHOTO_CONCEPT = '736e8771-e501-4615-bfa7-570c03f4bef5'  # Patient Identification Photo (complex)
WARD_A, WARD_B = '5a7f3c53-6bb4-448b-a966-5e65b397b9f3', '2272b8cd-b690-4878-a50c-40d22235b3f3'  # Ward 2 (3 beds), Ward 3
ADT_REP = ('custom:(admissionEncounterType:ref,transferWithinHospitalEncounterType:ref,exitFromInpatientEncounterType:ref,'
           'transferRequestEncounterType:ref,clinicianEncounterRole:ref,dispositions,dispositionDescriptor:(dispositionSetConcept:ref,'
           'dispositionConcept:ref,internalTransferLocationConcept:ref,admissionLocationConcept:ref))')
ADT = {}


def adt_setup():
    """the phone's ADT config, read as admin once (the logins' own read is checked in ward_flow)."""
    _, c = call('GET', 'emrapi/configuration?v=' + ADT_REP)
    dd = c['dispositionDescriptor']
    _, ans = call('GET', f"concept/{dd['dispositionConcept']['uuid']}?v=custom:(answers:(uuid,mappings:(display)))")
    codes = {m['display'].replace(' ', '').upper(): a['uuid'] for a in ans['answers'] for m in a.get('mappings') or []}
    disp = {x['type']: codes.get(x['conceptCode'].replace(' ', '').upper(), x['conceptCode']) for x in c['dispositions']}
    ADT.update(admit=c['admissionEncounterType']['uuid'], transfer=c['transferWithinHospitalEncounterType']['uuid'],
               discharge=c['exitFromInpatientEncounterType']['uuid'], request=c['transferRequestEncounterType']['uuid'],
               role=c['clinicianEncounterRole']['uuid'], set=dd['dispositionSetConcept']['uuid'],
               disp=dd['dispositionConcept']['uuid'], xfer_loc=dd['internalTransferLocationConcept']['uuid'],
               adm_loc=dd['admissionLocationConcept']['uuid'], d_admit=disp['ADMIT'], d_transfer=disp['TRANSFER'])
    _, w = call('GET', f'admissionLocation/{WARD_A}?v=custom:(bedLayouts:(bedId,status))')
    ADT['beds'] = [b['bedId'] for b in w.get('bedLayouts') or [] if b.get('status') == 'AVAILABLE']


def adt_body(patient, visit, etype, location, provider, minutes_ago, obs=None):
    b = {'patient': patient, 'encounterType': etype, 'location': location, 'visit': visit,
         'encounterDatetime': ts(now() - datetime.timedelta(minutes=minutes_ago))}
    if provider:
        b['encounterProviders'] = [{'provider': provider, 'encounterRole': ADT['role']}]
    if obs:
        b['obs'] = obs
    return cuid(b)


def disposition_obs(loc_concept, ward, answer):
    return [{'concept': ADT['set'], 'groupMembers': [{'concept': loc_concept, 'value': ward}, {'concept': ADT['disp'], 'value': answer}]}]


ROLE_SUPERVISING = '5c0a1f57-0071-4a10-9a05-000000000001'  # TASK-0071 encounter role "Supervising provider"


def post_enc(login, path, step, body, expect='ok'):
    # TASK-0071 (episodes 1.5.x): a mid-level's order / note encounter must carry a Supervising-provider entry (the
    # phone's withSupervisor); the test doctor supervises. Vitals / ADT encounters are not enforced and stay as they were.
    if login == 'midlevel' and (body.get('orders') or body.get('encounterType') == ET['note']):
        body = dict(body, encounterProviders=list(body.get('encounterProviders') or [])
                    + [{'provider': ADMIN_PROVIDER, 'encounterRole': ROLE_SUPERVISING}])
    code, e = call('POST', 'encounter', body, P(login))
    rec(login, path, step, code, expect, e, check=(isinstance(e, dict) and bool(e.get('uuid')), 'JSON reply with the encounter uuid'))
    if 200 <= code < 300 and isinstance(e, dict) and e.get('uuid'):
        created['encounter'].append(e['uuid'])
    return code, e


def stay_of(login, patient):
    code, a = call('GET', 'emrapi/inpatient/admission?v=custom:(patient:(uuid),currentInpatientLocation:(uuid,display))', auth=P(login))
    hit = [x for x in (a or {}).get('results') or [] if (x.get('patient') or {}).get('uuid') == patient] if isinstance(a, dict) else []
    return code, a, ((hit[0].get('currentInpatientLocation') or {}).get('uuid') if hit else None)


def ward_flow(login, patient, visit, can_transfer, bed_ix, self_bed=False):
    """BUG-0224: as the login, the ADT config names the types, the request / admit / (transfer) / discharge save and the
    inpatient lists show the patient where the phone expects it. Admin puts the patient in a bed (the ward's bed
    assignment), the login frees it on discharge (DELETE /beds, BED_UNASSIGN). v7 self_bed: the login assigns the bed
    itself (POST /beds, BED_ASSIGN; the clerk, TASK-0067)."""
    prov = provider_of(login)
    code, c = call('GET', 'emrapi/configuration?v=' + ADT_REP, auth=P(login))
    named = isinstance(c, dict) and all((c.get(k) or {}).get('uuid') for k in (
        'admissionEncounterType', 'transferWithinHospitalEncounterType', 'exitFromInpatientEncounterType',
        'transferRequestEncounterType', 'clinicianEncounterRole'))
    rec(login, 'ADT_CONFIG_READ', 'ward GET /emrapi/configuration (ADT types named)', code, 'ok', c,
        check=(named, 'admission / transfer / discharge / transfer request types and clinician role not null'))
    code, w = call('GET', 'admissionLocation?v=custom:(ward:(uuid,display),totalBeds,occupiedBeds)', auth=P(login))
    rec(login, 'WARD_READ', 'ward list GET /admissionLocation', code, 'ok', w)
    post_enc(login, 'ENCOUNTER_CREATE', 'ward.admit request (Transfer Request + ADMIT disposition)',
             adt_body(patient, visit, ADT['request'], LOCATION, prov, 14, disposition_obs(ADT['adm_loc'], WARD_A, ADT['d_admit'])))
    code, q = call('GET', 'emrapi/inpatient/request?dispositionType=ADMIT,TRANSFER&v=custom:(patient:(uuid),dispositionLocation:(uuid))', auth=P(login))
    seen = isinstance(q, dict) and any((x.get('patient') or {}).get('uuid') == patient for x in q.get('results') or [])
    rec(login, 'ADT_CONFIG_READ', 'ward Requests GET /emrapi/inpatient/request (lists the request)', code, 'ok', q,
        check=(seen, 'the admission request is not in the login\'s request list'))
    code, e = post_enc(login, 'ENCOUNTER_CREATE', 'ward.admit Admit now (Admission at Ward 2)',
                       adt_body(patient, visit, ADT['admit'], WARD_A, prov, 13))
    code, a, where = stay_of(login, patient)
    rec(login, 'ADT_CONFIG_READ', 'ward GET /emrapi/inpatient/admission (on Ward 2)', code, 'ok', a,
        check=(where == WARD_A, f'patient not listed on Ward 2 for the login (got {where})'))
    bed = ADT['beds'][bed_ix] if bed_ix < len(ADT['beds']) else None
    if bed is not None and isinstance(e, dict) and e.get('uuid'):
        bc, bd = call('POST', f'beds/{bed}', {'patientUuid': patient, 'encounterUuid': e['uuid']}, P(login) if self_bed else ADMIN)
        if self_bed:
            rec(login, 'BED_ASSIGN', 'ward.admit POST /beds/{bed} (the login assigns the bed)', bc, 'ok', bd)
        if 200 <= bc < 300:
            created['bed'].append((bed, patient))
        else:
            print('  (setup) admin bed assign', bed, bc, short(bd)); bed = None
    code, l = call('GET', f'admissionLocation/{WARD_A}?v=custom:(bedLayouts:(bedId,status,patients:(uuid)))', auth=P(login))
    inbed = isinstance(l, dict) and any(patient in [x.get('uuid') for x in b.get('patients') or []] for b in l.get('bedLayouts') or [])
    rec(login, 'WARD_READ', 'ward beds GET /admissionLocation/{ward} bedLayouts', code, 'ok', l,
        check=(inbed or bed is None, 'patient not in the bed layout'))
    ward = WARD_A
    if can_transfer:
        post_enc(login, 'ENCOUNTER_CREATE', 'ward.transfer request (Transfer Request + TRANSFER to Ward 3)',
                 adt_body(patient, visit, ADT['request'], WARD_A, prov, 12, disposition_obs(ADT['xfer_loc'], WARD_B, ADT['d_transfer'])))
        post_enc(login, 'ENCOUNTER_CREATE', 'ward.transfer accept (Transfer at Ward 3)',
                 adt_body(patient, visit, ADT['transfer'], WARD_B, prov, 11))
        code, a, where = stay_of(login, patient)
        rec(login, 'ADT_CONFIG_READ', 'ward GET /emrapi/inpatient/admission (on Ward 3)', code, 'ok', a,
            check=(where == WARD_B, f'patient not listed on Ward 3 after the transfer (got {where})'))
        ward = WARD_B
    post_enc(login, 'ENCOUNTER_CREATE', 'ward.discharge (Discharge)', adt_body(patient, visit, ADT['discharge'], ward, prov, 10))
    if bed is not None:
        code, d = call('DELETE', f'beds/{bed}?patientUuid={patient}', auth=P(login))
        rec(login, 'BED_UNASSIGN', 'ward.discharge DELETE /beds/{bed}?patientUuid=', code, 'ok', d)
        if 200 <= code < 300:
            created['bed'].remove((bed, patient))
    code, a, where = stay_of(login, patient)
    rec(login, 'ADT_CONFIG_READ', 'ward GET /emrapi/inpatient/admission (discharged: gone)', code, 'ok', a,
        check=(where is None, f'patient still listed on {where} after discharge'))


def episode_flow(login, patient, can_end):
    """BUG-0222: the phone's bodies (attributes included), then episode end; nothing else touched."""
    day = lambda n: (now() - datetime.timedelta(days=n)).strftime('%Y-%m-%d')
    code, d = call('GET', f'programenrollment?patient={patient}&v=custom:(uuid,dateCompleted,program:(uuid),attributes:(uuid,attributeType:(uuid),value))', auth=P(login))
    rec(login, 'PROGRAM_UPDATE', 'episodes re-read GET /programenrollment?patient=', code, 'ok', d)
    code, e = call('POST', 'programenrollment', {'uuid': str(uuid.uuid4()), 'patient': patient, 'program': EPISODE_PROGRAM, 'dateEnrolled': day(3), 'location': LOCATION,
                                                 'attributes': [{'attributeType': AT_TITLE, 'value': 'TASK-0067 v7 smoke episode (synthetic)'}]}, P(login))
    rec(login, 'PROGRAM_ENROL_ATTRS', 'episode.start POST /programenrollment + title', code, 'ok', e,
        check=(isinstance(e, dict) and bool(e.get('uuid')), 'JSON reply with the enrollment uuid'))
    ep = e.get('uuid') if 200 <= code < 300 and isinstance(e, dict) else None
    if ep:
        created['enrollment'].append(ep)
    code, c = call('POST', 'programenrollment', {'uuid': str(uuid.uuid4()), 'patient': patient, 'program': CAREPLAN_GENERAL, 'dateEnrolled': day(0), 'location': LOCATION,
                                                 'attributes': [{'attributeType': AT_CP_DESC, 'value': 'TASK-0067 v7 smoke plan (synthetic)'},
                                                                {'attributeType': AT_CP_GOAL, 'value': 'Goal one (synthetic)'},
                                                                {'attributeType': AT_CP_GOAL, 'value': 'Goal two (synthetic)'}]}, P(login))
    rec(login, 'PROGRAM_ENROL_ATTRS', 'carePlan.add POST /programenrollment + description + 2 goals', code, 'ok', c,
        check=(isinstance(c, dict) and bool(c.get('uuid')), 'JSON reply with the enrollment uuid'))
    if 200 <= code < 300 and isinstance(c, dict) and c.get('uuid'):
        created['enrollment'].append(c['uuid'])
    if can_end:
        if not ep:
            _, e2 = call('POST', 'programenrollment', {'patient': patient, 'program': EPISODE_PROGRAM, 'dateEnrolled': day(3), 'location': LOCATION})
            ep = e2['uuid']; created['enrollment'].append(ep)
        code, d = call('POST', f'programenrollment/{ep}', {'dateCompleted': day(0)}, P(login))
        rec(login, 'PROGRAM_UPDATE', 'episode.end POST /programenrollment/{e} dateCompleted', code, 'ok', d)


def photo_obs(patient):
    _, o = call('GET', f'obs?patient={patient}&concept={PHOTO_CONCEPT}&v=custom:(uuid)&limit=100')
    return {x['uuid'] for x in (o or {}).get('results') or []}


def photo(login, patient, expect='ok'):
    created.setdefault('photo_before', {})[patient] = photo_obs(patient)
    form = [('--form-string', f'patient={patient}'), ('-F', f'file=@{GW_DIR}/smoke-v7.png;type=image/png'),
            ('--form-string', 'json=' + json.dumps({'uuid': str(uuid.uuid4()), 'person': patient, 'concept': PHOTO_CONCEPT, 'groupMembers': [],
                                                    'obsDatetime': ts(now() - datetime.timedelta(minutes=1))}))]
    code, d = call('POST', 'obs', auth=P(login), form=form)
    rec(login, 'OBS_CREATE', 'patient.photo POST /obs multipart (complex obs)', code, expect, d,
        check=(isinstance(d, dict) and bool(d.get('uuid')), 'JSON reply with the obs uuid'))
    if 200 <= code < 300 and isinstance(d, dict) and d.get('uuid'):
        created['obs'].append(d['uuid'])


def orders_of(patient):
    _, o = call('GET', f'order?patient={patient}&v=custom:(uuid)&limit=100')
    return {x['uuid'] for x in (o or {}).get('results') or []}


def refused_order(login, patient, visit, prov, step, order):
    before = orders_of(patient)
    code, e = call('POST', 'encounter', enc_body(patient, visit, ET['order'], [], prov or ADMIN_PROVIDER, [order]), P(login))
    rec(login, 'ORDER_CREATE', step, code, 403, e)
    if 200 <= code < 300 and isinstance(e, dict):
        created['encounter'].append(e['uuid'])
    extra = orders_of(patient) - before
    rec(login, 'ORDER_CREATE', f'{step}: nothing stored (orders {len(extra)} new)', 200 if not extra else 299, 'ok',
        {'error': {'message': f'{len(extra)} order(s) stored although refused'}} if extra else None)


def drug_order(patient, orderer, drug=DRUG):
    return {'type': 'drugorder', 'drug': drug, 'patient': patient, 'careSetting': CARE_IN, 'orderer': orderer,
            'dosingType': 'org.openmrs.FreeTextDosingInstructions', 'dosingInstructions': 'TASK-0067 v7 smoke (synthetic)'}


def visit_flow(login, patient, can_clinical, can_order, can_remove_allergy, ward=None, episodes=None, photo_ok=False):
    """doctor / midlevel / nurse / clerk: visit start -> encounters -> allergy -> order -> queue -> attachments ->
    (photo) -> (episodes) -> (ward) -> end."""
    prov = provider_of(login)
    code, v = call('POST', 'visit', {'patient': patient, 'visitType': VISIT_TYPE, 'location': LOCATION,
                                     'startDatetime': ts(now() - datetime.timedelta(minutes=30))}, P(login))
    rec(login, 'VISIT_CREATE', 'visit.start POST /visit', code, 'ok', v)
    if not (200 <= code < 300):
        code, v = call('POST', 'visit', {'patient': patient, 'visitType': VISIT_TYPE, 'location': LOCATION,
                                         'startDatetime': ts(now() - datetime.timedelta(minutes=30))})
    visit = v['uuid']; created['visit'].append(visit)
    if can_clinical:
        post_enc(login, 'ENCOUNTER_CREATE', 'vitals.save POST /encounter + obs',
                 enc_body(patient, visit, ET['vitals'], [{'concept': C_WEIGHT, 'value': 70.5}], prov))
    _, note_e = post_enc(login, 'ENCOUNTER_CREATE', 'note.save POST /encounter + obs',
                         enc_body(patient, visit, ET['note'], [{'concept': C_NOTE, 'value': 'TASK-0067 v7 smoke note (synthetic)'}], prov))
    if login == 'clerk':
        clerk_writes(login, patient, note_e)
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
    if can_order:
        post_enc(login, 'ORDER_CREATE', 'order.new POST /encounter + testorder',
                 enc_body(patient, visit, ET['order'], [], prov or ADMIN_PROVIDER, [test_order(patient, prov or ADMIN_PROVIDER)]))
    else:
        refused_order(login, patient, visit, prov, 'must-not: order.new (Add Orders) POST /encounter + testorder',
                      test_order(patient, prov or ADMIN_PROVIDER))
        if login == 'nurse':
            refused_order(login, patient, visit, prov, 'must-not: medicine.add (Add Orders) POST /encounter + drugorder',
                          drug_order(patient, prov or ADMIN_PROVIDER, DRUG2))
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
        rec(login, 'ATTACHMENT_UPLOAD_VISIT', f'record.add POST /attachment ({kind}, Accept json)', code, 'ok', d,
            check=(isinstance(d, dict) and bool(d.get('uuid')), 'JSON reply with the attachment uuid (BUG-0228)'))
    code, d = call('GET', f'attachment?patient={patient}&includeEncounterless=true', auth=P(login))
    n = len((d or {}).get('results') or []) if isinstance(d, dict) else 0
    rec(login, 'ATTACHMENT_LIST', f'record list GET /attachment ({n} rows)', code, 'ok', d,
        check=(n >= 2, f'{n} rows, expected the 2 uploads'))
    if photo_ok:
        photo(login, patient)
    if episodes is not None:
        episode_flow(login, patient, episodes)
    if ward is not None:
        ward_flow(login, patient, visit, *ward)
    # queue VisitWithQueueEntriesSaveHandler: keep >= 3 s between the transition and the stop (whole-second DB times)
    time.sleep(4)
    code, d = call('POST', f'visit/{visit}', {'stopDatetime': ts(now() - datetime.timedelta(seconds=1))}, P(login))
    rec(login, 'VISIT_END', 'visit.end POST /visit/{v} stopDatetime', code, 'ok', d)
    return visit


def read_flow(login, patient):
    """v7 READ_BASELINE (TASK-0067 section 1, owner: "all roles will have read privileges"): the login reads the chart the
    way the phone does. Read-only GETs (+ the appointment search, a POST that reads)."""
    reads = [('patient', f'patient/{patient}?v=custom:(uuid,identifiers:(identifier))'),
             ('person', f'person/{patient}?v=custom:(uuid,gender,birthdate)'),
             ('visits', f'visit?patient={patient}&v=custom:(uuid)&limit=5'),
             ('encounters', f'encounter?patient={patient}&v=custom:(uuid)&limit=5'),
             ('obs', f'obs?patient={patient}&v=custom:(uuid)&limit=5'),
             ('orders', f'order?patient={patient}&v=custom:(uuid)&limit=5'),
             ('allergies', f'patient/{patient}/allergy?v=custom:(uuid)'),
             ('conditions', f'condition?patientUuid={patient}&v=custom:(uuid)'),
             ('concepts', f'concept/{C_WEIGHT}?v=custom:(uuid)'),
             ('providers', 'provider?q=a&v=custom:(uuid)&limit=1'),
             ('programs', f'programenrollment?patient={patient}&v=custom:(uuid)'),
             ('relationships', f'relationship?person={patient}&v=custom:(uuid)'),
             ('care settings', 'caresetting?v=custom:(uuid)'),
             ('queue entries', f'queue-entry?patient={patient}&v=custom:(uuid)'),
             ('queues', 'queue?v=custom:(uuid)'),
             ('wards / beds', 'admissionLocation?v=custom:(ward:(uuid),totalBeds,occupiedBeds)'),
             ('bed layout', f'admissionLocation/{WARD_A}?v=custom:(bedLayouts:(bedId,status))'),
             ('attachments', f'attachment?patient={patient}&includeEncounterless=true'),
             ('dispense', FHIR + f'MedicationDispense?patient={patient}'),
             ('appointment services', 'appointmentService/all/default')]
    for name, url in reads:
        code, d = call('GET', url, auth=P(login))
        # 204 No Content = an allowed read with nothing to show (GET /patient/{p}/allergy, no allergy status recorded)
        rec(login, 'READ_BASELINE', f'read {name} GET', code, 'ok', d,
            check=(code == 204 or (isinstance(d, (dict, list)) and not (isinstance(d, dict) and 'error' in d)), 'JSON reply, no error'))
    code, d = call('POST', 'appointments/search', {'patientUuid': patient, 'startDate': ts(now() - datetime.timedelta(days=1))}, P(login))
    rec(login, 'READ_BASELINE', 'read appointments POST /appointments/search', code, 'ok', d)
    code, c = call('GET', 'emrapi/configuration?v=' + ADT_REP, auth=P(login))
    named = isinstance(c, dict) and all((c.get(k) or {}).get('uuid') for k in ('admissionEncounterType', 'exitFromInpatientEncounterType'))
    rec(login, 'READ_BASELINE', 'read ADT config (View Metadata Via Mapping: types named)', code, 'ok', c,
        check=(named, 'admission / discharge types null (View Metadata Via Mapping not held)'))


def clerk_writes(login, patient, note_e):
    """v7 clerk (TASK-0067, final clerk.json): edit of its own admin note (ENCOUNTER_UPDATE) and obs edit (OBS_EDIT) on
    that note are REFUSED (no Edit Encounters / Edit Observations); nothing changes on the note."""
    enc = (note_e or {}).get('uuid') if isinstance(note_e, dict) else None
    if not enc:
        rec(login, 'ENCOUNTER_UPDATE', 'admin note edit: no note encounter to edit', 299, 'ok', {'error': {'message': 'note.save failed'}})
        return
    code, d = call('POST', f'encounter/{enc}', {'obs': [{'uuid': str(uuid.uuid4()), 'concept': C_NOTE, 'person': patient,
                                                         'value': 'TASK-0067 v7 smoke note addendum (synthetic)',
                                                         'obsDatetime': ts(now() - datetime.timedelta(minutes=9))}]}, P(login))
    rec(login, 'ENCOUNTER_UPDATE', 'must-not: admin note edit POST /encounter/{own note} + obs (Edit Encounters)', code, 403, d)
    _, e = call('GET', f'encounter/{enc}?v=custom:(obs:(uuid,voided,value))', auth=P(login))
    first = next((o['uuid'] for o in (e or {}).get('obs') or [] if not o.get('voided')), None) if isinstance(e, dict) else None
    if not first:
        rec(login, 'OBS_EDIT', 'obs edit: no obs on the note', 299, 'ok', {'error': {'message': 'note has no obs'}})
        return
    code, d = call('POST', f'obs/{first}', {'value': 'TASK-0067 v7 smoke note edited (synthetic)'}, P(login))
    rec(login, 'OBS_EDIT', 'must-not: obs edit POST /obs/{uuid} value (Edit Observations)', code, 403, d)
    if 200 <= code < 300 and isinstance(d, dict) and d.get('uuid'):
        created['obs'].append(d['uuid'])


def register_flow(login):
    """v7 clerk: patient.register (idgen reserve + POST /patient, generated name) and patient.edit (PERSON_SAVE) on the
    patient it just made. Admin purges the patient in cleanup. No Synthea record is changed."""
    _, ao = call('GET', 'idgen/autogenerationoption?v=full')
    opt = next((x for x in (ao or {}).get('results') or [] if (x.get('identifierType') or {}).get('uuid') == ID_TYPE
                and x.get('automaticGenerationEnabled') and (x.get('source') or {}).get('uuid')), None)
    if not opt:
        rec(login, 'PATIENT_CREATE', 'patient.register: no idgen auto-generation option (setup)', 299, 'ok', {'error': {'message': 'no option'}})
        return
    code, i = call('POST', f"idgen/identifiersource/{opt['source']['uuid']}/identifier", {}, P(login))
    rec(login, 'PATIENT_CREATE', 'patient.register POST /idgen/identifiersource/{s}/identifier', code, 'ok', i,
        check=(isinstance(i, dict) and bool(i.get('identifier')), 'reply with the identifier'))
    if not (200 <= code < 300 and isinstance(i, dict) and i.get('identifier')):
        return
    tag = uuid.uuid4().hex[:6]
    pid = str(uuid.uuid4())
    body = {'uuid': pid, 'person': {'uuid': pid, 'names': [{'givenName': 'Zzsmoke', 'familyName': 'Vseven' + tag, 'preferred': True}],
                                    'gender': 'M', 'birthdate': '1990-01-01', 'birthdateEstimated': True},
            'identifiers': [{'identifier': i['identifier'], 'identifierType': ID_TYPE, 'location': LOCATION, 'preferred': True}]}
    code, pt = call('POST', 'patient', body, P(login))
    rec(login, 'PATIENT_CREATE', 'patient.register POST /patient (generated name)', code, 'ok', pt,
        check=(isinstance(pt, dict) and pt.get('uuid') == pid, 'reply with the client patient uuid'))
    if not (200 <= code < 300):
        return
    created['patient'].append(pid)
    code, d = call('POST', f'person/{pid}', {'gender': 'F'}, P(login))
    _, back = call('GET', f'person/{pid}?v=custom:(gender)')  # admin re-read: the edit is stored
    rec(login, 'PERSON_SAVE', 'patient.edit POST /person/{p} (own new patient)', code, 'ok', d,
        check=(isinstance(back, dict) and back.get('gender') == 'F', f'stored gender {(back or {}).get("gender") if isinstance(back, dict) else back}, reply {str(d)[:120]}'))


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
    code, e = call('POST', 'encounter', enc_body(patient, visit, ET['order'], [], ADMIN_PROVIDER, [drug_order(patient, ADMIN_PROVIDER)]))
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
    patch = lambda step, val: rec(login, 'MEDREQ_FULFILLER_PATCH', step, *call(
        'PATCH', FHIR + f'MedicationRequest/{order}', {'extension': [{'url': FULFILLER_URL, 'valueCode': val}]},
        P(login), ctype='application/merge-patch+json')[:1], 'ok')
    for step, extra, val in (('dispense.pause MedicationDispense on-hold', {'status': 'on-hold'}, 'ON_HOLD'),
                             ('dispense.dispense MedicationDispense completed', {'status': 'completed', 'substitution': {'wasSubstituted': False}}, None),
                             ('dispense.close MedicationDispense declined', {'status': 'declined'}, 'DECLINED')):
        code, d = call('POST', FHIR + 'MedicationDispense', dict(base, **extra), P(login), ctype='application/fhir+json')
        rec(login, 'DISPENSE_CREATE', step, code, 'ok', d)
        if 200 <= code < 300 and isinstance(d, dict) and d.get('id'):
            created['dispense'].append(d['id'])
        patch(f"{step.split()[0]} PATCH MedicationRequest fulfiller {val} (Edit Orders, no Add Orders)", val)
    patch('dispense reopen PATCH fulfiller null', None)
    post_enc(login, 'ENCOUNTER_CREATE', 'note.save POST /encounter + obs',
             enc_body(patient, visit, ET['note'], [{'concept': C_NOTE, 'value': 'TASK-0067 v7 smoke pharmacist note (synthetic)'}], prov))
    code, a = call('POST', f'patient/{patient}/allergy', allergy_body(free_allergen(patient)[0]), P(login))
    rec(login, 'ALLERGY_SAVE', 'allergy.add POST /patient/{p}/allergy', code, 'ok', a)
    if 200 <= code < 300:
        created['allergy'].append((patient, a['uuid']))
    transition(login, qe)
    # v7 (TASK-0067): medication orders allowed (Add Orders); a lab / test order is allowed by the server too (KNOWN)
    code, oe = post_enc(login, 'ORDER_CREATE_DRUG', 'medicine.add POST /encounter + drugorder',
                        enc_body(patient, visit, ET['order'], [], prov, [drug_order(patient, prov or ADMIN_PROVIDER, DRUG2)]))
    new = ((oe or {}).get('orders') or [{}])[0].get('uuid') if 200 <= code < 300 and isinstance(oe, dict) else None
    if new:
        _, od = call('GET', f'order/{new}?v=full', auth=P(login))
        stop = {'type': 'drugorder', 'action': 'DISCONTINUE', 'previousOrder': new, 'drug': DRUG2,
                'concept': ((od or {}).get('concept') or {}).get('uuid'), 'patient': patient, 'careSetting': CARE_IN,
                'orderer': prov or ADMIN_PROVIDER, 'orderReasonNonCoded': 'TASK-0067 v7 smoke stop (synthetic)'}
        post_enc(login, 'ORDER_DISCONTINUE_DRUG', 'medicine.stop POST /encounter + DISCONTINUE drugorder',
                 enc_body(patient, visit, ET['order'], [], prov, [stop]))
    else:
        rec(login, 'ORDER_DISCONTINUE_DRUG', 'medicine.stop: no drug order to stop', 299, 'ok', {'error': {'message': 'medicine.add failed'}})
    code, te = call('POST', 'encounter', enc_body(patient, visit, ET['order'], [], prov, [test_order(patient, prov or ADMIN_PROVIDER)]), P(login))
    rec(login, 'ORDER_CREATE_TEST', 'lab order POST /encounter + testorder (server allows)', code, 'ok', te,
        known='SEC-1447 display-only limit: Add Orders is not order-type scoped; the phone shows New order for drug orders only')
    if 200 <= code < 300 and isinstance(te, dict) and te.get('uuid'):
        created['encounter'].append(te['uuid'])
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


def clerk_refusals(lab_enc, drug_order_uuid, patient_with_order):
    login = 'clerk'
    code, d = call('POST', f'encounter/{lab_enc}', {'obs': [{'concept': C_HB, 'value': 9.9, 'person': patient_with_order[0],
                                                             'obsDatetime': ts(now() - datetime.timedelta(minutes=4))}]}, P(login))
    rec(login, 'ENCOUNTER_UPDATE', 'must-not: lab result into existing encounter', code, 403, d)
    code, d = call('POST', FHIR + 'MedicationDispense', {
        'resourceType': 'MedicationDispense', 'status': 'completed', 'subject': {'reference': f'Patient/{patient_with_order[1]}'},
        'authorizingPrescription': [{'reference': f'MedicationRequest/{drug_order_uuid}'}], 'medicationReference': {'reference': f'Medication/{DRUG}'},
        'whenHandedOver': now().strftime('%Y-%m-%dT%H:%M:%S+00:00')}, P(login), ctype='application/fhir+json')
    rec(login, 'DISPENSE_CREATE', 'must-not: dispense', code, 403, d)
    if 200 <= code < 300 and isinstance(d, dict) and d.get('id'):
        created['dispense'].append(d['id'])
    code, d = call('POST', 'programenrollment', {'patient': SPARE, 'program': EPISODE_PROGRAM, 'dateEnrolled': now().strftime('%Y-%m-%d'),
                                                 'attributes': [{'attributeType': AT_TITLE, 'value': 'must not save'}]}, P(login))
    rec(login, 'PROGRAM_ENROL_ATTRS', 'must-not: episode start (Add Patient Programs)', code, 403, d)
    if 200 <= code < 300 and isinstance(d, dict):
        created['enrollment'].append(d['uuid'])


def cleanup():
    print('--- cleanup (admin)')
    # stored although the reply failed (BUG-0228: clerk photo 500 / upload 500 store the obs): find them by patient
    for p, before in (created.get('photo_before') or {}).items():
        created['obs'] += sorted(photo_obs(p) - before - set(created['obs']))
    for v in created['visit']:
        _, vv = call('GET', f'visit/{v}?v=custom:(patient:(uuid))')
        pu = ((vv or {}).get('patient') or {}).get('uuid')
        if pu:
            _, at = call('GET', f'attachment?patient={pu}&includeEncounterless=true&v=custom:(uuid,comment)')
            created['attachment'] += [a['uuid'] for a in (at or {}).get('results') or []
                                      if 'TASK-0067 v7 smoke' in (a.get('comment') or '') and a['uuid'] not in created['attachment']]
    for x in created['dispense']:
        print('  dispense', x, call('DELETE', FHIR + f'MedicationDispense/{x}')[0])
    for b, p in created['bed']:
        print('  bed', b, call('DELETE', f'beds/{b}?patientUuid={p}')[0])
    # complex obs (attachments, photo): purge, so no file stays behind in complex_obs (a void keeps it, VERIFY25 note a)
    for x in created['attachment'] + created['obs']:
        c = call('DELETE', f'obs/{x}?purge=true')[0]
        if not (200 <= c < 300):
            c = (c, call('DELETE', f'obs/{x}?reason=TASK-0067%20v7%20smoke')[0])
        print('  complex obs (purge)', x, c)
    for x in created['enrollment']:
        print('  enrollment', x, call('DELETE', f'programenrollment/{x}?reason=TASK-0067%20v7%20smoke')[0])
    for p, x in created['allergy']:
        print('  allergy', x, call('DELETE', f'patient/{p}/allergy/{x}?reason=TASK-0067%20v7%20smoke')[0])
    seen = set(created['queue'])
    for v in created['visit']:
        _, qs = call('GET', f'queue-entry?visit={v}&v=custom:(uuid)')
        seen |= {q['uuid'] for q in (qs or {}).get('results') or []}
    for x in sorted(x for x in seen if x):
        print('  queue-entry', x, call('DELETE', f'queue-entry/{x}?reason=TASK-0067%20v7%20smoke')[0])
    encs = set(created['encounter'])
    for v in created['visit']:
        _, es = call('GET', f'encounter?visit={v}&v=custom:(uuid)')
        encs |= {e['uuid'] for e in (es or {}).get('results') or []}
    for x in sorted(encs):
        print('  encounter', x, call('DELETE', f'encounter/{x}?reason=TASK-0067%20v7%20smoke')[0])
    for x in created['visit']:
        print('  visit', x, call('DELETE', f'visit/{x}?reason=TASK-0067%20v7%20smoke')[0])
    for x in created['patient']:
        c = call('DELETE', f'patient/{x}?purge=true')[0]
        if not (200 <= c < 300):
            c = (c, call('DELETE', f'patient/{x}?reason=TASK-0067%20v7%20smoke')[0])
        print('  patient (purge)', x, c)
    subprocess.run(['docker', 'exec', GW, 'rm', '-rf', GW_DIR])


_, vt = call('GET', 'visittype?v=custom:(uuid,display)')
VISIT_TYPE = next((x['uuid'] for x in vt['results'] if x['display'] == 'Facility Visit'), vt['results'][0]['uuid'])
_, locs = call('GET', 'location?tag=Visit%20Location&v=custom:(uuid)&limit=1')
LOCATION = locs['results'][0]['uuid']
ADMIN_PROVIDER = provider_of('doctor')  # a real provider for admin-made orders (orderer is client-set)
ID_TYPE = '05a29f94-c0ed-11e2-94be-8c13b969e334'  # OpenMRS ID (config-schema.ts registration.identifierTypeUuid default)
adt_setup()
patients = pick_patients(7)
SPARE = patients[6]  # no visit; only the must-not visit / episode starts target it
print('setup', json.dumps({'run': RUN, 'visitType': VISIT_TYPE, 'location': LOCATION, 'patients': patients,
                           'freeBeds': ADT['beds'], 'calibrate': CALIBRATE}))
stage_files()
try:
    visit_flow('doctor', patients[0], True, True, True, ward=(True, 0), episodes=True)
    visit_flow('midlevel', patients[1], True, True, True, ward=(True, 1), episodes=True)
    visit_flow('nurse', patients[2], True, False, False, ward=(False, 2), episodes=False, photo_ok=True)
    visit_flow('clerk', patients[3], False, False, False, ward=(True, 0, True), photo_ok=True)
    register_flow('clerk')
    for i, login in enumerate(('doctor', 'midlevel', 'nurse', 'clerk', 'lab_tech', 'pharmacist')):
        read_flow(login, patients[i])
    lab_visit, lab_enc = lab_flow(patients[4])
    drug_order_uuid, _ = pharm_flow(patients[5])
    clerk_refusals(lab_enc, drug_order_uuid, (patients[4], patients[5]))
finally:
    cleanup()
n_allowed = sum(1 for r in results if r['expect'] == '2xx' and not r.get('known'))
n_refused = sum(1 for r in results if r['expect'] == 403)
print(f"allowed {sum(1 for r in results if r['expect'] == '2xx' and not r.get('known') and r['pass'])}/{n_allowed}, "
      f"refused {sum(1 for r in results if r['expect'] == 403 and r['pass'])}/{n_refused}, "
      f"known {sum(1 for r in results if r.get('known'))}")
print('RESULT', 'OK' if ok else 'FAIL')
sys.exit(0 if ok else 1)
