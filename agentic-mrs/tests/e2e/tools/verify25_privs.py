# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""ui-tester VERIFY25: per persona login, the live session's privileges vs the phone's privilege filter.

For every switch with show = 1 in knowledgebase/ui/<persona>.json, evaluates the phone's rule
(src/.../shell/button-privileges.ts BUTTON_PRIVILEGES: one alternative fully held, System Developer passes) on the
live GET /session privilege list. A show = 1 id the filter would hide = MISMATCH (with the missing privileges).
Also lists the session's privileges for Get Users (SEC-0401 / R2).

usage: python3 -I tests/e2e/tools/verify25_privs.py <out.jsonl>
HTTP via the gateway container; the password goes on curl's stdin config (never on the command line, never printed).
Read-only (GET /session only).
"""
import json
import os
import re
import subprocess
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', '..'))
BP = os.path.join(ROOT, 'src', 'frontend', 'esm-agenticmrs-ui', 'src', 'shell', 'button-privileges.ts')
KB = os.path.join(ROOT, 'knowledgebase', 'ui')
PW = json.load(open(os.path.join(ROOT, 'tests', 'e2e', '.personas.local')))['password']
LOGINS = [('doctor', 'doctor'), ('nurse', 'nurse'), ('midlevel', 'midlevel'), ('pharmacist', 'pharmacist'),
          ('lab_tech', 'lab_tech'), ('clerk', 'clerk'), ('super_admin', 'super_admin')]


def parse_map():
    src = open(BP).read()
    consts = {m.group(1): re.findall(r"'([^']+)'", m.group(2)) for m in re.finditer(r"const (\w+) = \[([^\]]*)\];", src)}
    out = {}
    block = src.split('BUTTON_PRIVILEGES', 1)[1].split('};', 1)[0]
    for m in re.finditer(r"'([\w.]+)': \[(.*)\],\n", block):
        alts = []
        for a in re.findall(r"\[([^\[\]]*)\]|(\b[A-Z_]{3,}\b)", m.group(2)):
            if a[1]:
                alts.append(consts[a[1]])
            else:
                alts.append(re.findall(r"'([^']+)'", a[0]))
        out[m.group(1)] = alts
    return out


def session(user):
    cmd = ['docker', 'exec', '-i', 'agenticmrs-gateway-1', 'curl', '-s', '-K', '-',
           'http://localhost/openmrs/ws/rest/v1/session?v=custom:(authenticated,user:(username,roles:(display),privileges:(display)))']
    r = subprocess.run(cmd, input=f'user = "{user}:{PW}"\n'.encode(), capture_output=True, check=True).stdout.decode()
    return json.loads(r)


def main():
    bmap = parse_map()
    out = open(sys.argv[1], 'w')
    for user, pf in LOGINS:
        s = session(user)
        u = s.get('user') or {}
        privs = {p['display'] for p in u.get('privileges', [])}
        roles = [r['display'] for r in u.get('roles', [])]
        dev = 'System Developer' in roles
        show = json.load(open(os.path.join(KB, f'{pf}.json')))['show']
        rows = []
        for bid, v in sorted(show.items()):
            need = bmap.get(bid)
            if need is None:
                allowed, missing = True, []
            elif dev:
                allowed, missing = True, []
            else:
                miss = [[p for p in alt if p not in privs] for alt in need]
                allowed = any(not m for m in miss)
                missing = [] if allowed else min(miss, key=len)
            verdict = ('ok' if allowed else 'MISMATCH hidden by filter') if v == 1 else ('ok (0, filter would show)' if allowed else 'ok (0, filter hides too)')
            rows.append({'id': bid, 'show': v, 'filterAllows': allowed, 'missing': missing, 'verdict': verdict})
        mism = [r for r in rows if r['verdict'].startswith('MISMATCH')]
        rec = {'login': user, 'authenticated': s.get('authenticated'), 'roles': roles, 'privileges': len(privs),
               'getUsers': 'Get Users' in privs, 'mismatches': mism, 'rows': rows}
        out.write(json.dumps(rec) + '\n')
        print(f"{user:12} roles={roles} privs={len(privs)} GetUsers={'Get Users' in privs} show1={sum(1 for r in rows if r['show'] == 1)} "
              f"mismatch={[(m['id'], m['missing']) for m in mism]}")


if __name__ == '__main__':
    main()
