#!/usr/bin/env bash
# Append one run record to harness/metrics/runs.jsonl (input for the monthly orchestrator review).
# Usage: log-run.sh <agent> <task-id> <provider:cloud|local> <first_pass_gates:true|false> <retries> [human_edit_lines] [tokens] [note]
set -euo pipefail
[ $# -ge 5 ] || { sed -n 3p "$0"; exit 1; }
f="$(cd "$(dirname "$0")/../.." && pwd)/harness/metrics/runs.jsonl"
python3 -I - "$f" "$@" <<'PY'
import json, sys, datetime
f, agent, task, prov, fp, retries, *rest = sys.argv[1:]
rest += [None] * (3 - len(rest))
rec = {"ts": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"), "agent": agent, "task": task,
       "provider": prov, "first_pass_gates": fp == "true", "retries": int(retries),
       "human_edit_lines": int(rest[0]) if rest[0] else None, "tokens": int(rest[1]) if rest[1] else None, "note": rest[2]}
open(f, "a").write(json.dumps(rec) + "\n"); print("logged", task)
PY
