# SEC-REVIEW 2026-12-19c: episodes 1.5.0 (TASK-0071 supervising doctor + SEC-1473 / 1474 fixes), source only

- **Reviewer:** security agent. I did not write any of this code: schema wrote the module and orchestrator ordered the fixes.
- **Mode:** I reviewed source and bytecode only. Module 1.5.0 is built but not deployed (the live server runs 1.4.1).
  I sent no requests to the live stack and wrote nothing to it. I disassembled the REST and fhir2 jars with `javap` in
  `/tmp/secrev-20261219c/` (outside the repo). The only changes to product files are SEC comment lines. Nothing was
  committed or pushed.
- **Verdict: OK to deploy 1.5.0 in dev. No P1.** Changes are needed before cosign or the supervisor rule leaves dev:
  - 2 new P2:
    - SEC-1483 (basket references given as objects);
    - SEC-1484 (platform: stock REST nested-object writes, still to be verified, P1 if confirmed).
  - 1 new P4: SEC-1485.
  - 1.5.0 is strictly better than the live 1.4.1, which has the SEC-1483 / 1484 exposure and no allow-list at all.
- No suspected real-PHI exposure.

## 1. SEC-1473 / SEC-1474 fixes (`BasketJson`, `PendingOrderServiceImpl.checkOrdersAgainstDb`, `cosign`)
**Allow-list (SEC-1473): the key names are complete and tight. Closed.**
- drugorder takes 24 keys and testorder takes 11. Every other key is a 400, which covers fulfillerStatus / Comment,
  accessionNumber, scheduledDate, dosingInstructions, orderReason, brandName, dispenseAsWritten, specimenSource,
  laterality, dateActivated and encounter.
- `dosingType` must be Simple, and `urgency` must be ROUTINE or STAT, so ON_SCHEDULED_DATE is impossible.
- `orderType` is allowed on test orders only, and must be a non-retired type with java class `org.openmrs.TestOrder`.
  A drug order cannot carry it.
- There are 9 top-level keys. obs must be empty. Encounter providers, uuid and encounterDatetime are rebuilt or dropped
  at cosign.
- `lines` now show every allow-listed clinical field.
- **Gap (new SEC-1483, P2): values are not type-checked.** `text()` accepts `{"uuid": ...}` for every reference. At
  cosign the payload goes through `DelegatingCrudResource.convert`. I checked the bytecode of `ConversionUtil.convertMap`
  in webservices.rest 3.6.0: for a Map with a String `uuid`, it calls `getByUniqueId` and then `setProperty` for every
  other key. It skips only `type` and the resource's `propertiesIgnoredWhenUpdating`.
  - So `drug: {"uuid": "<drug>", "strength": ".."}`, `frequency: {"uuid": .., "frequencyPerDay": 6}`,
    `previousOrder: {"uuid": .., "fulfillerStatus": "COMPLETED"}` or `encounterType: {"uuid": .., "editPrivilege": ..}`
    each mutate a persistent entity.
  - Hibernate flushes that change in the cosigner's transaction. No Manage privilege is checked, and nothing shows in
    `lines`.
  - ImmutableOrderInterceptor should block most Order fields, but not the mutable ones.
  - Fix: every reference must be a uuid string, or an object whose only key is `uuid`.
- `orderType` / `commentToFulfiller` / urgency abuse:
  - `orderType` is limited to TestOrder-class types. It is not shown in `lines`, so the routing queue is invisible (P4).
  - `commentToFulfiller` is shown to the cosigner, but always under the label "Allergy override:", whatever it says. A
    note to the pharmacy appears with that label (P4).
  - Urgency is checked case-insensitively but stored as sent. "stat" then fails REST enum conversion at cosign. That
    fails safe (P4).
  - `asNeeded` "True" may convert to true while the line omits "as needed" (P4).
  - All four are tagged SEC-1485.

**REVISE previousOrder (SEC-1474): correct. Closed.**
- The previous order must be found by uuid and belong to this patient (`samePerson`). It must be `isActive(now)`, which
  covers not voided, not stopped, not expired and not DISCONTINUE.
- It must be the same class: drug vs drug, or test vs `TestOrder`.
- It must be the same orderable: the drug uuid, else the concept uuid. If the previous order names a drug and the line
  names none, it is refused.
- A previousOrder on a NEW order is a 400.
- The check runs at submit (`checkOrdersAgainstDb` after `validate`) and again at cosign on the basket that is
  actually ordered, whether submitted or edited.
- The "replaces" text in `lines` comes from the database, never from the client.
- Residual: through SEC-1483, an object previousOrder can still carry extra keys.

**Re-validation of old stored baskets at cosign: it behaves.** `validate` and `checkOrdersAgainstDb` run on the stored
basket inside the locked transaction, before any build.
- Rows from 1.4.1 with smuggled keys, a FreeText dose or a previousOrder on NEW answer 400. Nothing is created.
- The cosigner can still Return the row, because return does no validation, or Edit it into a valid basket.
- `cosign` discards the normalised copy that `validate` returns. That is harmless: the stored rows were normalised at
  submit, and an edited basket is the normalised copy.

## 2. SupervisorGuard / SupervisorServiceImpl (TASK-0071, ADR 0016)
**Covered.** The advice sits on the EncounterService and OrderService proxies and checks:
- `saveEncounter`;
- `saveOrder` / `saveRetrospectiveOrder` (new orders only);
- both `discontinueOrder` overloads (5 arguments, the encounter is the 5th);
- `saveOrderGroup`.

Nested detection uses the identity of the in-progress Encounter on a thread-local stack, popped in `finally`. Core's
nested `saveOrder(o)` has `o.getEncounter() == e`, so it is skipped correctly, and an attacker cannot reach it.

**Bypass routes**
- **ObsService (SEC-1481):** confirmed. REST POST /obs into an existing note encounter is not checked.
- **fhir2 (new evidence, folded into SEC-1481):** fhir2 4.3.0 offers Encounter create / update / patch / delete and
  Observation create / update / patch / delete. They write through `BaseFhirDao.createOrUpdate`, which calls Hibernate
  `session.saveOrUpdate` and never reaches EncounterService or ObsService. So a mid-level can create a Visit Note
  encounter and its obs with no supervisor, and **ADR 0016 §3 is wrong to say fhir2 is covered**.
  - MedicationRequest offers PATCH only, and ServiceRequest offers no writes, so orders cannot be created through fhir2.
  - The REST `POST /visit` cascade of nested encounters is the same class of bypass.
  - P3 is kept: notes only, hand-made and attributable, and the supervisor is only recorded anyway.
- **Direct OrderService paths:**
  - `updateOrderFulfillerStatus`, `voidOrder` / `unvoidOrder` and the metadata methods pass through. That is correct,
    since none of them is a signature.
  - `POST /order` into an **existing** encounter passes on whatever supervisor that encounter already records, including
    another mid-level's or an old one. Folded into SEC-1480.
- **Daemon:** only `Daemon.isDaemonThread()` or the daemon user uuid counts, and a request thread cannot set either.
- **Super user:** `hasRole(r, true)` turns off core's super-user shortcut. A super user who also holds the mid-level role
  is still enforced, and an admin super user is exempt, as intended.

**Fail closed**
- A missing, retired or unknown encounter role (GP then name) gives `notConfigured` 400 on every mid-level save and in
  the cosign path.
- One thing fails open, and only an admin can cause it: renaming the role "Organizational: Mid-level Provider" turns the
  rule off. The name matches roles CSV line 10 today. That is noted in the threat model, not tagged.
- A GP with an empty note-types value means orders only. That is by design, and also admin-only.

**Eligibility**
- A supervisor needs Cosign Orders + Add Orders on a non-retired user (`getUsersOf` filters retired users) of a
  non-retired provider. It must not be a mid-level (`hasRole(r, true)` per user) and must not be the same person.
- The pharmacist holds Add Orders but not Cosign Orders, so cannot supervise.
- Admin accounts with a provider record (System Administrator, superusers) are eligible "supervising doctors" by
  privilege. That is added to SEC-1480.

**/me/supervisor POST: tight.**
- `onlyFields("supervisor")`, the key is required, and the value must be a string or a `{uuid}`. A non-string is a 400.
- It refuses an unknown provider, yourself, or an ineligible provider. It writes only the caller's own property.
- The stored value is re-checked at every use: in `requireSupervisorFor` at cosign, and on every encounter provider at
  save. Writing the property some other way would not bypass anything.
- P4: the ineligible message echoes the name of any provider whose uuid you know. It is not tagged, because the same
  data is in stock /provider/{uuid}.

**Candidate search (SEC-1482): P3 -> P4.**
- It needs Add Orders. Every role holding Add Orders also holds Get Providers (`effective-v8.json`), so stock
  `/provider?q=` already lists every provider.
- What is new is only the eligibility filter and the role label.
- Wildcards are stripped, parameters are bound, the query needs at least 2 letters, and results are capped at 20.

## 3. Re-rates and new findings
| Id | Old -> new | Note |
|---|---|---|
| SEC-1473 | P2 -> **closed** (tag removed by schema; confirmed) | key names allow-listed. The value-shape gap is split out as SEC-1483 |
| SEC-1474 | P2 -> **closed** (confirmed) | patient / active / class / orderable checked at submit and at cosign |
| SEC-1480 | P2 kept, text widened | admin accounts are eligible; an existing encounter's supervisor is reused |
| SEC-1481 | P3 kept, text widened | + fhir2 Encounter / Observation (session.saveOrUpdate), VisitService cascade. The ADR text needs fixing |
| SEC-1482 | **P3 -> P4** | every caller already holds Get Providers |
| **SEC-1483** | **P2 new** INPUT, `BasketJson.text` | basket references given as objects with extra keys, applied by the REST convert at cosign |
| **SEC-1484** | **P2 new** INPUT, `PendingOrderController.convertEncounter` (platform) | stock REST nested-object writes on every POST. **Not run.** Rollback-only test, then P1 if it flushes. Escalated to human |
| **SEC-1485** | **P4 new** INPUT, `BasketJson` | urgency / asNeeded normalisation, orderType + encounterType not shown, "Allergy override" label |

SEC-1484 is tagged in the module file because tags under `docker/` are not scanned yet (SEC-0482).

## 4. Register and gates
- `make register`: **142 open (P1 2, P2 87, P3 44, P4 9)**. sec-tags: 142 tags, 0 problems.
- `KB_SYNC_OUT=/tmp/secrev-20261219c/kbsync make gates`: **7 pass, 4 skip, 0 fail** (schema-drift PASS, 259 tables).
- New sections:
  - threat model `docs/security/threat-models/platform.md`: §13k, plus an open question for SEC-1484;
  - `harness/board/TASK-0069.md`: V9 (L1-L5).

## Handoffs
- **schema:**
  - SEC-1483 (uuid strings only for every basket reference, plus a test with a nested drug / previousOrder);
  - SEC-1485;
  - SEC-1481 (ObsService advice; fhir2 / visit cascade);
  - fix ADR 0016 §3 ("covers fhir2" is wrong: fhir2 writes go through the Hibernate session);
  - SEC-1480 eligibility restricted to the clinical doctor role.
- **setup:**
  - deploy 1.5.0 as planned;
  - add to the 1.5.0 smoke: as midlevel, POST a FHIR Encounter of type Visit Note with no supervisor. It is expected
    to succeed, which documents SEC-1481;
  - with schema: a rollback-only test for SEC-1484 (dev DB backup first).
- **owner (human):**
  - SEC-1484: if confirmed it is a P1 for production in stock REST; decide the fix (filter vs a REST module patch, ADR);
  - SEC-1480: supervision policy (who may supervise, notice, attestation).
