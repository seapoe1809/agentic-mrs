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
