/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import dayjs from 'dayjs';
import { useConfig } from '@openmrs/esm-framework';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from '../utils/i18n';
import { useSession } from '../utils/server-text';
import type { AgenticConfig } from '../config-schema';
import type { SessionUserLike } from '../assistant/privileges';
import { useShowButton } from '../shell/buttons';
import { readAllowed } from '../shell/button-privileges';
import { rememberPatient } from '../resources/patients.resource';
import { type MarRead, type MarWardDue, type MarWardRow, dueNowCount, useMarWardDue } from '../resources/mar.resource';
import { Alert, AlertBadge } from './alert.component';
import { EmptyLine, SectionError } from './section.component';
import { List, ListRow, Section, SkeletonList } from '../kit/collections.component';
import { Button, kitStyles } from '../kit/primitives.component';

// TASK-0074 §4.4: the ward Medicines chip and the Tasks "Medicines due" rows. Lists only: a row opens that patient's
// chart Medicines › Due, where the patient header and safety strip are on screen. Nothing is ever recorded from a
// list (proposal §4.4). Shown only to a persona with medicine.administer and Get Patients (the ward read), and only
// when the module answers (404 on an older module = hidden).

/**
 * BUG-0342: the last refresh failed, so the dose list on screen is an old one (Due screen, ward Medicines, Tasks). The
 * list stays and recording stays open (the server checks every dose); this says from when it is. Nothing while the list
 * is current. Offline, the Due screen has its own line.
 */
export function MarStaleNotice({ read }: { read: Pick<MarRead<unknown>, 'data' | 'error' | 'savedAt' | 'retry'> }) {
  const { t } = useTranslation();
  if (!read.error || read.data === undefined) {
    return null;
  }
  const at = read.savedAt ? dayjs(read.savedAt) : undefined;
  const time = at ? at.format(at.isSame(dayjs(), 'day') ? 'HH:mm' : 'D MMM HH:mm') : '–';
  return (
    <Alert
      level="warning"
      role="status"
      title={t('marStale', "Couldn't refresh. This is the last list from {{time}}.", { time })}
      actions={
        <Button variant="moss" onClick={read.retry}>
          {t('tryAgain', 'Try again')}
        </Button>
      }
    >
      {t('marStaleBody', 'Doses may have been given or become due since then.')}
    </Alert>
  );
}

export interface MarListFeature {
  on: boolean;
  list: MarRead<MarWardDue>;
}

/** The location's list for a recorder; `on` once the module answered and its rules are loaded. */
export function useMarWard(locationUuid: string | undefined): MarListFeature {
  const config = useConfig<AgenticConfig>();
  const session = useSession();
  const show = useShowButton();
  const user = session?.user as SessionUserLike | undefined;
  const enabled = show('medicine.administer') && readAllowed(user, 'mar.ward');
  const list = useMarWardDue(config?.criticalAck?.path, locationUuid, enabled, session?.user?.uuid);
  const on = enabled && (list.availability === 'available' ? list.data?.configured !== false : list.availability === 'error' || list.availability === 'checking');
  return { on, list };
}

/** Overdue first, then time critical, then high alert, then name (bed numbers are not in the list read). */
export function sortWardRows(rows: Array<MarWardRow>): Array<MarWardRow> {
  return [...rows].sort(
    (a, b) =>
      (b.counts.overdue ?? 0) - (a.counts.overdue ?? 0) ||
      Number(Boolean(b.timeCritical)) - Number(Boolean(a.timeCritical)) ||
      Number(Boolean(b.highAlert)) - Number(Boolean(a.highAlert)) ||
      (a.patient.display ?? '').localeCompare(b.patient.display ?? ''),
  );
}

function useDueWords() {
  const { t } = useTranslation();
  return (r: MarWardRow) =>
    [
      t('marNDue', '{{n}} due', { n: dueNowCount(r.counts) }),
      r.counts.overdue ? t('marNOverdue', '{{n}} overdue', { n: r.counts.overdue }) : '',
      r.counts.due_soon ? t('marNSoon', '{{n}} soon', { n: r.counts.due_soon }) : '',
    ]
      .filter(Boolean)
      .join(' · ');
}

function Rows({ rows, from }: { rows: Array<MarWardRow>; from: 'ward' | 'tasks' }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const words = useDueWords();
  const open = (r: MarWardRow) => {
    rememberPatient({ uuid: r.patient.uuid, name: r.patient.display ?? '' });
    navigate(`/patient/${encodeURIComponent(r.patient.uuid)}/medicines?view=due`);
  };
  return (
    <List label={from === 'ward' ? t('marWardList', 'Medicines due on this ward') : t('marTasksList', 'Medicines due')}>
      {sortWardRows(rows).map((r) => (
        <ListRow
          key={r.patient.uuid}
          title={r.patient.display ?? ''}
          subtitle={[r.patient.identifier, words(r)].filter(Boolean).join(' · ')}
          extra={
            r.highAlert || r.timeCritical || r.counts.overdue ? (
              <>
                {r.counts.overdue ? <AlertBadge level="warning">{t('marOverdue', 'Overdue')}</AlertBadge> : null}
                {r.highAlert ? <AlertBadge level="critical">{t('marHighAlert', 'High alert')}</AlertBadge> : null}
                {r.timeCritical ? <AlertBadge level="warning">{t('marTimeCritical', 'Time critical')}</AlertBadge> : null}
              </>
            ) : undefined
          }
          onClick={() => open(r)}
          ariaLabel={t('marOpenPatientDue', 'Open medicines due for {{name}}. {{facts}}', { name: r.patient.display ?? '', facts: words(r), interpolation: { escapeValue: false } })}
        />
      ))}
    </List>
  );
}

/** Ward › Medicines (the chip body). */
export function WardMedicines({ feature, wardName }: { feature: MarListFeature; wardName: string }) {
  const { t } = useTranslation();
  const { list } = feature;
  const named = { ward: wardName, interpolation: { escapeValue: false } };
  if (list.error && !list.data) {
    return <SectionError blocking message={t('marFailed', "Medicines due didn't load. Try again.")} onRetry={list.retry} error={list.error} />;
  }
  if (!list.data) {
    return <SkeletonList rows={3} label={t('marWardLoading', 'Loading medicines due on {{ward}}', named)} />;
  }
  const rows = list.data.results.filter((r) => dueNowCount(r.counts) > 0 || (r.counts.due_soon ?? 0) > 0);
  if (!list.data.results.length) {
    return (
      <>
        <MarStaleNotice read={list} />
        <EmptyLine>{t('wardNoPatients', 'No patients on this ward.')}</EmptyLine>
      </>
    );
  }
  if (!rows.length) {
    return (
      <>
        <MarStaleNotice read={list} />
        <EmptyLine>{t('marWardNothing', 'No medicines due on {{ward}} in the next hour.', named)}</EmptyLine>
      </>
    );
  }
  return (
    <>
      <MarStaleNotice read={list} />
      <p className={kitStyles.small} style={{ margin: 0 }}>
        {t('marWardHint', 'Tap a patient to open their medicines due. Doses are recorded in the chart.')}
      </p>
      <Rows rows={rows} from="ward" />
    </>
  );
}

/** Tasks › Medicines due (at the work location): patients with doses due now or overdue. */
export function MedicinesDueSection({ feature, locationName }: { feature: MarListFeature; locationName?: string }) {
  const { t } = useTranslation();
  if (!feature.on) {
    return null;
  }
  const { list } = feature;
  const rows = (list.data?.results ?? []).filter((r) => dueNowCount(r.counts) > 0);
  const doses = rows.reduce((n, r) => n + dueNowCount(r.counts), 0);
  return (
    <div id="amrs-medicines">
      <Section title={t('marTasksTitle', 'Medicines due')} meta={list.data ? String(doses) : undefined}>
        <MarStaleNotice read={list} />
        {list.error && !list.data ? (
          <SectionError message={t('marFailed', "Medicines due didn't load. Try again.")} onRetry={list.retry} error={list.error} />
        ) : !list.data ? (
          <SkeletonList rows={2} label={t('marLoading', 'Loading medicines due')} />
        ) : !rows.length ? (
          <EmptyLine>
            {locationName
              ? t('marTasksNothingAt', 'No doses due now at {{location}}.', { location: locationName, interpolation: { escapeValue: false } })
              : t('marTasksNothing', 'No doses due now.')}
          </EmptyLine>
        ) : (
          <>
            {rows.some((r) => r.counts.overdue) ? <Alert level="warning" role="status" title={t('marTasksOverdue', 'Some doses are overdue. Open the patient to record them.')} /> : null}
            <Rows rows={rows} from="tasks" />
          </>
        )}
      </Section>
    </div>
  );
}
