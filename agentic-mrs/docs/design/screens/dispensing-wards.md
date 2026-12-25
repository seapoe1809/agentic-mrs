<!--
This Source Code Form is subject to the terms of the Mozilla Public License,
v. 2.0. If a copy of the MPL was not distributed with this file, You can
obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
under the terms of the Healthcare Disclaimer in the LICENSE file.
Copyright (C) AgenticMRS contributors.
-->
# Screen specs: Dispensing (P7) and Wards (P8)

TASK-0026. Same recipe as P3–P6 (`parity-p3-p5.md`): existing O3 endpoints only, Smoother kit, one write per confirm tap
(ref guard against double taps), loading / empty / error + retry / offline states, persona buttons
(`knowledgebase/ui/buttons.json`). Hand-off: ui-tester (independent review), owner (money, roles).

## P7 Dispensing — `/dispensing` (menu → Dispensing)

**Purpose.** Pharmacy worklist of medication orders and dispensing against an order. Desktop: `esm-dispensing-app` 1.11.
**Persona.** Pharmacist (today only admin can open the phone app, L-12; roles unchanged), clinician covering pharmacy.

**Data shown.**
- Chips with counts: To dispense · Dispensed · Paused · Closed. One row per medication order from the last
  `dispensing.days` (90, desktop's expiry period): drug, patient · ID, prescribed when, ordered quantity; STAT badge.
  Waiting work (To dispense, Paused): STAT first, then oldest first. Finished work: newest first.
- Prescription sheet: **allergies first** (critical alert; "No allergies recorded."; if they fail to load, a warning
  says to check before dispensing), dose line as prescribed (dose — route — frequency — duration), instructions, quantity
  ordered, dispensed so far, refills, prescriber, order number, dispensing history (event, quantity, reason, who, when).

**Status rules** (same facts desktop uses): Closed = closed by pharmacy (fulfiller DECLINED), stopped by the prescriber
(cancelled/stopped) or expired (older than the expiry period); Paused = fulfiller ON_HOLD; Dispensed = fulfiller
COMPLETED, order completed, or the latest event is a completed dispense; otherwise To dispense.

**Actions** (each: one write on the confirm tap).
| Action | Taps from the list | Writes |
|---|---|---|
| Dispense (quantity prefilled from the order, units = the order's) | row → Dispense → Dispense (3) | POST MedicationDispense (+ PATCH fulfiller status only when the order was paused: dispensing resumes it) |
| Dispense with a substitution | + switch + drug + type + reason (7) | same; substitution type/reason from the server's value sets; drugs = other formulations of the same concept |
| Pause (reason required) | row → Pause → reason → Confirm pause (4) | POST MedicationDispense on-hold + PATCH fulfiller ON_HOLD |
| Close prescription (reason required) | row → Close prescription → reason → Confirm close (4) | POST MedicationDispense declined + PATCH fulfiller DECLINED |
| Dispense again (Dispensed, order still active: refills) | 3 | as Dispense |
If the dispense is saved but the status PATCH fails, the sheet says so and offers **Update status** (status only; the
dispense is never re-sent). Pause / Close prescription sit in the sheet body; the footer has only the primary Dispense.

**Not on the phone (desktop only for now):** editing dose/route/frequency at dispense (desktop
`allowModifyingPrescription`), choosing "Dispensed by" (always the signed-in provider), dispense date other than now,
edit/delete of a dispense, printing, stock batch selection (`enableStockDispense`, off in this distro). No prices,
bills or stock amounts are read or written.

**States.** Loading: skeleton "Loading prescriptions". Empty: "No prescriptions waiting from the last 90 days." (per
chip). Error: "Prescriptions didn't load. Try again." + Try again. Offline: "Offline. Connect to dispense." and the
confirm button disabled. 403: "You don't have access to dispense. Ask your clinic admin if you need it." Order without
quantity units: warning, no dispense ("Ask the prescriber to set the quantity units, or use the full dispensing app").

**Components.** AppShell, ChipFilter, List/ListRow, Sheet, Field (with unit), SwitchRow, ChoiceList, Alert/AlertBadge,
SectionError, EmptyLine, SkeletonList, SaveErrorAlert, OfflineNote, ListCapNotice.
**Buttons.** `dispense.dispense`, `dispense.pause`, `dispense.close`, `dispense.substitute` (admin 1, default 1).

## P8 Wards — `/ward` and `/ward/:wardUuid` (menu → Wards)

**Purpose.** Read first: wards, who is admitted where, admission / transfer requests waiting, beds. Then admit,
transfer and discharge with the distro's endpoints. Desktop: `esm-ward-app` 12.1 + bedmanagement 7.2 + emrapi 3.5.
**Persona.** Ward nurse, admitting clinician, bed manager.

**Data shown.**
- Wards list: each ward (Admission Location tag) with "N patients · X of Y beds used" (beds only when set up) and a
  "N waiting" badge. If bedmanagement is missing, the same list from the location tag, no beds (note on screen).
- One ward, chips: Patients (name, ID, bed, on this ward since, "Transfer requested" / "Discharge requested") ·
  Requests (admission or "Transfer from Ward X", requested when) · Beds (only when the ward has beds: bed number,
  occupant or Free).
- Patient sheet: ward, bed, on this ward since, admitted, open request. Request sheet: from, to, decision, requested,
  requested by (the provider in the clinician encounter role; none or several = the line is left out, BUG-0400); warns when the patient has no active visit (cannot be admitted).

**Actions** (each: one write on the confirm tap).
| Action | Taps | Writes |
|---|---|---|
| Admit from an admission request | Requests → row → Admit to {ward} (3) | POST /encounter (Admission) at the ward, in the request's visit |
| Accept a transfer | Requests → row → Admit to {ward} (3) | POST /encounter (Transfer) |
| Request a transfer | row → Transfer → ward → Request transfer (4) | POST /encounter (Transfer Request + disposition obs), as desktop; the patient stays until the other ward accepts |
| Discharge (asks first) | row → Discharge → Confirm discharge (3) | POST /encounter (Discharge); then DELETE /beds/{id} only if the patient is in a bed. The visit stays open |
Encounter types, role and disposition concepts come from `/emrapi/configuration`; if any is missing, that button is
hidden (never guessed). A second transfer request is blocked while one is open.

**States.** Loading "Loading wards" / "Loading ward". Empty: "No patients on this ward.", "No admission or transfer
requests for this ward.", "No beds are set up for this ward. Patients are admitted to the ward without a bed.", "No wards
are set up…". Error + Try again (wards, counts, ward, settings). Offline: "Offline. Connect to admit, transfer or
discharge." 403: "You don't have access to admit, transfer or discharge…".

**Not on the phone yet:** bed assignment at admission / moving beds (no beds are set up in this distro to test with),
cancelling a request, admit without a request, discharge/transfer notes, mother–child grouping, inpatient notes and
MAR. See DEFERRED.md.

**Components.** As P7 plus AppShell `back`.
**Buttons.** `ward.admit`, `ward.transfer`, `ward.discharge` (admin 1, default 1).
