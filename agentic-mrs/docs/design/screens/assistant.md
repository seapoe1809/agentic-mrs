# Screen spec: Assistant ("bot")

Status: **draft, needs ui-tester + human review** (TASK-0013) · Binding: ADR 0006 · Owner: humanizer

## Purpose
Do common tasks by asking instead of navigating: open a patient, see what is waiting, record vitals, write a note, open the bill. **The AI proposes and deterministic code executes. The bot never saves to the chart.**

## Persona
Nurse or clinician with one free hand, mid-task. Typing is short, and voice comes later.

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
  - Disabled mic, with "Voice coming soon".
  - 16 px auto-growing input (Enter sends), Send button.
  - Footnote: "The assistant suggests; you confirm. It never saves to the chart."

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
