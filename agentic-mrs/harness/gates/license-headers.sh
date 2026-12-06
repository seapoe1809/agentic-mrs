#!/usr/bin/env bash
# Every source file under src/ must carry the MPL 2.0 (+ Healthcare Disclaimer) header in its first 15 lines.
set -uo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd); cd "$root"   # project root (dev tree or agentic-mrs/ inside the distro)
fail=0; n=0
while IFS= read -r f; do
  n=$((n+1))
  head -n 15 "$f" | grep -q "Mozilla Public License" || { echo "FAIL $f: missing MPL header (see NOTICE)"; fail=1; }
done < <(find src -type f \( -name '*.java' -o -name '*.ts' -o -name '*.tsx' -o -name '*.js' -o -name '*.jsx' -o -name '*.kt' -o -name '*.py' \) \
          -not -path '*/node_modules/*' -not -path '*/dist/*' -not -path '*/target/*' -not -path 'src/distro/agentic-mrs/*' 2>/dev/null)
[ $fail -eq 0 ] && echo "license-headers: ok ($n files)"
exit $fail
