# HIPAA Security Rule — control map (skeleton)

Owner: security · Created: 2026-12-03 (TASK-0004) · Scope: 45 CFR 164.308 / 164.310 / 164.312.
R = required, A = addressable. Proposed Security Rule changes (HHS NPRM, Jan 2025) would remove most "addressable" leeway, e.g. mandatory encryption and MFA. **We plan every A spec as if it were R.**
Status: **planned** · **partial** · **present** · **n/a-customer** (a deploying clinic's policy, not product code; we provide templates).
Owners: agent names from `.claude/agents/` or *human* roles. Policies need human approval (CLAUDE.md).

## 164.308 Administrative safeguards

| Control | Spec | Requirement | Planned implementation | Owner | Status | SEC / link |
|---|---|---|---|---|---|---|
| (a)(1)(ii)(A) Risk analysis | R | Assess risks to ePHI | STRIDE threat models `docs/security/threat-models/`, updated per module | security | partial | platform.md |
| (a)(1)(ii)(B) Risk management | R | Reduce risks to reasonable level | SEC register; `make gates-prod` = zero open P1/P2; signed risk acceptances | security + human | partial | register.md |
| (a)(1)(ii)(C) Sanction policy | R | Sanctions for workforce violations | Policy template for deploying clinics | human (compliance) | n/a-customer | — |
| (a)(1)(ii)(D) Activity review | R | Regularly review audit logs, access reports | Access-audit module + admin report of PHI access, anomalies | backend owner + security | planned | threat model §5 R |
| (a)(2) Assigned security responsibility | R | Named security official | Product: security agent + human security lead; clinic: own official | human | planned | — |
| (a)(3)(ii)(A) Authorization/supervision | A | Workforce access supervised | Persona-based roles via Initializer; human-approved role changes | setup + human | planned | — |
| (a)(3)(ii)(B) Workforce clearance | A | Access appropriate to role | Persona matrix (`docs/personas/`) → privilege sets; review tests | humanizer + security | planned | — |
| (a)(3)(ii)(C) Termination | A | Revoke access on exit | Retire user + revoke sessions/device tokens; credentialing expiry hooks | backend owner | planned | — |
| (a)(4)(ii)(A) Isolate clearinghouse functions | R | If acting as clearinghouse | EDI module isolated; we use third-party clearinghouse | edi owner | planned | threat model §8 |
| (a)(4)(ii)(B)/(C) Access authorization / establishment & modification | A | Formal grant/change of access | Admin UI with approval + audit of role changes | backend owner + human | planned | — |
| (a)(5)(ii)(A) Security reminders | A | Awareness | Clinic training kit | human | n/a-customer | — |
| (a)(5)(ii)(B) Malicious software | A | Protect against malware | Image/dep scanning (Trivy, Semgrep), pinned images, MDM guidance for devices | security | partial | SEC-0005† |
| (a)(5)(ii)(C) Log-in monitoring | A | Monitor login attempts | Failed-login lockout (core) + alerting on anomalies | backend owner | partial | — |
| (a)(5)(ii)(D) Password management | A | Create/change/safeguard passwords | Password policy GPs, no default credentials, MFA, secret store for service accounts | setup + security | planned | SEC-0001, SEC-0002†, SEC-0007† |
| (a)(6)(ii) Security incidents | R | Identify, respond, mitigate, document | Incident runbook, breach-notification workflow (HIPAA + DPDP) | human (compliance) | planned | — |
| (a)(7)(ii)(A) Data backup plan | R | Retrievable exact copies of ePHI | Encrypted automated DB backups | setup | planned | SEC-0009† |
| (a)(7)(ii)(B) Disaster recovery | R | Restore lost data | Restore procedure + RPO/RTO; DR drill (plan §10) | setup | planned | — |
| (a)(7)(ii)(C) Emergency mode operation | R | Protect ePHI during emergency | Offline mobile mode with encrypted cache; read-only fallback | mobile owner | planned | threat model §2 |
| (a)(7)(ii)(D) Testing & revision | A | Test contingency plans | Scheduled restore tests in CI/ops | setup | planned | — |
| (a)(7)(ii)(E) Criticality analysis | A | Rank apps/data | Classification in `docs/schema/catalog.yaml` (PHI/FINANCIAL…) | schema | planned | TASK-0003 |
| (a)(8) Evaluation | R | Periodic technical/non-technical evaluation | Phase-gate security review, pen test before GA | security + human | planned | plan §9–10 |
| (b)(1) Business associate contracts | R | BAAs with vendors handling ePHI | BAA for cloud LLM, hosting, clearinghouse, payment processor; `cloud_requires_baa` enforced by ai-gateway | human (legal) | planned | threat model §7 |

## 164.310 Physical safeguards

| Control | Spec | Requirement | Planned implementation | Owner | Status | SEC / link |
|---|---|---|---|---|---|---|
| (a)(2)(i) Contingency operations | A | Facility access during emergencies | Hosting provider controls (cloud) / clinic policy (on-prem) | human | n/a-customer | — |
| (a)(2)(ii) Facility security plan | A | Protect facility & equipment | Inherited from hosting (SOC 2/ISO evidence) or clinic | human | n/a-customer | — |
| (a)(2)(iii) Access control & validation | A | Control physical access | As above | human | n/a-customer | — |
| (a)(2)(iv) Maintenance records | A | Document repairs/modifications | As above | human | n/a-customer | — |
| (b) Workstation use | R | Policies for workstation use | Clinic policy template; auto-logoff in app | human + frontend | planned | — |
| (c) Workstation security | R | Physical safeguards for workstations/devices | Device guidance: MDM, screen lock, remote wipe for phones | human + mobile owner | planned | — |
| (d)(2)(i) Disposal | R | Final disposal of ePHI media | Crypto-erase of encrypted volumes/devices; remote wipe | setup + mobile owner | planned | — |
| (d)(2)(ii) Media re-use | R | Remove ePHI before reuse | As above | setup | planned | — |
| (d)(2)(iii) Accountability | A | Record movements of hardware/media | Asset register (clinic / hosting) | human | n/a-customer | — |
| (d)(2)(iv) Data backup & storage | A | Backup before moving equipment | Covered by encrypted backups | setup | planned | SEC-0009† |

## 164.312 Technical safeguards

| Control | Spec | Requirement | Planned implementation | Owner | Status | SEC / link |
|---|---|---|---|---|---|---|
| (a)(2)(i) Unique user identification | R | Unique id per user | OpenMRS user accounts; no shared/default accounts; per-service accounts for scripts | setup + backend owner | partial | SEC-0001, SEC-0002† |
| (a)(2)(ii) Emergency access | R | Break-glass access | Break-glass privilege with justification + high-priority audit | backend owner + human | planned | — |
| (a)(2)(iii) Automatic logoff | A | Terminate idle sessions | Server session timeout + mobile biometric re-lock | backend + mobile owner | partial (core timeout) | — |
| (a)(2)(iv) Encryption & decryption | A | Encrypt ePHI at rest | DB/volume encryption, encrypted backups, encrypted device store | setup + mobile owner | missing | SEC-0009† |
| (b) Audit controls | R | Record & examine activity in systems with ePHI | Read + write access audit (REST/FHIR/AI/EDI/payments), immutable store, reports | backend owner + security | missing (writes only via core metadata) | threat model §5 R |
| (c)(2) Integrity — authenticate ePHI | A | Detect improper alteration | Core change history (voiding, not deleting); DB write restrictions; signed KB releases | backend owner | partial | SEC-0012 |
| (d) Person/entity authentication | R | Verify identity of users/entities | Passwords + MFA, biometric unlock on device, mTLS/signed webhooks for systems | backend + security | partial | SEC-0002†, SEC-0013 |
| (e)(2)(i) Transmission integrity | A | Prevent undetected modification in transit | TLS everywhere; signed EDI/webhooks | setup | missing | SEC-0003† |
| (e)(2)(ii) Transmission encryption | A | Encrypt ePHI in transit | TLS 1.2+ at gateway, JDBC TLS off-host, https-only scripts | setup | missing | SEC-0003†, SEC-0009†, SEC-0013 |

† = tag not yet in the generated register (scanner scope gap, see threat model §12).

## Related, not mapped yet
164.316 policies & documentation (6-year retention of policies), 164.314 BA requirements, Breach Notification Rule (164.400+), India DPDP Act 2023 (India-first market). Add these when Phase 4 (production hardening) starts.
