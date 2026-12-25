#!/usr/bin/env bash
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
# ui-tester VERIFY43 runner (episodes 1.9.2, roles v13, bundle a05eec76249b). E2E_RUN=ut-verify43 for every step; each step (lane) has
# its own --output dir artifacts/ut-verify43/pw-<step>.
# usage: tests/e2e/tools/verify43_run.sh <step> [<step> ...]
#   new390 | new360        specs/verify43-new.spec.ts (cycle 8 lanes A V S T O P C B), V43_TAG (verify43_data.py setup <tag>), V43_ONLY
#   cred390 | cred360      specs/verify43-cred.spec.ts (VERIFY42 credentialing journey as V43_LOGIN, default login-credentialer), V40_TAG
#   mx390:<grep> | mx360:<grep>   specs/persona-matrix.spec.ts (8 logins incl. login-credentialer), V43_P = Request stop probe patient
#   anything else          tests/e2e/tools/verify42_run.sh with E2E_RUN=ut-verify43 (taps390, v36r390, b390, n390, bx390:<t>, ...)
set -u
R="$(cd "$(dirname "$0")/../../.." && pwd)"
export E2E_RUN=${E2E_RUN:-ut-verify43}
OUT="$R/tests/e2e/artifacts/$E2E_RUN"
mkdir -p "$OUT"
IMG=mcr.microsoft.com/playwright:v1.49.1-jammy
run() { # <step> <log name> <envs...> -- <playwright args>
  local step=$1 name=$2; shift 2
  local envs=()
  while [ "$1" != "--" ]; do envs+=(-e "$1"); shift; done
  shift
  echo "== $step $(date -u +%H:%M:%SZ)" | tee -a "$OUT/steps.log"
  docker run --rm --name "ut-verify43-$name" --network host --user 1000:1000 -e HOME=/tmp -e TZ=UTC -e E2E_RUN="$E2E_RUN" "${envs[@]}" \
    -v "$R:$R" -w "$R/tests/e2e" "$IMG" npx playwright test "$@" --output "artifacts/$E2E_RUN/pw-$name" --reporter=line > "$OUT/$name.log" 2>&1
  echo "   exit $? $(grep -E '^\s+[0-9]+ (passed|failed|skipped|flaky)' "$OUT/$name.log" | tr -s ' ' | tr '\n' ' ')" | tee -a "$OUT/steps.log"
}
for s in "$@"; do
  case $s in
    new390) run "$s" "$s" V43_ONLY="${V43_ONLY:-}" V43_TAG="${V43_TAG:-a390}" -- specs/verify43-new.spec.ts --project=phone-390x844-light ;;
    new360) run "$s" "$s" V43_ONLY="${V43_ONLY:-}" V43_TAG="${V43_TAG:-b360}" V33_VP=360x800 V33_THEME=dark -- specs/verify43-new.spec.ts --project=phone-360x800-dark ;;
    cred390) run "$s" "$s" V43_LOGIN="${V43_LOGIN:-login-credentialer}" V40_TAG="${V40_TAG:-c390}" -- specs/verify43-cred.spec.ts --project=phone-390x844-light ;;
    cred360) run "$s" "$s" V43_LOGIN="${V43_LOGIN:-login-credentialer}" V40_TAG="${V40_TAG:-c360}" V33_VP=360x800 V33_THEME=dark -- specs/verify43-cred.spec.ts --project=phone-360x800-dark ;;
    mx390:*) g=${s#mx390:}; n="mx390-$(echo "$g" | tr -c 'a-z0-9' '-' | tr -s '-')"
      run "$s" "$n" X=1 V27_COSIGN_LIVE=1 V43_P="${V43_P:-}" V24_ONLY_IDS="${V24_ONLY_IDS:-}" -- specs/persona-matrix.spec.ts --project=phone-390x844-light --grep "$g" ;;
    mx360:*) g=${s#mx360:}; n="mx360-$(echo "$g" | tr -c 'a-z0-9' '-' | tr -s '-')"
      run "$s" "$n" V21_VP=360x800 V21_THEME=dark V27_COSIGN_LIVE=1 V43_P="${V43_P:-}" -- specs/persona-matrix.spec.ts --project=phone-360x800-dark --grep "$g" ;;
    *) E2E_RUN="$E2E_RUN" "$R/tests/e2e/tools/verify42_run.sh" "$s" ;;
  esac
done
