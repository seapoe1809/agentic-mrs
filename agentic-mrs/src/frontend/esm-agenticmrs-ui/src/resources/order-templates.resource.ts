/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useCallback } from 'react';
import { restBaseUrl } from '@openmrs/esm-framework';
import { ClientUuidError, unknownOutcome } from '../utils/client-uuid';
import { SECOND_STEP_MS, within } from '../utils/within';
import { SETTLE_MS, isNotConfirmed, saveAndSettle } from '../utils/settle';
import { ending } from './list-currency';
import { openmrsFetch } from '../utils/server-text';
import { type SessionUserLike, userHasPrivileges } from '../assistant/privileges';
import type { CodedOption, DrugItem, OrderEntryConfig, Urgency } from './orders.resource';
import { useTrackedSWR } from './use-tracked-swr';
import { keyMentions, useRevalidate } from './revalidate';

// TASK-0084 (ADR 0021): admin-built standard order templates. Storage = the stock ordertemplates module (2.2.0) table
// `order_template` through its stock REST (probed live 2026-12-24, TASK-0084 AC 1). One row = one template for one
// orderable (concept NOT NULL; drug for medicines). Versioned, never edited in place: Edit = create a new row
// (`agenticmrs.replaces` = old uuid), then retire the old one with "replaced by <new uuid>". BUG-0386: the stock
// `order_template.name` is UNIQUE (retired rows included, case-insensitive), so a name is freed first by renaming the row
// that holds it to "<name> (old version <date> <uuid prefix>)" (the only in-place change the phone sends). Templates only PREFILL
// the order form: nothing is pre-selected, the clinician reviews and signs, and every order check runs as before.
// Coded values are kept only when the server lists them (same rule as resolveOption); unknown ones are dropped.

export const MANAGE_ORDER_TEMPLATES = 'Manage OrderTemplates';
export const otBase = `${restBaseUrl}/ordertemplates/orderTemplate`;
export const OT_REP =
  'custom:(uuid,name,description,retired,retireReason,concept:(uuid,display),drug:(uuid,display,strength,dosageForm:(uuid,display)),template,auditInfo)';
/** O3 esm-patient-medications-app `OrderTemplate.type` for simple drug templates (stock O3 reads our drug rows). */
export const O3_DRUG_TEMPLATE_TYPE = 'https://openmrs.org/order/template/drug/simple/v1';
export const TEST_TEMPLATE_TYPE = 'agenticmrs/order/template/test/v1';
export const NAME_MAX = 255;
export const TEXT_MAX = 250;

const enc = encodeURIComponent;

/** Display only (the server refuses writes without the privilege: 403, probed). Unknown privileges = no. */
export function canManageOrderTemplates(user: SessionUserLike | undefined | null): boolean {
  return Boolean(user && Array.isArray(user.privileges)) && userHasPrivileges(user, [MANAGE_ORDER_TEMPLATES]);
}

// ---------------------------------------------------------------- types

export type TemplateKind = 'drug' | 'lab' | 'other';

/** Drug content; maps 1:1 to FHIR R4 Dosage (doseAndRate, route, timing, asNeeded[x], text). Coded = server uuids. */
export interface DrugTemplateContent {
  dose?: number;
  doseUnits?: string;
  route?: string;
  frequency?: string;
  duration?: number;
  durationUnits?: string;
  quantity?: number;
  quantityUnits?: string;
  asNeeded: boolean;
  asNeededFor?: string;
  instructions?: string;
}
export interface TestTemplateContent {
  urgency: Urgency;
  instructions?: string;
  /** Other only: the order words. */
  text?: string;
}
export interface Stamp {
  by?: string;
  at?: string;
}
export interface OrderTemplate {
  uuid: string;
  name: string;
  description: string;
  retired: boolean;
  kind: TemplateKind;
  concept: { uuid: string; display?: string };
  /** Strength and dosage form: for the dose notice when the template is edited (BUG-0397). */
  drug?: { uuid: string; display?: string; strength?: string; form?: string; formUuid?: string };
  dosing?: DrugTemplateContent;
  test?: TestTemplateContent;
  /** The version this one replaced (edit chain). */
  replaces?: string;
  /** Its stored name says "(old version …)": an Edit took the name away from it (BUG-0527). */
  namedOld?: boolean;
  created: Stamp;
  retiredInfo?: Stamp & { reason?: string };
}

interface RawRef {
  uuid?: string;
  display?: string;
}
interface RawTemplate {
  uuid?: string;
  name?: string;
  display?: string;
  description?: string | null;
  retired?: boolean;
  retireReason?: string | null;
  concept?: RawRef | null;
  drug?: (RawRef & { strength?: string | null; dosageForm?: RawRef | null }) | null;
  template?: string | null;
  auditInfo?: {
    creator?: RawRef | null;
    dateCreated?: string | null;
    retiredBy?: RawRef | null;
    dateRetired?: string | null;
    retireReason?: string | null;
  } | null;
}

// ---------------------------------------------------------------- parse

const str = (x: unknown) => (typeof x === 'string' && x.trim() ? x.trim() : undefined);
const pos = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x > 0 ? x : undefined);
const obj = (x: unknown) => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : undefined);
/** O3 dosingInstructions list: the default entry, else the first. */
const pickO3 = (x: unknown): Record<string, unknown> | undefined => {
  const list = Array.isArray(x) ? (x.filter((y) => obj(y)) as Array<Record<string, unknown>>) : [];
  return list.find((y) => y.default === true) ?? list[0];
};

/** One stock REST row -> a template, or null (bad JSON, no concept, a drug template without a drug, …): never guessed. */
export function parseOrderTemplate(raw: unknown, otherConceptUuid?: string): OrderTemplate | null {
  const r = obj(raw) as RawTemplate | undefined;
  const uuid = str(r?.uuid);
  const conceptUuid = str(r?.concept?.uuid);
  if (!r || !uuid || !conceptUuid) {
    return null;
  }
  let tpl: Record<string, unknown> | undefined;
  try {
    tpl = obj(JSON.parse(String(r.template ?? '')));
  } catch {
    return null;
  }
  if (!tpl) {
    return null;
  }
  const ext = obj(tpl.agenticmrs) ?? {};
  const drugUuid = str(r.drug?.uuid);
  const declared = str(ext.kind);
  const kind: TemplateKind | undefined =
    declared === 'drug' || declared === 'lab' || declared === 'other'
      ? declared
      : tpl.type === O3_DRUG_TEMPLATE_TYPE
        ? 'drug'
        : undefined;
  if (!kind || (kind === 'drug') !== Boolean(drugUuid)) {
    return null;
  }
  if (kind === 'other' && otherConceptUuid && conceptUuid !== otherConceptUuid) {
    return null;
  }
  const base: OrderTemplate = {
    uuid,
    name: displayName(str(r.name) ?? str(r.display) ?? ''),
    description: str(r.description) ?? '',
    retired: r.retired === true,
    kind,
    concept: { uuid: conceptUuid, ...(str(r.concept?.display) ? { display: str(r.concept?.display) } : {}) },
    ...(drugUuid
      ? {
          drug: {
            uuid: drugUuid,
            ...(str(r.drug?.display) ? { display: str(r.drug?.display) } : {}),
            ...(str(r.drug?.strength) ? { strength: str(r.drug?.strength) } : {}),
            ...(str(r.drug?.dosageForm?.display) ? { form: str(r.drug?.dosageForm?.display) } : {}),
            ...(str(r.drug?.dosageForm?.uuid) ? { formUuid: str(r.drug?.dosageForm?.uuid) } : {}),
          },
        }
      : {}),
    ...(str(ext.replaces) ? { replaces: str(ext.replaces) } : {}),
    ...(OLD_VERSION_SUFFIX.test(str(r.name) ?? str(r.display) ?? '') ? { namedOld: true } : {}),
    created: { by: str(r.auditInfo?.creator?.display), at: str(r.auditInfo?.dateCreated) },
  };
  if (!base.name) {
    return null;
  }
  if (r.retired === true) {
    base.retiredInfo = {
      by: str(r.auditInfo?.retiredBy?.display),
      at: str(r.auditInfo?.dateRetired),
      reason: str(r.auditInfo?.retireReason) ?? str(r.retireReason),
    };
  }
  if (kind === 'drug') {
    const di = obj(tpl.dosingInstructions) ?? {};
    const dose = pickO3(di.dose);
    const coded = (x: unknown) => str(pickO3(x)?.valueCoded);
    base.dosing = {
      ...(pos(dose?.value) ? { dose: pos(dose?.value) } : {}),
      ...(coded(di.units) ? { doseUnits: coded(di.units) } : {}),
      ...(coded(di.route) ? { route: coded(di.route) } : {}),
      ...(coded(di.frequency) ? { frequency: coded(di.frequency) } : {}),
      ...(pos(ext.duration) && str(ext.durationUnits) ? { duration: pos(ext.duration), durationUnits: str(ext.durationUnits) } : {}),
      ...(pos(ext.quantity) && str(ext.quantityUnits) ? { quantity: pos(ext.quantity), quantityUnits: str(ext.quantityUnits) } : {}),
      asNeeded: di.asNeeded === true,
      ...(di.asNeeded === true && str(di.asNeededCondition) ? { asNeededFor: str(di.asNeededCondition) } : {}),
      ...(str(ext.instructions) ? { instructions: str(ext.instructions) } : {}),
    };
  } else {
    base.test = {
      urgency: ext.urgency === 'STAT' ? 'STAT' : 'ROUTINE',
      ...(str(ext.instructions) ? { instructions: str(ext.instructions) } : {}),
      ...(kind === 'other' && str(ext.text) ? { text: str(ext.text) } : {}),
    };
    if (kind === 'other' && !base.test.text) {
      return null;
    }
  }
  return base;
}

/** BUG-0386: the suffix a freed name gets; lists and History show the name without it. */
const OLD_VERSION_SUFFIX = / \(old version \d{4}-\d{2}-\d{2} [^()\s]{1,8}\)$/;
const displayName = (stored: string) => stored.replace(OLD_VERSION_SUFFIX, '') || stored;

/** The server compares names without case or accents (MariaDB general_ci), so the phone does too. */
export const sameTemplateName = (a: string, b: string) => {
  const n = (s: string) => s.trim().toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
  return n(a) === n(b);
};

/** BUG-0386: "<name> (old version yyyy-mm-dd <first 8 of uuid>)", the name cut so the whole fits 255. Unique by the uuid. */
export function oldVersionName(name: string, uuid: string, now: Date = new Date()): string {
  const suffix = ` (old version ${now.toISOString().slice(0, 10)} ${uuid.slice(0, 8)})`;
  return displayName(name.trim()).slice(0, NAME_MAX - suffix.length).trimEnd() + suffix;
}

export function parseOrderTemplates(raw: { results?: Array<unknown> } | undefined, otherConceptUuid?: string): Array<OrderTemplate> {
  return (raw?.results ?? []).map((x) => parseOrderTemplate(x, otherConceptUuid)).filter((x): x is OrderTemplate => Boolean(x));
}

// ---------------------------------------------------------------- template JSON (write)

const label = (list: Array<CodedOption> | undefined, uuid: string | undefined) => list?.find((o) => o.uuid === uuid)?.display ?? '';
const o3 = (valueCoded: string | undefined, value: string) => (valueCoded ? [{ valueCoded, value, default: true }] : []);

/**
 * The `template` column (stored as a JSON string). Drug = the O3 simple drug template (stock O3 reads it) + our
 * `agenticmrs` block; test / other = our own type. Rendered as text only on the phone, never as HTML.
 */
export function templateJson(
  kind: TemplateKind,
  content: DrugTemplateContent | TestTemplateContent,
  opts: { cfg?: OrderEntryConfig; replaces?: string | null } = {},
): string {
  const replaces = opts.replaces ?? null;
  if (kind === 'drug') {
    const c = content as DrugTemplateContent;
    return JSON.stringify({
      type: O3_DRUG_TEMPLATE_TYPE,
      dosingType: 'org.openmrs.SimpleDosingInstructions',
      dosingInstructions: {
        dose: c.dose !== undefined ? [{ value: c.dose, default: true }] : [],
        units: o3(c.doseUnits, label(opts.cfg?.doseUnits, c.doseUnits)),
        route: o3(c.route, label(opts.cfg?.routes, c.route)),
        frequency: o3(c.frequency, label(opts.cfg?.frequencies, c.frequency)),
        asNeeded: c.asNeeded,
        asNeededCondition: c.asNeeded ? (c.asNeededFor ?? null) : null,
      },
      agenticmrs: {
        v: 1,
        kind: 'drug',
        ...(c.duration !== undefined && c.durationUnits ? { duration: c.duration, durationUnits: c.durationUnits } : {}),
        ...(c.quantity !== undefined && c.quantityUnits ? { quantity: c.quantity, quantityUnits: c.quantityUnits } : {}),
        ...(c.instructions ? { instructions: c.instructions } : {}),
        replaces,
      },
    });
  }
  const c = content as TestTemplateContent;
  return JSON.stringify({
    type: TEST_TEMPLATE_TYPE,
    agenticmrs: {
      v: 1,
      kind,
      urgency: c.urgency,
      ...(c.instructions && kind === 'lab' ? { instructions: c.instructions } : {}),
      ...(kind === 'other' ? { text: c.text ?? '' } : {}),
      replaces,
    },
  });
}

// ---------------------------------------------------------------- numbers + form checks

/** Typed number -> a finite number > 0, or undefined ("5.0" -> 5, ".5" -> 0.5). */
export function cleanNumber(s: string | undefined): number | undefined {
  const t = (s ?? '').trim().replace(',', '.');
  if (!/^(\d+\.?\d*|\.\d+)$/.test(t)) {
    return undefined;
  }
  const n = Number(t);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}
/** ISMP: no trailing zero ("5", never "5.0"), always a leading zero ("0.5"). */
export const numberText = (n: number | undefined) => (n === undefined ? '' : String(Number(n.toPrecision(12))));

export interface TemplateForm {
  kind: TemplateKind;
  drug: DrugItem | null;
  test: CodedOption | null;
  text: string;
  dose: string;
  doseUnits: string;
  route: string;
  frequency: string;
  duration: string;
  durationUnits: string;
  quantity: string;
  quantityUnits: string;
  asNeeded: boolean;
  asNeededFor: string;
  instructions: string;
  urgency: Urgency;
  name: string;
}
export type TemplateFormError =
  | 'productRequired'
  | 'testRequired'
  | 'textRequired'
  | 'otherNotSetUp'
  | 'doseRequired'
  | 'doseInvalid'
  | 'doseUnitsRequired'
  | 'frequencyRequired'
  | 'prnReasonRequired'
  | 'durationInvalid'
  | 'quantityInvalid'
  | 'codeUnknown'
  | 'nameRequired'
  | 'nameTooLong'
  | 'nameInUse';
export type TemplateFormErrors = Partial<Record<keyof TemplateForm, TemplateFormError>>;

export const emptyTemplateForm = (kind: TemplateKind): TemplateForm => ({
  kind,
  drug: null,
  test: null,
  text: '',
  dose: '',
  doseUnits: '',
  route: '',
  frequency: '',
  duration: '',
  durationUnits: '',
  quantity: '',
  quantityUnits: '',
  asNeeded: false,
  asNeededFor: '',
  instructions: '',
  urgency: 'ROUTINE',
  name: '',
});

/** The orderable a template is for (drug uuid for medicines, the concept otherwise). */
export const orderableKey = (t: Pick<OrderTemplate, 'kind' | 'drug' | 'concept'>) =>
  t.kind === 'drug' ? `drug:${t.drug?.uuid ?? ''}` : `${t.kind}:${t.concept.uuid}`;

/**
 * Deterministic checks before Save (no clinical judgement): what is needed, dose > 0 and finite, PRN with its reason
 * (ISMP), only coded values the server lists, quantity / duration > 0 when given, name 1..255. A name already used by
 * another active template (any item, any case) is a block (`nameInUse`, BUG-0386: the server refuses it).
 */
export function checkTemplateForm(
  f: TemplateForm,
  cfg: OrderEntryConfig | undefined,
  active: Array<OrderTemplate>,
  opts: { editing?: string; otherConceptUuid?: string } = {},
): { errors: TemplateFormErrors; nameTaken: boolean } {
  const e: TemplateFormErrors = {};
  const listed = (list: Array<CodedOption> | undefined, v: string) => !v || Boolean(list?.some((o) => o.uuid === v));
  if (f.kind === 'drug') {
    if (!f.drug) {
      e.drug = 'productRequired';
    }
    if (!f.dose.trim()) {
      e.dose = 'doseRequired';
    } else if (cleanNumber(f.dose) === undefined) {
      e.dose = 'doseInvalid';
    }
    if (!f.doseUnits) {
      e.doseUnits = 'doseUnitsRequired';
    } else if (!listed(cfg?.doseUnits, f.doseUnits)) {
      e.doseUnits = 'codeUnknown';
    }
    if (!listed(cfg?.routes, f.route)) {
      e.route = 'codeUnknown';
    }
    if (!f.frequency) {
      e.frequency = 'frequencyRequired';
    } else if (!listed(cfg?.frequencies, f.frequency)) {
      e.frequency = 'codeUnknown';
    }
    if (f.duration.trim() && cleanNumber(f.duration) === undefined) {
      e.duration = 'durationInvalid';
    } else if (f.duration.trim() && !f.durationUnits) {
      e.durationUnits = 'doseUnitsRequired';
    } else if (!listed(cfg?.durationUnits, f.durationUnits)) {
      e.durationUnits = 'codeUnknown';
    }
    if (f.quantity.trim() && cleanNumber(f.quantity) === undefined) {
      e.quantity = 'quantityInvalid';
    } else if (f.quantity.trim() && !f.quantityUnits) {
      e.quantityUnits = 'doseUnitsRequired';
    } else if (!listed(cfg?.dispensingUnits, f.quantityUnits)) {
      e.quantityUnits = 'codeUnknown';
    }
    if (f.asNeeded && !f.asNeededFor.trim()) {
      e.asNeededFor = 'prnReasonRequired';
    }
  } else if (f.kind === 'lab') {
    if (!f.test) {
      e.test = 'testRequired';
    }
  } else {
    if (!opts.otherConceptUuid) {
      e.text = 'otherNotSetUp';
    } else if (!f.text.trim()) {
      e.text = 'textRequired';
    }
  }
  const name = f.name.trim();
  // BUG-0386: names are unique on the server across every item, so another active template's name is a block
  const nameTaken = Boolean(name) && active.some((t) => !t.retired && t.uuid !== opts.editing && sameTemplateName(t.name, name));
  if (!name) {
    e.name = 'nameRequired';
  } else if (name.length > NAME_MAX) {
    e.name = 'nameTooLong';
  } else if (nameTaken) {
    e.name = 'nameInUse';
  }
  return { errors: e, nameTaken };
}

/** Content to store from a checked form (numbers cleaned, empty values left out). */
export function contentOf(f: TemplateForm): DrugTemplateContent | TestTemplateContent {
  if (f.kind === 'drug') {
    const duration = cleanNumber(f.duration);
    const quantity = cleanNumber(f.quantity);
    return {
      ...(cleanNumber(f.dose) !== undefined ? { dose: cleanNumber(f.dose) } : {}),
      ...(f.doseUnits ? { doseUnits: f.doseUnits } : {}),
      ...(f.route ? { route: f.route } : {}),
      ...(f.frequency ? { frequency: f.frequency } : {}),
      ...(duration !== undefined && f.durationUnits ? { duration, durationUnits: f.durationUnits } : {}),
      ...(quantity !== undefined && f.quantityUnits ? { quantity, quantityUnits: f.quantityUnits } : {}),
      asNeeded: f.asNeeded,
      ...(f.asNeeded && f.asNeededFor.trim() ? { asNeededFor: f.asNeededFor.trim() } : {}),
      ...(f.instructions.trim() ? { instructions: f.instructions.trim() } : {}),
    };
  }
  return {
    urgency: f.urgency,
    ...(f.kind === 'lab' && f.instructions.trim() ? { instructions: f.instructions.trim() } : {}),
    ...(f.kind === 'other' ? { text: f.text.trim() } : {}),
  };
}

export interface SummaryWords {
  asNeededFor: (reason: string) => string;
  asNeeded: string;
  stat: string;
  routine: string;
}
const DEFAULT_WORDS: SummaryWords = {
  asNeededFor: (r) => `as needed for ${r}`,
  asNeeded: 'as needed',
  stat: 'STAT',
  routine: 'Routine',
};

/** Content in words, each part once: ["500 Milligram", "Oral", "Twice daily", "5 Days", "as needed for pain", "after food"]. */
export function contentParts(f: TemplateForm, cfg: OrderEntryConfig | undefined, words: SummaryWords = DEFAULT_WORDS): Array<string> {
  if (f.kind !== 'drug') {
    return [f.urgency === 'STAT' ? words.stat : words.routine, f.kind === 'lab' ? f.instructions.trim() : ''].filter(Boolean);
  }
  const dose = cleanNumber(f.dose);
  const duration = cleanNumber(f.duration);
  const quantity = cleanNumber(f.quantity);
  return [
    dose !== undefined ? [numberText(dose), label(cfg?.doseUnits, f.doseUnits)].filter(Boolean).join(' ') : '',
    label(cfg?.routes, f.route),
    label(cfg?.frequencies, f.frequency),
    duration !== undefined && f.durationUnits ? `${numberText(duration)} ${label(cfg?.durationUnits, f.durationUnits)}` : '',
    quantity !== undefined && f.quantityUnits ? `#${numberText(quantity)} ${label(cfg?.dispensingUnits, f.quantityUnits)}` : '',
    f.asNeeded ? (f.asNeededFor.trim() ? words.asNeededFor(f.asNeededFor.trim()) : words.asNeeded) : '',
    f.instructions.trim(),
  ].filter(Boolean);
}

/** The pick label suggested from the content ("Paracetamol 500 mg 500 milligram oral twice daily 5 days"), ≤ 255. */
export function suggestedName(f: TemplateForm, cfg: OrderEntryConfig | undefined, words: SummaryWords = DEFAULT_WORDS): string {
  const what = f.kind === 'drug' ? (f.drug?.display ?? '') : f.kind === 'lab' ? (f.test?.display ?? '') : f.text.trim();
  if (!what) {
    return '';
  }
  const parts =
    f.kind === 'drug'
      ? contentParts({ ...f, instructions: '', quantity: '' }, cfg, words).map((p) => p.toLowerCase())
      : f.urgency === 'STAT'
        ? [words.stat]
        : [];
  return [what, ...parts].join(' ').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX);
}

/** The one-line summary stored in `description` (the column is NOT NULL). */
export function summaryLine(f: TemplateForm, cfg: OrderEntryConfig | undefined, words: SummaryWords = DEFAULT_WORDS): string {
  const parts = contentParts(f, cfg, words);
  const what = f.kind === 'other' ? f.text.trim() : '';
  return ([what, ...parts].filter(Boolean).join(' · ') || f.name.trim()).slice(0, NAME_MAX);
}

/** A stored template -> the form (Edit). Coded values the server no longer lists are left empty, never guessed. */
export function formFromTemplate(t: OrderTemplate, cfg: OrderEntryConfig | undefined, drug?: DrugItem | null): TemplateForm {
  const f = emptyTemplateForm(t.kind);
  const keep = (list: Array<CodedOption> | undefined, v: string | undefined) => (v && list?.some((o) => o.uuid === v) ? v : '');
  f.name = t.name;
  if (t.kind === 'drug' && t.dosing) {
    const d = t.dosing;
    f.drug = drug ?? { ...t.drug!, display: t.drug!.display ?? '', conceptUuid: t.concept.uuid };
    f.dose = numberText(d.dose);
    f.doseUnits = keep(cfg?.doseUnits, d.doseUnits);
    f.route = keep(cfg?.routes, d.route);
    f.frequency = keep(cfg?.frequencies, d.frequency);
    f.durationUnits = keep(cfg?.durationUnits, d.durationUnits);
    f.duration = f.durationUnits ? numberText(d.duration) : '';
    f.quantityUnits = keep(cfg?.dispensingUnits, d.quantityUnits);
    f.quantity = f.quantityUnits ? numberText(d.quantity) : '';
    f.asNeeded = d.asNeeded;
    f.asNeededFor = d.asNeededFor ?? '';
    f.instructions = d.instructions ?? '';
  } else if (t.test) {
    f.test = t.kind === 'lab' ? { uuid: t.concept.uuid, display: t.concept.display ?? '' } : null;
    f.text = t.test.text ?? '';
    f.urgency = t.test.urgency;
    f.instructions = t.test.instructions ?? '';
  }
  return f;
}

// ---------------------------------------------------------------- order form picks

/** A template resolved against the server's option lists (unknown coded values dropped: the field stays empty). */
export interface TemplatePick {
  key: string;
  label: string;
  dose?: number;
  doseUnits?: CodedOption;
  route?: CodedOption;
  frequency?: CodedOption;
  duration?: number;
  durationUnits?: CodedOption;
  quantity?: number;
  quantityUnits?: CodedOption;
  asNeeded?: boolean;
  asNeededFor?: string;
  instructions?: string;
  urgency?: Urgency;
  text?: string;
  /** When this version was saved. */
  made?: string;
  /**
   * BUG-0527: which version is the newest cannot be told: 'versions' = one of several, 'old' = its own name says that it
   * was replaced. The label must then carry the date.
   */
  unsure?: 'versions' | 'old';
}

export type TemplatePickKey = { drug: string } | { concept: string; kind: 'lab' | 'other' };

/** Every version `t` replaced, nearest first, as far as `rows` knows them. */
function olderVersions<T extends { uuid: string }>(rows: Array<T>, replaces: (t: T) => string | undefined, t: T): Array<T> {
  const out: Array<T> = [];
  let cur: T | undefined = t;
  while (cur) {
    const prev: string | undefined = replaces(cur);
    cur = prev && prev !== t.uuid && !out.some((x) => x.uuid === prev) ? rows.find((x) => x.uuid === prev) : undefined;
    if (cur) {
      out.push(cur);
    }
  }
  return out;
}

/**
 * BUG-0527: the versions an order form may offer. A version that an active one replaced is left out, also when the link
 * between them is missing but the newer one took over its name. What is left and still cannot be told apart (two
 * versions of the same one, or an old one whose new version is not here) is marked, all of them, for the label.
 */
export function newestVersions(active: Array<OrderTemplate>): Array<OrderTemplate & Pick<TemplatePick, 'unsure'>> {
  const replaced = new Set(active.flatMap((t) => olderVersions(active, (x) => x.replaces, t).map((x) => x.uuid)));
  const later = (a: OrderTemplate, b: OrderTemplate) => Date.parse(a.created.at ?? '') > Date.parse(b.created.at ?? '');
  const left = active.filter(
    (t) => !replaced.has(t.uuid) && !(t.namedOld && active.some((x) => !x.namedOld && sameTemplateName(x.name, t.name) && later(x, t))),
  );
  const twin = (t: OrderTemplate) =>
    left.some((x) => x.uuid !== t.uuid && (sameTemplateName(x.name, t.name) || (Boolean(t.replaces) && x.replaces === t.replaces)));
  const doubt = left.some((t) => t.namedOld || twin(t));
  return left.map((t) => (t.namedOld ? { ...t, unsure: 'old' } : doubt ? { ...t, unsure: 'versions' } : t));
}

/** Active templates for the picked orderable, newest versions only, as picks. Name order (A-Z); none is ever pre-selected. */
export function templatePicks(
  rows: Array<OrderTemplate> | undefined,
  key: TemplatePickKey | null,
  cfg: OrderEntryConfig | undefined,
): Array<TemplatePick> {
  if (!rows || !key) {
    return [];
  }
  const find = (list: Array<CodedOption> | undefined, v: string | undefined) => (v ? list?.find((o) => o.uuid === v) : undefined);
  return newestVersions(rows.filter((t) => !t.retired))
    .filter((t) => ('drug' in key ? t.kind === 'drug' && t.drug?.uuid === key.drug : t.kind === key.kind && t.concept.uuid === key.concept))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((t) => {
      const version = { ...(t.created.at ? { made: t.created.at } : {}), ...(t.unsure ? { unsure: t.unsure } : {}) };
      if (t.kind !== 'drug' || !t.dosing) {
        return { key: t.uuid, label: t.name, ...version, urgency: t.test?.urgency, instructions: t.test?.instructions, text: t.test?.text };
      }
      const d = t.dosing;
      const durationUnits = find(cfg?.durationUnits, d.durationUnits);
      const quantityUnits = find(cfg?.dispensingUnits, d.quantityUnits);
      const p: TemplatePick = {
        key: t.uuid,
        label: t.name,
        ...version,
        ...(d.dose !== undefined ? { dose: d.dose } : {}),
        ...(find(cfg?.doseUnits, d.doseUnits) ? { doseUnits: find(cfg?.doseUnits, d.doseUnits) } : {}),
        ...(find(cfg?.routes, d.route) ? { route: find(cfg?.routes, d.route) } : {}),
        ...(find(cfg?.frequencies, d.frequency) ? { frequency: find(cfg?.frequencies, d.frequency) } : {}),
        ...(d.duration !== undefined && durationUnits ? { duration: d.duration, durationUnits } : {}),
        ...(d.quantity !== undefined && quantityUnits ? { quantity: d.quantity, quantityUnits } : {}),
        asNeeded: d.asNeeded,
        ...(d.asNeededFor ? { asNeededFor: d.asNeededFor } : {}),
        ...(d.instructions ? { instructions: d.instructions } : {}),
      };
      return p;
    });
}

// ---------------------------------------------------------------- reads

export function templatesUrl(opts: { includeAll?: boolean; drug?: string; concept?: string } = {}) {
  const q = [
    opts.drug ? `drug=${enc(opts.drug)}` : '',
    opts.concept ? `concept=${enc(opts.concept)}` : '',
    opts.includeAll ? 'includeAll=true' : '',
    `v=${OT_REP}`,
    'limit=100',
  ].filter(Boolean);
  return `${otBase}?${q.join('&')}`;
}

/** Settings list (active) or, with includeAll, every version (History). Nothing is fetched when not enabled. */
export function useOrderTemplates(opts: { includeAll?: boolean; enabled: boolean; otherConceptUuid?: string }) {
  return useTrackedSWR<{ results?: Array<unknown> }, Array<OrderTemplate>>(
    opts.enabled ? templatesUrl({ includeAll: opts.includeAll }) : null,
    (raw) => parseOrderTemplates(raw, opts.otherConceptUuid),
  );
}

/** Picks for one orderable (order form), fetched per orderable so a retired template is gone at once. */
export function useTemplatePicks(key: TemplatePickKey | null, otherConceptUuid?: string) {
  const url = key ? templatesUrl('drug' in key ? { drug: key.drug } : { concept: key.concept }) : null;
  return useTrackedSWR<{ results?: Array<unknown> }, Array<OrderTemplate>>(url, (raw) => parseOrderTemplates(raw, otherConceptUuid));
}

/** BUG-0527: the same list straight from the server, for a tap on a template whose list may be from before an edit. */
export async function readTemplates(key: TemplatePickKey, otherConceptUuid?: string): Promise<Array<OrderTemplate>> {
  const res = await openmrsFetch<{ results?: Array<unknown> }>(templatesUrl('drug' in key ? { drug: key.drug } : { concept: key.concept }), {
    cache: 'no-store',
  });
  if (!Array.isArray(res?.data?.results)) {
    throw new Error('order templates: not a list');
  }
  return parseOrderTemplates(res.data, otherConceptUuid);
}

/** Is this SWR key one of the template reads (Settings list, History, order-form picks)? */
export const isOrderTemplatesKey = (key: unknown) => keyMentions(key, otBase);

/**
 * After a Settings save (New, Edit, Retire, Retry retire): every cached template list and pick list loads again.
 * BUG-0387: through the provider-bound mutate (BUG-0001): the GLOBAL `mutate` from 'swr' targets a different cache
 * than O3's SWR provider, so the list kept its old content until a reload.
 */
export function useRevalidateOrderTemplates() {
  const revalidate = useRevalidate();
  return useCallback(() => revalidate(isOrderTemplatesKey), [revalidate]);
}

// ---------------------------------------------------------------- writes (each from one human tap)

export interface TemplateBody {
  name: string;
  description: string;
  concept: string;
  drug?: string;
  template: string;
}
export interface TemplateName {
  uuid: string;
  name: string;
  retired: boolean;
  /** The stored `template` text: how a new version is recognised after a lost reply. */
  template?: string;
}
export interface TemplateApi {
  create: (body: TemplateBody) => Promise<{ uuid: string }>;
  retire: (uuid: string, reason: string) => Promise<void>;
  /** BUG-0386: name-only update (stock POST /{uuid} {name}); works on retired rows too (probed live). */
  rename: (uuid: string, name: string) => Promise<void>;
  /** Every template's stored name, retired rows included. */
  names: () => Promise<Array<TemplateName>>;
}

/** BUG-0386: another active template already has this name (checked first, or the server's duplicate refusal). */
export class TemplateNameInUseError extends Error {
  readonly code = 'nameInUse';
  constructor() {
    super('order template: name in use');
  }
}

/** The stock module's answer to a reused name: 500 "Duplicate entry '…' for key 'name'". */
export function isDuplicateNameError(e: unknown): boolean {
  const body = (e as { responseBody?: { error?: { message?: string } } } | undefined)?.responseBody;
  const text = [body?.error?.message, (e as { message?: string } | undefined)?.message].filter(Boolean).join(' ');
  return /Duplicate entry .* for key '?name'?/i.test(text);
}

const NAMES_PAGE = 100;
const NAMES_MAX_PAGES = 20;

// SEC[P3|AUDIT|SEC-1826]: the stock ordertemplates REST still allows an in-place edit (POST /orderTemplate/{uuid}) by any Manage OrderTemplates holder (super_admin only today); the phone sends it only as a name-only rename to free a unique name (BUG-0386; content changes are always new version + retire), but the server does not enforce append-only history and keeps no record of the old name
// SEC[P3|INPUT|SEC-1827]: the `template` JSON is not validated server-side (stock module stores any text); the phone checks it before Save and drops unknown values on read, and renders it as text only (never HTML)
export const templateApi: TemplateApi = {
  create: async (body) => {
    const res = await openmrsFetch<{ uuid?: string }>(otBase, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: body as unknown as string,
    });
    const uuid = res?.data?.uuid;
    if (!uuid) {
      throw new Error('order template: no uuid in the reply');
    }
    return { uuid };
  },
  retire: async (uuid, reason) => {
    // stock retire (DELETE without purge); `?purge=true` is never sent from the phone
    await openmrsFetch(`${otBase}/${enc(uuid)}?reason=${enc(reason.trim())}`, { method: 'DELETE' });
  },
  rename: async (uuid, name) => {
    await openmrsFetch(`${otBase}/${enc(uuid)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: { name } as unknown as string,
    });
  },
  names: async () => {
    const out: Array<TemplateName> = [];
    for (let page = 0; page < NAMES_MAX_PAGES; page++) {
      const res = await openmrsFetch<{ results?: Array<{ uuid?: string; name?: string; retired?: boolean; template?: string | null }> }>(
        `${otBase}?includeAll=true&v=custom:(uuid,name,retired,template)&limit=${NAMES_PAGE}&startIndex=${page * NAMES_PAGE}`,
        { cache: 'no-store' },
      );
      const rows = res?.data?.results ?? [];
      rows.forEach((r) => typeof r.uuid === 'string' && typeof r.name === 'string' && out.push({ uuid: r.uuid, name: r.name, retired: r.retired === true, ...(typeof r.template === 'string' ? { template: r.template } : {}) }));
      if (rows.length < NAMES_PAGE) {
        break;
      }
    }
    return out;
  },
};

export const replacedReason = (newUuid: string) => `replaced by ${newUuid}`;

/** An Edit was saved before (a lost reply, or somebody else) and differs from this one: nothing is written. */
export class NewerVersionError extends Error {
  readonly code = 'newerVersion';
  constructor() {
    super('order template: a newer version is saved already');
  }
}

const sameJson = (a: string | undefined, b: string) => {
  try {
    return a !== undefined && JSON.stringify(JSON.parse(a)) === JSON.stringify(JSON.parse(b));
  } catch {
    return false;
  }
};
const replacesOf = (template: string | undefined): string | undefined => {
  try {
    return template ? str(obj(obj(JSON.parse(template))?.agenticmrs)?.replaces) : undefined;
  } catch {
    return undefined;
  }
};

/** What a New template sent when its reply was lost, by opening of the form (`tryId`): the next tap looks for it. */
const lostCreates = new Map<string, Pick<TemplateBody, 'name' | 'template'>>();

/**
 * Retires one template. A lost reply is read back; a second tap looks first, so the first reason and time stay.
 * `limitMs`: how long to wait for the answer when this is the second step of an Edit.
 */
export function retireTemplate(api: TemplateApi, uuid: string, reason: string, limitMs?: number) {
  return ending(uuid, saveAndSettle({
    key: `ot-retire|${uuid}`,
    post: () => (limitMs ? within(api.retire(uuid, reason), limitMs) : api.retire(uuid, reason)),
    read: async () => (await api.names()).find((r) => r.uuid === uuid),
    done: (r) => r?.retired === true,
  }));
}

/** Versions of `t` that are still active although it replaced them (an Edit whose retire did not finish), oldest first. */
export const olderActive = (active: Array<OrderTemplate>, t: OrderTemplate): Array<string> =>
  olderVersions(active, (x) => x.replaces, t)
    .filter((x) => !x.retired)
    .map((x) => x.uuid)
    .reverse();

/**
 * BUG-0527: retires a template and, before it, every older version of it that is still active. The oldest goes first: if one
 * fails, the link from the newer to the older one is still among the active ones, so an old version is never left behind
 * looking like the only one.
 */
export async function retireWithOlder(api: TemplateApi, uuid: string, older: Array<string>, reason: string, limitMs?: number) {
  for (const o of older) {
    await retireTemplate(api, o, reason, limitMs);
  }
  return retireTemplate(api, uuid, reason, limitMs);
}

/**
 * New template, or Edit = create the new version (replaces = old) then retire the old one. If the retire fails the new
 * version is kept and `oldRetired` is false: the phone shows both and offers Retry (which looks first).
 * BUG-0386 (names unique on the server, retired rows too): read every name first; another ACTIVE template with the name
 * = TemplateNameInUseError, nothing written. Otherwise free the name: rename the old version (Edit keeping the name) and
 * any retired row holding it to oldVersionName (by uuid, so a retry renames again harmlessly), then create, then retire.
 * If the create fails the old version gets its name back (best effort); a duplicate refusal = TemplateNameInUseError.
 *
 * Lost replies (BUG-0475 round 2): the stock POST takes no client uuid, so a create is recognised by what it stored: for
 * an Edit the active row that says it replaces the old one, for New the same name and content as this opening of the
 * form sent before (`tryId`). It is looked for after a lost reply and before every send, so a second tap never makes a
 * second version: it goes on with the step that is missing.
 */
export async function saveTemplate(
  api: TemplateApi,
  input: { form: TemplateForm; cfg?: OrderEntryConfig; otherConceptUuid?: string; words?: SummaryWords; tryId?: string },
  old?: OrderTemplate,
  now: Date = new Date(),
): Promise<{ uuid: string; oldRetired: boolean; /** Whether the old one is retired could not be read. */ unsure?: boolean; found?: boolean }> {
  const f = input.form;
  const concept = f.kind === 'drug' ? f.drug?.conceptUuid : f.kind === 'lab' ? f.test?.uuid : input.otherConceptUuid;
  if (!concept) {
    throw new Error('order template: no concept');
  }
  const body: TemplateBody = {
    name: f.name.trim().slice(0, NAME_MAX),
    description: summaryLine(f, input.cfg, input.words),
    concept,
    ...(f.kind === 'drug' && f.drug ? { drug: f.drug.uuid } : {}),
    template: templateJson(f.kind, contentOf(f), { cfg: input.cfg, replaces: old?.uuid ?? null }),
  };
  /** My own earlier create, if the server has it. */
  const mine = (rows: Array<TemplateName>, sent: Pick<TemplateBody, 'name' | 'template'> | undefined) =>
    rows.find((r) => !r.retired && (old ? replacesOf(r.template) === old.uuid : Boolean(sent) && sameTemplateName(r.name, sent!.name) && sameJson(r.template, sent!.template)));
  const same = (r: TemplateName) => sameTemplateName(r.name, body.name) && sameJson(r.template, body.template);

  const all = await api.names();
  const before = mine(all, input.tryId ? lostCreates.get(input.tryId) : undefined);
  let uuid: string;
  if (before) {
    if (!same(before)) {
      throw new NewerVersionError();
    }
    uuid = before.uuid;
  } else {
    const holders = all.filter((r) => sameTemplateName(r.name, body.name));
    if (holders.some((r) => !r.retired && r.uuid !== old?.uuid)) {
      throw new TemplateNameInUseError();
    }
    // for another medicine or test the old one stands in another list, without its new version: its name must say it is old
    const moved = old && orderableKey(old) !== orderableKey({ kind: f.kind, concept: { uuid: concept }, ...(f.drug ? { drug: f.drug } : {}) });
    const oldHeldName = old && (moved || sameTemplateName(old.name, body.name) || holders.some((r) => r.uuid === old.uuid));
    const giveNameBack = async () => {
      if (old && oldHeldName) {
        await within(api.rename(old.uuid, old.name), SECOND_STEP_MS).catch(() => undefined);
      }
    };
    for (const r of holders.filter((x) => x.retired && x.uuid !== old?.uuid)) {
      await api.rename(r.uuid, oldVersionName(r.name, r.uuid, now));
    }
    if (old && oldHeldName) {
      try {
        await api.rename(old.uuid, oldVersionName(old.name, old.uuid, now));
      } catch (e) {
        if (unknownOutcome(e) !== 'transport') {
          throw e;
        }
        await giveNameBack();
        throw new ClientUuidError('not-saved'); // the new version was never sent
      }
    }
    try {
      ({ uuid } = await api.create(body));
    } catch (e) {
      if (isDuplicateNameError(e) || unknownOutcome(e) !== 'transport') {
        await giveNameBack();
        if (old && isDuplicateNameError(e)) {
          // BUG-0559: the name can be taken by another phone's new version of this same template
          const now2 = await within(api.names(), SETTLE_MS).catch(() => [] as Array<TemplateName>);
          if (mine(now2, undefined)) {
            throw new NewerVersionError();
          }
        }
        throw isDuplicateNameError(e) ? new TemplateNameInUseError() : e;
      }
      if (input.tryId) {
        lostCreates.set(input.tryId, { name: body.name, template: body.template });
      }
      let found: TemplateName | undefined;
      try {
        found = mine(await within(api.names(), SETTLE_MS), body);
      } catch {
        await giveNameBack(); // refused by the server (name in use) if the new version is there
        throw new ClientUuidError('not-saved', true);
      }
      if (!found) {
        await giveNameBack();
        throw new ClientUuidError('not-saved');
      }
      uuid = found.uuid;
    }
  }
  if (input.tryId) {
    lostCreates.delete(input.tryId);
  }
  const res = before ? { uuid, found: true } : { uuid };
  if (!old) {
    return { ...res, oldRetired: true };
  }
  try {
    const older = olderVersions(all, (r) => replacesOf(r.template) ?? (r.uuid === old.uuid ? old.replaces : undefined), { uuid: old.uuid, name: old.name, retired: false, template: all.find((r) => r.uuid === old.uuid)?.template });
    await retireWithOlder(api, old.uuid, older.filter((r) => !r.retired).map((r) => r.uuid).reverse(), replacedReason(uuid), SECOND_STEP_MS);
    return { ...res, oldRetired: true };
  } catch (e) {
    return { ...res, oldRetired: false, ...(isNotConfirmed(e) ? { unsure: true } : {}) };
  }
}

/**
 * BUG-0560: an Edit first gives the old version an "(old version …)" name (names are unique on the server, so the new one
 * cannot be made before); when the line breaks right after, the current template keeps that name. These are the ones: they
 * say that they are old, and no version replaced them.
 */
export const nameLeftOver = (active: Array<OrderTemplate>): Array<OrderTemplate> =>
  active.filter((t) => t.namedOld && !t.retired && !active.some((x) => x.replaces === t.uuid || (x.uuid !== t.uuid && sameTemplateName(x.name, t.name))));

/** Puts the true name back, after looking at every version there is (retired ones too). False = it is not such a case (any more). */
export async function putNameBack(api: TemplateApi, uuid: string): Promise<boolean> {
  const rows = await api.names();
  const row = rows.find((r) => r.uuid === uuid);
  // a very long name was cut to make room for the addition: the true name is not known any more
  if (!row || row.retired || !OLD_VERSION_SUFFIX.test(row.name) || row.name.length >= NAME_MAX - 1) {
    return false;
  }
  const name = displayName(row.name);
  if (rows.some((r) => r.uuid !== uuid && (replacesOf(r.template) === uuid || sameTemplateName(r.name, name)))) {
    return false;
  }
  await api.rename(uuid, name);
  return true;
}

/** Active templates that an active newer version says it replaced: the retire of an Edit did not finish. */
export function supersededTemplates(active: Array<OrderTemplate>): Array<{ old: OrderTemplate; newer: OrderTemplate }> {
  return active.flatMap((newer) => {
    const old = newer.replaces && !newer.retired ? active.find((x) => x.uuid === newer.replaces && !x.retired) : undefined;
    return old ? [{ old, newer }] : [];
  });
}

// ---------------------------------------------------------------- history (version chain)

/** Every version of the template's chain (old -> new links via `replaces`), newest first. */
export function versionChain(all: Array<OrderTemplate>, uuid: string): Array<OrderTemplate> {
  const byUuid = new Map(all.map((t) => [t.uuid, t]));
  const next = new Map<string, OrderTemplate>();
  all.forEach((t) => t.replaces && next.set(t.replaces, t));
  let newest = byUuid.get(uuid);
  if (!newest) {
    return [];
  }
  const seen = new Set<string>([newest.uuid]);
  while (next.get(newest.uuid) && !seen.has(next.get(newest.uuid)!.uuid)) {
    newest = next.get(newest.uuid)!;
    seen.add(newest.uuid);
  }
  const out: Array<OrderTemplate> = [newest];
  let cur: OrderTemplate | undefined = newest;
  while (cur?.replaces && byUuid.get(cur.replaces) && !out.some((x) => x.uuid === cur!.replaces)) {
    cur = byUuid.get(cur.replaces);
    out.push(cur!);
  }
  return out;
}
