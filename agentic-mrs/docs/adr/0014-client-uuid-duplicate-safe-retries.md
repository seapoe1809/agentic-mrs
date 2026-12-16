# ADR 0014: Duplicate-safe retries: the phone mints the record uuid once per save, and checks by uuid before it resends

Date: 2026-12-16 · Status: proposed (schema, TASK-0052; built under the owner's "never wait" rule; frontend change handed to humanizer, review by security)

## Context
On a flaky phone network a write can reach the server even though the response is lost (timeout, dropped socket, 502/504
from the gateway). The phone then shows an error, and the user taps Save again. Today every create POST lets the server
mint a new uuid, so that retry makes a second encounter, order, obs, visit, etc. (TASK-0044 B7, TRIAGE-2026-12-16 #7).

The usual fix is idempotency by natural key. The client creates the record's id once per user intent and sends the same
id on every retry, so a repeat collides with the first record and does not duplicate it. This is the same idea as the
`Idempotency-Key` header (IETF httpapi draft, Stripe) and FHIR "update as create" (`PUT /Type/{id}`) or conditional create
(`If-None-Exist`). OpenMRS REST accepts `uuid` on create for most resources, so no new header or table is needed.

## Evidence (live, 2026-12-16, dev stack: core REST webservices.rest 3.6.0, fhir2 4.3.0, queue 3.1.1, appointments, attachments)
Synthetic patient `Zzsc Zzscretry`. Each create was sent twice with the same client uuid. Everything was voided afterwards.

| Phone write (file) | Endpoint | Client uuid kept? | Same-uuid retry returns | Verify read |
|---|---|---|---|---|
| Vitals, visit note, typed result, ward ADT, orders (`vitals`, `notes`, `result-groups`, `ward`, `orders` .resource.ts) | `POST /encounter` (+ nested `obs[].uuid`, `orders[].uuid`) | **yes** (encounter, nested obs and nested order all kept) | 500 `Duplicate entry '<uuid>' for key 'uuid'` | `GET /encounter/{uuid}` |
| Order, retried with a NEW encounter uuid but the same order uuid | `POST /encounter` | yes | 500 `Editing the fields [encounter] on Order is not allowed` (still no duplicate) | `GET /order/{uuid}` |
| Same test order, all new uuids | `POST /encounter` | n/a | **201, a second active order**: core has no duplicate guard for test orders | none: only the client uuid protects orders |
| Lab results into an existing encounter (`lab-worklist`) | `POST /encounter/{uuid}` with `obs[]` | yes | **200, still one obs** (idempotent). Without obs uuids: 2 identical obs | `GET /obs/{uuid}` |
| Standalone obs: consent, critical notification (`guardian`, `lab-worklist`) | `POST /obs` | yes | 500 duplicate key | `GET /obs/{uuid}` |
| Patient photo (`patient-photo`) | `POST /obs` multipart, `uuid` inside the `json` part | yes | 500 duplicate key | `GET /obs/{uuid}` |
| Register patient (`registration`) | `POST /patient` (`uuid` and `person.uuid`) | yes | 500 `A different object with the same identifier value was already associated with the session` | `GET /patient/{uuid}` |
| New person: guardian, care team (`relationships`, `guardian`) | `POST /person` | yes | 500 duplicate key | `GET /person/{uuid}` |
| Relationship: guardian, family, care team | `POST /relationship` | yes | 500 duplicate key | `GET /relationship/{uuid}` |
| Person phone attribute | `POST /person/{p}/attribute` | yes | 201, same uuid, still one row (idempotent) | none needed |
| Start visit (`visit`) | `POST /visit` | yes | 400 `Visit.visitCannotOverlapAnotherVisitOfTheSamePatient` | `GET /visit/{uuid}` |
| Allergy (`allergies`) | `POST /patient/{p}/allergy` | yes | 400 `allergyapi.message.duplicateAllergen` | `GET /patient/{p}/allergy/{uuid}` |
| Add to queue (`queue`) | `POST /visit-queue-entry` (`uuid`, `queueEntry.uuid`) | yes | 400 `queue.entry.error.duplicate` | `GET /queue-entry/{uuid}` |
| Queue call-in / send (`queue`) | `POST /queue-entry/transition` | n/a (module mints the new entry) | 500 `Cannot transition a queue entry that has already ended` (no duplicate) | `GET /queue-entry?patient=&isEnded=false` |
| Program / episode enrol (`programs`, `episodes`) | `POST /programenrollment` | yes | 500 duplicate key | `GET /programenrollment/{uuid}` |
| Medicine review (`med-review`, our module) | `POST /agenticmrs/medreview` | yes | 500 duplicate key `agenticmrs_med_review_uuid` | `GET /agenticmrs/medreview/{uuid}` |
| Problem, free text (`conditions`) | REST `POST /condition` | yes | 500 duplicate key | `GET /condition/{uuid}` |
| Problem, coded (`conditions`) | **FHIR** `POST /Condition` with `id` | **no**: the id is ignored. `PUT /Condition/{new id}` gives 404, and `If-None-Exist: _id=` is ignored (201, new row) | 201, **duplicate** | switch to REST (below) |
| Problem, coded, via REST `{condition:{coded}}` | REST `POST /condition` | yes | 500 duplicate key | `GET /condition/{uuid}` |
| Immunization (`immunizations`) | **FHIR** `POST /Immunization` with `id` | **no** (same as Condition: PUT-create 404, `If-None-Exist` ignored) | 201, **duplicate** | check before resending (below) |
| Book appointment (`appointments`) | `POST /appointment` | **no**: a body `uuid` means "edit that appointment", so 400 (NPE) | without uuid: 200, **duplicate** | check before resending |
| Attachment (`attachments`) | `POST /attachment` multipart | **no** (`uuid` form field ignored) | 201, **duplicate** | check before resending |
| Critical result ack (our module) | `POST /agenticmrs/criticalresultack` | not tested | server is already idempotent per obs + user | none needed |
| Episode-encounter link (our module) | `POST /agenticmrs/episodeencounter` | expected yes (same base class as medreview), **not tested live** | expected 500 duplicate key | `GET .../{uuid}` |

Updates to an existing uuid (`POST /x/{uuid}`, end visit, resolve problem, end queue entry) resend the same values, so a
retry is harmless. Not tested: `POST /programenrollment/{uuid} {states}` and appointment status changes. These may
add a second state row or fail on a retry, so verify by reading back. They are out of scope here.

## Decision
1. **One uuid per user intent.** When a create form or sheet opens, the phone mints a v4 uuid (and a uuid for each
   nested obs or order line). It keeps those uuids in form state across every retry of that save. It mints new ones only
   after a confirmed save, or when the user starts a new, different item. A retry never mints a new uuid.
2. **Send it.** Every create in the "yes" rows sends `uuid` in the body (nested ones too). Registration also keeps the
   idgen identifier it got on the first try, because each idgen POST uses up a number.
3. **Unknown outcome means read, then decide.** If a save fails with no HTTP status (network error or timeout), a 502,
   503 or 504, or any of the duplicate replies in the table (500 duplicate or session error, and the 400 overlap,
   duplicate-allergen or duplicate-queue codes), the phone reads the record by uuid:
   - Found, not voided, and for the same patient: the save worked. Show "Saved" and revalidate as usual. If the user
     edited the form after the first try, say that the first version was saved and open it. Never claim the edited
     values were saved.
   - Not found (404): nothing reached the server. The user can tap "Try again", which resends the same uuid.
   - Found but for another patient, or voided: show an error and do not resend. Mint a new uuid only on a new user tap.
   Any other 4xx (a validation error) is shown as today, and the uuid is kept.
4. **FHIR creates.** fhir2 4.3.0 supports neither client ids nor conditional create.
   - Coded problems move to core REST `POST /condition {condition:{coded}, uuid}`, the same path free-text problems
     already use. fhir2 reads still list them (same `conditions` table).
   - Immunizations stay on FHIR (the obs-group mapping belongs to fhir2). Before resending, the phone runs
     `GET Immunization?patient=` and matches vaccine code, occurrence time to the second and the visit (`encounter`).
     A match counts as saved. Upstream fhir2 "update as create" would remove this step; it is logged as a follow-up.
5. **Appointments and attachments** cannot take a client id. Before resending, the phone checks: for an appointment,
   `POST /appointments/search {patientUuid, startDate}` and match service, start time and a status other than Cancelled;
   for an attachment, `GET /attachment?patient=&includeEncounterless=true` and match file name, caption and a time
   window. A match is shown as "This was already saved" and is not resent.
6. **No automatic resend.** The verify read can run on its own (it is a GET). A resend needs the user's tap
   (CLAUDE.md rule 3: no write to the chart without explicit human confirmation).
7. **No schema change.** The duplicate-key replies show that the `uuid` columns are already unique (encounter, obs,
   person, relationship, patient_program, conditions, agenticmrs_med_review). Visit, allergy and queue entry were
   stopped by a natural-key check first. Core declares `uuid` unique on those tables too. There is no Liquibase change
   and no catalogue change.

## Why not the alternatives
- **An `Idempotency-Key` header with a server-side key table.** This is more general, but it needs a servlet filter in
  front of core REST, a new table with retention, and response replay. Client uuids give the same protection on all but
  four of the phone's create calls, with no backend code.
- **"Check before resend" for everything.** Matching by content is fuzzy (two real identical vitals sets are possible).
  A uuid match is exact, so content matching is kept only for the four endpoints that cannot take an id.
- **Silently ignoring the 500 duplicate.** The 500 is not proof of success. Another patient's record could own the uuid
  (a bug or a forged id), so the verify read is required.

## Consequences
- The phone treats some 500 and 400 replies as "maybe saved". The verify read decides, so a real server failure still
  shows as an error.
- The duplicate-key 500 returns the SQL text and a stack trace in `error.detail`. This is already known (TASK-0031
  note). The phone must not show it.
- A multipart photo retry may write the image file to disk before the duplicate-key insert fails. That would leave an
  orphan file with no obs. Not verified; it is in the security handoff (SEC-0730 storage review).
- This is the first step of "offline capture + sync" (TRIAGE #7). A queued offline write can now be replayed safely with
  its uuid. Encrypted on-device draft storage remains SEC-0070.
