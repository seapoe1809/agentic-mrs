# ADR 0019: Staff credentialing: module records, deterministic checks, Provider attributes as the summary

Date: 2026-12-24 · Status: DRAFT (schema, TASK-0077; owner request 2026-12-24; security review pending: SEC-1770..1775)

## Context
The owner asked for credentialing under Settings, admin only for now. It covers licences with expiry dates, DEA,
applications, references (with a `mailto:` request link) and stored PDF / JPEG files, with MedGemma pre-filling
fields from a scan and alerts before expiry. A credentialer or clerk persona may get access later. Since 2026-12-03
each Provider already carries the current licence as attributes (`credentialing/attribute-types.json`). O3 has no
credential history, document store or expiry tracking.

## Decision
1. **Four module tables in the episodes module** (1.8.0, package `credentialing`, one deployable, lean rule):
   `agenticmrs_credential`, `_application`, `_reference` and `_document`. Rows are voided, never deleted. All
   four are classified PII (staff and referee data, no patient data). The Provider attributes remain the
   **summary**: saving a licence-type record (`provider_summary: licence`) writes licence number, authority, expiry,
   Credential Status (verified | pending | expired | suspended) and Verified On from the current licence (an active
   one first, then the latest expiry). An NPI-type record writes NPI. A reference letter is a document whose owner
   is the reference, so the tables have no FK cycle.
2. **Content in the knowledgebase, rules in code.** `credentialing/credential-types.json` holds the types, labels,
   limits and verification methods. `alerts.json` holds the thresholds (90 / 60 / 30 days, expired, lookback) and
   the mail template. Both are synced by kb-sync into GP `agenticmrsepisodes.credentialing.config`. The fixed value
   lists (statuses, DEA schedules, application and reference statuses) must equal the server's. Document limits
   can only be narrowed (10 MB, PDF / JPEG / PNG). If the setting is missing or invalid, writes are refused
   (`notConfigured`).
3. **Deterministic checks decide; AI only suggests.** Checks run on every save and on `POST /credential/check`:
   - DEA number: 2 letters + 7 digits. The check digit is (d1+d3+d5) + 2(d2+d4+d6), and its last digit must equal
     d7. A 2nd letter that is not the last-name initial (or 9) is a warning.
   - NPI: 10 digits starting 1 or 2, with a Luhn check digit over the 80840 prefix.
   - Dates: expiry after issue; issue and verification not in the future. Required number, jurisdiction and expiry
     depend on the type.
   - A second active record of the same type and jurisdiction is a warning.

   An AI extraction (ai-gateway `/v1/credential-extract`) is stored on a document only with `accepted: true`. It
   never edits a credential. The user saves the credential separately (CLAUDE.md rule 3). A holder name that does
   not match the provider is a warning.
4. **Expiry status.** The stored status is what the admin set. Every read reports a past-expiry active or pending
   record as `expired`. The scheduler task "AgenticMRS credential expiry" (a Liquibase data row in the core
   scheduler table; runs every 24 h) stores that status and re-syncs the Provider attributes. The alerts list
   leaves out a record once a later-expiring active record of the same type and jurisdiction exists (renewed). No
   email or SMS is sent. The `mailto:` link opens the user's own mail app (RFC 6068), and "requested" is recorded
   only after the user confirms.
5. **Documents on disk, not in the DB.** Files go under `<app data>/agenticmrs/credentials/<provider>/<doc>.<ext>`
   (override with GP `agenticmrsepisodes.credentialing.storageDir`), never in the web root. Paths are built from
   server uuids only, the type comes from magic bytes, and the sha256 is re-checked on download. Download
   responses use `attachment`, `nosniff` and `no-store`.
6. **Access.** New privileges `AgenticMRS: View Credentials` and `AgenticMRS: Manage Credentials` (module
   config.xml) go to super_admin only (roles v12). A future credentialer persona gets them through a roles change,
   which needs owner approval.

## Standards
- NCQA Credentialing standards (CR 1-8): primary-source verification and recredentialing at least every 36 months
  (`recredentialing_months` is capped at 36).
- CAQH ProView data profile: licences, DEA / CDS, board certification, liability insurance, hospital affiliations,
  references. These shaped the type list and fields.
- The Joint Commission MS.06.01.01-.13: privileging and verification of licensure and competence (type
  `hospital_privileges`, application kind `hospital_privileges`).
- DEA, 21 CFR Part 1301 (registration) and the DEA registration-number format with its check digit; schedules 2,
  2N, 3, 3N, 4, 5.
- CMS NPI standard, 45 CFR 162.406: Luhn check digit (ISO/IEC 7812) over the prefix 80840.
- India: National Medical Commission Act 2019 (National / Indian Medical Register) and State Medical, Nursing and
  Pharmacy Council registration (types `nmc_registration`, `state_council_registration`).

## Consequences
- The phone builds Settings › Credentialing against the REST contract in TASK-0077. The ai-gateway endpoint and
  its eval are separate work (setup).
- Open before production (SEC tags): PII and documents at rest in clear (SEC-1770, SEC-1771), no malware scan
  (SEC-1772), mailto content leaves through personal mail (SEC-1773), reads and downloads not audited (SEC-1774),
  and a proxy Manage Providers for the summary write (SEC-1775).
- An expired licence still does not block ordering (attribute-types note, parked in DEFERRED for the owner).

## Amendment 2026-12-24 (1.8.3): the daily expiry job is module-scheduled
- **Why:** the running core (openmrs-api 2.9.0-SNAPSHOT in the backend image, JobRunr 6.3.5) replaced the legacy
  scheduler. Its JobRunr worker calls `JobRunrSchedulerService.scheduleRecurrently` -> `HibernateSchedulerDAO.getTaskByUuid`
  with no Hibernate session ("Could not obtain transaction-synchronized Session for current thread"), so the 1.8.0
  scheduler row never ran (stock core tasks fail the same way), and REST `taskaction` fails on the removed
  `org.openmrs.scheduler.TaskFactory`. The module is built against 2.8.10, so it cannot compile against the JobRunr API,
  and that API's recurring path is the broken one. The owner prefers no platform change.
- **Decision:** `CredentialExpiryRunner` (Spring bean, started / stopped by `EpisodesActivator` with the module's daemon
  token) runs one daemon thread that checks every 5 minutes. A run = core `Daemon.runInDaemonThread` (session opened,
  daemon user) -> `TransactionTemplate` on core's `transactionManager` -> `CredentialingService.runExpiryJob`. Due when
  server-local time >= alerts.json `expiry_run_time` (optional "HH:mm", default 01:30) and GP
  `agenticmrsepisodes.credentialing.expiryLastRun` holds no run of today (once a day across restarts; a server that was
  down at the run time catches up at its first check). A JVM lock stops a scheduled run and the admin run-now
  (`POST /agenticmrs/credentialing/expiry/run-now`, View + Manage Credentials) from overlapping. Works on 2.8 and 2.9.
- **Retired:** the scheduler row (changeset `agenticmrsepisodes-20261224-35-retire-credential-expiry-task`:
  start_on_startup = 0, started = 0; the row is not deleted). `CredentialExpiryTask` stays and hands over to the runner.
- **Open:** single-node guard only (SEC-1791). Revisit when core's JobRunr runs module tasks reliably.

## Amendment 2026-12-25 (1.9.4): add-staff writes run as a scoped daemon block; own password change clears forcePassword
- **Why:** on the running core (openmrs-api 2.9.0-SNAPSHOT) the 1.9.3 credentialer path failed: core 2.9's new
  role-assignment guard (`RoleAssignments.missingPrivileges`, used by `UserServiceImpl.checkPrivileges` and by the
  flush-time Hibernate `RoleWriteGuardListener`, which also requires Add Users / Edit Users) calls
  `Context.hasPrivilege(p, false)`: only privileges of the caller's own roles count, lent proxy privileges do not. Both
  checks return early for daemon threads only (`Daemon.isDaemonThread()`). Core 2.8.10 (the integration-test core) had
  neither, so 1.9.3's tests passed there.
- **Decision:** `CredentialingServiceImpl.addStaff` validates as the caller (privilege check, allow-list, admin-class
  check, duplicates), then runs exactly the writes (person, provider, login with ONE persona role, history) in ONE
  transaction in a core daemon thread (`Daemon.runInDaemonThread` + module token + `TransactionTemplate`), waiting for it
  (120 s). Inside the block the client uuid, identifier, username and the role's admin class are checked again (core
  skips its superuser-role check for daemons). The caller is recorded explicitly: creator of person / name / attributes /
  provider / provider attributes / login, changedBy of every history row, and the `agenticmrs.account.approval` text.
  Any refusal from core or the database = 400 `agenticmrs.credentialing.saveFailed` (core text only in the server log).
  Rejected: lending the role's privileges (does not work on 2.9); granting the credentialer role Add Users / Edit Users
  plus every clinical privilege (a roles change, broad); raw SQL into user_role (bypasses core silently).
- **Forced password change:** core stores `forcePassword` but only legacyui's change-password page clears it. New
  `ForcePasswordAdvice` (config.xml advice on UserService): after a successful change of the caller's OWN password
  (REST `POST /password`), the property is removed (DB and session user) in the same transaction. `forcePassword` is
  exempt from the user-property secret redaction, so the phone reads it on its session user. REST is not blocked while it
  is set (SEC-1893, tag only).
- **Open:** SEC-1848 (P1: the allow-list + admin-class check is the only barrier in the daemon block), SEC-1892 (timeout
  may commit after a 400), SEC-1893 (server-side enforcement of the forced change).
