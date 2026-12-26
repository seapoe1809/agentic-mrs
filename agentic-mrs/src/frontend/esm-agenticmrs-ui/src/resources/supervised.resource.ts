/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useCallback } from 'react';
import { useCurrentSWRInfinite } from './list-currency';
import dayjs from 'dayjs';
import type { TFunction } from 'i18next';
import { useConfig } from '@openmrs/esm-framework';
import { openmrsFetch, useSession } from '../utils/server-text';
import { httpStatus } from '../utils/errors';
import type { AgenticConfig } from '../config-schema';
import { type SessionUserLike } from '../assistant/privileges';
import { readAllowed } from '../shell/button-privileges';
import { useShowButton } from '../shell/buttons';
import { useTrackedSWR } from './use-tracked-swr';
import { type CosignAvailability } from './pending-order-urls';
import { episodesModuleUrl, versionAtLeast } from './pending-order.resource';
import { supervisorBase } from './supervisor.resource';

// TASK-0083 (cycle 8c, PERSONAS.md §6): a doctor's "Signed under my supervision", phone side of the TASK-0083 REST
// contract (episodes module 1.9.2):
//   GET /agenticmrs/supervisor/signed?since=&startIndex=&limit=   encounters where the CALLER is the supervising
//   provider, newest first; since absent = last 7 days (server clamps to 90); limit max 50; Get Encounters.
// Only the signed-in user's own supervision: the phone never sends supervisor= / provider= / patient= (400 if it did).
// Read only: the list shows who, what and when; the row opens the chart for the content.
// SEC[P3|PHI-ACCESS|SEC-1829]: (phone side of SEC-1828) this list shows patient names / identifiers and order names across the clinic for any encounter that names the caller as supervising provider; the server gates it by Get Encounters only and keeps no read audit. Scope rests on the mid-level-chosen supervisor entry (SEC-1480) before production (owner: schema + security)

export const SUPERVISED_MIN_VERSION = '1.9.2';
export const SUPERVISED_PAGE = 25;
export type SupervisedDays = 7 | 30 | 90;
export const SUPERVISED_DAYS: ReadonlyArray<SupervisedDays> = [7, 30, 90];

/** 7 days = the server default (no parameter); 30 / 90 = from the start of that day (90 is clamped by the server anyway). */
export function supervisedSince(days: SupervisedDays, now: Date = new Date()): string | undefined {
  return days === 7 ? undefined : dayjs(now).subtract(days, 'day').startOf('day').toISOString();
}

export const supervisedUrl = (path: string | undefined, startIndex: number, since?: string) =>
  `${supervisorBase(path)}/supervisor/signed?${since ? `since=${encodeURIComponent(since)}&` : ''}startIndex=${startIndex}&limit=${SUPERVISED_PAGE}`;

interface Ref {
  uuid?: string;
  display?: string | null;
}
export interface RawSupervised {
  uuid: string;
  encounterDatetime?: string | null;
  encounterType?: Ref | null;
  kind?: string | null;
  patient?: (Ref & { identifier?: string | null }) | null;
  visit?: Ref | null;
  location?: Ref | null;
  signedBy?: Array<Ref & { encounterRole?: Ref | null }> | null;
  orders?: Array<Ref & { orderNumber?: string | null; action?: string | null }> | null;
  obsCount?: number | null;
}
interface RawSupervisedPage {
  results?: Array<RawSupervised>;
  totalCount?: number;
  startIndex?: number;
  since?: string;
  configured?: boolean;
}

export type SupervisedKind = 'order' | 'note' | 'orderAndNote' | 'other';
const KINDS: ReadonlyArray<SupervisedKind> = ['order', 'note', 'orderAndNote', 'other'];

export interface SupervisedOrder {
  uuid: string;
  name: string;
  number?: string;
  action: string;
}
export interface SupervisedRow {
  uuid: string;
  when?: string;
  kind: SupervisedKind;
  typeName?: string;
  patientUuid: string;
  patientName: string;
  patientId?: string;
  visitUuid?: string;
  locationName?: string;
  /** Who signed it (normally the mid-level): every encounter provider not in the supervisor role. */
  signers: Array<string>;
  orders: Array<SupervisedOrder>;
}

const text = (s: string | null | undefined) => (typeof s === 'string' ? s.trim() : '') || undefined;

export function mapSupervised(r: RawSupervised): SupervisedRow {
  return {
    uuid: r.uuid,
    when: text(r.encounterDatetime),
    kind: KINDS.includes(r.kind as SupervisedKind) ? (r.kind as SupervisedKind) : 'other',
    typeName: text(r.encounterType?.display),
    patientUuid: r.patient?.uuid ?? '',
    patientName: text(r.patient?.display) ?? '',
    patientId: text(r.patient?.identifier),
    visitUuid: r.visit?.uuid || undefined,
    locationName: text(r.location?.display),
    signers: (r.signedBy ?? []).map((s) => text(s?.display)).filter((s): s is string => Boolean(s)),
    orders: (r.orders ?? [])
      .filter((o) => o && text(o.display))
      .map((o) => ({ uuid: o.uuid ?? '', name: text(o.display) ?? '', number: text(o.orderNumber), action: (text(o.action) ?? 'NEW').toUpperCase() })),
  };
}

/** "Stop Paracetamol, Change CBC +2 more": the first two orders, with the action word when it is not a new order. */
export function orderSummary(orders: ReadonlyArray<Pick<SupervisedOrder, 'name' | 'action'>>, t: TFunction): string {
  const word = (o: Pick<SupervisedOrder, 'name' | 'action'>) =>
    o.action === 'DISCONTINUE'
      ? t('supervisedStop', 'Stop {{name}}', { name: o.name, interpolation: { escapeValue: false } })
      : o.action === 'REVISE'
        ? t('supervisedChange', 'Change {{name}}', { name: o.name, interpolation: { escapeValue: false } })
        : o.action === 'RENEW'
          ? t('supervisedRenew', 'Renew {{name}}', { name: o.name, interpolation: { escapeValue: false } })
          : o.name;
  const shown = orders.slice(0, 2).map(word).join(', ');
  const rest = orders.length - 2;
  return rest > 0 ? `${shown} ${t('supervisedMoreOrders', '+{{n}} more', { n: rest })}` : shown;
}

/** Where a row opens: the chart's Orders for an order, Visit notes for a note, the summary otherwise. */
export function supervisedChartPath(r: Pick<SupervisedRow, 'kind' | 'patientUuid'>): string {
  const p = `/patient/${encodeURIComponent(r.patientUuid)}`;
  return r.kind === 'order' || r.kind === 'orderAndNote' ? `${p}/orders` : r.kind === 'note' ? `${p}/notes` : `${p}/summary`;
}

export interface SupervisedFeature {
  /** off = not for this user (switch / privilege); checking = asking the module version; missing = older module. */
  availability: CosignAvailability;
  on: boolean;
  path?: string;
  retry: () => void;
}

/**
 * Show the list? The persona switch `supervisor.signedList` (doctor, admin), the read privilege (Get Encounters) and
 * episodes >= 1.9.2, started (one GET /module/agenticmrsepisodes, same SWR key as the Request stop check). The version
 * is asked only for a user who passes the first two.
 */
export function useSupervisedListFeature(): SupervisedFeature {
  const config = useConfig<AgenticConfig>();
  const session = useSession();
  const show = useShowButton();
  const wanted = show('supervisor.signedList') && readAllowed(session?.user as SessionUserLike | undefined, 'supervisor.signed');
  const res = useTrackedSWR<{ version?: string | null; started?: boolean | null }, { ok: boolean }>(wanted ? episodesModuleUrl() : null, (raw) => ({
    ok: raw?.started !== false && versionAtLeast(raw?.version ?? undefined, SUPERVISED_MIN_VERSION),
  }));
  let availability: CosignAvailability;
  if (!wanted) {
    availability = 'off';
  } else if (res.data) {
    availability = res.data.ok ? 'available' : 'missing';
  } else if (res.error) {
    const s = httpStatus(res.error);
    availability = s === 404 || s === 403 ? 'missing' : 'unknown';
  } else {
    availability = 'checking';
  }
  return { availability, on: availability === 'available', path: config?.criticalAck?.path, retry: res.retry };
}

export interface SupervisedList {
  data: Array<SupervisedRow> | undefined;
  total: number | undefined;
  /** The window the server used (echoed `since`). */
  since: string | undefined;
  /** false = the "Supervising provider" role is not set up on the server (empty list, not an error). */
  configured: boolean;
  error: Error | undefined;
  isLoading: boolean;
  loadingMore: boolean;
  hasMore: boolean;
  loadMore: () => void;
  retry: () => void;
}

export function useSupervisedList(path: string | undefined, since: string | undefined, enabled: boolean): SupervisedList {
  const { data, error, isLoading, isValidating, size, setSize, mutate } = useCurrentSWRInfinite<RawSupervisedPage, Error>(
    (index, prev: RawSupervisedPage | null) => {
      if (!enabled) {
        return null;
      }
      if (index > 0 && prev && ((prev.results ?? []).length === 0 || (prev.startIndex ?? 0) + (prev.results ?? []).length >= (prev.totalCount ?? 0))) {
        return null;
      }
      return supervisedUrl(path, index * SUPERVISED_PAGE, since);
    },
    (url: string) => openmrsFetch<RawSupervisedPage>(url).then((r) => r.data),
    { shouldRetryOnError: false, revalidateFirstPage: true },
  );
  const seen = new Set<string>();
  // a row signed between two pages can shift the next page by one: never show an encounter twice
  const rows = data
    ? data.flatMap((p) => (p?.results ?? []).map(mapSupervised)).filter((r) => (seen.has(r.uuid) ? false : (seen.add(r.uuid), true)))
    : undefined;
  const first = data?.[0];
  const last = data?.[data.length - 1];
  const total = first?.totalCount;
  const hasMore = Boolean(rows && last && total !== undefined && (last.startIndex ?? 0) + (last.results ?? []).length < total && (last.results ?? []).length > 0);
  const loadMore = useCallback(() => {
    setSize(size + 1);
  }, [setSize, size]);
  const retry = useCallback(() => {
    mutate();
  }, [mutate]);
  return {
    data: rows,
    total,
    since: first?.since,
    configured: first?.configured !== false,
    error,
    isLoading: enabled && isLoading,
    loadingMore: Boolean(data) && isValidating && size > (data?.length ?? 0),
    hasMore,
    loadMore,
    retry,
  };
}
