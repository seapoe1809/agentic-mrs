#!/usr/bin/env bash
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
#
# make package (TASK-0032): mirror this project into <upstream distro clone>/agentic-mrs/ so the distro repo =
# original upstream files + agentic-mrs/. Re-run before each push; the dev tree stays where it is.
# Usage: harness/scripts/package.sh [DEST]   (default: src/distro/agentic-mrs)
# File set = what git would commit here (tracked + untracked, minus every .gitignore rule) minus src/distro, plus a
# hard safety net for secrets/build outputs. rsync --delete-excluded keeps DEST an exact mirror.
set -euo pipefail
cd "$(dirname "$0")/../.."
SRC=$(pwd)
DEST="${1:-src/distro/agentic-mrs}"
[ -f src/distro/docker-compose.yml ] || [ -n "${1:-}" ] || { echo "package: no src/distro here (run from the dev tree, or pass DEST)" >&2; exit 1; }
[ "$(basename "$DEST")" = agentic-mrs ] || { echo "package: DEST must end in /agentic-mrs (rsync --delete safety)" >&2; exit 1; }
git rev-parse --is-inside-work-tree >/dev/null 2>&1 || { echo "package: needs the dev tree to be a git work tree (uses .gitignore rules via git)" >&2; exit 1; }
command -v rsync >/dev/null || { echo "package: rsync not installed" >&2; exit 1; }

# Safety net, applied even if a .gitignore rule is missing (secrets, build/test output, local runtime, licensed data).
NEVER='(^|/)(node_modules|dist|build|target|__pycache__|\.pytest_cache|\.harness-tmp|refdata-local|playwright-report|test-results)/|^src/distro/|^docker/data/|^tests/e2e/artifacts/|^knowledgebase/sync/generated/|^harness/cron/logs/|^\.claude/settings\.local\.json$|(^|/)\.env(\..*)?$|\.(pem|key|log|omod|trace\.zip)$|(^|/)\.personas\.local$'
LIST=$(mktemp); FILTER=$(mktemp); trap 'rm -f "$LIST" "$FILTER"' EXIT
git ls-files -co --exclude-standard -z | tr '\0' '\n' | grep -vE "$NEVER" | grep -vE '(^|/)\.env\.example$' > "$LIST" || true
git ls-files -co --exclude-standard -z | tr '\0' '\n' | grep -E '(^|/)\.env\.example$' >> "$LIST" || true   # placeholders only
[ -s "$LIST" ] || { echo "package: empty file list" >&2; exit 1; }
# rsync filter: include each listed file (wildcard chars escaped), all dirs, nothing else; prune empty dirs.
sed -e 's/[][*?\\]/\\&/g' -e 's|^|+ /|' "$LIST" > "$FILTER"
printf '%s\n' '+ */' '- *' >> "$FILTER"
mkdir -p "$DEST"
rsync -a --delete --delete-excluded --prune-empty-dirs --filter=". $FILTER" "$SRC"/ "$DEST"/

n=$(find "$DEST" -type f | wc -l); size=$(du -sh "$DEST" | cut -f1)
bad=$(cd "$DEST" && find . -type f | sed 's|^\./||' | grep -E "$NEVER" | grep -vE '(^|/)\.env\.example$' || true)
[ -z "$bad" ] || { echo "package: excluded paths leaked into $DEST:" >&2; echo "$bad" >&2; exit 1; }
echo "package: $DEST ($n files, $size). Next: harness/gates/phi-scan.sh + gitleaks on it, then commit/push from the distro repo."
