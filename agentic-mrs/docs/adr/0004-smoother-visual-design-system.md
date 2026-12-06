# ADR 0004: "Smoother" is the visual design system; Carbon stays as the component layer

Date: 2026-12-03 · Status: accepted (project owner, 2026-12-03: "the ui has to be like this")

## Context
TASK-0005 / TASK-0009 used Carbon g10/g100 visuals with a blue brand (#00539a). The owner chose the "Smoother" design system instead. Its source is outside this repo: `claude_augmenter/design/systems/smoother/tokens.css` + `preview.html`. Smoother is earthy (cream/sand surfaces, terracotta + moss accents), frosted glass bars, pill buttons, large radii and soft shadows, Fraunces (display) + Inter (UI). It is mobile-first and data-dense, with a bottom sheet, segmented glass tab bar and a "roller" screen transition.

## Decision
- Smoother defines the **look** (tokens, type, shape, motion) for AgenticMRS: our own microfrontends and, through a CSS theme overlay, the stock O3 shell and apps.
- Carbon/O3 stay the **component and behaviour layer** (reuse over rewrite, CLAUDE.md rule 2). Carbon components are re-skinned by mapping Carbon tokens (`--cds-*`) and the O3 brand variables to Smoother tokens. They are not replaced by Smoother's HTML components.
- The Smoother token file is vendored into the repo (`src/frontend/esm-agenticmrs-ui/src/styles/smoother/`). The repo copy is the source of truth from then on.
- Fonts are **self-hosted** (Fraunces and Inter, both SIL OFL 1.1). They are not loaded from Google Fonts: no third-party request from a clinical app, and the app must work offline.
- Clinical safety overrides style. Status colour is always paired with an icon and a word. Smoother `--danger` / `--warning` / `--success` map to critical / abnormal / normal. WCAG 2.2 AA contrast and 44 px minimum targets are kept. Decorative motion (roller, rolling labels, blur) honours `prefers-reduced-motion` and never delays safety information.

## Consequences
- `docs/design/tokens.md` is rewritten on Smoother; the blue brand from TASK-0002 is replaced.
- CLAUDE.md says "Carbon design system" under Stack; that still holds for components. Note the visual change there at the next human edit of CLAUDE.md.
- Glass/backdrop-filter costs GPU on low-end Android. Mobile perf budgets (plan: screen < 1 s) decide whether glass falls back to solid surfaces.
- Upstream O3 screens re-skinned by CSS overrides may break on O3 upgrades; the overlay is kept in one file so it is easy to review.
