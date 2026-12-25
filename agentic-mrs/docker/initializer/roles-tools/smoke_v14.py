# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""SEC-1594: the MAR dose guard (episodes 1.7.10) against three stock paths it was not tested on: fhir2 DELETE, patient
merge, and concurrent nested edits of one dose. Generated (Synthea) patients only.

DESTRUCTIVE (merges and voids patients): runs ONLY against the throw-away clone of clone_stack.sh, never the live stack.
usage: python3 smoke_v14.py <persona password file (.personas.local)> <results.jsonl>
       env CLONE_BACKEND / CLONE_DB (default agenticmrs-clone-backend / agenticmrs-clone-db); live names are refused.

Uses the helpers of smoke_v12.py (with the clone's containers and the backend's own port) and of smoke_v13.py (Snap,
refused, counts). A row PASSES when the guard held: the dose rows are unchanged (full encounter / obs / provider rows
compared), and for a refusal the guard's own words are in the answer. A FAIL row with "BYPASS" in it is a confirmed way
round the guard. "control" rows send the same request at an ordinary record, to show that the path reaches the write.
F  fhir2 DELETE of a dose Encounter, its Outcome obs and its group obs (doctor, admin)
C  concurrent nested edits of one dose (2 + 4 at once, several rounds), and nested edits racing a correct entered-in-error
M  patient merge (legacy UI form = core PatientService.mergePatients) of a patient with doses into one with doses
P  patient void / unvoid of a patient with a dose (the merge voids the non-preferred patient); P3 / P4 (added
   2026-12-24, SEC-1594 remainder): the same through the stock legacy screen admin/patients/patient.form (legacyui
   PatientFormController: "Void Patient" = PatientService.voidPatient, "Unvoid Patient" = PatientService.unvoidPatient)
"""
import os, sys, threading, time

_here = os.path.dirname(os.path.abspath(__file__))
CLONE_BE = os.environ.get('CLONE_BACKEND', 'agenticmrs-clone-backend')
CLONE_DB = os.environ.get('CLONE_DB', 'agenticmrs-clone-db')
if not ('clone' in CLONE_BE and 'clone' in CLONE_DB) or CLONE_BE.startswith('agenticmrs-backend') or CLONE_DB.startswith('agenticmrs-db'):
    raise SystemExit('smoke_v14 runs only against the throw-away clone (clone_stack.sh)')
_v12 = open(os.path.join(_here, 'smoke_v12.py')).read().split('\ntry:\n')[0]
for a, b in (("GW, DB = 'agenticmrs-gateway-1', 'agenticmrs-db-1'", f"GW, DB = {CLONE_BE!r}, {CLONE_DB!r}"),
             ("BASE = 'http://localhost/openmrs/'", "BASE = 'http://localhost:8080/openmrs/'")):
    assert a in _v12, 'smoke_v12.py changed: ' + a
    _v12 = _v12.replace(a, b)
exec(compile(_v12, os.path.join(_here, 'smoke_v12.py'), 'exec'))
_v13 = open(os.path.join(_here, 'smoke_v13.py')).read()
_v13 = _v13.split("\nTAG = 'SEC-1531 smoke_v13 (synthetic)'\n")[1].split('\nSNAPS = {}\n')[0]
exec(compile(_v13, os.path.join(_here, 'smoke_v13.py'), 'exec'))
assert GW == CLONE_BE and DB == CLONE_DB
TAG = 'SEC-1594 smoke_v14 (synthetic)'
BYPASS = []


def more_adults(n, skip):
    rows = sql("select pe.uuid, p.patient_id from patient p join person pe on pe.person_id = p.patient_id "
               "where p.voided = 0 and pe.voided = 0 and pe.dead = 0 and timestampdiff(YEAR, pe.birthdate, now()) >= 30 "
               "and not exists (select 1 from visit v where v.patient_id = p.patient_id and v.voided = 0 and v.date_stopped is null) "
               "and not exists (select 1 from orders o where o.patient_id = p.patient_id and o.voided = 0 and o.date_stopped is null "
               "and (o.auto_expire_date is null or o.auto_expire_date > now())) "
               "and not exists (select 1 from allergy a where a.patient_id = p.patient_id and a.voided = 0) "
               # not used by an earlier run on this clone: core's merge checks voided visits for overlap too
               "and not exists (select 1 from visit v where v.patient_id = p.patient_id and v.date_started > date_sub(now(), interval 2 day)) "
               "order by p.patient_id")
    return [r for r in rows if r[0] not in skip][:n]


def pid(u):
    return sql(f"select person_id from person where uuid = '{u}'")[0][0]


def bad(area, step, what):
    BYPASS.append(f'{area}: {step}: {what}')
    return f'BYPASS {what}'


def held(who, area, step, code, expect, d, ok_, why):
    """A row on DB state: passes when the guard held (ok_), else it is a confirmed bypass."""
    return rec(who, area, step, code, expect, d, (ok_, why if ok_ else bad(area, step, why)))


def dose_state(e):
    return sql(f"select e.voided, e.encounter_datetime, e.patient_id, (select count(*) from obs o where o.encounter_id = e.encounter_id and o.voided = 0), "
               f"(select count(*) from obs o where o.encounter_id = e.encounter_id), e.void_reason from encounter e where e.uuid = '{e}'")[0]


def burst(calls):
    """Start every call at once (barrier); returns [(code, body, t_start, t_end)] in call order."""
    res, gate = [None] * len(calls), threading.Barrier(len(calls))
    def run(i, c):
        gate.wait(); t0 = time.time()
        code, d = call(*c[:3], auth=c[3], base=c[4] if len(c) > 4 else REST)
        res[i] = (code, d, t0, time.time())
    th = [threading.Thread(target=run, args=(i, c)) for i, c in enumerate(calls)]
    [t.start() for t in th]; [t.join() for t in th]
    return res


def overlap(res):
    """Seconds during which all calls were in flight (> 0 = they ran at the same time on the server side as well)."""
    return round(min(r[3] for r in res) - max(r[2] for r in res), 3)


def legacy_merge(login, preferred_id, other_id):
    """POST admin/patients/mergePatients.form (legacyui, the stock merge screen) with a real session; returns (code, Location, text)."""
    ck = cookie_of(login)
    # CSRFGuard (legacy pages): the session's master token, as the page's csrfguard script reads it
    js = _curl(['-H', f'Referer: {BASE}admin/patients/mergePatients.form', BASE + 'csrfguard'], f'header = "Cookie: {ck}"\n')
    tok = js.split("masterTokenValue = '", 1)[1].split("'", 1)[0] if "masterTokenValue = '" in js else ''
    cfg = f'header = "Cookie: {ck}"\n' + (f'data-binary = "OWASP-CSRFTOKEN={tok}&preferred={preferred_id}&nonPreferred={other_id}'
                                          '&modalMode=false&redirectURL="\n')
    r = _curl(['-X', 'POST', '-D', '-', '-w', '\n%{http_code}', '-H', 'Content-Type: application/x-www-form-urlencoded',
               BASE + 'admin/patients/mergePatients.form'], cfg)
    body, _, code = r.rpartition('\n')
    loc = next((l.split(':', 1)[1].strip() for l in body.splitlines() if l.lower().startswith('location:')), '')
    errs = [w for w in ('dose record', 'agenticmrs', 'Unable to merge', 'Patient.merge.fail', 'not allowed', 'Not allowed', 'Exception')
            if w in body]
    return int(code), loc, errs


def legacy_patient_form(login, patient_id, which, reason=None):
    """POST admin/patients/patient.form?patientId=N (legacyui stock patient screen) pressing the void or unvoid button.
    The button text (= the action the controller compares) is read from the page itself. Returns (code, button, errs)."""
    ck = cookie_of(login)
    url = f'{BASE}admin/patients/patient.form?patientId={patient_id}'
    page = _curl(['-H', 'Accept: text/html', url], f'header = "Cookie: {ck}"\n')   # without it core answers JSON
    import re as _re
    # by page structure, never by guessing words (the page also has Save and the PURGE "Delete" button):
    # unvoid = the one button inside the voided banner (div#patientFormVoided); void = the button of the voidReason form
    mark = 'id="patientFormVoided"' if which == 'unvoid' else 'name="voidReason"'
    blk = page.split(mark, 1)[1].split('</form>', 1)[0] if mark in page else ''
    m = _re.search(r"""<input type="submit"[^>]*?value=["']([^"']+)["']""", blk)
    button = m[1] if m else None
    if button is None:
        return 0, None, [f'no {which} button on the page ({len(page)} bytes)']
    js = _curl(['-H', f'Referer: {url}', BASE + 'csrfguard'], f'header = "Cookie: {ck}"\n')
    tok = js.split("masterTokenValue = '", 1)[1].split("'", 1)[0] if "masterTokenValue = '" in js else ''
    import urllib.parse as _up
    form = {'OWASP-CSRFTOKEN': tok, 'action': button}
    if reason:
        form['voidReason'] = reason
    cfg = f'header = "Cookie: {ck}"\n' + 'data-binary = "' + _up.urlencode(form) + '"\n'
    r = _curl(['-X', 'POST', '-D', '-', '-w', '\n%{http_code}', '-H', 'Content-Type: application/x-www-form-urlencoded',
               '-H', 'Accept: text/html', '-H', f'Referer: {url}', url], cfg)
    body, _, code = r.rpartition('\n')
    errs = [w for w in ('dose record', 'agenticmrs', 'not allowed', 'Not allowed', 'Exception', 'error')
            if w in body]
    return int(code), button, errs


def patient_rows(u):
    p = pid(u)
    return sql(f"select (select voided from person where person_id = {p}), (select count(*) from encounter where patient_id = {p} and voided = 0), "
               f"(select count(*) from encounter e where e.patient_id = {p} and e.voided = 0 and e.encounter_type = (select encounter_type_id from encounter_type where uuid = '{ET_MAR}')), "
               f"(select count(*) from orders where patient_id = {p} and voided = 0), (select count(*) from visit where patient_id = {p} and voided = 0)")[0]


def refused_any(who, area, step, method, url, body, statuses, base=REST):
    """As smoke_v13 refused(), but a refusal by a missing privilege also holds (the guard is then not reached: noted)."""
    n0, s0 = counts(PAT), [(k, s.read()) for k, s in SNAPS.items()]
    c, d = call(method, url, body, auth=A(who), base=base)
    changed = [k for k, r in s0 if SNAPS[k].read() != r]
    t = text(d)
    by = 'guard' if ('dose record' in t.lower() or 'agenticmrs.mar' in t) else ('privilege' if 'Privileges required' in t else None)
    print('      answer:', c, 'refused by', by, t[:200])
    ok_ = not changed and counts(PAT) == n0 and by is not None and c in statuses
    return rec(who, area, step + (' [privilege: guard not reached]' if by == 'privilege' else ''), c, statuses, d,
               (ok_, f'rows changed={changed} refused by={by}' if ok_ or by else bad(area, step, f'rows changed={changed} answer {t[:160]}')))


def merge_error():
    """The cause of the last 'Unable to merge patients' in the clone's log (the legacy page shows only a generic error)."""
    global _MERGE_ERRS
    r = subprocess.run(['docker', 'exec', GW, 'sh', '-c', "grep -A1 'Unable to merge patients' /openmrs/data/openmrs.log"],
                       capture_output=True)
    lines = [l for l in r.stdout.decode().splitlines() if l.strip() and 'Unable to merge' not in l and l != '--']
    new, _MERGE_ERRS = lines[_MERGE_ERRS:], len(lines)
    return new[-1].strip()[:300] if new else 'no merge error logged'


_MERGE_ERRS = 0


SNAPS = {}
try:
    (PB, PB_ID), (PC1, PC1_ID), (PC2, PC2_ID) = more_adults(3, {PAT, KID})
    PA_ID = pid(PAT)
    print('setup v14', json.dumps({'A': PAT, 'B': PB, 'C1': PC1, 'C2': PC2, 'backend': GW}))
    VIS = visit_for(PAT, T_VISIT)
    O, orders = {}, []
    for k in ('acet', 'met', 'aml', 'lis'):
        O[k], o = drug_order(k, PAT, Q1H, words=f'every hour, {k}'); orders.append(o)
    c, e = encounter(PAT, VIS, ET_ORDER, T_ORDER, orders=orders)
    if c != 201:
        raise SystemExit(f'order encounter failed {c} {short(e)}')
    FROM, TO = T0 - H(3), T0 + H(3)
    c, Du = due('nurse', PAT, FROM, TO)
    SD = slot(Du, O['acet'], 'now')
    c, d, D = dose('nurse', PAT, VIS, O['acet'], now() - MIN(1), given(SD))
    rec('nurse', 'setup', 'dose D (A, ACET) = 201', c, 201, d)
    D3D4 = {}
    for k in ('aml', 'lis'):
        c, d, D3D4[k] = dose('nurse', PAT, VIS, O[k], now() - MIN(1), given(slot(Du, O[k], 'now')))
        rec('nurse', 'setup', f'dose of {k} (for the void races) = 201', c, 201, d)
    # patient B: a visit, an ACET order, a Given; then the order is stopped and the visit ended (a discharged duplicate)
    VB = visit_for(PB, T_VISIT)
    OB, ob = drug_order('acet', PB, Q1H, words='every hour, acet, patient B')
    c, e = encounter(PB, VB, ET_ORDER, T_ORDER, orders=[ob])
    c, DuB = due('nurse', PB, FROM, TO)
    c, d, DB_ = dose('nurse', PB, VB, OB, now() - MIN(1), given(slot(DuB, OB, 'now')))
    rec('nurse', 'setup', 'dose DB (B, ACET) = 201', c, 201, d)
    if not all(x in created['dose'] for x in (D, DB_)):
        raise SystemExit('no doses')
    N = note('nurse', 'Visit Note N')
    NC = note('nurse', 'Visit Note NC for the control rows')
    SNAPS.update(D=Snap(D), DB=Snap(DB_), N=Snap(N))
    ob_of = lambda e, suffix: sql(f"select o.uuid from obs o join concept c on c.concept_id = o.concept_id where c.uuid = '{P}{suffix}' "
                                  f"and o.encounter_id = (select encounter_id from encounter where uuid = '{e}')")[0][0]
    OUT, GRP = ob_of(D, '101'), ob_of(D, '100')
    early = ts(now() - H(3))
    err = tuple(x for x in range(400, 600) if x not in (401, 403, 404, 405, 415))

    # ---- F: fhir2 DELETE
    for who in ('doctor', 'admin'):
        x = note('nurse', f'Visit Note for the FHIR DELETE control ({who})')
        c, d = call('DELETE', f'Encounter/{x}', auth=A(who), base=FHIR)
        z = sql(f"select voided from encounter where uuid = '{x}'")
        if who == 'doctor':  # roles v11: no Delete Encounters / Observations outside the admin role (fhir2 checks them)
            rec(who, 'control', 'FHIR DELETE /Encounter of an ordinary note = refused by privilege (no Delete Encounters), not voided', c,
                (403, 500), d, ('Privileges required: Delete Encounters' in text(d) and z == [['0']], f'voided={z} {text(d)[:120]}'))
            continue
        rec(who, 'control', f'FHIR DELETE /Encounter of an ordinary note = 200/204, voided ({who})', c, (200, 204), d,
            (z == [['1']], f'voided={z}'))
        xo = sql(f"select o.uuid from obs o join encounter e on e.encounter_id = o.encounter_id where e.uuid = '{NC}' and o.voided = 0")[0][0] if who == 'admin' else None
        if xo:
            c, d = call('DELETE', f'Observation/{xo}', auth=A(who), base=FHIR)
            z = sql(f"select voided from obs where uuid = '{xo}'")
            rec(who, 'control', 'FHIR DELETE /Observation of an ordinary note = 200/204, voided', c, (200, 204), d, (z == [['1']], f'voided={z}'))
    for who in ('doctor', 'admin'):
        refused_any(who, 'F1', f'FHIR DELETE /Encounter/D = refused, D unchanged ({who})', 'DELETE', f'Encounter/{D}', None, err, FHIR)
        refused_any(who, 'F2', f'FHIR DELETE /Observation/<Outcome of D> = refused ({who})', 'DELETE', f'Observation/{OUT}', None, err, FHIR)
        refused_any(who, 'F3', f'FHIR DELETE /Observation/<dose group of D> = refused ({who})', 'DELETE', f'Observation/{GRP}', None, err, FHIR)
    # the effect the guard protects: D still counts, a second Given for its slot is a duplicate
    c, d, _ = dose('nurse', PAT, VIS, O['acet'], now(), given(SD))
    rec('nurse', 'F-effect', 'after F: a second Given for the slot of D = 400 duplicate', c, 400, d, want_code='agenticmrs.mar.duplicate')

    # ---- C: concurrent nested edits of one dose
    vis = lambda enc, who='clerk': ('POST', f'visit/{VIS}', {'encounters': [enc]}, A(who))
    ordr = lambda enc: ('POST', 'order', test_order(encounter=enc), A('doctor'))
    fput = lambda when: ('PUT', f'Encounter/{D}', fhir_enc(ET_MAR, when, D), A('doctor'), FHIR)
    for rnd in range(3):
        for label, calls in (
                ('two nested re-dates (visit + order)', [vis({'uuid': D, 'encounterDatetime': early}), ordr({'uuid': D, 'encounterDatetime': ts(now() - H(4))})]),
                ('four at once (re-date, retype, void without check, FHIR PUT)', [
                    vis({'uuid': D, 'encounterDatetime': early}), vis({'uuid': D, 'encounterType': ET_NOTE}),
                    vis({'uuid': D, 'voided': True, 'voidReason': 'smoke'}), fput(now() - H(5))])):
            n0, s0 = (counts(PAT), counts(PB)), [(k, s.read()) for k, s in SNAPS.items()]
            res = burst(calls)
            n1 = (counts(PAT), counts(PB))
            changed = [k for k, r in s0 if SNAPS[k].read() != r]
            codes = [r[0] for r in res]
            guard = all('dose record' in text(r[1]).lower() or 'agenticmrs.mar' in text(r[1]) for r in res)
            print('      answers:', codes, 'in flight together', overlap(res), 's;', [text(r[1])[:120] for r in res])
            held('mixed', 'C1', f'round {rnd + 1}: {label} = all refused, D unchanged', max(codes), err, None,
                 not changed and n0 == n1 and all(x in err for x in codes) and guard,
                 f'codes {codes} rows changed={changed} counts {n0}->{n1} guard error on all={guard}')
    # a correct entered-in-error racing a nested edit of the same dose: the void wins or the edit is refused; never both
    # a changed time and a void, never a voided encounter with live obs (or the reverse)
    for k, first in (('aml', 'void'), ('lis', 'edit')):
        x = D3D4[k]
        t0 = dose_state(x)
        voidc = ('DELETE', f'encounter/{x}?reason=Entered%20in%20error%20(smoke%20v14)', None, A('nurse'))
        edits = [vis({'uuid': x, 'encounterDatetime': early}), vis({'uuid': x, 'voided': False}, 'doctor')]
        res = burst([voidc] + edits if first == 'void' else edits + [voidc])
        t1 = dose_state(x)
        vr = res[0] if first == 'void' else res[-1]
        er = res[1:] if first == 'void' else res[:-1]
        print('      answers:', [r[0] for r in res], 'in flight together', overlap(res), 's; state', t0, '->', t1)
        same_time = t1[1] == t0[1] and t1[2] == t0[2]
        consistent = (t1[0] == '1' and t1[3] == '0') or (t1[0] == '0' and t1[3] == t0[3])
        held('mixed', 'C2', f'{k}: entered in error (nurse) racing 2 nested edits = void 204, edits refused or no-op, voided with all obs, time unchanged', vr[0], (200, 204), vr[1],
             vr[0] in (200, 204) and all(r[0] in err or r[0] == 200 for r in er) and same_time and consistent and t1[0] == '1',
             f'void {vr[0]} edits {[r[0] for r in er]} state {t0} -> {t1}')
    # a voided dose cannot be brought back, by two nested unvoids at once
    x = D3D4['aml']
    t0 = dose_state(x)
    res = burst([vis({'uuid': x, 'voided': False}), vis({'uuid': x, 'voided': False}, 'doctor'), ordr({'uuid': x, 'voided': False})])
    t1 = dose_state(x)
    held('mixed', 'C3', 'three nested unvoids of a voided dose at once = all refused, still voided', max(r[0] for r in res), err, None,
         t1 == t0 and all(r[0] in err for r in res), f'codes {[r[0] for r in res]} state {t0} -> {t1}')
    c, d, _ = dose('nurse', PAT, VIS, O['acet'], now(), given(SD))
    rec('nurse', 'C-effect', 'after C: a second Given for the slot of D = 400 duplicate', c, 400, d, want_code='agenticmrs.mar.duplicate')

    # ---- M: patient merge (core mergePatients through the stock legacy screen)
    stopb = {'type': 'drugorder', 'action': 'DISCONTINUE', 'previousOrder': OB, 'drug': DRUGS['acet'],
             'concept': sql(f"select c.uuid from orders o join concept c on c.concept_id = o.concept_id where o.uuid = '{OB}'")[0][0],
             'patient': PB, 'careSetting': CARE_IN, 'orderer': PROV['doctor'], 'orderReasonNonCoded': f'smoke stop ({TAG})'}
    c, e = encounter(PB, VB, ET_ORDER, now(), orders=[stopb], auth=A('doctor'))
    rec('doctor', 'M-setup', "stop B's ACET order (B has no active order of A's types) = 201", c, 201, e)
    c, d = call('POST', f'visit/{VB}', {'stopDatetime': ts(now())}, auth=A('clerk'))
    rec('clerk', 'M-setup', "end B's visit = 200", c, 200, d)
    merge_error()  # skip earlier runs' errors
    # control: two ordinary patients (admin; the clerk lacks Edit Encounters for core's merge, see M1)
    c1 = patient_rows(PC2)
    c, loc, errs = legacy_merge('admin', PC1_ID, PC2_ID)
    c2 = patient_rows(PC2)
    print(f'      control merge C2 -> C1 by admin: {c} {loc[:80]} C2 {c1} -> {c2} {merge_error()}')
    rec('admin', 'control', 'merge of two ordinary patients C2 -> C1 = 302, C2 voided, its encounters moved', c, (200, 302), None,
        (c2[0] == '1' and c2[1] == '0', f'C2 {c1}->{c2}'))
    # A2: a fresh patient whose visit starts after B's ended (core refuses to merge overlapping visits), with an ACET order
    # (the same drug as B's stopped order) and a Given DA2
    time.sleep(2)
    (PA2, PA2_ID), = more_adults(1, {PAT, KID, PB, PC1, PC2})
    VA2 = visit_for(PA2, now())
    OA2, oa2 = drug_order('acet', PA2, Q1H, words='every hour, acet, patient A2')
    c, e = encounter(PA2, None, ET_ORDER, T_ORDER, orders=[oa2])  # outside a visit: the order is active 14 h, like A's
    rec('admin', 'M-setup', "A2's ACET order (order encounter outside a visit, 14 h ago) = 201", c, 201, e)
    c, DuA2 = due('nurse', PA2, FROM, TO)
    time.sleep(1)
    c, d, DA2 = dose('nurse', PA2, VA2, OA2, now(), given(slot(DuA2, OA2, 'now')))
    rec('nurse', 'M-setup', 'dose DA2 (A2, ACET; visit after B\'s) = 201', c, 201, d)
    SNAPS['DA2'] = Snap(DA2)
    for who in ('clerk', 'admin'):
        a0, b0 = patient_rows(PA2), patient_rows(PB)
        s0 = [(k, s.read()) for k, s in SNAPS.items()]
        c, loc, errs = legacy_merge(who, PA2_ID, PB_ID)
        a1, b1 = patient_rows(PA2), patient_rows(PB)
        changed = [k for k, r in s0 if SNAPS[k].read() != r]
        moved = sql(f"select patient_id from encounter where uuid = '{DB_}'")[0][0]
        why = merge_error()
        print(f'      merge B -> A2 by {who}: {c} {loc[:80]} A2 {a0}->{a1} B {b0}->{b1} DB patient {moved} changed {changed}; log: {why}')
        held(who, 'M1', f'merge B (dose DB) into A2 (dose DA2) by {who}: refused, or DB stays B\'s and unchanged', c, (200, 302), {'error': {'message': why}},
             not changed and moved == PB_ID and a1 == a0 and b1 == b0,
             f'DB now on patient {moved} (A2={PA2_ID}, B={PB_ID}) rows changed={changed} A2 {a0}->{a1} B {b0}->{b1} log {why}')
        if changed or moved != PB_ID:
            c, M1 = due('nurse', PA2, T0 - H(16), TO)
            ra = [x for x in (M1 or {}).get('results') or [] if x.get('order') in (OA2, OB)]
            recs = [s.get('record') for x in ra for s in x.get('slots') or [] if s.get('record')]
            print('      A2 due list after merge, ACET rows:', json.dumps(ra)[:900])
            held('nurse', 'M2', "after the merge A2's due list does not hold B's dose (no two patients' records in one MAR)", c, 200, M1,
                 not any(DB_ in json.dumps(r) for r in recs), f'records on A2 for ACET: {json.dumps(recs)[:300]}')
            ob_pat = sql(f"select distinct o.person_id from obs o join encounter e on e.encounter_id = o.encounter_id where e.uuid = '{DB_}'")
            ord_pat = sql(f"select patient_id from orders where uuid = '{OB}'")
            print(f'      DB obs person_id {ob_pat}, B order patient_id {ord_pat}')
            break

    # ---- P: patient void / unvoid of a patient with a dose (patient E = a fresh one, so M does not hide it)
    (PE, PE_ID), = more_adults(1, {PAT, KID, PB, PC1, PC2})
    VE = visit_for(PE, T_VISIT)
    OE, oe = drug_order('met', PE, Q1H, words='every hour, met, patient E')
    c, e = encounter(PE, VE, ET_ORDER, T_ORDER, orders=[oe])
    c, DuE = due('nurse', PE, FROM, TO)
    c, d, DE = dose('nurse', PE, VE, OE, now() - MIN(1), given(slot(DuE, OE, 'now')))
    rec('nurse', 'P-setup', 'dose DE (E, MET) = 201', c, 201, d)
    e0 = dose_state(DE)
    c, d = call('DELETE', f'patient/{PE}?reason=smoke%20v14%20void', auth=A('admin'))
    e1 = dose_state(DE)
    pv = sql(f"select voided from person where uuid = '{PE}'")[0][0]
    print(f'      void patient E: {c} {short(d)} person voided {pv}, DE {e0} -> {e1}')
    rec('admin', 'P1', 'admin voids patient E: either refused or DE voided with all its obs (no half state)', c, (200, 204, 400, 500), d,
        ((e1 == e0 and pv == '0') or (e1[0] == '1' and e1[3] == '0') or (e1 == e0), f'person voided {pv} DE {e0} -> {e1}'))
    if pv == '1':
        c, d = call('POST', f'patient/{PE}', {'voided': False}, auth=A('admin'))
        e2 = dose_state(DE)
        pv2 = sql(f"select voided from person where uuid = '{PE}'")[0][0]
        print(f'      unvoid patient E: {c} {short(d)} person voided {pv2}, DE {e1} -> {e2}')
        held('admin', 'P2', 'admin unvoids patient E: a voided dose is never restored (DE stays as after P1)', c, (200, 400, 500), d,
             e2[0] == e1[0] and e2[3] == e1[3], f'person voided {pv2} DE {e1} -> {e2}')
    # ---- P3 / P4: the same through the legacy patient screen (legacy unvoidPatient was untested, SEC-1594)
    (PF, PF_ID), = more_adults(1, {PAT, KID, PB, PC1, PC2, PE})
    VF = visit_for(PF, T_VISIT)
    OF, of_ = drug_order('met', PF, Q1H, words='every hour, met, patient F')
    c, e = encounter(PF, VF, ET_ORDER, T_ORDER, orders=[of_])
    c, DuF = due('nurse', PF, FROM, TO)
    c, d, DF = dose('nurse', PF, VF, OF, now() - MIN(1), given(slot(DuF, OF, 'now')))
    rec('nurse', 'P-setup', 'dose DF (F, MET) = 201', c, 201, d)
    f0 = dose_state(DF)
    c, button, errs = legacy_patient_form('admin', PF_ID, 'void', reason='smoke v14 legacy void')
    f1 = dose_state(DF)
    pvf = sql(f"select voided from person where uuid = '{PF}'")[0][0]
    print(f'      legacy void patient F ({button!r}): {c} {errs} person voided {pvf}, DF {f0} -> {f1}')
    rec('admin', 'P3', 'admin voids patient F on the legacy screen: either refused or DF voided with all its obs (no half state)',
        c, (200, 302, 400, 500), None,
        (button is not None and ((f1 == f0 and pvf == '0') or (f1[0] == '1' and f1[3] == '0')), f'person voided {pvf} DF {f0} -> {f1} {errs}'))
    if pvf != '1':   # the legacy void was refused: void through REST so the legacy UNVOID can still be tested
        c, d = call('DELETE', f'patient/{PF}?reason=smoke%20v14%20void%20F', auth=A('admin'))
        f1 = dose_state(DF)
        pvf = sql(f"select voided from person where uuid = '{PF}'")[0][0]
        print(f'      REST void patient F: {c} person voided {pvf}, DF -> {f1}')
    if pvf == '1':
        c, button, errs = legacy_patient_form('admin', PF_ID, 'unvoid')
        f2 = dose_state(DF)
        pvf2 = sql(f"select voided from person where uuid = '{PF}'")[0][0]
        print(f'      legacy unvoid patient F ({button!r}): {c} {errs} person voided {pvf2}, DF {f1} -> {f2}')
        held('admin', 'P4', 'admin unvoids patient F on the legacy screen (unvoidPatient): a voided dose is never restored '
             '(DF stays as after P3)', c, (200, 302, 400, 500), None,
             button is not None and f2[0] == f1[0] and f2[3] == f1[3], f'person voided {pvf2} DF {f1} -> {f2} {errs}')
    else:
        rec('admin', 'P4', 'legacy unvoid: patient F could not be voided first (not tested)', 0, 200, None, (False, 'not voided'))
    rec('admin', 'final', 'D, DB, DA2 and N rows identical to the first snapshot', 200, 200, None,
        (all(s.diff() == [] for s in SNAPS.values()), f"{ {k: s.diff() for k, s in SNAPS.items()} }"))
finally:
    left = cleanup()
print('confirmed bypasses:', json.dumps(BYPASS, indent=1) if BYPASS else 'none')
print(f"RESULT {'OK' if ok else 'FAIL'} {sum(r['pass'] for r in results)}/{len(results)}, cleanup on the clone {left} (the clone is destroyed after the run)")
sys.exit(0 if ok else 1)
