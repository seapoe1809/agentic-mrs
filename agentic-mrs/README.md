# AgenticMRS

A mobile-first, AI-assisted electronic medical record with practice management and billing. It is built on the
OpenMRS 3 (O3) reference application as add-on modules, microfrontends and configuration; upstream files are not
edited. Licence: MPL 2.0 + Healthcare Disclaimer (`LICENSE`, `NOTICE`). AgenticMRS is not affiliated with or endorsed
by OpenMRS Inc.

> **Under development. Not for clinical use.** Synthetic (Synthea) test data only, development logins, and security
> hardening is still to do (see [Security status](#security-status)).

> **Please update if you have the version of 2026-12-25 or older.** It rounds small medicine amounts on screen and on paper: an
> order for 0.0625 mg reads "0.063 mg" in the chart, and 0.125 mg reads "0.13 mg" on the patient's instructions. The stored order
> was right. This version shows the exact amount.

> **Do not run `make seed` or `make seed-nostr` again with the version published earlier on 2026-12-26, or an older one, on a system where
> people already use Messages.** It can replace their message keys, and earlier messages can then no longer be read. Update first: this
> version leaves everyone who has a login alone.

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

- What's new (2026-12-26):
  - **Honest saves on weak connections**, in every module: if the server's answer is lost, the app checks where it can whether the
    record is there, then says "saved" or "not saved". If it can't tell, it says "Not confirmed" and what to do next.
  - **You can leave while it saves.** You stay where you went, and a message names the patient or colleague and the result. What was not saved is
    shown at the top until you close it.
  - A list that is older than your last change says so ("Updating…", "Not up to date").
  - A quick second tap no longer goes through a closing sheet. Long sheets keep their title and Save in view.
  - **Back closes what is open first**: a sheet, a menu or the location list, also on the first page you open and while it saves.
  - **A list that failed says "didn't load"**, never "none" or 0. "Try again" always asks the server.
  - **Phone on its side**: the tab bar and the action buttons share one row, so the allergies at the top stay in view.
  - In the dark theme the chosen tab is easy to see. A late message no longer covers the box you are typing in.
- Tested: 3195 phone UI tests, 829 server module tests on each of two OpenMRS core versions (one test is skipped on 2.8.10), 342 ai-gateway
  tests. Gates: 7 pass, 4 are not built yet. Live checks run in a browser at phone sizes (390x844 and 360x800) with synthetic data.
  **Not tested: a real phone, a real screen reader, a real printer, real patients.**
- Versions: server module 1.9.10, roles v13.
- Earlier (2026-12-25): persona cycles 1-8 built from `knowledgebase/ui/*.json`.

| Phone home (light) | Design gallery | Phone home (dark) |
|---|---|---|
| <img src="docs/screenshots/agenticmrs/light-01-today.png" width="200"> | <img src="docs/screenshots/agenticmrs/light-02-design-alerts.png" width="200"> | <img src="docs/screenshots/agenticmrs/dark-01-today.png" width="200"> |

## Login and session

Sign in on the phone with username and password, then pick where you work. Mid-level providers are asked who is
supervising them today (can be skipped). A sign-in-again sheet keeps unsaved work when a session expires.

- What's new (2026-12-26): password rules stand above the boxes when new staff set their own password. In the account menu, Dark mode is
  now announced properly to screen readers (checked with an automatic tool, not with a screen reader). A long staff name no longer runs
  into "Sign out" in the menu.
- Earlier (2026-12-25): one dev login per persona (username = persona id, shared dev password), including `persona-credentialer`. New staff set
  their own password at first sign-in.

| Sign in | Supervising doctor (mid-level) | Account menu | Sign in (dark) |
|---|---|---|---|
| <img src="docs/screenshots/login/light-01-sign-in.png" width="200"> | <img src="docs/screenshots/login/light-02-supervisor-pick.png" width="200"> | <img src="docs/screenshots/login/light-03-account-menu.png" width="200"> | <img src="docs/screenshots/login/dark-01-sign-in.png" width="200"> |

## Today, site and location

Today is the home screen for your location: who is waiting, in visit or finished, and critical results to check.
Tasks lists work to do, including new orders to acknowledge. More holds the location switch with search; an admin can
add a location from the same sheet.

- What's new (2026-12-26): Tasks shows the dose on each new order to acknowledge (below the critical results). A returned order can be edited and sent again, or removed
  from your list. A returned stop request can be removed too. When visits or the queue did not load, Today says so instead of showing
  "No visits yet today" or 0.
- Earlier (2026-12-25): More › "Signed under my supervision" for doctors and admins.

| Today | Tasks | Change location | Today (dark) |
|---|---|---|---|
| <img src="docs/screenshots/site/light-01-today.png" width="200"> | <img src="docs/screenshots/site/light-02-tasks.png" width="200"> | <img src="docs/screenshots/site/light-03-location.png" width="200"> | <img src="docs/screenshots/site/dark-01-today.png" width="200"> |

## Queue

Patients waiting at this location, with the key facts on each row. Call, send to another queue, mark done. Admins
manage queues from Queue › Manage queues. A clerk adds patients to a queue from search results.

- What's new (2026-12-26): when vitals did not load, each row says "Vitals didn't load". "Call next" keeps its whole name when you
  scroll. Adding, moving and finishing a patient follow the new rules for weak connections and for leaving during a save.

| Queue | Queue (dark) |
|---|---|
| <img src="docs/screenshots/queue/light-01-queue.png" width="200"> | <img src="docs/screenshots/queue/dark-01-queue.png" width="200"> |

## Patient chart

One patient on one phone screen. Allergies and critical results sit at the top and are never hidden behind a tap.
The summary holds episodes of care, care plan, family, vitals, latest labs, medicines and notes; Orders, Results,
Medicines and Vitals history each have their own screen.

- What's new (2026-12-26):
  - **Allergy state is always said**: known allergies with their severity, none known, not recorded, still loading or didn't load.
  - **Exact dose amounts** in the chart, on patient instructions and in print. Older versions round small amounts, so please update.
  - Visit and discharge summaries list repeated and text results, and no longer print an internal admission line as a result.
  - **Papers name what did not load**: summaries, take-home medicines and referral letters say which part is missing, such as the medicines. The
    phone tells you before you print.
  - Visits, Results and Clinical forms no longer say "none", 0 or "not filled" when the list did not load.
- Earlier (2026-12-25): the ordering clinician sees "Acknowledged by (name, role)" on their orders.

| Summary | Orders | Results | Medicines |
|---|---|---|---|
| <img src="docs/screenshots/chart/light-01-summary.png" width="200"> | <img src="docs/screenshots/chart/light-02-orders.png" width="200"> | <img src="docs/screenshots/chart/light-03-results.png" width="200"> | <img src="docs/screenshots/chart/light-04-medicines.png" width="200"> |
| **Vitals history** | **Summary (dark)** | **Orders (dark)** | |
| <img src="docs/screenshots/chart/light-05-vitals-history.png" width="200"> | <img src="docs/screenshots/chart/dark-01-summary.png" width="200"> | <img src="docs/screenshots/chart/dark-02-orders.png" width="200"> | |

## Clinician ordering

New order (Labs, Sets, Meds, Other, Refer) builds a basket; Review then Sign is the only way to order. A nurse's order
waits for a doctor's cosign; nothing reaches the lab or pharmacy until then. Mid-level orders record the supervising
doctor.

- What's new (2026-12-26):
  - **Allergy state on orders**: shown at every step up to Sign, Send and Cosign. It does not stop you from signing. If the allergies load
    only after you sign, the app checks the order again and warns you.
  - **Stop requests** have their own title, wording and button ("Cosign stop"), so they can't be taken for a new order. The nurse can withdraw one, or
    clear one that was returned.
  - **Large amounts** (draft, not clinically approved): a notice when a dose is more than 10 tablets or other counted items. It never blocks.
  - **Templates are checked on every tap**: if a template was changed or retired, nothing is filled in and the app says so. If the server
    doesn't answer within 4 seconds, it fills in with a warning that this may be an old version, and Review says it again.
  - **Editing templates**: closing the form asks before it drops your entries. If two versions of one template are active, the list says so and the
    order form offers only the new one. If two admins save at once, the second is told that a newer version exists.
  - "Review order" stays off until something is chosen.
  - **Ordering turned off**: said before you start. Review names the supervising doctor.
- Earlier (2026-12-25):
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

- What's new (2026-12-26):
  - **Doses with their day**: a missed dose from yesterday reads "Yesterday 14:30".
  - **Orders to acknowledge show the order in full**: medicine, dose, route, how often, and who ordered it.
  - **Double-dose protection**: after a slow or lost answer the app looks for the dose before it can be recorded again.
  - A completed test or nursing order no longer offers Acknowledge or Request stop. A medicine keeps both.
- Earlier (2026-12-25): **Request stop** on an active order, with a reason, sent to a doctor for cosign.

| Medicines due | Give a dose (label check) | Mark done | Request stop |
|---|---|---|---|
| <img src="docs/screenshots/nursing/light-01-medicines-due.png" width="200"> | <img src="docs/screenshots/nursing/light-02-give-dose.png" width="200"> | <img src="docs/screenshots/nursing/light-03-mark-done.png" width="200"> | <img src="docs/screenshots/nursing/light-04-request-stop.png" width="200"> |
| **Orders to acknowledge** | **Send for cosign** | **Medicines due (dark)** | |
| <img src="docs/screenshots/nursing/light-05-orders-to-acknowledge.png" width="200"> | <img src="docs/screenshots/nursing/light-06-send-for-cosign.png" width="200"> | <img src="docs/screenshots/nursing/dark-01-medicines-due.png" width="200"> | |

## Documentation

Notes by type per persona (clinical, nursing, pharmacy, consult, admin). Dictation turns speech into text with local
speech-to-text; the AI can draft a note from chart facts, and a person reviews and signs it. Records and document
uploads attach to the chart. Consults: request a service, the receiving clinician accepts and answers.

- What's new (2026-12-26): dictation warns before it stops, and a recording that could not be sent can be sent again. An AI draft no longer
  replaces words you typed while it was being made.
- Earlier (2026-12-25): notes and visit summaries name the author by role and show the supervising doctor on a separate line.

| Notes (author and supervising doctor) | New note (Dictate buttons) | Consult | Notes (dark) |
|---|---|---|---|
| <img src="docs/screenshots/documentation/light-01-notes.png" width="200"> | <img src="docs/screenshots/documentation/light-02-new-note.png" width="200"> | <img src="docs/screenshots/documentation/light-03-consult.png" width="200"> | <img src="docs/screenshots/documentation/dark-01-notes.png" width="200"> |

## Assistant (AI)

Ask in plain words from any screen; inside a chart the assistant is limited to that patient. It drafts and never
writes on its own: every order, note or change it suggests opens the normal form for a person to confirm. All model
calls go through one ai-gateway. The engine is a setting: Claude in the cloud (the development default, synthetic data only)
or MedGemma 2 on this computer. The screenshots below show the development setting. Speech-to-text is a separate
local engine (faster-whisper `small.en`, installed by `make asr-setup`), not MedGemma. It can mishear words, so read the text before you send or save it.

- What's new (2026-12-26): no new assistant features. Its medicine card shows the same allergy state as the chart.
- Earlier (2026-12-25): **voice input** for the assistant, using the same local speech-to-text as dictation. Unclear recordings are thrown out, and text with numbers asks you to check them. Tested with synthetic speech only, not real voices or noisy rooms.

| Assistant | Chart assistant | Voice input (recording) | Chart assistant (dark) |
|---|---|---|---|
| <img src="docs/screenshots/assistant/light-01-assistant.png" width="200"> | <img src="docs/screenshots/assistant/light-02-chart-assistant.png" width="200"> | <img src="docs/screenshots/assistant/light-03-voice.png" width="200"> | <img src="docs/screenshots/assistant/dark-02-chart-assistant.png" width="200"> |

## Messenger

Clinician-to-clinician messages, end-to-end encrypted over Nostr (NIP-17) through a dev relay, plus email through the
phone's mail app. Development key custody only (see Security status).

- What's new (2026-12-26):
  - **Colleague search** finds any active staff member by name or staff ID, not only the first 100.
  - A message without an answer reads "Not confirmed". Sending it again checks first, so your colleague doesn't get it twice.
  - Colleagues you can only email open the mail app.
  - **One key per person**: if you open Messages for the first time on two phones, the first key stays and both phones use it.
  - **Repairs itself**: if setting up was interrupted, Messages finishes it when you open it again or are back online.
  - The Send button stays in view with very large text.

| Messages | Thread | Messages (dark) |
|---|---|---|
| <img src="docs/screenshots/messenger/light-01-messages.png" width="200"> | <img src="docs/screenshots/messenger/light-02-thread.png" width="200"> | <img src="docs/screenshots/messenger/dark-01-messages.png" width="200"> |

## Lab, pharmacy and ward

Lab: incoming test orders and result entry with a critical-value step. Pharmacy: dispensing queue and dispense sheet.
Ward: beds, admit, transfer, discharge.

- What's new (2026-12-26):
  - **Double-dispense protection**: after a slow or lost answer, the app stops the same dispense or admission from being recorded twice on that
    phone. A prescription is also read again when you open it and before a dispense is sent, so a change made on another phone is
    seen. This does not cover every case (see [Known issues](#known-issues)).
  - **"Not finished" prescriptions**: if a dispense, pause or close was saved only in part, the row says "Not finished". "Update status" sends
    the missing part, and nothing is dispensed again.
  - **Partial dispense**: the next dispense starts with what is left, not the full amount, and shows what was already given. More than what is
    left gives a warning. Older versions suggest the full amount again.
  - When the whole quantity, with refills, is dispensed, the app says so and offers no further dispense.
  - **Ward**: when vitals did not load, the ward says so and no longer marks patients "Needs vitals". After a transfer, "Open" goes to the
    ward's requests, where the patient is.

| Lab | Dispensing | Ward | Lab (dark) |
|---|---|---|---|
| <img src="docs/screenshots/lab-pharmacy-ward/light-01-lab.png" width="200"> | <img src="docs/screenshots/lab-pharmacy-ward/light-02-dispensing.png" width="200"> | <img src="docs/screenshots/lab-pharmacy-ward/light-03-ward.png" width="200"> | <img src="docs/screenshots/lab-pharmacy-ward/dark-01-lab.png" width="200"> |

## Credentialing and the credentialer

Settings › Credentialing keeps each staff member's licences, DEA, board certificates, applications, references
(request by email, upload the letter) and documents (PDF, JPG, PNG). The AI can pre-fill a record from a scanned
document; a person checks and accepts it. Expiry alerts at 90, 60 and 30 days and on expiry (shown in the app; no email
or SMS yet). Admins set a provider to Deactivated or Not credentialed, which is what blocks ordering.

- What's new (2026-12-26):
  - **Reactivate staff**: someone added on the phone without licence details can be deactivated and reactivated.
  - A renewal alert opens the record it is about. A referee who says no can be recorded.
  - If a scanned document replaces a value you typed, the old value is shown and can be put back.
  - The one-time password can't be closed by accident. If the sheet is left before the answer, the app says that the login was created and that
    the clinic admin must reset the password.
  - Roles that never order no longer show ordering warnings.
  - After a reference letter is uploaded, the app says correctly whether it was marked as received.
- Earlier (2026-12-25):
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

- What's new (2026-12-26): no new persona and no role changes. Messages now say "clinic admin" for the person to ask, and "system administrator"
  only for server set-up.
- Earlier (2026-12-25): credentialer persona (8th); two new buttons (Request stop, Signed under my supervision).

| Nurse bottom bar | Lab tech bar | Clerk role gate | Credentialer Settings |
|---|---|---|---|
| <img src="docs/screenshots/personas/light-01-nurse-today.png" width="200"> | <img src="docs/screenshots/personas/light-02-lab-tech-bar.png" width="200"> | <img src="docs/screenshots/personas/light-03-clerk-role-gate.png" width="200"> | <img src="docs/screenshots/personas/light-04-credentialer-settings.png" width="200"> |
| **Admin note (clerk)** | **Pharmacist: medicines only** | **Nurse Today (dark)** | |
| <img src="docs/screenshots/personas/light-05-clerk-note.png" width="200"> | <img src="docs/screenshots/personas/light-06-pharmacist-new-order.png" width="200"> | <img src="docs/screenshots/personas/dark-01-nurse-today.png" width="200"> | |

## Billing

**What exists now:** a read-only Checkout screen in the chart. It shows the patient's bill as work units x unit rate
from the knowledgebase (₹ or $), with modifiers and payment modes, then hands over to the stock O3 billing app to take
payment. The phone never creates a bill, payment or claim itself. Prices come from `knowledgebase/`, signed off by a
person.

**Planned (TASK-0087, not built):** 837P and 837I claim files (X12 5010), 835 remittance import and posting, CMS-1500
and UB-04 PDFs, and sending to a clearinghouse over SFTP when one is set up. A biller reviews and presses Submit; nothing
is sent automatically. Needs human sign-off and code-set licences before any use.

- What's new (2026-12-26): Checkout shows each code once. Claims output (TASK-0087) is still planned.

| Checkout | Checkout (dark) |
|---|---|
| <img src="docs/screenshots/billing/light-01-checkout.png" width="200"> | <img src="docs/screenshots/billing/dark-01-checkout.png" width="200"> |

## Security status

**Not production ready.** During the build, security gaps are tagged in the code (`SEC[...]` comments) and listed in
`docs/security/register.md`; they are fixed before production, not now. `make gates-prod` fails while P1/P2 items are
open. Dev logins share one password, message keys are held in dev custody, and the dev TLS certificate is self-signed.
The production checklist is `harness/board/TASK-0069.md`.

## Known issues

**Last test round (2026-12-26, module 1.9.10, phone bundle faa639d4709e):** run in a browser at two phone sizes against a live
development server, with slow, failing and lost replies. The faults it looked for are fixed. Still open, all small:

- Dispensing with two phones on one prescription: if another phone gives a part while you have a quantity typed in, your first try is refused, but the
  field keeps your number. Check the quantity before you tap Dispense again (BUG-0590).
- Allergies: after "Try again" the list loads, but the line at the top can still say "Allergies didn't load" (BUG-0571).
- Referral letter: the paper says when the registration number did not load, but the phone does not say so first (BUG-0572).
- Order templates: if another admin opens the template list during a very slow save, the save can be refused with "Another template already has this
  name". Tap Save again (BUG-0580). If only the newer of two versions is retired, the older one keeps "may be an old version" (BUG-0581).

Safety and clinical:

- **Two phones, same dispense or admission (SEC-1951):** the phone reads a prescription again before it sends a dispense. If that check gets no
  answer, or two phones dispense at the same moment, the same dispense can still be recorded twice. An admission can be recorded twice from
  a second phone too. The server does not check this yet.
- **Late allergy warning lost on reload:** if allergies load only after you sign, the warning is kept in the open page. Reload or close the app before
  it shows, and nobody is warned. Check the allergies on the chart.
- **Merged patients (BUG-0403):** after two patient records are merged, orders waiting for cosign stay on the old record. One
  without a visit can still be cosigned there, where nurses don't see it to acknowledge. Consult requests on the old record
  drop out of the consult lists.
- **Stop request for a completed medicine order:** it is accepted, because the server still counts such an order as active. Check the order
  before you cosign the stop.
- **Draft clinical rules:** medicine administration, consult and dose-notice rules are not clinically approved. That includes the limit of 10 per dose
  for the large-amount notice, which is a starting guess. No notice does not mean a dose is safe.
  "Fully supplied = quantity x (1 + refills)", which ends dispensing on the phone, still has to be confirmed by a pharmacist.
- **Template name after a broken save (BUG-0560):** if an admin's edit breaks off halfway, the order form may call the current template an "old
  version" until an admin opens the template list, which repairs the name.
- **One extra Back:** in a new browser tab, leaving the app can take one more Back after a sheet was used.
- **Hindi papers:** the new Hindi lines about parts that did not load are a draft. A Hindi reader has not checked them.

Staff and access:

- **Deactivate does not stop sign-in:** a deactivated person can't order, but can still sign in and read what their role allows. Turn the login off
  separately (`make accounts`, or the desktop admin page).
- **Messages for staff without a licence (BUG-0437):** a clinic admin can't turn on messages for someone without licence details, such as a clerk,
  because the server asks for a licence number, authority and expiry date. A decision is needed.
- **Temporary passwords:** the phone makes new staff change theirs, but the server still accepts other requests until they do.

## Update upstream, secrets, packaging

- Update: `git pull upstream main` in the distro repo, then `make repin-images && make up && make gates`.
- Secrets: none in this folder. Settings come from environment variables or a git-ignored `docker/.env`
  (`docker/.env.example` has placeholders). Licensed reference data goes in git-ignored `refdata-local/`.
- Packaging (development tree only): `make package` mirrors the project into `src/distro/agentic-mrs/`.
- Screenshots: `docs/readme-draft/shots.yaml` lists every image above (persona, route, viewport, setup). Synthetic data only.
