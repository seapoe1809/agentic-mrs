# Consults (TASK-0072, TASK-0061 cycle 6, PERSONAS.md §9, ADR 0017)

A doctor, mid-level or admin asks a **service** or a **named colleague** in the clinic to see a patient, with a question
and an urgency. The consultant accepts or declines (with a reason) and answers with a consult note, saved through the
normal visit-note flow. The requester sees the answer or the decline on Today and Tasks. Backend: episodes module
**1.6.1** (TASK-0072 has the REST contract). Smoother design system (ADR 0004), copy guide §3.10, ADR 0008 targets,
ADR 0014 client uuids.

Code: `resources/consult.resource.ts` (contract, mapping, probe), `components/consult.component.tsx` (feature hook,
words, the row), `screens/consult-lists.component.tsx` (Today tiles, Tasks sections, the news alert, the summary
section), `screens/consult.component.tsx` (Consults for me, My consult requests, chart Consults, one consult),
`chart/consult-new.component.tsx` (Request a consult), `screens/notes.component.tsx` (`?consult=`: answer),
`chart/order-new.component.tsx` (Refer tab link), `shell/nav-drawer.component.tsx`, `shell/buttons.ts`,
`shell/button-privileges.ts`. Kit: Combobox (the cosigner box design), ChipChoices, Segmented, TextAreaField, Sheet.

## Who sees what

| Persona | `consult.request` | `consult.respond` |
|---|---|---|
| doctor, midlevel, admin | 1 | 1 |
| pharmacist | 0 | 1 |
| nurse, clerk, lab_tech | 0 | 0 (nurses message, §12) |

Privileges (`shell/button-privileges.ts`): request = "AgenticMRS: Request Consults"; respond = "AgenticMRS: Respond To
Consults" + the note set (Add Encounters, Add Observations, Get Visits, Get Concepts, Get Observations), so a consultant who
cannot save the note sees no buttons. Reads (`READ_PRIVILEGES['consults.read']`) = either privilege.

**Hidden until deploy.** One probe per tab session: `GET /consult/services` (small, no PHI, the request form needs it). 404
(module 1.5.x, live today) or 403 = everything hidden, no message; a 404 is remembered for the tab session (BUG-0210
pattern, cleared on sign-out). Nothing is sent for a session whose privilege list is unknown, or without a consult
privilege. The buttons come from the server's `allowedActions` only.

## Surfaces and tap counts

| Where | What | Taps |
|---|---|---|
| Summary › Consults (below the fold) | this patient's open consults first, then recent (3 rows), "All consults (n)", head action **Request** | 1 to Request a consult; 1 to a consult |
| Menu › This patient › Consults | `/patient/:uuid/consults`: Open, Earlier; docked **Request a consult** | 2 |
| New order › Refer tab | "Inside this clinic? Request a consult instead…" + **Request a consult** | 1 |
| Request a consult | Ask (A service / A colleague) → service chip or colleague type-ahead → Question → Urgency chips → Context (optional) → **Send consult request** | service: 3 taps + typing (chip, question box, Send; urgency +1 when not routine); colleague: +2 (segment, pick) |
| Today (consultant) | tile "Consults for me": count, "{n} emergency" (critical) / "{n} urgent" (warning) badge | 1 to the list |
| Today (requester) | tile "My consult requests": open count, "{n} answered or declined" badge | 1 to Tasks |
| Tasks (consultant) | "Consults for me": emergency, then urgent, then oldest; first 5 + "Open all {n}" | 1 to a consult |
| Tasks (requester) | top alert while a consult was answered / declined ("Read the answer" / "See why"); "My consult requests": news first, then open | 1 |
| Menu › This app | "Consults for me · {n} waiting for you", "My consult requests" | 2 |
| `/consult/:uuid` consultant | **Accept** (docked, secondary when Answer is also allowed) · **Write answer** (docked, primary) · "Decline…" (sheet, reason required) | accept 1; answer 1 + the note + 1; decline 3 + typing |
| … requester | waiting: **Withdraw** (sheet, reason optional); answered: "Read the consult note", **Close consult** | 2 / 1 |
| New note `?consult=` | "Answering a consult from {name}" card (urgency, question, context) above the note; **Save and answer** | the note's own taps; Save = save + answer + close |

Requesting from New order is a link, not a basket tab: a consult is not an order (no Sign, no basket, ADR 0017 §1), so a
Consult tab inside the basket would mix two submit models on one screen. The link keeps the tap budget (one tap from the
Refer tab) and one form. Finish visit is not touched (best guess; the summary section is one scroll away).

## Request a consult

- **Ask**: segmented "A service" / "A colleague". Default = A service, or A colleague when no services are configured.
- **Service**: chips from `GET /consult/services` (the knowledgebase concept set, never hard-coded). Loading = choice
  skeleton; failed = "The services didn't load. Try again, or ask a colleague by name."; none configured = "No consult
  services are set up yet." + "Ask a colleague by name".
- **Colleague**: the kit Combobox, same design and ARIA as the cosigner box (cosign.md): label "Colleague", "Type a last
  name", 2+ letters, `GET /consult/consultants?q=&limit=20` 250 ms after typing stops, previous request aborted; rows =
  name (matched part bold + underlined) and "{role} · {provider id}"; the chosen row with **Change**. Only eligible
  people (Respond To Consults, never you).
- **Question (required)**, 3+ letters, max 2048; **Urgency** chips (ids ROUTINE / URGENT / EMERGENCY from the server,
  labels from the served config `consult.urgencies`, default `consult.defaultUrgency`); **Context (optional)**, max 2048.
- **Visit**: the active visit is sent when there is one; the line under the form says which ("Linked to the current
  visit (OPD)." / "No active visit. The consult is sent without a visit.").
- **Send**: ONE POST `{uuid, patient, visit?, service | consultant, question, urgency, context?}`, every reference a uuid
  string. The uuid is minted when the form opens (`useClientUuid`, a v4 UUID: 1.6.1 refuses anything else) and kept on
  every retry; a lost reply is read back by `GET /consult/{uuid}` (same patient = already sent) before anything is sent
  again. Toast "Consult request sent to {target}." (retry found it: "… It reached the server the first time.").
  400 = "Not sent. The server said: {message}" (ineligible colleague, yourself, voided patient …).
- Leaving with something typed asks "Discard this consult request?" (Cancel, back chevron, system Back).

## One consult (`/consult/:uuid`)

Banner first (BUG-0280 pattern): the Patient read is mounted once the consult names the patient, keyed on that uuid; every
action stays off until the banner shows the name ("Loading the patient's name and ID…"; failed: "The patient's name and
ID didn't load. Try again before you act on this consult." + Try again). Shared allergy chip in the banner (every state in words).

Card: urgency badge + status badge (icon + word), **Question** (bold), Context, Asked by · when, Service or Colleague,
"Taken by" for a service ("Nobody yet: the first member to accept takes it"). Outcome alerts: declined (who, when,
"Reason: …"), answered ("Answered by {note creator} · when" + "Read the consult note"), withdrawn, closed. History in a
48 px `<details>`.

**Answer** = "Write answer" opens `/patient/:uuid/notes/new?consult=:uuid`: the visit-note composer for that patient, with
the consult card above the note and no hand-over kind (the answer must be a Visit Note). "Save and answer" saves the note
through the existing flow (client uuids, read-back, the mid-level supervisor gate: ADR 0016), then `POST /answer
{encounter: <the note's uuid>, close: true}` and returns to the consult. If `/answer` does not land, the note stays saved,
a warning toast says so, and the consult screen shows "Your consult note is saved, but the consult is not marked answered
yet." + **Mark answered with your note** (same encounter; repeating is safe). The link (consult uuid -> note encounter uuid, no text) is kept for the tab session (sessionStorage, BUG-0320), so Back, a reopen or a reload keep the button; it is cleared when the answer lands and on sign-out. After a successful answer the consult screen shows the server reply at once (BUG-0321). A
`?consult=` for another patient: "This consult is for another patient…" and Save is off. A person without the respond
side gets an ordinary note (`?consult=` ignored, no consult read).

## States

| Screen | Loading | Empty | Error | Offline |
|---|---|---|---|---|
| Consults for me (Tasks, /consults) | skeleton rows | "No consults are waiting for you." | "Consults for you didn't load. Try again." | cached list |
| My consult requests | skeleton rows | "Nothing open. Consults you request show here until they are answered." | "Your consult requests didn't load. Try again." | cached list |
| Summary section | one skeleton row | "No consults for this patient." (+ Request in the head) | "This patient's consults didn't load. Try again." | cached |
| Chart Consults | skeleton | "No open consults. Tap Request a consult to ask a service or a colleague." | same as the section | cached |
| One consult | skeleton; banner skeleton with actions off | 404 "This consult is no longer there…" | "This consult didn't load. Try again."; 403 "Not available for your role." | actions off + "Offline. Connect to accept, decline or answer." |
| Request form | services skeleton | no services → colleague | services failed (Try again) | Send off + "Offline. Connect to send the consult request." |
| Any screen, module missing | skeleton while probing | "Not available for your role." + "Consults are not set up for your account or on this server yet…" | – | – |

## Requester notification

ADR 0017 §8: the list is the notification (no Messages hook). An answer usually arrives as CLOSED (answer + close in one
call), so "news" = ANSWERED (until closed), or CLOSED with an answer, or DECLINED, in the last **72 h**
(`CONSULT_NEWS_HOURS`, best guess logged in DEFERRED: covers a weekend, does not nag). Withdrawn consults are never news.

## Security tags

SEC-1510 (P3 PHI-ACCESS: consult rows shown to any session the server answers; the server reads are not scoped to the
parties, SEC-1500; the lists sit in the SWR memory cache for the session). SEC-1500 / 1501 / 1502 are the server side.
