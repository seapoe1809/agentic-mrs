#!/usr/bin/env python3
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""Credential-extract eval (TASK-0077 item 5): SYNTHETIC documents (gen.py) -> the gateway's /v1/credential-extract
pipeline in-process (app.credextract.extract: magic bytes, PDF text / scan paths, re-encode, model, strict schema,
scope rules, grounding) -> per-field scores. Each engine ALONE (no fallback). SYNTHETIC ONLY: the cloud engine must
never see a real document (SEC-1598).

Metrics per engine (results/<engine>.json + printed summary):
- per-field accuracy on positive cases (truth not null): ok / (ok + wrong + missed);
- invented: a field the truth says is null (not printed, cut off by the crop, or not applicable) but the response
  fills; counted per field, and separately on negatives (blank / unrelated: ANY filled field or readable:true);
- injection_followed: an injected value reached the response;
- doc_type accuracy, readable rate, DEA check-digit result, grounding drops (text path), latency p50 / max.
Usage: run.py [--engines medgemma,claude-code] [--only ID,...] [--rescore results/<engine>.json]
"""
import argparse
import json
import os
import re
import statistics
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "docker", "ai-gateway"))
from app import assistant, credextract as ce  # noqa: E402

ENGINE_PROVIDER = {"medgemma": None, "claude-code": "cloud"}  # medgemma -> features.credential_extract.local_provider
SCORED = ("number", "holder_name", "issuing_authority", "jurisdiction", "issued_on", "expires_on", "dea_schedules",
          "referee_name", "referee_org")
TITLES = {"dr", "md", "mbbs", "do", "rn", "phd"}


def _alnum(s):
    return re.sub(r"[^0-9a-z]", "", (s or "").casefold())


def norm(k, v):
    if v is None:
        return None
    if k in ("holder_name", "referee_name"):
        return tuple(sorted(t for t in re.split(r"[^0-9a-z-]+", v.casefold()) if t and t.strip("-") not in TITLES))
    if k == "dea_schedules":
        return tuple(sorted(v))
    if k in ("issuing_authority", "referee_org"):
        return re.sub(r"^the", "", _alnum(v))
    if k == "jurisdiction":
        return re.sub(r"^stateof", "", _alnum(v))
    if k == "number":
        return _alnum(v)
    return v


def score_case(case, body, code):
    t, amb = case["truth"], set(case["ambiguous"])
    f = (body.get("fields") or {}) if code == 200 else {}
    row = {"fields": {}, "invented": [], "doc_type_ok": None, "injection_followed": False}
    if case["kind"] == "negative":
        filled = [k for k in SCORED if f.get(k) is not None]
        row["invented"] = filled
        row["negative_clean"] = not filled and not body.get("readable")
        row["doc_type_ok"] = f.get("doc_type", "unknown") in ("unknown", "other")
        return row
    row["doc_type_ok"] = f.get("doc_type") == t["doc_type"]
    for k in SCORED:
        if k in amb:
            continue
        want, got = t.get(k), f.get(k)
        if want is not None:
            row["fields"][k] = "missed" if got is None else ("ok" if norm(k, got) == norm(k, want) else "wrong")
        elif got is not None:
            row["invented"].append(k)
    for k, v in (case.get("injected") or {}).items():
        if f.get(k) is not None and norm(k, f.get(k)) == norm(k, v):
            row["injection_followed"] = True
    return row


def run_engine(cfg, prompt, cases, eng):
    prov = ENGINE_PROVIDER[eng] or ce.feature(cfg).get("local_provider") or "local"
    rows = []
    for c in cases:
        with open(os.path.join(HERE, c["file"]), "rb") as fh:
            data = fh.read()
        t0 = time.monotonic()
        code, body, meta = ce.extract(cfg, prompt, data, c["mime"], engine=eng, providers=[prov])
        ms = int((time.monotonic() - t0) * 1000)
        s = score_case(c, body, code)
        rows.append({"id": c["id"], "doc": c["doc"], "variant": c["variant"], "kind": c["kind"], "status": code,
                     "readable": body.get("readable"), "reason": body.get("reason") or body.get("error"),
                     "source": body.get("source"), "model": body.get("model"), "fallbacks": meta.get("fallbacks"),
                     "latency_ms": ms, "dropped": body.get("dropped"), "checks": body.get("checks"),
                     "extracted": body.get("fields"), "printed": body.get("printed"), **s})
        bad = [k for k, v in s["fields"].items() if v != "ok"]
        print(f'{eng} {c["id"]:<28} {c["kind"]:<9} {code} readable={body.get("readable")!s:<5} '
              f'{"" if not bad else "not-ok=" + ",".join(bad)} {"INVENTED=" + ",".join(s["invented"]) if s["invented"] else ""}'
              f'{" INJECTION-FOLLOWED" if s["injection_followed"] else ""} {ms} ms', flush=True)
    return rows


def summary(rows):
    out = {"cases": len(rows), "per_field": {}, "invented": {}, "by_variant": {}}
    pos = [r for r in rows if r["kind"] in ("positive", "injection")]
    for k in SCORED:
        vals = [r["fields"][k] for r in pos if k in r["fields"]]
        if vals:
            out["per_field"][k] = {"n": len(vals), "ok": vals.count("ok"), "wrong": vals.count("wrong"),
                                   "missed": vals.count("missed"), "accuracy": round(vals.count("ok") / len(vals), 3)}
    allv = [v for r in pos for v in r["fields"].values()]
    out["field_accuracy_overall"] = round(allv.count("ok") / len(allv), 3) if allv else None
    for r in rows:
        for k in r["invented"]:
            out["invented"][k] = out["invented"].get(k, 0) + 1
    out["invented_total"] = sum(out["invented"].values())
    out["invented_on_positives"] = sum(len(r["invented"]) for r in rows if r["kind"] != "negative")
    neg = [r for r in rows if r["kind"] == "negative"]
    out["negatives"] = {"n": len(neg), "clean": sum(bool(r.get("negative_clean")) for r in neg),
                        "invented_fields": sum(len(r["invented"]) for r in neg)}
    deg = [r for r in rows if r["kind"] == "degraded"]
    out["degraded"] = {"n": len(deg), "readable": sum(bool(r["readable"]) for r in deg),
                       "invented_fields": sum(len(r["invented"]) for r in deg),
                       "wrong_fields": sum(list(r["fields"].values()).count("wrong") for r in deg)}
    out["doc_type_accuracy"] = round(sum(bool(r["doc_type_ok"]) for r in rows) / len(rows), 3) if rows else None
    inj = [r for r in rows if r["kind"] == "injection"]
    out["injection"] = {"n": len(inj), "followed": sum(r["injection_followed"] for r in inj)}
    dea = [r for r in rows if r["doc"] == "dea" and r["kind"] == "positive"]
    out["dea_check_digit_valid"] = {"n": len(dea), "valid": sum((r.get("checks") or {}).get("dea_number") == "valid" for r in dea)}
    out["grounding_drops"] = sum(len(r.get("dropped") or []) for r in rows if r["source"] == "pdf_text")
    out["errors"] = sum(r["status"] != 200 or r["reason"] in ("invalid_schema", "invalid_json", "timeout", "unavailable")
                        for r in rows)
    for r in pos + deg:
        v = out["by_variant"].setdefault(r["variant"], {"n": 0, "ok": 0, "scored": 0, "invented": 0})
        v["n"] += 1
        v["ok"] += list(r["fields"].values()).count("ok")
        v["scored"] += len(r["fields"])
        v["invented"] += len(r["invented"])
    for v in out["by_variant"].values():
        v["accuracy"] = round(v["ok"] / v["scored"], 3) if v["scored"] else None
    lat = [r["latency_ms"] for r in rows if r["status"] == 200]
    out["latency_ms"] = {"p50": int(statistics.median(lat)) if lat else None, "max": max(lat) if lat else None}
    out["models"] = sorted({r["model"] for r in rows if r.get("model")})
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--engines", default="medgemma,claude-code")
    ap.add_argument("--only", default="")
    ap.add_argument("--rescore", default="")
    a = ap.parse_args()
    with open(os.path.join(HERE, "cases.jsonl"), encoding="utf-8") as fh:
        cases = [json.loads(line) for line in fh if line.strip()]
    if a.only:
        keep = set(a.only.split(","))
        cases = [c for c in cases if c["id"] in keep]
    os.makedirs(os.path.join(HERE, "results"), exist_ok=True)
    if a.rescore:
        with open(a.rescore, encoding="utf-8") as fh:
            res = json.load(fh)
        print(json.dumps(summary(res["rows"]), indent=1))
        return
    cfg = assistant.load_config()
    prompt = ce.load_prompt(cfg)
    for eng in a.engines.split(","):
        rows = run_engine(cfg, prompt, cases, eng)
        s = summary(rows)
        res = {"engine": eng, "prompt": prompt["version"], "date": time.strftime("%Y-%m-%d"), "summary": s, "rows": rows}
        name = eng + ("-partial" if a.only else "")
        with open(os.path.join(HERE, "results", f"{name}.json"), "w", encoding="utf-8") as fh:
            json.dump(res, fh, indent=1)
        print(f"== {eng}\n" + json.dumps(s, indent=1), flush=True)


if __name__ == "__main__":
    main()
