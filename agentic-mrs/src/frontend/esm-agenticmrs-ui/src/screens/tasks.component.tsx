/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect } from 'react';
import dayjs from 'dayjs';
import { useTranslation } from '../utils/i18n';
import { useLocation, useNavigate } from 'react-router-dom';
import { useConfig } from '@openmrs/esm-framework';
import { useSession } from '../utils/server-text';
import type { AgenticConfig } from '../config-schema';
import { Alert, AlertBadge } from '../components/alert.component';
import { CriticalCheckIncomplete, ListCapNotice, useCheckedLine, useCriticalWindowHours } from '../components/paging-notes.component';
import { flagLevel, useFlagWord } from '../components/clinical-value.component';
import { EmptyLine, SectionError } from '../components/section.component';
import { List, ListRow, Section, SkeletonList } from '../kit/collections.component';
import { Avatar, Button, kitStyles } from '../kit/primitives.component';
import AppShell from '../shell/app-shell.component';
import {
  type CriticalResultRow,
  type PendingBill,
  type QueueEntryRow,
  useCriticalResultsToday,
  usePendingBills,
  useQueueEntries,
} from '../resources/today.resource';
import { rememberPatient } from '../resources/patients.resource';
import type { TrackedResult } from '../resources/use-tracked-swr';
import type { PagedResult } from '../resources/paging';
import { httpStatus } from '../utils/errors';
import { formatValueUnit, formatWait } from '../utils/format';
import PatientRow from './patient-row.component';
import ScopeChips from '../components/scope-chips.component';
import { useListScope } from '../resources/scope';
import { SafetyFlagsProvider } from '../resources/safety-flags.resource';


export interface TasksViewProps {
  critical: PagedResult<Array<CriticalResultRow>>;
  queue: PagedResult<Array<QueueEntryRow>>;
  bills: PagedResult<Array<PendingBill>>;
  criticalCodes: Array<string>;
  waitingNames: Array<string>;
  locationName?: string;
  now?: Date;
  scopeChips?: React.ReactNode;
}

/**
 * Tasks: the shift's work list, read-only, from backend lists. Safety first: critical results, then
 * patients waiting in a queue, then bills ready for payment (handed to esm-billing).
 */
export function TasksView({ critical, queue, bills, criticalCodes, waitingNames, locationName, now = new Date(), scopeChips }: TasksViewProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { hash } = useLocation();
  const flagWord = useFlagWord();
  const checkedLine = useCheckedLine();
  const hours = useCriticalWindowHours();
  useEffect(() => {
    if (hash) {
      document.getElementById(`amrs-${hash.slice(1)}`)?.scrollIntoView({ block: 'start' });
    }
  }, [hash]);
  const openSummary = (p: { uuid: string; name: string }) => {
    rememberPatient(p);
    navigate(`/patient/${p.uuid}/summary`);
  };
  const waiting = (queue.data ?? []).filter((q) => waitingNames.map((x) => x.toLowerCase()).includes(q.status.toLowerCase()));

  return (
    <AppShell title={t('tabTasks', 'Tasks')} crumb={locationName}>
      {scopeChips}
      <div id="amrs-critical">
        <Section
          title={t('criticalResultsWindow', 'Critical results · last {{hours}} h', { hours })}
          meta={critical.data ? `${critical.data.length}${critical.page && !critical.page.complete ? '+' : ''}` : undefined}
        >
          {critical.error ? (
            <SectionError blocking message={t('criticalFailed', "Critical results didn't load. Check the lab list in the full chart, and try again.")} onRetry={critical.retry} />
          ) : !critical.data ? (
            <SkeletonList rows={2} label={t('loadingCritical', 'Loading critical results')} />
          ) : (
            <>
              {critical.page && !critical.page.complete ? <CriticalCheckIncomplete page={critical.page} onRetry={critical.retry} /> : null}
              {critical.data.length === 0 ? (
                critical.page && !critical.page.complete ? null : (
                  <Alert level="success" role="status" title={t('noCriticalWindow', 'No critical lab results in the last {{hours}} h.', { hours })}>
                    {checkedLine(critical.page) ? `${checkedLine(critical.page)}.` : undefined}
                  </Alert>
                )
              ) : (
                <>
                  <List>
                    {critical.data.map((o) => (
                      <ListRow
                        key={o.id}
                        lead={<Avatar name={o.patientName} toneKey={o.patientUuid} />}
                        title={o.patientName}
                        subtitle={`${o.name} ${formatValueUnit(o.value, o.unit)}`}
                        end={o.effective ? dayjs(o.effective).format('HH:mm') : undefined}
                        extra={<AlertBadge level="critical">{flagWord(flagLevel(o.interpretationCode, criticalCodes)) || t('alertCritical', 'Critical')}</AlertBadge>}
                        onClick={() => openSummary({ uuid: o.patientUuid, name: o.patientName })}
                        ariaLabel={`${o.patientName}, ${o.name} ${formatValueUnit(o.value, o.unit)}, ${flagWord(flagLevel(o.interpretationCode, criticalCodes))}`}
                      />
                    ))}
                  </List>
                  {critical.page?.complete ? <p className={kitStyles.small}>{checkedLine(critical.page)}.</p> : null}
                </>
              )}
            </>
          )}
        </Section>
      </div>

      <div id="amrs-queue">
        <Section title={t('waitingInQueue', 'Waiting in queue')} meta={queue.data ? `${waiting.length}${queue.page && !queue.page.complete ? '+' : ''}` : undefined}>
          {httpStatus(queue.error) === 404 ? (
            <EmptyLine>{t('queueNotInstalled', 'Queues are not set up on this server.')}</EmptyLine>
          ) : queue.error ? (
            <SectionError message={t('queueFailed', "The queue didn't load. Try again.")} onRetry={queue.retry} />
          ) : !queue.data ? (
            <SkeletonList rows={2} label={t('loadingQueue', 'Loading queue')} />
          ) : waiting.length === 0 ? (
            <EmptyLine>{t('nobodyWaiting', 'Nobody is waiting in a queue right now.')}</EmptyLine>
          ) : (
            <List>
              {waiting.map((q) => (
                <PatientRow
                  key={q.uuid}
                  patient={q.patient}
                  onOpen={openSummary}
                  end={q.startedAt ? formatWait(dayjs(now).diff(dayjs(q.startedAt), 'minute'), t) : undefined}
                  endSub={q.queue}
                  extra={q.priority && !/^not urgent$/i.test(q.priority) ? <AlertBadge level="warning">{q.priority}</AlertBadge> : undefined}
                />
              ))}
            </List>
          )}
          {queue.data ? <ListCapNotice page={queue.page} onRetry={queue.retry} what={t('queueWord', 'queue entries')} /> : null}
          {httpStatus(queue.error) !== 404 ? (
            <Button variant="ghost" onClick={() => navigate('/queue')}>
              {t('openQueue', 'Open queue: call in, done')}
            </Button>
          ) : null}
        </Section>
      </div>

      <div id="amrs-bills">
        <Section title={t('readyForPayment', 'Ready for payment')} meta={bills.data ? `${bills.data.length}${bills.page && !bills.page.complete ? '+' : ''}` : undefined}>
          {httpStatus(bills.error) === 403 ? (
            <EmptyLine>{t('noBillingAccess', "You don't have access to billing. Ask your clinic admin if you need it.")}</EmptyLine>
          ) : bills.error ? (
            <SectionError message={t('billsFailed', "Bills didn't load. Try again.")} onRetry={bills.retry} />
          ) : !bills.data ? (
            <SkeletonList rows={2} label={t('loadingBills', 'Loading bills')} />
          ) : bills.data.length === 0 ? (
            <EmptyLine>{t('noPendingBills', 'No bills are waiting for payment.')}</EmptyLine>
          ) : (
            <List>
              {bills.data.map((b) => (
                <PatientRow
                  key={b.uuid}
                  patient={b.patient}
                  onOpen={(p) => {
                    rememberPatient(p);
                    navigate(`/patient/${p.uuid}/checkout`);
                  }}
                  end={b.created ? dayjs(b.created).format('HH:mm') : undefined}
                  endSub={t('checkout', 'Checkout')}
                />
              ))}
            </List>
          )}
          {bills.data ? <ListCapNotice page={bills.page} onRetry={bills.retry} what={t('billsWord', 'bills')} /> : null}
        </Section>
      </div>
    </AppShell>
  );
}

export default function TasksScreen() {
  const { t } = useTranslation();
  const config = useConfig<AgenticConfig>();
  const session = useSession();
  const sessionLoc = session?.sessionLocation;
  const scope = useListScope(config.listScope?.defaultToSessionLocation ?? true, sessionLoc?.uuid);
  const maxPages = config.paging?.listMaxPages;
  const critical = useCriticalResultsToday(
    config.criticalInterpretationCodes,
    undefined,
    config.paging?.criticalResultsMaxPages,
    config.lab?.criticalWindowHours ?? 72,
  );
  const queue = useQueueEntries({ location: scope.location, maxPages });
  const bills = usePendingBills({ maxPages });
  const uuids = [...(queue.data ?? []).map((q) => q.patient.uuid), ...(bills.data ?? []).map((b) => b.patient.uuid)];
  return (
    <SafetyFlagsProvider uuids={uuids} critical={critical.data} ready={Boolean((queue.data || queue.error) && (bills.data || bills.error))}>
      <TasksView
        critical={critical}
        queue={queue}
        bills={bills}
        criticalCodes={config.criticalInterpretationCodes}
        waitingNames={config.queueStatus.waiting}
        locationName={scope.scope === 'all' ? t('allLocations', 'All locations') : sessionLoc?.display}
        scopeChips={<ScopeChips scope={scope.scope} onChange={scope.setScope} canScope={scope.canScope} locationName={sessionLoc?.display} />}
      />
    </SafetyFlagsProvider>
  );
}
