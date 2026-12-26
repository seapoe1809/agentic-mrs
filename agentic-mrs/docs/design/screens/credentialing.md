# Credentialing (TASK-0077, ADR 0019)

Status: **built, needs ui-tester VERIFY + human review** · Owner: humanizer (screens), schema (REST), setup (ai-gateway)

Staff administrators keep each staff member's licences, DEA and controlled-substance registrations, board
certifications, other credentials (NPI, insurance, BLS, ACLS), applications (hospital privileges, payer enrolment,
recredentialing), references and the scanned documents behind them, and see what needs renewing before it expires.
Phone only, under **Settings**; no desktop link. Smoother design system (ADR 0004), ADR 0008 targets (≥ 48 px hits),
ADR 0014 client uuids, copy guide (plain words; status = icon + word, never colour alone).

Code (`src/frontend/esm-agenticmrs-ui/src/`): `resources/credentialing.resource.ts` (REST contract, privileges,
mailto, file checks, ai-gateway client), `credentialing/settings-entry.component.tsx` (Settings row + badge),
`credentialing/credentialing-home.component.tsx`, `credentialing/staff-detail.component.tsx` (detail, references,
documents), `credentialing/credential-sheets.component.tsx` (credential / application / reference sheets, Scan
document, Remove), `credentialing/shared.component.tsx` (chips, words), `credentialing/credentialing.scss`. Routes:
`/settings/credentialing`, `/settings/credentialing/:providerUuid`. Tests: `credentialing/credentialing.test.tsx`.
Kit: Section, List/ListRow, Field, TextAreaField, Sheet, Alert/AlertBadge, Avatar, discard guard.

## Persona and access

| Who | Sees | Can change |
|---|---|---|
| `AgenticMRS: View Credentials` (super_admin, roles v12) | Settings › Credentialing, home, staff detail, documents (view / download) | nothing |
| + `AgenticMRS: Manage Credentials` (super_admin) | same | Add, edit, Remove (void with a reason), Scan document, Request reference, Upload letter |
| everyone else (incl. a session with an unknown privilege list) | no Settings row; the routes say "Not available for your role." | nothing |

Strict on purpose (unlike `buttonAllowed`): staff PII is never offered on missing data. No request is sent for a
session without View. System Developer passes (same as `userHasAccess`). The server answers 403 anyway. A future
credentialer / clerk persona gets the same two privileges by a roles change (owner decision), no screen change.

## 1. Settings › Credentialing (entry)

- New first section **Staff administration** with one row **Credentialing** · "Licences, DEA, applications and
  references." · chevron.
- Badge = alerts `counts.total`: "**4 due**", critical (icon + word) when anything has expired, warning otherwise; no
  badge at 0. Accessible name "Credentialing, 4 due for renewal".
- One `GET /alerts` when Settings opens (privileged sessions only). Load error: no badge (the home shows the error).
- Taps: More › Settings › Credentialing = 3 from More (2 from the top-left menu › Settings).

## 2. Credentialing home (`/settings/credentialing`)

1. **Due for renewal (n)** first. Count line: "1 expired · 1 within 30 days · 1 within 60 days · 1 within 90 days."
   Rows, sorted expired → ≤30 → ≤60 → ≤90, soonest first inside a level (the server sorts; the phone sorts again):
   - "State medical licence for Test Doctor-Three expired 24 days ago." · chip **Expired** (critical)
   - "DEA registration for Test Doctor-Two expires in 22 days." · chip **Within 30 days** (warning)
   - "Recredentialing for Test Doctor-Three is due in 45 days." · **Within 60 days** (warning)
   - "BLS certification for Test Nurse-Two expires in 80 days." · **Within 90 days** (info)
   - An application past its date is **Overdue**, never Expired, in the chip, the sentence and the count line ("1 expired ·
     1 application overdue"). TASK-0089 H10; levels are computed as before.
   - today / tomorrow / yesterday in words. Subtitle: number · due date. Tap → that person with that record's edit sheet
     open (1 tap; H11). Record gone, or the user may only read: the person's page.
   - Empty: "Nothing expires in the next 90 days." Error: warning + Try again.
2. **Staff (n)**: search box ("Search by name or ID", filters the loaded list as you type, accent-insensitive), then
   rows: avatar, name, "ID · next item · Expires in 22 days", chips: worst status over all records (**Records active** success / **Pending**
   info / **Expired**, **Suspended**, **Revoked** critical / **No records yet** neutral) + the alert level when it is
   not already Expired. No match: "No staff match “zzz”." No staff: "No staff yet. Staff come from the provider list:
   ask your clinic admin to add them." (with Add staff member, §8: "No staff yet. Tap Add staff member to add
   the first one.")
- Loading: skeleton rows per section. Offline: the kit offline banner; sections keep their last data.

## 3. Staff detail (`/settings/credentialing/:providerUuid`)

App bar: the person's name, crumb "Credentialing", back to Credentialing.

- Banner when needed (warning), only the parts that are not zero: "1 expired, 1 application overdue, 2 due soon. Renew or
  update them." / "2 due soon. Start the renewal."
- **Summary card** (the Provider attributes the server keeps in step): ID, Licence no., Issued by, Licence expiry,
  NPI, Verified on ("Not recorded" when empty).
- Sections, each with **Add** in the head (Manage only): **Licences**, **DEA and controlled substances**, **Board
  certifications**, **Other credentials** (NPI, insurance, BLS, ACLS, hospital privileges, other). Grouping comes from
  the KB type (`numberCheck: dea` / `state_csr` → DEA; `providerSummary: licence` → Licences; `board_certification`).
  Each row: type, "number · state · issued by · Schedules 2, 3", right side the expiry date and "Expires in 22 days" /
  "Expired 23 days ago" / "No expiry date", chips: effective status in words true for the type (H17: "Licence active" only on a licence; Registration /
  Certification / Insurance active; else "Active"), alert level, "Verified 15 Nov 2026" or, with no date, "Not verified yet". Sorted
  soonest expiry first. Tap (Manage) → edit sheet.
- **Applications**: kind, organisation · "Submitted 1 Dec 2026", next due date + "Due in 45 days", chips status
  (Draft / Submitted / In review / Approved / Denied / Withdrawn) + alert level.
- **References**: §5. **Documents**: §6.
- Empty lines say what goes there ("No licences yet.", "No applications yet (hospital privileges, payer enrolment,
  recredentialing).").

## 4. Add / edit credential sheet

Title "Add licence" / "Add DEA or controlled-substance registration" / "Add board certification" / "Add credential" /
"Edit DEA registration"; kicker = the person.

1. **Scan document** (first action; one tap opens the phone's chooser: camera or files; no `capture` attribute).
   "PDF, JPG or PNG, up to 10 MB. The AI reads it and fills in the form for you to check." Refused on the phone before
   anything is sent: "This file is too big. The limit is 10 MB." / "Use a PDF, JPG or PNG file." / "This file is
   empty." (limit and types from `GET /config` `documents`; type from the name when the browser gives none). The
   chosen file shows as name + size with **Remove**.
2. With `features.credentialExtract` on (gateway `/status`): the raw file goes to `POST {gateway}/credential-extract`
   (ai-gateway only, never the vendor). "Reading the document… This can take up to a minute. Nothing is saved."
   - Readable: the form is filled from the reply; each filled field has the hint **"Suggested — check it"** and an
     info ring; a field with confidence < 0.7 gets a warning fill and **"Suggested, not sure — check it carefully"**
     (words, not colour alone). Info alert: "Filled in from the document. Check every field marked Suggested, then
     press Save." + "Name on the document: …". The type is suggested only when unambiguous (`dea_registration` → DEA,
     `board_certification`, `insurance` → malpractice insurance, `other`; a `licence` keeps the admin's choice: the
     section's first licence type; pre-selecting from the provider's category is not built yet). A date printed but not
     parsed for sure (`printed`, e.g. 03/04/2028) shows under the field: "Printed on the document: 03/04/2028. Enter
     the date." A `reference_letter` says "This looks like a reference letter. Save it from References › Upload letter
     instead." Confidence is the model's own (uncalibrated): display only, never auto-accept. Then the deterministic checks run once (`POST
     /credential/check` with `holderName`): saves nothing.
   - Unreadable: "Couldn't read this document. Fill in the form; the file is still attached."
   - Gateway down / refused: "Reading documents is not available right now. …"; feature off: "Reading documents is
     off on this server. Fill in the form; the file is saved with it."
3. Fields (shown per KB type): Type, Number ("DEA number" / "NPI number"), Issued by, State or country, Issued on,
   Expires on, Schedules (2, 2N, 3, 3N, 4, 5 toggles, 48 px, ✓ + pressed state), Status, Verified on, Verified how,
   Notes. Dates are calendar dates (`yyyy-MM-dd`), issue / verified dates cannot be after today.
4. **Save** (primary, bottom right). Order: `POST /credential/check` → errors: "Fix this before saving:" with every
   check in plain words, and the field ones also under the field (`aria-invalid`); nothing saved. Warnings ("There is
   already an active record…", "The name on the document doesn't match this person…", "The DEA number's 2nd letter is
   usually the last-name initial…"): shown once, the button becomes **Save anyway** (one more tap only when there is
   a warning). Then `POST /credential` (client uuid, ADR 0014) → `POST /document` (multipart, owner = the credential)
   → `POST /document/{uuid}/extraction` with `accepted: true` **only** when the admin kept at least one suggestion
   unchanged, carrying just the kept fields (+ the holder name). Edited-away suggestions are not stored as accepted.
   Toast "Saved." (or "Saved. The document didn't upload: add it again from Documents.").
   - Refused: "Not saved. {problem}" (several: "Fix the N problems listed at the top, then press Save.") also sits next to
     Save, here and in the application and reference sheets (H12).
   - A suggestion that replaced a value says "Suggested. Was X." with **Undo** for that one field (H14). What the person
     typed while the document was being read is kept, or is the value Undo restores.
5. **Nothing is written before Save.** Cancel / Back with changes → "Discard what you entered?". Edit mode adds
   **Remove this record** (reason required, §6 sheet).

Taps: add a DEA from a scan = Add (1) + Scan document (1) + choose photo/file (1–2, OS) + Save (1) = **4–5** plus checks.

## 5. References

- **Add reference** sheet: Referee name (required), Role and organisation, Email ("Needed to request the reference by
  email.", checked on the phone and the server), Phone, How they know this person, Notes. Save.
- Row: name, "role · relationship · email · phone", chip **Not requested** (neutral) / **Requested** (info) /
  **Received** (success) / **Declined** (warning), "Letter on file", the requested / received date. Manage actions
  beside the row (own 48 px buttons): **Request reference** (only with an email; "Ask again" once requested; without
  an email: "Add an email to request it.") and **Upload letter**.
- **Request reference**: `GET /reference/{uuid}/mailto` (template from the knowledgebase `alerts.json`
  `reference_request`, with the person's, referee's and the admin's names and reply address). The phone rebuilds the
  `mailto:` from `to` / `subject` / `body` (RFC 6068: address kept, subject and body percent-encoded, line breaks
  CRLF) and opens it in the user's own mail app. **The server sends nothing.** No reply address on the account: toast
  "Your account has no email address. Add your own address in the email before you send it."
- Then the sheet **"Did you send it?"** — "We asked your mail app to open an email to …" + **Copy the text** (address,
  subject and message, read back from the same link; clipboard failure shows the text to copy by hand; H15). "Press Yes
  only after you sent it: the reference is then marked as requested today." **Not yet** (saves nothing) / **Yes, I sent
  it** → `POST /reference/{uuid}/requested {sentOn: today}` → "Marked as requested on 24 Dec 2026."
- **Upload letter**: one tap → chooser → the same file checks → `POST /document` (owner = the reference) → `POST
  /reference/{uuid} {status: received, receivedOn: today}` → "Letter saved. Marked as received."
- **They declined** (H25; Manage, only while Requested): confirm sheet "Did {name} decline?" → `POST /reference/{uuid}
  {status: declined}` (dates kept). Then no Ask again; Upload letter stays. Taps: 2.
- Taps: request = 1 (Request) + send in mail app + 1 (Yes) = **2 in the app**; letter = **2** (Upload letter, pick).

## 6. Documents

- List (all owners of this person): title or file name, "PDF · 239 KB · State medical licence · 20 Dec 2026", chip
  "Read by AI, checked by <admin>" when an accepted extraction is stored.
- Tap → sheet: details, "Read by AI. Checked by … on …." The model name is in **History** only.
  - **Image (JPG / PNG):** **View** (primary): the bytes from `GET /document/{uuid}/file` with the session cookie (auth
    only, `no-store`) into a `blob:` URL shown as an `<img>` in the sheet (an image never runs content); the URL is
    revoked when the sheet closes and on sign-out. **Download** (secondary).
  - **PDF:** **Download** is the one primary tap (no in-app View, SEC-1785 closed 2026-12-24): the same auth-only
    endpoint, served `attachment` with `Content-Security-Policy: sandbox`; the phone's own file viewer opens it. Note
    under the details: "PDFs open in your phone’s file viewer after you download them." Tap count: 1.
  - Reason chips on every Remove (H22): Added by mistake · Wrong person · Duplicate · Other (typed text needed). The words
    themselves are saved, so History reads "Reason: Wrong person".
  - **Remove document** (Manage, quiet danger): reason required → `DELETE ?reason=` → "Removed. It stays in the audit
    history."
- Error: "Couldn't open the document. Try again."

## 7. Ordering (TASK-0085, ADR 0022 draft; episodes >= 1.9.1)

**Purpose.** The medical staff office turns a clinician's ordering off (or back on) in one place. Owner rule
(2026-12-24): only an administrator blocks ordering, by **Not credentialed** (provider attribute Ordering Privileges) or
**Deactivated** (core provider retire). An expired licence or DEA registration is an alert only and never changes this.

**Persona.** Staff administrator with View + Manage Credentials (super_admin today; the credentialer persona, TASK-0086,
later). View only: the card and History, no actions.

**Gate.** Shown only when `GET /module/agenticmrsepisodes` answers version >= 1.9.1 (same read as the stop-request check)
and the detail carries an `ordering` block. Older server / no block = no card, no filter, nothing asked.

**Staff detail: Ordering card (first, above the summary and the licences).**
- Heading "Ordering" + state chip (icon + word): **Can order** (success) / **Not credentialed** (critical) /
  **Deactivated** (critical).
- Line: "Reason: {reason} · by {name} · {date}" (when the state is not active or a reason is stored).
- Note: active = "An expired licence or DEA registration shows as an alert only. It doesn't stop ordering."; blocked =
  "{name} can't sign or send orders. Stopping an order still works."
- BUG-0435: role places no orders and the only reason is the server's new-staff one: neutral chip **Not in this role**, "This role
  doesn't place orders.", no **Mark credentialed**; **Deactivate** and **History** stay. Any other reason, or Deactivated: as above.
  The role is `persona` of the detail (episodes >= 1.9.8), else the one known right after adding; null / missing = not known, as above.
- BUG-0460: for a role that places no orders, nothing says that the person can, or can't, order again. Deactivated: "{name} is
  marked as not working here. This role doesn't place orders." (no **Mark credentialed**). Deactivate: "{name} is marked as not
  working here until you reactivate them. Their sign-in is not changed." Reactivate: "{name} is marked as working here again.
  This role doesn't place orders." Toasts: "{name} is deactivated." / "{name} is active again."
- Actions (Manage only, never on the admin's own record: "This is your own record. Another clinic admin must change
  it."): active -> **Mark not credentialed**, **Deactivate**; not credentialed -> **Mark credentialed**, **Deactivate**;
  deactivated -> **Reactivate** (+ **Mark credentialed** when also not credentialed). **History** always (kind `provider`).
- Action sheet (one sheet, one POST from the button, which is named after the action, e.g. **Mark not credentialed**): title "Mark {name} not credentialed?" / "Mark {name} credentialed?" /
  "Deactivate {name}?" / "Reactivate {name}?"; what it does:
  - not credentialed: "{name} can't sign or send orders until you turn this back on. Expired licences don't do this."
  - deactivate: "{name} can't sign or send orders until you reactivate them. They are left out of the cosigner and
    supervisor lists. Their sign-in is not changed. Expired licences don't do this."
  - plus, for both: "Stopping an order still works. Their active orders stay as they are."
  - credentialed: "{name} can sign and send orders again, unless their provider record is deactivated."
  - reactivate: "{name} can order again, unless they are marked not credentialed."
  - Reason chips (required, sent as the reason, max 255): not credentialed = Privileges suspended · Credentialing not
    complete · Under review · Other; credentialed = Privileges approved · Review complete · Set in error · Other;
    deactivate = Left the organisation · On leave · Duplicate record · Other; reactivate = Returned to work · Set in
    error · Other. Other opens "Reason (required)". The button is off until a reason is chosen.
  - Errors in the sheet: `selfChange` "You can't change your own provider record. Ask another clinic admin.";
    `reasonRequired` "Choose or write a reason."; `tooLong` "The reason is too long. Keep it under 255 characters.";
    `notConfigured` "Ordering privileges are not set up on this server yet. Ask your system administrator."; 403 "You
    don't have access to change ordering. Ask your clinic admin."; 404, refused, no answer: plain fallbacks. Something is
    missing on file: "Not saved. The server needs these on file first: {list}." + "Add the licence on this page, then try
    again." (only licence details missing, role places orders) or "Ask your system administrator." "Reload" is never the advice.
- After any save on the page (BUG-0462): the server's answer shows in its list at once; without a usable answer the page
  loads again. The licence facts say "Loading…" until the server has worked them out. Staff list, alerts and histories are emptied.
  - Done toast: "{name} is marked not credentialed. They can't sign or send orders." / "{name} is deactivated. They
    can't sign or send orders." / "{name} can order again." (or why they still can't).
- History sheet (kind `provider`, `GET .../provider/{uuid}/history`): one entry per change, newest first: "Ordering
  changed" / "Deactivated" / "Reactivated", "by {name}", the time, and lines "Ordering: was Credentialed, now Not
  credentialed", "Active: was Yes, now No", "Reason: {reason}". No raw ids or snake_case.

**Home.** On >= 1.9.1 the list is read with `includeInactive=true`; filter chips **Working here** (default; deactivated left
out, as before) / **Deactivated** (deactivated only; empty: "No deactivated staff. Deactivate someone from their page when
they stop working here."). Rows carry an **Ordering off** or **Deactivated** chip before the credential status.
BUG-0388: a typed search on **Active** also lists matching deactivated staff (with the **Deactivated** chip), so
Reactivate is Settings (1) -> Credentialing (1) -> type the name -> row (1) -> Reactivate (1) -> reason chip (1) ->
action button (1) = 6 taps, no Deactivated filter tap.

**Taps.** Turn ordering off: Settings (1) -> Credentialing (1) -> staff row (1) -> Mark not credentialed (1) -> reason
chip (1) -> Mark not credentialed (1) = **6**. Back on / Deactivate / Reactivate: **6**.

**States.** Loading / error / offline = the staff detail's (the card is part of the detail read). Components: kit
`Card`, `Button`, `Sheet`, `Field`, `ChipFilter`; `ChipChoices` (reason chips); `AlertBadge` chips; `HistorySheet`.

## 8. Add staff member (TASK-0088; episodes >= 1.9.3)

**Purpose.** The credentialer or an admin adds a new staff member from the phone: one sheet makes the person, their
provider record and their sign-in (login) in one server transaction, then they add the licence and documents.
**Persona.** View + Manage Credentials (credentialer, super_admin). Nurse, doctor and everyone else: no button (the
server answers 403 anyway). **Gate.** `GET /module/agenticmrsepisodes` version >= 1.9.3, started (same read as the
ordering check) and Manage Credentials. Older server = no button, nothing asked.

**Home.** Floating pill **+ Add staff member** (thumb zone, one per screen). Empty staff list with the button: "No staff
yet. Tap Add staff member to add the first one."

**Sheet "Add staff member"** (kicker Credentialing). Note: "This makes their staff record and their sign-in. They can't
order until you mark them credentialed." For a role that places no orders: "This role doesn't place orders." (H20; read from
the role's `order_policy` in its persona file; unknown = the first line). The sheet stays open while the save is on its way.
- **First name**, **Last name** (required, ≤ 50, no `< > { } [ ] \`), **Staff ID** (required; letters, numbers, space
  `. _ / -`, starts with a letter or number; hint "Employee or provider number, e.g. DR-0042.").
- **Role** chips from `GET /staff-personas` (label = the persona's category: Doctor, Nurse, Mid-level provider,
  Pharmacist, Lab technician, Clerk, Credentialer). Server allow-list; no admin role is ever offered or accepted. Not
  loaded: "The roles didn't load, so you can't add staff yet." + Try again; Save stays off.
- **Username**: prefilled from `GET /provider/username-suggestion` when both names are in (on leaving a name field);
  editable; never overwritten once typed. Hint "They sign in with this. Suggested from the name; you can change it."
  Empty = the server picks the suggestion.
- **Email**, **Phone** (optional), **Date of birth** (optional, 1 Jan 1900 .. today; "Helps catch the same person
  added twice."). Gender is not asked (server default `U`).
- **Add staff member** (primary) = ONE `POST /provider` with a client uuid (ADR 0014) kept for the sheet: a lost answer
  + tap again returns the stored staff member, never a second one. Double tap = one POST. Cancel with entries = the
  discard guard.
- Phone checks first (same rules as the server), each under its field: "Enter the first name." / "Enter the last
  name." / "Enter the staff ID." / "Choose a role." / "Use letters, numbers, spaces and . _ / - only. Start with a letter
  or number." / "3 to 50 lower-case letters, numbers and . _ - , starting with a letter." / "This email address doesn't
  look right." / "Use numbers, spaces, ( ) - and a + at the start." / "Enter a date between 1 Jan 1900 and today."
- Server refusals: `possibleDuplicate` = warning "This person may already be here": "Staff with the same name and date
  of birth. Nothing was added. …", one row per match "name · ID · born 3 Feb 1980 · Working here/Deactivated" that opens that person after the discard
  question (H19; deactivated: "They were deactivated. You may only need to reactivate them."), button **Add
  anyway** (resends the same uuid with `confirmDuplicate: true`). `usernameTaken` = "This username is already taken."
  under Username + one-tap **Use {suggestion}**. `duplicateIdentifier` = "Another staff member already has this ID.
  Check the ID." `roleNotAllowed` = "This role can't be given here. Choose another role." `roleNotAvailable` = "This
  role isn't set up on this server. Ask your system administrator." `notConfigured` = "Adding staff is not set up on
  this server yet. …" `uuidUsed` = new uuid + "Something clashed on the server. Tap Add staff member again." 403 = "You
  don't have access to add staff. …" 401 = the save sign-in sheet + "Sign in again, then tap Add staff member again. It
  is sent once, so they won't be added twice." No answer = "Didn't save. Check the connection and try again."
  `saveFailed` (episodes 1.9.4: core or the database refused the store, nothing stored) = critical alert "The staff
  member wasn't added. Nothing was saved." + "Try again. It is sent once, so they won't be added twice. If it happens
  again, ask your system administrator." and a **Try again** button (same client uuid and the same body, incl.
  `confirmDuplicate` if that was the last send: a store that committed late replays as `created: false`). The
  password-rule variant (the server's fixed text names its password rules) says "This server's password rules refused
  the temporary password it made. Try again. If it happens again, ask your clinic admin to check the password
  settings." The server's text is never shown. The form keeps what was typed.
- A code the phone does not know (e.g. `agenticmrs.error`, BUG-0396) = "The staff member wasn't added. The server didn't
  accept it. Check the details and try again. If it happens again, ask your system administrator."
- After every failed save the alert is scrolled into view and takes the focus (the phone's own checks: the first field to
  fix). Exception: 401, where the sign-in sheet on top keeps the focus.

**One-time sign-in sheet** "{name} is added": "Give them this sign-in in person.", Username, **Temporary password**
(large monospace, one tap selects it), **Copy password** (→ "Copied"; failure: "Couldn't copy. Write it down
instead."), info "They must change it at first sign-in." / "The password is shown only this once. It is not kept on
this phone. If it is lost, ask your clinic admin to reset it.", line "Ordering: Not credentialed. They can't sign
or send orders until you mark them credentialed.", `contactNotStored` warning line. Footer **Done, open their page**.
The password lives only in the screen's React state: never in the URL, router state, storage, SWR cache or a log;
dropped on Done / close (SEC-1861, SEC-1862). While a password is shown, X, a tap outside, swipe, Escape and Back ask
"Close without the password?" (H3); Done closes at once. Replay (`created: false`, no password): "{name} was already added" +
"The temporary password can't be shown again. Ask your clinic admin to reset it."

**Staff detail after adding** (router state `added: true`, nothing else): section **Next: credentials and documents**
first: "{name} can't order yet: ordering stays off (Not credentialed) until you mark them credentialed below." +
**Add credential** (primary; the licence credential sheet with Scan document) + **Upload document** (one pick = one
`POST /document` for the person, no owner; "Document saved."; wrong type / too big refused before upload). The
Ordering card shows **Not credentialed** (a role without orders: **Not in this role**). Outside this flow the Documents section has **Upload document** in its head
(Manage only).

**Taps** (typing excluded; the keyboard's Next moves between fields): Settings › Credentialing (1) → Add staff member
(1) → role chip (1) → Add staff member (1) → Copy password (1, optional) → Done, open their page (1) → Upload document
(1) → pick the licence PDF (1) = **8** (7 without Copy; 10 if the taps into Last name and Staff ID are counted). Budget
**≤ 10**. Licence as a credential instead: Add credential (1) → Scan document (1) → pick (1) → Save (1) = 9 / 10.

**States.** Loading roles = one skeleton row; error = §States; offline = the server fails, "Didn't save. Check the
connection and try again." Components: kit `Sheet`, `Field`, `Button`, `Alert`, `SkeletonList`, `ChipChoices`,
`SectionError`, `Section`, discard guard. Code: `credentialing/add-staff.component.tsx`; tests `src/task-0088.test.tsx`.

## States (every screen)

Loading = skeleton rows; error = what happened + Try again (403 = "Not available for your role.", no retry); empty =
why + the next action; offline = the kit banner; a write without an answer follows "Leaving, lost replies" below; `configured: false` = "Credentialing is not set up on this server yet. Ask your system
administrator." and Save disabled.

## Leaving, lost replies, half-done saves (BUG-0475, 2026-12-26)

- **Every sheet can always be closed** (button, X, outside, swipe, Escape, Back). While it saves, Cancel reads "Close" and closes at once.
  The result then comes as a message with the staff member's name. Not saved, not confirmed or half done stays at the top of the page.
- **One save at a time per record.** Until the answer is there its row says "Still saving. Open it again when the result is shown."; the ordering buttons read "Saving…".
- **Add staff, closed before the answer:** asks "Close before the answer?" (Keep waiting / Close). Closed anyway: "The login {{username}} was created, but its temporary password was not shown and is gone. Ask your clinic admin to reset the password." The password is dropped at once and is in no message.
- **No answer:** the record is read back. There = "Saved."; not there = "Not saved"; no answer to the read = "Not confirmed", and the next tap looks first. A form that was changed since then updates that record. Add staff never makes a second person: a changed form says that the change is not saved.
- **Letter uploaded, not marked as received:** "The letter from {{name}} is uploaded, but not marked as received. Don't upload the letter again." with **Mark as received** (only that step). Also offered after a reload.
- **Empty sections** read "Loading…" while the list is older than the last change; "none" only about a current list.

## Copy rules used

Plain clinical-admin words; dates "15 Jan 2027"; counts "in 22 days" / "today" / "tomorrow" / "yesterday"; every
server check code has its own sentence (`shared.component.tsx issueText`). The server's own text is never shown
(BUG-0396): an unknown code gets the caller's own failure line, or "The server didn't accept this. Check the details and try
again. If it happens again, ask your system administrator."

## Security (tagged, not hardened — build phase)

- `SEC-1610` (P2, PHI-AT-REST), narrowed 2026-12-24 to what the browser cannot control: Download leaves a copy in the
  phone's Downloads outside the app (no wipe on sign-out). In-app copies are bounded: image previews only, revoked on
  close and on sign-out (`forgetCredentialingData`, which also drops the credentialing SWR cache). Decide view-only vs
  download and a managed-device policy before real staff data.
- Server code `fileUnreadable` (multipart could not be read): "The file couldn't be read. Choose it again and try again."
- Server-side tags (storage, malware scan, mailto content, audit) belong to schema / setup / security (TASK-0077).

## Not in this build

Per-person alert email / SMS (no outbound service: ADR 0019), a credentialer / clerk persona, the More › Settings
row badge (the badge is on the Settings screen), server-side `q` search (the roster is small; switch to `?q=` when it
grows past a few hundred).
