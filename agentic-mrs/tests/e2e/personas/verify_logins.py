#!/usr/bin/env python3
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""Read-only: sign in as each persona login and report session roles + privilege count (TASK-0063).

  python3 -I tests/e2e/personas/verify_logins.py [--only key1,key2] [--json]

For every entry in personas.json (or the --only keys): GET /session with the persona's Basic auth,
expects HTTP 200 and authenticated=true, prints the roles held, whether a provider is linked,
and the number of distinct privileges in the session (inherited roles included; the cycle-2 baseline).
Writes nothing. Password: same source as seed_personas.py (env AGENTICMRS_DEV_PERSONA_PASSWORD or the
untracked tests/e2e/.personas.local); never printed. Env: AGENTICMRS_URL (default http://localhost/openmrs).
"""
import base64, json, os, sys, urllib.error, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
LOCAL = os.path.join(os.path.dirname(HERE), ".personas.local")
# SEC[P2|PHI-IN-TRANSIT|SEC-0182]: default http:// URL sends Basic-auth persona credentials in cleartext (dev only) — require https for non-localhost
ROOT = os.environ.get("AGENTICMRS_URL", "http://localhost/openmrs").rstrip("/")
V = "custom:(authenticated,user:(username,roles:(display),privileges:(display)),currentProvider:(uuid,identifier))"


def password():
    # SEC[P2|SECRETS|SEC-0184]: dev persona password from env or untracked local file (dev box only)
    pw = os.environ.get("AGENTICMRS_DEV_PERSONA_PASSWORD")
    if pw:
        return pw
    with open(LOCAL) as f:
        return json.load(f)["password"]


def session(username, pw):
    auth = base64.b64encode(f"{username}:{pw}".encode()).decode()
    req = urllib.request.Request(ROOT + "/ws/rest/v1/session?v=" + V,
                                 headers={"Authorization": "Basic " + auth, "Accept": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.status, json.load(r)
    except urllib.error.HTTPError as e:
        return e.code, {}


def main():
    with open(os.path.join(HERE, "personas.json")) as f:
        personas = json.load(f)["personas"]
    only = sys.argv[sys.argv.index("--only") + 1].split(",") if "--only" in sys.argv else None
    if only:
        personas = [p for p in personas if p["key"] in only]
    pw = password()
    rows, bad = [], 0
    for p in personas:
        code, s = session(p["username"], pw)
        user = s.get("user") or {}
        roles = sorted(r["display"] for r in user.get("roles") or [])
        privs = {x["display"] for x in user.get("privileges") or []}
        ok = code == 200 and s.get("authenticated") is True and sorted(p["roles"]) == roles
        bad += not ok
        rows.append({"key": p["key"], "username": p["username"], "http": code, "authenticated": s.get("authenticated"),
                     "roles": roles, "expectedRoles": sorted(p["roles"]), "provider": bool(s.get("currentProvider")),
                     "privileges": len(privs), "ok": ok})
    if "--json" in sys.argv:
        json.dump(rows, sys.stdout, indent=1)
        print()
    else:
        for r in rows:
            print(f"  {'OK  ' if r['ok'] else 'FAIL'} {r['username']:14s} http={r['http']} auth={r['authenticated']} "
                  f"provider={'yes' if r['provider'] else 'no'} privileges={r['privileges']} roles={', '.join(r['roles']) or '-'}")
    print(f"verify-logins: {len(rows) - bad}/{len(rows)} OK (password never printed)")
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()
