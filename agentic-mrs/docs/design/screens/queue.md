# Screen spec: Queue (call in / done) and Add to queue

Status: **built (TASK-0015, W-10), needs ui-tester + human review** · Owner: humanizer · Kit: `../patterns/mobile-kit.md`
Data: connections C-084 (add), C-085 (status change), C-007 (list). Code: `src/frontend/esm-agenticmrs-ui/src/queue/`.

## Purpose
Run a service queue from the phone: see who is with staff and who is waiting, call the next patient, mark them done,
and add a patient to a queue from their summary. Same REST calls as `@openmrs/esm-service-queues-app`.

## Personas
Nurse (triage queue), doctor (consultation queue), front desk (adds patients). Which queue opens first (BUG-0085):
1. the queue this user last picked on this device (if it is at the session location);
2. else config `queue.defaultQueueByRole`: `[{ roles: [O3 role names], queue: uuid or name }]`, first rule with one of
   the user's roles and a queue at the location. Default: `Organizational: Doctor` → "Outpatient Consultation",
   `Organizational: Nurse` → "Outpatient Triage" (O3 reference metadata names; a site renames or replaces them in config);
3. else `queue.defaultQueueUuid`, else the first queue at the session location.
The role default is not stored, so a config change applies until the user taps a chip. Chips stay for switching.

## Queue screen (`agenticmrs/queue`; menu → This app → Queue; Tasks → "Open queue: call in, done")
1. Chips: one per queue at the session location, with the number waiting.
2. "With staff (n)": rows in an "In consult" status (config `queueStatus.consult`), each with **Done**.
3. "Waiting (n)": rows in a waiting status (config `queueStatus.waiting`) in the **backend's order**: `sortWeight` (the
   queue module derives it from priority) highest first, then longest wait. Priority shows as icon + word ("Urgent").
   Each row has **Call in**.
4. FAB **Call next** → confirm sheet "Call Meera Testcase?" with the reason ("Next in the queue order (priority, then
   longest wait) · Urgent · Waiting 9 min") → Call in.

Row tap opens the patient summary. Call in / Done are separate 44 px buttons under the row text.

| Action | Taps | API |
|---|---|---|
| Call in a named patient | 1 | `POST /queue-entry/transition {queueEntryToTransition, newStatus: <In Service uuid>, transitionDate}` |
| Call next | 2 (FAB + confirm, because the app picks who) | same |
| Done | 1 | `POST /queue-entry/{uuid} {endedAt}` (ends the entry, as service-queues "Complete") |

## Add to queue (patient summary, under the identity card)
Shown when the patient has no open queue entry. Sheet: **Queue** (choice rows, default as above) · **Priority** (chips,
the queue's own list and order; the first is the queue's default) · if there is no active visit: an info alert "No
active visit. A visit starts now at {location}, then the patient joins the queue." and **Visit type** (config default).
Button: "Add to queue", or "Start visit and add" when a visit is started in the same tap. API: `POST /visit` (if
needed), then `POST /visit-queue-entry {visit:{uuid}, queueEntry:{status, priority, queue, patient, startedAt}}`.
After it, the identity card shows a neutral badge "Waiting · Outpatient Triage".

## States
| State | Copy |
|---|---|
| Loading | skeleton "Loading queue" |
| No queues at location | "No queues at this location. Ask your clinic admin to set one up." |
| Module missing (404) | "Queues are not set up on this server." |
| Empty | "Nobody is being seen in this queue." / "Nobody is waiting in this queue." (no Call next FAB) |
| List error | "The queue didn't load. Try again." + Try again |
| Write error | "The queue didn't update. Check your connection and try again." / 403 "You don't have access to change the queue. …" |
| Add failed | critical in the sheet: "The patient wasn't added. Check your connection and try again." |
| Offline | buttons disabled; "Offline. Connect to add to a queue." |
| Capped list | "Showing the first N of M." (W-02) |

## Components
`ChipFilter`, `ChoiceList`, `Label`, `Sheet`, `PatientRow` + `trailing`, `Alert`/`AlertBadge`, `showToast` ("Asha
Example called in.", "… is out of the queue.", "Added to Triage."), new `QueueIcon`.

## Not built / handoffs
Move to another queue (transition with `newQueue`), room/provider assignment, undo of Done, queue-specific status
beyond Waiting/In Service. Persona → default queue mapping (persona agent). Design gallery: `design/queue`,
`queue-loading|empty|error`, `queue-add`, `queue-add-novisit` (the sheet-only gallery routes render without the app
shell, so they stay light in dark mode).
