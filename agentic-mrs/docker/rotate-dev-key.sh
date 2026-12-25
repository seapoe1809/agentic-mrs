#!/usr/bin/env bash
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
#
# SEC-1787: rotate the DEV OpenMRS runtime encryption key + vector (encryption.key / encryption.vector in
# /openmrs/data/openmrs-runtime.properties, backend data volume). Runbook: docs/ops/secrets-rotation.md.
#
#   make rotate-dev-key ARGS="--check"            what would happen (counts only), changes nothing
#   make rotate-dev-key ARGS="--yes"              rotate; the backend must be restarted afterwards (prints the command)
#   make rotate-dev-key ARGS="--yes --restart"    rotate and restart the backend container
#
# Never prints the old or new values: the file goes container -> pipe -> python -> pipe -> container, nothing is written on
# the host (no temp file), nothing is echoed. The previous file is kept IN the volume as openmrs-runtime.properties.bak-<UTC>
# (mode 600) so a rotation can be undone; delete it once the backend is verified (see the runbook).
# Refuses: AGENTICMRS_ENV=production (production gets its key from a secret store, not from this script); a running
# ui-tester / Playwright container (a restart would break the run) unless --force; stored values encrypted with the
# current key (authentication-module TOTP secrets) unless --force, because they cannot be decrypted after the rotation.
set -euo pipefail
BE="${BACKEND_CONTAINER:-agenticmrs-backend-1}"
DBC="${DB_CONTAINER:-agenticmrs-db-1}"
F=/openmrs/data/openmrs-runtime.properties
yes=0 restart=0 force=0 check=0
for a in "$@"; do
  case "$a" in
    --yes) yes=1 ;; --restart) restart=1 ;; --force) force=1 ;; --check) check=1 ;;
    *) echo "usage: $0 [--check] [--yes [--restart] [--force]]" >&2; exit 2 ;;
  esac
done
[ "${AGENTICMRS_ENV:-dev}" = "production" ] && { echo "refused: AGENTICMRS_ENV=production (use the secret store)" >&2; exit 2; }
docker inspect "$BE" >/dev/null 2>&1 || { echo "no container $BE (make up first)" >&2; exit 2; }

# 1. who would be disturbed: a live ui-tester run (Playwright containers) — a backend restart signs every session out
testers=$(docker ps --format '{{.Names}} {{.Image}}' | grep -ci 'playwright' || true)
# 2. what is encrypted with the current key: the authentication module's TOTP secrets (user properties). Core itself
#    hashes passwords and secret answers (not affected). Counts only.
enc=$(docker exec "$DBC" sh -c 'mysql -uroot -p"$MYSQL_ROOT_PASSWORD" -N openmrs -e "select count(*) from user_property where property like \"%secret%\" or property like \"%totp%\""' 2>/dev/null | tail -1 || echo '?')
has=$(docker exec "$BE" sh -c "grep -c '^encryption\.\(key\|vector\)=' $F" 2>/dev/null || echo 0)
echo "backend $BE: runtime properties hold $has of 2 encryption lines; encrypted user properties (TOTP): $enc; ui-tester containers running: $testers"
if [ "$check" = 1 ] || [ "$yes" = 0 ]; then
  echo "nothing changed (pass --yes to rotate)"; exit 0
fi
[ "$testers" != 0 ] && [ "$force" = 0 ] && { echo "refused: a ui-tester / Playwright run is live (--force to override)" >&2; exit 2; }
[ "$enc" != 0 ] && [ "$force" = 0 ] && { echo "refused: $enc stored value(s) are encrypted with the current key (TOTP); they would be unreadable (--force: users re-enrol)" >&2; exit 2; }

ts=$(date -u +%Y%m%d-%H%M%SZ)
# new 128-bit AES key + 16-byte CBC vector, base64, '=' escaped as java.util.Properties.store writes it (core's format)
docker exec "$BE" cat "$F" | python3 -I -c '
import base64, os, sys
src = sys.stdin.read()
if "connection.url" not in src:
    sys.exit("runtime properties look wrong (no connection.url); nothing written")
new = {k: base64.b64encode(os.urandom(16)).decode().replace("=", "\\=") for k in ("encryption.key", "encryption.vector")}
out, seen = [], set()
for line in src.splitlines():
    k = line.split("=", 1)[0].strip()
    if k in new:
        out.append(k + "=" + new[k]); seen.add(k)
    else:
        out.append(line)
out += [k + "=" + v for k, v in new.items() if k not in seen]
sys.stdout.write("\n".join(out) + "\n")
' | docker exec -i "$BE" sh -c "umask 077; cat > $F.new && grep -q '^connection\.url' $F.new && [ \$(grep -c '^encryption\.\(key\|vector\)=' $F.new) = 2 ] && cp -p $F $F.bak-$ts && chmod 600 $F.bak-$ts $F.new && mv $F.new $F" \
  || { docker exec "$BE" rm -f "$F.new" 2>/dev/null || true; echo "rotation FAILED; the old file is unchanged" >&2; exit 1; }
echo "rotated (values not shown). Previous file kept in the volume: $F.bak-$ts (mode 600; delete it after the check below)"
if [ "$restart" = 1 ]; then
  docker restart "$BE" >/dev/null && echo "backend restarted; wait for healthy, then sign in (all sessions were signed out)"
else
  echo "restart the backend to load the new key: docker restart $BE   (signs every session out)"
fi
echo "undo: docker exec $BE sh -c 'cp -p $F.bak-$ts $F' && docker restart $BE"
