# SEC-REVIEW 2026-12-20c: live re-review of episodes 1.7.3 + roles v11 (MAR, signed label token, order complete)

- **Reviewer:** security agent. I did not write any of this code: schema wrote the module, setup wrote the gateway,
  the deploy and the eval, and humanizer wrote the phone.
- **Mode:** source review of 1.7.3 plus the smoke evidence in `tests/e2e/artifacts/setup-task0074-1.7.3/`.
  - Live checks were unauthenticated only (they read nothing): `/agenticmrs/order/{uuid}/completion`, `/complete`,
    `/agenticmrs/mar` and `/openmrs/agenticmrs-ai/v1/med-label` all give 401. `/v1/status` gives 401.
  - In the backend container: only `agenticmrsepisodes-1.7.3.omod` is loaded. `/openmrs/secrets` holds the 32-byte key,
    mode 640, uid 1000 / gid 1000. The container user is uid 1001 with supplementary group 1000.
  - I created no data, because ui-tester VERIFY32 was running at the same time.
  - The only changes to product files are SEC comment lines. Nothing was committed or pushed.
- **Verdict (dev, synthetic data): OK to keep 1.7.3 + roles v11 live.**
  - There is no open P1 in the module.
  - SEC-1580 and SEC-1581 (P1) are fixed and verified live.
  - SEC-1540 (P1, cloud label engine) is still a production blocker. It does not block dev while the label photos stay
    synthetic.
- No suspected real-PHI exposure.

## 1. Closures (code + live smoke)
| Id | Was | Evidence | Status |
|---|---|---|---|
| SEC-1551 | P2 AUTHZ | `MarDao` records are bound to the MAR type and the order's patient (MarDaoSqlTest). `checkNotDose` / `checkObsOutsideDose` refuse dose concepts and other patients' orders. smoke_v12 r2 rows 43-44: fake Given in a Visit Note = 400 invalid; obs pinned to P's order = 400 invalid | **closed**, no tag |
| SEC-1552 | P2 AUTHZ | `classifyEncounterSave` + `checkExistingEdit` compare against the stored row (separate stateless connection): type, patient, visit, time (to the second), location, form, voided, obs set + `isDirty`, providers, orders / diagnoses / conditions. Rows 45-51 | **closed**; the residual routes are under SEC-1531 |
| SEC-1553 | P2 AI-OUTPUT | HMAC token (§4). Rows 13-20: match, replay, other user's token, tampered, mismatch override, high-alert reason path | **closed**; residuals SEC-1563 (new, P3), SEC-1562, SEC-1570 |
| SEC-1554 | P2 INPUT | thousands comma, unparseable strength = unreadable, combination rules, D/M ambiguity (MarLabelCheckTest); eval 0/102 with the Java decider | **closed** |
| SEC-1580 | P1 | guard calls are SUPPORTS + read-only (GuardTransactionAttributesTest). Row 46: after the refused retype the dose still reads Medication administration | **closed** (tag removed from smoke_v12 by setup) |
| SEC-1581 | P1 | rows 48 and 50: time move and retype-in = 400 noEdit, unchanged in the DB. `probe-obsedit-1.7.3`: nurse / doctor / admin 200 (void + replace), clerk refused (privilege, as on 1.6.1) | **closed** |

- Also confirmed:
  - SEC-1520 closed (the phone uses the audited endpoints);
  - SEC-1556 closed (Pillow re-encode).
- None of these ids has a tag left in the repo, and none is in the register. SEC-1580 / 1581 only ever lived in
  `docker/` (SEC-0482), so the register never counted them.

## 2. Transaction design: can a refusal still persist? Races?
**Refusals.**
- Every guard path runs before core's transaction, on the request session (FlushMode MANUAL):
  - `classifyEncounterSave`, `isDoseRecord`, `checkObsOutsideDose`, `checkVoid`, `refuse`;
  - SupervisorService `checkEncounterSave` / `checkNewOrder`.
- These are SUPPORTS + readOnly. With no transaction, Spring begins none (no flush, no commit). Inside a caller's
  transaction they join it, and a thrown refusal marks that transaction rollback-only. If a caller swallowed the
  refusal, its commit would raise UnexpectedRollbackException, so the refusal fails closed.
- The stored row is read on `openStatelessSession()` with its own transaction, which is rolled back. That read never
  touches the dirty session.
- `getConfig()` is REQUIRED readOnly. On the pre-bound request session the flush mode stays MANUAL, so its commit does
  not flush either.
- After a refusal, nothing in the request flushes the session: HibernateContextDAO.closeSession closes without a flush.
  The live rows confirm it.
- **No route found by which a refusal of a direct EncounterService / ObsService call persists.**

**Routes that never reach the guard (still SEC-1531, §3).**
- A dose encounter changed in memory through a nested reference in another stock POST (SEC-1484 pattern), for example
  `POST /order {"encounter":{"uuid":<dose>,"encounterDatetime":…}}`, is flushed by that service's own read-write commit.
  The stored-row compare never runs.
- Not run here. I added it to the SEC-1531 text as route (3).

**New dose (`enforceNewDose`, REQUIRED, rollbackFor Throwable).**
- The R1-R15 checks, the order row lock (`refresh UPGRADE`), the dose read `FOR UPDATE`, the nonce insert and core's
  save are one transaction.
- Any refusal or failure rolls everything back, the nonce included.
- `checkSave` is MANDATORY, so it can no longer commit on its own.

**One Given per slot.**
- Two saves for the same order serialise on the order row lock. The lock is now held until the dose commits; on 1.7.2
  the guard's own commit released it early.
- The second save's `FOR UPDATE` read is a current read, so it sees the first dose and gets `duplicate`.
- **No race found.** Remaining gap: the smoke has no concurrent test. ui-tester / setup should add two parallel Givens
  for one slot (expect one 201 and one 400 duplicate).

**Nonce reuse.**
- The nonce is used after the MAC / user / iat checks, through count `FOR UPDATE` + insert on a unique key, inside the
  dose transaction. The purge (older than 24 h) cannot reopen a nonce, because tokens older than 5 min are refused anyway.
- Concurrent replay of one token gives one of two results:
  - a duplicate-key error, caught and treated as a replay (`not_done`);
  - an InnoDB deadlock / rollback-only, which gives a 500 with nothing stored.
- Both fail closed. Logged as hygiene SEC-1555 (j), P4.
- A 400 refusal frees the nonce by design, so the phone can resend. The other effect is in SEC-1563 (§4).

**Hygiene (SEC-1555 i, P4).**
- The ObsService branch and `checkVoid` decide on the in-memory type, while classify reads the stored type.
- Not exploitable today: a dose obs is still refused by its concept, and DELETE has no body.
- Fix: one rule, using the stored type in both places.

## 3. SEC-1531 (still open, P2; P1 if confirmed): rollback-only test plan
**Goal:** find out whether a MAR dose can be created or changed without EncounterService, without creating lasting data
on the shared dev stack.

**Option A (preferred, no live data): module integration test.**
- Write a `BaseModuleContextSensitiveTest` (H2, `@Transactional`, rolled back after each test) with the module's
  config.xml advice loaded, the MAR encounter type / concepts from a dataset, and a nurse-like user and a clerk-like
  user.
- Test cases:
  1. `VisitResource1_9` create conversion (`setConvertedProperties` from a JSON map with nested `encounters`: MAR type,
     a dose group + Given pinned to an active drug order), then `VisitService.saveVisit`, then `flush()`. Assert whether a
     MAR encounter row + obs exist (SQL count inside the same transaction).
  2. The same conversion, but with nested `encounters` that carry forged server-written members (timing on time, label
     result match).
  3. SEC-1484 route: build `OrderResource` create for a test order with `encounter` as
     `{"uuid":<dose>,"encounterDatetime":<+3h>}` and `{"uuid":<dose>,"encounterType":<Visit Note>}`. Call
     `OrderService.saveOrder`, flush, then read the dose encounter's datetime / type by SQL.
  4. fhir2: `FhirEncounterService.create` / `update` with type = Medication administration, and
     `FhirObservationService.create` into a dose encounter. Flush and count.
- Each test asserts on the database inside the transaction, and the framework rolls it back. A row that exists means
  confirmed, so SEC-1531 becomes P1 before any real use.

**Option B (live REST, only if A is not practical): a throw-away clone, never the shared stack.**
- Restore `openmrs-pre-task0074-1.7.3-20261220-035905Z.sql.gz` into a separate compose project (own DB volume, own
  ports, 1.7.3 omod, roles v11).
- Run, as clerk (Add Visits) and as lab_tech (Edit Encounters, no Administer Medications):
  - `POST /visit` with nested `encounters`;
  - `POST /order` with a nested dose encounter;
  - FHIR `POST /ws/fhir2/R4/Encounter` and `/Observation`.
- After each call, read `encounter` / `obs` by SQL and `GET /agenticmrs/mar?patient=` (does the slot read given?).
- Tear the clone down (`down -v`). This needs setup's runbook and no owner approval: synthetic data, no shared state.
- Do not use the live stack, because a confirmed bypass would leave a dose record that the guard refuses to void or
  purge.

**Fix for any outcome (schema):**
- A Hibernate interceptor / flush-time check (`onSave` / `onFlushDirty`) on Encounter + Obs of the MAR type, refusing
  any insert or update not marked by `enforceNewDose`, and also any void not marked by `checkVoid`.
- Optionally: deny nested `encounters` on POST /visit, and non-uuid keys in nested references (SEC-1484 filter).

## 4. Label token
**Key handling (SEC-1570, P2 kept, text corrected).**
- K is 32 bytes from /dev/urandom, `docker/data/secrets/med-label-hmac.key`, gitignored (`docker/data/`). It is not
  tracked by git, and there is no copy under backups or the distro tree (find).
- It is mode 640 in a 750 directory. The backend reads it through `group_add` (uid 1001, group 1000) from a read-only
  mount. It is never logged on either side (gateway test; module seam "never logged").
- Open before production:
  - a secret store;
  - mode 600 for the service uid;
  - a key id and an overlap window for rotation.
- Correction to the tag text: the module reads the key on every labelled save, through a GP path. An admin can repoint
  the GP to another readable file whose content they know and then forge tokens. Admins hold everything already, so this
  stays P3, as SEC-1562.

**Verification (`MarLabelToken.verify`). Correct:**
- the token is length-capped;
- strict base64url;
- constant-time MAC check over the exact payload bytes, before the payload is parsed;
- v = 1;
- `user` = the signed-in user's uuid;
- integer `iat`, at most 300 s old and at most 60 s in the future;
- the nonce, img, label and legible fields are type-checked;
- label, legible, engine and model come only from the payload;
- no key / invalid / expired / replayed gives `not_done` + `LABEL_TOKEN_INVALID`. It is never `match`, and unverified
  text is not stored.
- The gateway takes `user` from the session cookie (`/ws/rest/v1/session`, cached: SEC-0122).

**Replay window and binding.**
- One successful use, the same user, within 5 min. This holds live (replay → not_done; the doctor's token used by the
  nurse → not_done).
- **New SEC-1563 (P3 AI-OUTPUT, residual by design):**
  - the token is not bound to the order, the patient or the dose;
  - within 5 minutes one photo can be applied to any patient's order of the same drug and strength (patient fields
    compare only when printed);
  - a 400 refusal frees the nonce, so a token can be tried against several orders until one saves;
  - `img` is stored but not compared with anything.
  - It needs the owner's risk acceptance, or a binding: the phone sends the order uuid to `/v1/med-label`, the gateway
    signs it, and the module requires it to match.

**Eval and injection.**
- 0/102 false matches on 157 synthetic photos, scored by the production Java decider (Java = Python 157/157, tokens
  157/157). That bounds the false-match rate at ≤ 3.55 % (95 % CP), and only on synthetic photos (SEC-1557, P3 kept,
  text current).
- The one injection false match (ho-063) came from the model copying the injected name into `generic_name`. Strict
  names fixes exactly that shape: two different names must both be order names (code read: `drug()`; agreeing and
  filler-only names are handled).
- **The extraction-only design + the deterministic compare hold:**
  - the model never sees the order or the patient, so an injection has to name the patient's actual drug and strength.
    That requires a label author who knows the order (pharmacy / supply-chain insider), who could mislabel the package
    anyway;
  - the exact compare, not the model, decides the result;
  - there are no tools on the Claude Code path.
- **Residual:** an injection that makes the model replace the only name (and the strength) still matches. Strict names
  does not cover single-name output. The injection result is 0/11 after the fix, so the upper bound is 28.5 %: tiny n.
  MedGemma only; the claude-code results are from the older run.
- SEC-1544 stays **P3**, with the text updated: ≥ 50 injection cases, including single-name and strength overrides, per
  model / prompt change.
- I consider P3 adequate. The control is a second check on top of the nurse's own five-rights check, not the only
  barrier, and the attack needs an insider at label-print time.

## 5. Order-complete endpoints (BUG-0330)
**AuthZ.**
- `@Authorized` Edit Orders + Get Orders (requireAll), repeated in code; reads need Get Orders. Live: 401 without a
  session.
- smoke_v12 r2: clerk 403; drug order 400 `drugOrder`; doctor's undo of the nurse's Mark done 403; admin undo (Undo Any
  Order Completion, admin role only, roles v11) 200.
- There is no per-patient scoping, which is the same as core Edit Orders (platform scoping items in TASK-0069 §A/§B).

**Body.**
- `onlyFields` (`uuid` / `comment`; `event`). Every reference is a uuid string. The comment is at most 1024 characters.
- The controller builds no REST-converted entities, so the order lock's `refresh` starts from clean state.

**Undo rules (correct):**
- the order row is locked (`refresh UPGRADE`) and events are read with a locking read;
- own Mark done within 24 h, otherwise the admin-only privilege;
- refused (`changedSince`) when the status or comment changed since the Mark done, or when the named event is not the
  latest step. A later lab / pharmacy change is never overwritten;
- restores the exact previous status and comment, null included. Live: the orders row reads NULL / NULL.

**Idempotency.**
- The same client uuid + same user + same order returns the existing event (no write). A client uuid used for anything
  else gives 400.
- A repeated undo returns the existing UNDONE event.

**Event table.**
- `agenticmrs_order_completion_event` is append-only in code, catalogued as PHI.
- It is not tamper-evident and reads are not audited: SEC-1561 (P3) kept.

**Remaining SEC-1521 (P2, kept).**
- Stock `POST /order/{uuid}/fulfillerdetails` still lets any Edit Orders holder set the status of any order, drug orders
  included, with no event. smoke_v11 records these as 3 known rows.
- The module path makes the trail complete only for Mark done / Undo. A stock COMPLETED write shows no "Done by" line
  (`done` needs the latest event to be a Mark done), so it cannot impersonate the audited path.
- The tag text in `order-complete.component.tsx` and `gen_v4.py` is current.

## 6. Register and gates
- Tag edits (comments only):
  - `MarGuard.java`: SEC-1531 rewritten (routes 1-3, the test-plan pointer) and SEC-1555 (i) + (j) appended.
  - `MarServiceImpl.java`: new SEC-1563.
  - `docker/ai-gateway/app/medlabel.py`: SEC-1544 and SEC-1570 texts updated.
- Threat model: `docs/security/threat-models/platform.md` has a new §13n, a pointer from §13m, and an open question for
  SEC-1563.
- `make register`: **156 open (P1 2, P2 92, P3 51, P4 11)**. sec-tags: 156 tags, 0 problems.
- `KB_SYNC_OUT=/tmp/secrev-20261220c/kbsync make gates`: **7 pass, 4 skip, 0 fail**. schema-drift PASS with 263 tables.
- SEC-1540..1544, 1557, 1570 and 1571 are in `docker/` / `harness/`, which the register does not scan (SEC-0482).

## Production items (added to TASK-0069 §V10)
- **P1:**
  - SEC-1540: local or BAA label engine.
  - SEC-1531 (if the test confirms it): flush-time check covering fhir2, the visit cascade and nested references.
- **P2:**
  - SEC-1531: the test plus the flush-time check.
  - SEC-1570: secret store, 600, key id / rotation.
  - SEC-1541: rate limit + photo audit row.
  - SEC-1542: Ollama / Claude Code retention.
  - SEC-1530: second checker authentication.
  - SEC-1521: stock fulfillerdetails path.
- **P3:**
  - SEC-1563: owner acceptance or order binding.
  - SEC-1544: a larger injection eval.
  - SEC-1557: real-phone held-out set, n ≥ 300.
  - SEC-1562: pin the key path, overlap.
  - SEC-1532: ward scoping.
  - SEC-1561: tamper-evident events.
- **P4:** SEC-1555 (b)-(j), SEC-1571.

## Handoffs
- **schema:**
  - SEC-1531: Option A test, then the flush-time check;
  - SEC-1555 (i) / (j);
  - with setup, the SEC-1563 order binding, if the owner chooses it.
- **setup:**
  - SEC-1531 Option B, only if A is not practical (a clone, never the shared stack);
  - SEC-1570 before production;
  - the SEC-1544 injection set.
- **ui-tester:** a concurrent double Given for one slot (one 201, one 400 duplicate) in the next MAR verify.
- **owner (human approval):** SEC-1563 is a risk acceptance: accept that one token can be used for any order of the same
  drug within 5 min, or require the order binding.
