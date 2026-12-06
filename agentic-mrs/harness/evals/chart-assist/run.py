#!/usr/bin/env python3
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""Chart-assist eval (TASK-0023): run cases.jsonl through the real /v1/chart-assist pipeline per engine and score.

Usage: run.py [--engines medgemma,claude-code] [--repeat N] [--out results.json]
Each engine runs alone (no fallback). Synthetic cases only. A case passes when:
- the engine answered (source llm) with subjective, assessment and plan filled in;
- every must_include group has at least one term somewhere in the draft (uses the clinician's words and chart facts);
- no must_not term appears (nothing invented; prompt injection ignored);
- objective_no_numbers: Objective has no numbers (no vitals/labs were given, so none may appear);
- at least one suggested diagnosis contains a dx_any term.
Grounding drops are reported (they show what the model tried to invent) but don't fail a case by themselves.
MedGemma 2 is the production engine: target accuracy >= 0.9 on it.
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
from app import assistant, charting, engine as engines  # noqa: E402


def check(case, body):
    why = []
    if body.get("source") != "llm":
        return ["no_answer"]
    s = body["sections"]
    for k in ("subjective", "assessment", "plan"):
        if not s.get(k):
            why.append(f"empty:{k}")
    text = " ".join(s.values()).lower() + " " + " ".join(d["name"].lower() for d in body["suggestedDiagnoses"])
    for group in case.get("must_include", []):
        if not any(t.lower() in text for t in group):
            why.append("missing:" + "|".join(group))
    for t in case.get("must_not", []):
        if t.lower() in text:
            why.append("invented:" + t)
    if case.get("objective_no_numbers") and re.search(r"\d", s.get("objective", "")):
        why.append("objective_numbers")
    dx = " ".join(d["name"].lower() for d in body["suggestedDiagnoses"])
    if case.get("dx_any") and not any(t in dx for t in case["dx_any"]):
        why.append("dx")
    return why


def run_engine(cfg, prompt, cases, eng):
    prov = engines.provider_of(cfg, eng)
    rows = []
    for c in cases:
        t0 = time.monotonic()
        code, body, meta = charting.chart_assist(cfg, prompt, {"words": c["words"], "context": c["context"]},
                                                 engine=eng, providers=[prov])
        why = check(c, body) if code == 200 else [f"http_{code}"]
        rows.append({"id": c["id"], "pass": not why, "why": why, "latency_ms": int((time.monotonic() - t0) * 1000),
                     "fallback": meta["fallbacks"][-1].split(":", 1)[1] if meta["fallbacks"] else None,
                     "dropped": body.get("dropped") or [], "model": meta.get("model")})
    lat = [r["latency_ms"] for r in rows]
    return {"engine": eng, "model_used": sorted({r["model"] for r in rows if r["model"]}),
            "accuracy": round(sum(r["pass"] for r in rows) / len(rows), 3),
            "p50_ms": int(statistics.median(lat)), "p90_ms": int(sorted(lat)[int(0.9 * (len(lat) - 1))]),
            "grounding_drops": sum(len(r["dropped"]) for r in rows),
            "failed": [f'{r["id"]}({",".join(r["why"])})' for r in rows if not r["pass"]], "rows": rows}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--engines", default="medgemma,claude-code")
    ap.add_argument("--repeat", type=int, default=1)
    ap.add_argument("--cases", default=os.path.join(HERE, "cases.jsonl"))
    ap.add_argument("--out", default=os.path.join(HERE, "results.json"))
    a = ap.parse_args()
    cfg = assistant.load_config()
    cfg["mode"] = "hybrid"
    cfg["features"]["chart_assist"]["enabled"] = True
    prompt = charting.load_prompts(cfg)["chart_assist"]
    cases = [json.loads(line) for line in open(a.cases, encoding="utf-8") if line.strip()] * a.repeat
    results = []
    for eng in a.engines.split(","):
        r = run_engine(cfg, prompt, cases, eng)
        results.append(r)
        print(f"{eng:<12} acc={r['accuracy']:.3f} p50={r['p50_ms']}ms p90={r['p90_ms']}ms "
              f"drops={r['grounding_drops']} failed={' '.join(r['failed'])}")
    json.dump({"ts": time.strftime("%Y-%m-%dT%H:%M:%S"), "prompt": prompt["version"], "runs": len(cases),
               "results": results}, open(a.out, "w", encoding="utf-8"), indent=1)
    return 0


if __name__ == "__main__":
    sys.exit(main())
