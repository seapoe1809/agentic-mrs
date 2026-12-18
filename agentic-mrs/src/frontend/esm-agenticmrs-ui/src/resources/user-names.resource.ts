/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import useSWR from 'swr';
import { restBaseUrl } from '@openmrs/esm-framework';
import { openmrsFetch, useSession } from '../utils/server-text';
import { type SessionUserLike, userHasPrivileges } from '../assistant/privileges';

/**
 * BUG-0065: "Recorded by" a person's name, not a login name. REST `auditInfo.creator` is a fixed reduced user ref
 * (`{uuid, display: <username>, person: null}`: a nested `person:(display)` is not resolved), so the name is read
 * from the user resource, once per distinct user: `GET /user/<uuid>?v=custom:(uuid,person:(display))`.
 */
// SEC[P2|AUTHZ|SEC-1220]: "Recorded by" / "with <staff>" names (BUG-0065; also queue.resource.ts useUserNames) read GET /user/<uuid>, which needs "Get Users". The same privilege returns every user's userProperties at v=default, including each colleague's Nostr secret key (SEC-0401, P1), plus full user/role records. TASK-0057 removed Get Users from every non-admin role, so the phone no longer asks without it (canLookUpUserNames) and shows the login name (critical notices, consent) or no name (queue). Before production, resolve creator names server-side (custom rep or a narrow staff-name endpoint) so staff see real names without Get Users (owner: humanizer + schema)
export const userPersonUrl = (userUuid: string) => `${restBaseUrl}/user/${encodeURIComponent(userUuid)}?v=custom:(uuid,person:(display))`;

/**
 * TASK-0057: GET /user needs "Get Users", which non-admin roles no longer hold. Without it the read is skipped (no 403
 * per row, no console noise, no wasted round trip) and the caller's fallback shows. Unknown privileges (signed out,
 * a session without a privilege list) = try, as before; a refused read is still dropped quietly.
 *
 * No encounter-provider fallback on purpose: critical-result notices are obs on the lab ORDER's encounter (its provider
 * is the ordering clinician, not who phoned the result) and consent obs have no encounter, so an encounter provider
 * would name the wrong person. The login name (usernameFallback) is the true recorder.
 */
export function canLookUpUserNames(user: SessionUserLike | undefined | null): boolean {
  return !user || !Array.isArray(user.privileges) || userHasPrivileges(user, ['Get Users']);
}

/**
 * One request per user for the app session (staff display names only; no patient data). A failed read (offline, no
 * privilege to view users) is dropped from the cache so a later screen can try again; the caller shows the username.
 */
const names = new Map<string, Promise<string | undefined>>();

export function fetchUserPersonName(userUuid: string): Promise<string | undefined> {
  let p = names.get(userUuid);
  if (!p) {
    p = openmrsFetch<{ person?: { display?: string } | null }>(userPersonUrl(userUuid)).then(
      (res) => res?.data?.person?.display?.trim() || undefined,
      () => {
        names.delete(userUuid);
        return undefined;
      },
    );
    names.set(userUuid, p);
  }
  return p;
}

/** Tests only. */
export function resetUserNameCache() {
  names.clear();
}

/** A login display ("admin", or "persona-labtech - Test Labtech Persona" on some servers) made readable. */
export const usernameFallback = (display: string | undefined) => display?.replace(/^.*? - /, '').trim() || undefined;

/**
 * uuid -> person name for the given users (deduplicated, one call per distinct user, shared by every screen). Missing
 * entries (loading, error, no person) mean: show the username fallback.
 */
export function useUserPersonNames(userUuids: Array<string | undefined>): Record<string, string> {
  const ids = [...new Set(userUuids.filter((u): u is string => Boolean(u)))].sort();
  const allowed = canLookUpUserNames(useSession()?.user as SessionUserLike | undefined);
  const { data } = useSWR(allowed && ids.length ? ['user-person-names', ids.join(',')] : null, async () => {
    const pairs = await Promise.all(ids.map(async (id) => [id, await fetchUserPersonName(id)] as const));
    return Object.fromEntries(pairs.filter((p): p is readonly [string, string] => Boolean(p[1])));
  });
  return data ?? {};
}
