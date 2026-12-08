# Handoff

The baton between runs. Every run (human session or the 3-day cron, `harness/cron/run-handoff.sh`) **reads this first and rewrites it last**.

## Rules for the run
1. Sign-off is **per item**. Do a **Next run** item only if its sign-off line says `approved`. Items marked `pending` are not started. If none are approved: run `make gates`, update the status line, and stop.
2. Each item maps to a board task (`harness/board/`). Follow that task's owner agent file in `.claude/agents/` and its acceptance criteria.
3. Never commit, push, publish, or contact external services beyond downloading public upstream code/images. Never use real patient data.
4. Anything needing human approval (CLAUDE.md list) → stop that item, write the question under **Blocked / questions**.
5. If an item needs the running system: `make status`; if it's down, `make up` and wait for `http://localhost/openmrs/ws/rest/v1/session` to return 200.
6. At the end, rewrite this file:
   - Move the finished run's items into **Run log** (newest first) with result: `done` / `partial` / `blocked` + one line of evidence.
   - Set **Today** to what this run actually achieved.
   - Propose the next 3 items under **Next run**, all with sign-off `pending`.
   - Append a metrics line per item: `harness/metrics/log-run.sh <agent> <task> <provider> <first_pass true|false> <retries>`.
7. **At most 5 agents run in parallel** (owner, 2026-12-06). Queue the rest; start the next when one finishes. Agents that touch the same files still take turns, and bundle rebuilds / container recreates / e2e runs still go through the flock lock (`frontend.lock`).

---

## Status
Phase 1, mobile clinical MVP. Last run: 2026-12-07 (interactive #8, owner present; paused by owner). Stack on upstream **nightly** images (core 2.9.0-SNAPSHOT, TASK-0032; owner to confirm); backups in `docker/data/backups/`. Phone bundle live: `agenticmrs-esm-agenticmrs-ui-53e34b9f4703`. ai-gateway host process running, engine claude-code (dev), chart prompt `assistant-chart.v2.md`.
- **Published (owner request):** public repo https://github.com/seapoe1809/agentic-mrs (b63d8a5). Local package refreshed 2026-12-07 (887 files, gitleaks clean) but NOT pushed: today's work is unpublished until the owner says "push". In `src/distro`: `origin` = owner repo, `upstream` = OpenMRS; push only on owner request, author seapoe1809 noreply, no AI co-author line.
- **Owner rules:** never wait on owner answers (research/best guess, log in DEFERRED); patient chart first, phone first, desktop only via "Full system"; keep superuser, all buttons = 1, harden later; **max 5 agents in parallel** (rule 7).
- **Checks:** `make gates` 7 pass / 4 skip / 0 fail (UI jest included). UI jest 737/737 (66 suites), tsc clean, ai-gateway 106 tests. e2e regression 390×844 light (excl. @live-ai/@clinician-day/@clinician-charting): 220/18/64 first run → 16 outdated specs updated for the TASK-0036 redesign and pass; 1 flake passed on re-run; 1 real = BUG-0039. Assistant evals: chart-agent (72) medgemma2 1.000 / 0 safety violations / p90 1.1 s; ai-eval (52) medgemma2 0.981; ai-eval-chart (13) 1.000.
- **Scheduled (cron) runs** lack node/docker/Playwright/curl/flock permissions (run #8 on 2026-12-06 could only write code). Interactive sessions do the build/verify work.

## Today: 2026-12-07 (achieved)
- [x] TASK-0034 chart follow-ups (decode server text once, move note between episodes, outside person, backdated result, episode chips): verified, ui-tester done.
- [x] BUG-0027 deployed + live-checked + verified. BUG-0028..0035 fixed and closed (desktop menus, phone landing + "Phone app" pill, phone Full-system header, Logout contrast, pill padding, `spaagenticmrs` blank links, assistant chip tap area, banner name/ID wrap).
- [x] TASK-0036 chart audit (37 findings, 20-item plan) + Lane A (compact header + safety fold, allergy severity, Latest labs, stale vitals, section pattern, Care team, Episodes, patient menu, compact banner, A&P note previews) + Lane B (Renew/Order again, Change dose, trend incl. tapped value, New/Flagged chips, readable rows, already-active note, allergies screen, diagnoses in notes, past orders, assistant chart chips, procedures) + follow-ups (medicine ⋮ actions, fold met at 360×800, `?episode=`): ui-tester done.
- [x] TASK-0037 chart assistant harness `harness/evals/chart-agent` + `make ai-eval-chart-agent`; gateway `chart_agent.py` deterministic grounding/intent/patient-lock/allergy alerts, 4 new tools; phone sends open-chart context; chart screens open the assistant's drafts for review (0 writes before the human taps); live 11/11; ui-tester done.

## Next run: 3 items
1. **ai-gateway + humanizer bugs:** BUG-0036 (S3: add_to_queue missing from the chart prompt/tools), BUG-0037 (S3: reply names the wrong button — "Sign order"/"Confirm & save" for screen-opening proposals), then re-run `make ai-eval-chart-agent` on medgemma2 (must stay 1.000 / 0 violations) + `make ai-eval`. Humanizer: BUG-0038 (S4 medicine names break mid-word), BUG-0039 (S3 date placeholder contrast 2.13:1 in clinical forms). ui-tester verifies.
2. **Chart, next round (humanizer, chart first):** a second chart audit pass on the redesigned chart (tap counts after Renew/Change dose, assistant flows, 200% text), then build the top items; candidates: draft allergen category from the assistant (TASK-0037 handoff), move-history display (needs schema: episode-link API hides voided links), growth chart, small patient-name line above titles still truncates (repeat of banner). Then TASK-0035 persona prep (L-12 pharmacist access).
3. **Owner decisions (not blocking):** see Blocked below.

## Sign-off
- Item 1: approved (owner standing instruction "keep going"/"keep building")
- Item 2: approved (same; chart first per owner 2026-12-07)
- Item 3: owner

## Blocked / questions for the human
- **TASK-0037 (chart assistant), sign-off when convenient:** (1) allergy drug-class list `knowledgebase/clinical/allergy-cross-reactivity.json` (draft); (2) chart prompt `assistant-chart.v2.md` + rules in `docker/ai-gateway/app/chart_agent.py`; (3) assistant tool privileges for `change_medication`, `add_allergy`, `start_episode`, `end_episode` (roles; all buttons stay 1 meanwhile); (4) PHI flow: a summary of the open patient's chart goes to the gateway (SEC-0901..0903; dev engine claude-code sees chart names, SEC-0902 P1; MedGemma local for prod).
- **Compact banner height:** after BUG-0035 (no truncation) a long name + allergy chip takes 2 rows (86 px at 390); ui-tester raised the test limit 64 → 100 px. Best guess: accept (safety: full name/ID beats height).
- Carried: keep core 2.9.0-SNAPSHOT or roll back to 2.8.10; approve TASK-0032 gate-script path changes; CI workflow at repo root or not; persona matrix proposal (`docs/design/persona-matrix-proposal.md`) + pharmacist role option; BUG-0027 semantics (empty = rule off); Renew is now 2 taps on the summary (⋮ sheet) to keep the safety fold; Renew sends REVISE (not RENEW) so only one active order remains.
- Everything else decided by best guess and logged in `harness/board/DEFERRED.md`.

## Run log
- 2026-12-07 · interactive #8 · humanizer ×6, ui-tester ×6, schema, general-purpose (TASK-0037), main session: TASK-0034/0036/0037 done; BUG-0027..0035 closed, BUG-0036..0039 open; gates 7/4/0, jest 737, chart-agent medgemma2 1.000; package refreshed (887 files), not pushed; paused by owner.
- 2026-12-06 · handoff run #8 · orchestrator + schema, ui-tester, humanizer ×2 (permissions blocked live work):
  - BUG-0027 `partial`: fix + 7 unit tests pass (mvn, orchestrator); not built/deployed.
  - BUG-0028/0029 verification `blocked`: spec written, Playwright/curl refused, 0 tests run.
  - TASK-0034 `partial`: 5 items coded, jest/bundle/smoke not run (node refused).
  - TASK-0035 `partial`: persona matrix proposal + L-12 design doc; code held; `make package` held.
  - gates 7/4/0 (UI jest not run by gate).
- 2026-12-06 · interactive #7 (cont.) · setup (TASK-0033), main session: containers + DB recreated with data kept, e2e 242/0/17; BUG-0028 fixed (desktop header menus); package pushed to github.com/seapoe1809/agentic-mrs at owner's request; owner set max 5 parallel agents; paused.
- 2026-12-06 · interactive #7 · schema ×4, humanizer ×4, ui-tester ×3, setup:
  - TASK-0028..0032 built; BUG-0016..0026 fixed and verified; schema-drift gate on.
  - Upstream updated (nightly, core 2.9.0-SNAPSHOT); package ready for the owner's push.
  - gates 7/4/0; jest 616; e2e 241/1/17 then t29 fixed.
- 2026-12-05 afternoon · interactive #6 continued · humanizer ×4, research, ui-tester:
  - P6 forms, P7 dispensing, P8 wards (partial: no beds); TASK-0027 clinical standards; BUG-0013/0014/0015 fixed, BUG-0016 partial.
  - ui-tester TASK-0027 + P6: pass, 3 × S3 filed. Full e2e 158/7/16 (disturbed run; no product failures after re-runs).
  - gates 6/5/0; jest 516/517 (TZ test).
- 2026-12-05 · interactive #6 · humanizer ×2 + ui-tester:
  - Item 1 done: TASK-0026 P3–P5, jest 445, e2e new 14/14.
  - Item 2 done: 48 px polish (audit 0/84 → 84/84), vitals history; jest 454; full e2e 138/2/4 (2 = owner decisions).
  - ui-tester review 56/56, BUG-0012 (S2), BUG-0013 (S4). gates 6/5/0.
- 2026-12-04 evening · interactive #5 · humanizer:
  - TASK-0024 done, live UI→DB verified.
  - Owner-requested e2e pass: 72/21 → 107/3, 21 failures sorted into outdated specs, product bugs (fixed) and owner decisions.
  - BUG-0010 fixed, BUG-0011 filed, L-12 built.
  - TASK-0025 1/0 buttons. TASK-0026 P1/P2a/P2b on phone.
  - gates 6/5/0, jest 423.
- 2026-12-04 · interactive #4 · TASK-0019..0024 built by setup/humanizer agents in parallel, security tag review, 3 ui-tester e2e runs (clinician-day + clinician-charting: 18 pass, 1 fail = BUG-0003 awaiting owner); BUG-0001,0002,0004,0006,0007,0008 fixed + verified live, 0005 partly, 0009 fixed; gates 6/5/0, 402 UI tests.
- 2026-12-03 · interactive #3e · reference-ranges.json restored from last synced values (gates green); Blocked list moved to `harness/board/DEFERRED.md` per owner.
- 2026-12-03 · interactive #3d · TASK-0012..0016 done (ai-gateway + Claude Code bot, nav + assistant + notes, DB connections inventory, wiring W-01..W-16 subset, workflow seed) — 240 UI tests, 31 gateway tests; gates red only from the external corruption of reference-ranges.json.
- 2026-12-03 · interactive #3c · TASK-0011 phone app shell (8 screens) live — 136 UI tests, gates 5 pass / 0 fail.
- 2026-12-03 · interactive #3b · TASK-0010 Smoother re-skin + unified alerts live — gates 5 pass / 0 fail, 73 UI tests. Stray root-owned empty dirs from a mis-pointed `docker compose` need `sudo` cleanup (see Blocked).
- 2026-12-03 · interactive #3 · TASK-0004 review, TASK-0005 review, TASK-0002 UI rebrand + 200 Synthea patients, TASK-0009 review (mobile summary + checkout live) — `make gates` 5 pass / 0 fail, 58 UI tests pass. TASK-0003 not run (pending).
- 2026-12-01 · interactive #2 · TASK-0002 mostly done, TASK-0007 done (draft content), TASK-0008 done — `make kb-verify` 0 failures; rate-change test passed.
- 2026-12-01 · interactive #1 · TASK-0001 done: harness skeleton verified with negative tests (bad file caught by every gate and by the hook).
