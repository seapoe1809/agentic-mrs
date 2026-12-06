#!/usr/bin/env bash
# Gate: build — owner: setup. Validates the compose stack definition and the knowledgebase -> Initializer generation.
set -uo pipefail
cd "$(dirname "$0")/../.." || exit 1   # project root (dev tree or agentic-mrs/ inside the distro)
# Upstream distro: src/distro (dev tree) or .. (packaged as agentic-mrs/ inside the distro clone); override with DISTRO_DIR.
DISTRO_DIR="${DISTRO_DIR:-$( [ -f src/distro/docker-compose.yml ] && echo src/distro || echo ..)}"
[ -f "$DISTRO_DIR/docker-compose.yml" ] || { echo "FAIL build: no upstream docker-compose.yml in $DISTRO_DIR"; exit 1; }
docker compose --project-directory docker -f "$DISTRO_DIR/docker-compose.yml" -f docker/compose.agenticmrs.yml config -q || { echo "FAIL build: compose config invalid"; exit 1; }
python3 -I knowledgebase/sync/kb_sync.py > /dev/null || { echo "FAIL build: kb-sync failed"; exit 1; }
echo "build: ok (compose config valid, knowledgebase generated)"
