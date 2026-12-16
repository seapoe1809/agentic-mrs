# ADR 0012: A child's guardian, guardian phone and guardian consent use core relationship, person attribute and obs

Date: 2026-12-15 · Status: proposed (draft; built under the owner's "never wait" rule, logged in `harness/board/DEFERRED.md`; owner / privacy-counsel sign-off pending)

## Context
TASK-0044 #9 shows "Parent/guardian: name (relation)" on a child's chart. It finds the guardian by matching the relation words parent, mother, father or guardian, so a renamed or translated type breaks it. Lane B (B6) asked for a proper guardian type, the guardian's phone, and a consent record.

Standards: HL7 FHIR R4 RelatedPerson (relationship, telecom) and Consent (status, performer, provision.type, provision.purpose). HL7 v3 RoleCode GUARD, PRN, MTH and FTH. India DPDP Act 2023: s.2(f) defines a child as under 18. s.9(1) requires verifiable consent from a parent or lawful guardian, s.9(3) bans tracking and targeted advertising aimed at children, and s.6(4) makes withdrawal as easy as giving consent. The DPDP Rules 2025 add verification, either from reliable details already held or from a virtual token. Their Fourth Schedule exempts clinical establishments from s.9(1)/(3) as far as needed for the child's health services. US HIPAA 45 CFR 164.502(g) makes the parent or guardian the personal representative of an unemancipated minor.

## Decision
No new table, column, attribute type or Liquibase change.

| Need | Storage |
|---|---|
| Guardian type | Existing Initializer type **Guardian/Ward** `2b8aaf80-1057-42a0-ac07-939d01f56837` (TASK-0031, v3 GUARD) and core **Parent/Child** `8d91a210-c2cc-11de-8d13-0010c6dffd0f` (v3 PRN). In both, the guardian is person A and the child is person B. The list lives in `knowledgebase/clinical/guardian-consent.json` and is served as frontend config `guardian.relationshipTypes`. The phone matches on type uuid and side, not on words. |
| Guardian phone | The guardian person's own core **Telephone Number** attribute (`14d4f066-…`, already searchable). This is FHIR RelatedPerson.telecom. The number is not copied onto the child. If the guardian is not registered, the UI creates a plain person with name and phone (no patient record). |
| Consent | A **person-level obs group** on the child (no encounter), concept `6a1d9e70-0000-4000-8000-000000000020`. Members: decision (given, withdrawn or refused), scope (care and health record, messages, sharing, de-identified research/AI), given by (Text = guardian person uuid), verification method (in person, existing verified record, digital token, other) and an optional note. `obs_datetime` is when the decision was made and `creator` is who recorded it. The newest non-voided group per scope wins. A withdrawal is a new group, and a correction is void + new. Concepts: `docker/initializer/concepts/agenticmrs-guardian-consent.csv`. |
| Child age | `child_under_years: 18` in the knowledgebase. It is config, so a US state or a later rule can change it. |

### Why not the alternatives
- **New person attribute types on the child** ("guardian phone", "consent given"). These would duplicate the guardian's own phone and fall out of sync. An attribute keeps only one value per type, so the history of each scope (given, then withdrawn) would survive only in voided rows.
- **A new `agenticmrs_consent` table.** This is the most exact fit for FHIR Consent, but it needs a module, REST, privileges and human approval, for data that obs already model immutably with audit. fhir2 4.3.0 has no Consent resource (404), so a table would not give a FHIR path either. If enforcement later needs FKs (consent → relationship), this is the upgrade path, and a migration from the obs groups is straightforward.
- **Attributes on the relationship.** Core relationships have no attributes.

## Consequences
- Draft and advisory only. Consent never blocks care or an emergency (DPDP s.7(d), Fourth Schedule). Messages, sharing and AI paths do not check it yet (SEC-1192). Enforcing it per scope is a later security task.
- "Given by" is a uuid string with no FK, so a merged or voided guardian person leaves a dangling reference. The UI shows "guardian record removed".
- Core does not validate coded answers (checked live: a decision obs with a scope answer was accepted). Writers must use the config lists.
- fhir2 RelatedPerson reads a relationship by uuid but maps only patient and gender. It has no relationship code, no telecom and no `patient` search. A FHIR client therefore gets the guardian's role and phone only through REST until fhir2 improves upstream.
- Classification is unchanged at table level: `relationship`, `person_attribute` and `obs` are already PHI. The catalogue notes and connection C-115 are updated.
