#!/bin/sh
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
#
# Registers the locally built @agenticmrs/esm-agenticmrs-ui frontend module (TASK-0009) in the
# prebuilt O3 shell: links its dist/ under a content-hashed folder (nginx caches *.js for 1 year),
# adds it to importmap.json and routes.registry.json, and serves its knowledgebase-derived config.
# Skips cleanly if the module has not been built (cd src/frontend/esm-agenticmrs-ui && npm run build).
# Idempotent: re-running (container restart) never adds a second entry.
set -e
HTML=/usr/share/nginx/html
SRC=/opt/agenticmrs-ui/dist
MAIN="$SRC/agenticmrs-esm-agenticmrs-ui.js"
NAME='@agenticmrs/esm-agenticmrs-ui'

if [ ! -f "$MAIN" ] || [ ! -f "$SRC/routes.json" ]; then
  echo "agenticmrs-ui: not built ($MAIN missing); skipping registration"
  echo '{}' > "$HTML/agenticmrs-ui-config.json"
  exit 0
fi

HASH=$(cat "$SRC"/*.js "$SRC"/*.css 2>/dev/null | md5sum | cut -c1-12)  # whole bundle: chunks change without the entry file
DIR="agenticmrs-esm-agenticmrs-ui-$HASH"
ln -sfn "$SRC" "$HTML/$DIR"

if ! grep -q "\"$NAME\"" "$HTML/importmap.json"; then
  sed -i -e "s|\"imports\": *{|&\"$NAME\":\"./$DIR/agenticmrs-esm-agenticmrs-ui.js\",|" "$HTML/importmap.json"
fi
if ! grep -q "\"$NAME\"" "$HTML/routes.registry.json"; then
  ROUTES=$(tr -d '\n' < "$SRC/routes.json")
  # routes.json is JSON without "|" or "&"; escape them anyway for sed safety.
  ROUTES_ESC=$(printf '%s' "$ROUTES" | sed -e 's/[|&\\]/\\&/g')
  sed -i -e "s|\"routes\": *{|&\"$NAME\":$ROUTES_ESC,|" "$HTML/routes.registry.json"
fi
# nginx serves precompressed siblings first; drop them so the merged files are served.
rm -f "$HTML/importmap.json.gz" "$HTML/importmap.json.br" "$HTML/routes.registry.json.gz" "$HTML/routes.registry.json.br"

if [ -f "$SRC/agenticmrs-ui-config.json" ]; then
  cp "$SRC/agenticmrs-ui-config.json" "$HTML/agenticmrs-ui-config.json"
else
  echo '{}' > "$HTML/agenticmrs-ui-config.json"
fi
echo "agenticmrs-ui: registered $NAME at ./$DIR"
