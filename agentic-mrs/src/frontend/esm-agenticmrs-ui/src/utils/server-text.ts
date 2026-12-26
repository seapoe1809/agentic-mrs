/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useMemo } from 'react';
import useSWR from 'swr';
import {
  type FetchResponse,
  fhirBaseUrl,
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

/** Reads (GET) sent and not answered yet, by path. */
const flying = new Map<string, number>();

/** The framework's openmrsFetch, with REST/FHIR JSON decoded once (see above). */
export async function openmrsFetch<T = any>(path: string, init?: Parameters<typeof frameworkFetch>[1]): Promise<FetchResponse<T>> {
  // same arguments as the caller gave (tests and the framework see exactly the original call), but for one case.
  // BUG-0445: Chromium does not send a GET while the same GET is still open (its HTTP cache waits up to 20 s for the
  // first answer). A list that hangs would hold up the reload after a save, and "Try again" would do nothing. A read
  // asked again while the first is open goes round that cache; every other read is unchanged (ETag / 304 still work).
  const read = !init?.method || init.method.toUpperCase() === 'GET';
  const open = read ? (flying.get(path) ?? 0) : 0;
  const send = open && !init?.cache ? { ...init, cache: 'no-store' as RequestCache } : init;
  let res: FetchResponse<T>;
  if (read) {
    flying.set(path, open + 1);
  }
  try {
    res = await (send === undefined ? frameworkFetch<T>(path) : frameworkFetch<T>(path, send));
  } finally {
    if (read) {
      const left = (flying.get(path) ?? 1) - 1;
      if (left > 0) {
        flying.set(path, left);
      } else {
        flying.delete(path);
      }
    }
  }
  if (res && SERVER_TEXT_PATH.test(path) && res.data && typeof res.data === 'object' && !decoded.has(res.data as object)) {
    res.data = decodeServerText(res.data);
  }
  return res;
}

/** BUG-0450: the names this phone has shown, so a message about a save says whose it is after that screen is gone. */
const shownNames = new Map<string, string>();
export const shownPatientName = (uuid: string | undefined) => (uuid ? shownNames.get(uuid) : undefined);
function remember(p: fhir.Patient | null | undefined) {
  const n = p?.name?.[0];
  const name = n ? (n.text ?? [...(n.given ?? []), n.family].filter(Boolean).join(' ')).trim() : '';
  if (p?.id && name) {
    shownNames.set(p.id, name);
  }
}

/** The framework's usePatient (FHIR Patient), with names and other text decoded once. */
export function usePatient(patientUuid?: string): ReturnType<typeof frameworkUsePatient> {
  const r = frameworkUsePatient(patientUuid);
  const patient = useMemo(() => (r?.patient ? decodeServerText(r.patient) : r?.patient), [r?.patient]);
  remember(patient as fhir.Patient | null | undefined);
  return r ? { ...r, patient } : r;
}

/**
 * BUG-0320: the FHIR Patient read for an explicit uuid, for screens whose URL has no `/patient/<uuid>` part
 * (`/consult/:uuid`, `/cosign/:uuid`). The framework `usePatient` keeps the uuid of its first render and, on every
 * single-spa routing event, replaces it with the uuid in the URL (null on those routes): after Back + reopen, or an
 * in-app return from the answer note, its SWR key became null and the banner never loaded. This read is keyed only on
 * the uuid passed in, so every mount and every uuid change reads (or takes from the cache) that patient. Same SWR key
 * and request as the framework hook (`['patient', uuid]`, `Patient/<uuid>`), so the cache, the cold-link preload and
 * "Try again" (`mutate(['patient', uuid])`) are shared. Text decoded once, as in `usePatient`.
 */
export function usePatientByUuid(patientUuid: string | null | undefined): {
  patient: fhir.Patient | null | undefined;
  isLoading: boolean;
  error: Error | undefined;
  patientUuid: string | null;
} {
  const uuid = patientUuid || null;
  const { data, error, isValidating } = useSWR<fhir.Patient | null, Error>(uuid ? ['patient', uuid] : null, () =>
    frameworkFetch<fhir.Patient>(`${fhirBaseUrl}/Patient/${encodeURIComponent(uuid!)}`).then((r) => r?.data ?? null),
  );
  const patient = useMemo(() => (data ? decodeServerText(data) : data), [data]);
  remember(patient);
  return { patient, isLoading: Boolean(uuid) && isValidating && !error && !data, error: error ?? undefined, patientUuid: uuid };
}

/** The framework's useSession, with the user's and the location's names decoded once. */
export function useSession(): ReturnType<typeof frameworkUseSession> {
  const s = frameworkUseSession();
  return useMemo(() => (s ? decodeServerText(s) : s), [s]);
}
