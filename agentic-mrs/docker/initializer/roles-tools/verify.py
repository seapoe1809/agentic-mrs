# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""TASK-0057 step 5: compare live roles (admin GET /role?v=full&limit=100 dump) with effective.json.

usage: python3 -I verify.py <live-roles.json> <effective.json> [--csv PATH]
Checks per CSV role: own privileges + inherited roles exactly as in the CSV (no merge), effective set == effective.json,
and that no non-admin role reaches "Privilege Level: High"/"Full" through allInheritedRoles. Exit 1 on any mismatch.
"""
# SEC[P2|AUTHZ|SEC-1441]: must run in `make gates-prod` (SEC-1440) on a fresh admin GET /role dump against the DEPLOYED effective-<version>-nopending.json; today it is run by hand, takes any effective file as a positional argument (no version pin, so a stale effective.json can MATCH) and the admin-class closure covers roles only, not users. Production: pinned inputs from the release record, users' closure included, exit 1 blocks the release (owner: setup + security)
import csv, json, os, sys

live = {x['display']: x for x in json.load(open(sys.argv[1]))['results']}
expected = json.load(open(sys.argv[2]))
here = os.path.dirname(os.path.abspath(__file__))
# TASK-0064: --csv PATH (e.g. the v4 draft, for a dry run on dryrun_v4.py --simulate output); default = the loaded CSV
csv_path = sys.argv[sys.argv.index('--csv') + 1] if '--csv' in sys.argv else os.path.join(here, '..', 'roles', 'agenticmrs-roles.csv')
rows = list(csv.DictReader(open(csv_path)))
ADMIN = {"Privilege Level: Full", "Privilege Level: High", "System Developer", "Application: Has Super User Privileges",
         "Organizational: System Administrator", "Application: Administers System", "Application: Configures Forms",
         "Application: Configures Metadata"}
STOCK_KNOWN = {r: {'Get Users'} for r in ("Inventory Administrator", "Inventory Clerk", "Inventory Dispensing",
                                           "Inventory Manager", "Inventory Provider Access", "Stock Management Base Role")}
STOCK_KNOWN["Inventory Reporting"] = {'Get Users', 'Manage Scheduler'}
FORBID = {"Manage Roles", "Manage Privileges", "Edit User Passwords", "Add Users", "Delete Users", "Manage Global Properties",
          "Manage Modules", "Manage RESTWS", "Manage Providers", "Edit Users", "Get Users", "Manage Scheduler"}


def split(s):
    return set(x.strip() for x in (s or '').split(';') if x.strip())


def eff(name, seen=()):
    r = live.get(name)
    if not r or name in seen:
        return set()
    s = set(p['display'] for p in r.get('privileges') or [])
    for i in r.get('inheritedRoles') or []:
        s |= eff(i['display'], seen + (name,))
    return s


bad = 0
for row in rows:
    n = row['Role name']
    r = live.get(n)
    if not r:
        print(f"MISSING  {n}"); bad += 1; continue
    own = set(p['display'] for p in r.get('privileges') or [])
    inh = set(i['display'] for i in r.get('inheritedRoles') or [])
    e = eff(n)
    ok_own = own == split(row['Privileges'])
    ok_inh = inh == split(row['Inherited roles'])
    ok_eff = e == set(expected[n])
    status = 'MATCH' if ok_own and ok_inh and ok_eff else 'MISMATCH'
    bad += status != 'MATCH'
    print(f"{status:8} {n}: own {len(own)} inherited {sorted(inh)} effective {len(e)} (expected {len(expected[n])})"
          + ('' if ok_own else f" own+{sorted(own - split(row['Privileges']))} own-{sorted(split(row['Privileges']) - own)}")
          + ('' if ok_eff else f" eff+{sorted(e - set(expected[n]))} eff-{sorted(set(expected[n]) - e)}"))
print('--- non-admin roles: High/Full in allInheritedRoles, forbidden privileges')
for n, r in sorted(live.items()):
    if n in ADMIN or r.get('retired'):
        continue
    allinh = set(i['display'] for i in r.get('allInheritedRoles') or [])
    hi = allinh & {"Privilege Level: High", "Privilege Level: Full"}
    fb = eff(n) & FORBID
    if hi:
        print(f"HIGH     {n}: {sorted(hi)}"); bad += 1
    if fb:
        # Upstream stock-module roles (stockmanagement), not in the CSV and parked for security: Get Users on each of
        # them (SEC-0401), Manage Scheduler on Inventory Reporting. Printed, not failed. R3 (SEC-REVIEW 2026-12-18):
        # accepted ONLY on these named roles; Get Users / Manage Scheduler on any other role (incl. every CSV row, e.g.
        # Organizational: Pharmacist since R2) fails.
        # SEC[P3|AUTHZ|SEC-1308]: (narrowed 2026-12-18, R3: the allow-list is per named stock role, not any role; v4 Organizational: Pharmacist no longer inherits Inventory Dispensing, R2) the 7 stock stockmanagement roles below still hold Get Users (every colleague's nsec readable, SEC-0401 P1 for whoever is assigned one: before the v4 apply the pharmacist login and persona-pharmacist, after it (runbook step 6) nobody) and Inventory Reporting Manage Scheduler; this list accepts them instead of fixing them. Before production add stock-role rows without them (or assign no user a stock Inventory role) and drop this allow-list (roles = human approval; owner: setup)
        known = STOCK_KNOWN.get(n, set())
        print(f"FORBID   {n}: {sorted(fb)}" + ('  (known upstream stock-module exception, parked)' if fb <= known else ''))
        bad += not fb <= known
print('RESULT', 'OK' if bad == 0 else f'{bad} problem(s)')
sys.exit(1 if bad else 0)
