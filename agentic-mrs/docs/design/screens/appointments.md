# Screen spec: Appointments (Patients segment, Today section, patient appointments + booking)

Status: **built (TASK-0015, W-09), needs ui-tester + human review** · Owner: humanizer · Kit: `../patterns/mobile-kit.md`
Data: connections C-082 (read), C-083 (book, check in). Code: `src/frontend/esm-agenticmrs-ui/src/appointments/`.

## Purpose
Front desk sees who is booked today and checks them in with one tap; anyone can book a patient's next appointment
from the phone. Same REST calls and statuses as `@openmrs/esm-appointments-app`, so the desktop app shows the same data.

## Personas
Front desk (primary: check-in, booking), nurse (who is coming next). Default list by persona = config
`patientsDefaultList` ("appointments" for front desk) until the persona matrix sets it.

## Where it shows

| Place | Content | Taps |
|---|---|---|
| Patients tab, segment "Visits today / Appointments" | Today's appointments at the scope location, oldest first; row = patient (two identifiers), time, status, service; "Check in" under booked rows for today | Check in: 1 |
| Today, "Appointments today" (config `appointments.showOnToday`) | Meta "n of m checked in"; the next 3 still to arrive with "Check in"; "All appointments today (m)" → Patients segment | Check in: 1 |
| Patient: `patient/:uuid/appointments` (drawer → This patient → Appointments) | Upcoming appointments for this patient (title = service, sub = location · provider); action dock (thumb zone, BUG-0096): [Book appointment] · **Check in** (today's first booked one), Book alone when nothing to check in | Book: dock "Book appointment" + service + Book = 3 (+ time if not the next quarter hour) · Check in: 1 |

Row tap opens the patient summary (never checks in). "Check in" is a separate 44 px button under the row text, so the
row stays one target and names/IDs keep the full width.

## Status words (icon + word, colour never alone)
Scheduled → "Booked" (plain text) · CheckedIn → success badge "Checked in" · Missed → warning "Missed" · Completed → neutral
"Done" · Cancelled → neutral "Cancelled" (not counted in "m").

## Booking sheet
Service (choice rows; the only service is pre-selected) · Day chips Today / Tomorrow / Other day (date field) · Time
(next quarter hour by default, 5-minute steps) · summary line "Thu 3 Dec 10:15, 30 min, at OPD Block A." Duration = the
service's duration, else config `appointments.defaultDurationMins` (15). Location = session location. No provider is
assigned on the phone (the desktop app can add one). "Book" is disabled with the reason shown: offline, no session
location, no service, no time, time already passed.

## API notes (verified live 2026-12-03)
- Read: `POST /appointments/search {startDate, endDate}` with full ISO date-times (`/appointment/all?forDate=YYYY-MM-DD` = 500).
  The module ignores `locationUuid` and has no paging: it returns every appointment in the range, so the count is
  complete and location scope (W-05 chip) is applied on the phone (SEC-0153).
- Book: `POST /appointment {appointmentKind: Scheduled, status: Scheduled, patientUuid, serviceUuid, locationUuid, startDateTime, endDateTime, providers: []}`.
- Check in: `POST /appointments/{uuid}/status-change {toStatus: CheckedIn, onDate}`. There is no undo endpoint
  (`undo-status-change` = 404); a wrong check-in is corrected in the desktop app.

## States
| State | Copy |
|---|---|
| Loading | skeleton rows "Loading appointments" |
| Empty (today) | "No appointments booked for today. Search by name or ID below." / Today: "No appointments booked for today." |
| All arrived (Today) | "Everyone booked for today has checked in." |
| Empty (patient) | "No upcoming appointments. Book one below." |
| Error | warning + "Try again": "Appointments didn't load. Try again." |
| Module missing (404) | "Appointments are not set up on this server." (Today hides the section) |
| No access (403) | "You don't have access to appointments. Ask your clinic admin if you need it." |
| Check-in failed | "Check-in didn't save. Check your connection and try again." / 403: "You don't have access to check patients in. …" |
| Book failed | critical in the sheet: "The appointment wasn't booked. Check your connection and try again." / 403 variant |
| Offline | Check in and Book disabled ("Offline. Connect to book.") |

## Components
`Segmented`, `ChipFilter`, `ChoiceList` (new, kit), `Field` (date/time), `Sheet`, `ListRow`/`PatientRow` with `trailing`
(new), `Alert`/`AlertBadge`, `showToast` ("Asha Example checked in.", "Appointment booked.").

## Not built / handoffs
Reschedule and cancel (desktop for now) · check-in does not start a visit or add to a queue automatically: staff add the
patient to a queue from the patient screen (W-10), so each write stays one explicit tap · provider choice · recurring.
Design gallery: `design/appointments-today|-loading|-empty|-error`, `design/patient-appointments|-empty|-book`.
