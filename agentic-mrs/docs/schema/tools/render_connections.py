#!/usr/bin/env python3
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""Render docs/schema/connections.md from docs/schema/connections.yaml (single source). No DB access.

Usage: python3 docs/schema/tools/render_connections.py [--check]   (--check: exit 1 if the .md is stale)
"""
import collections, os, sys
import yaml

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, "..", "connections.yaml")
DST = os.path.join(HERE, "..", "connections.md")
GROUPS = [("screen", "1. Phone app (`src/frontend/esm-agenticmrs-ui`)"), ("bot-tool", "2. Assistant tools (ADR 0006) and ai-gateway"),
          ("service", None), ("planned-screen", "4. Planned screens (not built on the phone)")]
STATUS_ORDER = ["wired", "partial", "mocked", "missing", "needs-new-endpoint", "needs-new-table"]


def cell(s):
    return str(s or "").replace("|", "\\|").replace("\n", " ").strip()


def tables_cell(t):
    if not t:
        return "none (no DB)"
    out = []
    for name, cols in t.items():
        w = "WRITE" in str(cols)
        out.append(f"**{name}** (W)" if w else name)
    return ", ".join(out)


def api_cell(a):
    parts = [f"`{a.get('method')} {a.get('path')}`"]
    if a.get("params"):
        parts.append(cell(a["params"]))
    if a.get("v") and a["v"] != "n/a":
        parts.append(f"v=`{cell(a['v'])}`")
    return "<br>".join(parts)


def row(c):
    ha = c["human_approval"]
    appr = f"YES: {cell(ha['reason'])}" if ha["required"] else "no"
    return (f"| {c['id']} | {cell(c['consumer']['name'])} | {c['operation']} | {api_cell(c['api'])} | {cell(c['backend_module'])} | "
            f"{tables_cell(c['tables'])} | {', '.join(c['classification'])} | **{c['status']}** | {appr} | {c['trace']} | {cell(c['notes'])} |")


def render(d):
    conns = d["connections"]
    by = {c["id"]: c for c in conns}
    L = []
    A = L.append
    A("<!-- GENERATED from docs/schema/connections.yaml by docs/schema/tools/render_connections.py. Edit the YAML, then re-render. -->")
    A("# Data connections: screen / assistant tool / service -> API -> DB tables")
    A("")
    A(f"Owner: schema (TASK-0014). Verified {d['verified_on']} on the dev stack with synthetic data only: core {d['stack']['core']}, "
      f"REST {d['stack']['rest']}, fhir2 {d['stack']['fhir2']}, billing {d['stack']['billing']}, queue {d['stack']['queue']}, "
      f"appointments {d['stack']['appointments']}, patientflags {d['stack']['patientflags']}, initializer {d['stack']['initializer']}.")
    A("")
    A("**How the tables were found.** Every GET in this list was replayed as admin through `http://localhost/openmrs`, each one "
      "separated by a marker query, with the MariaDB general log on briefly (dev only; it is off again). Tables were read from the logged SQL "
      "(`trace: live-sql`). Writes were not executed (the task is read-only), so write tables come from the frontend/sync code and the module "
      "Hibernate mappings (`trace: code`). `none` = no DB (static file, memory, navigation). **Bold (W)** = written. "
      "Key columns per table are in `connections.yaml`; each table's classification and columns are in `catalog.yaml`.")
    A("")
    A("Paging caps on this server: REST default " + str(d["limits_observed"]["webservices.rest.maxResultsDefault"]) +
      " without `&limit=`, absolute " + str(d["limits_observed"]["webservices.rest.maxResultsAbsolute"]) +
      "; FHIR `_count` max " + str(d["limits_observed"]["fhir2.paging.maximum"]) + ". More pages come only through `next` links.")
    A("")
    cnt = collections.Counter(c["status"] for c in conns)
    A("## Summary")
    A("")
    A("| Status | Count | Meaning |")
    A("|---|---|---|")
    meaning = {"wired": "Works end to end against the real API", "partial": "Wired, but with a cap, scope, perf or bug gap (see notes)",
               "mocked": "Fixtures only (dev gallery / mock assistant)", "missing": "Not built on the phone; existing O3 API is enough",
               "needs-new-endpoint": "Needs a backend endpoint or convention that does not exist yet",
               "needs-new-table": "Needs a new module/tables (ADR + human approval)"}
    for s in STATUS_ORDER:
        A(f"| {s} | {cnt.get(s, 0)} | {meaning[s]} |")
    A(f"| **total** | **{len(conns)}** | |")
    A("")
    kinds = collections.Counter(c["consumer"]["kind"] for c in conns)
    A(f"By consumer: phone screens {kinds['screen']}, assistant tools {kinds['bot-tool']}, services {kinds['service']} "
      f"(ai-gateway session check + knowledgebase sync), planned screens {kinds['planned-screen']}. Tables touched: {len({t for c in conns for t in c['tables']})} "
      f"(all seeded in `catalog.yaml`).")
    A("")
    head = ("| ID | Consumer | Op | API | Module | DB tables | Class | Status | Human approval | Trace | Notes |\n"
            "|---|---|---|---|---|---|---|---|---|---|---|")
    A("## Findings (perf, safety, data)")
    A("")
    for f in d["findings"]:
        A(f"- **{f['id']} {f['kind']}**: {f['text']} ({', '.join(f['connections'])})")
    A("")
    for kind, title in GROUPS:
        if kind == "service":
            A("## 3. Services: ai-gateway session check, knowledgebase sync")
            A("")
            A("The ai-gateway has **no DB connection**: it only checks the caller's session (C-040). Knowledgebase content reaches the DB "
              "through Initializer domains, which are mounted CSVs loaded at backend start or `make kb-reload` (C-060..C-065). Providers are "
              "loaded through REST (C-066), and `kb_verify.py` reads back through REST (C-067).")
        else:
            A(f"## {title}")
        A("")
        A(head)
        for c in conns:
            if c["consumer"]["kind"] == kind:
                A(row(c))
        A("")
    A("## Wiring plan (quick wins first)")
    A("")
    A("Owner key: humanizer = phone frontend; setup = gateway/compose/seed/config; schema = DB/ADR/Liquibase; billing, payments, people, "
      "patient-journey and security = feature agents. Effort: S < 1 day, M 1-3 days, L = module or > 3 days. Every item marked `none` reuses "
      "existing O3 REST/FHIR endpoints.")
    A("")
    A("| # | Item | Connections | Owner | API to use | Effort | New backend? | Human approval | Why |")
    A("|---|---|---|---|---|---|---|---|---|")
    for w in d["wiring_plan"]:
        A(f"| {w['id']} | {cell(w['title'])} | {', '.join(w['connections'])} | {cell(w['owner'])} | {cell(w['api'])} | {w['effort']} | "
          f"{w['new']} | {'YES' if w['human_approval'] else 'no'} | {cell(w['why'])} |")
    A("")
    A("## Gap list (everything not `wired`, in wiring order)")
    A("")
    seen, order = set(), []
    # specific items claim their gaps first; cross-cutting items (seed data, scoping, reps) only claim what is left
    for w in [x for x in d["wiring_plan"] if not x.get("cross_cutting")] + [x for x in d["wiring_plan"] if x.get("cross_cutting")]:
        for cid in w["connections"]:
            if cid in by and by[cid]["status"] != "wired" and cid not in seen:
                seen.add(cid)
                order.append((cid, w["id"]))
    for c in conns:
        if c["status"] != "wired" and c["id"] not in seen:
            order.append((c["id"], "-"))
    rank = {w["id"]: i for i, w in enumerate(d["wiring_plan"])}
    order.sort(key=lambda x: rank.get(x[1], 999))
    A("| Connection | Status | Consumer | Fixed by | Human approval |")
    A("|---|---|---|---|---|")
    for cid, wid in order:
        c = by[cid]
        A(f"| {cid} | {c['status']} | {cell(c['consumer']['name'])} | {wid} | {'YES' if c['human_approval']['required'] else 'no'} |")
    A("")
    A("## PHI / PII / FINANCIAL access paths (for security)")
    A("")
    A("| Connection | Op | Class | Tables | Existing SEC tags / notes |")
    A("|---|---|---|---|---|")
    for c in conns:
        if set(c["classification"]) & {"PHI", "PII", "FINANCIAL"} and c["tables"]:
            sec = ", ".join(sorted({w.strip(".,;()") for w in str(c["notes"]).replace("(", " ").split() if w.strip(".,;()").startswith("SEC-")}))
            A(f"| {c['id']} {cell(c['consumer']['name'])} | {c['operation']} | {', '.join(c['classification'])} | {tables_cell(c['tables'])} | {sec or '-'} |")
    A("")
    return "\n".join(L)


def main():
    d = yaml.safe_load(open(SRC, encoding="utf-8"))
    md = render(d)
    if "--check" in sys.argv:
        cur = open(DST, encoding="utf-8").read() if os.path.exists(DST) else ""
        if cur != md:
            print("connections.md is stale: run python3 docs/schema/tools/render_connections.py")
            return 1
        print("connections.md up to date")
        return 0
    open(DST, "w", encoding="utf-8").write(md)
    print(f"wrote {DST}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
