#!/usr/bin/env bash
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
#
# TASK-0047: a few synthetic (Synthea, Apache-2.0) patients with 10-20 year histories, for chart performance on long
# records: type 2 diabetes + hypertension, chronic kidney disease, asthma, and one child with the full immunization
# history since birth. Synthetic only. Reproducible (pinned Synthea jar, fixed seeds, fixed reference/end dates);
# idempotent (load_synthea.py skips patients already loaded and only fills in missing visits/encounters/doses).
# Env: LONGHIST_YEARS (default 20), plus AGENTICMRS_URL/USER/PASSWORD.
set -euo pipefail
cd "$(dirname "$0")/../.."

WORK=docker/data/synthea                     # git-ignored
JAR=$WORK/synthea-with-dependencies.jar
KEEP=docker/seed/synthea-keep
YEARS=${LONGHIST_YEARS:-20}
SYNTHEA_JAR_ONLY=1 docker/seed/seed-patients.sh   # download + verify the pinned jar if needed

# cohort  seed  patients  ages   keep-module (- = none)
COHORTS="dmhtn 4701 2 55-75 dm-htn.json
ckd    4702 2 50-75 ckd.json
asthma 4703 2 25-60 asthma.json
child  4704 1 11-12 -"

while read -r name seed n ages keep; do
  out=$WORK/longhist-$name-s$seed
  if [ ! -d "$out/fhir" ]; then
    echo "Generating $n long-history '$name' patient(s) (seed $seed, ages $ages) ..."
    args=(-p "$n" -s "$seed" -cs "$seed" -r 20261215 -e 20261214 -a "$ages")
    [ "$keep" != "-" ] && args+=(-k "$KEEP/$keep")
    java -jar "$JAR" "${args[@]}" --exporter.baseDirectory "$out" --exporter.years_of_history "$YEARS" \
      --generate.only_alive_patients true --exporter.fhir.use_us_core_ig false --exporter.hospital.fhir.export false \
      --exporter.practitioner.fhir.export false --exporter.csv.export false \
      Massachusetts > "$out.log" 2>&1 || { tail -20 "$out.log" >&2; exit 1; }
  fi
  # one worker: the dev stack is shared with UI tests, load incrementally
  python3 -I docker/seed/load_synthea.py "$out/fhir" --workers 1 --visits 0 --since-years "$YEARS" --immunizations
done <<< "$COHORTS"
