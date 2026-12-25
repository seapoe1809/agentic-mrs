# ADR 0018: Medication administration record: one core encounter per dose, guarded on save by the module

Date: 2026-12-19 · Status: **Accepted** (owner approval 2026-12-19, harness/board/TASK-0074.md "Owner decisions";
built by schema in agenticmrsepisodes **1.7.0**, not deployed; clinical sign-off of the knowledgebase content still
needed: `knowledgebase/clinical/medication-administration.json` is `status: draft`; security review pending:
SEC-1530..1532). Amended the same day by TASK-0075 (AI label check as the default second check).

## Context
Nurses must record each dose given, not given or held against an active drug order (`medicine.administer`). O3 3.x has
no medication administration record (MAR). The dispensing app records the pharmacy supply, and PERSONAS.md §8 says not
to reuse it. Checked read-only on 2026-12-19: fhir2 4.3.0 has no MedicationAdministration provider, translator or DAO,
and the live CapabilityStatement does not list it. Standards: FHIR R4 MedicationAdministration (fields), the rights of
medication administration, ISMP high-alert list and independent double checks (2019), CMS S&C 12-05 (2011) timing
windows, TJC MM.06.01.01 and NPSG.01.01.01, NABH 5th ed. MOM. Details and URLs: `docs/design/proposals/mar.md` §2, §10.

## Owner decisions (2026-12-19)
- **Timing = CMS** (S&C 12-05, 42 CFR 482.23(c)): time-critical ±30 min; not time-critical: more often than daily but
  at most every 4 h ±60 min, daily or less often ±120 min. Best judgement (built): more often than every 4 h counts as
  time-critical (±30 min, ISMP 2011); one-time / STAT doses are due from the order start and overdue after 30 min;
  PRN doses have no window (interval only).
- **Who records:** nurse, doctor, mid-level, admin (privilege `AgenticMRS: Administer Medications`).
- **Allergy match = soft stop** with exactly one of: *Received before without reaction*, *Will monitor*, *Other (free
  text)* (text required). Stored with the dose; no prescriber name.
- **Second check is not mandatory.** `second_check.mode` = `off` | `ai_label` | `optional` | `required_for_high_alert`.
  TASK-0075 made **`ai_label` the default**: a photo of the label is read by the AI (ai-gateway, MedGemma in
  production) and the **module compares it deterministically**; required (any result except "not done") before a
  high-alert dose is recorded as Given, optional otherwise. High-alert drugs always get the on-screen warning.
- All other proposal questions: the proposal defaults; best practices.

## Decision
1. **Store with core.** Encounter type **Medication administration** (uuid `5c0a1f57-0074-4a10-9a01-000000000001`,
   edit privilege `AgenticMRS: Administer Medications`), **one encounter per dose** in the patient's visit. It holds
   one obs group **Medication administration** (`3a7d0174-...-000000000100`, 21 member questions, Initializer
   `docker/initializer/concepts/agenticmrs-mar.csv`) whose obs all carry `Obs.order` = the drug order. Encounter roles
   **Administered by** (always the signed-in provider; added by the server when missing) and **Second checker**.
   No module table (no Liquibase change).
2. **Guard on save** (`MarGuard`, config.xml `<advice>` on EncounterService **and** ObsService, ADR 0016 pattern):
   `saveEncounter` → `MarService.checkSave` (R1-R15); `voidEncounter` → `checkVoid`; `unvoidEncounter`,
   `purgeEncounter` and any ObsService save / void / unvoid / purge of a dose obs outside the checked encounter call →
   refused. The order row is locked (`SELECT ... FOR UPDATE`) and the existing doses are read with a **locking read**
   (InnoDB REPEATABLE READ would otherwise hide a dose committed by the concurrent save that held the lock).
3. **Server-written fields, never trusted from the client:** timing (On time / Early / Late), warnings (machine codes),
   weight used, label check result / fields / engine. The client's extracted label text is validated (shape, length)
   and stored in canonical form.
4. **Corrections = void with a reason** (record stays). Own record within 24 h: Administer Medications; anyone else's
   or older: `AgenticMRS: Correct Medication Administration` (core also needs the type's edit privilege). A record is
   never edited in place, unvoided or purged.
5. **One schedule for everyone:** `GET /agenticmrs/mar?patient=` and `?location=` compute slots from the active drug
   orders, the frequency (name, else frequency per day), the knowledgebase ward times and windows (zone
   `Asia/Kolkata`). The save guard validates the scheduled time against the same computation.
6. **Rules as content:** `knowledgebase/clinical/medication-administration.json` → kb-sync → global property
   `agenticmrsepisodes.mar.config` (`sync/generated/globalproperties/agenticmrs-mar.xml`). Missing or invalid =
   saves refused ("not configured"); no built-in clinical defaults.
7. **Mid-level supervisor rule (ADR 0016) does not apply to doses.** A dose carries out an order that is already
   signed; it is neither a note nor an order. `SupervisorServiceImpl.needsSupervisor` returns false for this type even
   if the note-types GP lists it. The supervisor still applies to the order itself.
8. **Deterministic only.** The system never records a dose by itself (missed doses are shown, not written). The AI
   extracts label text only; the module decides; nothing is saved without the user's Save tap (CLAUDE.md rule 3).
9. **Not in v1:** offline recording, barcode scanning (BCMA), a FHIR MedicationAdministration endpoint, the second
   clinician's sign-in token (proposal §5.4; AUTHN, human approval).

## Alternatives rejected
- **fhir2 MedicationAdministration:** not in this fhir2; adding it means forking fhir2.
- **A module table:** repeats audit, void, chart display and reporting that core encounter + obs already give, and
  puts PHI in one more table.
- **Reusing MedicationDispense:** it records supply, not a dose given to a patient (PERSONAS.md §8).
- **Mandatory second nurse:** owner decision (documentation time without fewer errors; BCMA / label check instead).

## Consequences
- The MAR shows up in the chart, visit and reports without new storage. The rules depend on the module; without it
  the encounter type's edit privilege still blocks unauthorised writes. The phone hides the feature on a 404 from
  `GET /agenticmrs/mar`.
- fhir2 writes Encounter / Observation through Hibernate, not the services, so they bypass the guard (SEC-1531,
  same as SEC-1481). The second checker is named, not authenticated (SEC-1530). The ward list is not scoped to the
  user's ward (SEC-1532).
- Each dose save costs one row lock and one indexed query (`obs.order_id`).
- The global property mount for `sync/generated/globalproperties` must be added to `docker/compose.agenticmrs.yml`
  (setup handoff) before the feature can work live.

## Amendment 2026-12-22 (SEC-1531; built in 1.7.5, not deployed, security review pending)
- The service advice stays the place where the rules run. A Hibernate interceptor (`MarFlushGuard`) is added behind it:
  an insert, change or void of a dose encounter, its obs or its providers that the advice has not checked is refused when
  Hibernate writes it. This covers fhir2 and nested references in stock REST bodies.
- It reads Hibernate's loaded state and never flushes or commits the caller's session (SEC-1580/1581).
- It also refuses a move of an obs or provider out of or into a dose, an order on a dose encounter, and deletes.
- Not covered: direct SQL, diagnoses / conditions attached to a dose encounter through their own services, and a detached obs
  or provider object moved out of a dose (no stock route known).

## Amendment 2026-12-23 (BUG-0352 / BUG-0356; built in 1.7.6, not deployed). DRAFT clinical rule, awaiting owner sign-off
- **Revision chains.** A dose recorded on an earlier order of the same chain (`Order.previousOrder`: phone Renew, Change
  dose = REVISE / RENEW) counts as a dose of the newer order: the duplicate-slot check (R2), the minimum interval and the
  as-needed interval / 24 h count (R3), and the due-list slot and as-needed state. The walk is bounded: at most 10 steps,
  only orders that ended within 72 h of now, same patient and same drug concept, no loops. Refusals keep their codes
  (`duplicate`, `tooSoon`, `prnLimit`) and name the earlier order. Records carry `order` + `earlierOrder` in REST.
- **Stop + order again** (DISCONTINUE then NEW, no link): another order of the same drug concept that ended with a Given
  within 24 h of this dose gives the soft warning `SAME_DRUG_OTHER_ORDER` (stored with the dose, never a refusal).
- **Default look-back.** `GET /agenticmrs/mar` without `from` looks back `late_entry_max_hours` (knowledgebase, at least
  12 h, capped at 60 h so the default period stays ≤ 72 h), so an empty slot stays Overdue / Not recorded (proposal §5.3).
- Rules are best guesses logged in `harness/board/DEFERRED.md` (2026-12-23 schema). Concurrency gap: SEC-1590.

## Amendment 2026-12-23 b (BUG-0360; built in 1.7.7, not deployed). DRAFT clinical rule, awaiting owner sign-off
- **Missed slots survive a renewal.** On the renewed (or dose-changed) order's due item, the past slots of the chain's
  earlier orders that have no record, from max(`from`, now − `late_entry_max_hours`) up to the time each earlier order
  ended, are listed with their own status (overdue / Not recorded, or due now) and `earlierOrder: true` + `order` = that
  order's uuid (REST `slots[].order`, `slots[].earlierOrder`). No slot of an earlier order is invented at or after the
  renewal; a time that is also a slot of a later order of the chain is listed once, on the later order. Scheduled earlier
  orders only; an as-needed renewed item carries none.
- **Recording one.** A late Given / Not given / Held for such a slot is stored on the earlier order (the order active at
  that dose time), with the stored warning `SLOT_OF_RENEWED_ORDER`. Accepted whether the client names the renewed order
  (current phone: the server resolves the slot time) or the earlier order. Every existing check applies, with the chain's
  records (duplicate, Not given after Given, minimum interval), the earlier order's dose / route / schedule, R11
  (`late_entry_max_hours`, on the dose time and on the slot). A Given must have been given while the earlier order was
  active (a late entry); Not given / Held may be recorded now. The renewed order must be active; a voided earlier order's
  slots are neither listed nor recordable; a stopped order without an active successor stays refused (R1).
- Best guesses in `harness/board/DEFERRED.md` (2026-12-23 BUG-0360). Lookup / lock-order gap: SEC-1591 (P3).

## Amendment 2026-12-23 c (BUG-0361 / BUG-0362; built in 1.7.8, not deployed). DRAFT clinical rule, awaiting owner sign-off
- **Every slot names its order's dose.** `GET /agenticmrs/mar` items: `slots[].orderNumber`, `slots[].dose` (number or
  null), `slots[].doseUnits` and `slots[].route` (`{uuid, display}` or null), taken from the order the slot belongs to (the
  earlier order for a carried slot, else the item's order). The phone shows and sends this dose for a carried slot.
- **Dose check unchanged** (against the earlier order for a carried slot); its refusal (`agenticmrs.mar.doseMismatch`) on a
  carried slot names the earlier order, its dose in words and the slot time.
- **As-needed successor carries nothing, and nothing can be recorded for it.** A dose for an earlier scheduled order's
  slot whose active successor is as needed is refused (`agenticmrs.mar.orderNotActive`), whichever order the client names,
  the same rule as the due list. Best guesses in `harness/board/DEFERRED.md` (2026-12-23 BUG-0361 / BUG-0362).

## Amendment 2026-12-23 d (BUG-0364; built in 1.7.9, not deployed). DRAFT clinical rule, awaiting owner sign-off
- **The active order governs the doses after a renewal or change.** A slot of an earlier order whose window (the
  earlier order's window, for example +/-30 min) was still open when the order was renewed or changed belongs to the
  new, active order. It is listed once as that order's own slot (`earlierOrder: false`, `order` = the active order,
  its dose, units and route), whether or not it is recorded. Before this, the result depended on the minute the doctor
  signed.
- **Recording it.** A Given, Not given or Held with a dose time while the active order is active is stored on the
  active order and checked against its dose, with the stored warning `SLOT_OPEN_AT_RENEWAL` (audit). It is accepted
  whichever order the client names (`slots[].order` = the active order, or the earlier order). The timing (on time,
  early, late) uses the slot's original window. All chain checks still apply: one Given per dose time across the chain,
  the minimum interval, and the as-needed interval and count.
- **Order in force at the dose time.** A dose time before the renewal (a late entry for a dose given under the earlier
  order) stays on the earlier order with its dose (1.7.7 / 1.7.8 rules).
- **One slot.** If the active order has its own slot within half its dosing interval of that time, that slot is the
  dose. The earlier slot is not listed, and a dose for it after the renewal is refused (`orderNotActive`, "...is now the
  HH:MM dose of order ORD-n. Refresh the list"). If the frequency changes to times that skip the open slot, the slot is
  kept once on the new order.
- **Unchanged.** Slots whose window had closed before the renewal stay carried on the earlier order (amendments b and
  c, R-8 late-Given rule). Nothing is taken over by an as-needed, one-time or unscheduled active order. Only the newest
  renewal is compared: a slot of an order two renewals back is taken over only if it was still open at the newest one.
  Best guesses in `harness/board/DEFERRED.md` (2026-12-23 BUG-0364).

## Amendment 2026-12-24 e (BUG-0365 / SEC-1592; built in 1.7.10, not deployed). DRAFT clinical rule, awaiting owner sign-off
- **Which links make a chain.** Amendments a to d apply only along `previousOrder` links where the newer order's action
  is REVISE or RENEW (phone: REVISE for Renew and Change dose; stock O3: RENEW / REVISE). A NEW order that names a
  previousOrder starts its own chain and inherits no doses, PRN state or missed slots (as Stop + Order again; the
  `SAME_DRUG_OTHER_ORDER` warning still applies). Patient, drug concept, 10-step and 72 h limits are unchanged.
- **Label audit (SEC-1593).** The stored label (obs 118) also records `takenForOrder`, the order uuid signed into the
  label token. Best guesses in `harness/board/DEFERRED.md` (2026-12-24 BUG-0365).
