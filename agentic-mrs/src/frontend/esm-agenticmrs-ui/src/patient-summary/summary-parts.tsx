/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useState } from 'react';
import { useTranslation } from '../utils/i18n';
import { SheetSkeleton } from '../kit/overlays.component';
import { Button } from '../kit/primitives.component';
import { Section, SectionError, SectionSkeleton } from '../components/section.component';
import { type LazyPart, lazyPart, prefetchPartWhenIdle } from '../shell/lazy-part';
import { medReviewSheetPart } from '../chart/med-review-strip.component';
import { ADD_TO_QUEUE_GUESS, type AddToQueueShape, AddToQueueSkeletonBody } from '../queue/add-to-queue-skeleton.component';

// TASK-0056 part 2: what the patient summary shows only after a tap (the dock's sheets, booking, the medicine review)
// or only for children (Growth) is fetched on first use, so the summary's first download is the first screen.
// - Every part has a frame with the real sheet's / section's head, body skeleton and (disabled) footer, so the swap to
//   the real one moves nothing; a failed download shows the same frame with an error and Try again.
// - BUG-0091 / BUG-0093 (dock timing): the dock's sheets are fetched in idle time once the summary's step 3 has started
//   (prefetchSummaryParts), so a tap on Start visit / Finish visit / Add to queue / Send to opens the real sheet at
//   once; a tap before that shows the frame at once and the sheet replaces it when its code arrives.
//   BUG-0141 (2026-12-18b): earlier than that, see dockPartsMayStart / startDockParts.
// - Nothing here writes; each sheet's own confirm tap is the only write (unchanged).

type Props<M, K extends keyof M> = M[K] extends React.ComponentType<infer P> ? P : never;
type VisitSheets = typeof import('../components/visit-sheets.component');
type QueueScreen = typeof import('../queue/queue.component');
type SendTo = typeof import('../queue/send-to-queue.component');
type Appointments = typeof import('../appointments/appointments.component');
type Growth = typeof import('../chart/growth.component');

export const startVisitPart = lazyPart<Props<VisitSheets, 'StartVisitSheet'>>(() =>
  import(/* webpackFetchPriority: "high" */ '../components/visit-sheets.component').then((m) => ({ default: m.StartVisitSheet })),
);
export const endVisitPart = lazyPart<Props<VisitSheets, 'EndVisitSheet'>>(() =>
  import(/* webpackFetchPriority: "high" */ '../components/visit-sheets.component').then((m) => ({ default: m.EndVisitSheet })),
);
export const addToQueuePart = lazyPart<Props<QueueScreen, 'AddToQueueSheet'>>(() =>
  import(/* webpackFetchPriority: "high" */ '../queue/queue.component').then((m) => ({ default: m.AddToQueueSheet })),
);
export const sendToPart = lazyPart<Props<SendTo, 'SendToQueueFor'>>(() =>
  import(/* webpackFetchPriority: "high" */ '../queue/send-to-queue.component').then((m) => ({ default: m.SendToQueueFor })),
);
export const bookPart = lazyPart<Props<Appointments, 'BookAppointmentFor'>>(() =>
  import('../appointments/appointments.component').then((m) => ({ default: m.BookAppointmentFor })),
);
export const growthPart = lazyPart<Props<Growth, 'GrowthSection'>>(() =>
  import('../chart/growth.component').then((m) => ({ default: m.GrowthSection })),
);

/** The dock's sheets (fetched first), then the rest of the summary's tap-only parts. */
type Prefetchable = { preload: () => Promise<unknown>; isLoaded: () => boolean };
export const DOCK_PARTS: ReadonlyArray<Prefetchable> = [startVisitPart, endVisitPart, addToQueuePart, sendToPart];
const LATER_PARTS: ReadonlyArray<Prefetchable> = [medReviewSheetPart, bookPart];
/** After the dock's sheets: the booking and medicine-review sheets (lower odds of a tap in the first seconds). */
export const LATER_PARTS_AFTER_MS = 3000;

/** BUG-0141: the longest the bulk prefetch (`then`) waits for the dock's sheets (a hung chunk never holds it for long). */
export const DOCK_FIRST_MAX_MS = 8000;

/** BUG-0190: connections a browser opens per host on HTTP/1.x (Chromium, Safari, Firefox). */
export const HTTP1_CONNECTIONS = 6;

export interface DockStartState {
  /** The page's line is multiplexed (HTTP/2+). */
  multiplexed: boolean;
  /** Every step-1 read has answered (data or error). */
  stepOneAnswered: boolean;
  /** The strip's reads have answered: patient, allergies + status, critical results + acks, medicines. */
  stripAnswered: boolean;
  /** Step-1 reads not answered yet (patient, strip, flags, vitals, problems, visit, queue entries, flowsheet). */
  stepOneInFlight: number;
  /** A sheet was asked for by `?open=`. */
  openLink: boolean;
  /** That sheet is not on screen yet. */
  sheetPending: boolean;
  /** Step 2 has started (step 1 answered, or its SECONDARY_AFTER_MS fallback): a hung read never holds the code. */
  fallback?: boolean;
}

/**
 * BUG-0141 / BUG-0190 (2026-12-18d): when the dock's sheet code may start, ahead of the step-3 idle prefetch.
 * The dock's imports carry `webpackFetchPriority: "high"` (a tap's own import too). Live, Chromium hands a free
 * HTTP/1.1 connection to such a script before a High `fetch()` that was queued earlier (VERIFY22), so the code must not
 * be asked for while a step-1 read still waits for a connection:
 *  - HTTP/1.x: once the strip's reads have answered AND at most HTTP1_CONNECTIONS step-1 reads are still out (all of
 *    them then have a connection). The chunks then wait for the next free connection, ahead of every Low read: on slow
 *    3G they are asked for at ~2.4 s (allergies on screen) and take a connection when the 2nd wave ends (~4.4 s, when
 *    the dock paints), so an early tap (~4.9 s) finds them nearly there. At mount (2026-12-18b) they took 3 of the 6
 *    connections and allergies moved 2.4 -> 4.35 s.
 *  - HTTP/2 (one shared line): once step 1 has answered (unchanged).
 *  - A sheet opened by `?open=`: only once that sheet is on screen and step 1 has answered (unchanged).
 *  - `fallback`: whatever is still loading, from step 2 on.
 */
export function dockPartsMayStart(s: DockStartState): boolean {
  if (s.openLink) {
    return !s.sheetPending && (s.stepOneAnswered || Boolean(s.fallback));
  }
  if (s.stepOneAnswered || s.fallback) {
    return true;
  }
  return !s.multiplexed && s.stripAnswered && s.stepOneInFlight <= HTTP1_CONNECTIONS;
}

/** BUG-0141: starts the dock's sheet code now (idempotent; online and no Data Saver only). True when it started. */
export function startDockParts(): boolean {
  const nav = typeof navigator === 'undefined' ? undefined : (navigator as Navigator & { connection?: { saveData?: boolean } });
  if (nav?.onLine === false || nav?.connection?.saveData) {
    return false;
  }
  // a failed download is shown by the sheet's frame (Try again) when it is tapped; not an unhandled rejection here
  DOCK_PARTS.forEach((p) => void p.preload().catch(() => undefined));
  return true;
}

/**
 * Called once the summary's step 3 has started: the dock's sheets at the next idle moment, the others a little later.
 * Online and no Data Saver only (prefetchPartWhenIdle). Returns a cancel function.
 * BUG-0141: `then` (the other chart screens' code, ~20 chunks) starts only once the dock's sheets have arrived (or
 * failed), at most DOCK_FIRST_MAX_MS: on HTTP/1.1 (6 connections) a dock tap's chunk no longer queues behind them.
 */
export function prefetchSummaryParts(then?: () => void): () => void {
  let cancelled = false;
  let thenId: ReturnType<typeof setTimeout> | undefined;
  const runThen = () => {
    if (thenId !== undefined) {
      clearTimeout(thenId);
    }
    if (!cancelled && then) {
      cancelled = true; // once
      then();
    }
  };
  const cancels = [
    ...DOCK_PARTS.map((p) => prefetchPartWhenIdle(p, 0)),
    ...LATER_PARTS.map((p) => prefetchPartWhenIdle(p, LATER_PARTS_AFTER_MS)),
  ];
  const nav = typeof navigator === 'undefined' ? undefined : (navigator as Navigator & { connection?: { saveData?: boolean } });
  if (then && (nav?.onLine === false || nav?.connection?.saveData)) {
    // nothing is prefetched for the dock here: the caller decides for itself (prefetchChartScreens skips these too)
    runThen();
  } else if (then) {
    thenId = setTimeout(runThen, DOCK_FIRST_MAX_MS);
    // a dock part's preload is idempotent: this waits for the same download the idle prefetch (or a tap) starts
    const waitIdle = () => Promise.all(DOCK_PARTS.map((p) => (p.isLoaded() ? undefined : p.preload().catch(() => undefined))));
    const w = window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number };
    const start = () => void waitIdle().then(runThen);
    if (typeof w.requestIdleCallback === 'function') {
      w.requestIdleCallback(start, { timeout: 4000 });
    } else {
      setTimeout(start, 0);
    }
  }
  return () => {
    cancelled = true;
    if (thenId !== undefined) {
      clearTimeout(thenId);
    }
    cancels.forEach((c) => c());
  };
}

function useLoadFailed() {
  const { t } = useTranslation();
  return (retry: () => void) => <SectionError message={t('sheetLoadFailed', "This didn't open. Check your connection and try again.")} onRetry={retry} />;
}

/**
 * A sheet with an `open` prop whose code loads on first opening. Mounted while open, and kept mounted once its code is
 * here (it then opens and closes in place, with its own motion, as before). A tap before the code has arrived shows
 * `frame` at once; closing it before then unmounts it (a later tap tries again).
 */
export function LazySheet<P extends { open: boolean; onClose: () => void }>({
  part,
  props,
  frame,
}: {
  part: LazyPart<P>;
  props: P;
  frame: (failed?: React.ReactNode) => React.ReactNode;
}) {
  const failedBody = useLoadFailed();
  if (!props.open && !part.isLoaded()) {
    return null;
  }
  return <part.Part props={props} loading={props.open ? frame() : null} failed={(retry) => (props.open ? frame(failedBody(retry)) : null)} />;
}

/** A sheet that is mounted only while it is open (Send to…, Book appointment). */
export function LazyOpenSheet<P extends object>({
  part,
  props,
  frame,
}: {
  part: LazyPart<P>;
  props: P;
  frame: (failed?: React.ReactNode) => React.ReactNode;
}) {
  const failedBody = useLoadFailed();
  return <part.Part props={props} loading={frame()} failed={(retry) => frame(failedBody(retry))} />;
}

// ---- frames: the real sheet's title, patient line, loading body and footer labels (disabled) ----

export function StartVisitFrame({ patientName, onClose, failed }: { patientName?: string; onClose: () => void; failed?: React.ReactNode }) {
  const { t } = useTranslation();
  return (
    <SheetSkeleton
      onClose={onClose}
      title={t('startVisitQ', 'Start a visit?')}
      kicker={patientName}
      hold
      label={t('startVisitLoading', 'Loading the visit types')}
      footer={[t('cancel', 'Cancel'), t('startVisit', 'Start visit')]}
      failed={failed}
    />
  );
}

export function EndVisitFrame({ patientName, onClose, failed }: { patientName?: string; onClose: () => void; failed?: React.ReactNode }) {
  const { t } = useTranslation();
  return (
    <SheetSkeleton
      onClose={onClose}
      title={t('finishVisitTitle', 'Finish visit')}
      kicker={patientName}
      hold
      label={t('finishVisitLoading', 'Loading the visit checklist')}
      footer={[t('finishVisitAction', 'Finish visit'), t('keepVisitOpen', 'Keep visit open')]}
      failed={failed}
    />
  );
}

/** BUG-0161: the body has the sheet's shape (`shape`: from the queues the page already has), so the swap moves nothing. */
export function AddToQueueFrame({
  patientName,
  hasVisit,
  onClose,
  failed,
  shape = ADD_TO_QUEUE_GUESS,
  locationName,
}: {
  patientName?: string;
  hasVisit: boolean;
  onClose: () => void;
  failed?: React.ReactNode;
  shape?: AddToQueueShape;
  locationName?: string;
}) {
  const { t } = useTranslation();
  const label = t('addToQueueLoading', 'Loading the queues');
  // BUG-0161 (2026-12-18d): the shape this frame opened with stays while it is open (the page's queue list landing
  // under it no longer adds rows that push the rest down); the held height (`hold`) absorbs a wrong guess
  const [opened] = useState(shape);
  return (
    <SheetSkeleton
      onClose={onClose}
      title={t('addToQueue', 'Add to queue')}
      kicker={patientName}
      hold
      label={label}
      body={<AddToQueueSkeletonBody shape={opened} hasVisit={hasVisit} locationName={locationName} label={label} />}
      footer={[t('cancel', 'Cancel'), hasVisit ? t('addToQueue', 'Add to queue') : t('startVisitAndAdd', 'Start visit and add')]}
      failed={failed}
    />
  );
}

export function SendToFrame({ patientName, onClose, failed }: { patientName?: string; onClose: () => void; failed?: React.ReactNode }) {
  const { t } = useTranslation();
  return (
    <SheetSkeleton
      onClose={onClose}
      title={t('sendToTitle', 'Send to another queue')}
      kicker={patientName}
      hold
      label={t('sendToLoading', 'Loading the queues')}
      footer={[t('cancel', 'Cancel'), t('send', 'Send')]}
      failed={failed}
    />
  );
}

export function BookFrame({ patientName, onClose, failed }: { patientName?: string; onClose: () => void; failed?: React.ReactNode }) {
  const { t } = useTranslation();
  return (
    <SheetSkeleton
      onClose={onClose}
      title={t('bookAppointment', 'Book appointment')}
      kicker={patientName}
      label={t('bookLoading', 'Loading the booking form')}
      footer={[t('cancel', 'Cancel'), t('book', 'Book')]}
      failed={failed}
    />
  );
}

/**
 * Growth (children only) while its code downloads: the section's own loading state (same head, Chart button, two
 * skeleton lines), so nothing moves when it arrives. Failed: the same head with an error and Try again.
 */
export function GrowthFrame({ onOpenChart, onRetry }: { onOpenChart?: () => void; onRetry?: () => void }) {
  const { t } = useTranslation();
  return (
    <Section
      id="amrs-growth"
      title={t('growth', 'Growth')}
      action={
        onOpenChart ? (
          <Button variant="secondary" size="sm" onClick={onOpenChart} aria-label={t('openGrowthChart', 'Open growth chart')}>
            {t('chart', 'Chart')}
          </Button>
        ) : undefined
      }
    >
      {onRetry ? (
        <SectionError message={t('growthFailed', "Growth reference didn't load. Try again.")} onRetry={onRetry} />
      ) : (
        <SectionSkeleton lines={2} label={t('loadingGrowth', 'Loading growth')} />
      )}
    </Section>
  );
}
