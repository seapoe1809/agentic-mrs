#!/usr/bin/env python3
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""ui-tester VERIFY35 fixtures (BUG-0360 on episodes 1.7.7), dev DB only, generated patients only ("Ivo Zzvk...").

  python3 -I tests/e2e/tools/verify35_data.py setup <tag> <run dir>  -> <run dir>/v33-<tag>.json, outpatient orders, nothing recorded:
      rn   Acetaminophen 325 mg every hour, activated 290 min ago, admitted to Ward 1 (Renew; ward / Tasks counts)
      cd   Acetaminophen every hour, 170 min ago (Change dose 1 -> 2)
      ha   Oxycodone 5mg (VERIFY32 high-alert test drug; run verify32_data setup first) every hour, 170 min ago (Renew + label photo)
      prn  Acetaminophen every hour, 170 min ago (Change dose to as needed: nothing carried)
      old  Acetaminophen every 4 hours, 30 h ago (Renew: slots older than 24 h not carried)
      stop Acetaminophen every hour, 170 min ago (Stop, no successor: nothing carried, R1)
  python3 -I tests/e2e/tools/verify35_data.py cleanup <run dir>      -> verify33_data cleanup (voids every v33-*.json patient + verify32 fixtures)
"""
import datetime, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import verify32_data as v  # noqa: E402
import verify33_data as w  # noqa: E402


class Set35(w.Set):
    def patient(self, key, birth, visit_hours=15):
        w.Set.patient(self, key, birth)
        if visit_hours > 15:  # an order older than the default visit start: move the visit start back
            vis = self.d['patients'][key]['visit']
            v.must(*v.call('POST', f'visit/{vis}', {'startDatetime': v.ts(self.t0 - w.H(visit_hours))}), 'visit start')


def setup(tag, run):
    v.CARE_IN = v.CARE_OUT  # the phone renews / changes / stops outpatient orders only
    v.DRUGS['oxy5'] = v.test_drug('oxy5')
    s = Set35(tag, run)
    t, adult = s.t0, datetime.datetime(1981, 5, 4)
    for key, drug, freq, ago in (('rn', 'acet', v.Q1H, w.M(290)), ('cd', 'acet', v.Q1H, w.M(170)), ('ha', 'oxy5', v.Q1H, w.M(170)),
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


if __name__ == '__main__':
    {'setup': lambda: setup(sys.argv[2], sys.argv[3]), 'cleanup': lambda: w.cleanup(sys.argv[2])}[sys.argv[1]]()
