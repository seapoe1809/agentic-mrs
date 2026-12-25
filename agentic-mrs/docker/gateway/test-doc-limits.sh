#!/usr/bin/env bash
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
#
# SEC-1776 / SEC-1781 test: the two staff-document locations of the gateway templates (credentialing /document upload
# and /agenticmrs-ai/v1/credential-extract) catch every path spelling (trailing / duplicate slashes, ;params, case,
# %-encoding, ./.., .ext suffix, query), share ONE limit zone with the canonical path, and refuse unauthenticated /
# unprivileged callers through auth_request BEFORE the body is read (401 / 403 JSON instead of 413 from the 1 MB / 16 KB
# fallbacks). Near paths (/document/{uuid}, /documents, credential-extractx) must stay on the old fallbacks.
#
# Runs a THROWAWAY gateway container (same pinned image as docker/compose.agenticmrs.yml, the real templates mounted
# read-only, published on 127.0.0.1 only) with a stub authz / extract server inside it (test-only conf, port 8799).
# Never touches the live stack. Usage: docker/gateway/test-doc-limits.sh   (exit 0 = all pass; SKIP if no docker)
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
command -v docker >/dev/null && docker info >/dev/null 2>&1 || { echo "SKIP test-doc-limits: docker not available"; exit 0; }
command -v curl >/dev/null || { echo "SKIP test-doc-limits: curl not available"; exit 0; }
image=$(awk '/^  gateway:/{g=1} g && /image:/{print $2; exit}' "$root/docker/compose.agenticmrs.yml")
[ -n "$image" ] || { echo "FAIL: gateway image not found in compose.agenticmrs.yml"; exit 1; }

tmp=$(mktemp -d); name="amrs-gw-doclimits-$$"
cleanup() { docker rm -f "$name" >/dev/null 2>&1; rm -rf "$tmp"; }
trap cleanup EXIT
# Test-only stub (http level, conf.d/*.conf): plays the ai-gateway. /v1/authz/* answers by cookie and refuses anything
# but a body-less GET (proves proxy_method GET + no body); /v1/credential-extract echoes the URI it received.
cat >"$tmp/zz-stub.conf.template" <<'EOF'
server {
  listen 127.0.0.1:8799;
  location /v1/authz/ {
    if ($request_method != GET) { return 405; }
    if ($http_content_length) { return 400; }
    if ($http_cookie ~ "JSESSIONID=ok") { return 204; }
    if ($http_cookie ~ "JSESSIONID=noprivs") { return 403; }
    return 401;
  }
  location = /v1/credential-extract {
    add_header X-Stub-Uri $request_uri always;
    return 200 '{"stub":"extract"}';
  }
  location / { return 404; }
}
EOF
docker run -d --name "$name" -p 127.0.0.1::80 -e AI_GATEWAY_PORT=8799 -e FRAME_ANCESTORS= \
  --add-host host.docker.internal:127.0.0.1 \
  -v "$here/agenticmrs-default.conf.template:/etc/nginx/conf-templates/default.conf.template:ro" \
  -v "$here/agenticmrs-locations.inc.template:/etc/nginx/templates/agenticmrs-locations.inc.template:ro" \
  -v "$tmp/zz-stub.conf.template:/etc/nginx/templates/zz-stub.conf.template:ro" \
  "$image" >/dev/null || { echo "FAIL: could not start the throwaway gateway"; exit 1; }

wait_up() {
  for _ in $(seq 1 40); do
    port=$(docker port "$name" 80/tcp 2>/dev/null | head -1 | sed 's/.*://')
    [ -n "$port" ] && curl -s -o /dev/null --max-time 2 "http://127.0.0.1:$port/" && return 0
    sleep 0.25
  done
  echo "FAIL: throwaway gateway did not start"; docker logs "$name" 2>&1 | tail -20; exit 1
}
wait_up
docker exec "$name" nginx -t >/dev/null 2>&1 || { echo "FAIL: nginx -t"; docker exec "$name" nginx -t; exit 1; }

pass=0; fail=0
ok() { pass=$((pass+1)); }
bad() { fail=$((fail+1)); echo "FAIL: $*"; }
# code PATH COOKIE [big]: POST; big = headers only with Content-Length 2 MB (nothing sent: a refusal must come before
# the body), otherwise a 1-byte body.
code() {
  if [ "${3:-}" = big ]; then
    curl -s --path-as-is -o "$tmp/body" -w '%{http_code}' --max-time 5 -X POST -H "Cookie: $2" \
      -H 'Content-Type: application/pdf' -H 'Content-Length: 2000000' "http://127.0.0.1:$port$1"
  else
    curl -s --path-as-is -o "$tmp/body" -D "$tmp/hdr" -w '%{http_code}' --max-time 5 -X POST -H "Cookie: $2" \
      -H 'Content-Type: application/pdf' --data-binary x "http://127.0.0.1:$port$1"
  fi
}
reset_zones() { docker restart -t 2 "$name" >/dev/null && wait_up; }

DOC=/openmrs/ws/rest/v1/agenticmrs/credentialing/document
EXT=/openmrs/agenticmrs-ai/v1/credential-extract
doc_variants=("$DOC" "$DOC/" "$DOC//" "/openmrs/ws/rest/v1/agenticmrs//credentialing//document" "//openmrs/ws/rest/v1/agenticmrs/credentialing/document"
  "$DOC;jsessionid=abc" "/openmrs/ws/rest/v1/agenticmrs/credentialing;x=1/document" "/openmrs;a/ws;b/rest/v1/agenticmrs/credentialing/document;c/"
  "/OPENMRS/WS/REST/V1/AGENTICMRS/CREDENTIALING/DOCUMENT" "/openmrs/ws/rest/v1/agenticmrs/Credentialing/Document"
  "/openmrs/ws/rest/v1/agenticmrs/credentialing/%64ocument" "/openmrs/%77s/rest/v1/agenticmrs/credentialing/document"
  "/openmrs/ws/rest/v1/agenticmrs/credentialing%2Fdocument" "/openmrs/ws/rest/v1/agenticmrs/credentialing/./document"
  "/openmrs/ws/rest/v1/agenticmrs/x/../credentialing/document" "$DOC.json" "$DOC?v=full")
ext_variants=("$EXT" "$EXT/" "/openmrs/agenticmrs-ai//v1//credential-extract" "//openmrs/agenticmrs-ai/v1/credential-extract"
  "$EXT;x=1" "/openmrs/agenticmrs-ai;a/v1/credential-extract" "/OPENMRS/AGENTICMRS-AI/V1/CREDENTIAL-EXTRACT"
  "/openmrs/agenticmrs-ai/v1/Credential-Extract" "/openmrs/agenticmrs-ai/v1/%63redential-extract"
  "/openmrs/agenticmrs-ai/v1%2Fcredential-extract" "/openmrs/agenticmrs-ai/./v1/credential-extract"
  "/openmrs/agenticmrs-ai/x/../v1/credential-extract" "$EXT.json" "$EXT?a=1")

# 1. every spelling: refused before the body (401 JSON from auth_request, not 413 from a fallback), 403 without the
#    privilege, passed on with it (doc: 502 = reached the proxy step, no backend here; extract: canonical URI upstream)
n=0
for v in "${doc_variants[@]}" "${ext_variants[@]}"; do
  n=$((n+1)); [ $((n % 12)) -eq 0 ] && reset_zones   # per-address ceiling: burst 30
  c=$(code "$v" "JSESSIONID=anon$RANDOM" big)
  [ "$c" = 401 ] && grep -q '"unauthenticated"' "$tmp/body" && ok || bad "$v anonymous 2 MB: $c (want 401 before the body)"
  c=$(code "$v" "JSESSIONID=noprivs$RANDOM" big)
  [ "$c" = 403 ] && grep -q '"forbidden"' "$tmp/body" && ok || bad "$v unprivileged 2 MB: $c (want 403)"
done
reset_zones
for v in "${doc_variants[@]}"; do
  c=$(code "$v" "JSESSIONID=ok$RANDOM")
  [ "$c" = 502 ] && ok || bad "$v signed in: $c (want 502 = past auth, proxied to the absent backend)"
done
reset_zones
for v in "${ext_variants[@]}"; do
  c=$(code "$v" "JSESSIONID=ok$RANDOM")
  uri=$(tr -d '\r' <"$tmp/hdr" | awk -F': ' 'tolower($1)=="x-stub-uri"{print $2}')
  want=/v1/credential-extract; case "$v" in *\?a=1) want="/v1/credential-extract?a=1";; esac
  [ "$c" = 200 ] && [ "$uri" = "$want" ] && ok || bad "$v signed in: $c upstream '$uri' (want 200 $want)"
done

# 2. same zone: 11 quick requests on the canonical path (1 + burst 10) with one session, then 1 on the variant -> 429
for set in doc ext; do
  if [ $set = doc ]; then canon=$DOC; vs=("${doc_variants[@]:1}"); else canon=$EXT; vs=("${ext_variants[@]:1}"); fi
  for v in "${vs[@]}"; do
    reset_zones; ck="JSESSIONID=zone$RANDOM$RANDOM"
    for _ in $(seq 1 11); do code "$canon" "$ck" big >/dev/null; done
    c=$(code "$v" "$ck" big)
    [ "$c" = 429 ] && ok || bad "$v after 11 on $canon (one session): $c (want 429, same limit zone)"
  done
done

# 3. near paths keep their old locations (doc downloads / voids, other ai-gateway calls); internal authz not reachable
reset_zones
for v in "$DOC/0b5cdd9f-0077-4000-8000-000000000001" "$DOC/0b5cdd9f-0077-4000-8000-000000000001/void" \
  "/openmrs/ws/rest/v1/agenticmrs/credentialing/documents" "/openmrs/ws/rest/v1/agenticmrs/credentialing/documentx"; do
  c=$(code "$v" "JSESSIONID=anon$RANDOM" big)
  [ "$c" = 413 ] && ok || bad "$v 2 MB: $c (want 413 = location /openmrs, unchanged)"
done
for v in "$EXT"x "/openmrs/agenticmrs-ai/v1/credential-extract/x" "/openmrs/agenticmrs-ai/v1/assist"; do
  c=$(code "$v" "JSESSIONID=anon$RANDOM" big)
  [ "$c" = 413 ] && ok || bad "$v 2 MB: $c (want 413 = /openmrs/agenticmrs-ai/ 16k, unchanged)"
done
for v in /_amrs_authz/credentialing-upload /_amrs_authz/credential-extract; do
  c=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 -H 'Cookie: JSESSIONID=ok' "http://127.0.0.1:$port$v")
  [ "$c" = 404 ] && ok || bad "$v from outside: $c (want 404, internal)"
done

# 4. ai-gateway down = fail closed (503 authz_unavailable), never a pass-through
docker exec "$name" sh -c "sed -i 's/listen 127.0.0.1:8799;/listen 127.0.0.1:8798;/' /etc/nginx/conf.d/zz-stub.conf && nginx -s reload" >/dev/null 2>&1
sleep 1
for v in "$DOC" "$EXT"; do
  c=$(code "$v" "JSESSIONID=ok$RANDOM")
  [ "$c" = 503 ] && grep -q authz_unavailable "$tmp/body" && ok || bad "$v with the authz service down: $c (want 503)"
done

echo "test-doc-limits: $pass passed, $fail failed (image ${image%%@*})"
[ "$fail" -eq 0 ]
