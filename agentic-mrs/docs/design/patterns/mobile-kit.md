# Pattern: mobile app kit (Smoother → AgenticMRS React components)

Status: **draft, needs human visual review** (TASK-0011) · Owner: humanizer · Review: ui-tester + a human
Look: Smoother (ADR 0004). Shell decision: ADR 0005. Tokens: `../tokens.md`. Alerts: `alerts.md`.
Reference: `claude_augmenter/design/systems/smoother/preview.html` (screens Today / Beds / Harvest / Kit, sheet, menu).
Code: `src/frontend/esm-agenticmrs-ui/src/kit/` (components, `kit.scss`) and `src/shell/` (app shell).
Live gallery (synthetic fixtures, no backend): `${openmrsSpaBase}agenticmrs/design/<name>` — `kit`, `today`, `today-loading`,
`today-empty`, `today-error`, `patients`, `patients-search`, `tasks`, `tasks-empty`, `more`, `login`, `login-error`,
`login-location`, `vitals`, `vitals-novisit`, plus `design/alerts`. TASK-0013: `drawer`, `drawer-patient`, `app-bar`,
`patient-bar`, `assistant`, `assistant-open-patient`, `assistant-pick`, `assistant-vitals`, `assistant-note`, `assistant-off`,
`assistant-error`, `assistant-mock`, `vitals-draft`, `notes`, `notes-loading`, `notes-empty`, `notes-error`, `notes-compose`,
`notes-draft`, `notes-novisit`.

## 1. Inventory

| Smoother pattern (preview.html / tokens.css) | AgenticMRS component | File | Notes |
|---|---|---|---|
| `.device` app frame, `.screen` padding/gap 14 | `AppShell` | `shell/app-shell.component.tsx` | Content scrolls the page; bars are fixed. 560 px centred column on tablet/desktop |
| `.appbar.glass` (label + title + avatar `.me`) | `AppBar` (inside `AppShell`) | same | Crumb = location / context; back chevron on patient screens |
| `.menu.glass` + `.menu-item` + `.switch` | `GlassMenu`, `MenuItem`, `SwitchRow` | `kit/overlays.component.tsx`, `kit/collections.component.tsx` | Avatar menu: Dark mode switch, Settings and account. **Solid `--surface`, not glass** (BUG-0401): it opens inside the glass app bar, and a blur nested in a glass element does not reach the page. Never put `.glassStrong` / `amrs-glass` text panels inside another glass element; sheets, the drawer and toasts are outside one, so they stay glass |
| `.tabbar` > `.seg.glass` + `.seg-ind` + `.seg-btn` | `TabBar` | `shell/app-shell.component.tsx` | App: Today · Patients · Queue · **Ask** · Tasks · More (Queue with `queue.callIn`, BUG-0079); patient routes: Summary · Vitals · Results · **Ask** · Orders · Notes (TASK-0022). Links with `aria-current="page"`; Ask = terracotta pill button named "Ask the assistant"; indicator slides (spring, off with reduced motion). BUG-0097: labels are short single words, always visible at default text size (M3 navigation bar / HIG tab bars); six-item bars on <= 430 px: 8 px insets, 4 px track padding, 11 px labels, selected = pill (no bold): 56 px slots at 360. Icons only (names kept) only when a label no longer fits (enlarged text) |
| `.menu.glass` on a `.sheet` frame (new) | `Drawer` + `NavDrawer` | `kit/overlays.component.tsx`, `shell/nav-drawer.component.tsx` | Top-left menu: left glass drawer, swipe-left/Escape/scrim close, inert page, focus in/out (`../screens/navigation.md`) |
| `.sheet` full height (new) | `Sheet full` | `kit/overlays.component.tsx` | Scrolling body + docked footer; used by the Assistant (`../screens/assistant.md`) |
| `.fab` (`.btn-primary.btn-lg`) | `AppShell fab=` + `Button variant="primary" size="lg"` | | One per screen: Today "Find patient" |
| — (new) bottom dock | `AppShell dock=` | | Glass dock above the tab bar for the Patients search field (16 px, no iOS zoom) and, with `ActionDock`, the summary's visit actions (BUG-0079, `thumb-zone.md`) |
| bottom action bar (sub-screens) | `BottomActionBar` | `components/bottom-action-bar.component.tsx` | Replaces the tab bar on summary / vitals / checkout; primary last and widest |
| `.card` | `Card` | `kit/primitives.component.tsx` | |
| `.card-glow` hero + `.bignum` + `.cols` + `.days` | `GlowCard` + `ColumnBars` | `kit/primitives…`, `kit/charts…` | Dark ember in both themes; colours are `--glow-*` tokens (contrast-checked) |
| `.tile` + `.bignum` + `.delta` / `.small` | `Tile`, `Delta` | `kit/primitives…` | `critical` adds the danger ring; caller always adds `AlertBadge` (icon + word) |
| `.spark` | `Sparkline` (+ `sparkPath`) | `kit/charts…` | Decorative (`aria-hidden`); the number is always text |
| `.bar` | `ProgressBar` | `kit/charts…` | |
| `.chip-scroller` + `.chip` + `.dot` | `ChipFilter` | `kit/collections…` | Single-select, `aria-pressed`, 44 px hit area |
| `.section-head` (sticky glass band) | `SectionHead`, `Section` | `kit/collections…`, `components/section.component.tsx` | `h2` per section for screen-reader jumps |
| `.list` + `.list-row` + `.avatar` + `.meta` + `.end` | `List`, `ListRow`, `Avatar`, `PatientRow` | `kit/collections…`, `screens/patient-row.component.tsx` | Whole row is one button; names wrap, never truncate; right-aligned time + status |
| `.field-wrap` + `.field` + `.hint.error` | `Field` | `kit/collections…` | 48 px, 16 px text, unit inside right, error wired to `aria-describedby` |
| `.sheet.glass` + `.scrim` + `.sheet-handle` | `Sheet` | `kit/overlays…` | Drag the head down to close, Escape, focus in/out, page behind `inert` |
| `.toast.glass` | `showToast()` + `ToastHost` | `kit/overlays…` | Confirmations only (icon + level colour + text, polite live region). Errors stay on screen as `Alert` |
| `.btn` primary / secondary / moss / ghost / glass | `Button` | `kit/primitives…` | `danger` added for destructive confirms (never bottom-right of a screen) |
| segmented control (Kit "Chips & input") | `Segmented` | `kit/collections…` | Theme: System / Light / Dark |
| skeleton (Smoother has none) | `Skeleton`, `SkeletonList`, `SkeletonTiles`, `SectionSkeleton` | `kit/collections…`, `components/section…` | Same geometry as the loaded rows, no layout jump |
| alerts (not in Smoother) | `Alert`, `AlertBadge` | `components/alert.component.tsx` | The one alert pattern (`alerts.md`): every state (loading-slow, empty, error, offline, permission) |
| `.roller` drum transition | not built | | Decorative; a short rise-in on screen change instead (reduced motion respected) |
| `.dtable` | not used yet | | Phone screens use lists; tables stay in the desktop view |

## 2. Rules
- Screens use kit components and tokens only. No hex, no ad-hoc colours, no Carbon look inside the shell.
- Every status = colour + icon + word (`AlertBadge`). Critical tiles add the ring.
- Type voices: Fraunces for big numbers, money and display titles; Inter for everything else. Clinical text 15 px.
- One primary action per screen, in the thumb zone (FAB, bottom action bar, or bottom of a sheet).
- Touch targets ≥ 44 px (chips and small buttons extend their hit area).
- Units on screen come from the concept, mapped to friendly labels by config `unitLabels` (`DEG C` → `°C`). Thresholds come
  from the backend's patient-specific concept reference ranges; the kit never holds a clinical number.
- Stock O3 chrome is hidden on phones while the shell is mounted (`html[data-amrs-shell]`): O3 top nav, help and
  implementer-tools buttons. Dark theme applies only while the shell is mounted (stock O3 stays light, tokens.md §6).
- 200 % text never makes a screen wider than the phone (WCAG 1.4.4 / 1.4.10, BUG-0086). Form grids use
  `grid-template-columns: minmax(0, 1fr)` (pairs: `minmax(0, 1fr) minmax(0, 1fr)`), fieldsets get `min-width: 0`, a
  native `<select>` gets `width: 100%; min-width: 0; max-width: 100%` (its closed text ends in "…"; the open list is the
  phone's own), chip rows `flex-wrap: wrap` and chip text `overflow-wrap: anywhere`. Rows of buttons stack with a
  container query in `em` (the row's own text size), not only a `rem` media query.
  `Segmented` (BUG-0088) is a wrapping flex row of equal segments: each option `flex: 1 1 0`, `min-width: auto` (its
  longest word) capped by `max-width: 100%`, so it wraps instead of overflowing; inside a `.segBox` size container a
  rule per `data-need` (em of option text, `segNeedEm`) puts 2 options per row when one row does not fit. Keys follow the
  WAI-ARIA radio group (one tab stop, arrows / Home / End choose).
  Never let a button break a word (BUG-0089): `overflow-wrap: anywhere` goes on the text span only, never on a row that
  holds a button; kit `.btn` resets it to `break-word`; "name + Change" rows wrap (`flex-wrap: wrap`, name
  `flex: 1 1 12em; min-width: 0`, button `flex: none; white-space: nowrap`). Pills that must wrap (dock, chips) keep
  `min-width: auto` + `max-width: 100%` + `overflow-wrap: break-word`, not `min-width: 0` / `anywhere`.

## 3. Screens built on the kit (TASK-0011)

| # | Screen | Route (`${openmrsSpaBase}agenticmrs/…`) | Data (read) | Writes |
|---|---|---|---|---|
| 0 | Shell + kit | all | session (user, location) | — |
| 1 | Sign in | `login` | O3 session login, FHIR login locations | session location (O3 framework call) |
| 2 | Today | `today` | REST visits today, visit counts per day (`totalCount`), queue entries, pending bills, FHIR lab Observations today | — |
| 3 | Patients | `patients` | REST patient search, visits today, recent (memory only) | — |
| 4 | Patient summary | `patient/:uuid/summary` | FHIR allergies, labs, meds, vitals, conditions; REST flags, active visit | — |
| 5 | Vitals | `patient/:uuid/vitals` | REST concept reference ranges (patient-specific), active visit, last vitals | **one Vitals encounter, only on the Save tap** |
| 6 | Checkout | `patient/:uuid/checkout` | REST bill, billable services, payment modes; knowledgebase rates | — (hand-off to esm-billing) |
| 7 | More | `more` | session, login locations | session location; theme (localStorage, UI only) |
| — | Tasks | `tasks` | critical labs today, queue waiting, pending bills | — |
| 8 | Notes | `patient/:uuid/notes`, `…/notes/new` | REST visit-note encounters | **one Visit Note encounter, only on the Save tap** (TASK-0013) |
| 9 | Assistant (sheet) | any screen | ai-gateway `/v1/status`, `/v1/assist`; REST patient search | — (review actions open Vitals / New note prefilled) |

Phones (< 672 px) land on `today` from the O3 home and on `login` from the O3 login (`docker/frontend/agenticmrs-phone-redirect.js`).
"Open full desktop view" (More) turns that off for the browser tab.

## 4. TASK-0015 additions
| Component | File | Notes |
|---|---|---|
| `ChoiceList` | `kit/collections.component.tsx` | Radio rows (48 px, check mark + weight, not colour alone) for pickers in sheets: visit type, queue, service |
| `ListRow` / `PatientRow` `trailing` | same, `screens/patient-row.component.tsx` | A separate 44 px action ("Check in", "Call in", "Done") on its own line under the row text; never nested in the row button, so names/IDs keep full width |
| `ScopeChips` | `components/scope-chips.component.tsx` | "This location / All locations" (W-05) |
| `CriticalCheckIncomplete`, `ListCapNotice`, `useCheckedLine` | `components/paging-notes.component.tsx` | "Checked N…", "Couldn't check all…" (critical), "Showing the first N of M." |
| `StartVisitSheet`, `EndVisitSheet`, `NoActiveVisit` | `components/visit-sheets.component.tsx` | W-08 |
| `SafetyFlagsProvider` | `resources/safety-flags.resource.tsx` | Row safety badges via context (W-16) |
| `QueueIcon` | `shell/icons.component.tsx` | |

New screens: `queue` (app), `patient/:uuid/appointments|orders|results`. Gallery: `appointments-*`, `patient-appointments*`,
`queue*`, `orders*`, `results*`. Data hooks revalidate through the module's own SWR provider (`useSWRConfig().mutate`):
O3's component decorator gives each module its own cache, so the global `mutate` from 'swr' does not reach it.

## 5. TASK-0051 additions
| Component | File | Notes |
|---|---|---|
| `SheetSkeleton` | `kit/overlays.component.tsx` | Stand-in for a sheet whose code or first read is on the way (a link such as `summary?open=visit-summary`). Same `Sheet` frame, title and patient line (an empty line keeps its height), the real sheet's footer buttons **disabled**, a `SkeletonList` body (hidden from screen readers), body `aria-busy`, and a polite `role=status` "Loading visit summary" outside the busy body (filled a moment after mount so it is announced). Close works. |
| `Sheet placeholder` | same | The real sheet that replaces a placeholder appears **in place**: no second slide-in or scrim fade (`.still`), focus goes straight into it, and closing it returns focus to the element that had it before the placeholder. A placeholder closed with no replacement gives focus back itself. Sheets opened later slide in as usual. |
| `SummarySheetSkeleton` | `patient-summary/summary-sheet-skeleton.component.tsx` | The three `?open=` sheets: visit / discharge summary (full sheet, Share + Print) and admit (content sheet, Request admission [+ Admit now]). Drawn by the loading shell while the summary code downloads, then by the summary while the sheet code or the active-visit read is pending. A sheet is `position: fixed`, so nothing on the page (safety strip included) moves. Reduced motion: no shimmer, no slide (duration tokens). |


## 6. TASK-0051 part 2 additions
| Component | File | Notes |
|---|---|---|
| `Sheet routed` / `useBackCloses` | `kit/overlays.component.tsx` | Every open `Sheet` and the `Drawer` take the system Back (gesture, Android back, browser Back): it runs their `onClose` and the screen under them stays. Top-most first. A sheet with typed text asks in its `onClose`. `routed` = the URL opens and closes the sheet (`summary?open=…`): it does not take the Back. Placeholders count as routed. |
| `SheetSkeleton failed` | same | The read the sheet waits for failed: the same frame (title, patient line, disabled footer) shows a `SectionError` with Try again instead of the skeleton; not busy. Used for `?open=visit-summary` / `discharge-summary` when the active visit does not load ("The visit didn't load. Try again."); Try again shows the skeleton until the read answers. |
| Discharge summary course guard | `chart/visit-summary.component.tsx` | Typed course not saved to the chart: X, scrim, drag-down, Escape and system Back ask "Discard the hospital course?" (Keep editing / Discard). The prompt is rendered beside the summary sheet, not inside it (a portal still bubbles Escape to its React parent). |

## 7. TASK-0056 part 2 additions (code on first use)
| Component | File | Notes |
|---|---|---|
| `lazyPart` / `prefetchPartWhenIdle` | `shell/lazy-part.tsx` | Code a screen needs only after a tap (or only for some patients) is fetched on first use. Never throws to an error boundary: a failed download shows the part's own failed frame with Try again; once the code is here it renders at once. Idle prefetch skips Data Saver and offline. |
| `LazySheet` / `LazyOpenSheet` + frames | `patient-summary/summary-parts.tsx` | The summary's dock sheets (Start visit, Finish visit, Add to queue, Send to…) and Book appointment. A tap before the code is here shows a `SheetSkeleton` frame **at once** with the real sheet's title, patient line and footer labels (disabled), so the swap moves nothing; failed = same frame + "This didn't open. Check your connection and try again." + Try again. Dock sheets are prefetched in idle time once the summary's step 3 starts (BUG-0091/0093: a dock tap must not wait on a download); booking and medicine review 3 s later. Placeholders count as routed: system Back during the frame leaves the screen (same as the assistant and drawer frames). |
| Growth frame | same | Children only (decided before the code loads, from birth date and sex). The frame is the section's own loading state (Growth head, Chart button, two skeleton lines); the code is fetched from step 2. Below medicines and vitals, so never above the fold. |
| Med review sheet | `chart/med-review-strip.component.tsx` | The stamp / Review button in the Medicines head stays in the summary (0 taps, words not colour); the sheet loads on the first Review tap (full-sheet frame, Cancel + Save review disabled). |
| Today "Appointments today" | `screens/today.component.tsx` | Fetched with Today's first render (not in the app's first chunk); its frame is the section's loading state; failed = "Appointments didn't load. Try again." with Try again. Not shown at all when the appointments module is missing (404), as before. |

## Double taps on sheets (BUG-0461)

When a sheet or the menu drawer opens or closes, taps are ignored for 450 ms, wherever they land (`src/kit/tap-shield.ts`). So the
second tap of a double tap never reaches the tab bar, a row or the next sheet's button. Keys and screen readers are not affected.
Nothing to do in a screen: every kit `Sheet` and `Drawer` has it. Don't build a sheet outside the kit.

## Colleague search (Messages, BUG-0463)

First page (100) before typing. If there are more: "Only the first {n} colleagues are listed. To find anyone else, type at least 2
letters of a name or an ID." From 2 letters the server searches names and IDs. "No colleague matches." only after the server answered.
Roles are searched on the first page only, and the picker says so. If the first page is everybody, nothing is asked while typing.

## Saves and messages (BUG-0450, 0451)
- Run every save through `useSaveSpot` (a sheet over many rows: `useSheetSave`). Use `spot.leave` for each navigate or close after the save, and `spot.toast` for its messages. A source check in `bug-0449-0451.test.tsx` fails when a screen leaves without it.
- Edits, deletes and "end" writes without a client uuid go through `saveAndSettle` with a `key`.
- Toasts sit low, above the sheet's buttons or the tab bar and dock (`components/toast-place.component.tsx`). No message may cover a patient's name.

**Rules checked in `bug-0475-0496.test.tsx`:**
- A sheet's left button is `LeaveButton`. It is never off while saving.
- Export a sheet through `perOpening`. Give `item` (the record's uuid) when one sheet serves many rows, and the same `item` in `useSaveSpot`.
- A write that ends or removes a record goes through `ending(uuid, write)`; its buttons ask `useEnded(list.readAt)`.
- Say "none" only through `EmptyLine`, `EmptyNote`, `NoneText` or `useNone().say`, and a count that can be 0 through `useNone().count`.

**Sheets while saving (BUG-0475).** Never `onClose={busy ? undefined : ...}`: a sheet closes at any time. Escape also works when the tapped
button has gone off and the focus is back on the page (top sheet only).

**Two-step saves (order template edit, discharge and bed).** The first step is confirmed before the second is sent. The second has a time limit
and is read back. If it is left over: say what is saved and what is not, keep saying it where the record is listed, and offer one tap that does only
the missing step (it looks first). Numbers in the menu and on tiles go through `currentCount(list, n)`: no number from a list that is not current.
