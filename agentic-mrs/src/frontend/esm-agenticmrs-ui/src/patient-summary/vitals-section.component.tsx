/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import dayjs from 'dayjs';
import { useTranslation } from '../utils/i18n';
import { AlertBadge } from '../components/alert.component';
import { alertLevelForFlag, flagLevel, useFlagWord, type FlagLevel } from '../components/clinical-value.component';
import { EmptyLine, Section, SectionError, SectionSkeleton } from '../components/section.component';
import { Sparkline } from '../kit/charts.component';
import { Button, Tile, kitStyles } from '../kit/primitives.component';
import type { VitalKey, VitalsSummary } from '../resources/patient-summary.resource';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { formatClinicalDateTime, formatValueUnit } from '../utils/format';
import FlowsheetTiles from './flowsheet-tiles.component';
import type { HistoryKey } from '../resources/vitals-history.resource';

interface Props {
  result: TrackedResult<VitalsSummary>;
  criticalCodes: Array<string>;
  staleHours: number;
  unitLabels: Record<string, string>;
  onRecord?: () => void;
  savedAtStamp?: Date;
  now?: Date;
  /** Vitals+ tiles (TASK-0024): defaults to the route's patient. */
  patientUuid?: string;
  /** Vitals history (parity #3): a tile tap opens that vital's readings; the link opens the list. */
  onOpenHistory?: (key?: HistoryKey) => void;
}

const TONE: Partial<Record<VitalKey, string>> = {
  pulse: 'var(--terracotta)',
  temperature: 'var(--ochre)',
  respiratoryRate: 'var(--sage)',
  oxygenSaturation: 'var(--moss)',
  weight: 'var(--stone)',
  height: 'var(--stone)',
  bmi: 'var(--olive)',
};

/**
 * Latest vitals as KPI tiles: Fraunces number + unit, the backend flag as icon + word, and a trend line
 * from earlier readings. Flags come from the backend interpretation only.
 */
export default function VitalsSection({ result, criticalCodes, staleHours, unitLabels, onRecord, savedAtStamp, now, patientUuid, onOpenHistory }: Props) {
  const { t } = useTranslation();
  const flagWord = useFlagWord();
  const { data, error, isLoading, retry } = result;
  const unit = (u?: string) => (u ? unitLabels[u] ?? u : undefined);
  const labels: Array<[VitalKey, string]> = [
    ['pulse', t('hr', 'HR')],
    ['temperature', t('temp', 'Temp')],
    ['respiratoryRate', t('rr', 'RR')],
    ['oxygenSaturation', t('spo2', 'SpO₂')],
    ['weight', t('weight', 'Weight')],
    ['height', t('height', 'Height')],
    ['bmi', t('bmi', 'BMI')],
  ];
  let content: React.ReactNode;
  let bare = false;
  let meta: string | undefined;
  if (error) {
    content = <SectionError message={t('vitalsFailed', "Vitals didn't load. Try again.")} onRetry={retry} />;
  } else if (isLoading || !data) {
    content = <SectionSkeleton label={t('loadingVitals', 'Loading vitals')} />;
  } else if (Object.keys(data.latest).length === 0) {
    content = (
      <EmptyLine
        action={
          onRecord ? (
            <Button variant="moss" onClick={onRecord}>
              {t('recordVitals', 'Record vitals')}
            </Button>
          ) : undefined
        }
      >
        {t('noVitals', 'No vitals recorded for this patient yet.')}
      </EmptyLine>
    );
  } else {
    bare = true;
    const { latest, history = {} } = data;
    const stale = data.lastRecorded && dayjs(now ?? new Date()).diff(dayjs(data.lastRecorded), 'hour') > staleHours;
    meta = stale
      ? t('vitalsLastRecorded', 'Last recorded {{when}}', { when: formatClinicalDateTime(data.lastRecorded, t, now) })
      : formatClinicalDateTime(data.lastRecorded, t, now);
    const tile = (key: string, label: string, value: string, u: string | undefined, level: FlagLevel, trend?: Array<number>, tone?: string) => {
      const alert = alertLevelForFlag(level);
      const spoken = [label, formatValueUnit(value, u), flagWord(level)].filter(Boolean).join(', ');
      return (
        <Tile
          key={key}
          label={label}
          value={value}
          unit={u}
          critical={alert === 'critical'}
          tone={alert === 'critical' ? 'var(--danger)' : alert === 'warning' ? 'var(--warning)' : tone}
          ariaLabel={onOpenHistory ? t('vitalTileHistory', '{{reading}}. Show history', { reading: spoken, interpolation: { escapeValue: false } }) : spoken}
          onClick={onOpenHistory ? () => onOpenHistory(key as HistoryKey) : undefined}
          aside={alert ? <AlertBadge level={alert}>{flagWord(level)}</AlertBadge> : undefined}
        >
          {trend && trend.length > 1 ? <Sparkline values={trend} /> : <span style={{ height: 28 }} />}
        </Tile>
      );
    };
    const sys = latest.systolicBloodPressure;
    const dia = latest.diastolicBloodPressure;
    const bpLevels = [flagLevel(sys?.interpretationCode, criticalCodes), flagLevel(dia?.interpretationCode, criticalCodes)];
    const worstBp: FlagLevel = bpLevels.find((l) => l.startsWith('critical')) ?? bpLevels.find((l) => l !== 'none' && l !== 'normal') ?? 'none';
    content = (
      <>
      <div className={kitStyles.grid2}>
        {sys || dia
          ? tile('bp', t('bp', 'BP'), `${sys?.value ?? '–'}/${dia?.value ?? '–'}`, unit(sys?.unit ?? dia?.unit), worstBp, history.systolicBloodPressure, 'var(--accent)')
          : null}
        {labels.map(([key, label]) => {
          const o = latest[key];
          return o ? tile(key, label, o.value, unit(o.unit), flagLevel(o.interpretationCode, criticalCodes), history[key], TONE[key]) : null;
        })}
      </div>
      {onOpenHistory ? (
        <Button variant="ghost" block onClick={() => onOpenHistory()}>
          {t('vitalsHistoryLink', 'All readings')}
        </Button>
      ) : null}
      </>
    );
  }
  return (
    <Section id="amrs-vitals" title={t('latestVitals', 'Latest vitals')} savedAtStamp={savedAtStamp} meta={meta} bare={bare}>
      {content}
      {/* TASK-0024: glucose, I/O balance, GCS / CIWA-Ar totals; nothing without a knowledgebase flowsheet */}
      {!error ? <FlowsheetTiles patientUuid={patientUuid} unitLabels={unitLabels} /> : null}
    </Section>
  );
}
