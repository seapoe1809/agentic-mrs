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

# TASK-0070 (orchestrator decision 2026-12-19): each registration COPIES dist/ into the hashed folder (a snapshot)
# instead of symlinking the live build output, so a later `npm run build` on the host does not go live until the
# frontend is recreated (a deploy). The copy goes to a temp folder first and the hash is taken from the copy, so the
# folder name always matches its content even if a build runs meanwhile; then it is renamed into place.
TMP="$HTML/.agenticmrs-ui-staging"
rm -rf "$TMP"
mkdir -p "$TMP"
cp -R "$SRC"/. "$TMP"/
if [ ! -f "$TMP/agenticmrs-esm-agenticmrs-ui.js" ] || [ ! -f "$TMP/routes.json" ]; then
  echo "agenticmrs-ui: dist/ changed while copying (build in progress?); skipping registration"
  rm -rf "$TMP"
  echo '{}' > "$HTML/agenticmrs-ui-config.json"
  exit 0
fi
HASH=$(cat "$TMP"/*.js "$TMP"/*.css 2>/dev/null | md5sum | cut -c1-12)  # whole bundle: chunks change without the entry file
DIR="agenticmrs-esm-agenticmrs-ui-$HASH"
if [ -L "$HTML/$DIR" ] || [ ! -d "$HTML/$DIR" ]; then
  rm -rf "${HTML:?}/$DIR"  # a symlink from an older version of this script, or nothing yet
  mv "$TMP" "$HTML/$DIR"
else
  rm -rf "$TMP"  # same content already registered (container restart): keep it
fi
SRC="$HTML/$DIR"  # everything below reads the snapshot, not the live build output

if ! grep -q "\"$NAME\"" "$HTML/importmap.json"; then
  sed -i -e "s|\"imports\": *{|&\"$NAME\":\"./$DIR/agenticmrs-esm-agenticmrs-ui.js\",|" "$HTML/importmap.json"
fi
if ! grep -q "\"$NAME\"" "$HTML/routes.registry.json"; then
  ROUTES=$(tr -d '\n' < "$SRC/routes.json")
  # routes.json is JSON without "|" or "&"; escape them anyway for sed safety.
  ROUTES_ESC=$(printf '%s' "$ROUTES" | sed -e 's/[|&\\]/\\&/g')
  sed -i -e "s|\"routes\": *{|&\"$NAME\":$ROUTES_ESC,|" "$HTML/routes.registry.json"
fi
# TASK-0035 (L-12): the stock O3 top nav is not mounted on the phone app's pages (agenticmrs/...). Our shell
# already hides it on phones and has its own header with "Full system". Without this, a user whose session has
# no person (e.g. the pharmacist on role Inventory Dispensing, no 'Get People') is bounced by the stock nav to
# /login on every phone screen, in a loop. Idempotent; navigation only (the server still checks every request).
sed -i -e 's#"routeRegex":"^(?!(?:login|change-password)/?)","online":true,"offline":true,"containerDomId":"omrs-top-nav-app-container"#"routeRegex":"^(?!(?:login|change-password|agenticmrs)/?)","online":true,"offline":true,"containerDomId":"omrs-top-nav-app-container"#' "$HTML/routes.registry.json"
# TASK-0055: four stock modules register a page with "route": true, i.e. they are fetched and mounted on EVERY page,
# the phone screens included: esm-devtools-app (import-map override UI), esm-help-menu-app (help menu of the stock top
# nav), esm-implementer-tools-app (implementer panel + "global" UI-editor overlay) and esm-user-onboarding-app (guided
# tours). The phone screens show none of them (no stock top nav, TASK-0035), yet on a cold slow-3G start they cost
# 15 requests / ~90 KB in the middle of the chart's own chunks. Same approach as the top nav above: their pages skip
# agenticmrs/... routes; every stock (desktop, "Full system") page keeps them, and "Full system" is a full page load.
# Exact-match, idempotent edits (each pattern only matches the stock "route": true form).
sed -i \
  -e 's#"pages":\[{"component":"devtools","route":true#"pages":[{"component":"devtools","routeRegex":"^(?!agenticmrs(?:/|$))"#' \
  -e 's#\("@openmrs/esm-help-menu-app":{[^[]*"pages":\[{"component":"root",\)"route":true#\1"routeRegex":"^(?!agenticmrs(?:/|$))"#' \
  -e 's#{"component":"implementerTools","route":true},{"component":"globalImplementerTools","route":true}#{"component":"implementerTools","routeRegex":"^(?!agenticmrs(?:/|$))"},{"component":"globalImplementerTools","routeRegex":"^(?!agenticmrs(?:/|$))"}#' \
  -e 's#"component":"tutorialModal"}\],"pages":\[{"component":"root","route":true}#"component":"tutorialModal"}],"pages":[{"component":"root","routeRegex":"^(?!agenticmrs(?:/|$))"}#' \
  "$HTML/routes.registry.json"

# TASK-0055: preload hints for the phone screens. The module's chunks are found one level at a time (entry -> shared
# chunk -> screen chunks -> route chunk), one slow-3G round trip (~2 s) each, and only after the app shell has booted.
# A <script> in <head> adds <link rel="preload"> for the entry and, if the build lists them in dist/agenticmrs-preload.txt
# (one file name per line, handoff TASK-0055 to the frontend build), the chart's critical chunks, so they download
# in parallel with the shell. Phone paths (/openmrs/spa/agenticmrs/...) only: desktop pages do not pay for it.
sed -i -e '/<!--amrs-preload-start-->/,/<!--amrs-preload-end-->/d' "$HTML/index.html"
PRE="\"$DIR/agenticmrs-esm-agenticmrs-ui.js\""
if [ -f "$SRC/agenticmrs-preload.txt" ]; then
  for f in $(grep -E '^[A-Za-z0-9._-]+\.(js|css)$' "$SRC/agenticmrs-preload.txt" | head -40); do
    [ -f "$SRC/$f" ] && PRE="$PRE,\"$DIR/$f\""
  done
fi
# Inserted after the boot block's <meta charset> line (agenticmrs-startup.sh), which must stay in the first 1024 bytes.
if grep -q '^<meta charset="utf-8">$' "$HTML/index.html"; then
  PRELOAD_JS="(function(){if(location.pathname.indexOf('/openmrs/spa/agenticmrs/')!==0)return;[$PRE].forEach(function(f){var l=document.createElement('link');l.rel='preload';l.as=/[.]css\$/.test(f)?'style':'script';l.href='/openmrs/spa/'+f;document.head.appendChild(l);});})();"
  sed -i -e "s|^<meta charset=\"utf-8\">\$|&\n<!--amrs-preload-start-->\n<script>$PRELOAD_JS</script>\n<!--amrs-preload-end-->|" "$HTML/index.html"
  rm -f "$HTML/index.html.gz" "$HTML/index.html.br"
fi

# nginx serves precompressed siblings first; drop them so the merged files are served.
rm -f "$HTML/importmap.json.gz" "$HTML/importmap.json.br" "$HTML/routes.registry.json.gz" "$HTML/routes.registry.json.br"

if [ -f "$SRC/agenticmrs-ui-config.json" ]; then
  cp "$SRC/agenticmrs-ui-config.json" "$HTML/agenticmrs-ui-config.json"
else
  echo '{}' > "$HTML/agenticmrs-ui-config.json"
fi
echo "agenticmrs-ui: registered $NAME at ./$DIR"
