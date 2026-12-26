# Copy guide: AgenticMRS

Status: **draft, needs human approval** (TASK-0005) · Owner: humanizer
Applies to every UI string, notification, receipt and AI-worded text in the app. Strings live in the module's
`translations/en.json` (O3 i18n via `react-i18next`). Never hard-code UI text in components.

All names and values in examples are **fictitious**.

---

## 1. Two voices

| | Clinician / staff voice | Patient voice |
|---|---|---|
| Who | Doctor, nurse, front desk, biller, lab tech, admin | Patient, family, carer |
| Goal | Fast, exact, scannable under pressure | Understood the first time, calm, respectful |
| Terms | Standard clinical terms and abbreviations that are in common use (BP, SpO₂, HR, RR, BMI, NKDA, Hb). **We never invent jargon or abbreviations.** | Everyday words. "Blood pressure", not "BP". "Blood test", not "CBC". |
| Reading level | Not measured, but short | **≤ grade 6** (Flesch-Kincaid). Sentences ≤ 15 words. One idea per sentence. |
| Tone | Neutral, factual, no "please" in data labels | Warm, direct, "you" and "we" |
| Blame | Never blame the user | Never blame the patient |
| AI text | Labelled "AI-generated · check before use", and linked to its source records (plan §7.1) | Labelled "Written by a computer. Your care team checked it." Only shown after a clinician has reviewed it. |

Examples:

| Situation | Clinician | Patient |
|---|---|---|
| High BP reading | "BP 168/102 mmHg · High" | "Your blood pressure is higher than it should be. Your nurse will talk with you about it." |
| Waiting for lab | "CBC · Pending · ordered 09:40" | "Your blood test is not back yet. We will tell you when it is ready." |
| Payment due | "Balance due ₹{amount}" | "Please pay ₹{amount}." |

Reading-level check: patient strings get a `"audience": "patient"` key in the translation metadata. A future gate
(`harness/gates/readability.sh`, handoff to orchestrator) runs Flesch-Kincaid on them and fails if the grade is above 6.

---

## 2. Words we use

| Use | Not | Why |
|---|---|---|
| Save | Submit, Commit, OK | Says what happens |
| Sign (note/order) | Finalize, Approve | Clinical meaning is exact |
| Patient | Client, User, Case | Standard |
| Visit | Encounter (in UI) | Plain. "Encounter" is fine in admin/technical screens only. |
| Bill | Invoice (in India UI), Statement | Plain in both markets. US patient statements can say "Bill" too. |
| Work units / units | RVU, CPT | Our knowledgebase term (no CPT licence) |
| Medicines | Drugs (patient), Meds (clinician OK) | Patient voice avoids "drugs" |
| Not recorded | N/A, null, —, blank | Empty is not the same as "none" |
| No known allergies | NKA (patient), blank | "NKDA" is fine in clinician voice |
| Sign out | Log off, Exit | — |
| Send for cosign (TASK-0070) | Submit for approval, Request signature | Names what happens: the order waits for a doctor's cosign; nothing is ordered yet |
| Cosign | Approve, Countersign, Authorize | Standard EHR term for the doctor's signature on another clinician's order |
| Return (with a reason) | Reject, Deny, Decline | The order goes back to the sender to change and send again; it is not a verdict on them |
| Withdraw | Cancel, Delete | The sender takes back an order nobody has cosigned yet; the record stays for audit |
| Awaiting cosign | Pending approval, Queue | The cosigner's list. The sender's list is "Sent for cosign" |
| Supervising doctor (TASK-0071) | Supervisor, Attending, Approver, Preceptor | The doctor recorded on a mid-level's orders and notes. Not asked to approve anything, so never "approve" or "cosign" |

Buttons are verbs that name the result: **"Save vitals"**, **"Confirm payment"**, **"Unlock"**. Never "OK", "Yes", "Submit".
Confirm dialogs repeat the verb: title "Discard these vitals?" with buttons "Discard" / "Keep editing".

---

## 3. Patterns

### 3.1 Errors: what happened, then what to do

Format: **[What happened]. [What to do next].** No codes in the main text. Put the technical detail (error id, HTTP status) in a
collapsed "Details" line for support. Never show stack traces, SQL, or patient data in error detail.

| Type | Clinician / staff example | Patient example |
|---|---|---|
| Validation (inline, under field) | "Enter a value between 25 and 45 °C." (range from concept config) | "Enter a number." |
| Value outside the absolute range (blocked) | "60 °C can't be right. Check the reading and enter it again." | — |
| Save failed (server) | "Vitals not saved. The server did not respond. Your entries are kept. Try again." | — |
| No answer, and the record could not be read back (BUG-0451; never "Not saved") | Word "Not confirmed". A save that can be tapped again: "The server did not answer, so this may already be saved. Your entries are kept. Tap the button again: it checks first and never saves twice." Else: "The server did not answer, so this may already be saved. Check the chart before you do it again." | — |
| The user left before the answer (BUG-0450; toast, or a message at the top of every screen until closed when it is not saved, not confirmed or half done) | Toast "{{name}}: Vitals saved." with "Open". Message "Vitals for {{name}}", word "Not saved" / "Not confirmed" / "Partly saved" / "Still saving", what was entered, and "Open the form" or "Check the list" | — |
| Left button of a sheet while it saves (BUG-0475) | "Don't wait" (it closes the sheet; the result is told when it comes) | — |
| Same record saved again while the first try has no answer (BUG-0475, toast) | "{{what}}: the first try has no answer yet, so nothing was sent again. Wait for its result." | — |
| Allergies not recorded, while other lists are being updated (BUG-0512) | "Allergies not recorded" stays: only an allergy write can change it | — |
| A list or number that did not load (BUG-0529) | "didn't load" and "–". Never "none", "0" or "of 0" | — |
| Empty list or 0 while a list on the screen is older than a save (BUG-0496) | "Loading…", then "This page is not up to date." when the reload failed. Never "none", "0" or "book one below" | — |
| Message to a colleague without an answer (BUG-0475; never "Not sent") | "Not confirmed. There was no answer, so your message may already be sent. Your text is kept. Tap Send again: it checks first and never sends it twice." | — |
| Sender not in the first 100 staff | "Loading name…", then the name; "Name didn't load" when the read failed; "Unknown sender" only when the whole staff list was searched | — |
| Retry found the first save (TASK-0052, toast) | "Saved. It reached the server the first time." | — |
| Retry found the first save, form edited since (toast, warning; the saved record opens) | "The first version was saved. Your later changes were not saved. Check it and add the changes if needed." | — |
| Retry found the first save, made by ANOTHER user before "Sign in again" (BUG-0150; notes; toast, info, 8 s; the session's provider / location are not "edits") | "Saved. It reached the server the first time. It is saved under {{name}}, who was signed in then." (name unknown: "… saved under the user who was signed in then."). Edited since: "The first version was saved under {{name}}, who was signed in then. Your later changes were not saved. Check it and add the changes if needed." (warning) | — |
| Save could not be confirmed (TASK-0052 conflict; nothing resent) | "Not saved. The server could not confirm this save, so it was not sent again. Check the chart, then tap Save to try once more." | — |
| Registration retry found the first save (BUG-0099, toast; the ID stays in view) | "Saved. It reached the server the first time. ID 1000EUU" | — |
| Send for cosign retry found the first send (VERIFY28, toast) | "Sent to {{name}}. It reached the server the first time. Nothing is ordered until they cosign." | — |
| Save check needs a new sign-in (TASK-0052, read-back 401; sheet over the form, entries kept, same record id on the next Save) | Title "Sign in again to save". Body "Your sign-in ended, so the app could not check whether your last save reached the server. Sign in, then tap Save again. Your entries are kept." Buttons "Not now" / "Sign in". After: "Signed in. Tap Save again. It is sent once, so it will not be saved twice." | — |
| Sign-in ended while the app is open (BUG-0103; any read or write got 401; sheet over the current screen, nothing navigates; not over the sign-in page; after "Not now" failing reads stay quiet 2 min, a save still asks) | Title "Sign in again". Body "Your sign-in ended. Sign in to carry on. What you entered is kept." Buttons "Not now" / "Sign in". After: "Signed in. You can carry on." (the screen's reads load again) | — |
| Upload refused because the sign-in ended (BUG-0385; a file POST got 401, so it is known NOT stored and the picked file is not kept; reopens during "Not now" quiet time; a save's sheet still wins) | Title "Sign in again to upload". Body "Your sign-in ended, so the file wasn't uploaded. Sign in, then pick the file again." (revoked session: "You were signed out, so the file wasn't uploaded. Sign in, then pick the file again."). Toast: same body text. After: "Signed in. Pick the file again to upload it." Record saved but its file got 401: "Saved. The document didn't upload because your sign-in ended. Sign in, then add it again from Documents." AI read of a picked file (file still attached): the plain "Sign in again" sheet | — |
| Add staff member: the one-time sign-in (TASK-0088; shown once, never stored) | Title "{name} is added". "Give them this sign-in in person." Username / Temporary password, "Copy password" → "Copied". "They must change it at first sign-in." "The password is shown only this once. It is not kept on this phone. If it is lost, ask your clinic admin to reset it." Possible duplicate: "This person may already be here" … "Nothing was added." + "Add anyway". Username taken: "This username is already taken." + "Use {suggestion}". Sign-in ended: "Sign in again, then tap Add staff member again. It is sent once, so they won't be added twice." Store refused (`saveFailed`, 1.9.4): "The staff member wasn't added. Nothing was saved." + "Try again. It is sent once, so they won't be added twice. If it happens again, ask your system administrator." + "Try again"; password-rule variant: "This server's password rules refused the temporary password it made. Try again. If it happens again, ask your clinic admin to check the password settings." | — |
| Server refused with a code the phone does not know (BUG-0396; never the server's text) | "The server didn't accept this. Check the details and try again. If it happens again, ask your clinic admin." Add staff member: "The staff member wasn't added. The server didn't accept it. …" | — |
| Dose typed as the strength (BUG-0397; notice, never blocks; draft rule) | "500 tablets per dose?" "This medicine is 500 mg per tablet. Check the dose and unit." Buttons "Change to 1 Tablet" / "Change to 500 Milligram". After: "Dose changed to 1 Tablet. Check the quantity to dispense too." On Order for cosign: the medicine first, no buttons: "Amoxicillin 500mg: 500 tablets per dose?" | — |
| Who wrote a note (BUG-0400) | The author's name alone. Author not determined: "Recorded by {name}" (who saved it), never another person's name. Supervisor on its own line: "Supervising doctor: {name}" | "Signed by" for the supervisor |
| Voice / dictation words not usable (BUG-0395; gateway `refused: true`; nothing goes in the box) | Assistant: "The words weren't clear enough to use. Nothing was added. Tap the mic to try again, or type." Note: "The words weren't clear enough to use. Nothing was added. Try again, or type." Never "Didn't catch any words" here (that is for silence only). | — |
| Voice / dictation words need a check (BUG-0395; `check: true`; the words are in the box) | Assistant: "Check numbers and drug names, then tap Send." Unclear: "Some words were unclear. Check numbers and drug names, then tap Send." Unverified engine: "Speech-to-text could not be checked. Read every word, number and drug name, then tap Send." Note: the same words ending "… before you save." | — |
| First sign-in with a temporary password (TASK-0088; full screen, no skip) | Title "Set a new password". "You signed in with a temporary password. Choose your own password to carry on." Fields "Temporary password", "New password", "Type the new password again". Wrong temporary: "The temporary password is wrong. Enter it again, exactly as you were given it." Rule refused: "Password not changed. Use at least {n} characters." (mixed case / number / letter / stronger / server rule likewise). No answer: "Can't reach the server, so the password was not changed. Check the Wi-Fi or mobile data, then try again." Done (toast): "Password changed. Use it next time you sign in." | — |
| Work location after "Sign in again" (BUG-0121/0130; same user: the earlier location is put back silently, nothing shown; another user, or the server refuses it: a location step in the same sheet) | Title "Where are you working?". Body "Signed in. Choose where you are working. Before, it was {{name}}." (no earlier name: "Signed in. Choose where you are working."). Button "Not now" -> warning toast "Signed in, but no work location was chosen. Check it on More before you save." | — |
| App opened with no sign-in at all (BUG-0122: new phone, or the session ended before the app opened) | No sheet: the normal sign-in page (username, password, "Where are you working?"), then back to the page that was opened (`returnToUrl`) | — |
| Leaving a sheet with entries (TASK-0051 / TASK-0052; X, scrim, drag-down, Escape, system Back, Cancel) | Title "Discard what you entered?" Body "What you entered is not saved." Buttons "Keep editing" / "Discard" | — |
| Session expired | "You were signed out for safety. Unlock to continue. Nothing you entered is lost." | "You were signed out. Sign in again to continue." |
| Payment failed | "UPI payment not received. Ask the patient to check their UPI app, then tap Check again." | "We did not get your payment. Please check your UPI app." |
| Permission | "You don't have access to billing. Ask your clinic admin if you need it." | — |
| Upload refused: too large (BUG-0211; gateway 413 or the attachments size check) | "Not uploaded. The file is too large. Take the photo again, or split the PDF into smaller files." | — |
| Upload refused: file unreadable / wrong type (BUG-0211) | "Not uploaded. The file could not be read. Save it again as a JPG, PNG or PDF, then try again." | — |
| Biometric failed | "Fingerprint not recognised. Try again or use your password." | — |

Error UI: inline field errors use Carbon `TextInput`/`NumberInput` `invalid` + `invalidText`. Errors affecting the whole screen use a block `Alert` (`patterns/alerts.md`; critical for safety or money, warning otherwise) at the top of the content (not a toast, because it must stay visible). On stock O3 screens Carbon `InlineNotification` is re-skinned to the same pattern. Focus moves to the first error.

### 3.2 Empty states: why it is empty, then the next action

Format: **[What is empty and why]. [Action button]**. Uses O3 `EmptyState` from `esm-patient-common-lib` where it exists.

| Where | Text | Action |
|---|---|---|
| Today's list, no patients | "No patients in your list today." | "Search all patients" |
| Search, no match | "No patient matches ‘Asha Exmple’. Check the spelling, or search by ID or phone." | "Register new patient" (if permitted) |
| Vitals never recorded | "No vitals recorded for this patient yet." | "Record vitals" |
| Medicines | "No active medicines." (recorded as none) vs "Medicines not recorded." | "Add medicine" (if permitted) |
| Bill with no items | "Nothing to bill yet. Items appear when the visit has a work-unit code." | "Add item" |

**"None" and "not recorded" are different safety facts. Never show both as a blank space.**

### 3.3 Loading

| Wait | Pattern |
|---|---|
| < 300 ms | Nothing (avoid flicker) |
| 300 ms to 3 s | Carbon skeletons (`SkeletonText`, `SkeletonPlaceholder`) shaped like the content |
| > 3 s | Add text: "Still loading…" |
| > 10 s | "This is taking longer than usual." + "Try again" + (if cached data exists) "Show saved copy" |
| Action in progress | The button shows `InlineLoading` with a verb ("Saving…", "Checking payment…") and is disabled. This stops double taps on money and chart writes. |

Safety info (allergies, critical results) loads **first** and on its own, so a slow medicines call never hides allergies.

### 3.4 Offline

Uses O3 connectivity state (`useConnectivity()` from `@openmrs/esm-framework`).

| Situation | Text (banner under the top bar, `$support-info`, icon `WifiOff` + words) |
|---|---|
| Went offline | "Offline. You can keep working. We'll sync when you're back online." |
| Showing cached data | "Offline · showing data saved at 09:42. It may be out of date." |
| Action needs network | "Payments need a connection. Connect and try again." (button disabled, reason shown next to it, not only greyed out) |
| Queued write | Row tag: "Waiting to sync" (icon `CloudUpload`) |
| Sync conflict | "Someone else changed these vitals while you were offline. Choose which to keep." |
| Back online | Toast: "Back online. 3 items synced." |

### 3.5 Success

Use a short toast (`showSnackbar`, 4 s, also announced through `aria-live="polite"`): "Vitals saved." / "Payment of ₹{amount} received."
Money and chart writes **also** change the screen state (receipt shown, values in the list), so the toast is never the only proof.
Pattern: **[Thing] [past-tense verb].** ("Diagnosis saved.", "2 diagnoses saved.", "Medicine stopped.", "Immunization saved.").
When a Try again finds that the first try had already reached the server (TASK-0052), every such toast is replaced by the
§3.1 retry line "Saved. It reached the server the first time." (or the "first version" warning), never the plain success
text, so the user knows the earlier tap counted (VERIFY14: Add diagnoses and Stop medicine fixed 2026-12-17).

### 3.6 Critical and safety messages

- Persistent and static. No auto-dismiss, no animation.
- Format: **[Value + unit] · [Status word]**, then the action if one is needed. Example: "K⁺ 6.9 mmol/L · Critical high · 08:15 today".
- Thresholds are deterministic (concept ranges). AI may only reword them and must never create or hide a flag (plan §7.1).

### 3.7 Permission denied

"You don't have access to {area}. Ask your clinic admin if you need it." Hide actions the user can never do. Show (disabled, with
the reason) actions they could do in another state (e.g. "Sign" disabled until required fields are filled, with the reason shown).

TASK-0057: "can never do" is decided by ONE map, `src/frontend/esm-agenticmrs-ui/src/shell/button-privileges.ts` (button id →
server privileges its write needs), read from the session's privileges, on top of the persona button matrix. A read the role
may not do shows "Not available for your role." in place of the content (no Try again). A save refused with 403 (or FHIR
"Privileges required") keeps the typed entries and shows the "You don't have access to …" line; a 401 is an ended sign-in,
never "ask your admin".

**Who to ask (TASK-0089 H24): two names, no others.**
- **clinic admin** (the `Organizational: System Administrator` role, persona `super_admin`): access, lost passwords, ordering
  turned off, staff and provider details, queues, locations, wards, order sets, tests, metrics, prices.
- **system administrator**: only server or installation set-up a clinic admin can't do: a module or feature not installed,
  knowledgebase or served settings, the AI engine, an error the phone doesn't know.
- Never "system admin", "your admin", "an administrator", "billing admin" or "medical staff office". `src/task-0089-admin-name.test.ts`
  A save refused in Credentialing, papers missing on file, or a locked password: **clinic admin**. The test
  checks every sentence; a new "system administrator" sentence needs its key in that list.
- When the actor may be the clinic admin or a credentialer, say **"Your clinic …"** ("Your clinic marked you not credentialed for ordering.").

### 3.8 Cosign (TASK-0070, docs/design/screens/cosign.md)

- Say that nothing is ordered yet, every time it matters: review hint "Send for cosign holds these orders until the doctor
  cosigns. Nothing reaches the lab, the pharmacy or the order list before that."; lists "Not active yet. Nothing goes to
  the lab or pharmacy until a doctor cosigns."; a returned order "… was returned to you. It was not placed."
- The cosigner box: label "Cosigning doctor", placeholder "Type a last name", hint "Type 2 or more letters of the last
  name. Only people who can cosign are listed.", empty "No one found who can cosign. Check the spelling, or ask your
  clinic admin who can cosign orders.", offline "Offline. Connect to find a cosigning doctor.", error "The search didn't
  work. Check your connection and try again." The pre-filled person says why: "Doctor on this visit" / "The doctor you
  chose last time". A Send tap with nobody chosen: "Choose who cosigns."
- Server refusals on Send (ineligible cosigner, yourself) show the server's own words: "Not sent. The server said: {its
  message}". The module writes those messages for people; never paraphrase them into something vaguer.
- Toasts: "Sent to {name} for cosign. Nothing is ordered until they cosign." / "{n} orders cosigned. They are active now,
  under your name." / "Returned to {name} with your reason." / "Withdrawn. The orders were not placed." / a repeat cosign:
  "Already cosigned. Nothing new was placed." (the §3.5 retry lines apply to Send for cosign: it carries a client uuid).
- Return needs a reason ("Reason (required)", example "Dose too high for the weight."); Withdraw's reason is optional.
- Buttons follow §2: "Send for cosign" / "Send 2 orders for cosign", "Cosign" / "Cosign 2 orders", "Edit and cosign",
  "Return to {name}…", "Withdraw", "Edit and resend". Never "Approve", "Reject" or "Submit".
- TASK-0071 (module 1.5.0): a revised line's server detail ends in "· replaces …". Say it once, on its own line:
  "Replaces {drug} {order number} ({dose · route · frequency})". The "Replaces the current order" badge is only for an
  older server that sends no such text.
- TASK-0079 Request stop (nurse): say the order keeps running until cosign, every time: sheet "The order stays active
  until the doctor cosigns. Nothing changes before that."; row "Stop requested · waiting for {name}"; toast "Stop request
  sent to {name}. The order stays active until they cosign." Reasons are plain chips: "Patient refused", "Side effect",
  "No longer needed", "Ordered twice", "Other" (then "Reason (required)"). The cosigner sees "Stop {order}", "Reason: …",
  "Stops {order} ({dose …})"; Cosign toast "Cosigned. The order is stopped now, under your name."; Return hint "The order
  stays active. {name} sees your reason." Never "Discontinue request" or "Cancel order" on the phone.

### 3.9 Supervising doctor (TASK-0071, docs/design/screens/supervisor.md)

- Sign-in step title: "Who is supervising you today?" Why line: "Your orders and notes are saved with your supervising
  doctor’s name. They are not asked to approve them." (never "approve", "cosign" or "sign off" for the supervisor).
- The box reuses the cosigner wording (§3.8) with its own nouns: label "Supervising doctor", placeholder "Type a last
  name", hint "Type 2 or more letters of the last name. Only doctors who can supervise you are listed.", list "Doctors who
  can supervise you", empty "No doctor found who can supervise you. Check the spelling, or ask your clinic admin.", offline
  "Offline. Connect to find a supervising doctor.", count "{n} doctors found. Use the up and down arrows to choose."
- Buttons: "Keep Dr {family name}" (the saved doctor, no write), "Continue with Dr {family name}" (a new choice, one
  save), "Not now" (only when none is saved), "Save supervising doctor" (sheet), "Choose supervising doctor" (the gate).
  "Dr" only for a row the server labels Doctor; an admin who may supervise is named in full.
- Not now says what it costs: "Without one you cannot sign orders or save notes. You can choose later on More."
- The gate (Sign order, Cosign, Save note, Save referral off): title "Choose your supervising doctor first", body "As a
  mid-level provider, your orders and notes are saved with a supervising doctor’s name."; the note under the disabled
  button "Choose your supervising doctor first." A saved doctor who no longer qualifies: "The doctor you chose last time can
  no longer supervise." + "Choose another supervising doctor."
- Server not set up (no "Supervising provider" encounter role): "Supervising doctors are not set up on this server yet."
  + "Your orders and notes cannot be saved until they are. Ask your clinic admin." No picker button (choosing cannot help).
- Refusals show the server's own words (§3.8 rule): "Order not signed. The server refused it: {message}", "Note not
  saved. The server said: {message}" + "Your text is kept.", a mid-level cosign "Not done. The server said: {message}",
  a refused choice (not eligible, yourself) as the alert under the box. The module writes them for people.
- Toast after a change: "Supervising doctor: {name}. Your orders and notes record them."
- TASK-0083 "Signed under my supervision" (doctor, read only): title "Signed under my supervision"; More row hint "Orders
  and notes mid-levels signed with you as supervisor."; hint "Orders and notes that mid-levels signed with you as their
  supervising doctor, newest first. Read only: tap one to open the chart."; period chips "7 days / 30 days / 90 days"
  (group "How far back"); row "{orders} · Signed by {mid-level}" with "Stop / Change / Renew {order}" for non-new lines and
  "+{n} more" after two; a note row shows its type ("Visit Note"). Empty "No orders or notes signed under your supervision
  in the last {n} days." + "Show the last {next} days"; not set up "Supervising doctors are not set up on this server yet,
  so nothing is listed here. Ask your clinic admin."; error "The list didn't load. Try again."; offline "Offline. Connect
  to see what was signed under your supervision." / with rows "Offline. Showing what loaded last. It updates when you are
  back online."; older server "This list isn't on this server yet. Ask your clinic admin." Never "approve" or "review".

### 3.10 Consults (TASK-0072, docs/design/screens/consults.md)

- Nouns: "consult", "Consults for me" (the consultant's list), "My consult requests" (the requester's), "service" (a team
  such as "Clinical pharmacy"), "colleague" (a named person). Never "ticket", "referral order" or "e-consult".
- Buttons: "Request a consult" / "Request" (summary head), "Send consult request", "Accept", "Write answer", "Save and
  answer" (the note composer), "Decline…" / "Decline", "Close consult", "Withdraw…" / "Withdraw", "Mark answered with your
  note", "Read the consult note". Never "Approve", "Reject" or "Submit".
- The colleague box reuses the cosigner wording (§3.8) with its own nouns: label "Colleague", hint "Type 2 or more letters
  of the last name. Only people who can answer consults are listed.", empty "No one found who can answer consults. Check
  the spelling, or ask a service instead.", offline "Offline. Connect to find a colleague."
- The question field says what a good question looks like: "What do you want answered? For example: Safe to start
  warfarin with her current medicines?" Missing: "Write the question you want answered (at least 3 letters)." / "Choose a
  service." / "Choose a colleague."
- Urgency words come from the knowledgebase ("Routine", "Urgent (today)", "Emergency (now)"); always icon + word.
- Toasts: "Consult request sent to {target}." / "Accepted. {name} can see that you are on it." / "Declined. {name} sees
  your reason." / "Note saved. Consult answered and closed. {name} can read it." / "Consult closed." / "Consult withdrawn."
- The answer is a note: say so before the tap ("Write answer opens a visit note for this patient. Saving the note answers
  and closes the consult.") and when it half-worked ("Note saved. The consult was not marked answered yet: open it and tap
  Mark answered."). Never suggest the note was lost.
- Decline needs a reason ("Reason (required)", example "Not my area. Please ask cardiology."); Withdraw's is optional.
- Refusals show the server's own words (§3.8 rule): "Not sent. The server said: {message}", "Not done. The server said:
  {message}" (e.g. another member already accepted it, the patient record is voided).
- The requester's news: "{target} answered your consult for {patient}." + "Read the answer"; "{target} declined your
  consult for {patient}." + "Reason: …" + "See why".

### 3.11 Mark order done (TASK-0073, docs/design/screens/order-complete.md)

- Button: "Mark done" (never "Complete", "Close", "Fulfil" or "Resolve": "Complete" reads like the order itself is
  over, and the doctor still owns stopping it). Accessible name "Mark {order} done".
- After: "Done by {name} · {time}" under the row; the badge says "Completed". Toast "Marked done. Saved with your name and
  the time." + **Undo**; after Undo "Undone. {order} is not marked done."
- Undo failed: "Couldn't undo, so the order is still marked done. Check the connection and try again from the order."
- No answer: "Not confirmed. The server did not answer. Tap Try again. It checks first, so it will not be recorded
  twice." Refused: "Not marked done. This order may have been stopped or changed. The list was reloaded: check the
  order." Offline: "Offline. Connect to mark this done." No role: "Not available for your role." (§3.7).
- The stored comment is plain English on purpose ("Done by Asha Rao · 2026-12-19T10:42:00.000Z"), so desktop O3 shows it
  as is; the phone formats the time.

### 3.12 Medicine doses (TASK-0074 / TASK-0075, docs/design/screens/mar.md)

- Outcomes are **Given / Not given / Held**. Never "Administered", "Done", "Complete" or "MAR" on screen; the segment
  is "Due", the screen section "Medicines due". Say "dose", "due", "overdue", "as needed", "one-time / STAT".
- Row buttons: "Given" · "Not given" ("Give" on as-needed rows). Accessible names carry the drug: "Given: Paracetamol
  500 mg". Save: "Save: given" / "Save: not given" / "Save: held"; spoken "Save: {drug} given to {name}" (+ "with allergy
  warning").
- The line above Save names the first missing thing, as a short instruction: "Add the late reason.", "Add why you are
  giving it.", "Check the label first (high-alert medicine).", "Choose why it was not given."
- Allergy soft stop: "Allergy: {allergen, reaction, severity}. {drug} matches this allergy." then "Why are you giving it?"
  with exactly "Received before without reaction" · "Will monitor" · "Other" ("Say why (required)").
- Label check: "Check the label" (high alert) / "Check the label (optional)"; hint "Photo of the medicine label.
  Wristband too if it fits."; "Reading the label…"; "Label shows" + the fields; "The server compares the label with the
  order when you save. Still check the patient and dose yourself." Dev engine: "Read by the dev cloud engine ({model}).
  Synthetic labels only." Mismatch: the server's words + "Retake photo" · "I checked, it's correct" · "Don't give".
  Unreadable: "Couldn't read the label. Try again with less glare, or skip." Not working: "The label check isn't working
  right now. Check the label yourself." Gateway refused the dose context: "Couldn't check the label. Try again."
  Photo for another dose: "This label photo was for another dose. Take a new photo for this one." Not counted after
  save: "Label check: not done. The photo was taken for another dose or patient, so it was not counted." Old photo: "The label photo is more than 5 minutes old. Retake it, or add why it
  was not checked." Always under the step: "A label photo shows the package, not what is in the syringe. It is not a
  barcode check." The AI is never said to "confirm", "approve" or "verify" anything.
- Saved: "Recorded: {drug} given at {time}." (+ "Label matches the order." when the server says so) / "Recorded: {drug}
  not given ({reason})." + **Undo** (10 min). Undone: "Undone. {drug} at {time} is back on the due list." Undo failed:
  "Couldn't undo, so the record is still saved. Use Entered in error from the dose history."
- Server refusals are shown in the server's own words (they already say what to do: "Not recorded. This dose was
  already given at 08:05 by Ravi P. Check with them before giving anything."). Never offer "save anyway".
- No answer: "Not confirmed. The server did not answer. Tap Try again. It is sent once, so it will not be recorded
  twice." Offline: "Offline. Connect to record this dose." and on the list "Offline. You can see the last list from
  {time}, but you can't record doses." + "If you give a dose now, write the time on paper and record it here when you
  are back online."
- Entered in error: "Entered in error?" · "The record stays in the history, marked as entered in error. To correct it,
  record the dose again." · for a Given record "Was the dose actually given?" (Yes / No / Not sure). The stored reason is
  plain English ("Entered in error: Wrong patient. Dose actually given: no.") so desktop O3 shows it as is.

---

## 4. Numbers, units, currency

### 4.1 Clinical numbers
- Always value + **space** + unit: "37.2 °C", "120/80 mmHg", "72 bpm", "98 %", "64.5 kg", "1.62 m", "BMI 24.6".
  No exceptions, including "%" ("98 %"). This keeps rows consistent.
- Units come from the concept definition (CIEL / concept numeric `units`). **Never type units in copy.**
- Decimal places follow the concept's `allowDecimal` / precision. Never show more precision than was measured.
- Leading zero always ("0.5 mg"), no trailing zero ("5 mg" not "5.0 mg"). This follows the ISMP error-prone abbreviations guidance.
- Ranges: "4.0–11.0 ×10³/µL" (en dash, no spaces).
- Screen readers: units read in full via `aria-label` ("37.2 degrees Celsius").

### 4.2 Money
- **Currency, symbol, rate and decimals are read from knowledgebase-generated config**, never hard-coded:
  `agenticmrs.billing.currency` (ISO code, e.g. `INR`/`USD`), `agenticmrs.billing.currencySymbol`, `agenticmrs.billing.unitRate`
  (from `knowledgebase/billing/unit-rates.json` → `jsonkeyvalues`), and `@openmrs/esm-billing-app` `defaultCurrency`.
- Format with `Intl.NumberFormat(locale, { style: 'currency', currency: <config code>, minimumFractionDigits: <config decimals> })`.
  - India locale `en-IN` groups in lakh/crore: `₹1,25,000.00`.
  - US locale `en-US`: `$1,250.00`.
- Locale controls the **grouping**. Config controls the **currency**. Never infer currency from the device locale.
- Amounts are always shown in full, never abbreviated ("₹1.2L", "$1.2k" are not allowed on bills).
- Totals are bold (`$heading-compact-02`). Negative amounts (refunds, credits) show a minus sign **and** the word "Refund"/"Credit".
- In this guide and in specs, money examples use placeholders: `{sym}{amount}`, `{rate}`, so nobody copies a price.

### 4.3 Work units
- Staff voice: "2 units × {sym}{rate} = {sym}{amount}". Use "unit" / "units" with the correct plural. Never "u" on screen.

### 4.4 Counts (BUG-0084)
- Any string with a number and a noun uses i18next plural keys: `key_one` / `key_other` in `translations/en.json`, called
  as `t('key', '<other text>', { defaultValue_one: '<one text>', count })`. Never "1 units", "1 results", "(s)".
- `count` must be a number. When the number is not known yet (a dash on screen), pass the dash as `n` for the text and
  `count: NaN`, which picks the plural form.
- Patient voice: show the item and its amount. Units are shown as a secondary line ("2 units") if the clinic turns it on (open question, see checkout spec).

---

## 5. Dates, times, ages

| Item | Format | Example | Why |
|---|---|---|---|
| Date (all UI) | `D MMM YYYY` | 3 Dec 2026 | Unambiguous in both India (DD/MM) and US (MM/DD). **Never 03/12/2026.** |
| Date, this year, lists | `D MMM` | 3 Dec | Short |
| Relative (≤ 2 days) | "Today 09:40", "Yesterday 18:05" | — | Fast scanning |
| Time | Device locale: 24 h (`09:40`, `18:05`) or 12 h (`9:40 AM`). Default India and US clinics: **follow device setting**. Clinical timestamps always include the time. | — | Open question for 24 h forced in clinical lists |
| Date of birth | `D MMM YYYY` + age | 14 Feb 1991 (35 y) | Two identifiers |
| Age | < 1 month: "12 d"; < 2 years: "8 mo"; else "35 y". Patient voice: "35 years old". | — | Paediatric precision |
| Estimated DOB | Prefix "~" and tooltip "Estimated" | ~1960 (66 y) | Common in India registration |

Use the O3 framework date helpers (`formatDate`, `formatDatetime`, `age`) with the formats above configured, so that
the whole app is consistent.

---

## 6. India and US conventions

| Topic | India | US |
|---|---|---|
| Names | Single names are common, and family name may be empty. Display `given + family` if present. Never show "Unknown" for a missing family name. | Given + family. Display "Family, Given" only in sortable lists. |
| Phone | `+91 00000 0XXXX` style, masked to the last 4 in lists (`•••• 4321`) | `(555) 010-01xx` style, masked the same way |
| National ID | **Aadhaar is never displayed in full**. Last 4 only, masked (`XXXX XXXX 1234`), following UIDAI masking guidance. ABHA number may be shown. | **SSN is never displayed** (do not collect unless billing needs it). |
| Language | UI in English first. Patient text must be translatable: no text inside images, room for 30–40% longer strings, Noto fonts for Indic scripts. | English and Spanish patient text (later) |
| Payment words | "UPI", "Cash", "Card", "Insurance" (or "TPA" in staff voice), "Bitcoin" | "Card", "Cash", "Insurance", "Bitcoin" |
| Payment modes list | Read from config (`paymentmodes` ← `knowledgebase/billing/payment-modes.json`). Show only `active: true` modes, in the KB order. | Same |
| Temperature | °C | °F is common. Unit comes from concept config, so a market-level choice is an **open question** (it touches clinical data). |
| Weight / height | kg, cm | kg/cm stored. lb/in display is an **open question**. |
| Glucose | mg/dL | mg/dL |
| Creatinine | KB currently µmol/L. Many Indian labs report mg/dL. Show the unit the concept defines. | mg/dL common |

---

## 7. Accessibility in copy

- Every input has a visible label (`labelText`). Placeholder text is only an example ("e.g. 120").
- Link and button text makes sense on its own ("View all 4 allergies", not "More").
- Status words exist as text, not only as colour or icon (tokens §1.3).
- Live regions: toasts are `polite`. Blocking errors and critical results are `assertive` only when they first appear.
- No ALL CAPS sentences (screen readers spell some of them, and they are harder to read). Carbon labels are sentence case.
- A refused tap is explained next to the button that was tapped, starting with what did not happen ("Not cosigned.", "Order not signed."). Never show a server code.

## 8. Placeholder and fictitious data in specs

Use only obviously fake data: names like "Asha Example", "Ravi Sample", "Jane Testpatient". IDs like `TEST-000123`. Phones from `555-01xx` or `+91 00000 0XXXX`.
Emails only `@example.com`. No real-looking SSNs or Aadhaar numbers. Prices only as `{sym}{amount}` placeholders.
