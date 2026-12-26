<!--
This Source Code Form is subject to the terms of the Mozilla Public License,
v. 2.0. If a copy of the MPL was not distributed with this file, You can
obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
under the terms of the Healthcare Disclaimer in the LICENSE file.
Copyright (C) AgenticMRS contributors.
-->
# Medicines due: record a dose (TASK-0074 / TASK-0075, `medicine.administer`, ADR 0018)

Built from the approved proposal `docs/design/proposals/mar.md` (§4, §5.5), with the owner decisions of 2026-12-19 and
the signed-token change of SEC-REVIEW-2026-12-20b. Backend: episodes module 1.7.x (`GET /agenticmrs/mar`, the MAR guard
on `POST /encounter`); AI: ai-gateway `med-label.v1`. Smoother design system (ADR 0004), 48 px targets (ADR 0008),
duplicate-safe saves (ADR 0014), copy guide §3.12. Never "MAR" on screen.

Code: `chart/medicines-due.component.tsx` (Due panel, safety strip, confirm sheet, Check the label, dose history,
Entered in error), `resources/mar.resource.ts` (contract, groups, body, save, void), `resources/med-label.resource.ts`
(gateway), `utils/image.ts` (`prepareLabelPhoto`, `stripJpegMetadata`), `components/mar-lists.component.tsx` (ward chip,
Tasks rows), wired into `chart/medicines.component.tsx`, `screens/ward.component.tsx`, `screens/tasks.component.tsx`.
Tests: `src/task-0074.test.tsx` (29), `src/task-0074-tap-budgets.test.tsx` (8: the tap counts below, tap by tap).

## Who sees what

| Persona | `medicine.administer` | Sees |
|---|---|---|
| nurse, doctor, mid-level, admin | 1 (owner 2026-12-19) | Due segment (default), Given / Not given / Give, Undo, Entered in error (privilege rules below), ward chip, Tasks rows |
| pharmacist, lab tech, clerk | 0 | Due segment read-only once the module answers (needs Get Orders + Get Observations); no buttons |

The button also needs the session privileges `AgenticMRS: Administer Medications`, `Add Encounters`, `Add Observations`,
`Get Visits`, `Get Concepts`, `Get Observations`, `Get Orders`, `Get Allergies` (`shell/button-privileges.ts`,
write path `MAR_ADMINISTER`). **No role holds Administer Medications yet** (setup handoff), so recording is hidden live
until roles are updated. Hidden entirely: `GET /agenticmrs/mar` answers 404 (module older than 1.7.0; remembered for the
tab session, one request). `configured: false`: the list may show, recording is hidden ("Recording doses is not set up
on this server yet. Ask your system administrator.").

Undo / Entered in error (a void) are shown on the phone when the session holds `Edit Encounters`, `Edit Observations`,
`Get Admission Locations`, `Get Beds` (core void + bedmanagement handler) and either `Administer Medications` (own
record, within 24 h) or `Correct Medication Administration` (anyone's, any age). Unknown privileges = shown; the server
decides (403 → "You can't mark this record…").

## Screen A: Chart › Medicines › Due

Segmented control under the patient header: **Due** · All medicines. Due is the first view for a recorder and for
`?view=due` (ward, Tasks); the user's choice sticks while the screen is open. All medicines is the earlier screen.

Way in from the chart summary (BUG-0340): a **Medicines due** row right above Active medicines, one tap to
`?view=due`. Shown only with `medicine.administer` (switch + privileges) and `mar.read`; never on a deceased patient;
gone on a 404 module. Second line: "3 due · 1 overdue · 1 one-time · 1 no set times" / "No doses due now." only from
a list that loaded, is configured and is at most 2 minutes old (SEC-REVIEW-2026-12-22 S1); otherwise "Checking doses…"
(first load, or an older list) / "Doses due didn't load. Tap to open." (also a failed refresh) / "Offline. Can't check
doses due." / "Can't show doses due. Not set up yet." (`configured: false`; the Due screen then says "Doses due can't be
shown here. See All medicines for the active orders." and not "No active medicines"). "One-time" = a STAT dose still to
give that the server's counts leave out (ordered before the list's period). The row is in place from the first render and only that
line's words change, so nothing below it moves. The read waits for the summary's step 2 (after the safety facts).
Component `patient-summary/medicines-due-entry.component.tsx`.

**Period of the list (BUG-0356):** the summary row, Medicines › Due and the ward / Tasks counts all read from now −
`late_entry_max_hours` (knowledgebase, 24 h; config `mar.lateEntryMaxHours` through `tools/kb-frontend-config.mjs`) to
the server's default now + 12 h, so a dose nobody recorded stays in **Overdue** with **Not recorded** until someone records
Given or Not given (proposal §5.3). Not loaded = 60 h back (the widest the server serves). After that limit the server
refuses a late entry anyway.

Top to bottom:
1. **Safety strip, never collapsed**: allergies (critical alert with reactions + severity; "No known allergies"; or
   warning "Allergies not recorded. Ask the patient before you give a medicine." when the server says
   `ALLERGIES_NOT_RECORDED` or the recorded allergy status is unknown. BUG-0351: "No known allergies" only when that status
   says so; until it answers "Loading allergies…"; if it fails "Allergies couldn't be checked. Ask the patient before you
   give a medicine." + Try again); children (server `PAEDIATRIC` or under 18): "Weight 12.4 kg · 18 Dec 2026 (4 days ago)" ("today" on
   the day); too old = warning "Weight 48.8 kg · 336 days old (20 Jan 2026). Weigh the child before weight-based doses."
   (BUG-0341; limits by age from knowledgebase `paediatric.weight_max_age_days` through `tools/kb-frontend-config.mjs`,
   one check shared with the dose sheet and the order form; limits not loaded = any weight not from today is flagged;
   age not known yet = the shorter limit; no birth date on record = no weight line, as the server does no check then);
   none = warning "No weight recorded. Weigh the child before weight-based doses."; failed read = "The child's weight
   didn't load." + Try again; critical results in the window ("Critical results: K 6.8 mmol/L").
2. Notes: offline (list read-only, paper downtime), failed refresh while online (BUG-0342; also on ward Medicines and
   Tasks): "Couldn't refresh. This is the last list from 10:05." ("22 Dec 10:05" from another day) + "Doses may have been
   given or become due since then." + Try again; the list and recording stay (the server checks each dose), not configured, no active visit (+ Start visit for `visit.start`),
   last save (success line with **Undo** and **Next due: {drug}**; a saved dose the server flagged for another order
   adds "{drug} has another order for this patient. Check in Given and recorded that it was not given twice." and turns
   the line to warning), a refusal that closed the sheet (server words; BUG-0352: 400 or 500 with an `agenticmrs.mar.`
   code; with no words: duplicate "Not recorded. This dose is already recorded. Check Given and recorded before you give
   it again.", too soon "Not recorded. It is too soon after the last dose. Check when it was last given.", 24 h limit
   "Not recorded. The most doses allowed in 24 hours are already given.", order stopped "Not recorded. This order is no
   longer active. Check All medicines."; a "Not recorded. …" answer without a code stays in the sheet in the server's words).
3. Groups, each with its count, in this order: **Overdue** · **Due now** (incl. "No set times" orders) · **Due soon** ·
   **As needed** · **One-time / STAT** · **Later today** (collapsed: "Show later today (n)") · **Given and recorded**
   (collapsed, newest first).
4. Row: drug + strength (bold), "dose · route · frequency", instructions, time on the right; badges as icon + word:
   Not recorded, Overdue {n min}, Allergy match, High alert (· second check when the mode asks for one), Time critical,
   No set times. As-needed rows: "Last given Today 06:10 · 1 in 24 h / 3 · next allowed from Today 12:10" or "Not given
   yet". Buttons on their own line under the row (thumb zone, 48 px): **Given** (primary) · **Not given**; as needed:
   **Give** (disabled while the next dose is not allowed yet or the 24 h limit is reached). Later rows have no buttons.
   Recorded rows: "Given Today 08:05 · by Asha N." + **Undo** (10 min, this phone) and **Entered in error** (when allowed;
   both side by side while Undo lasts, tap budget 2026-12-24).
   **Another order of the same medicine (BUG-0352):** badge **Check other order** (warning) when the server warns
   (`SAME_DRUG_OTHER_ORDER`, or a code naming an earlier / previous order) or a Given of the same medicine is on another
   order. The fact goes on the row: "Given Today 14:25 · earlier order" (a record of the order this one renewed or changed,
   module 1.7.6) / "Given Today 14:25 · other order (Acetaminophen 500 mg)" (another active order in the list); as needed:
   "Last given Today 14:25 · earlier order · 1 in 24 h / 4". Recorded rows of an earlier order end in "· earlier order".
   **Missed dose of the earlier order (BUG-0360, module 1.7.7):** a slot with `earlierOrder: true` (or a `slots[].order`
   other than the item's) is a dose time of the order this one renewed or changed that nobody recorded. It stays on the
   renewed order's row with one more line: "14:30 · Not recorded · earlier order" ("· Overdue ·" when it is overdue but
   not yet Not recorded); the screen reader hears "earlier order" too. Same buttons as any due slot. 1.7.6 sends no
   `slots[].order`: no line. **BUG-0361:** the row never shows the renewed order's dose for such a slot. The earlier
   order's dose ends the line, from `slots[].dose` / `doseUnits` (1.7.8): "14:30 · Not recorded · earlier order · 1
   Tablet" (spoken too). The row's first line is only the route (the slot's order's when named), with no frequency and no
   instructions of the new order. Free-text earlier orders (and a slot without its dose): no dose on the row.
5. Row tap (not a button) → **Dose history** sheet: this order's records for the last 3 days (the longest period the
   server serves, 72 h; read fresh each time it opens and up to 5 minutes past now, BUG-0350), "Not recorded: due …" slots, Entered in error per record.

States: loading skeleton "Loading medicines due"; no orders "No active medicines for {name}. Medicines appear here when a
doctor orders them."; nothing now "Nothing due in the next hour. Next: {drug} at {time}." / "No more doses due today.";
error "Medicines due didn't load. Try again." + Try again; 403 "Not available for your role."; offline as above; the list
refreshes every 60 s and after every save / undo.

## Screen B: the confirm sheet (one per dose, rights order)

Title "Confirm: given" / "Give as needed" / "Not given" / "Held"; kicker = the drug.
0. Allergy match (server `allergyMatch`, or after `allergyReasonRequired`): critical alert at the top "Allergy:
   {allergen, reaction, severity}. {drug} matches this allergy."
1. Patient: full name (bold), "F · 35 y · ID", "Check the wristband: name and ID." **Right-patient gate (BUG-0320
   pattern):** the name + ID come from `usePatientByUuid(patientUuid)`; Save stays off until they are on screen.
2. Allergy line; the **soft stop** (owner decision): "Why are you giving it?" Received before without reaction · Will
   monitor · Other ("Say why (required)", focused). Saved as obs 114 / 115.
3. Medicine as ordered (+ form, instructions, "New or changed today" when activated in the last 24 h).
   Given only, right under it (BUG-0352, warning, no extra tap): "Paracetamol 500 mg was given at 14:25 on the earlier
   order. Check before you give another dose." / "… on another order. …" ("yesterday at 22:10", "on 21 Dec at 09:00");
   the server's warning with no dose in the list: "{drug} has another order for this patient. Check it was not given
   already before you give a dose." The server still decides (duplicate / interval refusals).
   Missed dose of the earlier order (BUG-0360): under the medicine, the row's line "14:30 · Not recorded · earlier
   order · 1 Tablet" (Given, Not given and Held sheets; the dose only when the slot names it, BUG-0361). The dose is saved on that order (obs.order = `slots[].order`) and a label
   photo is taken for that order, so the signed token matches what is sent.
4. Dose: "Dose: 1 Tablet (as ordered)" (fixed: a different dose is a new order, R9); free-text orders type a number
   ("Ordered: {instructions}"). Children: the paediatric weight line (weight, age of weight, mg/kg for mass units).
   Missed dose of the earlier order (BUG-0361, Given only): the **earlier order's** dose, shown and sent: "Dose: 1 Tablet
   (as ordered on the earlier order)" (after Change dose it can differ from the row's new dose). Source: `slots[].dose` /
   `doseUnits` / `route` (module 1.7.8+). The 1.7.7 fallback (the phone read `GET /order/{slots[].order}`) was removed on
   2026-12-24 (the server is 1.7.10). A carried slot without its dose: error "The list doesn't show the earlier order's
   dose, so this dose can't be saved here. Record it as Not given and ask the prescriber, or ask your admin."; the line
   above Save says "Saving is off: the earlier order's dose is not in the list." Nothing is read. The new order's dose is
   never sent for an earlier-order slot. Not given and Held need no dose.
5. Route: the order's (a missed dose of the earlier order: that order's route when known). Change route is **not on the phone in v1** (DEFERRED); a server `routeChange` opens "Reason for
   the route".
6. Site chips for injection routes: Left arm · Right arm · Left thigh · Right thigh · Abdomen · Other.
7. Time: "Now, 08:05" + **Change** (datetime, last 24 h, not future). Timing from the server's window: "On time (due
   08:00)" / "Late: due 08:00, window closed 09:00" (Patient away · Busy with another patient · Medicine came late from
   pharmacy · Recorded after downtime · Other) / "Early: due …, window opens …" (Patient leaving for a test or procedure
   · Patient's usual time · Other). The server's `timingReasonRequired` opens the chips too.
   As needed: interval facts + "Given for" chips (the order's "as needed for" text, Pain, Fever, Nausea, Other).
   Not given / Held: reason chips (server reason sets), note required for Other, Held line "The prescriber is not told
   automatically. Tell them if the order should change." Under them the other outcome's reasons (tap budget 2026-12-24,
   replaces the "Held (clinical decision) instead" switch): on Not given "Or held (clinical decision): why?" (Observations
   outside limits · Prescriber asked to hold · Waiting for a result · Other, held); on Held "Or not given (patient, supply
   or access): why?" (… · Other, not given). One tap opens the other sheet with that reason chosen (a typed note goes
   along); nothing is chosen until the user taps.
8. High-alert line (always for high-alert drugs): "High-alert medicine. Check the patient, drug, dose and route again
   before you give it." + the classes. Then by `secondCheckMode`:
   - `ai_label` (default): **Check the label** (below); required for high-alert Given, optional otherwise.
   - `optional`: info that a second check is optional; the phone does not record a checker yet (DEFERRED).
   - `required_for_high_alert`: Save is off with "A second check is required, and this phone can't record one yet. Ask
     your admin to set the second check to the label photo." (no checker sign-in endpoint exists; proposal §5.4).
   - `off`: nothing more.
9. Note (optional; required for Other on Not given / Held).
Footer (thumb zone): the first missing thing as a line, Cancel, **Save: given / not given / held**.

### Check the label (TASK-0075, signed token)

- Button "Check the label" opens the camera directly (`<input type="file" accept="image/*" capture="environment">`;
  Capacitor camera later). Required → also "Skip the photo" (then a reason chip).
- The photo is prepared on the phone: decoded and re-encoded as JPEG ≤ 1600 px, ≤ 1 MB (EXIF dropped by the re-encode);
  where the WebView cannot decode, a JPEG is cleaned byte-wise (`stripJpegMetadata`: APP1 EXIF/XMP, APP3-13, APP15,
  comments removed) or refused. No preview, nothing stored; the input is cleared.
- `POST {gateway}/med-label?order=<the dose's order uuid>&patient=<patient uuid>` (URL-encoded; SEC-1563, token v2
  binds both) with the raw bytes (`Content-Type: image/jpeg`), once per photo, 50 s timeout. 400 `invalid_context` →
  "Couldn't check the label. Try again." + Retake photo.
- Reply shown as "Label shows" (medicine, strength, form / route, patient, expiry; `expiry_text` "as printed" only when
  `expiry` is null), "Order: {drug} · {dose line}", engine ("Read by the dev cloud engine (…). Synthetic labels only." when
  `local: false`), and "The server compares the label with the order when you save. Still check the patient and dose
  yourself." The phone never compares.
- **Only `{"token": "<token>"}` goes in obs 118** (SEC-REVIEW-2026-12-20b): never the loose fields, never `expiry_text`.
  No token = nothing sent (server stores `not_done`). Token older than 5 min (20 s margin) at Save → not sent, "The label
  photo is more than 5 minutes old. Retake it, or add why it was not checked." **One photo = one dose**: the sheet's
  state (and the token) is dropped when it closes, when the order, outcome or patient changes. The read keeps the order +
  patient it was taken for; if the sheet's order or patient differs, the token is dropped and the step says "This label
  photo was for another dose. Take a new photo for this one." + Retake photo (+ skip chips when required).
- After Save, server warning `LABEL_TOKEN_CONTEXT` (obs 111; module 1.7.4: the token's order/patient ≠ this dose) or
  `LABEL_TOKEN_INVALID` → the label check is `not_done`; the saved line turns warning: "Label check: not done. The photo
  was taken for another dose or patient, so it was not counted." (invalid: "… The server couldn't use this photo, so it
  was not counted."); toast adds "Label check not counted."
- Server verdicts on Save: `labelMismatch` → its words + Retake photo · Don't give (switches to Not given) · the field
  "If you checked and it's correct, say why (required to give it)" (open at once) + **I checked, it's correct: save**
  (primary; off until the reason is typed; the choice and the save in one tap, obs 120 + 121, the same client uuid and
  token; tap budget 2026-12-24). The footer Save stays off until then ("Retake the photo, say why it is correct and tap
  "I checked, it's correct: save", or don't give it."): typing alone never resolves the mismatch; `labelUnreadable` (or the gateway's `legible: false`) → Retake · skip
  reason chips (obs 121); `labelCheckRequired` → its words on the step. The same client uuid is kept.
- Gateway off / 403 / 503 / no answer → "The label check isn't working right now. Check the label yourself." + Retake +
  skip chips ("Check not available" chosen). `features.medLabel` false → no camera step; a high-alert Given asks "Why
  was the label not checked?" and is sent without obs 118 (`not_done` + reason in 121).

### Saving

One Save = one `POST /ws/rest/v1/encounter?v=custom:(…)` with the contract body and a client uuid minted per sheet
(ADR 0014). Lost reply → read back by uuid; server `alreadySaved` = saved. Outcomes:
- saved → toast "Recorded: … given at …." (+ "Label matches the order." from obs 116 in the reply) + Undo; the success
  line on the list with Undo + Next due.
- `duplicate`, `orderNotActive`, `tooSoon`, `prnLimit`, `notDue` → the sheet closes, the list shows the server words
  and reloads. Never "save anyway".
- BUG-0360: `orderNotActive` on a **Given for a missed dose of the earlier order** (the server allows Given only for a
  time while that order was active) → the sheet stays open with the server words, or: "Not recorded. This dose was due
  on the earlier order, before it was changed. Record it as Not given and ask the prescriber." Under it, **Record as Not
  given** (secondary, 1 tap) opens the Not given sheet for the same dose (then reason → Save). Nothing was saved.
- BUG-0361: `doseMismatch` on a **Given for a missed dose of the earlier order** → the same: the sheet stays open with the
  server words (they name the earlier order's dose), or: "Not recorded. The dose given is not the earlier order's dose.
  Record it as Not given and ask the prescriber." + **Record as Not given** (1 tap). On the item's own slots
  `doseMismatch` is unchanged (server words, no switch).
- BUG-0363: any refusal or failure shown in the sheet (with **Record as Not given** right under it when offered) is
  scrolled to the middle of the sheet and takes focus (the alert, `role="alert"`, `tabindex=-1`; screen readers read it
  once). It stays where it is in the sheet (after the note), so nothing above it moves; the sheet itself scrolls (86 dvh,
  `overflow: auto`; a held sheet's body scrolls between the title and the docked Save).
- BUG-0360: a saved dose with the stored warning `SLOT_OF_RENEWED_ORDER` is information, not a double-dose warning: the
  success line adds "Saved on the earlier order. It was due before the order was changed." (no "another order" line).
- `timingReasonRequired`, `allergyReasonRequired`, `paediatricWeight` (soft: "Why give it without a recent weight?"),
  `routeChange`, label codes → the matching field opens; other codes (`doseMismatch`, `timeOutOfBounds`,
  `administeredBy`, `secondCheck`, `invalid`, `notConfigured`) → the server words under the sheet.
- no answer / 5xx → "Not confirmed… It is sent once, so it will not be recorded twice." + Try again (same uuid);
  conflict → new uuid; 403 → "Not available for your role."; offline → nothing sent.

### Undo and Entered in error

Undo: the recorder, this phone, 10 min: `DELETE /encounter/{uuid}?reason=Undone by the recorder within 10 minutes`.
Entered in error: sheet with reason chips (Wrong patient · Wrong medicine or order · Wrong dose time · Recorded twice ·
Other). Not given / Held record: **Mark as entered in error**. Given record (tap budget 2026-12-24): the footer asks
"Was the dose actually given? Your answer marks the record." and the answer is the confirm: **It was given: mark** ·
**It was not given: mark** · **Not sure: mark** (danger, stacked, off until a reason is chosen: "Choose why it is in
error first."; spoken "Mark as entered in error. The dose was given." …) · Cancel. Stored in the void reason as before
("Entered in error: Recorded twice. Dose actually given: yes.").

## Screen C: Ward › Medicines, Tasks › Medicines due

Ward: chip **Medicines** after Patients (count = doses due now + overdue). Rows: name, ID, "3 due · 2 overdue · 1 soon",
badges Overdue / High alert / Time critical; sorted overdue, time critical, high alert, name (no bed numbers in the
list read). Tasks: section "Medicines due" at the work location (patients with doses due now / overdue). A row opens
`/patient/:uuid/medicines?view=due`. **Nothing is recorded from a list.** Shown only for `medicine.administer` + Get
Patients, and when the module answers. Empty: "No medicines due on {ward} in the next hour." / "No doses due now at
{location}."

## Tap counts as built

"Medicines" from the chart = the summary's **Medicines due** row (1 tap). From another chart screen it is Menu →
Medicines (2 taps), so add 1.

| Journey | From | Taps |
|---|---|---|
| Give one due dose as ordered | chart | 3: Medicines → Given → Save |
| Next due dose, same patient | after a save | 2: Next due → Save |
| From the ward | ward | 4: Medicines chip → patient → Given → Save |
| From Tasks | Tasks | 3: patient row → Given → Save |
| Not given (refused) | chart | 4: Medicines → Not given → reason → Save |
| Held | chart | 4: Medicines → Not given → a Held reason ("Or held (clinical decision): why?") → Save: held (was 5) |
| As needed | chart | 4: Medicines → Give → indication → Save |
| Late dose | chart | 4: Medicines → Given → late reason → Save |
| Missed dose of the earlier order, Given refused (BUG-0360) | chart | 7: Medicines → Given → late reason → Save (refused) → Record as Not given → reason → Save; Not given straight away = 4 |
| Missed dose of the earlier order, given before Change dose (BUG-0361) | chart | 5: Medicines → Given → Change the time (set it) → late reason → Save (at the earlier order's dose); `doseMismatch` refused → Record as Not given → reason → Save = 8 |
| High-alert, label photo | chart | 5 + the camera's own confirm: Medicines → Given → Check the label → shutter (→ Use photo, OS) → Save |
| High-alert, mismatch resolved | chart | 6 + typing + the camera's own confirm: Medicines → Given → Check the label → shutter → Save (refused) → (type why) → I checked, it's correct: save (was 7) |
| Other dose, no photo | chart | 3 |
| Allergy match | chart | 4 (+ typing for Other) |
| Undo | toast / row / line | 1 |
| Entered in error, from a due row of the same order | chart | 5: Medicines → due row (dose history) → Entered in error → reason → Mark (Given record: the answer "It was given / It was not given / Not sure: mark" is the Mark; was 6) |
| Entered in error, from Given and recorded | chart | 5: Medicines → Show given and recorded → Entered in error (on the row, also while Undo shows) → reason → Mark / answer (was 7 for a Given record in its Undo window, VERIFY37) |

Tap budgets 2026-12-24: all journeys are within the proposal budget (§4.1, from the chart: Entered in error 4 from the
dose history + 1 for Medicines = 5). Held: the Held reasons are on the Not given sheet (two row buttons kept). Mismatch:
the reasoned "I checked, it's correct: save" is the choice and the save. Entered in error: the "actually given?" answer
is the Mark (proposal §4.6 kept), and the button is on the recorded row next to Undo. Every safety step stays: a reason
before any Save or Mark, the high-alert label step, the explicit mismatch choice. Counted in
`src/task-0074-tap-budgets.test.tsx`.

## For ui-tester

Live checks once 1.7.x + roles are deployed: one record per dose on lost replies (kill the network after Save), two
phones on the same dose (second gets `duplicate`), late / early / allergy / child / high-alert-label sheets, token older
than 5 min, gateway off, `configured:false`, 404 on 1.6.x (no Due segment, one request per session), 200 % text, dark.
