#!/usr/bin/env bash
# Claude Code PostToolUse hook (Edit|Write): fast per-file checks so agents get immediate feedback.
# Exit 2 sends stderr back to the agent; exit 0 = fine.
root=$(cd "$(dirname "$0")/../.." && pwd)   # project root (dev tree or agentic-mrs/ inside the distro)
file=$(python3 -I -c 'import json,sys; d=json.load(sys.stdin); print(d.get("tool_input",{}).get("file_path",""))' 2>/dev/null)
[ -n "$file" ] && [ -f "$file" ] || exit 0
case "$file" in "$root"/harness/gates/*|"$root"/plan*.md|"$root"/LICENSE|"$root"/NOTICE) exit 0;; esac
out=""
o=$("$root/harness/gates/phi-scan.sh" "$file" 2>&1) || out+="$o"$'\n'
case "$file" in "$root"/src/*)
  o=$("$root/harness/gates/sec-tags.sh" --changed "$file" 2>&1) || out+="$o"$'\n'
  case "$file" in *.java|*.ts|*.tsx|*.js|*.jsx|*.kt|*.py)
    head -n 15 "$file" | grep -q "Mozilla Public License" || out+="FAIL $file: missing MPL header (copy from NOTICE)"$'\n';;
  esac;;
esac
[ -z "$out" ] && exit 0
echo "$out" >&2; exit 2
