/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useState } from 'react';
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
}

/**
 * One test's trend (TASK-0027 item 2, research §2 + owner addendum): time-scaled chart from 3 results (fewer = list
 * only), shaded normal band only when the server has a normal range, every flagged point marked. The list under the
 * chart, newest first, is the accessible version (value, time and flag in each row's text).
 */
export function LabTrendView({ name, trend, all, onShowAll, months, now }: LabTrendViewProps) {
  const { t } = useTranslation();
  const flagWord = useFlagWord();
  if (trend.error) {
    return <SectionError message={t('trendFailed', "Earlier results didn't load. Try again.")} onRetry={trend.retry} />;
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
          ? t('trendAllCount', '{{count}} results, all recorded.', { count: d.points.length })
          : t('trendWindowCount', 'Up to {{max}} newest from the last {{months}} months.', { max: d.points.length, months })}
      </p>
      {showAll}
    </div>
  );
}

/** Container: loads the trend while mounted. `all` resets when the test changes. */
export function LabTrendPanel({ patientUuid, conceptUuid, name, now }: { patientUuid: string; conceptUuid: string; name: string; now?: Date }) {
  const config = useConfig<AgenticConfig>();
  const [all, setAll] = useState(false);
  useEffect(() => setAll(false), [conceptUuid]);
  const months = config.lab?.trendMonths ?? 12;
  const trend = useLabTrend(patientUuid, conceptUuid, {
    all,
    months,
    max: config.lab?.trendMax ?? 10,
    criticalCodes: config.criticalInterpretationCodes ?? ['HH', 'LL', 'AA'],
  });
  return <LabTrendView name={name} trend={trend} all={all} onShowAll={() => setAll(true)} months={months} now={now} />;
}

/** Trend in a sheet (Results screen: tap a flag). */
export function LabTrendSheet({
  patientUuid,
  test,
  onClose,
}: {
  patientUuid: string;
  test: { conceptUuid: string; name: string } | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Sheet open={Boolean(test)} onClose={onClose} title={t('trendTitle', 'Trend: {{name}}', { name: test?.name ?? '', ...noEscape })}>
      {test ? <LabTrendPanel patientUuid={patientUuid} conceptUuid={test.conceptUuid} name={test.name} /> : null}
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
