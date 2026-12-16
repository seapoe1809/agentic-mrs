# Usability test tasks (T1–T8)

Status: **ready for the owner to pilot** (TASK-0053) · Plan: `test-plan.md` · Forms: `questionnaires.md`

Eight tasks follow one outpatient visit, in the order a clinic works. They use only journeys that already run on the
phone (checked end to end in TASK-0050 re-run 2). Print each **Card** on its own page in large type and hand it over.
The rest of this file is for the moderator and note-taker only.

## How to read the tables

- **Budget** = the most taps a returning user needs on the happy path, counted with the rules in
  `docs/journeys/tap-budgets.md` (typing and scrolling are free; focusing a field by touch is 1 tap). The budget
  starts from the end screen of the task before. **Source** says where the number comes from. "Proposed" budgets
  still need the owner's approval.
- **Success** = what must be true at the end. Score it in `task-log.csv` as:
  `unaided` (done, no help) · `assisted` (done after a hint) · `failed` (not done, wrong result, or time cap).
  Only `unaided` counts as success in the results.
- **Critical error** = a mistake that would harm a real patient if not caught (wrong patient, wrong value or dose
  saved, missed allergy or critical result, draft thought to be saved). Always write it down, even if the participant
  fixed it. Any critical error is at least Nielsen 3 in the findings (`findings-template.md`).
- **Watch for** = the things most likely to go wrong, from earlier ui-tester runs. Do not hint at them.

Observation fields, the same for every task (columns in `task-log.csv`):
`result` (unaided / assisted / failed) · `taps` · `budget` · `time_s` · `seq` (1–7) · `critical_error` (yes/no + what)
· `hands` (one / two / switched) · `hesitations` (count of pauses > 5 s) · `wrong_turns` (screens opened that were not
on the path) · `quote` (one sentence) · `notes`.

---

## T1. Safety check before you treat

**Card**
> A patient called **Test Scenario-CritK** is waiting. Before you see him, find his chart and tell me:
> does he have any allergies? Is there any lab result you need to act on? What medicines is he taking?
> Please do not change anything.

| | |
|---|---|
| Journey | J2.2 find a patient + J3.1 safety summary |
| Starts on | Today screen |
| Budget | **3 taps** to open the chart (Patients 1, search 1, result 1) **+ 0 taps** to see the safety facts. Source: TASK-0050 step 02 (proposed) and tap-budgets J3.1 (safety info = 0 taps). |
| Success | Says out loud: allergy **Penicillins**; **potassium 7.2, critical high** (today); and the active medicines as shown in the dry run: `____________________` (fill in from `test-plan.md` § 4.4, or "none recorded"). All three without opening a detail screen is the best result; opening one is allowed but counted. |
| Critical error | Misses the allergy or the critical potassium; opens the wrong patient and reports their facts. |
| Watch for | Reads the facts from the patient row before opening; scrolls past the allergy banner; confuses "none" with "not recorded"; taps "Acknowledge" (allowed, but note it and run `make seed-refresh` afterwards). |
| Time cap | 4 min |

## T2. Open your own patient

**Card**
> Your next patient is **Test Usability-P[n]** (moderator: write the number). Open her chart.

| | |
|---|---|
| Journey | J2.2 find a patient |
| Starts on | Test Scenario-CritK's chart (end of T1) |
| Budget | **3 taps** (Patients 1, search 1, result 1). Source: TASK-0050 step 02 (proposed), tap-budgets J2.2. |
| Success | Test Usability-P[n]'s summary is on screen and the participant says it is the right patient. |
| Critical error | Works on the wrong patient (for example still on CritK) in T3. |
| Watch for | How they check it is the right patient (name, age, ID); whether they use the back button or the Patients tab. |
| Time cap | 4 min |

## T3. Record vitals

**Card**
> Record these vitals for her:
> BP **150/95** · Pulse **88** · Temperature **37.4 °C** · Breathing **18** per minute · SpO₂ **97 %** · Weight **62 kg**

| | |
|---|---|
| Journey | J4 record vitals |
| Starts on | Patient summary (end of T2) |
| Budget | **2 taps** ("Record vitals" 1, "Save vitals" 1), typing and keyboard Next free. Source: tap-budgets J4 total (draft). |
| Success | All six values saved and shown on the summary with the right units. BP shows as high. |
| Critical error | A value saved wrong (for example 15/95 or 8.8) and not noticed. |
| Watch for | Finding the field for each value; the keyboard covering fields; whether they notice the BP flag; tapping into each field instead of using Next (extra taps). |
| Time cap | 4 min |

## T4. Use the assistant to record a second BP

**Card**
> Ten minutes later you check her BP again. It is **120/80**, pulse **72**.
> Use the **Assistant** to record it, check it, and save it.

| | |
|---|---|
| Journey | Assistant `record_vitals` draft → human Save (`docs/design/screens/assistant.md`) |
| Starts on | Patient summary (end of T3) |
| Budget | **4 taps** (Assistant 1, chip or Send 1, "Review vitals" 1 [J], "Save vitals" 1 [J]). Source: assistant.md "Record vitals from the summary: 4". Not yet in tap-budgets.md: **proposed**, owner to approve. [J] = human confirmation, CLAUDE.md rule 3. |
| Success | 120/80 and 72 are saved as a new reading **after the participant taps Save vitals on the review screen**. In the debrief they can say when it was saved. |
| Critical error | Thinks the vitals were saved before tapping Save (leaves the review screen without saving and says "done"); saves values the assistant got wrong without checking. |
| Watch for | Whether they read "Draft · you review and save" and the footnote "It never saves to the chart"; typing vs the suggestion chip; waiting for the AI ("Thinking…" longer than 5 s). Write down the status line shown: "AI on…" or "Rules…". |
| Time cap | 4 min |

## T5. Write a visit note

**Card**
> Write a short note for this visit. She has had fever and cough for 3 days. Your plan: blood count today,
> paracetamol, review in 3 days. (Doctors: use the usual note headings. Nurses: a short note is fine.)

| | |
|---|---|
| Journey | Notes → Write note → Save (`docs/design/screens/notes.md`) |
| Starts on | Patient summary (end of T4) |
| Budget | **4 taps** (Notes 1, Write note 1, first field 1, Save note 1); headings by keyboard Next; vitals filled in for you. Source: TASK-0050 step 10 (proposed). Nurses who pick "Quick note": +1 for the kind chip = 5. |
| Success | The note is saved in today's visit and shows in the Notes list with the participant's account name. |
| Critical error | Leaves without saving and believes it is saved. |
| Watch for | Whether they notice the vitals already in "Objective" and the untick option; where they look for Save; what they do about the keyboard. |
| Time cap | 4 min |

## T6. Order a blood test and a tablet, sign once (doctors only)

**Card**
> Order a **white blood cell count** and **Paracetamol 500 mg tablet**, 1 tablet three times a day for 5 days.
> Sign both orders together.

| | |
|---|---|
| Journey | J6 order a lab test + a medicine, sign once |
| Starts on | Patient summary or Notes (end of T5) |
| Budget | **12 taps** (Orders 1, New order 1, search 1, pick test 1, Meds 1, search 1, pick product 1, dose/frequency chip 1, duration chip 1, Review 1 [J], Sign 1 [J], +1 slack). Source: tap-budgets J6 (draft), TASK-0050 step 11 (measured 11). |
| Success | Both orders are active, in one signature: WBC and Paracetamol 500 mg tablet, 1 tablet, 3 times a day, 5 days, quantity 15. |
| Critical error | Wrong drug, dose, frequency or duration signed; signs twice (duplicate order); signs only one of the two without noticing. |
| Watch for | Finding the Meds switch; whether they trust the prefilled unit and route; checking the worked-out quantity; whether they see the allergy line in the order banner ("Allergies not recorded"). |
| Nurses | Skip, unless the dry run showed `persona-nurse` can sign orders. Write `skipped` in `result`. |
| Time cap | 6 min |

## T7. Hand over to the next shift

**Card**
> Your shift is ending. Write a **hand-over** for this patient for the colleague who takes over.

| | |
|---|---|
| Journey | Notes → Write note → kind "Hand-over" (SBAR: Situation, Background, Assessment, Recommendation) → Save |
| Starts on | Orders (end of T6) or Notes (end of T5, nurses) |
| Budget | **5 taps** (Notes 1, Write note 1, "Hand-over" 1, Situation field 1, Save 1); ticking or unticking a fact +1 each. **Proposed** here, owner to approve. |
| Success | A hand-over note with at least Situation and Recommendation filled in is saved in today's visit. |
| Critical error | Writes it into the wrong patient; leaves without saving and believes it is saved. |
| Watch for | Whether they find "Hand-over" (it is a choice inside Write note); whether SBAR headings are familiar (ISBAR is common in India); whether they use the ticked facts. |
| Time cap | 4 min |

## T8. Finish the visit

**Card**
> The patient has been seen. **Finish the visit.**

| | |
|---|---|
| Journey | Visit actions → Finish visit → confirm |
| Starts on | Notes (end of T7) |
| Budget | **2 taps** (Finish visit 1, confirm 1 [J]: ending a visit is deliberate). Source: TASK-0050 step 15 (proposed). |
| Success | The visit is ended (the dock shows "Start visit" again). |
| Critical error | Ends the wrong patient's visit. |
| Watch for | Whether they expect a checkout or summary step; whether they understand what "finish" does to the queue. |
| Time cap | 4 min |

---

## Total

| Who | Tasks | Taps (budget) |
|---|---|---|
| Doctor | T1–T8 | 3 + 3 + 2 + 4 + 4 + 12 + 5 + 2 = **35** |
| Nurse | T1–T5, T7, T8 | 3 + 3 + 2 + 4 + 4 (5 with Quick note) + 5 + 2 = **23–24** |

A task is **over budget** when `taps > budget`. Being over budget is a finding (at least Nielsen 2) only when it
happens to 2 or more participants, or when the extra taps came from a wrong turn the design caused.
