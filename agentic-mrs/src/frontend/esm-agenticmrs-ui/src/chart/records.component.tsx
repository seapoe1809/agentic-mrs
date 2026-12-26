/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useState } from 'react';
import { useNone } from '../hooks/useNone';
import { useSaveSpot } from '../hooks/useSaveSpot';
import { useTranslation } from '../utils/i18n';
import { usePatient } from '../utils/server-text';
import type { BannerPatient } from '../components/patient-banner-compact.component';
import { displayName } from '../components/patient-banner-compact.component';
import { Button, kitStyles } from '../kit/primitives.component';
import { ChipFilter } from '../kit/collections.component';
import { showToast } from '../kit/overlays.component';
import { useOnline } from '../hooks/useOnline';
import AppShell from '../shell/app-shell.component';
import { PlusIcon } from '../shell/icons.component';
import { useShowButton } from '../shell/buttons';
import PatientHeader from '../screens/patient-header.component';
import { type ActiveVisit, useActiveVisit } from '../resources/patient-summary.resource';
import {
  type AttachmentItem,
  type RecordType,
  RECORD_TYPES,
  deleteAttachment,
  useAttachments,
} from '../resources/attachments.resource';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { ALLERGIES_STAY, useRevalidatePatient } from '../resources/revalidate';
import { AttachmentList, AttachSheet, useRecordTypeLabel } from '../notes-ai/attachments.component';
import { isPermissionDenied } from '../utils/errors';
import styles from './chart.scss';

// TASK-0041 #9: Records = the patient's scanned records and photos on their own screen (desktop "Attachments"):
// type chips, newest first (document date when given), in-app viewer with Share / Open in another app, Delete
// (void, "added in error"), Add record (camera or file, type, document date). Menu "Records" opens this screen.

type Filter = 'all' | RecordType | 'untyped';

export interface RecordsViewProps {
  patientUuid: string;
  patient?: BannerPatient;
  patientLoading?: boolean;
  activeVisit?: ActiveVisit | null;
  records: TrackedResult<Array<AttachmentItem>>;
  online: boolean;
  can: { add: boolean; delete: boolean };
  onDelete: (a: AttachmentItem) => Promise<void>;
  onUploaded: () => Promise<void>;
}

export function RecordsView({ patientUuid, patient, patientLoading, activeVisit, records, online, can, onDelete, onUploaded }: RecordsViewProps) {
  const { t } = useTranslation();
  const none = useNone(); // BUG-0496
  const typeLabel = useRecordTypeLabel();
  const [filter, setFilter] = useState<Filter>('all');
  const [adding, setAdding] = useState(false);
  const rows = records.data ?? [];
  const count = (k: Filter) => (k === 'all' ? rows.length : rows.filter((r) => (k === 'untyped' ? !r.type : r.type === k)).length);
  // chips only for types that exist (plus "All"), so the row stays short
  const chips: Array<{ key: Filter; label: string; count: number }> = [
    { key: 'all' as Filter, label: t('all', 'All'), count: none.count(rows.length) },
    ...RECORD_TYPES.filter((k) => count(k) > 0).map((k) => ({ key: k as Filter, label: typeLabel(k), count: count(k) })),
    ...(count('untyped') && count('untyped') < rows.length
      ? [{ key: 'untyped' as Filter, label: t('recordTypeNone', 'No type'), count: count('untyped') }]
      : []),
  ];
  // TASK-0064 v5: the list read is refused for this role (front desk, BUG-0113); AttachmentList says "Not available for
  // your role." and Add record still uploads (toast "Record added to the patient.")
  const noAccess = Boolean(records.error && !records.data && isPermissionDenied(records.error));
  const shown = filter === 'all' ? rows : rows.filter((r) => (filter === 'untyped' ? !r.type : r.type === filter));
  const name = patient ? displayName(patient) : '';
  return (
    <AppShell
      title={t('records', 'Records')}
      crumb={name}
      back={{ label: t('backToSummary', 'Back to summary'), to: `/patient/${encodeURIComponent(patientUuid)}/summary` }}
      fab={
        can.add ? (
          <Button variant="primary" size="lg" onClick={() => setAdding(true)} disabled={!online}>
            <PlusIcon />
            {t('addRecordShort', 'Add record')}
          </Button>
        ) : undefined
      }
    >
      <PatientHeader patientUuid={patientUuid} patient={patient} isLoading={patientLoading} visit={activeVisit} />
      <div data-testid="records-screen" style={{ display: 'grid', gap: 12 }}>
        {rows.length > 1 && chips.length > 2 ? (
          <ChipFilter<Filter> wrap label={t('recordFilter', 'Show records of type')} value={filter} onChange={setFilter} options={chips} />
        ) : null}
        {noAccess ? null : (
          <p className={`${kitStyles.small} ${styles.t41aRecordsHint}`}>
            {t('recordsHint', 'Newest first. Tap a record to open it here.')}
          </p>
        )}
        <AttachmentList result={records} items={shown} onDelete={can.delete ? onDelete : undefined} online={online} />
      </div>
      <AttachSheet open={adding} onClose={() => setAdding(false)} patientUuid={patientUuid} visitUuid={activeVisit?.uuid} online={online} onUploaded={onUploaded} />
    </AppShell>
  );
}

export default function RecordsScreen({ patientUuid }: { patientUuid: string }) {
  const { t } = useTranslation();
  const atSpot = useSaveSpot(patientUuid); // BUG-0450
  const { patient, isLoading } = usePatient(patientUuid);
  const online = useOnline();
  const show = useShowButton();
  const revalidate = useRevalidatePatient();
  const records = useAttachments(patientUuid);
  const visit = useActiveVisit(patientUuid);
  const b = patient as BannerPatient | undefined;
  const deceased = Boolean(b?.deceasedBoolean || b?.deceasedDateTime);
  const refresh = async () => revalidate(patientUuid, ALLERGIES_STAY); // in the background (BUG-0415)
  return (
    <RecordsView
      patientUuid={patientUuid}
      patient={b}
      patientLoading={isLoading}
      activeVisit={visit.data}
      records={records}
      online={online}
      // Delete has its own button id record.delete (TASK-0042 #12; 1/0 per persona in knowledgebase/ui/<persona>.json)
      can={{ add: !deceased && show('record.add'), delete: show('record.delete') }}
      onDelete={(a) =>
        atSpot({ item: `record:${a.uuid}`, what: t('leftRecordDelete', 'Delete record'), record: `/patient/${encodeURIComponent(patientUuid)}/records` }, async (spot) => {
        await deleteAttachment(a.uuid, patientUuid);
        void refresh();
        spot.toast(t('recordDeletedToast', 'Record deleted.'));
      })}
      onUploaded={refresh}
    />
  );
}
