#!/usr/bin/env bash
# Gate: unit — owner: setup. Contract: exit 0 = pass, 1 = fail, 78 = SKIP (nothing to check).
# Runs the ai-gateway unit tests (TASK-0012; stdlib unittest + PyYAML) and, when Node + node_modules are present,
# the mobile UI module's jest suite (`make ui-test`; skipped with a note otherwise, e.g. CI without `make ui-build`).
set -uo pipefail
cd "$(dirname "$0")/../.." || exit 1   # project root (dev tree or agentic-mrs/ inside the distro)
[ -d docker/ai-gateway/tests ] || { echo "SKIP unit: no unit suites"; exit 78; }
python3 -c "import yaml" 2>/dev/null || { echo "FAIL unit: PyYAML missing (pip install PyYAML==6.0.2)"; exit 1; }
out=$(cd docker/ai-gateway && python3 -m unittest discover -s tests -t . 2>&1) || { echo "$out" | tail -30; echo "FAIL unit: ai-gateway"; exit 1; }
ui=src/frontend/esm-agenticmrs-ui; uimsg="ui: not run (needs npm + make ui-build)"
if command -v npm >/dev/null && [ -d "$ui/node_modules" ]; then
  uiout=$(cd "$ui" && npm test --silent 2>&1) || { echo "$uiout" | tail -30; echo "FAIL unit: esm-agenticmrs-ui"; exit 1; }
  uimsg="ui: ok"
fi
echo "unit: ok ($(echo "$out" | grep -oE 'Ran [0-9]+ tests') ai-gateway; $uimsg)"
