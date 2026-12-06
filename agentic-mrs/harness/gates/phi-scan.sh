#!/usr/bin/env bash
# Blocks realistic-looking PHI in tracked/new files outside src code paths that legitimately define formats.
# Synthetic data must use reserved ranges: SSN 000-/9xx-, phone 555-01xx, @example.(com|org) emails.
set -uo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd); cd "$root"   # project root (dev tree or agentic-mrs/ inside the distro)
if [ $# -gt 0 ]; then targets=("$@"); else mapfile -t targets < <(git ls-files -co --exclude-standard | grep -vE '^(LICENSE|NOTICE|plan(\.v0)?\.md|harness/gates/)'); fi
fail=0
for f in "${targets[@]}"; do
  [ -f "$f" ] || continue
  case "$f" in */harness/gates/*|harness/gates/*) continue;; esac
  # SSN-shaped values outside reserved test ranges (000, 666, 9xx)
  if grep -noE '\b[0-9]{3}-[0-9]{2}-[0-9]{4}\b' "$f" | grep -vE ':(000|666|9[0-9]{2})-' >/dev/null; then
    echo "FAIL $f: realistic SSN pattern"; fail=1; fi
  # emails not on example/test domains
  if grep -noE '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}' "$f" | grep -viE '@(example\.(com|org|net)|test|localhost|anthropic\.com|users\.noreply\.github\.com|openmrs\.org)' >/dev/null; then
    echo "FAIL $f: non-example email address"; fail=1; fi
done
[ $fail -eq 0 ] && echo "phi-scan: ok (${#targets[@]} files)"
exit $fail
