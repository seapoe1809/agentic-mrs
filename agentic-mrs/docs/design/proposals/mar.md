<!--
This Source Code Form is subject to the terms of the Mozilla Public License,
v. 2.0. If a copy of the MPL was not distributed with this file, You can
obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
under the terms of the Healthcare Disclaimer in the LICENSE file.
Copyright (C) AgenticMRS contributors.
-->
# Proposal: Medication administration record (MAR) on the phone

TASK-0074 (cycle 7b, `medicine.administer`), PERSONAS.md §8. ADR: `docs/adr/0018-medication-administration-record.md` (schema agent).
**Status: APPROVED by the owner, 2026-12-19, with the decisions below** (TASK-0074, "Owner decisions (2026-12-19)").
Being built now. The schema agent owns the data model (§3), `docs/adr/0018-medication-administration-record.md` and
`knowledgebase/clinical/medication-administration.json`; where this file and those differ, those win for the backend
and the difference is raised. The knowledgebase values still need clinical sign-off (`status: approved`) before
production. Authors: humanizer (UX) for the screens. Security reviews it.
Smoother design system (ADR 0004), 48 px targets (ADR 0008), copy guide, duplicate-safe saves (ADR 0014).

### What the owner approved (2026-12-19)
Owner: "yes to all", plus these changes. Every other open question takes the proposal default (§9).
1. **Timing follows CMS (Medicare) rules**, CMS memo S&C-12-05-Hospital (18 Nov 2011) on 42 CFR 482.23(c) (§2.5, R5):
   time-critical ±30 min; non-time-critical daily or less often ±2 h; more often than daily up to every 4 h ±1 h;
   more often than every 4 h: best judgement ±30 min, flagged "verify". PRN, STAT, one-time and first doses have no
   window.
2. **Who records a dose:** nurse, doctor, mid-level, admin (§6).
3. **Allergy match is a soft stop.** The user picks one: "Received before without reaction", "Will monitor", or
   "Other (enter text)" (text required). One tap plus optional text. No prescriber name needed (§4.3, R6).
4. **A second nurse is not mandatory.** Knowledgebase setting `second_check.mode` = `off` | **`ai_label`
   (default)** | `optional` | `required_for_high_alert`. Evidence: mandatory double checks add documentation time
   without fewer errors (paediatric study cited by Patient Safety Solutions), and facilities replace the second nurse
   with barcode scanning (BCMA). BCMA is the planned replacement. High-alert warnings stay on screen (§5.4, R7).
5. **AI label check is the default second check** (owner, 2026-12-19, TASK-0075): the user photographs the medicine
   label; MedGemma only **reads** it (structured text); the **server** compares it with the order deterministically
   and stores match / mismatch / unreadable / not_done on the dose. The image is never stored. Required before Given
   for high-alert drugs, optional for others. It never blocks, records or decides on its own (CLAUDE.md rule 3;
   §5.5).
6. **Everything else:** proposal defaults; best practice throughout.

Contents: 1 Problem · 2 Industry basis · 3 Data model · 4 Phone UX · 5 Safety rules · 6 Roles and privileges ·
7 What the AI may do · 8 Build slices · 9 Open questions · 10 Sources.

---

## 1. Problem and scope

A nurse gives a dose and must record that it was given, or why it was not, against the active order. Right now the
phone has nowhere to record that. O3 3.x has no MAR: core has `DrugOrder`, fhir2 has `MedicationRequest` and
`MedicationDispense`, and the dispensing app records the **pharmacy** handing out medicine, not a dose going into a
patient. PERSONAS.md §8 says: do not reuse dispense. Dispense is a supply event (quantity, pharmacist). Administration
is a care event (one dose, one time, one route, given by one nurse).

**In scope (v1):** scheduled, PRN (as-needed) and one-time / STAT doses from active drug orders. Inpatients first
(ward), plus doses given in clinic (for example an injection in OPD). Outcomes: given, not given (with reason),
held (with clinical reason). Safety checks at the bedside. A ward due list. Undo and "entered in error".
**Out of scope (v1):** barcode scanning (BCMA, §2.6), infusion rate titration and pump data, blood products, patient
self-administration, offline writes (§4.9), pharmacy verification as a gate (cosign / acknowledge already exist),
a printed MAR.

### What this stack supports (checked read-only, 2026-12-19)

| Check | Result |
|---|---|
| fhir2 module | `fhir2-4.3.0.omod` in `agenticmrs-backend-1:/openmrs/data/modules/` |
| MedicationAdministration in fhir2 4.3.0 | **No.** `fhir2-api-4.3.0.jar` has R4 resource providers for AllergyIntolerance, Condition, DiagnosticReport, Encounter, EpisodeOfCare, Group, Immunization, Location, Medication, **MedicationDispense**, **MedicationRequest**, Observation, Patient, Person, Practitioner, RelatedPerson, ServiceRequest, Task, ValueSet. There is no MedicationAdministration provider, translator, DAO or search parameter class. |
| Live CapabilityStatement (`GET /openmrs/ws/fhir2/R4/metadata`) | Resources: AllergyIntolerance, CarePlan, Condition, DiagnosticReport, Encounter, EpisodeOfCare, Flag, Group, Immunization, Invoice, Location, Medication, MedicationDispense, MedicationRequest, Observation, OperationDefinition, Patient, Person, PlanDefinition, Practitioner, RelatedPerson, ServiceRequest, Task, ValueSet. **No MedicationAdministration.** |
| Encounter types in `docker/initializer/encountertypes/` | Only `Hand-over (SBAR)`. Visit Note, Admission, Transfer, Discharge etc. come from the reference application, not from us. No administration type. |
| Encounter roles in `docker/initializer/encounterroles/` | Only `Supervising provider` (ADR 0016). |
| Concepts in `docker/initializer/concepts/` | chart, consult services, critical notification, flowsheet, growth, guardian consent, labs, NCD, vaccines. **No administration concepts.** Highest `_order` in use is 9720. |
| Privileges in `docker/initializer/privileges/` | `AgenticMRS: Acknowledge Orders`, `AgenticMRS: Submit Orders For Cosign`, `Get Patient Program Attribute Types`. No administration privilege. |
| Core `Obs.order` | Core obs has an `order` link (column `obs.order_id`, indexed by its foreign key). REST `obs` create takes `order` (verify on this build before building). |
| Allergy match content | `knowledgebase/clinical/allergy-cross-reactivity.json` (draft, same drug word / same class). Already used by the assistant to flag orders. |
| Wards | `/ward/:wardUuid` on the phone (P8), bedmanagement 7.2, emrapi 3.5. MAR is listed there as "not on the phone yet". |

---

## 2. Industry basis

### 2.1 What a MAR is
The MAR is the legal record of every dose given, or not given, to a patient against a prescriber's order. It is the
nurse's half of the order: prescriber orders → pharmacist verifies / dispenses → nurse gives and records. An electronic
MAR (eMAR) builds the due list from the active orders and their frequency, so a nurse sees what is due, overdue and
already given. It is the source for the next nurse at hand-over. (AHRQ PSNet, Medication administration errors primer;
ISMP Acute Care Guidelines for Timely Administration, 2011.)

### 2.2 FHIR R4 MedicationAdministration
HL7 FHIR R4 `MedicationAdministration` (https://hl7.org/fhir/R4/medicationadministration.html) is the standard shape.
We use it as our **field checklist and future export format**, even though fhir2 4.3.0 cannot serve it.

| FHIR element | Meaning | Our field (§3) |
|---|---|---|
| `status` (in-progress, not-done, on-hold, completed, entered-in-error, stopped, unknown) | outcome | Outcome: Given → `completed`; Not given → `not-done`; Held → `not-done` + held reason (verify: some systems use `on-hold` for held); undo / error → `entered-in-error` (encounter voided) |
| `statusReason` | why not given | Reason not given. Value set: SNOMED CT reason medication not given codes (https://hl7.org/fhir/R4/valueset-reason-medication-not-given-codes.html) |
| `medication[x]` | drug | from the linked order (`DrugOrder.drug` / concept) |
| `subject`, `context` | patient, encounter / episode | encounter patient, visit |
| `effective[x]` | when given | obs datetime of the group |
| `performer.actor` + `performer.function` (performer, verifier, witness: http://terminology.hl7.org/CodeSystem/med-admin-perform-function) | who | encounter providers: role "Administered by" and role "Second checker" |
| `request` (MedicationRequest) | the order | `Obs.order` |
| `reasonCode` | why given (PRN) | PRN indication |
| `dosage.dose`, `dosage.route`, `dosage.site`, `dosage.rateQuantity` | what was given | Dose given, Route given, Site |
| `note` | free text | Administration note |

Upstream fhir2 may add MedicationAdministration later (verify in the OpenMRS FHIR2 issue tracker,
https://openmrs.atlassian.net/browse/FM2). Our data maps one to one onto it (table above), so a read-only translator
can be added later without moving data.

### 2.3 The "rights" of medication administration
The classic **five rights**: right patient, right drug, right dose, right route, right time. Nursing texts add right
**documentation**, right reason (indication), right response (effect), right to refuse, and right form.
(Elliott M, Liu Y. *The nine rights of medication administration: an overview.* Br J Nurs 2010;19(5):300-305, verify
citation; IHI, Federico F, *The Five Rights of Medication Administration*, https://www.ihi.org/resources/ —
verify the exact page; ISMP notes the rights are goals, not a procedure, and need system support:
https://www.ismp.org/resources/five-rights-medication-administration — verify.)
How the phone supports each right is in §5.1.

### 2.4 ISMP: high-alert medicines and independent double checks
- **ISMP List of High-Alert Medications in Acute Care Settings** (2018, updated 2024, verify the year):
  https://www.ismp.org/recommendations/high-alert-medications-acute-list. Classes include insulin (all forms), opioids
  (IV, transdermal, oral), anticoagulants (heparin, warfarin, DOACs, LMWH), IV potassium / phosphate concentrates,
  hypertonic sodium chloride, neuromuscular blockers, chemotherapy, moderate sedation agents, IV inotropes / adrenergic
  agonists, magnesium sulfate injection, methotrexate oral (non-oncologic), epidural / intrathecal medicines.
  Also ISMP's community / ambulatory list for clinic use (https://www.ismp.org/recommendations/high-alert-medications-community-ambulatory-list, verify).
- **Independent double check (IDC):** ISMP, *Independent Double Checks: Worth the Effort if Used Judiciously and
  Properly*, ISMP Medication Safety Alert! Acute Care, 6 June 2019 (verify date):
  https://www.ismp.org/resources/independent-double-checks-worth-effort-if-used-judiciously-and-properly. Key points we
  build on: use IDCs only for a **small set** of high-alert medicines (overuse makes them a rubber stamp); the second
  person checks **independently** (separately, without being told the expected answer, then compares); checks cover
  patient, drug, dose / concentration, calculation, route, rate and pump settings.
- ISMP *Targeted Medication Safety Best Practices for Hospitals* (https://www.ismp.org/guidelines/best-practices-hospitals,
  verify the current edition): weight-based dosing in metric units only (kg), weight measured not estimated; oral
  methotrexate safeguards; no "give all due" shortcuts that skip checks.

### 2.5 Timely administration: CMS and The Joint Commission
- **CMS**, *Updated Guidance on Medication Administration, Hospital Appendix A of the State Operations Manual*,
  memo **S&C-12-05-Hospital, 18 November 2011** (revised 2 Dec 2011), interpretive guidelines for **42 CFR 482.23(c)** (Standard:
  Preparation and administration of drugs; tag A-0405). Memo number, date, CFR section and the windows below were
  checked against the PDF on 2026-12-19:
  https://www.cms.gov/medicare/provider-enrollment-and-certification/surveycertificationgeninfo/downloads/scletter12_05.pdf
  (the mixed-case URL redirects here). The hospital sets standard dosing times and its own policy, within:
  - **time-critical scheduled medicines** ("early or late administration of greater than thirty minutes might cause
    harm"): within **30 min before or after** the scheduled time (total window 1 h). The hospital lists them; the memo's
    examples are antibiotics, anticoagulants, insulin, anticonvulsants, immunosuppressive agents, pain medication,
    medicines due within a set time of the order, medicines that must be given apart from other medicines, and
    **medicines prescribed more often than every 4 hours**;
  - **non-time-critical, daily, weekly or monthly**: within **2 h before or after** (total window 4 h);
  - **non-time-critical, more often than daily but not more often than every 4 h**: within **1 h before or after**
    (total window 2 h);
  - not covered by the windows: first / loading doses, STAT and one-time doses, PRN, doses timed to a lab result or
    procedure. The hospital's policy must say what to do with missed and late doses (we record Late or Missed with a
    reason, §5.3).

  **Approved timing rule (owner, 2026-12-19, "consistent with Medicare rules, best judgement"):**

  | Order | Window either side of the scheduled time | Source |
  |---|---|---|
  | Drug on the time-critical list (knowledgebase) | ±30 min | CMS 2011 |
  | Non-time-critical, daily or less often (OD, weekly, monthly) | ±2 h | CMS 2011 |
  | Non-time-critical, more often than daily, up to every 4 h (BD, TDS, QID, q6h, q8h, q4h) | ±1 h | CMS 2011 |
  | More often than every 4 h (q2h, q3h …) | ±30 min, flagged **"verify"** for clinical sign-off | best judgement: CMS lists these as a time-critical example, so the time-critical window is used |
  | PRN, STAT, one-time, first dose | no window (PRN uses the minimum interval, R3) | CMS 2011 (not covered) |
- **ISMP Acute Care Guidelines for Timely Administration of Scheduled Medications** (2011):
  https://www.ismp.org/tools/guidelines/acutecare/tasm.pdf (verify URL). Time-critical examples: medicines given more
  often than every 4 h, antibiotics, anticoagulants, insulin, anticonvulsants, immunosuppressants, Parkinson's medicines,
  pain medicines for chronic pain, medicines timed to meals. Each hospital keeps its own time-critical list.
- **The Joint Commission** hospital standards (Comprehensive Accreditation Manual, Medication Management chapter, verify
  current numbering): MM.06.01.01 (safe administration: verify the drug, dose, route, time, and the patient's allergies
  before giving; a policy for timely administration), MM.01.01.03 (high-alert and hazardous medicines), MM.07.01.01
  (monitoring the response); **NPSG.01.01.01** (two patient identifiers before giving medicines),
  **NPSG.03.06.01** (medication information). https://www.jointcommission.org/standards/national-patient-safety-goals/
  (verify).

### 2.6 Barcode medication administration (BCMA): later work
Scanning the patient wristband and the drug barcode at the bedside cut non-timing administration errors by about 41%
and potential adverse drug events by about half in one large study (Poon EG et al., *Effect of bar-code technology on
the safety of medication administration*, N Engl J Med 2010;362:1698-1707, https://www.nejm.org/doi/full/10.1056/NEJMsa0907115).
Workarounds are common when scanning is slow (Koppel R et al., J Am Med Inform Assoc 2008;15(4):408-423, verify).
GS1 Healthcare barcodes (GTIN on unit dose) are the identifier standard (https://www.gs1.org/industries/healthcare).
**v1 does not scan.** v1 is designed so scanning slots in later: the confirm sheet already lists the two patient
identifiers and the drug strength that a scan would match. The Capacitor wrapper can add a camera scanner then. Indian
unit-dose barcoding is uneven (strips, not unit doses), so BCMA needs pharmacy relabelling first: an owner question.

### 2.7 India: NABH
**NABH Accreditation Standards for Hospitals, 5th edition (2020)**, chapter *Management of Medication (MOM)*
(https://nabh.co/, verify the current edition and numbering). The chapter expects: medicines are administered only
against a written / electronic order; the patient is identified before administration; the administration time, dose
and route are recorded together with who gave it; **high-risk medicines** are defined by the hospital and verified
before administration (in practice a second-person check for high-risk drugs and for paediatric calculations);
look-alike sound-alike (LASA) medicines are managed; adverse drug events are reported; and patient-specific medicines
are the patient's own medicines brought from home when used. Verify the objective element numbers (MOM.4, MOM.7 and
MOM.8 are the likely ones). The Indian Pharmacovigilance Programme (PvPI) is where adverse reactions are reported.
Most Indian wards today use a paper "drug chart" with time columns (for example 8 AM, 2 PM, 8 PM) and a nurse's initials.
The due list mirrors that layout (§4.4).

### 2.8 Other references
- WHO, *Medication Without Harm*, Global Patient Safety Challenge, 2017 (https://www.who.int/initiatives/medication-without-harm).
- WHO Patient Safety Solutions vol. 1 sol. 2 (patient identification), 2007 (already cited for SBAR in this repo).
- HL7 FHIR R4 `MedicationRequest.dosageInstruction.timing` for schedule shape (https://hl7.org/fhir/R4/datatypes.html#Timing).

---

## 3. Data model: options and recommendation

### 3.1 Options

| | (a) Encounter "Medication administration" + an obs group per dose | (b) fhir2 MedicationAdministration | (c) A module table |
|---|---|---|---|
| Works on this stack | yes, core only | **no** (not in fhir2 4.3.0, §1) | yes, episodes module |
| Appears in the chart, encounter list, visit, reports, Observation FHIR export | yes, for free | would | no, only through our endpoint |
| Link to the order | `Obs.order` (core) | `request` | own FK |
| Who / when / void / audit | core encounter providers, `date_created`, void with reason | – | we build it |
| Duplicate-dose check, window, allergy rule | needs a save guard (a module check on encounter save, the ADR 0016 pattern) | would need the same | in the module service |
| Due-list query over a ward | obs by order + concept; fine with the order index | – | simple |
| Cost | Initializer CSV + a small module guard + a read endpoint | writing a fhir2 translator, DAO and provider: a fork-like change | table, Liquibase, REST, privileges, audit, retention: the most code |

### 3.2 Recommendation: (a), guarded on the server

1. **Store** each dose as one encounter of a new type **Medication administration**, in the patient's current visit, at
   the session location. One encounter per dose. Then Undo / entered-in-error is a void of one encounter, and the
   second checker is an encounter provider of that dose only. Inside it, one obs group **Medication administration**
   whose every obs carries `order` = the drug order (§3.3).
2. **Guard on the server.** The episodes module checks every save of this encounter type, the same way ADR 0016 checks
   every encounter save for a supervising provider. It checks: the order is active, it is a drug order for this patient,
   duplicates, the time window, high-alert second check, allergy reason, paediatric weight (§5). It locks the order row
   (`SELECT … FOR UPDATE`) so two nurses cannot both record the same dose. The phone then uses plain `POST /encounter`
   (as `proposed-buttons.json` already says), with a client uuid (ADR 0014). A raw REST call is checked by the same
   rules, so no one can get round them.
3. **Read** the due list from a module endpoint, so the patient view and the ward view use one deterministic schedule:
   `GET /agenticmrs/mar?patient={uuid}&from=&to=` and `GET /agenticmrs/mar?location={ward}&from=&to=` (counts per
   patient). It returns slots: order, scheduled time, window, status (Due soon, Due, Overdue, Given, Not given, Held,
   Not recorded), the record if any, high-alert flag, warnings.
4. **Rules as content, not code.** Windows, the time-critical list, the high-alert list, standard ward times per
   frequency, and paediatric thresholds go in `knowledgebase/clinical/medication-administration.json` (new, `status:
   draft`, clinical sign-off needed). Synced to the server like the other knowledgebase files (`make kb-check`,
   `make kb-reload`). Never hard-coded (CLAUDE.md).
5. **FHIR later:** the §2.2 table is the mapping for a read-only MedicationAdministration facade (fhir2 translator or our
   own endpoint) when a consumer needs it.

Rejected: (b) because the stack does not have it and adding it is a fork of fhir2. (c) because it duplicates what core
encounter + obs already give (audit, void, chart, reports) and puts PHI in yet another table (compare SEC-1462).

### 3.3 Fields per dose (obs group members)

| Field | Concept (draft) | Type | Required | Notes |
|---|---|---|---|---|
| Outcome | Medication administration outcome | Coded: Given / Not given / Held | always | |
| Reason not given / held | Reason medication not given | Coded (list below) | if not Given | "Other" needs the note |
| Dose given | Medication dose given | Numeric | if Given | Always in the **order's** dose unit. No unit field, so no unit conversion at the bedside. Range orders ("1-2 tablets") must fall inside the range |
| Route given | Medication route given | Coded (answers = the server's drug routes set) | if Given | Defaults to the order's route. Changing it needs a reason (wrong route is a rights failure) |
| Site | Medication administration site | Text | injections | for example "left deltoid". Coded body sites later |
| Scheduled time | Scheduled dose time | Datetime | scheduled doses | the slot this record fills. Empty for PRN / STAT |
| Actual time | obs datetime of the group | – | always | default now; can be set back up to 24 h (late entry) |
| Timing | Medication administration timing | Coded: On time / Early / Late | scheduled doses | **stored**, because the window rules may change later |
| Timing reason | Medication timing reason | Text | Early or Late | |
| PRN indication | Medication given for | Text | PRN doses | chips from the order's "as needed for" text |
| Weight used | Weight used for dose check | Numeric kg | children | the weight shown on the sheet |
| Warnings shown | Medication administration warnings | Text | if any | machine codes the server wrote, for example `ALLERGY_MATCH;LATE;PAED_WEIGHT_OLD` (audit and metrics) |
| Override reason | Medication administration override reason | Text | when a soft stop is passed | |
| Note | Medication administration note | Text | no | |
| Label check | (schema agent, TASK-0075) | Coded `match` / `mismatch` / `unreadable` / `not_done` + mismatched fields, short extracted text, engine / model, user reason | high-alert Given in mode `ai_label` | §5.5. Image never stored |
| Given by | encounter provider, role **Administered by** | – | always | the signed-in provider. Never chosen |
| Second checker | encounter provider, role **Second checker** | – | only if `second_check.mode` requires it or one was added | a different user (§5.4); empty by default (mode `off`) |

**Reason medication not given** answers (draft; map to SNOMED CT "reason medication not given" codes at build, verify):
Not given: Patient refused · Patient not on ward (theatre, scan, other) · Nil by mouth · Unable to take (vomiting,
cannot swallow) · Medicine not available · No IV access · Missed (not given in time) · Other.
Held (a clinical decision): Held: observation outside the set limits (for example BP, pulse, blood glucose) · Held:
prescriber asked to hold · Held: waiting for a result · Held: other clinical reason.

### 3.4 Initializer CSV draft (NOT applied; for the schema agent after approval)

Encounter type (`docker/initializer/encountertypes/agenticmrs-encountertypes.csv`, add a row):

```csv
Uuid,Void/Retire,Name,Description,View privilege,Edit privilege
5c0a1f57-0074-4a10-9a01-000000000001,,Medication administration,"One dose of a medicine given, not given or held against an active drug order (MAR). One encounter per dose; obs group 'Medication administration' with obs.order = the drug order. AgenticMRS TASK-0074, ADR 0018 (DRAFT, needs clinical sign-off). Not a dispense.",,AgenticMRS: Administer Medications
```

Encounter roles (`docker/initializer/encounterroles/agenticmrs-encounterroles.csv`):

```csv
Uuid,Void/Retire,Name,Description
5c0a1f57-0074-4a10-9a05-000000000001,,Administered by,"Provider who gave (or did not give) the dose and recorded it. FHIR MedicationAdministration.performer.function = performer. TASK-0074, ADR 0018 (DRAFT)"
5c0a1f57-0074-4a10-9a05-000000000002,,Second checker,"Second clinician who did the independent double check of a high-alert dose (ISMP 2019). FHIR performer.function = verifier. TASK-0074, ADR 0018 (DRAFT)"
```

Privileges (`docker/initializer/privileges/agenticmrs-privileges.csv`):

```csv
Uuid,Privilege name,Description,_order:1500
5c0a1f57-0074-4a10-9a02-000000000001,AgenticMRS: Administer Medications,"Record a medicine dose given / not given / held (MAR) and act as second checker. Edit privilege of encounter type Medication administration. TASK-0074, ADR 0018 (DRAFT)",
5c0a1f57-0074-4a10-9a02-000000000002,AgenticMRS: Correct Medication Administration,"Mark another person's MAR record as entered in error (charge nurse, admin). Own records need only Administer Medications. TASK-0074, ADR 0018 (DRAFT)",
```

Concepts (new file `docker/initializer/concepts/agenticmrs-mar.csv`; `_order:9730`). Same-as mappings are left empty on
purpose: map to CIEL / SNOMED CT at build time after checking the codes (verify), never guessed.

```csv
Uuid,Void/Retire,Same as mappings,Fully specified name:en,Short name:en,Description:en,Data class,Data type,Answers,Members,Allow decimals,Units,_version:1,_order:9730
3a7d0174-0000-4000-8000-000000000011,,,Given (medication),Given,"MAR outcome (TASK-0074, ADR 0018, DRAFT). The dose was given. FHIR MedicationAdministration.status completed.",Misc,N/A,,,,,,
3a7d0174-0000-4000-8000-000000000012,,,Not given (medication),Not given,"MAR outcome (TASK-0074, ADR 0018, DRAFT). The dose was not given; reason required. FHIR status not-done + statusReason.",Misc,N/A,,,,,,
3a7d0174-0000-4000-8000-000000000013,,,Held (medication),Held,"MAR outcome (TASK-0074, ADR 0018, DRAFT). Withheld on purpose for a clinical reason; reason required. FHIR status not-done (verify on-hold).",Misc,N/A,,,,,,
3a7d0174-0000-4000-8000-000000000021,,,Patient refused medication,Refused,"MAR reason not given (DRAFT). Map to SNOMED CT reason-medication-not-given (verify).",Misc,N/A,,,,,,
3a7d0174-0000-4000-8000-000000000022,,,Patient not on ward,Not on ward,"MAR reason not given (DRAFT): theatre, scan, left the ward.",Misc,N/A,,,,,,
3a7d0174-0000-4000-8000-000000000023,,,Nil by mouth,Nil by mouth,"MAR reason not given (DRAFT).",Misc,N/A,,,,,,
3a7d0174-0000-4000-8000-000000000024,,,Unable to take medication,Unable to take,"MAR reason not given (DRAFT): vomiting, cannot swallow.",Misc,N/A,,,,,,
3a7d0174-0000-4000-8000-000000000025,,,Medication not available,Not available,"MAR reason not given (DRAFT).",Misc,N/A,,,,,,
3a7d0174-0000-4000-8000-000000000026,,,No IV access,No IV access,"MAR reason not given (DRAFT).",Misc,N/A,,,,,,
3a7d0174-0000-4000-8000-000000000027,,,Missed dose,Missed,"MAR reason not given (DRAFT): not given in time.",Misc,N/A,,,,,,
3a7d0174-0000-4000-8000-000000000028,,,Other reason medication not given,Other,"MAR reason not given (DRAFT). Note required.",Misc,N/A,,,,,,
3a7d0174-0000-4000-8000-000000000031,,,Held: observation outside limits,Observation outside limits,"MAR held reason (DRAFT): BP, pulse, glucose etc. outside the limits in the order.",Misc,N/A,,,,,,
3a7d0174-0000-4000-8000-000000000032,,,Held: prescriber asked to hold,Prescriber asked,"MAR held reason (DRAFT).",Misc,N/A,,,,,,
3a7d0174-0000-4000-8000-000000000033,,,Held: waiting for a result,Waiting for result,"MAR held reason (DRAFT).",Misc,N/A,,,,,,
3a7d0174-0000-4000-8000-000000000034,,,Held: other clinical reason,Other clinical reason,"MAR held reason (DRAFT). Note required.",Misc,N/A,,,,,,
3a7d0174-0000-4000-8000-000000000041,,,On time (medication),On time,"MAR timing (DRAFT): inside the window set in knowledgebase/clinical/medication-administration.json.",Misc,N/A,,,,,,
3a7d0174-0000-4000-8000-000000000042,,,Early (medication),Early,"MAR timing (DRAFT): before the window opened.",Misc,N/A,,,,,,
3a7d0174-0000-4000-8000-000000000043,,,Late (medication),Late,"MAR timing (DRAFT): after the window closed.",Misc,N/A,,,,,,
3a7d0174-0000-4000-8000-000000000101,,,Medication administration outcome,Outcome,"MAR question (TASK-0074, ADR 0018, DRAFT). FHIR MedicationAdministration.status.",Question,Coded,3a7d0174-0000-4000-8000-000000000011;3a7d0174-0000-4000-8000-000000000012;3a7d0174-0000-4000-8000-000000000013,,,,,
3a7d0174-0000-4000-8000-000000000102,,,Reason medication not given,Reason not given,"MAR question (DRAFT). FHIR statusReason.",Question,Coded,3a7d0174-0000-4000-8000-000000000021;3a7d0174-0000-4000-8000-000000000022;3a7d0174-0000-4000-8000-000000000023;3a7d0174-0000-4000-8000-000000000024;3a7d0174-0000-4000-8000-000000000025;3a7d0174-0000-4000-8000-000000000026;3a7d0174-0000-4000-8000-000000000027;3a7d0174-0000-4000-8000-000000000028;3a7d0174-0000-4000-8000-000000000031;3a7d0174-0000-4000-8000-000000000032;3a7d0174-0000-4000-8000-000000000033;3a7d0174-0000-4000-8000-000000000034,,,,,
3a7d0174-0000-4000-8000-000000000103,,,Medication dose given,Dose given,"MAR question (DRAFT). Always in the linked order's dose unit. FHIR dosage.dose.",Question,Numeric,,,true,,,
3a7d0174-0000-4000-8000-000000000104,,,Medication route given,Route given,"MAR question (DRAFT). Answers: the server's drug routes set (order.drugRoutesConceptUuid, CIEL 162394 Routes of administration; verify); validated by the module, not listed here. FHIR dosage.route.",Question,Coded,,,,,,
3a7d0174-0000-4000-8000-000000000105,,,Medication administration site,Site,"MAR question (DRAFT). FHIR dosage.site (text in v1).",Question,Text,,,,,,
3a7d0174-0000-4000-8000-000000000106,,,Scheduled dose time,Scheduled time,"MAR question (DRAFT). The scheduled slot this record fills; empty for PRN / STAT.",Question,Datetime,,,,,,
3a7d0174-0000-4000-8000-000000000107,,,Medication administration timing,Timing,"MAR question (DRAFT). Stored at save time because window rules can change.",Question,Coded,3a7d0174-0000-4000-8000-000000000041;3a7d0174-0000-4000-8000-000000000042;3a7d0174-0000-4000-8000-000000000043,,,,,
3a7d0174-0000-4000-8000-000000000108,,,Medication timing reason,Timing reason,"MAR question (DRAFT). Required when Early or Late.",Question,Text,,,,,,
3a7d0174-0000-4000-8000-000000000109,,,Medication given for,Given for,"MAR question (DRAFT). PRN indication. FHIR reasonCode.",Question,Text,,,,,,
3a7d0174-0000-4000-8000-000000000110,,,Weight used for dose check,Weight used,"MAR question (DRAFT). Child weight shown at the bedside check.",Question,Numeric,,,true,kg,,
3a7d0174-0000-4000-8000-000000000111,,,Medication administration warnings,Warnings,"MAR question (DRAFT). Machine codes written by the server, e.g. ALLERGY_MATCH;LATE.",Question,Text,,,,,,
3a7d0174-0000-4000-8000-000000000112,,,Medication administration override reason,Override reason,"MAR question (DRAFT). Required when a soft stop is passed.",Question,Text,,,,,,
3a7d0174-0000-4000-8000-000000000113,,,Medication administration note,Note,"MAR question (DRAFT). FHIR note.",Question,Text,,,,,,
3a7d0174-0000-4000-8000-000000000100,,,Medication administration,Medication administration,"MAR obs group (TASK-0074, ADR 0018, DRAFT). One per dose; every member obs carries obs.order = the drug order.",ConvSet,N/A,,3a7d0174-0000-4000-8000-000000000101;3a7d0174-0000-4000-8000-000000000102;3a7d0174-0000-4000-8000-000000000103;3a7d0174-0000-4000-8000-000000000104;3a7d0174-0000-4000-8000-000000000105;3a7d0174-0000-4000-8000-000000000106;3a7d0174-0000-4000-8000-000000000107;3a7d0174-0000-4000-8000-000000000108;3a7d0174-0000-4000-8000-000000000109;3a7d0174-0000-4000-8000-000000000110;3a7d0174-0000-4000-8000-000000000111;3a7d0174-0000-4000-8000-000000000112;3a7d0174-0000-4000-8000-000000000113,,,,
```

Build-time checks for the schema agent: a ConvSet used as an obs group concept is accepted by core (the chart's result
groups already use ConvSet; verify for grouping obs, else use class `Misc` with set members); a Coded question with no
listed answers is accepted (route); uuid prefixes collide with nothing (`grep` the initializer folder).

### 3.5 Knowledgebase draft: `knowledgebase/clinical/medication-administration.json`

Shape only; the schema agent owns and builds the real file, which wins over this sketch. Every value needs clinical
sign-off (`status: approved`, `approved_by`, `approved_on`). Updated for the owner decisions: four CMS windows
(`more_often_than_q4h` is the best-judgement one, `verify: true`), `second_check.mode`, and the allergy soft-stop
choices.

```json
{
  "version": "0.1.0",
  "status": "draft",
  "windows_minutes": { "time_critical": 30, "daily_or_less": 120, "more_than_daily_up_to_q4h": 60,
                       "more_often_than_q4h": { "minutes": 30, "verify": true } },
  "time_critical": { "drug_concepts": [], "classes": ["insulin", "antibiotic (IV)", "anticoagulant", "anticonvulsant", "immunosuppressant", "parkinson"], "any_order_more_often_than_hours": 4 },
  "high_alert": { "drug_concepts": [], "classes": ["insulin", "opioid", "anticoagulant", "potassium concentrate (IV)", "hypertonic saline", "neuromuscular blocker", "chemotherapy", "magnesium sulfate (IV)", "methotrexate (oral)"], "warn_on_screen": true },
  "second_check": { "mode": "ai_label", "modes": ["off", "ai_label", "optional", "required_for_high_alert"],
                    "ai_label": { "high_alert": "required", "other": "optional" } },
  "allergy_soft_stop": { "choices": ["received_before_no_reaction", "will_monitor", "other_text"], "other_requires_text": true },
  "standard_times": { "OD": ["08:00"], "BD": ["08:00", "20:00"], "TDS": ["08:00", "14:00", "20:00"], "QID": ["06:00", "12:00", "18:00", "22:00"], "q6h": ["00:00", "06:00", "12:00", "18:00"], "q8h": ["06:00", "14:00", "22:00"], "HS": ["22:00"] },
  "frequency_map": "frequency concept uuid -> key above (filled from the server's order frequencies at build)",
  "paediatric": { "age_years_below": 18, "weight_max_age_days": { "under_1_year": 7, "default": 30 } },
  "undo_minutes": 10,
  "late_entry_max_hours": 24,
  "due_soon_minutes": 60
}
```

---

## 4. Phone UX for the nurse

Chart first (owner order, 2026-12-06): the MAR lives **inside the patient chart** (Medicines). The ward due list (§4.4)
only finds the patient and opens their chart. No links to the desktop.

### 4.1 Journeys and tap budget

Taps counted from the screen named, confirm tap included. Typing (dose, note) is not a tap but is listed.

| Journey | From | Taps | Budget | Why each extra tap |
|---|---|---|---|---|
| Give one due dose as ordered | patient chart | 3: Medicines → **Given** on the row → **Save: given** | 3 | the sheet is the rights check (§5.1); no 2-tap path |
| Give the next due dose for the same patient | the toast after a save | 2: **Next due: {drug}** → Save | 2 | |
| Give a dose from the ward | Wards → ward | 4: **Medicines** chip → patient row → Given → Save | 4 | opens the chart MAR, so the same sheet |
| Give from Tasks / Today | Tasks | 3: "Medicines due" row → Given → Save | 3 | |
| Not given (refused) | patient chart | 4: Medicines → **Not given** → reason → Save | 4 | reason is required |
| Held (BP low) | patient chart | 4 (+ note if "other") | 4 | |
| PRN dose | patient chart | 4: Medicines → **Give** (As needed) → indication chip → Save | 4 | indication is required |
| Late dose (window passed) | patient chart | 4: Medicines → Given → late reason chip → Save (+ actual time if not now: +2) | 4 | reason is required (CMS, §2.5). Was miscounted as 5 |
| High-alert dose, mode `ai_label` (default), label matches | patient chart | 5: Medicines → Given → **Check the label** → **Take photo** (shutter) → Save | 5 | +2 for the photo: the label check (§5.5) replaces a second nurse |
| High-alert dose, mode `ai_label`, retake once | patient chart | 6: as above + **Retake** (shutter reused) | 6 | blur / glare; unreadable twice → skip with a reason chip (+1) |
| High-alert dose, mode `ai_label`, mismatch the user resolves | patient chart | 6 (+ typing): as above → **I checked, it's correct** + reason → Save | 6 | soft stop: the user decides, not the AI |
| Other dose, mode `ai_label`, no photo | patient chart | 3: Medicines → Given → Save | 3 | photo is optional for non-high-alert drugs (+2 if used) |
| High-alert dose, `second_check.mode` = `off` | patient chart | 3: Medicines → Given → **Save: given** | 3 | none: the high-alert warning is on the row and the sheet, not behind a tap (§5.4) |
| High-alert dose, mode `optional`, no second check | patient chart | 3: as above; the Second check block is shown but skippable | 3 | |
| High-alert dose with a second check (mode `optional` used, or `required_for_high_alert`) | patient chart | 5 + the second clinician's sign-in: Medicines → Given → **Second check** → (checker enters dose, signs in) → **Confirm check** → Save | 5 | ISMP IDC, only when the site turns it on |
| Dose with an allergy match (soft stop) | patient chart | 4: Medicines → Given → reason chip → Save (+ typing for "Other") | 4 | one chip records the decision (R6) |
| Undo within 10 min | toast | 1: **Undo** | 1 | |
| Entered in error later | dose history | 4: history row → Entered in error → reason → Confirm | 4 | reason required; record kept |

### 4.2 Screen A: Patient chart › Medicines › "Due" (the MAR)

**Purpose.** What does this patient need now, what was given, what was missed. **Persona.** Ward or clinic nurse;
mid-level / doctor giving a STAT dose.

**Layout (top to bottom), Smoother kit:**
1. **Safety strip, always visible, never collapsed:** allergies (critical alert style; "No known allergies" or, if
   none recorded, warning "Allergies not recorded. Ask the patient before you give a medicine."), weight with its date
   for children ("Weight 12.4 kg · 2 days ago"; missing: "No weight recorded. Weigh the child before weight-based
   doses."), critical results awaiting action (existing component).
2. Segmented control: **Due** (default for personas with `medicine.administer` = 1) · All medicines (today's list).
3. Groups in this order, each with a count:
   - **Overdue** (window closed, nothing recorded) — icon + text "Overdue 40 min", never colour only.
   - **Due now** (window open).
   - **Due soon** (next 60 min, from the knowledgebase).
   - **As needed (PRN)**: each with "Last given 06:10 · next allowed from 12:10" or "Not given yet".
   - **One-time / STAT** not yet recorded.
   - **Later today** (collapsed list, one line each).
   - **Given and recorded today** (collapsed; newest first).
4. **Row:** drug + strength (bold), "dose · route · frequency" as ordered, scheduled time, badges as text + icon:
   "High alert" (plus "· second check" only when `second_check.mode` requires it), "Time critical", "Changed today" (order revised in the last 24 h), "Range dose".
   Buttons under the row in the thumb zone: **Given** (primary) · **Not given** (secondary). PRN rows: **Give**.
   Recorded rows show "Given 08:05 by Asha N. · checked by Ravi P." or "Not given 08:10: Patient refused (Asha N.)".
5. Row tap (not on a button) → **dose history** for this order, last 7 days, one line per slot.

**States.**
| State | Copy |
|---|---|
| loading | skeleton, "Loading medicines due" |
| no active drug orders | "No active medicines for {name}. Medicines appear here when a doctor orders them." |
| nothing due | "Nothing due in the next hour. Next: {drug} at {time}." (or "No more doses due today.") |
| order with free-text dosing or an unknown frequency | row in "Due now" with no time: "No set times. Check the instructions and record each dose." + the instructions |
| order waiting for cosign | not shown (it is not an order yet, ADR 0015) |
| error | "Medicines due didn't load. Try again." + Try again |
| offline | "Offline. You can see the last list from {time}, but you can't record doses. If you give a dose now, write the time on paper and record it here when you are back online." List is read-only |
| 403 | "Not available for your role." (row buttons hidden; read-only list stays for anyone with Get Orders) |
| 404 (module older) | Due segment hidden; All medicines as today |
| no active visit | "{name} has no active visit. Start a visit to record medicines." + **Start visit** (nurse has `visit.start`) |

### 4.3 Screen B: the confirm sheet (Given)

One sheet, one decision. Order of content is the order of the rights check:

1. **Patient:** photo, full name, age · sex, patient ID, bed. (Two identifiers, NPSG.01.01.01.) Text: "Check the
   wristband: name and ID."
2. **Allergy line** (from the safety strip, repeated here). If the drug matches an allergy (§5.2): critical alert at the
   top of the sheet, above the patient, then the **allergy soft stop** (below).
3. **Drug:** name, strength, form, exactly as ordered. "Changed today" line if revised.
4. **Dose:** pre-filled with the ordered dose, unit fixed to the order's unit. Range orders: empty, must be typed, hint
   "Ordered 1-2 tablets". Children: "{dose} = {x} mg/kg at {weight} kg ({age of weight})" when the unit is a mass unit.
5. **Route:** the order's route. "Change route" opens the route list and then requires a reason.
6. **Site:** chips for injections (Left arm, Right arm, Left thigh, Right thigh, Abdomen, Other).
7. **Time:** "Now, 08:05" with "Change" (back up to 24 h; future not allowed). Timing line: "On time (due 08:00)" /
   "Late: due 08:00, window closed 08:30" (reason chips: Patient away · Busy with another patient · Medicine came late
   from pharmacy · Other) / "Early" (reason chips).
8. **High-alert** line for drugs on the list (always, whatever the mode): "High-alert medicine. Check the patient,
   drug, dose and route again before you give it." Then, by `second_check.mode` (§5.4):
   - `ai_label` (default): the **Check the label** step (below). Required for high-alert drugs, shown as
     "Check the label (optional)" for others.
   - `optional` / `required_for_high_alert`: the **Second check** block (second clinician).
9. Note (optional).
10. Footer, thumb zone: **Save: given** (names drug and patient for the screen reader: "Save: Insulin regular 6 units
    given to {name}"). Disabled with a reason line while something required is missing ("Add the late reason.").

**Check the label step (mode `ai_label`, §5.5).** Sits under the dose, above Save, in the thumb zone.
- Row: camera icon + **Check the label**, hint "Photo of the medicine label. Wristband too if it fits." Button
  at least 44 px high, hit area at least 48 × 48 px (ADR 0008).
- Tap → full-screen camera (Capacitor camera, or the browser file input with `capture` on the web build) with a
  frame guide "Fit the label in the box". One big shutter button, bottom centre. **Retake** and **Use photo** after
  the shot, both at least 44 px high.
- Then "Reading the label…" (spinner, `role="status"`, under 5 s expected, verify on MedGemma). No preview is kept
  after this; the photo is gone from the phone once sent (it is resized to ≤ 1600 px, JPEG, EXIF removed).
- Results (stored on the dose; never auto-saves; Save stays the user's tap):

| Result | Screen | Choices |
|---|---|---|
| `match` | success line with tick: "Label matches the order: {drug} {strength}." | none; "Still check the patient and dose yourself." stays under it |
| `mismatch` | critical alert, cross icon + text: "Label shows {extracted}, order is {ordered}." one line per field (drug, strength, form / route, patient, expiry) | **Retake photo** · **I checked, it's correct** (reason chip or text, required) · **Don't give** (opens the Not given sheet) |
| `unreadable` | warning: "Couldn't read the label. Try again with less glare, or skip." | **Retake photo** · **Skip** (reason chips: Label damaged · No label (ward stock) · Camera not working · Other) |
| AI not available (timeout, offline gateway, refusal) | warning: "The label check isn't working right now. Check the label yourself." | **Skip** with reason "Check not available" (pre-chosen); stored as `not_done` |
| `not_done` (user skipped) | – | for high-alert drugs a skip reason is required; for others nothing |

- Expiry past: shown in the mismatch list as "Expired {date}". "Don't give" is the first choice there (verify with
  the clinical reviewer whether expiry should be a hard stop).
- Screen reader: the result line is `role="alert"` for mismatch, `role="status"` otherwise. Status is icon + text,
  never colour only.

**Allergy soft stop (approved, R6).** Shown only on a match. One question, one tap, required before Save:

> **Allergy: {allergen} ({reaction}, {severity}).** {drug} matches this allergy ({match: same drug / same class}).
> Why are you giving it?
> ( Received before without reaction ) ( Will monitor ) ( Other )

- Three chips (wrap on narrow screens / large type). The visible chip is at least 44 px high and its hit area is padded
  to at least 48 × 48 px (ADR 0008). Single choice; a chosen chip shows a tick + bold text (not colour only);
  `role="radiogroup"` labelled by the question.
- **Other** opens a text field at once, focused: "Say why (required)". Save stays disabled with the line "Add why you
  are giving it." until text is entered.
- Received before / Will monitor: optional one-line note below, "Add a note (optional)".
- No prescriber name, no second screen. Stored with the dose: Warnings `ALLERGY_MATCH`, Override reason = the choice
  code + any text.
- The Save button's screen reader name adds "with allergy warning".
- "Allergies not recorded" stays a warning line only; no choice needed.
- After a **Will monitor** save the toast adds "Watch for a reaction." (no automatic task in v1).

**Not given / Held sheet:** same header (1-3), then the reason list grouped "Not given" / "Held (clinical
decision)", note (required for Other), time, **Save: not given** / **Save: held**. Held shows: "The prescriber is not
told automatically. Tell them if the order should change." (open question 9.)

**PRN sheet:** header, "Last given {time} · {n} doses in the last 24 h · next allowed from {time}", indication chips
(from the order's "as needed for" text, then Pain · Fever · Nausea · Other), dose, time, Save.

### 4.4 Screen C: Ward › Medicines (due list for the ward)

`/ward/:wardUuid`, a new chip **Medicines** after Patients. Also a "Medicines due at {location}" row on Tasks / Today
for the nurse's work location.
- Header: "Round: 08:00" with the time slots of the knowledgebase standard times as chips (Overdue · Now · next slot ·
  later). Mirrors the paper drug chart columns.
- Row per patient: bed · name · ID · "3 due · 1 overdue" · badges "High alert", "Time critical". Sorted: overdue first,
  then time-critical, then bed number.
- Row tap → that patient's chart, Medicines › Due (screen A). No recording on the ward list itself: recording needs
  the patient header and safety strip on screen.
- States: loading "Loading medicines due on {ward}"; empty "No medicines due on {ward} in the next hour."; no patients
  "No patients on this ward."; error / offline / 403 as screen A; ward not chosen "Choose where you are working to see
  medicines due." + **Choose work location**.

### 4.5 Saving, outcomes and copy

One save tap = one `POST /encounter` with a client uuid minted on the first tap (ADR 0014).

| Outcome | Screen |
|---|---|
| saved | toast "Recorded: {drug} given at {time}." + **Undo** (10 min) + **Next due: {drug}** when there is one |
| saved not given / held | toast "Recorded: {drug} not given ({reason})." + Undo |
| already recorded by someone (server duplicate rule) | "Not recorded. This dose was already given at {time} by {name}. Check with them before giving anything." Sheet closes, list refreshes. Never a "save anyway" |
| order stopped or changed since the list loaded | "Not recorded. This order was stopped at {time} by {name}." / "…changed at {time}. Check the new order." List refreshes |
| soft stop from the server (early, PRN interval, allergy) | the server's own words in the sheet, the matching reason field opens; the same uuid is kept |
| no answer / 5xx | "Not confirmed. The server did not answer. Tap Try again. It is sent once, so it will not be recorded twice." (same uuid) |
| 400 uuid used by another record | as order-acknowledge (new uuid, check first) |
| 403 | "Not available for your role." |
| offline | "Offline. Connect to record this dose." Nothing sent |
| Undo ok / failed | "Undone. {drug} at {time} is back on the due list." / "Couldn't undo, so the record is still saved. Use Entered in error from the dose history." |

Copy rules for the copy guide (new §3.11 after approval): say **Given / Not given / Held**, never "Administered",
"Done" or "Complete". Say "dose", "due", "overdue", "as needed". Times in the 24 h clock in India, 12 h + AM/PM in the US
(copy guide §5–6). Never "MAR" on screen; the screen says "Medicines due".

### 4.6 Undo and corrections

- **Undo:** the person who recorded it, within `undo_minutes` (10), one tap. Voids the encounter with reason "Undone by
  the recorder within 10 minutes".
- **Entered in error:** after that, from dose history. Own record within 24 h with `Administer Medications`; anyone
  else's or older with `Correct Medication Administration`. Reason required. The record stays visible, struck through,
  "Entered in error by {name} · {time}: {reason}". Never edit a record: correct by marking in error and recording again.
- A record that marks a dose **given** in error asks a second question: "Was the dose actually given?" so a real
  double dose is not hidden. The answer goes in the reason text.

### 4.7 Hand-over
The SBAR hand-over (TASK-0043) gets a read-only line "Medicines: {n} overdue, {m} held since {time}" for the patient.
(Later slice.)

### 4.8 Accessibility
48 px hit areas, buttons named per drug ("Given: Paracetamol 500 mg"), status as icon + text, overdue / high-alert never
colour only, errors `role="alert"`, the due list `role="status"` on refresh. Dynamic type: rows wrap; the footer stays
in the thumb zone.

### 4.9 Offline: not in v1 (recommended)
No offline queue for doses in v1. The duplicate check, the stopped-order check and the second check all need the server
at the moment of giving; a queued dose could double-dose a patient another nurse already treated. Instead: read-only
cached list with its time, clear copy, and paper downtime plus **late entry** (actual time up to 24 h back, stored as
Late with the reason "Recorded after downtime"). Offline queue with conflict review is later work (open question 8).

### 4.10 Components
AppShell, SegmentedControl, ChipFilter, List / ListRow, Sheet, ChoiceList, Field (with fixed unit), Alert / AlertBadge
(critical, warning), SectionError, EmptyLine, SkeletonList, SaveErrorAlert, OfflineNote, Toast with action. New shared
piece: **SafetyStrip** (allergies, weight, critical results) for the chart header area, **LabelCheckStep** (camera, result,
retake / skip) and **SecondCheckBlock**. Extend
the kit; do not fork Carbon.

---

## 5. Safety rules for clinical sign-off

All rules run on the **server** (the save guard) and are shown on the phone first. The phone check is for speed; the
server check is the decision. Hard stop = cannot save. Soft stop = can save with a reason, recorded in Warnings and
Override reason. Each rule is a numbered item for sign-off.

### 5.1 The rights, mapped
| Right | How v1 supports it | Later |
|---|---|---|
| Patient | two identifiers + photo + bed on the sheet; recording only from inside the patient chart | wristband scan |
| Drug | only from an active order; name + strength + form as ordered | drug barcode |
| Dose | pre-filled from the order, unit locked, range enforced, mg/kg for children | dose range from signed content |
| Route | order's route; change needs a reason | |
| Time | windows, Early / Late stored with reason | |
| Documentation | who (signed-in provider), when, what; second checker; immutable with void-with-reason | |
| Reason (PRN) | indication required | |
| Response | – | PRN effect follow-up task (open question 10) |
| Refuse | "Patient refused" reason | |

### 5.2 Rules

| # | Rule | Type |
|---|---|---|
| R1 | **Active order only.** A dose can only be recorded against a drug order that is active at the actual time (activated, not stopped, not expired, not voided) for this patient. Stopped or revised orders leave the due list at once; the server rejects a save against them. Orders waiting for cosign are never shown. | hard |
| R2 | **No duplicate scheduled dose.** One Given per order per scheduled slot. A second Given for the same slot is rejected, showing who gave it and when. The order row is locked during the save so two nurses at once cannot both succeed. | hard |
| R3 | **Minimum interval.** A Given less than half the dosing interval after the last Given of the same order (scheduled) is rejected. For PRN: not before the interval in the order (for example "every 6 hours as needed"), and not more than the order's doses per 24 h. | hard (PRN: hard by default; open question 4) |
| R4 | **Same drug in two active orders** (therapeutic duplication, same drug concept): warning on the sheet listing the other order and its last dose. | soft |
| R5 | **Time window** from the knowledgebase, approved CMS 2011 rule (§2.5): time-critical ±30 min; daily or less often ±2 h; more often than daily up to q4h ±1 h; more often than q4h ±30 min (best judgement, "verify"); PRN / STAT / one-time / first dose: no window. Outside the window: Early or Late, reason required. A late dose within half an interval of the next dose warns "Next dose due at {time}. Check with the prescriber before giving both." | soft |
| R6 | **Allergy check at administration** (TJC MM.06.01.01). Deterministic match: allergen coded concept = drug concept or its ingredient, or a same-word / same-class match from `allergy-cross-reactivity.json`. On a match: critical alert, and Given cannot be saved until the user picks one of **"Received before without reaction"**, **"Will monitor"** or **"Other (enter text)"** (text required for Other). Stored with the dose (Warnings `ALLERGY_MATCH` + Override reason). No prescriber name required. Allergies not recorded: warning only. | **soft** (approved 2026-12-19) |
| R7 | **High-alert medicines** (knowledgebase list, from ISMP). **Always:** "High alert" badge on the row and a high-alert line on the sheet; warnings stored (`HIGH_ALERT`). **Second check** depends on the knowledgebase setting `second_check.mode`: **`ai_label` (default)** = Given for a high-alert drug cannot be saved until the label check step has a result (`match`; `mismatch` with the user's "I checked, it's correct" reason; `unreadable` or `not_done` with a skip reason). The AI result never blocks by itself: the requirement is that the step is done and recorded, not that it matches (§5.5). For other drugs the step is optional; `off` = no second check, the block is not shown; `optional` = the block is shown and may be skipped; `required_for_high_alert` = Given for a high-alert drug cannot be saved without an independent second check by a different signed-in clinician with `Administer Medications`, recorded as encounter role Second checker. In every mode Not given / Held need no second check. A second person is not mandatory by default (approved 2026-12-19, §5.4); BCMA is the planned replacement. | `ai_label`: step required, result soft; hard only in `required_for_high_alert` |
| R8 | **Children** (age below 18 from the knowledgebase): a weight is shown on the sheet. Weight older than the limit (7 days under 1 year, else 30 days) or missing: soft stop "Weigh the child first" with reason; for a high-alert drug: hard stop (unchanged by `second_check.mode`). mg/kg shown when the dose unit is a mass unit. A dose range check runs only when signed per-drug content exists; until then the sheet says "No dose range on file for this medicine." | soft / hard (high-alert) |
| R9 | **Dose given** equals the ordered dose, or lies inside the ordered range. A different dose is rejected: a dose change is a new order, not a nurse decision. | hard |
| R10 | **Route** different from the order: reason required, and for IV vs non-IV changes hard stop (open question 5). | soft / hard |
| R11 | **Time** no later than now, no earlier than 24 h back, not before the order started. Recorded more than 60 min after the actual time is flagged "Recorded late". | hard (bounds) |
| R12 | **Who:** "Administered by" is always the signed-in provider; never chosen, never someone else. A user without a provider record cannot record. | hard |
| R13 | **Nothing automatic:** the system never writes Given, Not given or Missed by itself. "Not recorded" is computed for display only. | hard |
| R14 | **AI never records** (CLAUDE.md rule 3, §7). The label check AI only extracts text; the match is computed by the server and every outcome is the user's choice (§5.5). | hard |
| R15 | **Corrections** only by void with reason; the record stays visible. | hard |

### 5.3 Missed and late, defined
- **Due soon:** window opens within `due_soon_minutes`. **Due:** window open. **Overdue:** window closed, nothing
  recorded, next slot not yet due. **Not recorded:** the next slot has come and this one is still empty. It stays on the
  list (in Overdue, labelled "Not recorded") until someone records Given (Late, reason) or Not given (Missed).
- The ward list counts Overdue + Not recorded as "overdue".

### 5.4 Second check (independent double check): not mandatory (approved 2026-12-19)

**Decision.** A second person is **not required** by default. The default second check is the **AI label check**
(§5.5, owner 2026-12-19, TASK-0075). The knowledgebase setting `second_check.mode` decides:

| Mode | What the nurse sees | Server rule |
|---|---|---|
| `ai_label` (**default**) | Badge, warning line, and **Check the label** (required for high-alert drugs, optional for others) | Given for a high-alert drug needs a stored label check result (`match`, or `mismatch` / `unreadable` / `not_done` with the user's reason). The result itself is soft |
| `off` | High-alert badge and warning line; no check | none |
| `optional` | Badge, warning line, and "Add a second check (optional)" | if a check is added, it must be valid |
| `required_for_high_alert` | Badge, warning line, and a required Second check block | Given for a high-alert drug needs a valid check (hard) |

**Why (owner's evidence, 2026-12-19):**
1. A paediatric analysis referenced by Patient Safety Solutions found that mandatory double checks significantly
   increase nursing documentation time without lowering medication administration errors. The study that matches
   this is most likely Westbrook JI et al., *Associations between double-checking and medication administration
   errors: a direct observational study of paediatric inpatients*, BMJ Qual Saf 2021;30(4):320-330,
   https://doi.org/10.1136/bmjqs-2020-011473 (DOI checked 2026-12-19). The owner described it as a paediatric ICU
   analysis; confirm which study and setting the Patient Safety Solutions piece cites (verify).
2. Facilities use barcode medication administration (BCMA, for example in Epic) in place of the second nurse.
   ISMP 2019 (§2.4) also warns that overused double checks become a rubber stamp.

**Planned replacement: BCMA** (§2.6, build slice 5). The AI label check is the bridge until then: it checks the same
two things a scan would (drug + strength on the label, patient on the wristband), but by reading text, so it is weaker
than a barcode (verify with the eval, §5.5). Until then the high-alert warnings stay on screen in every mode:
badge on the row, line on the sheet, and the children's weight hard stop (R8). They are never behind a tap.

**When a site turns the check on** (`optional` or `required_for_high_alert`):
- The block says: "High-alert medicine. A second nurse or doctor must check it on their own: patient, drug, dose,
  route and, for infusions, the rate."
- **Recommended v1:** the second clinician checks **on the same phone** at the bedside: **Second check** → the sheet
  hides the first nurse's entered dose; the checker sees the order and enters the dose they calculated on their own
  (independence, ISMP 2019) → the checker signs in with their own username and password or PIN (not a list choice) →
  if their dose matches, "Checked by {name}" appears; a mismatch says "The doses don't match. Check together before
  giving." and nothing is saved.
- The server verifies the checker's credentials and issues a one-use token bound to this dose's client uuid and the
  checker's user, valid for 5 minutes. The save carries the token. This is authentication work, so it needs human
  approval and a security review. When built, the endpoint gets a P1 AUTHN security tag (rate limit, lockout, audit,
  token binding), with a real id from the register.
- Alternative (slower, no shared device): send a check request to the second nurse's phone (Tasks); they confirm there.
  Later slice (open question 6).
- With the default `ai_label`, the checker sign-in endpoint is not needed for v1; build it only with the `optional` /
  `required_for_high_alert` slice.

### 5.5 AI label check (default second check; owner 2026-12-19, TASK-0075)

**Rule 3 applies: AI assists, deterministic code decides.** The model reads; the server compares; the user decides.

1. **Photo (phone).** Taken in the confirm sheet (§4.3). Medicine label, plus the wristband if it fits (same or a
   second photo). Resized on the phone to ≤ 1600 px, JPEG ≤ ~400 KB, EXIF stripped. Sent **only to `ai-gateway`**
   (`POST /v1/med-label`), never to a vendor directly.
2. **Extraction only (ai-gateway).** MedGemma (vision) in production; the dev engine per the engine switch, with
   **synthetic labels only** in dev (CLAUDE.md rule 4). Output is a fixed JSON schema: `drug_name`, `generic_name`,
   `strength` (value + unit), `form`, `route`, `patient_name`, `patient_identifier`, `expiry`, `legible`, and a
   `confidence` per field. **There is no "match" field and the model is never asked whether it matches.** Timeout,
   refusal or unparseable output → `legible: false`.
3. **Deterministic compare (server, MAR save guard).** The dose save carries `labelCheck` (extracted fields, engine,
   model). The module compares against the order: drug name / generic (normalised; synonyms from the drug concept's
   names), strength + unit (unit-normalised, so "0.5 g" = "500 mg"), form / route, patient name / identifier if
   present, expiry not past. A field the model read with low confidence counts as not read (threshold in the
   knowledgebase, verify the value with the eval). The phone may show a preview of the compare, but the server result is
   the one stored.
4. **Stored on the dose** (obs in the MAR group; the schema agent owns the concepts): result `match` | `mismatch` |
   `unreadable` | `not_done`, the mismatched field list, a short extracted text, engine and model, and the user's
   reason when they go on after mismatch / unreadable / skip. **The image is never stored**: in memory only, never
   logged, never in the chart (PHI: wristband and label carry the patient's name; security reviews this path, TASK-0075).
5. **UX outcomes** (§4.3 table): `match` → "Label matches the order" (the user still checks the patient and dose);
   `mismatch` → red soft stop "Label shows X, order is Y": Retake photo · I checked, it's correct (reason) · Don't
   give; `unreadable` → Retake or Skip with a reason; AI unavailable → Skip, stored `not_done`. **Never auto-saves**;
   a `match` never skips a step.
6. **Eval before it is turned on** (`harness/evals/med-label/`, setup agent): synthetic printed-style labels with
   rotation, blur, glare, partial crops, look-alike / sound-alike pairs (for example hydroxyzine / hydralazine) and
   10× strength errors. Metrics: per-field extraction accuracy, unreadable handling, and the **false-match rate after
   the deterministic compare: target 0 on the LASA and strength-error cases** (a wrong drug or a 10× dose must never
   come out `match`). Run on MedGemma and the dev engine. The owner sees the numbers before the default is used in
   production; if the target is missed, the site falls back to `off` + warnings (verify the fallback with the owner).
7. **Limits, said on screen and in the release notes:** a label photo shows what is on the package, not what is in the
   syringe; it does not check the dose drawn up, the rate, or the patient's identity unless the wristband is in the
   photo. It is not BCMA.

### 5.6 Out-of-scope safety gaps, stated
No drug-drug interaction check at administration (prescribing time only), no infusion pump integration, no barcode
check (the AI label check reads text, it is not a barcode check), no dose range content. Say so in the release notes; each is later work.

---

## 6. Roles and privileges

| Persona | `medicine.administer` | Second checker | Correct others' records | Notes |
|---|---|---|---|---|
| nurse | 1 (approved) | yes | charge nurse only (role or a new "Charge nurse" persona: open question 7) | main user |
| midlevel | 1 (approved) | yes | no | clinic injections, rural PHC |
| doctor | 1 (approved) | yes | no | STAT doses in emergency |
| pharmacist | 0 | no | no | dispensing is separate |
| lab_tech, clerk | 0 | no | no | |
| super_admin | 1 (approved, "admin") | yes | yes | |

Privileges needed for the button (`proposed-buttons.json` today lists `Add Encounters` + `Add Observations`; proposed
change: add the new one):
`Add Encounters`, `Add Observations`, `Get Orders`, `Get Allergies`, `Get Observations`, **`AgenticMRS: Administer
Medications`** (also the encounter type's edit privilege, so core itself refuses anyone without it). Corrections of
others: **`AgenticMRS: Correct Medication Administration`**. Nurse keeps `must_not_have: Add Orders`. Roles and
privileges are applied by the setup / schema agents after human approval (CLAUDE.md), never by this proposal.

---

## 7. What the AI may do
- Read only: summarise today's doses for hand-over, answer "when was the last paracetamol?", point out overdue doses.
- Label check (§5.5): read the label photo and return the extracted text only. It never judges a match; the server
  compares and the user decides.
- Never record, undo, correct or sign off a dose; never act as the second checker; never suggest overriding a hard stop. Its answers about doses
  cite the record (time, who). All through `ai-gateway` (ADR 0006).

---

## 8. Build slices (after approval)
1. Schema: Initializer rows (§3.4), knowledgebase file (§3.5) with sign-off, module save guard (R1-R3, R5, R9, R11-R13),
   `GET /agenticmrs/mar` (patient). Smoke tests with synthetic patients only.
2. Phone: chart Medicines › Due, Given / Not given / Held / PRN sheets, Undo, dose history. ui-tester review.
3. Allergy soft stop R6, children R8, high-alert warnings R7 with `second_check.mode` (default `ai_label`): gateway
   `/v1/med-label` + eval (setup), server compare + record (schema, module 1.7.0), the Check the label step (phone),
   security review of the image path (TASK-0075). The second-clinician endpoint (security review) only when a site
   needs `optional` / `required_for_high_alert`.
4. Ward Medicines chip + Tasks row; hand-over line.
5. Later: offline queue, BCMA (the planned replacement for the second check), FHIR facade, prescriber notification on Held, PRN response follow-up.

---

## 9. Open questions: answered 2026-12-19

The owner answered "yes to all" with changes to 1, 2, 3 and 6. **ANSWERED** = owner decision; **DEFAULT** = the
proposal default, accepted by "yes to all". A clinician must still sign off §5 and the knowledgebase values before
production; items marked "verify" stay open for that sign-off.

1. **Window policy. ANSWERED:** CMS (Medicare) 2011 rule, same for India and US: time-critical ±30 min; daily or less
   often ±2 h; more often than daily up to q4h ±1 h; more often than q4h ±30 min (best judgement, **verify**). The
   time-critical list lives in the knowledgebase (start: the CMS / ISMP examples, §2.5).
2. **Who gives. ANSWERED:** nurse, doctor, mid-level, admin.
3. **Allergy match. ANSWERED:** soft stop; choose "Received before without reaction", "Will monitor" or "Other (enter
   text)". No prescriber name.
4. **PRN too soon. DEFAULT:** hard stop.
5. **Route change. DEFAULT:** allowed with a reason; hard stop for IV ↔ non-IV.
6. **Second check. ANSWERED:** a second nurse is not mandatory; `second_check.mode` = `off` | `ai_label` (default,
   TASK-0075) | `optional` | `required_for_high_alert`; BCMA is the planned replacement. Open for the clinical
   reviewer: expiry past as a hard stop, the confidence threshold, the fallback if the eval misses its target. Still open, only if a site turns it on: same phone vs
   second phone, and PIN vs password (same phone + password by default).
7. **Charge nurse. DEFAULT:** admin only until a charge-nurse role is decided.
8. **Offline. DEFAULT:** no offline recording in v1 (paper downtime + late entry).
9. **Held doses. DEFAULT:** left to the nurse, with the on-screen line.
10. **PRN response. DEFAULT:** later.
11. **Standard ward times. DEFAULT:** one set in the knowledgebase.
12. **Outpatient doses. DEFAULT:** inpatient orders + STAT / once orders in any care setting for a patient with an
    active visit at the location.
13. **Patient's own medicines. DEFAULT:** recorded against the order with a "patient's own supply" note.
14. **"ID checked" tap. DEFAULT:** no extra tap; on-screen identifiers until barcode scanning.
15. **BCMA. DEFAULT:** later; it is now also the planned replacement for the second check (6). Needs a pharmacy
    unit-dose labelling process (GS1) first.
16. **Patients seeing their doses. DEFAULT:** later.

---

## 10. Sources
(Mostly from memory. Checked online on 2026-12-19: the CMS memo and the Westbrook DOI. Items marked "verify" must be confirmed before the clinical sign-off.)
- HL7 FHIR R4 MedicationAdministration: https://hl7.org/fhir/R4/medicationadministration.html
- FHIR R4 reason medication not given value set: https://hl7.org/fhir/R4/valueset-reason-medication-not-given-codes.html
- FHIR med-admin-perform-function code system: https://terminology.hl7.org/CodeSystem-med-admin-perform-function.html (verify)
- OpenMRS FHIR2 module issues: https://openmrs.atlassian.net/browse/FM2 (verify MedicationAdministration status)
- ISMP List of High-Alert Medications in Acute Care Settings: https://www.ismp.org/recommendations/high-alert-medications-acute-list (verify edition)
- ISMP High-Alert Medications in Community/Ambulatory Care: https://www.ismp.org/recommendations/high-alert-medications-community-ambulatory-list (verify)
- ISMP, Independent Double Checks: Worth the Effort if Used Judiciously and Properly (2019): https://www.ismp.org/resources/independent-double-checks-worth-effort-if-used-judiciously-and-properly (verify)
- ISMP Acute Care Guidelines for Timely Administration of Scheduled Medications (2011): https://www.ismp.org/tools/guidelines/acutecare/tasm.pdf (verify)
- ISMP Targeted Medication Safety Best Practices for Hospitals: https://www.ismp.org/guidelines/best-practices-hospitals (verify edition)
- ISMP on the five rights: https://www.ismp.org/resources/five-rights-medication-administration (verify)
- CMS S&C-12-05-Hospital (18 Nov 2011, revised 2 Dec 2011), Updated Guidance on Medication Administration, 42 CFR 482.23(c), tag A-0405: https://www.cms.gov/medicare/provider-enrollment-and-certification/surveycertificationgeninfo/downloads/scletter12_05.pdf (checked 2026-12-19: memo number, date, CFR section and windows)
- 42 CFR 482.23(c), Condition of participation: Nursing services, preparation and administration of drugs: https://www.ecfr.gov/current/title-42/chapter-IV/subchapter-G/part-482/subpart-C/section-482.23 (verify URL)
- Westbrook JI, Li L, Raban MZ et al. Associations between double-checking and medication administration errors: a direct observational study of paediatric inpatients. BMJ Qual Saf 2021;30(4):320-330: https://doi.org/10.1136/bmjqs-2020-011473 (DOI checked 2026-12-19; likely the study behind the owner's evidence point 1)
- Patient Safety Solutions, Patient Safety Tip of the Week on double checks: https://www.patientsafetysolutions.com/ (owner's source; verify the issue)
- CMS State Operations Manual Appendix A, §482.23(c): https://www.cms.gov/medicare/provider-enrollment-and-certification/guidanceforlawsandregulations/hospitals (verify)
- The Joint Commission National Patient Safety Goals (NPSG.01.01.01, NPSG.03.06.01) and MM chapter: https://www.jointcommission.org/standards/national-patient-safety-goals/ (verify numbering)
- NABH Accreditation Standards for Hospitals, 5th ed., Management of Medication (MOM): https://nabh.co/ (verify edition and MOM numbering)
- Poon EG et al. Effect of bar-code technology on the safety of medication administration. NEJM 2010;362:1698-1707: https://www.nejm.org/doi/full/10.1056/NEJMsa0907115
- Koppel R et al. Workarounds to barcode medication administration systems. JAMIA 2008;15(4):408-423 (verify)
- Elliott M, Liu Y. The nine rights of medication administration: an overview. Br J Nurs 2010;19(5):300-305 (verify)
- AHRQ PSNet, Medication Administration Errors primer: https://psnet.ahrq.gov/primer/medication-administration-errors (verify)
- WHO Medication Without Harm (2017): https://www.who.int/initiatives/medication-without-harm
- GS1 Healthcare: https://www.gs1.org/industries/healthcare
