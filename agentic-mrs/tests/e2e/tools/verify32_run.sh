#!/usr/bin/env bash
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
# ui-tester VERIFY32 runner (TASK-0074 MAR + BUG-0330 Mark done + regression; copy of verify31_run.sh): one Playwright step at a time, each under the frontend lock, log per step.
# usage: [NOLOCK=1] tests/e2e/tools/verify31_run.sh <step> [<step> ...]   (NOLOCK=1: parallel lane, no flock)
#   steps (VERIFY31): c390 c360 (consults) supquick (supervisor A+G: midlevel sign-in, other logins) + the VERIFY30 steps:
#   steps: f2390 f2360 (two-context BUG-0311 re-test) supF390 supF360 (@v30sup, set V30_ONLY) sup390 sup360 banner390 banner360 admit390 admit360 cosign390 cosign360 ack390 ack360 matrix390 matrix360 gates writes390 writes360 up80 up443 nav80 nav443 tap cls loadorder journey
set -u
R="$(cd "$(dirname "$0")/../../.." && pwd)"
RUN=${E2E_RUN:-ut-verify32}
OUT="$R/tests/e2e/artifacts/$RUN"
mkdir -p "$OUT"
IMG=mcr.microsoft.com/playwright:v1.49.1-jammy

pw() { # <step> <env...> -- <playwright args>
  local step=$1; shift
  local envs=()
  while [ "$1" != "--" ]; do envs+=(-e "$1"); shift; done
  shift
  echo "== $step $(date -u +%H:%M:%SZ)" | tee -a "$OUT/steps.log"
  local lock=(flock /tmp/agenticmrs-frontend.lock)
  [ "${NOLOCK:-0}" = 1 ] && lock=()  # a second lane of the same run while lane 1 holds the lock
  "${lock[@]}" docker run --rm --name "ut-verify32-$step" --network host --user 1000:1000 -e HOME=/tmp -e TZ=UTC \
    -e E2E_RUN="$RUN" -e V27_COSIGN_LIVE=1 -e V30_ONLY="${V30_ONLY:-}" -e V31_ONLY="${V31_ONLY:-}" -e V32_ONLY="${V32_ONLY:-}" -e V32_P="${V32_P:-}" -e V25_LOGINS="${V25_LOGINS:-}" "${envs[@]}" -v "$R:$R" -w "$R/tests/e2e" "$IMG" \
    npx playwright test ${V33_GREP:+--grep "$V33_GREP"} "$@" --output "artifacts/$RUN/pw-$step" --reporter=line > "$OUT/$step.log" 2>&1
  echo "   exit $? $(grep -E '^\s+[0-9]+ (passed|failed|skipped|flaky)' "$OUT/$step.log" | tr -s ' ' | tr '\n' ' ')" | tee -a "$OUT/steps.log"
}

for s in "$@"; do
  case $s in
    probes*|taps*|states*|paeds*|stale*|orders*) # VERIFY33: <spec><390|360>
      f=${s%390}; f=${f%360}
      if [ "$f" = "${s%360}" ] && [ "$f" != "$s" ]; then pw $s V33_X="${V33_X:-extra}" V33_TAG="${V33_T360:-c360}" V33_WHERE=both V33_O="${V33_O360:-c360}" V33_J="${V33_J360:-c360}" V33_VP=360x800 V33_THEME=dark -- specs/verify33-$f.spec.ts --project=phone-360x800-dark
      else pw $s V33_X="${V33_X:-extra}" V33_TAG="${V33_T390:-c390}" V33_WHERE=both V33_O="${V33_O390:-c390}" V33_J="${V33_J390:-c390}" -- specs/verify33-$f.spec.ts --project=phone-390x844-light; fi ;;
    mar390) pw $s V32_TAG="${V32_TAG390:-c390}" -- specs/verify32-mar.spec.ts --project=phone-390x844-light ;;
    mar360) pw $s V32_TAG="${V32_TAG360:-c360}" V32_VP=360x800 V32_THEME=dark -- specs/verify32-mar.spec.ts --project=phone-360x800-dark ;;
    matrixre) pw $s V24_TAG=reprobe V24_ONLY_IDS=medicine.review,order.again,medicine.changeDose,medicine.stop,medicine.add,medicine.administer -- specs/persona-matrix.spec.ts --project=phone-390x844-light --grep @matrix ;;
    writesadd) pw $s V25_LOGINS=login-doctor,login-nurse V25_ONLY=medicine.add -- specs/writes.spec.ts --project=phone-390x844-light --grep @writes ;;
    writes3n) pw $s V25_LOGINS=login-doctor,login-nurse,login-pharmacist -- specs/writes.spec.ts --project=phone-390x844-light --grep @writes ;;
    c390) pw $s X=1 -- specs/verify31-consults.spec.ts --project=phone-390x844-light ;;
    c360) pw $s V31_VP=360x800 V31_THEME=dark -- specs/verify31-consults.spec.ts --project=phone-360x800-dark ;;
    writes3) pw $s V25_LOGINS=login-doctor,login-pharmacist,login-midlevel -- specs/writes.spec.ts --project=phone-390x844-light --grep @writes ;;
    supquick) pw $s V30_ONLY=A,G -- specs/verify30-supervisor.spec.ts --project=phone-390x844-light --grep @v30sup ;;
    sup390) pw $s X=1 -- specs/verify30-supervisor.spec.ts --project=phone-390x844-light ;;
    sup360) pw $s V30_VP=360x800 V30_THEME=dark -- specs/verify30-supervisor.spec.ts --project=phone-360x800-dark ;;
    f2390) pw $s X=1 -- specs/verify30-supervisor.spec.ts --project=phone-390x844-light --grep @v30f2 ;;
    f2360) pw $s V30_VP=360x800 V30_THEME=dark -- specs/verify30-supervisor.spec.ts --project=phone-360x800-dark --grep @v30f2 ;;
    supF390) pw $s X=1 -- specs/verify30-supervisor.spec.ts --project=phone-390x844-light --grep @v30sup ;;
    supF360) pw $s V30_VP=360x800 V30_THEME=dark -- specs/verify30-supervisor.spec.ts --project=phone-360x800-dark --grep @v30sup ;;
    axe360) pw $s V21_VP=360x800 V21_THEME=dark -- specs/persona-matrix.spec.ts --project=phone-360x800-dark --grep @axe ;;
    supset) pw $s V30_SUP=doctor -- specs/verify30-supervisor.spec.ts --project=phone-390x844-light --grep @v30setsup ;;
    supclear) pw $s V30_SUP=clear -- specs/verify30-supervisor.spec.ts --project=phone-390x844-light --grep @v30setsup ;;
    writesml) pw $s V25_LOGINS=login-midlevel,login-doctor -- specs/writes.spec.ts --project=phone-390x844-light --grep @writes ;;
    cosignshort) pw $s V28_ONLY=A,B -- specs/cosign.spec.ts --project=phone-390x844-light ;;
    ack1) pw $s V28_LOGINS=login-nurse -- specs/order-ack.spec.ts --project=phone-390x844-light ;;
    banner390) pw $s X=1 -- specs/verify29-banner.spec.ts --project=phone-390x844-light ;;
    banner360) pw $s V29_VP=360x800 V29_THEME=dark -- specs/verify29-banner.spec.ts --project=phone-360x800-dark ;;
    admit390) pw $s V25_LOGINS=login-doctor,login-clerk V25_ONLY=ward.admit -- specs/writes.spec.ts --project=phone-390x844-light --grep @writes ;;
    admit360) pw $s V25_LOGINS=login-doctor,login-clerk V25_ONLY=ward.admit V26_VP=360x800 V26_THEME=dark -- specs/writes.spec.ts --project=phone-360x800-dark --grep @writes ;;
    cosign390) pw $s X=1 -- specs/cosign.spec.ts --project=phone-390x844-light ;;
    cosign360) pw $s V28_VP=360x800 V28_THEME=dark -- specs/cosign.spec.ts --project=phone-360x800-dark ;;
    ack390) pw $s X=1 -- specs/order-ack.spec.ts --project=phone-390x844-light ;;
    ack360) pw $s V28_VP=360x800 V28_THEME=dark -- specs/order-ack.spec.ts --project=phone-360x800-dark ;;
    matrix390) pw $s X=1 -- specs/persona-matrix.spec.ts --project=phone-390x844-light ;;
    matrix360) pw $s V21_VP=360x800 V21_THEME=dark -- specs/persona-matrix.spec.ts --project=phone-360x800-dark --grep "@matrix|@ack|@axe|@ordertypes" ;;
    gates) pw $s X=1 -- specs/persona-gates.spec.ts --project=phone-390x844-light ;;
    writes390) pw $s X=1 -- specs/writes.spec.ts --project=phone-390x844-light ;;
    writes360) pw $s V26_VP=360x800 V26_THEME=dark -- specs/writes.spec.ts --project=phone-360x800-dark --grep "@writes|@routes|@didntload|@noorder" ;;
    up80) pw $s X=1 -- specs/uploads.spec.ts --project=phone-390x844-light ;;
    up443) pw $s AGENTICMRS_URL=https://localhost:8443/openmrs -- specs/uploads.spec.ts --project=phone-390x844-light ;;
    nav80) pw $s X=1 -- specs/perf-cls.spec.ts --project=phone-390x844-light --grep @v22nav ;;
    nav443) pw $s AGENTICMRS_URL=https://localhost:8443/openmrs -- specs/perf-cls.spec.ts --project=phone-390x844-light --grep @v22nav ;;
    tap) pw $s X=1 -- specs/perf-cls.spec.ts --project=phone-390x844-light --grep @v22tap ;;
    cls) pw $s X=1 -- specs/sheets-nav.spec.ts --project=phone-390x844-light --grep @v22cls ;;
    loadorder) pw $s X=1 -- specs/load-order.spec.ts --project=phone-390x844-light ;;
    journey) pw $s FV_OUT="$RUN/journey" FV_CONFIGS=390x844-light,430x932-light,360x800-dark -- specs/ui-tester-full-visit.spec.ts --project=phone-390x844-light ;;
    *) echo "unknown step $s" ;;
  esac
done
