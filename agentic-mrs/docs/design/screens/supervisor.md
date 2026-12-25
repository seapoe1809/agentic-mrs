# Supervising doctor (TASK-0071, TASK-0061 cycle 5, PERSONAS.md §6, ADR 0016)

A mid-level provider (NP / PA / clinical officer) works under a supervising doctor. The phone asks who that is at sign-in,
keeps it for the session (and as the default next time), and records the doctor on every order, visit note and hand-over
the mid-level saves, as a second encounter provider in the role **"Supervising provider"**. Nobody is asked to approve
anything: this is a record, not a cosign (ADR 0015). Backend: episodes module 1.5.0 (TASK-0071 has the REST contract).
Smoother design system (ADR 0004), copy guide §2 and §3.9, ADR 0008 targets.

Code: `resources/supervisor.resource.ts` (contract, GET read, POST), `resources/supervisor-session.ts` (the copy the
encounter saves read; `withSupervisor`), `components/supervisor.component.tsx` (`useSupervisorFeature`, `SupervisorSync`
at the app root), `components/supervisor-picker.component.tsx` (`SupervisorPicker`, `SupervisorChooser`,
`SupervisorSignInStep`, `SupervisorMoreSection`, `SupervisorGate`), `screens/login.component.tsx` (step `supervisor`),
`screens/more.component.tsx`, `chart/order-new.component.tsx`, `screens/notes.component.tsx`, `screens/cosign.component.tsx`,
`resources/orders.resource.ts` (`postEncounter`) and `resources/notes.resource.ts` (`saveVisitNote`).

## Purpose and persona

- **Persona:** midlevel (`Organizational: Mid-level Provider`, `order_policy.requires_supervisor = true`). Switch
  `supervisor.select`: midlevel 1, admin 1 (owner rule: every switch 1; no effect, an admin is not a mid-level on the
  server), everyone else 0. Privilege: Add Orders (the candidate search).
- **Doctors, nurses, everyone else:** nothing changes. The phone never sends `GET /me/supervisor` for them.
- **Hidden until deploy:** the read goes out only for a persona that requires a supervisor with the switch on. A 404
  (module 1.4.1, live today) or 403 hides everything and gates nothing; the 404 is remembered for the tab session
  (BUG-0210 pattern), so it is asked once. No answer (offline, 5xx) = not gated: the server decides a save made then.

## Data shown

The doctor's name, "Doctor · {provider id}", and "The doctor you chose last time" when it is the saved one. Rows come from
`GET /supervisor/candidates?q=` (same shape as the cosigner rows): only eligible doctors, never yourself, never a
mid-level. No patient data.

## Surfaces, actions and tap counts

| Where | What | Taps |
|---|---|---|
| Sign in › after Choose a location | "Who is supervising you today?" + why line. Saved doctor: chosen row (Change) + **Keep Dr {name}** | **1** (Keep) |
| … no saved doctor / Change | the type-ahead (2+ letters of a last name) → pick → **Continue with Dr {name}** (one POST) | 2 + typing |
| … skip | **Not now** (only when none is saved), with "Without one you cannot sign orders or save notes. You can choose later on More." | 1 |
| More › Supervising doctor | the same box; **Save supervising doctor** appears once the choice changed | Change + pick + Save = 3 + typing |
| New order review (Sign order, Edit and cosign) / Save referral | Sign is off, note "Choose your supervising doctor first.", warning alert with **Choose supervising doctor** → sheet with the box over the form (the basket stays) | 1 to open, then as above |
| New note (visit note, clinician note, hand-over) | Save note is off, the same alert and sheet | same |
| Awaiting cosign › one order (a mid-level cosigner) | Cosign and Edit and cosign are off, same alert and sheet; Return is not gated (not an encounter) | same |
| Vitals, results, ward, lab | not gated (the server does not require a supervisor on obs-only encounters) | 0 |

Every extra tap is the sign-in step for a mid-level only; with a saved doctor it is one tap (Keep). That is the budget the
spec allows (PERSONAS.md §6: "after Choose a location").

## What is saved

- `POST /agenticmrs/me/supervisor {"supervisor": "<provider uuid>"}` on Continue / Save only (Keep and Not now write
  nothing). The answer replaces the cached read (no second GET).
- Every encounter the mid-level saves through `postEncounter` (Sign order, Stop order, Stop medicine) and `saveVisitNote`
  (visit note, clinician note, hand-over, discharge summary, referral letter) gets
  `{"provider": supervisor.uuid, "encounterRole": encounterRole.uuid}` added to `encounterProviders`. Only when the read
  said `required`, named an eligible supervisor and the encounter role. Never twice; the caller's body is not changed;
  the client-uuid read-back ignores `encounterProviders` (BUG-0150), so a retry after a change is not "edited".
- Cosign by a mid-level: the server adds the supervisor itself (third provider); the phone only pre-checks.
- Vitals are not sent with a supervisor (`vitals.resource.ts` is untouched).

## How it is read back (BUG-0400)

Visit notes name the Clinician-role provider as the author and add "Supervising doctor: {name}" on its own line
(`notes.md`, Who). Any screen that names one person from an encounter picks by role (`resources/encounter-people.ts`):
visit / discharge summary and ward "Requested by". The supervisor is never shown as author, prescriber or requester.

## States

| State | What the user sees |
|---|---|
| Loading (sign-in) | skeleton row "Checking your supervising doctor" |
| Loading (screens) | nothing extra; Sign / Save are not gated while asking |
| Empty search | "No doctor found who can supervise you. Check the spelling, or ask your clinic admin." |
| Search error | "The search didn't work. Check your connection and try again." + Try again |
| Offline | box: "Offline. Connect to find a supervising doctor."; Continue / Save off with "Offline. Connect to save your supervising doctor." |
| Saved doctor no longer eligible (`reason: notEligible`) | "The doctor you chose last time can no longer supervise." + "Choose another supervising doctor." (sign-in, More, gate) |
| Not set up on the server (no encounter role) | "Supervising doctors are not set up on this server yet." + "…cannot be saved until they are. Ask your clinic admin." Sign / Save off, no picker |
| POST refused (400: yourself, not eligible) | the server's words under the box (e.g. "Ada Okafor cannot be a supervising doctor (…)") |
| Save refused by the server (`agenticmrs.supervisor.required / .ineligible / .notConfigured`) | Order: "Order not signed. The server refused it: {globalErrors[0].message}"; note: "Note not saved. The server said: {…}" + "Your text is kept."; cosign: "Not done. The server said: {error.message}". The read is asked again, so the gate appears if the saved doctor no longer qualifies. A refused hand-over is not re-sent as a visit note. |

## Accessibility

Same Combobox as the cosigner box (APG editable combobox, list autocomplete): label "Supervising doctor", listbox
"Doctors who can supervise you", matched part as `<mark>` (bold + underline, never colour only), status lines in a polite
live region outside the listbox, 48 px rows and buttons. The chosen row is a labelled group; Change says "Change
supervising doctor, now {name}". The gate is a `role="status"` alert with the button inside it; the sheet takes focus and
closes on system Back. While the box is open (Change), the step hides its own Keep / Continue so only one "Keep …" (the
picker's undo) is offered.

## Gaps (tagged)

- SEC-1490 (P3 AUTHZ): the supervisor sent on saves is this tab's copy of the read; a change made on another phone during
  the session is not seen until the next app load. The server re-checks eligibility only.
- Server side: SEC-1480 (recorded, not attested), SEC-1481 (ObsService.saveObs into a note encounter), SEC-1482 (staff
  name enumeration).
- A user holding both a doctor and a mid-level role: the persona merge says "no supervisor needed" (doctor signs directly),
  so the phone does not ask, while the server (role closure) still requires one. The server's refusal words are shown.
- SEC-1829 (P3 PHI-ACCESS, phone side of SEC-1828): the "Signed under my supervision" list shows patient names,
  identifiers and order names gated by Get Encounters only, no read audit.

## Signed under my supervision (TASK-0083, cycle 8c; built, not deployed)

- **Purpose / persona:** a doctor sees what mid-levels signed with them as supervising provider, to keep an eye on it.
  Read only: no approve step (this is a record, not a cosign, ADR 0015). Switch `supervisor.signedList`: doctor 1, admin 1
  (owner rule), others 0, default 0. Read privilege Get Encounters (`READ_PRIVILEGES['supervisor.signed']`).
- **Hidden until deploy:** the More row and the screen need episodes **>= 1.9.2**, started (`GET /module/agenticmrsepisodes`,
  the same SWR key as Request stop's check, asked only for a user with the switch and the privilege). Older module, 404 /
  403 = no row; opened directly: "This list isn't on this server yet. Ask your clinic admin."
- **Data:** `GET /agenticmrs/supervisor/signed?startIndex=&limit=25` (TASK-0083 contract; 7 days = no `since`, 30 / 90
  days = `since` = start of that day). Never `supervisor=`: only your own supervision. Rows grouped by day (Today,
  Yesterday, "Tue 22 Dec"), newest first; each row: avatar, patient name, the orders (first two, "Stop / Change / Renew"
  words, "+n more") or the note type, "Signed by {mid-level}", time, identifier. No obs values or note text.
- **Actions / taps:** Today → More → Signed under my supervision = **2**; a row = **1** more (order → chart Orders, note →
  chart Visit notes, other → Summary). Period chips 7 / 30 / 90 days; Show more ({shown} of {total}) per 25.
- **States:** loading skeleton "Loading orders and notes you supervised"; empty (says the period, offers the next longer
  one); `configured: false` = the not-set-up line (not an error); error + Try again; 403 "Not available for your role.";
  offline without rows = "Offline. Connect to see …", with rows = kept + a status line; not for this role (direct open)
  = "Not available for your role.". Copy: copy guide §3.9.
- **Components:** `screens/supervised-list.component.tsx` (`SupervisedListView`, `SupervisedListScreen`,
  `SupervisedMoreRow` in More › More tools), `resources/supervised.resource.ts`; kit Section / List / ListRow / ChipFilter /
  SkeletonList, EmptyLine, SectionError, AppShell (Back to More). 48 px rows; the row's label reads patient, id, what, who,
  day, time and where it opens; day headings are h2.
- **Not yet:** the chart opens on the right tab, not scrolled to that order / note (Orders and Visit notes take no focus
  parameter yet; handoff in TASK-0083).
