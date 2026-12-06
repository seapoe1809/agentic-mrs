#!/usr/bin/env bash
# Runs every gate. Exit codes: 0 pass, 78 skip, anything else fail. --prod adds production-only checks.
set -uo pipefail
cd "$(dirname "$0")"
prod=""; [ "${1:-}" = "--prod" ] && prod="--prod"
pass=0; skip=0; fail=0; failed=()
run() { local name=$1; shift; echo "── $name"; "$@"; local rc=$?
  case $rc in 0) pass=$((pass+1));; 78) skip=$((skip+1));; *) fail=$((fail+1)); failed+=("$name");; esac; }
run license-headers ./license-headers.sh
run phi-scan        ./phi-scan.sh
run sec-tags        ./sec-tags.sh $prod
run kb-check        ./kb-check.sh
for g in build unit schema-drift e2e a11y visual x12-validate; do run "$g" "./$g.sh"; done
echo "════ gates: $pass pass, $skip skip, $fail fail ${failed[*]:-}"
[ $fail -eq 0 ]
