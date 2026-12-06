/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useCallback } from 'react';
import { type ScopedMutator, useSWRConfig } from 'swr';

// BUG-0001: lists did not refresh after a write because resources called the GLOBAL `mutate` from 'swr'. O3 renders
// this module inside its own SWR provider (openmrsComponentDecorator), so the global mutate targets a different cache
// and never reaches the hooks. Always revalidate through the provider-bound mutate from these hooks, after the write.

/** Does an SWR key (string URL, or one of our array keys such as ['amrs-paged', kind, max, url]) mention `text`? */
export function keyMentions(key: unknown, text: string): boolean {
  const hit = (s: unknown) => typeof s === 'string' && s.includes(text);
  return Array.isArray(key) ? key.some(hit) : hit(key);
}

/** Provider-bound revalidation by key predicate. */
export function useRevalidate() {
  const { mutate } = useSWRConfig();
  return useCallback((match: (key: unknown) => boolean) => (mutate as ScopedMutator)(match), [mutate]);
}

/**
 * Revalidate every cached request about one patient (any key containing the patient uuid: FHIR `patient=`, REST
 * `patient=` / `patientUuid=`, person/{uuid}/..., paged keys). Call after a successful write, before navigating.
 */
export function useRevalidatePatient() {
  const revalidate = useRevalidate();
  return useCallback((patientUuid: string) => revalidate((key) => Boolean(patientUuid) && keyMentions(key, patientUuid)), [revalidate]);
}
