# Clinical standards research: lab flags, trends, GCS, CIWA-Ar, entry limits, critical results

Date: 2026-12-06 · Status: reference (research only; no code, knowledgebase or config changed)
Requested by: owner standing rule "open questions → research the industry standard online, cite it, build on it" (`harness/board/DEFERRED.md`, 2026-12-06).
Inputs read: `harness/board/DEFERRED.md`, `harness/board/BUG-0005.md`, `knowledgebase/clinical/flowsheet-fields.json` (draft), `knowledgebase/labs/reference-ranges.json`.

Clinical content below is still clinical logic under CLAUDE.md: building it follows the owner's 2026-12-06 decisions, but anything that changes `status: draft` → `approved` in the knowledgebase needs the owner's sign-off.

Confidence key: **[standard]** = a published standard or the instrument's own text says so · **[common]** = widely used convention, several sources agree · **[judgement]** = no published standard found; a reasoned default, owner may override.

---

## 1. Lab result flags at entry and display

### Recommended answer (ready to build)

**Codes to store** (FHIR `Observation.interpretation`, code system `http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation`, OID 2.16.840.1.113883.5.83) **[standard]**:

| Code | HL7 display | When (numeric result) | Phone label | Symbol |
|---|---|---|---|---|
| N | Normal | inside normal range | (no flag; "Normal" in the accessible name) | none |
| L | Low | below normal low | **Low** | ↓ |
| H | High | above normal high | **High** | ↑ |
| LL | Critical low | at/below critical low | **Critical low** | ↓↓ |
| HH | Critical high | at/above critical high | **Critical high** | ↑↑ |
| A | Abnormal | non-numeric result outside expected (e.g., "Positive" where "Negative" expected) | **Abnormal** | ! |
| AA | Critical abnormal | non-numeric critical | **Critical** | !! |
| `<` / `>` | Off scale low / high | below/above the method's measurable range (e.g., glucometer "LO"/"HI") | **Below measurable range** / **Above measurable range** | — |

HL7 defines LL/HH as "below/above a reference level at which immediate action should be considered for patient safety" (synonym "panic limits"); A/AA "typically apply to non-numeric results". LU/HU ("significantly low/high, not yet critical") exist but are not needed. OpenMRS core stores these on `obs.interpretation` (enum NORMAL, LOW, HIGH, CRITICALLY_LOW, CRITICALLY_HIGH, ABNORMAL, CRITICALLY_ABNORMAL, OFF_SCALE_LOW/HIGH, …; verify names against the core version in the distro), which fhir2 maps to the codes above.

**Precedence:** absolute (block) → critical → abnormal → normal. A value that meets a critical limit is shown only as critical, not also as high/low.

**Which limit does what** (matches OpenMRS concept reference ranges: *absolute* limits are used for validation, *critical/normal* only for flagging) **[standard for OpenMRS]**:
- Outside `absolute` → **cannot be saved** ("This can't be right — check the value and units"). This is the entry hard stop.
- Outside `critical` → saves; red "Critical high/low" flag shown at entry (before save) and everywhere after.
- Outside `normal` → saves; "High/Low" flag.

**When only some ranges exist** **[standard/common]**:
- No normal range → **no H/L flag and no invented range**. Show "No reference range" in the detail view. (ARUP: "Tests with a numeric result type for which no reference interval is defined … do not trigger any flags"; O3 design: "Ranges should NOT be generated or suggested if they are not explicitly specified", and absolute limits must never be shown as a normal range.)
- One-sided range (e.g., creatinine `critical: [null, 600]`) → flag only on the side that exists; never infer the other side.
- No critical range → the highest flag possible is H/L.
- Boundary: treat range limits as inclusive of normal (value equal to the upper normal limit = Normal) **[judgement — HL7/FHIR do not mandate; matches typical LIS "greater than upper limit" wording in ARUP]**. Critical limits: value equal to the critical limit = critical (safer side).

**How to show the flag** **[standard for accessibility; common for EMR pattern]**:
- Never colour alone (WCAG 2.x SC 1.4.1, Level A). Use **word + symbol + colour**, e.g., red chip "↑↑ Critical high", amber/neutral chip "↑ High". O3's design guidance asks for "2 different visual indicators" for abnormal results and arrows (↑/↓, ↑↑/↓↓ plus red outline for critical).
- Accessible name of the row must include the flag and range, e.g., "Potassium 7.3 millimoles per litre, critical high, normal 3.5 to 5.1". (Relates to BUG-0009: badge missing from accessible name.)
- Avoid a lone "!" as the critical marker (SAFER/CAP Today commentary cites a vendor's exclamation-point flag as a hazard); always pair with the word.
- Show the reference range next to the value (ARUP: the interval "automatically appears next to the test result"). Physicians must still review unflagged results (ARUP): don't hide normal results by default.

**At entry (phone lab results sheet, owner-approved 2026-12-06):** compute the same flag client-side from the same knowledgebase-synced range as the server, show it as the value is typed (debounced), tapping the flag opens the trend (§2). Server-side interpretation on save remains the source of truth; if client and server disagree, show the server's.

### Rationale
HL7 codes are what fhir2/OpenMRS already store; using exactly these keeps FHIR export and the Summary/Results/Today views consistent. Word + symbol satisfies WCAG and colour-blind users and is what ARUP/O3 do.

### Variants
- ARUP and many LIS reports use a single "C" (critical) flag instead of HH/LL. Display "Critical high/low" is clearer and maps 1:1 to HL7.
- Some EMRs show "H*"/"L*" or "HH"/"LL" letters only; acceptable on desktop tables, too terse on the phone.

### Citations
- HL7 Terminology, v3 ObservationInterpretation code system — https://terminology.hl7.org/7.0.0/CodeSystem-v3-ObservationInterpretation.html
- ARUP Laboratories, "Charting Reference Intervals and Flagging Abnormal Results", ARUP-INFO-3007 Rev 2, Oct 2021 — https://www.aruplab.com/files/resources/testing/ChartRefInterFlagAbnorm.pdf
- OpenMRS, "O3 Test & Lab Results MVP and Version 1" (design rules) — https://openmrs.atlassian.net/wiki/spaces/projects/pages/26938045
- OpenMRS, "Concept Ranges For Different Factors – Technical" (absolute = validation; critical/normal = UI flags) — https://openmrs.atlassian.net/wiki/spaces/docs/pages/179503243/Concept+Ranges+For+Different+Factors+-+Technical
- W3C, Understanding WCAG 2.2 SC 1.4.1 Use of Color — https://w3.org/WAI/WCAG22/Understanding/use-of-color.html
- ONC SAFER Guide: Test Results Reporting and Follow-Up (2024 update) — https://www.healthit.gov/sites/default/files/topiclanding/2025-01/8.%20Test%20Results%20Reporting%20Final.pdf ; CAP Today commentary on the guide — https://www.captodayonline.com/guidance-aims-for-safer-use-of-lab-data-in-ehrs/2/

---

## 2. Lab trend display

No standard fixes the number of prior results or a time window; EHRs let the user change the range. The evidence that exists is about *how* to draw it.

### Recommended answer **[judgement built on the evidence below]**
- Tap a flag (or a test row) → trend sheet for that one test.
- **Default window:** last 12 months, **up to 10 most recent results**; "Show all" extends to every stored result. Newest first in the list under the chart.
- **Fewer than 3 results → table only** (no chart). Torsvik et al. found graphs lose usefulness with few samples.
- **Chart:** line with points, x = actual date/time (not evenly spaced), y = value with units. **Shaded band = current normal range** (only if a normal range exists; no band otherwise, per §1). Do not draw absolute limits.
- **Every out-of-range point is marked individually** (filled/coloured point + flag on tap), not left to the band alone: in the same study, reference-shaded sparklines made readers judge results "within reference ranges" more often, i.e. they under-detected abnormal values.
- One test per chart (no shared axis across tests: a haemoglobin drop disappears on a scale shared with platelets).
- If the range changed over time (age/sex criteria), shade the current range and say so ("Range shown: current adult range").
- Accessible alternative: the result list under the chart is the accessible version (each row with value, date, flag).

### Citations
- Torsvik T, Lillebo B, Mikkelsen G. "Presentation of clinical laboratory results: an experimental comparison of four visualization techniques." JAMIA 2013;20(2):325–331 — https://pmc.ncbi.nlm.nih.gov/articles/PMC3638193
- OpenMRS O3 Test & Lab Results design (trendline shows only the unit when no normal range) — https://openmrs.atlassian.net/wiki/spaces/projects/pages/26938045
- ONC SAFER Test Results guide (results "easily accessible, clearly visible (and not easily overlooked), and understandable") — link in §1

### Variants
- Window "since admission" for inpatients; "last 5 results" sparkline on desktop flowsheets. Owner may prefer 6 months / 5 results on small screens.

---

## 3. Glasgow Coma Scale (GCS)

### Recommended answer
**Item wording (2014 update, official site)** **[standard]** — draft is almost exact; small fixes:

| Item | Score | Official term | Draft now | Change |
|---|---|---|---|---|
| Eye opening (E) | 4 / 3 / 2 / 1 | Spontaneous / To sound / To pressure / None | same | add **NT** |
| Verbal (V) | 5 / 4 / 3 / 2 / 1 | **Orientated** / Confused / Words / Sounds / None | "Oriented" | optional: "Orientated" (official UK spelling; "Oriented" acceptable for US English locale); add **NT** |
| Motor (M) | 6 / 5 / 4 / 3 / 2 / 1 | **Obey commands** / Localising / Normal flexion / Abnormal flexion / Extension / None | "Obeys commands" | minor wording; add **NT** |

**Not testable** **[standard — glasgowcomascale.org FAQ]**:
- Each item gets a **"Not testable (NT)"** option (e.g., verbal when intubated/tracheostomy; eye when closed by swelling; motor when paralysed/sedated). Optional reason field.
- "Do not use number '1' to record missing component; use 'NT'".
- "Do not report a total score when a component is Not Testable" → **no total, no band** when any item is NT. Display as **"E2 V NT M5"**.
- Always display the components, not just the sum ("the three responses … should always be described rather than the sum Score alone"). Display format: **"GCS 13 (E3 V4 M6)"**.
- Storage: store NT as a coded answer on the item concept (not a number), and leave the total concept empty.

**Bands** **[common; these are traumatic brain injury severity bands]**: 13–15 mild, 9–12 moderate, 3–8 severe — draft matches. Recommendation: label as **"GCS ≤ 8"**-style bands with the TBI words only where the context is head injury, or keep the words but add the score; do not use "Mild" with `level: info` styling in a way that suggests "normal": 15 is normal, 13–14 is already impaired **[judgement]**.

### Variants
- US practice: intubated patients charted with a "T" suffix (e.g., "GCS 8T" or "E2 VT M5"); some trauma registries impute verbal. The official GCS site recommends NT and no total; MDCalc distinguishes "Glasgow Coma Score" (total, only when all testable) vs "Glasgow Coma Scale" (components). Recommend NT; optionally render "VT" when the NT reason is "intubated" if US users ask.
- Paediatric GCS has different verbal/motor terms — not in scope; don't apply adult wording to young children.

### Licensing
- The GCS itself is freely used clinically. The glasgowcomascale.org site's charts, aids and translations carry their own terms of use — use our own layout and the plain terms; check the site's terms before copying its graphics or translations. **[licensing-sensitive: check]**

### Citations
- Glasgow Coma Scale official site, "What is GCS" (2014 terms) — https://www.glasgowcomascale.org/what-is-gcs/
- Glasgow Coma Scale official site, FAQ (NT, no '1', no total) — https://www.glasgowcomascale.org/faq
- Teasdale G et al. "The Glasgow Coma Scale at 40 years: standing the test of time." Lancet Neurol 2014;13:844–854 — https://eprints.gla.ac.uk/96329
- Teasdale G. "Forty years on: updating the Glasgow Coma Scale." Nursing Times 2014;110(42):12–16 — https://www.ovid.com/journals/nrtm/pdf/00006203-201410150-00029~forty-years-on-updating-the-glasgow-coma-scale
- MDCalc, GCS (score vs scale when NT) — https://www.mdcalc.com/calc/64/glasgow-coma-scale-score-gcs

---

## 4. CIWA-Ar

### Recommended answer
**Instrument facts** **[standard — Sullivan et al. 1989 form as reprinted by ASAM]**: 10 items; 9 scored 0–7, "Orientation and clouding of sensorium" 0–4; **maximum 67**. The form also records pulse (1 min) and BP (not scored). The form states: **"The CIWA-Ar is not copyrighted and may be reproduced freely."** (Licence: OK to embed; cite Sullivan 1989.)

**Draft gaps to fix (official anchors missing or shortened in `flowsheet-fields.json`):**

| Item | Official anchors (score: text) | Draft issue |
|---|---|---|
| Nausea and vomiting | 0 no nausea and no vomiting · 1 mild nausea with no vomiting · 4 intermittent nausea with dry heaves · 7 constant nausea, frequent dry heaves and vomiting | ok (2,3,5,6 unlabeled on the form too) |
| Tremor (arms extended, fingers spread) | 0 no tremor · 1 not visible, but can be felt fingertip to fingertip · 4 moderate, with patient's arms extended · 7 severe, even with arms not extended | ok |
| Paroxysmal sweats | 0 no sweat visible · 1 barely perceptible sweating, palms moist · 4 beads of sweat obvious on forehead · 7 drenching sweats | ok |
| Anxiety | 0 no anxiety, at ease · 1 mildly anxious · 4 moderately anxious, or guarded, so anxiety is inferred · 7 equivalent to acute panic states as seen in severe delirium or acute schizophrenic reactions | 4 and 7 shortened — use full text |
| Agitation | 0 normal activity · 1 somewhat more than normal activity · 4 moderately fidgety and restless · 7 paces back and forth during most of the interview, or constantly thrashes about | 7 shortened |
| Tactile disturbances | 0 none · 1 very mild itching, pins and needles, burning or numbness · **2 mild itching, pins and needles, burning or numbness · 3 moderate itching, pins and needles, burning or numbness** · 4 moderately severe hallucinations · **5 severe hallucinations · 6 extremely severe hallucinations** · 7 continuous hallucinations | **2, 3, 5, 6 blank in draft** — fill |
| Auditory disturbances | 0 not present · 1 very mild harshness or ability to frighten · **2 mild harshness or ability to frighten · 3 moderate harshness or ability to frighten** · 4 moderately severe hallucinations · **5 severe hallucinations · 6 extremely severe hallucinations** · 7 continuous hallucinations | **2, 3, 5, 6 blank** — fill |
| Visual disturbances | 0 not present · 1 very mild sensitivity · **2 mild sensitivity · 3 moderate sensitivity** · 4 moderately severe hallucinations · **5 severe hallucinations · 6 extremely severe hallucinations** · 7 continuous hallucinations | **2, 3, 5, 6 blank** — fill |
| Headache, fullness in head (do not rate dizziness/light-headedness) | 0 not present · 1 very mild · **2 mild · 3 moderate** · 4 moderately severe · **5 severe · 6 very severe** · 7 extremely severe | **2, 3, 5, 6 blank** — fill |
| Orientation and clouding of sensorium | 0 oriented and can do serial additions · 1 cannot do serial additions or is uncertain about date · 2 disoriented for date by no more than 2 calendar days · 3 disoriented for date by more than 2 calendar days · 4 disoriented for place and/or person | ok ("calendar days" missing — add) |

Also show the prompt question per item (e.g., Anxiety: Ask "Do you feel nervous?"), as printed on the form — it is part of the instrument and helps nurses.

**Severity bands — recommend keeping the draft: 0–7 Minimal · 8–15 Moderate · ≥16 Severe** **[common]**
- ASAM's reprint (2001): "Scores of less than 8 to 10 indicate minimal to mild withdrawal. Scores of 8 to 15 indicate moderate withdrawal (marked autonomic arousal); and scores of 15 or more indicate severe withdrawal (impending delirium tremens)." Foy et al.: score >15 → increased risk of severe withdrawal (RR 3.72).
- The form itself: "Patients scoring less than 10 do not usually need additional medication for withdrawal." Show this as help text under the total; do not turn it into a medication rule (CLAUDE.md rule 3: deterministic display only).
- Overlap in the published wording (8–10 and 15) is resolved by 0–7 / 8–15 / ≥16, which is the split used in most hospital protocols.

### Variants (report as configurable bands)
| Source | Bands |
|---|---|
| ASAM 2001 reprint (Sullivan 1989) | <8–10 minimal/mild · 8–15 moderate · ≥15 severe |
| Wikipedia / some protocols | ≤10 mild · 11–15 moderate · ≥16 severe |
| Some protocols (PMC10589036) | 0–8 mild · 9–15 moderate · ≥16 severe |
| MSD/Merck & Yale calculators | 0–9 very mild · 10–15 mild · 16–20 modest/moderate · ≥21 severe |

Most-cited thresholds: **8–10 = start of symptom-triggered treatment; >15/≥16 = severe**. CIWA-Ar needs a patient who can communicate; it is not valid when intubated or delirious (record "not assessable" rather than a score) **[common]**.

### Citations
- Sullivan JT, Sykora K, Schneiderman J, Naranjo CA, Sellers EM. "Assessment of alcohol withdrawal: the revised Clinical Institute Withdrawal Assessment for Alcohol scale (CIWA-Ar)." Br J Addict 1989;84:1353–1357 (form + bands as reprinted in ASAM News Suppl. 16(1), 2001) — https://static.cigna.com/assets/chcp/pdf/resourceLibrary/educationCenter/memberResources/CIWAARWithdrawalAssmtNiaaaNihGov.pdf
- MSD Manuals, CIWA-Ar calculator (4-band variant) — https://www.msdmanuals.com/iframe/manual/medical-calculators/ciwa.htm
- Yale CIWA-Ar calculator — https://drillkit.yale.edu/sites/default/files/ciwa-ar%20calculator.pdf
- Wikipedia, Clinical Institute Withdrawal Assessment for Alcohol — https://www.wikipedia.com/wiki/Clinical_Institute_Withdrawal_Assessment_for_Alcohol
- PMC10589036 (0–8/9–15/≥16 variant) — https://pmc.ncbi.nlm.nih.gov/articles/PMC10589036

---

## 5. "Can't be right" entry limits (hard stops)

No body publishes one universal list. The best published anchors are research data-cleaning ranges (MIMIC-Extract, built with clinicians) and device measuring ranges. Recommended values sit inside those ranges but still allow real extremes (neonates, hypothermia, shock). Outside → block save with "Check the value and the units". Inside but abnormal → flag, don't block.

### Recommended adult+child limits **[judgement anchored on sources]**

| Field | Unit | Min | Max | Anchor |
|---|---|---|---|---|
| Systolic BP | mmHg | 40 | 300 | MIMIC-Extract valid 0–375; EHR study keeps 20–200 for >99% of readings |
| Diastolic BP | mmHg | 10 | 200 | MIMIC valid 0–375 |
| **Rule** | | **systolic > diastolic** (block if systolic ≤ diastolic) | | definition of BP panel (LOINC 85354-9 components 8480-6 > 8462-4); universal plausibility check |
| Pulse | /min | 20 | 300 | MIMIC valid 0–350 (neonatal SVT ~300) |
| Respiratory rate | /min | 4 | 80 | MIMIC valid 0–300 (too wide for entry); neonates up to ~60–80 |
| Temperature | °C | 25 | 45 | MIMIC valid 26–45 (outlier <14.2 / >47) |
| Temperature | °F | 77 | 113 | converted |
| SpO₂ | % | 50 | 100 | MIMIC valid 0–100; never > 100 |
| Weight | kg | 0.3 | 350 | MIMIC valid 0–250 (ICU adults); preterm neonates < 0.5 kg |
| Height | cm | 20 | 250 | MIMIC valid 0–240 |
| BMI (calculated) | kg/m² | — | — | warn if < 10 or > 80 (suggests a height/weight entry error) |

Store these as the concept's **absolute** low/high (OpenMRS uses absolute limits for obs validation), so server and phone enforce the same numbers; the frontend `vitals` config already reads concept ranges.

### Capillary (point-of-care) glucose — change from the draft
Draft: 10–1000 mg/dL, 0.5–55 mmol/L. Recommendation **[common, device-based]**:
- Numeric entry **20–600 mg/dL / 1.1–33.3 mmol/L** = the measuring range of typical glucometers (FDA 510(k) reviews; meters display "Lo" below 20 and "HI" above 600).
- Add two buttons: **"LO (below meter range)"** and **"HI (above meter range)"** → stored as off-scale `<` / `>` interpretation, shown as critical. This is what a nurse actually sees on the meter.
- Conversion: 1 mmol/L = 18.0 mg/dL (store the unit entered; convert only for display).
- If lab-grade analysers (blood gas) are used for POC, keep the lab serum glucose absolute range (`reference-ranges.json` 0–3000) instead.
- Flags for display **[standard: ADA 2025]**: Level 1 hypoglycaemia 54–69 mg/dL (3.0–3.8 mmol/L); Level 2 < 54 mg/dL (< 3.0 mmol/L) → critical. Hyperglycaemia: the existing serum glucose ranges (normal 70–140, critical 500) can be reused; ADA hospital care uses > 180 mg/dL (10.0 mmol/L) as the usual treatment threshold (verify against ADA Section 16 before building).

### Intake & output **[judgement — no published entry standard found]**
- Draft 0–5000 mL per entry: keep as the hard stop (one entry can cover a shift or a bag of fluid).
- Add a soft "Are you sure?" above **2000 mL per single entry** for oral, urine, drain, emesis and stool (MIMIC-Extract urine output: valid high 1200, outlier > 2445 per charted value). IV 0–5000 stays (a 24 h infusion total can exceed 2 L).
- Negative values never allowed. Step 50 mL is fine for oral/IV; allow 1 mL resolution for urine/drain in paediatrics if needed.

### Citations
- MIMIC-Extract `variable_ranges.csv` (outlier and valid ranges, developed with clinical experts) — https://raw.githubusercontent.com/MLforHealth/MIMIC_Extract/master/resources/variable_ranges.csv ; paper — https://arxiv.org/pdf/1907.08322
- "Learning from Two Decades of Blood Pressure Data…" (20–200 / 30–300 mmHg cleaning ranges) — https://arxiv.org/pdf/2402.01598
- HL7 FHIR Vital Signs profile (BP panel 85354-9, systolic 8480-6, diastolic 8462-4, BMI 39156-5 kg/m2) — https://hl7.org/fhir/observation-vitalsigns.html ; US Core BMI — https://www.hl7.org/fhir/us/core/StructureDefinition-us-core-bmi.html
- FDA 510(k) review K090653 (glucometer "Lo" < 20, "HI" > 600 mg/dL) — https://www.accessdata.fda.gov/cdrh_docs/reviews/K090653.pdf
- ADA, "6. Glycemic Goals and Hypoglycemia: Standards of Care in Diabetes—2025" — https://pubmed.ncbi.nlm.nih.gov/39651981/
- OpenMRS concept ranges (absolute = validation) — link in §1

---

## 6. Critical results and BUG-0005 (unacknowledged criticals, normal repeat)

### What the standards say **[standard]**
- **Joint Commission NPSG.02.03.01** (Laboratory program, effective Jan 2026): "Report critical results of tests and diagnostic procedures on a timely basis." EP1: written procedures defining critical results, **by whom and to whom** they are reported, and **the acceptable length of time between availability and reporting**; "Documentation is required." EP3: evaluate timeliness. TJC sets no fixed number of minutes — the organisation sets it.
- **NABH (India), laboratory standard (AAC)**: critical results are "intimated to the person concerned at the earliest" (5th ed.; 6th ed. Jan 2025 current — confirm exact wording on the NABH portal).
- **CLSI GP47 (2015)**: two tiers — *critical-risk* (immediately life-threatening, communicate without delay) and *significant-risk* (needs action within a defined time, not immediately life-threatening).
- **Closed loop** (TJC; ONC SAFER; malpractice-carrier guidance): a result is closed only when it is sent, received, **acknowledged** and acted on; "an item is not closed merely because a result … was received"; notifications "remain in the inboxes of providers until receipt is acknowledged". Example acknowledgement targets in published EHR implementations: critical ≤ 1 h (hourly reminders), urgent ≤ 24 h, non-urgent significant ≤ 15 days.
- **No standard found that lets a later normal repeat automatically supersede an earlier critical.** Labs repeat to *verify* a critical before release, but once released, every critical is reported/acknowledged in its own right. CAP Today: if policy requires repeat verification, the first result should not be released until the repeat verifies it.

### Recommended rule for Summary, Results "Flagged only" and Today (one rule)
1. A critical result is **open** until a clinician acknowledges it ("Mark reviewed", W-19). A later normal repeat **does not close it**; it is shown as context: "Critical high 7.3 at 10:09 · later 4.7 (normal) at 10:39". (Results already does this since TASK-0022.)
2. Until an acknowledgement mechanism exists (DEFERRED: no O3 ack mechanism), use the same **rolling window** everywhere instead of the calendar day: `lab.criticalWindowHours`, **default 72 h** [judgement: covers a weekend-free overnight/next-day review and the BUG-0005 "yesterday" case], configurable. Today's tile = number of critical results in the window for the user's scope, not "today".
3. Once acknowledgement exists: Today/Summary count **open (unacknowledged) criticals regardless of age**, plus the window only as a "recent" filter.
4. Document in the record who acknowledged and when (TJC "Documentation is required"). The owner declined a call-back step (2026-12-06); acknowledgement in the app is the minimum documentation.
5. Each facility sets its reporting time target (TJC EP1); put it in config, not code.

### Citations
- The Joint Commission, National Patient Safety Goals effective January 2026, Laboratory program (NPSG.02.03.01) — https://digitalassets.jointcommission.org/api/public/content/3c7a110c215943bc80d9ce87e9d9ee9d
- CLSI GP47 "Management of Critical- and Significant-Risk Results" (2015) — https://clsi.org/shop/standards/gp47/ ; summary — https://labmedicineblog.com/2015/12/11/clsi-publishes-a-new-document-on-management-of-critical-and-significant-risk-results/
- NABH Hospital Accreditation Standards 6th ed. (Jan 2025) — https://portal.nabh.co/images/Standards/NABH%20Hospital%20Accreditation%20Standard%206th%20Edition%20January%202025.pdf
- ONC SAFER Test Results Reporting and Follow-Up — https://www.healthit.gov/sites/default/files/topiclanding/2025-01/8.%20Test%20Results%20Reporting%20Final.pdf
- Applied Clinical Informatics 2018;9(2):411–421 (tiered acknowledgement 1 h / 24 h / 15 days) — https://www.thieme-connect.de/products/ejournals/html/10.1055/s-0038-1654700
- CNA AlertBulletin, Test Result Management (keep in inbox until acknowledged) — https://www-new.cna.com/sites/default/files/assets/993bee82-d5d7-4d1f-b57c-14f8e065cb3b/AlertBulletin-Test-Result-Management.pdf
- Medical Mutual, Results management ("not closed merely because a result … was received") — https://medicalmutual.com/risk/practice-tips/tip/results-management/53
- CAP Today, "Critical thinking on critical values" — https://www.captodayonline.com/Archives/cover_stories/0906Critical_Values.html

### Variants
- Window 24 h (strict, "today-ish") or 7 days (matches `lab.worklistDays`). 72 h is a middle default.
- Some EHRs let the ordering clinician "close" a critical with a mandatory reason when a repeat was normal (e.g., "haemolysed sample, repeat normal"). That is still an acknowledgement, not auto-supersede.

---

## 7. Other clinical/product decisions in DEFERRED.md with a clear standard

### 7a. BMI calculation + systolic ≤ diastolic check
- **BMI = weight (kg) / height (m)²**, unit kg/m², 1 decimal, LOINC 39156-5 **[standard]**. Calculate only when weight and height are both present; for adults the most recent height may be reused, for children (< 18 y) only a height from the same visit **[common]**. Display-only, recalculated, not typed.
- Classification for display: WHO adult categories (< 18.5 underweight, 18.5–24.9 normal, 25–29.9 overweight, ≥ 30 obese). **India-first variant** **[standard for India]**: Indian consensus (Misra et al. 2009, JAPI) — overweight ≥ 23, obesity ≥ 25 kg/m²; WHO 2004 expert consultation added 23 and 27.5 as public-health action points for Asians. Make the cut-offs knowledgebase config per market; no BMI category for children (needs growth charts).
- **Systolic must be greater than diastolic** — block save when systolic ≤ diastolic ("Systolic must be higher than diastolic — check the order") **[common; follows from the BP definition]**. Also require both values together (FHIR BP panel expects both components).
- Citations: FHIR Vital Signs and US Core BMI (links in §5); WHO Expert Consultation, Lancet 2004;363:157–163 — https://pubmed.ncbi.nlm.nih.gov/14726171 ; Misra A et al., consensus for Asian Indians, JAPI 2009;57:163–170 (summarised in https://pmc.ncbi.nlm.nih.gov/articles/PMC5903015).

### 7b. Marking AI-drafted notes (provenance; SEC-0132, W-19, TASK-0023)
- **HL7 "AI Transparency on FHIR" IG (STU1 ballot, 2026)** **[emerging standard]**: any resource influenced by AI SHALL carry the security label **`AIAST`** ("Artificial Intelligence asserted", HL7 ObservationValue code system) in `meta.security`; details optionally in a `Provenance` resource (model, inputs, output; reason `AIAST`). Absence of Provenance must not be read as "no AI".
- Recommendation: (1) store a marker on every note/condition saved from an AI draft (e.g., encounter/obs attribute or a coded obs "AI-assisted draft", plus engine id + prompt version from ai-gateway); (2) show it in the chart: **"Drafted with AI assistant · reviewed and signed by Dr X"**; (3) map it to `meta.security = AIAST` when exported via FHIR. Human confirmation before save is already required by CLAUDE.md rule 3.
- Citations: HL7 AI Transparency on FHIR — https://hl7.org/fhir/uv/aitransparency/2026Jan/index.html ; requirements — https://build.fhir.org/ig/HL7/aitransparency-ig/en/requirements.html ; NIST project page — https://www.nist.gov/programs-projects/hl7-ai-transparency-fast-healthcare-interoperability-resources-fhir

### 7c. Vitals / Notes / Bill for deceased patients
- No external standard found; **O3 reference behaviour** hides "Start visit" when the patient is marked deceased (openmrs-esm-patient-management PR #1526) **[common: O3]**.
- Recommendation **[judgement]**: show a "Deceased (date)" banner; **hide Record vitals and Start visit**; **keep Notes** (death summary, late entries must still be possible, marked as late entry); **keep Bill** (outstanding bills and estate settlement continue after death). Lab results arriving after death still display.
- Citation: O3 code mirror — https://github-users.yhajoa.workers.dev/openmrs/openmrs-esm-patient-management/pull/1526/files/0cb2ba4ad65e123e67b87bfcc7361cdb8f3da75c ; OpenMRS 3.1.1 release notes (Mark Patient Deceased form) — https://openmrs.atlassian.net/wiki/spaces/docs/pages/330891298/Release+Notes+3.1.1-rc+QA+release

### 7d. Allergy alert words (currently shown as "Critical")
- FHIR AllergyIntolerance separates **criticality** (risk of future harm: `low` "Low Risk" / `high` "High Risk" / `unable-to-assess` "Unable to Assess Risk") from **reaction severity** (`mild` / `moderate` / `severe`, of a past reaction). Default criticality is low; set high after life-threatening reactions such as anaphylaxis **[standard]**. OpenMRS stores reaction severity (Mild/Moderate/Severe).
- Recommendation: do **not** use "Critical" for allergies — keep "Critical" only for lab critical results so the word keeps one meaning. Show **"Allergy: Penicillin — Severe reaction (anaphylaxis)"**; if a high-risk criticality is ever recorded, show **"High risk"**. Distinguish three states clearly: **"No known allergies"** (confirmed, FHIR negated code), **"Allergies not recorded"** (unknown), and a list.
- Citations: FHIR R4 AllergyIntolerance — https://hl7.org/fhir/R4/allergyintolerance.html ; criticality code system — https://www.hl7.org/fhir/codesystem-allergy-intolerance-criticality.html

### Not covered (no clear external standard, or excluded)
Money/roles questions (excluded by request); notes from users without a provider record and Today location scope (local policy/roles); uppercase "SPO₂" (owner already decided).

---

## Licensing summary
- CIWA-Ar: "not copyrighted and may be reproduced freely" — OK to embed full anchors (cite Sullivan 1989).
- GCS: scale freely used; glasgowcomascale.org graphics/aids/translations have their own terms — do not copy them; use our own layout. **Check before reuse.**
- MMSE, MoCA: licensed — remain not built (as in DEFERRED).
- HL7 terminology/FHIR: free to use (HL7 licence); LOINC codes: free under the LOINC licence (attribution required in product docs).
- MIMIC-Extract ranges: cited as reference values only; no data copied.
- CLSI GP47, NABH standards: paid/proprietary documents — cite, don't reproduce text.

## Addendum: owner's second opinion (Google, pasted 2026-12-06), binding for the build
Agrees with every recommendation above and adds:
1. **Lab trend:** x-axis scaled by timestamp, not evenly spaced points, so 10 results over 48 h vs 12 months is obvious. No reference range → raw value with neutral label "No reference range". Critical flags use double arrows (↑↑/↓↓) so screen readers announce urgency; high-contrast tokens in light and dark.
2. **Glucose LO/HI:** LO (<20 mg/dL) and HI (>600 mg/dL) must count as critical values downstream, like numeric criticals.
3. **GCS NT:** support E NT, V NT, M NT; never show a partial sum or band.
4. **BUG-0005:** 72 h rolling window confirmed (24 h drops Friday labs before Monday; 7 d adds alert fatigue).
5. **BMI:** show the active cut-off standard ("WHO" / "Asian-Indian") as small helper text by the BMI value.
6. **AI-drafted notes:** the "Drafted with AI assistant · reviewed and signed by …" label must persist in exports (PDF) and audit logs, not only the UI.
7. **Deceased:** show a Deceased badge in the patient header with date/time of death if recorded.
8. **Allergies:** "Severe reaction" (with Mild/Moderate) for past reactions; "High risk" only for criticality/predicted risk.
