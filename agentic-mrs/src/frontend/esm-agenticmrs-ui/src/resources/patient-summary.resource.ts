/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useCallback } from 'react';
import { fhirBaseUrl, restBaseUrl } from '@openmrs/esm-framework';
import { rowKey, rowWait, useWriteClock } from './list-currency';
import type { VitalsConceptConfig } from '../config-schema';
import {
  type Bundle,
  type FhirAllergy,
  type FhirCondition,
  type FhirMedicationRequest,
  type FhirObservation,
  conceptText,
  entries,
} from './fhir-types';
import { type TrackedResult, useTrackedSWR } from './use-tracked-swr';
import { useKnownAllergies } from './allergies.resource';
import { conditionListUrl, mapRestConditions } from './conditions.resource';
import { PAGE_SIZE, type PagedResult, usePagedSWR } from './paging';

// Each hook fetches one FHIR R4 resource type for one patient and nothing else (minimum necessary).
// _summary=data drops the generated narrative (text.div), which repeats the patient's name and ID.
// SEC[P2|PHI-ACCESS|SEC-0071]: field scope is not persona-aware (front desk gets the same clinical payload as a doctor); relies on server-side privileges only. Needs the permission matrix + server-side filtering (owner: persona/security)
// SEC[P2|AUDIT|SEC-0072]: chart reads from this mobile summary are not written to an access audit log (no client or server read-audit for FHIR GETs yet) (owner: security/backend)

export type Severity = 'severe' | 'moderate' | 'mild' | 'unknown';

export interface AllergyItem {
  id: string;
  allergen: string;
  reactions: Array<string>;
  severity: Severity;
  highCriticality: boolean;
}

const severityRank: Record<Severity, number> = { severe: 0, moderate: 1, mild: 2, unknown: 3 };

export function mapAllergies(bundle: Bundle<FhirAllergy>): Array<AllergyItem> {
  return entries(bundle)
    .filter((a) => {
      const status = a.clinicalStatus?.coding?.[0]?.code;
      return !status || status === 'active';
    })
    .map((a) => {
      const severities = (a.reaction ?? []).map((r) => r.severity).filter(Boolean) as Array<Severity>;
      const severity: Severity = severities.sort((x, y) => severityRank[x] - severityRank[y])[0] ?? 'unknown';
      return {
        id: a.id,
        allergen: conceptText(a.code),
        reactions: (a.reaction ?? []).flatMap((r) => (r.manifestation ?? []).map(conceptText)).filter(Boolean),
        severity,
        highCriticality: a.criticality === 'high',
      };
    })
    .sort(
      (x, y) =>
        Number(y.highCriticality) - Number(x.highCriticality) || severityRank[x.severity] - severityRank[y.severity],
    );
}

/** TASK-0049: one builder per summary safety read, shared by the hook and the summary's early start (no second call). */
export const allergiesUrl = (patientUuid: string) => `${fhirBaseUrl}/AllergyIntolerance?patient=${patientUuid}&_summary=data`;

export function useAllergies(patientUuid: string) {
  const read = useTrackedSWR<Bundle<FhirAllergy>, Array<AllergyItem>>(
    patientUuid ? allergiesUrl(patientUuid) : null,
    mapAllergies,
  );
  return useKnownAllergies(patientUuid, read, (a) => a.id, (c) => c.item);
}

export interface ObservationItem {
  id: string;
  name: string;
  value: string;
  unit?: string;
  interpretationCode?: string;
  interpretationText?: string;
  effective?: string;
  conceptUuid?: string;
}

export function mapObservation(o: FhirObservation): ObservationItem {
  const interp = o.interpretation?.[0];
  const value =
    o.valueQuantity?.value !== undefined
      ? String(o.valueQuantity.value)
      : o.valueString ?? conceptText(o.valueCodeableConcept);
  return {
    id: o.id,
    name: conceptText(o.code),
    value,
    unit: o.valueQuantity?.unit,
    interpretationCode: interp?.coding?.[0]?.code,
    interpretationText: conceptText(interp),
    effective: o.effectiveDateTime ?? o.issued,
    conceptUuid: o.code?.coding?.find((c) => !c.system)?.code,
  };
}

/** A critical result plus the newest LATER result of the same test (context only; it does not close the critical). */
export type CriticalItem = ObservationItem & { later?: ObservationItem };

/**
 * BUG-0005 / TASK-0027 (one rule with Results and Today): critical results inside the rolling window
 * (`windowHours`, config lab.criticalWindowHours), each with the newest later result of the same test shown alongside.
 * A later normal result never removes a critical (research §6: no standard lets a repeat supersede a critical).
 */
export function mapCriticalResults(items: Array<ObservationItem>, criticalCodes: Array<string>, windowHours?: number, now: Date = new Date()): Array<CriticalItem> {
  const since = windowHours === undefined ? -Infinity : now.getTime() - windowHours * 3600_000;
  return items
    .filter((o) => o.interpretationCode && criticalCodes.includes(o.interpretationCode))
    .filter((o) => !o.effective || Date.parse(o.effective) >= since)
    .map((o) => {
      const key = o.conceptUuid || o.name;
      const later = items
        .filter((x) => (x.conceptUuid || x.name) === key && x.id !== o.id && (x.effective ?? '') > (o.effective ?? ''))
        .sort((a, b) => (b.effective ?? '').localeCompare(a.effective ?? ''))[0];
      return later ? { ...o, later } : o;
    });
}

/** Critical = the backend-computed interpretation is in the configured list. The UI never decides a flag. */
export const criticalResultsUrl = (patientUuid: string, lookback: number) =>
  `${fhirBaseUrl}/Observation?patient=${patientUuid}&category=laboratory&_sort=-date&_count=${lookback}&_summary=data`;

export function useCriticalResults(patientUuid: string, criticalCodes: Array<string>, lookback: number, windowHours?: number) {
  return useTrackedSWR<Bundle<FhirObservation>, Array<CriticalItem>>(
    patientUuid ? criticalResultsUrl(patientUuid, lookback) : null,
    (bundle) => mapCriticalResults(entries(bundle).map(mapObservation), criticalCodes, windowHours),
  );
}

export interface FlagItem {
  id: string;
  message: string;
}

interface RestFlagResponse {
  results: Array<{ uuid: string; message?: string; voided?: boolean; flag?: { display?: string } }>;
}

export const patientFlagsUrl = (patientUuid: string) =>
  `${restBaseUrl}/patientflags/patientflag?patient=${patientUuid}&v=custom:(uuid,message,voided,flag:(display))`;

export function usePatientFlags(patientUuid: string) {
  return useTrackedSWR<RestFlagResponse, Array<FlagItem>>(
    patientUuid ? patientFlagsUrl(patientUuid) : null,
    (raw) =>
      (raw?.results ?? [])
        .filter((f) => !f.voided)
        .map((f) => ({ id: f.uuid, message: f.message || f.flag?.display || '' }))
        .filter((f) => f.message),
  );
}

export interface MedicationItem {
  id: string;
  name: string;
  dose?: string;
  route?: string;
  frequency?: string;
  instructions?: string;
  highAlert: boolean;
}

export interface MedicationSummary {
  active: Array<MedicationItem>;
  everRecorded: boolean;
}

export function mapMedications(bundle: Bundle<FhirMedicationRequest>, highAlert: Array<string>): MedicationSummary {
  const all = entries(bundle);
  const active = all
    .filter((m) => m.status === 'active')
    .map((m) => {
      const dosage = m.dosageInstruction?.[0];
      const q = dosage?.doseAndRate?.[0]?.doseQuantity;
      const codes = [
        ...(m.medicationCodeableConcept?.coding ?? []).map((c) => c.code),
        m.medicationReference?.reference?.split('/').pop(),
      ].filter(Boolean) as Array<string>;
      return {
        id: m.id,
        name: m.medicationReference?.display || conceptText(m.medicationCodeableConcept),
        dose: q?.value !== undefined ? `${q.value}${q.unit ? ` ${q.unit}` : ''}` : undefined,
        route: conceptText(dosage?.route) || undefined,
        frequency: conceptText(dosage?.timing?.code) || undefined,
        instructions: dosage?.text,
        highAlert: codes.some((c) => highAlert.includes(c)),
      };
    })
    .sort((a, b) => Number(b.highAlert) - Number(a.highAlert));
  return { active, everRecorded: all.length > 0 };
}

/**
 * Active medicines (W-07): every page of the patient's MedicationRequests (link[next]), then the active filter
 * client-side, because fhir2 4.3.0 returns 500 on "&status=active" (server NPE). A page of 100 includes stopped
 * orders, so without paging an active order past #100 would be missed; `page` says whether all were read.
 */
export const activeMedicationsUrl = (patientUuid: string) => `${fhirBaseUrl}/MedicationRequest?patient=${patientUuid}&_count=${PAGE_SIZE}&_summary=data`;

export function useActiveMedications(patientUuid: string, highAlert: Array<string>, maxPages = 5): PagedResult<MedicationSummary> {
  return usePagedSWR<FhirMedicationRequest, MedicationSummary>(
    patientUuid ? activeMedicationsUrl(patientUuid) : null,
    'fhir',
    maxPages,
    (items) => mapMedications({ resourceType: 'Bundle', entry: items.map((resource) => ({ resource })) }, highAlert),
  );
}

export type VitalKey = keyof VitalsConceptConfig;

export interface VitalsSummary {
  latest: Partial<Record<VitalKey, ObservationItem>>;
  /** Numeric values per vital, oldest first (up to 12), for trend sparklines. */
  history: Partial<Record<VitalKey, Array<number>>>;
  lastRecorded?: string;
  /**
   * BUG-0072: true when only the newest 100 vital readings were read ($lastn unavailable): a missing vital may still
   * exist further back, so it must not be called "not recorded".
   */
  partial?: boolean;
}

export function mapVitals(bundle: Bundle<FhirObservation>, concepts: VitalsConceptConfig): VitalsSummary {
  const latest: Partial<Record<VitalKey, ObservationItem>> = {};
  const history: Partial<Record<VitalKey, Array<number>>> = {};
  const byConcept = new Map<string, VitalKey>(Object.entries(concepts).map(([k, v]) => [v, k as VitalKey]));
  let lastRecorded: string | undefined;
  // BUG-0072: $lastn groups readings by code (newest first inside each code); a stable newest-first sort keeps "first
  // seen per vital = latest" and the oldest-first trend true for both the $lastn answer and the plain search fallback
  const obs = entries(bundle)
    .map(mapObservation)
    .map((o, i) => ({ o, i, at: Date.parse(o.effective ?? '') }))
    .map((x) => (Number.isNaN(x.at) ? { ...x, at: Number.NEGATIVE_INFINITY } : x))
    .sort((a, b) => b.at - a.at || a.i - b.i)
    .map((x) => x.o);
  for (const o of obs) {
    const key = o.conceptUuid ? byConcept.get(o.conceptUuid) : undefined;
    if (key && !latest[key]) {
      latest[key] = o;
    }
    const n = Number(o.value);
    if (key && o.value !== '' && Number.isFinite(n) && (history[key]?.length ?? 0) < 12) {
      history[key] = [n, ...(history[key] ?? [])];
    }
    if (o.effective && (!lastRecorded || o.effective > lastRecorded)) {
      lastRecorded = o.effective;
    }
  }
  return { latest, history, lastRecorded };
}

/** Trend points per vital on a tile (the sparkline keeps up to 12). */
const VITALS_TREND_POINTS = 11;
/** fhir2's largest page: the whole $lastn answer must fit in one page (no second request on the summary). */
const FHIR_MAX_PAGE = 100;

/**
 * BUG-0072: the newest readings PER VITAL (fhir2 `Observation/$lastn`), not the newest 100 vital obs overall. On a
 * long history a temperature from 2007 lies behind hundreds of newer BP / weight readings; the old search left it out
 * and the tile read as not recorded. `max` = trend points per vital, capped so codes x max fits one 100-row page
 * (9 vitals x 11 = 99). Verified live (fhir2 4.3.0): newest first inside each code, 0.06-0.2 s on 4150 obs.
 */
export function latestVitalsUrl(patientUuid: string, concepts: VitalsConceptConfig): string | null {
  const list = Object.values(concepts ?? {}).filter(Boolean);
  if (!patientUuid || !list.length) {
    return null;
  }
  const max = Math.max(1, Math.min(VITALS_TREND_POINTS, Math.floor(FHIR_MAX_PAGE / list.length)));
  return `${fhirBaseUrl}/Observation/$lastn?patient=${patientUuid}&code=${list.join(',')}&max=${max}&_count=${FHIR_MAX_PAGE}&_summary=data`;
}

/** The pre-BUG-0072 read (newest 100 vital obs). Only used when the server rejects $lastn. */
export function latestVitalsSearchUrl(patientUuid: string, concepts: VitalsConceptConfig): string | null {
  const codes = Object.values(concepts ?? {}).filter(Boolean).join(',');
  return patientUuid && codes ? `${fhirBaseUrl}/Observation?patient=${patientUuid}&code=${codes}&_sort=-date&_count=100&_summary=data` : null;
}

export function useLatestVitals(patientUuid: string, concepts: VitalsConceptConfig): TrackedResult<VitalsSummary> {
  const map = (bundle: Bundle<FhirObservation>) => mapVitals(bundle, concepts);
  const lastn = useTrackedSWR<Bundle<FhirObservation>, VitalsSummary>(latestVitalsUrl(patientUuid, concepts), map);
  // BUG-0072: a server without $lastn (older fhir2, proxy rule) still gets the newest 100 readings, as before
  const fallbackOn = Boolean(lastn.error);
  const search = useTrackedSWR<Bundle<FhirObservation>, VitalsSummary>(fallbackOn ? latestVitalsSearchUrl(patientUuid, concepts) : null, (bundle) => ({
    ...map(bundle),
    partial: true,
  }));
  const retryLastn = lastn.retry;
  const retrySearch = search.retry;
  const retry = useCallback(() => {
    retryLastn();
    retrySearch();
  }, [retryLastn, retrySearch]);
  if (!fallbackOn) {
    return lastn;
  }
  return { ...search, isLoading: !search.data && !search.error, retry };
}

export interface ConditionItem {
  id: string;
  name: string;
  since?: string;
  /** Recorded as free text (no concept). */
  nonCoded?: boolean;
  /** TASK-0041 #13: the diagnosis concept (coded problems only). */
  conceptUuid?: string;
}

export interface ConditionSummary {
  active: Array<ConditionItem>;
  everRecorded: boolean;
}

export function mapConditions(bundle: Bundle<FhirCondition>): ConditionSummary {
  const all = entries(bundle);
  return {
    active: all
      .filter((c) => c.clinicalStatus?.coding?.[0]?.code === 'active')
      .map((c) => ({ id: c.id, name: conceptText(c.code), since: c.onsetDateTime ?? c.recordedDate })),
    everRecorded: all.length > 0,
  };
}

/**
 * Problem list for the summary. TASK-0022: read over core REST /condition, not FHIR, because fhir2 4.3.0 returns
 * code=null for free-text (non-coded) conditions, which would show as a blank problem. mapConditions (FHIR) stays for
 * other callers.
 */
export function useConditions(patientUuid: string) {
  return useTrackedSWR<Parameters<typeof mapRestConditions>[0], ConditionSummary>(patientUuid ? conditionListUrl(patientUuid) : null, mapRestConditions);
}

export interface ActiveVisit {
  uuid: string;
  type: string;
  started?: string;
}

export interface RestVisitResponse {
  results: Array<{ uuid: string; visitType?: { display?: string }; startDatetime?: string }>;
}

/** The patient's active visit (same URL for the screens and the assistant executors). */
export const activeVisitUrl = (patientUuid: string) =>
  `${restBaseUrl}/visit?patient=${patientUuid}&includeInactive=false&v=custom:(uuid,visitType:(display),startDatetime)`;

export function mapActiveVisit(raw: RestVisitResponse | undefined): ActiveVisit | null {
  const v = raw?.results?.[0];
  return v ? { uuid: v.uuid, type: v.visitType?.display ?? '', started: v.startDatetime } : null;
}

export function useActiveVisit(patientUuid: string): TrackedResult<ActiveVisit | null> {
  useWriteClock();
  return withoutEndedVisit(patientUuid, useTrackedSWR<RestVisitResponse, ActiveVisit | null>(patientUuid ? activeVisitUrl(patientUuid) : null, mapActiveVisit));
}

/**
 * BUG-0478: a visit that was ended from this phone is not the active visit any more, whatever an old list says: until a
 * list asked for after that has answered, the active visit is not known (loading), so nothing can end it again or record
 * in it. The same for "no active visit" after one was started here: Start visit is not offered from the old list.
 * `listReadAt` = `readAt` of the list itself, when `r` keeps an older answer.
 */
export function withoutEndedVisit(patientUuid: string, r: TrackedResult<ActiveVisit | null>, listReadAt = r.readAt): TrackedResult<ActiveVisit | null> {
  const old = r.data ? rowWait(rowKey.visit(r.data.uuid), listReadAt) : r.data === null && rowWait(rowKey.visitOf(patientUuid), listReadAt);
  return old ? { ...r, data: undefined, isLoading: !r.error } : r;
}
