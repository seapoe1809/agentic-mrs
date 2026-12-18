# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""TASK-0057 rollback check: compare two admin GET /role?v=full dumps role by role.

usage: python3 -I compare.py <before.json> <after.json>
Every non-retired role in <before> must have the same description, own privileges, inherited roles and effective set
in <after>. Roles only in <after> must be retired or inert (no privileges, no inherited roles). Exit 1 on any difference.
"""
import json, sys


def load(p):
    return {x['display']: x for x in json.load(open(p))['results']}


def eff(roles, name, seen=()):
    r = roles.get(name)
    if not r or name in seen:
        return set()
    s = {p['display'] for p in r.get('privileges') or []}
    for i in r.get('inheritedRoles') or []:
        s |= eff(roles, i['display'], seen + (name,))
    return s


a, b = load(sys.argv[1]), load(sys.argv[2])
bad = 0
for n, r in sorted(a.items()):
    s = b.get(n)
    if s is None:
        print('MISSING ', n); bad += 1; continue
    own = lambda x: {p['display'] for p in x.get('privileges') or []}
    inh = lambda x: {p['display'] for p in x.get('inheritedRoles') or []}
    diffs = [k for k, ok in (('description', r.get('description') == s.get('description')), ('own', own(r) == own(s)),
                             ('inherited', inh(r) == inh(s)), ('effective', eff(a, n) == eff(b, n)),
                             ('retired', bool(r.get('retired')) == bool(s.get('retired')))) if not ok]
    high = bool({i['display'] for i in s.get('allInheritedRoles') or []} & {'Privilege Level: High'})
    print(f"{'MATCH' if not diffs else 'DIFF':8} {n}: effective {len(eff(b, n))} High={high}" + (f' {diffs}' if diffs else ''))
    bad += bool(diffs)
for n in sorted(set(b) - set(a)):
    # core 2.9 roles cannot be retired, so an extra role passes if it is inert (no privileges, no inherited roles)
    ok = bool(b[n].get('retired')) or not (b[n].get('privileges') or b[n].get('inheritedRoles'))
    print(f"{'INERT' if ok else 'EXTRA':8} {n}")
    bad += not ok
print('RESULT', 'OK' if not bad else f'{bad} problem(s)')
sys.exit(1 if bad else 0)
