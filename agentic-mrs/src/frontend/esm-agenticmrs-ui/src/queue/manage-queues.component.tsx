/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useMemo, useState } from 'react';
import { RowWaitBadge } from '../components/row-wait.component';
import { useEnded } from '../resources/list-currency';
import { useSaveSpot } from '../hooks/useSaveSpot';
import { perOpening } from '../hooks/per-opening';
import { LeaveButton } from '../components/leave-button.component';
import { isNotConfirmed } from '../utils/settle';
import { useTranslation } from '../utils/i18n';
import { useSession } from '../utils/server-text';
import { Alert } from '../components/alert.component';
import { EmptyLine, SectionError } from '../components/section.component';
import LocationPicker from '../components/location-picker.component';
import { useDiscardGuard } from '../components/discard-guard.component';
import { SaveErrorAlert, type SaveError, toSaveError } from '../patient-summary/edit-common';
import { Button, kitStyles } from '../kit/primitives.component';
import { ChoiceList, Field, List, ListRow, Section, SkeletonList } from '../kit/collections.component';
import { Sheet, showToast } from '../kit/overlays.component';
import AppShell from '../shell/app-shell.component';
import { PlusIcon } from '../shell/icons.component';
import { useOnline } from '../hooks/useOnline';
import { useClientUuid, useSaveOutcomeCopy } from '../hooks/useClientUuid';
import { saveOnceAndRenew } from '../utils/client-uuid';
import { httpStatus, isPermissionDenied } from '../utils/errors';
import { type LoginLocation, useLoginLocations } from '../resources/session.resource';
import type { TrackedResult } from '../resources/use-tracked-swr';
import {
  type AdminQueue,
  type QueueDraft,
  type QueueService,
  createQueue,
  retireQueue,
  sameNameQueue,
  updateQueue,
  useAdminQueues,
  useQueueOpenCount,
  useQueueServices,
  useRefreshQueueLists,
  verifyQueue,
} from '../resources/queue-admin.resource';
import { type ManageCan, useCanManageQueues } from './manage-queues-link.component';
import styles from './manage-queues.scss';

// TASK-0059 Manage queues (docs/design/screens/queue.md "Manage queues"): admins add, edit and retire queues on the
// phone. Every write is one human tap on a Save / Retire button; nothing is changed by the assistant.

type Loaded<T> = Pick<TrackedResult<T>, 'data' | 'error' | 'retry' | 'readAt'>;

export interface ManageQueuesViewProps {
  queues: Loaded<Array<AdminQueue>>;
  services: Loaded<Array<QueueService>>;
  locations: Loaded<Array<LoginLocation>>;
  sessionLocation?: { uuid?: string; display?: string };
  online: boolean;
  can: ManageCan;
}

type Editing = { mode: 'add' } | { mode: 'edit'; queue: AdminQueue } | null;

export function ManageQueuesView({ queues, services, locations, sessionLocation, online, can }: ManageQueuesViewProps) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState<Editing>(null);
  const [retiring, setRetiring] = useState<AdminQueue | null>(null);
  const list = queues.data ?? [];
  const ended = useEnded(queues.readAt); // BUG-0478
  const canOpen = can.edit || can.retire;

  // the session location first (most admins set up the place they are standing in), then the others A-Z
  const groups = useMemo(() => {
    const by = new Map<string, { name: string; rows: Array<AdminQueue> }>();
    for (const q of list) {
      const key = q.locationUuid ?? '';
      const g = by.get(key) ?? { name: q.locationName ?? t('noQueueLocation', 'No location'), rows: [] };
      g.rows.push(q);
      by.set(key, g);
    }
    return [...by.entries()]
      .sort(([a, ga], [b, gb]) => Number(b === sessionLocation?.uuid) - Number(a === sessionLocation?.uuid) || ga.name.localeCompare(gb.name))
      .map(([key, g]) => ({ key, ...g }));
  }, [list, sessionLocation?.uuid, t]);

  const add = can.create ? (
    <Button variant="primary" size="lg" onClick={() => setEditing({ mode: 'add' })} disabled={!online}>
      <PlusIcon />
      {t('addQueue', 'Add queue')}
    </Button>
  ) : undefined;

  let body: React.ReactNode;
  if (!can.create && !canOpen) {
    body = <EmptyLine always>{t('noManageQueuesAccess', "You don't have access to manage queues. Ask your clinic admin.")}</EmptyLine>;
  } else if (httpStatus(queues.error) === 404) {
    body = <EmptyLine always>{t('queueNotInstalled', 'Queues are not set up on this server.')}</EmptyLine>;
  } else if (queues.error) {
    body = <SectionError message={t('queuesFailed', "Queues didn't load. Try again.")} onRetry={queues.retry} error={queues.error} />;
  } else if (!queues.data) {
    body = <SkeletonList rows={4} label={t('loadingQueues', 'Loading queues')} />;
  } else if (!list.length) {
    body = (
      <EmptyLine
        action={
          can.create ? (
            <Button variant="primary" onClick={() => setEditing({ mode: 'add' })} disabled={!online}>
              {t('addFirstQueue', 'Add the first queue')}
            </Button>
          ) : undefined
        }
      >
        {t('noQueuesYet', 'No queues yet. Add one so staff can line patients up, for example Triage.')}
      </EmptyLine>
    );
  } else {
    body = groups.map((g) => (
      <Section key={g.key} title={g.name} meta={String(g.rows.length)}>
        <List label={g.name}>
          {g.rows.map((q) => (
            <ListRow
              key={q.uuid}
              title={q.name}
              subtitle={[q.serviceName, q.description].filter(Boolean).join(' · ') || undefined}
              ariaLabel={canOpen ? t('editQueueAria', 'Edit {{name}}', { name: q.name, interpolation: { escapeValue: false } }) : undefined}
              extra={ended(q.uuid) ? <RowWaitBadge wait="saved" /> : undefined}
              onClick={canOpen && !ended(q.uuid) ? () => setEditing({ mode: 'edit', queue: q }) : undefined}
            />
          ))}
        </List>
      </Section>
    ));
  }

  return (
    <AppShell
      title={t('manageQueues', 'Manage queues')}
      crumb={sessionLocation?.display}
      back={{ label: t('queueTitle', 'Queue'), to: -1, fallback: '/queue' }}
      fab={list.length || queues.error ? add : undefined}
    >
      {!online && (can.create || canOpen) ? (
        <Alert level="info" role="status" title={t('manageQueuesOffline', 'Offline. Connect to add or change queues.')} />
      ) : null}
      {body}
      {editing ? (
        <QueueFormSheet
          key={editing.mode === 'edit' ? editing.queue.uuid : 'add'}
          queue={editing.mode === 'edit' ? editing.queue : undefined}
          queues={list}
          services={services}
          locations={locations}
          defaultLocationUuid={sessionLocation?.uuid}
          online={online}
          canEdit={editing.mode === 'add' ? can.create : can.edit}
          canRetire={editing.mode === 'edit' && can.retire}
          onClose={() => setEditing(null)}
          onRetire={(q) => {
            setEditing(null);
            setRetiring(q);
          }}
        />
      ) : null}
      {retiring ? <RetireQueueSheet queue={retiring} online={online} onClose={() => setRetiring(null)} /> : null}
    </AppShell>
  );
}

// ---------------- add / edit ----------------

export interface QueueFormSheetProps {
  /** Absent = add a new queue. */
  queue?: AdminQueue;
  /** Every open queue (the same-name check). */
  queues: Array<AdminQueue>;
  services: Loaded<Array<QueueService>>;
  locations: Loaded<Array<LoginLocation>>;
  defaultLocationUuid?: string;
  online: boolean;
  /** Add: queue.create; edit: queue.edit. False = the fields are read-only and there is no Save. */
  canEdit: boolean;
  canRetire: boolean;
  onClose: () => void;
  onRetire: (q: AdminQueue) => void;
}

function QueueFormSheetBody({ queue, queues, services, locations, defaultLocationUuid, online, canEdit, canRetire, onClose, onRetire }: QueueFormSheetProps) {
  const { t } = useTranslation();
  const refreshLists = useRefreshQueueLists();
  const atSpot = useSaveSpot(); // BUG-0475
  const outcome = useSaveOutcomeCopy();
  // TASK-0052 (ADR 0014): one queue uuid per "Add queue" sheet, the same on every Try again
  const [uuid, renew, ids] = useClientUuid();
  const start: QueueDraft = {
    name: queue?.name ?? '',
    description: queue?.description ?? '',
    serviceUuid: queue?.serviceUuid ?? '',
    locationUuid: queue?.locationUuid ?? defaultLocationUuid ?? '',
  };
  const [d, setD] = useState<QueueDraft>(start);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<SaveError | null>(null);
  const set = (patch: Partial<QueueDraft>) => setD((x) => ({ ...x, ...patch }));
  const dirty = (Object.keys(start) as Array<keyof QueueDraft>).some((k) => (d[k] ?? '').trim() !== (start[k] ?? '').trim());
  const guard = useDiscardGuard(dirty && !busy, onClose);

  const name = d.name.trim();
  const clash = sameNameQueue(queues, name, d.locationUuid, queue?.uuid);
  // a queue saved earlier with a service that is no longer in the set still shows (and keeps) its service
  const serviceOptions = useMemo(() => {
    const opts = (services.data ?? []).map((s) => ({ key: s.uuid, label: s.name }));
    if (queue?.serviceUuid && !opts.some((o) => o.key === queue.serviceUuid)) {
      opts.unshift({ key: queue.serviceUuid, label: queue.serviceName ?? queue.serviceUuid });
    }
    return opts;
  }, [services.data, queue?.serviceUuid, queue?.serviceName]);
  const missing = !name ? 'name' : !d.serviceUuid ? 'service' : !d.locationUuid ? 'location' : null;
  const canSave = canEdit && online && !busy && !missing && !clash && (!queue || dirty);

  const save = async () => {
    if (!canSave) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await atSpot({ item: queue ? `queue:${queue.uuid}` : undefined, what: `${queue ? t('editQueue', 'Edit queue') : t('addQueue', 'Add queue')}: ${name}`, noPatient: true, record: '/queue/manage' }, async (spot) => {
      if (queue) {
        await updateQueue(queue.uuid, d);
        refreshLists();
        spot.toast(t('queueSavedToast', 'Changes to {{name}} saved.', { name, interpolation: { escapeValue: false } }));
      } else {
        const edited = ids.editedSinceFirstTry(d);
        const res = await saveOnceAndRenew(renew, {
          uuid,
          post: () => createQueue(d, uuid),
          verify: verifyQueue,
          sameRecord: (r) => r.uuid === uuid,
        });
        refreshLists();
        outcome.on(spot).announce(res.outcome, edited, t('queueAddedToast', '{{name}} added. Staff can add patients to it now.', { name, interpolation: { escapeValue: false } }));
      }
      });
      onClose();
    } catch (e) {
      setError(toSaveError(e));
    } finally {
      setBusy(false);
    }
  };

  const title = queue ? t('editQueue', 'Edit queue') : t('addQueue', 'Add queue');
  return (
    <>
      <Sheet
        open
        onClose={guard.requestClose}
        kicker={queue ? queue.name : t('manageQueues', 'Manage queues')}
        title={title}
        footer={
          <>
            <LeaveButton saving={busy} onLeave={guard.requestClose}>
              {canEdit ? t('cancel', 'Cancel') : t('close', 'Close')}
            </LeaveButton>
            {canEdit ? (
              <Button variant="primary" onClick={save} disabled={!canSave}>
                {busy ? t('saving', 'Saving…') : queue ? t('saveChanges', 'Save changes') : t('addQueue', 'Add queue')}
              </Button>
            ) : null}
          </>
        }
      >
        <div className={styles.form}>
          <SaveErrorAlert
            error={error}
            forbidden={t('noManageQueuesAccess', "You don't have access to manage queues. Ask your clinic admin.")}
            failed={t('queueSaveFailed', "The queue wasn't saved. Check your connection and try again.")}
          />
          {!online ? <Alert level="info" role="status" title={t('manageQueuesOffline', 'Offline. Connect to add or change queues.')} /> : null}
          <Field
            label={t('queueName', 'Name')}
            value={d.name}
            maxLength={255}
            autoComplete="off"
            readOnly={!canEdit}
            onChange={(e) => set({ name: e.target.value })}
            hint={t('queueNameHint', 'As staff say it, for example "Triage" or "Eye clinic".')}
            error={
              clash
                ? t('queueNameTaken', 'There is already a queue called "{{name}}" here. Use another name.', {
                    name: clash.name,
                    interpolation: { escapeValue: false },
                  })
                : undefined
            }
          />
          <Field
            label={t('queueDescriptionOptional', 'Description (optional)')}
            value={d.description ?? ''}
            maxLength={255}
            autoComplete="off"
            readOnly={!canEdit}
            onChange={(e) => set({ description: e.target.value })}
          />
          <div className={styles.group}>
            <span className={kitStyles.label}>{t('queueService', 'Service')}</span>
            {services.error ? (
              isPermissionDenied(services.error) ? (
                <Alert level="warning" title={t('queueServicesNoAccess', "You don't have access to the list of services. Ask your clinic admin.")} />
              ) : (
                <SectionError message={t('queueServicesFailed', "Services didn't load. Try again.")} onRetry={services.retry} error={services.error} />
              )
            ) : !services.data ? (
              <SkeletonList rows={2} label={t('loadingServices', 'Loading services')} />
            ) : !serviceOptions.length ? (
              <Alert
                level="warning"
                title={t('noQueueServices', 'No queue services are set up yet. Ask your clinic admin to add them (for example Triage, Consultation).')}
              />
            ) : (
              <ChoiceList<string>
                label={t('queueService', 'Service')}
                value={d.serviceUuid || undefined}
                onChange={(k) => canEdit && set({ serviceUuid: k })}
                options={serviceOptions}
              />
            )}
          </div>
          {canEdit ? (
            <LocationPicker
              label={t('queueLocation', 'Location')}
              value={d.locationUuid || undefined}
              placeholder={queue?.locationName}
              locations={locations}
              onPick={(l) => set({ locationUuid: l.uuid })}
            />
          ) : (
            <p className={kitStyles.small}>{queue?.locationName}</p>
          )}
          {missing && canEdit && (d.name || d.serviceUuid) ? (
            <p className={kitStyles.small} role="status">
              {missing === 'name'
                ? t('queueNeedsName', 'Add a name to save.')
                : missing === 'service'
                  ? t('queueNeedsService', 'Choose a service to save.')
                  : t('queueNeedsLocation', 'Choose a location to save.')}
            </p>
          ) : null}
          {queue && canRetire ? (
            <div className={styles.retire}>
              <Button variant="danger" block onClick={() => onRetire(queue)} disabled={busy || !online}>
                {t('retireQueueEllipsis', 'Retire queue…')}
              </Button>
            </div>
          ) : null}
        </div>
      </Sheet>
      {guard.prompt}
    </>
  );
}

/** BUG-0475: every opening is its own sheet, so a late answer never reaches the next one. */
export const QueueFormSheet = perOpening(QueueFormSheetBody, (p) => ({ open: true }));

// ---------------- retire (confirm step) ----------------

function RetireQueueSheetBody({ queue, online, onClose }: { queue: AdminQueue; online: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const refreshLists = useRefreshQueueLists();
  const atSpot = useSaveSpot(); // BUG-0475
  const open = useQueueOpenCount(queue.uuid);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<'forbidden' | 'unknown' | 'failed' | null>(null);
  const waiting = open.data ?? 0;
  const ready = open.data !== undefined && !open.error;
  const name = { name: queue.name, interpolation: { escapeValue: false } };

  const retire = async () => {
    if (busy || !ready || waiting > 0 || !online) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await atSpot({ item: `queue:${queue.uuid}`, what: `${t('retireQueue', 'Retire queue')}: ${queue.name}`, noPatient: true, record: '/queue/manage' }, async (spot) => {
        await retireQueue(queue.uuid);
        refreshLists();
        spot.toast(t('queueRetiredToast', '{{name}} retired.', name));
      });
      onClose();
    } catch (e) {
      setError(isPermissionDenied(e) ? 'forbidden' : isNotConfirmed(e) ? 'unknown' : 'failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open
      onClose={onClose}
      kicker={queue.locationName}
      title={t('retireQueueQ', 'Retire {{name}}?', name)}
      footer={
        <>
          <LeaveButton saving={busy} onLeave={onClose}>
            {t('keepQueue', 'Keep queue')}
          </LeaveButton>
          <Button variant="danger" onClick={retire} disabled={busy || !ready || waiting > 0 || !online}>
            {busy ? t('retiring', 'Retiring…') : t('retireQueue', 'Retire queue')}
          </Button>
        </>
      }
    >
      <p className={kitStyles.small} style={{ margin: 0 }}>
        {t(
          'retireQueueNote',
          'Staff will no longer see it in Add to queue, Send to or on the Queue board. Past visits keep their queue history.',
        )}
      </p>
      {error ? (
        <Alert
          level="critical"
          role="alert"
          title={
            error === 'unknown'
              ? t('queueRetireNotConfirmed', 'Not confirmed. The server did not answer, so the queue may already be retired. Check the list, then try again.')
              : error === 'forbidden'
              ? t('noManageQueuesAccess', "You don't have access to manage queues. Ask your clinic admin.")
              : t('queueRetireFailed', "The queue wasn't retired. Check your connection and try again.")
          }
        />
      ) : null}
      {open.error ? (
        <SectionError message={t('queueCountFailed', "Couldn't check who is in this queue. Try again.")} onRetry={open.retry} error={open.error} />
      ) : !ready ? (
        <p className={kitStyles.small} role="status">
          {t('queueCountChecking', 'Checking who is in this queue…')}
        </p>
      ) : waiting > 0 ? (
        <Alert
          level="warning"
          role="status"
          title={t('queueStillHasPatients', '{{count}} patients are still in this queue. Send them on or mark them done first.', {
            defaultValue_one: '{{count}} patient is still in this queue. Send them on or mark them done first.',
            count: waiting,
          })}
        />
      ) : null}
      {!online ? <Alert level="info" role="status" title={t('manageQueuesOffline', 'Offline. Connect to add or change queues.')} /> : null}
    </Sheet>
  );
}

/** BUG-0475: every opening is its own sheet, so a late answer never reaches the next one. */
export const RetireQueueSheet = perOpening(RetireQueueSheetBody, (p) => ({ open: true, item: p.queue.uuid }));

// ---------------- screen ----------------

export default function ManageQueuesScreen() {
  const session = useSession();
  const online = useOnline();
  const can = useCanManageQueues();
  const queues = useAdminQueues(can.any);
  const services = useQueueServices(can.create || can.edit);
  const locations = useLoginLocations(can.create || can.edit);
  return (
    <ManageQueuesView
      queues={queues}
      services={services}
      locations={locations}
      sessionLocation={session?.sessionLocation}
      online={online}
      can={can}
    />
  );
}
