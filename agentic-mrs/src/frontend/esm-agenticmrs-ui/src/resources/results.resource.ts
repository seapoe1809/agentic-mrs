/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { restBaseUrl } from '@openmrs/esm-framework';
import { ending } from './list-currency';
import { openmrsFetch } from '../utils/server-text';
import { useTrackedSWR } from './use-tracked-swr';
import type { CriticalItem } from './patient-summary.resource';

// TASK-0039 #5: critical results close the loop. One row per test on the safety fold (newest critical value, how many
// criticals in the window, the newest later repeat), and an Acknowledge step stored by the agenticmrsepisodes module
// (schema handoff in TASK-0039: GET agenticmrs/criticalresult, POST agenticmrs/criticalresultack). The Joint Commission
// NPSG.02.03.01 asks for documented, timely action on critical results; acknowledging records who and when (server
// time, logged-in user) and what was done. A later normal result never closes a critical by itself.

/** One test on the safety fold: the newest critical value, the other criticals of the same test, the later repeat. */
export interface CriticalTestRow extends CriticalItem {
  /** Every critical obs of this test in the window (newest first), including this one (all are acknowledged together). */
  obsIds: Array<string>;
}

export function oneRowPerTest(items: Array<CriticalItem>): Array<CriticalTestRow> {
  const byTest = new Map<string, Array<CriticalItem>>();
  for (const o of items) {
    const key = o.conceptUuid || o.name;
    byTest.set(key, [...(byTest.get(key) ?? []), o]);
  }
  return Array.from(byTest.values())
    .map((list) => {
      const sorted = [...list].sort((a, b) => (b.effective ?? '').localeCompare(a.effective ?? ''));
      const head = sorted[0];
      // the newest later result of the test after its NEWEST critical (an earlier critical's "later" may be this one)
      const later = head.later;
      return { ...head, ...(later ? { later } : {}), obsIds: sorted.map((x) => x.id) };
    })
    .sort((a, b) => (b.effective ?? '').localeCompare(a.effective ?? ''));
}

export type AckAction = 'REVIEWED' | 'ACTION_TAKEN' | 'PATIENT_INFORMED' | 'NO_ACTION_NEEDED';
export const ACK_ACTIONS: ReadonlyArray<AckAction> = [
  'REVIEWED',
  'ACTION_TAKEN',
  'PATIENT_INFORMED',
  'NO_ACTION_NEEDED',
];

export interface CriticalAck {
  uuid: string;
  /** Who acknowledged: the person's name (TASK-0040: `acknowledgedBy.person.display`), else the server's user display. */
  by?: string;
  at?: string;
  action?: AckAction;
  note?: string;
}

interface RawCriticalRow {
  uuid: string;
  acknowledged?: boolean;
  acknowledgements?: Array<{
    uuid: string;
    acknowledgedBy?: { uuid?: string; display?: string; person?: { uuid?: string; display?: string } | null } | null;
    dateAcknowledged?: string;
    action?: string;
    note?: string | null;
  }>;
}

/** obs uuid -> its active acknowledgements (empty = not acknowledged). */
export type AckMap = Record<string, Array<CriticalAck>>;

/**
 * BUG-0049 / TASK-0040: the module now sends the acknowledger's person name (`acknowledgedBy.person.display`), so the
 * chart shows "by Test Physician Persona", not the login. An older module (no `person`) keeps the user display.
 */
export function mapAcks(raw: { results?: Array<RawCriticalRow> } | undefined): AckMap {
  const out: AckMap = {};
  for (const r of raw?.results ?? []) {
    out[r.uuid] = (r.acknowledgements ?? []).map((a) => {
      const person = a.acknowledgedBy?.person?.display?.trim();
      const by = person || a.acknowledgedBy?.display?.replace(/^.*?\s-\s/, '');
      return {
        uuid: a.uuid,
        ...(by ? { by } : {}),
        at: a.dateAcknowledged,
        action: ACK_ACTIONS.find((x) => x === a.action),
        ...(a.note ? { note: a.note } : {}),
      };
    });
  }
  return out;
}

/** Base path of the ack resources (config criticalAck.path, default "agenticmrs"). */
export const ackBase = (path: string | undefined) =>
  `${restBaseUrl}/${(path || 'agenticmrs').replace(/^\/+|\/+$/g, '')}`;

/**
 * Acknowledgements of the patient's critical results (any age, any status). An error (module not deployed: 404) means
 * the Acknowledge step is not available: the fold works as before (critical results stay for the window).
 */
export function useCriticalAcks(patientUuid: string, path: string | undefined) {
  return useTrackedSWR<{ results?: Array<RawCriticalRow> }, AckMap>(criticalAcksUrl(patientUuid, path), mapAcks);
}

/**
 * The acknowledgements read (also the SWR key). VERIFY12 / BUG-0106: it decides whether a critical result is still in
 * the safety strip, so the summary starts it with its safety reads (high), not with the deferred ones.
 */
export function criticalAcksUrl(patientUuid: string, path: string | undefined): string | null {
  return patientUuid
    ? `${ackBase(path)}/criticalresult?patient=${encodeURIComponent(patientUuid)}&status=all&windowHours=0&v=default`
    : null;
}

/**
 * Acknowledge the critical obs of one test (one human tap: "Acknowledge" in the sheet). One POST per obs; the server
 * takes who and when from the session. Idempotent per obs + user on the server.
 */
// SEC[P2|PHI-ACCESS|SEC-0980]: the acknowledgement note is clinical free text (PHI) stored by the agenticmrsepisodes module; any user with "Get Observations" can read every acknowledgement of a patient they can open. Review read/write privileges with the persona matrix before production
export async function acknowledgeCritical(
  path: string | undefined,
  obsIds: Array<string>,
  action: AckAction,
  note?: string,
) {
  const created: Array<string> = [];
  for (const obs of obsIds) {
    const res = await ending(obs, openmrsFetch<{ uuid?: string }>(`${ackBase(path)}/criticalresultack`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: { obs, action, ...(note?.trim() ? { note: note.trim().slice(0, 1024) } : {}) },
    }));
    if (res?.data?.uuid) {
      created.push(res.data.uuid);
    }
  }
  // BUG-0048: the ack uuids, so the acknowledger can undo them from the toast
  return created;
}

/**
 * BUG-0048: undo a mistaken acknowledgement (DELETE = void on the server; acknowledger only, 403 otherwise). The critical
 * result goes back to the safety fold. The voided row stays in the audit trail.
 */
export async function undoAcknowledgements(path: string | undefined, ackUuids: Array<string>) {
  for (const uuid of ackUuids) {
    await openmrsFetch(
      `${ackBase(path)}/criticalresultack/${encodeURIComponent(uuid)}?reason=${encodeURIComponent('Undone by the acknowledger')}`,
      { method: 'DELETE' },
    );
  }
}
