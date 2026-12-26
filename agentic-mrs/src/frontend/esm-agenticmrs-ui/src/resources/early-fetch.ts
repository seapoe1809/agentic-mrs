/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { openmrsFetch } from '../utils/server-text';
import { writeClock } from './list-currency';

// TASK-0049: safety reads first. React runs a child's effects before its parent's, so the summary's own reads (allergies,
// critical results, active medicines, latest vitals) used to be sent AFTER every child section's read. A phone browser
// keeps at most 6 requests in flight per host on HTTP/1.1, so on a slow line allergies arrived in the 3rd wave (~6 s on
// slow 3G) behind attachments and appointments. `startEarly` sends the given GETs while the summary renders (before any
// effect), and the SWR fetchers (`useTrackedSWR`, `usePagedSWR`) take that same response instead of asking again: the
// order changes, the number of calls does not. An unclaimed response expires after EARLY_TTL_MS so a stale answer can
// never be served later (e.g. after a save + revalidate).

type Fetch = (url: string) => Promise<{ data: unknown }>;

// TASK-0056: fetch Priority Hints (`RequestInit.priority`, Fetch standard; Chromium 101+, Safari 17.2+, Firefox 132+;
// ignored elsewhere). Over HTTP/2 (ADR 0013) every read goes out at once on one connection, so the order above no longer
// holds the rest back: the server and the browser share the line by priority. The safety reads ask for `high`; while
// the summary loads (`deferOtherReads`, summary-load-phase.ts) every other read sent through `fetchClaimingEarly` asks
// for `low`. Outside that window no init is added (the browser's default for fetch()). The framework's openmrsFetch hands
// its init to window.fetch as is, so the hint reaches the browser. On HTTP/1.1 Chromium also holds `low` reads back
// while `high` ones are in flight, which keeps the TASK-0049 order.
type FetchInit = NonNullable<Parameters<typeof openmrsFetch>[1]>;
export const SAFETY_FETCH_INIT: Readonly<FetchInit> = Object.freeze({ priority: 'high' as RequestPriority });
export const DEFERRED_FETCH_INIT: Readonly<FetchInit> = Object.freeze({ priority: 'low' as RequestPriority });

/** Sends a safety read with `priority: 'high'` (a fresh init object: openmrsFetch adds headers to the one it gets). */
const safetyFetch: Fetch = (u) => openmrsFetch(u, { ...SAFETY_FETCH_INIT });

/** A started request is only handed out this long after it was sent (the hook normally claims it within a frame). */
export const EARLY_TTL_MS = 5000;

// SEC[P4|PHI-ACCESS|SEC-1200]: the early-response map is module-wide and keyed by URL only (patient uuid is in the URL, so no cross-chart mix-up), not by session user, and nothing clears it on sign-in. Sign-out reloads the page (map gone); but an in-app re-login as a different user without a reload could, for up to EARLY_TTL_MS (or while a loading shell holds it, BUG-0076; the sign-in route change releases it), be handed a response fetched under the previous session. Clear it (and the SWR cache) when the session user changes (owner: humanizer)
// BUG-0076: `hold` = started by the loading shell while the summary's code chunk downloads. A held entry does not age
// (on a 2 s RTT line the chunk alone can take longer than EARLY_TTL_MS), but only while that shell is on screen: the
// summary's own `startEarly` adopts it (normal entry, fresh EARLY_TTL_MS from the hand-over), and the shell's unmount
// discards whatever was not adopted (route changed, chunk failed). No longer fixed TTL (SEC-1200).
const early = new Map<string, { at: number; req: Promise<{ data: unknown }>; hold?: symbol; clock?: number }>();

// BUG-0445: a request sent before a write was confirmed is never handed out after it: its answer can lack that write
const live = (have: { at: number; hold?: symbol; clock?: number } | undefined, now: () => number) =>
  Boolean(have && have.clock === writeClock() && (have.hold || now() - have.at <= EARLY_TTL_MS));

/**
 * Sends each URL now (GET) unless the same URL was started less than EARLY_TTL_MS ago (or is held). Returns the URLs it
 * sent. A held entry for one of these URLs is adopted: no longer held, its EARLY_TTL_MS counts from now.
 * `hold` (loading shell only, see `holdEarly`): the entries this call creates are held by that token.
 */
export function startEarly(
  urls: Array<string | null | undefined>,
  fetcher: Fetch = safetyFetch,
  now: () => number = Date.now,
  hold?: symbol,
): Array<string> {
  const sent: Array<string> = [];
  for (const url of urls) {
    if (!url) {
      continue;
    }
    const have = early.get(url);
    if (have && live(have, now)) {
      if (have.hold && !hold) {
        // the summary took over: from now on the normal lifetime applies
        early.set(url, { at: now(), req: have.req, clock: have.clock });
      }
      continue;
    }
    const req = fetcher(url);
    // the claimer handles the error; this branch only keeps an unclaimed failure from being an unhandled rejection
    req.catch(() => undefined);
    early.set(url, { at: now(), req, clock: writeClock(), ...(hold ? { hold } : {}) });
    startedHigh.add(url);
    sent.push(url);
  }
  return sent;
}

/**
 * BUG-0076: the loading shell's early start. The returned `release` drops every entry still held by this start (the
 * summary did not adopt it); call it when the shell goes away (summary mounted, route changed).
 */
export function holdEarly(urls: Array<string | null | undefined>, fetcher?: Fetch, now?: () => number): { sent: Array<string>; release: () => void } {
  const token = Symbol('early-hold');
  const sent = startEarly(urls, fetcher, now, token);
  return {
    sent,
    release: () => {
      for (const [url, have] of Array.from(early.entries())) {
        if (have.hold === token) {
          early.delete(url);
        }
      }
    },
  };
}

/** The response started for this URL, once (removed on read); undefined when none or older than EARLY_TTL_MS. */
export function takeEarly<T = unknown>(url: string, now: () => number = Date.now): Promise<{ data: T }> | undefined {
  const have = early.get(url);
  if (!have) {
    return undefined;
  }
  early.delete(url);
  return live(have, now) ? (have.req as Promise<{ data: T }>) : undefined;
}

// TASK-0056: the summary's "others low" window. `owner` = the patient whose summary is loading; `until` = when it ends
// (Infinity while step 3 has not started). URLs sent by `startEarly` stay `high` if a hook has to send them again inside
// the window (expired or revalidated). Module-wide like `early`; one summary is on screen at a time. Cleared when the
// window ends (bounded: at most one summary's step-1 URLs per open).
let lowWindow: { owner: string; until: number } | null = null;
const startedHigh = new Set<string>();

/**
 * Opens (or moves the end of) the window in which reads sent through `fetchClaimingEarly` ask for `priority: 'low'`.
 * Called during the summary's render (before any child effect sends a read). A new owner starts a fresh window.
 */
export function deferOtherReads(owner: string, until: number) {
  if (!owner) {
    return;
  }
  // `startedHigh` is not cleared here: the summary (and the loading shell before it) start the safety reads in render
  // just before the window opens. URLs carry the patient uuid, so another patient's entries never match.
  lowWindow = { owner, until };
}

/** Closes the window if `owner` still has it (summary unmounted or patient changed). */
export function endDeferOtherReads(owner: string) {
  if (lowWindow?.owner === owner) {
    lowWindow = null;
    startedHigh.clear();
  }
  if (highPrefixes?.owner === owner) {
    highPrefixes = null;
  }
  if (lowGate?.owner === owner) {
    // BUG-0106: reads still waiting go out now (without a hint: the window is closed)
    lowGate.release();
    lowGate = null;
  }
}

/** The window now: who has it and until when (null = none). */
export function deferWindow(): Readonly<{ owner: string; until: number }> | null {
  return lowWindow;
}

/** The init to send a non-claimed read with now: undefined outside the window (no hint, call unchanged). */
export function readFetchInit(url: string, now: () => number = Date.now): FetchInit | undefined {
  if (!lowWindow || now() > lowWindow.until) {
    return undefined;
  }
  const high = startedHigh.has(url) || (highPrefixes?.owner === lowWindow.owner && highPrefixes.prefixes.some((p) => url.startsWith(p)));
  return { ...(high ? SAFETY_FETCH_INIT : DEFERRED_FETCH_INIT) };
}

// BUG-0160: a sheet the user was sent to (`summary?open=visit-summary`) sends its own reads when it mounts, inside the
// summary's window, so they went `low` and, on HTTP/1.1, queued behind the summary's section reads sent at mount (the
// sheet's content showed at ~11 s on slow 3G). Reads whose URL starts with one of these prefixes are sent `high` (and
// never wait for the HTTP/2 gate). Same reads, same count; only their place in the browser's queue. Per owner; cleared
// with the window.
let highPrefixes: { owner: string; prefixes: ReadonlyArray<string> } | null = null;

/** BUG-0160: inside `owner`'s window, reads under these URL prefixes ask for `priority: 'high'` (replaces the last call). */
export function preferHighReads(owner: string, prefixes: ReadonlyArray<string>) {
  if (!owner) {
    return;
  }
  const same = highPrefixes?.owner === owner && highPrefixes.prefixes.length === prefixes.length && prefixes.every((p, i) => highPrefixes?.prefixes[i] === p);
  if (!same) {
    highPrefixes = prefixes.length ? { owner, prefixes: [...prefixes] } : null;
  }
}

/** The request `startEarly` sent for this URL, if still unclaimed (not removed; for `holdLowReadsUntil`). */
export function peekEarly(url: string | null | undefined): Promise<{ data: unknown }> | undefined {
  return url ? early.get(url)?.req : undefined;
}

// BUG-0106: over HTTP/2 a `low` hint is not enough. Chromium only holds `low` requests back on HTTP/1.1; on one HTTP/2
// connection the 6 reads the summary's sections send at mount (flowsheet, programs, guardian relationship, visit types,
// queue list, ...) go out with the safety reads and share the line (nginx does not reorder HTTP/2 responses by
// priority), so allergies showed ~0.33 s later than over HTTP/1.1. While the summary's window is open, a read that would
// go `low` now waits until the strip's reads (patient, allergies + status, critical results + acks, medicines) have
// answered (data or error), at most LOW_GATE_MAX_MS, and is then sent `low` as before. Same reads, same count; only
// when they leave. HTTP/1.1 keeps the browser's own queueing (no wait added there).
/** Longest a deferred read waits for the strip's reads (a hung safety read never holds the rest back for long). */
export const LOW_GATE_MAX_MS = 3000;

type LowGate = { owner: string; open: boolean; ready: Promise<void>; release: () => void };
let lowGate: LowGate | null = null;

/**
 * True unless the page itself came over HTTP/1.x (`nextHopProtocol` of the navigation entry; the app and its API share
 * the gateway). Unknown (older Safari reports '') counts as multiplexed: waiting is then the safe side for the strip.
 */
export function lineIsMultiplexed(): boolean {
  try {
    const nav = (typeof performance !== 'undefined' && performance.getEntriesByType?.('navigation')?.[0]) as
      | { nextHopProtocol?: string }
      | undefined;
    return !/^http\/1/i.test(nav?.nextHopProtocol ?? '');
  } catch {
    return true;
  }
}

/**
 * Holds the window's `low` reads until every promise in `waitFor` has settled, or `maxMs`. Nothing to wait for, or an
 * HTTP/1.x line: no gate. A new call replaces the previous gate (which is released).
 */
export function holdLowReadsUntil(
  owner: string,
  waitFor: Array<Promise<unknown> | null | undefined>,
  maxMs: number = LOW_GATE_MAX_MS,
  multiplexed: boolean = lineIsMultiplexed(),
) {
  const pending = waitFor.filter((p): p is Promise<unknown> => Boolean(p));
  if (!owner || !pending.length || !multiplexed) {
    return;
  }
  lowGate?.release();
  let resolve: () => void = () => undefined;
  const ready = new Promise<void>((r) => {
    resolve = r;
  });
  let id: ReturnType<typeof setTimeout> | undefined;
  const gate: LowGate = {
    owner,
    open: true,
    ready,
    release: () => {
      gate.open = false;
      if (id !== undefined) {
        clearTimeout(id);
      }
      resolve();
    },
  };
  id = setTimeout(gate.release, maxMs);
  void Promise.all(pending.map((p) => p.then(() => undefined, () => undefined))).then(gate.release);
  lowGate = gate;
}

// BUG-0106 remainder / BUG-0140 (2026-12-18): over HTTP/2 the other step-1 reads (flags, vitals, problems, visit, the
// dock's queue read, the flowsheet tiles) went out with the strip's reads and shared the line, so on a slow line the
// strip (allergies) showed ~0.15 s later than over HTTP/1.1, where those reads wait for the 2nd wave of 6. Holding them
// until the strip answers would cost a full round trip (vitals +2 s on slow 3G, BUG-0140). Instead they leave
// STEP_ONE_REST_DELAY_MS after the strip's reads: their answers then arrive just after the strip's instead of among
// them. Only on a multiplexed AND slow line (Network Information API: effectiveType below '4g'); elsewhere no delay.
/** How long the rest of step 1 waits after the strip's reads on a slow multiplexed line. */
export const STEP_ONE_REST_DELAY_MS = 400;

/** True when the browser reports a slow line (effectiveType 'slow-2g' / '2g' / '3g'). Unknown (no API): false. */
export function lineIsSlow(): boolean {
  try {
    const c = typeof navigator === 'undefined' ? undefined : (navigator as Navigator & { connection?: { effectiveType?: string } }).connection;
    return Boolean(c?.effectiveType && c.effectiveType !== '4g');
  } catch {
    return false;
  }
}

/**
 * The step-1 fetcher: `first` URLs at once (high), every other URL STEP_ONE_REST_DELAY_MS later (high) when `stagger`.
 * The request is registered at once (startEarly keeps the promise), so a hook that renders before it leaves still
 * claims it: never a second call.
 */
export function staggeredSafetyFetch(
  first: ReadonlyArray<string>,
  delayMs: number = STEP_ONE_REST_DELAY_MS,
  stagger: boolean = lineIsMultiplexed() && lineIsSlow(),
): Fetch {
  if (!stagger || delayMs <= 0) {
    return safetyFetch;
  }
  const firstSet = new Set(first);
  return (u) => (firstSet.has(u) ? safetyFetch(u) : new Promise<void>((r) => setTimeout(r, delayMs)).then(() => safetyFetch(u)));
}

/**
 * BUG-0160 (2026-12-18d): the step-1 fetcher for a visit / discharge summary link on HTTP/1.x: `first` URLs at once
 * (high), every other URL (high) once `until` has settled. Registered at once like `staggeredSafetyFetch`, so a hook
 * that renders before it leaves still claims it (never a second call).
 */
export function heldSafetyFetch(first: ReadonlyArray<string>, until: Promise<unknown>): Fetch {
  const firstSet = new Set(first);
  const after = until.then(
    () => undefined,
    () => undefined,
  );
  return (u) => (firstSet.has(u) ? safetyFetch(u) : after.then(() => safetyFetch(u)));
}

/** Is a gate holding `low` reads now (tests, diagnostics)? */
export function lowReadsHeld(): boolean {
  return Boolean(lowGate?.open && lowWindow?.owner === lowGate.owner);
}

/** openmrsFetch that first claims a request already started by `startEarly`. */
export function fetchClaimingEarly<T = unknown>(url: string): Promise<{ data: T }> {
  const claimed = takeEarly<T>(url);
  if (claimed) {
    return claimed;
  }
  const send = () => {
    const init = readFetchInit(url);
    return (init ? openmrsFetch<T>(url, init) : openmrsFetch<T>(url)) as Promise<{ data: T }>;
  };
  const gate = lowGate;
  if (gate && lowReadsHeld() && readFetchInit(url)?.priority === 'low') {
    // BUG-0106: sent once the strip's reads have answered (the hint is read again then: the window may have ended)
    return gate.ready.then(send);
  }
  return send();
}

/** Tests only. */
export function resetEarlyForTests() {
  early.clear();
  lowWindow = null;
  highPrefixes = null;
  startedHigh.clear();
  lowGate?.release();
  lowGate = null;
}
