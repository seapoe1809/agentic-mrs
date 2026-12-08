/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useMemo, useState } from 'react';
import dayjs from 'dayjs';
import { useTranslation } from '../utils/i18n';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useConfig } from '@openmrs/esm-framework';
import { usePatient, useSession } from '../utils/server-text';
import type { AgenticConfig } from '../config-schema';
import { Alert, AlertBadge, type AlertLevel } from '../components/alert.component';
import { alertLevelForFlag, FlagBadge, flagLevel, useFlagWord } from '../components/clinical-value.component';
import { LabTrendSheet, TrendFlagButton } from '../components/lab-trend.component';
import { ListCapNotice } from '../components/paging-notes.component';
import { type BannerPatient, displayName } from '../components/patient-banner-compact.component';
import { EmptyLine, SectionError } from '../components/section.component';
import { Button, kitStyles } from '../kit/primitives.component';
import { Sparkline } from '../kit/charts.component';
import { ChipFilter, Field, List, ListRow, Section, Segmented, SkeletonList } from '../kit/collections.component';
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
import { type PastOrderItem, type PrefillMode, discontinueOrder, dosingLine, prefillPath, tidyOrderText, usePastOrders } from '../resources/orders.resource';
import { type MedicineRow, useMedicineHistory } from '../resources/medicines-history.resource';
import { usePatientVisits } from '../resources/visits-history.resource';
import type { PagedResult } from '../resources/paging';
import { type AllergyItem, useActiveVisit, useAllergies } from '../resources/patient-summary.resource';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { httpStatus, serverMessage } from '../utils/errors';
import { useRevalidatePatient } from '../resources/revalidate';
import { formatClinicalDateTime, formatDisplayDate, formatValueUnit } from '../utils/format';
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
  localDay,
  reportDateProblem,
  reportDateTime,
  saveTypedResult,
  sectionResults,
  usePendingLabOrders,
  useResultGroups,
  useResultMembership,
} from '../resources/result-groups.resource';
import { type AddMode, AddResultMenu, ResultFiles, TypeResultPicker, UploadResultSheet, standaloneRequest } from './results-add.component';
// TASK-0034: episode filter on Results and Orders
import { type Episode, type EpisodeFilterKey, type EpisodeLink, filterByEpisode, useEpisodeLinks, useEpisodes } from '../resources/episodes.resource';
import { EpisodeFilter } from '../components/episode-filter.component';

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
  /** TASK-0034: episodes of care + explicit links; with at least one episode, an Episode filter is shown. */
  episodes?: Array<Episode>;
  episodeLinks?: Array<EpisodeLink>;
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
        // TASK-0036 #10: an active order is the good state (positive icon), not the dashed neutral "pending" one
        return { word: t('orderActive', 'Active'), level: 'success' };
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
  /** TASK-0036 #10: drug orders with their own dosing (medicine history), by order uuid. Readable rows. */
  meds?: Record<string, MedicineRow>;
  /** TASK-0036 #3/#7: open New order prefilled to renew / change the dose of an active medicine. Absent = no buttons. */
  onRenew?: (o: OrderItem) => void;
  onChangeDose?: (o: OrderItem) => void;
  /** TASK-0036 #18: orders that ended in the last `pastDays` days ("Past" segment) + Order again. */
  past?: PagedResult<Array<PastOrderItem>>;
  pastDays?: number;
  onOrderAgain?: (o: OrderItem) => void;
  /** Called when the Active / Past segment changes (the screen loads past orders only when needed). */
  onSegmentChange?: (s: OrdersSegment) => void;
}

export type OrdersSegment = 'active' | 'past';

/** TASK-0036 #18: the Past segment shows orders that ended in the last 30 days (plan item; a UI window, not a clinical rule). */
export const PAST_ORDER_DAYS = 30;

/** Dosing line, instructions on their own line, then who ordered it (TASK-0036 #10). */
export function OrderText({ line, instructions, meta }: { line?: string; instructions?: string; meta?: string }) {
  if (!line && !instructions && !meta) {
    return null;
  }
  return (
    <span className={styles.orderText}>
      {line ? <span className={styles.orderLine}>{line}</span> : null}
      {instructions ? <span className={styles.orderInstr}>{instructions}</span> : null}
      {meta ? <span className={styles.orderMeta}>{meta}</span> : null}
    </span>
  );
}

/** Line + instructions for one order row: the drug's own dosing when known, else the server's order text (tidied). */
export function orderRowText(o: OrderItem, med: MedicineRow | undefined, isOther: boolean, asNeededWord: string): { line?: string; instructions?: string } {
  if (isOther) {
    return {};
  }
  const line = med?.dosing && med.dosing.dose !== undefined ? dosingLine(med.dosing, asNeededWord) : tidyOrderText(o.detail);
  const instructions = med?.dosing?.instructions ?? o.instructions;
  // the server text already ends with the dosing instructions; do not say them twice
  return { line: line && instructions && !med?.dosing ? line.replace(` ${instructions}`, '').trim() : line, instructions };
}

export function OrdersView({
  orders,
  online = true,
  onNewOrder,
  onStop,
  stopBlocked,
  kinds = {},
  meds = {},
  onRenew,
  onChangeDose,
  past,
  pastDays = 30,
  onOrderAgain,
  onSegmentChange,
  ...c
}: OrdersViewProps) {
  const { t } = useTranslation();
  const status = useStatusWord();
  const name = c.patient ? displayName(c.patient) : '';
  const [segment, setSegment] = useState<OrdersSegment>('active');
  const [stopping, setStopping] = useState<OrderItem | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [stopError, setStopError] = useState<{ kind: 'failed' | 'forbidden'; detail?: string } | null>(null);
  // BUG-0001: orders stopped here stay visible (as "Stopped", no Stop button) until the list reloads without them,
  // so a second tap can never send a second DISCONTINUE.
  const [stoppedIds, setStoppedIds] = useState<Array<string>>([]);
  // TASK-0034: Episode filter (explicit link wins, else the order's date); "All" by default
  const [episodeKey, setEpisodeKey] = useState<EpisodeFilterKey>('all');
  const episodes = c.episodes ?? [];
  const byEpisode = <T extends OrderItem>(rows: Array<T>) =>
    episodes.length ? filterByEpisode(rows, episodeKey, episodes, c.episodeLinks ?? [], (o) => ({ encounterUuid: o.encounterUuid, datetime: o.activated })) : rows;
  const shownOrders = byEpisode(orders.data ?? []);
  const asNeeded = t('asNeededShort', 'as needed');
  const isOther = (o: OrderItem) => Boolean(kinds.otherConceptUuid && o.conceptUuid === kinds.otherConceptUuid);
  // TASK-0030: Labs, Meds, Other (by order type from config), newest first inside each; empty groups are not shown
  const kindLabel: Record<OrderKind, string> = { labs: t('ordersLabs', 'Labs'), meds: t('ordersMeds', 'Meds'), other: t('otherOrders', 'Other') };
  const groupRows = <T extends OrderItem>(rows: Array<T>, by: (o: T) => string) => {
    const groups = new Map<OrderKind, Array<T>>();
    for (const k of ['labs', 'meds', 'other'] as Array<OrderKind>) {
      const list = rows.filter((o) => orderKind(o, kinds) === k).sort((a, b) => by(b).localeCompare(by(a)));
      if (list.length) {
        groups.set(k, list);
      }
    }
    return groups;
  };
  const groups = groupRows(shownOrders, (o) => o.activated ?? '');
  const showSegments = Boolean(past);
  const changeSegment = (s: OrdersSegment) => {
    setSegment(s);
    onSegmentChange?.(s);
  };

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

  const titleOf = (o: OrderItem) => (isOther(o) && o.instructions ? o.instructions : (meds[o.uuid]?.name ?? o.name));
  const textOf = (o: OrderItem) => {
    const { line, instructions } = orderRowText(o, meds[o.uuid], isOther(o), asNeeded);
    return { line, instructions, meta: o.orderer ? t('orderedByName', 'Ordered by {{name}}', { name: o.orderer, interpolation: { escapeValue: false } }) : undefined };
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
        <EpisodeFilter episodes={episodes} value={episodeKey} onChange={setEpisodeKey} />
        {!shownOrders.length ? <EmptyLine>{t('noOrdersInEpisode', 'No active orders in this episode.')}</EmptyLine> : null}
        {[...groups.entries()].map(([kind, rows]) => (
          <Section key={kind} title={kindLabel[kind]} meta={String(rows.length)}>
            <List>
              {rows.map((o) => {
                const stoppedHere = stoppedIds.includes(o.uuid);
                const s = stoppedHere ? { level: 'neutral' as const, word: t('orderStoppedWord', 'Stopped') } : status(o);
                const text = textOf(o);
                const med = kind === 'meds' && !stoppedHere;
                return (
                  <ListRow
                    key={o.uuid}
                    title={titleOf(o)}
                    subtitle={<OrderText {...text} />}
                    end={o.activated ? dayjs(o.activated).format('D MMM') : undefined}
                    endSub={o.expires ? t('untilDate', 'until {{date}}', { date: dayjs(o.expires).format('D MMM') }) : undefined}
                    extra={
                      <>
                        <AlertBadge level={s.level}>{s.word}</AlertBadge>
                        {o.urgency && o.urgency !== 'ROUTINE' ? <AlertBadge level="warning">{o.urgency === 'STAT' ? t('stat', 'STAT') : o.urgency}</AlertBadge> : null}
                        {med && onRenew ? (
                          <Button variant="ghost" size="sm" onClick={() => onRenew(o)} aria-label={t('renewNamed', 'Renew {{name}}', { name: titleOf(o), interpolation: { escapeValue: false } })}>
                            {t('renew', 'Renew')}
                          </Button>
                        ) : null}
                        {med && onChangeDose ? (
                          <Button variant="ghost" size="sm" onClick={() => onChangeDose(o)} aria-label={t('changeDoseNamed', 'Change dose of {{name}}', { name: titleOf(o), interpolation: { escapeValue: false } })}>
                            {t('changeDose', 'Change dose')}
                          </Button>
                        ) : null}
                        {onStop && !stoppedHere ? (
                          <Button variant="ghost" size="sm" onClick={() => setStopping(o)} aria-label={t('stopOrderNamed', 'Stop {{name}}', { name: o.name })}>
                            {t('stop', 'Stop')}
                          </Button>
                        ) : null}
                      </>
                    }
                    ariaLabel={[titleOf(o), text.line, text.instructions, s.word, o.activated ? t('startedOn', 'started {{date}}', { date: dayjs(o.activated).format('D MMM YYYY') }) : '']
                      .filter(Boolean)
                      .join(', ')}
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

  // TASK-0036 #18: orders that ended in the last N days, with Order again
  let pastBody: React.ReactNode = null;
  if (past && segment === 'past') {
    const rows = byEpisode(past.data ?? []);
    const pastGroups = groupRows(rows, (o) => o.ended);
    pastBody = past.error ? (
      httpStatus(past.error) === 403 ? (
        <Alert level="warning" title={t('noOrdersAccess', "You don't have access to orders. Ask your clinic admin if you need it.")} />
      ) : (
        <SectionError message={t('pastOrdersFailed', "Past orders didn't load. Try again.")} onRetry={past.retry} />
      )
    ) : !past.data ? (
      <SkeletonList rows={4} label={t('loadingPastOrders', 'Loading past orders')} />
    ) : (
      <>
        <EpisodeFilter episodes={episodes} value={episodeKey} onChange={setEpisodeKey} />
        {!rows.length ? <EmptyLine>{t('noPastOrders', 'No orders ended in the last {{days}} days.', { days: pastDays })}</EmptyLine> : null}
        {[...pastGroups.entries()].map(([kind, list]) => (
          <Section key={kind} title={kindLabel[kind]} meta={String(list.length)}>
            <List>
              {list.map((o) => {
                const text = textOf(o);
                const word = o.replaced
                  ? t('orderReplacedOn', 'Replaced {{date}}', { date: dayjs(o.ended).format('D MMM') })
                  : o.stopped
                    ? t('orderStoppedOn', 'Stopped {{date}}', { date: dayjs(o.ended).format('D MMM') })
                    : t('orderEndedOn', 'Ended {{date}}', { date: dayjs(o.ended).format('D MMM') });
                return (
                  <ListRow
                    key={o.uuid}
                    title={titleOf(o)}
                    subtitle={<OrderText {...text} />}
                    end={o.activated ? dayjs(o.activated).format('D MMM') : undefined}
                    endSub={word}
                    extra={
                      onOrderAgain ? (
                        <Button variant="ghost" size="sm" onClick={() => onOrderAgain(o)} aria-label={t('orderAgainNamed', 'Order {{name}} again', { name: titleOf(o), interpolation: { escapeValue: false } })}>
                          {t('orderAgain', 'Order again')}
                        </Button>
                      ) : undefined
                    }
                    ariaLabel={[titleOf(o), text.line, text.instructions, word].filter(Boolean).join(', ')}
                  />
                );
              })}
            </List>
          </Section>
        ))}
        <ListCapNotice page={past.page} onRetry={past.retry} what={t('ordersWord', 'orders')} />
      </>
    );
  }
  const stopReason = !online ? t('offlineStop', 'Offline. Connect to stop an order.') : stopBlocked;
  return (
    <AppShell
      title={segment === 'past' ? t('pastOrders', 'Past orders') : t('activeOrders', 'Active orders')}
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
      {showSegments ? (
        <div className={styles.segment}>
          <Segmented<OrdersSegment>
            label={t('ordersShow', 'Show orders')}
            value={segment}
            onChange={changeSegment}
            options={[
              { key: 'active', label: t('ordersActiveSeg', 'Active') },
              { key: 'past', label: t('ordersPastSeg', 'Past ({{days}} days)', { days: pastDays }) },
            ]}
          />
        </div>
      ) : null}
      {segment === 'past' ? pastBody : body}
      {onNewOrder && !onChangeDose ? <p className={kitStyles.small}>{t('ordersPhoneScopeShort', 'To change a dose, stop the order and place a new one.')}</p> : null}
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
              <b>{titleOf(stopping)}</b>
              {textOf(stopping).line ? <span className={kitStyles.small}> · {textOf(stopping).line}</span> : null}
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
  const episodes = useEpisodes(patientUuid, config.patientChart ?? {});
  const episodeLinks = useEpisodeLinks(patientUuid, config.patientChart ?? {});
  // TASK-0036: drug orders with their dosing (readable rows; same request as the Medicines screen), past orders on demand
  const medHistory = useMedicineHistory(patientUuid, config.orders?.careSettingUuid ?? '', config.orders?.drugOrderTypeUuid ?? '', config.paging?.listMaxPages);
  const meds = useMemo(() => Object.fromEntries((medHistory.data ?? []).map((m) => [m.uuid, m])), [medHistory.data]);
  const [showPast, setShowPast] = useState(false);
  const pastDays = PAST_ORDER_DAYS;
  const past = usePastOrders(patientUuid, config.orders?.careSettingUuid, pastDays, showPast, config.paging?.listMaxPages);
  const canOrder = showButton('order.new');
  const open = (mode: PrefillMode) => (o: OrderItem) => navigate(prefillPath(patientUuid, mode, o.uuid));
  return (
    <OrdersView
      meds={meds}
      past={past}
      pastDays={pastDays}
      onSegmentChange={(seg) => setShowPast(seg === 'past')}
      onRenew={canOrder ? open('renew') : undefined}
      onChangeDose={canOrder ? open('change') : undefined}
      onOrderAgain={canOrder ? open('again') : undefined}
      episodes={episodes.data}
      episodeLinks={episodeLinks.data}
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

type ResultFilter = 'all' | 'new' | 'flagged';

/**
 * TASK-0036 #6: start of the "New" window = the start of the previous visit (the one before the active visit; with no
 * active visit, the latest visit). No earlier visit: the last 24 hours. DEFERRED 2026-12-07 (TASK-0036).
 */
export function newResultsSince(visits: Array<{ start: string; stop?: string }> | undefined, now = new Date()): { since: string; byVisit: boolean } {
  const sorted = [...(visits ?? [])].sort((a, b) => b.start.localeCompare(a.start));
  const active = sorted.find((v) => !v.stop);
  const previous = active ? sorted.find((v) => v !== active && v.start <= active.start) : sorted[0];
  return previous ? { since: previous.start, byVisit: true } : { since: new Date(now.getTime() - 24 * 3_600_000).toISOString(), byVisit: false };
}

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
  /** Start on "Flagged" (assistant review_labs, ?flagged=1) or "New" (assistant chip, ?new=1; TASK-0036 #19). */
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
  /** TASK-0036 #6: start of the "New" window (ISO) and whether it is the previous visit's start (else the last 24 h). */
  newSince?: { since: string; byVisit: boolean };
}

export interface AddResultActions {
  online: boolean;
  /** Enter the result of a pending order (lab.enterResults). */
  canEnterOrdered: boolean;
  labTests: TrackedResult<Array<LabTest>>;
  useDefinition: React.ComponentProps<typeof ResultsSheet>['useDefinition'];
  onSaveOrdered: (req: LabRequest, def: LabTestDefinition, values: LabValues) => Promise<void>;
  /** TASK-0034: `reportDate` (YYYY-MM-DD) = the date on the outside report (today or earlier). */
  onSaveTyped: (req: LabRequest, def: LabTestDefinition, values: LabValues, reportDate?: string) => Promise<void>;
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
            <span className={secStyles.groupCount}>
              {section.tests.length === 1 ? t('oneTest', '1 test') : t('nTests', '{{count}} tests', { count: section.tests.length })}
            </span>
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
  newSince,
  ...c
}: ResultsViewProps) {
  const { t } = useTranslation();
  const [filter, setFilter] = useState<ResultFilter>(initialFilter);
  const [trendOf, setTrendOf] = useState<{ conceptUuid: string; name: string; include?: string } | null>(null);
  const [openIds, setOpenIds] = useState<Record<string, boolean>>({});
  const [mode, setMode] = useState<AddMode | null>(null);
  const [entering, setEntering] = useState<LabRequest | null>(null);
  // TASK-0034: report date of a typed outside result (today by default; reset each time the sheet opens)
  const [reportDate, setReportDate] = useState(() => localDay(now ?? new Date()));
  useEffect(() => {
    if (entering && !entering.uuid) {
      setReportDate(localDay(now ?? new Date()));
    }
  }, [entering, now]);
  const birthDate = (c.patient as { birthDate?: string } | undefined)?.birthDate;
  const typing = Boolean(entering && !entering.uuid);
  const dateProblem = typing ? reportDateProblem(reportDate, birthDate, now) : undefined;
  const backdated = typing && !dateProblem && Boolean(reportDateTime(reportDate, now));
  // TASK-0034: Episode filter (same rule as the notes); "All" by default
  const [episodeKey, setEpisodeKey] = useState<EpisodeFilterKey>('all');
  const episodes = c.episodes ?? [];
  const name = c.patient ? displayName(c.patient) : '';
  const shown = results.data?.length ?? 0;
  const groups = useMemo(
    () => groupLabResults(results.data ?? [], criticalCodes, trendCount, { windowHours: criticalWindowHours, now }),
    [results.data, criticalCodes, trendCount, criticalWindowHours, now],
  );
  const episodeGroups = useMemo(
    () =>
      episodeKey === 'all' || !episodes.length
        ? groups
        : groupLabResults(
            filterByEpisode(results.data ?? [], episodeKey, episodes, c.episodeLinks ?? [], (r) => ({ encounterUuid: r.encounterUuid, datetime: r.effective })),
            criticalCodes,
            trendCount,
            { windowHours: criticalWindowHours, now },
          ),
    [episodeKey, episodes, c.episodeLinks, groups, results.data, criticalCodes, trendCount, criticalWindowHours, now],
  );
  const flagged = episodeGroups.filter(isFlaggedGroup); // BUG-0005: includes tests with an earlier critical result
  // TASK-0036 #6: tests with a result on/after the window start, newest first, one flat list
  const fresh = useMemo(() => {
    if (!newSince) {
      return [];
    }
    const from = new Date(newSince.since).getTime();
    return episodeGroups.filter((g) => new Date(g.latest.effective).getTime() >= from).sort((a, b) => b.latest.effective.localeCompare(a.latest.effective));
  }, [episodeGroups, newSince]);
  const visible = filter === 'flagged' ? flagged : filter === 'new' ? fresh : episodeGroups;
  // critical tests are listed once, at the top (never behind a tap, never hidden by the episode filter); the groups
  // hold every other test
  const critical = useMemo(() => criticalTests(groups), [groups]);
  const sections = useMemo(() => {
    const criticalKeys = new Set(critical.map((g) => g.key));
    return sectionResults(visible.filter((g) => !criticalKeys.has(g.key)), resultGroups, membership, t('resultsOther', 'Other'));
  }, [visible, critical, resultGroups, membership, t]);
  // open by default: sections with a flagged test, and the one holding the newest result
  const newestId = [...sections].sort((a, b) => (b.newest ?? '').localeCompare(a.newest ?? ''))[0]?.id;
  const isOpen = (s: ResultSection) => openIds[s.id] ?? (s.flagged > 0 || s.id === newestId);
  // TASK-0036 #8: the trend always includes the value on the tapped row (an earlier critical one when that is the flag)
  const onTrend = (x: LabGroup) =>
    x.latest.conceptUuid &&
    setTrendOf({ conceptUuid: x.latest.conceptUuid, name: x.name, include: [x.latest.effective, x.earlierCriticalItem?.effective].filter(Boolean).sort()[0] });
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
            { key: 'all', label: t('allTests', 'All tests'), count: episodeGroups.length },
            ...(newSince ? [{ key: 'new' as ResultFilter, label: t('newResultsChip', 'New'), count: fresh.length }] : []),
            { key: 'flagged', label: t('flaggedOnly', 'Flagged only'), count: flagged.length },
          ]}
        />
        {filter === 'new' && newSince ? (
          <p className={kitStyles.small} style={{ margin: 0 }}>
            {newSince.byVisit
              ? t('newSinceVisit', 'Results since the previous visit ({{date}}), newest first.', { date: formatDisplayDate(newSince.since) })
              : t('newSince24h', 'Results from the last 24 hours, newest first.')}
          </p>
        ) : null}
        <EpisodeFilter episodes={episodes} value={episodeKey} onChange={setEpisodeKey} />
        {episodeKey !== 'all' && critical.length ? (
          <p className={kitStyles.small} style={{ margin: 0 }}>
            {t('criticalAllEpisodes', 'Critical results are always shown, whatever the episode.')}
          </p>
        ) : null}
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
        {filter === 'new' && !newSince ? (
          <SkeletonList rows={3} label={t('loadingNewResults', 'Finding new results')} />
        ) : filter === 'new' ? (
          (() => {
            const criticalKeys = new Set(critical.map((g) => g.key));
            const rows = fresh.filter((g) => !criticalKeys.has(g.key));
            return rows.length ? (
              <List label={t('newResultsChip', 'New')}>
                {rows.map((g) => (
                  <LabGroupRow key={g.key} g={g} criticalCodes={criticalCodes} onTrend={onTrend} />
                ))}
              </List>
            ) : !critical.length || !fresh.length ? (
              <EmptyLine>
                {newSince?.byVisit
                  ? t('noNewResultsVisit', 'No new results since the previous visit.')
                  : t('noNewResults24h', 'No new results in the last 24 hours.')}
              </EmptyLine>
            ) : null;
          })()
        ) : visible.length === 0 && !critical.length ? (
          <EmptyLine>
            {filter === 'flagged' ? t('noFlaggedTests', 'No flagged tests in the latest results.') : t('noResultsInEpisode', 'No results in this episode.')}
          </EmptyLine>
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
          // TASK-0036 #6: only when not every result is loaded (the chips already carry the counts)
          results.data && (results.hasMore || (results.total !== undefined && results.total > shown))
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
                ? add.typedBlocked ??
                  (backdated
                    ? t('typedResultNoteBackdated', 'Saved as a final result dated {{date}}, under your name. It is not added to today’s visit.', { date: formatDisplayDate(reportDate) })
                    : t('typedResultNote', 'Saved as a final result in the chart, under your name. Leave a field empty if it was not done.'))
                : undefined
            }
            before={
              typing ? (
                <Field
                  label={t('reportDate', 'Report date')}
                  type="date"
                  value={reportDate}
                  min={birthDate?.slice(0, 10)}
                  max={localDay(now ?? new Date())}
                  onChange={(e) => setReportDate(e.target.value)}
                  hint={t('reportDateHint', 'The date on the report. Leave today if it is from today.')}
                  error={
                    dateProblem === 'future'
                      ? t('reportDateFuture', 'The report date cannot be in the future.')
                      : dateProblem === 'beforeBirth'
                        ? t('reportDateBeforeBirth', 'The report date cannot be before the patient was born.')
                        : dateProblem
                          ? t('reportDateEmpty', 'Enter the report date.')
                          : undefined
                  }
                />
              ) : undefined
            }
            blocked={Boolean(dateProblem)}
            onSave={(req, def, values) => (req.uuid ? add.onSaveOrdered(req, def, values) : add.onSaveTyped(req, def, values, reportDate))}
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
  const episodes = useEpisodes(patientUuid, config.patientChart ?? {});
  const episodeLinks = useEpisodeLinks(patientUuid, config.patientChart ?? {});
  // TASK-0036 #6: the previous visit's start opens the "New" window (first page of visits, newest first)
  const visits = usePatientVisits(patientUuid, 5);
  const newSince = useMemo(() => (visits.data || visits.error ? newResultsSince(visits.data) : undefined), [visits.data, visits.error]);
  return (
    <ResultsView
      newSince={newSince}
      episodes={episodes.data}
      episodeLinks={episodeLinks.data}
      patientUuid={patientUuid}
      patient={patient as BannerPatient | undefined}
      patientLoading={isLoading}
      visit={visit.data}
      allergies={useAllergies(patientUuid)}
      results={results}
      criticalCodes={config.criticalInterpretationCodes}
      trendCount={config.results?.trendCount ?? 6}
      criticalWindowHours={config.lab?.criticalWindowHours ?? 72}
      initialFilter={params.get('flagged') === '1' ? 'flagged' : params.get('new') === '1' ? 'new' : 'all'}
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
              onSaveTyped: async (_r, def, values, reportDate) => {
                await saveTypedResult(
                  buildStandaloneResultEncounter({
                    encounterDatetime: reportDateTime(reportDate),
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
