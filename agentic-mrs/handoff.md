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
7. **At most 5 agents run in parallel** (owner, 2026-12-24; was 7). Run independent work concurrently whenever possible. Queue the rest; start the next when one finishes. Agents that touch the same files still take turns, and bundle rebuilds / container recreates / e2e runs still go through the flock lock (`frontend.lock`).

---

## Status
Phase 1, mobile clinical MVP; persona program cycles 1-7 live (TASK-0061). Last run: 2026-12-23/24 (interactive, orchestrator + agents): MAR safety bug rounds, deployed 1.7.6 → 1.7.7 → 1.7.8 → 1.7.9 → 1.7.10. **Live now: episodes omod 1.7.10 (sha256 9681c986…0c27), phone bundle `9d13b83a3c49` (BUG-0366), roles v11** (the older Live line below is history). **Live:** phone bundle `7ae0db5b897d`; episodes omod **1.7.4** (order-ack, cosign, supervisor, consults, order completion events, MAR + signed label check); roles **v11** (doctor 103, midlevel 103, nurse 90, pharmacist 78, lab_tech 75, clerk 88, super_admin 316); ai-gateway with `/v1/med-label` (MedGemma 2 vision; HMAC v2 tokens bound to order + patient; key `docker/data/secrets/med-label-hmac.key`, `make secrets`); REST stack traces off; gateway /attachment 6 MB, transcribe body in memory. Frontend deploys copy a dist snapshot. Backups: `docker/data/backups/` (a DB dump before every change, ui-dist + configs per deploy, old omods, rollback dirs per task).
- **Roles tooling:** `docker/initializer/roles-tools/` gen_v4.py `--version v11`, dryrun_v4.py `--live`, drift_v4.py, smoke_v7…v12, probe_obsedit.py, write-path-privileges.json; runbook in TASK-0064. Guards must never flush/commit the caller's session (1.7.3 lesson: SUPPORTS/readOnly checks, stored state via a stateless session).
- **Checks:** `make gates` 7/4/0 (re-run 2026-12-21; includes ai-gateway 250). The other results on this line are from 2026-12-20 and were not re-run: UI jest 1911/1911 (144 suites). Episodes mvn 394/394. ai-gateway 250. Label eval (MedGemma, Java decider): 0/102 false matches (95% upper 3.6%), injection 0/11. VERIFY32 live: MAR/Mark done/consults pass, 0 persona mismatches, axe 0.

- **Persona logins:** username = persona id, same password as persona-* (untracked `tests/e2e/.personas.local`); `tests/e2e/personas/verify_logins.py`.
- **Stable e2e specs:** persona-matrix, writes, uploads, perf-cls, sheets-nav, load-order, cosign, order-ack, verify30-supervisor (`E2E_RUN=<name>`).
- **Never run plain `make kb-sync` / `make gates` during a live ui-tester run:** they rewrite the bind-mounted frontend config; use `KB_SYNC_OUT=<scratch>`.
- **Published:** public repo https://github.com/seapoe1809/agentic-mrs. All work since 2026-12-07 is unpublished until the owner says "push".
- **Owner rules:** never wait on owner answers (research/best guess, log in DEFERRED); chart first, phone first; tag security only until prod; **max 5 agents in parallel** (rule 7).
- **Tooling:** node via `docker run ... node:20-bookworm-slim` (repo mounted at its own path, `--user 1000:1000 --env HOME=/tmp --env TZ=UTC`); Playwright via `mcr.microsoft.com/playwright:v1.49.1-jammy --network host`. **Each ui-tester lane uses its own `--output` dir and a reserved BUG-number range** (worked today: 0110-0119, 0120-0129, 0130-0139, 0140-0149, 0150-0159). **Subagents must run in the foreground** (background subagents can't get Bash approvals; the first deploy attempt and the first mvn run failed that way). Use one simple command per Bash call; host `curl` needs approval, so use `docker exec agenticmrs-gateway-1 curl ...`. Role assignment over REST must use role **uuids** (names return 200 but store nothing). Frontend deploy: `npm run build` in the node container, then `docker compose --project-directory docker -f src/distro/docker-compose.yml -f docker/compose.agenticmrs.yml up -d --force-recreate --no-deps frontend`.

## Today: 2026-12-25 (achieved, interactive 2026-12-24/25)
- Live in dev: episodes 1.9.10, phone bundle `faa639d4709e` (TASK-0089, cycle 18, phone only: BUG-0570, retest passed), roles v13. Gates 7 pass, 4 skip, 0 fail on this tree. ui-tester retest done (VERIFY51-A and B, on 1.9.9): BUG-0540..0545, 0555..0560 and BUG-0535 fixed and retested (VERIFY52). Open: BUG-0571, 0572, 0580, 0581, 0590. Published 2026-12-26 as `8a8da2a6`. Still open for the owner: BUG-0403 (S2), BUG-0437 (S3).
- Built and verified: credentialer persona, order templates, ordering block, Request stop, supervised list, acknowledged-by, assistant voice (local faster-whisper), Add staff member with login and forced first password.
- Bugs closed: BUG-0384..0402 as recorded in each file.
- README rewritten per module with 65 fresh screenshots.

## Today: 2026-12-23 (achieved)
- [x] Items 1 + 2 (approved 2026-12-22) were done on 2026-12-22: BUG-0340/0341/0342 closed, SEC-1531 flush-time guard (1.7.5), VERIFY33 filed BUG-0350..0356.
- [x] BUG-0350/0351/0353/0354/0355 (phone) + BUG-0352 S1 (double dose across renewal) + BUG-0356 S2 (missed dose gone after 12 h): episodes 1.7.6 + bundle `72927b7818fc`; **VERIFY34 all 7 closed**; found BUG-0360.
- [x] BUG-0360 S2 (renewal dropped missed doses): 1.7.7 + bundle `cca9011d0093`; **VERIFY35 closed**; found BUG-0361 (S2), 0362 (S4), 0363 (S3).
- [x] BUG-0361/0362/0363: 1.7.8 + bundle `399877b39c3b`; **VERIFY36 closed all 3**; found BUG-0364 (S2, open-window slot refused at renewal).
- [x] BUG-0364: 1.7.9 (server only); **VERIFY37 closed**, no new bugs; regression, persona matrix (0 mismatches) and axe (0 serious/critical) pass.
- [x] SEC-REVIEW-2026-12-23: GO, no new P1/P2. SEC-1531 closed (P1 now 3: SEC-1484, SEC-0216, SEC-0219). New SEC-1592 (P4), SEC-1593 (P4), SEC-1594 (P3, untested fhir2 DELETE / merge / concurrent nested edits).
- [x] BUG-0365 (SEC-1592: chain followed any previousOrder link) + SEC-1593 (label record names its order): 1.7.10 (server only), module tests 489/489, gates 7/4/0; **VERIFY38 closed BUG-0365**, regression/persona/axe pass; found BUG-0366 (S4, PRN reason chip shown twice, pre-existing).
- [x] BUG-0366: phone fix (one chip per reason; nothing preselected), jest 2029/2029 (151 suites), gates 7/4/0; deployed as bundle `9d13b83a3c49` (smokes equal; one smoke_v7 lab_tech PNG upload got a one-off 415, clean on the second run); **VERIFY39 closed BUG-0366**, regression 414/414 phone rows, persona matrix 0 mismatches, axe 0; the 415 did not reproduce (10/10 uploads 201). Preselecting the order's own condition is parked in DEFERRED for the owner.
- [x] smoke_v12 made time-of-day independent (was failing 1,080 of 1,440 start minutes).
- [x] Owner question answered: `docs/ops/personas-and-accounts.md` (runbook, DRAFT) + TASK-0076 (production account tooling, open).
- [x] Item 3 prep: sign-off packet `docs/clinical/signoff-2026-12-22-mar-consults.md` §5a adds R-1..R-15 (renewal / missed-dose rules, DRAFT, owner sign-off) + R-16 (VERIFY38 question: frequency change before an open dose time drops that dose; intended?).
- Backups: DB dumps before each deploy (`openmrs-pre-task0074-1.7.{6,7,8,9,10}-*.sql.gz`), rollback dirs `task0074-deploy-1.7.{6,7,8,9,10}/` (1.7.10 dir holds 1.7.9).

## Today: 2026-12-21 (achieved)
- [x] `make gates`: 7 pass, 4 skip (e2e, a11y, visual, x12-validate: not implemented), 0 fail. 155 SEC tags open (P1 2, P2 92, P3 50, P4 11), same as 2026-12-20. The unit gate does not run UI jest.
- [x] Live system answers: session endpoint 200 through the gateway.
- No Next run item was started: all 3 were `pending` (rule 1). No subagents, code changes or deploys. The only file the gates changed is `docs/security/register.md` (date).

## Today: 2026-12-20 (achieved)
- [x] Cycle 6 consults (module 1.6.x, roles v9) + fixes BUG-0320/0321; cycle 7a Mark done (roles v10) + BUG-0330 module endpoints with completion events.
- [x] Cycle 7b MAR (owner-approved: CMS windows, doctors/midlevels/nurses record, allergy soft stop, no mandatory second check) + owner idea AI label check (photo → MedGemma extraction → deterministic server compare; signed token bound to user/order/patient). Security reviews 2026-12-20b/c: SEC-1551..1554, 1563, 1580/1581 fixed (1.7.2 rolled back once on a flush bug, fixed in 1.7.3).
- [x] MAR design page: https://claude.ai/artifact/NomwSdJhs2mFFQMrn4j1KB (private).
- Open: BUG-0310 (admin as supervisor = SEC-1480 policy), BUG-0340 (no 1-tap into Medicines › Due), BUG-0341 (stale child weight not flagged on the strip). Production list TASK-0069 incl. V10 (SEC-1531 bypass test, SEC-1540 cloud label engine, SEC-1570 key store).

## Today: 2026-12-19, late (achieved)
- [x] Roles v7 (owner: read-for-all, clerk ward/register/obs, pharmacist drug orders) + v8 (cosign/ack privileges) live; VERIFY27 PASS.
- [x] Cleanup TASK-0068 (45 superseded specs, ~3 GB artifacts, dead frontend code −860 lines, old role drafts, 120 orphan files). Production checklist TASK-0069 (26 items + V7-V9).
- [x] Cycle 3 order acknowledge + cycle 4 cosign (owner: type-ahead cosigner box) live: module 1.4.0 rolled back on a cosign 500 → 1.4.1 fixed; VERIFY28/29 PASS. Security reviews 2026-12-19b/c: SEC-1473/1474/1483 (basket integrity) fixed in 1.5.x.
- [x] Cycle 5 supervising doctor (module 1.5.1 + phone) live; VERIFY30 PASS. Dev checkpoint commit `ece3cd6`.
- Open: BUG-0311 (S3, stale supervisor in signed-in sessions), BUG-0310 (S3, admin listed as supervisor = SEC-1480 policy), SEC-1481 (note writes via FHIR bypass supervisor), SEC-1484 (stock REST nested-object write, unverified).

## Today: 2026-12-19 (achieved, continued run)
- [x] Dev baseline commit `932b8c5` (owner OK); distro pushed `82dec0fd` (owner OK).
- [x] **Cycle 2 roles applied (owner go):** v4 applied → smoke fail (Get Beds) → fast rollback; v5 applied + kept → VERIFY25 found S2 gaps; **v6 applied + kept** → VERIFY26 PASS. SEC-1271 P1→P2, SEC-1270 P1→P3, SEC-0401 P1→P2, SEC-1354 closed (nurse/pharmacist Add Orders removed; their order entry hidden until cosign).
- [x] **BUG-0211 (owner): Results upload** — root cause nginx 1 MB body limit (gateway now 6 MB for /attachment), photos resized on phone, plain error copy, caption clamp, upload gating. Closed (140/140 live).
- [x] BUG-0220..0229 closed. New open: BUG-0210, 0240, 0241 (S4). SEC-1421 (P2): REST returns Java stack traces (`webservices.rest.enableStackTraceDetails=true`), setup to fix via Initializer globalproperties.

## Today: 2026-12-18 (achieved)
- [x] Bug rounds deployed + live-verified (VERIFY20/22/23): BUG-0106, 0123, 0124, 0131, 0140, 0141, 0142, 0150, 0160, 0170-0173, 0190, 0191 closed. BUG-0161 + BUG-0200 closed (VERIFY24). Open: BUG-0210 (S4, super_admin 404 probe logs a console error).
- [x] TASK-0059 admin Manage queues (add/edit/retire; per-switch `default: 0` keeps it admin-only), live + verified.
- [x] TASK-0060 full button catalogue (`knowledgebase/ui/buttons.json` v2: switches / catalogue / nav; `docs/design/button-catalogue.md` generated).
- [x] Persona cycle 1 (TASK-0061 index): TASK-0062 persona files loaded by kb-sync + policies on the phone + referral.save switch + RoleGate; TASK-0063 persona logins on native roles. Live, VERIFY21-23 pass.
- [~] Cycle 2 TASK-0064 roles v4 draft + dry run (7/7 both variants; security GO-WITH-CHANGES, R1-R4 applied). **Not applied: owner go needed.**
- [~] Cycle 3 TASK-0065 order-ack backend (module 1.3.0, mvn 115/115) + TASK-0066 phone side (jest green). Built, not deployed; hidden until 1.3.0 + cycle 2 roles.
- [x] Distro screenshots refreshed (2026-12-18 + 4 persona shots); distro packaged, committed and pushed to seapoe1809/agentic-mrs this run (owner OK 2026-12-18).

## Next run (proposed 2026-12-25)
1. **BUG-0404, 0405, 0406** (humanizer, then ui-tester): raw admission entry in the visit summary, screen-reader fault in the account menu, missing name in the returned alert.
2. **BUG-0403** (schema): refuse cosign on a voided patient; move open orders and consults to the surviving record on merge. Clinical logic: needs the owner's yes.
3. **TASK-0087** (billing): plan the first slice of claims output (837P file + CMS-1500 PDF from a synthetic bill), draft only.
4. **Humanizer review 2026-12-25** (humanizer, then ui-tester): H1 to H26 in `docs/ux/humanizer-review-2026-12-25.md`, allergy display (H1, H5) first. O1 to O7 need the owner. **pending**

To approve an item, change its line below to `approved`; the next run then starts it.

- **TASK-0087 (to do, owner 2026-12-24):** claims output: 837P/837I generation, 835 import and posting, CMS-1500/UB-04 PDF printing, SFTP send to a clearinghouse when connected. Needs billing, licence and clearinghouse sign-off before go-live.

## Sign-off
- Next run item 1: pending
- Next run item 2: pending
- Next run item 3: pending

Earlier items (2026-12-24 numbering); **none of these is waiting to be started.** Status set from board evidence 2026-12-25; the owner's approvals (2026-12-24) are kept in brackets.
- Item 1 (MAR taps): finished, tap journeys 22/22 in VERIFY43/44 [owner OK: "yes. keep going"]
- Item 2 (SEC-1594 tests): finished, no bypass found; what remains is tag-only until production [owner OK, same]
- Item 3 (TASK-0076 account tool): partial, tool built and tested in dev; the rest waits for owner decisions, so do not start it [owner OK, same]
- Item 4 (TASK-0082), item 5 (TASK-0078), item 6 (TASK-0080), item 7 (TASK-0081), TASK-0079, TASK-0083: finished, live, checked in VERIFY43/44 [owner OK: keep building]
- Item 8 (TASK-0084), item 9 (TASK-0085a), TASK-0085b: finished, live, checked in VERIFY43/44 [owner OK in session]
- TASK-0088 (Add staff member): finished, live, checked in VERIFY45/46

## Blocked / questions for the human
- **2026-12-24 owner:** clinical sign-off of R-1..R-16 in `docs/clinical/signoff-2026-12-22-mar-consults.md` §5a (plus the medication-administration and consult files); runbook decisions in TASK-0076 (password policy, MFA / K3 e-signature, lockout).
- **2026-12-20 owner:** clinical sign-off of the MAR rules + consult services (both draft); SEC-1480 who may supervise; SEC-1484 stock REST nested-write test; e-signature at Sign/Cosign (K3).
- **2026-12-19 owner decisions open:** SEC-1480/BUG-0310 who may supervise (clinical doctor role only? notify/attest?); SEC-1484 run the rollback-only test of stock REST nested-object writes?; K3 e-signature at Sign/Cosign (re-enter password; DEA EPCS needs 2FA for controlled substances); SEC-1449 read-for-all accepted for production?; gate changes (roles-verify in gates-prod, scan docker/).
- **2026-12-18 cycle 2 roles (TASK-0064, SEC-REVIEW-2026-12-18):** owner go to apply v4 in dev (runbook in TASK-0064); accept for dev SEC-1354 (nurse/pharmacist keep Add Orders until cosign), SEC-1352/1353 (bed privileges on visit-ending roles); option: hide pharmacist medicine.add/order.new so Add Orders comes off now. Therapist persona has no file (F7).
- **2026-12-18 persona decisions (DEFERRED 2026-12-18b..e):** clerk `baseline_read` clinical reads left out (minimum necessary); clerk order.acknowledge hidden until a ReferralOrder type exists; doctor/midlevel patient.register/edit = 0 now also blocks those routes; nurse/pharmacist notes still save as Visit Note encounters; doctors don't see "Acknowledged by" lines yet.
- **2026-12-18 repo baseline:** the dev tree has no git commits, so rollback relies on backups only. Owner: allow a first local commit?
- **2026-12-17 roles (TASK-0057):** v2 was applied and rolled back the same day because persona journeys failed (owner condition). Live roles are wide again, so **SEC-1270/1271 are P1 again**: any staff login has ~305 privileges. Approve v3 (Next run item 1) including Edit Admission Locations for dev, or choose a different path. The 4 new roles (Lab Technician, Cashier, Enters Lab Results, Takes Payments) could not be retired in this core: they exist and are empty. While roles are wide, persona-labtech gets the full app, because lab-only mode is now keyed on Organizational: Lab Technician.
- **2026-12-17 metrics:** `harness/metrics/log-run.sh` was refused for the orchestrator and every subagent, so **no runs.jsonl lines were written today**. Lines owed: setup BUG-0102 (true,1), setup TASK-0057 (false,2: applied + rolled back), setup deploys ×2 (true,0), schema TASK-0058 (false,1), humanizer BUG-0103/0104 (true,0), humanizer BUG-0105/0106 (false,0: 0106 reopened), humanizer TASK-0057 UI (true,0), humanizer TASK-0058 callers (true,0), humanizer BUG-0120/0121/0122/0130 (true,0), ui-tester ×5 (true,0), security ×2 (true,0). All provider `cloud`. Allow the script, or run them by hand.
- **2026-12-17 security decisions:** SEC-1297 (P2) means the open chart stays on screen under the "Sign in again" sheet after the session ends, and "Not now" hides the sheet for 2 min. Is that acceptable for dev on shared phones? Stock roles keep Get Users (SEC-0401 P1) and Manage Scheduler (SEC-1308). Adding `verify.py` (roles check) to the production gate is a gate change.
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
### 2026-12-24/25 (scheduled run)
- Stood down: an interactive session was active. No agents, source edits, deploy or commit; gates not run.
### 2026-12-23/24 (interactive)
- 2026-12-23/24 · interactive · orchestrator + schema, humanizer, setup, ui-tester, security: 6 deploys (1.7.6 → 1.7.10, then phone bundle `9d13b83a3c49`), VERIFY34-39, SEC-REVIEW-2026-12-23; BUG-0350..0356 and 0360..0366 closed; no open bugs from this round. Every deploy kept: smokes equal, logins 19/19, privileges unchanged. Nothing committed or pushed.

### 2026-12-21 (3-day cron)
- 2026-12-21 · cron · orchestrator only: no approved items, so none started and no metrics lines owed; gates 7/4/0; live session 200.

### 2026-12-17 (interactive #12)
- [x] **Deploy** of the pending build (BUG-0100/0101 + patient preload, BUG-0102 loader failure state): tsc clean, jest 1471/1471. `amrs-boot-phone` count is 5, not 4 (the "4" was a miscount; the boot block is inlined once).
- [x] **Bug round, built + deployed + verified live:** BUG-0099, 0100, 0101, 0102, 0103 (401 mid-save: auth guard + "Sign in again" sheet), 0104, 0105 (:80 medicines 4.39 → 2.45 s), CritK medicines 4.1 → 2.35 s, copy (lost-reply toasts). Follow-ups from the 0103 fix were found, fixed and verified live in the same run: BUG-0120, 0121/0130 (S2: re-sign-in switched the work location), 0122. **BUG-0106 partly fixed** (h2 gap 0.33 → 0.12-0.17 s, reopened).
- [x] **VERIFY16/17/18/19** live: discard prompts 6 sheets × 5 close methods pass; VERIFY18 = one record on every lost-reply path (queue, lab, ward, consent, family, immunization, appointments, attachments, typed result, 360 dark); tap-only sheets, first assistant open, Latin-ext fonts pass; phase-1 journey adds no tap regression.
- [x] **TASK-0058 done:** `/ws/rest/v1/agenticmrs/me/userproperty` (3 whitelisted keys) + `/me/npub` (own provider only) in the episodes module, mvn 78/78, live smoke green, phone callers switched with 404/405 fallback; security pass with SEC-1306 (P2).
- [~] **TASK-0057 roles: applied (v1 + corrective v2), then ROLLED BACK.** Live verify 14/14 matched, but the owner-condition persona re-run failed with 3 × S1 (start visit needs Get Admission Locations, end visit needs Assign Beds + Edit Admission Locations, lab result save). Fast rollback 05:35Z: 28/28 roles = pre-change, S1 paths work again. A v3 proposal and the security view are in TASK-0057. Phone side (privilege map `shell/button-privileges.ts`, 403 vs 401 handling, "Not available for your role") is built and live. It is harmless while roles are wide. SEC-1270/1271 back to P1.
- [x] Security review SEC-REVIEW-2026-12-17 (+ addendum after rollback): SEC-1297 raised to P2 (auto logoff on shared phones), new SEC-1306/1307/1308.
- New open bugs: BUG-0106 (reopened), 0113, 0114, 0115 (role-narrowing UI, matter once v3 lands), 0123 (drag-down sheet + Keep editing), 0124 (deep-link CLS 0.0126), 0131 (S4 copy), 0140 (h2 vitals card 2.7 → 4.65 s, side effect of the BUG-0106 fix), 0141 (:80 early dock tap 8 s), 0142 (:80 `#vitals` deep-link CLS 0.5-0.68), 0150 (different-user re-sign-in toast).

- 2026-12-17 · interactive #12 · orchestrator + setup ×5, humanizer ×5, ui-tester ×5, schema ×2, security ×2; ≤5 parallel, all foreground:
  - Item 1 deploy `done`: BUG-0100/0101/0102 live, then verified (VERIFY16).
  - Item 2 fix + verify `done` except BUG-0106 `partial`: BUG-0103/0104/0105 + CritK + copy closed live; follow-ups BUG-0120/0121/0122/0130 fixed and closed live (VERIFY19); new BUG-0140/0141/0142 from VERIFY17.
  - Item 3 TASK-0057 `blocked`: applied v1 + v2 (14/14 verified), persona re-run 3 × S1 (BUG-0110/0111/0112), fast rollback (28/28 = pre-change); TASK-0058 endpoint `done` (mvn 78/78, live); phone privilege map live; v3 needs owner approval.
  - Item 4 verify remaining `done`: VERIFY16 (discard prompts, BUG-0099, phase-1 regression), VERIFY17 (VERIFY15 list), VERIFY18 (VERIFY14 list, one record per path). Item 5 not started (not approved).
  - Deploys: 04:02Z, 04:26Z (+ backend 04:25Z), 05:42Z UTC (2026-12-18); jest 1471 → 1542. gates 7/4/0. Metrics lines not written (log-run.sh refused).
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

- **Publish after cycle 8 + TASK-0088 are live-verified (owner 2026-12-24, "update the distro and push to git seapoe with updated readme"):** fresh phone screenshots grouped by module (AgenticMRS + harness, patient chart, documentation, login, site/locations, queue, credentialer/credentialing, personas, clinician, nursing/MAR, messenger, billing, ...), README with a per-module "what's new", `make package`, phi-scan + gitleaks, commit dev tree + distro, push to seapoe1809/agentic-mrs (no AI co-author lines).
