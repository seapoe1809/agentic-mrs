#!/usr/bin/env python3
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""DEV ONLY: give named logins a NEW Nostr messaging key (TASK-0077 1.8.3 step 4, after SEC-1798 exposed the old ones).

  python3 -I docker/seed/rotate_nostr_dev.py --check  login[,login...]     (counts / hashes only, changes nothing)
  python3 -I docker/seed/rotate_nostr_dev.py --yes    login[,login...]

The phone's own path, signed in AS each login (episodes >= 1.8.3): POST agenticmrs/me/userproperty {key: nsec, value, replace: true}
(stored in agenticmrs_user_secret), then POST agenticmrs/me/npub (the login's own provider(s), so colleagues encrypt to
the new key), then the dev key file docker/data/nostr/dev-keys.json (chmod 600) gets the same entry, so a later
`seed_nostr.py --logins` never writes the old one back. Checks after: GET me/messaging-key = new key and
the provider attribute = the new npub, compared by sha256 only. No key, password or npub is ever printed.
Passwords: `admin` = AGENTICMRS_PASSWORD (dev default); everyone else = the persona password (tests/e2e/.personas.local or
AGENTICMRS_DEV_PERSONA_PASSWORD). Refuses with AGENTICMRS_ENV=production.
Old keys stay valid on the open relay (SEC-0210 / SEC-0219); messages sent to an old key cannot be read with the new one.
While changeset -39 is not approved the old value also stays in user_property (hidden by the module's redaction filter).
"""
import base64, hashlib, importlib.util, json, os, sys, urllib.error, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.normpath(os.path.join(HERE, "..", ".."))
_spec = importlib.util.spec_from_file_location("seed_nostr", os.path.join(HERE, "seed_nostr.py"))
sn = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(sn)  # functions + constants only (main() is not called)

ROOT = sn.ROOT
API = ROOT + "/ws/rest/v1/"
sha = lambda v: hashlib.sha256((v or "").encode()).hexdigest()


def persona_password():
    pw = os.environ.get("AGENTICMRS_DEV_PERSONA_PASSWORD")
    if pw:
        return pw
    with open(os.path.join(REPO, "tests", "e2e", ".personas.local")) as f:
        return json.load(f)["password"]


def call(user, pw, method, path, body=None):
    # SEC[P2|PHI-IN-TRANSIT|SEC-0214]: same dev http:// default as seed_nostr.py (Basic auth in cleartext off localhost)
    h = {"Accept": "application/json", "Authorization": "Basic " + base64.b64encode(f"{user}:{pw}".encode()).decode()}
    data = None
    if body is not None:
        data, h["Content-Type"] = json.dumps(body).encode(), "application/json"
    try:
        with urllib.request.urlopen(urllib.request.Request(API + path, data=data, method=method, headers=h), timeout=60) as r:
            return r.status, json.loads(r.read() or b"null")
    except urllib.error.HTTPError as e:
        return e.code, None


def own_providers(user, pw):
    """The login's providers as the phone sees them (session currentProvider; core REST has no provider-by-person search)."""
    st, s = call(user, pw, "GET", "session?v=custom:(currentProvider:(uuid))")
    cur = ((s or {}).get("currentProvider") or {}).get("uuid")
    if not cur:
        return []
    st, p = call(user, pw, "GET", f"provider/{cur}?v=custom:(uuid,identifier,retired,attributes:(uuid,voided,value,attributeType:(uuid)))")
    return [p] if st == 200 and p and not p.get("retired") else []


def npub_of(prov):
    cur = [a for a in prov.get("attributes") or [] if not a.get("voided") and a["attributeType"]["uuid"] == sn.NOSTR_ATTR_UUID]
    return cur[0]["value"] if cur else None


def main():
    if os.environ.get("AGENTICMRS_ENV", "").lower() == "production":
        raise SystemExit("refused: AGENTICMRS_ENV=production (dev tool)")
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    if not args or ("--check" in sys.argv) == ("--yes" in sys.argv):
        raise SystemExit(__doc__)
    logins = args[0].split(",")
    ppw = persona_password()
    keys = sn.load_keys()
    bad = 0
    for login in logins:
        pw = os.environ.get("AGENTICMRS_PASSWORD", "Admin123") if login == "admin" else ppw
        st, mk = call(login, pw, "GET", "agenticmrs/me/messaging-key")
        provs = own_providers(login, pw)
        old_sha = sha((mk or {}).get("nsec"))
        print(f"{login}: sign-in {st}, key set={bool((mk or {}).get('set'))} sha256 {old_sha[:12]}…, providers {len(provs)}, "
              f"in dev key file {sum(p['uuid'] in keys for p in provs)}")
        if "--check" in sys.argv or st != 200:
            bad += st != 200
            continue
        sk = sn.new_secret_hex()
        nsec, npub = sn.bech32_encode("nsec", sk), sn.bech32_encode("npub", sn.pubkey_hex(sk))
        st1, r1 = call(login, pw, "POST", "agenticmrs/me/userproperty", {"key": sn.USER_PROP, "value": nsec, "replace": True})
        st2, r2 = call(login, pw, "POST", "agenticmrs/me/npub", {"npub": npub, "attributeType": sn.NOSTR_ATTR_UUID}) if provs else (0, None)
        st3, mk2 = call(login, pw, "GET", "agenticmrs/me/messaging-key")
        got = (mk2 or {}).get("nsec")
        listed = [npub_of(p) for p in own_providers(login, pw)]
        derived = sn.bech32_encode("npub", sn.pubkey_hex(sn.bech32_decode("nsec", got))) if got else None
        ok = (st1 == 200 and (st2 == 200 or not provs) and st3 == 200 and sha(got) == sha(nsec) and sha(got) != old_sha
              and all(sha(n) == sha(npub) for n in listed) and sha(derived) == sha(npub))
        bad += not ok
        if st3 == 200 and sha(got) == sha(nsec):  # only a key the server really holds goes into the dev key file
            for p in provs:
                keys[p["uuid"]] = {"identifier": p.get("identifier"), "npub": npub, "nsec": nsec}
            sn.save_keys(keys)
        print(f"  {'OK  ' if ok else 'FAIL'} userproperty {st1}, npub {st2} (updated {(r2 or {}).get('updated')}), messaging-key {st3}: "
              f"new sha256 {sha(got)[:12]}… = posted {sha(got) == sha(nsec)}, differs from old {sha(got) != old_sha}, "
              f"provider npub = new {all(sha(n) == sha(npub) for n in listed)}, npub derived from the served key = new {sha(derived) == sha(npub)}")
    print(f"rotate-nostr-dev: {len(logins) - bad}/{len(logins)} OK (no key or password printed)")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
