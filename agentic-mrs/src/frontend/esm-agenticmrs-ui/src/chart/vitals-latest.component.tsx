/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { useTranslation } from '../utils/i18n';
import { AlertBadge } from '../components/alert.component';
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
}: {
  latest: TrackedResult<VitalsSummary>;
  criticalCodes: Array<string>;
  unitLabels: Record<string, string>;
  onOpenHistory?: () => void;
  now?: Date;
  /** TASK-0036 #5: older than this = "Old" (default: config staleVitalsHours). */
  staleHours?: number;
}) {
  const { t } = useTranslation();
  const config = useConfig<{ staleVitalsHours?: number }>();
  const staleAfter = staleHours ?? config?.staleVitalsHours ?? 24;
  const flagWord = useFlagWord();
  const unit = (u?: string) => (u ? (unitLabels[u] ?? u) : undefined);
  const data = latest.data;
  let body: React.ReactNode;
  if (latest.error) {
    body = <SectionError message={t('vitalsFailed', "Vitals didn't load. Try again.")} onRetry={latest.retry} />;
  } else if (!data) {
    body = (
      <Card aria-busy="true" role="status" aria-label={t('loadingVitals', 'Loading vitals')} className={styles.latestCard}>
        <Skeleton height={14} />
        <Skeleton height={14} width="70%" />
      </Card>
    );
  } else if (!Object.keys(data.latest).length) {
    body = <p className={kitStyles.small}>{t('noVitalsYet', 'No vitals recorded yet. Add them below.')}</p>;
  } else {
    const l = data.latest;
    const worst = (levels: Array<FlagLevel>): FlagLevel =>
      levels.find((x) => x.startsWith('critical')) ?? levels.find((x) => x !== 'none' && x !== 'normal') ?? 'none';
    const items: Array<{ key: string; label: string; value: string; unit?: string; level: FlagLevel }> = [];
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
        items.push({ key: k, label, value: o.value, unit: unit(o.unit), level: flagLevel(o.interpretationCode, criticalCodes) });
      }
    }
    const stale = isStale(data.lastRecorded, staleAfter, now);
    body = (
      <Card className={styles.latestCard}>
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
                </dd>
              </div>
            );
          })}
        </dl>
        {onOpenHistory ? (
          <Button variant="ghost" size="sm" onClick={onOpenHistory}>
            {t('vitalsHistoryLink', 'All readings')}
          </Button>
        ) : null}
      </Card>
    );
  }
  return (
    <Section
      title={t('latestVitals', 'Latest vitals')}
      meta={data?.lastRecorded ? formatClinicalDateTime(data.lastRecorded, t, now) : undefined}
    >
      {body}
    </Section>
  );
}
