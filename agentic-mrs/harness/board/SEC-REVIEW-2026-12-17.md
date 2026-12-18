# SEC-REVIEW 2026-12-17: TASK-0057 roles v2, TASK-0058 own-settings endpoint, BUG-0103 401 guard, lane C privilege map

- **Reviewer:** security agent (independent of the setup, schema and humanizer authors)
- **Mode:** build phase, tag only (owner policy). I changed SEC comment lines only (product code, docker tooling) plus
  the threat model. No logic changed, no gate changed, nothing committed.
- **Result:** SEC-1270 P1 -> **P3**, SEC-1271 P1 -> **P2** (fix verified, residual reworded). SEC-1297 P3 -> **P2**.
  New: **SEC-1306 P2**, SEC-1307 P3, SEC-1308 P3 (docker/, unscanned). SEC-0401 (P1) and SEC-1305 (P3) text updated.
  No suspected real-PHI exposure. Rule 3 holds: nothing reviewed writes without a human tap.

## Verdicts
| Item | Verdict | Notes |
|---|---|---|
| TASK-0057 roles v2 | **PASS for dev/synthetic** | Re-verified independently: 14/14 MATCH, no non-admin role reaches High/Full, no forbidden privilege on any TASK-0057 role. Residuals: not yet kept, no gate (SEC-1271 P2); stock roles (SEC-0401, SEC-1308). |
| TASK-0058 MySettingsController | **PASS with one P2** | Own-user only, whitelist and value checks correct, value not echoed. Proxy privilege is session-scoped → SEC-1306. |
| TASK-0058 phone callers | **PASS** | Fallbacks fire only on 404/405 and need admin privileges since TASK-0057. |
| BUG-0103 auth-guard | **PASS scope; weakens shared-phone expiry** | 401 interception is narrow and correct. But session end no longer clears the screen, and "Not now" exposes it → SEC-1297 raised to P2. |
| Lane C privilege map | **PASS (display only)** | Server enforces every mapped write. Encounter types are not scoped server-side → SEC-1307. |

## 1. TASK-0057 roles v2
Files: `docker/initializer/roles/agenticmrs-roles.csv`, `docker/initializer/roles-tools/{gen.py,verify.py,effective.json}`.

**Independent check** (my own scan over `live-roles-after-v2-20261218.json`, plus `verify.py`): RESULT OK, 14/14 MATCH.
No TASK-0057 role and no Organizational/Application role outside the admin chain holds Manage Roles/Privileges, Add/Edit/
Delete Users, Get Users, Edit User Passwords, Manage Global Properties/Modules/RESTWS/Providers/Scheduler. Sensitive
non-read privileges left on non-admin roles, all expected: Delete Conditions/Diagnoses/Relationships, Remove Allergies/
Problems (Doctor only); Manage Queue Entries (Doctor, Nurse, Registration Clerk); Manage Appointments (Registration Clerk);
Manage Cashier Bills + Task: Create new bill (Cashier; no refund/adjust/discount privilege); Edit Encounters (Doctor, Nurse,
Lab Technician). `Authenticated` holds Get Global Properties/Roles/Privileges (upstream O3 default; no module GP holds a
secret today; noted, not tagged).

**Added-back set (v2):** agree with every item. Each was held by High before (gen.py enforces it), each matches a phone
journey, none is an admin privilege. Front desk keeps no attachments/beds; cashier no appointments.

**Edit Encounters for lab (SEC-1305 P3):** agree P3. The lab tech can edit any existing encounter (and, since v1, any obs
via Edit Observations), but only as a signed-in clinical staff member with changedBy audit. Tag text extended. The
Add-side twin (Add Encounters/Add Observations not type-scoped) is new **SEC-1307** (section 4).

**Stock roles:** all 7 upstream stock roles still hold **Get Users**; persona-pharmacist `GET /user/{other}` = 200 (setup
smoke). That keeps **SEC-0401 P1** open (text refreshed with today's holders). `Inventory Reporting` holds **Manage
Scheduler** (no persona today). Both are allow-listed in `verify.py`, not fixed → **SEC-1308 P3** at that allow-list
(docker/, so unscanned). Recommendation: add stock-role rows to the CSV without Get Users / Manage Scheduler after checking
which stock screens look users up. Roles change = human approval.

**`GET /provider/{other}/attribute` = 200 (Get Providers):** acceptable. The only provider attribute on this stack is the
Nostr npub, a public key by design; the nsec is a user property behind Get Users (403 for every non-admin except the stock
roles). Directory breadth is already SEC-0218 (P3). No new tag. If a non-public provider attribute type is ever added, it
needs an attribute-type view privilege.

**SEC-1270 / SEC-1271 decision:**
- **SEC-1271 P1 -> P2** (`shell/buttons.ts:22`). The P1 condition (every staff login ≈ admin) is gone on the live stack and
  in config. Residual production control: the change is not kept yet (ui-tester re-run) and nothing re-checks it (no
  roles-verify gate; Initializer checksum trap after an image re-pin). Back to P1 if TASK-0057 is rolled back.
- **SEC-1270 P1 -> P3** (`messages/messaging.resource.ts:129`). The generic provider-attribute write is now a 404/405-only
  fallback, and `POST /provider/{p}/attribute` is 403 for every non-admin (setup smoke 04:29Z). Residual = dead fallback
  to remove. Back to P1 if TASK-0057 is rolled back.

**Hygiene (not tagged):** `src/distro/agentic-mrs/docker/initializer/roles-tools/` holds a stale v1 `gen.py` /
`effective.json` (no SEC-1305 tag). Setup should delete it or keep it in sync.

## 2. TASK-0058 own-settings endpoint
Files: `MySettingsController.java`, `Bech32.java`, `config.xml`, `MySettingsControllerTest.java`; callers
`resources/session.resource.ts`, `messages/messaging.resource.ts`.

| Check | Result |
|---|---|
| Own user only | **OK.** No user/provider uuid accepted (`onlyFields` → 400 on extra fields). Property path uses `Context.getAuthenticatedUser()`; core `setUserProperty` refuses another user without Edit Users. npub path looks up providers by the authenticated person and re-checks `samePerson` before each save. |
| Whitelist | **OK.** 3 keys (`defaultLocation`, `defaultLocale`, `agenticmrs.nostr.nsec`), value formats enforced (location `[A-Za-z0-9-]{1,38}`, locale, NIP-19 bech32 32-byte with checksum, no mixed case, length cap 120). Non-string values 400. |
| AuthN | **OK.** 401 when unauthenticated (live smoke on both endpoints). No privilege required, by design. |
| Value echo | **OK.** userproperty returns only `{key,set}`; npub returns the public npub and own provider uuids. Errors use the clean envelope (no stack trace). |
| Proxy scope | Each proxy wraps a single call in try/finally (Get Global Properties, Get Provider Attribute Types, Get Providers, Manage Providers). **But** OpenMRS keeps proxy privileges on the `UserContext`, which is per HTTP session, not per thread. A concurrent request on the same session (for example `POST /provider/{other}/attribute` in a loop) can run inside the Manage Providers window and swap a colleague's npub. Not probed live (a race probe would write provider data). → **SEC-1306 P2 AUTHZ** at `saveProvider`. Fix: `Daemon.runInDaemonThread` or a module service with its own narrow check. Core's own `setUserProperty` uses the same pattern for Edit Users (upstream; exploitation also needs Get Users, which staff roles no longer have). |
| CSRF | JSON body required (`@RequestBody SimpleObject`), so a cross-site simple form cannot post it; same posture as the rest of RESTWS. |
| GP `agenticmrsepisodes.nostrAttributeTypeUuid` | Changeable only with Manage Global Properties (admin). OK. |
| SEC-1291 (P2 SECRETS) | Agree. The endpoint still stores the nsec in plaintext (dev custody, same as SEC-0219/0801). |
| SEC-1292 (P3 AUDIT) | Agree. A stolen session can re-key its own provider; key-change alert / pinning (SEC-0400) before production. |

**Phone callers:** `postMine` treats only 404/405 as "endpoint missing"; 400/401/403 are thrown or handled quietly, never
fall back. Fallbacks (`POST /user/{own}` whole map, generic provider attribute) need Edit Users / Manage Providers, so they
fail with 403 for every non-admin. nsec 403 does not re-post the map. SEC-0801 (P2) and SEC-1270 (now P3) stay on the
fallback lines until the fallbacks are removed.

## 3. BUG-0103 auth-guard
Files: `utils/auth-guard.ts`, `utils/reauth.ts`, `components/reauth-sheet.component.tsx`, `screens/login.component.tsx`.

- **Interception scope: correct and narrow.** Only while the URL is under `<spaBase>agenticmrs/`, only same-origin
  `/ws/rest/` and `/ws/fhir2/`, never the session endpoint, only status 401. 403 and every other status pass through. Stock
  O3 pages ("Full system") keep the framework redirect. Idempotent wrap. `SessionEndedError` carries no response body.
- **Login:** the new server re-check before leaving the login page tightens it (a stale cached session no longer skips
  the form). Network failure keeps the old behaviour (offline).
- **Shared phones: yes, it weakens session-expiry handling.** Before, a server session timeout (the only automatic-logoff
  effect today; no client lock-on-inactivity, SEC-0084) sent the phone to the login page. Now the chart stays on screen
  under the sheet, and "Not now" closes the sheet and silences it for 2 minutes. Anyone who picks up the phone can read
  the open chart and the SWR-cached data of earlier screens without signing in. → **SEC-1297 raised P3 -> P2** (automatic
  logoff, 45 CFR 164.312(a)(2)(iii)). Fix options: blur/clear the screen and SWR cache behind the sheet, or remove "Not now"
  for `session` and keep only the unsaved form state. A different user signing in over the form is SEC-1290 (P3, kept).

## 4. Lane C privilege map
Files: `shell/button-privileges.ts`, `shell/buttons.ts` (`useShowButton`), `utils/errors.ts`.

- Display only, as stated. Every mapped privilege is the one the server's service layer checks (Add Orders, Edit
  Conditions, Manage Queue Entries, Manage Appointments, Create Attachments, Manage Concepts/Locations, ...). The live smoke
  confirms the server refuses the narrowed roles (lab tech `POST /order` 403, `POST /provider/{p}/attribute` 403, etc.).
  Unknown privileges = shown is fine, because the server still decides.
- `isPermissionDenied` excludes 401 correctly; `isForbidden` still counts 401 for read messages (display only).
- **One place where hiding stands in for a missing server scope:** `NEW_ENCOUNTER` buttons (vitals, notes, forms, typed
  results, immunization, ward admit/transfer/discharge) and `patient.photo`. Core Add Encounters / Add Observations are not
  scoped by encounter type, so the lab tech can post a clinician note, vitals or an ADT encounter over REST, and front desk
  (Add Observations for the ID photo) can post any obs. The persona matrix hides these buttons, but the server would accept
  them. → **SEC-1307 P3 AUTHZ** at `NEW_ENCOUNTER`. Fix: EncounterType edit privileges per type (Initializer) or module
  endpoints. Same class as SEC-1305. Not P2: signed-in clinical staff, creator audited, no privilege escalation beyond
  chart writes.
- `lab.enterResults` is hidden for nurses (no Edit Orders), but the server would accept their result save (Edit Encounters
  + Add Observations). This is a workflow choice, not a safety gap.

## 5. SEC-1305 and the register gap (SEC-0482)
SEC-1305 (P3 AUTHZ, `docker/initializer/roles-tools/gen.py:23`) and new SEC-1308 (P3 AUTHZ,
`docker/initializer/roles-tools/verify.py:68`) are in `docker/`. `sec_tags.py` does not scan `docker/`, so neither is in
`docs/security/register.md`, and `make gates-prod` cannot see them. I did not change the gate (gate change = owner
approval). They are recorded here and in threat model §13g.

## Tags changed
| Id | Change | Where |
|---|---|---|
| SEC-1270 | P1 -> **P3**, reworded (dead fallback) | `src/frontend/esm-agenticmrs-ui/src/messages/messaging.resource.ts:129` |
| SEC-1271 | P1 -> **P2**, reworded (not kept, no gate) | `src/frontend/esm-agenticmrs-ui/src/shell/buttons.ts:22` |
| SEC-1297 | P3 -> **P2**, reworded ("Not now", cache) | `src/frontend/esm-agenticmrs-ui/src/utils/auth-guard.ts:22` |
| SEC-0401 | text only (current Get Users holders), P1 kept | `messages/messaging.resource.ts:21` |
| SEC-1306 | **new P2 AUTHZ** (session-scoped proxy privilege) | `src/backend-modules/agenticmrs-episodes/omod/.../MySettingsController.java` (`saveProvider`) |
| SEC-1307 | **new P3 AUTHZ** (encounter types not scoped) | `src/frontend/esm-agenticmrs-ui/src/shell/button-privileges.ts` (`NEW_ENCOUNTER`) |
| SEC-1305 | text only, P3 kept (unscanned) | `docker/initializer/roles-tools/gen.py:23` |
| SEC-1308 | **new P3 AUTHZ** (stock-role allow-list; unscanned) | `docker/initializer/roles-tools/verify.py:68` |

Ids SEC-1306..1308 were chosen after grepping the whole tree (`--next-id` needed approval in this session).

## Scanners and gates
| Check | Result |
|---|---|
| `make register` | before: 113 open (P1 5 · P2 70 · P3 33 · P4 5). **After: 115 open (P1 3 · P2 73 · P3 34 · P4 5).** SEC-1305/1308 not counted (docker/). |
| `harness/gates/sec-tags.sh` | 115 tags, 0 problems |
| `make gates` | 7 pass, 4 skip (e2e, a11y, visual, x12), 0 fail. phi-scan ok (1241 files). |
| `verify.py` re-run (after comment edit) | RESULT OK, 14/14 MATCH |

## Blocked (needs a human)
- **SEC-0482:** widen the SEC-tag scan to `docker/` (SEC-1305, SEC-1308 and the earlier unscanned ids). Gate change.
- **Roles-verify gate** (SEC-1271 residual): wire `verify.py` (plus a REST dump step) into `make gates-prod`. Gate change.
- **Stock roles** (SEC-0401 P1, SEC-1308): remove Get Users / Manage Scheduler. Roles change.
- **TASK-0057 keep/rollback:** if rolled back, SEC-1270 and SEC-1271 go back to P1.

## Handoffs (fixes belong to the owning agents)
- **schema:** SEC-1306: run the npub save outside the session proxy (Daemon thread or module service). SEC-1305/1307:
  a lab result-save endpoint or encounter-type privileges.
- **humanizer:** SEC-1297: clear/blur the screen and SWR cache behind the sheet on `session`, or remove "Not now" there.
  SEC-1270/SEC-0801: remove the 404/405 fallbacks once TASK-0058 is kept.
- **setup:** SEC-1308 stock-role rows (after approval); delete or sync the stale `src/distro/agentic-mrs/docker/initializer/roles-tools/` copy; roles-verify target.
- **ui-tester:** the persona re-run decides keep/rollback for TASK-0057.

## Addendum (later 2026-12-17): TASK-0057 rolled back
**Trigger.** ui-tester re-run: 3 × S1 (BUG-0110 front desk cannot start visits: Get Admission Locations; BUG-0111 no
non-admin can end a visit: Edit Admission Locations / Assign Beds; BUG-0112 lab tech cannot save results: Get Admission
Locations). Setup fast rollback, UTC 2026-12-18 05:34-05:40Z: 10 roles restored to `live-roles-20261216.json` (28/28
MATCH), non-admin roles inherit `Privilege Level: High` again (session privileges 305-307), 4 new roles emptied (inert;
core 2.9 cannot retire roles), roles mount removed, CSV renamed `agenticmrs-roles.csv.v2-rolledback` (not loaded).
TASK-0058 endpoints still deployed (401 unauthenticated). Not re-probed by me (read of TASK-0057 Progress, BUG-0111).

**Tag changes (comment lines only):**
| Id | Change | Where |
|---|---|---|
| SEC-1270 | P3 -> **P1**, reworded: TASK-0058 endpoint live and used by the phone, but every non-admin holds Manage Providers again, so `POST /provider/{other}/attribute` is open over REST | `src/frontend/esm-agenticmrs-ui/src/messages/messaging.resource.ts` (fallback) |
| SEC-1271 | P2 -> **P1**, reworded: rollback, High inheritance back, v3 + roles-verify gate as fix | `src/frontend/esm-agenticmrs-ui/src/shell/buttons.ts` |
| SEC-0401 | text only (Get Users holders = every non-admin via High + stock roles), P1 kept | `messages/messaging.resource.ts:21` |
| SEC-1307 | text only, P3 kept: applies to narrowed roles (v3); today the breadth is SEC-1271 | `shell/button-privileges.ts` |
| SEC-1305 | text only, P3 kept: applies to v3 (v2 CSV not loaded) | `docker/initializer/roles-tools/gen.py` (unscanned) |
| SEC-1308 | text only, P3 kept: still true (stock roles untouched by v2 and rollback) | `docker/initializer/roles-tools/verify.py` (unscanned) |

Not severity-raised: SEC-1307 / SEC-1305 (no P1 by themselves; the P1 condition is fully captured by SEC-1271, avoid
double counting). SEC-1306 P2 is unchanged and now matters less only in practice (staff hold Manage Providers outright),
not in principle: keep it for v3.

**Security view on v3** (also in TASK-0057 Progress): support it; every v3 grant was in High, so v3 is still a strict
narrowing of today's state and should not wait.
- `Get Admission Locations` on Registers Patients / Writes Clinical Notes / Enters Lab Results: metadata read, no tag.
- `Assign Beds` on the Edit Visits roles: P3 AUTHZ tag at the grant (bed moves by front desk / therapist over REST; audited).
- `Edit Admission Locations` on the Edit Visits roles: accept for dev only, **P2 AUTHZ tag at the grant** (ward/bed-layout
  configuration privilege handed to clinical and front-desk staff to satisfy the bed-management advice on visit end).
  Production fix: server-side end-visit / bed-release path with its own narrow check in a daemon or module service (not a
  session proxy, SEC-1306), or the advice skips visits without a bed assignment; then remove the privilege.
- Never add a forbidden privilege (Manage Providers, Edit Users, Get Users, Manage Roles/GPs/Modules/Scheduler) to fix a
  journey; that needs a module endpoint. Re-run `verify.py` + persona journeys; assign roles by uuid (name trap).
- SEC-1270 can return to P3 and SEC-1271 to P2 only after v3 is applied and re-verified live, as on 2026-12-17.

**Gates:** `make register` 115 open (**P1 5** · P2 72 · P3 33 · P4 5; was P1 3 · P2 73 · P3 34); sec-tags 115 tags, 0
problems; `make gates` 7 pass, 4 skip, 0 fail (phi-scan ok, 1268 files). Threat model §13g rows and §14 updated.

**Blocked (human):** the v3 apply decision (roles = human approval; owner approval of 2026-12-16 covers least privilege,
but Edit Admission Locations on staff is a new risk acceptance for dev, so log it in DEFERRED for the owner).
