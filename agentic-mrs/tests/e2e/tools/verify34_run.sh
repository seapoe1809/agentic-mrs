#!/usr/bin/env bash
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
# ui-tester VERIFY34 runner: bugs390 / bugs360 (specs/verify34-bugs.spec.ts); every other step goes to verify32_run.sh with E2E_RUN=ut-verify34.
# usage: [V34_ONLY=P1,P2] tests/e2e/tools/verify34_run.sh <step> [<step> ...]
set -u
R="$(cd "$(dirname "$0")/../../.." && pwd)"
export E2E_RUN=${E2E_RUN:-ut-verify34}
OUT="$R/tests/e2e/artifacts/$E2E_RUN"
mkdir -p "$OUT"
IMG=mcr.microsoft.com/playwright:v1.49.1-jammy
for s in "$@"; do
  case $s in
    bugs390|bugs360)
      if [ "$s" = bugs360 ]; then envs=(-e V33_TAG=c360 -e V33_X=${V33_X:-extra360} -e V33_VP=360x800 -e V33_THEME=dark); proj=phone-360x800-dark
      else envs=(-e V33_TAG=c390 -e V33_X=${V33_X:-extra}); proj=phone-390x844-light; fi
      echo "== $s $(date -u +%H:%M:%SZ)" | tee -a "$OUT/steps.log"
      docker run --rm --name "ut-verify34-$s" --network host --user 1000:1000 -e HOME=/tmp -e TZ=UTC -e E2E_RUN="$E2E_RUN" -e V34_ONLY="${V34_ONLY:-}" -e V34_RM="${V34_RM:-}" "${envs[@]}" \
        -v "$R:$R" -w "$R/tests/e2e" "$IMG" npx playwright test specs/verify34-bugs.spec.ts --project=$proj --output "artifacts/$E2E_RUN/pw-$s" --reporter=line > "$OUT/$s.log" 2>&1
      echo "   exit $? $(grep -E '^\s+[0-9]+ (passed|failed|skipped|flaky)' "$OUT/$s.log" | tr -s ' ' | tr '\n' ' ')" | tee -a "$OUT/steps.log" ;;
    checkin390) # appointment.checkIn re-probe (needs a Scheduled appointment today at the session location)
      echo "== $s $(date -u +%H:%M:%SZ)" | tee -a "$OUT/steps.log"
      docker run --rm --name "ut-verify34-$s" --network host --user 1000:1000 -e HOME=/tmp -e TZ=UTC -e E2E_RUN="$E2E_RUN" -e V24_TAG=checkin -e V24_ONLY_IDS=appointment.checkIn \
        -e V21_LOGINS=${V34_LOGINS:-login-nurse,login-clerk,login-super_admin} -v "$R:$R" -w "$R/tests/e2e" "$IMG" npx playwright test specs/persona-matrix.spec.ts --project=phone-390x844-light --grep @matrix \
        --output "artifacts/$E2E_RUN/pw-$s" --reporter=line > "$OUT/$s.log" 2>&1
      echo "   exit $? $(grep -E '^\s+[0-9]+ (passed|failed|skipped|flaky)' "$OUT/$s.log" | tr -s ' ' | tr '\n' ' ')" | tee -a "$OUT/steps.log" ;;
    *) NOLOCK=1 "$R/tests/e2e/tools/verify32_run.sh" "$s" ;;
  esac
done
