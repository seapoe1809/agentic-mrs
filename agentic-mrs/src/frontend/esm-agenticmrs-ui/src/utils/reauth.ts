/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */

// TASK-0052 / security review 2026-12-16b: a save whose outcome is unknown and whose read-back got 401 (the sign-in
// ended mid-retry) asks for a sign-in in place: the form, and the record uuid it holds, stay on screen, so the next
// Save tap resends the SAME uuid. The sheet lives in the app root (components/reauth-sheet.component.tsx).
// BUG-0103: any REST / FHIR 401 while the phone app is on screen asks too (utils/auth-guard.ts), instead of the O3
// framework's redirect to the login page.

/**
 * Why the sign-in sheet is asked for:
 * - `save`: a save's check got 401, so whether the save landed is unknown (the copy says so; tap Save again after).
 * - `session`: any request got 401 (the sign-in ended); what is on screen is kept.
 */
export type SignInReason = 'save' | 'session';

type Listener = (reason: SignInReason) => void;
const listeners = new Set<Listener>();

/** Ask the root sign-in sheet to open (no-op when none is mounted, e.g. in a unit test of one screen). */
export function requestSignIn(reason: SignInReason = 'save'): void {
  listeners.forEach((l) => l(reason));
}

export function onSignInRequested(l: Listener): () => void {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}
