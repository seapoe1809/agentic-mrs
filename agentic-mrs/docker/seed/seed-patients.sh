#!/usr/bin/env bash
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
#
# Generate synthetic patients with Synthea (Apache-2.0) and load them via fhir2.
# Reproducible: pinned Synthea release + checksum, fixed seeds and reference date.
# Idempotent: re-running skips patients that are already loaded.
# Env: SYNTHEA_PATIENTS (default 200), SYNTHEA_SEED (default 42), plus AGENTICMRS_URL/USER/PASSWORD.
set -euo pipefail
cd "$(dirname "$0")/../.."

SYNTHEA_VERSION=v3.3.0
SYNTHEA_SHA256=8ba04f7d73abadd5a377e41edf24c5c83935a1cb07c6d982cd5db731ef1cf445
N=${SYNTHEA_PATIENTS:-200}
SEED=${SYNTHEA_SEED:-42}
WORK=docker/data/synthea                     # git-ignored
JAR=$WORK/synthea-with-dependencies.jar
OUT=$WORK/output-p$N-s$SEED

command -v java >/dev/null || { echo "Java 17+ is required to run Synthea" >&2; exit 1; }
sha() { if command -v sha256sum >/dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1; }
mkdir -p "$WORK"
if [ ! -f "$JAR" ] || [ "$(sha "$JAR")" != "$SYNTHEA_SHA256" ]; then
  echo "Downloading Synthea $SYNTHEA_VERSION ..."
  curl -fsSL -o "$JAR.part" "https://github.com/synthetichealth/synthea/releases/download/$SYNTHEA_VERSION/synthea-with-dependencies.jar"
  [ "$(sha "$JAR.part")" = "$SYNTHEA_SHA256" ] || { echo "Synthea checksum mismatch" >&2; rm -f "$JAR.part"; exit 1; }
  mv "$JAR.part" "$JAR"
fi
[ -n "${SYNTHEA_JAR_ONLY:-}" ] && exit 0      # used by seed-long-history.sh

if [ ! -d "$OUT/fhir" ]; then
  echo "Generating $N synthetic patients (seed $SEED) ..."
  java -jar "$JAR" -p "$N" -s "$SEED" -cs "$SEED" -r 20260101 -e 20261203 \
    --exporter.baseDirectory "$OUT" --exporter.years_of_history 5 --generate.only_alive_patients true \
    --exporter.fhir.use_us_core_ig false --exporter.hospital.fhir.export false \
    --exporter.practitioner.fhir.export false --exporter.csv.export false \
    Massachusetts > "$WORK/generate.log" 2>&1 || { tail -20 "$WORK/generate.log" >&2; exit 1; }
fi

python3 -I docker/seed/load_synthea.py "$OUT/fhir" --workers 6
