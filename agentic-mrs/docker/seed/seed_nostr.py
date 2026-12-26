#!/usr/bin/env python3
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""Give every provider a Nostr identity and an email address for clinician messaging (TASK-0021).

  python3 -I docker/seed/seed_nostr.py            (make seed-nostr)

For every non-retired provider (except the UNKNOWN placeholder):
  - a secp256k1 keypair, generated once (pure stdlib: secrets + integer EC maths, BIP-340 x-only pubkey);
  - the npub as the provider attribute "Nostr public key" (type created here if Initializer has not loaded
    docker/initializer/attributetypes/agenticmrs-messaging.csv yet; same uuid either way);
  - the secret key (nsec) in DEV custody: the user property `agenticmrs.nostr.nsec` of the provider's user account
    (when the provider's person has one; the phone app reads it from the session) AND the local dev key file
    docker/data/nostr/dev-keys.json (gitignored, chmod 600) so providers without a login keep the same key;
  - an "email" person attribute, synthetic: given.family@example.org (only when the person has none).

People with a login are left alone (only a missing email is added): the phone makes their key when they first open
Messages, and since episodes 1.8.3 the server no longer shows an admin whether one is stored, so writing here could
replace a key in use and make their messages unreadable. `--logins` writes keys for them too: ONLY on a fresh dev
database where nobody has opened Messages yet.
Without a login: an address already listed whose key is not in the dev key file is also left alone.
Idempotent: nothing changes on a re-run.
Env: AGENTICMRS_URL (default http://localhost/openmrs), AGENTICMRS_USER / AGENTICMRS_PASSWORD (dev defaults).
"""
import base64, json, os, re, secrets, sys, urllib.error, urllib.parse, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.normpath(os.path.join(HERE, "..", ".."))
# SEC[P1|SECRETS|SEC-0213]: DEV key custody — every provider's Nostr secret key sits in plaintext in this file and in the OpenMRS user_property table (agenticmrs.nostr.nsec), readable by DB access, by any user with Get Users via /user (SEC-0401) and returned in every session response; production needs device-held keys (NIP-46 signer / OS keystore) or an HSM/KMS-wrapped key, never server plaintext
KEY_FILE = os.path.join(REPO, "docker", "data", "nostr", "dev-keys.json")
# SEC[P2|PHI-IN-TRANSIT|SEC-0214]: default http:// URL sends Basic-auth admin credentials in cleartext — require https for non-localhost
ROOT = os.environ.get("AGENTICMRS_URL", "http://localhost/openmrs").rstrip("/")
# SEC[P2|SECRETS|SEC-0215]: dev default admin credentials; production must use a service account from a secret store
AUTH = base64.b64encode(f"{os.environ.get('AGENTICMRS_USER', 'admin')}:{os.environ.get('AGENTICMRS_PASSWORD', 'Admin123')}".encode()).decode()

NOSTR_ATTR_UUID = "a9e1c021-0000-4000-8000-000000000001"   # = docker/initializer/attributetypes/agenticmrs-messaging.csv
NOSTR_ATTR_NAME = "Nostr public key"
EMAIL_ATTR_UUID = "a9e1c021-0000-4000-8000-000000000002"   # only used when no "email" person attribute type exists
USER_PROP = "agenticmrs.nostr.nsec"
EMAIL_TYPE_RE = re.compile(r"^e-?mail( address)?$", re.I)

# ── secp256k1 (BIP-340 x-only public key) ─────────────────────────────────────────────────────────
P = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEFFFFFC2F
N = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141
G = (0x79BE667EF9DCBBAC55A06295CE870B07029BFCDB2DCE28D959F2815B16F81798,
     0x483ADA7726A3C4655DA4FBFC0E1108A8FD17B448A68554199C47D08FFB10D4B8)


def _add(a, b):
    if a is None:
        return b
    if b is None:
        return a
    if a[0] == b[0] and (a[1] + b[1]) % P == 0:
        return None
    if a == b:
        lam = 3 * a[0] * a[0] * pow(2 * a[1], P - 2, P) % P
    else:
        lam = (b[1] - a[1]) * pow(b[0] - a[0], P - 2, P) % P
    x = (lam * lam - a[0] - b[0]) % P
    return x, (lam * (a[0] - x) - a[1]) % P


def _mul(k, pt=G):
    r = None
    while k:
        if k & 1:
            r = _add(r, pt)
        pt = _add(pt, pt)
        k >>= 1
    return r


def pubkey_hex(sk_hex):
    d = int(sk_hex, 16)
    if not 0 < d < N:
        raise ValueError("secret key out of range")
    return f"{_mul(d)[0]:064x}"


def new_secret_hex():
    while True:
        d = int.from_bytes(secrets.token_bytes(32), "big")
        if 0 < d < N:
            return f"{d:064x}"


# ── NIP-19 bech32 (npub / nsec) ──────────────────────────────────────────────────────────────────
_CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l"


def _polymod(values):
    gen = (0x3B6A57B2, 0x26508E6D, 0x1EA119FA, 0x3D4233DD, 0x2A1462B3)
    chk = 1
    for v in values:
        top = chk >> 25
        chk = (chk & 0x1FFFFFF) << 5 ^ v
        for i in range(5):
            chk ^= gen[i] if (top >> i) & 1 else 0
    return chk


def _hrp_expand(hrp):
    return [ord(c) >> 5 for c in hrp] + [0] + [ord(c) & 31 for c in hrp]


def _convertbits(data, frm, to, pad=True):
    acc = bits = 0
    out, maxv = [], (1 << to) - 1
    for b in data:
        acc = (acc << frm) | b
        bits += frm
        while bits >= to:
            bits -= to
            out.append((acc >> bits) & maxv)
    if pad and bits:
        out.append((acc << (to - bits)) & maxv)
    elif not pad and (bits >= frm or ((acc << (to - bits)) & maxv)):
        raise ValueError("bech32: bad padding")
    return out


def bech32_encode(hrp, hex_str):
    data = _convertbits(bytes.fromhex(hex_str), 8, 5)
    pm = _polymod(_hrp_expand(hrp) + data + [0] * 6) ^ 1
    return hrp + "1" + "".join(_CHARSET[d] for d in data + [(pm >> 5 * (5 - i)) & 31 for i in range(6)])


def bech32_decode(expected_hrp, s):
    s = (s or "").strip().lower()
    hrp, _, rest = s.rpartition("1")
    if hrp != expected_hrp or len(rest) < 7 or any(c not in _CHARSET for c in rest):
        raise ValueError("bech32: wrong prefix or characters")
    data = [_CHARSET.index(c) for c in rest]
    if _polymod(_hrp_expand(hrp) + data) != 1:
        raise ValueError("bech32: bad checksum")
    out = bytes(_convertbits(data[:-6], 5, 8, pad=False))
    if len(out) != 32:
        raise ValueError("bech32: not 32 bytes")
    return out.hex()


# ── OpenMRS REST ─────────────────────────────────────────────────────────────────────────────────
def api(method, path, body=None, allow_404=False):
    req = urllib.request.Request(ROOT + "/ws/rest/v1" + path, method=method,
                                 data=json.dumps(body).encode() if body is not None else None,
                                 headers={"Authorization": "Basic " + AUTH, "Content-Type": "application/json",
                                          "Accept": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            raw = r.read()
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as e:
        if allow_404 and e.code == 404:
            return None
        raise SystemExit(f"{method} {path.split('?')[0]} -> HTTP {e.code}")  # status + path only (no record data)
    except urllib.error.URLError as e:
        raise SystemExit(f"OpenMRS not reachable at {ROOT} ({e.reason}). Start it: make up")


def all_results(path):
    out, start = [], 0
    while True:
        sep = "&" if "?" in path else "?"
        page = api("GET", f"{path}{sep}limit=100&startIndex={start}")
        out += page.get("results", [])
        if not any(l.get("rel") == "next" for l in page.get("links", [])):
            return out
        start += 100


def ensure_types():
    if not api("GET", f"/providerattributetype/{NOSTR_ATTR_UUID}", allow_404=True):
        # Normally created by Initializer (docker/initializer/attributetypes); REST fallback for a running system
        # whose backend has not been restarted since the CSV was added.
        api("POST", "/providerattributetype", {
            "uuid": NOSTR_ATTR_UUID, "name": NOSTR_ATTR_NAME, "minOccurs": 0, "maxOccurs": 1,
            "datatypeClassname": "org.openmrs.customdatatype.datatype.FreeTextDatatype",
            "description": "Nostr identity (npub, NIP-19) for clinician messaging (TASK-0021)"})
        print(f"created provider attribute type '{NOSTR_ATTR_NAME}'")
    email = [t for t in all_results("/personattributetype?v=custom:(uuid,display,retired)")
             if EMAIL_TYPE_RE.match(t.get("display") or "") and not t.get("retired")]
    if email:
        return email[0]["uuid"]
    api("POST", "/personattributetype", {"uuid": EMAIL_ATTR_UUID, "name": "Email", "format": "java.lang.String",
                                         "description": "Work email (synthetic in dev), used for mailto: links"})
    print("created person attribute type 'Email'")
    return EMAIL_ATTR_UUID


def load_keys():
    try:
        with open(KEY_FILE) as f:
            return json.load(f)
    except FileNotFoundError:
        return {}


def save_keys(keys):
    os.makedirs(os.path.dirname(KEY_FILE), exist_ok=True)
    tmp = KEY_FILE + ".tmp"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        json.dump(keys, f, indent=2, sort_keys=True)
    os.replace(tmp, KEY_FILE)
    os.chmod(KEY_FILE, 0o600)


def valid_nsec(v):
    try:
        sk = bech32_decode("nsec", v)
        pubkey_hex(sk)
        return sk
    except (ValueError, TypeError):
        return None


def synthetic_email(display):
    parts = [re.sub(r"[^a-z0-9-]", "", w.lower()) for w in (display or "").split()]
    local = ".".join(p for p in parts if p) or "provider"
    return f"{local}@example.org"


def main(argv=None):
    logins = "--logins" in (sys.argv[1:] if argv is None else argv)
    if logins and os.environ.get("AGENTICMRS_ENV", "").lower() == "production":
        raise SystemExit("refused: --logins with AGENTICMRS_ENV=production (dev only)")
    email_type = ensure_types()
    keys = load_keys()
    users = {}
    for u in all_results("/user?v=custom:(uuid,retired,person:(uuid),userProperties)"):
        if not u.get("retired") and u.get("person"):
            users.setdefault(u["person"]["uuid"], u)
    providers = all_results("/provider?v=custom:(uuid,identifier,retired,"
                            "person:(uuid,display,attributes:(uuid,voided,value,attributeType:(uuid))),"
                            "attributes:(uuid,voided,value,attributeType:(uuid)))")
    created = changed = unchanged = left = 0
    for prov in providers:
        if prov.get("retired") or prov.get("identifier") == "UNKNOWN" or not prov.get("person"):
            continue
        person, pid = prov["person"], prov["uuid"]
        user = users.get(person["uuid"])
        props = dict((user or {}).get("userProperties") or {})
        cur = [a for a in prov.get("attributes") or [] if not a.get("voided") and a["attributeType"]["uuid"] == NOSTR_ATTR_UUID]
        sk = valid_nsec(props.get(USER_PROP)) or valid_nsec((keys.get(pid) or {}).get("nsec"))
        listed = cur[0].get("value") if cur else None
        # never replace a key that may be in use: see the module docstring
        keep = (user and not logins) or (listed and (sk is None or bech32_encode("npub", pubkey_hex(sk)) != listed))
        is_new = sk is None and not keep
        touched = is_new
        if keep:
            left += 1
        else:
            sk = sk or new_secret_hex()
            nsec, npub = bech32_encode("nsec", sk), bech32_encode("npub", pubkey_hex(sk))
            if keys.get(pid) != {"identifier": prov.get("identifier"), "npub": npub, "nsec": nsec}:
                keys[pid] = {"identifier": prov.get("identifier"), "npub": npub, "nsec": nsec}
                save_keys(keys)
            if user and props.get(USER_PROP) != nsec:
                # userProperties replaces the whole map: merge with what is there (locale, login stamps…)
                api("POST", f"/user/{user['uuid']}", {"userProperties": {**props, USER_PROP: nsec}})
                touched = True
            if not cur:
                api("POST", f"/provider/{pid}/attribute", {"attributeType": NOSTR_ATTR_UUID, "value": npub})
                touched = True
        has_email = any(not a.get("voided") and a["attributeType"]["uuid"] == email_type and a.get("value")
                        for a in person.get("attributes") or [])
        if not has_email:
            api("POST", f"/person/{person['uuid']}/attribute",
                {"attributeType": email_type, "value": synthetic_email(person.get("display"))})
            touched = True
        label = f"{prov.get('identifier')} {person.get('display')}"
        if is_new:
            created += 1
            print(f"new key   {label}  {npub[:16]}…{' (login: user property)' if user else ''}")
        elif touched:
            changed += 1
            print(f"updated   {label}")
        else:
            unchanged += 1
    if not os.path.exists(KEY_FILE):
        save_keys(keys)
    print(f"nostr identities: {created} created, {changed} updated, {unchanged} unchanged; keys left alone for {left} (login, or a key made elsewhere) "
          f"(dev key file: {os.path.relpath(KEY_FILE, REPO)})")


if __name__ == "__main__":
    sys.exit(main())
