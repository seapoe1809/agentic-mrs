#!/usr/bin/env bash
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
#
# Throw-away clone of the backend for destructive smoke runs (SEC-1594, smoke_v14.py).
#   clone_stack.sh up <dump.sql.gz> [omod]   own network, MariaDB and backend containers; nothing of the live stack is
#                                            written (the live config folders are mounted read-only, the data dir is a
#                                            fresh volume); no host ports.
#   clone_stack.sh down                      remove the clone containers, volumes and network.
# Names: agenticmrs-clone-{net,db,backend,data,dbdata}. The DB password is a throw-away dev value of the clone only.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../../.." && pwd)"
N=agenticmrs-clone
DB_IMAGE='mariadb:10.11.7'
BE_IMAGE='openmrs/openmrs-reference-application-3-backend:nightly@sha256:857ed0aba372f15bb8401ae186db5f52accbe9b3d57e739b58965e62ca75f68e'
# SEC[P2|SECRETS|SEC-0007]: dev-default admin credentials (readiness probe) and a throw-away clone DB password, for the local dev clone only (no host port, destroyed after the run); read from a secret store before any shared use
CLONE_PW=clone-openmrs

down() {
  docker rm -f "$N-backend" "$N-db" >/dev/null 2>&1 || true
  docker volume rm "$N-data" "$N-dbdata" >/dev/null 2>&1 || true
  docker network rm "$N-net" >/dev/null 2>&1 || true
  echo "clone removed: $(docker ps -a --format '{{.Names}}' | grep -c "^$N" || true) containers left"
}

up() {
  local dump="$1" omod="${2:-$ROOT/docker/modules/agenticmrsepisodes-1.7.10.omod}"
  [ -f "$dump" ] && [ -f "$omod" ] || { echo "need dump and omod" >&2; exit 2; }
  omod="$(cd "$(dirname "$omod")" && pwd)/$(basename "$omod")"   # docker -v needs an absolute path (else: a named volume)
  docker network create "$N-net" >/dev/null
  docker run -d --name "$N-db" --network "$N-net" --network-alias db -v "$N-dbdata:/var/lib/mysql" \
    -e MYSQL_ROOT_PASSWORD="$CLONE_PW" -e MYSQL_DATABASE=openmrs -e MYSQL_USER=openmrs -e MYSQL_PASSWORD="$CLONE_PW" \
    "$DB_IMAGE" mysqld --character-set-server=utf8mb4 --collation-server=utf8mb4_general_ci >/dev/null
  for _ in $(seq 90); do docker logs "$N-db" 2>&1 | grep -q "init process done" && break; sleep 2; done
  for _ in $(seq 60); do docker exec "$N-db" sh -c 'mysql -uroot -p"$MYSQL_ROOT_PASSWORD" -e "select 1" openmrs' >/dev/null 2>&1 && break; sleep 2; done
  echo "restoring $(basename "$dump") into $N-db"
  zcat "$dump" | docker exec -i "$N-db" sh -c 'mysql -uroot -p"$MYSQL_ROOT_PASSWORD" openmrs'
  # the same read-only config mounts as the live backend (docker/compose.agenticmrs.yml), but not ./data/secrets
  local m=() kb="$ROOT/knowledgebase/sync/generated" ini="$ROOT/docker/initializer" cfg=/openmrs/distribution/openmrs_config
  for d in paymentmodes billableservices cashieritemprices jsonkeyvalues conceptreferencerange attributetypes globalproperties; do
    m+=(-v "$kb/$d:$cfg/$d/agenticmrs:ro"); done
  for d in personattributetypes attributetypes concepts conceptsets programs programworkflows programworkflowstates encountertypes \
           relationshiptypes roles privileges encounterroles globalproperties; do
    m+=(-v "$ini/$d:$cfg/$d/zz-agenticmrs:ro"); done
  m+=(-v "$omod:/openmrs/distribution/openmrs_modules/$(basename "$omod"):ro" -v "$N-data:/openmrs/data")
  # Seeded into the clone's fresh data dir, read only from the live backend: the Initializer checksums (else the whole
  # config is re-applied, CIEL through OCL) and openmrs-runtime.properties with the clone's DB password (else core runs
  # the install wizard against the restored DB). Nothing is printed.
  local live="${LIVE_BACKEND:-agenticmrs-backend-1}" tmp; tmp="$(mktemp -d)"
  docker cp "$live:/openmrs/data/configuration_checksums" - > "$tmp/a.tar"   # tar streams (the image has no tar)
  docker cp "$live:/openmrs/data/openmrs-runtime.properties" - > "$tmp/b.tar"
  docker volume create "$N-data" >/dev/null
  docker run --rm --user 0 --entrypoint sh -v "$N-data:/d" -v "$tmp:/s:ro" -e PW="$CLONE_PW" "$DB_IMAGE" -c \
    'tar -C /d -xf /s/a.tar && tar -C /d -xf /s/b.tar && sed -i "s|^connection.password=.*|connection.password=$PW|" /d/openmrs-runtime.properties && chown -R 1001:0 /d'
  docker create --name "$N-backend" --network "$N-net" "${m[@]}" \
    -e OMRS_CONFIG_CONNECTION_SERVER=db -e OMRS_CONFIG_CONNECTION_DATABASE=openmrs -e OMRS_CONFIG_CONNECTION_USERNAME=openmrs \
    -e OMRS_CONFIG_CONNECTION_PASSWORD="$CLONE_PW" -e OMRS_CONFIG_AUTO_UPDATE_DATABASE=true -e OMRS_CONFIG_CREATE_TABLES=true \
    -e OMRS_CONFIG_MODULE_WEB_ADMIN=true "$BE_IMAGE" >/dev/null
  rm -rf "$tmp"
  docker start "$N-backend" >/dev/null
  echo "waiting for $N-backend"
  for _ in $(seq 180); do
    c=$(docker exec "$N-backend" curl -s -u admin:Admin123 \
        'http://localhost:8080/openmrs/ws/rest/v1/module/agenticmrsepisodes?v=custom:(version,started)' 2>/dev/null || true)
    case "$c" in *'"started":true'*) echo "clone up: $c"; return 0 ;; esac
    sleep 10
  done
  echo "clone did not come up" >&2; exit 1
}

case "${1:-}" in up) shift; up "$@" ;; down) down ;; *) echo "usage: $0 up <dump.sql.gz> [omod] | down" >&2; exit 2 ;; esac
