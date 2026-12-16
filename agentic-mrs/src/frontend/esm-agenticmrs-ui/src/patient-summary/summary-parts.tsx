/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { useTranslation } from '../utils/i18n';
import { SheetSkeleton } from '../kit/overlays.component';
import { Button } from '../kit/primitives.component';
import { Section, SectionError, SectionSkeleton } from '../components/section.component';
import { type LazyPart, lazyPart, prefetchPartWhenIdle } from '../shell/lazy-part';
import { medReviewSheetPart } from '../chart/med-review-strip.component';

// TASK-0056 part 2: what the patient summary shows only after a tap (the dock's sheets, booking, the medicine review)
// or only for children (Growth) is fetched on first use, so the summary's first download is the first screen.
// - Every part has a frame with the real sheet's / section's head, body skeleton and (disabled) footer, so the swap to
//   the real one moves nothing; a failed download shows the same frame with an error and Try again.
// - BUG-0091 / BUG-0093 (dock timing): the dock's sheets are fetched in idle time once the summary's step 3 has started
//   (prefetchSummaryParts), so a tap on Start visit / Finish visit / Add to queue / Send to opens the real sheet at
//   once; a tap before that shows the frame at once and the sheet replaces it when its code arrives.
// - Nothing here writes; each sheet's own confirm tap is the only write (unchanged).

type Props<M, K extends keyof M> = M[K] extends React.ComponentType<infer P> ? P : never;
type VisitSheets = typeof import('../components/visit-sheets.component');
type QueueScreen = typeof import('../queue/queue.component');
type SendTo = typeof import('../queue/send-to-queue.component');
type Appointments = typeof import('../appointments/appointments.component');
type Growth = typeof import('../chart/growth.component');

export const startVisitPart = lazyPart<Props<VisitSheets, 'StartVisitSheet'>>(() =>
  import('../components/visit-sheets.component').then((m) => ({ default: m.StartVisitSheet })),
);
export const endVisitPart = lazyPart<Props<VisitSheets, 'EndVisitSheet'>>(() =>
  import('../components/visit-sheets.component').then((m) => ({ default: m.EndVisitSheet })),
);
export const addToQueuePart = lazyPart<Props<QueueScreen, 'AddToQueueSheet'>>(() =>
  import('../queue/queue.component').then((m) => ({ default: m.AddToQueueSheet })),
);
export const sendToPart = lazyPart<Props<SendTo, 'SendToQueueFor'>>(() =>
  import('../queue/send-to-queue.component').then((m) => ({ default: m.SendToQueueFor })),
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

/**
 * Called once the summary's step 3 has started: the dock's sheets at the next idle moment, the others a little later.
 * Online and no Data Saver only (prefetchPartWhenIdle). Returns a cancel function.
 */
export function prefetchSummaryParts(): () => void {
  const cancels = [
    ...DOCK_PARTS.map((p) => prefetchPartWhenIdle(p, 0)),
    ...LATER_PARTS.map((p) => prefetchPartWhenIdle(p, LATER_PARTS_AFTER_MS)),
  ];
  return () => cancels.forEach((c) => c());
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
      label={t('finishVisitLoading', 'Loading the visit checklist')}
      footer={[t('finishVisitAction', 'Finish visit'), t('keepVisitOpen', 'Keep visit open')]}
      failed={failed}
    />
  );
}

export function AddToQueueFrame({ patientName, hasVisit, onClose, failed }: { patientName?: string; hasVisit: boolean; onClose: () => void; failed?: React.ReactNode }) {
  const { t } = useTranslation();
  return (
    <SheetSkeleton
      onClose={onClose}
      title={t('addToQueue', 'Add to queue')}
      kicker={patientName}
      label={t('addToQueueLoading', 'Loading the queues')}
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
