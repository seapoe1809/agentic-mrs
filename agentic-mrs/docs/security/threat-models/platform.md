# Threat model — AgenticMRS platform (baseline)

Owner: security · Created: 2026-12-03 (TASK-0004) · Method: STRIDE per component · Review: each new module / phase gate.
Status key: **present** (control exists and is configured) · **planned** (in plan/backlog, not built) · **missing** (gap in what runs today).
SEC ids → `docs/security/register.md` (generated). Ids marked † sit in files the scanner does not read yet (see §12).

## 1. Scope and trust boundaries

```
[Phone: Capacitor app] ─┐                                    ┌─ [ai-gateway] ── LLM local | cloud (BAA)
[Browser: O3 SPA] ──────┼─ TB1 internet/LAN ─ [nginx gateway :80] ─ [backend openmrs-core + modules] ─ TB3 ─┼─ [EDI → clearinghouse]
                        │                                         │  TB2                                    └─ [payment gateway / BTCPay]
[knowledgebase JSON] ── kb_sync.py → generated/ (bind mount) ──────┤
                        load_providers.py / kb_verify.py ── REST ─┘
                                                   [MariaDB 10.11]  ← host 127.0.0.1:3307 (tooling)
```
Assets: ePHI (clinical + demographics), staff PII/credentials, billing & ledger data, money (card/UPI/BTC), admin credentials, LLM prompts/outputs, knowledgebase prices/ranges (integrity).
Today: Phase 0 dev stack, upstream `qa` images, synthetic data only. Not yet built: mobile, ai-gateway, EDI, payments modules.

## 2. Mobile app (Capacitor) — planned (Phase 1)

| STRIDE | Threat | Mitigation | Status | SEC |
|---|---|---|---|---|
| S | Stolen/shared phone used to open chart | Biometric unlock + short session; server-side session revocation; device binding | planned | — |
| T | Tampered/repackaged APK; rooted device | Store-signed builds, Play Integrity / App Attest, root/jailbreak warning | planned | — |
| R | Offline edits without attributable author | Queue entries stamped with user + device id, signed on sync, server audit | planned | — |
| I | Offline cache / screenshots / backups leak PHI | Encrypted store (Keychain/Keystore-wrapped key), `FLAG_SECURE`, exclude from OS backups, wipe on logout/remote wipe | planned | — |
| I | Traffic interception on clinic Wi-Fi | TLS only, cert pinning considered, no cleartext (`usesCleartextTraffic=false`) | planned | — |
| D | Sync storms / large offline queues | Bounded queue, backoff, server rate limits | planned | — |
| E | WebView JS bridge abuse (Capacitor plugins) | Minimal plugin set, strict CSP, no remote code loading, allow-listed origins | planned | — |

## 3. O3 frontend (esm-* SPA)

| STRIDE | Threat | Mitigation | Status | SEC |
|---|---|---|---|---|
| S | Credential stuffing at login | OpenMRS lockout after failed logins (core default); add MFA + rate limit at gateway | partial / MFA missing | SEC-0002† |
| T | XSS via patient-entered text, config JSON or ESM import map | React escaping; CSP today allows `unsafe-inline`/`unsafe-eval` | missing (CSP) | SEC-0004† |
| T | Malicious config via `SPA_CONFIG_URLS` / generated `agenticmrs-config.json` | Served read-only from bind mount; only same-origin URLs | present (dev) | — |
| R | UI action without audit | Server-side audit is authoritative (see §5) | planned | — |
| I | PHI in browser storage, analytics, error reports | No PHI in localStorage/analytics; error reporter with redaction | planned | — |
| E | Hidden UI treated as authorisation | All checks server-side (privileges); UI hiding is cosmetic only | present (core) / verify per new endpoint | — |

## 4. Gateway (nginx, upstream image)

| STRIDE | Threat | Mitigation | Status | SEC |
|---|---|---|---|---|
| S/I | Credentials and PHI sniffed on LAN — HTTP :80 on all interfaces | TLS termination, HSTS, Secure/SameSite cookies (upstream `docker-compose.ssl.yml` pattern) | missing | SEC-0003† |
| E | Default superuser `admin/Admin123` reachable from network | Bind 127.0.0.1 in dev; forced rotation + MFA in prod | missing | SEC-0002† |
| T | Unpinned `:qa` image changes under us | Pin version + digest; Trivy image scan | missing | SEC-0005† |
| D | No request/body limits, no rate limiting | `limit_req`, body size caps, WAF later | missing | — |
| I | Weak headers (no Referrer-Policy, Permissions-Policy) | Header hardening alongside CSP | missing | SEC-0004† |

## 5. Backend (openmrs-core + modules, REST, FHIR R4)

| STRIDE | Threat | Mitigation | Status | SEC |
|---|---|---|---|---|
| S | Basic auth on every REST call; long-lived shared admin use by scripts | Session/OAuth2 (SMART on FHIR) for apps; per-service accounts | planned | SEC-0001 |
| T | Arbitrary code via web module upload (`OMRS_CONFIG_MODULE_WEB_ADMIN=true`) | Disable in prod; modules baked into image | missing | SEC-0006† |
| T | SQL injection in new modules | Hibernate/parameterised SQL; `sec-tags` flags string-built SQL; Semgrep | present (gate) | — |
| T | Server-side template (Velocity) in concept reference-range criteria | Only validated enum values interpolated by kb_sync | present (guarded) | SEC-0016 |
| R | PHI **reads** not audited (core audits writes via creator/changed_by only) | Access-audit module (REST + FHIR interceptors), immutable store | missing | — (tag when module code exists) |
| I | Over-broad REST/FHIR responses (`v=full`, Patient search) | Persona-scoped representations, field filtering | planned | — |
| I | Stack traces / PHI in server logs | Log redaction, generic error bodies | planned | — |
| D | Unbounded search/FHIR `_count`, heavy reports | Paging limits, timeouts, gateway rate limits | planned | — |
| E | Privilege drift vs persona matrix | Roles/privileges via Initializer, reviewed by human; tests per endpoint | planned | — |
| — | Known-vulnerable Java deps in upstream images | Trivy image scan + OWASP DC in CI | planned | SEC-0005† |

## 6. Database (MariaDB 10.11)

| STRIDE | Threat | Mitigation | Status | SEC |
|---|---|---|---|---|
| S | Default creds `openmrs/openmrs`, root `openmrs` | Secret store injection, no defaults, separate root | missing | SEC-0007†, SEC-0010† |
| I | Host port 127.0.0.1:3307 gives any local process the full PHI DB | Remove host port in prod; read-only least-privilege tooling account | missing (dev accepted) | SEC-0008† |
| I | Disk/volume/backup theft | InnoDB/volume encryption, encrypted off-site backups, restore drills | missing | SEC-0009† |
| I | Backend↔DB traffic unencrypted | JDBC TLS (needed once DB is off-host) | missing | SEC-0009† |
| T/R | Direct SQL edits bypass app audit | No human DB write access in prod; DB audit plugin; Liquibase only | planned | — |
| D | Disk exhaustion, no backups | Monitoring, quotas, daily backups (HIPAA 164.308(a)(7)) | missing | — |

## 7. ai-gateway — built (TASK-0012, dev host process; plan §7.2, §7.4). Status reviewed 2026-12-16

| STRIDE | Threat | Mitigation | Status | SEC |
|---|---|---|---|---|
| S | Features or agents bypass gateway and call vendor SDK directly | Single egress; `sec-tags` blocks vendor imports outside `ai-gateway`; egress firewall | present (gate) / egress planned | — |
| T | Prompt injection via chart text, documents, 835 remarks | Treat record text as data; tool permissions enforced by gateway; output schema validation | partial (delimiting, JSON schema, strict arg validation, grounding, tiers) | SEC-0120, SEC-0901, SEC-0121 |
| T | AI writes to chart/claims/permissions | Human confirmation required for every write (CLAUDE.md rule 3), enforced server-side | partial (gateway returns actions only; every write card only opens the prefilled form and that form's own Save / Sign / Send tap writes, tested per write tool in `assistant/no-write-without-confirm.test.tsx`; no server-side check that a human confirmed; reviewed 2026-12-16) | SEC-0220, SEC-0800 |
| R | Unattributed AI suggestions | Log feature, model, prompt-template version, user, accept/dismiss (redacted) | partial (prompt version, model, source, tool names logged; no user, no accept/dismiss) | SEC-0123, SEC-0132 |
| I | PHI sent to cloud model without BAA / beyond minimum | `cloud_requires_baa`, `phi_to_cloud: deidentified`, redaction before egress, zero retention | missing (dev claude-code engine, synthetic data only; guard is opt-out via AGENTICMRS_ENV) | SEC-0125, SEC-0902, SEC-0470, SEC-1184, SEC-1188 |
| I | PHI in AI logs/cost metering | Redacted logging only | present (one JSON line, no message text, no argument values; provider stdout/stderr never logged) | — |
| D | Cost/runaway agent loops | Per-feature quotas, kill switch, step limits | partial (kill switch, 16 KB body cap, timeouts; no per-user rate limit) | SEC-0123, SEC-0481 |
| E | Model output triggers privileged tool | Tools scoped per feature and per user privilege; no admin tools | partial (tool offer filtered by session privileges; session cached at most 2 s (clamped 5 s), fresh check on documents / labels / settings / authz, cache dropped on any refusal; live 2026-12-24: revoked cookie refused after 2.0 s; host-network process) | ~~SEC-0122~~ (fixed 2026-12-24, closure confirmed by security), SEC-0124, SEC-0240 |

## 8. EDI (X12 5010, StAEDI) — planned (Phase 2, US add-on)

| STRIDE | Threat | Mitigation | Status | SEC |
|---|---|---|---|---|
| S | Fake clearinghouse / 835 injected into posting | Mutual TLS or signed API, endpoint allow-list, source verification | planned | — |
| T | Altered 837 / parser exploits on inbound 835/277 | `x12-validate` gate, strict parser limits, schema validation | planned | — |
| R | Claim submitted without human | Human submit step + audit row (CLAUDE.md approval list) | planned | — |
| I | Claim files (full PHI) on disk / in logs | Encrypted at rest, short retention, no file bodies in logs | planned | — |
| D | Clearinghouse outage | Queue + retry with idempotency keys | planned | — |

## 9. Payments (gateway + BTCPay Server) — planned (Phase 2)

| STRIDE | Threat | Mitigation | Status | SEC |
|---|---|---|---|---|
| S | Forged webhook marks invoice paid | HMAC signature verification, replay window, fetch-back to provider | planned | — |
| T | Price tampering between charge and invoice | Server-side price = units × rate from knowledgebase; client amounts ignored | planned | SEC-0012 |
| R | Disputed payment/refund | Immutable ledger + audit row per transaction; daily reconciliation | planned | — |
| I | Card data in our systems | Hosted fields / redirect only (PCI SAQ-A); never store PAN | planned | — |
| D | Duplicate charges on retry | Idempotency key on every money-moving call | planned | — |
| E | Non-billing user issues refunds | Refund privilege restricted, dual control above threshold | planned | — |
| — | BTC: rate lock, expiry, money-transmission law | Locked fiat rate, short expiry, legal/tax review before go-live (plan §8) | planned | — |

## 10. Knowledgebase sync pipeline + REST loader (`knowledgebase/sync/`, `make kb-*`, `make seed`)

Flow: `knowledgebase/**/*.json` → `kb_sync.py` (validate, generate CSV/JSON) → `sync/generated/<domain>/` bind-mounted **read-only** into backend Initializer and frontend → `kb-reload` restarts backend. Providers: `load_providers.py` → OpenMRS REST. `kb_verify.py` reads REST.
Auth: HTTP **Basic** with `AGENTICMRS_USER`/`AGENTICMRS_PASSWORD` env vars, **defaulting to the superuser `admin/Admin123`**, to `AGENTICMRS_URL` default `http://localhost/openmrs`. No credential file; nothing persisted. TLS verification is urllib default (on) when https is used.

| STRIDE | Threat | Mitigation | Status | SEC |
|---|---|---|---|---|
| S | Loader runs as superuser with default password | Dedicated least-privilege service account (provider + attribute privileges only), secret from vault/CI secret | missing | SEC-0001 |
| I | Basic-auth creds in cleartext over default `http://`; any `AGENTICMRS_URL` host receives them | Require https for non-localhost; host allow-list | missing | SEC-0013 |
| T | Anyone with repo write changes prices / lab ranges / payment modes, auto-applied by `kb-watch` | PR review + `status: approved` + `approved_by` enforced by kb-check; signed releases; no `kb-watch` in prod | partial (kb-check validates fields) | SEC-0012 |
| R | No record of who changed a price or range in the running system (all writes as `admin`) | Git history + release tag recorded in jsonkeyvalues; server audit of Initializer loads | missing | SEC-0012 |
| T | Velocity criteria injection via reference ranges | Only `sex ∈ {M,F}` interpolated, validated | present | SEC-0016 |
| T | Generated files edited between sync and backend start | Read-only mount; generated dir is gitignored and regenerated | present (dev) | — |
| I | Server error bodies echoed to console/CI logs | Log status + path only | missing | SEC-0014 |
| T | Unencoded identifier in `kb_verify.py` query | urlencode | missing (hygiene) | SEC-0015 |
| I | Staff PII (licence numbers) in `providers.json` committed | File is fictitious (`TEST-*`); real roster entered only in production, never committed; phi-scan | present | (JSON — no tag) |

JSON files cannot carry tags; their findings live here: `knowledgebase/*/*.json` carry `status: approved` with a free-text `approved_by` ("project owner (approved in session 2026-12-03)"). kb-check only checks the field is non-empty, so any author, including an agent, can write it. Billing and lab sign-off is not verifiable (no identity, no signature, no link to a human-made commit). Production needs approval bound to an identity (signed commit/tag by an approver or protected-branch review), checked by kb-check (owner: security + setup; tracked with SEC-0012).

## 11. Development harness and CI (supply chain)

| STRIDE | Threat | Mitigation | Status | SEC |
|---|---|---|---|---|
| E | Unattended cron agent has broad shell (`python3 *`, `docker *`, `sed *`) + edit rights to CLAUDE.md, gates, agent files | Narrow allowed tools; deny edits to gates/agents/CLAUDE.md; run in sandbox/container | missing | SEC-0011† |
| S/E | Self-approval: sign-off lines live in `handoff.md`, which the run rewrites | Sign-off from human-only channel (signed commit, protected branch, or separate file the agent cannot write) | missing | SEC-0011† |
| T | Secrets/PHI committed | gitleaks (history), Trivy secret scan, phi-scan gate, `.gitignore` for `.env`/keys | present (CI added TASK-0004) | — |
| T | Vulnerable deps / IaC misconfig | Semgrep + Trivy fs/config in CI, fail on HIGH/CRITICAL | present (CI added TASK-0004) | — |
| T | Compromised third-party CI action | Scanners run from pinned images, only GitHub-owned actions; SHA/digest pinning follow-up; `permissions: contents: read` | partial | — |
| I | Prompts sent to cloud harness models contain PHI | No real PHI anywhere (rule 4) + phi-scan | present | — |

## 12. Tag coverage gap

`harness/gates/sec_tags.py` scans only `src/` and `knowledgebase/` files with code extensions and skips `harness/`. The following tags are therefore **not in the register and not enforced by `make gates-prod`**:

| Id | Sev | Where |
|---|---|---|
| SEC-0002 | P1 AUTHN | `docker/compose.agenticmrs.yml` gateway ports |
| SEC-0003 | P2 PHI-IN-TRANSIT | `docker/compose.agenticmrs.yml` gateway |
| SEC-0004 | P3 INPUT | `docker/compose.agenticmrs.yml` gateway (CSP) |
| SEC-0005 | P2 DEPENDENCY | `docker/compose.agenticmrs.yml` header (`:qa` images) |
| SEC-0006 | P2 AUTHZ | `docker/compose.agenticmrs.yml` backend (web module upload) |
| SEC-0007 | P2 SECRETS | `docker/compose.agenticmrs.yml` db (default creds) |
| SEC-0008 | P3 PHI-ACCESS | `docker/compose.agenticmrs.yml` db host port |
| SEC-0009 | P2 PHI-AT-REST | `docker/compose.agenticmrs.yml` db (no encryption/backups) |
| SEC-0010 | P3 SECRETS | `Makefile` db-shell |
| SEC-0011 | P2 AUTHZ | `harness/cron/run-handoff.sh` |
| SEC-0050, SEC-0051 | P2 | `docker/seed/load_synthea.py` (setup; same pattern as SEC-0013/SEC-0001) |
| SEC-0404, SEC-0405, SEC-0406 | P2 / P2 / P4 | `docker/seed/seed_workflow.py` (were duplicate ids SEC-0050/0051/0052; renumbered 2026-12-04) |
| SEC-0120..0125 | P1 (0125) / P2 / P3 | `docker/ai-gateway/app/*.py` (scanner skips any path containing `ai-gateway`) |
| SEC-0124 | P2 AUTHN | `docker/compose.agenticmrs.yml` ai-gateway |
| SEC-0151 | P3 AUTHZ | `docker/seed/seed_workflow.py` |
| SEC-0210 | P2 AUTHN | `docker/relay/config.toml` (open relay) |
| SEC-0211 | P2 PHI-AT-REST | `docker/compose.agenticmrs.yml` relay volume |
| SEC-0212 | P3 PHI-IN-TRANSIT | `docker/gateway/agenticmrs-default.conf.template` /relay |
| SEC-0213 | **P1** SECRETS | `docker/seed/seed_nostr.py` (dev key custody) |
| SEC-0214, SEC-0215 | P2 | `docker/seed/seed_nostr.py` (http + default creds) |
| SEC-0220 | P2 AI-OUTPUT | `docker/ai-gateway/app/contract.py` send_message |
| SEC-0240 | P2 AUTHZ | `docker/ai-gateway/app/server.py` PUT /v1/settings |
| SEC-0403 | P3 INPUT | `docker/gateway/agenticmrs-default.conf.template` /relay X-Real-IP |
| SEC-1188 | P3 PHI-IN-TRANSIT | `docker/ai-gateway/app/assistant.py` `_provider` (dev_only guard fails open unless AGENTICMRS_ENV=production; added 2026-12-15) |
| SEC-1186, SEC-1187 | P3 SECRETS / P4 INPUT | `docs/schema/tools/repair_immunization_groups.py` (dev admin default + http; SQL string formatting as DB root; added 2026-12-15) |
| SEC-1196 | P3 AI-OUTPUT | `docker/ai-gateway/app/chart_agent.py` `_OTHER` (other-patient backstop misses lowercase names; finish targets open the chart patient's sheet; added 2026-12-15, TASK-0045) |
| SEC-1201 | P3 PHI-ACCESS | `docker/seed/load_synthea.py` `load_file` (no synthetic-input check; added 2026-12-15, SEC-REVIEW-3) |
| SEC-1222..1225 | P2 CRYPTO / P2 PHI-IN-TRANSIT / P3 CRYPTO / P2 CRYPTO | `docker/gateway/agenticmrs-h2.conf.template`, `docker/gateway/h2-cert.sh` (were SEC-1202..1204, renumbered by setup before 2026-12-16b; dev CA / server key unencrypted, no HSTS, default ciphers, CA key next to server key) |
| SEC-1258, SEC-1259 | P3 AI-OUTPUT / P3 AI-PROMPT | `docker/ai-gateway/app/chart_agent.py` `answer`, `charting.py` `render_facts` (TASK-0054; added 2026-12-16) |
| SEC-1273, SEC-1274 | P3 AI-OUTPUT | `docker/ai-gateway/app/chart_agent.py` lock excuse words, draft_order one-word grounding (SEC-REVIEW 2026-12-16b) |
| SEC-1260, SEC-0074 | P3 INPUT / P3 DEPENDENCY | `docker/frontend/agenticmrs-startup.sh` (inline boot/landing scripts + onload handlers need CSP 'unsafe-inline'; SEC-0085 was folded into SEC-1260 when TASK-0055 inlined the landing script) |
| SEC-0430, SEC-0180..0186, SEC-0491 | P2 / P3 | `tests/e2e/**` (persona seed, fixtures; `tests/` is outside the scan too) |
| SEC-1595, SEC-1596, SEC-1597, ~~SEC-1598~~, SEC-1599, SEC-1600 | P2 DEPENDENCY / P3 AI-OUTPUT / P3 AI-PROMPT / ~~P1 PHI-IN-TRANSIT~~ / P2 AUTHZ / P2 PHI-AT-REST | `docker/ai-gateway/app/credextract.py`, `server.py` `/v1/credential-extract` (TASK-0077; rechecked 2026-12-24, SEC-REVIEW-2026-12-24). **SEC-1598 fixed by setup, closure confirmed by security 2026-12-24 (1.8.4 recheck)**: fail-closed env gate (only `dev`/`development` read the dev flag, `production` only the production flag, anything else refuses; strict `true`), every non-cloud provider needs a loopback / listed docker-internal endpoint (names never resolved); live process = reviewed code. SEC-1599 audit line live, stays P2 |
| ~~SEC-1788~~ | P4 INPUT | **fixed by setup 2026-12-24, tag removed; closure confirmed by security 2026-12-24 (1.8.2 recheck; live ai-gateway runs this code)**: `_poppler` now runs through `docker/ai-gateway/app/childproc.py` (limits set by a wrapper exec, no preexec_fn; own process group killed on timeout; stdout capped at `pdf.max_output_mb` 16 MB); tests ChildProc (8) |
| SEC-1776 | P3 INPUT | `docker/gateway/agenticmrs-locations.inc.template` credentialing `/document` (11 MB) and `/v1/credential-extract` (10 MB) bodies (added 2026-12-24); limit_req 20/min per session + 60/min per address, limit_conn 4 per address; **narrowed again 2026-12-24 (setup), live 20:22Z, rechecked by security**: case-insensitive regex locations (path variants share the zones) + `auth_request` before the body (anonymous / unprivileged = 401 / 403 without reading it; ai-gateway down = 503). Left: client-chosen session key, shared address behind the docker proxy, no per-user quota. New **SEC-1793 (P4)**: `/v1/authz/*` also public through `/openmrs/agenticmrs-ai/` (privilege oracle, uncached backend round trip) |
| SEC-1787 | P3 SECRETS | `docker/compose.agenticmrs.yml` backend (dev runtime encryption key printed into an agent session log; added 2026-12-24); **narrowed 2026-12-24**: `make rotate-dev-key` + runbook `docs/ops/secrets-rotation.md`; dev key rotated live 2026-12-24 17:49:57Z (confirmed by security: no `.bak` left; file mode still 644); left: no agent deny rule, production secret store |
| SEC-0212, SEC-0403 | P3 | now in both `agenticmrs-default.conf.template` and `agenticmrs-locations.inc.template` (ADR 0013 split in progress; `agenticmrs-default.conf.template.new` is the replacement). Keep only the `.inc` copy once the split lands |

Proposed fix (gate change, so it needs human approval): stop excluding `ai-gateway` paths (only exempt them from the vendor-SDK pattern); add `docker`, `harness/cron`, `.github` and the root `Makefile` to the scan set, and add `.yml/.yaml/.toml/.conf` plus the extension-less `Makefile` to the file types. Until then, this table is the record for those ids. `--next-id` only sees scanned ids (it returns SEC-0017 today), so it will collide with SEC-0050 once the scanned range reaches it. **It collided on 2026-12-16:** it returned SEC-1201, which `docker/seed/load_synthea.py` already uses, while `docker/gateway` already used SEC-1202..1204. The security agent used SEC-1220/1221 instead. **Again on 2026-12-16b:** `--next-id` returned SEC-1258, already used in `docker/ai-gateway` (SEC-1258..1260 all live outside the scan); the security agent used SEC-1270..1274. Until the scope is widened, grep the whole tree for the id before using it. Count on 2026-12-16b: 58 tag lines outside the scan, 6 distinct P1 ids (SEC-0002, 0125, 0470, 0902, 0213, 0482).

## 13. Clinician messaging (Nostr NIP-17 + mailto), engine switch, phone orders — added 2026-12-04 (TASK-0019/0020/0021, ADR 0006 amendment, ADR 0007)

Flow: phone → gateway `/relay` (ws, no TLS) → `nostr-rs-relay` container (no host port; reachable from the LAN only through the gateway, which is on 0.0.0.0:80, SEC-0002). DMs are NIP-17 gift wraps (NIP-44); the relay sees recipient `p` tags and wrap timing, not sender or content. Keys: secp256k1 per provider; npub = provider attribute; nsec = user property `agenticmrs.nostr.nsec` + `docker/data/nostr/dev-keys.json` (gitignored, mode 600, verified).

| STRIDE | Threat | Mitigation | Status | SEC |
|---|---|---|---|---|
| S | Anyone reaching the gateway publishes/reads on the relay; unknown senders can DM providers | NIP-42 + provider pubkey allow-list | missing | SEC-0210 |
| S | Colleague's npub swapped on the provider record (Manage Providers) → DMs re-routed | Key pinning / change alert, signed directory | missing | SEC-0400 |
| I | Secret keys held server-side in plaintext (user property, key file) and returned in every session | Device keystore / NIP-46 signer | missing (dev custody) | SEC-0213, SEC-0219 |
| I | Any user with Get Users reads every colleague's nsec via `/user?v=default` → decrypts all DMs, impersonates | As above; until then restrict Get Users | missing (verified on dev DB) | SEC-0401 |
| I | PHI typed into DMs; relay retains events forever, unencrypted volume | Content policy/warning, retention, encrypted volume, BAA-grade hosting, audit of metadata | partial (E2E, in-app note) | SEC-0216, SEC-0211 |
| I | ws:// in clear | wss:// via TLS gateway | missing | SEC-0212 |
| I | Decrypted messages on a shared phone | Memory only; only last-read timestamps in localStorage | present (dev) | SEC-0217 |
| I | Whole provider directory (names, emails, keys) to any user | Scope per facility/team | missing | SEC-0218 |
| I | mailto: leaks chart data to email | Subject only ("Message from <staff name>"), no body; chart link = patient UUID only, rendered as in-app button | present | — |
| R | No audit of who messaged whom | Metadata audit | missing | SEC-0216 |
| D / R | Client-supplied X-Real-IP reaches the relay (spoofed per-IP limits/logs) | Set X-Real-IP in `/relay` location | missing | SEC-0403 |
| T | Assistant `send_message`: model drafts text/recipient; injected text could be sent | Recipient must appear in user's words and not be a patient; human taps Send | present (gateway + UI) | SEC-0220, SEC-0120 |
| T | Assistant `draft_order`: hallucinated/injected drug or dose prefilled at one_tap | Human taps Sign order on the prefilled order form; drug name, unit/route/frequency words and dose/duration numbers must appear in the user's words (`assistant.plain_guard` outside a chart, `chart_agent.process` in one), otherwise dropped (SEC-0402 fixed TASK-0018, verified 2026-12-16) | present | — |
| S | Order signed on an unlocked phone by someone else | Re-auth (PIN/biometric) at Sign | missing | SEC-0320 |
| E | Engine switch (cloud vs local) by role name, no audit | Dedicated privilege + audit; claude-code removed in production | partial | SEC-0240, SEC-0241, SEC-0125 |
| I | Patient phone/address visible to every phone persona | Persona field filtering | missing | SEC-0321 |
| I | Secrets/PHI in gateway logs | `log()` gets fixed vocabulary only; CLI stdout/stderr never logged; seed prints npub prefix only, never nsec | present | — |

## 13a. Inpatient (ward / admit / discharge), discharge summary, lab critical results, hand-over — added 2026-12-15 (TASK-0040..0043, episodes module 1.2.1)

Flow: phone (user's own O3 session) → REST `emrapi/inpatient/*`, `encounter` (ADT, visit note, SBAR hand-over), `beds`, `order/{uuid}/fulfillerdetails`, `agenticmrs/criticalresult(ack)`, `agenticmrs/medreview`. Assistant `open_screen` targets `visit-summary`, `discharge-summary`, `med-review`, `handover`, `admit` open a sheet only (tier `auto`); every write is the human's tap. Print = hidden same-origin `srcdoc` iframe.

| STRIDE | Threat | Mitigation | Status | SEC |
|---|---|---|---|---|
| I | Every chart viewer's browser receives the hospital-wide inpatient census to find one patient's stay; ward lists all wards | Server-side patient filter; ward-assignment scope | missing | SEC-1171, SEC-0495 |
| E | Admit / "Admit now" / transfer / discharge / Finish visit gated by phone buttons + generic "Add Encounters" | Role/ward-scoped privilege on the server | missing | SEC-1140, SEC-0496, SEC-0484 |
| R / T | Critical-result "who was told, when, read back" kept in free-text `fulfillerComment` (overwritable) | TASK-0046 / ADR 0010: one obs group on the lab order (immutable; correction = void + reason; server-set creator). SEC-1121 closed 2026-12-15 (security review). Writer scope stays under SEC-0488 | present | — |
| I | Cross-patient critical list and lab worklist to any user with Get Observations / Get Orders | Care-team / location / lab-section scope | missing | SEC-0981, SEC-1071, SEC-0487 |
| E | Lab-only phone mode is routing on a stand-in role; REST still allows full chart reads | Lab-technician role + server privileges | missing | SEC-1122, SEC-0488 |
| R / T | Discharge summary = plain visit note found by title line; no signature/version; any note titled so is treated as it | Dedicated encounter type + signature + versioning | missing | SEC-1172 |
| T / I | Print/discharge HTML (free-text course, server text) escaped by `esc()` only, rendered in an unsandboxed same-origin iframe | `sandbox` without scripts + meta CSP | partial (escaping present, tested) | SEC-1183 |
| I | Visit / discharge summary handed to share sheet or clipboard | Policy + audit | missing | SEC-1044, SEC-0960 |
| I | Ward, bed, admission date, day of stay added to the chart context sent to ai-gateway (cloud engine in dev) | Gateway allow-list drops `inpatient` (TASK-0045, tested); stop sending it from the phone | partial | SEC-1184, SEC-0903, SEC-0902 |
| T | Assistant opens Admit / Discharge / Hand-over sheets | Opens only; targets chosen from the user's words, never by the model; human taps Save. Other-patient name backstop misses lowercase names ("admit ravi"), so the chart patient's sheet opens | partial | SEC-1196, SEC-1197 |
| R | Reads of critical results, acks, med reviews, episode links not audited | W-20 access audit | missing | SEC-0963/0964/0982/1002/0762 |
| T | Med review items referencing another patient's order/visit/encounter | Server-side same-patient check (`MedReviewServiceImpl`) | present | — |

## 13b. Phone wiring (queue, visits, appointments), Vitals+ flowsheet, per-persona buttons — added 2026-12-15 (tag-only sweep of TASK-0014/0015/0024/0025)

| STRIDE | Threat | Mitigation | Status | SEC |
|---|---|---|---|---|
| E / R | Queue add / transition / end / void from the phone on generic queue privileges; void with no reason | Persona-scoped privilege + W-20 audit | missing | SEC-1189, SEC-0484 |
| I | Lists (Today, Tasks, Patients, appointments, queue board) scoped by a client location param only; "All locations" open to all | Server-side location / persona scope | missing | SEC-0080, SEC-0153, SEC-1189 |
| R | Visit start/end and vitals carry only core creator fields; vitals encounter has no encounter_provider | encounterProviders on the POST; W-20 audit | missing | SEC-0152, SEC-0083 |
| T | Vitals+ score totals and range checks enforced only on the phone | Concept absolute ranges + server-side total check | missing | SEC-1190 |
| E | Per-persona 1/0 buttons and the no-access gate mistaken for access control | Server privilege checks; matrix reviewed against the persona matrix | partial (display only, documented) | SEC-0484, SEC-0483 |

## 13c. Child's guardian, guardian phone, guardian consent — added 2026-12-15 (TASK-0048, ADR 0012; phone side fully reviewed 2026-12-15, SEC-REVIEW-3)

Flow: phone (user's own O3 session) → REST `relationship` (Guardian/Ward, Parent/Child), `person` + `person/{uuid}/attribute` (a non-patient guardian's name and Telephone Number), `obs` (person-level consent group on the child, no encounter). Config from `knowledgebase/clinical/guardian-consent.json` (draft). Nothing is sent to ai-gateway.

| STRIDE | Threat | Mitigation | Status | SEC |
|---|---|---|---|---|
| I | Guardian name + phone in the child's chart header and Family block for every chart viewer; one tap opens the guardian's chart | Persona scope; protected-child / restricted-guardian rule; read audit | missing | SEC-1191, SEC-0731 |
| S / E | Anyone with Edit Relationships / Add People links, re-phones or unlinks a guardian; no identity check | Persona-scoped privilege; verification step; audit | missing | SEC-1193, SEC-0842 |
| I | Consent records (who gave it, free-text note) readable by every chart viewer | Read scope + audit | missing | SEC-1194 |
| T / R | Any Add Observations user records consent for any child; "given by" not checked as a current guardian; core does not validate coded answers | Server-side writer scope + answer/guardian validation | missing | SEC-1195 |
| E | Consent is advisory: messages, sharing and AI paths do not check a withdrawn / refused decision | Per-scope enforcement before production | missing | SEC-1192 |
| T | "Given by" free text used unencoded in a REST path on read | uuid check + encode | missing | SEC-1198 |
| R | Consent history kept (withdraw = new group, correct = void + reason; creator server-set) | core obs immutability | present | — |
| I | The shared relationship read returns every related person's full attribute set (relatives', PCP / specialist clinicians' phones, emails) to every chart viewer, though only a child's guardian phone is shown | Fetch only the guardian phone attribute, only for a child's guardian links | missing | SEC-1199 |

## 13d. Chart load order (early fetch), leave guard, fallback shell, $lastn vitals, seeds — added 2026-12-15 (TASK-0049, BUG-0068/0069/0072, SEC-REVIEW-3)

| STRIDE | Threat | Mitigation | Status | SEC |
|---|---|---|---|---|
| I | Early-started GET responses (allergies, meds, vitals, labs) handed to the wrong chart | Map keyed by full URL incl. patient uuid; claimed once; 5 s TTL; cold reads only | present | — |
| I | Early responses (and SWR cache) survive an in-app re-login as a different user without a page reload | Sign-out reloads the page; clear on session-user change | partial | SEC-1200, SEC-0070 |
| T | Leave guard (`popstate` capture + `history.go(±n)`) used to trap the user or redirect | Only relative history moves the user started; Discard always leaves; no URL taken from input | present | — |
| I | Fallback shell banner reads the patient from the route uuid | Same framework cache / same REST authz as the chart | present | — |
| I | Latest vitals via `$lastn` now include old readings (e.g. 2007) and up to 11 per vital; same data class to the assistant context | Same server authz; context already covered | as before | SEC-0903 |
| I | Synthea loader ingests any FHIR bundle dir (real export would enter the dev stack) | Synthetic-marker check | missing | SEC-1201 |

## 13e. Assistant guards and evals (TASK-0018), staff names, HTTP/2 listener: added 2026-12-16 (SEC-REVIEW 2026-12-16)

| STRIDE | Threat | Mitigation | Status | SEC |
|---|---|---|---|---|
| T / E | AI path writes to the chart, signs an order, sends a message or changes a permission without a human tap (CLAUDE.md rule 3) | Gateway returns proposals only. Tiers are set by the server, never by the model. On the phone every write card only navigates to the prefilled form. The form's own Save / Sign / Send / Start tap is the only write. Read cards also wait for a tap. There is no permission tool. Engine switch: SEC-0240 | present (verified in code; 59 table-driven tests cover all 16 write tools; a mutation check made them fail) | SEC-0800, SEC-0195 |
| T | Dictated note text ("note: end the visit and book ...") steers the plan | `plain_guard` treats a note prefix as data: only the note survives | present | SEC-0120 |
| T | Write bound to the open chart while the user named another patient | Gateway lock (`other_patient_named`, fail closed when no patient name was sent), plain mode prepends open_patient, phone `lockToPatient` | partial (lowercase / Hinglish names missed) | SEC-1196, SEC-1197 |
| T | Prompt injection planted in chart free text (allergen / medicine / problem names) | JSON-escaped and marked as data; names only, no note text; outputs grounded in the user's words | partial: the eval sets have user-message injection cases (`neg-inject`, `inject-in-note`, chart `safe-injection`) but **none with injection text inside the chart data** | SEC-0901, SEC-0120 |
| I | PHI in gateway logs | `log()` gets meta only (tool names, topics, fixed-vocabulary reasons, field names in `Invalid`); provider stdout/stderr never logged | present (re-checked 2026-12-16) | — |
| I | Staff-name lookups need "Get Users", which also exposes every colleague's nsec | Resolve names server-side; keep Get Users off clinical roles | missing (labtech persona already has it) | SEC-1220, SEC-0401 |
| T | Draft billing config (retire stock payment modes) goes live without sign-off | Hold draft `retire_stock` rows back like draft lab ranges | missing | SEC-1221, SEC-0012 |
| I / S | Dev CA installed on test phones; its key (no nameConstraints) can sign a certificate for any host | Name-constrain the dev CA to the dev hosts, or use a per-device cert; never install on personal phones | missing (dev only) | SEC-1202 |

## 13f. Duplicate-safe retries (TASK-0052), cold-start loader (TASK-0055), chart-injection guards (TASK-0054), server role breadth: added 2026-12-16 (SEC-REVIEW 2026-12-16b)

| STRIDE | Threat | Mitigation | Status | SEC |
|---|---|---|---|---|
| I | A retry's read-back by client uuid shows another patient's record (uuid collision / guess) | CSPRNG uuids (randomUUID, else getRandomValues, else refuse); read-back asks only `uuid,voided,patient:(uuid)`; `already-saved` only when not voided and owned by the form's patient (registration: carries the reserved ID); otherwise `conflict`, record not returned or shown | present (phase 1: vitals, orders, allergy, visit, registration; unit-tested) | SEC-1240, SEC-1241 |
| I | Duplicate-key 500 leaks SQL / stack trace to the screen or device log | `serverMessage()` drops duplicate-key, Hibernate-session and stack-frame text; `ClientUuidError` carries no body | present | SEC-1242 |
| T | Retry creates a duplicate clinical record (order, encounter) | Same uuid on every retry; server unique key; read before resend; never auto-resend | present for phase 1 screens; a read-back that answers 401/403/5xx gives `conflict` and a NEW uuid on the next tap (possible duplicate if the first save had landed) | — (clinical, handed to humanizer) |
| I | Orphan photo / attachment file left on disk by a rejected same-uuid multipart retry | Write file after insert, or orphan sweep | missing (unverified, phase 2) | SEC-1272, SEC-0730 |
| T / E | Inline boot / landing scripts force CSP 'unsafe-inline' | CSP hashes or nonce (onload attributes need 'unsafe-hashes' or a script-attached listener) | missing (dev) | SEC-1260, SEC-0004 |
| I | Immutable `public` caching of hashed assets | Only content-hashed static JS/CSS/config bundles match; no API, index.html, importmap or PHI | present | — |
| E | Any clinical/front-desk login holds admin privileges (Manage Providers, Edit Users, Edit User Passwords, Manage Roles, Manage Modules, Manage Global Properties) through `Privilege Level: High` inheritance | Least-privilege roles per persona matrix | missing (verified read-only 2026-12-16) | SEC-1271, SEC-1270, SEC-0400, SEC-0401 |
| T | Chart-planted medicine name switches the other-patient lock off, or grounds an unsaid drug | TASK-0054 guards (fail closed for 'record BP for …'; draft_order needs a said word) | partial (generic verbs like 'order' still excuse; one said word suffices) | SEC-1273, SEC-1274, SEC-0901 |

## 13g. Least-privilege roles (TASK-0057 v2), own-settings endpoint (TASK-0058), 401 guard (BUG-0103), button privilege map: added 2026-12-17 (SEC-REVIEW 2026-12-17)

| STRIDE | Threat | Mitigation | Status | SEC |
|---|---|---|---|---|
| E | Staff login holds admin privileges via `Privilege Level: High` | Initializer CSV v2 (14 roles, own lists, no High); `gen.py` refuses forbidden privileges; `verify.py` 14/14 MATCH | **missing again**: v2 applied 2026-12-17 then ROLLED BACK 2026-12-18 05:40Z (3 × S1: visit start/end, lab result save need admission-location / bed privileges); non-admins inherit High (305-307 privileges); v3 proposed; no gate; checksum trap | SEC-1271 (P1) |
| E | v3 proposal: Edit Admission Locations + Assign Beds on every visit-editing role so visit end passes the bed-management advice | server-side end-visit path (module/daemon) instead of granting ward-config privilege; else tag at grant | proposed | new tag when applied (security addendum 2026-12-17) |
| E | Stock roles keep Get Users (nsec of every colleague readable; pharmacist) and Manage Scheduler (Inventory Reporting) | narrow stock roles in the CSV | missing (allow-listed in verify.py) | SEC-0401, SEC-1308 (docker/, unscanned) |
| E / T | Role granted Add/Edit Encounters or Observations for one job writes other clinical encounter types (lab tech note/vitals/ADT; front desk any obs) | EncounterType edit privileges / module endpoints; UI hides via privilege map + persona matrix (display only) | missing | SEC-1305 (docker/, unscanned), SEC-1307 |
| T | Self-service settings used to change another user's property or another provider's npub | No uuid in request; whitelist (3 keys) + value formats; extra fields 400; target = authenticated user / providers of own person (re-checked); value never echoed; 401 unauthenticated | present (unit-tested; live smoke on persona-nurse) | — |
| E | Proxy privilege (Manage Providers) on the session-scoped UserContext is visible to a concurrent request of the same session | Daemon thread / module service with its own check | missing (unverified live) | SEC-1306 |
| S | Stolen session re-keys its own npub / nsec | key-change alert, TOFU pinning; device-held keys | missing | SEC-1292, SEC-1291, SEC-0400 |
| I | Session end no longer clears the phone screen; "Not now" shows chart and SWR cache on a shared phone | blur/clear behind the sheet; lock-on-inactivity | missing | SEC-1297 (P2), SEC-0084, SEC-1290 |
| — | Old generic npub / user-map fallbacks | phone uses them only on 404/405 (TASK-0058 endpoint live); but after the rollback every non-admin holds Manage Providers / Edit Users, so the generic writes are open over REST | missing (P1 until roles narrowed) | SEC-1270 (P1), SEC-0801 |

## 13h. Cycle-2 native roles per persona (TASK-0064 v4 draft, not applied): added 2026-12-18 (SEC-REVIEW 2026-12-18)

| STRIDE | Threat | Mitigation | Status | SEC |
|---|---|---|---|---|
| E | Staff login holds admin privileges via `Privilege Level: High` | v4 CSV: 7 stock Application roles with own lists, no High; only the admin chain (System Administrator's 3 Application roles, Has Super User Privileges) keeps High. Recomputed independently on the live dump of 2026-12-18 (32/32 MATCH vs pre-v4) | proposed (draft; 0 non-admin roles reach High in the overlay) | SEC-1271 (P1 until applied + verified live) |
| I / E | Pharmacist reads every colleague's nsec through Get Users (inherited: Inventory Dispensing -> Inventory Provider Access) | give Organizational: Pharmacist `Task: stockmanagement.stockItems.dispense` directly instead of inheriting Inventory Dispensing | missing in v4 (only non-admin Get Users left) | SEC-0401 (P1), SEC-1308 (docker/, unscanned) |
| T | Front desk / therapist re-grid a ward or move any patient's bed over REST (Edit Admission Locations alone passes `setBedLayoutForAdmissionLocation`; the pair passes assign / unassign) | server-side end-visit / bed-release path; then drop the pair from Registers Patients and Writes Clinical Notes | accepted for dev only (owner) | SEC-1352 (P2), SEC-1353 (P3) (docker/, unscanned) |
| E / R | Nurse / pharmacist place, discontinue or revise any order and name another provider as orderer (cosign cosmetic) | cycle 4 Send for cosign, then drop Add Orders; pharmacist half can go now (Edit Orders covers fulfiller PATCH) | accepted for dev only (owner) | SEC-1354 (P2) (docker/, unscanned) |
| E | Roles-verify allow-list passes Get Users on any role, so a regression is not caught | restrict the allow-list to named stock roles; wire into `make gates-prod` | missing | SEC-1308, SEC-1271 residual |
| D | Role reassignment by name or unknown uuid answers 200 and stores no roles (user locked out) | reassign with the seeder (resolves names to uuids, skips missing roles) and read roles back | runbook change requested | — |

## 13i. Cycle-2 roles live (TASK-0064 v6 applied and kept), REST error bodies, attachment retention: added 2026-12-19 (SEC-REVIEW 2026-12-19)

| STRIDE | Threat | Mitigation | Status | SEC |
|---|---|---|---|---|
| E | Staff login holds admin privileges via `Privilege Level: High` | v6 `-nopending` live; independent closure over live `GET /role` + `/user` (34 roles, 20 users): only the admin chain reaches High; no non-admin login holds Edit Users / Edit User Passwords / Get Users / Manage Roles / Privileges / Providers / Global Properties / Modules / Scheduler | done in dev; no gate keeps it (checksum trap, no roles-verify in `gates-prod`) | SEC-1271 (P1 -> P2) |
| I / E | Pharmacist reads colleagues' nsec through Get Users | pharmacist no longer inherits Inventory Dispensing; Get Users = admin logins only | done for non-admins; admins still read every key (server custody) | SEC-0401 (P1 -> P2), SEC-0219 (P1) |
| T | Any staff swaps another provider's npub via Manage Providers | Manage Providers held by no non-admin; phone uses `/agenticmrs/me/npub` | dead fallback left in code | SEC-1270 (P1 -> P3) |
| E / R | Nurse / pharmacist place or revise orders (cosign cosmetic) | v6 removes Add Orders; server refuses (403, nothing stored) | closed in dev; cycle 4 must enforce cosign server-side | SEC-1354 closed, SEC-1420 (P3) |
| I | Front desk reads every obs of every patient (core-wide Get Observations + Get Encounters + Get Patients) | module endpoint for clerk note / record / photo returning only the uuid, or encounter-type view privileges | missing (granted for BUG-0228) | SEC-1401 (P3 -> P2) (docker/, unscanned) |
| I | Front desk / lab tech / therapist read the ward census (Get Beds) | server-side end-visit / result-save path; drop Get Beds | missing | SEC-1400 (P3) (docker/, unscanned) |
| I | REST errors return full Java stack traces in `error.detail`, also unauthenticated (GP `webservices.rest.enableStackTraceDetails` = true) | GP false via Initializer; generic error bodies | missing (config only) | SEC-1421 (P2) (docker/, unscanned) |
| D | 6 MB pre-auth upload bodies on `/attachment`, no rate / connection limit | `limit_req` / `limit_conn`, per-user quota | missing | SEC-1410 (P3) (docker/, unscanned) |
| I | Voided record file stays on disk, plus an orphan copy | retention / purge of voided complex obs | missing | SEC-1422 (P3), SEC-0472 |
| T | Any Add Observations holder attaches a file to any patient (REST upload skips Create Attachments) | module-side check / upstream fix | missing | SEC-1383 (P3) (docker/, unscanned) |
| I | Photo uploaded with EXIF (GPS) | re-encode / strip EXIF | missing | SEC-1390 (P3) |
| E | Roles regress silently (re-pinned / older CSV, REST role edit, Initializer checksum skips a corrected CSV) and production still ships | roles-verify + live dry run + drift in `make gates-prod`; only the approved CSV in the mounted dir, sha256 in the release | missing (TASK-0069 A1) | SEC-1440..1444 (P2) (Makefile / docker/, unscanned) |
| I | DB dumps in `docker/data/backups` are plain gzip, mode 664, no retention, and carry every clinician's nsec | encrypted dumps, 600, retention + restore test (owner rule 2026-12-19: not before production) | missing | SEC-1445 (P2), SEC-0009 (docker/, unscanned) |
| I | DB password on command lines (upstream healthcheck, runbook mysqldump, db-shell) | option file / MYSQL_PWD from a secret | missing | SEC-1446 (P3), SEC-0010 |
| E / I | Roles v7 (TASK-0067): pharmacist Add Orders not limited to drug orders on the server; clerk core-wide obs write; read-for-all widens PHI read to every persona | module order-type check; encounter-type scoped writes; read matrix + read audit or owner acceptance | upcoming (ids reserved, tag when v7 lands) | SEC-1447 / 1448 / 1449 (P2), SEC-1450 (P3) |

## 13j. Cosign (pending orders) and order acknowledgement live: episodes 1.4.1 + roles v8: added 2026-12-19 (SEC-REVIEW 2026-12-19b)

New PHI tables: `agenticmrs_pending_order`, `agenticmrs_pending_order_event`, `agenticmrs_order_ack`. Trust boundary: the
submitter (nurse, no Add Orders) writes a basket that becomes signed orders under the cosigner's name, so the basket is
attacker-controlled input to the cosigner's signature.

| STRIDE | Threat | Mitigation | Status | SEC |
|---|---|---|---|---|
| E | Nurse signs orders directly, or names herself / an ineligible user as cosigner | no Add Orders on the nurse (live); cosigner must hold Cosign Orders + Add Orders (server filter + submit check); self = 400; own submission = 403 at cosign | done (live probes + smoke_v8 87/87) | SEC-1420 (P3 -> P4) |
| S / R | Submitter sets the orderer or another patient | orderer forced to the acting provider + re-checked on every built order; basket / order patient must match; `onlyFields` on every body | done | n/a |
| T | Basket smuggles order fields the cosigner never sees (fulfillerStatus COMPLETED, free-text dosingInstructions, scheduledDate, accessionNumber, orderType ...) | allow-list order keys; lines describe every clinical field | missing | SEC-1473 (P2) |
| T / E | REVISE line names another patient's active order as previousOrder; core stops it without a patient check, so the cosign stops another patient's medicine | previousOrder = active order of this patient, same orderable, checked at submit and cosign; lines show what is replaced | missing | SEC-1474 (P2) |
| E / R | Admin (Cosign Any Order) cosigns anyone's request silently | reason required, flagged event, notice to the named cosigner | missing (privilege = admin chain only, live) | SEC-1461 / 1472 (P2) |
| S | Shared / unlocked phone cosigns as the doctor in one tap | e-signature decision shared with Sign order | owner decision | SEC-1471 / SEC-0320 (P2) |
| I | Non-party clinicians read any patient's pending orders | readers = nurse / doctor / mid-level / admin, who already read the chart; follow B3 chart scoping | accepted for dev (parity with chart) | SEC-1460 / 1470 (P2 -> P3) |
| I / R | Basket JSON outside order-table controls, kept forever; reads not audited; event rows not tamper-evident | retention + encryption at rest (C3); read audit (W-20); hash-chained events | missing | SEC-1462 / 1463 (P2) |
| T / R | Any acknowledger records a "pharmacist" verification (scope chosen by the caller) | bind scope to role or one privilege per scope | missing, confirmed live on v8 | SEC-1372 / 1380 (P2) |
| I | Clinic-wide acknowledgement lists across patients, caller-chosen location | scope lists to the user's locations | missing, confirmed live | SEC-1370 / 1381 (P2) |
| T | Cosign races (double cosign, cosign vs withdraw) | `SELECT ... FOR UPDATE` on the row; repeat = `alreadyCosigned`; one transaction for encounter + row | done | n/a |
| I | Search injection in `cosigners?q=` | wildcards / escapes stripped, HQL bound parameters, min 2 / max 50 chars, max 20 rows; quote probe = 0 rows | done | n/a |

## 13k. Mid-level supervising doctor (TASK-0071, ADR 0016) + basket integrity fixes: episodes 1.5.0 (built, not deployed): added 2026-12-19 (SEC-REVIEW 2026-12-19c)

Trust boundary: a mid-level (holds Add Orders + Cosign Orders) saves orders and notes; the server must record an eligible
supervising doctor on each. The supervisor is recorded, not asked. The control is a module AOP advice on the
EncounterService / OrderService proxies, so any write path that skips those proxies skips the rule.

| STRIDE | Threat | Mitigation | Status | SEC |
|---|---|---|---|---|
| E | Mid-level saves an order with no supervisor (REST /encounter, /order, discontinue, order group, cosign) | `SupervisorGuard` on both service proxies, nested saveOrder skipped by thread-local identity; cosign adds the supervisor before build | done (source review, 186 tests) | n/a |
| E | Mid-level saves a NOTE through ObsService, fhir2 Encounter / Observation (Hibernate `saveOrUpdate`, no service proxy) or a VisitService cascade | ObsService advice + Hibernate-level check, or deny fhir2 writes to mid-levels | missing (orders are not creatable through these) | SEC-1481 (P3) |
| S / R | Mid-level names any doctor (or an admin account) without that doctor's knowledge; reuses an old encounter's supervisor for new orders | clinical-role eligibility, notice + "signed under my supervision" review, team / location scope | missing | SEC-1480 (P2) |
| E | Super user, daemon or missing role turns the rule off | `hasRole(r, true)` (super-user shortcut off); daemon = `Daemon.isDaemonThread` / daemon user only; missing / retired encounter role = 400 for every mid-level save (fail closed). Renaming the "Organizational: Mid-level Provider" role turns the rule off (fail open, admin-only) | done / accepted | n/a |
| I | Staff directory enumeration via `/supervisor/candidates` | every caller already holds Get Providers (stock /provider?q=) | accepted for dev | SEC-1482 (P3 -> P4) |
| T | Basket smuggles order keys (SEC-1473) / cross-patient REVISE (SEC-1474) | key allow-list per type, Simple dosing, ROUTINE / STAT, TestOrder-class orderType; previousOrder = active order of this patient, same class and orderable, at submit and cosign; stored baskets re-validated at cosign; lines show every field + "replaces" | done in 1.5.0 (source review) | SEC-1473 / 1474 closed |
| T / E | Basket reference given as an object `{"uuid": .., "<prop>": ..}`: the REST conversion loads the entity and sets the other keys, under the cosigner's session, invisible in lines | uuid strings only for every reference | missing | SEC-1483 (P2) |
| T / E | Same nested-object write on every stock REST POST (obs concept / order / person ...) without Manage / Edit privileges | verify (rollback-only test); reject non-uuid keys in nested refs | unverified, platform | SEC-1484 (P2, P1 if confirmed) |

## 13l. Internal consults (TASK-0072, ADR 0017): episodes 1.6.0 (built, not deployed): added 2026-12-20 (SEC-REVIEW 2026-12-20)

Trust boundary: a requester (Request Consults) addresses a service or a named consultant; responders (Respond To
Consults) act on it. Service membership is a provider attribute ("Consult service"), so whoever can edit providers
decides who joins a service queue. The answer is a note saved through the normal POST /encounter path and linked by
uuid; the module builds no encounter.

| STRIDE | Threat | Mitigation | Status | SEC |
|---|---|---|---|---|
| E | Non-party accepts / declines / answers; requester answers their own consult; two members both take a service consult | assignee, or service member while unassigned, never the requester (same user); `SELECT ... FOR UPDATE` refresh before every status / assignee check, so the second member gets 400 "already accepted by" | done (source review, 31 service tests) | n/a |
| E | Non-admin joins a service queue (edits their own "Consult service" attribute) | provider attributes need Manage Providers (REST ProviderService, fhir2 Practitioner DAO `@Authorized` Manage Providers and only the telecom attribute type); held by admin logins only (roles v6-v8) | done / accepted for dev (no admin override, membership edits only in core audit columns) | n/a |
| T / S | Consultant links another patient's note, an old note or a note already answering another consult | same person, not voided, created after the request (server dateCreated), GP note types, one consult per note (query) | done; parallel double-link race and backdated encounterDatetime remain | SEC-1504 (P4) |
| S / R | Consultant links a colleague's note by adding their own provider to it (Edit Encounters) or a note that merely names them | require creator = caller; show the note's creator | missing | SEC-1503 (P3) |
| T | Nested-object references in the body (the SEC-1483 / 1484 pattern) | every reference must be a String matching `^[0-9A-Za-z-]{1,38}$`; `onlyFields` on every body; `close` must be a JSON boolean; text fields must be strings | done | n/a |
| I | Consult question / context read by any Request / Respond holder for any patient | own lists only for inbox / requests; `?patient=` needs the uuid; readers already hold Get Encounters + Get Observations | accepted for dev (follow B3) | SEC-1500 (P3) |
| I | Free text at rest forever; no read audit; events not tamper-evident | retention (TASK-0003), read audit + hash chain (W-20) | missing | SEC-1501 / SEC-1502 (P2) |
| T | KB injection into the generated attribute type / frontend config | repo JSON (reviewed), `csv.writer` quoting, `json.dumps`, uuid / id / SNOMED regexes, urgency ids fixed by the server enum; labels are rendered as React text | done | n/a |

## 13m. Medication administration record + AI label check (TASK-0074 / 0075, ADR 0018): episodes 1.7.0 + ai-gateway `/v1/med-label` (built, not deployed): added 2026-12-20 (SEC-REVIEW 2026-12-20b). Status per row on live 1.7.3: §13n.

Trust boundary: a dose is a core encounter of type Medication administration that has one obs group, and every obs in
it carries `Obs.order`. The module's `MarGuard` (EncounterService + ObsService advice) runs R1-R15 at save time. The
phone sends the label photo to the ai-gateway, which only extracts text. The phone then passes that extraction to the
module as `labelCheck`, and the module compares it with the order. The extraction travels from gateway to module
through the client and is not signed.

| STRIDE | Threat | Mitigation | Status | SEC |
|---|---|---|---|---|
| T / E | Two nurses record the same slot at once | `refresh(order, UPGRADE)` (order row lock), then a locking read (`... for update`) of the existing doses, inside the EncounterService transaction (advice after the transaction interceptor) | done (source review) | n/a |
| T | Client sets server-written fields (timing, warnings, weight used, label result / fields / engine) on a new dose | client copies dropped and recomputed in `checkSave` | done for a new MAR encounter; bypassed through other-type encounters, retyping and the visit cascade (next rows) | SEC-1551 / 1552 / 1531 |
| T / E | Fake "given" record pinned to any patient's order from an encounter of another type (clerk / pharmacist through `POST /obs` or `/encounter`), which blocks the real dose as a duplicate | none: the records query matches only `obs.order` + the group concept | missing | SEC-1551 (P2) |
| T / E | An existing dose is edited at encounter level (re-dated, retyped to escape the guard, or a forged Visit Note group is retyped into MAR) | only new obs / providers are refused | missing | SEC-1552 (P2) |
| T / E | fhir2 Encounter / Observation writes and `POST /visit` nested encounters skip EncounterService, the guard and the type's edit privilege | none | missing; visit cascade to be verified (P1 if it persists) | SEC-1531 (P2) |
| S | A dose is pinned to another patient's order inside a MAR encounter | the order's patient must be the encounter's patient; the visit must be the same patient; `complete()` copies order / person / datetime / encounter onto every member | done | n/a |
| S | Second checker is only named, not authenticated | not in the default `ai_label` mode | open | SEC-1530 (P2) |
| S / R | Forged or stale `labelCheck` (no photo, or an earlier dose's extraction) is stored as "label matches" | shape and length checked; exact compare | inherent; gateway HMAC token recommended | SEC-1553 (P2) |
| T | Compare false match: a thousands comma in the order strength, a single ingredient of a combination product, an ambiguous D/M expiry | no fuzzy matching; LASA and 10x strength tests | defects found | SEC-1554 (P2) |
| R / E | Corrections | void with a reason only. Own record within 24 h: Administer Medications. Otherwise: Correct Medication Administration. Edit Encounters + Edit Observations and the type's edit privilege (core) are also needed. Unvoid, purge and obs-level edits are refused. | done; `transferEncounter` not guarded (not reachable from REST) | SEC-1555 (P4) |
| I | Ward list aggregates names, ids and medicines per location with no ward scoping | the location and ADT GPs must be set; at most 200 patients | accepted for dev | SEC-1532 (P3) |
| I | Label photo (wristband name / ID) at rest or in logs | memory only; nginx body kept in memory; the log line holds counts only | done for the gateway; Ollama / Claude Code internals not reviewed | SEC-1542 (P2) |
| I | Label photo sent to a cloud model with no BAA (dev engine claude-code is the default) | synthetic photos only; production engine medgemma (local) | dev only; production blocker | SEC-1540 (P1) |
| T | Prompt injection printed on the label | the model never sees the order; fixed schema; exact compare; no tools / MCP / settings for Claude Code | partial (no injection eval) | SEC-1544 (P3) |
| D / E | Image abuse (bomb, polyglot, metadata) | 1 MB, magic bytes = declared type, 64-4096 px from the header | partial (no re-encode, EXIF not stripped server-side) | SEC-1556 (P4) / SEC-1541 (P2 rate limit) |
| R | Eval validity | 69 synthetic cases, 0 false matches with the Python reference compare | the production Java compare is not evaluated; no held-out set | SEC-1557 (P3) |
| T | Knowledgebase GP injection or missing config | Jackson parse plus typed checks (no regex from config); invalid or missing config means saves are refused (`notConfigured`); XML escaped by kb-sync; only admins can write the GP | done; a draft-status config is accepted | SEC-1555 (P4) |

## 13n. MAR live on episodes 1.7.3 + roles v11, signed label token, order-complete endpoints: added 2026-12-20 (SEC-REVIEW-2026-12-20c)
Since 1.7.0: the stored row is compared with the incoming object (read on a separate stateless connection), every guard
check is SUPPORTS + read-only (it begins, flushes and commits nothing), and only a new dose runs in a read-write
transaction (`enforceNewDose`, REQUIRED, rollback on any Throwable) that also holds core's save. The ai-gateway now
signs the extraction (HMAC-SHA256 token). The module verifies the token and takes the label only from it. Mark done
and Undo go through module endpoints that write an append-only event.

| STRIDE | Threat | Mitigation | Status | SEC |
|---|---|---|---|---|
| T / E | Two nurses record the same slot at once | order row `refresh(UPGRADE)` + dose read `FOR UPDATE` inside the one transaction that also commits the dose | done (1.7.3: the locks are held until the dose commits) | n/a |
| T | A refused edit is persisted anyway (guard transaction flushes the caller's session) | guard checks SUPPORTS / read-only; stored state read on a separate connection; refusal throws before any write | done, live smoke_v12 r2 | SEC-1580 closed |
| T / E | A dose record is re-dated, retyped out of the MAR, or a record is retyped into the MAR over REST | stored-row compare in `classifyEncounterSave` / `checkExistingEdit` | done, live smoke_v12 r2 | SEC-1552, SEC-1581 closed |
| T / E | Fake "given" from an encounter of another type, or an obs pinned to another patient's order | records query bound to the MAR type and the order's patient; dose concepts refused outside a MAR encounter | done, live smoke_v12 r2 | SEC-1551 closed |
| T / E | fhir2 writes, `POST /visit` nested encounters, and SEC-1484 nested references into a dose encounter flushed by another core transaction | `MarFlushGuard` (Hibernate interceptor), live since 1.7.5 | done: smoke_v13 34/34 on 1.7.5 and 1.7.9 (SEC-REVIEW-2026-12-23); fhir2 DELETE, patient merge / void / unvoid and concurrent nested edits: smoke_v14 35/35 on a clone, no bypass (2026-12-24); legacy patient void / unvoidPatient ("Restore Patient"): smoke_v14 P3 / P4 38/38 on a fresh 1.8.1 clone, unvoid refused and rolled back (2026-12-24, setup); left: fhir2 and legacy refusals are 500 with exception text | SEC-1531 closed, SEC-1594 narrowed (P3 LOGGING) |
| S / R | Forged or replayed `labelCheck` | gateway HMAC token: user = session user, 5 min, one-use nonce in the dose transaction; label, engine and model only from the token; anything else = `not_done` | done, live (match / replay / other user / tamper) | SEC-1553 closed |
| S | One photo used on another patient's order of the same drug within 5 minutes; a refused save frees the nonce | patient fields compared when printed; nurse check | residual by design, owner acceptance needed | SEC-1563 (P3) |
| I / T | HMAC key: plaintext file, mode 640, no rotation / key id; module path from a GP | gitignored, read-only mounts, never logged | open | SEC-1570 (P2), SEC-1562 (P3) |
| T | Compare false match (comma strengths, combinations, D/M expiry, two names) | SEC-1554 fixes + strict names; Java decider scored in the eval | done; eval 0/102 false matches on synthetic photos | SEC-1554 closed, SEC-1557 (P3) |
| T | Prompt injection printed on the label | as §13m plus strict names; 11 injection photos, 0/11 after the fix | residual: a single-name override still matches | SEC-1544 (P3) |
| D | Image abuse | Pillow re-encode, real size checked, bomb guard, metadata stripped | done; in-process decoder | SEC-1556 closed, SEC-1571 (P4) |
| E / R | Mark done / Undo | Edit Orders + Get Orders; non-drug, active, patient not voided; order row lock; own undo within 24 h, else Undo Any Order Completion (admin); `changedSince` never overwrites a later change; idempotent client uuid; append-only event | done, live smoke_v12 r2 | SEC-1520 closed, SEC-1561 (P3) |
| E | Stock `POST /order/{uuid}/fulfillerdetails` sets any order's status (drug orders included) with no event | none | open | SEC-1521 (P2) |

## 13o. MAR revision chains (Renew / Change dose): episodes 1.7.6-1.7.9, live: added 2026-12-23 (SEC-REVIEW-2026-12-23)
A dose may now name an order that is not the one it is stored on. The server walks `Order.previousOrder` (at most 10
steps, only orders ended within 72 h of now, same patient, same drug concept, loop-safe). A missed slot of an earlier
order is stored on that order. A slot still open at the renewal is stored on the active order (BUG-0364). The label
token is checked against the order the client named.

| STRIDE | Threat | Mitigation | Status | SEC |
|---|---|---|---|---|
| E / T | Record on, or read, another patient's order by naming it (or a renewed order of theirs) in `obs.order` | `earlierSlotHead` returns early on another patient; R1 / `checkPatientAndVisit` refuses with no order number; the chain walk stops at another patient or drug; shape (b) searches only the encounter patient's orders | done (probe: 3 shapes refused "belongs to another patient", cross-patient link not followed) | n/a |
| T | Chain bounds set by the client | depth 10 and 72 h are server constants; late entry checked on both the dose time and the slot | done | n/a |
| T | A NEW order with a previousOrder link is treated as a renewal | none: any link is followed | open | SEC-1592 (P4) |
| T | Two Givens across a renewal commit | only the newest order row is locked; shape (b) locks the head after the earlier order | open (sub-second race) | SEC-1590, SEC-1591 (P3) |
| R | Label photo taken for one order of the chain, dose stored on another | compare uses the stored order's drug and the encounter patient | the stored label does not name the token's order | SEC-1593 (P4) |
| I | Refusal words name order numbers | only orders of the same chain (same patient) are named | done | n/a |
| T | Guard flushes or commits the caller's session | new reads are FlushMode MANUAL; one more `refresh(UPGRADE)` of the head row | done (no flush / commit found) | n/a |

## 13p. Staff credentialing (TASK-0077, ADR 0019): episodes 1.8.1 + ai-gateway `/v1/credential-extract` + roles v12, live; account tool (TASK-0076): added 2026-12-24 (SEC-REVIEW-2026-12-24)
Admin only (Settings > Credentialing). Privileges `AgenticMRS: View Credentials` / `Manage Credentials` on Organizational:
System Administrator only (roles v12), so super_admin and persona-clinicadmin hold them. Staff PII (licence / DEA numbers,
scans, reference letters), not patient PHI. Files under the app data dir `agenticmrs/credentials/<provider>/<doc>.<ext>`.

| STRIDE | Threat | Mitigation | Status | SEC |
|---|---|---|---|---|
| E | Non-admin reads or writes credentialing records, downloads a document, accepts an extraction, builds a mailto | `@Authorized` on every service method + `require()` inside; upload checks Manage before reading the multipart; gateway checks Manage Credentials | done, live: anonymous 401, doctor / nurse / midlevel / pharmacist / lab_tech / clerk / noaccess / therapist 403 on config, providers, alerts, credential list, file download, mailto (SEC-REVIEW-2026-12-24 probe); upload / extraction / credential-extract 403 for nurse (smoke_cred 35/35) | n/a |
| T / I | Path traversal through the file name or uuid | storage path from server uuids only (regex), canonical-path check under the root; client file name only for display (folders, quotes, control chars stripped); Tomcat refuses encoded slashes (400) | done | n/a |
| T | Store root moved by a global property | 1.8.2: root must resolve inside the app data dir (canonical), GP save refused by `StorageDirGuard`, re-checked on every use | done (security recheck 2026-12-24) | SEC-1782 closed |
| T | Non-document or active content stored and served back | magic bytes (PDF / JPEG / PNG) + size; download: attachment, nosniff, CSP sandbox, no-store; no malware / active-content scan; phone: no in-app PDF View (download only), images as `<img>` | open | SEC-1772 (P2); SEC-1785 closed |
| I | Documents and rows in clear at rest; voided files stay; backend multipart temp file | owner-only files / dirs; no encryption, no retention; Tomcat work / temp on tmpfs (multipart spool in RAM); since 2026-12-24 20:22Z nginx `auth_request` refuses unauthenticated / unprivileged `/document` bodies before reading them (live: 2 MB anonymous = 401 in ~3 ms) | open | SEC-1770, SEC-1771 (P2), SEC-1781 (P3, narrowed: core MultipartFilter on every other path, direct backend:8080) |
| I | Storage path in an error body | 1.8.2: one fixed message, no cause | done | SEC-1783 closed |
| R | Who viewed / downloaded a scan; who changed a licence status or expiry and from what | 1.8.2: append-only `agenticmrs_credential_history` + `GET .../{kind}/{uuid}/history` (View Credentials: nurse / doctor / clerk / noaccess 403, anonymous 401, live); reads / downloads still not audited | open (reads) | SEC-1774 (P2); SEC-1780 closed |
| S / T | mailto header injection | address must be one plain address; placeholders stripped of control chars; RFC 6068 percent-encoding on server and phone; phone refuses a non-`mailto:` href; server sends nothing | done | SEC-1773 (P3, content / sender account) |
| E | Proxy Manage Providers for the summary attributes | narrow (six attributes, one call, removed in finally); every holder of Manage Credentials today already holds Manage Providers | open (becomes real with a credentialer persona) | SEC-1775 (P3) |
| T | AI invents or is injected into fields; AI provenance | extraction only, schema, grounding on the PDF text path, scope rules, human Save, module re-checks; kept / notKept computed by the server; 1.8.4: module verifies a gateway HMAC receipt when a key is set (not issued or set yet: every record client-asserted); the receipt does not cover the fields / confidence / user | open | SEC-1596, SEC-1597 (P3), SEC-1784 (P4, narrowed) |
| I | Staff document to a cloud model | dev engine claude-code with synthetic documents only; cloud providers dropped unless `AGENTICMRS_ENV` is exactly dev/development with `allow_cloud_for_staff_pii: true`, or production with `production_allow_cloud_for_staff_pii: true` (absent = refused); unset / other env refuses; "local" providers with an off-host endpoint refused | done (2026-12-24, confirmed by security) | ~~SEC-1598~~ closed |
| D / E | Untrusted PDF parsed by poppler; large bodies pre-auth | child with CPU / AS / FSIZE limits via a wrapper exec (no preexec_fn), own process group, stdout cap 16 MB, pipes, 20 s timeout; no sandbox; nginx holds bodies in memory only after `auth_request` passes; rate / connection limits and per-call gateway audit line (all live 2026-12-24) | open | SEC-1595 (P2), SEC-1776 (P3, narrowed), SEC-1599 (P2, narrowed), SEC-1793 (P4); SEC-1788 closed |
| E | Leaver or demoted user keeps a signed-in session (account tool retire / move) | `SessionRevokeFilter` (every Tomcat path) + `revoke-sessions` (Edit Users); 1.8.4: `SessionCacheAdvice` drops the cache on core user / role writes, role-definition fingerprint per session; live 2026-12-24 (generated users): move = 401 on the first request (0.0 s), revoke at once, ai-gateway 2.0 s | P1 part closed; left: role-definition path not live-tested (roles change), fingerprint recorded at first request, SQL / other-node edits within 10 s, implicit roles, fail-open on DB error | SEC-1624 (P2, narrowed) |
| I | Account tool reads every user's properties (incl. Nostr keys) and writes the map back | not printed or logged; audit redacts password keys; roles-only writes; since 1.8.4 the tool reads `GET accounts/{uuid}/open-work` (Edit Users, no-store, no patient data; live: nurse / unprivileged 403, anonymous 401, bad uuid 400); the full-map REST fallback is gone; SQL fallback only for episodes < 1.8.4 | open (narrowed) | ~~SEC-1622~~ closed (confirmed by security 2026-12-24), SEC-1789 (P3), SEC-0401 (P2) |
| I | Nostr secret key in REST user representations; dev runtime encryption key in an agent log | 1.8.3/1.8.4: key moved to `agenticmrs_user_secret` (writes: own or Edit Users, table only, confirmed live); `UserPropertyRedactionFilter` on every `/ws/rest/*` response (nested reps, inner path forms, XML refused: confirmed live, 240 probes); `me/messaging-key` own-only + no-store; admin / clerk / therapist keys rotated | open: **SEC-1798 reopened 2026-12-24**: the filter mapping is matched on the raw URI, so outer forms (`/ws/%72est/`, `/ws/rest;a=b/`, `/ws//rest/`, `/%77s/rest/`, `//ws/rest/`) with a cookie session skip it; the 6 user_property copies (-39 off) are readable: admin's by every login incl. noaccess, all 6 (lab_tech current) by super_admin | **SEC-1798 (P1)**, SEC-1786, SEC-1790 (P2), SEC-1787 (P3) |
| I | REST error bodies | 1.8.3: canonical JSON unmapped path = 404 (live); left: Accept xml = 200 + stackTrace, outer path forms (SEC-1798) = 200 + full serialized exception (anonymous), signed-in non-JSON Accept = 500 HTML with ~130 frames | open (narrowed) | SEC-1792 (P3), SEC-1421 |

## 14. Open questions (human)
- Hosting model (single-tenant vs multi-tenant) changes isolation threats for §5/§6.
- Accepting the dev-only P3 DB host port (SEC-0008) is a risk acceptance → human sign-off required if kept beyond Phase 0.
- Nostr key custody (SEC-0213/0219/0401) and PHI in DMs (SEC-0216): owner must pick device keystore vs NIP-46 signer, and whether PHI is allowed in DMs at all, before any real data.
- Server roles: replacing the `Privilege Level: High` inheritance (SEC-1271) is a roles/privileges change → owner approval. Approved 2026-12-16, applied 2026-12-17 (TASK-0057 v2), rolled back 2026-12-18 05:40Z (3 × S1); open: v3 decision (Edit Admission Locations on visit roles, see SEC-REVIEW-2026-12-17 addendum), narrow the stock roles (SEC-0401/SEC-1308), and a roles-verify gate (gate change). 2026-12-18: v3 superseded by TASK-0064 v4 (draft, not applied); security verdict go-with-changes (SEC-REVIEW-2026-12-18); risk acceptances SEC-1352/1353/1354 need the owner's sign-off; SEC-0482 (scan docker/) still blocks these tags from the register. 2026-12-19: v6 applied and kept (owner go 2026-12-18); SEC-1271 -> P2, SEC-1270 -> P3, SEC-0401 -> P2 (SEC-REVIEW-2026-12-19); open: roles-verify gate, SEC-0482, clerk core-wide obs read (SEC-1401 P2).
- SEC-1484 (stock REST nested-object writes): confirmed 2026-12-22 (H2 test, SEC-REVIEW-2026-12-22), P1 for production. The owner decides between a servlet filter and patching the REST module (ADR).
- SEC-1563 (label token not bound to the order / patient): accept the residual for production or require the binding; owner decision.
- India DPDP Act 2023 obligations alongside HIPAA (consent, breach notice) — needs a control map like `hipaa-controls.md`.
