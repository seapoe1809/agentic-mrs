/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useCallback, useState } from 'react';
import { useCurrentSWRInfinite } from './list-currency';
import { fhirBaseUrl, restBaseUrl } from '@openmrs/esm-framework';
import { openmrsFetch } from '../utils/server-text';
import type { FhirObservation } from './fhir-types';
import { PAGE_SIZE, type PagedResult, usePagedSWR, wsPath } from './paging';
import { type ObservationItem, mapObservation } from './patient-summary.resource';

// Orders and lab results for one patient (W-13, connections C-088/C-090). Placing and stopping orders is in
// orders.resource.ts (TASK-0020, W-21). Flags and normal ranges are the backend's (FHIR interpretation and
// referenceRange); nothing is computed on the phone.

// ---------------- orders ----------------

export interface OrderItem {
  uuid: string;
  number?: string;
  type: string;
  name: string;
  /** Dose, route, frequency, duration: the server's own order text after "Name:". */
  detail?: string;
  activated?: string;
  expires?: string;
  urgency?: string;
  orderer?: string;
  /** Fulfiller (lab/pharmacy) status: RECEIVED, IN_PROGRESS, COMPLETED, EXCEPTION, ON_HOLD, DECLINED; empty = not picked up yet. */
  fulfillerStatus?: string;
  /** TASK-0073: the fulfiller's note ("Done by {name} · {time}" when Mark done wrote it). */
  fulfillerComment?: string;
  orderTypeUuid?: string;
  /** TASK-0030: the orderable concept ("Other" free-text orders carry their words in `instructions`). */
  conceptUuid?: string;
  instructions?: string;
  /** TASK-0034: the encounter the order was placed in (episode grouping). */
  encounterUuid?: string;
}

interface RestOrder {
  uuid: string;
  orderNumber?: string;
  display?: string;
  dateActivated?: string;
  autoExpireDate?: string | null;
  dateStopped?: string | null;
  urgency?: string;
  action?: string;
  orderType?: { uuid?: string; display?: string };
  fulfillerStatus?: string | null;
  fulfillerComment?: string | null;
  concept?: { uuid?: string; display?: string };
  orderer?: { display?: string };
  instructions?: string | null;
  encounter?: { uuid?: string } | null;
}

/** Fields every order type has (a drug-only field like dose would make the rep fail on test orders). */
export const ORDER_REP =
  'custom:(uuid,orderNumber,display,dateActivated,autoExpireDate,dateStopped,urgency,action,fulfillerStatus,fulfillerComment,instructions,orderType:(uuid,display),concept:(uuid,display),orderer:(display),encounter:(uuid))';

/** "(NEW) Amlodipine 5mg: 5.0 Milligram Oral Once daily 30 Days" -> "5.0 Milligram Oral Once daily 30 Days". */
export function orderDetail(display: string | undefined): string | undefined {
  if (!display) {
    return undefined;
  }
  const text = display.replace(/^\([A-Z_]+\)\s*/, '');
  const i = text.indexOf(': ');
  return i >= 0 ? text.slice(i + 2).trim() || undefined : undefined;
}

export function mapOrder(o: RestOrder): OrderItem {
  return {
    uuid: o.uuid,
    number: o.orderNumber,
    type: o.orderType?.display ?? '',
    name: o.concept?.display ?? o.display?.replace(/^\([A-Z_]+\)\s*/, '').split(':')[0] ?? '',
    detail: orderDetail(o.display),
    activated: o.dateActivated,
    expires: o.autoExpireDate ?? undefined,
    urgency: o.urgency,
    orderer: o.orderer?.display?.replace(/^.*? - /, ''),
    ...(o.fulfillerStatus ? { fulfillerStatus: o.fulfillerStatus } : {}),
    ...(o.fulfillerComment ? { fulfillerComment: o.fulfillerComment } : {}),
    ...(o.orderType?.uuid ? { orderTypeUuid: o.orderType.uuid } : {}),
    ...(o.concept?.uuid ? { conceptUuid: o.concept.uuid } : {}),
    ...(o.instructions ? { instructions: o.instructions } : {}),
    ...(o.encounter?.uuid ? { encounterUuid: o.encounter.uuid } : {}),
  };
}

/** Active orders in one care setting (config), all pages (W-02). */
export function useActiveOrders(patientUuid: string, careSettingUuid: string, maxPages = 5): PagedResult<Array<OrderItem>> {
  return usePagedSWR<RestOrder, Array<OrderItem>>(
    patientUuid && careSettingUuid
      ? `${restBaseUrl}/order?patient=${patientUuid}&careSetting=${careSettingUuid}&status=ACTIVE&limit=${PAGE_SIZE}&totalCount=true&v=${ORDER_REP}`
      : null,
    'rest',
    maxPages,
    (rows) => rows.map(mapOrder).sort((a, b) => a.type.localeCompare(b.type) || (b.activated ?? '').localeCompare(a.activated ?? '')),
  );
}

// ---------------- lab results ----------------

export interface ResultItem extends ObservationItem {
  /** Backend normal range, e.g. "3.5–5.1". */
  range?: string;
  /**
   * Backend critical limits ("< 2.5 or > 6.5"): FHIR referenceRange type "treatment", which fhir2 fills from the
   * concept's critical low/high. Those come from knowledgebase/labs/reference-ranges.json via kb_sync
   * (conceptreferencerange). Never typed on the phone.
   */
  critical?: string;
  /** valueQuantity as a number (trend line only); undefined for coded/text results. */
  numeric?: number;
  /** TASK-0034: the encounter of the result (episode grouping). */
  encounterUuid?: string;
}

type FhirLab = FhirObservation & {
  referenceRange?: Array<{ low?: { value?: number }; high?: { value?: number }; text?: string; type?: { coding?: Array<{ code?: string }> } }>;
  encounter?: { reference?: string };
};

export function mapResult(o: FhirLab): ResultItem {
  const rr = o.referenceRange?.find((r) => !r.type || r.type.coding?.some((c) => c.code === 'normal')) ?? o.referenceRange?.[0];
  const lo = rr?.low?.value;
  const hi = rr?.high?.value;
  const range = rr?.text ?? (lo !== undefined && hi !== undefined ? `${lo}–${hi}` : lo !== undefined ? `≥ ${lo}` : hi !== undefined ? `≤ ${hi}` : undefined);
  const cr = o.referenceRange?.find((r) => r.type?.coding?.some((c) => c.code === 'treatment'));
  const clo = cr?.low?.value;
  const chi = cr?.high?.value;
  const critical = clo !== undefined && chi !== undefined ? `< ${clo} or > ${chi}` : clo !== undefined ? `< ${clo}` : chi !== undefined ? `> ${chi}` : undefined;
  const v = o.valueQuantity?.value;
  const enc = o.encounter?.reference?.split('/').pop();
  return {
    ...mapObservation(o),
    range,
    ...(critical ? { critical } : {}),
    ...(typeof v === 'number' && Number.isFinite(v) ? { numeric: v } : {}),
    ...(enc ? { encounterUuid: enc } : {}),
  };
}

interface Bundle {
  total?: number;
  entry?: Array<{ resource?: FhirLab }>;
  link?: Array<{ relation?: string; url?: string }>;
}

export interface ResultsPages {
  data: Array<ResultItem> | undefined;
  total?: number;
  error: Error | undefined;
  isLoading: boolean;
  /** Loading the next page after "Show more". */
  loadingMore: boolean;
  /**
   * BUG-0077: the list on screen came from the cache and the server is being asked again (screen opened, app back in
   * focus, reconnect). An empty cached list must not be read as "no results" while this is true.
   */
  refreshing?: boolean;
  /** BUG-0445: older than a write from this phone, not answered since. */
  updating?: boolean;
  /** Another page exists on the server. */
  hasMore: boolean;
  loadMore: () => void;
  retry: () => void;
  savedAt?: Date;
}

/** BUG-0077: lab results are asked again when the app comes back into focus, at most this often. */
export const RESULTS_FOCUS_THROTTLE_MS = 10_000;

/**
 * A patient's lab results, newest first, one FHIR page (50) at a time through link[next]: "Show more" fetches the
 * next page. The total comes from Bundle.total so the screen says "Showing 50 of 233".
 */
export function usePatientLabResults(patientUuid: string, pageSize = 50): ResultsPages {
  const [savedAt, setSavedAt] = useState<Date | undefined>(undefined);
  const first = `${fhirBaseUrl}/Observation?patient=${patientUuid}&category=laboratory&_sort=-date&_count=${pageSize}&_summary=data`;
  const { data, error, isLoading, isValidating, size, setSize, mutate, updating } = useCurrentSWRInfinite<Bundle, Error>(
    (index, prev: Bundle | null) => {
      if (!patientUuid) {
        return null;
      }
      if (index === 0) {
        return first;
      }
      const next = prev?.link?.find((l) => l.relation === 'next')?.url;
      return next ? wsPath(next) : null;
    },
    (url: string) => openmrsFetch<Bundle>(url).then((r) => r.data),
    // BUG-0077: `revalidateFirstPage: false` made every revalidation (mount, focus, reconnect) reuse the cached first
    // page, so a result saved on another phone (lab tech) never showed until a reload. The first page (newest
    // results) is always asked again; only "Show more" pages stay cached. O3's SWR provider turns focus/reconnect
    // revalidation off (openmrsComponentDecorator); results are a safety read, so back in the app = ask again
    // (at most every RESULTS_FOCUS_THROTTLE_MS).
    {
      onSuccess: () => setSavedAt(new Date()),
      shouldRetryOnError: false,
      revalidateFirstPage: true,
      revalidateIfStale: true,
      revalidateOnFocus: true,
      revalidateOnReconnect: true,
      focusThrottleInterval: RESULTS_FOCUS_THROTTLE_MS,
    },
  );
  const items = data?.flatMap((b) => (b.entry ?? []).map((e) => e.resource).filter(Boolean) as Array<FhirLab>).map(mapResult);
  const last = data?.[data.length - 1];
  const hasMore = Boolean(last?.link?.some((l) => l.relation === 'next'));
  const loadMore = useCallback(() => {
    setSize(size + 1);
  }, [setSize, size]);
  const retry = useCallback(() => {
    mutate();
  }, [mutate]);
  return {
    data: items,
    total: data?.[0]?.total,
    error,
    isLoading: Boolean(patientUuid) && isLoading,
    loadingMore: isValidating && Boolean(data) && size > (data?.length ?? 0),
    refreshing: isValidating && Boolean(data) && size <= (data?.length ?? 0),
    hasMore,
    loadMore,
    retry,
    savedAt,
    updating,
  };
}

// ---------------- TASK-0030: Labs / Meds / Other ----------------

export type OrderKind = 'labs' | 'meds' | 'other';

export interface OrderKindConfig {
  testOrderTypeUuid?: string;
  drugOrderTypeUuid?: string;
  /** "Other" free-text orders use this concept (CIEL 5622) even when their order type is Test Order. */
  otherConceptUuid?: string;
}

/** Which tab an order belongs to, from its order type (config) — never from its name. */
export function orderKind(o: Pick<OrderItem, 'orderTypeUuid' | 'conceptUuid'>, cfg: OrderKindConfig): OrderKind {
  if (cfg.otherConceptUuid && o.conceptUuid === cfg.otherConceptUuid) {
    return 'other';
  }
  if (o.orderTypeUuid && o.orderTypeUuid === cfg.drugOrderTypeUuid) {
    return 'meds';
  }
  if (o.orderTypeUuid && o.orderTypeUuid === cfg.testOrderTypeUuid) {
    return 'labs';
  }
  return 'other';
}
