#!/usr/bin/env python3
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""Generate docs/schema/catalog.yaml from the live dev DB's information_schema + table annotations.

Columns, types, PKs, FKs and indexes come only from information_schema (never hand-written). Table-level
owning_module / classification / notes come from docs/schema/tools/seed-tables.yaml. Column classification =
table default, except audit/metadata columns, which are OPERATIONAL by rule (classified_by says which).
Human column-by-column review is TASK-0003. Read-only: runs SELECTs on information_schema only.

Usage: python3 docs/schema/tools/gen_catalog.py [--container agenticmrs-db-1] [--schema openmrs]
"""
import argparse, datetime, os, subprocess, sys
import yaml

HERE = os.path.dirname(os.path.abspath(__file__))
CATALOG = os.path.join(HERE, "..", "catalog.yaml")
AUDIT_COLS = {"creator", "date_created", "changed_by", "date_changed", "voided", "voided_by", "date_voided", "void_reason",
              "retired", "retired_by", "date_retired", "retire_reason"}


class FlowCol(dict):
    """A column entry, dumped on one line."""


class Dumper(yaml.SafeDumper):
    pass


Dumper.add_representer(FlowCol, lambda d, v: d.represent_mapping("tag:yaml.org,2002:map", v.items(), flow_style=True))


def query(container, sql):
    # SEC[P3|SECRETS|SEC-0140]: uses the DB root account inside the dev container (MYSQL_ROOT_PASSWORD env) for information_schema reads; give tooling a read-only least-privilege account (see SEC-0008)
    cmd = ["docker", "exec", container, "sh", "-c", 'mariadb -uroot -p"$MYSQL_ROOT_PASSWORD" -N -B -e "$0"', sql]
    out = subprocess.run(cmd, check=True, capture_output=True, text=True).stdout
    return [ln.split("\t") for ln in out.splitlines() if ln]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--container", default="agenticmrs-db-1")
    ap.add_argument("--schema", default="openmrs")
    a = ap.parse_args()
    seed = yaml.safe_load(open(os.path.join(HERE, "seed-tables.yaml")))["tables"]
    names = ",".join("'%s'" % t for t in seed)
    s = a.schema
    cols = query(a.container, f"select table_name, column_name, column_type, is_nullable, column_key from information_schema.columns "
                              f"where table_schema='{s}' and table_name in ({names}) order by table_name, ordinal_position")
    fks = query(a.container, f"select table_name, column_name, referenced_table_name, referenced_column_name from information_schema.key_column_usage "
                             f"where table_schema='{s}' and table_name in ({names}) and referenced_table_name is not null")
    idx = query(a.container, f"select table_name, index_name, column_name from information_schema.statistics "
                             f"where table_schema='{s}' and table_name in ({names}) order by table_name, index_name, seq_in_index")
    rows = dict(query(a.container, f"select table_name, table_rows from information_schema.tables where table_schema='{s}' and table_name in ({names})"))
    fk = {(t, c): f"{rt}.{rc}" for t, c, rt, rc in fks}
    ix = {}
    for t, i, c in idx:
        ix.setdefault((t, c), []).append(i)
    by_table = {}
    for t, c, typ, nul, key in cols:
        by_table.setdefault(t, []).append((c, typ, nul, key))
    missing = [t for t in seed if t not in by_table]
    tables = []
    for t in sorted(seed):
        if t not in by_table:
            continue
        ann = seed[t]
        cls = ann["class"]
        entry = {
            "table": t,
            "owning_module": ann["module"],
            "classification": cls,
            "source_system": ann.get("source", "openmrs"),
            # retention_note (seed): hand note kept across regenerations, e.g. the SEC tag that owns the gap
            "retention": "TBD (TASK-0003, per policy%s)" % ("; " + ann["retention_note"] if ann.get("retention_note") else ""),
            "migration_id": ann.get("migration") or ("core liquibase" if ann["module"] == "openmrs-core" else f"{ann['module']} module liquibase"),
            "status": "seeded",  # seeded = generated + table-level classification (TASK-0014); reviewed = TASK-0003 per-column sign-off
            "approx_rows_dev": int(rows.get(t, 0) or 0),
            "relationships": sorted({fk[(t, c)].split(".")[0] for c, *_ in by_table[t] if (t, c) in fk}),
        }
        if ann.get("notes"):
            entry["notes"] = ann["notes"]
        entry["columns"] = []
        for c, typ, nul, key in by_table[t]:
            col = FlowCol({"column": c, "type": typ, "pk": key == "PRI", "nullable": nul == "YES"})
            if (t, c) in fk:
                col["fk"] = fk[(t, c)]
            if (t, c) in ix:
                col["indexes"] = ix[(t, c)]
            if c in AUDIT_COLS:
                col["classification"], col["classified_by"] = "OPERATIONAL", "rule:audit-column"
            else:
                col["classification"], col["classified_by"] = cls, "table-default"
            entry["columns"].append(col)
        tables.append(entry)
    header = (
        "# Authoritative schema catalogue (owner: schema). GENERATED by docs/schema/tools/gen_catalog.py from the dev DB\n"
        "# information_schema + docs/schema/tools/seed-tables.yaml. Do not hand-edit columns; edit the seed and regenerate.\n"
        "# classification: PHI | PII | FINANCIAL | REFERENCE | OPERATIONAL\n"
        "# status: seeded = columns generated + table-level classification (TASK-0014); reviewed = per-column human review (TASK-0003)\n"
        "# Coverage: only the tables touched by docs/schema/connections.yaml so far; the remaining tables are TASK-0003.\n"
    )
    doc = {
        "version": 1,
        "generated": datetime.date.today().isoformat(),
        "source": {"db": f"{s} (dev, MariaDB, synthetic data)", "generator": "docs/schema/tools/gen_catalog.py"},
        "coverage": {"tables_catalogued": len(tables), "status_seeded": len(tables), "status_reviewed": 0,
                     "tables_in_db": int(query(a.container, f"select count(*) from information_schema.tables where table_schema='{s}'")[0][0])},
        "tables": tables,
    }
    with open(CATALOG, "w", encoding="utf-8") as f:
        f.write(header)
        yaml.dump(doc, f, Dumper=Dumper, sort_keys=False, allow_unicode=True, width=400)
    print(f"catalog: {len(tables)} tables written; not in DB: {missing or 'none'}")
    return 1 if missing else 0


if __name__ == "__main__":
    sys.exit(main())
