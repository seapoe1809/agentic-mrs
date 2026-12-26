# Cosign (TASK-0070, TASK-0061 cycle 4, PERSONAS.md §5)

A nurse's orders wait for a doctor's cosign ("hold until cosigned"). Nothing reaches the lab, the pharmacy or the active
order list until the doctor cosigns. Backend: episodes module 1.4.0 (TASK-0070 Progress has the REST contract).
Smoother design system (ADR 0004), copy guide §2 and §3.8, ADR 0008 targets, ADR 0014 client uuids.

Code: `kit/combobox.component.tsx` (new kit Combobox), `kit/collections.component.tsx` (`TextAreaField`, additive),
`resources/pending-order-urls.ts` + `resources/pending-order.resource.ts` (contract), `components/cosign.component.tsx`
(feature hook, rules, lines), `components/cosigner-picker.component.tsx` (the cosigner box), `screens/cosign-lists.component.tsx`
(Tasks / Today / chart Orders parts), `screens/cosign.component.tsx` (inbox + one request), `chart/order-new.component.tsx`
(review modes), `shell/buttons.ts`, `shell/persona-policy.ts` (`COSIGN_BUILT = true`), `assistant/assistant-sheet.component.tsx`.

## Who sees what

| Persona | `order.submitForCosign` | `order.cosign` | `nav.cosignInbox` | Order entry ends in |
|---|---|---|---|---|
| nurse (sign = cosign) | 1 | 0 | 0 | **Send for cosign** |
| doctor | 0 | 1 | 1 | Sign order |
| midlevel | 0 | 1 | 1 | Sign order |
| admin | 1 (owner rule: every switch 1; no effect, admin signs directly) | 1 (+ "Cosign Any Order" override) | 1 | Sign order |
| pharmacist, lab_tech, clerk | 0 | 0 | 0 | as before |

Privileges (`shell/button-privileges.ts`): Send for cosign = "AgenticMRS: Submit Orders For Cosign"; Cosign / Return =
"AgenticMRS: Cosign Orders" + Add Orders + the order-save set (the cosign saves the encounter as the doctor); the lists =
Get Orders + Submit or Cosign. For a cosign persona, **New order and Add medicine need the submit privilege, not Add Orders**
(the nurse role has no Add Orders). Direct writes (Sign, Stop, Save referral) stay hidden for cosign personas.

**Hidden until deploy.** Every cosign entry point also needs the module to answer one list read (`?submitter=me` for the
sender, `?cosigner=me` for the cosigner). A 404 (module 1.2.1) or 403 = hidden, no message; reads are sent only for a session
whose privilege list is known. Today on the live server (no role holds the privileges, module not deployed) nothing changes.

## Surfaces and tap counts

| Where | What | Taps |
|---|---|---|
| New order (nurse) › review | "Review and send" + cosigner box (pre-filled) + "Note for the cosigner (optional)" + **Send for cosign** | as Sign today (lab + tablet ≤ 12); +2 to change the cosigner (Change, pick), + typing |
| Today (doctor) | tile "Awaiting your cosign" with the count, "Oldest {time}" | 1 to the list |
| Today (nurse) | tile "Sent for cosign": waiting count, "{n} returned" warning badge | 1 to Tasks |
| Tasks (doctor) | "Awaiting your cosign": first 5 rows (patient, lines, from, time) + "Open all {n}" | 1 to a request |
| Tasks (nurse) | top alert while an order was returned; "Sent for cosign": returned first, with "Reason: …" and **Edit and resend** on the row | 1 (Edit and resend) |
| Menu › This app (doctor) | "Awaiting cosign · {n} waiting for you" | 2 |
| `/cosign` | the inbox, oldest first, "Show more" up to 200 | – |
| `/cosign/:uuid` | one request: patient header + allergies, allergy alert on a matching medicine line, status, sent by / cosigner / location, the sender's note, the server's lines, history | – |
| … cosigner actions | **Cosign** (1 tap, primary, docked) · **Edit and cosign** (docked) · "Return to {name}…" (sheet, reason required) | 1 / 1+edits+1 / 3 |
| … sender actions | waiting: **Withdraw** (sheet, reason optional) · returned: **Edit and resend** | 2 / 1 |
| Chart › Orders | "Awaiting cosign" section above the active orders (this patient, any sender) | 1 to the request |
| Assistant order cards (nurse) | "Review order to send for cosign" (opens New order, which ends in Send for cosign) | 1 |

## The cosigner box (kit Combobox)

- Pre-fill: `GET cosigners/default?visit=` (the doctor on this visit, else the last cosigner used). Shown as a chosen row
  (name, "Doctor · DOC-1 · Doctor on this visit") with **Change** (48 px). Loading: a skeleton row with the same size.
- Change, or no default: the type-ahead. 2+ letters → `GET cosigners?q=<text>&limit=20`, sent 250 ms after typing stops;
  the previous request is aborted when the text changes (a late answer never replaces a newer one); offline = no request.
  The server matches the family-name prefix first, then the given name, and lists only eligible people (never you).
- Rows: the name with the matched part in **bold + underline** (`<mark>`, never colour alone), second line "{role} ·
  {provider id}". The server has no team or location for a cosigner yet; when it does, it goes on this line.
- After Change, "Keep {name}" puts the previous person back.
- States under the box (never inside the listbox): loading skeleton, "No one found who can cosign…", offline, error with
  Try again. A polite live region says "{n} people found. Use the up and down arrows to choose." when results land.

Accessibility (WAI-ARIA APG editable combobox, list autocomplete, no automatic selection): the text box has
`role="combobox"`, `aria-autocomplete="list"`, `aria-expanded`, `aria-controls` → the `role="listbox"` (labelled "Who can
cosign"), `aria-activedescendant` → the active `role="option"` (`aria-selected`). Focus stays in the text box. Down / Up move
(wrap), Enter picks, Escape closes the list and a second Escape clears the text, Home / End stay in the text, Tab leaves and
closes. A tap on a row picks it without blurring the box. Rows are 48 px (ADR 0008; the 44 px asked for is met). The
active row has a fill **and** an inset ring. 16 px text (no iOS zoom), `autocapitalize="words"`, no autocorrect.

## Writes and outcomes

| Write | Body | Duplicate safety | Outcomes on screen |
|---|---|---|---|
| Send for cosign | `POST /pendingorder {uuid, cosigner, patient, note?, previousPendingOrder?, basket}`; basket = `buildBasketPayload()` without client uuids | the form's client uuid is the pending order's uuid, the same on every retry; an unknown outcome is read back (`GET /pendingorder/{uuid}`) before anything is sent again (ADR 0014) | toast "Sent to {name} for cosign. Nothing is ordered until they cosign."; 400 = "Not sent. The server said: {message}" (ineligible cosigner, yourself, validation); 403 "You don't have access to send orders for cosign…"; no answer "Not sent. The server did not respond. Your entries are kept. Try again: it is sent once, so it is never sent twice." |
| Cosign | `POST /{uuid}/cosign {}` | the server is idempotent (`alreadyCosigned`); the screen also latches after one success | "{n} orders cosigned. They are active now, under your name." / "Already cosigned. Nothing new was placed." |
| Edit and cosign | New order `?cosign=<uuid>` opens on Review with the request (names from the server's `lines`, coded values from the order-entry lists; a medicine that cannot be matched = "Needs dose details"), title "Review and cosign", **Cosign {n} orders** → `POST /{uuid}/cosign {basket}` into the request's own visit | same as Cosign | same toasts; core order errors (duplicate active order) = "Not cosigned. …" |
| Return | `POST /{uuid}/return {reason}` (3+ letters, max 1024) | repeat = unchanged | "Returned to {name} with your reason." |
| Withdraw | `POST /{uuid}/withdraw {reason?}` | repeat = unchanged | "Withdrawn. The orders were not placed." |
| Edit and resend | New order `?resend=<uuid>` (own RETURNED request only) opens on Review with the "Returned by … Reason: …" alert; Send posts `previousPendingOrder` | as Send | as Send |

Errors on the request screen: 403 "You can't do this for this order. Only the doctor it was sent to (or an admin) can
cosign or return it, and only the sender can withdraw it."; 404 "This request is no longer there. It may have been
withdrawn."; no answer "Not done. The server did not respond. Try again: a second try does not place the orders twice."
Offline: actions disabled with "Offline. Connect to cosign or return." / "Offline. Connect to withdraw."
Right patient (BUG-0280): the request screen reads the Patient by the request's `patient.uuid` (the framework
`usePatient`, mounted once the request has loaded, keyed on that uuid) and shows the same compact banner as the chart
(name, sex · age · ID, allergy chip). Cosign, Edit and cosign and Return stay disabled until the banner shows the name:
loading note "Loading the patient's name and ID…" (info); read failed: "The patient's name and ID didn't load. Try again
before you cosign or return this order." + Try again in place of the banner, note "Cosign is off until the patient's
name and ID load." (warning). Withdraw (the sender) is not blocked: it places nothing. The banner skeleton is a
`role="status"` "Loading patient" (aria-label allowed).
A Send for cosign retry that finds the first send (lost reply, read back): toast "Sent to {name}. It reached the server
the first time. Nothing is ordered until they cosign." (not the generic "Saved…"); edited since the first try = the usual
"first version" warning.

Who may act (display; the server decides): Cosign / Return only for the named cosigner or a holder of "Cosign Any Order",
never on your own submission, only while PENDING. Otherwise the request is read-only with "This order was sent to {name}.
Only they (or an admin) can cosign or return it." The admin finds other doctors' requests on the patient's Orders
(the server has no clinic-wide list yet: handoff).

**Dose notice** (BUG-0397; **draft rule, not clinically approved**): a waiting request with a medicine line such as "500
Tablet" of a 500 mg tablet shows, after any allergy alert and above the request, "Amoxicillin 500mg: 500 tablets per dose?" /
"This medicine is 500 mg per tablet. Check the dose and unit." Same component and rule as the order form
(`orders-results.md`), **display only**: no correction buttons (Edit and cosign has them) and Cosign is never blocked. The
sender sees it too while the request waits. Reads: `GET /drug/{uuid}` once per distinct medicine of this one request, and the
order-entry units, both cached; a failed read shows nothing. The lists (inbox, Tasks, Sent, chart Orders) have no Cosign
button on their rows, so every cosign passes this screen; the rows carry no notice and make no extra read.

## States

| Screen | Loading | Empty | Error | Offline |
|---|---|---|---|---|
| Inbox / Tasks section | skeleton rows | "No orders are waiting for your cosign." | "Orders to cosign didn't load. Try again." | cached list, actions disabled |
| Sent for cosign | skeleton rows | "Nothing waiting. Orders you send for cosign show here until a doctor cosigns them." | "Orders you sent for cosign didn't load. Try again." | cached list |
| One request | skeleton; then banner skeleton with actions disabled until the patient's name shows | 404 line | "This order didn't load. Try again."; patient read failed: "The patient's name and ID didn't load. Try again before you cosign or return this order." (actions off) | actions disabled + line |
| Chart Orders section | skeleton | section hidden | "Orders waiting for cosign didn't load. Try again." | cached |
| Cosigner box | skeleton row / "Searching…" | "No one found who can cosign…" | "The search didn't work…" + Try again | "Offline. Connect to find a cosigning doctor." |

## Security tags

SEC-1470 (P2 PHI-ACCESS: pending-order rows shown to any session the server answers; the server reads are not scoped to
the parties, SEC-1460), SEC-1471 (P2 AUTHN: one-tap cosign with no e-signature step, as SEC-0320), SEC-1472 (P2 AUTHZ: the
admin override has no reason prompt and nobody is told, phone side of SEC-1461). SEC-1420 updated (cosign enforced by the
module once deployed).

## Cycle 5 changes (TASK-0071, module 1.5.0)

- **Order lines:** a REVISE line's `detail` now carries every field and ends in "· replaces …" (also in `replaces`). The
  phone says it once: the fields as the subtitle, then "Replaces {drug} {order number} ({…})" on its own line
  (`splitReplaces`). The "Replaces the current order" badge stays only for an older server that sends no such text.
- **A mid-level cosigner** needs a supervising doctor (the server answers 400 "Choose your supervising doctor first…"
  before anything is built, then records the supervisor as a third encounter provider). The one-order screen pre-checks
  it: Cosign and Edit and cosign are off with "Choose your supervising doctor first." and the gate's **Choose supervising
  doctor** sheet; Return is not gated. Spec: `supervisor.md`.
- The cosigner box keeps the server's row after a pick (its role line read "{name} · DOC-1" before; now "Doctor · DOC-1").

## Cycle 8b: Request stop (TASK-0079, module 1.9.0, TASK-0078 contract)

A nurse (sign = cosign) cannot stop an order directly (no Add Orders). **Request stop** sends a pending order with one
DISCONTINUE line; the order stays active until a doctor cosigns ("hold until cosigned", PERSONAS.md §5).

Code: `chart/request-stop-sheet.component.tsx` (the sheet), `chart/use-stop-order.ts` (`useRequestStop`,
`useRequestStopFeature`), `chart/chart-lists.component.tsx` (row button + pending line), `resources/pending-order.resource.ts`
(stop lines, `stopRequestBasket`, `stopRequestError`, `useStopRequestSupport`), `screens/cosign.component.tsx` and
`screens/cosign-lists.component.tsx` (the cosigner's side), `shell/buttons.ts` + `shell/persona-policy.ts` (`COSIGN_ONLY_IDS`).

**Who sees it.** Switch `order.requestStop` (nurse 1; admin 1 by the owner rule, no effect; others 0). Shown only when all
hold: the merged policy is `cosign` (a direct signer, or a login that also matches one, keeps **Stop**: nobody sees both),
Send for cosign is available (Submit Orders For Cosign + the "what I sent" read answers), and the episodes module is
**>= 1.9.0 and started** (`GET /module/agenticmrsepisodes?v=custom:(uuid,version,started)`, readable by any signed-in user;
asked only for such a user, once per session). Older module, 404, 403 or no answer = hidden, no message.

**Nurse, chart › Orders (Labs, Meds, Other groups).** Active row → **Request stop** (on the row, like Stop: BUG-0260) →
sheet → reason chip → **Send for cosign** = **3 taps** (budget 4). The sheet: the order (name · dosing line), "The order
stays active until the doctor cosigns. Nothing changes before that.", "Why stop it?" chips: Patient refused · Side effect ·
No longer needed · Ordered twice · Other (Other opens "Reason (required)", max 255), the cosigning doctor box (pre-filled as
on Send for cosign, Change), footer **Keep order** / **Send for cosign**. Missing reason: "Choose a reason." / "Write the
reason."; no cosigner: "Choose who cosigns.". After the send, the row reads **"Stop requested · waiting for {name}"**
(small, `--ink-2`, wraps) and offers no second request; the same line comes from the patient's pending list
(`?patient=&status=PENDING`, the same read as the "Awaiting cosign" section, one SWR key) after a reload.

| Write | Body | Duplicate safety | Outcomes |
|---|---|---|---|
| Send for cosign (stop) | `POST /pendingorder {uuid, cosigner, patient, basket}`; basket = `buildDiscontinuePayload()` without the encounter uuid and without `concept` / `drug`; the line keeps only `type` (drugorder / testorder), `action`, `previousOrder`, `orderReasonNonCoded` (1..255), `patient`, `careSetting`, `orderer` | client uuid per order, the same on every retry (ADR 0014); an unknown outcome is read back by uuid first; the sheet latches while sending (double tap = one call) | toast "Stop request sent to {name}. The order stays active until they cosign." (first-try retry: "… It reached the server the first time. …") |

Errors (copy guide 3.1): 400 `duplicateStopRequest` "Not sent. A stop request for this order is already waiting for cosign.
See Awaiting cosign above the orders."; 400 `stopNotActive` "Not sent. This order is no longer active, so there is nothing to
stop. The list is reloading." (the orders reload); other 400 "Not sent. The server said: {message}"; 403 "You don't have
access to ask for a stop. Ask your clinic admin if you need it."; no answer "Not sent. The server did not respond. Try
again: it is sent once, so it is never sent twice."; conflict "Not sent. The server could not confirm it, so it was not
sent again. Check Tasks, Sent for cosign, then try once more." Offline: Send off, "Offline. Connect to send a stop request."
No visit / no provider record: the existing order-blocker words; visit still loading: "Checking the visit… Try again in a moment."

**Doctor / mid-level / admin, Awaiting cosign.** Rows name stop lines "Stop {order}" (inbox, Tasks, Sent, chart Orders).
The request: "Stop request. The order stays active until you cosign. Cosign stops it now, under your name."; a list
"Orders to stop": "Stop {order}" (badges Stop + Medicine / Test), "Reason: {reason}", "Stops {order ORD-n (dose …)}"
(server text). No allergy alert for a medicine being stopped. **Cosign** (docked, 1 tap; 3 from Today) → toast "Cosigned. The
order is stopped now, under your name."; then the patient's lists reload (the order leaves Active; MAR slots after the stop
are no longer due, server side). **Edit and cosign is not offered** on a stop request. Return: "Return this stop request?",
"The order stays active. {name} sees your reason.", reason required. 400 `stopNotActive` at cosign: "Not done. The order is
no longer active, so there is nothing to stop. Return the request to close it." (the request stays PENDING).

**Nurse, Sent for cosign.** A returned stop request has no Edit and resend (row or request screen); the request says
"Nothing was stopped. To ask again, tap Request stop on the order." Withdraw: "Withdraw this stop request?", "The order
stays active, and the request leaves {name}'s list."

States: loading (version check or pending list) = no button yet (never a wrong button); empty = n/a; error / offline as above.
Accessibility: the row button's name is "Request stop for {order}" (`aria-haspopup="dialog"`); chips are 48 px toggle
buttons (`aria-pressed` + tick, colour never alone); the pending line is in the row's accessible name.
Not built (owner-gated): active-then-cosign (verbal orders).

**Nurse, chart › Medicines and Summary › Active medicines (TASK-0079b).** Same feature object (`useRequestStopFeature`:
switch + `COSIGN_ONLY_IDS` + Send for cosign + module >= 1.9.0), same `RequestStopSheet`, same pending read (one SWR key).
Active, outpatient rows only (no past, no inpatient rows). The row's ⋮ sheet (where Stop sits for a direct signer) holds
**Request stop for {medicine}** → reason chip → **Send for cosign** = **4 taps** (⋮, Request stop, chip, Send; budget 4).
The stop line is a drugorder DISCONTINUE. After the send (or from the pending list) the row shows "Stop requested · waiting
for {name}" under the dosing line, is in the row's accessible name, and the ⋮ sheet no longer offers Request stop (no ⋮ at
all when nothing else is in it). A screen with a direct Stop never shows Request stop. Summary: the visit is read only for a
user who may request a stop. Errors, offline and blocked states as on chart Orders (the same sheet).

## TASK-0089 (2026-12-25): stops, allergies, dose notice
- **Words follow what is asked** (`requestMix`): only orders, only stops, or both, for the inbox, chart Orders, the request, the toasts and the returned alert. A waiting stop row says "Still active, stop requested".
- **Stop only:** title "Stop request", button "Cosign stop". A mix keeps "Order for cosign" / "Cosign".
- **Allergies** (`components/allergy-state.component.tsx`): above the lines for whoever decides on new orders: the full list, "No known allergies", "Allergies not recorded. Ask the patient before you cosign.",
  "Allergies didn't load. Try again before you cosign.", or loading. Display only: Cosign is never turned off by it (owner decision).
- **Dose notice** says how to correct it: "To correct it, tap Edit and cosign. Or return it to {name}." It also covers a large count (orders-results.md).
- **No usable patient name** (BUG-0406): "An order was returned to you. It was not placed. Patient details not available."

## BUG-0415 to 0420 (2026-12-25)
- **Result first:** the toast and the return to the list come as soon as the server has confirmed; lists reload in the background (orders-results.md).
- **Refused:** the reason is in the docked bar, right above the buttons, role alert: "Not cosigned. This medicine is already active for the patient. Edit it or return it." Never a server code.
- **Returned, by its sender:** stop: "Got it, remove from my list". Order: "Edit and resend" and "Don't resend". Both ask once more, no reason needed. 2 taps from the request.
- **Sent again:** the replaced request is left out of the alert, count and list only when a newer request on the list names it.
- **Return a stop:** the example is "Still needed until the review."; the Request stop sheet names the patient.
