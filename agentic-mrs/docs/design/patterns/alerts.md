# Pattern: alerts (one design for every alert)

Status: **draft, needs human review** (owner asked for this on 2026-12-03, TASK-0010) · Owner: humanizer · Review: ui-tester + a human
Look: Smoother (ADR 0004). Tokens: `../tokens.md`. Code: `src/frontend/esm-agenticmrs-ui/src/components/alert.component.tsx`
(`Alert`, `AlertBadge`), styles `alert.scss`. Stock O3 screens: section 7 of `docker/frontend/agenticmrs-smoother-theme.css`.
Gallery: `${openmrsSpaBase}agenticmrs/design/alerts` (static sample text, no patient data).

## 1. Levels

Five levels, fixed. A level always has the same fill, ink, icon and word. **Colour is never the only signal**: the icon and the
word carry the meaning in greyscale and for screen readers.

| Level | Soft fill (background) | Ink (icon, word, badge text) | Icon (Carbon) | Word | Used for |
|---|---|---|---|---|---|
| **critical** | `--danger-soft` | `--danger` | `WarningFilled` | "Critical" (bold) | Allergies, critical results, critical vitals/lab flags, high-alert medicines, safety strip failed to load, prices not set up, price mismatch |
| **warning** | `--warning-soft` | `--warning` | `WarningAltFilled` | "Warning" | Abnormal (High / Low / Abnormal) flags, patient flags, a section failed to load, no access to the chart |
| **info** | `--info-soft` | `--info` (= moss) | `InformationFilled` | "Info" | Offline, slow loading, "results since … are not shown", new patient, notes in the bottom bar |
| **success** | `--success-soft` | `--success` | `CheckmarkFilled` | "OK" | No critical results, bill fully paid, saved |
| **neutral** | `--surface-2` | `--ink-2` | `CircleDash` | "Note" | Empty states ("Medicines not recorded."), allergies not recorded, deceased, "Not recorded" |

Every ink/fill pair passes WCAG AA as text (contrast table in `../tokens.md` §1.5; checked by `npm run contrast`).
Body text inside an alert is always `--ink` on the soft fill (11:1 or better).

Clinical mapping: the UI never decides a level from a value. `alertLevelForFlag()` maps the **backend-computed** FHIR
interpretation (via config `criticalInterpretationCodes`) to a level: critical codes → critical, H/L/A → warning, N/none → no badge.

## 2. Two sizes only

### Block alert (`<Alert>`)
```
┌──────────────────────────────────────────────┐  radius --r (20 px), padding 12 / 14 px, soft fill
│ (icon 20)  WORD (12 px, 600, uppercase, ink)  [×]│  × only on non-critical levels with onDismiss
│            Title (15 px, 600, --ink)           │
│            Body / list (15 px, 400, --ink)     │
│            [ Action pill ] [ Action pill ]     │  44 px tall, Carbon Button re-skinned
└──────────────────────────────────────────────┘
```
- Grid: icon column 20 px, gap 10 px. Icon top-aligned with the word.
- Title and body wrap; never truncated (`overflow-wrap: anywhere`).
- `role` is opt-in (`alert` for blocking/safety errors, `status` for offline/loading/paid). Default is none, so one screen never
  has several competing live regions. The safety strip keeps its own single visually hidden `role="alert"` announcement.

### Inline badge (`<AlertBadge>`)
Pill (`--r-pill`), min height 24 px, padding 2 / 9 px, icon 16 px + word, 12 px 600 (critical 700), text in the level ink on the
soft fill. The word is the clinical word ("Critical high", "High", "High-alert", "Deceased"), never a bare colour dot.
Used in vitals tiles, medicine rows and the patient banner.

## 3. Behaviour
- **Safety alerts are never dismissible.** `Alert` ignores `onDismiss` when `level="critical"`. Allergies, critical results and
  patient flags are not dismissible at any level in the safety strip (no `onDismiss` passed).
- Dismiss (non-critical only): 44 × 44 ghost round button, top-right, `aria-label="Dismiss"`.
- No flashing, pulsing or animation on any alert (WCAG 2.3.1, alarm fatigue). They appear and stay.
- Errors say what happened and what to do next (copy guide 3.1); the next action is a pill button inside the alert.

## 4. Where it is used (AgenticMRS screens)

| Place | Level / size |
|---|---|
| Safety strip: allergies list | critical block, title "Allergies (n)", one row per allergen with reactions + severity word |
| Safety strip: allergies not recorded | neutral block + "Record" action |
| Safety strip: critical results | critical block (list) or success block "No critical results in recent labs." |
| Safety strip: patient flags | warning block (list) |
| Safety strip: failed / slow | critical block `role=alert` + "Try again" / info block `role=status` |
| Section failed (medicines, vitals, problems, payment modes) | warning block `role=status` + "Try again" |
| Empty sections | neutral block, with the next action when there is one |
| Offline banner, "results since … not shown", new patient | info block |
| Patient not loaded / no access | warning (403, failed) or info (offline) block `role=alert` + "Back" |
| Vitals tile flags | badge: critical or warning |
| High-alert medicine | critical badge "High-alert" |
| Deceased | neutral badge in the banner |
| Checkout: prices not set up, price mismatch | critical block |
| Checkout: fully paid | success block `role=status` |
| Bottom action bar note (offline / mismatch) | info or critical block above the buttons |

## 5. Stock O3 screens (CSS only)
The overlay re-skins Carbon `InlineNotification`, `ToastNotification` and `ActionableNotification` to the same geometry and
token pairs: kind `error` → critical, `warning`/`warning-alt` → warning, `info`/`info-square` → info, `success` → success.
The Carbon left border is removed, the icon takes the level ink, and the level word is added above the title with
`::before` (CSS-generated text; most screen readers read it, which is acceptable because it repeats the meaning).
Carbon `Tag` becomes a pill; `red` tags (used for flags) get the critical pair and a dot icon; green/blue/gray tags get the
success/info/neutral pairs.

Gaps CSS cannot close: O3 alert copy (titles, wording) is O3's; O3 icons stay Carbon's per-kind icons (same shapes as ours
except `error`, which O3 renders as `ErrorFilled`); dismiss behaviour of O3 notifications is O3's (some are dismissible
even when they report an error).

## 6. Test
`src/components/alert.test.tsx` renders every level in both sizes, checks the fixed word and icon, that critical alerts
never show a dismiss button, and the flag → level mapping. Screenshots: `alerts-gallery-{light,dark}-{360x800,390x844}.png`.
