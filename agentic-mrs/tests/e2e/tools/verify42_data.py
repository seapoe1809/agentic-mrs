#!/usr/bin/env python3
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""ui-tester VERIFY42 (episodes 1.8.4, gateway auth_request pre-checks, ai-gateway 2 s session cache). Wraps verify41_data.py.

  python3 -I tests/e2e/tools/verify42_data.py rest <tag> <run dir>   -> the VERIFY40 / 41 REST + ai-gateway access matrix (19 logins,
      cookie sessions, 429 retried and counted in results/v41-429.jsonl)
  python3 -I tests/e2e/tools/verify42_data.py upfx <tag> <run dir>   -> a synthetic staff member "Test Upload-Forty" (AMRS-V42U-<TAG>)
      with one reference (referee at example.org) for the revoked-session upload check; written as v40-<tag>.json (X only) so
      verify40_data cleanup voids / retires it like the other VERIFY40 staff
  python3 -I tests/e2e/tools/verify42_data.py cleanup <run dir>      -> verify40_data cleanup (void / retire, never purge)
"""
import json, os, sys, uuid
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import verify41_data as v41  # noqa: E402
w = v41.w


def upfx(tag, run):
    os.makedirs(run, exist_ok=True)
    d = {'tag': tag, 'today': w.iso(w.TODAY), 'X': w.person_provider('Upload-Forty', f'AMRS-V42U-{tag.upper()}'), 'A': None, 'records': {}}
    c, j = w.cred('POST', 'reference', {'uuid': str(uuid.uuid4()), 'provider': d['X']['provider'], 'refereeName': 'Test Referee-FortyTwo',
                                        'refereeRole': 'Chief of Medicine, Test General Hospital (synthetic)',
                                        'refereeEmail': 'referee-fortytwo@example.org', 'relationship': 'Supervisor (synthetic)',
                                        'notes': 'VERIFY42 synthetic'})
    d['records']['reference'] = w.v.must(c, j, 'reference')['uuid']
    json.dump(d, open(os.path.join(run, f'v40-{tag}.json'), 'w'), indent=1)
    print(json.dumps(d, indent=1))


if __name__ == '__main__':
    a = sys.argv
    {'rest': lambda: v41.rest(a[2], a[3]), 'upfx': lambda: upfx(a[2], a[3]), 'cleanup': lambda: w.cleanup(a[2])}[a[1]]()
