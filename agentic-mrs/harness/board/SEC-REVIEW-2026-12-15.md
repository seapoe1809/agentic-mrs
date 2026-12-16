# SEC-REVIEW 2026-12-15: independent security review of work since 2026-12-07

- **Reviewer:** security agent (independent of the TASK-0040..0043 authors)
- **Scope:** files under `src/`, `docker/`, `harness/`, `docs/schema/tools/` modified after 2026-12-07 (mtime; no commits),
  TASK-0040, TASK-0041, TASK-0042 (chart round 5: discharge summary, admit to ward, lab critical-result step, hand-over,
  lab-tech landing, assistant `open_screen` targets), TASK-0043, and the episodes module 1.2.1 (`agenticmrs-episodes`).
- **Mode:** build phase, tag only. Only SEC comment lines were added; no logic changed. Fixes go to the owning agents.
- **Result:** 5 new tags (SEC-1183..1187), 0 P1/P2 added. No suspected real-PHI exposure found.

## Scanners and gates
| Check | Result |
|---|---|
| `harness/gates/phi-scan.sh` | ok (999 files) |
| `harness/gates/sec-tags.sh` | 91 tags, 0 problems |
| gitleaks v8.21.2 (`dir` mode on the working tree, redacted) | 1 hit: `tests/e2e/.personas.local` (generic-api-key). Expected: this is the dev persona password file. It is gitignored (`tests/e2e/.gitignore:2`) and has mode 600. No action needed. |
| semgrep 1.95.0 (p/default, p/secrets, p/owasp-top-ten) on the frontend src, episodes module, ai-gateway, seeds and schema tools | 25 results, all triaged. The dynamic-urllib and subprocess hits are the known gateway/seed patterns already tagged (SEC-0125, 0404). The non-literal RegExp hits all escape their input or use constant headings (`order-new.component.tsx:191`, `orders.resource.ts:1095`, `notes-timeline-section.component.tsx:38/43`). The insecure-websocket hit is the dev `ws://` relay (SEC-0212). The rest are in tests. **No new findings.** |
| trivy 0.57.1 fs (vuln + secret, HIGH/CRITICAL) | 0 findings. Checked: npm `package-lock.json`, the 3 episodes `pom.xml`, ai-gateway `requirements.txt`. |
| `make register` | regenerated: **91 open: P1 3 · P2 62 · P3 23 · P4 3** |
| `make gates` | 7 pass, 4 skip (e2e, a11y, visual, x12), 0 fail |

## What the authors already tagged (verified present and accurate)
SEC-1140 (admit from chart: Add Encounters + button only), SEC-1171 (hospital-wide census read for one patient's stay),
SEC-1172 (discharge summary = plain visit note found by title), SEC-1121 (critical notification in free-text
fulfillerComment), SEC-1122 (lab-only mode = display routing), SEC-1044 / SEC-0960 (share sheet), SEC-1041 (record
delete), SEC-0495/0496 (ward scope / ADT authz), SEC-0487/0488 (lab worklist scope / authz), SEC-0981/1071 (cross-patient
criticals), SEC-0962/0963/0964/0982/1001/1002/0761/0762 (episodes module authz + read audit).

Checked and found OK, so no tag was needed:
- **Print/share views:** every interpolation in `visitSummaryHtml` goes through `esc()`, including the free-text discharge
  course. The app has no `dangerouslySetInnerHTML` or `innerHTML`. React escapes all other output.
- **Assistant `open_screen` targets** (`assistant/executors.ts` `FINISH_ROUTES`): each target only opens a sheet or
  form. The chart lock refuses a different patient. The only write is the human's Save tap (CLAUDE.md rule 3 holds).
- **Med review (episodes 1.2.1):** the server checks that every referenced order, visit and encounter belongs to the
  same patient (`MedReviewServiceImpl`). HQL uses bound parameters. Unknown item fields are rejected.
- **Logging:** no `console.*` in the new frontend code. Java error messages contain uuids and role names only, no PHI.
- **Device storage:** no new localStorage or IndexedDB use for PHI.

## Tags added (comment lines only)
| ID | Sev | Cat | File:line | Finding |
|---|---|---|---|---|
| SEC-1183 | P3 | INPUT | `src/frontend/esm-agenticmrs-ui/src/chart/patient-instructions.component.tsx:398` | `printHtml` renders the prescription, visit summary and discharge summary (free-text course) in a same-origin `srcdoc` iframe. The iframe has no `sandbox` and the printed document has no CSP, so escaping is the only control. One missed `esc()` would be stored XSS running with the user's session. Fix: add sandbox without `allow-scripts`, plus a meta CSP. |
| SEC-1184 | P3 | PHI-IN-TRANSIT | `src/frontend/esm-agenticmrs-ui/src/assistant/chart-context.ts:230` | TASK-0042 #3 adds ward, bed, admission date, day of stay and transfer/discharge request to the context sent to ai-gateway. These fields are not listed in SEC-0903. They are quasi-identifiers, and they leave the host with the claude-code engine (SEC-0902). The gateway has no redaction step. |
| SEC-1185 | P4 | INPUT | `src/frontend/esm-agenticmrs-ui/src/resources/ward.resource.ts:508` | The bed DELETE puts `patientUuid` into the query string without `encodeURIComponent`. |
| SEC-1186 | P3 | SECRETS | `docs/schema/tools/repair_immunization_groups.py:52` | This destructive repair tool (it voids encounters and obs) defaults to the dev admin password and an http base URL. |
| SEC-1187 | P4 | INPUT | `docs/schema/tools/repair_immunization_groups.py:60` | SQL is built with string formatting and run as DB root. The uuid is hex-allowlisted first, so this is hygiene only. |

SEC-1186 and SEC-1187 are outside the scanner scope (`docs/`, see SEC-0482). They are recorded in threat model §12
instead of the register.

## Top 5 risks in scope (before production)
1. **Hospital-wide PHI to every chart viewer** (SEC-1171, SEC-0495, P2). Opening any chart downloads the full inpatient
   census. The ward screens show every ward to anyone with Get Visits / Get Encounters.
2. **Ward/ADT and lab writes depend on client-side buttons plus generic core privileges** (SEC-1140, SEC-0496, SEC-0488,
   SEC-1122, SEC-0484, P2/P3). Any user with "Add Encounters" can admit, discharge or finish a visit through REST. There
   is no lab-technician role.
3. **Critical-result notification record is not tamper-evident** (SEC-1121, P2). "Who was told / when / read back" lives
   in an overwritable free-text field. This is a gap against CLSI GP47, Joint Commission NPSG.02.03.01 and NABH evidence
   requirements.
4. **PHI to the AI engine** (SEC-0902/0125 P1 in the gateway, SEC-0903 P2, SEC-1184 P3). Each chart-assistant message
   carries more chart context, now including the inpatient stay. The dev engine is cloud (claude-code) and the gateway has
   no redaction step.
5. **No read audit for the new PHI endpoints** (SEC-0963/0964/0982/1002/0762, SEC-0072, P2). Critical results, acks, med
   reviews, episode links and the census are not access-logged (W-20). The discharge summary is also unsigned and
   unversioned (SEC-1172, P3).

## Handoffs (fixes belong to the owning agents; tag only during build)
- **humanizer (frontend):** SEC-1183 (sandbox + CSP on the print frame), SEC-1185 (encode the uuid).
- **ai-gateway:** SEC-1184. Add the inpatient fields to the data-flow review and to the field allowlist/redaction list.
- **schema:** SEC-1186/1187 (repair tool credentials). The SEC-1121 structured notified record goes on
  `agenticmrs_critical_result`.
- **orchestrator / human:** the SEC-0482 gate-scope widening is still pending. It is a gate change and needs human approval.

## Threat model
`docs/security/threat-models/platform.md` has a new §13a (inpatient, discharge summary, lab critical results, hand-over).
SEC-1186/1187 were added to the §12 out-of-scope table.

## SEC-REVIEW-3 (same day): TASK-0048 phone side (final), TASK-0049, BUG-0068/0069/0072, seeds
Tag only, comment lines only. Bundle deployed; ui-testers running.
| ID | Sev | Cat | File:line | Finding |
|---|---|---|---|---|
| SEC-1199 | P3 | PHI-ACCESS | `src/frontend/esm-agenticmrs-ui/src/resources/relationships.resource.ts:74` | The shared relationship read now returns ALL attributes of every related person (relatives, PCP/proxy/specialist clinicians) on every chart. Only a child's guardian phone is shown. |
| SEC-1200 | P4 | PHI-ACCESS | `src/frontend/esm-agenticmrs-ui/src/resources/early-fetch.ts:23` | The early-response map is not keyed by user and not cleared on sign-in. An in-app re-login without a reload could claim the previous session's response within 5 s. No cross-chart leak, because the key includes the patient uuid. |
| SEC-1201 | P3 | PHI-ACCESS | `docker/seed/load_synthea.py:365` | The loader accepts any FHIR bundle directory and has no synthetic-input check. Out of scanner scope (§12). |

Checked and found OK, no tag: the leave guard (`useLeaveGuard`) only does relative `history.go` that the user started, takes no URL from input and always lets the user leave. So there is no open redirect and no trap. The fallback shell (`screen-frame`) reads the route's patient from the same cache and under the same authz. `$lastn` is read-only with the same authz. The guardian, `--refresh` and long-history seeds are fictitious, use 555-01xx phones and are add-only.
Register: 101 open, P1 3 · P2 67 · P3 26 · P4 5. Gates: 7 pass, 4 skip, 0 fail. New P1/P2: none.
