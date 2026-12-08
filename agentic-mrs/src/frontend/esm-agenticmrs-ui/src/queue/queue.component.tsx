/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useState } from 'react';
import dayjs from 'dayjs';
import { useTranslation } from '../utils/i18n';
import { useNavigate } from 'react-router-dom';
import { useConfig } from '@openmrs/esm-framework';
import { useSession } from '../utils/server-text';
import type { AgenticConfig } from '../config-schema';
import { Alert, AlertBadge } from '../components/alert.component';
import { ListCapNotice } from '../components/paging-notes.component';
import { EmptyLine, SectionError } from '../components/section.component';
import { Button, Label, kitStyles } from '../kit/primitives.component';
import { ChipFilter, ChoiceList, List, Section, Segmented, SkeletonList } from '../kit/collections.component';
import { Sheet, showToast } from '../kit/overlays.component';
import { useOnline } from '../hooks/useOnline';
import AppShell from '../shell/app-shell.component';
import type { PagedResult } from '../resources/paging';
import {
  type QueueRef,
  addToQueue,
  backendOrder,
  endQueueEntry,
  statusUuid,
  transitionQueueEntry,
  useQueues,
  useRefreshQueue,
} from '../resources/queue.resource';
import { rememberPatient } from '../resources/patients.resource';
import {
  type PersonLite,
  type QueueEntryRow,
  useCriticalResultsToday,
  useQueueEntries,
} from '../resources/today.resource';
import { SafetyFlagsProvider } from '../resources/safety-flags.resource';

import type { TrackedResult } from '../resources/use-tracked-swr';
import { type VisitType, startVisit, useRefreshVisits } from '../resources/visit.resource';
import { httpStatus } from '../utils/errors';
import PatientRow from '../screens/patient-row.component';
import { formatWait } from '../utils/format';
import { useShowButton } from '../shell/buttons';

// Queue (W-10, docs/design/screens/queue.md): one queue at a time; "With staff" then "Waiting" in the backend's
// order. Call in / Done per row (one tap, the row names the patient); "Call next" asks first because the app
// picks who. Add to queue lives on the patient summary.

type WriteError = 'forbidden' | 'failed' | null;

function priorityBadge(priority: string | undefined) {
  return priority && !/^not urgent$/i.test(priority) ? <AlertBadge level="warning">{priority}</AlertBadge> : undefined;
}

export interface QueueViewProps {
  queues: TrackedResult<Array<QueueRef>>;
  entries: PagedResult<Array<QueueEntryRow>>;
  selected?: string;
  onSelect: (queueUuid: string) => void;
  statusNames: AgenticConfig['queueStatus'];
  online: boolean;
  locationName?: string;
  onCallIn: (e: QueueEntryRow, queue: QueueRef) => Promise<void>;
  onDone: (e: QueueEntryRow) => Promise<void>;
  now?: Date;
}

export function QueueView({
  queues,
  entries,
  selected,
  onSelect,
  statusNames,
  online,
  locationName,
  onCallIn,
  onDone,
  now = new Date(),
}: QueueViewProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<WriteError>(null);
  const [confirmNext, setConfirmNext] = useState(false);
  const list = queues.data ?? [];
  const queue = list.find((q) => q.uuid === selected) ?? list[0];
  const lower = (xs: Array<string>) => xs.map((x) => x.toLowerCase());
  const inQueue = (entries.data ?? []).filter((e) => e.queueUuid === queue?.uuid);
  const waiting = backendOrder(inQueue.filter((e) => lower(statusNames.waiting).includes(e.status.toLowerCase())));
  const withStaff = inQueue.filter((e) => lower(statusNames.consult).includes(e.status.toLowerCase()));
  const showButton = useShowButton();
  const canCallIn = Boolean(statusUuid(queue, statusNames.consult));
  const next = waiting[0];

  const open = (p: PersonLite) => {
    rememberPatient(p);
    navigate(`/patient/${p.uuid}/summary`);
  };
  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(httpStatus(e) === 403 ? 'forbidden' : 'failed');
    } finally {
      setBusy(null);
    }
  };
  const waitMin = (e: QueueEntryRow) =>
    e.startedAt ? Math.max(0, dayjs(now).diff(dayjs(e.startedAt), 'minute')) : undefined;

  let body: React.ReactNode;
  if (httpStatus(queues.error) === 404 || httpStatus(entries.error) === 404) {
    body = <EmptyLine>{t('queueNotInstalled', 'Queues are not set up on this server.')}</EmptyLine>;
  } else if (queues.error) {
    body = <SectionError message={t('queuesFailed', "Queues didn't load. Try again.")} onRetry={queues.retry} />;
  } else if (!queues.data) {
    body = <SkeletonList rows={4} label={t('loadingQueue', 'Loading queue')} />;
  } else if (!list.length) {
    body = (
      <EmptyLine>{t('noQueuesHere', 'No queues at this location. Ask your clinic admin to set one up.')}</EmptyLine>
    );
  } else {
    body = (
      <>
        <ChipFilter<string>
          label={t('queue', 'Queue')}
          value={queue!.uuid}
          onChange={onSelect}
          options={list.map((q) => ({
            key: q.uuid,
            label: q.name,
            count: entries.data
              ? entries.data.filter(
                  (e) => e.queueUuid === q.uuid && lower(statusNames.waiting).includes(e.status.toLowerCase()),
                ).length
              : undefined,
          }))}
        />
        {error ? (
          <Alert
            level="warning"
            role="alert"
            title={
              error === 'forbidden'
                ? t(
                    'noQueueWriteAccess',
                    "You don't have access to change the queue. Ask your clinic admin if you need it.",
                  )
                : t('queueWriteFailed', "The queue didn't update. Check your connection and try again.")
            }
          />
        ) : null}
        {entries.error ? (
          <SectionError message={t('queueFailed', "The queue didn't load. Try again.")} onRetry={entries.retry} />
        ) : !entries.data ? (
          <SkeletonList rows={4} label={t('loadingQueue', 'Loading queue')} />
        ) : (
          <>
            <Section title={t('withStaff', 'With staff')} meta={String(withStaff.length)}>
              {withStaff.length === 0 ? (
                <EmptyLine>{t('nobodyWithStaff', 'Nobody is being seen in this queue.')}</EmptyLine>
              ) : (
                <List>
                  {withStaff.map((e) => (
                    <PatientRow
                      key={e.uuid}
                      patient={e.patient}
                      onOpen={open}
                      end={e.startedAt ? dayjs(e.startedAt).format('HH:mm') : undefined}
                      endSub={e.status}
                      extra={priorityBadge(e.priority)}
                      trailing={
                        showButton('queue.done') ? (
                          <Button
                            variant="secondary"
                            size="sm"
                            disabled={!online || busy !== null}
                            onClick={() => run(e.uuid, () => onDone(e))}
                            aria-label={t('doneName', 'Done with {{name}}', { name: e.patient.name })}
                          >
                            {busy === e.uuid ? t('saving', 'Saving…') : t('queueDone', 'Done')}
                          </Button>
                        ) : undefined
                      }
                    />
                  ))}
                </List>
              )}
            </Section>
            <Section title={t('statusWaiting', 'Waiting')} meta={String(waiting.length)}>
              {waiting.length === 0 ? (
                <EmptyLine>{t('nobodyWaitingHere', 'Nobody is waiting in this queue.')}</EmptyLine>
              ) : (
                <List>
                  {waiting.map((e) => (
                    <PatientRow
                      key={e.uuid}
                      patient={e.patient}
                      onOpen={open}
                      end={waitMin(e) !== undefined ? formatWait(waitMin(e)!, t) : undefined}
                      endSub={t('statusWaiting', 'Waiting')}
                      extra={priorityBadge(e.priority)}
                      trailing={
                        canCallIn && showButton('queue.callIn') ? (
                          <Button
                            variant="moss"
                            size="sm"
                            disabled={!online || busy !== null}
                            onClick={() => run(e.uuid, () => onCallIn(e, queue!))}
                            aria-label={t('callInName', 'Call in {{name}}', { name: e.patient.name })}
                          >
                            {busy === e.uuid ? t('calling', 'Calling…') : t('callIn', 'Call in')}
                          </Button>
                        ) : undefined
                      }
                    />
                  ))}
                </List>
              )}
              <ListCapNotice page={entries.page} onRetry={entries.retry} what={t('queueWord', 'queue entries')} />
            </Section>
          </>
        )}
      </>
    );
  }

  return (
    <AppShell
      title={t('queueTitle', 'Queue')}
      crumb={locationName}
      fab={
        next && canCallIn && showButton('queue.callNext') ? (
          <Button variant="primary" size="lg" onClick={() => setConfirmNext(true)} disabled={!online}>
            {t('callNext', 'Call next')}
          </Button>
        ) : undefined
      }
    >
      {body}
      <Sheet
        open={confirmNext && Boolean(next)}
        onClose={() => setConfirmNext(false)}
        kicker={queue?.name}
        title={t('callNameQ', 'Call {{name}}?', { name: next?.patient.name ?? '' })}
        footer={
          <>
            <Button onClick={() => setConfirmNext(false)} disabled={busy !== null}>
              {t('cancel', 'Cancel')}
            </Button>
            <Button
              variant="primary"
              disabled={busy !== null || !online}
              onClick={() =>
                run(next!.uuid, async () => {
                  await onCallIn(next!, queue!);
                  setConfirmNext(false);
                })
              }
            >
              {t('callIn', 'Call in')}
            </Button>
          </>
        }
      >
        {next ? (
          <p className={kitStyles.small}>
            {[
              t('nextInQueueOrder', 'Next in the queue order (priority, then longest wait).'),
              next.priority,
              waitMin(next) !== undefined
                ? t('waitingMin', 'Waiting {{wait}}', { wait: formatWait(waitMin(next)!, t) })
                : '',
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        ) : null}
        {error ? (
          <Alert
            level="warning"
            role="alert"
            title={t('queueWriteFailed', "The queue didn't update. Check your connection and try again.")}
          />
        ) : null}
      </Sheet>
    </AppShell>
  );
}

let selectedQueue: string | undefined; // in memory for the session: Queue keeps its tab when you come back

export default function QueueScreen() {
  const { t } = useTranslation();
  const config = useConfig<AgenticConfig>();
  const session = useSession();
  const online = useOnline();
  const location = session?.sessionLocation;
  const queues = useQueues(location?.uuid);
  const entries = useQueueEntries({ location: location?.uuid, maxPages: config.paging?.listMaxPages });
  const refresh = useRefreshQueue();
  const [selected, setSelected] = useState<string | undefined>(
    selectedQueue ?? (config.queue?.defaultQueueUuid || undefined),
  );
  useEffect(() => {
    selectedQueue = selected;
  }, [selected]);
  const critical = useCriticalResultsToday(
    config.criticalInterpretationCodes,
    undefined,
    config.paging?.criticalResultsMaxPages,
    config.lab?.criticalWindowHours ?? 72,
  );
  return (
    <SafetyFlagsProvider uuids={(entries.data ?? []).map((e) => e.patient.uuid)} critical={critical.data}>
      <QueueView
        queues={queues}
        entries={entries}
        selected={selected}
        onSelect={setSelected}
        statusNames={config.queueStatus}
        online={online}
        locationName={location?.display}
        onCallIn={async (e, q) => {
          const to = statusUuid(q, config.queueStatus.consult);
          if (!to) {
            throw new Error('no in-service status on this queue');
          }
          await transitionQueueEntry(e.uuid, to);
          await refresh();
          showToast(t('calledToast', '{{name}} called in.', { name: e.patient.name }));
        }}
        onDone={async (e) => {
          await endQueueEntry(e.uuid);
          await refresh();
          showToast(t('doneToast', '{{name}} is out of the queue.', { name: e.patient.name }));
        }}
      />
    </SafetyFlagsProvider>
  );
}

// ======================= add to queue (patient summary) =======================

export interface AddToQueueSheetProps {
  open: boolean;
  onClose: () => void;
  patientName?: string;
  queues: TrackedResult<Array<QueueRef>>;
  /** Active visit, or null: then a visit is started first (same tap, said in the sheet). */
  hasVisit: boolean;
  visitTypes: TrackedResult<Array<VisitType>>;
  defaultVisitTypeUuid?: string;
  defaultQueueUuid?: string;
  locationName?: string;
  waitingNames: Array<string>;
  online: boolean;
  onAdd: (args: { queue: QueueRef; priorityUuid: string; statusUuid: string; visitTypeUuid?: string }) => Promise<void>;
}

export function AddToQueueSheet(props: AddToQueueSheetProps) {
  const {
    open,
    onClose,
    patientName,
    queues,
    hasVisit,
    visitTypes,
    defaultVisitTypeUuid,
    defaultQueueUuid,
    locationName,
    waitingNames,
    online,
    onAdd,
  } = props;
  const { t } = useTranslation();
  const list = queues.data ?? [];
  const [queueUuid, setQueueUuid] = useState<string | undefined>(undefined);
  const [priority, setPriority] = useState<string | undefined>(undefined);
  const [visitType, setVisitType] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<WriteError>(null);
  const queue = list.find((q) => q.uuid === queueUuid);
  const queueKey = list.map((q) => q.uuid).join(',');
  const typeKey = (visitTypes.data ?? []).map((v) => v.uuid).join(',');
  useEffect(() => {
    if (open) {
      setError(null);
    }
  }, [open]);
  useEffect(() => {
    if (open && !queueUuid && queueKey) {
      const ids = queueKey.split(',');
      setQueueUuid(defaultQueueUuid && ids.includes(defaultQueueUuid) ? defaultQueueUuid : ids[0]);
    }
  }, [open, queueUuid, queueKey, defaultQueueUuid]);
  useEffect(() => {
    // Priority list and its order are the queue's own (backend metadata); the first one is the queue's default.
    if (queue && !queue.priorities.some((p) => p.uuid === priority)) {
      setPriority(queue.priorities[0]?.uuid);
    }
  }, [queue, priority]);
  useEffect(() => {
    if (open && !hasVisit && !visitType && typeKey) {
      const ids = typeKey.split(',');
      setVisitType(
        defaultVisitTypeUuid && ids.includes(defaultVisitTypeUuid)
          ? defaultVisitTypeUuid
          : ids.length === 1
            ? ids[0]
            : undefined,
      );
    }
  }, [open, hasVisit, visitType, typeKey, defaultVisitTypeUuid]);

  const waitingStatus = statusUuid(queue, waitingNames);
  const reason = !online
    ? t('offlineQueue', 'Offline. Connect to add to a queue.')
    : !locationName
      ? t('noLocationQueue', 'Choose your work location on More first.')
      : !queue
        ? t('pickQueue', 'Pick a queue.')
        : !waitingStatus
          ? t('queueNoWaiting', 'This queue has no "Waiting" status. Ask your clinic admin.')
          : !priority
            ? t('pickPriority', 'Pick a priority.')
            : !hasVisit && !visitType
              ? t('pickVisitType', 'Pick a visit type.')
              : undefined;
  const add = async () => {
    if (reason || !queue || !priority || !waitingStatus) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onAdd({
        queue,
        priorityUuid: priority,
        statusUuid: waitingStatus,
        visitTypeUuid: hasVisit ? undefined : visitType,
      });
      onClose();
    } catch (e) {
      setError(httpStatus(e) === 403 ? 'forbidden' : 'failed');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet
      open={open}
      onClose={onClose}
      kicker={patientName}
      title={t('addToQueue', 'Add to queue')}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            {t('cancel', 'Cancel')}
          </Button>
          <Button variant="primary" onClick={add} disabled={busy || Boolean(reason)}>
            {busy
              ? t('adding', 'Adding…')
              : hasVisit
                ? t('addToQueue', 'Add to queue')
                : t('startVisitAndAdd', 'Start visit and add')}
          </Button>
        </>
      }
    >
      {error ? (
        <Alert
          level="critical"
          role="alert"
          title={
            error === 'forbidden'
              ? t(
                  'noQueueWriteAccess',
                  "You don't have access to change the queue. Ask your clinic admin if you need it.",
                )
              : t('addQueueFailed', "The patient wasn't added. Check your connection and try again.")
          }
        />
      ) : null}
      {queues.error ? (
        <SectionError message={t('queuesFailed', "Queues didn't load. Try again.")} onRetry={queues.retry} />
      ) : !queues.data ? (
        <SkeletonList rows={2} label={t('loadingQueues', 'Loading queues')} />
      ) : list.length === 0 ? (
        <Alert
          level="warning"
          title={t('noQueuesHere', 'No queues at this location. Ask your clinic admin to set one up.')}
        />
      ) : (
        <>
          <Label as="p">{t('queue', 'Queue')}</Label>
          <ChoiceList
            label={t('queue', 'Queue')}
            options={list.map((q) => ({ key: q.uuid, label: q.name }))}
            value={queueUuid}
            onChange={setQueueUuid}
          />
        </>
      )}
      {queue && queue.priorities.length ? <Label as="p">{t('priority', 'Priority')}</Label> : null}
      {/* single choice -> radio semantics (was filter chips; e2e 2026-12-04) */}
      {queue && queue.priorities.length ? (
        <Segmented<string>
          label={t('priority', 'Priority')}
          value={priority ?? ''}
          onChange={setPriority}
          options={queue.priorities.map((p) => ({ key: p.uuid, label: p.name }))}
        />
      ) : null}
      {!hasVisit ? (
        <>
          <Alert
            level="info"
            title={t(
              'noVisitQueue',
              'No active visit. A visit starts now at {{location}}, then the patient joins the queue.',
              { location: locationName ?? '–' },
            )}
          />
          <Label as="p">{t('visitType', 'Visit type')}</Label>
          {visitTypes.data ? (
            <ChoiceList
              label={t('visitType', 'Visit type')}
              options={visitTypes.data.map((v) => ({ key: v.uuid, label: v.name }))}
              value={visitType}
              onChange={setVisitType}
            />
          ) : (
            <SkeletonList rows={2} label={t('loadingVisitTypes', 'Loading visit types')} />
          )}
        </>
      ) : null}
      {reason &&
      ![
        t('pickQueue', 'Pick a queue.'),
        t('pickPriority', 'Pick a priority.'),
        t('pickVisitType', 'Pick a visit type.'),
      ].includes(reason) ? (
        <Alert level="info" role="status" title={reason} />
      ) : null}
    </Sheet>
  );
}

/** Container wiring for the summary: start the visit if needed, then POST /visit-queue-entry. */
export function useAddToQueue(patientUuid: string, activeVisitUuid: string | undefined) {
  const { t } = useTranslation();
  const session = useSession();
  const refreshQueue = useRefreshQueue();
  const refreshVisits = useRefreshVisits();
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
    let visitUuid = activeVisitUuid;
    if (!visitUuid) {
      const v = await startVisit({
        patientUuid,
        visitTypeUuid: visitTypeUuid!,
        locationUuid: session!.sessionLocation!.uuid,
      });
      visitUuid = v.uuid;
      await refreshVisits(patientUuid);
    }
    await addToQueue({ visitUuid: visitUuid!, patientUuid, queueUuid: queue.uuid, statusUuid: status, priorityUuid });
    await refreshQueue();
    showToast(t('addedToQueueToast', 'Added to {{queue}}.', { queue: queue.name }));
  };
}
