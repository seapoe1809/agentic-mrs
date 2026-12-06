#!/usr/bin/env python3
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""Read-only: list the EXISTING O3 roles (with inherited roles and privileges) on the dev server (TASK-0017).

  python3 -I tests/e2e/personas/o3_roles.py [--json] [--privileges]

Used to map personas to existing roles in docs/personas/matrix.md. Creates nothing.
Env: AGENTICMRS_URL (default http://localhost/openmrs), AGENTICMRS_USER / AGENTICMRS_PASSWORD (dev defaults).
"""
import base64, json, os, sys, urllib.request

# SEC[P2|PHI-IN-TRANSIT|SEC-0180]: default http:// URL sends Basic-auth admin credentials in cleartext (dev only) — require https for non-localhost
ROOT = os.environ.get("AGENTICMRS_URL", "http://localhost/openmrs").rstrip("/")
# SEC[P2|SECRETS|SEC-0181]: dev default admin credentials for a read-only listing; production must use a service account from a secret store
AUTH = base64.b64encode(f"{os.environ.get('AGENTICMRS_USER', 'admin')}:{os.environ.get('AGENTICMRS_PASSWORD', 'Admin123')}".encode()).decode()


def get(path):
    req = urllib.request.Request(ROOT + "/ws/rest/v1" + path, headers={"Authorization": "Basic " + AUTH, "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.load(r)


def main():
    roles = get("/role?v=full&limit=100")["results"]
    out = []
    for r in roles:
        out.append({
            "role": r["display"],
            "inherits": sorted(x["display"] for x in (r.get("inheritedRoles") or [])),
            "privileges": sorted(x["display"] for x in (r.get("privileges") or [])),
        })
    if "--json" in sys.argv:
        json.dump(out, sys.stdout, indent=1)
        return
    for r in sorted(out, key=lambda x: x["role"]):
        print(f"{r['role']}  (inherits: {', '.join(r['inherits']) or '-'}; {len(r['privileges'])} direct privileges)")
        if "--privileges" in sys.argv:
            for p in r["privileges"]:
                print("    " + p)


if __name__ == "__main__":
    main()
