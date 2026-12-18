# SEC-REVIEW 2026-12-18: TASK-0064 cycle-2 native roles per persona (v4 draft) and its runbook

- **Reviewer:** security agent (independent of setup, the author).
- **Mode:** build phase, tag only. Read only on the live server: admin `GET /role`, `GET /privilege`, `GET /user` through
  `agenticmrs-gateway-1` curl. No writes, no applies, no restarts. The draft CSVs were not edited. I changed SEC comment
  lines only, in `gen_v4.py` and `verify.py`, plus threat model §13h/§14. Nothing committed.
- **Verdict for applying v4 in dev: GO-WITH-CHANGES.** v4 closes the SEC-1270/1271 root cause: in my independent
  recompute no non-admin role reaches `Privilege Level: High`/`Full`, and no persona holds Edit Users, Manage Roles/
  Privileges, Manage Global Properties, Manage Providers or Manage Scheduler. But four changes are needed first (R1-R4).
  The most important: the dry-run evidence is stale, and v4 fails today's persona files.
- No suspected real-PHI exposure. Synthea / generated data only.

## 1. Does v4 close SEC-1270 / SEC-1271? Yes, in the draft (recomputed independently)

How I checked: a fresh live dump (32 roles) at review time. `compare.py` against `live-roles-pre-v4-20261218.json` gives
**32/32 MATCH**, so there is no drift since the author's snapshot. My own overlay (not `gen_v4.py`/`dryrun_v4.py`) applies
the CSV rows (Initializer replace semantics) to that dump and walks the inheritance closure of **every** role, not only the
CSV rows:

- Only these reach High: Application: Administers System, Configures Forms, Configures Metadata, Has Super User
  Privileges, and Organizational: System Administrator (the admin chain, as the owner decided on 2026-12-16). **No other
  role reaches High or Full.** That includes the roles outside the CSV: the TASK-0057 leftovers (inert), the stock
  Inventory roles, Provider, Authenticated and Anonymous.
- My effective sets equal `effective-v4.json` for all 14 rows. The per-login sets equal `persona-expectations-v4.json`
  (96/85/96/82/70/46).
- `verify.py` on the simulated post-apply dump: RESULT OK (14/14 MATCH, no HIGH).
- Users today (20, live): every login is on the TASK-0063 mapping, and `personas.json` matches live for all 19 entries.
- SEC-1270: Manage Providers is held by no non-admin role after v4, so `POST /provider/{other}/attribute` would be 403
  (the npub swap, SEC-0400). SEC-1306 (session proxy in MySettingsController) is unchanged.

**Tag status:** SEC-1271 stays **P1** and SEC-1270 stays **P1** until v4 is applied and verified live. After a verified
apply: SEC-1271 -> P2 (no roles-verify gate, checksum trap) and SEC-1270 -> P3 (dead fallback), as on 2026-12-17.

## 2. Least privilege per persona (against `knowledgebase/ui/<persona>.json` `privileges`)

Forbidden set, after v4 (effective, including inheritance):

| Privilege | doctor | midlevel | nurse | pharmacist | lab_tech | clerk |
|---|---|---|---|---|---|---|
| Edit Users / Manage Roles / Manage Privileges / Manage Global Properties / Manage Providers / Manage Scheduler / Edit User Passwords / Manage Modules | no | no | no | no | no | no |
| **Get Users** | no | no | no | **yes** (Inventory Dispensing -> Inventory Provider Access) | no | no |

The implicit `Authenticated` role keeps Get/View Global Properties, Get Roles and Get Privileges. This is the upstream
default, it is read only, and no GP holds a secret today (already noted 2026-12-17).

Writes held beyond each persona's `for_shown_buttons` (reads beyond `baseline_read` are chart metadata, not listed):

| Persona | Excess write privileges | View |
|---|---|---|
| doctor, midlevel | Delete Conditions, Delete Diagnoses, Delete Relationships, Remove Problems, Edit Diagnoses/Problems/Relationships/Notes/Orders, Edit Encounters/Observations, Form Entry, Assign Beds, Edit Admission Locations | companions of shown buttons (condition.delete, record.delete, diagnosis.add, order.*, ward.discharge). Delete Relationships has no shown button: P4, no tag |
| nurse | Add Orders (SEC-1354), Edit Encounters/Observations, Edit Patient Programs/Relationships, Assign Beds + Edit Admission Locations | ward.discharge needs the bed pair (see 3) |
| pharmacist | **Get Users** (F1), Add Orders (SEC-1354), Edit Orders (fulfiller PATCH, justified), **Edit Observations** via Enters Vitals (no pharmacist button needs it: any obs editable over REST, SEC-1305/1307 class), stock App/Task privileges | F1 |
| lab_tech | Edit Observations | SEC-1305 (accepted P3 on 2026-12-17) |
| clerk | Add People, Add/Edit Patient Identifiers, Edit Patients, Edit Relationships, Assign Beds + Edit Admission Locations | registration companions; the bed pair is SEC-1352/1353 |

## 3. The accepted exceptions: are the risks stated correctly, and is there a cheaper option?

I read bedmanagement 7.2.0 (`BedManagementService` annotations, `VisitWithBedPatientAssignmentSaveHandler`) from the
deployed omod, read only.

- **SEC-1352 (P2, Edit Admission Locations): agree P2. The text needed correcting, and I updated it.**
  - `setBedLayoutForAdmissionLocation` is `@Authorized({"Edit Admission Locations","Manage Locations"})` with
    requireAll = false, and it saves through the DAO only. So **Edit Admission Locations alone lets a user re-grid any
    ward over REST**. `saveAdmissionLocation` also calls core `LocationService.saveLocation`, so it in effect needs
    Manage Locations, which is not granted. Not probed (that would be a write).
  - The handler calls `unAssignBedsInEndedVisit` (requireAll Assign Beds + Edit Admission Locations) on **every save of a
    visit that has a stop date**, with or without a bed. It is not only at the moment the visit ends.
  - Doctor, midlevel and nurse also need the pair for `ward.discharge` (`DELETE /beds/{id}`). For them it is a real grant,
    not a workaround. **The excess is front desk (Registers Patients) and any direct holder of Writes Clinical Notes
    (persona-therapist).**
  - Cheaper option (config only): move the pair out of `Application: Writes Clinical Notes`. Doctor and midlevel get it
    from Enters ADT Events anyway. Check first whether the therapist ends visits (it holds Edit Visits). The clerk keeps
    it while it shows `visit.end`. Production fix unchanged: a server-side end-visit / bed-release path.
- **SEC-1353 (P3, Assign Beds): agree P3. The text needed correcting, and I updated it.** Assign Beds alone does nothing:
  every bed write is requireAll on the pair. The risk is the pair, which lets the user put any patient in any bed or free
  any bed over REST. It goes away for front desk and therapist with the SEC-1352 fix.
- **SEC-1354 (P2, Add Orders on nurse/pharmacist): agree P2 for dev. The text was incomplete, and I extended it.**
  - Besides direct orders, Add Orders also allows DISCONTINUE / REVISE of any active order. Both are new orders, and the
    phone hides stop for these personas but REST does not.
  - The orderer provider is client-supplied. Core does not bind it to the session user, so a prescriber can be named.
    `creator` still records the real user.
  - **Cheaper option for the pharmacist half:** Edit Orders already covers the fulfiller-status PATCH. Hiding the
    pharmacist's `medicine.add` / `order.new` (kb persona file) would let Add Orders go now. Owner decision. The nurse half
    waits for cycle 4.
  - It must be a hard blocker for the cycle-4 release.

## 4. Runbook safety (TASK-0064 "Apply / rollback runbook")

What is sound: the backup comes before any change (dump, `gzip -t`, sha256). Users are moved first on rollback, so nobody
sits on a role that becomes inert. Roles are assigned by uuid. The fast rollback restores from a known dump. Step 5
catches an Initializer merge. A full DB restore is available.

Gaps:
- **The repo has no commits.** "Put `personas.json` back to the TASK-0063 mapping" has no baseline to revert to. The same
  goes for `midlevel.json`.
- **Raw `POST /user/{uuid}` with a role name or a uuid that does not exist answers 200 and stores no roles.** The user is
  then left with no role (seen 2026-12-18 05:38Z). If the Pharmacist / Mid-level rows fail in Initializer, step 6 does
  exactly this. `seed_personas.py` already resolves names to uuids and skips missing roles: use it.
- **The drift check covers roles only.** It does not check user -> role assignments, or whether
  `AgenticMRS: Acknowledge Orders` exists. Today it does **not** exist (349 privileges, none `AgenticMRS:`), so the
  `-nopending` variant is the one that applies.
- **Step 4 recreates the backend.** Initializer then applies every domain whose files changed, not only roles. Check the
  other domains' checksums, or state this in the go request.
- **Precondition not met right now:** a ui-tester Playwright container (`ut-verify23` personas spec) is running.
- P4: `rollback.py` makes Pharmacist / Mid-level inert with a description that says "TASK-0057 rolled back".

## Findings

| # | Sev | Finding | Where |
|---|---|---|---|
| F1 | **P1 (existing SEC-0401)** | v4 leaves one non-admin login with Get Users: the pharmacist, through stock Inventory Dispensing. That pharmacist can read every colleague's nsec user property (decrypt their DMs, send as them). It is not new (the login has it via High today), but v4 claims the narrowing and this is the only non-admin admin-class privilege left | `agenticmrs-roles.csv.v4-draft` Organizational: Pharmacist |
| F2 | **P2 (functional + evidence)** | The dry-run evidence is stale. `knowledgebase/ui/*.json` and `button-privileges.ts` changed ~9 min after `dryrun-v4-20261218.txt` (`order.acknowledge` now show:1, map = Get Orders + AgenticMRS: Acknowledge Orders). Re-run on the current tree: full draft = **clerk FAIL**, because TASK-0065 requires Get Orders and v4 rightly does not grant it (minimum necessary). `-nopending` = **4 FAIL** (nurse, pharmacist, lab_tech, clerk). So runbook step 7 cannot pass as written | `dryrun_v4.py`, evidence files |
| F3 | P2 (runbook) | No git baseline for the rollback files; role reassignment can leave a user with no role; drift check misses users and the privilege catalog | TASK-0064 runbook |
| F4 | P3 | `verify.py` accepts Get Users on **any** non-admin role (`known = {'Get Users'}` for every role), so a new Get Users grant on e.g. Nurse passes. This is the check that step 5 and the future roles-verify gate rely on | `verify.py` FORBID block (SEC-1308 text updated) |
| F5 | P2 (text) | SEC-1352/1353/1354 risk statements were incomplete (see 3) | `gen_v4.py` tags, text updated |
| F6 | P3 | Pharmacist gets Edit Observations through Enters Vitals with no pharmacist button needing it. SEC-1305 still sits on the superseded v2 `gen.py`, not in `gen_v4.py` | `gen_v4.py` U_VITALS, `gen.py:23` |
| F7 | P3 | Edit Admission Locations + Assign Beds on front desk and therapist go beyond any shown button (SEC-1352/1353); a config-only narrowing exists for Writes Clinical Notes | `gen_v4.py` STOCK_APP |

## Required changes (before the apply)
- **R1 (F2).** Regenerate and re-run `gen_v4.py` / `dryrun_v4.py` on the current persona files and button map. Then
  resolve the clerk's `order.acknowledge`:
  - Security position: **do not give the clerk core Get Orders.** It opens every order type (drugs, labs), and the clerk's
    clinical reads are parked as an owner decision (BUG-0113).
  - Instead, either TASK-0065 serves the clerk scope (referral / follow-up orders) without core Get Orders (server-side
    type filter in the module service), or `order.acknowledge` stays hidden for the clerk until then.
  - Teach `dryrun_v4.py` (offline and `--live`) to report a button whose privilege is PENDING and absent as PENDING, not
    FAIL. Otherwise list those expected lines in runbook step 7.
- **R2 (F1).** Organizational: Pharmacist should get `Task: stockmanagement.stockItems.dispense` (plus
  `...dispense.qty` if stock deduction is used) **directly**, instead of inheriting `Inventory Dispensing`.
  - The phone's dispense buttons already pass on Edit Medication Dispense, and its dispensing mode keys on the Task
    privilege.
  - This removes the last non-admin Get Users. It passes `gen_v4.py`'s net-narrowing check because it is held through
    Inventory Dispensing today.
  - ui-tester must confirm that dispensing mode and the dispense journeys still work.
  - Fallback if they break: apply as drafted and keep SEC-0401 P1 for the pharmacist login, recorded in DEFERRED.
- **R3 (F4).** In `verify.py`, limit the Get Users / Manage Scheduler allow-list to the named stock roles. Fail anything
  else, including Organizational: Pharmacist once R2 is in.
- **R4 (F3), runbook:**
  - (a) Before any change, copy `tests/e2e/personas/personas.json` and `knowledgebase/ui/midlevel.json` to
    `*.pre-task0064`. Rollback restores from those copies.
  - (b) Step 6 goes through `make seed-personas` after the personas.json handoff, not raw POSTs. First check
    `GET /role/{uuid}` = 200 for both new uuids. Afterwards read each user's roles back.
  - (c) Extend step 1: compare the user -> role mapping with the TASK-0063 table, and choose the variant by
    `GET /privilege?q=Acknowledge`, as the preconditions already say.
  - (d) Wait for the running ui-tester container to finish.
  - (e) Note the restart blast radius: all pending Initializer domains are applied.

Recommended, not blocking: F7 (move the bed pair out of Writes Clinical Notes). The pharmacist half of SEC-1354 (owner).
Move SEC-1305 to `gen_v4.py` and extend it to Enters Vitals' Edit Observations (setup).

## Register update (SEC-1352 / 1353 / 1354)
- These tags sit in `docker/initializer/roles-tools/gen_v4.py`. `sec_tags.py` scans only `src/` and `knowledgebase/`
  (SEC-0482, P1). `register.md` is generated and "do not edit by hand". A hand-added row is overwritten by the next
  `make register`, and my agent rules forbid hand edits.
- So the process for out-of-scan tags (as on 2026-12-17, §5 there): record them here and in threat model **§13h**, and do
  not hand-edit the register.
- `make register` was run: **124 open (P1 5, P2 75, P3 38, P4 6)**, unchanged. sec-tags reports 124 tags, 0 problems.
  `--changed` on the two docker files: 4 tags, 0 problems.
- Out-of-scan ledger for this review:

| ID | Sev | Cat | Location | Status |
|---|---|---|---|---|
| SEC-1352 | P2 | AUTHZ | `docker/initializer/roles-tools/gen_v4.py:67` | open, dev risk acceptance pending owner |
| SEC-1353 | P3 | AUTHZ | `docker/initializer/roles-tools/gen_v4.py:68` | open, dev risk acceptance pending owner |
| SEC-1354 | P2 | AUTHZ | `docker/initializer/roles-tools/gen_v4.py:72` | open, dev risk acceptance pending owner; cycle-4 blocker |
| SEC-1308 | P3 | AUTHZ | `docker/initializer/roles-tools/verify.py:70` | open, text updated (F4) |
| SEC-1305 | P3 | AUTHZ | `docker/initializer/roles-tools/gen.py:23` | open, on a superseded file (F6) |

`make gates-prod` cannot see these two P2s. That is one more reason to fix SEC-0482 (gate change = human approval).

## Tags changed (comment lines only)
| Id | Change | Where |
|---|---|---|
| SEC-1352 | text: requireAll=false layout path, handler fires on every ended-visit save, legitimate for ward.discharge, excess = front desk/therapist; P2 kept | `gen_v4.py:67` |
| SEC-1353 | text: the pair (requireAll), not Assign Beds alone; P3 kept | `gen_v4.py:68` |
| SEC-1354 | text: discontinue/revise, client-set orderer, cheaper pharmacist option; P2 kept | `gen_v4.py:72` |
| SEC-1308 | text: re-checked with v4, the allow-list accepts Get Users on any role; P3 kept | `verify.py:70` |

## Blocked / needs a human
- **Risk acceptances SEC-1352, SEC-1353, SEC-1354** (accept for dev vs fix). These are owner decisions, not mine. Log them
  in DEFERRED with the owner's go for the apply.
- **SEC-0482**: widen the tag scan to `docker/`. This is a gate change.
- **Roles-verify gate** in `make gates-prod` (SEC-1271 residual). This is a gate change.
- Clerk core Get Orders (R1), if the owner prefers granting it over a module change. That is a minimum-necessary decision.

## Handoffs (fixes belong to the owning agents)
- **setup:** R1 (re-run, dryrun PENDING handling), R2, R3, R4, F6/F7. Also rollback.py inert description (P4).
- **schema (TASK-0065):** clerk scope without core Get Orders, i.e. a server-side order-type filter (R1).
- **kb / humanizer:** clerk `order.acknowledge` hidden until R1 is done; optionally the pharmacist `medicine.add` /
  `order.new` (SEC-1354 pharmacist half, owner).
- **ui-tester:** after the apply, confirm the pharmacist dispensing mode and journeys (R2). Negative probe as a nurse:
  `POST /provider/{other}/attribute` = 403 (SEC-1270).
