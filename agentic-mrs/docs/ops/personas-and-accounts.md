<!--
This Source Code Form is subject to the terms of the Mozilla Public License,
v. 2.0. If a copy of the MPL was not distributed with this file, You can
obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
under the terms of the Healthcare Disclaimer in the LICENSE file.
Copyright (C) AgenticMRS contributors.
-->
# Personas and accounts in production (runbook, DRAFT 2026-12-23, tool added 2026-12-24)

Two separate things, changed in two separate ways:

| | What it is | Where it lives | Who changes it |
|---|---|---|---|
| **Persona** | A job type: which buttons show, order / note policy, and the O3 role(s) that carry its privileges | `knowledgebase/ui/<persona>.json` (display) + `docker/initializer/roles/agenticmrs-roles.csv` (server privileges) | Release change: PR, review, human approval (roles = approval list in CLAUDE.md) |
| **Account** | One real person: user login, provider record, roles | The production database only. **Never committed**, never in the knowledgebase | Admin at run time (System Administration › Manage Users / Providers, or REST) |

A user gets a persona by holding one of its roles. Several roles merge (PERSONAS.md §2.4-2.5). A hidden button is not a security control. The server's role privileges are.

## 1. Add a persona (for example "therapist")
1. Copy the closest `knowledgebase/ui/*.json`. Set `id`, `roles` (the new O3 role name), `show` for **every** BUTTON_ID, plus `order_policy`, `note_policy`, `acknowledge_scope` and `privileges.must_not_have`.
2. Add the role and its privileges in a new `gen_v4.py --version vN` block. Run `dryrun_v4.py` (and `--live` on staging), then `smoke_vN`. The output is `agenticmrs-roles.csv.vN-draft` plus `effective-vN.json` / `persona-expectations-vN.json`.
3. Get human approval (roles / privileges). Rename the draft to `agenticmrs-roles.csv`. Initializer applies it on the next backend start (watch the checksum trap, SEC-1444).
4. Run `make kb-check` and then `make kb-sync`, or `kb-reload`. Button / policy changes need no rebuild.
5. Verify on staging: `drift_v4.py` against the approved dump and `verify_logins.py`. Then the ui-tester persona matrix.
6. Deploy the same files to production. Keep the dated backup (DB dump + roles dump) as the rollback.

## 2. Remove a persona
- Never delete the role or reuse a persona id (ids are stable, PERSONAS.md §2.3). First move every user off the role (§4). Then empty its privileges in the next roles version, or mark it retired in the CSV. Delete `knowledgebase/ui/<id>.json` only after `drift_v4.py` shows no user holds the role.
- Old encounters, orders and doses keep their provider and role history. That history is the audit trail.

## 3. Add an account (a new staff member)
Use the account tool (§6); it does steps 1-3 and logs who approved it. Always `--dry-run` first.
```
make accounts ARGS="--approved-by '<approver>' --ticket HR-123 add --username jdoe --given Jane --family Doe \
  --persona nurse --temp-password-file /secure/handover/jdoe.json \
  --credential category=Nurse --credential license_number=<no.> --credential license_authority='<council>' \
  --credential license_expiry=2027-03-31 --credential credential_status=verified [--location <ward uuid>]"
```
Manual steps, if the tool cannot be used:
1. Check their credentials first: licence number, authority and expiry. Record them on the **provider** (attribute types from `knowledgebase/credentialing/attribute-types.json`). `providers.json` is a fictitious dev roster. Real staff go into production only.
2. Create a **Person**, then a **User** (unique username, a temporary password they must change at first login) and a **Provider** linked to the person. Clinicians need the provider record to order, sign, cosign and record doses.
3. Give them only their persona's role(s), e.g. `Organizational: Nurse`. Never give `Privilege Level: High` or a super admin role to staff.
4. Set the login location / ward if the persona is ward-scoped (nurse acknowledgement scope).
5. Check it: they sign in on the phone and see their persona's screens. `GET /session` shows the expected privileges (`persona-expectations-vN.json`).

## 4. Remove an account (leaver, suspension)
Tool: `make accounts ARGS="--approved-by '<approver>' --ticket HR-124 retire --username jdoe --reason leaver"`
(add `--strip-roles` for a suspension). It prints the open work first (step 4), scrambles the password, retires the user
and the provider and never purges. Then it calls `POST /ws/rest/v1/agenticmrs/accounts/{userUuid}/revoke-sessions`
(episodes module 1.8.2 and later, SEC-1624). If the backend does not have that endpoint yet, the tool prints a WARNING:
**restart the backend the same day** (or wait for every session to end), because sessions signed in before the retire
keep working (verified live 2026-12-24, SEC-1624, P1). `move` works the same way.
Manual steps:
1. **Retire the user. Do not delete it** (Manage Users › Retire, or `DELETE /user/{uuid}` *without* `?purge`). Login stops at once, and history keeps the name. Purging breaks the audit trail.
2. Retire the provider too, so they no longer appear in cosigner, supervisor or consult pickers.
3. End their active sessions (restart, or session timeout; SEC-1297). Remove their roles if the account is kept for a while (e.g. a suspension).
4. Reassign their open work: pending cosigns, consults awaiting them, supervised mid-levels, and open orders where they are the orderer.
5. Do the leaver step on the same day. Each quarter, review every active account against the HR list.

## 5. What `make seed-personas` is not
`tests/e2e/personas/seed_personas.py` and `verify_logins.py` are **dev-only**. They create fake "Test … Persona" users with one shared password and admin Basic auth (SEC-0182 / SEC-0183). Never run them against production.

## 6. The account tool (`src/ops/accounts/amrs_accounts.py`, TASK-0076)
| Command | Does |
|---|---|
| `add` | Person, Provider (required credential attributes), User with a temporary password written to a new 600 file, `forcePassword=true`, exactly one role (the persona's primary role, first `roles` entry in `knowledgebase/ui/<persona>.json`) |
| `move --persona X` | Mover: replaces the roles with persona X's role |
| `retire [--strip-roles]` | Leaver: open work, password scramble, retire user + provider(s), never purge |
| `open-work` | The leaver report only |
| `list [--include-retired]` | Accounts, roles, provider link |
| `review --staff hr.csv` | Quarterly review against `username,full_name,persona,status[,end_date]`; exit 1 on findings |

- **Refusals:** admin-class roles or privileges anywhere in the role closure (System Developer, Privilege Level High /
  Full, System Administrator, …) unless `--allow-admin` + the phrase `GRANT ADMIN <username>`; a reused username
  (retired ones included); an expired licence or `expired` / `suspended` status; no `--approved-by`; http to a remote host.
- **Operator:** the named service account (role proposal, not applied:
  `harness/board/proposed/TASK-0076-service-account-role-gen_v4-proposal.md`). Credentials from
  `AMRS_ACCOUNTS_CREDENTIALS_FILE` (JSON, mode 600, outside the repo) or `AMRS_ACCOUNTS_USER` / `AMRS_ACCOUNTS_PASSWORD`,
  never printed. A superuser operator is refused; `--dev-admin-operator` allows the dev admin on localhost only.
- **Open work:** the tool asks the server: `GET agenticmrs/accounts/{uuid}/open-work` (episodes 1.8.4 or later, read
  only, Edit Users). It returns supervised mid-levels, default-cosigner links, pending cosigns and submitted orders, open
  consults and the active-order count (uuids, statuses and dates only). On an older module the endpoint answers 404; the
  tool then uses `AMRS_ACCOUNTS_SQL_CMD` (a read-only DB reader) if set, otherwise it prints "NOT CHECKED". It never reads
  another user's property map (SEC-1789).
- **Audit:** `docker/data/accounts-audit/accounts-audit.jsonl` (or `AMRS_ACCOUNTS_AUDIT_LOG`): one hash-chained line
  per action, no passwords, with the approval text and the session-revoke result. In OpenMRS: creator / retired_by, the
  approval text in `retire_reason`, and the user property `agenticmrs.account.approval` on `add` only. `move` and
  `--strip-roles` send the roles only. Core REST replaces the whole property map on a write, so the tool never sends a
  property map for an existing user (SEC-1789). Ship the JSONL to an append-only store in production (SEC-1621).
- **Tests:** `make accounts-test` (mocked REST, offline).

## Open before production (TASK-0076)
- Account tool built (§6, 2026-12-24). Still open: the service-account role (owner approval), the session revoke for
  leavers (SEC-1624, P1), forced change at first sign-in is not enforced until the authentication module setting is on
  (SEC-1623), audit log off-host (SEC-1621), secret store (SEC-1620). Open work now comes from the module endpoint (SEC-1622 tag removed 2026-12-24; security to confirm).
- The roles check is not in `make gates-prod` (SEC-1440..1444). A REST role edit or an old CSV could widen privileges without the gate noticing.
- Password policy, MFA / e-signature at Sign (K3, DEA EPCS 2FA in the US), and account lockout: decisions for the owner.
- Joiner / mover / leaver evidence (who approved the account, when it was retired) for DPDP / HIPAA access reviews.
