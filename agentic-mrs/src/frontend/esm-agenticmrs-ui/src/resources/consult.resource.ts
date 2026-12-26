/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useCallback } from 'react';
import useSWR, { type ScopedMutator, useSWRConfig } from 'swr';
import { restBaseUrl } from '@openmrs/esm-framework';
import { openmrsFetch } from '../utils/server-text';
import { httpStatus, serverMessage } from '../utils/errors';
import { useTrackedSWR } from './use-tracked-swr';
import { keyMentions, useRevalidate, useRevalidateWithin } from './revalidate';
import { type RawCosigner, mapCosigner } from './pending-order-urls';

// TASK-0072 (TASK-0061 cycle 6, PERSONAS.md §9, ADR 0017): internal consults, phone side. Backend = episodes module
// 1.6.0 (TASK-0072 has the full REST contract), base /ws/rest/v1/agenticmrs/consult:
//   POST /consult {uuid, patient, visit?, service | consultant, question, urgency?, context?}   request (client uuid, ADR 0014)
//   GET  /consult?assignee=me&status=REQUESTED,ACCEPTED   "Consults for me" (named to me, or unassigned in my service)
//   GET  /consult?requester=me                            "My consult requests" (newest first)
//   GET  /consult?patient=<uuid>                          the chart's Consults section
//   GET  /consult/{uuid}                                  one, with events
//   POST /consult/{uuid}/accept {} | /decline {reason} | /answer {encounter, close} | /close {} | /withdraw {reason?}
//   GET  /consult/consultants?q=&limit=                   eligible colleagues (family-name prefix first, 2+ letters)
//   GET  /consult/services                                {results:[{uuid, display, member}], configured}
// Every reference in a body is a uuid STRING (an object {uuid} is a 400 on this module, the SEC-1483 rule).
// An older module (1.5.x, live today) answers 404 for all of these: the feature is then hidden (remembered for the tab
// session, as BUG-0210). Display gating only: the server checks the privileges and the parties on every call.
// SEC[P3|PHI-ACCESS|SEC-1510]: the phone shows consult rows (patient name, the question, the context, decline reasons) to any session the server answers for; the reads are not scoped to the parties on the server (SEC-1500) and the lists are cached in memory by SWR for the session. Scope the reads to the requester / assignee / service members (or the care team) and drop the cache on sign-out before production (owner: schema + humanizer)

export const consultBase = (path: string | undefined) => `${restBaseUrl}/${(path || 'agenticmrs').replace(/^\/+|\/+$/g, '')}/consult`;

/** First page of every list (server default 50, max 200). */
export const CONSULT_LIST_LIMIT = 50;
export const CONSULT_LIST_MAX = 200;
export const QUESTION_MAX = 2048;
export const CONTEXT_MAX = 2048;
export const CONSULT_REASON_MAX = 1024;
export const CONSULTANT_LIMIT = 20;
/**
 * The requester's "news": an answer or a decline in the last 72 h stays highlighted on Today / Tasks (ADR 0017 §8: the
 * list is the notification; an answered consult is usually closed by the same call, so CLOSED-with-an-answer counts).
 * Best guess (DEFERRED 2026-12-19): long enough to cover a weekend off, short enough not to nag.
 */
export const CONSULT_NEWS_HOURS = 72;

export const assigneeUrl = (path: string | undefined, limit = CONSULT_LIST_LIMIT) =>
  `${consultBase(path)}?assignee=me&status=REQUESTED,ACCEPTED&startIndex=0&limit=${limit}`;
export const requesterUrl = (path: string | undefined, limit = CONSULT_LIST_LIMIT) => `${consultBase(path)}?requester=me&startIndex=0&limit=${limit}`;
export const patientConsultsUrl = (path: string | undefined, patientUuid: string, limit = CONSULT_LIST_LIMIT) =>
  `${consultBase(path)}?patient=${encodeURIComponent(patientUuid)}&startIndex=0&limit=${limit}`;
export const consultUrl = (path: string | undefined, uuid: string) => `${consultBase(path)}/${encodeURIComponent(uuid)}`;
export const consultantsUrl = (path: string | undefined, q: string) =>
  `${consultBase(path)}/consultants?q=${encodeURIComponent(q.trim())}&limit=${CONSULTANT_LIMIT}`;
export const servicesUrl = (path: string | undefined) => `${consultBase(path)}/services`;

// ---------------- representation ----------------

export type ConsultStatus = 'REQUESTED' | 'ACCEPTED' | 'DECLINED' | 'ANSWERED' | 'CLOSED' | 'WITHDRAWN';
export type ConsultUrgency = 'ROUTINE' | 'URGENT' | 'EMERGENCY';
export type ConsultAction = 'accept' | 'decline' | 'answer' | 'close' | 'withdraw';
export const CONSULT_URGENCIES: ReadonlyArray<ConsultUrgency> = ['ROUTINE', 'URGENT', 'EMERGENCY'];
const STATUSES: ReadonlyArray<ConsultStatus> = ['REQUESTED', 'ACCEPTED', 'DECLINED', 'ANSWERED', 'CLOSED', 'WITHDRAWN'];
const ACTIONS: ReadonlyArray<ConsultAction> = ['accept', 'decline', 'answer', 'close', 'withdraw'];

interface Ref {
  uuid?: string;
  display?: string;
}
type Person = (Ref & { provider?: Ref | null }) | null;
export interface RawConsultEvent {
  action?: string;
  user?: Person;
  provider?: Ref | null;
  date?: string;
  detail?: unknown;
}
export interface RawConsult {
  uuid: string;
  status?: string;
  urgency?: string;
  patient?: Ref | null;
  visit?: Ref | null;
  requester?: Person;
  service?: Ref | null;
  consultant?: Ref | null;
  assignee?: Ref | null;
  question?: string | null;
  context?: string | null;
  dateRequested?: string | null;
  dateAccepted?: string | null;
  acceptedBy?: Person;
  declineReason?: string | null;
  dateAnswered?: string | null;
  answeredBy?: Person;
  /** 1.6.0: the encounter uuid (string); 1.6.1: {uuid, creator: {uuid, display, provider}} (the note's writer). */
  responseEncounter?: (Ref & { creator?: Person }) | string | null;
  dateClosed?: string | null;
  closedBy?: Person;
  allowedActions?: Array<string> | null;
  events?: Array<RawConsultEvent> | null;
}
export interface RawConsultPage {
  results?: Array<RawConsult>;
  totalCount?: number;
  startIndex?: number;
  limit?: number;
}

export interface ConsultEvent {
  action: string;
  by?: string;
  at?: string;
  /** DECLINED / WITHDRAWN: the reason. Encounter uuids (ANSWERED) are never shown. */
  text?: string;
}
export interface ConsultItem {
  uuid: string;
  status: ConsultStatus;
  urgency: ConsultUrgency;
  patientUuid: string;
  patientName: string;
  patientId?: string;
  visitUuid?: string;
  requesterUser?: string;
  requesterProvider?: string;
  requesterName: string;
  /** Asked of a service (a queue) or a named colleague. */
  kind: 'service' | 'colleague';
  serviceUuid?: string;
  serviceName?: string;
  consultantUuid?: string;
  consultantName?: string;
  /** The service or the colleague, as one name ("Clinical pharmacy", "Pia Okoro"). */
  targetName: string;
  assigneeUuid?: string;
  assigneeName?: string;
  question: string;
  context?: string;
  requested?: string;
  accepted?: string;
  acceptedByName?: string;
  declineReason?: string;
  answered?: string;
  answeredByName?: string;
  responseEncounter?: string;
  /** 1.6.1: who wrote the answer note (its creator, the only one allowed to link it). */
  noteWriterName?: string;
  closed?: string;
  closedByName?: string;
  /** What the signed-in user may do (server-computed). Only these buttons are shown. */
  allowedActions: Array<ConsultAction>;
  events: Array<ConsultEvent>;
}

/** "1000EUU - Asha Example" (REST patient display) -> id + name; a plain name stays a name. */
function splitPatient(display: string | undefined): { id?: string; name: string } {
  const d = (display ?? '').trim();
  const m = /^(\S+)\s+-\s+(.+)$/.exec(d);
  return m ? { id: m[1], name: m[2] } : { name: d };
}
/** "Ada Okafor - Clinician" (provider display) -> "Ada Okafor". */
const personName = (d: string | undefined | null) => (d ?? '').replace(/\s+-\s+.*$/, '').trim() || undefined;
const who = (p: Person | undefined) => personName(p?.provider?.display ?? p?.display ?? undefined);
const text = (s: string | null | undefined) => (typeof s === 'string' ? s.trim() || undefined : undefined);

export function mapConsult(c: RawConsult): ConsultItem {
  const p = splitPatient(c.patient?.display ?? undefined);
  const serviceName = text(c.service?.display);
  const consultantName = personName(c.consultant?.display);
  const kind = c.service?.uuid ? 'service' : 'colleague';
  const enc = typeof c.responseEncounter === 'string' ? c.responseEncounter : c.responseEncounter?.uuid;
  return {
    uuid: c.uuid,
    status: STATUSES.includes(c.status as ConsultStatus) ? (c.status as ConsultStatus) : 'REQUESTED',
    urgency: CONSULT_URGENCIES.includes(c.urgency as ConsultUrgency) ? (c.urgency as ConsultUrgency) : 'ROUTINE',
    patientUuid: c.patient?.uuid ?? '',
    patientName: p.name,
    patientId: p.id,
    visitUuid: c.visit?.uuid ?? undefined,
    requesterUser: c.requester?.uuid ?? undefined,
    requesterProvider: c.requester?.provider?.uuid ?? undefined,
    requesterName: who(c.requester) ?? '',
    kind,
    serviceUuid: c.service?.uuid ?? undefined,
    serviceName,
    consultantUuid: c.consultant?.uuid ?? undefined,
    consultantName,
    targetName: (kind === 'service' ? serviceName : consultantName) ?? '',
    assigneeUuid: c.assignee?.uuid ?? undefined,
    assigneeName: personName(c.assignee?.display),
    question: text(c.question) ?? '',
    context: text(c.context),
    requested: c.dateRequested ?? undefined,
    accepted: c.dateAccepted ?? undefined,
    acceptedByName: who(c.acceptedBy),
    declineReason: text(c.declineReason),
    answered: c.dateAnswered ?? undefined,
    answeredByName: who(c.answeredBy),
    responseEncounter: enc ?? undefined,
    noteWriterName: typeof c.responseEncounter === 'object' && c.responseEncounter ? who(c.responseEncounter.creator) : undefined,
    closed: c.dateClosed ?? undefined,
    closedByName: who(c.closedBy),
    allowedActions: (c.allowedActions ?? []).map((a) => String(a).toLowerCase() as ConsultAction).filter((a) => ACTIONS.includes(a)),
    events: (c.events ?? []).map((e) => {
      const action = (e.action ?? '').toUpperCase();
      return {
        action,
        by: personName(e.provider?.display ?? e.user?.provider?.display ?? e.user?.display ?? undefined),
        at: e.date,
        text: /^(DECLINED|WITHDRAWN)$/.test(action) && typeof e.detail === 'string' ? e.detail.trim() || undefined : undefined,
      };
    }),
  };
}

export interface ConsultList {
  rows: Array<ConsultItem>;
  total: number;
}
export const mapConsultPage = (raw: RawConsultPage | undefined): ConsultList => {
  const rows = (raw?.results ?? []).filter((r) => r && r.uuid).map(mapConsult);
  return { rows, total: typeof raw?.totalCount === 'number' ? raw.totalCount : rows.length };
};

const URGENCY_RANK: Record<ConsultUrgency, number> = { EMERGENCY: 0, URGENT: 1, ROUTINE: 2 };
/** "Consults for me": emergency, then urgent, then routine; oldest first inside each (the server sends oldest first). */
export function byUrgency(rows: Array<ConsultItem>): Array<ConsultItem> {
  return rows
    .map((r, i) => ({ r, i }))
    .sort((a, b) => URGENCY_RANK[a.r.urgency] - URGENCY_RANK[b.r.urgency] || (a.r.requested ?? '').localeCompare(b.r.requested ?? '') || a.i - b.i)
    .map((x) => x.r);
}

export const isOpen = (r: Pick<ConsultItem, 'status'>) => r.status === 'REQUESTED' || r.status === 'ACCEPTED';

/**
 * The requester's news: an answer waiting to be read (ANSWERED, not closed yet), or an answer / a decline in the last
 * CONSULT_NEWS_HOURS (CLOSED with an answer, DECLINED). Newest first.
 */
export function consultNews(rows: Array<ConsultItem>, now: Date = new Date(), hours = CONSULT_NEWS_HOURS): Array<ConsultItem> {
  const since = now.getTime() - hours * 3600 * 1000;
  const recent = (iso: string | undefined) => {
    const t = iso ? Date.parse(iso) : NaN;
    return Number.isFinite(t) && t >= since;
  };
  const when = (r: ConsultItem) => (r.status === 'DECLINED' ? r.closed : r.answered) ?? r.closed ?? '';
  return rows
    .filter((r) => r.status === 'ANSWERED' || (r.status === 'CLOSED' && Boolean(r.answered) && recent(r.answered)) || (r.status === 'DECLINED' && recent(r.closed)))
    .sort((a, b) => when(b).localeCompare(when(a)));
}

// ---------------- services, colleagues ----------------

export interface ConsultService {
  uuid: string;
  name: string;
  /** I answer for this service. */
  member: boolean;
}
export interface ConsultServices {
  services: Array<ConsultService>;
  configured: boolean;
}
export const mapServices = (raw: { results?: Array<{ uuid?: string; display?: string; member?: boolean }>; configured?: boolean } | undefined): ConsultServices => ({
  services: (raw?.results ?? []).filter((s) => s && s.uuid && s.display).map((s) => ({ uuid: s.uuid!, name: s.display!.trim(), member: s.member === true })),
  configured: raw?.configured !== false,
});

/** The colleague rows have the cosigner shape (uuid, display, names, identifier, label). */
export const mapConsultant = (c: RawCosigner) => mapCosigner(c);

// ---------------- availability (one probe per tab session, BUG-0210 pattern) ----------------

export type ConsultAvailability = 'off' | 'checking' | 'available' | 'missing' | 'unknown';

const MISSING_PREFIX = 'agenticmrs.consult.missing:';
const missingMemory = new Set<string>();
const missingKey = (path: string | undefined, user: string | undefined) => `${MISSING_PREFIX}${path ?? ''}:${user ?? ''}`;

export function consultKnownMissing(path: string | undefined, user: string | undefined): boolean {
  const k = missingKey(path, user);
  if (missingMemory.has(k)) {
    return true;
  }
  try {
    return window.sessionStorage?.getItem(k) === '1';
  } catch {
    return false;
  }
}
function rememberMissing(path: string | undefined, user: string | undefined) {
  const k = missingKey(path, user);
  missingMemory.add(k);
  try {
    window.sessionStorage?.setItem(k, '1');
  } catch {
    // storage blocked: memory only
  }
}
/** Sign-out (and tests): forget the remembered 404s, so the next sign-in asks again (a newly deployed module shows). */
export function forgetConsultMissing() {
  missingMemory.clear();
  try {
    Object.keys(window.sessionStorage ?? {})
      .filter((k) => k.startsWith(MISSING_PREFIX))
      .forEach((k) => window.sessionStorage.removeItem(k));
  } catch {
    // ignore
  }
}

export interface ServicesProbe {
  availability: ConsultAvailability;
  data?: ConsultServices;
  error?: Error;
  retry: () => void;
}

/**
 * The services list is the feature probe: no PHI, small, and the request form needs it anyway. 200 = the module is
 * there; 404 (module older than 1.6.0) = `missing`, remembered for the tab session (one 404 per session, BUG-0210);
 * 403 = `missing` (no consult privilege); no answer = `unknown` (hidden now, asked again on the next screen open).
 * Not sent when `enabled` is false (switches off, privilege missing, unknown privilege list).
 */
export function useConsultServices(path: string | undefined, enabled: boolean, user: string | undefined): ServicesProbe {
  const known = enabled && consultKnownMissing(path, user);
  const { data, error, mutate } = useSWR<ConsultServices, Error>(
    enabled && !known ? servicesUrl(path) : null,
    (url: string) =>
      openmrsFetch(url).then(
        (r) => mapServices(r.data),
        (e) => {
          if (httpStatus(e) === 404) {
            rememberMissing(path, user);
          }
          throw e;
        },
      ),
    { shouldRetryOnError: false, revalidateOnFocus: false, dedupingInterval: 5 * 60 * 1000 },
  );
  const retry = () => void mutate();
  if (!enabled) {
    return { availability: 'off', retry };
  }
  if (known) {
    return { availability: 'missing', retry };
  }
  if (data !== undefined) {
    return { availability: 'available', data, retry };
  }
  if (error) {
    const s = httpStatus(error);
    return { availability: s === 404 || s === 403 ? 'missing' : 'unknown', error, retry };
  }
  return { availability: 'checking', retry };
}

// ---------------- reads ----------------

export function useConsultList(url: string | null) {
  return useTrackedSWR<RawConsultPage, ConsultList>(url, mapConsultPage);
}
export function useConsult(path: string | undefined, uuid: string | null | undefined) {
  return useTrackedSWR<RawConsult, ConsultItem>(uuid ? consultUrl(path, uuid) : null, mapConsult);
}

/**
 * BUG-0321: after a consult write (accept, decline, answer, close, withdraw), put the server's answer into the consult's
 * own cache entry first (the screen shows it at once, whatever the order of the revalidations and the navigation), then
 * revalidate every consult read (this consult, the inbox, "my requests", the patient's list). The cache write is
 * awaited before navigating; the revalidation runs on in the background.
 * Provider-bound mutate (BUG-0001).
 */
export function useConsultRefresh() {
  const { mutate } = useSWRConfig();
  const revalidate = useRevalidate();
  const revalidateWithin = useRevalidateWithin();
  return useCallback(
    async (path: string | undefined, uuid: string, rep?: RawConsult) => {
      const m = mutate as ScopedMutator;
      const written = Boolean(rep && rep.uuid === uuid);
      if (written) {
        await m(consultUrl(path, uuid), { data: rep }, { revalidate: false });
      }
      // the server's answer is shown already: the lists reload in the background. Without an answer to show, the consult
      // itself is waited for, never longer than the limit (BUG-0415)
      if (written) {
        revalidate((key) => keyMentions(key, '/consult'));
      } else {
        await revalidateWithin((key) => keyMentions(key, '/consult'));
      }
    },
    [mutate, revalidate, revalidateWithin],
  );
}

// ---------------- writes ----------------

/** The server's own words for a 400 (user-readable by contract), without the REST "[...]" wrapper. */
export function consultErrorText(e: unknown): string | undefined {
  const m = serverMessage(e);
  return m ? m.replace(/^\[(.*)\]$/s, '$1').trim() || undefined : undefined;
}

export interface RequestBody {
  uuid: string;
  patient: string;
  visit?: string;
  service?: string;
  consultant?: string;
  question: string;
  urgency: ConsultUrgency;
  context?: string;
}

/** The request body exactly as the contract takes it: uuid strings only, one target, no empty optional fields. */
export function requestPayload(b: RequestBody): Record<string, string> {
  const context = b.context?.trim();
  return {
    uuid: b.uuid,
    patient: b.patient,
    ...(b.visit ? { visit: b.visit } : {}),
    ...(b.service ? { service: b.service } : { consultant: b.consultant ?? '' }),
    question: b.question.trim().slice(0, QUESTION_MAX),
    urgency: b.urgency,
    ...(context ? { context: context.slice(0, CONTEXT_MAX) } : {}),
  };
}

/** Request a consult: ONE POST from the Send tap. The same uuid on every retry (ADR 0014). */
export async function requestConsult(path: string | undefined, body: RequestBody, signal?: AbortSignal) {
  const res = await openmrsFetch<RawConsult>(consultBase(path), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: requestPayload(body),
    ...(signal ? { signal } : {}),
  });
  return res?.data;
}

/** Read one consult by uuid (the read-back of an unknown request outcome). A 404 rejects with that status. */
export async function fetchConsult(path: string | undefined, uuid: string) {
  const res = await openmrsFetch<RawConsult>(consultUrl(path, uuid));
  return res.data;
}

async function transition(path: string | undefined, uuid: string, action: ConsultAction, body: Record<string, unknown>) {
  const res = await openmrsFetch<RawConsult>(`${consultUrl(path, uuid)}/${action}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
  });
  return res?.data;
}
export const acceptConsult = (path: string | undefined, uuid: string) => transition(path, uuid, 'accept', {});
export const declineConsult = (path: string | undefined, uuid: string, reason: string) =>
  transition(path, uuid, 'decline', { reason: reason.trim().slice(0, CONSULT_REASON_MAX) });
/** The answer = the note encounter just saved (a uuid string), and close in the same call (`close` a JSON boolean). */
export const answerConsult = (path: string | undefined, uuid: string, encounter: string, close = true) =>
  transition(path, uuid, 'answer', { encounter, close: close === true });
export const closeConsult = (path: string | undefined, uuid: string) => transition(path, uuid, 'close', {});
export const withdrawConsult = (path: string | undefined, uuid: string, reason?: string) => {
  const r = reason?.trim();
  return transition(path, uuid, 'withdraw', r ? { reason: r.slice(0, CONSULT_REASON_MAX) } : {});
};

// ---------------- a saved note whose /answer did not land ----------------

/**
 * The note was saved but POST /answer failed (no answer, a refusal): remember which encounter answers which consult,
 * so the consult screen offers "Mark answered" with that same note. Repeating /answer with the same encounter is safe
 * (the server answers unchanged). BUG-0320: kept for the tab session (sessionStorage, keyed by the consult uuid, plus
 * memory when storage is blocked) so the link survives Back, a reopen and a reload; only two uuids are stored, no
 * names or note text. Cleared when the answer lands and on sign-out.
 */
// SEC[P3|PHI-AT-REST|SEC-1550]: sessionStorage holds consult uuid -> note encounter uuid (identifiers only, no clinical text) for the tab session; cleared on answer and sign-out; a shared-device tab left open keeps it until closed
const UNLINKED_PREFIX = 'agenticmrs.consult.unlinked:';
const unlinked = new Map<string, string>();
export const rememberUnlinkedAnswer = (consultUuid: string, encounterUuid: string) => {
  unlinked.set(consultUuid, encounterUuid);
  try {
    window.sessionStorage?.setItem(UNLINKED_PREFIX + consultUuid, encounterUuid);
  } catch {
    // storage blocked: memory only
  }
};
export const unlinkedAnswer = (consultUuid: string): string | undefined => {
  const mem = unlinked.get(consultUuid);
  if (mem) {
    return mem;
  }
  try {
    return window.sessionStorage?.getItem(UNLINKED_PREFIX + consultUuid) || undefined;
  } catch {
    return undefined;
  }
};
export const forgetUnlinkedAnswer = (consultUuid: string) => {
  unlinked.delete(consultUuid);
  try {
    window.sessionStorage?.removeItem(UNLINKED_PREFIX + consultUuid);
  } catch {
    // ignore
  }
};
/** Sign-out (and tests). */
export const forgetAllUnlinkedAnswers = () => {
  unlinked.clear();
  try {
    Object.keys(window.sessionStorage ?? {})
      .filter((k) => k.startsWith(UNLINKED_PREFIX))
      .forEach((k) => window.sessionStorage.removeItem(k));
  } catch {
    // ignore
  }
};
