# ADR 0009: Chart data model for episodes, care plans, care team, family, custom metrics and order sets

Date: 2026-12-06 · Status: accepted for additive changes (owner, 2026-12-06: "edit db as necessary to accommodate new functionalities. add to db schema the changes"). Destructive changes are still not approved.

## Context
TASK-0028, TASK-0029 and TASK-0030 need these on the phone: episodes of care that group encounters, care plans, a PCP and a health care proxy, family links, a saved default location, patient and result photos and PDFs, custom vitals metrics, result groups, and order sets. The rule is lean first: use what O3 already has before adding tables. FHIR R4 semantics guide the choices: EpisodeOfCare, CarePlan, RelatedPerson and Patient.generalPractitioner.

## Decision
| Need | Storage | New? |
|---|---|---|
| Episode of care | Core `patient_program`, program "Episode of care". fhir2 already maps PatientProgram to FHIR EpisodeOfCare (read). `dateEnrolled` is the start date (editable) and `dateCompleted` is the end. A free-text title is the program attribute "Episode title". | Config (Initializer) |
| Encounter in an episode | **New table `agenticmrs_episode_encounter`** (episode = patient_program, encounter). New module `agenticmrsepisodes` 1.0.0 with REST at `/ws/rest/v1/agenticmrs/episodeencounter`. | **New table + module** |
| Care plan | Core `patient_program` with care-plan programs ("General care plan", "Oncology care plan"; more are config rows). Program attributes hold the description and goals. Status comes from `dateCompleted`. The card's other parts read existing data: active orders, appointments, relationships, encounter providers. | Config |
| PCP, health care proxy, specialist | Core `relationship` with new relationship types (A = PCP / proxy / specialist, B = patient). The PCP is the provider's person, or a plain person for an outside doctor. | Config |
| Family | Core `relationship`. Existing types plus Spouse, Partner, Grandparent/Grandchild, Guardian/Ward. The type label is the tag. | Config |
| Default location | Core `user_property` `defaultLocation` (what O3 login uses). | None |
| Patient photo | Core complex obs, concept "Patient Identification Photo" (what O3 registration and the banner use). | None |
| Result photo/PDF | attachments module 4.1.0 (jpeg/png/pdf, 5 MB). | None |
| Custom vitals metrics | Numeric concepts created over REST, gathered in the new concept set "Custom vital signs". | Config |
| Result groups | New concept sets for Chemistry, Hematology, Pathology, Radiology, Microbiology and Other (blood gas, peripheral smear, immunology) over existing lab concepts. | Config |
| Order sets | Core `order_set` over REST. Initializer 2.12 has no order-set loader. | None |

### Why the link is a new table
Core has no encounter to program column and no encounter attributes. The alternatives were weaker:
- An obs per encounter holding the episode uuid has no referential integrity, puts noise into obs and FHIR Observation, and every query would need a string join.
- A visit attribute only groups visits, not single encounters, and an episode spans visits.
- The tasks module's FHIR CarePlan maps one task to one CarePlan. It can hold care-plan activities, but not an episode or a care-plan header.

A link table with FKs is the FHIR `Encounter.episodeOfCare` reference. Bahmni's episodes module uses the same design. Because the episode itself stays a PatientProgram, fhir2 EpisodeOfCare keeps working with no new FHIR code.

### Why care plans are patient programs (not a new table)
A care plan header has a type, a period, a status and free-text intent and goals. PatientProgram plus program attributes covers all of these. O3 desktop already shows them under Programs, and the types are Initializer config. Activities stay where O3 already stores them: orders, appointments, tasks.

## Migration rules followed
- Liquibase `src/backend-modules/agenticmrs-episodes/api/src/main/resources/liquibase.xml`: two changeSets, each guarded by a `MARK_RAN` precondition (idempotent), additive only (create table, unique key, index, FKs), forward-only. No openmrs-core table is altered; core tables are only referenced.
- Unlink is a void. Re-linking the same pair un-voids the same row (unique key on `patient_program_id, encounter_id`).
- The module uses existing privileges only ("Get Encounters", "Get Patient Programs", "Edit Encounters"). No roles or privileges were changed.

## Consequences
- Episodes and care plans share `patient_program`. The UI tells them apart by configured program uuids (`episodeProgramUuid`, `carePlanProgramUuids`). Desktop "Programs" lists both.
- Core allows overlapping enrollments in the same program. Amended 2026-12-06 (BUG-0017/0018): agenticmrsepisodes adds a PatientProgram validator that refuses a NEW open enrollment, or (BUG-0026) re-opening/un-voiding an existing one, when the patient already has an open one in the same program (rows already open stay editable, ends are never blocked), for the programs in global property `agenticmrsepisodes.singleOpenProgramUuids` (Episode of care + care-plan programs). No table change; turn off by emptying the property.
- The module ships as `docker/modules/agenticmrsepisodes-1.0.0.omod` (built by `src/backend-modules/agenticmrs-episodes/build.sh` with the public Maven image) and is mounted by `docker/compose.agenticmrs.yml`.
- Catalogue, ERD and connections are updated (`docs/schema/`). `docs/schema/tools/check_drift.py` compares the DB with the catalogue. Wiring it into the `schema-drift` gate needs owner approval (gate change).
