#!/usr/bin/env python3
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""TASK-0038 #5: WHO growth LMS tables -> knowledgebase/clinical/growth-who.json (tables part only).

  growth_import.py <dir with the WHO .xlsx files> [out.json]

Reads the WHO "expanded tables" (L, M, S per day 0-1856 for the 0-5 y Child Growth Standards; per month 61-228 for the
WHO 2007 5-19 y reference) and keeps, per indicator and sex, rows [ageDays, L, M, S]:
  0-5 y: every 7 days to day 91 (13 weeks), then the WHO month points (day = round(month x 30.4375)) to 60 months
         and the last day (1856);
  5-19 y: every month 61..228 (wfa 61..120) at day = round(month x 30.4375).
The app interpolates L, M, S linearly between rows. Expected file names (as downloaded, see `sources` in the JSON):
  {wfa,lhfa,bfa,hcfa}-{boys,girls}-0-5.xlsx, {hfa,bfa}-{boys,girls}-5-19.xlsx, wfa-{boys,girls}-5-10.xlsx
The non-table fields of growth-who.json (status, sources, licence, flags, concepts) are kept as they are.
stdlib only (zipfile + xml), no network.
"""
import json, os, sys, zipfile, xml.etree.ElementTree as ET

NS = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
DAYS_PER_MONTH = 30.4375


def xlsx_rows(path):
    z = zipfile.ZipFile(path)
    shared = []
    if "xl/sharedStrings.xml" in z.namelist():
        for si in ET.fromstring(z.read("xl/sharedStrings.xml")).findall("m:si", NS):
            shared.append("".join(t.text or "" for t in si.iter("{%s}t" % NS["m"])))
    sheet = sorted(n for n in z.namelist() if n.startswith("xl/worksheets/sheet"))[0]
    out = []
    for r in ET.fromstring(z.read(sheet)).iter("{%s}row" % NS["m"]):
        vals = []
        for c in r.findall("m:c", NS):
            v = c.find("m:v", NS)
            vals.append("" if v is None else shared[int(v.text)] if c.get("t") == "s" else v.text)
        out.append(vals)
    head = [h.strip() for h in out[0]]
    i = {k: head.index(k) for k in ("L", "M", "S")}
    age_col = head[0]
    return age_col, [(float(r[0]), float(r[i["L"]]), float(r[i["M"]]), float(r[i["S"]])) for r in out[1:] if r and r[0] != ""]


def rnd(x, n):
    return float(f"{x:.{n}g}")


def table(src_dir, young, old):
    rows = []
    age_col, data = xlsx_rows(os.path.join(src_dir, young))
    assert age_col == "Day", (young, age_col)
    by_day = {int(d): (l, m, s) for d, l, m, s in data}
    keep = sorted(set(list(range(0, 92, 7)) + [round(mo * DAYS_PER_MONTH) for mo in range(3, 61)] + [max(by_day)]))
    for d in keep:
        l, m, s = by_day[d]
        rows.append([d, rnd(l, 5), rnd(m, 6), rnd(s, 5)])
    if old:
        age_col, data = xlsx_rows(os.path.join(src_dir, old))
        assert age_col == "Month", (old, age_col)
        for mo, l, m, s in data:
            d = round(mo * DAYS_PER_MONTH)
            if d > rows[-1][0]:
                rows.append([d, rnd(l, 5), rnd(m, 6), rnd(s, 5)])
    return rows


def main(src_dir, out):
    doc = json.load(open(out, encoding="utf-8")) if os.path.exists(out) else {}
    sexes = {"M": "boys", "F": "girls"}
    spec = {
        "wfa": ("wfa-{s}-0-5.xlsx", "wfa-{s}-5-10.xlsx"),
        "lhfa": ("lhfa-{s}-0-5.xlsx", "hfa-{s}-5-19.xlsx"),
        "bfa": ("bfa-{s}-0-5.xlsx", "bfa-{s}-5-19.xlsx"),
        "hcfa": ("hcfa-{s}-0-5.xlsx", None),
    }
    tables = {}
    for ind, (young, old) in spec.items():
        tables[ind] = {k: table(src_dir, young.format(s=v), old.format(s=v) if old else None) for k, v in sexes.items()}
    doc.pop("tables", None)
    head = json.dumps(doc, indent=1, ensure_ascii=False)[:-2]  # without the closing "\n}"
    parts = []
    for ind, by_sex in tables.items():
        sexes_txt = []
        for sex, rows in by_sex.items():
            body = ",\n".join("    " + json.dumps(r) for r in rows)
            sexes_txt.append(f'   "{sex}": [\n{body}\n   ]')
        parts.append(f'  "{ind}": {{\n' + ",\n".join(sexes_txt) + "\n  }")
    with open(out, "w", encoding="utf-8") as f:
        f.write(head + ',\n "tables": {\n' + ",\n".join(parts) + "\n }\n}\n")
    print(f"growth_import: wrote {out}: " + ", ".join(f"{k} {len(v['M'])}/{len(v['F'])} rows" for k, v in tables.items()))


if __name__ == "__main__":
    here = os.path.dirname(os.path.abspath(__file__))
    main(sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else os.path.join(here, "..", "clinical", "growth-who.json"))
