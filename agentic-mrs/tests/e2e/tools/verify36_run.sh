#!/usr/bin/env bash
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
# ui-tester VERIFY36 runner (episodes 1.7.8, bundle 399877b39c3b). E2E_RUN=ut-verify36 for every step.
# usage: tests/e2e/tools/verify36_run.sh <step> [<step> ...]
#   r390 | r360            specs/verify36-bugs.spec.ts (BUG-0361..0363 + BUG-0360 regression), V36_ONLY=R,C,L,N, V36_TAG (fixture tag, default t390 / t360)
#   mx390:<grep> | mx360:<grep>   persona-matrix split into parts that fit a 10 min foreground call, e.g. "mx390:@matrix login-nurse$"
#   anything else          tests/e2e/tools/verify34_run.sh (bugs390, bugs360, checkin390) or verify32_run.sh (mar390, taps390, ...)
set -u
R="$(cd "$(dirname "$0")/../../.." && pwd)"
export E2E_RUN=${E2E_RUN:-ut-verify36}
OUT="$R/tests/e2e/artifacts/$E2E_RUN"
mkdir -p "$OUT"
IMG=mcr.microsoft.com/playwright:v1.49.1-jammy
run() { # <step> <log name> <envs...> -- <playwright args>
  local step=$1 name=$2; shift 2
  local envs=()
  while [ "$1" != "--" ]; do envs+=(-e "$1"); shift; done
  shift
  echo "== $step $(date -u +%H:%M:%SZ)" | tee -a "$OUT/steps.log"
  docker run --rm --name "ut-verify36-$name" --network host --user 1000:1000 -e HOME=/tmp -e TZ=UTC -e E2E_RUN="$E2E_RUN" "${envs[@]}" \
    -v "$R:$R" -w "$R/tests/e2e" "$IMG" npx playwright test "$@" --output "artifacts/$E2E_RUN/pw-$name" --reporter=line > "$OUT/$name.log" 2>&1
  echo "   exit $? $(grep -E '^\s+[0-9]+ (passed|failed|skipped|flaky)' "$OUT/$name.log" | tr -s ' ' | tr '\n' ' ')" | tee -a "$OUT/steps.log"
}
for s in "$@"; do
  case $s in
    r390) run "$s" "$s" V36_ONLY="${V36_ONLY:-}" V36_TAG="${V36_TAG:-t390}" V33_TAG=c390 -- specs/verify36-bugs.spec.ts --project=phone-390x844-light ;;
    r360) run "$s" "$s" V36_ONLY="${V36_ONLY:-}" V36_TAG="${V36_TAG:-t360}" V33_TAG=c360 V33_VP=360x800 V33_THEME=dark -- specs/verify36-bugs.spec.ts --project=phone-360x800-dark ;;
    mx390:*) g=${s#mx390:}; n="mx390-$(echo "$g" | tr -c 'a-z0-9' '-' | tr -s '-')"
      run "$s" "$n" X=1 V27_COSIGN_LIVE=1 -- specs/persona-matrix.spec.ts --project=phone-390x844-light --grep "$g" ;;
    mx360:*) g=${s#mx360:}; n="mx360-$(echo "$g" | tr -c 'a-z0-9' '-' | tr -s '-')"
      run "$s" "$n" V21_VP=360x800 V21_THEME=dark V27_COSIGN_LIVE=1 -- specs/persona-matrix.spec.ts --project=phone-360x800-dark --grep "$g" ;;
    bx390:*) t=${s#bx390:}; run "$s" "bx390-$t" V33_TAG="$t" V33_X="extra$t" V34_ONLY="${V34_ONLY:-P1,P2,P3,P4,P5}" -- specs/verify34-bugs.spec.ts --project=phone-390x844-light ;;  # fresh tags: fixtures-<t>, v33-<t>, v33-extra<t>
    bx360:*) t=${s#bx360:}; run "$s" "bx360-$t" V33_TAG="$t" V33_X="extra$t" V33_VP=360x800 V33_THEME=dark V34_ONLY="${V34_ONLY:-P1,P2,P3,P4,P5}" -- specs/verify34-bugs.spec.ts --project=phone-360x800-dark ;;
    bugs*|checkin*) "$R/tests/e2e/tools/verify34_run.sh" "$s" ;;
    *) NOLOCK=1 "$R/tests/e2e/tools/verify32_run.sh" "$s" ;;
  esac
done
