/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useState } from 'react';
import { fhirBaseUrl } from '@openmrs/esm-framework';
import { useTranslation } from '../utils/i18n';
import { AlertBadge } from '../components/alert.component';
import { EmptyNote, Section, SectionError, SectionSkeleton } from '../components/section.component';
import { TimeChart } from '../kit/charts.component';
import { List, ListRow } from '../kit/collections.component';
import { Button, Card, kitStyles } from '../kit/primitives.component';
import { type Bundle, type FhirObservation, entries } from '../resources/fhir-types';
import { type ObservationItem, mapObservation } from '../resources/patient-summary.resource';
import { useTrackedSWR } from '../resources/use-tracked-swr';
import { formatClinicalDateTime, formatValueUnit } from '../utils/format';
import {
  type GrowthFlag,
  type GrowthIndicator,
  type GrowthResult,
  type GrowthSex,
  type GrowthTables,
  ageInDays,
  formatCentile,
  formatZ,
  growthApplies,
  growthResult,
  loadGrowthTables,
  ordinal,
  sexOf,
} from './growth-lms';
import styles from './vitals-sections.scss';

// TASK-0038 #5: Growth (WHO) for children. Summary: one section with the latest weight-, length/height-, BMI- and head
// circumference-for-age as centile + z-score, words when outside the knowledgebase cut-offs (never colour alone).
// Vitals history: the same lines plus a z-score chart per measure. Display only; tables: knowledgebase/clinical/growth-who.json.

export interface GrowthPatient {
  birthDate?: string;
  gender?: string;
}

/** The knowledgebase tables (lazy). `enabled` false = nothing is loaded (adults). */
export function useGrowthTables(enabled: boolean): { data?: GrowthTables; error?: Error; retry: () => void } {
  const [state, setState] = useState<{ data?: GrowthTables; error?: Error }>({});
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!enabled) {
      return;
    }
    let live = true;
    loadGrowthTables().then(
      (data) => live && setState({ data }),
      (error: Error) => live && setState({ error }),
    );
    return () => {
      live = false;
    };
  }, [enabled, attempt]);
  return { ...state, retry: () => setAttempt((x) => x + 1) };
}

// TASK-0056 part 2: growthApplies is in ./growth-lms (the summary decides on it before this module loads); re-exported.
export { growthApplies };

/** Head circumference readings (concept from the knowledgebase). Hidden on any error: not safety information. */
function useHeadCircumference(patientUuid: string, conceptUuid: string | undefined) {
  return useTrackedSWR<Bundle<FhirObservation>, Array<ObservationItem>>(
    patientUuid && conceptUuid ? `${fhirBaseUrl}/Observation?patient=${patientUuid}&code=${conceptUuid}&_sort=-date&_count=50&_summary=data` : null,
    (b) => entries(b).map(mapObservation),
  );
}

export interface GrowthReading {
  value: string;
  unit?: string;
  effective?: string;
}

const num = (r?: GrowthReading) => {
  const n = r ? Number(r.value) : NaN;
  return Number.isFinite(n) ? n : undefined;
};

function useGrowthWords() {
  const { t } = useTranslation();
  const name = (ind: GrowthIndicator, ageDays?: number) =>
    ({
      wfa: t('growthWfa', 'Weight-for-age'),
      // WHO: recumbent length under 2 years (730 days), standing height after
      lhfa: ageDays !== undefined && ageDays < 730 ? t('growthLfa', 'Length-for-age') : t('growthHfa', 'Height-for-age'),
      bfa: t('growthBfa', 'BMI-for-age'),
      hcfa: t('growthHcfa', 'Head circumference-for-age'),
    })[ind];
  const flagWord = (f: GrowthFlag, tables: GrowthTables) => {
    const d = tables.display;
    switch (f) {
      case 'low':
        return t('growthBelowCentile', 'Below {{n}} centile', { n: ordinal(d.low_centile) });
      case 'high':
        return t('growthAboveCentile', 'Above {{n}} centile', { n: ordinal(d.high_centile) });
      case 'extremeLow':
        return t('growthBelowSd', 'Below −{{n}} SD', { n: d.extreme_z });
      case 'extremeHigh':
        return t('growthAboveSd', 'Above +{{n}} SD', { n: d.extreme_z });
      default:
        return '';
    }
  };
  const stat = (r: GrowthResult) => t('growthStat', 'Centile {{c}} · z {{z}}', { c: formatCentile(r.centile), z: formatZ(r.z), interpolation: { escapeValue: false } });
  const centile = (r: GrowthResult) => t('growthCentile', 'Centile {{c}}', { c: formatCentile(r.centile), interpolation: { escapeValue: false } });
  const zText = (r: GrowthResult) => t('growthZ', 'z {{z}}', { z: formatZ(r.z), interpolation: { escapeValue: false } });
  return { name, flagWord, stat, centile, zText };
}

interface Line {
  indicator: GrowthIndicator;
  reading: GrowthReading;
  result?: GrowthResult;
}

function computeLines(tables: GrowthTables, sex: GrowthSex, birthDate: string, latest: Partial<Record<GrowthIndicator, GrowthReading>>): Array<Line> {
  const order: Array<GrowthIndicator> = ['wfa', 'lhfa', 'bfa', 'hcfa'];
  return order
    .filter((k) => latest[k])
    .map((k) => {
      const r = latest[k]!;
      const days = ageInDays(birthDate, r.effective);
      const v = num(r);
      return { indicator: k, reading: r, result: days !== undefined && v !== undefined ? growthResult(tables, k, sex, days, v) : undefined };
    });
}

function GrowthRows({ lines, tables, now, unitLabels }: { lines: Array<Line>; tables: GrowthTables; now?: Date; unitLabels?: Record<string, string> }) {
  const { t } = useTranslation();
  const w = useGrowthWords();
  return (
    <List label={t('growthList', 'Growth, WHO centiles')}>
      {lines.map(({ indicator, reading, result }) => {
        const value = formatValueUnit(reading.value, reading.unit ? (unitLabels?.[reading.unit] ?? reading.unit) : undefined);
        const when = formatClinicalDateTime(reading.effective, t, now);
        const title = w.name(indicator, result?.ageDays);
        const flag = result?.flag ? w.flagWord(result.flag, tables) : '';
        const stat = result ? w.stat(result) : t('growthNoReference', 'No WHO reference at this age');
        return (
          <ListRow
            key={indicator}
            title={title}
            subtitle={`${value} · ${when}`}
            end={result ? w.centile(result) : stat}
            endSub={result ? w.zText(result) : undefined}
            extra={flag ? <AlertBadge level="warning">{flag}</AlertBadge> : undefined}
            ariaLabel={[title, value, stat, flag, when].filter(Boolean).join(', ')}
          />
        );
      })}
    </List>
  );
}

/** Summary section: latest values only (from the summary's own vitals request + head circumference). */
export function GrowthSection({
  patientUuid,
  patient,
  latest,
  unitLabels,
  onOpenChart,
  now,
}: {
  patientUuid: string;
  patient?: GrowthPatient;
  latest?: Partial<Record<'weight' | 'height' | 'bmi', GrowthReading>>;
  unitLabels?: Record<string, string>;
  onOpenChart?: () => void;
  now?: Date;
}) {
  const { t } = useTranslation();
  const child = growthApplies(patient, undefined, now);
  const tables = useGrowthTables(child);
  const applies = child && (!tables.data || growthApplies(patient, tables.data.display.show_under_years, now));
  // BUG-0042: the summary renders without `now`; ageInDays has no default (growthApplies does), so default it here
  const hcDays = ageInDays(patient?.birthDate, now ?? new Date());
  const hcRows = tables.data?.tables.hcfa?.M;
  const hcWanted = applies && hcDays !== undefined && hcRows ? hcDays <= hcRows[hcRows.length - 1][0] : false;
  const hc = useHeadCircumference(patientUuid, hcWanted ? tables.data?.concepts?.head_circumference?.uuid : undefined);
  if (!applies) {
    return null;
  }
  const sex = sexOf(patient?.gender)!;
  let content: React.ReactNode;
  let bare = false;
  if (tables.error) {
    content = <SectionError message={t('growthFailed', "Growth reference didn't load. Try again.")} onRetry={tables.retry} error={tables.error} />;
  } else if (!tables.data || !latest) {
    content = <SectionSkeleton lines={2} label={t('loadingGrowth', 'Loading growth')} />;
  } else {
    const lines = computeLines(tables.data, sex, patient!.birthDate!, {
      wfa: latest.weight,
      lhfa: latest.height,
      bfa: latest.bmi,
      hcfa: hc.data?.[0],
    });
    if (!lines.length) {
      content = <EmptyNote>{t('growthNoMeasures', 'No weight or height recorded yet. Record vitals to see centiles.')}</EmptyNote>;
    } else {
      bare = true;
      content = (
        <>
          <GrowthRows lines={lines} tables={tables.data} now={now} unitLabels={unitLabels} />
          <p className={styles.growthSource}>{t('growthSource', 'WHO Child Growth Standards (0–5 y) and WHO 2007 reference (5–19 y).')}</p>
        </>
      );
    }
  }
  return (
    <Section
      id="amrs-growth"
      title={t('growth', 'Growth')}
      bare={bare}
      action={
        onOpenChart ? (
          <Button variant="secondary" size="sm" onClick={onOpenChart} aria-label={t('openGrowthChart', 'Open growth chart')}>
            {t('chart', 'Chart')}
          </Button>
        ) : undefined
      }
    >
      {content}
    </Section>
  );
}

/** Vitals history: latest lines + a z-score chart per measure (shaded = ±chart_band_z SD). */
export function GrowthCard({
  patientUuid,
  patient,
  history,
  unitLabels,
  now,
}: {
  patientUuid: string;
  patient?: GrowthPatient;
  /** Newest first, as the vitals history gives them. */
  history?: Partial<Record<'weight' | 'height' | 'bmi', Array<GrowthReading>>>;
  unitLabels?: Record<string, string>;
  now?: Date;
}) {
  const { t } = useTranslation();
  const w = useGrowthWords();
  const child = growthApplies(patient, undefined, now);
  const tables = useGrowthTables(child);
  const applies = child && (!tables.data || growthApplies(patient, tables.data.display.show_under_years, now));
  const hc = useHeadCircumference(patientUuid, applies ? tables.data?.concepts?.head_circumference?.uuid : undefined);
  if (!applies) {
    return null;
  }
  const sex = sexOf(patient?.gender)!;
  let body: React.ReactNode;
  if (tables.error) {
    body = <SectionError message={t('growthFailed', "Growth reference didn't load. Try again.")} onRetry={tables.retry} error={tables.error} />;
  } else if (!tables.data || !history) {
    body = <SectionSkeleton lines={3} label={t('loadingGrowth', 'Loading growth')} />;
  } else {
    const tb = tables.data;
    const series: Partial<Record<GrowthIndicator, Array<GrowthReading>>> = {
      wfa: history.weight,
      lhfa: history.height,
      bfa: history.bmi,
      hcfa: hc.data,
    };
    const latest = Object.fromEntries(Object.entries(series).map(([k, v]) => [k, v?.[0]])) as Partial<Record<GrowthIndicator, GrowthReading>>;
    const lines = computeLines(tb, sex, patient!.birthDate!, latest);
    if (!lines.length) {
      body = <EmptyNote>{t('growthNoMeasures', 'No weight or height recorded yet. Record vitals to see centiles.')}</EmptyNote>;
    } else {
      const band = tb.display.chart_band_z;
      body = (
        <>
          <GrowthRows lines={lines} tables={tb} now={now} unitLabels={unitLabels} />
          {lines.map(({ indicator }) => {
            const points = (series[indicator] ?? [])
              .map((r) => {
                const d = ageInDays(patient!.birthDate, r.effective);
                const v = num(r);
                const res = d !== undefined && v !== undefined ? growthResult(tb, indicator, sex, d, v) : undefined;
                return res && r.effective ? { at: new Date(r.effective).getTime(), value: res.z, mark: res.flag ? ('abnormal' as const) : undefined } : null;
              })
              .filter((p): p is NonNullable<typeof p> => p !== null);
            return points.length > 1 ? (
              <Card key={indicator} className={styles.growthChart}>
                <p className={styles.growthChartTitle}>{t('growthZTrend', '{{name}}, z-score over time', { name: w.name(indicator, lines.find((l) => l.indicator === indicator)?.result?.ageDays) })}</p>
                <TimeChart points={points} band={{ low: -band, high: band }} />
                <p className={kitStyles.small} style={{ margin: 0 }}>
                  {t('growthBand', 'Shaded: z −{{n}} to +{{n}}. Marked points are outside the centile cut-offs.', { n: band })}
                </p>
              </Card>
            ) : null;
          })}
          <p className={styles.growthSource}>{t('growthSource', 'WHO Child Growth Standards (0–5 y) and WHO 2007 reference (5–19 y).')}</p>
        </>
      );
    }
  }
  return (
    <section id="amrs-growth" aria-labelledby="amrs-growth-heading" className={styles.growthCard}>
      <h2 id="amrs-growth-heading" className={styles.growthHeading}>
        {t('growthWho', 'Growth (WHO)')}
      </h2>
      {body}
    </section>
  );
}

/** Vitals form: BMI-for-age for the BMI being typed (children). Null when not applicable or tables not loaded. */
export function useBmiForAge(patient: GrowthPatient | undefined, bmi: number | undefined, now: Date = new Date()): string | null {
  const { t } = useTranslation();
  const child = growthApplies(patient, undefined, now);
  const tables = useGrowthTables(child && bmi !== undefined);
  const sex = sexOf(patient?.gender);
  const days = ageInDays(patient?.birthDate, now);
  if (!child || !tables.data || bmi === undefined || !sex || days === undefined) {
    return null;
  }
  const r = growthResult(tables.data, 'bfa', sex, days, bmi);
  if (!r) {
    return null;
  }
  const d = tables.data.display;
  const flag =
    r.flag === 'low'
      ? t('growthBelowCentile', 'Below {{n}} centile', { n: ordinal(d.low_centile) })
      : r.flag === 'high'
        ? t('growthAboveCentile', 'Above {{n}} centile', { n: ordinal(d.high_centile) })
        : r.flag === 'extremeLow'
          ? t('growthBelowSd', 'Below −{{n}} SD', { n: d.extreme_z })
          : r.flag === 'extremeHigh'
            ? t('growthAboveSd', 'Above +{{n}} SD', { n: d.extreme_z })
            : '';
  return [
    t('bmiForAgeLine', 'BMI-for-age (WHO): centile {{c}}, z {{z}}', { c: formatCentile(r.centile), z: formatZ(r.z), interpolation: { escapeValue: false } }),
    flag,
  ]
    .filter(Boolean)
    .join(' · ');
}
