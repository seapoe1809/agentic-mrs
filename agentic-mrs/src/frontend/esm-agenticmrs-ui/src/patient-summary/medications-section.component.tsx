/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useState } from 'react';
import { useTranslation } from '../utils/i18n';
import { ConfigurableLink } from '@openmrs/esm-framework';
import { Alert, AlertBadge } from '../components/alert.component';
import { Button } from '../kit/primitives.component';
import { EmptyLine, Section, SectionError, SectionSkeleton } from '../components/section.component';
import { Field, List, ListRow } from '../kit/collections.component';
import { Sheet } from '../kit/overlays.component';
import { kitStyles } from '../kit/primitives.component';
import type { MedicationItem, MedicationSummary } from '../resources/patient-summary.resource';
import { type SaveError, SaveErrorAlert, toSaveError } from './edit-common';
import editStyles from './summary-edit.scss';
import type { PagedResult } from '../resources/paging';
import { phonePatientPath } from '../utils/paths';
import styles from './summary-sections.scss';

const SHOWN = 3;

interface Props {
  result: PagedResult<MedicationSummary>;
  patientUuid: string;
  chartBasePath: string;
  savedAtStamp?: Date;
  /**
   * Medicines review (TASK-0022): stop one medicine (the confirm sheet's "Stop medicine" tap; reuses the order
   * discontinue flow). Absent = no Stop buttons.
   */
  onStop?: (m: MedicationItem, reason: string) => Promise<void>;
  /** Why stopping is not possible right now (offline, no visit, no provider record); shown in the sheet. */
  stopBlocked?: string;
  /** "Add medicine": opens the drug order form (Sign order). Absent = no button. */
  onAdd?: () => void;
}

/** Stop-one-medicine confirm sheet. Nothing is written until "Stop medicine". */
function StopMedicineSheet({
  med,
  onClose,
  onStop,
  blocked,
}: {
  med: MedicationItem | null;
  onClose: () => void;
  onStop: (m: MedicationItem, reason: string) => Promise<void>;
  blocked?: string;
}) {
  const { t } = useTranslation();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<SaveError | null>(null);
  const close = () => {
    setReason('');
    setError(null);
    onClose();
  };
  const confirm = async () => {
    if (!med || busy || blocked) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onStop(med, reason);
      setReason('');
      onClose();
    } catch (e) {
      setError(toSaveError(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet
      open={Boolean(med)}
      onClose={close}
      title={t('stopMedicineQ', 'Stop this medicine?')}
      footer={
        <>
          <Button onClick={close} disabled={busy}>
            {t('keepMedicine', 'Keep medicine')}
          </Button>
          <Button variant="danger" onClick={confirm} disabled={busy || Boolean(blocked)}>
            {busy ? t('stopping', 'Stopping…') : t('stopMedicine', 'Stop medicine')}
          </Button>
        </>
      }
    >
      {med ? (
        <div className={editStyles.form}>
          <p>
            <b>{med.name}</b>
            {[med.dose, med.route, med.frequency].filter(Boolean).length ? (
              <span className={kitStyles.small}> · {[med.dose, med.route, med.frequency].filter(Boolean).join(' · ')}</span>
            ) : null}
          </p>
          <Field label={t('stopReason', 'Reason (optional)')} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} disabled={busy} />
          <p className={kitStyles.small}>{t('stopOrderHint', 'The order ends now, under your name. It stays in the record as stopped.')}</p>
          {blocked ? <Alert level="warning" role="status" title={blocked} /> : null}
          <SaveErrorAlert
            error={error}
            forbidden={t('noStopAccess', "You don't have access to stop orders. Ask your clinic admin if you need it.")}
            failed={t('medicineNotStopped', 'Medicine not stopped. Try again.')}
          />
        </div>
      ) : null}
    </Sheet>
  );
}

/** Active medicines: high-alert first, first 3 shown as dense rows, then "View all N medicines". */
export default function MedicationsSection({ result, patientUuid, chartBasePath, savedAtStamp, onStop, stopBlocked, onAdd }: Props) {
  const { t } = useTranslation();
  const [stopping, setStopping] = useState<MedicationItem | null>(null);
  // Stopped here: shown as "Stopped" without a Stop button until the list reloads (no second discontinue, BUG-0001).
  const [stoppedIds, setStoppedIds] = useState<Array<string>>([]);
  const [expanded, setExpanded] = useState(false);
  const review = Boolean(onStop || onAdd);
  const add = onAdd ? (
    <Button variant="secondary" size="sm" onClick={onAdd}>
      {t('addMedicine', 'Add medicine')}
    </Button>
  ) : undefined;
  const { data, error, isLoading, retry, page } = result;
  const partial = Boolean(page && !page.complete);
  const partialAlert = partial ? (
    <Alert
      level="warning"
      role="status"
      title={t('medicinesPartial', 'Not all medicine orders loaded ({{n}} read).', { n: page?.fetched ?? 0 })}
      actions={
        <Button variant="moss" onClick={retry}>
          {t('tryAgain', 'Try again')}
        </Button>
      }
    >
      {t('medicinesPartialBody', 'An active medicine may be missing here. Check the full medicines list.')}
    </Alert>
  ) : null;
  const title = t('activeMedicines', 'Active medicines');
  let content: React.ReactNode;
  let bare = false;
  if (error) {
    content = <SectionError message={t('medicinesFailed', "Medicines didn't load. Try again.")} onRetry={retry} />;
  } else if (isLoading || !data) {
    content = <SectionSkeleton label={t('loadingMedicines', 'Loading medicines')} />;
  } else if (data.active.length === 0 && partial) {
    content = partialAlert;
  } else if (data.active.length === 0) {
    content = (
      <EmptyLine action={add}>
        {data.everRecorded ? t('noActiveMedicines', 'No active medicines.') : t('medicinesNotRecorded', 'Medicines not recorded.')}
      </EmptyLine>
    );
  } else {
    bare = true;
    content = (
      <>
        {partialAlert}
        <List>
          {data.active.slice(0, expanded ? undefined : SHOWN).map((m) => {
            const stopped = stoppedIds.includes(m.id);
            return (
              <ListRow
                key={m.id}
                title={m.name}
                subtitle={[m.dose, m.route, m.frequency].filter(Boolean).join(' · ') || m.instructions}
                extra={
                  m.highAlert || onStop ? (
                    <>
                      {m.highAlert ? <AlertBadge level="critical">{t('highAlert', 'High-alert')}</AlertBadge> : null}
                      {stopped ? <AlertBadge level="neutral">{t('orderStoppedWord', 'Stopped')}</AlertBadge> : null}
                      {onStop && !stopped ? (
                        <Button variant="ghost" size="sm" onClick={() => setStopping(m)} aria-label={t('stopMedicineNamed', 'Stop {{name}}', { name: m.name })}>
                          {t('stop', 'Stop')}
                        </Button>
                      ) : null}
                    </>
                  ) : undefined
                }
              />
            );
          })}
        </List>
        {review && data.active.length > SHOWN ? (
          <div className={editStyles.actions}>
            <Button variant="ghost" size="sm" onClick={() => setExpanded((x) => !x)} aria-expanded={expanded}>
              {expanded ? t('showFewerMedicines', 'Show fewer') : t('showAllMedicines', 'Show all {{count}} medicines', { count: data.active.length })}
            </Button>
          </div>
        ) : null}
        {!review && data.active.length > SHOWN ? (
          <ConfigurableLink className={styles.link} to={phonePatientPath(patientUuid, 'medicines')}>
            {t('viewAllMedicines', 'View all {{count}} medicines', { count: data.active.length })}
          </ConfigurableLink>
        ) : null}
        {add ? <div className={editStyles.actions}>{add}</div> : null}
      </>
    );
  }
  return (
    <Section id="amrs-meds" title={title} count={data?.active.length || undefined} savedAtStamp={savedAtStamp} bare={bare}>
      {content}
      {onStop ? (
        <StopMedicineSheet
          med={stopping}
          onClose={() => setStopping(null)}
          blocked={stopBlocked}
          onStop={async (m, reason) => {
            await onStop(m, reason);
            setStoppedIds((ids) => [...ids, m.id]);
          }}
        />
      ) : null}
    </Section>
  );
}
