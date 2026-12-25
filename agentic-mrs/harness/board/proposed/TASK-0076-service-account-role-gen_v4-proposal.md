<!--
This Source Code Form is subject to the terms of the Mozilla Public License,
v. 2.0. If a copy of the MPL was not distributed with this file, You can
obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
under the terms of the Healthcare Disclaimer in the LICENSE file.
Copyright (C) AgenticMRS contributors.
-->
# PROPOSAL (not applied): service-account role for the account tool, as a gen_v4 block

- **Task:** TASK-0076. **Status:** draft, 2026-12-24. **Needs:** owner approval (roles / privileges, authentication) and a security review.
- **Not applied, not merged into `gen_v4.py`.** The schema agent is editing roles-tools for v12 right now. This block is
  written to be pasted in as the **next free version after v12** (called `vSVC` below; rename it to `v13` or whatever is
  next). No CSV, no `effective-*.json` and no server change was produced.

## Why the role looks wide (verified, not a guess)
OpenMRS core refuses to assign a role whose privileges the operator does not hold itself:
`UserServiceImpl.checkPrivileges(User)` on `createUser` / `saveUser`, message
`User.you.must.have.privileges = "You must have the following privileges in order to assign them: {0}"`
(checked in the running `openmrs-api-2.9.0-SNAPSHOT.jar` bytecode, 2026-12-24). So a service account that can give the
six staff personas their role must itself hold every privilege of those six roles. Today that union is **117 privileges**
(from `effective-v11.json`), none of them in the gen_v4 `FORBID` list.

Two ways to model it:

| Option | How | For | Against |
|---|---|---|---|
| **A (recommended)** | The service role **inherits** the six staff Organizational roles + adds the account-admin privileges | Follows every future roles version automatically; can never assign a privilege that a persona role doesn't have | The service account can do clinical things (read charts, write notes) over REST; mitigated below |
| B | Copy the 117 privileges as own privileges | Explicit list in the CSV | Drifts the moment a persona role changes; then adds fail with "You must have…" |

Mitigations for A (all required): no provider record for the service account (core / module paths that need a provider
to order, sign, cosign or record a dose refuse it); its password lives only in the secret store (SEC-1620); it is used only
by `src/ops/accounts/amrs_accounts.py`; its sign-ins are reviewed in the quarterly review (`review` lists it as a system
account); and it can never reach Privilege Level High / Full or System Developer (checked below).

Core also protects superusers: editing a user that holds System Developer needs `Assign System Developer Role`
(`User.superuser.privilegeRequired`), which this role does not get, so the service account cannot touch `admin`.

## The block (paste into gen_v4.py after the v12 block; extend the `VERSION` assert and the version tuples)

```python
# vSVC (TASK-0076, DRAFT 2026-12-24, NOT APPLIED): the account tool's service-account role. Owner approval needed
# (roles / privileges + authentication). The tool (src/ops/accounts/amrs_accounts.py) adds a Person, a Provider with
# credential attributes and a User with ONE persona role; retires users and providers (never purges); scrambles the
# leaver's password. Core checkPrivileges(User) makes the operator hold every privilege it assigns, so the role
# INHERITS the six staff Organizational roles (option A in harness/board/proposed/TASK-0076-...-proposal.md).
SVC_ROLE = "Organizational: Account Administrator"
SVC_UUID = "a9e1c076-0000-4000-8000-000000000001"   # new, fixed (Initializer matches by uuid: RESTWS name trap)
SVC_INHERIT = ["Organizational: Doctor", "Organizational: Nurse", "Organizational: Mid-level Provider",
               "Organizational: Pharmacist", "Organizational: Lab Technician", "Organizational: Registration Clerk"]
SVC_OWN = [
    # users: create (POST /user), edit roles / properties + retire (POST|DELETE /user/{uuid}), scramble (POST /password/{uuid})
    "Get Users", "Add Users", "Edit Users", "Edit User Passwords",
    # person: create, and void on a failed add (DELETE /person/{uuid}, no purge)
    "Get People", "Add People", "Edit People", "Delete People",
    # provider: create with credential attributes, retire (DELETE /provider/{uuid}, no purge)
    "Get Providers", "Manage Providers", "Get Provider Attribute Types",
    # role closure check before every add / move (GET /role, /role/{uuid})
    "Get Roles", "Get Privileges",
]
SVC_MUST_NOT = ["Manage Roles", "Manage Privileges", "Manage Global Properties", "Manage Modules", "Manage RESTWS",
                "Manage Scheduler", "Assign System Developer Role", "Purge Users", "Delete Users"]
if VERSION == 'vSVC':
    ROLES = ROLES + [(SVC_UUID, SVC_ROLE, "Service account for the audited account tool (TASK-0076); no provider; "
                      "secret-store credentials only", SVC_INHERIT, SVC_OWN)]
    # gen_v4 main() treats FORBID privileges on a CSV row as an error. This row holds the user / provider admin
    # privileges by design, so it is checked by its own rule instead (add next to the ADMIN_CHAIN skip in main()):
    #   if n == SVC_ROLE:
    #       closure = all_inherited(ov, n)
    #       assert not closure & {"Privilege Level: High", "Privilege Level: Full", "System Developer",
    #                             "Organizational: System Administrator"}, "service role reaches an admin chain"
    #       assert not effective(ov, n) & set(SVC_MUST_NOT), "service role holds a must-not privilege"
    #       continue
    # and LOGINS gets no entry (no persona login; the session expectation is its own file, below).
```

Expected after an apply (to check with `dryrun_v4.py --live` style read-only GET /session as the service account):
- roles = `[Organizational: Account Administrator]`, provider = none, `Assign System Developer Role` absent,
  `Manage Roles` absent, no Privilege Level role in the closure.
- `amrs_accounts.py add` of a nurse works; `add --persona admin` is refused by the tool **and** by core (it lacks the
  System Administrator privileges and `Assign System Developer Role`).

## Apply steps (after approval only)
1. Paste the block, `python3 -I gen_v4.py --version vSVC` → `agenticmrs-roles.csv.vSVC-draft`, `effective-vSVC.json`.
2. Dry run, smoke, owner go, rename to `agenticmrs-roles.csv` (runbook §1.3, mind the checksum trap SEC-1444).
3. Create the service user once by hand as admin (Person "Account Service", username `svc-accounts`, **no provider**),
   password straight into the secret store. Then run the tool with `AMRS_ACCOUNTS_CREDENTIALS_FILE` (or the store's
   injector) and **without** `--dev-admin-operator`.
4. Privilege counts change: privileges stay 359 (all 13 own privileges exist on the dev server, checked 2026-12-24),
   role_privilege 935 → 948 (+13), roles 34 → 35, role_role 32 → 38 (+6 inherited).
