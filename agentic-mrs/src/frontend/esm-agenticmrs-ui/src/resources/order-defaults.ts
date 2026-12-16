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
}

const strs = (x: unknown): Array<string> =>
  Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string' && s.trim() !== '').map((s) => s.trim()) : [];
const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x > 0 ? x : undefined);

/** The knowledgebase file (snake_case) -> the form's shape. Bad rows are dropped, never guessed. */
export function normaliseOrderDefaults(raw: unknown): OrderDefaults {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const c = (r.chips && typeof r.chips === 'object' ? r.chips : {}) as Record<string, unknown>;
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
 * BUG-0078: what the picked medicine itself says. Dose unit and dispensing unit = its dosage form when the server lists
 * that form as a unit ("Tablet"); route = the knowledgebase's form -> route row ("Tablet" -> Oral). Nothing else.
 */
export function drugPrefill(drug: DrugItem, cfg: OrderEntryConfig, defaults: OrderDefaults | undefined): DrugPrefill {
  const out: DrugPrefill = {};
  const asDose = formAsUnit(drug, cfg.doseUnits);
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
