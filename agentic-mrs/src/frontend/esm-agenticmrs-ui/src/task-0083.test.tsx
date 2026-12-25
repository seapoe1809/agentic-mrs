/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// TASK-0083 (cycle 8c): a doctor's "Signed under my supervision" (More -> list; read only). Backend = episodes module
// 1.9.2 (TASK-0083 REST contract, GET /agenticmrs/supervisor/signed), mocked here (not deployed). Synthetic data only.
import * as fs from 'fs';
import * as path from 'path';
import React from 'react';
import { renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SWRConfig } from 'swr';
import { openmrsFetch, useConfig, useSession } from '@openmrs/esm-framework';
import { renderInApp } from './test-utils/render';
import { setOnline, testConfig } from './test-utils/fixtures';
import { BUTTON_IDS } from './shell/buttons';
import { READ_PRIVILEGES } from './shell/button-privileges';
import {
  SUPERVISED_MIN_VERSION,
  SUPERVISED_PAGE,
  type SupervisedList,
  mapSupervised,
  orderSummary,
  supervisedChartPath,
  supervisedSince,
  supervisedUrl,
  useSupervisedListFeature,
} from './resources/supervised.resource';
import SupervisedListScreen, { SupervisedListView, SupervisedMoreRow } from './screens/supervised-list.component';
import { MoreView } from './screens/more.component';

const fetchMock = openmrsFetch as jest.Mock;
const configMock = useConfig as jest.Mock;
const sessionMock = useSession as jest.Mock;

const UI = path.resolve(__dirname, '../../../../knowledgebase/ui');
const readJson = (f: string) => JSON.parse(fs.readFileSync(path.join(UI, f), 'utf8'));
const FILES = ['doctor', 'nurse', 'midlevel', 'pharmacist', 'lab_tech', 'clerk', 'super_admin', 'credentialer'];
const files = FILES.map((f) => readJson(`${f}.json`));
const buttons = readJson('buttons.json');
const KB_CFG = {
  default: buttons.default,
  defaults: Object.fromEntries(buttons.buttons.filter((b: { default?: number }) => b.default === 0 || b.default === 1).map((b: { id: string; default: number }) => [b.id, b.default])),
  personas: files.map((p) => ({ id: p.id, roles: p.roles, show: p.show, order_policy: p.order_policy, note_policy: p.note_policy })),
};
const ROLE = { doctor: 'Organizational: Doctor', nurse: 'Organizational: Nurse', midlevel: 'Organizational: Mid-level Provider', admin: 'System Developer' };
const MODULE = '/ws/rest/v1/module/agenticmrsepisodes?v=custom:(uuid,version,started)';
const SIGNED = '/ws/rest/v1/agenticmrs/supervisor/signed';
const P1 = '00000000-0000-4000-8000-0000000000e1';
const P2 = '00000000-0000-4000-8000-0000000000e2';
const NOW = new Date('2026-12-24T12:00:00Z');

const row = (over: Record<string, unknown> = {}) => ({
  uuid: 'enc-1',
  encounterDatetime: '2026-12-24T09:30:00Z',
  encounterType: { uuid: 'et-order', display: 'Order' },
  kind: 'order',
  patient: { uuid: P1, display: 'Zzsc Example', identifier: 'TEST-1' },
  visit: { uuid: 'v-1' },
  location: { uuid: 'loc-1', display: 'Test ward' },
  signedBy: [{ uuid: 'prov-ml', display: 'Mo Midlevel', encounterRole: { uuid: 'er-1', display: 'Clinician' } }],
  orders: [{ uuid: 'o-1', display: 'Paracetamol 500 mg tablet', orderNumber: 'ORD-12', action: 'NEW', orderType: { uuid: 'ot', display: 'Drug Order' }, dateActivated: '2026-12-24T09:30:00Z' }],
  obsCount: 0,
  ...over,
});
const NOTE = row({
  uuid: 'enc-2',
  encounterDatetime: '2026-12-23T16:05:00Z',
  encounterType: { uuid: 'et-note', display: 'Visit Note' },
  kind: 'note',
  patient: { uuid: P2, display: 'Yyab Sample', identifier: 'TEST-2' },
  orders: [],
  obsCount: 3,
});
const body = (results: Array<unknown>, over: Record<string, unknown> = {}) => ({ results, totalCount: results.length, startIndex: 0, limit: 25, since: '2026-12-17T12:00:00Z', configured: true, ...over });

const signIn = (roles: Array<string>, privileges?: Array<string>) =>
  sessionMock.mockReturnValue({
    authenticated: true,
    user: { uuid: 'u-1', display: 'test user', roles: roles.map((display) => ({ display })), ...(privileges ? { privileges: privileges.map((display) => ({ display })) } : {}) },
    sessionLocation: { uuid: 'loc-1', display: 'Test ward' },
    currentProvider: { uuid: 'prov-doc' },
  });

type Handler = (url: string) => unknown;
function serve(routes: Handler) {
  const calls: Array<string> = [];
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url: string) => {
    calls.push(url);
    const r = routes(url);
    if (r instanceof Error) {
      throw r;
    }
    return { data: r ?? { results: [] } };
  });
  return calls;
}
const httpError = (status: number) => Object.assign(new Error(`HTTP ${status}`), { response: { status } });
const swr = ({ children }: { children: React.ReactNode }) => <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{children}</SWRConfig>;
const wrap = (ui: React.ReactElement, route = '/supervised') => renderInApp(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{ui}</SWRConfig>, route);

const list = (over: Partial<SupervisedList> = {}): SupervisedList => ({
  data: undefined,
  total: undefined,
  since: undefined,
  configured: true,
  error: undefined,
  isLoading: false,
  loadingMore: false,
  hasMore: false,
  loadMore: jest.fn(),
  retry: jest.fn(),
  ...over,
});

beforeEach(() => {
  fetchMock.mockReset();
  setOnline(true);
  configMock.mockReturnValue({ ...testConfig(), buttons: KB_CFG, criticalAck: { path: 'agenticmrs' } });
});
afterEach(() => {
  jest.restoreAllMocks();
});

// ---------------------------------------------------------------------------------------------------------------
describe('TASK-0083 config: supervisor.signedList is a switch (doctor 1, admin 1, others 0)', () => {
  it('in BUTTON_IDS; gated switch (default 0, Get Encounters, the signed endpoint); gone from proposed', () => {
    expect(BUTTON_IDS).toContain('supervisor.signedList');
    const sw = buttons.buttons.find((b: { id: string }) => b.id === 'supervisor.signedList');
    expect(sw).toMatchObject({ gated: true, default: 0, privileges: [['Get Encounters']], route: '/supervised', endpoint: expect.stringContaining('GET /agenticmrs/supervisor/signed') });
    for (const src of sw.sources) {
      expect([src, fs.existsSync(path.join(__dirname, src))]).toEqual([src, true]);
    }
    expect(readJson('proposed-buttons.json').buttons.map((b: { id: string }) => b.id)).not.toContain('supervisor.signedList');
  });

  it('persona values: doctor 1, admin 1, everyone else 0; nobody keeps it in proposed_show', () => {
    expect(Object.fromEntries(files.map((p) => [p.id, p.show['supervisor.signedList']]))).toEqual({
      doctor: 1, nurse: 0, midlevel: 0, pharmacist: 0, lab_tech: 0, clerk: 0, admin: 1, credentialer: 0,
    });
    for (const p of files) {
      expect([p.id, 'supervisor.signedList' in (p.proposed_show ?? {})]).toEqual([p.id, false]);
    }
  });

  it('the read privilege is Get Encounters (a read, not a write path)', () => {
    expect(READ_PRIVILEGES['supervisor.signed']).toEqual([['Get Encounters']]);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('TASK-0083 resource: URL, since, mapping, chart path', () => {
  it('URL: only since / startIndex / limit (never supervisor=, provider=, patient=); 7 days = no since (server default)', () => {
    expect(supervisedUrl('agenticmrs', 0)).toBe(`${SIGNED}?startIndex=0&limit=${SUPERVISED_PAGE}`);
    expect(supervisedUrl(undefined, 25, '2026-11-24T00:00:00.000Z')).toBe(`${SIGNED}?since=2026-11-24T00%3A00%3A00.000Z&startIndex=25&limit=25`);
    expect(SUPERVISED_PAGE).toBe(25);
    expect(supervisedUrl('agenticmrs', 0)).not.toMatch(/supervisor=|provider=|patient=/);
    expect(SUPERVISED_MIN_VERSION).toBe('1.9.2');
  });

  it('since: 7 = undefined, 30 / 90 = start of that day, ISO with zone', () => {
    expect(supervisedSince(7, NOW)).toBeUndefined();
    expect(supervisedSince(30, NOW)).toMatch(/^2026-11-2[34]T\d\d:00:00\.000Z$/);
    expect(supervisedSince(90, NOW)).toMatch(/^2026-09-2[45]T/);
  });

  it('maps a row: patient, identifier, signer(s), orders (voided already left out by the server), kind', () => {
    const r = mapSupervised(row());
    expect(r).toMatchObject({
      uuid: 'enc-1', when: '2026-12-24T09:30:00Z', kind: 'order', typeName: 'Order', patientUuid: P1, patientName: 'Zzsc Example', patientId: 'TEST-1',
      visitUuid: 'v-1', locationName: 'Test ward', signers: ['Mo Midlevel'],
    });
    expect(r.orders).toEqual([{ uuid: 'o-1', name: 'Paracetamol 500 mg tablet', number: 'ORD-12', action: 'NEW' }]);
    // unknown kind / missing parts never throw
    expect(mapSupervised({ uuid: 'x', kind: 'weird' } as never)).toMatchObject({ uuid: 'x', kind: 'other', patientName: '', signers: [], orders: [] });
  });

  it('order summary: Stop / Change / Renew words, two names then "+n more"', () => {
    const t = (_k: string, d: string, o?: Record<string, unknown>) => d.replace(/\{\{(\w+)\}\}/g, (_m, k) => String(o?.[k] ?? ''));
    const o = (name: string, action = 'NEW') => ({ uuid: name, name, action });
    expect(orderSummary([o('Paracetamol')], t as never)).toBe('Paracetamol');
    expect(orderSummary([o('Paracetamol', 'DISCONTINUE'), o('CBC', 'REVISE')], t as never)).toBe('Stop Paracetamol, Change CBC');
    expect(orderSummary([o('A'), o('B', 'RENEW'), o('C'), o('D')], t as never)).toBe('A, Renew B +2 more');
  });

  it('chart path: orders for order rows, Visit notes for notes, the summary otherwise', () => {
    expect(supervisedChartPath(mapSupervised(row()))).toBe(`/patient/${P1}/orders`);
    expect(supervisedChartPath(mapSupervised(row({ kind: 'orderAndNote' })))).toBe(`/patient/${P1}/orders`);
    expect(supervisedChartPath(mapSupervised(NOTE))).toBe(`/patient/${P2}/notes`);
    expect(supervisedChartPath(mapSupervised(row({ kind: 'other' })))).toBe(`/patient/${P1}/summary`);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('TASK-0083 gating: doctor / admin with Get Encounters and episodes >= 1.9.2 (started)', () => {
  const feature = () => renderHook(() => useSupervisedListFeature(), { wrapper: swr });

  it('doctor + module 1.9.2 started = available', async () => {
    signIn([ROLE.doctor], ['Get Encounters']);
    const calls = serve((u) => (u === MODULE ? { uuid: 'm', version: '1.9.2', started: true } : undefined));
    const { result } = feature();
    await waitFor(() => expect(result.current.availability).toBe('available'));
    expect(result.current.on).toBe(true);
    expect(calls).toEqual([MODULE]);
  });

  it('module 1.9.1 or not started = missing; 404 = missing', async () => {
    signIn([ROLE.doctor], ['Get Encounters']);
    serve((u) => (u === MODULE ? { version: '1.9.1', started: true } : undefined));
    const a = feature();
    await waitFor(() => expect(a.result.current.availability).toBe('missing'));
    serve((u) => (u === MODULE ? { version: '1.9.2', started: false } : undefined));
    const b = feature();
    await waitFor(() => expect(b.result.current.availability).toBe('missing'));
    serve((u) => (u === MODULE ? httpError(404) : undefined));
    const c = feature();
    await waitFor(() => expect(c.result.current.availability).toBe('missing'));
  });

  it('nurse, mid-level: off, and the module is never asked; doctor without Get Encounters: off', async () => {
    for (const roles of [[ROLE.nurse], [ROLE.midlevel]]) {
      signIn(roles, ['Get Encounters']);
      const calls = serve(() => ({ version: '1.9.2', started: true }));
      const { result } = feature();
      expect(result.current.availability).toBe('off');
      await new Promise((r) => setTimeout(r, 20));
      expect(calls).toEqual([]);
    }
    signIn([ROLE.doctor], ['Get Orders']);
    const calls = serve(() => ({ version: '1.9.2', started: true }));
    const { result } = feature();
    expect(result.current.availability).toBe('off');
    expect(calls).toEqual([]);
  });

  it('admin (System Developer) gets it', async () => {
    signIn([ROLE.admin], ['System Developer']);
    serve((u) => (u === MODULE ? { version: '1.10.0', started: true } : undefined));
    const { result } = feature();
    await waitFor(() => expect(result.current.availability).toBe('available'));
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('TASK-0083 More: "Signed under my supervision" row (2 taps from Today: More, the row)', () => {
  const more = (extra?: React.ReactNode) => (
    <MoreView userName="Dr Test" locations={{ data: [], error: undefined, isLoading: false, savedAt: undefined, retry: jest.fn() }} onPickLocation={jest.fn()} onSignOut={jest.fn()} moreTools={extra} />
  );

  it('doctor on 1.9.2: the row shows under More tools and opens /supervised', async () => {
    signIn([ROLE.doctor], ['Get Encounters']);
    serve((u) => (u === MODULE ? { version: '1.9.2', started: true } : undefined));
    wrap(more(<SupervisedMoreRow />), '/more');
    const btn = await screen.findByRole('button', { name: /Signed under my supervision/ });
    await userEvent.click(btn);
    expect(screen.getByTestId('location')).toHaveTextContent('/supervised');
  });

  it('older module or nurse: no row', async () => {
    signIn([ROLE.doctor], ['Get Encounters']);
    serve((u) => (u === MODULE ? { version: '1.9.1', started: true } : undefined));
    wrap(more(<SupervisedMoreRow />), '/more');
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole('button', { name: /Signed under my supervision/ })).toBeNull();
    signIn([ROLE.nurse], ['Get Encounters']);
    serve(() => ({ version: '1.9.2', started: true }));
    wrap(more(<SupervisedMoreRow />), '/more');
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole('button', { name: /Signed under my supervision/ })).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('TASK-0083 list view: by day, newest first, read only, row opens the chart', () => {
  const rows = [mapSupervised(row()), mapSupervised(NOTE)];

  it('day sections (Today / Yesterday), patient, what, who signed, time, identifier; no action buttons', () => {
    wrap(<SupervisedListView list={list({ data: rows, total: 2 })} online days={7} onDays={jest.fn()} now={NOW} />);
    expect(screen.getByRole('heading', { name: 'Today' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Yesterday' })).toBeInTheDocument();
    const first = screen.getByRole('button', { name: /Zzsc Example/ });
    expect(first).toHaveTextContent('Paracetamol 500 mg tablet');
    expect(first).toHaveTextContent('Signed by Mo Midlevel');
    expect(first).toHaveTextContent('09:30');
    expect(first).toHaveTextContent('TEST-1');
    const second = screen.getByRole('button', { name: /Yyab Sample/ });
    expect(second).toHaveTextContent('Visit Note');
    // read only: nothing to approve, sign or cosign here
    expect(screen.queryByRole('button', { name: /Cosign|Approve|Sign order/ })).toBeNull();
    // newest first
    const order = screen.getAllByRole('button', { name: /Zzsc Example|Yyab Sample/ }).map((b) => b.getAttribute('aria-label'));
    expect(order[0]).toMatch(/Zzsc/);
  });

  it('a row tap opens the chart: order -> Orders, note -> Visit notes (1 tap)', async () => {
    wrap(<SupervisedListView list={list({ data: rows, total: 2 })} online days={7} onDays={jest.fn()} now={NOW} />);
    await userEvent.click(screen.getByRole('button', { name: /Yyab Sample/ }));
    expect(screen.getByTestId('location')).toHaveTextContent(`/patient/${P2}/notes`);
  });

  it('order row -> the chart Orders', async () => {
    wrap(<SupervisedListView list={list({ data: rows, total: 2 })} online days={7} onDays={jest.fn()} now={NOW} />);
    await userEvent.click(screen.getByRole('button', { name: /Zzsc Example/ }));
    expect(screen.getByTestId('location')).toHaveTextContent(`/patient/${P1}/orders`);
  });

  it('period chips: 7 / 30 / 90 days; picking one calls onDays', async () => {
    const onDays = jest.fn();
    wrap(<SupervisedListView list={list({ data: rows, total: 2 })} online days={7} onDays={onDays} now={NOW} />);
    await userEvent.click(screen.getByRole('button', { name: /30 days/ }));
    expect(onDays).toHaveBeenCalledWith(30);
  });

  it('Show more while the server has more', async () => {
    const loadMore = jest.fn();
    wrap(<SupervisedListView list={list({ data: rows, total: 30, hasMore: true, loadMore })} online days={7} onDays={jest.fn()} now={NOW} />);
    await userEvent.click(screen.getByRole('button', { name: /Show more \(2 of 30\)/ }));
    expect(loadMore).toHaveBeenCalled();
  });

  it('empty: says why and offers a longer period; 90 days has no further offer', async () => {
    const onDays = jest.fn();
    wrap(<SupervisedListView list={list({ data: [], total: 0 })} online days={7} onDays={onDays} now={NOW} />);
    expect(screen.getByText('No orders or notes signed under your supervision in the last 7 days.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Show the last 30 days' }));
    expect(onDays).toHaveBeenCalledWith(30);
  });

  it('empty at 90 days: no further offer', () => {
    wrap(<SupervisedListView list={list({ data: [], total: 0 })} online days={90} onDays={jest.fn()} now={NOW} />);
    expect(screen.getByText('No orders or notes signed under your supervision in the last 90 days.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Show the last/ })).toBeNull();
  });

  it('not set up (configured false): the empty state says so, not an error', () => {
    wrap(<SupervisedListView list={list({ data: [], total: 0, configured: false })} online days={7} onDays={jest.fn()} now={NOW} />);
    expect(screen.getByText(/Supervising doctors are not set up on this server yet/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Try again/ })).toBeNull();
  });

  it('loading: skeleton with a label', () => {
    wrap(<SupervisedListView list={list({ isLoading: true })} online days={7} onDays={jest.fn()} now={NOW} />);
    expect(screen.getByLabelText('Loading orders and notes you supervised')).toBeInTheDocument();
  });

  it('error: what happened + Try again; 403: Not available for your role', async () => {
    const retry = jest.fn();
    const { unmount } = wrap(<SupervisedListView list={list({ error: httpError(500), retry })} online days={7} onDays={jest.fn()} now={NOW} />);
    expect(screen.getByText("The list didn't load. Try again.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Try again/ }));
    expect(retry).toHaveBeenCalled();
    unmount();
    wrap(<SupervisedListView list={list({ error: httpError(403) })} online days={7} onDays={jest.fn()} now={NOW} />);
    expect(screen.getByText('Not available for your role.')).toBeInTheDocument();
  });

  it('offline, nothing loaded: says connect; offline with rows: keeps them and says so', () => {
    const { unmount } = wrap(<SupervisedListView list={list({ error: new Error('Failed to fetch') })} online={false} days={7} onDays={jest.fn()} now={NOW} />);
    expect(screen.getByText('Offline. Connect to see what was signed under your supervision.')).toBeInTheDocument();
    unmount();
    wrap(<SupervisedListView list={list({ data: rows, total: 2 })} online={false} days={7} onDays={jest.fn()} now={NOW} />);
    expect(screen.getByText(/Offline\. Showing what loaded last\./)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Zzsc Example/ })).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('TASK-0083 screen: one GET per page, the 7-day default, not available states', () => {
  it('doctor: module check, then GET /supervisor/signed (7 days, page 25); rows show', async () => {
    signIn([ROLE.doctor], ['Get Encounters']);
    const calls = serve((u) => (u === MODULE ? { version: '1.9.2', started: true } : u.startsWith(SIGNED) ? body([row(), NOTE]) : undefined));
    wrap(<SupervisedListScreen />);
    expect(await screen.findByRole('button', { name: /Zzsc Example/ })).toBeInTheDocument();
    expect(calls).toEqual([MODULE, `${SIGNED}?startIndex=0&limit=25`]);
    expect(screen.getByRole('heading', { name: 'Signed under my supervision' })).toBeInTheDocument();
  });

  it('30 days: asks again with since=', async () => {
    signIn([ROLE.doctor], ['Get Encounters']);
    const calls = serve((u) => (u === MODULE ? { version: '1.9.2', started: true } : u.startsWith(SIGNED) ? body([row()]) : undefined));
    wrap(<SupervisedListScreen />);
    await screen.findByRole('button', { name: /Zzsc Example/ });
    await userEvent.click(screen.getByRole('button', { name: /30 days/ }));
    await waitFor(() => expect(calls.some((c) => c.startsWith(`${SIGNED}?since=`))).toBe(true));
  });

  it('nurse opening /supervised directly: Not available for your role, no list request', async () => {
    signIn([ROLE.nurse], ['Get Encounters']);
    const calls = serve(() => body([row()]));
    wrap(<SupervisedListScreen />);
    expect(await screen.findByText('Not available for your role.')).toBeInTheDocument();
    expect(calls.filter((c) => c.startsWith(SIGNED))).toEqual([]);
  });

  it('older module: "not on this server yet", no list request', async () => {
    signIn([ROLE.doctor], ['Get Encounters']);
    const calls = serve((u) => (u === MODULE ? { version: '1.9.1', started: true } : body([row()])));
    wrap(<SupervisedListScreen />);
    expect(await screen.findByText(/This list isn't on this server yet/)).toBeInTheDocument();
    expect(calls.filter((c) => c.startsWith(SIGNED))).toEqual([]);
    expect(within(document.body).queryByRole('button', { name: /Zzsc/ })).toBeNull();
  });
});
