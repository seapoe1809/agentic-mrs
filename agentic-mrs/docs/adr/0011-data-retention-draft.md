# ADR 0011: Data retention per table (draft)

Date: 2026-12-15 · Status: proposed (draft, TASK-0003 item 3; built under the owner's "never wait" rule, logged in `harness/board/DEFERRED.md`; legal / owner sign-off pending)

## Context
`docs/schema/catalog.yaml` had `retention: TBD` on every table. The product is India-first with a US add-on, so one record can fall under both sets of rules. Retention is on the PHI-handling human-approval list, so this is a draft that nothing enforces yet.

## Decision
- Every table gets a retention **code**. The default comes from its classification, and some tables override it (`retention:` in `docs/schema/tools/seed-tables.yaml`). The full code texts and the source list are in that file under `retention_policy`.
- The default is the **strictest of India and US**. Shortening per market or per state can come later as config.

| Code | Rule (short) | Default for |
|---|---|---|
| R-MPI | Permanent (patient identity, identifiers, merge history) | `patient`, `person`, `person_name`, `patient_identifier`, `person_merge_log`, idgen identifier logs |
| R-CLIN | 10 y after last encounter; minors to age 28 if later; MLC: case closed + 10 y | PHI |
| R-STAFF | Kept while records are attributed to the person, else 6 y after the account ends | PII |
| R-FIN | 10 y after the financial year ends | FINANCIAL, stock movements |
| R-REF / R-CONF | Life of the system (retire, never delete) | REFERENCE / OPERATIONAL |
| R-SEC | 6 y (access and security state) | `user_role`, `user_property`, `user_security_state`, stock role scopes |
| R-OPLOG | 1 y (run and import logs) | OCL imports, report requests, export builds |
| R-TRANSIENT | 30 days after processing (working copies) | outbox, HL7 queue/error, JobRunr, locks |

- Nothing is deleted automatically. Destruction is a human-approved, logged job, and a legal hold suspends it.

## Sources
India: MCI (Professional Conduct, Etiquette and Ethics) Regulations 2002, reg. 1.3.1 (in-patient records, 3 y). NABH 5th ed. IMS chapter (the organisation sets its retention to meet statute). DISHA draft 2018 (consent, purpose limitation, no fixed period). DPDP Act 2023 s.8(7) and DPDP Rules 2025 (logs kept at least 1 y). Income-tax Rule 6F and Companies Act 2013 s.128(5) (financial records). US: HIPAA 45 CFR 164.316(b)(2)(i) and 164.530(j)(2) (6 y documentation). CMS 42 CFR 482.24(b)(1) (5 y) and 42 CFR 422.504(d)(2) (10 y). State medical-record laws (commonly 7-10 y; minors to majority plus several years). AHIMA practice brief "Retention and Destruction of Health Information" (2013). 31 USC 3731(b). 21 CFR 1304.04.

## Consequences
- 10 years is longer than India's 3-year floor. Storage cost rises, and DPDP purpose limitation requires that the reason (US and medico-legal exposure, continuity of care) be documented. The owner or counsel may choose shorter terms for India-only deployments.
- `catalog.yaml` shows the codes only after the proposed `gen_catalog.py` patch is approved (TASK-0003 Handoffs). Until then the codes live in the seed.
- A purge or archival job does not exist yet. It needs an ADR and human approval, because it is destructive.
