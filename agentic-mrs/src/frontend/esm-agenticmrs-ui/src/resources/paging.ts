/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useCallback, useState } from 'react';
import { fetchClaimingEarly } from './early-fetch';
import { readAt, useCurrentSWR } from './list-currency';
import { type TrackedResult, emptyAndBehind } from './use-tracked-swr';

// Paging for every list (TASK-0015 W-01/W-02, docs/schema/connections.md F-2). The server silently stops a REST list
// at 50 rows (no &limit=) or 100 (with it) and a FHIR search at _count=100; more rows come only through the
// "next" link. These helpers follow that link page by page and REPORT what they did, so a screen can say
// "Checked 340 results" or "Showing the first 500" instead of silently showing a partial list.

/** Page size we ask for (the server's absolute maximum for REST and FHIR). */
export const PAGE_SIZE = 100;

export interface PageInfo {
  /** Rows actually received. */
  fetched: number;
  /** Server total when it reports one (FHIR Bundle.total, REST totalCount). */
  total?: number;
  /** Every page was read: no next link left and nothing missing against the total. */
  complete: boolean;
  /** Stopped at the page cap while the server still had more. */
  capped: boolean;
  /** A later page failed after the first page loaded (the rows so far are kept). */
  pageError?: Error;
}

/**
 * Next-page links come back absolute, with the server's own host (http://localhost/openmrs/ws/...). Keep the
 * path from /ws/ on so openmrsFetch adds this app's base: same origin, same session cookie.
 */
export function wsPath(url: string): string {
  const i = url.indexOf('/ws/');
  return i >= 0 ? url.slice(i) : url;
}

interface FhirPage<R> {
  total?: number;
  entry?: Array<{ resource?: R }>;
  link?: Array<{ relation?: string; url?: string }>;
}

interface RestPage<R> {
  results?: Array<R>;
  totalCount?: number;
  links?: Array<{ rel?: string; uri?: string }>;
}

type Fetch = (url: string) => Promise<{ data: unknown }>;
// TASK-0049: the first page may already be on its way (early-fetch.ts, summary safety reads)
const defaultFetch: Fetch = (url) => fetchClaimingEarly(url);

async function walk<R>(
  firstUrl: string,
  maxPages: number,
  readPage: (raw: unknown) => { items: Array<R>; next?: string; total?: number },
  fetcher: Fetch,
): Promise<{ items: Array<R>; page: PageInfo }> {
  const items: Array<R> = [];
  let total: number | undefined;
  let url: string | undefined = firstUrl;
  let pages = 0;
  let pageError: Error | undefined;
  while (url && pages < Math.max(1, maxPages)) {
    let raw: unknown;
    try {
      raw = (await fetcher(url)).data;
    } catch (e) {
      if (pages === 0) {
        throw e; // nothing loaded: the screen shows its normal error state
      }
      pageError = e instanceof Error ? e : new Error(String(e));
      break;
    }
    pages += 1;
    const p = readPage(raw);
    items.push(...p.items);
    total = p.total ?? total;
    url = p.next ? wsPath(p.next) : undefined;
  }
  const capped = !pageError && Boolean(url);
  const complete = !pageError && !capped && (total === undefined || items.length >= total);
  return { items, page: { fetched: items.length, total, complete, capped, pageError } };
}

/** Follow FHIR Bundle link[relation=next] up to maxPages. */
export function fetchFhirPages<R>(url: string, maxPages: number, fetcher: Fetch = defaultFetch) {
  return walk<R>(
    url,
    maxPages,
    (raw) => {
      const b = (raw ?? {}) as FhirPage<R>;
      return {
        items: (b.entry ?? []).map((e) => e.resource).filter(Boolean) as Array<R>,
        next: b.link?.find((l) => l.relation === 'next')?.url,
        total: typeof b.total === 'number' ? b.total : undefined,
      };
    },
    fetcher,
  );
}

/** Follow REST links[rel=next] up to maxPages. */
export function fetchRestPages<R>(url: string, maxPages: number, fetcher: Fetch = defaultFetch) {
  return walk<R>(
    url,
    maxPages,
    (raw) => {
      const b = (raw ?? {}) as RestPage<R>;
      return {
        items: b.results ?? [],
        next: b.links?.find((l) => l.rel === 'next')?.uri,
        total: typeof b.totalCount === 'number' ? b.totalCount : undefined,
      };
    },
    fetcher,
  );
}

/** SWR key of a paged list (exported so a caller can look it up in the SWR cache, TASK-0049). */
export const pagedKey = (kind: 'fhir' | 'rest', maxPages: number, url: string) => ['amrs-paged', kind, maxPages, url];

export interface PagedResult<T> extends TrackedResult<T> {
  page?: PageInfo;
}

/**
 * SWR over a paged list: same contract as useTrackedSWR plus `page` (how many rows, complete or not).
 * The first page failing is an ordinary error; a later page failing keeps the rows and sets page.pageError.
 */
export function usePagedSWR<R, T>(
  url: string | null,
  kind: 'fhir' | 'rest',
  maxPages: number,
  map: (items: Array<R>) => T,
): PagedResult<T> {
  const [savedAt, setSavedAt] = useState<Date | undefined>(undefined);
  const { data, error, isLoading, mutate, updating, behind } = useCurrentSWR<{ items: Array<R>; page: PageInfo }, Error>(
    url ? pagedKey(kind, maxPages, url) : null,
    () => (kind === 'fhir' ? fetchFhirPages<R>(url!, maxPages) : fetchRestPages<R>(url!, maxPages)),
    { onSuccess: () => setSavedAt(new Date()), shouldRetryOnError: false },
  );
  const retry = useCallback(() => {
    mutate();
  }, [mutate]);
  const mapped = data ? map(data.items) : undefined;
  const unknown = emptyAndBehind(behind, mapped);
  return {
    data: unknown ? undefined : mapped,
    page: data?.page,
    error,
    isLoading: Boolean(url) && (isLoading || (unknown && !error)),
    savedAt,
    retry,
    updating,
    behind,
    readAt: readAt(data),
  };
}
