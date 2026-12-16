/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useCallback, useState } from 'react';
import dayjs from 'dayjs';
import useSWR, { type ScopedMutator, useSWRConfig } from 'swr';
import { restBaseUrl } from '@openmrs/esm-framework';
import { openmrsFetch } from '../utils/server-text';
import { omrsDate, type PersonLite } from './today.resource';
import { type TrackedResult, useTrackedSWR } from './use-tracked-swr';
import { readFetchInit } from './early-fetch';

// Appointments (W-09, connections C-082/C-083), openmrs-module-appointments REST, same calls as
// @openmrs/esm-appointments-app. Reads use POST /appointments/search with FULL ISO date-times (a date-only
// forDate on /appointment/all returns 500). The search ignores locationUuid and has no paging (it returns every
// appointment in the range), so location scoping is applied here and the count is always the full count.
// Writes (book, check in) run only from a button handler after a human tap.
// SEC[P2|PHI-ACCESS|SEC-0153]: appointment search returns every appointment in the date range clinic-wide (the module ignores locationUuid); the phone filters by location for display only. Needs server-side location/persona scoping (owner: persona/security)

export type AppointmentStatus = 'Scheduled' | 'CheckedIn' | 'Completed' | 'Cancelled' | 'Missed' | 'Requested' | 'WaitList' | string;

export interface AppointmentRow {
  uuid: string;
  start: string;
  end?: string;
  status: AppointmentStatus;
  service: string;
  serviceUuid?: string;
  locationUuid?: string;
  locationName?: string;
  providers: Array<string>;
  patient: PersonLite;
}

export interface RestAppointment {
  uuid: string;
  startDateTime: number | string;
  endDateTime?: number | string;
  status: string;
  voided?: boolean;
  service?: { uuid?: string; name?: string };
  location?: { uuid?: string; name?: string } | null;
  providers?: Array<{ name?: string; response?: string }>;
  patient?: { uuid: string; name?: string; gender?: string; age?: number; birthDate?: number | string; identifier?: string };
}

const iso = (x: number | string | undefined) => (x === undefined || x === null ? undefined : dayjs(x).toISOString());

export function mapAppointment(a: RestAppointment): AppointmentRow {
  return {
    uuid: a.uuid,
    start: iso(a.startDateTime) ?? '',
    end: iso(a.endDateTime),
    status: a.status,
    service: a.service?.name ?? '',
    serviceUuid: a.service?.uuid,
    locationUuid: a.location?.uuid,
    locationName: a.location?.name,
    providers: (a.providers ?? []).filter((p) => p.response !== 'CANCELLED').map((p) => p.name ?? '').filter(Boolean),
    patient: {
      uuid: a.patient?.uuid ?? '',
      name: a.patient?.name ?? '',
      gender: a.patient?.gender,
      age: a.patient?.age,
      birthdate: a.patient?.birthDate !== undefined ? dayjs(a.patient.birthDate).format('YYYY-MM-DD') : undefined,
      identifier: a.patient?.identifier,
    },
  };
}

const ACTIVE_ORDER: Record<string, number> = { CheckedIn: 0, Scheduled: 1, Requested: 2, WaitList: 3, Completed: 4, Missed: 5, Cancelled: 6 };

export function sortAppointments(rows: Array<AppointmentRow>): Array<AppointmentRow> {
  return [...rows].sort((a, b) => a.start.localeCompare(b.start) || (ACTIVE_ORDER[a.status] ?? 9) - (ACTIVE_ORDER[b.status] ?? 9));
}

/** READ: the module's search is a POST with a JSON filter (no data changes). Screens and assistant both use it. */
export const APPOINTMENT_SEARCH_PATH = '/appointments/search';

export function searchAppointments(body: Record<string, string>, signal?: AbortSignal): Promise<Array<AppointmentRow>> {
  const url = `${restBaseUrl}${APPOINTMENT_SEARCH_PATH}`;
  // TASK-0056: a read sent as POST, outside fetchClaimingEarly; inside the summary's "others low" window it gets the
  // same `low` hint as the other below-the-fold reads (nothing added outside the window)
  return openmrsFetch<Array<RestAppointment>>(url, {
    ...readFetchInit(url),
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
    signal,
  }).then((r) => (Array.isArray(r.data) ? r.data : []).filter((a) => !a.voided).map(mapAppointment));
}

/** Search body for one patient's appointments from `now`'s day on (W-09 patient screen). */
export const patientAppointmentsBody = (patientUuid: string, now: Date = new Date()) => ({ patientUuid, startDate: omrsDate(dayjs(now).startOf('day')) });

function useAppointmentSearch(key: string | null, body: Record<string, string>, map: (rows: Array<AppointmentRow>) => Array<AppointmentRow>): TrackedResult<Array<AppointmentRow>> {
  const [savedAt, setSavedAt] = useState<Date | undefined>(undefined);
  const { data, error, isLoading, mutate } = useSWR<Array<AppointmentRow>, Error>(key ? ['amrs-appointments', key] : null, () => searchAppointments(body), {
    onSuccess: () => setSavedAt(new Date()),
    shouldRetryOnError: false,
  });
  const retry = useCallback(() => {
    mutate();
  }, [mutate]);
  return { data: data ? map(data) : undefined, error, isLoading: Boolean(key) && isLoading, savedAt, retry };
}

/** Appointments on one local day; `location` (W-05 scope) filters on the phone (the server ignores it). */
export function useAppointmentsOn(day: Date = new Date(), location?: string, enabled = true) {
  const d = dayjs(day);
  const start = omrsDate(d.startOf('day'));
  const end = omrsDate(d.endOf('day'));
  return useAppointmentSearch(enabled ? `day:${start}` : null, { startDate: start, endDate: end }, (rows) =>
    sortAppointments(location ? rows.filter((r) => !r.locationUuid || r.locationUuid === location) : rows),
  );
}

/** One patient's appointments from today on (W-09 patient screen). */
export function usePatientAppointments(patientUuid: string, now: Date = new Date()) {
  const body = patientAppointmentsBody(patientUuid, now);
  return useAppointmentSearch(patientUuid ? `patient:${patientUuid}:${body.startDate}` : null, body, sortAppointments);
}

export interface AppointmentService {
  uuid: string;
  name: string;
  durationMins?: number;
}

export const appointmentServicesUrl = () => `${restBaseUrl}/appointmentService/all/default`;

export type RestAppointmentService = { uuid: string; name: string; durationMins?: number | null; serviceTypes?: Array<{ duration?: number }> };

export function mapAppointmentServices(raw: Array<RestAppointmentService> | undefined): Array<AppointmentService> {
  return (Array.isArray(raw) ? raw : []).map((s) => ({ uuid: s.uuid, name: s.name, durationMins: s.durationMins ?? undefined })).sort((a, b) => a.name.localeCompare(b.name));
}

export function useAppointmentServices() {
  return useTrackedSWR<Array<RestAppointmentService>, Array<AppointmentService>>(appointmentServicesUrl(), mapAppointmentServices);
}

export interface BookArgs {
  patientUuid: string;
  serviceUuid: string;
  start: Date;
  durationMins: number;
  locationUuid: string;
  providerUuid?: string;
}

/** Same shape as esm-appointments-app's appointment form (POST /appointment). */
export function buildAppointmentPayload({ patientUuid, serviceUuid, start, durationMins, locationUuid, providerUuid }: BookArgs) {
  const s = dayjs(start);
  return {
    appointmentKind: 'Scheduled',
    status: 'Scheduled',
    patientUuid,
    serviceUuid,
    locationUuid,
    startDateTime: s.toISOString(),
    endDateTime: s.add(durationMins, 'minute').toISOString(),
    providers: providerUuid ? [{ uuid: providerUuid }] : [],
    comments: '',
  };
}

/** Books an appointment. Human tap on "Book" only. */
export async function bookAppointment(args: BookArgs) {
  const res = await openmrsFetch<{ uuid: string }>(`${restBaseUrl}/appointment`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: buildAppointmentPayload(args),
  });
  return res.data;
}

/**
 * TASK-0052 (ADR 0014 rule 5): POST /appointment cannot take a client id (a body `uuid` means "edit that appointment"),
 * so after a lost reply the phone LOOKS before booking again: the patient's appointments from that day, same service,
 * same start (to the minute), not Cancelled. A match = booked. The appointments module gives no created time, so the
 * start time is the narrow key here.
 */
export async function findBookedAppointment(args: BookArgs): Promise<{ uuid: string } | undefined> {
  const s = dayjs(args.start);
  const rows = await searchAppointments({ patientUuid: args.patientUuid, startDate: omrsDate(s.startOf('day')) });
  const hit = rows.find(
    (r) => r.serviceUuid === args.serviceUuid && r.status !== 'Cancelled' && dayjs(r.start).isValid() && Math.abs(dayjs(r.start).diff(s, 'minute', true)) < 1,
  );
  return hit ? { uuid: hit.uuid } : undefined;
}

/** Checks a patient in (status change to CheckedIn, as the appointments app). Human tap only. */
export async function checkInAppointment(uuid: string, now: Date = new Date()) {
  return openmrsFetch(`${restBaseUrl}/appointments/${uuid}/status-change`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: { toStatus: 'CheckedIn', onDate: now.toISOString() },
  });
}

/** Undo of a check-in (assistant Undo, human tap): the module's own "undo status change" (back to the previous status). */
export async function undoAppointmentStatus(uuid: string) {
  return openmrsFetch(`${restBaseUrl}/appointments/${uuid}/undo-status-change`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: {},
  });
}

/** Undo of a booking (assistant Undo, human tap): status change to Cancelled, as the appointments app's Cancel. */
export async function cancelAppointment(uuid: string, now: Date = new Date()) {
  return openmrsFetch(`${restBaseUrl}/appointments/${uuid}/status-change`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: { toStatus: 'Cancelled', onDate: now.toISOString() },
  });
}

export function useRefreshAppointments() {
  const { mutate } = useSWRConfig();
  return useCallback(() => (mutate as ScopedMutator)((key) => Array.isArray(key) && key[0] === 'amrs-appointments'), [mutate]);
}
