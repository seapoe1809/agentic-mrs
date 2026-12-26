/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useNone } from '../hooks/useNone';
import { LeaveButton } from '../components/leave-button.component';
import { useSaveSpot } from '../hooks/useSaveSpot';
import { NotConfirmed } from '../components/not-confirmed.component';
import { isNotConfirmed } from '../utils/settle';
import { useCardUuid } from '../assistant/card-uuid';
import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from '../utils/i18n';
import { useNavigate } from 'react-router-dom';
import { useConfig } from '@openmrs/esm-framework';
import { usePatient, useSession } from '../utils/server-text';
import type { AgenticConfig, VitalsConceptConfig } from '../config-schema';
import { Alert, AlertBadge } from '../components/alert.component';
import { AllergyChip } from '../components/allergy-state.component';
import BottomActionBar from '../components/bottom-action-bar.component';
import type { BannerPatient } from '../components/patient-banner-compact.component';
import { SectionError } from '../components/section.component';
import { Button, Card, kitStyles } from '../kit/primitives.component';
import { Field, Section, Segmented, Skeleton } from '../kit/collections.component';
import { Sheet, showToast } from '../kit/overlays.component';
import { useOnline } from '../hooks/useOnline';
import { exitForm, exitFormTo, useLeaveGuard } from '../hooks/useLeaveGuard';
import AppShell from '../shell/app-shell.component';
import {
  type ActiveVisit,
  type AllergyItem,
  type VitalKey,
  type VitalsSummary,
  useActiveVisit,
  useAllergies,
  useLatestVitals,
} from '../resources/patient-summary.resource';
import {
  type ConceptRange,
  type RangeCheck,
  buildVitalsPayload,
  checkRange,
  draftToForm,
  saveVitals,
  useVitalsRanges,
} from '../resources/vitals.resource';
import {
  type FlowsheetConfig,
  type FlowsheetField,
  type FlowsheetGroup,
  type FlowsheetValues,
  type IoTotals,
  CLASSIC_FLOWSHEET,
  NOT_TESTABLE,
  OFF_SCALE,
  ageYears,
  applyPreset,
  fieldsForAge,
  bmiBand,
  buildFlowsheetObs,
  checkEntry,
  computeBmi,
  ioTotals,
  normalizeFlowsheet,
  scoreComponents,
  scoreResult,
  unitOptionFor,
  useIoHistory,
} from '../resources/flowsheet.resource';
import { ALLERGIES_STAY, useRevalidatePatient } from '../resources/revalidate';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { useAssistantDraft } from '../assistant/use-assistant-draft';
import { httpStatus } from '../utils/errors';
import { isSaveConflict, saveOnce } from '../utils/client-uuid';
import { useClientUuid, useSaveOutcomeCopy } from '../hooks/useClientUuid';
import { ownedBy, verifyEncounter } from '../resources/verify.resource';
import { formatClinicalDateTime } from '../utils/format';
import { displayName } from '../components/patient-banner-compact.component';
import PatientHeader from './patient-header.component';
import { NoActiveVisit, type VisitStartProps, useVisitStart } from '../components/visit-sheets.component';
import styles from './screens.scss';
import vs from './vitals.scss';
import { useShowButton } from '../shell/buttons';
import AfterVitals, { type SavedCritical } from '../queue/after-vitals.component';
import { usePatientQueueEntries } from '../resources/queue.resource';
import type { QueueEntryRow } from '../resources/today.resource';
import { LatestVitals } from '../chart/vitals-latest.component';
import { useBmiForAge } from '../chart/growth.component';
import { NewMetricSheet } from '../chart/custom-metric-sheet.component';
import {
  type CustomMetric,
  type NewMetric,
  type SectionLatest,
  createCustomMetric,
  customGroup,
  useCustomMetrics,
  useSectionLatest,
} from '../resources/vitals-sections.resource';
import secStyles from '../chart/vitals-sections.scss';

type FormKey = Exclude<VitalKey, 'bmi'>;
const VITAL_ORDER: Array<FormKey> = [
  'systolicBloodPressure',
  'diastolicBloodPressure',
  'pulse',
  'temperature',
  'respiratoryRate',
  'oxygenSaturation',
  'weight',
  'height',
];

export function parseNumber(raw: string): number | undefined | 'nan' {
  const s = raw.trim().replace(',', '.');
  if (!s) {
    return undefined;
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : 'nan';
}

export function unitLabel(unit: string | undefined, labels: Record<string, string>): string {
  return unit ? (labels[unit] ?? unit) : '';
}

/**
 * BUG-0008 (all interpolations with units, config labels or allergen names): React already escapes text; the O3
 * shell's i18next escaping would show "/" as "&#x2F;" (mmol/L, /min, Trimethoprim/sulfamethoxazole).
 */
const noEscape = { interpolation: { escapeValue: false } };

/** Whole numbers with digit grouping; sign shown for a balance. */
const fmtVolume = (n: number, signed = false) => `${signed && n > 0 ? '+' : ''}${n.toLocaleString()}`;

export interface VitalsViewProps {
  patientUuid: string;
  patient?: BannerPatient;
  patientLoading?: boolean;
  visit: TrackedResult<ActiveVisit | null>;
  allergies: TrackedResult<Array<AllergyItem>>;
  latest: TrackedResult<VitalsSummary>;
  ranges: TrackedResult<Record<string, ConceptRange>>;
  concepts: VitalsConceptConfig;
  unitLabels: Record<string, string>;
  chartBasePath: string;
  online: boolean;
  /** Vital keys -> numbers; flowsheet field ids -> number or answer concept; `<id>:unit` -> chosen unit. */
  onSave: (values: FlowsheetValues) => Promise<void>;
  /** TASK-0041 #6: told which values were confirmed critical, just before onSave (saved screen: Urgent suggestion). */
  onCriticalSaved?: (critical: Array<SavedCritical>) => void;
  /** Values proposed by the assistant (review tier, ADR 0006): prefilled, marked as a draft, same checks, human Save. */
  draft?: Partial<Record<string, number>>;
  /** Start a visit from the phone (W-08). */
  visitStart?: VisitStartProps;
  /** Vitals+ field set from the knowledgebase (TASK-0024). Absent = the classic vitals fields. */
  flowsheet?: FlowsheetConfig;
  /** Session location, for the optional per-location preset. */
  locationUuid?: string;
  /** Earlier fluid volumes inside the balance window. */
  ioHistory?: TrackedResult<IoTotals>;
  /** TASK-0030: newest entry per section (shown under each section head). */
  sectionLatest?: TrackedResult<Record<string, SectionLatest>>;
  /** TASK-0030: backend interpretation codes that count as critical (latest card flags). */
  criticalCodes?: Array<string>;
  /** TASK-0030: "All readings" on the latest card. */
  onOpenHistory?: () => void;
  /** TASK-0030 custom metrics: absent = not set up (no Custom section). */
  custom?: {
    metrics: TrackedResult<Array<CustomMetric>>;
    /** Admin "New metric"; absent = not allowed. */
    onCreate?: (m: NewMetric) => Promise<void>;
  };
}

/** Assistant/gateway vital keys -> form keys (shared with the assistant's one-tap card). */
export { draftToForm };

/** One tap = choose, tap again = clear. Radio semantics; the chosen button also shows a check mark. */
function Picker({
  field,
  label,
  value,
  onChange,
  disabled,
  inline,
  draft,
}: {
  field: FlowsheetField;
  label: string;
  value: number | string | undefined;
  onChange: (v: number | string | undefined) => void;
  disabled?: boolean;
  inline?: boolean;
  draft?: string;
}) {
  const { t } = useTranslation();
  const id = useId();
  const promptId = useId();
  const chosen = field.options?.find((o) => o.value === value);
  const isScore = field.type === 'score';
  const nt = value === NOT_TESTABLE;
  const anchors = isScore && !inline ? (field.options ?? []).filter((o) => o.label) : [];
  return (
    <div className={inline ? vs.inline : vs.pick} role="group" aria-labelledby={id}>
      <div className={vs.pickLabel}>
        <span id={id}>{label}</span>
        {!inline && (chosen || nt) ? (
          <span className={vs.pickChosen} aria-hidden="true">
            {nt ? t('notTestableLong', 'Not testable (NT)') : isScore ? `${chosen!.value}${chosen!.label ? ` · ${chosen!.label}` : ''}` : chosen!.label}
          </span>
        ) : null}
      </div>
      {field.prompt ? (
        <span id={promptId} className={kitStyles.small}>
          {field.prompt}
        </span>
      ) : null}
      <div className={vs.pickRow} role="radiogroup" aria-labelledby={id} aria-describedby={field.prompt ? promptId : undefined}>
        {field.options!.map((o) => (
          <button
            key={String(o.value)}
            type="button"
            role="radio"
            aria-checked={o.value === value}
            aria-label={isScore ? `${o.value}${o.label ? `, ${o.label}` : ''}` : o.label}
            className={isScore ? vs.pickBtn : `${vs.pickBtn} ${vs.pickWord}`}
            disabled={disabled}
            onClick={() => onChange(o.value === value ? undefined : o.value)}
          >
            {isScore ? o.value : o.label}
          </button>
        ))}
        {field.notTestable ? (
          <button
            type="button"
            role="radio"
            aria-checked={nt}
            aria-label={t('notTestableLong', 'Not testable (NT)')}
            className={`${vs.pickBtn} ${vs.pickWord}`}
            disabled={disabled}
            onClick={() => onChange(nt ? undefined : NOT_TESTABLE)}
          >
            {t('notTestableShort', 'NT')}
          </button>
        ) : null}
      </div>
      {anchors.length ? (
        // BUG-0014: the official anchor text is visible before a choice (the rater scores without tapping around).
        // aria-hidden: each radio already carries "value, anchor" as its name, so a screen reader hears it once.
        <ul className={vs.anchors} aria-hidden="true" data-testid="score-anchors">
          {anchors.map((o) => (
            <li key={String(o.value)} className={o.value === value ? vs.anchorOn : undefined}>
              <span className={vs.anchorNum}>{o.value}</span>
              <span>{o.label}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {draft ? <span className={kitStyles.small}>{draft}</span> : null}
    </div>
  );
}

function useVitalLabels(): Record<FormKey, string> {
  const { t } = useTranslation();
  return {
    systolicBloodPressure: t('systolic', 'Systolic'),
    diastolicBloodPressure: t('diastolic', 'Diastolic'),
    pulse: t('pulse', 'Pulse'),
    temperature: t('temperature', 'Temperature'),
    respiratoryRate: t('respiratoryRate', 'Respiratory rate'),
    oxygenSaturation: t('spo2', 'SpO₂'),
    weight: t('weight', 'Weight'),
    height: t('height', 'Height'),
  };
}

/**
 * Vitals capture (TASK-0011 screen 5, vitals-capture.md) + Vitals+ (TASK-0024): configured groups (vital signs,
 * biometrics, glucose, intake & output, mental status, CIWA-Ar), only enabled fields, in the configured order.
 * Inline High/Low and critical checks from the backend reference ranges for vitals; configured min/max for the rest;
 * score totals and the I/O balance are plain sums. Save (a human tap) creates one Vitals encounter.
 */
export function VitalsView(props: VitalsViewProps) {
  const {
    patientUuid,
    patient,
    patientLoading,
    visit,
    allergies,
    latest,
    ranges,
    concepts,
    unitLabels,
    online,
    onSave,
    draft,
    visitStart,
    ioHistory,
    sectionLatest,
    custom,
  } = props;
  const showButton = useShowButton();
  const { t } = useTranslation();
  const none = useNone(); // BUG-0496
  const outcomeCopy = useSaveOutcomeCopy();
  const navigate = useNavigate();
  const flowsheet = props.flowsheet ?? CLASSIC_FLOWSHEET;
  const customLabel = t('customMetrics', 'Custom');
  const customData = custom?.metrics.data;
  const birthDate = props.patient?.birthDate;
  const { groups } = useMemo(() => {
    const preset = applyPreset(flowsheet, props.locationUuid);
    // TASK-0038 #5: age-limited fields (head circumference: under 2 years) only for patients in range
    const aged = fieldsForAge(preset.groups, birthDate);
    // TASK-0030: admin-defined metrics are one more section (not limited by location presets)
    return custom ? { groups: [...aged, customGroup(customData ?? [], customLabel)] } : { ...preset, groups: aged };
  }, [flowsheet, props.locationUuid, custom, customData, customLabel, birthDate]);
  const fields = useMemo(() => groups.flatMap((g) => g.fields), [groups]);
  const shownVitals = useMemo(() => fields.filter((f) => f.type === 'vital').map((f) => f.vitalsKey!), [fields]);
  const numberFields = useMemo(() => fields.filter((f) => f.type === 'number'), [fields]);

  const [raw, setRaw] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      Object.entries(draft ?? {})
        .filter(
          ([k, v]) => v !== undefined && (shownVitals.includes(k as FormKey) || numberFields.some((f) => f.id === k)),
        )
        .map(([k, v]) => [k, String(v)]),
    ),
  );
  const [picks, setPicks] = useState<Record<string, number | string>>({});
  /** TASK-0027: glucometer LO / HI per number field with offScale. */
  const [offScale, setOffScale] = useState<Record<string, 'LO' | 'HI' | undefined>>({});
  const [units, setUnits] = useState<Record<string, string>>({});
  const [open, setOpen] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(groups.map((g) => [g.id, !g.collapsed || g.fields.some((f) => draft?.[f.id] !== undefined)])),
  );
  const isDraftValue = (k: string) => draft?.[k] !== undefined && raw[k] === String(draft[k]);
  const [confirmed, setConfirmed] = useState<Partial<Record<string, boolean>>>({});
  const [touched, setTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<'failed' | 'unknown' | 'forbidden' | 'conflict' | null>(null);
  const [discard, setDiscard] = useState(false);
  const [checkSheet, setCheckSheet] = useState(false);

  const vitalLabels = useVitalLabels();
  const labelOf = (f: FlowsheetField) => (f.type === 'vital' ? vitalLabels[f.vitalsKey!] : (f.label ?? f.id));

  const rangeFor = (k: FormKey) => ranges.data?.[concepts[k]];
  const vitalUnit = (k: FormKey) => unitLabel(rangeFor(k)?.units ?? latest.data?.latest[k]?.unit, unitLabels);
  const unitOf = (f: FlowsheetField) =>
    f.type === 'vital' ? vitalUnit(f.vitalsKey!) : unitLabel(unitOptionFor(f, units[f.id])?.unit, unitLabels);

  // ---- checks ----
  const checks = useMemo(() => {
    const out: Partial<Record<FormKey, { value?: number; check: RangeCheck | 'nan' }>> = {};
    for (const k of shownVitals) {
      const v = parseNumber(raw[k] ?? '');
      if (v === undefined) {
        continue;
      }
      if (v === 'nan') {
        out[k] = { check: 'nan' };
        continue;
      }
      // TASK-0027 (research §5): the knowledgebase entry limits apply on top of the server's absolute range
      const lim = fields.find((f) => f.vitalsKey === k);
      const check: RangeCheck =
        lim?.max !== undefined && v > lim.max ? 'above-absolute' : lim?.min !== undefined && v < lim.min ? 'below-absolute' : checkRange(v, ranges.data?.[concepts[k]]);
      out[k] = { value: v, check };
    }
    return out;
  }, [raw, ranges.data, concepts, shownVitals, fields]);
  const sysV = checks.systolicBloodPressure?.value;
  const diaV = checks.diastolicBloodPressure?.value;
  // a BP reading is systolic over diastolic: systolic at or below diastolic is an entry error (research §7a)
  const bpOrderWrong = sysV !== undefined && diaV !== undefined && sysV <= diaV;

  const numberChecks = useMemo(() => {
    const out: Record<string, { value?: number; issue?: string }> = {};
    for (const f of numberFields) {
      if (offScale[f.id]) {
        continue;
      }
      const v = parseNumber(raw[f.id] ?? '');
      if (v === undefined) {
        continue;
      }
      out[f.id] = v === 'nan' ? { issue: 'nan' } : { value: v, issue: checkEntry(v, unitOptionFor(f, units[f.id])!) };
    }
    return out;
  }, [raw, units, numberFields, offScale]);

  const values: FlowsheetValues = useMemo(() => {
    const v: FlowsheetValues = {};
    for (const [k, c] of Object.entries(checks)) {
      if (c?.value !== undefined) {
        v[k] = c.value;
      }
    }
    for (const [k, c] of Object.entries(numberChecks)) {
      if (c.value !== undefined && !c.issue) {
        v[k] = c.value;
        const f = numberFields.find((x) => x.id === k)!;
        if ((f.unitOptions?.length ?? 0) > 1) {
          v[`${k}:unit`] = unitOptionFor(f, units[k])!.unit;
        }
      }
    }
    for (const [k, o] of Object.entries(offScale)) {
      if (o) {
        v[k] = o;
        const f = numberFields.find((x) => x.id === k);
        if (f && (f.unitOptions?.length ?? 0) > 1) {
          v[`${k}:unit`] = unitOptionFor(f, units[k])!.unit;
        }
      }
    }
    return { ...v, ...picks };
  }, [checks, numberChecks, picks, units, numberFields, offScale]);

  const enteredVitals = Object.keys(checks) as Array<FormKey>;
  const offScaleIds = Object.keys(offScale).filter((k) => offScale[k]);
  const entered = enteredVitals.length + Object.keys(numberChecks).length + Object.keys(picks).length + offScaleIds.length;
  // BUG-0068: the phone's back gesture / browser Back asks too
  const leaveGuard = useLeaveGuard(entered > 0 && !saving, { onBack: () => setDiscard(true) });
  const blocking =
    enteredVitals.filter((k) => ['nan', 'above-absolute', 'below-absolute', 'not-whole'].includes(checks[k]!.check))
      .length +
    Object.values(numberChecks).filter((c) => c.issue).length +
    (bpOrderWrong ? 1 : 0);
  /** TASK-0027: I/O above the configured single-entry volume needs "Are you sure?" (research §5). */
  const largeVolume = numberFields.filter(
    (f) => f.confirmAbove !== undefined && numberChecks[f.id]?.value !== undefined && !numberChecks[f.id]?.issue && numberChecks[f.id]!.value! > f.confirmAbove,
  );
  const unconfirmed = [
    ...enteredVitals.filter((k) => checks[k]!.check.startsWith('critical') && !confirmed[k]),
    ...offScaleIds.filter((k) => !confirmed[k]),
    ...largeVolume.map((f) => f.id).filter((k) => !confirmed[k]),
  ];
  const hasVisit = Boolean(visit.data);
  const ready = Boolean(ranges.data) && !ranges.error;

  const vitalError = (k: FormKey): string | undefined => {
    const c = checks[k];
    if (!c) {
      return undefined;
    }
    const shown = `${raw[k]?.trim()} ${vitalUnit(k)}`.trim();
    switch (c.check) {
      case 'nan':
        return t('enterNumber', 'Enter a number.');
      case 'not-whole':
        return t('enterWhole', 'Enter a whole number.');
      case 'above-absolute':
      case 'below-absolute':
        return t('cantBeRight', "{{value}} can't be right. Check the reading and enter it again.", {
          value: shown,
          ...noEscape,
        });
      default:
        return k === 'diastolicBloodPressure' && bpOrderWrong
          ? t('bpOrder', 'Systolic must be higher than diastolic. Check the order.')
          : undefined;
    }
  };

  const numberError = (f: FlowsheetField): string | undefined => {
    const c = numberChecks[f.id];
    const opt = unitOptionFor(f, units[f.id])!;
    const unit = unitLabel(opt.unit, unitLabels);
    switch (c?.issue) {
      case 'nan':
        return t('enterNumber', 'Enter a number.');
      case 'not-whole':
        return t('enterWhole', 'Enter a whole number.');
      case 'too-many-decimals':
        return t('tooManyDecimals', 'Use at most {{n}} decimal places.', { n: opt.decimals });
      case 'out-of-range':
        return t('outOfRangeFix', "{{value}} can't be right. Enter a value from {{min}} to {{max}} {{unit}}.", {
          value: `${raw[f.id]?.trim()} ${unit}`.trim(),
          min: opt.min,
          max: opt.max,
          unit,
          interpolation: { escapeValue: false }, // BUG-0008: React escapes text; i18next escaping shows "mmol&#x2F;L"
        });
      default:
        return undefined;
    }
  };

  const flag = (k: FormKey, withLabel = false): React.ReactNode => {
    const c = checks[k];
    if (!c) {
      return null;
    }
    const shown = `${raw[k]?.trim()} ${vitalUnit(k)}`.trim();
    if (c.check === 'high' || c.check === 'low') {
      return (
        <span aria-live="polite">
          <AlertBadge level="warning">{c.check === 'high' ? t('high', 'High') : t('low', 'Low')}</AlertBadge>
        </span>
      );
    }
    if (c.check === 'critical-high' || c.check === 'critical-low') {
      // TASK-0039 #3: a badge with words per field (no per-value checkbox); one "Values checked" sheet on Save
      const word = c.check === 'critical-high' ? t('criticalHigh', 'Critical high') : t('criticalLow', 'Critical low');
      return (
        <span aria-live="polite" className={styles.critFlag} data-testid={`crit-${k}`}>
          <AlertBadge level="critical">{withLabel ? `${vitalLabels[k]}: ${word}` : word}</AlertBadge>
          <span className={styles.critFlagValue}>{shown}</span>
        </span>
      );
    }
    return null;
  };

  const lastLine = (k: FormKey) => {
    const o = latest.data?.latest[k];
    return o
      ? t('lastValue', 'Last {{value}} · {{when}}', {
          value: o.value,
          when: formatClinicalDateTime(o.effective, t),
          ...noEscape,
        })
      : undefined;
  };

  const setText = (id: string, text: string) => {
    setRaw((x) => ({ ...x, [id]: text }));
    setConfirmed((x) => ({ ...x, [id]: false }));
    if (text.trim()) {
      setOffScale((x) => ({ ...x, [id]: undefined }));
    }
  };
  const disabled = !ready || saving;
  const fromAssistant = t('fromAssistant', 'From Assistant');

  const vitalInput = (k: FormKey, autoFocus = false, showLast = true, inPair = false) => (
    <Field
      key={k}
      label={vitalLabels[k]}
      labelAside={showLast ? lastLine(k) : undefined}
      unit={vitalUnit(k)}
      inputMode="decimal"
      enterKeyHint="next"
      autoComplete="off"
      aria-label={`${vitalLabels[k]}${vitalUnit(k) ? `, ${vitalUnit(k)}` : ''}`}
      value={raw[k] ?? ''}
      onChange={(e) => setText(k, e.target.value)}
      disabled={disabled}
      error={touched || checks[k]?.check !== 'nan' ? vitalError(k) : undefined}
      hint={isDraftValue(k) ? fromAssistant : undefined}
      below={inPair ? undefined : flag(k)}
      autoFocus={autoFocus}
      data-vital={k}
    />
  );

  // TASK-0030 custom metrics: the concept's own normal range (server data) as a hint, and High / Low while typing
  const normalHint = (f: FlowsheetField): string | undefined => {
    const lo = f.normal?.low;
    const hi = f.normal?.high;
    if (lo === undefined && hi === undefined) {
      return undefined;
    }
    const range = lo !== undefined && hi !== undefined ? `${lo}–${hi}` : lo !== undefined ? `≥ ${lo}` : `≤ ${hi}`;
    return t('normalRange', 'Normal {{range}}', { range: `${range} ${unitOf(f)}`.trim(), ...noEscape });
  };
  const normalFlag = (f: FlowsheetField): React.ReactNode => {
    const v = numberChecks[f.id]?.value;
    if (!f.normal || v === undefined || numberChecks[f.id]?.issue) {
      return null;
    }
    const high = f.normal.high !== undefined && v > f.normal.high;
    const low = f.normal.low !== undefined && v < f.normal.low;
    return high || low ? (
      <span aria-live="polite">
        <AlertBadge level="warning">{high ? t('high', 'High') : t('low', 'Low')}</AlertBadge>
      </span>
    ) : null;
  };

  const numberInput = (f: FlowsheetField) => {
    const opt = unitOptionFor(f, units[f.id])!;
    const unit = unitOf(f);
    const label = labelOf(f);
    const current = parseNumber(raw[f.id] ?? '');
    const step = f.step;
    const bump = (dir: 1 | -1) => {
      const base = typeof current === 'number' ? current : 0;
      const next = Math.min(opt.max, Math.max(opt.min, base + dir * step!));
      setText(f.id, String(next));
    };
    const input = (
      <Field
        label={label}
        unit={unit}
        inputMode={opt.decimals ? 'decimal' : 'numeric'}
        enterKeyHint="next"
        autoComplete="off"
        aria-label={`${label}${unit ? `, ${unit}` : ''}`}
        value={raw[f.id] ?? ''}
        onChange={(e) => setText(f.id, e.target.value)}
        disabled={disabled}
        error={touched || numberChecks[f.id]?.issue !== 'nan' ? numberError(f) : undefined}
        hint={isDraftValue(f.id) ? fromAssistant : normalHint(f)}
        below={normalFlag(f)}
        data-field={f.id}
      />
    );
    return (
      <div key={f.id} style={{ display: 'grid', gap: 12 }}>
        {step ? (
          <div className={vs.stepRow}>
            {input}
            <div className={vs.steppers}>
              <button
                type="button"
                className={vs.stepBtn}
                aria-label={t('stepDown', 'Less {{label}}, minus {{step}}', { label, step, ...noEscape })}
                disabled={disabled || typeof current !== 'number' || current <= opt.min}
                onClick={() => bump(-1)}
              >
                −
              </button>
              <button
                type="button"
                className={vs.stepBtn}
                aria-label={t('stepUp', 'More {{label}}, plus {{step}}', { label, step, ...noEscape })}
                disabled={disabled || (typeof current === 'number' && current >= opt.max)}
                onClick={() => bump(1)}
              >
                +
              </button>
            </div>
          </div>
        ) : (
          input
        )}
        {f.offScale ? (
          <div className={vs.offScaleRow} role="group" aria-label={t('meterOffScale', 'Meter shows LO or HI')}>
            {(['LO', 'HI'] as const).map((k) => (
              <button
                key={k}
                type="button"
                aria-pressed={offScale[f.id] === k}
                aria-label={
                  k === 'LO'
                    ? t('meterLo', '{{lo}}: below the meter range', { lo: f.offScale!.low, ...noEscape })
                    : t('meterHi', '{{hi}}: above the meter range', { hi: f.offScale!.high, ...noEscape })
                }
                className={`${vs.pickBtn} ${vs.pickWord}`}
                disabled={disabled}
                onClick={() => {
                  const on = offScale[f.id] === k ? undefined : k;
                  setOffScale((x) => ({ ...x, [f.id]: on }));
                  setRaw((x) => ({ ...x, [f.id]: '' }));
                  setConfirmed((x) => ({ ...x, [f.id]: false }));
                }}
              >
                {k === 'LO' ? f.offScale!.low : f.offScale!.high}
              </button>
            ))}
          </div>
        ) : null}
        {f.offScale && offScale[f.id] ? (
          <Alert
            level="critical"
            role="status"
            word={t('alertCritical', 'Critical')}
            title={t('offScaleNote', '{{label}}: {{reading}}, {{meaning}}.', {
              label,
              reading: offScale[f.id] === OFF_SCALE.low ? f.offScale.low : f.offScale.high,
              meaning:
                offScale[f.id] === OFF_SCALE.low
                  ? t('belowMeterRange', 'below the meter range (under {{n}} {{unit}})', { n: opt.min, unit, ...noEscape })
                  : t('aboveMeterRange', 'above the meter range (over {{n}} {{unit}})', { n: opt.max, unit, ...noEscape }),
              ...noEscape,
            })}
          />
        ) : null}
        {f.offScale?.help ? <span className={kitStyles.small}>{f.offScale.help}</span> : null}
        {largeVolume.includes(f) ? (
          <Alert
            level="warning"
            role="status"
            word={t('outOfUsualRange', 'Out of usual range')}
            title={t('largeVolumeNote', '{{value}} in one entry is more than {{limit}}.', {
              value: `${fmtVolume(numberChecks[f.id]!.value!)} ${unit}`.trim(),
              limit: `${fmtVolume(f.confirmAbove!)} ${unit}`.trim(),
              ...noEscape,
            })}
          />
        ) : null}
        {(f.unitOptions?.length ?? 0) > 1 ? (
          <div className={vs.unitSwitch}>
            <Segmented
              label={t('unitFor', 'Unit for {{label}}', { label, ...noEscape })}
              options={f.unitOptions!.map((o) => ({ key: o.unit, label: unitLabel(o.unit, unitLabels) }))}
              value={opt.unit}
              onChange={(u) => setUnits((x) => ({ ...x, [f.id]: u }))}
            />
          </div>
        ) : null}
      </div>
    );
  };

  const picker = (f: FlowsheetField, inline = false) => (
    <Picker
      key={f.id}
      field={f}
      label={labelOf(f)}
      value={picks[f.id]}
      disabled={disabled}
      inline={inline}
      onChange={(v) =>
        setPicks((x) => {
          const next = { ...x };
          if (v === undefined) {
            delete next[f.id];
          } else {
            next[f.id] = v;
          }
          return next;
        })
      }
    />
  );

  // ---- group bodies ----
  const vitalFields = (g: FlowsheetGroup, first: boolean) => {
    const keys = g.fields.filter((f) => f.type === 'vital').map((f) => f.vitalsKey!);
    const out: Array<React.ReactNode> = [];
    let focused = !first;
    for (const k of keys) {
      if (k === 'diastolicBloodPressure' && keys.includes('systolicBloodPressure')) {
        continue;
      }
      if (k === 'systolicBloodPressure' && keys.includes('diastolicBloodPressure')) {
        out.push(
          <fieldset key="bp" className={styles.bpRow} style={{ border: 0, padding: 0, margin: 0 }}>
            <legend className={kitStyles.srOnly}>{t('bloodPressure', 'Blood pressure')}</legend>
            {vitalInput('systolicBloodPressure', !focused, false, true)}
            {vitalInput('diastolicBloodPressure', false, false, true)}
          </fieldset>,
        );
        // TASK-0039 #3: flags under the pair span the full row (at 200 % text they collapsed to word columns)
        const bpFlags = [flag('systolicBloodPressure', true), flag('diastolicBloodPressure', true)].filter(Boolean);
        if (bpFlags.length) {
          out.push(
            <div key="bp-flags" className={styles.critFlags}>
              {bpFlags}
            </div>,
          );
        }
        focused = true;
        if (latest.data?.latest.systolicBloodPressure) {
          out.push(
            <p key="bp-last" className={kitStyles.small} style={{ marginTop: -8 }}>
              {t('lastBp', 'Last BP {{sys}}/{{dia}} · {{when}}', {
                sys: latest.data.latest.systolicBloodPressure.value,
                dia: latest.data.latest.diastolicBloodPressure?.value ?? '–',
                when: formatClinicalDateTime(latest.data.latest.systolicBloodPressure.effective, t),
              })}
            </p>,
          );
        }
        continue;
      }
      out.push(vitalInput(k, !focused));
      focused = true;
    }
    return out;
  };

  const ioBalance = (g: FlowsheetGroup) => {
    const ioFields = g.fields.filter((f) => f.io);
    if (!ioFields.length) {
      return null;
    }
    const hours = g.balanceWindowHours ?? 24;
    const unit = unitLabel(ioFields[0].unitOptions?.[0]?.unit, unitLabels);
    const earlier = ioHistory?.data;
    const now = ioTotals(ioFields, values);
    const all = ioTotals(ioFields, values, earlier);
    const line = (x: IoTotals) =>
      t('ioLine', 'In {{in}} · Out {{out}} · Balance {{bal}} {{unit}}', {
        in: fmtVolume(x.intake),
        out: fmtVolume(x.output),
        bal: fmtVolume(x.balance, true),
        unit,
        ...noEscape,
      });
    return (
      <div className={vs.total} role="status" aria-live="polite">
        <span>
          {earlier ? t('ioWindow', 'Last {{hours}} h, with this entry', { hours }) : t('ioThisEntry', 'This entry')}
        </span>
        <span style={{ width: '100%' }}>{line(earlier ? all : now)}</span>
        {ioHistory?.isLoading ? (
          <span className={vs.totalNote}>{t('ioLoading', 'Adding earlier entries…')}</span>
        ) : null}
        {ioHistory?.error ? (
          <span className={vs.totalNote}>
            {t('ioFailed', "Earlier entries didn't load, so this shows this entry only.")}
          </span>
        ) : null}
      </div>
    );
  };

  const scoreTotals = (g: FlowsheetGroup) =>
    (g.scores ?? []).map((s) => {
      const r = scoreResult(s, values);
      const parts = scoreComponents(s, g.fields, values);
      const name = s.short ?? s.label;
      const help = s.help ? <span className={vs.totalNote}>{s.help}</span> : null;
      return (
        <div key={s.id} className={vs.total} role="status" aria-live="polite">
          {r.nt.length ? (
            // GCS guidance: any NT item = no total and no band; the components are the record ("E2 V NT M5")
            <>
              <span>{parts ? `${name} ${parts}` : s.label}</span>
              <span className={vs.totalNote}>{t('scoreNt', 'No total: an item is not testable (NT).')}</span>
              {help}
            </>
          ) : r.total !== undefined ? (
            <>
              <span>
                {parts
                  ? t('scoreWithParts', '{{name}} {{total}} ({{parts}})', { name, total: r.total, parts, ...noEscape })
                  : t('scoreTotal', '{{label}}: {{total}}', { label: s.label, total: r.total, ...noEscape })}
              </span>
              {r.band ? <AlertBadge level={r.band.level}>{r.band.label}</AlertBadge> : null}
              {help}
            </>
          ) : (
            <>
              <span>{s.label}</span>
              <span className={vs.totalNote}>
                {t('scorePartial', '{{scored}} of {{of}} scored. The total shows when all are scored.', {
                  scored: r.scored,
                  of: r.of,
                })}
              </span>
              {help}
            </>
          )}
        </div>
      );
    });

  const groupMeta = (g: FlowsheetGroup): React.ReactNode => {
    const s = g.scores?.[0];
    const r = s ? scoreResult(s, values) : undefined;
    if (s && r?.nt.length) {
      return scoreComponents(s, g.fields, values) || t('nEntered', '{{n}} entered', { n: r.scored });
    }
    if (r?.total !== undefined) {
      return r.band ? <AlertBadge level={r.band.level}>{`${r.total} · ${r.band.label}`}</AlertBadge> : String(r.total);
    }
    const n = g.fields.filter((f) => values[f.id] !== undefined || raw[f.id]?.trim()).length;
    return n ? t('nEntered', '{{n}} entered', { n }) : undefined;
  };

  const groupBody = (g: FlowsheetGroup, first: boolean) => {
    const scored = new Set((g.scores ?? []).flatMap((s) => s.items));
    const ins = g.fields.filter((f) => f.io === 'in');
    const outs = g.fields.filter((f) => f.io === 'out');
    if (ins.length || outs.length) {
      return (
        <>
          {ins.length ? <p className={vs.sub}>{t('intake', 'Intake')}</p> : null}
          {ins.map(numberInput)}
          {outs.length ? <p className={vs.sub}>{t('output', 'Output')}</p> : null}
          {outs.map(numberInput)}
          {g.fields.filter((f) => !f.io).map((f) => (f.type === 'number' ? numberInput(f) : picker(f)))}
          {ioBalance(g)}
        </>
      );
    }
    const body: Array<React.ReactNode> = [];
    if (g.fields.some((f) => f.type === 'vital')) {
      body.push(...vitalFields(g, first));
    }
    for (const f of g.fields) {
      if (f.type === 'number') {
        body.push(numberInput(f));
      } else if (f.type === 'score' || f.type === 'choice') {
        // short yes/no style choices sit on one row; scores and longer choices get their own row
        body.push(
          picker(
            f,
            f.type === 'choice' && (f.options?.length ?? 0) <= 2 && !scored.has(f.id) && (f.label?.length ?? 0) > 0,
          ),
        );
      }
    }
    body.push(...scoreTotals(g));
    if (g.fields.some((f) => f.vitalsKey === 'weight')) {
      const line = bmiLine();
      if (line) {
        body.push(line);
      }
    }
    return body;
  };

  // ---- BMI (TASK-0027 item 4; research §7a) ----
  const bmiCfg = flowsheet.bmi;
  const age = ageYears(patient?.birthDate);
  const adultAge = bmiCfg?.adultAgeYears ?? 18;
  const isAdult = age !== undefined && age >= adultAge;
  const typedWeight = checks.weight?.check && !['nan', 'above-absolute', 'below-absolute'].includes(checks.weight.check) ? checks.weight.value : undefined;
  const typedHeight =
    checks.height?.check && !['nan', 'above-absolute', 'below-absolute'].includes(checks.height.check) ? checks.height.value : undefined;
  const lastHeight = latest.data?.latest.height;
  // adults may reuse the latest recorded height; children only a height from this entry
  const reuseHeight = typedHeight === undefined && isAdult && lastHeight ? Number(lastHeight.value) : undefined;
  const bmi = computeBmi(typedWeight, typedHeight ?? reuseHeight);
  const bmiImplausible =
    bmi !== undefined && ((bmiCfg?.warnBelow !== undefined && bmi < bmiCfg.warnBelow) || (bmiCfg?.warnAbove !== undefined && bmi > bmiCfg.warnAbove));
  const bmiToSave = bmi !== undefined && !bmiImplausible ? bmi : undefined;
  // TASK-0038 #5: children get BMI-for-age (WHO, knowledgebase tables) instead of an adult category
  const bmiForAge = useBmiForAge(patient, !isAdult && !bmiImplausible ? bmi : undefined);

  function bmiLine(): React.ReactNode {
    if (bmi === undefined) {
      return null;
    }
    const band = isAdult && !bmiImplausible ? bmiBand(bmiCfg, bmi) : undefined;
    let note: string;
    if (bmiImplausible) {
      note = t('bmiImplausible', 'BMI {{bmi}} is unlikely. Check the weight and height (and their units).', { bmi });
    } else if (age === undefined) {
      note = t('bmiNoAge', 'Age unknown, so no BMI category is shown.');
    } else if (!isAdult) {
      note = bmiForAge ?? t('bmiChildGrowth', 'No adult BMI category under {{age}} years. WHO centiles are under Growth on the summary.', { age: adultAge });
    } else if (bmiCfg) {
      note = t('bmiStandard', '{{standard}} cut-offs', { standard: bmiCfg.standardLabel, ...noEscape });
    } else {
      note = t('bmiNoStandard', 'No BMI cut-offs are set up.');
    }
    return (
      <div key="bmi" className={vs.total} role="status" aria-live="polite" data-testid="bmi-line">
        <span>{t('bmiValue', 'BMI {{bmi}} kg/m²', { bmi: bmi.toFixed(1), ...noEscape })}</span>
        {band ? <AlertBadge level={band.level}>{band.label}</AlertBadge> : null}
        <span className={vs.totalNote}>{note}</span>
        {reuseHeight !== undefined && lastHeight ? (
          <span className={vs.totalNote}>
            {t('bmiHeightFrom', 'Height {{h}} from {{when}}', { h: lastHeight.value, when: formatClinicalDateTime(lastHeight.effective, t), ...noEscape })}
          </span>
        ) : null}
      </div>
    );
  }

  // TASK-0039 #3: everything the one confirmation lists (vitals critical, meter LO / HI, large single volumes)
  const checkItems: Array<{ id: string; label: string; value: string; word: string; level: 'critical' | 'warning' }> =
    unconfirmed.map((id) => {
      const vc = checks[id as FormKey];
      if (vc && (vc.check === 'critical-high' || vc.check === 'critical-low')) {
        return {
          id,
          label: vitalLabels[id as FormKey],
          value: `${raw[id]?.trim()} ${vitalUnit(id as FormKey)}`.trim(),
          word: vc.check === 'critical-high' ? t('criticalHigh', 'Critical high') : t('criticalLow', 'Critical low'),
          level: 'critical',
        };
      }
      const f = numberFields.find((x) => x.id === id)!;
      if (offScale[id]) {
        return {
          id,
          label: labelOf(f),
          value: offScale[id] === OFF_SCALE.low ? f.offScale!.low : f.offScale!.high,
          word:
            offScale[id] === OFF_SCALE.low
              ? t('belowMeterRangeShort', 'Below meter range')
              : t('aboveMeterRangeShort', 'Above meter range'),
          level: 'critical',
        };
      }
      return {
        id,
        label: labelOf(f),
        value: `${fmtVolume(numberChecks[id]!.value!)} ${unitOf(f)}`.trim(),
        word: t('outOfUsualRange', 'Out of usual range'),
        level: 'warning',
      };
    });

  // ---- save ----
  const submit = async (checked = false) => {
    setTouched(true);
    setSaveError(null);
    if (!entered || blocking || !hasVisit || !online) {
      // a field with an error inside a closed group must be visible
      setOpen((o) => ({
        ...o,
        ...Object.fromEntries(
          groups.filter((g) => g.fields.some((f) => numberChecks[f.id]?.issue)).map((g) => [g.id, true]),
        ),
      }));
      return;
    }
    // TASK-0039 #3: one "Values checked" confirmation for the whole set of critical / unusual values
    if (unconfirmed.length && !checked) {
      checkOpener.current = document.activeElement;
      setCheckSheet(true);
      return;
    }
    setSaving(true);
    try {
      // TASK-0027: the computed BMI is saved with the reading (as desktop O3 does), unless it is implausible
      // TASK-0041 #6: the values confirmed as critical travel to the saved screen (Urgent suggestion, words)
      const critical: Array<SavedCritical> = enteredVitals
        .filter((k) => checks[k]!.check === 'critical-high' || checks[k]!.check === 'critical-low')
        .map((k) => ({
          key: k,
          label: vitalLabels[k],
          value: `${raw[k]?.trim()} ${vitalUnit(k)}`.trim(),
          word: checks[k]!.check === 'critical-high' ? t('criticalHigh', 'Critical high') : t('criticalLow', 'Critical low'),
        }));
      props.onCriticalSaved?.(critical);
      await onSave(bmiToSave !== undefined ? { ...values, bmi: bmiToSave } : values);
    } catch (e) {
      // TASK-0052: a conflict is never resent; the next Save tap is a new save (new uuid)
      setSaveError(httpStatus(e) === 403 ? 'forbidden' : isSaveConflict(e) ? 'conflict' : isNotConfirmed(e) ? 'unknown' : 'failed');
      setSaving(false);
    }
  };

  const summaryPath = `/patient/${patientUuid}/summary`;
  const name = patient ? displayName(patient) : '';
  // TASK-0027 item 6 (research §7c, O3 hides Start visit for the deceased): no vitals and no visit start
  const deceased = Boolean(patient?.deceasedBoolean || patient?.deceasedDateTime);

  let reason: string | undefined;
  if (deceased) {
    reason = undefined;
  } else if (!online) {
    reason = t('offlineVitals', 'Offline. Connect to save vitals.');
  } else if (visit.data === null) {
    reason = t('needVisitPhone', 'Vitals are saved to a visit. Start a visit first.');
  } else if (touched && !entered) {
    reason = t('enterOne', 'Enter at least one vital sign.');
  } else if (touched && blocking) {
    reason = t('fixErrors', 'Correct the values marked in red.');
  }

  const classicTitles: Record<string, string> = {
    vitals: t('vitalSigns', 'Vital signs'),
    biometrics: t('biometrics', 'Biometrics'),
  };
  const titleOf = (g: FlowsheetGroup) => (flowsheet.fallback ? classicTitles[g.id] : g.label) || g.label;

  // ---- TASK-0030: every section collapsible, with Add, and its newest entry under the head ----
  const bodyRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const [metricSheet, setMetricSheet] = useState(false);
  const canAdd = !deceased && showButton('vitals.save');
  // TASK-0089: a focus move that waits for a sheet to close or a section to open. It is dropped when the screen goes,
  // and when the user has chosen another field meanwhile (their next digits would land in the wrong box). `from` = what
  // had the focus before: the sheet gives the focus back to it, so that is not a choice of the user.
  const focusTimer = useRef<number | undefined>(undefined);
  const checkOpener = useRef<Element | null>(null);
  useEffect(() => () => window.clearTimeout(focusTimer.current), []);
  const focusLater = (find: () => HTMLElement | null | undefined, ms: number, from: Element | null) => {
    window.clearTimeout(focusTimer.current);
    focusTimer.current = window.setTimeout(() => {
      const now = document.activeElement;
      if (now !== from && now?.matches('input, textarea, select, [role="radio"]')) {
        return;
      }
      find()?.focus();
    }, ms);
  };
  const addTo = (g: FlowsheetGroup) => {
    setOpen((o) => ({ ...o, [g.id]: true }));
    // after the section opens: the first field (or choice) takes the focus, so typing starts at once
    focusLater(
      () => bodyRefs.current[g.id]?.querySelector<HTMLElement>('input:not([disabled]), [role="radio"]:not([disabled])'),
      0,
      document.activeElement,
    );
  };

  /** "GCS 14 (E4 V4 M6) · Today 09:12" for flowsheet sections; vital-sign sections use the latest card above. */
  const lastEntry = (g: FlowsheetGroup): React.ReactNode => {
    const hasVitals = g.fields.some((f) => f.type === 'vital');
    if (hasVitals) {
      const keys = g.fields.filter((f) => f.type === 'vital').map((f) => f.vitalsKey!);
      const times = keys.map((k) => latest.data?.latest[k]?.effective).filter(Boolean) as Array<string>;
      const newest = times.sort().pop();
      return newest ? t('lastRecordedAt', 'Last recorded {{when}}', { when: formatClinicalDateTime(newest, t) }) : null;
    }
    const x = sectionLatest?.data?.[g.id];
    if (!x) {
      return sectionLatest?.data && g.fields.length ? none.say(t('noEntriesYet', 'Nothing recorded yet.')) : null;
    }
    return (
      <>
        <span>
          {t('lastEntry', 'Last: {{what}} · {{when}}', {
            what: x.parts.join(' · ') || t('recorded', 'recorded'),
            when: formatClinicalDateTime(x.effective, t),
            ...noEscape,
          })}
        </span>
        {x.band ? <AlertBadge level={x.band.level}>{x.band.label}</AlertBadge> : null}
      </>
    );
  };

  const customBody = (g: FlowsheetGroup) => {
    const m = custom!.metrics;
    const admin = custom!.onCreate ? (
      <Button variant="moss" size="sm" onClick={() => setMetricSheet(true)} disabled={!online}>
        {t('newMetricShort', 'New metric')}
      </Button>
    ) : null;
    if (m.error) {
      return (
        <SectionError message={t('customMetricsFailed', "Custom metrics didn't load. Try again.")} onRetry={m.retry} error={m.error} />
      );
    }
    if (!m.data) {
      return <Skeleton height={48} radius="14px" />;
    }
    return (
      <>
        {g.fields.length ? (
          g.fields.map(numberInput)
        ) : (
          <p className={kitStyles.small} style={{ margin: 0 }}>
            {custom!.onCreate
              ? t('noCustomMetricsAdmin', 'No custom metrics yet. Tap New metric to add one (name, unit, normal range).')
              : t('noCustomMetrics', 'No custom metrics are set up. Ask your clinic admin to add one.')}
          </p>
        )}
        {admin}
      </>
    );
  };

  const renderGroup = (g: FlowsheetGroup, i: number) => {
    const first = i === 0;
    if (!ready && !first) {
      return null;
    }
    const content = !ready ? (
      <div
        aria-busy="true"
        role="status"
        aria-label={t('loadingRanges', 'Loading the vitals form')}
        style={{ display: 'grid', gap: 12 }}
      >
        {Array.from({ length: 4 }, (_, j) => (
          <Skeleton key={j} height={48} radius="14px" />
        ))}
      </div>
    ) : g.id === 'custom' && custom ? (
      customBody(g)
    ) : (
      groupBody(g, first)
    );
    const isOpen = Boolean(open[g.id]);
    const bodyId = `vitals-group-${g.id}`;
    const meta = ready ? groupMeta(g) : t('loading', 'Loading…');
    const last = ready ? lastEntry(g) : null;
    return (
      <section key={g.id} className={vs.group} aria-label={titleOf(g)}>
        <div className={secStyles.head}>
          <h2 className={vs.groupHead}>
            <button
              type="button"
              className={vs.groupToggle}
              aria-expanded={isOpen}
              aria-controls={bodyId}
              onClick={() => setOpen((o) => ({ ...o, [g.id]: !isOpen }))}
            >
              <span className={vs.chevron} aria-hidden="true">
                ›
              </span>
              <span className={vs.groupTitle}>{titleOf(g)}</span>
              {meta ? <span className={vs.groupMeta}>{meta}</span> : null}
            </button>
          </h2>
          {canAdd && ready && (g.fields.length || g.id !== 'custom') ? (
            <Button
              variant="moss"
              size="sm"
              onClick={() => addTo(g)}
              // TASK-0038 #10: the button opens the section and puts the caret in its first field (it adds no field),
              // so it says what happens: "Record" (same word as the summary's vitals action)
              aria-label={t('recordSectionNamed', 'Record {{section}}', { section: titleOf(g), ...noEscape })}
              data-testid={`add-${g.id}`}
            >
              {t('record', 'Record')}
            </Button>
          ) : null}
        </div>
        {last ? (
          <p className={secStyles.last} data-testid={`last-${g.id}`}>
            {last}
          </p>
        ) : null}
        {/* kept mounted while closed so typed values and checks survive collapsing */}
        <div
          id={bodyId}
          hidden={!isOpen}
          ref={(el) => {
            bodyRefs.current[g.id] = el;
          }}
        >
          <Card style={{ display: 'grid', gap: 16 }}>{content}</Card>
        </div>
      </section>
    );
  };

  return (
    <AppShell
      title={t('recordVitals', 'Record vitals')}
      crumb={name}
      // TASK-0044 #2: the back chevron asks like Cancel does (typed values were lost silently before)
      back={{ label: t('backToSummary', 'Back to summary'), to: -1 as const, fallback: summaryPath, ...(entered && !saving ? { onBack: () => setDiscard(true) } : {}) }}
      actionBar={
        <BottomActionBar note={reason} noteLevel={visit.data === null ? 'warning' : 'info'}>
          <LeaveButton variant="ghost" saving={saving} onLeave={() => exitForm(navigate, summaryPath)} onClick={entered ? () => setDiscard(true) : undefined}>
            {t('cancel', 'Cancel')}
          </LeaveButton>
          {showButton('vitals.save') && !deceased ? (
            <Button variant="primary" onClick={() => submit()} disabled={saving || !ready || !hasVisit || !online}>
              {saving ? t('saving', 'Saving…') : t('saveVitals', 'Save vitals')}
            </Button>
          ) : null}
        </BottomActionBar>
      }
    >
      <PatientHeader patientUuid={patientUuid} patient={patient} isLoading={patientLoading} visit={visit.data}>
        <AllergyChip patientUuid={patientUuid} allergies={allergies} />
      </PatientHeader>

      {draft ? (
        <Alert level="info" role="status" title={t('draftFromAssistant', 'Draft from Assistant: review before saving')}>
          {t('draftVitalsBody', 'Check each value against your reading. Nothing is saved until you tap Save vitals.')}
        </Alert>
      ) : null}

      {saveError === 'unknown' ? (
            <NotConfirmed safeAgain />
          ) : saveError ? (
        <Alert
          level="critical"
          role="alert"
          title={
            saveError === 'forbidden'
              ? t('noVitalsAccess', "You don't have access to record vitals. Ask your clinic admin if you need it.")
              : saveError === 'conflict'
                ? outcomeCopy.conflict
                : t('vitalsNotSaved', 'Vitals not saved. The server did not respond. Your entries are kept. Try again.')
          }
        />
      ) : null}

      {deceased ? (
        <Alert
          level="neutral"
          role="status"
          title={t('deceasedNoVitals', '{{name}} is recorded as deceased. Vitals are not recorded.', { name, ...noEscape })}
        />
      ) : visit.data === null ? (
        <NoActiveVisit purpose="vitals" patientName={name} online={online} visitStart={visitStart} autoOpen />
      ) : null}

      <LatestVitals
        latest={latest}
        birthDate={patient?.birthDate}
        criticalCodes={props.criticalCodes ?? ['HH', 'LL', 'AA']}
        unitLabels={unitLabels}
        onOpenHistory={props.onOpenHistory}
        collapsible
      />

      {deceased ? null : ranges.error ? (
        <SectionError
          blocking
          message={t('vitalsFormFailed', "Vitals form didn't load. Try again.")}
          onRetry={ranges.retry} error={ranges.error}
        />
      ) : (
        groups.map(renderGroup)
      )}

      {custom?.onCreate ? (
        <NewMetricSheet
          open={metricSheet}
          onClose={() => setMetricSheet(false)}
          existing={custom.metrics.data ?? []}
          online={online}
          onCreate={custom.onCreate}
        />
      ) : null}

      <Sheet
        open={checkSheet}
        onClose={() => setCheckSheet(false)}
        title={
          checkItems.length === 1
            ? t('checkOneValue', 'Check this value')
            : t('checkNValues', 'Check {{n}} values', { n: checkItems.length })
        }
        footer={
          <>
            <Button
              onClick={() => {
                setCheckSheet(false);
                const first = checkItems[0]?.id;
                focusLater(
                  () => document.querySelector<HTMLElement>(`[data-vital="${first}"], [data-field="${first}"]`),
                  60,
                  checkOpener.current,
                );
              }}
            >
              {t('checkAgain', 'Check again')}
            </Button>
            <Button
              variant="primary"
              data-testid="values-checked"
              onClick={() => {
                setConfirmed((x) => ({ ...x, ...Object.fromEntries(checkItems.map((c) => [c.id, true])) }));
                setCheckSheet(false);
                void submit(true);
              }}
            >
              {t('valuesCheckedSave', 'Values checked, save')}
            </Button>
          </>
        }
      >
        <p className={kitStyles.small} style={{ margin: 0 }}>
          {t('checkValuesLead', 'Outside critical limits or the usual amount. Check them against the patient and the device, then save.')}
        </p>
        <ul className={styles.checkList} data-testid="check-values-list">
          {checkItems.map((c) => (
            <li key={c.id} className={styles.checkRow}>
              <span className={styles.checkName}>{c.label}</span>
              <span className={styles.checkValue}>{c.value}</span>
              <AlertBadge level={c.level}>{c.word}</AlertBadge>
            </li>
          ))}
        </ul>
      </Sheet>

      <Sheet
        open={discard}
        onClose={() => {
          leaveGuard.stay();
          setDiscard(false);
        }}
        title={t('discardQ', 'Discard these vitals?')}
        footer={
          <>
            <Button
              onClick={() => {
                leaveGuard.stay();
                setDiscard(false);
              }}
            >
              {t('keepEditing', 'Keep editing')}
            </Button>
            <Button variant="danger" onClick={() => leaveGuard.leave(() => exitForm(navigate, summaryPath))}>
              {t('discard', 'Discard')}
            </Button>
          </>
        }
      >
        <p className={kitStyles.small}>{t('discardNote', 'The values you typed are not saved.')}</p>
      </Sheet>
    </AppShell>
  );
}

/** Split the screen's values into classic vitals (config concepts) and configured flowsheet obs. */
export function splitValues(values: FlowsheetValues, groups: Array<FlowsheetGroup>) {
  const vitals: Partial<Record<FormKey, number>> = {};
  for (const k of VITAL_ORDER) {
    if (typeof values[k] === 'number') {
      vitals[k] = values[k] as number;
    }
  }
  const withBmi: Partial<Record<VitalKey, number>> = { ...vitals };
  if (typeof values.bmi === 'number') {
    withBmi.bmi = values.bmi; // TASK-0027: computed weight/height², saved to the BMI concept
  }
  return { vitals: withBmi, extraObs: buildFlowsheetObs(groups, values) };
}

export default function VitalsScreen({ patientUuid }: { patientUuid: string }) {
  const { t } = useTranslation();
  const vitalWords = useVitalLabels();
  const atSpot = useSaveSpot(patientUuid); // BUG-0450
  const config = useConfig<AgenticConfig>();
  const session = useSession();
  const navigate = useNavigate();
  const online = useOnline();
  const revalidatePatient = useRevalidatePatient();
  const { patient, isLoading } = usePatient(patientUuid);
  const visit = useActiveVisit(patientUuid);
  const allergies = useAllergies(patientUuid);
  const latest = useLatestVitals(patientUuid, config.vitals);
  const concepts = config.vitals;
  const flowsheet = useMemo(() => normalizeFlowsheet(config.flowsheet), [config.flowsheet]);
  const locationUuid = session?.sessionLocation?.uuid;
  const { groups } = applyPreset(flowsheet, locationUuid);
  const ranges = useVitalsRanges(
    patientUuid,
    VITAL_ORDER.map((k) => concepts[k]),
  );
  const ioGroup = groups.find((g) => g.fields.some((f) => f.io));
  const ioHistory = useIoHistory(patientUuid, ioGroup);
  const draft = draftToForm(useAssistantDraft('vitals'));
  const cardUuid = useCardUuid();
  const visitStart = useVisitStart(patientUuid);
  const showButton = useShowButton();
  // TASK-0030: custom metrics = members of one configured concept set (TASK-0031); none configured = no section
  const cm = config.customMetrics;
  const metrics = useCustomMetrics(cm?.setUuid || undefined);
  const customLabel = t('customMetrics', 'Custom');
  const allGroups = cm?.setUuid ? [...groups, customGroup(metrics.data ?? [], customLabel)] : groups;
  const sectionLatest = useSectionLatest(patientUuid, allGroups, config.unitLabels ?? {});
  // TASK-0041 #6: a patient waiting in a queue -> after Save, the saved screen offers the hand-off + Next patient
  const queueEntries = usePatientQueueEntries(patientUuid);
  const [saved, setSaved] = useState<{ entry: QueueEntryRow; critical: Array<SavedCritical>; at: Date } | null>(null);
  const savedCritical = useRef<Array<SavedCritical>>([]);
  // TASK-0052 (ADR 0014): one encounter uuid (and one per obs) from form open, the same on every retry of this save
  // TASK-0052: opened from an assistant card = that card's uuid (minted when it was shown)
  const [encounterUuid, renewUuid, uuids] = useClientUuid(patientUuid, cardUuid);
  const outcome = useSaveOutcomeCopy();
  const typedLabel = (k: string) => vitalWords[k as FormKey] ?? allGroups.flatMap((g) => g.fields).find((x) => x.id === k || x.vitalsKey === k)?.label ?? k;
  if (saved) {
    return (
      <AfterVitals
        patientUuid={patientUuid}
        patient={patient as BannerPatient | undefined}
        visit={visit.data}
        entry={saved.entry}
        critical={saved.critical}
        savedAt={saved.at}
      />
    );
  }
  return (
    <VitalsView
      sectionLatest={sectionLatest}
      criticalCodes={config.criticalInterpretationCodes}
      onOpenHistory={() => navigate(`/patient/${encodeURIComponent(patientUuid)}/vitals/history`)}
      custom={
        cm?.setUuid
          ? {
              metrics,
              onCreate: showButton('vitals.addMetric')
                ? (m) =>
                    atSpot({ what: `${t('newMetric', 'New custom metric')}: ${m.name}`, noPatient: true }, async (spot) => {
                      await createCustomMetric(m, cm, metrics.data ?? []);
                      metrics.retry();
                      spot.toast(t('metricCreated', 'Metric created. You can record it now.'));
                    })
                : undefined,
            }
          : undefined
      }
      visitStart={visitStart}
      draft={draft}
      patientUuid={patientUuid}
      patient={patient as BannerPatient | undefined}
      patientLoading={isLoading}
      visit={visit}
      allergies={allergies}
      latest={latest}
      ranges={ranges}
      concepts={concepts}
      unitLabels={config.unitLabels}
      chartBasePath={config.chartBasePath}
      online={online}
      flowsheet={flowsheet}
      locationUuid={locationUuid}
      ioHistory={ioGroup ? ioHistory : undefined}
      onCriticalSaved={(c) => {
        savedCritical.current = c;
      }}
      onSave={(values) =>
        atSpot({ what: t('vitals', 'Vitals'), form: `/patient/${encodeURIComponent(patientUuid)}/vitals`, record: `/patient/${encodeURIComponent(patientUuid)}/vitals/history`, typed: Object.entries(values).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => `${typedLabel(k)}: ${String(v)}`).join('\n') }, async (spot) => {
        const { vitals, extraObs } = splitValues(values, allGroups);
        const args = {
          patientUuid,
          encounterTypeUuid: config.vitalsForm.encounterTypeUuid,
          formUuid: config.vitalsForm.formUuid,
          locationUuid,
          visitUuid: visit.data!.uuid,
          values: vitals,
          concepts,
          extraObs,
        };
        const edited = uuids.editedSinceFirstTry(buildVitalsPayload(args));
        let result: Awaited<ReturnType<typeof saveOnce>>;
        try {
          result = await saveOnce({
            uuid: encounterUuid,
            post: () => saveVitals(buildVitalsPayload({ ...args, uuid: encounterUuid, obsUuid: uuids.child })),
            verify: verifyEncounter,
            sameRecord: ownedBy(patientUuid),
          });
        } catch (e) {
          if (isSaveConflict(e)) {
            renewUuid(); // never resend this uuid; the next tap is a new save
          }
          throw e;
        }
        renewUuid();
        void revalidatePatient(patientUuid, ALLERGIES_STAY); // BUG-0001: provider-bound, so the summary shows the new values
        if (result.outcome === 'already-saved' && edited) {
          // the FIRST version is on the server, not what the form shows: say so and open the saved readings
          outcome.on(spot).announce(result.outcome, true, '');
          spot.leave(() => exitFormTo(navigate, `/patient/${patientUuid}/vitals/history`));
          return;
        }
        const entry = queueEntries.data?.[0];
        if (entry && showButton('queue.callIn')) {
          if (result.outcome === 'already-saved') {
            outcome.on(spot).announce(result.outcome, false, '');
          }
          if (spot.here()) {
            setSaved({ entry, critical: savedCritical.current, at: new Date() });
          }
          return;
        }
        outcome.on(spot).announce(result.outcome, false, t('vitalsSaved', 'Vitals saved.'));
        // BUG-0068: back to where the user came from; the form entry is not left behind for the next Back
        spot.leave(() => exitForm(navigate, `/patient/${patientUuid}/summary`));
      })}
    />
  );
}
