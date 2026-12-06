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
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useConfig, usePatient, useSession } from '@openmrs/esm-framework';
import type { AgenticConfig } from '../config-schema';
import { Alert, AlertBadge, type AlertLevel } from '../components/alert.component';
import { alertLevelForFlag, FlagBadge, flagLevel, useFlagWord } from '../components/clinical-value.component';
import { LabTrendSheet, TrendFlagButton } from '../components/lab-trend.component';
import { ListCapNotice } from '../components/paging-notes.component';
import { type BannerPatient, displayName } from '../components/patient-banner-compact.component';
import { EmptyLine, SectionError } from '../components/section.component';
import { Button, kitStyles } from '../kit/primitives.component';
import { Sparkline } from '../kit/charts.component';
import { ChipFilter, Field, List, ListRow, Section, SkeletonList } from '../kit/collections.component';
import { Sheet, showToast } from '../kit/overlays.component';
import { useOnline } from '../hooks/useOnline';
import AppShell from '../shell/app-shell.component';
import { PlusIcon } from '../shell/icons.component';
import {
  type OrderItem,
  type OrderKind,
  type OrderKindConfig,
  type ResultsPages,
  orderKind,
  useActiveOrders,
  usePatientLabResults,
} from '../resources/chart-lists.resource';
import { type LabGroup, groupLabResults, isFlaggedGroup } from '../resources/lab-review.resource';
import { discontinueOrder } from '../resources/orders.resource';
import type { PagedResult } from '../resources/paging';
import { type AllergyItem, useActiveVisit, useAllergies } from '../resources/patient-summary.resource';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { httpStatus, serverMessage } from '../utils/errors';
import { useRevalidatePatient } from '../resources/revalidate';
import { formatClinicalDateTime, formatValueUnit } from '../utils/format';
import PatientHeader from '../screens/patient-header.component';
import styles from './chart.scss';
import { useShowButton } from '../shell/buttons';
import vs from '../screens/vitals.scss';
import secStyles from './vitals-sections.scss';
import { ResultsSheet } from '../screens/lab.component';
import { useAttachmentRules } from '../notes-ai/attachments.component';
import { type AttachmentItem, type AttachmentRules, uploadAttachment, useAttachments } from '../resources/attachments.resource';
import {
  type LabRequest,
  type LabTestDefinition,
  type LabValues,
  buildLabResultsPayload,
  saveLabResults,
  setLabStatus,
  useLabTestDefinition,
} from '../resources/lab-worklist.resource';
import { type LabTest, useLabOrderables } from '../resources/orders.resource';
import {
  type Membership,
  type ResultGroupConfig,
  type ResultSection,
  buildStandaloneResultEncounter,
  criticalTests,
  saveTypedResult,
  sectionResults,
  usePendingLabOrders,
  useResultGroups,
  useResultMembership,
} from '../resources/result-groups.resource';
import { type AddMode, AddResultMenu, ResultFiles, TypeResultPicker, UploadResultSheet, standaloneRequest } from './results-add.component';

// Orders and Results (W-13, docs/design/screens/orders-results.md). Allergies stay visible at the top (safety first).
// TASK-0020: Orders can be placed ("New order") and stopped (confirm sheet); Results are grouped by test with a trend.

function Allergies({ allergies }: { allergies: TrackedResult<Array<AllergyItem>> }) {
  const { t } = useTranslation();
  const list = allergies.data ?? [];
  if (!list.length) {
    return null;
  }
  const severe = list.filter((a) => a.severity === 'severe' || a.highCriticality);
  return (
    <AlertBadge level={severe.length ? 'critical' : 'warning'}>
      {t('allergiesShort', 'Allergies: {{list}}', { list: (severe.length ? severe : list).map((a) => a.allergen).join(', ') })}
    </AlertBadge>
  );
}

interface CommonProps {
  patientUuid: string;
  patient?: BannerPatient;
  patientLoading?: boolean;
  visit?: { type: string; started?: string } | null;
  allergies: TrackedResult<Array<AllergyItem>>;
  chartBasePath: string;
  dashboard: string;
}

// ======================= orders =======================

function useStatusWord() {
  const { t } = useTranslation();
  return (o: OrderItem): { word: string; level: AlertLevel } => {
    switch (o.fulfillerStatus) {
      case 'RECEIVED':
        return { word: t('orderReceived', 'Received'), level: 'neutral' };
      case 'IN_PROGRESS':
        return { word: t('orderInProgress', 'In progress'), level: 'info' };
      case 'COMPLETED':
        return { word: t('orderCompleted', 'Completed'), level: 'success' };
      case 'ON_HOLD':
        return { word: t('orderOnHold', 'On hold'), level: 'warning' };
      case 'EXCEPTION':
        return { word: t('orderProblem', 'Problem reported'), level: 'warning' };
      case 'DECLINED':
        return { word: t('orderDeclined', 'Declined'), level: 'warning' };
      default:
        return { word: t('orderActive', 'Active'), level: 'neutral' };
    }
  };
}

export interface OrdersViewProps extends CommonProps {
  orders: PagedResult<Array<OrderItem>>;
  online?: boolean;
  /** "New order" (TASK-0020). Absent = view only. */
  onNewOrder?: () => void;
  /** Stop one order (the confirm sheet's "Stop order" tap). Absent = no Stop buttons. */
  onStop?: (o: OrderItem, reason: string) => Promise<void>;
  /** Why the clinician cannot stop an order now (no visit, no provider record); shown in the sheet. */
  stopBlocked?: string;
  /** TASK-0030: order types (config) that make the Labs / Meds / Other groups. */
  kinds?: OrderKindConfig;
}

export function OrdersView({ orders, online = true, onNewOrder, onStop, stopBlocked, kinds = {}, ...c }: OrdersViewProps) {
  const { t } = useTranslation();
  const status = useStatusWord();
  const name = c.patient ? displayName(c.patient) : '';
  const [stopping, setStopping] = useState<OrderItem | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [stopError, setStopError] = useState<{ kind: 'failed' | 'forbidden'; detail?: string } | null>(null);
  // BUG-0001: orders stopped here stay visible (as "Stopped", no Stop button) until the list reloads without them,
  // so a second tap can never send a second DISCONTINUE.
  const [stoppedIds, setStoppedIds] = useState<Array<string>>([]);
  // TASK-0030: Labs, Meds, Other (by order type from config), newest first inside each; empty groups are not shown
  const kindLabel: Record<OrderKind, string> = { labs: t('ordersLabs', 'Labs'), meds: t('ordersMeds', 'Meds'), other: t('otherOrders', 'Other') };
  const groups = new Map<string, Array<OrderItem>>();
  for (const k of ['labs', 'meds', 'other'] as Array<OrderKind>) {
    const rows = (orders.data ?? [])
      .filter((o) => orderKind(o, kinds) === k)
      .sort((a, b) => (b.activated ?? '').localeCompare(a.activated ?? ''));
    if (rows.length) {
      groups.set(kindLabel[k], rows);
    }
  }

  const closeStop = () => {
    setStopping(null);
    setReason('');
    setStopError(null);
  };
  const confirmStop = async () => {
    if (!stopping || !onStop || busy || stoppedIds.includes(stopping.uuid)) {
      return;
    }
    setBusy(true);
    setStopError(null);
    try {
      await onStop(stopping, reason);
      setStoppedIds((ids) => [...ids, stopping.uuid]);
      closeStop();
    } catch (e) {
      setStopError({ kind: httpStatus(e) === 403 ? 'forbidden' : 'failed', detail: serverMessage(e) });
    } finally {
      setBusy(false);
    }
  };

  let body: React.ReactNode;
  if (orders.error) {
    body =
      httpStatus(orders.error) === 403 ? (
        <Alert level="warning" title={t('noOrdersAccess', "You don't have access to orders. Ask your clinic admin if you need it.")} />
      ) : (
        <SectionError message={t('ordersFailed', "Orders didn't load. Try again.")} onRetry={orders.retry} />
      );
  } else if (!orders.data) {
    body = <SkeletonList rows={4} label={t('loadingOrders', 'Loading orders')} />;
  } else if (orders.data.length === 0) {
    body = (
      <EmptyLine
        action={
          onNewOrder ? (
            <Button variant="moss" onClick={onNewOrder}>
              {t('placeFirstOrder', 'Place an order')}
            </Button>
          ) : undefined
        }
      >
        {t('noActiveOrders', 'No active orders.')}
      </EmptyLine>
    );
  } else {
    body = (
      <>
        {[...groups.entries()].map(([type, rows]) => (
          <Section key={type} title={type} meta={String(rows.length)}>
            <List>
              {rows.map((o) => {
                const stoppedHere = stoppedIds.includes(o.uuid);
                const s = stoppedHere ? { level: 'neutral' as const, word: t('orderStoppedWord', 'Stopped') } : status(o);
                return (
                  <ListRow
                    key={o.uuid}
                    title={kinds.otherConceptUuid && o.conceptUuid === kinds.otherConceptUuid && o.instructions ? o.instructions : o.name}
                    subtitle={[o.detail, kinds.otherConceptUuid && o.conceptUuid === kinds.otherConceptUuid ? '' : o.instructions, o.orderer].filter(Boolean).join(' · ')}
                    end={o.activated ? dayjs(o.activated).format('D MMM') : undefined}
                    endSub={o.expires ? t('untilDate', 'until {{date}}', { date: dayjs(o.expires).format('D MMM') }) : undefined}
                    extra={
                      <>
                        <AlertBadge level={s.level}>{s.word}</AlertBadge>
                        {o.urgency && o.urgency !== 'ROUTINE' ? <AlertBadge level="warning">{o.urgency === 'STAT' ? t('stat', 'STAT') : o.urgency}</AlertBadge> : null}
                        {onStop && !stoppedHere ? (
                          <Button variant="ghost" size="sm" onClick={() => setStopping(o)} aria-label={t('stopOrderNamed', 'Stop {{name}}', { name: o.name })}>
                            {t('stop', 'Stop')}
                          </Button>
                        ) : null}
                      </>
                    }
                    ariaLabel={[o.name, o.detail, s.word, o.activated ? t('startedOn', 'started {{date}}', { date: dayjs(o.activated).format('D MMM YYYY') }) : ''].filter(Boolean).join(', ')}
                  />
                );
              })}
            </List>
          </Section>
        ))}
        <ListCapNotice page={orders.page} onRetry={orders.retry} what={t('ordersWord', 'orders')} />
      </>
    );
  }
  const stopReason = !online ? t('offlineStop', 'Offline. Connect to stop an order.') : stopBlocked;
  return (
    <AppShell
      title={t('activeOrders', 'Active orders')}
      crumb={name}
      back={{ label: t('backToSummary', 'Back to summary'), to: `/patient/${encodeURIComponent(c.patientUuid)}/summary` }}
      fab={
        onNewOrder ? (
          <Button variant="primary" size="lg" onClick={onNewOrder}>
            <PlusIcon />
            {t('newOrder', 'New order')}
          </Button>
        ) : undefined
      }
    >
      <PatientHeader patientUuid={c.patientUuid} patient={c.patient} isLoading={c.patientLoading} visit={c.visit}>
        <Allergies allergies={c.allergies} />
      </PatientHeader>
      {body}
      {onNewOrder ? <p className={kitStyles.small}>{t('ordersPhoneScopeShort', 'To change a dose, stop the order and place a new one.')}</p> : null}
      <Sheet
        open={Boolean(stopping)}
        onClose={closeStop}
        title={t('stopOrderQ', 'Stop this order?')}
        footer={
          <>
            <Button onClick={closeStop} disabled={busy}>
              {t('keepOrder', 'Keep order')}
            </Button>
            <Button variant="danger" onClick={confirmStop} disabled={busy || Boolean(stopReason)}>
              {busy ? t('stopping', 'Stopping…') : t('stopOrder', 'Stop order')}
            </Button>
          </>
        }
      >
        {stopping ? (
          <div style={{ display: 'grid', gap: 12 }}>
            <p>
              <b>{stopping.name}</b>
              {stopping.detail ? <span className={kitStyles.small}> · {stopping.detail}</span> : null}
            </p>
            <Field label={t('stopReason', 'Reason (optional)')} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} disabled={busy} />
            <p className={kitStyles.small}>{t('stopOrderHint', 'The order ends now, under your name. It stays in the record as stopped.')}</p>
            {stopReason ? <Alert level="warning" role="status" title={stopReason} /> : null}
            {stopError ? (
              <Alert
                level="critical"
                role="alert"
                title={
                  stopError.kind === 'forbidden'
                    ? t('noStopAccess', "You don't have access to stop orders. Ask your clinic admin if you need it.")
                    : stopError.detail
                      ? t('stopRefused', 'Order not stopped. The server said:')
                      : t('stopFailed', 'Order not stopped. The server did not respond. Try again.')
                }
              >
                {stopError.kind === 'failed' && stopError.detail ? stopError.detail : null}
              </Alert>
            ) : null}
          </div>
        ) : null}
      </Sheet>
    </AppShell>
  );
}

/** Why an order cannot be signed or stopped right now, or undefined. Shared with the New order screen. */
export function useOrderBlocker(visitUuid: string | null | undefined, providerUuid: string | undefined) {
  const { t } = useTranslation();
  if (visitUuid === null) {
    return t('ordersNeedVisit', 'Orders are placed in a visit. Start a visit first.');
  }
  if (!providerUuid) {
    return t('ordersNeedProvider', 'Your account has no provider record, so you cannot sign orders. Ask your clinic admin.');
  }
  return undefined;
}

export function OrdersScreen({ patientUuid }: { patientUuid: string }) {
  const { t } = useTranslation();
  const config = useConfig<AgenticConfig>();
  const session = useSession();
  const navigate = useNavigate();
  const online = useOnline();
  const { patient, isLoading } = usePatient(patientUuid);
  const visit = useActiveVisit(patientUuid);
  const providerUuid = session?.currentProvider?.uuid;
  const blocked = useOrderBlocker(visit.data === undefined ? undefined : (visit.data?.uuid ?? null), providerUuid);
  const showButton = useShowButton();
  const revalidate = useRevalidatePatient();
  return (
    <OrdersView
      patientUuid={patientUuid}
      patient={patient as BannerPatient | undefined}
      patientLoading={isLoading}
      visit={visit.data}
      allergies={useAllergies(patientUuid)}
      orders={useActiveOrders(patientUuid, config.orders?.careSettingUuid, config.paging?.listMaxPages)}
      chartBasePath={config.chartBasePath}
      dashboard={config.orders?.chartDashboard ?? 'orders'}
      online={online}
      onNewOrder={showButton('order.new') ? () => navigate(`/patient/${encodeURIComponent(patientUuid)}/orders/new`) : undefined}
      stopBlocked={blocked}
      kinds={{
        testOrderTypeUuid: config.orders?.testOrderTypeUuid,
        drugOrderTypeUuid: config.orders?.drugOrderTypeUuid,
        otherConceptUuid: config.orders?.otherConceptUuid,
      }}
      onStop={!showButton('order.stop') ? undefined : async (o, reason) => {
        await discontinueOrder(
          { patientUuid, visitUuid: visit.data!.uuid, providerUuid: providerUuid!, locationUuid: session?.sessionLocation?.uuid, cfg: config.orders },
          o.uuid,
          reason,
        );
        await revalidate(patientUuid); // BUG-0001
        showToast(t('orderStopped', 'Order stopped.'));
      }}
    />
  );
}

// ======================= results (lab review) =======================

type ResultFilter = 'all' | 'flagged';

/**
 * "Normal 3.5–5.1 · Critical < 2.5 or > 6.5". BUG-0002: the O3 shell's i18next HTML-escapes interpolated values by
 * default, and React then showed "&lt;" literally. React escapes text itself, so escaping is turned off here.
 */
export function rangeLine(t: (key: string, fallback: string, options: Record<string, unknown>) => string, r: { range?: string; critical?: string }): string {
  const raw = { interpolation: { escapeValue: false } };
  return [r.range ? t('normalRange', 'Normal {{range}}', { range: r.range, ...raw }) : '', r.critical ? t('criticalRange', 'Critical {{range}}', { range: r.critical, ...raw }) : '']
    .filter(Boolean)
    .join(' · ');
}

function LabGroupRow({ g, criticalCodes, onTrend }: { g: LabGroup; criticalCodes: Array<string>; onTrend?: (g: LabGroup) => void }) {
  const { t } = useTranslation();
  const flagWord = useFlagWord();
  const [open, setOpen] = useState(false);
  const r = g.latest;
  const alertLevel = alertLevelForFlag(g.level);
  const word = flagWord(g.level);
  const tone = alertLevel === 'critical' ? 'var(--danger)' : alertLevel === 'warning' ? 'var(--warning)' : undefined;
  const ranges = rangeLine(t, r);
  const ec = g.earlierCriticalItem;
  // "Earlier result critical: 7.3 mmol/L · Yesterday 10:09" — the critical value stays in view next to the later result
  const earlierWords =
    g.earlierCritical && alertLevel !== 'critical'
      ? [t('earlierCritical', 'Earlier result critical'), ec ? `${formatValueUnit(ec.value, ec.unit)} · ${formatClinicalDateTime(ec.effective, t)}` : '']
          .filter(Boolean)
          .join(': ')
      : '';
  // TASK-0027 item 2: tap the flag for this test's trend (only when the test is known by concept)
  const trailing =
    onTrend && r.conceptUuid && (alertLevel || g.earlierCritical) ? (
      <TrendFlagButton level={alertLevel ? g.level : 'normal'} name={g.name} onClick={() => onTrend(g)} />
    ) : undefined;
  return (
    <>
      <ListRow
        title={g.name}
        subtitle={[ranges, formatClinicalDateTime(r.effective, t)].filter(Boolean).join(' · ')}
        end={formatValueUnit(r.value, r.unit)}
        endSub={g.history.length > 1 ? t('nResults', '{{count}} results', { count: g.history.length }) : undefined}
        onClick={() => setOpen((v) => !v)}
        trailing={trailing}
        extra={
          <>
            {alertLevel && word && !trailing ? <FlagBadge level={g.level} /> : null}
            {earlierWords ? <AlertBadge level="critical">{earlierWords}</AlertBadge> : null}
            {g.earlierFlagged ? <AlertBadge level="neutral">{t('earlierFlagged', '{{count}} earlier flagged', { count: g.earlierFlagged })}</AlertBadge> : null}
            {g.trend.length > 1 ? (
              <span className={styles.trend}>
                <Sparkline values={g.trend} tone={tone} />
              </span>
            ) : null}
          </>
        }
        ariaLabel={[
          g.name,
          formatValueUnit(r.value, r.unit),
          word,
          // BUG-0009: the badge sits outside the row's button, so say it here too
          earlierWords,
          formatClinicalDateTime(r.effective, t),
          g.trend.length > 1 ? t('trendSpoken', 'last {{n}}: {{values}}', { n: g.trend.length, values: g.trend.join(', ') }) : '',
          open ? t('hideHistory', 'hide history') : t('showHistory', 'show history'),
        ]
          .filter(Boolean)
          .join(', ')}
      />
      {open ? (
        <li className={styles.history}>
          <ol aria-label={t('historyOf', 'History of {{name}}', { name: g.name })}>
            {g.history.map((h) => {
              const lvl = flagLevel(h.interpretationCode, criticalCodes);
              const al = alertLevelForFlag(lvl);
              return (
                <li key={h.id}>
                  <span>{formatClinicalDateTime(h.effective, t)}</span>
                  <b>{formatValueUnit(h.value, h.unit)}</b>
                  {al ? <FlagBadge level={lvl} /> : <span />}
                </li>
              );
            })}
          </ol>
        </li>
      ) : null}
    </>
  );
}

export interface ResultsViewProps extends CommonProps {
  results: ResultsPages;
  criticalCodes: Array<string>;
  trendCount?: number;
  /** Start on "Flagged" (assistant review_labs, ?flagged=1). */
  initialFilter?: ResultFilter;
  /** BUG-0005: earlier critical results count as flagged inside this rolling window (config lab.criticalWindowHours). */
  criticalWindowHours?: number;
  now?: Date;
  /** TASK-0030: configured groups (concept sets / classes) and the membership read from the server. */
  resultGroups?: Array<ResultGroupConfig>;
  membership?: Membership;
  /** TASK-0030: ordered tests without a result yet (shown below the results). */
  pending?: TrackedResult<Array<LabRequest>>;
  /** TASK-0030: photos / PDFs added as results (attachments whose description starts with the prefix). */
  files?: TrackedResult<Array<AttachmentItem>>;
  filePrefix?: string;
  /** TASK-0030: add a result by typing, photo or PDF. Absent = view only. */
  add?: AddResultActions;
}

export interface AddResultActions {
  online: boolean;
  /** Enter the result of a pending order (lab.enterResults). */
  canEnterOrdered: boolean;
  labTests: TrackedResult<Array<LabTest>>;
  useDefinition: React.ComponentProps<typeof ResultsSheet>['useDefinition'];
  onSaveOrdered: (req: LabRequest, def: LabTestDefinition, values: LabValues) => Promise<void>;
  onSaveTyped: (req: LabRequest, def: LabTestDefinition, values: LabValues) => Promise<void>;
  onMarkDone: (req: LabRequest) => Promise<void>;
  onUpload: (file: File, description: string) => Promise<void>;
  rules: AttachmentRules;
  /** Why a typed result can't be saved now (offline handled separately). */
  typedBlocked?: string;
}

function ResultSectionBlock({
  section,
  open,
  onToggle,
  criticalCodes,
  onTrend,
}: {
  section: ResultSection;
  open: boolean;
  onToggle: () => void;
  criticalCodes: Array<string>;
  onTrend: (g: LabGroup) => void;
}) {
  const { t } = useTranslation();
  const bodyId = `results-group-${section.id}`;
  return (
    <section className={vs.group} aria-label={section.label} data-testid={`results-group-${section.id}`}>
      <h2 className={vs.groupHead}>
        <button type="button" className={vs.groupToggle} aria-expanded={open} aria-controls={bodyId} onClick={onToggle}>
          <span className={vs.chevron} aria-hidden="true">
            ›
          </span>
          <span className={vs.groupTitle}>{section.label}</span>
          <span className={vs.groupMeta}>
            {section.critical ? (
              <AlertBadge level="critical">{t('nCritical', '{{count}} critical', { count: section.critical })}</AlertBadge>
            ) : section.flagged ? (
              <AlertBadge level="warning">{t('nFlagged', '{{count}} flagged', { count: section.flagged })}</AlertBadge>
            ) : null}
            <span className={secStyles.groupCount}>{t('nTests', '{{count}} tests', { count: section.tests.length })}</span>
          </span>
        </button>
      </h2>
      <div id={bodyId} hidden={!open}>
        <List label={section.label}>
          {section.tests.map((g) => (
            <LabGroupRow key={g.key} g={g} criticalCodes={criticalCodes} onTrend={onTrend} />
          ))}
        </List>
      </div>
    </section>
  );
}

export function ResultsView({
  results,
  criticalCodes,
  trendCount = 6,
  initialFilter = 'all',
  criticalWindowHours = 72,
  now,
  resultGroups = [],
  membership,
  pending,
  files,
  filePrefix = 'Lab result',
  add,
  ...c
}: ResultsViewProps) {
  const { t } = useTranslation();
  const [filter, setFilter] = useState<ResultFilter>(initialFilter);
  const [trendOf, setTrendOf] = useState<{ conceptUuid: string; name: string } | null>(null);
  const [openIds, setOpenIds] = useState<Record<string, boolean>>({});
  const [mode, setMode] = useState<AddMode | null>(null);
  const [entering, setEntering] = useState<LabRequest | null>(null);
  const name = c.patient ? displayName(c.patient) : '';
  const shown = results.data?.length ?? 0;
  const groups = useMemo(
    () => groupLabResults(results.data ?? [], criticalCodes, trendCount, { windowHours: criticalWindowHours, now }),
    [results.data, criticalCodes, trendCount, criticalWindowHours, now],
  );
  const flagged = groups.filter(isFlaggedGroup); // BUG-0005: includes tests with an earlier critical result
  const visible = filter === 'flagged' ? flagged : groups;
  // critical tests are listed once, at the top (never behind a tap); the groups hold every other test
  const critical = useMemo(() => criticalTests(groups), [groups]);
  const sections = useMemo(
    () => sectionResults(visible.filter((g) => !critical.includes(g)), resultGroups, membership, t('resultsOther', 'Other')),
    [visible, critical, resultGroups, membership, t],
  );
  // open by default: sections with a flagged test, and the one holding the newest result
  const newestId = [...sections].sort((a, b) => (b.newest ?? '').localeCompare(a.newest ?? ''))[0]?.id;
  const isOpen = (s: ResultSection) => openIds[s.id] ?? (s.flagged > 0 || s.id === newestId);
  const onTrend = (x: LabGroup) => x.latest.conceptUuid && setTrendOf({ conceptUuid: x.latest.conceptUuid, name: x.name });
  const pendingRows = pending?.data ?? [];
  const fileRows = files?.data ?? [];
  const nothing = results.data?.length === 0 && !pendingRows.length && !fileRows.length;

  let body: React.ReactNode;
  if (results.error && !results.data) {
    body =
      httpStatus(results.error) === 403 ? (
        <Alert level="warning" title={t('noResultsAccess', "You don't have access to lab results. Ask your clinic admin if you need it.")} />
      ) : (
        <SectionError message={t('resultsFailed', "Lab results didn't load. Try again.")} onRetry={results.retry} />
      );
  } else if (!results.data) {
    body = <SkeletonList rows={6} label={t('loadingResults', 'Loading lab results')} />;
  } else if (results.data.length === 0) {
    body = nothing ? (
      <EmptyLine
        action={
          add ? (
            <Button variant="moss" onClick={() => setMode('menu')}>
              {t('addResult', 'Add a result')}
            </Button>
          ) : undefined
        }
      >
        {t('noLabResults', 'No lab results recorded for this patient.')}
      </EmptyLine>
    ) : (
      <p className={kitStyles.small}>{t('noLabResultsYet', 'No results recorded yet.')}</p>
    );
  } else {
    body = (
      <>
        <ChipFilter<ResultFilter>
          label={t('resultFilter', 'Show')}
          value={filter}
          onChange={setFilter}
          options={[
            { key: 'all', label: t('allTests', 'All tests'), count: groups.length },
            { key: 'flagged', label: t('flaggedOnly', 'Flagged only'), count: flagged.length },
          ]}
        />
        {filter === 'flagged' && results.hasMore ? (
          <Alert level="warning" role="status" title={t('flaggedPartial', 'Checked the {{n}} newest results. Older results are not checked yet.', { n: shown })} />
        ) : null}
        {/* safety first: critical results are never behind a tap */}
        {critical.length ? (
          <Section title={t('criticalResults', 'Critical')} meta={String(critical.length)}>
            <List label={t('criticalResults', 'Critical')}>
              {critical.map((g) => (
                <LabGroupRow key={g.key} g={g} criticalCodes={criticalCodes} onTrend={onTrend} />
              ))}
            </List>
          </Section>
        ) : null}
        {visible.length === 0 && !critical.length ? (
          <EmptyLine>{t('noFlaggedTests', 'No flagged tests in the latest results.')}</EmptyLine>
        ) : (
          sections.map((s) => (
            <ResultSectionBlock
              key={s.id}
              section={s}
              open={isOpen(s)}
              onToggle={() => setOpenIds((o) => ({ ...o, [s.id]: !isOpen(s) }))}
              criticalCodes={criticalCodes}
              onTrend={onTrend}
            />
          ))
        )}
        {results.error ? (
          <Alert
            level="warning"
            role="status"
            title={t('moreResultsFailed', "More results didn't load.")}
            actions={
              <Button variant="moss" onClick={results.retry}>
                {t('tryAgain', 'Try again')}
              </Button>
            }
          />
        ) : null}
        {results.hasMore ? (
          <Button variant="secondary" block onClick={results.loadMore} disabled={results.loadingMore}>
            {results.loadingMore ? t('loading', 'Loading…') : t('showOlderResults', 'Show older results')}
          </Button>
        ) : null}
      </>
    );
  }

  const pendingBlock = pending ? (
    <Section title={t('pendingResults', 'Pending')} meta={pending.data ? String(pendingRows.length) : undefined}>
      {pending.error ? (
        <SectionError message={t('pendingFailed', "Ordered tests didn't load. Try again.")} onRetry={pending.retry} />
      ) : !pending.data ? (
        <SkeletonList rows={2} label={t('loadingPending', 'Loading ordered tests')} />
      ) : pendingRows.length ? (
        <List label={t('pendingResults', 'Pending')}>
          {pendingRows.map((r) => (
            <ListRow
              key={r.uuid}
              title={r.test}
              subtitle={[t('orderedOn', 'Ordered {{when}}', { when: formatClinicalDateTime(r.ordered, t, now) }), r.orderer].filter(Boolean).join(' · ')}
              extra={
                <>
                  <AlertBadge level={r.status === 'inProgress' ? 'info' : 'neutral'}>
                    {r.status === 'inProgress' ? t('orderInProgress', 'In progress') : t('awaitingResult', 'Awaiting result')}
                  </AlertBadge>
                  {r.urgency === 'STAT' ? <AlertBadge level="warning">{t('stat', 'STAT')}</AlertBadge> : null}
                  {add?.canEnterOrdered && r.encounterUuid ? (
                    <Button variant="moss" size="sm" onClick={() => setEntering(r)} aria-label={t('enterResultFor', 'Enter result for {{test}}', { test: r.test, interpolation: { escapeValue: false } })}>
                      {t('enterResult', 'Enter result')}
                    </Button>
                  ) : null}
                </>
              }
              ariaLabel={[r.test, r.status === 'inProgress' ? t('orderInProgress', 'In progress') : t('awaitingResult', 'Awaiting result'), formatClinicalDateTime(r.ordered, t, now)].join(', ')}
            />
          ))}
        </List>
      ) : (
        <p className={kitStyles.small} style={{ margin: 0 }}>
          {t('noPending', 'No tests waiting for a result.')}
        </p>
      )}
    </Section>
  ) : null;

  const filesBlock =
    files && (files.error || fileRows.length) ? (
      <Section title={t('resultFiles', 'Result files')} meta={String(fileRows.length)}>
        {files.error ? <SectionError message={t('recordsFailed', "Records didn't load. Try again.")} onRetry={files.retry} /> : <ResultFiles files={fileRows} prefix={filePrefix} />}
      </Section>
    ) : null;

  return (
    <AppShell
      title={t('labResults', 'Lab results')}
      crumb={name}
      back={{ label: t('backToSummary', 'Back to summary'), to: `/patient/${encodeURIComponent(c.patientUuid)}/summary` }}
      fab={
        add && !nothing ? (
          <Button variant="primary" size="lg" onClick={() => setMode('menu')}>
            <PlusIcon />
            {t('addResultShort', 'Add result')}
          </Button>
        ) : undefined
      }
    >
      <PatientHeader patientUuid={c.patientUuid} patient={c.patient} isLoading={c.patientLoading} visit={c.visit}>
        <Allergies allergies={c.allergies} />
      </PatientHeader>
      <Section
        title={t('resultsLatestFirst', 'Critical and latest first')}
        meta={
          results.data
            ? results.total !== undefined
              ? t('showingNofM', 'Showing {{n}} of {{total}}', { n: shown, total: results.total })
              : t('showingN', 'Showing {{n}}', { n: shown })
            : undefined
        }
      >
        {body}
      </Section>
      {pendingBlock}
      {filesBlock}
      <LabTrendSheet patientUuid={c.patientUuid} test={trendOf} onClose={() => setTrendOf(null)} />
      <p className={kitStyles.small}>{t('resultsSourceShort', 'Flags and normal and critical ranges come from the lab system. Tap a test to see its history.')}</p>
      {add ? (
        <>
          <AddResultMenu
            open={mode === 'menu'}
            onClose={() => setMode(null)}
            onChoose={(m) => setMode(m)}
          />
          <TypeResultPicker
            open={mode === 'type'}
            onClose={() => setMode(null)}
            pending={pending ?? { data: [], error: undefined, isLoading: false, savedAt: undefined, retry: () => undefined }}
            labTests={add.labTests}
            canEnterOrdered={add.canEnterOrdered}
            onPickOrder={(r) => {
              setMode(null);
              setEntering(r);
            }}
            onPickTest={(x) => {
              setMode(null);
              setEntering(standaloneRequest(x, c.patientUuid, name));
            }}
          />
          <UploadResultSheet
            mode={mode === 'photo' || mode === 'pdf' ? mode : null}
            onClose={() => setMode(null)}
            online={add.online}
            rules={add.rules}
            onUpload={add.onUpload}
          />
          <ResultsSheet
            request={entering}
            onClose={() => setEntering(null)}
            online={add.online}
            useDefinition={add.useDefinition}
            saveNote={
              entering && !entering.uuid
                ? add.typedBlocked ?? t('typedResultNote', 'Saved as a final result in the chart, under your name. Leave a field empty if it was not done.')
                : undefined
            }
            onSave={(req, def, values) => (req.uuid ? add.onSaveOrdered(req, def, values) : add.onSaveTyped(req, def, values))}
            onMarkDone={add.onMarkDone}
          />
        </>
      ) : null}
    </AppShell>
  );
}

export function ResultsScreen({ patientUuid }: { patientUuid: string }) {
  const { t } = useTranslation();
  const config = useConfig<AgenticConfig>();
  const session = useSession();
  const [params] = useSearchParams();
  const online = useOnline();
  const show = useShowButton();
  const revalidate = useRevalidatePatient();
  const { patient, isLoading } = usePatient(patientUuid);
  const visit = useActiveVisit(patientUuid);
  const results = usePatientLabResults(patientUuid, config.results?.pageSize ?? 100);
  const resultGroups = useResultGroups(config.results?.groupsSetUuid || undefined, config.results?.groups ?? [], t('resultsOther', 'Other'));
  const membership = useResultMembership(resultGroups, (results.data ?? []).map((r) => r.conceptUuid ?? ''));
  const pending = usePendingLabOrders(patientUuid, config.orders?.testOrderTypeUuid);
  const prefix = config.results?.uploadCaptionPrefix || 'Lab result';
  const attachments = useAttachments(patientUuid);
  const files = {
    ...attachments,
    data: attachments.data?.filter((a) => a.caption.toLowerCase().startsWith(prefix.toLowerCase())),
  };
  const rules = useAttachmentRules();
  const p = patient as { deceasedBoolean?: boolean; deceasedDateTime?: string } | undefined;
  const providerUuid = session?.currentProvider?.uuid;
  const canAdd = show('result.add');
  const labTests = useLabOrderables(canAdd ? config.orders?.labOrderablesConceptSetUuid : undefined);
  const refresh = async () => {
    try {
      await revalidate(patientUuid); // BUG-0001: results, pending orders and files reload
    } catch {
      // saved; the lists load again on the next visit
    }
  };
  return (
    <ResultsView
      patientUuid={patientUuid}
      patient={patient as BannerPatient | undefined}
      patientLoading={isLoading}
      visit={visit.data}
      allergies={useAllergies(patientUuid)}
      results={results}
      criticalCodes={config.criticalInterpretationCodes}
      trendCount={config.results?.trendCount ?? 6}
      criticalWindowHours={config.lab?.criticalWindowHours ?? 72}
      initialFilter={params.get('flagged') === '1' ? 'flagged' : 'all'}
      chartBasePath={config.chartBasePath}
      dashboard={config.chartDashboards?.results ?? 'results'}
      resultGroups={resultGroups}
      membership={membership.data}
      pending={pending}
      files={files}
      filePrefix={prefix}
      add={
        canAdd && !(p?.deceasedBoolean || p?.deceasedDateTime)
          ? {
              online,
              canEnterOrdered: show('lab.enterResults'),
              labTests,
              useDefinition: useLabTestDefinition,
              rules,
              onSaveOrdered: async (r, def, values) => {
                try {
                  await saveLabResults(r, def, values);
                } finally {
                  await refresh(); // results may be saved even when the status call failed
                }
                showToast(t('labResultsSaved', 'Results saved.'));
              },
              onMarkDone: async (r) => {
                await setLabStatus(r.uuid, 'COMPLETED');
                await refresh();
                showToast(t('labMarkedDone', 'Marked done.'));
              },
              onSaveTyped: async (_r, def, values) => {
                await saveTypedResult(
                  buildStandaloneResultEncounter({
                    patientUuid,
                    encounterTypeUuid: config.results?.encounterTypeUuid ?? '',
                    visitUuid: visit.data?.uuid,
                    locationUuid: session?.sessionLocation?.uuid,
                    providerUuid,
                    encounterRoleUuid: config.orders?.encounterRoleUuid,
                    obs: buildLabResultsPayload(def, values).obs as Array<Record<string, unknown>>,
                  }),
                );
                await refresh();
                showToast(t('labResultsSaved', 'Results saved.'));
              },
              onUpload: async (file, what) => {
                await uploadAttachment({ patientUuid, file, caption: `${prefix}: ${what}`, visitUuid: visit.data?.uuid });
                await refresh();
                showToast(t('resultUploaded', 'Result added. It is under Result files.'));
              },
            }
          : undefined
      }
    />
  );
}
