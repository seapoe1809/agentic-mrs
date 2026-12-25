/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { SESSION_REVOKED_CODE, requestSignIn } from './reauth';

// BUG-0103: when the sign-in ends, the O3 framework's openmrsFetch answers a 401 by navigating to the login page
// (redirectAuthFailure) and returning a promise that never settles. In the phone app that threw away the open form (its
// text and its TASK-0052 record uuid), and Today then waited forever. While the phone app is on screen, a 401 from the
// REST / FHIR API is turned into a rejected request (SessionEndedError, status 401) BEFORE the framework sees the
// response, so nothing navigates: the screen stays, the save path decides as usual (utils/client-uuid.ts: 401 =
// "not saved, sign in again", same uuid kept) and "Sign in again" opens over the screen (utils/reauth.ts).
//
// How: the framework's openmrsFetch calls `window.fetch(url, init)` synchronously and reads the status in its `.then`.
// This module wraps window.fetch once and rejects only (a) while the URL is under `<spaBase>agenticmrs/`, (b) for a
// same-origin `/ws/rest/` or `/ws/fhir2/` request, (c) not the session endpoint (the framework's own sign-in / sign-out
// logic reads that one), (d) status 401. Everything else passes through untouched. "Full system" (stock O3 pages) keeps
// the framework's redirect, because the URL is no longer under the phone app.
// SEC[P2|AUTHN|SEC-1297]: the phone app keeps the screen (and the typed, unsaved entries in memory) after the server session has ended, until the user signs in again or leaves. The server session timeout was the only automatic-logoff effect on screen (no client lock-on-inactivity yet, SEC-0084); with this guard anyone picking up a shared phone can tap "Not now" (reauth-sheet, 2 min quiet) and read the open chart plus the SWR-cached data of earlier screens with no sign-in. Raised P3->P2 by security 2026-12-17 (automatic logoff, 45 CFR 164.312(a)(2)(iii)): before production blur/clear the screen and SWR cache behind the sheet, or drop "Not now" for 'session' and keep only the unsaved form state (owner: humanizer). Since BUG-0122 an app opened with no sign-in in this page load goes to the sign-in page instead (no cached screen there); behaviour after a sign-in that ends while in use is unchanged

/** A REST / FHIR request answered 401 (the sign-in ended). Looks like an openmrsFetch error to `httpStatus()`. */
export class SessionEndedError extends Error {
  readonly status = 401;
  readonly response = { status: 401 };
  readonly responseBody = null;
  constructor(url = '') {
    super(`Sign-in ended (401)${url ? ` for ${url.split('?')[0]}` : ''}`);
    this.name = 'SessionEndedError';
  }
}

export const isSessionEnded = (e: unknown) => e instanceof SessionEndedError;

const API_PATH = /\/ws\/(rest|fhir2)\//;
const SESSION_PATH = /\/ws\/rest\/v1\/session(\/|\?|$)/;

const spaBase = () => {
  const base = typeof window.getOpenmrsSpaBase === 'function' ? window.getOpenmrsSpaBase() : '';
  return base || '/openmrs/spa/';
};

/** Is the phone app on screen (the URL under `<spaBase>agenticmrs/`)? */
export function phoneAppOnScreen(pathname: string = window.location.pathname): boolean {
  return pathname.startsWith(`${spaBase()}agenticmrs/`) || pathname === `${spaBase()}agenticmrs`;
}

function urlOf(input: RequestInfo | URL): string {
  if (typeof input === 'string') {
    return input;
  }
  if (input instanceof URL) {
    return input.href;
  }
  return (input as Request)?.url ?? '';
}

/** Would a 401 for this request be kept from the framework's login redirect? (exported for tests) */
export function guardsRequest(url: string, pathname: string = window.location.pathname): boolean {
  if (!phoneAppOnScreen(pathname)) {
    return false;
  }
  let u: URL;
  try {
    u = new URL(url, window.location.href);
  } catch {
    return false;
  }
  if (u.origin !== window.location.origin) {
    return false;
  }
  const path = u.pathname.replace(/\/{2,}/g, '/');
  return API_PATH.test(path) && !SESSION_PATH.test(`${path}${u.search}`);
}

/**
 * Is this 401 the module's "session revoked" answer (`{error: {code: "agenticmrs.session.revoked"}}`)? Reads a clone
 * of the body, so the caller's response is untouched; anything unreadable = a plain 401.
 */
export async function isRevokedResponse(res: Response): Promise<boolean> {
  try {
    if (typeof res?.clone !== 'function') {
      return false;
    }
    const text = await res.clone().text();
    if (!text || text.length > 4096 || !text.trimStart().startsWith('{')) {
      return false;
    }
    const body = JSON.parse(text) as { error?: { code?: unknown } } | null;
    return body?.error?.code === SESSION_REVOKED_CODE;
  } catch {
    return false;
  }
}

const GUARD = Symbol.for('agenticmrs.authGuard');
type Guarded = typeof fetch & { [GUARD]?: true };

/**
 * Wraps window.fetch once (idempotent; a no-op where there is no fetch, e.g. a unit test without one). Returns true
 * when the guard is in place.
 */
export function installAuthGuard(win: Window & typeof globalThis = window): boolean {
  const current = win.fetch as Guarded | undefined;
  if (typeof current !== 'function') {
    return false;
  }
  if (current[GUARD]) {
    return true;
  }
  const original = current;
  const guarded = function (this: unknown, input: RequestInfo | URL, init?: RequestInit) {
    return original.call(win, input, init).then(async (res: Response) => {
      if (res && res.status === 401) {
        const url = urlOf(input);
        if (guardsRequest(url)) {
          // the screen stays; the user signs in over it (one sheet, however many reads failed). A revoked session
          // (episodes 1.8.2) is the same sheet with its own words.
          requestSignIn((await isRevokedResponse(res)) ? 'revoked' : 'session');
          throw new SessionEndedError(url);
        }
      }
      return res;
    });
  } as Guarded;
  guarded[GUARD] = true;
  win.fetch = guarded;
  return true;
}
