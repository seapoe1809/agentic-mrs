# Screen spec: Assistant ("bot")

Status: **draft, needs ui-tester + human review** (TASK-0013) · Binding: ADR 0006 · Owner: humanizer

## Purpose
Do common tasks by asking instead of navigating: open a patient, see what is waiting, record vitals, write a note, open the bill. **The AI proposes and deterministic code executes. The bot never saves to the chart.**

## Persona
Nurse or clinician with one free hand, mid-task. Typing is short; voice fills the box (TASK-0081).

## Entry points
- The centre item in either bottom bar.
- "Assistant" in the menu.

Context comes from the route (`screen`, `patientUuid`), and the patient name shows as the sheet kicker.

## Layout (kit `Sheet full`)
- Head: terracotta orb, context kicker (screen or patient name), title "Assistant", ✕.
- Status line:
  - "AI on · runs in the clinic"
  - "AI off · rules only"
  - "Not connected"
  - "Demo mode: rules on this phone" (mock flag)
- State alert, if any (shared `Alert`).
- Intro (empty conversation): "What do you need?" with a one-line hint per context.
- Conversation log (`role="log"`, polite).
  - User bubbles on the right; replies on the left.
  - Under each reply, a source line: **AI-generated** (llm) · **Rules** · **AI off · Rules** · **Rules on this phone** (fallback).
- **Action cards**, one per proposed action:
  - Tier label: "Runs when you tap" (moss edge) or "Draft · you review and save" (terracotta edge).
  - The server's summary.
  - One button: Open patient / Open / Show tasks / Open bill / Review vitals / Review note.
- Docked composer:
  - Suggestion chips. App: "Open patient Asha Example", "What's waiting?", "Show my tasks". Patient: "Record BP 120/80, pulse 72", "Add a note…" (inserts "Add a note: "), "Open bill".
  - Mic (left of the input) when voice is available, see **Voice (TASK-0081)**. No "coming soon" line.
  - 16 px auto-growing input (Enter sends), Send button.
  - Footnote: "The assistant suggests; you confirm. It never saves to the chart."

## Voice (TASK-0081)
Purpose: ask without typing. **Voice fills the text box; it never sends.** The user reads the words and taps Send (AI assists, human confirms).

- Shown only when all are true: `assistant.voice` is allowed for this persona, the browser can record (`canRecord()`: secure context + MediaRecorder), and ai-gateway `GET /v1/status` says `features.transcribe: true`. Otherwise the mic is hidden (typing always works). Dev mock client: shown only with an injected charting client.
- Path: mic -> 16 kHz WAV -> ai-gateway `POST /v1/transcribe` (same `useDictation` hook as `note.dictate`). Audio is in memory only.
- One 48 px button that toggles: mic (`aria-pressed=false`, "Speak instead of typing") -> Stop square (`aria-pressed=true`, danger variant, "Stop recording (0:07)"). Disabled while starting/transcribing and when typing is not possible (offline / no client).
- Limit: `assistant.maxVoiceSeconds` (default 30 s); it stops by itself at the limit and transcribes.
- Text is inserted at the caret (space added where needed), focus returns to the box with the caret after the words. Same patient lock and chart-only rules as typed text (it is the same `ask()` on Send).
- Recording is discarded (mic released, nothing transcribed, nothing inserted) when the sheet closes, the route changes or the app goes to the background.
- Tap budget: 3 (mic, Stop, Send).
- **Transcript flags (BUG-0395 follow-up).** `/v1/transcribe` answers `{text, engine, check, checkReasons, refused, reason}` (read by
  `parseTranscript`, `src/notes-ai/charting-client.ts`):
  - `refused: true`: the gateway's guard did not trust the words (spelling hint echoed, more words than the audio could hold, or an
    audio-LLM transcript with a number / placeholder). **Nothing is put in the box** (even if a body carried text), and the status
    says the words weren't clear enough. Not "Didn't catch any words": something was heard, it just can't be used.
  - `check: true`: the words go in the box as usual and the status line is the check hint, worded from `checkReasons`
    (`unverified` > `low_confidence` > `numbers` / anything else). The hint stays until the next recording or the sheet closes.
  - Plain text answers (older gateway) behave as before. Nothing is sent by itself in any case; Send is always the user's tap.

Status line under the input row (`role=status`, polite; empty = no space):

| State | Copy |
|---|---|
| starting | Starting the microphone… |
| recording | Recording 0:07 of 0:30. Speak, then tap Stop. |
| transcribing | Turning speech into text… |
| words inserted | Check the words, then tap Send. |
| words inserted, flagged `check` (`checkReasons` has `numbers`, or none) | Check numbers and drug names, then tap Send. |
| words inserted, flagged `low_confidence` | Some words were unclear. Check numbers and drug names, then tap Send. |
| words inserted, flagged `unverified` (audio-LLM engine) | Speech-to-text could not be checked. Read every word, number and drug name, then tap Send. |
| refused by the gateway (`refused: true`; box stays as it was) | The words weren't clear enough to use. Nothing was added. Tap the mic to try again, or type. |
| nothing heard (empty text, not refused) | Didn't catch any words. Try again closer to the phone. |
| failed | Voice didn't work this time. Tap the mic to try again, or type. |
| mic blocked | Microphone is blocked. Allow it in the browser settings, or type. |
| no secure context / feature off | (mic hidden) |

Colour is never the only signal: the recording state also changes the icon, the label, `aria-pressed` and the status text with a timer.

## Executors (deterministic, `src/assistant/executors.ts`)

| Tool | Tier | What a tap does |
|---|---|---|
| open_patient{query} | tap | REST patient search (GET). 1 match → summary; several → pick list in the sheet; none → "No patient found…" |
| open_screen{screen} | tap | navigate; patient screens need the patient on screen |
| show_tasks{filter?} | tap | `/tasks` (+ `#critical` / `#queue` / `#bills` for known filters) |
| open_checkout | tap | `/patient/:uuid/checkout` (read-only screen) |
| record_vitals{values} | review | opens Vitals prefilled (route state), marked draft, same range checks, **human Save** |
| draft_note{text} | review | opens New note prefilled, marked draft, **human Save** |

Rules enforced on the phone, whatever the server says:
- Tiers come from a fixed client table.
- Unknown tools are dropped. There are no tools for orders, billing submission, payments or permissions.
- Patient-scoped actions act only on the patient on screen; a different `patientUuid` is refused.
- A card from another patient's context is shown but cannot be run.
- Review actions make no network call at all (unit-tested; in the live end-to-end run, 0 encounter POSTs until Save).

## States
| State | What the user sees |
|---|---|
| Thinking | Three-dot bubble (`role=status` "Thinking…"). After 5 s: "Still working… this can take up to 30 seconds." Timeout 35 s (config) |
| AI off (`source: off` / status off) | Neutral alert "AI is off." Simple commands still work (rules) |
| Gateway error / unreachable | Warning alert "The assistant service isn't answering." Then the on-phone rules answer (config `assistant.fallbackToRules`); without the fallback, "Try again, or use the menu and buttons." |
| Offline | Info alert "Offline. The assistant needs a connection. Other screens still work." Input and chips disabled |
| Mock (dev) | `assistant.useMock: true` answers with the on-phone rules; status says "Demo mode" |

## Tap counts (vs navigating)
- Open a named patient from Today: 3 (Assistant, chip/send, Open patient) vs 3–4 by search. The win is that there is no typing in the search box.
- Record vitals from the summary: 4 (Assistant, send, Review vitals, Save) vs 2 + typing each field. The win is dictation-style entry.

## Components
Kit `Sheet` (new `full` variant), `Button`, chip styles, `List` + `PatientRow`, `Alert`. Code: `src/assistant/*`.

## Security notes
- SEC-0130: message + patient uuid in transit to ai-gateway.
- SEC-0131: conversation in memory, cleared on sign-out.
- SEC-0132: AI-drafted notes are not marked as AI-assisted in the record.

## TASK-0089 (2026-12-25): allergies on a medicine card
A draft order, renewal or dose change shows the shared allergy chip, never cut (the sheet covers the patient header): the
list, or "Allergies didn't load", "Allergies not recorded" and the other states in words. Same request as the chart
summary. No chip when the card already carries the gateway's allergy alert, or when the card is for another patient or
screen. It blocks nothing (owner decision).
