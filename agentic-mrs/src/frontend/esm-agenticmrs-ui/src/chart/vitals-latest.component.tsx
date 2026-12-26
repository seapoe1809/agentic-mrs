/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useId, useState } from 'react';
import dayjs from 'dayjs';
import { NoneText } from '../components/section.component';
import { useTranslation } from '../utils/i18n';
import { AlertBadge, type AlertLevel } from '../components/alert.component';
import { alertLevelForFlag, flagLevel, type FlagLevel, useFlagWord } from '../components/clinical-value.component';
import { SectionError } from '../components/section.component';
import { Section, Skeleton } from '../kit/collections.component';
import { Button, Card, kitStyles } from '../kit/primitives.component';
import type { VitalKey, VitalsSummary } from '../resources/patient-summary.resource';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { formatClinicalDateTime, formatValueUnit } from '../utils/format';
import { useConfig } from '@openmrs/esm-framework';
import { ageInWords, isStale } from '../patient-summary/stale';
import styles from './vitals-sections.scss';
import { ageYears, bmiBand, normalizeFlowsheet } from '../resources/flowsheet.resource';

/**
 * TASK-0039 #14: BMI is never "Critical" (the server's reference range flags 30.9 as HH): adults get the knowledgebase
 * category word (e.g. "Obese · Asian-Indian cut-offs" on the form), children none (BMI-for-age lives under Growth).
 */
export function useBmiBand(birthDate: string | undefined) {
  const config = useConfig<{ flowsheet?: unknown }>();
  const fs = normalizeFlowsheet(config?.flowsheet);
  const age = ageYears(birthDate);
  const adult = age !== undefined && age >= (fs.bmi?.adultAgeYears ?? 18);
  return (value: string | number | undefined) => {
    const n = Number(value);
    return adult && Number.isFinite(n) ? bmiBand(fs.bmi, n) : undefined;
  };
}

/** A value more than this before the newest reading belongs to an earlier set (one set = one encounter time). */
const SAME_SET_MS = 60 * 60 * 1000;

/** "26 Oct" this year, "26 Oct 2025" otherwise. */
export function shortVitalDate(iso: string | undefined, now: Date = new Date()): string {
  if (!iso) {
    return '';
  }
  const d = dayjs(iso);
  return d.year() === now.getFullYear() ? d.format('D MMM') : d.format('D MMM YYYY');
}

/**
 * TASK-0039 #2: the latest value of each vital may come from a different day (weight today, BP from October). Each
 * value carries its own date; values older than the newest set are "older". BP uses the systolic reading's time.
 */
export function vitalDates(data: VitalsSummary | undefined, now: Date = new Date()) {
  const out: Record<string, { date: string; older: boolean; effective?: string }> = {};
  if (!data?.lastRecorded) {
    return { byKey: out, mixed: false };
  }
  const newest = Date.parse(data.lastRecorded);
  const put = (key: string, effective?: string) => {
    if (!effective) {
      return;
    }
    out[key] = { date: shortVitalDate(effective, now), older: newest - Date.parse(effective) > SAME_SET_MS, effective };
  };
  const l = data.latest;
  put('bp', l.systolicBloodPressure?.effective ?? l.diastolicBloodPressure?.effective);
  for (const k of ['pulse', 'temperature', 'respiratoryRate', 'oxygenSaturation', 'weight', 'height', 'bmi'] as Array<VitalKey>) {
    put(k, l[k]?.effective);
  }
  return { byKey: out, mixed: Object.values(out).some((x) => x.older) };
}

/**
 * TASK-0030: the latest vital signs at the top of the Vitals screen, before any entry field. One dense card: label,
 * value + unit, and the server's flag as word + colour (never colour alone). Read only; "All readings" opens history.
 */
export function LatestVitals({
  latest,
  criticalCodes,
  unitLabels,
  onOpenHistory,
  now,
  staleHours,
  collapsible,
  birthDate,
}: {
  latest: TrackedResult<VitalsSummary>;
  criticalCodes: Array<string>;
  unitLabels: Record<string, string>;
  onOpenHistory?: () => void;
  now?: Date;
  /** TASK-0036 #5: older than this = "Old" (default: config staleVitalsHours). */
  staleHours?: number;
  /**
   * TASK-0038 #10: Record vitals screen: one line ("Old · last set 7 Apr, 8 months ago · Show") above the form, so the
   * first field is near the top; flagged values stay on the line (safety facts are never behind the tap).
   */
  collapsible?: boolean;
  /** TASK-0039 #14: for the BMI category word (adults). */
  birthDate?: string;
}) {
  const { t } = useTranslation();
  const config = useConfig<{ staleVitalsHours?: number }>();
  const staleAfter = staleHours ?? config?.staleVitalsHours ?? 24;
  const flagWord = useFlagWord();
  const bmiBandOf = useBmiBand(birthDate);
  const unit = (u?: string) => (u ? (unitLabels[u] ?? u) : undefined);
  const data = latest.data;
  const [expanded, setExpanded] = useState(false);
  const bodyId = useId();
  let body: React.ReactNode;
  if (latest.error) {
    body = <SectionError message={t('vitalsFailed', "Vitals didn't load. Try again.")} onRetry={latest.retry} error={latest.error} />;
  } else if (!data) {
    body = (
      <Card aria-busy="true" role="status" aria-label={t('loadingVitals', 'Loading vitals')} className={styles.latestCard}>
        <Skeleton height={14} />
        <Skeleton height={14} width="70%" />
      </Card>
    );
  } else if (!Object.keys(data.latest).length) {
    body = <p className={kitStyles.small}><NoneText>{t('noVitalsYet', 'No vitals recorded yet. Add them below.')}</NoneText></p>;
  } else {
    const l = data.latest;
    const worst = (levels: Array<FlagLevel>): FlagLevel =>
      levels.find((x) => x.startsWith('critical')) ?? levels.find((x) => x !== 'none' && x !== 'normal') ?? 'none';
    const items: Array<{ key: string; label: string; value: string; unit?: string; level: FlagLevel; band?: { label: string; level: AlertLevel } }> = [];
    if (l.systolicBloodPressure || l.diastolicBloodPressure) {
      items.push({
        key: 'bp',
        label: t('bp', 'BP'),
        value: `${l.systolicBloodPressure?.value ?? '–'}/${l.diastolicBloodPressure?.value ?? '–'}`,
        unit: unit(l.systolicBloodPressure?.unit ?? l.diastolicBloodPressure?.unit),
        level: worst([
          flagLevel(l.systolicBloodPressure?.interpretationCode, criticalCodes),
          flagLevel(l.diastolicBloodPressure?.interpretationCode, criticalCodes),
        ]),
      });
    }
    const rows: Array<[VitalKey, string]> = [
      ['pulse', t('hr', 'HR')],
      ['temperature', t('temp', 'Temp')],
      ['respiratoryRate', t('rr', 'RR')],
      ['oxygenSaturation', t('spo2', 'SpO₂')],
      ['weight', t('weight', 'Weight')],
      ['height', t('height', 'Height')],
      ['bmi', t('bmi', 'BMI')],
    ];
    for (const [k, label] of rows) {
      const o = l[k];
      if (o) {
        items.push(
          k === 'bmi'
            ? { key: k, label, value: o.value, unit: unit(o.unit), level: 'none', band: bmiBandOf(o.value) }
            : { key: k, label, value: o.value, unit: unit(o.unit), level: flagLevel(o.interpretationCode, criticalCodes) },
        );
      }
    }
    const stale = isStale(data.lastRecorded, staleAfter, now);
    const dates = vitalDates(data, now);
    if (collapsible && !expanded) {
      const flagged = items.filter((x) => alertLevelForFlag(x.level));
      const when = formatClinicalDateTime(data.lastRecorded, t, now);
      return (
        <div className={styles.latestLine} data-testid="latest-vitals-line">
          {stale ? <AlertBadge level="warning">{t('oldWord', 'Old')}</AlertBadge> : null}
          <span className={styles.latestLineText}>
            {dates.mixed ? `${t('mixedDates', 'Mixed dates')} · ` : ''}
            {stale
              ? t('lastSetAgo', 'Last set {{when}}, {{ago}}', { when, ago: ageInWords(data.lastRecorded, t, now) })
              : t('lastSet', 'Last set {{when}}', { when })}
          </span>
          {flagged.map((x) => (
            <AlertBadge key={x.key} level={alertLevelForFlag(x.level)!}>
              {`${x.label} ${formatValueUnit(x.value, x.unit)} ${flagWord(x.level)}`}
            </AlertBadge>
          ))}
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setExpanded(true)}
            aria-expanded={false}
            aria-controls={bodyId}
            aria-label={t('showLatestVitals', 'Show latest vitals')}
          >
            {t('show', 'Show')}
          </Button>
        </div>
      );
    }
    body = (
      <Card className={styles.latestCard} id={bodyId}>
        {dates.mixed ? (
          <p className={styles.mixedLine} data-testid="vitals-mixed">
            {t('mixedDatesLine', 'Mixed dates: each value shows the day it was taken.')}
          </p>
        ) : null}
        {stale ? (
          <p className={styles.staleLine} data-testid="vitals-stale">
            <AlertBadge level="warning">{t('oldWord', 'Old')}</AlertBadge>
            <span>{t('vitalsOldLineAgo', 'Recorded {{ago}}. Not today’s values.', { ago: ageInWords(data.lastRecorded, t, now) })}</span>
          </p>
        ) : null}
        <dl className={stale ? `${styles.latestGrid} ${styles.latestStale}` : styles.latestGrid} data-testid="latest-vitals">
          {items.map((x) => {
            const alert = alertLevelForFlag(x.level);
            return (
              <div key={x.key} className={styles.latestItem} data-flag={alert ?? undefined}>
                <dt>{x.label}</dt>
                <dd>
                  <b>{formatValueUnit(x.value, x.unit)}</b>
                  {alert ? <AlertBadge level={alert}>{flagWord(x.level)}</AlertBadge> : null}
                  {x.band ? <AlertBadge level={x.band.level}>{x.band.label}</AlertBadge> : null}
                  {dates.mixed && dates.byKey[x.key] ? (
                    <VitalDate {...dates.byKey[x.key]} ago={olderAge(dates.byKey[x.key], staleAfter, t, now)} />
                  ) : null}
                </dd>
              </div>
            );
          })}
        </dl>
        <span className={styles.latestActions}>
          {onOpenHistory ? (
            <Button variant="ghost" size="sm" onClick={onOpenHistory}>
              {t('vitalsHistoryLink', 'All readings')}
            </Button>
          ) : null}
          {collapsible ? (
            <Button variant="ghost" size="sm" onClick={() => setExpanded(false)} aria-expanded aria-controls={bodyId}>
              {t('hide', 'Hide')}
            </Button>
          ) : null}
        </span>
      </Card>
    );
  }
  return (
    <Section
      title={t('latestVitals', 'Latest vitals')}
      meta={
        data?.lastRecorded
          ? vitalDates(data, now).mixed
            ? t('mixedDates', 'Mixed dates')
            : formatClinicalDateTime(data.lastRecorded, t, now)
          : undefined
      }
    >
      {body}
    </Section>
  );
}

/** TASK-0039 #2: the day a value was taken; an older one says so in words (not colour only). */
/**
 * BUG-0072: how old a tile's reading is, in words, when it is from an earlier set AND past the stale threshold (config
 * staleVitalsHours, the same rule as the "Old" line); undefined otherwise.
 */
export function olderAge(
  d: { older: boolean; effective?: string } | undefined,
  staleHours: number,
  t: (k: string, d: string, o?: Record<string, unknown>) => string,
  now?: Date,
): string | undefined {
  return d?.older && isStale(d.effective, staleHours, now) ? ageInWords(d.effective, t, now) : undefined;
}

/** BUG-0072: `ago` = plain age of an old reading ("19 years ago", muted), so a 2007 value never passes for today's. */
export function VitalDate({ date, older, ago }: { date: string; older: boolean; ago?: string }) {
  const { t } = useTranslation();
  return older ? (
    <span className={styles.vitalDateOlder} data-testid="vital-date-older">
      <AlertBadge level="neutral">{t('olderOn', 'Older · {{date}}', { date })}</AlertBadge>
      {ago ? (
        <span className={styles.vitalDate} data-testid="vital-date-ago">
          {ago}
        </span>
      ) : null}
    </span>
  ) : (
    <span className={styles.vitalDate} data-testid="vital-date">
      {date}
    </span>
  );
}
