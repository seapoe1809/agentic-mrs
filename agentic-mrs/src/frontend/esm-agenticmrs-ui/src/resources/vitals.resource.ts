/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { restBaseUrl } from '@openmrs/esm-framework';
import { openmrsFetch } from '../utils/server-text';
import type { VitalsConceptConfig } from '../config-schema';
import type { VitalKeyV1 } from '../assistant/contract';
import { useTrackedSWR } from './use-tracked-swr';
import type { ObsInput } from './flowsheet.resource';

// Vitals capture (docs/design/screens/vitals-capture.md). Thresholds are the backend's: the patient-specific
// concept reference ranges (Core 2.7+ /conceptreferencerange, fed by the knowledgebase and concept numerics).
// This module never stores or hard-codes a number. The comparison below mirrors O3 esm-patient-vitals-app.

export interface ConceptRange {
  concept: string;
  units?: string;
  allowDecimal?: boolean;
  hiAbsolute?: number | null;
  hiCritical?: number | null;
  hiNormal?: number | null;
  lowNormal?: number | null;
  lowCritical?: number | null;
  lowAbsolute?: number | null;
}

export type RestRange = ConceptRange & { uuid?: string };

/** Only the fields the range check uses (W-04; was v=full). */
export const RANGE_REP = 'custom:(concept,units,allowDecimal,hiAbsolute,hiCritical,hiNormal,lowNormal,lowCritical,lowAbsolute)';

/** Same URL for the Vitals screen and the assistant's one-tap check. */
export function vitalsRangesUrl(patientUuid: string, concepts: Array<string>): string | null {
  const list = concepts.filter(Boolean).join(',');
  return patientUuid && list ? `${restBaseUrl}/conceptreferencerange?patient=${patientUuid}&concept=${list}&v=${RANGE_REP}` : null;
}

export function mapRanges(raw: { results?: Array<RestRange> } | undefined): Record<string, ConceptRange> {
  return Object.fromEntries((raw?.results ?? []).filter((r) => r.concept).map((r) => [r.concept, r]));
}

/** Patient-specific ranges for the vitals concepts, keyed by concept uuid. */
export function useVitalsRanges(patientUuid: string, concepts: Array<string>) {
  return useTrackedSWR<{ results: Array<RestRange> }, Record<string, ConceptRange>>(vitalsRangesUrl(patientUuid, concepts), mapRanges);
}

export type RangeCheck = 'normal' | 'high' | 'low' | 'critical-high' | 'critical-low' | 'above-absolute' | 'below-absolute' | 'not-whole' | 'unknown';

const has = (x: number | null | undefined): x is number => typeof x === 'number' && Number.isFinite(x);

/**
 * Where a typed value sits against the backend range. Same boundaries as O3 esm-patient-vitals-app:
 * critical at or beyond the critical limit, abnormal beyond the normal limit, impossible beyond absolute.
 */
export function checkRange(value: number, r: ConceptRange | undefined): RangeCheck {
  if (!r) {
    return 'unknown';
  }
  if (r.allowDecimal === false && !Number.isInteger(value)) {
    return 'not-whole';
  }
  if (has(r.hiAbsolute) && value > r.hiAbsolute) {
    return 'above-absolute';
  }
  if (has(r.lowAbsolute) && value < r.lowAbsolute) {
    return 'below-absolute';
  }
  if (has(r.hiCritical) && value >= r.hiCritical) {
    return 'critical-high';
  }
  if (has(r.lowCritical) && value <= r.lowCritical) {
    return 'critical-low';
  }
  if (has(r.hiNormal) && value > r.hiNormal) {
    return 'high';
  }
  if (has(r.lowNormal) && value < r.lowNormal) {
    return 'low';
  }
  return 'normal';
}

export type VitalFormKey = Exclude<keyof VitalsConceptConfig, 'bmi'>;

/** Assistant/gateway vital keys (contract) -> form/config keys. */
export const ASSISTANT_VITAL_KEYS: Partial<Record<VitalKeyV1, VitalFormKey>> = {
  systolic: 'systolicBloodPressure',
  diastolic: 'diastolicBloodPressure',
  pulse: 'pulse',
  temperature: 'temperature',
  respiratoryRate: 'respiratoryRate',
  spo2: 'oxygenSaturation',
  weight: 'weight',
  height: 'height',
};

/** Contract keys that are flowsheet field ids (knowledgebase clinical/flowsheet-fields.json), not classic vitals. */
export const FLOWSHEET_DRAFT_KEYS: ReadonlyArray<string> = ['glucose', 'oralIntake', 'ivIntake', 'urineOutput', 'drainOutput', 'emesisOutput'];

export function draftToForm(values: Partial<Record<VitalKeyV1, number>> | undefined): Partial<Record<VitalFormKey, number>> | undefined {
  if (!values) {
    return undefined;
  }
  const out: Partial<Record<VitalFormKey, number>> = {};
  for (const [k, v] of Object.entries(values) as Array<[VitalKeyV1, unknown]>) {
    if (ASSISTANT_VITAL_KEYS[k] && typeof v === 'number' && Number.isFinite(v)) {
      out[ASSISTANT_VITAL_KEYS[k]!] = v;
    } else if (FLOWSHEET_DRAFT_KEYS.includes(k) && typeof v === 'number' && Number.isFinite(v)) {
      // TASK-0024: glucose and fluid volumes keep their key (= flowsheet field id); the screen drops ids it doesn't show
      (out as Record<string, number>)[k] = v;
    }
  }
  return Object.keys(out).length ? out : undefined;
}

export interface VitalsPayload {
  /** TASK-0052: client uuid, minted when the form opens and kept across retries (ADR 0014). */
  uuid?: string;
  patient: string;
  encounterType: string;
  location?: string;
  visit: string;
  form?: string;
  obs: Array<({ concept: string; value: number } | ObsInput) & { uuid?: string }>;
}

/** Same shape as O3 esm-patient-vitals-app (POST /encounter), plus the active visit uuid. */
export function buildVitalsPayload(args: {
  patientUuid: string;
  encounterTypeUuid: string;
  formUuid?: string;
  locationUuid?: string;
  visitUuid: string;
  values: Partial<Record<keyof VitalsConceptConfig, number>>;
  concepts: VitalsConceptConfig;
  /** TASK-0024: obs (and obs groups) for the configured flowsheet fields, same encounter. */
  extraObs?: Array<ObsInput>;
  /** TASK-0052: encounter uuid (client-minted, ADR 0014). */
  uuid?: string;
  /** TASK-0052: uuid for each obs, by a stable key (concept path); same key -> same uuid on a retry. */
  obsUuid?: (key: string) => string;
}): VitalsPayload {
  const obs: VitalsPayload['obs'] = (Object.entries(args.values) as Array<[keyof VitalsConceptConfig, number]>)
    .filter(([key, v]) => args.concepts[key] && Number.isFinite(v))
    .map(([key, v]) => ({ concept: args.concepts[key], value: v }));
  obs.push(...(args.extraObs ?? []));
  return {
    ...(args.uuid ? { uuid: args.uuid } : {}),
    patient: args.patientUuid,
    encounterType: args.encounterTypeUuid,
    ...(args.locationUuid ? { location: args.locationUuid } : {}),
    visit: args.visitUuid,
    ...(args.formUuid ? { form: args.formUuid } : {}),
    obs: args.obsUuid ? withObsUuids(obs, args.obsUuid) : obs,
  };
}

/**
 * TASK-0052: a uuid on every obs and group member, keyed by concept path (+ occurrence), so a retry of the same form
 * sends the same obs uuids. Shared by vitals, notes and typed results.
 */
export function withObsUuids<O extends { concept: string; groupMembers?: Array<{ concept: string }> }>(
  obs: Array<O>,
  uuidFor: (key: string) => string,
  prefix = '',
): Array<O & { uuid: string }> {
  const seen = new Map<string, number>();
  return obs.map((o) => {
    const n = seen.get(o.concept) ?? 0;
    seen.set(o.concept, n + 1);
    const key = `${prefix}${o.concept}#${n}`;
    return {
      ...o,
      uuid: uuidFor(key),
      ...(o.groupMembers ? { groupMembers: withObsUuids(o.groupMembers, uuidFor, `${key}/`) } : {}),
    };
  });
}

/**
 * Creates the Vitals encounter. Called ONLY from a human tap: the Save button, or the assistant card's
 * the screen's Save vitals tap when every value is inside the backend ranges (TASK-0018). The caller then revalidates the patient's
 * cached reads with the provider-bound mutate (useRevalidatePatient, BUG-0001): the global swr `mutate` missed them.
 */
// SEC[P2|AUDIT|SEC-0083]: vitals writes rely on server-side encounter audit (creator/date) only; no client-side record of who confirmed a critical value (needs backend support, see vitals-capture.md Handoffs); the payload also sends no encounterProviders, so no encounter_provider row records who took the vitals (TASK-0014 finding b, C-020)
export async function saveVitals(payload: VitalsPayload, signal?: AbortSignal) {
  const res = await openmrsFetch(`${restBaseUrl}/encounter`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: payload,
    signal,
  });
  return res;
}
