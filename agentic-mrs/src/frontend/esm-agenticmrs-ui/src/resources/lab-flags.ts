/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import type { FlagLevel } from '../components/clinical-value.component';

// Lab flag while typing (TASK-0027 item 1; owner 2026-12-06; docs/research/2026-12-06-clinical-standards.md §1).
// The ranges are the SERVER's (/conceptreferencerange for this patient, synced from knowledgebase/labs/
// reference-ranges.json, or the concept's own). Nothing here holds a clinical number. The server still sets the
// interpretation when the result is saved; if the two disagree the screens show the server's.
//
// Precedence: outside absolute = impossible (blocked) → at/beyond critical = critical → beyond normal = high/low →
// normal. Normal limits are inclusive (value = upper normal is Normal); critical limits are inclusive of critical
// (value = critical limit is Critical, the safer side). One-sided ranges flag only the side that exists. No normal
// and no critical range = "No reference range", never an invented one.

export interface LabRange {
  low?: number;
  high?: number;
}

export interface LabRanges {
  normal: LabRange;
  critical: LabRange;
  absolute: LabRange;
}

export type EntryFlag = 'impossible-low' | 'impossible-high' | 'critical-low' | 'critical-high' | 'low' | 'high' | 'normal' | 'no-range';

const has = (x: number | undefined): x is number => typeof x === 'number' && Number.isFinite(x);

export const hasRange = (r: LabRange | undefined) => Boolean(r && (has(r.low) || has(r.high)));

export function interpretLabValue(value: number, r: LabRanges): EntryFlag {
  if (has(r.absolute.low) && value < r.absolute.low) {
    return 'impossible-low';
  }
  if (has(r.absolute.high) && value > r.absolute.high) {
    return 'impossible-high';
  }
  if (has(r.critical.high) && value >= r.critical.high) {
    return 'critical-high';
  }
  if (has(r.critical.low) && value <= r.critical.low) {
    return 'critical-low';
  }
  if (!hasRange(r.normal)) {
    return 'no-range';
  }
  if (has(r.normal.high) && value > r.normal.high) {
    return 'high';
  }
  if (has(r.normal.low) && value < r.normal.low) {
    return 'low';
  }
  return 'normal';
}

/** HL7 v3 ObservationInterpretation code for a flag (what fhir2 shows after save). */
export function interpretationCode(f: EntryFlag): string | undefined {
  return (
    {
      'critical-high': 'HH',
      'critical-low': 'LL',
      high: 'H',
      low: 'L',
      normal: 'N',
    } as Partial<Record<EntryFlag, string>>
  )[f];
}

/** Display level for a flag (impossible values are an entry error, not a flag). */
export function entryFlagLevel(f: EntryFlag): FlagLevel {
  return f === 'critical-high' || f === 'critical-low' || f === 'high' || f === 'low' || f === 'normal' ? f : 'none';
}

/** Arrow paired with the word (never colour alone; double arrow = critical). */
export function flagSymbol(level: FlagLevel): string {
  switch (level) {
    case 'critical-high':
      return '↑↑';
    case 'critical-low':
      return '↓↓';
    case 'high':
      return '↑';
    case 'low':
      return '↓';
    case 'critical':
      return '!!';
    case 'abnormal':
      return '!';
    default:
      return '';
  }
}

/** "3.5–5.1", "≥ 3.5", "≤ 600" or "" (a one-sided range is written one-sided). */
export function rangeText(r: LabRange | undefined): string {
  if (!r) {
    return '';
  }
  const lo = has(r.low) ? r.low : undefined;
  const hi = has(r.high) ? r.high : undefined;
  return lo !== undefined && hi !== undefined ? `${lo}–${hi}` : lo !== undefined ? `≥ ${lo}` : hi !== undefined ? `≤ ${hi}` : '';
}

/** Rolling window for "open" critical results (BUG-0005): ISO start of the last `hours` hours. */
export function windowStart(hours: number, now: Date = new Date()): Date {
  return new Date(now.getTime() - Math.max(1, hours) * 3600_000);
}

export const inWindow = (effective: string | undefined, hours: number, now: Date = new Date()) =>
  Boolean(effective) && Date.parse(effective!) >= windowStart(hours, now).getTime();
