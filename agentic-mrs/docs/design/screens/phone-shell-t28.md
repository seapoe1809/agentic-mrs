# Phone shell: brand, location, queue from the patient, chart background, desktop only via "Full system" (TASK-0028)

Owner approved 2026-12-06. Status: **built, needs ui-tester + human review** · Owner: humanizer · Kit: `../patterns/mobile-kit.md`.
Best-guess choices: `harness/board/DEFERRED.md` (2026-12-06 · TASK-0028). Data contract for the default location: `harness/board/TASK-0031.md` H5.

## 1. Brand (logo + favicon)
- **Where:** sign-in, "no access" screen, More (beside "AgenticMRS · built on OpenMRS"). The app bar keeps the screen title (no logo: space goes to the patient name / title).
- **Files (served by the frontend container, `docker/compose.agenticmrs.yml`):** `agenticmrs-logo-on-light.svg` (= the owner's `agenticmrs-logo.svg`) on light pages, `agenticmrs-logo-on-dark.svg` on dark pages. The on-dark file was still the old plus mark; it is regenerated from the new logo by `docs/design/tools/logo-on-dark.py` (background removed, wordmark lightened, greys re-toned; heart and bar unchanged). Old files kept as `*0.svg`.
- **Crop:** the logo canvas (1408 × 768) has wide margins; the phone shows the mark only (`viewBox 300 205 815 365`, both files share the canvas), 36 px high on sign-in, 24 px on More. One accessible name "AgenticMRS".
- **Theme:** the light/dark file follows the app theme the same way as the tokens (explicit theme first, else the phone's setting).
- **Favicon:** `agenticmrs-logo.ico` mounted at `/openmrs/spa/agenticmrs-logo.ico`; the frontend startup script swaps the stock `<link rel="shortcut icon">` for `<link rel="icon" … ?v=<md5>>` (in place: the image's `<head>` is one minified line).

## 2. Location dropdown (sign-in step and More)
- **Purpose:** say where you work in one tap; never pick it again at sign-in. **Persona:** everyone.
- **Control:** label + 48 px field-like button showing the current place and a chevron (`aria-expanded`). Tap → list opens **inline right below** (not floating: nothing is clipped on a 360 px phone), scrolls inside (≈ 7 rows, `max-height: min(48dvh, 336px)`), rows 48 px, current place ticked ("Current", `aria-current`). More than 8 places → **search** field on top ("Find a location"); no match: "No location matches 'x'." Escape or the button closes it.
- **Sign-in:** the list is open on arrival, so choosing stays **one tap** (J1.3 = Sign in + place = 2 taps). Hint: "Saved as your default for the next sign-in. Change it any time on More."
- **Default (H5):** the chosen place is saved as the user property `defaultLocation` (read the whole map, send it all back with one key changed: POST /user replaces the map). **Next sign-in:** a saved default that is still a sign-in location is used without asking (J1.4 = 1 tap), as O3's login does. One sign-in location only: picked automatically (as before). A default that fails to save does not block; the picker simply shows next time.
- **More:** "Work location" card with the same dropdown; a change sets the session location and the default; toast "Location changed to X." Hint: "New visits and vitals are saved here. Also your default at the next sign-in."
- **States:** loading ("Loading locations" skeleton), error ("Locations didn't load. Try again." + Try again), empty ("No work locations are set up yet. Ask your clinic admin to add one."), saving (row says "Saving…", list locked).

### Admin "Add location" (button `location.add`, admin 1)
- At the end of the open list. Sheet "Add location": **Name** ("As staff say it, e.g. 'Ward 4' or 'Eye clinic'."), **Used for** = the existing location tags as toggle chips, **Login Location preselected** (otherwise it would not show in this list: an info line says so when it is turned off). **Add and use** = one POST /location {name, tags}; the new place is then chosen (session + default) and every location list refreshes.
- Errors: 403/401 "You don't have access to add locations. Ask your system admin."; other "The location wasn't added. Check your connection and try again."
- Tap count: open list (1) + Add location (1) + type + Add and use (1) = 3.

## 3. Add to queue from the patient (button `queue.add`)
- **Patients list rows** (Recent, With a visit today, search results): a compact **Queue** button (list-plus icon + word, 36 px visual, 48 px hit area) on the right of each row, its own target (never inside the row button). Hidden offline and for personas with `queue.add` = 0.
- **Chart:** Summary header (as before) and the chart menu's **This patient → Add to queue** ("Queue at this location"), so it is reachable from every chart screen.
- **Sheet:** the existing Add to queue sheet (queue, priority from the queue's own list, "Start visit and add" when there is no active visit). While the patient's visit and queue are checked, the same sheet shows its loading list. **Already queued:** "Already in Triage: Waiting. Open the Queue to call them in or mark them done." + Close. Check failed: "Couldn't check this patient's visit and queue. Try again."
- Tap count from the list: Queue (1) + Add to queue (1) = 2 (queue and priority preselected).

## 4. Patient chart background
- Inside any `/patient/:uuid/*` screen the page is **sage** (light `--bg-chart` #e6eadb, glow #c9d4b0) or **deep moss** (dark #131c12, glow #34481f) instead of cream / bark. Only `--bg`/`--bg-glow` change, on the shell and `<html>` (overscroll); cards, glass bars, alerts and text keep their tokens.
- Not colour alone: the patient header, patient name in the title and the patient bar (Summary · Vitals · Results · Orders · Notes) already mark the chart.
- Contrast: `tools/contrast-check.mjs` now checks every pair on the chart page too (156 pairs, all pass; `npm test` fails otherwise). Closest: `--ink-3` on `--surface-2` 4.92:1, `--info` on `--info-soft` 4.56:1 (unchanged), labels on the chart page 5.20:1 light.

## 5. Desktop only via "Full system"
- The one way from the phone to the desktop is the **top-right menu's "Full system"** (↗ + "(full desktop view)" for screen readers): the account menu on app screens; on patient screens the top-right button is the menu, which ends with a "Desktop" group holding only "Full system". It opens the stock O3 home with the phone redirect off for the tab.
- Removed: the menu's Clinic and Full system groups (stock app links), "Open full chart" in This patient and its "Items with ↗" hint, More's "Open full desktop view". Earlier tasks already removed the chart screens' desktop links (TASK-0029/0030).
- Kept, not a desktop link: Bill and checkout's "Take payment" hands over to the billing app (this module never takes payments; billing needs human approval) — see DEFERRED.

## 6. Assistant inside a chart
- Scope line under the status: "Only for <name> while this chart is open." (info tint).
- In a chart the phone keeps only steps for **this** patient: this patient's tools (vitals, note, order draft, visit, queue, appointment…), opening this patient's screens, and drafting a message to a colleague. It **drops** finding/opening another patient (`open_patient`, `search_by_phone`), steps bound to such a lookup (`patientFrom`), steps naming another patient uuid, and app-wide lists (tasks, queue, today, patients). When anything was dropped: "In this chart I only work on <name>. To ask about another patient or a list, leave the chart first." An older card for another patient tapped inside a chart gets the same words. Outside a chart nothing changes.
- Applies to every engine (MedGemma, Claude Code, phone rules). The gateway does not enforce this yet: SEC-0800.

## Components
`BrandLogo` (components/brand-logo), `LocationPicker` + `AddLocationSheet` (components/location-picker), `AddToQueueFor` (queue/add-to-queue-for, wraps `AddToQueueSheet`), `ListRow trailingSide` (kit), `QueueAddIcon`, `openFullSystem` (shell/desktop-links), `lockToPatient`/`chartAllows` (assistant/scope-lock), tokens `--bg-chart`, `--bg-chart-glow`.

## Tests
Jest `src/shell/t28-shell.test.tsx` (24), updated `nav.test.tsx`, `screens.test.tsx`, `settings.test.tsx`. E2E `tests/e2e/specs/t28-shell.spec.ts` (7; writes once at 390×844 light, then undone), `01-auth`, `02-shell-nav`, `clinician-day` sign-in helper; `18-screens` gained 05b-more-location, 05c-add-location, 01b-account-menu, 02b-patients-queue, 11b-chart-assistant.
