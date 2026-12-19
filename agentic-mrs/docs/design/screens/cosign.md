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
