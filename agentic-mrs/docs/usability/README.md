# Usability test kit: Phase 1 exit

Status: **ready for the owner to pilot** (TASK-0053) · Written by: humanizer · Run by: a human

plan.md Phase 1 exit asks for a usability test with **at least 5 real clinicians** and a **SUS of 75 or more**.
This folder has everything needed to run that test once. Only synthetic patients are used.

| File | What it is |
|---|---|
| `test-plan.md` | Goals, who to recruit, consent script, phone and server setup, reset, moderator script, think-aloud, timing, pass rule |
| `tasks.md` | 8 task cards (T1–T8) with success rules, tap budgets and what to watch |
| `questionnaires.md` | SUS (10 items, standard wording) with scoring, and the SEQ asked after each task |
| `sus-sheet.csv` | Template: one row per participant, SUS answers 1–5 |
| `task-log.csv` | Template: one row per participant per task, budgets filled in |
| `sus_score.py` | Scores both sheets (Python 3, standard library only) |
| `findings-template.md` | How to write findings, Nielsen severity, and how each becomes a BUG file |

## Steps for the owner

1. **Recruit** 5 clinicians and 1 spare (at least 2 doctors and 2 nurses; India; daily phone users; not involved in
   the project). Book 60 minutes each, 20 minutes apart. Agree the thank-you gift.
2. **Prepare** the server and phone (`test-plan.md` § 4): `make up`, `make seed`, `make seed-scenarios`,
   `make seed-personas`, `make ai-up`. Turn on "Show taps" and screen recording on the phone.
3. **Dry run** the 8 tasks yourself (§ 4.4) and write the expected T1 medicines into `tasks.md`.
4. **Pilot** with one colleague. Fix unclear task cards. The pilot does not count.
5. **Run** the 5 sessions. Make a new "Test Usability-P<n>" patient before each one (§ 4.3, § 4.5).
6. **Fill in** copies of `sus-sheet.csv` and `task-log.csv` (taps from the recording). Put `doctor` or `nurse` in
   the `role` column. Keep the filled sheets with P-codes only.
7. **Score:**
   `python3 -I docs/usability/sus_score.py <your sus sheet> --tasks <your task log>`
   (`--selftest` checks the script itself.)
8. **Write findings** from `findings-template.md`, then one BUG file per finding rated 1–4.
9. **Decide** the Phase 1 SUS criterion (`test-plan.md` § 10) and record it in TASK-0053.

Store consent forms, recordings and any participant names **outside the repo**.

## Scoring

- SUS per person: odd items answer − 1, even items 5 − answer, sum × 2.5 → 0–100 (Brooke 1996).
- The script prints each person's score and grade, the mean, the 90 % confidence interval, and the verdict against
  75. It says "NOT DECIDED" until there are at least 5 forms that include both doctors and nurses.
- Task table: unaided success, mean taps vs budget, how many went over budget, median time, mean SEQ, how many SEQ ≤ 3,
  critical errors. Rows with a blank `result` are ignored, so you can score as you go.
- Built-in unit example: answers 4, 2, 4, 2, 4, 2, 4, 2, 4, 2 → 75.0 (grade B).

## References

- Brooke, J. (1996). SUS: a "quick and dirty" usability scale. In P. W. Jordan, B. Thomas, B. A. Weerdmeester &
  I. L. McClelland (Eds.), *Usability Evaluation in Industry* (pp. 189–194). Taylor & Francis.
- Brooke, J. (2013). SUS: a retrospective. *Journal of Usability Studies*, 8(2), 29–40.
- Sauro, J. (2011). *A Practical Guide to the System Usability Scale.* Measuring Usability LLC. (Average SUS 68.)
- Sauro, J., & Lewis, J. R. (2016). *Quantifying the User Experience* (2nd ed.). Morgan Kaufmann. (Curved grading
  scale; confidence intervals for small samples.)
- Lewis, J. R., & Sauro, J. (2009). The factor structure of the System Usability Scale. *HCI International 2009*,
  LNCS 5619, 94–103.
- Sauro, J., & Dumas, J. S. (2009). Comparison of three one-question, post-task usability questionnaires.
  *Proceedings of CHI 2009*, 1599–1608. (SEQ.)
- Sauro, J. (2012). 10 things to know about the Single Ease Question (SEQ). MeasuringU. (Average SEQ about 5.5.)
- Bangor, A., Kortum, P. T., & Miller, J. T. (2008). An empirical evaluation of the System Usability Scale.
  *International Journal of Human-Computer Interaction*, 24(6), 574–594. ("Awkward" for "cumbersome".)
- Finstad, K. (2006). The System Usability Scale and non-native English speakers. *Journal of Usability Studies*,
  1(4), 185–188.
- Nielsen, J., & Landauer, T. K. (1993). A mathematical model of the finding of usability problems.
  *Proceedings of INTERCHI '93*, 206–213.
- Nielsen, J. (2000). Why you only need to test with 5 users. Nielsen Norman Group.
- Nielsen, J. (1994). Severity ratings for usability problems. Nielsen Norman Group.
- Nielsen, J. (2012). Thinking aloud: the #1 usability tool. Nielsen Norman Group.
- ISO 9241-11:2018. Ergonomics of human-system interaction, Part 11: Usability: definitions and concepts.
- Indian Council of Medical Research (2017). *National Ethical Guidelines for Biomedical and Health Research
  Involving Human Participants.* (Only if results will be published.)
