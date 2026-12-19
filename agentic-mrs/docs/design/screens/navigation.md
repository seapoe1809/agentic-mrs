# Screen spec: navigation (top-left menu, app bar, patient bar)

Status: **draft, needs ui-tester + human review** (TASK-0013) · Owner: humanizer · Kit: `../patterns/mobile-kit.md`

## Purpose
The owner asked for "a menu top left with all options and views" and a bottom bar that is "different and specific to performing patient related tasks" on patient screens. Clinicians must reach any app or patient task in one or two taps, one-handed.

## Persona
Nurse or clinician on a phone, moving between patients during a shift. Secondary: a manager who needs a stock O3 app (reports, admin).

## App bar (glass, top)

| Context | Left | Centre | Right |
|---|---|---|---|
| App screens (Today, Patients, Tasks, More) | **Menu** (opens drawer) | crumb + title | Account avatar (dark mode, settings) |
| Patient screens (`/patient/:uuid/*`) | **Back** | patient name + screen | **Menu** (in the avatar slot) |

Back named for a parent ("Back to summary", "Back to messages", BUG-0083): when the parent is the previous history
entry it is one step back (no new entry), so the next system Back goes where it went before; opened from somewhere
else it opens the parent on top; on a cold start it replaces. Same result as the bottom "Back to summary" / "Done".
Screens with unsaved work pass their own `onBack` (Discard sheet) instead.

**System Back on a cold start (TASK-0051).** Opened straight onto a chart screen or a sheet (a link, a notification, a
cold start), Back goes **up**, never out of the app: sheet -> summary -> patient list; form -> its list -> summary ->
patient list; other chart screens -> summary -> patient list. Android's rule for deep links ("simulate manual
navigation", Android Developers, Principles of navigation): the parent entries are built under the opened screen once
per page load (`seedColdStartBackStack`, `hooks/useLeaveGuard.ts`). The leave guard still asks before typed work is lost.
Closing a link-opened sheet steps back when the plain summary is under it, so the next Back leaves the summary. A root
screen opened first (Today, Patients) has nothing under it: Back leaves, as on any Android root screen.
Native app: the Capacitor `backButton` bridge (`shell/native-back.ts`) closes an open sheet or menu first (Escape =
"Keep editing" on a Discard sheet), then steps back, and only sends the app to the background on a root screen.
Web limit: the browser's own Back may skip the built entries until the page has been touched once (Chromium
history-manipulation intervention); the native bridge is not affected.

**System Back closes the sheet on top (TASK-0051 part 2).** A sheet or the menu opened by a tap (Add allergy, Start
visit, Send to…, Discard?) changes no URL; while it is open, system Back closes it (runs its `onClose`, like its X,
Escape or the native bridge) and the screen under it stays. Top-most first: Back on a "Discard …?" prompt = Keep
editing. A sheet holding typed text asks in its `onClose` (discharge summary course: "Discard the hospital course?").
Sheets opened by the URL (`summary?open=…`) are `routed`: Back drops the query, which closes them; the discharge summary
adds a leave guard so a typed course still asks. Built as `registerBackClose` (`hooks/useLeaveGuard.ts`): single-spa
`before-routing-event` + `cancelNavigation`, then the history is put back (the BUG-0068 way).
Sheets inside sheets (BUG-0100/0101): the inner sheet is always the top one (stacking order is taken when a sheet
renders open, parent before child, so a nested pair opening in the same commit still ranks right), Escape closes only the
sheet that holds focus (never the sheet it was opened from), and a sheet's `onClose` runs only once the browser is back on
the screen's entry, so an `onClose` that steps back (the summary's `?open=` sheets) never fights the undo. Admit
(`?open=admit`) is `routed` like the other `?open=` sheets.

Decision: on patient screens Back stays on the left, where "up" is expected, and the menu takes the avatar's place. Two buttons on the left would squeeze the patient name. The account items are also in the menu and on More. All buttons are 44 × 44 px.

## Top-left menu (glass drawer)
Kit `Drawer`. It slides in from the left. Swipe left, Escape, the scrim or ✕ closes it. Focus moves into the drawer and back out when it closes, and the page behind is inert. Under reduced motion, the duration tokens collapse so it opens instantly.

Order, top to bottom:
1. **Who / where:** user name and session location.
2. **This patient** (patient screens only): Allergies, Medicines, Results, Visits, Open full chart. These are links to the stock O3 chart dashboards (`chartDashboards` config) and are marked with the external icon "(full desktop view)". This is the patient "More" entry. A sixth bottom-bar slot would not fit 360 px with readable labels.
3. **This app:** Today, Patients, Tasks, Assistant, More, and Design gallery when `navigation.showDesignGallery` is set (dev only).
4. **Recent patients:** in-memory list of up to 5 (SEC-0082).
5. **Clinic:** stock O3 apps. Hint: "Full O3 apps. Best on a tablet or computer."
6. **Full system:** Home (desktop), Reports, System administration, Implementer tools.
7. **Sign out**, pinned at the bottom, with a confirmation sheet.

(Superseded by TASK-0028 below; the code and config key were removed in TASK-0068.) Where the links came from: `navigation.desktopLinks` (config). An entry is hidden when its `module` is not in the running `routes.registry.json`. Home dashboards from `homepage-dashboard-slot` that the config doesn't list are added automatically. Every desktop link sets the "full desktop view" flag (`agenticmrs.desktopView`, per tab) so the phone redirect doesn't bounce it. Implementer tools also sets the O3 "open implementer tools" flag; the panel still checks its own privilege.

## Bottom bars (glass segmented)

| Context | Items |
|---|---|
| App | Today · Patients · Queue · **Assistant** · Tasks · More (Queue with button `queue.callIn`, BUG-0079; `../patterns/thumb-zone.md`) |
| Patient (every `/patient/:uuid/*` screen without a form bar) | Summary · Vitals · Results · **Assistant** · Orders · Notes (TASK-0022) |

- The Assistant is the centre item: a terracotta pill over its label. It is a `button` with `aria-haspopup="dialog"` and opens the assistant sheet. Every other item is a link with `aria-current="page"`.
- Form screens (Vitals, New note, Checkout) replace the bar with their Cancel / Save action bar, as before.
- The summary's old Checkout / Record vitals action bar is gone. "Record vitals" stays inside the Vitals section. Safety information stays first.
- At ≤ 380 px, labels drop to 11.5 px and stay on one line.
- Six items (patient bar): the bar gets the compact variant. At 360 px each item is 54 px wide (≥ 44 px target, 52 px tall),
  labels 11 px on one line ("Summary" is the longest), icons 20 px, assistant pill 40 px wide. Above 380 px: 12 px labels,
  44 px pill.

## Tap counts
| Journey | Taps |
|---|---|
| Any patient task from the summary (Vitals, Results, Orders, Notes) | 1 |
| Bill / checkout | 2 (Menu → Bill and checkout) |
| Allergies, Results or Visits in the full chart | 2 (Menu → item) |
| Any stock O3 app | 2 (Menu → item) |
| Recent patient | 2 |

## States
- Registry not loaded: the full configured list is shown.
- Offline: links still show; desktop pages need a connection, and O3 handles that.

## Copy
Section labels are uppercase (kit label). "Opens the full chart (desktop layout)." "Full O3 apps. Best on a tablet or computer."

## Components
`Drawer` (kit/overlays), `AppBar` + `TabBar` (shell/app-shell), `NavDrawer` (shell/nav-drawer), `buildDesktopLinks` (shell/desktop-links), `SignOutSheet`.

## Known gaps (for review)
- A deceased patient still gets Vitals / Notes / Bill in the patient bar (the old summary action bar was hidden). Clinical decision needed.
- Once the user has gone to the desktop view, there is no phone-app link back except the chart's "Open mobile summary".

## TASK-0015 changes
- **This patient** now starts with in-app screens: Appointments, Orders, Results (no ↗). Allergies, Medicines, Visits and
  Open full chart stay full-chart links (↗). Group hint: "Items with ↗ open the full chart (desktop layout)." The full-chart
  Results link was replaced by the in-app Results screen (which links to the chart's results and trends).
- **This app** adds **Queue** (`queue.md`), with a new queue icon.

## TASK-0022 changes (owner, 2026-12-04)
- Patient bar: **Summary · Vitals · Results · [Assistant] · Orders · Notes**. Results and Orders are one tap from any patient
  screen; the Assistant stays in the centre (3rd of 6 slots, after Results).
- **Bill moved to the menu**: "This patient" now lists Appointments, **Bill and checkout**, Message about this patient, then the
  full-chart links (Allergies, Medicines, Visits, Open full chart). The in-app Orders and Results entries were removed from the
  menu (they are in the bar). Bill and checkout = 2 taps; billing is not a clinician's every-visit step.
- Compact bar variant (`segCompact`) when the bar has more than 5 items; see the bullet under Bottom bars.

## TASK-0028 changes (owner, 2026-12-06: phone first)
- **No desktop links in the menu.** The Clinic and Full system groups, "Open full chart" and the "Items with ↗" hint are gone.
  The one way to the desktop is the **top-right menu's "Full system"**: the account menu on app screens; on patient screens
  (where the top-right button is this menu) a last group "Desktop" with only "Full system". `navigation.desktopLinks` was
  removed from the config schema (TASK-0068; nothing read it since TASK-0028).
- **BUG-0044 (limited mode, session without a person):** the stock desktop sends such a session to its sign-in page, so
  the account menu shows a plain line instead of "Full system": "Full system needs a staff profile on your account.
  Ask your clinic admin." (kit `MenuNote`, not focusable, `role="note"`).
- **This patient** gains **Add to queue** (button `queue.add`), the same sheet as the summary. See `phone-shell-t28.md`.

## TASK-0070 changes (cycle 4: cosign)
- **This app** adds **Awaiting cosign** (`/cosign`, sub "{n} waiting for you") after Assistant, for a cosigner only
  (`order.cosign` + `nav.cosignInbox` switches, "AgenticMRS: Cosign Orders", and the pending-order module answering; hidden
  on a 404). The sender (nurse) has no menu item: "Sent for cosign" is on Tasks (1 tap from the tab bar). See `cosign.md`.
- New routes, no tab: `/cosign` (inbox) and `/cosign/:pendingUuid` (one request); back goes to the list or Tasks.
