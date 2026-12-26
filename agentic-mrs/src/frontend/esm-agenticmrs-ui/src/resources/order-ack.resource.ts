/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useCallback } from 'react';
import useSWR from 'swr';
import { useCurrentSWRInfinite } from './list-currency';
import { openmrsFetch } from '../utils/server-text';
import { httpStatus, serverMessage } from '../utils/errors';
import { unknownOutcome } from '../utils/client-uuid';
import type { AckScopeKey } from '../shell/persona-policy';
import { type RawDosing, shortName } from './orders.resource';
import { ackBase } from './results.resource';
import { useTrackedSWR } from './use-tracked-swr';

// TASK-0066 (TASK-0061 cycle 3, PERSONAS.md §7): order acknowledgement on the phone. "I saw this order and will act on
// it"; the order itself is never changed. Backend = episodes module 1.3.0 (TASK-0065):
//   POST   /agenticmrs/orderack {order, scope, uuid}   duplicate-safe: the same client uuid (or the same order + user +
//                                                       scope) returns the first row, nothing new is written (ADR 0014)
//   DELETE /agenticmrs/orderack/{uuid}?reason=          Undo (own acknowledgement only; the voided row stays for audit)
//   GET    /agenticmrs/orderack?order=                  who acknowledged this order ("Acknowledged by")
//   GET    /agenticmrs/orderack/pending?scope=&location=&startIndex=&limit=   the Tasks list (oldest first)
// Writes and the pending list need Get Orders + "AgenticMRS: Acknowledge Orders" (shell/button-privileges.ts); reads of
// one order need Get Orders. An older module (live 1.2.1) answers 404 for all of these: the feature is then hidden.

/** A uuid no order has: the availability probe reads "acks of no order" (200 [] on 1.3.0, 404 on an older module). */
export const ORDER_ACK_PROBE_ORDER = '00000000-0000-4000-8000-000000000000';
/** Tasks list page size (server default 50, max 200). */
export const PENDING_PAGE = 25;
export const UNDO_REASON = 'Undone by the acknowledger';

export const orderAckBase = (path: string | undefined) => `${ackBase(path)}/orderack`;
export const orderAcksUrl = (path: string | undefined, orderUuid: string) => `${orderAckBase(path)}?order=${encodeURIComponent(orderUuid)}&v=default`;
/**
 * BUG-0210: the lightest question the module answers: "acks of no order", one row at most, ref representation. The
 * server looks the order up by uuid, finds none and returns 200 {"results":[]} without reading any acknowledgement
 * (OrderAckResource.search; live 1.4.1 checked 2026-12-19). An older module answers 404.
 */
export const orderAckProbeUrl = (path: string | undefined) => `${orderAckBase(path)}?order=${encodeURIComponent(ORDER_ACK_PROBE_ORDER)}&limit=1&v=ref`;

// BUG-0210: a 404 (module older than 1.3.0) is remembered for the browser session (this tab: sessionStorage, plus
// memory when storage is blocked), so the probe is sent at most once per session and user, not once per app load or
// per SWR dedupe window. The browser itself still prints one "Failed to load resource: 404" line for that one request;
// no script can silence it, so the only fix is not to ask again. Signing out or closing the tab forgets it.
const PROBE_MISSING_PREFIX = 'agenticmrs.orderack.missing:';
const probeMissingMemory = new Set<string>();
const probeKey = (path: string | undefined, who: string | undefined) => `${PROBE_MISSING_PREFIX}${path ?? ''}:${who ?? ''}`;

export function probeKnownMissing(path: string | undefined, who: string | undefined): boolean {
  const k = probeKey(path, who);
  if (probeMissingMemory.has(k)) {
    return true;
  }
  try {
    return window.sessionStorage?.getItem(k) === '1';
  } catch {
    return false;
  }
}

function rememberProbeMissing(path: string | undefined, who: string | undefined) {
  const k = probeKey(path, who);
  probeMissingMemory.add(k);
  try {
    window.sessionStorage?.setItem(k, '1');
  } catch {
    // storage blocked (private mode): memory only
  }
}

/** Tests only: forget the remembered 404s. */
export function resetOrderAckProbeCache() {
  probeMissingMemory.clear();
  try {
    Object.keys(window.sessionStorage ?? {})
      .filter((k) => k.startsWith(PROBE_MISSING_PREFIX))
      .forEach((k) => window.sessionStorage.removeItem(k));
  } catch {
    // ignore
  }
}

/**
 * The pending list for one scope. Only the nurse scope is per location (the server requires it: patients with an active
 * visit at the work location); the pharmacist, lab and clerk lists are clinic-wide, so no location is sent for them (a
 * "Pharmacy" or "Laboratory" session location would filter them to the encounters placed there, i.e. nothing).
 */
export function pendingUrl(path: string | undefined, scope: AckScopeKey, location: string | undefined, startIndex = 0, limit = PENDING_PAGE) {
  const loc = scope === 'nurse' && location ? `&location=${encodeURIComponent(location)}` : '';
  return `${orderAckBase(path)}/pending?scope=${scope}${loc}&startIndex=${startIndex}&limit=${limit}`;
}

// ---------------- availability ----------------

export type AckAvailability = 'checking' | 'available' | 'missing' | 'unknown';

/**
 * Is the order acknowledgement module there? One shared probe per session (SWR dedupes it across rows and screens).
 * `missing` = 404 (older module; remembered for the session, BUG-0210) or a refused read (403: no Get Orders): hidden,
 * no message, nothing logged by the app. `unknown` = no answer (offline, 5xx): also hidden for now, asked again on the
 * next screen open. Not asked at all when `enabled` is false (persona switch off or privilege missing: the caller gates
 * on show('order.acknowledge') = Get Orders + "AgenticMRS: Acknowledge Orders"), so a doctor's phone never sends it.
 * `who` (the user uuid) keys the remembered 404, so another sign-in on the same tab asks again.
 */
export function useOrderAckAvailability(path: string | undefined, enabled: boolean, who?: string): AckAvailability {
  const knownMissing = enabled && probeKnownMissing(path, who);
  const { data, error } = useSWR<unknown, Error>(
    enabled && !knownMissing ? orderAckProbeUrl(path) : null,
    (url: string) =>
      openmrsFetch(url).then(
        (r) => r.data ?? {},
        (e) => {
          if (httpStatus(e) === 404) {
            rememberProbeMissing(path, who);
          }
          throw e;
        },
      ),
    {
      shouldRetryOnError: false,
      revalidateOnFocus: false,
      revalidateOnReconnect: false,
      revalidateIfStale: false,
      dedupingInterval: 10 * 60 * 1000,
    },
  );
  if (!enabled || knownMissing) {
    return 'missing';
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

// ---------------- who acknowledged one order ----------------

export interface OrderAckRecord {
  uuid: string;
  scope: string;
  /** User uuid of the acknowledger (is it me?). */
  byUser?: string;
  /** The acknowledger's person name, else the user display. */
  byName?: string;
  at?: string;
}

interface RawAck {
  uuid: string;
  scope?: string;
  voided?: boolean;
  dateAcknowledged?: string;
  acknowledgedBy?: { uuid?: string; display?: string; person?: { display?: string } | null } | null;
}

/** Active acknowledgements, newest first. */
export function mapOrderAcks(raw: { results?: Array<RawAck> } | undefined): Array<OrderAckRecord> {
  return (raw?.results ?? [])
    .filter((a) => a && a.uuid && !a.voided)
    .map((a) => ({
      uuid: a.uuid,
      scope: a.scope ?? '',
      byUser: a.acknowledgedBy?.uuid,
      byName: a.acknowledgedBy?.person?.display || a.acknowledgedBy?.display || undefined,
      at: a.dateAcknowledged,
    }))
    .sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''));
}

export function useOrderAcks(path: string | undefined, orderUuid: string | undefined, enabled: boolean) {
  return useTrackedSWR<{ results?: Array<RawAck> }, Array<OrderAckRecord>>(enabled && orderUuid ? orderAcksUrl(path, orderUuid) : null, mapOrderAcks);
}

// ---------------- which scope covers an order ----------------

export interface AckOrderTypes {
  drugOrderTypeUuid?: string;
  testOrderTypeUuid?: string;
  /** config referral.orderTypeUuid (empty on this stack: referrals are letters, so the clerk has no rows yet). */
  referralOrderTypeUuid?: string;
}

/**
 * The scope this user acknowledges an order in: the specific one when the user holds it (drug order -> pharmacist, test
 * order -> lab, referral order -> clerk), else nurse (any order type), else none. Mirrors the server's scope rule
 * (OrderAckServiceImpl.fitsScope); the server checks it again. Order types come from config, never from code.
 */
export function scopeForOrder(orderTypeUuid: string | undefined, keys: ReadonlyArray<AckScopeKey>, types: AckOrderTypes): AckScopeKey | undefined {
  const t = orderTypeUuid || undefined;
  const specific: AckScopeKey | undefined =
    t && t === types.drugOrderTypeUuid
      ? 'pharmacist'
      : t && t === types.testOrderTypeUuid
        ? 'lab'
        : t && t === types.referralOrderTypeUuid
          ? 'clerk'
          : undefined;
  if (specific && keys.includes(specific)) {
    return specific;
  }
  return keys.includes('nurse') ? 'nurse' : undefined;
}

// ---------------- writes ----------------

export type AckOutcome =
  /** Saved (or the same tap's first try had landed: the server returns that row). `uuid` = the row to undo. */
  | { kind: 'saved'; uuid: string }
  /** No answer (network, timeout, 5xx): maybe saved. Keep the SAME client uuid; the next tap re-POSTs it (no duplicate). */
  | { kind: 'unknown' }
  /** 403: the role cannot acknowledge. */
  | { kind: 'forbidden' }
  /** 404: the module is not there (older server). */
  | { kind: 'missing' }
  /** 400 "uuid already used by another record": never resend that uuid (a new one is minted). */
  | { kind: 'conflict' }
  /** Any other refusal (order voided, not in this scope). */
  | { kind: 'refused' };

/**
 * One Acknowledge tap. Sends the tap's client uuid; never resends by itself (a resend is the user's next tap, with the
 * same uuid after an unknown outcome).
 */
export async function acknowledgeOrder(path: string | undefined, order: string, scope: AckScopeKey, uuid: string, signal?: AbortSignal): Promise<AckOutcome> {
  try {
    const res = await openmrsFetch<{ uuid?: string }>(orderAckBase(path), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: { order, scope, uuid },
      ...(signal ? { signal } : {}),
    });
    return { kind: 'saved', uuid: res?.data?.uuid || uuid };
  } catch (e) {
    const status = httpStatus(e);
    if (status === 403) {
      return { kind: 'forbidden' };
    }
    if (status === 404) {
      return { kind: 'missing' };
    }
    if (status === 401) {
      // the sign-in ended (the app's 401 guard asks for a new one); the first try may not have landed: same uuid next tap
      return { kind: 'unknown' };
    }
    if (status === 400 && /already used by another record/i.test(serverMessage(e, { raw: true }) ?? '')) {
      return { kind: 'conflict' };
    }
    if (unknownOutcome(e, signal) || (status !== undefined && status >= 500)) {
      // SEC-1242 (utils/client-uuid.ts): the server body of a 5xx is never shown or logged here
      return { kind: 'unknown' };
    }
    return { kind: 'refused' };
  }
}

/** Undo (void) one acknowledgement. Resolves, or rejects with the server error. */
export async function undoOrderAck(path: string | undefined, ackUuid: string) {
  await openmrsFetch(`${orderAckBase(path)}/${encodeURIComponent(ackUuid)}?reason=${encodeURIComponent(UNDO_REASON)}`, {
    method: 'DELETE',
  });
}

// ---------------- pending list (Tasks) ----------------

export interface PendingOrder {
  uuid: string;
  number?: string;
  name: string;
  orderType?: string;
  urgency?: string;
  activated?: string;
  orderer?: string;
  patientUuid: string;
  patientName: string;
  /** The patient's identifier when the display reads "ID - Name". */
  patientId?: string;
  location?: string;
  /** A drug order (any server version says so). */
  isDrug?: boolean;
  /** How the drug was ordered; undefined = the server (module older than 1.9.6) does not send it. */
  dosing?: AckDosing;
}

/** What was ordered, in the server's own words. Never worked out, never partly filled (TASK-0089 H7). */
export interface AckDosing {
  /** Complete structured dosing only: amount, unit, route and frequency are all there and it is not a free-text order. */
  structured?: { dose: string; route: string; frequency: string; duration?: string };
  /** The prescriber's text; it is the dosing when `structured` is missing. */
  text?: string;
  /** Another instruction on the order, not already in `text`. */
  note?: string;
  asNeeded: boolean;
  asNeededFor?: string;
  /** The drug product ("Acetaminophen 325 mg"), when the first line does not already say it. */
  product?: string;
}

interface RawPendingOrder extends RawDosing {
  uuid: string;
  display?: string;
  orderNumber?: string;
  orderType?: { display?: string } | null;
  urgency?: string;
  dateActivated?: string;
  concept?: { display?: string } | null;
  orderer?: { display?: string; person?: { display?: string } | null } | null;
  /** REST type name: "drugorder", "testorder", ... */
  type?: string;
  // module 1.9.6, drug orders only (null = not given; absent = older module)
  drug?: { display?: string } | null;
  drugNonCoded?: string | null;
  dosingType?: string | null;
  encounter?: { location?: { display?: string } | null } | null;
  patient?: { uuid?: string; display?: string } | null;
}

export interface RawPendingPage {
  scope?: string;
  totalCount?: number;
  startIndex?: number;
  limit?: number;
  results?: Array<RawPendingOrder>;
}

/** "1000EUU - Asha Exmple" (REST patient display) -> id + name. */
function splitPatient(display: string | undefined): { id?: string; name: string } {
  const d = (display ?? '').trim();
  const m = /^(\S+)\s+-\s+(.+)$/.exec(d);
  return m ? { id: m[1], name: m[2] } : { name: d };
}

/**
 * The orderer's name: the person's (module 1.9.6), else from the provider display, which is "IDENTIFIER - Name" on the
 * server ("AMRS-DR-0001 - Test Doctor-One" -> "Test Doctor-One"); "Dr Kim - Clinician" -> "Dr Kim".
 */
function ordererName(o: RawPendingOrder['orderer']): string | undefined {
  const person = o?.person?.display?.trim();
  if (person) {
    return person;
  }
  const d = (o?.display ?? '').trim();
  const m = /^(?:\S+\s+)?-\s+(.+)$/.exec(d);
  return (m ? m[1] : d.replace(/\s+-\s+.*$/, '')).trim() || undefined;
}

/** 0.5 -> "0.5", 650.0 -> "650", 0.0625 -> "0.0625": the stored amount, not rounded to fewer places. */
function amount(n: number | null | undefined): string {
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n.toLocaleString('en-US', { useGrouping: false, maximumFractionDigits: 12 }) : '';
}

/** "Once daily" -> "once daily"; "IV" and "BID" stay as they are. */
const lowerWord = (s: string | undefined | null) => (s ?? '').trim().replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase());
const squash = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}.]+/gu, '');

function ackDosing(o: RawPendingOrder, name: string): AckDosing {
  const n = amount(o.dose);
  const unit = shortName(o.doseUnits) ?? o.doseUnits?.display?.trim();
  const route = lowerWord(o.route?.display);
  const frequency = lowerWord(o.frequency?.display);
  const freeText = /FreeText/.test(o.dosingType ?? '');
  const days = amount(o.duration);
  const daysUnit = lowerWord(o.durationUnits?.display);
  const structured =
    !freeText && n && unit && route && frequency
      ? {
          dose: `${n} ${unit}`,
          route,
          frequency,
          ...(days && daysUnit ? { duration: `${days} ${days === '1' ? daysUnit.replace(/^([a-z]+)s$/, '$1') : daysUnit}` } : {}),
        }
      : undefined;
  const texts = [o.dosingInstructions, o.instructions].map((s) => (s ?? '').trim()).filter((s, i, all) => s && all.indexOf(s) === i);
  const product = o.drug?.display?.trim();
  const said = [name, structured ? `${name} ${structured.dose}` : ''].map(squash);
  return {
    ...(structured ? { structured } : {}),
    ...(texts[0] ? { text: texts[0] } : {}),
    ...(texts[1] ? { note: texts[1] } : {}),
    asNeeded: Boolean(o.asNeeded),
    ...(o.asNeeded && o.asNeededCondition?.trim() ? { asNeededFor: o.asNeededCondition.trim() } : {}),
    ...(product && !said.includes(squash(product)) ? { product } : {}),
  };
}

export function mapPendingOrder(o: RawPendingOrder): PendingOrder {
  const p = splitPatient(o.patient?.display);
  const name = o.drugNonCoded?.trim() || o.concept?.display || o.instructions || o.display || o.orderNumber || '';
  const sendsDosing = o.dose !== undefined;
  return {
    uuid: o.uuid,
    number: o.orderNumber,
    name,
    orderType: o.orderType?.display,
    urgency: o.urgency,
    activated: o.dateActivated,
    orderer: ordererName(o.orderer),
    patientUuid: o.patient?.uuid ?? '',
    patientName: p.name,
    patientId: p.id,
    location: o.encounter?.location?.display,
    isDrug: sendsDosing || o.type === 'drugorder',
    ...(sendsDosing ? { dosing: ackDosing(o, name) } : {}),
  };
}

export interface PendingOrders {
  data: Array<PendingOrder> | undefined;
  total: number | undefined;
  error: Error | undefined;
  isLoading: boolean;
  /** A next page is being loaded. */
  loadingMore: boolean;
  hasMore: boolean;
  loadMore: () => void;
  retry: () => void;
}

/**
 * The Tasks list "Orders to acknowledge" for one scope, PENDING_PAGE at a time (startIndex paging, oldest first).
 * `enabled` false (no scope, nurse without a work location, feature hidden) = nothing is asked.
 */
export function usePendingOrderAcks(path: string | undefined, scope: AckScopeKey | undefined, location: string | undefined, enabled: boolean): PendingOrders {
  const { data, error, isLoading, isValidating, size, setSize, mutate } = useCurrentSWRInfinite<RawPendingPage, Error>(
    (index, prev: RawPendingPage | null) => {
      if (!enabled || !scope || (scope === 'nurse' && !location)) {
        return null;
      }
      if (index > 0 && prev && (prev.results ?? []).length < PENDING_PAGE) {
        return null;
      }
      return pendingUrl(path, scope, location, index * PENDING_PAGE, PENDING_PAGE);
    },
    (url: string) => openmrsFetch<RawPendingPage>(url).then((r) => r.data),
    { shouldRetryOnError: false, revalidateFirstPage: true },
  );
  const rows = data ? dedupe(data.flatMap((p) => (p?.results ?? []).map(mapPendingOrder))) : undefined;
  const total = data?.[0]?.totalCount;
  const hasMore = Boolean(rows && total !== undefined && rows.length < total && (data?.[data.length - 1]?.results ?? []).length >= PENDING_PAGE);
  const loadMore = useCallback(() => {
    setSize(size + 1);
  }, [setSize, size]);
  const retry = useCallback(() => {
    mutate();
  }, [mutate]);
  return {
    data: rows,
    total,
    error,
    isLoading: Boolean(enabled && scope) && isLoading,
    loadingMore: Boolean(data) && isValidating && size > (data?.length ?? 0),
    hasMore,
    loadMore,
    retry,
  };
}

/** A row acknowledged elsewhere between two pages can shift the next page by one: never show an order twice. */
function dedupe(rows: Array<PendingOrder>): Array<PendingOrder> {
  const seen = new Set<string>();
  return rows.filter((r) => (seen.has(r.uuid) ? false : (seen.add(r.uuid), true)));
}

/**
 * Orders of one scope nobody has acknowledged yet, as a set (Laboratory / Dispensing rows get Acknowledge from this:
 * one request for the whole worklist, not one per row). `complete` = every pending order is in the set.
 */
export function usePendingSet(path: string | undefined, scope: AckScopeKey | undefined, enabled: boolean) {
  const url = enabled && scope && scope !== 'nurse' ? pendingUrl(path, scope, undefined, 0, 200) : null;
  const res = useTrackedSWR<RawPendingPage, { ids: Set<string>; complete: boolean }>(url, (raw) => {
    const ids = new Set((raw?.results ?? []).map((o) => o.uuid));
    return { ids, complete: raw?.totalCount === undefined || ids.size >= raw.totalCount };
  });
  return res;
}
