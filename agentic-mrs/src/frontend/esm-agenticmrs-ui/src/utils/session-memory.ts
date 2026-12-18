/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { getSessionStore } from '@openmrs/esm-framework';

// BUG-0121 / BUG-0130 / BUG-0122: what the phone app knew about the sign-in before it ended, kept in memory for this
// page load only (nothing is stored on the device):
// - whether the user was signed in at all since the page loaded (no: a 401 means "not signed in yet", so the normal
//   sign-in screen, not "Sign in again ... what you entered is kept");
// - the work location (session location) and the user it belonged to, so the "Sign in again" sheet puts the SAME work
//   location back on the new server session instead of whatever the server picks.
// Only uuids and the location's display name; no credential, no patient data.

export interface RememberedLocation {
  uuid: string;
  display?: string;
}

interface SessionLike {
  loaded?: boolean;
  session?: {
    authenticated?: boolean;
    user?: { uuid?: string };
    sessionLocation?: { uuid?: string; display?: string };
  } | null;
}

let signedIn = false;
let location: RememberedLocation | null = null;
let userUuid: string | undefined;
let started = false;

/** Records one session store state (exported for tests). Only a signed-in state changes what is remembered. */
export function noteSession(state: SessionLike | undefined): void {
  const s = state?.session;
  if (!s?.authenticated) {
    return;
  }
  signedIn = true;
  if (s.user?.uuid) {
    userUuid = s.user.uuid;
  }
  if (s.sessionLocation?.uuid) {
    location = { uuid: s.sessionLocation.uuid, display: s.sessionLocation.display };
  }
}

/** Follows the framework's session store from now on (idempotent; a no-op where there is no store). */
export function startSessionMemory(): void {
  if (started) {
    return;
  }
  try {
    const store = getSessionStore() as unknown as
      | { getState?: () => SessionLike; subscribe?: (cb: (s: SessionLike) => void) => () => void }
      | undefined;
    if (!store?.getState || !store.subscribe) {
      return;
    }
    started = true;
    noteSession(store.getState());
    store.subscribe(noteSession);
  } catch {
    // no framework store (a unit test without one): nothing is remembered, the app behaves as before
  }
}

/** Was the user signed in at any point since this page loaded? */
export function signedInThisPage(): boolean {
  startSessionMemory();
  return signedIn;
}

/** The work location and user of the last signed-in session of this page load (read BEFORE signing in again). */
export function rememberedSession(): { location: RememberedLocation | null; userUuid?: string } {
  startSessionMemory();
  return { location, userUuid };
}

export function resetSessionMemoryForTests(): void {
  signedIn = false;
  location = null;
  userUuid = undefined;
  started = false;
}
