#!/usr/bin/env bash
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
# ui-tester VERIFY37 runner (episodes 1.7.9, bundle 399877b39c3b). E2E_RUN=ut-verify37 for every step.
# usage: tests/e2e/tools/verify37_run.sh <step> [<step> ...]
#   b390 | b360            specs/verify37-bugs.spec.ts (BUG-0364 on the phone), V37_TAG (fixture tag), V37_ONLY=R,C
#   anything else          tests/e2e/tools/verify36_run.sh with E2E_RUN=ut-verify37 (r390, r360, bx390:<t>, mx390:<grep>, mar390, ...)
set -u
R="$(cd "$(dirname "$0")/../../.." && pwd)"
export E2E_RUN=${E2E_RUN:-ut-verify37}
OUT="$R/tests/e2e/artifacts/$E2E_RUN"
mkdir -p "$OUT"
IMG=mcr.microsoft.com/playwright:v1.49.1-jammy
run() { # <step> <log name> <envs...> -- <playwright args>
  local step=$1 name=$2; shift 2
  local envs=()
  while [ "$1" != "--" ]; do envs+=(-e "$1"); shift; done
  shift
  echo "== $step $(date -u +%H:%M:%SZ)" | tee -a "$OUT/steps.log"
  docker run --rm --name "ut-verify37-$name" --network host --user 1000:1000 -e HOME=/tmp -e TZ=UTC -e E2E_RUN="$E2E_RUN" "${envs[@]}" \
    -v "$R:$R" -w "$R/tests/e2e" "$IMG" npx playwright test "$@" --output "artifacts/$E2E_RUN/pw-$name" --reporter=line > "$OUT/$name.log" 2>&1
  echo "   exit $? $(grep -E '^\s+[0-9]+ (passed|failed|skipped|flaky)' "$OUT/$name.log" | tr -s ' ' | tr '\n' ' ')" | tee -a "$OUT/steps.log"
}
for s in "$@"; do
  case $s in
    b390) run "$s" "$s" V37_ONLY="${V37_ONLY:-}" V37_BEFORE="${V37_BEFORE:-}" V37_TAG="${V37_TAG:-v37a390}" -- specs/verify37-bugs.spec.ts --project=phone-390x844-light ;;
    b360) run "$s" "$s" V37_ONLY="${V37_ONLY:-}" V37_BEFORE="${V37_BEFORE:-}" V37_TAG="${V37_TAG:-v37a360}" V33_VP=360x800 V33_THEME=dark -- specs/verify37-bugs.spec.ts --project=phone-360x800-dark ;;
    *) "$R/tests/e2e/tools/verify36_run.sh" "$s" ;;
  esac
done
