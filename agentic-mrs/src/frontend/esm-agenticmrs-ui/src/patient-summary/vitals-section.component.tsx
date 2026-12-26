/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import dayjs from 'dayjs';
import { useNone } from '../hooks/useNone';
import { useTranslation } from '../utils/i18n';
import { AlertBadge } from '../components/alert.component';
import { alertLevelForFlag, flagLevel, useFlagWord, type FlagLevel } from '../components/clinical-value.component';
import { EmptyNote, Section, SectionError, SectionNoAccess, SectionSkeleton } from '../components/section.component';
import { isPermissionDenied } from '../utils/errors';
import { Sparkline } from '../kit/charts.component';
import { Button, Tile, kitStyles } from '../kit/primitives.component';
import type { VitalKey, VitalsSummary } from '../resources/patient-summary.resource';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { formatClinicalDateTime, formatValueUnit } from '../utils/format';
import FlowsheetTiles from './flowsheet-tiles.component';
import { ageInWords, isStale } from './stale';
import styles from './summary-sections.scss';
import type { HistoryKey } from '../resources/vitals-history.resource';
import { VitalDate, olderAge, useBmiBand, vitalDates } from '../chart/vitals-latest.component';
import { usePatient } from '../utils/server-text';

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
  const none = useNone(); // BUG-0496
  const flagWord = useFlagWord();
  const { patient } = usePatient(patientUuid ?? '');
  const bmiBandOf = useBmiBand((patient as { birthDate?: string } | undefined)?.birthDate);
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
  // TASK-0036 #9: one section pattern; "Record" sits in the head when there is nothing current to rely on
  const record = onRecord ? (
    <Button variant="moss" size="sm" onClick={onRecord} aria-label={t('recordVitals', 'Record vitals')}>
      {t('record', 'Record')}
    </Button>
  ) : undefined;
  let action: React.ReactNode;
  if (error && isPermissionDenied(error)) {
    content = <SectionNoAccess />; // TASK-0057: refused for this role, not a load error
  } else if (error) {
    content = <SectionError message={t('vitalsFailed', "Vitals didn't load. Try again.")} onRetry={retry} />;
  } else if (isLoading || !data) {
    content = <SectionSkeleton label={t('loadingVitals', 'Loading vitals')} />;
  } else if (Object.keys(data.latest).length === 0) {
    content = <EmptyNote>{t('noVitals', 'No vitals recorded for this patient yet.')}</EmptyNote>;
    action = record;
  } else {
    bare = true;
    const { latest, history = {} } = data;
    // TASK-0036 #5: old vitals say how old, carry an "Old" badge, mute their trend lines and offer Record in the head
    const stale = isStale(data.lastRecorded, staleHours, now);
    // the head stays short at 360 px (title + age + Record); the full date and time are on the "Old" line below
    // TASK-0039 #2: values from different days: one date in the head would be wrong, so the head says "Mixed dates"
    // and every tile carries its own day
    const dates = vitalDates(data, now);
    meta = dates.mixed
      ? t('mixedDates', 'Mixed dates')
      : stale
        ? ageInWords(data.lastRecorded, t, now)
        : formatClinicalDateTime(data.lastRecorded, t, now);
    action = stale ? record : undefined;
    const tile = (key: string, label: string, value: string, u: string | undefined, flag: FlagLevel, trend?: Array<number>, tone?: string) => {
      // TASK-0039 #14: BMI shows its category word (adults), never the server's "Critical"
      const band = key === 'bmi' ? bmiBandOf(value) : undefined;
      const level: FlagLevel = key === 'bmi' ? 'none' : flag;
      const alert = alertLevelForFlag(level);
      const d = dates.mixed ? dates.byKey[key] : undefined;
      const ago = olderAge(d, staleHours, t, now);
      const spoken = [label, formatValueUnit(value, u), flagWord(level), band?.label ?? '', d ? (d.older ? t('olderOn', 'Older · {{date}}', { date: d.date }) : d.date) : '', ago ?? '']
        .filter(Boolean)
        .join(', ');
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
          aside={alert ? <AlertBadge level={alert}>{flagWord(level)}</AlertBadge> : band ? <AlertBadge level={band.level}>{band.label}</AlertBadge> : undefined}
        >
          {d ? <VitalDate date={d.date} older={d.older} ago={ago} /> : null}
          {trend && trend.length > 1 ? <Sparkline values={trend} /> : <span style={{ height: 28 }} />}
        </Tile>
      );
    };
    const sys = latest.systolicBloodPressure;
    const dia = latest.diastolicBloodPressure;
    const bpLevels = [flagLevel(sys?.interpretationCode, criticalCodes), flagLevel(dia?.interpretationCode, criticalCodes)];
    const worstBp: FlagLevel = bpLevels.find((l) => l.startsWith('critical')) ?? bpLevels.find((l) => l !== 'none' && l !== 'normal') ?? 'none';
    // BUG-0072: a core vital sign with no reading is said out loud, never left out. "Not recorded" only when the
    // per-vital read ($lastn) found none; after the 100-reading fallback it may exist further back, so it says that.
    const missing = (key: string, label: string) => {
      const word = data.partial ? t('notInRecentReadings', 'Not in recent readings') : none.say(t('notRecorded', 'Not recorded'));
      return (
        <Tile
          key={key}
          label={label}
          value="–"
          tone="var(--stone)"
          ariaLabel={onOpenHistory ? t('vitalTileHistory', '{{reading}}. Show history', { reading: `${label}, ${word}`, interpolation: { escapeValue: false } }) : `${label}, ${word}`}
          onClick={onOpenHistory ? () => onOpenHistory(key as HistoryKey) : undefined}
        >
          <span className={styles.vitalMissing} data-testid={`vital-missing-${key}`}>
            {word}
          </span>
        </Tile>
      );
    };
    const CORE: Array<VitalKey> = ['pulse', 'temperature', 'respiratoryRate', 'oxygenSaturation'];
    content = (
      <>
      {stale ? (
        <p className={styles.staleLine} data-testid="vitals-stale">
          <AlertBadge level="warning">{t('oldWord', 'Old')}</AlertBadge>
          <span>
            {t('vitalsOldLine', 'Recorded {{when}}. Not today’s values.', { when: formatClinicalDateTime(data.lastRecorded, t, now) })}
          </span>
        </p>
      ) : null}
      <div className={stale ? `${kitStyles.gridTiles} ${styles.staleTiles}` : kitStyles.gridTiles} data-testid="vitals-tiles">
        {sys || dia
          ? tile('bp', t('bp', 'BP'), `${sys?.value ?? '–'}/${dia?.value ?? '–'}`, unit(sys?.unit ?? dia?.unit), worstBp, history.systolicBloodPressure, 'var(--accent)')
          : missing('bp', t('bp', 'BP'))}
        {labels.map(([key, label]) => {
          const o = latest[key];
          if (!o) {
            return CORE.includes(key) ? missing(key, label) : null;
          }
          return tile(key, label, o.value, unit(o.unit), flagLevel(o.interpretationCode, criticalCodes), history[key], TONE[key]);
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
    <Section id="amrs-vitals" title={t('latestVitals', 'Latest vitals')} savedAtStamp={savedAtStamp} meta={meta} bare={bare} action={action}>
      {content}
      {/* TASK-0024: glucose, I/O balance, GCS / CIWA-Ar totals; nothing without a knowledgebase flowsheet */}
      {!error ? <FlowsheetTiles patientUuid={patientUuid} unitLabels={unitLabels} /> : null}
    </Section>
  );
}
