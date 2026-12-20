#!/usr/bin/env bash
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
#
# `make secrets`: create the local dev secrets under docker/data/secrets/ (gitignored: docker/data/ and *.key) if they
# are missing. Never prints, logs or overwrites a value; an existing key is kept (rotation = delete it, rerun, restart
# the ai-gateway AND the backend).
#
#   med-label-hmac.key  32 random bytes: HMAC-SHA256 key K of the signed label-extraction token (TASK-0075, SEC-1553),
#                       read by the ai-gateway (signs) and the MAR module (verifies; GP
#                       agenticmrsepisodes.mar.labelTokenKeyFile = /openmrs/secrets/med-label-hmac.key).
#
# Permissions: dir 750, file 640, group = your primary group. Not 600: the backend container runs as uid 1001 and the
# ai-gateway container as 65534, so a 600 file owned by you is unreadable for them on Linux; compose gives both
# containers your group (group_add: AGENTICMRS_SECRETS_GID, exported by the Makefile) and mounts the dir read-only.
# SEC-1570 (docker/ai-gateway/app/medlabel.py): plaintext file, no rotation, no secret store.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
dir="$root/docker/data/secrets"
umask 027
mkdir -p "$dir"
chmod 750 "$dir"

key="$dir/med-label-hmac.key"
if [ -e "$key" ]; then
  n=$(wc -c < "$key" | tr -d ' ')
  if [ "$n" -lt 32 ]; then
    echo "secrets: $key has $n bytes (< 32): the label check stays off. Delete it and rerun make secrets." >&2
    exit 1
  fi
  chmod 640 "$key"
  echo "secrets: med-label-hmac.key present (kept)"
else
  tmp=$(mktemp "$dir/.med-label-hmac.key.XXXXXX")
  head -c 32 /dev/urandom > "$tmp"
  chmod 640 "$tmp"
  mv "$tmp" "$key"
  echo "secrets: med-label-hmac.key created (32 random bytes, mode 640). Restart the ai-gateway (make ai-reload) and the backend to use it."
fi
