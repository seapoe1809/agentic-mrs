/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import * as fs from 'fs';
import * as path from 'path';
import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { openmrsFetch, useConfig, useSession } from '@openmrs/esm-framework';
import { setOnline, testConfig } from '../test-utils/fixtures';
import { SECOND_STEP_MS } from '../utils/within';
import MessagesScreen, { ThreadScreen, forgetReachable } from './messages.component';
import { type RelayLike, messagesStore } from './messages-store';
import { createMyIdentity, forgetColleagues, forgetMadeKeys, makeReachable } from './messaging.resource';
import { encodeNsec, identityFromNsec, newIdentity, sealMessage } from './nostr';

// BUG-0525 / 0526: one key per person, and colleagues can write to exactly that key, or the person is told that they
// cannot. Against module 1.9.9 and against 1.9.8. The "server" keeps one key and one listed address. Generated names.

const fetchMock = openmrsFetch as jest.Mock;
const ATTR = 'a9e1c021-0000-4000-8000-000000000001';
const http = (status: number, code?: string) => Object.assign(new Error(`http ${status}`), { response: { status }, responseBody: { error: { globalErrors: code ? [{ code }] : [] } } });
const lost = () => new TypeError('Failed to fetch');
const never = () => new Promise<never>(() => undefined);
type How = 'ok' | 'lost' | 'lost-done' | 'hang' | 'refused' | 'unlisted';

function server(version: '1.9.8' | '1.9.9') {
  const s = {
    nsec: null as string | null,
    listed: null as string | null,
    npub: 'ok' as How,
    holdNpub: undefined as undefined | (() => Promise<void>),
    keyRead: 'ok' as 'ok' | 'fail',
    calls: [] as Array<string>,
    staff: [] as Array<{ name: string; npub: string }>,
    byKey: 'ok' as 'ok' | 'fail',
  };
  const npubOf = () => (s.nsec ? identityFromNsec(s.nsec)!.npub : null);
  const row = (x: { name: string; npub: string }) => ({ uuid: x.name, identifier: x.name, person: { uuid: `p-${x.name}`, display: x.name }, attributes: [{ value: x.npub, attributeType: { uuid: ATTR } }] });
  fetchMock.mockImplementation(async (raw: string, init?: { method?: string; body?: { value?: string; npub?: string } }) => {
    const url = String(raw);
    s.calls.push(url.replace(/^.*\/(agenticmrs\/)?/, '').slice(0, 40));
    if (url.endsWith('/me/messaging-key')) {
      if (s.keyRead === 'fail') throw lost();
      return { data: { nsec: s.nsec, set: Boolean(s.nsec) } };
    }
    if (url.endsWith('/me/userproperty')) {
      if (version === '1.9.8') {
        s.nsec = init!.body!.value!;
        return { data: { key: 'k', set: true } };
      }
      const state = s.nsec ? 'kept' : 'stored';
      s.nsec ??= init!.body!.value!;
      if (state === 'stored') s.listed = npubOf();
      return { data: { key: 'k', set: true, state, npub: npubOf(), listed: s.listed === npubOf() } };
    }
    if (url.endsWith('/me/npub')) {
      const store = () => {
        if (version === '1.9.9' && init!.body!.npub !== npubOf()) throw http(400, 'agenticmrs.messaging.notStoredKey');
        s.listed = init!.body!.npub!;
      };
      if (s.holdNpub) await s.holdNpub();
      if (s.npub === 'hang') return never();
      if (s.npub === 'lost') throw lost();
      if (s.npub === 'refused') throw http(404);
      if (s.npub === 'unlisted') return { data: { npub: npubOf(), listed: false } };
      store();
      if (s.npub === 'lost-done') throw lost();
      return { data: { npub: s.listed, providers: ['x'], updated: 1, ...(version === '1.9.9' ? { listed: true } : {}) } };
    }
    if (url.includes('/messagingstaff?')) {
      if (version === '1.9.8') throw http(404);
      if (s.byKey === 'fail') throw lost();
      const want = url.split('npub=')[1].split(',');
      return { data: { results: s.staff.filter((x) => want.includes(x.npub)).map(row) } };
    }
    if (url.includes('/provider?')) {
      const n = Number(/startIndex=(\d+)/.exec(url)?.[1] ?? 0) / 100;
      return { data: { results: n ? [row(s.staff[n - 1])] : [], links: n < s.staff.length ? [{ rel: 'next' }] : [] } };
    }
    return { data: {} };
  });
  return { s, npubOf };
}
const relay = { onevent: undefined as ((e: never) => void) | undefined, subscribe: (_f: unknown, h: { onevent?: (e: never) => void; oneose?: () => void }) => ((relay.onevent = h.onevent), h.oneose?.(), { close: () => undefined }), publish: async () => 'ok', close: () => undefined };

beforeEach(() => {
  setOnline(true);
  forgetColleagues();
  forgetMadeKeys();
  forgetReachable();
  messagesStore.stop();
  messagesStore.setConnector(async () => relay as unknown as RelayLike);
  (useConfig as jest.Mock).mockReturnValue(testConfig());
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { uuid: 'u1', person: { display: 'Test Me' } }, currentProvider: { uuid: 'prov' } });
  fetchMock.mockReset();
});
afterEach(() => jest.useRealTimers());
afterAll(() => messagesStore.setConnector(null));
const app = (at = '/messages') =>
  render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <MemoryRouter initialEntries={[at]}>
        <Routes>
          <Route path="/messages" element={<MessagesScreen />} />
          <Route path="/messages/:pubkey" element={<ThreadScreen />} />
        </Routes>
      </MemoryRouter>
    </SWRConfig>,
  );
const cant = () => screen.queryByText(/Colleagues can’t find you yet|It is not confirmed that colleagues can find you/);

describe('BUG-0525: two phones open Messages for the first time at once', () => {
  it.each(['1.9.8', '1.9.9'] as const)('module %s, the first phone on a slow line: both use the stored key, and that one is listed', async (v) => {
    const { s, npubOf } = server(v);
    let go: () => void = () => undefined;
    let held = 0;
    s.holdNpub = () => ((held += 1) === 1 ? new Promise((r) => (go = r)) : Promise.resolve());
    const p1 = createMyIdentity('prov', ATTR, 'phone-1'); // two phones share no memory
    await act(async () => undefined);
    const p2 = createMyIdentity('prov', ATTR, 'phone-2');
    const b = await p2;
    go();
    const a = await p1;
    expect(a.identity.npub).toBe(npubOf());
    expect(b.identity.npub).toBe(npubOf());
    expect(s.listed).toBe(npubOf());
    expect([a.listed, b.listed]).toEqual([true, true]);
  });
  it('module 1.9.9: storing lists too, no second call; the first key is never replaced', async () => {
    const { s, npubOf } = server('1.9.9');
    await createMyIdentity('prov', ATTR, 'a');
    expect(s.calls).toEqual(['userproperty']);
    const first = npubOf();
    expect((await createMyIdentity('prov', ATTR, 'b')).identity.npub).toBe(first);
    expect(npubOf()).toBe(first);
  });
  it('another key is stored and it cannot be read: not set up with a key that nobody can use', async () => {
    const { s } = server('1.9.9');
    s.nsec = encodeNsec(newIdentity());
    s.keyRead = 'fail';
    await expect(createMyIdentity('prov', ATTR, 'a')).rejects.toBeTruthy();
  });
});

describe('BUG-0526: the key is stored, the address is not', () => {
  it.each(['1.9.8', '1.9.9'] as const)('module %s: opening Messages lists it, once per page load, and says nothing', async (v) => {
    const { s, npubOf } = server(v);
    s.nsec = encodeNsec(newIdentity());
    const { unmount } = app();
    await screen.findByRole('button', { name: 'New message' });
    await waitFor(() => expect(s.listed).toBe(npubOf()));
    expect(cant()).toBeNull();
    unmount();
    app();
    await screen.findByRole('button', { name: 'New message' });
    expect(s.calls.filter((c) => c === 'npub')).toHaveLength(1);
  });
  it.each(['refused', 'unlisted'] as const)('%s: said, also in a conversation; Try again repairs it', async (how) => {
    const { s, npubOf } = server('1.9.9');
    s.nsec = encodeNsec(newIdentity());
    s.npub = how;
    const { unmount } = app();
    expect(await screen.findByText('Colleagues can’t find you yet.')).toBeInTheDocument();
    unmount();
    app(`/messages/${newIdentity().npub}`);
    expect(await screen.findByText('Colleagues can’t find you yet.')).toBeInTheDocument();
    s.npub = 'ok';
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(cant()).toBeNull());
    expect(s.listed).toBe(npubOf());
  });
  it('the reply is lost twice: "not confirmed"; asked again by itself when the connection is back', async () => {
    const { s, npubOf } = server('1.9.8');
    s.nsec = encodeNsec(newIdentity());
    s.npub = 'lost';
    app();
    expect(await screen.findByText('It is not confirmed that colleagues can find you.')).toBeInTheDocument();
    s.npub = 'ok';
    act(() => void window.dispatchEvent(new Event('online')));
    await waitFor(() => expect(s.listed).toBe(npubOf()));
    await waitFor(() => expect(cant()).toBeNull());
  });
  it('no answer at all: said after the time limits, and Messages works meanwhile', async () => {
    jest.useFakeTimers();
    const { s } = server('1.9.8');
    s.nsec = encodeNsec(newIdentity());
    s.npub = 'hang';
    app();
    await act(async () => void (await jest.advanceTimersByTimeAsync(50)));
    expect(screen.getByRole('button', { name: 'New message' })).toBeInTheDocument();
    await act(async () => void (await jest.advanceTimersByTimeAsync(2 * SECOND_STEP_MS + 50)));
    expect(cant()).toBeInTheDocument();
  });
  it('another key was stored since it was read (1.9.9): that one is used and listed', async () => {
    const { s, npubOf } = server('1.9.9');
    s.nsec = encodeNsec(newIdentity());
    const r = await makeReachable(newIdentity(), ATTR);
    expect(r).toMatchObject({ listed: true });
    expect(r.identity.npub).toBe(npubOf());
    expect(s.listed).toBe(npubOf());
  });
  it('signed in without a staff record: said', async () => {
    const { s } = server('1.9.9');
    s.nsec = encodeNsec(newIdentity());
    (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { uuid: 'u1' } });
    app();
    expect(await screen.findByText('Colleagues can’t find you yet.')).toBeInTheDocument();
    expect(s.calls).not.toContain('npub');
  });
});

describe('BUG-0557: back online, the phone tries by itself', () => {
  const online = () => act(() => void window.dispatchEvent(new Event('online')));
  it('the read of the key failed: read again, and listed', async () => {
    const { s, npubOf } = server('1.9.9');
    s.nsec = encodeNsec(newIdentity());
    s.keyRead = 'fail';
    app();
    await screen.findByRole('button', { name: 'Try again' });
    const before = s.calls.length;
    s.keyRead = 'ok';
    online();
    await screen.findByRole('button', { name: 'New message' });
    expect(s.calls.length).toBeGreaterThan(before);
    await waitFor(() => expect(s.listed).toBe(npubOf()));
  });
  it.each(['stored, the reply lost', 'never stored'])('making the key: %s: set up with one key', async (how) => {
    const { s, npubOf } = server('1.9.9');
    const real = fetchMock.getMockImplementation()!;
    let cut = true;
    let first: string | null = null;
    fetchMock.mockImplementation(async (url: string, init?: never) => {
      if (cut && String(url).endsWith('/me/userproperty')) {
        if (how !== 'never stored') await real(url, init);
        first = npubOf();
        s.keyRead = 'fail';
        throw lost();
      }
      return real(url, init);
    });
    app();
    await screen.findByRole('button', { name: 'Try again' }, { timeout: 6000 });
    cut = false;
    s.keyRead = 'ok';
    online();
    await screen.findByRole('button', { name: 'New message' });
    await waitFor(() => expect(s.listed).toBe(npubOf()));
    if (first) expect(npubOf()).toBe(first);
  }, 15000);
  it('all is well: nothing is sent when the connection comes back', async () => {
    const { s } = server('1.9.9');
    s.nsec = encodeNsec(newIdentity());
    app();
    await screen.findByRole('button', { name: 'New message' });
    await waitFor(() => expect(s.calls).toContain('npub'));
    const keyReads = () => s.calls.filter((c) => /messaging-key|npub|userproperty/.test(c)).length;
    const n = keyReads();
    online();
    await act(async () => void (await new Promise((r) => setTimeout(r, 50))));
    expect(keyReads()).toBe(n);
  });
});

describe('BUG-0558: the answer comes after the phone stopped waiting', () => {
  it.each(['the key was there', 'first use'])('%s: the words go by themselves', async (how) => {
    jest.useFakeTimers();
    const { s, npubOf } = server('1.9.9');
    if (how === 'the key was there') {
      s.nsec = encodeNsec(newIdentity());
    } else {
      // stored, but the staff record does not have the address yet
      const real = fetchMock.getMockImplementation()!;
      fetchMock.mockImplementation(async (url: string, init?: never) => {
        const r = await real(url, init);
        if (String(url).endsWith('/me/userproperty')) {
          s.listed = null;
          r.data.listed = false;
        }
        return r;
      });
    }
    s.holdNpub = () => new Promise((r) => setTimeout(r, 6000));
    app();
    await act(async () => void (await jest.advanceTimersByTimeAsync(5000)));
    expect(cant()).toBeNull();
    await act(async () => void (await jest.advanceTimersByTimeAsync(12000)));
    expect(s.listed).toBe(npubOf());
    expect(cant()).toBeNull();
    const n = s.calls.length;
    await act(async () => void (await jest.advanceTimersByTimeAsync(20000)));
    expect(s.calls.length).toBe(n); // no further calls
  });
});

describe('names of senders who are not on the first page', () => {
  const far = newIdentity();
  const setup = async (v: '1.9.8' | '1.9.9', byKey: 'ok' | 'fail' = 'ok') => {
    const x = server(v);
    const me = newIdentity();
    x.s.nsec = encodeNsec(me);
    x.s.byKey = byKey;
    x.s.staff = [{ name: 'Test Near', npub: newIdentity().npub }, { name: 'Test Far', npub: far.npub }];
    app();
    await screen.findByRole('button', { name: 'New message' });
    await act(async () => sealMessage(far, me.pubkey, 'hi').forEach((w) => relay.onevent?.(w as never)));
    return x.s;
  };
  const pagesRead = () => fetchMock.mock.calls.filter(([u]) => String(u).includes('startIndex')).length;
  it('module 1.9.9: one read with exactly that address, no pages', async () => {
    await setup('1.9.9');
    expect(await screen.findByText('Test Far')).toBeInTheDocument();
    const asked = fetchMock.mock.calls.map(([u]) => String(u)).filter((u) => u.includes('messagingstaff'));
    expect(asked).toEqual([`/ws/rest/v1/agenticmrs/messagingstaff?npub=${far.npub}`]);
    expect(pagesRead()).toBe(0);
  });
  it('module 1.9.8 has no such read: the pages, as before', async () => {
    await setup('1.9.8');
    expect(await screen.findByText('Test Far')).toBeInTheDocument();
    expect(pagesRead()).toBe(2);
  });
  it('no answer: the name "didn\'t load", never "Unknown sender"', async () => {
    await setup('1.9.9', 'fail');
    expect(await screen.findByText("Name didn't load")).toBeInTheDocument();
    expect(screen.queryByText('Unknown sender')).toBeNull();
  });
});

it('BUG-0531: the text box may be narrower than its text, so Send stays on the screen (measured in a browser)', () => {
  const css = fs.readFileSync(path.join(__dirname, 'messages.scss'), 'utf8');
  expect(/\.input \{[^}]*min-width: 0;/.test(css)).toBe(true);
});
