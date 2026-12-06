#!/usr/bin/env bash
# Gate: kb-check — knowledgebase JSON is valid (codes, uuids, ranges, credential expiry vs status).
cd "$(dirname "$0")/../.." || exit 1   # project root (dev tree or agentic-mrs/ inside the distro)
python3 -I knowledgebase/sync/kb_sync.py --check | grep -v "^WARN"
exit "${PIPESTATUS[0]}"
