# ADR 0016: Mid-level providers sign under a recorded supervising doctor, enforced on every encounter save

Date: 2026-12-19 · Status: proposed (schema, TASK-0071; PERSONAS.md §6; security review pending: SEC-1480..1482)

## Context
PERSONAS.md §6: a mid-level (NP / PA / clinical officer) picks a supervising doctor for the session, and every order
or note they sign records that doctor. Nobody approves anything (this is not cosign, ADR 0015). The server must
refuse an order or note from a mid-level with no supervising provider, or with a supervisor who is not a doctor.
O3 has no such rule. A phone-only rule would not cover the desktop apps, fhir2 or a hand-made REST call.

## Decision
1. **Who is a mid-level:** the authenticated user holds role `Organizational: Mid-level Provider`, directly or through
   an inherited role (role closure). Super-user status does not count: core `User.hasRole(r)` is true for every role of
   a super user, so the rule uses `hasRole(r, true)`.
2. **Who may supervise ("eligible doctor"):** the cosigner rule (ADR 0015) minus mid-levels. That is a non-retired
   provider whose person has a non-retired user who holds `AgenticMRS: Cosign Orders` and `Add Orders` and is **not**
   a mid-level, and who is never the mid-level themself. In roles v8 this means doctors and admins. Mid-levels hold
   Cosign Orders for nurse orders, which is why they are excluded explicitly. No new privilege, so no roles v9 is
   needed.
3. **Where it is enforced:** a module AOP advice (`SupervisorGuard`, config.xml `<advice>`) on
   `org.openmrs.api.EncounterService` and `org.openmrs.api.OrderService`. Core adds it to the service proxies, inside
   the service transaction. This covers every write that goes through those two services: REST POST /encounter and
   /order, the O3 desktop apps and the module's cosign path. The advice checks these calls:
   - `saveEncounter`;
   - `saveOrder` / `saveRetrospectiveOrder` of a new order (checks the order's encounter);
   - `discontinueOrder` (checks the given encounter);
   - `saveOrderGroup`.

   The nested `saveOrder` calls that core makes inside `saveEncounter` are not checked a second time. Every other
   method passes through.

   **Correction (2026-12-19, SEC-REVIEW-2026-12-19c, SEC-1481): the rule does NOT cover writes that skip these
   service proxies.** An earlier draft of this section said it covered fhir2. That was wrong. Not covered today:
   - **fhir2 Encounter and Observation writes** (create / update / patch). fhir2 saves through
     `BaseFhirDao.createOrUpdate`, i.e. Hibernate `session.saveOrUpdate`, and never calls EncounterService or
     ObsService. A mid-level can create a Visit Note encounter and its obs over FHIR with no supervisor. (fhir2 4.3.0
     has no MedicationRequest create and no ServiceRequest writes, so orders cannot be created through fhir2.)
   - **REST POST /visit with nested encounters.** They are saved by the visit cascade, not by
     `EncounterService.saveEncounter`.
   - **`ObsService.saveObs`** (REST POST /obs) into an existing note encounter.

   These are note-only gaps (no orders), need a hand-made call, and stay attributable to the mid-level's account. They
   are tagged SEC-1481 (P3). The fix (advice or a Hibernate interceptor that also sees session writes, or
   blocking those write paths for mid-levels) is deferred to TASK-0069.
4. **Which saves count** (only when the user is a mid-level):
   - an encounter that adds at least one **new order** (any type);
   - a **note** encounter, i.e. a type listed in GP `agenticmrsepisodes.supervisor.noteEncounterTypeUuids` (default:
     Visit Note `d7151f82-…`, Hand-over (SBAR) `4592c604-…`), when it is new or gains new obs (an edit).

   These do **not** count: vitals and other obs-only encounters (results, uploads, immunizations), voided encounters
   (the void path), and untouched re-saves. Vitals are measurements, not a signature, and §6 says "orders, notes".
   The pending-order submission (a nurse) is not an encounter, so it is not affected.
5. **What satisfies it:** a non-voided encounter provider in the encounter role from GP
   `agenticmrsepisodes.supervisor.encounterRoleUuid` (default `5c0a1f57-0071-4a10-9a05-000000000001`; blank or unknown
   falls back to the role named "Supervising provider"), whose provider is eligible. If none is found, the save is
   refused with a 400 `ValidationException` that carries a global error. The codes are
   `agenticmrs.supervisor.required`, `.ineligible` and `.notConfigured`. The message is in
   `error.globalErrors[0].message`. A missing role refuses mid-level orders and notes. That is fail closed.
6. **Not affected:** non-mid-level users, daemon / scheduler saves (`Daemon.isDaemonThread` / daemon user) and
   unauthenticated calls (core refuses those anyway).
7. **Session supervisor:** user property `agenticmrs.defaultSupervisor` (a provider uuid), set only through
   `POST /agenticmrs/me/supervisor`, which validates eligibility. It is also the default next time. The phone adds the
   supervisor to the encounters it saves. In the cosign path the server adds it itself when the cosigner is a
   mid-level: a third encounter provider, after the cosigner and the submitter.
8. **No schema change:** a user property and an encounter provider are enough. No Liquibase changeSet.

## Consequences
- The desktop O3 apps cannot save orders or visit notes for a mid-level, because they do not add a supervising
  provider. This is intended: mid-levels work on the phone.
- An encounter saved before cycle 5 without a supervisor can still be voided, or re-saved untouched, by a mid-level.
  Adding a note or an order to it needs a supervisor.
- Gaps tagged: SEC-1480 (recorded, not attested; no team scope), SEC-1481 (not covered: ObsService.saveObs into a
  note encounter, fhir2 Encounter / Observation writes, POST /visit nested encounters; see §3), SEC-1482 (staff name
  enumeration).
