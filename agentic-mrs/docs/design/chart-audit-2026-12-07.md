# Phone chart audit, 2026-12-07 (TASK-0036)

Auditor: humanizer. Review: ui-tester + a human. Read-only walk: every REST/FHIR write was blocked at the browser
(Playwright route abort, 0 writes attempted), the AI gateway was blocked too. Bundle as deployed on 2026-12-07 (TASK-0034
may change some screens after this).

## Set-up
- Live app `http://localhost/openmrs/spa/agenticmrs/patient/<uuid>/<screen>`, admin, Outpatient Clinic.
- Viewports / themes: 390×844 light (patient A, all 16 routes), 360×800 dark (patient C, all routes), 360×800 light
  (C: summary, results, vitals), 390×844 dark (B: summary, results, orders, medicines, allergies, vitals). Desktop O3
  chart at 1440×900 for comparison.
- Synthea patients (fictitious):
  - **A** `0ff1d54c-…` F 28 y: 57 lab obs, 2 active meds, 1 active + 1 resolved problem, no allergies recorded, active visit.
  - **B** `1292fc13-…` F 81 y: AF, breast cancer, HTN; 48 lab obs; 2 past meds; BMI 38.5; in the queue.
  - **C** `557d1efa-…` M 46 y: 2 allergies (bee stings, mold), 21 lab obs, flagged HbA1c and Hb, no visit.
- Screenshots: `tests/e2e/artifacts/chart-audit/` (`A-390-light-*.png`, `B-390-dark-*.png`, `C-360-dark-*.png`,
  `C-360-light-*.png`, interactions `I-*.png`, `desktop-summary.png`). Text dumps + small-target scan per screen:
  `A-390-light.json`, `B-390-dark.json`, `C-360-dark.json`, `C-360-light.json`.
- Every screen loaded in ~1.8–2.1 s (incl. 1.5 s settle); no page errors in any run.

## Findings by area (severity: S1 safety / speed blocker, S2 slows work or confuses, S3 polish)

### Header, avatar, safety strip (summary)
1. **S1 – J3.1 broken: safety facts are not above the fold.** At 360×800 the identity card (~290 px: name, meta, visit
   chip, Add to queue, End visit, Episode of care on three rows) plus the safety card leave room for allergies and one
   medicine. Latest vitals and problems need a scroll; a 3rd medicine needs two. Tap-budgets J3.1 says allergies,
   critical results, flags, first 3 medicines and latest vitals are visible on arrival (`I-viewport-summary.png`,
   `C-360-dark-summary.png`).
2. **S1 – allergies show names only.** "Allergies (2) · Bee stings · Mold": no reaction, severity or category on the
   summary; Allergies screen shows category only. Severity is in the data (sheet captures it).
3. S2 – "OK · No critical results in the last 72 h" is a full card the size of an alert; a reassurance should cost one
   line, not 70 px.
4. S2 – the app bar repeats the patient name (truncated) that the card below shows in full.
5. S3 – "Episode of care" is a ghost link alone on a third row; it reads like a heading, not a button.

### Summary sections
6. **S1 – no recent labs on the summary.** Only *critical* results appear. A patient with 57 lab results and a flagged
   Hb shows nothing about labs until Results is opened. O3 desktop summary has a recent-results/test-results tile.
7. **S1 – stale vitals look current.** "Latest vitals · LAST RECORDED 13 JAN 04:40" (11 months old for C, 8 months for
   A) looks the same as vitals from this morning: tiles, flags and sparklines at full strength; only the word "Last
   recorded" changes. No age ("11 months ago") and no warning tone. `config.staleVitalsHours` exists but only swaps the
   prefix.
8. S2 – medicine rows: the only action is **Stop** (red, first). No Renew / Change dose. Dose shows "650 Milligram".
9. S2 – inconsistent "add" affordances: pill under a list (Add medicine, Add diagnoses, Open notes), right-aligned text
   link in ALL-CAPS sub-heads (Care plan: CARE PLANS / UPCOMING ORDERS … Add / Book), button inside a "NOTE" alert box
   (Immunizations, Family), button top-right inside a card (Records). Four patterns for one job.
10. S2 – inconsistent empty states: "NOTE" alert boxes (Immunizations, Family, Medicines not recorded) vs plain grey
    line (Care plan subsections, Records) vs alert + button. Empty is not a warning; the NOTE box adds ~90 px each.
11. S2 – **episodes are invisible** unless one is open (badge). No list of past/open episodes on the summary; the
    header button opens a "start episode" sheet.
12. S2 – note preview shows the first 120 characters of the note ("Objective: Vitals (…): BP 120/80…" for B) instead
    of the Assessment/Plan the next clinician wants.
13. S3 – "Records (0)" on the summary vs "Scanned records and photos" in the note composer vs "Attachments" on
    desktop. Pick one name ("Records" is fine; use it everywhere).
14. S3 – Care plan card mixes PCP/proxy/specialists (care team) with plans/orders/visits. Long, with 6 empty subsections
    for a new patient.

### Vitals
15. S2 – same staleness problem on the Vitals screen's Latest vitals card (`chart/vitals-latest`).
16. S2 – vitals history tabs show "Temp 0", "SpO₂ 0" as tabs leading to empty lists; a count of 0 could be disabled or
    hidden behind "More".
17. Note (not ours): B's BMI 38.5 is flagged **Critical high**. That is the concept's critical range (data/knowledgebase),
    not UI. Handoff to the knowledgebase/lab-ranges owner.

### Results
18. **S1 – no "what's new" view.** Review today's labs = Results (1 tap) then scan every group for "Yesterday 05:55" /
    "Today" dates. 57 tests over 2 groups for A. Desktop has the same weakness, but on a phone scanning is slower.
19. **S2 – trend dead end.** Tapping **Trend** on a flagged Hb dated 17 Jun 2025 opens "No results for Haemoglobin in the
    last 12 months" + Show all (`I-result-trend.png`): the very value the user tapped is outside the default window.
20. S2 – "3 earlier flagged" chip uses the dashed neutral icon, same as "pending"; reads as a status, not history.
21. S3 – "1 tests" (no plural), "SHOWING 21 OF 21" eyebrow repeats the chip counts.
22. S3 – row history expands inline as a plain date/value list (`I-result-row.png`); no mini-chart, no flag per row.
    Fine, but inconsistent with the Trend sheet.

### Orders and medicines
23. **S1 – no Renew / Change dose.** The note says "To change a dose, stop the order and place a new one." Renew today
    = Stop (1) + reason (1) + confirm (1) + New order (1) + Meds (0–1) + search/pick (1) + dose, unit, route,
    frequency, duration pickers (~5) + Review (1) + Sign (1) ≈ **12 taps** + typing, and the dose is retyped from
    memory. O3 desktop has Modify / Renew / Discontinue / Order again in one overflow menu.
24. S2 – Orders list shows only active orders; no past orders and no "Order again". Medicines screen lists past meds
    (B shows two identical "Acetaminophen 1.0 Tablet …" rows) but has **no actions at all** (no Add, Stop, Renew,
    Order again) though the summary rows have Stop.
25. S2 – order rows: "650.0 Milligram Oral Thrice daily 30 Days <instructions> · orderer" in one run-on line; "Active"
    badge uses the dashed neutral icon; dates "3 Dec / until 2 Jan" OK.
26. S2 – picking a medicine that is already active (Amoxicillin for A) gives no "already active" note. Allergy list is
    shown at review only (drug–allergy checking is a deferred clinical rule, DEFERRED TASK-0020).
27. S3 – New order tabs are 40 px visual (hit area OK via ::after); Sets shows one demo set.

### Notes
28. S2 – the composer has no visit diagnoses (desktop visit note captures primary/secondary diagnosis with the note);
    diagnoses live in a separate summary sheet.
29. S3 – Notes list: no filter (mine / this visit / episode — episode chips come with TASK-0034 on Results/Orders, not
    Notes), all notes fully expanded.

### Allergies / problems / immunizations / programs / visits / forms
30. S2 – Allergies screen rows: allergen + category only; no reaction/severity/onset. Edit/delete via tap (ok).
31. S3 – Problems: good (active + resolved). No procedures / surgical history anywhere on the phone (desktop:
    Procedures).
32. S3 – Visits: good grouping. Encounters are not tappable to open what was recorded (Lab Results, Vitals).
33. S3 – Forms: good, explains removed panel buttons.
34. S3 – Programs empty state fine.

### Navigation
35. S2 – patient menu ("This patient"): Appointments, Edit patient details, Vitals history, Visits, Programs, Clinical
    forms, Bill and checkout, Message, Allergies, Problems, Medicines, Add to queue. Not grouped; clinical items are after
    admin items; Immunizations, Records, Family, Episodes are missing (only reachable by scrolling the summary).
36. OK – no desktop ↗ links left on chart screens; "Full system" only in the menu.

### Assistant (chart-scoped)
37. S3 – suggestions are write-oriented ("Record BP…", "Add a note…", "Open bill"). Read prompts a clinician uses on
    arrival are missing: "What changed since the last visit?", "Summarise today's labs".

### Dark / 360
- Dark theme: contrast and flags fine on all screens checked; sparklines visible. 360 px: no horizontal overflow; long
  test names wrap well.
- Touch targets: every visual < 44 px control found (36 px buttons, 24 px "Trend" flag link) has the kit ::after hit
  extension, except the inline **Trend** link (121×24 measured on the element; check its hit area in ui-tester).
  Kit doc says 44 px, ADR 0008 says 48 px; align `mobile-kit.md` §2 to 48.

## Tap counts (measured on A / C, from the summary)

| Job | Today | Target after plan |
|---|---|---|
| Review today's labs | 1 (Results) + scan all groups by date | 1 from summary "Latest labs" (0 to see them) / 2 with "New" chip |
| Record vitals | 2 (Vitals, Save) + typing | 2 (keep) |
| Renew a medicine | ≈12 + retype dose | 3 (Renew, Review, Sign) |
| Change a dose | ≈12 | 4 (Change dose, edit field, Review, Sign) |
| Write a note | 3 (Notes, Write note, Save) or 2 via Open notes | 2 (summary "Write note", Save) |
| Order a lab set | 7 (Orders, New order, Sets, set, Add, Review, Sign) | 6 (New order opens on last-used tab) |
| See a test's trend from a flag | 1 + Show all (1) when older than 12 months | 1 |
| See allergy severity | 2 (menu, Allergies) + tap row | 0 |

## Desktop O3 chart vs phone (what a clinician needs that the phone lacks)
Desktop nav: Patient summary, Vitals & Biometrics, Medications, Orders, Results, Visits, Allergies, Conditions,
Procedures, Immunizations, Attachments, Programs, Appointments, Billing history, Growth chart, Vitals history; side
rail: Order basket, Visit note, Task list, Clinical forms, Patient lists.

| Desktop capability | Phone today | Need |
|---|---|---|
| Medications: Modify / Renew / Discontinue / Order again | Stop only | **High** |
| Recent test results tile on summary | critical only | **High** |
| Past orders | none | Medium |
| Visit note with diagnoses | separate sheet | Medium |
| Procedures (surgical history) | none | Medium (read-only list) |
| Allergy reaction + severity in lists | name only | **High** (safety) |
| Results over-time table (panel view) | per-test history + trend | Low (phone pattern is fine) |
| Growth chart (children) | none | Medium for paediatrics; L |
| Patient lists (add to list) | none | Low |
| Task list (patient tasks) | app-wide Tasks only | Low |
| Billing history | Bill and checkout (current bill) | Low (non-chart) |
| Encounter detail from Visits | not tappable | Low |
