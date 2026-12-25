/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */

// BUG-0400: who an encounter names, by encounter ROLE. The array order says nothing: core sorts an encounter's providers
// by provider_id (@OrderBy on Encounter.encounterProviders), so a supervising doctor whose provider record is older than
// the mid-level's comes first, whatever order the note was saved in.

export interface RawEncounterProvider {
  voided?: boolean;
  encounterRole?: { uuid?: string } | null;
  provider?: { uuid?: string; display?: string; person?: { display?: string } | null } | null;
}

/** "1234 - Dr Name" -> "Dr Name" (REST provider display carries the identifier first). */
const withoutId = (d?: string) => (d ?? '').replace(/^\S+\s-\s/, '').trim();

/** The distinct people recorded in one of these roles (voided entries left out; `name` is '' when the read has none). */
export function peopleInRole(
  list: Array<RawEncounterProvider> | null | undefined,
  roles: Array<string | undefined>,
): Array<{ uuid?: string; name: string }> {
  const out = new Map<string, { uuid?: string; name: string }>();
  for (const p of list ?? []) {
    const role = p?.encounterRole?.uuid;
    if (!p?.provider || p.voided || !role || !roles.includes(role)) {
      continue;
    }
    const name = p.provider.person?.display?.trim() || withoutId(p.provider.display);
    const uuid = p.provider.uuid;
    if (uuid || name) {
      out.set(uuid ?? `name:${name}`, { ...(uuid ? { uuid } : {}), name });
    }
  }
  return [...out.values()];
}

/** The one named person in these roles. Nobody, or several: undefined (never a guess). */
export function onePersonInRole(list: Array<RawEncounterProvider> | null | undefined, roles: Array<string | undefined>) {
  const people = peopleInRole(list, roles);
  return people.length === 1 && people[0].name ? people[0] : undefined;
}
