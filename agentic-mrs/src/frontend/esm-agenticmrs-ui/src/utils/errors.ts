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
 * TASK-0071 (ADR 0016): the server refused a mid-level's order or note encounter because of the supervising doctor
 * (REST 400, global error code agenticmrs.supervisor.required | .ineligible | .notConfigured; the words are in
 * globalErrors[0].message). The cosign path answers the same words in error.message, with the module's generic code.
 */
export const SUPERVISOR_CODES = ['agenticmrs.supervisor.required', 'agenticmrs.supervisor.ineligible', 'agenticmrs.supervisor.notConfigured'] as const;
export type SupervisorRefusal = 'required' | 'ineligible' | 'notConfigured';
export function supervisorRefusal(error: unknown): SupervisorRefusal | undefined {
  if (httpStatus(error) !== 400) {
    return undefined;
  }
  const codes = serverErrorCodes(error);
  const hit = SUPERVISOR_CODES.find((c) => codes.includes(c));
  if (hit) {
    return hit.slice('agenticmrs.supervisor.'.length) as SupervisorRefusal;
  }
  // POST /pendingorder/{uuid}/cosign by a mid-level without a supervisor: "Choose your supervising doctor first…"
  return /^\[?\s*Choose your supervising doctor first/i.test(restBody(error)?.error?.message ?? '') ? 'required' : undefined;
}
export const isSupervisorRefusal = (error: unknown) => supervisorRefusal(error) !== undefined;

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

const PRIVILEGE_WORDS = /Privileges? required|doesn't have the relevant privilege|not authorized|insufficient privileges|APIAuthenticationException/i;
// BUG-0227: a REST 400 / 500 can wrap the privilege refusal in a generic message ("Invalid Submission", "Unable to
// convert ...") and carry the real cause in `error.detail` (the exception text) or a global error: read those too
const privilegeText = (error: unknown) => {
  const e = restBody(error)?.error;
  const detail = typeof (e as { detail?: unknown } | undefined)?.detail === 'string' ? ((e as { detail: string }).detail).slice(0, 2000) : '';
  return [serverMessage(error, { raw: true }) ?? '', typeof e?.message === 'string' ? e.message : '', detail].some((x) => PRIVILEGE_WORDS.test(x));
};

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

/**
 * BUG-0227: the error a read hook reports when it did not send its request because the session lacks the privilege
 * (shell/button-privileges.ts readAllowed). Looks like the server's own refusal (403), so every screen shows it the same
 * way: "Not available for your role.", never "didn't load". One shared instance (stable for React / SWR).
 */
export const NOT_FOR_ROLE: Error = Object.assign(new Error('Privileges required (not sent: this role may not read it)'), { status: 403 });

/**
 * BUG-0355: core refuses a second active order of the same medicine (Order.cannot.have.more.than.one,
 * AmbiguousOrderException) with a 400 or, on /encounter, a 500 whose words may be only in `code` or `detail`. The server
 * did answer, and the same request can never succeed. The text is only matched here, never shown.
 */
export function isAlreadyActiveOrder(error: unknown): boolean {
  const e = restBody(error)?.error as { message?: unknown; detail?: unknown } | undefined;
  return [...serverErrorCodes(error), serverMessage(error, { raw: true }), e?.message, e?.detail].some(
    (x) => typeof x === 'string' && /cannot\.have\.more\.than\.one|AmbiguousOrderException/i.test(x),
  );
}
