# Screen spec: Vitals capture

Status: **draft** · Owner: humanizer · Build: feature agent (chart/vitals) · Test: ui-tester (`test-plan.md` §4)

## Purpose
A nurse records a full set of vitals **with one hand, two taps and no scrolling hunt**, and typos in critical values get caught before they reach the chart.

## Personas
Nurse (main), doctor. Front desk: no access (permission matrix). Patients: not in this phase.

## Extends
`@openmrs/esm-patient-vitals-app`, specifically the vitals & biometrics form/workspace. We keep its concept config, encounter type, BMI calculation,
and reference-range flagging (from concept numeric hi/lo normal, critical, absolute). We change only the phone layout, the input order and the critical-value confirmation UI.
**No clinical logic changes:** ranges and flags come from the concepts. This spec does not set any number.

## Layout
Opens as an O3 workspace, **full screen on phone**. Sticky compact banner (name · age · ID) and a one-line allergy reminder at the top ("Allergies: Penicillin (severe)") so safety context stays visible.

Field order (follows the typical bedside order; a single column; every field `NumberInput size="lg"`, `inputmode="decimal"`, steppers hidden):

| # | Field | Input | Unit shown (from concept) |
|---|---|---|---|
| 1 | Blood pressure | Two inputs on one row: systolic / diastolic. The keyboard "Next" key moves from systolic to diastolic | mmHg |
| 2 | Pulse | 1 input | bpm |
| 3 | Temperature | 1 input | °C (concept unit) |
| 4 | Respiratory rate | 1 input | /min |
| 5 | SpO₂ | 1 input | % |
| 6 | Weight | 1 input | kg |
| 7 | Height | 1 input (prefilled with the last height for adults, marked "From 12 Mar 2026". Editable) | cm |
| 8 | BMI | **Computed, read-only** | kg/m² |
| 9 | MUAC / notes | Optional, collapsed ("Add MUAC or note"). Only if configured | cm |

Each field shows: label · unit · last value as helper text ("Last: 128/84 · 2 days ago"). The last value is **not** prefilled except height. Prefilling would invite copying old values.

Bottom action bar (above the keyboard): **"Save vitals"** (primary) · "Cancel" (ghost, left).

## Validation and flags (UI behaviour on deterministic thresholds)
| Value is… | UI | Blocks save? |
|---|---|---|
| Inside normal | Nothing | No |
| Outside normal, inside critical | Inline icon + word "High"/"Low" next to the value (tokens §1.3) | No |
| Outside critical, inside absolute | Inline **critical check** under the field: "Critical high: 220 mmHg. Is this correct?" with `Checkbox` "Value is correct" (48 dp row) | **Yes, until confirmed** (+1 tap [J]) |
| Outside absolute range | Field error: "220 °C can't be right. Check the reading and enter it again." | Yes, must re-type |
| Not a number / empty required | Field error on save, focus moves to the first error | Yes |
| Systolic ≤ diastolic | Field error: "Systolic should be higher than diastolic. Check the reading." (whether this is a hard block is a clinical rule, see Handoffs) | Per clinical rule |

Partial sets are allowed (e.g. only BP and pulse), if the configured form allows them. At least one value is required: "Enter at least one vital sign."

## Actions
| Action | Control | Result |
|---|---|---|
| Save | `Button kind="primary" size="lg"` "Save vitals" | Saves the encounter. Toast "Vitals saved." Returns to summary with new values shown |
| Cancel with entries | `Button kind="ghost"` | Confirm sheet "Discard these vitals?" "Discard" (danger) / "Keep editing" |
| Confirm critical | `Checkbox` | Unblocks save. The confirmation is recorded if the backend supports it (Handoffs) |
| Expand optional fields | `Button kind="ghost"` | Reveals MUAC/notes |

## Tap budget (J4)
| Step | Budget | Justification |
|---|---|---|
| Open form | 1 | — |
| Enter values | 0 (typing + Next) | First field autofocused |
| Save | 1 | — |
| Critical value | +1 [J] | Typo protection on values that trigger clinical action |

## States
| State | What shows | Copy |
|---|---|---|
| Loading (concept config, last values) | Form skeleton. Fields are disabled until ranges load, because flags must be correct | — |
| Config failed to load | Error, no form | "Vitals form didn't load. Try again." |
| Empty (no previous vitals) | Helper text "No previous value" | — |
| Saving | Button `InlineLoading` "Saving…", inputs locked | — |
| Save failed (server) | `InlineNotification kind="error"` at top, entries kept | "Vitals not saved. The server did not respond. Your entries are kept. Try again." |
| Offline | Offline banner. Save queues the encounter (O3 offline sync). The summary shows the values with the tag "Waiting to sync" | "Offline. Vitals will be saved on this phone and synced when you're back online." |
| Sync conflict | Conflict screen (mobile agent) | "Someone else recorded vitals for this patient while you were offline. Keep both, or discard yours?" |
| No active visit | Sheet before the form: "Start a visit to record vitals?" "Start visit" / "Cancel" (+1 tap, needed because an encounter needs a visit, per O3 visit config) | — |
| Permission denied | The entry point is hidden on the summary. Direct link → message | "You don't have access to record vitals. Ask your clinic admin if you need it." |
| Session locked mid-entry | Login spec state E. Entries restored after unlock | — |

## Accessibility
- Every input has a visible label + unit, and its accessible name includes the unit ("Temperature, degrees Celsius").
- Flag words are announced politely when the user leaves a field: "Pulse 128, high".
- Critical check is `assertive` once.
- 200% text: BP row stacks systolic above diastolic. The bottom bar stays visible above the keyboard (only the primary is shown if the space is too small; Cancel moves to the top bar).
- Works with external Bluetooth keyboards and with number-pad-only entry.

## Components
Carbon: `NumberInput` (lg, `hideSteppers`), `Checkbox`, `Button`, `InlineNotification`, `InlineLoading`, `SkeletonText`, `Tag`.
O3: `esm-patient-vitals-app` vitals & biometrics form (workspace via `launchWorkspace`), workspace system, `showSnackbar`, offline sync queue.
New shared mobile components: `ClinicalInput` (label + unit + last value + flag), `CriticalCheck`, `BottomActionBar` (keyboard-aware).

## Implementation notes (TASK-0011, 2026-12-03)
Built at `agenticmrs/patient/:uuid/vitals` as a full-screen form in the shell. Ranges: patient-specific
`/conceptreferencerange?patient=&concept=` (backend + knowledgebase), compared with the same boundaries as O3
esm-patient-vitals-app; units from the range, shown through config `unitLabels`. Save = one `POST /encounter`
(`patient`, `encounterType` from config, session `location`, active `visit`, `obs[]`) only on the Save tap; toast "Vitals saved."
and back to the summary. Differences from this spec: BMI is **not** computed or saved (clinical formula; left to the chart);
no MUAC/notes; systolic ≤ diastolic is not checked (clinical rule pending); no active visit → Save disabled with "Open full
chart to start a visit" (superseded by TASK-0015 W-08, see below); offline → Save disabled ("Connect to save vitals"), no
offline queue; the critical confirmation is not stored (SEC-0083, needs backend support).

## TASK-0015 (W-08): start a visit on the phone
No active visit → the "Start a visit to record vitals?" sheet opens on arrival (J4.6, +1 tap): visit type choice rows
(config `visit.defaultVisitTypeUuid`, default "Facility Visit", pre-selected), "The visit starts now at {location}.",
Cancel / **Start visit**. `POST /visit {patient, visitType, location: session, startDatetime}` only on that tap; the form
then unlocks in place (visit lists revalidate). Cancel keeps the warning alert "No active visit" with a "Start visit"
button. Errors stay in the sheet ("The visit didn't start. Check your connection and try again." / 403 "You don't have
access to start visits. …"). No session location or offline → Start disabled with the reason. The assistant never starts
a visit: a vitals draft from the assistant arrives with the same sheet, and the human taps.

## TASK-0024: Vitals+ (configured groups)
**Field set = configuration.** `knowledgebase/clinical/flowsheet-fields.json` (draft) → `make kb-sync` → frontend config
`flowsheet` (served live in `agenticmrs-config.json`, no rebuild). Admins enable/disable (`enabled`) and reorder (`order`)
groups and fields; optional per-location `presets` limit the groups (dev: Outpatient Clinic = vitals, biometrics, glucose).
No config → the classic fields above. Concepts: `docker/initializer/concepts/agenticmrs-flowsheet.csv` (Initializer, `kb-check`
cross-checks uuids, datatypes and units).

| Group | Fields | Input | Computed (deterministic) |
|---|---|---|---|
| Vital signs, Biometrics | as above (backend ranges, critical check) | as above | — |
| Glucose (closed) | POC glucose · unit mg/dL ↔ mmol/L (segmented; each unit has its own concept + min/max) · Sample Fasting/Random | number + segmented + choice | — (no unit conversion) |
| Intake & output (closed) | Intake: Oral, IV, Other · Output: Urine, Drain, Emesis, Stool, Other (mL) | number + −/+ steppers (48 px, step 50) | "Last 24 h, with this entry: In · Out · Balance" (earlier obs in the window + this entry) |
| Mental status (closed) | GCS E/V/M (number buttons, chosen wording shown) · AVPU · Oriented to person/place/time/situation (Yes/No) | score / choice buttons (≥ 44 px, tap again clears, ✓ mark) | GCS total + band chip, only when E, V and M are all scored |
| CIWA-Ar (closed) | 10 items, 0–7 (orientation 0–4), anchor text for the chosen score | score buttons | total + band chip only when all 10 are scored; "n of 10 scored" otherwise |

Closed groups: one header button (`aria-expanded`), meta shows "n entered" or the total + band. Groups with a draft value
open by themselves; a blocking error inside a closed group opens it on Save. Values outside the configured min/max block Save:
"{{value}} can't be right. Enter a value from {{min}} to {{max}} {{unit}}." Tap budget: +1 per extra group opened, 1 per score item.
Save = the same single `POST /encounter`; GCS, CIWA-Ar and glucose are obs groups (items + total). Summary "Latest vitals"
adds tiles for configured `summary` values: glucose, I/O 24 h balance, GCS and CIWA-Ar totals with band word.
Assistant: `record_vitals` also takes `glucose` and fluid volumes (`oralIntake`, `ivIntake`, `urineOutput`, `drainOutput`,
`emesisOutput`) → always review tier (the form opens prefilled; unit/timing picked by the human). Scores are never filled by the bot.

## TASK-0089 (2026-12-25)
- The header uses the shared allergy chip (every state in words; it blocks nothing).
- "Check again" and "Record {section}" move the focus to the field to fill, but never away from a field the user has chosen
  meanwhile, and never after the screen is closed.
