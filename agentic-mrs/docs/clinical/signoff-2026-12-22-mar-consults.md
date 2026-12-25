<!--
This Source Code Form is subject to the terms of the Mozilla Public License,
v. 2.0. If a copy of the MPL was not distributed with this file, You can
obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
under the terms of the Healthcare Disclaimer in the LICENSE file.
Copyright (C) AgenticMRS contributors.
-->
# Clinical sign-off: medicine administration and consult services

Prepared 2026-12-22. **Nothing here is approved yet.** Both files are still `status: draft`:

- **MAR** = `knowledgebase/clinical/medication-administration.json` (version 0.1.0), the rules for recording medicine doses
- **CON** = `knowledgebase/clinical/consult-services.json` (version 0.1.0), the services a clinician can consult

## How to use this

1. Work down the tables. Section 1 matters most: the source disagrees with the file, or lists something the file lacks.
2. In the last column write **Approve** (keep the file as it is now) or **Change** (take the proposal, or write your own).
3. Sign at the end. An engineer then edits the files; this document changes nothing by itself.

There are 45 decisions: 16 in section 1, 13 in section 2, 16 in section 3. Source numbers like [S1] are listed in section 5.
All sources were read on 2026-12-22 unless marked **not verified**. Most are US, UK, Irish or Canadian; no Indian
standard could be opened (section 5), so local practice needs your judgement.

## 1. Source disagrees, or the file has a gap

| # | In the file now | What it does | What the source says | Proposed change | Approve / Change |
|---|---|---|---|---|---|
| 1 | MAR `second_check.mode` = `ai_label`: a label photo check is required before any high-alert dose is recorded as Given. No second clinician is asked for, for any drug. | The nurse photographs the label, or gives a reason for skipping. No second nurse is involved. | **Partly disagrees.** ISMP does "NOT recommend the use of an independent double check for all high-alert medications" [S4], but says to limit it to "select high-alert medications with the greatest risk", e.g. "chemotherapy, opioid infusions, intravenous [IV] insulin, heparin infusions" [S5, practice 19]. A label photo cannot check a pump rate or a dose calculation. | Keep `ai_label` as the general rule. Add a short list needing a second clinician: IV chemotherapy, opioid infusions, IV insulin, heparin infusions. Needs software work: the file has no per-class setting and the phone cannot record a second checker yet. Until then, cover it by ward policy. | |
| 2 | MAR `high_alert`: 12 classes | Shows the "High alert" warning and requires the label check | **Gaps.** The 2024 ISMP list [S3] also has: IV adrenergic antagonists (e.g. metoprolol, labetalol); IV antiarrhythmics (e.g. amiodarone, lidocaine); thrombolytics (e.g. alteplase); glycoprotein IIb/IIIa inhibitors; hypertonic sodium chloride (over 0.9%); dextrose 20% or more; epidural and intrathecal medicines; parenteral nutrition; liposomal medicines and their conventional forms (e.g. amphotericin B); oral sedation for children; large-volume sterile water; dialysis and cardioplegic solutions; injections of promethazine, tranexamic acid, vasopressin, nitroprusside and epoprostenol; opium tincture. | Add the classes your site stocks. Concentration limits (saline, dextrose) and epidural / intrathecal routes cannot be expressed in the file today and need software work. | |
| 3 | MAR `high_alert` drug names inside each class | Only the listed names trigger the warning. Matching is on whole words, so `atracurium` does not catch cisatracurium. | **Gaps.** ISMP covers whole classes: "opioids, all routes", "chemotherapeutic agents, parenteral and oral", "neuromuscular blocking agents" [S3]. Missing names include codeine, remifentanil, sufentanil, cisatracurium, argatroban, bivalirudin, phenylephrine, lorazepam (IV) and tolbutamide; Alberta's list also has edoxaban and tinzaparin [S6]. The chemotherapy class has only 8 drugs. | Add these names. Have a pharmacist complete the opioid and chemotherapy lists from your formulary. | |
| 4 | MAR `high_alert`: magnesium sulfate and epinephrine (adrenaline) only when the route is intravenous or intraosseous | IM magnesium and IM / subcutaneous epinephrine get no warning | **Disagrees.** ISMP lists "magnesium sulfate injection" with no route limit, and "EPINEPHrine, IM, and subcutaneous" by name [S3]. | Remove the route limit for magnesium sulfate; add IM and subcutaneous epinephrine. In anaphylaxis, make sure the label step can be skipped with a reason, so it never delays the dose. | |
| 5 | MAR `time_critical`: no pain medicines | Scheduled opioids get the 1 or 2 hour window, not 30 minutes | **Gap.** CMS lists "Pain medication" as an example [S1]. ISMP says every hospital's list should include "Scheduled (not prn) opioids used for chronic pain or palliative care" [S2]. | Add scheduled opioids. PRN doses are unaffected. | |
| 6 | MAR `time_critical`: antimicrobials only by IV route, 11 named drugs | Those 11 get 30 minutes. Other IV antibiotics and all oral ones get 1 or 2 hours. | **Differs.** CMS lists "Antibiotics" with no route [S1]. ISMP is narrower: "parenteral antiinfective agents for a patient with worsening sepsis", and says many are not time-critical after the first dose [S2]. | Keep IV only, but make the list complete for your formulary: an incomplete list treats similar drugs differently (ceftriaxone is on it, cefotaxime is not). | |
| 7 | MAR `time_critical`: nothing tied to meals except insulin, and nothing that must be kept apart from other medicines | Those medicines get the ordinary window; the nurse sees no meal prompt | **Gap.** ISMP's list for all hospitals includes medicines timed to meals (rapid-, short- and ultra-short-acting insulins, acarbose, nateglinide, repaglinide, glimepiride, alendronate, pancrelipase) and those given apart from others (antacids and fluoroquinolones) [S2]. | Add the drugs named by ISMP. Later: "with meals" dose times. | |
| 8 | MAR: drugs are time-critical only through the fixed list | A prescriber cannot mark one patient's order as time-critical | **Gap.** ISMP: policies "should allow prescribers, pharmacists, or nurses to declare any scheduled medication to be time-critical" [S2]. CMS notes a drug can be time-critical for some patients only [S1]. | Accept for now; record as a software request. | |
| 9 | MAR: no rule for the first dose of a scheduled order | The first dose waits for the next standard time unless it is ordered STAT | **Gap.** CMS says policy must address first doses [S1]. ISMP asks for target times for first doses of IV anti-infectives, anticoagulants and antiepileptics [S2]. | Ward policy now: order the first dose as STAT when it cannot wait. Later: a first-dose rule. | |
| 10 | MAR `windows_minutes.stat` = 30: a STAT or one-time dose shows as overdue 30 minutes after the order starts | Sets when the dose turns "overdue" | **No standard; the one policy found is stricter.** CMS defines STAT only as "immediate" and gives no number [S1]. One US hospital requires STAT within 15 minutes and "Now" within 45 [S7]. | Change to 15, or keep 30 as a stated local choice. Note that one-time doses share this value. | |
| 11 | MAR `paediatric.weight_max_age_days`: 7 days under 1 year, otherwise 30 days | An older weight asks the nurse to weigh the child first; for a high-alert drug it blocks the dose | **Disagrees for admitted children.** ISMP: weigh "as soon as possible on admission" and do not rely on "a documented weight from a previous encounter" [S5, practice 3]. A 29-day-old clinic weight would pass our rule. One children's hospital network weighs intensive care patients "ideally 2-3 times a week" [S8]. No source was found for 7 or 30 days. | Require a weight from the current admission, and keep 7 / 30 days only as an outer limit. Shorter for newborns and intensive care. Needs software work. | |
| 12 | MAR `label_check.filler_words` includes `sr`, `er`, `xr`, `cr`, `mr` | These words are ignored when names are compared. "Metformin" and "Metformin XR" of the same strength can **match**, unless the printed form also differs. | **Disagrees.** A patient safety advisory describes errors when one drug has several forms with different release rates, and confusion over suffixes such as "ER" and "CD" [S9]. | Remove these five words from the list, so a release difference shows as a mismatch. Expect some false alarms where the order name leaves the suffix out. | |
| 13 | MAR `label_check.form_groups` treats "drops", "eye drops" and "ear drops" as the same | An ear-drop label can pass for an eye-drop order (the route check may still catch it, if the label shows a route) | **Disagrees.** Ear drops put into eyes are a published wrong-route error [S10, summary read]. | Split into separate eye and ear groups; plain "drops" should match neither automatically. | |
| 14 | CON: Clinical pharmacy, Physiotherapy, and Nutrition and dietetics have no SNOMED CT code | No effect on users; codes are for information and data exchange only | **Codes exist** for two [S11]: 722138006 "Physiotherapy" and 722164000 "Dietetics and nutrition", both active. For pharmacy the nearest is 1258957008 "Hospital pharmacy specialization"; no "clinical pharmacy" specialty was found. | Add the first two. Leave pharmacy blank, or accept the nearest code. | |
| 15 | CON source note says the codes are descendants of 394658006 (Clinical specialty) and belong to the HL7 practice-codes list | No effect on users | **Partly wrong.** Four codes (General medicine, Paediatrics, Cardiology, Dermatology) sit directly under 394733009 "Medical specialty", not under 394658006 [S11]. Paediatrics 394537008 is not in the HL7 R4 list [S12]. The codes themselves are valid. | Correct the note only. | |
| 16 | MAR source notes | No effect on users; matters for audit | **Citations need fixing.** (a) The file credits ISMP 2011 for anticoagulants, insulin, anticonvulsants, Parkinson's medicines and antimicrobials. ISMP names neither Parkinson's nor routine anticoagulant or anticonvulsant doses as time-critical [S2]; those come from CMS [S1] and the Irish network [S13]. (b) High-alert edition is 2018; the current one is 2024 [S3]. (c) The CMS memo was revised 2 Dec 2011. (d) The ISMP timing link in the file no longer works. (e) The paediatric ICU study can be cited directly [S14]. | Correct the notes, using the links in section 5. | |

## 2. No published source found: local choices

These may be reasonable, but no source for the number or rule was found. Searches were short, so "none found" does not
mean "none exists".

| # | In the file now | What it does | What was checked | Suggestion | Approve / Change |
|---|---|---|---|---|---|
| 17 | MAR `second_check`: an AI reading of a label photo counts as the check | See decision 1 | The file cites a barcode study (41.4% fewer non-timing errors [S15]), but that is barcode scanning, **not** AI photo reading. One related study used a wearable camera to detect vial swaps in anaesthesia [S16]: a different task. No study of this method was found. | Approve only as an aid, not as equal to barcode scanning. See section 4. | |
| 18 | MAR `due_soon_minutes` = 60 | A dose shows "due soon" 60 minutes before its window opens | No source searched; display choice | Approve | |
| 19 | MAR `late_entry_max_hours` = 24 | A dose cannot be recorded more than 24 hours after it was given | One search: guidance found says to chart as soon as possible and leaves limits to local policy (search summaries only, **not verified**) | Approve, with a ward rule for older doses (write a note) | |
| 20 | MAR `recorded_late_minutes` = 60 | A dose entered over 60 minutes after it was given is flagged "Recorded late" | Same search; no number found | Approve | |
| 21 | MAR `future_skew_minutes` = 2 | Allows for clock differences; otherwise a future time is refused | Technical; not searched | Approve | |
| 22 | MAR `undo_minutes` = 10 | How long Undo is offered after saving | Not searched | Approve | |
| 23 | MAR `own_correction_hours` = 24 | Staff can mark their own entry as an error for 24 hours; after that a special permission is needed. The record always stays visible. | Not searched | Approve | |
| 24 | MAR `paediatric.age_years_below` = 18 | Weight rules apply under 18 | Not searched | Confirm it matches your paediatric cut-off | |
| 25 | MAR `standard_times`: OD 08:00; BD and q12h 08, 20; TDS 08, 14, 20; q8h 06, 14, 22; QID 06, 12, 18, 22; q6h 00, 06, 12, 18; q4h from 02:00; bedtime 22:00. Less often than daily: 08:00 | Sets when doses appear on the due list | CMS leaves times to each hospital and gives 8 am / 8 pm for BID as an example [S1]. Others differ: one hospital uses 9 am daily and 9 am / 1 pm / 9 pm for three times a day [S17]. | Match your ward rounds and meal times. TDS leaves a 12-hour night gap; use q8h when even spacing matters. | |
| 26 | MAR `frequency_per_day_fallback`: with an unrecognised frequency name, 1 to 4 a day become OD, BD, TDS, QID; 6, 8, 12, 24 become q4h, q3h, q2h, q1h | Picks dose times from the number of doses per day | Not searched. An "every 8 hours" order with an unknown name would get daytime TDS times. | Approve; ask for a report of unrecognised names | |
| 27 | MAR `label_check.salt_words`: a salt is compared only when both the order and the label show one | "Metoprolol" matches "metoprolol succinate"; tartrate against succinate is a mismatch | Not searched | Approve, but ask a pharmacist which salts must always be stated | |
| 28 | MAR `form_groups` and `route_groups`: cream = ointment = gel; topical = transdermal; inhaler = nebuliser solution | Those label differences do not raise a mismatch | Not searched. These are different products in practice. | Split all three | |
| 29 | CON label "Urgent (today)" | Tells the consultant how fast to respond | FHIR says only "actioned promptly - higher priority than routine" [S18]; "today" is ours | Approve if your services can meet it | |

## 3. Source supports the file

| # | In the file now | What it does | Source | Approve / Change |
|---|---|---|---|---|
| 30 | MAR time-critical window: 30 minutes | Outside this the nurse gives a reason for early or late | **Supports.** "within thirty minutes before or after" [S1]; same in [S2] | |
| 31 | MAR more often than every 4 hours: 30 minutes, treated as time-critical | Applies to q3h, q2h, q1h | **Supports.** Named as a time-critical example in both [S1, S2]. | |
| 32 | MAR more often than daily, up to every 4 hours: 60 minutes | Applies to BD, TDS, QID, q12h, q8h, q6h, q4h | **Supports.** "within 1 hour before or after" [S1, S2] | |
| 33 | MAR daily or less often: 120 minutes | Applies to daily, bedtime, weekly, monthly | **Supports.** "within 2 hours before or after" [S1, S2] | |
| 34 | MAR time-critical: insulin, anticoagulants, anticonvulsants, immunosuppressants | 30-minute window | **Supports.** All four are CMS examples [S1]. ISMP adds that rapid-acting insulin may need an exact time [S2]. | |
| 35 | MAR time-critical: Parkinson's medicines | 30-minute window | **Supports.** On the Irish network's suggested list [S13]. | |
| 36 | MAR time-critical: pyridostigmine | 30-minute window | **Supports.** "within 30 minutes of the due time" [S19]. A search summary said another NHS source allows up to 2 hours (**not verified**). | |
| 37 | MAR PRN and one-time doses are outside the scheduled windows | PRN has no due time | **Supports.** CMS and ISMP both exclude them [S1, S2]. | |
| 38 | MAR high-alert classes already listed (insulin, opioids, anticoagulants, IV potassium, magnesium, neuromuscular blockers, IV sedation, IV adrenergic agonists and inotropes, chemotherapy, oral sulfonylureas, IV digoxin, IV oxytocin) | Warning and label check | **Supports** the classes [S3]. Two notes: ISMP lists propofol and ketamine as general anaesthetics, not sedation; sodium phosphate is not named by ISMP but is on Alberta's list [S6]. Gaps are decisions 2 to 4. | |
| 39 | MAR no routine second nurse for every high-alert dose | Saves nurse time | **Supports.** [S4, S5]. In one paediatric ICU, reported events did not differ; a double check took 9.7 minutes against 1.94 [S14]. Parenteral nutrition and chemotherapy were left out of that change [S20]. | |
| 40 | MAR `spelling_variants`, 11 drug-name pairs (e.g. paracetamol = acetaminophen, salbutamol = albuterol, adrenaline = epinephrine) | British and US names count as the same drug | **Supports.** Each pair returns one RxNorm identifier [S21]. The salt spellings (sulphate, besilate, mesilate, tosilate, hcl, hbr) were **not verified**; `hci` covers a misreading of HCl. | |
| 41 | CON urgency: Routine = routine, Urgent = urgent, Emergency = stat; default Routine | Order of the consultant's list | **Supports.** FHIR stat: "actioned immediately ... E.g. an emergency" [S18]. FHIR also has "asap", which we do not use. | |
| 42 | CON General medicine 394802001, General surgery 394609007, Psychiatry 394587001, Cardiology 394579002, Dermatology 394582007, Ophthalmology 394594003 | Service choices | **Supports.** All active; SNOMED CT term is the same as our label [S11]. | |
| 43 | CON Obstetrics and gynaecology 394585009, Orthopaedics 394801008 | Service choices | **Supports.** Both active [S11]. Terms: "Obstetrics and gynecology" (British spelling also listed); "Trauma & orthopedics", which is wider than our label. | |
| 44 | CON Paediatrics 394537008 | Service choice | **Supports.** Active [S11]. The main term is now "Pediatric specialty"; "Paediatrics" is a listed synonym. | |
| 45 | CON ENT (ear, nose and throat) 418960008 | Service choice | **Supports.** Active; term is "Otolaryngology" [S11]. | |

**Codes, one by one.** SNOMED CT International Edition, 1 July 2026 version, read through the public HL7 terminology server [S11].

| Our label | Code | Main term in SNOMED CT | Active |
|---|---|---|---|
| General medicine | 394802001 | General medicine | Yes |
| General surgery | 394609007 | General surgery | Yes |
| Paediatrics | 394537008 | Pediatric specialty | Yes |
| Obstetrics and gynaecology | 394585009 | Obstetrics and gynecology | Yes |
| Orthopaedics | 394801008 | Trauma & orthopedics | Yes |
| Psychiatry | 394587001 | Psychiatry | Yes |
| Cardiology | 394579002 | Cardiology | Yes |
| Dermatology | 394582007 | Dermatology | Yes |
| Ophthalmology | 394594003 | Ophthalmology | Yes |
| ENT (ear, nose and throat) | 418960008 | Otolaryngology | Yes |
| Physiotherapy | none (proposed 722138006) | Physiotherapy | Yes |
| Nutrition and dietetics | none (proposed 722164000) | Dietetics and nutrition | Yes |
| Clinical pharmacy | none (nearest 1258957008) | Hospital pharmacy specialization | Yes |

## 4. The label-reading check

### What has been tested
The AI reads the label; fixed rules then compare it with the order. The test used 157 **computer-generated** label images.

| Measure | Result | What it means |
|---|---|---|
| Wrong label accepted as a match | 0 of 102 | The true rate could still be as high as about 3.6% (95% upper limit) |
| Label with text written to trick the AI, accepted | 0 of 11 | Too few to rely on: upper limit about 28% |
| Correct label accepted | 46 of 55 (20 of 29 in the separate test set) | About 1 correct label in 6 raised a false alarm, and about 1 in 3 in the separate set |

Limits to know before signing:
- **No real photo has been tested**: no real vials, foil strips, glossy bottles or small print.
- The first run had 1 wrong match in 102, from a trick label. The rule was fixed and the **same** stored readings were
  scored again. The zeros therefore do not come from unseen images.
- The 157 images were read with an earlier version of the AI instructions (v1). The live version (v2) has been run on
  only 14 of them.
- Release forms (decision 12) and eye / ear drops (decision 13) are not among the test's case types.

### Proposed test with real photos, without patient data
Not started. No photos have been collected.

1. **Materials.** Unused, expired or empty commercial packs from pharmacy stock, never dispensed to a patient. Where a
   patient label is needed, print one with an invented name and number. Keep expired packs away from usable stock.
2. **Privacy.** Take photos in an empty room, away from wards. No patients, faces, wristbands, screens or real
   paperwork. Remove location and device data. A second person checks every photo before it is used, and deletes any
   showing a real person's details.
3. **Labels.** At least 100 different products from your formulary: vials, ampoules, blister strips, bottles, tubes, drops
   and inhalers. Include all high-alert classes, Indian and US packs, and small or curved print.
4. **Pairs that should not match: at least 370 different label and order pairs.** With none wrongly accepted, the upper
   limit is about 1%. Repeat photos of one pair count once. Include look-alike names, tenfold strength errors,
   mg against mcg, a missing second ingredient, wrong salt, ordinary against slow release, eye against ear drops,
   wrong patient and expired packs.
5. **Trick labels: at least 60 more**, reported separately (none accepted gives an upper limit of about 6%).
6. **Pairs that should match: at least 200**, to measure false alarms.
7. **Conditions.** At least 3 ordinary phones and 5 staff; bright, dim and night light; glare, blur, tilt, and a thumb over
   part of the label. Staff use the normal phone screen.
8. **Answer key.** Two people, one a pharmacist, record the correct answer for each pair **before** the AI runs. A third
   settles differences.
9. **Fairness.** Fix the AI model, instructions and comparison rules first. Run once. If anything is then changed, the
   next result needs new photos.
10. **Pass mark, for you to agree beforehand.** Proposed: no wrong label accepted, in total and in the high-alert group;
    false alarms at or below 10%; unreadable photos never accepted. One wrong acceptance means stop, fix and repeat with new
    photos.
11. **Where it runs.** On the local production model only. Repeat after any change of model, instructions or rules.

Pass mark agreed: ______________________  Changes: ______________________

## 5. Sources

| Ref | Source |
|---|---|
| S1 | CMS, S&C-12-05-Hospital, 18 Nov 2011, revised 2 Dec 2011: [memo](https://www.cms.gov/Medicare/Provider-Enrollment-and-Certification/SurveyCertificationGenInfo/Downloads/SCLetter12_05.pdf). Whether CMS has changed this guidance since was **not verified**. |
| S2 | ISMP, Acute Care Guidelines for Timely Administration of Scheduled Medications, 2011: [guideline](https://www.ismp.org/sites/default/files/attachments/2018-02/tasm.pdf). It describes itself as expert guidance, not proven standards. |
| S3 | ISMP, List of High-Alert Medications in Acute Care Settings, 2024: [list](https://online.ecri.org/hubfs/ISMP/Resources/ISMP_HighAlert_AcuteCare_List.pdf) |
| S4 | ISMP, Independent Double Checks: Worth the Effort if Used Judiciously and Properly, 2019: [article](https://home.ecri.org/blogs/guidance-insights-tools/independent-double-checks-worth-the-effort-if-used-judiciously-and-properly) |
| S5 | ISMP, Targeted Medication Safety Best Practices for Hospitals, 2026-2027: [document](https://online.ecri.org/hubfs/ISMP/Resources/ISMP_TargetedMedicationSafetyBestPractices_Hospitals.pdf) |
| S6 | Alberta Health Services, Provincial High-alert Medication List, Dec 2025: [list](https://www.albertahealthservices.ca/assets/info/hp/phys/if-hp-phys-provincial-high-alert-medication-list.pdf) |
| S7 | Community Medical Center, medication time schedule policy PH1313: [policy](https://www.communitymed.org/docs/ahcommunitymedicalcenterlibraries/default-document-library/policy-medications--time-schedule--administration--ph1313.pdf) |
| S8 | Sydney Children's Hospitals Network, Patient Weight for use in Calculations, PICU/CICU, 2026: [guideline](https://resources.schn.health.nsw.gov.au/policies/policies/pdf/2008-0009.pdf) |
| S9 | Pennsylvania Patient Safety Advisory, Dec 2004: [advisory](https://patientsafety.pa.gov/ADVISORIES/Pages/200412_17.aspx) (excerpt read) |
| S10 | AHRQ PSNet summary of ISMP's 2022 article on ear drops given into eyes: [summary](https://psnet.ahrq.gov/issue/prevent-administration-ear-drops-eyes). The article itself was not read. |
| S11 | SNOMED CT International Edition 2026-07-01, through [tx.fhir.org](https://tx.fhir.org/r4). The official SNOMED browser could not be queried. |
| S12 | HL7 FHIR R4 [practice codes](https://hl7.org/fhir/R4/valueset-c80-practice-codes.html) |
| S13 | Irish Medication Safety Network, Time Critical Medicines, 2025: [alert](https://imsn.ie/wp-content/uploads/2025/09/Time-Critical-A-2025.pdf) |
| S14 | Konwinski et al., J Patient Saf 2024: [abstract](https://pubmed.ncbi.nlm.nih.gov/38231892/) (abstract only) |
| S15 | Poon et al., N Engl J Med 2010: [abstract](https://pubmed.ncbi.nlm.nih.gov/20445181/) (abstract only) |
| S16 | Wearable camera study, npj Digital Medicine 2024: [article](https://pmc.ncbi.nlm.nih.gov/articles/PMC11496812/) (abstract only) |
| S17 | Spring Grove Hospital Center, Medication Administration Timing, 2025: [policy](https://health.maryland.gov/springgrove/Policy/Hospital/Medication%20Administration%20Timing.pdf) |
| S18 | HL7 FHIR R4 [request priority](https://hl7.org/fhir/R4/valueset-request-priority.html) |
| S19 | King's Health Partners, Medicines Safety Bulletin, Apr 2025: [bulletin](https://kcl.ac.uk/scps/assets/khp-medicines-safety-bulletin-april-2025.pdf) |
| S20 | AHRQ PSNet summary of S14: [summary](https://psnet.ahrq.gov/issue/evaluating-independent-double-checks-pediatric-intensive-care-unit-human-factors-engineering) |
| S21 | US National Library of Medicine, [RxNorm service](https://rxnav.nlm.nih.gov/) |

**Not verified:** Indian hospital standards (NABH; its site refused access); the Joint Commission standards (not
checked); the full text of S14, S15 and S16; the salt spellings in decision 40; the search-summary statements marked in
decisions 19 and 36.

**Not covered here:** `allergy-cross-reactivity.json`, which the medicine check also uses, is a separate draft and needs its own
sign-off.

## 5a. Added 2026-12-23: renewals and missed doses (episodes 1.7.6 / 1.7.7, live in dev, DRAFT)

These rules came from fixing BUG-0352 (a double dose after a renewal), BUG-0356 (a missed dose vanished after 12 h), BUG-0360 (a renewal dropped missed doses), BUG-0361/0362 and BUG-0364.
They make the checks stricter and follow proposal §5.3 ("an empty slot stays until someone records it"). They are built and running in dev, but not approved.
Full detail: `harness/board/DEFERRED.md`, entries dated 2026-12-23. ADR 0018 has a DRAFT amendment for each.

| # | Rule as built | Alternative | Decision |
|---|---|---|---|
| R-1 | A renewed or changed order counts the doses of the order it replaced (one Given per dose time, minimum interval, as-needed interval and 24 h count). Followed back at most 10 renewals, and only to orders that ended in the last 72 h | – | |
| R-2 | Interval and 24 h count use the **new** order's frequency | Use the stricter of old and new | |
| R-3 | A one-time (STAT) dose already given cannot be given again on its revision. That needs a new order | Allow it on the revision | |
| R-4 | Doses on a voided earlier order still count | Ignore voided orders | |
| R-5 | Stop + order again of the same drug (orders not linked): **warning only** if the old order had a Given within 24 h | Hard stop inside the minimum interval | |
| R-6 | A missed dose stays in Overdue for `late_entry_max_hours` (24 h), then leaves the list. A later entry is refused anyway | Keep showing it as "Not recorded, ask the prescriber" | |
| R-7 | After a renewal, the old order's missed doses stay on the new order, marked "earlier order", and are stored on the old order | – | |
| R-8 | For such a dose, a late **Given** is accepted only if it was given before the renewal. Not given and Held can be recorded at any time | Allow "Given late" under the old dose | |
| R-9 | Scheduled → as-needed change: missed doses are **not** carried over | Warn "2 doses not recorded" on the renew review before Sign | |
| R-10 | Doses on a stopped order with no successor are not shown on Due (they stay in the chart history) | Show "given N min ago on a stopped order" on Due | |
| R-11 | The phone only warns ("Check other order"). The server's refusal is the stop | Ask for a confirm tap on the phone as well | |
| R-12 | (BUG-0361/0362) A missed dose carried from the earlier order is recorded with the **earlier order's dose**. After a change to as-needed, a late entry for an old scheduled dose is refused | Accept either dose | |
| R-13 | (BUG-0364) A dose time whose window is **still open** when the order is renewed or changed belongs to the **new** order and its dose (the active order governs). A dose already given on the old order still counts | Keep it on the old order and its dose | |
| R-14 | (BUG-0364) If the new order has its own dose time within half an interval, only that one is listed. The old time is not offered | List both, let the nurse choose | |
| R-15 | (BUG-0365 / SEC-1592) Only **Renew and Change dose** link an order to the one it replaces (order action REVISE / RENEW). A new order that points at an old one starts fresh; a same-drug dose within 24 h still gives the "Check other order" warning | Follow any link to an earlier order | |
| R-16 | (Question from VERIFY38, not yet a rule) When the frequency is changed **before** an open dose time, that dose drops off the list: it is neither carried as an "earlier order" dose nor taken over by the new order. After the dose time it is carried (R-13). Is dropping it intended? | Carry it as an earlier-order dose, or let the new order take it over | |

## 6. Sign-off

| File | Decision (approve / approve with changes / not yet) | Name and role | Date |
|---|---|---|---|
| `medication-administration.json` | | | |
| `consult-services.json` | | | |
| Renewal and missed-dose rules (section 5a, R-1..R-16) | | | |
