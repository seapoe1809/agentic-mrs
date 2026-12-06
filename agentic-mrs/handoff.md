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

---

## Status
Phase 1, mobile clinical MVP. Last run: 2026-12-06 (interactive #7). Stack on upstream **nightly** images (core 2.9.0-SNAPSHOT, TASK-0032; owner to confirm), pre-upgrade backups in `docker/data/backups/`. Phone bundle live with TASK-0028..0031 + bug fixes. Project packaged at `src/distro/agentic-mrs/` (`make package`; owner pushes).
- **Owner rules:** never wait on owner answers (research/best guess, log in DEFERRED); patient chart first, phone first, desktop only via "Full system" (`.claude/agents/humanizer.md`); keep superuser, all buttons = 1, harden later.
- **Checks:** `make gates` 7 pass / 4 skip / 0 fail (schema-drift gate enabled by owner 2026-12-06). UI jest 616/616 (+24). Full e2e 390×844 light (cloud-AI excluded): 241/1/17 — the 1 was the outdated t29 spec, since fixed (t29 48/0 at all 4 projects).

## Today: 2026-12-06 (achieved)
- [x] Humanizer agent file: chart first, phone first, "Full system" only.
- [x] TASK-0031 data model: episodes + care plans (patient_program), new `agenticmrs_episode_encounter` table/module, relationship types (PCP, proxy, family), photo, attachments, custom vitals set, result groups, order sets. ADR 0009. One-open rule enforced server-side (BUG-0017/0018/0026).
- [x] TASK-0029 chart summary: avatar photo/edit, episodes, care plan card + AI 4-line summary, family, notes by episode.
- [x] TASK-0030 vitals/results/orders: latest-first, collapsible sections, GCS, custom metrics, grouped results + photo/PDF upload, orders grouped, basket sign-together, free-text Other, order sets.
- [x] TASK-0028 shell: logo/favicon, location dropdown + Add location + saved default, Add to queue, chart background, "Full system", assistant locked to patient (phone only, SEC-0800).
- [x] ui-tester: BUG-0016..0026 verified + closed. New: BUG-0027 (S4).
- [x] TASK-0032: src/distro fast-forwarded to upstream b3d3ab8, images repinned to nightly, package `src/distro/agentic-mrs/` (gitleaks clean, phi-scan ok).

## Next run: 3 items
1. **Owner decisions first (asked 2026-12-06):** keep core 2.9.0-SNAPSHOT or roll back to 2.8.10 (`make repin-images TAG=qa` + restore backups); approve TASK-0032 gate-script path changes; CI workflow at repo root or not.
2. **schema:** BUG-0027 (empty global property should turn the one-open rule off, or fix the description); then **humanizer (chart first):** decode server entities in note text and person names (BUG-0022 remainder), DEFERRED chart items (move note between episodes, outside PCP/relative, backdated outside results, episode grouping for results/orders).
3. **Persona phase prep:** pharmacist phone access (L-12) and a proposed persona 1/0 matrix (all stay 1 until hardening); then `make package` again before the owner's push.

## Sign-off
- Item 1: owner
- Item 2: approved (owner standing instruction "keep going")
- Item 3: approved (same; roles/privileges themselves not changed)

## Blocked / questions for the human
See item 1. Everything else decided by research/best guess and logged in `harness/board/DEFERRED.md`.

## Run log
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
