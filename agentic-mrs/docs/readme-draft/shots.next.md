# Screenshots to retake for the next push

For the tester who takes them. Published pictures: phone bundle of 2026-12-25 (module 1.9.5). To show: bundle `484e61158858` (module 1.9.8), or the one that
is really published.

**Result: treat all 65 as out of date.** Every glass surface (title bar, tab bar, patient line, action bars, sheets, menus, messages) has a new fill, and nearly
all pictures show at least one (sign-in: compare first). This follows from the source and the test reports; I compared only two old pictures by eye, not all 65 with the live app.

## Rules
1. **Synthetic data only:** Synthea patients (names with numbers), "Test Scenario-*" patients or generated staff. No real name anywhere, also not in the
   account circle, "Ordered by", messages or notes.
2. **Never on a picture:** the queues "Test", "The best queue" and "TestingA", also not half a chip at the edge or a name in a queue list. Do not
   rename or retire them. If one shows, choose another queue or location, or leave the picture out and say so.
3. **No passwords or keys:** sign-in boxes empty, no temporary password, no message keys. Add staff is taken before anything is saved.
4. Light 390x844, dark 360x800, scale 2, view only (not the whole page). Same file names, so that the README links stay right.
5. Wait until lists are loaded. No "Loading", "Updating…", "Not up to date", "Not confirmed" or passing message, unless the row asks for it.
6. Do not sign, send, cosign or save for a picture, except `nursing/light-03-mark-done.png`, which marks a generated order done. Fixtures are synthetic and are voided or retired afterwards.
7. Look at each picture before it goes into `docs/`.

## Before the run
- Setup and patients: top of `docs/readme-draft/shots.yaml`. Script: `tests/e2e/specs/readme-shots.spec.ts` with `tests/e2e/tools/readme_shots.sh`.
- **The script needs one change:** for `clinician/05-stop-request-cosign` it waits for a button named exactly "Cosign". It is "Cosign stop" now.
  Other words may have changed too; a failed picture is recorded, not saved.
- `{...}` in a route is found at run time. `{CRITK}`, `{DMHTN}`, `{WARD}` = "Test Scenario-CritK", "-DMHTN", "-Ward"; `{MAR}` = the medicine fixture patient.

## agenticmrs

| File in `docs/screenshots/` | Login | Route | State to show | What changed |
|---|---|---|---|---|
| `agenticmrs/light-01-today.png` | `doctor` | `/today` | as it opens, lists loaded | title bar and tab bar |
| `agenticmrs/dark-01-today.png` | `doctor` | `/today` | as it opens, lists loaded | title bar and tab bar |
| `agenticmrs/light-02-design-alerts.png` | `super_admin` | `/design/alerts` | design gallery of alert levels (fixture data) | bars and alert surfaces changed; gallery content |

## login

| File in `docs/screenshots/` | Login | Route | State to show | What changed |
|---|---|---|---|---|
| `login/light-01-sign-in.png` | none (signed out) | `/login` | signed out; empty fields | glass surfaces changed; compare first, retake if different |
| `login/dark-01-sign-in.png` | none (signed out) | `/login` | signed out; empty fields | glass surfaces changed; compare first, retake if different |
| `login/light-02-supervisor-pick.png` | `midlevel` | `/today` | fresh context, no supervisor chosen today; capture the 'Who is supervising you today?' sheet after sign-in | sheet: title and buttons are docked now |
| `login/light-03-account-menu.png` | `doctor` | `/today` | tap 'Account menu'; Full system item visible | menu surface and Dark mode row changed |

## site

| File in `docs/screenshots/` | Login | Route | State to show | What changed |
|---|---|---|---|---|
| `site/light-01-today.png` | `nurse` | `/today` | as it opens, lists loaded | title bar and tab bar |
| `site/dark-01-today.png` | `nurse` | `/today` | as it opens, lists loaded | title bar and tab bar |
| `site/light-02-tasks.png` | `nurse` | `/tasks` | at least one new order to acknowledge (seed-workflow) | acknowledge rows show the dose; the old picture counted returned orders of voided test patients |
| `site/light-03-location.png` | `super_admin` | `/more` | tap 'Location ...'; search box 'Find a location' visible | sheet changed |

## queue

| File in `docs/screenshots/` | Login | Route | State to show | What changed |
|---|---|---|---|---|
| `queue/light-01-queue.png` | `nurse` | `/queue` | seed-workflow queue entries | bars; **the old light picture shows the edge of a third queue chip on the right**: see rule 2 |
| `queue/dark-01-queue.png` | `nurse` | `/queue` | seed-workflow queue entries | bars; **the old light picture shows the edge of a third queue chip on the right**: see rule 2 |

## chart

| File in `docs/screenshots/` | Login | Route | State to show | What changed |
|---|---|---|---|---|
| `chart/light-01-summary.png` | `doctor` | `/patient/{CRITK}/summary` | safety strip with allergy + critical K on top | allergy chip with severity, bars |
| `chart/dark-01-summary.png` | `doctor` | `/patient/{CRITK}/summary` | safety strip with allergy + critical K on top | allergy chip with severity, bars |
| `chart/light-02-orders.png` | `doctor` | `/patient/{DMHTN}/orders` | as it opens, lists loaded | allergy chip, bars |
| `chart/dark-02-orders.png` | `doctor` | `/patient/{DMHTN}/orders` | as it opens, lists loaded | allergy chip, bars |
| `chart/light-03-results.png` | `doctor` | `/patient/{CRITK}/results` | as it opens, lists loaded | allergy chip, bars |
| `chart/light-04-medicines.png` | `doctor` | `/patient/{DMHTN}/medicines` | as it opens, lists loaded | exact amounts, bars |
| `chart/light-05-vitals-history.png` | `nurse` | `/patient/{DMHTN}/vitals/history` | as it opens, lists loaded | title bar and tab bar |

## clinician

| File in `docs/screenshots/` | Login | Route | State to show | What changed |
|---|---|---|---|---|
| `clinician/light-01-order-templates-pick.png` | `doctor` | `/patient/{DMHTN}/orders/new?kind=drug` | TASK-0084: super_admin creates 2 synthetic templates (one drug, one lab) in Settings > Order templates; template picks visible above the search; do not sign | allergy state in the header |
| `clinician/dark-01-order-templates-pick.png` | `doctor` | `/patient/{DMHTN}/orders/new?kind=drug` | TASK-0084: super_admin creates 2 synthetic templates (one drug, one lab) in Settings > Order templates; template picks visible above the search; do not sign | allergy state in the header |
| `clinician/light-02-order-templates-admin.png` | `super_admin` | `/settings/order-templates` | same 2 templates | list and form changed; no "Two versions" warning on the picture |
| `clinician/light-03-ordering-blocked.png` | `doctor` | `/patient/{DMHTN}/orders/new` | signed in as the generated blocked login, never the shared doctor | rewritten: said once, before the work starts |
| `clinician/light-04-awaiting-cosign.png` | `doctor` | `/cosign` | one nurse pending order (ui-tester-screens-cosign fixture) | row words, allergy state |
| `clinician/light-05-stop-request-cosign.png` | `doctor` | `/cosign/{pendingStopUuid}` | the stop request open; **"Cosign stop"** and Return visible; press neither | now titled "Stop request", button "Cosign stop" |
| `clinician/light-06-supervised-list.png` | `doctor` | `/supervised` | midlevel signs one synthetic order or note with this doctor as supervisor in the last 7 days | row words |
| `clinician/light-07-acknowledged-by.png` | `doctor` | `/patient/{DMHTN}/orders` | nurse acknowledges one of this doctor's orders (TASK-0066 / 0080); scroll the acknowledged row into view; 'Acknowledged by ... (nurse)' line visible | allergy chip, bars |

## nursing

| File in `docs/screenshots/` | Login | Route | State to show | What changed |
|---|---|---|---|---|
| `nursing/light-01-medicines-due.png` | `nurse` | `/patient/{MAR}/medicines?view=due` | as it opens, lists loaded | doses from another day read "Yesterday 14:30" |
| `nursing/dark-01-medicines-due.png` | `nurse` | `/patient/{MAR}/medicines?view=due` | as it opens, lists loaded | doses from another day read "Yesterday 14:30" |
| `nursing/light-02-give-dose.png` | `nurse` | `/patient/{MAR}/medicines?view=due` | tap 'Given: Oxycodone 5mg'; scroll the 'Check the label' step into view; Cancel after capture | sheet: docked title and Save |
| `nursing/light-03-mark-done.png` | `nurse` | `/patient/{MAR}/orders` | Mark 'Dressing change left forearm' done, reload, Done-by line in view (as ui-tester-screens-mar) | allergy chip, bars |
| `nursing/light-04-request-stop.png` | `nurse` | `/patient/{DMHTN}/orders` | tap 'Request stop' on an active drug order; sheet with reason + doctor picker open; do not send | the sheet now names the patient |
| `nursing/light-05-orders-to-acknowledge.png` | `nurse` | `/tasks` | the Orders to acknowledge list | rows show dose, route, frequency, who ordered |
| `nursing/light-06-send-for-cosign.png` | `nurse` | `/patient/{DMHTN}/orders/new` | add one synthetic lab to the basket, open Review; 'Send for cosign' + cosigner picker visible; do not send | allergy state on Review, docked bar |

## documentation

| File in `docs/screenshots/` | Login | Route | State to show | What changed |
|---|---|---|---|---|
| `documentation/light-01-notes.png` | `doctor` | `/patient/{DMHTN}/notes` | first row = a mid-level's note with "Supervising doctor: ..." | shared allergy chip |
| `documentation/dark-01-notes.png` | `doctor` | `/patient/{DMHTN}/notes` | first row = a mid-level's note with "Supervising doctor: ..." | shared allergy chip |
| `documentation/light-02-new-note.png` | `doctor` | `/patient/{DMHTN}/notes/new` | dictation button visible; record nothing | shared allergy chip, dictation part |
| `documentation/light-03-consult.png` | `pharmacist` | `/consult/{consultUuid}` | doctor POST /agenticmrs/consult to Clinical pharmacy with a synthetic question (as ui-tester-screens-mar) | shared allergy chip |

## assistant

| File in `docs/screenshots/` | Login | Route | State to show | What changed |
|---|---|---|---|---|
| `assistant/light-01-assistant.png` | `doctor` | `/today` | Main navigation > Assistant; textbox 'Ask the assistant' visible; send nothing | title bar and tab bar |
| `assistant/light-02-chart-assistant.png` | `doctor` | `/patient/{DMHTN}/summary` | Patient navigation > Assistant; scope line visible; send nothing | title bar and tab bar |
| `assistant/dark-02-chart-assistant.png` | `doctor` | `/patient/{DMHTN}/summary` | Patient navigation > Assistant; scope line visible; send nothing | title bar and tab bar |
| `assistant/light-03-voice.png` | `doctor` | `/today` | open Assistant, tap the mic: recording state ('Recording 0:03 of 0:30', Stop). Silent synthetic audio, no microphone; closed without Stop, so nothing is transcribed | title bar and tab bar |

## messenger

| File in `docs/screenshots/` | Login | Route | State to show | What changed |
|---|---|---|---|---|
| `messenger/light-01-messages.png` | `doctor` | `/messages` | make seed-nostr; dev relay up | inbox words and bars |
| `messenger/dark-01-messages.png` | `doctor` | `/messages` | make seed-nostr; dev relay up | inbox words and bars |
| `messenger/light-02-thread.png` | `doctor` | `/messages/{nurseNpub}` | one synthetic message from nurse to doctor ('Synthetic test: bed 4 vitals done') | "No email on file" is gone |

## lab-pharmacy-ward

| File in `docs/screenshots/` | Login | Route | State to show | What changed |
|---|---|---|---|---|
| `lab-pharmacy-ward/light-01-lab.png` | `lab_tech` | `/lab` | as it opens, lists loaded | title bar and tab bar |
| `lab-pharmacy-ward/dark-01-lab.png` | `lab_tech` | `/lab` | as it opens, lists loaded | title bar and tab bar |
| `lab-pharmacy-ward/light-02-dispensing.png` | `pharmacist` | `/dispensing` | as it opens, lists loaded | title bar and tab bar |
| `lab-pharmacy-ward/light-03-ward.png` | `nurse` | `/ward` | open the ward holding {WARD} | title bar and tab bar |

## credentialing

| File in `docs/screenshots/` | Login | Route | State to show | What changed |
|---|---|---|---|---|
| `credentialing/light-01-home.png` | `persona-credentialer` | `/settings/credentialing` | fictitious roster from knowledgebase/credentialing/providers.json with at least one licence expiring < 90 days | alert sentences and status chips |
| `credentialing/dark-01-home.png` | `persona-credentialer` | `/settings/credentialing` | fictitious roster from knowledgebase/credentialing/providers.json with at least one licence expiring < 90 days | alert sentences and status chips |
| `credentialing/light-02-staff-detail.png` | `persona-credentialer` | `/settings/credentialing/{providerUuid}` | fictitious provider; licences, DEA, references, documents (generated test PDF only) | status chips and banner |
| `credentialing/light-03-ordering-state.png` | `super_admin` | `/settings/credentialing/{providerUuid}` | scroll to Ordering; Active / Not credentialed / Deactivated control visible; change nothing | words, "clinic admin" |
| `credentialing/light-04-add-staff.png` | `persona-credentialer` | `/settings/credentialing` | "Add staff member" sheet open, all fields empty. Save nothing | sheet: docked title and buttons, note text |
| `credentialing/light-05-credentialer-chart.png` | `persona-credentialer` | `/patient/{DMHTN}/summary` | read-only chart: no order / note / vitals buttons | title bar and tab bar |

## personas

| File in `docs/screenshots/` | Login | Route | State to show | What changed |
|---|---|---|---|---|
| `personas/light-01-nurse-today.png` | `nurse` | `/today` | nurse bottom bar | title bar and tab bar |
| `personas/dark-01-nurse-today.png` | `nurse` | `/today` | nurse bottom bar | title bar and tab bar |
| `personas/light-02-lab-tech-bar.png` | `lab_tech` | `/lab` | Laboratory, Queue, Ask | title bar and tab bar |
| `personas/light-03-clerk-role-gate.png` | `clerk` | `/patient/{DMHTN}/orders/new` | 'Not available for your role.' | "Ask your clinic admin." |
| `personas/light-04-credentialer-settings.png` | `persona-credentialer` | `/settings` | only Credentialing is actionable | title bar and tab bar |
| `personas/light-05-clerk-note.png` | `clerk` | `/patient/{DMHTN}/notes/new` | admin note, no clinical fields | shared allergy chip |
| `personas/light-06-pharmacist-new-order.png` | `pharmacist` | `/patient/{DMHTN}/orders/new` | Medicines only, no tab row | allergy state in the header |

## billing

| File in `docs/screenshots/` | Login | Route | State to show | What changed |
|---|---|---|---|---|
| `billing/light-01-checkout.png` | `clerk` | `/patient/{DMHTN}/checkout` | bill of a Synthea patient who has one (last time Nick779 Hermiston71; Test Scenario-DMHTN has none). Read only | title bar and tab bar |
| `billing/dark-01-checkout.png` | `clerk` | `/patient/{DMHTN}/checkout` | bill of a Synthea patient who has one (last time Nick779 Hermiston71; Test Scenario-DMHTN has none). Read only | title bar and tab bar |

## New pictures worth adding (optional, not linked in the README yet)

| Suggested file | Login | Route | State to show |
|---|---|---|---|
| `clinician/light-08-allergy-review.png` | `doctor` | `/patient/{CRITK}/orders/new` | Review with the allergy state in full; do not sign |
| `messenger/light-03-colleague-search.png` | `doctor` | `/messages` | New message, two letters of a generated name typed; only generated staff in the list |

Still left out, as before: "Add to queue" and "Manage queues" (they show the queues of rule 2), and "Set a new password".
