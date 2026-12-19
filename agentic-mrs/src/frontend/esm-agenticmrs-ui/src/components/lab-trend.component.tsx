/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useState } from 'react';
import dayjs from 'dayjs';
import { useTranslation } from '../utils/i18n';
import { useConfig } from '@openmrs/esm-framework';
import type { AgenticConfig } from '../config-schema';
import { TimeChart } from '../kit/charts.component';
import { Button, kitStyles } from '../kit/primitives.component';
import { SkeletonList } from '../kit/collections.component';
import { Sheet } from '../kit/overlays.component';
import { type LabTrend, useLabTrend } from '../resources/lab-trend.resource';
import { rangeText } from '../resources/lab-flags';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { formatClinicalDateTime, formatDisplayDate, formatValueUnit } from '../utils/format';
import { AlertBadge } from './alert.component';
import { alertLevelForFlag, FlagBadge, type FlagLevel, useFlagWord } from './clinical-value.component';
import { EmptyLine, SectionError } from './section.component';
import kit from '../kit/kit.scss';

const noEscape = { interpolation: { escapeValue: false } };

export interface LabTrendViewProps {
  name: string;
  trend: TrackedResult<LabTrend>;
  all: boolean;
  onShowAll: () => void;
  months: number;
  now?: Date;
  /** TASK-0036 #8: the window was widened to include the tapped result; its start (ISO) is said above the chart. */
  widenedFrom?: string;
}

/**
 * One test's trend (TASK-0027 item 2, research §2 + owner addendum): time-scaled chart from 3 results (fewer = list
 * only), shaded normal band only when the server has a normal range, every flagged point marked. The list under the
 * chart, newest first, is the accessible version (value, time and flag in each row's text).
 */
export function LabTrendView({ name, trend, all, onShowAll, months, now, widenedFrom }: LabTrendViewProps) {
  const { t } = useTranslation();
  const flagWord = useFlagWord();
  if (trend.error) {
    return <SectionError message={t('trendFailed', "Earlier results didn't load. Try again.")} onRetry={trend.retry} error={trend.error} />;
  }
  if (!trend.data) {
    return <SkeletonList rows={3} label={t('loadingTrend', 'Loading earlier results')} />;
  }
  const d = trend.data;
  const showAll = !all ? (
    <Button variant="secondary" size="sm" onClick={onShowAll}>
      {t('trendShowAll', 'Show all')}
    </Button>
  ) : null;
  if (!d.points.length) {
    return (
      <EmptyLine action={showAll ?? undefined}>
        {all
          ? t('trendNone', 'No results recorded for {{name}}.', { name, ...noEscape })
          : t('trendNoneWindow', 'No results for {{name}} in the last {{months}} months.', { name, months, ...noEscape })}
      </EmptyLine>
    );
  }
  const numeric = d.points.filter((p) => typeof p.numeric === 'number');
  const range = rangeText(d.normal);
  const oldest = d.points[d.points.length - 1];
  const newest = d.points[0];
  return (
    <div style={{ display: 'grid', gap: 10 }} data-testid="lab-trend">
      {widenedFrom && !all ? (
        <p className={kitStyles.small} style={{ margin: 0 }}>
          {t('trendShowingSince', 'Showing since {{date}}', { date: dayjs(widenedFrom).format('MMM YYYY'), ...noEscape })}
        </p>
      ) : null}
      {numeric.length >= 3 ? (
        <>
          <TimeChart
            points={numeric.map((p) => {
              const al = alertLevelForFlag(p.level);
              return { at: p.at, value: p.numeric!, mark: al === 'critical' ? 'critical' : al === 'warning' ? 'abnormal' : undefined };
            })}
            band={d.normal}
          />
          <div className={kit.timeAxis} aria-hidden="true">
            <span>{formatDisplayDate(oldest.effective)}</span>
            <span>{formatDisplayDate(newest.effective)}</span>
          </div>
        </>
      ) : null}
      <p className={kitStyles.small} style={{ margin: 0 }}>
        {range
          ? t('trendRange', 'Shaded: normal {{range}} {{unit}} (current range from the lab system).', { range, unit: d.unit ?? '', ...noEscape })
          : t('noReferenceRange', 'No reference range')}
      </p>
      <ol className={kit.trendList} aria-label={t('trendListOf', 'Results for {{name}}, newest first', { name, ...noEscape })}>
        {d.points.map((p) => {
          const word = flagWord(p.level);
          return (
            <li key={p.id} aria-label={[formatValueUnit(p.value, p.unit), word, formatClinicalDateTime(p.effective, t, now)].filter(Boolean).join(', ')}>
              <span>{formatClinicalDateTime(p.effective, t, now)}</span>
              <b>{formatValueUnit(p.value, p.unit)}</b>
              {alertLevelForFlag(p.level) ? <FlagBadge level={p.level} /> : <span />}
            </li>
          );
        })}
      </ol>
      <p className={kitStyles.small} style={{ margin: 0 }}>
        {all
          ? t('trendAllCount', '{{count}} results, all recorded.', { defaultValue_one: '{{count}} result, recorded.', count: d.points.length })
          : widenedFrom
            ? t('trendWidenedCount', 'Up to {{max}} newest since {{date}}.', { max: d.points.length, date: dayjs(widenedFrom).format('MMM YYYY'), ...noEscape })
            : t('trendWindowCount', 'Up to {{max}} newest from the last {{months}} months.', { max: d.points.length, months })}
      </p>
      {showAll}
    </div>
  );
}

/**
 * TASK-0036 #8: months of window so that a result dated `include` is inside it (never fewer than `months`). The trend
 * must always show the value the clinician tapped.
 */
export function windowMonthsToInclude(months: number, include: string | undefined, now = new Date()): number {
  if (!include) {
    return months;
  }
  const at = dayjs(include);
  if (!at.isValid()) {
    return months;
  }
  const since = dayjs(now).subtract(months, 'month');
  if (!at.isBefore(since)) {
    return months;
  }
  // whole months back to the start of the tapped result's month
  return Math.max(months, dayjs(now).diff(at.startOf('month'), 'month') + 1);
}

/** Container: loads the trend while mounted. `all` resets when the test changes. `include` = the tapped result's date. */
export function LabTrendPanel({ patientUuid, conceptUuid, name, now, include }: { patientUuid: string; conceptUuid: string; name: string; now?: Date; include?: string }) {
  const config = useConfig<AgenticConfig>();
  const [all, setAll] = useState(false);
  useEffect(() => setAll(false), [conceptUuid]);
  const baseMonths = config.lab?.trendMonths ?? 12;
  const months = windowMonthsToInclude(baseMonths, include, now);
  const widenedFrom = months > baseMonths ? dayjs(now).subtract(months, 'month').toISOString() : undefined;
  const trend = useLabTrend(patientUuid, conceptUuid, {
    all,
    months,
    max: config.lab?.trendMax ?? 10,
    criticalCodes: config.criticalInterpretationCodes ?? ['HH', 'LL', 'AA'],
  });
  return <LabTrendView name={name} trend={trend} all={all} onShowAll={() => setAll(true)} months={months} now={now} widenedFrom={widenedFrom} />;
}

/** Trend in a sheet (Results screen: tap a flag). */
export function LabTrendSheet({
  patientUuid,
  test,
  onClose,
}: {
  patientUuid: string;
  /** `include`: the tapped result's date; the window widens to include it (TASK-0036 #8). */
  test: { conceptUuid: string; name: string; include?: string } | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Sheet open={Boolean(test)} onClose={onClose} title={t('trendTitle', 'Trend: {{name}}', { name: test?.name ?? '', ...noEscape })}>
      {test ? <LabTrendPanel patientUuid={patientUuid} conceptUuid={test.conceptUuid} name={test.name} include={test.include} /> : null}
    </Sheet>
  );
}

/**
 * A flag you can tap to see the test's trend (lab entry, Results). Word + arrow + colour; the accessible name says the
 * flag first, then the action. `noRange` shows the neutral "No reference range" instead of a flag.
 */
export function TrendFlagButton({
  level,
  noRange,
  name,
  onClick,
  expanded,
}: {
  level: FlagLevel;
  noRange?: boolean;
  name: string;
  onClick: () => void;
  expanded?: boolean;
}) {
  const { t } = useTranslation();
  const word = useFlagWord()(level);
  const flagged = Boolean(alertLevelForFlag(level));
  const said = noRange ? t('noReferenceRange', 'No reference range') : flagged ? word : t('normal', 'Normal');
  return (
    <button
      type="button"
      className={kit.flagButton}
      onClick={onClick}
      aria-expanded={expanded}
      aria-label={t('flagShowTrend', '{{flag}}. Show {{name}} trend', { flag: said, name, ...noEscape })}
    >
      {noRange ? (
        <AlertBadge level="neutral">{said}</AlertBadge>
      ) : flagged ? (
        <FlagBadge level={level} />
      ) : (
        <AlertBadge level="success">{said}</AlertBadge>
      )}
      <span className={kit.flagButtonMore} aria-hidden="true">
        {expanded ? t('trendHide', 'Hide trend') : t('trendShow', 'Trend')}
      </span>
    </button>
  );
}
