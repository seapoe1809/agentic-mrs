/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import dayjs from 'dayjs';
import { fhirBaseUrl, useConfig } from '@openmrs/esm-framework';
import { useTranslation } from '../utils/i18n';
import type { AgenticConfig } from '../config-schema';
import { Alert } from '../components/alert.component';
import { kitStyles } from '../kit/primitives.component';
import { useTrackedSWR } from '../resources/use-tracked-swr';
import { type Bundle, type FhirObservation, entries } from '../resources/fhir-types';
import { formatDisplayDate } from '../utils/format';

// TASK-0044 #8: ordering a medicine for a child shows the latest weight, how old it is, and the dose per kg. ARITHMETIC
// ONLY: dose ÷ weight, no range, no limit, no advice (paediatric dose rules are clinical content, Lane B / DEFERRED).
// Under 18 y only; adults see nothing. Weight older than 30 days (best guess, DEFERRED 2026-12-15) asks for a new one.

export const CHILD_MAX_YEARS = 18;
export const WEIGHT_MAX_AGE_DAYS = 30;

export interface LatestWeight {
  kg: number;
  at: string;
}

export interface PaediatricDoseInfo {
  /** false = an adult (or no birth date): nothing is shown. */
  child: boolean;
  weight?: LatestWeight;
  /** Days since the weight was taken (0 = today). */
  ageDays?: number;
  /** "15 mg/kg" when the dose unit is mg / mcg / g and a weight is known. */
  perKg?: string;
  warn?: 'none' | 'old';
}

const MASS: Array<[RegExp, string]> = [
  [/^(?:milligrams?|mg)$/i, 'mg'],
  [/^(?:micrograms?|mcg|µg|ug)$/i, 'mcg'],
  [/^(?:grams?|g)$/i, 'g'],
];

/** "Milligram" -> "mg"; anything that isn't a mass (tablet, ml, units) -> undefined (no per-kg figure). */
export function massUnit(display: string | undefined): string | undefined {
  const d = (display ?? '').trim();
  return MASS.find(([rx]) => rx.test(d))?.[1];
}

const round = (n: number) => (n >= 10 ? Math.round(n * 10) / 10 : Math.round(n * 100) / 100);

export function paediatricDoseInfo(a: {
  birthDate?: string;
  weight?: LatestWeight;
  dose?: number;
  doseUnit?: string;
  now?: Date;
}): PaediatricDoseInfo {
  const now = dayjs(a.now ?? new Date());
  if (!a.birthDate || !dayjs(a.birthDate).isValid() || now.diff(dayjs(a.birthDate), 'year') >= CHILD_MAX_YEARS) {
    return { child: false };
  }
  if (!a.weight || !(a.weight.kg > 0)) {
    return { child: true, warn: 'none' };
  }
  const ageDays = Math.max(0, now.startOf('day').diff(dayjs(a.weight.at).startOf('day'), 'day'));
  const unit = massUnit(a.doseUnit);
  const perKg = unit && typeof a.dose === 'number' && a.dose > 0 ? `${round(a.dose / a.weight.kg)} ${unit}/kg` : undefined;
  return {
    child: true,
    weight: a.weight,
    ageDays,
    ...(perKg ? { perKg } : {}),
    ...(ageDays > WEIGHT_MAX_AGE_DAYS ? { warn: 'old' as const } : {}),
  };
}

/** Newest weight (FHIR, one row). Weights stored in g are converted to kg; other units are ignored. */
export function mapLatestWeight(b: Bundle<FhirObservation> | undefined): LatestWeight | null {
  const o = entries(b)[0];
  const v = o?.valueQuantity?.value;
  if (!o || typeof v !== 'number' || !o.effectiveDateTime) {
    return null;
  }
  const u = (o.valueQuantity?.unit ?? 'kg').trim().toLowerCase();
  const kg = u === 'kg' ? v : u === 'g' ? v / 1000 : NaN;
  return Number.isFinite(kg) ? { kg, at: o.effectiveDateTime } : null;
}

export function useLatestWeight(patientUuid: string, enabled: boolean) {
  const concept = useConfig<AgenticConfig>()?.vitals?.weight;
  return useTrackedSWR<Bundle<FhirObservation>, LatestWeight | null>(
    enabled && patientUuid && concept
      ? `${fhirBaseUrl}/Observation?patient=${patientUuid}&code=${concept}&_sort=-date&_count=1&_summary=data`
      : null,
    mapLatestWeight,
  );
}

const isChild = (birthDate?: string) => paediatricDoseInfo({ birthDate }).child;

/** The weight line under the dose field (children only). Loading / failed reads show nothing extra but a retry line. */
export function PaediatricWeightLine({
  patientUuid,
  birthDate,
  dose,
  doseUnit,
}: {
  patientUuid: string;
  birthDate?: string;
  dose?: string;
  doseUnit?: string;
}) {
  const { t } = useTranslation();
  const child = isChild(birthDate);
  const weight = useLatestWeight(patientUuid, child);
  if (!child) {
    return null;
  }
  if (weight.error) {
    return (
      <p className={kitStyles.small} role="status" data-testid="paeds-weight">
        {t('paedsWeightFailed', "The child's weight didn't load.")}{' '}
        <button type="button" className={kitStyles.small} onClick={weight.retry} style={{ minHeight: 48, background: 'none', border: 0, textDecoration: 'underline', color: 'inherit' }}>
          {t('tryAgain', 'Try again')}
        </button>
      </p>
    );
  }
  if (weight.data === undefined) {
    return (
      <p className={kitStyles.small} role="status" data-testid="paeds-weight">
        {t('paedsWeightLoading', 'Loading the weight…')}
      </p>
    );
  }
  const n = Number(dose);
  const info = paediatricDoseInfo({
    birthDate,
    ...(weight.data ? { weight: weight.data } : {}),
    ...(Number.isFinite(n) && n > 0 ? { dose: n } : {}),
    doseUnit,
  });
  if (info.warn === 'none') {
    return (
      <div data-testid="paeds-weight">
        <Alert level="warning" role="status" title={t('paedsNoWeight', 'No weight recorded. Weigh the child before dosing.')} />
      </div>
    );
  }
  const w = info.weight!;
  const when =
    info.ageDays === 0
      ? t('paedsToday', 'today')
      : t('paedsDaysAgo', '{{date}} ({{count}} days ago)', { date: formatDisplayDate(w.at), count: info.ageDays });
  return (
    <div data-testid="paeds-weight" style={{ display: 'grid', gap: 6 }}>
      <p className={kitStyles.small} style={{ margin: 0 }}>
        <b>{t('paedsWeight', 'Weight {{kg}} kg', { kg: round(w.kg) })}</b> · {when}
        {info.perKg ? (
          <>
            {' · '}
            <b>{t('paedsPerKg', '= {{perKg}} per dose', { perKg: info.perKg })}</b>
          </>
        ) : null}
      </p>
      {info.warn === 'old' ? (
        <Alert
          level="warning"
          role="status"
          title={t('paedsOldWeight', 'Weight is {{count}} days old. Weigh again before dosing.', { count: info.ageDays })}
        />
      ) : null}
    </div>
  );
}
