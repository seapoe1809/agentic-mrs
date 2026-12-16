/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useMemo } from 'react';
import dayjs from 'dayjs';
import { fhirBaseUrl, restBaseUrl, useConfig } from '@openmrs/esm-framework';
import type { AgenticConfig } from '../config-schema';
import { openmrsFetch } from '../utils/server-text';
import { type Bundle, type CodeableConcept, conceptText, entries } from './fhir-types';
import { useTrackedSWR } from './use-tracked-swr';
import { withinWindow } from '../utils/client-uuid';

// Immunizations on the summary (TASK-0022; owner go-ahead 2026-12-04). Same API as
// @openmrs/esm-patient-immunizations-app: the vaccines are the ANSWERS of the configured coded concept (CIEL:984),
// history is FHIR Immunization?patient=, and a new dose is ONE FHIR Immunization POST. fhir2 requires an encounter
// reference; like the O3 app we pass the active visit ("Encounter/{visitUuid}") and fhir2 files it in that visit.
// Verified live 2026-12-04. TASK-0039 #6: due / overdue from the knowledgebase schedule (draft, clinical sign-off
// pending) below; display only.

export interface VaccineOption {
  uuid: string;
  display: string;
  /** TASK-0040: the server's concept name when the phone shows a shorter label (sent back as the coding display). */
  serverDisplay?: string;
  /** TASK-0040: not offered in pickers (not a vaccine, misleading name); still counts for the schedule. */
  hidden?: boolean;
}

/**
 * TASK-0040: phone labels for vaccine concepts with long or unclear dictionary names (config
 * immunizations.vaccineLabels; the CIEL concept itself is not renamed) and the answers of CIEL:984 not offered in pickers
 * (config immunizations.hiddenVaccines). Hidden ones still count in the schedule (Vitamin A is in the UIP schedule).
 */
export function applyVaccineConfig(
  options: Array<VaccineOption>,
  labels: Record<string, string> | undefined,
  hidden: Array<string> | undefined,
): Array<VaccineOption> {
  const hide = new Set(hidden ?? []);
  return options
    .map((v) => {
      const label = labels?.[v.uuid]?.trim();
      return {
        ...v,
        ...(label && label !== v.display ? { display: label, serverDisplay: v.display } : {}),
        ...(hide.has(v.uuid) ? { hidden: true } : {}),
      };
    })
    .sort((a, b) => a.display.localeCompare(b.display));
}

/** A recorded dose under the phone's label (history rows). */
export function labelImmunizations(items: Array<ImmunizationItem>, labels: Record<string, string> | undefined): Array<ImmunizationItem> {
  if (!labels || !Object.keys(labels).length) {
    return items;
  }
  return items.map((i) => (i.vaccineUuid && labels[i.vaccineUuid] ? { ...i, vaccine: labels[i.vaccineUuid] } : i));
}

/** CIEL 1107 "None" is an answer of CIEL:984 but not a vaccine. */
const NONE_CONCEPT = '1107AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

export function mapVaccines(raw: { results?: Array<{ answers?: Array<{ uuid: string; display: string }> }> } | undefined): Array<VaccineOption> {
  return (raw?.results?.[0]?.answers ?? [])
    .filter((a) => a.uuid !== NONE_CONCEPT)
    .map((a) => ({ uuid: a.uuid, display: a.display }))
    .sort((a, b) => a.display.localeCompare(b.display));
}

export function useVaccineOptions(reference: string | undefined, enabled: boolean) {
  const imm = useConfig<AgenticConfig>()?.immunizations;
  const res = useTrackedSWR<{ results: Array<{ answers?: Array<{ uuid: string; display: string }> }> }, Array<VaccineOption>>(
    enabled && reference ? `${restBaseUrl}/concept?references=${encodeURIComponent(reference)}&v=custom:(uuid,display,answers:(uuid,display))` : null,
    mapVaccines,
  );
  const data = useMemo(
    () => (res.data ? applyVaccineConfig(res.data, imm?.vaccineLabels, imm?.hiddenVaccines) : undefined),
    [res.data, imm?.vaccineLabels, imm?.hiddenVaccines],
  );
  return useMemo(() => ({ ...res, data }), [res, data]);
}

interface FhirImmunization {
  id: string;
  status?: string;
  vaccineCode?: CodeableConcept;
  occurrenceDateTime?: string;
  lotNumber?: string;
  protocolApplied?: Array<{ doseNumberPositiveInt?: number }>;
}

export interface ImmunizationItem {
  id: string;
  vaccine: string;
  vaccineUuid?: string;
  date?: string;
  dose?: number;
  lot?: string;
}

/** Newest first. */
export function mapImmunizations(bundle: Bundle<FhirImmunization>): Array<ImmunizationItem> {
  return entries(bundle)
    .filter((i) => !i.status || i.status === 'completed')
    .map((i) => ({
      id: i.id,
      vaccine: conceptText(i.vaccineCode),
      vaccineUuid: i.vaccineCode?.coding?.find((c) => !c.system)?.code,
      date: i.occurrenceDateTime,
      dose: i.protocolApplied?.[0]?.doseNumberPositiveInt,
      lot: i.lotNumber || undefined,
    }))
    .sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''));
}

export function useImmunizations(patientUuid: string) {
  const labels = useConfig<AgenticConfig>()?.immunizations?.vaccineLabels;
  const res = useTrackedSWR<Bundle<FhirImmunization>, Array<ImmunizationItem>>(
    patientUuid ? `${fhirBaseUrl}/Immunization?patient=${patientUuid}&_count=100&_summary=data` : null,
    mapImmunizations,
  );
  const data = useMemo(() => (res.data ? labelImmunizations(res.data, labels) : undefined), [res.data, labels]);
  return useMemo(() => ({ ...res, data }), [res, data]);
}

export interface ImmunizationDraft {
  vaccine?: VaccineOption;
  /** YYYY-MM-DD, not in the future. */
  date: string;
  doseNumber?: number;
  lot?: string;
}

export function immunizationDraftErrors(
  d: ImmunizationDraft,
  today = new Date().toISOString().slice(0, 10),
): { vaccine?: true; date?: 'missing' | 'future'; dose?: true } {
  return {
    ...(!d.vaccine ? { vaccine: true as const } : {}),
    ...(!d.date ? { date: 'missing' as const } : d.date > today ? { date: 'future' as const } : {}),
    ...(d.doseNumber !== undefined && (!Number.isInteger(d.doseNumber) || d.doseNumber < 1 || d.doseNumber > 20) ? { dose: true as const } : {}),
  };
}

/** FHIR body (the O3 immunizations-app shape without manufacturer/expiry, verified live). */
export function buildImmunizationPayload(args: {
  patientUuid: string;
  visitUuid: string;
  locationUuid?: string;
  providerUuid?: string;
  draft: ImmunizationDraft;
}) {
  const { patientUuid, visitUuid, locationUuid, providerUuid, draft } = args;
  return {
    resourceType: 'Immunization',
    status: 'completed',
    vaccineCode: { coding: [{ code: draft.vaccine!.uuid, display: draft.vaccine!.serverDisplay ?? draft.vaccine!.display }] },
    patient: { type: 'Patient', reference: `Patient/${patientUuid}` },
    encounter: { type: 'Encounter', reference: `Encounter/${visitUuid}` },
    ...(locationUuid ? { location: { type: 'Location', reference: `Location/${locationUuid}` } } : {}),
    occurrenceDateTime: draft.date,
    ...(providerUuid ? { performer: [{ actor: { type: 'Practitioner', reference: `Practitioner/${providerUuid}` } }] } : {}),
    ...(draft.lot?.trim() ? { lotNumber: draft.lot.trim() } : {}),
    ...(draft.doseNumber ? { protocolApplied: [{ doseNumberPositiveInt: draft.doseNumber }] } : {}),
  };
}

/** BUG-0047: thrown instead of POSTing an Immunization with no performer. */
export class NoPerformerError extends Error {
  constructor() {
    super('Your account is not linked to a provider, so vaccines cannot be saved. Ask your clinic admin.');
    this.name = 'NoPerformerError';
  }
}

/** The ONE write. Called only from the Add immunization sheet's Save tap; the caller revalidates. */
// SEC[P2|AUTHZ|SEC-0342]: immunization writes rely on server privileges only; no persona check on the phone (owner: persona/security)
export function saveImmunization(body: ReturnType<typeof buildImmunizationPayload>, signal?: AbortSignal) {
  // BUG-0047: never send an Immunization without a Clinician performer (fhir2 answers 422 but still writes the obs,
  // which then breaks every read of the patient's immunizations). The screens block first and say why; this is the
  // last guard for any other caller.
  if (!('performer' in body) || !body.performer?.length) {
    return Promise.reject(new NoPerformerError());
  }
  return openmrsFetch(`${fhirBaseUrl}/Immunization`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
    signal,
  });
}

/**
 * TASK-0052 (ADR 0014 rule 5): fhir2 4.3.0 ignores a client id on Immunization, so after a lost reply the phone LOOKS
 * before it resends: the patient's completed doses with the same vaccine code and the same day, written in the last few
 * minutes (meta.lastUpdated, when the server gives it). A match = saved. The `encounter` is not compared: the POST names
 * the visit, the read-back names the Immunizations encounter fhir2 made inside it.
 */
export async function findSavedImmunization(body: ReturnType<typeof buildImmunizationPayload>, since: number): Promise<{ id: string } | undefined> {
  const patientUuid = body.patient.reference.replace(/^Patient\//, '');
  const { data } = await openmrsFetch<Bundle<FhirImmunization & { meta?: { lastUpdated?: string } }>>(
    `${fhirBaseUrl}/Immunization?patient=${encodeURIComponent(patientUuid)}&_count=100`,
  );
  const code = body.vaccineCode.coding[0]?.code;
  const day = body.occurrenceDateTime.slice(0, 10);
  const hit = entries(data).find(
    (i) =>
      (!i.status || i.status === 'completed') &&
      Boolean(i.vaccineCode?.coding?.some((c) => !c.system && c.code === code)) &&
      (i.occurrenceDateTime ?? '').slice(0, 10) === day &&
      (!i.meta?.lastUpdated || withinWindow(i.meta.lastUpdated, since)),
  );
  return hit ? { id: hit.id } : undefined;
}

/** Key of one dose the user is giving (vaccine + day): the look-before-resend memory is per dose. */
export const immunizationKey = (body: ReturnType<typeof buildImmunizationPayload>) =>
  `${body.vaccineCode.coding[0]?.code}|${body.occurrenceDateTime.slice(0, 10)}`;

// ======================= TASK-0039 #6: edit / void a dose, schedule (due / overdue) =======================

/** Edit one dose (date, dose number, lot): GET the stored resource, change those fields, PUT it back (fhir2, verified live 2026-12-09). Human tap only. */
export async function updateImmunization(id: string, change: { date?: string; doseNumber?: number; lot?: string }) {
  const res = await openmrsFetch<Record<string, unknown> & { protocolApplied?: Array<Record<string, unknown>> }>(`${fhirBaseUrl}/Immunization/${id}`);
  const cur = res.data;
  const body: Record<string, unknown> = { ...cur };
  if (change.date) {
    body.occurrenceDateTime = change.date;
  }
  if (change.lot !== undefined) {
    if (change.lot.trim()) {
      body.lotNumber = change.lot.trim();
    } else {
      delete body.lotNumber;
    }
  }
  if (change.doseNumber !== undefined) {
    body.protocolApplied = [{ ...(cur.protocolApplied?.[0] ?? {}), doseNumberPositiveInt: change.doseNumber }];
  }
  delete body.meta;
  delete body.text;
  return openmrsFetch(`${fhirBaseUrl}/Immunization/${id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body });
}

/** Remove a dose recorded in error: fhir2 voids its obs (the server keeps an audit). Human tap + confirm only. */
// SEC[P2|AUTHZ|SEC-0970]: immunization edit and void rely on server privileges only; no persona check on the phone (owner: persona/security)
export function deleteImmunization(id: string) {
  return openmrsFetch(`${fhirBaseUrl}/Immunization/${id}`, { method: 'DELETE' });
}

export interface ScheduleDose {
  dose: number;
  label: string;
  due: string;
  due_until?: string;
  latest?: string;
  min_interval?: string;
  skippable?: boolean;
  /**
   * TASK-0040: the CIEL code Give records for THIS dose (e.g. pentavalent 1686 for Penta-1..3, DTP 781 for the
   * boosters); absent = the series' first concept. `record_after` switches it from an age on (UIP: a child over 1 year
   * who missed pentavalent gets DPT).
   */
  record?: string;
  record_after?: { age: string; record: string };
}
export interface ScheduleSeries {
  id: string;
  label: string;
  ciel: Array<string>;
  /**
   * TASK-0040: vaccine concepts without a CIEL code (local concept uuid, e.g. Japanese encephalitis, mapped SAME-AS
   * CVX 129). Counted like `ciel`; recorded by Give only when the series has no CIEL concept on this server.
   */
  uuids?: Array<string>;
  note?: string;
  doses: Array<ScheduleDose>;
}
export interface ImmunizationSchedules {
  status: string;
  default_schedule: string;
  show_under_years: number;
  overdue_grace?: string;
  sources: Array<string>;
  schedules: Record<string, { label: string; market: string; series: Array<ScheduleSeries> }>;
}

let scheduleCache: Promise<ImmunizationSchedules> | null = null;
/** knowledgebase/clinical/immunization-schedule.json as a lazy chunk (only children's charts load it). */
export function loadImmunizationSchedules(): Promise<ImmunizationSchedules> {
  if (!scheduleCache) {
    scheduleCache = import(/* webpackChunkName: "immunization-schedule" */ '../../../../../knowledgebase/clinical/immunization-schedule.json').then(
      (m) => (m as unknown as { default?: ImmunizationSchedules }).default ?? (m as unknown as ImmunizationSchedules),
    );
    scheduleCache.catch(() => {
      scheduleCache = null;
    });
  }
  return scheduleCache;
}

/** "6w" / "9m" / "15d" / "5y" added to a date. */
export function addAge(from: dayjs.Dayjs, age: string | undefined): dayjs.Dayjs | undefined {
  const m = age ? /^(\d+)\s*([dwmy])$/i.exec(age.trim()) : null;
  if (!m) {
    return undefined;
  }
  const unit = ({ d: 'day', w: 'week', m: 'month', y: 'year' } as const)[m[2].toLowerCase() as 'd' | 'w' | 'm' | 'y'];
  return from.add(Number(m[1]), unit);
}

/** CIEL code -> the CIEL-style concept uuid ("886" -> "886AAAA…", 36 chars), as the O3 reference concepts. */
export const cielUuid = (code: string) => `${code}${'A'.repeat(Math.max(0, 36 - code.length))}`;

/** TASK-0040: every concept uuid whose doses count for the series, in recording preference (CIEL first, then `uuids`). */
export const seriesConceptUuids = (series: Pick<ScheduleSeries, 'ciel' | 'uuids'>) => [
  ...(series.ciel ?? []).map(cielUuid),
  ...(series.uuids ?? []).filter(Boolean),
];

export type DoseStatus = 'given' | 'skipped' | 'missed' | 'due' | 'overdue' | 'upcoming';

export interface SeriesStatus {
  series: ScheduleSeries;
  /** Recorded doses that count for this series, oldest first. */
  given: Array<ImmunizationItem>;
  /** The next dose to give (first not given and still given at this age); undefined = complete or none left. */
  next?: ScheduleDose;
  status: 'complete' | 'due' | 'overdue' | 'upcoming' | 'missed';
  /** due / overdue: from this date; upcoming: due on this date (YYYY-MM-DD). */
  date?: string;
  /** The vaccine concept "Give" records (first CIEL code that is a vaccine option on this server). */
  recordUuid?: string;
  /** Doses whose age window passed without a record (shown as "No longer given"). */
  missed: Array<ScheduleDose>;
  /**
   * The child's own dose number for `next` (TASK-0039 review, catch-up): the schedule slot minus the doses whose window
   * passed unrecorded. A first fIPV at 14 months fills the fIPV-3 slot but is the child's dose 1. Display + the dose
   * number recorded; the schedule itself is unchanged (draft, clinical sign-off pending).
   */
  nextDoseNumber?: number;
  /** `next` is given after earlier doses of the series were missed ("dose 1, late"). */
  late?: boolean;
}

/**
 * Due / overdue per series from the knowledgebase schedule (display only, never decides). Recorded doses of the
 * series' concepts are matched to the schedule's doses in date order; a skippable dose (OPV-0) whose window had passed
 * at the first record is skipped. Not given: due = max(age due, previous dose + min interval); overdue after the
 * recommended window (due_until, else due + grace); past `latest` = no longer given (the next dose becomes next).
 */
export function seriesStatus(
  series: ScheduleSeries,
  birthDate: string,
  history: Array<ImmunizationItem>,
  now: Date,
  grace = '4w',
  vaccineUuids?: Set<string>,
): SeriesStatus {
  const birth = dayjs(birthDate.slice(0, 10));
  const today = dayjs(now).startOf('day');
  const uuids = new Set(seriesConceptUuids(series));
  const given = history.filter((h) => h.vaccineUuid && uuids.has(h.vaccineUuid)).sort((a, b) => (a.date ?? '').localeCompare(b.date ?? ''));
  const recordUuid = seriesConceptUuids(series).find((u) => !vaccineUuids || vaccineUuids.has(u));
  let ri = 0;
  let prev: dayjs.Dayjs | undefined;
  const missed: Array<ScheduleDose> = [];
  for (const d of series.doses) {
    const latest = addAge(birth, d.latest);
    if (ri < given.length) {
      const at = dayjs((given[ri].date ?? '').slice(0, 10));
      if (d.skippable && latest && at.isAfter(latest)) {
        continue; // e.g. OPV-0: its window had passed when the series started
      }
      prev = at;
      ri++;
      continue;
    }
    if (latest && today.isAfter(latest)) {
      missed.push(d);
      continue;
    }
    const byAge = addAge(birth, d.due) ?? birth;
    const byGap = prev && d.min_interval ? addAge(prev, d.min_interval) : undefined;
    const dueOn = byGap && byGap.isAfter(byAge) ? byGap : byAge;
    const windowEnd = addAge(birth, d.due_until);
    const overdueFrom = [windowEnd, addAge(dueOn, grace)].filter(Boolean).sort((a, b) => b!.valueOf() - a!.valueOf())[0]!;
    const late = missed.length > 0;
    const base = { series, given, next: d, recordUuid: doseRecordUuid(d, birth, today, vaccineUuids) ?? recordUuid, missed, nextDoseNumber: Math.max(1, d.dose - missed.length), ...(late ? { late } : {}) };
    if (today.isBefore(dueOn)) {
      return { ...base, status: 'upcoming', date: dueOn.format('YYYY-MM-DD') };
    }
    if (today.isAfter(overdueFrom)) {
      return { ...base, status: 'overdue', date: overdueFrom.format('YYYY-MM-DD') };
    }
    return { ...base, status: 'due', date: dueOn.format('YYYY-MM-DD') };
  }
  return { series, given, recordUuid, missed, status: missed.length ? 'missed' : 'complete' };
}

/** TASK-0040: the concept Give records for one dose (its `record` / `record_after`), when that vaccine is on the server. */
export function doseRecordUuid(d: ScheduleDose, birth: dayjs.Dayjs, today: dayjs.Dayjs, vaccineUuids?: Set<string>): string | undefined {
  const switchAt = d.record_after ? addAge(birth, d.record_after.age) : undefined;
  const code = switchAt && !today.isBefore(switchAt) ? d.record_after!.record : d.record;
  if (!code) {
    return undefined;
  }
  const u = /^\d+$/.test(code) ? cielUuid(code) : code;
  return !vaccineUuids || vaccineUuids.has(u) ? u : undefined;
}

/** Every series of the chosen schedule, due / overdue first (then upcoming by date, then the rest). */
export function scheduleStatus(
  schedules: ImmunizationSchedules,
  scheduleId: string | undefined,
  birthDate: string | undefined,
  history: Array<ImmunizationItem>,
  now: Date = new Date(),
  vaccineUuids?: Set<string>,
): { label: string; rows: Array<SeriesStatus>; id: string } | undefined {
  const id = scheduleId && schedules.schedules[scheduleId] ? scheduleId : schedules.default_schedule;
  const s = schedules.schedules[id];
  if (!s || !birthDate) {
    return undefined;
  }
  const order: Record<SeriesStatus['status'], number> = { overdue: 0, due: 1, upcoming: 2, complete: 3, missed: 4 };
  const rows = s.series
    .map((x) => seriesStatus(x, birthDate, history, now, schedules.overdue_grace, vaccineUuids))
    .sort((a, b) => order[a.status] - order[b.status] || (a.date ?? '').localeCompare(b.date ?? ''));
  return { id, label: s.label, rows };
}

/** Under the schedule's age limit (children and adolescents). */
export function scheduleApplies(schedules: ImmunizationSchedules | undefined, birthDate: string | undefined, now: Date = new Date()) {
  return Boolean(schedules && birthDate && dayjs(now).diff(dayjs(birthDate.slice(0, 10)), 'year', true) < schedules.show_under_years);
}
