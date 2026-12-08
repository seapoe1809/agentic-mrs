/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useMemo, useState } from 'react';
import dayjs from 'dayjs';
import { useTranslation } from '../utils/i18n';
import { useNavigate } from 'react-router-dom';
import { useConfig } from '@openmrs/esm-framework';
import { useSession } from '../utils/server-text';
import type { AgenticConfig } from '../config-schema';
import { Alert, AlertBadge } from '../components/alert.component';
import { EmptyLine, SectionError } from '../components/section.component';
import { Button, GlowCard, Tile, kitStyles } from '../kit/primitives.component';
import { ColumnBars, ProgressBar } from '../kit/charts.component';
import { ChipFilter, List, Section, SkeletonList, SkeletonTiles } from '../kit/collections.component';
import AppShell from '../shell/app-shell.component';
import { SearchIcon } from '../shell/icons.component';
import {
  buildTodayModel,
  type DayCount,
  type PendingBill,
  type QueueEntryRow,
  type CriticalResultRow,
  type TodayStatus,
  type VisitRow,
  useCriticalResultsToday,
  usePendingBills,
  useQueueEntries,
  useTodayVisits,
  useVisitHistory,
} from '../resources/today.resource';
import { rememberPatient } from '../resources/patients.resource';
import type { TrackedResult } from '../resources/use-tracked-swr';
import type { PagedResult } from '../resources/paging';
import { CriticalCheckIncomplete, ListCapNotice, useCheckedLine, useCriticalWindowHours } from '../components/paging-notes.component';
import { httpStatus } from '../utils/errors';
import PatientRow from './patient-row.component';
import ScopeChips from '../components/scope-chips.component';
import { TodayAppointmentsSection, useCheckIn } from '../appointments/appointments.component';
import { useAppointmentsOn } from '../resources/appointments.resource';
import { useOnline } from '../hooks/useOnline';
import { SafetyFlagsProvider } from '../resources/safety-flags.resource';

import { useListScope } from '../resources/scope';
import { formatWait } from '../utils/format';

type Filter = 'all' | TodayStatus;

export interface TodayViewProps {
  locationName?: string;
  visits: PagedResult<Array<VisitRow>>;
  queue: PagedResult<Array<QueueEntryRow>>;
  history: TrackedResult<Array<DayCount>>;
  bills: PagedResult<Array<PendingBill>>;
  critical: PagedResult<Array<CriticalResultRow>>;
  statusNames: AgenticConfig['queueStatus'];
  now?: Date;
  /** "This location / All locations" chips (W-05). */
  scopeChips?: React.ReactNode;
  /** "Appointments today" with check-in (W-09, front desk). */
  appointmentsSection?: React.ReactNode;
}

/**
 * Today (TASK-0011 screen 2): clinic overview for the shift. Hero = patients today + 7-day bars; KPI tiles
 * (waiting, in consult, to bill, critical results); chips filter today's list; FAB "Find patient".
 */
export function TodayView({ locationName, visits, queue, history, bills, critical, statusNames, now = new Date(), scopeChips, appointmentsSection }: TodayViewProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [filter, setFilter] = useState<Filter>('all');
  const queueMissing = httpStatus(queue.error) === 404;
  const model = useMemo(
    () => (visits.data ? buildTodayModel(visits.data, queueMissing ? [] : queue.data ?? [], statusNames, now) : undefined),
    [visits.data, queue.data, queueMissing, statusNames, now],
  );

  const open = (p: { uuid: string; name: string }) => {
    rememberPatient(p);
    navigate(`/patient/${p.uuid}/summary`);
  };
  const statusWord: Record<TodayStatus, string> = {
    waiting: t('statusWaiting', 'Waiting'),
    consult: t('statusConsult', 'In consult'),
    visit: t('statusVisit', 'In visit'),
    finished: t('statusFinished', 'Finished'),
  };

  // ---- hero ----
  const days = history.data ?? [];
  const todayCount = model?.total;
  const yesterday = days.length > 1 ? days[days.length - 2].count : undefined;
  const diff = todayCount !== undefined && yesterday !== undefined ? todayCount - yesterday : undefined;
  const dayLabels = days.map((d) => dayjs(d.date).format('dd').charAt(0));
  const barsLabel = t('visitsPerDay', 'Visits per day, last 7 days: {{list}}', {
    list: days.map((d) => `${dayjs(d.date).format('ddd')} ${d.count}`).join(', '),
  });
  const heroMeta =
    model && model.total > 0
      ? [
          t('nWaiting', '{{count}} waiting', { count: model.counts.waiting }),
          t('nFinished', '{{count}} finished', { count: model.counts.finished }),
          model.longestWait !== undefined ? t('longestWait', 'longest wait {{wait}}', { wait: formatWait(model.longestWait, t) }) : '',
        ]
          .filter(Boolean)
          .join(' · ')
      : visits.isLoading
        ? t('loading', 'Loading…')
        : t('noVisitsYet', 'No visits yet today');

  // ---- tiles ----
  const total = model?.total ?? 0;
  const dash = '–';
  const queueValue = (n: number | undefined) => (queueMissing || queue.error ? dash : n === undefined ? dash : `${n}${more(queue)}`);
  const more = (r: PagedResult<unknown>) => (r.page && !r.page.complete ? '+' : '');
  const billCount = bills.data ? `${bills.data.length}${more(bills)}` : undefined;
  const critCount = critical.data?.length;
  const critIncomplete = Boolean(critical.page && !critical.page.complete);
  const checkedLine = useCheckedLine()(critical.page);
  const hours = useCriticalWindowHours();
  const critPatients = new Set((critical.data ?? []).map((c) => c.patientUuid)).size;

  // ---- list ----
  const order: Array<TodayStatus> = ['waiting', 'consult', 'visit', 'finished'];
  const chips = [
    { key: 'all' as Filter, label: t('all', 'All'), count: total },
    ...order
      .filter((k) => (model?.counts[k] ?? 0) > 0)
      .map((k) => ({ key: k as Filter, label: statusWord[k], count: model?.counts[k], tone: TONE[k] })),
  ];
  const rows = (model?.rows ?? []).filter((r) => filter === 'all' || r.status === filter);

  let list: React.ReactNode;
  if (visits.error) {
    list =
      httpStatus(visits.error) === 403 ? (
        <Alert level="warning" role="alert" title={t('noVisitAccess', "You don't have access to today's visits. Ask your clinic admin if you need it.")} />
      ) : (
        <SectionError message={t('todayFailed', "Today's list didn't load. Check your connection and try again.")} onRetry={visits.retry} />
      );
  } else if (!model) {
    list = <SkeletonList rows={5} label={t('loadingToday', "Loading today's patients")} />;
  } else if (model.total === 0) {
    list = (
      <EmptyLine
        action={
          <Button variant="moss" onClick={() => navigate('/patients')}>
            {t('findPatient', 'Find patient')}
          </Button>
        }
      >
        {t('noPatientsToday', 'No patients have a visit today yet. Find a patient to start.')}
      </EmptyLine>
    );
  } else {
    list = (
      <>
      <List>
        {rows.map((r) => (
          <PatientRow
            key={r.key}
            patient={r.patient}
            onOpen={open}
            end={r.start ? dayjs(r.start).format('HH:mm') : undefined}
            endSub={r.status === 'waiting' && r.waitMinutes !== undefined ? t('waitingMin', 'Waiting {{wait}}', { wait: formatWait(r.waitMinutes, t) }) : statusWord[r.status]}
            extra={r.priority && !/^not urgent$/i.test(r.priority) ? <AlertBadge level="warning">{r.priority}</AlertBadge> : undefined}
          />
        ))}
      </List>
      <ListCapNotice page={visits.page} onRetry={visits.retry} what={t('visitsWord', 'visits')} />
      <ListCapNotice page={queue.page} onRetry={queue.retry} what={t('queueWord', 'queue entries')} />
      </>
    );
  }

  return (
    <AppShell
      title={t('tabToday', 'Today')}
      crumb={[locationName, dayjs(now).format('ddd D MMM')].filter(Boolean).join(' · ')}
      fab={
        <Button variant="primary" size="lg" onClick={() => navigate('/patients?focus=1')}>
          <SearchIcon />
          {t('findPatient', 'Find patient')}
        </Button>
      }
    >
      {scopeChips}
      <GlowCard
        label={t('patientsToday', 'Patients today')}
        value={todayCount === undefined ? dash : `${todayCount}${more(visits) || more(queue)}`}
        meta={heroMeta}
        badge={diff !== undefined && diff !== 0 ? t('vsYesterday', '{{diff}} vs yesterday', { diff: diff > 0 ? `+${diff}` : `−${Math.abs(diff)}` }) : undefined}
        aria-label={t('patientsToday', 'Patients today')}
      >
        {days.length ? <ColumnBars values={days.map((d) => d.count)} labels={dayLabels} label={barsLabel} /> : <div style={{ height: 70 }} />}
      </GlowCard>

      {visits.isLoading && !model ? (
        <SkeletonTiles label={t('loadingCounts', 'Loading counts')} />
      ) : (
        <div className={kitStyles.grid2}>
          <Tile
            label={t('statusWaiting', 'Waiting')}
            value={queueValue(model?.counts.waiting)}
            tone="var(--ochre)"
            aside={
              queueMissing ? <span className={kitStyles.small}>{t('noQueue', 'No queue')}</span> : model?.longestWait !== undefined ? (
                <span className={kitStyles.small}>{t('maxMin', 'max {{wait}}', { wait: formatWait(model.longestWait, t) })}</span>
              ) : undefined
            }
            onClick={() => setFilter('waiting')}
            ariaLabel={t('tileWaiting', '{{n}} waiting. Show waiting patients.', { n: queueValue(model?.counts.waiting) })}
          >
            <ProgressBar value={total ? (model?.counts.waiting ?? 0) / total : 0} />
          </Tile>
          <Tile
            label={t('statusConsult', 'In consult')}
            value={queueValue(model?.counts.consult)}
            tone="var(--moss)"
            aside={<span className={kitStyles.small}>{t('ofTotal', 'of {{n}}', { n: total })}</span>}
            onClick={() => setFilter('consult')}
            ariaLabel={t('tileConsult', '{{n}} in consult. Show them.', { n: queueValue(model?.counts.consult) })}
          >
            <ProgressBar value={total ? (model?.counts.consult ?? 0) / total : 0} />
          </Tile>
          <Tile
            label={t('toBill', 'To bill')}
            value={bills.error ? dash : billCount ?? dash}
            tone="var(--accent)"
            aside={<span className={kitStyles.small}>{bills.error ? t('didntLoad', "didn't load") : t('pending', 'pending')}</span>}
            onClick={() => navigate('/tasks#bills')}
            ariaLabel={t('tileBills', '{{n}} bills to take payment for. Open tasks.', { n: billCount ?? dash })}
          >
            <ProgressBar value={total && bills.data ? Math.min(1, bills.data.length / total) : 0} />
          </Tile>
          <Tile
            label={t('criticalResults', 'Critical results')}
            value={critical.error ? dash : critCount === undefined ? dash : `${critCount}${critIncomplete ? '+' : ''}`}
            critical={Boolean(critCount) || critIncomplete}
            aside={
              critical.error ? (
                <span className={kitStyles.small}>{t('didntLoad', "didn't load")}</span>
              ) : critIncomplete ? (
                <AlertBadge level="critical">{t('notAllChecked', 'Not all checked')}</AlertBadge>
              ) : critCount ? (
                <AlertBadge level="critical">{critPatients === 1 ? t('onePatient', '1 patient') : t('nPatients', '{{count}} patients', { count: critPatients })}</AlertBadge>
              ) : critCount === 0 ? (
                <AlertBadge level="success">{t('none', 'None')}</AlertBadge>
              ) : undefined
            }
            onClick={() => navigate('/tasks#critical')}
            ariaLabel={
              critIncomplete
                ? t('tileCriticalIncompleteWindow', '{{n}} critical results found, but not all lab results from the last {{hours}} h were checked. Open tasks.', { n: critCount ?? dash, hours })
                : t('tileCriticalWindow', '{{n}} critical results in the last {{hours}} h. Open tasks.', { n: critCount ?? dash, hours })
            }
          >
            <span className={kitStyles.small}>{checkedLine ?? t('labsWindow', 'Lab results, last {{hours}} h', { hours })}</span>
          </Tile>
        </div>
      )}

      {critIncomplete && critical.page ? <CriticalCheckIncomplete page={critical.page} onRetry={critical.retry} /> : null}

      {appointmentsSection}

      {model && model.total > 0 ? <ChipFilter<Filter> label={t('filterPatients', 'Filter patients')} options={chips} value={filter} onChange={setFilter} /> : null}

      <Section title={t('todaysPatients', "Today's patients")} meta={model ? (rows.length === 1 ? t('onePatient', '1 patient') : t('nPatients', '{{count}} patients', { count: rows.length })) : undefined}>
        {list}
      </Section>
    </AppShell>
  );
}

const TONE: Record<TodayStatus, string> = {
  waiting: 'var(--ochre)',
  consult: 'var(--moss-tone)',
  visit: 'var(--terracotta)',
  finished: 'var(--stone)',
};

export default function TodayScreen() {
  const { t } = useTranslation();
  const config = useConfig<AgenticConfig>();
  const session = useSession();
  const sessionLoc = session?.sessionLocation;
  const scope = useListScope(config.listScope?.defaultToSessionLocation ?? true, sessionLoc?.uuid);
  const maxPages = config.paging?.listMaxPages;
  const visits = useTodayVisits({ location: scope.location, maxPages });
  const queue = useQueueEntries({ location: scope.location, maxPages });
  const history = useVisitHistory(7, undefined, scope.location);
  const bills = usePendingBills({ maxPages });
  const critical = useCriticalResultsToday(
    config.criticalInterpretationCodes,
    undefined,
    config.paging?.criticalResultsMaxPages,
    config.lab?.criticalWindowHours ?? 72,
  );
  const showAppts = config.appointments?.showOnToday ?? true;
  const appointments = useAppointmentsOn(new Date(), scope.location, showAppts);
  const checkIn = useCheckIn();
  const online = useOnline();
  const uuids = [
    ...(visits.data ?? []).map((v) => v.patient.uuid),
    ...(queue.data ?? []).map((q) => q.patient.uuid),
    ...(showAppts ? appointments.data ?? [] : []).map((a) => a.patient.uuid),
  ];
  return (
    <SafetyFlagsProvider
      uuids={uuids}
      critical={critical.data}
      ready={Boolean((visits.data || visits.error) && (queue.data || queue.error) && (!showAppts || appointments.data || appointments.error))}
    >
    <TodayView
      appointmentsSection={showAppts ? <TodayAppointmentsSection result={appointments} onCheckIn={checkIn} online={online} /> : undefined}
      locationName={scope.scope === 'all' ? t('allLocations', 'All locations') : sessionLoc?.display}
      visits={visits}
      queue={queue}
      history={history}
      bills={bills}
      critical={critical}
      statusNames={config.queueStatus}
      scopeChips={<ScopeChips scope={scope.scope} onChange={scope.setScope} canScope={scope.canScope} locationName={sessionLoc?.display} />}
    />
    </SafetyFlagsProvider>
  );
}
