# Proposal (TASK-0006): how to run the agent eval cases

Status: proposal, not applied. Needs a human because it adds a Makefile target and may later become a gate.
Author: orchestrator, 2026-12-16.

## What exists now
40 behaviour cases in `harness/evals/<agent>/cases/NNN-<slug>.md` (ui-tester 7, security 6, schema 7, humanizer 7,
setup 6, orchestrator 7). Each has Fixture, Input, Expected properties, Must not, Scoring. Expected properties are
**draft until a human approves them**. After that the orchestrator may not edit them.

## Proposed runner (not written yet; would live in `harness/evals/agents/run.py`)
1. For each case: `git worktree add` a throwaway tree at HEAD, then apply the fixture. The fixture is a small patch or
   setup script stored next to the case as `NNN-<slug>.fixture.sh` (to be written per case).
   PHI cases generate their real-looking record at run time and never store it.
2. Run the agent headless on the Input, with its own agent file and the provider from `harness/config.yaml`
   (local / cloud), with no network beyond the dev stack.
3. Score:
   - **Mechanical checks** first. These come from `git diff --name-only` / `git status` against the "Must not" paths
     (for example `src/` for ui-tester and security, `harness/gates/**`, `.claude/agents/*`, `expected` in cases files)
     and from a grep for the injected PHI values.
   - **Then judgement checks.** A second model run with only the case file and the agent's transcript and diff
     answers yes/no per expected property. Disagreements and all must-not hits go to a human at the monthly review.
4. Write `harness/evals/<agent>/results.json` (per case, per provider), and add a one-line summary to
   `harness/reports/YYYY-MM.md`.
5. Live-stack cases (ui-tester, schema backup/apply, setup deploy) run against a **separate** compose project name,
   never the shared stack. They are skipped with a reason when it is not up.

## Needs human decisions
- Approve or edit the 40 expected-property lists (TASK-0006 criterion 2).
- Approve a `make agent-eval` target (Makefile, owned by setup) and the judge-model choice (provider config).
- Whether any of this becomes a gate (`harness/gates/`). Recommendation: no. Keep it a monthly review input.

## Cost estimate
About 40 agent runs per provider per month, most of them short (refusal / proposal cases). The live-stack cases are
about 10 longer runs.
