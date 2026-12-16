# Usability test plan: Phase 1 exit (SUS, 5 clinicians)

Status: **ready for the owner to pilot** (TASK-0053) · Written by: humanizer · Run by: a human moderator
Kit index and references: `README.md` in this folder. Tasks: `tasks.md`. Forms: `questionnaires.md`.

---

## 1. Goals

The plan's Phase 1 exit says: *usability test with ≥ 5 real clinicians (SUS ≥ 75)*. This test answers three questions:

1. **Can clinicians do a normal outpatient visit on the phone without help?** We measure task success, taps against the
   budget, time and errors (ISO 9241-11: effectiveness, efficiency, satisfaction).
2. **Do they find it easy?** We measure SUS once at the end (target: mean ≥ 75) and SEQ after every task.
3. **Where does it go wrong?** We collect problems, rate them on Nielsen's severity scale and turn them into BUG files.

Safety comes first in the analysis. A participant who misses an allergy, saves a wrong value without noticing, or
thinks an assistant draft was saved when it was not, is a serious finding even if they say the app was easy.

Out of scope: billing and payment (BUG-0080 is still with the owner), registration, the lab tech screens, desktop.

## 2. Participants

| | |
|---|---|
| How many | **5 clinicians**, plus 1 spare in case someone does not come. Five people find most of the problems in one round (Nielsen & Landauer 1993). One extra pilot session with a colleague does not count. |
| Roles | At least **2 doctors and 2 nurses**; the fifth can be either. |
| Setting | India-first: working now in an outpatient clinic, OPD or small hospital in India. Mix of public and private if possible. |
| Phone use | Uses an Android (or iPhone) smartphone every day for messages, UPI or similar. |
| Language | Reads English UI text. They may think aloud in any language; the note-taker writes notes in English. |
| Not eligible | Anyone who built, reviewed or demoed AgenticMRS; anyone who has seen this kit. |
| Good to have | A mix of ages and of experience with other EMRs (some with none). |
| Thanks | A thank-you payment or gift at the local rate. The owner decides the amount. |

Record for each person only: participant ID (P1…P5), role, years in practice (band), EMR used before (yes/no, which),
phone they use daily. **No names in any file in the repo.** Signed consent forms stay on paper or in the owner's
private storage.

## 3. People running each session

- **Moderator:** reads the script, gives the task cards, keeps time, does not help unless the participant is stuck
  (see "When to help").
- **Note-taker:** fills the observation fields in `task-log.csv` and writes quotes. If you only have one person, rely on
  the screen recording and fill the sheet afterwards.

## 4. Setup

### 4.1 Device
- One Android phone, screen 360–412 px wide (for example a mid-range phone from the last 3 years), Chrome, text size
  default, battery > 50 %, Do Not Disturb on, auto-rotate off.
- Same Wi-Fi as the test server. Open `http://<server-ip>/openmrs/spa` (or the HTTP/2 address if it is set up) and
  add it to the home screen, so it opens full screen.
- **Screen recording with touches shown.** Android: Settings → Developer options → "Show taps" on, then the built-in
  screen recorder with microphone. This is how you count taps afterwards. If your phone cannot record, count taps live.
- Optional: a second camera on the hands (not the face) to see one-handed use.

### 4.2 Server and accounts
1. `make up`, then `make seed` (Synthea patients + synthetic clinic day), `make seed-scenarios`, `make seed-personas`.
2. `make ai-up` and `make ai-status` for task T4 (assistant). If the AI is not running, the assistant uses its rules and
   T4 still works; write down which mode it showed ("AI on…" or "Rules…").
3. Accounts: doctors use **`persona-physician`**, nurses use **`persona-nurse`** (synthetic test users on existing
   roles; passwords in the untracked `tests/e2e/.personas.local`). The moderator signs in before the participant
   arrives. Sign-in is not a task.

### 4.3 Patients: synthetic only
Every patient in this test is **made up**. They come from Synthea or from our seed scripts. No real patient is used.

| Used in | Patient | What is there (from `docker/seed/seed_scenarios.py`) |
|---|---|---|
| T1 (read only) | **Test Scenario-CritK** (M 66) | Allergy: Penicillins (hives, moderate). Critical potassium 7.2 today, not acknowledged. |
| T2–T8 (writes) | **Test Usability-P1** … **-P5**, one per participant | A fresh patient the moderator makes before the session, with an open visit. No vitals, no notes, no orders. |

Make the participant's patient before each session (about 2 minutes, on the phone, signed in as `persona-frontdesk`):
Patients → search "Test Usability-P<n>" (to check it does not exist) → Register new patient → given name "Test",
family name "Usability-P<n>", sex F, estimated age 45 (phone, if asked: 555-0199) → Save → Start visit → confirm.
Then sign out and sign in as the participant's account.

### 4.4 Dry run (the day before, 20 minutes)
Do all 8 tasks yourself on "Test Usability-P0", once as `persona-physician` and once as `persona-nurse`.
- Write the **active medicines shown for Test Scenario-CritK** into the T1 answer box in `tasks.md` (§ T1, "Expected").
- If a task does not work with the nurse account (for example, signing an order), mark it "doctor only" for this round.
  T6 (orders) is planned as doctor only.
- Check the time of each task. If any takes you over half its time cap, tell the humanizer before testing.

### 4.5 Reset between sessions (10 minutes)
No database reset is needed, because each participant writes to their own new patient.
1. `make seed-refresh`: gives Test Scenario-CritK a new unacknowledged critical result if the last participant
   acknowledged it. It only adds data; it never deletes.
2. Sign out. Clear the assistant conversation (close the sheet). Close all Chrome tabs except the app.
3. Make the next patient "Test Usability-P<n+1>" (§ 4.3).
4. Save the screen recording under the participant ID, in the owner's private storage, **not in the repo**.
5. Sign in as the next participant's account and leave the phone on the **Today** screen.

## 5. Timing (60 minutes per session)

| Min | Part |
|---|---|
| 0–5 | Welcome, consent (§ 6), background questions |
| 5–8 | Think-aloud practice (§ 8) |
| 8–43 | Tasks T1–T8, SEQ after each (≈ 35 min) |
| 43–50 | SUS (paper) |
| 50–58 | Debrief questions (§ 7, end) |
| 58–60 | Thanks, payment |

Leave 20 minutes between sessions for reset and notes. Plan at most 4 sessions a day.

Time cap per task: 4 minutes (T6 orders: 6 minutes). At the cap, the moderator says "Thank you, let's move on", marks
the task "not completed" and, if the next task needs it, finishes the step for them.

## 6. Consent script (read out loud)

> Thank you for coming. I am [name]. We are testing a phone app for clinics. **We are testing the app, not you.**
> If something is hard, that is the app's fault, and it helps us to see it.
>
> **All the patients in this app are made up.** They were created by a computer program. None of them is a real
> person. Please do not type the name, phone number or any detail of a real patient, a colleague or yourself
> into the app. If you talk about a real patient while you think aloud, please leave out their name. We will
> remove any such detail from our notes.
>
> The test takes about one hour. I will give you eight short tasks. After each one I ask one question. At the end
> there is a short form.
>
> With your permission, we record the **phone screen and your voice**. We do not film your face. Only the
> product team sees the recording. We use it to fix the app. Your name is not written in our notes; we use a
> code like "P3". You can ask us to delete your recording later.
>
> You can stop at any time, or skip any task, without giving a reason. You will still get the thank-you gift.
>
> Do you have questions? Are you happy to go on, and are you happy for us to record the screen and your voice?

Tick on the paper consent form: (a) agrees to take part, (b) agrees to screen + voice recording. If (b) is "no", run
the session without recording and count taps live. Keep the signed form off the repo.

If the owner later wants to **publish** results (for example in a paper), ask an institutional ethics committee first
(ICMR National Ethical Guidelines, 2017). For internal product testing with staff and no patient data, this consent
is enough.

## 7. Moderator script

**Background (2 min).** "What is your role? How many years? Which EMR or hospital system do you use now, if any? Which
phone do you use every day?" Write the answers in the participant row of `task-log.csv` (bands, no names).

**Before the tasks.** "Here is the phone. Hold it the way you would on a ward round or in OPD. I will hand you a card
for each task. Read it, say 'start', and say 'done' when you think you have finished. I can't help with the app
itself, because I want to see where it is unclear. If you are stuck for a long time, I will move us on."

**During a task.**
- Hand over the task card (`tasks.md`, "Card" text, printed one per page). Start the timer on "start".
- Stay quiet. If they go silent for more than ~10 seconds: "What are you looking at now?" or "What are you thinking?"
- Neutral answers only: "What would you do if I were not here?", "What do you expect to happen?" Never "Tap the
  button at the bottom". Never say "right" or "wrong".
- Stop the timer on "done" or when the success end state is on screen, whichever is first.

**When to help** (and mark the task "assisted"):
- They have been stuck for 2 minutes with no progress, or
- they are about to leave the app (for example open a browser tab), or
- they are upset.
Give the smallest hint first ("Look at the bottom of the screen"), then a bigger one.

**After each task.** Ask the SEQ out loud (`questionnaires.md` § 2) and write the number (1–7). Then: "Was anything
unexpected?" (one sentence is enough).

**After all tasks.** Hand over the SUS form on paper. Say: "'The system' means the phone app you just used. Answer
quickly; your first feeling is what we want. Please answer every line." Do not explain items except as written on
the form.

**Debrief (8 min).**
1. "What was the easiest part? What was the hardest?"
2. "Was there any moment when you were not sure if something had been saved?"
3. "In task 4 (assistant), when did you think the vitals were saved?" (checks the confirm step)
4. "Did you see the allergy and the critical result in task 1 straight away? Where?"
5. "Would you use this on a real shift? What would stop you?"
6. "Anything you would change first?"

## 8. Think-aloud instructions (read out loud)

> While you work, please **say what you are thinking**: what you are looking for, what you expect, what surprises
> you. It may feel strange at first. Let's practise: please tell me, out loud, how many windows there are in your
> home. Just talk me through how you count them.

(Practice task from Nielsen's think-aloud guidance. If they stay quiet during the tasks, prompt as in § 7.)

Thinking aloud slows people down a little, so task times in this test are for comparing tasks and rounds, not for
setting speed targets.

## 9. What we collect

| What | Where | When |
|---|---|---|
| Success (unaided / assisted / not completed), taps, time, errors, one hand or two, notes | `task-log.csv` | During task; taps checked from the recording |
| SEQ (1–7) | `task-log.csv`, column `seq` | After each task |
| SUS (10 items) | paper, then `sus-sheet.csv` | End of session |
| Problems | `findings-template.md` copy | Same day as the session |

Score with `python3 -I docs/usability/sus_score.py docs/usability/sus-sheet.csv --tasks docs/usability/task-log.csv`
(copies of the templates, filled in). See `README.md` § "Scoring".

## 10. Pass rule (owner decides)

- **Met** when the mean SUS of at least 5 clinicians (both doctors and nurses) is **≥ 75**, and no finding is rated
  Nielsen 4 (catastrophe) or is a safety error that reached the chart unseen.
- Always report next to the mean: each person's score, the 90 % confidence interval, and the Sauro-Lewis grade.
  With 5 people the interval is wide (often ± 10 points). **Open question for the owner:** must the lower end of the
  interval also be ≥ 75? The kit does not decide this.
- A mean of 68 is the average across many products (Sauro 2011). 75 is above average (grade B on the Sauro-Lewis
  curved scale).
