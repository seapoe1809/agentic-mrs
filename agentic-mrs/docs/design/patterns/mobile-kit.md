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
| `.menu.glass` + `.menu-item` + `.switch` | `GlassMenu`, `MenuItem`, `SwitchRow` | `kit/overlays.component.tsx`, `kit/collections.component.tsx` | Avatar menu: Dark mode switch, Settings and account |
| `.tabbar` > `.seg.glass` + `.seg-ind` + `.seg-btn` | `TabBar` | `shell/app-shell.component.tsx` | App: Today · Patients · **Assistant** · Tasks · More; patient routes: Summary · Vitals · **Assistant** · Notes · Bill (TASK-0013). Links with `aria-current="page"`; Assistant = terracotta pill button; indicator slides (spring, off with reduced motion) |
| `.menu.glass` on a `.sheet` frame (new) | `Drawer` + `NavDrawer` | `kit/overlays.component.tsx`, `shell/nav-drawer.component.tsx` | Top-left menu: left glass drawer, swipe-left/Escape/scrim close, inert page, focus in/out (`../screens/navigation.md`) |
| `.sheet` full height (new) | `Sheet full` | `kit/overlays.component.tsx` | Scrolling body + docked footer; used by the Assistant (`../screens/assistant.md`) |
| `.fab` (`.btn-primary.btn-lg`) | `AppShell fab=` + `Button variant="primary" size="lg"` | | One per screen: Today "Find patient" |
| — (new) bottom dock | `AppShell dock=` | | Glass dock above the tab bar for the Patients search field (16 px, no iOS zoom) |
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
