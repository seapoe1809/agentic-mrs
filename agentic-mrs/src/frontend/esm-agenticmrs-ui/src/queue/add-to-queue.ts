/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useSaveSpot } from '../hooks/useSaveSpot';
import { useTranslation } from '../utils/i18n';
import { useSession } from '../utils/server-text';
import { type QueueRef, addToQueue, useRefreshQueue } from '../resources/queue.resource';
import { startVisit, useRefreshVisits } from '../resources/visit.resource';
import { isSaveConflict, saveOnce, saveOnceAndRenew } from '../utils/client-uuid';
import { useClientUuid, useKeyedClientUuids, useSaveOutcomeCopy } from '../hooks/useClientUuid';
import { ownedBy, verifyQueueEntry, verifyVisit } from '../resources/verify.resource';

// TASK-0056 part 2: the summary's add-to-queue wiring without the Queue screen, so the summary keeps the client uuids
// (ADR 0014) while the sheet's code loads on first use (patient-summary/summary-parts.tsx).

/** Container wiring for the summary: start the visit if needed, then POST /visit-queue-entry. */
export function useAddToQueue(patientUuid: string, activeVisitUuid: string | undefined) {
  const { t } = useTranslation();
  const atSpot = useSaveSpot(patientUuid); // BUG-0450
  const session = useSession();
  const refreshQueue = useRefreshQueue();
  const refreshVisits = useRefreshVisits();
  // TASK-0052 (ADR 0014): the visit Add may start, and the queue entry (+ its visit link) per queue, keep their uuids
  // across retries; new after a confirmed add
  const [newVisitUuid, renewVisit] = useClientUuid(patientUuid);
  const entryIds = useKeyedClientUuids(patientUuid);
  const outcome = useSaveOutcomeCopy();
  return async ({
    queue,
    priorityUuid,
    statusUuid: status,
    visitTypeUuid,
  }: {
    queue: QueueRef;
    priorityUuid: string;
    statusUuid: string;
    visitTypeUuid?: string;
  }) => {
    await atSpot({ what: t('leftAddTo', 'Add to {{queue}}', { queue: queue.name, interpolation: { escapeValue: false } }), record: '/queue' }, async (spot) => {
    let visitUuid = activeVisitUuid;
    if (!visitUuid) {
      // the visit uuid is kept until the queue entry is saved too (a retry then finds this visit, not a second one)
      await saveOnce({
        uuid: newVisitUuid,
        post: () => startVisit({ patientUuid, visitTypeUuid: visitTypeUuid!, locationUuid: session!.sessionLocation!.uuid, uuid: newVisitUuid }),
        verify: verifyVisit,
        sameRecord: ownedBy(patientUuid),
      }).catch((e) => {
        if (isSaveConflict(e)) {
          renewVisit();
        }
        throw e;
      });
      visitUuid = newVisitUuid;
      refreshVisits(patientUuid);
    }
    const entryUuid = entryIds.get(queue.uuid, 'entry');
    const res = await saveOnceAndRenew(() => entryIds.renew(queue.uuid), {
      uuid: entryUuid,
      post: () =>
        addToQueue({ visitUuid: visitUuid!, patientUuid, queueUuid: queue.uuid, statusUuid: status, priorityUuid, uuid: entryIds.get(queue.uuid, 'link'), entryUuid }),
      verify: verifyQueueEntry,
      sameRecord: ownedBy(patientUuid),
    });
    renewVisit();
    refreshQueue();
    outcome.on(spot).announce(res.outcome, false, t('addedToQueueToast', 'Added to {{queue}}.', { queue: queue.name }));
    });
  };
}
