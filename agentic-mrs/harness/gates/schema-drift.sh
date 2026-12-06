#!/usr/bin/env bash
# Gate: schema-drift — owner: schema. Enabled by owner 2026-12-06.
# Live dev DB (information_schema) vs docs/schema/catalog.yaml, via docs/schema/tools/check_drift.py.
# Contract: exit 0 = pass, 1 = fail, 78 = SKIP (DB container not running).
cd "$(dirname "$0")/../.." || exit 1
exec python3 docs/schema/tools/check_drift.py "$@"
