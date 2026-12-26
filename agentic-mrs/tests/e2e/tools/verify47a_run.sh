#!/usr/bin/env bash
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
# ui-tester VERIFY47-A runner: specs/verify47a-new.spec.ts. usage: tests/e2e/tools/verify47a_run.sh 390 360   (V47_ONLY="A B S K D M U R G T X")
set -u
R="$(cd "$(dirname "$0")/../../.." && pwd)"
export E2E_RUN=${E2E_RUN:-ut-verify47a}
OUT="$R/tests/e2e/artifacts/$E2E_RUN"
for s in "$@"; do
  case $s in 390) VP=390x844 TH=light PR=phone-390x844-light ;; 360) VP=360x800 TH=dark PR=phone-360x800-dark ;; *) echo "unknown $s"; exit 2 ;; esac
  n="new$s$(echo "${V47_ONLY:-}" | tr -c 'A-Za-z0-9\n' '-')"
  docker run --rm --name "ut-verify47a-$n" --network host --user 1000:1000 -e HOME=/tmp -e TZ=UTC -e E2E_RUN="$E2E_RUN" -e V47_TAG="${V47_TAG:-k$s}" \
    -e V47_ONLY="${V47_ONLY:-}" -e V47_BONLY="${V47_BONLY:-}" -e V47_STOPUI="${V47_STOPUI:-}" -e V33_VP=$VP -e V33_THEME=$TH -v "$R:$R" -w "$R/tests/e2e" mcr.microsoft.com/playwright:v1.49.1-jammy \
    npx playwright test specs/verify47a-new.spec.ts --project=$PR --output "artifacts/$E2E_RUN/pw-$n" --reporter=line > "$OUT/$n.log" 2>&1
  echo "$n exit $? $(date -u +%H:%M:%SZ)" | tee -a "$OUT/steps.log"
done
