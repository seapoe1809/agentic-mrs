# ADR 0002: Build on O3; mobile via mobile-first microfrontends + Capacitor

Date: 2026-12-01 · Status: proposed (confirm at end of Phase 1)

## Context
Want a phone-first app on the OpenMRS stack, same license, new name, "similar build".

## Decision
Base on OpenMRS 3.x (openmrs-core + modules, esm-* React/TS microfrontends, reference distro). Deliver mobile as mobile-first microfrontends (PWA) wrapped with Capacitor for biometrics, secure storage, camera, push. Reuse O3 offline support.

## Consequences
One TypeScript codebase; reuse of O3 apps; native performance limits to be measured in Phase 1 gate. Flutter (v0 idea) rejected unless Capacitor fails perf budgets.
