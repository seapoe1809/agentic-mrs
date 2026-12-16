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
import { omrsDate } from './today.resource';
import { useTrackedSWR } from './use-tracked-swr';
import dayjs from 'dayjs';

// Start / end a visit from the phone (W-08, connections C-086/C-087). Same REST calls as the O3 visit form:
// POST /visit to start, POST /visit/{uuid} {stopDatetime} to end. Called ONLY from a button handler after a
// human tap (and a confirm for ending). The assistant calls them only from the screen it opens (Start visit / End visit), never directly
// handlers (TASK-0018), one write per tap.

export interface VisitType {
  uuid: string;
  name: string;
}

export const visitTypesUrl = () => `${restBaseUrl}/visittype?v=custom:(uuid,display,retired)`;

export function mapVisitTypes(raw: { results?: Array<{ uuid: string; display: string; retired?: boolean }> } | undefined): Array<VisitType> {
  return (raw?.results ?? []).filter((v) => !v.retired).map((v) => ({ uuid: v.uuid, name: v.display }));
}

export function useVisitTypes() {
  return useTrackedSWR<{ results: Array<{ uuid: string; display: string; retired?: boolean }> }, Array<VisitType>>(visitTypesUrl(), mapVisitTypes);
}

/** Does this SWR key show visits (string keys and our paged array keys)? */
export function isVisitKey(key: unknown, patientUuid?: string): boolean {
  const hit = (s: unknown) => typeof s === 'string' && (s.includes('/visit?') || s.includes('amrs-visit-history') || (patientUuid ? s.includes(patientUuid) : false));
  return Array.isArray(key) ? key.some(hit) : hit(key);
}

/**
 * Revalidate every cached visit list/record after a write. Must use the mutate bound to the SWR provider O3 gives
 * this module (openmrsComponentDecorator): the global `mutate` from 'swr' targets a different cache.
 */
export function useRefreshVisits() {
  const { mutate } = useSWRConfig();
  return useCallback((patientUuid?: string) => (mutate as ScopedMutator)((key) => isVisitKey(key, patientUuid)), [mutate]);
}

export interface StartVisitArgs {
  patientUuid: string;
  visitTypeUuid: string;
  locationUuid: string;
  now?: Date;
  /** TASK-0052: client uuid, minted when the sheet opens and kept across retries (ADR 0014). */
  uuid?: string;
}

export function buildStartVisitPayload({ patientUuid, visitTypeUuid, locationUuid, now = new Date(), uuid }: StartVisitArgs) {
  return {
    ...(uuid ? { uuid } : {}),
    patient: patientUuid,
    visitType: visitTypeUuid,
    location: locationUuid,
    startDatetime: omrsDate(dayjs(now)),
  };
}

/** Starts a visit. Human tap only (W-08). */
// SEC[P3|AUDIT|SEC-0152]: visit start/end from the phone relies on the server's visit creator/changedBy fields only; no separate record of which device/screen started or ended it (needs the audit-log decision, W-20)
export async function startVisit(args: StartVisitArgs, signal?: AbortSignal) {
  const res = await openmrsFetch<{ uuid: string }>(`${restBaseUrl}/visit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: buildStartVisitPayload(args),
    signal,
  });
  return res.data;
}

/** Undo of a visit just started by mistake (assistant Undo, human tap): voids it (DELETE without purge). */
export async function voidVisit(visitUuid: string) {
  return openmrsFetch(`${restBaseUrl}/visit/${visitUuid}`, { method: 'DELETE' });
}

/** Undo of "end visit" (assistant Undo, human tap): reopens it by clearing stopDatetime. */
export async function reopenVisit(visitUuid: string) {
  return openmrsFetch(`${restBaseUrl}/visit/${visitUuid}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: { stopDatetime: null },
  });
}

/** Ends a visit (sets stopDatetime). Human tap + confirm only (W-08). */
export async function endVisit(visitUuid: string, now: Date = new Date(), signal?: AbortSignal) {
  const res = await openmrsFetch(`${restBaseUrl}/visit/${visitUuid}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: { stopDatetime: omrsDate(dayjs(now)) },
    signal,
  });
  return res;
}

// ---------------- TASK-0041 #7: Finish visit checklist ----------------

/**
 * What the clinician usually closes a visit with, read from the visit itself in one request: a note (Visit Note
 * encounter), visit diagnoses (encounter diagnoses), a prescription (drug orders placed in the visit). Plus the
 * patient's next appointment (follow-up), read separately. Shown as a reminder: the list never blocks finishing.
 */
export interface VisitChecklist {
  notes: number;
  diagnoses: number;
  prescriptions: number;
}

export interface RestVisitForChecklist {
  uuid?: string;
  encounters?: Array<{
    voided?: boolean;
    encounterType?: { uuid?: string };
    diagnoses?: Array<{ voided?: boolean }>;
    orders?: Array<{ voided?: boolean; action?: string; orderType?: { uuid?: string } }>;
  }>;
}

export const visitChecklistUrl = (visitUuid: string) =>
  `${restBaseUrl}/visit/${visitUuid}?v=custom:(uuid,encounters:(uuid,voided,encounterType:(uuid),diagnoses:(uuid,voided),orders:(uuid,voided,action,orderType:(uuid))))`;

export function mapVisitChecklist(raw: RestVisitForChecklist | undefined, noteTypeUuids: Array<string>, drugOrderTypeUuid?: string): VisitChecklist {
  const encounters = (raw?.encounters ?? []).filter((e) => !e.voided);
  return {
    notes: encounters.filter((e) => e.encounterType?.uuid && noteTypeUuids.includes(e.encounterType.uuid)).length,
    diagnoses: encounters.reduce((n, e) => n + (e.diagnoses ?? []).filter((d) => !d.voided).length, 0),
    prescriptions: encounters.reduce(
      (n, e) =>
        n +
        (e.orders ?? []).filter(
          (o) => !o.voided && o.action !== 'DISCONTINUE' && (!drugOrderTypeUuid || o.orderType?.uuid === drugOrderTypeUuid),
        ).length,
      0,
    ),
  };
}

export function useVisitChecklist(visitUuid: string | undefined, noteTypeUuids: Array<string>, drugOrderTypeUuid?: string) {
  return useTrackedSWR<RestVisitForChecklist, VisitChecklist>(visitUuid ? visitChecklistUrl(visitUuid) : null, (raw) =>
    mapVisitChecklist(raw, noteTypeUuids, drugOrderTypeUuid),
  );
}
