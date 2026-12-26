/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// TASK-0079 (cycle 8b): the nurse's "Request stop" (a pending order with one DISCONTINUE line, episodes module 1.9.0,
// TASK-0078 contract) and the cosigner's "Stop {order}" lines in Awaiting cosign. The module is mocked here (live = 1.8.4).
// Synthetic data only.
import * as fs from 'fs';
import * as path from 'path';
import React from 'react';
import { act, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SWRConfig } from 'swr';
import { openmrsFetch, useConfig, useSession } from '@openmrs/esm-framework';
import { renderInApp } from './test-utils/render';
import { testConfig, tracked } from './test-utils/fixtures';
import { showToast } from './kit/overlays.component';
import { BUTTON_IDS, useShowButton } from './shell/buttons';
import { policyAllowsButton, resolvePersonaPolicy } from './shell/persona-policy';
import { OrdersView, type RequestStopFeature } from './chart/chart-lists.component';
import { useRequestStop, useRequestStopFeature } from './chart/use-stop-order';
import type { OrderItem } from './resources/chart-lists.resource';
import type { CosignFeature } from './components/cosign.component';
import { PendingRow, SentForCosignSection } from './screens/cosign-lists.component';
import { PendingOrderView } from './screens/cosign.component';
import {
  type PendingList,
  type PendingOrderItem,
  type RawPendingOrder,
  STOP_REASON_MAX,
  episodesModuleUrl,
  isStopRequest,
  mapPendingOrder,
  pendingStopsByOrder,
  stopRequestBasket,
  stopRequestError,
  versionAtLeast,
} from './resources/pending-order.resource';
import { buildDiscontinuePayload } from './resources/orders.resource';
import { ClientUuidError, UUID_V4 } from './utils/client-uuid';

jest.mock('./kit/overlays.component', () => ({ ...jest.requireActual('./kit/overlays.component'), showToast: jest.fn() }));

const fetchMock = openmrsFetch as jest.Mock;
const configMock = useConfig as jest.Mock;
const sessionMock = useSession as jest.Mock;
const toast = showToast as jest.Mock;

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
const ROLE = { doctor: 'Organizational: Doctor', nurse: 'Organizational: Nurse', pharmacist: 'Organizational: Pharmacist', admin: 'System Developer' };
const SUBMIT = 'AgenticMRS: Submit Orders For Cosign';
const P = '00000000-0000-4000-8000-0000000000d1';
const BASE = '/ws/rest/v1/agenticmrs/pendingorder';
const MODULE = '/ws/rest/v1/module/agenticmrsepisodes?v=custom:(uuid,version,started)';
const DRUG = 'type-drug';
const TEST = 'type-test';

const ADA = { uuid: 'prov-doc', display: 'Ada Okafor', familyName: 'Okafor', givenName: 'Ada', person: { uuid: 'pe-1', display: 'Ada Okafor' }, identifier: 'DOC-1', label: 'Doctor' };

const STOP_LINE = {
  type: 'drugorder',
  action: 'DISCONTINUE',
  name: 'Paracetamol 500 mg tablet',
  detail: 'Reason: Patient refused · stops Paracetamol 500 mg tablet ORD-12 (1 Tablet · Oral · Twice daily · 5 Days)',
  previousOrder: 'o-para',
  reason: 'Patient refused',
  stops: 'Paracetamol 500 mg tablet ORD-12 (1 Tablet · Oral · Twice daily · 5 Days)',
};
const stopRep = (over: Partial<RawPendingOrder> = {}): RawPendingOrder => ({
  uuid: 'po-9',
  status: 'PENDING',
  patient: { uuid: P, display: 'TEST-1 - Zzsc Example' },
  visit: { uuid: 'v-1' },
  location: { uuid: 'loc-1', display: 'Test ward' },
  submitter: { uuid: 'u-nurse', display: 'nia', provider: { uuid: 'prov-nurse', display: 'Nia Nurse' } },
  cosigner: { uuid: 'prov-doc', display: 'Ada Okafor' },
  note: null,
  dateSubmitted: '2026-12-24T10:15:00.000+0000',
  basket: {
    patient: P,
    encounterType: 'et',
    visit: 'v-1',
    location: 'loc-1',
    encounterProviders: [{ provider: 'prov-nurse', encounterRole: 'er' }],
    obs: [],
    orders: [{ type: 'drugorder', action: 'DISCONTINUE', previousOrder: 'o-para', orderReasonNonCoded: 'Patient refused', patient: P, careSetting: 'cs', orderer: 'prov-nurse' }],
  },
  lines: [STOP_LINE],
  events: [{ action: 'SUBMITTED', provider: { uuid: 'prov-nurse', display: 'Nia Nurse' }, date: '2026-12-24T10:15:00.000+0000' }],
  ...over,
});

const user = (roles: Array<string>, privileges?: Array<string>) => ({
  uuid: roles.includes(ROLE.nurse) ? 'u-nurse' : 'u-doc',
  display: 'test user',
  roles: roles.map((display) => ({ display })),
  ...(privileges ? { privileges: privileges.map((display) => ({ display })) } : {}),
});
const signIn = (roles: Array<string>, privileges?: Array<string>, provider = roles.includes(ROLE.nurse) ? 'prov-nurse' : 'prov-doc') =>
  sessionMock.mockReturnValue({ authenticated: true, user: user(roles, privileges), sessionLocation: { uuid: 'loc-1', display: 'Test ward' }, currentProvider: { uuid: provider } });
const NURSE_PRIVS = ['Get Orders', SUBMIT, 'Get Concepts', 'Get Providers'];

type Handler = (url: string, init?: { method?: string; body?: unknown }) => unknown;
function serve(routes: Handler) {
  const calls: Array<{ url: string; method: string; body?: unknown }> = [];
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url: string, init?: { method?: string; body?: unknown }) => {
    const method = init?.method ?? 'GET';
    calls.push({ url, method, body: init?.body });
    const r = routes(url, init);
    if (r instanceof Promise) {
      return r;
    }
    if (r !== undefined) {
      return { data: r };
    }
    return { data: { results: [] } };
  });
  return calls;
}
const page = (results: Array<unknown>) => ({ results, totalCount: results.length, startIndex: 0, limit: 50 });
const swr = ({ children }: { children: React.ReactNode }) => <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{children}</SWRConfig>;
const wrap = (ui: React.ReactElement, route = '/patient/p1/orders') => renderInApp(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{ui}</SWRConfig>, route);
const refusal = (code: string, message: string) =>
  ({ response: { status: 400 }, responseBody: { error: { message: 'Invalid Submission', code: 'webservices.rest.error.invalid.submission', globalErrors: [{ code, message }], fieldErrors: {} } } });

beforeEach(() => {
  toast.mockClear();
  fetchMock.mockReset();
  configMock.mockReturnValue({ ...testConfig(), buttons: KB_CFG, criticalAck: { path: 'agenticmrs' } });
});

// ---------------------------------------------------------------------------------------------------------------
describe('TASK-0079 config: order.requestStop is a switch (nurse; admin 1 by the owner rule, no effect)', () => {
  it('in BUTTON_IDS; gated switch (default 0, Submit Orders For Cosign); gone from proposed', () => {
    expect(BUTTON_IDS).toContain('order.requestStop');
    const sw = buttons.buttons.find((b: { id: string }) => b.id === 'order.requestStop');
    expect(sw).toMatchObject({ gated: true, default: 0, privileges: [[SUBMIT]], endpoint: expect.stringContaining('POST /agenticmrs/pendingorder') });
    for (const src of sw.sources) {
      expect([src, fs.existsSync(path.join(__dirname, src))]).toEqual([src, true]);
    }
    expect(readJson('proposed-buttons.json').buttons.map((b: { id: string }) => b.id)).not.toContain('order.requestStop');
  });

  it('persona values: nurse 1, admin 1, others 0; nobody keeps it in proposed_show', () => {
    expect(Object.fromEntries(files.map((p) => [p.id, p.show['order.requestStop']]))).toEqual({
      doctor: 0, nurse: 1, midlevel: 0, pharmacist: 0, lab_tech: 0, clerk: 0, admin: 1, credentialer: 0,
    });
    for (const p of files) {
      expect([p.id, 'order.requestStop' in (p.proposed_show ?? {})]).toEqual([p.id, false]);
    }
  });

  it('policy: only a cosign persona gets Request stop; a direct signer (doctor, admin, doctor + nurse) never does', () => {
    const nurse = resolvePersonaPolicy(KB_CFG, [ROLE.nurse]);
    expect([policyAllowsButton(nurse, 'order.requestStop'), policyAllowsButton(nurse, 'order.stop'), policyAllowsButton(nurse, 'medicine.stop')]).toEqual([true, false, false]);
    for (const roles of [[ROLE.doctor], [ROLE.admin], [ROLE.doctor, ROLE.nurse], [ROLE.pharmacist]]) {
      expect([roles, policyAllowsButton(resolvePersonaPolicy(KB_CFG, roles), 'order.requestStop')]).toEqual([roles, false]);
    }
  });

  it('useShowButton: the nurse sees it once the pending-order module answers; 404 = hidden; the doctor never', async () => {
    signIn([ROLE.nurse], NURSE_PRIVS);
    serve((url) => (url.startsWith(`${BASE}?submitter=me`) ? page([]) : undefined));
    const { result } = renderHook(() => useShowButton(), { wrapper: swr });
    await waitFor(() => expect(result.current('order.requestStop')).toBe(true));
    expect(result.current('order.stop')).toBe(false);

    serve((url) => (url.startsWith(`${BASE}?submitter=me`) ? Promise.reject({ response: { status: 404 } }) : undefined));
    const old = renderHook(() => useShowButton(), { wrapper: swr });
    await act(async () => {});
    expect(old.result.current('order.requestStop')).toBe(false);

    signIn([ROLE.doctor], ['Get Orders', 'Add Orders', SUBMIT]);
    const doc = renderHook(() => useShowButton(), { wrapper: swr });
    expect(doc.result.current('order.requestStop')).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('TASK-0079 resource: stop lines, the basket, the refusals, the version check', () => {
  it('a DISCONTINUE line maps to name + reason + what it stops (said once); isStopRequest', () => {
    const row = mapPendingOrder(stopRep());
    expect(row.lines).toEqual([
      { kind: 'drug', action: 'DISCONTINUE', name: 'Paracetamol 500 mg tablet', previousOrder: 'o-para', reason: 'Patient refused', stops: STOP_LINE.stops },
    ]);
    expect(isStopRequest(row)).toBe(true);
    expect(isStopRequest(mapPendingOrder(stopRep({ lines: [{ type: 'drugorder', action: 'NEW', name: 'X', detail: 'y' }] })))).toBe(false);
  });

  it('stopRequestBasket: the direct-stop builder without concept / drug / client uuids; reason trimmed, max 255', () => {
    const payload = buildDiscontinuePayload(
      { patientUuid: P, visitUuid: 'v-1', providerUuid: 'prov-nurse', locationUuid: 'loc-1', cfg: { encounterTypeUuid: 'et', encounterRoleUuid: 'er', careSettingUuid: 'cs' } as never, uuid: 'enc-u', orderUuids: ['ord-u'] },
      { uuid: 'o-para', type: 'drugorder', conceptUuid: 'c-para', drugUuid: 'dr-para' },
      `  ${'x'.repeat(300)}  `,
    );
    const basket = stopRequestBasket(payload);
    expect(basket).toEqual({
      patient: P,
      encounterType: 'et',
      visit: 'v-1',
      location: 'loc-1',
      encounterProviders: [{ provider: 'prov-nurse', encounterRole: 'er' }],
      obs: [],
      orders: [{ type: 'drugorder', action: 'DISCONTINUE', previousOrder: 'o-para', orderReasonNonCoded: 'x'.repeat(STOP_REASON_MAX), patient: P, careSetting: 'cs', orderer: 'prov-nurse' }],
    });
    expect(STOP_REASON_MAX).toBe(255);
  });

  it('pendingStopsByOrder: the order a pending request asks to stop -> who it waits for', () => {
    const list: PendingList = { rows: [mapPendingOrder(stopRep()), mapPendingOrder(stopRep({ uuid: 'po-r', status: 'RETURNED', lines: [{ ...STOP_LINE, previousOrder: 'o-r' }] }))], total: 2 };
    expect(pendingStopsByOrder(list)).toEqual({ 'o-para': { pendingUuid: 'po-9', cosignerName: 'Ada Okafor' } });
    expect(pendingStopsByOrder(undefined)).toEqual({});
  });

  it('stopRequestError: duplicate / not active / other 400 (the server words) / 403 / conflict / no answer', () => {
    expect(stopRequestError(refusal('agenticmrs.pendingOrder.duplicateStopRequest', 'A stop request for Paracetamol is already waiting for cosign'))).toEqual({
      kind: 'duplicate',
      detail: 'A stop request for Paracetamol is already waiting for cosign',
    });
    expect(stopRequestError(refusal('agenticmrs.pendingOrder.stopNotActive', 'The order is no longer active')).kind).toBe('notActive');
    expect(stopRequestError(refusal('agenticmrs.pendingOrder.invalid', 'orders[0] field(s) not allowed on a stop request: [drug]'))).toEqual({
      kind: 'refused',
      detail: 'orders[0] field(s) not allowed on a stop request: [drug]',
    });
    expect(stopRequestError({ response: { status: 403 } }).kind).toBe('forbidden');
    expect(stopRequestError(new ClientUuidError('conflict')).kind).toBe('conflict');
    expect(stopRequestError(new ClientUuidError('not-saved')).kind).toBe('failed');
    // BUG-0475 item 3: a lost reply is never "not sent"
    expect(stopRequestError(new TypeError('Failed to fetch')).kind).toBe('notConfirmed');
    expect(stopRequestError(new ClientUuidError('not-saved', true)).kind).toBe('notConfirmed');
  });

  it('versionAtLeast', () => {
    expect(['1.9.0', '1.9.1', '1.10.0', '2.0', '1.9.0-SNAPSHOT'].map((v) => versionAtLeast(v, '1.9.0'))).toEqual([true, true, true, true, true]);
    expect(['1.8.4', '1.8', '', undefined, 'abc'].map((v) => versionAtLeast(v, '1.9.0'))).toEqual([false, false, false, false, false]);
    expect(episodesModuleUrl()).toBe(MODULE);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('TASK-0079 useRequestStopFeature: hidden entirely without DISCONTINUE support', () => {
  const routes = (moduleAnswer: unknown) => (url: string) =>
    url.startsWith(`${BASE}?submitter=me`) ? page([]) : url.startsWith(`${BASE}?patient=`) ? page([stopRep()]) : url === MODULE ? moduleAnswer : undefined;

  it('nurse + module 1.9.0: on, with the pending stops of this patient', async () => {
    signIn([ROLE.nurse], NURSE_PRIVS);
    const calls = serve(routes({ uuid: 'agenticmrsepisodes', version: '1.9.0', started: true }));
    const { result } = renderHook(() => useRequestStopFeature(P, 'v-1'), { wrapper: swr });
    await waitFor(() => expect(result.current).toBeDefined());
    await waitFor(() => expect(result.current?.pending).toEqual({ 'o-para': { pendingUuid: 'po-9', cosignerName: 'Ada Okafor' } }));
    expect(calls.filter((c) => c.url === MODULE)).toHaveLength(1);
  });

  it('module 1.8.4, not started, 404 or no answer: off', async () => {
    signIn([ROLE.nurse], NURSE_PRIVS);
    const answers: Array<() => unknown> = [
      () => ({ version: '1.8.4', started: true }),
      () => ({ version: '1.9.0', started: false }),
      () => Promise.reject({ response: { status: 404 } }),
      () => Promise.reject(new TypeError('Failed to fetch')),
    ];
    for (const answer of answers) {
      serve((url) => (url === MODULE ? answer() : routes(undefined)(url)));
      const { result } = renderHook(() => useRequestStopFeature(P, 'v-1'), { wrapper: swr });
      await act(async () => {});
      await act(async () => {});
      expect(result.current).toBeUndefined();
    }
  });

  it('doctor: off, and the version is never asked', async () => {
    signIn([ROLE.doctor], ['Get Orders', 'Add Orders']);
    const calls = serve(routes({ version: '1.9.0', started: true }));
    const { result } = renderHook(() => useRequestStopFeature(P, 'v-1'), { wrapper: swr });
    await act(async () => {});
    expect(result.current).toBeUndefined();
    expect(calls.some((c) => c.url === MODULE)).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('TASK-0079 useRequestStop: ONE POST /pendingorder with a DISCONTINUE line (TASK-0078 contract)', () => {
  const ORDER: OrderItem = { uuid: 'o-para', type: 'Drug Order', name: 'Paracetamol 500 mg tablet', orderTypeUuid: DRUG, conceptUuid: 'c-para' };

  it('body = client uuid, cosigner, patient, basket with only the allowed keys; toast; a retry after no answer keeps the uuid', async () => {
    signIn([ROLE.nurse], NURSE_PRIVS);
    configMock.mockReturnValue({
      ...testConfig(),
      buttons: KB_CFG,
      criticalAck: { path: 'agenticmrs' },
      orders: { ...testConfig().orders, encounterTypeUuid: 'et', encounterRoleUuid: 'er', careSettingUuid: 'cs', drugOrderTypeUuid: DRUG, testOrderTypeUuid: TEST },
    });
    let fail = true;
    const calls = serve((url, init) => {
      if (url === BASE && init?.method === 'POST') {
        if (fail) {
          return Promise.reject(new TypeError('Failed to fetch'));
        }
        return stopRep();
      }
      if (url.startsWith(`${BASE}/`) && !init?.method) {
        return Promise.reject({ response: { status: 404 } });
      }
      return undefined;
    });
    const { result } = renderHook(() => useRequestStop(P, 'v-1', { drugOrderTypeUuid: DRUG, testOrderTypeUuid: TEST }), { wrapper: swr });
    await expect(result.current(ORDER, ' Patient refused ', { uuid: 'prov-doc', name: 'Ada Okafor' })).rejects.toBeInstanceOf(ClientUuidError);
    fail = false;
    await act(async () => {
      await result.current(ORDER, ' Patient refused ', { uuid: 'prov-doc', name: 'Ada Okafor' });
    });
    const sent = calls.filter((c) => c.url === BASE && c.method === 'POST');
    expect(sent).toHaveLength(2);
    const body = sent[1].body as { uuid: string };
    expect(body.uuid).toMatch(UUID_V4);
    expect((sent[0].body as { uuid: string }).uuid).toBe(body.uuid);
    expect(body).toEqual({
      uuid: body.uuid,
      cosigner: 'prov-doc',
      patient: P,
      basket: {
        patient: P,
        encounterType: 'et',
        visit: 'v-1',
        location: 'loc-1',
        encounterProviders: [{ provider: 'prov-nurse', encounterRole: 'er' }],
        obs: [],
        orders: [{ type: 'drugorder', action: 'DISCONTINUE', previousOrder: 'o-para', orderReasonNonCoded: 'Patient refused', patient: P, careSetting: 'cs', orderer: 'prov-nurse' }],
      },
    });
    // nothing is read from GET /order (the server copies concept / drug from the order at cosign time)
    expect(calls.some((c) => c.url.startsWith('/ws/rest/v1/order/'))).toBe(false);
    expect(toast).toHaveBeenCalledWith('Stop request sent to Ada Okafor. The order stays active until they cosign.');
  });

  it('a test order is sent as testorder', async () => {
    signIn([ROLE.nurse], NURSE_PRIVS);
    const calls = serve((url, init) => (url === BASE && init?.method === 'POST' ? stopRep() : undefined));
    const { result } = renderHook(() => useRequestStop(P, 'v-1', { drugOrderTypeUuid: DRUG, testOrderTypeUuid: TEST }), { wrapper: swr });
    await act(async () => {
      await result.current({ ...ORDER, uuid: 'o-cbc', orderTypeUuid: TEST }, 'Ordered twice', { uuid: 'prov-doc', name: 'Ada Okafor' });
    });
    const body = calls.find((c) => c.method === 'POST')!.body as { basket: { orders: Array<Record<string, unknown>> } };
    expect(body.basket.orders[0]).toMatchObject({ type: 'testorder', previousOrder: 'o-cbc', orderReasonNonCoded: 'Ordered twice' });
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('TASK-0079 chart Orders (nurse): Request stop on the row, the sheet, the pending line', () => {
  const ok = <T,>(data: T) => ({ data, error: undefined, isLoading: false, savedAt: undefined, retry: jest.fn() });
  const order = (uuid: string, name: string, orderTypeUuid: string): OrderItem => ({
    uuid,
    type: orderTypeUuid === DRUG ? 'Drug Order' : 'Test Order',
    name,
    orderTypeUuid,
    conceptUuid: `c-${uuid}`,
    activated: '2026-12-18T08:00:00Z',
  });
  const ORDERS = [order('o-amox', 'Amoxicillin', DRUG), order('o-cbc', 'Complete blood count', TEST)];
  const feature = (over: Partial<RequestStopFeature> = {}): RequestStopFeature => ({
    pending: {},
    path: 'agenticmrs',
    visitUuid: 'v-1',
    onSend: jest.fn(async () => undefined),
    onStale: jest.fn(),
    ...over,
  });
  const view = (rs: RequestStopFeature | undefined, extra: Partial<React.ComponentProps<typeof OrdersView>> = {}) =>
    wrap(
      <OrdersView
        patientUuid="p1"
        allergies={ok([])}
        chartBasePath=""
        dashboard="orders"
        kinds={{ drugOrderTypeUuid: DRUG, testOrderTypeUuid: TEST }}
        orders={ok(ORDERS)}
        requestStop={rs}
        {...extra}
      />,
    );
  beforeEach(() => {
    signIn([ROLE.nurse], NURSE_PRIVS);
    serve((url) => (url.startsWith(`${BASE}/cosigners/default`) ? { cosigner: ADA, source: 'visit' } : undefined));
  });

  it('4 taps or fewer: Request stop, a reason chip, Send for cosign (cosigner pre-filled); one call; then the quiet line', async () => {
    const rs = feature();
    view(rs);
    expect(screen.queryByRole('button', { name: /^Stop / })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Request stop for Amoxicillin' }));
    const dialog = await screen.findByRole('dialog', { name: 'Request stop' });
    expect(within(dialog).getByText('Amoxicillin')).toBeInTheDocument();
    expect(within(dialog).getByText('The order stays active until the doctor cosigns. Nothing changes before that.')).toBeInTheDocument();
    expect(await within(dialog).findByText('Ada Okafor')).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Patient refused' }));
    const send = within(dialog).getByRole('button', { name: 'Send for cosign' });
    await userEvent.dblClick(send);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(rs.onSend).toHaveBeenCalledTimes(1);
    expect(rs.onSend).toHaveBeenCalledWith(expect.objectContaining({ uuid: 'o-amox' }), 'Patient refused', expect.objectContaining({ uuid: 'prov-doc', name: 'Ada Okafor' }));
    expect(screen.getByText('Stop requested · waiting for Ada Okafor')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Request stop for Amoxicillin' })).toBeNull();
    // the other row still offers it
    expect(screen.getByRole('button', { name: 'Request stop for Complete blood count' })).toBeInTheDocument();
  });

  it('a reason is required; Other needs words', async () => {
    const rs = feature();
    view(rs);
    await userEvent.click(screen.getByRole('button', { name: 'Request stop for Complete blood count' }));
    const dialog = await screen.findByRole('dialog', { name: 'Request stop' });
    await within(dialog).findByText('Ada Okafor');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Send for cosign' }));
    expect(within(dialog).getByText('Choose a reason.')).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Other' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Send for cosign' }));
    expect(within(dialog).getByText('Write the reason.')).toBeInTheDocument();
    expect(rs.onSend).not.toHaveBeenCalled();
    await userEvent.type(within(dialog).getByLabelText('Reason (required)'), 'Test already done today');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Send for cosign' }));
    await waitFor(() => expect(rs.onSend).toHaveBeenCalledWith(expect.objectContaining({ uuid: 'o-cbc' }), 'Test already done today', expect.anything()));
  });

  it('a stop already waiting (server list): the line, no second request', () => {
    view(feature({ pending: { 'o-amox': { pendingUuid: 'po-9', cosignerName: 'Ada Okafor' } } }));
    expect(screen.getByText('Stop requested · waiting for Ada Okafor')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Request stop for Amoxicillin' })).toBeNull();
  });

  it('nobody sees both: with direct Stop the Request stop is not offered', () => {
    view(feature(), { onStop: jest.fn(async () => undefined) });
    expect(screen.getAllByRole('button', { name: /^Stop / }).length).toBe(2);
    expect(screen.queryByRole('button', { name: /^Request stop/ })).toBeNull();
  });

  it('feature off (no module 1.9.0): no Request stop at all', () => {
    view(undefined);
    expect(screen.queryByRole('button', { name: /Request stop/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Stop / })).toBeNull();
  });

  it('offline: Send is off with plain words', async () => {
    view(feature(), { online: false });
    await userEvent.click(screen.getByRole('button', { name: 'Request stop for Amoxicillin' }));
    const dialog = await screen.findByRole('dialog', { name: 'Request stop' });
    expect(within(dialog).getByText('Offline. Connect to send a stop request.')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Send for cosign' })).toBeDisabled();
  });

  const failWith = async (err: unknown) => {
    const rs = feature({ onSend: jest.fn(() => Promise.reject(err)) });
    view(rs);
    await userEvent.click(screen.getByRole('button', { name: 'Request stop for Amoxicillin' }));
    const dialog = await screen.findByRole('dialog', { name: 'Request stop' });
    await within(dialog).findByText('Ada Okafor');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Side effect' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Send for cosign' }));
    await within(dialog).findByRole('alert');
    return { rs, dialog };
  };

  it('400 duplicate: says a request is already waiting; the sheet stays, nothing stopped', async () => {
    const { dialog } = await failWith(refusal('agenticmrs.pendingOrder.duplicateStopRequest', 'A stop request for Amoxicillin ORD-3 is already waiting for cosign'));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Not sent. A stop request for this order is already waiting for cosign. See Awaiting cosign above the orders.');
  });

  it('400 not active: says so and reloads the list', async () => {
    const { rs, dialog } = await failWith(refusal('agenticmrs.pendingOrder.stopNotActive', 'The order is no longer active'));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Not sent. This order is no longer active, so there is nothing to stop. The list is reloading.');
    expect(rs.onStale).toHaveBeenCalled();
  });

  it('other 400: the server words; 403: access; no answer: try again (sent once)', async () => {
    const a = await failWith(refusal('agenticmrs.pendingOrder.invalid', 'The chosen cosigner cannot cosign orders'));
    expect(within(a.dialog).getByRole('alert')).toHaveTextContent('Not sent. The server said: The chosen cosigner cannot cosign orders');
  });
  it('403', async () => {
    const a = await failWith({ response: { status: 403 } });
    expect(within(a.dialog).getByRole('alert')).toHaveTextContent("You don't have access to ask for a stop. Ask your clinic admin if you need it.");
  });
  it('no answer', async () => {
    const a = await failWith(new ClientUuidError('not-saved'));
    expect(within(a.dialog).getByRole('alert')).toHaveTextContent('Not sent. The server did not respond. Try again: it is sent once, so it is never sent twice.');
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('TASK-0079 Awaiting cosign (doctor / mid-level / admin): Stop lines', () => {
  const NOW = new Date('2026-12-24T12:00:00Z');
  const BANNER_PATIENT = { name: [{ given: ['Zzsc'], family: 'Example' }], gender: 'female', birthDate: '1990-01-01', identifier: [{ value: 'TEST-1', use: 'official' }] };
  const cosignFeature = (over: Partial<CosignFeature> = {}): CosignFeature => ({
    path: undefined,
    canSubmit: false,
    canCosign: true,
    inboxOn: true,
    cosignAny: false,
    inbox: tracked<PendingList>({ data: { rows: [mapPendingOrder(stopRep())], total: 1 } }),
    sent: tracked<PendingList>({ data: { rows: [], total: 0 } }),
    inboxAvailability: 'available',
    sentAvailability: 'off',
    me: { user: 'u-doc', provider: 'prov-doc' },
    ...over,
  });
  const view = (over: Partial<React.ComponentProps<typeof PendingOrderView>> = {}) => {
    const props = {
      item: tracked<PendingOrderItem>({ data: mapPendingOrder(stopRep()) }),
      feature: cosignFeature(),
      online: true,
      patient: BANNER_PATIENT,
      // an allergy to the drug being stopped is no reason to warn about stopping it
      allergies: tracked({ data: [{ id: 'a1', allergen: 'Paracetamol', reactions: ['Rash'], severity: 'moderate' as const, highCriticality: false }] }),
      now: NOW,
      onCosign: jest.fn(async () => ({ alreadyCosigned: false, count: 1 })),
      onReturn: jest.fn(async () => undefined),
      onWithdraw: jest.fn(async () => undefined),
      onEditAndCosign: jest.fn(),
      onEditAndResend: jest.fn(),
      onDone: jest.fn(),
      ...over,
    };
    wrap(<PendingOrderView {...props} />, '/cosign/po-9');
    return props;
  };

  it('inbox row: "Stop {order}" from whom', () => {
    wrap(<PendingRow row={mapPendingOrder(stopRep())} mode="inbox" now={NOW} onOpen={jest.fn()} />, '/cosign');
    expect(screen.getByRole('button', { name: /Zzsc Example, TEST-1, Stop Paracetamol 500 mg tablet, From Nia Nurse/ })).toBeInTheDocument();
  });

  it('one request: Stop line, reason, requester; no Edit and cosign; Cosign stops it (one call, toast)', async () => {
    const p = view();
    expect(screen.getByText('Stop Paracetamol 500 mg tablet')).toBeInTheDocument();
    expect(screen.getByText('Reason: Patient refused')).toBeInTheDocument();
    expect(screen.getByText(`Stops ${STOP_LINE.stops}`)).toBeInTheDocument();
    expect(screen.getByText('Nia Nurse · Today 10:15')).toBeInTheDocument();
    expect(screen.getByText('Stop request. The order stays active until you cosign. Cosign stops it now, under your name.')).toBeInTheDocument();
    expect(screen.queryByText(/patient is allergic to/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit and cosign' })).toBeNull();
    await userEvent.dblClick(screen.getByRole('button', { name: 'Cosign stop' }));
    await waitFor(() => expect(p.onDone).toHaveBeenCalled());
    expect(p.onCosign).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenCalledWith('Cosigned. The order is stopped now, under your name.', 'success');
  });

  it('Return sends the reason back; the order stays active', async () => {
    const p = view();
    await userEvent.click(screen.getByRole('button', { name: 'Return to Nia Nurse…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Return this stop request?' });
    expect(within(dialog).getByText('The order stays active. Nia Nurse sees your reason.')).toBeInTheDocument();
    await userEvent.type(within(dialog).getByLabelText('Reason (required)'), 'Keep it, pain not controlled');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Return' }));
    await waitFor(() => expect(p.onReturn).toHaveBeenCalledWith(expect.objectContaining({ uuid: 'po-9' }), 'Keep it, pain not controlled'));
  });

  it('400 stopNotActive at cosign: plain words, still pending (Return stays)', async () => {
    view({ onCosign: jest.fn(() => Promise.reject(refusal('agenticmrs.pendingOrder.stopNotActive', 'Paracetamol 500 mg tablet ORD-12 is no longer active'))) });
    await userEvent.click(screen.getByRole('button', { name: 'Cosign stop' }));
    expect(await screen.findByText('Not done. The order is no longer active, so there is nothing to stop. Return the request to close it.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Return to Nia Nurse…' })).toBeEnabled();
  });

  it('nurse: a returned stop request has no Edit and resend (ask again from the order row)', () => {
    const returned = mapPendingOrder(stopRep({ status: 'RETURNED', returnReason: 'Keep it' }));
    view({
      item: tracked<PendingOrderItem>({ data: returned }),
      feature: cosignFeature({ canCosign: false, canSubmit: true, me: { user: 'u-nurse', provider: 'prov-nurse' } }),
    });
    expect(screen.queryByRole('button', { name: 'Edit and resend' })).toBeNull();
    expect(screen.getByText('Nothing was stopped. To ask again, tap Request stop on the order.')).toBeInTheDocument();
    wrap(<SentForCosignSection feature={cosignFeature({ canSubmit: true, sent: tracked<PendingList>({ data: { rows: [returned], total: 1 } }) })} now={NOW} />, '/tasks');
    expect(screen.queryByRole('button', { name: /Edit and resend the order/ })).toBeNull();
  });
});
