/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from '../utils/i18n';
import { useConfig } from '@openmrs/esm-framework';
import { useNavigate } from 'react-router-dom';
import { usePatient, useSession } from '../utils/server-text';
import type { AgenticConfig } from '../config-schema';
import type { BannerPatient } from '../components/patient-banner-compact.component';
import { displayName } from '../components/patient-banner-compact.component';
import { EmptyLine, SectionError } from '../components/section.component';
import { ListCapNotice } from '../components/paging-notes.component';
import { List, ListRow, Section, SkeletonList } from '../kit/collections.component';
import AppShell from '../shell/app-shell.component';
import PatientHeader from '../screens/patient-header.component';
import { type ActiveVisit, useActiveVisit } from '../resources/patient-summary.resource';
import type { PagedResult } from '../resources/paging';
import { type MedicineRow, collapseRepeats, useMedicineHistory } from '../resources/medicines-history.resource';
import { type PrefillMode, discontinueOrder, dosingLine, prefillPath, tidyOrderText } from '../resources/orders.resource';
import { Alert, AlertBadge } from '../components/alert.component';
import { Button } from '../kit/primitives.component';
import { PlusIcon } from '../shell/icons.component';
import { useShowButton } from '../shell/buttons';
import { OrderText, useOrderBlocker } from './chart-lists.component';
import { StopMedicineSheet } from '../patient-summary/medications-section.component';
import { useAssistantDraftEvent } from '../assistant/use-assistant-draft';
import { useOnline } from '../hooks/useOnline';
import { useRevalidatePatient } from '../resources/revalidate';
import { showToast } from '../kit/overlays.component';
import { formatDisplayDate } from '../utils/format';

export interface MedicinesViewProps {
  patientUuid: string;
  patient?: BannerPatient;
  patientLoading?: boolean;
  activeVisit?: ActiveVisit | null;
  medicines: PagedResult<Array<MedicineRow>>;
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
  onRenew,
  onChangeDose,
  onOrderAgain,
  onAdd,
  onStop,
  stopBlocked,
  assistantFocus,
}: MedicinesViewProps) {
  const { t } = useTranslation();
  const rows = medicines.data ?? [];
  const [stopping, setStopping] = useState<MedicineRow | null>(null);
  const [stopFromAssistant, setStopFromAssistant] = useState(false);
  // Stopped here: "Stopped" without a Stop button until the list reloads (no second discontinue, BUG-0001)
  const [stoppedIds, setStoppedIds] = useState<Array<string>>([]);
  const [focusIds, setFocusIds] = useState<Array<string>>([]);
  const [focusNote, setFocusNote] = useState<{ kind: 'none' | 'many' | 'noStop'; name: string } | null>(null);
  const handled = useRef(0);
  useEffect(() => {
    if (!assistantFocus || handled.current === assistantFocus.seq || !medicines.data) {
      return;
    }
    handled.current = assistantFocus.seq;
    const hits = matchMedicine(medicines.data, assistantFocus).filter((m) => !stoppedIds.includes(m.uuid));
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
    const stopped = stoppedIds.includes(m.uuid);
    const focused = focusIds.includes(m.uuid);
    const live = !m.past && !stopped;
    const actions = (
      <>
        {focused ? <AlertBadge level="info">{t('fromAssistant', 'From Assistant')}</AlertBadge> : null}
        {stopped ? <AlertBadge level="neutral">{t('orderStoppedWord', 'Stopped')}</AlertBadge> : null}
        {m.times && m.times > 1 ? <AlertBadge level="neutral">{t('timesN', '×{{count}}', { count: m.times })}</AlertBadge> : null}
        {live && onRenew ? (
          <Button variant="ghost" size="sm" onClick={() => onRenew(m)} aria-label={t('renewNamed', 'Renew {{name}}', name)}>
            {t('renew', 'Renew')}
          </Button>
        ) : null}
        {live && onChangeDose ? (
          <Button variant="ghost" size="sm" onClick={() => onChangeDose(m)} aria-label={t('changeDoseNamed', 'Change dose of {{name}}', name)}>
            {t('changeDose', 'Change dose')}
          </Button>
        ) : null}
        {live && onStop ? (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setStopFromAssistant(false);
              setStopping(m);
            }}
            aria-haspopup="dialog"
            aria-label={t('stopMedicineNamed', 'Stop {{name}}', name)}
          >
            {t('stop', 'Stop')}
          </Button>
        ) : null}
        {m.past && onOrderAgain ? (
          <Button variant="ghost" size="sm" onClick={() => onOrderAgain(m)} aria-label={t('orderAgainNamed', 'Order {{name}} again', name)}>
            {t('orderAgain', 'Order again')}
          </Button>
        ) : null}
      </>
    );
    const hasActions = Boolean(focused || stopped || (m.times && m.times > 1) || (live && (onRenew || onChangeDose || onStop)) || (m.past && onOrderAgain));
    return (
      <ListRow
        key={m.uuid}
        id={m.past ? undefined : `amrs-med-${m.uuid}`}
        highlight={focused}
        title={m.name}
        subtitle={<OrderText line={line} instructions={instructions} meta={m.orderer ? t('orderedByName', 'Ordered by {{name}}', { name: m.orderer, interpolation: { escapeValue: false } }) : undefined} />}
        end={endWord}
        extra={hasActions ? actions : undefined}
        ariaLabel={[focused ? t('fromAssistant', 'From Assistant') : '', m.name, line, instructions, endWord, stopped ? t('orderStoppedWord', 'Stopped') : '', m.times && m.times > 1 ? t('timesSpoken', '{{count}} times', { count: m.times }) : '']
          .filter(Boolean)
          .join(', ')}
      />
    );
  };

  let body: React.ReactNode;
  if (medicines.error) {
    body = <SectionError blocking message={t('medicinesFailed', "Medicines didn't load. Try again.")} onRetry={medicines.retry} />;
  } else if (!medicines.data) {
    body = <SkeletonList rows={4} label={t('loadingMedicines', 'Loading medicines')} />;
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
        <Section title={t('activeMedicines', 'Active medicines')} meta={String(active.length)}>
          {active.length ? <List label={t('activeMedicines', 'Active medicines')}>{active.map(row)}</List> : <EmptyLine>{t('noActiveMedicines', 'No active medicines.')}</EmptyLine>}
        </Section>
        <Section title={t('pastMedicines', 'Past medicines')} meta={String(past.length)}>
          {past.length ? <List label={t('pastMedicines', 'Past medicines')}>{past.map(row)}</List> : <EmptyLine>{t('noPastMedicines', 'No past medicines.')}</EmptyLine>}
        </Section>
        <ListCapNotice page={medicines.page} onRetry={medicines.retry} what={t('medicinesWord', 'medicines')} />
      </>
    );
  }
  return (
    <AppShell
      title={t('medicines', 'Medicines')}
      crumb={patient ? displayName(patient) : ''}
      back={{ label: t('backToSummary', 'Back to summary'), to: `/patient/${encodeURIComponent(patientUuid)}/summary` }}
      fab={
        onAdd && rows.length ? (
          <Button variant="primary" size="lg" onClick={onAdd}>
            <PlusIcon />
            {t('addMedicine', 'Add medicine')}
          </Button>
        ) : undefined
      }
    >
      <PatientHeader patientUuid={patientUuid} patient={patient} isLoading={patientLoading} visit={activeVisit} />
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
      {body}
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
  const revalidate = useRevalidatePatient();
  const { patient, isLoading } = usePatient(patientUuid);
  const visit = useActiveVisit(patientUuid);
  const providerUuid = session?.currentProvider?.uuid;
  const orderBlocked = useOrderBlocker(visit.data === undefined ? undefined : (visit.data?.uuid ?? null), providerUuid);
  const p = patient as { deceasedBoolean?: boolean; deceasedDateTime?: string } | undefined;
  const deceased = Boolean(p?.deceasedBoolean || p?.deceasedDateTime);
  const canOrder = show('order.new') && !deceased;
  const open = (mode: PrefillMode) => (m: MedicineRow) => navigate(prefillPath(patientUuid, mode, m.uuid));
  const ev = useAssistantDraftEvent();
  const mc = ev?.draft.medChange;
  return (
    <MedicinesView
      patientUuid={patientUuid}
      patient={patient as BannerPatient | undefined}
      patientLoading={isLoading}
      activeVisit={visit.data}
      assistantFocus={mc && typeof mc.name === 'string' ? { name: mc.name, orderUuid: mc.orderUuid, change: mc.change, seq: ev.seq } : undefined}
      onStop={
        deceased || !show('medicine.stop')
          ? undefined
          : async (m, reason) => {
              // same discontinue flow as the summary's Stop (TASK-0022): ONE encounter, from the confirm tap only
              await discontinueOrder(
                { patientUuid, visitUuid: visit.data!.uuid, providerUuid: providerUuid!, locationUuid: session?.sessionLocation?.uuid, cfg: config.orders },
                m.uuid,
                reason,
              );
              await revalidate(patientUuid);
              showToast(t('medicineStopped', 'Medicine stopped.'));
            }
      }
      stopBlocked={!online ? t('offlineStop', 'Offline. Connect to stop an order.') : orderBlocked}
      medicines={useMedicineHistory(patientUuid, config.orders?.careSettingUuid ?? '', config.orders?.drugOrderTypeUuid ?? '', config.paging?.listMaxPages)}
      onRenew={canOrder ? open('renew') : undefined}
      onChangeDose={canOrder ? open('change') : undefined}
      onOrderAgain={canOrder ? open('again') : undefined}
      onAdd={canOrder && show('medicine.add') ? () => navigate(`/patient/${encodeURIComponent(patientUuid)}/orders/new?kind=drug`) : undefined}
    />
  );
}
