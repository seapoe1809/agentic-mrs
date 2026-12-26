# Screen spec: Notes (visit notes list + compose)

Status: **draft, needs ui-tester + human review** (TASK-0013, clinician note TASK-0020) · Owner: humanizer

## Purpose
Read the patient's recent visit notes and write a free-text visit note on the phone. Notes follow the conventions of `@openmrs/esm-patient-notes-app`, so they show in the full chart.

## Persona
Clinician or nurse at the bedside.

## Routes
- `${openmrsSpaBase}agenticmrs/patient/:uuid/notes`: the list, with the patient bar (Notes current).
- `${openmrsSpaBase}agenticmrs/patient/:uuid/notes/new`: compose, with a Cancel / Save note action bar.

## Data
| | Source |
|---|---|
| List | `GET /encounter?patient&encounterType=<visitNote.encounterTypeUuid>&order=desc&limit=<visitNote.listLimit>`; note text = obs of `visitNote.noteConceptUuid` |
| Who (BUG-0400) | By **encounter role**, never by array order (core returns providers sorted by `provider_id`). **Author** = the one provider in `visitNote.encounterRoleUuid` (Clinician). None, or several = no author is named; instead "Recorded by {who saved it}" (`auditInfo.creator`; the login name when the reader may not look up staff, as BUG-0065), else nothing. **Supervising doctor** = the provider in `visitNote.supervisorRoleUuid` (ADR 0016) |
| Save | `POST /encounter` `{patient, encounterType, visit (active), location (session), encounterProviders:[{provider (session currentProvider), encounterRole (visitNote.encounterRoleUuid)}], obs:[{concept: noteConceptUuid, value}]}` (+ `form` if `visitNote.formUuid` is set) |

Config defaults are copied from the notes app schema:
- encounter type "Visit Note" `d7151f82-…`
- CIEL 162169 "Text of encounter note"
- role "Clinician" `240b26f9-…`

The O3 default Visit Note form uuid is absent on this server, so `form` is optional. If the user has no provider record, `encounterProviders` is left out; the encounter creator is still recorded.

## Layout
- **List:**
  - Patient header with the shared allergy chip (every state in words; orders-results.md "Allergy state").
  - "Recent notes" section; each note card shows date · author (or "Recorded by …") · visit type; under it, only when recorded, "Supervising doctor: {name}" (the summary's note reader too; never in the author's place); then the text at 15 px with line breaks kept.
  - FAB "Write note".
- **Compose:**
  - Patient header with the shared allergy chip (every state in words; orders-results.md "Allergy state").
  - Draft alert when the text comes from the assistant.
  - Save error alert.
  - No-visit alert.
  - Card with "Note" label and Draft / "Draft · edited" badge, a 16 px textarea (10 rows), and the hint "Saved as a visit note in the current visit, under your name."

## Actions and taps
| From | Taps |
|---|---|
| Summary → Notes | 1 |
| Write note → Save | 2 + typing |
| Assistant draft → Review note → Save | 3 + review |

## States
| State | Copy / behaviour |
|---|---|
| Loading | skeleton rows "Loading notes" |
| Empty | "No visit notes yet for this patient." + "Write the first note" |
| Error | "Notes didn't load. Try again." + retry |
| No active visit | same as Vitals (TASK-0015 W-08): the "Start a visit to write a note?" sheet opens on arrival (visit type pre-selected from config `visit.defaultVisitTypeUuid`, session location); "Start visit" = 1 tap; Cancel leaves the warning alert "No active visit" with a "Start visit" button; Save disabled with "Notes are saved to a visit. Start a visit first." |
| Offline | "Offline. Connect to save the note."; Save disabled |
| Save failed | "Note not saved. The server did not respond. Your text is kept. Try again." / 403 "You don't have access to write notes…" |
| Draft from assistant | info alert "Draft from Assistant: review before saving"; nothing is saved until Save |
| Saved | toast "Note saved.", back to the list |
| Cancel with text | sheet "Discard this note?" |

## Components
`AppShell`, `PatientHeader`, `Card`, `Alert`/`AlertBadge`, `BottomActionBar`, `Sheet`, `SkeletonList`, `EmptyLine`, `SectionError`.

## Clinician note (TASK-0020)
Persona: physician. Purpose: write down the thought process, not only the findings.

- **Compose opens on "Clinician note"** (segmented: Clinician note · Quick note). Sections, in order, each a 16 px textarea:
  Subjective · Objective · Assessment · **Clinical reasoning** · Plan. Placeholders: "Complaint and history, in the patient's
  words…", "Examination findings…", "Working diagnosis or impression…", "Differential: what supports or argues against each,
  what you ruled out and why…", "Tests, treatment, follow-up, when to come back…".
- **Objective facts (read-only, 0 taps):** above the Objective box, "From the chart (read-only). Untick what you leave out." One
  checkbox row (44 px) for the latest vitals line ("Vitals (Today 09:20): BP 150/95 mmHg, Pulse 98 bpm (High)…") and one per test
  whose LATEST result the lab system flagged ("Serum potassium 6.9 mmol/L (Critical high, normal 3.5–5.1) · Today 08:15"),
  max 6, critical ones carry the critical badge. All ticked by default. Values, units, flags and ranges are copied from the server;
  nothing is computed. States: loading skeleton "Loading vitals and lab results"; failed "Vitals and lab results didn't load. You
  can still write the note."; none "No vitals or flagged lab results to copy in."
- **Saved as:** the same Visit Note encounter. ONE obs of CIEL 162169 with the full text and plain headings ("Subjective:\n…\n\n
  Assessment:\n…"), so the stock O3 notes widget shows it unchanged; plus one obs per section that has an EXISTING concept in
  config `visitNote.sectionConcepts` (defaults: CIEL 167954 Subjective narrative, CIEL 167955 Objective narrative, CIEL 159395
  Clinical impression comment = Assessment). Clinical reasoning and Plan have no concept on this server: text only (DEFERRED).
- **List:** each card shows a type badge ("Clinician note" / "Visit note"), date · author · visit, then a preview (a clinician
  note previews its Assessment, else Plan/Subjective, 160 chars) and "Read full note" (aria-expanded) for the whole text.
- **Assistant `draft_clinical_note`:** opens this form with the sections filled in and the info alert "Draft from Assistant:
  review before saving". Save note is still the only write.

| Step | Taps |
|---|---|
| Summary → Notes → Write note | 2 |
| Type sections → Save note | 1 + typing (facts: 0, unticking one: +1) |
| Assistant "SOAP note: …" → Review note → Save note | 2 + review |

## AI-assisted charting (TASK-0023)
Persona: physician or nurse writing at the bedside. The AI drafts; the clinician edits; **Save note is the only write**
(CLAUDE.md rule 3). All AI calls go through ai-gateway (ADR 0006, amendment "Charting").

- **Draft with AI card**, at the top of the clinician note (moss outline):
  - "A few words" box (16 px) with a Dictate button, then the hint "AI drafts the note from your words and this chart:
    conditions, medicines, allergies, latest vitals, flagged labs, last note. You check and edit everything before Save."
  - "Draft with AI" (moss). It needs words and a connection.
  - States: drafting ("Drafting… (about 5–10 s)" + Cancel); failed ("AI draft didn't work this time. Your words are kept…");
    off ("AI drafting is turned off on this server…"); unavailable ("The AI engine is not available right now…");
    offline ("Offline. Connect to draft with AI.").
- **Draft applied:**
  - Fills only the EMPTY boxes. Typed text is never overwritten.
  - Each filled box gets the badge "AI draft", which changes to "AI draft · edited" after a change.
  - Info alert "AI draft (MedGemma): check every line before saving", plus how many sentences the gateway's grounding
    check left out.
- **Dictate** (every section, the quick note, and the few-words box):
  - Label row: label left, button right; status and hints take their own full-width line under them (BUG-0399), so the label is never squeezed.
  - Mic → "Stop 0:12" (red, pulsing dot; stops by itself at `notesAi.maxDictationSeconds`) → "Transcribing…" → text inserted
    at the caret.
  - Failures: failed, microphone blocked, no words heard. Typing always works.
  - Refused by the gateway (BUG-0395 follow-up, `refused: true`): nothing is inserted; the status under the button says
    "The words weren't clear enough to use. Nothing was added. Try again, or type."
  - Flagged (`check: true`): the words are inserted and the status says "Check numbers and drug names before you save."
    (`low_confidence`: "Some words were unclear. Check numbers and drug names before you save."; `unverified`: "Speech-to-text
    could not be checked. Read every word, number and drug name before you save."). The hint stays until the next dictation
    in that box. Nothing is saved by itself: Save note is always the clinician's tap.
  - The button is hidden when the browser can't record (http on a LAN IP: the mic needs https or localhost).
  - Speech-to-text runs on this computer (a dedicated local recogniser, faster-whisper, since BUG-0395), never in a cloud.
- **Suggested diagnoses**, after Plan. Card "Suggested diagnoses" with the "AI draft" badge and up to 3 checkbox rows (44 px):
  - Each row shows the name · "Saved as: <concept>", or "No matching diagnosis concept: saved as free text", or
    "Already on the problem list" (disabled).
  - None is ticked by default.
  - Ticked ones are added as active conditions AFTER the note is saved. If one fails: warning toast "Note saved. N
    diagnosis(es) not added: add them from the summary."
- **Scanned records and photos** card, below the note:
  - Shows the latest 4 thumbnails (a PDF shows as a tile) and "Add record".
  - Add record opens a sheet: Take photo (camera) / Choose file, preview, Description (required), then Upload, which is ONE
    POST to the O3 attachments API in the current visit.
  - Checks: JPG/PNG/PDF only and at most `notesAi.attachmentMaxMb`; the server checks again.
  - Upload is its own tap, separate from Save note. The summary has the same list as a "Records" section.

| Step | Taps |
|---|---|
| Few words → Draft with AI → edit → Save note | 2 + typing + review |
| Dictate into a box | 2 (mic, Stop) |
| Tick a suggested diagnosis | 1 (saved with the note) |
| Add record from the note or summary | 4 (Add record, Take photo, shutter, Upload) + description |

## Not in scope
Editing existing notes and attaching a file to one specific note (records belong to the patient and visit); the full chart
handles those.
