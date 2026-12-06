# Clinician charting: phone e2e review, 2026-12-04

Reviewer: ui-tester (independent). Covers TASK-0017, reviewing TASK-0022, TASK-0023 and TASK-0024, plus a re-run of clinician-day for BUG-0001 to BUG-0006. Working tree only, no commit.

**Environment**
- App: `http://localhost/openmrs/spa/agenticmrs/`, rebuilt.
- ai-gateway: live and not restarted. The engine stayed at the server default `claude-code`. clinician-day 8b switches to MedGemma and back, which wrote `docker/ai-gateway/state/settings.json`; I deleted that file afterwards. The running gateway keeps `saved: true` in memory until its next restart.
- User: `test-clinician-a`.
- Patients (Synthea):
  - Alysha630 Fritsch593 (100009C): charting journey.
  - Shamika26 Nikolaus26 (10005A4): clinician-day.

**Specs**
- `tests/e2e/specs/clinician-charting.spec.ts` (new)
- `tests/e2e/specs/clinician-day.spec.ts` (updated: bottom bar, bug checks, cleanup sweep)
- `tests/e2e/tools/tts_wav.py`: synthetic dictation clip via the system `libespeak-ng`, using ctypes. No CLI or pip package needed.

**Artifacts** (gitignored)
- `tests/e2e/artifacts/clinician-charting/` and `tests/e2e/artifacts/clinician-charting.json`
- `tests/e2e/artifacts/clinician-day/` and `tests/e2e/artifacts/clinician-day.json`

## 1. clinician-day re-run (390×844 light journey, plus 360×800 light/dark and 390×844 dark spot checks)

**Spec changes**
- Results and Orders are now reached from the patient bottom bar.
- 2b asserts the bar order.
- 7d asserts that "Bill and checkout" is in the menu's "This patient" group, and that Results and Orders are not in the menu.
- New soft checks for BUG-0005 and BUG-0006.
- Test-side fixes, not product defects:
  - "Sent." is matched with `.first()`, because it now renders twice after one Send.
  - REST `status=ACTIVE` is polled for 10 s, because an order signed in the same second can be missed (`dateActivated` is stored to the second).
  - The "flagged first" check reads the row text, so it sees "Earlier result critical".

| # | Step | Result | Taps | Notes |
|---|---|---|---|---|
| 1 | Sign in, location, Today | PASS | 3 | "longest wait 1 d 3 h". No raw minute count ≥ 60 (BUG-0006 fixed) |
| 2a | Patients search → patient | PASS | 3 | |
| 2b | Summary: critical K, bottom bar | PASS | 0 | Bar: Summary · Vitals · Results · Assistant · Orders · Notes |
| 2c | Edit phone, then restore | PASS | 4 | 1 POST each. Updates without a reload (BUG-0001 fixed) |
| 3 | Results (from the bottom bar) | **FAIL** (BUG-0003 waived, BUG-0009 new) | 3 | Range text has no `&lt;` (BUG-0002 fixed). Flagged only (2) lists K first with "Earlier result critical" (BUG-0005 Results part fixed). That badge is not in the accessible name (BUG-0009). Platelets is still `10^3/mL` (BUG-0003, waiver) |
| 4 | Clinician note | PASS | 3 | 1 POST. The list updates without a reload |
| 5a | Lab order CBC (from the bottom bar) | PASS | 6 | 1 POST on Sign. The list updates |
| 5b | Drug order | PASS | 16 | 1 POST. 10 of the taps are 5 selects |
| 5c | Stop the drug order | PASS | 2 | 1 POST. The order is gone from the list without a reload |
| 6a | Assistant "show abnormal labs" | PASS | 3 | |
| 6b | Assistant "draft a note" → Save | PASS | 4 | |
| 6c | Assistant "order a CBC" | PASS | 5 | The draft resolves to "Complete blood count" (BUG-0004 fixed) |
| 6d | Assistant message to B | PASS | 4 | 0 EVENT frames before Send, 2 after |
| 7a–d | Messages A↔B, mailto, chart link | PASS | 6/5/1/4 | The menu has "Bill and checkout". "Sent." renders twice (observation) |
| 8a/8b | Settings read-only / admin switch and restore | PASS | 1/4 | Clinician PUT gets 403. MedGemma answers, then the engine is restored |
| 9 | axe (journey screens) | PASS | 0 | 0 violations in 12 scans |
| — | Spot checks 360 light/dark, 390 dark | PASS | — | No overflow, axe clean |

**BUG status:**

| Bug | Status |
|---|---|
| BUG-0001 | Verified live, closed |
| BUG-0002 | Verified live, closed |
| BUG-0003 | Still present (waived) |
| BUG-0004 | Verified live, closed |
| BUG-0005 | Results part verified. Today part stays deferred |
| BUG-0006 | Verified live, closed |

Each BUG file has a "Verified live" line.

## 2. clinician-charting (journey at 390×844 light)

Every Save was tapped twice in quick succession (the second tap is not counted) to test the double-submit guard. Every write was checked through REST, and every list had to refresh without a reload.

| # | Step | Result | Taps | Writes per Save | Notes |
|---|---|---|---|---|---|
| 1 | Bottom bar at 390 and 360 | PASS | 0 | — | Each target is 59×52 at 390 and 54×52 at 360. Nothing clipped, no overflow. Summary axe clean |
| 2 | Add allergy | PASS | 7 | 1 `POST patient/{uuid}/allergy` | Empty Save shows "Choose an allergen…" and writes nothing. REST: Penicillins, Moderate, Rash. Safety alerts update without a reload |
| 3 | 2 diagnoses in one sheet (coded + free text) | PASS | 8 | 2: FHIR `POST Condition` (coded) + REST `POST condition` (free text). One per diagnosis, none extra | A future onset date is blocked with no write. REST shows both ACTIVE. "Active problems (n+2)" updates without a reload |
| 4 | Add immunization | PASS | 5 | 1 FHIR `POST Immunization` | Dose 0 shows "Use a whole number from 1 to 20.". Date defaults to today. FHIR: Tetanus toxoid, dose 1, lot. The section updates |
| 5a | Add medicine (Summary → order flow) | PASS | 16 | 1 `POST encounter` on Sign | Lands on Orders. Summary → Active medicines shows Amoxicillin without a reload |
| 5b | Stop medicine from the summary | PASS | 2 | 1 `POST order` | Dialog → "Stop medicine". The section shows "No active medicines". REST: not active |
| 6a | Quick note | PASS | 4 | 1 `POST encounter` | The list updates |
| 6b | Draft with AI → tick diagnosis → Save | PASS | 6 | 0 before Save. On Save: `POST encounter`, then FHIR `POST Condition` | See the details below the table |
| 6c | Notes timeline on the summary | PASS | 1 (J3.2 = 1) | — | Newest first: the AI note, then the quick note. Tap opens the reader; axe clean |
| 7a | Records from summary: .txt, corrupt PNG, PNG | PASS | 3 | 1 `POST attachment` | See the details below the table |
| 7b | Record (PDF) from the note screen | PASS | 3 | 1 `POST attachment` | Shown in the note's Records card. Cancel note writes nothing |
| 8 | Dictate (fake mic, synthetic TTS clip) | **FAIL** (BUG-0007) | 2 | 0 | See the details below the table |
| 9a | Vitals+ entry and Save | **FAIL** (BUG-0008, soft) | 26 | 1 `POST encounter` | Budget 26 = J4 2 + 4 groups + 13 score items + 4 choices + 2 steppers + 1 blocked Save. See the details below the table |
| 9b | REST: one encounter with obs groups | PASS | 0 | — | One Vitals encounter at Inpatient Ward. Glucose panel [2] (6.1 mmol/L concept), GCS panel [4] (total 12), CIWA-Ar panel [11] (10 items + total 8), Oral 500, IV 100, Urine 300, Pulse 88, AVPU, Oriented |
| 9c | Summary tiles | PASS | 0 | — | Tiles: "Point-of-care glucose, 6.1 mmol/L", "I/O 24 h, +300 mL", "Glasgow Coma Scale, 12, Moderate", "CIWA-Ar total, 8, Moderate". They update without a reload (BUG-0001 vitals part fixed) |
| 10 | axe (journey screens) | PASS | 0 | — | 0 violations of any impact |
| — | Spot checks 360×800 light/dark, 390×844 dark | PASS | — | 0 | No overflow and bottom-bar targets ≥ 44 at 360. The 4 sheets, notes compose and Vitals+ with all groups open are axe clean |

Overall: 15 of 17 charting rows pass. Both failures are product defects (BUG-0007, BUG-0008). No failure is caused by the test.

**Step 6b, Draft with AI**
- chart-assist: 200, engine `claude-code`, `draft: true`, 9–11 s, grounding dropped 2–3 sentences.
- A status banner says "AI draft (Claude Code): check every line… Nothing is saved until you tap Save note". 6 "AI draft" field marks.
- No invented medicines: the chart has none, and the draft contains no drug names (curated names plus INN stems).
- Suggestions: Acute cystitis, UTI, Dysuria. None is pre-ticked. I ticked "Dysuria · Saved as: Dysuria".
- REST condition count did not change before Save. After Save there is exactly 1 new condition (Dysuria), and it shows in Active problems without a reload.

**Step 7a, Records from the summary**
- `.txt` is refused on the phone with "Only photos (JPG, PNG) and PDF files can be added.". Upload is disabled and nothing is written.
- A corrupt PNG gets server 400. The sheet shows "Not uploaded. The server did not accept the file. Try again." and keeps the entries (error state).
- A valid PNG is added, and "Records (n+1)" updates without a reload.

**Step 8, Dictate**
- `/v1/transcribe` returns 200, `audio/wav`, `local: true`, model `medgemma2:latest`, about 0.4 s.
- The text lands in the box and nothing is written.
- The transcript starts with an invented "[PatientName]" (3 of 3 runs).
- A quieter 16 kHz clip produced "[Date] urine culture" in place of "Plan urine culture".

**Step 9a, Vitals+**
- Glucose: switching mg/dL to mmol/L keeps "110" (no conversion, as specified). 60 mmol/L blocks Save with no write, but the message shows `mmol&#x2F;L` (BUG-0008).
- I/O: steppers +50 ×2 give IV 100. The line reads "In 600 · Out 300 · Balance +300 mL" (balance = in − out).
- GCS: E3 V4 M5 gives 12, "Moderate" (KB 9–12).
- CIWA-Ar: "5 of 10 scored" while partly scored, then total 8, "Moderate" (KB 8–15).
- No critical-value confirm was needed.

**Not covered:** 200% text, landscape, and offline/resync for the new sheets. Their jest tests cover those states, but they were not run live. Dictation on a real phone also needs https (DEFERRED).

## 3. Accessibility (axe-core 4.10; wcag2a/2aa/21a/21aa/22aa)

**charting: 34 scans, 0 violations of any impact.** Screens:
- summary (TASK-0022 sections)
- allergy sheet (empty and filled)
- diagnoses sheet (2 rows)
- immunization sheet
- stop-medicine dialog
- notes compose: AI draft + suggested diagnoses, and recording state
- note reader
- records sheet
- Vitals+ with all groups open, and with the range error shown
- summary with flowsheet tiles
- plus the 360 light/dark and 390 dark spot checks

**clinician-day: 12 scans plus spot checks, 0 violations.**

Not found by axe:
- BUG-0009: the earlier-critical badge is not in the accessible name.
- BUG-0008: entity text that is read aloud. The spec's `axe()` helper now also scans the visible text for literal HTML entities.

## 4. Tap counts

`docs/journeys/tap-budgets.md` has no budgets yet for the TASK-0022/0023 journeys. The counts measured here are proposals for the humanizer:

| Journey | Taps |
|---|---|
| Allergy | 7 (search 1, pick 1, reaction 1, severity 1, Save 1, plus 2 for the required-field check) |
| 2 diagnoses | 8 (includes 1 blocked Save) |
| Immunization | 5 (includes 1 blocked Save) |
| Add medicine | 16 (10 are selects) |
| Stop medicine | 2 |
| Quick note | 4 |
| AI note with a diagnosis | 6 |
| Read note | 1 (J3.2 = 1) |
| Record upload | 3 |
| Dictate | 2 |
| Vitals+ | 26, within the vitals-capture.md rule (+1 per group opened, 1 per score item) |

## 5. Defects filed

| Bug | Sev | Owner | Summary |
|---|---|---|---|
| `harness/board/BUG-0007.md` | S3 | setup (ai-gateway transcribe) | Dictation inserts "[PatientName]" / "[Date]" that were not spoken and can replace spoken words ("Plan" lost). The text is a draft and is reviewed before Save |
| `harness/board/BUG-0008.md` | S3 | humanizer | Vitals out-of-range message shows `mmol&#x2F;L`: i18next escaping, the same class as BUG-0002 |
| `harness/board/BUG-0009.md` | S3 | humanizer | Results "Earlier result critical" badge is not in the row's accessible name, so screen readers don't hear it |

## 6. Observations (not filed)

1. "Sent." renders twice after one Send in Messages (two status elements), so it may be announced twice.
2. REST `order?status=ACTIVE` can miss an order signed in the same second. `dateActivated` is stored to the whole second, which looks like rounding. The phone's list refreshed correctly in every run, so I only changed the test to poll.
3. At Outpatient Clinic the preset shows Vital signs, Biometrics and Glucose only. There is no way to reach I/O, Mental status or CIWA-Ar there. This is by design (KB preset), but clinic staff may want an "Other groups" option.
4. The records sheet shows "0 KB" for small files.
5. The FHIR Immunization POST creates an "Immunizations" encounter. `DELETE Immunization` leaves that encounter in place, so the spec sweeps it.

## 7. Data hygiene

The specs undo everything in `afterAll`:
- delete the allergy, conditions, immunization and attachments;
- void the notes and vitals encounters;
- stop the test orders;
- sweep: void every encounter Test Clinician A created during the run, which includes the order and immunization encounters.

Checked after the last run:
- Both patients have 0 active orders and 0 non-voided encounters created since 16:20 UTC.
- 100009C has no allergies (status "Unknown"), only its 2 original conditions, 0 immunizations and 0 attachments.
- The phone on 10005A4 is restored.

Not cleaned:
- Order encounters (with stopped orders) from the earlier session, 15:40–15:47 UTC on 10005A4.
- Nostr test DMs, which can't be deleted.

## Re-run

```
export PATH=$HOME/.local/opt/node-v22.23.5-linux-x64/bin:$PATH
cd tests/e2e
npx playwright test specs/clinician-charting.spec.ts --project=phone-390x844-light \
  --project=phone-360x800-light --project=phone-360x800-dark --project=phone-390x844-dark
npx playwright test specs/clinician-day.spec.ts --project=phone-390x844-light \
  --project=phone-360x800-light --project=phone-360x800-dark --project=phone-390x844-dark
# after clinician-day (it switches the engine and back): rm docker/ai-gateway/state/settings.json
```

Dictation needs `libespeak-ng` (the system library) and skips without it. `CHARTING_PATIENT=<identifier>` picks another Synthea patient; it needs an active visit.
