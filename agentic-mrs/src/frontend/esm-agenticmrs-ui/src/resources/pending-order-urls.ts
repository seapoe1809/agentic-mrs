/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { restBaseUrl } from '@openmrs/esm-framework';
import { httpStatus } from '../utils/errors';

// TASK-0070: the pending-order URLs and the "is the module there" rule, on their own (no React, no orders code), so the
// shell's useShowButton can ask whether Send for cosign is available without pulling the order screens into its chunk.
// The rest of the contract is in pending-order.resource.ts.

export const pendingOrderBase = (path: string | undefined) => `${restBaseUrl}/${(path || 'agenticmrs').replace(/^\/+|\/+$/g, '')}/pendingorder`;

/** First page size of the inbox / sent lists (server default 50, max 200). */
export const PENDING_LIST_LIMIT = 50;

/** The cosign inbox: pending orders waiting for MY cosign (oldest first). */
export const inboxUrl = (path: string | undefined, limit = PENDING_LIST_LIMIT) =>
  `${pendingOrderBase(path)}?cosigner=me&status=PENDING&startIndex=0&limit=${limit}`;
/** What I sent: pending and returned (newest first). Also the availability read for Send for cosign. */
export const sentUrl = (path: string | undefined, limit = PENDING_LIST_LIMIT) =>
  `${pendingOrderBase(path)}?submitter=me&status=PENDING,RETURNED&startIndex=0&limit=${limit}`;

export type CosignAvailability = 'off' | 'checking' | 'available' | 'missing' | 'unknown';

/**
 * Is the pending-order module there, from one of the list reads? 404 (older module) or 403 (no Get Orders / no
 * cosign privilege) = `missing`: the feature is hidden, no message. No answer (offline, 5xx) = `unknown`: hidden for
 * now; the read runs again when a screen mounts. `off` = not asked (switch or privilege off).
 */
export function availabilityOf(res: { data?: unknown; error?: unknown } | undefined, enabled: boolean): CosignAvailability {
  if (!enabled) {
    return 'off';
  }
  if (res?.data !== undefined) {
    return 'available';
  }
  if (res?.error) {
    const s = httpStatus(res.error);
    return s === 404 || s === 403 ? 'missing' : 'unknown';
  }
  return 'checking';
}

// ---------------- cosigner rows (TASK-0070; shared with the supervisor picker, TASK-0071) ----------------

interface Ref {
  uuid?: string;
  display?: string;
}
/** "Ada Okafor - Clinician" (provider display) -> "Ada Okafor". */
const personName = (d: string | undefined) => (d ?? '').replace(/\s+-\s+.*$/, '').trim() || undefined;

export interface Cosigner {
  uuid: string;
  name: string;
  familyName?: string;
  givenName?: string;
  identifier?: string;
  /** "Doctor", "Mid-level Provider" (the user's Organizational role), or undefined. */
  label?: string;
}
export interface RawCosigner {
  uuid: string;
  display?: string;
  familyName?: string | null;
  givenName?: string | null;
  person?: Ref | null;
  identifier?: string | null;
  label?: string | null;
}
export const mapCosigner = (c: RawCosigner): Cosigner => ({
  uuid: c.uuid,
  name: personName(c.person?.display ?? c.display ?? undefined) ?? ([c.givenName, c.familyName].filter(Boolean).join(' ') || c.uuid),
  familyName: c.familyName ?? undefined,
  givenName: c.givenName ?? undefined,
  identifier: c.identifier?.trim() || undefined,
  label: c.label?.trim() || undefined,
});
