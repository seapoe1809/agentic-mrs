/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useCallback } from 'react';
import { type ScopedMutator, useSWRConfig } from 'swr';
import { restBaseUrl } from '@openmrs/esm-framework';
import { openmrsFetch } from '../utils/server-text';
import { type QueueEntryRow, mapQueueEntry } from './today.resource';
import { useTrackedSWR } from './use-tracked-swr';

// Queue check-in and status changes (W-10, connections C-084/C-085), the same queue module REST calls as
// @openmrs/esm-service-queues-app. Order = the backend's: sortWeight (the queue module derives it from priority)
// highest first, then longest wait. The phone never ranks patients itself. Writes run only from a button handler
// after a human tap.

export interface QueueRef {
  uuid: string;
  name: string;
  locationUuid?: string;
  statuses: Array<{ uuid: string; name: string }>;
  priorities: Array<{ uuid: string; name: string }>;
}

export interface RestQueue {
  uuid: string;
  display: string;
  retired?: boolean;
  location?: { uuid?: string };
  allowedStatuses?: Array<{ uuid: string; display: string }>;
  allowedPriorities?: Array<{ uuid: string; display: string }>;
}

export const queuesUrl = (location?: string) =>
  `${restBaseUrl}/queue?${location ? `location=${encodeURIComponent(location)}&` : ''}v=custom:(uuid,display,retired,location:(uuid),allowedStatuses:(uuid,display),allowedPriorities:(uuid,display))`;

export function mapQueues(raw: { results?: Array<RestQueue> } | undefined): Array<QueueRef> {
  return (raw?.results ?? [])
    .filter((q) => !q.retired)
    .map((q) => ({
      uuid: q.uuid,
      name: q.display,
      locationUuid: q.location?.uuid,
      statuses: (q.allowedStatuses ?? []).map((s) => ({ uuid: s.uuid, name: s.display })),
      priorities: (q.allowedPriorities ?? []).map((s) => ({ uuid: s.uuid, name: s.display })),
    }));
}

/** Queues at a location (all queues when no location). */
export function useQueues(location?: string) {
  return useTrackedSWR<{ results: Array<RestQueue> }, Array<QueueRef>>(queuesUrl(location), mapQueues);
}

/** Status uuid on a queue by one of the configured names (queueStatus.waiting / .consult), case-insensitive. */
export function statusUuid(queue: QueueRef | undefined, names: Array<string>): string | undefined {
  const want = names.map((n) => n.toLowerCase());
  return queue?.statuses.find((s) => want.includes(s.name.toLowerCase()))?.uuid;
}

/** Backend order: sortWeight high -> low, then waiting longest first. */
export function backendOrder(rows: Array<QueueEntryRow>): Array<QueueEntryRow> {
  return [...rows].sort((a, b) => (b.sortWeight ?? 0) - (a.sortWeight ?? 0) || (a.startedAt ?? '').localeCompare(b.startedAt ?? ''));
}

/** This patient's open queue entries (summary: "Waiting · Triage", and whether "Add to queue" makes sense). */
export const patientQueueEntriesUrl = (patientUuid: string) =>
  `${restBaseUrl}/queue-entry?isEnded=false&patient=${patientUuid}&v=custom:(uuid,startedAt,sortWeight,status:(uuid,display),priority:(uuid,display),queue:(uuid,display),visit:(uuid),patient:(uuid,display))`;

export function usePatientQueueEntries(patientUuid: string) {
  return useTrackedSWR<{ results: Array<Parameters<typeof mapQueueEntry>[0]> }, Array<QueueEntryRow>>(
    patientUuid ? patientQueueEntriesUrl(patientUuid) : null,
    (raw) => (raw?.results ?? []).map(mapQueueEntry),
  );
}

export interface AddToQueueArgs {
  visitUuid: string;
  patientUuid: string;
  queueUuid: string;
  statusUuid: string;
  priorityUuid: string;
  now?: Date;
}

/** Same body as esm-service-queues-app: POST /visit-queue-entry {visit, queueEntry}. */
export function buildAddToQueuePayload({ visitUuid, patientUuid, queueUuid, statusUuid: status, priorityUuid, now = new Date() }: AddToQueueArgs) {
  return {
    visit: { uuid: visitUuid },
    queueEntry: {
      status: { uuid: status },
      priority: { uuid: priorityUuid },
      queue: { uuid: queueUuid },
      patient: { uuid: patientUuid },
      startedAt: now.toISOString(),
    },
  };
}

/** Adds the patient to a queue in their active visit. Human tap only. */
export async function addToQueue(args: AddToQueueArgs) {
  return openmrsFetch<{ uuid?: string; queueEntry?: { uuid?: string } }>(`${restBaseUrl}/visit-queue-entry`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: buildAddToQueuePayload(args),
  });
}

/** Moves an entry to a new status (e.g. Waiting -> In Service). The module ends the old entry and opens a new one. */
export async function transitionQueueEntry(entryUuid: string, newStatusUuid: string, now: Date = new Date()) {
  return openmrsFetch(`${restBaseUrl}/queue-entry/transition`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: { queueEntryToTransition: entryUuid, newStatus: newStatusUuid, transitionDate: now.toISOString() },
  });
}

/** "Done": ends the entry (removes the patient from the queue), as service-queues "Remove/Complete". */
export async function endQueueEntry(entryUuid: string, now: Date = new Date()) {
  return openmrsFetch(`${restBaseUrl}/queue-entry/${entryUuid}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: { endedAt: now.toISOString() },
  });
}

/** Undo of "add to queue" (assistant Undo, human tap): voids the new entry, as service-queues "Remove patient". */
export async function voidQueueEntry(entryUuid: string) {
  return openmrsFetch(`${restBaseUrl}/queue-entry/${entryUuid}`, { method: 'DELETE' });
}

export function isQueueKey(key: unknown): boolean {
  const hit = (s: unknown) => typeof s === 'string' && s.includes('/queue-entry');
  return Array.isArray(key) ? key.some(hit) : hit(key);
}

export function useRefreshQueue() {
  const { mutate } = useSWRConfig();
  return useCallback(() => (mutate as ScopedMutator)((key) => isQueueKey(key)), [mutate]);
}
