/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { useTranslation } from '../utils/i18n';
import { ConfigurableLink, navigate } from '@openmrs/esm-framework';
import { Alert, AlertBadge, type AlertLevel } from '../components/alert.component';
import { CheckmarkFilled, CircleDash, InformationFilled, WarningAltFilled, WarningFilled } from '@carbon/react/icons';
import { Button } from '../kit/primitives.component';
import { SectionError, SectionSkeleton } from '../components/section.component';
import { flagLevel, useFlagWord } from '../components/clinical-value.component';
import { useSlowFlag } from '../hooks/useSlowFlag';
import { formatClinicalDateTime, formatValueUnit } from '../utils/format';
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
  criticalResults: { data?: Array<ObservationItem & { later?: ObservationItem }>; error?: Error; isLoading: boolean; retry: () => void };
  /** BUG-0005: the rolling window the critical list covers (config lab.criticalWindowHours). */
  criticalWindowHours?: number;
  flags: { data?: Array<FlagItem>; error?: Error; isLoading: boolean; retry: () => void };
  /** Offline with cached data: critical results newer than this are not shown. */
  offlineSince?: Date;
  newPatient?: boolean;
  /** Recorded allergy status (REST): "No known allergies" is shown as such, never as "not recorded" (W-15). */
  allergyStatus?: AllergyStatus;
  /** Opens the in-app Add allergy sheet (TASK-0022). Absent = "Record" goes to the full chart. */
  onAddAllergy?: () => void;
}

const ROW_ICONS = { critical: WarningFilled, warning: WarningAltFilled, info: InformationFilled, success: CheckmarkFilled, neutral: CircleDash } as const;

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
  const { allergies, criticalResults, flags, patientUuid, chartBasePath, criticalCodes, offlineSince, newPatient, allergyStatus, onAddAllergy } = props;
  const loading = allergies.isLoading || criticalResults.isLoading || flags.isLoading;
  const failed = allergies.error || criticalResults.error || flags.error;
  const slow = useSlowFlag(loading && !failed);
  const flagWord = useFlagWord();

  // TASK-0036 #2: severity as word + icon (AlertBadge), never colour only. "Critical" stays a lab-result word.
  const severityBadge = (a: AllergyItem) => {
    const level = a.severity === 'severe' ? 'critical' : a.severity === 'moderate' ? 'warning' : a.severity === 'mild' ? 'neutral' : undefined;
    return level ? <AlertBadge level={level}>{severityWord(a.severity)}</AlertBadge> : null;
  };
  const severityWord = (s: Severity) =>
    s === 'severe' ? t('severe', 'Severe') : s === 'moderate' ? t('moderate', 'Moderate') : s === 'mild' ? t('mild', 'Mild') : '';

  const retryAll = () => {
    allergies.error && allergies.retry();
    criticalResults.error && criticalResults.retry();
    flags.error && flags.retry();
  };

  let body: React.ReactNode;
  if (failed) {
    body = (
      <SectionError
        blocking
        message={t(
          'safetyFailed',
          "Allergies and alerts didn't load. Don't rely on this screen until they do. Try again.",
        )}
        onRetry={retryAll}
      />
    );
  } else if (loading) {
    body = (
      <>
        <SectionSkeleton lines={2} label={t('loadingSafety', 'Loading allergies and alerts…')} />
        {slow ? <Alert level="info" role="status" title={t('loadingSafety', 'Loading allergies and alerts…')} /> : null}
      </>
    );
  } else {
    const list = allergies.data ?? [];
    // All severe allergies always show, whatever the count; then fill up to 4.
    const severe = list.filter((a) => a.severity === 'severe' || a.highCriticality);
    const rest = list.filter((a) => !severe.includes(a));
    const shown = [...severe, ...rest.slice(0, Math.max(0, MAX_ALLERGIES_SHOWN - severe.length))];
    const crit = criticalResults.data ?? [];
    const flagList = flags.data ?? [];
    const announce = crit.length
      ? t('criticalAnnounce', '{{count}} critical result: {{first}}', {
          count: crit.length,
          first: `${crit[0].name} ${crit[0].value}, ${flagWord(flagLevel(crit[0].interpretationCode, criticalCodes))}`,
        })
      : '';

    body = (
      <>
        {newPatient ? (
          <SafetyRow level="info" title={<p className={styles.okLine}>{t('newPatient', 'New patient. No history yet. Start by recording allergies and vitals.')}</p>} />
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
        ) : list.length === 0 ? (
          // "Not recorded" is a safety fact of its own: never an empty space, never shown as "none".
          <SafetyRow
            level="neutral"
            title={<h3 className={styles.subheading}>{t('allergiesNotRecorded', 'Allergies not recorded')}</h3>}
            action={
              show('allergy.add') ? (
                <Button variant="moss" size="sm" onClick={onAddAllergy ?? (() => navigate({ to: phonePatientPath(patientUuid, 'allergies') }))}>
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
                <Button variant="secondary" size="sm" onClick={onAddAllergy} aria-label={t('addAllergy', 'Add allergy')}>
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
                  aria-label={[t('allergyWord', 'Allergy'), a.allergen, severityWord(a.severity).toLowerCase(), a.highCriticality ? t('highRisk', 'High risk').toLowerCase() : '', a.reactions.join(', ').toLowerCase()]
                    .filter(Boolean)
                    .join(', ')}
                >
                  <strong>{a.allergen}</strong>
                  {severityBadge(a) || a.highCriticality ? (
                    <span className={styles.badges}>
                      {severityBadge(a)}
                      {a.highCriticality ? <AlertBadge level="critical">{t('highRisk', 'High risk')}</AlertBadge> : null}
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
                {t('viewAllAllergies', 'View all {{count}} allergies', { count: list.length })}
              </ConfigurableLink>
            ) : null}
          </SafetyRow>
        )}

        {announce ? (
          <div className={styles.visuallyHidden} role="alert">
            {announce}
          </div>
        ) : null}
        {crit.length === 0 ? (
          // TASK-0036 #1: reassurance costs one line, not an alert-sized box
          <SafetyRow
            level="success"
            title={
              <>
                <h3 className={styles.visuallyHidden}>{t('criticalResults', 'Critical results')}</h3>
                <span className={styles.okLine}>{t('noCriticalInWindow', 'No critical results in the last {{hours}} h.', { hours: props.criticalWindowHours ?? 72 })}</span>
              </>
            }
          />
        ) : (
          <Alert level="critical" title={<h3 className={styles.subheading}>{t('criticalResults', 'Critical results')}</h3>}>
            <ul className={styles.list}>
              {crit.map((o) => (
                <li key={o.id} className={styles.item}>
                  {o.name} {formatValueUnit(o.value, o.unit)} ·{' '}
                  <strong>{flagWord(flagLevel(o.interpretationCode, criticalCodes))}</strong> ·{' '}
                  {formatClinicalDateTime(o.effective, t)}
                  {o.later ? (
                    // BUG-0005: a later result is context; it does not close the critical
                    <span className={styles.later}>
                      {' · '}
                      {t('criticalLater', 'later {{value}} ({{flag}}) at {{when}}', {
                        value: formatValueUnit(o.later.value, o.later.unit),
                        flag: flagWord(flagLevel(o.later.interpretationCode, criticalCodes)) || t('normal', 'Normal'),
                        when: formatClinicalDateTime(o.later.effective, t),
                        interpolation: { escapeValue: false },
                      })}
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
          </Alert>
        )}
        {offlineSince ? (
          <Alert
            level="info"
            title={t('offlineResultsNotShown', 'Results since {{time}} are not shown.', {
              time: formatClinicalDateTime(offlineSince.toISOString(), t),
            })}
          />
        ) : null}

        {flagList.length ? (
          <Alert level="warning" title={<h3 className={styles.subheading}>{t('patientFlags', 'Patient flags')}</h3>}>
            <ul className={styles.list}>
              {flagList.map((f) => (
                <li key={f.id} className={styles.item}>
                  {f.message}
                </li>
              ))}
            </ul>
          </Alert>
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
    </section>
  );
}
