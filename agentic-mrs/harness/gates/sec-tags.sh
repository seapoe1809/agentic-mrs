#!/usr/bin/env bash
# Security tag gate (plan §5). See .claude/skills/sec-tag/SKILL.md
exec python3 -I "$(dirname "$0")/sec_tags.py" "$@"
