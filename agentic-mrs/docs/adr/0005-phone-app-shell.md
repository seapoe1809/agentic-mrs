# ADR 0005: Phones get a dedicated AgenticMRS app shell built from the Smoother kit

Date: 2026-12-03 · Status: accepted (project owner, 2026-12-03, TASK-0011: "the phone ui looks very crude and non functional …
for each screen create ui first that is design consistent and then wire the backend"; glass tab bar, FAB and bottom sheets approved)

## Context
ADR 0004 made Smoother the look and kept Carbon/O3 as the component layer, re-skinning stock O3 screens with a CSS overlay.
On a phone that was not enough: the O3 home is a desktop queue table, the chart overflows sideways, and there is no app
navigation. Restyling desktop pages does not make a phone app.

## Decision
- Phones (< 672 px) use an AgenticMRS app shell under `${openmrsSpaBase}agenticmrs/` (Today · Patients · Tasks · More, patient
  summary, vitals, checkout, sign in). Tablets and desktops keep stock O3 unchanged.
- Inside that shell the visual components are the Smoother kit rebuilt as React components (`docs/design/patterns/mobile-kit.md`),
  not re-skinned Carbon. Carbon stays for icons and remains the layer for every stock O3 screen. This narrows ADR 0004 for the
  phone shell only.
- Behaviour and data are still O3: framework session/login/location calls, `usePatient`, REST and FHIR endpoints, the O3 vitals
  encounter conventions, esm-billing for payment. No backend or data-model change.
- A small boot script (`docker/frontend/agenticmrs-phone-redirect.js`) sends phones from the O3 home/login to the shell, because O3
  loads module code lazily and cannot do it from a module's startup. "Open full desktop view" opts out per browser tab.

## Consequences
- Two UIs to keep consistent on wide screens vs phones; the phone shell covers the core outpatient journey only. Everything else
  is reached through "Open full desktop view".
- O3 upgrades can break the redirect (route names) or the hidden O3 chrome selectors; both live in one place each.
- Biometric unlock, offline queueing of writes and persona scoping are not in this shell yet (security/persona decisions).
