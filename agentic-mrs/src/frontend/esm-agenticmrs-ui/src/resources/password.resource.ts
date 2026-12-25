/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { restBaseUrl } from '@openmrs/esm-framework';
import { openmrsFetch } from '../utils/server-text';
import { httpStatus, serverMessage } from '../utils/errors';
import { episodesModuleUrl, versionAtLeast } from './pending-order.resource';

/**
 * TASK-0088: first sign-in password change. A new staff login gets a temporary password and core's user property
 * `forcePassword` = "true" (OpenmrsConstants.USER_PROPERTY_CHANGE_PASSWORD). The phone reads it from the session user
 * and asks for a new password before anything else, through the stock REST `POST /password {oldPassword, newPassword}`.
 * Nothing here stores, caches or logs a password: the values live in the screen's state until the change is done.
 */

interface SessionLike {
  authenticated?: boolean;
  user?: { uuid?: string; userProperties?: Record<string, unknown> | null } | null;
}

/** In this page only: users who changed their password here (the gate lets them on even if the session is stale). */
const changedHere = new Set<string>();

export function markPasswordChanged(userUuid: string | undefined) {
  if (userUuid) {
    changedHere.add(userUuid);
  }
}

/** Tests only. */
export function forgetPasswordChanges() {
  changedHere.clear();
}

/** The server's session says this user still has a temporary password (forcePassword = "true"), bypass ignored. */
export function hasForcePasswordFlag(session: SessionLike | null | undefined): boolean {
  if (!session?.authenticated || !session.user) {
    return false;
  }
  const v = session.user.userProperties?.forcePassword;
  return typeof v === 'string' && v.trim().toLowerCase() === 'true';
}

/** The signed-in user must set a new password first (core user property forcePassword = "true"). */
export function needsPasswordChange(session: SessionLike | null | undefined): boolean {
  return hasForcePasswordFlag(session) && !(session!.user!.uuid && changedHere.has(session!.user!.uuid));
}

/**
 * Episodes 1.9.4 (TASK-0088 "Forced password change contract"): a 200 from `POST /password` also clears
 * forcePassword in the same transaction (module ForcePasswordAdvice), and the session shows the flag (older servers
 * redact it or never clear it).
 */
export const FORCE_PASSWORD_CLEAR_MIN_VERSION = '1.9.4';

/** Does this server clear forcePassword on the user's own change? Any failure or an older module = no. */
export async function serverClearsForcePassword(): Promise<boolean> {
  try {
    const res = await openmrsFetch<{ version?: string | null; started?: boolean | null }>(episodesModuleUrl());
    const raw = res?.data;
    return raw?.started !== false && versionAtLeast(raw?.version ?? undefined, FORCE_PASSWORD_CLEAR_MIN_VERSION);
  } catch {
    return false;
  }
}

/**
 * After a successful change: drop the in-page bypass only when the server is known to clear the flag (>= 1.9.4) AND
 * the re-read session for this user confirms it is gone. Otherwise (older server, the re-read failed, or it still says
 * "true") keep the bypass: the temporary password no longer works, so showing the step again would trap the user.
 */
export function settleAfterPasswordChange(userUuid: string | undefined, serverClears: boolean, fresh: SessionLike | null | undefined) {
  const confirmed = serverClears && !!userUuid && !!fresh?.authenticated && fresh.user?.uuid === userUuid && !hasForcePasswordFlag(fresh);
  if (confirmed && userUuid) {
    changedHere.delete(userUuid);
  }
  return confirmed;
}

/** The server's password rules (core GPs `security.password*`). `known: false` = not readable here: core defaults shown. */
export interface PasswordRules {
  known: boolean;
  minLength: number;
  mixedCase: boolean;
  digit: boolean;
  letter: boolean;
  notUsername: boolean;
  /** security.passwordCustomRegex is set (checked by the server only; Java and JS regex differ). */
  custom: boolean;
}

/** Core's own defaults (OpenmrsUtil.validatePassword) when a global property is missing. */
export const DEFAULT_PASSWORD_RULES: PasswordRules = {
  known: false,
  minLength: 8,
  mixedCase: true,
  digit: true,
  letter: true,
  notUsername: true,
  custom: false,
};

const GP = {
  minLength: 'security.passwordMinimumLength',
  mixedCase: 'security.passwordRequiresUpperAndLowerCase',
  digit: 'security.passwordRequiresDigit',
  letter: 'security.passwordRequiresNonDigit',
  notUsername: 'security.passwordCannotMatchUsername',
  custom: 'security.passwordCustomRegex',
} as const;

/**
 * Reads the rules through the stock `GET /systemsetting?q=security.password` (needs Get Global Properties, which a new
 * staff role may not hold). Any failure or an empty answer = the core defaults with `known: false`.
 */
export async function fetchPasswordRules(signal?: AbortSignal): Promise<PasswordRules> {
  try {
    const res = await openmrsFetch<{ results?: Array<{ property?: string; value?: string | null }> }>(
      `${restBaseUrl}/systemsetting?q=${encodeURIComponent('security.password')}&v=custom:(property,value)`,
      { signal },
    );
    const rows = Array.isArray(res?.data?.results) ? res.data.results : [];
    const map = new Map(rows.filter((r) => typeof r?.property === 'string').map((r) => [r.property as string, r.value ?? null]));
    if (!Object.values(GP).some((k) => map.has(k))) {
      return DEFAULT_PASSWORD_RULES;
    }
    const flag = (k: string, def: boolean) => (map.has(k) && map.get(k) != null ? String(map.get(k)).trim() === 'true' : def);
    const len = Number.parseInt(String(map.get(GP.minLength) ?? ''), 10);
    return {
      known: true,
      minLength: Number.isFinite(len) && len >= 0 ? Math.min(len, 128) : DEFAULT_PASSWORD_RULES.minLength,
      mixedCase: flag(GP.mixedCase, true),
      digit: flag(GP.digit, true),
      letter: flag(GP.letter, true),
      notUsername: flag(GP.notUsername, true),
      custom: Boolean(String(map.get(GP.custom) ?? '').trim()),
    };
  } catch {
    return DEFAULT_PASSWORD_RULES;
  }
}

export type RuleKey = 'length' | 'mixedCase' | 'digit' | 'letter' | 'notUsername';

/** Which rules the new password meets (only the rules in force). Same tests as core's validatePassword. */
export function ruleChecks(rules: PasswordRules, password: string, username?: string): Array<{ key: RuleKey; met: boolean }> {
  const out: Array<{ key: RuleKey; met: boolean }> = [];
  if (rules.minLength > 0) {
    out.push({ key: 'length', met: password.length >= rules.minLength });
  }
  if (rules.mixedCase) {
    out.push({ key: 'mixedCase', met: /\p{Lu}/u.test(password) && /\p{Ll}/u.test(password) });
  }
  if (rules.digit) {
    out.push({ key: 'digit', met: /\d/.test(password) });
  }
  if (rules.letter) {
    out.push({ key: 'letter', met: password.length > 0 && !/^\d+$/.test(password) });
  }
  if (rules.notUsername) {
    out.push({ key: 'notUsername', met: password.length > 0 && password !== (username ?? '') });
  }
  return out;
}

export type FormProblem = 'currentMissing' | 'newMissing' | 'rules' | 'sameAsCurrent' | 'confirmMismatch';

/**
 * Checks before sending. Rules are enforced here only when they were read from the server (otherwise the server
 * decides, and its answer is mapped by `passwordErrorKind`).
 */
export function checkPasswordForm(
  v: { current: string; next: string; confirm: string },
  rules: PasswordRules,
  username?: string,
): Partial<Record<'current' | 'next' | 'confirm', FormProblem>> {
  const out: Partial<Record<'current' | 'next' | 'confirm', FormProblem>> = {};
  if (!v.current) {
    out.current = 'currentMissing';
  }
  if (!v.next) {
    out.next = 'newMissing';
  } else if (v.current && v.next === v.current) {
    out.next = 'sameAsCurrent';
  } else if (rules.known && ruleChecks(rules, v.next, username).some((r) => !r.met)) {
    out.next = 'rules';
  }
  if (v.next && v.confirm !== v.next) {
    out.confirm = 'confirmMismatch';
  }
  return out;
}

/** Stock O3 / webservices.rest: change the signed-in user's own password. 200 with no body on success. */
export async function changeOwnPassword(oldPassword: string, newPassword: string): Promise<void> {
  await openmrsFetch(`${restBaseUrl}/password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: { oldPassword, newPassword },
  });
}

export type PasswordErrorKind =
  | { kind: 'wrongCurrent' }
  | { kind: 'sameAsCurrent' }
  | { kind: 'tooShort'; min?: number }
  | { kind: 'mixedCase' }
  | { kind: 'digit' }
  | { kind: 'letter' }
  | { kind: 'weak' }
  | { kind: 'custom' }
  | { kind: 'locked' }
  | { kind: 'signedOut' }
  | { kind: 'forbidden' }
  | { kind: 'unreachable' }
  | { kind: 'other' };

/**
 * The refusal text of `POST /password`, only to pick our own words in `passwordErrorKind`; never shown or logged.
 * On the live server a refusal is a 400 whose body is the serialized ValidationException itself: the text is in a
 * top-level `message` and there is no `error` object. That is read here and not in the shared `serverMessage`, because
 * other screens show what `serverMessage` returns (BUG-0396).
 */
// SEC[P3|LOGGING|SEC-1898]: a refused POST /ws/rest/v1/password answers 400 with the whole serialized Java exception, server stack trace included (about 23 kB, any signed-in user; CWE-209, same class as SEC-1792, whose filter only rewrites a 200). The phone reads `message` only and shows its own words; the server must answer a plain error body (owner: schema)
function refusalText(error: unknown): string {
  const top = (error as { responseBody?: { message?: unknown } | null } | undefined)?.responseBody?.message;
  return serverMessage(error, { raw: true }) ?? (typeof top === 'string' ? top : '');
}

/**
 * Core's refusal text (ChangePasswordController -> ValidationException(message); messages.properties) to a plain
 * kind. The server words are matched, never shown, and never contain the password.
 */
export function passwordErrorKind(error: unknown): PasswordErrorKind {
  const status = httpStatus(error);
  if (status === undefined) {
    return { kind: 'unreachable' };
  }
  if (status === 401) {
    return { kind: 'signedOut' };
  }
  if (status === 403) {
    return { kind: 'forbidden' };
  }
  const msg = refusalText(error).toLowerCase();
  if (/old password is not correct|passwords don'?t match|old\.password\.not\.correct|incorrect password/.test(msg)) {
    return { kind: 'wrongCurrent' };
  }
  if (/same as old password|new\.password\.equal\.to\.old/.test(msg)) {
    return { kind: 'sameAsCurrent' };
  }
  const len = /at least (\d+) characters/.exec(msg);
  if (len) {
    return { kind: 'tooShort', min: Number(len[1]) };
  }
  if (/longer password|error\.password\.(length|short)/.test(msg)) {
    return { kind: 'tooShort' };
  }
  if (/upper- and lower-case|mixedcase/.test(msg)) {
    return { kind: 'mixedCase' };
  }
  if (/at least one number|requirenumber/.test(msg)) {
    return { kind: 'digit' };
  }
  if (/non digit|requireletter/.test(msg)) {
    return { kind: 'letter' };
  }
  if (/stronger password|error\.password\.weak/.test(msg)) {
    return { kind: 'weak' };
  }
  if (/different password|error\.password\.different/.test(msg)) {
    return { kind: 'custom' };
  }
  if (/password is locked|admin\.password\.is\.locked/.test(msg)) {
    return { kind: 'locked' };
  }
  return { kind: 'other' };
}
