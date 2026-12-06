/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { fhirBaseUrl } from '@openmrs/esm-framework';
import { type FlagLevel, flagLevel } from '../components/clinical-value.component';
import type { Bundle, FhirObservation } from './fhir-types';
import type { LabRange } from './lab-flags';
import { useTrackedSWR } from './use-tracked-swr';

// One test's trend (TASK-0027 item 2; research §2): last `months` months, at most `max` results; "Show all" drops the
// window. Each point keeps the SERVER's interpretation and normal range (FHIR referenceRange "normal"), so the chart
// shades only a range the server has and marks every flagged point itself.

export interface TrendPoint {
  id: string;
  /** ms since epoch (x axis is time-scaled, not evenly spaced). */
  at: number;
  effective: string;
  value: string;
  numeric?: number;
  unit?: string;
  level: FlagLevel;
}

export interface LabTrend {
  name: string;
  unit?: string;
  /** Newest first. */
  points: Array<TrendPoint>;
  /** Normal range of the newest result (server); undefined = no reference range. */
  normal?: LabRange;
  /** More results exist than shown (server total). */
  total?: number;
}

type FhirLab = FhirObservation & {
  referenceRange?: Array<{ low?: { value?: number }; high?: { value?: number }; type?: { coding?: Array<{ code?: string }> } }>;
};

const conceptText = (c?: { text?: string; coding?: Array<{ display?: string }> }) => c?.text ?? c?.coding?.[0]?.display ?? '';

export function mapLabTrend(bundle: Bundle<FhirLab> | undefined, criticalCodes: Array<string>): LabTrend {
  const obs = (bundle?.entry ?? []).map((e) => e.resource).filter(Boolean) as Array<FhirLab>;
  const points: Array<TrendPoint> = obs
    .map((o) => {
      const v = o.valueQuantity?.value;
      const effective = o.effectiveDateTime ?? o.issued ?? '';
      const code = o.interpretation?.[0]?.coding?.[0]?.code;
      return {
        id: o.id,
        at: Date.parse(effective),
        effective,
        value: typeof v === 'number' ? String(v) : (o.valueString ?? conceptText(o.valueCodeableConcept)),
        ...(typeof v === 'number' && Number.isFinite(v) ? { numeric: v } : {}),
        unit: o.valueQuantity?.unit,
        level: flagLevel(code, criticalCodes),
      };
    })
    .filter((p) => Number.isFinite(p.at))
    .sort((a, b) => b.at - a.at);
  const newest = obs.find((o) => o.id === points[0]?.id);
  const rr = newest?.referenceRange?.find((r) => !r.type || r.type.coding?.some((c) => c.code === 'normal'));
  const lo = rr?.low?.value;
  const hi = rr?.high?.value;
  const normal = typeof lo === 'number' || typeof hi === 'number' ? { low: lo, high: hi } : undefined;
  return {
    name: newest ? conceptText(newest.code) : '',
    unit: points.find((p) => p.unit)?.unit,
    points,
    normal,
    total: bundle?.total,
  };
}

export function labTrendUrl(patientUuid: string, conceptUuid: string, opts: { all: boolean; months: number; max: number; now?: Date }) {
  const since = new Date((opts.now ?? new Date()).getTime());
  since.setMonth(since.getMonth() - opts.months);
  const date = opts.all ? '' : `&date=ge${since.toISOString().slice(0, 10)}`;
  return `${fhirBaseUrl}/Observation?patient=${patientUuid}&code=${conceptUuid}&_sort=-date&_count=${opts.all ? 100 : opts.max}${date}&_summary=data`;
}

/** Loaded only while a trend is open (patientUuid and conceptUuid set). */
export function useLabTrend(
  patientUuid: string | undefined,
  conceptUuid: string | undefined,
  opts: { all: boolean; months: number; max: number; criticalCodes: Array<string> },
) {
  return useTrackedSWR<Bundle<FhirLab>, LabTrend>(
    patientUuid && conceptUuid ? labTrendUrl(patientUuid, conceptUuid, opts) : null,
    (b) => mapLabTrend(b, opts.criticalCodes),
  );
}
