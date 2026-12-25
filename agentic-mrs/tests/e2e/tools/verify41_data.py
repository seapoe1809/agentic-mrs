#!/usr/bin/env python3
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""ui-tester VERIFY41 (episodes 1.8.2, gateway with the SEC-1776 rate limits). Wraps verify40_data.py (same synthetic data).

  python3 -I tests/e2e/tools/verify41_data.py rest <tag> <run dir>  -> the VERIFY40 REST + ai-gateway access matrix (19 logins);
      a 429 from the gateway rate limit is retried after a pause and counted (results/v41-429.jsonl), so the access verdicts
      stay about 200 / 403. The matrix bursts ~50 document / extract calls from one address in seconds: not a normal journey.
  python3 -I tests/e2e/tools/verify41_data.py burst <run dir>       -> info: how many quick GET /credentialing/document a single
      admin cookie session gets before the first 429 (documents the limit; not a pass / fail of the product)
  python3 -I tests/e2e/tools/verify41_data.py cleanup <run dir>     -> verify40_data cleanup
"""
import json, os, sys, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import verify40_data as w  # noqa: E402

_raw = w.raw
LOG = []


def raw429(op, method, url, data=None, ctype=None):
    for attempt in range(8):
        st, body = _raw(op, method, url, data, ctype)
        if st != 429:
            return st, body
        LOG.append({'method': method, 'url': url.split('/openmrs')[-1].split('?')[0], 'attempt': attempt, 'at': time.strftime('%H:%M:%S')})
        time.sleep(4)
    return st, body


def rest(tag, run):
    w.raw = raw429
    w.rest(tag, run)
    os.makedirs(os.path.join(run, 'results'), exist_ok=True)
    with open(os.path.join(run, 'results', 'v41-429.jsonl'), 'a') as f:
        for r in LOG:
            f.write(json.dumps(r) + '\n')
        f.write(json.dumps({'summary': 'matrix 429 retries', 'count': len(LOG)}) + '\n')
    print('429 retries during the matrix:', len(LOG))


def burst(run):
    op = w.session_cookie('super_admin')
    d = None
    for f in sorted(os.listdir(run)):
        if f.startswith('v40-') and f.endswith('.json'):
            d = json.load(open(os.path.join(run, f)))
    prov = d['X']['provider'] if d else ''
    out = []
    for i in range(1, 25):
        st, _ = _raw(op, 'GET', f'{w.BASE}/ws/rest/v1/{w.C}/document?provider={prov}')
        out.append(st)
        if st == 429:
            break
    first = next((i + 1 for i, s in enumerate(out) if s == 429), None)
    row = {'step': 'info: quick GET document with one admin cookie session', 'statuses': out, 'first429': first}
    with open(os.path.join(run, 'results', 'v41-429.jsonl'), 'a') as f:
        f.write(json.dumps(row) + '\n')
    print(json.dumps(row))


if __name__ == '__main__':
    a = sys.argv
    {'rest': lambda: rest(a[2], a[3]), 'burst': lambda: burst(a[2]), 'cleanup': lambda: w.cleanup(a[2])}[a[1]]()
