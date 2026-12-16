#!/usr/bin/env python3
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""BUG-0047: find and void "poisoned" immunization data so FHIR Immunization reads/searches work again.

fhir2 4.3.0 saves the Immunizations encounter + obs group, then fails to render it (422) when the encounter has no
non-voided encounter provider in the role named by GP fhir2.administeringEncounterRoleUuid ("Clinician").
Any such group makes the patient's whole Immunization search answer 422.

Finds (read-only SQL via the db container):
  * non-voided Immunizations encounters (GP fhir2.immunizationsEncounterTypeUuid) with no Clinician provider,
  * non-voided CIEL:1421 immunization obs groups whose encounter is missing, voided or has no Clinician.
Repairs (with --apply) through REST only, so audit columns/void reasons are set by openmrs-core:
  DELETE /encounter/{uuid}  (voids the encounter and all its obs), DELETE /obs/{uuid} for groups outside such encounters.
Nothing is purged. Default is a dry run. Output lists every row (uuids + patient uuid, no names) for the bug file.

Usage: repair_immunization_groups.py [--apply] [--patient <uuid>] [--base http://localhost/openmrs] [--user admin --password ...]
"""
import argparse
import base64
import json
import subprocess
import sys
import urllib.request

REASON = "BUG-0047: immunization saved without Clinician provider (fhir2 422 half-write)"


def sql(container, query):
    cmd = ["docker", "exec", container, "sh", "-c", 'mariadb -uroot -p"$MYSQL_ROOT_PASSWORD" -N -B openmrs -e "$0"', query]
    out = subprocess.run(cmd, capture_output=True, text=True, check=True).stdout
    return [line.split("\t") for line in out.splitlines() if line.strip()]


def rest(base, auth, method, path):
    req = urllib.request.Request(base + "/ws/rest/v1/" + path, method=method,
                                 headers={"Authorization": "Basic " + auth, "Accept": "application/json"})
    with urllib.request.urlopen(req) as r:
        return r.status


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--apply", action="store_true")
    ap.add_argument("--patient", help="limit to one patient uuid")
    ap.add_argument("--container", default="agenticmrs-db-1")
    ap.add_argument("--base", default="http://localhost/openmrs")
    ap.add_argument("--user", default="admin")
    # SEC[P3|SECRETS|SEC-1186]: repair tool defaults to the dev admin password and an http:// base, sending Basic-auth admin credentials in cleartext; it voids encounters/obs (destructive) as that admin. Require an explicit service account from a secret store and https for non-localhost before production
    ap.add_argument("--password", default="Admin123")  # dev default only (SEC-0002)
    a = ap.parse_args()

    pat_filter = ""
    if a.patient:
        if not all(c in "0123456789abcdef-" for c in a.patient.lower()):
            sys.exit("bad patient uuid")
        # SEC[P4|INPUT|SEC-1187]: SQL built by string formatting and run as the DB root account in the container; the uuid is hex-allowlisted above, but use a parameterised client / read-only account
        pat_filter = " and p.uuid='%s'" % a.patient
    clin = ("(select count(*) from encounter_provider ep join encounter_role r on r.encounter_role_id=ep.encounter_role_id "
            "where ep.encounter_id=%s and ep.voided=0 and r.uuid=(select property_value from global_property "
            "where property='fhir2.administeringEncounterRoleUuid'))")
    enc_type = "(select property_value from global_property where property='fhir2.immunizationsEncounterTypeUuid')"
    encounters = sql(a.container,
        "select e.uuid, p.uuid, (select count(*) from obs o where o.encounter_id=e.encounter_id and o.voided=0) "
        "from encounter e join encounter_type et on et.encounter_type_id=e.encounter_type join person p on p.person_id=e.patient_id "
        "where e.voided=0 and et.uuid=%s and %s=0%s" % (enc_type, clin % "e.encounter_id", pat_filter))
    groups = sql(a.container,
        "select o.uuid, p.uuid, coalesce(e.uuid,'-') from obs o join person p on p.person_id=o.person_id "
        "left join encounter e on e.encounter_id=o.encounter_id "
        "join concept_reference_map m on m.concept_id=o.concept_id join concept_reference_term t on t.concept_reference_term_id=m.concept_reference_term_id "
        "join concept_reference_source s on s.concept_source_id=t.concept_source_id and s.name='CIEL' "
        "where t.code='1421' and o.voided=0 and o.obs_group_id is null and (e.encounter_id is null or e.voided=1 or %s=0)%s"
        % (clin % "e.encounter_id", pat_filter))
    bad_encs = {e[0] for e in encounters}
    loose = [g for g in groups if g[2] not in bad_encs]

    report = {"mode": "apply" if a.apply else "dry-run",
              "encounters": [{"encounter": e[0], "patient": e[1], "live_obs": int(e[2])} for e in encounters],
              "obs_groups_outside_those_encounters": [{"obs": g[0], "patient": g[1], "encounter": g[2]} for g in loose],
              "obs_groups_total": len(groups)}
    if a.apply:
        auth = base64.b64encode(("%s:%s" % (a.user, a.password)).encode()).decode()
        q = "?reason=" + urllib.request.quote(REASON)
        for e in encounters:
            rest(a.base, auth, "DELETE", "encounter/%s%s" % (e[0], q))
        for g in loose:
            rest(a.base, auth, "DELETE", "obs/%s%s" % (g[0], q))
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
