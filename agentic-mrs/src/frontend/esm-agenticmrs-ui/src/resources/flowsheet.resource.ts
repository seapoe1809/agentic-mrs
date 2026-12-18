/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useState } from 'react';
import { fhirBaseUrl } from '@openmrs/esm-framework';
import type { AlertLevel } from '../components/alert.component';
import type { VitalsConceptConfig } from '../config-schema';
import type { Bundle, FhirObservation } from './fhir-types';
import { useTrackedSWR } from './use-tracked-swr';

// Vitals+ (TASK-0024). The field set is CONFIGURATION: knowledgebase/clinical/flowsheet-fields.json -> make kb-sync ->
// config `flowsheet`. This file only reads it, checks typed values against the configured min/max, adds up score
// items and fluid volumes (plain sums), and picks the configured band. No clinical number lives in this file.

export type FlowsheetFieldType = 'vital' | 'number' | 'choice' | 'score';
export type VitalFieldKey = Exclude<keyof VitalsConceptConfig, 'bmi'>;

export interface UnitOption {
  unit: string;
  concept: string;
  min: number;
  max: number;
  decimals: number;
}

export interface FlowsheetOption {
  value: number | string;
  label: string;
}

export interface FlowsheetField {
  id: string;
  type: FlowsheetFieldType;
  label?: string;
  vitalsKey?: VitalFieldKey;
  /** number: one or more units, each with its own concept and min/max. */
  unitOptions?: Array<UnitOption>;
  defaultUnit?: string;
  step?: number;
  io?: 'in' | 'out';
  summary?: boolean;
  /** choice / score */
  concept?: string;
  options?: Array<FlowsheetOption>;
  /** TASK-0027 vital: entry limits from the knowledgebase (research §5); the narrower of these and the server's absolute. */
  min?: number;
  max?: number;
  /** score: item prompt from the instrument (CIWA-Ar "Ask ..."), shown under the label. */
  prompt?: string;
  /** score: short component letter for display, e.g. "E" -> "GCS 13 (E3 V4 M6)". */
  abbr?: string;
  /** score: offers "NT" (not testable); any NT item = no total and no band (GCS official guidance). */
  notTestable?: boolean;
  /** number: "Are you sure?" above this value in one entry (I/O, research §5). */
  confirmAbove?: number;
  /** number: meter LO / HI buttons, stored as below / above the measurable range and treated as critical. */
  offScale?: { low: string; high: string; help?: string };
  /** TASK-0030 custom metric: the concept's own normal range (server data), shown as High / Low while typing. */
  normal?: { low?: number; high?: number };
  /** TASK-0038 #5: shown only for patients younger than this many whole months (head circumference: under 2 = 24). */
  maxAgeMonths?: number;
}

export interface ScoreBand {
  min: number;
  max: number;
  label: string;
  level: AlertLevel;
}

export interface FlowsheetScore {
  id: string;
  label: string;
  /** "GCS", "CIWA-Ar" */
  short?: string;
  /** Help under the total (CIWA-Ar "<10 usually no additional medication"): text only, never a rule. */
  help?: string;
  items: Array<string>;
  totalConcept?: string;
  groupConcept?: string;
  bands: Array<ScoreBand>;
  summary?: boolean;
}

export interface FlowsheetGroup {
  id: string;
  label: string;
  collapsed?: boolean;
  groupConcept?: string;
  balanceWindowHours?: number;
  summary?: boolean;
  fields: Array<FlowsheetField>;
  scores?: Array<FlowsheetScore>;
}

export interface FlowsheetPreset {
  id: string;
  label: string;
  locations: Array<string>;
  groups: Array<string>;
}

export interface BmiBand {
  min: number;
  label: string;
  level: AlertLevel;
}

/** TASK-0027 item 4: BMI category cut-offs per market (knowledgebase flowsheet-fields.json `bmi`). */
export interface BmiConfig {
  standardLabel: string;
  bands: Array<BmiBand>;
  adultAgeYears: number;
  warnBelow?: number;
  warnAbove?: number;
}

export interface FlowsheetConfig {
  status?: string;
  groups: Array<FlowsheetGroup>;
  presets: Array<FlowsheetPreset>;
  bmi?: BmiConfig;
  /** true when no knowledgebase config was found: the classic vitals screen. */
  fallback?: boolean;
}

/**
 * Entered values: field id -> number (vital/number/score) or answer concept (choice); `<id>:unit` -> chosen unit.
 * TASK-0027: a score item may be NT (not testable); a number field with offScale may be LO / HI (see OFF_SCALE).
 */
export type FlowsheetValues = Record<string, number | string>;

const VITAL_KEYS: Array<VitalFieldKey> = [
  'systolicBloodPressure',
  'diastolicBloodPressure',
  'pulse',
  'temperature',
  'respiratoryRate',
  'oxygenSaturation',
  'weight',
  'height',
];
const LEVELS: Array<AlertLevel> = ['critical', 'warning', 'info', 'success', 'neutral'];

const vitalField = (k: VitalFieldKey): FlowsheetField => ({ id: k, type: 'vital', vitalsKey: k });

/** No knowledgebase config: the vitals screen as it was before Vitals+ (TASK-0011). */
export const CLASSIC_FLOWSHEET: FlowsheetConfig = {
  fallback: true,
  presets: [],
  groups: [
    { id: 'vitals', label: '', fields: VITAL_KEYS.slice(0, 6).map(vitalField) },
    { id: 'biometrics', label: '', fields: VITAL_KEYS.slice(6).map(vitalField) },
  ],
};

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const str = (x: unknown) => (typeof x === 'string' ? x : undefined);

function normField(raw: unknown): FlowsheetField | null {
  if (!isObj(raw) || typeof raw.id !== 'string') {
    return null;
  }
  const type = raw.type as FlowsheetFieldType;
  const base = {
    id: raw.id,
    type,
    label: str(raw.label),
    summary: raw.summary === true,
    ...(isNum(raw.maxAgeMonths) && raw.maxAgeMonths > 0 ? { maxAgeMonths: raw.maxAgeMonths } : {}),
  };
  if (type === 'vital') {
    const limits = isNum(raw.min) && isNum(raw.max) && raw.min < raw.max ? { min: raw.min, max: raw.max } : {};
    return VITAL_KEYS.includes(raw.vitalsKey as VitalFieldKey)
      ? { ...base, vitalsKey: raw.vitalsKey as VitalFieldKey, ...limits }
      : null;
  }
  if (type === 'number') {
    const single = raw.concept
      ? [{ unit: raw.unit, concept: raw.concept, min: raw.min, max: raw.max, decimals: raw.decimals ?? 0 }]
      : [];
    const opts = (Array.isArray(raw.unitOptions) ? raw.unitOptions : single)
      .filter(
        (o): o is UnitOption =>
          isObj(o) && typeof o.concept === 'string' && typeof o.unit === 'string' && isNum(o.min) && isNum(o.max),
      )
      .map((o) => ({
        unit: o.unit,
        concept: o.concept,
        min: o.min,
        max: o.max,
        decimals: isNum(o.decimals) ? o.decimals : 0,
      }));
    if (!opts.length) {
      return null;
    }
    return {
      ...base,
      unitOptions: opts,
      defaultUnit: opts.some((o) => o.unit === raw.defaultUnit) ? (raw.defaultUnit as string) : opts[0].unit,
      step: isNum(raw.step) && raw.step > 0 ? raw.step : undefined,
      io: raw.io === 'in' || raw.io === 'out' ? raw.io : undefined,
      ...(isNum(raw.confirmAbove) ? { confirmAbove: raw.confirmAbove } : {}),
      ...(isObj(raw.offScale) && str(raw.offScale.low) && str(raw.offScale.high)
        ? { offScale: { low: str(raw.offScale.low)!, high: str(raw.offScale.high)!, help: str(raw.offScale.help) } }
        : {}),
    };
  }
  if (type === 'choice' || type === 'score') {
    const options = (Array.isArray(raw.options) ? raw.options : [])
      .filter(
        (o): o is FlowsheetOption => isObj(o) && (type === 'score' ? isNum(o.value) : typeof o.value === 'string'),
      )
      .map((o) => ({ value: o.value, label: str(o.label) ?? '' }));
    const extra =
      type === 'score'
        ? {
            ...(str(raw.prompt) ? { prompt: str(raw.prompt) } : {}),
            ...(str(raw.abbr) ? { abbr: str(raw.abbr) } : {}),
            ...(raw.notTestable === true ? { notTestable: true } : {}),
          }
        : {};
    return typeof raw.concept === 'string' && options.length >= 2 ? { ...base, concept: raw.concept, options, ...extra } : null;
  }
  return null;
}

/** Reads the generated config defensively; anything malformed is dropped (never guessed). */
export function normalizeFlowsheet(raw: unknown): FlowsheetConfig {
  if (!isObj(raw) || !Array.isArray(raw.groups) || !raw.groups.length) {
    return CLASSIC_FLOWSHEET;
  }
  const groups: Array<FlowsheetGroup> = [];
  for (const g of raw.groups) {
    if (!isObj(g) || typeof g.id !== 'string') {
      continue;
    }
    const fields = (Array.isArray(g.fields) ? g.fields : [])
      .map(normField)
      .filter((f): f is FlowsheetField => Boolean(f));
    const ids = new Set(fields.filter((f) => f.type === 'score').map((f) => f.id));
    const scores = (Array.isArray(g.scores) ? g.scores : [])
      .filter(
        (s): s is Record<string, unknown> =>
          isObj(s) && Array.isArray(s.items) && s.items.length > 0 && s.items.every((i) => ids.has(i as string)),
      )
      .map((s) => ({
        id: String(s.id),
        label: str(s.label) ?? String(s.id),
        ...(str(s.short) ? { short: str(s.short) } : {}),
        ...(str(s.help) ? { help: str(s.help) } : {}),
        items: s.items as Array<string>,
        totalConcept: str(s.totalConcept),
        groupConcept: str(s.groupConcept),
        summary: s.summary === true,
        bands: (Array.isArray(s.bands) ? s.bands : [])
          .filter((b): b is ScoreBand => isObj(b) && isNum(b.min) && isNum(b.max) && typeof b.label === 'string')
          .map((b) => ({
            min: b.min,
            max: b.max,
            label: b.label,
            level: LEVELS.includes(b.level) ? b.level : 'neutral',
          })),
      }));
    if (fields.length) {
      groups.push({
        id: g.id,
        label: str(g.label) ?? g.id,
        collapsed: g.collapsed === true,
        groupConcept: str(g.groupConcept),
        balanceWindowHours: isNum(g.balanceWindowHours) ? g.balanceWindowHours : undefined,
        summary: g.summary === true,
        fields,
        scores,
      });
    }
  }
  if (!groups.length) {
    return CLASSIC_FLOWSHEET;
  }
  const presets = (Array.isArray(raw.presets) ? raw.presets : [])
    .filter(
      (p): p is FlowsheetPreset =>
        isObj(p) && typeof p.id === 'string' && Array.isArray(p.locations) && Array.isArray(p.groups),
    )
    .map((p) => ({ id: p.id, label: str(p.label) ?? p.id, locations: p.locations, groups: p.groups }));
  const bmi = normalizeBmi(raw.bmi);
  return { status: str(raw.status), groups, presets, ...(bmi ? { bmi } : {}) };
}

/** The active market's BMI cut-offs; undefined (no category shown) when the config is missing or malformed. */
export function normalizeBmi(raw: unknown): BmiConfig | undefined {
  if (!isObj(raw) || !isObj(raw.standards) || typeof raw.activeStandard !== 'string') {
    return undefined;
  }
  const sd = raw.standards[raw.activeStandard];
  if (!isObj(sd) || !Array.isArray(sd.bands)) {
    return undefined;
  }
  const bands = sd.bands
    .filter((b): b is BmiBand => isObj(b) && isNum(b.min) && typeof b.label === 'string')
    .map((b) => ({ min: b.min, label: b.label, level: LEVELS.includes(b.level) ? b.level : 'neutral' }))
    .sort((a, b) => a.min - b.min);
  if (!bands.length) {
    return undefined;
  }
  return {
    standardLabel: str(sd.label) ?? raw.activeStandard,
    bands,
    adultAgeYears: isNum(raw.adultAgeYears) ? raw.adultAgeYears : 18,
    warnBelow: isNum(raw.warnBelow) ? raw.warnBelow : undefined,
    warnAbove: isNum(raw.warnAbove) ? raw.warnAbove : undefined,
  };
}

/** BMI = kg / m², one decimal (LOINC 39156-5). Undefined without both numbers. */
export function computeBmi(weightKg: number | undefined, heightCm: number | undefined): number | undefined {
  if (!isNum(weightKg) || !isNum(heightCm) || weightKg <= 0 || heightCm <= 0) {
    return undefined;
  }
  const m = heightCm / 100;
  return Math.round((weightKg / (m * m)) * 10) / 10;
}

export function bmiBand(cfg: BmiConfig | undefined, bmi: number): BmiBand | undefined {
  if (!cfg) {
    return undefined;
  }
  return [...cfg.bands].reverse().find((b) => bmi >= b.min);
}

/** Whole years from an ISO birth date. */
export function ageYears(birthDate: string | undefined, now: Date = new Date()): number | undefined {
  if (!birthDate) {
    return undefined;
  }
  const b = new Date(birthDate);
  if (Number.isNaN(b.getTime())) {
    return undefined;
  }
  let y = now.getFullYear() - b.getFullYear();
  const m = now.getMonth() - b.getMonth();
  if (m < 0 || (m === 0 && now.getDate() < b.getDate())) {
    y -= 1;
  }
  return y;
}

/** Whole months from an ISO birth date (undefined when unknown). */
export function ageMonths(birthDate: string | undefined, now: Date = new Date()): number | undefined {
  if (!birthDate) {
    return undefined;
  }
  const b = new Date(birthDate);
  if (Number.isNaN(b.getTime())) {
    return undefined;
  }
  let m = (now.getFullYear() - b.getFullYear()) * 12 + now.getMonth() - b.getMonth();
  if (now.getDate() < b.getDate()) {
    m -= 1;
  }
  return m;
}

/**
 * TASK-0038 #5: drop fields with an age limit (`maxAgeMonths`) the patient is past. Unknown age = field hidden (the
 * rule is "only for children under N months"); groups left with no field are dropped.
 */
export function fieldsForAge(groups: Array<FlowsheetGroup>, birthDate: string | undefined, now: Date = new Date()): Array<FlowsheetGroup> {
  if (!groups.some((g) => g.fields.some((f) => f.maxAgeMonths !== undefined))) {
    return groups;
  }
  const months = ageMonths(birthDate, now);
  const keep = (f: FlowsheetField) => f.maxAgeMonths === undefined || (months !== undefined && months >= 0 && months < f.maxAgeMonths);
  return groups.map((g) => (g.fields.every(keep) ? g : { ...g, fields: g.fields.filter(keep) })).filter((g) => g.fields.length > 0);
}

/** Per-location preset (optional): at a listed location only the preset's groups are shown. */
export function applyPreset(
  config: FlowsheetConfig,
  locationUuid?: string,
): { groups: Array<FlowsheetGroup>; preset?: FlowsheetPreset } {
  const preset = locationUuid ? config.presets.find((p) => p.locations.includes(locationUuid)) : undefined;
  if (!preset) {
    return { groups: config.groups };
  }
  const groups = config.groups.filter((g) => preset.groups.includes(g.id));
  return groups.length ? { groups, preset } : { groups: config.groups };
}

export function unitOptionFor(field: FlowsheetField, unit?: string): UnitOption | undefined {
  return field.unitOptions?.find((o) => o.unit === (unit ?? field.defaultUnit)) ?? field.unitOptions?.[0];
}

export type EntryIssue = 'nan' | 'not-whole' | 'too-many-decimals' | 'out-of-range';

/** Entry check for a configured number field against the configured min/max and decimals. */
export function checkEntry(n: number, opt: UnitOption): EntryIssue | undefined {
  if (!Number.isFinite(n)) {
    return 'nan';
  }
  if (opt.decimals === 0 && !Number.isInteger(n)) {
    return 'not-whole';
  }
  if (opt.decimals > 0 && Math.round(n * 10 ** opt.decimals) !== n * 10 ** opt.decimals) {
    return 'too-many-decimals';
  }
  return n < opt.min || n > opt.max ? 'out-of-range' : undefined;
}

/** Score item value meaning "not testable" (GCS: intubated, eyes swollen shut, paralysed). */
export const NOT_TESTABLE = 'NT';
/** Off-scale meter readings for a number field with `offScale` (glucometer "LO" / "HI"). */
export const OFF_SCALE = { low: 'LO', high: 'HI' } as const;

export interface ScoreResult {
  /** Items answered (a number or NT). */
  scored: number;
  of: number;
  /** Only when every item has a number: a partial sum is never shown as a total, and any NT means no total. */
  total?: number;
  band?: ScoreBand;
  /** Item ids recorded as not testable. */
  nt: Array<string>;
}

// SEC[P3|INPUT|SEC-1190]: GCS / CIWA-Ar totals are computed here and saved as their own obs, and min/max checks for the Vitals+ concepts (I/O, glucose, score items) run only on the phone: the Initializer CSV sets no absolute ranges and the server never recomputes a total, so any REST client with Add Observations can store an inconsistent total or out-of-range value; add concept absolute ranges and a server-side total check before production
export function scoreResult(score: FlowsheetScore, values: FlowsheetValues): ScoreResult {
  const nums = score.items.map((i) => values[i]).filter(isNum);
  const nt = score.items.filter((i) => values[i] === NOT_TESTABLE);
  const complete = nums.length === score.items.length;
  const total = complete ? nums.reduce((a, b) => a + b, 0) : undefined;
  return {
    scored: nums.length + nt.length,
    of: score.items.length,
    total,
    band: total === undefined ? undefined : bandFor(score, total),
    nt,
  };
}

/** "E3 V4 M6", "E2 V NT M5" (items without a letter are left out; unanswered = "–"). */
export function scoreComponents(score: FlowsheetScore, fields: Array<FlowsheetField>, values: FlowsheetValues): string {
  return score.items
    .map((id) => fields.find((f) => f.id === id))
    .filter((f): f is FlowsheetField => Boolean(f?.abbr))
    .map((f) => {
      const v = values[f.id];
      return v === NOT_TESTABLE ? `${f.abbr} NT` : isNum(v) ? `${f.abbr}${v}` : `${f.abbr}–`;
    })
    .join(' ');
}

export function bandFor(score: Pick<FlowsheetScore, 'bands'>, total: number): ScoreBand | undefined {
  return score.bands.find((b) => total >= b.min && total <= b.max);
}

export interface IoTotals {
  intake: number;
  output: number;
  balance: number;
}

/** Plain sums of the window's earlier volumes plus this entry. */
export function ioTotals(fields: Array<FlowsheetField>, values: FlowsheetValues, earlier?: IoTotals): IoTotals {
  let intake = earlier?.intake ?? 0;
  let output = earlier?.output ?? 0;
  for (const f of fields) {
    const v = values[f.id];
    if (f.io && isNum(v)) {
      if (f.io === 'in') {
        intake += v;
      } else {
        output += v;
      }
    }
  }
  return { intake, output, balance: intake - output };
}

type ObsExtra = { interpretation?: 'OFF_SCALE_LOW' | 'OFF_SCALE_HIGH'; comment?: string };
export type ObsInput =
  | ({ concept: string; value: number | string } & ObsExtra)
  | ({ concept: string; groupMembers: Array<{ concept: string; value: number | string } & ObsExtra> } & ObsExtra);

/**
 * Obs for the configured (non-vital) fields: plain obs, or one obs group per group/score concept.
 * A score total is added only when every item is scored.
 */
export function buildFlowsheetObs(groups: Array<FlowsheetGroup>, values: FlowsheetValues): Array<ObsInput> {
  const out: Array<ObsInput> = [];
  for (const g of groups) {
    const inScore = new Set((g.scores ?? []).flatMap((s) => s.items));
    const loose: Array<{ concept: string; value: number | string } & ObsExtra> = [];
    for (const f of g.fields) {
      const v = values[f.id];
      if (f.type === 'vital' || inScore.has(f.id) || v === undefined || v === '') {
        continue;
      }
      const opt = f.type === 'number' ? unitOptionFor(f, values[`${f.id}:unit`] as string) : undefined;
      const concept = f.type === 'number' ? opt?.concept : f.concept;
      if (concept && f.offScale && opt && (v === OFF_SCALE.low || v === OFF_SCALE.high)) {
        // TASK-0027: the meter's LO / HI. The value is the measurable limit; the interpretation says it is beyond it
        // (fhir2 shows "<" / ">"), and the comment keeps what the meter showed.
        const low = v === OFF_SCALE.low;
        loose.push({
          concept,
          value: low ? opt.min : opt.max,
          interpretation: low ? 'OFF_SCALE_LOW' : 'OFF_SCALE_HIGH',
          comment: `${low ? f.offScale.low : f.offScale.high}: ${low ? 'below' : 'above'} measurable range (${low ? '<' : '>'} ${low ? opt.min : opt.max} ${opt.unit})`,
        });
      } else if (concept && (f.type !== 'number' || isNum(v))) {
        loose.push({ concept, value: v });
      }
    }
    if (loose.length) {
      if (g.groupConcept) {
        out.push({ concept: g.groupConcept, groupMembers: loose });
      } else {
        out.push(...loose);
      }
    }
    for (const s of g.scores ?? []) {
      const members = s.items
        .map((id) => ({ f: g.fields.find((x) => x.id === id), v: values[id] }))
        .filter((x): x is { f: FlowsheetField; v: number } => Boolean(x.f?.concept) && isNum(x.v))
        .map(({ f, v }) => ({ concept: f.concept!, value: v }));
      if (!members.length) {
        continue;
      }
      const r = scoreResult(s, values);
      if (r.total !== undefined && s.totalConcept) {
        members.push({ concept: s.totalConcept, value: r.total });
      }
      // TASK-0027 GCS NT: no number is stored for a not-testable item and no total; the group obs says which items
      // were NT (existing concepts only; a coded NT answer would need a new concept, see DEFERRED.md)
      const ntWords = r.nt.map((id) => g.fields.find((f) => f.id === id)?.abbr ?? id);
      if (s.groupConcept) {
        out.push({ concept: s.groupConcept, groupMembers: members, ...(ntWords.length ? { comment: `NT: ${ntWords.join(' ')}` } : {}) });
      } else {
        out.push(...members);
      }
    }
  }
  return out;
}

/** Assistant draft keys that are flowsheet field ids (contract: glucose and fluid volumes). */
export function draftFlowsheetValues(
  draft: Record<string, unknown> | undefined,
  groups: Array<FlowsheetGroup>,
): FlowsheetValues {
  const out: FlowsheetValues = {};
  const numberFields = new Set(
    groups
      .flatMap((g) => g.fields)
      .filter((f) => f.type === 'number')
      .map((f) => f.id),
  );
  for (const [k, v] of Object.entries(draft ?? {})) {
    if (numberFields.has(k) && isNum(v)) {
      out[k] = v;
    }
  }
  return out;
}

// ---------------- reads (summary tiles + 24 h balance) ----------------

const conceptOf = (o: FhirObservation) => o.code?.coding?.find((c) => !c.system)?.code;
const entries = (b?: Bundle<FhirObservation>) =>
  (b?.entry ?? []).map((e) => e.resource).filter(Boolean) as Array<FhirObservation>;

export function mapIoHistory(bundle: Bundle<FhirObservation> | undefined, fields: Array<FlowsheetField>): IoTotals {
  const dir = new Map<string, 'in' | 'out'>();
  for (const f of fields) {
    for (const o of f.io ? (f.unitOptions ?? []) : []) {
      dir.set(o.concept, f.io!);
    }
  }
  let intake = 0;
  let output = 0;
  for (const o of entries(bundle)) {
    const d = dir.get(conceptOf(o) ?? '');
    const v = o.valueQuantity?.value;
    if (d && isNum(v)) {
      d === 'in' ? (intake += v) : (output += v);
    }
  }
  return { intake, output, balance: intake - output };
}

/** Earlier fluid volumes inside the balance window (window start fixed when the screen opens). */
export function useIoHistory(patientUuid: string, group: FlowsheetGroup | undefined, now?: Date) {
  const [since] = useState(() =>
    new Date((now ?? new Date()).getTime() - (group?.balanceWindowHours ?? 24) * 3600_000).toISOString(),
  );
  const fields = group?.fields ?? [];
  const codes = fields.flatMap((f) => (f.io ? (f.unitOptions ?? []) : [])).map((o) => o.concept);
  return useTrackedSWR<Bundle<FhirObservation>, IoTotals>(
    patientUuid && codes.length
      ? `${fhirBaseUrl}/Observation?patient=${patientUuid}&code=${codes.join(',')}&date=ge${since}&_count=200&_summary=data`
      : null,
    (b) => mapIoHistory(b, fields),
  );
}

export interface FlowsheetTile {
  key: string;
  label: string;
  value: string;
  unit?: string;
  band?: ScoreBand;
  effective?: string;
  /** I/O balance tile: the window it covers. */
  windowHours?: number;
  /** TASK-0027: score components under the total ("E3 V4 M6"). */
  detail?: string;
}

/** Summary tiles: configured `summary` fields and scores (latest value) and the I/O balance over the window. */
export function mapFlowsheetLatest(
  bundle: Bundle<FhirObservation> | undefined,
  config: FlowsheetConfig,
  now: Date = new Date(),
): Array<FlowsheetTile> {
  const obs = entries(bundle);
  const latest = (concepts: Array<string>) =>
    obs.find((o) => concepts.includes(conceptOf(o) ?? '') && isNum(o.valueQuantity?.value));
  const tiles: Array<FlowsheetTile> = [];
  for (const g of config.groups) {
    for (const f of g.fields) {
      if (f.summary && f.type === 'number' && !f.io) {
        const o = latest((f.unitOptions ?? []).map((u) => u.concept));
        if (o) {
          const unit = f.unitOptions?.find((u) => u.concept === conceptOf(o))?.unit ?? o.valueQuantity?.unit;
          const code = o.interpretation?.[0]?.coding?.[0]?.code;
          const off = f.offScale && (code === '<' || code === '>') ? code : undefined;
          tiles.push({
            key: f.id,
            label: f.label ?? f.id,
            // TASK-0027: a meter LO / HI reads as such (never as the limit number) and is critical
            value: off ? (off === '<' ? f.offScale!.low : f.offScale!.high) : String(o.valueQuantity!.value),
            unit: off ? undefined : unit,
            effective: o.effectiveDateTime,
            ...(off
              ? { band: { min: 0, max: 0, level: 'critical' as const, label: off === '<' ? 'Below meter range' : 'Above meter range' } }
              : {}),
          });
        }
      }
    }
    for (const s of g.scores ?? []) {
      const o = s.summary && s.totalConcept ? latest([s.totalConcept]) : undefined;
      if (o) {
        const total = o.valueQuantity!.value as number;
        // components recorded at the same time as the total ("E3 V4 M6")
        const same: FlowsheetValues = {};
        for (const id of s.items) {
          const f = g.fields.find((x) => x.id === id);
          const item = obs.find((x) => conceptOf(x) === f?.concept && x.effectiveDateTime === o.effectiveDateTime);
          if (isNum(item?.valueQuantity?.value)) {
            same[id] = item!.valueQuantity!.value!;
          }
        }
        const detail = scoreComponents(s, g.fields, same);
        tiles.push({
          key: s.id,
          label: s.label,
          value: String(total),
          band: bandFor(s, total),
          effective: o.effectiveDateTime,
          ...(detail && Object.keys(same).length ? { detail } : {}),
        });
      }
    }
    if (g.summary && g.fields.some((f) => f.io)) {
      const hours = g.balanceWindowHours ?? 24;
      const since = new Date(now.getTime() - hours * 3600_000).getTime();
      const inWindow = {
        resourceType: 'Bundle' as const,
        entry: (bundle?.entry ?? []).filter((e) => Date.parse(e.resource?.effectiveDateTime ?? '') >= since),
      };
      const io = mapIoHistory(inWindow, g.fields);
      if (io.intake || io.output) {
        const unit = g.fields.find((f) => f.io)?.unitOptions?.[0]?.unit;
        tiles.push({
          key: g.id,
          label: g.label,
          value: `${io.balance > 0 ? '+' : ''}${io.balance}`,
          unit,
          windowHours: hours,
        });
      }
    }
  }
  return tiles;
}

export function summaryConcepts(config: FlowsheetConfig): Array<string> {
  const out = new Set<string>();
  for (const g of config.groups) {
    for (const f of g.fields) {
      if ((f.summary && f.type === 'number') || (g.summary && f.io)) {
        (f.unitOptions ?? []).forEach((u) => out.add(u.concept));
      }
    }
    for (const s of (g.scores ?? []).filter((x) => x.summary && x.totalConcept)) {
      out.add(s.totalConcept!);
      // components for "GCS 13 (E3 V4 M6)"
      s.items.map((id) => g.fields.find((f) => f.id === id)).forEach((f) => f?.abbr && f.concept && out.add(f.concept));
    }
  }
  return [...out];
}

/** The summary's flowsheet-tiles read (null = nothing to read). BUG-0140: also sent in the summary's step 1. */
export function flowsheetLatestUrl(patientUuid: string | undefined, config: FlowsheetConfig): string | null {
  const codes = config.fallback ? [] : summaryConcepts(config);
  return patientUuid && codes.length
    ? `${fhirBaseUrl}/Observation?patient=${patientUuid}&code=${codes.join(',')}&_sort=-date&_count=100&_summary=data`
    : null;
}

export function useFlowsheetLatest(patientUuid: string | undefined, config: FlowsheetConfig) {
  return useTrackedSWR<Bundle<FhirObservation>, Array<FlowsheetTile>>(flowsheetLatestUrl(patientUuid, config), (b) => mapFlowsheetLatest(b, config));
}
