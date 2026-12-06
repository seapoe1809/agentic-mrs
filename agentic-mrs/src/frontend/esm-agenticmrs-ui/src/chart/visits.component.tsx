/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useState } from 'react';
import dayjs from 'dayjs';
import { useTranslation } from '../utils/i18n';
import { usePatient } from '@openmrs/esm-framework';
import { AlertBadge } from '../components/alert.component';
import type { BannerPatient } from '../components/patient-banner-compact.component';
import { displayName } from '../components/patient-banner-compact.component';
import { EmptyLine, SectionError } from '../components/section.component';
import { Button, Card, kitStyles } from '../kit/primitives.component';
import { List, ListRow, Section, SkeletonList } from '../kit/collections.component';
import { Sheet } from '../kit/overlays.component';
import AppShell from '../shell/app-shell.component';
import PatientHeader from '../screens/patient-header.component';
import { type ActiveVisit, useActiveVisit } from '../resources/patient-summary.resource';
import type { TrackedResult } from '../resources/use-tracked-swr';
import {
  type EncounterRow,
  type ObsLine,
  type VisitPages,
  type VisitRow,
  useEncounterObs,
  usePatientVisits,
} from '../resources/visits-history.resource';
import { formatClinicalDateTime, formatDisplayDate } from '../utils/format';

export interface VisitsViewProps {
  patientUuid: string;
  patient?: BannerPatient;
  patientLoading?: boolean;
  activeVisit?: ActiveVisit | null;
  visits: VisitPages;
  /** Observations of the opened encounter (injected for tests). */
  useObs?: (encounterUuid: string | undefined) => TrackedResult<Array<ObsLine>>;
  now?: Date;
}

/** "45 min", "2 h 5 min" from start/stop (display only). */
function duration(start: string, stop: string): string {
  const mins = Math.max(0, dayjs(stop).diff(dayjs(start), 'minute'));
  return mins < 60 ? `${mins} min` : `${Math.floor(mins / 60)} h${mins % 60 ? ` ${mins % 60} min` : ''}`;
}

function EncounterSheet({
  encounter,
  onClose,
  useObs,
}: {
  encounter: EncounterRow | null;
  onClose: () => void;
  useObs: VisitsViewProps['useObs'];
}) {
  const { t } = useTranslation();
  const obs = useObs!(encounter?.uuid);
  let body: React.ReactNode;
  if (obs.error) {
    body = (
      <SectionError message={t('encounterFailed', "This encounter didn't load. Try again.")} onRetry={obs.retry} />
    );
  } else if (!obs.data) {
    body = <SkeletonList rows={4} label={t('loadingEncounter', 'Loading encounter')} />;
  } else if (obs.data.length === 0) {
    body = <EmptyLine>{t('noObsInEncounter', 'Nothing was recorded in this encounter.')}</EmptyLine>;
  } else {
    body = (
      <dl className={kitStyles.small} style={{ display: 'grid', gap: 10, margin: 0 }}>
        {obs.data.map((o) => (
          <div key={o.uuid}>
            <dt style={{ fontWeight: 600, color: 'var(--ink)' }}>{o.name}</dt>
            {o.members ? (
              <dd style={{ margin: '4px 0 0' }}>
                <dl style={{ display: 'grid', gap: 4, margin: 0 }}>
                  {o.members.map((m, i) => (
                    <div key={i} style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
                      <dt>{m.name}</dt>
                      <dd style={{ margin: 0, color: 'var(--ink)', textAlign: 'right' }}>{m.value}</dd>
                    </div>
                  ))}
                </dl>
              </dd>
            ) : (
              <dd style={{ margin: '2px 0 0', whiteSpace: 'pre-wrap' }}>{o.value}</dd>
            )}
          </div>
        ))}
      </dl>
    );
  }
  return (
    <Sheet
      open={Boolean(encounter)}
      onClose={onClose}
      title={encounter?.type ?? ''}
      kicker={
        encounter ? [formatClinicalDateTime(encounter.datetime, t), ...encounter.providers].join(' · ') : undefined
      }
    >
      {body}
    </Sheet>
  );
}

/**
 * Visit history (TASK-0026 P1; desktop "Visits"). Newest first, the active visit on top; each visit lists its
 * encounters; tapping one opens its recorded values in a sheet. Read only.
 */
export function VisitsView({
  patientUuid,
  patient,
  patientLoading,
  activeVisit,
  visits,
  useObs = useEncounterObs,
  now,
}: VisitsViewProps) {
  const { t } = useTranslation();
  const [openEnc, setOpenEnc] = useState<EncounterRow | null>(null);
  const name = patient ? displayName(patient) : '';

  const visitCard = (v: VisitRow) => {
    const active = !v.stop;
    const when = active
      ? t('visitStartedWhen', 'Started {{when}}', { when: formatClinicalDateTime(v.start, t, now) })
      : `${formatDisplayDate(v.start)} · ${duration(v.start, v.stop!)}`;
    return (
      <Section
        key={v.uuid}
        title={v.type || t('visit', 'Visit')}
        meta={active ? <AlertBadge level="info">{t('activeVisit', 'Active')}</AlertBadge> : undefined}
      >
        <Card style={{ display: 'grid', gap: 8 }}>
          <p className={kitStyles.small} style={{ margin: 0 }}>
            {[when, v.location].filter(Boolean).join(' · ')}
          </p>
          {v.encounters.length ? (
            <List label={t('encountersOf', 'Encounters in this visit')}>
              {v.encounters.map((e) => (
                <ListRow
                  key={e.uuid}
                  title={e.type}
                  subtitle={[formatClinicalDateTime(e.datetime, t, now), e.providers.join(', ')]
                    .filter(Boolean)
                    .join(' · ')}
                  onClick={() => setOpenEnc(e)}
                  ariaLabel={t('openEncounter', 'Open {{type}}, {{when}}', {
                    type: e.type,
                    when: formatClinicalDateTime(e.datetime, t, now),
                    interpolation: { escapeValue: false },
                  })}
                />
              ))}
            </List>
          ) : (
            <p className={kitStyles.small} style={{ margin: 0 }}>
              {t('noEncounters', 'Nothing recorded in this visit.')}
            </p>
          )}
        </Card>
      </Section>
    );
  };

  let body: React.ReactNode;
  if (visits.error) {
    body = (
      <SectionError blocking message={t('visitsFailed', "Visits didn't load. Try again.")} onRetry={visits.retry} />
    );
  } else if (visits.isLoading || !visits.data) {
    body = <SkeletonList rows={4} label={t('loadingVisits', 'Loading visits')} />;
  } else if (visits.data.length === 0) {
    body = <EmptyLine>{t('noVisits', 'No visits recorded for this patient yet.')}</EmptyLine>;
  } else {
    body = (
      <>
        {visits.data.map(visitCard)}
        {visits.hasMore ? (
          <Button onClick={visits.loadMore} disabled={visits.loadingMore} style={{ justifySelf: 'center' }}>
            {visits.loadingMore ? t('loading', 'Loading…') : t('showOlderVisits', 'Show older visits')}
          </Button>
        ) : null}
      </>
    );
  }

  return (
    <AppShell
      title={t('visits', 'Visits')}
      crumb={name}
      back={{ label: t('backToSummary', 'Back to summary'), to: `/patient/${encodeURIComponent(patientUuid)}/summary` }}
    >
      <PatientHeader patientUuid={patientUuid} patient={patient} isLoading={patientLoading} visit={activeVisit} />
      {body}
      <EncounterSheet encounter={openEnc} onClose={() => setOpenEnc(null)} useObs={useObs} />
    </AppShell>
  );
}

export default function VisitsScreen({ patientUuid }: { patientUuid: string }) {
  const { patient, isLoading } = usePatient(patientUuid);
  return (
    <VisitsView
      patientUuid={patientUuid}
      patient={patient as BannerPatient | undefined}
      patientLoading={isLoading}
      activeVisit={useActiveVisit(patientUuid).data}
      visits={usePatientVisits(patientUuid)}
    />
  );
}
