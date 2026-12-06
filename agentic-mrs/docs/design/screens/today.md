# Screen spec: Today

Status: **built (TASK-0011), needs human review** · Owner: humanizer · Test: ui-tester · Kit: `../patterns/mobile-kit.md`

## Purpose
The shift at a glance on a phone: how many patients today, who is waiting, what needs billing, any critical results, and a
one-tap way into each patient.

## Personas
Nurse, doctor, front desk (same screen; persona scoping of the lists is a security/persona follow-up, SEC-0080).

## Data shown (top to bottom)
1. Glass app bar: location · weekday date, title "Today", avatar menu.
2. Hero glow card "Patients today": number of visits started today (or queue entries without a visit today); meta
   "n waiting · n finished · longest wait n min"; badge "±n vs yesterday"; 7-day bars (visit counts per local day, today highlighted).
3. KPI tiles: Waiting (+ max wait, bar = share of today), In consult (of total), To bill (pending bills), Critical results
   (lab results today with a backend critical interpretation; ring + "n patients" badge, or "None").
4. Filter chips: All · Waiting · In consult · In visit · Finished (only statuses that have patients).
5. "Today's patients" dense list: avatar, name, sex · age · ID, start time, status word ("Waiting 25 min", "In consult" …),
   priority badge when not "Not urgent". Order: waiting (longest first), in consult, in visit, finished.
6. FAB "Find patient" → Patients with the search focused.

Status rules: queue status names come from config `queueStatus.waiting/consult` (queue module metadata); a visit without a
queue entry is "In visit" until closed ("Finished"). Nothing clinical is computed.

## Actions and taps
Row → summary (1 tap, J2.1). Waiting / In consult tiles → filter the list. To bill / Critical tiles → Tasks section. FAB → search (J2.2).

## States
| State | What shows | Copy |
|---|---|---|
| Loading | Skeleton tiles and rows; hero "Loading…" | — |
| Empty | Neutral alert + "Find patient" | "No patients have a visit today yet. Find a patient to start." |
| Error | Warning alert + "Try again" | "Today's list didn't load. Check your connection and try again." |
| Queue module missing (404) | Waiting / In consult show "–" and "No queue" | — |
| Offline | Shell offline banner | "Offline. You can keep working. We'll sync when you're back online." |
| Permission (403) | Warning alert | "You don't have access to today's visits. Ask your clinic admin if you need it." |

## TASK-0015 changes (W-01, W-02, W-05, W-09, W-16)
- **Scope chips** above the hero: "This location ({name})" / "All locations" (config `listScope.defaultToSessionLocation`,
  in memory for the session, reset on sign-out). Visits, queue and the 7-day bars follow it; pending bills and critical labs
  stay clinic-wide (no server filter, SEC-0080).
- **Critical results tile**: caption "Checked N lab results today" (every FHIR page is read before filtering, W-01). If
  paging fails or hits the cap (config `paging.criticalResultsMaxPages`, 50 × 100): value "n+", badge "Not all checked",
  and a non-dismissible critical alert "Couldn't check all of today's lab results — Checked 200 of 412 … A critical result
  may be missing from this list." + Try again. Never "None" unless every result was checked.
- **Lists are complete or say so** (W-02): limit=100 + next links, up to `paging.listMaxPages` pages; otherwise "Showing
  the first N of M." and counts get a "+".
- **Appointments today** section (W-09, config `appointments.showOnToday`): "n of m checked in", next 3 to arrive with
  "Check in", link to the Patients segment (`appointments.md`).
- **Safety badges per row** (W-16): "Allergies" / "Severe allergy" / "Critical result" (icon + word), or "Allergies not
  checked" if the batched lookup failed.
