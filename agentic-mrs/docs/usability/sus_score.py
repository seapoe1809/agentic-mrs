#!/usr/bin/env python3
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""Score the Phase 1 usability test (TASK-0053). Python 3 standard library only.

  python3 -I docs/usability/sus_score.py SUS_CSV [--tasks TASK_LOG_CSV] [--target 75]
  python3 -I docs/usability/sus_score.py --selftest

SUS_CSV   columns participant_id, role, q1..q10 (others ignored); rows with all ten answers blank are skipped.
TASK_LOG  columns participant_id, task, result (unaided|assisted|failed|skipped), taps, budget, time_s, seq,
          critical_error; rows with a blank result are skipped.

SUS scoring (Brooke 1996): odd items answer-1, even items 5-answer, sum x 2.5 (0-100). A blank item counts as 3 and
is reported; 3 or more blanks -> the form is rejected. Grade: Sauro & Lewis (2016) curved grading scale.

Unit example (also run by --selftest):
>>> sus([4, 2, 4, 2, 4, 2, 4, 2, 4, 2])
75.0
>>> sus([5, 1, 5, 1, 5, 1, 5, 1, 5, 1]), sus([1, 5, 1, 5, 1, 5, 1, 5, 1, 5]), sus([3] * 10)
(100.0, 0.0, 50.0)
>>> grade(75.0), grade(68.0), grade(84.1)
('B', 'C', 'A+')
>>> m, lo, hi = mean_ci([70.0, 72.5, 75.0, 80.0, 85.0]); round(m, 1), round(lo, 1), round(hi, 1)
(76.5, 70.8, 82.2)
"""
import csv
import math
import statistics
import sys

# Two-sided 90 % t critical values (t 0.95) by degrees of freedom; 1.645 beyond 30.
T90 = {1: 6.314, 2: 2.920, 3: 2.353, 4: 2.132, 5: 2.015, 6: 1.943, 7: 1.895, 8: 1.860, 9: 1.833, 10: 1.812,
       11: 1.796, 12: 1.782, 13: 1.771, 14: 1.761, 15: 1.753, 16: 1.746, 17: 1.740, 18: 1.734, 19: 1.729,
       20: 1.725, 21: 1.721, 22: 1.717, 23: 1.714, 24: 1.711, 25: 1.708, 26: 1.706, 27: 1.703, 28: 1.701,
       29: 1.699, 30: 1.697}

# Sauro & Lewis (2016) curved grading scale: lower bound of each grade.
GRADES = [(84.1, "A+"), (80.8, "A"), (78.9, "A-"), (77.2, "B+"), (74.1, "B"), (72.6, "B-"), (71.1, "C+"),
          (65.0, "C"), (62.7, "C-"), (51.7, "D"), (0.0, "F")]


def sus(answers):
    """SUS score 0-100 from ten answers 1-5 (Brooke 1996)."""
    if len(answers) != 10 or any(a not in (1, 2, 3, 4, 5) for a in answers):
        raise ValueError("SUS needs ten answers, each 1-5")
    total = sum((a - 1) if i % 2 == 0 else (5 - a) for i, a in enumerate(answers))  # i 0 = item 1 (odd)
    return total * 2.5


def grade(score):
    return next(g for lo, g in GRADES if score >= lo)


def mean_ci(values):
    """Mean and two-sided 90 % t confidence interval (Sauro & Lewis 2016)."""
    m = statistics.mean(values)
    if len(values) < 2:
        return m, float("nan"), float("nan")
    half = T90.get(len(values) - 1, 1.645) * statistics.stdev(values) / math.sqrt(len(values))
    return m, max(0.0, m - half), min(100.0, m + half)


def read_sus(path):
    out, problems = [], []
    with open(path, newline="", encoding="utf-8") as f:
        for row in csv.DictReader(f):
            pid = (row.get("participant_id") or "").strip()
            raw = [(row.get(f"q{i}") or "").strip() for i in range(1, 11)]
            if not any(raw):
                continue
            blanks = [i + 1 for i, v in enumerate(raw) if not v]
            if len(blanks) >= 3:
                problems.append(f"{pid}: {len(blanks)} blank items, form not used")
                continue
            try:
                answers = [int(v) if v else 3 for v in raw]
                score = sus(answers)
            except ValueError:
                problems.append(f"{pid}: answers must be whole numbers 1-5, got {raw}")
                continue
            if blanks:
                problems.append(f"{pid}: blank item(s) {blanks} scored as 3")
            out.append({"pid": pid, "role": (row.get("role") or "").strip().lower(), "score": score})
    return out, problems


def report_sus(rows, problems, target):
    print("SUS (Brooke 1996), one score per participant")
    for r in rows:
        print(f"  {r['pid']:<6} {r['role'] or '?':<8} {r['score']:5.1f}  {grade(r['score'])}")
    for p in problems:
        print(f"  note: {p}")
    if not rows:
        print("  no completed forms")
        return
    m, lo, hi = mean_ci([r["score"] for r in rows])
    roles = sorted({r["role"] for r in rows if r["role"]})
    print(f"  n = {len(rows)}  mean = {m:.1f} ({grade(m)})  90 % CI {lo:.1f} to {hi:.1f}  roles: {', '.join(roles) or '?'}")
    enough = len(rows) >= 5 and any("doc" in x for x in roles) and any("nurs" in x for x in roles)
    if not enough:
        print(f"  target mean >= {target:g}: NOT DECIDED (needs >= 5 participants, doctors and nurses)")
        return
    print(f"  target mean >= {target:g}: {'MET' if m >= target else 'NOT MET'}"
          f"{'' if lo >= target else '  (lower CI bound below target: owner decides if that matters)'}")


def num(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def report_tasks(path):
    tasks = {}
    with open(path, newline="", encoding="utf-8") as f:
        for row in csv.DictReader(f):
            res = (row.get("result") or "").strip().lower()
            if not res:
                continue
            tasks.setdefault(row["task"].strip(), []).append((res, row))
    print("\nTasks (success = unaided only)")
    print(f"  {'task':<5} {'n':>2} {'unaided':>8} {'taps mean':>9} {'budget':>6} {'over':>4} {'time med s':>10} "
          f"{'SEQ mean':>8} {'SEQ<=3':>6} {'crit err':>8}")
    for t in sorted(tasks, key=lambda x: (len(x), x)):
        done = [(res, r) for res, r in tasks[t] if res != "skipped"]
        if not done:
            continue
        unaided = sum(res == "unaided" for res, _ in done)
        taps = [num(r.get("taps")) for _, r in done if num(r.get("taps")) is not None]
        budgets = [num(r.get("budget")) for _, r in done if num(r.get("budget")) is not None]
        over = sum(1 for _, r in done if num(r.get("taps")) is not None and num(r.get("budget")) is not None
                   and num(r["taps"]) > num(r["budget"]))
        times = [num(r.get("time_s")) for _, r in done if num(r.get("time_s")) is not None]
        seqs = [num(r.get("seq")) for _, r in done if num(r.get("seq")) is not None]
        crit = sum((r.get("critical_error") or "").strip().lower().startswith("yes") for _, r in done)
        fmt = lambda xs, f: f(xs) if xs else float("nan")  # noqa: E731
        print(f"  {t:<5} {len(done):>2} {unaided:>4}/{len(done):<3} {fmt(taps, statistics.mean):>9.1f} "
              f"{fmt(budgets, max):>6.0f} {over:>4} {fmt(times, statistics.median):>10.0f} "
              f"{fmt(seqs, statistics.mean):>8.1f} {sum(s <= 3 for s in seqs):>6} {crit:>8}")
    print("  Flag for findings: SEQ mean < 5, SEQ<=3 for 2+ people, over budget for 2+ people, any critical error.")


def selftest():
    import doctest
    import os
    import tempfile
    failed, _ = doctest.testmod(verbose=False)
    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, "sus.csv")
        with open(p, "w", newline="", encoding="utf-8") as f:
            w = csv.writer(f)
            w.writerow(["participant_id", "role"] + [f"q{i}" for i in range(1, 11)])
            w.writerow(["P1", "doctor", 4, 2, 4, 2, 4, 2, 4, 2, 4, 2])
            w.writerow(["P2", "nurse", 5, 1, 5, 2, "", 1, 5, 1, 4, 2])   # one blank -> 3
            w.writerow(["P3", "doctor", "", "", "", "", "", "", "", "", "", ""])  # not filled in yet -> skipped
            w.writerow(["P4", "nurse", 9, 1, 5, 1, 5, 1, 5, 1, 5, 1])    # out of range -> rejected
        rows, problems = read_sus(p)
        ok = ([r["score"] for r in rows] == [75.0, 87.5] and len(problems) == 2)
    print("selftest:", "ok" if failed == 0 and ok else "FAIL")
    return 0 if failed == 0 and ok else 1


def main(argv):
    if "--selftest" in argv:
        return selftest()
    args = [a for a in argv if not a.startswith("--")]
    target = 75.0
    if "--target" in argv:
        target = float(argv[argv.index("--target") + 1])
        args.remove(argv[argv.index("--target") + 1])
    tasks = None
    if "--tasks" in argv:
        tasks = argv[argv.index("--tasks") + 1]
        args.remove(tasks)
    if len(args) != 1:
        print(__doc__.split("\n\n")[1])
        return 2
    rows, problems = read_sus(args[0])
    report_sus(rows, problems, target)
    if tasks:
        report_tasks(tasks)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
