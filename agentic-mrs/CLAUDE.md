# AgenticMRS — rules for every agent

Mobile-first, AI-assisted EMR + practice management + billing, derived from OpenMRS 3.x (O3).
Full plan: `plan.md`. This file is the condensed, binding version. If they conflict, this file wins and the conflict is raised to a human.

## Ground rules
1. **License.** Everything is MPL 2.0 + Healthcare Disclaimer (`LICENSE`). Never remove existing copyright/license headers. Every new source file gets the header in `NOTICE`. Never use "OpenMRS" in product names, logos, app-store text or domains.
2. **Reuse over rewrite.** Extend O3 via modules, microfrontends (`esm-*`) and Initializer config. Do not edit `openmrs-core` unless an ADR approves it.
3. **AI assists, deterministic code decides.** No AI path may submit a claim, sign an order, change a permission or write to the chart without explicit human confirmation. All LLM calls go through `ai-gateway` only (plan §7.2, §7.4).
4. **No real PHI.** Dev/test data is Synthea or generated. Never paste real patient data into prompts, fixtures, logs or commits. `harness/gates/phi-scan.sh` enforces this.
5. **Every output passes a gate.** Run `make gates` before declaring work done. If a check can't be automated, it's a human approval checkpoint.
6. **Lean.** Prefer a script over a new agent, a config over code, an existing O3 module over a new one.

## How work flows
- Work comes from a task file in `harness/board/` (template: `TASK-TEMPLATE.md`). No task file → ask for one or create it first.
- Stay inside the paths your agent file says you **own**. Need a change elsewhere → note it in the task's "Handoffs" section.
- Author never reviews own work. `ui-tester` and `security` review independently.
- Lasting decisions → ADR in `docs/adr/` (next number, short).
- When done: gates green, task status updated, one line appended to `harness/metrics/runs.jsonl` via `harness/metrics/log-run.sh`.

## Human approval required for
Clinical logic or pathways · billing/claim output · money movement · roles/privileges · authentication · PHI handling · licensing/reference-data licenses · destructive DB migrations · changes to `.claude/agents/*`, gates, or this file.

## Security tagging (always on)
Anything that must be hardened before production gets a tag, in a comment, on the line or the line above:
`SEC[P1|PHI-ACCESS|SEC-0042]: what is missing and why`
Format and categories: `.claude/skills/sec-tag/SKILL.md`. Don't fix-and-forget silently: if you fix a tagged issue, remove the tag in the same change.

## Commands
- `make gates` — all gates (unimplemented ones print SKIP)
- `make register` — rebuild `docs/security/register.md`
- `make gates-prod` — production gate (fails on open P1/P2)
- `make up` — (to be added by setup agent, TASK-0002) run the distro locally

## Stack
Backend: Java/Spring `openmrs-core` + modules, MariaDB/MySQL, Liquibase, FHIR R4 (`fhir2`). Frontend: React/TypeScript O3 microfrontends on `openmrs-esm-core`, Carbon design system. Mobile: Capacitor wrapper. EDI: StAEDI (US add-on later). Payments: gateway + BTCPay Server. Markets: India-first + US.

## Knowledgebase (replaces CPT)
`knowledgebase/` JSON is the single source for work units, modifiers, unit rates (₹/$ per unit), payment modes, lab reference ranges and credentialed staff. Never hard-code prices, units or ranges in code — read them from the knowledgebase-generated config (`jsonkeyvalues`, billable services, concept reference ranges). Change → `make kb-check` → `make kb-reload` (or `make kb-watch`). Billing and lab content needs human sign-off (`status: approved`).

## AI provider settings
Harness agents and in-app AI are provider-agnostic: local / cloud / hybrid, set in `harness/config.yaml` (harness) and admin settings (app). Never hard-code a vendor endpoint or model outside those configs.
