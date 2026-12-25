#!/usr/bin/env bash
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
# README screenshots (docs/readme-draft/shots.yaml) -> docs/readme-draft/screenshots/<module>/<theme>-<id>.png.
# usage: tests/e2e/tools/readme_shots.sh <step> [<step> ...]
#   seed      make seed-workflow seed-scenarios seed-refresh seed-personas (shots.yaml setup_global; NOT kb-sync / gates)
#   yaml      shots.yaml -> artifacts/$E2E_RUN/shots.json
#   setup     tools/readme_shots_data.py setup (idempotent; READMESHOTS_PARTS="templates blocked ..." for a subset)
#   capture   specs/readme-shots.spec.ts in the Playwright container (READMESHOTS_ONLY / _THEMES / _UNBLOCK / _NAMING / _SEND_MESSAGE)
#   cleanup   tools/readme_shots_data.py cleanup (void / retire / withdraw everything setup made; never purges)
#   status    what setup made that is still live
#   report    summary of artifacts/$E2E_RUN/results/readme-shots.jsonl (last row per PNG)
#   all       yaml setup capture report cleanup  (full set; READMESHOTS_SEND_MESSAGE=1 by default)
#   dry       yaml + capture into artifacts/$E2E_RUN/dry (not docs/) of READMESHOTS_ONLY (default: login/01-sign-in, agenticmrs/light-01-today, chart/01-summary light)
set -u
R="$(cd "$(dirname "$0")/../../.." && pwd)"
export E2E_RUN=${E2E_RUN:-readme-shots}
RUN="$R/tests/e2e/artifacts/$E2E_RUN"
mkdir -p "$RUN/results"
IMG=mcr.microsoft.com/playwright:v1.49.1-jammy
log() { echo "== $* $(date -u +%H:%M:%SZ)" | tee -a "$RUN/steps.log"; }
wait_up() { # the backend may be restarting (deploys): wait up to 10 min for /session 200
  for _ in $(seq 1 60); do
    [ "$(curl -s -o /dev/null -w '%{http_code}' http://localhost/openmrs/ws/rest/v1/session)" = 200 ] && return 0
    sleep 10
  done
  echo "server not up"; return 1
}
yaml() { python3 -c 'import json,sys,yaml; json.dump(yaml.safe_load(open(sys.argv[1])), open(sys.argv[2],"w"), indent=1)' \
  "$R/docs/readme-draft/shots.yaml" "$RUN/shots.json" && log "yaml -> $RUN/shots.json"; }
capture() { # <log name>
  wait_up || return 1
  log "capture ${READMESHOTS_ONLY:-all} themes=${READMESHOTS_THEMES:-light,dark}"
  docker run --rm --name "readme-shots-$1" --network host --user 1000:1000 -e HOME=/tmp -e TZ=UTC -e E2E_RUN="$E2E_RUN" \
    -e READMESHOTS_ONLY="${READMESHOTS_ONLY:-}" -e READMESHOTS_THEMES="${READMESHOTS_THEMES:-light,dark}" \
    -e READMESHOTS_UNBLOCK="${READMESHOTS_UNBLOCK:-}" -e READMESHOTS_NAMING="${READMESHOTS_NAMING:-}" \
    -e READMESHOTS_OUT="${READMESHOTS_OUT:-docs/readme-draft/screenshots}" -e READMESHOTS_SEND_MESSAGE="${READMESHOTS_SEND_MESSAGE:-}" \
    -v "$R:$R" -w "$R/tests/e2e" "$IMG" npx playwright test specs/readme-shots.spec.ts --project=phone-390x844-light \
    --output "artifacts/$E2E_RUN/pw-$1" --reporter=line > "$RUN/$1.log" 2>&1
  echo "   exit $? $(grep -E '^\s+[0-9]+ (passed|failed|skipped|flaky)' "$RUN/$1.log" | tr -s ' ' | tr '\n' ' ')" | tee -a "$RUN/steps.log"
}
report() {
  python3 - "$RUN/results/readme-shots.jsonl" <<'PY'
import json, sys, collections
last = collections.OrderedDict()
for line in open(sys.argv[1]):
    r = json.loads(line)
    last[r.get('file') or r['shot']] = r
c = collections.Counter(r['status'] for r in last.values())
print(dict(c))
for k, r in last.items():
    if r['status'] != 'ok' or r.get('masked') or r.get('aborted'):
        print(f"{r['status']:8s} {k}  {r.get('why', '')}  masked={r.get('masked', [])} aborted={r.get('aborted', [])}")
PY
}
for s in "$@"; do
  case $s in
    seed) wait_up && (cd "$R" && make seed-workflow seed-scenarios seed-refresh seed-personas) > "$RUN/seed.log" 2>&1; log "seed exit $?" ;;
    yaml) yaml ;;
    setup) wait_up && python3 -I "$R/tests/e2e/tools/readme_shots_data.py" setup "$RUN" ${READMESHOTS_PARTS:-} > "$RUN/setup.log" 2>&1; log "setup exit $? ($RUN/setup.log)" ;;
    capture) capture capture ;;
    cleanup) python3 -I "$R/tests/e2e/tools/readme_shots_data.py" cleanup "$RUN" > "$RUN/cleanup-$(date -u +%H%M%S).log" 2>&1; log "cleanup exit $?" ;;
    status) python3 -I "$R/tests/e2e/tools/readme_shots_data.py" status "$RUN" ;;
    report) report ;;
    all) yaml && "$0" setup && READMESHOTS_SEND_MESSAGE=${READMESHOTS_SEND_MESSAGE:-1} capture all && report; "$0" cleanup ;;
    dry) yaml && READMESHOTS_OUT=${READMESHOTS_OUT:-tests/e2e/artifacts/$E2E_RUN/dry} READMESHOTS_ONLY=${READMESHOTS_ONLY:-login/01-sign-in,agenticmrs/light-01-today,chart/01-summary} \
           READMESHOTS_THEMES=${READMESHOTS_THEMES:-light,dark} capture dry && report ;;
    *) echo "unknown step $s"; exit 2 ;;
  esac
done
