/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { restBaseUrl } from '@openmrs/esm-framework';
import { httpStatus, serverErrorCodes, serverMessage } from '../utils/errors';
import { formatCalendarDate } from '../utils/calendar-date';
import { episodesModuleUrl, versionAtLeast } from './pending-order.resource';
import { useTrackedSWR } from './use-tracked-swr';

// TASK-0085 (ADR 0022, owner 2026-12-24): ordering is blocked ONLY by an administrator: "Not credentialed" (provider
// attribute Ordering Privileges) or "Deactivated" (core provider retire). An expired licence or DEA registration is a
// note, never a block. REST contract: harness/board/TASK-0085.md "REST contract for the phone" (episodes 1.9.1).
// Display only: the server's OrderingPrivilegeGuard / pending-order checks decide; the phone says why before the tap.

export const ORDERING_MIN_VERSION = '1.9.1';
export const orderingStatusUrl = `${restBaseUrl}/agenticmrs/ordering/status`;

export type OrderingState = 'active' | 'not_credentialed' | 'deactivated';
export type OrderingPrivileges = 'credentialed' | 'not_credentialed';
export interface OrderingRef {
  uuid: string;
  display?: string;
}
/** The `ordering` block of a credentialing provider (detail, list row, and the reply of the three admin POSTs). */
export interface OrderingBlock {
  canOrder: boolean;
  state: OrderingState;
  privileges: OrderingPrivileges;
  reason?: string | null;
  changedBy?: OrderingRef | null;
  changedAt?: string | null;
}
export type OrderingNoticeCode = 'licenceExpired' | 'licenceExpiring' | 'deaExpired' | 'deaExpiring';
export interface OrderingNotice {
  code: OrderingNoticeCode;
  date?: string | null;
}
/** GET /ordering/status: the signed-in user's own state. `notices` never block; `canOrder` is the only gate. */
export interface OrderingStatus {
  canOrder: boolean;
  state: OrderingState | 'noProvider';
  reason?: string | null;
  changedAt?: string | null;
  provider?: OrderingRef | null;
  notices: Array<OrderingNotice>;
}

const STATES: ReadonlyArray<OrderingState> = ['active', 'not_credentialed', 'deactivated'];
const NOTICES: ReadonlyArray<OrderingNoticeCode> = ['licenceExpired', 'licenceExpiring', 'deaExpired', 'deaExpiring'];
const ref = (r: unknown): OrderingRef | null => {
  const x = r as { uuid?: unknown; display?: unknown } | null | undefined;
  return x && typeof x.uuid === 'string' ? { uuid: x.uuid, ...(typeof x.display === 'string' ? { display: x.display } : {}) } : null;
};
const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v : null);

/** The block as sent; absent / not an object (server < 1.9.1) = undefined, never "blocked". */
export function parseOrderingBlock(raw: unknown): OrderingBlock | undefined {
  const r = raw as Record<string, unknown> | null | undefined;
  if (!r || typeof r !== 'object' || typeof r.canOrder !== 'boolean') {
    return undefined;
  }
  const state = STATES.includes(r.state as OrderingState) ? (r.state as OrderingState) : r.canOrder ? 'active' : 'not_credentialed';
  return {
    canOrder: r.canOrder,
    state,
    privileges: r.privileges === 'not_credentialed' ? 'not_credentialed' : 'credentialed',
    reason: str(r.reason),
    changedBy: ref(r.changedBy),
    changedAt: str(r.changedAt),
  };
}

export function parseOrderingStatus(raw: unknown): OrderingStatus {
  const r = (raw ?? {}) as Record<string, unknown>;
  const canOrder = r.canOrder !== false; // missing = the server did not say no (it still decides on Sign)
  const state = r.state === 'noProvider' ? 'noProvider' : STATES.includes(r.state as OrderingState) ? (r.state as OrderingState) : canOrder ? 'active' : 'not_credentialed';
  const notices = (Array.isArray(r.notices) ? r.notices : [])
    .filter((n): n is { code: OrderingNoticeCode; date?: unknown } => Boolean(n) && NOTICES.includes((n as { code?: OrderingNoticeCode }).code as OrderingNoticeCode))
    .map((n) => ({ code: n.code, date: str(n.date) }));
  return { canOrder, state, reason: str(r.reason), changedAt: str(r.changedAt), provider: ref(r.provider), notices };
}

/** GET /module/agenticmrsepisodes (same SWR key as the stop-request check): >= 1.9.1 and started. */
export function useOrderingSupport(enabled: boolean): 'off' | 'checking' | 'available' | 'missing' | 'unknown' {
  const res = useTrackedSWR<{ version?: string | null; started?: boolean | null }, boolean>(enabled ? episodesModuleUrl() : null, (raw) =>
    raw?.started !== false && versionAtLeast(raw?.version ?? undefined, ORDERING_MIN_VERSION),
  );
  if (!enabled) {
    return 'off';
  }
  if (res.data !== undefined) {
    return res.data ? 'available' : 'missing';
  }
  if (res.error) {
    const s = httpStatus(res.error);
    return s === 404 || s === 403 ? 'missing' : 'unknown';
  }
  return 'checking';
}

/** What the order and cosign screens need: the own status (undefined = unknown: show nothing) and a re-read. */
export interface OrderingFeature {
  status?: OrderingStatus;
  retry: () => void;
}

/**
 * The signed-in user's ordering status, read once when New order or a pending order opens (SWR cache for the
 * session, re-read after a refusal). Nothing is asked when `enabled` is false or the server is older than 1.9.1; a
 * failed read shows nothing (the server still refuses on Sign).
 */
// SEC[P4|AUTHZ|SEC-1839]: the phone reads the status on screen open only (and after a refusal); a block set while the screen is open shows as the server's refusal on Sign / Cosign, not before
export function useOrderingStatus(enabled: boolean): OrderingFeature {
  const support = useOrderingSupport(enabled);
  const res = useTrackedSWR<unknown, OrderingStatus>(support === 'available' ? orderingStatusUrl : null, parseOrderingStatus);
  return { status: support === 'available' && !res.error ? res.data : undefined, retry: res.retry };
}

// ------------------------------------------------------------------------------------------------- refusals

export type OrderingCode = 'providerNotCredentialed' | 'providerDeactivated' | 'supervisorNotPrivileged' | 'submitterNotPrivileged' | 'cosignerNotPrivileged';
const PREFIX = 'agenticmrs.ordering.';
const CODES: ReadonlyArray<OrderingCode> = ['providerNotCredentialed', 'providerDeactivated', 'supervisorNotPrivileged', 'submitterNotPrivileged', 'cosignerNotPrivileged'];

/** A 400 from the ordering guard (POST /encounter, /order, /pendingorder, /pendingorder/{uuid}/cosign), with its words. */
export function orderingRefusal(error: unknown): { code: OrderingCode; message?: string } | undefined {
  if (httpStatus(error) !== 400) {
    return undefined;
  }
  const hit = serverErrorCodes(error)
    .filter((c) => c.startsWith(PREFIX))
    .map((c) => c.slice(PREFIX.length) as OrderingCode)
    .find((c) => CODES.includes(c));
  if (!hit) {
    return undefined;
  }
  const m = serverMessage(error)?.replace(/^\[(.*)\]$/s, '$1').trim();
  return { code: hit, message: m && !/^Invalid Submission$/i.test(m) ? m : undefined };
}

// ------------------------------------------------------------------------------------------------- words

type T = (k: string, d: string, o?: Record<string, unknown>) => string;
export type OrderingMode = 'sign' | 'send' | 'cosign';
const raw = (o: Record<string, unknown>) => ({ ...o, interpolation: { escapeValue: false } });

/** The blocked banner (title + lines), or undefined when ordering is allowed / unknown. */
export function orderingBlockedText(s: OrderingStatus | undefined, mode: OrderingMode, t: T): { title: string; lines: Array<string> } | undefined {
  if (!s || s.canOrder) {
    return undefined;
  }
  const title =
    mode === 'send'
      ? t('orderingBlockedSend', "You can't send orders for cosign")
      : mode === 'cosign'
        ? t('orderingBlockedCosign', "You can't cosign orders now")
        : t('orderingBlockedSign', "You can't sign new orders");
  const why =
    s.state === 'deactivated'
      ? t('orderingWhyDeactivated', 'Your clinic deactivated your provider record.')
      : s.state === 'noProvider'
        ? t('orderingWhyNoProvider', 'Your account has no provider record.')
        : t('orderingWhyNotCredentialed', 'Your clinic marked you not credentialed for ordering.');
  const still =
    mode === 'send'
      ? t('orderingStillSend', 'Request stop still works.')
      : mode === 'cosign'
        ? t('orderingStillCosign', 'The order keeps waiting. You can still return it.')
        : t('orderingStillSign', 'Stopping an order still works.');
  return {
    title,
    lines: [
      why,
      s.reason ? t('orderingReasonLine', 'Reason: {{reason}}', raw({ reason: s.reason })) : '',
      still,
      t('orderingAskAdmin', 'To turn ordering back on, ask your clinic admin.'),
    ].filter(Boolean),
  };
}

/** H8: the short line under the switched-off button (the banner above already gives the reason). */
export const orderingOffNote = (t: T) => t('orderingOffNote', 'Ordering is off for you.');

/** One non-blocking licence / DEA note. */
export function orderingNoticeText(n: OrderingNotice, t: T): string {
  const date = formatCalendarDate(n.date ?? undefined) || t('orderingNoDate', 'a date on file');
  switch (n.code) {
    case 'licenceExpired':
      return t('orderingLicenceExpired', 'Your licence expired on {{date}}.', raw({ date }));
    case 'licenceExpiring':
      return t('orderingLicenceExpiring', 'Your licence expires on {{date}}.', raw({ date }));
    case 'deaExpired':
      return t('orderingDeaExpired', 'Your DEA registration expired on {{date}}.', raw({ date }));
    default:
      return t('orderingDeaExpiring', 'Your DEA registration expires on {{date}}.', raw({ date }));
  }
}
export const orderingNoticeTail = (t: T) => t('orderingNoticeTail', "This doesn't stop ordering. When it is renewed, ask your clinic admin to update your record.");

/** A guard refusal in plain words: the server's (it names the provider), else ours for that code and screen. */
export function orderingRefusalText(r: { code: OrderingCode; message?: string }, mode: OrderingMode, t: T): string {
  if (r.message) {
    return r.message;
  }
  switch (r.code) {
    case 'providerDeactivated':
      return t('orderingRefusedDeactivated', 'Order not signed. Your clinic deactivated your provider record. Stopping an order still works. Nothing was saved.');
    case 'supervisorNotPrivileged':
      return t('orderingRefusedSupervisor', "Order not signed. Your supervising doctor can't sign orders now (set by your clinic). Choose another supervising doctor. Nothing was saved.");
    case 'submitterNotPrivileged':
      return t('orderingRefusedSubmitter', 'Not sent. Your clinic turned off ordering for you. Request stop still works. Nothing was sent.');
    case 'cosignerNotPrivileged':
      return mode === 'send'
        ? t('orderingRefusedCosignerSend', "Not sent. The cosigner you chose can't cosign orders now (set by your clinic). Choose another cosigner. Nothing was sent.")
        : t('orderingRefusedCosigner', 'Not cosigned. Your clinic turned off ordering for you. The order is still waiting for cosign; you can return it.');
    default:
      return mode === 'cosign'
        ? t('orderingRefusedCosigner', 'Not cosigned. Your clinic turned off ordering for you. The order is still waiting for cosign; you can return it.')
        : t('orderingRefusedNotCredentialed', 'Order not signed. Your clinic marked you not credentialed for ordering. Stopping an order still works. Nothing was saved.');
  }
}
