/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * BUG-0103: a 401 while the phone app is on screen must not reach the O3 framework's redirect to login. These tests run
 * the framework's REAL openmrsFetch (the published @openmrs/esm-api build, redirectAuthFailure on, as on the server)
 * over a fake window.fetch, so the redirect the unit tests of screens cannot see (they mock openmrsFetch) is checked.
 * Synthetic data only.
 */
import { navigate } from '@openmrs/esm-navigation';
// eslint-disable-next-line import/no-unresolved
import { openmrsFetch as frameworkOpenmrsFetch } from '../../node_modules/@openmrs/esm-api/dist/openmrs-fetch.js';
import { SessionEndedError, guardsRequest, installAuthGuard, isSessionEnded, phoneAppOnScreen } from './auth-guard';
import { onSignInRequested } from './reauth';
import { saveWithClientUuid } from './client-uuid';
import { httpStatus } from './errors';

jest.mock('@openmrs/esm-config', () => ({
  ...jest.requireActual('@openmrs/esm-config'),
  getConfig: jest.fn(async () => ({
    redirectAuthFailure: { enabled: true, url: '', errors: [401], resolvePromise: false },
    followRedirects: true,
  })),
}));
jest.mock('@openmrs/esm-navigation', () => ({ ...jest.requireActual('@openmrs/esm-navigation'), navigate: jest.fn(), clearHistory: jest.fn() }));

const P = '00000000-0000-4000-8000-0000000000d1';
const U = '00000000-0000-4000-8000-0000000000d2';
const nav = navigate as jest.Mock;

const reply = (status: number, body: unknown = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  statusText: '',
  headers: { get: () => null },
  clone: () => ({ text: async () => JSON.stringify(body) }),
});

let server: jest.Mock;
let asked: jest.Mock;
let off: () => void;
const realFetch = window.fetch;

beforeEach(() => {
  nav.mockReset();
  server = jest.fn();
  window.fetch = server as unknown as typeof fetch;
  installAuthGuard();
  asked = jest.fn();
  off = onSignInRequested(asked);
  window.history.pushState({}, '', '/openmrs/spa/agenticmrs/patient/p1/notes/new');
});
afterEach(() => {
  off();
  window.fetch = realFetch;
  window.history.pushState({}, '', '/');
});

const flush = () => new Promise((r) => setTimeout(r, 20));

describe('BUG-0103: 401 inside the phone app', () => {
  it('a REST read that gets 401 rejects with status 401; the framework does not navigate to login; sign-in is asked', async () => {
    server.mockResolvedValue(reply(401, { error: { message: 'User is not logged in' } }));
    const err = await frameworkOpenmrsFetch(`/ws/rest/v1/encounter/${U}?v=custom:(uuid)`).catch((e: unknown) => e);
    expect(isSessionEnded(err)).toBe(true);
    expect(httpStatus(err)).toBe(401);
    await flush();
    expect(nav).not.toHaveBeenCalled();
    expect(asked).toHaveBeenCalledWith('session');
  });

  it('FHIR reads too', async () => {
    server.mockResolvedValue(reply(401));
    const err = await frameworkOpenmrsFetch(`/ws/fhir2/R4/Patient/${P}`).catch((e: unknown) => e);
    expect(httpStatus(err)).toBe(401);
    await flush();
    expect(nav).not.toHaveBeenCalled();
  });

  it('the lost-reply read-back that gets 401 ends "not saved, sign in again" with the same uuid; no redirect (the form stays)', async () => {
    server.mockImplementation(async (url: string) => (url.includes(`/encounter/${U}`) ? reply(401) : reply(200)));
    const res = await saveWithClientUuid({
      uuid: U,
      post: () => Promise.reject(new TypeError('Failed to fetch')), // the first POST's reply was lost
      verify: (u) => frameworkOpenmrsFetch(`/ws/rest/v1/encounter/${u}?v=custom:(uuid,voided,patient:(uuid))`),
      sameRecord: () => true,
    });
    expect(res).toEqual({ outcome: 'not-saved', unchecked: true, signIn: true });
    await flush();
    expect(nav).not.toHaveBeenCalled();
    expect(asked).toHaveBeenCalledWith('save'); // the save's own reason (its copy says "tap Save again")
  });

  it('200 and other errors pass through unchanged', async () => {
    server.mockResolvedValueOnce(reply(200, { uuid: U }));
    const ok = await frameworkOpenmrsFetch(`/ws/rest/v1/encounter/${U}`);
    expect(ok.data).toEqual({ uuid: U });
    server.mockResolvedValueOnce(reply(403, { error: { message: 'Privileges required' } }));
    const forbidden = await frameworkOpenmrsFetch(`/ws/rest/v1/encounter/${U}`).catch((e: unknown) => e);
    expect(httpStatus(forbidden)).toBe(403);
    expect(isSessionEnded(forbidden)).toBe(false);
    expect(asked).not.toHaveBeenCalled();
  });
});

describe('BUG-0103: what the guard leaves alone', () => {
  it('stock O3 pages ("Full system"): the framework redirect to login is unchanged', async () => {
    window.history.pushState({}, '', '/openmrs/spa/home');
    server.mockResolvedValue(reply(401));
    void frameworkOpenmrsFetch('/ws/rest/v1/visit?patient=x'); // the framework keeps this one pending, as before
    await flush();
    expect(nav).toHaveBeenCalledWith({ to: '${openmrsSpaBase}/login' });
    expect(asked).not.toHaveBeenCalled();
  });

  it('the session endpoint, other origins and non-API paths are never touched', () => {
    expect(guardsRequest('/openmrs/ws/rest/v1/session?v=custom:(uuid)')).toBe(false);
    expect(guardsRequest('/openmrs/ws/rest/v1/session')).toBe(false);
    expect(guardsRequest('https://elsewhere.example/openmrs/ws/rest/v1/visit')).toBe(false);
    expect(guardsRequest('/openmrs/spa/importmap.json')).toBe(false);
    expect(guardsRequest('/openmrs/ws/rest/v1/sessionlocation')).toBe(true);
    expect(guardsRequest('/openmrs//ws/rest/v1/visit')).toBe(true);
    expect(guardsRequest('/openmrs/ws/fhir2/R4/Observation?patient=x')).toBe(true);
  });

  it('phone app on screen = under <spaBase>agenticmrs/', () => {
    expect(phoneAppOnScreen('/openmrs/spa/agenticmrs/today')).toBe(true);
    expect(phoneAppOnScreen('/openmrs/spa/agenticmrs')).toBe(true);
    expect(phoneAppOnScreen('/openmrs/spa/agenticmrsx/today')).toBe(false);
    expect(phoneAppOnScreen('/openmrs/spa/patient/x/chart')).toBe(false);
  });

  it('installs once (idempotent); no fetch = no-op', () => {
    const wrapped = window.fetch;
    expect(installAuthGuard()).toBe(true);
    expect(window.fetch).toBe(wrapped);
    expect(installAuthGuard({} as Window & typeof globalThis)).toBe(false);
  });

  it('SessionEndedError carries no server text', () => {
    const e = new SessionEndedError('/openmrs/ws/rest/v1/encounter/x?v=full');
    expect(e.message).toBe('Sign-in ended (401) for /openmrs/ws/rest/v1/encounter/x');
    expect(e.responseBody).toBeNull();
  });
});
