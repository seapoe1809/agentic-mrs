# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""TASK-0064 dry run of the v4 roles draft, per persona login. Writes nothing on the server.

usage:
  python3 -I dryrun_v4.py [--version v4|v5|v6|v7|v8|v9|v10|v11|v12|v13] [--csv PATH] [--dump PATH] [--catalog PATH] [--simulate OUT.json] [--json OUT.jsonl]
      offline: applies the CSV on top of the role dump (default: live-roles-after-v5-20261219.json; pre-v4 baseline: --dump live-roles-pre-v4-20261218.json) the way Initializer
      does (replace own privileges + inherited roles) and checks every persona login.
      --simulate OUT.json also writes the simulated post-apply dump, so verify.py can be dry-run on it.
  python3 -I dryrun_v4.py --live
      after apply: read-only GET /session as each persona login (password: env AGENTICMRS_DEV_PERSONA_PASSWORD or the
      untracked tests/e2e/.personas.local, never printed; AGENTICMRS_URL default http://localhost/openmrs) and the same
      checks on the real session privileges, plus roles == persona-expectations-v4.json.
  --catalog PATH (offline; default privs-pre-v4-20261218.json): the server privilege catalog. --live reads it instead
      with a read-only GET /privilege?q=<name> per pending privilege, as the first persona login (Authenticated holds
      Get Privileges).

Checks per login (persona files knowledgebase/ui/*.json, map src/frontend/esm-agenticmrs-ui/src/shell/button-privileges.ts):
  BUTTON  every show: 1 button with a map entry is usable (one alternative fully held). A button that is usable only
          once a PENDING privilege exists, and that privilege is not on the server yet (catalog), is reported PENDING,
          not FAIL (R1, SEC-REVIEW 2026-12-18; the phone hides it until then). A pending privilege that IS on the server
          but not held still FAILs (e.g. the -nopending CSV applied after the module deploy: use the full CSV).
  MUSTNOT persona must_not_have not held, except the cycle-4 Add Orders exception (nurse, pharmacist)
  BUG     BUG-0110 (Add Visits -> Get Admission Locations), BUG-0111 (Edit Visits -> Assign Beds + Edit Admission
          Locations + Get Admission Locations), BUG-0112 (Edit Encounters -> Get Admission Locations)
  NARROW  after is a subset of today's set (pending module privileges excepted)          [offline]
  FORBID  no admin privilege, no exception (R2: the pharmacist no longer inherits Inventory Dispensing / Get Users)
  EXPECT  equals persona-expectations-<version>.json (second implementation, gen_v4.py)
  WRITE   (v5, 2026-12-19) every show: 1 button's SERVER write path(s) from write-path-privileges.json (privileges read
          from the deployed omods: save handlers, validators, @Authorized), not only the button-privileges.ts entry.
          A button with no entry there FAILs (map it, [] = no server write). A path missing only a PENDING privilege
          that is not on the server is PENDING; an entry in known_gaps ('<persona>:<PATH>') is KNOWN, not FAIL.
--version v5 reads persona-expectations-v5.json and defaults --csv to agenticmrs-roles.csv.v5-draft.
--version v6 (2026-12-19): no Add Orders exception any more (SEC-1354 closed: MUSTNOT fails if nurse / pharmacist hold
          it); COSIGN: a persona with order_policy.sign = cosign shows no order entry (write-path-privileges.json
          cosign_hidden buttons) while it lacks Add Orders: those buttons are reported HIDDEN, not checked (BUG-0225); if
          the login still holds Add Orders it FAILs. NARROW accepts the login's approvedGrants from
          persona-expectations-v6.json (the v6 additions over live v5), nothing else.
--version v7 (2026-12-19, TASK-0067 owner role rules, draft): default --dump live-roles-after-v6-20261219.json (live v6);
          the v6 rules plus, from write-path-privileges.json:
  READ      every non-superuser login holds read_baseline.privileges (TASK-0067 section 1) on the server
  ROLEPATH  every role_paths.<persona> path is fully held (the owner's grants, whatever the persona file shows)
  ROLEMUST  no role_must_not.<persona> privilege is held (clerk: clinical writes stay off)
  DISPLAY-ONLY  display_only_limits.<persona>:<PATH>: printed when the server allows the path (never a FAIL)
          NARROW accepts the login's approvedGrants from persona-expectations-v7.json (v7 minus the v6 model).
--version v8 (2026-12-19, TASK-0070 cycle 4 cosign): default --dump live-roles-after-v7-20261219.json (live v7
          -nopending); the v7 rules, and COSIGN changes: a sign = cosign persona's cosign_hidden buttons (order.new,
          medicine.add) now end in Send for cosign on the phone, so instead of HIDDEN they are ROUTED and must hold
          every cosign_routes.paths path (PENDING_ORDER_SUBMIT + PENDING_ORDER_READ: the phone shows them only once GET
          /pendingorder?submitter=me answers); still FAIL if the persona holds Add Orders. order.sign / order.stop /
          medicine.stop / referral.save stay hidden for it (DIRECT_ORDER_WRITE_IDS).
--version v9 (2026-12-19, TASK-0072 cycle 6 consults): default --dump live-roles-after-v8-20261219.json (live v8); the v8
          rules; consult.request / consult.respond are checked like every show: 1 button (CONSULT_REQUEST / _RESPOND).
--version v10 (2026-12-20, TASK-0073 cycle 7a): default --dump live-roles-after-v9-20261219.json (live v9); the v9
          rules; order.complete is checked like every show: 1 button (ORDER_COMPLETE: Edit Orders + Get Orders).
--version v11 (2026-12-20, TASK-0074 MAR + BUG-0330): default --dump live-roles-after-v10-20261220.json (live v10); the
          v10 rules; medicine.administer is checked like every show: 1 button (MAR_ADMINISTER).
--version v12 (2026-12-24, TASK-0077 credentialing): default --dump live-roles-after-v11-20261220.json (live v11); the
          v11 rules. Only Organizational: System Administrator changes (View + Manage Credentials): every other login
          must show 'removed vs today: 0' and no APPROVED GRANT.
--version v13 (2026-12-24, TASK-0086 credentialer): default --dump live-roles-after-v12-20261224.json (live v12); the
          v12 rules plus the new login persona-credentialer (role Organizational: Credentialer, absent from the dump, so
          'before' = 0 offline and every privilege is an APPROVED GRANT). Every other login must be unchanged vs v12.
Exit 1 on any FAIL.
"""
# SEC[P2|AUTHZ|SEC-1442]: the `--live` run (real per-persona session privileges: MUSTNOT / FORBID / EXPECT / WRITE) must run in `make gates-prod` (SEC-1440) after every roles apply and backend start; today it is run by hand, defaults to --version v4 (a stale draft) and logs in with the dev persona passwords over http (SEC-0182). Production: version pinned to the deployed roles, dedicated read-only check accounts from a secret store, exit 1 blocks the release (owner: setup + security)
import ast, base64, csv, json, os, re, sys, urllib.error, urllib.parse, urllib.request

H = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.normpath(os.path.join(H, '..', '..', '..'))
arg = lambda k, d=None: sys.argv[sys.argv.index(k) + 1] if k in sys.argv else d
VERSION = arg('--version', 'v4')
CSV = arg('--csv', os.path.join(H, '..', 'roles', f'agenticmrs-roles.csv.{VERSION}-draft'))
DUMP = arg('--dump', os.path.join(H, {'v7': 'live-roles-after-v6-20261219.json', 'v8': 'live-roles-after-v7-20261219.json', 'v9': 'live-roles-after-v8-20261219.json', 'v10': 'live-roles-after-v9-20261219.json', 'v11': 'live-roles-after-v10-20261220.json', 'v12': 'live-roles-after-v11-20261220.json', 'v13': 'live-roles-after-v12-20261224.json'}.get(VERSION, 'live-roles-after-v5-20261219.json')))
LIVE = '--live' in sys.argv
CATALOG = arg('--catalog', os.path.join(H, 'privs-pre-v4-20261218.json'))
EXP = json.load(open(os.path.join(H, f'persona-expectations-{VERSION}.json')))
WP = json.load(open(os.path.join(H, 'write-path-privileges.json')))


def path_reqs(path, seen=()):
    """requirement groups of a write path, includes resolved (each group: any one privilege of the list)."""
    if path in seen:
        return []
    p = WP['paths'][path]
    out = []
    for inc in p.get('includes', []):
        out += path_reqs(inc, seen + (path,))
    return out + [list(g) for g in p['requires']]
PENDING = set(EXP['pending'])
EXCEPTIONS = {('nurse', 'Add Orders'), ('pharmacist', 'Add Orders')} if VERSION in ('v4', 'v5') else set()  # SEC-1354 (v4/v5); v6 removes Add Orders
COSIGN_HIDDEN = set((WP.get('cosign_hidden') or {}).get('buttons') or []) if VERSION not in ('v4', 'v5') else set()
# v8: those buttons end in Send for cosign for a sign = cosign persona (TASK-0070): the paths they need instead
COSIGN_ROUTES = list((WP.get('cosign_routes') or {}).get('paths') or []) if VERSION not in ('v4', 'v5', 'v6', 'v7') else []
FORBID = {"Manage Roles", "Manage Privileges", "Edit User Passwords", "Add Users", "Delete Users",
          "Manage Global Properties", "Manage Modules", "Manage RESTWS", "Manage Providers", "Edit Users", "Get Users",
          "Manage Scheduler"}
KNOWN_FORBID = {}  # R2 2026-12-18: was {'pharmacist': {'Get Users'}} via Inventory Dispensing (SEC-0401); now none
BEFORE_BASELINE = {'doctor': 307, 'nurse': 307, 'midlevel': 307, 'pharmacist': 311, 'lab_tech': 305, 'clerk': 306,
                   'super_admin': 306, 'persona-credentialer': 0}  # v13: new login (TASK-0086)  # TASK-0063 live session counts 2026-12-18 (re-read by verify_logins.py)


def button_map():
    src = open(os.path.join(ROOT, 'src/frontend/esm-agenticmrs-ui/src/shell/button-privileges.ts')).read()
    # every top-level `const NAME = [...]` / `export const NAME = [...]` string list (NEW_ENCOUNTER, BUG-0211
    # ATTACHMENT_UPLOAD, ...), substituted by whole-word name, longest first
    consts = {m.group(1): ast.literal_eval(m.group(2)) for m in
              re.finditer(r"^(?:export )?const ([A-Z][A-Z0-9_]*) = (\[[^\]]*\]);", src, re.M)}
    body = src.split('BUTTON_PRIVILEGES', 1)[1].split('};', 1)[0]
    out = {}
    for m in re.finditer(r"^\s*'([\w.]+)':\s*(\[.*\]),\s*$", body, re.M):
        expr = m.group(2)
        for name in sorted(consts, key=len, reverse=True):
            expr = re.sub(r'\b%s\b' % name, repr(consts[name]), expr)
        out[m.group(1)] = ast.literal_eval(expr)
    return out


def personas():
    out = {}
    for f in sorted(os.listdir(os.path.join(ROOT, 'knowledgebase/ui'))):
        if f.endswith('.json') and f not in ('buttons.json', 'proposed-buttons.json'):
            d = json.load(open(os.path.join(ROOT, 'knowledgebase/ui', f)))
            out[d['id']] = d
    return out


def load_dump(p):
    return {x['display']: {'uuid': x['uuid'], 'own': {q['display'] for q in x.get('privileges') or []},
                           'inh': [i['display'] for i in x.get('inheritedRoles') or []], 'raw': x}
            for x in json.load(open(p))['results']}


def overlay(roles, rows):
    ov = {n: dict(v) for n, v in roles.items()}
    for r in rows:
        split = lambda s: [x.strip() for x in (s or '').split(';') if x.strip()]
        ov[r['Role name']] = {'uuid': r['Uuid'], 'own': set(split(r['Privileges'])), 'inh': split(r['Inherited roles']),
                              'desc': r['Description']}
    return ov


def eff(ov, n, seen=()):
    if n not in ov or n in seen:
        return set()
    s = set(ov[n]['own'])
    for i in ov[n]['inh']:
        s |= eff(ov, i, seen + (n,))
    return s


def allinh(ov, n, seen=()):
    out = []
    for i in ov.get(n, {}).get('inh', []):
        if i not in seen:
            out += [i] + allinh(ov, i, seen + (n,))
    return out


def session_set(ov, rnames):
    """GET /session user.privileges: assigned roles only (no implicit Authenticated, calibrated on TASK-0057 v1)."""
    s = set()
    for r in rnames:
        s |= eff(ov, r)
    return s


def _pw_url():
    pw = os.environ.get('AGENTICMRS_DEV_PERSONA_PASSWORD')
    if not pw:
        pw = json.load(open(os.path.join(ROOT, 'tests/e2e/.personas.local')))['password']
    # SEC[P2|PHI-IN-TRANSIT|SEC-0182]: default http:// URL sends Basic-auth persona credentials in cleartext (dev only)
    return pw, os.environ.get('AGENTICMRS_URL', 'http://localhost/openmrs').rstrip('/')


def pending_absent():
    """PENDING privileges that do not exist on the server yet (offline: the catalog file; --live: read-only GET)."""
    if not LIVE:
        names = {n['name'] for n in json.load(open(CATALOG))}
        return {x for x in PENDING if x not in names}
    pw, url = _pw_url()
    login = next(iter(EXP['logins']))
    auth = base64.b64encode(f'{login}:{pw}'.encode()).decode()
    out = set()
    for x in PENDING:
        req = urllib.request.Request(f'{url}/ws/rest/v1/privilege?q={urllib.parse.quote(x)}&v=custom:(name)',
                                     headers={'Authorization': 'Basic ' + auth})
        with urllib.request.urlopen(req, timeout=60) as r:
            if x not in {p.get('name') for p in json.load(r).get('results') or []}:
                out.add(x)
    return out


def live_sessions():
    pw, url = _pw_url()
    v = 'custom:(authenticated,user:(username,roles:(display),privileges:(display)))'
    out = {}
    for login in EXP['logins']:
        auth = base64.b64encode(f'{login}:{pw}'.encode()).decode()
        req = urllib.request.Request(f'{url}/ws/rest/v1/session?v={v}', headers={'Authorization': 'Basic ' + auth})
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                s = json.load(r)
        except urllib.error.HTTPError as e:
            s = {'http': e.code}
        u = s.get('user') or {}
        out[login] = ({x['display'] for x in u.get('roles') or []}, {x['display'] for x in u.get('privileges') or []})
    return out


def main():
    bmap, pers = button_map(), personas()
    today = load_dump(DUMP)
    rows = list(csv.DictReader(open(CSV)))
    ov = overlay(today, rows)
    # v8: on every backend start the reference application re-syncs Privilege Level: High / Full with the whole
    # privilege catalogue (seen live 2026-12-19), so the four episodes 1.4.0 privileges reach the admin chain; the
    # --dump (live v7) predates them. Admin chain only: no non-admin CSV role inherits a privilege level.
    if VERSION in ('v8', 'v9', 'v10', 'v11', 'v12', 'v13'):
        for lvl in ('Privilege Level: High', 'Privilege Level: Full'):
            if lvl in ov:
                ov[lvl] = dict(ov[lvl], own=set(ov[lvl]['own']) | set(EXP.get('newPrivileges') or {}))
    now_roles = {p['username']: p['roles'] for p in json.load(open(os.path.join(ROOT, 'tests/e2e/personas/personas.json')))['personas']}
    sessions = live_sessions() if LIVE else {}
    absent = pending_absent()
    print('pending privileges not on the server yet:', sorted(absent) or '-')
    report, fails = [], 0
    print(f"{'login':12} {'roles after':40} {'before':>6} {'after':>5}  buttons  result")
    for login, e in EXP['logins'].items():
        pid = e['personaId']
        p = pers[pid]
        su = e['superuser']
        if LIVE:
            got_roles, after = sessions[login]
            before = None
        else:
            after = session_set(ov, e['roles'])
            before = session_set(today, now_roles.get(login, []))  # v13: a login not seeded yet = no roles today
        # buttons: on the session list (the phone hides on it, and server set >= session list); server-side checks:
        # session list + the implicit Authenticated role
        server = after | set(EXP['implicitAuthenticated'])
        f = []
        if LIVE and got_roles != set(e['roles']):
            f.append(f"ROLES live {sorted(got_roles)} != expected {e['roles']}")
        # BUTTON
        cosign = (p.get('order_policy') or {}).get('sign') == 'cosign'
        hidden_cosign = sorted(b for b, v in p['show'].items() if v == 1 and cosign and b in COSIGN_HIDDEN)
        if hidden_cosign and 'Add Orders' in after and not su:
            f.append(f"COSIGN sign = cosign persona still holds Add Orders ({hidden_cosign} would stay usable, BUG-0225)")
        shown = [b for b, v in p['show'].items() if v == 1 and b in bmap and b not in hidden_cosign]
        unusable = [b for b in shown if not su and not any(set(alt) <= after for alt in bmap[b])]
        pend_btn = [b for b in unusable if any(set(alt) <= after | absent for alt in bmap[b])]
        broken = [b for b in unusable if b not in pend_btn]
        f += [f"BUTTON {b} needs one of {bmap[b]}" for b in broken]
        # MUSTNOT
        mn = set((p.get('privileges') or {}).get('must_not_have') or [])
        held = {x for x in mn & after if (pid, x) not in EXCEPTIONS}
        exc = sorted(x for x in mn & after if (pid, x) in EXCEPTIONS)
        f += [f"MUSTNOT holds {x}" for x in sorted(held)]
        # BUG-0110/0111/0112
        if not su:
            if 'Add Visits' in server and 'Get Admission Locations' not in server:
                f.append('BUG-0110 Add Visits without Get Admission Locations')
            if 'Edit Visits' in server and not {'Assign Beds', 'Edit Admission Locations', 'Get Admission Locations'} <= server:
                f.append('BUG-0111 Edit Visits without Assign Beds + Edit/Get Admission Locations')
            if 'Edit Encounters' in server and 'Get Admission Locations' not in server:
                f.append('BUG-0112 Edit Encounters without Get Admission Locations')
            # v5: the same bedmanagement validator / save handler is requireAll Get Admission Locations + Get Beds
            if ({'Add Visits', 'Edit Visits', 'Edit Encounters'} & server) and 'Get Beds' not in server:
                f.append('GETBEDS Add/Edit Visits or Edit Encounters without Get Beds (bedmanagement requireAll, v4 smoke 403)')
        # WRITE (v5): server write paths per shown button
        wr_ok = wr_n = 0
        pend_write, known_write = [], []
        if not su:
            for b in sorted(x for x, v in p['show'].items() if v == 1 and x not in hidden_cosign):
                if b not in WP['buttons']:
                    f.append(f'WRITE {b}: no entry in write-path-privileges.json buttons')
                    continue
                for path in WP['buttons'][b]:
                    wr_n += 1
                    miss = [g for g in path_reqs(path) if not set(g) & server]
                    if not miss:
                        wr_ok += 1
                    elif all(set(g) & absent for g in miss):
                        pend_write.append(f'{b} -> {path} (pending {miss})')
                    elif f'{pid}:{path}' in WP.get('known_gaps', {}):
                        known_write.append(f'{b} -> {path} missing {miss}: {WP["known_gaps"][pid + ":" + path]}')
                    else:
                        f.append(f'WRITE {b} -> {path} missing {miss}')
        # v8: ROUTED (cosign): the cosign_hidden buttons of a sign = cosign persona need the cosign submit + read paths
        routed = []
        if hidden_cosign and COSIGN_ROUTES and not su:
            for path in COSIGN_ROUTES:
                wr_n += 1
                miss = [g for g in path_reqs(path) if not set(g) & server]
                if miss:
                    f.append(f'ROUTED (cosign) {hidden_cosign} -> {path} missing {miss}')
                else:
                    wr_ok += 1
                    routed.append(path)
        # v7: READ / ROLEPATH / ROLEMUST / DISPLAY-ONLY (write-path-privileges.json, TASK-0067)
        v7_info = []
        if VERSION not in ('v4', 'v5', 'v6') and not su:
            rb = [x for x in (WP.get('read_baseline') or {}).get('privileges') or [] if x not in server]
            if rb:
                f.append(f'READ TASK-0067 section 1 read set not held: {rb}')
            for path in (WP.get('role_paths') or {}).get(pid) or []:
                miss = [g for g in path_reqs(path) if not set(g) & server]
                if miss and not all(set(g) & absent for g in miss):
                    f.append(f'ROLEPATH {path} missing {miss}')
                elif miss:
                    pend_write.append(f'role path {path} (pending {miss})')
            rm = sorted(set((WP.get('role_must_not') or {}).get(pid) or []) & after)
            if rm:
                f.append(f'ROLEMUST holds {rm}')
            for k, why in (WP.get('display_only_limits') or {}).items():
                who, _, path = k.partition(':')
                if who == pid and not [g for g in path_reqs(path) if not set(g) & server]:
                    v7_info.append(f'{path} allowed by the server, hidden on the phone: {why}')
        # FORBID
        fb = (after & FORBID) - KNOWN_FORBID.get(pid, set())
        if fb and not su:
            f.append(f"FORBID {sorted(fb)}")
        # NARROW (offline)
        added = sorted(after - before - PENDING - set(e.get('approvedGrants') or [])) if before is not None else []
        granted = sorted((after - before) & set(e.get('approvedGrants') or [])) if before is not None else []
        if added and not su:
            f.append(f"NARROW adds {added}")
        # EXPECT
        # a pending module privilege that is absent (module not deployed yet / the -nopending CSV) is fine
        exp_set = set(e['privileges']) - {x for x in PENDING if x not in after}
        if after != exp_set:
            f.append(f"EXPECT +{sorted(after - exp_set)} -{sorted(exp_set - after)}")
        # persona file cross-check (informational): for_shown_buttons / baseline_read not held
        fsb = (p.get('privileges') or {}).get('for_shown_buttons') or []
        alts = (p.get('privileges') or {}).get('alternatives') or {}
        alt_names = {x for a in alts.values() for alt in a for x in alt}
        miss_fsb = [x for x in fsb if x not in after and not su and not (x in alt_names and any(
            set(alt) <= after for a in alts.values() for alt in a if x in alt))]
        miss_read = [x for x in (p.get('privileges') or {}).get('baseline_read') or [] if x not in server and not su]
        pend = sorted(after & PENDING)
        fails += bool(f)
        b4 = len(before) if before is not None else BEFORE_BASELINE[login]
        print(f"{login:12} {', '.join(e['roles']):40} {b4:>6} {len(after):>5}  {len(shown) - len(unusable):>2}/{len(shown):<2}"
              f"{'+' + str(len(pend_btn)) + 'P' if pend_btn else '   '} "
              f"{'FAIL' if f else 'OK'}" + (' (superuser: System Developer holds every privilege)' if su else ''))
        for x in f:
            print('   FAIL', x)
        if exc:
            print('   EXCEPTION', exc, '(cycle 4: remove with Send for cosign, SEC-1354)')
        if hidden_cosign and COSIGN_ROUTES:
            print(f'   ROUTED (cosign, TASK-0070; no Add Orders): {hidden_cosign} end in Send for cosign; held: {routed}')
        elif hidden_cosign:
            print(f'   HIDDEN (cosign, BUG-0225; no Add Orders): {hidden_cosign}')
        if before is not None and granted and not su:
            print(f'   APPROVED GRANT (over the --dump baseline): {granted}')
        if pend:
            print('   PENDING', pend, '(exists after agenticmrs-episodes 1.3.x deploy)')
        for b in pend_btn:
            print(f'   PENDING BUTTON {b}: usable once {sorted(absent)} exists on the server and is held (not a FAIL)')
        if not su:
            print(f'   write paths held: {wr_ok}/{wr_n}')
        for x in pend_write:
            print('   PENDING WRITE', x)
        for x in known_write:
            print('   KNOWN WRITE', x)
        for x in v7_info:
            print('   DISPLAY-ONLY', x)
        if after & FORBID and not su:
            print('   KNOWN', sorted(after & FORBID))
        if miss_fsb:
            print('   INFO persona for_shown_buttons not held:', miss_fsb)
        if miss_read:
            print('   INFO persona baseline_read not held:', miss_read)
        if before is not None and before and not su:
            print(f"   removed vs today: {len(before - after)}")
        report.append({'login': login, 'roles': e['roles'], 'before': b4, 'after': len(after),
                       'afterWithoutPending': len(after - PENDING), 'buttonsShown': len(shown), 'buttonsBroken': broken,
                       'buttonsPending': pend_btn, 'writePathsHeld': wr_ok, 'writePaths': wr_n,
                       'writePending': pend_write, 'writeKnown': known_write,
                       'exceptions': exc, 'hiddenCosign': hidden_cosign, 'pending': pend, 'missingForShownButtons': miss_fsb,
                       'missingBaselineRead': miss_read, 'displayOnly': v7_info, 'fails': f})
    if not LIVE:
        # other test users on today's roles (informational: they change only if reassigned in the runbook)
        print('--- other persona-* test users, same roles as today (informational)')
        for u, rn in now_roles.items():
            if u in EXP['logins'] or 'System Developer' in rn:
                continue
            print(f"   {u:22} {', '.join(rn) or '-':55} {len(session_set(today, rn)):>4} -> {len(session_set(ov, rn)):>4}")
        # roles that still reach High
        print('--- CSV roles reaching Privilege Level: High after apply')
        for r in rows:
            hi = [x for x in allinh(ov, r['Role name']) if x.startswith('Privilege Level')]
            print(f"   {r['Role name']:42} {'High via ' + ' > '.join(allinh(ov, r['Role name'])[:3]) if hi else 'no'}"
                  f"  effective {len(eff(ov, r['Role name']))}")
    sim = arg('--simulate')
    if sim and not LIVE:
        def ref(n):
            return {'display': n, 'uuid': ov[n]['uuid']}
        res = []
        for n, v in ov.items():
            res.append({'display': n, 'uuid': v['uuid'], 'description': v.get('desc', (v.get('raw') or {}).get('description')),
                        'retired': False, 'privileges': [{'display': x} for x in sorted(v['own'])],
                        'inheritedRoles': [ref(i) for i in v['inh'] if i in ov],
                        'allInheritedRoles': [ref(i) for i in dict.fromkeys(allinh(ov, n)) if i in ov]})
        json.dump({'results': res, '_comment': 'SIMULATED post-apply dump (dryrun_v4.py), not a server dump'},
                  open(sim, 'w'), indent=0)
        print('wrote simulated dump', sim)
    out = arg('--json')
    if out:
        with open(out, 'w') as fh:
            for r in report:
                fh.write(json.dumps(r) + '\n')
    print('RESULT', 'OK' if not fails else f'{fails} login(s) FAIL')
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
