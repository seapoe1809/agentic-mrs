/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { fhirBaseUrl, refetchCurrentUser, restBaseUrl, setSessionLocation } from '@openmrs/esm-framework';
import { openmrsFetch } from '../utils/server-text';
import { httpStatus } from '../utils/errors';
import { PAGE_SIZE, usePagedSWR } from './paging';

// Sign-in and location use the O3 framework's own session calls (the same ones esm-login-app uses):
// password login via the session endpoint, then the session location. No credential is stored here.
// SEC[P2|AUTHN|SEC-0084]: phone sign-in reuses O3 password/session auth unchanged (no lockout UX, no MFA, no biometric); biometric unlock and lock-on-inactivity need the security ADR before build (login-biometric.md)

export interface LoginLocation {
  uuid: string;
  name: string;
}

/**
 * Locations a user can sign in to (FHIR Location tagged "Login Location", as esm-login-app). Only id + name
 * (W-04: _elements; openmrsFetch adds _summary=data to every FHIR call unless one is set, and fhir2 rejects
 * _elements with _summary=data, so _summary=false is explicit). Every page (W-02).
 */
export function useLoginLocations(enabled = true) {
  return usePagedSWR<{ id: string; name?: string }, Array<LoginLocation>>(
    enabled ? `${fhirBaseUrl}/Location?_tag=Login%20Location&_count=${PAGE_SIZE}&_elements=id,name&_summary=false` : null,
    'fhir',
    10,
    (items) =>
      items
        .map((r) => ({ uuid: r.id, name: r.name ?? '' }))
        .filter((l) => l.name)
        .sort((a, b) => a.name.localeCompare(b.name)),
  );
}

export type SignInResult = 'ok' | 'wrong-credentials' | 'unreachable';

/** Password sign-in through the framework (sets the shared O3 session store). */
export async function signIn(username: string, password: string): Promise<SignInResult> {
  try {
    const state = await refetchCurrentUser(username, password);
    return state?.session?.authenticated ? 'ok' : 'wrong-credentials';
  } catch {
    return 'unreachable';
  }
}

/**
 * What "Sign in again" (components/reauth-sheet.component.tsx) did:
 * - `ok`: signed in; the work location the user had before is set again on the new session (or there was none to keep);
 * - `pick-location`: signed in, but the earlier work location could not be kept (another user signed in, or the server
 *   refused it): the user chooses one before carrying on;
 * - `wrong-credentials` / `unreachable`: not signed in.
 */
export type SignInAgainResult = SignInResult | 'pick-location';

/**
 * BUG-0121 / BUG-0130: sign in over the open screen and put the user's earlier work location back. A new server session
 * starts at the server's default location (e.g. "Inpatient Ward"), so without this every later save, queue list and
 * visit silently moved to another location. Same user only: someone else signing in on this phone chooses their own.
 */
export async function signInAgain(
  username: string,
  password: string,
  keep: { locationUuid?: string; userUuid?: string },
): Promise<SignInAgainResult> {
  let state: { session?: { authenticated?: boolean; user?: { uuid?: string }; sessionLocation?: { uuid?: string } } } | undefined;
  try {
    state = await refetchCurrentUser(username, password);
  } catch {
    return 'unreachable';
  }
  if (!state?.session?.authenticated) {
    return 'wrong-credentials';
  }
  if (!keep.locationUuid) {
    return 'ok';
  }
  const who = state.session.user?.uuid;
  if (keep.userUuid && who && who !== keep.userUuid) {
    return 'pick-location';
  }
  if (state.session.sessionLocation?.uuid === keep.locationUuid) {
    return 'ok';
  }
  try {
    await setSessionLocation(keep.locationUuid, new AbortController());
    return 'ok';
  } catch {
    return 'pick-location';
  }
}

export async function chooseLocation(uuid: string) {
  await setSessionLocation(uuid, new AbortController());
}

// ---------------- default location + add location (TASK-0028, TASK-0031 H5) ----------------

const userPropsUrl = `${restBaseUrl}/session?v=custom:(user:(uuid,userProperties))`;

/** The signed-in user's saved default location (existing user property `defaultLocation`), or null. Only that value is kept. */
export async function fetchDefaultLocation(signal?: AbortSignal): Promise<string | null> {
  const res = await openmrsFetch<{ user?: { userProperties?: Record<string, string> } }>(userPropsUrl, { signal });
  return res.data?.user?.userProperties?.defaultLocation || null;
}

/**
 * "My own settings" module endpoints (TASK-0058): change only the signed-in user's own whitelisted user property /
 * own provider npub, so staff roles need neither Edit Users nor Manage Providers. Returns the response body, or
 * `null` when the endpoint is not there (404/405: older module without it); then the caller uses the old call.
 * Any other error (400, 401, 403, network) is thrown unchanged.
 */
export async function postMine<T = unknown>(path: 'userproperty' | 'npub', body: Record<string, string>): Promise<T | null> {
  try {
    const res = await openmrsFetch<T>(`${restBaseUrl}/agenticmrs/me/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    });
    return (res?.data ?? ({} as T)) as T;
  } catch (e) {
    const status = httpStatus(e);
    if (status === 404 || status === 405) {
      return null;
    }
    throw e;
  }
}

/** Sets one of the user's own whitelisted properties (defaultLocation, defaultLocale, messaging key). false = endpoint missing. */
export async function setMyUserProperty(key: string, value: string): Promise<boolean> {
  return (await postMine('userproperty', { key, value })) !== null;
}

/**
 * Saves `locationUuid` as the user's default (used at the next sign-in) through the own-property endpoint (one key,
 * no other property is read back or re-sent). The session read (own user only, no Get Users) skips a no-op write.
 * It is a convenience: a refusal (403) resolves quietly and changes nothing. Nothing here logs or keeps the map.
 */
export async function saveDefaultLocation(locationUuid: string): Promise<void> {
  const res = await openmrsFetch<{ user?: { uuid?: string; userProperties?: Record<string, string> } }>(userPropsUrl);
  const user = res.data?.user;
  if (!user?.uuid) {
    throw new Error('no user');
  }
  if (user.userProperties?.defaultLocation === locationUuid) {
    return;
  }
  try {
    if (await setMyUserProperty('defaultLocation', locationUuid)) {
      return;
    }
    // Older module without the endpoint: POST /user replaces the WHOLE property map (H5, verified), so the current
    // map is sent back with defaultLocation changed. Needs Edit Users (admin only since TASK-0057).
    // SEC[P2|SECRETS|SEC-0801]: fallback only (module endpoint missing): the phone re-posts the user's whole userProperties map (incl. agenticmrs.nostr.nsec, lastLoginTimestamp, loginAttempts) to change one key: the secret transits the browser again and a concurrent change between the read and the write is lost (no ETag/merge). Remove this fallback once the TASK-0058 omod is deployed everywhere
    await openmrsFetch(`${restBaseUrl}/user/${user.uuid}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: { userProperties: { ...(user.userProperties ?? {}), defaultLocation: locationUuid } },
    });
  } catch (e) {
    if (httpStatus(e) === 403) {
      return;
    }
    throw e;
  }
}

export interface LocationTag {
  uuid: string;
  name: string;
}

/** Location tags (existing metadata) for "Add location"; loaded only while that sheet is open. */
export function useLocationTags(enabled: boolean) {
  return usePagedSWR<{ uuid: string; display: string; retired?: boolean }, Array<LocationTag>>(
    enabled ? `${restBaseUrl}/locationtag?v=custom:(uuid,display,retired)&limit=${PAGE_SIZE}` : null,
    'rest',
    5,
    (items) => items.filter((x) => !x.retired).map((x) => ({ uuid: x.uuid, name: x.display })),
  );
}

/** Admin "Add location": existing REST POST /location {name, tags}. Human tap only. Returns the new location. */
// SEC[P3|AUTHZ|SEC-0802]: "Add location" is shown by the UI button matrix (location.add) only; the server's "Manage Locations" privilege is the real check. No duplicate-name check, no audit beyond the server's creator field
export async function createLocation(name: string, tagUuids: Array<string>): Promise<LoginLocation> {
  const res = await openmrsFetch<{ uuid: string; display?: string; name?: string }>(`${restBaseUrl}/location`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: { name: name.trim(), tags: tagUuids },
  });
  return { uuid: res.data.uuid, name: res.data.name ?? res.data.display ?? name.trim() };
}

/** Revalidates every login-location list (picker on sign-in and More) after a location was added. */
export const isLoginLocationsKey = (key: unknown) => Array.isArray(key) && key.some((k) => typeof k === 'string' && k.includes('/Location?_tag=Login'));
