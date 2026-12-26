/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { restBaseUrl } from '@openmrs/esm-framework';
import type { AgenticConfig } from '../config-schema';
import {
  deferOtherReads,
  deferWindow,
  endDeferOtherReads,
  heldSafetyFetch,
  holdLowReadsUntil,
  lineIsMultiplexed,
  peekEarly,
  staggeredSafetyFetch,
  startEarly,
} from '../resources/early-fetch';
import { preloadPatientRead } from '../resources/patient-preload';
import { criticalAcksUrl } from '../resources/results.resource';
import { allergyStatusUrl } from '../resources/allergies.resource';
import { conditionListUrl } from '../resources/conditions.resource';
import { pagedKey } from '../resources/paging';
import { patientQueueEntriesUrl } from '../resources/queue.resource';
import {
  activeMedicationsUrl,
  activeVisitUrl,
  allergiesUrl,
  criticalResultsUrl,
  latestVitalsUrl,
  patientFlagsUrl,
} from '../resources/patient-summary.resource';

// TASK-0049: the summary loads in three steps so the safety facts are never queued behind below-the-fold reads.
//  1. safety: patient, allergies (+ status), critical results / latest labs, flags, active medicines, latest vitals,
//     problems, active visit; then the dock's last fact, the queue entries (BUG-0093). Always loaded at once (never
//     gated).
//  2. `secondary`: the rest of the first screen: inpatient line, photo, the medicine dosing lines and the
//     last medicine review. Starts when step 1 has answered (data or error), or after SECONDARY_AFTER_MS.
//  3. `later`: everything below the fold: immunizations, notes, episodes' links, records, appointments, contact,
//     the care plan's orders and the clinicians seen. Starts LATER_AFTER_MS after step 2, so step 2's requests are
//     ahead of them in the browser's queue.
// Nothing is skipped: every section still loads by itself and shows its skeleton until then. A deep link to a section
// (#immunizations, #episodes, ...) loads everything at once; a sheet opened by ?open= first lets the sheet's code arrive
// (BUG-0094: steps 2 and 3 wait until the sheet is on screen, at most SECONDARY_AFTER_MS), then loads everything. Outside the summary the
// context default is "all on", so the same sections elsewhere load as before.

export const SECONDARY_AFTER_MS = 6000;
export const LATER_AFTER_MS = 1000;
/**
 * TASK-0056: the summary's other reads ask for `priority: 'low'` from its first render until this long after step 3
 * started (step 3's hooks send their reads in the commit right after; the margin covers a slow phone). Then no hint.
 */
export const DEFER_TAIL_MS = 2000;

export interface SummaryLoadPhase {
  secondary: boolean;
  later: boolean;
}

export const SummaryLoadPhaseContext = createContext<SummaryLoadPhase>({ secondary: true, later: true });

/** What a summary section may load now (always true outside the summary). */
export const useSummaryLoadPhase = () => useContext(SummaryLoadPhaseContext);

/** Answered = has data, or failed (an error must not hold the rest of the page back). */
export function answered(r: { data?: unknown; error?: unknown } | undefined): boolean {
  return Boolean(r && (r.data !== undefined || r.error));
}

/** Settled = answered, or nothing to wait for (no read for this patient: SWR key null, so not loading). */
export function settled(r: { data?: unknown; error?: unknown; isLoading?: boolean } | undefined): boolean {
  return answered(r) || !r?.isLoading;
}

/**
 * BUG-0090: once a read has given data for this patient, keep showing that data while SWR has none for a moment (a key
 * that changes back and forth, the vitals $lastn fallback switching to its second read, a revalidation of a hook that
 * maps `undefined` while it reloads). Data only: an error is never kept, so "Try again" still shows its skeleton.
 * Per patient: another patient's data is never returned.
 */
export function useLastAnswered<R extends { data?: unknown; error?: unknown; isLoading?: boolean; retry?: () => void }>(r: R, patientUuid: string): R {
  const kept = useRef<{ for: string; r: R } | null>(null);
  if (r.data !== undefined) {
    kept.current = { for: patientUuid, r };
    return r;
  }
  if ((r as { updating?: boolean }).updating) {
    return r; // BUG-0445: an empty list behind a write is loading; the old "none" is not brought back
  }
  if (!r.error && kept.current && kept.current.for === patientUuid && patientUuid) {
    return { ...kept.current.r, isLoading: false, retry: r.retry ?? kept.current.r.retry } as R;
  }
  return r;
}

/**
 * BUG-0087 (layout shift): what is under the safety strip is shown in parts ("slots"), top to bottom. A slot is in the
 * layout (`display: contents`) only once the strip above it and its own first-screen reads are final, and only after
 * every slot above it is shown; until then it is mounted (its reads run) but `display: none`. Elements that appear do
 * not count as a layout shift; elements that move do, so a slot never appears while something above it can still change
 * height. Round 3 (orchestrator, 2026-12-16): medicines are safety information, so they no longer wait for vitals,
 * problems, the visit, programs, episodes, the queue or a child's guardian:
 *  - `meds`: the strip is decided (patient, allergies + status, critical results + their acknowledgements) and the
 *    medicines read answered. Patient flags are not waited for: their row is reserved at the end of the strip
 *    ("Checking patient flags…") and, once a slot is shown, stays as "No patient flags" when there are none.
 *  - `vitals`: the latest vitals and the flowsheet tiles in the same card.
 *  - `lists`: growth (children), latest labs (same read as the critical results), problems.
 *  - `rest`: the context card (visit, queue, episodes, inpatient stay, problems / programs line, guardian) and
 *    everything below the fold. Its late lines push only what is under it.
 * Latched per patient (a revalidation never hides a slot again). A deep link (`#section`, `?open=`) shows every slot at
 * once, when all of them are ready, so the page can scroll to its target after the layout has settled (BUG-0092). A read
 * that hangs never hides anything for long: every slot shows after HOLD_BELOW_MAX_MS whatever is still loading.
 */
export const HOLD_BELOW_MAX_MS = SECONDARY_AFTER_MS;
export const BELOW_SLOTS = ['meds', 'vitals', 'lists', 'rest'] as const;
export type BelowSlot = (typeof BELOW_SLOTS)[number];

/** True `ms` after the first render for this key (latched; a new key starts again). */
export function useAfterMs(key: string, ms: number): boolean {
  const [doneFor, setDoneFor] = useState<string | null>(null);
  const done = doneFor === key;
  useEffect(() => {
    if (done) {
      return;
    }
    const id = setTimeout(() => setDoneFor(key), ms);
    return () => clearTimeout(id);
  }, [done, key, ms]);
  return done;
}

/**
 * BUG-0142: the slot a `#section` deep link points into. A deep link holds the slots down to and including that one
 * and shows them together (then scrolls); the slots under the target then show in order as on a normal open (they
 * appear below the target, so nothing it shows moves). Unknown sections, `?open=` sheets: 'rest' (all at once).
 */
export function deepLinkSlot(hash: string): BelowSlot {
  const key = decodeURIComponent(hash.replace(/^#/, ''));
  if (key === 'meds') {
    return 'meds';
  }
  if (key === 'vitals') {
    return 'vitals';
  }
  if (key === 'labs' || key === 'conditions' || key === 'growth') {
    return 'lists';
  }
  return 'rest';
}

/**
 * How many slots a page may show now: ready ones in order (normal). Deep link (`all` = true, or the target's slot):
 * none until every slot down to the target is ready, then those together, then the rest in order.
 */
export function slotsToShow(ready: Record<BelowSlot, boolean>, all: boolean | BelowSlot): number {
  const firstNotReady = BELOW_SLOTS.findIndex((s) => !ready[s]);
  const prefix = firstNotReady === -1 ? BELOW_SLOTS.length : firstNotReady;
  if (!all) {
    return prefix;
  }
  const need = all === true ? BELOW_SLOTS.length : BELOW_SLOTS.indexOf(all) + 1;
  return prefix >= need ? prefix : 0;
}

/**
 * Number of slots shown (0..BELOW_SLOTS.length), latched per patient; all after HOLD_BELOW_MAX_MS.
 * BUG-0160 (2026-12-18d): `capPaused` (a sheet opened by `?open=` covers the page): the cap does not show slots whose
 * reads are still out. Shown at the cap, such a slot changed height under the sheet when its read answered (in-app
 * `?open=visit-summary` on :80: CLS 0.15-0.17). Once the sheet is closed the cap applies again (at once if it passed).
 */
export function useBelowStripSlots(
  patientUuid: string,
  ready: Record<BelowSlot, boolean>,
  all: boolean | BelowSlot,
  capPaused = false,
): number {
  const [kept, setKept] = useState<{ for: string; n: number }>({ for: patientUuid, n: 0 });
  const timedOut = useAfterMs(patientUuid, HOLD_BELOW_MAX_MS) && !capPaused;
  const before = kept.for === patientUuid ? kept.n : 0;
  const n = timedOut ? BELOW_SLOTS.length : Math.max(before, slotsToShow(ready, all));
  useEffect(() => {
    if (n !== before || kept.for !== patientUuid) {
      setKept({ for: patientUuid, n });
    }
  }, [n, before, kept.for, patientUuid]);
  return n;
}

/**
 * Latches the two steps on (they never switch off for this patient; a new patient starts again).
 * `all` = load everything at once (deep link to a lower section, a sheet opened by ?open=).
 */
export function useSummaryLoadSteps(patientUuid: string, safetyAnswered: boolean, all: boolean): SummaryLoadPhase {
  const [state, setState] = useState<{ for: string; secondary: boolean; later: boolean }>({ for: patientUuid, secondary: all, later: all });
  const cur = state.for === patientUuid ? state : { for: patientUuid, secondary: all, later: all };
  const secondary = cur.secondary || all || safetyAnswered;
  const later = cur.later || all;

  // TASK-0056: open the "others low" window in render, before any child effect sends a read (early-fetch.ts). While
  // step 3 has not started it has no end; once it has, it ends DEFER_TAIL_MS later (set once, not moved by re-renders).
  if (patientUuid) {
    const w = deferWindow();
    if (!later) {
      if (w?.owner !== patientUuid || w.until !== Infinity) {
        deferOtherReads(patientUuid, Infinity);
      }
    } else if (w?.owner !== patientUuid || w.until === Infinity) {
      deferOtherReads(patientUuid, Date.now() + DEFER_TAIL_MS);
    }
  }
  useEffect(() => () => endDeferOtherReads(patientUuid), [patientUuid]);

  useEffect(() => {
    if (cur.secondary && cur.later) {
      return;
    }
    if (secondary !== cur.secondary || state.for !== patientUuid) {
      setState({ for: patientUuid, secondary, later });
    }
  }, [patientUuid, secondary, later, cur.secondary, cur.later, state.for]);

  // step 2 fallback: a safety read that hangs must not hold the rest of the page forever
  useEffect(() => {
    if (secondary) {
      return;
    }
    const id = setTimeout(() => setState({ for: patientUuid, secondary: true, later: false }), SECONDARY_AFTER_MS);
    return () => clearTimeout(id);
  }, [secondary, patientUuid]);

  // step 3: LATER_AFTER_MS after step 2 started
  useEffect(() => {
    if (!secondary || later) {
      return;
    }
    const id = setTimeout(() => setState({ for: patientUuid, secondary: true, later: true }), LATER_AFTER_MS);
    return () => clearTimeout(id);
  }, [secondary, later, patientUuid]);

  return { secondary, later };
}

/**
 * Step 1 reads to send before any section renders (resources/early-fetch.ts), in priority order: allergies first.
 * Same URLs / SWR keys as the hooks that claim them; only those not in the SWR cache yet (`isCold(key)`), so a return
 * to a patient already open is not asked twice.
 */
/**
 * "Cold" for an early start: no data in the SWR cache and not already in flight (e.g. the loading shell's banner reads
 * allergies for its chip): an in-flight read is not sent a second time.
 */
export function swrCold(cache: { get: (key: string) => unknown }, serialize: (key: unknown) => string) {
  return (key: unknown) => {
    const entry = cache.get(serialize(key)) as { data?: unknown; isLoading?: boolean; isValidating?: boolean } | undefined;
    return entry?.data === undefined && !entry?.isLoading && !entry?.isValidating;
  };
}

export function safetyReadsToStart(
  patientUuid: string,
  config: Pick<AgenticConfig, 'criticalResultsLookbackCount' | 'vitals' | 'paging'>,
  isCold: (swrKey: unknown) => boolean,
): Array<string> {
  if (!patientUuid) {
    return [];
  }
  const meds = activeMedicationsUrl(patientUuid);
  const plain = (u: string | null) => (u && isCold(u) ? u : null);
  return [
    plain(allergiesUrl(patientUuid)),
    plain(allergyStatusUrl(patientUuid)),
    plain(criticalResultsUrl(patientUuid, config.criticalResultsLookbackCount)),
    // a paged list: its SWR key is the page key, the first page's URL is what is sent
    isCold(pagedKey('fhir', config.paging?.listMaxPages ?? 5, meds)) ? meds : null,
    plain(patientFlagsUrl(patientUuid)),
    plain(latestVitalsUrl(patientUuid, config.vitals)),
    plain(conditionListUrl(patientUuid)),
    plain(activeVisitUrl(patientUuid)),
  ].filter((u): u is string => Boolean(u));
}

/**
 * BUG-0093: step 1 = the 8 safety reads (in that order, first), then the reads only the bottom action dock still needs:
 * the queue entries ("Send to…" / "Add to queue"). The visit is already a safety read. The queue read used to start in
 * step 2 and answered at ~6.3 s on slow 3G, after the dock's fallback (BUG-0091) had painted, so the dock changed
 * 0.3 s after paint. Same URL / SWR key as `usePatientQueueEntries`, so the hook claims it (one call).
 */
export function stepOneReadsToStart(
  patientUuid: string,
  config: Pick<AgenticConfig, 'criticalResultsLookbackCount' | 'vitals' | 'paging'> & Partial<Pick<AgenticConfig, 'criticalAck'>>,
  isCold: (swrKey: unknown) => boolean,
  opts: StepOneOptions = {},
): Array<string> {
  if (!patientUuid) {
    return [];
  }
  const queue = patientQueueEntriesUrl(patientUuid);
  const plain = safetyReadsToStart(patientUuid, config, isCold);
  // BUG-0160: a visit / discharge summary opened by ?open= needs the active visit before it can send its own reads, so
  // that read goes right after the strip's (allergies, critical results, medicines, acks): never ahead of a strip read
  const visitUrl = activeVisitUrl(patientUuid);
  const safety = opts.visitEarly && plain.includes(visitUrl) ? plain.filter((u) => u !== visitUrl) : plain;
  // VERIFY12 CritK / BUG-0106: the critical-result acknowledgements decide what the strip shows for a patient with a
  // critical result, and the medicines slot waits for the strip, so they are a safety read too: sent high, right after
  // the medicines (on HTTP/1.1 still in the first 6 with the Patient read, allergies + status, critical results, medicines)
  const acks = criticalAcksUrl(patientUuid, config.criticalAck?.path);
  const afterMeds = safety.indexOf(activeMedicationsUrl(patientUuid)) + 1 || Math.min(safety.length, 3);
  const withAcks = acks && isCold(acks) ? [...safety.slice(0, afterMeds), acks, ...safety.slice(afterMeds)] : safety;
  const visitAt = withAcks.indexOf(acks ?? '') + 1 || afterMeds;
  const ordered = safety === plain ? withAcks : [...withAcks.slice(0, visitAt), visitUrl, ...withAcks.slice(visitAt)];
  return [...ordered, ...(isCold(queue) ? [queue] : [])];
}

/** How step 1 is ordered for this open. */
export interface StepOneOptions {
  /** BUG-0160: `?open=visit-summary` / `discharge-summary`: the active visit right after the strip's reads. */
  visitEarly?: boolean;
  /** The page's line is multiplexed (HTTP/2+); default `lineIsMultiplexed()`. Tests set it. */
  multiplexed?: boolean;
}

/**
 * BUG-0160 (2026-12-18d): on HTTP/1.x (6 connections per host) a visit / discharge summary link holds the rest of
 * step 1 (vitals, problems, the dock's queue read, the flowsheet tiles) and every `low` read of the summary until the
 * sheet has sent its own reads (`releaseSheetFirst`), at most this long. The strip's reads (patient, allergies + status,
 * critical results + acks, medicines), the patient flags and the active visit are never held. Without it the held reads
 * took the connections the strip's reads freed (~4.3 s on slow 3G), so the sheet's 3 reads waited for the next round
 * (sent 4.8 s, answered 8.4-8.7 s; VERIFY22). With it they go out on free connections as soon as the visit is known.
 */
export const SHEET_FIRST_MAX_MS = SECONDARY_AFTER_MS;

let sheetFirst: { owner: string; ready: Promise<void>; release: () => void } | null = null;

function holdForSheet(owner: string, maxMs: number): Promise<void> {
  sheetFirst?.release();
  let resolve: () => void = () => undefined;
  const ready = new Promise<void>((r) => {
    resolve = r;
  });
  const gate = {
    owner,
    ready,
    release: () => {
      clearTimeout(id);
      if (sheetFirst === gate) {
        sheetFirst = null;
      }
      resolve();
    },
  };
  const id = setTimeout(gate.release, maxMs);
  sheetFirst = gate;
  return ready;
}

/** BUG-0160: the sheet has sent its own reads (or will not come): what step 1 held for `owner` goes out now. */
export function releaseSheetFirst(owner: string): void {
  if (sheetFirst && sheetFirst.owner === owner) {
    sheetFirst.release();
  }
}

/** BUG-0160: is step 1 holding reads for an `?open=` sheet now (tests, diagnostics)? */
export function sheetFirstHeld(owner?: string): boolean {
  return Boolean(sheetFirst && (owner === undefined || sheetFirst.owner === owner));
}

/** BUG-0160: the `?open=` sheets that wait for the active visit before they can send their own reads. */
export function openNeedsVisitEarly(open: string | null | undefined): boolean {
  return open === 'visit-summary' || open === 'discharge-summary';
}

/**
 * BUG-0160: the reads a visit / discharge summary sends when it mounts (the visit document and its diagnoses, both
 * `visit/<uuid>?…`, and the signed-in prescriber's provider record), as URL prefixes for `preferHighReads`.
 */
export function openSheetReadPrefixes(visitUuid: string | undefined, providerUuid: string | undefined): Array<string> {
  return [visitUuid ? `${restBaseUrl}/visit/${visitUuid}?` : '', providerUuid ? `${restBaseUrl}/provider/${providerUuid}?` : ''].filter(Boolean);
}

/**
 * The reads the strip (and so the medicines slot) waits for: patient, allergies + status, critical results + acks,
 * medicines. BUG-0106: the summary's deferred reads wait for these (holdLowReadsUntil).
 */
export function stripReadUrls(
  patientUuid: string,
  config: Pick<AgenticConfig, 'criticalResultsLookbackCount'> & Partial<Pick<AgenticConfig, 'criticalAck'>>,
): Array<string> {
  if (!patientUuid) {
    return [];
  }
  return [
    allergiesUrl(patientUuid),
    allergyStatusUrl(patientUuid),
    criticalResultsUrl(patientUuid, config.criticalResultsLookbackCount),
    criticalAcksUrl(patientUuid, config.criticalAck?.path),
    activeMedicationsUrl(patientUuid),
  ].filter((u): u is string => Boolean(u));
}

/**
 * The summary's step 1, sent during its first render for a patient (before any section's effect):
 *  1. BUG-0105: the Patient read (in-app open; a cold link already sent it at module load), when not cached / in flight;
 *  2. the safety reads + acks + the dock's queue read (`startEarly`, high);
 *  3. BUG-0106: the deferred (`low`) reads wait for the strip's reads, at most LOW_GATE_MAX_MS (HTTP/2 only).
 */
export function startStepOne(
  patientUuid: string,
  config: Pick<AgenticConfig, 'criticalResultsLookbackCount' | 'vitals' | 'paging'> & Partial<Pick<AgenticConfig, 'criticalAck'>>,
  isCold: (swrKey: unknown) => boolean,
  extra: Array<string | null | undefined> = [],
  opts: StepOneOptions = {},
): void {
  if (!patientUuid) {
    return;
  }
  const patientReq = isCold(['patient', patientUuid]) ? preloadPatientRead(patientUuid) : undefined;
  // BUG-0140: `extra` = the flowsheet tiles' read (same card as the vitals, whose slot waits for it), sent with step 1
  // instead of with the deferred reads (on HTTP/2 those wait for the strip, which put the vitals card ~2 s later)
  const extraCold = extra.filter((u): u is string => Boolean(u && isCold(u)));
  const multiplexed = opts.multiplexed ?? lineIsMultiplexed();
  // BUG-0160 (2026-12-18d): HTTP/1.x visit / discharge summary link: the sheet's reads before the rest (see SHEET_FIRST_MAX_MS)
  const sheetReady = opts.visitEarly && !multiplexed ? holdForSheet(patientUuid, SHEET_FIRST_MAX_MS) : undefined;
  const fetcher = sheetReady
    ? heldSafetyFetch([...stripReadUrls(patientUuid, config), patientFlagsUrl(patientUuid), activeVisitUrl(patientUuid)], sheetReady)
    : stepOneFetch(patientUuid, config);
  startEarly([...stepOneReadsToStart(patientUuid, config, isCold, opts), ...extraCold], fetcher);
  holdLowReadsUntil(patientUuid, [patientReq, ...stripReadUrls(patientUuid, config).map(peekEarly)], undefined, multiplexed);
  if (sheetReady) {
    // the summary's `low` reads too (Chromium hands a free HTTP/1.1 connection to a waiting `low` read at once)
    holdLowReadsUntil(patientUuid, [sheetReady], SHEET_FIRST_MAX_MS, true);
  }
}

/**
 * BUG-0106 remainder: the fetcher for step 1. The strip's reads leave at once; on a slow multiplexed line the other
 * step-1 reads leave STEP_ONE_REST_DELAY_MS later so their answers do not share the line with the strip's
 * (early-fetch.ts `staggeredSafetyFetch`). HTTP/1.1 or a fast line: all at once, as before.
 */
export function stepOneFetch(
  patientUuid: string,
  config: Pick<AgenticConfig, 'criticalResultsLookbackCount'> & Partial<Pick<AgenticConfig, 'criticalAck'>>,
) {
  return staggeredSafetyFetch(stripReadUrls(patientUuid, config));
}
