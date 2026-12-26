/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import useSWR, { type Key, type SWRConfiguration, type SWRResponse, unstable_serialize, useSWRConfig } from 'swr';
import useSWRInfinite, {
  type SWRInfiniteConfiguration,
  type SWRInfiniteKeyLoader,
  type SWRInfiniteResponse,
} from 'swr/infinite';

// BUG-0445: is a cached list newer than the last write that can have changed it? The answer must not depend on a caller
// remembering something, so it is kept here, next to the data:
//  - `clock` goes up by one with every confirmed write (`newWrite`);
//  - a list read is stamped with the clock at the moment it was SENT (`stamped`): an answer to a question asked before
//    the write proves nothing about it, however late it arrives;
//  - `markNotCurrent` notes the write on every cached list it can have changed. Such a list is current again only when
//    its data carries a stamp from after the write. A reload that hangs or fails never clears the mark.
// `useCurrentSWR` / `useCurrentSWRInfinite` are SWR's hooks plus `updating` (this data is older than a write).
// SEC[P4|PHI-ACCESS|SEC-1950]: the marks are module-wide and in memory only (cache keys with patient uuids, no clinical data); sign-out reloads the page and drops them. They see writes from this phone only, never another user's

let clock = 0;
const stamps = new WeakMap<object, number>();

interface Mark {
  /** The write. */
  seq: number;
  /** MARK_AFTER_MS have passed: say it on screen (a fast save must not flicker). */
  late: boolean;
}
const marks = new WeakMap<object, Map<string, Mark>>();

/** A reload quicker than this changes nothing on screen but the new rows. */
export const MARK_AFTER_MS = 500;

const listeners = new Set<() => void>();
let notifying = false;
/** After the current work: a stamp can move while React renders. */
function changed() {
  if (!notifying) {
    notifying = true;
    void Promise.resolve().then(() => {
      notifying = false;
      listeners.forEach((l) => l());
    });
  }
}
export function subscribeCurrency(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** The number of confirmed writes so far. */
export const writeClock = () => clock;
/** A write was confirmed: everything read before now may be older than it. */
export function newWrite(): number {
  clock += 1;
  changed();
  return clock;
}

const isObject = (v: unknown): v is object => typeof v === 'object' && v !== null;

/** The clock when this data was asked for (0 = not known, so older than any write). A list of pages = its oldest page. */
export function readAt(data: unknown): number {
  if (!isObject(data)) {
    return 0;
  }
  const own = stamps.get(data);
  if (own !== undefined) {
    return own;
  }
  return Array.isArray(data) && data.length ? Math.min(...data.map(readAt)) : 0;
}

/** Wraps a fetcher: its answer carries the clock of when it was sent. */
export function stamped<A extends Array<unknown>, T>(fetcher: (...args: A) => Promise<T> | T): (...args: A) => Promise<T> {
  return async (...args) => {
    const at = clock;
    const data = await fetcher(...args);
    if (isObject(data)) {
      stamps.set(data, Math.max(at, stamps.get(data) ?? 0));
    }
    return data;
  };
}

/**
 * SWR keeps the OLD object when a reload brings the same content. That content is then confirmed as of the later read, so
 * both objects get the later stamp (pages of a list one by one).
 */
function sameContent(a: unknown, b: unknown) {
  if (!isObject(a) || !isObject(b) || a === b) {
    return;
  }
  const at = Math.max(stamps.get(a) ?? 0, stamps.get(b) ?? 0);
  for (const x of [a, b]) {
    if (at > (stamps.get(x) ?? 0)) {
      stamps.set(x, at);
      changed();
    }
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    a.forEach((x, i) => sameContent(x, b[i]));
  }
}

const INFINITE = '$inf$';
interface Entry {
  _k?: unknown;
  data?: unknown;
}
interface CacheLike {
  keys(): IterableIterator<string>;
  get(key: string): unknown;
}

/** The key as our matchers know it (for SWR's infinite lists: their first page's key). */
const keyOf = (serialized: string, entry: Entry | undefined): unknown =>
  serialized.startsWith(INFINITE) ? serialized.slice(INFINITE.length) : entry?._k;

/** Notes the write on every cached list that matches. Returns the infinite lists among them (SWR's filter skips those). */
export function markNotCurrent(cache: CacheLike, match: (key: unknown) => boolean, seq: number): Array<string> {
  const mine = marks.get(cache) ?? new Map<string, Mark>();
  marks.set(cache, mine);
  const mark: Mark = { seq, late: false };
  const infinite: Array<string> = [];
  for (const k of Array.from(cache.keys())) {
    if (match(keyOf(k, cache.get(k) as Entry | undefined))) {
      // a list that is already said to be behind stays so: no gap in the words between two saves
      const before = mine.get(k);
      const waiting = Boolean(before?.late) && readAt((cache.get(k) as Entry | undefined)?.data) < before!.seq;
      mine.set(k, waiting ? { seq, late: true } : mark);
      if (k.startsWith(INFINITE)) {
        infinite.push(k);
      }
    }
  }
  setTimeout(() => {
    mark.late = true;
    changed();
  }, MARK_AFTER_MS);
  changed();
  return infinite;
}

type State = 'current' | 'reloading' | 'updating';

function stateOf(cache: object, key: string, data: unknown): State {
  if (!key || data === undefined) {
    return 'current'; // nothing old on screen: the list shows its own loading or error
  }
  const m = marks.get(cache)?.get(key);
  if (!m || readAt(data) >= m.seq) {
    return 'current';
  }
  return m.late ? 'updating' : 'reloading';
}

// ---------------- what is on screen and not current (for the line under the title, updating-strip.component.tsx) ----------------

interface Shown {
  failed: boolean;
  retry: () => void;
}
const shown = new Map<object, Shown>();
let summary: 'none' | 'updating' | 'failed' = 'none';
function summarise() {
  const all = Array.from(shown.values());
  // still being asked wins: "didn't reload" is only said when nothing is on its way any more
  summary = !all.length ? 'none' : all.every((s) => s.failed) ? 'failed' : 'updating';
  changed();
}
/** Lists on this screen that are older than a write. */
export const useScreenCurrency = () => useSyncExternalStore(subscribeCurrency, () => summary, () => summary);
export const screenIsBehind = () => summary !== 'none';
export function retryNotCurrent() {
  Array.from(shown.values()).forEach((s) => s.retry());
}

export interface Currency {
  /** This data is older than a write that can have changed it, and no newer answer has come yet. */
  updating: boolean;
  /** The same, for longer than a fast save takes: say it on screen. */
  behind: boolean;
}

function useCurrency(serializedKey: string, data: unknown, error: unknown, retry: () => void): Currency {
  const { cache } = useSWRConfig();
  const state = useSyncExternalStore<State>(
    subscribeCurrency,
    () => stateOf(cache, serializedKey, data),
    () => 'current',
  );
  const behind = state === 'updating';
  const failed = Boolean(error);
  const again = useRef(retry);
  again.current = retry;
  useEffect(() => {
    if (!behind) {
      return undefined;
    }
    const id = {};
    shown.set(id, { failed, retry: () => again.current() });
    summarise();
    return () => {
      shown.delete(id);
      summarise();
    };
  }, [behind, failed]);
  return { updating: state !== 'current', behind };
}

/** `useSWR` whose result says whether the data is older than a write from this phone. For every read of patient data. */
export function useCurrentSWR<T, E = Error, K extends Key = Key>(
  key: K,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  fetcher: (arg: any) => Promise<T>,
  options: SWRConfiguration<T, E> = {},
): SWRResponse<T, E> & Currency {
  const { compare } = useSWRConfig();
  const equal = options.compare ?? compare;
  const res = useSWR<T, E>(key, stamped(fetcher), {
    ...options,
    compare: (a, b) => {
      const same = equal(a, b);
      if (same) {
        sameContent(a, b);
      }
      return same;
    },
  });
  const currency = useCurrency(unstable_serialize(key), res.data, res.error, () => void res.mutate());
  return {
    data: res.data,
    error: res.error,
    // SWR renders again only for what was read: these two stay getters
    get isLoading() {
      return res.isLoading;
    },
    get isValidating() {
      return res.isValidating;
    },
    mutate: res.mutate,
    ...currency,
  };
}

/** The same for `useSWRInfinite`. */
export function useCurrentSWRInfinite<T, E = Error>(
  getKey: SWRInfiniteKeyLoader<T>,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  fetcher: (arg: any) => Promise<T>,
  options: SWRInfiniteConfiguration<T, E> = {},
): SWRInfiniteResponse<T, E> & Currency {
  const { compare } = useSWRConfig();
  const res = useSWRInfinite<T, E>(getKey, stamped(fetcher), {
    ...options,
    compare: (a, b) => {
      const same = compare(a, b);
      if (same) {
        sameContent(a, b);
      }
      return same;
    },
  });
  const first = unstable_serialize(getKey(0, null) as Key);
  const retry = useCallback(() => void res.mutate(), [res.mutate]);
  const currency = useCurrency(first ? `${INFINITE}${first}` : '', res.data, res.error, retry);
  return {
    data: res.data,
    error: res.error,
    get isLoading() {
      return res.isLoading;
    },
    get isValidating() {
      return res.isValidating;
    },
    mutate: res.mutate,
    size: res.size,
    setSize: res.setSize,
    ...currency,
  };
}

// ---------------- rows whose action was just saved (BUG-0447) ----------------

/** `saved` = the server confirmed it; `unsure` = its reply was lost, so it may be saved. */
export type RowWait = 'saved' | 'unsure';
const savedRows = new Map<string, { at: number; wait: RowWait }>();

/** The action on this row is (or may be) saved: not offered again until a list asked for after this moment has answered. */
export function markRowSaved(row: string, wait: RowWait = 'saved') {
  savedRows.set(row, { at: newWrite(), wait });
}

/** `listReadAt` = `readAt` of the list the row is in. Kept for the session, so leaving the screen changes nothing. */
export function rowWait(row: string, listReadAt: number | undefined): RowWait | undefined {
  const m = savedRows.get(row);
  return m && (listReadAt ?? 0) < m.at ? m.wait : undefined;
}

/** The rows of the screens that use this: one name per kind, so the chart and the ward mean the same patient. */
export const rowKey = {
  prescription: (orderUuid: string) => `rx:${orderUuid}`,
  inpatient: (patientUuid: string) => `adt:${patientUuid}`,
  queueEntry: (entryUuid: string) => `queue:${entryUuid}`,
  visit: (visitUuid: string) => `visit:${visitUuid}`,
  /** A visit was started for this patient. */
  visitOf: (patientUuid: string) => `visit-of:${patientUuid}`,
  /** Any other record whose uuid says which one it is: ended, stopped, completed, removed (`ending`). */
  record: (uuid: string) => `record:${uuid}`,
  dose: (entryKey: string) => `dose:${entryKey}`,
};

/** Renders again when a row is marked. */
export const useWriteClock = () => useSyncExternalStore(subscribeCurrency, writeClock, writeClock);

/**
 * BUG-0478: a write that ends or closes a record. Once it is confirmed the record's buttons are off (`useEnded`) until a
 * list asked for after it has answered, on every screen that shows it. A write that fails marks nothing.
 */
export async function ending<T>(uuid: string, write: Promise<T>): Promise<T> {
  const res = await write;
  markRowSaved(rowKey.record(uuid));
  return res;
}

/** `ended(uuid)`: this record was ended from here and the list (`readAt` of it) is still the old one. */
export function useEnded(listReadAt: number | undefined): (uuid: string | undefined) => RowWait | undefined {
  useWriteClock();
  return (uuid) => (uuid ? rowWait(rowKey.record(uuid), listReadAt) : undefined);
}

/** Marks lists whose own `retry` the caller runs next (mark first: the retry must be asked AFTER the mark). */
export function useMarkNotCurrent() {
  const { cache } = useSWRConfig();
  return useCallback((match: (key: unknown) => boolean) => void markNotCurrent(cache as unknown as CacheLike, match, newWrite()), [cache]);
}

/** Tests only. */
export function resetCurrencyForTests() {
  savedRows.clear();
  shown.clear();
  summary = 'none';
}
