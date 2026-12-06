/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useEffect, useState, useSyncExternalStore } from 'react';
import { restBaseUrl } from '@openmrs/esm-framework';
import { mapPatientLite, type PersonLite } from './today.resource';
import { useTrackedSWR } from './use-tracked-swr';

// Patient search = the same REST search esm-patient-search-app uses (name, identifier). Results show two
// identifiers per row (name + age/sex + ID) so the user never opens the wrong chart.
// SEC[P2|PHI-ACCESS|SEC-0081]: search has no persona scoping or minimum query length enforced server-side, and searches are not audited (owner: security)

export const SEARCH_LIMIT = 50;

/** Debounced value (300 ms, patient-list-search.md). */
export function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setV(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return v;
}

/** Minimum length before searching: 2 for identifiers (contain a digit), 3 for names. */
export function searchable(q: string): boolean {
  const s = q.trim();
  return /\d/.test(s) ? s.length >= 2 : s.length >= 3;
}

export function usePatientSearch(query: string) {
  const q = query.trim();
  return useTrackedSWR<{ results: Array<Parameters<typeof mapPatientLite>[0]> }, Array<PersonLite>>(
    searchable(q)
      ? `${restBaseUrl}/patient?q=${encodeURIComponent(q)}&limit=${SEARCH_LIMIT}&v=custom:(uuid,display,person:(display,gender,age,birthdate),identifiers:(identifier,preferred,voided))`
      : null,
    (raw) => (raw?.results ?? []).map(mapPatientLite),
  );
}

// ---------------- recently opened (in memory only) ----------------
// SEC[P3|PHI-AT-REST|SEC-0082]: "recent patients" is kept in JS memory only (lost on reload, cleared on sign-out reload); if it is ever persisted it needs encrypted, per-user storage and a wipe on sign-out
const MAX_RECENT = 5;
let recent: Array<PersonLite> = [];
const listeners = new Set<() => void>();

export function rememberPatient(p: PersonLite) {
  if (!p.uuid) {
    return;
  }
  recent = [p, ...recent.filter((x) => x.uuid !== p.uuid)].slice(0, MAX_RECENT);
  listeners.forEach((l) => l());
}

export function clearRecentPatients() {
  recent = [];
  listeners.forEach((l) => l());
}

export function useRecentPatients(): Array<PersonLite> {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => recent,
  );
}
