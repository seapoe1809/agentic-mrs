#!/usr/bin/env python3
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""Dev-only synthetic persona users for the phone e2e suite (TASK-0017). `make seed-personas` runs:

  python3 -I tests/e2e/personas/seed_personas.py [--check]

Creates or updates one user per persona in tests/e2e/personas/personas.json on EXISTING O3 roles only.
It never creates or edits roles or privileges: a role missing on the server is reported and the user is skipped.
Names are obviously fake ("Test Nurse Persona"). Idempotent: users/providers are looked up first; a re-run
re-applies the roles and the password and creates nothing new.

Password: env AGENTICMRS_DEV_PERSONA_PASSWORD; otherwise tests/e2e/.personas.local (untracked, gitignored, mode 600),
generated on the first run. The password is never printed and never committed.
--check: report what exists without writing.
--only key1,key2: seed just these persona keys (e.g. `--only clinicianA,clinicianB` for the clinician-day journey).
Env: AGENTICMRS_URL (default http://localhost/openmrs), AGENTICMRS_USER / AGENTICMRS_PASSWORD (admin, dev defaults).
"""
import base64, json, os, secrets, string, sys, urllib.error, urllib.parse, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
E2E = os.path.dirname(HERE)
LOCAL = os.path.join(E2E, ".personas.local")
PERSONAS = os.path.join(HERE, "personas.json")

# SEC[P2|PHI-IN-TRANSIT|SEC-0182]: default http:// URL sends Basic-auth admin credentials in cleartext (dev only) — require https for non-localhost
ROOT = os.environ.get("AGENTICMRS_URL", "http://localhost/openmrs").rstrip("/")
# SEC[P2|SECRETS|SEC-0183]: dev default admin credentials used to create test users; production must never run this script (service account + secret store)
AUTH = base64.b64encode(f"{os.environ.get('AGENTICMRS_USER', 'admin')}:{os.environ.get('AGENTICMRS_PASSWORD', 'Admin123')}".encode()).decode()


class ApiError(Exception):
    def __init__(self, code, body):
        super().__init__(f"HTTP {code}: {body[:300]}")
        self.code = code


def api(method, path, body=None):
    url = ROOT + "/ws/rest/v1" + path
    req = urllib.request.Request(url, method=method, data=json.dumps(body).encode() if body is not None else None,
                                 headers={"Authorization": "Basic " + AUTH, "Content-Type": "application/json", "Accept": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            raw = r.read()
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as e:
        raise ApiError(e.code, e.read().decode("utf-8", "replace")) from None


def dev_password():
    """Env first, then the untracked local file; generate it on the first run. Never printed."""
    # SEC[P2|SECRETS|SEC-0184]: dev persona password lives in env or an untracked local file in plain text; fine for a dev box only — persona users must not exist on any shared or production server
    pw = os.environ.get("AGENTICMRS_DEV_PERSONA_PASSWORD")
    if pw:
        return pw, "env AGENTICMRS_DEV_PERSONA_PASSWORD"
    if os.path.exists(LOCAL):
        with open(LOCAL) as f:
            return json.load(f)["password"], LOCAL
    # O3 default policy: >= 8 chars, upper + lower + digit.
    pw = "Dev" + "".join(secrets.choice(string.ascii_letters + string.digits) for _ in range(14)) + "9x"
    fd = os.open(LOCAL, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w") as f:
        json.dump({"password": pw, "_note": "dev-only persona password (TASK-0017). Untracked. Do not commit."}, f)
    return pw, LOCAL + " (generated)"


def find_user(username):
    res = api("GET", f"/user?q={urllib.parse.quote(username)}&v=custom:(uuid,username,person:(uuid,display),roles:(display))")["results"]
    return next((u for u in res if u.get("username") == username), None)


def find_provider(identifier):
    res = api("GET", f"/provider?q={urllib.parse.quote(identifier)}&v=custom:(uuid,identifier,retired,person:(uuid))")["results"]
    return next((p for p in res if p.get("identifier") == identifier), None)


# SEC[P2|AUTHZ|SEC-0430]: dev test providers get a synthetic "verified" credential status so O3 accepts the record; a fake verified credential must never exist on a shared/production server (persona users are dev-only, see SEC-0184)
def required_provider_attributes(p, ident):
    """The knowledgebase credentialing attribute types marked required (minOccurs >= 1) get obviously synthetic values,
    so the provider record can be created. Never real registration numbers."""
    import datetime
    synthetic = {
        "Credential Status": "verified",
        "Registration Authority": "Test Medical Council",
        "Registration/Licence No.": "DEV-TEST-" + ident,
        "Staff Category": "Doctor" if "Organizational: Doctor" in p["roles"] else ("Nurse" if "Organizational: Nurse" in p["roles"] else "Other"),
        "Licence Expiry Date": (datetime.date.today() + datetime.timedelta(days=365)).isoformat(),
    }
    out = []
    for t in api("GET", "/providerattributetype?v=custom:(uuid,display,minOccurs)")["results"]:
        if (t.get("minOccurs") or 0) >= 1 and t["display"] in synthetic:
            out.append({"attributeType": t["uuid"], "value": synthetic[t["display"]]})
    return out


def main():
    check = "--check" in sys.argv
    with open(PERSONAS) as f:
        personas = json.load(f)["personas"]
    only = next((a.split("=", 1)[1] for a in sys.argv if a.startswith("--only=")), None)
    if only is None and "--only" in sys.argv:
        only = sys.argv[sys.argv.index("--only") + 1]
    if only:
        keys = set(only.split(","))
        personas = [p for p in personas if p["key"] in keys]
    role_uuid = {r["display"]: r["uuid"] for r in api("GET", "/role?v=custom:(uuid,display)&limit=100")["results"]}
    existing_roles = set(role_uuid)
    pw, pw_src = (None, "-") if check else dev_password()
    summary = []
    for p in personas:
        missing = [r for r in p["roles"] if r not in existing_roles]
        if missing:
            summary.append((p["username"], "SKIPPED: role(s) not on server (never created here): " + ", ".join(missing)))
            continue
        user = find_user(p["username"])
        if check:
            summary.append((p["username"], "exists" if user else "missing"))
            continue
        names = [{"givenName": p["given"], "middleName": p["middle"], "familyName": p["family"], "preferred": True}]
        if user is None:
            body = {"username": p["username"], "password": pw, "roles": [role_uuid[r] for r in p["roles"]],
                    "person": {"names": names, "gender": "U"}}
            try:
                user = api("POST", "/user", body)
            except ApiError as e:
                if e.code != 400:
                    raise
                body["person"]["gender"] = "O"
                user = api("POST", "/user", body)
            state = "created"
        else:
            api("POST", f"/user/{user['uuid']}", {"roles": [role_uuid[r] for r in p["roles"]]})
            api("POST", f"/password/{user['uuid']}", {"newPassword": pw})
            state = "updated (roles + password re-applied)"
        if p.get("provider"):
            ident = "DEV-PERSONA-" + p["key"].upper()
            prov = find_provider(ident)
            person_uuid = (user.get("person") or {}).get("uuid") or find_user(p["username"])["person"]["uuid"]
            if prov is None:
                api("POST", "/provider", {"person": person_uuid, "identifier": ident, "retired": False,
                                          "attributes": required_provider_attributes(p, ident)})
                state += f", provider {ident} created"
            elif prov.get("retired"):
                api("POST", f"/provider/{prov['uuid']}", {"retired": False})
                state += f", provider {ident} un-retired"
            else:
                state += f", provider {ident} ok"
        summary.append((p["username"], state + f"; roles: {', '.join(p['roles']) or '(none: Authenticated only)'}"))
    for u, s in summary:
        print(f"  {u:22s} {s}")
    print(f"seed-personas: {len(personas)} personas; password from {pw_src} (never printed)")


if __name__ == "__main__":
    try:
        main()
    except (ApiError, urllib.error.URLError) as e:
        print(f"seed-personas: FAILED: {e}", file=sys.stderr)
        sys.exit(1)
