# Screen spec: Patient summary (phone)

Status: **draft** · Owner: humanizer · Build: feature agent (chart) · Test: ui-tester (`test-plan.md` §3)

## Purpose
In one look, without a tap, tell the clinician **who this is, what could hurt them, and what is going on now**. Then offer the next action for
this visit (vitals, note, checkout) in the thumb zone.

## Personas
- Doctor and nurse: full summary.
- Front desk / biller: banner + visit status + "Checkout". Clinical sections are hidden per the permission matrix (Persona agent). The safety strip is still shown if their role may see allergies. That is a decision for the permission matrix (see Handoffs).
- Pharmacist / lab tech: banner + safety strip + their own section (later specs).

## Extends
- `@openmrs/esm-patient-chart-app`: chart shell, dashboards and extension slots. Phone layout = a single "Summary" dashboard.
- `@openmrs/esm-patient-banner-app`: banner (compact on phone).
- `@openmrs/esm-patient-allergies-app`, `esm-patient-flags-app`, `esm-patient-medications-app`, `esm-patient-conditions-app`, `esm-patient-vitals-app`, `esm-patient-tests-app` (results): their **summary widgets**, restyled through the shared mobile components. Data logic is unchanged.
- `@openmrs/esm-active-visits-app` / visit context: current visit and queue status.
- Later (Phase 3): AI chart summary card from `agenticmrs-cds`, placed **below** the deterministic sections.

## Data shown (priority order, top to bottom)

Above the fold at 360 × 800, 100% text: items 1–4 and the first 3 medicines.

1. **Patient banner (sticky, compact)**: full name · sex · age · DOB · patient ID. Visit status line: "OPD visit · started 09:12 · Waiting for doctor". Two identifiers are always visible while scrolling.
2. **Safety strip, never collapsible, never behind a tap:**
   - **Allergies**: every active allergy on its own line: allergen · reaction · severity word ("Penicillin · rash, wheeze · Severe"). Severe/life-threatening first. If more than 4, the first 4 show and "View all 6 allergies" appears. The count is always visible, and **all severe ones always show** whatever the count.
     - Three distinct states: allergies listed / "No known allergies" (recorded, with date) / "Allergies not recorded" + "Record" action.
   - **Critical results**: unacknowledged lab results outside the **critical** range (deterministic thresholds from concept reference ranges, loaded from `knowledgebase/labs/reference-ranges.json`): test · value · unit · status word · time. "K⁺ 6.9 mmol/L · Critical high · Today 08:15". Acknowledge action for clinicians.
   - **Patient flags** (`esm-patient-flags-app`): text + icon.
3. **Active medicines**: name · dose · route · frequency ("Metformin 500 mg · oral · twice daily"). Anticoagulants, insulin and other high-alert medicines are sorted first. Which drugs count as high-alert comes from a configured concept set (clinical config, handoff). The first 3 show, then "View all 7 medicines".
4. **Latest vitals**: one compact grid with value + unit + flag word for each: BP, HR, Temp, RR, SpO₂, weight, BMI, plus the time recorded ("Today 09:20 by Nurse R. Sample"). Abnormal and critical values use tokens §1.3. Stale vitals (> `{config}` hours) say "Last recorded 3 days ago".
5. **Active conditions / problems** (`esm-patient-conditions-app`): up to 5, then "View all".
6. **Recent results** (non-critical, last 7 days): test · value · flag word.
7. **Open episode of care / care plan** (later, `agenticmrs-episodes`): one line.
8. **AI summary card** (Phase 3, behind its kill switch): labelled "AI-generated · check before use", every statement linked to its source. It never repeats or replaces items 2–4. It is supporting text only.

## Actions
| Action | Where | Control | Persona |
|---|---|---|---|
| **Primary next step** (context-aware: "Record vitals" if none today for nurse, "Write note" for doctor, "Checkout" if the visit is ready for checkout and the user may bill) | Bottom action bar, right, full-width primary | `Button kind="primary" size="lg"` | All with privilege |
| Other actions (record vitals, write note, order, start/end visit) | "Actions" secondary button → bottom sheet list | `Button kind="secondary"` + sheet of 48 dp rows | Per privilege |
| Acknowledge critical result | On the critical row | `Button kind="tertiary" size="lg"` "Acknowledge" | Doctor / nurse (per matrix) |
| Record allergies | On "Allergies not recorded" row | `Button kind="ghost"` "Record" | Doctor / nurse |
| View item detail | Tap row | Whole-row target | All |
| Back to list | OS back / top-left | — | All |

Choosing the primary action is a UI rule based on visit/queue state and privilege. It **does not change clinical logic**.

## Tap budget (J3)
| Step | Budget | Justification |
|---|---|---|
| See safety info, medicines, vitals | 0 | — |
| Acknowledge a critical result | 1 [J] | Deliberate, logged clinical act |
| Go to next step (vitals/checkout) | 1 | — |

## States
| State | What shows | Copy |
|---|---|---|
| Loading | Banner first (from the list's cached row), then **safety strip loads on its own** with its own skeleton, then the other sections. Each section loads independently. | — |
| Safety strip still loading > 3 s | Skeleton stays + text, other sections may render below | "Loading allergies and alerts…" |
| Safety strip failed | **Blocking-style error in the strip** (critical `Alert`, `role="alert"`, never dismissible, see `../patterns/alerts.md`) + retry | "Allergies and alerts didn't load. Don't rely on this screen until they do. Try again." |
| Other section failed | O3 `ErrorState` inside that section only | "Medicines didn't load. Try again." |
| Empty sections | Distinct "none" vs "not recorded" (copy guide §3.2) | "No active medicines." / "Medicines not recorded." |
| New patient, no history | Safety strip shows "Allergies not recorded" (prominent) | "New patient. No history yet. Start by recording allergies and vitals." |
| Offline | Offline banner + "Saved at 09:42" stamp on every section (O3 offline patient data) | "Offline · showing data saved at 09:42. It may be out of date." Critical results: "Results since 09:42 are not shown." |
| Patient not saved for offline use | Message + back | "This patient isn't saved on this phone. Connect to open the chart." |
| Permission denied (whole chart) | Banner only + message | "You don't have access to this patient's chart. Ask your clinic admin if you need it." |
| Permission denied (one section) | TASK-0057: section head stays + one grey line, no Try again (a missing section reads as "nothing recorded"). REST 403 or FHIR "Privileges required"; a 401 is a sign-in problem and keeps the normal error. Safety strip, all reads refused: one info row | "Not available for your role." · strip: "Allergies and alerts are not available for your role. Ask a clinician if you need them." |
| Deceased patient | Banner badge "Deceased" + date (neutral `AlertBadge`), actions limited | — |

## Accessibility
- Landmarks: banner (`header`), safety strip (`region` "Safety alerts"), each section (`region` with heading). Headings are `h2` so screen reader users can jump between sections.
- Critical results are announced once on arrival (`assertive`): "1 critical result: potassium 6.9, critical high".
- 200% text: vitals grid becomes a list. Banner wraps to up to 3 lines and stays sticky only if it is ≤ 25% of the viewport height (otherwise it scrolls, with a compact name chip in the top bar).

## Components
Carbon: `Button`, `SkeletonText`, structured list rows (custom on phone, not `DataTable`). Look: Smoother (ADR 0004, `../tokens.md`): glass banner and bottom bar, soft cards, vitals as tiles with Fraunces numbers. Every alert, flag, empty, error and offline state uses the one alert pattern (`Alert` / `AlertBadge`, `../patterns/alerts.md`); allergies, critical results and patient flags are alert blocks inside one safety card.
O3: `esm-patient-chart-app` (dashboard + slots), `esm-patient-banner-app`, allergies/flags/medications/conditions/vitals/tests summary widgets, `EmptyState`/`ErrorState`/`CardHeader` from `esm-patient-common-lib`, `useConnectivity`.
New shared mobile components: `SafetyStrip`, `ClinicalValue` (value + unit + flag icon + word, tabular numerals), `BottomActionBar`, `ActionSheet`.

## Implementation notes (TASK-0011, 2026-12-03)
Rebuilt on the kit inside the app shell: glass app bar (name, back), identity card (avatar, sex · age · DOB · ID, active visit,
deceased), safety card first (0 taps), medicines as dense rows, latest vitals as KPI tiles (Fraunces value, friendly unit from
config `unitLabels`, backend flag as badge, sparkline of earlier readings), problems, "Open full chart". Bottom action bar:
Checkout / **Record vitals** (now the in-app vitals form, J4.1 = 1 tap). The "Actions" sheet is not built yet.

## TASK-0015 additions (W-08, W-10, W-16)
- Under the identity card (left-aligned, away from the bottom-right primary slot): **Add to queue** (when the patient has no
  open queue entry; sheet in `queue.md`), **Start visit** (no active visit; picker sheet) or **End visit** (active visit;
  confirm sheet "End this visit?" with "Keep visit open" as the primary, `POST /visit/{uuid} {stopDatetime}`).
- Identity card badge for each open queue entry: neutral "Waiting · Outpatient Triage".
- Active medicines are read through every FHIR page (W-07); if a page fails the section says "Not all medicine orders
  loaded (n read). An active medicine may be missing here." and never "No active medicines".

## Contact details (TASK-0020)
Last section of the summary, region "Contact details". Shows Phone (tap-to-call link) and the preferred address on one line, or
"No phone or address recorded." + "Add contact details". "Edit contact details" (secondary, sm) opens a sheet: Phone (type tel),
Address line 1, Address line 2, City or village, State, Postal code, Country. Save is enabled only when something changed; it
posts only the changed part: phone = POST person/{uuid}/attribute[/{uuid}] (type from config `patientDetails.phoneAttributeTypeUuid`,
core "Telephone Number"), address = POST person/{uuid}/address[/{uuid}]. A recorded phone can be changed, not removed (removing =
full chart). Errors: invalid phone "Use digits, spaces and + - ( ) only, at least 6 digits."; offline; 403 "You don't have access
to edit patient details…"; failed "…Your entries are kept. Try again." Hidden edit for deceased patients. Saved → toast "Contact
details saved." Taps: 2 + typing.


## Summary editing (TASK-0022, owner 2026-12-04)
Persona: doctor or nurse. Every write is one explicit **Save** in a bottom sheet (kit `Sheet`, Cancel left / primary right in the
thumb zone); opening a sheet writes nothing. After a save the summary revalidates through the provider-bound SWR mutate
(`resources/revalidate.ts`, BUG-0001) and a toast confirms. Add actions are hidden for a deceased patient. Each sheet:
offline note + Save disabled; 403 "You don't have access to record … Ask your clinic admin if you need it."; any other failure
"… not saved. Your entries are kept. Try again." with the server's own message under it.

| Section | Action | Sheet content | Write (verified live 2026-12-04) | Taps |
|---|---|---|---|---|
| Safety strip · Allergies | "Add allergy" (listed / NKA), "Record" (not recorded) | Allergen search over the drug/food/environment concept sets (or "Use '…' as written" + kind), reaction chips (multi) + Other reaction, Severity (Mild/Moderate/Severe, required), Comment. Duplicate allergen = warning, Save disabled. | `POST /patient/{uuid}/allergy` | 1 + search + 2–3 + Save |
| Safety strip · NKA | — | Recorded "No known allergies" (`patient.allergyStatus`) shows as a success alert, never as "not recorded". **Setting** NKA is not possible over REST on this stack: deferred (DEFERRED.md, W-15). | read only | 0 |
| Active medicines | "Stop" per row, "Add medicine", "Show all N medicines" (inline) | Stop: confirm sheet with optional reason, blocked reason (offline / no visit / no provider), server error. A stopped row shows "Stopped" with no Stop button. Add = New order form on "Medicine" (`orders/new?kind=drug`), Sign order there. | DISCONTINUE encounter (orders.resource, FHIR MedicationRequest id = order uuid) | Stop 2 · Add 1 + order form |
| Active problems | "Add diagnoses" | Several diagnoses in one sheet: each card = search (Diagnosis class) or "Use '…' as written" (not coded), Active/Inactive, Onset date (optional, not future), Remove; "Add another" (max 10). Save label "Save N diagnoses". Partial failure keeps only the failed cards ("1 saved. The ones below were not saved."). Already-listed = warning. | coded: FHIR `POST /Condition`; free text: REST `POST /condition {condition:{nonCoded}}` (fhir2 drops free text). Summary reads REST `/condition` so free text shows. | 1 + per diagnosis (search + pick) + Save |
| Immunizations (new section, after problems) | "Add immunization" | Vaccine list (answers of CIEL:984, "None" removed; filter when > 8), Date given (today, not future), Dose number (optional, hint "N recorded before" — no suggested dose, no schedule logic), Lot (optional). Needs an active visit (fhir2 files it in the visit): no visit = warning + Save disabled. | FHIR `POST /Immunization` (encounter = visit) | 1 + pick + Save |
| Notes (new section, after immunizations) | Tap a note; "All N notes" / "Open notes" → Notes tab | Newest first, first 5 (`summaryEditing.notesShown`); row = date · author + preview (Assessment first for clinician notes). Reader sheet shows the full note; structured notes by section heading. | read only | 1 to read |

States per section: loading skeleton, error + Try again, empty with the Add action, offline "Saved at" stamp, 403 on read =
"Not available for your role." (TASK-0057; was: section hidden). Region order is now: safety, medicines, vitals, problems, immunizations, notes, contact.
Config: `summaryEditing.*` (concept class, allergen/reaction/severity concepts, "Other" concept, vaccine concept reference,
notes shown). Components: `allergy-sheet`, `diagnoses-sheet`, `immunizations-section`, `notes-timeline-section`,
`medications-section` (stop/add), `edit-common` (save errors). Shared resource for TASK-0023: `resources/conditions.resource.ts`
(`searchDiagnoses`, `addConditions`).

## TASK-0036 Lane A (2026-12-07): safety-first fold, one section pattern
- **Bar** says "Patient summary" (no name, no crumb). The identity card's name is the `h2`.
- **Identity card** (`PatientHeader variant="full"`): avatar, name (wraps), "F · 28 y · DOB · ID", badges (visit, open
  episodes, queue), then ONE row of 36 px pills with 48 px hit areas: Add to queue, Start/End visit. The Episode button
  moved to the Episodes section. Measured 140–164 px at 360 px (A, C); a queued patient adds one badge row (B 194 px).
- **Safety card** (`safety-strip`): the "Safety alerts" heading is visually hidden (screen readers still jump to it).
  Compact rows (alert colours + icon, one trailing sm action): "Allergies not recorded · Record", "No known allergies ·
  Add allergy", allergy list ("Allergy alert", Allergies (n), Add), "No critical results in the last 72 h." as one OK
  line. Each allergy: **name**, severity badge (Severe = critical icon + word, Moderate = warning, Mild = neutral; High
  risk badge), then reactions; no severity = "Name · reactions". Accessible name: "Allergy, Penicillin, severe,
  anaphylaxis". Critical results and patient flags keep the full alert.
- **Order**: Safety · Active medicines · Latest vitals · Latest labs · Active problems · Episodes of care · Care plan ·
  Care team · Immunizations · Notes · Records · Family · Contact details.
- **One section pattern** (`components/section` `action` prop, kit `SectionHead action`): head = title (count) + at most
  one trailing sm Button (Add, Record, Write, Link, Edit, Start/Manage, All results, Order). Empty = `EmptyNote`, one grey
  line, never an alert box. Care plan sub-heads are sentence case. Care team (proxy, PCP, specialists and clinicians
  seen) is its own section (`CarePlanSectionView part="team"`).
- **Latest labs**: newest result day, flagged first (critical, then high/low/abnormal), max 5, value + flag word (arrow +
  word badge) + time; head meta "Today/Yesterday/7 Dec", action "All results"; rows open Results; "5 of 9 tests that
  day" line. Same request as the safety strip's critical-results fetch (no extra request). Empty: "No lab results
  yet." + Order (order.new).
- **Stale vitals** (older than `staleVitalsHours`): head meta = age in words ("10 months ago"), "Old" warning badge +
  "Recorded 13 Jan 04:40. Not today's values.", trend lines muted (values and flags not), Record in the head. Same badge
  and words on the Vitals screen's Latest vitals card.
- **Episodes of care**: open first ("Since 1 Dec 2026 · 1 note · 2 tests"), past behind "n past episodes"; tap = Notes
  `?episode=<uuid>`; head: Start (none open, episode.start) or Manage (opens the episode sheet).
- **Notes**: preview shows "Assessment: … · Plan: …" when present (structured, line or after a sentence end); head
  action Write (note.write) → composer; "All n notes" when more than shown.
- **Menu anchors**: `summary#immunizations|records|family|episodes` scrolls to `amrs-<name>` (scroll-margin under the bar).

### Compact banner on chart sub-screens (#14)
`PatientHeader` without avatar/visit action = compact: one glass line pinned under the app bar (fixed + in-flow
placeholder, because the screen is a CSS grid where sticky only spans the item's row), 58 px: avatar 36 px, name (one
line, ellipsis; full name in the accessible name), "F · 28 y · ID" (two identifiers), deceased badge, allergy chip (the
screen's own chip, else the banner's: severe allergies by name in a critical chip, else all names in a warning chip).
The whole name area is one link back to the summary (48 px).

### TASK-0036 follow-ups (2026-12-07): Active medicines rows
- Row: medicine name, dosing line ("650 mg · oral · thrice daily · 30 days"), one ⋮ button on the right (48×48,
  "Actions for <medicine>"). Safety badges (High-alert, Stopped) stay on the row, never behind the ⋮.
- ⋮ → bottom sheet: kicker "Active medicine", title = medicine, dosing line (+ High-alert badge), then Renew (primary),
  Change dose, Stop (→ "Stop this medicine?" confirm). Renew: 2 taps to Review and sign; nothing written before Sign.
- Head action: "Add" (sm, aria "Add medicine"). Empty: one grey line ("Medicines not recorded." / "No active
  medicines.") with the Add in the head, no NOTE box.
- Fold at 360×800 (patient A, 2 medicines): Latest vitals head at y 604–625, tab bar at 726.

## BUG-0079 (2026-12-15): visit actions in the thumb zone
- Start visit / Add to queue / Send to… / Finish visit (and Checkout with no visit, Record allergies while not recorded)
  moved from the identity card to an **action dock** above the patient bar; primary last. Rules and states:
  `../patterns/thumb-zone.md`. The safety strip keeps "Allergies not recorded · Record" at the top (0 taps to see).
- Add allergy is a full sheet with Save docked in the footer.

## BUG-0087 (2026-12-16): nothing above the safety strip moves; the dock never relabels in place
- **Identity card** = avatar, name, "F · 28 y · DOB · ID", deceased badge only (all from the patient read; its skeleton
  has the same padding). The lines that load later moved to a card **under the safety strip**: visit badge ("Facility
  Visit · started …"), open episodes, queue badge, Inpatient line, Problems / Programs line, Parent/guardian line. The
  card is not shown when it has nothing.
- **Safety strip placeholder** = three 44 px rows (allergies, critical results, flags), the size of a typical strip; the
  slow note ("Loading allergies and alerts…") replaces the first row's bar.
- **Dock**: skeleton row until patient, allergies + status, visit, queue entries (and history for Checkout) have answered;
  later changes ignore taps for 500 ms and fade in. Rules: `../patterns/thumb-zone.md` "Stable actions".

### BUG-0087 round 2 (verify7): layout shift under the strip, 2-line names; BUG-0090
- **Below the strip appears in one frame.** The strip's real height depends on the data (0-n allergy rows, the
  "Checking patient flags…" row, critical rows, acknowledgements), so no placeholder can match it. Instead, nothing under
  the strip is in the layout while it can still change: the context card and every section are mounted (their reads run)
  but `display: none` until patient, allergies + status, critical results (+ acknowledgements when there are any),
  flags, medicines, vitals, problems, visit, programs, episodes and a child's guardian read have answered. Then they
  appear in one frame (`display: contents`). Appearing is not a layout shift; moving is. Meanwhile one short line under
  the strip: "Loading medicines, vitals and problems…" (`role="status"`; small, so its own move costs < 0.03).
  Latched per patient; shown at once for a deep link (`#section`, `?open=`); shown after 6 s whatever still loads.
  Still possible after that: small single shifts from step-2 lines (queue badge, inpatient line, dosing lines).
- **Identity card**: the text column always reserves 2 name lines + 1 meta line, loaded or skeleton: same height for
  1- and 2-line names (about 88 px). BUG-0098 (supersedes the 2-line clamp): the name is never clamped or cut; a 3-line
  name (rare at 100 %, common at 200 %) grows the card. Line heights and the reservation are `max(<px at 100 %>, <em>)`
  (name 23 px / 1.21 em, meta 18 px / 1.38 em, column 64 px / 4.92 em at a 13 px column font), so the 100 % geometry is
  unchanged and at 200 % name and meta grow together and never overlap. Same for the strip's row kicker (18 px / 1.5 em)
  and the alert word (22 px / 1.83 em).
- **Dock (BUG-0090)**: the reads the dock and strip depend on keep their last data for this patient while SWR has none
  for a moment (`useLastAnswered`: data only, never an error, never across patients), and the dock's "answered" state is
  latched per patient. A revalidation never shows the skeleton row again.

### BUG-0087 round 3 (verify9): medicines first; BUG-0091 dock fallback; BUG-0092 deep links
Orchestrator decision: medicines are safety information; the round-2 hold made them wait 2.1 s (adults) / 3.9 s
(children) on slow 3G. Spec now:
- **Slots, top to bottom.** Under the strip: `meds` (Medicines) → `vitals` (Latest vitals + flowsheet tiles) → `lists`
  (Growth, Latest labs, Problems) → `rest` (context card, then everything below the fold). A slot appears when its own
  reads have answered **and** every slot above it is shown. Medicines need only the strip to be decided (patient,
  allergies, their status when the list is empty, critical results, acknowledgements when there are critical results)
  and the medicines read. Not waited for: flags, vitals, problems, visit, programs, episodes, queue, inpatient, guardian.
  Target: medicines ≤ ~0.3 s after their own read on slow 3G (verify9 timings: allergies 2.30 s / meds 2.27-2.35 s).
- **Context card moved after the first sections** (after Problems). Its late lines (visit, queue, inpatient, guardian)
  push only what is below it (below the fold for most patients). The `rest` slot waits for visit, programs, episodes,
  guardian, queue entries and the inpatient read, at most 6 s.
- **Flags row kept.** If a slot showed while flags were loading, "Checking patient flags…" becomes **"No patient
  flags"** (same 44 px row) instead of disappearing, so the medicines under the strip do not jump up. Flags that answer
  first: no row, as before.
- **Held note**: one line under the last shown slot ("Loading medicines, vitals and problems…" → "Loading vitals and
  problems…" → "Loading results and problems…" → "Loading visit details and the rest of the summary…"). Each is a new
  element in place of the next slot, so it appears rather than moves.
- **Deep links** (`#section`, `?open=`): every slot at once, when all four are ready (6 s at most), and the scroll to
  `#section` starts only then (`useScrollToSectionHash(hash, settle, enabled)`); `?open=` sheets open at once (portals).
- **Dock fallback (BUG-0091)**: after 6 s (`DOCK_MAX_MS`) the skeleton row goes; the buttons whose facts are known show
  (Start / Finish visit need the visit read; Send to / Add to queue the queue entries; Record allergies the allergies and
  status; Checkout the visit and history reads). Patient unknown: no row. A button added later re-arms the 500 ms guard.
- **BUG-0093 (verify10)**: the dock's facts are all step-1 reads now: the queue entries are sent right after the 8
  safety reads (they answered at ~6.3 s on slow 3G from step 2, just after the 6 s fallback, so the primary changed
  "Finish visit" → "Send to…" 0.3 s after paint). The fallback is **10 s** (`DOCK_MAX_MS`), counted from when the
  dock's last read started (= the first render, since all are step 1), so only a read that really hangs reaches it.
- **BUG-0094 (`?open=` sheets)**: the sheet's code `import()` starts at route parse (the loading shell, or the summary's
  first render), before any summary read; steps 2 and 3 wait until the sheet is on screen (≤ 6 s), then everything
  loads at once. Goal on slow 3G: the sheet opens with the safety facts, not ~12.7 s after mount.
- **Identity card, exact**: name 19 px / 23 px line, meta 18 px line, set with higher specificity than the shared
  `.identityName` (20 px / 1.2 = 24 px lines won before, so 2-line names were 66.2 px against 63.8 px reserved). Column
  reserves 2 × 23 + 18 = 64 px, skeleton and loaded card alike.
