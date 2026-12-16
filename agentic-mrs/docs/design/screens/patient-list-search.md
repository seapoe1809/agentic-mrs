# Screen spec: Patient list and search

Status: **draft** · Owner: humanizer · Build: feature agent (patient management) · Test: ui-tester (`test-plan.md` §2)

## Purpose
Get to the **right** patient fast. Most lookups are for someone already in today's work (queue, appointment, active visit),
so that list comes first. Search covers everyone else. Every row shows **two identifiers** (name + DOB/age + ID), so the user never opens the wrong chart.

## Personas
Nurse (triage, vitals), doctor (consults), front desk (check-in, checkout), biller (checkout queue). The default list differs by persona (see below).

## Extends
- `@openmrs/esm-patient-search-app`: search logic, results, recently viewed.
- `@openmrs/esm-service-queues-app`, `@openmrs/esm-appointments-app`, `@openmrs/esm-active-visits-app`: data sources for "Today".
- `@openmrs/esm-home-app`: home dashboard slot (phone layout becomes this screen).
- Camera scan (barcode/QR on ID card or label from `esm-patient-label-printing-app`): Capacitor camera, mobile agent.

## Layout (360 × 800)

```
Top bar:     Today · OPD Block A          [location switch]
Offline banner (when offline)
Segment:     [ My queue | Appointments | All active ]   (ContentSwitcher, 48 dp)
List:        patient rows (64-88 dp)
...
Bottom:      [ (search) Search name, ID or phone ] [scan]   <- thumb zone, docked above tab bar
Tab bar:     Today · Patients · Tasks · More
```

The search field is **docked at the bottom** (thumb zone). On focus it moves to the top and the keyboard opens. Results replace the list.
(Bottom-docked search is a new pattern for O3, so it **needs human approval**. The fallback is the standard top search field.)

## Data shown per row (priority order)
1. **Full name** (`$body-02`, semibold), never truncated. It wraps to 2 lines.
2. **Sex · age · DOB**: "F · 35 y · 14 Feb 1991".
3. **Patient ID** (primary identifier from config): "TEST-000123".
4. **Status for today**: queue status + wait time ("Waiting · 25 min" / "With doctor" / "Ready for checkout"), or appointment time.
5. **Safety indicators**, as **icon + short word**: "Allergies" (`ErrorFilled`, red), "Critical result" (`WarningFilled`), and patient flag. The icon alone is never used. The full detail is on the summary. The list only signals that there is something to see.
6. Priority/triage level if the queue uses it ("Emergency" tag), from the queue's priority config.

Not shown in the list: phone, address, national ID (privacy, and not needed to identify). Phone search matches show the masked phone (`•••• 4321`) as the reason for the match.

### Default segment by persona
| Persona | Default |
|---|---|
| Nurse | My queue (triage/vitals queue for the current location) |
| Doctor | My queue (consult queue assigned to me) |
| Front desk / biller | Appointments (check-in), switching to "Ready for checkout" queue |
Persona-to-queue mapping is configuration (queue service + location). Roles come from the Persona agent's matrix (handoff).

## Search behaviour
- Searches name, patient ID and phone (the whole number, owner 2026-12-06). Matching starts at 2 characters for ID/phone and 3 for name, with 300 ms debounce.
- Results show **as you type**, with no Search button. Results list the same row as above, with the match highlighted (bold, not colour only).
- Fuzzy/phonetic matching (Indian name spellings vary) is a backend capability of `esm-patient-search-app`/REST. This spec does not change it (handoff if needed).
- Recently viewed (last 5 on this device, per user) appears when the field is focused and empty.
- **Scan**: icon button (48 dp, `aria-label="Scan ID card"`). The scan result shows one matched row with a "Open chart" action, never opening the chart automatically (two-identifier confirmation) [J].

## Actions
| Action | Control | Result |
|---|---|---|
| Open patient | Tap whole row (`ClickableTile`-style row, min 64 dp) | Patient summary |
| Switch segment | `ContentSwitcher size="lg"` | Filter list |
| Search | Docked `Search size="lg"` | Results |
| Scan ID | `IconButton size="lg"` | Camera → match |
| Register new patient | In empty search results only (if permitted) | `esm-patient-registration-app` |
| Pull to refresh | Gesture | Reload today's list (the list also auto-refreshes every 60 s while visible) |

## Tap budget (J2)
| Step | Budget | Justification |
|---|---|---|
| Patient in today's list | 1 | — |
| Search | 2 + typing | — |
| Scan | 2 + camera | +1 [J] confirm match (wrong-patient safety) |

## States
| State | What shows | Copy |
|---|---|---|
| Loading | 5 skeleton rows (`SkeletonText` ×3 per row) | — (after 3 s: "Still loading…") |
| Empty: no patients today | `EmptyState` | "No patients in your queue right now." + button "Search all patients" |
| Empty: no search match | Message + actions | "No patient matches ‘{query}’. Check the spelling, or search by ID or phone." + "Register new patient" (if permitted) |
| Too many matches (> 50) | First 50 + notice | "Showing 50 of 212. Add more letters, the ID or a phone number to narrow it down." |
| Error | `InlineNotification kind="error"` above the list, keeps the last list if cached | "Couldn't load today's queue. Pull down to try again." |
| Offline | Offline banner, list from cache (O3 offline patients), search limited to patients saved on this phone | "Offline · showing patients saved on this phone at 09:42." Search empty: "Not found on this phone. Search all patients when you're back online." |
| Permission denied (no patient search privilege) | Full message, no search field | "You don't have access to patient search. Ask your clinic admin if you need it." |
| Partial permission (sees queue, not all patients) | Search limited and labelled | "Search shows patients in your queue only." |

## Accessibility
- Each row is one button with an accessible name in this order: "Asha Example, female, 35 years, ID TEST-000123, waiting 25 minutes, has allergies".
- Result count announced politely: "8 patients found".
- 200% text: rows grow in height. Status goes on its own line. Nothing is truncated.

## Components
Carbon: `Search` (size lg), `ContentSwitcher`, `IconButton`, `Tag`, `SkeletonText`, `InlineNotification`, `Button`.
O3: `esm-patient-search-app` (search + recents), `esm-service-queues-app` (queue entries), `esm-appointments-app`, `esm-home-app` (home slot), `EmptyState` from `esm-patient-common-lib`, `useConnectivity`.
New shared mobile components (humanizer, `src/frontend/esm-agenticmrs-ui/`): `PatientRow` (two-identifier row with safety indicators), `BottomSearchDock`.

## Implementation notes (TASK-0011, 2026-12-03)
Built at `agenticmrs/patients`: bottom-docked glass search (16 px field, results as you type after 300 ms, 3 letters / 2
characters with a digit), "Recent" (this session, in memory only, SEC-0082), "With a visit today" list, two identifiers per row,
"Showing the first 50…" notice, no-match with "Register new patient" (O3 registration), polite result count. Scan button shows
"ID scan isn't available yet." (camera scan needs the mobile agent). Not built: segments (My queue / Appointments), safety
indicators per row (needs a per-patient allergy/critical lookup or a backend summary field), phone-number search.

## TASK-0015 implementation notes
Built: segment **Visits today / Appointments** (default config `patientsDefaultList`, or `?list=appointments`; spec
`appointments.md`), location chips (W-05), "Showing the first N of M" on a capped visits list (W-02), and **safety
indicators per row** (W-16): one batched FHIR AllergyIntolerance search per screen (`patient=<uuid>,<uuid>,…`, 50 per
request) + today's critical-result set; badges "Allergies" / "Severe allergy" / "Critical result", or "Allergies not
checked" when the lookup failed (absence never means "none"). Patient flags per row are not shown (no batch endpoint).
Phone-number search is config (setup, W-11). Still not built: "My queue" segment (use the Queue screen), scan.

## BUG-0079 (2026-12-15): results anchored low
While searching, results (and "Register new patient" when nothing matches) sit at the bottom, right above the docked
search field (`.searchAnchor`, `../patterns/thumb-zone.md`). Reading order is unchanged.
