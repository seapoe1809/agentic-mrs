#!/usr/bin/env bash
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
# ui-tester VERIFY48-B runner (episodes 1.9.7, roles v13, bundle 690525a2822e).
# usage: tests/e2e/tools/verify48b_run.sh 390 360          specs/${V48_SPEC:-verify48b-new}.spec.ts (V47_ONLY="S P C R T L D M", V47_LOGIN)
#        tests/e2e/tools/verify48b_run.sh rg:<lane>:<login,login>   persona-gates + persona-matrix for those logins, E2E_RUN=ut-verify48b-rg-<lane>
set -u
R="$(cd "$(dirname "$0")/../../.." && pwd)"
export E2E_RUN=${E2E_RUN:-ut-verify48b}
IMG=mcr.microsoft.com/playwright:v1.49.1-jammy
for s in "$@"; do
  case $s in
    rg:*) lane=$(echo "$s" | cut -d: -f2); L=$(echo "$s" | cut -d: -f3); run="ut-verify48b-rg-$lane"
      mkdir -p "$R/tests/e2e/artifacts/$run/results"
      docker run --rm --name "ut-verify48b-rg-$lane" --network host --user 1000:1000 -e HOME=/tmp -e TZ=UTC -e E2E_RUN="$run" -e V27_COSIGN_LIVE=1 \
        -e V21_LOGINS="$L" -e V22_LOGINS="$L" -e V24_ONLY_IDS="${V24_ONLY_IDS:-}" -v "$R:$R" -w "$R/tests/e2e" "$IMG" npx playwright test specs/persona-gates.spec.ts specs/persona-matrix.spec.ts \
        --project=phone-390x844-light --grep "${RG_GREP:-@(gate|framing|matrix|policy|axe|ordertypes|ack|assist) }" --output "artifacts/$run/pw" --reporter=line > "$R/tests/e2e/artifacts/$run/run.log" 2>&1
      echo "$run exit $? $(date -u +%H:%M:%SZ)"; continue ;;
    390) VP=390x844 TH=light PR=phone-390x844-light ;;
    360) VP=360x800 TH=dark PR=phone-360x800-dark ;;
    *) echo "unknown $s"; exit 2 ;;
  esac
  OUT="$R/tests/e2e/artifacts/$E2E_RUN"; mkdir -p "$OUT/results"
  n="${V48_SPEC:-verify48b-new}-$s$(echo "${V47_ONLY:-}" | tr -c 'A-Za-z0-9\n' '-')${V47_SFX:-}"
  docker run --rm --name "ut-verify48b-$n" --network host --user 1000:1000 -e HOME=/tmp -e TZ=UTC -e E2E_RUN="$E2E_RUN" -e V47_TAG="${V47_TAG:-b$s}" \
    -e V47_ONLY="${V47_ONLY:-}" -e V47_LOGIN="${V47_LOGIN:-}" -e V33_VP=$VP -e V33_THEME=$TH -v "$R:$R" -w "$R/tests/e2e" "$IMG" \
    npx playwright test specs/${V48_SPEC:-verify48b-new}.spec.ts --project=$PR --output "artifacts/$E2E_RUN/pw-$n" --reporter=line > "$OUT/$n.log" 2>&1
  echo "$n exit $? $(date -u +%H:%M:%SZ)" | tee -a "$OUT/steps.log"
done
