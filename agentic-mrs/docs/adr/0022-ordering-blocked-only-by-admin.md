# ADR 0022: Ordering is blocked only by an administrator (Deactivated / Not credentialed); licence expiry alerts only

Date: 2026-12-24 · Status: DRAFT (schema, TASK-0085a, built as episodes 1.9.1; owner decision 2026-12-24; security review pending: SEC-1821..1825)

## Context
The owner decided: "expired license shouldnt block ordering only deactivating or non credentialing of provider by
admin should". TASK-0077 (ADR 0019) computes a Provider attribute "Credential Status" (verified | pending | expired |
suspended) from the current licence and the nightly expiry job. That value is overwritten by the sync, so it cannot
carry an admin decision. Industry practice keeps the two apart: the organisation grants or suspends privileges
(Joint Commission MS.06.01.x, CMS CoP 42 CFR 482.22, NCQA CR), the EHR enforces it on the provider record (Epic SER
"active / can order", Cerner position + privileges), and licence / DEA expiry is a medical-staff-office alert.
OpenMRS core already has `provider.retired` (retire / unretire with reason, by, date).

## Decision
1. **Two admin states, both separate from licence expiry.**
   - **Deactivated** = core `provider.retired = true` (stock retire with reason; reactivate = unretire). It does not
     disable the user account (TASK-0076 does that).
   - **Not credentialed** = Provider attribute type **Ordering Privileges** (`credentialed | not_credentialed`, uuid
     `a9e1c005-0000-4000-8000-00000000000a`, `knowledgebase/credentialing/attribute-types.json`, loaded by kb-sync as
     the other credential attributes; no Liquibase). **Absent = credentialed**, so existing staff keep ordering.
   - `canOrder = !retired && orderingPrivileges != not_credentialed` (`CredentialChecks.orderingState`). Licence /
     DEA expiry and Credential Status are never read for it.
2. **Enforcement in one guard.** `OrderingPrivilegeGuard` is advice on `OrderService` (saveOrder,
   saveRetrospectiveOrder, saveOrderGroup) and `EncounterService.saveEncounter`. It is registered before
   SupervisorGuard. It refuses NEW / REVISE / RENEW orders whose orderer is blocked, or whose encounter names a
   blocked "Supervising provider". DISCONTINUE always passes. The guard reads only the providers already loaded:
   no query, no transaction, so the caller's unsaved session is never flushed (1.7.3 lesson). Pending orders follow
   the same rules: a blocked submitter can't submit unless every line is a stop; a blocked cosigner can't cosign
   (the order stays pending and Return still works); a submitter blocked after submit does not stop the cosign
   (the response carries a warning); blocked providers are left out of the cosigner and supervisor pickers.
3. **Admin control in the credentialing module.** `POST /agenticmrs/credentialing/provider/{uuid}/ordering |
   deactivate | reactivate` need Manage Credentials and a reason (1..255). Each change writes
   `agenticmrs_credential_history` rows (record_kind `provider`). An admin cannot change their own provider. The
   attribute is written directly, not through core `saveProvider`, because core's validator refuses providers that
   lack min-occurs-1 licence attributes. Retire / unretire use core with a lent Manage Providers privilege (the
   SEC-1775 pattern).
4. **Clinician view.** `GET /agenticmrs/ordering/status` (any signed-in user, own provider only) returns canOrder,
   state, reason and non-blocking licence / DEA notices.

## Consequences
- Codes the phone maps: `agenticmrs.ordering.providerDeactivated | providerNotCredentialed | supervisorNotPrivileged
  | submitterNotPrivileged | cosignerNotPrivileged`.
- Tagged, not hardened (dev phase): expired DEA does not block controlled substances (SEC-1821, P2; 21 CFR 1306.03,
  decide before US production); refusals only logged (SEC-1822); fhir2 / cascade write paths as SEC-1481 (SEC-1823);
  stock REST edits of the attribute / retire bypass the history (SEC-1824); status read on screen open only
  (SEC-1825).
- Best guesses (DEFERRED 2026-12-24 TASK-0085): absent = credentialed, DISCONTINUE allowed, active orders not
  auto-stopped, admin can't change their own provider, refusals not stored. The owner may change any of them.
