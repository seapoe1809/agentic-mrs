# Board

One markdown file per task: `TASK-NNNN.md` (work) or `BUG-NNNN.md` (defects from ui-tester/security).
Status values: `todo` · `in-progress` · `review` · `blocked` · `done`. Can be mirrored to GitHub Issues (label `agent:<name>`) once a remote exists.

| Task | Owner | Status | Title |
|---|---|---|---|
| TASK-0001 | orchestrator | done | Harness skeleton, CLAUDE.md, day-one agents |
| TASK-0002 | setup | mostly done (UI rebrand + 200 Synthea patients 12-03) | Fork O3 distro, rebrand, `make up` + DB |
| TASK-0003 | schema | todo (unblocked: DB up) | Initial schema catalogue + ERD + drift gate |
| TASK-0004 | security | review | Baseline threat model + CI scanners |
| TASK-0005 | humanizer | review (design approval pending) | Mobile design tokens + first screen specs |
| TASK-0006 | orchestrator | todo | Seed eval cases for each day-one agent |
| TASK-0007 | setup | done (draft content) | Knowledgebase: work units, rates, modifiers, labs, credentialing |
| TASK-0008 | setup | done | Knowledgebase → OpenMRS automatic sync |
| TASK-0009 | humanizer | review (live) | First mobile screens: esm-agenticmrs-ui (summary, checkout) |
| TASK-0010 | humanizer | review (live) | Re-skin with "Smoother" design system (ADR 0004) |
| TASK-0011 | humanizer | review (live) | Native mobile app shell in Smoother: UI first, then wire, per screen |
| TASK-0012 | setup | review (live) | ai-gateway: Claude Code (dev) → Ollama → rules — ADR 0006 |
| TASK-0013 | humanizer | review (live) | Phone nav: top-left menu, assistant bot, patient bottom bar, notes |
| TASK-0014 | schema | review | DB connections inventory (68 connections, 92 tables) + wiring plan |
| TASK-0015 | humanizer | review (live) | Wire phone app: W-01,02,04,05,07,08,09,10,13,16 |
| TASK-0016 | setup | review | Seed workflow data (W-03) + phone search (W-11) |
| TASK-0017 | ui-tester | todo (approved) | Phone e2e: every function × every persona |
| TASK-0018 | setup + humanizer | todo (approved) | Assistant routes + does the work when asked (one-tap confirm for writes) |
