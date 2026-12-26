/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useMemo, useState } from 'react';
import dayjs from 'dayjs';
import { RowWaitBadge } from '../components/row-wait.component';
import { useEnded } from '../resources/list-currency';
import { currentCount, useNone } from '../hooks/useNone';
import { useItemRun } from '../hooks/useItemRun';
import { LeaveButton } from '../components/leave-button.component';
import { useSaveSpot } from '../hooks/useSaveSpot';
import { NotConfirmed } from '../components/not-confirmed.component';
import { useTranslation } from '../utils/i18n';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useConfig } from '@openmrs/esm-framework';
import { usePatient, useSession } from '../utils/server-text';
import type { AgenticConfig } from '../config-schema';
import { Alert, AlertBadge, type AlertLevel } from '../components/alert.component';
import { AllergyChip } from '../components/allergy-state.component';
import { alertLevelForFlag, FlagBadge, flagLevel, useFlagWord } from '../components/clinical-value.component';
import { LabTrendSheet, TrendFlagButton } from '../components/lab-trend.component';
import { ListCapNotice } from '../components/paging-notes.component';
import { type BannerPatient, displayName } from '../components/patient-banner-compact.component';
import { NoneText, EmptyLine, SectionError, SectionNoAccess } from '../components/section.component';
import { Button, kitStyles } from '../kit/primitives.component';
import { Sparkline } from '../kit/charts.component';
import { ChipFilter, Field, List, ListRow, Section, Segmented, SkeletonList } from '../kit/collections.component';
import { Sheet, showToast } from '../kit/overlays.component';
import { OverflowMenuVertical } from '@carbon/react/icons';
import { MedicineActionsSheet } from '../patient-summary/medications-section.component';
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
import {
  type PastOrderItem,
  type PrefillMode,
  dosingLine,
  prefillPath,
  tidyOrderText,
  usePastOrders,
} from '../resources/orders.resource';
import { type MedicineRow, useMedicineHistory } from '../resources/medicines-history.resource';
import { usePatientVisits } from '../resources/visits-history.resource';
import type { PagedResult } from '../resources/paging';
import { type AllergyItem, useActiveVisit, useAllergies } from '../resources/patient-summary.resource';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { httpStatus, isPermissionDenied, serverMessage } from '../utils/errors';
import { type SaveError, toSaveError } from '../patient-summary/edit-common';
import { useKeyedClientUuids, useLookBeforeResend, useSaveOutcomeCopy } from '../hooks/useClientUuid';
import { saveOnceAndRenew } from '../utils/client-uuid';
import { ownedBy, verifyEncounter } from '../resources/verify.resource';
import { ALLERGIES_STAY, useRevalidatePatient } from '../resources/revalidate';
import { type RequestStopFeature, useRequestStopFeature, useStopOrder } from './use-stop-order';
import { RequestStopSheet } from './request-stop-sheet.component';
// TASK-0079: the feature shape lives with its hook; re-exported for the screens and tests that import OrdersView
export type { RequestStopFeature } from './use-stop-order';
import { type OrderCompleteFeature, OrderCompleteControl, useOrderCompleteFeature } from '../components/order-complete.component';
import { completeEligible } from '../resources/order-complete.resource';
import { formatClinicalDateTime, formatDisplayDate } from '../utils/format';
import { useOrderBlocker } from './order-blocker';
// kept for existing importers
export { useOrderBlocker } from './order-blocker';
// TASK-0038 #12: lab units as people read them (display only)
import { formatValueDisplayUnit, labShortName, spokenValueUnit } from '../utils/units';
import PatientHeader from '../screens/patient-header.component';
import styles from './chart.scss';
import { type AckTarget, type AcknowledgeSheetProps, AcknowledgeSheet, useAckWord } from '../components/critical-ack.component';
import { type AckMap, useCriticalAcks } from '../resources/results.resource';
import { inWindow } from '../resources/lab-flags';
import { ageAt, egfrCkdEpi2021, kdigoStage } from '../utils/egfr';
import { ForThePatientButton, PatientInstructionsSheet } from './patient-instructions.component';
import { useShowButton } from '../shell/buttons';
import { orderListKindAllowed, usePersonaPolicy } from '../shell/persona-policy';
import { attachmentUploadAllowed } from '../shell/button-privileges';
import type { SessionUserLike } from '../assistant/privileges';
import { type OrderAckFeature, OrderAckControl, OrderAckLines, useOrderAckFeature } from '../components/order-ack.component';
import { useCosignFeature } from '../components/cosign.component';
import { PatientPendingOrders } from '../screens/cosign-lists.component';
import { scopeForOrder } from '../resources/order-ack.resource';
import vs from '../screens/vitals.scss';
import secStyles from './vitals-sections.scss';
import { ResultsSheet } from '../screens/lab.component';
import { useAttachmentRules } from '../notes-ai/attachments.component';
import {
  type AttachmentItem,
  type AttachmentRules,
  uploadAttachment,
  findSavedAttachment,
  useAttachments,
} from '../resources/attachments.resource';
import {
  type LabRequest,
  type LabTestDefinition,
  type LabValues,
  buildLabResultsPayload,
  saveLabResults,
  LabStatusNotSaved,
  setLabStatus,
  useLabTestDefinition,
} from '../resources/lab-worklist.resource';
import { type LabTest, useVisibleLabOrderables } from '../resources/orders.resource';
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
import {
  type AddMode,
  AddResultMenu,
  ResultFiles,
  TypeResultPicker,
  UploadResultSheet,
  standaloneRequest,
} from './results-add.component';
// TASK-0034: episode filter on Results and Orders
import {
  type Episode,
  type EpisodeFilterKey,
  type EpisodeLink,
  filterByEpisode,
  useEpisodeLinks,
  useEpisodes,
} from '../resources/episodes.resource';
import { EpisodeFilter } from '../components/episode-filter.component';

// Orders and Results (W-13, docs/design/screens/orders-results.md). Allergies stay visible at the top (safety first).
// TASK-0020: Orders can be placed ("New order") and stopped (confirm sheet); Results are grouped by test with a trend.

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
  /**
   * TASK-0067: may this user act on an order of this group (persona order_policy.order_types)? false = no Stop, Renew,
   * Change dose or Order again on that row (pharmacist: drug orders only). Absent = every group.
   */
  canActOn?: (kind: OrderKind) => boolean;
  /** Called when the Active / Past segment changes (the screen loads past orders only when needed). */
  onSegmentChange?: (s: OrdersSegment) => void;
  /** TASK-0041 #12: widen the Past window (30 days -> 90 days -> 1 year -> all). Absent = no "Show older". */
  onShowOlder?: () => void;
  /** TASK-0066: Acknowledge order on active rows the user's scope covers (absent = feature off). */
  ack?: OrderAckFeature;
  /** TASK-0070: this patient's orders waiting for cosign (above the active orders; absent = feature off). */
  pending?: React.ReactNode;
  /**
   * TASK-0073: may this user Mark done this active row (switch `order.complete` + its privileges + the persona's order
   * types + completeEligible: never a drug order)? Absent = no Mark done. "Done by …" shows for everyone either way.
   */
  canComplete?: (o: OrderItem, kind: OrderKind) => boolean;
  /** BUG-0330: the episodes 1.7.1 Mark done endpoint (absent / off = no Mark done and no Done-by line). */
  complete?: OrderCompleteFeature;
  /**
   * TASK-0079: Request stop (a cosign persona: the nurse) on active rows this user may act on, and the quiet "Stop
   * requested · waiting for {name}" line while one is pending. Ignored when `onStop` is set (nobody sees both).
   */
  requestStop?: RequestStopFeature;
}

/**
 * BUG-0330: the order whose /completion probes the Mark done endpoint: the first non-drug row that reads COMPLETED
 * (it needs its Done-by line anyway), else the first row that could offer Mark done. None = nothing to ask.
 */
export function completeProbeOrder(
  orders: ReadonlyArray<OrderItem> | undefined,
  kinds: OrderKindConfig,
  canComplete?: (o: OrderItem, kind: OrderKind) => boolean,
): string | undefined {
  const rows = (orders ?? []).filter((o) => orderKind(o, kinds) !== 'meds');
  return (rows.find((o) => o.fulfillerStatus === 'COMPLETED') ?? rows.find((o) => canComplete?.(o, orderKind(o, kinds))))?.uuid;
}

export type OrdersSegment = 'active' | 'past';

/** TASK-0036 #18: the Past segment shows orders that ended in the last 30 days (plan item; a UI window, not a clinical rule). */
export const PAST_ORDER_DAYS = 30;
/** TASK-0041 #12: "Show older" steps (days; Infinity = all). Desktop O3 Orders lists everything with a date filter. */
export const PAST_ORDER_WINDOWS = [30, 90, 365, Infinity];
export function nextPastWindow(days: number): number | undefined {
  return PAST_ORDER_WINDOWS.find((d) => d > days);
}
/** "November 2026" sections, newest first; rows keep their order inside a month. */
export function groupByMonth<T>(rows: Array<T>, at: (o: T) => string): Array<[string, Array<T>]> {
  const out = new Map<string, Array<T>>();
  for (const o of rows) {
    const key = dayjs(at(o)).format('YYYY-MM');
    out.set(key, [...(out.get(key) ?? []), o]);
  }
  return [...out.entries()].sort((a, b) => b[0].localeCompare(a[0]));
}
/** Past-orders search shows when the list is longer than this. */
export const PAST_SEARCH_FROM = 20;

/**
 * Dosing line, instructions on their own line, then who ordered it (TASK-0036 #10). TASK-0038 #8: `status` = badges
 * (Active, STAT…) at the start of the meta line, so the action row holds only actions.
 */
export function OrderText({
  line,
  instructions,
  meta,
  status,
}: {
  line?: string;
  instructions?: string;
  meta?: string;
  status?: React.ReactNode;
}) {
  if (!line && !instructions && !meta && !status) {
    return null;
  }
  return (
    <span className={styles.orderText}>
      {line ? <span className={styles.orderLine}>{line}</span> : null}
      {instructions ? <span className={styles.orderInstr}>{instructions}</span> : null}
      {meta || status ? (
        <span className={styles.orderMeta}>
          {status ? <span className={styles.orderStatus}>{status}</span> : null}
          {/* BUG-0053: its own element, so "Ordered by …" is one text (not glued to the status badge's text) */}
          {meta ? <span className={styles.orderBy}>{meta}</span> : null}
        </span>
      ) : null}
    </span>
  );
}

/** Line + instructions for one order row: the drug's own dosing when known, else the server's order text (tidied). */
export function orderRowText(
  o: OrderItem,
  med: MedicineRow | undefined,
  isOther: boolean,
  asNeededWord: string,
): { line?: string; instructions?: string } {
  if (isOther) {
    return {};
  }
  const line =
    med?.dosing && med.dosing.dose !== undefined ? dosingLine(med.dosing, asNeededWord) : tidyOrderText(o.detail);
  const instructions = med?.dosing?.instructions ?? o.instructions;
  // the server text already ends with the dosing instructions; do not say them twice
  return {
    line: line && instructions && !med?.dosing ? line.replace(` ${instructions}`, '').trim() : line,
    instructions,
  };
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
  onShowOlder,
  ack,
  pending,
  canActOn = () => true,
  canComplete,
  complete,
  requestStop: requestStopProp,
  ...c
}: OrdersViewProps) {
  const { t } = useTranslation();
  const status = useStatusWord();
  const name = c.patient ? displayName(c.patient) : '';
  const [segment, setSegment] = useState<OrdersSegment>('active');
  const [pastQuery, setPastQuery] = useState('');
  const [stopping, setStopping] = useState<OrderItem | null>(null);
  // TASK-0038 #8: one medicine's Change dose / Stop in the shared ⋮ sheet (Renew stays on the row)
  const [acting, setActing] = useState<OrderItem | null>(null);
  // TASK-0038 #15: plain take-home instructions (read-only sheet)
  const [patientCopy, setPatientCopy] = useState(false);
  const hasMeds = (orders.data ?? []).some((o) => orderKind(o, kinds) === 'meds');
  const [reason, setReason] = useState('');
  const { saving: busy, run: runStop } = useItemRun(stopping?.uuid);
  const [stopError, setStopError] = useState<SaveError | null>(null);
  // BUG-0001: orders stopped here stay visible (as "Stopped", no Stop button) until the list reloads without them,
  // so a second tap can never send a second DISCONTINUE.
  const [stoppedIds, setStoppedIds] = useState<Array<string>>([]);
  const ended = useEnded(orders.readAt); // BUG-0478
  // TASK-0079: Request stop (never next to a direct Stop); requests sent from here show as waiting at once (no second
  // request while the server list reloads)
  const requestStop = onStop ? undefined : requestStopProp;
  const [asking, setAsking] = useState<OrderItem | null>(null);
  const [requested, setRequested] = useState<Record<string, string | undefined>>({});
  // TASK-0034: Episode filter (explicit link wins, else the order's date); "All" by default
  const [episodeKey, setEpisodeKey] = useState<EpisodeFilterKey>('all');
  const episodes = c.episodes ?? [];
  const byEpisode = <T extends OrderItem>(rows: Array<T>) =>
    episodes.length
      ? filterByEpisode(rows, episodeKey, episodes, c.episodeLinks ?? [], (o) => ({
          encounterUuid: o.encounterUuid,
          datetime: o.activated,
        }))
      : rows;
  const shownOrders = byEpisode(orders.data ?? []);
  const asNeeded = t('asNeededShort', 'as needed');
  const isOther = (o: OrderItem) => Boolean(kinds.otherConceptUuid && o.conceptUuid === kinds.otherConceptUuid);
  // TASK-0030: Labs, Meds, Other (by order type from config), newest first inside each; empty groups are not shown
  const kindLabel: Record<OrderKind, string> = {
    labs: t('ordersLabs', 'Labs'),
    meds: t('ordersMeds', 'Meds'),
    other: t('otherOrdersGroup', 'Other orders'),
  };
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
    if (!stopping || !onStop || busy || ended(stopping.uuid) || stoppedIds.includes(stopping.uuid)) {
      return;
    }
    const order = stopping;
    await runStop(async (stillOpen) => {
      setStopError(null);
      try {
        await onStop(order, reason);
        setStoppedIds((ids) => [...ids, order.uuid]);
        if (stillOpen()) {
          closeStop();
        }
      } catch (e) {
        if (stillOpen()) {
          setStopError(toSaveError(e));
        }
      }
    });
  };

  // TASK-0039 #14: an "Other" order is named by its own words, never "Other" (no words: the server's order text)
  const titleOf = (o: OrderItem) =>
    isOther(o)
      ? o.instructions || tidyOrderText(o.detail) || t('otherOrderNoWords', 'Order without a description')
      : (meds[o.uuid]?.name ?? o.name);
  const textOf = (o: OrderItem) => {
    const { line, instructions } = orderRowText(o, meds[o.uuid], isOther(o), asNeeded);
    return {
      line,
      instructions,
      meta: o.orderer
        ? t('orderedByName', 'Ordered by {{name}}', { name: o.orderer, interpolation: { escapeValue: false } })
        : undefined,
    };
  };

  let body: React.ReactNode;
  if (orders.error) {
    body =
      httpStatus(orders.error) === 403 ? (
        <Alert
          level="warning"
          title={t('noOrdersAccess', "You don't have access to orders. Ask your clinic admin if you need it.")}
        />
      ) : (
        <SectionError message={t('ordersFailed', "Orders didn't load. Try again.")} onRetry={orders.retry} error={orders.error} />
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
        {!shownOrders.length ? (
          <EmptyLine>{t('noOrdersInEpisode', 'No active orders in this episode.')}</EmptyLine>
        ) : null}
        {[...groups.entries()].map(([kind, rows]) => (
          <Section key={kind} title={kindLabel[kind]} meta={String(rows.length)}>
            <List>
              {rows.map((o) => {
                const stoppedHere = stoppedIds.includes(o.uuid) || Boolean(ended(o.uuid));
                const s = stoppedHere
                  ? { level: 'neutral' as const, word: t('orderStoppedWord', 'Stopped') }
                  : status(o);
                const text = textOf(o);
                const med = kind === 'meds' && !stoppedHere;
                // TASK-0067: a group this persona may not order (pharmacist: Labs, Other) is read only on this screen
                const mayAct = canActOn(kind);
                const named = { name: titleOf(o), interpolation: { escapeValue: false } };
                // BUG-0260: Stop sits on the row for every order this persona may act on (pharmacist: drug rows only,
                // doctor: all), so the ⋮ sheet on a drug row holds only Change dose (2 taps to stop, not 3)
                const stopHere = mayAct && Boolean(onStop) && !stoppedHere;
                // TASK-0079: a stop already asked for (server list, or sent from here) = the quiet line, no second request
                const stopAsked = requestStop && !stoppedHere ? (requestStop.pending[o.uuid] ?? (o.uuid in requested ? { cosignerName: requested[o.uuid] } : undefined)) : undefined;
                // done (a test or a task; a medicine stays in use after it was dispensed): nothing to acknowledge or to ask to stop
                const doneOrder = kind !== 'meds' && o.fulfillerStatus === 'COMPLETED';
                const requestHere = Boolean(requestStop) && mayAct && !stoppedHere && !stopAsked && !doneOrder;
                const menu = mayAct && med && onChangeDose;
                const actions = (
                  <>
                    {mayAct && med && onRenew ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => onRenew(o)}
                        aria-label={t('renewNamed', 'Renew {{name}}', named)}
                      >
                        {t('renew', 'Renew')}
                      </Button>
                    ) : null}
                    {stopHere ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setStopping(o)}
                        aria-label={t('stopOrderNamed', 'Stop {{name}}', named)}
                      >
                        {t('stop', 'Stop')}
                      </Button>
                    ) : null}
                    {requestHere ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setAsking(o)}
                        aria-haspopup="dialog"
                        aria-label={t('requestStopNamed', 'Request stop for {{name}}', named)}
                      >
                        {t('requestStop', 'Request stop')}
                      </Button>
                    ) : null}
                    {menu ? (
                      <Button
                        variant="ghost"
                        iconOnly
                        onClick={() => setActing(o)}
                        aria-haspopup="dialog"
                        aria-label={t('medicineActionsNamed', 'Actions for {{name}}', named)}
                      >
                        <OverflowMenuVertical size={20} aria-hidden="true" />
                      </Button>
                    ) : null}
                  </>
                );
                // TASK-0066: Acknowledge (1 tap, Undo in the toast) + "Acknowledged by …" on rows the user's scope covers
                const ackScope = ack?.on && !stoppedHere && !doneOrder ? scopeForOrder(o.orderTypeUuid, ack.keys, ack.types) : undefined;
                const ackControl =
                  ack && ackScope ? (
                    <OrderAckControl feature={ack} orderUuid={o.uuid} name={titleOf(o)} scope={ackScope} online={online} mode="lines" />
                  ) : null;
                // TASK-0080: every other active row (doctor, mid-level, a row outside the user's scope, a row stopped
                // here) shows the same lines read only, under "Ordered by …": no button, no Undo, never both on one row.
                // In the subtitle, not the actions area, so a row nobody acknowledged keeps its height (renders nothing)
                const ackLines =
                  ack && !ackScope && (ack.read ?? ack.on) ? <OrderAckLines feature={ack} orderUuid={o.uuid} /> : null;
                // TASK-0073 + BUG-0330: Mark done (1 tap, Undo in the toast) + "Done by {name} · {time}" from the
                // server's event once it is done (episodes 1.7.1; nothing at all while the endpoint is missing)
                const completeOn = Boolean(complete?.on) && kind !== 'meds';
                const markHere = completeOn && !stoppedHere && Boolean(canComplete?.(o, kind));
                const doneRow = completeOn && o.fulfillerStatus === 'COMPLETED';
                const completeControl =
                  complete && (markHere || doneRow) ? (
                    <OrderCompleteControl
                      feature={complete}
                      orderUuid={o.uuid}
                      name={titleOf(o)}
                      fulfillerStatus={o.fulfillerStatus}
                      canMark={markHere}
                      online={online}
                    />
                  ) : null;
                const hasActions = Boolean((mayAct && med && (onRenew || menu)) || stopHere || requestHere || ackControl || completeControl);
                const stopAskedLine = stopAsked ? (
                  <span className={kitStyles.small} style={{ display: 'block', overflowWrap: 'anywhere' }} data-testid="stop-requested">
                    {stopAsked.cosignerName
                      ? t('stopRequestedWaitingFor', 'Stop requested · waiting for {{name}}', { name: stopAsked.cosignerName, interpolation: { escapeValue: false } })
                      : t('stopRequestedWaiting', 'Stop requested · waiting for cosign')}
                  </span>
                ) : null;
                return (
                  <ListRow
                    key={o.uuid}
                    title={titleOf(o)}
                    subtitle={
                      <>
                        <OrderText
                          {...text}
                          status={
                            <>
                              <AlertBadge level={s.level}>{s.word}</AlertBadge>
                              {o.urgency && o.urgency !== 'ROUTINE' ? (
                                <AlertBadge level="warning">
                                  {o.urgency === 'STAT' ? t('stat', 'STAT') : o.urgency}
                                </AlertBadge>
                              ) : null}
                            </>
                          }
                        />
                        {ackLines}
                        {stopAskedLine}
                      </>
                    }
                    end={o.activated ? dayjs(o.activated).format('D MMM') : undefined}
                    endSub={
                      o.expires
                        ? t('untilDate', 'until {{date}}', { date: dayjs(o.expires).format('D MMM') })
                        : undefined
                    }
                    extra={
                      hasActions ? (
                        <>
                          {actions}
                          {completeControl}
                          {ackControl}
                        </>
                      ) : undefined
                    }
                    ariaLabel={[
                      titleOf(o),
                      text.line,
                      text.instructions,
                      s.word,
                      o.activated
                        ? t('startedOn', 'started {{date}}', { date: dayjs(o.activated).format('D MMM YYYY') })
                        : '',
                      stopAsked
                        ? stopAsked.cosignerName
                          ? t('stopRequestedWaitingFor', 'Stop requested · waiting for {{name}}', { name: stopAsked.cosignerName, interpolation: { escapeValue: false } })
                          : t('stopRequestedWaiting', 'Stop requested · waiting for cosign')
                        : '',
                    ]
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

  // TASK-0036 #18 + TASK-0041 #12: past orders by month (newest first), "Show older" widens the window, search by name
  let pastBody: React.ReactNode = null;
  if (past && segment === 'past') {
    const all = byEpisode(past.data ?? []);
    const q = pastQuery.trim().toLowerCase();
    const rows = q ? all.filter((o) => titleOf(o).toLowerCase().includes(q)) : all;
    const months = groupByMonth(rows, (o) => o.ended);
    const older = nextPastWindow(pastDays);
    const thisYear = dayjs().year();
    const day = (d: string) => dayjs(d).format(dayjs(d).year() === thisYear ? 'D MMM' : 'D MMM YYYY');
    const windowWords = Number.isFinite(pastDays)
      ? t('pastWindowDays', 'Ended in the last {{days}} days', { days: pastDays })
      : t('pastWindowAll', 'All past orders');
    pastBody = past.error ? (
      httpStatus(past.error) === 403 ? (
        <Alert
          level="warning"
          title={t('noOrdersAccess', "You don't have access to orders. Ask your clinic admin if you need it.")}
        />
      ) : (
        <SectionError message={t('pastOrdersFailed', "Past orders didn't load. Try again.")} onRetry={past.retry} error={past.error} />
      )
    ) : !past.data ? (
      <SkeletonList rows={4} label={t('loadingPastOrders', 'Loading past orders')} />
    ) : (
      <>
        <EpisodeFilter episodes={episodes} value={episodeKey} onChange={setEpisodeKey} />
        <p className={kitStyles.small} style={{ margin: 0 }} data-testid="past-window">
          {windowWords}
        </p>
        {all.length > PAST_SEARCH_FROM || q ? (
          <Field
            label={t('searchPastOrders', 'Find a past order')}
            value={pastQuery}
            onChange={(e) => setPastQuery(e.target.value)}
            type="search"
            enterKeyHint="search"
            autoComplete="off"
          />
        ) : null}
        {!rows.length ? (
          <EmptyLine>
            {q
              ? t('noPastOrdersMatch', 'No past order matches "{{q}}".', { q: pastQuery.trim(), interpolation: { escapeValue: false } })
              : Number.isFinite(pastDays)
                ? t('noPastOrders', 'No orders ended in the last {{days}} days.', { days: pastDays })
                : t('noPastOrdersEver', 'No past orders.')}
          </EmptyLine>
        ) : null}
        {months.map(([month, list]) => (
          <Section key={month} title={dayjs(`${month}-01`).format('MMMM YYYY')} meta={String(list.length)}>
            <List>
              {list.map((o) => {
                const text = textOf(o);
                const word = o.replaced
                  ? t('orderReplacedOn', 'Replaced {{date}}', { date: day(o.ended) })
                  : o.stopped
                    ? t('orderStoppedOn', 'Stopped {{date}}', { date: day(o.ended) })
                    : t('orderEndedOn', 'Ended {{date}}', { date: day(o.ended) });
                return (
                  <ListRow
                    key={o.uuid}
                    title={titleOf(o)}
                    subtitle={<OrderText {...text} />}
                    end={o.activated ? day(o.activated) : undefined}
                    endSub={word}
                    extra={
                      onOrderAgain && canActOn(orderKind(o, kinds)) ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => onOrderAgain(o)}
                          aria-label={t('orderAgainNamed', 'Order {{name}} again', {
                            name: titleOf(o),
                            interpolation: { escapeValue: false },
                          })}
                        >
                          {t('orderAgain', 'Order again')}
                        </Button>
                      ) : undefined
                    }
                    ariaLabel={[titleOf(o), kindLabel[orderKind(o, kinds)], text.line, text.instructions, word].filter(Boolean).join(', ')}
                  />
                );
              })}
            </List>
          </Section>
        ))}
        <ListCapNotice page={past.page} onRetry={past.retry} what={t('ordersWord', 'orders')} />
        {onShowOlder && older !== undefined ? (
          <Button variant="secondary" block onClick={onShowOlder} data-testid="show-older">
            {Number.isFinite(older)
              ? older >= 365
                ? t('showOlderYear', 'Show older (last year)')
                : t('showOlderDays', 'Show older (last {{days}} days)', { days: older })
              : t('showOlderAll', 'Show all past orders')}
          </Button>
        ) : null}
      </>
    );
  }
  const stopReason = !online ? t('offlineStop', 'Offline. Connect to stop an order.') : stopBlocked;
  return (
    <AppShell
      title={segment === 'past' ? t('pastOrders', 'Past orders') : t('activeOrders', 'Active orders')}
      crumb={name}
      back={{
        label: t('backToSummary', 'Back to summary'),
        to: `/patient/${encodeURIComponent(c.patientUuid)}/summary`,
      }}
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
        <AllergyChip patientUuid={c.patientUuid} allergies={c.allergies} />
      </PatientHeader>
      {showSegments ? (
        <div className={styles.segment}>
          <Segmented<OrdersSegment>
            label={t('ordersShow', 'Show orders')}
            value={segment}
            onChange={changeSegment}
            options={[
              { key: 'active', label: t('ordersActiveSeg', 'Active') },
              { key: 'past', label: t('ordersPastSegPlain', 'Past') },
            ]}
          />
        </div>
      ) : null}
      {segment !== 'past' ? pending : null}
      {segment !== 'past' && hasMeds ? (
        <div className={styles.patientCopy}>
          <ForThePatientButton onClick={() => setPatientCopy(true)} />
        </div>
      ) : null}
      {segment === 'past' ? pastBody : body}
      <PatientInstructionsSheet
        open={patientCopy}
        onClose={() => setPatientCopy(false)}
        patientUuid={c.patientUuid}
        patient={c.patient}
      />
      {onChangeDose ? (
        <MedicineActionsSheet<OrderItem>
          med={acting ? { ...acting, name: titleOf(acting) } : null}
          line={acting ? textOf(acting).line : undefined}
          onClose={() => setActing(null)}
          onChange={(o) => onChangeDose(acting ?? o)}
        />
      ) : null}
      {onNewOrder && !onChangeDose ? (
        <p className={kitStyles.small}>
          {t('ordersPhoneScopeShort', 'To change a dose, stop the order and place a new one.')}
        </p>
      ) : null}
      {requestStop ? (
        <RequestStopSheet
          open={Boolean(asking)}
          item={asking?.uuid}
          title={asking ? titleOf(asking) : undefined}
          line={asking ? textOf(asking).line : undefined}
          online={online}
          blocked={requestStop.blocked}
          path={requestStop.path}
          visitUuid={requestStop.visitUuid}
          onClose={() => setAsking(null)}
          onStale={requestStop.onStale}
          onSend={async (reason, cosigner) => {
            const o = asking;
            if (!o) {
              return;
            }
            await requestStop.onSend(o, reason, cosigner);
            setRequested((r) => ({ ...r, [o.uuid]: cosigner.name }));
          }}
        />
      ) : null}
      <Sheet
        open={Boolean(stopping)}
        onClose={closeStop}
        title={t('stopOrderQ', 'Stop this order?')}
        footer={
          <>
            <LeaveButton saving={busy} onLeave={closeStop}>
              {t('keepOrder', 'Keep order')}
            </LeaveButton>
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
            <Field
              label={t('stopReason', 'Reason (optional)')}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              maxLength={200}
              disabled={busy}
            />
            <p className={kitStyles.small}>
              {t('stopOrderHint', 'The order ends now, under your name. It stays in the record as stopped.')}
            </p>
            {stopReason ? <Alert level="warning" role="status" title={stopReason} /> : null}
            {stopError?.kind === 'unknown' ? (
              <NotConfirmed safeAgain />
            ) : stopError ? (
              <Alert
                level="critical"
                role="alert"
                title={
                  stopError.kind === 'forbidden'
                    ? t('noStopAccess', "You don't have access to stop orders. Ask your clinic admin if you need it.")
                    : stopError.kind === 'conflict'
                      ? t(
                          'saveConflict',
                          'Not saved. The server could not confirm this save, so it was not sent again. Check the chart, then tap Save to try once more.',
                        )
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
  const stopOrder = useStopOrder(patientUuid, visit.data?.uuid);
  const episodes = useEpisodes(patientUuid, config.patientChart ?? {});
  const episodeLinks = useEpisodeLinks(patientUuid, config.patientChart ?? {});
  // TASK-0036: drug orders with their dosing (readable rows; same request as the Medicines screen), past orders on demand
  const medHistory = useMedicineHistory(
    patientUuid,
    config.orders?.careSettingUuid ?? '',
    config.orders?.drugOrderTypeUuid ?? '',
    config.paging?.listMaxPages,
  );
  const meds = useMemo(() => Object.fromEntries((medHistory.data ?? []).map((m) => [m.uuid, m])), [medHistory.data]);
  const [showPast, setShowPast] = useState(false);
  const [pastDays, setPastDays] = useState(PAST_ORDER_DAYS);
  const past = usePastOrders(
    patientUuid,
    config.orders?.careSettingUuid,
    pastDays,
    showPast,
    config.paging?.listMaxPages,
  );
  const canOrder = showButton('order.new');
  const policy = usePersonaPolicy();
  const ack = useOrderAckFeature({ read: true });
  const cosign = useCosignFeature();
  const canMarkDone = showButton('order.complete');
  const activeOrders = useActiveOrders(patientUuid, config.orders?.careSettingUuid, config.paging?.listMaxPages);
  const open = (mode: PrefillMode) => (o: OrderItem) => navigate(prefillPath(patientUuid, mode, o.uuid));
  const kinds: OrderKindConfig = {
    testOrderTypeUuid: config.orders?.testOrderTypeUuid,
    drugOrderTypeUuid: config.orders?.drugOrderTypeUuid,
    otherConceptUuid: config.orders?.otherConceptUuid,
  };
  const canComplete = canMarkDone
    ? (o: OrderItem, k: OrderKind) => completeEligible(k, o.fulfillerStatus, orderListKindAllowed(policy, k))
    : undefined;
  const complete = useOrderCompleteFeature(completeProbeOrder(activeOrders.data, kinds, canComplete));
  // TASK-0079: Request stop (nurse; episodes module >= 1.9.0). visit: undefined = still loading, null = none
  const requestStop = useRequestStopFeature(patientUuid, visit.data === undefined ? undefined : (visit.data?.uuid ?? null));
  return (
    <OrdersView
      complete={complete}
      requestStop={requestStop}
      ack={ack.on || ack.read ? ack : undefined}
      pending={<PatientPendingOrders patientUuid={patientUuid} feature={cosign} />}
      meds={meds}
      past={past}
      pastDays={pastDays}
      onSegmentChange={(seg) => setShowPast(seg === 'past')}
      onShowOlder={() => setPastDays((d) => nextPastWindow(d) ?? d)}
      onRenew={canOrder ? open('renew') : undefined}
      onChangeDose={canOrder ? open('change') : undefined}
      onOrderAgain={canOrder ? open('again') : undefined}
      canActOn={(k) => orderListKindAllowed(policy, k)}
      canComplete={canComplete}
      episodes={episodes.data}
      episodeLinks={episodeLinks.data}
      patientUuid={patientUuid}
      patient={patient as BannerPatient | undefined}
      patientLoading={isLoading}
      visit={visit.data}
      allergies={useAllergies(patientUuid)}
      orders={activeOrders}
      chartBasePath={config.chartBasePath}
      dashboard={config.orders?.chartDashboard ?? 'orders'}
      online={online}
      onNewOrder={
        showButton('order.new') ? () => navigate(`/patient/${encodeURIComponent(patientUuid)}/orders/new`) : undefined
      }
      stopBlocked={blocked}
      kinds={kinds}
      onStop={
        !showButton('order.stop')
          ? undefined
          : async (o, reason) => {
              // BUG-0260: the one stop flow (chart/use-stop-order.ts), shared with Medicines and the Summary
              await stopOrder(
                o.uuid,
                reason,
                orderKind(o, kinds) === 'meds' ? t('medicineStopped', 'Medicine stopped.') : t('orderStopped', 'Order stopped.'),
              );
            }
      }
    />
  );
}

// ======================= results (lab review) =======================

type ResultFilter = 'all' | 'new' | 'flagged';

/**
 * TASK-0036 #6: start of the "New" window = the start of the previous visit (the one before the active visit; with no
 * active visit, the latest visit). No earlier visit: the last 24 hours. DEFERRED 2026-12-07 (TASK-0036).
 */
export function newResultsSince(
  visits: Array<{ start: string; stop?: string }> | undefined,
  now = new Date(),
): { since: string; byVisit: boolean } {
  const sorted = [...(visits ?? [])].sort((a, b) => b.start.localeCompare(a.start));
  const active = sorted.find((v) => !v.stop);
  const previous = active ? sorted.find((v) => v !== active && v.start <= active.start) : sorted[0];
  return previous
    ? { since: previous.start, byVisit: true }
    : { since: new Date(now.getTime() - 24 * 3_600_000).toISOString(), byVisit: false };
}

/**
 * "Normal 3.5–5.1 · Critical < 2.5 or > 6.5". BUG-0002: the O3 shell's i18next HTML-escapes interpolated values by
 * default, and React then showed "&lt;" literally. React escapes text itself, so escaping is turned off here.
 */
export function rangeLine(
  t: (key: string, fallback: string, options: Record<string, unknown>) => string,
  r: { range?: string; critical?: string },
): string {
  const raw = { interpolation: { escapeValue: false } };
  return [
    r.range ? t('normalRange', 'Normal {{range}}', { range: r.range, ...raw }) : '',
    r.critical ? t('criticalRange', 'Critical {{range}}', { range: r.critical, ...raw }) : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

/** TASK-0039 #16: what LabGroupRow needs for eGFR under creatinine (set by ResultsView). */
export interface EgfrContextValue {
  show: boolean;
  creatinineConceptUuids: Array<string>;
  birthDate?: string;
  gender?: string;
  /** TASK-0039 #12: short lab names (knowledgebase) by concept uuid. */
  labNames?: Record<string, string>;
}
const EgfrContext = React.createContext<EgfrContextValue | null>(null);

/** TASK-0039 #16: a numeric test with at least this many results gets a Trend button even when nothing is flagged. */
export const TREND_MIN_RESULTS = 3;

function LabGroupRow({
  g,
  criticalCodes,
  onTrend,
  criticalHead,
}: {
  g: LabGroup;
  criticalCodes: Array<string>;
  onTrend?: (g: LabGroup) => void;
  /** TASK-0039 #5: in the Critical group the headline is the critical value; a later repeat is a sub-line. */
  criticalHead?: boolean;
}) {
  const { t } = useTranslation();
  const flagWord = useFlagWord();
  const [open, setOpen] = useState(false);
  const egfrCtx = React.useContext(EgfrContext);
  const ecHead =
    criticalHead && g.earlierCriticalItem && !alertLevelForFlag(g.level)?.startsWith('critical')
      ? g.earlierCriticalItem
      : undefined;
  const r = ecHead ?? g.latest;
  const headLevel = ecHead ? flagLevel(ecHead.interpretationCode, criticalCodes) : g.level;
  const alertLevel = alertLevelForFlag(headLevel);
  const word = flagWord(headLevel);
  const tone = alertLevel === 'critical' ? 'var(--danger)' : alertLevel === 'warning' ? 'var(--warning)' : undefined;
  const ranges = rangeLine(t, r);
  const ec = g.earlierCriticalItem;
  // TASK-0039 #5: "repeat 4.6 mmol/L (Normal) · Today 10:17" under the critical headline
  const repeatWords = ecHead
    ? t('criticalRepeat', 'repeat {{value}} ({{flag}}) · {{when}}', {
        value: formatValueDisplayUnit(g.latest.value, g.latest.unit),
        flag: flagWord(g.level) || t('normal', 'Normal'),
        when: formatClinicalDateTime(g.latest.effective, t),
        interpolation: { escapeValue: false },
      })
    : '';
  // TASK-0039 #16: eGFR (CKD-EPI 2021) as a labelled, calculated line under the measured creatinine
  const egfr =
    egfrCtx?.show && g.latest.conceptUuid && egfrCtx.creatinineConceptUuids.includes(g.latest.conceptUuid)
      ? egfrCkdEpi2021({
          creatinine: Number(g.latest.value),
          unit: g.latest.unit,
          age: ageAt(egfrCtx.birthDate, g.latest.effective),
          sex: egfrCtx.gender,
        })
      : undefined;
  const egfrWords =
    egfr !== undefined
      ? t('egfrLine', 'eGFR {{value}} mL/min/1.73 m² ({{stage}}) · calculated, CKD-EPI 2021', {
          value: egfr,
          stage: kdigoStage(egfr),
          interpolation: { escapeValue: false },
        })
      : '';
  // BUG-0050: knowledgebase short name, else the concept name without a bracketed unit
  const shownName = labShortName(g.name, g.latest.conceptUuid, egfrCtx?.labNames);
  const numericCount = g.history.filter((h) => h.value !== '' && Number.isFinite(Number(h.value))).length;
  // "Earlier result critical: 7.3 mmol/L · Yesterday 10:09" — the critical value stays in view next to the later result
  const earlierWords =
    !ecHead && g.earlierCritical && alertLevel !== 'critical'
      ? [
          t('earlierCritical', 'Earlier result critical'),
          ec ? `${formatValueDisplayUnit(ec.value, ec.unit)} · ${formatClinicalDateTime(ec.effective, t)}` : '',
        ]
          .filter(Boolean)
          .join(': ')
      : '';
  // TASK-0027 item 2: tap the flag for this test's trend (only when the test is known by concept)
  const trailing =
    onTrend && r.conceptUuid && (alertLevel || g.earlierCritical) ? (
      <TrendFlagButton level={alertLevel ? headLevel : 'normal'} name={shownName} onClick={() => onTrend(g)} />
    ) : undefined;
  // TASK-0039 #16: every numeric test with >= 3 results has a trend, flagged or not. BUG-0046: it is a sibling of the
  // row button (`trailing`), never inside it (axe nested-interactive).
  const plainTrend =
    !trailing && onTrend && g.latest.conceptUuid && numericCount >= TREND_MIN_RESULTS ? (
      <Button
        variant="ghost"
        size="sm"
        onClick={() => onTrend(g)}
        aria-label={t('showTrendNamed', 'Show {{name}} trend', { name: shownName, interpolation: { escapeValue: false } })}
      >
        {t('trend', 'Trend')}
      </Button>
    ) : null;
  return (
    <>
      <ListRow
        title={shownName}
        subtitle={[ranges, formatClinicalDateTime(r.effective, t), repeatWords, egfrWords].filter(Boolean).join(' · ')}
        end={formatValueDisplayUnit(r.value, r.unit)}
        endSub={g.history.length > 1 ? t('nResults', '{{count}} results', { defaultValue_one: '{{count}} result', count: g.history.length }) : undefined}
        onClick={() => setOpen((v) => !v)}
        trailing={trailing ?? plainTrend ?? undefined}
        extra={
          <>
            {alertLevel && word && !trailing ? <FlagBadge level={headLevel} /> : null}
            {earlierWords ? <AlertBadge level="critical">{earlierWords}</AlertBadge> : null}
            {g.earlierFlagged ? (
              <AlertBadge level="neutral">
                {t('earlierFlagged', '{{count}} earlier flagged', { count: g.earlierFlagged })}
              </AlertBadge>
            ) : null}
            {g.trend.length > 1 ? (
              <span className={styles.trend}>
                <Sparkline values={g.trend} tone={tone} />
              </span>
            ) : null}
          </>
        }
        ariaLabel={[
          shownName,
          spokenValueUnit(r.value, r.unit),
          word,
          // BUG-0009: the badge sits outside the row's button, so say it here too
          earlierWords,
          repeatWords,
          egfrWords,
          formatClinicalDateTime(r.effective, t),
          g.trend.length > 1
            ? t('trendSpoken', 'last {{n}}: {{values}}', { n: g.trend.length, values: g.trend.join(', ') })
            : '',
          open ? t('hideHistory', 'hide history') : t('showHistory', 'show history'),
        ]
          .filter(Boolean)
          .join(', ')}
      />
      {open ? (
        <li className={styles.history}>
          <ol aria-label={t('historyOf', 'History of {{name}}', { name: shownName })}>
            {g.history.map((h) => {
              const lvl = flagLevel(h.interpretationCode, criticalCodes);
              const al = alertLevelForFlag(lvl);
              return (
                <li key={h.id}>
                  <span>{formatClinicalDateTime(h.effective, t)}</span>
                  <b aria-label={spokenValueUnit(h.value, h.unit)}>{formatValueDisplayUnit(h.value, h.unit)}</b>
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

/**
 * TASK-0040: under a critical test in Results, Acknowledge (the critical values of the test in the window that nobody
 * acknowledged yet) or one quiet line "Acknowledged by X · time · action". A sibling row of the test's button, never
 * inside it (axe nested-interactive, BUG-0046). Nothing when the module did not answer.
 */
function CriticalAckLine({
  g,
  acks,
  criticalCodes,
  windowHours,
  now,
  names,
  onAcknowledge,
}: {
  g: LabGroup;
  acks?: { data?: AckMap; error?: Error; readAt?: number };
  criticalCodes: Array<string>;
  windowHours: number;
  now?: Date;
  names?: Record<string, string>;
  onAcknowledge: (target: AckTarget) => void;
}) {
  const { t } = useTranslation();
  const ackWord = useAckWord();
  const ended = useEnded(acks?.readAt); // BUG-0478
  if (!acks?.data || acks.error) {
    return null;
  }
  const crit = g.history.filter(
    (h) => alertLevelForFlag(flagLevel(h.interpretationCode, criticalCodes)) === 'critical' && inWindow(h.effective, windowHours, now),
  );
  if (!crit.length) {
    return null;
  }
  const open = crit.filter((h) => !(acks.data![h.id] ?? []).length);
  const name = labShortName(g.name, g.latest.conceptUuid, names);
  if (!open.length) {
    const a = (acks.data[crit[0].id] ?? [])[0];
    return (
      <li className={styles.ackLine}>
        <span className={kitStyles.small}>
          {t('ackedShort', 'Acknowledged{{by}} · {{when}} · {{what}}', {
            by: a?.by ? ` ${t('byName', 'by {{name}}', { name: a.by, interpolation: { escapeValue: false } })}` : '',
            when: a?.at ? formatClinicalDateTime(a.at, t) : '',
            what: ackWord(a?.action ?? 'REVIEWED'),
            interpolation: { escapeValue: false },
          })}
        </span>
      </li>
    );
  }
  const head = open[0];
  return (
    <li className={styles.ackLine}>
      <span className={kitStyles.small}>
        {open.length === 1
          ? t('notAckedOne', 'Not acknowledged yet')
          : t('notAckedN', '{{count}} critical values not acknowledged yet', { count: open.length })}
      </span>
      {open.every((h) => ended(h.id)) ? (
        <RowWaitBadge wait="saved" />
      ) : (
      <Button
        variant="secondary"
        size="sm"
        aria-haspopup="dialog"
        aria-label={t('acknowledgeNamed', 'Acknowledge {{name}} {{value}}', {
          name,
          value: head.value,
          interpolation: { escapeValue: false },
        })}
        onClick={() =>
          onAcknowledge({
            id: head.id,
            name,
            value: head.value,
            unit: head.unit,
            interpretationCode: head.interpretationCode,
            effective: head.effective,
            obsIds: open.map((h) => h.id),
          })
        }
      >
        {t('acknowledge', 'Acknowledge')}
      </Button>
      )}
    </li>
  );
}

export interface ResultsViewProps extends CommonProps {
  results: ResultsPages;
  /**
   * TASK-0040: acknowledgements of this patient's critical results (module; obs uuid -> acks). Absent or failed = no
   * Acknowledge in the Critical group (the fold and the list work as before).
   */
  acks?: { data?: AckMap; error?: Error; retry?: () => void; readAt?: number };
  /** config criticalAck.path */
  ackPath?: string;
  /** Test seams for the Acknowledge / Undo calls (default: the module). */
  onAcknowledge?: AcknowledgeSheetProps['onAcknowledge'];
  onUndoAcknowledge?: AcknowledgeSheetProps['onUndoAcknowledge'];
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
  /** TASK-0039 #16: eGFR under creatinine (config egfr). Absent = no eGFR. */
  egfr?: { show: boolean; creatinineConceptUuids: Array<string> };
  /** TASK-0039 #12: short lab names by concept uuid (knowledgebase). */
  labDisplayNames?: Record<string, string>;
  /** TASK-0039 #13: open this test's trend on arrival (?trend=<concept uuid>, the assistant's "Show trend" chip). */
  initialTrend?: string;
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
  /** BUG-0211: the session may upload files (Take a photo / Upload a PDF); false = only Type the values. */
  canUpload?: boolean;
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
              <AlertBadge level="critical">
                {t('nCritical', '{{count}} critical', { count: section.critical })}
              </AlertBadge>
            ) : section.flagged ? (
              <AlertBadge level="warning">{t('nFlagged', '{{count}} flagged', { count: section.flagged })}</AlertBadge>
            ) : null}
            <span className={secStyles.groupCount}>
              {section.tests.length === 1
                ? t('oneTest', '1 test')
                : t('nTests', '{{count}} tests', { defaultValue_one: '{{count}} test', count: section.tests.length })}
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
  egfr,
  labDisplayNames,
  initialTrend,
  acks,
  ackPath,
  onAcknowledge,
  onUndoAcknowledge,
  ...c
}: ResultsViewProps) {
  const { t } = useTranslation();
  const none = useNone(); // BUG-0496
  const [acking, setAcking] = useState<AckTarget | null>(null);
  const [filter, setFilter] = useState<ResultFilter>(initialFilter);
  const [trendOf, setTrendOf] = useState<{ conceptUuid: string; name: string; include?: string } | null>(null);
  const trendOpened = React.useRef(false);
  useEffect(() => {
    if (!initialTrend || trendOpened.current || !results.data) {
      return;
    }
    trendOpened.current = true;
    const r = results.data.find((x) => x.conceptUuid === initialTrend);
    if (r) {
      setTrendOf({ conceptUuid: initialTrend, name: labShortName(r.name, initialTrend, labDisplayNames) });
    }
  }, [initialTrend, results.data, labDisplayNames]);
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
            filterByEpisode(results.data ?? [], episodeKey, episodes, c.episodeLinks ?? [], (r) => ({
              encounterUuid: r.encounterUuid,
              datetime: r.effective,
            })),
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
    return episodeGroups
      .filter((g) => new Date(g.latest.effective).getTime() >= from)
      .sort((a, b) => b.latest.effective.localeCompare(a.latest.effective));
  }, [episodeGroups, newSince]);
  const visible = filter === 'flagged' ? flagged : filter === 'new' ? fresh : episodeGroups;
  // critical tests are listed once, at the top (never behind a tap, never hidden by the episode filter); the groups
  // hold every other test
  const critical = useMemo(() => criticalTests(groups), [groups]);
  const sections = useMemo(() => {
    const criticalKeys = new Set(critical.map((g) => g.key));
    return sectionResults(
      visible.filter((g) => !criticalKeys.has(g.key)),
      resultGroups,
      membership,
      t('resultsOther', 'Other'),
    );
  }, [visible, critical, resultGroups, membership, t]);
  // open by default: sections with a flagged test, and the one holding the newest result
  const newestId = [...sections].sort((a, b) => (b.newest ?? '').localeCompare(a.newest ?? ''))[0]?.id;
  const isOpen = (s: ResultSection) => openIds[s.id] ?? (s.flagged > 0 || s.id === newestId);
  // TASK-0036 #8: the trend always includes the value on the tapped row (an earlier critical one when that is the flag)
  const onTrend = (x: LabGroup) =>
    x.latest.conceptUuid &&
    setTrendOf({
      conceptUuid: x.latest.conceptUuid,
      name: labShortName(x.name, x.latest.conceptUuid, labDisplayNames),
      include: [x.latest.effective, x.earlierCriticalItem?.effective].filter(Boolean).sort()[0],
    });
  const pendingRows = pending?.data ?? [];
  const ended = useEnded(pending?.readAt); // BUG-0478
  const fileRows = files?.data ?? [];
  // BUG-0077: an empty list from the cache while the server is asked again is not "nothing"
  const nothing = results.data?.length === 0 && !results.refreshing && !pendingRows.length && !fileRows.length;

  let body: React.ReactNode;
  if (results.error && !results.data) {
    body =
      httpStatus(results.error) === 403 ? (
        <Alert
          level="warning"
          title={t('noResultsAccess', "You don't have access to lab results. Ask your clinic admin if you need it.")}
        />
      ) : (
        <SectionError message={t('resultsFailed', "Lab results didn't load. Try again.")} onRetry={results.retry} error={results.error} />
      );
  } else if (!results.data || (results.data.length === 0 && results.refreshing)) {
    // BUG-0077: never say "No lab results" from a stale (cached) empty list; wait for the server's answer
    body = <SkeletonList rows={6} label={t('loadingResults', 'Loading lab results')} />;
  } else if (results.data.length === 0) {
    body = nothing ? (
      <EmptyLine
        action={
          <>
            {add ? (
              <Button variant="moss" onClick={() => setMode(add?.canUpload === false ? 'type' : 'menu')}>
                {t('addResult', 'Add a result')}
              </Button>
            ) : null}
            <Button variant="secondary" onClick={results.retry}>
              {t('checkAgain', 'Check again')}
            </Button>
          </>
        }
      >
        {t('noLabResults', 'No lab results recorded for this patient.')}
      </EmptyLine>
    ) : (
      <p className={kitStyles.small}><NoneText>{t('noLabResultsYet', 'No results recorded yet.')}</NoneText></p>
    );
  } else {
    body = (
      <>
        {results.refreshing ? (
          // BUG-0077: the rows below are from the last load; say that newer ones are being fetched
          <p className={kitStyles.small} role="status" style={{ margin: 0 }}>
            {t('checkingNewResults', 'Checking for new results…')}
          </p>
        ) : null}
        <ChipFilter<ResultFilter>
          label={t('resultFilter', 'Show')}
          value={filter}
          onChange={setFilter}
          options={[
            { key: 'all', label: t('allTests', 'All tests'), count: none.count(episodeGroups.length) },
            ...(newSince
              ? [{ key: 'new' as ResultFilter, label: t('newResultsChip', 'New'), count: none.count(fresh.length) }]
              : []),
            { key: 'flagged', label: t('flaggedOnly', 'Flagged only'), count: none.count(flagged.length) },
          ]}
        />
        {filter === 'new' && newSince ? (
          <p className={kitStyles.small} style={{ margin: 0 }}>
            {newSince.byVisit
              ? t('newSinceVisit', 'Results since the previous visit ({{date}}), newest first.', {
                  date: formatDisplayDate(newSince.since),
                })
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
          <Alert
            level="warning"
            role="status"
            title={t('flaggedPartial', 'Checked the {{n}} newest results. Older results are not checked yet.', {
              n: shown,
            })}
          />
        ) : null}
        {/* safety first: critical results are never behind a tap */}
        {critical.length ? (
          <Section title={t('criticalResults', 'Critical')} meta={none.count(critical.length)}>
            <List label={t('criticalResults', 'Critical')}>
              {critical.map((g) => (
                <React.Fragment key={g.key}>
                  <LabGroupRow g={g} criticalCodes={criticalCodes} onTrend={onTrend} criticalHead />
                  <CriticalAckLine
                    g={g}
                    acks={acks}
                    criticalCodes={criticalCodes}
                    windowHours={criticalWindowHours}
                    now={now}
                    names={labDisplayNames}
                    onAcknowledge={setAcking}
                  />
                </React.Fragment>
              ))}
            </List>
          </Section>
        ) : null}
        <AcknowledgeSheet
          target={acking}
          onClose={() => setAcking(null)}
          criticalCodes={criticalCodes}
          ackPath={ackPath}
          where="results"
          onChanged={() => acks?.retry?.()}
          onAcknowledge={onAcknowledge}
          onUndoAcknowledge={onUndoAcknowledge}
        />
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
            {filter === 'flagged'
              ? t('noFlaggedTests', 'No flagged tests in the latest results.')
              : t('noResultsInEpisode', 'No results in this episode.')}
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
    <Section title={t('pendingResults', 'Pending')} meta={pending.data ? none.count(pendingRows.length) : undefined}>
      {pending.error ? (
        <SectionError message={t('pendingFailed', "Ordered tests didn't load. Try again.")} onRetry={pending.retry} error={pending.error} />
      ) : !pending.data ? (
        <SkeletonList rows={2} label={t('loadingPending', 'Loading ordered tests')} />
      ) : pendingRows.length ? (
        <List label={t('pendingResults', 'Pending')}>
          {pendingRows.map((r) => (
            <ListRow
              key={r.uuid}
              title={r.test}
              subtitle={[
                t('orderedOn', 'Ordered {{when}}', { when: formatClinicalDateTime(r.ordered, t, now) }),
                r.orderer,
              ]
                .filter(Boolean)
                .join(' · ')}
              extra={
                <>
                  <AlertBadge level={r.status === 'inProgress' ? 'info' : 'neutral'}>
                    {r.status === 'inProgress'
                      ? t('orderInProgress', 'In progress')
                      : t('awaitingResult', 'Awaiting result')}
                  </AlertBadge>
                  {r.urgency === 'STAT' ? <AlertBadge level="warning">{t('stat', 'STAT')}</AlertBadge> : null}
                  {ended(r.uuid) ? (
                    <RowWaitBadge wait="saved" />
                  ) : add?.canEnterOrdered && r.encounterUuid ? (
                    <Button
                      variant="moss"
                      size="sm"
                      onClick={() => setEntering(r)}
                      aria-label={t('enterResultFor', 'Enter result for {{test}}', {
                        test: r.test,
                        interpolation: { escapeValue: false },
                      })}
                    >
                      {t('enterResult', 'Enter result')}
                    </Button>
                  ) : null}
                </>
              }
              ariaLabel={[
                r.test,
                r.status === 'inProgress'
                  ? t('orderInProgress', 'In progress')
                  : t('awaitingResult', 'Awaiting result'),
                formatClinicalDateTime(r.ordered, t, now),
              ].join(', ')}
            />
          ))}
        </List>
      ) : (
        <p className={kitStyles.small} style={{ margin: 0 }}>
          <NoneText>{t('noPending', 'No tests waiting for a result.')}</NoneText>
        </p>
      )}
    </Section>
  ) : null;

  const filesBlock =
    files && (files.error || fileRows.length) ? (
      <Section title={t('resultFiles', 'Result files')} meta={files.data ? currentCount(files, fileRows.length)?.toString() : undefined}>
        {files.error && isPermissionDenied(files.error) ? (
          // TASK-0064 v5: the list read needs Get Observations (BUG-0113 pattern: no Try again, it cannot help)
          <SectionNoAccess />
        ) : files.error ? (
          <SectionError message={t('recordsFailed', "Records didn't load. Try again.")} onRetry={files.retry} error={files.error} />
        ) : (
          <ResultFiles files={fileRows} prefix={filePrefix} />
        )}
      </Section>
    ) : null;

  return (
    <EgfrContext.Provider
      value={{
        show: Boolean(egfr?.show),
        creatinineConceptUuids: egfr?.creatinineConceptUuids ?? [],
        birthDate: (c.patient as { birthDate?: string } | undefined)?.birthDate,
        gender: (c.patient as { gender?: string } | undefined)?.gender,
        labNames: labDisplayNames,
      }}
    >
      <AppShell
        title={t('labResults', 'Lab results')}
        crumb={name}
        back={{
          label: t('backToSummary', 'Back to summary'),
          to: `/patient/${encodeURIComponent(c.patientUuid)}/summary`,
        }}
        fab={
          add && !nothing ? (
            <Button variant="primary" size="lg" onClick={() => setMode(add?.canUpload === false ? 'type' : 'menu')}>
              <PlusIcon />
              {t('addResultShort', 'Add result')}
            </Button>
          ) : undefined
        }
      >
        <PatientHeader patientUuid={c.patientUuid} patient={c.patient} isLoading={c.patientLoading} visit={c.visit}>
          <AllergyChip patientUuid={c.patientUuid} allergies={c.allergies} />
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
        <p className={kitStyles.small}>
          {t(
            'resultsSourceShort',
            'Flags and normal and critical ranges come from the lab system. Tap a test to see its history.',
          )}
        </p>
        {add ? (
          <>
            <AddResultMenu open={mode === 'menu'} onClose={() => setMode(null)} onChoose={(m) => setMode(m)} canUpload={add.canUpload !== false} />
            <TypeResultPicker
              open={mode === 'type'}
              onClose={() => setMode(null)}
              pending={
                pending ?? { data: [], error: undefined, isLoading: false, savedAt: undefined, retry: () => undefined }
              }
              labTests={add.labTests}
              canEnterOrdered={add.canEnterOrdered}
              canUpload={add.canUpload !== false}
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
              mode={add.canUpload !== false && (mode === 'photo' || mode === 'pdf') ? mode : null}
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
                  ? (add.typedBlocked ??
                    (backdated
                      ? t(
                          'typedResultNoteBackdated',
                          'Saved as a final result dated {{date}}, under your name. It is not added to today’s visit.',
                          { date: formatDisplayDate(reportDate) },
                        )
                      : t(
                          'typedResultNote',
                          'Saved as a final result in the chart, under your name. Leave a field empty if it was not done.',
                        )))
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
              onSave={(req, def, values) =>
                req.uuid ? add.onSaveOrdered(req, def, values) : add.onSaveTyped(req, def, values, reportDate)
              }
              onMarkDone={add.onMarkDone}
            />
          </>
        ) : null}
      </AppShell>
    </EgfrContext.Provider>
  );
}

export function ResultsScreen({ patientUuid }: { patientUuid: string }) {
  const { t } = useTranslation();
  const atSpot = useSaveSpot(patientUuid); // BUG-0450
  const config = useConfig<AgenticConfig>();
  const session = useSession();
  const [params] = useSearchParams();
  const online = useOnline();
  const show = useShowButton();
  const revalidate = useRevalidatePatient();
  const { patient, isLoading } = usePatient(patientUuid);
  const visit = useActiveVisit(patientUuid);
  const results = usePatientLabResults(patientUuid, config.results?.pageSize ?? 100);
  const acks = useCriticalAcks(patientUuid, config.criticalAck?.path);
  const resultGroups = useResultGroups(
    config.results?.groupsSetUuid || undefined,
    config.results?.groups ?? [],
    t('resultsOther', 'Other'),
  );
  const membership = useResultMembership(
    resultGroups,
    (results.data ?? []).map((r) => r.conceptUuid ?? ''),
  );
  const pending = usePendingLabOrders(patientUuid, config.orders?.testOrderTypeUuid);
  const prefix = config.results?.uploadCaptionPrefix || 'Lab result';
  const attachments = useAttachments(patientUuid);
  // TASK-0052 (ADR 0014): result obs uuids per order, one typed-result encounter uuid per test, look-before-resend
  // for uploads (no client id there); all kept across retries of that save
  const resultIds = useKeyedClientUuids(patientUuid);
  const uploadLook = useLookBeforeResend();
  const outcome = useSaveOutcomeCopy();
  const files = {
    ...attachments,
    data: attachments.data?.filter((a) => a.caption.toLowerCase().startsWith(prefix.toLowerCase())),
  };
  const rules = useAttachmentRules();
  const p = patient as { deceasedBoolean?: boolean; deceasedDateTime?: string } | undefined;
  const providerUuid = session?.currentProvider?.uuid;
  const canAdd = show('result.add');
  const labTests = useVisibleLabOrderables(canAdd ? config.orders?.labOrderablesConceptSetUuid : undefined);
  const refresh = () => {
    // BUG-0077: the results list is an SWR "infinite" key, which a key-filter revalidation skips: ask it directly
    results.retry();
    revalidate(patientUuid, ALLERGIES_STAY); // BUG-0001: results, pending orders and files reload, in the background (BUG-0415)
  };
  const episodes = useEpisodes(patientUuid, config.patientChart ?? {});
  const episodeLinks = useEpisodeLinks(patientUuid, config.patientChart ?? {});
  // TASK-0036 #6: the previous visit's start opens the "New" window (first page of visits, newest first)
  const visits = usePatientVisits(patientUuid, 5);
  const newSince = useMemo(
    () => (visits.data || visits.error ? newResultsSince(visits.data) : undefined),
    [visits.data, visits.error],
  );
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
      acks={acks}
      ackPath={config.criticalAck?.path}
      criticalCodes={config.criticalInterpretationCodes}
      trendCount={config.results?.trendCount ?? 6}
      criticalWindowHours={config.lab?.criticalWindowHours ?? 72}
      egfr={
        config.egfr
          ? { show: config.egfr.show, creatinineConceptUuids: config.egfr.creatinineConceptUuids ?? [] }
          : undefined
      }
      labDisplayNames={config.labDisplayNames}
      initialTrend={params.get('trend') ?? undefined}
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
              // BUG-0211: Take a photo / Upload a PDF also need the attachment upload privileges
              canUpload: attachmentUploadAllowed(session?.user as SessionUserLike | undefined),
              labTests,
              useDefinition: useLabTestDefinition,
              rules,
              onSaveOrdered: (r, def, values) =>
        atSpot({ item: `lab:${r.uuid}`, what: t('labSaveResultsWhat', 'Results'), record: `/patient/${encodeURIComponent(patientUuid)}/results`, typed: def.fields.map((x) => (values[x.uuid]?.trim() ? `${x.name}: ${values[x.uuid]}` : '')).filter(Boolean).join('\n') }, async (spot) => {
                try {
                  await saveLabResults(r, def, values, (k) => resultIds.get(r.uuid, k));
                  resultIds.renew(r.uuid);
                } catch (e) {
                  if (e instanceof LabStatusNotSaved) {
                    resultIds.renew(r.uuid);
                  }
                  throw e;
                } finally {
                  refresh(); // results may be saved even when the status call failed
                }
                spot.toast(t('labResultsSaved', 'Results saved.'));
              }),
              onMarkDone: (r) =>
        atSpot({ item: `lab:${r.uuid}`, what: t('labMarkDoneWhat', 'Mark done'), record: `/patient/${encodeURIComponent(patientUuid)}/results` }, async (spot) => {
                await setLabStatus(r.uuid, 'COMPLETED');
                refresh();
                spot.toast(t('labMarkedDone', 'Marked done.'));
              }),
              onSaveTyped: (_r, def, values, reportDate) =>
        atSpot({ item: `typed:${def.uuid}`, what: t('labSaveResultsWhat', 'Results'), record: `/patient/${encodeURIComponent(patientUuid)}/results`, typed: def.fields.map((x) => (values[x.uuid]?.trim() ? `${x.name}: ${values[x.uuid]}` : '')).filter(Boolean).join('\n') }, async (spot) => {
                const key = `typed:${def.uuid}`;
                const uuid = resultIds.get(key, 'encounter');
                const res = await saveOnceAndRenew(() => resultIds.renew(key), {
                  uuid,
                  post: () =>
                    saveTypedResult(
                      buildStandaloneResultEncounter({
                        uuid,
                        encounterDatetime: reportDateTime(reportDate),
                        patientUuid,
                        encounterTypeUuid: config.results?.encounterTypeUuid ?? '',
                        visitUuid: visit.data?.uuid,
                        locationUuid: session?.sessionLocation?.uuid,
                        providerUuid,
                        encounterRoleUuid: config.orders?.encounterRoleUuid,
                        obs: buildLabResultsPayload(def, values, undefined, (k) => resultIds.get(key, k)).obs as Array<Record<string, unknown>>,
                      }),
                    ),
                  verify: verifyEncounter,
                  sameRecord: ownedBy(patientUuid),
                });
                refresh();
                outcome.on(spot).announce(res.outcome, false, t('labResultsSaved', 'Results saved.'));
              }),
              onUpload: (file, what) =>
        atSpot({ what: t('leftResultFile', 'Result file'), record: `/patient/${encodeURIComponent(patientUuid)}/results`, typed: what }, async (spot) => {
                // TASK-0052 (ADR 0014 rule 5): no client id on attachments: after a lost reply, look before uploading again
                const up = { patientUuid, file, caption: `${prefix}: ${what}`, visitUuid: visit.data?.uuid };
                const res = await uploadLook.run({ post: () => uploadAttachment(up), lookup: (since) => findSavedAttachment(up, since) }, up.caption);
                refresh();
                outcome.on(spot).announce(res.outcome, false, t('resultUploaded', 'Result added. It is under Result files.'));
              }),
            }
          : undefined
      }
    />
  );
}
