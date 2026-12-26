/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { ClientUuidError, unknownOutcome } from './client-uuid';
import { httpStatus } from './errors';
import { openmrsFetch } from './server-text';
import { within } from './within';

// BUG-0446 / BUG-0451: edits, deletes, "complete" and "end" carry no client uuid, but the record itself says whether
// they were saved. After a lost reply it is read again, once; nothing is ever sent again here (ADR 0014).

/** `read` of one record: the whole body of a GET, never a cached one. */
export const readFresh = async <R>(url: string): Promise<R | undefined> => (await openmrsFetch<R>(url, { cache: 'no-store' }))?.data;

/** The longest a read-back may take. After that the save is "not confirmed". */
export const SETTLE_MS = 10_000;

/** The reply was lost, so the server may have it: never call this "not saved". */
export const isNotConfirmed = (e: unknown): boolean => (e instanceof ClientUuidError ? e.kind === 'not-saved' && e.unchecked : unknownOutcome(e) === 'transport');

/** Taps whose reply was lost: the next tap for the same thing looks first (`key`). Kept while the app is open. */
const unsettled = new Set<string>();
export const resetSettleForTests = () => unsettled.clear();

/**
 * `read` fetches the record; `done` says whether it is as the tap asked. A record that is gone (404) is `undefined`.
 * Lost reply + done = `already-saved`; not done = "not saved"; the read fails too = "not confirmed" (ClientUuidError).
 * The next tap with the same `key` reads before it sends: done = `already-saved` and nothing is sent; `replaced` (the
 * first tap changed the record and this one asks for something else) = a conflict, not sent; no answer = "not confirmed".
 */
export async function saveAndSettle<R>(args: {
  key: string;
  post: () => Promise<unknown>;
  read: () => Promise<R>;
  done: (record: R | undefined) => boolean;
  replaced?: (record: R | undefined) => boolean;
}): Promise<'saved' | 'already-saved'> {
  const { key, post, done, replaced } = args;
  const look = async (): Promise<R | undefined> => {
    try {
      return await within(args.read(), SETTLE_MS);
    } catch (e) {
      if (httpStatus(e) !== 404 && httpStatus(e) !== 410) {
        throw new ClientUuidError('not-saved', true);
      }
      return undefined;
    }
  };
  if (unsettled.has(key)) {
    const record = await look();
    if (done(record)) {
      unsettled.delete(key);
      return 'already-saved';
    }
    if (replaced?.(record)) {
      throw new ClientUuidError('conflict');
    }
  }
  try {
    await post();
    unsettled.delete(key);
    return 'saved';
  } catch (e) {
    if (unknownOutcome(e) !== 'transport') {
      throw e;
    }
  }
  unsettled.add(key);
  if (done(await look())) {
    unsettled.delete(key);
    return 'already-saved';
  }
  throw new ClientUuidError('not-saved');
}
