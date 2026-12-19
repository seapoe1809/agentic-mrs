# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""TASK-0057 fast rollback (roles only): restore every role in the rolled-back CSV to its pre-change values.

usage: python3 -I rollback.py <csv> [--apply]
Pre-change values = --from <dump>; default live-roles-pre-v4-20261218.json (admin GET /role?v=full dump, next to this
file; = the 2026-12-16 values + the 4 inert TASK-0057 roles). The 2026-12-16 dump is in archive/ (TASK-0068).
Roles in the CSV that exist in the dump: POST /role/{uuid} {description, privileges, inheritedRoles} (exact replace).
Roles in the CSV that are not in the dump (new TASK-0057 roles): made inert (no privileges/inherited roles; core
roles cannot be retired), never purged.
Persona users are moved back first (labtech -> Uses Patient Summary, cashier -> Registration Clerk).
HTTP goes through the gateway container (docker exec agenticmrs-gateway-1 curl). Without --apply: prints the plan only.
Admin password: env-free dev default (admin / Admin123, dev stack only).
"""
import csv, json, os, subprocess, sys

# SEC[P2|SECRETS|SEC-0007]: dev-default admin credentials used for the local dev stack only (same as Makefile); read from a secret store before any shared use
AUTH = 'admin:Admin123'
GW = 'agenticmrs-gateway-1'
BASE = 'http://localhost/openmrs/ws/rest/v1/'
here = os.path.dirname(os.path.abspath(__file__))
# TASK-0064: --from <dump> restores another admin dump (v4 rollback: live-roles-pre-v4-20261218.json = the live state
# before v4, i.e. this file's 2026-12-16 values + the 4 inert TASK-0057 roles). TASK-0068: that is now also the default
# (live-roles-20261216.json moved to archive/).
pre_path = sys.argv[sys.argv.index('--from') + 1] if '--from' in sys.argv else os.path.join(here, 'live-roles-pre-v4-20261218.json')
pre = {x['display']: x for x in json.load(open(pre_path))['results']}
rows = list(csv.DictReader(open(sys.argv[1])))
apply = '--apply' in sys.argv
# persona-pharmacist: TASK-0064 v4 moves it to Organizational: Pharmacist; its pre-v4 (and 2026-12-16) role is
# Inventory Dispensing, so restoring it is a no-op on the TASK-0057 path.
USERS = {'persona-labtech': ['Application: Uses Patient Summary'], 'persona-cashier': ['Organizational: Registration Clerk'],
         'persona-pharmacist': ['Inventory Dispensing']}
# inert description: names what was rolled back (the CSV file) and to which dump; the default (no --from) keeps the
# TASK-0057 text it was written for.
INERT_DESC = ('RETIRED (inert): TASK-0057 rolled back 2026-12-17, assigned to nobody; v2 values in '
              'docker/initializer/roles-tools/archive/agenticmrs-roles.csv.v2-rolledback') if '--from' not in sys.argv else (
    f'RETIRED (inert): {os.path.basename(sys.argv[1])} rolled back to {os.path.basename(pre_path)} on '
    f'{__import__("datetime").datetime.now(__import__("datetime").timezone.utc):%Y-%m-%d}, assigned to nobody; '
    f'draft values in docker/initializer/roles/')


def call(method, path, body=None):
    cmd = ['docker', 'exec', '-i', GW, 'curl', '-s', '-u', AUTH, '-X', method, '-H', 'Content-Type: application/json',
           '-w', '\n%{http_code}', BASE + path]
    if body is not None:
        cmd[-1:-1] = ['--data-binary', '@-']
    out = subprocess.run(cmd, input=json.dumps(body).encode() if body is not None else None,
                         capture_output=True, check=True).stdout.decode()
    text, _, code = out.rpartition('\n')
    return int(code), text


bad = 0
for user, roles in USERS.items():
    print(f'USER   {user} -> {roles}')
    if apply:
        code, text = call('GET', f'user?q={user}&v=default')
        res = [u for u in json.loads(text)['results'] if u['username'] == user]
        if len(res) != 1:
            print('  NOT FOUND'); bad += 1; continue
        # role UUIDS, not names: RESTWS answers 200 to {"roles":["<name>"]} but stores NO roles (seen 2026-12-18 05:38Z)
        code, text = call('POST', 'user/' + res[0]['uuid'], {'roles': [pre[r]['uuid'] for r in roles]})
        print('  ', code); bad += code != 200

for row in rows:
    n, uuid = row['Role name'], row['Uuid']
    p = pre.get(n)
    if p is None:
        # core 2.9 roles have no "retired" column: DELETE without purge answers 204 and changes nothing. So "retire" =
        # make the role inert (no privileges, no inherited roles, description says so); never purge (v3 may reuse it).
        print(f'RETIRE {n} ({uuid}) -> inert: {INERT_DESC}')
        if apply:
            code, text = call('POST', 'role/' + uuid, {
                'description': INERT_DESC,
                'privileges': [], 'inheritedRoles': []})
            print('  ', code); bad += code != 200
        continue
    assert p['uuid'] == uuid, (n, p['uuid'], uuid)
    body = {'description': p.get('description'),
            'privileges': [x['uuid'] for x in p.get('privileges') or []],
            'inheritedRoles': [x['uuid'] for x in p.get('inheritedRoles') or []]}
    print(f'RESTORE {n}: own {len(body["privileges"])} inherited {[x["display"] for x in p.get("inheritedRoles") or []]}')
    if apply:
        code, text = call('POST', 'role/' + uuid, body)
        print('  ', code, '' if code == 200 else text[:300]); bad += code != 200
print('RESULT', 'OK' if bad == 0 else f'{bad} problem(s)')
sys.exit(1 if bad else 0)
