#!/usr/bin/env bash
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
#
# Dev certificate for the optional HTTP/2 gateway listener (ADR 0013). Never committed: writes to docker/data/certs/h2/
# (gitignored, as are *.pem / *.key).
#   ca.pem / ca.key        local dev CA (10 years). Install ca.pem on a test phone to trust the listener (no warning, and
#                          the browser keeps its HTTP cache, which it disables for untrusted certificates).
#   fullchain.pem / privkey.pem   server certificate (825 days) for localhost, 127.0.0.1 and $H2_CERT_HOSTS
#   spki.txt               base64 SHA-256 of the server key, for Chromium --ignore-certificate-errors-spki-list (tests)
# Usage: docker/gateway/h2-cert.sh [extra hosts/IPs, comma separated]   (env H2_CERT_HOSTS works too)
# Re-run with FORCE=1 to replace the server certificate (the CA is kept unless FORCE_CA=1).
# Uses host openssl, else the alpine/openssl container.
# SEC[P2|CRYPTO|SEC-1225]: dev CA key sits unencrypted (mode 600) next to the server key; a device that installs ca.pem trusts what this key signs. Mitigated by nameConstraints (only localhost, loopback IPs and the H2_CERT_HOSTS names/IPs; the CA is re-made when that list changes) — dev only, never install ca.pem on a phone used for anything else
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
OUT="$ROOT/docker/data/certs/h2"
HOSTS="${1:-${H2_CERT_HOSTS:-}}"
mkdir -p "$OUT"
chmod 700 "$OUT"

if command -v openssl >/dev/null 2>&1; then
  ossl() { (cd "$OUT" && openssl "$@"); }
else
  ossl() { docker run --rm --user "$(id -u):$(id -g)" -v "$OUT:/w" -w /w alpine/openssl:3.3.2 "$@"; }
fi

# Host list -> SAN (server cert) and nameConstraints (CA): the CA can only vouch for these names/IPs.
SAN="DNS:localhost,IP:127.0.0.1,IP:::1"
NC="permitted;DNS:localhost,permitted;IP:127.0.0.1/255.255.255.255,permitted;IP:::1/ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff"
IFS=',' read -r -a extra <<<"$HOSTS"
for h in "${extra[@]}"; do
  h="$(echo "$h" | tr -d ' ')"
  [ -z "$h" ] && continue
  if [[ "$h" =~ ^[0-9.]+$ ]]; then SAN="$SAN,IP:$h"; NC="$NC,permitted;IP:$h/255.255.255.255"
  elif [[ "$h" == *:* ]]; then SAN="$SAN,IP:$h"; NC="$NC,permitted;IP:$h/ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff"
  else SAN="$SAN,DNS:$h"; NC="$NC,permitted;DNS:$h"; fi
done

# New CA when missing, forced, or the host list changed (nameConstraints are fixed in the CA certificate).
if [ ! -f "$OUT/ca.pem" ] || [ "${FORCE_CA:-0}" = 1 ] || [ "$(cat "$OUT/ca.nc" 2>/dev/null)" != "$NC" ]; then
  printf 'basicConstraints=critical,CA:TRUE,pathlen:0\nkeyUsage=critical,keyCertSign,cRLSign\nnameConstraints=critical,%s\nsubjectKeyIdentifier=hash\n' "$NC" >"$OUT/ca.ext"
  ossl req -new -newkey rsa:3072 -nodes -subj "/CN=AgenticMRS dev CA (local only)" -keyout ca.key -out ca.csr
  ossl x509 -req -in ca.csr -signkey ca.key -days 3650 -sha256 -extfile ca.ext -out ca.pem
  rm -f "$OUT/ca.csr"
  printf '%s' "$NC" >"$OUT/ca.nc"
  FORCE=1
fi

if [ -f "$OUT/fullchain.pem" ] && [ "${FORCE:-0}" != 1 ]; then
  echo "h2 cert exists: $OUT/fullchain.pem (FORCE=1 to replace)"
else
  printf 'basicConstraints=CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=%s\n' "$SAN" >"$OUT/leaf.ext"
  ossl req -newkey rsa:2048 -nodes -subj "/CN=localhost" -keyout privkey.pem -out leaf.csr
  ossl x509 -req -in leaf.csr -CA ca.pem -CAkey ca.key -CAcreateserial -days 825 -sha256 -extfile leaf.ext -out leaf.pem
  cat "$OUT/leaf.pem" "$OUT/ca.pem" >"$OUT/fullchain.pem"
  rm -f "$OUT/leaf.csr"
  echo "h2 cert written: $OUT/fullchain.pem (SAN $SAN)"
fi
# nginx in the gateway runs its workers as nobody but reads certs as root at start; keep the key owner-only.
chmod 600 "$OUT"/*.key "$OUT/privkey.pem"
chmod 644 "$OUT/fullchain.pem" "$OUT/ca.pem"
if command -v openssl >/dev/null 2>&1; then
  openssl x509 -in "$OUT/leaf.pem" -pubkey -noout | openssl pkey -pubin -outform der | openssl dgst -sha256 -binary | openssl enc -base64 >"$OUT/spki.txt"
  echo "spki (for Chromium --ignore-certificate-errors-spki-list): $(cat "$OUT/spki.txt")"
fi
