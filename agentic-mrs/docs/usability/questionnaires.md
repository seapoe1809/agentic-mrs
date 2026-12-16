# Questionnaires: SUS and SEQ

Status: **ready for the owner to pilot** (TASK-0053)

The SUS wording below is the standard wording (Brooke 1996). **Do not change the words or the order**, or the score
can no longer be compared with published benchmarks. The two notes under the form are the only help we give.

---

## 1. System Usability Scale (SUS), end of session, on paper

Print this section on one page. Participant ID: ______  Date: ______

"The system" means the phone app you just used. Tick one box per line. Answer quickly. Please answer every line.

| # | Statement | Strongly disagree 1 | 2 | 3 | 4 | Strongly agree 5 |
|---|---|---|---|---|---|---|
| 1 | I think that I would like to use this system frequently. | ☐ | ☐ | ☐ | ☐ | ☐ |
| 2 | I found the system unnecessarily complex. | ☐ | ☐ | ☐ | ☐ | ☐ |
| 3 | I thought the system was easy to use. | ☐ | ☐ | ☐ | ☐ | ☐ |
| 4 | I think that I would need the support of a technical person to be able to use this system. | ☐ | ☐ | ☐ | ☐ | ☐ |
| 5 | I found the various functions in this system were well integrated. | ☐ | ☐ | ☐ | ☐ | ☐ |
| 6 | I thought there was too much inconsistency in this system. | ☐ | ☐ | ☐ | ☐ | ☐ |
| 7 | I would imagine that most people would learn to use this system very quickly. | ☐ | ☐ | ☐ | ☐ | ☐ |
| 8 | I found the system very cumbersome to use. | ☐ | ☐ | ☐ | ☐ | ☐ |
| 9 | I felt very confident using the system. | ☐ | ☐ | ☐ | ☐ | ☐ |
| 10 | I needed to learn a lot of things before I could get going with this system. | ☐ | ☐ | ☐ | ☐ | ☐ |

Notes printed under the form:
- *Cumbersome* (line 8) means awkward or clumsy to use.
- If you are not sure about a line, tick the middle box (3).

Why these two notes: non-native English speakers often misread "cumbersome" (Finstad 2006); Bangor, Kortum & Miller
(2008) used "awkward" with no change in scores. Brooke (1996) says an item a person cannot answer is scored as the
middle point.

### 1.1 Scoring (Brooke 1996)

1. Each answer is 1–5.
2. Odd items (1, 3, 5, 7, 9): item score = answer − 1.
3. Even items (2, 4, 6, 8, 10): item score = 5 − answer.
4. Add the ten item scores (0–40) and multiply by **2.5**. The SUS score is **0–100**. It is not a percentage.
5. A blank item is scored as 3 (middle). Write down that it was blank. If 3 or more items are blank, do not use that
   form; write the reason in `notes`.

Example: answers 4, 2, 4, 2, 4, 2, 4, 2, 4, 2 → odd items 3 × 5 = 15, even items 3 × 5 = 15, total 30 × 2.5 = **75**.

### 1.2 Reading the result

- Report the **mean** over participants, each person's score, and the **90 % confidence interval** (t distribution,
  n − 1 degrees of freedom). `sus_score.py` does all three.
- Benchmarks (Sauro 2011; Sauro & Lewis 2016, curved grading scale from ~500 studies): average SUS is **68**.
  A+ 84.1–100 · A 80.8–84.0 · A− 78.9–80.7 · B+ 77.2–78.8 · B 74.1–77.1 · B− 72.6–74.0 · C+ 71.1–72.5 ·
  C 65.0–71.0 · C− 62.7–64.9 · D 51.7–62.6 · F 0–51.6.
- Our target, **75**, is grade B: clearly above average, not yet excellent.
- Do not report single items as scores. Items 4 and 10 together are sometimes read as "learnability" (Lewis & Sauro
  2009); use them only as a hint for the findings.

---

## 2. Single Ease Question (SEQ), after every task, asked out loud

The moderator asks, and shows a card with the scale:

> **Overall, how difficult or easy was the task to complete?**
>
> 1 Very difficult · 2 · 3 · 4 · 5 · 6 · 7 Very easy

Write the number in `task-log.csv`, column `seq`. Ask it even if the task failed. If the participant gives 1–4,
ask once: "What made it hard?" and write the answer in `quote`.

Reading the result (Sauro & Dumas 2009; Sauro 2012): the average SEQ across many tasks is about **5.5**. A task
with a mean below 5 for our participants, or where 2 or more people answered 1–3, goes on the findings list even if
everyone finished it.
