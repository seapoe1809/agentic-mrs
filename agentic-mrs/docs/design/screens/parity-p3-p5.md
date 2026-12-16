<!--
This Source Code Form is subject to the terms of the Mozilla Public License,
v. 2.0. If a copy of the MPL was not distributed with this file, You can
obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
under the terms of the Healthcare Disclaimer in the LICENSE file.
Copyright (C) AgenticMRS contributors.
-->
# Screens: Programs, Laboratory, Allergies, Problems, Medicines (TASK-0026 P3–P5)

These follow the same recipe as P1 Visits and P2 Register. Each uses Smoother kit components (ADR 0004) and only existing O3 REST endpoints. Each write happens on one confirm tap, inside a bottom sheet in the thumb zone. Every screen has loading, empty, error-with-retry and offline states, and an offline banner from AppShell. Writes are disabled while offline, and the sheet says why.

## Programs (`/patient/:uuid/programs`, menu → This patient → Programs)
- **Purpose / persona:** enrol a patient in a care program, record a status change, or complete the program. Used by clinicians and program officers.
- **Data:** active enrolments first, then past ones. Each card shows the program, the enrolled date and location, the completed date, the outcome, and the current status per workflow with its "since" date.
- **Actions:**
  - **Enrol in a program** (`program.enrol`), from the FAB or the empty state. The picker lists only programs the patient is not active in (desktop rule). Date enrolled defaults to today. First status is optional and limited to the initial states.
  - **Change status** (`program.changeState`) appears only when another state is allowed (the server's legal transitions). The date can't be before the current status.
  - **Complete** (`program.complete`). The date can't be before enrolment. The server ends the open statuses.
- **Taps:** enrol = 3 (FAB, program, Enrol) + 1 if a status is picked. Complete = 2.
- **Writes:** `POST /programenrollment`; `POST /programenrollment/{uuid}` with `{dateCompleted}` or `{states:[{state,startDate}]}`.

## Laboratory (`/lab`, menu → This app → Laboratory)
- **Purpose / persona:** a lab technician works the bench from the phone.
- **Data:** test orders from the last `lab.worklistDays` days (config, default 7). Chips: To do · In progress · Done · Declined, each with a count. STAT orders come first, then oldest first. Rows show test, patient name and ID, and order time; STAT has a badge with the word.
- **Actions:**
  - **To do:** Start test (`lab.start`, 1 write), or Decline (`lab.decline`). Decline needs a reason and writes once.
  - **In progress:** Enter results (`lab.enterResults`) opens the results sheet.
  - **Done:** Open patient's results (read).
- **Results sheet:** fields come from the test concept. A panel shows one field per member.
  - Numeric fields show the unit (the concept's) and "Normal low–high" (the server's patient-specific range, synced from the knowledgebase).
  - Coded fields use a choice list; text fields are plain text.
  - Entry checks only: a number, a whole number where required, and within the server's absolute limits.
  - Interpretation and flags are not computed on the phone. The server sets them on save.
- **Save results:** one tap, two calls (the same as desktop): obs on the order encounter, then the order marked COMPLETED. If the second call fails, the sheet says "Results saved. The request is not marked done yet." and offers **Mark done**, which retries only the status.
- **Taps:** start = 2. Results = 4 (In progress chip, row, Enter results, Save) plus typing.

### Critical result step: who was told (TASK-0046, ADR 0010)
- **When:** right after Save results when a typed value is in the critical range. The result is already saved, and the request is already done.
- **Shows:** the critical values in words; "Tell {orderer} now…"; **Who you told** (prefilled with the orderer, required); **How you told them** (choice list from config `criticalNotification.methods`: Telephone, In person, Secure message, Other, 48 px rows, the default from config); **They read the value back to me** (only for verbal methods); **Note (optional)**. A **Draft** badge shows while the knowledgebase `status` is draft. Any record already stored for this order is listed under "Already recorded:".
- **Write:** one `POST /obs` group on the lab order (person told, method, read back, note), `obsDatetime` = the first "I told them" tap. The concept uuids come from config only. No `fulfillerComment` and no `/criticalresultack`: telling is not acknowledging.
- **Read-back rule (draft; CAP GEN.41330, TJC NPSG.02.03.01):** verbal method + box not ticked → the first tap shows "They have not read the value back." and the button becomes **Save without read-back**. The second tap saves with read back = false. The rule never blocks. Ticking the box returns the button to "I told them".
- **Taps:** 1 ("I told them") with the defaults and read-back ticked (+1 for the tick). Without read-back: 2.
- **States:** offline → note and button disabled; error → "Not saved. The result is saved; tap I told them again." The stored list is re-read, and if the record did arrive, the sheet closes as saved (no second record). Config missing → "Recording who you told isn't set up on this system." and no record button (Message stays).
- **Request sheet (Done):** row **Critical value told** with one line per record, "Told Dr X · today 10:42 · Telephone · read back", plus the note in quotes and "Recorded by {creator}". A read failure says so with Try again. Older records written into the order's comment ("Critical value told to …") show read-only as **Critical value told (earlier note)**, and "Lab note" then shows only a real lab note.
- **Layout (BUG-0067):** a full sheet. The body scrolls on its own (a named, focusable region), and **Message** + the record button are docked at the bottom, so the record button is on screen when the sheet opens, also at 360x800 and 200 % text.
- **No toast (BUG-0066):** saving a critical value opens the step with no "Results saved" toast, because the step says it already. A normal value still toasts "Results saved.".
- **Record another person (BUG-0064):** a Done request whose critical value was told (a stored record or an earlier note) has **I told someone else** next to Open patient (shown only with the enter-results button). It opens the same step for that order: "Record each person you told about this critical result.", the earlier records under "Already recorded:", **Who you told** empty (hint "Ordered by {orderer}."), and the same single write. Taps: 2 from the Done sheet (button, then I told someone else) plus typing the name. Error: "Not saved. Tap I told someone else again."
- **Recorded by (BUG-0065):** the creator's person name (`auditInfo:(creator:(display,person:(display)))`), and the username only when there is no person name.

## Allergies (`/patient/:uuid/allergies`, menu → Allergies; replaces the desktop link)
- **Data:** every recorded allergy, most severe first. Each row shows reactions or comment, and the severity as a word (colour is never the only signal).
- **Actions:**
  - Tap a row → detail sheet.
  - **Edit** (`allergy.edit`) opens the same sheet as Add, prefilled. Saving is one `POST /patient/{p}/allergy/{a}`.
  - **Delete** (`allergy.delete`) asks first: "only if it was recorded in error". Confirming is one `DELETE`.
  - **Add allergy** (`allergy.add`) works as on the summary.

## Problems (`/patient/:uuid/problems`, menu → Problems)
- **Data:** active problems (with "Since" dates), then resolved ones (with "Resolved" dates).
- **Actions:**
  - **Mark resolved…** (`condition.edit`) asks for a date, not before onset and not in the future. Confirming is one `POST /condition/{uuid}`.
  - **Mark active again** (`condition.edit`) is one POST.
  - **Delete** (`condition.delete`) asks first: "If it has got better, mark it resolved instead." Confirming is one `DELETE`.
  - **Add diagnoses** reuses the summary sheet.
- **Note:** core keeps condition history, so an update returns a new version (new uuid). The list is always re-read after a write.

## Medicines (`/patient/:uuid/medicines`, menu → Medicines)
- **Data:** active medicines ("Started" date), then past ones ("Stopped" date, or "Ended" when the end date has passed), with dose text and prescriber.
- **Read only.** Stop and add stay on the summary and the order screen.

## Copy
New strings are in `translations/en.json`; there is no invented jargon. Errors follow copy-guide 3.1: what happened, then what to do, and entries are kept.
