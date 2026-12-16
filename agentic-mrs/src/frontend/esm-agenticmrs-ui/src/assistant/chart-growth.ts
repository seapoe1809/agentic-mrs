/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import {
  type GrowthIndicator,
  type GrowthTables,
  ageInDays,
  formatCentile,
  formatZ,
  growthResult,
  ordinal,
  sexOf,
} from '../chart/growth-lms';
import type { VitalsSummary } from '../resources/patient-summary.resource';

// TASK-0039 #13: the chart assistant knows the child's growth. The same WHO centiles the Growth card shows
// (chart/growth-lms.ts, knowledgebase/clinical/growth-who.json) as plain lines: they go to the gateway with the chart
// (as vitals rows, so look-ups see them) and answer "is his growth normal?" on the phone, with a link to Growth.
// Display only: no new rule; the cut-off words come from the knowledgebase (display.low_centile / high_centile).

export interface GrowthLine {
  indicator: GrowthIndicator;
  /** "Length-for-age" */
  measure: string;
  value: string;
  unit?: string;
  date?: string;
  centile: string;
  z: string;
  /** "below 3rd centile" / "above +3 SD"; '' = inside the cut-offs. */
  flag: string;
}

const MEASURE: Record<GrowthIndicator, (days: number) => string> = {
  wfa: () => 'Weight-for-age',
  lhfa: (d) => (d < 730 ? 'Length-for-age' : 'Height-for-age'),
  bfa: () => 'BMI-for-age',
  hcfa: () => 'Head circumference-for-age',
};

/** Latest weight, length/height and BMI as WHO centile lines (children with a known sex and birth date only). */
export function growthLines(
  tables: GrowthTables | undefined,
  patient: { birthDate?: string; gender?: string } | undefined,
  vitals: VitalsSummary | undefined,
): Array<GrowthLine> {
  const sex = sexOf(patient?.gender);
  if (!tables || !sex || !patient?.birthDate || !vitals) {
    return [];
  }
  const l = vitals.latest;
  const readings: Array<[GrowthIndicator, typeof l.weight]> = [
    ['wfa', l.weight],
    ['lhfa', l.height],
    ['bfa', l.bmi],
  ];
  const out: Array<GrowthLine> = [];
  for (const [ind, o] of readings) {
    const v = o ? Number(o.value) : NaN;
    const days = o ? ageInDays(patient.birthDate, o.effective) : undefined;
    if (!o || !Number.isFinite(v) || days === undefined) {
      continue;
    }
    const r = growthResult(tables, ind, sex, days, v);
    if (!r) {
      continue;
    }
    const d = tables.display;
    const flag =
      r.flag === 'low'
        ? `below ${ordinal(d.low_centile)} centile`
        : r.flag === 'high'
          ? `above ${ordinal(d.high_centile)} centile`
          : r.flag === 'extremeLow'
            ? `below -${d.extreme_z} SD`
            : r.flag === 'extremeHigh'
              ? `above +${d.extreme_z} SD`
              : '';
    out.push({
      indicator: ind,
      measure: MEASURE[ind](days),
      value: o.value,
      ...(o.unit ? { unit: o.unit } : {}),
      ...(o.effective ? { date: o.effective.slice(0, 10) } : {}),
      centile: formatCentile(r.centile),
      z: formatZ(r.z),
      flag,
    });
  }
  return out;
}

/** "Length-for-age 72 cm: centile 2, z −2.1 (below 3rd centile)". */
export function growthLineText(g: GrowthLine): string {
  return `${g.measure} ${g.value}${g.unit ? ` ${g.unit}` : ''}: centile ${g.centile}, z ${g.z}${g.flag ? ` (${g.flag})` : ''}`;
}

const GROWTH_Q =
  /\b(?:growth|growing|centiles?|percentiles?|z[- ]?scores?|stunt(?:ed|ing)?|wasting|underweight|failure to thrive|weight[- ]for[- ]age|length[- ]for[- ]age|height[- ]for[- ]age)\b/i;

/** "Is his growth normal?", "how is she growing", "weight-for-age?" (a question, not an order). */
export function isGrowthQuestion(message: string): boolean {
  const m = (message ?? '').trim();
  return m.length > 0 && m.length <= 160 && GROWTH_Q.test(m) && !/\b(?:record|add|save|order|prescribe)\b/i.test(m);
}
