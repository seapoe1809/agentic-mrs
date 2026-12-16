/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { useTranslation } from '../utils/i18n';
import { useConfig } from '@openmrs/esm-framework';
import { usePatient, useSession } from '../utils/server-text';
import { type BannerPatient, displayName } from '../components/patient-banner-compact.component';
import type { AgenticConfig } from '../config-schema';
import { Alert } from '../components/alert.component';
import { SectionError } from '../components/section.component';
import { useVisitStart } from '../components/visit-sheets.component';
import { Button } from '../kit/primitives.component';
import { Sheet } from '../kit/overlays.component';
import { useOnline } from '../hooks/useOnline';
import { useActiveVisit } from '../resources/patient-summary.resource';
import { usePatientQueueEntries, useQueues } from '../resources/queue.resource';
import { AddToQueueSheet, useAddToQueue } from './queue.component';
import { SendToQueueFor } from './send-to-queue.component';
import { useShowButton } from '../shell/buttons';

export interface AddToQueueForProps {
  patientUuid: string;
  /** Shown above the title; empty = read from the (cached) patient record. */
  patientName?: string;
  onClose: () => void;
}

/**
 * TASK-0028: "Add to queue" from anywhere a patient is shown (Patients list row, chart menu). The same sheet and the
 * same existing queue module REST as the summary (POST /visit-queue-entry; a visit is started first when there is
 * none). Mount it only while open: it loads the patient's visit, open queue entries and the location's queues.
 * Already queued: says where, offers nothing else (one open entry per patient, as the summary).
 */
export default function AddToQueueFor({ patientUuid, patientName: givenName, onClose }: AddToQueueForProps) {
  const { t } = useTranslation();
  const { patient } = usePatient(givenName ? '' : patientUuid);
  const patientName = givenName || (patient ? displayName(patient as BannerPatient) : '');
  const config = useConfig<AgenticConfig>();
  const session = useSession();
  const online = useOnline();
  const visit = useActiveVisit(patientUuid);
  const entries = usePatientQueueEntries(patientUuid);
  const queues = useQueues(session?.sessionLocation?.uuid);
  const visitStart = useVisitStart(patientUuid);
  const add = useAddToQueue(patientUuid, visit.data?.uuid ?? undefined);
  const showButton = useShowButton();

  const failed = visit.error || entries.error;
  const loading = !failed && (visit.data === undefined || entries.data === undefined);
  // TASK-0039 #4: already queued -> the hand-off sheet (move to the next queue, priority kept) instead of a dead end
  if (!failed && entries.data && entries.data.length > 0 && showButton('queue.callIn')) {
    return (
      <SendToQueueFor
        entry={{ ...entries.data[0], patient: { ...entries.data[0].patient, name: patientName || entries.data[0].patient.name } }}
        onClose={onClose}
      />
    );
  }
  if (failed || (entries.data && entries.data.length > 0)) {
    const e = entries.data?.[0];
    return (
      <Sheet
        open
        onClose={onClose}
        kicker={patientName}
        title={t('addToQueue', 'Add to queue')}
        footer={<Button onClick={onClose}>{t('close', 'Close')}</Button>}
      >
        {failed ? (
          <SectionError
            message={t('queueCheckFailed', "Couldn't check this patient's visit and queue. Try again.")}
            onRetry={() => {
              visit.retry();
              entries.retry();
            }}
          />
        ) : (
          <Alert
            level="info"
            role="status"
            title={t('alreadyInQueue', 'Already in {{queue}}: {{status}}.', {
              queue: e?.queue ?? t('queueTitle', 'Queue'),
              status: e?.status ?? '',
              interpolation: { escapeValue: false },
            })}
          >
            {t('alreadyInQueueNext', 'Open the Queue to call them in or mark them done.')}
          </Alert>
        )}
      </Sheet>
    );
  }
  // While the visit / queue check loads, the same sheet shows its loading list (one sheet, no remount).
  return (
    <AddToQueueSheet
      open
      onClose={onClose}
      patientName={patientName}
      queues={loading ? { ...queues, data: undefined, error: undefined } : queues}
      hasVisit={loading || Boolean(visit.data)}
      visitTypes={visitStart.visitTypes}
      defaultVisitTypeUuid={visitStart.defaultVisitTypeUuid}
      defaultQueueUuid={config.queue?.defaultQueueUuid || undefined}
      locationName={visitStart.locationName}
      waitingNames={config.queueStatus.waiting}
      online={online}
      onAdd={add}
    />
  );
}
