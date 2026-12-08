#!/bin/sh
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
#
# Frontend container entry wrapper: rebrands the parts of the prebuilt O3 shell that
# the config system cannot reach (browser title, PWA manifest name, theme-color),
# then hands over to the image's own startup script. Idempotent; image files untouched on disk.
set -e
HTML=/usr/share/nginx/html
BRAND_NAME="${AGENTICMRS_BRAND_NAME:-AgenticMRS}"
# Smoother cream (--bg): the browser chrome blends into the page under the glass header (ADR 0004).
BRAND_COLOR="${AGENTICMRS_BRAND_COLOR:-#f3ece1}"

sed -i -e "s|<title>[^<]*</title>|<title>${BRAND_NAME}</title>|" \
       -e "s|<meta name=\"theme-color\" content=\"[^\"]*\"|<meta name=\"theme-color\" content=\"${BRAND_COLOR}\"|" \
       "$HTML/index.html"
# Favicon (TASK-0028): the AgenticMRS icon instead of the stock one; ?v= busts the browser's favicon cache.
# In-place substitution only: the image's <head> is one minified line. Idempotent (matches the stock and our own link).
if [ -f "$HTML/agenticmrs-logo.ico" ]; then
  IV=$(md5sum "$HTML/agenticmrs-logo.ico" | cut -c1-10)
  sed -i -e "s|<link rel=\"shortcut icon\"[^>]*>|<link rel=\"icon\" type=\"image/x-icon\" href=\"/openmrs/spa/agenticmrs-logo.ico?v=$IV\">|" \
         -e "s|<link rel=\"icon\" type=\"image/x-icon\" href=\"/openmrs/spa/agenticmrs-logo.ico[^\"]*\">|<link rel=\"icon\" type=\"image/x-icon\" href=\"/openmrs/spa/agenticmrs-logo.ico?v=$IV\">|" "$HTML/index.html"
fi
# Smoother theme (TASK-0010): tokens + self-hosted fonts come from the mobile UI module source
# (single source of truth), the O3 overlay from docker/frontend. Linked after the shell CSS so it
# is there before first paint; ?v= busts caches when either file changes. No third-party font hosts.
# SEC[P3|DEPENDENCY|SEC-0074]: theme CSS + fonts are served via a symlink into the module source mount and injected into index.html with sed, without SRI or a CSP style-src/font-src allowlist; bake them into the image with integrity hashes before production
SMOOTHER_SRC=/opt/agenticmrs-ui/src/styles/smoother
if [ -f "$SMOOTHER_SRC/tokens.css" ] && [ -f "$HTML/agenticmrs-smoother-theme.css" ]; then
  ln -sfn "$SMOOTHER_SRC" "$HTML/agenticmrs-smoother"
  V=$(cat "$SMOOTHER_SRC/tokens.css" "$HTML/agenticmrs-smoother-theme.css" | md5sum | cut -c1-10)
  sed -i -e '/agenticmrs-smoother/d' "$HTML/index.html"  # idempotent on restart: drop old links first
  LINKS="<link rel=\"preload\" href=\"/openmrs/spa/agenticmrs-smoother/fonts/Inter-VF.woff2\" as=\"font\" type=\"font/woff2\" crossorigin>"
  LINKS="$LINKS<link rel=\"preload\" href=\"/openmrs/spa/agenticmrs-smoother/fonts/Fraunces-VF.woff2\" as=\"font\" type=\"font/woff2\" crossorigin>"
  LINKS="$LINKS<link rel=\"stylesheet\" href=\"/openmrs/spa/agenticmrs-smoother/tokens.css?v=$V\">"
  LINKS="$LINKS<link rel=\"stylesheet\" href=\"/openmrs/spa/agenticmrs-smoother-theme.css?v=$V\">"
  # one line per link group so the delete above can find it again
  sed -i -e "s|</head>|\n$LINKS\n</head>|" "$HTML/index.html"
else
  echo "agenticmrs-startup: Smoother theme files missing; O3 keeps the Carbon look"
fi

# Phone landing (TASK-0011): a tiny script, first thing in <head>, sends phones (< 672 px) from the O3
# home/login to the AgenticMRS phone app before the shell boots. Desktop/tablet keep stock O3.
# SEC[P3|DEPENDENCY|SEC-0085]: phone-redirect boot script is injected into index.html by sed without SRI or a CSP script-src hash; bake it into the image with an integrity hash before production
if [ -f "$HTML/agenticmrs-phone-redirect.js" ]; then
  RV=$(md5sum "$HTML/agenticmrs-phone-redirect.js" | cut -c1-10)
  sed -i -e '/agenticmrs-phone-redirect/d' "$HTML/index.html"  # idempotent on restart
  # Own line on both sides (BUG-0029): the delete above removes the whole line, so nothing else may share it
  # (the first version left <meta charset>, the importmap, etc. on the same line and a restart deleted them).
  sed -i -e "s|<head>|<head>\n<script src=\"/openmrs/spa/agenticmrs-phone-redirect.js?v=$RV\"></script>\n|" "$HTML/index.html"
fi

# nginx prefers precompressed siblings; drop them so the edited files are served.
rm -f "$HTML/index.html.gz" "$HTML/index.html.br"

for m in "$HTML"/manifest.*.json; do
  [ -f "$m" ] || continue
  sed -i -e "s|\"name\": \"[^\"]*\"|\"name\": \"${BRAND_NAME}\"|" \
         -e "s|\"short_name\": \"[^\"]*\"|\"short_name\": \"${BRAND_NAME}\"|" \
         -e "s|\"description\": \"[^\"]*\"|\"description\": \"${BRAND_NAME}: mobile-first EMR, built on OpenMRS.\"|" \
         -e "s|\"theme_color\": \"[^\"]*\"|\"theme_color\": \"${BRAND_COLOR}\"|" "$m"
  rm -f "$m.gz" "$m.br"
done

# AgenticMRS mobile screens module (TASK-0009): importmap + routes registry + config.
[ -x /usr/local/bin/agenticmrs-ui-register.sh ] && /usr/local/bin/agenticmrs-ui-register.sh

exec /usr/local/bin/startup.sh "$@"
