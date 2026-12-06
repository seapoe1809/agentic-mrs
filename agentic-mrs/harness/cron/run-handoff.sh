#!/bin/bash
# AgenticMRS handoff run. Cron fires daily at 23:00; this runs only if >= 3 days since last success.
# Usage: run-handoff.sh [--force]
export PATH="$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin:$PATH"
PROJECT_DIR="${PROJECT_DIR:-$(cd "$(dirname "$0")/../.." 2>/dev/null && pwd)}"   # this checkout (dev tree or agentic-mrs/)
LOG_DIR="$PROJECT_DIR/harness/cron/logs"
STAMP="$LOG_DIR/.last_success"
LOCK_FILE="/tmp/agentic_mrs.lock"

cd "$PROJECT_DIR" 2>/dev/null || { echo "[$(date '+%F %T')] Cannot access $PROJECT_DIR (drive not mounted?)"; exit 1; }
mkdir -p "$LOG_DIR"
exec >> "$LOG_DIR/handoff_$(date +%F).log" 2>&1

if [ "$1" != "--force" ] && [ -f "$STAMP" ]; then
    age=$(( ( $(date +%s) - $(cat "$STAMP") ) / 3600 ))
    [ $age -lt 70 ] && { echo "[$(date '+%F %T')] Last run ${age}h ago (<3 days), skipping."; exit 0; }
fi
exec 9>"$LOCK_FILE"
flock -w 600 9 || { echo "[$(date '+%F %T')] Another run holds the lock, skipping."; exit 0; }

DATE=$(date +%F)
PROMPT="Today is $DATE. You are the AgenticMRS orchestrator (.claude/agents/orchestrator.md). Read CLAUDE.md, then handoff.md, and follow the 'Rules for the run' in handoff.md exactly. For each approved Next run item, delegate to the owner subagent named in its board task (setup, security, humanizer, schema, ui-tester) and check its acceptance criteria and gates yourself. Run make gates at the end. Finally rewrite handoff.md as its rules say: Today = what this run achieved, 3 proposed Next run items, Sign-off = pending. Use $DATE for dates. Do not commit or push."

# Unattended permissions: file edits + a scoped set of shell commands. No git commit/push, no rm -rf.
# SEC[P2|AUTHZ|SEC-0011]: unattended agent gets Bash(python3 *)/docker/sed/curl + Edit/Write on all paths (incl. CLAUDE.md, gates, .claude/agents) = arbitrary code execution; approval is read from handoff.md which the same run rewrites (self-approval risk) — restrict tools, protect gate/agent paths, take sign-off from a human-only channel
ALLOWED='Read,Edit,Write,Glob,Grep,Agent,Bash(make *),Bash(docker *),Bash(docker compose *),Bash(git clone *),Bash(git -C *),Bash(git status*),Bash(git diff*),Bash(git log*),Bash(git remote *),Bash(git submodule *),Bash(harness/*),Bash(./harness/*),Bash(python3 *),Bash(java *),Bash(npm *),Bash(npx *),Bash(curl -fsSL *),Bash(ls *),Bash(cat *),Bash(head *),Bash(tail *),Bash(mkdir *),Bash(cp *),Bash(mv *),Bash(find *),Bash(grep *),Bash(sed *)'

attempt=1; max=3
while [ $attempt -le $max ]; do
    echo "[$(date '+%F %T')] handoff run: starting Claude (attempt $attempt/$max)"
    out=$(claude -p "$PROMPT" --permission-mode acceptEdits --allowedTools "$ALLOWED" 2>&1); code=$?
    echo "$out"
    if [ $code -eq 0 ]; then
        date +%s > "$STAMP"; echo "[$(date '+%F %T')] handoff run: finished OK"; exit 0
    fi
    if echo "$out" | grep -qiE "rate limit|usage limit|429|limit reached|overloaded"; then
        echo "[$(date '+%F %T')] usage limit hit, sleeping 3h"; sleep 10800; attempt=$((attempt + 1))
    else
        echo "[$(date '+%F %T')] FAILED exit $code (not a rate limit)"; exit $code
    fi
done
echo "[$(date '+%F %T')] gave up after $max attempts"; exit 1
