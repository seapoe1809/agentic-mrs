#!/usr/bin/env python3
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""Load credentialed staff from knowledgebase/credentialing/providers.json into OpenMRS via REST.

Idempotent: matches providers by identifier, creates missing ones, updates credential attributes.
Env: AGENTICMRS_URL (default http://localhost/openmrs), AGENTICMRS_USER / AGENTICMRS_PASSWORD (dev defaults).
"""
import base64, json, os, re, sys, urllib.error, urllib.parse, urllib.request

KB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
# SEC[P2|PHI-IN-TRANSIT|SEC-0013]: default http:// URL sends Basic-auth admin credentials in cleartext, and any AGENTICMRS_URL host receives them — require https for non-localhost
BASE = os.environ.get("AGENTICMRS_URL", "http://localhost/openmrs").rstrip("/") + "/ws/rest/v1"
# SEC[P2|SECRETS|SEC-0001]: dev default admin credentials; production must use a service account from a secret store
AUTH = base64.b64encode(f"{os.environ.get('AGENTICMRS_USER', 'admin')}:{os.environ.get('AGENTICMRS_PASSWORD', 'Admin123')}".encode()).decode()


def api(method, path, body=None, allow_404=False):
    req = urllib.request.Request(BASE + path, method=method, data=json.dumps(body).encode() if body is not None else None,
                                 headers={"Authorization": "Basic " + AUTH, "Content-Type": "application/json", "Accept": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            raw = r.read()
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as e:
        if allow_404 and e.code == 404:
            return None
        # SEC[P4|LOGGING|SEC-0014]: echoes up to 400 chars of server error body (may contain record data) to console/CI logs — log status + path only
        raise SystemExit(f"{method} {path} -> HTTP {e.code}: {e.read().decode(errors='replace')[:400]}")


def norm(v):
    """OpenMRS returns Date attributes as ISO datetimes; compare on the date part."""
    v = str(v)
    return v[:10] if re.fullmatch(r"\d{4}-\d{2}-\d{2}T[0-9:.]+[+-]\d{4}", v) else v


def value_of(p, key):
    v = p.get(key)
    if v is None or v == "" or v == []:
        return None
    return "; ".join(v) if isinstance(v, list) else str(v)


def main():
    types = json.load(open(os.path.join(KB, "credentialing/attribute-types.json")))["types"]
    roster = json.load(open(os.path.join(KB, "credentialing/providers.json")))["providers"]
    missing = [t["name"] for t in types if not api("GET", f"/providerattributetype/{t['uuid']}", allow_404=True)]
    if missing:
        raise SystemExit(f"Provider attribute types not loaded yet: {missing}. Run `make kb-reload` first.")
    created = updated = 0
    for p in roster:
        hits = [r for r in api("GET", "/provider?" + urllib.parse.urlencode({"q": p["identifier"], "v": "full"}))["results"]
                if r.get("identifier") == p["identifier"]]
        attrs = [(t["uuid"], value_of(p, t["key"])) for t in types if value_of(p, t["key"]) is not None]
        if not hits:
            person = api("POST", "/person", {"names": [{"givenName": p["given"], "familyName": p["family"]}], "gender": p["gender"]})
            api("POST", "/provider", {"person": person["uuid"], "identifier": p["identifier"],
                                      "attributes": [{"attributeType": u, "value": v} for u, v in attrs]})
            created += 1
            print(f"created {p['identifier']} {p['given']} {p['family']} ({p['category']})")
            continue
        prov = hits[0]
        existing = {a["attributeType"]["uuid"]: a for a in prov.get("attributes", []) if not a.get("voided")}
        changed = False
        for u, v in attrs:
            cur = existing.get(u)
            if cur is None:
                api("POST", f"/provider/{prov['uuid']}/attribute", {"attributeType": u, "value": v}); changed = True
            elif norm(cur.get("value")) != v:
                api("POST", f"/provider/{prov['uuid']}/attribute/{cur['uuid']}", {"value": v}); changed = True
        if changed:
            updated += 1
            print(f"updated {p['identifier']}")
    print(f"providers: {created} created, {updated} updated, {len(roster) - created - updated} unchanged")


if __name__ == "__main__":
    sys.exit(main())
