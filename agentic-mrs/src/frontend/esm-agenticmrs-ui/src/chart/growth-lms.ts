/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */

// TASK-0038 #5: WHO growth z-scores and centiles by the LMS method. Pure functions; every reference number (L, M, S
// rows, display cut-offs) comes from knowledgebase/clinical/growth-who.json. Display only: no diagnosis words.

export type GrowthIndicator = 'wfa' | 'lhfa' | 'bfa' | 'hcfa';
export type GrowthSex = 'M' | 'F';
/** [ageDays, L, M, S] */
export type LmsRow = [number, number, number, number];

export interface GrowthTables {
  status?: string;
  display: { show_under_years: number; low_centile: number; high_centile: number; extreme_z: number; chart_band_z: number };
  concepts?: { head_circumference?: { uuid?: string } };
  tables: Record<GrowthIndicator, Record<GrowthSex, Array<LmsRow>>>;
}

/** Weight and BMI use the WHO "restricted" z beyond ±3 SD (skewed tails); length/height and head circumference do not. */
const RESTRICTED: Record<GrowthIndicator, boolean> = { wfa: true, bfa: true, lhfa: false, hcfa: false };

/** L, M, S at an age in days, linear between the table's rows; undefined outside the table. */
export function lmsAt(rows: Array<LmsRow> | undefined, ageDays: number): { L: number; M: number; S: number } | undefined {
  if (!rows?.length || !Number.isFinite(ageDays) || ageDays < rows[0][0] || ageDays > rows[rows.length - 1][0]) {
    return undefined;
  }
  let i = 0;
  while (i < rows.length - 1 && rows[i + 1][0] <= ageDays) {
    i++;
  }
  const a = rows[i];
  const b = rows[Math.min(i + 1, rows.length - 1)];
  const f = b[0] === a[0] ? 0 : (ageDays - a[0]) / (b[0] - a[0]);
  return { L: a[1] + (b[1] - a[1]) * f, M: a[2] + (b[2] - a[2]) * f, S: a[3] + (b[3] - a[3]) * f };
}

/** Measurement at a given z (the WHO SD curves). */
export function valueAtZ({ L, M, S }: { L: number; M: number; S: number }, z: number): number {
  return L === 0 ? M * Math.exp(S * z) : M * Math.pow(1 + L * S * z, 1 / L);
}

/** LMS z-score (WHO 2006 ch. 7), with the restricted rule beyond ±3 for weight and BMI. */
export function lmsZ(x: number, lms: { L: number; M: number; S: number }, restricted: boolean): number {
  const { L, M, S } = lms;
  const z = L === 0 ? Math.log(x / M) / S : (Math.pow(x / M, L) - 1) / (L * S);
  if (!restricted || Math.abs(z) <= 3) {
    return z;
  }
  if (z > 3) {
    const sd3 = valueAtZ(lms, 3);
    return 3 + (x - sd3) / (sd3 - valueAtZ(lms, 2));
  }
  const sd3n = valueAtZ(lms, -3);
  return -3 + (x - sd3n) / (valueAtZ(lms, -2) - sd3n);
}

/** Standard normal CDF (Abramowitz & Stegun 7.1.26 erf, |error| < 1.5e-7). */
export function normalCdf(z: number): number {
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const erf = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return z >= 0 ? 0.5 * (1 + erf) : 0.5 * (1 - erf);
}

export function ageInDays(birthDate: string | undefined, at: string | Date | undefined): number | undefined {
  if (!birthDate || !at) {
    return undefined;
  }
  // calendar days between the two local dates (a reading's time of day does not move the age)
  const b = new Date(birthDate);
  const d = new Date(at);
  if (Number.isNaN(b.getTime()) || Number.isNaN(d.getTime())) {
    return undefined;
  }
  const utc = (x: Date) => Date.UTC(x.getFullYear(), x.getMonth(), x.getDate());
  const bUtc = /^\d{4}-\d{2}-\d{2}$/.test(birthDate) ? Date.UTC(+birthDate.slice(0, 4), +birthDate.slice(5, 7) - 1, +birthDate.slice(8, 10)) : utc(b);
  return Math.round((utc(d) - bUtc) / 86400000);
}

export function sexOf(gender: string | undefined): GrowthSex | undefined {
  const g = (gender ?? '').toLowerCase();
  return g === 'male' || g === 'm' ? 'M' : g === 'female' || g === 'f' ? 'F' : undefined;
}

export type GrowthFlag = 'low' | 'high' | 'extremeLow' | 'extremeHigh' | null;

export interface GrowthResult {
  indicator: GrowthIndicator;
  value: number;
  ageDays: number;
  z: number;
  /** 0–100 */
  centile: number;
  flag: GrowthFlag;
}

/** One measurement -> z, centile and the display flag (cut-offs from the knowledgebase). Undefined when the table has no row. */
export function growthResult(
  tables: GrowthTables,
  indicator: GrowthIndicator,
  sex: GrowthSex,
  ageDays: number,
  value: number,
): GrowthResult | undefined {
  const lms = lmsAt(tables.tables[indicator]?.[sex], ageDays);
  if (!lms || !Number.isFinite(value) || value <= 0) {
    return undefined;
  }
  const z = lmsZ(value, lms, RESTRICTED[indicator]);
  const centile = normalCdf(z) * 100;
  const d = tables.display;
  const flag: GrowthFlag =
    z < -d.extreme_z ? 'extremeLow' : z > d.extreme_z ? 'extremeHigh' : centile < d.low_centile ? 'low' : centile > d.high_centile ? 'high' : null;
  return { indicator, value, ageDays, z, centile, flag };
}

/** "42", "2.1", "<0.1", ">99.9": whole numbers in the middle, one decimal near the ends. */
export function formatCentile(c: number): string {
  if (c < 0.1) {
    return '<0.1';
  }
  if (c > 99.9) {
    return '>99.9';
  }
  if (c < 1 || c > 99) {
    return c.toFixed(1);
  }
  return String(Math.round(c));
}

/** "+0.4", "−1.2" (true minus sign). */
export function formatZ(z: number): string {
  const r = Math.round(z * 10) / 10;
  return r === 0 ? '0.0' : `${r > 0 ? '+' : '−'}${Math.abs(r).toFixed(1)}`;
}

/** English ordinal for the cut-off words ("3rd", "97th"). */
export function ordinal(n: number): string {
  const s = n % 100 >= 11 && n % 100 <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[n % 10] ?? 'th';
  return `${n}${s}`;
}

let cache: Promise<GrowthTables> | null = null;
/** The knowledgebase file as a lazy chunk (only charts of children load it). */
export function loadGrowthTables(): Promise<GrowthTables> {
  if (!cache) {
    cache = import(/* webpackChunkName: "growth-who" */ '../../../../../knowledgebase/clinical/growth-who.json').then(
      (m) => ((m as unknown as { default?: GrowthTables }).default ?? (m as unknown as GrowthTables)),
    );
    cache.catch(() => {
      cache = null;
    });
  }
  return cache;
}

/** Under the knowledgebase age (default 18 y) with a known sex and birth date. */
export function growthApplies(patient: { birthDate?: string; gender?: string } | undefined, underYears = 18, now: Date = new Date()): boolean {
  const days = ageInDays(patient?.birthDate, now);
  return days !== undefined && days >= 0 && days < underYears * 365.25 && sexOf(patient?.gender) !== undefined;
}
