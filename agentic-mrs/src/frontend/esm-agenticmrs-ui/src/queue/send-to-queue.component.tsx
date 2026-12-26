/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { perOpening } from '../hooks/per-opening';
import { LeaveButton } from '../components/leave-button.component';
import { type SaveSpot, useSaveSpot } from '../hooks/useSaveSpot';
import { NotConfirmed } from '../components/not-confirmed.component';
import { isNotConfirmed } from '../utils/settle';
import { markRowSaved, rowKey } from '../resources/list-currency';
import { useLookBeforeResend } from '../hooks/useClientUuid';
import React, { useEffect, useRef, useState } from 'react';
import { useConfig } from '@openmrs/esm-framework';
import { useTranslation } from '../utils/i18n';
import { useSession } from '../utils/server-text';
import type { AgenticConfig } from '../config-schema';
import { Alert } from '../components/alert.component';
import { SectionError } from '../components/section.component';
import { Button, Label, kitStyles } from '../kit/primitives.component';
import { ChoiceList, Field, Segmented, SkeletonList } from '../kit/collections.component';
import { Sheet, showToast } from '../kit/overlays.component';
import { useOnline } from '../hooks/useOnline';
import { httpStatus } from '../utils/errors';
import type { QueueEntryRow } from '../resources/today.resource';
import type { TrackedResult } from '../resources/use-tracked-swr';
import {
  type QueueRef,
  nextQueueFor,
  priorityByName,
  sendToQueue,
  findTransitioned,
  undoQueueTransition,
  statusUuid,
  suggestPriority,
  useQueues,
  useRefreshQueue,
  queueForWord,
  raisePriority,
} from '../resources/queue.resource';

// TASK-0039 #4: nurse -> doctor hand-off. "Send to" on the queue row (with staff) and in the chart header moves the
// patient to the next queue in one queue-module transition (POST /queue-entry/transition with newQueue + newPriority),
// so the visit, the place in the day and the priority travel with them. Replaces Done + Add to queue (6 taps).

export interface SendToQueueSheetProps {
  open: boolean;
  onClose: () => void;
  entry: QueueEntryRow | undefined;
  queues: TrackedResult<Array<QueueRef>>;
  handOff?: Record<string, string>;
  waitingNames: Array<string>;
  /** Priority names to suggest when the visit has critical vitals (config queue.urgentPriorityNames). */
  urgentNames?: Array<string>;
  /** This visit has critical vitals: the urgent priority is preselected and the sheet says why. */
  suggestUrgent?: boolean;
  online: boolean;
  onSend: (args: { queue: QueueRef; statusUuid: string; priorityUuid?: string; comment?: string }, say?: SaveSpot['toast']) => Promise<void>;
  /**
   * TASK-0040: the chart assistant's proposal (queue_transition "send"): destination word and a priority that may only
   * raise the sheet's own pick. Prefill only: the Send tap is the only write.
   */
  assist?: { queue?: string; priority?: 'normal' | 'urgent' | 'emergency' };
}

function SendToQueueSheetBody({
  open,
  onClose,
  entry,
  queues,
  handOff,
  waitingNames,
  urgentNames = ['Urgent'],
  suggestUrgent,
  online,
  onSend,
  assist,
}: SendToQueueSheetProps) {
  const { t } = useTranslation();
  const atSpot = useSaveSpot(undefined); // BUG-0450
  const entryNow = useRef<string | undefined>(undefined);
  entryNow.current = open ? entry?.uuid : undefined;
  const list = (queues.data ?? []).filter((q) => q.uuid !== entry?.queueUuid);
  const [queueUuid, setQueueUuid] = useState<string | undefined>();
  const [priority, setPriority] = useState<string | undefined>();
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<'forbidden' | 'failed' | 'unknown' | null>(null);
  const queue = list.find((q) => q.uuid === queueUuid);
  const listKey = list.map((q) => q.uuid).join(',');

  useEffect(() => {
    if (open) {
      setError(null);
      setComment('');
      setQueueUuid(
        (assist ? queueForWord(assist.queue, entry?.queueUuid, queues.data ?? [], handOff) : nextQueueFor(entry?.queueUuid, queues.data ?? [], handOff))?.uuid,
      );
      setPriority(undefined);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, entry?.uuid, listKey]);
  useEffect(() => {
    // the same priority name in the next queue (urgency is kept); critical vitals in this visit suggest Urgent
    if (queue && !queue.priorities.some((p) => p.uuid === priority)) {
      // suggest Urgent only when it is above what the patient already has (never lowers Emergency)
      setPriority(raisePriority(queue, suggestPriority(queue, entry?.priority, urgentNames, suggestUrgent), assist?.priority));
    }
  }, [queue, priority, entry?.priority, suggestUrgent, urgentNames, assist?.priority]);

  const waiting = statusUuid(queue, waitingNames);
  const reason = !online
    ? t('offlineSendQueue', 'Offline. Connect to change the queue.')
    : !queue
      ? undefined
      : !waiting
        ? t('queueNoWaiting', 'This queue has no "Waiting" status. Ask your clinic admin.')
        : undefined;
  const send = async () => {
    if (!queue || !waiting || reason || !entry) {
      return;
    }
    setBusy(true);
    setError(null);
    const mine = entry.uuid;
    try {
      await atSpot(
        { what: t('leftSendTo', 'Send to {{queue}}', { queue: queue.name, interpolation: { escapeValue: false } }), patientUuid: entry.patient.uuid, patientName: entry.patient.name, record: '/queue', typed: comment },
        async (spot) => {
          await onSend({ queue, statusUuid: waiting, priorityUuid: priority, comment }, spot.toast);
          spot.leave(onClose);
        },
        () => entryNow.current === entry.uuid,
      );
    } catch (e) {
      if (entryNow.current !== mine) {
        return;
      }
      setError(httpStatus(e) === 403 ? 'forbidden' : isNotConfirmed(e) ? 'unknown' : 'failed');
    } finally {
      setBusy(false);
    }
  };
  const urgentUuid = priorityByName(queue, urgentNames);
  const priorityName = queue?.priorities.find((p) => p.uuid === priority)?.name;

  return (
    <Sheet
      open={open}
      onClose={onClose}
      kicker={entry?.patient.name}
      title={t('sendToTitle', 'Send to another queue')}
      // BUG-0191: opened before the queue list: one height until it lands
      ready={Boolean(queues.data || queues.error)}
      footer={
        <>
          <LeaveButton className={kitStyles.btnWrap} saving={busy} onLeave={onClose}>
            {t('cancel', 'Cancel')}
          </LeaveButton>
          <Button variant="primary" onClick={send} disabled={busy || !queue || Boolean(reason)} data-testid="send-to-queue" className={kitStyles.btnWrap}>
            {busy
              ? t('sending', 'Sending…')
              : queue
                ? t('sendToNamed', 'Send to {{queue}}', { queue: queue.name })
                : t('send', 'Send')}
          </Button>
        </>
      }
    >
      {/* TASK-0041 #14: at 200 % text nothing runs off the right edge (grid items default to min-width: auto) */}
      <div className={kitStyles.sheetFit} data-testid="send-to-body">
        {assist ? (
          <p className={kitStyles.small} style={{ margin: 0 }} data-testid="send-to-assist">
            {t('sendToFromAssistant', 'Filled in by the assistant. Check the queue and priority, then tap Send.')}
          </p>
        ) : null}
      {entry ? (
        <p className={kitStyles.small} style={{ margin: 0 }} data-testid="send-now">
          {t('sendNow', 'Now: {{queue}} · {{status}}{{priority}}', {
            queue: entry.queue ?? '',
            status: entry.status,
            priority: entry.priority ? ` · ${entry.priority}` : '',
          })}
        </p>
      ) : null}
      {error === 'unknown' ? (
            <NotConfirmed safeAgain />
          ) : error ? (
        <Alert
          level="critical"
          role="alert"
          title={
            error === 'forbidden'
              ? t('noQueueWriteAccess', "You don't have access to change the queue. Ask your clinic admin if you need it.")
              : t('sendQueueFailed', "The patient wasn't moved. They are still in {{queue}}. Check your connection and try again.", {
                  queue: entry?.queue ?? '',
                })
          }
        />
      ) : null}
      {queues.error ? (
        <SectionError message={t('queuesFailed', "Queues didn't load. Try again.")} onRetry={queues.retry} error={queues.error} />
      ) : !queues.data ? (
        <SkeletonList rows={2} label={t('loadingQueues', 'Loading queues')} />
      ) : list.length === 0 ? (
        <Alert level="warning" title={t('noOtherQueue', 'There is no other queue at this location. Ask your clinic admin to set one up.')} />
      ) : (
        <>
          <Label as="p">{t('nextQueue', 'Next queue')}</Label>
          <ChoiceList
            label={t('nextQueue', 'Next queue')}
            options={list.map((q) => ({ key: q.uuid, label: q.name }))}
            value={queueUuid}
            onChange={setQueueUuid}
          />
        </>
      )}
      {queue && queue.priorities.length ? (
        <>
          <Label as="p">{t('priority', 'Priority')}</Label>
          <Segmented<string>
            label={t('priority', 'Priority')}
            value={priority ?? ''}
            onChange={setPriority}
            options={queue.priorities.map((p) => ({ key: p.uuid, label: p.name }))}
            wrap
          />
          {suggestUrgent && urgentUuid && priority === urgentUuid ? (
            <p className={kitStyles.small} data-testid="urgent-suggested">
              {t('urgentSuggested', 'Suggested: {{priority}}, because this visit has critical vitals. You can change it.', {
                priority: priorityName ?? '',
              })}
            </p>
          ) : null}
        </>
      ) : null}
      {queue ? (
        <Field
          label={t('handOffReason', 'Reason (optional)')}
          value={comment}
          maxLength={120}
          onChange={(e) => setComment(e.target.value)}
          enterKeyHint="send"
          autoComplete="off"
        />
      ) : null}
      {reason ? <Alert level="info" role="status" title={reason} /> : null}
      </div>
    </Sheet>
  );
}

/** BUG-0475: every opening is its own sheet, so a late answer never reaches the next one. */
export const SendToQueueSheet = perOpening(SendToQueueSheetBody, (p) => ({ open: p.open, item: p.entry?.uuid }));

/** The write + refresh + toast, shared by the Queue screen and the chart header. */
export function useSendToQueue() {
  const { t } = useTranslation();
  const refresh = useRefreshQueue();
  const look = useLookBeforeResend(); // TASK-0052: per entry being sent
  return async (
    entry: QueueEntryRow,
    { queue, statusUuid: status, priorityUuid, comment }: { queue: QueueRef; statusUuid: string; priorityUuid?: string; comment?: string },
    say: SaveSpot['toast'] = showToast,
  ) => {
    // TASK-0052 (ADR 0014 rule 5): the module mints the new entry (no client id): after a lost reply, look before resending
    const res = await look.run(
      {
        post: () => sendToQueue({ entryUuid: entry.uuid, queueUuid: queue.uuid, statusUuid: status, priorityUuid, comment }),
        lookup: (since) => findTransitioned(entry.patient.uuid, entry.uuid, { statusUuid: status, queueUuid: queue.uuid }, since),
      },
      entry.uuid,
    );
    markRowSaved(rowKey.queueEntry(entry.uuid)); // BUG-0447: not moved again from the old row
    refresh();
    const priority = queue.priorities.find((p) => p.uuid === priorityUuid)?.name;
    const moved = res.response?.data?.uuid ?? res.record?.uuid;
    // BUG-0048: a wrong "Send to" is undone from the toast for a few seconds (back to the previous queue)
    const undo = async () => {
      try {
        await undoQueueTransition(moved!);
        refresh();
        showToast(
          entry.queue
            ? t('sendUndoneTo', 'Undone. {{name}} is back in {{queue}}.', { name: entry.patient.name, queue: entry.queue, interpolation: { escapeValue: false } })
            : t('sendUndone', 'Undone. {{name}} is back in the earlier queue.', { name: entry.patient.name, interpolation: { escapeValue: false } }),
          'info',
        );
      } catch {
        refresh();
        showToast(t('sendUndoFailed', "Couldn't undo. Move {{name}} from the Queue screen.", { name: entry.patient.name, interpolation: { escapeValue: false } }), 'warning', 6000);
      }
    };
    say(
      // BUG-0131: a retry that found the first move says so (copy guide §3.1); Undo still works on that move
      res.outcome === 'already-saved'
        ? t('savedFirstTry', 'Saved. It reached the server the first time.')
        : t('sentToQueueToast', '{{name}} sent to {{queue}}{{priority}}.', {
            name: entry.patient.name,
            queue: queue.name,
            priority: priority ? ` · ${priority}` : '',
          }),
      'success',
      undefined,
      moved
        ? {
            label: t('undo', 'Undo'),
            ariaLabel: t('undoSend', 'Undo sending {{name}} to {{queue}}', { name: entry.patient.name, queue: queue.name, interpolation: { escapeValue: false } }),
            onAction: () => void undo(),
          }
        : undefined,
    );
  };
}

/** Container: mount while open (chart header). Loads the location's queues. */
export function SendToQueueFor({
  entry,
  onClose,
  suggestUrgent,
  assist,
}: {
  entry: QueueEntryRow;
  onClose: () => void;
  suggestUrgent?: boolean;
  assist?: SendToQueueSheetProps['assist'];
}) {
  const config = useConfig<AgenticConfig>();
  const session = useSession();
  const online = useOnline();
  const queues = useQueues(session?.sessionLocation?.uuid);
  const send = useSendToQueue();
  return (
    <SendToQueueSheet
      open
      onClose={onClose}
      entry={entry}
      queues={queues}
      handOff={config.queue?.handOff}
      waitingNames={config.queueStatus.waiting}
      urgentNames={config.queue?.urgentPriorityNames}
      suggestUrgent={suggestUrgent}
      assist={assist}
      online={online}
      onSend={(args, say) => send(entry, args, say)}
    />
  );
}
