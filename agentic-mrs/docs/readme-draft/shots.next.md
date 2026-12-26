# Screenshots to retake for the next push

For the tester who takes them. The published pictures show phone bundle `484e61158858` (module 1.9.8). To show: bundle `c55474649748` (module 1.9.10), or
the one that is really published.

**Result: 9 of the 65 pictures no longer match. 4 more differ a little. The other 52 can stay.** Judged from the source changes since the push, all 65
published pictures, and test pictures of bundle `5c6d79e71f71` for the dark tabs and the bottom bar. Not compared with the live app.

## Rules
1. **Synthetic data only:** Synthea patients (names with numbers), "Test Scenario-*" patients or generated staff. No real name anywhere, also not in the
   account circle, "Ordered by", messages or notes.
2. **Never on a picture:** the queues "Test", "The best queue" and "TestingA", also not half a chip at the edge or a name in a queue list. Do not
   rename or retire them. If one shows, choose another queue or location, or leave the picture out and say so.
3. **No passwords or keys:** sign-in boxes empty, no temporary password, no message keys.
4. Light 390x844, dark 360x800, scale 2, view only (not the whole page). Same file names, so that the README links stay right.
5. Wait until lists are loaded. No "Loading", "Updating…", "Not up to date", "Not confirmed", "didn't load", "Not finished" or passing message.
6. Do not sign, send, cosign or save for a picture, except `nursing/light-03-mark-done.png`, which marks a generated order done. Fixtures are synthetic
   and are voided or retired afterwards.
7. Look at each picture before it goes into `docs/`.

Setup and patients: `docs/readme-draft/shots.yaml`. Script: `tests/e2e/tools/readme_shots.sh` (`READMESHOTS_ONLY` takes a list).
`{DMHTN}` = "Test Scenario-DMHTN", `{CRITK}` = "Test Scenario-CritK", `{MAR}` = the medicine fixture patient, `{BILL}` = the Synthea patient with a bill
that the script opens.

## Retake

| File in `docs/screenshots/` | Login | Route | State to show | What no longer matches |
|---|---|---|---|---|
| `billing/light-01-checkout.png` | `clerk` | `/patient/{BILL}/checkout` | bill with two items; do not press Take payment | the code stands once ("OP-NEW Outpatient…"), the badge reads "OP", not "OP-" |
| `billing/dark-01-checkout.png` | `clerk` | `/patient/{BILL}/checkout` | the same | the same |
| `nursing/light-03-mark-done.png` | `nurse` | `/patient/{MAR}/orders` | "Dressing change left forearm" done, "Done by" line in view | completed rows no longer show Request stop or Acknowledge |
| `personas/light-06-pharmacist-new-order.png` | `pharmacist` | `/patient/{DMHTN}/orders/new` | as it opens, nothing chosen | "Review order" is off (pale) |
| `chart/dark-02-orders.png` | `doctor` | `/patient/{DMHTN}/orders` | as it opens, tab Active | the chosen tab is lighter and has an edge |
| `clinician/dark-01-order-templates-pick.png` | `doctor` | `/patient/{DMHTN}/orders/new?kind=drug` | Paracetamol 500mg chosen, template button in view, not tapped | chosen tab (Meds), as above |
| `nursing/dark-01-medicines-due.png` | `nurse` | `/patient/{MAR}/medicines?view=due` | as it opens, tab Due | chosen tab, as above |
| `queue/dark-01-queue.png` | `nurse` | `/queue` | seeded queue entries; see rule 2 | chosen tab (All), as above |
| `chart/dark-01-summary.png` | `doctor` | `/patient/{CRITK}/summary` | allergy and critical potassium on top | "Summary" in the bottom bar now stands whole on its colour |

## Small difference, retake if there is time

At 360 px the green mark behind the chosen item of the bottom bar is a little wider and less round. Nothing else changed on these.

| File in `docs/screenshots/` | Login | Route | State to show |
|---|---|---|---|
| `agenticmrs/dark-01-today.png` | `doctor` | `/today` | as it opens, lists loaded |
| `site/dark-01-today.png` | `nurse` | `/today` | as it opens, lists loaded |
| `personas/dark-01-nurse-today.png` | `nurse` | `/today` | as it opens, lists loaded |
| `documentation/dark-01-notes.png` | `doctor` | `/patient/{DMHTN}/notes` | the mid-level's note first, with "Supervising doctor" |

## Look, but no retake expected
- `lab-pharmacy-ward/light-02-dispensing.png` (`pharmacist`, `/dispensing`): only if a row in view now says "Not finished".
