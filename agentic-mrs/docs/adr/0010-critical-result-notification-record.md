# ADR 0010: Critical-result notification record = obs group on the lab order

Date: 2026-12-15 · Status: proposed (draft; built under the owner's "never wait" rule, logged in `harness/board/DEFERRED.md`)

## Context
When the lab enters a critical value, the lab technician phones or tells the ordering clinician. The phone (TASK-0042 #2) records "who was told, when, read back" in the order's free-text `fulfillerComment`. Any later status call can overwrite it, it is not structured, and it has no audit trail (SEC-1121, P2). TJC NPSG.02.03.01, CAP GEN.41320/41330, CLSI GP47 and ISO 15189:2022 7.4.1.3 (NABL 112 in India) all require a record of the date and time, who reported, who received, the result, and read-back for verbal reports.

The only critical-result storage is `agenticmrs_critical_result_ack` (ADR 0009 amendment 2026-12-09). It has one row per (critical obs, user) recording that a clinician acknowledged in the app. `/agenticmrs/criticalresult` is a read-only view over obs plus that table. There is no `agenticmrs_critical_result` table.

## Options
1. **Obs group on the lab order's encounter (chosen).** One group concept with these members: person told (Text), method (Coded: telephone, in person, secure message, other), read back (Boolean), and an optional note. `obs.order_id` is the lab order, which is the same order the critical result obs carry, so the link is a real FK. `obs_datetime` is the time told. `creator` is who told. Core, REST and FHIR (Observation + `hasMember`) handle it with no code.
2. Extra columns or a new action on `agenticmrs_critical_result_ack`. Rejected. An ack row means "a clinician acknowledged", and it removes the critical from the unacknowledged list (Today tile, Summary). A bench notification must not do that. The table is also unique per (obs, user), which does not fit several call attempts. And it would need Java, REST and privilege changes.
3. A new `agenticmrs_critical_result_notice` table. Rejected for now. It needs an entity, DAO, REST, privileges (human approval) and a redeploy, for data that core obs already model.
4. FHIR Communication. This is the ideal shape (sender, recipient, sent, medium, about), but fhir2 4.3.0 here has no Communication resource (checked at `/metadata`). A later Communication facade can map option 1 without a data change: recipient ← person told, medium ← method (v3 ParticipationMode PHONE/FACE/ONLINEWRIT), about ← the order's critical obs.

## Decision
- Option 1. Concepts are in `docker/initializer/concepts/agenticmrs-critical-notification.csv` (uuids `c7e1a046-0000-4000-8000-0000000000xx`). The phone config is `knowledgebase/labs/critical-notification.json` (`status: draft`), served as `criticalNotification`.
- The rule is a draft taken from industry standard: verbal methods expect read-back. If read-back is missing, the phone asks once more ("Save without read-back"). It never blocks the record, and the record honestly stores `read back = false`.
- Notification ≠ acknowledgement. The critical stays on the unacknowledged list until a clinician acknowledges it (ADR 0009).
- No table or column change. No Liquibase. `agenticmrs_critical_result_ack` is unchanged.

## Consequences
- This closes the storage part of SEC-1121: obs are immutable, a correction is void + new with a reason, and creator and date_created are kept. The SEC-1121 tag sits in phone code (`lab-worklist.resource.ts`). The humanizer removes it when the phone switches (TASK-0046 Handoffs).
- The record is PHI (staff name, patient context) in `obs`, which is already PHI in the catalogue. No new privilege is needed: lab staff already have Add/Get Observations. The generic-privilege concerns stay under SEC-0488.
- fhir2 does not emit `basedOn` for `obs.order`. FHIR readers find the record by `code` + `patient` (or encounter), not by ServiceRequest.
- Free-text "person told" is not linked to a provider record. This is deliberate: covering staff may have no account. Revisit if analytics need it.
