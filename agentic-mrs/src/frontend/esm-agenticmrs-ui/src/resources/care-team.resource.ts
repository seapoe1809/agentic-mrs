/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { restBaseUrl } from '@openmrs/esm-framework';
import type { AppointmentRow } from './appointments.resource';
import type { OrderItem } from './chart-lists.resource';
import { useTrackedSWR } from './use-tracked-swr';

// Care plan card, the parts that need no new data (TASK-0029): clinicians seen (encounter providers), upcoming
// appointments, upcoming orders. Read-only, existing REST only.

export interface ClinicianSeen {
  providerUuid: string;
  name: string;
  /** Encounter types where they saw the patient, most recent first ("Visit Note", "Consultation"…). */
  seenFor: Array<string>;
  lastSeen: string;
  times: number;
}

interface RawEncounter {
  uuid: string;
  encounterDatetime: string;
  voided?: boolean;
  encounterType?: { display?: string };
  encounterProviders?: Array<{ voided?: boolean; provider?: { uuid?: string; display?: string; retired?: boolean } }>;
}

/** "1234 - Dr Name" -> "Dr Name" (REST provider display carries the identifier first). */
const providerName = (d?: string) => (d ?? '').replace(/^\S+\s-\s/, '').trim();

export function mapCliniciansSeen(raw: { results?: Array<RawEncounter> } | undefined, exclude: Array<string> = []): Array<ClinicianSeen> {
  const by = new Map<string, ClinicianSeen>();
  const rows = [...(raw?.results ?? [])].filter((e) => !e.voided).sort((a, b) => b.encounterDatetime.localeCompare(a.encounterDatetime));
  for (const e of rows) {
    for (const ep of e.encounterProviders ?? []) {
      const uuid = ep.provider?.uuid;
      const name = providerName(ep.provider?.display);
      if (ep.voided || !uuid || !name || exclude.includes(uuid)) {
        continue;
      }
      const c = by.get(uuid) ?? { providerUuid: uuid, name, seenFor: [], lastSeen: e.encounterDatetime, times: 0 };
      c.times += 1;
      const type = e.encounterType?.display;
      if (type && !c.seenFor.includes(type)) {
        c.seenFor.push(type);
      }
      by.set(uuid, c);
    }
  }
  return [...by.values()].sort((a, b) => b.lastSeen.localeCompare(a.lastSeen));
}

export const CLINICIANS_REP =
  'custom:(uuid,encounterDatetime,voided,encounterType:(display),encounterProviders:(voided,provider:(uuid,display,retired)))';

/** The last `limit` encounters' providers (newest first). */
export function useCliniciansSeen(patientUuid: string, limit = 50, exclude: Array<string> = []) {
  return useTrackedSWR<{ results?: Array<RawEncounter> }, Array<ClinicianSeen>>(
    patientUuid ? recentEncountersUrl(patientUuid, limit) : null,
    (raw) => mapCliniciansSeen(raw, exclude),
  );
}

export interface EncounterLite {
  uuid: string;
  datetime: string;
  type: string;
}

export const recentEncountersUrl = (patientUuid: string, limit: number) =>
  `${restBaseUrl}/encounter?patient=${patientUuid}&order=desc&limit=${limit}&v=${CLINICIANS_REP}`;

export function mapEncounters(raw: { results?: Array<RawEncounter> } | undefined): Array<EncounterLite> {
  return (raw?.results ?? [])
    .filter((e) => !e.voided)
    .map((e) => ({ uuid: e.uuid, datetime: e.encounterDatetime, type: e.encounterType?.display ?? '' }))
    .sort((a, b) => b.datetime.localeCompare(a.datetime));
}

/** The last `limit` encounters (same request as useCliniciansSeen, so one fetch serves both). */
export function useRecentEncounters(patientUuid: string, limit = 50) {
  return useTrackedSWR<{ results?: Array<RawEncounter> }, Array<EncounterLite>>(patientUuid ? recentEncountersUrl(patientUuid, limit) : null, mapEncounters);
}

/** Appointments still to come: scheduled, checked in, requested or wait-listed, from now on, soonest first. */
export function upcomingAppointments(rows: Array<AppointmentRow> | undefined, now = new Date()): Array<AppointmentRow> {
  const open = ['Scheduled', 'CheckedIn', 'Requested', 'WaitList'];
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  return (rows ?? [])
    .filter((a) => open.includes(a.status) && new Date(a.start).getTime() >= today.getTime())
    .sort((a, b) => a.start.localeCompare(b.start));
}

/** Orders still to be done: active and not yet completed by the lab/pharmacy, newest first. */
export function upcomingOrders(rows: Array<OrderItem> | undefined): Array<OrderItem> {
  return (rows ?? [])
    .filter((o) => !['COMPLETED', 'DECLINED', 'EXCEPTION'].includes(o.fulfillerStatus ?? ''))
    .sort((a, b) => (b.activated ?? '').localeCompare(a.activated ?? ''));
}
