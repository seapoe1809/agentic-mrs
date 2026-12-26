/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { openmrsFetch, refetchCurrentUser, setUserProperties, useConfig, useSession } from '@openmrs/esm-framework';
import type { NostrEvent } from 'nostr-tools/core';
import { renderInApp } from '../test-utils/render';
import { setOnline, testConfig, tracked } from '../test-utils/fixtures';
import { cleanAction, parseAssistResponse } from '../assistant/contract';
import { executeAction } from '../assistant/executors';
import { ColleaguePicker, MessagesInboxView, ThreadView } from './messages.component';
import MessagesScreen from './messages.component';
import { type RelayLike, messagesStore } from './messages-store';
import { type Colleague, createMyIdentity, mapColleagues } from './messaging.resource';
import { type DirectMessage, chartLink, encodeNsec, groupThreads, newIdentity, openWrap, sealMessage } from './nostr';

const fetchMock = openmrsFetch as jest.Mock;
const NOW = new Date('2026-12-04T10:00:00Z');
const at = (iso: string) => Math.floor(new Date(iso).getTime() / 1000);
const me = newIdentity();
const one = newIdentity();
const two = newIdentity();
const colleagues: Array<Colleague> = [
  { providerUuid: 'p1', personUuid: 'x1', name: 'Test Doctor-One', identifier: 'AMRS-DR-0001', category: 'Doctor', pubkey: one.pubkey, email: 'test.doctor-one@example.org' },
  { providerUuid: 'p2', personUuid: 'x2', name: 'Test Nurse-Two', identifier: 'AMRS-NU-0002', category: 'Nurse', pubkey: two.pubkey, email: null },
  { providerUuid: 'p3', personUuid: 'x3', name: 'Test Doctor-Three', identifier: 'AMRS-DR-0003', category: 'Doctor', pubkey: null, email: 'test.doctor-three@example.org' },
];
const dm = (id: string, peer: string, iso: string, mine = false, text = `text ${id}`): DirectMessage => ({ id, from: mine ? me.pubkey : peer, peer, at: at(iso), mine, text });

beforeEach(() => {
  setOnline(true);
  fetchMock.mockReset();
  (useConfig as jest.Mock).mockReturnValue(testConfig());
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { uuid: 'u1', display: 'admin', person: { display: 'Super User' } } });
  messagesStore.stop();
});

describe('Inbox', () => {
  const view = (over: Partial<React.ComponentProps<typeof MessagesInboxView>> = {}) =>
    renderInApp(
      <MessagesInboxView
        identity="ready"
        threads={[]}
        loaded
        status="connected"
        online
        colleagues={tracked({ data: colleagues })}
        onOpen={jest.fn()}
        onCompose={jest.fn()}
        onRetry={jest.fn()}
        onRetryIdentity={jest.fn()}
        now={NOW}
        {...over}
      />,
      '/messages',
    );

  it('threads by colleague: name, unread badge, last message preview, newest first', async () => {
    const onOpen = jest.fn();
    const threads = groupThreads(
      [dm('a', one.pubkey, '2026-12-04T09:00:00Z'), dm('b', one.pubkey, '2026-12-04T09:30:00Z', false, 'Bed 4 ready?'), dm('c', two.pubkey, '2026-12-04T08:00:00Z', true, 'On my way')],
      {},
    );
    view({ threads, onOpen });
    const rows = screen.getAllByRole('button', { name: /Test (Doctor-One|Nurse-Two)/ });
    expect(rows[0]).toHaveAccessibleName(/Test Doctor-One, 2 unread: Bed 4 ready\?/);
    expect(rows[1]).toHaveAccessibleName(/Test Nurse-Two: You: On my way/);
    expect(screen.getAllByText('2 unread').length).toBeGreaterThanOrEqual(2); // crumb + row badge
    await userEvent.click(rows[0]);
    expect(onOpen).toHaveBeenCalledWith(one.pubkey);
  });

  it('empty state offers to message a colleague; FAB opens compose', async () => {
    const onCompose = jest.fn();
    view({ onCompose });
    expect(screen.getByText(/No messages yet/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Message a colleague' }));
    await userEvent.click(screen.getByRole('button', { name: 'New message' }));
    expect(onCompose).toHaveBeenCalledTimes(2);
  });

  it('relay down: warning with Try again; connecting: status line', async () => {
    const onRetry = jest.fn();
    const { unmount } = view({ status: 'offline', onRetry });
    expect(screen.getByText("Messages can't connect right now.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalled();
    unmount();
    view({ status: 'connecting', loaded: false });
    expect(screen.getByText('Connecting to messages…')).toBeInTheDocument();
  });

  it('identity states: setting up, no provider record, failed with retry, not listed yet', async () => {
    const r1 = view({ identity: 'creating' });
    expect(screen.getByText('Setting up secure messaging on this account…')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'New message' })).not.toBeInTheDocument();
    r1.unmount();
    const r2 = view({ identity: 'no-provider' });
    expect(screen.getByText('Messaging is for clinic staff with a provider record.')).toBeInTheDocument();
    r2.unmount();
    const onRetryIdentity = jest.fn();
    const r3 = view({ identity: 'failed', onRetryIdentity });
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetryIdentity).toHaveBeenCalled();
    r3.unmount();
    view({ listed: false });
    expect(screen.getByText('Colleagues can’t find you yet.')).toBeInTheDocument();
  });
});

describe('Colleague picker', () => {
  it('search by name / role; colleagues without a key are email-only; me excluded', async () => {
    const onPick = jest.fn();
    renderInApp(<ColleaguePicker open onClose={jest.fn()} colleagues={tracked({ data: colleagues })} me={two.pubkey} onPick={onPick} />, '/messages');
    expect(screen.queryByText('Test Nurse-Two')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Test Doctor-Three/ })).toHaveTextContent('Email only');
    await act(() => new Promise((r) => setTimeout(r, 60))); // the sheet moves focus in after 30 ms
    await userEvent.type(screen.getByLabelText('Search colleagues'), 'Dr Nobody');
    expect(screen.getByText(/No colleague matches/)).toBeInTheDocument();
    await userEvent.clear(screen.getByLabelText('Search colleagues'));
    await userEvent.type(screen.getByLabelText('Search colleagues'), 'Doctor-One');
    await userEvent.click(screen.getByRole('button', { name: /Test Doctor-One/ }));
    expect(onPick).toHaveBeenCalledWith(colleagues[0]);
  });

  it('BUG-0432: no messages and no email: says so and is not a button; an email-only colleague still opens', async () => {
    const onPick = jest.fn();
    const nobody: Colleague = { providerUuid: 'p4', personUuid: 'x4', name: 'Test Nurse-Four', identifier: 'AMRS-NU-0004', category: 'Nurse', pubkey: null, email: null };
    renderInApp(<ColleaguePicker open onClose={jest.fn()} colleagues={tracked({ data: [...colleagues, nobody] })} onPick={onPick} />, '/messages');
    const row = screen.getByText('Test Nurse-Four').closest('li') as HTMLElement;
    expect(row).toHaveTextContent("Can't be reached here yet");
    expect(row).not.toHaveTextContent('Email only');
    expect(screen.queryByRole('button', { name: /Test Nurse-Four/ })).not.toBeInTheDocument();
    await userEvent.click(row);
    expect(onPick).not.toHaveBeenCalled();
    // messages but no email: as before, no chip
    expect(screen.getByRole('button', { name: /Test Nurse-Two/ })).not.toHaveTextContent(/Email only|reached/);
    await userEvent.click(screen.getByRole('button', { name: /Test Doctor-Three/ }));
    expect(onPick).toHaveBeenCalledWith(colleagues[2]);
  });

  it('staff list failure has a retry', async () => {
    const retry = jest.fn();
    renderInApp(<ColleaguePicker open onClose={jest.fn()} colleagues={tracked({ error: new Error('x'), retry })} onPick={jest.fn()} />, '/messages');
    await userEvent.click(screen.getByRole('button', { name: /try again/i }));
    expect(retry).toHaveBeenCalled();
  });
});

describe('Thread', () => {
  const view = (over: Partial<React.ComponentProps<typeof ThreadView>> = {}) => {
    const props = {
      peer: one.pubkey,
      colleague: colleagues[0],
      messages: [dm('a', one.pubkey, '2026-12-04T09:00:00Z', false, `About this one ${chartLink('0a1b2c3d-1111-4222-8333-444455556666')}`), dm('b', one.pubkey, '2026-12-04T09:05:00Z', true, 'Seen')],
      status: 'connected' as const,
      online: true,
      myName: 'Super User',
      onSend: jest.fn(() => Promise.resolve()),
      onRetry: jest.fn(),
      onOpenChart: jest.fn(),
      now: NOW,
      ...over,
    };
    renderInApp(<ThreadView {...props} />, `/messages/x`);
    return props;
  };

  it('bubbles, chart links as an in-app button, Email = mailto with subject and no body', async () => {
    const p = view();
    const list = screen.getByRole('list', { name: 'Conversation with Test Doctor-One' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    await userEvent.click(screen.getByRole('button', { name: 'Open patient chart' }));
    expect(p.onOpenChart).toHaveBeenCalledWith('0a1b2c3d-1111-4222-8333-444455556666');
    const email = screen.getByRole('link', { name: 'Email' });
    expect(email).toHaveAttribute('href', 'mailto:test.doctor-one@example.org?subject=Message%20from%20Super%20User');
  });

  it('Send: only on the tap, with the typed text; clears after', async () => {
    const p = view();
    const box = screen.getByLabelText('Message to Test Doctor-One');
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    await userEvent.type(box, 'Can you see bed 4?');
    expect(p.onSend).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(p.onSend).toHaveBeenCalledWith('Can you see bed 4?');
    await waitFor(() => expect(box).toHaveValue(''));
  });

  it('failed send keeps the text and says so', async () => {
    view({ onSend: jest.fn(() => Promise.reject(new Error('relay'))) });
    const box = screen.getByLabelText('Message to Test Doctor-One');
    await userEvent.type(box, 'hello');
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText('Not sent. Your text is kept. Try again.')).toBeInTheDocument();
    expect(box).toHaveValue('hello');
  });

  it('offline or relay down: Send disabled, relay warning', () => {
    view({ status: 'offline' });
    expect(screen.getByText("Messages can't connect right now.")).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
  });

  it('assistant draft is prefilled and labelled; nothing is sent before the tap', async () => {
    const p = view({ draft: { text: 'Running 10 minutes late', fromAssistant: true } });
    expect(screen.getByText('Draft from Assistant: check it, then tap Send')).toBeInTheDocument();
    expect(screen.getByLabelText('Message to Test Doctor-One')).toHaveValue('Running 10 minutes late');
    expect(p.onSend).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(p.onSend).toHaveBeenCalledWith('Running 10 minutes late');
  });

  it('"about this patient" attaches a chart link only (UUID path), removable', async () => {
    const uuid = '0a1b2c3d-1111-4222-8333-444455556666';
    const p = view({ messages: [], draft: { patientUuid: uuid } });
    expect(screen.getByText(/Patient chart link attached/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(p.onSend).toHaveBeenCalledWith(`http://localhost/openmrs/spa/agenticmrs/patient/${uuid}/summary`);
  });
});

describe('messages store (relay)', () => {
  function fakeRelay() {
    const published: Array<NostrEvent> = [];
    let onevent: ((e: NostrEvent) => void) | undefined;
    let oneose: (() => void) | undefined;
    const relay: RelayLike & { emit: (e: NostrEvent) => void; drop: () => void; published: Array<NostrEvent>; filters?: unknown } = {
      published,
      subscribe: (filters, h) => {
        relay.filters = filters;
        onevent = h.onevent;
        oneose = h.oneose;
        return { close: jest.fn() };
      },
      publish: jest.fn(async (e: NostrEvent) => {
        published.push(e);
        return 'ok';
      }),
      close: jest.fn(),
      emit: (e) => {
        onevent?.(e);
        oneose?.();
      },
      drop: () => relay.onclose?.(),
    };
    return relay;
  }

  afterEach(() => messagesStore.setConnector(null));

  it('connects, decrypts incoming gift wraps, counts unread, marks read, sends encrypted (both copies)', async () => {
    const relay = fakeRelay();
    messagesStore.setConnector(async () => relay);
    await act(async () => messagesStore.start(me, 'ws://localhost/relay'));
    expect(messagesStore.get().status).toBe('connected');
    expect(relay.filters).toEqual([{ kinds: [1059], '#p': [me.pubkey] }]);
    act(() => sealMessage(one, me.pubkey, 'hello from one').forEach((w) => relay.emit(w)));
    expect(messagesStore.get().messages).toHaveLength(1); // the sender's own copy is not readable by me
    expect(groupThreads(messagesStore.get().messages, messagesStore.get().lastRead)[0].unread).toBe(1);
    act(() => messagesStore.markRead(one.pubkey));
    expect(groupThreads(messagesStore.get().messages, messagesStore.get().lastRead)[0].unread).toBe(0);

    await act(() => messagesStore.send(one.pubkey, 'reply'));
    expect(relay.published).toHaveLength(2);
    expect(relay.published.every((e) => e.kind === 1059 && !e.content.includes('reply'))).toBe(true);
    expect(openWrap(relay.published[0], one)?.text).toBe('reply');
    expect(messagesStore.get().messages.find((m) => m.mine)?.text).toBe('reply');
  });

  it('relay drop -> offline, then reconnect on retry; send refuses while offline', async () => {
    const relay = fakeRelay();
    messagesStore.setConnector(async () => relay);
    await act(async () => messagesStore.start(me, 'ws://localhost/relay'));
    act(() => relay.drop());
    expect(messagesStore.get().status).toBe('offline');
    await expect(messagesStore.send(one.pubkey, 'x')).rejects.toThrow();
    await act(async () => messagesStore.retry());
    expect(messagesStore.get().status).toBe('connected');
  });

  it('connect failure -> offline', async () => {
    messagesStore.setConnector(async () => {
      throw new Error('refused');
    });
    await act(async () => messagesStore.start(me, 'ws://localhost/relay'));
    expect(messagesStore.get().status).toBe('offline');
  });
});

describe('identity + directory', () => {
  it('maps providers: npub attribute -> pubkey, email person attribute, skips UNKNOWN/retired', () => {
    const attr = 'a9e1c021-0000-4000-8000-000000000001';
    const list = mapColleagues(
      {
        results: [
          { uuid: 'u', identifier: 'UNKNOWN', person: { uuid: 'pp', display: 'Unknown Provider' } },
          { uuid: 'r', identifier: 'R', retired: true, person: { uuid: 'pr', display: 'Retired' } },
          {
            uuid: 'p1',
            identifier: 'AMRS-DR-0001',
            person: { uuid: 'x1', display: 'Test Doctor-One', attributes: [{ value: 'test.doctor-one@example.org', attributeType: { display: 'email' } }] },
            attributes: [
              { value: one.npub, attributeType: { uuid: attr } },
              { value: 'Doctor', attributeType: { uuid: 'a9e1c005-0000-4000-8000-000000000001' } },
            ],
          },
        ],
      },
      attr,
    );
    expect(list).toEqual([{ providerUuid: 'p1', personUuid: 'x1', name: 'Test Doctor-One', identifier: 'AMRS-DR-0001', category: 'Doctor', pubkey: one.pubkey, email: 'test.doctor-one@example.org' }]);
  });

  const httpErr = (status: number) => Object.assign(new Error(`http ${status}`), { response: { status } });

  it('first open without a key (TASK-0058): own-settings endpoints only: one property key, own npub; no /user or /provider call', async () => {
    (setUserProperties as jest.Mock).mockReset();
    (refetchCurrentUser as jest.Mock).mockReset().mockResolvedValue({});
    fetchMock.mockResolvedValueOnce({ data: { key: 'agenticmrs.nostr.nsec', set: true } }).mockResolvedValueOnce({ data: { npub: 'x', providers: ['prov1'], updated: 1 } });
    // BUG-0525: an older module does not say which key it kept, so the stored one is read once more
    fetchMock.mockImplementationOnce(async () => ({ data: { nsec: (fetchMock.mock.calls[0][1] as { body: { value: string } }).body.value, set: true } }));
    const r = await createMyIdentity('prov1', 'attr1');
    expect(fetchMock).toHaveBeenNthCalledWith(1, '/ws/rest/v1/agenticmrs/me/userproperty', expect.objectContaining({ method: 'POST', body: { key: 'agenticmrs.nostr.nsec', value: encodeNsec(r.identity) } }));
    expect(fetchMock).toHaveBeenNthCalledWith(2, '/ws/rest/v1/agenticmrs/me/npub', expect.objectContaining({ method: 'POST', body: { npub: r.identity.npub, attributeType: 'attr1' } }));
    expect(fetchMock).toHaveBeenNthCalledWith(3, '/ws/rest/v1/agenticmrs/me/messaging-key', expect.anything());
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(setUserProperties).not.toHaveBeenCalled();
    expect(refetchCurrentUser).not.toHaveBeenCalled(); // episodes 1.8.2: the session never carries the key; the next open reads /me/messaging-key
    expect(r.listed).toBe(true);
  });

  it('own-settings endpoint missing (404): rejects; no whole-map /user save and no /provider write (TASK-0068: no fallback)', async () => {
    (setUserProperties as jest.Mock).mockReset();
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes('/agenticmrs/me/')) {
        throw httpErr(404);
      }
      return { data: {} };
    });
    await expect(createMyIdentity('prov1', 'attr1')).rejects.toThrow('http 404');
    expect(setUserProperties).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls.map(([u]) => String(u))).toEqual(['/ws/rest/v1/agenticmrs/me/userproperty']);
  });

  it('npub endpoint missing (404): key saved, not listed, no /provider write', async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith('/agenticmrs/me/npub')) {
        throw httpErr(404);
      }
      return { data: { set: true } };
    });
    const r = await createMyIdentity('prov1', 'attr1');
    expect(r.listed).toBe(false);
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes('/provider/'))).toBe(false);
  });

  it('npub publish refused (403): key still saved, not listed, no fallback write to the provider record', async () => {
    (setUserProperties as jest.Mock).mockReset();
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith('/agenticmrs/me/npub')) {
        throw httpErr(403);
      }
      return { data: { set: true } };
    });
    const r = await createMyIdentity('prov1', 'attr1');
    expect(r.listed).toBe(false);
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes('/provider/'))).toBe(false);
    expect(setUserProperties).not.toHaveBeenCalled();
  });

  it('key save refused (403): rejects (Messages offers "try again"); the whole property map is never re-posted', async () => {
    (setUserProperties as jest.Mock).mockReset();
    fetchMock.mockRejectedValue(httpErr(403));
    await expect(createMyIdentity('prov1', 'attr1')).rejects.toThrow('http 403');
    expect(setUserProperties).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('assistant send_message (one tap = the human Send)', () => {
  it('contract: valid draft kept as a write, never patient-bound; junk dropped', () => {
    const a = cleanAction({ tool: 'send_message', args: { to: 'Dr Rao', text: 'Running late', patientUuid: '0a1b2c3d-1111-4222-8333-444455556666' }, confirm: 'auto' }, 2);
    expect(a).toMatchObject({ tool: 'send_message', confirm: 'one_tap', args: { to: 'Dr Rao', text: 'Running late' } });
    expect(a?.args).not.toHaveProperty('patientUuid');
    expect(cleanAction({ tool: 'send_message', args: { to: 'Dr Rao' } }, 2)).toBeNull();
    const res = parseAssistResponse({ contractVersion: 2, source: 'llm', reply: 'ok', actions: [{ id: 'a1', tool: 'send_message', args: { to: 'Dr Rao', text: 'hi' }, confirm: 'one_tap', summary: 'Message Dr Rao: hi' }] });
    expect(res.actions[0].tool).toBe('send_message');
  });

  it('executor opens Messages with the draft and sends nothing', async () => {
    const send = jest.spyOn(messagesStore, 'send');
    const navigate = jest.fn();
    const action = cleanAction({ tool: 'send_message', args: { to: 'Doctor-One', text: 'See bed 4' } }, 2)!;
    const r = await executeAction(action, { navigate, searchPatients: jest.fn(), context: { screen: 'summary', patientUuid: '0a1b2c3d-1111-4222-8333-444455556666' }, t: (_k, d) => d });
    expect(r).toEqual({ kind: 'navigated', to: '/messages' });
    expect(navigate).toHaveBeenCalledWith('/messages', { state: { assistantDraft: { message: { to: 'Doctor-One', text: 'See bed 4' } } } });
    expect(send).not.toHaveBeenCalled();
  });

  it('Messages resolves the recipient to one colleague and opens the prefilled thread (still unsent)', async () => {
    (useSession as jest.Mock).mockReturnValue({
      authenticated: true,
      user: { uuid: 'u1', display: 'admin', person: { display: 'Super User' } },
      currentProvider: { uuid: 'prov-me' },
    });
    messagesStore.setConnector(async () => ({ subscribe: () => ({ close: jest.fn() }), publish: jest.fn(), close: jest.fn() }));
    const send = jest.spyOn(messagesStore, 'send');
    fetchMock.mockImplementation(async (url: string) =>
      url.endsWith('/agenticmrs/me/messaging-key')
        ? { data: { nsec: encodeNsec(me), set: true } }
        : {
            data: {
              results: [{ uuid: 'p1', identifier: 'AMRS-DR-0001', person: { uuid: 'x1', display: 'Test Doctor-One' }, attributes: [{ value: one.npub, attributeType: { uuid: 'a9e1c021-0000-4000-8000-000000000001' } }] }],
            },
          },
    );
    const { MemoryRouter, Route, Routes, useLocation } = jest.requireActual('react-router-dom');
    const { render } = jest.requireActual('@testing-library/react');
    let seen: { pathname: string; state: unknown } | undefined;
    const Probe = () => {
      const l = useLocation();
      seen = { pathname: l.pathname, state: l.state };
      return null;
    };
    render(
      <MemoryRouter initialEntries={[{ pathname: '/messages', state: { assistantDraft: { message: { to: 'Doctor-One', text: 'See bed 4' } } } }]}>
        <Routes>
          <Route path="/messages" element={<MessagesScreen />} />
          <Route path="/messages/:pubkey" element={<Probe />} />
        </Routes>
      </MemoryRouter>,
    );
    await waitFor(() => expect(seen?.pathname).toBe(`/messages/${one.npub}`));
    expect(seen?.state).toEqual({ messageDraft: { text: 'See bed 4', fromAssistant: true } });
    expect(send).not.toHaveBeenCalled();
  });
});
