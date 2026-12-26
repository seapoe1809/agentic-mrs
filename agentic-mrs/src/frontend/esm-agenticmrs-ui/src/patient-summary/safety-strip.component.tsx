/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useState } from 'react';
import { RowWaitBadge } from '../components/row-wait.component';
import { useEnded } from '../resources/list-currency';
import { useTranslation } from '../utils/i18n';
import { ConfigurableLink, navigate, useConfig } from '@openmrs/esm-framework';
import { Alert, AlertBadge, type AlertLevel } from '../components/alert.component';
import { CheckmarkFilled, CircleDash, InformationFilled, WarningAltFilled, WarningFilled } from '@carbon/react/icons';
import { Button } from '../kit/primitives.component';
import type { AgenticConfig } from '../config-schema';
import {
  type AckAction,
  type AckMap,
  type CriticalTestRow,
  oneRowPerTest,
  useCriticalAcks,
} from '../resources/results.resource';
import { AcknowledgeSheet, useAckWord } from '../components/critical-ack.component';
import { NoneText, SectionError } from '../components/section.component';
import { isPermissionDenied } from '../utils/errors';
import { Skeleton } from '../kit/collections.component';
import { flagLevel, useFlagWord } from '../components/clinical-value.component';
import { useSlowFlag } from '../hooks/useSlowFlag';
import { formatClinicalDateTime } from '../utils/format';
import { formatValueDisplayUnit, spokenValueUnit } from '../utils/units';
import { phonePatientPath } from '../utils/paths';
import type { AllergyItem, FlagItem, ObservationItem, Severity } from '../resources/patient-summary.resource';
import type { AllergyStatus } from '../resources/allergies.resource';
import styles from './safety-strip.scss';
import { useShowButton } from '../shell/buttons';

const MAX_ALLERGIES_SHOWN = 4;

export interface SafetyStripProps {
  patientUuid: string;
  chartBasePath: string;
  criticalCodes: Array<string>;
  allergies: { data?: Array<AllergyItem>; error?: Error; isLoading: boolean; retry: () => void };
  criticalResults: {
    /** BUG-0445 / 0496: the list is older than a save (use-tracked-swr). */
    behind?: boolean;
    data?: Array<ObservationItem & { later?: ObservationItem }>;
    error?: Error;
    isLoading: boolean;
    retry: () => void;
  };
  /** BUG-0005: the rolling window the critical list covers (config lab.criticalWindowHours). */
  criticalWindowHours?: number;
  flags: { data?: Array<FlagItem>; error?: Error; isLoading: boolean; retry: () => void };
  /** Offline with cached data: critical results newer than this are not shown. */
  offlineSince?: Date;
  newPatient?: boolean;
  /** Recorded allergy status (REST): "No known allergies" is shown as such, never as "not recorded" (W-15). */
  allergyStatus?: AllergyStatus;
  /**
   * TASK-0049 (cold path): the allergy-status read has not answered yet. The allergy block waits for it, so an empty
   * list is never shown as "No known allergies" or "Allergies not recorded" before the status is known.
   */
  allergyStatusLoading?: boolean;
  /** BUG-0351: the status read failed: an empty list then reads "couldn't be checked", never "not recorded" or "none". */
  allergyStatusFailed?: boolean;
  onRetryAllergyStatus?: () => void;
  /** Opens the in-app Add allergy sheet (TASK-0022). Absent = "Record" goes to the full chart. */
  onAddAllergy?: () => void;
  /**
   * TASK-0039 #5: acknowledgements (tests / gallery). Absent = read from the server (agenticmrs/criticalresult); a
   * failed read (module not deployed) = no Acknowledge button, the fold works as before.
   */
  acks?: { data?: AckMap; error?: Error; retry?: () => void; readAt?: number };
  /** TASK-0039 #5: the Acknowledge tap (tests). Absent = POST agenticmrs/criticalresultack. */
  /** Test seam for the Undo DELETE (default: undoAcknowledgements). */
  onUndoAcknowledge?: (ackUuids: Array<string>) => Promise<void>;
  /**
   * BUG-0087 round 3: the page showed content under the strip while the flags were still loading. Their reserved row
   * then stays, as "No patient flags" when there are none, so that content does not move up when they answer.
   */
  keepFlagsRow?: boolean;
  /** Returns the created ack uuids (BUG-0048 Undo); void = no Undo offered. */
  onAcknowledge?: (row: CriticalTestRow, action: AckAction, note: string) => Promise<Array<string> | void>;
}

const ROW_ICONS = {
  critical: WarningFilled,
  warning: WarningAltFilled,
  info: InformationFilled,
  success: CheckmarkFilled,
  neutral: CircleDash,
} as const;

/**
 * TASK-0036 #1: one compact safety row (same level colours and icons as the one alert design, patterns/alerts.md):
 * icon, optional level word, the fact, and one trailing sm action (36 px visual, 48 px hit). Never dismissible.
 */
function SafetyRow({
  level,
  word,
  title,
  action,
  children,
}: {
  level: AlertLevel;
  word?: string;
  title: React.ReactNode;
  action?: React.ReactNode;
  children?: React.ReactNode;
}) {
  const Icon = ROW_ICONS[level];
  return (
    <div className={styles.row} data-level={level}>
      <Icon size={20} aria-hidden="true" className={styles.rowIcon} />
      <div className={styles.rowHead}>
        {word ? <p className={styles.rowWord}>{word}</p> : null}
        {title}
      </div>
      {action ? <div className={styles.rowAction}>{action}</div> : null}
      {children ? <div className={styles.rowBody}>{children}</div> : null}
    </div>
  );
}

/**
 * Allergies, critical results and patient flags. Always visible, never collapsible, never behind a tap
 * (patient-summary.md 2). Loads on its own so slower sections never hide it.
 */
export default function SafetyStrip(props: SafetyStripProps) {
  const { t } = useTranslation();
  const show = useShowButton();
  const {
    allergies,
    criticalResults,
    flags,
    patientUuid,
    chartBasePath,
    criticalCodes,
    offlineSince,
    newPatient,
    allergyStatus,
    allergyStatusLoading,
    allergyStatusFailed,
    onRetryAllergyStatus,
    onAddAllergy,
  } = props;
  // TASK-0049 (cold path): allergies (with their status) and critical results paint as soon as they answer; patient
  // flags often come in a later round trip (7th request on HTTP/1.1) and fill their own reserved row at the end of the
  // card, so nothing above them moves when they arrive.
  // The status only decides how an EMPTY list reads ("No known allergies" vs "Allergies not recorded"): recorded
  // allergies paint without it.
  const statusPending = Boolean(allergyStatusLoading) && (allergies.data?.length ?? 0) === 0;
  // BUG-0496: after a save the critical results count as loading again when there were none. Allergies that are known stay
  // on screen meanwhile, and also when a reload fails: the error is then said above them, not instead of them.
  const known = Boolean(allergies.data?.length);
  const reloading = Boolean(criticalResults.isLoading && criticalResults.behind);
  const loading = allergies.isLoading || statusPending || (criticalResults.isLoading && !(known && reloading));
  const flagsLoading = flags.isLoading;
  const failed = allergies.error || criticalResults.error || flags.error;
  const slow = useSlowFlag(loading && !failed);
  const flagWord = useFlagWord();
  const config = useConfig<AgenticConfig>();
  const ackPath = config?.criticalAck?.path;
  const served = useCriticalAcks(props.acks ? '' : patientUuid, ackPath);
  const acks = props.acks ?? served;
  const ended = useEnded(acks.readAt); // BUG-0478
  const ackReady = Boolean(acks.data) && !acks.error;
  const [acking, setAcking] = useState<CriticalTestRow | null>(null);
  const ackWord = useAckWord();

  // TASK-0036 #2: severity as word + icon (AlertBadge), never colour only. "Critical" stays a lab-result word.
  const severityBadge = (a: AllergyItem) => {
    const level =
      a.severity === 'severe'
        ? 'critical'
        : a.severity === 'moderate'
          ? 'warning'
          : a.severity === 'mild'
            ? 'neutral'
            : undefined;
    return level ? <AlertBadge level={level}>{severityWord(a.severity)}</AlertBadge> : null;
  };
  const severityWord = (s: Severity) =>
    s === 'severe'
      ? t('severe', 'Severe')
      : s === 'moderate'
        ? t('moderate', 'Moderate')
        : s === 'mild'
          ? t('mild', 'Mild')
          : '';

  const retryAll = () => {
    allergies.error && allergies.retry();
    criticalResults.error && criticalResults.retry();
    flags.error && flags.retry();
  };

  // TASK-0057: every failed read was refused for this role (e.g. front desk): say so plainly, no Try again. A mix with a
  // real load failure keeps the blocking error below (something this user may see did not load).
  const errors = [allergies.error, criticalResults.error, flags.error].filter(Boolean);
  const noRoleAccess = errors.length > 0 && errors.every((e) => isPermissionDenied(e));

  const failure = (
    <SectionError
      blocking
      message={t('safetyFailed', "Allergies and alerts didn't load. Don't rely on this screen until they do. Try again.")}
      onRetry={retryAll}
    />
  );

  let body: React.ReactNode;
  if (noRoleAccess) {
    body = (
      <SafetyRow
        level="info"
        title={
          <p className={styles.okLine}>
            {t('safetyNotForRole', 'Allergies and alerts are not available for your role. Ask a clinician if you need them.')}
          </p>
        }
      />
    );
  } else if (failed && !known) {
    body = failure;
  } else if (loading) {
    // BUG-0087: the placeholder has the geometry of a typical strip (allergy row, critical-results line, flags line:
    // three 44 px rows), so the sections below do not jump when it paints. The slow note goes inside the first row.
    body = (
      <div
        className={styles.skeletonRows}
        aria-busy="true"
        aria-label={t('loadingSafety', 'Loading allergies and alerts…')}
        role="status"
        data-testid="section-skeleton"
      >
        {[0, 1, 2].map((i) => (
          <div key={i} className={styles.row} data-level="neutral">
            <Skeleton width={20} height={20} radius="50%" />
            <div className={styles.rowHead}>
              {i === 0 && slow ? (
                <p className={styles.okLine}>{t('loadingSafety', 'Loading allergies and alerts…')}</p>
              ) : (
                <Skeleton width={`${78 - i * 16}%`} height={14} />
              )}
            </div>
          </div>
        ))}
      </div>
    );
  } else {
    const list = allergies.data ?? [];
    // All severe allergies always show, whatever the count; then fill up to 4.
    const severe = list.filter((a) => a.severity === 'severe' || a.highCriticality);
    const rest = list.filter((a) => !severe.includes(a));
    const shown = [...severe, ...rest.slice(0, Math.max(0, MAX_ALLERGIES_SHOWN - severe.length))];
    // TASK-0039 #5: one row per test; acknowledged tests leave the fold (a quiet line says who and when)
    // TASK-0039 #14: BMI is a category (Obese, Underweight), never a "critical result", even when the server flags it
    const bmiConcept = config?.vitals?.bmi;
    const rows = oneRowPerTest((criticalResults.data ?? []).filter((o) => !bmiConcept || o.conceptUuid !== bmiConcept));
    const isAcked = (r: CriticalTestRow) => ackReady && r.obsIds.every((id) => (acks.data![id] ?? []).length > 0);
    const crit = rows.filter((r) => !isAcked(r));
    const acked = rows.filter(isAcked);
    const flagList = flags.data ?? [];
    const firstWords = crit.length
      ? `${crit[0].name} ${crit[0].value}, ${flagWord(flagLevel(crit[0].interpretationCode, criticalCodes))}`
      : '';
    const announce = crit.length
      ? crit.length === 1
        ? t('criticalAnnounceOne', '1 critical result: {{first}}', { first: firstWords })
        : t('criticalAnnounceN', '{{count}} critical results. First: {{first}}', {
            count: crit.length,
            first: firstWords,
          })
      : '';

    body = (
      <>
        {failed ? failure : null}
        {newPatient ? (
          <SafetyRow
            level="info"
            title={
              <p className={styles.okLine}>
                {t('newPatient', 'New patient. No history yet. Start by recording allergies and vitals.')}
              </p>
            }
          />
        ) : null}

        {list.length === 0 && allergyStatus === 'none' ? (
          // Recorded "No known allergies" (patient.allergyStatus, read over REST; FHIR has no marker for it).
          <SafetyRow
            level="success"
            title={<h3 className={styles.subheading}>{t('noKnownAllergies', 'No known allergies')}</h3>}
            action={
              onAddAllergy ? (
                <Button variant="secondary" size="sm" onClick={onAddAllergy}>
                  {t('addAllergy', 'Add allergy')}
                </Button>
              ) : undefined
            }
          />
        ) : list.length === 0 && (allergyStatus === 'list' || (allergyStatus === undefined && allergyStatusFailed)) ? (
          <SafetyRow
            level="warning"
            title={<h3 className={styles.subheading}>{t('allergiesUnconfirmed', "Allergies couldn't be checked. Ask the patient.")}</h3>}
            action={
              onRetryAllergyStatus ? (
                <Button variant="moss" size="sm" onClick={onRetryAllergyStatus}>
                  {t('tryAgain', 'Try again')}
                </Button>
              ) : undefined
            }
          />
        ) : list.length === 0 ? (
          // "Not recorded" is a safety fact of its own: never an empty space, never shown as "none".
          <SafetyRow
            level="neutral"
            title={<h3 className={styles.subheading}>{t('allergiesNotRecorded', 'Allergies not recorded')}</h3>}
            action={
              show('allergy.add') ? (
                <Button
                  variant="moss"
                  size="sm"
                  onClick={onAddAllergy ?? (() => navigate({ to: phonePatientPath(patientUuid, 'allergies') }))}
                >
                  {t('record', 'Record')}
                </Button>
              ) : undefined
            }
          />
        ) : (
          <SafetyRow
            level="critical"
            word={t('allergyAlert', 'Allergy alert')}
            action={
              onAddAllergy ? (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={onAddAllergy}
                  aria-label={t('addAllergy', 'Add allergy')}
                >
                  {t('add', 'Add')}
                </Button>
              ) : undefined
            }
            title={
              <h3 className={styles.subheading}>
                {t('allergies', 'Allergies')}
                <span className={styles.count}> ({list.length})</span>
              </h3>
            }
          >
            <ul className={styles.list}>
              {shown.map((a) => (
                <li
                  key={a.id}
                  className={styles.item}
                  aria-label={[
                    t('allergyWord', 'Allergy'),
                    a.allergen,
                    severityWord(a.severity).toLowerCase(),
                    a.highCriticality ? t('highRisk', 'High risk').toLowerCase() : '',
                    a.reactions.join(', ').toLowerCase(),
                  ]
                    .filter(Boolean)
                    .join(', ')}
                >
                  <strong>{a.allergen}</strong>
                  {severityBadge(a) || a.highCriticality ? (
                    <span className={styles.badges}>
                      {severityBadge(a)}
                      {a.highCriticality ? (
                        <AlertBadge level="critical">{t('highRisk', 'High risk')}</AlertBadge>
                      ) : null}
                    </span>
                  ) : null}
                  {a.reactions.length ? (
                    <span className={styles.reactions}>
                      {severityBadge(a) || a.highCriticality ? '' : ' · '}
                      {a.reactions.join(', ')}
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
            {list.length > shown.length ? (
              <ConfigurableLink className={styles.link} to={phonePatientPath(patientUuid, 'allergies')}>
                {t('viewAllAllergies', 'View all {{count}} allergies', { defaultValue_one: 'View {{count}} allergy', count: list.length })}
              </ConfigurableLink>
            ) : null}
          </SafetyRow>
        )}

        {announce ? (
          <div className={styles.visuallyHidden} role="alert">
            {announce}
          </div>
        ) : null}
        {crit.length === 0 && acked.length === 0 && (criticalResults.error || !criticalResults.data) && !reloading ? null : crit.length === 0 && acked.length === 0 ? (
          // TASK-0036 #1: reassurance costs one line, not an alert-sized box
          <SafetyRow
            level={reloading ? 'neutral' : 'success'}
            title={
              <>
                <h3 className={styles.visuallyHidden}>{t('criticalResults', 'Critical results')}</h3>
                <span className={styles.okLine}>
                  {reloading ? t('loading', 'Loading…') : <NoneText>{t('noCriticalInWindow', 'No critical results in the last {{hours}} h.', {
                    hours: props.criticalWindowHours ?? 72,
                  })}</NoneText>}
                </span>
              </>
            }
          />
        ) : crit.length === 0 ? null : (
          <Alert
            level="critical"
            title={<h3 className={styles.subheading}>{t('criticalResults', 'Critical results')}</h3>}
          >
            <ul className={styles.list}>
              {crit.map((o) => (
                <li key={o.id} className={styles.item}>
                  {/* TASK-0038 #12: "×10³/µL" on screen, the unit in words for screen readers (display only) */}
                  {o.name} <span aria-hidden="true">{formatValueDisplayUnit(o.value, o.unit)}</span>
                  <span className={styles.visuallyHidden}>{spokenValueUnit(o.value, o.unit)}</span> ·{' '}
                  <strong>{flagWord(flagLevel(o.interpretationCode, criticalCodes))}</strong> ·{' '}
                  {formatClinicalDateTime(o.effective, t)}
                  {o.later ? (
                    // BUG-0005: a later result is context; it does not close the critical
                    <span className={styles.later}>
                      {' · '}
                      {t('criticalLater', 'later {{value}} ({{flag}}) at {{when}}', {
                        value: formatValueDisplayUnit(o.later.value, o.later.unit),
                        flag: flagWord(flagLevel(o.later.interpretationCode, criticalCodes)) || t('normal', 'Normal'),
                        when: formatClinicalDateTime(o.later.effective, t),
                        interpolation: { escapeValue: false },
                      })}
                    </span>
                  ) : null}
                  {o.obsIds.length > 1 ? (
                    <span className={styles.later}>
                      {' · '}
                      {t('criticalAlsoEarlier', '{{count}} more critical in the window', {
                        count: o.obsIds.length - 1,
                      })}
                    </span>
                  ) : null}
                  {ackReady && o.obsIds.every((id) => ended(id)) ? (
                    <span className={styles.ackAction}>
                      <RowWaitBadge wait="saved" />
                    </span>
                  ) : ackReady ? (
                    <span className={styles.ackAction}>
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => setAcking(o)}
                        aria-haspopup="dialog"
                        aria-label={t('acknowledgeNamed', 'Acknowledge {{name}} {{value}}', {
                          name: o.name,
                          value: o.value,
                          interpolation: { escapeValue: false },
                        })}
                      >
                        {t('acknowledge', 'Acknowledge')}
                      </Button>
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
          </Alert>
        )}
        {acked.length ? (
          <SafetyRow
            level="success"
            title={
              <ul className={styles.ackedList} aria-label={t('acknowledgedCritical', 'Acknowledged critical results')}>
                {acked.map((o) => {
                  const a = (acks.data![o.id] ?? [])[0];
                  return (
                    <li key={o.id} className={styles.okLine}>
                      {t('ackedLine', '{{name}} {{value}} acknowledged{{by}} · {{when}} · {{what}}', {
                        name: o.name,
                        value: formatValueDisplayUnit(o.value, o.unit),
                        by: a?.by
                          ? ` ${t('byName', 'by {{name}}', { name: a.by, interpolation: { escapeValue: false } })}`
                          : '',
                        when: a?.at ? formatClinicalDateTime(a.at, t) : '',
                        what: ackWord(a?.action ?? 'REVIEWED'),
                        interpolation: { escapeValue: false },
                      })}
                    </li>
                  );
                })}
              </ul>
            }
          />
        ) : null}
        {offlineSince ? (
          <Alert
            level="info"
            title={t('offlineResultsNotShown', 'Results since {{time}} are not shown.', {
              time: formatClinicalDateTime(offlineSince.toISOString(), t),
            })}
          />
        ) : null}

        {flagsLoading ? (
          <SafetyRow
            level="neutral"
            title={
              <span className={styles.okLine} aria-busy="true" data-testid="flags-loading">
                {t('loadingFlags', 'Checking patient flags…')}
              </span>
            }
          />
        ) : flagList.length ? (
          <Alert level="warning" title={<h3 className={styles.subheading}>{t('patientFlags', 'Patient flags')}</h3>}>
            <ul className={styles.list}>
              {flagList.map((f) => (
                <li key={f.id} className={styles.item}>
                  {f.message}
                </li>
              ))}
            </ul>
          </Alert>
        ) : props.keepFlagsRow && !flags.error ? (
          <SafetyRow
            level="neutral"
            title={
              <span className={styles.okLine} data-testid="flags-none">
                <NoneText>{t('noPatientFlags', 'No patient flags')}</NoneText>
              </span>
            }
          />
        ) : null}
      </>
    );
  }

  return (
    <section className={styles.strip} aria-labelledby="amrs-safety-heading">
      {/* TASK-0036 #1: the card speaks for itself; the heading stays for screen readers (jump by heading) */}
      <h2 id="amrs-safety-heading" className={styles.visuallyHidden}>
        {t('safetyAlerts', 'Safety alerts')}
      </h2>
      <div className={styles.card}>{body}</div>
      <AcknowledgeSheet
        target={acking}
        onClose={() => setAcking(null)}
        criticalCodes={criticalCodes}
        ackPath={ackPath}
        onChanged={() => acks.retry?.()}
        onAcknowledge={props.onAcknowledge && acking ? (_x, a, n) => props.onAcknowledge!(acking, a, n) : undefined}
        onUndoAcknowledge={props.onUndoAcknowledge}
      />
    </section>
  );
}
