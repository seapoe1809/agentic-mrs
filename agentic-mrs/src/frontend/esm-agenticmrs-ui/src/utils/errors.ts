/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/** HTTP status from an openmrsFetch error (OpenmrsFetchError carries the Response). */
export function httpStatus(error: unknown): number | undefined {
  const e = error as { response?: { status?: number }; status?: number } | undefined;
  return e?.response?.status ?? e?.status;
}

/** The server's own error text from an openmrsFetch error (REST `error.message`, FHIR OperationOutcome diagnostics). */
interface RestErrorBody {
  error?: { message?: string; code?: string; globalErrors?: Array<{ code?: string; message?: string }>; fieldErrors?: Record<string, Array<{ code?: string; message?: string }>> };
  issue?: Array<{ diagnostics?: string }>;
}
const restBody = (error: unknown) => (error as { responseBody?: RestErrorBody } | undefined)?.responseBody;

/** Validation codes in an openmrsFetch REST error (error.code, globalErrors[].code, fieldErrors[][].code). */
export function serverErrorCodes(error: unknown): Array<string> {
  const e = restBody(error)?.error;
  const field = Object.values(e?.fieldErrors ?? {}).flat();
  return [e?.code, ...(e?.globalErrors ?? []).map((g) => g.code), ...field.map((f) => f.code)].filter((c): c is string => typeof c === 'string' && Boolean(c));
}

/** TASK-0031 H12: the server refuses a second open episode / active care plan of the same type with this code (400). */
export const OPEN_ENROLLMENT_EXISTS = 'agenticmrsepisodes.error.openEnrollmentExists';
export const isOpenEnrollmentExists = (error: unknown) =>
  serverErrorCodes(error).includes(OPEN_ENROLLMENT_EXISTS) || (serverMessage(error) ?? '').includes(OPEN_ENROLLMENT_EXISTS);

/**
 * TASK-0052 (SEC-1242): server text that must never reach a screen: duplicate-key SQL, Hibernate session errors, Java
 * stack frames. A save that gets one of these is decided by the client-uuid read-back (utils/client-uuid.ts) instead.
 */
const UNSAFE_SERVER_TEXT = /Duplicate entry|already associated with the session|for key '|SQLIntegrityConstraint|\n\s*at [\w.$]+\(/i;

export function serverMessage(error: unknown, opts: { raw?: boolean } = {}): string | undefined {
  const body = restBody(error);
  // H12: a validator's own words are in globalErrors[0].message; error.message is the generic "[Invalid Submission …]"
  const text = body?.error?.globalErrors?.[0]?.message ?? body?.error?.message ?? body?.issue?.[0]?.diagnostics;
  if (typeof text !== 'string') {
    return undefined;
  }
  const clean = text.trim();
  // BUG-0015: the server sometimes sends the literal "[null]" / "null" (a Java null joined into a list). That is not a
  // reason a person can act on, so treat it as "no message" and let the caller show its plain fallback.
  if (!clean || /^\[?\s*(null|undefined)?\s*\]?$/i.test(clean)) {
    return undefined;
  }
  if (!opts.raw && UNSAFE_SERVER_TEXT.test(clean)) {
    return undefined;
  }
  return clean.slice(0, 300);
}

/**
 * L-12: the server refused a read for lack of a privilege. REST answers 401/403; the FHIR module answers 500 with an
 * OperationOutcome "Privileges required: …" (seen live 2026-12-09), so both are recognised. Display only: the screen
 * shows a plain "You don't have access…" message instead of "didn't load, try again" (retrying cannot help).
 */
export function isForbidden(error: unknown): boolean {
  const status = httpStatus(error);
  if (status === 401 || status === 403) {
    return true;
  }
  return privilegeText(error);
}

const privilegeText = (error: unknown) =>
  /Privileges? required|doesn't have the relevant privilege|not authorized|insufficient privileges/i.test(
    serverMessage(error, { raw: true }) ?? '',
  );

/**
 * TASK-0057: the server refused for lack of a PRIVILEGE (signed in, role too narrow): REST 403, or the FHIR module's
 * "Privileges required: …" (500). NOT 401: that is an ended sign-in (the reauth sheet / "try again" path), and "Ask your
 * clinic admin" would be the wrong advice. Saves show "You don't have access to … Ask your clinic admin" and keep the
 * entries; summary reads show "Not available for your role." with no Try again.
 */
export function isPermissionDenied(error: unknown): boolean {
  const status = httpStatus(error);
  if (status === 403) {
    return true;
  }
  return status !== 401 && privilegeText(error);
}
