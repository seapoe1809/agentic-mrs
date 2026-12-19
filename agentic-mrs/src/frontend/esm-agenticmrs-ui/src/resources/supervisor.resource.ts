/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useCallback, useEffect } from 'react';
import useSWR from 'swr';
import { restBaseUrl } from '@openmrs/esm-framework';
import { openmrsFetch } from '../utils/server-text';
import { httpStatus, serverMessage } from '../utils/errors';
import { type Cosigner, type RawCosigner, mapCosigner } from './pending-order-urls';
import { clearSessionSupervisor, sessionSupervisor, setSessionSupervisor } from './supervisor-session';

// TASK-0071 (TASK-0061 cycle 5, PERSONAS.md §6, ADR 0016): a mid-level's supervising doctor, phone side. Backend =
// episodes module 1.5.0 (TASK-0071 REST contract), base /ws/rest/v1/agenticmrs:
//   GET  /supervisor/candidates?q=&limit=20   eligible supervising doctors (family-name prefix first, min 2 letters;
//                                              never yourself, never a mid-level; needs Add Orders)
//   GET  /me/supervisor                       {supervisor | null, reason: null | notSet | notEligible, required,
//                                              encounterRole: {uuid, display} | null}
//   POST /me/supervisor {supervisor: uuid | null}   stores user property agenticmrs.defaultSupervisor (yours only)
// The supervisor is then added to every order / note encounter the mid-level saves (resources/supervisor-session.ts).
// An older module (live 1.4.1) answers 404: the phone then shows nothing of it (remembered for the session, BUG-0210).

export const SUPERVISOR_LIMIT = 20;

export const supervisorBase = (path: string | undefined) => `${restBaseUrl}/${(path || 'agenticmrs').replace(/^\/+|\/+$/g, '')}`;
export const mySupervisorUrl = (path: string | undefined) => `${supervisorBase(path)}/me/supervisor`;
export const supervisorCandidatesUrl = (path: string | undefined, q: string) =>
  `${supervisorBase(path)}/supervisor/candidates?q=${encodeURIComponent(q.trim())}&limit=${SUPERVISOR_LIMIT}`;

export interface RawMySupervisor {
  supervisor?: RawCosigner | null;
  reason?: string | null;
  required?: boolean;
  encounterRole?: { uuid?: string; display?: string } | null;
}
export interface MySupervisor {
  supervisor: Cosigner | null;
  /** null = set and eligible; notSet = never chosen (or cleared); notEligible = the saved one can no longer supervise. */
  reason: 'notSet' | 'notEligible' | null;
  /** The signed-in user is a mid-level: their orders and notes need a supervising doctor. */
  required: boolean;
  /** "Supervising provider"; undefined = not set up on the server (saves are refused: notConfigured). */
  encounterRoleUuid?: string;
}

export function mapMySupervisor(raw: RawMySupervisor | undefined | null): MySupervisor {
  const sup = raw?.supervisor && typeof raw.supervisor === 'object' && raw.supervisor.uuid ? mapCosigner(raw.supervisor) : null;
  return {
    supervisor: sup,
    reason: sup ? null : raw?.reason === 'notEligible' ? 'notEligible' : 'notSet',
    required: raw?.required === true,
    encounterRoleUuid: raw?.encounterRole?.uuid || undefined,
  };
}

// BUG-0210 pattern: a 404 (module older than 1.5.0) is remembered for this tab and user, so it is asked once per session.
const MISSING_PREFIX = 'agenticmrs.supervisor.missing:';
const missingMemory = new Set<string>();
const missingKey = (path: string | undefined, who: string | undefined) => `${MISSING_PREFIX}${path ?? ''}:${who ?? ''}`;
function knownMissing(path: string | undefined, who: string | undefined) {
  const k = missingKey(path, who);
  if (missingMemory.has(k)) {
    return true;
  }
  try {
    return window.sessionStorage?.getItem(k) === '1';
  } catch {
    return false;
  }
}
function rememberMissing(path: string | undefined, who: string | undefined) {
  const k = missingKey(path, who);
  missingMemory.add(k);
  try {
    window.sessionStorage?.setItem(k, '1');
  } catch {
    // storage blocked: memory only
  }
}
/** Tests only. */
export function resetSupervisorProbeCache() {
  missingMemory.clear();
  clearSessionSupervisor();
  try {
    Object.keys(window.sessionStorage ?? {})
      .filter((k) => k.startsWith(MISSING_PREFIX))
      .forEach((k) => window.sessionStorage.removeItem(k));
  } catch {
    // ignore
  }
}

/**
 * - `off`: not asked (switch off, not a mid-level persona, signed out) or the module is not there (404) / refused (403);
 *   nothing is shown and nothing is gated.
 * - `checking`: asking. Nothing is gated yet (the server decides a save made now).
 * - `ready`: the server answered (`data`).
 * - `unknown`: no answer (offline, 5xx). Not gated; asked again on the next screen open.
 */
export type SupervisorStatus = 'off' | 'checking' | 'ready' | 'unknown';

export interface MySupervisorResult {
  status: SupervisorStatus;
  data?: MySupervisor;
  /** Replace the cached answer (after a POST) without asking again. */
  update: (next: MySupervisor) => void;
  retry: () => void;
}

/**
 * GET /me/supervisor for the signed-in user, once per app load (SWR key per user; no revalidate on focus). Not sent at
 * all when `enabled` is false. Keeps the encounter-save copy (supervisor-session.ts) in step with the answer.
 */
export function useMySupervisor(path: string | undefined, enabled: boolean, who: string | undefined): MySupervisorResult {
  const missing = enabled && knownMissing(path, who);
  const key = enabled && who && !missing ? [mySupervisorUrl(path), who] : null;
  const { data, error, mutate } = useSWR<MySupervisor, Error>(
    key,
    ([url]: [string, string]) =>
      openmrsFetch<RawMySupervisor>(url).then(
        (r) => mapMySupervisor(r.data),
        (e) => {
          if (httpStatus(e) === 404) {
            rememberMissing(path, who);
          }
          throw e;
        },
      ),
    { shouldRetryOnError: false, revalidateOnFocus: false, revalidateOnReconnect: false, revalidateIfStale: false, dedupingInterval: 10 * 60 * 1000 },
  );
  const status: SupervisorStatus = !key
    ? 'off'
    : data
      ? 'ready'
      : error
        ? httpStatus(error) === 404 || httpStatus(error) === 403
          ? 'off'
          : 'unknown'
        : 'checking';
  // the encounter saves read this copy: set only for a mid-level with an eligible supervisor and the role set up
  const provider = status === 'ready' && data?.required ? data.supervisor?.uuid : undefined;
  const role = status === 'ready' && data?.required ? data.encounterRoleUuid : undefined;
  useEffect(() => {
    if (!who) {
      clearSessionSupervisor(); // signed out
      return;
    }
    if (sessionSupervisor() && sessionSupervisor()!.user !== who) {
      clearSessionSupervisor(); // another user signed in on this tab
    }
    if (!enabled) {
      return; // another screen's copy decides
    }
    if (status === 'ready') {
      setSessionSupervisor(provider && role ? { user: who, provider, encounterRole: role } : null);
    } else if (status === 'off') {
      clearSessionSupervisor();
    }
  }, [enabled, who, status, provider, role]);
  const update = useCallback((next: MySupervisor) => void mutate(next, { revalidate: false }), [mutate]);
  const retry = useCallback(() => void mutate(), [mutate]);
  return { status, data: status === 'ready' ? data : undefined, update, retry };
}

/** The server's words for a refused POST /me/supervisor (400 = user-readable by contract), without "[...]". */
export function supervisorSaveErrorText(e: unknown): string | undefined {
  const m = httpStatus(e) === 400 ? serverMessage(e) : undefined;
  return m ? m.replace(/^\[(.*)\]$/s, '$1').trim() || undefined : undefined;
}

/** POST /me/supervisor: stores the signed-in user's supervising doctor (null clears). ONE POST per tap. */
export async function saveMySupervisor(path: string | undefined, providerUuid: string | null): Promise<MySupervisor> {
  const res = await openmrsFetch<RawMySupervisor>(mySupervisorUrl(path), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: { supervisor: providerUuid },
  });
  return mapMySupervisor(res?.data);
}
