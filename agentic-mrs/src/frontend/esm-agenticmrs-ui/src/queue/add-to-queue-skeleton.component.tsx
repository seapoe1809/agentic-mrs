/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { useTranslation } from '../utils/i18n';
import { Alert } from '../components/alert.component';
import { Label } from '../kit/primitives.component';
import { ChoiceListSkeleton, SegmentedSkeleton } from '../kit/collections.component';
import type { QueueRef } from '../resources/queue.resource';

// BUG-0161: Add to queue's loading body has the shape of its content (Queue label + one row per queue, Priority label +
// one segmented row, and without a visit the visit note + Visit type rows), so neither the frame shown while the sheet's
// code downloads nor the sheet's own loading state moves anything when the queues land (VERIFY20: 0.044, 78 px).
// Small and free of the queue screen, so the patient summary's frame can use it. Shows no data and writes nothing.

export interface AddToQueueShape {
  /** One-line rows in the queue picker. */
  queueRows: number;
  /** Options in the priority row (0 = no priority row). */
  priorities: number;
  /** Rows in the visit-type picker (only without an active visit). */
  visitTypeRows: number;
}

/** Rows used while a list is not known yet (the usual clinic: two queues, three priorities, two visit types). */
export const ADD_TO_QUEUE_GUESS: AddToQueueShape = { queueRows: 2, priorities: 3, visitTypeRows: 2 };

/**
 * The shape the sheet will have: from the queues / visit types the page already has (same reads as the sheet), else
 * the guess. The priority row is the queue the sheet picks first (the configured default, else the first queue).
 */
export function addToQueueShape(
  queues: ReadonlyArray<QueueRef> | undefined,
  visitTypeCount: number | undefined,
  defaultQueueUuid?: string,
): AddToQueueShape {
  const list = queues ?? [];
  const first = list.find((q) => q.uuid === defaultQueueUuid) ?? list[0];
  return {
    queueRows: list.length || ADD_TO_QUEUE_GUESS.queueRows,
    priorities: first ? first.priorities.length : ADD_TO_QUEUE_GUESS.priorities,
    visitTypeRows: visitTypeCount || ADD_TO_QUEUE_GUESS.visitTypeRows,
  };
}

export function AddToQueueSkeletonBody({ shape, hasVisit, locationName, label }: { shape: AddToQueueShape; hasVisit: boolean; locationName?: string; label: string }) {
  const { t } = useTranslation();
  return (
    <>
      <Label as="p">{t('queue', 'Queue')}</Label>
      <ChoiceListSkeleton rows={shape.queueRows} label={label} />
      {shape.priorities > 0 ? <Label as="p">{t('priority', 'Priority')}</Label> : null}
      {shape.priorities > 0 ? <SegmentedSkeleton count={shape.priorities} /> : null}
      {!hasVisit ? <NoVisitPart locationName={locationName} rows={shape.visitTypeRows} /> : null}
    </>
  );
}

/** The part of the sheet shown without an active visit while the visit types load (same words as the sheet). */
export function NoVisitPart({ locationName, rows, children }: { locationName?: string; rows: number; children?: React.ReactNode }) {
  const { t } = useTranslation();
  return (
    <>
      <Alert
        level="info"
        title={t('noVisitQueue', 'No active visit. A visit starts now at {{location}}, then the patient joins the queue.', { location: locationName ?? '–' })}
      />
      <Label as="p">{t('visitType', 'Visit type')}</Label>
      {children ?? <ChoiceListSkeleton rows={rows} label={t('loadingVisitTypes', 'Loading visit types')} />}
    </>
  );
}
