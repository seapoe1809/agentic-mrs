#!/usr/bin/env python3
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""ui-tester VERIFY28 cleanup (dev DB only): removes what the cosign / order-ack specs left that REST cannot purge.

  python3 -I tests/e2e/tools/verify28_cleanup.py [--dry-run] <run dir> [<run dir> ...]

- agenticmrs_pending_order (+ events) whose patient is a generated "Zzw…" test person (Zzwa specs, Zzwr refusals), or whose uuid is listed in
  <run>/results/cosign-created.jsonl (kind pending).
- agenticmrs_order_ack rows on orders of "Zzw…" persons, or listed in <run>/results/ack-created.jsonl (uuid).
- user property agenticmrs.lastCosigner of the nurse login (absent before VERIFY28; smoke_v8 left none).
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


def uuids(run, name, kind=None):
    out = []
    f = os.path.join(run, 'results', name)
    if os.path.exists(f):
        for line in open(f):
            try:
                d = json.loads(line)
            except ValueError:
                continue
            if kind and d.get('kind') != kind:
                continue
            u = d.get('uuid') or ''
            if len(u) == 36 and all(c in '0123456789abcdef-' for c in u):
                out.append(u)
    return out


def main():
    args = [a for a in sys.argv[1:] if not a.startswith('--')]
    dry = '--dry-run' in sys.argv
    pend, acks = [], []
    for run in args:
        pend += uuids(run, 'cosign-created.jsonl', 'pending')
        acks += uuids(run, 'ack-created.jsonl')
    ids = lambda xs: ','.join("'%s'" % x for x in xs) or "'-'"
    sel_p = f"(patient_id in ({TEST}) or uuid in ({ids(pend)}))"
    sel_a = f"(order_id in (select order_id from orders where patient_id in ({TEST})) or uuid in ({ids(acks)}))"
    count = lambda: sql(f"select (select count(*) from agenticmrs_pending_order), (select count(*) from agenticmrs_pending_order where {sel_p}),"
                        f" (select count(*) from agenticmrs_order_ack), (select count(*) from agenticmrs_order_ack where {sel_a}),"
                        " (select count(*) from user_property up join users u on u.user_id = up.user_id where u.username = 'nurse' and up.property = 'agenticmrs.lastCosigner');")
    print('before (pending all, pending test, ack all, ack test, nurse lastCosigner):', count())
    if dry:
        return
    sql(f"create temporary table t_po as select pending_order_id from agenticmrs_pending_order where {sel_p};"
        "update agenticmrs_pending_order set previous_pending_order_id = null where pending_order_id in (select pending_order_id from t_po) or previous_pending_order_id in (select pending_order_id from t_po);"
        "delete from agenticmrs_pending_order_event where pending_order_id in (select pending_order_id from t_po);"
        "delete from agenticmrs_pending_order where pending_order_id in (select pending_order_id from t_po);"
        f"delete from agenticmrs_order_ack where {sel_a};"
        "delete up from user_property up join users u on u.user_id = up.user_id where u.username = 'nurse' and up.property = 'agenticmrs.lastCosigner';")
    print('after  (pending all, pending test, ack all, ack test, nurse lastCosigner):', count())


if __name__ == '__main__':
    main()
