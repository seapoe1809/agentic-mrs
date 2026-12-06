# Clinical-standards pass (TASK-0027): lab flags + trend, Vitals+ rules, BMI, allergy words, deceased, one critical rule, AI-drafted notes

Source of the rules: `docs/research/2026-12-06-clinical-standards.md` including the owner's addendum (binding). Owner approved building them on 2026-12-06. Content in `knowledgebase/clinical/flowsheet-fields.json` stays `status: draft` until the owner signs it off for production.

## 1. Lab results entry: flag while typing (Laboratory → In progress → Enter results)
- **Persona:** lab technician, nurse. **Taps:** unchanged (0 extra). Tapping the flag is optional (+1, opens the trend inline).
- **Data:** the server's ranges for this patient (`/conceptreferencerange`, synced from `knowledgebase/labs/reference-ranges.json`; else the concept's own). Normal, critical and absolute ranges. No number lives in the code.
- **Rule** (`resources/lab-flags.ts`): outside the absolute range = impossible, blocked ("Check the value. The system accepts 0–500 10^3/uL.") → at or beyond critical = **↑↑ Critical high / ↓↓ Critical low** → beyond normal = **↑ High / ↓ Low** → Normal. Normal limits are inclusive. A one-sided range flags only its side. No range = "No reference range" (hint and flag). The flag appears 300 ms after typing stops.
- **Accessible name:** "Critical high. Show White blood cells trend". The arrow is aria-hidden. The word is always shown, so colour is never the only signal.
- **No call-back step** (owner). The server still stores its own interpretation on save, and the screens show the server's flag after that.
- **States:** loading (skeleton), test without fields (warning), offline (note, Save off), save failed (entries kept).

## 2. Trend for one test
- **Where:** the lab entry flag (inline under the field), and the Results screen. On Results, tap the flag under a test row; the trend opens in a sheet.
- **Window:** the last 12 months, up to 10 results (`lab.trendMonths`, `lab.trendMax`). "Show all" drops the window (first 100).
- **Chart** (`kit/charts TimeChart`): shown from 3 numeric results. With fewer, only the list is shown. The x axis is scaled by time, not spaced evenly. The shaded band is the current normal range, drawn only when the server has one ("Shaded: normal 3.5–5.1 mmol/L (current range from the lab system)"). Each flagged point is marked on its own: critical has a red point with a ring, abnormal an amber point. Absolute limits are never drawn.
- **List**, newest first, is the accessible version: value, flag word with arrow, and time.
- **States:** loading, error with "Try again", no results in the window (with "Show all").

## 3. Vitals+ (Record vitals)
- **Entry limits** (research §5, knowledgebase `min`/`max` on each vital field) apply on top of the server's absolute range. The phone uses the narrower of the two. Outside the limits: "{{value}} can't be right."
- **BP:** systolic must be higher than diastolic, or Save is blocked: "Systolic must be higher than diastolic. Check the order."
- **Glucose:** you can type 20–600 mg/dL or 1.1–33.3 mmol/L. The **LO** and **HI** buttons are for a meter that shows LO or HI. LO is stored as the lower limit with interpretation OFF_SCALE_LOW (fhir2 "<"); HI is the same at the upper limit. A comment records what the meter showed. Either needs the critical "Is this correct?" confirm. The summary tile reads "LO" or "HI" with a critical badge, never the limit number.
- **I/O:** 0–5000 mL per entry. Above 2000 mL in one entry (all fields except IV fluids) the screen asks "… Are you sure?" with a confirm box.
- **GCS:** each item has **NT** (Not testable). If any item is NT, no total and no band are shown or stored. The screen shows "GCS E4 V NT M6", and the group obs comment records "NT: V". When all three are scored: "GCS 15 (E4 V5 M6)" with the band. The summary tile shows the components under the total.
- **CIWA-Ar:** the full anchor text from the official form for every level, plus each item's prompt ("Ask …"). Bands stay 0–7 / 8–15 / ≥16. The text "Patients scoring less than 10 do not usually need additional medication" is help under the total only. It is not a rule.

## 4. BMI
- **Formula:** weight (kg) / height (m)², 1 decimal. Shown live in Biometrics. Adults may reuse the latest recorded height ("Height 160 from 1 Nov"). Children need a height from the same entry.
- **Categories:** cut-offs come from the knowledgebase `bmi.standards`. India uses Asian-Indian (23/25) by default; WHO (25/30) is also configured. Helper text names the active standard ("Asian-Indian cut-offs"). Under 18: "No adult BMI category under 18 years. Use a growth chart." Age unknown: no category.
- **Save:** the computed BMI is saved with the reading (desktop O3 does the same). It is not saved when outside 10–80, which shows "BMI … is unlikely. Check the weight and height."

## 5. Allergy words
- The safety strip's allergy block says **"Allergy alert"** (icon and colour unchanged), never "Critical". "Critical" now means only a lab critical result.
- **Reaction severity:** "Severe reaction", "Moderate", "Mild". "High risk" only for FHIR criticality = high.
- **Empty states:** "No known allergies" (recorded status) and "Allergies not recorded" (unknown) on the summary and on the Allergies screen.

## 6. Deceased
- The header badge reads "Deceased · 3 Dec 2026, 14:20". The time is shown only when one was recorded.
- **Hidden:** Record vitals and Start visit, on the summary, vitals history, vitals, notes, forms and new order. The vitals screen says "… is recorded as deceased. Vitals are not recorded." and has no form and no Save.
- **Kept:** Notes and Bill.

## 7. One rule for critical results (BUG-0005)
- A critical result counts inside a rolling window, `lab.criticalWindowHours`, default 72 h, on Summary, Results "Flagged only" and Today/Tasks/Patients/Queue. A later normal result does not hide it; it is shown alongside: "Serum potassium 7.3 mmol/L · Critical high · Today 08:33 · later 3.9 mmol/L (Normal) at Today 09:03".
- The Today tile, the Tasks heading and the "checked" lines say "last 72 h" instead of "today".

## 8. AI-drafted notes
- A note saved from an AI draft (chart-assist "Draft with AI", or an assistant draft) carries `AIAST: Drafted with AI assistant (<engine>)` in the note obs's own comment. This uses existing storage and no new concept, and it was verified live.
- **Compose:** before saving, the screen says "This note will be saved as 'Drafted with AI assistant · reviewed and signed by' you."
- **Lists and reader:** the Notes list, the summary timeline and the note reader show "Drafted with AI assistant · reviewed and signed by Dr X".
- **Not built:** FHIR meta.security AIAST, PDF export and the audit log (SEC-0132, DEFERRED).

## Components
`FlagBadge` and `TrendFlagButton` (word + arrow + colour, 48 px hit area), `LabTrendView`/`LabTrendPanel`/`LabTrendSheet`, `TimeChart`, `AiSignedLine`, and the `Alert` `word` prop. Hand-off: `ui-tester` reviews. Clinical content sign-off stays with the owner.
