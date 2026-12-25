# AgenticMRS

A mobile-first, AI-assisted electronic medical record with practice management and billing. It is built on the
OpenMRS 3 (O3) reference application as add-on modules, microfrontends and configuration; upstream files are not
edited. Licence: MPL 2.0 + Healthcare Disclaimer (`LICENSE`, `NOTICE`). AgenticMRS is not affiliated with or endorsed
by OpenMRS Inc.

> **Under development. Not for clinical use.** Synthetic (Synthea) test data only, development logins, and security
> hardening is still to do (see [Security status](#security-status)).

## Contents

1. [Run it](#run-it)
2. [AgenticMRS and the agent harness](#agenticmrs-and-the-agent-harness)
3. [Login and session](#login-and-session)
4. [Today, site and location](#today-site-and-location)
5. [Queue](#queue)
6. [Patient chart](#patient-chart)
7. [Clinician ordering](#clinician-ordering)
8. [Nursing](#nursing)
9. [Documentation](#documentation)
10. [Assistant (AI)](#assistant-ai)
11. [Messenger](#messenger)
12. [Lab, pharmacy and ward](#lab-pharmacy-and-ward)
13. [Credentialing and the credentialer](#credentialing-and-the-credentialer)
14. [Personas](#personas)
15. [Billing](#billing)
16. [Security status](#security-status)
17. [Known issues](#known-issues)
18. [Update upstream, secrets, packaging](#update-upstream-secrets-packaging)

## Run it

Needs Docker with compose v2, GNU make, Python 3.10+, Node 18+ (phone UI bundle). Java 17 only for `make seed-patients`.

```
cd agentic-mrs
make up            # first start 10-20 min; ready when /openmrs/ws/rest/v1/session returns 200
make seed          # Synthea patients + a synthetic clinic day (never real data)
make seed-personas # dev persona logins (password in the untracked tests/e2e/.personas.local)
make gates         # all checks
make down
```

Phone: `http://<host-ip>/openmrs/spa` from a phone browser on the LAN. The desktop O3 app stays available, reached
from the phone only through the account menu item **Full system**. Optional HTTP/2 over TLS for slow networks:
`make h2-cert && make h2-up` (ADR 0013, dev certificate only).

AI: install [Ollama](https://ollama.com/download), `ollama pull medgemma2`, then `make asr-setup` (speech-to-text) and
`make ai-up && make ai-status`.

> **The shipped settings are for development: if the Claude Code command is installed, the assistant uses Claude in the cloud
> by default**, so what you type and the chart facts it needs leave the machine. Use synthetic data only. To keep it local, choose **MedGemma — on this computer** in
> Settings › Assistant engine (system administrator), or set `ai.engine.default: medgemma` in `docker/ai-gateway/config.yaml`.
> With `AGENTICMRS_ENV=production` the default is MedGemma.

Models and endpoints are set in the same file. Without Ollama the app runs and the assistant falls back
to simple built-in rules. MedGemma is under Google's Health AI Developer Foundations terms and must be validated before
any clinical use.

## AgenticMRS and the agent harness

AgenticMRS is built by a small set of Claude Code agents (orchestrator, setup, schema, humanizer, ui-tester,
security; `.claude/agents/`) working from task files in `harness/board/`. Every change passes deterministic gates
(`make gates`: licence headers, PHI scan, knowledgebase check, unit, build, schema drift, security tags). Browser,
accessibility, visual and X12 checks are not automatic gates yet; a testing agent runs the browser and accessibility
checks on each release. People approve anything clinical, financial, about roles or about authentication.
Prices, units, lab ranges, staff and the 8 role personas live in `knowledgebase/` JSON, not in code.

- What's new (2026-12-25): persona cycles 1-8 built from `knowledgebase/ui/*.json`; roles v13 (credentialer) live in dev.

| Phone home (light) | Design gallery | Phone home (dark) |
|---|---|---|
| <img src="docs/screenshots/agenticmrs/light-01-today.png" width="200"> | <img src="docs/screenshots/agenticmrs/light-02-design-alerts.png" width="200"> | <img src="docs/screenshots/agenticmrs/dark-01-today.png" width="200"> |

## Login and session

Sign in on the phone with username and password, then pick where you work. Mid-level providers are asked who is
supervising them today (can be skipped). A sign-in-again sheet keeps unsaved work when a session expires.

- What's new (2026-12-25): one dev login per persona (username = persona id, shared dev password); `persona-credentialer` added. New staff set their own password at first sign-in.

| Sign in | Supervising doctor (mid-level) | Account menu | Sign in (dark) |
|---|---|---|---|
| <img src="docs/screenshots/login/light-01-sign-in.png" width="200"> | <img src="docs/screenshots/login/light-02-supervisor-pick.png" width="200"> | <img src="docs/screenshots/login/light-03-account-menu.png" width="200"> | <img src="docs/screenshots/login/dark-01-sign-in.png" width="200"> |

## Today, site and location

Today is the home screen for your location: who is waiting, in visit or finished, and critical results to check.
Tasks lists work to do, including new orders to acknowledge. More holds the location switch with search; an admin can
add a location from the same sheet.

- What's new (2026-12-25): More › "Signed under my supervision" for doctors and admins.

| Today | Tasks | Change location | Today (dark) |
|---|---|---|---|
| <img src="docs/screenshots/site/light-01-today.png" width="200"> | <img src="docs/screenshots/site/light-02-tasks.png" width="200"> | <img src="docs/screenshots/site/light-03-location.png" width="200"> | <img src="docs/screenshots/site/dark-01-today.png" width="200"> |

## Queue

Patients waiting at this location, with the key facts on each row. Call, send to another queue, mark done. Admins
manage queues from Queue › Manage queues. A clerk adds patients to a queue from search results.

- What's new (2026-12-25): no new queue features; screenshots refreshed.

| Queue | Queue (dark) |
|---|---|
| <img src="docs/screenshots/queue/light-01-queue.png" width="200"> | <img src="docs/screenshots/queue/dark-01-queue.png" width="200"> |

## Patient chart

One patient on one phone screen. Allergies and critical results sit at the top and are never hidden behind a tap.
The summary holds episodes of care, care plan, family, vitals, latest labs, medicines and notes; Orders, Results,
Medicines and Vitals history each have their own screen.

- What's new (2026-12-25): the ordering clinician sees "Acknowledged by (name, role)" on their orders.

| Summary | Orders | Results | Medicines |
|---|---|---|---|
| <img src="docs/screenshots/chart/light-01-summary.png" width="200"> | <img src="docs/screenshots/chart/light-02-orders.png" width="200"> | <img src="docs/screenshots/chart/light-03-results.png" width="200"> | <img src="docs/screenshots/chart/light-04-medicines.png" width="200"> |
| **Vitals history** | **Summary (dark)** | **Orders (dark)** | |
| <img src="docs/screenshots/chart/light-05-vitals-history.png" width="200"> | <img src="docs/screenshots/chart/dark-01-summary.png" width="200"> | <img src="docs/screenshots/chart/dark-02-orders.png" width="200"> | |

## Clinician ordering

New order (Labs, Sets, Meds, Other) builds a basket; Review then Sign is the only way to order. A nurse's order
waits for a doctor's cosign; nothing reaches the lab or pharmacy until then. Mid-level orders record the supervising
doctor.

- What's new (2026-12-25):
  - **Order templates**: admins build standard drug and non-drug templates in Settings › Order templates; they show as picks in New order. A template only fills the form; the clinician still reviews and signs.
  - **Ordering block**: only an admin "Deactivated" or "Not credentialed" state stops a provider ordering. An expired licence or DEA shows an alert and does not block. Stopping an order stays allowed.
  - **Request stop**: a nurse asks a doctor to stop an order; the doctor cosigns or returns it.
  - **Signed under my supervision**: a doctor's list of what their mid-levels signed.
  - **Acknowledged by** on the doctor's own orders.
  - **Dose notice** (draft, not clinically approved): warns when the dose typed equals the strength, such as 500 tablets of a 500 mg tablet. It is not a maximum-dose check and never blocks signing.

| New order with templates | Order templates (admin) | Ordering blocked | Awaiting cosign |
|---|---|---|---|
| <img src="docs/screenshots/clinician/light-01-order-templates-pick.png" width="200"> | <img src="docs/screenshots/clinician/light-02-order-templates-admin.png" width="200"> | <img src="docs/screenshots/clinician/light-03-ordering-blocked.png" width="200"> | <img src="docs/screenshots/clinician/light-04-awaiting-cosign.png" width="200"> |
| **Stop request to cosign** | **Signed under my supervision** | **Acknowledged by** | **New order (dark)** |
| <img src="docs/screenshots/clinician/light-05-stop-request-cosign.png" width="200"> | <img src="docs/screenshots/clinician/light-06-supervised-list.png" width="200"> | <img src="docs/screenshots/clinician/light-07-acknowledged-by.png" width="200"> | <img src="docs/screenshots/clinician/dark-01-order-templates-pick.png" width="200"> |

## Nursing

Medicines › Due lists doses by time with the safety strip on top. Giving a dose opens a confirm sheet; for chosen
medicines a photo of the label is read by the AI and matched by code (never by the AI alone) against the order
and patient. Nurses acknowledge new orders, mark nursing orders done and send orders for cosign.

- What's new (2026-12-25): **Request stop** on an active order, with a reason, sent to a doctor for cosign.

| Medicines due | Give a dose (label check) | Mark done | Request stop |
|---|---|---|---|
| <img src="docs/screenshots/nursing/light-01-medicines-due.png" width="200"> | <img src="docs/screenshots/nursing/light-02-give-dose.png" width="200"> | <img src="docs/screenshots/nursing/light-03-mark-done.png" width="200"> | <img src="docs/screenshots/nursing/light-04-request-stop.png" width="200"> |
| **Orders to acknowledge** | **Send for cosign** | **Medicines due (dark)** | |
| <img src="docs/screenshots/nursing/light-05-orders-to-acknowledge.png" width="200"> | <img src="docs/screenshots/nursing/light-06-send-for-cosign.png" width="200"> | <img src="docs/screenshots/nursing/dark-01-medicines-due.png" width="200"> | |

## Documentation

Notes by type per persona (clinical, nursing, pharmacy, consult, admin). Dictation turns speech into text with local
speech-to-text; the AI can draft a note from chart facts, and a person reviews and signs it. Records and document
uploads attach to the chart. Consults: request a service, the receiving clinician accepts and answers.

- What's new (2026-12-25): notes and visit summaries now name the author by role and show the supervising doctor on a separate line.

| Notes (author and supervising doctor) | New note (Dictate buttons) | Consult | Notes (dark) |
|---|---|---|---|
| <img src="docs/screenshots/documentation/light-01-notes.png" width="200"> | <img src="docs/screenshots/documentation/light-02-new-note.png" width="200"> | <img src="docs/screenshots/documentation/light-03-consult.png" width="200"> | <img src="docs/screenshots/documentation/dark-01-notes.png" width="200"> |

## Assistant (AI)

Ask in plain words from any screen; inside a chart the assistant is limited to that patient. It drafts and never
writes on its own: every order, note or change it suggests opens the normal form for a person to confirm. All model
calls go through one ai-gateway. The engine is a setting: Claude in the cloud (the development default, synthetic data only)
or MedGemma 2 on this computer. The screenshots below show the development setting. Speech-to-text is a separate
local engine (faster-whisper `small.en`, installed by `make asr-setup`), not MedGemma. It can mishear words, so read the text before you send or save it.

- What's new (2026-12-25): **voice input** for the assistant, using the same local speech-to-text as dictation. Unclear recordings are thrown out, and text with numbers asks you to check them. Tested with synthetic speech only, not real voices or noisy rooms.

| Assistant | Chart assistant | Voice input (recording) | Chart assistant (dark) |
|---|---|---|---|
| <img src="docs/screenshots/assistant/light-01-assistant.png" width="200"> | <img src="docs/screenshots/assistant/light-02-chart-assistant.png" width="200"> | <img src="docs/screenshots/assistant/light-03-voice.png" width="200"> | <img src="docs/screenshots/assistant/dark-02-chart-assistant.png" width="200"> |

## Messenger

Clinician-to-clinician messages, end-to-end encrypted over Nostr (NIP-17) through a dev relay, plus email through the
phone's mail app. Development key custody only (see Security status).

- What's new (2026-12-25): no new messaging features; screenshots refreshed.

| Messages | Thread | Messages (dark) |
|---|---|---|
| <img src="docs/screenshots/messenger/light-01-messages.png" width="200"> | <img src="docs/screenshots/messenger/light-02-thread.png" width="200"> | <img src="docs/screenshots/messenger/dark-01-messages.png" width="200"> |

## Lab, pharmacy and ward

Lab: incoming test orders and result entry with a critical-value step. Pharmacy: dispensing queue and dispense sheet.
Ward: beds, admit, transfer, discharge.

- What's new (2026-12-25): no new features; screenshots refreshed.

| Lab | Dispensing | Ward | Lab (dark) |
|---|---|---|---|
| <img src="docs/screenshots/lab-pharmacy-ward/light-01-lab.png" width="200"> | <img src="docs/screenshots/lab-pharmacy-ward/light-02-dispensing.png" width="200"> | <img src="docs/screenshots/lab-pharmacy-ward/light-03-ward.png" width="200"> | <img src="docs/screenshots/lab-pharmacy-ward/dark-01-lab.png" width="200"> |

## Credentialing and the credentialer

Settings › Credentialing keeps each staff member's licences, DEA, board certificates, applications, references
(request by email, upload the letter) and documents (PDF, JPG, PNG). The AI can pre-fill a record from a scanned
document; a person checks and accepts it. Expiry alerts at 90, 60 and 30 days and on expiry (shown in the app; no email
or SMS yet). Admins set a provider to Deactivated or Not credentialed, which is what blocks ordering.

- What's new (2026-12-25):
  - **Credentialer persona** (roles v13): writes only inside credentialing, reads the rest, no orders or chart writes.
  - **Ordering state** per provider (Active / Not credentialed / Deactivated) with reason and history.
  - **Add staff member** by the credentialer or an admin: creates the person, provider record and login (one persona role, temporary password shown once, change at first sign-in), then credentials and documents can be added. Ordering stays off until marked credentialed.

| Credentialing home (alerts) | Staff detail | Ordering state | Add staff member |
|---|---|---|---|
| <img src="docs/screenshots/credentialing/light-01-home.png" width="200"> | <img src="docs/screenshots/credentialing/light-02-staff-detail.png" width="200"> | <img src="docs/screenshots/credentialing/light-03-ordering-state.png" width="200"> | <img src="docs/screenshots/credentialing/light-04-add-staff.png" width="200"> |
| **Credentialer: read-only chart** | **Home (dark)** | | |
| <img src="docs/screenshots/credentialing/light-05-credentialer-chart.png" width="200"> | <img src="docs/screenshots/credentialing/dark-01-home.png" width="200"> | | |

## Personas

Each persona is a JSON file in `knowledgebase/ui/` that maps to one native O3 role. It switches buttons on or off and
sets how that persona signs orders. Hiding a button is display only; the server checks every request. All personas
read the whole chart.

| Persona (dev login) | Signs orders | Main work on the phone |
|---|---|---|
| Doctor (`doctor`) | directly | orders, notes, cosigns nurse orders, cosigns stop requests, supervises mid-levels |
| Nurse (`nurse`) | sends for a doctor's cosign | vitals, Medicines › Due, give doses, mark done, acknowledge orders, request stop |
| Mid-level (`midlevel`) | directly, with a supervising doctor | as doctor; picks the supervisor at sign-in |
| Pharmacist (`pharmacist`) | directly, medicines only | dispensing, medicine orders, allergies, pharmacy and consult notes |
| Lab tech (`lab_tech`) | does not order | lab worklist, results, acknowledges test orders |
| Clerk (`clerk`) | does not order | registration, visits, queues, appointments, checkout, uploads, admin notes, beds |
| Super admin (`super_admin`) | directly | everything, plus queue admin, order templates, credentialing |
| Credentialer (`persona-credentialer`) | does not order | Settings › Credentialing only; read-only elsewhere |

- What's new (2026-12-25): credentialer persona (8th); two new buttons (Request stop, Signed under my supervision).

| Nurse bottom bar | Lab tech bar | Clerk role gate | Credentialer Settings |
|---|---|---|---|
| <img src="docs/screenshots/personas/light-01-nurse-today.png" width="200"> | <img src="docs/screenshots/personas/light-02-lab-tech-bar.png" width="200"> | <img src="docs/screenshots/personas/light-03-clerk-role-gate.png" width="200"> | <img src="docs/screenshots/personas/light-04-credentialer-settings.png" width="200"> |
| **Admin note (clerk)** | **Pharmacist medicines tab** | **Nurse Today (dark)** | |
| <img src="docs/screenshots/personas/light-05-clerk-note.png" width="200"> | <img src="docs/screenshots/personas/light-06-pharmacist-new-order.png" width="200"> | <img src="docs/screenshots/personas/dark-01-nurse-today.png" width="200"> | |

## Billing

**What exists now:** a read-only Checkout screen in the chart. It shows the patient's bill as work units x unit rate
from the knowledgebase (₹ or $), with modifiers and payment modes, then hands over to the stock O3 billing app to take
payment. The phone never creates a bill, payment or claim itself. Prices come from `knowledgebase/`, signed off by a
person.

**Planned (TASK-0087, not built):** 837P and 837I claim files (X12 5010), 835 remittance import and posting, CMS-1500
and UB-04 PDFs, and sending to a clearinghouse over SFTP when one is set up. A biller reviews and presses Submit; nothing
is sent automatically. Needs human sign-off and code-set licences before any use.

- What's new (2026-12-25): claims output added to the to-do list (TASK-0087). No billing code changed.

| Checkout | Checkout (dark) |
|---|---|
| <img src="docs/screenshots/billing/light-01-checkout.png" width="200"> | <img src="docs/screenshots/billing/dark-01-checkout.png" width="200"> |

## Security status

**Not production ready.** During the build, security gaps are tagged in the code (`SEC[...]` comments) and listed in
`docs/security/register.md`; they are fixed before production, not now. `make gates-prod` fails while P1/P2 items are
open. Dev logins share one password, message keys are held in dev custody, and the dev TLS certificate is self-signed.
The production checklist is `harness/board/TASK-0069.md`.

## Known issues

- **Merged patients (BUG-0403):** after two patient records are merged, orders waiting for cosign stay on the old record. One
  without a visit can still be cosigned there, where nurses don't see it to acknowledge. Consult requests on the old record
  drop out of the consult lists.
- **Temporary passwords:** the phone makes new staff change theirs, but the server still accepts other requests until they do.
- **Draft clinical rules:** medicine administration, consult and dose-notice rules are not clinically approved.
- **Smaller bugs:** a raw admission entry under Results in the visit summary (BUG-0404), a screen-reader fault in the account
  menu (BUG-0405), and a missing name in one returned-order message (BUG-0406).

## Update upstream, secrets, packaging

- Update: `git pull upstream main` in the distro repo, then `make repin-images && make up && make gates`.
- Secrets: none in this folder. Settings come from environment variables or a git-ignored `docker/.env`
  (`docker/.env.example` has placeholders). Licensed reference data goes in git-ignored `refdata-local/`.
- Packaging (development tree only): `make package` mirrors the project into `src/distro/agentic-mrs/`.
- Screenshots: `docs/readme-draft/shots.yaml` lists every image above (persona, route, viewport, setup). Synthetic data only.
