#!/usr/bin/env bash
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
#
# Build the agenticmrsepisodes .omod with the public maven image (no host Maven needed).
# Output: target/agenticmrsepisodes-<version>.omod (omod classes + api resources at root, api jar in lib/).
set -euo pipefail
cd "$(dirname "$0")"
VER=1.9.10
M2="${M2_CACHE:-$HOME/.m2}"; mkdir -p "$M2"
docker run --rm -u "$(id -u):$(id -g)" -v "$PWD":/src -v "$M2":/tmp/m2 -w /src \
  maven:3.9-eclipse-temurin-17 mvn -q -B -Duser.home=/tmp -Dmaven.repo.local=/tmp/m2/repository package -DskipTests -pl api,omod -am  # integration-tests: tests only
rm -rf target/omod && mkdir -p target/omod/lib
cp -r omod/target/classes/. target/omod/
cp api/target/agenticmrsepisodes-api-$VER.jar target/omod/lib/
( cd api/target/classes && cp liquibase.xml moduleApplicationContext.xml messages.properties ../../../target/omod/ )
rm -f target/agenticmrsepisodes-$VER.omod
( cd target/omod && zip -q -r ../agenticmrsepisodes-$VER.omod . )
mkdir -p ../../../docker/modules
cp target/agenticmrsepisodes-$VER.omod ../../../docker/modules/   # mounted by docker/compose.agenticmrs.yml
echo "built target/agenticmrsepisodes-$VER.omod (copied to docker/modules/)"
