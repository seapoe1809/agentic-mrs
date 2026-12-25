# ADR 0020: Server-side session revoke, secret user properties out of REST, credential history, fhir2 refusal mapping

Date: 2026-12-24 · Status: DRAFT (schema, episodes 1.8.2; SEC-REVIEW-2026-12-24 handoffs; security review pending)

## Context
Security confirmed SEC-1624 as P1: core keeps the signed-in `User`, with its roles and user properties, in the
HTTP session. It refreshes that copy only when the user saves their own account. So a session opened before a
leaver was retired, or before a user was moved to another role, kept working. The same review found four more
gaps. The Nostr secret key came back in every `GET /session` (SEC-1786). Credential edits overwrote values with no
history (SEC-1780). An AI extraction record was whatever the client claimed (SEC-1784). fhir2 answered guard refusals
with a 500 that showed HAPI codes and Java class names (SEC-1594). None of these may change `openmrs-core` (CLAUDE.md
rule 2).

## Decision
1. **Session revoke = a module servlet filter plus a per-user auth epoch** (`SessionRevokeFilter`, every path). On
   each authenticated request it compares the session's cached user with the database: the retired flag, the set of
   direct roles, and the user property `agenticmrs.authEpoch`. It reads these with plain JDBC, so no Hibernate cache
   and no flush are involved. A mismatch invalidates the HTTP session and answers 401 JSON (`agenticmrs.session.revoked`)
   under `/ws/`, or redirects anywhere else. To keep the cost small, the database state is cached per user for 10 s.
   A mismatch is always read again before a session is ended, so a stale cache entry never ends a fresh sign-in.
   `POST /agenticmrs/accounts/{userUuid}/revoke-sessions` (Edit Users) writes a new epoch and drops the cache entry.
   This ends every session of that user on its next request. A database read that fails lets the request through: the
   request needs the same database anyway, and failing closed would sign everyone out during a short outage.
2. **Secret user properties never leave in REST user or session JSON.** `UserPropertyRedactionFilter` buffers only
   `/ws/rest/v1/session` and `/ws/rest/v1/user[/...]`. It removes keys that look like secrets (`agenticmrs.nostr.nsec`,
   `*secret*`, `*password*`, `*token*`, ...) from every `userProperties` object, for every caller, the owner included.
   If such a body cannot be parsed and still names the key, the filter sends a 500 instead. The owner reads their key
   only from `GET /agenticmrs/me/messaging-key` (no-store). `GET /agenticmrs/me/userproperty?key=` reads one
   allow-listed property (defaultLocation, defaultLocale). Clients post back the map they read, so a `UserService`
   advice (`SecretUserPropertyGuard`) puts the stored key back when a save would drop it without meaning to. An
   explicit removal through `POST /agenticmrs/me/userproperty` is still allowed. Later: move the key out of
   `user_property` into a module-owned store, or keep it only on the device (SEC-1790, SEC-0219).
3. **Credential history = one append-only table** (`agenticmrs_credential_history`, PII). It holds one row per changed
   field of a credential, application, reference or document: action, field, old value, new value, who and when. It is
   written in the same transaction as the change. The entity has no setters and its columns are not updatable.
   `GET /agenticmrs/credentialing/{kind}/{uuid}/history` (View). Envers was not used: core does not enable it in this
   distro, and turning it on would touch core configuration.
4. **AI provenance is decided by the server.** An extraction field counts as "kept" only when it equals the saved
   credential the document belongs to. For `holderName`, the name must match the staff member. The other fields are
   listed under `notKept`. If the ai-gateway's sha256 is sent, it must equal the document's sha256, and it is stored.
5. **fhir2 refusals are mapped by a contributed HAPI interceptor** (`FhirRefusalInterceptor`, fhir2 4.3.0
   `@FhirInterceptor`, created only when fhir2 is loaded through `@OpenmrsProfile` and `aware_of_modules`). A
   `ValidationException` becomes 400 and an `APIAuthenticationException` becomes 403. The text keeps the refusal's own
   words, without HAPI codes or class names.
6. **The credential storage folder is pinned** to a folder inside the application data directory, checked by
   canonical path. The GP save is refused (`StorageDirGuard` advice on AdministrationService), a bad value is logged at
   start, and the service refuses to use it.

## Not possible in the module (recorded)
SEC-1781: core's `web.xml` runs Spring's `MultipartFilter` before `OpenmrsFilter` and before every module filter. The
resolver bean comes from `openmrs-servlet.xml`, which is loaded last, so a module cannot replace it. A multipart body
is therefore parsed, and spooled to the Tomcat temp folder above 10 KB, before any module code knows who the caller is.
The fix belongs in front of Tomcat (nginx `auth_request`) or on its temp folder (tmpfs). Owner: setup.

## Consequences
- The phone must read the Nostr key from `/agenticmrs/me/messaging-key` (and the default location from
  `/agenticmrs/me/userproperty`) before 1.8.2 is deployed, or messaging loses its key from `/session`.
- A retire or role change made through core is noticed within 10 s. A revoke through the endpoint takes effect at once.
- One more table to keep in the catalogue (`docs/schema/pending/agenticmrsepisodes-1.8.2.yaml` until deploy).

## Amendment 2026-12-24 (1.8.3): the Nostr secret key leaves user_property (SEC-1790 root fix for SEC-1798)
- **Why:** security's recheck (SEC-REVIEW-2026-12-24) read other users' keys through any resource that embeds a user
  (`location?v=custom:(uuid,creator:(userProperties))`, person / provider / relationshiptype creators) and through path forms
  the raw-URI filter missed (`%75ser`, `user;a=b`, `%73ession`). As long as the key is a user property, every core User
  representation can carry it.
- **Decision:** module table `agenticmrs_user_secret` (user_id + kind unique, secret_value, creator / date_created /
  changed_by / date_changed, uuid; changesets -36 / -37). One-time move: -38 copies every non-empty
  `agenticmrs.nostr.nsec` row, -39 deletes only the user_property rows whose value is now in the table (data rows of a core
  table; human approval checkpoint before deploy). `SecretUserPropertyGuard` (UserService advice) takes the key out of
  every write (saveUser / createUser / setUserProperty / removeUserProperty / saveUserProperty / saveUserProperties) and
  stores it in the table (another user's key needs Edit Users). The phone contract is unchanged:
  `POST me/userproperty {key: agenticmrs.nostr.nsec, value}` writes the table, `GET me/messaging-key` reads it. Defence in
  depth: `UserPropertyRedactionFilter` now strips secret-like userProperties from every JSON response under `/ws/rest/*`
  at any depth (no path matching), refuses non-JSON bodies naming the key on every path, streams binary downloads, and
  turns core's 200 serialized-exception bodies into 404 (SEC-1792).
- **Open:** plaintext in the module table (SEC-1790 P2, narrowed); device keystore / NIP-46 before production. The dev
  keys of admin, clerk and persona-therapist were readable by every login: rotate them after the deploy.

## Amendment 2026-12-24 (1.8.4): -39 gated on approval, role-definition revoke, open-work listing, signed AI receipts
- **-39 is off by default.** Core runs module Liquibase with empty contexts (`ModuleFactory.runLiquibase` -> `new Contexts()`),
  so every `context` matches and cannot gate a changeset. -39 has a precondition instead: global property
  `agenticmrsepisodes.secrets.removeUserPropertyCopies` = `true`, with `onFail="CONTINUE"`. Liquibase 4 then SKIPS it and does
  not record it, so it is checked again at every module start. `MARK_RAN` would make the skip permanent. The copies stay until
  the owner approves. `SecretUserPropertyGuard` keeps them unchanged on core saves. It puts a copy back into a posted-back
  map, and it leaves alone a loaded value that equals the copy. So an old copy never overwrites a newer key in the table and
  is never deleted implicitly. The redaction filter keeps them out of responses.
- **Role-definition revoke (SEC-1624 residue).** We do not write an epoch for every affected user. `AuthState` now carries a
  fingerprint: the sha256 of the user's effective roles (direct roles plus transitive `role_role`, each with its
  `role_privilege` rows and parent roles), normalised to lower case like the collation. The filter keeps the first
  database value it reads for a session and compares later reads with it. Database is compared with database, never with
  the session's detached `Role` objects, so a sign-out loop cannot happen. This covers every edit path (legacy UI,
  REST /role, Initializer, SQL). It ends only the sessions of users whose effective roles include the edited role, and it
  writes no rows. `SessionCacheAdvice` (UserService) drops the 10 s cache when a role, privilege or user write commits, so
  edits made through core take effect on the next request. Not compared: the implicit Authenticated / Anonymous roles
  (core 2.9 resolves those through its own `RolePrivilegeCache`).
- **Open work (SEC-1622).** `GET /agenticmrs/accounts/{userUuid}/open-work` is read only and needs Edit Users. It uses plain
  JDBC with bound parameters. It returns uuids, statuses, dates, usernames and counts only, at most 500 rows per list. The
  account tool can now drop its direct database reads and the full userProperties fallback (SEC-1789).
- **Signed AI receipts (SEC-1784).** `ExtractionReceipt` = HMAC-SHA256 over
  `agenticmrs-extraction-receipt-v1\n<sha256>\n<engine>\n<model>\n<issuedAt>`. The key is shared by the gateway and the
  backend only (runtime property `agenticmrsepisodes.gateway.receipt_key` or env `AGENTICMRS_GATEWAY_RECEIPT_KEY`, at least
  32 characters). The receipt must be at most 24 h old, with at most 5 min clock skew. When a key is set, the receipt is
  required, and engine / model / sha256 come from it (`provenance: gateway-signed`). Without a key the record says
  `client-asserted`.
