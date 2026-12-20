# AgenticMRS

Mobile-first, AI-assisted EMR + practice management + billing, built on top of the OpenMRS 3 (O3) reference
application. MPL 2.0 + Healthcare Disclaimer (`LICENSE`, `NOTICE`). Plan: `plan.md`; rules for contributors and
agents: `CLAUDE.md`.

> **Under development.** Not ready for clinical use: synthetic test data only, development logins, security
> hardening still to do. The in-app AI assistant needs **Ollama** with the **MedGemma 2** model (see below).

## Screenshots (phone)

Phone app on Synthea synthetic patients (no real data), captured 2026-12-20 by `tests/e2e/specs/18-screens.spec.ts`
at 390×844 (light) and 360×800 (dark). Full-length captures of all 49 screens per theme, with touch-target/contrast
audits: `docs/design/screens/2026-12-20/`. Persona shots: `tests/e2e/specs/ui-tester-screens-personas.spec.ts`,
`tests/e2e/specs/ui-tester-screens-cosign.spec.ts` and `tests/e2e/specs/ui-tester-screens-mar.spec.ts`.

| Today | Patients | Queue | Patient summary |
|---|---|---|---|
| <img src="docs/screenshots/light-01-today.png" width="200"> | <img src="docs/screenshots/light-02-patients.png" width="200"> | <img src="docs/screenshots/light-04-queue.png" width="200"> | <img src="docs/screenshots/light-10-summary.png" width="200"> |
| **Chart assistant** | **Vitals** | **Vitals history** | **Results** |
| <img src="docs/screenshots/light-11b-chart-assistant.png" width="200"> | <img src="docs/screenshots/light-12-vitals.png" width="200"> | <img src="docs/screenshots/light-26-vitals-history.png" width="200"> | <img src="docs/screenshots/light-13-results.png" width="200"> |
| **New order** | **New note** | **Checkout** | **Lab** |
| <img src="docs/screenshots/light-15-orders-new.png" width="200"> | <img src="docs/screenshots/light-17-notes-new.png" width="200"> | <img src="docs/screenshots/light-25-checkout.png" width="200"> | <img src="docs/screenshots/light-09-lab.png" width="200"> |
| **Dispensing** | **Ward** | **Assistant** | **Sign in** |
| <img src="docs/screenshots/light-30-dispensing.png" width="200"> | <img src="docs/screenshots/light-33-ward.png" width="200"> | <img src="docs/screenshots/light-27-assistant.png" width="200"> | <img src="docs/screenshots/light-00-login.png" width="200"> |

Personas (each signed in as that role):

| Manage queues | Admin note | Lab bar | Role gate |
|---|---|---|---|
| <img src="docs/screenshots/light-12-manage-queues.png" width="200"> | <img src="docs/screenshots/light-13-clerk-note.png" width="200"> | <img src="docs/screenshots/light-14-lab-tech-bar.png" width="200"> | <img src="docs/screenshots/light-15-role-gate.png" width="200"> |
| super_admin: Queue → Manage queues | clerk: desk note, no clinical fields | lab_tech: Laboratory · Queue · Ask | clerk opens New order by link: "Not available for your role." |

Cosign & supervision:

| Send for cosign | Awaiting cosign | Orders to acknowledge | Supervising doctor |
|---|---|---|---|
| <img src="docs/screenshots/light-16-send-for-cosign.png" width="200"> | <img src="docs/screenshots/light-17-awaiting-cosign.png" width="200"> | <img src="docs/screenshots/light-18-orders-to-acknowledge.png" width="200"> | <img src="docs/screenshots/light-19-supervisor-pick.png" width="200"> |
| nurse: New order review, type 2 letters to pick the cosigning doctor | doctor: the nurse's order with Cosign, Edit and cosign, Return | nurse: Tasks lists new orders to acknowledge | midlevel at sign-in: "Who is supervising you today?" |

Consults & medicines:

| Consult | Medicines due | Give a dose | Mark done |
|---|---|---|---|
| <img src="docs/screenshots/light-20-consults.png" width="200"> | <img src="docs/screenshots/light-21-medicines-due.png" width="200"> | <img src="docs/screenshots/light-22-give-dose.png" width="200"> | <img src="docs/screenshots/light-23-mark-done.png" width="200"> |
| pharmacist: a consult sent to Clinical pharmacy, with the patient banner, Accept and Write answer | nurse: Medicines › Due with the safety strip (allergy alert) on top | nurse: confirm sheet for a high-alert medicine, "Check the label" photo step | nurse: chart Orders, Mark done on nursing orders, "Done by" with name and time |

Dark theme:

| Today | Queue | Patient summary | Chart assistant |
|---|---|---|---|
| <img src="docs/screenshots/dark-01-today.png" width="200"> | <img src="docs/screenshots/dark-04-queue.png" width="200"> | <img src="docs/screenshots/dark-10-summary.png" width="200"> | <img src="docs/screenshots/dark-11b-chart-assistant.png" width="200"> |

Refresh after UI changes: `SCREENS_DIR=docs/design/screens/<date>` with the screens spec (phone projects only) and the
three persona specs, then re-crop the gallery images: `python3 tests/e2e/tools/gallery_crop.py docs/design/screens/<date>`.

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

### Optional: HTTP/2 for slow networks

Over plain HTTP a browser opens at most 6 connections per host, so on a slow mobile network the chart's 20+ parallel
reads queue behind each other. Browsers only use HTTP/2 (all reads on one connection) over TLS, so the gateway can add
a TLS listener next to port 80 (ADR 0013):

```
make h2-cert                                    # dev CA + certificate in docker/data/certs/h2/ (git-ignored, never commit)
make h2-cert H2_CERT_HOSTS=192.168.1.20 FORCE=1 # add the host's LAN IP/name for phones
make h2-up                                      # running stack: recreates only the gateway; or `make up` (on once a cert exists)
```

Then open `https://localhost:8443/openmrs/spa` (port: `AGENTICMRS_H2_PORT`). Port 80 keeps working unchanged.
On a phone, install `docker/data/certs/h2/ca.pem` as a trusted CA (dev phones only): with an untrusted certificate
the browser warns and stops caching. `AGENTICMRS_H2=0 make up` turns the listener off. Dev only: production needs a
real certificate, HSTS and TLS-only (SEC-0003, SEC-1222..1225).

Settings (environment or `docker/.env`; not listed in `docker/.env.example` yet):

| Variable | Default | What it does |
|---|---|---|
| `AGENTICMRS_H2_PORT` | `8443` | Host port of the TLS + HTTP/2 listener (container port 443). Used by `make up`, `make h2-up` and `docker/compose.h2.yml`. Pick a free port if 8443 is taken; the URL becomes `https://<host>:<port>/openmrs/spa`. |
| `AGENTICMRS_H2` | auto | `1` = add the listener, `0` = never. Auto: on when `docker/data/certs/h2/fullchain.pem` exists. |
| `H2_CERT_HOSTS` | (none) | Extra names/IPs (comma separated) in the dev certificate, e.g. the host's LAN IP for phones. |

The two ports are separate origins: a login, cookies and stored settings on `:80` are not shared with `:8443`.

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
`docker/gateway/agenticmrs-default.conf.template` + `agenticmrs-locations.inc.template` (the shared server body) against
the upstream `gateway/default.conf.template`.

## Secrets and local files

No secrets are stored in this folder. Runtime settings come from environment variables or a local `docker/.env`
(git-ignored); `docker/.env.example` lists them with placeholder values only. Licensed reference data goes in
`refdata-local/` (git-ignored, see `docs/refdata/README.md`). Build outputs, test artifacts, database dumps
(`docker/data/`) and `knowledgebase/sync/generated/` are git-ignored and rebuilt by `make up`.

## Packaging (development layout only)

In the development tree, `make package` mirrors the project into `src/distro/agentic-mrs/` (rsync, honouring every
`.gitignore` rule plus a secrets/build-output safety net). Re-run it before each push of the distro repo.
