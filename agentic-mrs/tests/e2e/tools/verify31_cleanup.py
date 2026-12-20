#!/usr/bin/env python3
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""ui-tester VERIFY31 cleanup (dev DB only): consult rows REST cannot purge, then the VERIFY28 cleanup (pending orders, acks).

  python3 -I tests/e2e/tools/verify31_cleanup.py [--dry-run] <run dir> [<run dir> ...]

- agenticmrs_consult (+ agenticmrs_consult_event) whose patient is a generated "Zzw…" test person, or whose uuid is listed in
  <run>/results/consult-created.jsonl.
- user property agenticmrs.defaultSupervisor of the midlevel login (cleared; VERIFY31 starts and ends with none).
The dev "Consult service" provider attributes (pharmacist = Clinical pharmacy, doctor = General medicine) are kept.
Prints the counts before and after. Never touches a row of a non-test patient unless its uuid was recorded by the spec.
"""
import json, os, subprocess, sys

DB = 'agenticmrs-db-1'
TEST = "select p.person_id from person_name p where p.family_name like 'Zzw%' and p.family_name regexp '[0-9]'"


def sql(q):
    r = subprocess.run(['docker', 'exec', '-i', DB, 'sh', '-c', 'mysql -uroot -p"${MYSQL_ROOT_PASSWORD:-openmrs}" openmrs -N'],
                       input=q.encode(), capture_output=True)
    if r.returncode:
        print('SQL error', r.stderr.decode()[:300])
    return r.stdout.decode().strip()


def main():
    runs = [a for a in sys.argv[1:] if not a.startswith('--')]
    dry = '--dry-run' in sys.argv
    ids = []
    for run in runs:
        f = os.path.join(run, 'results', 'consult-created.jsonl')
        if os.path.exists(f):
            for line in open(f):
                try:
                    u = json.loads(line).get('uuid') or ''
                except ValueError:
                    continue
                if len(u) == 36 and all(c in '0123456789abcdef-' for c in u):
                    ids.append(u)
    lst = ','.join("'%s'" % x for x in ids) or "'-'"
    sel = f"(patient_id in ({TEST}) or uuid in ({lst}))"
    count = lambda: sql(f"select (select count(*) from agenticmrs_consult), (select count(*) from agenticmrs_consult where {sel}),"
                        " (select count(*) from agenticmrs_consult_event),"
                        " (select count(*) from user_property up join users u on u.user_id = up.user_id where u.username = 'midlevel' and up.property = 'agenticmrs.defaultSupervisor'),"
                        " (select count(*) from provider_attribute pa join provider_attribute_type t on t.provider_attribute_type_id = pa.attribute_type_id where t.uuid = 'a9e1c072-0000-4000-8000-000000000002' and pa.voided = 0);")
    print('before (consults all, consults test, events all, midlevel supervisor, live Consult service attrs):', count(), 'recorded uuids', len(ids))
    if dry:
        return
    sql(f"delete e from agenticmrs_consult_event e join agenticmrs_consult o on o.consult_id = e.consult_id where {sel.replace('patient_id', 'o.patient_id').replace('uuid in', 'o.uuid in')};"
        f" delete from agenticmrs_consult where {sel};"
        " delete up from user_property up join users u on u.user_id = up.user_id where u.username = 'midlevel' and up.property = 'agenticmrs.defaultSupervisor';")
    print('after  (consults all, consults test, events all, midlevel supervisor, live Consult service attrs):', count())
    here = os.path.dirname(os.path.abspath(__file__))
    subprocess.run([sys.executable, '-I', os.path.join(here, 'verify28_cleanup.py')] + runs)


if __name__ == '__main__':
    main()
