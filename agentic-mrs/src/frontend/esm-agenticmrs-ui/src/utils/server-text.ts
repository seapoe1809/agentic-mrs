/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useMemo } from 'react';
import {
  type FetchResponse,
  openmrsFetch as frameworkFetch,
  usePatient as frameworkUsePatient,
  useSession as frameworkUseSession,
} from '@openmrs/esm-framework';
import { decodeEntities } from './format';
import { installAuthGuard } from './auth-guard';

// BUG-0103: every app read and write goes through this module, so the 401 guard is in place before the first one
// (also installed by index.ts startupApp; idempotent)
if (typeof window !== 'undefined') {
  installAuthGuard();
}

/**
 * TASK-0034 / BUG-0022: the server's XSS filter (legacyui, TASK-0031 H12) stores every REST/FHIR write with `&`, `<`,
 * `>` as `&amp;`, `&lt;`, `&gt;`: note text, names, captions, order instructions, allergy/condition free text, location
 * names, program attributes... This module decodes server text ONCE, where it enters the phone:
 *
 * - `openmrsFetch`: same signature as the framework's; JSON from `/ws/rest/` and `/ws/fhir2/` is decoded (a fresh copy).
 *   Other paths (the AI gateway) are left alone. Every app file imports it from here, not from the framework.
 * - `usePatient` / `useSession`: the framework hooks fetch on their own, so their result is decoded here.
 *
 * Single pass: each response is decoded once (decoded copies are remembered, so the same object is never decoded
 * again); a user who really typed "&amp;" (stored "&amp;amp;") sees "&amp;". The decoded text is plain text: React
 * escapes it when rendering, and the app never uses it as HTML (no dangerouslySetInnerHTML / innerHTML anywhere).
 *
 * Writes: because everything the phone holds is decoded, a value posted back unchanged (an edit form prefilled from
 * the server, a re-posted user-property map) is encoded once by the server again, never double-encoded.
 */
// SEC[P3|INPUT|SEC-0840]: the phone decodes the server's HTML-encoded free text for display and relies on React's own escaping plus "no innerHTML" (checked in tests); if legacyui's XSSFilter is ever removed or exempted for REST (TASK-0031 H12), drop this decoder in the same change or typed "&lt;" will show as "<"
const SERVER_TEXT_PATH = /\/ws\/(rest|fhir2)\//;
const decoded = new WeakSet<object>();

const isPlainObject = (v: unknown): v is Record<string, unknown> => {
  if (!v || typeof v !== 'object') {
    return false;
  }
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};

/** A decoded copy of JSON from the server (strings decoded once; arrays and plain objects copied). */
export function decodeServerText<T>(value: T): T {
  if (typeof value === 'string') {
    return (value.includes('&') ? decodeEntities(value) : value) as T;
  }
  if (value && typeof value === 'object' && decoded.has(value as object)) {
    return value;
  }
  if (Array.isArray(value)) {
    const out = value.map((v) => decodeServerText(v));
    decoded.add(out);
    return out as T;
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = decodeServerText(v);
    }
    decoded.add(out);
    return out as T;
  }
  return value;
}

/** Is this data already a decoded copy? (tests) */
export const isDecoded = (v: unknown) => Boolean(v && typeof v === 'object' && decoded.has(v as object));

/** The framework's openmrsFetch, with REST/FHIR JSON decoded once (see above). */
export async function openmrsFetch<T = any>(path: string, init?: Parameters<typeof frameworkFetch>[1]): Promise<FetchResponse<T>> {
  // same arguments as the caller gave (tests and the framework see exactly the original call)
  const res = await (init === undefined ? frameworkFetch<T>(path) : frameworkFetch<T>(path, init));
  if (res && SERVER_TEXT_PATH.test(path) && res.data && typeof res.data === 'object' && !decoded.has(res.data as object)) {
    res.data = decodeServerText(res.data);
  }
  return res;
}

/** The framework's usePatient (FHIR Patient), with names and other text decoded once. */
export function usePatient(patientUuid?: string): ReturnType<typeof frameworkUsePatient> {
  const r = frameworkUsePatient(patientUuid);
  const patient = useMemo(() => (r?.patient ? decodeServerText(r.patient) : r?.patient), [r?.patient]);
  return r ? { ...r, patient } : r;
}

/** The framework's useSession, with the user's and the location's names decoded once. */
export function useSession(): ReturnType<typeof frameworkUseSession> {
  const s = frameworkUseSession();
  return useMemo(() => (s ? decodeServerText(s) : s), [s]);
}
