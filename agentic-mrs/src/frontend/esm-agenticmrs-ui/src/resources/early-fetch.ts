/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { openmrsFetch } from '../utils/server-text';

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
const early = new Map<string, { at: number; req: Promise<{ data: unknown }>; hold?: symbol }>();

const live = (have: { at: number; hold?: symbol } | undefined, now: () => number) =>
  Boolean(have && (have.hold || now() - have.at <= EARLY_TTL_MS));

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
        early.set(url, { at: now(), req: have.req });
      }
      continue;
    }
    const req = fetcher(url);
    // the claimer handles the error; this branch only keeps an unclaimed failure from being an unhandled rejection
    req.catch(() => undefined);
    early.set(url, hold ? { at: now(), req, hold } : { at: now(), req });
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
  return { ...(startedHigh.has(url) ? SAFETY_FETCH_INIT : DEFERRED_FETCH_INIT) };
}

/** openmrsFetch that first claims a request already started by `startEarly`. */
export function fetchClaimingEarly<T = unknown>(url: string): Promise<{ data: T }> {
  const claimed = takeEarly<T>(url);
  if (claimed) {
    return claimed;
  }
  const init = readFetchInit(url);
  return (init ? openmrsFetch<T>(url, init) : openmrsFetch<T>(url)) as Promise<{ data: T }>;
}

/** Tests only. */
export function resetEarlyForTests() {
  early.clear();
  lowWindow = null;
  startedHigh.clear();
}
