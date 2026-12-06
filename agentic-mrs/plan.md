# AgenticMRS — Plan

> Working name: **AgenticMRS** (placeholder — final brand TBD).
> A mobile-first, AI-assisted EMR + practice-management + billing platform, derived from **OpenMRS 3.x (O3)** and released under the same license under a new name.
> Built by a **lean multi-agent harness** (Claude Code subagents + deterministic quality gates + human approval at clinical/financial/security boundaries).
>
> Previous draft preserved at `plan.v0.md`.

---

## 0. Ground rules (read first)

1. **License & name.** OpenMRS code is under the **OpenMRS Public License 2.0 = MPL 2.0 + Healthcare Disclaimer**. We keep that license for all derived code, keep every existing copyright/license header, and add the same header to new files. MPL is *file-level* copyleft: modified OpenMRS files stay MPL; new modules may also be MPL (chosen: yes, everything MPL 2.0 + HD for simplicity).
   "OpenMRS" is a trademark — **do not** use it in the product name, app-store listing, logo, or domain. "Built on OpenMRS" attribution in About/NOTICE is fine. Verify current trademark policy in Phase 0.
2. **Reuse over rewrite.** Same build as O3: Java/Spring `openmrs-core` + modules backend, React/TypeScript microfrontends (`esm-*`) on `openmrs-esm-core`, Docker distro. We add/override modules; we do not hard-fork core unless forced.
3. **AI assists, deterministic code decides.** AI never: submits a claim, signs an order, changes a permission, or writes to the chart without a human confirming. Claims (837) and remits (835) are produced/parsed by validated deterministic code; AI only suggests codes and explains denials.
4. **No real PHI anywhere except production.** Dev/test uses Synthea synthetic patients + generated fixtures. A hook blocks commits that look like real PHI.
5. **Every agent output passes a gate.** If a gate can't be automated, it's a human approval checkpoint — never "trust the agent".
6. **Lean.** Start with the minimum set of agents active; activate others when their phase begins. Prefer one script over one more agent.

---

## 1. Target product

| Area | Scope | O3 starting point (github.com/openmrs) |
|---|---|---|
| Mobile app | Phone-first UI for clinicians, front desk, patients; offline capable; biometrics login | `openmrs-esm-core` (app shell, offline support), new `esm-*` mobile modules, **Capacitor** wrapper for iOS/Android |
| Registration / intake / queues | Intake, identity, appointments, check-in, triage | `openmrs-esm-patient-management`, `openmrs-module-queue`, appointments module |
| Chart | Summary, vitals, notes, orders, results, meds, allergies | `openmrs-esm-patient-chart`, `openmrs-form-engine-lib` |
| Episodes of care | Longitudinal episodes linking encounters/orders/referrals | New module `agenticmrs-episodes` (FHIR `EpisodeOfCare`) |
| People / credentialing | Practitioner profiles, licenses, NPI, expiries, privileges | `openmrs-module-providermanagement` + new `agenticmrs-credentialing` |
| Billing / RCM | Charge capture, invoices, payments, 837P/I, 835, 270/271, 276/277 | `openmrs-module-billing` + `openmrs-esm-billing-app` + new `agenticmrs-edi` |
| Payments | Card, bank, **Bitcoin (BTC)** | New `agenticmrs-payments`; BTC via self-hosted **BTCPay Server** |
| Clinical AI / CDS | Chart summary, med/lab intelligence, pathway suggestions | New `agenticmrs-cds` service exposing **CDS Hooks**; CQL pathways |
| Interop | FHIR R4 API | `openmrs-module-fhir2`, `openmrs-module-webservices.rest` |
| Config-as-code | Concepts, forms, roles, locations | `openmrs-module-initializer` + OCL/CIEL dictionary |
| Distro | Reproducible build | Fork of `openmrs-distro-referenceapplication` → `agenticmrs-distro` |

**Mobile approach (decision):** O3 microfrontends rendered as a mobile-first PWA, wrapped by Capacitor for native features (biometrics, camera, push, secure storage). This keeps "same build" (one TypeScript/React codebase) and reuses O3 offline sync. Supersedes the Flutter idea in v0 — revisit only if Capacitor performance fails the Phase 1 gate.

**Markets:** India-first and US. Day-to-day billing uses **work units** from the knowledgebase (no CPT licence needed): price = units × unit rate, with the rate per currency in `knowledgebase/billing/unit-rates.json` (e.g. 1 unit = ₹5000 or $100). US payer claims (837/835, HIPAA, X12 5010) are a later add-on; they would then need CPT/HCPCS mapping from work units.

**Knowledgebase (`knowledgebase/`):** human-edited JSON that auto-loads into OpenMRS through the Initializer module: work units (OP-NEW 2, OP-FU 1, IP-D1 2, IP-FU 1), unit-adding modifiers for procedures, unit rates, payment modes, adult lab reference ranges, and credentialed providers/nurses. `make kb-sync` / `kb-reload` / `kb-watch`.

---

## 2. Lean harness

The harness is the repo itself: agent definitions, skills, hooks, gates, a task board, evals and metrics. No custom agent framework.

### 2.1 Layout

```
agentic_mrs/
├── CLAUDE.md                     # project rules every agent inherits (ground rules above, condensed)
├── plan.md
├── .claude/
│   ├── agents/                   # one file per agent: role, owned paths, tools, gates, escalation
│   │   ├── orchestrator.md
│   │   ├── setup.md
│   │   ├── schema.md
│   │   ├── humanizer.md
│   │   ├── ui-tester.md
│   │   ├── persona.md
│   │   ├── patient-journey.md
│   │   ├── people.md
│   │   ├── billing.md
│   │   ├── clinical-ai.md
│   │   ├── security.md
│   │   └── (later) mobile.md, payments.md, pharmacy.md, devops.md, docs.md
│   ├── skills/                   # reusable know-how, loaded on demand
│   │   ├── o3-esm-module/        # how to scaffold/test an esm-* microfrontend
│   │   ├── openmrs-backend-module/
│   │   ├── fhir-r4/
│   │   ├── x12-5010/             # 837P/837I/835/270/271/276/277 rules + StAEDI usage
│   │   ├── sec-tag/              # security tagging convention (§5)
│   │   └── synthea-fixtures/
│   └── settings.json             # permissions + hooks (lint, PHI scan, sec-tag check)
├── harness/
│   ├── board/                    # tasks as markdown (or mirror to GitHub Issues, label agent:<name>)
│   │   └── TASK-0001.md          # id, agent, inputs, acceptance criteria, gate, status
│   ├── gates/                    # deterministic checks, all runnable locally + CI
│   │   ├── build.sh  unit.sh  e2e.sh  a11y.sh  visual.sh
│   │   ├── x12-validate.sh       # 837/835 against 5010 implementation-guide rules
│   │   ├── schema-drift.sh       # live DB vs docs/schema/catalog.yaml
│   │   ├── sec-tags.sh           # builds security register, fails on untagged risky patterns
│   │   ├── phi-scan.sh           # blocks real-looking PHI in fixtures/logs
│   │   └── license-headers.sh    # MPL+HD header present on every source file
│   ├── evals/<agent>/            # golden tasks per agent (input → expected properties)
│   ├── config.yaml               # harness provider settings: local | cloud per agent (§7.4)
│   ├── metrics/                  # runs.jsonl appended per task: agent, gate results, retries, tokens, human edits
│   └── reports/YYYY-MM.md        # orchestrator monthly review
├── docs/
│   ├── adr/                      # architecture decision records
│   ├── schema/                   # catalog.yaml + generated ERD (SchemaSpy)
│   ├── personas/  journeys/  pathways/
│   ├── security/register.md      # generated from sec tags
│   └── refdata/README.md         # reference DB sources, versions, licenses
└── src/ (submodules or forks)
    ├── distro/                   # agenticmrs-distro (Docker compose, initializer configs)
    ├── backend-modules/          # agenticmrs-episodes, -credentialing, -edi, -payments, -cds
    ├── frontend/                 # esm-* monorepo for new/overridden microfrontends
    └── mobile/                   # Capacitor shell
```

### 2.2 How a task flows

```
human/orchestrator writes TASK → assigned agent works in a git worktree
  → runs its gates locally → opens PR
  → ui-tester / security review the PR (independent agents, not the author)
  → CI re-runs all gates
  → human approval required if PR touches: clinical logic, billing output, permissions, auth, PHI handling, licenses
  → merge → metrics row appended
```

Rules:
- One agent = one owned set of paths. Writes outside owned paths require a PR the owner agent reviews.
- Author agent never reviews its own work. Tester and Security are always independent.
- Agents run with least-privilege tool lists (e.g. `ui-tester` can't edit `src/`, only `tests/` and reports; `security` can only add tags/comments and register entries, not change logic).
- Every decision with lasting impact → an ADR in `docs/adr/`.

### 2.3 Agent file template (`.claude/agents/<name>.md`)

```markdown
---
name: billing
description: Builds charge capture, invoices, 837/835 EDI. Use for any billing/RCM task.
tools: Read, Grep, Glob, Edit, Write, Bash
---
Mission: …
Owns: src/backend-modules/agenticmrs-edi/**, src/frontend/esm-billing-*/**, docs/billing/**
Must not: submit to real clearinghouses; use real PHI; change roles/privileges.
Inputs: TASK file, docs/schema/catalog.yaml, skills/x12-5010
Done when: gates x12-validate, unit, e2e pass; sample 837 round-trips; ADR written if design changed.
Escalate to human: payer-specific rules, coding policy, anything touching money movement.
```

---

## 3. Agent roster

Active from day 1 = ★. Others activate in the phase shown.

| # | Agent | Mission | Key outputs | Gate | Human approval |
|---|---|---|---|---|---|
| 1 ★ | **Orchestrator** | Plans sprints, assigns tasks, tracks board; **monthly** evaluates and improves agents (§6) | Board, `reports/YYYY-MM.md`, PRs to `.claude/agents/*` | Report generated; proposed prompt changes pass evals | Merges any agent-definition change |
| 2 ★ | **Setup** | Reproducible env: O3 distro fork, Docker compose, MySQL/MariaDB, reference DB loading, Synthea seed | `make up` works from clean clone in < 30 min; `docs/refdata/` | `build.sh`, smoke test, fresh-clone CI job | Reference data licensing |
| 3 ★ | **Schema** | Single authoritative schema catalogue + Liquibase migrations for new modules | `docs/schema/catalog.yaml`, ERD, migrations | `schema-drift.sh` | Destructive migrations |
| 4 ★ | **Humanizer** | Human-centred mobile UI: cut taps, plain language, one-hand use, design for stressed clinicians and anxious patients | Design tokens, Carbon-based mobile components, screen specs, copy guide | Tap-count budget per journey, readability score, design review checklist | New patterns before build |
| 5 ★ | **UI Tester** | Independently tests every screen | Playwright (mobile viewports), axe a11y, visual regression, journey sims, defect reports | `e2e.sh`, `a11y.sh` (WCAG 2.2 AA), `visual.sh` | — |
| 6 ★ | **Security** | **Tags** code that must be secured before production (§5); threat models; dependency/secret scans | `docs/security/register.md`, threat models per module | `sec-tags.sh`, SAST (Semgrep), deps (OWASP DC / Trivy), gitleaks | Any risk accepted rather than fixed |
| 7 | **Persona** (P1) | Personas + RBAC: patient, doctor, nurse, front desk, pharmacist, lab tech, biller, admin, medical director, auditor | `docs/personas/`, permission matrix → Initializer `roles.csv`/privileges | Matrix tests: every persona × every endpoint/screen allowed/denied as specified | All permission changes |
| 8 | **Patient Journey** (P1) | Intake → identity → booking → check-in/triage → visit → orders/results → treatment → checkout → follow-up; **episode-of-care manager** | `docs/journeys/`, flows, `agenticmrs-episodes` spec | Each journey has an e2e test that passes | Clinical workflow sign-off |
| 9 | **People / Credentialing** (P2) | Doctor/nurse profiles, licenses, NPI (NPPES lookup), DEA, board certs, expiry alerts, privileges, on/offboarding | `agenticmrs-credentialing`, FHIR `Practitioner`/`PractitionerRole` | Unit + e2e; expired credential blocks ordering privilege | Privilege grants |
| 10 | **Billing / EDI** (P2) | Charge capture, fee schedules, invoices, 837P/837I, 835 posting, 270/271, 276/277, denials worklist | `agenticmrs-edi` (Java, **StAEDI** for X12), billing UI | `x12-validate.sh`, round-trip tests, reconciliation tests (Σ charges = Σ payments + adjustments + AR) | Clearinghouse go-live, coding rules |
| 11 | **Payments** (P2) | Card/bank gateway + **BTC via BTCPay Server** (Greenfield API, webhooks), idempotent posting, refunds | `agenticmrs-payments` | Idempotency + reconciliation tests; webhook replay tests | Any money-movement config |
| 12 | **Clinical AI** (P3) | Chart summary, med/allergy/lab trend intelligence, missing-data flags, **CDS pathways in chart** via CDS Hooks cards; evidence-linked, clinician-reviewed | `agenticmrs-cds`, pathway library (CQL), chart widget | Clinical eval set (§7.3): accuracy, citation presence, zero auto-writes; latency budget | Every pathway + model change (clinical lead) |
| 13 | **Mobile** (P1) | Capacitor shell, biometrics, secure storage, push, offline sync conflict UX | iOS/Android builds | Device-farm smoke, offline test suite | Store submission |
| 14 | **DevOps** (P4) | CI/CD, envs, backups, observability, IaC | Pipelines, Terraform, runbooks | DR drill passes RPO/RTO | Prod changes |
| 15 | **Pharmacy** (later) | Formulary, eRx, dispensing, stock, reconciliation | Module | — | — |
| 16 | **Docs** (cheap, any phase) | User guides, API docs from code | `docs/` | Link check | — |

Merged on purpose (lean): Architecture → Orchestrator + ADRs; API → each feature agent owns its endpoints; Integration/Offline → Mobile + Setup; Compliance → Security; Revenue-cycle analytics → Billing.

---

## 4. Reference data & schema (Setup + Schema agents)

### 4.1 Reference databases

| Data | Use | Source | License note |
|---|---|---|---|
| CIEL concept dictionary | Core clinical concepts (maps to SNOMED/ICD/LOINC/RxNorm) | OCL (Open Concept Lab) | Free |
| ICD-10-CM / ICD-10-PCS | Diagnoses / inpatient procedures on claims | CMS/CDC | Public domain |
| LOINC | Labs/observations | Regenstrief | Free, registration |
| RxNorm | Medications | NLM | Free, UMLS license |
| SNOMED CT (US) | Clinical terms | NLM | Free in US with UMLS license |
| CPT | Only for US payer claims (837P) | **AMA** | **Paid licence — not used by default; replaced by knowledgebase work units** |
| Work units + modifiers | Billing for all sites | `knowledgebase/billing/` | Ours (MPL) |
| HCPCS Level II | Supplies/services | CMS | Public domain |
| CVX / MVX | Vaccines | CDC | Public domain |
| NUCC taxonomy | Provider taxonomy codes (837, credentialing) | NUCC | Free |
| NPPES NPI | Provider lookup | CMS API | Public |
| Place of Service, Revenue codes, Type of Bill | Claim fields | CMS / NUBC (**UB-04 codes licensed**) | Check NUBC terms for 837I |
| CARC / RARC | 835 adjustment/remark reasons | X12 / CMS | Code lists public via WPC |
| NCCI edits, MUE | Pre-claim validation | CMS | Public |
| Synthea | Synthetic patients | MITRE | Apache 2.0 |

Setup agent produces `docs/refdata/README.md` with version, load script, checksum, refresh cadence and license per row. Licensed sets are loaded from a local path the operator provides — never committed.

### 4.2 Schema catalogue (`docs/schema/catalog.yaml`)

Per column: table, column, type, PK/FK, relationships, indexes, **data classification** (PHI / PII / financial / reference / operational), source system, retention, owning module, migration id. Generated from `information_schema` + module Liquibase changelogs, then annotated. `schema-drift.sh` fails CI if DB and catalogue disagree. Classification drives Security tags and log redaction.

---

## 5. Security tagging (Security agent)

Goal during build: move fast but leave a precise, machine-readable trail of everything to harden before production.

**Tag format** (any language, in a comment):

```
SEC[P1|PHI-ACCESS|SEC-0042]: patient search returns full record; needs field-level filtering + audit
```
`P1`–`P4` severity · category from fixed list (`AUTHN, AUTHZ, PHI-ACCESS, PHI-AT-REST, PHI-IN-TRANSIT, AUDIT, INPUT, CRYPTO, SECRETS, PAYMENT, AI-PROMPT, AI-OUTPUT, DEPENDENCY, LOGGING`) · stable id.

- `sec-tags.sh` builds `docs/security/register.md` (id, file:line, severity, category, owner, status).
- It also **fails CI on untagged risky patterns** (raw SQL concatenation, PHI-classified columns read in new code, logging of PHI fields, LLM calls without the redaction wrapper, payment endpoints without idempotency keys).
- Hook in `.claude/settings.json` runs `sec-tags.sh --changed` after edits so every agent gets immediate feedback.
- **Production gate:** zero open P1/P2; every P3/P4 has an owner and a dated plan or a signed risk acceptance.

---

## 6. Orchestrator: monthly self-improvement loop

Runs on the 1st of each month (Claude Code `/schedule` cloud task or a GitHub Actions cron):

1. **Collect** `harness/metrics/runs.jsonl` for the month: per agent — tasks done, first-pass gate rate, retries, defects found later by tester/security (escapes), human edit size on merged PRs, cycle time, token cost.
2. **Evaluate** each agent on its `harness/evals/<agent>/` golden set (re-run with current definition).
3. **Diagnose** the bottom 2 agents: read failing gates and reviewer comments; identify prompt, skill, tool-permission or task-sizing causes.
4. **Propose** changes as PRs: edit `.claude/agents/<x>.md` or a skill; add new eval cases from real failures; propose activating, merging or retiring agents.
5. **Verify** each proposed change beats the old version on the eval set (no regressions) before the PR is opened.
6. **Report** `harness/reports/YYYY-MM.md`: scorecard, changes proposed, decisions needed.

Guardrails: the orchestrator **cannot** edit gates, the security agent, CLAUDE.md ground rules, or eval expected outputs (prevents gaming). A human merges every change.

---

## 7. AI features in the product

### 7.1 Where AI helps

| Feature | Persona | Guardrail |
|---|---|---|
| Pre-visit chart summary (problems, meds, allergies, recent labs, open episodes) | Clinician | Every statement links to source record; "AI-generated" label |
| Lab/vital trend narratives + abnormal flags | Clinician | Deterministic thresholds decide flags; AI only words them |
| CDS pathway suggestions (CDS Hooks `patient-view`, `order-select`) | Clinician | Cards are suggestions; accept/dismiss logged with reason |
| Med interaction / duplicate therapy | Clinician, pharmacist | Rules from knowledge base, not LLM |
| Ambient/dictated note draft | Clinician | Draft only; clinician signs |
| Intake chatbot / plain-language visit summaries | Patient | Reading level ≤ grade 6; no diagnosis; escalation phrases → human |
| Work-unit + modifier suggestions (and ICD-10) from note | Biller | Suggestion only; rules in knowledgebase validate deterministically |
| Denial explanation + appeal draft from 835 CARC/RARC | Biller | Human sends |
| Credential expiry/risk digest | Admin | — |

### 7.2 AI plumbing
- One internal `ai-gateway` service: PHI minimisation/redaction, prompt templates versioned in repo, response logging (redacted), per-feature kill switch, cost metering.
- LLM vendor only under a signed **BAA**; zero-retention settings; configurable model per feature.
- FDA: keep CDS within **non-device CDS criteria** (clinician can independently review the basis) — document per feature.

### 7.3 Clinical eval set
Synthetic charts with known ground truth → measure summary factual accuracy, omission of critical items (allergies, anticoagulants), citation rate (target 100%), hallucination rate (target 0 on critical fields). Clinical lead reviews any regression.

### 7.4 Local or cloud agentic AI — chosen in settings

Both the **in-app AI** and the **development harness** run against a pluggable provider, so a clinic (or we) can choose local, cloud or hybrid without code changes.

**Provider modes**

| Mode | What runs where | Typical use |
|---|---|---|
| `local` | Open-weight models served on-prem / on the clinic server (e.g. Ollama, vLLM, llama.cpp) via an OpenAI-compatible or Anthropic-compatible endpoint | No internet, strict data residency, PHI never leaves the site |
| `cloud` | Hosted frontier models (e.g. Claude via API) under a BAA, zero data retention | Best quality for summaries, coding, complex agent tasks |
| `hybrid` | Routing policy per feature: PHI-heavy or offline tasks → local; de-identified or high-complexity tasks → cloud; automatic fallback if one is down | Default recommendation |

**In-app settings** (admin screen, stored as OpenMRS global properties / Initializer config, versioned):

```yaml
ai:
  mode: hybrid                  # local | cloud | hybrid | off
  providers:
    local:  { endpoint: http://ai.local:11434, model: <local-model>, api: openai-compatible }
    cloud:  { endpoint: https://api.anthropic.com, model: <cloud-model>, baa_signed: true }
  routing:                      # per feature; overrides mode
    chart_summary:     { provider: local, fallback: cloud, phi: true }
    cds_pathways:      { provider: cloud, fallback: local, phi: deidentified }
    note_draft:        { provider: local, fallback: none }
    billing_codes:     { provider: cloud, fallback: local, phi: deidentified }
    patient_chat:      { provider: cloud, fallback: off }
  rules:
    cloud_requires_baa: true    # cloud calls blocked unless BAA flag set
    phi_to_cloud: deidentified  # never | deidentified | allowed
    offline_behaviour: local_only
```

- The `ai-gateway` (§7.2) is the **only** component that knows about providers; features call `ai-gateway` with a task name, never a vendor SDK directly. Security agent tags any direct vendor call (`SEC[..|AI-PROMPT|..]`).
- Each feature declares **minimum capability** (context size, tool use, structured output). The gateway refuses a provider that doesn't meet it and shows the reason in settings.
- The clinical eval set (§7.3) runs against **every configured provider/model pair**; a model can't be enabled for a clinical feature until it passes. Results shown next to the setting.
- Agentic workflows (multi-step: e.g. denial → research → appeal draft) use the same tool definitions on both providers; tool permissions and human-approval steps are enforced by the gateway, not the model.
- Phone app: `local` can also mean a small on-device model for offline tasks (e.g. intake text clean-up), behind the same interface — later phase.

**Harness settings** (development agents, `harness/config.yaml`):

```yaml
harness:
  default_provider: cloud       # cloud | local
  agents:
    orchestrator: { provider: cloud }
    ui-tester:    { provider: local }   # cheap, repetitive
    security:     { provider: cloud }
    docs:         { provider: local }
```
- Agent definitions (`.claude/agents/*.md`), skills, gates and evals stay **provider-agnostic**; only the runner's endpoint changes (e.g. pointing Claude Code at a local/LLM-gateway base URL, or running local agents through an OpenAI-compatible runner).
- The monthly orchestrator review (§6) compares agent scores **per provider** and recommends which agents can safely move to local to cut cost, or must stay on cloud for quality.

---

## 8. Billing & payments design notes

```
Encounter/documentation
  → charge capture: work-unit code (OP-NEW/OP-FU/IP-D1/IP-FU) + modifiers, price = units × rate  ← AI suggestions (human-confirmed)
  → claim scrub: NCCI/MUE, payer rules, eligibility (270/271)
  → 837P/837I generation (StAEDI) → x12-validate gate
  → clearinghouse API (sandbox first: e.g. Stedi / Availity / Office Ally — choose in P2 ADR)
  → 277CA acknowledgements → 276/277 status
  → 835 parse → auto-post payments/adjustments (CARC/RARC) → denials worklist → appeals
  → patient statement → patient payment (card / bank / BTC)
```
- Every transaction: idempotency key, immutable ledger entry, audit row, reconciliation report daily.
- **BTC:** BTCPay Server (self-hosted, MIT) → invoice at locked fiat rate with short expiry → webhook → post fiat-equivalent payment to ledger; refunds in fiat by policy. Legal/tax review (money transmission, accounting) before go-live. Patient self-pay only.

---

## 9. Phased steps to a production-grade app

Each phase ends with an **exit gate**; no phase starts until the previous gate passes.

### Phase 0 — Foundation (weeks 1–3)
- [ ] Confirm license text + trademark policy; pick final name; add `LICENSE`, `NOTICE` ("Built on OpenMRS"), header script.
- [x] `git init`; create harness skeleton (§2.1), `CLAUDE.md`, agent files for ★ agents, hooks. (TASK-0001)
- [ ] Fork `openmrs-distro-referenceapplication` → `agenticmrs-distro`; rebrand (name, logo, theme) via config, not core edits.
- [ ] Setup agent: `make up` (Docker: backend, frontend, MariaDB, BTCPay regtest later), Synthea seed, CIEL via Initializer.
- [ ] Schema agent: initial `catalog.yaml` + ERD from running O3.
- [ ] Security agent: baseline threat model, gitleaks/Semgrep/Trivy in CI, sec-tag convention live.
- [ ] CI: all gates run on every PR.
- **Exit:** fresh clone → running rebranded O3 on a phone browser in < 30 min; CI green; register exists.

### Phase 1 — Mobile clinical MVP (weeks 4–12)
- [ ] Persona agent: personas + permission matrix → Initializer roles; matrix tests.
- [ ] Humanizer: mobile design system on Carbon; journey tap budgets; copy guide.
- [ ] Patient Journey: registration → appointment → check-in/triage → visit note/vitals/orders → results → follow-up; episode-of-care module v1.
- [ ] Mobile: Capacitor shell, biometric unlock, secure token storage, offline encounter capture + sync.
- [ ] UI Tester: e2e for each journey on 3 viewport sizes + a11y + visual baselines.
- **Exit:** a clinician completes a full visit one-handed on a phone; all journeys e2e green; WCAG 2.2 AA; usability test with ≥ 5 real clinicians (SUS ≥ 75).

### Phase 2 — People, billing, payments (weeks 10–22, overlaps)
- [ ] Credentialing module + NPPES lookup + expiry alerts + privilege enforcement.
- [ ] Billing: fee schedules, charge capture from encounters, invoices, patient statements.
- [ ] EDI: 837P first, then 835 posting, 270/271, 276/277, 837I; clearinghouse sandbox ADR.
- [ ] Payments: card gateway (sandbox), BTCPay on regtest/testnet, reconciliation.
- **Exit:** synthetic clinic month end-to-end — 500 encounters → claims accepted by clearinghouse sandbox → 835 posted → AR reconciles to $0 variance.

### Phase 3 — Clinical intelligence (weeks 18–30)
- [ ] `ai-gateway` with redaction + BAA vendor, provider abstraction and **local / cloud / hybrid** settings (§7.4); local stack (e.g. Ollama/vLLM) in `make up`.
- [ ] Chart summary widget, lab/med intelligence, CDS Hooks service, first 5 CQL pathways (e.g. hypertension, diabetes, CKD, anticoagulation, prenatal).
- [ ] Clinical eval set + clinical lead review process; FDA CDS criteria memo per feature.
- [ ] Eval every configured provider/model pair; admin settings screen shows pass/fail per feature.
- **Exit:** eval targets met (§7.3); clinician panel rates summaries useful ≥ 80%; zero un-cited critical statements.

### Phase 4 — Production hardening (weeks 26–36)
- [ ] Close all P1/P2 security tags; external **penetration test** + fixes.
- [ ] HIPAA Security Rule control mapping: access control, audit logging (who viewed which patient), encryption at rest (DB, backups, device) and in transit (TLS 1.2+), automatic logoff, MFA (`openmrs-module-authentication`), break-glass access.
- [ ] Risk analysis document, policies, incident response + breach notification runbook; BAAs with all vendors (cloud, LLM, clearinghouse, payments).
- [ ] DevOps: IaC, staging = prod shape, blue/green deploys, backups + **DR drill** (set RPO ≤ 15 min, RTO ≤ 4 h), monitoring/alerting, SLOs (99.9%).
- [ ] Load test (target concurrent users per clinic size), mobile perf budgets (cold start < 3 s, screen < 1 s on mid-range Android).
- [ ] Data migration/import tooling; upgrade path from upstream OpenMRS releases (monthly upstream merge job).
- **Exit:** pen test no high/critical open; DR drill passed; security register clean; compliance checklist signed.

### Phase 5 — Pilot (weeks 34–44)
- [ ] 1–2 friendly clinics; production clearinghouse enrollment; real payer EDI testing.
- [ ] Support process, on-call, in-app feedback → board tasks.
- [ ] App store submissions (Apple/Google health app policies, privacy labels).
- **Exit:** 8 weeks stable; claim first-pass acceptance ≥ 95%; no P1 incidents; clinicians keep using it.

### Phase 6 — GA and beyond
- [ ] SOC 2 Type I → II; optional ONC Health IT certification (needed for some US incentive programs).
- [ ] Patient app features (portal, messaging, payments), pharmacy agent activation, analytics.
- [ ] Orchestrator continues monthly improvement; quarterly review of which agents to add/retire.

---

## 10. Definition of "production grade" (checklist)

- [ ] Reproducible builds; signed releases; SBOM published
- [ ] All gates green; test coverage ≥ 80% on billing, auth, CDS modules
- [ ] Zero open P1/P2 security tags; pen test clean
- [ ] Full audit trail of PHI access; immutable financial ledger
- [ ] BAAs in place with every vendor touching PHI
- [ ] Backups encrypted + restore tested; DR drill within RPO/RTO
- [ ] Observability: logs (PHI-redacted), metrics, traces, alerts, on-call
- [ ] WCAG 2.2 AA; mobile perf budgets met
- [ ] Clinical safety: every AI feature has an eval, owner, kill switch, FDA-CDS memo
- [ ] AI provider settings: local, cloud and hybrid modes tested; cloud blocked without BAA; offline falls back to local
- [ ] Billing: X12 5010 validated; reconciliation to zero variance
- [ ] License/NOTICE compliance; no OpenMRS trademark misuse; no unlicensed code sets bundled

---

## 11. Immediate next actions

1. `git init` and create the harness skeleton + `CLAUDE.md` + ★ agent files.
2. Confirm product name and US-market assumption.
3. Setup agent: fork distro, `make up`, Synthea seed.
4. Human sign-off on knowledgebase billing + lab content (currently `draft`).

## 12. Open questions

- Final product name / domain.
- Target market confirmed as US? (affects billing, compliance, code sets)
- Hosting model: single-tenant per clinic or multi-tenant SaaS?
- Default AI mode for new installs (recommended: `hybrid`) and minimum local hardware spec (GPU/RAM) for `local`.
- Clinical lead / medical director to own CDS sign-off?
- "BTC" assumed to mean Bitcoin payments — confirm.
