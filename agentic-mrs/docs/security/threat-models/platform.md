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

## 7. ai-gateway — planned (Phase 3; plan §7.2, §7.4)

| STRIDE | Threat | Mitigation | Status | SEC |
|---|---|---|---|---|
| S | Features or agents bypass gateway and call vendor SDK directly | Single egress; `sec-tags` blocks vendor imports outside `ai-gateway`; egress firewall | present (gate) / egress planned | — |
| T | Prompt injection via chart text, documents, 835 remarks | Treat record text as data; tool permissions enforced by gateway; output schema validation | planned | — |
| T | AI writes to chart/claims/permissions | Human confirmation required for every write (CLAUDE.md rule 3), enforced server-side | planned | — |
| R | Unattributed AI suggestions | Log feature, model, prompt-template version, user, accept/dismiss (redacted) | planned | — |
| I | PHI sent to cloud model without BAA / beyond minimum | `cloud_requires_baa`, `phi_to_cloud: deidentified`, redaction before egress, zero retention | planned | — |
| I | PHI in AI logs/cost metering | Redacted logging only | planned | — |
| D | Cost/runaway agent loops | Per-feature quotas, kill switch, step limits | planned | — |
| E | Model output triggers privileged tool | Tools scoped per feature and per user privilege; no admin tools | planned | — |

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
| SEC-0402 | P2 AI-OUTPUT | `docker/ai-gateway/app/contract.py` draft_order |
| SEC-0403 | P3 INPUT | `docker/gateway/agenticmrs-default.conf.template` /relay X-Real-IP |

Proposed fix (gate change, so it needs human approval): stop excluding `ai-gateway` paths (only exempt them from the vendor-SDK pattern); add `docker`, `harness/cron`, `.github` and the root `Makefile` to the scan set, and add `.yml/.yaml/.toml/.conf` plus the extension-less `Makefile` to the file types. Until then, this table is the record for those ids. `--next-id` only sees scanned ids (it returns SEC-0017 today), so it will collide with SEC-0050 once the scanned range reaches it.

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
| T | Assistant `draft_order`: hallucinated/injected drug or dose prefilled at one_tap | Human taps Sign order on a review card; drug/dose not grounded in user's words | partial | SEC-0402 |
| S | Order signed on an unlocked phone by someone else | Re-auth (PIN/biometric) at Sign | missing | SEC-0320 |
| E | Engine switch (cloud vs local) by role name, no audit | Dedicated privilege + audit; claude-code removed in production | partial | SEC-0240, SEC-0241, SEC-0125 |
| I | Patient phone/address visible to every phone persona | Persona field filtering | missing | SEC-0321 |
| I | Secrets/PHI in gateway logs | `log()` gets fixed vocabulary only; CLI stdout/stderr never logged; seed prints npub prefix only, never nsec | present | — |

## 14. Open questions (human)
- Hosting model (single-tenant vs multi-tenant) changes isolation threats for §5/§6.
- Accepting the dev-only P3 DB host port (SEC-0008) is a risk acceptance → human sign-off required if kept beyond Phase 0.
- Nostr key custody (SEC-0213/0219/0401) and PHI in DMs (SEC-0216): owner must pick device keystore vs NIP-46 signer, and whether PHI is allowed in DMs at all, before any real data.
- India DPDP Act 2023 obligations alongside HIPAA (consent, breach notice) — needs a control map like `hipaa-controls.md`.
