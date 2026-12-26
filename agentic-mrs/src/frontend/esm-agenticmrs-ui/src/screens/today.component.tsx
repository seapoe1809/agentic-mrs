/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useMemo, useState } from 'react';
import dayjs from 'dayjs';
import { useNone } from '../hooks/useNone';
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
  usePendingBills,
  useQueueEntries,
  useTodayVisits,
  useVisitHistory,
} from '../resources/today.resource';
import { rememberPatient } from '../resources/patients.resource';
import { useCriticalWorklist } from '../resources/critical-worklist.resource';
import type { TrackedResult } from '../resources/use-tracked-swr';
import type { PagedResult } from '../resources/paging';
import { CriticalCheckIncomplete, ListCapNotice, useCheckedLine, useCriticalWindowHours } from '../components/paging-notes.component';
import { httpStatus, isPermissionDenied } from '../utils/errors';
import PatientRow from './patient-row.component';
import ScopeChips from '../components/scope-chips.component';
import { useCheckIn } from '../appointments/check-in';
import { lazyPart } from '../shell/lazy-part';
import { type AppointmentRow, useAppointmentsOn } from '../resources/appointments.resource';
import { useOnline } from '../hooks/useOnline';
import { SafetyFlagsProvider } from '../resources/safety-flags.resource';

import { useListScope } from '../resources/scope';
import { useCosignFeature } from '../components/cosign.component';
import { CosignTiles } from './cosign-lists.component';
import { useConsultFeature } from '../components/consult.component';
import { ConsultTiles } from './consult-lists.component';
import { formatWait } from '../utils/format';

type Filter = 'all' | TodayStatus;

export interface TodayViewProps {
  locationName?: string;
  visits: PagedResult<Array<VisitRow>>;
  queue: PagedResult<Array<QueueEntryRow>>;
  history: TrackedResult<Array<DayCount>>;
  bills: PagedResult<Array<PendingBill>>;
  critical: PagedResult<Array<CriticalResultRow & { count?: number }>>;
  /**
   * TASK-0040: 'ack' = the module's list of critical results nobody has acknowledged yet (one row per patient + test);
   * 'scan' (or absent) = every critical lab result in the window (FHIR, no acknowledgements known).
   */
  criticalSource?: 'ack' | 'scan';
  statusNames: AgenticConfig['queueStatus'];
  now?: Date;
  /** "This location / All locations" chips (W-05). */
  scopeChips?: React.ReactNode;
  /** "Appointments today" with check-in (W-09, front desk). */
  appointmentsSection?: React.ReactNode;
  /** TASK-0070: "Awaiting your cosign" / "Sent for cosign" tiles (absent = feature off). */
  cosignTiles?: React.ReactNode;
}

/**
 * Today (TASK-0011 screen 2): clinic overview for the shift. Hero = patients today + 7-day bars; KPI tiles
 * (waiting, in consult, to bill, critical results); chips filter today's list; FAB "Find patient".
 */
export function TodayView({ locationName, visits, queue, history, bills, critical, criticalSource, statusNames, now = new Date(), scopeChips, appointmentsSection, cosignTiles }: TodayViewProps) {
  const { t } = useTranslation();
  const none = useNone(); // BUG-0496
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
  // BUG-0529: a list that has not answered, or failed, has no number and is never "none"
  const queueKnown = queueMissing || (queue.data !== undefined && !queue.error);
  const heroMeta =
    model && model.total > 0
      ? [
          queueKnown ? t('nWaiting', '{{count}} waiting', { count: model.counts.waiting }) : '',
          t('nFinished', '{{count}} finished', { count: model.counts.finished }),
          model.longestWait !== undefined ? t('longestWait', 'longest wait {{wait}}', { wait: formatWait(model.longestWait, t) }) : '',
        ]
          .filter(Boolean)
          .join(' · ')
      : !model
        ? visits.error
          ? isPermissionDenied(visits.error) ? t('notForYourRole', 'Not available for your role.') : t('didntLoad', "didn't load")
          : t('loading', 'Loading…')
        : none.say(t('noVisitsYet', 'No visits yet today'));

  // ---- tiles ----
  const total = model?.total;
  const dash = '–';
  const queueValue = (n: number | undefined) => (queueMissing || !queueKnown ? dash : none.count(n) === undefined ? dash : `${n}${more(queue)}`);
  const more = (r: PagedResult<unknown>) => (r.page && !r.page.complete ? '+' : '');
  const billCount = bills.data ? `${bills.data.length}${more(bills)}` : undefined;
  // BUG-0227: a read refused for this role (or not sent: the session lacks the privilege) is not "didn't load"
  const billsNotForRole = Boolean(bills.error && !bills.data && isPermissionDenied(bills.error));
  const criticalNotForRole = Boolean(critical.error && !critical.data && isPermissionDenied(critical.error));
  const critCount = critical.data?.length;
  const critIncomplete = Boolean(critical.page && !critical.page.complete);
  const checkedLine = useCheckedLine(criticalSource)(critical.page);
  const hours = useCriticalWindowHours();
  const critPatients = new Set((critical.data ?? []).map((c) => c.patientUuid)).size;
  const unacked = criticalSource === 'ack';
  const critN = none.count(critCount) ?? dash;
  const patientsWords = critPatients === 1 ? t('onePatient', '1 patient') : t('nPatients', '{{count}} patients', { defaultValue_one: '{{count}} patient', count: critPatients });
  // TASK-0040: say what the number is (not acknowledged yet), with correct plurals, and where the tap goes
  const critAria = critIncomplete
    ? unacked
      ? // BUG-0062: the module list holds unacknowledged critical values, not every lab result
        t('tileCriticalIncompleteAck', '{{n}} critical results found, but not all critical values from the last {{hours}} h were checked. Open tasks.', { defaultValue_one: '{{n}} critical result found, but not all critical values from the last {{hours}} h were checked. Open tasks.', n: critN, count: critCount ?? Number.NaN, hours })
      : t('tileCriticalIncompleteWindow', '{{n}} critical results found, but not all lab results from the last {{hours}} h were checked. Open tasks.', { defaultValue_one: '{{n}} critical result found, but not all lab results from the last {{hours}} h were checked. Open tasks.', n: critN, count: critCount ?? Number.NaN, hours })
    : unacked
      ? critN === dash && !critical.error
        ? t('tileCriticalLoading', 'Critical results: loading. Open tasks.')
        : critN === 0
        ? t('tileCriticalNoneOpen', 'No critical results waiting to be acknowledged. Open tasks.')
        : critCount === 1
          ? t('tileCriticalOneOpen', '1 critical result not acknowledged yet, for 1 patient. Open the list.')
          : t('tileCriticalNOpen', '{{n}} critical results not acknowledged yet, for {{patients}}. Open the list.', { n: critN, patients: patientsWords })
      : critCount === 1
        ? t('tileCriticalWindowOne', '1 critical result in the last {{hours}} h. Open tasks.', { hours })
        : t('tileCriticalWindow', '{{n}} critical results in the last {{hours}} h. Open tasks.', { n: critN, hours });

  // ---- list ----
  const order: Array<TodayStatus> = ['waiting', 'consult', 'visit', 'finished'];
  const chips = [
    { key: 'all' as Filter, label: t('all', 'All'), count: none.count(total) },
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
        <SectionError message={t('todayFailed', "Today's list didn't load. Check your connection and try again.")} onRetry={visits.retry} error={visits.error} />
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
            aside={none.count(total) === undefined ? undefined : <span className={kitStyles.small}>{t('ofTotal', 'of {{n}}', { n: total })}</span>}
            onClick={() => setFilter('consult')}
            ariaLabel={t('tileConsult', '{{n}} in consult. Show them.', { n: queueValue(model?.counts.consult) })}
          >
            <ProgressBar value={total ? (model?.counts.consult ?? 0) / total : 0} />
          </Tile>
          {billsNotForRole ? (
            // BUG-0227: refused for this role (View Cashier Bills): a plain line, not a failure, and nothing to open
            <Tile label={t('toBill', 'To bill')} value={dash} tone="var(--accent)" ariaLabel={t('tileBillsNotForRole', 'To bill: not available for your role.')}>
              <span className={kitStyles.small}>{t('notForYourRole', 'Not available for your role.')}</span>
            </Tile>
          ) : (
          <Tile
            label={t('toBill', 'To bill')}
            value={bills.error ? dash : billCount ?? dash}
            tone="var(--accent)"
            aside={<span className={kitStyles.small}>{bills.error ? t('didntLoad', "didn't load") : t('pending', 'pending')}</span>}
            onClick={() => navigate('/tasks#bills')}
            ariaLabel={t('tileBills', '{{n}} bills to take payment for. Open tasks.', { defaultValue_one: '{{n}} bill to take payment for. Open tasks.', n: billCount ?? dash, count: bills.data?.length ?? Number.NaN })}
          >
            <ProgressBar value={total && bills.data ? Math.min(1, bills.data.length / total) : 0} />
          </Tile>
          )}
          {criticalNotForRole ? (
            // BUG-0227: refused for this role (Get Observations): a plain line, not "didn't load"
            <Tile label={t('criticalResults', 'Critical results')} value={dash} ariaLabel={t('tileCriticalNotForRole', 'Critical results: not available for your role.')}>
              <span className={kitStyles.small}>{t('notForYourRole', 'Not available for your role.')}</span>
            </Tile>
          ) : (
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
                <AlertBadge level="critical">{patientsWords}</AlertBadge>
              ) : critN === 0 ? (
                <AlertBadge level="success">{t('none', 'None')}</AlertBadge>
              ) : undefined
            }
            onClick={() => navigate('/tasks#critical')}
            ariaLabel={critAria}
          >
            <span className={kitStyles.small}>
              {unacked ? t('notAcknowledgedWindow', 'Not acknowledged · last {{hours}} h', { hours }) : checkedLine ?? t('labsWindow', 'Lab results, last {{hours}} h', { hours })}
            </span>
          </Tile>
          )}
        </div>
      )}

      {critIncomplete && critical.page ? <CriticalCheckIncomplete page={critical.page} onRetry={critical.retry} source={criticalSource} /> : null}

      {cosignTiles}

      {appointmentsSection}

      {model && model.total > 0 ? <ChipFilter<Filter> label={t('filterPatients', 'Filter patients')} options={chips} value={filter} onChange={setFilter} /> : null}

      <Section title={t('todaysPatients', "Today's patients")} meta={model ? (rows.length === 1 ? t('onePatient', '1 patient') : t('nPatients', '{{count}} patients', { defaultValue_one: '{{count}} patient', count: rows.length })) : undefined}>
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

// TASK-0056 part 2: "Appointments today" (front desk) is fetched with this screen's first render instead of riding in
// the app's first chunk with the appointments screen and booking sheet. Meanwhile the section's own loading state.
type TodayApptsProps = React.ComponentProps<(typeof import('../appointments/appointments.component'))['TodayAppointmentsSection']>;
const todayAppointmentsPart = lazyPart<TodayApptsProps>(() =>
  import('../appointments/appointments.component').then((m) => ({ default: m.TodayAppointmentsSection })),
);

/** The section's loading state (same head and skeleton rows), or its error with Try again when the code did not load. */
function TodayAppointmentsFrame({ result, onRetry }: { result: TrackedResult<Array<AppointmentRow>>; onRetry?: () => void }) {
  const { t } = useTranslation();
  if (httpStatus(result.error) === 404) {
    return null; // module not installed: the section shows nothing either
  }
  return (
    <Section title={t('appointmentsToday', 'Appointments today')}>
      {onRetry ? (
        <SectionError message={t('appointmentsFailed', "Appointments didn't load. Try again.")} onRetry={onRetry} />
      ) : (
        <SkeletonList rows={3} label={t('loadingAppointments', 'Loading appointments')} />
      )}
    </Section>
  );
}

/** "Appointments today", its code fetched with the screen's first render (frame meanwhile; Try again on failure). */
export function TodayAppointments(props: TodayApptsProps) {
  return (
    <todayAppointmentsPart.Part
      props={props}
      loading={<TodayAppointmentsFrame result={props.result} />}
      failed={(retry) => <TodayAppointmentsFrame result={props.result} onRetry={retry} />}
    />
  );
}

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
  // TASK-0040: unacknowledged critical results of this location (module list; FHIR scan when the module is missing)
  const critical = useCriticalWorklist({ location: scope.location });
  const showAppts = config.appointments?.showOnToday ?? true;
  const appointments = useAppointmentsOn(new Date(), scope.location, showAppts);
  const checkIn = useCheckIn();
  const online = useOnline();
  const cosign = useCosignFeature();
  const consults = useConsultFeature();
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
      appointmentsSection={
        showAppts ? (
          <TodayAppointments result={appointments} onCheckIn={checkIn} online={online} />
        ) : undefined
      }
      locationName={scope.scope === 'all' ? t('allLocations', 'All locations') : sessionLoc?.display}
      visits={visits}
      queue={queue}
      history={history}
      bills={bills}
      critical={critical}
      criticalSource={critical.source}
      statusNames={config.queueStatus}
      scopeChips={<ScopeChips scope={scope.scope} onChange={scope.setScope} canScope={scope.canScope} locationName={sessionLoc?.display} />}
      cosignTiles={
        <>
          <CosignTiles feature={cosign} />
          {/* TASK-0072: Consults for me / My consult requests (nothing until the consult module answers) */}
          <ConsultTiles feature={consults} />
        </>
      }
    />
    </SafetyFlagsProvider>
  );
}
