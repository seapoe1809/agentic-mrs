# ADR 0008: 48 px minimum touch target on the phone

Date: 2026-12-05 · Status: accepted (owner "approve all", 2026-12-06)

## Context
ADR 0004 and `docs/design/tokens.md` set a 44 px minimum (WCAG 2.5.8 / iOS). The owner's polish brief asks for 48 px, the Carbon `lg` / Material size. The 2026-12-05 audit (`tests/e2e/specs/18-screens.spec.ts`) found 44 px header buttons, 36 px chips and small buttons, and 40 px segmented options on almost every screen.

## Decision
- `--touch` and `--row-h-dense` are 48 px. Every md/lg button, icon button, menu item and inline link is at least 48 px.
- Compact controls keep their Smoother visual size (chips and small buttons 36 px, segmented options 40 px). Each gets a 48 px hit area from an absolutely positioned `::after`. The hit area extends vertically only, so neighbouring controls never overlap.
- `18-screens.spec.ts` checks every phone screen for 48 px hit areas, no sideways page scroll, and axe colour contrast. It runs in the full e2e suite.

## Consequences
- Header and bar buttons are 4 px taller. Content pages were checked at 360 and 390 px, light and dark.
- This narrows ADR 0004's "44 px minimum targets are kept" to 48 px. ADR 0004 is not edited.
