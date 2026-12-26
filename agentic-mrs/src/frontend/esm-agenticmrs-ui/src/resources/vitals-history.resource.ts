/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { fhirBaseUrl } from '@openmrs/esm-framework';
import type { VitalsConceptConfig } from '../config-schema';
import type { FhirObservation } from './fhir-types';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useSWRConfig } from 'swr';
import { useCurrentSWRInfinite } from './list-currency';
import { PAGE_SIZE, type PageInfo, type PagedResult, wsPath } from './paging';
import { fetchClaimingEarly } from './early-fetch';
import { RESULTS_FOCUS_THROTTLE_MS } from './chart-lists.resource';

// Vitals history (parity #3; desktop "Vitals & biometrics" table). Same FHIR search as the summary tiles and
// @openmrs/esm-patient-vitals-app: Observation?patient&code=<configured vital concepts>&_sort=-date, followed page by
// page. Values, units and the high/low flag are the server's (obs value, concept units, backend interpretation); this
// file only groups them. No clinical number lives here.

export type HistoryKey = 'bp' | Exclude<keyof VitalsConceptConfig, 'systolicBloodPressure' | 'diastolicBloodPressure'>;

/** Display order of the vital chips (BP first, as on the summary tiles). */
export const HISTORY_KEYS: Array<HistoryKey> = ['bp', 'pulse', 'temperature', 'respiratoryRate', 'oxygenSaturation', 'weight', 'height', 'bmi'];

export interface Reading {
  /** Stable row key: obs id (or the systolic obs id for BP). */
  id: string;
  /** "120/80" for BP, the stored number otherwise. */
  value: string;
  /** For the trend line only (systolic for BP). */
  num?: number;
  unit?: string;
  effective?: string;
  /** Backend interpretation codes (FHIR v3); for BP both, systolic first. */
  interpretations: Array<string>;
}

export type VitalsHistory = Partial<Record<HistoryKey, Array<Reading>>>;

const conceptOf = (o: FhirObservation) => o.code?.coding?.find((c) => !c.system)?.code;
const interp = (o?: FhirObservation) => o?.interpretation?.[0]?.coding?.[0]?.code;
const valueOf = (o?: FhirObservation) => {
  const v = o?.valueQuantity?.value;
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
};

/**
 * Groups observations (newest first, as the server sorts them) by vital. Systolic and diastolic of one reading are
 * paired by encounter, else by identical time; a lone half is shown with "–" for the missing number.
 */
export function mapVitalsHistory(obs: Array<FhirObservation>, concepts: VitalsConceptConfig): VitalsHistory {
  const byConcept = new Map<string, keyof VitalsConceptConfig>(
    (Object.entries(concepts) as Array<[keyof VitalsConceptConfig, string]>).filter(([, c]) => Boolean(c)).map(([k, c]) => [c, k]),
  );
  const out: VitalsHistory = {};
  const bp = new Map<string, { sys?: FhirObservation; dia?: FhirObservation; at?: string }>();
  const bpOrder: Array<string> = [];
  for (const o of obs) {
    const key = byConcept.get(conceptOf(o) ?? '');
    const n = valueOf(o);
    if (!key || n === undefined) {
      continue;
    }
    const effective = o.effectiveDateTime ?? o.issued;
    if (key === 'systolicBloodPressure' || key === 'diastolicBloodPressure') {
      const pairKey = o.encounter?.reference ?? `at:${effective ?? o.id}`;
      if (!bp.has(pairKey)) {
        bp.set(pairKey, { at: effective });
        bpOrder.push(pairKey);
      }
      const slot = bp.get(pairKey)!;
      if (key === 'systolicBloodPressure' && !slot.sys) {
        slot.sys = o;
      } else if (key === 'diastolicBloodPressure' && !slot.dia) {
        slot.dia = o;
      }
      continue;
    }
    (out[key] ??= []).push({
      id: o.id,
      value: String(n),
      num: n,
      unit: o.valueQuantity?.unit,
      effective,
      interpretations: [interp(o)].filter(Boolean) as Array<string>,
    });
  }
  if (bpOrder.length) {
    out.bp = bpOrder.map((k) => {
      const { sys, dia, at } = bp.get(k)!;
      return {
        id: (sys ?? dia)!.id,
        value: `${valueOf(sys) ?? '–'}/${valueOf(dia) ?? '–'}`,
        num: valueOf(sys),
        unit: sys?.valueQuantity?.unit ?? dia?.valueQuantity?.unit,
        effective: at,
        interpretations: [interp(sys), interp(dia)].filter(Boolean) as Array<string>,
      };
    });
  }
  return out;
}

export function vitalsHistoryUrl(patientUuid: string, concepts: VitalsConceptConfig): string | null {
  const codes = Object.values(concepts).filter(Boolean).join(',');
  return patientUuid && codes ? `${fhirBaseUrl}/Observation?patient=${patientUuid}&code=${codes}&_sort=-date&_count=${PAGE_SIZE}&_summary=data` : null;
}

interface FhirPage {
  total?: number;
  entry?: Array<{ resource?: FhirObservation }>;
  link?: Array<{ relation?: string; url?: string }>;
}

const fetchPage = (url: string) => fetchClaimingEarly<FhirPage>(url).then((r) => r.data);

export interface VitalsHistoryResult extends PagedResult<VitalsHistory> {
  /** Pages after the first are still coming in (shown as they arrive). */
  loadingOlder: boolean;
  /** The automatic pages (maxPages) are read and the server has more: "Show older readings" asks for one more page. */
  canShowOlder: boolean;
  showOlder: () => void;
  /** BUG-0082: the rows are from the cache and the newest page is being asked again (never read an empty cache as "none"). */
  refreshing: boolean;
  /** BUG-0082: ask the server for the newest page again ("Check again"); older pages stay cached if nothing changed. */
  refresh: () => void;
}

/** Next page (FHIR link[next]) as a same-origin /ws/ path, or null at the end. */
export function vitalsNextPage(prev: FhirPage | null | undefined): string | null {
  const next = prev?.link?.find((l) => l.relation === 'next')?.url;
  return next ? wsPath(next) : null;
}

/** Same readings on page 1 (the next link carries a new paging id on every search, so it is not compared). */
function samePage(a: FhirPage, b: FhirPage): boolean {
  return a.total === b.total && JSON.stringify(a.entry ?? []) === JSON.stringify(b.entry ?? []);
}

/**
 * TASK-0049: the readings show as soon as the first page (100 obs) arrives; the next pages follow one by one up to
 * `maxPages` (as before), each added as it comes. Past that, "Show older readings" reads one more page per tap (phone
 * first: no "open it on a computer"). Before, the screen waited for all 5 pages in a row (13 s on slow 3G for a
 * 20-year history). Same query, same rows, same order.
 *
 * BUG-0082 (BUG-0077 follow-up): `revalidateFirstPage` stays false (with true, SWR reads page 1 again for every page
 * this hook adds). Instead page 1 is asked again here: when the screen opens on a cached list (also after a save, which
 * reopens it), when the app comes back into focus or online (at most every RESULTS_FOCUS_THROTTLE_MS; O3 turns SWR's
 * own focus revalidation off) and on "Check again". Same page 1 → nothing else is read (older pages stay cached).
 * New page 1 → it replaces the cached one and the older pages are read again one by one (the server's paging snapshot
 * moved, so old page 2.. would skip or repeat readings); each URL once.
 */
export function useVitalsHistory(patientUuid: string, concepts: VitalsConceptConfig, maxPages = 5): VitalsHistoryResult {
  const first = vitalsHistoryUrl(patientUuid, concepts);
  const [savedAt, setSavedAt] = useState<Date | undefined>(undefined);
  const [extra, setExtra] = useState(0);
  const { mutate: mutateKey, cache } = useSWRConfig();
  const { data, error, isLoading, size, setSize, mutate } = useCurrentSWRInfinite<FhirPage, Error>(
    (index, prev: FhirPage | null) => (!first ? null : index === 0 ? first : vitalsNextPage(prev)),
    fetchPage,
    { onSuccess: () => setSavedAt(new Date()), shouldRetryOnError: false, revalidateFirstPage: false },
  );
  const pages = data ?? [];

  // BUG-0082: page 1 asked again, once at a time
  const dataRef = useRef(data);
  dataRef.current = data;
  const inFlight = useRef<Promise<void> | null>(null);
  const lastCheck = useRef(0);
  const [checking, setChecking] = useState(false);
  const refreshHead = useCallback((): Promise<void> => {
    if (!first) {
      return Promise.resolve();
    }
    if (inFlight.current) {
      return inFlight.current;
    }
    const cached = dataRef.current?.[0];
    lastCheck.current = Date.now();
    if (!cached) {
      // nothing loaded (first load still going, or it failed): an ordinary load
      return mutate().then(() => undefined);
    }
    setChecking(true);
    const run = (async () => {
      try {
        const fresh = await fetchPage(first);
        if (samePage(fresh, cached)) {
          setSavedAt(new Date());
          return;
        }
        // newer readings: the old older pages belong to the old paging snapshot; drop them so none is reused
        const old = dataRef.current ?? [];
        for (let i = 1; i < old.length; i++) {
          const key = vitalsNextPage(old[i - 1]);
          if (key) {
            cache.delete(key);
          }
        }
        // page 1 replaced in the page cache (so SWR does not read it again); older pages follow one by one
        await mutateKey(first, fresh, { revalidate: false });
        await setSize(1);
      } catch {
        // keep the rows on screen; savedAt still says when they were read
      } finally {
        inFlight.current = null;
        setChecking(false);
      }
    })();
    inFlight.current = run;
    return run;
  }, [first, mutate, mutateKey, cache, setSize]);

  // the screen opens on a cached list (earlier visit, other screen, after a save): ask for page 1 before painting
  useLayoutEffect(() => {
    if (first && dataRef.current?.length) {
      void refreshHead();
    }
    // only when the list (patient / concepts) changes, not on every new refreshHead
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [first]);

  // back in the app or back online: ask again, throttled
  useEffect(() => {
    if (!first) {
      return undefined;
    }
    const onBack = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return;
      }
      if (Date.now() - lastCheck.current < RESULTS_FOCUS_THROTTLE_MS) {
        return;
      }
      void refreshHead();
    };
    window.addEventListener('focus', onBack);
    window.addEventListener('online', onBack);
    document.addEventListener('visibilitychange', onBack);
    return () => {
      window.removeEventListener('focus', onBack);
      window.removeEventListener('online', onBack);
      document.removeEventListener('visibilitychange', onBack);
    };
  }, [first, refreshHead]);

  const hasNext = Boolean(vitalsNextPage(pages[pages.length - 1]));
  const want = Math.max(1, maxPages) + extra;
  // one page after another (the next link is in the page before), never more than `want`
  useEffect(() => {
    if (pages.length && pages.length === size && hasNext && size < want && !error) {
      setSize(size + 1);
    }
  }, [pages.length, size, hasNext, want, error, setSize]);
  const items = useMemo(() => pages.flatMap((b) => (b.entry ?? []).map((e) => e.resource).filter(Boolean) as Array<FhirObservation>), [pages]);
  const mapped = useMemo(() => {
    if (!pages.length) {
      return undefined;
    }
    const m = mapVitalsHistory(items, concepts);
    // the other half of the oldest blood pressure may be on the next page: hold that row back until it is read
    const oldest = m.bp?.[m.bp.length - 1];
    if (hasNext && oldest && oldest.value.includes('–')) {
      m.bp = m.bp!.slice(0, -1);
    }
    return m;
  }, [items, pages.length, concepts, hasNext]);
  const later = Boolean(pages.length && error);
  const loadingOlder = Boolean(pages.length) && hasNext && pages.length < want && !error;
  const total = pages[0]?.total;
  const page: PageInfo | undefined = pages.length
    ? {
        fetched: items.length,
        total: typeof total === 'number' ? total : undefined,
        complete: !hasNext && !later,
        capped: hasNext && !loadingOlder && !later,
        pageError: later ? error : undefined,
      }
    : undefined;
  const retry = useCallback(() => {
    mutate();
  }, [mutate]);
  const showOlder = useCallback(() => setExtra((n) => n + 1), []);
  const refresh = useCallback(() => {
    void refreshHead();
  }, [refreshHead]);
  return {
    data: mapped,
    page,
    error: pages.length ? undefined : error,
    isLoading: Boolean(first) && isLoading,
    savedAt,
    retry,
    loadingOlder,
    canShowOlder: Boolean(page?.capped),
    showOlder,
    refreshing: checking,
    refresh,
  };
}
