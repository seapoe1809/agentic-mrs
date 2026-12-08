/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { fhirBaseUrl, restBaseUrl } from '@openmrs/esm-framework';
import { openmrsFetch } from '../utils/server-text';
import type { Bundle, FhirObservation } from './fhir-types';
import { type FlowsheetField, type FlowsheetGroup, type ScoreBand, bandFor, scoreComponents } from './flowsheet.resource';
import { useTrackedSWR } from './use-tracked-swr';

// Vitals screen sections (TASK-0030): the newest entry of each section (Glucose, I/O, GCS, CIWA-Ar, Custom...) shown
// under the section title, and admin-defined custom metrics. Values, units and ranges are the server's (obs values,
// concept units, concept normal/absolute ranges). The field set is the knowledgebase flowsheet; custom metrics are the
// members of ONE configured concept set (config vitals.customMetricsSetUuid). Nothing clinical is computed here except
// the configured score band lookup the entry screen already uses.

const conceptOf = (o: FhirObservation) => o.code?.coding?.find((c) => !c.system)?.code;
const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

/** Concepts whose newest obs stands for "the last entry" of this section (not the vital-sign fields). */
export function groupConcepts(g: FlowsheetGroup): Array<string> {
  const out = new Set<string>();
  for (const f of g.fields) {
    (f.unitOptions ?? []).forEach((u) => out.add(u.concept));
    if (f.concept) {
      out.add(f.concept);
    }
  }
  (g.scores ?? []).forEach((s) => s.totalConcept && out.add(s.totalConcept));
  return [...out];
}

export interface SectionLatest {
  /** Time of the newest entry in this section. */
  effective?: string;
  /** "Point-of-care glucose 110 mg/dL", "Glasgow Coma Scale 14 (E4 V4 M6)". */
  parts: Array<string>;
  /** Score band of the newest total (shown as a badge: word + colour). */
  band?: ScoreBand;
}

const sameEntry = (a: FhirObservation, b: FhirObservation) =>
  (a.encounter?.reference && a.encounter.reference === b.encounter?.reference) ||
  (a.effectiveDateTime !== undefined && a.effectiveDateTime === b.effectiveDateTime);

function fieldText(f: FlowsheetField, o: FhirObservation, unitLabels: Record<string, string>): string | undefined {
  const label = f.label ?? f.id;
  if (f.type === 'number') {
    const v = o.valueQuantity?.value;
    if (!isNum(v)) {
      return undefined;
    }
    const code = o.interpretation?.[0]?.coding?.[0]?.code;
    if (f.offScale && (code === '<' || code === '>')) {
      return `${label} ${code === '<' ? f.offScale.low : f.offScale.high}`;
    }
    const unit = f.unitOptions?.find((u) => u.concept === conceptOf(o))?.unit ?? o.valueQuantity?.unit;
    return `${label} ${v}${unit ? ` ${unitLabels[unit] ?? unit}` : ''}`;
  }
  if (f.type === 'choice') {
    const code = o.valueCodeableConcept?.coding?.find((c) => !c.system)?.code;
    const word = f.options?.find((x) => x.value === code)?.label ?? o.valueCodeableConcept?.text;
    return word ? `${label}: ${word}` : undefined;
  }
  return undefined;
}

/**
 * Newest entry per section, from one FHIR search over every section concept (newest first). Score sections show the
 * total with its components and band; others list the values recorded with the newest one (same encounter).
 */
export function mapSectionLatest(
  bundle: Bundle<FhirObservation> | undefined,
  groups: Array<FlowsheetGroup>,
  unitLabels: Record<string, string> = {},
): Record<string, SectionLatest> {
  const obs = (bundle?.entry ?? []).map((e) => e.resource).filter(Boolean) as Array<FhirObservation>;
  const out: Record<string, SectionLatest> = {};
  for (const g of groups) {
    const concepts = new Set(groupConcepts(g));
    const newest = obs.find((o) => concepts.has(conceptOf(o) ?? ''));
    if (!newest) {
      continue;
    }
    const entry = obs.filter((o) => concepts.has(conceptOf(o) ?? '') && (o === newest || sameEntry(o, newest)));
    const parts: Array<string> = [];
    let band: ScoreBand | undefined;
    const inScore = new Set((g.scores ?? []).flatMap((s) => s.items));
    for (const s of g.scores ?? []) {
      const total = entry.find((o) => conceptOf(o) === s.totalConcept)?.valueQuantity?.value;
      const values: Record<string, number> = {};
      for (const id of s.items) {
        const f = g.fields.find((x) => x.id === id);
        const v = entry.find((o) => conceptOf(o) === f?.concept)?.valueQuantity?.value;
        if (isNum(v)) {
          values[id] = v;
        }
      }
      const comps = scoreComponents(s, g.fields, values);
      if (isNum(total)) {
        parts.push(`${s.short ?? s.label} ${total}${comps ? ` (${comps})` : ''}`);
        band = band ?? bandFor(s, total);
      } else if (comps) {
        parts.push(`${s.short ?? s.label} ${comps}`);
      }
    }
    for (const f of g.fields) {
      if (inScore.has(f.id)) {
        continue;
      }
      const ids = new Set([...(f.unitOptions ?? []).map((u) => u.concept), ...(f.concept ? [f.concept] : [])]);
      const o = entry.find((x) => ids.has(conceptOf(x) ?? ''));
      const text = o ? fieldText(f, o, unitLabels) : undefined;
      if (text) {
        parts.push(text);
      }
    }
    out[g.id] = { effective: newest.effectiveDateTime ?? newest.issued, parts, ...(band ? { band } : {}) };
  }
  return out;
}

export function useSectionLatest(patientUuid: string, groups: Array<FlowsheetGroup>, unitLabels: Record<string, string>) {
  const codes = [...new Set(groups.flatMap(groupConcepts))];
  return useTrackedSWR<Bundle<FhirObservation>, Record<string, SectionLatest>>(
    patientUuid && codes.length
      ? `${fhirBaseUrl}/Observation?patient=${patientUuid}&code=${codes.join(',')}&_sort=-date&_count=100&_summary=data`
      : null,
    (b) => mapSectionLatest(b, groups, unitLabels),
  );
}

// ---------------- custom metrics (admin-defined concepts) ----------------

export interface CustomMetric {
  uuid: string;
  name: string;
  units?: string;
  allowDecimal: boolean;
  lowNormal?: number;
  hiNormal?: number;
  lowAbsolute?: number;
  hiAbsolute?: number;
}

interface RawMember {
  uuid: string;
  display?: string;
  retired?: boolean;
  datatype?: { display?: string };
  units?: string | null;
  allowDecimal?: boolean | null;
  lowNormal?: number | null;
  hiNormal?: number | null;
  lowAbsolute?: number | null;
  hiAbsolute?: number | null;
}

const opt = (v: number | null | undefined) => (isNum(v) ? v : undefined);

export const CUSTOM_SET_REP =
  'custom:(uuid,setMembers:(uuid,display,retired,datatype:(display),units,allowDecimal,lowNormal,hiNormal,lowAbsolute,hiAbsolute))';

/** Numeric, not retired members of the custom-metrics set, in the set's order. */
export function mapCustomMetrics(raw: { setMembers?: Array<RawMember> } | undefined): Array<CustomMetric> {
  return (raw?.setMembers ?? [])
    .filter((m) => !m.retired && m.datatype?.display === 'Numeric')
    .map((m) => ({
      uuid: m.uuid,
      name: m.display ?? '',
      units: m.units ?? undefined,
      allowDecimal: m.allowDecimal !== false,
      lowNormal: opt(m.lowNormal),
      hiNormal: opt(m.hiNormal),
      lowAbsolute: opt(m.lowAbsolute),
      hiAbsolute: opt(m.hiAbsolute),
    }));
}

export function useCustomMetrics(setUuid: string | undefined) {
  return useTrackedSWR<{ setMembers?: Array<RawMember> }, Array<CustomMetric>>(
    setUuid ? `${restBaseUrl}/concept/${setUuid}?v=${CUSTOM_SET_REP}` : null,
    mapCustomMetrics,
  );
}

/** Wide entry limits when the concept has no absolute range (the server still checks its own). */
const NO_LIMIT = 1e9;

/** The custom metrics as one flowsheet section: number fields, plain obs (no group concept). */
export function customGroup(metrics: Array<CustomMetric>, label: string): FlowsheetGroup {
  return {
    id: 'custom',
    label,
    collapsed: true,
    fields: metrics.map((m) => ({
      id: `custom:${m.uuid}`,
      type: 'number',
      label: m.name,
      unitOptions: [
        { unit: m.units ?? '', concept: m.uuid, min: m.lowAbsolute ?? -NO_LIMIT, max: m.hiAbsolute ?? NO_LIMIT, decimals: m.allowDecimal ? 2 : 0 },
      ],
      defaultUnit: m.units ?? '',
      normal: { low: m.lowNormal, high: m.hiNormal },
    })),
  };
}

export interface NewMetric {
  name: string;
  units: string;
  lowNormal?: number;
  hiNormal?: number;
  allowDecimal: boolean;
}

/** Problems with the admin's new metric before anything is sent. */
export function newMetricProblems(m: NewMetric, existing: Array<CustomMetric>): Array<'name' | 'units' | 'range' | 'duplicate'> {
  const out: Array<'name' | 'units' | 'range' | 'duplicate'> = [];
  if (m.name.trim().length < 2) {
    out.push('name');
  }
  if (!m.units.trim()) {
    out.push('units');
  }
  if (isNum(m.lowNormal) && isNum(m.hiNormal) && m.lowNormal >= m.hiNormal) {
    out.push('range');
  }
  if (existing.some((x) => x.name.trim().toLowerCase() === m.name.trim().toLowerCase())) {
    out.push('duplicate');
  }
  return out;
}

/** BUG-0023: a concept with this name already exists on the server (any of its names, any locale). Nothing was sent. */
export class MetricNameTakenError extends Error {
  constructor(
    public readonly metricName: string,
    public readonly conceptDisplay: string,
  ) {
    super('metric-name-taken');
    this.name = 'MetricNameTakenError';
  }
}

/** GET /concept?q=<name>: the display of a non-retired concept that already has exactly this name (case-insensitive), else undefined. */
export async function findConceptNamed(name: string): Promise<string | undefined> {
  const want = name.trim().toLowerCase();
  if (!want) {
    return undefined;
  }
  const { data } = await openmrsFetch<{ results?: Array<{ uuid: string; display?: string; retired?: boolean; names?: Array<{ name?: string; voided?: boolean }> }> }>(
    `${restBaseUrl}/concept?q=${encodeURIComponent(name.trim())}&limit=50&v=custom:(uuid,display,retired,names:(name,voided))`,
  );
  const hit = (data?.results ?? []).find(
    (c) => !c.retired && ((c.display ?? '').trim().toLowerCase() === want || (c.names ?? []).some((n) => !n.voided && (n.name ?? '').trim().toLowerCase() === want)),
  );
  return hit ? hit.display || name.trim() : undefined;
}

/** REST body for the new numeric concept (Initializer/REST shape; datatype and class uuids come from config). */
export function buildMetricConcept(m: NewMetric, cfg: { numericDatatypeUuid: string; conceptClassUuid: string }) {
  return {
    names: [{ name: m.name.trim(), locale: 'en', conceptNameType: 'FULLY_SPECIFIED', localePreferred: true }],
    datatype: cfg.numericDatatypeUuid,
    conceptClass: cfg.conceptClassUuid,
    units: m.units.trim(),
    allowDecimal: m.allowDecimal,
    ...(isNum(m.lowNormal) ? { lowNormal: m.lowNormal } : {}),
    ...(isNum(m.hiNormal) ? { hiNormal: m.hiNormal } : {}),
  };
}

const post = <T>(url: string, body: unknown) =>
  openmrsFetch<T>(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });

/**
 * Admin "New metric": ONE new numeric concept, then the custom-metrics set gets it as a member (existing REST:
 * POST /concept, POST /concept/{set} with the full member list). Called only from the admin's Create tap.
 */
// SEC[P2|AUTHZ|SEC-0760]: custom vitals metrics create reference-data concepts from the phone; the only check is the server's "Manage Concepts" privilege (button hidden by persona is display-only). No review/approval step or audit beyond concept creator; decide who may add metrics before production
export async function createCustomMetric(
  m: NewMetric,
  cfg: { setUuid: string; numericDatatypeUuid: string; conceptClassUuid: string },
  existing: Array<CustomMetric>,
): Promise<string> {
  // BUG-0023: concept names are unique on the server; look first so a taken name is a field error, not a refused POST
  const taken = await findConceptNamed(m.name);
  if (taken) {
    throw new MetricNameTakenError(m.name.trim(), taken);
  }
  const { data } = await post<{ uuid: string }>(`${restBaseUrl}/concept`, buildMetricConcept(m, cfg));
  // the set keeps its members in order; retired members stay (they are filtered on display)
  const { data: set } = await openmrsFetch<{ setMembers?: Array<{ uuid: string }> }>(`${restBaseUrl}/concept/${cfg.setUuid}?v=custom:(setMembers:(uuid))`);
  const members = [...(set.setMembers ?? existing).map((x) => x.uuid), data.uuid];
  await post(`${restBaseUrl}/concept/${cfg.setUuid}`, { set: true, setMembers: members });
  return data.uuid;
}
