/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { httpStatus, serverErrorCodes, serverMessage } from './errors';
import { requestSignIn } from './reauth';

// TASK-0052 / ADR 0014: duplicate-safe retries. The phone mints the record uuid once per user intent (form open) and
// sends it on every try. If a save's outcome is unknown, it reads the record back by that uuid before anything else.
// Nothing here resends: a resend is always a new user tap (CLAUDE.md rule 3).

type CryptoLike = Pick<Crypto, 'getRandomValues'> & { randomUUID?: () => string };

const hex = (b: number) => b.toString(16).padStart(2, '0');

/** RFC 4122 version 4 uuid from 16 CSPRNG bytes (version nibble 4, variant bits 10). */
export function uuidFromBytes(bytes: Uint8Array): string {
  const b = Array.from(bytes.slice(0, 16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.map(hex).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/**
 * A new v4 uuid for a record the phone is about to create. `crypto.randomUUID` exists only in a secure context
 * (HTTPS or localhost); the phone on plain http://<LAN-IP> is not one, so getRandomValues (available everywhere) is the
 * fallback. Never Math.random, Date.now or a counter.
 */
// SEC[P3|CRYPTO|SEC-1240]: client record uuids must come from a CSPRNG (crypto.randomUUID / getRandomValues); a predictable uuid would let another client claim a record id first or probe whether a record exists through the duplicate reply. The uuid is not an auth secret: the server still checks privileges
export function newClientUuid(c: CryptoLike | null | undefined = globalThis.crypto as CryptoLike | undefined): string {
  if (typeof c?.randomUUID === 'function') {
    try {
      return c.randomUUID();
    } catch {
      // some WebViews expose randomUUID but throw outside a secure context: use getRandomValues
    }
  }
  if (!c || typeof c.getRandomValues !== 'function') {
    // no CSPRNG at all: refuse rather than fall back to a guessable id
    throw new Error('No secure random source for a record id');
  }
  return uuidFromBytes(c.getRandomValues(new Uint8Array(16)));
}

/** Validation codes the server answers when the same record (or the same natural key) is already there (ADR 0014). */
export const DUPLICATE_CODES: ReadonlyArray<string> = [
  'Visit.visitCannotOverlapAnotherVisitOfTheSamePatient',
  'allergyapi.message.duplicateAllergen',
  'queue.entry.error.duplicate',
];

const DUPLICATE_500 = /Duplicate entry|already associated with the session/i;

/**
 * Why a failed save's outcome is unknown, or false when it is a plain refusal.
 * - `transport`: no HTTP status (network, timeout, an abort we did not start) or 502/503/504.
 * - `duplicate-uuid`: 500 duplicate key / Hibernate session clash: the uuid is already on the server.
 * - `duplicate-key`: 400 natural-key duplicate (visit overlap, same allergen, same queue entry).
 */
export type UnknownReason = 'transport' | 'duplicate-uuid' | 'duplicate-key';

export function unknownOutcome(error: unknown, signal?: AbortSignal): UnknownReason | false {
  if (signal?.aborted) {
    return false; // our own abort (the screen went away): not a lost reply
  }
  const status = httpStatus(error);
  if (status === undefined || status === 0 || status === 502 || status === 503 || status === 504) {
    return 'transport';
  }
  if (status === 500 && DUPLICATE_500.test(serverMessage(error, { raw: true }) ?? '')) {
    return 'duplicate-uuid';
  }
  if (status === 400) {
    const codes = serverErrorCodes(error);
    const text = serverMessage(error, { raw: true }) ?? '';
    if (DUPLICATE_CODES.some((c) => codes.includes(c) || text.includes(c))) {
      return 'duplicate-key';
    }
  }
  return false;
}

export type ClientUuidOutcome = 'saved' | 'already-saved' | 'not-saved' | 'conflict';

export interface ClientUuidResult<T, R> {
  outcome: ClientUuidOutcome;
  /** `saved`: the POST's own response. */
  response?: T;
  /** `already-saved`: the record read back by uuid. */
  record?: R;
  /** `not-saved`: the read-back could not decide (network, 401, 403, 5xx), so it is unknown; a same-uuid retry is still safe. */
  unchecked?: boolean;
  /** `not-saved` because the sign-in ended (read-back 401): sign in again, then retry with the same uuid. */
  signIn?: boolean;
}

export interface SaveWithClientUuidArgs<T, R> {
  uuid: string;
  /** The create POST, carrying `uuid` in its body. */
  post: () => Promise<T>;
  /** GET the record by uuid (a 404 must reject with that status). */
  verify: (uuid: string) => Promise<R>;
  /** The read-back record is the one this form meant: same patient (and, where known, same identifier). */
  sameRecord: (record: R) => boolean;
  /** The caller's own abort (screen closed): rethrown, never verified. */
  signal?: AbortSignal;
}

const isVoided = (r: unknown) => Boolean((r as { voided?: boolean } | null | undefined)?.voided);

/**
 * One save with a client uuid (ADR 0014 "read before resend"). Runs `post()` once. On an unknown outcome it reads the
 * record by uuid: found, not voided and the same patient = `already-saved`; 404 = `not-saved` (the user may tap Try
 * again, which calls this again with the SAME uuid); found but voided or another patient's (or, after a duplicate-uuid
 * reply, a 404: another patient's sub-resource, verified live) = `conflict` (never resend that uuid). A check that
 * cannot decide (no answer, 401, 403, 5xx, anything else) = `not-saved` unchecked: the SAME uuid is kept (security
 * review 2026-12-16b); 401 also asks for a new sign-in (utils/reauth.ts).
 * Plain refusals (validation 4xx, other 5xx) are rethrown as before. It never resends by itself.
 */
export async function saveWithClientUuid<T, R>(args: SaveWithClientUuidArgs<T, R>): Promise<ClientUuidResult<T, R>> {
  const { uuid, post, verify, sameRecord, signal } = args;
  let reason: UnknownReason | false;
  let original: unknown;
  try {
    return { outcome: 'saved', response: await post() };
  } catch (e) {
    // SEC[P3|LOGGING|SEC-1242]: a duplicate-key 500 carries SQL text and a stack trace in error.detail; it is never logged on the device and never reaches the screen (unknown outcomes end as a ClientUuidError without the body; serverMessage drops duplicate-key text)
    reason = unknownOutcome(e, signal);
    if (!reason) {
      throw e;
    }
    original = e;
  }
  let record: R;
  // SEC[P2|PHI-ACCESS|SEC-1241]: "already-saved" only when the read-back record is not voided AND belongs to this patient (sameRecord); a uuid owned by another patient's record is a conflict, never a success, and that record is never shown or returned
  try {
    record = await verify(uuid);
  } catch (v) {
    const status = httpStatus(v);
    if (status === 404) {
      if (reason === 'transport') {
        return { outcome: 'not-saved' };
      }
      if (reason === 'duplicate-uuid') {
        // the server says the uuid exists, yet this user cannot read it here (another patient's sub-resource answers
        // 404): never resend this uuid
        return { outcome: 'conflict' };
      }
      // a natural-key duplicate (another visit overlaps, the allergen is already recorded) that is not ours: a plain
      // refusal, shown as today; the uuid is kept
      throw original;
    }
    // Security review 2026-12-16b: a read-back that cannot decide (no answer, 401 sign-in ended, 403, any 5xx or
    // other status) is NOT a conflict. The first save may have landed, so the SAME uuid is kept: a same-uuid retry
    // cannot duplicate, while a new uuid could. 401: the user is asked to sign in again (form kept), then taps Save.
    if (status === 401) {
      requestSignIn();
      return { outcome: 'not-saved', unchecked: true, signIn: true };
    }
    return { outcome: 'not-saved', unchecked: true };
  }
  if (isVoided(record) || !sameRecord(record)) {
    return { outcome: 'conflict' };
  }
  return { outcome: 'already-saved', record };
}

/** Thrown by saveOnce for `not-saved` / `conflict`. Carries no server body (SEC-1242), so screens cannot show it. */
export class ClientUuidError extends Error {
  readonly kind: 'not-saved' | 'conflict';
  readonly unchecked: boolean;
  /** The check needed a new sign-in (401); the sign-in sheet was asked for. */
  readonly signIn: boolean;
  constructor(kind: 'not-saved' | 'conflict', unchecked = false, signIn = false) {
    super(kind === 'conflict' ? 'Save conflict' : 'Not saved');
    this.name = 'ClientUuidError';
    this.kind = kind;
    this.unchecked = unchecked;
    this.signIn = signIn;
  }
}

export const isSaveConflict = (e: unknown) => e instanceof ClientUuidError && e.kind === 'conflict';
export const isNotSaved = (e: unknown) => e instanceof ClientUuidError && e.kind === 'not-saved';

/**
 * saveWithClientUuid for screens that already catch save errors: resolves on `saved` / `already-saved`, throws a
 * ClientUuidError on `not-saved` (shown as the screen's usual "not saved, try again") and `conflict`.
 */
export async function saveOnce<T, R>(args: SaveWithClientUuidArgs<T, R>): Promise<ClientUuidResult<T, R> & { outcome: 'saved' | 'already-saved' }> {
  const res = await saveWithClientUuid(args);
  if (res.outcome === 'not-saved' || res.outcome === 'conflict') {
    throw new ClientUuidError(res.outcome, Boolean(res.unchecked), Boolean(res.signIn));
  }
  return res as ClientUuidResult<T, R> & { outcome: 'saved' | 'already-saved' };
}

/**
 * Stable text for "did the user change the form after the first try?" (key order independent). Pass the body built
 * WITHOUT the client uuids.
 */
export function fingerprint(value: unknown): string {
  const norm = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(norm)
      : v && typeof v === 'object'
        ? Object.fromEntries(
            Object.keys(v as Record<string, unknown>)
              .sort()
              .map((k) => [k, norm((v as Record<string, unknown>)[k])]),
          )
        : v;
  return JSON.stringify(norm(value));
}

/**
 * saveOnce plus the uuid bookkeeping every screen repeats: `renew()` after a confirmed save (`saved` /
 * `already-saved`) and after a `conflict` (that uuid is never resent); a `not-saved` keeps the uuid for Try again.
 */
export async function saveOnceAndRenew<T, R>(
  renew: () => void,
  args: SaveWithClientUuidArgs<T, R>,
): Promise<ClientUuidResult<T, R> & { outcome: 'saved' | 'already-saved' }> {
  try {
    const res = await saveOnce(args);
    renew();
    return res;
  } catch (e) {
    if (isSaveConflict(e)) {
      renew();
    }
    throw e;
  }
}

/**
 * ADR 0014 rule 5 ("look before resend"), for the creates that cannot take a client id (FHIR Immunization,
 * appointment, attachment, queue transition / send). `lookup()` is a narrow GET (same patient, same key fields,
 * created a few minutes ago) that resolves the matching record, or undefined when there is none.
 * - `lookFirst` (a previous try of this intent ended unknown): look before posting; a match = `already-saved`, no POST.
 * - The POST's reply is lost (no status, 502/503/504): look; a match = `already-saved`; none = `not-saved` (the user may
 *   tap Try again, which looks again first); the look itself fails = `not-saved` unchecked.
 * Other errors are rethrown as before. It never resends by itself (CLAUDE.md rule 3).
 */
export async function saveWithLookup<T, R>(args: {
  post: () => Promise<T>;
  lookup: () => Promise<R | undefined>;
  lookFirst?: boolean;
  signal?: AbortSignal;
}): Promise<ClientUuidResult<T, R> & { outcome: 'saved' | 'already-saved' }> {
  const { post, lookup, lookFirst, signal } = args;
  const look = async (): Promise<R | undefined> => {
    try {
      return await lookup();
    } catch (l) {
      // the check could not decide (no answer, 401, 403, 5xx): still unknown, so nothing is sent; the next tap looks again
      if (httpStatus(l) === 401) {
        requestSignIn();
        throw new ClientUuidError('not-saved', true, true);
      }
      throw new ClientUuidError('not-saved', true);
    }
  };
  if (lookFirst) {
    const found = await look();
    if (found !== undefined) {
      return { outcome: 'already-saved', record: found };
    }
  }
  try {
    return { outcome: 'saved', response: await post() };
  } catch (e) {
    // SEC-1242 (tag in saveWithClientUuid above) covers this too: the lost-reply path never logs or shows the server body; the screen gets a body-less ClientUuidError
    if (unknownOutcome(e, signal) !== 'transport') {
      throw e;
    }
  }
  const found = await look();
  if (found !== undefined) {
    return { outcome: 'already-saved', record: found };
  }
  throw new ClientUuidError('not-saved');
}

/** "Created in the last few minutes" for the look-before-resend matches (ADR 0014 rule 5). */
export const LOOKUP_WINDOW_MS = 5 * 60 * 1000;

/** True when `iso` is within `windowMs` of `since` (either side: phone and server clocks differ a little). */
export function withinWindow(iso: string | undefined | null, since: number, windowMs = LOOKUP_WINDOW_MS): boolean {
  const at = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(at) && Math.abs(at - since) <= windowMs;
}

/** For writes that run saveOnce inside a resource: renew the form's uuid after a confirmed save or a conflict. */
export async function renewAfter<T>(renew: () => void, save: Promise<T>): Promise<T> {
  try {
    const res = await save;
    renew();
    return res;
  } catch (e) {
    if (isSaveConflict(e)) {
      renew();
    }
    throw e;
  }
}
