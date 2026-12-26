/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { createContext, useContext, useMemo } from 'react';
import { useCurrentSWR } from './list-currency';
import { fhirBaseUrl } from '@openmrs/esm-framework';
import type { FhirAllergy } from './fhir-types';
import { PAGE_SIZE, fetchFhirPages } from './paging';

// Safety indicators per patient-list row (W-16, connection C-102): "Allergies" and "Critical result" as icon + word.
// No N+1: ONE AllergyIntolerance search per 50 patients (fhir2 accepts patient=<uuid>,<uuid>,... as an OR list),
// followed through link[next]; critical results reuse today's fully paged critical set (W-01). The row only signals
// that there is something to see; the detail is on the summary. A failed lookup is shown as "Allergies not
// checked", never as a blank that could be read as "no allergies".

export const ALLERGY_BATCH = 50;

export type AllergyFlag = { count: number; severe: boolean };

export interface SafetyFlags {
  /** Patient uuid -> active allergies (absent = none recorded or not loaded; see `checked`). */
  allergies: Record<string, AllergyFlag>;
  /** Patients whose allergy lookup finished (complete pages). */
  checked: Set<string>;
  /** Patients with a critical lab result today (W-01 set). */
  critical: Set<string>;
  /** The allergy lookup is still running. */
  loading: boolean;
}

const SafetyFlagsContext = createContext<SafetyFlags | null>(null);

export function useSafetyFlags(): SafetyFlags | null {
  return useContext(SafetyFlagsContext);
}

type FhirAllergyWithPatient = FhirAllergy & { patient?: { reference?: string } };

/** Fold a batch of AllergyIntolerance resources into per-patient flags (active only; severe = high criticality or severe reaction). */
export function foldAllergies(items: Array<FhirAllergyWithPatient>): Record<string, AllergyFlag> {
  const out: Record<string, AllergyFlag> = {};
  for (const a of items) {
    const status = a.clinicalStatus?.coding?.[0]?.code;
    if (status && status !== 'active') {
      continue;
    }
    const uuid = a.patient?.reference?.split('/').pop();
    if (!uuid) {
      continue;
    }
    const severe = a.criticality === 'high' || (a.reaction ?? []).some((r) => r.severity === 'severe');
    const prev = out[uuid] ?? { count: 0, severe: false };
    out[uuid] = { count: prev.count + 1, severe: prev.severe || severe };
  }
  return out;
}

/** Batched lookup: one request per ALLERGY_BATCH patients (plus next pages), never one per row. */
export async function fetchAllergyFlags(uuids: Array<string>, fetcher?: Parameters<typeof fetchFhirPages>[2]) {
  const allergies: Record<string, AllergyFlag> = {};
  const checked = new Set<string>();
  for (let i = 0; i < uuids.length; i += ALLERGY_BATCH) {
    const batch = uuids.slice(i, i + ALLERGY_BATCH);
    try {
      const { items, page } = await fetchFhirPages<FhirAllergyWithPatient>(
        `${fhirBaseUrl}/AllergyIntolerance?patient=${batch.join(',')}&_count=${PAGE_SIZE}&_summary=data`,
        10,
        fetcher,
      );
      Object.assign(allergies, foldAllergies(items));
      if (page.complete) {
        batch.forEach((u) => checked.add(u));
      }
    } catch {
      // this batch stays "not checked"; the other batches still show
    }
  }
  return { allergies, checked };
}

/** `ready` = every list on the screen has settled, so the screen sends ONE lookup instead of one per arriving list. */
export function SafetyFlagsProvider({
  uuids,
  critical,
  ready = true,
  children,
}: {
  uuids: Array<string>;
  critical?: Array<{ patientUuid: string }>;
  ready?: boolean;
  children: React.ReactNode;
}) {
  const list = useMemo(() => [...new Set(uuids.filter(Boolean))].sort(), [uuids]);
  const key = ready && list.length ? ['amrs-allergy-flags', list.join(',')] : null;
  const { data, isLoading, behind } = useCurrentSWR(key, () => fetchAllergyFlags(list), { shouldRetryOnError: false, revalidateOnFocus: false });
  const criticalSet = useMemo(() => new Set((critical ?? []).map((c) => c.patientUuid)), [critical]);
  const value = useMemo<SafetyFlags>(
    () => ({ allergies: data?.allergies ?? {}, checked: (behind ? undefined : data?.checked) ?? new Set(), // BUG-0445: behind a write = not checked
      critical: criticalSet, loading: !ready || (Boolean(key) && isLoading) }),
    [data, behind, criticalSet, key, isLoading, ready],
  );
  return <SafetyFlagsContext.Provider value={value}>{children}</SafetyFlagsContext.Provider>;
}

/** Fixture/test provider. */
export function StaticSafetyFlags({ value, children }: { value: SafetyFlags; children: React.ReactNode }) {
  return <SafetyFlagsContext.Provider value={value}>{children}</SafetyFlagsContext.Provider>;
}
