/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useCallback } from 'react';
import dayjs from 'dayjs';
import useSWR from 'swr';
import { useCurrentSWR } from './list-currency';
import { fhirBaseUrl, restBaseUrl } from '@openmrs/esm-framework';
import { openmrsFetch, useSession } from '../utils/server-text';
import { readFresh, saveAndSettle } from '../utils/settle';
import { httpStatus, serverErrorCodes, serverMessage } from '../utils/errors';
import type { SessionUserLike } from '../assistant/privileges';
import { canLookUpUserNames } from './user-names.resource';
import { PATIENT_LITE_REP, type QueueEntryRow, mapQueueEntry } from './today.resource';
import type { FhirObservation } from './fhir-types';
import { PAGE_SIZE, type PagedResult, fetchFhirPages, usePagedSWR } from './paging';
import { useTrackedSWR } from './use-tracked-swr';
import { useRevalidate } from './revalidate';
import { withinWindow } from '../utils/client-uuid';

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
  /** TASK-0052 (ADR 0014): client uuids for the visit-queue-entry link and the queue entry, kept across retries. */
  uuid?: string;
  entryUuid?: string;
}

/** Same body as esm-service-queues-app: POST /visit-queue-entry {visit, queueEntry}. */
export function buildAddToQueuePayload({ visitUuid, patientUuid, queueUuid, statusUuid: status, priorityUuid, now = new Date(), uuid, entryUuid }: AddToQueueArgs) {
  return {
    ...(uuid ? { uuid } : {}),
    visit: { uuid: visitUuid },
    queueEntry: {
      ...(entryUuid ? { uuid: entryUuid } : {}),
      status: { uuid: status },
      priority: { uuid: priorityUuid },
      queue: { uuid: queueUuid },
      patient: { uuid: patientUuid },
      startedAt: wholeSeconds(now).toISOString(), // BUG-0041: see wholeSeconds
    },
  };
}

/** Adds the patient to a queue in their active visit. Human tap only. */
// SEC[P2|AUTHZ|SEC-1189]: queue add / call in / transition / end / void (W-10, TASK-0015) rely on the server's queue privileges only (queue.* buttons are display only, SEC-0484); a void asks no reason and nothing beyond core creator/voidedBy is audited, and the board's location filter is a client query param, not a server scope; review against the persona matrix and W-20 before production
export async function addToQueue(args: AddToQueueArgs) {
  return openmrsFetch<{ uuid?: string; queueEntry?: { uuid?: string } }>(`${restBaseUrl}/visit-queue-entry`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: buildAddToQueuePayload(args),
  });
}

/**
 * Whole seconds, rounded down. BUG-0041: the queue module stores times in a DATETIME column that rounds milliseconds
 * (…53.860 -> …54), so a start sent with milliseconds can land after a "Done" sent in the same second. Flooring means
 * rounding can never move a stored time later than the moment it was sent.
 */
export function wholeSeconds(at: Date): Date {
  return new Date(Math.floor(at.getTime() / 1000) * 1000);
}

/** Moves an entry to a new status (e.g. Waiting -> In Service). The module ends the old entry and opens a new one. */
export async function transitionQueueEntry(entryUuid: string, newStatusUuid: string, now: Date = new Date()) {
  return openmrsFetch(`${restBaseUrl}/queue-entry/transition`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: { queueEntryToTransition: entryUuid, newStatus: newStatusUuid, transitionDate: wholeSeconds(now).toISOString() },
  });
}

export interface SendToQueueArgs {
  entryUuid: string;
  queueUuid: string;
  statusUuid: string;
  priorityUuid?: string;
  /** Optional one-line reason, kept on the new entry as the priority comment (queue module field). */
  comment?: string;
  now?: Date;
}

/**
 * TASK-0039 #4 hand-off ("Send to"): one queue-module transition ends the entry in this queue and opens one in the
 * next queue, keeping the visit; priority carried over or changed. Same endpoint as Call in; desktop service-queues
 * "Transition" sends the same fields.
 */
export function buildSendToQueueBody({ entryUuid, queueUuid, statusUuid: status, priorityUuid, comment, now = new Date() }: SendToQueueArgs) {
  return {
    queueEntryToTransition: entryUuid,
    newQueue: queueUuid,
    newStatus: status,
    ...(priorityUuid ? { newPriority: priorityUuid } : {}),
    ...(comment?.trim() ? { newPriorityComment: comment.trim() } : {}),
    transitionDate: wholeSeconds(now).toISOString(),
  };
}

/** Human tap only (the Send button). */
export async function sendToQueue(args: SendToQueueArgs) {
  return openmrsFetch<{ uuid?: string }>(`${restBaseUrl}/queue-entry/transition`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: buildSendToQueueBody(args),
  });
}

/**
 * TASK-0052 (ADR 0014 rule 5): a queue transition (Call in, Send to) cannot take a client id (the module mints the new
 * entry). After a lost reply the phone LOOKS before it resends: the patient's open entries, one that is not the entry
 * being moved, in the target queue (when given) with the target status, started within a few minutes of the tap. A
 * match = done (the user's tap already reached the server).
 */
export async function findTransitioned(
  patientUuid: string,
  fromEntryUuid: string,
  want: { statusUuid: string; queueUuid?: string },
  since: number,
): Promise<{ uuid: string } | undefined> {
  const { data } = await openmrsFetch<{ results?: Array<Parameters<typeof mapQueueEntry>[0]> }>(patientQueueEntriesUrl(patientUuid));
  const hit = (data?.results ?? [])
    .map(mapQueueEntry)
    .find(
      (e) =>
        e.uuid !== fromEntryUuid &&
        e.statusUuid === want.statusUuid &&
        (!want.queueUuid || e.queueUuid === want.queueUuid) &&
        withinWindow(e.startedAt, since),
    );
  return hit ? { uuid: hit.uuid } : undefined;
}

/**
 * BUG-0048: undo a mistaken hand-off. The queue module voids the new entry and re-opens the previous one
 * (`DELETE /queue-entry/transition {queueEntry}`), so the patient is back in the queue they were sent from.
 */
export async function undoQueueTransition(newEntryUuid: string) {
  return openmrsFetch(`${restBaseUrl}/queue-entry/transition`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: { queueEntry: newEntryUuid },
  });
}

/** Default next queue for a hand-off: config map first, else the first other queue. */
export function nextQueueFor(fromQueueUuid: string | undefined, queues: Array<QueueRef>, handOff: Record<string, string> = {}): QueueRef | undefined {
  const others = queues.filter((q) => q.uuid !== fromQueueUuid);
  const mapped = fromQueueUuid ? handOff[fromQueueUuid] : undefined;
  return others.find((q) => q.uuid === mapped) ?? others[0];
}

/**
 * TASK-0040 (assistant queue_transition "send"): the destination the user named ("Consultation", "doctor"…), matched
 * case-insensitively as a word inside the queue name; no match = the configured next queue (nextQueueFor).
 */
export function queueForWord(
  word: string | undefined,
  fromQueueUuid: string | undefined,
  queues: Array<QueueRef>,
  handOff: Record<string, string> = {},
): QueueRef | undefined {
  const others = queues.filter((q) => q.uuid !== fromQueueUuid);
  return queueNamed(word, others) ?? nextQueueFor(fromQueueUuid, queues, handOff);
}

/** The queue whose name contains the word (case-insensitive), or undefined (BUG-0054: Add to queue keeps its default). */
export function queueNamed(word: string | undefined, queues: Array<QueueRef>): QueueRef | undefined {
  const w = word?.trim().toLowerCase();
  return w ? queues.find((q) => q.name.toLowerCase().includes(w)) : undefined;
}

const PRIORITY_WORDS: Record<'normal' | 'urgent' | 'emergency', Array<string>> = {
  normal: ['not urgent', 'normal', 'routine'],
  urgent: ['urgent'],
  emergency: ['emergency'],
};

/**
 * TASK-0040: the assistant's priority word applied on top of the sheet's own pick, only when it is HIGHER (queue
 * priorities are listed low -> high). The assistant never lowers a priority.
 */
export function raisePriority(
  queue: QueueRef | undefined,
  picked: string | undefined,
  requested: 'normal' | 'urgent' | 'emergency' | undefined,
): string | undefined {
  if (!queue || !requested) {
    return picked;
  }
  const want = queue.priorities.find((p) => PRIORITY_WORDS[requested].includes(p.name.toLowerCase()))?.uuid;
  const at = (u: string | undefined) => queue.priorities.findIndex((p) => p.uuid === u);
  return want && at(want) > at(picked) ? want : picked;
}

/** The priority on `queue` with the same name as `name` (priorities are shared concepts across queues). */
export function priorityByName(queue: QueueRef | undefined, names: Array<string | undefined>): string | undefined {
  const want = names.filter(Boolean).map((n) => n!.toLowerCase());
  return queue?.priorities.find((p) => want.includes(p.name.toLowerCase()))?.uuid;
}

/**
 * BUG-0041: the end time the server accepts: now (whole seconds), but at least 1 s after the entry's stored start
 * (the server refuses endedAt <= startedAt). A start from a fast "Call in" can be up to 1 s ahead of the client clock.
 */
export function endTimeFor(now: Date, startedAt?: string): Date {
  const end = wholeSeconds(now);
  const start = startedAt ? new Date(startedAt).getTime() : NaN;
  return Number.isFinite(start) && end.getTime() <= start ? wholeSeconds(new Date(start + 1000)) : end;
}

/** The server's "endedAt should be after the startedAt date" refusal (400 queueEntry.endedAt.invalid). */
export function isEndBeforeStart(error: unknown): boolean {
  if (httpStatus(error) !== 400) {
    return false;
  }
  const codes = serverErrorCodes(error).join(' ');
  return /endedAt/i.test(codes) || /endedAt|after the startedAt/i.test(serverMessage(error) ?? '');
}

const postEnd = (entryUuid: string, endedAt: Date) =>
  openmrsFetch(`${restBaseUrl}/queue-entry/${entryUuid}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: { endedAt: endedAt.toISOString() },
  });

/**
 * "Done": ends the entry (removes the patient from the queue), as service-queues "Remove/Complete".
 * `startedAt` = the entry's start as listed. If the server still says the end is before the start (BUG-0041: the
 * list was stale), read the stored start once and retry once with an end 1 s after it.
 */
export function endQueueEntry(entryUuid: string, now: Date = new Date(), startedAt?: string) {
  return saveAndSettle({
    key: `queue-end|${entryUuid}`,
    post: () => endEntry(entryUuid, now, startedAt),
    read: () => readFresh<{ endedAt?: string | null }>(`${restBaseUrl}/queue-entry/${entryUuid}?v=custom:(uuid,endedAt)`),
    done: (e) => Boolean(e?.endedAt),
  });
}

async function endEntry(entryUuid: string, now: Date, startedAt?: string) {
  try {
    return await postEnd(entryUuid, endTimeFor(now, startedAt));
  } catch (e) {
    if (!isEndBeforeStart(e)) {
      throw e;
    }
    const fresh = await openmrsFetch<{ startedAt?: string }>(`${restBaseUrl}/queue-entry/${entryUuid}?v=custom:(uuid,startedAt)`);
    return postEnd(entryUuid, endTimeFor(now, fresh.data?.startedAt ?? startedAt));
  }
}

export function isQueueKey(key: unknown): boolean {
  const hit = (s: unknown) => typeof s === 'string' && s.includes('/queue-entry');
  return Array.isArray(key) ? key.some(hit) : hit(key);
}

export function useRefreshQueue() {
  const revalidate = useRevalidate(); // BUG-0415: in the background, nothing to await
  return useCallback(() => revalidate(isQueueKey), [revalidate]);
}

// ======================= TASK-0041 Lane B: day flow (nurse loop, doctor loop, queue rows) =======================

/**
 * The priority the hand-off suggests in the next queue (shared by the Send to sheet and the one-tap "Send to …"
 * after vitals): the same priority name as now (urgency is kept); Urgent instead when this visit has critical vitals
 * and Urgent ranks above what the patient has (never lowers Emergency); else the queue's first priority.
 */
export function suggestPriority(
  queue: QueueRef | undefined,
  currentPriorityName: string | undefined,
  urgentNames: Array<string> = ['Urgent'],
  suggestUrgent = false,
): string | undefined {
  if (!queue) {
    return undefined;
  }
  const keep = priorityByName(queue, [currentPriorityName]);
  const urgent = priorityByName(queue, urgentNames);
  const keepWeight = queue.priorities.findIndex((p) => p.uuid === keep);
  const urgentWeight = queue.priorities.findIndex((p) => p.uuid === urgent);
  const pick = suggestUrgent && urgent && (keep === undefined || urgentWeight > keepWeight) ? urgent : keep;
  return pick ?? queue.priorities[0]?.uuid;
}

/** #7: the queue each user last looked at, per user on this device (a doctor lands on Consultation, a nurse on Triage). */
export const lastQueueKey = (userUuid: string) => `agenticmrs.queue.last.${userUuid}`;

export function readLastQueue(userUuid: string | undefined): string | undefined {
  if (!userUuid) {
    return undefined;
  }
  try {
    return window.localStorage.getItem(lastQueueKey(userUuid)) || undefined;
  } catch {
    return undefined; // private mode / storage off: fall back to config default
  }
}

export function writeLastQueue(userUuid: string | undefined, queueUuid: string | undefined) {
  if (!userUuid || !queueUuid) {
    return;
  }
  try {
    window.localStorage.setItem(lastQueueKey(userUuid), queueUuid);
  } catch {
    // not stored: the queue still works, it just opens on the default next time
  }
}

/**
 * BUG-0085: the queue a user lands on before they have picked one on this device: the first rule (config order) that
 * names one of the user's roles and a queue at this location (by uuid, or by name ignoring case). Display only.
 */
export function roleDefaultQueue(
  queues: Array<Pick<QueueRef, 'uuid' | 'name'>> | undefined,
  roleNames: Array<string>,
  rules: Array<{ roles?: Array<string>; queue?: string }> | undefined,
): string | undefined {
  if (!queues?.length || !rules?.length || !roleNames.length) {
    return undefined;
  }
  const mine = new Set(roleNames.map((r) => r.trim().toLowerCase()));
  for (const rule of rules) {
    if (!rule?.queue || !(rule.roles ?? []).some((r) => mine.has(r.trim().toLowerCase()))) {
      continue;
    }
    const want = rule.queue.trim().toLowerCase();
    const hit = queues.find((q) => q.uuid === rule.queue) ?? queues.find((q) => q.name?.trim().toLowerCase() === want);
    if (hit) {
      return hit.uuid;
    }
  }
  return undefined;
}

/** Queue board row: the entry plus who created it (Call in creates the in-service entry, so creator = who called in). */
export interface QueueBoardRow extends QueueEntryRow {
  createdBy?: { uuid: string; username?: string };
}

type RestBoardEntry = Parameters<typeof mapQueueEntry>[0] & { auditInfo?: { creator?: { uuid?: string; display?: string } | null } };

export const queueBoardUrl = (location?: string) =>
  `${restBaseUrl}/queue-entry?isEnded=false${location ? `&location=${encodeURIComponent(location)}` : ''}&limit=${PAGE_SIZE}&totalCount=true&v=custom:(uuid,startedAt,sortWeight,status:(uuid,display),priority:(uuid,display),queue:(uuid,display),visit:(uuid),${PATIENT_LITE_REP},auditInfo:(creator:(uuid,display)))`;

export function mapBoardEntry(q: RestBoardEntry): QueueBoardRow {
  const c = q.auditInfo?.creator;
  return { ...mapQueueEntry(q), createdBy: c?.uuid ? { uuid: c.uuid, username: c.display } : undefined };
}

/** The Queue screen's list: the same open entries as Today, plus the creator (for "with …" and Mine / All). */
export function useQueueBoard({ location, maxPages = 5 }: { location?: string; maxPages?: number } = {}): PagedResult<Array<QueueBoardRow>> {
  return usePagedSWR<RestBoardEntry, Array<QueueBoardRow>>(queueBoardUrl(location), 'rest', maxPages, (rows) => rows.map(mapBoardEntry));
}

/** Person names of the users who called patients in (few distinct users; one small read each, cached). */
export function useUserNames(userUuids: Array<string>) {
  const key = [...new Set(userUuids)].sort().join(',');
  // TASK-0057 (SEC-1220): no "Get Users" = no lookups; the row says "with staff" without a name
  const allowed = canLookUpUserNames(useSession()?.user as SessionUserLike | undefined);
  return useSWR<Record<string, string>>(allowed && key ? ['amrs-user-names', key] : null, async () => {
    const out: Record<string, string> = {};
    await Promise.all(
      key.split(',').map(async (u) => {
        try {
          const res = await openmrsFetch<{ person?: { display?: string } }>(`${restBaseUrl}/user/${u}?v=custom:(uuid,person:(display))`);
          if (res.data?.person?.display) {
            out[u] = res.data.person.display;
          }
        } catch {
          // no name: the row says "with staff" without a name
        }
      }),
    );
    return out;
  });
}

export type QueueVitalKey = 'systolicBloodPressure' | 'diastolicBloodPressure' | 'pulse' | 'temperature' | 'respiratoryRate' | 'oxygenSaturation';
export const QUEUE_VITAL_KEYS: Array<QueueVitalKey> = ['systolicBloodPressure', 'diastolicBloodPressure', 'pulse', 'temperature', 'respiratoryRate', 'oxygenSaturation'];

/** #11: what the next person needs on a queue row: when vitals were last taken today and which values were critical. */
export interface QueueVitalsFact {
  at: string;
  critical: Array<{ key: QueueVitalKey; value: number }>;
}

/** Newest reading per patient (today), and the critical ones among the newest value of each vital. */
export function foldQueueVitals(
  items: Array<FhirObservation & { subject?: { reference?: string } }>,
  conceptToKey: Record<string, QueueVitalKey>,
  criticalCodes: Array<string>,
): Record<string, QueueVitalsFact> {
  const sorted = [...items].sort((a, b) => (b.effectiveDateTime ?? '').localeCompare(a.effectiveDateTime ?? ''));
  const out: Record<string, QueueVitalsFact> = {};
  const seen = new Set<string>();
  for (const o of sorted) {
    const uuid = o.subject?.reference?.split('/').pop();
    const key = conceptToKey[o.code?.coding?.find((c) => !c.system)?.code ?? o.code?.coding?.[0]?.code ?? ''];
    if (!uuid || !key || !o.effectiveDateTime) {
      continue;
    }
    out[uuid] ??= { at: o.effectiveDateTime, critical: [] };
    if (seen.has(`${uuid}:${key}`)) {
      continue;
    }
    seen.add(`${uuid}:${key}`);
    const code = o.interpretation?.[0]?.coding?.[0]?.code;
    const value = o.valueQuantity?.value;
    if (code && criticalCodes.includes(code) && typeof value === 'number') {
      out[uuid].critical.push({ key, value });
    }
  }
  for (const f of Object.values(out)) {
    f.critical.sort((a, b) => QUEUE_VITAL_KEYS.indexOf(a.key) - QUEUE_VITAL_KEYS.indexOf(b.key));
  }
  return out;
}

export const queueVitalsUrl = (uuids: Array<string>, codes: Array<string>, since: Date) =>
  `${fhirBaseUrl}/Observation?patient=${uuids.join(',')}&code=${codes.join(',')}&date=ge${encodeURIComponent(since.toISOString())}&_sort=-date&_count=${PAGE_SIZE}&_summary=data`;

/** One FHIR search per 50 queue patients (fhir2 accepts patient=a,b,c), vitals since local midnight. No N+1. */
export function useQueueVitals(
  patientUuids: Array<string>,
  concepts: Partial<Record<QueueVitalKey, string>>,
  criticalCodes: Array<string>,
  now: Date = new Date(),
) {
  const uuids = [...new Set(patientUuids)].sort();
  const conceptToKey = Object.fromEntries(
    QUEUE_VITAL_KEYS.filter((k) => concepts[k]).map((k) => [concepts[k]!, k]),
  ) as Record<string, QueueVitalKey>;
  const codes = Object.keys(conceptToKey);
  const since = dayjs(now).startOf('day').toDate();
  const key = uuids.length && codes.length ? ['amrs-queue-vitals', uuids.join(','), codes.join(','), since.toISOString()] : null;
  return useCurrentSWR<Record<string, QueueVitalsFact>>(
    key,
    async () => {
      const items: Array<FhirObservation & { subject?: { reference?: string } }> = [];
      for (let i = 0; i < uuids.length; i += 50) {
        const { items: page } = await fetchFhirPages<FhirObservation & { subject?: { reference?: string } }>(
          queueVitalsUrl(uuids.slice(i, i + 50), codes, since),
          3,
        );
        items.push(...page);
      }
      return foldQueueVitals(items, conceptToKey, criticalCodes);
    },
    { shouldRetryOnError: false },
  );
}

/**
 * #7 Finish visit: after the visit stops, end any of this visit's queue entries that are still open. The queue module
 * on this server already ends them when the visit stops (checked live 2026-12-10: endedAt = the visit's stop time, no
 * phone write), so this is a safety net for module versions / entries without a visit link. Returns how many failed.
 */
export async function endVisitQueueEntries(patientUuid: string, visitUuid: string | undefined, now: Date = new Date()): Promise<{ ended: number; failed: number }> {
  const res = await openmrsFetch<{ results?: Array<Parameters<typeof mapQueueEntry>[0]> }>(patientQueueEntriesUrl(patientUuid));
  const open = (res.data?.results ?? []).map(mapQueueEntry).filter((e) => !visitUuid || !e.visitUuid || e.visitUuid === visitUuid);
  let failed = 0;
  for (const e of open) {
    try {
      await endQueueEntry(e.uuid, now, e.startedAt);
    } catch {
      failed++;
    }
  }
  return { ended: open.length - failed, failed };
}
