/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { fhirBaseUrl } from '@openmrs/esm-framework';
import type { VitalsConceptConfig } from '../config-schema';
import type { FhirObservation } from './fhir-types';
import { PAGE_SIZE, type PagedResult, usePagedSWR } from './paging';

// Vitals history (parity #3; desktop "Vitals & biometrics" table). Same FHIR search as the summary tiles and
// @openmrs/esm-patient-vitals-app: Observation?patient&code=<configured vital concepts>&_sort=-date, followed page by
// page. Values, units and the high/low flag are the server's (obs value, concept units, backend interpretation); this
// file only groups them. No clinical number lives here.

export type HistoryKey = 'bp' | Exclude<keyof VitalsConceptConfig, 'systolicBloodPressure' | 'diastolicBloodPressure'>;

/** Display order of the vital chips (BP first, as on the summary tiles). */
export const HISTORY_KEYS: Array<HistoryKey> = ['bp', 'pulse', 'temperature', 'respiratoryRate', 'oxygenSaturation', 'weight', 'height', 'bmi'];

export interface Reading {
  /** Stable row key: obs id (or the systolic obs id for BP). */
  id: string;
  /** "120/80" for BP, the stored number otherwise. */
  value: string;
  /** For the trend line only (systolic for BP). */
  num?: number;
  unit?: string;
  effective?: string;
  /** Backend interpretation codes (FHIR v3); for BP both, systolic first. */
  interpretations: Array<string>;
}

export type VitalsHistory = Partial<Record<HistoryKey, Array<Reading>>>;

const conceptOf = (o: FhirObservation) => o.code?.coding?.find((c) => !c.system)?.code;
const interp = (o?: FhirObservation) => o?.interpretation?.[0]?.coding?.[0]?.code;
const valueOf = (o?: FhirObservation) => {
  const v = o?.valueQuantity?.value;
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
};

/**
 * Groups observations (newest first, as the server sorts them) by vital. Systolic and diastolic of one reading are
 * paired by encounter, else by identical time; a lone half is shown with "–" for the missing number.
 */
export function mapVitalsHistory(obs: Array<FhirObservation>, concepts: VitalsConceptConfig): VitalsHistory {
  const byConcept = new Map<string, keyof VitalsConceptConfig>(
    (Object.entries(concepts) as Array<[keyof VitalsConceptConfig, string]>).filter(([, c]) => Boolean(c)).map(([k, c]) => [c, k]),
  );
  const out: VitalsHistory = {};
  const bp = new Map<string, { sys?: FhirObservation; dia?: FhirObservation; at?: string }>();
  const bpOrder: Array<string> = [];
  for (const o of obs) {
    const key = byConcept.get(conceptOf(o) ?? '');
    const n = valueOf(o);
    if (!key || n === undefined) {
      continue;
    }
    const effective = o.effectiveDateTime ?? o.issued;
    if (key === 'systolicBloodPressure' || key === 'diastolicBloodPressure') {
      const pairKey = o.encounter?.reference ?? `at:${effective ?? o.id}`;
      if (!bp.has(pairKey)) {
        bp.set(pairKey, { at: effective });
        bpOrder.push(pairKey);
      }
      const slot = bp.get(pairKey)!;
      if (key === 'systolicBloodPressure' && !slot.sys) {
        slot.sys = o;
      } else if (key === 'diastolicBloodPressure' && !slot.dia) {
        slot.dia = o;
      }
      continue;
    }
    (out[key] ??= []).push({
      id: o.id,
      value: String(n),
      num: n,
      unit: o.valueQuantity?.unit,
      effective,
      interpretations: [interp(o)].filter(Boolean) as Array<string>,
    });
  }
  if (bpOrder.length) {
    out.bp = bpOrder.map((k) => {
      const { sys, dia, at } = bp.get(k)!;
      return {
        id: (sys ?? dia)!.id,
        value: `${valueOf(sys) ?? '–'}/${valueOf(dia) ?? '–'}`,
        num: valueOf(sys),
        unit: sys?.valueQuantity?.unit ?? dia?.valueQuantity?.unit,
        effective: at,
        interpretations: [interp(sys), interp(dia)].filter(Boolean) as Array<string>,
      };
    });
  }
  return out;
}

export function vitalsHistoryUrl(patientUuid: string, concepts: VitalsConceptConfig): string | null {
  const codes = Object.values(concepts).filter(Boolean).join(',');
  return patientUuid && codes ? `${fhirBaseUrl}/Observation?patient=${patientUuid}&code=${codes}&_sort=-date&_count=${PAGE_SIZE}&_summary=data` : null;
}

export function useVitalsHistory(patientUuid: string, concepts: VitalsConceptConfig, maxPages = 5): PagedResult<VitalsHistory> {
  return usePagedSWR<FhirObservation, VitalsHistory>(vitalsHistoryUrl(patientUuid, concepts), 'fhir', maxPages, (rows) =>
    mapVitalsHistory(rows, concepts),
  );
}
