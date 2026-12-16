/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/** TASK-0052 / ADR 0014: client uuid minting and the read-before-resend rule. Synthetic ids only. */
import { act, renderHook } from '@testing-library/react';
import {
  ClientUuidError,
  UUID_V4,
  fingerprint,
  isSaveConflict,
  newClientUuid,
  saveOnce,
  saveWithClientUuid,
  saveWithLookup,
  unknownOutcome,
  uuidFromBytes,
} from './client-uuid';
import { serverMessage } from './errors';
import { onSignInRequested } from './reauth';
import { useClientUuid } from '../hooks/useClientUuid';

const P = '00000000-0000-4000-8000-0000000000a1';
const OTHER = '00000000-0000-4000-8000-0000000000b2';
const U = '11111111-1111-4111-8111-111111111111';

const network = () => Object.assign(new TypeError('Failed to fetch'), {});
const status = (s: number, body?: unknown) => ({ response: { status: s }, ...(body ? { responseBody: body } : {}) });
const dup500 = () =>
  status(500, {
    error: {
      message: `Duplicate entry '${U}' for key 'uuid'`,
      detail: 'java.sql.SQLIntegrityConstraintViolationException: Duplicate entry\n\tat org.hibernate.Foo.bar(Foo.java:1)',
    },
  });
const notFound = () => status(404, { error: { message: 'Object with given uuid doesn\'t exist [null]' } });
const mine = { uuid: U, voided: false, patient: { uuid: P } };

function run(post: () => Promise<unknown>, verify: (u: string) => Promise<unknown>, signal?: AbortSignal) {
  return saveWithClientUuid({ uuid: U, post, verify, sameRecord: (r: { patient?: { uuid?: string } }) => r?.patient?.uuid === P, signal });
}

describe('newClientUuid (SEC-1240)', () => {
  it('uses crypto.randomUUID when it exists', () => {
    expect(newClientUuid({ randomUUID: () => U, getRandomValues: jest.fn() } as never)).toBe(U);
    expect(newClientUuid()).toMatch(UUID_V4);
  });

  it('falls back to getRandomValues (plain http on the LAN has no randomUUID) and sets the v4 bits', () => {
    const getRandomValues = jest.fn((a: Uint8Array) => a.fill(0xff));
    const u = newClientUuid({ getRandomValues } as never);
    expect(getRandomValues).toHaveBeenCalledTimes(1);
    expect(u).toMatch(UUID_V4);
    expect(u).toBe('ffffffff-ffff-4fff-bfff-ffffffffffff');
    expect(uuidFromBytes(new Uint8Array(16))).toBe('00000000-0000-4000-8000-000000000000');
  });

  it('falls back when randomUUID throws (insecure context WebViews), never to Math.random', () => {
    const spy = jest.spyOn(Math, 'random');
    const c = { randomUUID: () => { throw new Error('insecure'); }, getRandomValues: (a: Uint8Array) => globalThis.crypto.getRandomValues(a) };
    expect(newClientUuid(c as never)).toMatch(UUID_V4);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('refuses without a CSPRNG', () => {
    expect(() => newClientUuid(null as never)).toThrow('No secure random source');
  });

  it('is unique and v4 across many mints (fallback path)', () => {
    const c = { getRandomValues: (a: Uint8Array) => globalThis.crypto.getRandomValues(a) };
    const all = Array.from({ length: 2000 }, () => newClientUuid(c as never));
    expect(new Set(all).size).toBe(2000);
    expect(all.every((u) => UUID_V4.test(u))).toBe(true);
  });
});

describe('unknownOutcome', () => {
  it('network, 502/503/504 -> transport; duplicate 500 -> duplicate-uuid; natural-key 400 -> duplicate-key', () => {
    expect(unknownOutcome(network())).toBe('transport');
    expect(unknownOutcome(status(502))).toBe('transport');
    expect(unknownOutcome(status(503))).toBe('transport');
    expect(unknownOutcome(status(504))).toBe('transport');
    expect(unknownOutcome(dup500())).toBe('duplicate-uuid');
    expect(unknownOutcome(status(500, { error: { message: 'A different object with the same identifier value was already associated with the session' } }))).toBe('duplicate-uuid');
    expect(unknownOutcome(status(400, { error: { globalErrors: [{ code: 'Visit.visitCannotOverlapAnotherVisitOfTheSamePatient' }] } }))).toBe('duplicate-key');
    expect(unknownOutcome(status(400, { error: { message: '[allergyapi.message.duplicateAllergen]' } }))).toBe('duplicate-key');
    expect(unknownOutcome(status(400, { error: { code: 'queue.entry.error.duplicate' } }))).toBe('duplicate-key');
  });

  it('plain refusals and our own abort are not unknown', () => {
    expect(unknownOutcome(status(400, { error: { message: 'Invalid Submission' } }))).toBe(false);
    expect(unknownOutcome(status(500, { error: { message: 'NullPointerException' } }))).toBe(false);
    expect(unknownOutcome(status(403))).toBe(false);
    const ac = new AbortController();
    ac.abort();
    expect(unknownOutcome(new DOMException('aborted', 'AbortError'), ac.signal)).toBe(false);
  });
});

describe('saveWithClientUuid (read before resend)', () => {
  it('saved: one POST, no read', async () => {
    const post = jest.fn(async () => ({ data: { uuid: U } }));
    const verify = jest.fn();
    await expect(run(post, verify)).resolves.toEqual({ outcome: 'saved', response: { data: { uuid: U } } });
    expect(verify).not.toHaveBeenCalled();
  });

  it('lost reply, record found for this patient -> already-saved (no resend)', async () => {
    const post = jest.fn(async () => Promise.reject(network()));
    const verify = jest.fn(async () => mine);
    await expect(run(post, verify)).resolves.toMatchObject({ outcome: 'already-saved', record: mine });
    expect(post).toHaveBeenCalledTimes(1);
    expect(verify).toHaveBeenCalledWith(U);
  });

  it('504 then 404 -> not-saved (the user may Try again with the same uuid); never resends by itself', async () => {
    const post = jest.fn(async () => Promise.reject(status(504)));
    await expect(run(post, async () => Promise.reject(notFound()))).resolves.toEqual({ outcome: 'not-saved' });
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('duplicate 500 on a retry, record ours -> already-saved', async () => {
    await expect(run(async () => Promise.reject(dup500()), async () => mine)).resolves.toMatchObject({ outcome: 'already-saved' });
  });

  it('SEC-1241: found but another patient, or voided -> conflict, and the record is not returned', async () => {
    const other = await run(async () => Promise.reject(dup500()), async () => ({ uuid: U, patient: { uuid: OTHER } }));
    expect(other).toEqual({ outcome: 'conflict' });
    const voided = await run(async () => Promise.reject(network()), async () => ({ ...mine, voided: true }));
    expect(voided).toEqual({ outcome: 'conflict' });
  });

  it('duplicate 500 but the read says 404 (another patient\'s sub-resource) -> conflict', async () => {
    await expect(run(async () => Promise.reject(dup500()), async () => Promise.reject(notFound()))).resolves.toEqual({ outcome: 'conflict' });
  });

  it('natural-key 400 that is not ours (404) -> the refusal is shown as before', async () => {
    const overlap = status(400, { error: { globalErrors: [{ code: 'Visit.visitCannotOverlapAnotherVisitOfTheSamePatient' }] } });
    await expect(run(async () => Promise.reject(overlap), async () => Promise.reject(notFound()))).rejects.toBe(overlap);
  });

  it('the read itself gets no answer -> not-saved (unchecked): a same-uuid retry cannot duplicate', async () => {
    await expect(run(async () => Promise.reject(network()), async () => Promise.reject(network()))).resolves.toEqual({ outcome: 'not-saved', unchecked: true });
  });

  // security review 2026-12-16b: a check that cannot decide keeps the uuid (the first save may have landed)
  it.each([403, 500, 502, 418])('the read answers %s -> not-saved unchecked (uuid kept), never conflict', async (code) => {
    await expect(run(async () => Promise.reject(network()), async () => Promise.reject(status(code)))).resolves.toEqual({ outcome: 'not-saved', unchecked: true });
    await expect(run(async () => Promise.reject(dup500()), async () => Promise.reject(status(code)))).resolves.toEqual({ outcome: 'not-saved', unchecked: true });
  });

  it('the read answers 401 (sign-in ended) -> not-saved + signIn, the sign-in sheet is asked for; the hook keeps the uuid', async () => {
    const asked = jest.fn();
    const off = onSignInRequested(asked);
    await expect(run(async () => Promise.reject(network()), async () => Promise.reject(status(401)))).resolves.toEqual({ outcome: 'not-saved', unchecked: true, signIn: true });
    expect(asked).toHaveBeenCalledTimes(1);
    const e = await saveOnce({ uuid: U, post: async () => Promise.reject(network()), verify: async () => Promise.reject(status(401)), sameRecord: () => true }).catch((x) => x);
    expect(e).toBeInstanceOf(ClientUuidError);
    expect(e.kind).toBe('not-saved');
    expect(e.signIn).toBe(true);
    expect(isSaveConflict(e)).toBe(false);
    // after signing in, the retry sends the SAME uuid: the server's duplicate reply + read-back = already saved
    const posted: Array<string> = [];
    const second = await saveWithClientUuid({
      uuid: U,
      post: async () => {
        posted.push(U);
        return Promise.reject(dup500());
      },
      verify: async () => mine,
      sameRecord: (r: { patient?: { uuid?: string } }) => r?.patient?.uuid === P,
    });
    expect(second.outcome).toBe('already-saved');
    expect(posted).toEqual([U]);
    off();
  });

  it('saveWithLookup: the look answers 401 or 500 -> not-saved unchecked, nothing posted again until the next look', async () => {
    const post = jest.fn(async () => Promise.reject(network()));
    const e401 = await saveWithLookup({ post, lookup: async () => Promise.reject(status(401)) }).catch((x) => x);
    expect(e401.signIn).toBe(true);
    const e500 = await saveWithLookup({ post, lookup: async () => Promise.reject(status(500)) }).catch((x) => x);
    expect(e500).toMatchObject({ kind: 'not-saved', unchecked: true, signIn: false });
    // lookFirst: a match means no POST at all
    const post2 = jest.fn();
    await expect(saveWithLookup({ post: post2, lookup: async () => ({ id: 'x' }), lookFirst: true })).resolves.toMatchObject({ outcome: 'already-saved' });
    expect(post2).not.toHaveBeenCalled();
    // lost reply, look finds it: already-saved
    await expect(saveWithLookup({ post, lookup: async () => ({ id: 'x' }) })).resolves.toMatchObject({ outcome: 'already-saved' });
    // a plain refusal is rethrown, no look
    const bad = status(400, { error: { message: 'bad' } });
    const look = jest.fn();
    await expect(saveWithLookup({ post: async () => Promise.reject(bad), lookup: look })).rejects.toBe(bad);
    expect(look).not.toHaveBeenCalled();
  });

  it('a validation 4xx is rethrown as today, no read', async () => {
    const bad = status(400, { error: { message: 'Invalid Submission' } });
    const verify = jest.fn();
    await expect(run(async () => Promise.reject(bad), verify)).rejects.toBe(bad);
    expect(verify).not.toHaveBeenCalled();
  });

  it('our own abort is rethrown, no read', async () => {
    const ac = new AbortController();
    ac.abort();
    const verify = jest.fn();
    await expect(run(async () => Promise.reject(new DOMException('aborted', 'AbortError')), verify, ac.signal)).rejects.toThrow('aborted');
    expect(verify).not.toHaveBeenCalled();
  });
});

describe('saveOnce and the error text (SEC-1242)', () => {
  it('not-saved / conflict throw a ClientUuidError with no server body', async () => {
    const e1 = await saveOnce({ uuid: U, post: async () => Promise.reject(network()), verify: async () => Promise.reject(notFound()), sameRecord: () => true }).catch((e) => e);
    expect(e1).toBeInstanceOf(ClientUuidError);
    expect(e1.kind).toBe('not-saved');
    expect(e1.responseBody).toBeUndefined();
    expect(serverMessage(e1)).toBeUndefined();
    const e2 = await saveOnce({ uuid: U, post: async () => Promise.reject(dup500()), verify: async () => ({ uuid: U, patient: { uuid: OTHER } }), sameRecord: () => false }).catch((e) => e);
    expect(isSaveConflict(e2)).toBe(true);
  });

  it('serverMessage never returns duplicate-key SQL or a stack trace (raw only for the classifier)', () => {
    expect(serverMessage(dup500())).toBeUndefined();
    expect(serverMessage(dup500(), { raw: true })).toContain('Duplicate entry');
    expect(serverMessage(status(500, { error: { message: 'Boom\n\tat org.openmrs.X.y(X.java:3)' } }))).toBeUndefined();
    expect(serverMessage(status(400, { error: { message: 'Name is required' } }))).toBe('Name is required');
  });

  it('fingerprint ignores key order', () => {
    expect(fingerprint({ a: 1, b: { c: 2, d: [1, { e: 3, f: 4 }] } })).toBe(fingerprint({ b: { d: [1, { f: 4, e: 3 }], c: 2 }, a: 1 }));
    expect(fingerprint({ a: 1 })).not.toBe(fingerprint({ a: 2 }));
  });
});

describe('useClientUuid', () => {
  it('minted at mount, stable across re-renders, new only on renew or a new reset key', () => {
    const { result, rerender } = renderHook(({ k }) => useClientUuid(k), { initialProps: { k: 'p1' } });
    const first = result.current[0];
    expect(first).toMatch(UUID_V4);
    const child = result.current[2].child('obs#0');
    rerender({ k: 'p1' });
    expect(result.current[0]).toBe(first);
    expect(result.current[2].child('obs#0')).toBe(child);
    act(() => result.current[1]());
    expect(result.current[0]).not.toBe(first);
    expect(result.current[2].child('obs#0')).not.toBe(child);
    const second = result.current[0];
    rerender({ k: 'p2' });
    expect(result.current[0]).not.toBe(second);
  });

  it('editedSinceFirstTry: false on the first try and an unchanged retry, true after an edit; reset by renew', () => {
    const { result } = renderHook(() => useClientUuid());
    expect(result.current[2].editedSinceFirstTry({ pulse: 80 })).toBe(false);
    expect(result.current[2].editedSinceFirstTry({ pulse: 80 })).toBe(false);
    expect(result.current[2].editedSinceFirstTry({ pulse: 82 })).toBe(true);
    act(() => result.current[1]());
    expect(result.current[2].editedSinceFirstTry({ pulse: 82 })).toBe(false);
  });
});
