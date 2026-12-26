/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import useSWR from 'swr';
import { useCurrentSWR } from './list-currency';
import { openmrsFetch } from '../utils/server-text';
import { httpStatus, serverErrorCodes } from '../utils/errors';
import { unknownOutcome } from '../utils/client-uuid';
import type { OrderKind } from './chart-lists.resource';
import { ackBase } from './results.resource';

// TASK-0073 (PERSONAS.md §8) + BUG-0330: `order.complete` = "Mark done" on an active nursing / procedure / other order
// (and a test order the lab has not started). Episodes module 1.7.1 (BUG-0330 contract), never the stock
// fulfillerdetails call (core cannot clear the status back to "none", and it records no who / when):
//   POST /agenticmrs/order/{uuid}/complete       {uuid: client v4 uuid}   (idempotent per client uuid + user + order)
//   POST /agenticmrs/order/{uuid}/undo-complete  {event: uuid of the Mark done}   restores the exact earlier status +
//                                                 comment (null included); refuses when the order changed since
//   GET  /agenticmrs/order/{uuid}/completion     the latest step
// All three answer {fulfillerStatus, fulfillerComment, done, canUndo, event}. "Done by {name} · {time}" comes from
// `event` (server user + server time), never from text the phone wrote. An older module (live 1.6.1) answers 404:
// Mark done is then hidden (remembered for the browser session, BUG-0210 pattern) and no Done-by line is shown.
// Drug orders never come here: they are completed by Dispense (pharmacist) and medicine.administer (MAR); the module
// refuses them too (400 agenticmrs.orderComplete.drugOrder).

/** The fulfiller statuses that mean "someone already finished or refused this": no Mark done. */
const CLOSED = ['COMPLETED', 'DECLINED', 'EXCEPTION', 'ON_HOLD'];

/**
 * May this order row offer Mark done (display rule; the server checks Edit Orders only)?
 *  - never a drug order (`meds`): Dispense / administer own those;
 *  - the persona must be allowed to act on the group (order_policy.order_types: labs -> lab, other -> other);
 *  - other orders: not yet closed (none / RECEIVED / IN_PROGRESS);
 *  - test orders: only while the lab has not started it (none / RECEIVED). Once the bench says In progress the lab owns
 *    it (Laboratory: Enter results), so a nurse cannot close a test the lab is running.
 */
export function completeEligible(kind: OrderKind, fulfillerStatus: string | undefined, kindAllowed: boolean): boolean {
  if (kind === 'meds' || !kindAllowed) {
    return false;
  }
  const s = fulfillerStatus ?? '';
  if (CLOSED.includes(s)) {
    return false;
  }
  return kind === 'labs' ? s === '' || s === 'RECEIVED' : true;
}

// ---------------- the server's answer ----------------

export interface CompletionEvent {
  uuid: string;
  action: 'COMPLETED' | 'UNDONE' | string;
  /** The user who took the step (server session), e.g. "Asha Nurse". */
  byName: string;
  byUser?: string;
  /** Server time of the step (ISO, offset with a colon so every WebView parses it). */
  at: string;
}

export interface Completion {
  fulfillerStatus: string | null;
  fulfillerComment: string | null;
  /** The latest step is a Mark done AND the order still reads COMPLETED. */
  done: boolean;
  /** done, and this user may undo it now (own Mark done within 24 h, or the undo-any privilege). */
  canUndo: boolean;
  event?: CompletionEvent;
}

interface RawCompletion {
  fulfillerStatus?: string | null;
  fulfillerComment?: string | null;
  done?: boolean;
  canUndo?: boolean;
  event?: {
    uuid?: string;
    action?: string;
    user?: { uuid?: string; display?: string; provider?: { display?: string } | null } | null;
    date?: string;
  } | null;
}

/** "+0530" -> "+05:30" (REST dates; Safari's Date parser needs the colon). */
const colonOffset = (d: string) => d.replace(/([+-]\d{2})(\d{2})$/, '$1:$2');

export function mapCompletion(raw: RawCompletion | undefined | null): Completion {
  const e = raw?.event;
  const event: CompletionEvent | undefined =
    e?.uuid && e.date
      ? {
          uuid: e.uuid,
          action: e.action ?? '',
          byName: (e.user?.display ?? '').trim() || (e.user?.provider?.display ?? '').trim(),
          ...(e.user?.uuid ? { byUser: e.user.uuid } : {}),
          at: colonOffset(e.date),
        }
      : undefined;
  const done = raw?.done === true;
  return {
    fulfillerStatus: raw?.fulfillerStatus ?? null,
    fulfillerComment: raw?.fulfillerComment ?? null,
    done,
    canUndo: done && raw?.canUndo === true,
    ...(event ? { event } : {}),
  };
}

/** The Done-by line to show: only for a Mark done the server says is the latest step. */
export const doneEvent = (c: Completion | undefined): CompletionEvent | undefined =>
  c?.done && c.event && c.event.action === 'COMPLETED' && c.event.byName ? c.event : undefined;

// ---------------- urls ----------------

export const orderCompleteBase = (path: string | undefined, orderUuid: string) => `${ackBase(path)}/order/${encodeURIComponent(orderUuid)}`;
export const completionUrl = (path: string | undefined, orderUuid: string) => `${orderCompleteBase(path, orderUuid)}/completion`;

// ---------------- refusals ----------------

/** The module's 400 codes (`agenticmrs.orderComplete.<code>`). */
export type CompleteCode = 'drugOrder' | 'notActive' | 'alreadyDone' | 'invalid' | 'nothingToUndo' | 'changedSince';
const PREFIX = 'agenticmrs.orderComplete.';
const KNOWN: ReadonlyArray<CompleteCode> = ['drugOrder', 'notActive', 'alreadyDone', 'invalid', 'nothingToUndo', 'changedSince'];

export function completeRefusal(e: unknown): CompleteCode | undefined {
  if (httpStatus(e) !== 400) {
    return undefined;
  }
  const hit = serverErrorCodes(e).find((c) => c.startsWith(PREFIX));
  const code = hit?.slice(PREFIX.length) as CompleteCode | undefined;
  return code && KNOWN.includes(code) ? code : undefined;
}

export type CompleteOutcome =
  | { kind: 'saved'; completion: Completion }
  /** 403: no Edit Orders, or (Undo) not your Mark done / older than 24 h. */
  | { kind: 'forbidden' }
  /** 400 / 404 / 409, or an answer that does not show the step: nothing changed. Not sent again. */
  | { kind: 'refused'; code?: CompleteCode }
  /** No answer, 5xx, sign-in ended: it may have landed. Try again sends the same uuid (the server dedupes). */
  | { kind: 'unknown' };

function classify(e: unknown, signal?: AbortSignal): CompleteOutcome {
  const status = httpStatus(e);
  if (status === 403) {
    return { kind: 'forbidden' };
  }
  if (status === 401 || unknownOutcome(e, signal) || (status !== undefined && status >= 500)) {
    // SEC-1242 (utils/client-uuid.ts): the server body of a 5xx is never shown or logged here
    return { kind: 'unknown' };
  }
  const code = completeRefusal(e);
  return code ? { kind: 'refused', code } : { kind: 'refused' };
}

// ---------------- calls ----------------

/** The order's latest Mark done / Undo step. Rejects when it cannot be read (404 = older module, or no such order). */
export async function readCompletion(path: string | undefined, orderUuid: string, signal?: AbortSignal): Promise<Completion> {
  const res = await openmrsFetch<RawCompletion>(completionUrl(path, orderUuid), signal ? { signal } : undefined);
  return mapCompletion(res?.data);
}

/**
 * One Mark done tap (ADR 0014): POST with the tap's client uuid; Try again after an unknown outcome sends the SAME uuid
 * and the server returns the first event (nothing new written). The answer is read, not the 2xx: saved only when the
 * server says done and the latest step is this tap. `alreadyDone` on a resend is read back: our own event = saved.
 */
export async function markOrderDone(path: string | undefined, orderUuid: string, clientUuid: string, signal?: AbortSignal): Promise<CompleteOutcome> {
  try {
    const res = await openmrsFetch<RawCompletion>(`${orderCompleteBase(path, orderUuid)}/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: { uuid: clientUuid },
      ...(signal ? { signal } : {}),
    });
    const c = mapCompletion(res?.data);
    return c.done && c.fulfillerStatus === 'COMPLETED' ? { kind: 'saved', completion: c } : { kind: 'refused' };
  } catch (e) {
    const out = classify(e, signal);
    if (out.kind === 'refused' && out.code === 'alreadyDone') {
      try {
        const now = await readCompletion(path, orderUuid, signal);
        if (now.done && now.event?.uuid === clientUuid) {
          return { kind: 'saved', completion: now };
        }
      } catch {
        // cannot read it back: the refusal stands
      }
    }
    return out;
  }
}

/**
 * Undo one Mark done (names the event, so the server refuses when a later step came in between). Undone only when the
 * answer no longer reads done: the server restored the earlier status (BUG-0330: never trust the 2xx alone).
 */
export async function undoOrderDone(path: string | undefined, orderUuid: string, eventUuid: string, signal?: AbortSignal): Promise<CompleteOutcome> {
  try {
    const res = await openmrsFetch<RawCompletion>(`${orderCompleteBase(path, orderUuid)}/undo-complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: { event: eventUuid },
      ...(signal ? { signal } : {}),
    });
    const c = mapCompletion(res?.data);
    return !c.done && c.fulfillerStatus !== 'COMPLETED' ? { kind: 'saved', completion: c } : { kind: 'refused' };
  } catch (e) {
    return classify(e, signal);
  }
}

// ---------------- availability (module 1.7.1 or older) ----------------

// BUG-0210 pattern: a 404 from /completion of an order the list just returned means the module is older than 1.7.1.
// Remembered for the browser session (sessionStorage + memory), per path and user, so the probe is sent once.
const MISSING_PREFIX = 'agenticmrs.ordercomplete.missing:';
const missingMemory = new Set<string>();
const missingKey = (path: string | undefined, who: string | undefined) => `${MISSING_PREFIX}${path ?? ''}:${who ?? ''}`;

export function completeKnownMissing(path: string | undefined, who: string | undefined): boolean {
  const k = missingKey(path, who);
  if (missingMemory.has(k)) {
    return true;
  }
  try {
    return window.sessionStorage?.getItem(k) === '1';
  } catch {
    return false;
  }
}

function rememberMissing(path: string | undefined, who: string | undefined) {
  const k = missingKey(path, who);
  missingMemory.add(k);
  try {
    window.sessionStorage?.setItem(k, '1');
  } catch {
    // storage blocked: memory only
  }
}

/** Tests only. */
export function resetOrderCompleteCache() {
  missingMemory.clear();
  try {
    Object.keys(window.sessionStorage ?? {})
      .filter((k) => k.startsWith(MISSING_PREFIX))
      .forEach((k) => window.sessionStorage.removeItem(k));
  } catch {
    // ignore
  }
}

const SWR_OPTS = {
  shouldRetryOnError: false,
  revalidateOnFocus: false,
  revalidateOnReconnect: false,
} as const;

const fetchCompletion = (path: string | undefined, who: string | undefined) => (url: string) =>
  openmrsFetch<RawCompletion>(url).then(
    (r) => mapCompletion(r?.data),
    (e) => {
      if (httpStatus(e) === 404) {
        rememberMissing(path, who);
      }
      throw e;
    },
  );

export type CompleteAvailability = 'checking' | 'available' | 'missing' | 'unknown';

/**
 * Is the 1.7.1 Mark done endpoint there? Probed with /completion of one order on the list (a real order, so a 404
 * means "no endpoint"; the row of that order reuses the same SWR entry). No probe order (no row that could show Mark
 * done or a Done-by line) = nothing to ask. 403 (no Get Orders) = missing too; no answer = unknown (hidden for now).
 */
export function useOrderCompleteAvailability(path: string | undefined, probeOrderUuid: string | undefined, who: string | undefined): CompleteAvailability {
  const knownMissing = completeKnownMissing(path, who);
  const { data, error } = useSWR<Completion, Error>(probeOrderUuid && !knownMissing ? completionUrl(path, probeOrderUuid) : null, fetchCompletion(path, who), {
    ...SWR_OPTS,
    dedupingInterval: 60 * 1000,
  });
  if (knownMissing) {
    return 'missing';
  }
  if (!probeOrderUuid) {
    return 'checking';
  }
  if (data !== undefined) {
    return 'available';
  }
  if (error) {
    const s = httpStatus(error);
    return s === 404 || s === 403 ? 'missing' : 'unknown';
  }
  return 'checking';
}

/** One order's latest step (only asked for rows that read COMPLETED, once the endpoint is known to be there). */
export function useOrderCompletion(path: string | undefined, orderUuid: string, enabled: boolean, who: string | undefined) {
  const { data, error, mutate } = useCurrentSWR<Completion, Error>(enabled ? completionUrl(path, orderUuid) : null, fetchCompletion(path, who), SWR_OPTS);
  return { data, error, mutate };
}
