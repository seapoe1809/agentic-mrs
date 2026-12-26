/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect } from 'react';
import dayjs from 'dayjs';
import { useNone } from '../hooks/useNone';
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
  usePendingBills,
  useQueueEntries,
} from '../resources/today.resource';
import { rememberPatient } from '../resources/patients.resource';
import type { TrackedResult } from '../resources/use-tracked-swr';
import type { PagedResult } from '../resources/paging';
import { httpStatus } from '../utils/errors';
import { formatClinicalDateTime, formatWait } from '../utils/format';
import { formatValueDisplayUnit } from '../utils/units';
import { useCriticalWorklist } from '../resources/critical-worklist.resource';
import PatientRow from './patient-row.component';
import ScopeChips from '../components/scope-chips.component';
import { useListScope } from '../resources/scope';
import { SafetyFlagsProvider } from '../resources/safety-flags.resource';
import { useOnline } from '../hooks/useOnline';
import { useOrderAckFeature } from '../components/order-ack.component';
import OrdersToAcknowledge from './orders-to-acknowledge.component';
import { useCosignFeature } from '../components/cosign.component';
import { CosignInboxSection, ReturnedAlert, SentForCosignSection } from './cosign-lists.component';
import { useConsultFeature } from '../components/consult.component';
import { MedicinesDueSection, useMarWard } from '../components/mar-lists.component';
import { ConsultNewsAlert, ConsultsForMeSection, MyConsultRequestsSection } from './consult-lists.component';


export interface TasksViewProps {
  critical: PagedResult<Array<CriticalResultRow & { count?: number; patientId?: string }>>;
  /** TASK-0040: 'ack' = critical results nobody has acknowledged yet (module); 'scan' / absent = FHIR scan of the window. */
  criticalSource?: 'ack' | 'scan';
  queue: PagedResult<Array<QueueEntryRow>>;
  bills: PagedResult<Array<PendingBill>>;
  criticalCodes: Array<string>;
  waitingNames: Array<string>;
  locationName?: string;
  now?: Date;
  scopeChips?: React.ReactNode;
  /** TASK-0066: "Orders to acknowledge" (after the critical results; absent = not shown). */
  ordersToAck?: React.ReactNode;
  /** TASK-0070: an order I sent came back (top of the screen, before anything else). */
  cosignAlert?: React.ReactNode;
  /** TASK-0070: "Awaiting your cosign" and "Sent for cosign" (after the critical results). */
  cosign?: React.ReactNode;
  /** TASK-0074: "Medicines due" at the work location (after the critical results; absent = not shown). */
  medicinesDue?: React.ReactNode;
}

/**
 * Tasks: the shift's work list, read-only, from backend lists. Safety first: critical results, then
 * patients waiting in a queue, then bills ready for payment (handed to esm-billing).
 */
export function TasksView({ critical, criticalSource, queue, bills, criticalCodes, waitingNames, locationName, now = new Date(), scopeChips, ordersToAck, cosignAlert, cosign, medicinesDue }: TasksViewProps) {
  const { t } = useTranslation();
  const none = useNone(); // BUG-0496
  const navigate = useNavigate();
  const { hash } = useLocation();
  const flagWord = useFlagWord();
  const checkedLine = useCheckedLine(criticalSource);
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
  // TASK-0040: a critical result opens the patient's Results, where the Critical group has Acknowledge
  const openResults = (p: { uuid: string; name: string }) => {
    rememberPatient(p);
    navigate(`/patient/${p.uuid}/results`);
  };
  const unacked = criticalSource === 'ack';
  const valueWords = (o: { name: string; value: string; unit?: string; count?: number }) =>
    [
      `${o.name} ${formatValueDisplayUnit(o.value, o.unit)}`,
      (o.count ?? 1) > 1 ? t('nCriticalValues', '{{count}} critical values', { count: o.count }) : '',
    ]
      .filter(Boolean)
      .join(' · ');
  const waiting = (queue.data ?? []).filter((q) => waitingNames.map((x) => x.toLowerCase()).includes(q.status.toLowerCase()));

  return (
    <AppShell title={t('tabTasks', 'Tasks')} crumb={locationName}>
      {cosignAlert}
      {scopeChips}
      <div id="amrs-critical">
        <Section
          title={
            unacked
              ? t('criticalToAcknowledge', 'Critical results to acknowledge')
              : t('criticalResultsWindow', 'Critical results · last {{hours}} h', { hours })
          }
          meta={critical.data && none.count(critical.data.length) !== undefined ? `${critical.data.length}${critical.page && !critical.page.complete ? '+' : ''}` : undefined}
        >
          {critical.error ? (
            <SectionError blocking message={t('criticalFailed', "Critical results didn't load. Check the lab list in the full chart, and try again.")} onRetry={critical.retry} error={critical.error} />
          ) : !critical.data ? (
            <SkeletonList rows={2} label={t('loadingCritical', 'Loading critical results')} />
          ) : (
            <>
              {critical.page && !critical.page.complete ? <CriticalCheckIncomplete page={critical.page} onRetry={critical.retry} source={criticalSource} /> : null}
              {critical.data.length === 0 && none.unsure ? (
                <EmptyLine>{null}</EmptyLine>
              ) : critical.data.length === 0 ? (
                critical.page && !critical.page.complete ? null : (
                  <Alert
                    level="success"
                    role="status"
                    title={
                      unacked
                        ? t('noCriticalToAck', 'No critical results waiting to be acknowledged (last {{hours}} h).', { hours })
                        : t('noCriticalWindow', 'No critical lab results in the last {{hours}} h.', { hours })
                    }
                  >
                    {!unacked && checkedLine(critical.page) ? `${checkedLine(critical.page)}.` : undefined}
                  </Alert>
                )
              ) : (
                <>
                  {unacked ? (
                    <p className={kitStyles.small} style={{ margin: 0 }}>
                      {t('criticalTapToAck', 'Last {{hours}} h, newest first. Tap a patient to see the result and acknowledge it.', { hours })}
                    </p>
                  ) : null}
                  <List>
                    {critical.data.map((o) => {
                      const flag = flagWord(flagLevel(o.interpretationCode, criticalCodes)) || t('alertCritical', 'Critical');
                      const when = formatClinicalDateTime(o.effective, t);
                      return (
                        <ListRow
                          key={`${o.patientUuid}:${o.id}`}
                          lead={<Avatar name={o.patientName} toneKey={o.patientUuid} />}
                          title={o.patientName}
                          subtitle={valueWords(o)}
                          end={when || undefined}
                          endSub={o.patientId}
                          extra={<AlertBadge level="critical">{flag}</AlertBadge>}
                          onClick={() => openResults({ uuid: o.patientUuid, name: o.patientName })}
                          ariaLabel={[o.patientName, o.patientId, valueWords(o), flag, when, t('openResults', 'open results')].filter(Boolean).join(', ')}
                        />
                      );
                    })}
                  </List>
                  {!unacked && critical.page?.complete ? <p className={kitStyles.small}>{checkedLine(critical.page)}.</p> : null}
                </>
              )}
            </>
          )}
        </Section>
      </div>

      {medicinesDue}

      {cosign}

      {ordersToAck ? <div id="amrs-orderack">{ordersToAck}</div> : null}

      <div id="amrs-queue">
        <Section title={t('waitingInQueue', 'Waiting in queue')} meta={queue.data && none.count(waiting.length) !== undefined ? `${waiting.length}${queue.page && !queue.page.complete ? '+' : ''}` : undefined}>
          {httpStatus(queue.error) === 404 ? (
            <EmptyLine always>{t('queueNotInstalled', 'Queues are not set up on this server.')}</EmptyLine>
          ) : queue.error ? (
            <SectionError message={t('queueFailed', "The queue didn't load. Try again.")} onRetry={queue.retry} error={queue.error} />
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
        <Section title={t('readyForPayment', 'Ready for payment')} meta={bills.data && none.count(bills.data.length) !== undefined ? `${bills.data.length}${bills.page && !bills.page.complete ? '+' : ''}` : undefined}>
          {httpStatus(bills.error) === 403 ? (
            <EmptyLine always>{t('noBillingAccess', "You don't have access to billing. Ask your clinic admin if you need it.")}</EmptyLine>
          ) : bills.error ? (
            <SectionError message={t('billsFailed', "Bills didn't load. Try again.")} onRetry={bills.retry} error={bills.error} />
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
  const critical = useCriticalWorklist({ location: scope.location });
  const queue = useQueueEntries({ location: scope.location, maxPages });
  const bills = usePendingBills({ maxPages });
  const online = useOnline();
  const ack = useOrderAckFeature();
  const cosign = useCosignFeature();
  const consults = useConsultFeature();
  const medicines = useMarWard(sessionLoc?.uuid);
  const uuids = [...(queue.data ?? []).map((q) => q.patient.uuid), ...(bills.data ?? []).map((b) => b.patient.uuid)];
  return (
    <SafetyFlagsProvider uuids={uuids} critical={critical.data} ready={Boolean((queue.data || queue.error) && (bills.data || bills.error))}>
      <TasksView
        critical={critical}
        criticalSource={critical.source}
        queue={queue}
        bills={bills}
        criticalCodes={config.criticalInterpretationCodes}
        waitingNames={config.queueStatus.waiting}
        locationName={scope.scope === 'all' ? t('allLocations', 'All locations') : sessionLoc?.display}
        ordersToAck={
          ack.on ? (
            <OrdersToAcknowledge
              feature={ack}
              online={online}
              locationUuid={sessionLoc?.uuid}
              locationName={sessionLoc?.display}
              referralOrdersSetUp={Boolean(config.referral?.orderTypeUuid)}
            />
          ) : undefined
        }
        scopeChips={<ScopeChips scope={scope.scope} onChange={scope.setScope} canScope={scope.canScope} locationName={sessionLoc?.display} />}
        cosignAlert={
          <>
            <ReturnedAlert feature={cosign} />
            {/* TASK-0072: a consult I asked for was answered or declined */}
            <ConsultNewsAlert feature={consults} />
          </>
        }
        medicinesDue={<MedicinesDueSection feature={medicines} locationName={sessionLoc?.display} />}
        cosign={
          <>
            <CosignInboxSection feature={cosign} />
            <SentForCosignSection feature={cosign} />
            <ConsultsForMeSection feature={consults} />
            <MyConsultRequestsSection feature={consults} />
          </>
        }
      />
    </SafetyFlagsProvider>
  );
}
