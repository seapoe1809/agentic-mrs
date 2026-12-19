# Patient chart on the phone: vitals, results, orders (TASK-0030)

Owner approved 2026-12-06. Phone first: none of these screens links to the desktop chart; the only way to desktop is the menu's **Full system**. Data contracts: `harness/board/TASK-0031.md` "Handoffs" (H7 uploads, H8 custom metrics, H9 result groups, H10 order sets). Best-guess choices: `harness/board/DEFERRED.md` (2026-12-06 · TASK-0030).

## 1. Vitals (patient bar → Vitals)
- **Purpose:** see the latest vitals at a glance, then add only the section you need. **Persona:** nurse, clinician.
- **Order on screen:** patient header + allergies → alerts (assistant draft, save error, deceased, no visit) → **Latest vitals** card → sections.
- **Latest vitals card:** BP, HR, Temp, RR, SpO₂, Weight, Height, BMI (newest each), the server's flag as a word ("High", "Critical high") with colour, time of the newest reading in the head, **All readings** → Vitals history. Read only. Empty: "No vitals recorded yet. Add them below."
- **Sections** (knowledgebase `flowsheet-fields.json`, order and labels from there): Vital signs, Biometrics, Glucose, Intake & output, **Glasgow Coma Scale** (its own section now; was inside Mental status), Mental status (AVPU, orientation), CIWA-Ar, **Custom**. A location preset still limits the knowledgebase sections at that location (Custom is always shown when set up).
- **Each section:** a toggle head (chevron, title, live "2 entered" / score total + band) and an **Add** button (moss pill, 36 px visual, 48 px hit area). Under the head, the newest entry: "Last: GCS 14 (E4 V4 M6) · Today 09:12" + band badge; vital-sign sections say "Last recorded …" (values are in the card above). Add opens the section and puts the focus on its first field (one tap → typing).
- **Default open:** sections the knowledgebase marks not collapsed (Vital signs, Biometrics), and any with an assistant draft value.
- **Custom:** fields are the numeric members of the "Custom vital signs" concept set (config `customMetrics.setUuid`). Unit and normal range come from the concept; "Normal 300–600 L/min" hint; **High / Low** badge while typing; outside the concept's absolute range is blocked. Saved as plain obs in the same vitals encounter (one Save).
- **Admin "New metric"** (button `vitals.addMetric`, admin 1): sheet with Name, Unit, Normal low/high (optional), Allow decimals → **Create metric** = one new numeric concept + added to the set. Duplicate name, empty unit, low ≥ high are caught before sending. Errors: 403 "You don't have access to add metrics…", other: "Metric not created. Try again." + the server's reason.
- **Tap count:** record one GCS = Add (1) + 3 score taps + Save (1) = 5. Record one custom value = Add (1) + type + Save (1) = 2 taps.
- **States:** loading (skeleton for the first section), ranges failed (blocking error + Try again), latest failed (warning + Try again), offline (Save off with the reason), deceased (no form).

## 2. Results (patient bar → Results)
- **Purpose:** critical first, then everything by department; see what is still pending; add a result. **Persona:** clinician, nurse, lab.
- **Order on screen:** header → "Critical and latest first" (Show: All tests / Flagged only) → **Critical** list (never collapsed; each critical test is listed once, here) → collapsible groups **Chemistry, Hematology, Pathology, Radiology, Microbiology, Other** (headings = short names of the "Result groups" concept set, config `results.groupsSetUuid`; a test belongs to the group whose set holds it, at any depth; anything else is Other) → **Pending** (ordered, no result yet) → **Result files** (photos / PDFs) → source note.
- **Inside a group:** flagged first, then newest first. Head: chevron, name, "2 flagged" / "1 critical" badge, "6 tests". Open by default: groups with a flagged test and the group with the newest result.
- **Rows:** unchanged from TASK-0020/0027 (value, flag word, ranges, trend, tap for history, flag → trend sheet).
- **Pending rows:** test, "Ordered Today 08:10", orderer, "Awaiting result" / "In progress", STAT; **Enter result** (button `lab.enterResults`) → the same results sheet as the Laboratory screen (flag while typing) → Save = results on the order's encounter + order marked done.
- **Add result** (FAB, button `result.add`): sheet "Add a result" with three rows:
  - **Type the values** → "Which test?" (pending orders first, then search the orderable tests) → results sheet. Without an order the result is saved as ONE "Lab Results" encounter (config `results.encounterTypeUuid`), in the active visit if there is one.
  - **Take a photo** (camera) / **Upload a PDF** → file, "What is it?" (required) → **Upload**. Checks before sending: photo = JPG/PNG, PDF = PDF, ≤ 5 MB (server repeats). BUG-0211: a photo over 0.9 MB (config `notesAi.photoUploadMaxMb`) is resized on the phone (long side ≤ 2048 px, JPEG) before the check, "Preparing the photo…" meanwhile; HEIC is converted where the browser can decode it. Photo / PDF show only when the session holds Create Attachments + Add Observations + Add Encounters; without them Add result opens "Which test?" directly (1 tap less). Refusals: too large (413 / module size) "Not uploaded. The file is too large. Take the photo again, or split the PDF into smaller files."; unreadable / wrong type "Not uploaded. The file could not be read. Save it again as a JPG, PNG or PDF, then try again."; never the server's text. Stored as an attachment captioned "Lab result: …" (config `results.uploadCaptionPrefix`), listed under Result files; tap opens the file. The note says the values are not read from the file.
- **Tap count:** enter a pending result = 1 (Enter result) + type + 1 (Save). Photo = Add result + Take a photo + Take photo + type + Upload = 4.
- **States:** loading skeleton, error + Try again, 403 words, empty ("No lab results recorded for this patient." + Add a result), pending failed (warning + Try again), offline (Save/Upload off with the reason).

## 3. Orders (patient bar → Orders)
- **List:** groups **Labs, Meds, Other** by order type from config (Test Order, Drug Order; the "Other" concept and any other order type go to Other), newest first. An Other free-text order shows the clinician's words as its name. Stop as before. No desktop link; the note says "To change a dose, stop the order and place a new one."
- **New order:** tabs **Labs · Sets · Meds · Other**.
  - Labs / Meds as before (server lists only). No match → "Not listed? Order as Other" carries the typed words to Other.
  - **Sets:** order sets (core `order_set`). Pick one → its items with what each is ("Labs", "Meds · you add the dose", "Other") → **Add N to basket**. Medicines are never given a dose: they sit in the basket as "Needs dose details" with **Add dose** until the clinician fills the dose form.
  - **Other:** "Describe the order" (3–250 characters) + Routine/STAT. Placed as a Test Order on the CIEL "Other" concept with the words as instructions (config `orders.otherConceptUuid`, `orders.otherOrderTypeUuid`).
  - **Basket:** "Add to basket" under the form; the basket list (name, detail, set name, Remove / Add dose) under the card. **Review N orders** adds what is in the form too.
  - **Review and sign:** patient, visit, allergies, then each order's details ("Order 1", "Order 2", Remove). **Sign N orders** = ONE confirm, ONE encounter with every order. Blocked while a medicine needs its dose, and as before for offline / no visit / no provider record.
- **Tap count:** two labs = search + pick (1) + Add to basket (1) + search + pick (1) + Review (1) + Sign (1) = 5. An order set of 2 labs = Sets (1) + set (1) + Add (1) + Review (1) + Sign (1) = 5.

## Components
Kit `Section`, `List`, `ListRow`, `ChipFilter`, `Segmented`, `ChoiceList`, `Field`, `SwitchRow`, `Sheet`, `Button`, `Card`, `AlertBadge`, `Alert`; `ResultsSheet` (Laboratory), `LabTrendSheet`; new `LatestVitals`, `NewMetricSheet`, `AddResultMenu`, `TypeResultPicker`, `UploadResultSheet`, `ResultFiles` (`src/chart/`).

## Accessibility
- Every head is a real button with `aria-expanded`; Add buttons are named "Add Glasgow Coma Scale"; Enter result buttons "Enter result for C-reactive protein".
- Flags are word + colour (+ arrow on results); critical results are never behind a tap.
- 48 px hit areas everywhere (`18-screens` t30 entries); axe clean at 390×844 light (e2e 23).
