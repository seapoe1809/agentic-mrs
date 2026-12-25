#!/usr/bin/env bash
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
# ui-tester VERIFY42 runner (episodes 1.8.4, bundle 6e3baafcca57, roles v12, gateway auth_request pre-checks). E2E_RUN=ut-verify42 for every step; each step (lane) has
# its own --output dir artifacts/ut-verify42/pw-<step>.
# usage: tests/e2e/tools/verify42_run.sh <step> [<step> ...]
#   cred390 | cred360      specs/verify42-cred.spec.ts (TASK-0077 credentialing, super_admin), V40_TAG (after verify40_data.py setup <tag>)
#   gate390 | gate360      specs/verify40-gate.spec.ts (Settings row / routes / no credentialing request, every persona login)
#   taps390 | taps360      specs/verify40-taps.spec.ts (TASK-0074 tap budgets 2026-12-24), V33_TAG (verify32 fixtures-<tag> + lis-<tag>)
#   v36r390 | v36r360      specs/verify41-v36.spec.ts (VERIFY36 R, C, L, N with the tap-budget paths), V36_TAG (verify36_data.py setup <tag>)
#   new390 | new360        specs/verify42-new.spec.ts (1.8.4: revoke by retire / move + ai-gateway, revoked upload, messages for the rotated keys)
#   anything else          tests/e2e/tools/verify39_run.sh with E2E_RUN=ut-verify42 (p390, n390, r390, bx390:<t>, mx390:<grep>, ...)
set -u
R="$(cd "$(dirname "$0")/../../.." && pwd)"
export E2E_RUN=${E2E_RUN:-ut-verify42}
OUT="$R/tests/e2e/artifacts/$E2E_RUN"
mkdir -p "$OUT"
IMG=mcr.microsoft.com/playwright:v1.49.1-jammy
run() { # <step> <log name> <envs...> -- <playwright args>
  local step=$1 name=$2; shift 2
  local envs=()
  while [ "$1" != "--" ]; do envs+=(-e "$1"); shift; done
  shift
  echo "== $step $(date -u +%H:%M:%SZ)" | tee -a "$OUT/steps.log"
  docker run --rm --name "ut-verify42-$name" --network host --user 1000:1000 -e HOME=/tmp -e TZ=UTC -e E2E_RUN="$E2E_RUN" "${envs[@]}" \
    -v "$R:$R" -w "$R/tests/e2e" "$IMG" npx playwright test "$@" --output "artifacts/$E2E_RUN/pw-$name" --reporter=line > "$OUT/$name.log" 2>&1
  echo "   exit $? $(grep -E '^\s+[0-9]+ (passed|failed|skipped|flaky)' "$OUT/$name.log" | tr -s ' ' | tr '\n' ' ')" | tee -a "$OUT/steps.log"
}
for s in "$@"; do
  case $s in
    cred390) run "$s" "$s" V40_TAG="${V40_TAG:-c390}" -- specs/verify42-cred.spec.ts --project=phone-390x844-light ;;
    cred360) run "$s" "$s" V40_TAG="${V40_TAG:-c360}" V33_VP=360x800 V33_THEME=dark -- specs/verify42-cred.spec.ts --project=phone-360x800-dark ;;
    gate390) run "$s" "$s" V40_TAG="${V40_TAG:-c390}" -- specs/verify40-gate.spec.ts --project=phone-390x844-light ;;
    gate360) run "$s" "$s" V40_TAG="${V40_TAG:-c360}" V33_VP=360x800 V33_THEME=dark -- specs/verify40-gate.spec.ts --project=phone-360x800-dark ;;
    taps390) run "$s" "$s" V33_TAG="${V33_TAG:-j390}" -- specs/verify40-taps.spec.ts --project=phone-390x844-light ;;
    taps360) run "$s" "$s" V33_TAG="${V33_TAG:-j360}" V33_VP=360x800 V33_THEME=dark -- specs/verify40-taps.spec.ts --project=phone-360x800-dark ;;
    v36r390) run "$s" "$s" V36_ONLY="${V36_ONLY:-}" V36_TAG="${V36_TAG:-t390b}" V33_TAG=c390 -- specs/verify41-v36.spec.ts --project=phone-390x844-light ;;
    v36r360) run "$s" "$s" V36_ONLY="${V36_ONLY:-}" V36_TAG="${V36_TAG:-t360b}" V33_TAG=c360 V33_VP=360x800 V33_THEME=dark -- specs/verify41-v36.spec.ts --project=phone-360x800-dark ;;
    new390) run "$s" "$s" V42_ONLY="${V42_ONLY:-}" V42_UTAG="${V42_UTAG:-u390}" -- specs/verify42-new.spec.ts --project=phone-390x844-light ;;
    new360) run "$s" "$s" V42_ONLY="${V42_ONLY:-}" V42_UTAG="${V42_UTAG:-u360}" V33_VP=360x800 V33_THEME=dark -- specs/verify42-new.spec.ts --project=phone-360x800-dark ;;
    *) "$R/tests/e2e/tools/verify39_run.sh" "$s" ;;
  esac
done
