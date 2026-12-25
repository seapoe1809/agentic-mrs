#!/usr/bin/env bash
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
# ui-tester VERIFY39 runner (episodes 1.7.10, bundle 9d13b83a3c49). E2E_RUN=ut-verify39 for every step.
# usage: tests/e2e/tools/verify39_run.sh <step> [<step> ...]
#   p390 | p360            specs/verify39-bugs.spec.ts (BUG-0366 on the phone), V39_TAG (fixture tag after verify39_data.py setup)
#   anything else          tests/e2e/tools/verify38_run.sh with E2E_RUN=ut-verify39 (n390, g390, b390, r390, bx390:<t>, mx390:<grep>, ...)
set -u
R="$(cd "$(dirname "$0")/../../.." && pwd)"
export E2E_RUN=${E2E_RUN:-ut-verify39}
OUT="$R/tests/e2e/artifacts/$E2E_RUN"
mkdir -p "$OUT"
IMG=mcr.microsoft.com/playwright:v1.49.1-jammy
run() { # <step> <log name> <envs...> -- <playwright args>
  local step=$1 name=$2; shift 2
  local envs=()
  while [ "$1" != "--" ]; do envs+=(-e "$1"); shift; done
  shift
  echo "== $step $(date -u +%H:%M:%SZ)" | tee -a "$OUT/steps.log"
  docker run --rm --name "ut-verify39-$name" --network host --user 1000:1000 -e HOME=/tmp -e TZ=UTC -e E2E_RUN="$E2E_RUN" "${envs[@]}" \
    -v "$R:$R" -w "$R/tests/e2e" "$IMG" npx playwright test "$@" --output "artifacts/$E2E_RUN/pw-$name" --reporter=line > "$OUT/$name.log" 2>&1
  echo "   exit $? $(grep -E '^\s+[0-9]+ (passed|failed|skipped|flaky)' "$OUT/$name.log" | tr -s ' ' | tr '\n' ' ')" | tee -a "$OUT/steps.log"
}
for s in "$@"; do
  case $s in
    p390) run "$s" "$s" V39_TAG="${V39_TAG:-p390}" -- specs/verify39-bugs.spec.ts --project=phone-390x844-light ;;
    p360) run "$s" "$s" V39_TAG="${V39_TAG:-p360}" V33_VP=360x800 V33_THEME=dark -- specs/verify39-bugs.spec.ts --project=phone-360x800-dark ;;
    *) "$R/tests/e2e/tools/verify38_run.sh" "$s" ;;
  esac
done
