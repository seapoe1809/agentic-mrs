#!/usr/bin/env python3
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""Schema drift check: live dev DB (information_schema) vs docs/schema/catalog.yaml.

Fails (exit 1) when a catalogued table or column is missing from the DB, a column type / nullability / FK differs,
the DB has a column the catalogue lacks, or an AgenticMRS-owned table (agenticmrs_*) exists in the DB but is not
catalogued. Exit 78 (SKIP) when the DB container is not running. Read-only (SELECTs on information_schema).

Backs harness/gates/schema-drift.sh (gate enabled by owner 2026-12-06).
Usage: python3 docs/schema/tools/check_drift.py [--container agenticmrs-db-1] [--schema openmrs]
"""
import argparse, os, subprocess, sys
import yaml

HERE = os.path.dirname(os.path.abspath(__file__))
CATALOG = os.path.join(HERE, "..", "catalog.yaml")


def query(container, sql):
    # SEC[P3|SECRETS|SEC-0140]: same dev root-account read as gen_catalog.py; give tooling a read-only least-privilege account (see SEC-0008)
    cmd = ["docker", "exec", container, "sh", "-c", 'mariadb -uroot -p"$MYSQL_ROOT_PASSWORD" -N -B -e "$0"', sql]
    out = subprocess.run(cmd, check=True, capture_output=True, text=True).stdout
    return [ln.split("\t") for ln in out.splitlines() if ln]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--container", default="agenticmrs-db-1")
    ap.add_argument("--schema", default="openmrs")
    a = ap.parse_args()
    running = subprocess.run(["docker", "inspect", "-f", "{{.State.Running}}", a.container], capture_output=True, text=True)
    if running.returncode != 0 or running.stdout.strip() != "true":
        print(f"SKIP schema-drift: container {a.container} not running")
        return 78
    cat = yaml.safe_load(open(CATALOG))["tables"]
    s = a.schema
    cols = query(a.container, f"select table_name, column_name, column_type, is_nullable from information_schema.columns "
                              f"where table_schema='{s}' order by table_name, ordinal_position")
    fks = query(a.container, f"select table_name, column_name, referenced_table_name, referenced_column_name from information_schema.key_column_usage "
                             f"where table_schema='{s}' and referenced_table_name is not null")
    db = {}
    for t, c, typ, nul in cols:
        db.setdefault(t, {})[c] = (typ, nul == "YES")
    fk = {(t, c): f"{rt}.{rc}" for t, c, rt, rc in fks}
    problems = []
    catalogued = set()
    for entry in cat:
        t = entry["table"]
        catalogued.add(t)
        if t not in db:
            problems.append(f"{t}: in catalogue, not in DB")
            continue
        seen = set()
        for col in entry["columns"]:
            c = col["column"]
            seen.add(c)
            if c not in db[t]:
                problems.append(f"{t}.{c}: in catalogue, not in DB")
                continue
            typ, nul = db[t][c]
            if typ != col["type"]:
                problems.append(f"{t}.{c}: type DB {typ} != catalogue {col['type']}")
            if nul != col["nullable"]:
                problems.append(f"{t}.{c}: nullable DB {nul} != catalogue {col['nullable']}")
            if fk.get((t, c)) != col.get("fk"):
                problems.append(f"{t}.{c}: fk DB {fk.get((t, c))} != catalogue {col.get('fk')}")
        for c in db[t]:
            if c not in seen:
                problems.append(f"{t}.{c}: in DB, not in catalogue (regenerate: docs/schema/tools/gen_catalog.py)")
    for t in sorted(db):
        if t.startswith("agenticmrs_") and t not in catalogued:
            problems.append(f"{t}: AgenticMRS-owned table not in catalogue (add to seed-tables.yaml)")
    if problems:
        print("FAIL schema-drift:")
        for p in problems:
            print("  " + p)
        return 1
    print(f"PASS schema-drift: {len(catalogued)} catalogued tables match the DB; no uncatalogued agenticmrs_* tables "
          f"({len(db)} tables in DB, rest = TASK-0003 coverage)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
