#!/usr/bin/env bash
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
# ui-tester VERIFY50-A runner. usage: V48_MODES="held" V48_GROUPS="chart" tests/e2e/tools/verify50a_run.sh 390 360   (SPEC=verify50a-new, GREP=..., NAME=...)
set -u
R="$(cd "$(dirname "$0")/../../.." && pwd)"
export E2E_RUN=${E2E_RUN:-ut-verify50a}
OUT="$R/tests/e2e/artifacts/$E2E_RUN"
for s in "$@"; do
  case $s in 390) VP=390x844 TH=light PR=phone-390x844-light ;; 360) VP=360x800 TH=dark PR=phone-360x800-dark ;; *) echo "unknown $s"; exit 2 ;; esac
  n="v50-$s-${NAME:-$(echo "${V48_MODES:-all}-${V48_GROUPS:-all}" | tr -c 'A-Za-z0-9\n' '_')}"
  docker run --rm --name "ut-verify50a-$n" --network host --user 1000:1000 -e HOME=/tmp -e TZ=UTC -e E2E_RUN="$E2E_RUN" -e SWEEP_OWN_ONLY=1 -e E2E_PREFIX="${E2E_PREFIX:-Zzfa}" -e V47_TAG="${V47_TAG:-$([ $s = 390 ] && echo q390 || echo s360)}" \
    -e V48_MODES="${V48_MODES:-}" -e V48_GROUPS="${V48_GROUPS:-}" -e V49_FATE="${V49_FATE:-}" -e V48_AGAIN="${V48_AGAIN:-}" -e V47_ONLY="${V47_ONLY:-}" -e V48_PARTS="${V48_PARTS:-}" -e V48_FLOWS="${V48_FLOWS:-}" -e V33_VP=$VP -e V33_THEME=$TH -e V28_VP=$VP -e V28_THEME=$TH -v "$R:$R" -w "$R/tests/e2e" mcr.microsoft.com/playwright:v1.49.1-jammy \
    npx playwright test "specs/${SPEC:-verify50a-new}.spec.ts" ${GREP:+-g "$GREP"} --workers=1 --project=$PR --output "artifacts/$E2E_RUN/pw-$n" --reporter=line > "$OUT/$n.log" 2>&1
  echo "$n exit $? $(date -u +%H:%M:%SZ)" | tee -a "$OUT/steps.log"
done
