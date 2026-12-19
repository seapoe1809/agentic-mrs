/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */

// TASK-0071 (PERSONAS.md §6, ADR 0016): the signed-in mid-level's supervising doctor, as the encounter saves need it.
// No React and no imports, so the order and note resources can read it without pulling the picker into their chunk.
// Written only by useMySupervisor (resources/supervisor.resource.ts) from GET /agenticmrs/me/supervisor: set when the
// server says `required` and names an eligible supervisor and the "Supervising provider" encounter role; cleared on
// every other answer, on sign-out and when the signed-in user changes.

export interface SessionSupervisor {
  /** The signed-in user it belongs to. */
  user: string;
  /** Provider uuid of the supervising doctor. */
  provider: string;
  /** Encounter role uuid of "Supervising provider" (from the server, never hard-coded). */
  encounterRole: string;
}

let current: SessionSupervisor | null = null;

export function setSessionSupervisor(s: SessionSupervisor | null) {
  current = s && s.user && s.provider && s.encounterRole ? { ...s } : null;
}
export const clearSessionSupervisor = () => setSessionSupervisor(null);
export const sessionSupervisor = (): SessionSupervisor | null => current;

type WithProviders = { encounterProviders?: Array<{ provider: string; encounterRole: string }> };

/**
 * The encounter body with the supervising doctor added as a second encounter provider (role "Supervising provider"),
 * when the signed-in user is a mid-level with a supervisor; otherwise the body unchanged (doctors, nurses, an older
 * server). Never added twice, never to a body without providers (that one is not signed by a person: the server
 * decides), never when the supervisor is already the signing provider.
 */
// SEC[P3|AUTHZ|SEC-1490]: the supervisor added here is this tab's copy of GET /me/supervisor (read once per app load, updated after a change made on this phone). A change made on another phone or tab during the session is not seen until the next app load, so an encounter can record the previous supervisor; the server re-checks only eligibility (SupervisorGuard), not that it is the user's current choice. Compare with the stored user property on the server, or send no supervisor and let the server add it, before production (owner: schema + humanizer)
export function withSupervisor<T extends WithProviders>(body: T): T {
  const s = current;
  const list = body?.encounterProviders;
  if (!s || !Array.isArray(list) || !list.length) {
    return body;
  }
  if (list.some((p) => p?.provider === s.provider)) {
    return body;
  }
  return { ...body, encounterProviders: [...list, { provider: s.provider, encounterRole: s.encounterRole }] };
}
