/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useRef, useState } from 'react';
import { useEnded } from '../resources/list-currency';
import { useNone } from '../hooks/useNone';
import { useTranslation } from '../utils/i18n';
import { useConfig } from '@openmrs/esm-framework';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { usePatient, useSession } from '../utils/server-text';
import type { AgenticConfig } from '../config-schema';
import type { BannerPatient } from '../components/patient-banner-compact.component';
import { displayName } from '../components/patient-banner-compact.component';
import { EmptyLine, EmptyNote, SectionError } from '../components/section.component';
import { ListCapNotice } from '../components/paging-notes.component';
import { List, ListRow, Section, Segmented, SkeletonList } from '../kit/collections.component';
import AppShell from '../shell/app-shell.component';
import PatientHeader from '../screens/patient-header.component';
import { type ActiveVisit, useActiveVisit } from '../resources/patient-summary.resource';
import type { PagedResult } from '../resources/paging';
import { type MedicineRow, collapseRepeats, useMedicineHistory, withInpatient } from '../resources/medicines-history.resource';
import { type PrefillMode, dosingLine, prefillPath, tidyOrderText } from '../resources/orders.resource';
import { Alert, AlertBadge } from '../components/alert.component';
import { Button } from '../kit/primitives.component';
import { PlusIcon } from '../shell/icons.component';
import { useShowButton } from '../shell/buttons';
import { OrderText } from './chart-lists.component';
import { useOrderBlocker } from './order-blocker';
import { MedicineActionsSheet, StopMedicineSheet, useMedicineStopRequest } from '../patient-summary/medications-section.component';
import { type OrderAckFeature, OrderAckLines, useOrderAckFeature } from '../components/order-ack.component';
import { type RequestStopFeature, useRequestStopFeature } from './use-stop-order';
import { OverflowMenuVertical } from '@carbon/react/icons';
import { useAssistantDraftEvent } from '../assistant/use-assistant-draft';
import { useOnline } from '../hooks/useOnline';
import { useStopOrder } from './use-stop-order';
import { showToast } from '../kit/overlays.component';
import { formatDisplayDate } from '../utils/format';
import styles from './chart.scss';
import { ForThePatientButton, PatientInstructionsSheet } from './patient-instructions.component';
import { MedReviewStrip } from './med-review-strip.component';
import { MedicinesDue, useMarFeature } from './medicines-due.component';

export interface MedicinesViewProps {
  patientUuid: string;
  patient?: BannerPatient;
  patientLoading?: boolean;
  activeVisit?: ActiveVisit | null;
  medicines: PagedResult<Array<MedicineRow>>;
  /** BUG-0353: drug orders of the inpatient care setting (listed, no actions). Absent = not read. */
  inpatient?: PagedResult<Array<MedicineRow>>;
  /** TASK-0036 #3/#7: renew / change dose of an active medicine, order a past one again (open New order prefilled). */
  onRenew?: (m: MedicineRow) => void;
  onChangeDose?: (m: MedicineRow) => void;
  onOrderAgain?: (m: MedicineRow) => void;
  /** "Add medicine" (medicine.add): New order on the Meds tab. */
  onAdd?: () => void;
  /** TASK-0037: stop one active medicine (the confirm sheet's "Stop medicine" tap = the ONE write). Absent = no Stop. */
  onStop?: (m: MedicineRow, reason: string) => Promise<void>;
  /** Why stopping is not possible right now (offline, no visit, no provider record); shown in the sheet. */
  stopBlocked?: string;
  /**
   * TASK-0037: the chart assistant pointed at a medicine ("stop the metformin"): the row is highlighted and scrolled to;
   * for a stop, its Stop confirm opens. Nothing is stopped until the clinician taps Stop medicine.
   */
  assistantFocus?: { name: string; orderUuid?: string; change: 'renew' | 'change_dose' | 'stop'; seq: number };
  /**
   * TASK-0074: the "Due" segment (doses to give, chart/medicines-due.component.tsx). `defaultDue`: open on Due (a
   * persona that records doses, or ?view=due from the ward / Tasks). Absent = the module is not there: no segment.
   */
  due?: { defaultDue: boolean; node: React.ReactNode };
  /** TASK-0080b: read-only "Acknowledged by …" lines on active rows (as chart Orders). Absent = none. */
  ack?: OrderAckFeature;
  /** TASK-0079b: the nurse's Request stop in the row's ⋮ sheet (as chart Orders). Ignored with `onStop` (never both). */
  requestStop?: RequestStopFeature;
  online?: boolean;
}

/** Active rows the assistant meant: the bound order first, else by name (exact, then the name inside the row's name). */
export function matchMedicine(rows: Array<MedicineRow>, want: { name: string; orderUuid?: string }): Array<MedicineRow> {
  const active = rows.filter((m) => !m.past);
  if (want.orderUuid) {
    const byId = active.filter((m) => m.uuid === want.orderUuid);
    if (byId.length) {
      return byId;
    }
  }
  const w = want.name.trim().toLowerCase();
  if (!w) {
    return [];
  }
  const exact = active.filter((m) => m.name.trim().toLowerCase() === w);
  return exact.length ? exact : active.filter((m) => m.name.toLowerCase().includes(w));
}

/**
 * Medicines (TASK-0026 P5; desktop "Medications"): active, then past (stopped or ended), with dose text and dates.
 * TASK-0036: readable dosing line, instructions on their own line; Renew / Change dose on active rows and Order again
 * on past rows open the order form prefilled (nothing is written until Sign). Identical past repeats collapse ("×2").
 */
export function MedicinesView({
  patientUuid,
  patient,
  patientLoading,
  activeVisit,
  medicines,
  inpatient,
  onRenew,
  onChangeDose,
  onOrderAgain,
  onAdd,
  onStop,
  stopBlocked,
  assistantFocus,
  due,
  ack,
  requestStop,
  online = true,
}: MedicinesViewProps) {
  const { t } = useTranslation();
  const none = useNone(); // BUG-0496
  const ask = useMedicineStopRequest(onStop ? undefined : requestStop, online);
  const rows = withInpatient(medicines.data ?? [], inpatient?.data);
  // TASK-0074: Due · All medicines. The first choice follows `defaultDue` once the segment appears; then the user's.
  const [segment, setSegment] = useState<'due' | 'all' | null>(null);
  const view: 'due' | 'all' = due ? (segment ?? (due.defaultDue && !assistantFocus ? 'due' : 'all')) : 'all';
  const [stopping, setStopping] = useState<MedicineRow | null>(null);
  // TASK-0038 #8: Change dose and Stop sit in the shared ⋮ sheet (as on the summary); Renew stays on the row
  const [acting, setActing] = useState<MedicineRow | null>(null);
  const [patientCopy, setPatientCopy] = useState(false);
  const [stopFromAssistant, setStopFromAssistant] = useState(false);
  // Stopped here: "Stopped" without a Stop button until the list reloads (no second discontinue, BUG-0001)
  const [stoppedIds, setStoppedIds] = useState<Array<string>>([]);
  const ended = useEnded(medicines.readAt); // BUG-0478
  const [focusIds, setFocusIds] = useState<Array<string>>([]);
  const [focusNote, setFocusNote] = useState<{ kind: 'none' | 'many' | 'noStop'; name: string } | null>(null);
  const handled = useRef(0);
  useEffect(() => {
    if (!assistantFocus || handled.current === assistantFocus.seq || !medicines.data) {
      return;
    }
    handled.current = assistantFocus.seq;
    const hits = matchMedicine(medicines.data, assistantFocus).filter((m) => !stoppedIds.includes(m.uuid) && !ended(m.uuid));
    setFocusIds(hits.map((m) => m.uuid));
    const stop = assistantFocus.change === 'stop';
    setFocusNote(!hits.length ? { kind: 'none', name: assistantFocus.name } : hits.length > 1 ? { kind: 'many', name: assistantFocus.name } : stop && !onStop ? { kind: 'noStop', name: hits[0].name } : null);
    if (hits.length) {
      const el = document.getElementById(`amrs-med-${hits[0].uuid}`);
      if (el && typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ block: 'center' });
      }
    }
    if (hits.length === 1 && stop && onStop) {
      setStopFromAssistant(true);
      setStopping(hits[0]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per assistant draft, when the list is there
  }, [assistantFocus?.seq, medicines.data]);
  const asNeeded = t('asNeededShort', 'as needed');
  const lineOf = (m: MedicineRow) => (m.dosing && m.dosing.dose !== undefined ? dosingLine(m.dosing, asNeeded) : (tidyOrderText(m.detail) ?? ''));
  const active = rows.filter((m) => !m.past);
  const past = collapseRepeats(
    rows.filter((m) => m.past),
    lineOf,
  );
  const row = (m: MedicineRow & { times?: number }) => {
    const instructions = m.dosing?.instructions ?? m.instructions;
    const line = m.dosing ? lineOf(m) : instructions ? lineOf(m).replace(` ${instructions}`, '').trim() : lineOf(m);
    const endWord = m.past
      ? m.replaced
        ? t('replacedOnDate', 'Replaced {{date}}', { date: formatDisplayDate(m.ended) })
        : m.stopped
          ? t('stoppedOn', 'Stopped {{date}}', { date: formatDisplayDate(m.stopped) })
          : t('endedOn', 'Ended {{date}}', { date: formatDisplayDate(m.ended) })
      : m.activated
        ? t('medStartedOn', 'Started {{date}}', { date: formatDisplayDate(m.activated) })
        : undefined;
    const name = { name: m.name, interpolation: { escapeValue: false } };
    const stopped = stoppedIds.includes(m.uuid) || Boolean(ended(m.uuid));
    const focused = focusIds.includes(m.uuid);
    const live = !m.past && !stopped && !m.inpatient;
    const askable = live && ask.canAsk(m.uuid);
    const asked = live ? ask.askedFor(m.uuid) : undefined;
    const actions = (
      <>
        {focused ? <AlertBadge level="info">{t('fromAssistant', 'From Assistant')}</AlertBadge> : null}
        {stopped ? <AlertBadge level="neutral">{t('orderStoppedWord', 'Stopped')}</AlertBadge> : null}
        {live && onRenew ? (
          <Button variant="ghost" size="sm" onClick={() => onRenew(m)} aria-label={t('renewNamed', 'Renew {{name}}', name)}>
            {t('renew', 'Renew')}
          </Button>
        ) : null}
        {live && (onChangeDose || onStop || askable) ? (
          <Button
            variant="ghost"
            iconOnly
            onClick={() => setActing(m)}
            aria-haspopup="dialog"
            aria-label={t('medicineActionsNamed', 'Actions for {{name}}', name)}
          >
            <OverflowMenuVertical size={20} aria-hidden="true" />
          </Button>
        ) : null}
        {m.past && !m.inpatient && onOrderAgain ? (
          <Button variant="ghost" size="sm" onClick={() => onOrderAgain(m)} aria-label={t('orderAgainNamed', 'Order {{name}} again', name)}>
            {t('orderAgain', 'Order again')}
          </Button>
        ) : null}
      </>
    );
    const hasActions = Boolean(focused || stopped || (live && (onRenew || onChangeDose || onStop || askable)) || (m.past && !m.inpatient && onOrderAgain));
    // TASK-0038 #13: repeats are meta text, not a dashed badge
    const ordered = m.times && m.times > 1 ? t('orderedNTimes', 'Ordered {{count}} times', { count: m.times }) : undefined;
    const by = m.orderer ? t('orderedByName', 'Ordered by {{name}}', { name: m.orderer, interpolation: { escapeValue: false } }) : undefined;
    return (
      <ListRow
        key={m.uuid}
        id={m.past ? undefined : `amrs-med-${m.uuid}`}
        highlight={focused}
        title={m.name}
        subtitle={
          <>
            <OrderText line={line} instructions={instructions} meta={[m.inpatient ? t('inpatientOrder', 'Inpatient order') : '', ordered, by].filter(Boolean).join(' · ') || undefined} />
            {/* TASK-0080b: active rows only (past orders ask nothing); renders nothing when none */}
            {ack && !m.past ? <OrderAckLines feature={ack} orderUuid={m.uuid} /> : null}
            {live ? ask.lineFor(m.uuid) : null}
          </>
        }
        end={endWord}
        extra={hasActions ? actions : undefined}
        ariaLabel={[focused ? t('fromAssistant', 'From Assistant') : '', m.name, line, instructions, endWord, m.inpatient ? t('inpatientOrder', 'Inpatient order') : '', stopped ? t('orderStoppedWord', 'Stopped') : '', ordered ?? '', asked ? ask.text(asked) : '']
          .filter(Boolean)
          .join(', ')}
      />
    );
  };

  let body: React.ReactNode;
  if (medicines.error) {
    body = <SectionError blocking message={t('medicinesFailed', "Medicines didn't load. Try again.")} onRetry={medicines.retry} error={medicines.error} />;
  } else if (!medicines.data || (!rows.length && inpatient && !inpatient.data && !inpatient.error)) {
    body = <SkeletonList rows={4} label={t('loadingMedicines', 'Loading medicines')} />;
  } else if (!rows.length && inpatient?.error) {
    body = null; // the notice above says what is missing; "none ordered" is not known
  } else if (!rows.length) {
    body = (
      <EmptyLine
        action={
          onAdd ? (
            <Button variant="moss" onClick={onAdd}>
              {t('addMedicine', 'Add medicine')}
            </Button>
          ) : undefined
        }
      >
        {t('noMedicinesEver', 'No medicines ordered for this patient.')}
      </EmptyLine>
    );
  } else {
    body = (
      <>
        <Section title={t('activeMedicines', 'Active medicines')} meta={none.count(active.length)}>
          {active.length ? <List label={t('activeMedicines', 'Active medicines')}>{active.map(row)}</List> : inpatient?.error ? null : <EmptyNote>{t('noActiveMedicines', 'No active medicines.')}</EmptyNote>}
          {active.some((m) => m.inpatient) && (onRenew || onChangeDose || onStop) ? (
            <EmptyNote always>{t('inpatientReadOnly', "Inpatient orders are shown to read. They can't be renewed, changed or stopped here.")}</EmptyNote>
          ) : null}
        </Section>
        <Section title={t('pastMedicines', 'Past medicines')} meta={none.count(past.length)}>
          {past.length ? <List label={t('pastMedicines', 'Past medicines')}>{past.map(row)}</List> : <EmptyNote>{t('noPastMedicines', 'No past medicines.')}</EmptyNote>}
        </Section>
        <ListCapNotice page={medicines.page} onRetry={medicines.retry} what={t('medicinesWord', 'medicines')} />
        {inpatient ? <ListCapNotice page={inpatient.page} onRetry={inpatient.retry} what={t('inpatientMedicinesWord', 'inpatient medicines')} /> : null}
      </>
    );
  }
  return (
    <AppShell
      title={t('medicines', 'Medicines')}
      crumb={patient ? displayName(patient) : ''}
      back={{ label: t('backToSummary', 'Back to summary'), to: `/patient/${encodeURIComponent(patientUuid)}/summary` }}
      fab={
        onAdd && rows.length && view === 'all' ? (
          <Button variant="primary" size="lg" onClick={onAdd}>
            <PlusIcon />
            {t('addMedicine', 'Add medicine')}
          </Button>
        ) : undefined
      }
    >
      <PatientHeader patientUuid={patientUuid} patient={patient} isLoading={patientLoading} visit={activeVisit} />
      {due ? (
        <Segmented<'due' | 'all'>
          label={t('medicinesView', 'Medicines view')}
          value={view}
          onChange={setSegment}
          options={[
            { key: 'due', label: t('marDueTab', 'Due') },
            { key: 'all', label: t('marAllMedicines', 'All medicines') },
          ]}
        />
      ) : null}
      {view === 'due' && due ? due.node : null}
      {view === 'all' ? (
      <>
      {focusNote ? (
        <Alert
          level={focusNote.kind === 'none' ? 'warning' : 'info'}
          role="status"
          onDismiss={() => setFocusNote(null)}
          title={
            focusNote.kind === 'none'
              ? t('assistNoActiveMed', 'No active medicine matches "{{name}}". Find it in the list below.', { name: focusNote.name, interpolation: { escapeValue: false } })
              : focusNote.kind === 'many'
                ? t('assistManyActiveMeds', 'More than one active medicine matches "{{name}}". Choose the right one below.', { name: focusNote.name, interpolation: { escapeValue: false } })
                : t('assistNoStopAccess', "{{name}} is marked below. You can't stop medicines here. Ask the prescriber.", { name: focusNote.name, interpolation: { escapeValue: false } })
          }
        />
      ) : null}
      {/* TASK-0041 #5: "Medicines reviewed by … today" + Review medicines (visit open) */}
      <MedReviewStrip
        patientUuid={patientUuid}
        onChangeDose={
          onChangeDose
            ? (id) => {
                const m = rows.find((r) => r.uuid === id);
                if (m) {
                  onChangeDose(m);
                }
              }
            : undefined
        }
      />
      {active.some((m) => !m.inpatient) ? (
        <div className={styles.patientCopy}>
          <ForThePatientButton onClick={() => setPatientCopy(true)} />
        </div>
      ) : null}
      {inpatient?.error && medicines.data ? (
        <SectionError message={t('inpatientMedicinesFailed', "Inpatient orders didn't load, so medicines may be missing here. Try again.")} onRetry={inpatient.retry} error={inpatient.error} />
      ) : null}
      {body}
      </>
      ) : null}
      <PatientInstructionsSheet open={patientCopy} onClose={() => setPatientCopy(false)} patientUuid={patientUuid} patient={patient} />
      {onChangeDose || onStop || ask.on ? (
        <MedicineActionsSheet<MedicineRow>
          med={acting}
          line={acting ? lineOf(acting) : undefined}
          onClose={() => setActing(null)}
          onChange={onChangeDose}
          onStop={
            onStop
              ? (m) => {
                  setActing(null);
                  setStopFromAssistant(false);
                  setStopping(m);
                }
              : undefined
          }
          onRequestStop={
            acting && ask.canAsk(acting.uuid)
              ? (m) => {
                  setActing(null);
                  ask.ask({ uuid: m.uuid, name: m.name, line: lineOf(m) });
                }
              : undefined
          }
        />
      ) : null}
      {ask.sheet}
      {onStop ? (
        <StopMedicineSheet<MedicineRow & { line?: string }>
          med={stopping ? { ...stopping, line: lineOf(stopping) } : null}
          fromAssistant={stopFromAssistant}
          onClose={() => setStopping(null)}
          blocked={stopBlocked}
          onStop={async (m, reason) => {
            await onStop(m, reason);
            setStoppedIds((ids) => [...ids, m.uuid]);
            setFocusIds([]);
          }}
        />
      ) : null}
    </AppShell>
  );
}

export default function MedicinesScreen({ patientUuid }: { patientUuid: string }) {
  const { t } = useTranslation();
  const config = useConfig<AgenticConfig>();
  const navigate = useNavigate();
  const show = useShowButton();
  const session = useSession();
  const online = useOnline();
  const { patient, isLoading } = usePatient(patientUuid);
  const visit = useActiveVisit(patientUuid);
  const providerUuid = session?.currentProvider?.uuid;
  const orderBlocked = useOrderBlocker(visit.data === undefined ? undefined : (visit.data?.uuid ?? null), providerUuid);
  const stopOrder = useStopOrder(patientUuid, visit.data?.uuid);
  const p = patient as { deceasedBoolean?: boolean; deceasedDateTime?: string } | undefined;
  const deceased = Boolean(p?.deceasedBoolean || p?.deceasedDateTime);
  const canOrder = show('order.new') && !deceased;
  const open = (mode: PrefillMode) => (m: MedicineRow) => navigate(prefillPath(patientUuid, mode, m.uuid));
  const ev = useAssistantDraftEvent();
  const mc = ev?.draft.medChange;
  // TASK-0074: Medicines › Due (hidden on a 404 from an older module, or without the read privileges)
  const mar = useMarFeature(patientUuid);
  const [params] = useSearchParams();
  const outpatientUuid = config.orders?.careSettingUuid ?? '';
  const inpatientUuid = config.orders?.inpatientCareSettingUuid ?? '';
  const readInpatient = Boolean(inpatientUuid) && inpatientUuid !== outpatientUuid;
  const inpatient = useMedicineHistory(readInpatient ? patientUuid : '', inpatientUuid, config.orders?.drugOrderTypeUuid ?? '', config.paging?.listMaxPages);
  // TASK-0080b / TASK-0079b: the chart Orders features (same probes, same SWR keys, same gating)
  const ack = useOrderAckFeature({ read: true });
  const directStop = !deceased && show('medicine.stop');
  const requestStop = useRequestStopFeature(deceased || directStop ? '' : patientUuid, visit.data === undefined ? undefined : (visit.data?.uuid ?? null));
  return (
    <MedicinesView
      ack={ack.read ? ack : undefined}
      requestStop={deceased || directStop ? undefined : requestStop}
      online={online}
      due={
        mar.shown
          ? {
              defaultDue: mar.canRecord || params.get('view') === 'due',
              node: <MedicinesDue patientUuid={patientUuid} patient={patient as BannerPatient | undefined} visit={visit.data} feature={mar} online={online} />,
            }
          : undefined
      }
      patientUuid={patientUuid}
      patient={patient as BannerPatient | undefined}
      patientLoading={isLoading}
      activeVisit={visit.data}
      assistantFocus={mc && typeof mc.name === 'string' ? { name: mc.name, orderUuid: mc.orderUuid, change: mc.change, seq: ev.seq } : undefined}
      onStop={
        deceased || !show('medicine.stop')
          ? undefined
          : async (m, reason) => {
              // BUG-0260: the one stop flow (chart/use-stop-order.ts), shared with the Summary and Orders
              await stopOrder(m.uuid, reason, t('medicineStopped', 'Medicine stopped.'));
            }
      }
      stopBlocked={!online ? t('offlineStop', 'Offline. Connect to stop an order.') : orderBlocked}
      medicines={useMedicineHistory(patientUuid, outpatientUuid, config.orders?.drugOrderTypeUuid ?? '', config.paging?.listMaxPages)}
      inpatient={readInpatient && config.orders?.drugOrderTypeUuid ? inpatient : undefined}
      onRenew={canOrder ? open('renew') : undefined}
      onChangeDose={canOrder ? open('change') : undefined}
      onOrderAgain={canOrder ? open('again') : undefined}
      onAdd={canOrder && show('medicine.add') ? () => navigate(`/patient/${encodeURIComponent(patientUuid)}/orders/new?kind=drug`) : undefined}
    />
  );
}
