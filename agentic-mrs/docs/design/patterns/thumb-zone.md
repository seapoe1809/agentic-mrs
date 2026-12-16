# Pattern: thumb zone for step-starting actions

Status: **built, awaiting ui-tester** (BUG-0079, TASK-0050 journey) · Owner: humanizer · Review: ui-tester + a human
Look: Smoother (ADR 0004). Targets: ADR 0008 (48 px). Kit: `mobile-kit.md`.

## Rule
The action that **starts** a journey step, and the action that **commits** it, have their centre in the **lower 60 %**
of the viewport (thumb zone). Basis: Hoober, "How Do Users Really Hold Mobile Devices?" (UXmatters 2013: about half of
phone use is one-handed, with the thumb on the lower screen); Clark, *Designing for Touch* (2015: primary actions at the
bottom). TASK-0050 measures it per step (`tapLog[].cy`).

Safety information is **not** moved down. The safety strip (allergies, critical results) stays at the top and is read
with 0 taps. Its action is **repeated** in the thumb zone, not moved.

## The four placements (use the first one that fits)

| Placement | When | Component | Examples |
|---|---|---|---|
| **Sheet footer, docked** | The commit of a sheet or form | `Sheet full` + `footer` (2 buttons in `kitStyles.grid2`, primary last) | Add allergy Save (BUG-0079), lab critical step (BUG-0067), visit summary |
| **Bottom action bar** | Form screens; it replaces the tab bar | `BottomActionBar` | Vitals Save, Note Save, Checkout |
| **Action dock** | Screens that keep the tab bar but have 1 to 3 step-starting actions | `AppShell dock=` + `ActionDock` (`components/action-dock.component.tsx`) | Patient summary: Start visit / Add to queue / Send to… / Finish visit / Checkout / Record allergies; patient Appointments: Book appointment / Check in (BUG-0096) |
| **FAB** | One creation action on a list screen | `AppShell fab=` | Today "Find patient", Results "Add result" |

Navigation destinations that a persona uses all day go on the **tab bar**, not only in the top-left menu (the menu
button sits at about 4 % of the screen height).

## Action dock (patient summary)
- A glass pill above the patient bar (shell `.dock`). One row of 1 to 3 buttons, 48 px high at least, 8 px apart.
  The **primary is last** (right, nearest a right thumb; same order as `BottomActionBar`) and gets the most width.
  The others are `secondary`. At 320 px or 150 % text the buttons stack, primary at the bottom. BUG-0086: the dock is
  a CSS size container and stacks when it is under 19em of its **own** text size, so it stacks however the phone
  enlarges text (browser text size or every font size doubled); the `21rem` media query stays for the browser method.
  A long label wraps inside its pill (`overflow-wrap: anywhere`), never past the edge.
- `role="group"`, name "Visit actions". Only rendered when at least one action applies (never an empty pill); a
  skeleton row while the facts it depends on load (see "Stable actions" below).
- The shell measures the dock (`--amrs-dock-space`), so the last row of the page always scrolls clear of it.
- Which actions (summary; each also behind its persona button id):

| Visit state | Buttons (left to right; last = primary) |
|---|---|
| No visit | [Record allergies] · [Checkout] · [Add to queue] · **Start visit** |
| Visit, not in a queue | [Record allergies] · [Finish visit] · **Add to queue** |
| Visit, in a queue | [Record allergies] · [Finish visit] · **Send to…** |
| Visit open, user has a billing role (BUG-0095) | [Finish visit] · [Add to queue / Send to…] · **Checkout** |
| Deceased | none |

  - "Record allergies" only while allergies are **not recorded** (no allergy and no "No known allergies").
  - "Checkout" only with no active visit and a patient who has history (J5.1: summary → checkout is 1 tap). It stays in
    the menu as "Bill and checkout" as well.
  - BUG-0095: while a visit is open, a user with one of the existing O3 roles in config `billing.dockCheckoutRoles`
    (default `Organizational: Registration Clerk`, the cashier stand-in; O3 has no biller role) gets "Checkout" as the
    **primary** (pay before or during the visit, the India pattern). It needs no history read (an open visit can always
    be billed), so it never delays the row. Button `checkout.takePayment` still applies. Display only.
  - More than 3 apply: the no-visit Checkout is dropped first, then Record allergies (both are reachable elsewhere: menu,
    safety strip). The billing role's open-visit Checkout is never dropped.
- The identity card no longer carries these buttons (it was at 19–28 % of the screen).

### Stable actions: no label changes under the thumb (BUG-0087)
A button that changes its label in the same spot after it was painted turns a tap aimed at one action into another
(seen: "Record allergies" became "Finish visit" ~2 s after paint on a slow line). Rules for the dock (and any thumb-zone
row whose buttons depend on data):
1. **Wait for every fact the row depends on.** The summary dock waits for the patient (deceased), allergies and their
   status, the active visit, the queue entries (when the user may add to / send on a queue) and, for Checkout, the
   history reads. Until then it shows a **skeleton row**: same height as a button row, two grey pills, no buttons,
   `role="status"` "Loading visit actions…" (`ActionDock loading`). An error counts as answered, so a failed read never
   holds the row forever. No skeleton when nothing can apply (deceased, or no visit/queue/allergy buttons for the role).
   **A read that hangs is not an error, so the wait is time-limited (BUG-0091):** after 10 s (`DOCK_MAX_MS`, BUG-0093:
   from when the row's last read started; load those reads first so a slow line never reaches the limit) the row
   shows the buttons whose own facts are known and leaves out any button whose precondition is still unknown (never
   "Start visit" before the visit read, never Checkout before the history reads, nothing while the patient is unknown).
   A button that arrives later is a change of the set (rule 2).
2. **When the set changes later** (a visit started, allergies recorded, sent to a queue, or the first paint after the
   skeleton), taps on the row are **ignored for 500 ms** (`DOCK_SETTLE_MS`) and the new row fades in over the same
   time (opacity only, nothing moves; no fade with reduced motion, the tap guard stays). The set = the action keys in
   order, so a re-render with the same actions does not arm the guard.
3. Nothing above the safety strip may change height after first paint: the identity card holds only what the patient
   read gives (name, sex · age · DOB · ID, deceased). Lines that load later (visit, queue, episodes, inpatient stay,
   problems, guardian) sit in their own card **under** the safety strip. The strip's loading placeholder has the
   geometry of a typical strip (three 44 px rows: allergies, critical results, flags); the "still loading" note goes
   inside its first row, not under it. Everything under the strip stays out of the layout until the strip and the first
   screen above it are final, slot by slot from the top (`useBelowStripSlots`; `screens/patient-summary.md` "BUG-0087
   round 3"); a deep link shows all slots at once, then scrolls.
4. **Once answered, never the skeleton again** (BUG-0090). The row's "answered" state is latched per patient, and the
   reads it depends on keep their last data while SWR has none for a moment (`useLastAnswered`).

Test: `src/bug-0087.test.tsx`, `src/bug-0087b-0090.test.tsx`, `src/bug-0087c-0091-0092.test.tsx` (labels never change between first paint and complete data; guard). Layout shift is
measured by ui-tester (`tests/e2e/specs/ui-tester-verify5.spec.ts`, `stripMoves`).

## Action dock (patient Appointments, BUG-0096)
`[Book appointment] · **Check in**`: Check in = today's first booked ("Scheduled") appointment of this patient, with
`appointment.checkIn`; its aria name says which one ("Check in, Outpatient Department at 10:15"). The card of that
appointment shows no second Check in (other booked rows today keep theirs). No appointment to check in: **Book
appointment** alone (primary). Skeleton row ("Loading appointment actions…") until the appointments read answers, so
Check in never appears where Book was; after a check-in the set changes and the 500 ms tap guard applies. Offline: Check
in disabled. A failed check-in shows an alert at the top ("Check-in didn't save. Check your connection and try again.").
The FAB is gone from this screen (Book moved into the dock). Test: `src/bug-0095-0096.test.tsx`.

## Search results anchored low (Patients)
The search field is docked at the bottom. While searching, the results block is at least one screen tall and pushes its
content to the bottom (`.searchAnchor`), so the best match and "Register new patient" (no match) sit right above the
field. A long list grows upwards and scrolls as usual. DOM and reading order are unchanged (best match first).

## App tab bar
Today · Patients · **Queue** · Assistant · Tasks · More. Queue is shown with persona button `queue.callIn`
(the nurse's and physician's worklist): Queue → Call in = 2 taps (TASK-0050 steps 05, 08), no top-left menu.
It stays in the menu as well.

## Checks (ui-tester)
- Centre y of the step's primary in the lower 60 % at 360x800, 390x844, 430x932, light and dark.
- Every dock / footer button ≥ 48 x 48 px; axe 0 serious/critical with the dock and the full allergy sheet open.
- 200 % text: dock buttons stack, nothing is covered at scroll end.

## Not changed (known, out of scope here)
- The Queue screen's queue chips (Triage / Consultation) are at about 12 %. BUG-0085: a first visit opens on the queue
  for the user's role (config `queue.defaultQueueByRole`: physician → Consultation, nurse → Triage), so the chip is
  only needed to switch queue; after a tap the last-used queue wins.
- The order form's segment and search boxes (BUG-0078 lane).
