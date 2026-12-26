/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useRef, useState } from 'react';
import { useNone } from '../hooks/useNone';
import { rowInList, useRowFromUrl } from '../hooks/useRowFromUrl';
import { LeaveButton } from '../components/leave-button.component';
import { useTranslation } from '../utils/i18n';
import { useNavigate } from 'react-router-dom';
import { useConfig } from '@openmrs/esm-framework';
import { useSession } from '../utils/server-text';
import type { AgenticConfig } from '../config-schema';
import { Alert, AlertBadge } from '../components/alert.component';
import { EmptyLine, SectionError } from '../components/section.component';
import { ListCapNotice } from '../components/paging-notes.component';
import { Button, kitStyles } from '../kit/primitives.component';
import { ChipFilter, ChoiceList, Field, List, ListRow, SkeletonList, SwitchRow } from '../kit/collections.component';
import { Sheet, showToast } from '../kit/overlays.component';
import { useOnline } from '../hooks/useOnline';
import AppShell from '../shell/app-shell.component';
import { useShowButton } from '../shell/buttons';
import type { PagedResult } from '../resources/paging';
import { ALLERGIES_STAY, useRevalidatePatient } from '../resources/revalidate';
import { type RowWait, markRowSaved, rowKey, rowWait, useWriteClock } from '../resources/list-currency';
import { RowWaitBadge, RowWaitNotice } from '../components/row-wait.component';
import { ClientUuidError } from '../utils/client-uuid';
import { IntoView } from '../components/not-confirmed.component';
import { useItemRun } from '../hooks/useItemRun';
import { type SaveSpot, useSaveSpot } from '../hooks/useSaveSpot';
import { type AllergyStatus, useAllergyStatus } from '../resources/allergies.resource';
import { type AllergyItem, useAllergies } from '../resources/patient-summary.resource';
import {
  type CodeOption,
  type DispenseDraft,
  type DispenseProblem,
  type DispenseResult,
  type DispenseStatus,
  type Prescription,
  FulfillerStatusNotSaved,
  RxChanged,
  canDispense,
  dispenseProblems,
  fullySupplied,
  leftToSupply,
  suggestedQuantity,
  missingStatus,
  readPrescription,
  rxChanged,
  saveDispense,
  saveStatusChange,
  setFulfillerStatus,
  stillAsShown,
  useDispensingWorklist,
  useSubstitutes,
  useValueSet,
} from '../resources/dispensing.resource';
import { OfflineNote, type SaveError, SaveErrorAlert, toSaveError } from '../patient-summary/edit-common';
import { formatClinicalDateTime } from '../utils/format';
import { isForbidden } from '../utils/errors';
import { useAppAccess } from '../shell/app-access';
import editStyles from '../patient-summary/summary-edit.scss';
import { DispenseAckWarning, type OrderAckFeature, OrderAckControl, useOrderAckFeature } from '../components/order-ack.component';
import { usePendingSet } from '../resources/order-ack.resource';

/**
 * TASK-0066 (PERSONAS.md §7): pharmacist verification = Acknowledge in the pharmacist scope. Rows waiting to be dispensed
 * get Acknowledge from the pharmacist pending list (one request); the sheet warns while the order is not verified (a
 * warning, never a block).
 */
export interface DispenseAck {
  feature: OrderAckFeature;
  pending?: Set<string>;
}
const ackable = (status: DispenseStatus) => status === 'toDispense' || status === 'paused';

type Loaded<T> = { data?: T; error?: Error; isLoading: boolean; retry: () => void; updating?: boolean; behind?: boolean };

export interface DispensingHooks {
  useAllergies: (patientUuid: string) => Loaded<Array<AllergyItem>>;
  /** BUG-0351: tells "none known" from "never asked" when the list is empty. */
  useAllergyStatus?: (patientUuid: string) => Loaded<AllergyStatus>;
  useValueSet: (uuid: string | undefined) => Loaded<Array<CodeOption>>;
  useSubstitutes: (medicationRef: string | undefined) => Loaded<Array<CodeOption>>;
}

export interface DispensingValueSets {
  pauseReason: string;
  closeReason: string;
  substitutionType: string;
  substitutionReason: string;
}

type Mode = 'view' | 'dispense' | 'pause' | 'close';

const qty = (q?: { value?: number; unit?: string }) => (q?.value !== undefined ? `${q.value} ${q.unit ?? ''}`.trim() : '');

export function useDispenseStatusWord() {
  const { t } = useTranslation();
  return (s: DispenseStatus) =>
    ({
      toDispense: t('dispToDispense', 'To dispense'),
      dispensed: t('dispDispensed', 'Dispensed'),
      paused: t('dispPaused', 'Paused'),
      closed: t('dispClosed', 'Closed'),
    })[s];
}

/** BUG-0510: what was saved without its second step. */
function useUnfinishedWord() {
  const { t } = useTranslation();
  return (code: 'ON_HOLD' | 'DECLINED' | null) =>
    code === 'ON_HOLD'
      ? t('dispUnfinishedPause', 'The pause was saved, but not finished.')
      : code === 'DECLINED'
        ? t('dispUnfinishedClose', 'The closing was saved, but not finished. Do not dispense it.')
        : t('dispUnfinishedDispense', 'The last dispense was saved, but not finished.');
}

// ---------------- safety: allergies, always shown on the prescription ----------------

/** The reply to a dispense, pause or close was lost: it may be saved. It is never sent again from the old row. */
export class MaybeSaved extends Error {}

function AllergyLine({ allergies, status }: { allergies: Loaded<Array<AllergyItem>>; status?: Loaded<AllergyStatus> }) {
  const { t } = useTranslation();
  if (allergies.error && isForbidden(allergies.error)) {
    // L-12: the server refused the allergy read; retrying cannot help, so no Try again. Safety: say what to do.
    return (
      <Alert
        level="warning"
        role="status"
        title={t('dispAllergiesForbidden', "You can't see this patient's allergies. Check them before you dispense.")}
      />
    );
  }
  if (allergies.error) {
    return (
      <Alert
        level="warning"
        role="status"
        title={t('dispAllergiesFailed', "Allergies didn't load. Check the patient's allergies before you dispense.")}
        actions={
          <Button variant="moss" onClick={allergies.retry}>
            {t('tryAgain', 'Try again')}
          </Button>
        }
      />
    );
  }
  if (!allergies.data || (!allergies.data.length && (allergies.updating || status?.updating))) {
    return <SkeletonList rows={1} label={t('loadingAllergies', 'Loading allergies')} />;
  }
  if (!allergies.data.length && status) {
    // BUG-0351: an empty list is "none known" only when that was recorded; else say what is open
    if (status.data === 'none') {
      return <Alert level="neutral" role="status" title={t('noKnownAllergies', 'No known allergies')} />;
    }
    if (!status.data && !status.error) {
      return <SkeletonList rows={1} label={t('loadingAllergies', 'Loading allergies')} />;
    }
    return (
      <Alert
        level="warning"
        role="status"
        title={
          status.data === 'unknown'
            ? t('dispAllergiesNotRecorded', 'Allergies not recorded. Ask the patient before you dispense.')
            : t('dispAllergiesUnconfirmed', "Allergies couldn't be checked. Ask the patient before you dispense.")
        }
      />
    );
  }
  if (!allergies.data.length) {
    return <Alert level="neutral" role="status" title={t('dispNoAllergies', 'No allergies recorded.')} />;
  }
  return (
    <Alert
      level="critical"
      role="status"
      title={t('dispAllergies', 'Allergies')}
      actions={
        allergies.behind ? (
          <Button variant="moss" size="sm" onClick={allergies.retry}>
            {t('tryAgain', 'Try again')}
          </Button>
        ) : undefined
      }
    >
      {allergies.data
        .map((a) => [a.allergen, a.reactions.length ? `(${a.reactions.join(', ')})` : ''].filter(Boolean).join(' '))
        .join(' · ')}
      {allergies.behind ? <p style={{ margin: '4px 0 0' }}>{t('allergiesStillLoading', 'Allergies are still loading. There may be more than these.')}</p> : null}
    </Alert>
  );
}

// ---------------- prescription sheet ----------------

function PrescriptionSheet({
  item,
  onClose,
  online,
  can,
  hooks,
  valueSets,
  onDispense,
  onStatusChange,
  onRetryStatus,
  canOpenPatient = true,
  ack,
  wait,
  onRetryList,
  readNow,
}: {
  readNow?: DispensingViewProps['readNow'];
  /** BUG-0447: this prescription's last action is saved and the list is still the old one: no actions. */
  wait?: RowWait;
  onRetryList: () => void;
  ack?: DispenseAck;
  item: Prescription | null;
  canOpenPatient?: boolean;
  onClose: () => void;
  online: boolean;
  can: { dispense: boolean; pause: boolean; close: boolean; substitute: boolean };
  hooks: DispensingHooks;
  valueSets: DispensingValueSets;
  onDispense: (p: Prescription, d: DispenseDraft, say?: SaveSpot['toast']) => Promise<void>;
  onStatusChange: (p: Prescription, kind: 'pause' | 'close', reason: string, say?: SaveSpot['toast']) => Promise<void>;
  onRetryStatus: (p: Prescription, code: 'ON_HOLD' | 'DECLINED' | null, say?: SaveSpot['toast']) => Promise<void>;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const statusWord = useDispenseStatusWord();
  const [picked, setMode] = useState<Mode>('view');
  // the quantity is null until it is typed: then it follows what is left of the prescription (BUG-0570)
  const [form, setDraft] = useState<Omit<DispenseDraft, 'quantity'> & { quantity: string | null }>({ quantity: null, substitute: false });
  const [reason, setReason] = useState<string | undefined>(undefined);
  const [touched, setTouched] = useState(false);
  const { run: runItem, saving } = useItemRun(item?.uuid);
  const unfinished = useUnfinishedWord();
  const atSpot = useSaveSpot();
  const [error, setError] = useState<SaveError | null>(null);
  const [statusPending, setStatusPending] = useState<{ code: 'ON_HOLD' | 'DECLINED' | null } | null>(null);

  useEffect(() => {
    setMode('view');
    setDraft({ quantity: null, substitute: false });
    setReason(undefined);
    setTouched(false);
    setError(null);
    setStatusPending(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reset per order, not when the list refreshes the same order
  }, [item?.uuid]);

  // BUG-0542: the row can be from before another phone closed or gave it: the prescription is read again when it is
  // opened. Its answer stands until the list itself brings a newer one.
  const [now, setNow] = useState<{ over: Prescription['raw']; rx?: Prescription; state: 'asking' | 'ok' | 'failed' } | null>(null);
  const [changed, setChanged] = useState(false);
  const askNow = async (row: Prescription) => {
    if (!readNow || !online) {
      return;
    }
    const over = row.raw;
    setNow({ over, state: 'asking' });
    const rx = await readNow(row).catch(() => undefined);
    setNow((x) => (x?.over === over && x.state === 'asking' ? { over, rx, state: rx ? 'ok' : 'failed' } : x));
    if (rx && rxChanged(row, rx)) {
      onRetryList();
    }
  };
  useEffect(() => {
    setNow(null);
    setChanged(false);
    if (item && !wait) {
      void askNow(item);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per opened prescription, and when the connection is back
  }, [item?.uuid, online]);
  const mine = item && now?.over === item.raw ? now : null;

  const p = mine?.rx ?? item;
  const suggested = p ? suggestedQuantity(p) : undefined;
  const draft: DispenseDraft = { ...form, quantity: form.quantity ?? (suggested === undefined ? '' : String(suggested)) };
  // BUG-0510: the second step of an earlier dispense, pause or close was never sent
  const missing = p && !wait && !statusPending && !saving ? missingStatus(p) : undefined;
  // BUG-0542: a step already open closes when the prescription turns out to be unfinished, closed or all given
  const mode: Mode = p && !saving && !statusPending && (missing || !canDispense(p)) ? 'view' : picked;
  const allergies = hooks.useAllergies(p?.patientUuid ?? '');
  const allergyStatus = hooks.useAllergyStatus?.(p?.patientUuid ?? '');
  const reasons = hooks.useValueSet(mode === 'pause' ? valueSets.pauseReason : mode === 'close' ? valueSets.closeReason : undefined);
  const subs = hooks.useSubstitutes(mode === 'dispense' && draft.substitute ? p?.medicationRef : undefined);
  const subType = hooks.useValueSet(mode === 'dispense' && draft.substitute ? valueSets.substitutionType : undefined);
  const subReason = hooks.useValueSet(mode === 'dispense' && draft.substitute ? valueSets.substitutionReason : undefined);

  const problems: Array<DispenseProblem> = p && mode === 'dispense' ? dispenseProblems(p, draft) : [];
  const has = (k: DispenseProblem) => touched && problems.includes(k);

  // BUG-0450: the answer belongs to this prescription; the sheet may show another patient's by then
  const run = (what: string, write: (say: SaveSpot['toast']) => Promise<void>, typed?: string) => {
    if (!online || !p) {
      return;
    }
    const info = {
      item: `rx:${p.uuid}`,
          what: `${what}: ${p.drug}`,
      patientUuid: p.patientUuid,
      patientName: p.patientName,
      record: rowInList('/dispensing', p.uuid),
      typed,
      tell: (e: unknown) =>
        e instanceof FulfillerStatusNotSaved
          ? { state: 'partly' as const, detail: t('leftDispStatus', 'The prescription status is not updated yet. Open the prescription under Dispensing and check it.') }
          : undefined,
    };
    void runItem(async (stillOpen) => {
    setError(null);
    setChanged(false);
    try {
      await atSpot(info, async (spot) => {
        await write(spot.toast);
        spot.leave(onClose);
      }, stillOpen);
    } catch (e) {
      if (!stillOpen()) {
        return; // said, with the patient's name, on the screen that is open now
      }
      if (e instanceof RxChanged) {
        setNow({ over: item!.raw, rx: e.now, state: 'ok' });
        setMode('view');
        setChanged(true);
      } else if (e instanceof FulfillerStatusNotSaved) {
        setStatusPending({ code: e.code });
      } else if (e instanceof MaybeSaved) {
        setMode('view'); // what was dispensed so far is on this view; the notice says what happened
      } else {
        setError(toSaveError(e));
      }
    }
    });
  };

  const dispense = () => {
    setTouched(true);
    if (!p || problems.length) {
      return;
    }
    run(t('dispDispense', 'Dispense'), (say) => onDispense(p, draft, say), `${t('dispQuantity', 'Quantity to dispense')}: ${draft.quantity} ${p.quantity?.unit ?? ''}`.trim());
  };
  const changeStatus = (kind: 'pause' | 'close') => {
    setTouched(true);
    if (!p || !reason) {
      return;
    }
    run(kind === 'pause' ? t('dispPause', 'Pause') : t('dispCloseRx', 'Close prescription'), (say) => onStatusChange(p, kind, reason, say));
  };

  let footer: React.ReactNode = null;
  if (p && statusPending) {
    footer = (
      <Button variant="primary" onClick={() => run(t('dispUpdateStatus', 'Update status'), (say) => onRetryStatus(p, statusPending.code, say))} disabled={saving || !online}>
        {saving ? t('saving', 'Saving…') : t('dispUpdateStatus', 'Update status')}
      </Button>
    );
  } else if (wait && !saving) {
    footer = null; // BUG-0447: nothing from the old row
  } else if (p && missing) {
    // BUG-0542: first the step that is missing; Dispense comes back when a fresh list shows it is settled
    footer =
      can.dispense || can.pause || can.close ? (
        <Button variant="primary" onClick={() => run(t('dispUpdateStatus', 'Update status'), (say) => onRetryStatus(p, missing.code, say))} disabled={!online}>
          {t('dispUpdateStatus', 'Update status')}
        </Button>
      ) : null;
  } else if (p && mode === 'dispense') {
    footer = (
      <>
        <LeaveButton saving={saving} onLeave={onClose} onClick={() => setMode('view')}>
          {t('back', 'Back')}
        </LeaveButton>
        <Button variant="primary" onClick={dispense} disabled={saving || !online}>
          {saving ? t('saving', 'Saving…') : t('dispDispenseConfirm', 'Dispense')}
        </Button>
      </>
    );
  } else if (p && (mode === 'pause' || mode === 'close')) {
    footer = (
      <>
        <LeaveButton saving={saving} onLeave={onClose} onClick={() => setMode('view')}>
          {t('back', 'Back')}
        </LeaveButton>
        <Button variant={mode === 'close' ? 'danger' : 'primary'} onClick={() => changeStatus(mode)} disabled={saving || !online}>
          {saving ? t('saving', 'Saving…') : mode === 'pause' ? t('dispPauseConfirm', 'Confirm pause') : t('dispCloseConfirm', 'Confirm close')}
        </Button>
      </>
    );
  } else if (p && canDispense(p) && can.dispense) {
    footer = (
      <Button variant="primary" onClick={() => setMode('dispense')} disabled={!online || mine?.state === 'asking'}>
        {p.status === 'dispensed' ? t('dispDispenseAgain', 'Dispense again') : t('dispDispense', 'Dispense')}
      </Button>
    );
  }
  // secondary actions stay in the sheet body, away from the primary Dispense in the thumb zone
  const secondary =
    p && mode === 'view' && !statusPending && !wait && !missing && canDispense(p) && (can.pause || can.close) ? (
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        {can.pause && p.status !== 'paused' ? (
          <Button variant="secondary" size="sm" onClick={() => setMode('pause')}>
            {t('dispPause', 'Pause')}
          </Button>
        ) : null}
        {can.close ? (
          <Button variant="secondary" size="sm" onClick={() => setMode('close')}>
            {t('dispCloseRx', 'Close prescription')}
          </Button>
        ) : null}
      </div>
    ) : null;

  const row = (label: string, value?: React.ReactNode) =>
    value || value === 0 ? (
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
        <dt>{label}</dt>
        <dd style={{ margin: 0, color: 'var(--ink)', textAlign: 'right' }}>{value}</dd>
      </div>
    ) : null;

  const closedWord = (why?: string) =>
    why === 'cancelled'
      ? t('dispClosedCancelled', 'Closed: stopped by the prescriber')
      : why === 'expired'
        ? t('dispClosedExpired', 'Closed: prescription expired')
        : why === 'declined'
          ? t('dispClosedDeclined', 'Closed by pharmacy')
          : undefined;

  const eventWord = (s: string) =>
    s === 'completed' ? t('dispEventDispensed', 'Dispensed') : s === 'on-hold' ? t('dispEventPaused', 'Paused') : s === 'declined' ? t('dispEventClosed', 'Closed') : s;

  const reasonPicker = (list: Loaded<Array<CodeOption>>, label: string, value: string | undefined, onChange: (k: string) => void, missing: boolean) => (
    <fieldset className={editStyles.group}>
      <legend>{label}</legend>
      {list.error ? (
        <SectionError message={t('dispReasonsFailed', "The list didn't load. Try again.")} onRetry={list.retry} error={list.error} />
      ) : !list.data ? (
        <SkeletonList rows={3} label={t('loadingList', 'Loading list')} />
      ) : (
        <ChoiceList<string> label={label} value={value} onChange={onChange} options={list.data.map((o) => ({ key: o.code, label: o.display }))} />
      )}
      {missing ? <span className={editStyles.error}>{t('dispChooseOne', 'Choose one.')}</span> : null}
    </fieldset>
  );

  let body: React.ReactNode = null;
  if (p) {
    const details = (
      <dl className={kitStyles.small} style={{ display: 'grid', gap: 6, margin: 0 }}>
        {row(t('dispStatus', 'Status'), p.status === 'closed' ? closedWord(p.closedWhy) ?? statusWord(p.status) : statusWord(p.status))}
        {row(t('dispDose', 'Dose'), p.dose)}
        {row(t('dispInstructions', 'Instructions'), p.instructions)}
        {row(t('dispQuantityOrdered', 'Quantity ordered'), qty(p.quantity))}
        {row(t('dispQuantityDispensed', 'Dispensed so far'), p.dispensed ? `${p.dispensed} ${p.quantity?.unit ?? ''}`.trim() : undefined)}
        {row(t('dispRefills', 'Refills'), p.refills)}
        {row(t('dispPrescribed', 'Prescribed'), formatClinicalDateTime(p.authored, t))}
        {row(t('dispPrescriber', 'Prescriber'), p.prescriber)}
        {row(t('dispOrderNumber', 'Order number'), p.number)}
      </dl>
    );
    if (mode === 'dispense') {
      const left = leftToSupply(p);
      body = (
        <>
          <Field
            label={t('dispQuantity', 'Quantity to dispense')}
            inputMode="decimal"
            autoComplete="off"
            unit={p.quantity?.unit}
            value={draft.quantity}
            onChange={(e) => setDraft((d) => ({ ...d, quantity: e.target.value }))}
            hint={
              p.quantity?.value === undefined
                ? undefined
                : p.dispensed
                  ? t('dispOrderedGivenHint', 'Ordered: {{qty}}. Already dispensed: {{given}}.', { qty: qty(p.quantity), given: qty({ value: p.dispensed, unit: p.quantity.unit }), interpolation: { escapeValue: false } })
                  : t('dispOrderedHint', 'Ordered: {{qty}}', { qty: qty(p.quantity), interpolation: { escapeValue: false } })
            }
            error={
              has('quantityMissing')
                ? t('dispQuantityMissing', 'Enter the quantity.')
                : has('quantityNotNumber')
                  ? t('dispQuantityNotNumber', 'Enter a number, like 30.')
                  : has('quantityNotPositive')
                    ? t('dispQuantityNotPositive', 'Enter more than 0.')
                    : undefined
            }
            disabled={saving}
          />
          {left !== undefined && Number(draft.quantity) > left ? (
            <Alert level="warning" role="status" title={t('dispMoreThanLeft', 'This is more than ordered.')}>
              {t('dispMoreThanLeftNext', 'Left to dispense, refills included: {{qty}}. Check the quantity.', { qty: qty({ value: left, unit: p.quantity?.unit }), interpolation: { escapeValue: false } })}
            </Alert>
          ) : null}
          {has('noUnits') ? (
            <Alert level="warning" role="alert" title={t('dispNoUnits', "This order has no quantity units, so it can't be dispensed on the phone.")}>
              {t('dispNoUnitsNext', 'Ask the prescriber to set the quantity units, or use the full dispensing app.')}
            </Alert>
          ) : null}
          {can.substitute && p.medicationRef ? (
            <SwitchRow
              label={t('dispSubstitute', 'Give a different formulation')}
              checked={draft.substitute}
              onChange={(on) => setDraft((d) => ({ ...d, substitute: on, substituteRef: undefined, substituteName: undefined }))}
            />
          ) : null}
          {draft.substitute ? (
            <>
              {subs.data && !subs.data.length ? (
                <Alert level="info" role="status" title={t('dispNoSubstitutes', 'No other formulation of this drug is set up.')} />
              ) : (
                reasonPicker(
                  subs,
                  t('dispSubstituteWith', 'Dispense instead'),
                  draft.substituteRef,
                  (k) => setDraft((d) => ({ ...d, substituteRef: k, substituteName: subs.data?.find((o) => o.code === k)?.display })),
                  has('substituteMissing'),
                )
              )}
              {reasonPicker(subType, t('dispSubstitutionType', 'Type of substitution'), draft.substitutionType, (k) => setDraft((d) => ({ ...d, substitutionType: k })), has('typeMissing'))}
              {reasonPicker(subReason, t('dispSubstitutionReason', 'Reason for substitution'), draft.substitutionReason, (k) => setDraft((d) => ({ ...d, substitutionReason: k })), has('reasonMissing'))}
            </>
          ) : null}
          <p className={kitStyles.small} style={{ margin: 0 }}>
            {t('dispSaveNote', 'Dose and instructions are recorded as prescribed. Dispensed by you, now.')}
          </p>
        </>
      );
    } else if (mode === 'pause' || mode === 'close') {
      body = reasonPicker(
        reasons,
        mode === 'pause' ? t('dispPauseWhy', 'Why is it paused?') : t('dispCloseWhy', 'Why is it closed?'),
        reason,
        setReason,
        touched && !reason,
      );
    } else {
      body = (
        <>
          {details}
          {secondary}
          {p.dispenses.length ? (
            <List label={t('dispHistory', 'Dispensing history')}>
              {p.dispenses.map((e) => (
                <ListRow
                  key={e.id}
                  title={[eventWord(e.status), qty(e.quantity)].filter(Boolean).join(' · ')}
                  subtitle={[e.substituted ? e.drug : undefined, e.reason, e.by].filter(Boolean).join(' · ') || undefined}
                  end={e.when ? formatClinicalDateTime(e.when, t) : undefined}
                />
              ))}
            </List>
          ) : null}
          {canOpenPatient ? (
            <Button variant="ghost" size="sm" onClick={() => navigate(`/patient/${encodeURIComponent(p.patientUuid)}/summary`)}>
              {t('dispOpenPatient', 'Open patient')}
            </Button>
          ) : null}
        </>
      );
    }
  }

  return (
    <Sheet
      open={Boolean(p)}
      onClose={onClose}
      title={p?.drug ?? ''}
      kicker={p ? [p.patientName, p.patientId].filter(Boolean).join(' · ') || t('dispPatientUnknown', 'Patient details not available') : undefined}
      footer={footer}
    >
      {p ? (
        <div className={editStyles.form}>
          <AllergyLine allergies={allergies} status={allergyStatus} />
          {wait && !saving && !statusPending ? <RowWaitNotice wait={wait} onRetry={onRetryList} /> : null}
          {missing && mode === 'view' ? (
            <Alert
              level="warning"
              role="status"
              title={unfinished(missing.code)}
            >
              {can.dispense || can.pause || can.close
                ? t('dispUnfinishedNext', 'The prescription still has its old status. Tap Update status to finish.')
                : t('dispUnfinishedAsk', 'The prescription still has its old status. Ask a pharmacist to finish it.')}
            </Alert>
          ) : null}
          {changed && !saving ? (
            <IntoView>
              <Alert level="warning" role="alert" title={t('dispChanged', 'This prescription was changed on another phone. Nothing was dispensed now. This is how it is now.')} />
            </IntoView>
          ) : null}
          {mine?.state === 'asking' && !wait && mode === 'view' && can.dispense && canDispense(p) ? (
            <p className={kitStyles.small} style={{ margin: 0 }} role="status">
              {t('dispChecking', 'Checking for changes…')}
            </p>
          ) : null}
          {mine?.state === 'failed' && online && !wait && !missing && can.dispense && canDispense(p) ? (
            <Alert
              level="warning"
              role="status"
              title={t('dispNotChecked', 'Could not check if this prescription was changed on another phone. Check it before you dispense.')}
              actions={
                <Button variant="secondary" size="sm" onClick={() => void askNow(item!)}>
                  {t('tryAgain', 'Try again')}
                </Button>
              }
            />
          ) : null}
          {p.status !== 'closed' && fullySupplied(p) && !missing ? (
            <Alert level="info" role="status" title={t('dispAllGiven', 'The whole quantity is dispensed.')}>
              {t('dispAllGivenNext', 'For more, the patient needs a new prescription.')}
            </Alert>
          ) : null}
          {ack && !wait && canDispense(p) && (mode === 'view' || mode === 'dispense') ? (
            <DispenseAckWarning feature={ack.feature} orderUuid={p.uuid} name={p.drug} online={online} patient={{ uuid: p.patientUuid, name: p.patientName }} />
          ) : null}
          {mode !== 'view' && p.dose ? <p className={kitStyles.small} style={{ margin: 0 }}>{[p.dose, p.instructions].filter(Boolean).join(' · ')}</p> : null}
          {body}
          {statusPending ? (
            <IntoView>
            <Alert
              level="warning"
              role="alert"
              title={t('dispStatusPending', 'Saved. The prescription status is not updated yet. Tap Update status.')}
            />
            </IntoView>
          ) : null}
          {!online ? <OfflineNote text={t('offlineDispensing', 'Offline. Connect to dispense.')} /> : null}
          <SaveErrorAlert
            error={error}
            forbidden={t('noDispensingAccess', "You don't have access to dispense. Ask your clinic admin if you need it.")}
            failed={t('dispNotSaved', 'Not saved. Your entries are kept. Try again.')}
          />
        </div>
      ) : null}
    </Sheet>
  );
}

// ---------------- screen ----------------

export interface DispensingViewProps {
  worklist: PagedResult<Array<Prescription>>;
  days: number;
  online: boolean;
  can: { dispense: boolean; pause: boolean; close: boolean; substitute: boolean };
  hooks: DispensingHooks;
  valueSets: DispensingValueSets;
  onDispense: (p: Prescription, d: DispenseDraft, say?: SaveSpot['toast']) => Promise<void>;
  onStatusChange: (p: Prescription, kind: 'pause' | 'close', reason: string, say?: SaveSpot['toast']) => Promise<void>;
  onRetryStatus: (p: Prescription, code: 'ON_HOLD' | 'DECLINED' | null, say?: SaveSpot['toast']) => Promise<void>;
  /** L-12: false in limited mode (no patient screens), so the sheet has no "Open patient". */
  canOpenPatient?: boolean;
  now?: Date;
  /** BUG-0542: the prescription as the server has it now; absent = the row is taken as it is. */
  readNow?: (p: Prescription) => Promise<Prescription>;
  /** TASK-0066: pharmacist verification (Acknowledge) + the Dispense warning; absent = feature off. */
  ack?: DispenseAck;
}

/**
 * Dispensing (TASK-0026 P7; desktop "Dispensing"). One row per medication order from the last N days, by status:
 * To dispense → Dispense (quantity in the order's units, optional substitution) → Dispensed; Pause / Close with a
 * reason. Allergies are on every prescription sheet. One write per confirm tap.
 */
export function DispensingView({ worklist, days, online, can, hooks, valueSets, onDispense, onStatusChange, onRetryStatus, canOpenPatient = true, now, ack, readNow }: DispensingViewProps) {
  const { t } = useTranslation();
  const none = useNone(); // BUG-0496
  const statusWord = useDispenseStatusWord();
  const [tab, setTab] = useState<DispenseStatus>('toDispense');
  const [openId, setOpenId] = useState<string | null>(null);
  const rows = worklist.data ?? [];
  const count = (s: DispenseStatus) => rows.filter((r) => r.status === s).length;
  const shown = rows.filter((r) => r.status === tab);
  useWriteClock();
  const waitOf = (uuid: string) => rowWait(rowKey.prescription(uuid), worklist.readAt);
  // keep the open sheet on the same order while the list refreshes; close it once that order is gone
  const open = openId ? rows.find((r) => r.uuid === openId) ?? null : null;
  const linked = useRowFromUrl(worklist.data, (r) => r.uuid, (r) => r.status, (r) => {
    setTab(r.status);
    setOpenId(r.uuid);
  });

  let body: React.ReactNode;
  const forbidden = Boolean(worklist.error && isForbidden(worklist.error));
  if (forbidden) {
    // L-12: the server refused the read (no privilege). A plain message, no red error, no retry loop.
    body = (
      <Alert level="warning" role="status" title={t('noPrescriptionsAccess', "You don't have access to prescriptions.")}>
        {t('noPrescriptionsAccessNext', 'Ask your clinic admin if you need it.')}
      </Alert>
    );
  } else if (worklist.error && !(worklist.data && worklist.updating)) {
    // BUG-0447: after a save the rows stay, marked, also when their reload fails (the notice above them has Try again)
    body = <SectionError blocking message={t('dispFailed', "Prescriptions didn't load. Try again.")} onRetry={worklist.retry} error={worklist.error} />;
  } else if (!worklist.data) {
    body = <SkeletonList rows={5} label={t('loadingDispensing', 'Loading prescriptions')} />;
  } else if (!shown.length) {
    body = (
      <EmptyLine>
        {tab === 'toDispense'
          ? t('dispEmptyTodo', 'No prescriptions waiting from the last {{count}} days.', { count: days })
          : tab === 'dispensed'
            ? t('dispEmptyDispensed', 'Nothing dispensed in the last {{count}} days.', { count: days })
            : tab === 'paused'
              ? t('dispEmptyPaused', 'No paused prescriptions.')
              : t('dispEmptyClosed', 'No closed prescriptions.')}
      </EmptyLine>
    );
  } else {
    body = (
      <>
        <List label={statusWord(tab)}>
          {shown.map((r) => (
            <ListRow
              key={r.uuid}
              title={r.drug}
              subtitle={[r.patientName, r.patientId].filter(Boolean).join(' · ') || t('dispPatientUnknown', 'Patient details not available')}
              end={formatClinicalDateTime(r.authored, t, now)}
              endSub={qty(r.quantity) || undefined}
              extra={
                r.priority === 'stat' || waitOf(r.uuid) || missingStatus(r) ? (
                  <>
                    {!waitOf(r.uuid) && missingStatus(r) ? <AlertBadge level="warning">{t('dispUnfinished', 'Not finished')}</AlertBadge> : null}
                    {r.priority === 'stat' ? <AlertBadge level="warning">{t('stat', 'STAT')}</AlertBadge> : null}
                    {waitOf(r.uuid) && worklist.behind !== false ? <RowWaitBadge wait={waitOf(r.uuid)!} /> : null}
                  </>
                ) : undefined
              }
              onClick={() => setOpenId(r.uuid)}
              trailing={
                ack && !waitOf(r.uuid) && ackable(r.status) && ack.pending?.has(r.uuid) ? (
                  <OrderAckControl feature={ack.feature} orderUuid={r.uuid} name={r.drug} scope="pharmacist" online={online} mode="pending" pending patient={{ uuid: r.patientUuid, name: r.patientName }} />
                ) : undefined
              }
              ariaLabel={t('openPrescription', 'Open {{drug}} for {{patient}}', { drug: r.drug, patient: r.patientName || t('dispPatientUnknown', 'Patient details not available'), interpolation: { escapeValue: false } })}
            />
          ))}
        </List>
        <ListCapNotice page={worklist.page} onRetry={worklist.retry} what={t('prescriptionsWord', 'prescriptions')} />
      </>
    );
  }

  return (
    <AppShell title={t('dispensing', 'Dispensing')} crumb={t('dispCrumb', 'Last {{count}} days', { count: days })}>
      {forbidden ? null : (
      <ChipFilter<DispenseStatus>
        label={t('dispFilter', 'Prescription status')}
        value={tab}
        onChange={(k) => {
          linked.clear();
          setTab(k);
        }}
        options={(['toDispense', 'dispensed', 'paused', 'closed'] as const).map((k) => ({
          key: k,
          label: statusWord(k),
          count: worklist.data ? none.count(count(k)) : undefined,
        }))}
      />
      )}
      {linked.missing ? <Alert level="info" role="status" title={t('rowNotInList', 'It is not in this list. This list has the last {{count}} days.', { count: days })} onDismiss={linked.clear} /> : null}
      {body}
      <PrescriptionSheet
        item={open}
        onClose={() => {
          linked.clear();
          setOpenId(null);
        }}
        online={online}
        can={can}
        hooks={hooks}
        valueSets={valueSets}
        onDispense={onDispense}
        onStatusChange={onStatusChange}
        onRetryStatus={onRetryStatus}
        canOpenPatient={canOpenPatient}
        ack={ack}
        wait={open ? waitOf(open.uuid) : undefined}
        onRetryList={worklist.retry}
        readNow={readNow}
      />
    </AppShell>
  );
}

const DEFAULT_VALUE_SETS: DispensingValueSets = {
  pauseReason: '2462a9d7-61fb-4bf5-9359-aedecb8d03cb',
  closeReason: '2462a9d7-61fb-4bf5-9359-aedecb8d03cb',
  substitutionType: 'b9c5bca0-d026-4245-a4d2-e4c0a8999082',
  substitutionReason: '2de6e1be-f2dd-4ba0-9516-8a611aa2af9b',
};

export default function DispensingScreen() {
  const { t } = useTranslation();
  const config = useConfig<AgenticConfig>();
  const session = useSession();
  const online = useOnline();
  const show = useShowButton();
  const revalidate = useRevalidatePatient();
  const access = useAppAccess();
  const days = config.dispensing?.days ?? 90;
  const worklist = useDispensingWorklist(days, config.paging?.listMaxPages);
  const who = { providerUuid: session?.currentProvider?.uuid, locationUuid: session?.sessionLocation?.uuid };
  const ackFeature = useOrderAckFeature();
  // the Dispense warning is for anyone who dispenses with the feature on; the row button only for the pharmacist scope
  const pharmAck = ackFeature.on && ackFeature.keys.includes('pharmacist');
  const pendingRx = usePendingSet(ackFeature.path, 'pharmacist', pharmAck);
  // BUG-0415: the result is said at once and nothing waits. BUG-0447: the row itself is locked (`markRowSaved`) until a
  // worklist asked for after the save has answered, however long that takes and whatever screen is open meanwhile
  // SEC[P2|AUTHZ|SEC-1951]: this lock is on this phone only; a second phone, a reload or a direct call can still record the same dispense or admission twice. Needs a server check: refuse a MedicationDispense when the order is no longer open for the quantity (or unless the caller sends the dispensed total it saw), and refuse an admission for a visit already admitted
  const saved = (p: Prescription, msg?: string, say: SaveSpot['toast'] = showToast, level?: 'warning') => {
    markRowSaved(rowKey.prescription(p.uuid));
    if (msg) {
      say(msg, level, level ? 8000 : undefined);
    }
    revalidate(p.patientUuid, ALLERGIES_STAY);
  };
  const failed = (p: Prescription, e: unknown): never => {
    if (e instanceof RxChanged) {
      worklist.retry(); // not sent
    } else if (e instanceof FulfillerStatusNotSaved) {
      saved(p); // the event is saved; only the order's status is still to do
    } else if (e instanceof ClientUuidError && e.unchecked) {
      // BUG-0451: the reply was lost and the prescription's dispenses could not be read either
      markRowSaved(rowKey.prescription(p.uuid), 'unsure');
      revalidate(p.patientUuid, ALLERGIES_STAY);
      throw new MaybeSaved();
    } else {
      revalidate(p.patientUuid, ALLERGIES_STAY); // refused: the row was probably old
    }
    throw e;
  };
  const done = (kind: 'dispense' | 'pause' | 'close' | 'status') =>
    kind === 'dispense'
      ? t('dispDispensedToast', 'Dispensed. It is under Dispensed.')
      : kind === 'pause'
        ? t('dispPausedToast', 'Prescription paused.')
        : kind === 'close'
          ? t('dispClosedToast', 'Prescription closed.')
          : t('dispStatusToast', 'Status updated.');
  // BUG-0451: after a lost reply the prescription's own dispenses say what happened
  const told = (p: Prescription, res: DispenseResult, usual: string, say?: SaveSpot['toast']) => {
    if (res.earlier) {
      saved(
        p,
        res.earlier.quantity
          ? t('dispEarlierSaved', 'Your first dispense was saved: {{qty}}. This one was not sent. Check the prescription before you dispense more.', { qty: res.earlier.quantity, interpolation: { escapeValue: false } })
          : t('dispEarlierChangeSaved', 'Your first change to this prescription was saved. This one was not sent. Check the prescription first.'),
        say,
        'warning',
      );
    } else {
      saved(p, res.outcome === 'already-saved' ? `${t('savedFirstTry', 'Saved. It reached the server the first time.')} ${usual}` : usual, say);
    }
  };
  return (
    <DispensingView
      worklist={worklist}
      days={days}
      online={online}
      can={{
        dispense: show('dispense.dispense'),
        pause: show('dispense.pause'),
        close: show('dispense.close'),
        substitute: show('dispense.substitute'),
      }}
      hooks={{ useAllergies, useAllergyStatus, useValueSet, useSubstitutes }}
      valueSets={{ ...DEFAULT_VALUE_SETS, ...(config.dispensing?.valueSets ?? {}) }}
      canOpenPatient={access.allowed('/patient/x/summary')}
      ack={ackFeature.on ? { feature: ackFeature, pending: pharmAck ? pendingRx.data?.ids : undefined } : undefined}
      readNow={(p) => readPrescription(p, days)}
      onDispense={async (p, d, say) => {
        const res = await stillAsShown(p, days)
          .then(() => saveDispense(p, d, who))
          .catch((e) => failed(p, e));
        told(p, res, done('dispense'), say);
      }}
      onStatusChange={async (p, kind, reason, say) => {
        const res = await saveStatusChange(p, kind, reason, who).catch((e) => failed(p, e));
        told(p, res, done(kind), say);
      }}
      onRetryStatus={async (p, code, say) => {
        await setFulfillerStatus(p.uuid, code);
        saved(p, done('status'), say);
      }}
    />
  );
}
