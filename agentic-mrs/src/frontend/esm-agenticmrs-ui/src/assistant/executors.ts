/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { newClientUuid } from '../utils/client-uuid';
import { offerCardUuid } from './card-uuid';
import type { PersonLite } from '../resources/today.resource';
import type { PatientSearchFn } from './client';
import {
  type AssistAction,
  type AssistContext,
  type AssistScreen,
  type ClinicalNoteDraft,
  type OrderDraftWords,
  type QueuePriorityWord,
  type VaccineWords,
  type VitalValues,
  isWrite,
} from './contract';

/**
 * Deterministic executors for assistant actions that do NOT write (ADR 0006, TASK-0018):
 * - auto tier (reads): navigate, or search patients (GET);
 * - review tier (writes that need a human to finish): open the existing screen/form prefilled through route
 *   state. The screen's own Save button is the only write.
 * One-tap cards open the same screens: the screen's own button (Save vitals, Sign order, Stop medicine…) is the only
 * write (BUG-0037). This function never writes,
 * whatever tier an action carries. There is no executor for orders, billing submission, payments or permissions.
 */

/** Route state the screens read once to prefill a draft or open a sheet (use-assistant-draft.ts). */
export interface AssistantDraftState {
  assistantDraft?: {
    vitals?: VitalValues;
    note?: string;
    /** Patient summary (BUG-0051) or appointments: open "Book appointment" with these picked. */
    booking?: { serviceUuid?: string; date?: string; time?: string };
    /** Patient summary: open one of its sheets. */
    sheet?: 'startVisit' | 'endVisit' | 'addToQueue';
    /** BUG-0054: with sheet 'addToQueue': the proposed queue word and priority; the sheet's Add tap is the only write. */
    queueAdd?: { queue?: string; priority?: QueuePriorityWord };
    /** Clinician note sections (draft_clinical_note, TASK-0020): prefilled, saved only by the Save note tap. */
    clinicalNote?: ClinicalNoteDraft;
    /** Order words (draft_order, TASK-0020): the order form resolves them; only the "Sign order" tap posts. */
    order?: OrderDraftWords;
    /** TASK-0039 #8: every lab test of a grouped draft (the first one is `order` too): one basket, one Sign. */
    orders?: Array<OrderDraftWords>;
    /** send_message (TASK-0021): Messages matches `to` to a colleague and prefills the composer; only the Send tap sends. */
    message?: { to: string; text: string };
    /**
     * TASK-0037 chart agent, read by the screens (use-assistant-draft.ts): Allergies opens Add allergy prefilled;
     * Medicines scrolls to the medicine and opens its Stop confirm; the order form prefills the NEW dose for a dose
     * change; the Summary opens the episode sheet. Each screen's own Save / Stop medicine / Sign / Start tap is the
     * only write; nothing is written from here.
     */
    allergy?: { allergen: string; reaction?: string; severity?: string };
    /** orderUuid: the chart's active order the gateway bound (Medicines finds the row by it, else by name). */
    medChange?: {
      name: string;
      change: 'renew' | 'change_dose' | 'stop';
      dose?: number;
      doseUnit?: string;
      frequency?: string;
      orderUuid?: string;
    };
    episode?: { action: 'start' | 'end'; name?: string };
    /** TASK-0040: Summary opens Send to… with this destination word / raised priority; its Send tap is the only write. */
    sendTo?: { queue?: string; priority?: QueuePriorityWord };
    /** TASK-0040: Immunizations opens Give vaccines with these ticked; its Save tap is the only write. */
    immunization?: { vaccines: Array<VaccineWords>; date?: string };
  };
}

const cardUuids = new WeakMap<AssistAction, string>();

/**
 * TASK-0052: the client uuid of one assistant write card, minted the first time the card is shown (ActionCard calls
 * this on render) and kept on that card for every tap. Not sent anywhere from here.
 */
export function cardClientUuid(action: AssistAction): string {
  let u = cardUuids.get(action);
  if (!u) {
    u = newClientUuid();
    cardUuids.set(action, u);
  }
  return u;
}

/** BUG-0054: the add_to_queue card's free-text priority as the sheet's word ("urgent"), or undefined (sheet default). */
export function priorityWord(p: string | undefined): QueuePriorityWord | undefined {
  const w = p?.trim().toLowerCase();
  if (!w) {
    return undefined;
  }
  if (w.includes('emergency')) {
    return 'emergency';
  }
  if (w.includes('not urgent') || w === 'normal' || w === 'routine') {
    return 'normal';
  }
  return w.includes('urgent') ? 'urgent' : undefined;
}

export type ExecResult =
  | { kind: 'navigated'; to: string }
  | { kind: 'pick'; query: string; patients: Array<PersonLite> }
  | { kind: 'message'; text: string; level: 'info' | 'warning' };

export interface ExecDeps {
  navigate: (to: string, opts?: { state?: AssistantDraftState }) => void;
  searchPatients: PatientSearchFn;
  context: AssistContext;
  t: (key: string, fallback: string, opts?: Record<string, unknown>) => string;
  signal?: AbortSignal;
  /** The patient this step is bound to (plan binding: screen at send time, or patientFrom). Defaults to the screen's. */
  patientUuid?: string;
}

const TASK_ANCHORS: Record<string, string> = {
  critical: '#critical',
  urgent: '#critical',
  results: '#critical',
  waiting: '#queue',
  queue: '#queue',
  bill: '#bills',
  bills: '#bills',
  billing: '#bills',
  payment: '#bills',
};

/** Which patient a patient-scoped action may act on: the bound one, never another one from the response. */
export function resolvePatient(
  action: AssistAction,
  deps: Pick<ExecDeps, 'context' | 't' | 'patientUuid'>,
): { uuid: string } | { error: string } {
  const bound = deps.patientUuid ?? deps.context.patientUuid;
  const proposed = 'patientUuid' in action.args ? action.args.patientUuid : undefined;
  if (!bound) {
    return { error: deps.t('assistOpenPatientFirst', 'Open a patient first, then ask again.') };
  }
  if (proposed && proposed !== bound) {
    return { error: deps.t('assistOtherPatient', 'That was for a different patient. Nothing was opened.') };
  }
  return { uuid: bound };
}

export type PatientScreen =
  | 'summary'
  | 'vitals'
  | 'notes'
  | 'checkout'
  | 'notes/new'
  | 'appointments'
  | 'orders'
  | 'results'
  | 'orders/new'
  | 'allergies'
  | 'medicines'
  | 'problems'
  | 'visits'
  | 'immunizations';

/**
 * TASK-0042 #16: where each finish-a-visit target opens. Summary sheets via `?open=` (patient-summary.component.tsx),
 * the hand-over form via `notes/new?kind=handover` (Lane B #11 contract), medicine review on Medicines (its "Review
 * medicines" button is the next tap).
 */
export const FINISH_ROUTES: Partial<Record<AssistScreen, { screen: PatientScreen; query: string }>> = {
  'visit-summary': { screen: 'summary', query: '?open=visit-summary' },
  'discharge-summary': { screen: 'summary', query: '?open=discharge-summary' },
  admit: { screen: 'summary', query: '?open=admit' },
  handover: { screen: 'notes/new', query: '?kind=handover' },
  'med-review': { screen: 'medicines', query: '' },
};

export function patientRoute(uuid: string, screen: PatientScreen) {
  return `/patient/${encodeURIComponent(uuid)}/${screen}`;
}

async function findPatient(query: string, deps: ExecDeps, none: string): Promise<ExecResult> {
  const patients = await deps.searchPatients(query, deps.signal);
  if (patients.length === 1) {
    deps.navigate(patientRoute(patients[0].uuid, 'summary'), undefined);
    return { kind: 'navigated', to: patientRoute(patients[0].uuid, 'summary') };
  }
  if (patients.length === 0) {
    return { kind: 'message', level: 'info', text: none };
  }
  return { kind: 'pick', query, patients: patients.slice(0, 10) };
}

/** Review tier: open the screen where a human finishes the write. Never writes. */
export function openReview(
  action: AssistAction,
  deps: ExecDeps,
  extra?: AssistantDraftState['assistantDraft'],
): ExecResult {
  if (action.tool === 'send_message') {
    // Not patient-bound and never sent from here: open Messages with the draft; the human picks/confirms and taps Send.
    deps.navigate('/messages', {
      state: { assistantDraft: { message: { to: action.args.to, text: action.args.text } } },
    });
    return { kind: 'navigated', to: '/messages' };
  }
  const p = resolvePatient(action, deps);
  if ('error' in p) {
    return { kind: 'message', level: 'info', text: p.error };
  }
  // TASK-0052: the card's uuid is handed to the form it opens (card-uuid.ts; the route state is unchanged)
  const go = (to: string, draft?: AssistantDraftState['assistantDraft']): ExecResult => {
    const d = draft || extra ? { ...(draft ?? {}), ...(extra ?? {}) } : undefined;
    offerCardUuid(to, cardClientUuid(action));
    deps.navigate(to, d ? { state: { assistantDraft: d } } : undefined);
    return { kind: 'navigated', to };
  };
  switch (action.tool) {
    case 'record_vitals':
      return go(patientRoute(p.uuid, 'vitals'), { vitals: { ...action.args.values } });
    case 'draft_note':
      return go(patientRoute(p.uuid, 'notes/new'), { note: action.args.text });
    case 'draft_clinical_note': {
      const { patientUuid: _p, ...sections } = action.args;
      return go(patientRoute(p.uuid, 'notes/new'), { clinicalNote: sections });
    }
    case 'draft_order': {
      // Never signs: opens the order form with the words filled in; the clinician's "Sign order" tap is the only POST.
      const { patientUuid: _p, more, ...words } = action.args;
      return go(patientRoute(p.uuid, 'orders/new'), {
        order: words,
        ...(more?.length ? { orders: [words, ...more] } : {}),
      });
    }
    case 'change_medication': {
      // TASK-0037: renew / change dose open the order form on THE active order (?renew= / ?change=, TASK-0036): its
      // Sign order tap is the only write. Stop, or no order bound: the Medicines list, where the clinician taps Stop.
      const { patientUuid: _p, orderUuid, ...words } = action.args;
      if (orderUuid && words.change !== 'stop') {
        const mode = words.change === 'renew' ? 'renew' : 'change';
        return go(`${patientRoute(p.uuid, 'orders/new')}?${mode}=${encodeURIComponent(orderUuid)}`, {
          medChange: words,
        });
      }
      // Stop: Medicines finds the row (by the bound order, else the name) and opens its Stop confirm; it never stops it
      return go(patientRoute(p.uuid, 'medicines'), { medChange: { ...words, ...(orderUuid ? { orderUuid } : {}) } });
    }
    case 'add_allergy': {
      const { patientUuid: _p, ...allergy } = action.args;
      return go(patientRoute(p.uuid, 'allergies'), { allergy });
    }
    case 'start_episode':
      return go(patientRoute(p.uuid, 'summary'), {
        episode: { action: 'start', ...(action.args.name ? { name: action.args.name } : {}) },
      });
    case 'end_episode':
      return go(patientRoute(p.uuid, 'summary'), { episode: { action: 'end' } });
    case 'start_visit':
      return go(patientRoute(p.uuid, 'summary'), { sheet: 'startVisit' });
    case 'end_visit':
      return go(patientRoute(p.uuid, 'summary'), { sheet: 'endVisit' });
    case 'add_to_queue':
    {
      // BUG-0054: the card's queue and priority words prefill the sheet (same matching as Send to)
      const priority = priorityWord(action.args.priority);
      return go(patientRoute(p.uuid, 'summary'), {
        sheet: 'addToQueue',
        ...(action.args.queue || priority ? { queueAdd: { ...(action.args.queue ? { queue: action.args.queue } : {}), ...(priority ? { priority } : {}) } } : {}),
      });
    }
    case 'check_in_appointment':
      return go(patientRoute(p.uuid, 'appointments'));
    case 'book_appointment':
      // BUG-0051: the booking sheet opens on the summary (as the summary's Book does) with the proposed day and time
      return go(patientRoute(p.uuid, 'summary'), {
        booking: { ...(action.args.date ? { date: action.args.date } : {}), ...(action.args.time ? { time: action.args.time } : {}) },
      });
    case 'queue_transition':
      if (action.args.action === 'send') {
        return go(patientRoute(p.uuid, 'summary'), {
          sendTo: {
            ...(action.args.queue ? { queue: action.args.queue } : {}),
            ...(action.args.priority ? { priority: action.args.priority } : {}),
          },
        });
      }
      return go('/queue');
    case 'add_immunization':
      return go(patientRoute(p.uuid, 'immunizations'), {
        immunization: { vaccines: action.args.vaccines, ...(action.args.date ? { date: action.args.date } : {}) },
      });
    default:
      return go(patientRoute(p.uuid, 'summary'));
  }
}

export async function executeAction(action: AssistAction, deps: ExecDeps): Promise<ExecResult> {
  const { t } = deps;
  const go = (to: string): ExecResult => {
    deps.navigate(to, undefined);
    return { kind: 'navigated', to };
  };
  if (isWrite(action.tool)) {
    // Writes are never run from here (BUG-0037): one_tap and review cards both open the prefilled form or sheet;
    // that screen's own Save / Sign / Send tap is the only write. Tests: no-write-without-confirm.test.tsx.
    return openReview(action, deps);
  }
  switch (action.tool) {
    case 'open_patient': {
      const query = action.args.query.trim();
      return findPatient(
        query,
        deps,
        t('assistNoPatient', 'No patient found for "{{query}}". Check the spelling or search by ID.', { query }),
      );
    }
    case 'search_by_phone': {
      const phone = action.args.phone;
      return findPatient(
        phone,
        deps,
        t('assistNoPhone', 'No patient found with phone {{phone}}. Check the number or search by name.', { phone }),
      );
    }
    case 'open_screen': {
      const s = action.args.screen;
      const bound = deps.patientUuid ?? deps.context.patientUuid;
      if (s === 'appointments') {
        return bound ? go(patientRoute(bound, 'appointments')) : go('/patients?list=appointments');
      }
      // TASK-0042 #16: finishing a visit or a stay opens the chart's own sheet / form; its tap is the only write
      const finish = FINISH_ROUTES[s];
      if (finish) {
        const p = resolvePatient(action, deps);
        return 'error' in p ? { kind: 'message', level: 'info', text: p.error } : go(`${patientRoute(p.uuid, finish.screen)}${finish.query}`);
      }
      if (
        s === 'summary' ||
        s === 'vitals' ||
        s === 'notes' ||
        s === 'checkout' ||
        s === 'orders' ||
        s === 'results' ||
        s === 'allergies' ||
        s === 'medicines' ||
        s === 'problems' ||
        s === 'visits'
      ) {
        const p = resolvePatient(action, deps);
        // TASK-0037: results filters the screen already supports (?flagged=1 / ?new=1)
        const q = s === 'results' && action.args.filter ? `?${action.args.filter}=1` : '';
        return 'error' in p ? { kind: 'message', level: 'info', text: p.error } : go(`${patientRoute(p.uuid, s)}${q}`);
      }
      return go(`/${s}`);
    }
    case 'show_tasks': {
      const f = action.args.filter?.toLowerCase().trim() ?? '';
      const key = Object.keys(TASK_ANCHORS).find((k) => f === k || f.startsWith(k));
      return go(`/tasks${key ? TASK_ANCHORS[key] : ''}`);
    }
    case 'open_checkout': {
      const p = resolvePatient(action, deps);
      return 'error' in p ? { kind: 'message', level: 'info', text: p.error } : go(patientRoute(p.uuid, 'checkout'));
    }
    case 'review_labs': {
      // Read only (GET): the results screen grouped by test, flagged first, "Flagged" filter on.
      const p = resolvePatient(action, deps);
      return 'error' in p
        ? { kind: 'message', level: 'info', text: p.error }
        : go(`${patientRoute(p.uuid, 'results')}?flagged=1`);
    }
  }
  return { kind: 'message', level: 'info', text: t('assistCantDo', "I can't do that here.") };
}
