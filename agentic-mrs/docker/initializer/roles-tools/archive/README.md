# roles-tools archive (TASK-0068, 2026-12-19)

These files are superseded, but board files still cite them, so they are kept here instead of being deleted.
No runbook tool reads them. The deletion list is in `harness/board/TASK-0068.md`.

- TASK-0057 (v1 / v2, rolled back 2026-12-17):
  - `agenticmrs-roles.csv.v2-rolledback`;
  - `effective.json`, `effective-v1-20261217.json`, `privs.json`;
  - `live-roles-20261216.json`, `live-roles-after-20261218.json`, `live-roles-after-rollback-20261218.json`, `live-roles-after-v2-20261218.json`.
- TASK-0064 (v4 / v5 dry runs, v4 apply + rollback):
  - `dryrun-v4*.txt`, `dryrun-v5*.txt`;
  - `live-roles-after-v4-20261219.json`;
  - `smoke_v5.py` (superseded by `../smoke_v6.py` / `../smoke_v7.py`).

Rollback baselines stay one level up: `live-roles-pre-v4-20261218.json`, `live-roles-after-v5-20261219.json`, `live-roles-after-v6-20261219.json`, `live-roles-after-v7-20261219.json`.
