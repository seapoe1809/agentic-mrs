#!/usr/bin/env python3
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""ui-tester VERIFY36 fixtures (BUG-0361 / 0362 / 0363 on episodes 1.7.8), dev DB only, generated patients only ("Ivo Zzvk...").

  python3 -I tests/e2e/tools/verify36_data.py setup <tag> <run dir>  -> <run dir>/v33-<tag>.json, as verify35_data setup, except
      cd   Acetaminophen every hour, 230 min ago (Change dose 1 -> 2; needs >= 3 missed slots: Not given, late Given, REST + blocked read)
  python3 -I tests/e2e/tools/verify36_data.py missed20 <run dir> -> <run dir>/v33-missed.json, verify34 missed with the order 20 h old (14:30-22:30Z)
  python3 -I tests/e2e/tools/verify36_data.py appt <run dir>     -> a Scheduled appointment today (+30 min) for the persona-matrix patient
  python3 -I tests/e2e/tools/verify36_data.py apptvoid <run dir> -> cancels and voids it
  python3 -I tests/e2e/tools/verify36_data.py cleanup <run dir>  -> verify33_data cleanup (voids every v33-*.json patient + verify32 fixtures)
"""
import datetime, json, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import verify32_data as v  # noqa: E402
import verify33_data as w  # noqa: E402
import verify35_data as x  # noqa: E402

APPT_PATIENT = 'fa48f468-eb4e-475a-80db-7678adc2e2c7'  # Synthea patient the persona matrix uses for check-in (VERIFY35)
APPT_SERVICE = '1ef43565-9c96-4f58-bfd2-c864c7cedac1'
OUTPATIENT = '44c3efb0-2583-4c80-a79e-1f756a03c0a1'


def setup(tag, run):
    v.CARE_IN = v.CARE_OUT
    v.DRUGS['oxy5'] = v.test_drug('oxy5')
    s = x.Set35(tag, run)
    t, adult = s.t0, datetime.datetime(1981, 5, 4)
    for key, drug, freq, ago in (('rn', 'acet', v.Q1H, w.M(290)), ('cd', 'acet', v.Q1H, w.M(230)), ('ha', 'oxy5', v.Q1H, w.M(170)),
                                 ('prn', 'acet', v.Q1H, w.M(170)), ('old', 'acet', v.Q4H, w.H(30)), ('stop', 'acet', v.Q1H, w.M(170))):
        s.patient(key, adult, 31 if ago > w.H(15) else 15)
        s.orders(key, t - ago, [(drug, drug, freq, '')])
        s.d['patients'][key]['activated'] = v.ts(t - ago)
    m = s.d['patients']['rn']
    a = v.must(*v.call('POST', 'encounter', {'patient': m['uuid'], 'encounterType': v.ET_ADMIT, 'visit': m['visit'], 'location': v.WARD1,
                                            'encounterDatetime': v.ts(t - w.M(290)),
                                            'encounterProviders': [{'provider': s.prov, 'encounterRole': v.ROLE_CLINICIAN}]}), 'admission')
    s.d['encounter'].append(a['uuid'])
    s.save()
    print(tag, {k: p['name'] for k, p in s.d['patients'].items()})


def missed20(run):
    """verify34_data missed with the order 20 h old (not 14 h): its 02:30Z slot is 12-24 h old and after activation between 14:30Z and 22:30Z."""
    s = x.Set35('missed', run)
    s.patient('missed', datetime.datetime(1981, 5, 4), 21)
    s.orders('missed', s.t0 - w.H(20), [('aml', 'aml', v.OD, '')])
    m = s.d['patients']['missed']
    a = v.must(*v.call('POST', 'encounter', {'patient': m['uuid'], 'encounterType': v.ET_ADMIT, 'visit': m['visit'], 'location': v.WARD1,
                                            'encounterDatetime': v.ts(s.t0 - w.H(20)),
                                            'encounterProviders': [{'provider': s.prov, 'encounterRole': v.ROLE_CLINICIAN}]}), 'admission')
    s.d['encounter'].append(a['uuid'])
    s.save()
    print(m['name'], m['uuid'])


def appt(run):
    start = v.now() + datetime.timedelta(minutes=30)
    if start.date() != v.now().date():
        start = v.now() + datetime.timedelta(minutes=2)
    a = v.must(*v.call('POST', 'appointment', {'patientUuid': APPT_PATIENT, 'serviceUuid': APPT_SERVICE, 'startDateTime': v.ts(start),
                                               'endDateTime': v.ts(start + datetime.timedelta(minutes=15)), 'appointmentKind': 'Scheduled',
                                               'locationUuid': OUTPATIENT, 'comments': 'VERIFY36 ui-tester (synthetic)'}), 'appointment')
    json.dump({'appointment': a['uuid'], 'start': v.ts(start)}, open(os.path.join(run, 'appt.json'), 'w'))
    print(a['uuid'], a.get('status'), v.ts(start))


def apptvoid(run):
    u = json.load(open(os.path.join(run, 'appt.json')))['appointment']
    c, _ = v.call('POST', f'appointments/{u}/status-change', {'toStatus': 'Cancelled', 'onDate': v.ts(v.now())})
    print('cancel', c)
    rows = v.sql(f"select voided, status from patient_appointment where uuid = '{u}'")
    if rows and rows[0][0] == '0':  # the appointments REST has no void: void the test row itself (synthetic, created by appt above)
        v.sql(f"update patient_appointment set voided = 1, voided_by = 1, date_voided = now(), void_reason = 'VERIFY36 ui-tester cleanup' "
              f"where uuid = '{u}' and comments = 'VERIFY36 ui-tester (synthetic)'")
    print('now', v.sql(f"select voided, status from patient_appointment where uuid = '{u}'"))


if __name__ == '__main__':
    {'setup': lambda: setup(sys.argv[2], sys.argv[3]), 'missed20': lambda: missed20(sys.argv[2]), 'appt': lambda: appt(sys.argv[2]), 'apptvoid': lambda: apptvoid(sys.argv[2]),
     'cleanup': lambda: w.cleanup(sys.argv[2])}[sys.argv[1]]()
