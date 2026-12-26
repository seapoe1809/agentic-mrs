# Design tokens: AgenticMRS mobile ("Smoother")

Status: **draft, needs human visual review** (TASK-0010) · Owner: humanizer · Reviewed by: ui-tester and a human
Decision: **ADR 0004**. Smoother is the look (tokens, type, shape, motion); Carbon/O3 stay the component and behaviour layer.
Clinical safety overrides style.

**Source of truth:** `src/frontend/esm-agenticmrs-ui/src/styles/smoother/tokens.css`, vendored from the Smoother design system
(`claude_augmenter/design/systems/smoother/tokens.css`, Dec 2026). It is the **only** file with raw colour values. It holds the
token layer (light + dark) and the reduced-motion rule. Smoother's component classes are not copied as global classes (they
collide with O3 markup); they are rebuilt as:
- SCSS mixins in `src/frontend/esm-agenticmrs-ui/src/styles/_tokens.scss` (our module: `amrs-card`, `amrs-tile`, `amrs-glass`,
  `amrs-bignum`, `amrs-chip`, `amrs-carbon-pills`, `amrs-carbon-bridge` …). No hex anywhere else in the module.
- Carbon selectors in `docker/frontend/agenticmrs-smoother-theme.css` (stock O3 screens: login, home, search, chart, billing).

How it is delivered: `docker/frontend/agenticmrs-startup.sh` links `tokens.css` and the overlay into `index.html` before first
paint, and preloads the two fonts. The module imports `tokens.css` itself only when that link is missing (standalone dev).

Additions to the Smoother source (all derived from source tokens, no new hues): `--danger-soft`, `--warning-soft`,
`--success-soft`, `--info` (= `--moss`), `--info-soft` (alert fills, `patterns/alerts.md`), `--field-edge` (input boundary,
WCAG 1.4.11), `--btn-sheen`, `--btn-hi` (button highlight, so dark mode can soften it), `--amrs-smoother` (marker).
Removed from the source: the Google Fonts `<link>` (fonts are self-hosted), `--roll-*` (roller not built, see §6).

---

## 1. Colour roles

### 1.1 Surfaces and ink

| Role | Token | Light | Dark | Use |
|---|---|---|---|---|
| Page | `--bg` | #f3ece1 cream | #17120e | Behind everything, with a warm `--bg-glow` and faint moss radial glow |
| Chart page | `--bg-chart`, `--bg-chart-glow` | #e6eadb sage / #c9d4b0 | #131c12 deep moss / #34481f | Replaces `--bg`/`--bg-glow` inside a patient chart (TASK-0028); every contrast pair is re-checked on it |
| Card / sheet | `--surface` | #fbf8f2 | #211a15 | Cards (`--r-lg`), tiles (`--r`), bottom-bar buttons |
| Sand well | `--surface-2` | #ebe1d2 | #2c231c | Chips, fields, neutral alerts, balance-due well |
| Pressed / selected | `--surface-3` | #e2d4c1 | #3a2e24 | Selected rows/tabs, skeleton shimmer |
| Primary text | `--ink` | #2a1f17 bark | #f2e9dc | Values, names, body |
| Secondary text | `--ink-2` | #5b4a3c | #d2c3b0 | Meta lines, units in banner |
| Labels / placeholders | `--ink-3` | #6e5c4c | #a89783 | Uppercase labels, units in tiles, placeholders |
| Decorative only | `--ink-4` | #a8998a | #6d5f52 | **Never text** (sheet handle, disabled icons) |
| Wash | `--tint`, `--tint-2` | ink 5% / 9% | cream 5% / 9% | Zebra rows, hover, press |
| Glass | `--glass-bg`, `--glass-bg-strong` | surface 62% / 92% | surface 58% / 92% | Header, patient banner, bottom action bar, tab bar; 18 px blur, falls back to strong when `backdrop-filter` is unsupported. Not inside another glass element: use `--surface` there (BUG-0401) |
| Input edge | `--field-edge` | ink-3 85% | ink-3 85% | 1 px inset ring on fields |

### 1.2 Brand and action

| Role | Token | Light | Dark | Notes |
|---|---|---|---|---|
| Primary action | `--accent` (terracotta) | #b0502c | #e0875c | One per screen, pill, in the glass bottom bar. Label `--on-accent`. |
| Hover / pressed | `--accent-hover`, `--accent-press` | #9c4424 / #8a3b1f | #eb9a72 / #cf7449 | |
| Link, ghost button | `--accent-ink` | #9a4322 | #e8946a | Underlined links (copy guide) |
| Secondary action | `--surface` pill | | | Ink label, soft shadow |
| Tertiary action ("Try again", "Record") | `--moss-soft` pill | | | Ink label |
| Selected chip | `--moss` / `--on-moss` | #5a6b3b | #a3b27a | |
| Destructive | `--danger` fill | | | Never bottom-right, always behind a confirm step |
| Focus ring | `--focus` | #b0502c | #e0875c | 2 px page-colour gap + 3 px ring on every focusable element |

O3 brand (`docker/frontend/agenticmrs-brand.json`): Brand colour #1 `#b0502c` (terracotta), #2 `#6b4a35` (bark), #3 `#9c4424`.
The overlay re-points `--brand-01/02/03` to `--accent`/`--accent-press` so they follow dark mode. Browser/PWA `theme-color` is
the cream `#f3ece1`. Logos (`docker/frontend/agenticmrs-logo*.svg`): terracotta mark, cream plus, Fraunces wordmark as
outlines in bark ink; `-on-dark` variant in cream for dark mode.

### 1.3 Clinical status mapping (colour is never the only signal)

Every status shows **colour + icon + word** (the one alert pattern, `patterns/alerts.md`). Thresholds come from deterministic
config (concept reference ranges from the knowledgebase). The UI only **renders** a backend flag; it never decides one.

| Clinical status | Smoother token pair (ink on soft fill) | Alert level | Icon | Word shown | Example (fictitious) |
|---|---|---|---|---|---|
| **Critical** (outside critical range; allergy present) | `--danger` on `--danger-soft`; tile gets a 1.5 px `--danger` ring | critical | `WarningFilled` | "Critical high" / "Critical low" / "Critical" (bold) | K⁺ 6.9 mmol/L · Critical high |
| **Abnormal** (outside normal, inside critical) | `--warning` on `--warning-soft` | warning | `WarningAltFilled` | "High" / "Low" / "Abnormal" | Glucose 162 mg/dL · High |
| **Normal** | `--success` on `--success-soft` (only where needed) | success | `CheckmarkFilled` | "Normal" / "OK" | No critical results in recent labs |
| **Pending / info** | `--info` (moss) on `--info-soft` | info | `InformationFilled` | "Pending" / "Info" | CBC · Pending |
| **Not recorded / unknown** | `--ink-2` on `--surface-2` | neutral | `CircleDash` | "Not recorded" / "Note" | Allergies not recorded |

Rules:
- Red (`--danger`) is reserved for critical and errors. Terracotta `--accent` is an **action** colour and is never used for
  status; the two are distinct hues (terracotta vs brick red) and status always has an icon + word, so they cannot be confused.
- Critical values get a bold word; critical tiles also get the `--danger` ring, so they show in greyscale.
- `--warning` passes as text on cards (5.8:1 on `--surface`), unlike Carbon's yellow; it is used for words and icons.

### 1.4 Safety card (allergies, critical results, flags)

First section on the summary, under the glass patient banner, never collapsible, never behind a tap. One card, each part
is an alert block: allergies (critical; "not recorded" is neutral with a Record action and must look different from
"none"), critical results (critical list, or success "No critical results in recent labs."), patient flags (warning).

### 1.5 Contrast (verified)

WCAG 2.2 AA: text 4.5:1, UI components and meaningful icons 3:1 (1.4.11). Measured by `npm run contrast`
(`src/frontend/esm-agenticmrs-ui/tools/contrast-check.mjs`), which parses `tokens.css`, resolves `var()`/`color-mix()`/alpha,
composites translucent colours over `--bg`, and fails `npm test` (unit gate) if any pair drops below its minimum. Results
2026-12-03 (all 72 pass):

| Foreground | Background | Use | Min | Light | Dark |
|---|---|---|---|---|---|
| `--ink` | `--bg` | Body text on page | 4.5:1 | 13.69:1 | 15.46:1 |
| `--ink` | `--surface` | Body text on cards | 4.5:1 | 15.16:1 | 14.28:1 |
| `--ink-2` | `--surface` | Secondary text on cards | 4.5:1 | 7.96:1 | 9.95:1 |
| `--ink-2` | `--bg` | Secondary text on page | 4.5:1 | 7.19:1 | 10.78:1 |
| `--ink-3` | `--surface` | Labels, units on cards | 4.5:1 | 6.01:1 | 6.07:1 |
| `--ink-3` | `--bg` | Labels on page | 4.5:1 | 5.43:1 | 6.57:1 |
| `--ink-3` | `--surface-2` | Placeholder in fields | 4.5:1 | 4.92:1 | 5.44:1 |
| `--ink` | `--surface-2` | Text in sand wells, chips, fields | 4.5:1 | 12.42:1 | 12.80:1 |
| `--ink-2` | `--surface-2` | Neutral alert word, chip text | 4.5:1 | 6.52:1 | 8.92:1 |
| `--ink` | `--surface-3` | Selected well text | 4.5:1 | 11.04:1 | 10.94:1 |
| `--ink` | `--glass-bg-strong` | Text on glass bars (strong) | 4.5:1 | 14.89:1 | 14.50:1 |
| `--accent-ink` | `--bg` | Links on page | 4.5:1 | 5.59:1 | 7.86:1 |
| `--accent-ink` | `--surface` | Links / ghost buttons on cards | 4.5:1 | 6.19:1 | 7.26:1 |
| `--on-accent` | `--accent` | Primary button label | 4.5:1 | 4.95:1 | 6.81:1 |
| `--on-accent` | `--accent-hover` | Primary button hover | 4.5:1 | 6.10:1 | 8.21:1 |
| `--on-accent` | `--accent-press` | Primary button pressed | 4.5:1 | 7.31:1 | 5.46:1 |
| `--on-moss` | `--moss` | Moss (selected chip) label | 4.5:1 | 5.54:1 | 8.18:1 |
| `--ink` | `--moss-soft` | Tertiary button label | 4.5:1 | 12.23:1 | 10.62:1 |
| `--danger` | `--danger-soft` | Alert critical: word + badge text | 4.5:1 | 5.38:1 | 5.76:1 |
| `--ink` | `--danger-soft` | Alert critical: body text | 4.5:1 | 12.99:1 | 11.67:1 |
| `--warning` | `--warning-soft` | Alert warning: word + badge text | 4.5:1 | 4.88:1 | 6.93:1 |
| `--ink` | `--warning-soft` | Alert warning: body text | 4.5:1 | 12.83:1 | 11.26:1 |
| `--info` | `--info-soft` | Alert info: word + badge text | 4.5:1 | 4.56:1 | 5.84:1 |
| `--ink` | `--info-soft` | Alert info: body text | 4.5:1 | 12.58:1 | 11.07:1 |
| `--success` | `--success-soft` | Alert success: word + badge text | 4.5:1 | 4.92:1 | 7.15:1 |
| `--ink` | `--success-soft` | Alert success: body text | 4.5:1 | 12.86:1 | 11.22:1 |
| `--danger` | `--surface` | Critical text on cards (inline errors) | 4.5:1 | 6.28:1 | 7.05:1 |
| `--danger` | `--bg` | Critical icon / tile ring on page | 3:1 | 5.67:1 | 7.63:1 |
| `--warning` | `--surface` | Abnormal icon on cards | 3:1 | 5.77:1 | 8.79:1 |
| `--success` | `--surface` | Normal icon on cards | 3:1 | 5.80:1 | 9.09:1 |
| `--focus` | `--bg` | Focus ring on page | 3:1 | 4.44:1 | 6.90:1 |
| `--focus` | `--surface` | Focus ring on cards | 3:1 | 4.92:1 | 6.37:1 |
| `--accent` | `--surface` | Primary button edge on cards | 3:1 | 4.92:1 | 6.37:1 |
| `--field-edge` | `--surface-2` | Input boundary vs field fill | 3:1 | 3.68:1 | 4.34:1 |
| `--field-edge` | `--surface` | Input boundary vs card | 3:1 | 4.28:1 | 4.75:1 |

TASK-0028: the check also runs every pair with `--bg` = `--bg-chart` (patient chart page): 156 pairs pass; `node tools/contrast-check.mjs --chart` prints that table. Labels on the chart page: `--ink-3` 5.20:1 light / 6.17:1 dark.

Notes: the closest calls are `--info` on `--info-soft` (4.56:1 light) and the primary button label (4.95:1 light); do not
lighten `--moss` or darken `--accent-soft`/`--info-soft` without re-running the check. Glass is measured over `--bg`; over the
warm glow it is within 0.2 of these values. `--ink-4` is excluded on purpose (decorative only).

---

## 2. Typography

Fonts are **self-hosted** (SIL OFL 1.1, `src/styles/smoother/fonts/`, licence text and provenance in its README). The app
never requests Google Fonts. Both are Latin subsets; Indic scripts fall back to the system stack (`Noto Sans` first) until
patient-facing Indic text ships.

| Voice | Font | Where |
|---|---|---|
| UI (`--font-sans`) | **Inter** variable (opsz, wght) | Everything, including all stock O3 screens (overlay replaces IBM Plex) |
| Display (`--font-display`) | **Fraunces** variable (opsz, wght 400–700, SOFT; `"SOFT" 100`) | `.bignum` clinical numbers (vitals, balance due), page display titles, the wordmark |

All clinical numbers use `tabular-nums lining-nums`. Sizes are px tokens in `tokens.css`; dynamic type still works because the
O3 shell and Capacitor scale the root (see 2.2).

| Mobile role | Mixin / token | Size / line height | Weight | Use |
|---|---|---|---|---|
| Patient name (banner) | `amrs-title` | 20 / 1.2 | 600 | Glass banner |
| Section heading | `amrs-heading` | 15 / 1.3 | 600 | "Safety alerts", "Latest vitals" |
| Clinical body / values | `amrs-body-clinical` (`--fs-md`) | 15 / 1.4 | 400 (600 for names) | List rows, alert text, money |
| Body | `amrs-body` (`--fs-body`) | 14 / 1.45 | 400 | Non-clinical text |
| Small / meta | `amrs-small` (`--fs-sm`) | 13 / 1.4 | 400 | Banner meta, maths line, units |
| Label | `amrs-label` | 12 / 1.2, uppercase, +0.06em | 600 | Tile labels, alert words, stamps |
| Big number | `amrs-bignum` | 28 (tiles) / 34 (balance) | 500 Fraunces | Vitals, balance due |
| Display | `amrs-display` | 34–40 | 500 Fraunces | Gallery/page display titles only |

Minimum: **clinical values, units, allergies and money never below 13 px**; labels are 12 px uppercase (Smoother uses 11 px; we
raised it). Never truncate names, identifiers, allergy text, medicine names, doses, values, units or money: wrap.

### 2.2 Dynamic type
Unchanged from TASK-0005: support 100–200% OS text size; `@capacitor/text-zoom` on iOS; no `maximum-scale`; at 150%+ pairs
stack and the bottom-bar buttons stack (primary last); no horizontal scroll at 320 px.

---

## 3. Spacing and shape

4 px grid (`--space`). Page gutter `--gutter` 16 px; section gap 14 px; minimum gap between targets 8 px.

| Shape | Token | Use |
|---|---|---|
| 10 px | `--r-xs` | Skeleton bars, table cells |
| 14 px | `--r-sm` | Fields, list rows |
| 20 px | `--r` | Tiles, alerts, menus |
| 25 px | `--r-lg` | Cards, O3 tiles, data tables |
| 32 px | `--r-xl` | Glass banner, bottom action bar, modals/bottom sheets |
| pill | `--r-pill` | Buttons, chips, badges, header, tab bar, search |

No hard divider lines on the page: rows separate with `--tint` zebra and spacing; cards with soft shadows.

## 4. Touch targets

| Rule | Value |
|---|---|
| Minimum interactive size | **48 × 48** (`--touch`, raised from 44 in the 2026-12-05 polish pass; same as Carbon `lg`) |
| Bottom action bar buttons | 52 px pills (`$amrs-btn-lg`) |
| List rows | 48 px (`--row-h`; `--row-h-dense` is also 48 since 2026-12-05) |
| Chips, small buttons, segmented options | 36 / 40 px visual, **48 px hit area** (a `::after` extends it vertically only, so neighbours never overlap; payment-mode chips are read-only) |
| Dismiss (non-critical alerts) | 48 × 48 round |

## 5. Thumb-zone layout rules

Phone held in one hand. On 360 × 800 the bottom ~35% is easy to reach, the middle is OK, and the top ~25% is hard.

```
+---------------------------+  <- hard: title, back, read-only context (patient banner)
|  Top bar  (back · title)  |
|  Patient banner (sticky)  |
|---------------------------|  <- OK: content, scrolls
|  Safety strip             |
|  Content                  |
|                           |
|---------------------------|  <- easy: primary action, tab bar, search
|  Bottom action bar        |  48-64 dp + env(safe-area-inset-bottom)
|  [ Secondary ][ PRIMARY ] |
|  Bottom tab bar (≤4 tabs) |
+---------------------------+
```

1. **The primary action lives in a sticky bottom action bar.** One primary only. Right-hand side, or full width.
2. **Destructive actions** (discard, void, sign out) never go in the bottom-right spot, and always need a confirm step.
3. **Read-only safety context goes at the top** (banner, allergies). It is visible, but nobody needs to tap it.
4. **Back** uses the OS back gesture or button, plus a top-left back icon. We do not rely on the top-left icon alone.
5. **Forms**: the keyboard "Next" key moves field to field. The save button sits in the bottom action bar above the keyboard (`visualViewport` aware).
6. **Bottom sheets** (Carbon `ComposedModal` styled as a sheet on phone) replace centred modals for pickers. Dismiss by swipe down or "Cancel".
7. **Bottom tab bar**: Today · Patients · Tasks · More. **Approved by the owner on 2026-12-03 (TASK-0011)** and on by default inside the AgenticMRS phone shell (ADR 0005, `patterns/mobile-kit.md`). Sub-screens (summary, vitals, checkout) show the bottom action bar instead.
8. Respect the safe areas: `env(safe-area-inset-*)` on top bar and bottom bar.

---


Smoother specifics: the patient banner is a floating **glass** pill under the O3 glass header; the bottom action bar is a
floating glass pill (8 px from the edges + safe area) with a secondary surface pill and the primary terracotta pill. The
bottom tab bar (phone shell, TASK-0011) is the Smoother `.seg` glass segmented bar; the current tab gets the raised surface
pill, which slides between tabs.

---

## 6. Motion

Smoother motion tokens: `--dur-press` 90 ms, `--dur-fast` 150, `--dur` 260, `--dur-slow` 420; `--ease`, `--ease-out`,
`--ease-spring` (gentle overshoot on button release).

- Used: button press scale (0.97) and spring release, colour fades. Nothing on a task path is longer than 420 ms.
- `prefers-reduced-motion: reduce` collapses all durations to ~0 (tokens.css and the overlay) and removes the spring.
- **Alerts and safety info never flash, pulse or animate.**
- **Roller / drum screen transition: not built.** It would need a custom router transition, costs GPU on low-end Android, and
  could delay safety info; skipping it is allowed by ADR 0004. Rolling labels and blur-in toasts are not used either.

## 7. Elevation

| Level | Treatment |
|---|---|
| 0 Page | `--bg` + warm glow |
| 1 Cards, tiles | `--surface`, `--sh-sm` (tiles `--sh-xs`) |
| 2 Glass bars (header, banner, bottom bar) | `--glass-bg-strong` (92 %: 4.5:1 over white and black, BUG-0497) + 18 px blur + `--glass-hi` + `--sh-sm` |
| 3 Sheets, menus, modals, toasts | `--surface`, `--sh` / `--sh-lg`, `--scrim` behind sheets |

## 8. Dark mode

- Dark applies **only while an AgenticMRS screen is open** (the screen sets `data-amrs-auto-theme` on `<html>` and removes it
  on unmount): it follows the OS (`prefers-color-scheme`), or `<html data-theme="dark">`; `data-theme="light"` forces light.
  The glass header goes dark with it.
- **Stock O3 screens always stay light**, even with `data-theme="dark"`. Tested in TASK-0010: O3 compiles some text colours
  in, and on a dark page the patient name and section headings in the chart became unreadable. That is a safety failure, so
  stock dark is off until O3 itself supports a dark theme. User toggle: More → Appearance (System / Light / Dark, `data-theme`, stored in localStorage `agenticmrs.theme`; TASK-0011). It still applies to AgenticMRS screens only.

## 9. Iconography

Carbon icons, 20 px (16 px in badges, 22–24 px in the tab bar). Status icons are fixed per alert level (`patterns/alerts.md`)
and are not reused for anything else.

## 10. Change control

New tokens, aliases or patterns need **human approval** before build. Record each change here.

| Date | Change | Approved by |
|---|---|---|
| — | Initial draft (Carbon g10/g100) | pending |
| 2026-12-03 | Brand colour #00539a recorded (TASK-0002); token file `_tokens.scss` (TASK-0009); tab bar behind a flag | pending |
| 2026-12-03 | **Smoother replaces Carbon visuals** (ADR 0004, owner choice). Vendored tokens, self-hosted Fraunces + Inter, brand terracotta/bark, O3 overlay, dark mode, contrast check (TASK-0010) | owner chose the direction 2026-12-03; visual result pending review |
| 2026-12-03 | One alert pattern for all alerts (`patterns/alerts.md`), owner request | pending review |

## 9. Hero "glow" card tokens (TASK-0011)
The Smoother `.card-glow` hero is dark ember in **both** themes. Its fixed colours are tokens in `tokens.css` (`--glow-1..4`
gradient, `--glow-ember`, `--glow-ink`, `--glow-ink-2`, `--glow-bar`, `--glow-bar-now`), values from the Smoother source, and
are contrast-checked by `npm run contrast`: `--glow-ink` on `--glow-2` 14.74:1, `--glow-ink-2` 9.27:1 (labels, meta),
`--glow-bar-now` 8.22:1 (3:1 UI). The badge on the hero is neutral (no good/bad colour: more patients is not "good").

## Phone on its side, sheets and messages (BUG-0514 to 0517, 0532, 0533)
- Height up to 480 px: the tab bar and the action dock share one row (from 700 px wide); a note stands beside the buttons
  (from 640 px wide); a sheet uses the whole height.
- A message never covers a text field of the open sheet.
- Only a round button with an icon shrinks on scrolling.
- Dark theme: the chosen part of a segmented control is `--seg-on` with the edge `--seg-on-edge` (3:1 or more against the track).
