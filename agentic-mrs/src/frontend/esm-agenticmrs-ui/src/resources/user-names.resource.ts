/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import useSWR from 'swr';
import { restBaseUrl } from '@openmrs/esm-framework';
import { openmrsFetch } from '../utils/server-text';

/**
 * BUG-0065: "Recorded by" a person's name, not a login name. REST `auditInfo.creator` is a fixed reduced user ref
 * (`{uuid, display: <username>, person: null}`: a nested `person:(display)` is not resolved), so the name is read
 * from the user resource, once per distinct user: `GET /user/<uuid>?v=custom:(uuid,person:(display))`.
 */
// SEC[P2|AUTHZ|SEC-1220]: "Recorded by" / "with <staff>" names (BUG-0065; also queue.resource.ts useUserNames) read GET /user/<uuid>, which needs "Get Users". The same privilege returns every user's userProperties at v=default, including each colleague's Nostr secret key (SEC-0401, P1), plus full user/role records. The labtech persona already has it (ui-tester 2026-12-16: 200). Making this feature work for every role widens SEC-0401 to all staff. Before production, resolve creator names server-side (custom rep or a narrow staff-name endpoint) and keep Get Users off clinical roles (owner: humanizer + persona)
export const userPersonUrl = (userUuid: string) => `${restBaseUrl}/user/${encodeURIComponent(userUuid)}?v=custom:(uuid,person:(display))`;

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
  const { data } = useSWR(ids.length ? ['user-person-names', ids.join(',')] : null, async () => {
    const pairs = await Promise.all(ids.map(async (id) => [id, await fetchUserPersonName(id)] as const));
    return Object.fromEntries(pairs.filter((p): p is readonly [string, string] => Boolean(p[1])));
  });
  return data ?? {};
}
