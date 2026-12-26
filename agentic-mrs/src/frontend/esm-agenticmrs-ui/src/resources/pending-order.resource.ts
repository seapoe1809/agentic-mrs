/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { type ScopedMutator, useSWRConfig } from 'swr';
import { openmrsFetch } from '../utils/server-text';
import { restBaseUrl } from '@openmrs/esm-framework';
import { httpStatus, isPermissionDenied, serverErrorCodes, serverMessage } from '../utils/errors';
import { isSaveConflict } from '../utils/client-uuid';
import { isNotConfirmed } from '../utils/settle';
import { useTrackedSWR } from './use-tracked-swr';
import { isOrderListKey, keyMentions, useRevalidate } from './revalidate';
import type { BasketDraft, BasketItem, CodedOption, DrugItem, OrderEncounterPayload, OrderEntryConfig } from './orders.resource';
import { newBasketId } from './orders.resource';
import { type CosignAvailability, type Cosigner, PENDING_LIST_LIMIT, type RawCosigner, mapCosigner, pendingOrderBase } from './pending-order-urls';

export { type CosignAvailability, PENDING_LIST_LIMIT, availabilityOf, inboxUrl, pendingOrderBase, sentUrl } from './pending-order-urls';
// TASK-0071: the cosigner row shape lives with the URLs (no React, no order code), so the supervisor feature shares it
export { type Cosigner, type RawCosigner, mapCosigner } from './pending-order-urls';

// TASK-0070 (TASK-0061 cycle 4, PERSONAS.md §5): pending orders + cosign, phone side. Backend = episodes module 1.4.0
// (TASK-0070 Progress has the full contract), base /ws/rest/v1/agenticmrs/pendingorder:
//   POST   /pendingorder {uuid, cosigner, note?, previousPendingOrder?, patient?, basket}   submit (client uuid, ADR 0014)
//   GET    /pendingorder?cosigner=me&status=PENDING          the cosign inbox (oldest first)
//   GET    /pendingorder?submitter=me&status=PENDING,RETURNED   what I sent (newest first)
//   GET    /pendingorder?patient=<uuid>&status=PENDING        a patient's pending orders (chart Orders)
//   GET    /pendingorder/{uuid}                               one, with events
//   POST   /pendingorder/{uuid}/cosign {} | {basket}          cosign / edit and cosign (repeat = alreadyCosigned)
//   POST   /pendingorder/{uuid}/return {reason}               return (reason required)
//   POST   /pendingorder/{uuid}/withdraw {reason?}            withdraw (submitter, while PENDING)
//   GET    /pendingorder/cosigners?q=&limit=20                eligible cosigners (family-name prefix first, min 2 letters)
//   GET    /pendingorder/cosigners/default?visit=             {cosigner | null, source: visit | lastUsed | null}
// The module that answers this is not deployed yet (live = 1.2.1, every call 404): the phone hides the feature then.
// SEC[P3|PHI-ACCESS|SEC-1470]: the phone shows pending-order rows (patient name, order lines, the submitter's note) to any session the server answers for: GET ?patient= returns every pending order of the patient to any holder of Get Orders + Submit or Cosign (server side of SEC-1460), and the inbox / sent lists are cached in memory by SWR for the session. Scope reads to the parties (or the care team) on the server and drop the cache on sign-out before production Re-rated P2 -> P3 with SEC-1460 by security 2026-12-19 (SEC-REVIEW-2026-12-19b): the readers are nurse / doctor / mid-level / admin, who already read the chart; the sign-out cache drop stays. (owner: schema + humanizer)

const base = pendingOrderBase;

export const PENDING_LIST_MAX = 200;
export const COSIGNER_LIMIT = 20;
export const COSIGNER_MIN_CHARS = 2;
export const COSIGNER_DEBOUNCE_MS = 250;
export const NOTE_MAX = 1024;
export const REASON_MAX = 1024;

export const patientPendingUrl = (path: string | undefined, patientUuid: string) =>
  `${base(path)}?patient=${encodeURIComponent(patientUuid)}&status=PENDING&startIndex=0&limit=${PENDING_LIST_LIMIT}`;
export const pendingOrderUrl = (path: string | undefined, uuid: string) => `${base(path)}/${encodeURIComponent(uuid)}`;
export const cosignersUrl = (path: string | undefined, q: string) =>
  `${base(path)}/cosigners?q=${encodeURIComponent(q.trim())}&limit=${COSIGNER_LIMIT}`;
export const defaultCosignerUrl = (path: string | undefined, visitUuid: string | undefined) =>
  `${base(path)}/cosigners/default${visitUuid ? `?visit=${encodeURIComponent(visitUuid)}` : ''}`;

// ---------------- representation ----------------

export type PendingStatus = 'PENDING' | 'COSIGNED' | 'RETURNED' | 'WITHDRAWN';
interface Ref {
  uuid?: string;
  display?: string;
}
export interface RawPendingLine {
  type?: string;
  action?: string;
  name?: string;
  /** Every field of the line; a REVISE ends in "· replaces <drug> <order number> (<dose …>)" (module 1.5.0). */
  detail?: string;
  /** 1.5.0: the same "replaces …" text on its own (REVISE only). */
  replaces?: string | null;
  /** TASK-0078 (1.9.0), DISCONTINUE only: the order to stop, the reason, and the stopped order as text. */
  previousOrder?: string | null;
  reason?: string | null;
  stops?: string | null;
}
export interface RawPendingEvent {
  action?: string;
  user?: (Ref & { provider?: Ref | null }) | null;
  provider?: Ref | null;
  date?: string;
  detail?: unknown;
}
export interface RawPendingOrder {
  uuid: string;
  status?: string;
  patient?: Ref | null;
  visit?: Ref | null;
  location?: Ref | null;
  submitter?: (Ref & { provider?: Ref | null }) | null;
  cosigner?: Ref | null;
  note?: string | null;
  dateSubmitted?: string | null;
  dateDecided?: string | null;
  decidedBy?: (Ref & { provider?: Ref | null }) | null;
  returnReason?: string | null;
  basket?: Partial<OrderEncounterPayload> | null;
  cosignedBasket?: Partial<OrderEncounterPayload> | null;
  changes?: { changed?: Array<unknown>; added?: Array<unknown>; removed?: Array<unknown> } | null;
  lines?: Array<RawPendingLine> | null;
  cosignedEncounter?: Ref | null;
  orders?: Array<unknown> | null;
  previousPendingOrder?: Ref | string | null;
  events?: Array<RawPendingEvent> | null;
}
export interface RawPendingPage {
  results?: Array<RawPendingOrder>;
  totalCount?: number;
  startIndex?: number;
  limit?: number;
}

export interface PendingLine {
  kind: 'drug' | 'test';
  /** NEW, or REVISE (replaces an active order). */
  action: string;
  name: string;
  /** The line's fields, without the "replaces …" part (shown once, as `replaces`). */
  detail?: string;
  /** REVISE: what it replaces ("Paracetamol 500 mg tablet ORD-12 (1 Tablet · Oral …)"), from the server. */
  replaces?: string;
  /** TASK-0079, DISCONTINUE (a stop request): the active order it asks to stop, the reason, that order as text. */
  previousOrder?: string;
  reason?: string;
  stops?: string;
}
export interface PendingEvent {
  action: string;
  by?: string;
  at?: string;
  /** RETURNED / WITHDRAWN: the reason; SUBMITTED: the note. Text only (EDITED diffs and encounter uuids are not shown). */
  text?: string;
}
export interface PendingOrderItem {
  uuid: string;
  status: PendingStatus;
  patientUuid: string;
  patientName: string;
  patientId?: string;
  visitUuid?: string;
  locationName?: string;
  /** Submitter: user uuid, provider uuid, name. */
  submitterUser?: string;
  submitterProvider?: string;
  submitterName: string;
  cosignerUuid?: string;
  cosignerName?: string;
  note?: string;
  submitted?: string;
  decided?: string;
  decidedByName?: string;
  returnReason?: string;
  /** Server-resolved order lines (of the cosigned basket when edited, else the submitted one). Never the client text. */
  lines: Array<PendingLine>;
  edited: boolean;
  previousPendingOrder?: string;
  events: Array<PendingEvent>;
  basket?: Partial<OrderEncounterPayload>;
}

/** "1000EUU - Asha Example" (REST patient display) -> id + name. */
function splitPatient(display: string | undefined): { id?: string; name: string } {
  const d = (display ?? '').trim();
  // BUG-0406: a patient without a usable name is "1000EUU -" (or "1000EUU - "): an ID and no name
  const m = /^(\S+)\s+-(?:\s+(.+))?$/.exec(d);
  return m ? { id: m[1], name: m[2] ?? '' } : { name: d };
}
/** "Ada Okafor - Clinician" (provider display) -> "Ada Okafor". */
const personName = (d: string | undefined) => (d ?? '').replace(/\s+-\s+.*$/, '').trim() || undefined;

/**
 * TASK-0071 (module 1.5.0 contract): a REVISE line's `detail` ends in "· replaces …" and `replaces` repeats it. Say it
 * once: the detail without that tail, and the replaced order as its own line. Older servers: the detail as sent.
 */
export function splitReplaces(l: Pick<RawPendingLine, 'detail' | 'replaces'>): { detail?: string; replaces?: string } {
  const raw = l.detail?.trim() ?? '';
  const m = /\s*·\s*replaces\s+(.+)$/is.exec(raw);
  const detail = (m ? raw.slice(0, m.index) : raw).trim() || undefined;
  const replaces = (typeof l.replaces === 'string' ? l.replaces.trim().replace(/^replaces\s+/i, '') : '') || m?.[1]?.trim() || undefined;
  return { ...(detail ? { detail } : {}), ...(replaces ? { replaces } : {}) };
}

/**
 * BUG-0419: a returned request the sender has sent again stays RETURNED on the server. It is left out only when a newer
 * request in the same list names it as the one it replaces (`previousPendingOrder`); never by comparing medicines. The
 * list holds PENDING and RETURNED requests, so once the newer one is cosigned or withdrawn nothing here proves it.
 * Episodes >= 1.9.8 leaves such a request out of the list and its total itself, whatever became of the newer one: then
 * nothing is left out here and the total stays the server's. This check is for older servers.
 */
export function withoutResent(rows: Array<PendingOrderItem>): Array<PendingOrderItem> {
  const replaced = new Set(rows.map((r) => r.previousPendingOrder).filter(Boolean));
  return replaced.size ? rows.filter((r) => !(r.status === 'RETURNED' && replaced.has(r.uuid))) : rows;
}

// ---------------- TASK-0079: stop requests (a DISCONTINUE line, episodes module 1.9.0, TASK-0078 contract) ----------------

export const STOP_ACTION = 'DISCONTINUE';
/** The server takes 1..255 characters of reason on a stop line (orderReasonNonCoded). */
export const STOP_REASON_MAX = 255;
/** The first episodes module that accepts a DISCONTINUE line in a pending order. */
export const STOP_REQUEST_MIN_VERSION = '1.9.0';

const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

/**
 * A stop line: the reason and the stopped order are their own fields (1.9.0). Its `detail` ("Reason: … · stops …")
 * repeats them, so it is kept only when the server sent neither.
 */
function stopParts(l: RawPendingLine): Pick<PendingLine, 'previousOrder' | 'reason' | 'stops' | 'detail'> {
  const reason = text(l.reason);
  const stops = text(l.stops);
  const previousOrder = text(l.previousOrder);
  const detail = !reason && !stops ? text(l.detail) : undefined;
  return { ...(previousOrder ? { previousOrder } : {}), ...(reason ? { reason } : {}), ...(stops ? { stops } : {}), ...(detail ? { detail } : {}) };
}

/** Is this pending order a stop request (any line asks to stop an active order)? */
export const isStopRequest = (row: Pick<PendingOrderItem, 'lines'>) => row.lines.some((l) => l.action === STOP_ACTION);

/** TASK-0089 H2 / H18: what one request or a list of them asks for. No lines known = 'orders' (the words used before). */
export type RequestMix = 'orders' | 'stops' | 'mixed';
export function requestMix(rows: Array<Pick<PendingOrderItem, 'lines'>>): RequestMix {
  const lines = rows.flatMap((r) => (r.lines.length ? r.lines.map((l) => l.action === STOP_ACTION) : [false]));
  return !lines.includes(true) ? 'orders' : lines.includes(false) ? 'mixed' : 'stops';
}

export interface PendingStop {
  pendingUuid: string;
  cosignerName?: string;
}
/** The active orders a PENDING request asks to stop -> that request (chart Orders: the quiet line, no second request). */
export function pendingStopsByOrder(list: PendingList | undefined): Record<string, PendingStop> {
  const out: Record<string, PendingStop> = {};
  for (const r of list?.rows ?? []) {
    if (r.status !== 'PENDING') {
      continue;
    }
    for (const l of r.lines) {
      if (l.action === STOP_ACTION && l.previousOrder && !out[l.previousOrder]) {
        out[l.previousOrder] = { pendingUuid: r.uuid, ...(r.cosignerName ? { cosignerName: r.cosignerName } : {}) };
      }
    }
  }
  return out;
}

/** The keys the server allows on a stop line (TASK-0078): everything else (concept, drug, dose …) is a 400. */
const STOP_LINE_KEYS = ['type', 'action', 'patient', 'careSetting', 'orderer', 'previousOrder', 'orderReasonNonCoded'] as const;

/**
 * The stop request's basket: buildDiscontinuePayload() (the direct Stop's encounter) without the encounter's client
 * uuid and without concept / drug / order uuids on the stop line (the server copies the orderable from the order at
 * cosign time and refuses them here). Reason trimmed, at most 255 characters.
 */
export function stopRequestBasket(payload: OrderEncounterPayload): OrderEncounterPayload {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { uuid, ...rest } = payload;
  return {
    ...rest,
    orders: rest.orders.map((o) => {
      if (o.action !== STOP_ACTION) {
        return o;
      }
      const line: Record<string, unknown> = {};
      for (const k of STOP_LINE_KEYS) {
        if (o[k] !== undefined) {
          line[k] = o[k];
        }
      }
      const reason = typeof o.orderReasonNonCoded === 'string' ? o.orderReasonNonCoded.trim().slice(0, STOP_REASON_MAX) : '';
      return { ...line, orderReasonNonCoded: reason };
    }),
  } as OrderEncounterPayload;
}

/** `notConfirmed`: the reply was lost and could not be checked, so the request may be there. Never "not sent". */
export type StopRequestErrorKind = 'duplicate' | 'notActive' | 'refused' | 'forbidden' | 'conflict' | 'notConfirmed' | 'failed';
export const STOP_ERROR_CODES = {
  invalid: 'agenticmrs.pendingOrder.invalid',
  duplicate: 'agenticmrs.pendingOrder.duplicateStopRequest',
  notActive: 'agenticmrs.pendingOrder.stopNotActive',
} as const;
export const isStopNotActive = (e: unknown) => httpStatus(e) === 400 && serverErrorCodes(e).includes(STOP_ERROR_CODES.notActive);

/** What went wrong on Send for cosign of a stop request (copy guide 3.1: what happened, then what to do). */
export function stopRequestError(e: unknown): { kind: StopRequestErrorKind; detail?: string } {
  if (isSaveConflict(e)) {
    return { kind: 'conflict' };
  }
  if (httpStatus(e) === 400) {
    const codes = serverErrorCodes(e);
    const detail = pendingErrorText(e);
    const kind: StopRequestErrorKind = codes.includes(STOP_ERROR_CODES.duplicate) ? 'duplicate' : codes.includes(STOP_ERROR_CODES.notActive) ? 'notActive' : 'refused';
    return detail ? { kind, detail } : { kind };
  }
  if (isPermissionDenied(e)) {
    return { kind: 'forbidden' };
  }
  return { kind: isNotConfirmed(e) ? 'notConfirmed' : 'failed' };
}

/** "1.9.0" >= "1.9.0" (numeric parts; a "-SNAPSHOT" or other suffix is ignored). Unknown = no. */
export function versionAtLeast(version: string | undefined | null, min: string): boolean {
  const parts = (v: string) => v.split(/[.-]/).slice(0, 3).map((x) => Number.parseInt(x, 10));
  if (!version || !/^\d+(\.\d+)*/.test(version)) {
    return false;
  }
  const a = parts(version);
  const b = parts(min);
  for (let i = 0; i < b.length; i++) {
    const x = Number.isFinite(a[i]) ? a[i] : 0;
    if (x !== b[i]) {
      return x > b[i];
    }
  }
  return true;
}

/** GET /module/agenticmrsepisodes: any signed-in user may read it (webservices.rest checkReadonlyPrivilege). */
export const episodesModuleUrl = () => `${restBaseUrl}/module/agenticmrsepisodes?v=custom:(uuid,version,started)`;

/**
 * TASK-0079: does the server take stop requests (episodes module >= 1.9.0, started)? The pending-order endpoints of
 * 1.4.0..1.8.x answer the same, so this is a version check (one GET, cached by SWR for the session). Not asked when
 * `enabled` is false. 404 / 403 / no answer / older / not started = hidden (no message), like the other cycle features.
 */
export function useStopRequestSupport(enabled: boolean): CosignAvailability {
  const res = useTrackedSWR<{ version?: string | null; started?: boolean | null }, { ok: boolean }>(enabled ? episodesModuleUrl() : null, (raw) => ({
    ok: raw?.started !== false && versionAtLeast(raw?.version ?? undefined, STOP_REQUEST_MIN_VERSION),
  }));
  if (!enabled) {
    return 'off';
  }
  if (res.data) {
    return res.data.ok ? 'available' : 'missing';
  }
  if (res.error) {
    const s = httpStatus(res.error);
    return s === 404 || s === 403 ? 'missing' : 'unknown';
  }
  return 'checking';
}

const STATUSES: ReadonlyArray<PendingStatus> = ['PENDING', 'COSIGNED', 'RETURNED', 'WITHDRAWN'];
const asStatus = (s: unknown): PendingStatus => (STATUSES.includes(s as PendingStatus) ? (s as PendingStatus) : 'PENDING');

export function mapPendingOrder(o: RawPendingOrder): PendingOrderItem {
  const p = splitPatient(o.patient?.display ?? undefined);
  const prev = typeof o.previousPendingOrder === 'string' ? o.previousPendingOrder : o.previousPendingOrder?.uuid;
  return {
    uuid: o.uuid,
    status: asStatus(o.status),
    patientUuid: o.patient?.uuid ?? '',
    patientName: p.name,
    patientId: p.id,
    visitUuid: o.visit?.uuid ?? undefined,
    locationName: o.location?.display ?? undefined,
    submitterUser: o.submitter?.uuid ?? undefined,
    submitterProvider: o.submitter?.provider?.uuid ?? undefined,
    submitterName: personName(o.submitter?.provider?.display ?? o.submitter?.display ?? undefined) ?? '',
    cosignerUuid: o.cosigner?.uuid ?? undefined,
    cosignerName: personName(o.cosigner?.display ?? undefined),
    note: o.note?.trim() || undefined,
    submitted: o.dateSubmitted ?? undefined,
    decided: o.dateDecided ?? undefined,
    decidedByName: personName(o.decidedBy?.provider?.display ?? o.decidedBy?.display ?? undefined),
    returnReason: o.returnReason?.trim() || undefined,
    lines: (o.lines ?? [])
      .filter((l) => l && (l.name || l.detail))
      .map((l): PendingLine => {
        const action = (l.action ?? 'NEW').toUpperCase();
        const base = { kind: l.type === 'drugorder' ? ('drug' as const) : ('test' as const), action, name: (l.name ?? '').trim() };
        return action === STOP_ACTION ? { ...base, ...stopParts(l) } : { ...base, ...splitReplaces(l) };
      }),
    edited: Boolean(o.cosignedBasket),
    previousPendingOrder: prev ?? undefined,
    events: (o.events ?? []).map((e) => ({
      action: (e.action ?? '').toUpperCase(),
      by: personName(e.provider?.display ?? e.user?.display ?? undefined),
      at: e.date,
      text: typeof e.detail === 'string' && /^(RETURNED|WITHDRAWN|SUBMITTED|RESUBMITTED)$/i.test(e.action ?? '') ? e.detail.trim() || undefined : undefined,
    })),
    basket: o.basket ?? undefined,
  };
}

export interface PendingList {
  rows: Array<PendingOrderItem>;
  total: number;
}
export const mapPendingPage = (raw: RawPendingPage | undefined): PendingList => {
  const rows = (raw?.results ?? []).filter((r) => r && r.uuid).map(mapPendingOrder);
  return { rows, total: typeof raw?.totalCount === 'number' ? raw.totalCount : rows.length };
};

// ---------------- after a write (BUG-0415) ----------------

type RawPage = { data?: RawPendingPage } | undefined;

/** One cached list page with the server's answer for one request put in, replaced or taken out. The same object = no change. */
export function pageAfterWrite(url: string, page: RawPage, rep: Partial<RawPendingOrder> & { uuid: string }, mine: boolean): RawPage {
  const rows = page?.data?.results;
  if (!page || !rows) {
    return page;
  }
  const q = new URLSearchParams(url.split('?')[1] ?? '');
  const at = rows.findIndex((r) => r?.uuid === rep.uuid);
  const wanted = (q.get('status') ?? '').split(',').includes((rep.status ?? '').toUpperCase());
  const fits = wanted && (at >= 0 || (q.get('patient') ? q.get('patient') === rep.patient?.uuid : q.get('submitter') === 'me' && mine));
  const total = typeof page.data!.totalCount === 'number' ? page.data!.totalCount : rows.length;
  const put = (results: Array<RawPendingOrder>, totalCount: number) => ({ ...page, data: { ...page.data, results, totalCount } });
  if (at >= 0 && !fits) {
    return put(rows.filter((r) => r?.uuid !== rep.uuid), Math.max(0, total - 1));
  }
  if (!fits || !rep.lines?.length) {
    return page; // not for this list, or nothing to show it with: the reload brings it
  }
  if (at >= 0) {
    return put(rows.map((r, i) => (i === at ? { ...r, ...rep } : r)), total);
  }
  // sent again: the returned request it replaces goes, as in the list of a server >= 1.9.8 (BUG-0419)
  const prev = typeof rep.previousPendingOrder === 'string' ? rep.previousPendingOrder : rep.previousPendingOrder?.uuid;
  const kept = prev ? rows.filter((r) => !(r?.uuid === prev && r.status === 'RETURNED')) : rows;
  return put([rep as RawPendingOrder, ...kept], total + 1 - (rows.length - kept.length));
}

/**
 * After a confirmed send, cosign, return or withdraw: the server's answer goes into the cached lists at once (a decided
 * request leaves the inbox, a sent one shows on the chart), so the next screen is right before any reload; then every
 * pending-order read and the patient's data reload in the background. Nothing to await.
 */
export function usePendingOrderWritten() {
  const { mutate, cache } = useSWRConfig();
  const revalidate = useRevalidate();
  return useCallback(
    (
      rep: Partial<RawPendingOrder> & { uuid: string },
      /** `mine`: this user sent it. `ordersPlaced`: active orders changed, so the patient's order lists are emptied. */
      opts: { patientUuid?: string; mine?: boolean; ordersPlaced?: boolean } = {},
    ): void => {
      const { patientUuid, mine = false, ordersPlaced = false } = opts;
      for (const key of Array.from(cache.keys())) {
        if (key.includes('/pendingorder?') && (cache.get(key) as { data?: unknown } | undefined)?.data !== undefined) {
          void (mutate as ScopedMutator)(key, (cur: RawPage) => pageAfterWrite(key, cur, rep, mine), { revalidate: false });
        }
      }
      revalidate(
        (key) => keyMentions(key, '/pendingorder') || (Boolean(patientUuid) && keyMentions(key, patientUuid!)),
        ordersPlaced ? { outdated: isOrderListKey } : undefined,
      );
    },
    [mutate, cache, revalidate],
  );
}

// ---------------- reads ----------------

export function usePendingList(url: string | null) {
  return useTrackedSWR<RawPendingPage, PendingList>(url, mapPendingPage);
}
export function usePendingOrder(path: string | undefined, uuid: string | undefined) {
  return useTrackedSWR<RawPendingOrder, PendingOrderItem>(uuid ? pendingOrderUrl(path, uuid) : null, mapPendingOrder);
}

export interface DefaultCosigner {
  cosigner: Cosigner | null;
  source: 'visit' | 'lastUsed' | null;
}
export function useDefaultCosigner(path: string | undefined, visitUuid: string | undefined, enabled: boolean) {
  return useTrackedSWR<{ cosigner?: RawCosigner | null; source?: string | null }, DefaultCosigner>(
    enabled ? defaultCosignerUrl(path, visitUuid) : null,
    (raw) => ({
      cosigner: raw?.cosigner?.uuid ? mapCosigner(raw.cosigner) : null,
      source: raw?.source === 'visit' || raw?.source === 'lastUsed' ? raw.source : null,
    }),
  );
}

export type CosignerSearchStatus = 'idle' | 'loading' | 'ready' | 'error' | 'offline';
export interface CosignerSearch {
  status: CosignerSearchStatus;
  results: Array<Cosigner>;
  retry: () => void;
}

/**
 * Type-ahead for the cosigner box: nothing under 2 letters; then one GET per pause in typing (250 ms), the previous
 * request aborted as soon as the text changes (a late answer never overwrites a newer one). Offline = no request.
 * `fetcher` is injectable for tests.
 */
export function useCosignerSearch(
  path: string | undefined,
  query: string,
  opts: {
    enabled: boolean;
    online: boolean;
    debounceMs?: number;
    fetcher?: typeof openmrsFetch;
    /** TASK-0071: another endpoint with the same row shape (GET /agenticmrs/supervisor/candidates?q=). */
    urlOf?: (q: string) => string;
  },
): CosignerSearch {
  const { enabled, online, debounceMs = COSIGNER_DEBOUNCE_MS, fetcher = openmrsFetch, urlOf } = opts;
  const q = query.trim();
  const [state, setState] = useState<{ q: string; status: CosignerSearchStatus; results: Array<Cosigner> }>({ q: '', status: 'idle', results: [] });
  const [attempt, setAttempt] = useState(0);
  const ctrl = useRef<AbortController | null>(null);
  useEffect(() => {
    ctrl.current?.abort();
    ctrl.current = null;
    if (!enabled || q.length < COSIGNER_MIN_CHARS) {
      setState({ q, status: 'idle', results: [] });
      return;
    }
    if (!online) {
      setState({ q, status: 'offline', results: [] });
      return;
    }
    setState((s) => ({ q, status: 'loading', results: s.q === q ? s.results : [] }));
    const c = new AbortController();
    const tid = window.setTimeout(() => {
      ctrl.current = c;
      fetcher<{ results?: Array<RawCosigner> }>(urlOf ? urlOf(q) : cosignersUrl(path, q), { signal: c.signal })
        .then((r) => {
          if (!c.signal.aborted) {
            const rows = (r?.data?.results ?? []).filter((x) => x && x.uuid).slice(0, COSIGNER_LIMIT).map(mapCosigner);
            setState({ q, status: 'ready', results: rows });
          }
        })
        .catch(() => {
          if (!c.signal.aborted) {
            setState({ q, status: 'error', results: [] });
          }
        });
    }, debounceMs);
    return () => {
      window.clearTimeout(tid);
      c.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fetcher identity is stable per caller
  }, [path, q, enabled, online, debounceMs, attempt, urlOf]);
  const retry = useCallback(() => setAttempt((a) => a + 1), []);
  // results of an older query are never shown for a newer one
  return state.q === q ? { status: state.status, results: state.results, retry } : { status: q.length >= COSIGNER_MIN_CHARS ? 'loading' : 'idle', results: [], retry };
}

// ---------------- writes ----------------

/** A message key or class name ("Order.cannot.have.more.than.one", "org.openmrs.api.X: …"), not words for a person. */
const isCodeText = (s: string) => /^[A-Za-z][\w-]*(\.[\w-]+)+[.:]?$/.test(s) || /(^|[\s:(\["'])[A-Za-z]\w*(\.[A-Za-z]\w*){2,}/.test(s);

/**
 * The server's own words for a 400, without the REST "[...]" wrapper. BUG-0417: never a raw code: when the message is a
 * code, the server's `translatedMessage`; when that is one too, nothing (the caller has its plain fallback).
 */
export function pendingErrorText(e: unknown): string | undefined {
  const translated = (e as { responseBody?: { error?: { translatedMessage?: unknown } } } | undefined)?.responseBody?.error?.translatedMessage;
  const words = [serverMessage(e), typeof translated === 'string' ? serverMessage({ responseBody: { error: { message: translated } } }) : undefined];
  return words.map((m) => m?.replace(/^\[(.*)\]$/s, '$1').trim()).find((m): m is string => Boolean(m) && !isCodeText(m!));
}

type T = (k: string, d: string, o?: Record<string, unknown>) => string;

/**
 * BUG-0417: why the server refused a sign, cosign, return or withdraw, in plain words with the next step. Known codes and
 * sentences of core and the episodes module are mapped here; anything else = undefined (then the server's own words,
 * pendingErrorText, or a plain fallback). The caller says first that it was NOT done.
 */
export function refusalWords(e: unknown, t: T): string | undefined {
  const body = (e as { responseBody?: { error?: { message?: unknown; detail?: unknown } } } | undefined)?.responseBody?.error;
  const said = [...serverErrorCodes(e), serverMessage(e, { raw: true }), body?.message, body?.detail].filter((x): x is string => typeof x === 'string');
  const has = (re: RegExp) => said.some((x) => re.test(x));
  if (has(/this order was cosigned and cannot/i)) {
    return t('refusedWasCosigned', 'This request was cosigned already.');
  }
  if (has(/this order was returned and cannot/i)) {
    return t('refusedWasReturned', 'This request was returned to the sender already.');
  }
  if (has(/this order was withdrawn and cannot/i)) {
    return t('refusedWasWithdrawn', 'The sender withdrew this request.');
  }
  if (has(/already sent again and cannot be withdrawn/i)) {
    return t('refusedWasResent', 'You sent this request again already. Open the new request from Tasks.');
  }
  if (has(/stop request cannot be edited/i)) {
    return t('refusedStopEdit', "A stop request can't be edited. Cosign it as sent, or return it.");
  }
  if (has(/previousOrder is not active any more|Order\.cannot\.discontinue\.inactive|cannot\.stop\.inactive/i)) {
    return t('refusedPreviousEnded', 'The order it changes or stops has ended already. Check the active orders first.');
  }
  if (has(/Order\.(care\.setting|class|type|orderable)\.doesnot\.match|previousOrder is (for a different|a different|another)/i)) {
    return t('refusedPreviousOther', "It doesn't match the order it replaces. Make a new order instead.");
  }
  if (has(/DrugOrder\.error\.(dose|route|frequency|quantity|duration|numRefills|units|notAmong|instruction|dosing)/i)) {
    return t('refusedDoseIncomplete', "The dose details are not complete or don't fit. Check the dose, unit, route, how often and quantity.");
  }
  if (has(/DrugOrder\.error\.drugIsRequired|Order\.concept\.required|Order\.type\.cannot\.determine/i)) {
    return t('refusedNoItem', 'The server does not know this medicine or test. Choose it again from the list.');
  }
  if (has(/Order\.error\.(dateActivated|encounterDatetime|scheduledDate)|Encounter\.datetime|encountersCannotBe/i)) {
    return t('refusedDates', "The time of the order doesn't fit the visit. Check the patient's visit, then try again.");
  }
  if (has(/a provider record is required/i)) {
    return t('refusedNoProvider', 'Your account has no provider record. Ask your clinic admin.');
  }
  return undefined;
}

/** The request was decided meanwhile (someone else, or another phone): the screen reads it again. */
export const isDecidedMeanwhile = (e: unknown) =>
  httpStatus(e) === 400 && /this order was (\w+|already sent again) and cannot be/i.test(serverMessage(e, { raw: true }) ?? '');

/** An older server (< 1.9.7) does not let the sender withdraw a request that was returned: 400 with these words. */
export const isReturnedNotRemovable = (e: unknown) =>
  httpStatus(e) === 400 && /this order was returned and cannot be withdrawn/i.test(serverMessage(e, { raw: true }) ?? '');

export interface SubmitBody {
  uuid: string;
  cosigner: string;
  note?: string;
  previousPendingOrder?: string;
  patient: string;
  basket: OrderEncounterPayload;
}

/**
 * The basket as the pending-order endpoint takes it: the /encounter payload buildBasketPayload() makes, without the
 * encounter's own client uuid (the pending order's uuid is the record id; the server drops order uuids on cosign).
 */
export function pendingBasket(payload: OrderEncounterPayload): OrderEncounterPayload {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { uuid, ...rest } = payload;
  return { ...rest, orders: rest.orders.map(({ uuid: _u, ...o }) => o) } as OrderEncounterPayload;
}

/** Send for cosign: ONE POST, only from the Send for cosign tap. Same uuid on every retry (ADR 0014). */
export async function submitPendingOrder(path: string | undefined, body: SubmitBody, signal?: AbortSignal) {
  const note = body.note?.trim();
  const res = await openmrsFetch<RawPendingOrder>(base(path), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: {
      uuid: body.uuid,
      cosigner: body.cosigner,
      patient: body.patient,
      basket: body.basket,
      ...(note ? { note: note.slice(0, NOTE_MAX) } : {}),
      ...(body.previousPendingOrder ? { previousPendingOrder: body.previousPendingOrder } : {}),
    },
    ...(signal ? { signal } : {}),
  });
  return res?.data;
}

/** Read one pending order by uuid (the read-back of an unknown submit outcome). A 404 rejects with that status. */
export async function fetchPendingOrder(path: string | undefined, uuid: string) {
  const res = await openmrsFetch<RawPendingOrder>(pendingOrderUrl(path, uuid));
  return res.data;
}

export interface CosignResult {
  pendingOrder?: RawPendingOrder;
  encounter?: Ref | null;
  orders?: Array<{ uuid?: string; orderNumber?: string; type?: string }>;
  alreadyCosigned?: boolean;
}

/**
 * Cosign (no basket) or Edit and cosign (the edited /encounter payload): ONE POST, only from the Cosign tap. The server
 * makes it safe to repeat: a second call on a cosigned row returns the same encounter (`alreadyCosigned`).
 */
// SEC[P2|AUTHN|SEC-1471]: Cosign turns a nurse's pending order into signed orders under the doctor's name with one tap of the session user (no PIN / biometric step, same gap as SEC-0320 for Sign order); a shared or unlocked phone can cosign as the doctor. Decide the e-signature step for cosign before production (owner: security + humanizer; authentication = human approval)
export async function cosignPendingOrder(path: string | undefined, uuid: string, basket?: OrderEncounterPayload) {
  const res = await openmrsFetch<CosignResult>(`${pendingOrderUrl(path, uuid)}/cosign`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: basket ? { basket } : {},
  });
  return res?.data;
}

export async function returnPendingOrder(path: string | undefined, uuid: string, reason: string) {
  const res = await openmrsFetch<RawPendingOrder>(`${pendingOrderUrl(path, uuid)}/return`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: { reason: reason.trim().slice(0, REASON_MAX) },
  });
  return res?.data;
}

export async function withdrawPendingOrder(path: string | undefined, uuid: string, reason?: string) {
  const r = reason?.trim();
  const res = await openmrsFetch<RawPendingOrder>(`${pendingOrderUrl(path, uuid)}/withdraw`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: r ? { reason: r.slice(0, REASON_MAX) } : {},
  });
  return res?.data;
}

// ---------------- basket -> New order (Edit and cosign, Edit and resend) ----------------

type RawOrder = Record<string, unknown>;
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : typeof v === 'object' && v && typeof (v as Ref).uuid === 'string' ? (v as Ref).uuid : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : typeof v === 'string' && Number(v) > 0 ? Number(v) : undefined);

export interface PendingDose {
  /** The medicine's name as the server resolved it (the order line). */
  name: string;
  drugUuid: string;
  dose: number;
  unitUuid: string;
}

/**
 * BUG-0397: the dose, unit and medicine of each drug line of a WAITING request, for the dose notice on Order for cosign.
 * Lines and basket orders pair by index; if they don't line up (count or type), nothing: a notice never names the wrong
 * medicine.
 */
export function pendingDoses(p: Pick<PendingOrderItem, 'status' | 'basket' | 'lines'> | undefined): Array<PendingDose> {
  const orders = (Array.isArray(p?.basket?.orders) ? p!.basket!.orders : []) as Array<RawOrder>;
  if (!p || p.status !== 'PENDING' || orders.length !== p.lines.length || orders.some((o, i) => (o?.type === 'drugorder') !== (p.lines[i].kind === 'drug'))) {
    return [];
  }
  return orders.flatMap((o, i) => {
    const drugUuid = str(o.drug);
    const unitUuid = str(o.doseUnits);
    const dose = num(o.dose);
    const line = p.lines[i];
    return line.kind === 'drug' && line.action !== STOP_ACTION && line.name && drugUuid && unitUuid && dose ? [{ name: line.name, drugUuid, dose, unitUuid }] : [];
  });
}

/**
 * The stored basket back into New order basket lines, so a cosigner can edit it (or a nurse can edit a returned order).
 * Names come from the server's `lines` (same index), never from the client's own text; coded values (units, route,
 * frequency) from the server's order-entry lists. A medicine whose values cannot all be matched comes back as
 * "Needs dose details" (the clinician completes it); a line with no name is dropped and counted in `dropped`.
 */
export function basketItemsFromPending(
  p: Pick<PendingOrderItem, 'basket' | 'lines'>,
  cfg: OrderEntryConfig,
  otherConceptUuid?: string,
): { items: Array<BasketItem>; dropped: number } {
  const orders = (Array.isArray(p.basket?.orders) ? p.basket!.orders : []) as Array<RawOrder>;
  const items: Array<BasketItem> = [];
  let dropped = 0;
  const find = (list: Array<CodedOption>, v: unknown) => {
    const u = str(v);
    return u ? list.find((o) => o.uuid === u) : undefined;
  };
  orders.forEach((o, i) => {
    const line = p.lines[i];
    const name = line?.name?.trim();
    const urgency = o.urgency === 'STAT' ? 'STAT' : 'ROUTINE';
    const instructions = typeof o.instructions === 'string' ? o.instructions : '';
    if (o.type === 'drugorder') {
      const drugUuid = str(o.drug);
      if (!drugUuid || !name) {
        dropped += 1;
        return;
      }
      const drug: DrugItem = { uuid: drugUuid, display: name };
      const doseUnits = find(cfg.doseUnits, o.doseUnits);
      const route = find(cfg.routes, o.route);
      const frequency = find(cfg.frequencies, o.frequency);
      const durationUnits = find(cfg.durationUnits, o.durationUnits);
      const quantityUnits = find(cfg.dispensingUnits, o.quantityUnits);
      const dose = num(o.dose);
      const duration = num(o.duration);
      const quantity = num(o.quantity);
      const previousOrder = o.action === 'REVISE' ? str(o.previousOrder) : undefined;
      if (!doseUnits || !route || !frequency || !durationUnits || !quantityUnits || !dose || !duration || !quantity) {
        items.push({ id: newBasketId(), incomplete: { name, drug } });
        return;
      }
      const d: BasketDraft = {
        kind: 'drug',
        ...(previousOrder ? { replaces: { mode: 'change', previousOrder, was: '' } } : {}),
        drug,
        dose,
        doseUnits,
        route,
        frequency,
        duration,
        durationUnits,
        quantity,
        quantityUnits,
        asNeeded: o.asNeeded === true,
        ...(o.asNeeded === true && str(o.asNeededCondition)?.trim() ? { asNeededCondition: str(o.asNeededCondition)!.trim() } : {}),
        instructions,
      };
      items.push({ id: newBasketId(), draft: d });
      return;
    }
    const concept = str(o.concept);
    if (!concept) {
      dropped += 1;
      return;
    }
    if (otherConceptUuid && concept === otherConceptUuid) {
      const text = instructions.trim() || name;
      if (!text) {
        dropped += 1;
        return;
      }
      items.push({ id: newBasketId(), draft: { kind: 'other', text, urgency } });
      return;
    }
    if (!name) {
      dropped += 1;
      return;
    }
    items.push({ id: newBasketId(), draft: { kind: 'lab', test: { uuid: concept, display: name }, urgency, instructions } });
  });
  return { items, dropped };
}
