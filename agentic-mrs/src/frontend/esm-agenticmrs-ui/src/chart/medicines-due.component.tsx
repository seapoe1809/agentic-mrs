/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import dayjs from 'dayjs';
import useSWR from 'swr';
import { useConfig } from '@openmrs/esm-framework';
import { useTranslation } from '../utils/i18n';
import { openmrsFetch, usePatientByUuid, useSession } from '../utils/server-text';
import type { AgenticConfig } from '../config-schema';
import { Alert, AlertBadge, type AlertLevel } from '../components/alert.component';
import { EmptyLine, SectionError } from '../components/section.component';
import { ChipButton, ChipChoices } from '../components/chip-pick.component';
import { type BannerPatient, displayName } from '../components/patient-banner-compact.component';
import { NoActiveVisit, useVisitStart } from '../components/visit-sheets.component';
import { Field, List, ListRow, Section, SkeletonList, TextAreaField } from '../kit/collections.component';
import { Sheet, showToast } from '../kit/overlays.component';
import { Button, kitStyles } from '../kit/primitives.component';
import { patientMetaShort } from '../screens/patient-header.component';
import { useShowButton } from '../shell/buttons';
import { readAllowed } from '../shell/button-privileges';
import type { SessionUserLike } from '../assistant/privileges';
import { type ActiveVisit, type AllergyItem, useAllergies, useCriticalResults } from '../resources/patient-summary.resource';
import { type AllergyHit, allergyHits, normaliseAllergyClasses } from '../utils/allergy-match';
import { formatClinicalDateTime, formatWait } from '../utils/format';
import { httpStatus } from '../utils/errors';
import { isNotSaved, isSaveConflict } from '../utils/client-uuid';
import { useClientUuid } from '../hooks/useClientUuid';
import { prepareLabelPhoto } from '../utils/image';
import { PaediatricWeightLine, paediatricDoseInfo, useLatestWeight } from './paediatric-dose.component';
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
  NOT_GIVEN_REASONS,
  OTHER_REASON_UUIDS,
  OWN_CORRECTION_HOURS,
  UNDO_REASON,
  buildDoseBody,
  doseLine,
  drugName,
  forgetMyDose,
  formatNumber,
  groupDue,
  isInjectionRoute,
  labelNotCounted,
  mapPatientDue,
  marCorrectAllowed,
  marHistoryUrl,
  marRefusal,
  nextDue,
  rememberMyDose,
  saveDose,
  savedLabelResult,
  timingOf,
  undoLeftMs,
  useMarPatientDue,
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
const hhmm = (iso?: string | Date | null) => (iso ? dayjs(iso).format('HH:mm') : '');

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
function ItemBadges({ item, entry, now, mode }: { item: MarItem; entry?: DueEntry; now: Date; mode?: string }) {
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
}: {
  patientUuid: string;
  birthDate?: string;
  due?: MarPatientDue;
  allergies: ReturnType<typeof useAllergies>;
}) {
  const { t } = useTranslation();
  const config = useConfig<AgenticConfig>();
  const child = Boolean(due?.warnings.includes('PAEDIATRIC')) || paediatricDoseInfo({ birthDate }).child;
  const weight = useLatestWeight(patientUuid, child);
  const crit = useCriticalResults(patientUuid, config?.criticalInterpretationCodes ?? [], config?.criticalResultsLookbackCount ?? 50, config?.lab?.criticalWindowHours ?? 72);
  const list = allergies.data ?? [];
  const notRecorded = Boolean(due?.warnings.includes('ALLERGIES_NOT_RECORDED'));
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
      </Alert>
    );
  } else if (notRecorded) {
    allergyNode = <Alert level="warning" role="status" title={t('marAllergiesNotRecorded', 'Allergies not recorded. Ask the patient before you give a medicine.')} />;
  } else {
    allergyNode = <p className={kitStyles.small}>{t('noKnownAllergies', 'No known allergies')}</p>;
  }
  const w = weight.data;
  const crits = crit.data ?? [];
  return (
    <div data-testid="mar-safety-strip" style={{ display: 'grid', gap: 8 }}>
      {allergyNode}
      {child && (weight.data !== undefined || weight.error) ? (
        w ? (
          <p className={kitStyles.small} style={{ margin: 0 }}>
            <b>{t('paedsWeight', 'Weight {{kg}} kg', { kg: formatNumber(w.kg) })}</b> · {formatClinicalDateTime(w.at, t)}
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
}

type SheetMode = 'given' | 'not_given' | 'held';
interface OpenSheet {
  entry: DueEntry;
  mode: SheetMode;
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
  const groupTitle = useGroupTitle();
  const recordLine = useRecordLine();
  const outcomeWord = useOutcomeWord();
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
  const correctable = (r: MarRecord) => {
    const own = Boolean(myName && r.by && r.by === myName);
    const recent = r.actual ? now.getTime() - Date.parse(r.actual) <= OWN_CORRECTION_HOURS * 3600_000 : false;
    return feature.canRecord && online && marCorrectAllowed(user, own && recent);
  };

  const undo = async (uuid: string, drug: string, at: string) => {
    if (undoing) {
      return;
    }
    setUndoing(true);
    try {
      const res = await voidDose(uuid, UNDO_REASON);
      if (res.kind === 'done') {
        forgetMyDose(uuid);
        setSaved((s) => (s?.uuid === uuid ? null : s));
        due.retry();
        showToast(t('marUndone', 'Undone. {{drug}} at {{time}} is back on the due list.', { drug, time: hhmm(at), ...noEsc }), 'info');
      } else {
        showToast(t('marUndoFailed', "Couldn't undo, so the record is still saved. Use Entered in error from the dose history."), 'warning', 8000);
      }
    } finally {
      setUndoing(false);
    }
  };

  const onSaved = (n: SavedNote) => {
    rememberMyDose(n.uuid);
    setSaved(n);
    setListNote(null);
    due.retry();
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
    showToast(text, 'success', undefined, {
      label: t('undo', 'Undo'),
      ariaLabel: t('marUndoNamed', 'Undo: {{drug}} at {{time}}', { drug: n.drug, time, ...noEsc }),
      onAction: () => void undo(n.uuid, n.drug, n.at),
    });
  };

  const row = (e: DueEntry, g: DueGroupKey) => {
    const item = e.item;
    const drug = drugName(item);
    const line = doseLine(item);
    if (g === 'recorded' && e.record) {
      const r = e.record;
      const left = undoLeftMs(r.uuid, now.getTime());
      return (
        <ListRow
          key={e.key}
          title={drug}
          subtitle={[recordLine(r, now), r.scheduled ? t('marDueAt', 'due {{time}}', { time: hhmm(r.scheduled) }) : ''].filter(Boolean).join(' · ')}
          onClick={() => setHistory(item)}
          ariaLabel={t('marHistoryOf', 'Dose history: {{drug}}. {{line}}', { drug, line: recordLine(r, now), ...noEsc })}
          trailing={
            left > 0 && online ? (
              <Button
                size="sm"
                variant="secondary"
                disabled={undoing}
                onClick={() => void undo(r.uuid, drug, r.actual ?? '')}
                aria-label={t('marUndoNamed', 'Undo: {{drug}} at {{time}}', { drug, time: hhmm(r.actual), ...noEsc })}
              >
                {t('undo', 'Undo')}
              </Button>
            ) : correctable(r) ? (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setCorrecting({ item, record: r })}
                aria-label={t('marInErrorNamed', 'Entered in error: {{drug}} at {{time}}', { drug, time: hhmm(r.actual), ...noEsc })}
              >
                {t('marInError', 'Entered in error')}
              </Button>
            ) : undefined
          }
        />
      );
    }
    const instructions = item.dosingInstructions?.trim() && item.dosingInstructions.trim() !== line ? item.dosingInstructions.trim() : undefined;
    const prn = item.prn;
    const nextAllowed = prn?.nextAllowedAt && Date.parse(prn.nextAllowedAt) > now.getTime() ? prn.nextAllowedAt : undefined;
    const prnLine =
      item.kind === 'PRN'
        ? prn?.last?.actual
          ? [
              t('marLastGiven', 'Last given {{time}}', { time: formatClinicalDateTime(prn.last.actual, t, now) }),
              typeof prn.givenLast24h === 'number' ? t('marIn24h', '{{n}} in 24 h', { n: prn.givenLast24h }) + (prn.maxPer24h ? ` / ${prn.maxPer24h}` : '') : '',
              nextAllowed ? t('marNextAllowed', 'next allowed from {{time}}', { time: formatClinicalDateTime(nextAllowed, t, now) }) : '',
            ]
              .filter(Boolean)
              .join(' · ')
          : t('marNotGivenYet', 'Not given yet')
        : undefined;
    const prnBlocked = item.kind === 'PRN' && (Boolean(prn?.limitReached) || Boolean(nextAllowed));
    const canAct = recordReady && g !== 'later';
    const when = e.slot ? hhmm(e.slot.scheduled) : undefined;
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
          </>
        }
        end={when}
        extra={<ItemBadges item={item} entry={e} now={now} mode={data?.secondCheckMode} />}
        onClick={() => setHistory(item)}
        ariaLabel={[drug, line, when ? t('marDueAt', 'due {{time}}', { time: when }) : '', item.highAlert ? t('marHighAlert', 'High alert') : '', t('marOpenHistory', 'open dose history')]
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
          ) : undefined
        }
      />
    );
  };

  let body: React.ReactNode;
  if (due.availability === 'forbidden') {
    body = <EmptyLine>{t('notForRole', 'Not available for your role.')}</EmptyLine>;
  } else if (due.error && !data) {
    body = <SectionError blocking message={t('marFailed', "Medicines due didn't load. Try again.")} onRetry={due.retry} error={due.error} />;
  } else if (!data) {
    body = <SkeletonList rows={4} label={t('marLoading', 'Loading medicines due')} />;
  } else if (!data.results.length) {
    body = <EmptyLine>{t('marNoActive', 'No active medicines for {{name}}. Medicines appear here when a doctor orders them.', named(name || t('thisPatient', 'this patient')))}</EmptyLine>;
  } else {
    const nothingNow = !groups.overdue.length && !groups.dueNow.length && !groups.dueSoon.length && !groups.stat.length;
    const next = groups.later[0];
    body = (
      <>
        {nothingNow ? (
          <p className={kitStyles.small} role="status">
            {next
              ? t('marNothingDueNext', 'Nothing due in the next hour. Next: {{drug}} at {{time}}.', { drug: drugName(next.item), time: hhmm(next.slot?.scheduled), ...noEsc })
              : t('marNothingDue', 'No more doses due today.')}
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
      <SafetyStrip patientUuid={patientUuid} birthDate={patient?.birthDate} due={data} allergies={allergies} />
      {!online && data ? (
        <Alert level="warning" role="status" title={t('marOffline', "Offline. You can see the last list from {{time}}, but you can't record doses.", { time: due.savedAt ? hhmm(due.savedAt) : '–' })}>
          {t('marOfflineBody', 'If you give a dose now, write the time on paper and record it here when you are back online.')}
        </Alert>
      ) : null}
      {data && !data.configured ? <Alert level="info" role="status" title={t('marNotConfigured', 'Recording doses is not set up on this server yet. Ask your admin.')} /> : null}
      {feature.canRecord && visit === null ? <NoActiveVisit purpose="medicine" patientName={name} online={online} visitStart={visitStart} /> : null}
      {saved ? (
        <Alert
          level={saved.labelNotCounted ? 'warning' : 'success'}
          role="status"
          title={t('marSavedLine', '{{outcome}}: {{drug}} at {{time}}.', { outcome: outcomeWord(saved.outcome), drug: saved.drug, time: hhmm(saved.at), ...noEsc })}
          onDismiss={() => setSaved(null)}
          {...(saved.labelNotCounted
            ? {
                children: (
                  <p style={{ margin: 0 }} data-testid="mar-label-not-counted">
                    {saved.labelNotCounted === 'context'
                      ? t('marLabelNotCountedContext', 'Label check: not done. The photo was taken for another dose or patient, so it was not counted.')
                      : t('marLabelNotCountedInvalid', "Label check: not done. The server couldn't use this photo, so it was not counted.")}
                  </p>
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
        onSwitch={(mode) => setSheet((s) => (s ? { ...s, mode } : s))}
        patientUuid={patientUuid}
        patient={patient}
        patientLoading={byUuid.isLoading}
        patientError={byUuid.error}
        visit={visit}
        allergies={allergies.data}
        allergyHitsOf={(item) => allergyHits([item.drug?.display ?? undefined, item.concept?.display ?? undefined], allergies.data, allergyClasses)}
        mode2nd={data?.secondCheckMode}
        label={feature.label}
        gatewayBase={feature.gatewayBase}
        online={online}
        locationUuid={session?.sessionLocation?.uuid}
        onSaved={onSaved}
        onListNote={(text) => {
          setListNote({ level: 'critical', text });
          due.retry();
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
        onDone={(drug) => {
          setCorrecting(null);
          due.retry();
          showToast(t('marMarkedInError', 'Marked as entered in error: {{drug}}. The record stays in the history.', { drug, ...noEsc }), 'info');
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
  onSwitch: (mode: SheetMode) => void;
  patientUuid: string;
  patient?: BannerPatient;
  patientLoading?: boolean;
  patientError?: unknown;
  visit?: ActiveVisit | null;
  allergies?: Array<AllergyItem>;
  allergyHitsOf: (item: MarItem) => Array<AllergyHit>;
  mode2nd?: string;
  label: 'checking' | 'on' | 'off';
  gatewayBase?: string;
  online: boolean;
  locationUuid?: string;
  onSaved: (n: SavedNote) => void;
  onListNote: (text: string) => void;
  now?: Date;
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
  allergyHitsOf,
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
  const words = useChoiceWords();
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
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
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
  const orderNow = open?.entry?.item?.order ?? '';
  useEffect(() => {
    setLabelState((st) => (st.s === 'read' && !sameLabelContext(st.ctx, { order: orderNow, patient: patientUuid }) ? { s: 'otherDose' } : st));
  }, [orderNow, patientUuid]);

  const entry = open?.entry;
  const item = entry?.item;
  if (!open || !item || !entry) {
    return null;
  }
  const mode = open.mode;
  const doseCtx: LabelContext = { order: item.order, patient: patientUuid };
  // the same rule in this render (before the effect above runs): never show or send another dose's token
  const labelState: LabelState = labelRaw.s === 'read' && !sameLabelContext(labelRaw.ctx, doseCtx) ? { s: 'otherDose' } : labelRaw;
  const now = fixedNow ?? new Date();
  const given = mode === 'given';
  const drug = drugName(item);
  const line = doseLine(item);
  const prn = item.kind === 'PRN';
  const at = changeTime && atText ? new Date(atText) : now;
  const atValid = !changeTime || (atText !== '' && Number.isFinite(at.getTime()) && at.getTime() <= now.getTime() + 60_000 && at.getTime() >= now.getTime() - 24 * 3600_000);
  const timing = given && !prn ? timingOf(entry.slot, at) : undefined;
  const needTiming = given && (timing === 'early' || timing === 'late' || forceTiming);
  const timingWords = timing === 'early' ? words.early : words.late;
  const timingReason = timingKey === 'other' ? timingOther.trim() : timingKey ? (timingWords[timingKey] ?? '') : '';
  const hits = allergyHitsOf(item);
  const allergyStop = given && (Boolean(item.allergyMatch) || forceAllergy);
  const reasons: ReadonlyArray<{ key: string; uuid: string }> = mode === 'held' ? HELD_REASONS : NOT_GIVEN_REASONS;
  const reasonWords = mode === 'held' ? words.held : words.notGiven;
  const reasonOther = OTHER_REASON_UUIDS.includes(reason);
  const prnFor = givenFor === 'other' ? givenForOther.trim() : givenFor?.startsWith('cond:') ? givenFor.slice(5) : (givenFor ?? '');
  const freeDose = typeof item.dose !== 'number';
  const doseNumber = freeDose ? Number(dose) : (item.dose as number);
  const injection = isInjectionRoute(item.route?.display);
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
  if (given && freeDose && !(doseNumber > 0)) {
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
  if (verdict?.kind === 'mismatch' && !(labelChecked && labelNote.trim())) {
    missing.push(t('marResolveMismatch', 'Retake the photo, choose "I checked, it\'s correct" with a reason, or don\'t give it.'));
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
    missing.push(t('marSecondCheckNotOnPhone', "A second check is required, and this phone can't record one yet. Ask your admin to set the second check to the label photo."));
  }

  const draft = (): DoseDraft => {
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
      ...(given && verdict?.kind === 'mismatch' && labelChecked ? { labelOverride: true, labelNote: labelNote.trim() } : {}),
      ...(given && verdict?.kind !== 'mismatch' && skipText ? { labelNote: skipText } : {}),
    };
  };

  /** The server's refusal → the field it names opens (the same uuid is kept: nothing was saved). */
  const mapRefusal = (code: MarCode, message?: string) => {
    setShowErrors(true);
    if (CLOSE_CODES.includes(code)) {
      onListNote(message ?? t('marNotRecordedRefresh', 'Not recorded. The list was reloaded: check the dose.'));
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

  const save = async () => {
    if (inFlight.current) {
      return;
    }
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
    if (missing.length) {
      setShowErrors(true);
      return;
    }
    inFlight.current = true;
    setBusy(true);
    setProblem(null);
    const d = draft();
    try {
      const body = buildDoseBody({ uuid, patientUuid, visitUuid: visit!.uuid, locationUuid, draft: d });
      const res = await saveDose(body);
      renew();
      const notCounted = given ? labelNotCounted(res.record) : undefined;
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
      });
      if (res.outcome === 'already-saved') {
        showToast(t('marSavedFirstTry', 'Recorded. It reached the server the first time.'), 'info');
      }
      onClose();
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
        if (r) {
          mapRefusal(r.code, r.message);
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
    const ctx: LabelContext = { order: item.order, patient: patientUuid };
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
      kicker={drug}
      title={title}
      footer={
        <div style={{ display: 'grid', gap: 8, width: '100%' }}>
          {missing.length ? (
            <p className={kitStyles.small} role="status" data-testid="mar-save-reason" style={{ margin: 0 }}>
              {missing[0]}
            </p>
          ) : null}
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
            <Button onClick={onClose} disabled={busy}>
              {t('cancel', 'Cancel')}
            </Button>
            <Button variant="primary" onClick={() => void save()} disabled={busy || missing.length > 0} aria-label={spokenSave}>
              {busy ? t('saving', 'Saving…') : problem?.kind === 'unknown' ? t('tryAgain', 'Try again') : saveWord}
            </Button>
          </div>
        </div>
      }
    >
      <div style={{ display: 'grid', gap: 12 }} data-testid="dose-sheet">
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
        {/* 4. dose: fixed to the order (a different dose is a new order); free-text orders type it */}
        {given ? (
          freeDose ? (
            <Field
              label={t('marDoseGiven', 'Dose given')}
              inputMode="decimal"
              value={dose}
              onChange={(e) => setDose(e.target.value)}
              hint={item.dosingInstructions ? t('marOrderedAs', 'Ordered: {{text}}', { text: item.dosingInstructions, ...noEsc }) : undefined}
              error={fieldErr(!(doseNumber > 0), t('marAddDose', 'Enter the dose given.'))}
            />
          ) : (
            <p style={{ margin: 0 }}>{t('marDoseAsOrdered', 'Dose: {{dose}} (as ordered)', { dose: `${formatNumber(item.dose as number)} ${item.doseUnits?.display ?? ''}`.trim(), ...noEsc })}</p>
          )
        ) : null}
        {given ? <PaediatricWeightLine patientUuid={patientUuid} birthDate={patient?.birthDate} dose={freeDose ? dose : String(item.dose)} doseUnit={item.doseUnits?.display ?? undefined} /> : null}
        {/* 5. route (the order's) */}
        {item.route?.display ? <p style={{ margin: 0 }}>{t('marRoute', 'Route: {{route}}', { route: item.route.display, ...noEsc })}</p> : null}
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
                ? t('marLateLine', 'Late: due {{due}}, window closed {{end}}', { due: hhmm(entry.slot.scheduled), end: hhmm(entry.slot.windowEnd) })
                : timing === 'early'
                  ? t('marEarlyLine', 'Early: due {{due}}, window opens {{start}}', { due: hhmm(entry.slot.scheduled), start: hhmm(entry.slot.windowStart) })
                  : t('marOnTimeLine', 'On time (due {{due}})', { due: hhmm(entry.slot.scheduled) })}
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
              options={[
                ...(item.asNeededCondition?.trim() ? [{ key: `cond:${item.asNeededCondition.trim()}`, label: item.asNeededCondition.trim() }] : []),
                { key: 'Pain', label: t('marForPain', 'Pain') },
                { key: 'Fever', label: t('marForFever', 'Fever') },
                { key: 'Nausea', label: t('marForNausea', 'Nausea') },
              ]}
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
            <Button size="sm" variant="ghost" onClick={() => onSwitch(mode === 'held' ? 'not_given' : 'held')}>
              {mode === 'held' ? t('marSwitchNotGiven', 'Not given instead') : t('marSwitchHeld', 'Held (clinical decision) instead')}
            </Button>
            {mode === 'held' ? <p className={kitStyles.small}>{t('marHeldTell', 'The prescriber is not told automatically. Tell them if the order should change.')}</p> : null}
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
            checked={labelChecked}
            onChecked={setLabelChecked}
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
        {problemText ? <Alert level={problem?.kind === 'forbidden' || problem?.kind === 'offline' ? 'warning' : 'critical'} role="alert" title={problemText} /> : null}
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
  checked,
  onChecked,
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
  checked: boolean;
  onChecked: (v: boolean) => void;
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
          <ChipButton pressed={checked} onClick={() => onChecked(!checked)}>
            {t('marIChecked', "I checked, it's correct")}
          </ChipButton>
          {checked ? (
            <Field
              label={t('marSayWhy', 'Say why (required)')}
              value={labelNote}
              autoFocus
              maxLength={500}
              onChange={(e) => onLabelNote(e.target.value)}
              error={showErrors && !labelNote.trim() ? t('marRequired', 'Required.') : undefined}
            />
          ) : null}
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
  const until = useMemo(() => new Date(Math.floor(now.getTime() / 60_000) * 60_000), [item]); // eslint-disable-line react-hooks/exhaustive-deps
  const url = item ? marHistoryUrl(path, patientUuid, until) : null;
  const { data, error, mutate } = useSWR(url, (u: string) => openmrsFetch(u).then((r) => mapPatientDue(r?.data)), { shouldRetryOnError: false });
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
  target,
  onClose,
  online,
  onDone,
}: {
  target: { item: MarItem; record: MarRecord } | null;
  onClose: () => void;
  online: boolean;
  onDone: (drug: string) => void;
}) {
  const { t } = useTranslation();
  const words = useChoiceWords();
  const recordLine = useRecordLine();
  const [why, setWhy] = useState<string | undefined>();
  const [other, setOther] = useState('');
  const [actually, setActually] = useState<'yes' | 'no' | 'unsure' | undefined>();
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
  const ready = Boolean(whyText) && (!given || Boolean(actually)) && online;
  const confirm = async () => {
    if (!target || busy) {
      return;
    }
    if (!ready) {
      setShowErrors(true);
      return;
    }
    setBusy(true);
    setProblem(null);
    // stored text (plain English on purpose: the desktop shows it as is); "was it given" keeps a real double dose visible
    const actuallyText = given ? ` Dose actually given: ${actually === 'yes' ? 'yes' : actually === 'no' ? 'no' : 'not sure'}.` : '';
    const res = await voidDose(target.record.uuid, `Entered in error: ${whyText}.${actuallyText}`);
    setBusy(false);
    if (res.kind === 'done') {
      forgetMyDose(target.record.uuid);
      onDone(drugName(target.item));
    } else {
      setProblem(
        res.kind === 'forbidden'
          ? t('marCorrectForbidden', "You can't mark this record. Only the person who recorded it (within 24 hours) or someone allowed to correct dose records can.")
          : res.kind === 'refused' && res.message
            ? res.message
            : t('marCorrectFailed', 'Not marked. The server did not answer. Try again.'),
      );
    }
  };
  return (
    <Sheet
      open={Boolean(target)}
      onClose={onClose}
      title={t('marInErrorTitle', 'Entered in error?')}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            {t('cancel', 'Cancel')}
          </Button>
          <Button variant="danger" onClick={() => void confirm()} disabled={busy || !ready}>
            {busy ? t('saving', 'Saving…') : t('marConfirmInError', 'Mark as entered in error')}
          </Button>
        </>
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
          {given ? (
            <ChipChoices<'yes' | 'no' | 'unsure'>
              label={t('marActuallyGiven', 'Was the dose actually given?')}
              options={[
                { key: 'yes', label: t('yes', 'Yes') },
                { key: 'no', label: t('no', 'No') },
                { key: 'unsure', label: t('marNotSure', 'Not sure') },
              ]}
              value={actually}
              onChange={setActually}
              error={showErrors && !actually ? t('marRequired', 'Required.') : undefined}
            />
          ) : null}
          {!online ? <Alert level="warning" role="status" title={t('marOfflineSave', 'Offline. Connect to record this dose.')} /> : null}
          {problem ? <Alert level="critical" role="alert" title={problem} /> : null}
        </div>
      ) : null}
    </Sheet>
  );
}
