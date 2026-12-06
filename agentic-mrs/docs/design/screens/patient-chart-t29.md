<!--
This Source Code Form is subject to the terms of the Mozilla Public License,
v. 2.0. If a copy of the MPL was not distributed with this file, You can
obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
under the terms of the Healthcare Disclaimer in the LICENSE file.
Copyright (C) AgenticMRS contributors.
-->
# Patient chart: photo and details, episodes of care, care plan, family, notes by episode (TASK-0029)

Persona: clinician (doctor, nurse) on a phone, one hand, between patients. Data model: TASK-0031 / ADR 0009 (no new
UI-side storage). Build: `src/frontend/esm-agenticmrs-ui/src/patient-summary/` (identity-sheet, episode-sheet,
care-plan-*, family-section, ai-summary) and `screens/notes.component.tsx`. Tests: `t29-chart.test.tsx`,
`resources/t29-chart.resources.test.ts`, e2e `tests/e2e/specs/t29-chart.spec.ts`, `18-screens` entries `t29-*`.

Summary order (safety first, unchanged at the top): header → Safety alerts → Active medicines → Vitals → Active problems
→ **Care plan** → Immunizations → Notes → Records → **Family** → Contact details. No desktop link on the summary or
notes; the desktop is only the top-right menu "Full system".

## 1. Header avatar → "Photo and details" sheet
- **Purpose:** know it is the right person (photo) and fix identity/contact details without hunting through menus.
- **Data:** newest photo (O3 "Patient Identification Photo" complex obs, also shown on desktop), name, sex · age · DOB ·
  ID, phone, address, primary care provider.
- **Actions / taps:** avatar (1) → Take photo / Upload photo (1) → preview "Check it is the right person, then tap Save
  photo." → Save photo (1) = **3 taps, 1 write**. Name/sex/birth → Edit (1, opens the edit screen); phone/address →
  Edit (1, contact sheet); PCP → Add/Change (1, clinician search). Photos are resized on the phone (≤ 1024 px JPEG,
  removes camera EXIF) before upload.
- **States:** loading = skeleton square; no photo = initials; offline = "Offline. Connect to save a photo."; wrong
  type = "Only photos (JPG or PNG) can be used."; too big after resizing = "…larger than 5 MB. Take it again.";
  server error keeps the photo and says "Photo not saved…"; 403 "You don't have access to change the photo…".
  Deceased / no button: view only.
- **Components:** kit `Sheet`, `Avatar`, `Button`, `Alert`; `ContactEditSheet` (shared with Contact details);
  `CareRoleSheet`.

## 2. Episode of care (header button + sheet)
- **Purpose:** group a problem's notes and tests (pregnancy, chest-pain work-up, cancer treatment).
- **Data:** open episode (name, since date) as a header badge "Episode: … · since …"; in the sheet: what is in it
  (encounters by link or by dates), past episodes.
- **Actions / taps:** Episode of care (1) → optional name → Start date **defaults to today**, editable, never in the
  future → Start episode (1) = **2 taps, 1 write**. Open episode: change start date (Save date), End episode (date,
  default today), Start a new episode (ends the open one on the new start date, then starts: 2 writes on 1 confirm tap).
- **Rules:** one open episode at a time (the phone enforces it; the server accepts overlaps, seen live). New notes are
  linked to the open episode on Save (TASK-0031 H2); unlinked encounters are grouped by the episode's dates.
- **States:** loading skeleton; error + Try again; offline note; 400 "they overlap another episode"; 403 words.

## 3. Care plan card
- **Groups (each with its own Add where it is data):** Care plans (Add: type e.g. *Oncology care plan*, start date
  today, plan text, up to 5 goals; Mark completed) · Upcoming orders (active, not completed; Add → new order) ·
  Upcoming visits (open appointments from today; Book) · Health care proxy (Add/Change: anyone in the record) ·
  Primary care provider (Add/Change: clinicians) · Specialists and clinicians seen (care-team specialists + providers
  of the last 50 encounters; Add specialist).
- **Taps:** Add care plan (1) → type (1) → text → Save (1) = 3 taps; PCP: Change (1) → search → name (1) → Save (1).
- **States per group:** skeleton line; "No care plan yet." / "No orders waiting to be done." / "No appointments
  booked." / "No health care proxy recorded." / "No primary care provider recorded."; error + Try again per group.

## 4. AI summary (inside the care plan card)
- Label always visible: **"AI summary · check before use"**. One tap "Summarise with AI" (nothing leaves the phone
  before that tap). Four numbered lines (history, findings, impression, plan), "From <engine> · not saved to the chart."
- Through ai-gateway only (`/v1/chart-assist`, same grounding as "Draft with AI"); display only; never written to the
  chart, never copied into a note, kept in memory for the page only.
- States: skeleton lines; "AI is turned off on this server."; "The AI engine is not available right now…"; failed;
  offline "Offline. Connect to summarise."

## 5. Family
- **Data:** patients linked as parent, child, sibling, spouse, partner, grandparent, guardian… (relation tag on each
  row, counts by relation when there are several kinds), sex · age · ID, Deceased tag.
- **Actions / taps:** row (1) opens that person's chart; Link family member (1) → search name/ID → choose (1) → what
  they are to this patient (1) → Link (1) = 4 taps, 1 write; Unlink (1) → confirm (1), 1 write (void).
- **States:** "No family linked. Link a parent, child, sibling or partner who is also a patient here." + button;
  error + Try again; no matches "No other patient matches. Check the spelling or the ID."

## 6. Notes by episode
- With at least one episode: one collapsible card per episode (name, open since / dates, "N notes"), most recent
  first (the open episode, then by newest note), **first expanded**, others collapsed; "Not in an episode" for the
  rest. No episodes: the flat newest-first list as before.

## Copy
Clinician-facing, standard terms (episode of care, care plan, health care proxy, primary care provider). Errors say
what happened and what to do next. Colour is never the only signal (badges carry words).
