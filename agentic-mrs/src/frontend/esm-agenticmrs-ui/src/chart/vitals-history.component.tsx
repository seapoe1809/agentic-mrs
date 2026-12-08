/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { useTranslation } from '../utils/i18n';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useConfig } from '@openmrs/esm-framework';
import { usePatient } from '../utils/server-text';
import type { AgenticConfig, VitalsConceptConfig } from '../config-schema';
import { AlertBadge } from '../components/alert.component';
import { alertLevelForFlag, flagLevel, type FlagLevel, useFlagWord } from '../components/clinical-value.component';
import type { BannerPatient } from '../components/patient-banner-compact.component';
import { displayName } from '../components/patient-banner-compact.component';
import { EmptyLine, SectionError } from '../components/section.component';
import { ListCapNotice } from '../components/paging-notes.component';
import { Sparkline } from '../kit/charts.component';
import { ChipFilter, List, ListRow, Section, SkeletonList } from '../kit/collections.component';
import { Button, Card, kitStyles } from '../kit/primitives.component';
import AppShell from '../shell/app-shell.component';
import { useShowButton } from '../shell/buttons';
import PatientHeader from '../screens/patient-header.component';
import { type ActiveVisit, useActiveVisit } from '../resources/patient-summary.resource';
import type { PagedResult } from '../resources/paging';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { type ConceptRange, useVitalsRanges } from '../resources/vitals.resource';
import { HISTORY_KEYS, type HistoryKey, type Reading, type VitalsHistory, useVitalsHistory } from '../resources/vitals-history.resource';
import { formatClinicalDateTime, formatValueUnit } from '../utils/format';

export interface VitalsHistoryViewProps {
  patientUuid: string;
  patient?: BannerPatient;
  patientLoading?: boolean;
  activeVisit?: ActiveVisit | null;
  history: PagedResult<VitalsHistory>;
  /** Server reference ranges keyed by concept uuid (/conceptreferencerange, fed by the knowledgebase). */
  ranges: TrackedResult<Record<string, ConceptRange>>;
  concepts: VitalsConceptConfig;
  criticalCodes: Array<string>;
  unitLabels: Record<string, string>;
  /** Record vitals (empty state); absent = not allowed here. */
  onRecord?: () => void;
  now?: Date;
}

const has = (x: number | null | undefined): x is number => typeof x === 'number' && Number.isFinite(x);

/**
 * Vitals history (parity #3; desktop "Vitals & biometrics" table). One vital at a time (chips), newest reading first,
 * each with its time and the server's flag (icon + word, never colour alone). The normal range shown is the server's
 * for this patient. Read only: recording stays on the Vitals screen.
 */
export function VitalsHistoryView({
  patientUuid,
  patient,
  patientLoading,
  activeVisit,
  history,
  ranges,
  concepts,
  criticalCodes,
  unitLabels,
  onRecord,
  now,
}: VitalsHistoryViewProps) {
  const { t } = useTranslation();
  const flagWord = useFlagWord();
  const [params, setParams] = useSearchParams();
  const label: Record<HistoryKey, string> = {
    bp: t('bp', 'BP'),
    pulse: t('hr', 'HR'),
    temperature: t('temp', 'Temp'),
    respiratoryRate: t('rr', 'RR'),
    oxygenSaturation: t('spo2', 'SpO₂'),
    weight: t('weight', 'Weight'),
    height: t('height', 'Height'),
    bmi: t('bmi', 'BMI'),
  };
  const longLabel: Record<HistoryKey, string> = {
    bp: t('bloodPressure', 'Blood pressure'),
    pulse: t('heartRate', 'Heart rate'),
    temperature: t('temperature', 'Temperature'),
    respiratoryRate: t('respiratoryRate', 'Respiratory rate'),
    oxygenSaturation: t('oxygenSaturation', 'Oxygen saturation'),
    weight: t('weight', 'Weight'),
    height: t('height', 'Height'),
    bmi: t('bmi', 'BMI'),
  };
  const unit = (u?: string) => (u ? unitLabels[u] ?? u : undefined);
  const data = history.data;
  const keys = HISTORY_KEYS.filter((k) => (k === 'bp' ? concepts.systolicBloodPressure : concepts[k]));
  const asked = params.get('vital') as HistoryKey | null;
  const selected: HistoryKey =
    asked && keys.includes(asked) ? asked : (keys.find((k) => (data?.[k]?.length ?? 0) > 0) ?? keys[0] ?? 'bp');
  const rows: Array<Reading> = data?.[selected] ?? [];

  const worst = (codes: Array<string>): FlagLevel => {
    const levels = codes.map((c) => flagLevel(c, criticalCodes));
    return levels.find((l) => l.startsWith('critical')) ?? levels.find((l) => l !== 'none' && l !== 'normal') ?? 'none';
  };

  /** "Normal 60–100 bpm" from the server range; BP gives systolic and diastolic. */
  const rangeText = (): string | null => {
    if (ranges.error || !ranges.data) {
      return null;
    }
    const span = (concept: string | undefined): { text: string; unit?: string } | null => {
      const r = concept ? ranges.data![concept] : undefined;
      if (!r || (!has(r.lowNormal) && !has(r.hiNormal))) {
        return null;
      }
      const lo = has(r.lowNormal) ? String(r.lowNormal) : '';
      const hi = has(r.hiNormal) ? String(r.hiNormal) : '';
      return { text: lo && hi ? `${lo}–${hi}` : lo ? `≥ ${lo}` : `≤ ${hi}`, unit: unit(r.units) };
    };
    const one = (concept: string | undefined) => {
      const x = span(concept);
      return x ? formatValueUnit(x.text, x.unit) : null;
    };
    if (selected === 'bp') {
      const s = span(concepts.systolicBloodPressure);
      const d = span(concepts.diastolicBloodPressure);
      if (!s && !d) {
        return null;
      }
      // one unit at the end when both share it: "systolic 100–120, diastolic 60–80 mmHg"
      const shared = s && d && s.unit === d.unit;
      return t('normalRangeBp', 'Normal systolic {{s}}, diastolic {{d}}', {
        s: s ? (shared ? s.text : formatValueUnit(s.text, s.unit)) : '–',
        d: d ? formatValueUnit(d.text, d.unit) : '–',
        interpolation: { escapeValue: false },
      });
    }
    const one1 = one(concepts[selected as Exclude<HistoryKey, 'bp'>]);
    return one1 ? t('normalRange', 'Normal {{range}}', { range: one1, interpolation: { escapeValue: false } }) : null;
  };

  const choose = (k: HistoryKey) => {
    const next = new URLSearchParams(params);
    next.set('vital', k);
    setParams(next, { replace: true });
  };

  let body: React.ReactNode;
  if (history.error) {
    body = (
      <SectionError blocking message={t('vitalsHistoryFailed', "Vitals history didn't load. Try again.")} onRetry={history.retry} />
    );
  } else if (history.isLoading || !data) {
    body = <SkeletonList rows={5} label={t('loadingVitalsHistory', 'Loading vitals history')} />;
  } else if (!keys.some((k) => (data[k]?.length ?? 0) > 0)) {
    body = (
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
    const trend = rows
      .map((r) => r.num)
      .filter(has)
      .slice(0, 12)
      .reverse();
    const range = rangeText();
    body = (
      <>
        <ChipFilter
          label={t('chooseVital', 'Choose a vital')}
          value={selected}
          onChange={choose}
          options={keys.map((k) => ({ key: k, label: label[k], count: data[k]?.length ?? 0 }))}
        />
        <Section title={longLabel[selected]} meta={t('readingsCount', '{{count}} readings', { count: rows.length })}>
          {rows.length ? (
            <>
              <Card style={{ display: 'grid', gap: 6 }}>
                {trend.length > 1 ? <Sparkline values={trend} /> : null}
                <p className={kitStyles.small} style={{ margin: 0 }}>
                  {range ??
                    (ranges.error
                      ? t('rangeFailed', "Normal range didn't load.")
                      : ranges.data
                        ? t('noRangeOnServer', 'No normal range is set for this patient.')
                        : t('loadingRange', 'Loading normal range…'))}
                </p>
              </Card>
              <List label={longLabel[selected]}>
                {rows.map((r) => {
                  const level = worst(r.interpretations);
                  const alert = alertLevelForFlag(level);
                  const when = formatClinicalDateTime(r.effective, t, now);
                  const reading = formatValueUnit(r.value, unit(r.unit));
                  return (
                    <ListRow
                      key={r.id}
                      title={reading}
                      subtitle={when}
                      end={alert ? <AlertBadge level={alert}>{flagWord(level)}</AlertBadge> : undefined}
                      ariaLabel={[reading, flagWord(level), when].filter(Boolean).join(', ')}
                    />
                  );
                })}
              </List>
            </>
          ) : (
            <EmptyLine>
              {t('noReadingsFor', 'No {{vital}} readings recorded.', { vital: longLabel[selected].toLowerCase(), interpolation: { escapeValue: false } })}
            </EmptyLine>
          )}
        </Section>
        <ListCapNotice page={history.page} onRetry={history.retry} what={t('readingsWord', 'readings')} />
      </>
    );
  }

  return (
    <AppShell
      title={t('vitalsHistory', 'Vitals history')}
      crumb={patient ? displayName(patient) : ''}
      back={{ label: t('backToSummary', 'Back to summary'), to: `/patient/${encodeURIComponent(patientUuid)}/summary` }}
    >
      <PatientHeader patientUuid={patientUuid} patient={patient} isLoading={patientLoading} visit={activeVisit} />
      {body}
    </AppShell>
  );
}

export default function VitalsHistoryScreen({ patientUuid }: { patientUuid: string }) {
  const config = useConfig<AgenticConfig>();
  const navigate = useNavigate();
  const show = useShowButton();
  const { patient, isLoading } = usePatient(patientUuid);
  const activeVisit = useActiveVisit(patientUuid).data;
  const concepts = config.vitals;
  const vitalConcepts = Object.values(concepts).filter(Boolean);
  const p = patient as { deceasedBoolean?: boolean; deceasedDateTime?: string } | undefined;
  const deceased = Boolean(p?.deceasedBoolean || p?.deceasedDateTime);
  return (
    <VitalsHistoryView
      patientUuid={patientUuid}
      patient={patient as BannerPatient | undefined}
      patientLoading={isLoading}
      activeVisit={activeVisit}
      history={useVitalsHistory(patientUuid, concepts, config.paging?.listMaxPages)}
      ranges={useVitalsRanges(patientUuid, vitalConcepts)}
      concepts={concepts}
      criticalCodes={config.criticalInterpretationCodes}
      unitLabels={config.unitLabels ?? {}}
      onRecord={deceased || !show('vitals.record') ? undefined : () => navigate(`/patient/${encodeURIComponent(patientUuid)}/vitals`)}
    />
  );
}
