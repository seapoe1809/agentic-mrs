/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useNone } from '../hooks/useNone';
import { perOpening } from '../hooks/per-opening';
import { LeaveButton } from '../components/leave-button.component';
import { type SaveSpot, useSaveSpot } from '../hooks/useSaveSpot';
import { NotConfirmed } from '../components/not-confirmed.component';
import { isNotConfirmed } from '../utils/settle';
import { markRowSaved, rowKey, rowWait, useWriteClock } from '../resources/list-currency';
import { RowWaitBadge } from '../components/row-wait.component';
import { useLookBeforeResend } from '../hooks/useClientUuid';
import React, { useEffect, useRef, useState } from 'react';
import dayjs from 'dayjs';
import { useTranslation } from '../utils/i18n';
import { useLocation, useNavigate } from 'react-router-dom';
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
import { useCriticalWorklist } from '../resources/critical-worklist.resource';
import type { PagedResult } from '../resources/paging';
import {
  type QueueBoardRow,
  type QueueRef,
  type QueueVitalsFact,
  backendOrder,
  endQueueEntry,
  queueNamed,
  raisePriority,
  readLastQueue,
  roleDefaultQueue,
  statusUuid,
  transitionQueueEntry,
  findTransitioned,
  useQueueBoard,
  useQueueVitals,
  useQueues,
  useRefreshQueue,
  useUserNames,
  writeLastQueue,
} from '../resources/queue.resource';
import { rememberPatient } from '../resources/patients.resource';
import {
  type PersonLite,
  type QueueEntryRow,
} from '../resources/today.resource';
import { SafetyFlagsProvider } from '../resources/safety-flags.resource';

import type { TrackedResult } from '../resources/use-tracked-swr';
import type { VisitType } from '../resources/visit.resource';
import { httpStatus } from '../utils/errors';
import PatientRow from '../screens/patient-row.component';
import { formatWait } from '../utils/format';
import { useShowButton } from '../shell/buttons';
import { useAppAccess } from '../shell/app-access';
import { SendToQueueSheet, useSendToQueue } from './send-to-queue.component';
import { ManageQueuesLink } from './manage-queues-link.component';
import { ADD_TO_QUEUE_GUESS, AddToQueueSkeletonBody, NoVisitPart, addToQueueShape } from './add-to-queue-skeleton.component';
import { QueueVitalsFailed, QueueVitalsLine, queueVitalsFailedWords, queueVitalsWords, useLargeText } from './queue-row-facts';

// Queue (W-10, docs/design/screens/queue.md): one queue at a time; "With staff" then "Waiting" in the backend's
// order. Call in / Done per row (one tap, the row names the patient); "Call next" asks first because the app
// picks who. Add to queue lives on the patient summary.

// BUG-0041: 'refused' = the server answered but did not accept the change (4xx other than 403): not a connection problem.
type WriteError = 'forbidden' | 'refused' | 'failed' | 'unknown' | null;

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
  onCallIn: (e: QueueEntryRow, queue: QueueRef, say?: SaveSpot['toast']) => Promise<void>;
  onDone: (e: QueueEntryRow, say?: SaveSpot['toast']) => Promise<void>;
  /** TASK-0041 #6/#7: after Call in (row or Call next) open the patient's chart. Config queue.openChartOnCallIn. */
  openChartOnCallIn?: boolean;
  /** TASK-0041 #11: vitals taken today per patient uuid (undefined = still loading: the line is not shown). */
  vitals?: Record<string, QueueVitalsFact>;
  /** BUG-0556: the read of the vitals failed: every row says so. */
  vitalsFailed?: boolean;
  /** TASK-0041 #11: signed-in user (Mine = entries this user called in) and names of who called patients in. */
  me?: string;
  staffNames?: Record<string, string>;
  /** TASK-0041 #6: arrived from "Next patient": focus the first waiting row's Call in. */
  focusNext?: boolean;
  /** TASK-0039 #4: "Send to" (hand-off to the next queue, priority kept). Absent = no button. */
  sendTo?: {
    handOff?: Record<string, string>;
    urgentNames?: Array<string>;
    onSend: (e: QueueEntryRow, args: { queue: QueueRef; statusUuid: string; priorityUuid?: string; comment?: string }, say?: SaveSpot['toast']) => Promise<void>;
  };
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
  sendTo,
  openChartOnCallIn = false,
  vitals,
  vitalsFailed,
  me,
  staffNames,
  focusNext = false,
  now = new Date(),
}: QueueViewProps) {
  const { t } = useTranslation();
  const atSpot = useSaveSpot(undefined); // BUG-0450
  const navigate = useNavigate();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<WriteError>(null);
  const [confirmNext, setConfirmNext] = useState(false);
  const [sending, setSending] = useState<QueueEntryRow | undefined>();
  const sendingNow = useRef(sending);
  sendingNow.current = sending;
  const [mineOnly, setMineOnly] = useState(false);
  const [largeText, textProbe] = useLargeText();
  const list = queues.data ?? [];
  const queue = list.find((q) => q.uuid === selected) ?? list[0];
  const lower = (xs: Array<string>) => xs.map((x) => x.toLowerCase());
  const inQueue = (entries.data ?? []).filter((e) => e.queueUuid === queue?.uuid);
  const waiting = backendOrder(inQueue.filter((e) => lower(statusNames.waiting).includes(e.status.toLowerCase())));
  const withStaffAll = inQueue.filter((e) => lower(statusNames.consult).includes(e.status.toLowerCase()));
  // TASK-0041 #11: Mine = patients this user called in (the in-service entry's creator); waiting rows stay shared
  const createdBy = (e: QueueEntryRow) => (e as QueueBoardRow).createdBy?.uuid;
  const withStaff = mineOnly && me ? withStaffAll.filter((e) => createdBy(e) === me) : withStaffAll;
  const showButton = useShowButton();
  const canCallIn = Boolean(statusUuid(queue, statusNames.consult));
  // BUG-0447: a row whose Call in / Done / Send to is saved stays, marked, and is not offered again from the old list
  useWriteClock();
  const none = useNone(); // BUG-0496
  const waitOf = (e: QueueEntryRow) => rowWait(rowKey.queueEntry(e.uuid), entries.readAt);
  const waitBadge = (e: QueueEntryRow) => (waitOf(e) && entries.behind !== false ? <RowWaitBadge wait={waitOf(e)!} /> : null);
  const next = waiting.find((e) => !waitOf(e));
  // TASK-0041 #6: "Next patient" lands here with the first waiting row's Call in focused (one tap to call)
  useEffect(() => {
    if (focusNext && next) {
      const b = document.querySelector<HTMLButtonElement>('[data-next-call-in="true"]');
      b?.focus();
      b?.scrollIntoView?.({ block: 'center' });
    }
  }, [focusNext, next?.uuid]);
  const callIn = (e: QueueEntryRow) =>
    run(e.uuid, () =>
      atSpot(
        { what: t('callIn', 'Call in'), patientUuid: e.patient.uuid, patientName: e.patient.name, record: '/queue' },
        async (spot) => {
          await onCallIn(e, queue!, spot.toast);
          setConfirmNext(false);
          if (openChartOnCallIn) {
            spot.leave(() => open(e.patient));
          }
        },
        // BUG-0450: a sheet opened meanwhile (Send to, for someone else) is not closed over by a chart
        () => !sendingNow.current,
      ),
    );
  const withWhom = (e: QueueEntryRow) => {
    const by = createdBy(e);
    if (!by) {
      return undefined;
    }
    return by === me
      ? t('qWithYou', 'With you')
      : staffNames?.[by]
        ? t('qWithName', 'With {{name}}', { name: staffNames[by], interpolation: { escapeValue: false } })
        : undefined;
  };

  // BUG-0173: lab-only mode opens Queue too; its chart is Results only, so a row (or Call in and open chart) opens the
  // first chart screen this mode allows instead of a summary that would bounce back to the worklist
  const access = useAppAccess();
  const chartPath = (uuid: string) =>
    access.mode !== 'limited'
      ? `/patient/${uuid}/summary`
      : [`/patient/${uuid}/summary`, `/patient/${uuid}/results`].find((path) => access.allowed(path));
  const open = (p: PersonLite) => {
    const path = chartPath(p.uuid);
    if (!path) {
      return;
    }
    rememberPatient(p);
    navigate(path);
  };
  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    setError(null);
    try {
      await fn();
    } catch (e) {
      const status = httpStatus(e);
      setError(status === 403 ? 'forbidden' : status && status >= 400 && status < 500 ? 'refused' : isNotConfirmed(e) ? 'unknown' : 'failed');
    } finally {
      setBusy(null);
    }
  };
  const waitMin = (e: QueueEntryRow) =>
    e.startedAt ? Math.max(0, dayjs(now).diff(dayjs(e.startedAt), 'minute')) : undefined;

  let body: React.ReactNode;
  if (httpStatus(queues.error) === 404 || httpStatus(entries.error) === 404) {
    body = <EmptyLine always>{t('queueNotInstalled', 'Queues are not set up on this server.')}</EmptyLine>;
  } else if (queues.error) {
    body = <SectionError message={t('queuesFailed', "Queues didn't load. Try again.")} onRetry={queues.retry} error={queues.error} />;
  } else if (!queues.data) {
    body = <SkeletonList rows={4} label={t('loadingQueue', 'Loading queue')} />;
  } else if (!list.length) {
    // TASK-0059: an admin gets the next action (set one up here); everyone else is told who can
    body = (
      <EmptyLine always action={<ManageQueuesLink variant="primary" label={t('setUpQueues', 'Set up queues')} />}>
        {t('noQueuesHere', 'No queues at this location. Ask your clinic admin to set one up.')}
      </EmptyLine>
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
        {/* TASK-0041 #14: at large text the floating Call next would cover a row: it sits here, inline, instead */}
        {largeText && next && canCallIn && showButton('queue.callNext') ? (
          <Button variant="primary" size="lg" block onClick={() => setConfirmNext(true)} disabled={!online} data-testid="call-next-inline">
            {t('callNext', 'Call next')}
          </Button>
        ) : null}
        {withStaffAll.length > 0 && me ? (
          <Segmented<'all' | 'mine'>
            label={t('qWhoseShow', 'Show patients with staff')}
            value={mineOnly ? 'mine' : 'all'}
            onChange={(k) => setMineOnly(k === 'mine')}
            options={[
              { key: 'all', label: t('qAll', 'All') },
              { key: 'mine', label: t('qMine', 'Mine') },
            ]}
          />
        ) : null}
        {error === 'unknown' ? (
            <NotConfirmed safeAgain />
          ) : error ? (
          <Alert
            level="warning"
            role="alert"
            title={
              error === 'forbidden'
                ? t(
                    'noQueueWriteAccess',
                    "You don't have access to change the queue. Ask your clinic admin if you need it.",
                  )
                : error === 'refused'
                  ? t('queueWriteRefused', "The queue didn't accept the change. Wait a few seconds and try again.")
                  : t('queueWriteFailed', "The queue didn't update. Check your connection and try again.")
            }
          />
        ) : null}
        {entries.error ? (
          <SectionError message={t('queueFailed', "The queue didn't load. Try again.")} onRetry={entries.retry} error={entries.error} />
        ) : !entries.data ? (
          <SkeletonList rows={4} label={t('loadingQueue', 'Loading queue')} />
        ) : (
          <>
            <Section title={mineOnly ? t('withYouTitle', 'With you') : t('withStaff', 'With staff')} meta={none.count(withStaff.length)}>
              {withStaff.length === 0 ? (
                <EmptyLine>
                  {mineOnly
                    ? t('nobodyWithYou', 'You have nobody called in from this queue. Switch to All to see everyone.')
                    : t('nobodyWithStaff', 'Nobody is being seen in this queue.')}
                </EmptyLine>
              ) : (
                <List>
                  {withStaff.map((e) => (
                    <PatientRow
                      key={e.uuid}
                      patient={e.patient}
                      onOpen={open}
                      end={waitMin(e) !== undefined ? formatWait(waitMin(e)!, t) : undefined}
                      endSub={withWhom(e) ?? e.status}
                      extra={
                        <>
                          {priorityBadge(e.priority)}
                          {waitBadge(e)}
                          {vitals ? <QueueVitalsLine fact={vitals[e.patient.uuid]} t={t} /> : vitalsFailed ? <QueueVitalsFailed t={t} /> : null}
                        </>
                      }
                      spokenExtra={vitals ? queueVitalsWords(vitals[e.patient.uuid], t, none.say).spoken : vitalsFailed ? queueVitalsFailedWords(t) : undefined}
                      trailing={
                        showButton('queue.done') || (sendTo && list.length > 1 && showButton('queue.callIn')) ? (
                          <>
                            {/* TASK-0039 #4: hand-off keeps visit + priority (2 taps: Send to -> Send) */}
                            {sendTo && list.length > 1 && showButton('queue.callIn') ? (
                              <Button
                                variant="moss"
                                size="sm"
                                disabled={!online || busy !== null || Boolean(waitOf(e))}
                                onClick={() => setSending(e)}
                                aria-label={t('sendToName', 'Send {{name}} to another queue', { name: e.patient.name })}
                              >
                                {t('sendTo', 'Send to…')}
                              </Button>
                            ) : null}
                            {showButton('queue.done') ? (
                              <Button
                                variant="secondary"
                                size="sm"
                                disabled={!online || busy !== null || Boolean(waitOf(e))}
                                onClick={() => run(e.uuid, () => atSpot({ what: t('leftQueueDone', 'Take out of the queue'), patientUuid: e.patient.uuid, patientName: e.patient.name, record: '/queue' }, (spot) => onDone(e, spot.toast)))}
                                aria-label={t('doneName', 'Done with {{name}}', { name: e.patient.name })}
                              >
                                {busy === e.uuid ? t('saving', 'Saving…') : t('queueDone', 'Done')}
                              </Button>
                            ) : null}
                          </>
                        ) : undefined
                      }
                    />
                  ))}
                </List>
              )}
            </Section>
            <Section title={t('statusWaiting', 'Waiting')} meta={none.count(waiting.length)}>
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
                      extra={
                        <>
                          {priorityBadge(e.priority)}
                          {waitBadge(e)}
                          {vitals ? <QueueVitalsLine fact={vitals[e.patient.uuid]} t={t} /> : vitalsFailed ? <QueueVitalsFailed t={t} /> : null}
                        </>
                      }
                      spokenExtra={vitals ? queueVitalsWords(vitals[e.patient.uuid], t, none.say).spoken : vitalsFailed ? queueVitalsFailedWords(t) : undefined}
                      trailing={
                        canCallIn && showButton('queue.callIn') ? (
                          <Button
                            variant="moss"
                            size="sm"
                            disabled={!online || busy !== null || Boolean(waitOf(e))}
                            onClick={() => callIn(e)}
                            data-next-call-in={e.uuid === next?.uuid ? 'true' : undefined}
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
        next && canCallIn && showButton('queue.callNext') && !largeText ? (
          <Button variant="primary" size="lg" onClick={() => setConfirmNext(true)} disabled={!online}>
            {t('callNext', 'Call next')}
          </Button>
        ) : undefined
      }
    >
      {textProbe}
      {body}
      {list.length ? <ManageQueuesLink /> : null}
      {sendTo ? (
        <SendToQueueSheet
          open={Boolean(sending)}
          onClose={() => setSending(undefined)}
          entry={sending}
          queues={queues}
          handOff={sendTo.handOff}
          urgentNames={sendTo.urgentNames}
          waitingNames={statusNames.waiting}
          online={online}
          onSend={(args, say) => sendTo.onSend(sending!, args, say)}
        />
      ) : null}
      <Sheet
        open={confirmNext && Boolean(next)}
        onClose={() => setConfirmNext(false)}
        kicker={queue?.name}
        title={t('callNameQ', 'Call {{name}}?', { name: next?.patient.name ?? '' })}
        footer={
          <>
            <LeaveButton saving={busy !== null} onLeave={() => setConfirmNext(false)}>
              {t('cancel', 'Cancel')}
            </LeaveButton>
            <Button
              variant="primary"
              disabled={busy !== null || !online}
              onClick={() => callIn(next!)}
            >
              {openChartOnCallIn ? t('callInAndOpen', 'Call in and open chart') : t('callIn', 'Call in')}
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
        {error === 'unknown' ? (
            <NotConfirmed safeAgain />
          ) : error ? (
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

let selectedQueue: string | undefined; // in memory for the session when there is no signed-in user uuid

export default function QueueScreen() {
  const { t } = useTranslation();
  const config = useConfig<AgenticConfig>();
  const session = useSession();
  const online = useOnline();
  const location = session?.sessionLocation;
  const queues = useQueues(location?.uuid);
  // TASK-0041 #11: same open entries as Today, plus who created each (Call in = who is seeing the patient)
  const entries = useQueueBoard({ location: location?.uuid, maxPages: config.paging?.listMaxPages });
  const me = session?.user?.uuid;
  const routeState = useLocation().state as { nextPatient?: boolean } | null;
  const staffUuids = (entries.data ?? []).map((e) => e.createdBy?.uuid).filter((u): u is string => Boolean(u) && u !== me);
  const staffNames = useUserNames(staffUuids);
  const queueVitals = useQueueVitals(
    (entries.data ?? []).map((e) => e.patient.uuid),
    config.vitals,
    config.criticalInterpretationCodes,
  );
  const refresh = useRefreshQueue();
  const send = useSendToQueue();
  const callInLook = useLookBeforeResend();
  // TASK-0041 #7: each user lands on the queue they used last (per user, this device). The in-memory pick is only for a
  // session without a user uuid (it must not carry one user's queue over to the next sign-in on this tab).
  const [selected, setSelected] = useState<string | undefined>(() => (me ? readLastQueue(me) : selectedQueue));
  useEffect(() => {
    selectedQueue = selected;
    writeLastQueue(session?.user?.uuid, selected);
  }, [selected, session?.user?.uuid]);
  // BUG-0085: nothing picked yet on this device -> the queue for the user's role (config queue.defaultQueueByRole:
  // physician -> Consultation, nurse -> Triage), else queue.defaultQueueUuid, else the first queue. Not stored: a config
  // change still applies until the user taps a chip, and from then on the last-used queue wins.
  const roleNames = ((session?.user as { roles?: Array<{ display?: string; name?: string }> } | undefined)?.roles ?? []).map(
    (r) => r.display ?? r.name ?? '',
  );
  // a remembered queue that is not at this location (user moved) falls through to the role default as well
  const remembered = selected && (!queues.data || queues.data.some((q) => q.uuid === selected)) ? selected : undefined;
  const shown =
    remembered ?? roleDefaultQueue(queues.data, roleNames, config.queue?.defaultQueueByRole) ?? (config.queue?.defaultQueueUuid || undefined);
  // TASK-0040: row flags = unacknowledged critical results (any location: the flag follows the patient)
  const critical = useCriticalWorklist();
  return (
    <SafetyFlagsProvider uuids={(entries.data ?? []).map((e) => e.patient.uuid)} critical={critical.data}>
      <QueueView
        queues={queues}
        entries={entries}
        selected={shown}
        onSelect={setSelected}
        statusNames={config.queueStatus}
        online={online}
        locationName={location?.display}
        openChartOnCallIn={config.queue?.openChartOnCallIn ?? true}
        vitals={queueVitals.data}
        vitalsFailed={Boolean(queueVitals.error)}
        me={me}
        staffNames={staffNames.data}
        focusNext={Boolean(routeState?.nextPatient)}
        onCallIn={async (e, q, say = showToast) => {
          const to = statusUuid(q, config.queueStatus.consult);
          if (!to) {
            throw new Error('no in-service status on this queue');
          }
          // TASK-0052: the module mints the new entry (no client id): after a lost reply, look before resending
          const res = await callInLook.run(
            {
              post: () => transitionQueueEntry(e.uuid, to),
              lookup: (since) => findTransitioned(e.patient.uuid, e.uuid, { statusUuid: to, queueUuid: e.queueUuid }, since),
            },
            e.uuid,
          );
          if (res.outcome === 'already-saved') {
            say(t('savedFirstTry', 'Saved. It reached the server the first time.'));
          } else {
            say(t('calledToast', '{{name}} called in.', { name: e.patient.name }));
          }
          markRowSaved(rowKey.queueEntry(e.uuid)); // not called in twice from the old row
          refresh();
        }}
        sendTo={{
          handOff: config.queue?.handOff,
          urgentNames: config.queue?.urgentPriorityNames,
          onSend: send,
        }}
        onDone={async (e, say = showToast) => {
          await endQueueEntry(e.uuid, new Date(), e.startedAt);
          markRowSaved(rowKey.queueEntry(e.uuid)); // the row stays off until the new list answers, however long that takes
          say(t('doneToast', '{{name}} is out of the queue.', { name: e.patient.name }));
          refresh();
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
  /**
   * BUG-0054: the assistant's proposal ("Add to Consultation (urgent)"): the queue whose name has the word is picked and
   * the priority raised to the word (never lowered), once per opening. The user's Add tap is still the only write.
   */
  assist?: { queue?: string; priority?: 'normal' | 'urgent' | 'emergency' };
}

function AddToQueueSheetBody(props: AddToQueueSheetProps) {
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
    assist,
  } = props;
  const { t } = useTranslation();
  const list = queues.data ?? [];
  const assistApplied = useRef(false);
  const [queueUuid, setQueueUuid] = useState<string | undefined>(undefined);
  const [priority, setPriority] = useState<string | undefined>(undefined);
  const [visitType, setVisitType] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<WriteError>(null);
  const queueKey = list.map((q) => q.uuid).join(',');
  // BUG-0161: until the effect below has picked it, the queue it will pick (the default, else the first) is the one
  // shown, so the Priority row is there in the first frame with the queues (it no longer appears one frame later)
  const firstPick = open && !queueUuid && list.length ? (list.find((q) => q.uuid === defaultQueueUuid) ?? list[0]).uuid : undefined;
  const queue = list.find((q) => q.uuid === (queueUuid ?? firstPick));
  const typeKey = (visitTypes.data ?? []).map((v) => v.uuid).join(',');
  useEffect(() => {
    if (open) {
      setError(null);
    } else {
      assistApplied.current = false;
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
  useEffect(() => {
    // BUG-0054 (after the default pickers, so it wins in the same commit): apply the assistant's queue + priority words once the queues are loaded (the user can still change both)
    if (!open || !assist || assistApplied.current || !queueKey) {
      return;
    }
    assistApplied.current = true;
    const all = queues.data ?? [];
    const target = queueNamed(assist.queue, all) ?? all.find((q) => q.uuid === queueUuid) ?? all.find((q) => q.uuid === defaultQueueUuid) ?? all[0];
    if (target) {
      setQueueUuid(target.uuid);
      setPriority(raisePriority(target, target.priorities[0]?.uuid, assist.priority));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, assist, queueKey]);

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
      setError(httpStatus(e) === 403 ? 'forbidden' : isNotConfirmed(e) ? 'unknown' : 'failed');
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
      // BUG-0161 / BUG-0191: opened before the queues (or the visit types): one height until they land
      ready={Boolean((queues.data || queues.error) && (hasVisit || visitTypes.data || visitTypes.error))}
      footer={
        <>
          <LeaveButton saving={busy} onLeave={onClose}>
            {t('cancel', 'Cancel')}
          </LeaveButton>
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
      {error === 'unknown' ? (
            <NotConfirmed safeAgain />
          ) : error ? (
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
        <SectionError message={t('queuesFailed', "Queues didn't load. Try again.")} onRetry={queues.retry} error={queues.error} />
      ) : !queues.data ? (
        // BUG-0161: the content's shape (Queue rows + the Priority row), so nothing moves when the queues land
        <AddToQueueSkeletonBody shape={addToQueueShape(undefined, undefined)} hasVisit label={t('loadingQueues', 'Loading queues')} />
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
        // BUG-0161: the same part (and loading rows) as the frame's
        <NoVisitPart locationName={locationName} rows={ADD_TO_QUEUE_GUESS.visitTypeRows}>
          {visitTypes.data ? (
            <ChoiceList
              label={t('visitType', 'Visit type')}
              options={visitTypes.data.map((v) => ({ key: v.uuid, label: v.name }))}
              value={visitType}
              onChange={setVisitType}
            />
          ) : undefined}
        </NoVisitPart>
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

/** BUG-0475: every opening is its own sheet, so a late answer never reaches the next one. */
export const AddToQueueSheet = perOpening(AddToQueueSheetBody, (p) => ({ open: p.open }));

// TASK-0056 part 2: useAddToQueue is in ./add-to-queue (the summary needs the hook, not this screen); re-exported.
export { useAddToQueue } from './add-to-queue';
