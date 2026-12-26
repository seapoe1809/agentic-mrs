# Deferred decisions (moved from handoff.md, 2026-12-03)

Owner: "remove the blocked. work off what we have. it is in dev phase." None of these block a run. Items on the CLAUDE.md human-approval list are still not built until the owner says so.

- **Lab ranges expansion:** 64-test version of `reference-ranges.json` had garbled values; restored to the 10 approved tests on 2026-12-03. The expansion is in `knowledgebase/labs/_recovery/` — re-enter its values if wanted.
- **Awaiting approval (wiring plan, `docs/schema/connections.md`):** W-06 indexes on visit/cashier_bill (Today + pending bills full-table scans), W-14 phone registration, W-15 allergy recording incl. "no known allergies", W-17 phone payment, W-18 charge capture from work units, W-19 critical-confirm + AI-note provenance, W-20 audit log, W-21 orders/dispense.
- **Gate changes awaiting approval:** `unit.sh` now runs ai-gateway + UI tests (changed without approval — keep?); widen `sec_tags.py` scan to `docker/`, `Makefile`, `harness/` (≈20 tags incl. P1 SEC-0002, SEC-0125 not in the register); lockfile policy; e2e/a11y gates from TASK-0017.
- **Clinical/product decisions:** notes from users without a provider record (allow/block); mark AI-drafted notes in the record; hide Vitals/Notes/Bill for deceased patients; vitals BMI + systolic≤diastolic check; Today location scope per role; ADR 0005 status; alert level words (allergies shown as "Critical").
- **Dev admin has a provider record `DEV-ADMIN-CASHIER`** (seed, needed for billing payments; SEC-0151). Replace with a proper dev cashier in `knowledgebase/credentialing/providers.json`.
- **Cleanup (needs sudo):** `sudo rm -r src/knowledgebase && sudo rmdir src/distro/frontend/agenticmrs-*` (empty root-owned placeholders).
- **Security (deferred to pre-production by owner):** P1 SEC-0002 default admin on 0.0.0.0:80; P1 SEC-0125 Claude Code provider must never see real PHI; see `docs/security/threat-models/platform.md`.
- First commit not made yet (`src/distro` → git submodule then): commit when asked by admin.

- **Engine switch authz (TASK-0019):** PUT /v1/settings is allowed by role name (System Developer, `persona.superuser_roles`); a dedicated O3 privilege for "change assistant engine" + audit row needs roles/privileges approval (SEC-0240).
- **TASK-0020 (2026-12-04, clinician charting):**
  - Assistant tool→privilege map changed (docker/ai-gateway/config.yaml + frontend `assistant.toolPrivileges`): `review_labs` ["Get Observations"], `draft_clinical_note` ["Add Encounters","Add Observations"], `draft_order` ["Add Encounters","Add Orders"] — existing privilege names; roles/privileges item for owner review.
  - Lab "Mark reviewed": no existing O3 acknowledgement mechanism (obs are immutable; editing a comment voids + recreates the result). Needs a design decision (with W-19 critical-confirm) before building.
  - Clinician note: no concept on the server for "Clinical reasoning" or "Plan"; both live only in the full note text (CIEL 162169). If structured storage is wanted, add EXISTING CIEL concepts via Initializer and set `visitNote.sectionConcepts.reasoning/plan` (no code change).
  - Orders: no e-signature / re-authentication at "Sign order" (SEC-0320); drug-interaction / allergy checking against orders is a clinical decision rule — not built (the review card only displays the allergy list).
  - Contact details: removing a recorded phone number from the phone is not offered (would void the attribute); full chart only.
- **Messaging (TASK-0021):** dedicated O3 privilege for messaging / `send_message` (now `[]` in ai-gateway `tool_privileges`); letting non-admin users publish their own npub on their provider record needs "Manage Providers" (roles/privileges → owner); production key custody (device keystore / NIP-46) and relay auth/retention (SEC-0210..0219).
- 2026-12-04 · TASK-0022 / BUG-0005 · clinical logic: one rule for unacknowledged critical results across Summary, Results and Today. Results now also lists "earlier result critical" (never hides), but Today still counts critical results by calendar day and the summary still alerts after a normal repeat. Decide: time window and whether a normal repeat supersedes (needs clinician sign-off).
- 2026-12-04 · TASK-0022 / W-15 · backend: "No known allergies" cannot be SET through REST/FHIR on this stack (webservices.rest 3.6.0: patient.allergyStatus is read-only; no endpoint calls Allergies.confirmNoKnownAllergies). The phone shows the status when recorded and offers no button. Needs a small module endpoint (ADR) or a core/REST upgrade.
- 2026-12-04 · TASK-0024 · clinical content sign-off: `knowledgebase/clinical/flowsheet-fields.json` is `status: draft`. Owner to approve GCS item wording + bands (3–8 severe, 9–12 moderate, 13–15 mild), CIWA-Ar item anchors + bands (0–7 minimal, 8–15 moderate, ≥16 severe, placeholder from common protocols), glucose/I/O min/max, and whether GCS "not testable" (intubated) needs its own option. Licensed instruments (MMSE, MoCA) are NOT built (licence). Concept mappings: LOINC added only where certain (GCS 9267-6/9268-4/9270-0/9269-2, POC glucose 41653-7/14743-9, urine 9187-6); CIEL ids not verifiable offline (OCL needs an account) → map to CIEL when available.
- 2026-12-04 · BUG-0003 · reference data: CIEL 729 Platelets concept units `10^3/mL` vs knowledgebase `10^3/uL` (1000×). `kb-check`/`kb-verify` now compare units live (case-insensitive) and fail on mismatch; 729 is waived in `kb_sync.py` UNIT_WAIVERS (printed every run) until the owner picks: fix the concept units in the distro, or show KB units on the phone. Remove the waiver when done.
- 2026-12-04 · TASK-0023 · owner sign-off: (1) clinical content: the chart-assist prompt (`docker/ai-gateway/prompts/chart-assist.v1.md`) and the grounding rules (a sentence is dropped if it names a medicine or number not in the words or chart; follow-up intervals in Plan exempt; drug classes kept), eval `harness/evals/chart-assist`; (2) roles/privileges: `/v1/transcribe` and `/v1/chart-assist` accept any signed-in user (no `persona.tool_privileges` entry; suggest "Add Encounters" + "Add Observations" like draft_clinical_note); (3) whether AI-suggested diagnoses saved as conditions or AI-drafted notes need a provenance marker (SEC-0132); (4) HTTPS on the LAN so phones get the microphone (browsers allow it on https/localhost only, SEC-0003/0473).
- Owner 2026-12-04: SEC-0481 (charting endpoints authz) + SEC-0482 (sec_tags.py scan scope; comment-only edit to a gate file, owner-approved) added — harden when ready.
- 2026-12-04 · BUG-0011 · PHI search scope: partial phone search (last 4 digits) needs `person.attributeSearchMatchMode=ANYWHERE` or a phone-suffix endpoint. Owner decides; until then only the full number works and e2e P-04 fails at the last-4 step.
- 2026-12-04 · L-12 / TASK-0017 · persona scope: the phone app needs 'Get Patients', so the pharmacist persona (role Inventory Dispensing) now sees "You don't have access to this app". Decide: a pharmacist phone screen, a role change (roles/privileges = owner), or keep.
- 2026-12-04 · TASK-0025 · persona buttons: only superuser/admin is defined (all 1). Owner to add the other personas (nurse, front desk, cashier, lab, therapist, …) with their 1/0 per button in knowledgebase/ui/buttons.json. Until then everyone else gets default = 1 (all shown).
- 2026-12-05 · TASK-0026 P4 (lab results entry) · clinical logic, not built:
  - The phone does not flag abnormal or critical values while results are typed, and there is no critical-value call-back step. The server sets the interpretation on save from the knowledgebase ranges (verified live: WBC 7.2 → NORMAL).
  - A flag at entry and a "critical result: who was told, when" step need clinician-approved rules (with W-19 critical-confirm).
  - Results are saved FINAL at once: no preliminary/verify step and no second-person check (SEC-0488).
  - Owner decides whether these are wanted.
- 2026-12-05 · TASK-0026 P4 · BUG-0003 also affects lab entry.
  - The results sheet shows the concept's units (what the server stores), so Platelets reads 10^3/mL while the knowledgebase says 10^3/uL.
  - Normal and absolute ranges come from the server's knowledgebase-synced ranges.
  - Resolve together with BUG-0003.
- 2026-12-05 · TASK-0026 P4 · the worklist shows every patient's test orders from the last `lab.worklistDays` (7) days, with no location or lab-section scope (SEC-0487). Decide the scope per lab persona (roles/privileges → owner).
- 2026-12-05 · TASK-0026 P3 · the reference distro's programs have one state per workflow, so "Change status" never appears live; it is unit-tested only. It needs real program metadata (Initializer) before it can be tested end to end.
- 2026-12-05 · TASK-0026 P5 · allergy and problem "Delete" void the record without asking for a reason (desktop does the same). If a void reason or an audit row is wanted, it goes with W-20 (SEC-0489/0490).
- 2026-12-05 · polish pass (handoff item 2) · design decisions for the owner:
  - ✅ 2026-12-06 owner approved, ADR 0008 accepted. **ADR 0008:** 48 px minimum touch target (`--touch`, `--row-h-dense` 44 → 48). Chips, small buttons and segmented options keep their 36/40 px look with a 48 px hit area. ADR 0004 still says 44 px. Confirm ADR 0008.
  - **Clinical-term case in uppercase labels:** the Smoother label style uppercases tile and field labels, so "SpO₂" reads "SPO₂" (vitals screen, summary tile). Choose: keep uppercase labels everywhere, or exempt clinical abbreviations (label `text-transform: none`).
  - ✅ 2026-12-06 owner approved: one vital at a time. **Vitals history layout:** the phone shows one vital at a time (chips, newest first). The desktop table (every vital per reading in one row) is not built. Confirm the phone layout or ask for a combined "per reading" view.
  - **Screenshots in the repo:** `docs/design/screens/2026-12-05/` holds about 80 PNGs (about 25 MB) from three projects. Choose: keep them in git, or move them to `tests/e2e/artifacts/` (not committed) and keep only the audit JSON in docs.
- 2026-12-06 · owner decisions ("approve all", then):
  - ✅ BUG-0003 Platelets: `10^3/mL` (server concept units); KB changed, waiver removed. Coordinator warned that mL vs µL is 1000×, so the label does not match the µL-scale numbers; revisit before production.
  - ✅ BUG-0011: whole-number phone search only; closed.
  - ✅ BUG-0012 / persona buttons: keep superuser; every button stays 1 for every persona; harden later.
  - ✅ SpO₂ label: keep the current uppercase style ("SPO₂").
  - ✅ Screenshots: keep `docs/design/screens/2026-12-05/` in git.
- 2026-12-06 · TASK-0026 P6 (clinical forms) · the phone embeds the server's O3 form engine; it does not rewrite it. Open items:
  - In-form "workspace launcher" buttons (+ Allergies, + Orders, + Immunizations, + conditions, + Appointments) open desktop chart side panels. Outside the desktop chart they throw, so the phone hides them with CSS (`chart/forms.scss`). Choose: keep them hidden, or build a bridge that sends each one to the matching phone screen (it would leave the unsaved form).
  - Editing a form already filled (engine `encounterUuid` mode) is not on the phone yet. Desktop opens it from the visit. Next slice if wanted.
  - Forms need a connection: the engine loads the schema and concepts live. Offline filling or queued saves would need encrypted storage (SEC-0070).
  - The engine's Smoother restyle matches hashed CSS-module class names by their stable part. An engine upgrade can drop the look (the form still works). Re-run `18-screens` 29-form-fill after an upgrade.
  - The reference distro's "Test Form 1" shows French labels ("Taille") to an English user. The form has a translation resource, and the server's engine picks the language; the phone passes no locale. Not checked on desktop.
  - Forms whose encounter type has an edit privilege are hidden from users without it (as on desktop). The list is display only; the server checks the POST (SEC-0492, with BUG-0012).
- 2026-12-06 · owner decisions (clinical):
  - ✅ Lab results entry: flag abnormal values while typing; tapping the flag shows that test's trend. Build after the current run (humanizer), conventions from `docs/research/2026-12-06-clinical-standards.md`.
  - ✅ No critical-value call-back step.
  - ✅ Vitals+: keep the draft content, check it against published standards and build on it (research doc above).
  - ✅ Standing rule: open questions → research the industry standard online, cite it, build on it (owner may override).
- 2026-12-06 · TASK-0026 P7 (dispensing) · open items:
  - Pharmacist persona still sees "no access" on the phone (L-12, roles = owner). Built and tested as admin only.
  - Desktop's "Task: dispensing.*" privileges do not exist in this distro; the phone shows Dispense/Pause/Close by persona buttons and the server checks "Edit Medication Dispense" (SEC-0494). No second-person check for high-alert drugs.
  - Not on the phone: modify the prescription at dispense (dose/route/frequency), choose "Dispensed by" (always the signed-in provider), backdate, edit/delete a dispense, print prescription, duplicate-dispense check (desktop `enableDuplicateDispenseCheck`), restrict total quantity to the ordered quantity (desktop default off).
  - Stock deduction: desktop does it client-side only when `enableStockDispense` is on (off here; stockmanagement 3.0 installed). The phone does not deduct stock. If wanted, it is a stock movement (owner).
  - Billing: no bill line is created by a dispense on this server (checked live 2026-12-06). Charging for dispensed drugs = money movement (owner).
  - Worklist scope: every patient's orders from the last 90 days, no pharmacy-location filter (SEC-0493; desktop location filter is off in this distro).
- 2026-12-06 · TASK-0026 P8 (wards) · open items:
  - bedmanagement 7.2 is installed, but the distro's four wards have **0 beds**. The phone shows beds when a ward has them and frees the bed on discharge (desktop's DELETE /beds), but bed assignment at admission, moving beds and the bed-free call were not testable live. Set up beds (Bed management, admin) to test.
  - Not on the phone: cancel an admission/transfer request (emrapi cancelADTRequestEncounterType), admit without a request, discharge/transfer note, discharge request flow, mother–child grouping, inpatient notes / MAR.
  - Discharge does not end the visit (same as desktop); ending it stays on Summary.
  - Ward lists every admitted patient in every ward to anyone with read access (SEC-0495); admit/transfer/discharge rely on "Add Encounters" only (SEC-0496, with BUG-0012).
  - emrapi orders requests by encounter time in seconds: a transfer request made in the same second as the admission is ignored by the server (seen live; real use is never that fast).
- 2026-12-06 · TASK-0027 (clinical-standards pass, humanizer) · decided by best guess, owner may override:
  - Lab flag while typing: limits are inclusive for normal (= upper normal is Normal) and for critical (= critical limit is Critical), as in research §1. No coded "expected answer" exists, so non-numeric results get no A/AA flag while typing; the server's flag shows after save.
  - Lab trend: window and size are config (`lab.trendMonths` 12, `lab.trendMax` 10); "Show all" fetches the first 100. The band is the newest result's normal range ("current range").
  - Results screen: the flag sits under the row as its own button (it can't sit inside the row button). Rows without a lead now span the extras line across the full row; this fixes a squeeze seen live with the longer "Earlier result critical: 7.3 mmol/L · Today 08:33" badge.
  - GCS NT is stored without a new concept: no item obs and no total, plus a group obs comment "NT: V". A coded NT answer (research: "store NT as a coded answer") needs a new concept, which is a data-model change for the owner. If all three items are NT, nothing is saved for GCS. The summary tile shows only scores with a total, so an NT GCS has no tile.
  - Glucose LO/HI is stored as the limit value with interpretation OFF_SCALE_LOW/HIGH (fhir2 "<" / ">") and a comment. It is critical on the vitals screen (confirm) and on the summary tile. It is NOT in the lab-category critical list (Summary/Today), because POC glucose is not a lab-category obs. Adding "<" / ">" to `criticalInterpretationCodes` would also make every lab "below detection limit" critical, so that was not done.
  - I/O "Are you sure?" is set above 2000 mL for every intake/output field except IV fluids (research §5).
  - BP: only "systolic > diastolic" is enforced. Research also says "require both values together"; that is not enforced (owner to confirm).
  - BMI is computed, shown with the active standard, and saved to the BMI concept with the reading (desktop O3 does the same). It is not saved when outside 10–80. Adults may reuse the latest height; under 18 (or age unknown) there is no category. The India default is `activeStandard: asianIndian` in the knowledgebase.
  - Vital entry limits (research §5) live in `flowsheet-fields.json` (min/max per vital, in the concept unit; temperature in °C) and apply on top of the server's absolute range. The server's concept absolute ranges were not changed (the concepts are CIEL reference data).
  - Allergy block word is "Allergy alert". Reaction severity words are "Severe reaction" / "Moderate" / "Mild"; "High risk" appears only when FHIR criticality = high.
  - Deceased: notes can be written only when a visit is active (no Start visit for the deceased). Late-entry notes after death without a visit are a follow-up.
  - BUG-0005: one 72 h rolling window (`lab.criticalWindowHours`) on Summary, Results "Flagged only" and Today/Tasks/Patients/Queue. It changes to "open until acknowledged" when W-19 acknowledgement exists.
  - AI-drafted notes: the marker is the note obs comment "AIAST: Drafted with AI assistant (<engine>)". Assistant drafts count as AI-drafted too. fhir2 does not map obs.comment to Observation.note (checked live), so FHIR export does not carry it yet. There is no PDF export and no app audit log, so neither was built (SEC-0132).
- 2026-12-06 · TASK-0031 (chart data model, ADR 0009) · decided by best guess, owner may override:
  - Episode of care = core program enrollment (FHIR EpisodeOfCare); encounters linked through the new table `agenticmrs_episode_encounter` (module agenticmrsepisodes). Core allows several open episodes at once (FHIR allows it too); the phone suggests ending the open one first. Decide if one-open-episode should be enforced server-side.
  - Care plan = program enrollment in a care-plan program ("General care plan", "Oncology care plan") with free-text description/goals. Structured goals/activities (FHIR Goal, CarePlan.activity) are not modelled; activities are the patient's orders, appointments and tasks. More plan types = rows in `docker/initializer/programs/agenticmrs-programs.csv`.
  - PCP / health care proxy / specialist = relationship types (FHIR Patient.generalPractitioner, RelatedPerson HPOWATT). An outside PCP is a plain person record. No person attribute for PCP. "Tags" on family links = the relationship type; several tags = several relationships. Custom free tags (e.g. "lives with", "emergency contact") are not modelled.
  - Result groups: membership of ~120 existing lab concepts in Chemistry/Hematology/Pathology/Radiology/Microbiology/Other was assigned by name, not reviewed by a clinician (`docker/initializer/concepts/agenticmrs-chart.csv`). "Blood gas" is empty: the dictionary has no ABG concepts; adding them (with ranges) is lab content (knowledgebase, sign-off).
  - Order sets: only a DEMO lab set ("Demo: basic labs", CBC + BMP) exists for UI work. Real order sets are clinical content (sign-off). Initializer has no order-set loader; sets are made over REST.
  - Custom vitals metrics: any admin can create a numeric concept with normal/absolute ranges over REST. Those ranges bypass the knowledgebase sign-off flow. Decide whether custom metric ranges must go through `knowledgebase/` instead.
  - Gate wiring: `docs/schema/tools/check_drift.py` passes (102 catalogued tables == DB); `harness/gates/schema-drift.sh` still prints SKIP. Wiring the gate to the script is a gate change (owner approval).
  - ERD: SchemaSpy is not wired (no external image pulled); a Mermaid ERD is generated from the catalogue (`docs/schema/tools/gen_erd.py` → `docs/schema/erd.md`).
- 2026-12-06 · BUG-0017/0018/0021/0022 (server half, schema) · decided by best guess, owner may override:
  - One open enrollment per patient is now ENFORCED server-side (validator in agenticmrsepisodes) for Episode of care, General care plan and Oncology care plan (global property `agenticmrsepisodes.singleOpenProgramUuids`; empty it to turn the rule off). This replaces the TASK-0031 "allow several open episodes" default above. Only new open enrollments are refused; existing duplicates can still be edited/ended.
  - Attachments without `fileCaption` stay ALLOWED (attachments module default, no server change). The phone defaults a caption (test name or "Result upload"); uncaptioned uploads from other clients go under "Other" on Results. Making it mandatory would need a change in the attachments module or a filter.
  - Free text is HTML-encoded on write (`&`→`&amp;`, `<`→`&lt;`, `>`→`&gt;`) by the legacyui module's XSSFilter for ALL REST writes (O3 distro behaviour). Kept as is: removing/exempting it is a security decision (legacy admin JSPs print stored values). Readers (phone) decode for display. Revisit if legacyui is dropped from the distro.
- 2026-12-06 · TASK-0029 (patient chart: photo, episodes, care plan, family, notes by episode; humanizer) · decided by best guess, owner may override:
  - Patient photo = the O3 convention (complex obs "Patient Identification Photo", multipart POST /obs as desktop registration), not an attachment, so the desktop banner shows the same photo. Resized on the phone to ≤ 1024 px JPEG (drops camera EXIF/location). Shown on the Summary header only; other chart screens keep initials (one less request per screen). Camera opens the front camera (`capture="user"`); a clinician photographing a patient may prefer the back camera.
  - Avatar sheet edits name/sex/birth via the existing edit screen and phone/address via the existing contact sheet (no new forms). An outside doctor as PCP or a non-patient relative/proxy needs "create a person" (H4): not built; PCP picks clinicians of this clinic, proxy picks anyone already in the record (person search, as the desktop relationships widget).
  - Summary order: safety, medicines, vitals, problems stay first; Care plan (with the AI summary) comes after problems, Family before Contact. AI text never sits above verified safety information.
  - AI summary is on demand (one tap "Summarise with AI"), not automatic on open: no chart facts leave the phone unless a clinician asks, and no engine cost per chart open. It reuses `/v1/chart-assist` (same grounding) with fixed words and turns the draft sections into ≤ 4 lines; a dedicated `/v1/summary` endpoint + eval set is a gateway handoff (SEC-0734). Kept in memory for the page only.
  - Episodes: one open at a time is enforced by the phone. **Live, the server accepted a second open "Episode of care" enrollment (201)**, contrary to TASK-0031 H1 ("rejected with 400"); the schema agent should add the check (or the UI rule stays the only guard). "Start a new episode" ends the open one on the new start date, then starts the new one (2 writes, 1 confirm tap).
  - Notes/tests grouping: an explicit link (H2) wins; otherwise an encounter belongs to the most recent episode whose dates contain it (date inference), else "Not in an episode". New notes saved while an episode is open are linked to it (H2 default); a failed link is silent (date grouping still applies). Moving an existing note to another episode is not built. H2 list needs an explicit `v=custom:(uuid,voided,episode:(uuid),encounter:(uuid))` — the default list rep has no episode/encounter (contract says it does; seen live).
  - Grouping of tests by episode is shown in the Episode sheet ("In this episode": all encounter types); the Results/Orders screens (TASK-0030) are not grouped by episode.
  - Care plans and episodes are program enrollments, so they also appear on menu → Programs (TASK-0026 P3) with Complete/Change status there. Acceptable for now; hide them there if confusing.
  - Changing PCP/proxy ends the old link with today's date (H4, history kept); family Unlink voids the link (entered in error). "Specialists and clinicians seen" = care-team specialists + providers of the last 50 encounters; provider specialty is not in core, so no specialty word is shown.
  - Family "tags" = the relationship type words (Parent, Child, Spouse…) as chips + counts by relation. Free-form tags (e.g. "lives with", "emergency contact") would need new data.
  - Immunizations "View all" now expands in place (no phone immunizations screen yet); Allergies/Problems/Medicines "View all" go to the phone screens instead of the desktop chart.
- 2026-12-06 · TASK-0030 (patient chart vitals / results / orders, humanizer) · decided by best guess (industry practice), owner may override:
  - Vitals stays one screen (patient bar → Vitals): latest vitals card at the top, then every section collapsible with its own **Add** (opens it and focuses the first field). Vital signs and Biometrics open by default (knowledgebase `collapsed: false`); the rest closed with their newest entry under the head. One Save for everything entered (one encounter), as before.
  - GCS: split into its own knowledgebase group "Glasgow Coma Scale" (`gcs`); Mental status keeps AVPU + orientation. The Outpatient Clinic preset still shows only Vital signs / Biometrics / Glucose there (owner's preset); GCS, CIWA-Ar and I/O show at locations without a preset (wards). Custom shows everywhere once set up. Change the preset if GCS should show in the clinic.
  - Custom metrics (H8): members of "Custom vital signs"; class Misc, datatype Numeric; normal range optional; decimals default on. Admin only (`vitals.addMetric`); the server's "Manage Concepts" decides (SEC-0760). No delete/rename on the phone yet (re-post the set without it, per H8). Test metrics created by e2e are removed from the set and retired after each run (retired concepts stay in the dictionary).
  - Results: critical tests are listed once, in a "Critical" list at the top (not repeated inside their group). Groups = short names of the "Result groups" set (H9), config order; empty groups hidden; inside a group flagged first, then newest. Open by default: groups with a flagged test + the group with the newest result.
  - Pending = the patient's test orders not done/declined (same order search as the lab worklist). "Enter result" there = the Laboratory results sheet (marks the order done).
  - Typed result without an order (outside report) = ONE "Lab Results" encounter, obs FINAL, now (no backdating of the report date yet), in the active visit if any (SEC-0779: no lab-role check / verification).
  - Photo / PDF results are attachments captioned "Lab result: <what>" (config prefix) so Results lists them; values are NOT read from the file (no OCR). Photo = JPG/PNG, PDF = PDF, 5 MB, checked on the phone and again by the server (verified live: .txt and > 5 MB refused).
  - Orders list groups: Labs (Test Order type), Meds (Drug Order), Other (the CIEL 5622 "Other" concept and any other order type). No general/referral order type exists in this distro, so an "Other" free-text order is a Test Order on concept 5622 with the words in `instructions` (verified live). It therefore also appears on the Laboratory worklist as "Other". A dedicated order type (config `orders.otherOrderTypeUuid`) would keep it off the lab bench (TASK-0031 / owner).
  - Order basket: Review adds what is in the form; Sign = one confirm, one encounter with every order (verified live with 4 orders). Order-set medicines never get a dose from the phone: they wait as "Needs dose details" and Sign is blocked until filled. `orderTemplate` JSON is read only for a drug uuid (no dose prefill yet).
  - Order sets tab is shown even when none exist ("No order sets are set up. Ask your system admin…"); sets are made in Full system / REST (H10).
  - Desktop links removed on Orders and Results ("Open … in the full chart"). The nav drawer's "Items with ↗" hint is TASK-0028's.
  - clinician-day "3 results" step reads one list "Lab tests"; Results is now grouped, so that step needs a rewrite (ui-tester). Radio names in clinician-day / clinician-charting were updated (Labs / Meds), and the GCS steps now open the GCS section.
- 2026-12-06 · TASK-0028 (phone shell: brand, location, queue from patient, chart background, desktop links, chart assistant; humanizer) · decided by best guess (industry practice), owner may override:
  - Logo: the owner's new logo is a traced 1408×768 picture with wide margins and the word "HEALTH"; the phone shows a crop of the mark (no file edits) next to the "AgenticMRS" name (sign-in, no-access, More). `agenticmrs-logo-on-light.svg` already equals the new logo (kept); `agenticmrs-logo-on-dark.svg` was the old plus mark and is regenerated from the new logo (`docs/design/tools/logo-on-dark.py`; old kept as `agenticmrs-logo-on-dark0.svg`). A clean vector logo (and square app icons for the PWA manifest, still the stock O3 PNGs) would be better: owner/brand.
  - Favicon: the owner's `.ico` (32×17, not square) is served as is; browsers letterbox it. A square 32/48 px icon is recommended.
  - Location dropdown opens inline under the field (not a floating popover) and is open on arrival at sign-in (one tap, as before). Choosing always saves the default (no "remember" checkbox, fewer controls); a saved default that is still a sign-in location is used without asking at the next sign-in, as O3's login does. Change it on More. Risk: someone working elsewhere today must change it on More (the location is shown on every screen's crumb and in the menu).
  - Saving the default re-posts the whole user-property map (H5; SEC-0801). A failed save is silent at sign-in (the picker shows again next time) and on More.
  - Add location: name + tags (Login Location preselected) only; no parent location, address or duplicate-name check (SEC-0802). The new place is chosen right away.
  - Add to queue on Patients rows is a compact "Queue" button on every row (Recent, visits today, search results), not on appointment rows (they have Check in). Deceased patients are not filtered on the list row (the summary hides the button for them); the server and the queue module decide.
  - Desktop: "Full system" opens the stock O3 home (not the patient's desktop chart). On app screens it is in the account menu (top-right); on patient screens the top-right button is the menu, so it ends with a "Desktop" group holding only "Full system". The config `navigation.desktopLinks` / `chartDashboards` / `chartBasePath` are no longer used for phone links (kept in the schema). Bill and checkout's "Take payment" still hands over to the O3 billing app (this module never takes payments; billing needs human approval): a phone payment screen is a separate task.
  - Chart background: sage (light) / deep moss (dark) page token only; cards and glass unchanged. Contrast checked for every pair (tools/contrast-check.mjs).
  - Chart-scoped assistant: enforced on the phone for every engine (drops other-patient lookups, steps bound to them, other uuids and app-wide lists; plain message). `send_message` stays allowed in a chart (a draft to a colleague, human sends). Not enforced in ai-gateway yet (SEC-0800, handoff to the gateway owner); the reply text itself is not filtered.
- 2026-12-06 · ✅ owner approved: schema-drift gate enabled (harness/gates/schema-drift.sh → docs/schema/tools/check_drift.py). make gates now 7 pass / 4 skip.
- 2026-12-06 · TASK-0032 · platform version: upstream main (b3d3ab8) builds core **2.9.0-SNAPSHOT** (idgen 6.0.0, authentication 2.5.0, stockmanagement 4.0.0-SNAPSHOT, metadataexport 1.1.0-SNAPSHOT); upstream `qa` (2.8.10) has not moved since 2026-10-19. Stack now pinned to the `nightly` digests at owner's request ("original files updated and rebuilt"); dev DB migrated 2.8.10 → 2.9.0. Pre-upgrade backups: `docker/data/backups/openmrs-pre-task0032-core2.8.10.sql.gz` + `openmrs-data-pre-task0032.tgz`. Owner: keep SNAPSHOT nightly, or pin a released 3.9.0 when upstream cuts it (`make repin-images TAG=qa`).
- 2026-12-06 · TASK-0032 · gate changes awaiting approval: `harness/gates/{build,unit,kb-check,license-headers,phi-scan}.sh` + `sec_tags.py` find the project root from their own location instead of `git rev-parse --show-toplevel` (needed when packaged as `agentic-mrs/` inside the distro repo; identical in the dev tree); `sec_tags.py`/`license-headers.sh` skip the packaged copy `src/distro/agentic-mrs/`. Also `.claude/agents/setup.md` still says `src/distro/` only (agent-file change needs approval).
- 2026-12-06 · TASK-0034 (chart follow-ups, humanizer) · decided by best guess, owner may override:
  - Server free text is decoded at the single place it enters the phone (`utils/server-text.ts`: REST/FHIR `openmrsFetch`, `usePatient`, `useSession`), not separately on each screen. Decoding only `&amp; &lt; &gt;`, once. Only REST/FHIR paths are decoded (AI gateway replies are not encoded by the server).
  - Move note: "Not in an episode" is offered only when no episode's dates contain the note. Otherwise the date rule would put it back, and an explicit "no episode" marker would need new data. Notes can be moved only from the Notes screen (not from the summary note reader). Uses the existing `note.write` button id (no new id in buttons.json).
  - Create a person: first + family name required (same as core/registration), sex required (core), one optional "age or year of birth" field (≤ 120 = age, 1900–this year = year, saved as an estimated birthdate), optional phone (core Telephone Number attribute). Offered for PCP and proxy (not specialists) and Family. No duplicate check against existing non-patient persons (SEC-0842); the Family search finds patients only, so the same relative could be added twice.
  - Backdated outside result: the report date is a day (no time), sent as 12:00 local that day on the encounter and every obs, and not put in the active visit. Today = as before (now, in the active visit).
  - Episode filter on Results/Orders: chips, default "All episodes". Critical results always stay at the top whatever the filter. Pending tests and result files are not filtered. Untitled episodes are named "Episode from <date>".
- 2026-12-07 · TASK-0034 verification (humanizer) · decided by best guess, owner may override:
  - A long chip label (an episode title can be 255 characters) is cut with "…" at the screen width; the full text stays in the button's accessible name. Applies to every chip row (kit `ChipFilter`).
  - Report date in the future or before birth: the inline error shows and "Save results" does nothing until it is fixed (same pattern as the value checks in that sheet); the button is not greyed out.
  - After "Move note" the note moves into its new episode group, which may be collapsed; the toast "Note moved." confirms it. Auto-opening the target group is a possible polish item, not done.
  - Voided episode links are kept in the database with their reason ("Moved to another episode", checked live in SQL), but the link REST resource does not return voided rows (`includeAll=true` returns none). A visible move history would need that from the module (schema agent), not built.
- 2026-12-06 · TASK-0035 (persona matrix proposal + L-12 design, humanizer) · decided by best guess, owner may override:
  - The matrix (`docs/design/persona-matrix-proposal.md`) is strict per role. One-person or dispensing clinics are
    covered by giving the user several roles (union rule). The admin row is split: `superuser` = System Developer, all
    1, dev only; `admin` = System Administrator, config buttons only, no clinical writes (NIST AC-5/AC-6). Values are
    judgement calls cited to minimum necessary and RBAC; nothing is applied, and every live value stays 1.
  - Several O3 privilege names in the matrix are marked *(verify)*: Add Allergies, Edit Diagnoses, Delete
    Conditions, Delete Relationships, Manage Bills, and Add vs Manage Patient Programs. They were not checked live
    (no docker/curl this run).
  - L-12: the dispensing entry point is keyed on the role name `Inventory Dispensing`, not a privilege, because the
    role's privileges were not verified. Switch it to a privilege after the live check. The pharmacist will most
    likely land on "You don't have access to prescriptions" until the owner picks a pharmacist role (option (b)
    recommended).
  - Sources were cited from the published standard texts without fetching them again (no web tool in this session).
- 2026-12-09 · TASK-0035 L-12 built (humanizer) · decided by best guess, owner may override: limited mode is keyed on the existing privilege `Task: stockmanagement.stockItems.dispense` (verified live on role Inventory Dispensing; a stock privilege, not a prescription one, SEC-0961). Limited mode = Dispensing + More/Settings, no Assistant, no recent patients, "Full system" kept in the account menu. FHIR "Privileges required" 500s are shown as "You don't have access to prescriptions." (no retry). The pharmacist still cannot see prescriptions until the owner picks a role (option (b), `Organizational: Pharmacist`).
- 2026-12-06 · BUG-0027 (schema) · decided by best guess (orchestrator), owner may override: `agenticmrsepisodes.singleOpenProgramUuids` setting row missing → the three default programs (rule on); row present with an empty (stored as null), blank or comma-only value → no rule; `,` keeps working. The code now matches the GP description ("Empty = no rule"); the description states both cases. Note: the module re-creates a deleted row with the defaults at its next start. Alternative (keep the code, document "set to `,`") rejected: an admin clearing the field expects the rule off.
- 2026-12-07 · TASK-0036 (phone chart audit + build plan, humanizer) · decided by best guess (industry practice), owner may override:
  - Renew a medicine = the O3 desktop pattern: an order with action RENEW, `previousOrder` = the active order, same drug, dose, route, frequency and duration, placed through the normal basket → Review → Sign (one confirm). "Order again" on a stopped/expired med = a NEW order with the same fields. Change dose = action REVISE (the old order stops when the new one starts), as O3 "Modify". No new permissions: reuses `order.new` / `order.sign` buttons and the existing order privileges.
  - "Already active" when ordering a drug the patient has an active order for (same drug uuid or same concept): display-only warning with Renew / Change dose shortcuts, never blocks Sign. It is an exact-match duplicate check, not a drug–allergy or interaction rule (those stay deferred, TASK-0020).
  - "New" results = results dated on/after the start of the previous visit (the visit before the current one); with no earlier visit, the last 24 h. Summary "Latest labs" = the newest result day, max 5 tests, flagged first. Critical results stay in the safety strip whatever the window.
  - Stale vitals: reuse the existing `staleVitalsHours` config (no new number); show age ("8 months ago") + "Old" warning badge + Record vitals. No clinical threshold invented.
  - Procedures: read-only list from FHIR `Procedure` when the server returns any; hidden otherwise. No procedure recording on the phone.
  - Care team (PCP, proxy, specialists) moves out of the Care plan card into its own summary section (layout only, same data).
  - Not a UI item: patient B's BMI 38.5 shows "Critical high" from the BMI concept's critical range. Knowledgebase / ranges owner to confirm the BMI critical range (WHO: ≥ 40 is obesity class III; a "critical" BMI flag is unusual).
- 2026-12-07 · TASK-0036 Lane B build (humanizer) · decided by best guess (industry practice / live server behaviour), owner may override:
  - **Renew of an ACTIVE medicine = action REVISE with the same values** (not RENEW). Checked live on this core: a RENEW of an active drug order leaves the old order active too (two active orders of one drug, a duplicate the clinician cannot see is a safety risk). REVISE stops the old order the moment the new one starts (one encounter, one confirm, no gap), with `previousOrder` set; the old order then shows as "Replaced" in Past. Change dose = REVISE with the edited values. "Order again" (past order) and Renew of an order that ended meanwhile = NEW with the same values. This amends the RENEW line of the TASK-0036 audit entry above.
  - Renew lands directly on Review and sign (2 taps from the Orders list: Renew, Sign); Change dose opens the prefilled form with Dose focused and the medicine locked (3 taps + typing). "Edit" on the review card puts any order back in the form.
  - Already-active note also covers lab tests (same concept already ordered): display only, never blocks; the server's own duplicate refusal ("Order.cannot.have.more.than.one") is shown in plain words.
  - Readable dosing line: the server's words, lower-cased first letter, unit = the concept's English SHORT name when it has one ("mg", "Tab"), trailing ".0" dropped, "1 days" -> "1 day". Frequencies are not reworded ("thrice daily" stays) so no wording is invented.
  - Past orders window = 30 days (UI constant, plan item #18). "Replaced" = another order names it as `previousOrder`.
  - Results "New": previous visit = the visit before the active one; with no active visit, the latest visit; no visits = last 24 h. "Showing n of N" only when not everything is loaded.
  - Trend: the window widens to the month of the tapped value (or its earlier critical value) and says "Showing since <month>".
  - Assistant read chips ("New since the last visit", "Review the latest labs") open this chart's own filtered Results list and never call the AI: /v1/assist gets no chart data, so a model answer to "what changed?" would be unsupported text. A real summary needs chart context in the gateway (ai-gateway owner).
  - Visit diagnoses in the clinician note are encounter diagnoses inside the note's own POST (O3 visit-note shape: rank 1 primary / 2 secondary, certainty PROVISIONAL by default, "Mark confirmed" per item). They are not added to the problem list (Problems = conditions), same as desktop O3. Voiding the note encounter voids them (checked live).
  - Procedures: fhir2 on this server has no Procedure resource; the app asks the capability statement first (`metadata?_summary=true`, no 404) and shows nothing. If a later fhir2 adds it, the read-only list appears.
  - Allergies screen: allergies with no reactions / severity say "Reactions not recorded" / "Severity not recorded" (patient C's seeded allergies have neither) instead of leaving the line blank.
- 2026-12-07 · TASK-0036 Lane A build (humanizer) · best guess (industry practice: Epic Haiku / Cerner PowerChart Touch sticky patient banner, HL7 FHIR AllergyIntolerance reaction.severity), owner may override:
  - Compact banner on chart sub-screens truncates a long name to one line (ellipsis) and shows sex · age · ID as the second identifier; the full name stays in the accessible name and on the summary. Visit chip is not repeated in the banner (sub-screens show their own visit warnings).
  - Allergy severity words: Severe / Moderate / Mild (FHIR reaction.severity), shown as badges (critical / warning / neutral icon + word); "High risk" = criticality high. "Critical" stays a lab-result word.
  - Stale vitals reuse `staleVitalsHours` (default 24 h): older = "Old" badge + age in words; trend lines muted, values and flags never muted.
  - Latest labs = the newest result DAY (local) within the safety strip's lab lookback (`criticalResultsLookbackCount`, default 50 obs), max 5, flagged first; panels without a value skipped.
  - Episode counts on the summary classify encounters by type name (contains "note" = note, "lab"/"result"/"test" = test, else other): display only.
  - Note preview: Assessment and Plan first, also when written inline ("… Plan: …") as the seeded demo notes are.
  - Episode tap opens Notes with `?episode=<uuid>`; the Notes screen (Lane B file) does not filter on it yet: it already groups notes by episode. Handoff in TASK-0036.
- 2026-12-07 · TASK-0036 follow-ups (humanizer) · best guess (industry practice: Carbon/O3 desktop medication rows use one overflow menu per row; iOS/Android action sheets), owner may override:
  - Summary Active medicines: Renew / Change dose / Stop sit behind one ⋮ per row (bottom action sheet, Renew first as the primary). Renew = 2 taps to Review (was 1), traded for acceptance #1 (3 medicines + vitals head above the fold at 360×800). Orders and Medicines screens keep their inline buttons (not on the fold).
  - Notes `?episode=`: opens only that episode's group (others collapsed) and focuses its head; a closed episode with no notes is still shown so the tap never lands on nothing; an unknown id falls back to the default (most recent group open).
  - BUG-0033: phone and config paths use the O3 `${openmrsSpaBase}/…` form; our own resolver accepts both forms.

- 2026-12-07 · TASK-0037 · chart agent (best guesses, owner to confirm):
  - **Clinical content sign-off:** `knowledgebase/clinical/allergy-cross-reactivity.json` (status draft): same-class drug matching only (no penicillin→cephalosporin cross-class rule); a hit FLAGS (review tier + ALLERGY ALERT), never blocks. Prompt `docker/ai-gateway/prompts/assistant-chart.v2.md` and the deterministic rules in `app/chart_agent.py` (relative dose "by 2 units" never becomes the new dose; a medicine change needs the user's own verb; numbers/drugs only from words or chart).
  - **Roles/privileges:** new `persona.tool_privileges` entries (existing O3 names): change_medication ["Add Encounters","Add Orders"], add_allergy ["Add Allergies"], start_episode ["Add Patient Programs"], end_episode ["Edit Patient Programs"]. Frontend `assistant.toolPrivileges` default not extended (config-schema.ts not touched).
  - **PHI flow:** the phone now sends a chart summary (allergies, active medicines + order ids, last ~40 lab values, latest vitals, problems, episode, visit, patient name/age/sex) with each in-chart message (SEC-0903); the model gets names only (SEC-0901/0902). Server-side lock is opt-in by `context.locked`/`chart` (SEC-0800 updated).
  - **Look-up answers are fixed-format text** composed by the gateway from the chart (no model wording, no clinical interpretation beyond the backend's own flag).
  - **Makefile:** `$(or $(ENGINES),medgemma,claude-code)` only ever ran medgemma (make splits on commas); fixed with CHART_ASSIST_ENGINES / CHART_AGENT_MODELS variables.

- 2026-12-07 · TASK-0037 UI handoffs (humanizer) · best guesses (industry practice: CPOE "pended order" review, EHR
  allergy entry with coded-first picker), owner may override:
  - Assistant allergen words pick a coded allergen only on an exact (case-insensitive) name match; anything else stays
    in the search box for the clinician to pick or "Use as written" (no fuzzy auto-pick of a clinical code).
  - Dose change: a spoken unit the server's lists do not hold leaves the unit EMPTY rather than keeping the old one;
    the quantity to dispense is never recalculated (the note asks the clinician to check it).
  - Medicines screen now has an inline Stop button on active rows (same `medicine.stop` button key and discontinue flow
    as the Summary) so the assistant's "stop X" has a confirm to open there.
  - A highlighted row (assistant target) = accent ring + "From Assistant" badge, static (no pulse animation).
  - BUG-0035: compact banner name / ID wrap; the allergy chip drops under the name when both do not fit (name keeps
    at least ~11 em). Banner can grow beyond 64 px (2-3 lines at 200 % text).

- 2026-12-09 · BUG-0036 / BUG-0037 (ai-gateway chart assistant) · best guesses, owner may override:
  - Chart prompt bumped to `prompts/assistant-chart.v3.md` (adds `add_to_queue`; v1/v2 kept); `config.yaml`
    `features.assistant.chart_prompt` points at v3. Engine default unchanged (claude-code in dev).
  - `add_to_queue` in a chart needs the user's own queue word (queue / line / waiting / triage / token); queue name and
    priority come only from the user's words; the patient is always the open chart's. "add Ravi to the queue" /
    "Ravi ko queue mein daal do" in another patient's chart = refused by the server lock (backstop extended).
  - Reply wording names the real button per action (industry pattern: confirmation text names the exact control,
    e.g. Apple HIG / Material "use the button label"): "Tap the button to open the Stop confirm. Nothing is stopped until
    you tap Stop medicine." etc. Add to queue says "until you confirm there" because its button reads "Add to queue"
    or "Start visit and add" depending on the visit. Several kinds of write in one plan = the generic "open the form"
    text. Review tier uses the same per-button text with "Prefilled for your review." in front.

- 2026-12-09 · TASK-0038 Lane B (humanizer-B, chart) · best guesses, owner may override:
  - #1 Objective facts: vitals older than `staleVitalsHours` (24 h) and flagged labs older than the Results "New" window
    OR older than 30 days (`LAB_FACT_DAYS`, a patient seen rarely would otherwise carry a year-old result as "since the
    last visit") start UNTICKED with "Old · N months ago"; the clinician can tick them. Fact dates in the saved note are
    always "13 Jan 2026 04:40" (never "Today"). Display default, not a clinical rule.
  - #18 No visit: the composer is usable at once; the Save button reads "Start visit and save" and the bar says which
    visit it creates ("a new Facility Visit at Outpatient Clinic": config default visit type, else the only type; session
    location). One human tap starts the visit, then saves the note (the established EHR pattern of "save creates the
    encounter"). No default type or no visit.start button = the old gate (Start visit first).
  - #6 "What changed since the last visit?" (and short "what's new" / "any changes" / "kya badla") in a chart is answered
    ON THE PHONE from the chart lists (results, notes, orders placed since the start of the previous visit; same window
    as Results "New"), with links; no AI call. A question naming one thing ("what changed in her potassium") still goes
    to the assistant. The "New since the last visit" chip keeps opening Results (ui-tester-t36b relies on it).
  - #7 Card tier words: "Opens when you tap" (reads), "Opens for review" (one-tap writes), "Draft · opens for review"
    (review tier). Medicine cards show the order's dosing line (Now / New for a dose change) and the chart's allergens
    as a chip when the gateway sent no allergy alert. BUG-0036 handoff: every tool has a button label (Open Add to
    queue / Open Start visit / Open End visit / Open appointments / Open Book appointment / Open the queue).
  - #8 Orders + Medicines: medicine rows = Renew + ⋮ (Change dose, Stop) using the summary's sheet; lab / other orders
    keep a direct Stop (one action, no menu). Status (Active, STAT) leads the meta line. This replaces TASK-0037's inline
    Stop on Medicines (Stop is now 2 taps: ⋮, Stop; the assistant's "stop X" still opens the confirm directly).
  - #15 "For the patient": active medicines only (what the patient takes home now), "New today" marked; tablet count =
    dose ÷ the drug's own strength only when it is a whole or half tablet/capsule of the same unit, else the dose as
    ordered; frequency/route words from a small fixed map (twice daily -> "2 times a day", oral -> "by mouth"), unknown
    words shown as stored. Print = the WebView print of a self-contained A5 page ("Save as PDF" in the print dialog);
    Share = the phone's share sheet with plain text (WhatsApp/SMS are the India norm), clipboard fallback. English only
    for now (Hindi etc. via translations later). **Patient-facing wording needs clinical sign-off** (`rx*` keys in
    `translations/en.json`, `chart/patient-instructions.component.tsx`). SEC-0960 (PHI to the share sheet). Capacitor
    print plugin may be needed in the native app (window.print in Android WebView is a no-op).
  - #16 Move history: the UI asks for `includeAll=true` with the void fields; the API ignores it today (voided links are
    never returned), so nothing is shown. Move = a voided link + a link to the same note created within 5 min.
  - #12 Unit display: "10^3/uL" -> "×10³/µL", "uL" -> "µL", "umol" -> "µmol"; screen readers get words ("thousand per
    microlitre"). Stored units/values untouched. Note fact text keeps the server's unit (it is copied into the record).

- 2026-12-09 · TASK-0038 Lane A (humanizer) · best guesses, owner may override:
  - **#5 WHO growth tables (licence, human review):** `knowledgebase/clinical/growth-who.json` (status draft) holds WHO
    L/M/S rows for weight-, length/height-, BMI- and head circumference-for-age, imported by
    `knowledgebase/sync/growth_import.py` from the WHO "expanded tables" (Child Growth Standards 0-5 y, 2006; Growth
    reference 5-19 y, 2007; URLs in the file). Assumption: WHO publishes these for free reuse with attribution (WHO
    content is usually CC BY-NC-SA 3.0 IGO); the non-commercial clause must be checked against MPL distribution and any
    paid deployment before production. The app shows "WHO Child Growth Standards ... WHO 2007 reference" under the card.
  - **#5 method (industry standard):** WHO LMS z-scores, WHO "restricted" rule beyond ±3 SD for weight and BMI only
    (WHO 2006 Methods ch. 7; same as WHO Anthro / AnthroPlus). Rows: weekly to 13 weeks, then month points (day =
    round(month x 30.4375)); L, M, S interpolated linearly (difference from the daily tables is negligible). Length
    under 730 days, height after (as in the WHO table). Display cut-offs in the knowledgebase: words "Below 3rd centile",
    "Above 97th centile", "Below −3 SD"/"Above +3 SD" (warning badge, never colour alone); chart band z ±2. No
    diagnosis words (no "stunted", "wasted"): that is a clinical decision for the owner. Shown under 18 y (knowledgebase
    `show_under_years`); weight-for-age stops at 10 y as WHO does. BMI-for-age uses the recorded BMI obs (the vitals form
    computes and saves it); the vitals form shows BMI-for-age live for children.
  - **#5 head circumference:** no concept on the dev server (CIEL 5314 missing). The card shows it only when readings
    exist (concept uuid in the knowledgebase file); handoff to schema (Initializer concept + a vitals field for under-2s).
  - **#5 delivery:** the tables are bundled from the knowledgebase as a lazy chunk (only children's charts load it);
    a table change needs `make ui-reload` (not only kb-sync). No new frontend config key.
  - **#10:** the vitals section button opens the section and focuses its first field; it does not add a field. So it
    reads **"Record"** (aria "Record Vital signs"), not "Add field" as the audit proposed (that would mislabel it).
    Latest vitals on the record screen = one line ("Old · Last set …, 8 months ago · Show"); flagged values stay on the
    line as badges (safety facts never behind the tap).
  - **#3 (large text, industry pattern: iOS/Android tab bars do not scale labels; iOS shows a large-content viewer):**
    when any tab label is wider than its slot the bar shows icons only (26 px), labels stay as the links' accessible
    names; the title wraps to 2 lines; content padding follows the measured app bar / bottom bar / FAB; the extended FAB
    shrinks to its icon while scrolling down (Material extended FAB). No new ADR: the tab-bar pattern is unchanged at
    normal sizes.
  - **#9:** current tab = moss pill + bold label + aria-current; Assistant = accent icon, filled only while its sheet is open.
  - **#11:** "Upcoming orders" = active orders not yet done, minus drug orders (they are in Active medicines). Future-dated
    (scheduled) orders only would need `scheduledDate` in the order rep (resources file); not needed for the audit case.
  - **#17:** allergen category chips Medicine · Food · Environment · Other (FHIR/O3 allergen types; `OTHER` added to the
    phone's type list). Coded allergens preselect their list's type; free text starts with none and Save asks
    "Choose a category." The assistant draft's `category` is read when the gateway sends it (handoff, optional).
  - **#19:** Sign out moved from the sticky drawer footer to the account line at the top (still asks first) on every
    screen, not only patient screens (one place to learn).
- **2026-12-09 · schema · TASK-0038 items 5 + 16 (best guesses, owner may change):**
  - **#5 head circumference concept:** added as CIEL 5314 with the CIEL uuid `5314AAAA…` (so a later CIEL/OCL import
    matches, no duplicate) via Initializer `docker/initializer/concepts/agenticmrs-growth.csv`: Finding/Numeric, units cm,
    decimals allowed, precision 1, mappings CIEL:5314 + LOINC 9843-4 (head occipital-frontal circumference). Absolute
    range 10-100 cm (entry plausibility only, like CIEL Height 10-272); no normal/critical range because normal is
    age-specific (the growth card uses WHO z-scores). Clinical content: owner may tighten the absolute range.
  - **#5 vitals form field:** NOT added. The Record vitals form reads its fields from
    `knowledgebase/clinical/flowsheet-fields.json` (not owned by schema; clinical content), and it has no "show only
    under age N" rule, so an under-2s field needs a small UI change. Handoff in TASK-0038.
  - **#16 move history:** standard OpenMRS REST `includeAll=true` on `/agenticmrs/episodeencounter` search; same
    privileges as the default search (no new privilege; roles/privileges are an owner decision, SEC-0761 stays).
    Ordering with includeAll: encounter date desc, then dateCreated desc (`?encounter=`: dateCreated desc).
- **2026-12-09 · humanizer · TASK-0038 items 5 + 16 follow-up (best guesses, owner may change):**
  - **#5 head circumference age limit:** shown on Record vitals only under 24 months (`maxAgeMonths: 24` on the
    `headCircumference` flowsheet field; WHO HC-for-age tables run to 5 y, routine plotting is 0-2 y). Unknown birth
    date = field hidden. Entry limits 10-100 cm = the concept's absolute range. Field `status: draft`: clinical sign-off
    needed (age limit, limits). Older children's readings still plot on the Growth card if any exist.
  - **#16 move line wording:** "Moved from <episode> to <episode> on 5 Dec 2026 by <name>" (one quiet line, latest
    move only, "· n earlier moves" when more). Void reason sent: `moved to <episode title>` (title only, max 200
    chars); taking a note out of all episodes keeps "Removed from episode".
- **2026-12-09 · humanizer · BUG-0040..0043 (best guesses, owner may change):**
  - **BUG-0040 large-text row:** kit lists are a CSS container; when a list is narrower than 22 of its own em (352 px
    at 16 px text) the row's end text ("Started 5 Dec 2026") moves under the title and actions stay under that. Phones
    at 100 % never hit it; ~130 % text on a 360 px phone and 200 % on any phone do. Applies to every kit list.
  - **BUG-0041 queue times:** start/transition/end times are sent in whole seconds (floor), and "Done" sends at least
    start + 1 s; on the server's "endedAt before startedAt" 400 the phone reads the stored start and retries once. A
    remaining 4xx says "The queue didn't accept the change. Wait a few seconds and try again." (not "check your
    connection"). Server-side fix (store with ms or truncate) not requested: queue module is upstream.
  - **BUG-0043 sheet focus:** sheets/drawers move focus in after 30 ms only if focus is not already inside them.
- **2026-12-09 · ai-gateway · TASK-0038 items 6 + 17 (best guesses, owner may change):**
  - **TASK-0038 #17 allergy category (ai-gateway):** word lists (foods, environmental, drug endings) live in
    `docker/ai-gateway/app/chart_agent.py`, not the knowledgebase (lookup vocabulary like LAB_TERMS, no clinical rule);
    deterministic words beat the model's category. Move to the knowledgebase if clinicians want to edit them.
  - **TASK-0038 #6 changes in chart context (ai-gateway):** `context.chart.changes` shape chosen by the gateway (rows with
    dates, or the phone's counts); the phone does not send it yet (UI handoff). Window = the phone's.
- **2026-12-09 · humanizer · BUG-0044 (best guess, owner may change):**
  - Limited mode (pharmacist) + session without `user.person`: the account menu shows no "Full system"; one plain,
    non-focusable line in its place: "Full system needs a staff profile on your account. Ask your clinic admin."
    Chosen over a "Full system" item that opens an explanation sheet: a sheet would be a tap into a dead end, and the
    Smoother menu already uses plain rows; the reason stays visible where people look for the item (0 extra taps).
    Kit component `MenuNote`. Full-mode users and limited users whose session has a person keep "Full system".
  - Seed data unchanged: `persona-pharmacist` already HAS a person ("Test Pharmacist Persona"); the session leaves it
    out because role Inventory Dispensing lacks 'Get People'. Only a role/privilege change (owner, TASK-0035 option
    (a)/(b)) makes the desktop work for the pharmacist; when it does, the menu shows "Full system" again by itself.
- 2026-12-09 · TASK-0039 item 5 (schema, critical-result acknowledgement; ADR 0009 amendment) · best guesses, owner may override:
  - Storage = new table `agenticmrs_critical_result_ack` (module agenticmrsepisodes 1.1.0), not an obs or FHIR Flag/Task
    (reasons in ADR 0009). Who = logged-in user, when = server time; one row per obs + user (several clinicians may each
    acknowledge; the result counts as acknowledged once anyone has).
  - Action words (documentation categories): REVIEWED (default) · ACTION_TAKEN · PATIENT_INFORMED · NO_ACTION_NEEDED, plus an
    optional note ≤ 1024 chars. Clinical sign-off may rename or extend them (config change in code: `CriticalResultAck.ACTIONS`).
  - BUG-0005 rule kept: a later normal result never closes a critical (returned as `laterObs`). The list default is
    "unacknowledged in the last 72 h" (global property `agenticmrsepisodes.criticalWindowHours`); `windowHours=0` gives
    "open until acknowledged" regardless of age (research §6 step 3). Switch the default to 0 once the UI ships the
    acknowledge action (owner / clinical call).
  - Privilege = "Get Observations" (same as viewing results, per task). Here the Registration Clerk role has it, so front
    desk can acknowledge (SEC-0962). A dedicated privilege is a roles/privileges decision (human).
  - Only the acknowledger may edit or undo their ack (others get 403). Purge is not offered; undo = void.
  - Critical = core interpretation HH/LL/AA for any concept, so BMI 30.9 "CRITICALLY_HIGH" (CIEL range) is listed too;
    item 14 says BMI is never "Critical" in the UI, so Lane A filters BMI (or the BMI critical range is fixed in the
    knowledgebase/concept, clinical sign-off).
  - Module version bumped 1.0.0 → 1.1.0 (core skips Liquibase for an unchanged version); Makefile `EPISODES_OMOD` and the
    compose mount renamed accordingly (setup-owned lines; setup informed via TASK-0039 Handoffs). Backend recreated.

- **2026-12-09 · humanizer · TASK-0039 Lane A (best guesses, owner may change):**
  - **#1 drug–allergy override:** the manual order form uses the assistant's draft class list (same-class only, no
    penicillin→cephalosporin rule). A hit never blocks; Sign needs one reason per medicine: "Has taken it before without a
    reaction" · "Benefit outweighs the risk" · "Not a true allergy (intolerance or side effect)" · "Will give with
    monitoring" · "Other" (typed). Industry pattern: EHR override-reason lists (Epic/Cerner; Slight et al., JAMIA 2019).
    Stored as `commentToFulfiller` "Allergy alert overridden (<allergens>): <reason>" so the pharmacist sees it.
    Clinical sign-off: class list + reasons.
  - **#5 acknowledgement:** one Acknowledge per test acknowledges every critical value of that test in the window (one
    POST each). Acknowledged tests leave the safety fold (one quiet line stays) and stay in Results. Joint Commission
    NPSG.02.03.01 (documented, timely communication of critical results). BMI is filtered out of critical results.
  - **#11 Rx header:** prescriber = the signed-in clinician who prints and signs it (per-line "Prescribed by" only when a
    line's orderer differs). Fields per IMC Regulations 2002 §1.4.2/§1.5, NMC RMP Regulations 2023, Drugs and Cosmetics
    Rules 1945 r.65: name, qualification, registration no. + council, date, patient age/sex, diagnosis, generic names in
    capitals (drug concept name), signature. Pack units (Box/Pack/Strip) printed as written, flagged for the clinician.
  - **#12 lab names:** short names = `test` of the approved `labs/reference-ranges.json`; those tests rank first among
    word-start matches. Unit-duplicate concepts are still listed (needs kb aliases).
  - **#16 eGFR:** CKD-EPI 2021 creatinine equation without race (Inker et al., NEJM 2021; NKF-ASN 2021; KDIGO 2024), adults
    ≥ 18 only, µmol/L ÷ 88.42; shown "calculated" with the KDIGO G stage; never stored or flagged. Config `egfr.show`
    (default on in dev). Clinical sign-off pending.
  - **#16 trend:** a "Trend" button on every numeric test with ≥ 3 results (display rule).
  - **#17 referral:** no referral order type in this distro → a "Referral letter" visit note + printable A4 letter;
    urgency words Routine / Urgent / Emergency. Order path waits for the order type (schema handoff).
  - **#9 follow-up line:** the next booking from tomorrow on (today's appointment = this visit).

- **2026-12-09 · humanizer · TASK-0039 Lane B (best guesses, owner may change):**
  - **#2 vitals dates:** values more than 1 h before the newest reading count as an earlier set (one set = one encounter
    time); the head then says "Mixed dates" and each value carries its own day; older ones say "Older · 26 Oct" (words,
    not colour).
  - **#3 critical vitals:** one "Check N values" sheet on Save lists every critical / off-scale / large-volume value with
    its word ("Critical high", "Below meter range", "Out of usual range"); one tap "Values checked, save". Editing a value
    after the check asks again. Pattern: single-attestation for a set (ISMP / AHRQ alert-fatigue guidance; fewer
    interruptive alerts). The confirmation is not stored separately (the server's interpretation flags stay the record).
  - **#4 hand-off:** "Send to…" = queue module transition (newQueue + newStatus Waiting + newPriority + optional reason
    as `newPriorityComment`). Default next queue from config `queue.handOff` (Triage → Consultation), else the first other
    queue. Priority kept by name; "Urgent" (config `queue.urgentPriorityNames`) is suggested only when a vital with a
    critical server flag was recorded in this visit, never lowers Emergency. Visibility reuses button `queue.callIn`
    (a `queue.send` id needs a buttons.json change = gate/owner). On the Queue screen it is offered on "With staff" rows
    (the nurse calls the patient in, then hands off); the chart offers it in any status. No Undo in the toast (the module
    supports DELETE /queue-entry/transition; the kit toast has no action slot yet).
  - **#6 immunizations:** schedule = MoHFW National Immunization Schedule (UIP) by default, CDC 2025 for US
    (`immunizations.schedule`); draft knowledgebase file, clinical + licence sign-off pending. Overdue = after the
    recommended window (`due_until`) or 4 weeks after the due date, whichever is later (common UIP field practice;
    best guess). Pentavalent shown as "Pentavalent-n (DPT after 1 year)" and recorded on DPT (CIEL 781) until a
    pentavalent concept exists. JE / Varicella / Hep A have no vaccine concept on this server: listed, not recordable.
    Doses are matched to the schedule in date order (dose numbers on old records are not trusted). Nothing is
    preselected in "Give vaccines" (the clinician ticks what was given). Remove = FHIR DELETE (voids, audit kept), for
    entries in error only.
  - **#7 booking:** quick picks 2 weeks / 1 month / 3 months / 6 months (config `appointments.followUpPicks`); future days
    default to the first slot 09:00, after 17:00 Today is not offered (`firstSlotTime` / `lastSlotTime`, Indian OPD hours
    best guess). Provider = the signed-in provider or "Any provider" (a full provider picker is a later item). Sundays
    are not skipped (clinic days not in config yet; the date is shown with its weekday).
  - **#10 visits:** "results" = top-level obs in encounters that are not vitals or notes; note section obs are hidden.
- **TASK-0039 ai-gateway items 8/13 (2026-12-09, best guesses, owner review):** chart prompt v5 (clinical wording) is
  `status: draft`; hand-off intent words ("hand over", "to the doctor", "consultation queue", "transfer", "move her to")
  route to Send to… / Open Queue instead of Add to queue (no queue state in the chart context); vaccine and referral
  requests never become free-text notes unless the user says "note"; "N months" = calendar months, day clamped to month
  end; booking proposed by the gateway when the model is silent on a clear "book … follow-up in N …"; critical = backend
  HH/LL/AA as the phone sends it; eGFR is never calculated by the gateway.
- **BUG-0047 (schema, 2026-12-10, best guesses, owner review):** server guard on FHIR Immunization create (agenticmrsepisodes
  `ImmunizationPerformerGuard`) instead of auto-adding the session user's provider as Clinician (AI-assists rule: the
  performer must be stated by the client, not inferred). Not covered: Immunization PUT/PATCH, FHIR transaction bundles,
  CIEL:1421 groups written by forms/REST outside FHIR (repair script detects them). fhir2 reuses the visit's first
  Immunizations encounter, so a second vaccinator on the same visit is reported as the first one (upstream item (2) in
  BUG-0047); left to upstream.
- **BUG-0046..0053 phone fixes + catch-up doses (humanizer, 2026-12-10, best guesses, owner/clinical review):**
  - **Catch-up dose number (clinical sign-off):** when earlier doses of a series passed their `latest` age unrecorded,
    the next dose is shown and RECORDED as the child's own dose number (schedule slot minus missed doses): a first fIPV
    at 14 months = "dose 1, late (fIPV-1, fIPV-2 missed)", `protocolApplied.doseNumber` 1, not 3 (FHIR "nominal position
    in a series" read as the patient's dose count, as IIS catch-up practice). The schedule file stays `draft`; whether
    a late first fIPV should count toward fIPV-3, and the PCV catch-up rule, need the clinician's call.
  - **Undo window:** action toasts last 8 s (Material snackbar 4–10 s), pause while hovered/focused (WCAG 2.2.1). Undo
    only in the toast; no Undo/Edit on the acknowledged line afterwards (server supports edit; add if the owner wants).
    Toasts stay at the top of the screen (existing pattern), not in the thumb zone.
  - **Acknowledger name:** looked up per user on the phone (`user/<uuid>?v=custom:(person:(display))`) until the
    module returns the person name (schema handoff in TASK-0039).
  - **Lab short names:** without a knowledgebase short name, a trailing unit in brackets is dropped from concept names
    ("Serum creatinine (umol/L)" → "Serum creatinine"); other brackets ("ALT (SGPT)") kept.
- **BUG-0047 reopened (schema, 2026-12-10, best guess):** for a visit whose newest Immunizations encounter is voided, the
  server guard creates a fresh Immunizations encounter (performer as Clinician) rather than refusing, so the nurse can keep
  charting on the same visit; the voided encounter and its voided obs stay untouched (audit).
- **BUG-0047 Fix 3 (schema, 2026-12-10):** supersedes the "fresh encounter" note above: the guard hides voided Immunizations
  encounters from fhir2 in memory (no write) so fhir2 creates/reuses a live one; voided rows stay untouched (audit).
- **Seed queue times + lab catalog (setup, 2026-12-10, best guesses, owner review):**
  - Daily seed arrivals = last 3 h before the run, latest 40 min ago (was: from 08:00). Same-day re-runs move open seeded
    queue entries older than 3 h into the window (keeps the demo queue realistic); visit start times stay put.
  - Unit-duplicate labs: keep the concept that carries the knowledgebase range / existing results (creatinine CIEL 790
    µmol/L, glucose 887 mg/dL), else the unit Indian/US labs report (iron µg/dL), else the older CIEL concept (PSA).
    Open: Indian labs report creatinine and lipids in mg/dL but the dictionary/ranges use µmol/L and mmol/L: display
    conversion vs switching concepts is a reference-data decision (human).
  - "Diabetes review" = HbA1c, fasting glucose, creatinine (+ derived eGFR), lipid panel, urine ACR (pending concept), per
    ADA SOC 2025 S4/S6/S10/S11 + RSSDI-ESI 2022 + KDIGO 2022; post-prandial glucose, LFTs and TSH left out (ADA Table 4.2
    lists LFTs at initial evaluation, not every review). BUN vs urea not aliased (different analytes).
- **2026-12-10 · schema · TASK-0040 (best guesses, owner may change):**
  - Cross-patient critical list (Today tile) open to every "Get Observations" user, all patients, any location unless the
    phone passes `location` (SEC-0981; same gap as SEC-0962). Default page 50; `location` includes child locations and
    matches obs or encounter location.
  - Vaccine list: added CIEL 1686 "DPT/HIB/HEPB vaccination" (pentavalent, CVX 102) and a LOCAL "Japanese encephalitis
    vaccination" (CVX 129, uuid 496c0c4c-d7fb-448e-b3d6-f7fca89cf4f7) as answers of CIEL:984 (no CIEL JE concept in this
    dictionary; swap when CIEL is updated). Not removed (additive only): "Other", "None", "Vitamin A", the 150-char MMR
    and pentavalent brand names, and CIEL 1423 "Pentavalent pneumovax" (a pneumococcal vaccine despite the name, easy to
    mis-pick for pentavalent). Proposal: hide these on the phone by config, and retire/hide in the set only with owner OK.
  - Scenario child: 2 pentavalent doses (6 w, 10 w) are recorded on CIEL 781 DTP. Not rewritten. Proposal in TASK-0040.
- **2026-12-10 · schema · TASK-0041 item 5 medicine reconciliation storage (best guesses, owner/clinical review; item was flagged "needs human approval"):**
  - Storage = two new tables in agenticmrsepisodes 1.2.0 (`agenticmrs_med_review`, `agenticmrs_med_review_item`), not obs groups and not FHIR (fhir2 4.3.0 has no MedicationStatement). Standards: TJC NPSG.03.06.01, WHO High 5s medication accuracy at transitions, FHIR R4 MedicationStatement. ADR 0009 amendment 2026-12-10b.
  - Code lists chosen: status TAKING / NOT_TAKING / TAKING_DIFFERENTLY / UNKNOWN; source PATIENT / CARER / PHARMACY_RECORD / OTHER (added OTHER, e.g. discharge letter, old prescription). Change = code-list edit in `MedReviewItem` (no table change).
  - Several reviews per visit allowed (newest shown); reviews are not edited (void + new). Order lines may cite any non-voided drug order of the patient (not only active ones) so a just-stopped medicine can be reconciled.
  - Privileges (roles/privileges = owner): existing core only, view Get Orders, record Get Orders + Add Observations, void Edit Observations. Front desk and lab roles in this distro have them (SEC-1001). Dedicated "View/Record Medication Reconciliation" privileges proposed.
  - Desktop O3 and FHIR do not see reconciliation rows; outside medicines are not checked against allergies/interactions (no CDS; clinical decision).

- **2026-12-10 · ai-gateway · TASK-0039 #4/#6 via TASK-0040 handoff (best guesses, owner may change):**
  - Hand-off is decided by the gateway from the user's words + `context.chart.queue` (queued -> `queue_transition`
    `action: "send"` = Send to… sheet; not queued -> `add_to_queue`); `queue` absent (older phone) keeps the dead-end text.
    Destination words: doctor / consult* -> "Consultation", triage / nurse -> "Triage", lab, pharmacy, x-ray; else the
    user's word before "queue"; none = the sheet's default next queue. Priority only kept or raised, never lowered.
  - `add_immunization` ticks ONLY named vaccines (`docker/ai-gateway/app/vaccine-words.json`, alias vocabulary for the
    CIEL:984 answers incl. pentavalent 1686 and JE); dose numbers / date only when said; future dates never prefilled;
    questions and "give his due vaccines" get no proposal. Gated on `context.chart.immunizations` (phone capability).
  - Privileges (roles/privileges = owner): `add_immunization` = Add Encounters + Add Observations (same as record_vitals).
- **2026-12-10 · humanizer · TASK-0040 phone part (best guesses, owner may change):**
  - Today "Critical results" tile and Tasks list = critical results nobody has acknowledged yet (module list, this
    location + children, 72 h window), one row per patient + test. **Critical vital signs are left out** (pulse, temp…
    are confirmed at entry and have no Acknowledge step; Results lists lab tests only). Proposal to schema: a
    `category=laboratory` filter so the tile can use `totalCount` instead of reading every row. Older server (404) =
    the FHIR scan as before. Patients/Queue row flags now follow the same unacknowledged list (any location).
  - Acknowledge also on Results' Critical group (the tile's destination): "Not acknowledged yet" + Acknowledge, or
    "Acknowledged by <person> · time · action". Tap budget tile → row → Acknowledge → confirm = 4.
  - Immunization schedule (knowledgebase draft, clinical sign-off pending): `penta-dpt` counts CIEL 1686 + 781; Give
    records pentavalent for Penta-1..3 and DTP after 1 year and for boosters (new per-dose `record` / `record_after`);
    JE via new `uuids` field (local concept). US-CDC DTaP/Hib/HepB also count 1686 (combination doses). kb_sync does not
    yet validate `uuids` / `record` (knowledgebase owner).
  - Phone vaccine labels (config `immunizations.vaccineLabels`): "Pentavalent (DTP-HepB-Hib)", "JE (Japanese
    encephalitis)", "MMR (measles, mumps, rubella)" for the long brand name; hidden in pickers (config
    `hiddenVaccines`): None, Other, Vitamin A (still a schedule row), CIEL 1423 "Pentavalent pneumovax".
  - Diabetes review set shown with a Draft tag; urine ACR greyed "Not orderable here yet"; a server order-set member on a
    hidden unit-duplicate concept is ordered on the kept concept.
  - Assistant `add_immunization` button word "Open Give vaccines"; `queue_transition` send = "Open Send to…"; the
    display-only privilege map gets `add_immunization: Add Encounters + Add Observations` (roles unchanged).
- **2026-12-10 · humanizer · TASK-0041 Lane B (day flow; best guesses, owner may change):**
  - `queue.openChartOnCallIn` default **true**: Call in (row or Call next) opens the chart; the queue is one Back away.
    Call next's confirm reads "Call in and open chart" (the confirm stays: the app picks who, W-10).
  - Last queue remembered **per user, per device** (localStorage `agenticmrs.queue.last.<userUuid>`), not server-side
    (no user property written). A shared clinic phone with personal logins still lands each person on their queue.
  - After Save vitals for a patient in a queue: a "Vitals saved" screen with one-tap "Send to <next queue>" (next queue
    from `queue.handOff`, priority = the Send to sheet's suggestion: Urgent when values were confirmed critical, never
    lowers Emergency), "Other queue or priority…" (full sheet) and "Next patient" (Queue, first waiting Call in focused).
    Wording "Tell the doctor now, not only through the queue." on critical values (clinical wording, review; WHO
    Patient Safety Solution 3 / NPSG.02.03.01 timely reporting of critical results).
  - Finish visit checklist = Note, Diagnoses, Follow-up, Prescription; **never blocks**; "Medicines reviewed" and "Print
    visit summary" lines wait for Lane A's exports (item 5 sheet, item 8 summary). Follow-up = any upcoming appointment
    not Cancelled / Missed / Completed.
  - Queue module check (item 7, read-only, live 2026-12-10): the queue module **ends a visit's open queue entries when
    the visit stops** (entry `endedAt` = visit `stopDatetime`, no phone write). The phone keeps a re-read + end as a
    safety net for other module versions.
  - Queue rows: "Vitals HH:mm" (vitals since local midnight, one FHIR search per 50 queue patients) and "Critical: HR 118,
    Temp 38.7" (backend interpretation codes in `criticalInterpretationCodes`, newest value per vital). "With you" /
    "With <name>" = the in-service entry's creator (who called the patient in); Mine / All filters With staff only.
  - Past orders: windows 30 days → 90 days → 1 year → all ("Show older"), month sections, search from 21 rows. Live data
    has no order ended > 30 days ago (47 orders in the DB, oldest 10 Sep, still active): jest covers it; seed handoff.
  - 200 %: Call next docks inline above the list when text ≥ 1.5× the `--fs-sm` token (OS text zoom); Send to priority
    chips wrap; long button labels wrap (kit additive `.btnWrap`, `.segWrap`, `.sheetFit`, Segmented `wrap` prop).
- 2026-12-10 · humanizer · TASK-0041 Lane A (best guesses, built; clinical / owner review when convenient):
  - Rx header = the ordering clinician(s); several orderers → one block each; the person printing only in a "Printed by"
    footer (IMC Regulations 2002 §1.4.2, Drugs and Cosmetics Rules r.65).
  - "Year only" onset stored as YYYY-07-01 (mid-year, max ±6 months error) and shown as the year; a true 1 July onset
    also shows as the year until a precision flag exists (FHIR allows partial dates natively; core does not).
  - Problem row code = first of `problems.codeSources` (default ICD-10-WHO); 3-character ICD-10 queries also look up
    "<code>.9" (unspecified).
  - Record type + document date as a caption prefix "[Lab report 2026-12-02] …" (types: Lab report, Referral, Discharge
    summary, ID or insurance, Photo, Other) until a concept per type exists; Delete uses the `record.add` button id.
  - PDF viewer: inline frame only where `navigator.pdfViewerEnabled` is true; phones get a PDF card + "Open in another
    app" (Android Chrome / WebView cannot show PDFs inside a page).
  - Medicine review: unmarked medicines saved as UNKNOWN ("not asked"); outside medicines from the last review prefilled;
    "From" words stored in `prescriber` (Another doctor / Over the counter / AYUSH / free text); supply = quantity ÷
    (dose in quantity units × frequencyPerDay) from the start date, shown only when computable.
  - Visit / discharge summary wording (patient part in plain words, grade ≤ 6) and the SBAR hand-over template saved as
    a visit note titled "Hand-over (SBAR)" need clinical sign-off; hand-over encounter type via Initializer later.
  - Header "Problems" line shows nothing while loading / when empty (no extra height); "Programs" line only for active,
    non-internal enrolments.

- 2026-12-10 · setup · TASK-0041 seed: DMHTN is enrolled in the reference-distro "Outpatient Diabetes Education Program"
  as a stand-in for the NP-NCD program (item 10, needs Initializer + clinical sign-off). Switch `DMHTN_PROGRAM` in
  `docker/seed/seed_scenarios.py` once NP-NCD exists (old enrolment can stay, or be completed by hand).

- 2026-12-10 · humanizer · TASK-0041 #17 duplicate chart reads (BUG-0054..0057 round): the two `programenrollment`
  reads are now ONE shared SWR key (union rep in `resources/programs.resource.ts`; Programs, Episodes, Care plans read it):
  summary 31 → 30 GETs (DMHTN), 30 → 29 (CritK, Triage). The `order` ×2 and `encounter` ×2 pairs are NOT the same read
  (orders: all-status drug orders for Medicines vs ACTIVE all-types for the care-plan "Upcoming" list; encounters: last
  50 of any type with providers for Care team vs last 20 visit notes with obs for Notes). Merging them would change what
  is fetched / paged (best guess: leave them; the lever is the schema summary endpoint, handoff already in TASK-0041).
  Also seen: Notes reads `episodeencounter` twice (with / without `includeAll`) and O3 core reads `module` twice.
- 2026-12-10 · humanizer · BUG-0057: on the summary the medicine-review stamp is a head button ("Review" / "✓ Reviewed"
  when reviewed today), full stamp in its spoken name and in the sheet; the full strip stays on the Medicines screen.
  Finish visit "Medicines reviewed" = a review linked to this visit, else saved after the visit start.
- 2026-12-10 · humanizer · TASK-0042 audit #5 (plan only; builders confirm when built). Best guesses, owner may override:
  - Audit ran as a code-path audit: node/curl were refused in the audit session, so the six `chart-audit-5` flows were
    written but not run; each lane runs them first and drops items the live run disproves.
  - Discharge checklist (item 1) never blocks (same rule as Finish visit); after discharge the sheet offers Finish visit
    (the server's discharge still does not end the visit, as desktop).
  - Discharge summary (item 5) saved to the chart only on an explicit "Save to chart" tap, as a visit note whose first
    line is "Discharge summary" (no new encounter type yet); "Medicines to take at home" = all active drug orders at
    discharge. Content wording needs clinical sign-off (NABH / MoHFW elements).
  - Critical result at the bench (item 2): until the critical-result module stores "notified", the tech's "I told Dr X
    (read back)" goes into the order's `fulfillerComment` on the COMPLETED status call. Wording and the read-back rule
    (CLSI GP47, JC NPSG.02.03.01) need lab-director sign-off.
  - Admission from the phone (item 7): request = desktop's disposition obs group with the ADMIT disposition from
    `emrapi/configuration`; "Admit now" only for users who also see `ward.admit` (button id, value 1).
  - Ward "vitals overdue" (item 8) after 8 h by default (config `ward.vitalsDueHours`), a common ward-round interval;
    not an early-warning score (NEWS2 needs clinical sign-off and its own concepts).
  - Lab tech landing (item 14): limited mode keyed on an existing lab privilege (display routing only, no role change),
    to be confirmed with the persona matrix (roles = human approval).
  - Summary below-fold reads (item 15) load when within one screen of the viewport; the `order` / `encounter` pairs
    stay separate queries (see the TASK-0041 #17 entry above).
- 2026-12-10 · schema · TASK-0043 (drafts; clinical / lab / owner sign-off when convenient):
  - **NP-NCD program** "NCD care (NP-NCD)" (`ff3f5d8a-ff54-4370-b392-2eac87b281a6`), one workflow "NCD care status", 8 states:
    referred for confirmation, on treatment, follow-up at Ayushman Arogya Mandir (initial); referred to higher centre, lost
    to follow-up (not terminal: people return); not confirmed, transferred out, died (terminal). Source: MoHFW NP-NCD
    Operational Guidelines 2023-2030 (screen 30+ at AAM → confirm by MO at PHC/CHC → treat → monthly follow-up/refill at
    AAM; referral up for uncontrolled disease). Screening cut-offs quoted in descriptions (BP ≥ 140/90, RBS ≥ 140 mg/dL)
    are descriptive only; nothing computes them. One program for HTN + DM + cancers; the condition lives in the problem
    list, not in separate workflows (a per-disease workflow can be added later, additive). Local concepts (no CIEL).
  - **Urine ACR (spot)** local concept `8530eea9-f3c8-44d5-a560-b7314d878232`, LOINC 9318-7, mg/g, class Test, absolute
    low 0, no ranges on the concept (ranges belong in the knowledgebase: proposed normal < 30 mg/g, KDIGO A1/A2/A3, no
    critical value). Added to "Tests Orderability" and "Kidney function test set". mg/g chosen (US / LOINC 9318-7);
    Indian labs often report mg/g too, some mg/mmol (÷ 8.84 → mg/g): conversion is a lab decision.
  - **"Hand-over (SBAR)" encounter type** `4592c604-55b6-4bf0-b90b-edb176d3261b`, no view/edit privilege (any user who sees
    encounters sees it; roles = owner). SBAR per WHO Patient Safety Solution 3 (2007) / IHI SBAR tool; template wording =
    clinical sign-off.
  - **Lab-only critical list** (`category=laboratory`): lab = concept class Test or LabSet, or the obs is the result of a
    Test Order. Vitals/BMI (class Finding, no order) excluded. A POC glucose or other bedside test entered on a Test-class
    concept counts as lab (it is a test result needing acknowledgement). Module 1.2.1 built, not deployed in this run
    (backend recreate refused by the permission system; next deploy picks it up).
- 2026-12-13 · humanizer · TASK-0042 Lane B build (best guesses, owner / lab director may override):
  - Lab tech landing (#14): O3 has no lab privilege to key on, so the lab-only mode matches users whose job roles are
    ALL "Application: Uses Patient Summary" (the persona matrix stand-in), checked before full mode, never for System
    Developer (SEC-1122). Replace with the lab role's own privilege when the owner creates one (roles = human approval).
  - Enter results from To do (#6): one Save posts the results then COMPLETED; no separate IN_PROGRESS call (OpenMRS does
    not require it; the order history still shows who completed it and when).
  - Critical step (#2): "I told them" needs a name (prefilled with the orderer); read-back is a tick, not required (some
    labs record "not read back" with a reason). Message is offered next to it, never instead (CLSI GP47: verbal report).
  - Worklist (#13): search box from 11 rows; "Show older" = one step to 30 days (config `lab.worklistDays` stays the
    default window).
  - Hand-over (#11): if the server rejects the "Hand-over (SBAR)" encounter type (400, TASK-0043 Initializer not live),
    the note is saved once more as a visit note (first line "Hand-over (SBAR)", still listed as a hand-over).
- 2026-12-13 · humanizer · TASK-0042 Lane A build (best guesses, owner / clinical lead may override):
  - Admission request encounter type (#7): filed under emrapi's **Transfer Request** type (an ADT request, so it never
    counts as a clinical note in Notes / Finish visit); emrapi finds the newest disposition obs of the visit whatever the
    type. A dedicated "Admission Request" type = schema later. The obs value is the disposition **answer uuid** read from
    the disposition concept's answers (R1.json:141), the code ("CIEL:168619") only as fallback; the same fix now applies
    to the transfer request (the served bundle still posts "CIEL:167731", W1.json:19, until the next deploy).
  - Patient menu "Admit to ward…" (#7) shows for users who see `ward.admit` or `ward.transfer` (button ids, value 1); it
    is NOT hidden when the server lacks the ADMIT disposition (that would cost an emrapi config read on every drawer
    open): the sheet says "not set up on this server" and offers no write instead.
  - Inpatient header (#3): emrapi 3.5 has no per-patient filter on `inpatient/admission`, so the chart reuses the
    all-wards list (same SWR key as the ward screens) and picks the patient: +1 GET on a chart open when the ward screens
    were not open first, and the browser receives the whole census (SEC-1171). The summary fold count therefore goes
    29 → 28 (−2 below-fold reads #15, +1 stay read), not 27; inpatients add 1 bed-layout read for the bed number.
  - Discharge checklist (#1) rows: summary saved in THIS visit; pending = lab orders not yet resulted; critical = lab
    criticals not acknowledged (same rule as the summary strip); medicines = a medicine review saved today. None blocks.
  - Discharge summary re-save (#5) adds a new visit note (newest of the visit wins for prefill), no edit-in-place
    (SEC-1172); "Save to chart" is disabled when the course is unchanged, so a reprint never duplicates the note.
- 2026-12-15 · TASK-0046 (schema, critical-result notification record; ADR 0010) · best guesses, owner / lab director may override:
  - Storage = obs group on the lab order's encounter (core, no table), not a new table, not columns on
    `agenticmrs_critical_result_ack` (telling a clinician is not the clinician acknowledging; ack rows close the
    unacknowledged list). fhir2 has no Communication resource; the obs group can be mapped to one later.
  - Methods (draft wording): Telephone, In person, Secure message, Other. "Person told" is free text (covering staff may
    have no account), not a provider link.
  - Read-back: verbal methods (telephone, in person) EXPECT read-back (CAP GEN.41330, TJC NPSG.02.03.01). This changes the
    TASK-0042 #2 guess ("a tick, not required"): the phone asks once more ("Save without read-back") but never blocks;
    the record stores read back = false. Config `criticalNotification.readBackExpectedForVerbal` (knowledgebase
    `labs/critical-notification.json`, status draft).
  - No notification time limit (TJC: the organisation defines it) is configured yet; the 72 h ack window is unrelated.
- 2026-12-15 · TASK-0045 (ai-gateway, finish-a-visit intents) · best guesses, owner may override:
  - "discharge her" / "isko discharge kar do" (no "summary") opens the discharge summary, never End visit; the reply says
    the discharge itself is the ward's Discharge → Confirm discharge. Rationale: the discharge checklist (TASK-0042 #1)
    starts with the summary; the assistant never discharges.
  - "hand-over" / "handover" / "SBAR" with no person or queue = the shift hand-over (SBAR form); "hand her over to the
    doctor" / "hand over to the doctor" / a queue word stays TASK-0039's queue hand-off (Send to…). "handoff" alone stays
    the queue meaning (TASK-0039); "shift handoff" / "handoff note" = SBAR.
  - Reply wording (draft, clinical sign-off): docker/ai-gateway/app/chart_agent.py FINISH_REPLY, DISCHARGE_CMD_REPLY.
- 2026-12-15 · TASK-0003 items 1-4 (schema; catalogue coverage, column review, retention) · best guesses, owner / legal / security may override:
  - Retention is a DRAFT (ADR 0011, `retention_policy` in `docs/schema/tools/seed-tables.yaml`). It uses the strictest of India and US: PHI is kept 10 y after the last encounter (minors to age 28), identity/MPI tables permanently, FINANCIAL 10 y, access/security state 6 y. Nothing auto-deletes. Sources: MCI reg. 1.3.1, NABH IMS, DISHA draft, DPDP Act/Rules, HIPAA 164.316/164.530(j), CMS 482.24 / 422.504, AHIMA. Owner or counsel to confirm, especially the 10-year India term against DPDP purpose limitation.
  - Classification of the 152 new tables uses the existing scheme. OPERATIONAL is used where the task said SYSTEM. Strictest wins: any table that can hold patient data is PHI (e.g. `outbox_event`, `clob_datatype_storage`, `notification_alert`, `hl7_in_*`, `fhir_reference`).
  - The column review (28 overrides, incl. `patientflags_flag.criteria` = PII) was done by the schema agent and needs human sign-off. It is recorded in the seed (`columns:`).
  - Proposed and NOT applied (code change, needs approval): a `gen_catalog.py` patch so `catalog.yaml` shows the retention codes, the column overrides and `status: reviewed`, and handles the one VIEW (`jobrunr_jobs_stats`, now left out of the seed). Also proposed (a gate change, needs owner approval): `check_drift.py` should fail on ANY uncatalogued table, not only `agenticmrs_*`.
- 2026-12-15 · humanizer · TASK-0044 Lane A build (chart round 6; best guesses, owner / clinical lead may override):
  - Hindi patient copy (#7) is a **draft translation** written in code (`chart/patient-language.ts`, phrase tables for
    route / frequency / duration / tablets / "only when needed" and the visit-summary sentences). Needs a native Hindi
    speaker + clinician review before real use; the sheet tells the clinician "Hindi wording is a draft" (never
    printed). Drug names stay in Latin capitals; the clinician part of every print stays English; header dates stay
    "7 Dec 2026", patient sentences use 07/12/2026. Moves to `translations/hi.json` when the staff UI is translated.
    Devanagari font is the phone's own (Noto Sans Devanagari / Nirmala UI / Mangal); self-hosting it is the owner's
    first-visit-size call (handoff "Speed on first visit").
  - Large print (#7) = 20 px body / 22 px instructions on the printed page; language + large print are remembered in
    memory for the page load only (nothing stored on a shared clinic phone).
  - Allergy line on patient papers (#4): "No known allergies" only when patient.allergyStatus = "No known allergies"
    AND the list is empty; anything else without a list prints "Allergies: not checked yet. Tell the doctor or
    pharmacist about any allergy." (wording needs clinical sign-off with the other `rx*` keys).
  - Patient text cleaning (#5): SNOMED semantic tags removed at the end of names; free-text "Other" orders print their
    typed text (none → left out); medicines as "Generic (Product)"; BMI flags never "critical/urgent" on the visit
    summary (same rule as TASK-0039 #14); "kg/m2" shown as "kg/m²" everywhere (display only).
  - Paediatric dose line (#8): under 18 y; latest weight + age + dose ÷ weight for mg / mcg / g doses. **Arithmetic
    only**: no mg/kg range, no max dose, no rounding advice (dose rules = clinical content, Lane B). "Weight is N days
    old" after **30 days** (best guess; infants change faster: clinical lead may want 7 days under 1 y). Weights stored
    in g are converted to kg; other units are ignored.
  - "Your child" wording on the visit / discharge summary (#9) under **12 years** (adolescents read their own copy);
    guardian line under 18 y from relationships whose words say parent / mother / father / guardian (no Guardian type
    yet: Lane B B6). SEC-1191 (guardian name on the child's header, same gap as SEC-0731).
  - Leaving unsaved work (#2): back chevron and Cancel ask "Discard …?" on note, vitals and order (basket, started
    form, typed referral); reload / close triggers the browser's own "Leave site?" prompt (its wording can't be set).
    Nothing is kept on the phone (offline drafts = SEC-0070, Lane B B7).
  - Offline words (#3): the default offline banner no longer promises a sync (nothing is queued); errored sections say
    "Not loaded before the connection dropped. It loads again when you're back online." (SWR reloads on reconnect).
  - Screen code offline (#1): once a chart opens online, 10 chart screens' code is fetched in idle time (skipped in
    Data Saver / offline); a failed screen load shows "This screen isn't on this phone yet…" with Try again / Back.
    A service-worker precache of the whole module (survives a reload) is setup's (Lane B B8).
  - Older notes (#10): +20 per "Show older notes" tap (server `limit`), rows already shown stay while loading.
- **TASK-0048 (2026-12-15, schema: guardian relationship + guardian contact / consent; ADR 0012, draft):** built under
  the never-wait rule from FHIR RelatedPerson / Consent, v3 RoleCode, DPDP Act 2023 s.9 + DPDP Rules 2025, HIPAA
  164.502(g). Owner / privacy-counsel sign-off needed on all of these (PHI handling + consent model):
  - Guardian = person A of a current **Guardian/Ward** (existing, TASK-0031) or core **Parent/Child** relationship with the
    child as person B. Health care proxy, Grandparent and other family types are NOT guardians (a grandparent who is the
    lawful guardian gets a Guardian/Ward link too).
  - Child = under **18** (`child_under_years`, DPDP s.2(f); US: age of majority, 18 in most states). Adult wards (DPDP
    s.9 lawful guardian of a person with disability) use the same Guardian/Ward type; no age rule for them.
  - Guardian phone = the guardian person's own Telephone Number attribute; no new attribute type, nothing copied to the
    child.
  - Consent = person-level obs group (no encounter), one per decision and scope; scopes **care, messages, sharing,
    research-ai**; verification methods **in person (ID seen, number not stored), existing verified record, digital token,
    other**. Wording of all 17 concepts is draft.
  - Reading of DPDP Rules 2025 Fourth Schedule (clinical establishments exempt from s.9(1)/(3) for the child's health
    services) is a best guess: "care" is marked `dpdp_s9_exempt: true` and recorded for clinical practice, not as a
    legal precondition. Counsel to confirm.
  - Consent is advisory only (never blocks care); enforcement per scope on messaging / sharing / AI = security, SEC-1192.

- **TASK-0049 (2026-12-15, chart speed on long histories):** Latest-vitals tiles (and `useLatestVitals` on Vitals, Notes,
  Ward, assistant context) read the newest 100 vital obs; on all 3 long-history Synthea patients the last temperature
  (2007 / 2020 / 2021) and SpO2 (2023 / 2014) fall outside those 100, so the tile says "not recorded" although a reading
  exists. Ready fix (verified live, fhir2 supports it): `Observation/$lastn?patient&code=<vitals>&max=11&_count=100&_summary=data`
  (latest 11 per vital, server page cap 100, 0.11-0.17 s). Not built: it changes what the clinician sees (an old reading
  with its old flag appears, stale-marked) and TASK-0049 is "no clinical behaviour change". Owner / clinician to decide.
  **Resolved 2026-12-15 (orchestrator decision, BUG-0072, S2 correctness):** built. Tiles read `$lastn` (max 11 per
  vital, one 100-row page; falls back to the newest-100 search if the server rejects it). An older reading keeps its
  date + "Older" badge and, past `staleVitalsHours` (default 24 h), its age in muted words ("19 years ago"); its old
  flag still shows (safety info never hidden). "Not recorded" only when $lastn found none for a core vital sign
  (BP, HR, Temp, RR, SpO2); after the fallback it says "Not in recent readings". Still welcome: clinical sign-off on
  the "old reading" threshold (reuses staleVitalsHours = 24 h; a per-vital threshold, e.g. weight in months, is an
  option) and on showing an old reading's original High/Low flag.
- **TASK-0018 (2026-12-15, ai-gateway: assistant eval close-out; best guesses, owner may change):**
  - 23 new synthetic expected outputs in `harness/evals/assistant/cases.jsonl` need human approval.
  - Three gateway guards were added (`assistant.plain_guard`):
    - "note: …" is dictation: no other action comes from its words.
    - A patient named in the request is opened before the write, so the write never goes to the open chart.
    - Drug order fields must come from the user's words (SEC-0402).
  - In a locked chart where the phone sent no patient name, any capitalised name is refused (fail closed). Owner: confirm, or ask to match names case-insensitively against the chart.
- **TASK-0018 (2026-12-15, humanizer): read cards are not automatic.**
  - On the phone, reads (open patient, open screen, tasks…) open when the card is tapped. TASK-0038 #7 says "nothing on a card runs by itself".
  - ADR 0006 v2 and the owner's 2026-12-03 ask say reads run at once.
  - Owner: keep one tap (current, more predictable on a phone), or auto-run `auto`-tier reads when they are the only action?
- **BUG-0074 (2026-12-15, humanizer): Hindi unit words on the "कुल" (Total) line are a draft.**
  - `src/frontend/esm-agenticmrs-ui/src/chart/patient-language.ts` `HI_QTY_UNIT` / `hindiQuantity`: tablet गोली/गोलियाँ, capsule कैप्सूल, box डिब्बा/डिब्बे, pack/packet पैकेट, strip पत्ता/पत्ते, bottle बोतल/बोतलें, tube ट्यूब, sachet पाउच, vial शीशी/शीशियाँ, ampoule एम्प्यूल, inhaler इनहेलर, puff पफ़, drop बूँद/बूँदें, carton कार्टन, kit किट. Unknown units keep the stored English word.
  - The Total line uses the plural ("30 गोलियाँ"); the dose line keeps the common prescription form ("2 गोली"). A Hindi-speaking pharmacist/clinician should read both. Same review as the TASK-0044 #7 Hindi draft.
- **BUG-0076 (2026-12-16, humanizer): early safety reads now run on "2g" too (best guess, owner/security may change).**
  - Chrome calls any line with RTT >= 1400 ms "2g" (DevTools Slow 3G too), so skipping 2g skipped the target line.
  - Chosen: no 2g skip. The shell's reads are *held* (they don't expire) only while the loading shell is on screen.
    The summary adopts them (normal 5 s TTL from then), or the shell's unmount drops them. No longer fixed TTL (SEC-1200).
  - Also chosen: patient rows fetch the summary chunk in idle time (once per page load; skipped offline / Data Saver).
  - Open for security: whether a held entry should also be dropped on a session-user change that keeps the route
    (today the sign-in route change releases it; SEC-1200 tracks the wider clear-on-user-change).

- 2026-12-15 · BUG-0081 · billing content sign-off (DRAFT, applied in dev): `knowledgebase/billing/payment-modes.json` `retire_stock` (`status: draft`) retires the billing module's stock payment modes Cash (duplicate of the knowledgebase Cash), Bank transfer and Paypal via Initializer `Void/Retire` (no deletes; 0 payments used them). Owner: approve (set `status: approved`), or move Bank transfer / Paypal into `modes` if the clinic takes them.

- 2026-12-15 · BUG-0078 · clinical content sign-off (DRAFT, used in dev): `knowledgebase/clinical/order-defaults.json` (`status: draft`, cited EDQM / CIEL / ISMP). The phone's medicine form fills the route from its `form_routes` (Tablet, Capsule -> Oral) and shows its chip shortlists (dose units, routes, frequencies, 3/5/7 days). `order_sentences` is empty on purpose: `kb-check` refuses sentences until `status: approved`. Owner / clinical lead: approve the file, then add order sentences (dose + frequency per drug concept) if wanted; each one saves the dose typing + frequency tap. Chosen meanwhile: no dose or frequency is ever pre-filled; quantity is worked out (dose × frequencyPerDay × days, rounded up) only when the dose unit is the dispensing unit, shown as "Worked out … Check it." and never over a typed value.

- 2026-12-16 · TASK-0052 · duplicate-safe retries (schema, ADR 0014 proposed). Chosen without owner input: the phone mints the record uuid once per save and reads by uuid before any resend; coded problems move from FHIR `POST /Condition` to REST `POST /condition` (fhir2 4.3.0 ignores client ids); immunizations, appointments and attachments use a check-before-resend read (no client id possible). Resends always need the user's tap. Upstream follow-up: fhir2 update-as-create / `If-None-Exist`. Owner / security: confirm the verify rule (SEC-1240..1242 in the TASK-0052 handoff).

## 2026-12-16 orchestrator: security follow-up (from ui-tester review4)
- A low-privilege persona (therapist) could POST a provider attribute (its own Nostr npub) on first open of Messages. Users without Manage Providers may be able to set or swap a provider's npub (related SEC-0400/SEC-0401). Tag-only per owner policy; next security lane to tag it and confirm the exact privilege. Changing privileges needs owner approval.

- 2026-12-16 · BUG-0097 · humanizer · bottom-bar labels (chosen without owner input; owner may change). Industry standard: Material 3 navigation bar (https://m3.material.io/components/navigation-bar/guidelines: labels short, one word if possible, not truncated, shown under the icon; 3-5 destinations) and Apple HIG tab bars (https://developer.apple.com/design/human-interface-guidelines/tab-bars: short single-word titles, always visible; up to 5 tabs on iPhone). Chosen: labels always visible at the default text size on 360-430 px phones; the Assistant's visible word is **"Ask"** (accessible name "Ask the assistant", WCAG 2.5.3); six-item bars get 8 px insets, 4 px track padding, 11 px labels, selected item = moss pill without bold (M3 active indicator) -> 56 px slots at 360, 61 at 390. Icons-only stays only for enlarged text (TASK-0038 #3). Open for owner: both guidelines cap the bar at 5 destinations; our app bar (with Queue) and patient bar (Summary·Vitals·Results·Ask·Orders·Notes) have 6. Keep 6 (current), or move one item into the menu (e.g. Queue -> menu for clinicians, Results/Orders -> one "Chart" tab).

## 2026-12-16 OWNER DECISION: narrow non-admin roles (SEC-1270/1271)
Owner (2026-12-16, in session): admin keeps access to everything clinical and front-desk roles have. Approved: narrow doctor, nurse, therapist, front desk, cashier (and other non-admin) roles to only what their job needs, removing the inherited `Privilege Level: High`. Conditions: Initializer config, DB backup first, ui-tester re-runs every persona journey before it is kept. Lane: TASK-0057.

- 2026-12-17 · BUG-0106 · humanizer · deferred-read gate on HTTP/2 (chosen without owner input). Industry basis: RFC 9218 (Extensible Prioritization for HTTP, https://www.rfc-editor.org/rfc/rfc9218) leaves scheduling to the server, and nginx does not reorder HTTP/2 responses by priority, so the client holds non-urgent reads itself (same idea as Chromium's HTTP/1.1 delayable-request throttling). Chosen: while the chart summary loads, `low` reads wait for the strip's reads, at most 3000 ms (`LOW_GATE_MAX_MS`); only when the page did not come over HTTP/1.x (unknown protocol = wait). Trade-off: the vitals card's flowsheet tiles (and programs / guardian / queue list) start ~2.4 s later on slow 3G over HTTP/2. If ui-tester finds the vitals card too late, move the flowsheet read into step 1. Server-side alternative (nginx/H2 priorities or a dedicated API batch) parked for setup.

- 2026-12-17 · TASK-0057 · humanizer · phone side of the role narrowing (chosen without owner input; owner may change). Basis: least privilege / minimum necessary (45 CFR 164.502(b)); WCAG 2.2 3.3.1 and our copy guide 3.7 (hide actions the user can never do; errors say what happened and what to do). Chosen: (1) ONE map `src/frontend/esm-agenticmrs-ui/src/shell/button-privileges.ts` (button id -> privileges the endpoint's service checks, read from the service classes on this stack), applied on top of the persona button matrix; unknown privileges = shown. It follows the SERVER, so it differs from the TASK-0057 handoff list where the server allows the write: doctor keeps "patient photo" (Add Observations), therapist keeps ward admit/transfer/discharge and Record vitals (Add Encounters + Add Observations). (2) A read refused for the role now shows the section head + "Not available for your role." (was: section hidden), so a missing section is never read as "nothing recorded"; safety strip says "Allergies and alerts are not available for your role. Ask a clinician if you need them." (3) "Recorded by" names: no GET /user without Get Users; no encounter-provider fallback because the critical-notice obs sit on the lab ORDER's encounter (its provider = the orderer, the wrong person); the login name stays. (4) Lab-only mode keyed on Organizational: Lab Technician (or its two Application roles) + Edit Orders; SEC-1122 retired. Open for owner/setup: after apply, NO non-admin role holds Manage Queue Entries, Manage/View Appointments, Create/View Attachments, Get/Assign Beds, and Lab Technician lacks Edit Encounters (lab Save results). The phone hides those buttons; the roles decide (TASK-0057 Progress 2026-12-17).

- 2026-12-17 · BUG-0121 / BUG-0130 / BUG-0122 · humanizer · re-sign-in and work location (chosen without owner input; owner/security may change). Basis: O3 esm-login-app (session location is set by `POST /session {sessionLocation}` right after the password sign-in) and the phone's own login screen (saved default, else "Where are you working?"). Chosen: (1) "Sign in again" puts the work location of the last signed-in session of this page load back on the new server session (`setSessionLocation`) before the sheet closes, when the SAME user signs in; (2) a DIFFERENT user (SEC-1290 case), or a location the server refuses, gets a "Where are you working?" step inside the same sheet (the form under it stays); "Not now" there keeps the sign-in and shows a warning toast to check the location on More; (3) the top-level `location`/`locationUuid` of a save body is not counted as an "edit" in the TASK-0052 retry copy; (4) a 401 when nobody signed in during this page load (new phone, session ended before the app opened) goes to the app's sign-in page with `returnToUrl`, not the sheet; a save's 401 always asks in place. The remembered location/user uuids live in memory only (`utils/session-memory.ts`), never on the device. Open for security: whether a different user may sign in over another user's open form at all (SEC-1290, SEC-0320).

- 2026-12-18 · BUG-0106 remainder / BUG-0140 · humanizer · allergies vs dock/vitals on HTTP/2 (owner trade-off unresolved; chosen without owner input, best guess = **allergies first**). Basis: RFC 9218 (https://www.rfc-editor.org/rfc/rfc9218, the server schedules; nginx does not reorder H2 responses), WICG Network Information API `effectiveType` (https://wicg.github.io/netinfo/). Chosen: on a slow (effectiveType below 4g) multiplexed line, step 1's non-strip reads (flags, `$lastn` vitals, problems, visit, the dock's queue read, and now the flowsheet tiles) leave `STEP_ONE_REST_DELAY_MS` = 400 ms after the strip's reads instead of together with them, so allergies no longer share the line (target: allergies on :8443 <= :80). Not "wait until the strip answers" (that costs a full round trip: vitals +2 s, the BUG-0140 regression). Cost on slow 3G :8443: vitals card / dock ~0.3-0.4 s later than VERIFY15 (~2.7 -> ~3.0 s expected), still ~1.5 s ahead of :80. Fast lines and HTTP/1.1: no delay. Owner may choose "dock first" instead (set the delay to 0) or tune the 400 ms after ui-tester's numbers.

- 2026-12-18 · TASK-0062 · humanizer · persona-file edits and choices (chosen without owner input; owner may change). Basis: PERSONAS.md 2-3, 9-10, 13 and the live role list (`GET /ws/rest/v1/role`, 2026-12-18) + TASK-0063 login mapping.
  - **Persona files edited (owner files):** `pharmacist.json` roles = `Organizational: Pharmacist` (intended, not on the server) + `Inventory Dispensing` (what the pharmacist login holds), new `roles_note`; `lab_tech.json` `roles_note` = role confirmed live; `midlevel.json` `roles_note` += shares `Organizational: Doctor` with doctor, so every Doctor user merges both (sign direct, requires_supervisor false: no supervisor step until a mid-level role exists). `Application: Uses Patient Summary` is in no persona's roles (many logins hold it). All 7 files: `referral.save` moved from `proposed_show` to `show` (doctor, midlevel, admin = 1; others 0); `derived.catalogue_via_gates` and `privileges.for_shown_buttons / for_proposed_buttons` regenerated; the resolved "referral.save gated_by order.new" review flag removed (nurse, pharmacist). `proposed-buttons.json`: `referral.save` deleted. `buttons.json`: inline `personas` removed (one source = the persona files), `referral.save` is switch 68, `referral.print` gated_by `referral.save`.
  - **Note kinds on the phone (my mapping, not in PERSONAS.md):** Clinician note (SOAP) = visit / progress / consult / referral / discharge; Quick note = any note type (nursing, pharmacy, admin…); Hand-over = hand-over. So nurse and pharmacist keep the Clinician note (progress / consult) without visit diagnoses; clerk gets Quick note only. A persona with no note types (lab_tech, note.write = 0 anyway) falls back to Quick note if it reaches New note by URL (server decides).
  - **sign = none hides:** order.new, order.sign, order.stop, medicine.add, medicine.stop, referral.save (+ the catalogue entries gated by them), and the Finish visit "Prescribe" link. "Add in note" for diagnoses is not offered when the persona's notes carry no visit diagnoses.
  - **Unmatched users** keep the permissive policy default (same as buttons, PERSONAS.md 11 open owner decision).
  - Open: PERSONAS.md says `personas/*.json`; the files sit in `knowledgebase/ui/` and kb-sync reads them there (everything except buttons.json / proposed-buttons.json).

- 2026-12-18c · BUG-0170 / BUG-0171 / BUG-0173 · humanizer · persona cycle 1 follow-ups (chosen without owner input; owner may change). Display only; no roles, privileges, note kinds or encounter types changed.
  - **BUG-0170 route gates:** a screen whose every entry point is a persona switch now checks the same rule at the route (`shell/role-gate.component.tsx`, `useShowButton` = persona show + privilege map + order policy): New order (order.new / medicine.add / referral.save; sign = none hides all three), New note (note.write), Register patient (patient.register), Edit patient details (patient.edit), Fill form (form.fill). Otherwise one screen: title of the screen, "Not available for your role." / "Ask your clinic admin if you need it." and one Back button (copy guide 3.7). Manage queues keeps its own in-screen line (TASK-0059). Side effect to confirm: the doctor and mid-level files have patient.register = 0 and patient.edit = 0, so a doctor who types `/register` or `/patient/<id>/edit` now gets this screen too (their buttons were already hidden). SEC-1351 (refs SEC-1330, SEC-0484).
  - **BUG-0171 note framing:** basis = copy guide (standard clinical terms) and common practice (nursing notes are usually narrative / DAR or focus charting, e.g. the Focus Charting DAR format; pharmacist consult notes are usually SOAP). Same three phone kinds and the same encounter types (Visit Note, hand-over); only the words change, chosen from the persona's `note_types` (`noteFraming` in `shell/persona-policy.ts`): any persona with `visit` (doctor, mid-level, admin, unmatched users) keeps "Clinician note" / "Quick note" / "New visit note" and the SOAP prompt. Nurse = "Progress note" (SOAP, from `progress`) / "Nursing note" (placeholder "What you saw, what you did and how the patient responded…") / "Hand-over". Pharmacist = "Consult note" (SOAP, from `consult`) / "Pharmacy note" ("Medicines reviewed, advice given, follow-up…"). Clerk = "New admin note" ("What happened at the desk, e.g. called to rebook…"), hint "Saved as an admin note in the current visit, under your name." Hand-over title is now "New hand-over note" (was "New visit note"); the loading frame says "New note". Open for owner: the admin / nursing / pharmacy note is still stored as a Visit Note encounter (no own encounter type or note-type obs yet), so the chart lists it as a visit note; a real note type is schema + clinical sign-off (SEC-1330 server side).
  - **BUG-0173 lab-only mode (orchestrator decision: persona file is the spec):** the lab entry (`access.limitedEntries`, `onlyRoles`) gets `personaScreens: true`. It keeps the /lab landing and also opens each screen in `PERSONA_SCREENS` (`shell/app-access.ts`) whose switches the persona shows: Queue (queue.callIn / callNext / done), Messages (message.new / send; also already in the entry's routes), and the Assistant (assistant.open). Bottom bar = Laboratory · Queue · Ask · More; menu = Laboratory, Queue, Messages, Assistant, More, Settings. The Messages menu entry has no switch of its own (buttons.json `nav.menuApp`), so it follows the route. In this mode a queue row / "Call in and open chart" opens the patient's Results (the only chart screen allowed) instead of a summary that would bounce back to /lab. Not opened: Today, Patients, other chart screens (no `show` switch asks for them). The Dispensing fallback entry (users without Get Patients) is unchanged. Assistant tools that open other screens still land on /lab; queue writes need Manage Queue Entries on the server. SEC-1350 (refs SEC-0483, SEC-0484, SEC-1271).
- 2026-12-18d · BUG-0190 / BUG-0160 / BUG-0161 / BUG-0191 · humanizer · load-order and sheet-height choices (chosen without owner input; owner may change). Display and load order only; no clinical rule, read count or write changed.
  - **BUG-0190 dock code on HTTP/1.1:** asked for once the safety strip's reads have answered and at most 6 step-1 reads are still out (allergies first, then the dock code), not at mount. Early dock taps on slow 3G :80 then wait ~1.5-1.8 s for the real sheet (VERIFY22 0.12 s, but allergies were 1.9 s later). Owner rule applied: the strip never waits for code.
  - **BUG-0160 `?open=visit-summary` / `discharge-summary` on HTTP/1.1:** the vitals, problems, dock queue and flowsheet reads, and the summary's low reads, wait (max 6 s) until the sheet has sent its own reads. The strip, the patient flags and the medicines are never held. Under the open sheet the vitals card / problems show ~1-3 s later on slow 3G. While an `?open=` sheet is open the 6 s cap no longer shows a still-loading slot under it.
  - **BUG-0161 / BUG-0191 held sheets:** a dock sheet (Start visit, Finish visit, Add to queue, Send to…) opened before its options are known opens at one fixed height (min(86dvh, 37.5rem), ~600 px at 390x844) and keeps it for that opening; short lists leave free space above the footer. Finish visit is always opened while "Checking…", so it always uses this height. Alternative if the owner prefers natural height: remember the last-seen counts per location (no PHI) and size from them.
- 2026-12-18e · TASK-0066 · humanizer · order acknowledgement, phone side (chosen without owner input unless marked; owner may change). Display only; no role, privilege, order or clinical rule changed. Spec: `docs/design/screens/order-acknowledge.md`.
  - **Orchestrator decision (after SEC-REVIEW-2026-12-18 R1): clerk `order.acknowledge` = 0 for now.** `acknowledge_scope_keys: ["clerk"]` stays in `clerk.json`, with a `roles_note` and a `derived.review_flags` line: hidden until a ReferralOrder order type exists and the server filters the clerk scope without core Get Orders (TASK-0065 handoff). kb-check warns (not fails) on keys kept while the switch is 0. A persona with the switch at 0 adds no scope in the merge, so a clerk + nurse user acknowledges as a nurse only. nurse, pharmacist, lab_tech, admin = 1.
  - **Field name:** `acknowledge_scope_keys` (a list, not the singular `acknowledge_scope_key` in the task text), because admin holds all four scopes. Values = the server scopes (`nurse`, `pharmacist`, `lab`, `clerk`).
  - **Row scope rule:** the specific scope first (drug order → pharmacist, test order → lab, referral order → clerk), else nurse, else none. So admin acknowledges a drug order as a pharmacist verification, and a lab order as "received". The phone's "Other" free-text orders are test orders, so they are on the lab list (same as the server).
  - **One tap, no note sheet:** PERSONAS.md says "optional note"; it is not offered (keeps 1 tap; Undo is in the toast). Add a note only if the owner wants one.
  - **Unknown outcome:** not resent by itself (CLAUDE.md rule 3); the button turns into Try again, which re-POSTs the same client uuid (server: same row). 401 counts as unknown (the app's sign-in sheet opens).
  - **Locations:** only the nurse list sends the session location (server requires it). Pharmacist / lab / clerk lists are clinic-wide (a Pharmacy / Laboratory session location would filter them to encounters placed there).
  - **Laboratory / Dispensing rows** get Acknowledge from one pending-list request (limit 200), not one read per row; rows beyond 200 pending get the button once earlier ones are done. The sheets read who acknowledged.
  - **Dispense warning** shows for anyone with the feature on who can dispense (button only for the pharmacist scope); never while the acks are unknown (no wrong warning).
  - **Availability probe:** `GET /agenticmrs/orderack?order=00000000-0000-4000-8000-000000000000` once per session (only when switch + privilege + scope are there); 404 or 403 = hidden.
  - **"Acknowledged by" lines** are shown only to users who have the feature (a doctor does not see them yet). Showing them read-only to doctors needs Get Orders only. Owner decision.

## 2026-12-19 · TASK-0064 v6 · orchestrator decisions after VERIFY25 (owner may change)
- Clerk gets **Get Observations** (owner's clerk.json `baseline_read` asks for it; fixes BUG-0228 note save / Records upload 500 / patient photo). Clerk still gets no core Get Orders (SEC-REVIEW-2026-12-18 R1), so clerk `instructions.open` stays hidden (BUG-0226).
- Until cycle 4 (cosign) exists, personas with `order_policy.sign = cosign` (nurse, pharmacist) get no order entry points on the phone (BUG-0225: they reached "Review and sign" with no Sign button). v6 therefore **removes Add Orders from nurse and pharmacist now**, so SEC-1354 closes early. Pharmacist pause/close keep working through Edit Orders.
- Family link "Add as a person" is hidden without **Add People** (BUG-0223); clinicians are not given Add People.

## 2026-12-19 · TASK-0067 · humanizer judgement calls (owner may change)
- Clerk `record.delete` stays **0**: deleting a record voids its obs (DELETE /attachment needs Edit Observations). The server can't limit that to the clerk's own uploads, and Edit Observations would let the front desk change any clinical obs. Mis-scans are removed by a clinician or the admin. To change it: set 1 in clerk.json and grant Edit Observations.
- Pharmacist New order with one allowed tab shows **no tab row**. A `?kind=lab` / referral link, an assistant test draft or a lab "Order again" falls back to Medicines. An existing order of another type says "This type of order is not available for your role. Nothing was copied." The summary's "Order a test" is hidden for personas without the `lab` type.
- `baseline_read` is the same for every persona: the TASK-0067 §1 clinical reads plus the metadata reads in button-privileges.ts / the v6 "Uses Patient Summary" role (visit / encounter / program / order metadata, Get Diagnoses, Get Notes, Get Forms, Get Queue Rooms, View Appointment Services, View Metadata Via Mapping).

## 2026-12-19 · TASK-0070 · humanizer judgement calls, cosign phone side (owner may change)
- **Admin `order.submitForCosign` = 1** (the caller listed admin as cosign + inbox only). The owner's 2026-12-04 rule "admin: every switch 1" and TASK-0070 "admin both" win. No visible effect: Send for cosign only appears for a sign = cosign persona, and the admin signs directly.
- **Rows are 48 px**, not the 44 px asked: ADR 0008 (≥ 48) is binding and also meets 44.
- **Mid-level cosigns** (switches 1, `can_cosign_for` ["nurse"]): the server lists every eligible holder of Cosign Orders + Add Orders, and roles v8 gives mid-level Cosign Orders.
- **Cosigner second line = "{role} · {provider id}"**: the server has no team / location for a cosigner yet (handoff to schema). The id tells two people with the same name apart.
- **Admin override list**: the server has no "all pending" list, so the admin reaches other doctors' requests from the patient's chart Orders ("Awaiting cosign" section). `/cosign` shows only the admin's own and says so.
- **The nurse has no menu item** (`nav.cosignInbox` = 0 for the nurse, as asked): "Sent for cosign" sits on Tasks, with a top alert and a Today tile while one is returned.
- **Cosign is one tap** on the request screen (like Sign order, after the lines, note and allergy alert are shown); no confirm sheet. Return needs a reason (3+ letters); Withdraw's reason is optional.

## 2026-12-19 · TASK-0072 · humanizer judgement calls, consults phone side (owner may change)
- **Request from the chart, not a New order basket tab.** A consult is not an order (no Sign, no basket, ADR 0017 §1). Entry points: summary "Consults" section (head action Request), Menu › This patient › Consults, and a one-tap link on New order's Refer tab ("Inside this clinic? Request a consult instead"). Finish visit is unchanged.
- **Requester news window = 72 h** (`CONSULT_NEWS_HOURS`): an answer usually arrives as CLOSED (answer + close in one call), so "answered or declined in the last 72 h" (plus any ANSWERED not yet closed) is highlighted on Today / Tasks. No server "seen" flag exists.
- **Answer = Visit Note only**: the composer hides the hand-over kind for `?consult=` (the module accepts only the GP note types, default Visit Note).
- **A saved note whose /answer failed** is remembered in memory only (no storage, SEC-0070); the consult screen offers "Mark answered with your note". Lost on reload: the consultant can then write answer again (a second note) or ask an admin.
- **Feature probe = GET /consult/services**, 404 remembered for the tab session (BUG-0210 pattern, cleared on sign-out): after 1.6.1 is deployed, signed-in users see consults after their next sign-in or a new tab.
- **Respond buttons need the note privileges too** (Add Encounters, Add Observations, Get Visits, Get Concepts, Get Observations): a consultant who cannot save the note sees no Accept / Decline either.

## 2026-12-19 · TASK-0073 · humanizer judgement calls, Mark order done (owner may change)
- **No comment sheet: Mark done is 1 tap.** Findings go in a nursing note or vitals as today; the stored comment has room for a note (" · {note}") if nurses ask for one later.
- **Never on drug orders.** Dispense (pharmacist) and the future Medicine given (MAR, `medicine.administer`) own them; a fulfiller COMPLETED on a drug order would move it to "dispensed" on the Dispensing screen.
- **Test orders only before the lab starts** (fulfiller none / RECEIVED), for bedside / point-of-care tests. Once the bench sets In progress the lab owns it. Clinical review welcome: a nurse "done" on a lab test moves it to the bench's Done bucket without results.
- **"Done by {name} · {ISO time}" lives in fulfillerComment** (plain English, desktop shows it as is): core records no user or time for fulfiller updates (auditInfo.changedBy null, checked live). SEC-1520 until a server audit exists.
- **Not on Tasks "Orders to acknowledge" rows**: the pending list has no order type or fulfiller status; the row tap opens the patient's Orders (2 taps).
- **Doctors, mid-levels, pharmacist, lab tech, clerk = 0** (persona files' proposed values). The lab tech completes through Laboratory, the pharmacist through Dispense.

## 2026-12-19 · TASK-0074 MAR · owner decisions recorded (see TASK-0074 "Owner decisions")
CMS timing windows; doctors + mid-levels + nurses record doses; allergy soft stop with 3 reasons; no mandatory second check (configurable, default off; BCMA later); proposal defaults for the rest.

## 2026-12-19 · TASK-0074 / TASK-0075 MAR backend (episodes 1.7.0) · best-guess calls, built (schema)
- **More often than every 4 h = time-critical ±30 min** (ISMP 2011); q4h itself ±60; STAT / one-time due from the order start, overdue after 30 min; PRN by interval only (CMS excludes them).
- **`second_check.mode` default `ai_label`** (TASK-0075 supersedes "default off"): label photo required before a high-alert Given, optional otherwise.
- **R1:** the order must be active at the dose time AND now (a late entry against an order stopped since is refused; record it in a note).
- **R2:** a Given may follow a Not given for the same slot (patient back from scan); nothing may follow a Given.
- **R3:** scheduled: no Given within half the interval of another Given; a dose more than half an interval before its slot is "not due".
- **Free-text dosing / unknown frequency:** "no set times"; any dose > 0, flagged FREE_TEXT_DOSE / NO_SET_TIMES.
- **Ward list:** the newest Admission / Intra-Hospital Transfer / Transfer / Bed Assignment encounter of the active visit decides the ward (Discharge removes); location children included.
- **Label compare:** whole words only; extra active words on the label (e.g. "+ clavulanate") = mismatch; salts optional on either side but must agree when both shown; spelling variants (sulphate/sulfate, paracetamol/acetaminophen ...) in the knowledgebase; a missing strength when the order has one = unreadable, never match.
- **Concept FSNs** prefixed ("Medication not given: …", "MAR outcome: …") to avoid clashes with CIEL names; SNOMED / CIEL mappings left empty for clinical mapping.

## 2026-12-19 MAR phone side (humanizer, TASK-0074 / TASK-0075) — best guesses, built, review later
- **Route change** not on the phone in v1: the dose is recorded on the order's route; a different route is a new order (server `routeChange` still opens a reason field if it ever answers it).
- **Second checker** (modes `optional` / `required_for_high_alert`) not recorded on the phone: no checker sign-in endpoint exists (proposal §5.4, AUTHN review). `required_for_high_alert` blocks Save with a plain line; `optional` shows info only. Default `ai_label` is unaffected.
- **Held** sits behind Not given ("Held (clinical decision) instead"): 5 taps vs budget 4, to keep two buttons per row.
- **Early reasons** (not in the proposal): "Patient leaving for a test or procedure", "Patient's usual time", Other. Late adds "Recorded after downtime" (§4.9).
- **Entered-in-error reasons**: Wrong patient, Wrong medicine or order, Wrong dose time, Recorded twice, Other; "Was the dose actually given?" Yes / No / Not sure, written into the void reason text.
- **Undo** shows only on this phone, for 10 min from the save (memory only); the server's own-record rule (24 h) covers Entered in error.
- **Dose history** = last 72 h (server maximum), not 7 days.
- **Read-only Due list** for personas without the switch (pharmacist, lab tech, clerk) once the module answers; they never see buttons.
- **Label token freshness**: the phone drops a token 20 s before the server's 5-min limit and asks for a retake.
- **Photo without a decoder** (old WebView): JPEG cleaned byte-wise (EXIF/XMP/IPTC/comments removed, ICC + Adobe kept), else refused.

## 2026-12-20 · SEC-1563 · orchestrator decision (owner may change)
Fix rather than accept: the signed label token is bound to the order + patient (BCMA practice: each scan is tied to the patient and the order). Spec in TASK-0075 "Token bound to order + patient".

## 2026-12-23 BUG-0352 / BUG-0356 phone side (humanizer) — best guesses, built, not deployed
- **Lookback = `late_entry_max_hours`** (24 h, knowledgebase) for the summary row, Medicines › Due and the ward / Tasks counts. A missed slot older than that leaves the list; the server refuses a later entry anyway (R11). Whether such a dose should still show (e.g. "Not recorded, ask the prescriber") is a clinical decision.
- **Setting not loaded** (config `mar.lateEntryMaxHours` = 0) → read 60 h back (72 h server maximum − the server's 12 h ahead), so a missing setting never hides a missed dose. The dose sheet's "last 24 hours" time bound is unchanged (still typed; the server checks).
- **Given and recorded** now lists records back to `from` − 24 h (the server's rule), i.e. up to 48 h; the group stays collapsed.
- **Renewal-chain contract (1.7.6) guessed**: a record of an earlier order is recognised by `record.earlierOrder: true` or `record.order` (uuid or ref) ≠ the item's order; item warnings `SAME_DRUG_*` or any code with `EARLIER_ORDER` / `PREVIOUS_ORDER` count as "another order". 1.7.5 sends none of these: only `SAME_DRUG_OTHER_ORDER` + same-concept orders in the list are used.
- **Warning only, never a block** on the phone: "Check other order" badge + a line before Save, no extra tap or confirm (tap budget unchanged). The server's duplicate / interval refusal is the stop.
- **Refusals on 500**: a body with an `agenticmrs.mar.` code is treated as a refusal on 500 too (BUG-0355 lesson); a "Not recorded. …" message with no code is shown in the sheet.

## 2026-12-23 BUG-0352 / BUG-0356 server side (schema, episodes 1.7.6) — best guesses, built, not deployed; clinical sign-off needed
- **Chain = `Order.previousOrder`** (REVISE / RENEW), followed at most **10 steps** (`MarService.CHAIN_MAX_DEPTH`) and only
  while an earlier order **ended within 72 h** of now (`MAX_PERIOD_HOURS`: a save reaches back at most
  `late_entry_max_hours` 24 h + the 24 h count window; a due list at most 72 h). The walk stops at another patient, another
  drug concept, a loop or a non-drug order. A voided earlier order still counts (its dose records are valid until voided).
- **What carries over:** one Given per slot (by scheduled time, so a slot of the new order filled on the old one reads
  given), Not given / Held after a Given refused, minimum interval (half the new order's interval), PRN interval and
  24 h count, one-time doses once (a revised STAT already given cannot be given again on the revision; a new STAT order
  is needed). Interval / count use the NEW order's frequency.
- **Stop + order again** (no link): warning `SAME_DRUG_OTHER_ORDER` only when the ended same-concept order has a Given
  within **24 h** of the dose (an ended order with no recent dose is no double-dose risk, so no noise). Never a refusal.
  Whether this should be a hard stop inside the minimum interval is a clinical decision (owner).
- **Default look-back** without `from` = max(12 h, `late_entry_max_hours`), capped at 60 h (72 h − 12 h ahead). Patient
  list, ward list and Tasks counts share it (all go through the same controller default; the phone now sends `from` anyway).
- Not done (BUG-0352 "Also"): doses of a stopped order with no successor are not shown on the Due screen (R1 stands);
  the chart history still has them. Owner/humanizer to decide whether Due shows "given minutes ago on a stopped order".
- Concurrency: only the newest order row is locked; SEC-1590 (P3) tags the sub-second race of a save on the old order
  during the renewal commit.

## 2026-12-23 BUG-0360 server side (schema, episodes 1.7.7) — best guesses, built, not deployed; clinical sign-off needed
- **Carry over** (proposal §5.3 "an empty slot stays until someone records Given / Not given"; late-entry practice): the
  renewed item lists the chain's earlier orders' past slots with no record, from max(`from`, now − `late_entry_max_hours`)
  to when each earlier order ended, as `earlierOrder: true` + `order: <that order's uuid>`. Status is computed as usual:
  overdue (Not recorded once the next dose time of the medicine, on any order of the chain, has come) or due now (a slot
  whose window was still open at the renewal). Counts, ward list and Tasks pick them up (same slots list).
- **Not invented:** no slot of an earlier order at or after the renewal; a time that is also a slot of a later order of the
  chain is listed once (the later order's). Voided earlier orders: not listed, not recordable.
- **Scope guess:** only scheduled earlier orders, and only on non-as-needed renewed items (the phone sends no dose time for
  as-needed items). Scheduled → as-needed change: the old missed slots are not carried (owner to decide; alternative: the
  renew review warns "2 doses not recorded" before Sign, BUG-0360 "Fix idea").
- **Storage:** the dose is stored on the earlier order (the order active at the slot time), warning
  `SLOT_OF_RENEWED_ORDER` stored with it. Current phone body (obs.order = renewed order + the slot time) is resolved on the
  server; a body naming the earlier order is accepted as well.
- **Given vs Not given:** a late **Given** is accepted only if its dose time is while the earlier order was active (late
  entry of a dose given before the renewal). A Given after the renewal for an old slot is refused (`orderNotActive`, "record
  it as Not given and ask the prescriber"), because after the renewal the new order's schedule and dose decide. **Not given /
  Held** may be recorded now. Owner to confirm (alternative: allow "Given late" after renewal under the old order's dose).
- **Bounds:** the slot and the dose time must both be within `late_entry_max_hours` (24 h); the renewed order must be
  active now; chain walk as 1.7.6 (10 steps, ended within 72 h, same patient + drug concept). Checks use the earlier
  order's dose, route and schedule and the whole chain's records.
- SEC-1591 (P3, INPUT): a body naming the earlier order finds the active successor by walking each active same-drug
  order's chain; the successor's row is locked after the earlier one (tagged, not hardened).

## 2026-12-23 BUG-0360 phone side (humanizer) — best guesses, built, not deployed
- **Order sent for a carried slot = `slots[].order`** (the earlier order), and the label photo is taken for that order too, so the signed token's order matches the order named on save (the server verifies the token against the order the client named). The server also accepts the renewed order; we chose the earlier one because the dose is stored there.
- **One-tap switch to Not given only after a refused Given** on a carried slot (`orderNotActive`); the sheet stays open instead of closing (all other `orderNotActive` refusals still close the sheet). The phone does not pre-block Given on a carried slot: the server decides which dose times may still be Given.
- **"Overdue" instead of "Not recorded"** in the carried line while the server has not yet marked the slot `notRecorded`.
- **`SLOT_OF_RENEWED_ORDER` = information** ("Saved on the earlier order. It was due before the order was changed."), success level, no double-dose line.

## 2026-12-23 BUG-0361 / BUG-0362 server side (schema, episodes 1.7.8) — best guesses, built, not deployed; clinical sign-off needed
- **Slot dose (BUG-0361):** every slot of `GET /agenticmrs/mar` carries `orderNumber`, `dose`, `doseUnits`, `route` of the
  order it belongs to (earlier order for `earlierOrder: true`, else the item's order). Chosen over "accept either dose"
  (the BUG-0361 fix idea's alternative) because the dose given before a change is the earlier order's dose; accepting the
  new dose for an old slot would chart a dose nobody ordered at that time.
- **Dose check kept** against the earlier order for a carried slot. Refusal words on a carried slot (`doseMismatch`):
  "Not recorded. The dose given (2) is not the dose of the earlier order ORD-n (1 Tablet, Oral) for the 19 Dec 14:30
  dose. This dose was due before the order was changed: record the earlier order's dose, or ask the prescriber."
  Own slots keep the 1.7.7 words.
- **As-needed successor (BUG-0362):** a late entry (Given / Not given / Held) for an earlier scheduled order's slot whose
  active successor is as needed is refused, `orderNotActive`, "Not recorded. The HH:MM dose belongs to the earlier order
  ORD-n, which was changed to as needed at HH:MM. Missed doses of the earlier schedule are not carried to an as-needed
  order. Ask the prescriber and record it in a note." Same rule as the due list (`plan.kind != PRN`). Keeps the parked
  "PRN-change scope" (DEFERRED 2026-12-23 BUG-0360): if the owner decides to carry them, both the list and the save change.

## 2026-12-23 BUG-0361 / BUG-0363 phone (humanizer) — best guesses, built, not deployed
- **1.7.8 contract (confirmed by the orchestrator; `dose: null` + `orderNumber` = free text, no order read):** `slots[].dose` is a number (finite) for a carried slot; `doseUnits` / `route` are refs
  `{uuid, display}`; `orderNumber` a string. Only carried slots (`earlierOrder` or `slots[].order` ≠ item order) use them;
  own slots keep the item's dose (the schema note says every slot carries them; same values). `dose: null` or absent →
  the phone reads the earlier order (`GET /order/{uuid}?v=custom:(uuid,dose,doseUnits:(uuid,display),route:(uuid,display),orderNumber)`),
  so a free-text earlier order is confirmed before the nurse types a dose.
- **Units / route absent on the slot (1.7.8):** units are not borrowed from the new order (the line shows the number
  alone); the route falls back to the item's route (display only; the server's `routeChange` still decides).
- **`doseMismatch` on a carried slot** offers Record as Not given (owner's task). The schema words say "record the earlier
  order's dose, or ask the prescriber"; the phone shows them as sent, and offers Not given. Clinical sign-off still open
  (DEFERRED 2026-12-23 BUG-0360).
- **BUG-0363:** every sheet problem is scrolled to the centre and focused (not only the Record as Not given cases), since
  focus was on a Save button the problem now sits below. The "Recorded … Undo" toast over the sheet top is unchanged.

## 2026-12-23 BUG-0364 server side (schema, episodes 1.7.9) — best guesses, built, not deployed; clinical sign-off needed
- **Rule (industry practice: once an order is renewed or changed, the active order governs the later administrations):**
  a slot of an earlier order of the chain whose window (the earlier order's window) was still open at the renewal or
  change (`slot + window >= renewal`) is the active order's own slot: listed once, `earlierOrder: false`, `order` = the
  active order, with its dose, units and route. Recorded or not (a Given before the renewal reads given). ADR 0018
  amendment 2026-12-23 d.
- **Save:** a dose for it whose dose time is while the active order is active is stored on the active order, with
  stored warning `SLOT_OPEN_AT_RENEWAL`, and checked against the active order's dose, route and plan. This is accepted
  with either body shape (obs.order = the active order, as the current phone sends, or = the earlier order). Timing uses
  the slot's original window. Chain checks are unchanged (duplicate, Not given after Given, minimum interval, PRN interval
  and count).
- **Dose time before the renewal** (a late entry of a dose given under the earlier order): stays on the earlier order
  with its dose (1.7.7 / 1.7.8). The phone shows the slot with the new dose, so after Change dose the nurse must edit the
  dose for such a late entry. Owner and humanizer to decide whether the phone should switch the dose shown when the time
  entered is before the renewal.
- **Duplicate guard (choice):** if the active order has its own slot within half its dosing interval of that time
  (`|own - slot| < interval / 2`), the active order's slot is the dose. The earlier slot is not listed, and a dose for it
  after the renewal is refused with `orderNotActive` ("...is now the HH:MM dose of order ORD-n. Refresh the list and record
  it there.").
- **Frequency change (choice):** if the new frequency's times do not include the open slot, it is still kept once on the
  new order, under the new order's dose, unless the duplicate guard applies. The next dose follows the new schedule.
  Alternative: drop it and let the new schedule decide.
- **Scope:** only a scheduled active order takes a slot over. An as-needed active order carries nothing (BUG-0362), and
  one-time or unscheduled active orders keep the carried behaviour. Only the newest renewal is compared: with two
  renewals inside one window, a slot of the oldest order is taken over only if still open at the newest renewal, and
  otherwise it stays carried on the oldest order. Rare, parked.
- **Closed-window slots:** these stay carried (R-8 late-Given rule unchanged).

## 2026-12-24 BUG-0365 / SEC-1592 server side (schema, episodes 1.7.10) — DRAFT, built, not deployed; clinical sign-off needed
- **Rule (DRAFT):** a revision chain (ADR 0018 amendments 2026-12-23 a to d: carried doses, PRN state, missed slots,
  taken-over open slots) follows an `Order.previousOrder` link only when the newer order's action is REVISE or RENEW.
  NEW (or DISCONTINUE, or no action) ends the chain, even when a previousOrder is named. Same patient, same drug concept,
  at most 10 steps and only earlier orders that ended in the last 72 h: unchanged.
- **Who sends what:** the phone sends REVISE for both Renew and Change dose (`orders.resource.ts`: RENEW left the old
  order active in core, DEFERRED 2026-12-07). Stock O3 sends RENEW for Renew and REVISE for Modify. Both are followed.
- **Effect:** a NEW order that names a stopped order of the same drug starts fresh, like Stop + Order again. It inherits
  no doses, no PRN interval or 24 h count, and no missed slots. The cross-order safety flag `SAME_DRUG_OTHER_ORDER` still
  shows the stopped order's recent dose (warning, not a refusal). Owner to confirm. The alternative is to refuse a NEW
  order that names a previousOrder at order save time, which would be a core / order-entry change.
- **SEC-1593 (audit, not clinical):** the stored label (obs 118) now also has `takenForOrder` (the order uuid signed into
  the label token). The dose's own order stays in obs.order.

## 2026-12-24 PRN Give: preselect the order's own condition? (BUG-0366, proposal, not built; owner sign-off needed)
- **Proposal:** when a nurse opens Give on an as-needed order that has an as-needed condition (e.g. "pain"), the "Given
  for" chip for that condition starts selected. The nurse can tap another reason or Other. With no condition on the
  order, nothing is selected. Saves one tap per as-needed dose.
- **Why parked:** a default "given for" reason is clinical documentation behaviour (the record could show the order's
  condition without the nurse actively choosing it). Today the sheet opens with no reason chosen, and Save is blocked
  until the nurse taps one (BUG-0366 fix keeps this).
- **If approved:** a few lines in `src/frontend/esm-agenticmrs-ui/src/chart/medicines-due.component.tsx` (initial
  `givenFor` = `cond:<order condition>` for a PRN Given) plus test updates in `bug-0366.test.tsx` / `task-0074.test.tsx`.

## 2026-12-24 TASK-0077 credentialing (owner decisions parked)
- **Expired licence or DEA blocks ordering?** Built: alerts only (90/60/30 days, expired). Not built: blocking orders or controlled-substance orders for a provider whose licence or DEA has expired. Industry practice is to suspend privileges at expiry (Joint Commission MS.06); needs the owner's clinical/roles approval.
- **Who else may open Credentialing?** Built: super_admin only (owner, 2026-12-24). A credentialer/clerk persona later is a roles change.
- **Outbound reminders (email/SMS) for expiring credentials:** not built; references use a mailto: link in the user's own mail app, and the server sends nothing.
- **Primary-source verification lookups** (NPPES, DEA, state boards, NMC): not built; these need external services. Verified-on/by is entered by hand.

## 2026-12-24 TASK-0076 account tool (setup; decisions parked, details in TASK-0076 "Build 2026-12-24")
- **Exactly one role = the persona's primary role** (first `roles` entry in `knowledgebase/ui/<persona>.json`); the other entries (pharmacist + Inventory Dispensing) are phone matching roles and are never assigned. Owner: confirm.
- **Service-account role** drafted as a gen_v4 block (`harness/board/proposed/TASK-0076-service-account-role-gen_v4-proposal.md`), not applied: core makes the operator hold every privilege it assigns, so the role inherits the six staff roles (option A). Owner: roles approval.
- **Same-day leaver = backend restart** until a session revoke exists (SEC-1624 P1: retired users' existing sessions keep working, verified live).
- **Roles check in `make gates-prod`** drafted in TASK-0076, not applied (gate change). `make accounts-test` not wired into unit.sh (gate change).

## 2026-12-24 SEC-1594 (smoke_v14, clone): patient merge with dose records
- **Built/now:** a merge of two patients is refused and fully rolled back when either patient has a MAR dose record (the dose guard refuses the move). No bypass. Not built: a defined path for duplicate-record clean-up of patients who have doses (e.g. move doses as an audited correction, or merge only non-MAR data). Owner decision; until then duplicates with doses must be left unmerged and flagged.
- **Built/now (2026-12-24, legacy screen):** a patient with a dose record who was voided cannot be restored. The legacy "Restore Patient" (`unvoidPatient`) is refused by the dose guard and rolled back, and REST unvoid stops earlier on the voided identifiers. Not built: a path to restore a patient voided by mistake when they have doses (for example, restore everything except the voided doses as an audited correction). Owner decision, decided together with the merge question above. Until then, do not void patients who have doses.

## 2026-12-24 SEC-1787 / SEC-1598 / SEC-1781 (setup follow-up)
- **Dev key rotation:** `make rotate-dev-key` exists and was tested on a clone. The exposed dev key is not rotated yet, because a ui-tester run was live and the rotation restarts the backend. Run `make rotate-dev-key ARGS="--yes --restart"` at the next quiet moment (runbook `docs/ops/secrets-rotation.md`).
- **Agent deny rule** for `openmrs-runtime.properties` (like `.env`): a `.claude` settings change, so a human decision. Best guess: deny `docker exec * cat */openmrs-runtime.properties` and `Read` of any copied runtime properties file.
- **Cloud engine for staff documents:** dev keeps `allow_cloud_for_staff_pii: true` (synthetic documents). Production uses medgemma only until a provider with a BAA / DPA is approved by a human (`production_allow_cloud_for_staff_pii`).
- **Multipart in RAM:** a tmpfs on Tomcat work / temp is staged. A module-level resolver bean (`maxInMemorySize` = 11 MB) was not built: it would change every upload, and the core bean lives in openmrs-web.jar.

## 2026-12-24 SEC-1781 gateway pre-check privilege list (owner sign-off)
- ai-gateway config `features.credentialing_upload.privileges` (View + Manage Credentials) mirrors the module's own check so nginx can refuse uploads before reading the body. The module still decides. It is a privilege map in config, so roles/privileges sign-off applies. Built as a mirror only; no new grants.
- Coupling: document uploads now fail closed (503 `authz_unavailable`) when the ai-gateway is down.

## 2026-12-24 episodes 1.8.4 (schema): approvals and policy left open
- **DONE 2026-12-24 (owner-approved: "delete old keys and old expiry jobs"):** -39 EXECUTED 21:58:57Z on local dev, and the 3
  superseded copies deleted (see "Deploy 1.8.4" below). Enabling it needs the GP AND a forced module setup (core 2.9 skips module
  Liquibase when `module.agenticmrsepisodes.version` = the loaded version). Original entry:
- **-39 (delete the moved user_property copies of the Nostr key): owner approval.** Built gated off. To enable it, set GP
  `agenticmrsepisodes.secrets.removeUserPropertyCopies` = `true` and restart the backend. Steps and rollback SQL are in
  TASK-0077 "1.8.4". Rows whose value differs from the module table (a key changed after the move) are kept by -39 by
  design. Whether to delete those too is an owner decision (best guess: yes, they are superseded keys, after a dump).
- **Session check fails open on a DB error (SEC-1624 residue):** an authentication-policy call (fail closed = everyone
  signed out during a DB blip). Unchanged. Best guess: keep fail-open, plus an alert on repeated failures.
- **Implicit Authenticated / Anonymous role edits** are not compared by the role-definition check (they would end every
  session). Core 2.9's RolePrivilegeCache already applies them to privilege checks. Owner: keep as is unless 2.8 is deployed.
- **Receipt key policy (SEC-1784):** once a key is configured, unsigned AI readings are refused (400 extractionUnsigned).
  Production key custody (gateway + backend only, rotation) is for setup / owner. No change to roles or privileges.
- No change to `agenticmrs-roles.csv` or other role / privilege content was needed for these fixes.

## 2026-12-24 Deploy 1.8.4 (setup): stale JobRunr jobs + rotated-key copies (owner approval)
- **DONE 2026-12-24 21:56-22:05Z, owner-approved 2026-12-24 ("delete old keys and old expiry jobs"), local dev only.** Dump first:
  `docker/data/backups/openmrs-pre-delete-oldkeys-20261224-205219Z.sql.gz` (6,996,442 B, gzip OK, "Dump completed on 2026-12-24
  20:52:19", 269 CREATE TABLE, sha256 `5e0adef1…b096`). JobRunr delete: before 3, deleted 3, after 0 (no "AgenticMRS credential
  expiry" job left, jobrunr_jobs 18 -> 15, recurring entry still absent). GP `agenticmrsepisodes.secrets.removeUserPropertyCopies` =
  true inserted. First backend restart 21:56:04Z did NOT run -39 ("agenticmrsepisodes module did not change, skipping setup": core
  2.9 runs module Liquibase only when GP `module.agenticmrsepisodes.version` differs from the loaded module). Set that GP to
  `1.8.4-rerun-setup-39`, second backend restart 21:58:46Z: -39 EXECUTED 21:58:57Z (Liquibase 1874, 39 agenticmrs), core wrote the GP
  back to 1.8.4, nsec copies 6 -> 3. The superseded-copy delete: before 3 differing, deleted 3; user_property nsec rows **0**,
  agenticmrs_user_secret nostr.nsec **6** with sha256 unchanged. `dev-keys.json.pre-rotation` deleted. The removeUserPropertyCopies
  GP is left in place (no effect: -39 is recorded). **Old exposed key values still exist in DB dumps** (this fresh one and
  `openmrs-pre-task0077-1.8.4-20261224-201916Z.sql.gz`, plus older dumps); kept (not deleted). Rollback to 1.8.2 now NEEDS the
  insert-back SQL (TASK-0077 1.8.4 section A "Rollback SQL"); the `update` below no longer applies (no rows left to update).
  Evidence: `tests/e2e/artifacts/setup-delete-oldkeys-20261224/`. Original entry:
- **Stale core JobRunr jobs of the retired credential expiry task (core table delete = owner approval; NOT run).** -35
  retired the scheduler row (start_on_startup 0, started 0) and the stock scheduler screen's Stop (= core
  `SchedulerService.shutdownTask`, reversible with Start) removed the recurring JobRunr entry
  (`jobrunr_recurring_jobs` id `5c0a1f57-0077-4a10-9a03-000000000001`). Core has no API for the remaining one-off jobs
  (random job ids, so `shutdownTask` does not find them): 2 SCHEDULED for 2026-12-25 01:30 UTC (created by the 1.8.2 H
  test) and 1 FAILED. When they fire they fail inside core, or the legacy task hands over to the module runner, which
  runs at most once a day. So the effect is ERROR lines in the log only. To clear them (dump first):
  `delete from jobrunr_jobs where id in ('87982f8a-d204-4929-ab1d-d8b584d34898', '9b6eac95-a1ca-4687-bfc2-242d015e1e4f',
  'e3fc36e9-2e55-42af-9fee-32fb7e76d151') and json_value(jobAsJson, '$.jobName') = 'AgenticMRS credential expiry';`
  (expect 3 rows). Best guess: approve. These are leftovers of a retired task and hold no data.
- **Rotated Nostr keys of admin, clerk, persona-therapist:** the new keys are only in `agenticmrs_user_secret`. The
  `user_property` copies still hold the OLD (exposed) keys, hidden by the redaction filter. Because they differ from the
  table, -39 keeps them by design (see "episodes 1.8.4" above). Best guess: when -39 is approved, also delete these 3
  superseded copies: `delete up from user_property up join agenticmrs_user_secret s on s.user_id = up.user_id and
  s.kind = 'nostr.nsec' where up.property = 'agenticmrs.nostr.nsec' and up.property_value <> s.secret_value;` (expect 3).
  Rollback to 1.8.2 would serve these old keys again (1.8.2 reads user_property), so before a rollback, run
  `update user_property up join agenticmrs_user_secret s on s.user_id = up.user_id and s.kind = 'nostr.nsec' set
  up.property_value = s.secret_value where up.property = 'agenticmrs.nostr.nsec';`

## 2026-12-24 TASK-0078 / TASK-0079 Request stop (orchestrator, best guesses; owner may change)
- The order stays active until a doctor cosigns the stop (hold until cosigned, same as nurse orders, PERSONAS.md §5). Not built: active-then-cosign (verbal / telephone orders), owner-gated.
- A reason is required (chips + Other text). Edit and cosign is not offered on stop lines (Cosign or Return only).
- Only the nurse gets Request stop; doctor, mid-level, pharmacist (drug orders) and admin keep the direct Stop.
- Not built (owner-gated, unchanged): order sentences (dose content) in `knowledgebase/clinical/order-defaults.json` (kb-sync refuses them until clinical sign-off); expired licence / DEA blocking orders (TASK-0077); credentialer persona access; clerk referral acknowledge (needs a ReferralOrder type).

## 2026-12-24 Owner decisions (resolved, owner's words)
"create ability to build by admin standard order templates; expired license shouldnt block ordering only deactivating or non credentialing of provider by admin should; build a credentialer access with only order privileges in credential db otherwise read only on other areas. leave face unlock for now."
- **Order templates:** admin-built standard order templates are approved to build (TASK-0084). Templates are admin-authored config; clinical content of any shipped template stays draft until the owner signs it.
- **Expired licence/DEA:** does NOT block ordering (keeps alerting only). Ordering is blocked only when an admin deactivates the provider or marks them not credentialed (TASK-0085).
- **Credentialer persona:** approved (TASK-0086). Interpreted as: write access only inside the credentialing records; read-only everywhere else; no ordering, no chart writes. "Only order privileges in credential db" read as "only write privileges in the credential DB" — confirm if a different meaning was intended.
- **Face/biometric unlock:** left for later.

## 2026-12-24 TASK-0084 / TASK-0085 (orchestrator, best guesses; owner may change)
- **Order templates (TASK-0084):** stored in the stock ordertemplates `order_template` table, one orderable per template; edit = new version + retire the old (history = the version chain). Admin-only authoring (a pharmacist / P&T reviewer persona later is a roles change). Templates never pre-selected; no dose-range checking exists or is added. No review-due date yet (Joint Commission MM.04.01.01 asks for periodic review).
- **Ordering block (TASK-0085):** two admin states: Deactivated (core provider retire) and Not credentialed (new provider attribute "Ordering Privileges"). A provider without the attribute counts as credentialed. DISCONTINUE stays allowed for a blocked provider; their active orders are not stopped automatically. If the submitter is blocked after submitting, the doctor may still cosign (with a warning). An admin cannot block their own provider. Refused attempts are logged, not stored.
- **Expired DEA (US):** stays alert-only for controlled substances as the owner decided; 21 CFR 1306.03 needs a current registration to prescribe them, so decide again before US production (SEC tag in TASK-0085).


## 2026-12-24 TASK-0079 (humanizer, best guesses; owner may change)
- **Request stop sits on the row** (like the doctor's Stop, BUG-0260), not inside the ⋯ sheet: 3 taps (Request stop, reason chip, Send for cosign) instead of the 4 budgeted.
- **Reason chips:** Patient refused · Side effect · No longer needed · Ordered twice · Other (own words, required). The chip words are sent as the stop reason (orderReasonNonCoded, max 255).
- **Server support check:** `GET /module/agenticmrsepisodes` version >= 1.9.0 (any signed-in user may read it); no probe write. Hidden on older / missing / no answer.
- **Returned stop request:** no Edit and resend; the nurse asks again from the order row (the server accepts a new request after return / withdraw).
- **Admin `order.requestStop` = 1** (owner rule: every admin switch 1); no effect because admin signs directly (COSIGN_ONLY_IDS).

## 2026-12-24 TASK-0085 build (schema, best guesses; owner may change)
- Submit naming a cosigner whom an admin blocked = 400 `cosignerNotPrivileged` (the order would otherwise wait forever).
- A blocked cosigner may still cosign a stop-only request (stopping never adds risk, same rule as the guard).
- A deactivated clinician's retired provider is still used to identify them, so submit / cosign answer 400 with the plain code and Return still works (before: 403 "a provider record is required").
- A user with several provider records: `GET /ordering/status` reports the first one that can order.
- An extra non-blocking notice `deaExpiring` besides `licenceExpired`, `licenceExpiring`, `deaExpired`.
- The Ordering Privileges attribute is written directly (not through core saveProvider), because core refuses a provider that lacks a min-1 licence attribute; staff without a licence on file can still be marked.
- `attribute-types.json` `license_expiry` description changed from "Expired licence blocks ordering privileges (TASK later)" to "Expiry raises alerts only; it does not block ordering" (owner decision 2026-12-24).
- SEC tag of the expired-DEA rule uses category AUTHZ (the gate has no CLINICAL-LEGAL category): SEC-1821, P2, decide before US production.

## 2026-12-24 TASK-0086 credentialer chart read (resolved)
- Owner answered "yes" to "Should the credentialer be able to read patient charts?" Keep the roles v13 draft's chart read set (SEC-1812 stays as the production review tag). Credentialer write access stays limited to credentialing records.

## 2026-12-24 TASK-0083 build (schema, best guesses; owner may change)
- "Signed under my supervision" filters and sorts by encounter date-time (what the chart shows), not by the save time (date_created): a back-dated note appears at its clinical time.
- Window: default last 7 days (as the task), `since` older than 90 days is clamped to 90 days; page 25, max 50.
- Only the caller's non-retired provider records count (a deactivated doctor's old supervision is not listed).
- The list carries no obs values / note text (order names, encounter type, obs count only); the row opens the chart for the content.
- Any unknown query parameter is 400 (makes "no supervisor= parameter" explicit).

## 2026-12-24 TASK-0083 phone (humanizer, best guesses; owner may change)
- More › Signed under my supervision only (not a Today tile): it is "nice to have" and read only; Today stays for work waiting on you.
- Period chips 7 / 30 / 90 days (the server's default and clamp); 30 / 90 send `since` = start of that day.
- Row tap opens the chart's Orders (order rows) or Visit notes (note rows), not scrolled to that order / note: those screens take no focus parameter yet (handoff in TASK-0083).

## 2026-12-24 TASK-0088 build (schema, best guesses; owner may change)
- Owner (2026-12-24): "new provider will have new login too": `POST /credentialing/provider` always creates person + login + provider together (no "provider without login" option). The login gets exactly ONE role from a fixed allow-list (doctor, nurse, midlevel, pharmacist, lab_tech, clerk, credentialer = roles v13 primary roles); admin / super_admin / System Developer / any admin-class role (also inherited) = 400 `roleNotAllowed`. Same lists as the account tool (amrs_accounts.py).
- Proxy privileges work (verified on real core): Add People / Get People / Get Global Properties for the person, Add Users + Get Users / Roles / People / GPs + every privilege of the chosen role for core createUser (core refuses to give a role whose privileges the creator lacks). No roles change. Tagged SEC-1848 (P1: a credentialer can mint a clinical login and sees its temporary password; proposal before production: a second admin activates the login, password delivered out of band).
- The provider row is inserted through the module DAO, not core saveProvider: core's ProviderValidator refuses a provider without the min-1 licence attributes (licence no., authority, expiry), and a new staff member has none yet (same reason as the TASK-0085 attribute write). Consequence: until the first licence is saved, a stock REST edit of that provider fails core validation, and saving an NPI before any licence fails (the summary sync goes through saveProvider). Options for the owner: relax `min` of the licence attributes to 0 in attribute-types.json, or keep as is (SEC-1847).
- New staff start with Ordering Privileges `not_credentialed` (TASK-0085), Credential Status `pending`, Staff Category = the persona's label unless the caller sends `category`.
- Identifier clash (case-insensitive, inactive staff count) = hard 400 `duplicateIdentifier`. Same given + family name with the same birth date, or where either has no birth date = 400 `possibleDuplicate` with the matches, `confirmDuplicate: true` adds anyway (warning `possibleDuplicateConfirmed`). Only provider persons are compared (not patients or logins without a provider record).
- Username: optional; default `given.family` (ASCII, lower case), then `given.family2`, ...; retired usernames count (never reused). Clash with a sent username = 400 `usernameTaken` + `suggestion`.
- Temporary password: 16 random characters (upper, lower, digits, no look-alikes), returned once in the 201 body with `Cache-Control: no-store`; a replay of the same client uuid returns the staff member with `temporaryPassword: null` (lost password = admin reset). `forcePassword=true` is set, but it is enforced only once the forced-change screen exists (SEC-1623).
- Audit: credential history rows (kind provider): action `create` fields identifier / name / category / username / role, then `ordering` orderingPrivileges null -> not_credentialed + reason; user property `agenticmrs.account.approval` ("joiner: added in credentialing by <user> on <date> ..."), core creator columns. The account tool's hash-chained file log is a CLI file and is not written by the server.
- Optional phone is stored in the stock "Telephone Number" person attribute, email in a person attribute type named "Email"; when the type is missing the value is dropped with warning `contactNotStored` (no new attribute type created).
- Legacy core scheduler row (1.9.3): found that core 2.9.0-SNAPSHOT JobRunrSchedulerService.onStartup re-schedules every scheduler_task_config row that has no JobRunr job at each start, whatever start_on_startup says, and sets started = 1 as daemon (this is what re-armed it at 21:57Z; not config.xml or Liquibase). 1.9.3: the legacy task class is a no-op and the module unschedules the row at start and 2 / 10 min later (core shutdownTask, start_on_startup = 0; row kept). Permanent removal = deleting that core data row: destructive, needs owner approval; not done.

## 2026-12-24 BUG-0388b dose unit prefill from strength (best guess, owner to confirm)
- **Corrected 2026-12-24 (BUG-0397):** "500mg gives Milligram" does NOT hold for the live Amoxicillin 500mg. Its dosage form is Tablet, which is a dose unit, so it prefills **Tablet**. The strength unit is used only for a form the server doesn't list as a dose unit (e.g. Capsule).
- Shared `drugPrefill` now fills the dose unit from a single-amount strength when the dosage form isn't a dose unit. This applies to both the admin template form and the clinician order form. The clinician sees the unit and can change it. Ratios and combinations fill nothing. BUG-0078's spec already says "dosage form and strength". ui-tester to recheck on the order form; owner/clinical sign-off to confirm (clinical logic).

## 2026-12-24 BUG-0395 speech-to-text engine (setup, best guess; owner may change)
- Engine for `/v1/transcribe` (assistant voice + note dictation) is now a dedicated local ASR, faster-whisper `small.en` (CPU int8) behind the OpenAI-compatible `/v1/audio/transcriptions`, not MedGemma audio. Reason: MedGemma invented a BP, a weight and two medicines on the BUG-0395 eval set. MedGemma stays the engine for text and vision. Selected in `docker/ai-gateway/config.yaml` (`features.transcribe.provider: asr`, `providers.asr.model`); whisper.cpp / speaches work at the same API.
- `large-v3-turbo` has the same safety and better accuracy, but takes ~3 s per short clip on CPU. Switch `providers.asr.model` (and `server.device: cuda`) on a GPU host. The dev host's NVIDIA driver is mismatched (NVML), so CPU is used for now.
- MedGemma audio stays off (`audio_llm_allowed: false`). If the owner re-enables it, every transcript with a number or placeholder is refused.
- Phone: a refused transcript arrives as empty text, so the phone says "Didn't catch any words". The `check` / `checkReasons` / `refused` fields are new and the phone ignores them for now. Handoff to the frontend: show "Check the numbers" when `checkReasons` includes `numbers` / `low_confidence`, and use a specific line for `refused`. **Done (humanizer, 2026-12-24, jest only, not deployed):** refused = nothing in the box + "The words weren't clear enough to use. Nothing was added. …"; check = words in the box + "Check numbers and drug names, then tap Send." / "… before you save." (worded from `checkReasons`), assistant voice and note dictation. Specs: `docs/design/screens/assistant.md` Voice, `notes.md` Dictate; tests `src/bug-0395-voice-flags.test.tsx`.
- The ASR model weights (MIT, public Hugging Face `Systran/faster-whisper-small.en`) are downloaded by `make asr-setup` into `docker/data/asr-models` (gitignored). After that the recogniser runs offline (`HF_HUB_OFFLINE=1`).

## 2026-12-24 BUG-0397 dose notice "500 tablets per dose?" (DRAFT, NOT CLINICALLY APPROVED; owner / clinical sign-off needed)
- **Exact rule** (`strengthTypedAsCount`, `resources/order-defaults.ts`). Show the notice when ALL hold: (1) the chosen dose unit is the medicine's own dosage form as a server dose unit (same concept uuid, else same name); (2) the strength is one amount and one unit ("500mg"); (3) the dose number equals the strength number; (4) the strength number is not 1; (5) the strength's unit is not itself that form. Nothing for ratios ("250mg/5ml"), combinations, missing or unreadable strengths, or "1,000 mg" (1000 or 1.000 is not guessed).
- **What it does:** warning text and two one-tap corrections (1 of the form; the strength number in the strength's unit, if the server lists it). It never blocks Review, Sign, Send, Cosign or Save template, and changes nothing by itself. The unit prefill is unchanged (dosage form first).
- **Quantity after a correction:** one worked out from the old dose is worked out again or cleared, never kept; any other typed quantity is kept.
- **Known limits to judge:** it also shows for small strengths where the count can be right (2 tablets of 2 mg, half a 0.5 mg tablet). It does not catch near misses (250 or 1000 "Tablet" of a 500 mg tablet). Dispensing doesn't show it.
- **Update 2026-12-24 (source only, live retest pending): still DRAFT, NOT CLINICALLY APPROVED; the rule itself is unchanged.** "Order for cosign" now shows the same notice, display only (no buttons, never blocks Cosign), for a waiting request. List rows have no Cosign button, so they carry none.
- **Evidence for the decision (ui-tester VERIFY45, live 1.9.4).** Possible false alarms, where the count may be meant: Glyburide 3mg dose 3, Salbutamol 4mg dose 4, Lisinopril 2.5mg dose 2.5 (Tablet). Misses: Amoxicillin 500mg with dose 250 or 1000 "Tablet" gives no notice, so no notice does not mean the dose is safe. Options to judge: a minimum strength or count before it shows, and a limit on tablets per dose for the misses. Neither is built. **Update 2026-12-25:** the per-dose limit is now built (owner: yes, TASK-0089), draft value 10 and draft form list in `order-defaults.json`; both need a clinician.
- **Alternatives:** (a) prefill the strength unit (Milligram) instead of the form; (b) prefill no unit, the clinician always picks (+1 tap); (c) a hard stop or required reason; (d) a general maximum-dose / dose-range check (needs an approved dose source). None is built.


## 2026-12-24 BUG-0400 supervisors in "Clinicians seen" and Visits (owner to decide)
- The care plan's Clinicians seen counts every encounter provider, so a supervising doctor shows as having seen the patient. Visits rows list the supervisor among the providers without a label. Neither names a wrong author, so neither was changed.
- Proposal, NOT built: leave the "Supervising provider" role out of Clinicians seen, and label it in Visits.

## 2026-12-25 Scheduled handoff run overlapped an interactive session (owner to decide)
- The 23:00 cron run started while an interactive session was building and testing. It stood down by choice, not because anything stopped it: `harness/cron/run-handoff.sh` only locks against another cron run.
- Proposal, NOT applied: skip the scheduled run when an interactive session is active in this project, e.g. a lock file that sessions refresh, checked for age before starting.

## 2026-12-25 BUG-0403 (schema): pending orders and consults after a patient merge (owner to decide)
- Core's merge leaves them on the voided losing record. Built (1.9.5, BUG-0402): pending orders of a merged patient stay listed. Not built: refusing cosign on a voided patient, and moving the open rows to the winner (or refusing the merge while there are any). Clinical logic, so owner approval. Best guess: refuse the cosign first, then move the rows.

## 2026-12-25 Owner decisions on the humanizer review (TASK-0089)
- O1 closed: owner said **no** to turning Sign / Cosign off while allergies have not loaded. Show the state only.
- O5: owner said **yes** to a large-amount dose notice. Limit value is a draft best guess (10 units per dose) in `order-defaults.json`; **needs a clinician to set it**. Never blocks.
- O2, O3, O4, O6, O7: still open.

## 2026-12-25 Visit / discharge summary, after BUG-0409 (owner to decide; not built)
- **Shared text (phone share sheet):** still only flagged tests, as before. A repeated test with one flagged value now lists all its values. Sending every result to the patient is a PHI choice: needs the owner.
- **Repeated vitals:** only one value per vital sign shows on the summary (and a lab value filed in a Vitals encounter follows the same rule). Show the latest, first and latest, or all?
- **Text results without a flag** ("Positive") are on the clinician part, not in the patient's plain-language part.

## 2026-12-25 BUG-0437: messages for staff without a licence (owner to decide; not changed)
- A clinic admin can't turn on messages for a clerk added on the phone: the old provider record demands licence number, authority and expiry.
- They were not made optional, because the account tool (`make accounts`) reads the same setting to refuse a clinician without a licence.
- Proposal: give the account tool its own rule first (licence required for roles that need one), then make the three old fields optional. Existing values stay.

## 2026-12-26 "Deactivate" in Credentialing does not stop sign-in (owner to decide; not changed)
- Deactivate retires the provider record and blocks ordering. The login stays active, so the person can still sign in and read what their role allows. Same in 1.9.7 and 1.9.8.
- Turning the login off is a separate step (account tool `make accounts ARGS="retire ..."`, or the admin page).
- Options: leave it and say so on the Deactivate sheet; or also turn the login off, and on again at Reactivate. Authentication: needs the owner.

## 2026-12-26 Server check against a second dispense or admission (SEC-1951; owner to decide; not started)
- The phone fix (BUG-0447, 0451) stops a repeat from the same phone session. A second phone, or a page reload before the list answers, can still record the same dispense or admission twice.
- Proposal: the server refuses a dispense when the prescription is no longer open for that quantity, unless the phone sends the dispensed total it saw and it still matches; and refuses an admission for a visit already admitted, or a transfer / discharge for one that is not.
- Clinical logic, so it needs the owner's yes.

## 2026-12-26 Late allergy warning when the signer is gone (BUG-0476; owner to decide)
- If allergies load only after Sign, the signer is warned on that phone. Best guess being built: never shown to another user; shown again when the signer is signed in on that phone without a reload.
- If the signer never comes back to that phone, nobody is warned. Option: the server checks active orders against new or late allergies and puts a task in the signer's list. Clinical logic, so it needs the owner's yes.
