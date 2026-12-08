# AgenticMRS

Mobile-first, AI-assisted EMR + practice management + billing, built on top of the OpenMRS 3 (O3) reference
application. MPL 2.0 + Healthcare Disclaimer (`LICENSE`, `NOTICE`). Plan: `plan.md`; rules for contributors and
agents: `CLAUDE.md`.

> **Under development.** Not ready for clinical use: synthetic test data only, development logins, security
> hardening still to do. The in-app AI assistant needs **Ollama** with the **MedGemma 2** model (see below).

## How it sits on the upstream distro

The repository this folder ships in is an **unmodified clone of the upstream O3 reference distro**
(`openmrs-distro-referenceapplication`). Everything AgenticMRS lives in this one subfolder, `agentic-mrs/`:

```
<distro repo>/                 upstream files, untouched (docker-compose.yml, gateway/, frontend/, distro/, ...)
└── agentic-mrs/               this project
    ├── docker/compose.agenticmrs.yml   overlay: pinned upstream images + our mounts/services
    ├── src/  knowledgebase/  harness/  tests/  docs/ ...
```

`make up` runs `docker compose -f <distro>/docker-compose.yml -f docker/compose.agenticmrs.yml`. The desktop site
(`/openmrs/spa`) stays the stock O3 app; the overlay only adds branding files, the phone app (mounted as an extra
frontend module), Initializer content generated from `knowledgebase/`, the `agenticmrsepisodes` backend module, a dev
Nostr relay and the ai-gateway route. Upstream source files are never edited.

The Makefile finds the distro automatically: `src/distro` (development layout) or `..` (this folder inside the distro
clone). Override with `make up DISTRO_DIR=/path/to/distro`.

## Run

Needs Docker with compose v2, GNU make, Python 3.10+; Node 18+ for the phone UI bundle (without Node the desktop O3
still runs). Java is only needed for `make seed-patients`.

```
cd agentic-mrs
make up            # builds what git does not hold (.omod via the maven image, phone UI via npm), starts the stack
                   # first start 10-20 min; ready when http://localhost/openmrs/ws/rest/v1/session returns 200
make seed          # optional: Synthea patients + a synthetic clinic day (synthetic data only, never real PHI)
make gates         # all checks
make down
```

Desktop: `http://localhost/openmrs/spa`; phone: the same URL from a phone browser on the LAN
(`http://<host-ip>/openmrs/spa`). Dev login `admin` / `Admin123` (upstream default, dev only).

## AI assistant: Ollama + MedGemma 2

The assistant, note drafting and dictation run on MedGemma 2 through Ollama, on the same machine, so patient data
stays local. Install Ollama from https://ollama.com/download (Linux: `curl -fsSL https://ollama.com/install.sh | sh`;
macOS and Windows: the installer), keep it current (MedGemma 2 needs a recent Ollama), then pull the model:

```
ollama pull medgemma2          # default E4B size, about 7 GB; medgemma2:26b if you have the GPU memory
ollama list                    # should show medgemma2:latest
make ai-up && make ai-status   # start the ai-gateway and check it reaches Ollama at http://127.0.0.1:11434
```

The model name and endpoint are set in `docker/ai-gateway/config.yaml` (`providers.local`). Without Ollama the app
still runs, but the assistant falls back to simple built-in rules. MedGemma is under Google's Health AI Developer
Foundations terms and must be validated before any clinical use.

## Update upstream

```
cd <distro repo> && git pull upstream main      # upstream OpenMRS files (origin = your repo); agentic-mrs/ is untouched
cd agentic-mrs && make repin-images             # pull upstream nightly images, pin their digests (prints old -> new)
make up && make gates                           # recreate and re-check; roll back by restoring the old digests
```

Upstream's `qa` image tag only moves on release-candidate cuts; pushes to upstream `main` publish `nightly`
(`make repin-images TAG=qa` to follow release candidates instead). After a gateway image bump, re-diff
`docker/gateway/agenticmrs-default.conf.template` against the upstream `gateway/default.conf.template`.

## Secrets and local files

No secrets are stored in this folder. Runtime settings come from environment variables or a local `docker/.env`
(git-ignored); `docker/.env.example` lists them with placeholder values only. Licensed reference data goes in
`refdata-local/` (git-ignored, see `docs/refdata/README.md`). Build outputs, test artifacts, database dumps
(`docker/data/`) and `knowledgebase/sync/generated/` are git-ignored and rebuilt by `make up`.

## Packaging (development layout only)

In the development tree, `make package` mirrors the project into `src/distro/agentic-mrs/` (rsync, honouring every
`.gitignore` rule plus a secrets/build-output safety net). Re-run it before each push of the distro repo.
