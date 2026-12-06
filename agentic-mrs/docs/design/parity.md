<!--
This Source Code Form is subject to the terms of the Mozilla Public License,
v. 2.0. If a copy of the MPL was not distributed with this file, You can
obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
under the terms of the Healthcare Disclaimer in the LICENSE file.
Copyright (C) AgenticMRS contributors.
-->
# Desktop → phone parity map

Owner goal (2026-12-04): a phone can do every task the O3 desktop allows, in the Smoother design. Sequence:
**every screen renders and works on the phone → add desktop functions → personas (TASK-0025 buttons) → hardening.**
Source of the desktop list: the running `routes.registry.json` (reference distro). Status: ✅ on phone · 🟡 partial ·
⬜ not yet (desktop link only). Order = build order (TASK-0026); money and admin come last (human approval).
Screen specs for P3–P5: `docs/design/screens/parity-p3-p5.md`; P6: `docs/design/screens/clinical-forms.md`; P7–P8: `docs/design/screens/dispensing-wards.md`.

## Patient chart
| # | Desktop dashboard / widget | Phone | Notes |
|---|---|---|---|
| 1 | Patient summary | ✅ | Summary screen |
| 2 | Vitals & biometrics (capture) | ✅ | Vitals+ (TASK-0024). TASK-0030: latest vitals card on top, every section collapsible with Add, GCS its own section, Custom metrics (admin adds a numeric concept to "Custom vital signs") |
| 3 | Vitals & biometrics history (table/chart) | ✅ | Polish pass 2026-12-05: summary tile / "All readings" / menu → Vitals history. One vital at a time (chips), newest first, server flag (icon + word) and server normal range. Spec `screens/vitals-history.md`. Desktop table layout (all vitals per row) ⬜ |
| 4 | Visits / encounters timeline | ✅ | P1: menu → Visits; visits newest first (active on top), encounters, values sheet (read) |
| 5 | Allergies add, edit, delete | ✅ | P5: menu → Allergies (all, most severe first); edit (same sheet, prefilled) / delete (asks first) |
| 6 | Conditions add, resolve, delete | ✅ | P5: menu → Problems (active, resolved); mark resolved with date / active again / delete (asks first) |
| 7 | Medications active, stop, add, past | ✅ | P5: menu → Medicines (active + past, read only) |
| 8 | Orders (lab, drug) | ✅ | TASK-0030: Labs / Meds / Other groups; New order tabs Labs · Sets · Meds · Other; order basket signed together (one encounter); order sets (core order_set) → basket (medicines wait for their dose); "Other" free-text order (Test Order on CIEL 5622). Dedicated general/referral order type ⬜, order-set dose prefill ⬜. Spec `screens/patient-chart-t30.md` |
| 9 | Test results + trends | ✅ | TASK-0030: Critical list on top, groups from the "Result groups" concept set (Chemistry, Hematology, Pathology, Radiology, Microbiology, Other), Pending (ordered, no result) with Enter result, Add result by typing / photo / PDF (attachments). OCR of uploads ⬜, report date backdating ⬜ |
| 10 | Immunizations add | ✅ | edit ⬜ |
| 11 | Notes | ✅ | |
| 12 | Attachments | ✅ | |
| 13 | Appointments (patient) | ✅ | |
| 14 | Programs (enrol / complete / state) | ✅ | P3: menu → Programs; enrol (first status optional), change status (legal transitions only), complete. TASK-0029: episodes of care and care plans are programs too (Summary header "Episode of care", Care plan card) |
| 15 | Procedures | ⬜ | |
| 16 | Clinical forms (form engine) | ✅ | P6: menu → Clinical forms → form. **Embedded, not rewritten:** the phone mounts the server's own O3 form engine (`esm-form-engine-app`, `form-widget-slot`) restyled to Smoother; schema, rules and the encounter POST are the engine's. Hidden on the phone: in-form "workspace launcher" buttons (+ Allergies/Orders/…: desktop side panels, use the phone screens). Edit a filled form ⬜, HTML Form Entry forms ⬜, offline fill ⬜. Spec `screens/clinical-forms.md` |
| 17 | Growth chart | ⬜ | children |
| 18 | Patient flags (manage) | 🟡 | shown; add/resolve ⬜ |
| 19 | Billing history / payment | 🟡 | view + handoff; **payment = money movement → owner** |
| 20 | Print visit summary | ⬜ | |

## Patient record
| # | Desktop | Phone | Notes |
|---|---|---|---|
| 21 | Patient registration (new patient) | ✅ | P2: `/register` (menu, or "Register new patient" when search finds nobody). Server-generated OpenMRS ID, same-name matches shown |
| 22 | Edit demographics, identifiers, address | ✅/🟡 | P2b: menu → Edit patient details (name, sex, birth; only changes are sent); phone/address in Contact. TASK-0029: tap the header avatar → photo (camera/upload, O3 photo obs, shown on desktop too) + name/phone/address/PCP one tap each. Identifiers edit ⬜ |
| 23 | Relationships | ✅ | TASK-0029: Summary → Family (patients linked as parent/child/sibling/spouse…, relation tag, open their chart, link/unlink); Care plan → PCP, health care proxy, specialists (TASK-0031 relationship types). Non-patient relatives / outside doctors (create a person) ⬜. Spec `screens/patient-chart-t29.md` |
| 24 | Patient lists | ⬜ | |

## Clinic apps
| # | Desktop | Phone | Notes |
|---|---|---|---|
| 25 | Home / active visits | ✅ | Today, Patients |
| 26 | Service queues | ✅ | |
| 27 | Appointments (clinic list, calendar) | 🟡 | today/tomorrow lists; calendar ⬜ |
| 28 | Laboratory worklist (results entry) | ✅ | P4: menu → Laboratory; To do → Start / Decline (reason) → In progress → Enter results (server ranges shown; TASK-0027: flag while typing from the server's ranges, tap the flag for the trend; the server still stores the flag) → Done |
| 29 | Dispensing | ✅ | P7: menu → Dispensing. To dispense / Dispensed / Paused / Closed; allergies first on every prescription; Dispense (quantity in the order's units, optional substitution from the server's value sets), Pause / Close with reason. No prices, bills or stock amounts. Edit/delete dispense, modify prescription, print ⬜. Spec `screens/dispensing-wards.md` |
| 30 | Ward / bed management | ✅/🟡 | P8: menu → Wards → ward: patients (bed, open request), admission/transfer requests, beds. Admit from request, accept transfer, request transfer, discharge (asks first). Bed assignment, cancel request, admit without request ⬜ (no beds set up in this distro). Spec `screens/dispensing-wards.md` |
| 31 | Billing dashboard, billable services | ⬜ | money → owner |
| 32 | Stock management | ⬜ | |
| 33 | Reports | ⬜ | |
| 34 | System administration, form builder, OCL, cohort builder | ⬜ | desktop stays the place for admin |
