# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""TASK-0064 runbook step 1 (drift check, R4c of SEC-REVIEW 2026-12-18). Read-only: admin GETs only, writes local files.

usage: python3 -I drift_v4.py [--out DIR] [--baseline ROLES_DUMP]
  1. roles:      GET /role?v=full -> DIR/roles-now.json, compared with --baseline (default live-roles-pre-v4-20261218.json;
                 v6 apply on top of live v5: --baseline live-roles-after-v5-20261219.json) (compare.py)
  2. privileges: GET /privilege (paged by 100) -> DIR/privs-now.json, compared with privs-pre-v4-20261218.json
  3. users:      GET /user roles -> DIR/users-now.json, compared with tests/e2e/personas/personas.json (the
                 TASK-0063 mapping until apply step 6)
  4. variant:    the pending privileges (persona-expectations-v4.json) on the server -> which draft to stage
Exit 1 on any drift (then take fresh snapshots, regenerate with gen_v4.py and dry-run again).
"""
# SEC[P2|AUTHZ|SEC-1443]: the drift check (roles / privileges / users vs the last approved dump) must run in `make gates-prod` (SEC-1440) and on a schedule; today it is run by hand and the default --baseline is the pre-v4 dump, so every run reports drift and the result is easy to ignore. Production: baseline = the dump taken right after the approved apply (recorded in the release), any drift blocks the release and alerts (owner: setup + security)
import json, os, subprocess, sys, urllib.parse

H = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.normpath(os.path.join(H, '..', '..', '..'))
OUT = sys.argv[sys.argv.index('--out') + 1] if '--out' in sys.argv else os.path.join(ROOT, 'tests/e2e/artifacts/setup-roles-v4')
BASELINE = sys.argv[sys.argv.index('--baseline') + 1] if '--baseline' in sys.argv else os.path.join(H, 'live-roles-pre-v4-20261218.json')
# SEC[P3|SECRETS|SEC-1382]: dev default admin credentials in a tool script (same as rollback.py / probe.py); read-only GETs through the gateway container. Before production read them from the untracked env (owner: setup)
AUTH = os.environ.get('AGENTICMRS_ADMIN_AUTH', 'admin:Admin123')
GW = 'agenticmrs-gateway-1'
BASE = 'http://localhost/openmrs/ws/rest/v1/'


def get(path):
    out = subprocess.run(['docker', 'exec', GW, 'curl', '-s', '-u', AUTH, BASE + path], capture_output=True, check=True)
    return json.loads(out.stdout)


def main():
    os.makedirs(OUT, exist_ok=True)
    bad = 0
    roles = get('role?v=full&limit=100')
    rp = os.path.join(OUT, 'roles-now.json')
    json.dump(roles, open(rp, 'w'))
    r = subprocess.run([sys.executable, '-I', os.path.join(H, 'compare.py'),
                        BASELINE, rp], capture_output=True, text=True)
    lines = [x for x in r.stdout.splitlines() if not x.startswith('MATCH')]
    print('roles:', 'all MATCH' if r.returncode == 0 else 'DRIFT', *lines, sep='\n  ')
    bad += r.returncode != 0

    names, start = set(), 0
    while True:
        page = get(f'privilege?v=custom:(name)&limit=100&startIndex={start}')
        res = page.get('results') or []
        names |= {x['name'] for x in res}
        if len(res) < 100:
            break
        start += 100
    json.dump(sorted(names), open(os.path.join(OUT, 'privs-now.json'), 'w'), indent=0)
    old = {x['name'] for x in json.load(open(os.path.join(H, 'privs-pre-v4-20261218.json')))}
    exp = json.load(open(os.path.join(H, 'persona-expectations-v4.json')))
    pending = set(exp['pending'])
    extra, missing = names - old - pending, old - names
    print(f'privileges: {len(names)} on server, {len(old)} in snapshot; new {sorted(names - old) or "-"}; '
          f'gone {sorted(missing) or "-"}')
    bad += bool(extra or missing)

    users = get('user?v=custom:(username,roles:(display,uuid))&limit=100')
    json.dump(users, open(os.path.join(OUT, 'users-now.json'), 'w'))
    live = {u['username']: sorted(x['display'] for x in u['roles']) for u in users['results'] if u.get('username')}
    want = {p['username']: sorted(p['roles']) for p in json.load(open(os.path.join(ROOT, 'tests/e2e/personas/personas.json')))['personas']}
    diff = [(u, live.get(u), w) for u, w in want.items() if live.get(u) != w]
    print(f'users: {len(want)} in personas.json, {len(diff)} differ from live')
    for d in diff:
        print('  DRIFT', d[0], 'live', d[1], 'personas.json', d[2])
    bad += bool(diff)

    present = pending & names
    print('variant:', 'agenticmrs-roles.csv.v4-draft (pending privileges exist)' if present == pending else
          'agenticmrs-roles.csv.v4-draft-nopending' + (f' (only {sorted(present)} exist)' if present else ''))
    print('RESULT', 'OK (no drift)' if not bad else f'{bad} drift(s)')
    sys.exit(1 if bad else 0)


if __name__ == '__main__':
    main()
