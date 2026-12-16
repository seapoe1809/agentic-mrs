# Board

One markdown file per task: `TASK-NNNN.md` (work) or `BUG-NNNN.md` (defects from ui-tester/security).
Status values: `todo` · `in-progress` · `review` · `blocked` · `done`. Can be mirrored to GitHub Issues (label `agent:<name>`) once a remote exists.

| Task | Owner | Status | Title |
|---|---|---|---|
| TASK-0001 | orchestrator | done | Harness skeleton, CLAUDE.md, day-one agents |
| TASK-0002 | setup | mostly done (open: submodule, fresh-clone verify, release-version pin) | Fork O3 distro, rebrand, `make up` + DB |
| TASK-0003 | schema | in-progress (drift gate done; catalogue 105/257 tables) | Initial schema catalogue + ERD + drift gate |
| TASK-0004 | security | review | Baseline threat model + CI scanners |
| TASK-0005 | humanizer | done | Mobile design tokens + first screen specs |
| TASK-0006 | orchestrator | todo | Seed eval cases for each day-one agent |
| TASK-0007 | setup | done (content draft) | Knowledgebase: work units, rates, modifiers, labs, credentialing |
| TASK-0008 | setup | done | Knowledgebase → OpenMRS automatic sync |
| TASK-0009 | humanizer | done (superseded by TASK-0010/0011) | First mobile screens: esm-agenticmrs-ui (summary, checkout) |
| TASK-0010 | humanizer | review | Re-skin with "Smoother" design system (ADR 0004) |
| TASK-0011 | humanizer | review | Native mobile app shell in Smoother: UI first, then wire, per screen |
| TASK-0012 | setup | review (security; owner: unit-gate wiring) | ai-gateway: Claude Code (dev) → Ollama → rules — ADR 0006 |
| TASK-0013 | humanizer | review | Phone nav: top-left menu, assistant bot, patient bottom bar, notes |
| TASK-0014 | schema | review | DB connections inventory (68 connections, 92 tables) + wiring plan |
| TASK-0015 | humanizer | review | Wire phone app: W-01,02,04,05,07,08,09,10,13,16 |
| TASK-0016 | setup | done (schema review 2026-12-15) | Seed workflow data (W-03) + phone search (W-11) |
| TASK-0017 | ui-tester | in-progress | Phone e2e: every function × every persona |
| TASK-0018 | setup + humanizer | review (criteria not ticked; eval 52/≥60 cases) | Assistant routes + does the work when asked (one-tap confirm for writes) |
| TASK-0019 | setup + humanizer | done | Assistant provider switch: MedGemma (local) ⇄ Claude Code, set in Settings |
| TASK-0020 | humanizer + setup | done | Clinician charting on the phone: thought-process notes, lab review, orders |
| TASK-0021 | setup + humanizer | review | Provider messaging: Nostr texts (per-provider npub + mailbox) and mailto: email |
| TASK-0022 | humanizer | done | Patient bar + summary editing: Results/Orders, Bill, allergies, immunizations, diagnoses, meds, notes |
| TASK-0023 | setup + humanizer | done | AI-assisted charting in Notes: dictation, expand, diagnoses, scanned records |
| TASK-0024 | humanizer + setup | review (ui-tester, security; owner sign-off on draft clinical content) | Vitals+: intake/output, glucose, mental status, CIWA-Ar, customizable fields |
| TASK-0025 | humanizer | review | Per-persona buttons, 1 (shown) or 0 (hidden) |
| TASK-0026 | humanizer | in-progress (P6–P8 awaiting ui-tester) | Desktop parity on the phone in the Smoother phone UI |
| TASK-0027 | humanizer | done | Clinical-standards pass: lab flags + trend, Vitals+ rules, BMI, allergy words, deceased, AI-note marker |
| TASK-0028 | humanizer | done | Phone shell: brand, location, queue from patient, chart background, "Full system" |
| TASK-0029 | humanizer + schema | done | Patient chart: header/avatar edit, episodes of care, care plan, family, notes by episode |
| TASK-0030 | humanizer | done | Patient chart: vitals, results, orders |
| TASK-0031 | schema | done | Data model for TASK-0028..0030: episodes, care plans, custom metrics, PCP/proxy, family, order sets |
| TASK-0032 | setup | done | Update upstream O3 images to distro b3d3ab8 + package as `agentic-mrs/` |
| TASK-0033 | setup | done | Remake the OpenMRS containers + database, keeping all patient data |
| TASK-0034 | humanizer | done | Chart-first follow-ups: decode server free text + DEFERRED chart items |
| TASK-0035 | humanizer | done | Persona phase prep: pharmacist phone access (L-12) + proposed persona 1/0 matrix |
| TASK-0036 | humanizer | done | Patient chart iteration: audit, gap list and build plan (phone) |
| TASK-0037 | general-purpose | done (security review still open; BUG-0036..0038 follow-ups) | Chart assistant task harness (MedGemma first) |
| TASK-0038 | humanizer | done | Patient chart, second audit pass (phone) and build plan |
| TASK-0039 | humanizer | done | Patient chart, third audit: real clinical workflows end to end (phone) |
| TASK-0040 | schema | done | Round-3 backend follow-ups (multi-patient critical list, ack person name, vaccines) |
| TASK-0041 | humanizer | done (item 17 performance partial) | Patient chart, fourth audit: gaps vs desktop O3 and day-long use (phone) |
| TASK-0042 | humanizer | in-progress (BUG-0058 open) | Patient chart, fifth audit: ward/inpatient, discharge, lab-tech results, assistant across a visit |
| TASK-0043 | schema + setup | done (phone consumers → TASK-0042 Lane B) | Backend / knowledgebase follow-ups from rounds 3–4 |
| TASK-0044 | humanizer | in-progress (audit done; Lane A being built) | Chart round 6: patient-facing outputs, paediatric visit, poor network, long-history patients |
| TASK-0045 | general-purpose (ai-gateway) | in-progress | Assistant intents for chart round 5 |
| TASK-0046 | schema | done (schema part); phone switch → humanizer | Critical-result communication record |
