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
