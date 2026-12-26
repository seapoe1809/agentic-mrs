/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { openmrsFetch, useConfig, useSession } from '@openmrs/esm-framework';
import type { NostrEvent } from 'nostr-tools/core';
import LeftSaves from '../components/left-saves.component';
import { leftSaves } from '../hooks/useSaveSpot';
import { ToastHost, dismissToast, showToast } from '../kit/overlays.component';
import { setOnline, testConfig, tracked } from '../test-utils/fixtures';
import MessagesScreen, { MessagesInboxView, ThreadScreen } from './messages.component';
import { type RelayLike, messagesStore } from './messages-store';
import { createMyIdentity, forgetColleagues, forgetMadeKeys } from './messaging.resource';
import { encodeNsec, newIdentity, openWrap, sealMessage } from './nostr';

// BUG-0475 in Messages: no answer to a send is "not confirmed", the next tap looks on the relay before it sends (3), a
// result after leaving names the colleague (2), the key is never made twice (3), names of people beyond the first 100
// staff (5), "no messages" only when that is known (6). Generated names only.

const fetchMock = openmrsFetch as jest.Mock;
const me = newIdentity();
const one = newIdentity();
const far = newIdentity();
const outside = newIdentity();
const ATTR = 'a9e1c021-0000-4000-8000-000000000001';
const person = (n: string, name: string, npub?: string) => ({ uuid: n, identifier: `TEST-${n}`, person: { uuid: `x${n}`, display: name }, attributes: npub ? [{ value: npub, attributeType: { uuid: ATTR } }] : [] });
const lost = () => new TypeError('Failed to fetch');
const http = (status: number) => Object.assign(new Error(`http ${status}`), { response: { status } });

/** A relay that keeps events by id. `publish` per call: ok / lost (kept, no answer) / cut (never arrived) / refused / held. */
function fakeRelay() {
  const events = new Map<string, NostrEvent>();
  const r = {
    events,
    how: [] as Array<'ok' | 'lost' | 'cut' | 'refused' | 'held'>,
    looks: 'answer' as 'answer' | 'silent',
    lookups: 0,
    release: () => undefined as void,
    onevent: undefined as ((e: NostrEvent) => void) | undefined,
    subscribe: jest.fn((filters: Array<Record<string, unknown>>, h: Parameters<RelayLike['subscribe']>[1]) => {
      const ids = filters[0].ids as Array<string> | undefined;
      if (ids) {
        r.lookups += 1;
        if (r.looks === 'answer') {
          setTimeout(() => {
            const e = events.get(ids[0]);
            if (e) {
              h.onevent?.(e);
            }
            h.oneose?.();
          }, 0);
        } else {
          setTimeout(() => h.onclose?.('gone'), 0);
        }
      } else {
        r.onevent = h.onevent;
        h.oneose?.();
      }
      return { close: jest.fn() };
    }),
    publish: jest.fn(async (e: NostrEvent) => {
      const how = r.how.shift() ?? 'ok';
      if (how === 'refused') {
        throw new Error('blocked: not allowed');
      }
      if (how === 'held') {
        await new Promise<void>((ok) => (r.release = ok));
      }
      if (how !== 'cut') {
        events.set(e.id, e);
      }
      if (how === 'lost' || how === 'cut') {
        throw new Error('publish timed out');
      }
      return 'ok';
    }),
    close: jest.fn(),
  };
  return r;
}
/** What the colleague can read: one per message, however often it was sent. */
const theyRead = (r: ReturnType<typeof fakeRelay>) => Array.from(r.events.values()).map((e) => openWrap(e, one)?.text).filter(Boolean);

let relay: ReturnType<typeof fakeRelay>;
let pages: Array<Array<unknown>>;
let pageReads: Array<string>;
let pagesFail: boolean;
beforeEach(() => {
  setOnline(true);
  for (let id = showToast('reset'); id > 0; id--) {
    dismissToast(id);
  }
  leftSaves.resetForTests();
  forgetColleagues();
  forgetMadeKeys();
  localStorage.clear();
  messagesStore.stop();
  relay = fakeRelay();
  messagesStore.setConnector(async () => relay as unknown as RelayLike);
  pages = [[person('p1', 'Test Doctor-One', one.npub)]];
  pageReads = [];
  pagesFail = false;
  (useConfig as jest.Mock).mockReturnValue(testConfig());
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { uuid: 'u1', display: 'admin', person: { display: 'Test Me' } }, currentProvider: { uuid: 'prov-me' } });
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (raw: string) => {
    const url = String(raw);
    if (url.endsWith('/me/messaging-key')) {
      return { data: { nsec: encodeNsec(me), set: true } };
    }
    if (url.includes('/provider?')) {
      const n = Number(/startIndex=(\d+)/.exec(url)?.[1] ?? 0) / 100;
      pageReads.push(url);
      if (n && pagesFail) {
        throw lost();
      }
      return { data: { results: pages[n] ?? [], links: n + 1 < pages.length ? [{ rel: 'next' }] : [] } };
    }
    return { data: {} };
  });
});
afterAll(() => messagesStore.setConnector(null));

const start = () => act(async () => messagesStore.start(me, 'ws://localhost/relay'));
function app(at: string) {
  const Go = () => {
    const navigate = useNavigate();
    return (
      <button type="button" onClick={() => navigate('/elsewhere')}>
        go away
      </button>
    );
  };
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <MemoryRouter initialEntries={[at]}>
        <LeftSaves />
        <ToastHost />
        <Go />
        <Routes>
          <Route path="/messages" element={<MessagesScreen />} />
          <Route path="/messages/:pubkey" element={<ThreadScreen />} />
          <Route path="/elsewhere" element={<h1>Elsewhere</h1>} />
        </Routes>
      </MemoryRouter>
    </SWRConfig>,
  );
}
const type = async (words: string) => userEvent.type(await screen.findByLabelText('Message to Test Doctor-One'), words);
const send = () => userEvent.click(screen.getByRole('button', { name: 'Send' }));

describe('item 3: a message whose answer was lost', () => {
  it('the relay has it: sent, once', async () => {
    await start();
    relay.how = ['lost'];
    await act(() => messagesStore.send(one.pubkey, 'hello'));
    expect(theyRead(relay)).toEqual(['hello']);
    expect(messagesStore.get().messages.filter((m) => m.mine)).toHaveLength(1);
  });

  it('it never arrived: "not saved" after the look; the next tap sends the same event', async () => {
    await start();
    relay.how = ['cut'];
    await expect(messagesStore.send(one.pubkey, 'hello')).rejects.toMatchObject({ kind: 'not-saved', unchecked: false });
    await act(() => messagesStore.send(one.pubkey, 'hello'));
    expect(theyRead(relay)).toEqual(['hello']);
    expect(relay.publish.mock.calls[0][0].id).toBe(relay.publish.mock.calls[1][0].id);
  });

  it('the library must not call a silent relay "not there" (its own timer is switched off)', async () => {
    await start();
    relay.how = ['lost'];
    await act(() => messagesStore.send(one.pubkey, 'hello'));
    relay.subscribe.mock.calls.forEach(([, h]) => expect(h.eoseTimeout).toBeGreaterThan(1e9));
  });

  it('refused by the relay: surely not sent, and nothing is looked up', async () => {
    await start();
    relay.how = ['refused'];
    await expect(messagesStore.send(one.pubkey, 'hello')).rejects.toMatchObject({ kind: 'not-saved', unchecked: false });
    expect(relay.lookups).toBe(0);
  });

  it('on screen: "Not confirmed", never "Not sent"; the second tap looks and sends nothing', async () => {
    app(`/messages/${one.npub}`);
    await type('hello');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled());
    relay.how = ['lost'];
    relay.looks = 'silent';
    await send();
    expect(await screen.findByText(/^Not confirmed\. There was no answer/)).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('Not sent');
    expect(screen.getByLabelText('Message to Test Doctor-One')).toHaveValue('hello');
    relay.looks = 'answer';
    const published = relay.publish.mock.calls.length;
    await send();
    await waitFor(() => expect(screen.getByLabelText('Message to Test Doctor-One')).toHaveValue(''));
    expect(theyRead(relay)).toEqual(['hello']);
    expect(relay.publish.mock.calls.length).toBe(published + 1); // my own copy only
  });

  it('still no answer to the look: nothing is sent', async () => {
    await start();
    relay.how = ['lost'];
    relay.looks = 'silent';
    await expect(messagesStore.send(one.pubkey, 'hello')).rejects.toMatchObject({ unchecked: true });
    await expect(messagesStore.send(one.pubkey, 'hello')).rejects.toMatchObject({ unchecked: true });
    expect(relay.publish).toHaveBeenCalledTimes(1);
  });

  it('the text was changed and the first did arrive: said, shown, and nothing sent without a new tap', async () => {
    app(`/messages/${one.npub}`);
    await type('hello');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled());
    relay.how = ['lost'];
    relay.looks = 'silent';
    await send();
    await screen.findByText(/^Not confirmed\./);
    relay.looks = 'answer';
    await type(' again');
    await send();
    expect(await screen.findByText(/^Your first message did arrive/)).toBeInTheDocument();
    expect(theyRead(relay)).toEqual(['hello']);
    await send();
    await waitFor(() => expect(theyRead(relay)).toEqual(['hello', 'hello again']));
  });
});

describe('item 2: leaving the conversation while it is sent', () => {
  it.each([
    ['sent', 'ok', undefined],
    ['refused', 'refused', 'not-saved'],
    ['no answer', 'lost', 'not-confirmed'],
  ] as const)('%s: stays where the user went and names the colleague', async (_n, end, state) => {
    app(`/messages/${one.npub}`);
    await type('hello');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled());
    let settle: () => void = () => undefined;
    relay.publish.mockImplementationOnce(
      (e: NostrEvent) =>
        new Promise<string>((ok, no) => {
          settle = () => (end === 'ok' ? (relay.events.set(e.id, e), ok('ok')) : no(new Error(end === 'refused' ? 'blocked: no' : 'publish timed out')));
        }),
    );
    relay.looks = 'silent';
    await send();
    await userEvent.click(screen.getByText('go away'));
    await act(async () => settle());
    if (state) {
      await waitFor(() => expect(leftSaves.get()[0]).toMatchObject({ state, patientName: 'Test Doctor-One', typed: 'hello' }));
    } else {
      expect(await screen.findByText('Message sent to Test Doctor-One.')).toBeInTheDocument();
    }
    expect(screen.getByRole('heading', { name: 'Elsewhere' })).toBeInTheDocument();
  });
});

describe('item 3: the message key', () => {
  let stored: string | null;
  let puts: Array<string>;
  const server = (first: 'lost' | 'cut', readBack = true) => {
    stored = null;
    puts = [];
    fetchMock.mockImplementation(async (raw: string, init?: { body?: { value: string } }) => {
      const url = String(raw);
      if (url.endsWith('/me/userproperty')) {
        puts.push(init!.body!.value);
        const cut = puts.length === 1;
        if (!(cut && first === 'cut')) {
          stored = init!.body!.value;
        }
        if (cut) {
          throw lost();
        }
      }
      if (url.endsWith('/me/messaging-key')) {
        if (!readBack) {
          throw lost();
        }
        return { data: { nsec: stored, set: Boolean(stored) } };
      }
      return { data: {} };
    });
  };
  it('stored, reply lost: that key is used', async () => {
    server('lost');
    const r = await createMyIdentity('prov', ATTR, 'u1');
    expect(encodeNsec(r.identity)).toBe(stored);
    expect(puts).toHaveLength(1);
  });
  it('another key is there already: that one is used, never replaced', async () => {
    server('cut');
    stored = encodeNsec(far);
    expect((await createMyIdentity('prov', ATTR, 'u1')).identity.npub).toBe(far.npub);
    expect(puts).toHaveLength(1);
  });
  it('no check possible: not confirmed; a second try sends the same key', async () => {
    server('lost', false);
    await expect(createMyIdentity('prov', ATTR, 'u1')).rejects.toMatchObject({ unchecked: true });
    await createMyIdentity('prov', ATTR, 'u1');
    expect(puts[1]).toBe(puts[0]);
  });
  it('two screens at once make one key', async () => {
    fetchMock.mockResolvedValue({ data: { set: true } });
    const [a, b] = await Promise.all([createMyIdentity('prov', ATTR, 'u1'), createMyIdentity('prov', ATTR, 'u1')]);
    expect(a.identity.npub).toBe(b.identity.npub);
  });
  it('reply about the public key lost twice: "unsure", not "not listed"', async () => {
    fetchMock.mockImplementation(async (u: string) => {
      if (String(u).endsWith('/me/npub')) {
        throw lost();
      }
      return { data: {} };
    });
    expect((await createMyIdentity('prov', ATTR, 'u1')).listed).toBe('unsure');
  });
  it('on screen: Try again reads the stored key first and makes no new one', async () => {
    let reads = 0;
    puts = [];
    fetchMock.mockImplementation(async (raw: string, init?: { body?: { value: string } }) => {
      const url = String(raw);
      if (url.endsWith('/me/userproperty')) {
        puts.push(init!.body!.value);
        throw lost();
      }
      if (url.endsWith('/me/messaging-key')) {
        reads += 1;
        if (reads === 1) {
          return { data: { nsec: null, set: false } };
        }
        if (reads === 2) {
          throw lost();
        }
        return { data: { nsec: puts[0], set: true } };
      }
      return { data: { results: [] } };
    });
    app('/messages');
    expect(await screen.findByText('Not confirmed. The server did not answer.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: 'New message' })).toBeInTheDocument();
    expect(puts).toHaveLength(1);
  });
});

describe('item 5: a sender who is not on the first page of staff', () => {
  const write = (from: typeof me, text: string) => act(async () => sealMessage(from, me.pubkey, text).forEach((w) => relay.onevent?.(w)));
  const pagesOf = () => pageReads.filter((u) => u.includes('startIndex'));

  it('found on a later page; reading stops there; the same fields; kept for the conversation', async () => {
    pages = [[person('p1', 'Test Doctor-One', one.npub)], [person('p2', 'Test Two')], [person('p3', 'Test Far-Away', far.npub)], [person('p4', 'Test Four')]];
    app('/messages');
    await screen.findByRole('button', { name: 'New message' });
    await write(far, 'hi');
    expect(await screen.findByText('Test Far-Away')).toBeInTheDocument();
    expect(pagesOf()).toHaveLength(2);
    const fields = (u: string) => /v=(custom:.*?)&/.exec(u)?.[1];
    expect(fields(pagesOf()[0])).toBe(fields(pageReads.find((u) => !u.includes('startIndex'))!));
    expect(screen.queryByText('Unknown sender')).toBeNull();
  });

  it('everybody is on the first page: nothing more is read', async () => {
    pages = [[person('p1', 'Test Doctor-One', one.npub)], [person('p2', 'Test Two')]];
    app('/messages');
    await screen.findByRole('button', { name: 'New message' });
    await write(one, 'hi');
    expect(await screen.findByText('Test Doctor-One')).toBeInTheDocument();
    expect(pagesOf()).toHaveLength(0);
  });

  it('nobody has the key: "Unknown sender", asked once', async () => {
    pages = [[person('p1', 'Test Doctor-One', one.npub)], [person('p2', 'Test Two')]];
    app('/messages');
    await screen.findByRole('button', { name: 'New message' });
    await write(outside, 'hi');
    expect(await screen.findByText('Unknown sender')).toBeInTheDocument();
    await write(outside, 'again');
    expect(pagesOf()).toHaveLength(1);
  });

  it('the read failed: the name "didn\'t load", with Try again; not "Unknown sender"', async () => {
    pages = [[person('p1', 'Test Doctor-One', one.npub)], [person('p3', 'Test Far-Away', far.npub)]];
    pagesFail = true;
    app('/messages');
    await screen.findByRole('button', { name: 'New message' });
    await write(far, 'hi');
    expect(await screen.findByText("Name didn't load")).toBeInTheDocument();
    expect(screen.queryByText('Unknown sender')).toBeNull();
    pagesFail = false;
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Test Far-Away')).toBeInTheDocument();
  });
});

describe('item 6: "no messages" only when that is known', () => {
  const view = (over: Partial<React.ComponentProps<typeof MessagesInboxView>>) =>
    render(
      <MemoryRouter>
        <MessagesInboxView identity="ready" threads={[]} loaded status="connected" online colleagues={tracked({ data: [] })} onOpen={jest.fn()} onCompose={jest.fn()} onRetry={jest.fn()} onRetryIdentity={jest.fn()} {...over} />
      </MemoryRouter>,
    );
  it.each([
    ['relay down', { status: 'offline' as const, loaded: false }, false],
    ['relay lost after loading', { status: 'offline' as const }, false],
    ['phone offline', { online: false }, false],
    ['reconnecting', { status: 'connecting' as const }, false],
    ['loaded', {}, true],
  ])('%s', (_n, over, says) => {
    view(over);
    expect(Boolean(screen.queryByText('No messages yet.'))).toBe(says);
  });
});
