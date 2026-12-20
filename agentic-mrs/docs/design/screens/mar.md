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
Tests: `src/task-0074.test.tsx` (29).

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
on this server yet. Ask your admin.").

Undo / Entered in error (a void) are shown on the phone when the session holds `Edit Encounters`, `Edit Observations`,
`Get Admission Locations`, `Get Beds` (core void + bedmanagement handler) and either `Administer Medications` (own
record, within 24 h) or `Correct Medication Administration` (anyone's, any age). Unknown privileges = shown; the server
decides (403 → "You can't mark this record…").

## Screen A: Chart › Medicines › Due

Segmented control under the patient header: **Due** · All medicines. Due is the first view for a recorder and for
`?view=due` (ward, Tasks); the user's choice sticks while the screen is open. All medicines is the earlier screen.

Top to bottom:
1. **Safety strip, never collapsed**: allergies (critical alert with reactions + severity; "No known allergies"; or
   warning "Allergies not recorded. Ask the patient before you give a medicine." when the server says
   `ALLERGIES_NOT_RECORDED`); children (server `PAEDIATRIC` or under 18): "Weight 12.4 kg · {when}" or warning "No weight
   recorded. Weigh the child before weight-based doses."; critical results in the window ("Critical results: K 6.8 mmol/L").
2. Notes: offline (list read-only, paper downtime), not configured, no active visit (+ Start visit for `visit.start`),
   last save (success line with **Undo** and **Next due: {drug}**), a refusal that closed the sheet (server words).
3. Groups, each with its count, in this order: **Overdue** · **Due now** (incl. "No set times" orders) · **Due soon** ·
   **As needed** · **One-time / STAT** · **Later today** (collapsed: "Show later today (n)") · **Given and recorded**
   (collapsed, newest first).
4. Row: drug + strength (bold), "dose · route · frequency", instructions, time on the right; badges as icon + word:
   Not recorded, Overdue {n min}, Allergy match, High alert (· second check when the mode asks for one), Time critical,
   No set times. As-needed rows: "Last given Today 06:10 · 1 in 24 h / 3 · next allowed from Today 12:10" or "Not given
   yet". Buttons on their own line under the row (thumb zone, 48 px): **Given** (primary) · **Not given**; as needed:
   **Give** (disabled while the next dose is not allowed yet or the 24 h limit is reached). Later rows have no buttons.
   Recorded rows: "Given Today 08:05 · by Asha N." + **Undo** (10 min, this phone) or **Entered in error**.
5. Row tap (not a button) → **Dose history** sheet: this order's records for the last 3 days (the longest period the
   server serves, 72 h), "Not recorded: due …" slots, Entered in error per record.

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
4. Dose: "Dose: 1 Tablet (as ordered)" (fixed: a different dose is a new order, R9); free-text orders type a number
   ("Ordered: {instructions}"). Children: the paediatric weight line (weight, age of weight, mg/kg for mass units).
5. Route: the order's. Change route is **not on the phone in v1** (DEFERRED); a server `routeChange` opens "Reason for
   the route".
6. Site chips for injection routes: Left arm · Right arm · Left thigh · Right thigh · Abdomen · Other.
7. Time: "Now, 08:05" + **Change** (datetime, last 24 h, not future). Timing from the server's window: "On time (due
   08:00)" / "Late: due 08:00, window closed 09:00" (Patient away · Busy with another patient · Medicine came late from
   pharmacy · Recorded after downtime · Other) / "Early: due …, window opens …" (Patient leaving for a test or procedure
   · Patient's usual time · Other). The server's `timingReasonRequired` opens the chips too.
   As needed: interval facts + "Given for" chips (the order's "as needed for" text, Pain, Fever, Nausea, Other).
   Not given / Held: reason chips (server reason sets), note required for Other, switch "Held (clinical decision)
   instead", Held line "The prescriber is not told automatically. Tell them if the order should change."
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
- Server verdicts on Save: `labelMismatch` → its words + Retake photo · I checked, it's correct (+ "Say why", obs 120 +
  121) · Don't give (switches to Not given); `labelUnreadable` (or the gateway's `legible: false`) → Retake · skip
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
- `timingReasonRequired`, `allergyReasonRequired`, `paediatricWeight` (soft: "Why give it without a recent weight?"),
  `routeChange`, label codes → the matching field opens; other codes (`doseMismatch`, `timeOutOfBounds`,
  `administeredBy`, `secondCheck`, `invalid`, `notConfigured`) → the server words under the sheet.
- no answer / 5xx → "Not confirmed… It is sent once, so it will not be recorded twice." + Try again (same uuid);
  conflict → new uuid; 403 → "Not available for your role."; offline → nothing sent.

### Undo and Entered in error

Undo: the recorder, this phone, 10 min: `DELETE /encounter/{uuid}?reason=Undone by the recorder within 10 minutes`.
Entered in error: sheet with reason chips (Wrong patient · Wrong medicine or order · Wrong dose time · Recorded twice ·
Other) and, for a Given record, "Was the dose actually given?" (Yes / No / Not sure), stored in the void reason.

## Screen C: Ward › Medicines, Tasks › Medicines due

Ward: chip **Medicines** after Patients (count = doses due now + overdue). Rows: name, ID, "3 due · 2 overdue · 1 soon",
badges Overdue / High alert / Time critical; sorted overdue, time critical, high alert, name (no bed numbers in the
list read). Tasks: section "Medicines due" at the work location (patients with doses due now / overdue). A row opens
`/patient/:uuid/medicines?view=due`. **Nothing is recorded from a list.** Shown only for `medicine.administer` + Get
Patients, and when the module answers. Empty: "No medicines due on {ward} in the next hour." / "No doses due now at
{location}."

## Tap counts as built

| Journey | From | Taps |
|---|---|---|
| Give one due dose as ordered | chart | 3: Medicines → Given → Save |
| Next due dose, same patient | after a save | 2: Next due → Save |
| From the ward | ward | 4: Medicines chip → patient → Given → Save |
| From Tasks | Tasks | 3: patient row → Given → Save |
| Not given (refused) | chart | 4: Medicines → Not given → reason → Save |
| Held | chart | 5: Medicines → Not given → Held instead → reason → Save (+1 vs budget 4: Held is reached from Not given) |
| As needed | chart | 4: Medicines → Give → indication → Save |
| Late dose | chart | 4: Medicines → Given → late reason → Save |
| High-alert, label photo | chart | 5 + the camera's own confirm: Medicines → Given → Check the label → shutter (→ Use photo, OS) → Save |
| High-alert, mismatch resolved | chart | 7 + typing: … → Save (refused) → I checked → Save |
| Other dose, no photo | chart | 3 |
| Allergy match | chart | 4 (+ typing for Other) |
| Undo | toast / row / line | 1 |
| Entered in error | chart | 5: Medicines → row → Entered in error → reason (→ given? for Given) → Mark |

Differences from the proposal budget: Held +1 (no separate Held button on the row, to keep two row buttons); mismatch +1
(the server compares on Save, so the first Save is the compare); Entered in error +1 for a Given record (the "actually
given?" question, proposal §4.6).

## For ui-tester

Live checks once 1.7.x + roles are deployed: one record per dose on lost replies (kill the network after Save), two
phones on the same dose (second gets `duplicate`), late / early / allergy / child / high-alert-label sheets, token older
than 5 min, gateway off, `configured:false`, 404 on 1.6.x (no Due segment, one request per session), 200 % text, dark.
