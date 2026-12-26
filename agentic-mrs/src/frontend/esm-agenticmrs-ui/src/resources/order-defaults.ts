/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { restBaseUrl } from '@openmrs/esm-framework';
import kbOrderDefaults from '../../../../../knowledgebase/clinical/order-defaults.json';
import { type CodedOption, type DrugItem, type OrderEntryConfig, matchOption } from './orders.resource';
import { useTrackedSWR } from './use-tracked-swr';

// BUG-0078: one-tap choices and drug-record prefill for the medicine form. Content: knowledgebase/clinical/order-defaults.json
// (bundled). Deterministic look-ups only: a dosage form the server also lists as a unit, a form -> route row from the
// knowledgebase, shortlists of the server's own options. No dose or frequency is ever chosen here; order sentences are
// knowledgebase content (clinical sign-off) and are only offered as chips the clinician taps.

export interface OrderSentence {
  /** Drug uuid, or drug concept (CIEL code or uuid): which medicine the sentence is for. */
  drug?: string;
  concept?: string;
  label?: string;
  dose: number;
  doseUnit: string;
  route?: string;
  frequency: string;
  duration?: number;
  durationUnit?: string;
  asNeeded?: boolean;
}

export interface OrderDefaults {
  status?: string;
  /** Dosage form (CIEL code or uuid; `formName` for drugs whose form comes without a uuid) -> route. */
  formRoutes: Array<{ form: string; formName?: string; route: string }>;
  chips: {
    doseUnits: Array<string>;
    routes: Array<string>;
    frequencies: Array<string>;
    durations: Array<{ value: number; unit: string }>;
    durationUnits: Array<string>;
    dispensingUnits: Array<string>;
  };
  sentences: Array<OrderSentence>;
  /** TASK-0089 (DRAFT, not clinically approved): the large-count dose notice. Absent (missing or invalid) = off. */
  largeCount?: { max: number; forms: Array<string> };
}

const strs = (x: unknown): Array<string> =>
  Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string' && s.trim() !== '').map((s) => s.trim()) : [];
const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x > 0 ? x : undefined);

/** The knowledgebase file (snake_case) -> the form's shape. Bad rows are dropped, never guessed. */
export function normaliseOrderDefaults(raw: unknown): OrderDefaults {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const c = (r.chips && typeof r.chips === 'object' ? r.chips : {}) as Record<string, unknown>;
  const lc = (r.large_count_notice && typeof r.large_count_notice === 'object' ? r.large_count_notice : {}) as Record<string, unknown>;
  const maxPerDose = num(lc.max_per_dose);
  const countedForms = strs(lc.forms);
  const rows = (x: unknown) => (Array.isArray(x) ? x.filter((y) => y && typeof y === 'object') : []) as Array<Record<string, unknown>>;
  return {
    status: typeof r.status === 'string' ? r.status : undefined,
    formRoutes: rows(r.form_routes)
      .filter((x) => typeof x.form === 'string' && typeof x.route === 'string')
      .map((x) => ({
        form: String(x.form),
        ...(typeof x.form_name === 'string' ? { formName: x.form_name } : {}),
        route: String(x.route),
      })),
    chips: {
      doseUnits: strs(c.dose_units),
      routes: strs(c.routes),
      frequencies: strs(c.frequencies),
      durations: rows(c.durations)
        .filter((x) => num(x.value) && typeof x.unit === 'string')
        .map((x) => ({ value: num(x.value)!, unit: String(x.unit) })),
      durationUnits: strs(c.duration_units),
      dispensingUnits: strs(c.dispensing_units),
    },
    ...(maxPerDose && countedForms.length ? { largeCount: { max: maxPerDose, forms: countedForms } } : {}),
    sentences: rows(r.order_sentences)
      .filter((x) => num(x.dose) && typeof x.dose_unit === 'string' && typeof x.frequency === 'string' && (x.drug || x.concept))
      .map((x) => ({
        ...(typeof x.drug === 'string' ? { drug: x.drug } : {}),
        ...(typeof x.concept === 'string' ? { concept: x.concept } : {}),
        ...(typeof x.label === 'string' ? { label: x.label } : {}),
        dose: num(x.dose)!,
        doseUnit: String(x.dose_unit),
        ...(typeof x.route === 'string' ? { route: x.route } : {}),
        frequency: String(x.frequency),
        ...(num(x.duration) && typeof x.duration_unit === 'string'
          ? { duration: num(x.duration)!, durationUnit: String(x.duration_unit) }
          : {}),
        ...(x.as_needed === true ? { asNeeded: true } : {}),
      })),
  };
}

/** The bundled knowledgebase defaults (knowledgebase/clinical/order-defaults.json). */
export const KB_ORDER_DEFAULTS: OrderDefaults = normaliseOrderDefaults(kbOrderDefaults);

/** CIEL code -> the server's concept uuid ("1513" -> "1513AAAA…", 36 characters). */
const ciel = (code: string) => `${code}${'A'.repeat(Math.max(0, 36 - code.length))}`;

/** One knowledgebase reference (CIEL code, uuid or the server's name) -> the server's option, or undefined. */
export function resolveOption(ref: string | undefined, list: Array<CodedOption>): CodedOption | undefined {
  const r = (ref ?? '').trim();
  if (!r) {
    return undefined;
  }
  if (/^\d+$/.test(r)) {
    return list.find((o) => o.uuid === ciel(r));
  }
  return list.find((o) => o.uuid === r) ?? matchOption(r, list);
}

/** A shortlist of the server's options, in the knowledgebase's order (unknown entries skipped, no duplicates). */
export function resolveOptions(refs: Array<string>, list: Array<CodedOption>): Array<CodedOption> {
  const out: Array<CodedOption> = [];
  for (const r of refs) {
    const o = resolveOption(r, list);
    if (o && !out.some((x) => x.uuid === o.uuid)) {
      out.push(o);
    }
  }
  return out;
}

/** The drug's dosage form as one of the server's units (same concept, else the same name), or undefined. */
export function formAsUnit(drug: DrugItem, list: Array<CodedOption>): CodedOption | undefined {
  return (drug.formUuid ? list.find((o) => o.uuid === drug.formUuid) : undefined) ?? matchOption(drug.form, list);
}

export interface DrugPrefill {
  doseUnits?: CodedOption;
  route?: CodedOption;
  quantityUnits?: CodedOption;
}

/**
 * A single-amount strength ("500mg", "500 mg", "2.5 ml", "1 g") as its number and unit word, or undefined. Ratios
 * ("250mg/5ml") and combinations ("500 mg + 125 mg") are not read. The one strength parser of the order forms. "1,000 mg"
 * (1000, or 1.000 with a decimal comma?) keeps its unit word but has no number: never guessed.
 */
export function parseStrength(strength: string | undefined | null): { value?: number; unit: string } | undefined {
  const m = (strength ?? '').trim().match(/^(\d+(?:[.,]\d+)?)\s*([a-zµ]+)$/i);
  if (!m) {
    return undefined;
  }
  const value = /^[1-9]\d*,\d{3}$/.test(m[1]) ? undefined : num(Number(m[1].replace(',', '.')));
  return { ...(value !== undefined ? { value } : {}), unit: m[2] };
}

/**
 * BUG-0388: the unit of a single-amount strength ("500mg", "500 mg", "1 g") as one of the server's units, or undefined.
 * Ratios ("250mg/5ml") and combinations ("500 mg + 125 mg") are left to the clinician: a word match only, no arithmetic.
 */
export function strengthAsUnit(strength: string | undefined | null, list: Array<CodedOption>): CodedOption | undefined {
  return matchOption(parseStrength(strength)?.unit, list);
}

/** What the dose notice (components/dose-check.component.tsx) says. Both kinds are DRAFT rules and never block. */
export type DoseNotice = DoseCheck | LargeCount;

export interface LargeCount {
  kind: 'largeCount';
  dose: number;
  /** The product's own dosage form as the server's unit: the unit chosen now. */
  form: CodedOption;
  /** dose × strength, when the strength is one plain amount (1000 × 500 mg = 500000 mg). Arithmetic only. */
  total?: { value: number; unit: string };
}

export const isLargeCount = (c: DoseNotice): c is LargeCount => (c as LargeCount).kind === 'largeCount';

export interface DoseCheck {
  /** The typed dose number = the strength number (500). */
  dose: number;
  /** The product's dosage form as the server's unit ("Tablet"): the unit chosen now. */
  form: CodedOption;
  /** The strength for reading ("500 mg"). */
  strength: string;
  /** The strength's unit as one of the server's units ("Milligram"), when it lists it. */
  strengthUnit?: CodedOption;
}

/**
 * BUG-0397: the dose number is the product's strength number while the unit is the product's own form ("500 Tablet" of a
 * 500 mg tablet). DRAFT clinical logic, awaiting owner sign-off (harness/board/DEFERRED.md, BUG-0397). A notice only: it
 * never blocks and changes nothing. Undefined for any other unit or number, strength 1 ("1 mg" -> 1 Tablet is right), and
 * a ratio, combination or unreadable strength. Not a dose-range check.
 */
export function strengthTypedAsCount(
  drug: DrugItem | null | undefined,
  dose: number | undefined,
  unitUuid: string | undefined,
  doseUnits: Array<CodedOption> | undefined,
): DoseCheck | undefined {
  const s = parseStrength(drug?.strength);
  if (!drug || !s?.value || s.value === 1 || dose !== s.value || !unitUuid || !doseUnits) {
    return undefined;
  }
  const form = formAsUnit(drug, doseUnits);
  const strengthUnit = matchOption(s.unit, doseUnits);
  if (!form || form.uuid !== unitUuid || strengthUnit?.uuid === form.uuid) {
    return undefined;
  }
  return { dose, form, strength: `${s.value} ${s.unit}`, ...(strengthUnit ? { strengthUnit } : {}) };
}

/**
 * TASK-0089: many whole items in one dose ("1000 Tablet"). DRAFT, not clinically approved: the limit and the counted
 * forms come from the knowledgebase (large_count_notice); without a valid limit this is off. The number may be right, so
 * there is no correction to offer. Not a maximum-dose check.
 */
export function largeCount(
  drug: DrugItem | null | undefined,
  dose: number | undefined,
  unitUuid: string | undefined,
  doseUnits: Array<CodedOption> | undefined,
  defaults: Pick<OrderDefaults, 'largeCount'> | undefined,
): LargeCount | undefined {
  const rule = defaults?.largeCount;
  if (!rule || !drug || !dose || !(dose > rule.max) || !unitUuid || !doseUnits) {
    return undefined;
  }
  const form = formAsUnit(drug, doseUnits);
  if (!form || form.uuid !== unitUuid || !rule.forms.some((x) => resolveOption(x, [form]))) {
    return undefined;
  }
  const s = parseStrength(drug.strength);
  const plain = s?.value !== undefined && matchOption(s.unit, doseUnits)?.uuid !== form.uuid;
  return { kind: 'largeCount', dose, form, ...(plain ? { total: { value: Number((dose * s!.value!).toPrecision(12)), unit: s!.unit } } : {}) };
}

/** The one dose notice of a medicine line: the strength notice first (it can offer a correction), else the large count. */
export function doseNotice(
  drug: DrugItem | null | undefined,
  dose: number | undefined,
  unitUuid: string | undefined,
  doseUnits: Array<CodedOption> | undefined,
  defaults: Pick<OrderDefaults, 'largeCount'> | undefined = KB_ORDER_DEFAULTS,
): DoseNotice | undefined {
  return strengthTypedAsCount(drug, dose, unitUuid, doseUnits) ?? largeCount(drug, dose, unitUuid, doseUnits, defaults);
}

/**
 * BUG-0078: what the picked medicine itself says. Dose unit and dispensing unit = its dosage form when the server lists
 * that form as a unit ("Tablet"); else (BUG-0388) the dose unit = the unit of its strength ("500mg" -> Milligram);
 * route = the knowledgebase's form -> route row ("Tablet" -> Oral). Nothing else. Shared by the order form and the
 * Settings › Order templates form.
 */
export function drugPrefill(drug: DrugItem, cfg: OrderEntryConfig, defaults: OrderDefaults | undefined): DrugPrefill {
  const out: DrugPrefill = {};
  const asDose = formAsUnit(drug, cfg.doseUnits) ?? strengthAsUnit(drug.strength, cfg.doseUnits);
  if (asDose) {
    out.doseUnits = asDose;
  }
  const asDispense = formAsUnit(drug, cfg.dispensingUnits);
  if (asDispense) {
    out.quantityUnits = asDispense;
  }
  const formKey = drug.formUuid;
  const formWord = drug.form?.trim().toLowerCase();
  const row = (defaults?.formRoutes ?? []).find(
    (x) =>
      (formKey && (ciel(x.form) === formKey || x.form === formKey)) ||
      (!formKey && formWord && (x.formName?.trim().toLowerCase() === formWord || x.form.toLowerCase() === formWord)),
  );
  const route = row ? resolveOption(row.route, cfg.routes) : undefined;
  if (route) {
    out.route = route;
  }
  return out;
}

export interface ResolvedSentence {
  label: string;
  dose: number;
  doseUnits: CodedOption;
  route?: CodedOption;
  frequency: CodedOption;
  duration?: number;
  durationUnits?: CodedOption;
  asNeeded: boolean;
}

/** Knowledgebase order sentences for this medicine, with every coded value found on the server (else skipped). */
export function sentencesFor(
  drug: DrugItem,
  cfg: OrderEntryConfig,
  defaults: OrderDefaults | undefined,
  words: { asNeeded?: string } = {},
): Array<ResolvedSentence> {
  const out: Array<ResolvedSentence> = [];
  for (const s of defaults?.sentences ?? []) {
    const forDrug =
      (s.drug && s.drug === drug.uuid) ||
      (s.concept && drug.conceptUuid && (s.concept === drug.conceptUuid || ciel(s.concept) === drug.conceptUuid));
    if (!forDrug) {
      continue;
    }
    const doseUnits = resolveOption(s.doseUnit, cfg.doseUnits);
    const frequency = resolveOption(s.frequency, cfg.frequencies);
    const route = s.route ? resolveOption(s.route, cfg.routes) : undefined;
    const durationUnits = s.durationUnit ? resolveOption(s.durationUnit, cfg.durationUnits) : undefined;
    if (!doseUnits || !frequency || (s.route && !route) || (s.durationUnit && !durationUnits)) {
      continue;
    }
    const label =
      s.label ??
      [
        `${s.dose} ${doseUnits.display}`,
        frequency.display,
        s.duration && durationUnits ? `${s.duration} ${durationUnits.display.toLowerCase()}` : '',
        s.asNeeded ? (words.asNeeded ?? 'as needed') : '',
      ]
        .filter(Boolean)
        .join(' · ');
    out.push({
      label,
      dose: s.dose,
      doseUnits,
      ...(route ? { route } : {}),
      frequency,
      ...(s.duration && durationUnits ? { duration: s.duration, durationUnits } : {}),
      asNeeded: Boolean(s.asNeeded),
    });
  }
  return out;
}

/** Duration in days for "Days" / "Weeks" (CIEL 1072 / 1073, else by name); other units: undefined (no quantity worked out). */
export function durationDays(n: number, unit: CodedOption | undefined): number | undefined {
  if (!unit) {
    return undefined;
  }
  if (unit.uuid === ciel('1072') || matchOption('days', [unit])) {
    return n;
  }
  if (unit.uuid === ciel('1073') || matchOption('weeks', [unit])) {
    return n * 7;
  }
  return undefined;
}

/**
 * Quantity to dispense = dose × times a day × days, only when the dose is counted in the dispensing unit (1 Tablet ->
 * Tablets) and the server gives the frequency's times a day. Arithmetic on the clinician's own entries; shown as worked
 * out and editable; undefined = the clinician types it.
 */
export function workedOutQuantity(a: {
  dose?: number;
  doseUnits?: string;
  quantityUnits?: string;
  perDay?: number;
  duration?: number;
  durationUnits?: CodedOption;
}): number | undefined {
  if (!a.dose || !a.perDay || !a.duration || !a.doseUnits || a.doseUnits !== a.quantityUnits) {
    return undefined;
  }
  const days = durationDays(a.duration, a.durationUnits);
  if (!days) {
    return undefined;
  }
  const q = a.dose * a.perDay * days;
  return Number.isFinite(q) && q > 0 ? Math.ceil(q - 1e-9) : undefined;
}

/**
 * BUG-0397: the quantity to dispense after a tap on a dose correction. A quantity that was worked out from the old dose
 * is worked out again, a quantity that cannot be told apart from one is cleared (undefined = the clinician types it), and
 * any other typed quantity is kept.
 */
export function quantityAfterCorrection(
  quantity: number | undefined,
  was: Parameters<typeof workedOutQuantity>[0],
  now: { dose: number; doseUnits: string },
): number | undefined {
  const old = workedOutQuantity(was);
  if (was.doseUnits !== was.quantityUnits || (old !== undefined && quantity !== old)) {
    return quantity;
  }
  return old === undefined ? undefined : workedOutQuantity({ ...was, ...now });
}

/** Times a day per order frequency (GET /orderfrequency, frequencyPerDay): the orderentryconfig list leaves it out. */
export function useFrequencyPerDay() {
  return useTrackedSWR<{ results?: Array<{ uuid: string; frequencyPerDay?: number | null }> }, Record<string, number>>(
    `${restBaseUrl}/orderfrequency?v=custom:(uuid,frequencyPerDay)&limit=100`,
    (raw) =>
      Object.fromEntries(
        (raw?.results ?? [])
          .filter((f) => typeof f.frequencyPerDay === 'number' && f.frequencyPerDay > 0)
          .map((f) => [f.uuid, f.frequencyPerDay as number]),
      ),
  );
}
