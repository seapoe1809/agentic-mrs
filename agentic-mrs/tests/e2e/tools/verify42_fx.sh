#!/usr/bin/env bash
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
# ui-tester VERIFY42 fixtures (synthetic "Ivo Zzvk..." patients / "-Forty" staff only), same tools as VERIFY40, run dir ut-verify42 (cred docs copied from ut-verify41).
# usage: tests/e2e/tools/verify41_fx.sh <set> [<set> ...]
#   taps <t>  verify32 setup + verify33 lis      p <t>  verify39 setup        n <t>  verify38 setup nw,np + nw + np
#   b <t>     verify36 setup (R37 / C37)          t <t>  verify36 setup (v36r)  k <t>  verify32 setup + verify33 setup + orders extra<t>
#   missed    verify36 missed20                   appt   verify36 appt         cred <t>  verify40 setup (docs once: cred-docs)
set -u
R="$(cd "$(dirname "$0")/../../.." && pwd)"
O="$R/tests/e2e/artifacts/${E2E_RUN:-ut-verify42}"
T="$R/tests/e2e/tools"
mkdir -p "$O"
cd /tmp
while [ $# -gt 0 ]; do
  s=$1; shift
  case $s in
    taps) t=$1; shift; python3 -I "$T/verify32_data.py" setup "$t" "$O" > "$O/fx-$t.txt" 2>&1; python3 -I "$T/verify33_data.py" lis "$t" "$O" >> "$O/fx-$t.txt" 2>&1 ;;
    p) t=$1; shift; python3 -I "$T/verify39_data.py" setup "$t" "$O" > "$O/fx-$t.txt" 2>&1 ;;
    n) t=$1; shift; { python3 -I "$T/verify38_data.py" setup "$t" "$O" nw,np; python3 -I "$T/verify38_data.py" nw "$t" "$O"; python3 -I "$T/verify38_data.py" np "$t" "$O"; } > "$O/fx-$t.txt" 2>&1 ;;
    b|t) t=$1; shift; python3 -I "$T/verify36_data.py" setup "$t" "$O" > "$O/fx-$t.txt" 2>&1 ;;
    k) t=$1; shift; { python3 -I "$T/verify32_data.py" setup "$t" "$O"; python3 -I "$T/verify33_data.py" setup "$t" "$O"; python3 -I "$T/verify33_data.py" orders "extra$t" "$O"; } > "$O/fx-$t.txt" 2>&1 ;;
    missed) python3 -I "$T/verify36_data.py" missed20 "$O" > "$O/fx-missed.txt" 2>&1 ;;
    appt) python3 -I "$T/verify36_data.py" appt "$O" > "$O/fx-appt.txt" 2>&1 ;;
    cred) t=$1; shift; [ -f "$O/cred-docs/truth.json" ] || python3 "$T/verify40_data.py" docs "$O" > "$O/fx-docs.txt" 2>&1; python3 -I "$T/verify40_data.py" setup "$t" "$O" > "$O/setup-$t.txt" 2>&1 ;;
    *) echo "unknown set $s"; exit 2 ;;
  esac
  echo "fx $s $(date -u +%H:%M:%SZ) exit $?" | tee -a "$O/fx.log"
done
