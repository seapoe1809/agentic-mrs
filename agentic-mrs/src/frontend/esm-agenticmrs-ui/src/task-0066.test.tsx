/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// TASK-0066 (cycle 3): order acknowledgement on the phone, against the TASK-0065 contract (episodes module 1.3.0, mocked
// here: the live server runs 1.2.1). Synthetic data only.
import * as fs from 'fs';
import * as path from 'path';
import React from 'react';
import { act, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SWRConfig } from 'swr';
import { openmrsFetch, useConfig, useSession } from '@openmrs/esm-framework';
import { renderInApp } from './test-utils/render';
import { ToastHost } from './kit/overlays.component';
import { BUTTON_IDS, buttonVisible } from './shell/buttons';
import { BUTTON_PRIVILEGES, buttonAllowed } from './shell/button-privileges';
import { ACK_SCOPE_KEYS, resolvePersonaPolicy } from './shell/persona-policy';
import {
  ORDER_ACK_PROBE_ORDER,
  acknowledgeOrder,
  mapOrderAcks,
  mapPendingOrder,
  orderAckProbeUrl,
  pendingUrl,
  resetOrderAckProbeCache,
  scopeForOrder,
  undoOrderAck,
} from './resources/order-ack.resource';
import { DispenseAckWarning, type OrderAckFeature, OrderAckControl, useOrderAckFeature } from './components/order-ack.component';
import { OrdersToAcknowledgeView } from './screens/orders-to-acknowledge.component';
import type { PendingOrders } from './resources/order-ack.resource';
import { UUID_V4 } from './utils/client-uuid';
import { OrdersView } from './chart/chart-lists.component';
import type { OrderItem } from './resources/chart-lists.resource';
import { DispensingView, type DispensingViewProps } from './screens/dispensing.component';
import type { Prescription } from './resources/dispensing.resource';

const fetchMock = openmrsFetch as jest.Mock;
const configMock = useConfig as jest.Mock;
const sessionMock = useSession as jest.Mock;

const UI = path.resolve(__dirname, '../../../../knowledgebase/ui');
const readJson = (f: string) => JSON.parse(fs.readFileSync(path.join(UI, f), 'utf8'));
const FILES = ['doctor', 'nurse', 'midlevel', 'pharmacist', 'lab_tech', 'clerk', 'super_admin'];
const files = FILES.map((f) => readJson(`${f}.json`));
const buttons = readJson('buttons.json');
/** Same shape as kb_sync.py buttons_config. */
const KB_CFG = {
  default: buttons.default,
  defaults: Object.fromEntries(
    buttons.buttons.filter((b: { default?: number }) => b.default === 0 || b.default === 1).map((b: { id: string; default: number }) => [b.id, b.default]),
  ),
  personas: files.map((p) => ({
    id: p.id,
    roles: p.roles,
    show: p.show,
    order_policy: p.order_policy,
    note_policy: p.note_policy,
    acknowledge_scope: p.acknowledge_scope,
    acknowledge_scope_keys: p.acknowledge_scope_keys,
  })),
};
const ROLE = {
  doctor: 'Organizational: Doctor',
  nurse: 'Organizational: Nurse',
  pharmacist: 'Inventory Dispensing',
  lab: 'Organizational: Lab Technician',
  clerk: 'Organizational: Registration Clerk',
  admin: 'System Developer',
};
const ACK_PRIVS = ['Get Orders', 'AgenticMRS: Acknowledge Orders'];
const DRUG = 'type-drug';
const TEST = 'type-test';
const BASE = '/ws/rest/v1/agenticmrs/orderack';

const transport = () => new Error('Failed to fetch');
const status = (s: number, message?: string) => ({
  response: { status: s },
  responseBody: message ? { error: { message } } : undefined,
});

const feature = (over: Partial<OrderAckFeature> = {}): OrderAckFeature => ({
  on: true,
  availability: 'available',
  keys: ['nurse'],
  path: 'agenticmrs',
  types: { drugOrderTypeUuid: DRUG, testOrderTypeUuid: TEST },
  me: 'u-me',
  ...over,
});
const wrap = (ui: React.ReactElement, route = '/patient/p1/orders') =>
  renderInApp(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      {ui}
      <ToastHost />
    </SWRConfig>,
    route,
  );

beforeEach(() => {
  fetchMock.mockReset();
  configMock.mockReset();
  resetOrderAckProbeCache();
});

describe('TASK-0066 config: order.acknowledge is a switch; scope keys in the persona files', () => {
  it('switch in BUTTON_IDS, privilege map = Get Orders + AgenticMRS: Acknowledge Orders, default 0, gone from proposed', () => {
    expect(BUTTON_IDS).toContain('order.acknowledge');
    expect(BUTTON_PRIVILEGES['order.acknowledge']).toEqual([ACK_PRIVS]);
    const sw = buttons.buttons.find((b: { id: string }) => b.id === 'order.acknowledge');
    expect(sw).toMatchObject({ gated: true, default: 0, privileges: [ACK_PRIVS] });
    expect(readJson('proposed-buttons.json').buttons.map((b: { id: string }) => b.id)).not.toContain('order.acknowledge');
    for (const p of files) {
      expect(p.proposed_show['order.acknowledge']).toBeUndefined();
    }
    // clerk = 0 for now (SEC-REVIEW-2026-12-18 R1), scope key kept
    expect(Object.fromEntries(files.map((p) => [p.id, p.show['order.acknowledge']]))).toEqual({
      doctor: 0,
      nurse: 1,
      midlevel: 0,
      pharmacist: 1,
      lab_tech: 1,
      clerk: 0,
      admin: 1,
    });
    expect(files.find((p) => p.id === 'clerk').acknowledge_scope_keys).toEqual(['clerk']);
  });

  it('every scope key is a server scope; no persona -> scope map in the UI (keys come from the files)', () => {
    for (const p of files) {
      expect(p.acknowledge_scope_keys.every((k: string) => (ACK_SCOPE_KEYS as ReadonlyArray<string>).includes(k))).toBe(true);
    }
    const keys = (roles: Array<string>) => resolvePersonaPolicy(KB_CFG, roles).acknowledgeScopeKeys;
    expect(keys([ROLE.nurse])).toEqual(['nurse']);
    expect(keys([ROLE.pharmacist])).toEqual(['pharmacist']);
    expect(keys([ROLE.lab])).toEqual(['lab']);
    expect(keys([ROLE.doctor])).toEqual([]);
    // switch 0 = no scope, even with the key kept; clerk + nurse acknowledges as a nurse only
    expect(keys([ROLE.clerk])).toEqual([]);
    expect(keys([ROLE.clerk, ROLE.nurse])).toEqual(['nurse']);
    expect(keys([ROLE.admin])).toEqual(['nurse', 'pharmacist', 'lab', 'clerk']);
    expect(keys(['Some Other Role'])).toEqual([]);
  });

  it('shown to nurse / pharmacist / lab / admin; hidden for doctor, clerk, unmatched users and without the privilege', () => {
    expect(buttonVisible(KB_CFG, [ROLE.nurse], 'order.acknowledge')).toBe(true);
    expect(buttonVisible(KB_CFG, [ROLE.doctor], 'order.acknowledge')).toBe(false);
    expect(buttonVisible(KB_CFG, [ROLE.clerk], 'order.acknowledge')).toBe(false);
    expect(buttonVisible(KB_CFG, ['Some Other Role'], 'order.acknowledge')).toBe(false);
    const user = (privileges: Array<string>) => ({
      roles: [{ display: ROLE.nurse }],
      privileges: privileges.map((display) => ({ display })),
    });
    expect(buttonAllowed(user(['Get Orders']), 'order.acknowledge')).toBe(false);
    expect(buttonAllowed(user(ACK_PRIVS), 'order.acknowledge')).toBe(true);
  });
});

describe('TASK-0066 resource (TASK-0065 contract)', () => {
  it('scopeForOrder: specific scope first, else nurse, else none', () => {
    const types = { drugOrderTypeUuid: DRUG, testOrderTypeUuid: TEST };
    expect(scopeForOrder(DRUG, ['pharmacist'], types)).toBe('pharmacist');
    expect(scopeForOrder(TEST, ['pharmacist'], types)).toBeUndefined();
    expect(scopeForOrder(TEST, ['lab'], types)).toBe('lab');
    expect(scopeForOrder(DRUG, ['nurse'], types)).toBe('nurse');
    expect(scopeForOrder(DRUG, ['nurse', 'pharmacist', 'lab', 'clerk'], types)).toBe('pharmacist');
    expect(scopeForOrder('type-other', ['nurse', 'pharmacist', 'lab', 'clerk'], types)).toBe('nurse');
    expect(scopeForOrder('type-ref', ['clerk'], { ...types, referralOrderTypeUuid: 'type-ref' })).toBe('clerk');
    expect(scopeForOrder(undefined, [], types)).toBeUndefined();
  });

  it('pending URL: only the nurse sends the location', () => {
    expect(pendingUrl('agenticmrs', 'nurse', 'loc-1', 25, 25)).toBe(`${BASE}/pending?scope=nurse&location=loc-1&startIndex=25&limit=25`);
    expect(pendingUrl('agenticmrs', 'pharmacist', 'loc-1')).toBe(`${BASE}/pending?scope=pharmacist&startIndex=0&limit=25`);
  });

  it('maps acks (active only, newest first, person name) and pending orders', () => {
    const acks = mapOrderAcks({
      results: [
        {
          uuid: 'a1',
          scope: 'nurse',
          dateAcknowledged: '2026-12-18T08:00:00.000+0000',
          acknowledgedBy: { uuid: 'u1', display: 'nurse', person: { display: 'Asha Exmple' } },
        },
        { uuid: 'a2', scope: 'lab', voided: true },
        {
          uuid: 'a3',
          scope: 'pharmacist',
          dateAcknowledged: '2026-12-18T09:00:00.000+0000',
          acknowledgedBy: { uuid: 'u2', display: 'pharm' },
        },
      ],
    });
    expect(acks.map((a) => [a.uuid, a.byName])).toEqual([
      ['a3', 'pharm'],
      ['a1', 'Asha Exmple'],
    ]);
    expect(
      mapPendingOrder({
        uuid: 'o1',
        concept: { display: 'Complete blood count' },
        patient: { uuid: 'p1', display: '1000EUU - Zzsc Zzscretry' },
        orderer: { display: 'Dr Kim - Clinician' },
      }),
    ).toMatchObject({
      name: 'Complete blood count',
      patientUuid: 'p1',
      patientId: '1000EUU',
      patientName: 'Zzsc Zzscretry',
      orderer: 'Dr Kim',
    });
  });

  it('POST carries order, scope and the client uuid; outcomes per status', async () => {
    fetchMock.mockResolvedValueOnce({ data: { uuid: 'ack-1' } });
    await expect(acknowledgeOrder('agenticmrs', 'o1', 'lab', 'c-1')).resolves.toEqual({ kind: 'saved', uuid: 'ack-1' });
    expect(fetchMock).toHaveBeenCalledWith(BASE, expect.objectContaining({ method: 'POST', body: { order: 'o1', scope: 'lab', uuid: 'c-1' } }));
    const outcome = async (e: unknown) => {
      fetchMock.mockRejectedValueOnce(e);
      return (await acknowledgeOrder('agenticmrs', 'o1', 'lab', 'c-1')).kind;
    };
    expect(await outcome(status(403))).toBe('forbidden');
    expect(await outcome(status(404))).toBe('missing');
    expect(await outcome(transport())).toBe('unknown');
    expect(await outcome(status(504))).toBe('unknown');
    expect(await outcome(status(500, 'boom'))).toBe('unknown');
    expect(await outcome(status(400, 'uuid c-1 is already used by another record'))).toBe('conflict');
    expect(await outcome(status(400, 'the lab scope acknowledges test orders only'))).toBe('refused');
  });

  it('Undo = DELETE /orderack/{uuid}?reason=', async () => {
    fetchMock.mockResolvedValueOnce({ data: null });
    await undoOrderAck('agenticmrs', 'ack-1');
    expect(fetchMock).toHaveBeenCalledWith(`${BASE}/ack-1?reason=Undone%20by%20the%20acknowledger`, {
      method: 'DELETE',
    });
  });
});

describe('TASK-0066 useOrderAckFeature: hidden on 404 and without the privilege', () => {
  const as = (privileges: Array<string>) => {
    configMock.mockReturnValue({
      buttons: KB_CFG,
      criticalAck: { path: 'agenticmrs' },
      orders: { drugOrderTypeUuid: DRUG, testOrderTypeUuid: TEST },
    });
    sessionMock.mockReturnValue({
      authenticated: true,
      user: {
        uuid: 'u-n',
        display: 'nurse',
        roles: [{ display: ROLE.nurse }],
        privileges: privileges.map((display) => ({ display })),
      },
    });
  };
  const hook = () =>
    renderHook(() => useOrderAckFeature(), {
      wrapper: ({ children }) => <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{children}</SWRConfig>,
    });

  it('privilege missing: off, and no request at all', async () => {
    as(['Get Orders']);
    const { result } = hook();
    expect(result.current.on).toBe(false);
    await act(async () => {});
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('module 1.2.1 (probe 404): off', async () => {
    as(ACK_PRIVS);
    fetchMock.mockRejectedValue(status(404));
    const { result } = hook();
    await waitFor(() => expect(result.current.availability).toBe('missing'));
    expect(result.current.on).toBe(false);
    expect(fetchMock).toHaveBeenCalledWith(`${BASE}?order=${ORDER_ACK_PROBE_ORDER}&limit=1&v=ref`);
  });

  it('BUG-0210: the probe is the lightest read (no order, one row, ref)', () => {
    expect(orderAckProbeUrl('agenticmrs')).toBe(`${BASE}?order=${ORDER_ACK_PROBE_ORDER}&limit=1&v=ref`);
  });

  it('BUG-0210: a 404 is remembered for the session: the next app load (fresh SWR cache) sends no probe', async () => {
    as(ACK_PRIVS);
    fetchMock.mockRejectedValue(status(404));
    const first = hook();
    await waitFor(() => expect(first.result.current.availability).toBe('missing'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    first.unmount();
    fetchMock.mockClear();
    const again = hook();
    expect(again.result.current.availability).toBe('missing');
    expect(again.result.current.on).toBe(false);
    await act(async () => {});
    expect(fetchMock).not.toHaveBeenCalled();
    expect(window.sessionStorage.getItem('agenticmrs.orderack.missing:agenticmrs:u-n')).toBe('1');
  });

  it('BUG-0210: a 5xx / no answer is not remembered (asked again on the next load)', async () => {
    as(ACK_PRIVS);
    fetchMock.mockRejectedValue(status(503));
    const first = hook();
    await waitFor(() => expect(first.result.current.availability).toBe('unknown'));
    first.unmount();
    fetchMock.mockClear();
    fetchMock.mockResolvedValue({ data: { results: [] } });
    const again = hook();
    await waitFor(() => expect(again.result.current.on).toBe(true));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('module 1.3.0 (probe 200): on, with the persona keys', async () => {
    as(ACK_PRIVS);
    fetchMock.mockResolvedValue({ data: { results: [] } });
    const { result } = hook();
    await waitFor(() => expect(result.current.on).toBe(true));
    expect(result.current.keys).toEqual(['nurse']);
  });
});

describe('TASK-0066 OrderAckControl (chart Orders row)', () => {
  const nurseAck = {
    uuid: 'a1',
    scope: 'nurse',
    dateAcknowledged: '2026-12-18T08:00:00.000+0000',
    acknowledgedBy: { uuid: 'u2', person: { display: 'Asha Exmple' } },
  };

  it('shows "Acknowledged by {name} (role) · time"; no button once the scope is acknowledged', async () => {
    fetchMock.mockResolvedValue({ data: { results: [nurseAck] } });
    wrap(<OrderAckControl feature={feature()} orderUuid="o1" name="Ceftriaxone" scope="nurse" online mode="lines" />);
    expect(await screen.findByTestId('order-ack-line')).toHaveTextContent(/^Acknowledged by Asha Exmple \(nurse\) · /);
    expect(screen.queryByRole('button', { name: 'Acknowledge Ceftriaxone' })).not.toBeInTheDocument();
  });

  it('another scope acknowledged: still offers mine', async () => {
    fetchMock.mockResolvedValue({ data: { results: [nurseAck] } });
    wrap(<OrderAckControl feature={feature({ keys: ['pharmacist'] })} orderUuid="o1" name="Ceftriaxone" scope="pharmacist" online mode="lines" />);
    await screen.findByTestId('order-ack-line');
    expect(screen.getByRole('button', { name: 'Acknowledge Ceftriaxone' })).toBeInTheDocument();
  });

  it('one tap: POST with a client uuid; Undo in the toast DELETEs the response uuid', async () => {
    const user = userEvent.setup();
    fetchMock.mockImplementation((url: string, init?: { method?: string }) => {
      if (init?.method === 'POST') {
        return Promise.resolve({ data: { uuid: 'ack-9' } });
      }
      return Promise.resolve({ data: { results: [] } });
    });
    wrap(<OrderAckControl feature={feature()} orderUuid="o1" name="Ceftriaxone" scope="nurse" online mode="lines" />);
    await user.click(await screen.findByRole('button', { name: 'Acknowledge Ceftriaxone' }));
    const post = fetchMock.mock.calls.find((c) => c[1]?.method === 'POST');
    expect(post?.[1].body).toMatchObject({ order: 'o1', scope: 'nurse' });
    expect(post?.[1].body.uuid).toMatch(UUID_V4);
    expect(await screen.findByText('Acknowledged. Saved with your name and the time.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Undo acknowledgement of Ceftriaxone' }));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(`${BASE}/ack-9?reason=Undone%20by%20the%20acknowledger`, {
        method: 'DELETE',
      }),
    );
    expect(await screen.findByText('Acknowledgement undone. Ceftriaxone is back on the list.')).toBeInTheDocument();
  });

  it('unknown outcome: Try again re-POSTs the SAME uuid; after a save the next intent gets a new one', async () => {
    const user = userEvent.setup();
    let posts = 0;
    fetchMock.mockImplementation((url: string, init?: { method?: string }) => {
      if (init?.method === 'POST') {
        posts++;
        return posts === 1 ? Promise.reject(transport()) : Promise.resolve({ data: { uuid: 'ack-1' } });
      }
      return Promise.resolve({ data: { results: [] } });
    });
    wrap(<OrderAckControl feature={feature()} orderUuid="o1" name="Ceftriaxone" scope="nurse" online mode="lines" />);
    await user.click(await screen.findByRole('button', { name: 'Acknowledge Ceftriaxone' }));
    expect(await screen.findByText(/Not confirmed\. The server did not answer\./)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try again: acknowledge Ceftriaxone' }));
    await screen.findByText('Acknowledged. Saved with your name and the time.');
    const uuids = fetchMock.mock.calls.filter((c) => c[1]?.method === 'POST').map((c) => c[1].body.uuid);
    expect(uuids).toHaveLength(2);
    expect(uuids[1]).toBe(uuids[0]);
  });

  it('403 -> "Not available for your role." and the button goes', async () => {
    const user = userEvent.setup();
    fetchMock.mockImplementation((url: string, init?: { method?: string }) =>
      init?.method === 'POST' ? Promise.reject(status(403)) : Promise.resolve({ data: { results: [] } }),
    );
    wrap(<OrderAckControl feature={feature()} orderUuid="o1" name="Ceftriaxone" scope="nurse" online mode="lines" />);
    await user.click(await screen.findByRole('button', { name: 'Acknowledge Ceftriaxone' }));
    expect(await screen.findByText('Not available for your role.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Acknowledge Ceftriaxone/ })).not.toBeInTheDocument();
  });

  it('404 on the write (older module): the control disappears', async () => {
    const user = userEvent.setup();
    fetchMock.mockImplementation((url: string, init?: { method?: string }) =>
      init?.method === 'POST' ? Promise.reject(status(404)) : Promise.resolve({ data: { results: [] } }),
    );
    wrap(<OrderAckControl feature={feature()} orderUuid="o1" name="Ceftriaxone" scope="nurse" online mode="lines" />);
    await user.click(await screen.findByRole('button', { name: 'Acknowledge Ceftriaxone' }));
    await waitFor(() => expect(screen.queryByTestId('order-ack')).not.toBeInTheDocument());
  });

  it('offline: says so, nothing is sent', async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue({ data: { results: [] } });
    wrap(<OrderAckControl feature={feature()} orderUuid="o1" name="Ceftriaxone" scope="nurse" online={false} mode="lines" />);
    await user.click(await screen.findByRole('button', { name: 'Acknowledge Ceftriaxone' }));
    expect(await screen.findByText('Offline. Connect to acknowledge.')).toBeInTheDocument();
    expect(fetchMock.mock.calls.some((c) => c[1]?.method === 'POST')).toBe(false);
  });

  it('feature off: renders nothing and reads nothing', async () => {
    wrap(<OrderAckControl feature={feature({ on: false })} orderUuid="o1" name="Ceftriaxone" scope="nurse" online mode="lines" />);
    await act(async () => {});
    expect(screen.queryByTestId('order-ack')).not.toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('pending mode (Laboratory / Dispensing rows): no read per row; after the tap a text "Acknowledged" badge', async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue({ data: { uuid: 'ack-2' } });
    wrap(<OrderAckControl feature={feature({ keys: ['lab'] })} orderUuid="o2" name="Malaria smear" scope="lab" online mode="pending" pending />);
    expect(fetchMock).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Acknowledge Malaria smear' }));
    expect(await screen.findByText('Acknowledged')).toBeInTheDocument();
    expect(fetchMock.mock.calls[0][1].body).toMatchObject({ order: 'o2', scope: 'lab' });
  });
});

describe('TASK-0066 Dispense warning (PERSONAS.md §7: warn, never block)', () => {
  it('no pharmacist ack: warning with Acknowledge for the pharmacist; tapping it verifies', async () => {
    const user = userEvent.setup();
    fetchMock.mockImplementation((url: string, init?: { method?: string }) =>
      init?.method === 'POST' ? Promise.resolve({ data: { uuid: 'ack-p' } }) : Promise.resolve({ data: { results: [] } }),
    );
    wrap(<DispenseAckWarning feature={feature({ keys: ['pharmacist'] })} orderUuid="rx1" name="Amoxicillin 500 mg" online />, '/dispensing');
    expect(await screen.findByText('Not verified by a pharmacist yet.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Acknowledge Amoxicillin 500 mg as verified' }));
    expect(fetchMock.mock.calls.find((c) => c[1]?.method === 'POST')?.[1].body).toMatchObject({
      order: 'rx1',
      scope: 'pharmacist',
    });
    await waitFor(() => expect(screen.queryByText('Not verified by a pharmacist yet.')).not.toBeInTheDocument());
  });

  it('a non-pharmacist dispenser sees the warning without the button', async () => {
    fetchMock.mockResolvedValue({ data: { results: [] } });
    wrap(<DispenseAckWarning feature={feature({ keys: ['nurse'] })} orderUuid="rx1" name="Amoxicillin 500 mg" online />, '/dispensing');
    expect(await screen.findByText(/ask a pharmacist to verify it\. You can still dispense\./)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /as verified/ })).not.toBeInTheDocument();
  });

  it('verified: shows who verified, no warning', async () => {
    fetchMock.mockResolvedValue({
      data: {
        results: [
          {
            uuid: 'a',
            scope: 'pharmacist',
            dateAcknowledged: '2026-12-18T08:00:00.000+0000',
            acknowledgedBy: { person: { display: 'Ravi Exmple' } },
          },
        ],
      },
    });
    wrap(<DispenseAckWarning feature={feature({ keys: ['pharmacist'] })} orderUuid="rx1" name="Amoxicillin 500 mg" online />, '/dispensing');
    expect(await screen.findByTestId('dispense-verified')).toHaveTextContent('Acknowledged by Ravi Exmple (pharmacist)');
    expect(screen.queryByText('Not verified by a pharmacist yet.')).not.toBeInTheDocument();
  });
});

describe('TASK-0066 Tasks: Orders to acknowledge', () => {
  const list = (over: Partial<PendingOrders> = {}): PendingOrders => ({
    data: [
      {
        uuid: 'o1',
        name: 'Complete blood count',
        orderType: 'Test Order',
        patientUuid: 'p1',
        patientName: 'Zzsc Zzscretry',
        patientId: '1000EUU',
        activated: '2026-12-18T08:00:00.000+0000',
        urgency: 'STAT',
      },
    ],
    total: 3,
    error: undefined,
    isLoading: false,
    loadingMore: false,
    hasMore: true,
    loadMore: jest.fn(),
    retry: jest.fn(),
    ...over,
  });
  const view = (props: Partial<React.ComponentProps<typeof OrdersToAcknowledgeView>> = {}) =>
    wrap(
      <OrdersToAcknowledgeView
        feature={feature({ keys: ['lab'] })}
        scope="lab"
        onScope={jest.fn()}
        list={list()}
        online
        needsLocation={false}
        referralOrdersSetUp={false}
        {...props}
      />,
      '/tasks',
    );

  it('rows: patient, order, STAT; row tap opens the patient Orders; Acknowledge under the row; Show more pages', async () => {
    const user = userEvent.setup();
    const l = list();
    view({ list: l });
    expect(screen.getByRole('heading', { name: /Orders to acknowledge/ })).toBeInTheDocument();
    expect(screen.getByText('Test orders not marked received yet, oldest first.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Acknowledge Complete blood count' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Show more (1 of 3)' }));
    expect(l.loadMore).toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: /Zzsc Zzscretry, 1000EUU, Complete blood count · Test Order, STAT/ }));
    expect(screen.getByTestId('location')).toHaveTextContent('/patient/p1/orders');
  });

  it('empty, 403, error, nurse without a location, clerk without a referral order type', () => {
    const { unmount } = view({ list: list({ data: [], total: 0, hasMore: false }) });
    expect(screen.getByText('No test orders waiting to be marked received.')).toBeInTheDocument();
    unmount();
    const u2 = view({ list: list({ data: undefined, error: status(403) as unknown as Error }) });
    expect(screen.getByText('Not available for your role.')).toBeInTheDocument();
    u2.unmount();
    const u3 = view({ list: list({ data: undefined, error: transport() }) });
    expect(screen.getByText("Orders to acknowledge didn't load. Try again.")).toBeInTheDocument();
    u3.unmount();
    const u4 = view({ scope: 'nurse', needsLocation: true, list: list({ data: undefined }) });
    expect(screen.getByText('Choose where you are working to see the orders to acknowledge there.')).toBeInTheDocument();
    u4.unmount();
    view({ scope: 'clerk', list: list({ data: [], total: 0, hasMore: false }) });
    expect(screen.getByText(/referrals are saved as letters/)).toBeInTheDocument();
  });

  it('404 (older module): the whole section is hidden', () => {
    view({ list: list({ data: undefined, error: status(404) as unknown as Error }) });
    expect(screen.queryByText('Orders to acknowledge')).not.toBeInTheDocument();
  });

  it('admin gets a scope picker; one scope = no picker', async () => {
    const user = userEvent.setup();
    const onScope = jest.fn();
    const { unmount } = view({ feature: feature({ keys: ['nurse', 'pharmacist', 'lab', 'clerk'] }), onScope });
    const picker = screen.getByRole('group', { name: 'Whose orders to acknowledge' });
    expect(
      within(picker)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['Nurse', 'Pharmacist', 'Lab', 'Front desk']);
    await user.click(within(picker).getByRole('button', { name: 'Pharmacist' }));
    expect(onScope).toHaveBeenCalledWith('pharmacist');
    unmount();
    view();
    expect(screen.queryByRole('group', { name: 'Whose orders to acknowledge' })).not.toBeInTheDocument();
  });
});

describe('TASK-0066 on the screens (chart Orders, Dispensing)', () => {
  const ok = <T,>(data: T) => ({ data, error: undefined, isLoading: false, savedAt: undefined, retry: jest.fn() });
  const orders: Array<OrderItem> = [
    {
      uuid: 'o-amox',
      type: 'Drug Order',
      name: 'Amoxicillin',
      orderTypeUuid: DRUG,
      conceptUuid: 'c-amox',
      activated: '2026-12-18T08:00:00Z',
    },
    {
      uuid: 'o-cbc',
      type: 'Test Order',
      name: 'Complete blood count',
      orderTypeUuid: TEST,
      conceptUuid: 't-cbc',
      activated: '2026-12-18T08:00:00Z',
    },
  ];
  const ordersView = (ack?: OrderAckFeature) =>
    wrap(
      <OrdersView
        patientUuid="p1"
        allergies={ok([])}
        chartBasePath=""
        dashboard="orders"
        kinds={{ drugOrderTypeUuid: DRUG, testOrderTypeUuid: TEST }}
        orders={ok(orders)}
        ack={ack}
      />,
    );

  it('chart Orders: the pharmacist acknowledges the drug row only; the nurse every row; feature off = no button', async () => {
    fetchMock.mockResolvedValue({ data: { results: [] } });
    const { unmount } = ordersView(feature({ keys: ['pharmacist'] }));
    expect(await screen.findByRole('button', { name: 'Acknowledge Amoxicillin' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Acknowledge Complete blood count' })).not.toBeInTheDocument();
    unmount();
    const u2 = ordersView(feature({ keys: ['nurse'] }));
    expect(await screen.findAllByRole('button', { name: /^Acknowledge / })).toHaveLength(2);
    u2.unmount();
    ordersView(undefined);
    expect(screen.queryByRole('button', { name: /^Acknowledge / })).not.toBeInTheDocument();
  });

  it('a completed test offers neither Acknowledge nor Request stop; a dispensed medicine, still in use, keeps both', async () => {
    fetchMock.mockResolvedValue({ data: { results: [] } });
    wrap(
      <OrdersView
        patientUuid="p1"
        allergies={ok([])}
        chartBasePath=""
        dashboard="orders"
        kinds={{ drugOrderTypeUuid: DRUG, testOrderTypeUuid: TEST }}
        orders={ok(orders.map((o) => ({ ...o, fulfillerStatus: 'COMPLETED' })))}
        ack={feature({ keys: ['nurse'] })}
        requestStop={{ pending: {}, send: jest.fn() } as never}
      />,
    );
    expect(await screen.findByRole('button', { name: 'Acknowledge Amoxicillin' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Request stop for Amoxicillin' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Acknowledge Complete blood count' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Request stop for Complete blood count' })).not.toBeInTheDocument();
  });

  it('Dispensing: the unverified warning sits in the sheet and Dispense stays available (warning, not block)', async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue({ data: { results: [] } });
    const rx = {
      uuid: 'rx1',
      patientUuid: 'p1',
      patientName: 'Zzsc Zzscretry',
      drug: 'Amoxicillin 500 mg',
      authored: '2026-12-18T08:00:00Z',
      quantity: { value: 30, unit: 'Capsule' },
      status: 'toDispense',
      dispenses: [],
      dispensed: 0,
      raw: {},
    } as unknown as Prescription;
    const loaded = <T,>(data: T) => ({ data, error: undefined, isLoading: false, retry: jest.fn() });
    wrap(
      <DispensingView
        worklist={{ ...ok([rx]), page: undefined } as unknown as DispensingViewProps['worklist']}
        days={90}
        online
        can={{ dispense: true, pause: false, close: false, substitute: false }}
        hooks={{ useAllergies: () => loaded([]), useValueSet: () => loaded([]), useSubstitutes: () => loaded([]) }}
        valueSets={{ pauseReason: 'a', closeReason: 'b', substitutionType: 'c', substitutionReason: 'd' }}
        onDispense={jest.fn(() => Promise.resolve())}
        onStatusChange={jest.fn(() => Promise.resolve())}
        onRetryStatus={jest.fn(() => Promise.resolve())}
        ack={{ feature: feature({ keys: ['pharmacist'] }), pending: new Set(['rx1']) }}
      />,
      '/dispensing',
    );
    // the row has its own Acknowledge (from the pending list, no read per row)
    expect(screen.getByRole('button', { name: 'Acknowledge Amoxicillin 500 mg' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Open Amoxicillin 500 mg for Zzsc Zzscretry/ }));
    expect(await screen.findByText('Not verified by a pharmacist yet.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Dispense' })).toBeEnabled();
  });
});
