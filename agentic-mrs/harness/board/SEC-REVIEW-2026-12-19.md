# SEC-REVIEW 2026-12-19: TASK-0064 v6 roles live (kept), tag re-rates, REST stack traces

- **Reviewer:** security agent (independent of setup, humanizer and ui-tester, the authors).
- **Mode:** build phase, tag only. Read only on the live server: admin `GET /role?v=full`, `GET /user?v=full`,
  `GET /privilege` (paged), `GET /systemsetting?q=webservices.rest`, plus 3 error-body probes (`GET /patient/<bad uuid>` as admin,
  anonymous `GET /user`, anonymous `GET /attachment`), all through `docker exec agenticmrs-gateway-1 curl`. No writes, no
  restarts. Product files: SEC comment lines only. Nothing committed or pushed.
- **Verdict: v6 closes the SEC-1271 / SEC-1270 root cause on the live server. Keep v6.** SEC-1271 goes P1 -> P2 and
  SEC-1270 P1 -> P3, as decided on 2026-12-18. SEC-0401 goes P1 -> P2 because no non-admin login holds Get Users any more.
- No suspected real-PHI exposure. The data is Synthea or generated.

## 1. Live confirmation (independent closure, not setup's `verify.py`)

My own script (`/tmp/secrev-20261219/check.py`, outside the repo) walks the inheritance closure of every live role (34)
and of every active user (20), including the implicit `Authenticated` role.

- **Roles that reach `Privilege Level: High` / `Full`:** only Application: Administers System, Configures Forms, Configures
  Metadata, Has Super User Privileges and Organizational: System Administrator (the admin chain the owner decided on
  2026-12-16). **No other role reaches High or Full.** This includes the inert TASK-0057 roles, the stock Inventory roles,
  Provider, Authenticated and Anonymous. Live has 350 privileges (349 + Get Patient Program Attribute Types).
- **Admin-class privileges per login.** I checked Edit Users, Edit User Passwords, Add / Delete Users, Get Users, Manage
  Roles / Privileges / Providers / Global Properties / Modules / Scheduler.

  | Login(s) | Role | Session (+27 Authenticated) | Admin-class held |
  |---|---|---|---|
  | doctor, persona-physician, test-clinician-a/b | Organizational: Doctor | 98 | none |
  | midlevel | Organizational: Mid-level Provider | 98 | none |
  | nurse, persona-nurse | Organizational: Nurse | 85 | none |
  | **pharmacist, persona-pharmacist** | Organizational: Pharmacist | 72 | **none: no Get Users, no Inventory Dispensing** |
  | lab_tech, persona-labtech | Organizational: Lab Technician | 71 | none |
  | clerk, persona-frontdesk, persona-cashier | Organizational: Registration Clerk | 48 | none |
  | persona-therapist | Writes Clinical Notes + Uses Patient Summary | 74 | none |
  | persona-noaccess | (none) | 0 | none |
  | super_admin, persona-clinicadmin | System Administrator (High) | 306 | all (admin by design) |
  | admin, persona-sysadmin | System Developer (superuser) | n/a | all (superuser) |

  The session counts match `verify_logins.py` and VERIFY26 (98 / 85 / 98 / 72 / 71 / 48 / 306). Authenticated holds none
  of the admin-class set.
- **Must-not-have** (`knowledgebase/ui/<persona>.json`): none is held by any persona login. Nurse and pharmacist do not
  hold Add Orders (SEC-1354 is closed).

### Remaining excess (live sets compared with each persona's `for_shown_buttons`, `baseline_read`, `alternatives` and the shown buttons' write paths in `write-path-privileges.json`)

| Login | Excess writes | Excess reads / notes |
|---|---|---|
| doctor, midlevel | Add / Edit / Remove Problems, Edit Diagnoses, Delete Conditions, Delete Diagnoses, Delete Relationships, Edit Encounters, Edit Notes, Edit Orders, Form Entry | companions of the shown condition / record / order / ward buttons; Delete Relationships has no shown button (P4, no tag) |
| nurse | Edit Encounters, Edit Observations (SEC-1305) | bed pair for ward.discharge (legitimate) |
| pharmacist | none (Edit Orders = fulfiller PATCH, Edit Medication Dispense = dispense) | the 2026-12-18 F6 is resolved: no Edit Observations |
| lab_tech | Edit Observations (SEC-1305), Create Attachments (display gate only, SEC-1383) | Get Beds (SEC-1400) |
| clerk | Add Patient Identifiers, Edit Patients (registration companions); Assign Beds + Edit Admission Locations (SEC-1352 / 1353) | **Get Observations, core-wide, with Get Encounters + Get Patients + Get Visits = the full obs record of every patient (SEC-1401, now P2)**; Get Beds (SEC-1400) |
| persona-therapist | bed pair (SEC-1352 / 1353), Edit Observations (SEC-1305) | Get Beds (SEC-1400) |

## 2. Re-rates and tag checks (comment lines only)

| Id | Old -> new | Where | Scan | Reason |
|---|---|---|---|---|
| SEC-1271 | **P1 -> P2** | `src/frontend/esm-agenticmrs-ui/src/shell/buttons.ts:25` | in | v6 verified live (section 1). What is left is required before production: no roles-verify gate in `make gates-prod`; the Initializer checksum trap (a re-pinned or older CSV quietly restores High); the CSVs are outside the scan; the 4 inert roles |
| SEC-1270 | **P1 -> P3** | `src/frontend/esm-agenticmrs-ui/src/messages/messaging.resource.ts:129` | in | no non-admin holds Manage Providers; the VERIFY26 probe gets 403; the fallback is dead code and should be removed |
| SEC-0401 | **P1 -> P2** | `src/frontend/esm-agenticmrs-ui/src/messages/messaging.resource.ts:21` | in | **pharmacist Get Users is gone**. Get Users is now held by admin logins only. The server still holds the keys (admins and DB dumps can read them), which is a production control |
| SEC-1354 | closed (tag gone) | `docker/initializer/roles-tools/gen_v4.py:86` is a plain "CLOSED" comment, not a tag | out | confirmed: no `SEC[...SEC-1354]` anywhere in the tree, and live nurse / pharmacist lack Add Orders |
| SEC-1400 | P3 kept | `docker/initializer/roles-tools/gen_v4.py:193` | **out** | the ward census read for front desk, lab tech and therapist is confirmed live |
| SEC-1401 | **P3 -> P2** | `docker/initializer/roles-tools/gen_v4.py:217` | **out** | minimum necessary (45 CFR 164.502(b)) is a required control. Together with Get Encounters, Patients and Visits, front desk can read every patient's notes, vitals and results over REST |
| SEC-1410 | P3 kept | `docker/gateway/agenticmrs-locations.inc.template:147` | **out** | 6 MB bodies before authentication, no rate limit |
| SEC-1420 | P3 kept | `src/frontend/esm-agenticmrs-ui/src/shell/persona-policy.ts:155` | in | the server refuses (no Add Orders, confirmed live). The cycle-4 server-side cosign stays the blocker before `COSIGN_BUILT` |
| SEC-1383 | P3 kept | `docker/initializer/roles-tools/gen_v4.py:156` | **out** | REST upload checks only Add / Edit Observations. Any Add Observations holder can already add any obs |
| SEC-1390 | P3 kept | `src/frontend/esm-agenticmrs-ui/src/utils/image.ts:58` | in | EXIF / GPS on small photos; decide together with SEC-0472 |
| SEC-1352 | P2 kept, text updated (live, not "draft") | `gen_v4.py:81` | out | clerk and therapist hold the bed pair (live) |
| SEC-1353 | P3 kept, text updated | `gen_v4.py:82` | out | as above |
| SEC-1305 | P3 kept, text updated (live; pharmacist does not hold it) | `gen_v4.py:107` | out | |
| **SEC-1421** | **new P2 LOGGING** | `docker/gateway/agenticmrs-locations.inc.template:154` | **out** | see section 3 |
| **SEC-1422** | **new P3 PHI-AT-REST** | `src/frontend/esm-agenticmrs-ui/src/resources/attachments.resource.ts:85` | in | a void keeps the file plus an orphan copy (VERIFY25 note a, VERIFY26 cleanup). The retention decision goes with SEC-0472 |

## 3. REST stack traces in `error.detail` (BUG-0211 finding): new SEC-1421, P2

The problem is not limited to the attachments module. `webservices.rest` returns the full Java stack trace in
`error.detail` for every REST error, because the global property **`webservices.rest.enableStackTraceDetails` = `true`**
(read live).

- Confirmed on `GET /patient/<bad uuid>` (admin, `ObjectNotFoundException` frames).
- Confirmed on **anonymous** `GET /user`: 401, "User is not logged in", with `AuthorizationAdvice` / Spring AOP frames.
- Confirmed on anonymous `GET /attachment`.
- So anyone who can reach the gateway learns the class, module and version layout. Any value that an exception message
  embeds is returned too (CWE-209).
- The phone already hides raw server text (BUG-0211).
- Fix (config only, owner: setup): Initializer `globalproperties` sets `webservices.rest.enableStackTraceDetails = false`,
  plus generic error bodies before production. Today there is no `docker/initializer/globalproperties/` directory.
- Tagged at the gateway's `location /openmrs` include. This is out of scan.

## 4. Out-of-scan ledger (docker/ and harness/, invisible to `register.md` and `make gates-prod`: SEC-0482)

| ID | Sev | Cat | Location | Status |
|---|---|---|---|---|
| SEC-1352 | P2 | AUTHZ | `docker/initializer/roles-tools/gen_v4.py:81` | open, accepted for dev (owner 2026-12-18) |
| SEC-1353 | P3 | AUTHZ | `gen_v4.py:82` | open, accepted for dev |
| SEC-1305 | P3 | AUTHZ | `gen_v4.py:107` | open |
| SEC-1383 | P3 | AUTHZ | `gen_v4.py:156` | open |
| SEC-1400 | P3 | PHI-ACCESS | `gen_v4.py:193` | open |
| SEC-1401 | **P2** | PHI-ACCESS | `gen_v4.py:217` | open, re-rated today |
| SEC-1354 | (P2) | AUTHZ | (removed) | **closed** 2026-12-19 by v6 |
| SEC-1308 | P3 | AUTHZ | `docker/initializer/roles-tools/verify.py:75` | open (allow-list narrowed per R3) |
| SEC-1382 | P3 | SECRETS | `docker/initializer/roles-tools/drift_v4.py:23` | open |
| SEC-0182 | P2 | PHI-IN-TRANSIT | `docker/initializer/roles-tools/dryrun_v4.py:147` | open |
| SEC-0007 | P2 | SECRETS | `rollback.py`, `smoke_rollback.py`, `smoke_v5.py`, `smoke_v6.py` | open |
| SEC-1410 | P3 | INPUT | `docker/gateway/agenticmrs-locations.inc.template:147` | open |
| SEC-1421 | **P2** | LOGGING | `docker/gateway/agenticmrs-locations.inc.template:154` | stack traces fixed 2026-12-19 (setup, GP false); tag kept for the `error.code` class:line residual, P3 proposed |
| SEC-0212, SEC-0403 | P3 | PHI-IN-TRANSIT / INPUT | `agenticmrs-locations.inc.template:131-132` | open (`sec-tags.sh --changed` does not parse `.template` files either) |

Out-of-scan P1s, unchanged: SEC-0002 (`docker/compose.agenticmrs.yml`, `compose.h2.yml`), SEC-0125 and SEC-0902
(`docker/ai-gateway/app/assistant.py`), SEC-0470 (`docker/ai-gateway/app/charting.py`), SEC-0213 (`docker/seed/seed_nostr.py`),
SEC-0482 (`harness/gates/sec_tags.py`). Note: `src/distro/agentic-mrs/` (the packaged push copy) still carries the old P1
texts of SEC-1270/1271/0401. It is refreshed on the next push and is not a live tag source. I did not edit it.

## 5. Register and gates
- `make register`: **129 open (P1 2, P2 79, P3 42, P4 6)**. Before: 128 (P1 5, P2 77, P3 40, P4 6). sec-tags: 129 tags,
  0 problems.
- **Open P1 in the register: 5 -> 2**: SEC-0216 (DM content / relay) and SEC-0219 (plaintext nsec server custody). Plus
  the 6 out-of-scan P1s above.
- `make gates`: 7 pass, 4 skip, 0 fail.

## 6. What is left for production (roles track)
1. **Roles-verify gate** in `make gates-prod` (`verify.py` against `effective-v6-nopending.json` plus the admin-class
   closure check). This is the SEC-1271 residual. Gate change = human approval.
2. **SEC-0482**: widen the tag scan to `docker/` (and `.template`), so that SEC-1401 / 1421 / 1352 / 0182 / 0007 and the
   docker P1s block `gates-prod`. Gate change = human approval.
3. **SEC-1401 (P2)**: a clerk endpoint that returns only the saved uuid, or encounter-type view privileges. Then drop core
   Get Observations from the clerk.
4. **SEC-1352 (P2)**: a server-side end-visit / bed-release path. Then drop the bed pair (and Get Beds, SEC-1400) from
   Registers Patients / Writes Clinical Notes.
5. **SEC-0401 / SEC-0219**: device keystore or NIP-46, so that no key is held on the server (owner decision, §14).
6. **SEC-1421 (P2)**: `webservices.rest.enableStackTraceDetails = false`.
7. SEC-1420: cycle-4 cosign enforced on the server before `COSIGN_BUILT`. SEC-1270: delete the fallback.

## Handoffs
- **setup:** SEC-1421 (Initializer globalproperties GP false; config only, gateway untouched); SEC-1401 / 1352 / 1400
  module paths, together with schema; roles-verify gate proposal (human approval).
- **humanizer:** remove the SEC-1270 provider-attribute fallback (then delete the tag).
- **schema:** clerk-scoped note / record / photo endpoint (SEC-1401).
- **orchestrator / owner:** SEC-0482 and the roles-verify gate (gate changes); key custody (SEC-0219 / 0401).

## Side note (tooling)
To check a usage string I ran `gen_v4.py --help`. The script ignores `--help` and regenerated the v4 draft outputs
(`agenticmrs-roles.csv.v4-draft`, `effective-v4.json`, `persona-expectations-v4.json`, none of them live). I proved the
generator is deterministic: in a scratch copy, the `-nopending` output is byte-identical to setup's untouched 2026-12-18
files. So only the mtimes changed. Also P4 for setup: `gen_v4.py` should reject unknown arguments.

## Follow-up 2026-12-19 23:05Z (setup): SEC-1421 stack traces off
- `docker/initializer/globalproperties/agenticmrs-globalproperties.xml` sets `webservices.rest.enableStackTraceDetails = false`
  (compose mount `globalproperties/zz-agenticmrs`). Live GP = false after the backend recreate; Liquibase rows unchanged (1849).
- Verified: anonymous GET /user 401, bad-uuid GET /patient 404 and anonymous GET /attachment 400 all return `detail: ""`;
  module 400 has no detail. smoke_v9 OK, smoke_rollback OK.
- Residual (tag text updated, severity kept P2 pending security review, P3 proposed): `error.code` still carries the top
  stack frame `class:line` (e.g. `org.openmrs.aop.AuthorizationAdvice:185`, also anonymous) and the raw exception message.
  Fix = generic error bodies before production (TASK-0069 H2 residual).
