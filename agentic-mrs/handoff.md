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
7. **At most 7 agents run in parallel** (owner, 2026-12-15; was 5). Queue the rest; start the next when one finishes. Agents that touch the same files still take turns, and bundle rebuilds / container recreates / e2e runs still go through the flock lock (`frontend.lock`).

---

## Status
Phase 1, mobile clinical MVP. Last run: 2026-12-15/16 (interactive #11, orchestrator, owner "run the agents, max 7 shells, keep improving"). Stack on upstream nightly images (core 2.9.0-SNAPSHOT). Phone bundle last deployed 2026-12-16T10:56Z (deploys gated on tsc + full jest). ai-gateway host process running from docker/ai-gateway (`make ai-up`), engine claude-code (dev). Backups taken before every DB change today in `docker/data/backups/` (pre-task0046, pre-task0047, pre-task0048, pre-task0048-seed).
- **Published:** public repo https://github.com/seapoe1809/agentic-mrs. All work since 2026-12-07 is unpublished until the owner says "push".
- **Owner rules:** never wait on owner answers (research/best guess, log in DEFERRED); chart first, phone first; tag security only until prod; **max 7 agents in parallel** (rule 7).
- **Checks:** `make gates` 7 pass / 4 skip / 0 fail. UI jest **1455/1455** (115 suites), tsc clean. ai-gateway 199 tests. Assistant eval 75 cases: MedGemma 2 0.987 / 0 unsafe, claude-code 1.000. Chart-agent eval 160 cases: MedGemma 2 1.000 / 0 unsafe. Security register 101 open (P1 3, P2 67, P3 26, P4 5).
- **Tooling:** node via `docker run ... node:20-bookworm-slim` (repo mounted at its own path, `--user 1000:1000 --env HOME=/tmp --env TZ=UTC`); Playwright via `mcr.microsoft.com/playwright:v1.49.1-jammy --network host`. **Each ui-tester lane must use its own `--output` dir** (parallel lanes wiped the shared test-results folder). `log-run.sh` provider must be `cloud` or `local`. Frontend deploy: `npm run build` in the node container, then `docker compose --project-directory docker -f src/distro/docker-compose.yml -f docker/compose.agenticmrs.yml up -d --force-recreate --no-deps frontend`.

## Today: 2026-12-15/16 (achieved)
- [x] **TASK-0042 chart round 5** closed (ui-tester): dark + 200 % on 9 screens clean, t42 spec 12/12; BUG-0058 closed.
- [x] **TASK-0045 assistant round-5 intents** done: gateway routing + 32 eval cases (MedGemma 2 1.000 / 0 unsafe), phone offline rules, live walk 0 writes before the tap. Security reviewed (SEC-1196/1197 lowercase-name gap, tagged).
- [x] **TASK-0044 chart round 6**: audit + Lane A #1-#10 built and deployed, ui-tester verified (8/10 clean, 4 gaps → BUG-0068..0071). Lane B items mostly picked up as TASK-0047/0048/0049.
- [x] **TASK-0046 critical-result "who was told" record** (ADR 0010): obs group on the lab order, read-back rule (draft), phone switched; SEC-1121 removed; live verified.
- [x] **TASK-0047 Synthea long-history patients** (7, up to 510 encounters / 4150 obs) + loader fixes; `make seed-patients` healed 18 mis-coded conditions on the 200-patient set.
- [x] **TASK-0048 guardian relationship + phone + consent** (ADR 0012): Initializer config, phone side, seed; ui-tester 9/9 live; security complete (SEC-1191..1195, 1198, 1199).
- [x] **TASK-0049 chart speed**: safety reads first, staged Summary, progressive vitals history. Slow-3G Summary first useful screen 10.4 s → 4.5 s; vitals history 13 s → 4.5 s.
- [x] **BUG-0072** Latest vitals said "not recorded" for older readings → `$lastn` + age label; live verified.
- [x] **TASK-0018 assistant evals** 52 → 75 cases, gateway guards (dictation, named patient, drug order fields; SEC-0402 removed), "no write without confirm" jest for all 16 write tools. Status review.
- [x] **TASK-0003** catalogue now covers all 256 tables + column review + draft retention (ADR 0011). **TASK-0016**, 0014, 0015, 0024, 0025, 0026 closed; triage closed 10 more (TRIAGE-2026-12-15.md).
- [x] Bugs closed: BUG-0058..0064, 0066, 0067, 0069..0072. Security reviews ×3 (SEC-REVIEW-2026-12-15.md).
- [x] **TASK-0050 Phase 1 exit journey** (ui-tester): run 1 not met (72 taps, 6 steps out of thumb reach, results stale, order 25 taps). After BUG-0077..0086: **met except checkout payment** (BUG-0080, owner W-17/W-18): 55/56 taps, all 16 steps in the thumb zone, axe 0, targets ≥ 48 px. Tap budgets (incl. J6) await owner approval.
- [x] Later bugs closed live: BUG-0065, 0068 (system back under single-spa), 0073-0079, 0081-0086, 0088, 0089. Order lab + tablet 25 → 11 taps (drug-record prefill, chips, one basket). Docked visit-action bar + Queue tab (thumb-zone pattern). Default queue per role (config). Stale-cache fixes for Results and vitals history. Plurals. 200 % text fixes (kit-wide). Flaky jest causes fixed (cache leak, missing waitFor, CPU-load timeouts).
- [x] Speed/stability round closed live (verify10/11, 64-run matrix): BUG-0087 (staged summary slots, medicines +0.01-0.25 s after their read, CLS ≤ 0.0067), 0090, 0091, 0092, 0093 (queue read in first wave, dock paints once ~2.3 s slow 3G, 10 s fallback), 0094 (`?open=` sheet 12.7 s → 2.4 s slow 3G). Leftover verify10 patient voided.
- In flight (2026-12-16 ~09:00Z): round 7 lanes, see Run log.

## Next run (resume 2026-12-17): agents stopped by owner 2026-12-16 ~11:40Z, nothing running
Live: bundle 10:56Z (TASK-0052 phase 2, TASK-0056 parts 1-2, BUG-0099), gateway with HTTP/2 :8443, ai-gateway with TASK-0054 parts 1-2. Built but NOT deployed: BUG-0100/0101 + patient preload (src, jest 1471/1471 at build time), BUG-0102 loader failure state + top-nav CLS fix (docker/frontend boot files, frontend recreate only).
1. **Deploy** (gated tsc + full jest, no tester running): frontend recreate picks up both the src build and the boot files. Check `grep -c amrs-boot-phone` = 4 on index.html.
2. **Fix, then verify:** BUG-0103 (S2, 401 mid-save throws the user to login, entries lost, Today loads forever), BUG-0105 (S2, :80 medicines 4.39 s; may be fixed by the patient preload — measure first), BUG-0104 (S3, care plan / start episode read their own lost-reply save as someone else's), BUG-0106 (S3, h2 allergies +0.33 s; Low mount-time reads), CritK medicines 4.1 s (critical-result acks read now Low?), S4 copy "Diagnosis saved." / "Medicine stopped.". Chart-only chunks (~85 KB) preloaded on Today/Patients by the TASK-0055 preload list.
3. **TASK-0057 roles (owner-approved):** apply per TASK-0057.md steps (fresh backup, compose mount, backend recreate, REST check vs effective.json, reassign labtech/cashier), smoke, then ui-tester persona re-run; humanizer hides/explains buttons that now 403 and moves lab-only mode to the new lab role; module endpoint for own user property + own npub (SEC-1270). Pharmacist option (b) undecided.
4. **Verify remaining:** VERIFY14 untested list (queue, lab, ward, consent, family, immunization, appointments, attachments, typed result, 360 dark, discard prompts, BUG-0099, phase-1 regression); VERIFY15 untested list (tap-only parts, first assistant open, Latin-ext fonts, regression guard); BUG-0100/0101/0102 live.
5. **Owner "yes to all" (2026-12-16):** writing the approvals record was blocked by auto mode, so nothing it covers was acted on (gates incl. SEC-0482 scanner, clinical/billing sign-offs, eval expected outputs, gen_catalog patch, wiring plan W-06..W-21 incl. phone payment). Owner to re-confirm item by item or allow the record.
Tester bug-number collisions happened (BUG-0103/0104 overwritten; VERIFY15's re-filed as BUG-0105/0106): give parallel testers reserved number ranges.

## Sign-off
- Items 1-4: approved (owner "run the agents... keep improving", 2026-12-15; roles approved 2026-12-16)
- Item 5: owner to re-confirm

## Blocked / questions for the human
- **2026-12-16 MOST SERIOUS (security, owner decision: roles/privileges):** SEC-1270/1271 (P1): every clinical and front-desk role inherits `Privilege Level: High` (~305 privileges incl. Manage Providers, Edit Users, Edit User Passwords, Manage Roles, Manage Global Properties). Any staff login can set/swap any provider's messaging key and is close to admin. **Owner approved 2026-12-16: admin keeps everything; narrow all non-admin roles (TASK-0057, setup, backup first, ui-tester persona re-run).** See SEC-REVIEW-2026-12-16b.md.
- **2026-12-16 register blind spot:** 58 tag lines (6 distinct P1 ids: SEC-0002, 0125, 0470, 0902, 0213, 0482) sit outside the SEC-tag scan, so `make gates-prod` can't see them; widening the scan (SEC-0482) needs owner approval.
- 2026-12-15/16 additions (built as drafts unless noted, logged in DEFERRED):
  - **Gate changes awaiting approval:** widen the SEC-tag scanner to docker/, docs/, ai-gateway (SEC-0482; SEC-1186/1187/1188/1196/1201 are invisible to the register until then); schema-drift to fail on any uncatalogued table; e2e/a11y/visual gates (TASK-0017); TASK-0012 unit.sh gate change + host-network trade-off (SEC-0124).
  - **gen_catalog.py patch** (TASK-0003): auto mode blocked it; patch saved at `harness/board/proposed/gen_catalog-TASK-0003-proposed.patch` (not applied). Until applied, catalog.yaml shows retention TBD.
  - Retention draft (ADR 0011, sources cited from memory, verify DPDP Rules log minimum); Mermaid ERD instead of SchemaSpy.
  - Critical-result read-back rule + wording (lab director); guardian consent model, scopes, DPDP s.9 care exemption reading (privacy counsel); Hindi patient-paper wording (native speaker); paediatric weight staleness 30 d; "old vital" threshold (24 h, `staleVitalsHours`).
  - Assistant: 23 new TASK-0018 expected outputs; locked-chart rule refuses a named patient when the phone sent no name; read cards wait for one tap (ADR 0006 says reads run at once); finish targets open without a card tap? (they wait for a tap today).
  - "urgent" still prints on patient papers for critical labs (round 6 only banned it for BMI).
- 2026-12-13 additions (built as drafts, logged in DEFERRED):
  - Discharge summary content, and storing it as a visit note (SEC-1172) rather than its own encounter type.
  - Critical-result notification wording and the read-back rule (lab director). "Who was told" is kept in the order's `fulfillerComment` until there is storage for it (schema).
  - Lab-tech landing keyed on a stand-in role (SEC-1122; roles = owner).
  - The chart reads the whole inpatient list to find one patient's stay (SEC-1171).
  - Ward "vitals overdue" after 8 h. This is not an early-warning score; NEWS2 needs clinical sign-off.
  - Urine ACR range stays `draft` until clinical sign-off.
- 2026-12-10 (later):
  - Speed on first visit needs one of: an HTTPS gateway for HTTP/2 (SEC-0003), a Capacitor app that bundles the O3 shell, or Latin-only fonts (−150 KB, affects Hindi).
  - Medicine-review storage design and who may record (SEC-1001).
  - Critical list visible to the front desk (SEC-0981/0962).
  - add_immunization via assistant privileges.
  - Pentavalent doses stored as DTP on the scenario child (keep or re-record).
  - SBAR template wording.
  - Patient-facing visit summary wording.
- 2026-12-10 drafts (logged in DEFERRED):
  - Clinical content and licences: immunization schedule (UIP/CDC), WHO growth tables licence, allergy class list + override reasons, eGFR rule, Indian Rx header, take-home wording, head circumference, critical-ack words + 72 h window, BMI cut-offs.
  - Roles: pharmacist read access (BUG-0045), front desk can acknowledge criticals (SEC-0962).
- **TASK-0037 (chart assistant), sign-off when convenient:**
  - Allergy drug-class list (draft).
  - The chart prompt and `chart_agent.py` rules.
  - Assistant tool privileges.
  - PHI flow to the gateway (SEC-0901..0903; the dev engine claude-code sees chart names, SEC-0902 P1; MedGemma local for prod).
- **Compact banner height:** 2 rows (86 px) for a long name + allergy chip. Best guess: accept.
- **Carried:**
  - Core 2.9.0-SNAPSHOT vs 2.8.10.
  - TASK-0032 gate-script path changes.
  - CI workflow at the repo root.
  - Persona matrix proposal + pharmacist role option.
  - BUG-0027 semantics.
  - Renew = 2 taps on the summary; Renew sends REVISE.
- **Harness permissions (new):** scheduled/interactive runs can't reach node, `flock`, `curl`, or `log-run.sh` (the last only from subagents). Allow them, or bless the docker-node workaround and add a `make ui-test-docker` target. That is a Makefile change, so a human decides.
- Everything else decided by best guess and logged in `harness/board/DEFERRED.md`.

## Run log
- 2026-12-15/16 · interactive #11 · orchestrator + humanizer ×13, ui-tester ×7, security ×4, schema ×4, setup ×2, general-purpose (ai-gateway) ×2, orchestrator triage; ≤7 parallel:
  - TASK-0042 `done`, 0044 `done` (Lane A), 0045 `done`, 0046 `done`, 0047 `done`, 0048 `done`, 0049 `done`, 0026 `done`, 0015 `done`, 0016 `done`, 0018 `review`, 0003 `in progress` (catalogue complete, generator patch blocked).
  - BUG-0058..0074 filed/fixed; 0065 and 0068 reopened, in flight. Two combined deploys (00:39Z, 01:21Z). gates 7/4/0, jest 1198.
- 2026-12-13 · interactive #10 · orchestrator + humanizer ×2, schema, ui-tester:
  - TASK-0042 `partial`: 16/16 items built, jest 977/977, tsc clean, bundle deployed; ui-tester 11/12 at 390×844 light (BUG-0058), dark/200 % partly run.
  - TASK-0043 `done`: live REST re-check passed (1.2.1, lab-only filter, NCD program, SBAR type, urine ACR).
  - gates 7/4/0.
- 2026-12-10 later · interactive #9 · TASK-0040 `done` (cross-patient critical list + tile, vaccines, lab catalog), TASK-0041 `done` (chart audit #4, 17 items; item 17 performance partial), TASK-0042 audit written (code-path), TASK-0043 backend deployed; gates 7/4/0, jest 936, chart specs 134/0.
- 2026-12-09/10 · interactive #9 · BUG-0036..0053 closed; TASK-0035, 0038, 0039 `done`; MedGemma 2 chart-agent 1.000 / 0 unsafe; gates 7/4/0, jest 862+.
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
- 2026-12-16 ~09:00Z round 7 launched (6 lanes): ui-tester TASK-0017 persona write journeys (artifacts/ut-personas, prefix Zzpr); ui-tester review of TASK-0010/0011/0013/0021 (artifacts/ut-review4, prefix Zzrv); security review TASK-0018/0021 + sweep → SEC-REVIEW-2026-12-16.md; setup HTTP/2 TLS listener on a new gateway port (old port unchanged); humanizer TASK-0051 deep-link sheet skeleton + Android back on cold start (build only); orchestrator TASK-0006 agent eval seeds + TRIAGE-2026-12-16.md. No deploy until TASK-0051 lands and testers are idle.
- 2026-12-16 round 7 results: TASK-0006 → review (40 agent eval cases); TASK-0017 personas done (BUG-0095/0096); TASK-0010 review: human only, TASK-0011/0013/0021 done (BUG-0097/0098); SEC-REVIEW-2026-12-16 (TASK-0018/0021 pass dev; SEC-1220/1221); HTTP/2 live on :8443 (ADR 0013); TASK-0052 ADR 0014 + phase 1; TASK-0053 usability kit; TASK-0054 chart-data injection evals (3 leaks fixed in gateway, ai-reload done); TASK-0055 cold-start loader (blank 22-24 s → "Opening…" at 2.1 s); TASK-0051 + part 2. Deployed 09:42Z (tsc OK, jest 1416/1416, loader + route registry verified, h2 up).
- 2026-12-16 ~09:45Z round 8 launched (5 lanes): ui-tester VERIFY12 (0051, 0055, 0097/0098; artifacts/ut-verify12, Zzva), ui-tester VERIFY13 (0052 abort-after-response, 0095/0096; artifacts/ut-verify13, Zzvb), security SEC-REVIEW-2026-12-16b, humanizer TASK-0052 phase 2, humanizer TASK-0056 (h2 priority hints, bundle split, font subset). No deploy while testers run.
- 2026-12-16 round 8 results: VERIFY13 (TASK-0052 phase 1 live: one record on every lost-reply path; BUG-0095/0096 closed; BUG-0099 filed+fixed); VERIFY12 (TASK-0051 parts 1-2 mostly pass, BUG-0097/0098 closed, TASK-0055 live: "Opening…" at 2.1 s, allergies 34.6 s :80 / 31.2 s :8443; new BUG-0100/0101/0102); SEC-REVIEW-2026-12-16b (SEC-1270/1271 P1 role breadth → owner); TASK-0054 part 2 (SEC-1273/1274 fixed, ai-reload); TASK-0052 phase 2 + 401/5xx read-back fix; TASK-0056 parts 1-2 (h2 priority hints, chart summary 239 → 152 KB br, fonts 249 → 82 KB). Deployed 10:56Z (tsc OK, jest 1455/1455).
- 2026-12-16 ~11:00Z round 9 launched (4 lanes): ui-tester VERIFY14 (TASK-0052 phase 2 + BUG-0099; ut-verify14, Zzvc), ui-tester VERIFY15 (TASK-0056 speed both ports + CritK medicines delay; ut-verify15, Zzvd), humanizer BUG-0100/0101 + loader CLS + skeleton name, setup BUG-0102 loader failure state (staging only).
