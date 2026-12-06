/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useSyncExternalStore } from 'react';

// Today/Tasks list scope (W-05): "This location" (the session location, default from config) or "All locations".
// Kept in memory for the session so Today, Tasks and Patients agree; nothing is stored on the phone.

export type ListScope = 'location' | 'all';

let chosen: ListScope | undefined;
const listeners = new Set<() => void>();

export function setListScope(scope: ListScope) {
  chosen = scope;
  listeners.forEach((l) => l());
}

/** Reset on sign-out (and in tests). */
export function resetListScope() {
  chosen = undefined;
  listeners.forEach((l) => l());
}

/**
 * The effective scope and the location uuid to filter by. With no session location there is nothing to scope
 * to, so the lists are clinic-wide and the chip is hidden.
 */
export function useListScope(defaultToLocation: boolean, sessionLocationUuid: string | undefined) {
  const current = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => chosen,
  );
  const scope: ListScope = sessionLocationUuid ? current ?? (defaultToLocation ? 'location' : 'all') : 'all';
  return {
    scope,
    setScope: setListScope,
    location: scope === 'location' ? sessionLocationUuid : undefined,
    canScope: Boolean(sessionLocationUuid),
  };
}
