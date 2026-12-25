# SEC-REVIEW 2026-12-24: credentialing (episodes 1.8.1, ai-gateway credential-extract, roles v12), account tool, SEC-1594

- **Reviewer:** security agent. I wrote none of this code. No real PHI seen (fictitious roster, synthetic documents and personas only).
- **Scope:** TASK-0077 (`CredentialingController`, `api/credentialing/*`, `credentialing/*` entities, phone `src/credentialing/` +
  `resources/credentialing.resource.ts`, `docker/ai-gateway/app/credextract.py` + `server.py` route + config, nginx locations),
  TASK-0076 (`src/ops/accounts/amrs_accounts.py`), roles v12 CSV / gen_v4 diff, TASK-0069 "SEC-1594 tests" (smoke_v14), and the
  two agent reports (Nostr key in GET /session, runtime encryption key in a session log).
- **Method:** source review; read-only live probes (GET only, Basic auth as the synthetic persona logins; the only write is core's
  own `lastLoginTimestamp` user property on sign-in, as in every smoke); evidence in `tests/e2e/artifacts/setup-task0077-1.8.1/`
  and `setup-sec1594/`. No data, roles or containers changed. `make gates` / kb-sync not run (ui-tester run live).
- **Product files changed:** SEC comments only.

| Part | Verdict |
|---|---|
| Credentialing 1.8.1 + phone bundle `0d2b5d03cc36` + `/v1/credential-extract` (dev, synthetic data) | **GO for dev.** Access control holds on every path. 1 new P2 (audit history), no new P1 |
| Account tool (dev) | **GO for dev.** SEC-1624 **P1 confirmed** for production |
| Roles v12 | **GO.** Only the System Administrator row changed (+ View / Manage Credentials) |
| SEC-1594 | **Narrowed**: the bypass part is closed. What is left is P3 LOGGING (fhir2 500 with exception text) plus one untested legacy screen |
| Production | **NO-GO** (unchanged): 4 open P1, 101 open P2 |

## Live access probe (read-only, 2026-12-24)
Paths: `config`, `providers`, `alerts`, `credential?provider=x`, `document/<zero uuid>/file`, `reference/<zero uuid>/mailto`,
`document/..%2F..%2Fetc%2Fpasswd/file`, `document/..%252F../file`.

| Login | Result |
|---|---|
| anonymous | 401 on all six; traversal 400 (Tomcat refuses encoded slashes before the app) |
| doctor, nurse, midlevel, pharmacist, lab_tech, clerk, persona-noaccess, persona-therapist | **403** on all six; traversal 400 |
| persona-clinicadmin, super_admin | 200 / 200 / 200, 404 on unknown uuids; traversal 400 |

persona-clinicadmin (Organizational: System Administrator, 318 privileges) holds View + Manage Credentials, as the owner approved
for "admin". It also holds Manage Providers, Manage Global Properties, Get Users and Edit User Passwords, so the SEC-1775 proxy
gives it nothing it lacks today. smoke_cred (setup, 35/35) already covered nurse upload / download / extraction / credential-extract = 403.

## Answers to the questions asked
| Question | Answer |
|---|---|
| Access check on every path, including download and extraction accept? | **Yes.** Every service method has `@Authorized` (View; writes View + Manage, `requireAll`) and calls `require()` again inside. The controller reaches data only through the service. Download = `loadDocument` (View) + `readDocument` (View). Extraction accept = Manage, `accepted:true` required. Mailto = Manage. Upload calls `checkCanManage()` before it reads the multipart (but see SEC-1781) |
| Path traversal / file storage | **Safe.** Path = `<provider uuid>/<doc uuid>.<ext>` from server values (regex `[0-9A-Za-z-]{1,40}`), canonical-path check under the root, temp file + atomic move, 700 / 600. The client file name is used for display and `Content-Disposition` only (folders, quotes, `;`, `\`, control chars stripped; Tomcat blanks chars > 0xFF). Gap: the root itself comes from a GP with no constraint (**SEC-1782**, P3) |
| Magic bytes | PDF `%PDF-`, JPEG `FF D8 FF`, PNG 8-byte signature, checked on the bytes, not the name or declared type (module and gateway). Polyglots / active content are not scanned (SEC-1772, P2, unchanged). The phone's PDF "View" via `blob:` skips the server's CSP sandbox (**SEC-1785**, P4) |
| mailto header injection | **Not possible.** The address must match one plain address. Placeholders are stripped of control chars and the subject is folded to one line. Every part is percent-encoded (server `Mailto.href`, and the phone rebuilds with `encodeURIComponent`). The phone refuses an href that does not start with `mailto:`. The server sends nothing. SEC-1773 (P3, template content / sender account) unchanged |
| Provider attribute sync (SEC-1775) | Proxy Manage Providers + Get Providers is added for one `saveProvider` call and removed in `finally`. Only the configured summary attributes are set. No escalation today (see above). Keep P3 until a credentialer persona exists; then replace the proxy with a daemon / module-scoped write |
| Audit gaps | Reads / downloads: SEC-1774 (P2, unchanged). **New SEC-1780 (P2):** writes overwrite values in place, so there is no history of status / expiry / number changes, and credentialing standards need that history. AI provenance is client-asserted (**SEC-1784**, P4) |
| ai-gateway credential-extract | Manage Credentials check fails closed. Content-Type must be pdf / jpeg / png (a CORS preflight is needed, so no CSRF form). Body ≤ 10 MB. Images are re-encoded. PDF text goes between random markers, and every value is grounded in it. Scope rules are in code. The log holds counts and fixed words only (`log()` meta). Poppler runs with CPU 20 s / AS 1 GB / FSIZE 0 / core 0, 20 s timeout, pipes, cwd `/`, minimal env, no sandbox (SEC-1595). New **SEC-1788** (P4): `preexec_fn` in a threaded server, and unbounded stdout capture in the parent. Claude Code: the document goes on stdin, with no tools, MCP, settings or session (SEC-1598 P1 for production, unchanged) |
| nginx (SEC-1776) | Both exact locations keep the body in memory (buffer = max). Widened SEC-1776 to cover the 10 MB `/v1/credential-extract` location too. It sits in `docker/`, outside the scan, so it is recorded in threat model §12 |
| SEC-1624: is it a real P1? | **Yes, P1 confirmed.** Setup's live evidence: retired users' existing cookie sessions kept `authenticated=true` and `GET /patient` 200, and a moved user kept the old role. Core keeps the `User` (and its roles) in the HTTP session and refreshes it only for the user's own saves. That is PHI access after termination (HIPAA 164.308(a)(3)(ii)(C)), and phone polling keeps the session alive. A Basic-auth re-login is refused (the login query filters retired), so only existing sessions are affected. Interim control: restart the backend for a same-day leaver. Fix: a session-revoke filter (users.retired / role-change epoch), schema handoff |
| SEC-1620..1625 | 1620 P2, 1621 P2, 1622 P2, 1623 P2, 1625 P3: confirmed as tagged. Credentials are a 600 file or env, never printed. https is required off localhost (urllib verifies certificates). The audit log is 600 with a hash chain and redacts keys containing "password". The SQL reader uses regex-checked uuids and int-cast ids. New **SEC-1789** (P3): the tool reads every user's full userProperties (incl. Nostr keys) and writes the whole map back (read-modify-write race) |
| Roles v12 | CSV diff = 1 line, Organizational: System Administrator, `+{View Credentials, Manage Credentials}`, nothing removed. Offline dryrun: all other logins unchanged (doctor 103, nurse 90, midlevel 103, pharmacist 78, lab_tech 75, clerk 88); super_admin and persona-clinicadmin 316 → 318. Any future System Administrator account therefore sees all staff credentialing PII. That is the owner's decision, so no tag |
| SEC-1594 | smoke_v14 35/35 on a throw-away clone of 1.7.10: fhir2 DELETE (doctor refused by privilege, admin refused by MarFlushGuard), 2-4 concurrent nested edits, entered-in-error races, merge (refused by core / MarGuard, rolled back), patient void / REST unvoid. No bypass. **Narrowed** to P3 LOGGING: fhir2 refusals = 500 with `HAPI-0389` + `org.openmrs.api.ValidationException` / `APIAuthenticationException` (CWE-209, like SEC-1421); legacy `unvoidPatient` screen untested. Not closed: the 500 text is still live |
| Nostr key in GET /session | Confirmed live, and it is wider than the dev admin: the default `/session` rep returns all userProperties, so every key holder gets their own `agenticmrs.nostr.nsec` in each session response (admin, lab_tech, clerk, test-clinician-a/-b; doctor / nurse / midlevel / pharmacist / clinicadmin / super_admin have no key). Dev keys sit in 21 git-ignored Playwright trace files and 14 local agent session logs. No tracked file holds one (only the BIP-340 test vector in `nostr.test.ts`). **New SEC-1786 (P2 SECRETS)**, an extra leak path on top of SEC-1291 / 0213 / 0219 / 0401 |
| Runtime encryption key in a session log | Confirmed: 1 local subagent log holds `encryption.key` / `encryption.vector` (values not read by me). The file is in the backend volume, not the repo; nothing committed. Dev key, synthetic data. **New SEC-1787 (P3 SECRETS)** on the compose backend service (outside the scan → §12): fresh key per deployment, keep runtime properties out of agent reach (deny rule like `.env`) |

## Tags
**New (10):**
| SEC | Sev | Where | What |
|---|---|---|---|
| SEC-1780 | P2 AUDIT | `CredentialingServiceImpl.saveCredential` | writes overwrite values; no change history |
| SEC-1786 | P2 SECRETS | `messaging.resource.ts` `useMyIdentity` | nsec in every GET /session of a key holder |
| SEC-1781 | P3 PHI-AT-REST | `CredentialingController.upload` | multipart spooled to Tomcat temp before the privilege check, anonymous included |
| SEC-1782 | P3 INPUT | `CredentialingServiceImpl.storeRoot` | store root from an unconstrained GP |
| SEC-1787 | P3 SECRETS | `docker/compose.agenticmrs.yml` backend (§12) | dev runtime encryption key printed to an agent log |
| SEC-1789 | P3 SECRETS | `amrs_accounts.py` `open_work` | full userProperties read (all nsecs) + read-modify-write |
| SEC-1783 | P4 LOGGING | `CredentialingServiceImpl.readDocument` | storage path in the download error body |
| SEC-1784 | P4 AI-OUTPUT | `CredentialingServiceImpl.acceptExtraction` | AI provenance client-asserted |
| SEC-1785 | P4 INPUT | `staff-detail.component.tsx` PDF View | blob: view skips the CSP sandbox |
| SEC-1788 | P4 INPUT | `credextract.py` `_poppler` (§12) | preexec_fn in threads, unbounded stdout |

**Changed:** SEC-1594 P3 AUTHZ → P3 LOGGING (narrowed; text rewritten); SEC-1776 text widened to the extract location;
SEC-1624 text notes "P1 confirmed by security".
**Rechecked, unchanged:** SEC-1595 (P2), 1596 (P3), 1597 (P3), 1598 (**P1**), 1599 (P2), 1600 (P2), 1610 (P2), 1770 (P2),
1771 (P2: voided files stay on disk, confirmed live by setup), 1772 (P2), 1773 (P3), 1774 (P2), 1775 (P3), 1620..1623 (P2), 1625 (P3).
**Closed:** none.

## Register
`make register`: **179 open (P1 4, P2 101, P3 59, P4 15)**, 0 problems. `sec-tags.sh`: 0 problems. `phi-scan.sh`: ok (2376 files).
The 4 P1 are SEC-0216, SEC-0219, SEC-1484 and SEC-1624, all in the register. Tags outside the scan (SEC-1595..1600, 1776, 1787, 1788)
are recorded in threat model §12. `--next-id` still returns SEC-1776, which is already used in docker/, so the new ids start at SEC-1780.
Threat model: new §13p (credentialing + account tool), §12 rows, §13n SEC-1594 row updated.
The packaged copy `src/distro/agentic-mrs/` is not refreshed. That happens on the next publish.

## Handoffs
- **schema:** SEC-1624 session revoke (filter on users.retired / role epoch; P1). SEC-1780 revision rows. SEC-1781 refuse
  unprivileged multipart before parsing. SEC-1782 pin the store root. SEC-1783 fixed error text. SEC-1784 gateway-signed
  extraction token. SEC-1594 map fhir2 refusals to 400.
- **setup:** SEC-1787 (fresh key outside dev, deny agents read of runtime properties, never `cat` it). SEC-1788. SEC-1776
  rate limits. SEC-1781 resolver in-memory size or tmpfs. SEC-1789. Add the legacy `unvoidPatient` case to smoke_v14.
  Purge dev keys from old Playwright traces when convenient (git-ignored, dev keys).
- **humanizer:** SEC-1785. SEC-1786: stop reading the nsec from /session when device custody lands (with SEC-0219).
- **owner (human):** SEC-1624 is P1 and must be fixed, not accepted, before production. SEC-1598 stays P1: production must use the
  local engine or an approved provider. No risk acceptance is proposed in this review. No real-PHI exposure suspected.

## Humanizer follow-up (2026-12-24, phone only; not built or deployed)
- **SEC-1785 closed (tag removed).** `staff-detail.component.tsx` `DocumentSheet`: a PDF gets no in-app View and no `blob:`
  URL. Download (the auth-only `/document/{uuid}/file`, served `attachment` + `Content-Security-Policy: sandbox`) is the
  one primary tap, and the phone's own file viewer opens it. Images still preview in the sheet as an `<img>`, which never
  runs content. A sandboxed iframe was not used because the server answers `attachment`, so an iframe would only download.
- **SEC-1610 narrowed (P2 kept).** Image preview URLs are held through `holdDocumentUrl` / `releaseDocumentUrl` and revoked on
  close. New `forgetCredentialingData()` (credentialing.resource.ts) runs from `signOut()`: it revokes every preview URL
  and drops the credentialing SWR cache entries. The tag now covers only what the browser can't control: the downloaded
  copy in the phone's Downloads folder, plus the device policy.
- **SEC-1786 narrowed (P2 kept, owner now schema + humanizer).** The phone does need the secret key: NIP-17/59 sign, seal and
  unwrap every DM on the device (`nostr.ts` `sealMessage` / `openWrap`, and the background `MessagingConnector` for the
  unread badge). A public key can't do this, so going pubkey-only isn't possible. Done on the phone: `Identity` no longer
  carries an `nsec` text copy (bytes only, and a test checks this). `encodeNsec()` runs only for the one save of a new key.
  Nothing logs it (no console calls in `src/messages`). `messagesStore.stop()` and the sign-out reload drop it.
  `unread.ts` checks only that the key is present, without decoding it.
- **Handoff schema (SEC-1786), no server code changed:** (1) Move the key out of `userProperties` into a module-owned
  store (own table or encrypted per-user row), and add `GET /agenticmrs/me/messaging-key` (own user only, `Cache-Control:
  no-store`). The phone then fetches it only when the relay starts, instead of reading it from `/session`.
  `POST /agenticmrs/me/userproperty` should then refuse `agenticmrs.nostr.nsec`, and a one-time migration moves the
  existing values. (2) Or, as the interim step: a module servlet filter / `SessionController` rep override that removes
  secret-like keys (`agenticmrs.nostr.nsec`, `*.secret`) from `userProperties` in `GET /session` and `GET /user` reps. This
  also covers `session.resource.ts` `fetchDefaultLocation` / `saveDefaultLocation` (`custom:(user:(uuid,userProperties))`),
  which reads the whole map to get `defaultLocation`. Add `GET /agenticmrs/me/userproperty?key=defaultLocation` so that
  read stops too. When (1) or (2) lands, the humanizer switches `useMyIdentity` / `hasMessagingKey` to the new endpoint
  or flag. Production custody is still the device keystore / NIP-46 (SEC-0219).
- **Copy:** `fileUnreadable` → "The file couldn't be read. Choose it again and try again." (`issueText`, en.json appended).
- Checks: tsc 0 errors; jest 153/153 suites, 2071/2071 tests (node:20-bookworm-slim). `sec-tags.sh` 178 tags, 0 problems.
  `make register` / `make gates` not run (ui-tester live), so the register and the threat model §13p row for SEC-1785 still
  need refreshing by security.

## Setup follow-up (2026-12-24, owner: "keep going and address issues as above")
The setup agent fixed or narrowed the setup items from the handoffs. Security still has to confirm them (author ≠ reviewer).
Everything is staged only. No live container was restarted or recreated and the live DB was not written, because a
ui-tester run was live.

| SEC | Was | Now | Files |
|---|---|---|---|
| SEC-1788 | P4 INPUT | **Tag removed (fixed).** `_poppler` runs through the new `app/childproc.py`. A `python -I -S` wrapper sets the CPU / AS / FSIZE 0 / core 0 limits, restores SIGPIPE / SIGXFSZ to their defaults and exec()s the tool, so there is no preexec_fn. The child gets its own session and the whole group is killed on timeout. stdout is read with a byte cap (`pdf.max_output_mb`, 16 MB) and the child is killed past it, which gives `invalid_document`. stderr goes to one /dev/null fd opened at import | `docker/ai-gateway/app/childproc.py`, `credextract.py`, `config.yaml` |
| SEC-1599 | P2 AUTHZ | **Narrowed** (stays P2). Each call writes one `credential_extract_audit` line: user uuid, ts, sha256, bytes, status and result, with no content. Refusals (403 / 415 / 413 / 400) are audited too. Per-address and per-session limits are in nginx (below). Still open: the audit goes to the stdout log only (no hash chain, not off-host), there is no per-user quota in the gateway, and the session is cached (SEC-0122) | `server.py` |
| SEC-1776 | P3 INPUT | **Narrowed.** On both document locations: `limit_req` 20/min per session (JSESSIONID, or the address when there is no cookie) with burst 10, 60/min per address with burst 30, `limit_conn` 4 per address, and 429 on refusal. Zones are at http level in `agenticmrs-default.conf.template`. `nginx -t` passed in a throw-away container of the pinned gateway image. Still open: the body is read before auth, the session key is chosen by the client, and clients can share one address behind the docker proxy | `docker/gateway/agenticmrs-default.conf.template`, `agenticmrs-locations.inc.template` |
| SEC-1598 | **P1** PHI-IN-TRANSIT | **Gate added** (stays P1 for production). `extract()` drops every cloud provider (`providers.cloud`, any `runner: claude-code`, or `cloud: true`) unless `features.credential_extract.allow_cloud_for_staff_pii` is exactly `true`. If nothing is left, nothing is sent and the call answers `reason: cloud_not_allowed`. Under `AGENTICMRS_ENV=production` only `production_allow_cloud_for_staff_pii` counts, and it is absent, so the call is refused. The dev `config.yaml` sets the dev key to true, with a comment. Tests: CloudGate (5) | `credextract.py`, `config.yaml` |
| SEC-1789 | P3 SECRETS | **Narrowed.** `find_users` no longer asks for `userProperties`. `move` and `--strip-roles` POST `{"roles": [...]}` only: core REST replaces the whole map (`User.setUserProperties`), so a single-key write is impossible over REST and the tool never sends a map for an existing user. The approval text is in the audit log, and `add` still sets it on the new user. With `AMRS_ACCOUNTS_SQL_CMD`, open-work reads only the two `user_property` keys. Still open: the REST fallback (no SQL reader) still reads full maps (kept in memory, only 2 keys used) | `src/ops/accounts/amrs_accounts.py`, tests, runbook |
| SEC-1624 | **P1** AUTHZ | Tool side only (unchanged P1). After `retire` / `move`, the tool calls `POST /ws/rest/v1/agenticmrs/accounts/{userUuid}/revoke-sessions`. On 404 / 405 / 501 (episodes before 1.8.2) or an error, it prints a WARNING with the backend-restart step and records `sessionsRevoked` in the audit | `amrs_accounts.py` |
| SEC-1787 | P3 SECRETS | **Narrowed.** `make rotate-dev-key` (`docker/rotate-dev-key.sh`) writes a new 16-byte key and vector. The file goes container → pipe → container and no value is printed. A `.bak-<UTC>` copy (mode 600) stays in the volume. The script refuses when `AGENTICMRS_ENV=production`, while a Playwright container runs, or while TOTP secrets exist (without `--force`). The runbook `docs/ops/secrets-rotation.md` covers impact: only authentication-module TOTP secrets use the key, and there are 0 in the dev DB (count-only SELECT). **Not run against live** (ui-tester live). It was run on the throw-away clone (see TASK-0069) | `docker/rotate-dev-key.sh`, `Makefile`, `docs/ops/secrets-rotation.md`, compose tag |
| SEC-1781 | P3 PHI-AT-REST | **Resolver side staged.** The resolver is core's `CommonsMultipartResolver` in `openmrs-servlet.xml` inside `openmrs-web.jar` (maxUploadSize 75 MB, maxInMemorySize = commons default 10 KB). It is not a config file, and changing it means editing core (not allowed) or adding a module bean that would affect every upload. Instead the backend gets a tmpfs for `/usr/local/tomcat/work` (256m; holds the spool dir `work/Catalina/localhost/openmrs`) and `/usr/local/tomcat/temp` (64m), so a spooled part stays in RAM. No limit changes: attachment 6 MB (nginx) / 5 MB (module) and credentialing 11 MB are both under 75 MB. `/v1/transcribe` goes to ai-gateway (nginx 4 MB in memory), not to this resolver. The tag in `CredentialingController` is unchanged (schema's file). Once the backend is recreated, its text should say the spool is RAM-backed. Still open: the multipart is parsed before the privilege check (schema) | `docker/compose.agenticmrs.yml` |
| SEC-1594 | P3 LOGGING | Legacy `unvoidPatient` case added to smoke_v14 (P3 / P4) and run on a fresh clone. Results are in TASK-0069 | `docker/initializer/roles-tools/smoke_v14.py`, `clone_stack.sh` (absolute omod path) |

Threat model §12 / §13p rows were updated to match. `make register` was not run (deploy-time, with gates).

## Schema follow-up (2026-12-24, episodes 1.8.2; built + tested, not deployed)
I authored these fixes, so security reviews them independently. ADR 0020 (draft). Details and deploy notes are in TASK-0077 "1.8.2".
| SEC | Result |
|---|---|
| SEC-1624 (P1) | Server fix in the module: `SessionRevokeFilter` (retired / roles / auth epoch, 10 s cache, 401) + `POST /agenticmrs/accounts/{userUuid}/revoke-sessions` (Edit Users). The tag stays in `amrs_accounts.py` (setup's file) until the live check |
| SEC-1780 (P2) | Fixed, tag removed: `agenticmrs_credential_history` (append only) + `GET .../{credential,application,reference,document}/{uuid}/history` |
| SEC-1781 (P3) | Not fixable in the module (core `MultipartFilter` runs before every module filter); tag narrowed, owner setup (nginx `auth_request` / tmpfs) |
| SEC-1782 (P3) | Fixed, tag removed: store root inside the app data dir (canonical path), GP save refused (`StorageDirGuard`), start-up log |
| SEC-1783 (P4) | Fixed, tag removed: fixed download error text, no cause |
| SEC-1784 (P4) | Fixed, tag removed: the server computes kept / notKept against the saved credential; the gateway sha256 must equal the document's |
| SEC-1594 | P3 → P4: `FhirRefusalInterceptor` (fhir2 `@FhirInterceptor`) maps to 400 / 403 without internals; left = live check + legacy unvoidPatient (setup) |
| SEC-1786 (P2) | Server part: `UserPropertyRedactionFilter` (session / user JSON, every caller), `GET /agenticmrs/me/messaging-key` (no-store), `GET /agenticmrs/me/userproperty?key=`, `SecretUserPropertyGuard`. Tag is humanizer's (phone switch). New **SEC-1790** (P2 SECRETS): key still in `user_property` |
Tests: 613 / 613 (api 434, omod 128, integration 51; includes the BUG-0380 / BUG-0383 fixes). `make register` / gates not run (ui-tester live), so the register still needs
refreshing for SEC-1780 / 1782 / 1783 / 1784 (closed), SEC-1594 / 1781 (narrowed) and SEC-1790 (new).


## Recheck after 1.8.2 (security, 2026-12-24 18:24-18:45Z; episodes 1.8.2, bundle 450426048f38, ai-gateway + gateway reloaded, dev key rotated)
Independent of the authors (setup / schema / humanizer). Live REST as persona logins and two GENERATED users only
(`test-secrecheck-182`, `test-secrecheck-ai-182`, created, moved / retired / revoked, then purged with their persons: 204 / 204,
0 users left). No role definition, container or config changed; GET-only otherwise (plus core's own `lastLoginTimestamp`).
Secrets were never printed (key compared in memory / by sha256 prefix). Evidence and probe scripts:
`tests/e2e/artifacts/security-recheck-1.8.2/`. `make gates` / kb-sync not run (ui-tester live).

| Part | Verdict |
|---|---|
| SEC-1624 session revoke | **P1 closed.** 47/47 live. Residue tagged **P2** on `SessionRevokeFilter.mismatch` (tag removed from `amrs_accounts.py`) |
| SEC-1786 / 1790 | `/session`, `/user` (default, full, custom, any depth) on the normal paths: no key. `me/messaging-key`: own only, `no-store` + `Pragma: no-cache`, no CORS echo, anonymous 401. **But the filter is bypassable: new SEC-1798 (P1)** |
| Closed tags 1780, 1782, 1783, 1785, 1788 | **Confirmed closed** |
| SEC-1784 | Fix is real but the gap is not gone: **re-tagged P4 (narrowed)** |
| Production | **NO-GO**: 4 open P1, 102 open P2 in the register (+ SEC-1598 P1 and others in docker/, outside the scan, SEC-0482) |

### SEC-1624 live (synthetic user, `recheck_1624.py`, `sec1624.jsonl`)
- Baseline: the nurse cookie reaches every path. Then for each action, one cookie per path, opened before the action:
  - **revoke-sessions** (super_admin 200; doctor 403; anonymous 401): first request = **401 `agenticmrs.session.revoked`** on
    `/ws/rest/v1/patient`, module REST `agenticmrs/me/userproperty`, `/ws/fhir2/R4/Patient`, `/ws/fhir2/R4/Observation`;
    **302 to `/openmrs/`** on legacy `index.htm`, `admin/index.htm`, `complexObsServlet`, `dwr/...`. Every cookie dead after.
  - **move** (core `POST /user` roles → Pharmacist): the old cookie still works right after the change (documented window);
    the polled session ended at **10.1 s**; all 8 paths ended after the window.
  - **retire** (core `DELETE /user`): ended at **10.2 s**; all 8 paths ended.
- Basic auth: old cookie + Basic header = 401 revoked (the session check runs first). Basic only after revoke = 200 (by design:
  revoke is not disable). Basic only after move = the NEW role only. Basic only after retire: REST `authenticated false`, fhir2 401.
- Coverage: `ModuleFilter` is `/*` (REQUEST) in core web.xml, and fhir2 (a forwarding filter) is covered (confirmed live).
  `/openmrs/spa/*` is static (frontend nginx, no session, no data).
- ai-gateway (`recheck_ai.py`): a revoked cookie still passes `/agenticmrs-ai/v1/status` for **30.2 s** (session cache, SEC-0122 P3).
- Residue (source review), now **SEC-1624 P2 AUTHZ** (P1 → P2, security's own call): only DIRECT roles are compared. A runtime edit
  of a role (privileges removed, inherited roles changed in the legacy UI or REST `/role`) never reaches open sessions. The session's
  `User` keeps its detached `Role` objects and their privileges until the next sign-in. Not live-tested (role edits not allowed in
  this run). Also: the 10 s cache, ai-gateway 30 s, fail-open on a DB error, and the leaver's Nostr key still works on the open
  relay (SEC-0210 / 0219). Before production: a role-definition epoch (or per-request role refresh), a revoke on role edits, and
  a shorter ai-gateway cache.

### SEC-1786 / 1790 (`recheck_1786.py`, `recheck_nested.py`; key holder persona-therapist, plus admin / clerk keys)
- PASS: `session` (default, `v=full`, custom `user:(userProperties)`, `user:full`), `user/{uuid}` (default, full, custom, trailing
  `/`, `//`, `;x=1`), and `user?v=full` / `q=` for holder and super_admin: no key name, no `nsec1…`, no holder value. Non-JSON
  (`Accept: application/xml`) with a key = 500 (refused). A holder gets 403 on `/user`. fhir2 Practitioner / Person: no key.
- **FAIL → new SEC-1798 (P1 SECRETS)** on `UserPropertyRedactionFilter.PATHS`. The filter matches the RAW URI only:
  1. Nested user reps on other resources return the full `userProperties` of the creator, nsec included. `location?v=custom:
     (uuid,creator:(userProperties))` and `relationshiptype?v=custom:(uuid,creator:full)` work for **persona-noaccess**.
     `person` / `provider` work for nurse / clerk / lab_tech / doctor. Exposed key holders: the admin user (no username, system
     id admin; it created 22 locations) and clerk. Anonymous gets 401.
  2. Path forms that Spring routes but the regex misses: `/ws/rest/v1/%75ser[/uuid]` and `/user;a=b` give super_admin other
     users' keys (JSON and XML). `/%73ession` and `/session;a=b` give the holder their own key.
  A Nostr secret key opens that user's DMs (which may carry PHI) and lets anyone sign as them. Dev keys and synthetic data only,
  so this is not a real-PHI exposure. Fix (schema): strip secret `userProperties` from every JSON response under `/ws/rest/*`
  (`strip()` already walks the tree), refuse non-JSON bodies with a protected key on every path, then rotate the dev keys.
  SEC-1786 (phone, P2) and SEC-1790 (P2, plaintext `user_property`) unchanged.

### Closed tags
| SEC | Check |
|---|---|
| 1780 | `agenticmrs_credential_history` live (setup: 13 rows, REST = DB); `GET .../credential/{uuid}/history`: nurse / doctor / clerk / noaccess 403, anonymous 401, admins 404 on an unknown uuid; insert-only DAO. **Closed** (reads / downloads stay SEC-1774 P2) |
| 1782 | `allowedStoreRoot` canonical, strictly inside the app data dir, null byte refused; `StorageDirGuard` on all four GP save methods; re-checked on every use, so a case-variant GP name or an Initializer / SQL write still gives `notConfigured`. **Closed** |
| 1783 | One fixed `READ_FAILED` text, no cause. **Closed** |
| 1785 | No `blob:` / `createObjectURL` / iframe in `src/credentialing`; PDF download only; test `SEC-1785` present. **Closed** |
| 1788 | `childproc.py`: wrapper exec sets the limits, no preexec_fn, `start_new_session`, killpg on timeout / overflow, capped `read1` loop, stderr to /dev/null. The live ai-gateway (pid 446340, started 17:49Z) runs from the source dir, and the files are older than the start. **Closed** |
| 1784 | Server now computes kept / notKept (real fix), but engine / model are client text, sha256 is optional and not a gateway token (the client can hash the file itself). **Re-tagged P4 AI-OUTPUT (narrowed)** on `acceptExtraction`: needs a gateway-signed receipt |

### Narrowed tags, checked by hand
| SEC | Result |
|---|---|
| 1594 | fhir2 live, my probe (no writes): privilege refusals 403, unknown 404, OperationOutcome without `HAPI-` or Java names. Setup's 400 on a dose DELETE stands. **Narrowed text, P4 kept**: only the legacy "Restore Patient" (unvoidPatient) 500 page with exception text is left (admin-only, rolled back) |
| 1598 (docker/) | Gate confirmed in code (`cloud_allowed` strict `is True`; prod key only under `AGENTICMRS_ENV=production`). It **fails open** when production forgets that env, and `is_cloud` trusts labels (a "local" provider with an off-host URL is not refused). Text widened. **P1 kept** |
| 1599 (docker/) | Audit line = user / ts / sha256 / bytes / status / result, no content; refusals audited. Unchanged **P2** (stdout only, per-IP limit, cached session) |
| 1610 | Phone: image previews held / released, `forgetCredentialingData()` on sign-out; the Downloads copy is outside app control. Unchanged **P2** |
| 1776 (docker/) | Rendered conf.d live: zones at http level, both exact locations limited, the h2 listener includes the same `.inc`. Path variants (trailing `/`, `//`, `;param`) fall to `location /openmrs` (nginx default 1 MB, no limit), so the limit caps only the big bodies. Text widened, **P3 kept** |
| 1781 | Backend tmpfs live (`docker inspect`: work 256m, temp 64m). Text narrowed to "unauthenticated bodies reach Tomcat memory", **P3 kept** (needs `auth_request`) |
| 1787 (docker/) | Rotation done; no `.bak` left in the volume; `openmrs-runtime.properties` mode is 644 (covered by "Left"). Values not read. Unchanged **P3** |
| 1789 | `find_users` without `userProperties`, roles-only writes, SQL path reads 2 keys. Unchanged **P3** |

### New
- **SEC-1798 (P1 SECRETS)**: see above. (`--next-id` gave SEC-1791, but schema used it in parallel in `CredentialExpiryRunner`, so this
  one was renumbered.)
- **SEC-1792 (P3 LOGGING)**, episodes `config.xml` (XML comment). Any unmapped REST path of 5+ segments (e.g.
  `/ws/rest/v1/agenticmrs/credentialing/x/y/file`, `/ws/rest/v1/x/y/z/w/v`) answers **HTTP 200** with a serialized Spring exception:
  92 stack frames and "No adapter for handler [UnknownResourceController]". Anonymous callers get it too. This is core
  webservices.rest behaviour, the same class as SEC-1421. Fix in a module filter or the gateway.

### Register
`make register`: **179 open: P1 4, P2 102, P3 59, P4 14** (it includes other agents' parallel tags, e.g. SEC-1791). `sec-tags.sh`
0 problems, `phi-scan.sh` ok (2423 files). The P1s in the register are SEC-0216, SEC-0219, SEC-1484 and **SEC-1798** (SEC-1624 left
P1). Outside the scan (docker/), SEC-1598 is still P1. The threat model §12 rows (1598/1599, 1776, 1787, 1788) and §13p were
updated.

### Handoffs
- **schema:** SEC-1798 (P1: redact on every `/ws/rest/*` JSON response, not by path; then the dev keys need rotating, human /
  setup). SEC-1624 residue (role-definition epoch). SEC-1784 receipt. SEC-1792 error rewrite. SEC-1594 legacy page.
- **setup:** SEC-1781 `auth_request`. SEC-1776 path variants. SEC-1598 default-deny unless dev, plus an off-host URL check.
  SEC-0122 shorter cache. Rotate the dev Nostr keys of admin / clerk / persona-therapist after the SEC-1798 fix (they were readable
  by every login).
- **owner (human):** SEC-1798 is a new P1 (cross-user secret disclosure, dev keys and synthetic data only, no real PHI). It must
  be fixed, not accepted. SEC-1624 is downgraded to P2 by security after the independent live recheck. No risk acceptance is
  proposed.

## Recheck after 1.8.4 (security, 2026-12-24 ~20:45-21:10Z; episodes 1.8.4 `cca2fbbf…`, ai-gateway pid 796597, gateway 20:22Z)
Independent of setup / schema. VERIFY42 was running at the same time, so the probes were light: GET-only reads as persona
logins, plus two GENERATED users `zzsec184a/b154848` (synthetic persons, low Application roles, synthetic keys). Both are
now **retired, not purged**, and their keys were removed by the owners. No role definition, container or config was
changed. Only 4 requests went to the rate-limited document locations. Secrets were never printed (key-name / `nsec1`
presence and sha256 compares only). The pre-rotation backup was checked by `stat` only. Evidence and scripts:
`tests/e2e/artifacts/security-recheck-1.8.4/`. `make gates` / kb-sync not run.

| ID | Verdict |
|---|---|
| SEC-1798 (P1) | **REOPENED, P1.** Inner forms are fixed (240/240 clean: nested creator / changedBy on 9 resources, `%75ser`, `user;a=b`, `%73ession`, XML refused, 11 Accept types, fhir2). **But** core matches module filter mappings against the raw URI (`WebModuleUtil.getFiltersForRequest` → `ModuleFilterMapping` prefix `regionMatches`, read from the 2.9 jar). So `/openmrs/ws/%72est/v1/`, `/ws/rest;a=b/v1/`, `/ws//rest/v1/`, `/%77s/rest/v1/` and `//ws/rest/v1/` skip the filter. With a **cookie** session (Basic is ignored on those forms) that gave 60/96 leaks: persona-noaccess (location / relationshiptype creator) and nurse (person creator) get admin's user_property copy; super_admin gets all 6 copies (`user?v=full`): clerk / therapist superseded, lab_tech **current**, test-clinician-a/-b never rotated. Writes are safe (below). Dev keys, synthetic data: **not a real-PHI exposure**. Tag re-added on `UserPropertyRedactionFilter`. The owner approved -39 plus deleting all copies (setup, pending at the time of writing). That removes the exposed data, but the filter bypass itself stays until the mapping is fixed |
| key writes | **PASS.** A login's own key goes through `me/userproperty` into the table only (checked through the raw map). A login without Edit Users gets 403 on `POST /user/<other>` and `/user/<self>` with the key, on canonical and bypass paths. An extra `user` field = 400. An Edit Users admin writes to the table only, and the key is not echoed. `GET me/userproperty?key=nsec` = 400 |
| SEC-1790 / 1291 (P2) | Unchanged P2. SEC-1790 text adds the plaintext user_property copies (to be deleted by -39) |
| SEC-1624 (P2) | **Kept P2, text updated.** Live: a move gives 401 on the first request (0.0 s), revoke works at once, ai-gateway refuses after 2.0 s. The role-definition fingerprint is reviewed in code and IT only (no live role edit without approval). New residue: the fingerprint is recorded at the first request the filter sees |
| SEC-0122 | **Closed, confirmed.** TTL 2 s, clamped to 5 s. Fresh checks on extract / label / settings / authz. Evicted on refusal. Live 2.0 s |
| SEC-1598 | **Closed, confirmed** (code; live process = reviewed files). The env gate fails closed, the flag must be strictly `true`, and the endpoint must be loopback / listed with no DNS lookup. Every provider is refused before sending |
| SEC-1776 (P3) | Kept, text updated (live). A `;x=1/` variant is refused before the body |
| SEC-1781 (P3) | Kept, text narrowed. Gateway part live: anonymous 2 MB = 401 in 2.7 ms, Basic-only = 401. Left: core MultipartFilter on every other path, plus direct `backend:8080` |
| SEC-1784 (P4) | Kept, text widened. The module check is sound (constant-time, strict, 24 h / 5 min). But the receipt does not cover fields / confidence / user and can be replayed for 24 h. Not issued or set live |
| SEC-1622 | **Closed, confirmed.** Endpoint: Edit Users only (A / nurse 403, anonymous 401), bad uuid 400, `no-store`, only the listed fields, bound JDBC parameters. The tool uses it, and the full-map fallback is gone |
| SEC-1789 (P3) | Narrowing confirmed (SQL fallback for < 1.8.4 only) |
| SEC-1792 (P3) | Kept, widened. Canonical JSON = 404 (live). Left: Accept xml = 200 + stackTrace; the SEC-1798 outer forms = 200 + 18 KB serialized exception (anonymous); a signed-in non-JSON Accept = 500 HTML with ~130 frames |
| SEC-1791 (P3) / run-now | run-now: anonymous 401, nurse / noaccess 403. SEC-1791 unchanged |
| New SEC-1793 (P4 INPUT) | `/openmrs/agenticmrs-ai/v1/authz/*` is public. It is a privilege oracle and makes an uncached backend round trip with no limit. In docker/, so outside the register scan (SEC-0482) |

Other notes. Basic-auth uploads now fail at the gateway. This is acceptable and slightly safer: the ai-gateway never sees
Basic credentials, and an API client opens a cookie session first. The regex location also covers GET
`/document?provider=` (cookie plus View + Manage; fails closed). `rotate_nostr_dev.py`: 600 key-file writes, production
refused by env (fails open if unset, dev tool). Its tag reuses SEC-0214 (duplicate id, hygiene). Backup
`dev-keys.json.pre-rotation`: 600, owner only, gitignored. The owner has approved deleting it. The legacy UI
(`users.list`, `user.form`, `options.form`) showed no key.

Register: **178 open: P1 4 (SEC-0216, SEC-0219, SEC-1484, SEC-1798), P2 101, P3 59, P4 14.** sec-tags 0 problems,
phi-scan ok (2448 files). Threat model rows 90, 182, 184, 474, 479-485 updated. **Production: NO-GO.**

Handoffs. **schema:** SEC-1798: map the filter on `/*` (or match the normalised servletPath + pathInfo), with a test for
the 5 outer forms using a cookie session. SEC-1792. SEC-1784 (bind fields / confidence / user). **setup:** at the gateway,
refuse non-canonical `/openmrs/ws/rest` prefixes. SEC-1793. Rotate lab_tech, test-clinician-a / -b (their keys were
readable by super_admin). **owner:** SEC-1798 stays P1 until the filter mapping is fixed; the -39 delete removes today's
data only. No risk acceptance is proposed.
- **State at 21:04Z (security):** `dev-keys.json.pre-rotation` is gone. The backend has not been restarted (started
  20:20:55Z), and all 6 user_property copies were still readable through the bypass (`who_leaks.py`). After setup's -39
  restart, re-run `python3 -I tests/e2e/artifacts/security-recheck-1.8.4/who_leaks.py tests/e2e/.personas.local` and
  `probe_1798_cookie.py`. Expected: "key holders exposed: []" for every row and 0 leaks. SEC-1798 stays open until the
  filter mapping is fixed, because the bypass itself remains (then reassess as P3 if no secret-like property is left).
