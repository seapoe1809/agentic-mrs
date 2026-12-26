/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { openmrsFetch, useConfig, useSession } from '@openmrs/esm-framework';
import MessagesScreen, { ColleaguePicker, ThreadScreen } from './messages.component';
import { messagesStore } from './messages-store';
import { COLLEAGUE_DEBOUNCE_MS, forgetColleagues } from './messaging.resource';
import { encodeNsec, newIdentity } from './nostr';
import { useColleagues } from './messaging.resource';

// BUG-0463: New message finds everybody, also after the first 100. Generated people only.
const KEY_ATTR = 'a9e1c021-0000-4000-8000-000000000001';
const ROLE_ATTR = 'a9e1c005-0000-4000-8000-000000000001';
const fetchMock = openmrsFetch as jest.Mock;
const far = newIdentity();
const me = newIdentity();
interface P {
  uuid: string;
  identifier: string;
  person: { uuid: string; display: string };
  attributes: Array<{ value: string; attributeType: { uuid: string } }>;
}
const person = (n: number, role = 'Doctor', npub = newIdentity().npub): P => ({
  uuid: `p${n}`,
  identifier: `TEST-${String(n).padStart(4, '0')}`,
  person: { uuid: `x${n}`, display: `Zztest Person${String(n).padStart(3, '0')}` },
  attributes: [{ value: npub, attributeType: { uuid: KEY_ATTR } }, { value: role, attributeType: { uuid: ROLE_ATTR } }],
});
const STAFF = [...Array.from({ length: 139 }, (_, i) => person(i + 1, i === 4 ? 'Nurse' : 'Doctor')), { ...person(140), attributes: person(140, 'Doctor', far.npub).attributes }];
const NEXT = [{ rel: 'next', uri: 'http://localhost/next' }];

type Answer = { data: unknown } | Promise<never>;
let onSearch: (q: string, signal?: AbortSignal) => Answer | Promise<Answer>;
let staff: Array<P>;
let firstPage: () => Answer;
const asked: Array<string> = [];
const searchServer = (q: string): Answer => {
  const hits = staff.filter((p) => q.toLowerCase().split(' ').every((w) => p.person.display.toLowerCase().includes(w)) || p.identifier.toLowerCase().startsWith(q.toLowerCase()));
  return { data: { results: hits.slice(0, 50), ...(hits.length > 50 ? { links: NEXT } : {}) } };
};

beforeEach(() => {
  staff = STAFF;
  asked.length = 0;
  onSearch = searchServer;
  firstPage = () => ({ data: { results: staff.slice(0, 100), ...(staff.length > 100 ? { links: NEXT } : {}) } });
  forgetColleagues();
  (useConfig as jest.Mock).mockReturnValue({});
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { uuid: 'u1', display: 'nurse', person: { display: 'Zztest Nurse' } }, currentProvider: { uuid: 'prov-me' } });
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url: string, init?: { signal?: AbortSignal }) => {
    if (url.endsWith('/agenticmrs/me/messaging-key')) {
      return { data: { nsec: encodeNsec(me), set: true } };
    }
    if (url.includes('/provider?')) {
      const q = new URLSearchParams(url.split('?')[1]).get('q');
      if (q === null) {
        return firstPage();
      }
      asked.push(q);
      return onSearch(q, init?.signal);
    }
    return { data: {} };
  });
});

function Picker({ online = true, onPick = jest.fn() }: { online?: boolean; onPick?: jest.Mock }) {
  const colleagues = useColleagues();
  return <ColleaguePicker open onClose={jest.fn()} colleagues={colleagues} online={online} onPick={onPick} />;
}
const show = (props: React.ComponentProps<typeof Picker> = {}) =>
  render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <MemoryRouter>
        <Picker {...props} />
      </MemoryRouter>
    </SWRConfig>,
  );
const type = (text: string) => fireEvent.change(screen.getByLabelText('Search colleagues'), { target: { value: text } });
const rows = () => screen.queryAllByRole('listitem');
const note = () => screen.getByTestId('colleague-note').textContent;
const pause = () => act(() => new Promise((r) => setTimeout(r, COLLEAGUE_DEBOUNCE_MS + 50)));

describe('BUG-0463 New message finds everybody', () => {
  it('more than 100 staff: the first page before typing, and it says that it is not everybody', async () => {
    show();
    await waitFor(() => expect(rows()).toHaveLength(100));
    expect(note()).toBe('Only the first 100 colleagues are listed. To find anyone else, type at least 2 letters of a name or an ID.');
    type('z');
    await pause();
    expect(asked).toEqual([]);
  });

  it.each([
    ['the name', 'Person140'],
    ['the ID', 'TEST-0140'],
    ['"Dr" and the name', 'Dr Person140'],
  ])('someone after the first 100 is found by %s and can be picked', async (_n, text) => {
    const onPick = jest.fn();
    show({ onPick });
    await waitFor(() => expect(rows()).toHaveLength(100));
    type(text);
    expect(screen.queryByText('No colleague matches.')).toBeNull(); // not known yet
    const row = await screen.findByRole('button', { name: /Zztest Person140/ });
    expect(rows()).toHaveLength(1);
    expect(note()).toBe('');
    await userEvent.click(row);
    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ providerUuid: 'p140', pubkey: far.pubkey }));
  });

  it('one question per pause in typing; the same fields as the first page, at most 50 people', async () => {
    show();
    await waitFor(() => expect(rows()).toHaveLength(100));
    await userEvent.type(screen.getByLabelText('Search colleagues'), 'Person14');
    await screen.findByRole('button', { name: /Zztest Person140/ });
    expect(asked).toEqual(['person14']);
    const urls = fetchMock.mock.calls.map((c) => String(c[0])).filter((u) => u.includes('/provider?'));
    const v = (u: string) => new URLSearchParams(u.split('?')[1]).get('v');
    expect(v(urls[1])).toBe(v(urls[0]));
    expect(urls[1]).toContain('limit=50');
  });

  it('a new text cancels the request before it; its late answer is never shown', async () => {
    let late: ((a: Answer) => void) | undefined;
    let signal: AbortSignal | undefined;
    onSearch = (q, s) => {
      if (q === 'person139') {
        signal = s;
        return new Promise<Answer>((r) => (late = r));
      }
      return searchServer(q);
    };
    show();
    await waitFor(() => expect(rows()).toHaveLength(100));
    type('Person139');
    await waitFor(() => expect(late).toBeDefined());
    expect(note()).toBe('Searching…');
    type('Person140');
    expect(signal!.aborted).toBe(true);
    await screen.findByRole('button', { name: /Zztest Person140/ });
    await act(async () => late!(searchServer('person139')));
    expect(rows()).toHaveLength(1);
    expect(screen.queryByText('Zztest Person139')).toBeNull();
  });

  it('nobody at all: only said after the server answered', async () => {
    show();
    await waitFor(() => expect(rows()).toHaveLength(100));
    type('Nobody');
    expect(screen.queryByText('No colleague matches.')).toBeNull();
    expect(await screen.findByText('No colleague matches.')).toBeInTheDocument();
  });

  it('more matches than the server sends: says so', async () => {
    show();
    await waitFor(() => expect(rows()).toHaveLength(100));
    type('Zztest');
    await waitFor(() => expect(note()).toBe('More people match. Type more of the name or the ID.'));
  });

  it('a role is found on the first page as before, and it says that this is not everybody', async () => {
    show();
    await waitFor(() => expect(rows()).toHaveLength(100));
    type('Nurse');
    await waitFor(() => expect(note()).toBe('Roles are searched in the first 100 colleagues only. To find anyone else, type a name or an ID.'));
    expect(rows()).toHaveLength(1);
    expect(screen.getByText('Zztest Person005')).toBeInTheDocument();
  });

  it('the search fails: says someone may be missing, never "No colleague matches."; Try again works', async () => {
    onSearch = () => Promise.reject(new Error('down'));
    show();
    await waitFor(() => expect(rows()).toHaveLength(100));
    type('Person140');
    expect(await screen.findByText("The search didn't work, so someone may be missing. Try again.")).toBeInTheDocument();
    expect(screen.queryByText('No colleague matches.')).toBeNull();
    onSearch = searchServer;
    await userEvent.click(screen.getByRole('button', { name: /try again/i }));
    expect(await screen.findByRole('button', { name: /Zztest Person140/ })).toBeInTheDocument();
  });

  it('the first page did not load: the search still finds people', async () => {
    firstPage = () => Promise.reject(new Error('down'));
    show();
    await screen.findByText("The staff list didn't load. Try again.");
    type('Person140');
    expect(await screen.findByRole('button', { name: /Zztest Person140/ })).toBeInTheDocument();
    expect(screen.queryByText("The staff list didn't load. Try again.")).toBeNull();
  });

  it('offline: nothing is asked, and it says what is searched', async () => {
    show({ online: false });
    await waitFor(() => expect(rows()).toHaveLength(100));
    type('Person005');
    await pause();
    expect(asked).toEqual([]);
    expect(rows()).toHaveLength(1);
    expect(note()).toBe('You are offline, so only the colleagues already on this phone are searched.');
  });

  it('a small clinic (one page is everybody): as before, no request while typing, no extra words', async () => {
    staff = STAFF.slice(0, 20);
    show();
    await waitFor(() => expect(rows()).toHaveLength(20));
    expect(note()).toBe('');
    type('Person01');
    await pause();
    expect(asked).toEqual([]);
    expect(rows()).toHaveLength(10);
    type('Nobody');
    expect(screen.getByText('No colleague matches.')).toBeInTheDocument();
  });
});

describe('BUG-0463 the screens around it', () => {
  function app(state?: unknown) {
    messagesStore.stop();
    messagesStore.setConnector(async () => ({ subscribe: () => ({ close: jest.fn() }), publish: jest.fn(), close: jest.fn() }));
    let at = '';
    const Probe = () => {
      at = useLocation().pathname;
      return null;
    };
    render(
      <SWRConfig value={{ provider: () => new Map() }}>
        <MemoryRouter initialEntries={[{ pathname: '/messages', search: state ? '' : '?compose=1', state }]}>
          <Routes>
            <Route path="/messages" element={<MessagesScreen />} />
            <Route path="/messages/:pubkey" element={<ThreadScreen />} />
          </Routes>
          <Probe />
        </MemoryRouter>
      </SWRConfig>,
    );
    return () => at;
  }

  it('the conversation with a person found by the search has their name, not "Unknown sender"', async () => {
    app();
    const d = await screen.findByRole('dialog', { name: 'New message' });
    await waitFor(() => expect(within(d).getAllByRole('listitem')).toHaveLength(100));
    type('Person140');
    await userEvent.click(await within(d).findByRole('button', { name: /Zztest Person140/ }));
    expect(await screen.findByLabelText('Message to Zztest Person140')).toBeInTheDocument();
    expect(screen.queryByText('Unknown sender')).toBeNull();
  });

  it('assistant draft: one match on an incomplete list does not choose the person; the list shows everybody who matches', async () => {
    const twin = { ...person(141), person: { uuid: 'x141', display: 'Zztest Person005 Second' } };
    staff = [...STAFF, twin];
    const at = app({ assistantDraft: { message: { to: 'Person005', text: 'See bed 4' } } });
    const d = await screen.findByRole('dialog', { name: 'New message' });
    expect(await within(d).findByRole('button', { name: /Person005 Second/ })).toBeInTheDocument();
    expect(within(d).getAllByRole('listitem')).toHaveLength(2);
    expect(at()).toBe('/messages');
  });
});
