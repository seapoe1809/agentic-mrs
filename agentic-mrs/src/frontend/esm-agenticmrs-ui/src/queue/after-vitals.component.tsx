/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useState } from 'react';
import dayjs from 'dayjs';
import { useNavigate } from 'react-router-dom';
import { useConfig } from '@openmrs/esm-framework';
import { useSaveSpot } from '../hooks/useSaveSpot';
import { NotConfirmed } from '../components/not-confirmed.component';
import { isNotConfirmed } from '../utils/settle';
import { useTranslation } from '../utils/i18n';
import { useSession } from '../utils/server-text';
import type { AgenticConfig } from '../config-schema';
import { Alert, AlertBadge } from '../components/alert.component';
import BottomActionBar from '../components/bottom-action-bar.component';
import type { BannerPatient } from '../components/patient-banner-compact.component';
import { displayName } from '../components/patient-banner-compact.component';
import { Button, Card, Label, kitStyles } from '../kit/primitives.component';
import { useOnline } from '../hooks/useOnline';
import { exitFormTo } from '../hooks/useLeaveGuard';
import AppShell from '../shell/app-shell.component';
import PatientHeader from '../screens/patient-header.component';
import { httpStatus } from '../utils/errors';
import type { QueueEntryRow } from '../resources/today.resource';
import { nextQueueFor, statusUuid, suggestPriority, usePatientQueueEntries, useQueues } from '../resources/queue.resource';
import { SendToQueueFor, useSendToQueue } from './send-to-queue.component';

// TASK-0041 #6: the nurse's loop after "Save vitals" for a patient waiting in a queue. Instead of going back to the
// summary (then Send to…, Send, back to the queue: 4 taps), the saved screen offers the hand-off in one tap
// ("Send to Outpatient Consultation", priority as the Send to sheet would suggest: Urgent when values were critical)
// and "Next patient" (back to the queue, the next Call in focused). Both are explicit human taps; nothing is sent
// automatically. "Other queue or priority…" opens the full Send to sheet.

export interface SavedCritical {
  key: string;
  label: string;
  value: string;
  word: string;
}

export interface AfterVitalsProps {
  patientUuid: string;
  patient?: BannerPatient;
  visit?: { type: string; started?: string } | null;
  /** The queue entry the patient was in when vitals were saved. */
  entry: QueueEntryRow;
  /** Values the nurse confirmed as critical in this save (same checks as the "Check N values" sheet). */
  critical: Array<SavedCritical>;
  savedAt: Date;
}

export default function AfterVitals({ patientUuid, patient, visit, entry, critical, savedAt }: AfterVitalsProps) {
  const { t } = useTranslation();
  const atSpot = useSaveSpot(patientUuid); // BUG-0450
  const navigate = useNavigate();
  const config = useConfig<AgenticConfig>();
  const session = useSession();
  const online = useOnline();
  const queues = useQueues(session?.sessionLocation?.uuid);
  const live = usePatientQueueEntries(patientUuid);
  const send = useSendToQueue();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<'forbidden' | 'failed' | 'unknown' | null>(null);
  const [other, setOther] = useState(false);
  const name = patient ? displayName(patient) : entry.patient.name;
  // where the patient is now (refreshed after a send or an Undo from the toast)
  const now = live.data?.[0] ?? (live.data ? undefined : entry);
  const stillHere = Boolean(now && now.queueUuid === entry.queueUuid);
  const target = nextQueueFor(entry.queueUuid, queues.data ?? [], config.queue?.handOff);
  const waiting = statusUuid(target, config.queueStatus.waiting);
  const priority = suggestPriority(target, entry.priority, config.queue?.urgentPriorityNames, critical.length > 0);
  const priorityName = target?.priorities.find((p) => p.uuid === priority)?.name;
  const canSend = stillHere && Boolean(target && waiting) && online;

  const sendNow = async () => {
    if (!target || !waiting || !now) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await atSpot({ what: t('leftSendTo', 'Send to {{queue}}', { queue: target.name, interpolation: { escapeValue: false } }), patientName: name, record: '/queue' }, (spot) =>
        send({ ...now, patient: { ...now.patient, name } }, { queue: target, statusUuid: waiting, priorityUuid: priority }, spot.toast),
      );
      live.retry();
    } catch (e) {
      setError(httpStatus(e) === 403 ? 'forbidden' : isNotConfirmed(e) ? 'unknown' : 'failed');
    } finally {
      setBusy(false);
    }
  };
  // BUG-0075: this screen sits on the vitals form's history entry. Leaving it must not stack the next screen on top
  // of that entry, or the next system Back opens an empty vitals form (an invitation to enter the vitals twice).
  // Next patient replaces the entry; the summary steps back over it (exitFormTo).
  const nextPatient = () => navigate('/queue', { replace: true, state: { nextPatient: true } });
  const summary = `/patient/${encodeURIComponent(patientUuid)}/summary`;
  const toSummary = () => exitFormTo(navigate, summary);
  const sendLabel = target
    ? t('sendToNamed', 'Send to {{queue}}', { queue: target.name, interpolation: { escapeValue: false } })
    : t('send', 'Send');

  return (
    <AppShell
      title={t('vitalsSavedTitle', 'Vitals saved')}
      crumb={name}
      back={{ label: t('backToSummary', 'Back to summary'), to: summary, onBack: toSummary }}
      actionBar={
        <BottomActionBar>
          {/* BUG-0055: "Next patient" stays in the left slot in both states (the nurse's next tap lands on it); only the
              right slot changes: Send while the patient waits here, Open summary once they have moved on. */}
          <Button key="next" variant={stillHere && target ? 'secondary' : 'primary'} onClick={nextPatient} disabled={busy} data-testid="next-patient">
            {t('nextPatient', 'Next patient')}
          </Button>
          {stillHere && target ? (
            <Button key="send" variant="primary" onClick={sendNow} disabled={busy || !canSend} data-testid="after-vitals-send" className={kitStyles.btnWrap}>
              {busy ? t('sending', 'Sending…') : sendLabel}
            </Button>
          ) : (
            <Button key="summary" variant="secondary" onClick={toSummary} data-testid="after-vitals-summary">
              {t('openSummary', 'Open summary')}
            </Button>
          )}
        </BottomActionBar>
      }
    >
      <PatientHeader patientUuid={patientUuid} patient={patient} visit={visit} />
      <Alert level="success" role="status" title={t('vitalsSavedAt', 'Vitals saved at {{time}}.', { time: dayjs(savedAt).format('HH:mm') })}>
        {critical.length ? (
          <span data-testid="after-vitals-critical">
            <AlertBadge level="critical">
              {t('savedCriticalList', 'Critical: {{list}}', {
                list: critical.map((c) => `${c.label} ${c.value}`).join(', '),
                interpolation: { escapeValue: false },
              })}
            </AlertBadge>{' '}
            {t('tellClinician', 'Tell the doctor now, not only through the queue.')}
          </span>
        ) : null}
      </Alert>
      <Card>
        <Label as="p">{t('nextStep', 'Next step')}</Label>
        {now ? (
          <p className={kitStyles.small} style={{ margin: 0 }} data-testid="after-vitals-now">
            {t('sendNow', 'Now: {{queue}} · {{status}}{{priority}}', {
              queue: now.queue ?? '',
              status: now.status,
              priority: now.priority ? ` · ${now.priority}` : '',
              interpolation: { escapeValue: false },
            })}
          </p>
        ) : (
          <p className={kitStyles.small} style={{ margin: 0 }}>
            {t('afterVitalsOutOfQueue', 'Not in a queue any more.')}
          </p>
        )}
        {stillHere && target ? (
          <p className={kitStyles.small} style={{ margin: 0 }} data-testid="after-vitals-plan">
            {critical.length && priorityName
              ? t('afterVitalsPlanUrgent', '"{{action}}" sends {{name}} as {{priority}}, because values were critical.', {
                  action: sendLabel,
                  name,
                  priority: priorityName,
                  interpolation: { escapeValue: false },
                })
              : t('afterVitalsPlan', '"{{action}}" sends {{name}}{{priority}}. The visit stays open.', {
                  action: sendLabel,
                  name,
                  priority: priorityName ? ` (${priorityName})` : '',
                  interpolation: { escapeValue: false },
                })}
          </p>
        ) : null}
        {stillHere ? (
          <Button variant="ghost" size="sm" onClick={() => setOther(true)} disabled={busy || !online}>
            {t('otherQueueOrPriority', 'Other queue or priority…')}
          </Button>
        ) : null}
        {!online ? <Alert level="info" role="status" title={t('offlineSendQueue', 'Offline. Connect to change the queue.')} /> : null}
        {stillHere && queues.data && !target ? (
          <Alert level="warning" title={t('noOtherQueue', 'There is no other queue at this location. Ask your clinic admin to set one up.')} />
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
                    queue: entry.queue ?? '',
                    interpolation: { escapeValue: false },
                  })
            }
          />
        ) : null}
      </Card>
      {other && now ? (
        <SendToQueueFor
          entry={{ ...now, patient: { ...now.patient, name } }}
          suggestUrgent={critical.length > 0}
          onClose={() => {
            setOther(false);
            live.retry();
          }}
        />
      ) : null}
    </AppShell>
  );
}
