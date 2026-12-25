#!/usr/bin/env python3
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""ui-tester VERIFY34 fixtures (episodes 1.7.6), dev DB only, generated patients only ("Ivo Zzvk...").

  python3 -I tests/e2e/tools/verify34_data.py missed <run dir>   -> <run dir>/v33-missed.json: one patient admitted to Ward 1
      with Amlodipine 5 mg once daily activated 14 h ago; its 08:00 India time (02:30Z) dose is never recorded.
      Meaningful when that slot is > 12 h and < 24 h old (14:30Z .. 02:30Z next day).
  python3 -I tests/e2e/tools/verify34_data.py renewmiss <tag> <run dir> -> <run dir>/v33-<tag>.json: outpatient Acetaminophen q1h, 150 min old, 2 overdue
  python3 -I tests/e2e/tools/verify34_data.py cleanup <run dir>  -> verify33_data cleanup (voids every v33-*.json patient + verify32 fixtures)
"""
import os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import verify32_data as v  # noqa: E402
import verify33_data as w  # noqa: E402


def missed(run):
    s = w.Set('missed', run)
    s.patient('missed', w.datetime.datetime(1981, 5, 4))
    s.orders('missed', s.t0 - w.H(14), [('aml', 'aml', v.OD, '')])
    m = s.d['patients']['missed']
    a = v.must(*v.call('POST', 'encounter', {'patient': m['uuid'], 'encounterType': v.ET_ADMIT, 'visit': m['visit'], 'location': v.WARD1,
                                            'encounterDatetime': v.ts(s.t0 - w.H(14)),
                                            'encounterProviders': [{'provider': s.prov, 'encounterRole': v.ROLE_CLINICIAN}]}), 'admission')
    s.d['encounter'].append(a['uuid'])
    s.save()
    print(m)


def renewmiss(tag, run):
    """Outpatient Acetaminophen every hour, activated 150 min ago, nothing recorded: two overdue slots. For the renewal probe."""
    v.CARE_IN = v.CARE_OUT  # the phone renews outpatient orders only
    s = w.Set(tag, run)
    s.patient('rm', w.datetime.datetime(1981, 5, 4))
    s.orders('rm', s.t0 - w.M(150), [('acet', 'acet', v.Q1H, '')])
    print(s.d['patients']['rm'])


if __name__ == '__main__':
    {'missed': lambda: missed(sys.argv[2]), 'renewmiss': lambda: renewmiss(sys.argv[2], sys.argv[3]), 'cleanup': lambda: w.cleanup(sys.argv[2])}[sys.argv[1]]()
