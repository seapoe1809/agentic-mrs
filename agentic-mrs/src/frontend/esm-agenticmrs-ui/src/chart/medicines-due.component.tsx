/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useNone } from '../hooks/useNone';
import { LeaveButton } from '../components/leave-button.component';
import { type SaveSpot, useSaveSpot } from '../hooks/useSaveSpot';
import { keyMentions } from '../resources/revalidate';
import { markRowSaved, rowKey, rowWait, useEnded, useMarkNotCurrent, useWriteClock } from '../resources/list-currency';
import { RowWaitBadge } from '../components/row-wait.component';
import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import dayjs from 'dayjs';
import { useCurrentSWR } from '../resources/list-currency';
import { useConfig } from '@openmrs/esm-framework';
import { useTranslation } from '../utils/i18n';
import { openmrsFetch, usePatientByUuid, useSession } from '../utils/server-text';
import type { AgenticConfig } from '../config-schema';
import { Alert, AlertBadge, type AlertLevel } from '../components/alert.component';
import { EmptyLine, SectionError } from '../components/section.component';
import { ChipButton, ChipChoices } from '../components/chip-pick.component';
import { type BannerPatient, displayIdentifier, displayName } from '../components/patient-banner-compact.component';
import { MarStaleNotice } from '../components/mar-lists.component';
import { NoActiveVisit, useVisitStart } from '../components/visit-sheets.component';
import { Field, List, ListRow, Section, SkeletonList, TextAreaField } from '../kit/collections.component';
import { Sheet, showToast } from '../kit/overlays.component';
import { Button, kitStyles } from '../kit/primitives.component';
import { patientMetaShort } from '../screens/patient-header.component';
import { useShowButton } from '../shell/buttons';
import { readAllowed } from '../shell/button-privileges';
import type { SessionUserLike } from '../assistant/privileges';
import { type ActiveVisit, type AllergyItem, useAllergies, useCriticalResults } from '../resources/patient-summary.resource';
import { useAllergyStatus } from '../resources/allergies.resource';
import { type AllergyHit, allergyHits, normaliseAllergyClasses } from '../utils/allergy-match';
import { formatClinicalDateTime, formatDisplayDate, formatWait } from '../utils/format';
import { httpStatus, serverMessage } from '../utils/errors';
import { ClientUuidError, isNotSaved, isSaveConflict } from '../utils/client-uuid';
import { useClientUuid } from '../hooks/useClientUuid';
import { prepareLabelPhoto } from '../utils/image';
import { PaediatricWeightLine, paediatricDoseInfo, useLatestWeight, weightAge, weightWhen } from './paediatric-dose.component';
import {
  ALLERGY_OVERRIDES,
  type AllergyOverrideKey,
  type DoseDraft,
  type DoseOutcome,
  type DueEntry,
  type DueGroupKey,
  DUE_GROUP_ORDER,
  HELD_REASONS,
  type LabelResult,
  type MarCode,
  type MarItem,
  type MarPatientDue,
  type MarRead,
  type MarRecord,
  type MarSlot,
  NOT_GIVEN_REASONS,
  type OtherOrderDose,
  OTHER_REASON_UUIDS,
  OWN_CORRECTION_HOURS,
  UNDO_REASON,
  buildDoseBody,
  doseLine,
  drugName,
  forgetMyDose,
  formatNumber,
  givenOnOtherOrder,
  groupDue,
  isEarlierOrderRecord,
  isEarlierOrderSlot,
  isInjectionRoute,
  labelNotCounted,
  mapPatientDue,
  marCorrectAllowed,
  marHistoryUrl,
  marRefusal,
  nextDue,
  otherOrderWarning,
  rememberMyDose,
  saveDose,
  savedLabelResult,
  slotDoseText,
  savedOnEarlierOrder,
  savedWarnings,
  slotOrder,
  timingOf,
  undoLeftMs,
  useMarPatientDue,
  useSlotOrderDose,
  voidDose,
} from '../resources/mar.resource';
import {
  LABEL_MAX_BYTES,
  LABEL_MAX_PX,
  type LabelContext,
  type MedLabelReply,
  labelCheckJson,
  labelTokenFresh,
  readLabel,
  sameLabelContext,
  strengthText,
  useMedLabelFeature,
} from '../resources/med-label.resource';

// TASK-0074 / TASK-0075 (docs/design/screens/mar.md): Chart › Medicines › Due. The safety strip stays on top, then the
// doses in groups (Overdue, Due now, Due soon, As needed, One-time / STAT, Later today, Given and recorded). Given /
// Not given on a row opens ONE confirm sheet in the order of the rights check; one Save = one POST /encounter with a
// client uuid (ADR 0014). The server's guard decides every rule; the phone shows its words and opens the field it
// names. Copy: Given / Not given / Held, never "Administered", never "MAR" on screen.

const named = (name: string) => ({ name, interpolation: { escapeValue: false } });
const noEsc = { interpolation: { escapeValue: false } };
/** A measured weight, to the gram (as before BUG-0407): a stored 14.399999618 reads 14.4. Doses are never rounded. */
const weightKg = (kg: number) => formatNumber(Math.round(kg * 1000) / 1000);
const hhmm = (iso?: string | Date | null) => (iso ? dayjs(iso).format('HH:mm') : '');

/**
 * H6: a dose time with its day when that is not today: "14:30", "Yesterday 14:30", "Tomorrow 00:00", "21 Dec 14:30". Same
 * clock and timezone as every other time here (the phone's). `inSentence`: "yesterday 14:30" ("Late: due yesterday …").
 * Words only: which doses are due, late or missed is decided elsewhere.
 */
export function dueTime(iso: string | undefined | null, t: ReturnType<typeof useTranslation>['t'], now: Date, inSentence = false): string {
  if (!iso || !dayjs(iso).isValid()) {
    return '';
  }
  const d = dayjs(iso);
  const time = d.format('HH:mm');
  const today = dayjs(now).startOf('day');
  if (d.isSame(today, 'day')) {
    return time;
  }
  if (d.isSame(today.subtract(1, 'day'), 'day')) {
    return inSentence ? t('marYesterdayTime', 'yesterday {{time}}', { time }) : t('yesterdayAt', 'Yesterday {{time}}', { time });
  }
  if (d.isSame(today.add(1, 'day'), 'day')) {
    return inSentence ? t('marTomorrowTime', 'tomorrow {{time}}', { time }) : t('marTomorrowAt', 'Tomorrow {{time}}', { time });
  }
  return `${d.format(d.year() === today.year() ? 'D MMM' : 'D MMM YYYY')} ${time}`;
}

/** H6: the window's other end: its time alone when it is on the due day, else with its own day ("today 00:30"). */
function windowTime(iso: string | undefined | null, due: string, t: ReturnType<typeof useTranslation>['t'], now: Date): string {
  if (!iso || dayjs(iso).isSame(dayjs(due), 'day')) {
    return hhmm(iso);
  }
  return dayjs(iso).isSame(dayjs(now), 'day') ? t('marTodayTime', 'today {{time}}', { time: hhmm(iso) }) : dueTime(iso, t, now, true);
}

// ---------------- the feature ----------------

export interface MarFeature {
  path?: string;
  /** medicine.administer: switch + privileges (shell/button-privileges.ts), and the server's rules are loaded. */
  canRecord: boolean;
  due: MarRead<MarPatientDue>;
  /** Show the Due segment at all (module there, or still asking for a recorder). */
  shown: boolean;
  /** The label photo step is offered (GET /v1/status features.medLabel). */
  label: 'checking' | 'on' | 'off';
  gatewayBase?: string;
  user?: SessionUserLike;
  me?: string;
}

export function useMarFeature(patientUuid: string): MarFeature {
  const config = useConfig<AgenticConfig>();
  const session = useSession();
  const show = useShowButton();
  const user = session?.user as SessionUserLike | undefined;
  const path = config?.criticalAck?.path;
  const switchOn = show('medicine.administer');
  // the due list read: Get Orders + Get Observations (anyone who may see the orders sees the doses too)
  const canRead = readAllowed(user, 'mar.read');
  const due = useMarPatientDue(path, patientUuid, canRead, session?.user?.uuid);
  const a = due.availability;
  const shown = a === 'available' || (switchOn && (a === 'checking' || a === 'error' || a === 'forbidden'));
  const configured = due.data?.configured !== false;
  const gatewayBase = config?.assistant?.baseUrl;
  const label = useMedLabelFeature(gatewayBase, switchOn && a === 'available' && configured && due.data?.secondCheckMode === 'ai_label');
  const me = (session?.user as { person?: { display?: string }; display?: string } | undefined)?.person?.display ?? session?.user?.display;
  return { path, canRecord: switchOn && configured, due, shown, label, gatewayBase, user, me };
}

// ---------------- words ----------------

function useGroupTitle() {
  const { t } = useTranslation();
  return (g: DueGroupKey) =>
    ({
      overdue: t('marOverdue', 'Overdue'),
      dueNow: t('marDueNow', 'Due now'),
      dueSoon: t('marDueSoon', 'Due soon'),
      prn: t('marAsNeeded', 'As needed'),
      stat: t('marOneTime', 'One-time / STAT'),
      later: t('marLaterToday', 'Later today'),
      recorded: t('marRecorded', 'Given and recorded'),
    })[g];
}

function useOutcomeWord() {
  const { t } = useTranslation();
  return (o: string) => (o === 'given' ? t('marGiven', 'Given') : o === 'held' ? t('marHeld', 'Held') : t('marNotGiven', 'Not given'));
}

/** "Given Today 08:05 · by Asha N." */
function useRecordLine() {
  const { t } = useTranslation();
  const word = useOutcomeWord();
  return (r: MarRecord, now?: Date) =>
    [`${word(r.outcome)} ${r.actual ? formatClinicalDateTime(r.actual, t, now) : ''}`.trim(), r.by ? t('marBy', 'by {{name}}', named(r.by)) : ''].filter(Boolean).join(' · ');
}

/**
 * BUG-0352: "at 14:25" (today), "yesterday at 22:10", "on 21 Dec at 09:00", for a sentence ("… was given at 14:25 …").
 */
export function givenWhen(iso: string | null | undefined, t: ReturnType<typeof useTranslation>['t'], now: Date): string {
  if (!iso || !dayjs(iso).isValid()) {
    return '';
  }
  const d = dayjs(iso);
  const time = d.format('HH:mm');
  const today = dayjs(now).startOf('day');
  if (d.isSame(today, 'day')) {
    return t('marWhenToday', 'at {{time}}', { time });
  }
  if (d.isSame(today.subtract(1, 'day'), 'day')) {
    return t('marWhenYesterday', 'yesterday at {{time}}', { time });
  }
  return t('marWhenDate', 'on {{date}} at {{time}}', { date: d.format(d.year() === today.year() ? 'D MMM' : 'D MMM YYYY'), time });
}

/**
 * BUG-0352: the warning before a Given, in plain words. A dose found on another order names its time; the server's
 * warning alone (no record in this list) still says to check.
 */
export function useOtherOrderWords() {
  const { t } = useTranslation();
  return (item: MarItem, dose: OtherOrderDose | undefined, warned: boolean, now: Date): string | undefined => {
    if (dose) {
      const v = { drug: dose.drug, when: givenWhen(dose.record.actual, t, now), ...noEsc };
      return dose.where === 'earlier'
        ? t('marGivenOnEarlierOrder', '{{drug}} was given {{when}} on the earlier order. Check before you give another dose.', v)
        : t('marGivenOnOtherOrder', '{{drug}} was given {{when}} on another order. Check before you give another dose.', v);
    }
    return warned
      ? t('marSameDrugOtherOrder', '{{drug}} has another order for this patient. Check it was not given already before you give a dose.', { drug: drugName(item), ...noEsc })
      : undefined;
  };
}

/** BUG-0352: "Given Today 14:25 · earlier order" / "· other order", the fact on the row. */
function useOtherOrderLine() {
  const { t } = useTranslation();
  const word = useOutcomeWord();
  return (dose: OtherOrderDose, now: Date) =>
    [
      `${word(dose.record.outcome)} ${dose.record.actual ? formatClinicalDateTime(dose.record.actual, t, now) : ''}`.trim(),
      dose.where === 'earlier' ? t('marEarlierOrder', 'earlier order') : t('marOtherOrderNamed', 'other order ({{drug}})', { drug: dose.drug, ...noEsc }),
    ].join(' · ');
}

/** BUG-0360: "14:30 · Not recorded · earlier order" for a missed slot of the earlier order (the style of the records). */
function useEarlierSlotLine() {
  const { t } = useTranslation();
  // BUG-0361: + the slot's own (earlier) order dose when the server names it (1.7.8); never the renewed order's dose
  return (slot: MarSlot, now: Date) =>
    [
      dueTime(slot.scheduled, t, now),
      slot.notRecorded ? t('marNotRecorded', 'Not recorded') : slot.status === 'overdue' ? t('marOverdue', 'Overdue') : '',
      t('marEarlierOrder', 'earlier order'),
      slotDoseText(slot) ?? '',
    ]
      .filter(Boolean)
      .join(' · ');
}

const LATE_REASONS = ['patientAway', 'busy', 'lateFromPharmacy', 'afterDowntime', 'other'] as const;
const EARLY_REASONS = ['procedure', 'patientRoutine', 'other'] as const;
const SITES = ['leftArm', 'rightArm', 'leftThigh', 'rightThigh', 'abdomen', 'other'] as const;
const LABEL_SKIP = ['labelDamaged', 'noLabel', 'cameraNotWorking', 'checkNotAvailable', 'other'] as const;
const ERROR_REASONS = ['wrongPatient', 'wrongMedicine', 'wrongTime', 'recordedTwice', 'other'] as const;

function useChoiceWords() {
  const { t } = useTranslation();
  return {
    late: {
      patientAway: t('marLatePatientAway', 'Patient away'),
      busy: t('marLateBusy', 'Busy with another patient'),
      lateFromPharmacy: t('marLatePharmacy', 'Medicine came late from pharmacy'),
      afterDowntime: t('marLateDowntime', 'Recorded after downtime'),
      other: t('other', 'Other'),
    } as Record<string, string>,
    early: {
      procedure: t('marEarlyProcedure', 'Patient leaving for a test or procedure'),
      patientRoutine: t('marEarlyRoutine', "Patient's usual time"),
      other: t('other', 'Other'),
    } as Record<string, string>,
    site: {
      leftArm: t('marSiteLeftArm', 'Left arm'),
      rightArm: t('marSiteRightArm', 'Right arm'),
      leftThigh: t('marSiteLeftThigh', 'Left thigh'),
      rightThigh: t('marSiteRightThigh', 'Right thigh'),
      abdomen: t('marSiteAbdomen', 'Abdomen'),
      other: t('other', 'Other'),
    } as Record<string, string>,
    notGiven: {
      refused: t('marNgRefused', 'Patient refused'),
      notOnWard: t('marNgNotOnWard', 'Patient not on the ward'),
      nilByMouth: t('marNgNilByMouth', 'Nil by mouth'),
      unableToTake: t('marNgUnable', 'Unable to take it'),
      notAvailable: t('marNgNotAvailable', 'Medicine not available'),
      noIvAccess: t('marNgNoIv', 'No IV access'),
      missed: t('marNgMissed', 'Missed'),
      other: t('other', 'Other'),
    } as Record<string, string>,
    held: {
      obsOutsideLimits: t('marHeldObs', 'Observations outside limits'),
      prescriberAsked: t('marHeldPrescriber', 'Prescriber asked to hold'),
      waitingForResult: t('marHeldResult', 'Waiting for a result'),
      other: t('other', 'Other'),
    } as Record<string, string>,
    allergy: {
      receivedBefore: t('marAllergyReceivedBefore', 'Received before without reaction'),
      willMonitor: t('marAllergyWillMonitor', 'Will monitor'),
      other: t('other', 'Other'),
    } as Record<AllergyOverrideKey, string>,
    labelSkip: {
      labelDamaged: t('marSkipDamaged', 'Label damaged'),
      noLabel: t('marSkipNoLabel', 'No label (ward stock)'),
      cameraNotWorking: t('marSkipCamera', 'Camera not working'),
      checkNotAvailable: t('marSkipNotAvailable', 'Check not available'),
      other: t('other', 'Other'),
    } as Record<string, string>,
    error: {
      wrongPatient: t('marErrWrongPatient', 'Wrong patient'),
      wrongMedicine: t('marErrWrongMedicine', 'Wrong medicine or order'),
      wrongTime: t('marErrWrongTime', 'Wrong dose time'),
      recordedTwice: t('marErrTwice', 'Recorded twice'),
      other: t('other', 'Other'),
    } as Record<string, string>,
  };
}

/** Badges as icon + word (colour is never the only signal). */
function ItemBadges({ item, entry, now, mode, otherOrder }: { item: MarItem; entry?: DueEntry; now: Date; mode?: string; otherOrder?: boolean }) {
  const { t } = useTranslation();
  const late = entry?.slot?.status === 'overdue' ? Math.max(0, dayjs(now).diff(dayjs(entry.slot.scheduled), 'minute')) : undefined;
  return (
    <>
      {entry?.slot?.notRecorded ? <AlertBadge level="critical">{t('marNotRecorded', 'Not recorded')}</AlertBadge> : null}
      {late !== undefined ? <AlertBadge level="warning">{t('marOverdueBy', 'Overdue {{time}}', { time: formatWait(late, t) })}</AlertBadge> : null}
      {item.allergyMatch ? <AlertBadge level="critical">{t('marAllergyMatch', 'Allergy match')}</AlertBadge> : null}
      {item.highAlert ? (
        <AlertBadge level="critical">
          {mode === 'optional' || mode === 'required_for_high_alert' ? t('marHighAlertCheck', 'High alert · second check') : t('marHighAlert', 'High alert')}
        </AlertBadge>
      ) : null}
      {item.timeCritical ? <AlertBadge level="warning">{t('marTimeCritical', 'Time critical')}</AlertBadge> : null}
      {otherOrder ? <AlertBadge level="warning">{t('marCheckOtherOrder', 'Check other order')}</AlertBadge> : null}
      {item.kind === 'UNSCHEDULED' ? <AlertBadge level="neutral">{t('marNoSetTimes', 'No set times')}</AlertBadge> : null}
    </>
  );
}

// ---------------- the safety strip ----------------

/**
 * Allergies (never collapsed), the child's weight and its age, and critical results, above the doses. The reads share
 * the summary's SWR keys, so an open chart does not ask twice.
 */
export function SafetyStrip({
  patientUuid,
  birthDate,
  due,
  allergies,
  now,
}: {
  patientUuid: string;
  birthDate?: string;
  due?: MarPatientDue;
  allergies: ReturnType<typeof useAllergies>;
  now?: Date;
}) {
  const { t } = useTranslation();
  const config = useConfig<AgenticConfig>();
  const child = Boolean(due?.warnings.includes('PAEDIATRIC')) || paediatricDoseInfo({ birthDate }).child;
  const weight = useLatestWeight(patientUuid, child);
  const crit = useCriticalResults(patientUuid, config?.criticalInterpretationCodes ?? [], config?.criticalResultsLookbackCount ?? 50, config?.lab?.criticalWindowHours ?? 72);
  const list = allergies.data ?? [];
  // BUG-0351: an empty list says nothing by itself. "No known allergies" only when the server's recorded status says so
  // (the summary's read), never because the dose list, which also carries the warning, is missing.
  const status = useAllergyStatus(patientUuid);
  const notRecorded = Boolean(due?.warnings.includes('ALLERGIES_NOT_RECORDED')) || status.data === 'unknown';
  let allergyNode: React.ReactNode;
  if (allergies.error) {
    allergyNode = <SectionError message={t('marAllergiesFailed', "Allergies didn't load. Try again before you give a medicine.")} onRetry={allergies.retry} error={allergies.error} />;
  } else if (!allergies.data) {
    allergyNode = <p className={kitStyles.small}>{t('marAllergiesLoading', 'Loading allergies…')}</p>;
  } else if (list.length) {
    const detail = list
      .filter((a) => a.reactions.length || a.severity !== 'unknown')
      .map((a) => `${a.allergen}: ${[a.reactions.join(', '), a.severity !== 'unknown' ? a.severity : ''].filter(Boolean).join(', ')}`)
      .join(' · ');
    allergyNode = (
      <Alert level="critical" role="status" word={t('allergyAlert', 'Allergy alert')} title={t('allergiesShort', 'Allergies: {{list}}', { list: list.map((a) => a.allergen).join(', '), ...noEsc })}>
        {detail || undefined}
        {allergies.updating ? <span style={{ display: 'block' }}>{t('allergiesStillLoading', 'Allergies are still loading. There may be more than these.')}</span> : null}
      </Alert>
    );
  } else if (notRecorded) {
    allergyNode = <Alert level="warning" role="status" title={t('marAllergiesNotRecorded', 'Allergies not recorded. Ask the patient before you give a medicine.')} />;
  } else if (status.data === 'none') {
    allergyNode = <p className={kitStyles.small}>{t('noKnownAllergies', 'No known allergies')}</p>;
  } else if (status.error || status.data) {
    // the status did not load, or it says there is a list and the list came empty
    allergyNode = (
      <Alert
        level="warning"
        role="status"
        title={t('marAllergiesUnconfirmed', "Allergies couldn't be checked. Ask the patient before you give a medicine.")}
        actions={
          <Button
            variant="moss"
            onClick={() => {
              status.retry();
              allergies.retry();
            }}
          >
            {t('tryAgain', 'Try again')}
          </Button>
        }
      />
    );
  } else {
    allergyNode = <p className={kitStyles.small}>{t('marAllergiesLoading', 'Loading allergies…')}</p>;
  }
  const w = weight.data;
  const age = w ? weightAge({ at: w.at, birthDate, limits: config?.paediatric?.weightMaxAgeDays, now }) : undefined;
  const crits = crit.data ?? [];
  return (
    <div data-testid="mar-safety-strip" style={{ display: 'grid', gap: 8 }}>
      {allergyNode}
      {child ? (
        w && age?.old ? (
          // BUG-0341: the same age rule as the dose sheet and the server, so the strip never shows an old weight as fine
          <Alert
            level="warning"
            role="status"
            title={t('marOldWeight', 'Weight {{kg}} kg · {{count}} days old ({{date}}). Weigh the child before weight-based doses.', {
              defaultValue_one: 'Weight {{kg}} kg · {{count}} day old ({{date}}). Weigh the child before weight-based doses.',
              kg: weightKg(w.kg),
              count: age.ageDays,
              date: formatDisplayDate(w.at),
            })}
          />
        ) : w && age ? (
          <p className={kitStyles.small} style={{ margin: 0 }}>
            <b>{t('paedsWeight', 'Weight {{kg}} kg', { kg: weightKg(w.kg) })}</b> · {weightWhen(t, w.at, age.ageDays)}
          </p>
        ) : weight.error ? (
          // a failed read is not "no weight recorded"
          <SectionError message={t('paedsWeightFailed', "The child's weight didn't load.")} onRetry={weight.retry} error={weight.error} />
        ) : weight.data === undefined ? (
          <p className={kitStyles.small} role="status" style={{ margin: 0 }}>
            {t('paedsWeightLoading', 'Loading the weight…')}
          </p>
        ) : (
          <Alert level="warning" role="status" title={t('marNoWeight', 'No weight recorded. Weigh the child before weight-based doses.')} />
        )
      ) : null}
      {crits.length ? (
        <Alert
          level="critical"
          role="status"
          title={t('marCriticalResults', 'Critical results: {{list}}', { list: crits.map((c) => `${c.name} ${c.value}${c.unit ? ` ${c.unit}` : ''}`).join(', '), ...noEsc })}
        />
      ) : null}
    </div>
  );
}

// ---------------- the Due panel ----------------

export interface SavedNote {
  uuid: string;
  entryKey: string;
  drug: string;
  outcome: DoseOutcome;
  at: string;
  reason?: string;
  label?: LabelResult;
  /** The server did not count the label check (stored not_done): LABEL_TOKEN_CONTEXT / LABEL_TOKEN_INVALID. */
  labelNotCounted?: 'context' | 'invalid';
  /** BUG-0352: the server stored a warning that the medicine has another (or an earlier) order. */
  otherOrder?: boolean;
  /** BUG-0360: stored on the earlier order of the chain for its carried slot (SLOT_OF_RENEWED_ORDER). Informational. */
  earlierOrder?: boolean;
}

type SheetMode = 'given' | 'not_given' | 'held';
interface OpenSheet {
  entry: DueEntry;
  mode: SheetMode;
  /** Tap budget 2026-12-24: a Held reason tapped on the Not given sheet (or the reverse) opens that sheet with it chosen. */
  reason?: string;
  note?: string;
}

export interface MedicinesDueProps {
  patientUuid: string;
  /** The chart's patient (framework hook); the identity gate reads it again by uuid (BUG-0320). */
  patient?: BannerPatient;
  visit?: ActiveVisit | null;
  feature: MarFeature;
  online: boolean;
  /** Tests: a fixed clock. */
  now?: Date;
}

export function MedicinesDue({ patientUuid, patient: chartPatient, visit, feature, online, now: fixedNow }: MedicinesDueProps) {
  const { t } = useTranslation();
  const none = useNone(); // BUG-0496
  const groupTitle = useGroupTitle();
  const recordLine = useRecordLine();
  const outcomeWord = useOutcomeWord();
  const otherOrderLine = useOtherOrderLine();
  const earlierSlotLine = useEarlierSlotLine();
  const config = useConfig<AgenticConfig>();
  const session = useSession();
  // BUG-0320: the right-patient gate reads the patient keyed on this uuid (same SWR key as the framework hook)
  const byUuid = usePatientByUuid(patientUuid);
  const patient = (byUuid.patient as BannerPatient | undefined) ?? chartPatient;
  const allergies = useAllergies(patientUuid);
  const allergyClasses = useMemo(() => normaliseAllergyClasses(config?.allergyClasses), [config?.allergyClasses]);
  const visitStart = useVisitStart(patientUuid);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => setTick((n) => n + 1), 30_000);
    return () => window.clearInterval(id);
  }, []);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the clock moves with `tick`
  const now = useMemo(() => fixedNow ?? new Date(), [fixedNow, tick]);
  const { due } = feature;
  const data = due.data;
  const groups = useMemo(() => groupDue(data), [data]);
  const [sheet, setSheet] = useState<OpenSheet | null>(null);
  const [history, setHistory] = useState<MarItem | null>(null);
  const [correcting, setCorrecting] = useState<{ item: MarItem; record: MarRecord } | null>(null);
  const [saved, setSaved] = useState<SavedNote | null>(null);
  const [listNote, setListNote] = useState<{ level: AlertLevel; text: string } | null>(null);
  const [showLater, setShowLater] = useState(false);
  const [showRecorded, setShowRecorded] = useState(false);
  const [undoing, setUndoing] = useState(false);
  // a different patient in the same mounted screen: nothing of the last one stays open (one photo = one dose)
  useEffect(() => {
    setSheet(null);
    setHistory(null);
    setCorrecting(null);
    setSaved(null);
    setListNote(null);
  }, [patientUuid]);
  const user = feature.user;
  const myName = feature.me ?? '';
  const name = patient ? displayName(patient) : '';
  const recordReady = feature.canRecord && online && Boolean(visit?.uuid);
  const nextEntry = saved ? nextDue(groups, saved.entryKey) : undefined;
  const ended = useEnded(due.readAt); // BUG-0478
  const correctable = (r: MarRecord) => {
    if (ended(r.uuid)) {
      return false;
    }
    const own = Boolean(myName && r.by && r.by === myName);
    const recent = r.actual ? now.getTime() - Date.parse(r.actual) <= OWN_CORRECTION_HOURS * 3600_000 : false;
    return feature.canRecord && online && marCorrectAllowed(user, own && recent);
  };

  // BUG-0445: marked first, so this reload is asked after the write; the ward's counts and the history are old too
  const markOld = useMarkNotCurrent();
  const reload = () => {
    markOld((key) => keyMentions(key, '/mar'));
    due.retry();
  };
  useWriteClock();
  const waitOf = (e: DueEntry) => rowWait(rowKey.dose(e.key), due.readAt);
  const undo = async (uuid: string, drug: string, at: string) => {
    if (undoing || ended(uuid)) {
      return;
    }
    setUndoing(true);
    try {
      const res = await voidDose(uuid, UNDO_REASON);
      if (res.kind === 'done') {
        forgetMyDose(uuid);
        setSaved((s) => (s?.uuid === uuid ? null : s));
        reload();
        showToast(t('marUndone', 'Undone. {{drug}} at {{time}} is back on the due list.', { drug, time: hhmm(at), ...noEsc }), 'info');
      } else {
        if (res.kind === 'unknown') {
          reload(); // BUG-0477: it may be undone
        }
        showToast(res.kind === 'unknown' ? t('undoNotConfirmed', 'Undo not confirmed. The server did not answer. Check the list, then try again.') : t('marUndoFailed', "Couldn't undo, so the record is still saved. Use Entered in error from the dose history."), 'warning', 8000);
      }
    } finally {
      setUndoing(false);
    }
  };

  const onSaved = (n: SavedNote, say: SaveSpot['toast'] = showToast) => {
    rememberMyDose(n.uuid);
    markRowSaved(rowKey.dose(n.entryKey)); // BUG-0447: the same dose is not offered again from the old list
    setSaved(n);
    setListNote(null);
    reload();
    const time = hhmm(n.at);
    const labelWords =
      n.label === 'match'
        ? ` ${t('marLabelMatchedToast', 'Label matches the order.')}`
        : n.label === 'mismatch'
          ? ` ${t('marLabelMismatchToast', 'Label mismatch saved with your reason.')}`
          : n.labelNotCounted
            ? ` ${t('marLabelNotCountedToast', 'Label check not counted.')}`
            : '';
    const text =
      n.outcome === 'given'
        ? t('marRecordedGiven', 'Recorded: {{drug}} given at {{time}}.', { drug: n.drug, time, ...noEsc }) + labelWords
        : n.outcome === 'held'
          ? t('marRecordedHeld', 'Recorded: {{drug}} held ({{reason}}).', { drug: n.drug, reason: n.reason ?? '', ...noEsc })
          : t('marRecordedNotGiven', 'Recorded: {{drug}} not given ({{reason}}).', { drug: n.drug, reason: n.reason ?? '', ...noEsc });
    say(text, 'success', undefined, {
      label: t('undo', 'Undo'),
      ariaLabel: t('marUndoNamed', 'Undo: {{drug}} at {{time}}', { drug: n.drug, time, ...noEsc }),
      onAction: () => void undo(n.uuid, n.drug, n.at),
    });
  };

  const row = (e: DueEntry, g: DueGroupKey) => {
    const item = e.item;
    const drug = drugName(item);
    // BUG-0361: a carried slot belongs to the earlier order: the row never shows the renewed order's dose, frequency or
    // instructions; its dose is on the "earlier order" line (1.7.8), the route is the slot's order's when named
    const carriedSlot = g !== 'recorded' && isEarlierOrderSlot(item, e.slot);
    const line = carriedSlot ? (e.slot?.route?.display ?? item.route?.display ?? '') : doseLine(item);
    if (g === 'recorded' && e.record) {
      const r = e.record;
      const left = undoLeftMs(r.uuid, now.getTime());
      return (
        <ListRow
          key={e.key}
          title={drug}
          subtitle={[
            recordLine(r, now),
            r.scheduled ? t('marDueAt', 'due {{time}}', { time: dueTime(r.scheduled, t, now, true) }) : '',
            isEarlierOrderRecord(item, r) ? t('marEarlierOrder', 'earlier order') : '',
          ]
            .filter(Boolean)
            .join(' · ')}
          onClick={() => setHistory(item)}
          ariaLabel={t('marHistoryOf', 'Dose history: {{drug}}. {{line}}', { drug, line: recordLine(r, now), ...noEsc })}
          trailing={
            // tap budget 2026-12-24: Entered in error is on the row next to Undo (no detour through the dose history)
            ended(r.uuid) ? (
              <RowWaitBadge wait="saved" />
            ) : (left > 0 && online) || correctable(r) ? (
              <span style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {left > 0 && online ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={undoing}
                    onClick={() => void undo(r.uuid, drug, r.actual ?? '')}
                    aria-label={t('marUndoNamed', 'Undo: {{drug}} at {{time}}', { drug, time: hhmm(r.actual), ...noEsc })}
                  >
                    {t('undo', 'Undo')}
                  </Button>
                ) : null}
                {correctable(r) ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setCorrecting({ item, record: r })}
                    aria-label={t('marInErrorNamed', 'Entered in error: {{drug}} at {{time}}', { drug, time: hhmm(r.actual), ...noEsc })}
                  >
                    {t('marInError', 'Entered in error')}
                  </Button>
                ) : null}
              </span>
            ) : undefined
          }
        />
      );
    }
    const instructions = !carriedSlot && item.dosingInstructions?.trim() && item.dosingInstructions.trim() !== line ? item.dosingInstructions.trim() : undefined;
    const prn = item.prn;
    const nextAllowed = prn?.nextAllowedAt && Date.parse(prn.nextAllowedAt) > now.getTime() ? prn.nextAllowedAt : undefined;
    // BUG-0352: a dose of this medicine on an earlier order (renewal chain, 1.7.6) or on another order in this list
    const elsewhere = givenOnOtherOrder(item, data);
    const warnedOther = otherOrderWarning(item.warnings);
    const lastEarlier = isEarlierOrderRecord(item, prn?.last);
    const prnLine =
      item.kind === 'PRN'
        ? prn?.last?.actual
          ? [
              t('marLastGiven', 'Last given {{time}}', { time: formatClinicalDateTime(prn.last.actual, t, now) }),
              lastEarlier ? t('marEarlierOrder', 'earlier order') : '',
              typeof prn.givenLast24h === 'number' ? t('marIn24h', '{{n}} in 24 h', { n: prn.givenLast24h }) + (prn.maxPer24h ? ` / ${prn.maxPer24h}` : '') : '',
              nextAllowed ? t('marNextAllowed', 'next allowed from {{time}}', { time: formatClinicalDateTime(nextAllowed, t, now) }) : '',
            ]
              .filter(Boolean)
              .join(' · ')
          : none.say(t('marNotGivenYet', 'Not given yet'))
        : undefined;
    const prnBlocked = item.kind === 'PRN' && (Boolean(prn?.limitReached) || Boolean(nextAllowed));
    const wait = waitOf(e);
    const canAct = recordReady && g !== 'later' && !wait;
    const when = e.slot ? dueTime(e.slot.scheduled, t, now) : undefined;
    // BUG-0360: a missed slot of the earlier order, carried onto the renewed order: "14:30 · Not recorded · earlier order"
    const carried = carriedSlot ? earlierSlotLine(e.slot!, now) : undefined;
    const spoken = { drug, ...noEsc };
    return (
      <ListRow
        key={e.key}
        title={drug}
        subtitle={
          <>
            {line}
            {instructions ? <span style={{ display: 'block' }}>{instructions}</span> : null}
            {item.kind === 'UNSCHEDULED' ? <span style={{ display: 'block' }}>{t('marNoSetTimesHint', 'No set times. Check the instructions and record each dose.')}</span> : null}
            {prnLine ? <span style={{ display: 'block' }}>{prnLine}</span> : null}
            {carried ? (
              <span style={{ display: 'block' }} data-testid="mar-earlier-slot-line">
                {carried}
              </span>
            ) : null}
            {elsewhere && !(lastEarlier && elsewhere.record.uuid === prn?.last?.uuid) ? (
              <span style={{ display: 'block' }} data-testid="mar-other-order-line">
                {otherOrderLine(elsewhere, now)}
              </span>
            ) : null}
          </>
        }
        end={when}
        extra={<ItemBadges item={item} entry={e} now={now} mode={data?.secondCheckMode} otherOrder={Boolean(elsewhere) || warnedOther} />}
        onClick={() => setHistory(item)}
        ariaLabel={[
          drug,
          line,
          e.slot ? t('marDueAt', 'due {{time}}', { time: dueTime(e.slot.scheduled, t, now, true) }) : '',
          carried ? t('marEarlierOrder', 'earlier order') : '',
          carried ? (slotDoseText(e.slot) ?? '') : '',
          item.highAlert ? t('marHighAlert', 'High alert') : '',
          elsewhere ? otherOrderLine(elsewhere, now) : warnedOther ? t('marCheckOtherOrder', 'Check other order') : '',
          t('marOpenHistory', 'open dose history'),
        ]
          .filter(Boolean)
          .join(', ')}
        trailing={
          canAct ? (
            <span style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {item.kind === 'PRN' ? (
                <Button size="sm" variant="primary" disabled={prnBlocked} onClick={() => setSheet({ entry: e, mode: 'given' })} aria-label={t('marGiveNamed', 'Give: {{drug}}', spoken)}>
                  {t('marGive', 'Give')}
                </Button>
              ) : (
                <>
                  <Button size="sm" variant="primary" onClick={() => setSheet({ entry: e, mode: 'given' })} aria-label={t('marGivenNamed', 'Given: {{drug}}', spoken)}>
                    {t('marGiven', 'Given')}
                  </Button>
                  <Button size="sm" variant="secondary" onClick={() => setSheet({ entry: e, mode: 'not_given' })} aria-label={t('marNotGivenNamed', 'Not given: {{drug}}', spoken)}>
                    {t('marNotGiven', 'Not given')}
                  </Button>
                </>
              )}
            </span>
          ) : wait && due.behind !== false ? (
            <RowWaitBadge wait={wait} />
          ) : undefined
        }
      />
    );
  };

  let body: React.ReactNode;
  if (due.availability === 'forbidden') {
    body = <EmptyLine always>{t('notForRole', 'Not available for your role.')}</EmptyLine>;
  } else if (due.error && !data) {
    body = <SectionError blocking message={t('marFailed', "Medicines due didn't load. Try again.")} onRetry={due.retry} error={due.error} />;
  } else if (!data) {
    body = <SkeletonList rows={4} label={t('marLoading', 'Loading medicines due')} />;
  } else if (!data.configured && !data.results.length) {
    body = null; // no rules loaded: the server sends no list, which is not "no active medicines" (the note above says so)
  } else if (!data.results.length) {
    body = <EmptyLine>{t('marNoActive', 'No active medicines for {{name}}. Medicines appear here when a doctor orders them.', named(name || t('thisPatient', 'this patient')))}</EmptyLine>;
  } else {
    const nothingNow = !groups.overdue.length && !groups.dueNow.length && !groups.dueSoon.length && !groups.stat.length;
    const next = groups.later[0];
    body = (
      <>
        {nothingNow ? (
          <p className={kitStyles.small} role="status">
            {none.say(
              next
                ? t('marNothingDueNext', 'Nothing due in the next hour. Next: {{drug}} at {{time}}.', { drug: drugName(next.item), time: hhmm(next.slot?.scheduled), ...noEsc })
                : t('marNothingDue', 'No more doses due today.'),
            )}
          </p>
        ) : null}
        {DUE_GROUP_ORDER.map((g) => {
          const list = groups[g];
          if (!list.length) {
            return null;
          }
          const collapsible = g === 'later' || g === 'recorded';
          const open = g === 'later' ? showLater : g === 'recorded' ? showRecorded : true;
          return (
            <Section key={g} title={groupTitle(g)} meta={String(list.length)}>
              {open ? <List label={groupTitle(g)}>{list.map((e) => row(e, g))}</List> : null}
              {collapsible ? (
                <Button variant="ghost" size="sm" aria-expanded={open} onClick={() => (g === 'later' ? setShowLater((v) => !v) : setShowRecorded((v) => !v))}>
                  {open ? t('marHide', 'Hide') : t('marShowGroup', 'Show {{group}} ({{n}})', { group: groupTitle(g).toLowerCase(), n: list.length })}
                </Button>
              ) : null}
            </Section>
          );
        })}
      </>
    );
  }

  return (
    <div data-testid="medicines-due" style={{ display: 'grid', gap: 12 }}>
      <SafetyStrip patientUuid={patientUuid} birthDate={patient?.birthDate} due={data} allergies={allergies} now={now} />
      {!online && data ? (
        <Alert level="warning" role="status" title={t('marOffline', "Offline. You can see the last list from {{time}}, but you can't record doses.", { time: due.savedAt ? hhmm(due.savedAt) : '–' })}>
          {t('marOfflineBody', 'If you give a dose now, write the time on paper and record it here when you are back online.')}
        </Alert>
      ) : null}
      {online ? <MarStaleNotice read={due} /> : null}
      {data && !data.configured ? (
        <Alert level="info" role="status" title={t('marNotConfigured', 'Recording doses is not set up on this server yet. Ask your system administrator.')}>
          {data.results.length ? undefined : t('marNotConfiguredBody', "Doses due can't be shown here. See All medicines for the active orders.")}
        </Alert>
      ) : null}
      {feature.canRecord && visit === null ? <NoActiveVisit purpose="medicine" patientName={name} online={online} visitStart={visitStart} /> : null}
      {saved ? (
        <Alert
          level={saved.labelNotCounted || saved.otherOrder ? 'warning' : 'success'}
          role="status"
          title={t('marSavedLine', '{{outcome}}: {{drug}} at {{time}}.', { outcome: outcomeWord(saved.outcome), drug: saved.drug, time: hhmm(saved.at), ...noEsc })}
          onDismiss={() => setSaved(null)}
          {...(saved.labelNotCounted || saved.otherOrder || saved.earlierOrder
            ? {
                children: (
                  <>
                    {saved.labelNotCounted ? (
                      <p style={{ margin: 0 }} data-testid="mar-label-not-counted">
                        {saved.labelNotCounted === 'context'
                          ? t('marLabelNotCountedContext', 'Label check: not done. The photo was taken for another dose or patient, so it was not counted.')
                          : t('marLabelNotCountedInvalid', "Label check: not done. The server couldn't use this photo, so it was not counted.")}
                      </p>
                    ) : null}
                    {saved.earlierOrder ? (
                      <p style={{ margin: 0 }} data-testid="mar-saved-earlier-order">
                        {t('marSavedOnEarlierOrder', 'Saved on the earlier order. It was due before the order was changed.')}
                      </p>
                    ) : null}
                    {saved.otherOrder ? (
                      <p style={{ margin: 0 }} data-testid="mar-saved-other-order">
                        {t('marSavedOtherOrder', '{{drug}} has another order for this patient. Check in Given and recorded that it was not given twice.', { drug: saved.drug, ...noEsc })}
                      </p>
                    ) : null}
                  </>
                ),
              }
            : {})}
          actions={
            <>
              {online && undoLeftMs(saved.uuid, now.getTime()) > 0 ? (
                <Button size="sm" variant="secondary" disabled={undoing} onClick={() => void undo(saved.uuid, saved.drug, saved.at)}>
                  {t('undo', 'Undo')}
                </Button>
              ) : null}
              {nextEntry && recordReady ? (
                <Button size="sm" variant="primary" onClick={() => setSheet({ entry: nextEntry, mode: 'given' })}>
                  {t('marNextDue', 'Next due: {{drug}}', { drug: drugName(nextEntry.item), ...noEsc })}
                </Button>
              ) : null}
            </>
          }
        />
      ) : null}
      {listNote ? <Alert level={listNote.level} role="alert" title={listNote.text} onDismiss={() => setListNote(null)} /> : null}
      {body}
      <DoseSheet
        open={sheet}
        onClose={() => setSheet(null)}
        onSwitch={(mode, carry) => setSheet((s) => (s ? { entry: s.entry, mode, ...(carry?.reason ? { reason: carry.reason } : {}), ...(carry?.note ? { note: carry.note } : {}) } : s))}
        patientUuid={patientUuid}
        patient={patient}
        patientLoading={byUuid.isLoading}
        patientError={byUuid.error}
        visit={visit}
        allergies={allergies.data}
        allergiesUpdating={allergies.updating}
        allergiesFailed={Boolean(allergies.error)}
        onReloadAllergies={allergies.retry}
        allergyHitsOf={(item) => allergyHits([item.drug?.display ?? undefined, item.concept?.display ?? undefined], allergies.data, allergyClasses)}
        otherOrderOf={(item) => ({ dose: givenOnOtherOrder(item, data), warned: otherOrderWarning(item.warnings) })}
        mode2nd={data?.secondCheckMode}
        label={feature.label}
        gatewayBase={feature.gatewayBase}
        online={online}
        locationUuid={session?.sessionLocation?.uuid}
        onSaved={onSaved}
        onListNote={(text) => {
          setListNote({ level: 'critical', text });
          reload();
        }}
        now={fixedNow}
      />
      <DoseHistorySheet
        item={history}
        patientUuid={patientUuid}
        path={feature.path}
        onClose={() => setHistory(null)}
        now={now}
        canCorrect={correctable}
        onCorrect={(item, record) => {
          setHistory(null);
          setCorrecting({ item, record });
        }}
      />
      <EnteredInErrorSheet
        target={correcting}
        onClose={() => setCorrecting(null)}
        online={online}
        patientUuid={patientUuid}
        onDone={(drug, toast) => {
          setCorrecting(null);
          reload();
          toast(t('marMarkedInError', 'Marked as entered in error: {{drug}}. The record stays in the history.', { drug, ...noEsc }), 'info');
        }}
      />
    </div>
  );
}

// ---------------- the confirm sheet ----------------

/**
 * The label photo, per dose (TASK-0075, SEC-REVIEW-2026-12-20b): the reply and its signed token live only in this
 * sheet's state. Closing the sheet, another order, another patient or another outcome unmounts it (DoseSheet's key),
 * so a token is never reused for another dose. A token older than 5 minutes is dropped before Save (`expired`).
 * One photo = one dose, explicitly (SEC-1563, gateway token v2): a read keeps the order + patient it was taken for
 * (`ctx`, also signed into the token); when the sheet's order or patient differs, the token is dropped and a new
 * photo is asked for (`otherDose`).
 */
type LabelState =
  | { s: 'idle' }
  | { s: 'reading' }
  | { s: 'read'; reply: MedLabelReply; json?: string; readAt: number; ctx: LabelContext }
  | { s: 'expired' }
  | { s: 'otherDose' }
  | { s: 'unavailable'; why: string }
  | { s: 'skipped' };

/** The server's verdict on the label after a Save attempt (it compares; the phone never does). */
type LabelVerdict = { kind: 'mismatch' | 'unreadable' | 'required'; message?: string } | null;

type SaveProblem =
  | { kind: 'refused'; code?: MarCode; message?: string }
  | { kind: 'unknown' }
  | { kind: 'conflict' }
  | { kind: 'forbidden' }
  | { kind: 'offline' }
  | { kind: 'failed' };

export interface DoseSheetProps {
  open: OpenSheet | null;
  onClose: () => void;
  /** Another outcome for the same dose; `carry` = the reason (of that outcome's set) and note the user already chose. */
  onSwitch: (mode: SheetMode, carry?: { reason?: string; note?: string }) => void;
  patientUuid: string;
  patient?: BannerPatient;
  patientLoading?: boolean;
  patientError?: unknown;
  visit?: ActiveVisit | null;
  allergies?: Array<AllergyItem>;
  /** BUG-0445: the list is older than a change made on this phone. */
  allergiesUpdating?: boolean;
  allergiesFailed?: boolean;
  onReloadAllergies?: () => void;
  allergyHitsOf: (item: MarItem) => Array<AllergyHit>;
  /** BUG-0352: a dose of this medicine on an earlier / other order, and the server's warning (display only). */
  otherOrderOf?: (item: MarItem) => { dose?: OtherOrderDose; warned: boolean };
  mode2nd?: string;
  label: 'checking' | 'on' | 'off';
  gatewayBase?: string;
  online: boolean;
  locationUuid?: string;
  onSaved: (n: SavedNote, say?: SaveSpot['toast']) => void;
  onListNote: (text: string) => void;
  now?: Date;
}

const reasonNorm = (s: string | undefined | null) => (s ?? '').trim().toLocaleLowerCase();

/**
 * BUG-0366: one chip per as-needed reason. The order's own condition is compared (trimmed, case-insensitive) with each
 * fixed reason's key and translated label; on a match the fixed chip stands for it (fixed label, but the key still
 * carries the order's own text, so what is saved is unchanged). Otherwise the order's condition is its own first chip.
 * Nothing is preselected: the nurse taps the reason (a default needs owner sign-off, DEFERRED 2026-12-24).
 */
export function prnReasonOptions(
  condition: string | undefined | null,
  fixed: ReadonlyArray<{ key: string; label: string }>,
): { options: Array<{ key: string; label: string }> } {
  const cond = condition?.trim() ?? '';
  if (!cond) {
    return { options: [...fixed] };
  }
  const condKey = `cond:${cond}`;
  const n = reasonNorm(cond);
  const hit = fixed.findIndex((f) => reasonNorm(f.key) === n || reasonNorm(f.label) === n);
  if (hit >= 0) {
    return { options: fixed.map((f, i) => (i === hit ? { key: condKey, label: f.label } : f)) };
  }
  return { options: [{ key: condKey, label: cond }, ...fixed] };
}

/** Codes after which the sheet closes and the list says why (the dose cannot be recorded as it stands). */
const CLOSE_CODES: ReadonlyArray<MarCode> = ['duplicate', 'orderNotActive', 'tooSoon', 'prnLimit', 'notDue'];

export function DoseSheet(props: DoseSheetProps) {
  // a new body per patient + entry + outcome: fresh state, no label token carried over, a fresh client uuid per intent
  const key = props.open ? `${props.patientUuid}|${props.open.entry.key}|${props.open.mode}` : 'closed';
  return <DoseSheetBody key={key} {...props} />;
}

function DoseSheetBody({
  open,
  onClose,
  onSwitch,
  patientUuid,
  patient,
  patientLoading,
  patientError,
  visit,
  allergies,
  allergiesUpdating,
  allergiesFailed,
  onReloadAllergies,
  allergyHitsOf,
  otherOrderOf,
  mode2nd,
  label,
  gatewayBase,
  online,
  locationUuid,
  onSaved,
  onListNote,
  now: fixedNow,
}: DoseSheetProps) {
  const { t } = useTranslation();
  const atSpot = useSaveSpot(patientUuid); // BUG-0450
  const words = useChoiceWords();
  const otherOrderWords = useOtherOrderWords();
  const earlierSlotLine = useEarlierSlotLine();
  const fileId = useId();
  const fileRef = useRef<HTMLInputElement>(null);
  const inFlight = useRef(false);
  const alive = useRef(true);
  useEffect(
    () => () => {
      alive.current = false;
    },
    [],
  );
  const [uuid, renew] = useClientUuid();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<SaveProblem | null>(null);
  const [atText, setAtText] = useState('');
  const [changeTime, setChangeTime] = useState(false);
  // a reason of this outcome's set chosen on the other sheet (tap budget 2026-12-24: Held in one tap from Not given)
  const [reason, setReason] = useState(() => {
    const r = open?.reason;
    const set = open?.mode === 'held' ? HELD_REASONS : NOT_GIVEN_REASONS;
    return r && set.some((x) => x.uuid === r) ? r : '';
  });
  const [note, setNote] = useState(open?.note ?? '');
  const [timingKey, setTimingKey] = useState<string | undefined>();
  const [timingOther, setTimingOther] = useState('');
  const [forceTiming, setForceTiming] = useState(false);
  const [givenFor, setGivenFor] = useState<string | undefined>();
  const [givenForOther, setGivenForOther] = useState('');
  const [site, setSite] = useState<string | undefined>();
  const [siteOther, setSiteOther] = useState('');
  const [dose, setDose] = useState('');
  const [allergyKey, setAllergyKey] = useState<AllergyOverrideKey | undefined>();
  const [allergyNote, setAllergyNote] = useState('');
  const [forceAllergy, setForceAllergy] = useState(false);
  const [override, setOverride] = useState('');
  const [needOverride, setNeedOverride] = useState<null | 'weight' | 'route'>(null);
  const [labelRaw, setLabelState] = useState<LabelState>({ s: 'idle' });
  const [verdict, setVerdict] = useState<LabelVerdict>(null);
  const [labelChecked, setLabelChecked] = useState(false);
  const [labelNote, setLabelNote] = useState('');
  const [skipKey, setSkipKey] = useState<string | undefined>();
  const [showErrors, setShowErrors] = useState(false);
  // one photo = one dose: a token taken for another order or patient is dropped (and stays dropped)
  // BUG-0360: a carried slot's dose is saved on (and its photo taken for) the earlier order
  const orderNow = open?.entry?.item ? slotOrder(open.entry.item, open.entry.slot) : '';
  useEffect(() => {
    setLabelState((st) => (st.s === 'read' && !sameLabelContext(st.ctx, { order: orderNow, patient: patientUuid }) ? { s: 'otherDose' } : st));
  }, [orderNow, patientUuid]);

  // BUG-0361: a carried slot is given at the earlier order's dose (on the slot, module 1.7.8+; not named = no save)
  const slotDose = useSlotOrderDose(open?.entry?.item, open?.entry?.slot, open?.mode === 'given');
  // BUG-0363: a refusal (and its "Record as Not given") is scrolled into view and focused, so it is never below the fold
  const problemRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const wrap = problemRef.current;
    if (!problem || !wrap) {
      return;
    }
    wrap.scrollIntoView?.({ block: 'center' });
    const msg = wrap.querySelector<HTMLElement>('[role="alert"]') ?? wrap;
    msg.focus?.({ preventScroll: true });
  }, [problem]);

  const entry = open?.entry;
  const item = entry?.item;
  if (!open || !item || !entry) {
    return null;
  }
  const mode = open.mode;
  const carried = isEarlierOrderSlot(item, entry.slot);
  const doseCtx: LabelContext = { order: slotOrder(item, entry.slot), patient: patientUuid };
  // the same rule in this render (before the effect above runs): never show or send another dose's token
  const labelState: LabelState = labelRaw.s === 'read' && !sameLabelContext(labelRaw.ctx, doseCtx) ? { s: 'otherDose' } : labelRaw;
  const now = fixedNow ?? new Date();
  const given = mode === 'given';
  const drug = drugName(item);
  // BUG-0361: the order this dose belongs to, as it was ordered (a carried slot: the earlier order's dose and route)
  const doseItem: MarItem =
    slotDose.state === 'ready' ? { ...item, dose: slotDose.dose, doseUnits: slotDose.doseUnits, route: slotDose.route ?? item.route } : item;
  const earlierDose = slotDose.state === 'ready';
  const doseWaiting = given && slotDose.state === 'missing';
  const line = doseLine(doseItem);
  const prn = item.kind === 'PRN';
  const at = changeTime && atText ? new Date(atText) : now;
  const atValid = !changeTime || (atText !== '' && Number.isFinite(at.getTime()) && at.getTime() <= now.getTime() + 60_000 && at.getTime() >= now.getTime() - 24 * 3600_000);
  const timing = given && !prn ? timingOf(entry.slot, at) : undefined;
  const needTiming = given && (timing === 'early' || timing === 'late' || forceTiming);
  const timingWords = timing === 'early' ? words.early : words.late;
  const timingReason = timingKey === 'other' ? timingOther.trim() : timingKey ? (timingWords[timingKey] ?? '') : '';
  const hits = allergyHitsOf(item);
  const other = otherOrderOf?.(item);
  const otherText = given ? otherOrderWords(item, other?.dose, Boolean(other?.warned), now) : undefined;
  const allergyStop = given && (Boolean(item.allergyMatch) || forceAllergy);
  const reasons: ReadonlyArray<{ key: string; uuid: string }> = mode === 'held' ? HELD_REASONS : NOT_GIVEN_REASONS;
  const reasonWords = mode === 'held' ? words.held : words.notGiven;
  const reasonOther = OTHER_REASON_UUIDS.includes(reason);
  const prnFor = givenFor === 'other' ? givenForOther.trim() : givenFor?.startsWith('cond:') ? givenFor.slice(5) : (givenFor ?? '');
  const freeDose = typeof doseItem.dose !== 'number';
  // never the renewed order's dose for a carried slot: nothing is sent until the earlier order's dose is known
  const doseNumber = doseWaiting ? Number.NaN : freeDose ? Number(dose) : (doseItem.dose as number);
  const injection = isInjectionRoute(doseItem.route?.display);
  const siteText = site === 'other' ? siteOther.trim() : site ? words.site[site] : '';
  const highAlert = Boolean(item.highAlert);
  const aiLabel = mode2nd === 'ai_label';
  const labelOffered = given && aiLabel && label !== 'off';
  const labelRequired = given && aiLabel && highAlert;
  const second = given && highAlert && (mode2nd === 'optional' || mode2nd === 'required_for_high_alert') ? mode2nd : undefined;
  const identityShown = Boolean(patient && displayName(patient));
  const skipText = skipKey === 'other' ? labelNote.trim() : skipKey ? (words.labelSkip[skipKey] ?? '') : '';
  const tokenless = labelState.s === 'read' && !labelState.json;
  const patientName = patient ? displayName(patient) : '';
  const patientId = patient ? displayIdentifier(patient.identifier?.find((i) => i.use === 'official') ?? patient.identifier?.[0]) : '';
  const patientLine = identityShown ? [patientName, patientId].filter(Boolean).join(' · ') : '';

  // what is missing, in the order of the sheet (the line above Save names the first)
  const missing: Array<string> = [];
  if (!identityShown) {
    missing.push(patientError ? t('marPatientFailedNote', "Saving is off until the patient's name and ID load.") : t('marPatientLoadingNote', "Loading the patient's name and ID…"));
  }
  if (!online) {
    missing.push(t('marOfflineSave', 'Offline. Connect to record this dose.'));
  }
  if (!visit?.uuid) {
    missing.push(t('marNoVisitSave', '{{name}} has no active visit. Start a visit to record medicines.', named(patientName)));
  }
  if (allergyStop && (!allergyKey || (allergyKey === 'other' && !allergyNote.trim()))) {
    missing.push(t('marAddAllergyWhy', 'Add why you are giving it.'));
  }
  if (given && slotDose.state === 'missing') {
    missing.push(t('marEarlierDoseMissingNote', "Saving is off: the earlier order's dose is not in the list."));
  } else if (given && freeDose && !(doseNumber > 0)) {
    missing.push(t('marAddDose', 'Enter the dose given.'));
  }
  if (!atValid) {
    missing.push(t('marTimeBounds', 'Choose a time in the last 24 hours, not in the future.'));
  }
  if (needTiming && !timingReason) {
    missing.push(timing === 'early' ? t('marAddEarlyReason', 'Add the early reason.') : t('marAddLateReason', 'Add the late reason.'));
  }
  if (given && prn && !prnFor) {
    missing.push(t('marAddPrnFor', 'Choose what it is for.'));
  }
  if (!given && !reason) {
    missing.push(mode === 'held' ? t('marAddHeldReason', 'Choose why it is held.') : t('marAddNotGivenReason', 'Choose why it was not given.'));
  }
  if (!given && reasonOther && !note.trim()) {
    missing.push(t('marAddOtherNote', 'Add a note for Other.'));
  }
  if (needOverride && !override.trim()) {
    missing.push(needOverride === 'weight' ? t('marAddWeightReason', 'Add why you give it without a recent weight.') : t('marAddRouteReason', 'Add the reason for the route.'));
  }
  if (labelState.s === 'reading') {
    missing.push(t('marReadingLabel', 'Reading the label…'));
  }
  if (labelRequired) {
    const st = labelState.s;
    if (!labelOffered) {
      // features.medLabel off / gateway down: recorded as "not_done" with the user's reason
      if (!skipText) {
        missing.push(t('marAddSkipReason', 'Add why the label was not checked.'));
      }
    } else if (st === 'idle') {
      missing.push(t('marCheckLabelFirst', 'Check the label first (high-alert medicine).'));
    } else if ((st === 'unavailable' || st === 'skipped' || st === 'expired' || st === 'otherDose' || tokenless) && !skipText) {
      missing.push(t('marAddSkipReason', 'Add why the label was not checked.'));
    }
  }
  // tap budget 2026-12-24: "I checked, it's correct: save" is the choice and the save in one tap (the reason typed first)
  const mismatchLine = t('marResolveMismatch2', 'Retake the photo, say why it is correct and tap "I checked, it\'s correct: save", or don\'t give it.');
  if (verdict?.kind === 'mismatch' && !(labelChecked && labelNote.trim())) {
    missing.push(mismatchLine);
  }
  if (verdict?.kind === 'required' && !skipText) {
    // 400 labelCheckRequired (1.7.1): the server could not verify the label check (no / invalid / expired token, AI
    // down). The dose is accepted as "not_done" with the nurse's reason in obs 121, so the reason chips open
    missing.push(t('marAddSkipReason', 'Add why the label was not checked.'));
  }
  if (verdict?.kind === 'unreadable' && !skipText) {
    missing.push(t('marResolveUnreadable', 'Retake the photo, or add why you give it without the label check.'));
  }
  if (second === 'required_for_high_alert') {
    missing.push(t('marSecondCheckNotOnPhone', "A second check is required, and this phone can't record one yet. Ask your system administrator to set the second check to the label photo."));
  }

  const draft = (checkedNow: boolean): DoseDraft => {
    const labelJson = labelState.s === 'read' ? labelState.json : undefined;
    const allergyUuid = allergyKey ? ALLERGY_OVERRIDES.find((x) => x.key === allergyKey)?.uuid : undefined;
    return {
      outcome: mode,
      item,
      ...(entry.slot ? { slot: entry.slot } : {}),
      at,
      ...(!given ? { reason } : {}),
      ...(note.trim() ? { note: note.trim() } : {}),
      ...(given && Number.isFinite(doseNumber) && doseNumber > 0 ? { doseGiven: doseNumber } : {}),
      ...(given && siteText ? { site: siteText } : {}),
      ...(needTiming && timingReason ? { timingReason } : {}),
      ...(given && prn && prnFor ? { givenFor: prnFor } : {}),
      ...(given && needOverride && override.trim() ? { overrideReason: override.trim() } : {}),
      ...(allergyStop && allergyUuid ? { allergyOverride: allergyUuid, ...(allergyNote.trim() ? { allergyOverrideNote: allergyNote.trim() } : {}) } : {}),
      ...(given && labelJson ? { labelCheck: labelJson } : {}),
      ...(given && verdict?.kind === 'mismatch' && checkedNow ? { labelOverride: true, labelNote: labelNote.trim() } : {}),
      ...(given && verdict?.kind !== 'mismatch' && skipText ? { labelNote: skipText } : {}),
    };
  };

  /** The server's refusal → the field it names opens (the same uuid is kept: nothing was saved). */
  const mapRefusal = (code: MarCode, message?: string) => {
    setShowErrors(true);
    if ((code === 'orderNotActive' || code === 'doseMismatch') && carried && given) {
      // BUG-0360: a Given for a dose time of the earlier order after it was renewed or changed: the sheet stays open
      // with the server's words and a one-tap switch to Not given (nothing was saved). BUG-0361: the same for a dose
      // the server says is not the earlier order's dose (its words name that dose).
      setProblem({
        kind: 'refused',
        code,
        message:
          message ??
          (code === 'doseMismatch'
            ? t('marRefusedEarlierSlotDose', "Not recorded. The dose given is not the earlier order's dose. Record it as Not given and ask the prescriber.")
            : t('marRefusedEarlierSlotGiven', 'Not recorded. This dose was due on the earlier order, before it was changed. Record it as Not given and ask the prescriber.')),
      });
      return;
    }
    if (CLOSE_CODES.includes(code)) {
      // BUG-0352: the server's own words; plain words per refusal when it sends none
      const fallback =
        code === 'duplicate'
          ? t('marRefusedDuplicate', 'Not recorded. This dose is already recorded. Check Given and recorded before you give it again.')
          : code === 'tooSoon'
            ? t('marRefusedTooSoon', 'Not recorded. It is too soon after the last dose. Check when it was last given.')
            : code === 'prnLimit'
              ? t('marRefusedPrnLimit', 'Not recorded. The most doses allowed in 24 hours are already given.')
              : code === 'orderNotActive'
                ? t('marRefusedOrderNotActive', 'Not recorded. This order is no longer active. Check All medicines.')
                : t('marNotRecordedRefresh', 'Not recorded. The list was reloaded: check the dose.');
      onListNote(message ?? fallback);
      onClose();
      return;
    }
    if (code === 'timingReasonRequired') {
      setForceTiming(true);
    } else if (code === 'allergyReasonRequired') {
      setForceAllergy(true);
    } else if (code === 'paediatricWeight' && !/^Not recorded/i.test(message ?? '')) {
      setNeedOverride('weight');
    } else if (code === 'routeChange') {
      setNeedOverride('route');
    } else if (code === 'labelMismatch' || code === 'labelUnreadable' || code === 'labelCheckRequired') {
      // said once, in the label step, with its choices
      setVerdict({ kind: code === 'labelMismatch' ? 'mismatch' : code === 'labelUnreadable' ? 'unreadable' : 'required', message });
      setProblem(null);
      return;
    }
    setProblem({ kind: 'refused', code, message });
  };

  const save = async (opts?: { confirmMismatch?: boolean }) => {
    if (inFlight.current) {
      return;
    }
    // the mismatch is resolved by the user's own tap on "I checked, it's correct: save" with a reason (never by Save)
    const checkedNow = labelChecked || (opts?.confirmMismatch === true && verdict?.kind === 'mismatch' && Boolean(labelNote.trim()));
    if (opts?.confirmMismatch) {
      if (!labelNote.trim()) {
        setShowErrors(true);
        return;
      }
      setLabelChecked(true);
    }
    const blocking = checkedNow ? missing.filter((m) => m !== mismatchLine) : missing;
    if (labelRaw.s === 'read' && labelState.s === 'otherDose') {
      // taken for another order / patient: never sent, ask for a new photo
      setLabelState({ s: 'otherDose' });
      setVerdict(null);
      setShowErrors(true);
      return;
    }
    if (labelState.s === 'read' && labelState.json && !labelTokenFresh(labelState.readAt)) {
      // the signed extraction is older than the server accepts: never send it, ask for a new photo
      setLabelState({ s: 'expired' });
      setVerdict(null);
      setShowErrors(true);
      return;
    }
    if (blocking.length) {
      setShowErrors(true);
      return;
    }
    inFlight.current = true;
    setBusy(true);
    setProblem(null);
    const d = draft(checkedNow);
    try {
      const body = buildDoseBody({ uuid, patientUuid, visitUuid: visit!.uuid, locationUuid, draft: d });
      await atSpot(
        {
          item: `dose:${entry.key}`,
          what: `${given ? t('marGiven', 'Given') : mode === 'held' ? t('marHeld', 'Held') : t('marNotGiven', 'Not given')}: ${drug}`,
          record: `/patient/${encodeURIComponent(patientUuid)}/medicines?view=due`,
          typed: note,
          tell: (e) => ({ detail: marRefusal(e)?.message ?? undefined }),
        },
        async (spot) => {
      const res = await saveDose(body);
      renew();
      const notCounted = given ? labelNotCounted(res.record) : undefined;
      const otherOrder = otherOrderWarning(savedWarnings(res.record));
      const onEarlier = savedOnEarlierOrder(savedWarnings(res.record));
      // LABEL_TOKEN_CONTEXT / _INVALID: the server stored the label check as not_done (the photo was not counted)
      const result = given ? (savedLabelResult(res.record) ?? (notCounted ? 'not_done' : undefined)) : undefined;
      const r = reasons.find((x) => x.uuid === reason);
      onSaved({
        uuid: body.uuid,
        entryKey: entry.key,
        drug,
        outcome: mode,
        at: d.at.toISOString(),
        ...(!given ? { reason: r ? reasonWords[r.key] : '' } : {}),
        ...(result ? { label: result } : {}),
        ...(notCounted ? { labelNotCounted: notCounted } : {}),
        ...(otherOrder ? { otherOrder } : {}),
        ...(onEarlier ? { earlierOrder: true } : {}),
      }, spot.toast);
      if (res.outcome === 'already-saved') {
        spot.toast(t('marSavedFirstTry', 'Recorded. It reached the server the first time.'), 'info');
      }
      spot.leave(onClose); // BUG-0450: never closes a sheet opened meanwhile for another dose or patient
        },
      );
    } catch (e) {
      if (isNotSaved(e)) {
        setProblem({ kind: 'unknown' }); // the same uuid on Try again: it cannot be recorded twice
      } else if (isSaveConflict(e)) {
        renew();
        setProblem({ kind: 'conflict' });
      } else if (httpStatus(e) === 403) {
        setProblem({ kind: 'forbidden' });
      } else {
        const r = marRefusal(e);
        const said = serverMessage(e);
        if (r) {
          mapRefusal(r.code, r.message);
        } else if (said && /^Not recorded\b/.test(said)) {
          // a refusal without its code (another REST path): the server's words, nothing was saved
          setProblem({ kind: 'refused', message: said });
        } else {
          setProblem({ kind: 'failed' });
        }
      }
    } finally {
      inFlight.current = false;
      if (alive.current) {
        setBusy(false);
      }
    }
  };

  const takePhoto = () => {
    setVerdict((v) => (v?.kind === 'required' ? null : v));
    fileRef.current?.click();
  };
  const onFile = async (ev: React.ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    ev.target.value = ''; // the photo is not kept in the input
    if (!file) {
      return;
    }
    // a new photo replaces the last extraction and its token; it is for THIS dose only (order + patient)
    const ctx: LabelContext = { order: slotOrder(item, entry.slot), patient: patientUuid };
    setLabelState({ s: 'reading' });
    setVerdict(null);
    setLabelChecked(false);
    const photo = await prepareLabelPhoto(file, { maxPx: LABEL_MAX_PX, maxBytes: LABEL_MAX_BYTES });
    if (!alive.current) {
      return;
    }
    if (photo.kind !== 'ready') {
      setLabelState({ s: 'unavailable', why: photo.kind });
      return;
    }
    const res = await readLabel(gatewayBase, photo.blob, ctx);
    if (!alive.current) {
      return; // the sheet closed meanwhile: the reply (and its token) is dropped
    }
    if (res.kind === 'read') {
      setLabelState({ s: 'read', reply: res.reply, json: labelCheckJson(res.reply), readAt: Date.now(), ctx });
      if (!res.reply.legible) {
        setVerdict({ kind: 'unreadable' });
      }
    } else {
      setLabelState({ s: 'unavailable', why: res.why });
      setSkipKey(res.why === 'forbidden' || res.why === 'off' || res.why === 'noAnswer' ? 'checkNotAvailable' : undefined);
    }
  };

  const fieldErr = (show: boolean, text: string) => (showErrors && show ? text : undefined);
  const spokenSave = given
    ? t('marSaveGivenSpoken', 'Save: {{drug}} given to {{name}}', { drug, name: patientName, ...noEsc }) + (allergyStop ? ` ${t('marWithAllergyWarning', 'with allergy warning')}` : '')
    : mode === 'held'
      ? t('marSaveHeldSpoken', 'Save: {{drug}} held for {{name}}', { drug, name: patientName, ...noEsc })
      : t('marSaveNotGivenSpoken', 'Save: {{drug}} not given to {{name}}', { drug, name: patientName, ...noEsc });
  const problemText = problem
    ? problem.kind === 'unknown'
      ? t('marNotConfirmed', 'Not confirmed. The server did not answer. Tap Try again. It is sent once, so it will not be recorded twice.')
      : problem.kind === 'conflict'
        ? t('marConflict', 'Not recorded. The server could not confirm this save, so it was not sent again. Check the due list, then tap Save to try once more.')
        : problem.kind === 'forbidden'
          ? t('notForRole', 'Not available for your role.')
          : problem.kind === 'offline'
            ? t('marOfflineSave', 'Offline. Connect to record this dose.')
            : problem.kind === 'refused' && problem.message
              ? problem.message
              : t('marNotRecordedTry', 'Not recorded. Try again.')
    : undefined;
  const saveWord = given ? t('marSaveGiven', 'Save: given') : mode === 'held' ? t('marSaveHeld', 'Save: held') : t('marSaveNotGiven', 'Save: not given');
  const title = given
    ? prn
      ? t('marGiveAsNeeded', 'Give as needed')
      : t('marConfirmGiven', 'Confirm: given')
    : mode === 'held'
      ? t('marConfirmHeld', 'Held')
      : t('marConfirmNotGiven', 'Not given');
  const skipBlock = (
    <>
      <ChipChoices<string>
        label={t('marWhyNoLabel', 'Why was the label not checked?')}
        options={LABEL_SKIP.map((k) => ({ key: k, label: words.labelSkip[k] }))}
        value={skipKey}
        onChange={setSkipKey}
        error={fieldErr(!skipText, t('marAddSkipReason', 'Add why the label was not checked.'))}
      />
      {skipKey === 'other' ? <Field label={t('marSayWhy', 'Say why (required)')} value={labelNote} maxLength={500} onChange={(e) => setLabelNote(e.target.value)} /> : null}
    </>
  );

  return (
    <Sheet
      open
      onClose={onClose}
      // H4: name + ID stay on screen with the medicine while the sheet scrolls (right patient, right medicine)
      kicker={
        <span data-testid="mar-sheet-who" style={{ display: 'block', overflowWrap: 'anywhere', font: '600 var(--fs-sm) / 1.3 var(--font-sans)', letterSpacing: 0, textTransform: 'none', color: 'var(--ink)', marginBottom: 4 }}>
          {[patientLine, drug].filter(Boolean).join(' · ')}
        </span>
      }
      title={title}
      footer={
        // the whole footer row (the sheet's footer has two columns; in one of them "Save: given" broke over two lines)
        <div style={{ display: 'grid', gap: 8, gridColumn: '1 / -1' }}>
          {missing.length ? (
            <p className={kitStyles.small} role="status" data-testid="mar-save-reason" style={{ margin: 0 }}>
              {missing[0]}
            </p>
          ) : null}
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
            <LeaveButton saving={busy} onLeave={onClose}>
              {t('cancel', 'Cancel')}
            </LeaveButton>
            <Button variant="primary" onClick={() => void save()} disabled={busy || missing.length > 0} aria-label={spokenSave}>
              {busy ? t('saving', 'Saving…') : problem?.kind === 'unknown' ? t('tryAgain', 'Try again') : saveWord}
            </Button>
          </div>
        </div>
      }
    >
      {/* BUG-0424: a long one-word name (or medicine) wraps inside the sheet, never runs off its edge */}
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 12, overflowWrap: 'break-word' }} data-testid="dose-sheet">
        {allergyStop ? (
          <Alert
            level="critical"
            role="alert"
            word={t('allergyAlert', 'Allergy alert')}
            title={
              hits.length
                ? t('marAllergyStopTitle', 'Allergy: {{allergen}}. {{drug}} matches this allergy.', {
                    allergen: hits
                      .map((h) => [h.allergy.allergen, h.allergy.reactions.join(', '), h.allergy.severity !== 'unknown' ? h.allergy.severity : ''].filter(Boolean).join(', '))
                      .join('; '),
                    drug,
                    ...noEsc,
                  })
                : t('marAllergyStopTitleGeneric', '{{drug}} matches a recorded allergy.', { drug, ...noEsc })
            }
          />
        ) : null}
        {/* 1. patient: two identifiers (name + ID), NPSG.01.01.01 */}
        <section aria-label={t('marPatient', 'Patient')}>
          {identityShown && patient ? (
            <>
              <p style={{ margin: 0 }}>
                <b>{patientName}</b>
              </p>
              <p className={kitStyles.small} style={{ margin: 0 }}>
                {patientMetaShort(patient, t)}
              </p>
              <p className={kitStyles.small} style={{ margin: 0 }}>
                {t('marCheckWristband', 'Check the wristband: name and ID.')}
              </p>
            </>
          ) : (
            <p className={kitStyles.small} role="status">
              {patientError && !patientLoading
                ? t('marPatientFailed', "The patient's name and ID didn't load. Close this and try again.")
                : t('marPatientLoadingNote', "Loading the patient's name and ID…")}
            </p>
          )}
        </section>
        {/* 2. allergies (the soft stop sits right under them) */}
        {allergiesFailed ? (
          <SectionError message={t('marAllergiesFailed', "Allergies didn't load. Try again before you give a medicine.")} onRetry={() => onReloadAllergies?.()} />
        ) : !allergies ? (
          <p className={kitStyles.small} role="status" style={{ margin: 0 }}>
            <b>{t('marAllergiesNotYet', 'Allergies are still loading. Ask the patient before you give this medicine.')}</b>
          </p>
        ) : allergiesUpdating ? (
          <p className={kitStyles.small} role="status" style={{ margin: 0 }}>
            {t('allergiesStillLoading', 'Allergies are still loading. There may be more than these.')}
          </p>
        ) : null}
        {allergies?.length ? (
          <p className={kitStyles.small} style={{ margin: 0 }}>
            <b>{t('allergiesShort', 'Allergies: {{list}}', { list: allergies.map((a) => a.allergen).join(', '), ...noEsc })}</b>
          </p>
        ) : null}
        {allergyStop ? (
          <div>
            <ChipChoices<AllergyOverrideKey>
              label={t('marAllergyWhy', 'Why are you giving it?')}
              options={ALLERGY_OVERRIDES.map((o) => ({ key: o.key, label: words.allergy[o.key] }))}
              value={allergyKey}
              onChange={setAllergyKey}
              error={fieldErr(!allergyKey, t('marAddAllergyWhy', 'Add why you are giving it.'))}
            />
            {allergyKey === 'other' ? (
              <Field
                label={t('marSayWhy', 'Say why (required)')}
                value={allergyNote}
                autoFocus
                maxLength={500}
                onChange={(e) => setAllergyNote(e.target.value)}
                error={fieldErr(!allergyNote.trim(), t('marAddAllergyWhy', 'Add why you are giving it.'))}
              />
            ) : allergyKey ? (
              <Field label={t('marAddNoteOptional', 'Add a note (optional)')} value={allergyNote} maxLength={500} onChange={(e) => setAllergyNote(e.target.value)} />
            ) : null}
          </div>
        ) : null}
        {/* 3. drug, as ordered */}
        <section aria-label={t('marMedicine', 'Medicine')}>
          <p style={{ margin: 0 }}>
            <b>{drug}</b>
            {item.drug?.dosageForm?.display ? <span className={kitStyles.small}> · {item.drug.dosageForm.display}</span> : null}
          </p>
          {carried && entry.slot ? (
            <p className={kitStyles.small} style={{ margin: 0 }} data-testid="mar-sheet-earlier-slot">
              {earlierSlotLine(entry.slot, now)}
            </p>
          ) : null}
          {item.dateActivated && now.getTime() - Date.parse(item.dateActivated) < 24 * 3600_000 ? (
            <p className={kitStyles.small} style={{ margin: 0 }}>
              <AlertBadge level="info">{t('marNewToday', 'New or changed today')}</AlertBadge>
            </p>
          ) : null}
          {item.dosingInstructions ? (
            <p className={kitStyles.small} style={{ margin: 0 }}>
              {item.dosingInstructions}
            </p>
          ) : null}
        </section>
        {/* BUG-0352: given on another order of the same medicine: said before Save (the server decides what is saved) */}
        {otherText ? <Alert level="warning" role="status" title={otherText} data-testid="mar-other-order-warning" /> : null}
        {/* 4. dose: fixed to the order (a different dose is a new order); free-text orders type it */}
        {given ? (
          doseWaiting ? null : freeDose ? (
            <Field
              label={t('marDoseGiven', 'Dose given')}
              inputMode="decimal"
              value={dose}
              onChange={(e) => setDose(e.target.value)}
              hint={item.dosingInstructions ? t('marOrderedAs', 'Ordered: {{text}}', { text: item.dosingInstructions, ...noEsc }) : undefined}
              error={fieldErr(!(doseNumber > 0), t('marAddDose', 'Enter the dose given.'))}
            />
          ) : (
            <p style={{ margin: 0 }} data-testid="mar-sheet-dose">
              {earlierDose
                ? t('marDoseAsOrderedEarlier', 'Dose: {{dose}} (as ordered on the earlier order)', { dose: `${formatNumber(doseItem.dose as number)} ${doseItem.doseUnits?.display ?? ''}`.trim(), ...noEsc })
                : t('marDoseAsOrdered', 'Dose: {{dose}} (as ordered)', { dose: `${formatNumber(doseItem.dose as number)} ${doseItem.doseUnits?.display ?? ''}`.trim(), ...noEsc })}
            </p>
          )
        ) : null}
        {given && doseWaiting ? (
          <Alert
            level="critical"
            role="alert"
            title={t('marEarlierDoseMissing', "The list doesn't show the earlier order's dose, so this dose can't be saved here. Record it as Not given and ask the prescriber, or ask your clinic admin.")}
            data-testid="mar-earlier-dose-error"
          />
        ) : null}
        {given && !doseWaiting ? (
          <PaediatricWeightLine patientUuid={patientUuid} birthDate={patient?.birthDate} dose={freeDose ? dose : String(doseItem.dose)} doseUnit={doseItem.doseUnits?.display ?? undefined} />
        ) : null}
        {/* 5. route (the order's) */}
        {doseItem.route?.display ? <p style={{ margin: 0 }}>{t('marRoute', 'Route: {{route}}', { route: doseItem.route.display, ...noEsc })}</p> : null}
        {needOverride ? (
          <Field
            label={needOverride === 'weight' ? t('marWeightReason', 'Why give it without a recent weight?') : t('marRouteReason', 'Reason for the route')}
            value={override}
            maxLength={500}
            onChange={(e) => setOverride(e.target.value)}
            error={fieldErr(!override.trim(), t('marRequired', 'Required.'))}
          />
        ) : null}
        {/* 6. site, for injections */}
        {given && injection ? (
          <div>
            <ChipChoices<string> label={t('marSite', 'Site (optional)')} options={SITES.map((k) => ({ key: k, label: words.site[k] }))} value={site} onChange={setSite} />
            {site === 'other' ? <Field label={t('marSiteOther', 'Site')} value={siteOther} maxLength={100} onChange={(e) => setSiteOther(e.target.value)} /> : null}
          </div>
        ) : null}
        {/* 7. time and timing */}
        <div>
          {!changeTime ? (
            <p style={{ margin: 0 }}>
              {t('marNowAt', 'Now, {{time}}', { time: hhmm(now) })}{' '}
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setChangeTime(true);
                  setAtText(dayjs(now).format('YYYY-MM-DDTHH:mm'));
                }}
                aria-label={t('marChangeTime', 'Change the time')}
              >
                {t('change', 'Change')}
              </Button>
            </p>
          ) : (
            <Field
              label={given ? t('marTimeGiven', 'Time given') : t('marTime', 'Time')}
              type="datetime-local"
              value={atText}
              min={dayjs(now).subtract(24, 'hour').format('YYYY-MM-DDTHH:mm')}
              max={dayjs(now).format('YYYY-MM-DDTHH:mm')}
              onChange={(e) => setAtText(e.target.value)}
              error={fieldErr(!atValid, t('marTimeBounds', 'Choose a time in the last 24 hours, not in the future.'))}
            />
          )}
          {entry.slot && given && timing ? (
            <p className={kitStyles.small} style={{ margin: 0 }} data-testid="mar-timing">
              {timing === 'late'
                ? t('marLateLine', 'Late: due {{due}}, window closed {{end}}', {
                    due: dueTime(entry.slot.scheduled, t, now, true),
                    end: windowTime(entry.slot.windowEnd, entry.slot.scheduled, t, now),
                  })
                : timing === 'early'
                  ? t('marEarlyLine', 'Early: due {{due}}, window opens {{start}}', {
                      due: dueTime(entry.slot.scheduled, t, now, true),
                      start: windowTime(entry.slot.windowStart, entry.slot.scheduled, t, now),
                    })
                  : t('marOnTimeLine', 'On time (due {{due}})', { due: dueTime(entry.slot.scheduled, t, now, true) })}
            </p>
          ) : null}
          {needTiming ? (
            <>
              <ChipChoices<string>
                label={timing === 'early' ? t('marEarlyReason', 'Early reason') : t('marLateReason', 'Late reason')}
                options={(timing === 'early' ? EARLY_REASONS : LATE_REASONS).map((k) => ({ key: k, label: timingWords[k] }))}
                value={timingKey}
                onChange={setTimingKey}
                error={fieldErr(!timingReason, timing === 'early' ? t('marAddEarlyReason', 'Add the early reason.') : t('marAddLateReason', 'Add the late reason.'))}
              />
              {timingKey === 'other' ? <Field label={t('marSayWhy', 'Say why (required)')} value={timingOther} maxLength={300} autoFocus onChange={(e) => setTimingOther(e.target.value)} /> : null}
            </>
          ) : null}
        </div>
        {/* as needed: the interval facts and what it is for (required) */}
        {given && prn ? (
          <div>
            {item.prn?.last?.actual ? (
              <p className={kitStyles.small} style={{ margin: 0 }}>
                {[
                  t('marLastGiven', 'Last given {{time}}', { time: formatClinicalDateTime(item.prn.last.actual, t, now) }),
                  typeof item.prn.givenLast24h === 'number' ? t('marIn24h', '{{n}} in 24 h', { n: item.prn.givenLast24h }) : '',
                  item.prn.nextAllowedAt ? t('marNextAllowed', 'next allowed from {{time}}', { time: formatClinicalDateTime(item.prn.nextAllowedAt, t, now) }) : '',
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            ) : null}
            <ChipChoices<string>
              label={t('marGivenFor', 'Given for')}
              options={
                prnReasonOptions(item.asNeededCondition, [
                  { key: 'Pain', label: t('marForPain', 'Pain') },
                  { key: 'Fever', label: t('marForFever', 'Fever') },
                  { key: 'Nausea', label: t('marForNausea', 'Nausea') },
                ]).options
              }
              value={givenFor && givenFor !== 'other' ? givenFor : undefined}
              onChange={setGivenFor}
              after={
                <ChipButton pressed={givenFor === 'other'} onClick={() => setGivenFor('other')}>
                  {t('other', 'Other')}
                </ChipButton>
              }
              error={fieldErr(!prnFor, t('marAddPrnFor', 'Choose what it is for.'))}
            />
            {givenFor === 'other' ? <Field label={t('marSayWhat', 'What is it for? (required)')} value={givenForOther} maxLength={200} autoFocus onChange={(e) => setGivenForOther(e.target.value)} /> : null}
          </div>
        ) : null}
        {/* Not given / Held: the reason */}
        {!given ? (
          <div>
            <ChipChoices<string>
              label={mode === 'held' ? t('marHeldWhy', 'Held (clinical decision): why?') : t('marNotGivenWhy', 'Why was it not given?')}
              options={reasons.map((r) => ({ key: r.uuid, label: reasonWords[r.key] }))}
              value={reason || undefined}
              onChange={setReason}
              error={fieldErr(!reason, t('marChooseReason', 'Choose a reason.'))}
            />
            {mode === 'held' ? <p className={kitStyles.small}>{t('marHeldTell', 'The prescriber is not told automatically. Tell them if the order should change.')}</p> : null}
            {/* tap budget 2026-12-24: the other outcome's reasons on this sheet; one tap switches and chooses it */}
            <div data-testid="mar-other-outcome-reasons">
              <ChipChoices<string>
                label={mode === 'held' ? t('marOrNotGivenWhy', 'Or not given (patient, supply or access): why?') : t('marOrHeldWhy', 'Or held (clinical decision): why?')}
                options={(mode === 'held' ? NOT_GIVEN_REASONS : HELD_REASONS).map((r) => ({
                  key: r.uuid,
                  // "Other" says which outcome it is, so the two "Other" chips on this sheet differ
                  label:
                    r.key === 'other'
                      ? mode === 'held'
                        ? t('marOtherNotGiven', 'Other, not given')
                        : t('marOtherHeld', 'Other, held')
                      : (mode === 'held' ? words.notGiven : words.held)[r.key],
                }))}
                value={undefined}
                onChange={(r) => onSwitch(mode === 'held' ? 'not_given' : 'held', { reason: r, ...(note.trim() ? { note } : {}) })}
              />
            </div>
          </div>
        ) : null}
        {/* 8. high alert (always), then the label step or the second check */}
        {given && highAlert ? (
          <Alert level="critical" role="status" title={t('marHighAlertLine', 'High-alert medicine. Check the patient, drug, dose and route again before you give it.')}>
            {item.highAlertClasses?.length ? item.highAlertClasses.join(', ') : undefined}
          </Alert>
        ) : null}
        {second ? (
          <Alert level="warning" role="status" title={t('marSecondCheckLine', 'High-alert medicine. A second nurse or doctor must check it on their own: patient, drug, dose, route and, for infusions, the rate.')}>
            {second === 'optional' ? t('marSecondCheckOptional', 'A second check is optional here. This phone does not record the checker yet.') : undefined}
          </Alert>
        ) : null}
        {labelOffered ? (
          <LabelStep
            fileId={fileId}
            required={labelRequired}
            state={labelState}
            verdict={verdict}
            checking={label === 'checking'}
            drug={drug}
            line={line}
            onTake={takePhoto}
            onSkip={() => setLabelState({ s: 'skipped' })}
            onConfirmChecked={() => void save({ confirmMismatch: true })}
            confirmBlocked={busy || missing.some((m) => m !== mismatchLine)}
            confirmSpoken={t('marICheckedSaveSpoken', "I checked the label, it's correct. Save: {{drug}} given to {{name}}", { drug, name: patientName, ...noEsc })}
            labelNote={labelNote}
            onLabelNote={setLabelNote}
            onDontGive={() => onSwitch('not_given')}
            showErrors={showErrors}
            skipBlock={skipBlock}
          />
        ) : labelRequired || verdict?.kind === 'required' ? (
          <div data-testid="mar-label-off">
            {verdict?.kind === 'required' ? (
              <Alert level="warning" role="alert" title={verdict.message ?? t('marLabelNotVerified', "The label check couldn't be verified. Choose why, then save.")} />
            ) : (
              <Alert level="warning" role="status" title={t('marLabelOff', "The label check isn't working right now. Check the label yourself.")} />
            )}
            {skipBlock}
          </div>
        ) : null}
        <input
          ref={fileRef}
          id={fileId}
          type="file"
          accept="image/*"
          capture="environment"
          hidden
          aria-hidden="true"
          tabIndex={-1}
          data-testid="mar-label-input"
          onChange={(e) => void onFile(e)}
        />
        {/* 9. note */}
        <TextAreaField
          label={!given && reasonOther ? t('marNoteRequired', 'Note (required for Other)') : t('marNoteOptional', 'Note (optional)')}
          value={note}
          rows={2}
          maxLength={1000}
          onChange={(e) => setNote(e.target.value)}
          error={fieldErr(!given && reasonOther && !note.trim(), t('marAddOtherNote', 'Add a note for Other.'))}
        />
        {problemText ? (
          // BUG-0363: scrolled into view and focused when it appears (the effect above), the way out right under it
          <div ref={problemRef} style={{ display: 'grid', gap: 8, scrollMarginBlock: 16 }} data-testid="mar-sheet-problem">
            <Alert level={problem?.kind === 'forbidden' || problem?.kind === 'offline' ? 'warning' : 'critical'} role="alert" tabIndex={-1} title={problemText} />
            {problem?.kind === 'refused' && (problem.code === 'orderNotActive' || problem.code === 'doseMismatch') && carried && given ? (
              <Button variant="secondary" onClick={() => onSwitch('not_given')} data-testid="mar-switch-not-given">
                {t('marRecordNotGivenInstead', 'Record as Not given')}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
    </Sheet>
  );
}

// ---------------- Check the label ----------------

function LabelStep({
  fileId,
  required,
  state,
  verdict,
  checking,
  drug,
  line,
  onTake,
  onSkip,
  onConfirmChecked,
  confirmBlocked,
  confirmSpoken,
  labelNote,
  onLabelNote,
  onDontGive,
  showErrors,
  skipBlock,
}: {
  fileId: string;
  required: boolean;
  state: LabelState;
  verdict: LabelVerdict;
  checking: boolean;
  drug: string;
  line: string;
  onTake: () => void;
  onSkip: () => void;
  /** "I checked, it's correct: save" (the explicit choice and the save in one tap; needs the reason). */
  onConfirmChecked: () => void;
  /** Something else still blocks the save (patient not loaded, offline, …): the footer line says what. */
  confirmBlocked: boolean;
  confirmSpoken: string;
  labelNote: string;
  onLabelNote: (v: string) => void;
  onDontGive: () => void;
  showErrors: boolean;
  skipBlock: React.ReactNode;
}) {
  const { t } = useTranslation();
  const reply = state.s === 'read' ? state.reply : undefined;
  const l = reply?.label;
  // shown to the user only; the server takes the fields from the signed token, never from here
  const readRows: Array<[string, string]> = l
    ? (
        [
          [t('marLabelDrug', 'Medicine'), [l.drug_name, l.generic_name && l.generic_name !== l.drug_name ? `(${l.generic_name})` : ''].filter(Boolean).join(' ')],
          [t('marLabelStrength', 'Strength'), strengthText(l.strength)],
          [t('marLabelForm', 'Form / route'), [l.form, l.route].filter(Boolean).join(' · ')],
          [t('marLabelPatient', 'Patient'), [l.patient_name, l.patient_identifier].filter(Boolean).join(' · ')],
          [t('marLabelExpiry', 'Expiry'), l.expiry ? l.expiry : l.expiry_text ? t('marExpiryPrinted', '"{{text}}" (as printed)', { text: l.expiry_text, ...noEsc }) : ''],
        ] as Array<[string, string]>
      ).filter(([, v]) => v)
    : [];
  // the states below that already show the reason chips (so a labelCheckRequired refusal does not show them twice)
  const skipShownBelow =
    (required && (state.s === 'unavailable' || state.s === 'skipped' || state.s === 'expired' || state.s === 'otherDose' || (state.s === 'read' && !state.json && Boolean(reply?.legible)))) ||
    verdict?.kind === 'unreadable';
  const retake = (
    <Button variant="secondary" onClick={onTake}>
      {t('marRetake', 'Retake photo')}
    </Button>
  );
  return (
    <section aria-label={t('marCheckLabel', 'Check the label')} data-testid="mar-label-step" style={{ display: 'grid', gap: 8 }}>
      {state.s === 'idle' || (state.s === 'skipped' && !required) ? (
        <>
          <Button variant={required ? 'primary' : 'secondary'} onClick={onTake} disabled={checking} aria-controls={fileId}>
            {required ? t('marCheckLabel', 'Check the label') : t('marCheckLabelOptional', 'Check the label (optional)')}
          </Button>
          <p className={kitStyles.small} style={{ margin: 0 }}>
            {t('marCheckLabelHint', 'Photo of the medicine label. Wristband too if it fits.')}
          </p>
          {required && state.s === 'idle' ? (
            <Button size="sm" variant="ghost" onClick={onSkip}>
              {t('marSkipLabel', 'Skip the photo')}
            </Button>
          ) : null}
        </>
      ) : null}
      {state.s === 'reading' ? (
        <p className={kitStyles.small} role="status">
          {t('marReadingLabel', 'Reading the label…')}
        </p>
      ) : null}
      {verdict?.kind === 'required' ? (
        <>
          <Alert level="warning" role="alert" title={verdict.message ?? t('marLabelNotVerified', "The label check couldn't be verified. Choose why, then save.")} />
          {/* 400 labelCheckRequired: the obs 121 reason chips, unless a state below already shows them */}
          {skipShownBelow ? null : skipBlock}
        </>
      ) : null}
      {reply?.legible && readRows.length ? (
        <div data-testid="mar-label-read">
          <p className={kitStyles.small} style={{ margin: 0 }}>
            <b>{t('marLabelShows', 'Label shows')}</b>
          </p>
          <dl style={{ margin: 0, display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '2px 12px' }} className={kitStyles.small}>
            {readRows.map(([k, v]) => (
              <React.Fragment key={k}>
                <dt>{k}</dt>
                <dd style={{ margin: 0 }}>{v}</dd>
              </React.Fragment>
            ))}
          </dl>
          <p className={kitStyles.small} style={{ margin: 0 }}>
            {t('marOrderIs', 'Order: {{drug}} · {{line}}', { drug, line, ...noEsc })}
          </p>
          <p className={kitStyles.small} style={{ margin: 0 }}>
            {reply.local === false
              ? t('marReadByCloud', 'Read by the dev cloud engine ({{model}}). Synthetic labels only.', { model: reply.model ?? reply.engine ?? '', ...noEsc })
              : t('marReadBy', 'Read by {{engine}}.', { engine: [reply.engine, reply.model].filter(Boolean).join(' / ') || t('marTheModel', 'the model'), ...noEsc })}
          </p>
          {!verdict ? (
            <p className={kitStyles.small} style={{ margin: 0 }}>
              {t('marServerCompares', 'The server compares the label with the order when you save. Still check the patient and dose yourself.')}
            </p>
          ) : null}
        </div>
      ) : null}
      {state.s === 'read' && !state.json && reply?.legible ? (
        <>
          <Alert level="warning" role="status" title={t('marLabelNoToken', "The label was read, but the check can't be saved with the dose. Retake the photo, or add why.")} />
          {retake}
          {required ? skipBlock : null}
        </>
      ) : null}
      {state.s === 'expired' ? (
        <>
          <Alert level="warning" role="alert" title={t('marLabelExpired', 'The label photo is more than 5 minutes old. Retake it, or add why it was not checked.')} />
          {retake}
          {required ? skipBlock : null}
        </>
      ) : null}
      {state.s === 'otherDose' ? (
        <>
          <Alert level="warning" role="alert" title={t('marLabelOtherDose', 'This label photo was for another dose. Take a new photo for this one.')} />
          {retake}
          {required ? skipBlock : null}
        </>
      ) : null}
      {verdict?.kind === 'mismatch' ? (
        <>
          <Alert level="critical" role="alert" title={verdict.message ?? t('marLabelMismatch', "The label doesn't match the order.")} />
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {retake}
            <Button variant="danger" onClick={onDontGive}>
              {t('marDontGive', "Don't give")}
            </Button>
          </div>
          {/* tap budget 2026-12-24: the reason field is open at once; the button is the choice and the save */}
          <Field
            label={t('marWhyCorrect', "If you checked and it's correct, say why (required to give it)")}
            value={labelNote}
            maxLength={500}
            onChange={(e) => onLabelNote(e.target.value)}
            error={showErrors && !labelNote.trim() ? t('marRequired', 'Required.') : undefined}
          />
          <Button variant="primary" onClick={onConfirmChecked} disabled={confirmBlocked || !labelNote.trim()} aria-label={confirmSpoken} data-testid="mar-label-checked-save">
            {t('marICheckedSave', "I checked, it's correct: save")}
          </Button>
        </>
      ) : null}
      {verdict?.kind === 'unreadable' ? (
        <>
          <Alert level="warning" role="alert" title={verdict.message ?? t('marLabelUnreadable', "Couldn't read the label. Try again with less glare, or skip.")} />
          {retake}
          {skipBlock}
        </>
      ) : null}
      {state.s === 'unavailable' ? (
        <>
          <Alert
            level="warning"
            role="status"
            title={
              state.why === 'tooLarge' || state.why === 'unusable' || state.why === 'invalidImage'
                ? t('marPhotoUnusable', "This photo can't be used. Take it again with the camera.")
                : state.why === 'invalidContext'
                  ? t('marLabelCheckFailed', "Couldn't check the label. Try again.")
                  : t('marLabelOff', "The label check isn't working right now. Check the label yourself.")
            }
          />
          {retake}
          {required ? skipBlock : null}
        </>
      ) : null}
      {state.s === 'skipped' && required ? (
        <>
          {skipBlock}
          <Button size="sm" variant="ghost" onClick={onTake}>
            {t('marCheckLabel', 'Check the label')}
          </Button>
        </>
      ) : null}
      <p className={kitStyles.small} style={{ margin: 0 }}>
        {t('marLabelLimits', 'A label photo shows the package, not what is in the syringe. It is not a barcode check.')}
      </p>
    </section>
  );
}

// ---------------- dose history + entered in error ----------------

/** How far past now the dose history asks: covers clocks that differ between phones. */
export const HISTORY_AHEAD_MS = 5 * 60_000;

export function DoseHistorySheet({
  item,
  patientUuid,
  path,
  onClose,
  now,
  canCorrect,
  onCorrect,
}: {
  item: MarItem | null;
  patientUuid: string;
  path?: string;
  onClose: () => void;
  now: Date;
  canCorrect: (r: MarRecord) => boolean;
  onCorrect: (item: MarItem, r: MarRecord) => void;
}) {
  const { t } = useTranslation();
  const recordLine = useRecordLine();
  // the longest period the server allows (72 h), read only while the sheet is open
  // BUG-0350: to a little after now, on the real clock (`now` moves every 30 s): a dose recorded a second ago, or on a
  // phone whose clock is a bit ahead, is in the period. Not rounded: each opening is its own read, never an old answer.
  const until = useMemo(() => new Date(Date.now() + HISTORY_AHEAD_MS), [item]); // eslint-disable-line react-hooks/exhaustive-deps
  const url = item ? marHistoryUrl(path, patientUuid, until) : null;
  const { data, error, mutate } = useCurrentSWR(url, (u: string) => openmrsFetch(u).then((r) => mapPatientDue(r?.data)), { shouldRetryOnError: false });
  const mine = data?.results.find((i) => i.order === item?.order);
  const records = [...(mine?.records ?? [])].sort((a, b) => (b.actual ?? '').localeCompare(a.actual ?? ''));
  const missed = (mine?.slots ?? []).filter((s) => s.notRecorded);
  return (
    <Sheet open={Boolean(item)} onClose={onClose} kicker={t('marDoseHistory', 'Dose history · last 3 days')} title={item ? drugName(item) : ''}>
      {item ? (
        <div style={{ display: 'grid', gap: 8 }}>
          <p className={kitStyles.small} style={{ margin: 0 }}>
            {doseLine(item)}
          </p>
          {error ? (
            <SectionError message={t('marHistoryFailed', "The dose history didn't load. Try again.")} onRetry={() => void mutate()} error={error} />
          ) : !data ? (
            <SkeletonList rows={3} label={t('marHistoryLoading', 'Loading the dose history')} />
          ) : !records.length && !missed.length ? (
            <EmptyLine>{t('marHistoryEmpty', 'No doses recorded in the last 3 days.')}</EmptyLine>
          ) : (
            <List label={t('marDoseHistory', 'Dose history · last 3 days')}>
              {records.map((r) => (
                <ListRow
                  key={r.uuid}
                  title={recordLine(r, now)}
                  subtitle={r.scheduled ? t('marDueAt', 'due {{time}}', { time: formatClinicalDateTime(r.scheduled, t, now) }) : undefined}
                  trailing={
                    canCorrect(r) ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => onCorrect(item, r)}
                        aria-label={t('marInErrorNamed', 'Entered in error: {{drug}} at {{time}}', { drug: drugName(item), time: hhmm(r.actual), ...noEsc })}
                      >
                        {t('marInError', 'Entered in error')}
                      </Button>
                    ) : undefined
                  }
                />
              ))}
              {missed.map((s) => (
                <ListRow key={s.scheduled} title={t('marNotRecordedAt', 'Not recorded: due {{time}}', { time: formatClinicalDateTime(s.scheduled, t, now) })} />
              ))}
            </List>
          )}
        </div>
      ) : null}
    </Sheet>
  );
}

export function EnteredInErrorSheet({
  patientUuid,
  target,
  onClose,
  online,
  onDone,
}: {
  target: { item: MarItem; record: MarRecord } | null;
  onClose: () => void;
  online: boolean;
  onDone: (drug: string, toast: SaveSpot['toast']) => void;
  patientUuid?: string;
}) {
  const atSpot = useSaveSpot(patientUuid);
  const now = useRef(target);
  now.current = target;
  const { t } = useTranslation();
  const words = useChoiceWords();
  const recordLine = useRecordLine();
  const actuallyId = useId();
  const [why, setWhy] = useState<string | undefined>();
  const [other, setOther] = useState('');
  // the answer last tapped (kept for the stored text and for a Try again after a failed void)
  const [answered, setActually] = useState<'yes' | 'no' | 'unsure' | undefined>();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [showErrors, setShowErrors] = useState(false);
  useEffect(() => {
    setWhy(undefined);
    setOther('');
    setActually(undefined);
    setProblem(null);
    setShowErrors(false);
  }, [target?.record.uuid]);
  const given = target?.record.outcome === 'given';
  const whyText = why === 'other' ? other.trim() : why ? (words.error[why] ?? '') : '';
  const ready = Boolean(whyText) && online;
  // tap budget 2026-12-24: for a Given record the answer to "was it actually given?" is the Mark button itself
  const confirm = async (answer?: 'yes' | 'no' | 'unsure') => {
    if (!target || busy) {
      return;
    }
    if (given && answer) {
      setActually(answer);
    }
    const actually = given ? answer : undefined;
    if (!ready || (given && !actually)) {
      setShowErrors(true);
      return;
    }
    setBusy(true);
    setProblem(null);
    // stored text (plain English on purpose: the desktop shows it as is); "was it given" keeps a real double dose visible
    const actuallyText = given ? ` Dose actually given: ${actually === 'yes' ? 'yes' : actually === 'no' ? 'no' : 'not sure'}.` : '';
    const mark = target;
    const res = await atSpot({ item: `in-error:${target.record.uuid}`, what: `${t('marInErrorTitle', 'Entered in error?')} ${drugName(target.item)}`, record: patientUuid ? `/patient/${encodeURIComponent(patientUuid)}/medicines?view=due` : undefined, typed: whyText }, async (spot) => {
      const r = await voidDose(mark.record.uuid, `Entered in error: ${whyText}.${actuallyText}`);
      if (r.kind === 'done') {
        forgetMyDose(mark.record.uuid);
        onDone(drugName(mark.item), spot.toast);
      } else if (!spot.here()) {
        throw new ClientUuidError('not-saved', r.kind === 'unknown');
      }
      return r;
    }, () => now.current === mark).catch(() => undefined);
    setBusy(false);
    if (res && res.kind !== 'done' && now.current === mark) {
      setProblem(
        res.kind === 'forbidden'
          ? t('marCorrectForbidden', "You can't mark this record. Only the person who recorded it (within 24 hours) or someone allowed to correct dose records can.")
          : res.kind === 'refused' && res.message
            ? res.message
            : t('marCorrectNotConfirmed', 'Not confirmed. The server did not answer, so the record may already be marked. Check Given and recorded, then try again.'),
      );
    }
  };
  return (
    <Sheet
      open={Boolean(target)}
      onClose={onClose}
      title={t('marInErrorTitle', 'Entered in error?')}
      footer={
        given ? (
          <div style={{ display: 'grid', gap: 8, width: '100%' }} data-testid="mar-in-error-answers">
            <p className={kitStyles.small} id={actuallyId} style={{ margin: 0 }}>
              <b>{t('marActuallyGiven', 'Was the dose actually given?')}</b> {t('marActuallyGivenMarks', 'Your answer marks the record.')}
            </p>
            {!whyText ? (
              <p className={kitStyles.small} role="status" style={{ margin: 0 }}>
                {t('marChooseErrorFirst', 'Choose why it is in error first.')}
              </p>
            ) : null}
            {(
              [
                ['yes', t('marMarkWasGiven', 'It was given: mark'), t('marMarkWasGivenSpoken', 'Mark as entered in error. The dose was given.')],
                ['no', t('marMarkNotGiven', 'It was not given: mark'), t('marMarkNotGivenSpoken', 'Mark as entered in error. The dose was not given.')],
                ['unsure', t('marMarkNotSure', 'Not sure: mark'), t('marMarkNotSureSpoken', 'Mark as entered in error. Not sure if the dose was given.')],
              ] as const
            ).map(([k, word, spoken]) => (
              <Button key={k} variant="danger" onClick={() => void confirm(k)} disabled={busy || !ready} aria-label={spoken} aria-describedby={actuallyId}>
                {busy && answered === k ? t('saving', 'Saving…') : word}
              </Button>
            ))}
            <LeaveButton saving={busy} onLeave={onClose}>
              {t('cancel', 'Cancel')}
            </LeaveButton>
          </div>
        ) : (
          <>
            <LeaveButton saving={busy} onLeave={onClose}>
              {t('cancel', 'Cancel')}
            </LeaveButton>
            <Button variant="danger" onClick={() => void confirm()} disabled={busy || !ready}>
              {busy ? t('saving', 'Saving…') : t('marConfirmInError', 'Mark as entered in error')}
            </Button>
          </>
        )
      }
    >
      {target ? (
        <div style={{ display: 'grid', gap: 12 }}>
          <p style={{ margin: 0 }}>
            <b>{drugName(target.item)}</b> · {recordLine(target.record)}
          </p>
          <p className={kitStyles.small} style={{ margin: 0 }}>
            {t('marInErrorHint', 'The record stays in the history, marked as entered in error. To correct it, record the dose again.')}
          </p>
          <ChipChoices<string>
            label={t('marInErrorWhy', 'Why is it in error?')}
            options={ERROR_REASONS.map((k) => ({ key: k, label: words.error[k] }))}
            value={why}
            onChange={setWhy}
            error={showErrors && !whyText ? t('marChooseReason', 'Choose a reason.') : undefined}
          />
          {why === 'other' ? <Field label={t('marSayWhy', 'Say why (required)')} value={other} maxLength={200} autoFocus onChange={(e) => setOther(e.target.value)} /> : null}
          {!online ? <Alert level="warning" role="status" title={t('marOfflineSave', 'Offline. Connect to record this dose.')} /> : null}
          {problem ? <Alert level="critical" role="alert" title={problem} /> : null}
        </div>
      ) : null}
    </Sheet>
  );
}
