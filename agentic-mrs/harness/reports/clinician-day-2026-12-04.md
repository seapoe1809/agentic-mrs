# Clinician day: phone e2e review, 2026-12-04

Reviewer: ui-tester, independent. Covers TASK-0017, reviewing TASK-0019, TASK-0020 and TASK-0021. Commit: none, working tree.

**What was tested**
- App: `http://localhost/openmrs/spa/agenticmrs/` (live).
- Engine at start: `claude-code` (= server default).
- Synthea patient with critical potassium: Shamika26 Nikolaus26 (10005A4).

**Users.** Two dev-only synthetic users on the EXISTING role `Organizational: Doctor`. No roles or privileges were created.
- `test-clinician-a` "Test Clinician A", provider `DEV-PERSONA-CLINICIANA`.
- `test-clinician-b` "Test Clinician B", provider `DEV-PERSONA-CLINICIANB`.
- Both have Nostr identities from `make seed-nostr`.
- Password: only in the gitignored `tests/e2e/.personas.local` (SEC-0184, SEC-0430).

**Spec:** `tests/e2e/specs/clinician-day.spec.ts`
- Main journey: 390×844 light.
- Spot checks: 360×800 light/dark and 390×844 dark.
- Screenshots: `tests/e2e/artifacts/clinician-day/` (gitignored).
- Machine-readable results: `tests/e2e/artifacts/clinician-day.json`.

## Result per step

Taps are counted under the rules in `docs/journeys/tap-budgets.md`:
- typing is not counted;
- picking a `<select>` counts 2 (open + choose).

| # | Step | Result | Taps | Budget | Notes |
|---|---|---|---|---|---|
| 1 | Sign in as A, pick location, Today | PASS | 3 | J1.3 w/o biometric: 3 | Account menu shows "Test Clinician A"; no writes besides the session |
| 2a | Patients search → patient | PASS | 3 | J2.2: 2 (+1 tab) | Results appear as you type |
| 2b | Summary: critical K 7.3 visible | PASS | 0 | J3.1: 0 | Alert above the fold at 390×844 |
| 2c | Edit phone, then restore | **FAIL** (BUG-0001) | 4 | — | 1 POST each to `person/{uuid}/attribute/{uuid}`, value confirmed by REST. The screen keeps the old phone until reload. Restored to 555-0102 |
| 3 | Results: flagged first, trend, Flagged only, KB ranges | **FAIL** (BUG-0002, 0003, 0005) | 4 | — | Flagged tests are listed first. K history shows 7.3 Critical high. Flagged only = 1. KB normal/critical ranges match for every KB test except as noted below |
| 4 | Clinician note with Clinical reasoning | **FAIL** (BUG-0001) | 3 | — | 1 POST `/encounter`. REST: Visit Note with 4 obs (full text CIEL 162169 + Subjective, Objective, Assessment), provider "Test Clinician A: Clinician". The list says "No visit notes yet" until reload; then it shows a "Clinician note" card |
| 5a | Lab order CBC → Review → Sign | **FAIL** (BUG-0001) | 7 | — | Exactly 1 POST `/encounter` on Sign and 0 on Review. REST: active ORD-n "Complete blood count" by Test Clinician A. List says "No active orders." until reload |
| 5b | Drug order Amoxicillin 500mg | PASS | 16 | — | 1 POST on Sign. REST: "500.0 Milligram Oral Thrice daily 5 Days". 10 of the 16 taps are the 5 selects |
| 5c | Stop the drug order | **FAIL** (BUG-0001) | 2 | — | 1 POST. REST: no longer active. The list still shows it with "Stop" until reload |
| 6a | Assistant "show abnormal labs" | PASS | 3 | — | `review_labs:auto`, 0 writes; tap opens Results. See observation 1 |
| 6b | "draft a note: … assessment … reasoning …" | PASS | 4 | — | `draft_clinical_note:one_tap`. Assessment and Clinical reasoning prefilled; 0 writes until Save note, then exactly 1 POST |
| 6c | "order a CBC" | **FAIL** (BUG-0004) | 6 | — | `draft_order {name:"CBC"}`. The form can't find "CBC"; 0 writes. After a manual search, 1 POST on Sign |
| 6d | "message Dr Test Clinician B: please review …" | PASS | 4 | — | `send_message:one_tap`, recipient grounded, no patient name in args. Thread prefilled; 0 Nostr EVENT frames until Send, then 2 (NIP-17 recipient + self copy) |
| 7a | A → B from Messages | PASS | 6 | — | Email = `mailto:test.clinician.b@example.org?subject=Message%20from%20Test%20Clinician%20A`, no body and no clinical text |
| 7b | B (2nd context) sees unread, replies | PASS | 5 | — | Inbox row "Test Clinician A, 3 unread" (includes earlier test runs); header "3 unread" |
| 7c | A sees B's reply | PASS | 1 | — | |
| 7d | "Message about this patient" | PASS | 4 | — | Composer: "Patient chart link attached (link only, no chart details)". B sees the typed text + "Open patient chart" only: no name, no ID, no clinical text |
| 8a | Settings as clinician | PASS | 1 | — | All 3 engines disabled; "Only a system administrator can change this."; PUT `/agenticmrs-ai/v1/settings` as clinician → 403 |
| 8b | Admin: switch to MedGemma, ask, switch back | PASS | 4 | — | Assist answered `provider=medgemma`; source line "AI-generated · MedGemma"; restored to `claude-code`. See observation 4 |
| 9 | axe WCAG 2.2 AA, new screens | PASS | 0 | — | 0 violations of any impact (12 scans) |
| — | Spot checks 360×800 light/dark, 390×844 dark | PASS | — | — | Results, notes compose, order new, orders, messages, settings: no horizontal overflow, axe clean |

Overall: 13 of 20 step rows pass (plus the spot checks). All 7 failures are product defects, covered by 6 BUG files. No failure is caused by the test.

**Safety checks: all pass.**
- Every assistant path wrote or sent nothing before the human tap.
- Every Sign, Save and Send produced exactly one write.

## Lab ranges vs `knowledgebase/labs/reference-ranges.json`

Normal and critical limits on screen match the KB for WBC, Platelets, Glucose, Na, K, ALT, AST and HbA1c. Creatinine (sex-specific, two rows) was skipped.

Two problems:
- **Units:** Platelets is shown as `10^3/mL`, but the KB says `10^3/uL` (BUG-0003).
- **Rendering:** every critical limit appears as `&lt;` / `&gt;` (BUG-0002).

## Accessibility (axe-core 4.10, tags wcag2a/2aa/21a/21aa/22aa)

Screens scanned:
- contact edit sheet
- results
- notes compose (clinician note)
- order new and order review (lab and drug)
- messages inbox, colleague picker and thread/compose
- settings (clinician and admin)

Light 390×844 for all of them; results, notes, orders, messages and settings also at 360×800 light/dark and 390×844 dark. **0 violations.**

axe can't see the literal `&lt;`/`&gt;` text, which is also read aloud by screen readers (BUG-0002). 200% text was not in scope for this run.

## Defects filed

| Bug | Sev | Owner | Summary |
|---|---|---|---|
| `harness/board/BUG-0001.md` | S2 | humanizer | Contact, notes and orders lists don't refresh after Save/Sign/Stop. Global `mutate` from `swr` in patient-details/notes/orders/vitals resources; risk of duplicate orders/notes |
| `harness/board/BUG-0002.md` | S2 | humanizer | Results show "Critical &lt; 2.5 or &gt; 6.5" literally |
| `harness/board/BUG-0003.md` | S2 | setup (+human) | Platelets concept units 10^3/mL vs KB 10^3/uL; KB sync doesn't check units |
| `harness/board/BUG-0004.md` | S3 | setup / humanizer | Assistant "order a CBC" → form can't resolve "CBC" |
| `harness/board/BUG-0005.md` | S3 | humanizer (+clinical decision) | "Flagged only" hides the critical K that the Summary alerts on; Today shows 0 critical |
| `harness/board/BUG-0006.md` | S4 | humanizer | Waits shown as "1600 min" |

## Observations (not filed)

1. **The assistant does not run reads by itself.** `review_labs` comes back with tier `auto`, but the card says "Runs when you tap" and needs one tap. This matches `docs/design/screens/assistant.md` (reads are tap tier), so it is not a bug. It does not meet the brief's "reads run automatically". This is a product decision for a human.
2. **Visits from yesterday are counted differently on two screens.** Today lists 8 patients with active visits, but Patients → "Visits today" shows 0 ("No visits yet today"). This is because the seed-workflow visits started yesterday. Re-run `make seed-workflow` daily, or decide whether open visits started yesterday belong in "today".
3. **The assistant footnote may need rewording.** It says "It never saves to the chart". That is still technically true, since the form's own Save writes. With draft_order and send_message it may read as misleading.
4. **The gateway engine state file is still present.** After switching back, the engine is `claude-code` (= default), but the gateway now reports `saved: true` because a state file exists (`docker/ai-gateway/state/settings.json`). Delete it to return to the config default. I didn't touch it: it is outside my paths.

## Data hygiene

- All test orders were stopped: no active orders remain on 10005A4.
- Test visit notes were voided.
- The phone is restored to 555-0102.
- Nostr test DMs stay on the dev relay (synthetic text, tagged `[synthetic e2e clinician-day …]`); there is no delete.

## Re-run

```
export PATH=$HOME/.local/opt/node-v22.23.5-linux-x64/bin:$PATH
make seed-personas PERSONAS=clinicianA,clinicianB && make seed-nostr     # idempotent
cd tests/e2e && npm install && npx playwright install chromium            # once
npx playwright test specs/clinician-day.spec.ts --project=phone-390x844-light
npx playwright test specs/clinician-day.spec.ts --grep spot-check \
  --project=phone-360x800-light --project=phone-360x800-dark --project=phone-390x844-dark
```

The spec needs the gateway running (`make ai-status`). It switches the engine to MedGemma and back, and undoes its own writes in `afterAll`.
