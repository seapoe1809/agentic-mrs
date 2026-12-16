<!--
This Source Code Form is subject to the terms of the Mozilla Public License,
v. 2.0. If a copy of the MPL was not distributed with this file, You can
obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
under the terms of the Healthcare Disclaimer in the LICENSE file.
Copyright (C) AgenticMRS contributors.
-->
# Screen: Vitals history (parity #3, polish pass 2026-12-05)

Desktop has a vitals and biometrics table with charts. The phone shows one vital at a time as a list, newest first. Read only.

- **Route / entry:** `/patient/:uuid/vitals/history?vital=<key>`.
  - Summary → tap a vitals tile (opens that vital).
  - Summary → **All readings** under the tiles.
  - Menu → This patient → **Vitals history**.
- **Persona:** clinician or nurse checking a trend before acting ("was the BP high last week too?").
- **Data (all from the server):**
  - FHIR `Observation?patient&code=<config vitals concepts>&_sort=-date`, followed page by page (`paging.listMaxPages`).
  - Value and unit come from the obs. Units are shown through the `unitLabels` display map.
  - The flag is the server's interpretation, shown as an icon + word (High, Critical low…). The phone never computes a flag.
  - BP pairs systolic and diastolic by encounter. A missing half shows "–".
  - The normal range comes from the server's patient-specific `/conceptreferencerange` (fed by the knowledgebase). If none exists the screen says "No normal range is set for this patient." It never shows a guessed range.
- **Layout:**
  - Patient header.
  - Vital chips (BP, HR, Temp, RR, SpO₂, Weight, Height, BMI), each with a count.
  - Section titled with the full vital name and the reading count.
  - Card with a trend line (last 12 readings) and the normal range line.
  - List rows: the reading as the title, the time underneath, and the flag badge on the right.
- **Taps:** summary → one tile = 1 tap to that vital's history. Switching vitals = 1 tap.
- **States:**
  - **Loading:** skeleton list.
  - **Error:** "Vitals history didn't load. Try again." with Retry.
  - **Empty (patient):** "No vitals recorded for this patient yet." with **Record vitals** (button `vitals.record`, not shown for a deceased patient).
  - **Empty (one vital):** "No temperature readings recorded."
  - **Capped list:** "Showing the first N of M."
  - **Offline:** AppShell banner; cached readings stay visible.
  - **Refreshing (BUG-0082):** the screen asks the server for the newest readings when it opens on a cached list, when
    the app comes back into focus (at most every 10 s) and on **Check again**. Rows already shown stay, with
    "Checking for new readings…" (role status) above them; a cached empty list shows the skeleton, never "No vitals
    recorded"; one vital with no rows says "No temperature readings yet. Checking for new readings…".
  - **Empty (patient)** also offers **Check again** (secondary) next to Record vitals.
- **Components:** AppShell, PatientHeader, ChipFilter, Section, Card, Sparkline, List/ListRow, AlertBadge, SkeletonList, SectionError, EmptyLine, ListCapNotice.
- **Code / tests:**
  - `chart/vitals-history.component.tsx`, `resources/vitals-history.resource.ts`.
  - jest: `chart/vitals-history.test.tsx` (7 tests), `bug-0082.test.tsx` (stale first page, refresh, focus) plus a tile-tap test in `patient-summary/sections.test.tsx`.
  - e2e: `tests/e2e/specs/19-vitals-history.spec.ts`.
