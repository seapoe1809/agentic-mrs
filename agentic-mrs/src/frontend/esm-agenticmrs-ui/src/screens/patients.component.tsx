/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useRef, useState } from 'react';
import dayjs from 'dayjs';
import { useNone } from '../hooks/useNone';
import { useTranslation } from '../utils/i18n';
import { useLocation, useNavigate } from 'react-router-dom';
import { useConfig } from '@openmrs/esm-framework';
import { useSession } from '../utils/server-text';
import type { AgenticConfig } from '../config-schema';
import ScopeChips from '../components/scope-chips.component';
import { useCriticalWorklist } from '../resources/critical-worklist.resource';
import { useListScope } from '../resources/scope';
import { Alert } from '../components/alert.component';
import { EmptyLine, SectionError } from '../components/section.component';
import { Button, kitStyles } from '../kit/primitives.component';
import { Field, List, Section, Segmented, SkeletonList } from '../kit/collections.component';
import { AppointmentList, useCheckIn } from '../appointments/appointments.component';
import { type AppointmentRow, useAppointmentsOn } from '../resources/appointments.resource';
import { useOnline } from '../hooks/useOnline';
import { showToast } from '../kit/overlays.component';
import AppShell from '../shell/app-shell.component';
import { QueueAddIcon, ScanIcon } from '../shell/icons.component';
import AddToQueueFor from '../queue/add-to-queue-for.component';
import {
  SEARCH_LIMIT,
  rememberPatient,
  searchable,
  useDebounced,
  usePatientSearch,
  useRecentPatients,
} from '../resources/patients.resource';
import { type PersonLite, type VisitRow, useTodayVisits } from '../resources/today.resource';
import { SafetyFlagsProvider } from '../resources/safety-flags.resource';

import type { TrackedResult } from '../resources/use-tracked-swr';
import type { PagedResult } from '../resources/paging';
import { ListCapNotice } from '../components/paging-notes.component';
import { httpStatus } from '../utils/errors';
import PatientRow from './patient-row.component';
import styles from './screens.scss';
import { useShowButton } from '../shell/buttons';

export interface PatientsViewProps {
  query: string;
  onQuery: (q: string) => void;
  results: TrackedResult<Array<PersonLite>>;
  recent: Array<PersonLite>;
  today: PagedResult<Array<VisitRow>>;
  locationName?: string;
  autoFocus?: boolean;
  scopeChips?: React.ReactNode;
  /** W-09: which list shows when not searching. */
  list?: PatientsList;
  onList?: (l: PatientsList) => void;
  appointments?: TrackedResult<Array<AppointmentRow>>;
  onCheckIn?: (a: AppointmentRow) => Promise<void>;
  online?: boolean;
  /** TASK-0028: "Queue" on each row (button queue.add) opens Add to queue for that patient. */
  onQueue?: (p: PersonLite) => void;
}

export type PatientsList = 'visits' | 'appointments';

/**
 * Patients (TASK-0011 screen 3, patient-list-search.md). Today's patients first (1 tap), search docked
 * at the bottom in the thumb zone (16 px text: no iOS zoom), results as you type, two identifiers per row.
 */
export function PatientsView({
  query,
  onQuery,
  results,
  recent,
  today,
  locationName,
  autoFocus,
  scopeChips,
  list: which = 'visits',
  onList,
  appointments,
  onCheckIn,
  online = true,
  onQueue,
}: PatientsViewProps) {
  const { t } = useTranslation();
  const none = useNone(); // BUG-0496
  const navigate = useNavigate();
  const showButton = useShowButton();
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (autoFocus) {
      input.current?.focus();
    }
  }, [autoFocus]);

  const open = (p: PersonLite) => {
    rememberPatient(p);
    navigate(`/patient/${p.uuid}/summary`);
  };
  const q = query.trim();
  const searching = q.length > 0;
  // TASK-0028: Add to queue from the list row (admin button queue.add); its own 48 px target beside the row.
  const queueButton = (p: PersonLite) =>
    onQueue && showButton('queue.add') && online ? (
      <Button
        variant="glass"
        size="sm"
        className={styles.rowQueue}
        aria-label={t('addNameToQueue', 'Add {{name}} to queue', { name: p.name, interpolation: { escapeValue: false } })}
        onClick={() => onQueue(p)}
      >
        <QueueAddIcon />
        {t('queueShort', 'Queue')}
      </Button>
    ) : undefined;
  const row = (p: PersonLite, extra?: Partial<React.ComponentProps<typeof PatientRow>>) => {
    const trailing = queueButton(p);
    return <PatientRow key={p.uuid} patient={p} onOpen={open} trailing={trailing} trailingSide={Boolean(trailing)} {...extra} />;
  };

  let body: React.ReactNode;
  if (searching && !searchable(q)) {
    body = <Alert level="info" title={t('keepTyping', 'Keep typing: 3 letters for a name, 2 characters for an ID.')} />;
  } else if (searching) {
    const list = results.data ?? [];
    // BUG-0079: while searching, the results sit at the bottom of the screen, right above the docked search field
    // (thumb zone): the best match is the row nearest the field, and "Register new patient" lands there too.
    body = (
      <div className={styles.searchAnchor} data-testid="search-anchor">
      <Section
        title={t('results', 'Results')}
        meta={
          results.data
            ? list.length === 1
              ? t('onePatient', '1 patient')
              : t('nPatients', '{{count}} patients', { defaultValue_one: '{{count}} patient', count: list.length })
            : undefined
        }
      >
        <div className={kitStyles.srOnly} role="status" aria-live="polite">
          {results.data ? t('nFound', '{{count}} patients found', { defaultValue_one: '{{count}} patient found', count: list.length }) : ''}
        </div>
        {results.error ? (
          httpStatus(results.error) === 403 ? (
            <Alert
              level="warning"
              role="alert"
              title={t(
                'noSearchAccess',
                "You don't have access to patient search. Ask your clinic admin if you need it.",
              )}
            />
          ) : (
            <SectionError
              message={t('searchFailed', "Search didn't work. Check your connection and try again.")}
              onRetry={results.retry} error={results.error}
            />
          )
        ) : !results.data ? (
          <SkeletonList rows={4} label={t('searching', 'Searching…')} />
        ) : list.length === 0 ? (
          <EmptyLine
            action={
              showButton('patient.register') ? (
                <Button variant="moss" onClick={() => navigate(`/register?name=${encodeURIComponent(q)}`)}>
                  {t('registerNewPatient', 'Register new patient')}
                </Button>
              ) : undefined
            }
          >
            {t('noMatch', "No patient matches '{{q}}'. Check the spelling, or search by ID.", { q })}
          </EmptyLine>
        ) : (
          <>
            <List>
              {list.map((p) => row(p))}
            </List>
            {list.length >= SEARCH_LIMIT ? (
              <Alert
                level="info"
                title={t('tooMany', 'Showing the first {{n}}. Add more letters or the ID to narrow it down.', {
                  n: SEARCH_LIMIT,
                })}
              />
            ) : null}
          </>
        )}
      </Section>
      </div>
    );
  } else {
    const visits = today.data ?? [];
    body = (
      <>
        {recent.length ? (
          <Section title={t('recent', 'Recent')} meta={t('thisSession', 'This session')}>
            <List>
              {recent.map((p) => row(p))}
            </List>
          </Section>
        ) : null}
        {appointments && onList ? (
          <Segmented<PatientsList>
            label={t('todaysList', "Today's list")}
            value={which}
            onChange={onList}
            options={[
              { key: 'visits', label: t('segVisits', 'Visits today') },
              { key: 'appointments', label: t('segAppointments', 'Appointments') },
            ]}
          />
        ) : null}
        {scopeChips}
        {which === 'appointments' && appointments ? (
          <Section
            title={t('appointmentsToday', 'Appointments today')}
            meta={
              appointments.data ? String(appointments.data.filter((a) => a.status !== 'Cancelled').length) : undefined
            }
          >
            <AppointmentList
              result={appointments}
              onOpen={open}
              onCheckIn={onCheckIn}
              online={online}
              empty={t('noAppointmentsTodaySearch', 'No appointments booked for today. Search by name or ID below.')}
            />
          </Section>
        ) : (
          <Section
            title={t('withVisitToday', 'With a visit today')}
            meta={today.data && none.count(visits.length) !== undefined ? `${visits.length}${today.page && !today.page.complete ? '+' : ''}` : undefined}
          >
            {today.error ? (
              <SectionError
                message={t('todayFailed', "Today's list didn't load. Check your connection and try again.")}
                onRetry={today.retry} error={today.error}
              />
            ) : !today.data ? (
              <SkeletonList rows={3} label={t('loadingToday', "Loading today's patients")} />
            ) : visits.length === 0 ? (
              <EmptyLine>{t('noVisitsTodaySearch', 'No visits yet today. Search by name or ID below.')}</EmptyLine>
            ) : (
              <List>
                {visits.map((v) => (
                  <React.Fragment key={v.uuid}>
                    {row(v.patient, {
                      end: dayjs(v.start).format('HH:mm'),
                      endSub: v.stop ? t('statusFinished', 'Finished') : t('statusVisit', 'In visit'),
                    })}
                  </React.Fragment>
                ))}
              </List>
            )}
            {today.data ? (
              <ListCapNotice page={today.page} onRetry={today.retry} what={t('visitsWord', 'visits')} />
            ) : null}
          </Section>
        )}
      </>
    );
  }

  return (
    <AppShell
      title={t('tabPatients', 'Patients')}
      crumb={locationName}
      dock={
        <div className={styles.searchDock} role="search">
          <Field
            ref={input}
            label={t('searchPatients', 'Search name or ID')}
            hideLabel
            type="search"
            enterKeyHint="search"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            placeholder={t('searchPlaceholder', 'Search name or ID')}
            value={query}
            onChange={(e) => onQuery(e.target.value)}
            className={styles.searchField}
          />
          <Button
            variant="secondary"
            iconOnly
            aria-label={t('scanId', 'Scan ID card')}
            onClick={() => showToast(t('scanNotYet', "ID scan isn't available yet. Search by name or ID."), 'info')}
          >
            <ScanIcon />
          </Button>
        </div>
      }
    >
      {body}
    </AppShell>
  );
}

export default function PatientsScreen() {
  const { search } = useLocation();
  const session = useSession();
  const config = useConfig<AgenticConfig>();
  const online = useOnline();
  const [query, setQuery] = useState('');
  const [queueFor, setQueueFor] = useState<PersonLite | null>(null);
  const debounced = useDebounced(query);
  const results = usePatientSearch(debounced);
  const recent = useRecentPatients();
  const params = new URLSearchParams(search);
  const [list, setList] = useState<PatientsList>(() =>
    (params.get('list') ?? config.patientsDefaultList) === 'appointments' ? 'appointments' : 'visits',
  );
  const scope = useListScope(config.listScope?.defaultToSessionLocation ?? true, session?.sessionLocation?.uuid);
  const today = useTodayVisits({ location: scope.location, maxPages: config.paging?.listMaxPages });
  const appointments = useAppointmentsOn(new Date(), scope.location);
  const checkIn = useCheckIn();
  // TASK-0040: row flags = unacknowledged critical results (any location: the flag follows the patient)
  const critical = useCriticalWorklist();
  const shownResults = debounced.trim() === query.trim() ? results : { ...results, data: undefined };
  const uuids = query.trim()
    ? (shownResults.data ?? []).map((p) => p.uuid)
    : [
        ...recent.map((p) => p.uuid),
        ...(list === 'appointments'
          ? (appointments.data ?? []).map((a) => a.patient.uuid)
          : (today.data ?? []).map((v) => v.patient.uuid)),
      ];
  return (
    <SafetyFlagsProvider uuids={uuids} critical={critical.data}>
      <PatientsView
        scopeChips={
          <ScopeChips
            scope={scope.scope}
            onChange={scope.setScope}
            canScope={scope.canScope}
            locationName={session?.sessionLocation?.display}
          />
        }
        query={query}
        onQuery={setQuery}
        results={shownResults}
        recent={recent}
        today={today}
        locationName={session?.sessionLocation?.display}
        autoFocus={params.get('focus') === '1'}
        list={list}
        onList={setList}
        appointments={appointments}
        onCheckIn={checkIn}
        online={online}
        onQueue={setQueueFor}
      />
      {queueFor ? (
        <AddToQueueFor patientUuid={queueFor.uuid} patientName={queueFor.name} onClose={() => setQueueFor(null)} />
      ) : null}
    </SafetyFlagsProvider>
  );
}
