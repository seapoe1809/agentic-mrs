/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { useTranslation } from '../utils/i18n';
import { useConfig, usePatient } from '@openmrs/esm-framework';
import type { AgenticConfig } from '../config-schema';
import type { BannerPatient } from '../components/patient-banner-compact.component';
import { displayName } from '../components/patient-banner-compact.component';
import { EmptyLine, SectionError } from '../components/section.component';
import { ListCapNotice } from '../components/paging-notes.component';
import { List, ListRow, Section, SkeletonList } from '../kit/collections.component';
import AppShell from '../shell/app-shell.component';
import PatientHeader from '../screens/patient-header.component';
import { type ActiveVisit, useActiveVisit } from '../resources/patient-summary.resource';
import type { PagedResult } from '../resources/paging';
import { type MedicineRow, useMedicineHistory } from '../resources/medicines-history.resource';
import { formatDisplayDate } from '../utils/format';

export interface MedicinesViewProps {
  patientUuid: string;
  patient?: BannerPatient;
  patientLoading?: boolean;
  activeVisit?: ActiveVisit | null;
  medicines: PagedResult<Array<MedicineRow>>;
}

/**
 * Medicines (TASK-0026 P5; desktop "Medications"): active, then past (stopped or ended), with dose text and dates.
 * Read only: starting and stopping stay on the summary and the order screen.
 */
export function MedicinesView({ patientUuid, patient, patientLoading, activeVisit, medicines }: MedicinesViewProps) {
  const { t } = useTranslation();
  const rows = medicines.data ?? [];
  const active = rows.filter((m) => !m.past);
  const past = rows.filter((m) => m.past);
  const row = (m: MedicineRow) => (
    <ListRow
      key={m.uuid}
      title={m.name}
      subtitle={m.detail}
      end={
        m.past
          ? m.stopped
            ? t('stoppedOn', 'Stopped {{date}}', { date: formatDisplayDate(m.stopped) })
            : t('endedOn', 'Ended {{date}}', { date: formatDisplayDate(m.ended) })
          : m.activated
            ? t('medStartedOn', 'Started {{date}}', { date: formatDisplayDate(m.activated) })
            : undefined
      }
      endSub={m.orderer}
    />
  );

  let body: React.ReactNode;
  if (medicines.error) {
    body = <SectionError blocking message={t('medicinesFailed', "Medicines didn't load. Try again.")} onRetry={medicines.retry} />;
  } else if (!medicines.data) {
    body = <SkeletonList rows={4} label={t('loadingMedicines', 'Loading medicines')} />;
  } else if (!rows.length) {
    body = <EmptyLine>{t('noMedicinesEver', 'No medicines ordered for this patient.')}</EmptyLine>;
  } else {
    body = (
      <>
        <Section title={t('activeMedicines', 'Active medicines')} meta={String(active.length)}>
          {active.length ? <List label={t('activeMedicines', 'Active medicines')}>{active.map(row)}</List> : <EmptyLine>{t('noActiveMedicines', 'No active medicines.')}</EmptyLine>}
        </Section>
        <Section title={t('pastMedicines', 'Past medicines')} meta={String(past.length)}>
          {past.length ? <List label={t('pastMedicines', 'Past medicines')}>{past.map(row)}</List> : <EmptyLine>{t('noPastMedicines', 'No past medicines.')}</EmptyLine>}
        </Section>
        <ListCapNotice page={medicines.page} onRetry={medicines.retry} what={t('medicinesWord', 'medicines')} />
      </>
    );
  }
  return (
    <AppShell
      title={t('medicines', 'Medicines')}
      crumb={patient ? displayName(patient) : ''}
      back={{ label: t('backToSummary', 'Back to summary'), to: `/patient/${encodeURIComponent(patientUuid)}/summary` }}
    >
      <PatientHeader patientUuid={patientUuid} patient={patient} isLoading={patientLoading} visit={activeVisit} />
      {body}
    </AppShell>
  );
}

export default function MedicinesScreen({ patientUuid }: { patientUuid: string }) {
  const config = useConfig<AgenticConfig>();
  const { patient, isLoading } = usePatient(patientUuid);
  return (
    <MedicinesView
      patientUuid={patientUuid}
      patient={patient as BannerPatient | undefined}
      patientLoading={isLoading}
      activeVisit={useActiveVisit(patientUuid).data}
      medicines={useMedicineHistory(patientUuid, config.orders?.careSettingUuid ?? '', config.orders?.drugOrderTypeUuid ?? '', config.paging?.listMaxPages)}
    />
  );
}
