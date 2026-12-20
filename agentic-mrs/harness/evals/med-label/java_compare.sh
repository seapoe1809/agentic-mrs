#!/usr/bin/env bash
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
#
# SEC-1557: run the eval's extractions through the PRODUCTION compare (module MarLabelCheck), compiled from the
# CURRENT module source (src/backend-modules/agenticmrs-episodes, package api/mar) + the real knowledgebase config
# (MarTestKb), in the public maven/JDK image (no host Java needed). stdin/stdout: JSON lines (java/LabelCompareMain.java).
# Prints the module source sha256 of MarLabelCheck.java on stderr so a result can be tied to a module version.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../.." && pwd)
mod="$root/src/backend-modules/agenticmrs-episodes/api/src"
pkg=org/openmrs/module/agenticmrsepisodes/api/mar
M2="${M2_CACHE:-$HOME/.m2}/repository/com/fasterxml/jackson/core"
JV="${JACKSON_VERSION:-2.19.1}"
cp=""
for a in jackson-databind jackson-core jackson-annotations; do
  j="$M2/$a/$JV/$a-$JV.jar"
  [ -f "$j" ] || { echo "java_compare: missing $j (build the module once: src/backend-modules/agenticmrs-episodes/build.sh)" >&2; exit 1; }
  cp="$cp:$j"
done
out="$root/.harness-tmp/med-label-java"
rm -rf "$out" && mkdir -p "$out"
echo "java_compare: MarLabelCheck.java sha256 $(sha256sum "$mod/main/java/$pkg/MarLabelCheck.java" | cut -c1-16)" >&2
docker run --rm -i -u "$(id -u):$(id -g)" -e HOME=/tmp -v "$root":"$root" -v "${M2_CACHE:-$HOME/.m2}":"${M2_CACHE:-$HOME/.m2}":ro \
  -w "$root" --entrypoint sh maven:3.9-eclipse-temurin-17 -c "
    javac -nowarn -encoding UTF-8 -d '$out' -cp '${cp#:}' \
      '$mod/main/java/$pkg/MarLabelCheck.java' '$mod/main/java/$pkg/MarConfig.java' '$mod/main/java/$pkg/Words.java' \
      '$mod/test/java/$pkg/MarTestKb.java' '$here/java/LabelCompareMain.java' >&2 &&
    java -cp '$out$cp' org.openmrs.module.agenticmrsepisodes.api.mar.LabelCompareMain"
