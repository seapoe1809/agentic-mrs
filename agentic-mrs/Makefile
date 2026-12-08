# Lean harness entry points. All gates run locally and in CI.
.PHONY: gates gates-prod register phi license up down artifacts package repin-images status logs db-shell seed seed-patients seed-workflow seed-nostr seed-personas kb-check kb-sync kb-reload kb-watch kb-verify ui-build ui-test ui-reload ai-test ai-eval ai-eval-chart ai-eval-chart-agent ai-reload ai-up ai-down ai-status

gates:          ## run every gate (unimplemented gates report SKIP)
	@harness/gates/run-all.sh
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
COMPOSE = docker compose --project-directory docker -f $(DISTRO_DIR)/docker-compose.yml -f docker/compose.agenticmrs.yml
PORT ?= 80
EPISODES_OMOD = docker/modules/agenticmrsepisodes-1.0.0.omod

up: kb-sync artifacts  ## start backend, frontend, gateway, MariaDB (first start 10-20 min) + ai-gateway host process
	@test -f $(DISTRO_DIR)/docker-compose.yml || { echo "No upstream distro at $(DISTRO_DIR) (set DISTRO_DIR)"; exit 1; }
	@$(COMPOSE) up -d
	@docker/ai-gateway/host.sh start || echo "ai-gateway not started: the in-app assistant is unavailable (make ai-up)"
	@echo "Starting. Open http://localhost:$(PORT)/openmrs/spa (admin / Admin123). Follow: make logs"
down:
	@docker/ai-gateway/host.sh stop
	@$(COMPOSE) down
artifacts:      ## build what is not in git: agenticmrsepisodes .omod (docker only) and the mobile UI bundle (Node 18+, else skipped)
	@test -f $(EPISODES_OMOD) || src/backend-modules/agenticmrs-episodes/build.sh
	@test -f $(UI_DIR)/dist/routes.json || { command -v npm >/dev/null && $(MAKE) --no-print-directory ui-build; } || echo "Mobile UI not built (needs Node 18+: make ui-build); desktop O3 still works"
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
	@python3 -I docker/seed/seed_nostr.py
seed-patients:  ## generate + load 200 Synthea patients (seed 42) via fhir2; idempotent, needs Java 17+
	@docker/seed/seed-patients.sh
seed-workflow:  ## today's synthetic clinic day on the Synthea patients (visits, queue, appointments, bills, meds, flags, notes, labs, phones); idempotent, re-run daily
	@python3 -I docker/seed/seed_workflow.py
seed-personas:  ## dev-only synthetic persona test users on EXISTING O3 roles (TASK-0017; PERSONAS=clinicianA,clinicianB for a subset); idempotent; password in untracked tests/e2e/.personas.local
	@python3 -I tests/e2e/personas/seed_personas.py $(if $(PERSONAS),--only $(PERSONAS),)
seed-nostr:     ## Nostr identity (npub provider attribute, dev-custody secret key) + synthetic email for every provider (TASK-0021); idempotent
	@python3 -I docker/seed/seed_nostr.py

# ── Knowledgebase ────────────────────────────────────────────────────────
kb-check:       ## validate knowledgebase JSON
	@python3 -I knowledgebase/sync/kb_sync.py --check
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
ai-eval-chart-agent:  ## score in-chart clinician tasks (TASK-0037; target MedGemma >= 0.9, 0 safety violations); MODELS=medgemma2:latest PROMPT=prompts/assistant-chart.v1.md
	@python3 harness/evals/chart-agent/run.py --models $(or $(MODELS),$(CHART_AGENT_MODELS)) $(if $(PROMPT),--prompt $(PROMPT) --out harness/evals/chart-agent/results.$(notdir $(basename $(PROMPT))).json)
ai-up:          ## start ai-gateway as a host process (dev; Claude Code -> Ollama -> rules), bound to the docker bridge IP
	@docker/ai-gateway/host.sh start
ai-down:        ## stop the ai-gateway host process
	@docker/ai-gateway/host.sh stop
ai-status:
	@docker/ai-gateway/host.sh status
ai-reload:      ## restart ai-gateway after code/config/prompt changes
	@docker/ai-gateway/host.sh stop
	@docker/ai-gateway/host.sh start
