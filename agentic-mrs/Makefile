# Lean harness entry points. All gates run locally and in CI.
.PHONY: gates gates-prod register phi license up down artifacts package repin-images status logs db-shell seed seed-patients seed-long-history seed-workflow seed-scenarios seed-refresh seed-nostr seed-personas kb-check kb-sync kb-reload kb-watch kb-verify ui-build ui-test ui-reload ai-test ai-eval ai-eval-chart ai-eval-med-label ai-eval-chart-agent ai-reload ai-up ai-down ai-status asr-setup ai-eval-transcribe h2-cert h2-up secrets rotate-dev-key accounts accounts-test

gates:          ## run every gate (unimplemented gates report SKIP)
	@harness/gates/run-all.sh
# SEC[P2|AUTHZ|SEC-1440]: `make gates-prod` (run-all.sh --prod) runs no roles check: roles-tools/verify.py against the deployed effective-*-nopending.json + admin-class closure (SEC-1441), dryrun_v4.py --live per persona (SEC-1442) and drift_v4.py against the last approved dump (SEC-1443) are run by hand only, so a re-pinned or older roles CSV, a REST role edit or the Initializer checksum trap (SEC-1444) can give staff Privilege Level: High again and production still passes. Wire all three as a blocking prod gate before production (gate change = human approval; owner: setup + security; residual of SEC-1271; TASK-0069)
gates-prod:     ## production gate: also fails on open P1/P2 security tags
	@harness/gates/run-all.sh --prod
register:       ## rebuild docs/security/register.md from SEC tags
	@harness/gates/sec-tags.sh
phi:
	@harness/gates/phi-scan.sh
license:
	@harness/gates/license-headers.sh

# ── Runtime: upstream O3 distro + AgenticMRS overlay ─────────────────────
# Upstream reference distro: src/distro in the dev tree, or .. when this folder is packaged as agentic-mrs/ inside the
# distro clone (make package, TASK-0032). Override: make up DISTRO_DIR=/path/to/openmrs-distro-referenceapplication
DISTRO_DIR ?= $(if $(wildcard src/distro/docker-compose.yml),src/distro,..)
# Optional HTTP/2 (TLS) gateway listener on AGENTICMRS_H2_PORT (default 8443), ADR 0013. On once a dev cert exists
# (make h2-cert); AGENTICMRS_H2=0 turns it off, AGENTICMRS_H2=1 insists. Port 80 (plain HTTP/1.1) is the same either way.
H2_CERT = docker/data/certs/h2/fullchain.pem
AGENTICMRS_H2 ?= $(if $(wildcard $(H2_CERT)),1,0)
H2_PORT = $(or $(AGENTICMRS_H2_PORT),8443)
COMPOSE = docker compose --project-directory docker -f $(DISTRO_DIR)/docker-compose.yml -f docker/compose.agenticmrs.yml$(if $(filter 1 true yes,$(AGENTICMRS_H2)), -f docker/compose.h2.yml)
PORT ?= 80
# 1.1.1 (TASK-0040): file name bump so `make artifacts` rebuilds stale 1.1.0 builds (no schema change)
# 1.7.3 (TASK-0074 MAR + TASK-0075 label token + BUG-0330 order complete; guard transaction fix for SEC-1580 / SEC-1581)
# 1.7.4 (SEC-1563): label token v2 bound to order + patient; needs the v2 ai-gateway (no schema change)
# 1.7.5 (SEC-1531): flush-time guard on dose records (no schema or privilege change)
# 1.7.6 (BUG-0352 / BUG-0356 etc.): revision-chain doses count for duplicate / interval / 24 h checks + due list (no schema or privilege change)
# 1.7.7 (BUG-0360): unrecorded past slots of earlier orders of a revision chain stay on the due list and are recorded on the earlier order (no schema or privilege change)
# 1.7.8 (BUG-0361 / BUG-0362): carried slots carry the earlier order's dose / units / route; no late entry for an earlier schedule after a change to as needed (no schema or privilege change)
# 1.7.9 (BUG-0364): a slot whose window is still open at a renewal / dose change belongs to the active order (no schema or privilege change)
# 1.7.10 (BUG-0365): the revision chain follows previousOrder only from a REVISE / RENEW order, not from NEW (no schema or privilege change)
# 1.8.0 (TASK-0077): credentialing tables (Liquibase 20261224-24..32), REST /agenticmrs/credentialing, nightly expiry task; privileges View / Manage Credentials (roles v12)
# 1.8.1 (TASK-0077): credentialing upload fix (privilege check before the multipart body; XSS wrapper safe; 400 not 500); a reference letter marks the reference received (no schema or privilege change)
# 1.8.2 (TASK-0077 / SEC-REVIEW-2026-12-24): session revoke filter + revoke-sessions, credential history table (Liquibase 20261224-33..34), secret user properties stripped from /session and /user (me/messaging-key, me/userproperty), storage-dir guard, fhir2 refusal interceptor, BUG-0380 / BUG-0383
# 1.8.4 (TASK-0077) = 1.8.3 (never deployed: module-owned daily credential expiry runner + REST expiry/run-now, Liquibase -35 retires the core scheduler row; table agenticmrs_user_secret -36..-38, the Nostr key moves out of user_property) + -39 gated off (GP agenticmrsepisodes.secrets.removeUserPropertyCopies, owner approval) + role-definition session revoke (SEC-1624) + GET accounts/{uuid}/open-work (SEC-1622) + signed extraction receipts (SEC-1784, no key set yet)
# 1.9.2 (cycle 8) = 1.8.4 + 1.9.0 (TASK-0078: Request stop = DISCONTINUE line in the pending-order basket) + 1.9.1 (TASK-0085a: ordering blocked only by admin Deactivated / Not credentialed; attribute type Ordering Privileges via kb-sync) + TASK-0083 (GET supervisor/signed); no schema or privilege change
# 1.9.4 (cycle 10) = 1.9.3 + TASK-0088 credentialer add staff on core 2.9 (writes in a daemon block) + forcePassword visible and cleared by the user's own change; no schema or privilege change
# 1.9.5 (cycle 11) = 1.9.4 + BUG-0402: pending orders of a voided (not merged) patient are left out of lists, counts and open work (read filter only; no schema or privilege change)
# 1.9.6 (cycle 12) = 1.9.5 + TASK-0089 H7: the order-acknowledge list carries the dosing fields of drug orders and the orderer's name (additive read fields only; no schema or privilege change)
# 1.9.7 (cycle 13) = 1.9.6 + BUG-0438 (add staff: one at a time under a DB row lock, own system id "S<number>-<check digit>") + BUG-0419 server half (the sender can withdraw a RETURNED request) + refusal wording + engine / model on new extraction history rows; no schema or privilege change
# 1.9.8 (cycle 14) = 1.9.7 + BUG-0460 (reactivate, message key and licence / NPI save work for staff without the three old licence attributes) + BUG-0435 server half (persona on the provider detail) + BUG-0419 (replaced returned requests are off the sender's list and total); no schema or privilege change
# 1.9.9 (cycle 16) = 1.9.8 + BUG-0525 / BUG-0526 (message key: storing and listing the address are one step, a stored key is never replaced unless asked, a wrong key is refused) + staff by address (GET messagingstaff); no schema, privilege or role change
# 1.9.10 (cycle 17) = 1.9.9 + BUG-0535 (GET messagingstaff accepts a comma list); no schema, privilege or role change
EPISODES_OMOD = docker/modules/agenticmrsepisodes-1.9.10.omod

# make secrets (docker/secrets.sh): local dev secrets in docker/data/secrets/ (gitignored). The backend and the
# ai-gateway container get the owner's group to read them (compose group_add); see docker/secrets.sh for why not 600.
export AGENTICMRS_SECRETS_GID ?= $(shell id -g)
secrets:        ## create missing dev secrets (docker/data/secrets/med-label-hmac.key: 32 random bytes, label-check token key)
	@docker/secrets.sh

rotate-dev-key: ## DEV ONLY: new OpenMRS runtime encryption key + vector (SEC-1787; values never shown). ARGS="--check" | "--yes [--restart]"; runbook docs/ops/secrets-rotation.md
	@docker/rotate-dev-key.sh $(ARGS)

up: kb-sync artifacts secrets  ## start backend, frontend, gateway, MariaDB (first start 10-20 min) + ai-gateway host process
	@test -f $(DISTRO_DIR)/docker-compose.yml || { echo "No upstream distro at $(DISTRO_DIR) (set DISTRO_DIR)"; exit 1; }
	@$(if $(filter 1 true yes,$(AGENTICMRS_H2)),test -f $(H2_CERT) || docker/gateway/h2-cert.sh,true)
	@$(COMPOSE) up -d
	@test -x docker/data/asr-venv/bin/python || docker/ai-gateway/host.sh asr-setup || echo "speech recogniser not set up: voice / dictation off (make asr-setup)"
	@docker/ai-gateway/host.sh start || echo "ai-gateway not started: the in-app assistant is unavailable (make ai-up)"
	@echo "Starting. Open http://localhost:$(PORT)/openmrs/spa (admin / Admin123). Follow: make logs"
	@$(if $(filter 1 true yes,$(AGENTICMRS_H2)),echo "HTTP/2: https://localhost:$(H2_PORT)/openmrs/spa (dev CA: docker/data/certs/h2/ca.pem)",true)
down:
	@docker/ai-gateway/host.sh stop
	@$(COMPOSE) down
artifacts:      ## build what is not in git: agenticmrsepisodes .omod (docker only) and the mobile UI bundle (Node 18+, else skipped)
	@test -f $(EPISODES_OMOD) || src/backend-modules/agenticmrs-episodes/build.sh
	@test -f $(UI_DIR)/dist/routes.json || { command -v npm >/dev/null && $(MAKE) --no-print-directory ui-build; } || echo "Mobile UI not built (needs Node 18+: make ui-build); desktop O3 still works"
h2-cert:        ## dev CA + server cert for the HTTP/2 gateway listener (docker/data/certs/h2/, gitignored); H2_CERT_HOSTS=192.168.1.20,myhost.lan for phones
	@docker/gateway/h2-cert.sh $(H2_CERT_HOSTS)
h2-up:          ## add the HTTP/2 listener to a running stack: recreates only the gateway (port 80 back within seconds)
	@test -f $(H2_CERT) || docker/gateway/h2-cert.sh $(H2_CERT_HOSTS)
	@$(MAKE) --no-print-directory AGENTICMRS_H2=1 _gateway-recreate
	@echo "HTTP/2: https://localhost:$(H2_PORT)/openmrs/spa"
_gateway-recreate:
	@$(COMPOSE) up -d --no-deps --force-recreate gateway
package:        ## copy this project into <distro>/agentic-mrs/ for pushing with the upstream distro (no secrets/build outputs); DEST=... to override
	@harness/scripts/package.sh $(DEST)
repin-images:   ## pull upstream gateway/frontend/backend images (TAG=nightly) and pin their digests in docker/compose.agenticmrs.yml
	@docker/repin-images.sh $(or $(TAG),nightly)
status:
	@$(COMPOSE) ps
logs:
	@$(COMPOSE) logs -f --tail=100 backend
db-shell:       ## MariaDB shell (dev credentials)
# SEC[P3|SECRETS|SEC-0010]: hard-coded dev DB password passed on the mysql command line (visible in process list/shell history) — read from env/option file; no prod use
	@$(COMPOSE) exec db mysql -uopenmrs -popenmrs openmrs
seed: seed-patients  ## load knowledgebase providers (credentialed staff) + Synthea patients + today's workflow
	@python3 -I knowledgebase/sync/load_providers.py
	@python3 -I docker/seed/seed_workflow.py
	@python3 -I docker/seed/seed_scenarios.py
	@python3 -I docker/seed/seed_nostr.py
seed-patients:  ## generate + load 200 Synthea patients (seed 42) via fhir2; idempotent, needs Java 17+
	@docker/seed/seed-patients.sh
seed-long-history: ## TASK-0047: 7 Synthea patients with 20-year histories (DM+HTN, CKD, asthma, child with full immunizations) for chart performance; idempotent, needs Java 17+
	@docker/seed/seed-long-history.sh
seed-workflow:  ## today's synthetic clinic day on the Synthea patients (visits, queue, appointments, bills, meds, flags, notes, labs, phones) + the workflow scenario patients; idempotent, re-run daily
	@python3 -I docker/seed/seed_workflow.py
	@python3 -I docker/seed/seed_scenarios.py
seed-scenarios: ## TASK-0039/0041 scenario patients "Test Scenario-*" (DM+HTN with program, signed notes + visit diagnoses, ended medicines, typed records; child <2 growth + partial vaccines; critical K + penicillin allergy; triage queue); idempotent
	@python3 -I docker/seed/seed_scenarios.py
seed-refresh:   ## TASK-0048: scenario run + add-only top-up (new unacknowledged critical K for CritK if none in 72 h, new Triage vitals if >1 h old); voids nothing
	@python3 -I docker/seed/seed_scenarios.py --refresh
seed-personas:  ## dev-only synthetic persona test users on EXISTING O3 roles (TASK-0017; PERSONAS=clinicianA,clinicianB for a subset); idempotent; password in untracked tests/e2e/.personas.local
	@python3 -I tests/e2e/personas/seed_personas.py $(if $(PERSONAS),--only $(PERSONAS),)
seed-nostr:     ## Nostr identity (npub provider attribute, dev-custody secret key) + synthetic email for every provider (TASK-0021); idempotent; leaves people with a login alone
	@python3 -I docker/seed/seed_nostr.py

# ── Accounts (production account tool, TASK-0076; runbook docs/ops/personas-and-accounts.md) ──
accounts:       ## audited account tool: ARGS="add|move|retire|open-work|list|review ..." (service account creds: AMRS_ACCOUNTS_CREDENTIALS_FILE; --dry-run first)
	@python3 -I src/ops/accounts/amrs_accounts.py $(ARGS)
accounts-test:  ## unit tests for the account tool (mocked REST, offline)
	@python3 -I -m unittest discover -s src/ops/accounts -p 'test_*.py'

# ── Knowledgebase ────────────────────────────────────────────────────────
kb-check:       ## validate knowledgebase JSON (+ validator unit tests, offline)
	@python3 -I knowledgebase/sync/kb_sync.py --check
	@python3 -I knowledgebase/sync/test_kb_sync.py
kb-sync:        ## knowledgebase JSON -> Initializer files
	@python3 -I knowledgebase/sync/kb_sync.py
kb-reload: kb-sync  ## apply knowledgebase changes to the running system (backend restart)
	@$(COMPOSE) restart backend
	@echo "Backend restarting; Initializer reloads changed files."
kb-verify:      ## check the running system matches the knowledgebase
	@python3 -I knowledgebase/sync/kb_verify.py
kb-watch:       ## auto-apply: re-sync + reload whenever a knowledgebase JSON changes
	@knowledgebase/sync/watch.sh

# ── AgenticMRS mobile screens (src/frontend/esm-agenticmrs-ui, TASK-0009) ─
UI_DIR = src/frontend/esm-agenticmrs-ui
ui-build:       ## build the mobile UI module (needs Node 18+); also writes its knowledgebase-derived config
	@cd $(UI_DIR) && npm install --no-audit --no-fund && npm run build
ui-test:        ## jest + React Testing Library for the mobile UI module
	@cd $(UI_DIR) && npm test
ui-reload: ui-build  ## rebuild the module and re-register it in the running frontend
	@$(COMPOSE) up -d --force-recreate frontend

# ── ai-gateway: in-app assistant backend (docker/ai-gateway, TASK-0012, ADR 0006) ─
# $(or a,b,c) splits on commas, so comma lists live in variables (TASK-0037: ai-eval-chart ran medgemma only before)
CHART_ASSIST_ENGINES = medgemma,claude-code
CHART_AGENT_MODELS = rules,claude-code,medgemma2:latest,gemma4:e4b
ai-test:        ## ai-gateway unit tests (stdlib unittest + PyYAML)
	@cd docker/ai-gateway && python3 -m unittest discover -s tests -t . -q
ai-eval:        ## score assistant models on harness/evals/assistant/cases.jsonl (Ollama + Claude Code); MODELS=claude-code=haiku,gemma3:latest,gpt-oss:latest=low
	@python3 harness/evals/assistant/run.py $(if $(MODELS),--models $(MODELS),--models rules,claude-code,claude-code=haiku,gemma3:latest,gemma4:e4b,medgemma2:latest,gpt-oss:latest=low)
ai-eval-chart:  ## score /v1/chart-assist drafts on harness/evals/chart-assist/cases.jsonl (TASK-0023; target MedGemma >= 0.9); ENGINES=medgemma
	@python3 harness/evals/chart-assist/run.py --engines $(or $(ENGINES),$(CHART_ASSIST_ENGINES))
ai-eval-med-label:  ## AI label check (TASK-0075): synthetic photos (tune + held-out) -> /v1/med-label -> module MarLabelCheck (java) + compare.py; target false-match 0; ENGINES=medgemma
	@python3 harness/evals/med-label/gen.py
	@python3 harness/evals/med-label/gen_heldout.py
	@python3 harness/evals/med-label/run.py --engines $(or $(ENGINES),medgemma,claude-code)
ai-eval-chart-agent:  ## score in-chart clinician tasks (TASK-0037; target MedGemma >= 0.9, 0 safety violations); MODELS=medgemma2:latest PROMPT=prompts/assistant-chart.v1.md
	@python3 harness/evals/chart-agent/run.py --models $(or $(MODELS),$(CHART_AGENT_MODELS)) $(if $(PROMPT),--prompt $(PROMPT) --out harness/evals/chart-agent/results.$(notdir $(basename $(PROMPT))).json)
ai-up: secrets  ## start ai-gateway as a host process (dev; Claude Code -> Ollama -> rules), bound to the docker bridge IP
	@docker/ai-gateway/host.sh start
ai-down:        ## stop the ai-gateway host process
	@docker/ai-gateway/host.sh stop
ai-status:
	@docker/ai-gateway/host.sh status
asr-setup:      ## BUG-0395: local speech recogniser for voice / dictation (venv docker/data/asr-venv + faster-whisper + model weights, once; then offline)
	@docker/ai-gateway/host.sh asr-setup
ai-eval-transcribe:  ## BUG-0395: synthetic speech clips (espeak-ng) -> /v1/transcribe engine: WER + "no added words / numbers"; ENGINES=asr,local
	@cd docker/ai-gateway && AI_TRANSCRIBE_EVAL=1 python3 -m tests.test_transcribe_eval --report $(or $(ENGINES),asr)
ai-reload: secrets  ## restart ai-gateway (and the local speech recogniser) after code/config/prompt changes
	@docker/ai-gateway/host.sh stop
	@docker/ai-gateway/host.sh start
