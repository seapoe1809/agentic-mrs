/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useCallback, useState } from 'react';
import dayjs from 'dayjs';
import { useCurrentSWR } from './list-currency';
import { fhirBaseUrl, restBaseUrl } from '@openmrs/esm-framework';
import { openmrsFetch, useSession } from '../utils/server-text';
import { NOT_FOR_ROLE } from '../utils/errors';
import { readAllowed } from '../shell/button-privileges';
import type { SessionUserLike } from '../assistant/privileges';
import type { FhirObservation } from './fhir-types';
import { PAGE_SIZE, type PagedResult, usePagedSWR } from './paging';
import { mapObservation, type ObservationItem } from './patient-summary.resource';
import { type TrackedResult, useTrackedSWR } from './use-tracked-swr';

// Clinic-wide READ-ONLY lists for the Today and Tasks tabs: today's visits, queue entries, pending bills,
// today's critical lab results. Counts and statuses are what the backend says; nothing is computed
// clinically here. Status names that mean "waiting" / "in consult" are config (queue module metadata).
// SEC[P2|PHI-ACCESS|SEC-0080]: Today/Tasks/Patients now default to the session location (W-05, config listScope) but any signed-in user can switch to "All locations", and pending bills + critical labs stay clinic-wide (no server filter); needs persona scoping (my queue, role-based default and whether "All" is allowed) enforced server-side (owner: persona/security)

/** OpenMRS REST date-time (e.g. 2026-12-03T00:00:00.000-0500). */
export function omrsDate(d: dayjs.Dayjs): string {
  return d.format('YYYY-MM-DDTHH:mm:ss.SSSZZ');
}

export interface PersonLite {
  uuid: string;
  name: string;
  gender?: string;
  age?: number;
  birthdate?: string;
  identifier?: string;
}

interface RestPatientLite {
  uuid: string;
  display?: string;
  person?: { display?: string; gender?: string; age?: number; birthdate?: string };
  identifiers?: Array<{ identifier: string; preferred?: boolean; voided?: boolean }>;
}

export const PATIENT_LITE_REP =
  'patient:(uuid,display,person:(display,gender,age,birthdate),identifiers:(identifier,preferred,voided))';

export function mapPatientLite(p: RestPatientLite | undefined): PersonLite {
  const ids = (p?.identifiers ?? []).filter((i) => !i.voided);
  const id = ids.find((i) => i.preferred) ?? ids[0];
  return {
    uuid: p?.uuid ?? '',
    name: p?.person?.display ?? p?.display?.replace(/^.*? - /, '') ?? '',
    gender: p?.person?.gender,
    age: p?.person?.age,
    birthdate: p?.person?.birthdate,
    identifier: id?.identifier,
  };
}

// ---------------- visits ----------------

export interface VisitRow {
  uuid: string;
  patient: PersonLite;
  start: string;
  stop?: string;
  type?: string;
  location?: string;
}

interface RestVisit {
  uuid: string;
  startDatetime: string;
  stopDatetime?: string | null;
  visitType?: { display?: string };
  location?: { display?: string };
  patient?: RestPatientLite;
}

export function mapVisits(raw: { results?: Array<RestVisit> }): Array<VisitRow> {
  return (raw?.results ?? [])
    .map((v) => ({
      uuid: v.uuid,
      patient: mapPatientLite(v.patient),
      start: v.startDatetime,
      stop: v.stopDatetime ?? undefined,
      type: v.visitType?.display,
      location: v.location?.display,
    }))
    .sort((a, b) => (b.start ?? '').localeCompare(a.start ?? ''));
}

export interface ListOptions {
  /** Session location uuid (W-05). Undefined = all locations. */
  location?: string;
  /** Pages of 100 to read before stopping with "Showing the first N" (config paging.listMaxPages). */
  maxPages?: number;
  now?: Date;
}

const loc = (location?: string) => (location ? `&location=${encodeURIComponent(location)}` : '');

/**
 * Visits started today, all pages (W-02: limit=100 + links[rel=next]; totalCount for "first N of M").
 * Scoped to one location when `location` is given (W-05).
 */
export function useTodayVisits({ location, maxPages = 5, now = new Date() }: ListOptions = {}): PagedResult<Array<VisitRow>> {
  const from = omrsDate(dayjs(now).startOf('day'));
  return usePagedSWR<RestVisit, Array<VisitRow>>(
    `${restBaseUrl}/visit?includeInactive=true&fromStartDate=${encodeURIComponent(from)}${loc(location)}&limit=${PAGE_SIZE}&totalCount=true&v=custom:(uuid,startDatetime,stopDatetime,visitType:(display),location:(display),${PATIENT_LITE_REP})`,
    'rest',
    maxPages,
    (results) => mapVisits({ results }),
  );
}

export interface DayCount {
  date: string; // YYYY-MM-DD
  count: number;
}

/**
 * Visit counts per day for the hero bars: one `totalCount` query per local day (no patient data, and no
 * 100-row REST limit to page through).
 */
export function useVisitHistory(days = 7, now: Date = new Date(), location?: string): TrackedResult<Array<DayCount>> {
  const today = dayjs(now).startOf('day');
  const key = `amrs-visit-history:${days}:${today.format('YYYY-MM-DD')}:${location ?? 'all'}`;
  const [savedAt, setSavedAt] = useState<Date | undefined>(undefined);
  const { data, error, isLoading, mutate, updating } = useCurrentSWR<Array<DayCount>, Error>(
    key,
    () =>
      Promise.all(
        Array.from({ length: days }, (_, i) => {
          const d = today.subtract(days - 1 - i, 'day');
          const url = `${restBaseUrl}/visit?includeInactive=true&fromStartDate=${encodeURIComponent(omrsDate(d))}&toStartDate=${encodeURIComponent(omrsDate(d.endOf('day')))}${loc(location)}&limit=1&totalCount=true&v=custom:(uuid)`;
          return openmrsFetch<{ totalCount?: number }>(url).then((r) => ({ date: d.format('YYYY-MM-DD'), count: r.data?.totalCount ?? 0 }));
        }),
      ),
    { onSuccess: () => setSavedAt(new Date()), shouldRetryOnError: false },
  );
  const retry = useCallback(() => {
    mutate();
  }, [mutate]);
  return { data, error, isLoading, savedAt, retry, updating };
}

// ---------------- queue ----------------

export interface QueueEntryRow {
  uuid: string;
  status: string;
  statusUuid?: string;
  queueUuid?: string;
  /** Backend priority weight (queue module): higher = called first. */
  sortWeight?: number;
  priority?: string;
  queue?: string;
  startedAt?: string;
  patient: PersonLite;
  visitUuid?: string;
}

export interface RestQueueEntry {
  uuid: string;
  startedAt?: string;
  sortWeight?: number;
  status?: { uuid?: string; display?: string };
  priority?: { uuid?: string; display?: string };
  queue?: { uuid?: string; display?: string };
  visit?: { uuid?: string } | null;
  patient?: RestPatientLite;
}

/**
 * Open queue entries (queue module REST), all pages (W-02: without &limit= the server stopped at 50 silently).
 * Scoped to one location when `location` is given (W-05). A 404 means the queue module is not installed.
 */
export function useQueueEntries({ location, maxPages = 5 }: ListOptions = {}): PagedResult<Array<QueueEntryRow>> {
  return usePagedSWR<RestQueueEntry, Array<QueueEntryRow>>(
    `${restBaseUrl}/queue-entry?isEnded=false${loc(location)}&limit=${PAGE_SIZE}&totalCount=true&v=custom:(uuid,startedAt,sortWeight,status:(uuid,display),priority:(uuid,display),queue:(uuid,display),visit:(uuid),${PATIENT_LITE_REP})`,
    'rest',
    maxPages,
    (results) => results.map(mapQueueEntry),
  );
}

export function mapQueueEntry(q: RestQueueEntry): QueueEntryRow {
  return {
    uuid: q.uuid,
    status: q.status?.display ?? '',
    statusUuid: q.status?.uuid,
    priority: q.priority?.display,
    queue: q.queue?.display,
    queueUuid: q.queue?.uuid,
    startedAt: q.startedAt,
    sortWeight: q.sortWeight,
    patient: mapPatientLite(q.patient),
    visitUuid: q.visit?.uuid,
  };
}

// ---------------- billing (read-only) ----------------

export interface PendingBill {
  uuid: string;
  created?: string;
  patient: PersonLite;
}

/**
 * Bills still pending payment (openmrs-module-billing), all pages (W-02). Read-only; checkout hands off to
 * esm-billing. Clinic-wide: the bill search has no location filter.
 */
export function usePendingBills({ maxPages = 5 }: ListOptions = {}): PagedResult<Array<PendingBill>> {
  // BUG-0227: a session without View Cashier Bills does not ask (the server refuses with 403 every time); the result
  // says "refused for this role" (NOT_FOR_ROLE) so Today and Tasks show "Not available for your role."
  const allowed = readAllowed(useSession()?.user as SessionUserLike | undefined, 'bills.pending');
  const res = usePagedSWR<{ uuid: string; dateCreated?: string; voided?: boolean; patient?: RestPatientLite }, Array<PendingBill>>(
    allowed ? `${restBaseUrl}/billing/bill?status=PENDING&limit=${PAGE_SIZE}&totalCount=true&v=custom:(uuid,dateCreated,voided,${PATIENT_LITE_REP})` : null,
    'rest',
    maxPages,
    (results) => results.filter((b) => !b.voided).map((b) => ({ uuid: b.uuid, created: b.dateCreated, patient: mapPatientLite(b.patient) })),
  );
  return allowed ? res : { ...res, error: NOT_FOR_ROLE };
}

// ---------------- critical results ----------------

export interface CriticalResultRow extends ObservationItem {
  patientUuid: string;
  patientName: string;
}

/** Subject display from fhir2 is "Name (OpenMRS ID: X)"; keep the name only. */
export function subjectName(display: string | undefined): string {
  return (display ?? '').replace(/\s*\([^)]*\)\s*$/, '');
}

/**
 * Laboratory results of the last `windowHours` (rolling, BUG-0005) whose backend-computed interpretation is in the
 * configured critical list.
 * The UI never decides a flag (tokens.md 1.3).
 *
 * SAFETY (W-01): fhir2 cannot filter by interpretation, so EVERY lab result of the day is read, page by page
 * through link[next], before filtering. `page` says how many were checked and whether that was all of them;
 * screens must show "Couldn't check all results" when `page.complete` is false, never "no critical results".
 * Clinic-wide on purpose: fhir2 Observation has no location filter (encounter.location -> 400).
 */
export function useCriticalResultsToday(
  criticalCodes: Array<string>,
  now: Date = new Date(),
  maxPages = 50,
  windowHours = 72,
  /** TASK-0040: false = no request (the module's unacknowledged list is used instead). */
  enabled = true,
): PagedResult<Array<CriticalResultRow>> {
  // BUG-0005 / TASK-0027: a rolling window (lab.criticalWindowHours, 72 h), not the calendar day, so yesterday
  // evening's critical potassium still counts this morning. The start is rounded down to the hour so the request key
  // stays stable between renders; rows older than the exact window are dropped below.
  const since = dayjs(now).subtract(windowHours, 'hour');
  const from = since.startOf('hour').toISOString().replace(/\.\d{3}Z$/, 'Z');
  return usePagedSWR<FhirObservation & { subject?: { reference?: string; display?: string } }, Array<CriticalResultRow>>(
    enabled ? `${fhirBaseUrl}/Observation?category=laboratory&date=ge${from}&_sort=-date&_count=${PAGE_SIZE}&_summary=data` : null,
    'fhir',
    maxPages,
    (items) =>
      items
        .map((o) => ({
          ...mapObservation(o),
          patientUuid: o.subject?.reference?.split('/').pop() ?? '',
          patientName: subjectName(o.subject?.display),
        }))
        .filter((o) => o.interpretationCode && criticalCodes.includes(o.interpretationCode))
        .filter((o) => !o.effective || Date.parse(o.effective) >= since.valueOf()),
  );
}

// ---------------- today model ----------------

export type TodayStatus = 'waiting' | 'consult' | 'visit' | 'finished';

export interface TodayRow {
  key: string;
  patient: PersonLite;
  status: TodayStatus;
  /** Queue name or visit type. */
  where?: string;
  start: string;
  /** Minutes waiting (queue "waiting" rows only). */
  waitMinutes?: number;
  priority?: string;
}

export interface TodayModel {
  rows: Array<TodayRow>;
  counts: Record<TodayStatus, number>;
  total: number;
  longestWait?: number;
}

/**
 * Join today's visits with open queue entries. A queue status (from config names) wins over the visit
 * state; a visit with no queue entry is "in visit" until it is closed ("finished").
 */
export function buildTodayModel(
  visits: Array<VisitRow>,
  queue: Array<QueueEntryRow>,
  statusNames: { waiting: Array<string>; consult: Array<string> },
  now: Date = new Date(),
): TodayModel {
  const lower = (xs: Array<string>) => xs.map((x) => x.toLowerCase());
  const waitingNames = lower(statusNames.waiting);
  const consultNames = lower(statusNames.consult);
  const queueByPatient = new Map(queue.map((q) => [q.patient.uuid, q]));
  const rows: Array<TodayRow> = visits.map((v) => {
    const q = queueByPatient.get(v.patient.uuid);
    const qs = q?.status.toLowerCase() ?? '';
    const status: TodayStatus = waitingNames.includes(qs) ? 'waiting' : consultNames.includes(qs) ? 'consult' : v.stop ? 'finished' : 'visit';
    const waitMinutes = status === 'waiting' && q?.startedAt ? Math.max(0, dayjs(now).diff(dayjs(q.startedAt), 'minute')) : undefined;
    return { key: v.uuid, patient: v.patient, status, where: q?.queue ?? v.type, start: v.start, waitMinutes, priority: q?.priority };
  });
  // Queue entries for patients with no visit started today (e.g. visit started yesterday) still count.
  for (const q of queue) {
    if (!visits.some((v) => v.patient.uuid === q.patient.uuid)) {
      const qs = q.status.toLowerCase();
      const status: TodayStatus = waitingNames.includes(qs) ? 'waiting' : consultNames.includes(qs) ? 'consult' : 'visit';
      rows.push({
        key: q.uuid,
        patient: q.patient,
        status,
        where: q.queue,
        start: q.startedAt ?? '',
        waitMinutes: status === 'waiting' && q.startedAt ? Math.max(0, dayjs(now).diff(dayjs(q.startedAt), 'minute')) : undefined,
        priority: q.priority,
      });
    }
  }
  const order: Record<TodayStatus, number> = { waiting: 0, consult: 1, visit: 2, finished: 3 };
  rows.sort((a, b) => order[a.status] - order[b.status] || (b.waitMinutes ?? 0) - (a.waitMinutes ?? 0) || b.start.localeCompare(a.start));
  const counts: Record<TodayStatus, number> = { waiting: 0, consult: 0, visit: 0, finished: 0 };
  rows.forEach((r) => (counts[r.status] += 1));
  const waits = rows.map((r) => r.waitMinutes).filter((x): x is number => x !== undefined);
  return { rows, counts, total: rows.length, longestWait: waits.length ? Math.max(...waits) : undefined };
}
