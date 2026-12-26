#!/usr/bin/env bash
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
# ui-tester VERIFY51-B runner (episodes 1.9.9, roles v13, bundle 5c6d79e71f71).
# usage: tests/e2e/tools/verify51b_run.sh 390 360          specs/${V51_SPEC:-verify51b-new}.spec.ts (V47_ONLY="S P C R T L D M", V47_LOGIN)
#        tests/e2e/tools/verify51b_run.sh rg:<lane>:<login,login>   persona-gates + persona-matrix for those logins, E2E_RUN=ut-verify51b-rg-<lane>
set -u
R="$(cd "$(dirname "$0")/../../.." && pwd)"
export E2E_RUN=${E2E_RUN:-ut-verify51b}
export E2E_PREFIX=${E2E_PREFIX:-Zzgb}   # own family name; SWEEP_ALL is never passed on: only this run's own patients are voided
IMG=mcr.microsoft.com/playwright:v1.49.1-jammy
for s in "$@"; do
  case $s in
    rg:*) lane=$(echo "$s" | cut -d: -f2); L=$(echo "$s" | cut -d: -f3); run="ut-verify51b-rg-$lane"
      mkdir -p "$R/tests/e2e/artifacts/$run/results"
      docker run --rm --name "ut-verify51b-rg-$lane" --network host --user 1000:1000 -e HOME=/tmp -e TZ=UTC -e E2E_RUN="$run" -e SWEEP_OWN_ONLY=1 -e E2E_PREFIX="$E2E_PREFIX" -e V27_COSIGN_LIVE=1 \
        -e V21_LOGINS="$L" -e V22_LOGINS="$L" -e V24_ONLY_IDS="${V24_ONLY_IDS:-}" -v "$R:$R" -w "$R/tests/e2e" "$IMG" npx playwright test specs/persona-gates.spec.ts specs/persona-matrix.spec.ts \
        --project=phone-390x844-light --grep "${RG_GREP:-@(gate|framing|matrix|policy|axe|ordertypes|ack|assist) }" --output "artifacts/$run/pw" --reporter=line > "$R/tests/e2e/artifacts/$run/run.log" 2>&1
      echo "$run exit $? $(date -u +%H:%M:%SZ)"; continue ;;
    390) VP=390x844 TH=light PR=phone-390x844-light ;;
    360) VP=360x800 TH=dark PR=phone-360x800-dark ;;
    *) echo "unknown $s"; exit 2 ;;
  esac
  OUT="$R/tests/e2e/artifacts/$E2E_RUN"; mkdir -p "$OUT/results"
  n="${V51_SPEC:-verify51b-new}-$s$(echo "${V47_ONLY:-}" | tr -c 'A-Za-z0-9\n' '-')${V47_SFX:-}"
  docker run --rm --name "ut-verify51b-$n" --network host --user 1000:1000 -e HOME=/tmp -e TZ=UTC -e E2E_RUN="$E2E_RUN" -e SWEEP_OWN_ONLY=1 -e E2E_PREFIX="$E2E_PREFIX" -e V47_UTAG="${V47_UTAG:-w$s}" -e V47_TAG="${V47_TAG:-$([ "$s" = 390 ] && echo w390 || echo w360)}" \
    -e V47_ONLY="${V47_ONLY:-}" -e V47_LOGIN="${V47_LOGIN:-}" -e V49_FLOWS="${V49_FLOWS:-}" ${V49_WAYS:+-e V49_WAYS="$V49_WAYS"} -e V33_VP=$VP -e V33_THEME=$TH -v "$R:$R" -w "$R/tests/e2e" "$IMG" \
    npx playwright test specs/${V51_SPEC:-verify51b-new}.spec.ts --project=$PR --output "artifacts/$E2E_RUN/pw-$n" --reporter=line > "$OUT/$n.log" 2>&1
  echo "$n exit $? $(date -u +%H:%M:%SZ)" | tee -a "$OUT/steps.log"
done
