/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useCallback } from 'react';
import useSWR from 'swr';
import { restBaseUrl } from '@openmrs/esm-framework';
import { ending } from './list-currency';
import { openmrsFetch } from '../utils/server-text';
import { httpStatus } from '../utils/errors';
import { unknownOutcome } from '../utils/client-uuid';
import { useTrackedSWR, type TrackedResult } from './use-tracked-swr';
import { useRevalidate } from './revalidate';

// TASK-0059: admin "Manage queues" (create, edit, retire) with the queue module's own REST resource, the same calls as
// the desktop service-queues "Add queue" form. Checked live 2026-12-18 (queue module on core 2.9.0-SNAPSHOT):
// - POST /queue {uuid, name, description, service: <concept uuid>, location: <location uuid>} -> 201, the client uuid is
//   kept; the same uuid again -> 500 "Duplicate entry … for key 'uuid'" (ADR 0014 duplicate-uuid: read back by uuid).
// - POST /queue/{uuid} {name, description, service, location} -> 200 (update; "" clears the description). A retry
//   resends the same values: harmless.
// - DELETE /queue/{uuid}?reason=… -> 204, soft retire (retired=1, the reason kept). Afterwards GET /queue/{uuid} and a
//   second DELETE answer 404, and /queue lists no longer show it (includeAll too).
// - The server accepts a second queue with the same name at the same location, so the phone checks names itself.
// - Services = the members of the concept set named by the global property queue.serviceConceptSetName (a concept
//   uuid on this stack, a concept name on some others). There is no /queue-service resource on this module version.

export const SERVICE_SET_PROPERTY = 'queue.serviceConceptSetName';
export const RETIRE_REASON = 'Retired on the phone (Manage queues)';

export interface QueueService {
  uuid: string;
  name: string;
}

export interface AdminQueue {
  uuid: string;
  name: string;
  description?: string;
  locationUuid?: string;
  locationName?: string;
  serviceUuid?: string;
  serviceName?: string;
}

interface RestAdminQueue {
  uuid: string;
  name?: string;
  display?: string;
  description?: string | null;
  retired?: boolean;
  location?: { uuid?: string; display?: string } | null;
  service?: { uuid?: string; display?: string } | null;
}

/** Every queue (all locations), with what Manage queues shows. Contains `/queue?` so isQueuesKey refreshes it too. */
export const adminQueuesUrl = `${restBaseUrl}/queue?v=custom:(uuid,name,display,description,retired,location:(uuid,display),service:(uuid,display))`;

export function mapAdminQueues(raw: { results?: Array<RestAdminQueue> } | undefined): Array<AdminQueue> {
  return (raw?.results ?? [])
    .filter((q) => !q.retired)
    .map((q) => ({
      uuid: q.uuid,
      name: q.name ?? q.display ?? '',
      description: q.description?.trim() || undefined,
      locationUuid: q.location?.uuid,
      locationName: q.location?.display,
      serviceUuid: q.service?.uuid,
      serviceName: q.service?.display,
    }))
    .sort((a, b) => (a.locationName ?? '').localeCompare(b.locationName ?? '') || a.name.localeCompare(b.name));
}

export function useAdminQueues(enabled = true) {
  return useTrackedSWR<{ results: Array<RestAdminQueue> }, Array<AdminQueue>>(enabled ? adminQueuesUrl : null, mapAdminQueues);
}

/**
 * Any queue LIST key (the Queue board's chips, Add to queue, Send to, Manage queues): `/queue?…`, not `/queue-entry`.
 * Revalidating these after a create / edit / retire makes the change show everywhere with no reload.
 */
export function isQueuesKey(key: unknown): boolean {
  const hit = (s: unknown) => typeof s === 'string' && s.includes(`${restBaseUrl}/queue?`);
  return Array.isArray(key) ? key.some(hit) : hit(key);
}

export function useRefreshQueueLists() {
  const revalidate = useRevalidate(); // BUG-0415: in the background, nothing to await
  return useCallback(() => revalidate(isQueuesKey), [revalidate]);
}

// ---------------- services (the queue module's service concept set) ----------------

const UUID_LIKE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SET_REP = 'custom:(uuid,display,setMembers:(uuid,display,retired))';

export const serviceSettingUrl = `${restBaseUrl}/systemsetting?q=${encodeURIComponent(SERVICE_SET_PROPERTY)}&v=custom:(property,value)`;

interface RestConceptSet {
  uuid?: string;
  display?: string;
  setMembers?: Array<{ uuid: string; display?: string; retired?: boolean }>;
}

export function mapServiceSet(set: RestConceptSet | undefined): Array<QueueService> {
  return (set?.setMembers ?? [])
    .filter((m) => !m.retired && m.display)
    .map((m) => ({ uuid: m.uuid, name: m.display! }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The services a queue can offer: the set named by queue.serviceConceptSetName (uuid, or a concept name matched
 * exactly, ignoring case). No setting, or a set that is not there = [] (the sheet says to ask the system admin).
 */
export async function fetchQueueServices(): Promise<Array<QueueService>> {
  const gp = await openmrsFetch<{ results?: Array<{ property?: string; value?: string | null }> }>(serviceSettingUrl);
  const value = gp.data?.results?.find((r) => r.property === SERVICE_SET_PROPERTY)?.value?.trim();
  if (!value) {
    return [];
  }
  if (UUID_LIKE.test(value)) {
    try {
      const set = await openmrsFetch<RestConceptSet>(`${restBaseUrl}/concept/${value}?v=${SET_REP}`);
      return mapServiceSet(set.data);
    } catch (e) {
      if (httpStatus(e) === 404) {
        return [];
      }
      throw e;
    }
  }
  const found = await openmrsFetch<{ results?: Array<RestConceptSet> }>(`${restBaseUrl}/concept?q=${encodeURIComponent(value)}&v=${SET_REP}`);
  const want = value.toLowerCase();
  return mapServiceSet(found.data?.results?.find((c) => c.display?.toLowerCase() === want));
}

export function useQueueServices(enabled = true): Pick<TrackedResult<Array<QueueService>>, 'data' | 'error' | 'retry'> {
  const { data, error, mutate } = useSWR<Array<QueueService>, Error>(enabled ? ['amrs-queue-services'] : null, fetchQueueServices, {
    shouldRetryOnError: false,
  });
  const retry = useCallback(() => {
    void mutate();
  }, [mutate]);
  return { data, error, retry };
}

// ---------------- open entries (a queue with patients in it is not retired) ----------------

export const queueOpenCountUrl = (queueUuid: string) =>
  `${restBaseUrl}/queue-entry?queue=${encodeURIComponent(queueUuid)}&isEnded=false&limit=1&totalCount=true&v=custom:(uuid)`;

/** How many patients are still in this queue (open entries). Contains `/queue-entry`, so queue writes refresh it. */
export function useQueueOpenCount(queueUuid: string | undefined) {
  return useTrackedSWR<{ totalCount?: number; results?: Array<unknown> }, number>(
    queueUuid ? queueOpenCountUrl(queueUuid) : null,
    (raw) => raw?.totalCount ?? raw?.results?.length ?? 0,
  );
}

// ---------------- writes (human tap only) ----------------

export interface QueueDraft {
  name: string;
  description?: string;
  serviceUuid: string;
  locationUuid: string;
}

/** Body for create (with the client uuid) and update (without). An empty description is sent as "" only on update. */
export function buildQueueBody(d: QueueDraft, opts: { uuid?: string } = {}) {
  const description = d.description?.trim() ?? '';
  return {
    ...(opts.uuid ? { uuid: opts.uuid } : {}),
    name: d.name.trim(),
    ...(description || !opts.uuid ? { description } : {}),
    service: d.serviceUuid,
    location: d.locationUuid,
  };
}

const QUEUE_REP = 'custom:(uuid,name,description,retired,location:(uuid,display),service:(uuid,display))';

// SEC[P3|AUTHZ|SEC-1320]: Manage queues (create / edit / retire) is shown by queue.create / queue.edit / queue.retire (persona matrix + "Manage Queues" in button-privileges.ts), display only; the server's Manage Queues privilege is the real check. While SEC-1271 is open every non-admin role holds Privilege Level: High, so a nurse or clerk session can change queues over REST, and until TASK-0060 sets those ids to 0 for non-admin personas they also see the buttons. Retire sends a fixed reason; nothing beyond the server's creator / changedBy / retiredBy is audited. Review with the persona matrix before production
export async function createQueue(d: QueueDraft, uuid: string) {
  return openmrsFetch<RestAdminQueue>(`${restBaseUrl}/queue?v=${QUEUE_REP}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: buildQueueBody(d, { uuid }),
  });
}

/** ADR 0014 read-back: the queue by uuid (a retired or missing queue answers 404). */
export async function verifyQueue(uuid: string): Promise<RestAdminQueue> {
  const res = await openmrsFetch<RestAdminQueue>(`${restBaseUrl}/queue/${uuid}?v=${QUEUE_REP}`);
  return res.data;
}

export async function updateQueue(uuid: string, d: QueueDraft) {
  return openmrsFetch<RestAdminQueue>(`${restBaseUrl}/queue/${uuid}?v=${QUEUE_REP}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: buildQueueBody(d),
  });
}

/**
 * Retire (soft: the queue module keeps the row, history stays). `already` = it was retired before this tap reached the
 * server (a lost first reply: the retry or the read-back answers 404). A lost reply with the queue still readable
 * rethrows the original error (not retired: the user may tap Retire again, which is harmless).
 */
export async function retireQueue(uuid: string, reason = RETIRE_REASON): Promise<'retired' | 'already'> {
  try {
    await ending(uuid, openmrsFetch(`${restBaseUrl}/queue/${uuid}?reason=${encodeURIComponent(reason)}`, { method: 'DELETE' }));
    return 'retired';
  } catch (e) {
    if (httpStatus(e) === 404) {
      return 'already';
    }
    if (unknownOutcome(e) !== 'transport') {
      throw e;
    }
    try {
      await verifyQueue(uuid);
    } catch (v) {
      if (httpStatus(v) === 404) {
        return 'retired';
      }
    }
    throw e;
  }
}

// ---------------- checks the server does not make ----------------

const norm = (s: string | undefined) => (s ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * Another open queue at the same location with the same name (case and spaces ignored), or undefined. The server
 * accepts duplicates; two "Triage" chips at one location would split the waiting list.
 */
// SEC[P4|INPUT|SEC-1321]: the duplicate-name check and the "patients still in this queue" retire guard run on the phone only; the queue module accepts a duplicate name at a location (seen live 2026-12-18) and was not tested for retiring a queue that still has open entries. Add both as server-side validators (queue module / Initializer) if queues are managed from more than this screen
export function sameNameQueue(queues: Array<AdminQueue>, name: string, locationUuid: string | undefined, exceptUuid?: string): AdminQueue | undefined {
  const want = norm(name);
  if (!want || !locationUuid) {
    return undefined;
  }
  return queues.find((q) => q.uuid !== exceptUuid && q.locationUuid === locationUuid && norm(q.name) === want);
}
