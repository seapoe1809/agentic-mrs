/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useState } from 'react';
import { useNone } from '../hooks/useNone';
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
import { GrowthCard } from './growth.component';
import { type ActiveVisit, useActiveVisit } from '../resources/patient-summary.resource';
import type { PagedResult } from '../resources/paging';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { type ConceptRange, useVitalsRanges } from '../resources/vitals.resource';
import { HISTORY_KEYS, type HistoryKey, type Reading, type VitalsHistory, type VitalsHistoryResult, useVitalsHistory } from '../resources/vitals-history.resource';
import { formatClinicalDateTime, formatValueUnit } from '../utils/format';

export interface VitalsHistoryViewProps {
  patientUuid: string;
  patient?: BannerPatient;
  patientLoading?: boolean;
  activeVisit?: ActiveVisit | null;
  /**
   * TASK-0049: older pages arrive after the first (loadingOlder); past the automatic pages, showOlder reads one more.
   * BUG-0082: refreshing = cached rows while the newest page is asked again; refresh = "Check again".
   */
  history: PagedResult<VitalsHistory> &
    Partial<Pick<VitalsHistoryResult, 'loadingOlder' | 'canShowOlder' | 'showOlder' | 'refreshing' | 'refresh'>>;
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
  const none = useNone(); // BUG-0496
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
  // TASK-0038 #14: chips wrap (no sideways scroll); vitals with no readings wait behind "Show all"
  const [showAll, setShowAll] = useState(false);
  const empty = keys.filter((k) => k !== selected && !(data?.[k]?.length ?? 0));
  const chipKeys = showAll ? keys : keys.filter((k) => !empty.includes(k));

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
      <SectionError blocking message={t('vitalsHistoryFailed', "Vitals history didn't load. Try again.")} onRetry={history.retry} error={history.error} />
    );
  } else if (history.isLoading || !data || (history.refreshing && !keys.some((k) => (data[k]?.length ?? 0) > 0))) {
    // BUG-0082: never say "No vitals recorded" from a stale (cached) empty list; wait for the server's answer
    body = <SkeletonList rows={5} label={t('loadingVitalsHistory', 'Loading vitals history')} />;
  } else if (!keys.some((k) => (data[k]?.length ?? 0) > 0)) {
    body = (
      <EmptyLine
        action={
          onRecord || history.refresh ? (
            <>
              {onRecord ? (
                <Button variant="moss" onClick={onRecord}>
                  {t('recordVitals', 'Record vitals')}
                </Button>
              ) : null}
              {history.refresh ? (
                <Button variant="secondary" onClick={history.refresh}>
                  {t('checkAgain', 'Check again')}
                </Button>
              ) : null}
            </>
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
        {history.refreshing ? (
          // BUG-0082: the rows below are from the last load; say that newer ones are being fetched
          <p className={kitStyles.small} role="status" style={{ margin: 0 }} data-testid="vitals-checking">
            {t('checkingNewReadings', 'Checking for new readings…')}
          </p>
        ) : null}
        <ChipFilter
          label={t('chooseVital', 'Choose a vital')}
          value={selected}
          onChange={choose}
          options={chipKeys.map((k) => ({ key: k, label: label[k], count: none.count(data[k]?.length ?? 0) }))}
          wrap
          after={
            empty.length ? (
              <Button variant="ghost" size="sm" onClick={() => setShowAll((x) => !x)} aria-expanded={showAll}>
                {showAll ? t('hideEmptyVitals', 'Hide empty') : t('showAllVitals', 'Show all ({{count}} more)', { count: empty.length })}
              </Button>
            ) : undefined
          }
        />
        <Section title={longLabel[selected]} meta={none.count(rows.length) === undefined ? undefined : t('readingsCount', '{{count}} readings', { defaultValue_one: '{{count}} reading', count: rows.length })}>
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
          ) : history.refreshing ? (
            <EmptyLine>
              {t('noReadingsForChecking', 'No {{vital}} readings yet. Checking for new readings…', {
                vital: longLabel[selected].toLowerCase(),
                interpolation: { escapeValue: false },
              })}
            </EmptyLine>
          ) : history.loadingOlder ? (
            // TASK-0049: never "none recorded" while older readings are still to be read
            <EmptyLine>
              {t('noReadingsForYet', 'No {{vital}} readings found yet. Older readings are loading.', {
                vital: longLabel[selected].toLowerCase(),
                interpolation: { escapeValue: false },
              })}
            </EmptyLine>
          ) : history.canShowOlder ? (
            <EmptyLine>
              {t('noReadingsForShowOlder', 'No {{vital}} readings in the newest ones. Tap Show older readings to look further back.', {
                vital: longLabel[selected].toLowerCase(),
                interpolation: { escapeValue: false },
              })}
            </EmptyLine>
          ) : (
            <EmptyLine>
              {t('noReadingsFor', 'No {{vital}} readings recorded.', { vital: longLabel[selected].toLowerCase(), interpolation: { escapeValue: false } })}
            </EmptyLine>
          )}
        </Section>
        {history.loadingOlder ? (
          <p className={kitStyles.small} role="status" data-testid="vitals-loading-older">
            {t('loadingOlderReadings', 'Loading older readings…')}
          </p>
        ) : history.canShowOlder && history.showOlder ? (
          <Button variant="secondary" onClick={history.showOlder} data-testid="vitals-show-older">
            {t('showOlderReadings', 'Show older readings')}
          </Button>
        ) : (
          <ListCapNotice page={history.page} onRetry={history.retry} what={t('readingsWord', 'readings')} />
        )}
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
      {/* TASK-0038 #5: children only (WHO centiles + z-score charts); adults: nothing */}
      <GrowthCard
        patientUuid={patientUuid}
        patient={patient}
        history={data ? { weight: data.weight, height: data.height, bmi: data.bmi } : undefined}
        unitLabels={unitLabels}
        now={now}
      />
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
