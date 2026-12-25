#!/usr/bin/env bash
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
# ui-tester VERIFY38 runner (episodes 1.7.10, bundle 399877b39c3b). E2E_RUN=ut-verify38 for every step.
# usage: tests/e2e/tools/verify38_run.sh <step> [<step> ...]
#   n390 | n360            specs/verify38-bugs.spec.ts (BUG-0365 on the phone), V38_TAG (fixture tag after verify38_data.py nw + np)
#   g390 | g360            specs/verify37-bugs.spec.ts G / D with V37_GTAG (the gb / fq REST fixture tag; verify37_run.sh does not pass it)
#   anything else          tests/e2e/tools/verify37_run.sh with E2E_RUN=ut-verify38 (b390, b360, r390, r360, bx390:<t>, mx390:<grep>, ...)
set -u
R="$(cd "$(dirname "$0")/../../.." && pwd)"
export E2E_RUN=${E2E_RUN:-ut-verify38}
OUT="$R/tests/e2e/artifacts/$E2E_RUN"
mkdir -p "$OUT"
IMG=mcr.microsoft.com/playwright:v1.49.1-jammy
run() { # <step> <log name> <envs...> -- <playwright args>
  local step=$1 name=$2; shift 2
  local envs=()
  while [ "$1" != "--" ]; do envs+=(-e "$1"); shift; done
  shift
  echo "== $step $(date -u +%H:%M:%SZ)" | tee -a "$OUT/steps.log"
  docker run --rm --name "ut-verify38-$name" --network host --user 1000:1000 -e HOME=/tmp -e TZ=UTC -e E2E_RUN="$E2E_RUN" "${envs[@]}" \
    -v "$R:$R" -w "$R/tests/e2e" "$IMG" npx playwright test "$@" --output "artifacts/$E2E_RUN/pw-$name" --reporter=line > "$OUT/$name.log" 2>&1
  echo "   exit $? $(grep -E '^\s+[0-9]+ (passed|failed|skipped|flaky)' "$OUT/$name.log" | tr -s ' ' | tr '\n' ' ')" | tee -a "$OUT/steps.log"
}
for s in "$@"; do
  case $s in
    n390) run "$s" "$s" V38_TAG="${V38_TAG:-n1}" -- specs/verify38-bugs.spec.ts --project=phone-390x844-light ;;
    n360) run "$s" "$s" V38_TAG="${V38_TAG:-n360}" V33_VP=360x800 V33_THEME=dark -- specs/verify38-bugs.spec.ts --project=phone-360x800-dark ;;
    g390) run "$s" "$s" V37_ONLY="${V37_ONLY:-G,D}" V37_TAG="${V37_TAG:-v38a390}" V37_GTAG="${V37_GTAG:-r1}" -- specs/verify37-bugs.spec.ts --project=phone-390x844-light ;;
    g360) run "$s" "$s" V37_ONLY="${V37_ONLY:-G,D}" V37_TAG="${V37_TAG:-v38a360}" V37_GTAG="${V37_GTAG:-r1}" V33_VP=360x800 V33_THEME=dark -- specs/verify37-bugs.spec.ts --project=phone-360x800-dark ;;
    *) "$R/tests/e2e/tools/verify37_run.sh" "$s" ;;
  esac
done
