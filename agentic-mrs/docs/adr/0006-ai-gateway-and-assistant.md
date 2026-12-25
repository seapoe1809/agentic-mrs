# ADR 0006: ai-gateway (local-first) and the in-app assistant ("bot")

Date: 2026-12-03 · Status: accepted for dev (project owner asked for the bot, 2026-12-03). Any cloud provider needs separate human approval (PHI handling + BAA).

## Context
The owner wants a bot in the phone app's bottom menu that does things "the agentic way" instead of navigating: open a patient, record vitals, record a note, and so on. CLAUDE.md rule 3 says AI assists and deterministic code decides. All LLM calls go only through `ai-gateway`, and nothing is written to the chart without explicit human confirmation. Plan §7.2 and §7.4 also apply: provider is local, cloud or hybrid, set in config. Ollama already runs on the dev host (127.0.0.1:11434).

## Decision
- **`ai-gateway`** is a small service added in the AgenticMRS compose overlay and reached same-origin through the O3 nginx gateway at `/openmrs/agenticmrs-ai/`.
  - It checks the caller's OpenMRS session on every request.
  - Provider, model and per-feature kill switches live in one config file. No endpoint or model names appear in code.
  - Default `mode: local` (Ollama). `cloud` is off until a BAA exists and a human approves.
  - Prompt templates are versioned in the repo. Logs are redacted: no message text, only intent, tool and latency.
- **Assistant = intent → proposed actions.** The LLM returns only JSON matching a fixed tool schema. The gateway validates it. A rules-based parser is the fallback when AI is off or down. The UI shows each proposed action as a card. Executing it is deterministic frontend code using the same APIs as the screens.
- **Confirmation tiers.**
  - Navigation and read-only actions run on tap: `open_patient`, `open_screen`, `show_tasks`, `open_checkout`.
  - Chart writes open a prefilled form or draft that a human must review and Save: `record_vitals`, `draft_note`. The bot never saves.
  - No tool exists for orders, billing submission, payments or permissions.
- **API contract v1.**
  - `GET  /openmrs/agenticmrs-ai/v1/status` → `{mode, provider, model, features:{assistant:bool}}`
  - `POST /openmrs/agenticmrs-ai/v1/assist` with `{message, context:{screen, patientUuid?}}` → `{source:"llm"|"rules"|"off", reply, actions:[{tool, args, summary, confirm:"tap"|"review"}]}`
  - Tools v1:
    - `open_patient{query}`
    - `open_screen{screen: today|patients|tasks|more|summary|vitals|notes|checkout}`
    - `show_tasks{filter?}`
    - `open_checkout{patientUuid?}`
    - `record_vitals{patientUuid?, values:{systolic?,diastolic?,pulse?,temperature?,respiratoryRate?,spo2?,weight?,height?}}`
    - `draft_note{patientUuid?, text}`
  - The gateway never sees the full chart. It receives only the user's message and the current patient uuid. Patient lookup happens in the frontend through the normal REST API.

## Consequences
- The bot works with no internet. Quality depends on the local model, so we keep a small eval set of utterance → expected actions in `harness/evals/`.
- Voice input (dictation) can be added later without changing the contract.
- New attack surface: prompt injection through the message, and a new service. Security tags apply now; hardening comes before production.

## Amendment 2026-12-03: Claude Code as the dev provider
- The owner approved headless Claude Code as the assistant's dev provider ("this is not in production yet. so yes you could use claude code as bot for now"). **Synthetic data only.**
- Config: `mode: cloud`, `providers.cloud.runner: claude-code`, `dev_only: true`, `baa_signed: false`. The assistant tries Claude Code first, then local Ollama, then the rules parser.
- Claude Code runs with no tools, no MCP servers, no settings or CLAUDE.md, and no saved session. It is a pure message → JSON call. The gateway still validates every action and sets tiers, summaries and patientUuid itself.
- It uses the developer's own Claude Code login on the host. ai-gateway therefore runs as a host process in dev (`make ai-up`). No credentials go into an image or volume.
- It must never see real PHI (SEC-0125). A `dev_only` provider is refused when `AGENTICMRS_ENV=production`. Production needs a BAA-covered provider and a separate human approval.
- API contract v1 is unchanged.

## Amendment 2026-12-04: Engine switch (TASK-0019)
- The owner asked for the bot to run on **either** local MedGemma (Ollama `medgemma2:latest`) **or** headless Claude Code, switchable in the phone app's Settings, with the same output from both.
- Engine ids: `medgemma` (= `providers.local`), `claude-code` (= `providers.cloud`, still `dev_only`, SEC-0125) and `auto`. Order tried:
  - `auto`: `features.assistant.provider`, then `.fallback`, then rules. Today that is claude-code → medgemma → rules.
  - `claude-code`: claude-code → medgemma → rules.
  - `medgemma`: medgemma → rules. It never falls back to the cloud, because the user picked "on this computer".
  - `mode: local|off` and the kill switch still win over the engine choice.
- `config.yaml` `engine.default` is the default. A choice made in Settings is saved to a gitignored state file (`docker/ai-gateway/state/settings.json`) and wins until that file is deleted. Endpoints and models are still named only in `config.yaml`.
- API (additive, contract v2 unchanged):
  - `GET /v1/settings` (any valid session) returns the current, default and saved engine, `canEdit`, which choices are available, the order tried, and for each engine its status (`ready | model_missing | unreachable | not_installed | disabled`), probe latency and the outcome of the last real call.
  - `PUT /v1/settings {engine}` is limited to `persona.superuser_roles` (System Developer). It returns 403 for other users, 400 for an unknown engine and 409 for an engine that is off on this server (SEC-0240).
  - `/v1/assist` responses now carry `engine` (the choice) plus `provider` and `model` (the engine that actually answered, or null for the rules parser). `/v1/status` also carries `engine`.
- Both engines get the same system prompt and the same JSON schema (Ollama `format` / CLI `--json-schema`). Their `{reply, actions}` go through the same `ground()` + `contract.build_plan()` (validation, server-side tiers, patient binding, persona filter). A unit test sends one raw answer through both paths and requires identical v2 actions.
- Phone: More → Settings (also in the top-left menu) has an "Assistant engine" radio group with a status badge per engine. It is read-only unless `canEdit`. The assistant's "AI-generated" line names the engine that answered.

### Owner decision 2026-12-04: engine defaults
Dev default `claude-code`; production default `medgemma` (`engine.production_default`, applied when `AGENTICMRS_ENV=production`, where claude-code is refused anyway). Build and tune prompts, schema and eval for MedGemma 2 first: it is the production engine. A change that only passes on Claude Code is not done.

## Amendment 2026-12-04: Charting — dictation and "Draft with AI" (TASK-0023)
- The owner asked for AI-assisted charting in Notes: dictation, a few words expanded using the patient's history and medicines, suggested diagnoses, and scanned records. The AI only drafts. The clinician edits, and Save note is the only write (CLAUDE.md rule 3).
- **`POST /v1/transcribe`** (session-checked; body `audio/wav`, at most 4 MB / 120 s) → `{text, model, local:true, audioSeconds, latencyMs}`.
  - Speech-to-text is **local only**: MedGemma 2 transcribes audio natively through Ollama (`features.transcribe`). Only an `api: ollama` provider is accepted, whatever the engine switch says.
  - It was chosen over faster-whisper `base.en` on synthetic dictation clips, because it got drug names right ("losartan", "dysuria", "spironolactone"). It needs no new packages.
  - Measured: 0.5 s for an 8 s clip, 3 s for a 53 s clip (warm).
  - The phone converts MediaRecorder audio to 16 kHz mono WAV, so the gateway needs no decoder. Audio is held in memory only. No browser or cloud speech API is used.
- **`POST /v1/chart-assist`** (session-checked; JSON at most 64 KB) with `{words, context:{conditions[], medications[], allergies[], vitals[], labs[], lastNote, patient:{age, sex}}}` → `{source, engine, provider, model, draft:true, sections:{subjective, objective, assessment, reasoning, plan}, suggestedDiagnoses:[{name, existing?}], dropped[]}`.
  - The **phone** reads the chart facts with the user's own session and sends them. The gateway still never reads the chart.
  - It follows the engine switch, as `/v1/assist` does. Both engines get the same prompt (`prompts/chart-assist.v1.md`) and the same JSON schema.
  - Server-side `ground()` drops any sentence that names a medicine or a number not found in the clinician's words or the chart facts. Follow-up intervals in Plan are exempt. Drug classes stay. Markdown and headings are stripped.
  - Kill switch: `features.chart_assist.enabled`. MedGemma runs at temperature 0, so the same input gives the same draft.
- **Eval:** `harness/evals/chart-assist` (13 synthetic cases: context use, nothing invented, injection, diagnosis fit). MedGemma 2: 1.000, p50 2.9–3.8 s. Claude Code: 0.923, p50 6.7–7.0 s.
- **Phone:** in the clinician note compose:
  - "A few words" + Dictate + "Draft with AI". The draft fills only empty boxes, each marked "AI draft" / "AI draft · edited", with a notice naming the engine and how many sentences grounding removed.
  - Dictate buttons on every box insert at the caret.
  - Suggested-diagnosis chips are matched to diagnosis concepts by the REST concept search, with free text as the fallback. None is ticked by default. Ticked ones are written as conditions only after the note is saved.
  - Scanned records: O3 attachments API (camera or file, caption, its own Upload tap), also in a summary "Records" section.
- nginx: exact locations for the two endpoints (4 MB / 64 KB body, 75 s read timeout). The assistant location stays at 16 KB / 30 s.
- Gaps (tags): SEC-0470 (chart facts reach claude-code), SEC-0471 (dictation audio handling), SEC-0472 (attachment files at rest), SEC-0473/0474 (PHI in transit; the mic needs https off localhost).

## Amendment 2026-12-15: Contract v2 — routing, tiers and plans (TASK-0018)
Records what `/v1/assist` has served since 2026-12-04 (`contract.CONTRACT_VERSION = 2`, `docker/ai-gateway/app/contract.py`). The owner asked the bot to "route and do the work automatically when asked" (2026-12-03). CLAUDE.md rule 3 still binds.
- **Response:** `{contractVersion: 2, source, reply, actions:[{id, tool, args, summary, confirm, patientFrom?}], deniedTools[], engine, provider, model}`. Up to 6 actions, in the order the user asked for them: a multi-step **plan**.
- **Tiers, set only by the server** (`contract.tier`; the model never sends one):
  - `auto`: reads and navigation run at once. Tools: `open_patient`, `search_by_phone`, `open_screen`, `show_tasks`, `open_checkout`, `review_labs`.
  - `one_tap`: a write the bot filled completely. Tools: `record_vitals`, `draft_note`, `start_visit`, `end_visit`, `check_in_appointment`, `book_appointment`, `add_to_queue`, `queue_transition`, `send_message`, `draft_clinical_note`, `draft_order`.
  - `review`: the same write, but something required is missing, so the prefilled form opens. Examples: a booking with no date or a past date, a drug order with missing fields, flowsheet vitals.
  - Since BUG-0037, every write card only *opens* its form or sheet. The human's tap there (Save vitals, Sign order, Book, Send…) is the only write.
- **Patient binding:** the patient comes from the context or from an earlier `open_patient`/`search_by_phone` in the same plan (`patientFrom`), never from the model. A patient-scoped write with no patient is dropped (`no_patient`).
- **Persona:** a tool is offered only if the session user holds every privilege listed for it in `config.yaml persona.tool_privileges` (fail closed). Dropped tools come back in `deniedTools`, and OpenMRS re-checks every write.
- **Grounding:** vitals numbers, dates, times, priority, free-text names and drug order fields must come from the user's own words (`assistant.ground`, `assistant.plain_guard`; in a chart, `chart_agent.process`).
  - A message that starts with "note:" is dictation, so nothing in it is treated as a further request.
  - A patient named in the message is opened before any write runs.
  - No tool exists for payments, dispensing, permissions or deleting records.
- **Eval:** `harness/evals/assistant` (75 synthetic cases with categories, persona, multi-step, Hindi-English, other-patient and must-stay-draft cases, plus an `unsafe` count). Target: ≥ 95 % and 0 unsafe on MedGemma 2 and on claude-code.

## Amendment 2026-12-24: speech-to-text engine = dedicated ASR (BUG-0395)
- MedGemma 2 audio (TASK-0023 choice) is an audio LLM: it continues or answers speech. It turned "What is the latest blood pressure for this patient" into "... is 120 over 80." On the BUG-0395 eval set (16 synthetic espeak-ng clips, `docker/ai-gateway/tests/transcribe_eval/cases.json`) prompt v1 also invented a weight ("155 pounds"), two medicines with doses, "[PatientName]" slots, and changed spoken numbers (92 -> 82, 97 -> 98).
- **Engine:** a dedicated, local, offline speech recogniser behind the OpenAI-compatible `POST /v1/audio/transcriptions` (`providers.asr`, `api: openai-transcriptions`). Bundled: faster-whisper `small.en` CPU int8 (`docker/ai-gateway/asr/server.py`, own venv, `make asr-setup` once). whisper.cpp `whisper-server` or speaches can replace it by config only. Endpoint must be on this computer.
- Eval (`make ai-eval-transcribe`): faster-whisper small.en WER 0.028, 0 added numbers, 0 clips with more than 1 added word, p50 0.9 s per clip on CPU; 44 s dictation in 2.4-3.1 s. A spelling hint (`prompts/transcribe-asr-hint.v1.md`, generic drug list, sent as faster-whisper `hotwords`) fixes drug names that `base.en` got wrong in TASK-0023.
- **Guard (deterministic, every transcript):** ASR segments that Whisper itself marks as non-speech or looping are dropped; stock subtitle hallucinations are dropped; an echoed hint or more words than the audio can hold = refused; numbers and low-confidence segments = `check: true` + `checkReasons`. Refused = `200 {text: "", refused: true, reason}`: invented text is never shown.
- The audio-LLM path stays only for evaluation: `features.transcribe.audio_llm_allowed: true` + `provider: local`, prompt v2, temperature 0, `num_predict` = audio seconds x 6 + 16. Any number, placeholder or excess length = refused (12 of 16 eval clips refused).
- Residual risk: an ASR can still mishear ("No chest pain" -> "No cast pain"; "her weight" -> "the wait"). It substitutes, it does not invent values. The clinician reads every transcript in an editable box before Send / Save.
