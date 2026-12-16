# Usability findings: template and severity scale

Status: **ready for the owner to pilot** (TASK-0053)
Copy this file to `docs/usability/findings-<yyyy-mm-dd>.md` for each round. Fill it in on the day of each session
while memory is fresh. Use participant IDs (P1…P5) only. No names, no real patient details, no screenshots that
show anything but synthetic data.

---

## 1. Severity scale (Nielsen)

Two people rate each finding **on their own**, then agree or take the higher of the two (Nielsen: one rater is not
reliable). Think about three things: **how often** it happened (how many participants), **how bad** it was when it
happened, and **whether people can get past it** once they know.

| Nielsen | Meaning | Rule of thumb for this test | Repo BUG severity |
|---|---|---|---|
| **4** Catastrophe | Must fix before release. | A safety error reached the chart without anyone noticing; or most participants could not finish a core task. | **S1** blocks clinical work |
| **3** Major | Important, high priority. | Any critical error (even if caught); task failed or assisted for 2+ participants; SEQ ≤ 3 for 2+ participants. | **S2** |
| **2** Minor | Low priority. | Slowed people down or confused them, but they finished: over the tap budget for 2+ people, wrong turns, hesitation. | **S3** |
| **1** Cosmetic | Fix if there is time. | Wording, looks, one person mentioned it, no effect on the task. | **S4** cosmetic |
| **0** Not a problem | Not a usability problem. | Personal taste, or a request for a feature that is out of scope. | no BUG file (keep in the list) |

**Safety override.** A finding about allergies, critical results, the wrong patient, a wrong saved value or dose, or
an AI draft that people thought was saved, is **at least 3**, even if only one person hit it.

## 2. Round summary

| | |
|---|---|
| Round date(s) | |
| Moderator / note-taker | (roles only, for example "owner", "clinic lead") |
| Build | bundle time from the app's About screen, or the git commit |
| Device | phone model, screen width, Android version, browser |
| AI mode in T4 | "AI on…" / "Rules…" |
| Participants | P1 doctor · P2 nurse · … (role only) |
| SUS | mean, 90 % CI, grade, each person (paste the `sus_score.py` output) |
| Tasks | paste the task table from `sus_score.py` |
| Pass rule (`test-plan.md` § 10) | met / not met / owner to decide, and why |

## 3. Findings

One block per problem. Merge the same problem seen by several people into one block and list all of them.

```
### F<nn>: <short name of the problem, in plain words>
- Task(s): T<n>                     Participants: P1, P3 (2 of 5)
- Nielsen: <0-4>  (rater A: <n>, rater B: <n>)   Safety override: yes / no
- What happened: <what the participant did and saw, facts only>
- Quote: "<one sentence, no names>"
- Evidence: recording P1 at mm:ss, P3 at mm:ss (stored off the repo)
- Why we think it happened: <the design cause, if clear>
- Suggested fix: <optional; the owner agent decides>
- Screen / spec: docs/design/screens/<file>.md
- BUG file: BUG-<nnnn> (or "none: Nielsen 0")
```

Also list **what worked well** (things more than half the participants did smoothly). Keep these so a fix does not
break them.

## 4. Turning findings into BUG files

Every finding rated 1–4 becomes one `harness/board/BUG-<nnnn>.md`. Take the next free number
(`ls harness/board/BUG-*.md | tail -1`, plus one). Use the same shape as the ui-tester's BUG files:

```
# BUG-<nnnn>: <short name, plain words>

- **Severity:** S<1-4> (Nielsen <n>, usability test TASK-0053 F<nn>: <one line on impact for the clinician>)
- **Status:** open, <yyyy-mm-dd>, usability test
- **Found by:** usability test round <date>, participants P1, P3 (2 of 5), task T<n>
- **Device:** <phone, width, browser>. **Persona account:** persona-physician / persona-nurse.
- **Patient:** Test Usability-P<n> / Test Scenario-CritK (synthetic).
- **Evidence:** recording timestamps (stored off the repo); no screenshots with anything but synthetic data.
- **Suspected owner:** humanizer (screen) / <other agent>

## Steps
1. ...

## Expected
<what the participant expected, and what the spec or tap budget says>

## Actual
<what happened; taps vs budget; time; SEQ>
```

Rules:
- The author of a fix never verifies it. ui-tester verifies, then closes the BUG.
- A finding that needs a clinical, role, billing or security decision goes to the owner, not straight to a fix
  (CLAUDE.md "Human approval required for"). Write "Needs owner: <why>" in the BUG file.
- A finding about a tap budget that is right in the design but wrong in practice (people need the extra tap) goes to
  the humanizer as a budget change in `docs/journeys/tap-budgets.md`, not as a code bug.
- After fixes, re-test with **new** participants (3 are enough to confirm a fix), and repeat SUS only when the owner
  wants a new score.
