<!--
This Source Code Form is subject to the terms of the Mozilla Public License,
v. 2.0. If a copy of the MPL was not distributed with this file, You can
obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
under the terms of the Healthcare Disclaimer in the LICENSE file.
Copyright (C) AgenticMRS contributors.
-->
# Screens: Clinical forms (TASK-0026 P6)

Same recipe as P3–P5, with one difference: the phone does not render or save the form itself. It hosts the server's own O3 form engine (`@openmrs/esm-form-engine-app` 13.0.1 in the reference distro). The engine registers the extension `react-form-engine-widget` in `form-widget-slot`, and the phone mounts that slot the same way desktop's `esm-patient-forms-app` does. The schema (`/o3/forms/{uuid}`), its questions, rules, validation and the encounter POST all come from the server and the engine. The phone writes no clinical content and has no form logic of its own.

`@openmrs/esm-form-engine-lib` is not in this module's `node_modules` and was not installed (no registry access). The slot loads the engine the distro already serves, so nothing needs installing.

## Clinical forms (`/patient/:uuid/forms`, menu → This patient → Clinical forms)
- **Purpose / persona:** a clinician or nurse fills a structured form for the current visit (SOAP note, PHQ screening, ward admission…).
- **Data:** the forms the user may fill, A→Z. Each row shows the form name, its encounter type, and "last filled" (date) or "not filled".
  - The rules match desktop: published, not retired, not a component, and the user has the encounter type's edit privilege (or System Developer).
  - The phone adds one rule: the form must have an O3 JSON schema. HTML Form Entry forms are desktop only, and none are installed on this distro.
  - "Last filled" looks at the patient's encounters from the last `forms.recentDays` days (config, default 500, as desktop).
  - A search field appears above 8 forms.
- **Actions:** tap a row to open the form (`form.fill`). With `form.fill = 0` the rows are read only and a line says why.
- **No active visit:** the "No active visit" alert with **Start visit** (W-08), as on Vitals and Notes.
- **States:**
  - Loading: skeleton rows.
  - Empty: "No clinical forms are set up for you. Your clinic admin adds them in the form builder."
  - Error: blocking alert with **Try again**.
  - Offline: the AppShell banner; the list stays readable from cache.
- **Taps:** menu → Clinical forms → form = 3.

## Fill a form (`/patient/:uuid/forms/:formUuid`)
- **Layout:** the app bar shows the form name, then the patient header, then the engine card.
  - The engine's patient banner is off, because the phone header shows the patient.
  - The engine's inner fixed-height scroller is released, so the page scrolls once, as every phone screen does.
  - **Cancel / Save** sit side by side at the end of the form (the engine's own buttons).
- **Look:** `chart/forms.scss` restyles the engine's Carbon controls to Smoother (ADR 0004):
  - Carbon tokens are bridged; controls get soft corners and pill buttons.
  - Every input, radio and checkbox row, date button and accordion heading is at least 48 px (ADR 0008).
  - Question text follows the theme. The engine paints it black, which fails in dark mode.
  - Engine class names are hashed, so they are matched by their stable part (`[class*='__formBody___']`). After an engine upgrade the form still works; only the look may fall back to Carbon.
- **Hidden on the phone:** "workspace launcher" questions (+ Allergies, + Orders, + Immunizations, + conditions, + Appointments). They open desktop chart side panels, which the phone doesn't have. Tapping one throws inside the engine. The forms list says so; the phone has its own screens for these.
- **Save:** one tap on the engine's **Save**, which writes `POST /encounter` (obs in the active visit).
  - The engine refuses a second tap while saving. e2e checks a double tap = one POST.
  - The engine validates required fields and the server's concept limits.
  - After saving: the toast "{form} saved." and back to the list, which now shows "last filled" today.
- **Leaving:** **Cancel** or the app bar **Back** with answers asks "Discard this form?" (**Keep editing** / **Discard**). With nothing entered it leaves at once.
- **States:**
  - Visit loading: skeleton. Visit failed: alert with **Try again**.
  - No visit: "No active visit", and the Start-visit sheet opens once.
  - `form.fill = 0`: "Your account can't fill forms on the phone."
  - Offline before opening: "Offline. Connect to open the form. Forms are filled and saved online." The engine is not loaded.
  - Offline after opening: the answers stay, and a note says the form can't be saved until connected. The engine shows its own error on Save.
  - Engine load error: the engine's own "There was an error with this form" card with "Close this panel" (which returns to the list).
- **Taps:** 3 to open, then the answers, then Save = 4 + entry.

## Not on the phone yet (parity #16)
- Editing a form already filled (the engine supports `encounterUuid`; desktop opens it from the visit). ⬜
- HTML Form Entry forms. ⬜ (none installed)
- Filling offline / queued saves. ⬜

## Copy
New strings are in `translations/en.json`. "Clinical forms" is the desktop name. The desktop's "Forms (data entry)" clinic app is a different thing and keeps its ↗ link.
