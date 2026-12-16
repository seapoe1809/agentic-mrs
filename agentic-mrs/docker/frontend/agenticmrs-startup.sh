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
# Non-blocking stylesheet attributes (TASK-0055, agenticmrs-boot.js): the boot loader hides the page until they have loaded.
NB_CSS="media=\"print\" onload=\"this.media='all'\" onerror=\"this.media='all'\" data-amrs-css"
SMOOTHER_SRC=/opt/agenticmrs-ui/src/styles/smoother
if [ -f "$SMOOTHER_SRC/tokens.css" ] && [ -f "$HTML/agenticmrs-smoother-theme.css" ]; then
  ln -sfn "$SMOOTHER_SRC" "$HTML/agenticmrs-smoother"
  V=$(cat "$SMOOTHER_SRC/tokens.css" "$HTML/agenticmrs-smoother-theme.css" | md5sum | cut -c1-10)
  sed -i -e '/agenticmrs-smoother/d' "$HTML/index.html"  # idempotent on restart: drop old links first
  # TASK-0055: no font preloads any more. The fonts (~250 KB) use font-display: swap, so nothing waits for them, but
  # preloaded they took 2 of the 6 HTTP/1.1 connections and ~5 s of a slow-3G line before the app shell could start.
  # media="print" + onload: not render-blocking, same cascade position (see the boot loader below).
  LINKS="<link rel=\"stylesheet\" href=\"/openmrs/spa/agenticmrs-smoother/tokens.css?v=$V\" $NB_CSS>"
  LINKS="$LINKS<link rel=\"stylesheet\" href=\"/openmrs/spa/agenticmrs-smoother-theme.css?v=$V\" $NB_CSS>"
  # one line per link group so the delete above can find it again
  sed -i -e "s|</head>|\n$LINKS\n</head>|" "$HTML/index.html"
else
  echo "agenticmrs-startup: Smoother theme files missing; O3 keeps the Carbon look"
fi

# Boot loader + phone landing, inlined (TASK-0055). On a slow line a cold start used to be a blank page for 20+ s:
# the head stylesheets (openmrs.css ~95 KB) blocked rendering, then nothing drew until the app shell and the modules
# had loaded. Now, in <head>: agenticmrs-boot.css + the phone landing script (TASK-0011, was an external file = one
# more round trip before anything could paint) + agenticmrs-boot.js; at the top of <body>: the "Opening…" loader.
# The stylesheets become non-blocking (media="print" + onload); the loader covers the page until they and the
# first app content are there. Everything between the amrs-boot-start/end markers is rebuilt on every start.
# SEC[P3|INPUT|SEC-1260]: boot loader, phone landing and stylesheet onload handlers are inline <script>/attributes, allowed only because the gateway CSP has 'unsafe-inline' (SEC-0004) — before production serve them with CSP hashes (or a nonce) and drop 'unsafe-inline'
sed -i -e '/<!--amrs-boot-start-->/,/<!--amrs-boot-end-->/d' "$HTML/index.html"
sed -i -e '/agenticmrs-phone-redirect/d' "$HTML/index.html"  # the external <script src> line of earlier versions
# <head> and <body> each end their line, so the blocks can be added after them (the image's head is one minified line)
sed -i -e 's|<head>\(..*\)$|<head>\n\1|' -e 's|<body>\(..*\)$|<body>\n\1|' "$HTML/index.html"
# <meta charset> must stay within the first 1024 bytes: it moves to the top of the block
sed -i -e 's|<meta charset="utf-8">||' "$HTML/index.html"
# Page stylesheets of the image: non-blocking, same position (href is still $SPA_PATH/... on the first start: the image's
# startup.sh runs envsubst after us). Idempotent: only matches links without our attributes.
sed -i -e "s|<link rel=\"stylesheet\" href=\"\([^\"]*/openmrs\.[0-9a-f]*\.css\)\">|<link rel=\"stylesheet\" href=\"\1\" $NB_CSS>|" "$HTML/index.html"
BOOT_HEAD=$(mktemp)
BOOT_BODY=$(mktemp)
{
  echo '<!--amrs-boot-start-->'
  echo '<meta charset="utf-8">'
  [ -f "$HTML/agenticmrs-boot.css" ] && { echo '<style>'; cat "$HTML/agenticmrs-boot.css"; echo '</style>'; }
  # Phone landing first: it must run before the shell boots (TASK-0011, BUG-0029)
  [ -f "$HTML/agenticmrs-phone-redirect.js" ] && { echo '<script>'; cat "$HTML/agenticmrs-phone-redirect.js"; echo '</script>'; }
  [ -f "$HTML/agenticmrs-boot.js" ] && { echo '<script>'; cat "$HTML/agenticmrs-boot.js"; echo '</script>'; }
  echo '<!--amrs-boot-end-->'
} > "$BOOT_HEAD"
if [ -f "$HTML/agenticmrs-boot.css" ]; then
  # Brand name is text: escape &, < and > for HTML
  BOOT_NAME=$(printf '%s' "$BRAND_NAME" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g')
  {
    echo '<!--amrs-boot-start-->'
    echo "<div id=\"amrs-boot\" role=\"status\" aria-live=\"polite\"><p class=\"amrs-boot-name\">$BOOT_NAME</p><p class=\"amrs-boot-msg\">Opening&hellip;</p><div class=\"amrs-boot-bar\" aria-hidden=\"true\"><span></span></div><p class=\"amrs-boot-slow\">Slow connection. The first start can take up to a minute.</p></div>"
    echo '<!--amrs-boot-end-->'
  } > "$BOOT_BODY"
else
  : > "$BOOT_BODY"
fi
awk -v H="$BOOT_HEAD" -v B="$BOOT_BODY" '
  { print }
  /<head>$/ && !h { while ((getline l < H) > 0) print l; h = 1 }
  /<body>$/ && !b { while ((getline l < B) > 0) print l; b = 1 }
' "$HTML/index.html" > "$HTML/index.html.amrs" && cat "$HTML/index.html.amrs" > "$HTML/index.html"
rm -f "$HTML/index.html.amrs" "$BOOT_HEAD" "$BOOT_BODY"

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
