/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */

/**
 * ai-gateway API contract v2 (docs/adr/0006-ai-gateway-and-assistant.md, TASK-0018), client side. v1 bodies
 * (no contractVersion) are still accepted.
 *
 * The phone never trusts the server blindly:
 * - read tools always run as `auto` (navigation / GET only);
 * - write tools are never `auto`: the server may pick `one_tap` or `review`, anything else becomes `one_tap`,
 *   and in a v1 body every write is `review` (the old prefilled-form behaviour);
 * - unknown tools, malformed args and dangling `patientFrom` references drop the action;
 * - the patient comes from the screen or from an earlier open_patient/search_by_phone in the same plan.
 */

export type AssistSource = 'llm' | 'rules' | 'off';
export type ContractVersion = 1 | 2;
export type ConfirmTier = 'auto' | 'one_tap' | 'review';
export type AssistScreen =
  | 'today'
  | 'patients'
  | 'tasks'
  | 'more'
  | 'summary'
  | 'vitals'
  | 'notes'
  | 'checkout'
  | 'appointments'
  | 'queue'
  | 'orders'
  | 'results'
  | 'messages'
  // TASK-0037: chart lists
  | 'allergies'
  | 'medicines'
  | 'problems'
  | 'visits';

export const SCREENS: ReadonlyArray<AssistScreen> = [
  'today',
  'patients',
  'tasks',
  'more',
  'summary',
  'vitals',
  'notes',
  'checkout',
  'appointments',
  'queue',
  'orders',
  'results',
  'messages',
  'allergies',
  'medicines',
  'problems',
  'visits',
];
/** Screens that belong to one patient (/patient/:uuid/<screen>). `appointments` falls back to today's list without a patient. */
export const PATIENT_SCREENS: ReadonlyArray<AssistScreen> = ['summary', 'vitals', 'notes', 'checkout', 'appointments', 'orders', 'results', 'allergies', 'medicines', 'problems', 'visits'];
/** Results list filters the screen already supports (?flagged=1 / ?new=1). */
export type ScreenFilter = 'flagged' | 'new';

export type VitalKeyV1 =
  | 'systolic'
  | 'diastolic'
  | 'pulse'
  | 'temperature'
  | 'respiratoryRate'
  | 'spo2'
  | 'weight'
  | 'height'
  // TASK-0024 Vitals+: flowsheet field ids (glucose, fluid volumes in mL); the gateway sends these at the review tier
  | 'glucose'
  | 'oralIntake'
  | 'ivIntake'
  | 'urineOutput'
  | 'drainOutput'
  | 'emesisOutput';
export const VITAL_KEYS_V1: ReadonlyArray<VitalKeyV1> = [
  'systolic',
  'diastolic',
  'pulse',
  'temperature',
  'respiratoryRate',
  'spo2',
  'weight',
  'height',
  'glucose',
  'oralIntake',
  'ivIntake',
  'urineOutput',
  'drainOutput',
  'emesisOutput',
];
export type VitalValues = Partial<Record<VitalKeyV1, number>>;

/** draft_clinical_note sections (TASK-0020). The app adds the read-only chart facts to Objective itself. */
export type NoteSectionKeyV2 = 'subjective' | 'objective' | 'assessment' | 'reasoning' | 'plan';
export const NOTE_SECTION_KEYS: ReadonlyArray<NoteSectionKeyV2> = ['subjective', 'objective', 'assessment', 'reasoning', 'plan'];
export type ClinicalNoteDraft = Partial<Record<NoteSectionKeyV2, string>>;

/**
 * draft_order words (TASK-0020): what the clinician said, as said. The order form matches them to the server's
 * own tests, drugs and option lists; anything it cannot match is left for the clinician to pick. Never signed here.
 */
export interface OrderDraftWords {
  kind: 'lab' | 'drug';
  name: string;
  urgency?: 'routine' | 'stat';
  dose?: number;
  doseUnit?: string;
  route?: string;
  frequency?: string;
  duration?: number;
  durationUnit?: string;
}

/** TASK-0037: renew / change dose / stop ONE active medicine. orderUuid is the chart's active order, set by the gateway. */
export interface MedChangeWords {
  name: string;
  change: 'renew' | 'change_dose' | 'stop';
  dose?: number;
  doseUnit?: string;
  frequency?: string;
  orderUuid?: string;
}

interface Base {
  /** Step id in the plan ("a1"). v1 bodies get one assigned. */
  id: string;
  summary: string;
  /** TASK-0037: the gateway's allergy alert for a drug order / renewal / dose change (the summary also starts with it). */
  alert?: string;
  /** Id of an earlier open_patient / search_by_phone step whose patient this step acts on. */
  patientFrom?: string;
}

export type AssistAction = Base &
  (
    | { tool: 'open_patient'; args: { query: string }; confirm: 'auto' }
    | { tool: 'search_by_phone'; args: { phone: string }; confirm: 'auto' }
    | { tool: 'open_screen'; args: { screen: AssistScreen; filter?: ScreenFilter }; confirm: 'auto' }
    | { tool: 'show_tasks'; args: { filter?: string }; confirm: 'auto' }
    | { tool: 'open_checkout'; args: { patientUuid?: string }; confirm: 'auto' }
    | { tool: 'record_vitals'; args: { patientUuid?: string; values: VitalValues }; confirm: 'one_tap' | 'review' }
    | { tool: 'draft_note'; args: { patientUuid?: string; text: string }; confirm: 'one_tap' | 'review' }
    | { tool: 'start_visit'; args: { patientUuid?: string; visitType?: string }; confirm: 'one_tap' | 'review' }
    | { tool: 'end_visit'; args: { patientUuid?: string }; confirm: 'one_tap' | 'review' }
    | { tool: 'check_in_appointment'; args: { patientUuid?: string }; confirm: 'one_tap' | 'review' }
    | {
        tool: 'book_appointment';
        args: { patientUuid?: string; service?: string; date?: string; time?: string; providerName?: string };
        confirm: 'one_tap' | 'review';
      }
    | { tool: 'add_to_queue'; args: { patientUuid?: string; queue?: string; priority?: string }; confirm: 'one_tap' | 'review' }
    | { tool: 'queue_transition'; args: { patientUuid?: string; action: 'call' | 'done' }; confirm: 'one_tap' | 'review' }
    // TASK-0020 (clinician): review_labs is a read; the two drafts open a form whose own Save note / Sign order tap writes.
    | { tool: 'review_labs'; args: { patientUuid?: string }; confirm: 'auto' }
    | { tool: 'draft_clinical_note'; args: ClinicalNoteDraft & { patientUuid?: string }; confirm: 'one_tap' | 'review' }
    | { tool: 'draft_order'; args: OrderDraftWords & { patientUuid?: string }; confirm: 'one_tap' | 'review' }
    // TASK-0021: the bot drafts recipient + text; the Messages thread opens prefilled and only the human's Send tap sends.
    | { tool: 'send_message'; args: { to: string; text: string }; confirm: 'one_tap' | 'review' }
    // TASK-0037 (chart agent): each opens the chart's own form/sheet; its Sign order / Save tap is the only write.
    | { tool: 'change_medication'; args: MedChangeWords & { patientUuid?: string }; confirm: 'one_tap' | 'review' }
    | { tool: 'add_allergy'; args: { patientUuid?: string; allergen: string; reaction?: string; severity?: 'mild' | 'moderate' | 'severe' }; confirm: 'one_tap' | 'review' }
    | { tool: 'start_episode'; args: { patientUuid?: string; name?: string }; confirm: 'one_tap' | 'review' }
    | { tool: 'end_episode'; args: { patientUuid?: string }; confirm: 'one_tap' | 'review' }
  );

export type ToolName = AssistAction['tool'];
export type ActionOf<T extends ToolName> = Extract<AssistAction, { tool: T }>;

export const READ_TOOLS: ReadonlyArray<ToolName> = ['open_patient', 'search_by_phone', 'open_screen', 'show_tasks', 'open_checkout', 'review_labs'];
export const WRITE_TOOLS: ReadonlyArray<ToolName> = [
  'record_vitals',
  'draft_note',
  'start_visit',
  'end_visit',
  'check_in_appointment',
  'book_appointment',
  'add_to_queue',
  'queue_transition',
  'draft_clinical_note',
  'draft_order',
  'send_message',
  'change_medication',
  'add_allergy',
  'start_episode',
  'end_episode',
];
export const ALL_TOOLS: ReadonlyArray<ToolName> = [...READ_TOOLS, ...WRITE_TOOLS];
/** Steps whose result is a patient other steps can bind to with patientFrom. */
export const PATIENT_SOURCES: ReadonlyArray<ToolName> = ['open_patient', 'search_by_phone'];
/** Steps that act on one patient (bound to the screen's patient or a patientFrom source). */
export const PATIENT_SCOPED: ReadonlyArray<ToolName> = ['open_checkout', 'review_labs', ...WRITE_TOOLS.filter((t) => t !== 'send_message')];

export const isWrite = (tool: ToolName) => WRITE_TOOLS.includes(tool);
export const isPatientScoped = (a: AssistAction) =>
  PATIENT_SCOPED.includes(a.tool) || (a.tool === 'open_screen' && PATIENT_SCREENS.includes(a.args.screen) && a.args.screen !== 'appointments') || Boolean(a.patientFrom);

/** Tier policy. Reads are always auto; writes never are. v1: every write opens the prefilled form. */
export function tierFor(tool: ToolName, proposed: unknown, version: ContractVersion): ConfirmTier {
  if (!isWrite(tool)) {
    return 'auto';
  }
  if (version === 1) {
    return 'review';
  }
  return proposed === 'review' ? 'review' : 'one_tap';
}

/**
 * TASK-0037: the open chart's summary sent with each message while a chart is open (assistant/chart-context.ts).
 * A list left out = not loaded (unknown); [] = none recorded.
 */
export interface AssistChart {
  patient?: { name?: string; age?: number; sex?: string };
  allergyStatus?: 'none' | 'unknown' | 'recorded';
  allergies?: Array<{ allergen: string; severity?: string; reactions?: Array<string> }>;
  medications?: Array<{ name: string; dose?: string; route?: string; frequency?: string; id?: string }>;
  labs?: Array<{ test: string; value: string; unit?: string; flag?: string; date?: string }>;
  vitals?: Array<{ name: string; value: string; unit?: string; date?: string }>;
  conditions?: Array<string>;
  episode?: { title?: string; since?: string } | null;
  visit?: { type?: string; since?: string } | null;
}

export interface AssistContext {
  screen: AssistScreen;
  patientUuid?: string;
  /** TASK-0037: chart summary (only inside a chart); the gateway then locks the plan to this patient server-side too. */
  chart?: AssistChart;
}

export interface AssistRequest {
  message: string;
  context: AssistContext;
}

export interface AssistResponse {
  contractVersion: ContractVersion;
  source: AssistSource;
  reply: string;
  actions: Array<AssistAction>;
  /** Tools the gateway refused for this user (persona privileges). Shown as "You don't have access". */
  deniedTools?: Array<ToolName>;
  /** Engine that answered (TASK-0019): only set when source is llm. */
  provider?: AnsweringEngine;
}

export type AnsweringEngine = 'medgemma' | 'claude-code';

export interface AssistStatus {
  mode: string;
  provider?: string | null;
  model?: string | null;
  features: { assistant: boolean };
}

const MAX_QUERY = 100;
const MAX_FILTER = 60;
const MAX_NAME = 80;
const MAX_NOTE = 4000;
const MAX_MESSAGE = 2000;
const MAX_REPLY = 400;
export const MAX_ACTIONS = 6;
const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const ID_RE = /^[A-Za-z0-9_-]{1,20}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]?\d|2[0-3]):[0-5]\d$/;
const PHONE_RE = /^\+?[\d\s().-]{6,24}$/;

export function isUuid(v: unknown): v is string {
  return typeof v === 'string' && UUID_RE.test(v);
}

const str = (v: unknown, max: number): string | undefined => {
  if (typeof v !== 'string') {
    return undefined;
  }
  const s = v.trim();
  return s && s.length <= max ? s : undefined;
};

/** Numbers only, finite and positive. No clinical range here: ranges come from the backend (vitals.resource). */
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined);

/** Phone as digits (and a leading +) for the search; null when it does not look like a phone number. */
export function normalisePhone(v: unknown): string | undefined {
  const s = str(v, 30);
  if (!s || !PHONE_RE.test(s)) {
    return undefined;
  }
  const digits = s.replace(/[^\d+]/g, '').replace(/(?!^)\+/g, '');
  return digits.replace(/\D/g, '').length >= 6 ? digits : undefined;
}

export function vitalsLine(v: VitalValues): string {
  const parts: Array<string> = [];
  if (v.systolic !== undefined && v.diastolic !== undefined) {
    parts.push(`BP ${v.systolic}/${v.diastolic}`);
  }
  const short: Record<VitalKeyV1, string> = {
    systolic: 'SBP',
    diastolic: 'DBP',
    pulse: 'Pulse',
    temperature: 'Temp',
    respiratoryRate: 'RR',
    spo2: 'SpO₂',
    weight: 'Wt',
    height: 'Ht',
    glucose: 'Glucose',
    oralIntake: 'Oral in',
    ivIntake: 'IV in',
    urineOutput: 'Urine out',
    drainOutput: 'Drain out',
    emesisOutput: 'Emesis',
  };
  for (const k of VITAL_KEYS_V1) {
    if (v[k] === undefined || ((k === 'systolic' || k === 'diastolic') && v.systolic !== undefined && v.diastolic !== undefined)) {
      continue;
    }
    parts.push(`${short[k]} ${v[k]}`);
  }
  return parts.join(', ');
}

type Draft = { tool: ToolName; args: Record<string, unknown> };

const cap = (s: string) => `${s.charAt(0).toUpperCase()}${s.slice(1)}`;
const clip = (s: string, n = 60) => (s.length > n ? `${s.slice(0, n - 3)}...` : s);

/** Fallback summary when the server sent none (the gateway normally does). */
function summaryFor(a: Draft, tier: ConfirmTier): string {
  const r = tier === 'review' ? ' (review)' : '';
  const g = a.args as Record<string, string | undefined> & { values?: VitalValues };
  switch (a.tool) {
    case 'open_patient':
      return `Open patient: ${g.query}`;
    case 'search_by_phone':
      return `Find patient by phone: ${g.phone}`;
    case 'open_screen':
      return `Go to ${cap(String(g.screen))}`;
    case 'show_tasks':
      return g.filter ? `Show tasks: ${g.filter}` : 'Show my tasks';
    case 'open_checkout':
      return 'Open checkout';
    case 'record_vitals':
      return `Record vitals${r}: ${vitalsLine(g.values ?? {})}`;
    case 'draft_note':
      return `${tier === 'review' ? 'Draft note (review)' : 'Save note'}: ${clip(String(g.text))}`;
    case 'start_visit':
      return g.visitType ? `Start visit: ${g.visitType}` : 'Start visit';
    case 'end_visit':
      return 'End visit';
    case 'check_in_appointment':
      return 'Check in for today’s appointment';
    case 'book_appointment':
      return `Book appointment${g.service ? `: ${g.service}` : ''}${g.date ? `, ${g.date}` : ''}${g.time ? ` ${g.time}` : ''}`;
    case 'add_to_queue':
      return `Add to queue${g.queue ? `: ${g.queue}` : ''}${g.priority ? ` (${g.priority})` : ''}`;
    case 'queue_transition':
      return g.action === 'call' ? 'Call in from the queue' : 'Done: take out of the queue';
    case 'review_labs':
      return 'Review lab results (flagged first)';
    case 'draft_clinical_note':
      return `Clinician note (review)${g.assessment ? `: ${clip(String(g.assessment))}` : ''}`;
    case 'draft_order': {
      const o = a.args as unknown as OrderDraftWords;
      const line =
        o.kind === 'lab'
          ? `${o.name}${o.urgency === 'stat' ? ' (STAT)' : ''}`
          : [o.name, o.dose !== undefined ? `${o.dose}${o.doseUnit ? ` ${o.doseUnit}` : ''}` : '', o.route, o.frequency, o.duration !== undefined ? `${o.duration} ${o.durationUnit ?? ''}`.trim() : '']
              .filter(Boolean)
              .join(' ');
      return `${o.kind === 'lab' ? 'Lab order' : 'Medicine order'} to sign: ${clip(line, 80)}`;
    }
    case 'send_message':
      return `Message ${g.to}: ${clip(String(g.text))}`;
    case 'change_medication': {
      const verb = g.change === 'renew' ? 'Renew' : g.change === 'stop' ? 'Stop' : 'Change dose';
      return `${verb} (order to sign): ${g.name}`;
    }
    case 'add_allergy':
      return `Add allergy${r}: ${[g.allergen, g.reaction, g.severity].filter(Boolean).join(', ')}`;
    case 'start_episode':
      return g.name ? `Start episode: ${g.name}` : 'Start episode';
    case 'end_episode':
      return 'End the open episode';
  }
}

const MAX_SECTION = 2000;
const ORDER_KINDS = ['lab', 'drug'] as const;

/** draft_clinical_note args: known sections only, each trimmed and capped; at least one with text. */
function cleanNoteDraft(args: Record<string, unknown>): ClinicalNoteDraft | null {
  const out: ClinicalNoteDraft = {};
  for (const k of NOTE_SECTION_KEYS) {
    const s = str(args[k], MAX_SECTION);
    if (s) {
      out[k] = s;
    }
  }
  return Object.keys(out).length ? out : null;
}

/** draft_order args: kind + name required; numbers positive; drug fields only on drug orders. */
function cleanOrderDraft(args: Record<string, unknown>): OrderDraftWords | null {
  const kind = ORDER_KINDS.find((k) => k === args.kind);
  const name = str(args.name, MAX_NAME);
  if (!kind || !name) {
    return null;
  }
  if (kind === 'lab') {
    const u = typeof args.urgency === 'string' ? args.urgency.toLowerCase() : undefined;
    return { kind, name, ...(u === 'stat' ? { urgency: u } : {}) }; // routine = the form's default
  }
  const word = (k: string) => {
    const s = str(args[k], 40);
    return s ? { [k]: s } : {};
  };
  const n = (k: string) => (num(args[k]) !== undefined ? { [k]: num(args[k]) } : {});
  return { kind, name, ...n('dose'), ...word('doseUnit'), ...word('route'), ...word('frequency'), ...n('duration'), ...word('durationUnit') } as OrderDraftWords;
}

/** Validate one proposed action's tool + args. Returns null when it must be dropped. */
function cleanArgs(r: { tool?: unknown; args?: unknown }): Draft | null {
  const args = (r.args && typeof r.args === 'object' ? r.args : {}) as Record<string, unknown>;
  const patientUuid = isUuid(args.patientUuid) ? { patientUuid: args.patientUuid } : {};
  const opt = (k: string, v: unknown, max = MAX_NAME) => {
    const s = str(v, max);
    return s ? { [k]: s } : {};
  };
  switch (r.tool) {
    case 'open_patient': {
      const query = str(args.query, MAX_QUERY);
      return query ? { tool: 'open_patient', args: { query } } : null;
    }
    case 'search_by_phone': {
      const phone = normalisePhone(args.phone);
      return phone ? { tool: 'search_by_phone', args: { phone } } : null;
    }
    case 'open_screen': {
      const screen = SCREENS.find((s) => s === args.screen);
      const filter = screen === 'results' && (args.filter === 'flagged' || args.filter === 'new') ? { filter: args.filter } : {};
      return screen ? { tool: 'open_screen', args: { screen, ...filter } } : null;
    }
    case 'show_tasks':
      return { tool: 'show_tasks', args: { ...opt('filter', args.filter, MAX_FILTER) } };
    case 'open_checkout':
      return { tool: 'open_checkout', args: { ...patientUuid } };
    case 'record_vitals': {
      const v = (args.values && typeof args.values === 'object' ? args.values : {}) as Record<string, unknown>;
      const values: VitalValues = {};
      for (const k of VITAL_KEYS_V1) {
        const n = num(v[k]);
        if (n !== undefined) {
          values[k] = n;
        }
      }
      return Object.keys(values).length ? { tool: 'record_vitals', args: { values, ...patientUuid } } : null;
    }
    case 'draft_note': {
      const text = str(args.text, MAX_NOTE);
      return text ? { tool: 'draft_note', args: { text, ...patientUuid } } : null;
    }
    case 'start_visit':
      return { tool: 'start_visit', args: { ...opt('visitType', args.visitType), ...patientUuid } };
    case 'end_visit':
      return { tool: 'end_visit', args: { ...patientUuid } };
    case 'check_in_appointment':
      return { tool: 'check_in_appointment', args: { ...patientUuid } };
    case 'book_appointment': {
      const d = str(args.date, 12)?.toLowerCase();
      const date = d && (d === 'today' || d === 'tomorrow' || DATE_RE.test(d)) ? { date: d } : {};
      const t = str(args.time, 5);
      const time = t && TIME_RE.test(t) ? { time: t.padStart(5, '0') } : {};
      return { tool: 'book_appointment', args: { ...opt('service', args.service), ...date, ...time, ...opt('providerName', args.providerName), ...patientUuid } };
    }
    case 'add_to_queue':
      return { tool: 'add_to_queue', args: { ...opt('queue', args.queue), ...opt('priority', args.priority), ...patientUuid } };
    case 'queue_transition':
      return args.action === 'call' || args.action === 'done' ? { tool: 'queue_transition', args: { action: args.action, ...patientUuid } } : null;
    case 'review_labs':
      return { tool: 'review_labs', args: { ...patientUuid } };
    case 'draft_clinical_note': {
      const sections = cleanNoteDraft(args);
      return sections ? { tool: 'draft_clinical_note', args: { ...sections, ...patientUuid } } : null;
    }
    case 'draft_order': {
      const words = cleanOrderDraft(args);
      return words ? { tool: 'draft_order', args: { ...words, ...patientUuid } } : null;
    }
    case 'send_message': {
      // recipient as the user said it (matched to the staff list on the phone); never a patient field
      const to = str(args.to, MAX_NAME);
      const text = str(args.text, MAX_MESSAGE);
      return to && text ? { tool: 'send_message', args: { to, text } } : null;
    }
    case 'change_medication': {
      const name = str(args.name, MAX_NAME);
      const change = args.change === 'renew' || args.change === 'change_dose' || args.change === 'stop' ? args.change : undefined;
      if (!name || !change) {
        return null;
      }
      const dose = change === 'change_dose' && num(args.dose) !== undefined ? { dose: num(args.dose) } : {};
      const words = change === 'change_dose' ? { ...opt('doseUnit', args.doseUnit, 30), ...opt('frequency', args.frequency, 40) } : {};
      const order = isUuid(args.orderUuid) ? { orderUuid: args.orderUuid } : {};
      return { tool: 'change_medication', args: { name, change, ...dose, ...words, ...order, ...patientUuid } };
    }
    case 'add_allergy': {
      const allergen = str(args.allergen, MAX_NAME);
      const sev = args.severity === 'mild' || args.severity === 'moderate' || args.severity === 'severe' ? { severity: args.severity } : {};
      return allergen ? { tool: 'add_allergy', args: { allergen, ...opt('reaction', args.reaction), ...sev, ...patientUuid } } : null;
    }
    case 'start_episode':
      return { tool: 'start_episode', args: { ...opt('name', args.name), ...patientUuid } };
    case 'end_episode':
      return { tool: 'end_episode', args: { ...patientUuid } };
    default:
      return null;
  }
}

/** Validate one proposed action (v1 when `version` is 1). Returns null when it must be dropped. */
export function cleanAction(raw: unknown, version: ContractVersion = 1, fallbackId = 'a1'): AssistAction | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const r = raw as { id?: unknown; tool?: unknown; args?: unknown; summary?: unknown; confirm?: unknown; patientFrom?: unknown; alert?: unknown };
  const base = cleanArgs(r);
  if (!base) {
    return null;
  }
  const confirm = tierFor(base.tool, r.confirm, version);
  const id = typeof r.id === 'string' && ID_RE.test(r.id) ? r.id : fallbackId;
  const patientFrom = version === 2 && typeof r.patientFrom === 'string' && ID_RE.test(r.patientFrom) ? r.patientFrom : undefined;
  if (version === 2 && r.patientFrom !== undefined && !patientFrom) {
    return null; // a patient reference we cannot follow must not fall back to "the current patient"
  }
  const summary = str(r.summary, 300) ?? summaryFor(base, confirm);
  const alert = str(r.alert, 200);
  return { ...base, id, summary, confirm, ...(patientFrom ? { patientFrom } : {}), ...(alert ? { alert } : {}) } as AssistAction;
}

/** Validate a whole /v1/assist response (v1 or v2). Throws on a body that is not the contract. */
export function parseAssistResponse(raw: unknown): AssistResponse {
  if (!raw || typeof raw !== 'object') {
    throw new Error('assist: not an object');
  }
  const r = raw as { contractVersion?: unknown; source?: unknown; reply?: unknown; actions?: unknown; deniedTools?: unknown };
  const version: ContractVersion = r.contractVersion === 2 ? 2 : 1;
  const source: AssistSource = r.source === 'llm' || r.source === 'rules' || r.source === 'off' ? r.source : 'rules';
  const reply = typeof r.reply === 'string' ? r.reply.replace(/\s+/g, ' ').trim().slice(0, MAX_REPLY) : '';
  const actions: Array<AssistAction> = [];
  const seen = new Set<string>();
  for (const [i, a] of (Array.isArray(r.actions) ? r.actions : []).entries()) {
    if (actions.length >= MAX_ACTIONS) {
      break;
    }
    const c = cleanAction(a, version, `a${i + 1}`);
    if (!c) {
      continue;
    }
    const id = seen.has(c.id) ? `a${i + 1}x` : c.id;
    // patientFrom must name an EARLIER patient source in this plan; otherwise the step is dropped.
    if (c.patientFrom) {
      const src = actions.find((x) => x.id === c.patientFrom);
      if (!src || !PATIENT_SOURCES.includes(src.tool)) {
        continue;
      }
    }
    seen.add(id);
    actions.push({ ...c, id });
  }
  const deniedTools = (Array.isArray(r.deniedTools) ? r.deniedTools : []).filter((t): t is ToolName => ALL_TOOLS.includes(t as ToolName));
  const rp = (r as { provider?: unknown }).provider;
  const provider = source === 'llm' && (rp === 'medgemma' || rp === 'claude-code') ? { provider: rp as AnsweringEngine } : {};
  return { contractVersion: version, source, reply, actions, ...(deniedTools.length ? { deniedTools: Array.from(new Set(deniedTools)) } : {}), ...provider };
}

/** Which screen the user is on, for the request context and the suggestion chips. */
export function contextFromPath(pathname: string): AssistContext {
  const m = pathname.match(/^\/patient\/([^/]+)\/([a-z]+)/);
  if (m) {
    const screen = (PATIENT_SCREENS as ReadonlyArray<string>).includes(m[2]) ? (m[2] as AssistScreen) : 'summary';
    return { screen, patientUuid: decodeURIComponent(m[1]) };
  }
  const first = pathname.split('/').filter(Boolean)[0];
  const screen = (SCREENS as ReadonlyArray<string>).includes(first) ? (first as AssistScreen) : 'today';
  return { screen };
}
