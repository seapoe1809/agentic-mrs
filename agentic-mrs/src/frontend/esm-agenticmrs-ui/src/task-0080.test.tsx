/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// TASK-0080: the ordering clinician (doctor, mid-level: no acknowledge scope) sees "Acknowledged by …" on their orders,
// read only. Mocked episodes module (GET /orderack?order=). Synthetic data only.
import * as fs from 'fs';
import * as path from 'path';
import React from 'react';
import { act, renderHook, screen, waitFor } from '@testing-library/react';
import { SWRConfig } from 'swr';
import { openmrsFetch, useConfig, useSession } from '@openmrs/esm-framework';
import { renderInApp } from './test-utils/render';
import { resetOrderAckProbeCache, ORDER_ACK_PROBE_ORDER } from './resources/order-ack.resource';
import { type OrderAckFeature, OrderAckLines, useOrderAckFeature } from './components/order-ack.component';
import { OrdersView } from './chart/chart-lists.component';
import type { OrderItem } from './resources/chart-lists.resource';

const fetchMock = openmrsFetch as jest.Mock;
const configMock = useConfig as jest.Mock;
const sessionMock = useSession as jest.Mock;

const DRUG = 'type-drug';
const TEST = 'type-test';
const BASE = '/ws/rest/v1/agenticmrs/orderack';
const ROLE_DOCTOR = 'Organizational: Doctor';

const UI = path.resolve(__dirname, '../../../../knowledgebase/ui');
const readJson = (f: string) => JSON.parse(fs.readFileSync(path.join(UI, f), 'utf8'));
const buttons = readJson('buttons.json');
const KB_CFG = {
  default: buttons.default,
  defaults: Object.fromEntries(
    buttons.buttons.filter((b: { default?: number }) => b.default === 0 || b.default === 1).map((b: { id: string; default: number }) => [b.id, b.default]),
  ),
  personas: ['doctor', 'nurse', 'midlevel'].map((f) => {
    const p = readJson(`${f}.json`);
    return { id: p.id, roles: p.roles, show: p.show, order_policy: p.order_policy, acknowledge_scope_keys: p.acknowledge_scope_keys };
  }),
};

const readOnly = (over: Partial<OrderAckFeature> = {}): OrderAckFeature => ({
  on: false,
  read: true,
  availability: 'available',
  keys: [],
  path: 'agenticmrs',
  types: { drugOrderTypeUuid: DRUG, testOrderTypeUuid: TEST },
  me: 'u-doc',
  ...over,
});

const ack = (uuid: string, scope: string, name: string, voided = false) => ({
  uuid,
  scope,
  voided,
  dateAcknowledged: '2026-12-18T08:00:00.000+0000',
  acknowledgedBy: { uuid: `u-${uuid}`, person: { display: name } },
});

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

/** Default SWR dedupe (as in the app), fresh cache per test. */
const wrap = (ui: React.ReactElement) => renderInApp(<SWRConfig value={{ provider: () => new Map() }}>{ui}</SWRConfig>, '/patient/p1/orders');
const view = (feature: OrderAckFeature | undefined, orders = ORDERS) =>
  wrap(
    <OrdersView
      patientUuid="p1"
      allergies={ok([])}
      chartBasePath=""
      dashboard="orders"
      kinds={{ drugOrderTypeUuid: DRUG, testOrderTypeUuid: TEST }}
      orders={ok(orders)}
      ack={feature}
    />,
  );
const ackReads = () => fetchMock.mock.calls.map((c) => String(c[0])).filter((u) => u.startsWith(`${BASE}?order=`));

beforeEach(() => {
  fetchMock.mockReset();
  configMock.mockReset();
  resetOrderAckProbeCache();
});

describe('TASK-0080 useOrderAckFeature({ read: true }): the doctor can read who acknowledged', () => {
  const asDoctor = (privileges: Array<string> | undefined) => {
    configMock.mockReturnValue({ buttons: KB_CFG, criticalAck: { path: 'agenticmrs' }, orders: { drugOrderTypeUuid: DRUG, testOrderTypeUuid: TEST } });
    sessionMock.mockReturnValue({
      authenticated: true,
      user: { uuid: 'u-doc', display: 'doctor', roles: [{ display: ROLE_DOCTOR }], ...(privileges ? { privileges: privileges.map((display) => ({ display })) } : {}) },
    });
  };
  const hook = (read?: boolean) =>
    renderHook(() => useOrderAckFeature(read ? { read: true } : undefined), {
      wrapper: ({ children }) => <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{children}</SWRConfig>,
    });

  it('chart Orders: one probe, read = true, no write control (on = false)', async () => {
    asDoctor(['Get Orders']);
    fetchMock.mockResolvedValue({ data: { results: [] } });
    const { result } = hook(true);
    await waitFor(() => expect(result.current.read).toBe(true));
    expect(result.current.on).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(`${BASE}?order=${ORDER_ACK_PROBE_ORDER}&limit=1&v=ref`);
  });

  it('other screens (no read option): still nothing asked for a doctor', async () => {
    asDoctor(['Get Orders']);
    const { result } = hook(false);
    await act(async () => {});
    expect(result.current.read).toBeFalsy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('no Get Orders: nothing asked, nothing shown', async () => {
    asDoctor(['Get Patients']);
    const { result } = hook(true);
    await act(async () => {});
    expect(result.current.read).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('endpoint missing (404): read = false', async () => {
    asDoctor(['Get Orders']);
    fetchMock.mockRejectedValue({ response: { status: 404 } });
    const { result } = hook(true);
    await waitFor(() => expect(result.current.availability).toBe('missing'));
    expect(result.current.read).toBe(false);
  });
});

describe('TASK-0080 chart Orders: read-only "Acknowledged by …" lines', () => {
  it('doctor: one line per active acknowledgement, no button, no Undo; voided ones are not shown', async () => {
    fetchMock.mockImplementation((url: string) =>
      Promise.resolve({
        data: {
          results: url.includes('o-amox')
            ? [ack('a1', 'pharmacist', 'Priya Exmple'), ack('a0', 'nurse', 'Old Undone', true)]
            : [ack('a2', 'lab', 'Lena Exmple'), ack('a3', 'nurse', 'Asha Exmple')],
        },
      }),
    );
    view(readOnly());
    const lines = await screen.findAllByTestId('order-ack-line');
    await waitFor(() => expect(screen.getAllByTestId('order-ack-line')).toHaveLength(3));
    const text = screen.getAllByTestId('order-ack-line').map((l) => l.textContent);
    expect(text.some((s) => /^Acknowledged by Priya Exmple \(pharmacist\) · /.test(s ?? ''))).toBe(true);
    expect(text.some((s) => /^Acknowledged by Lena Exmple \(lab\) · /.test(s ?? ''))).toBe(true);
    expect(text.some((s) => /^Acknowledged by Asha Exmple \(nurse\) · /.test(s ?? ''))).toBe(true);
    expect(screen.queryByText(/Old Undone/)).not.toBeInTheDocument();
    expect(lines.length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: /^Acknowledge|Undo/ })).not.toBeInTheDocument();
    expect(screen.queryAllByTestId('order-ack')).toHaveLength(0);
    // the order title stays whole above the lines (no truncation)
    expect(screen.getByText('Amoxicillin')).toBeInTheDocument();
  });

  it('request budget: at most one GET ?order= per visible active order (SWR dedupe), even when rendered twice', async () => {
    fetchMock.mockResolvedValue({ data: { results: [ack('a1', 'nurse', 'Asha Exmple')] } });
    const many = Array.from({ length: 15 }, (_, i) => order(`o-${i}`, `Order ${i}`, i % 2 ? DRUG : TEST));
    view(readOnly(), many);
    await waitFor(() => expect(screen.getAllByTestId('order-ack-line')).toHaveLength(15));
    const reads = ackReads();
    expect(reads).toHaveLength(15);
    expect(new Set(reads).size).toBe(15);
    expect(reads.every((u) => many.some((o) => u.includes(o.uuid)))).toBe(true);
    // the same order shown by two components at once: still one request
    fetchMock.mockClear();
    wrap(
      <>
        <OrderAckLines feature={readOnly()} orderUuid="o-same" />
        <OrderAckLines feature={readOnly()} orderUuid="o-same" />
      </>,
    );
    await waitFor(() => expect(screen.getAllByText(/Acknowledged by Asha Exmple/).length).toBeGreaterThanOrEqual(17));
    expect(ackReads()).toHaveLength(1);
  });

  it('one row fails: silent (no error line), the other row still shows its line', async () => {
    fetchMock.mockImplementation((url: string) =>
      url.includes('o-amox') ? Promise.reject({ response: { status: 500 } }) : Promise.resolve({ data: { results: [ack('a2', 'lab', 'Lena Exmple')] } }),
    );
    view(readOnly());
    await waitFor(() => expect(screen.getAllByTestId('order-ack-line')).toHaveLength(1));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText(/didn't load|Try again/i)).not.toBeInTheDocument();
  });

  it('endpoint missing / feature absent: nothing at all and no reads', async () => {
    fetchMock.mockResolvedValue({ data: { results: [ack('a1', 'nurse', 'Asha Exmple')] } });
    const a = view(readOnly({ read: false, availability: 'missing' }));
    await act(async () => {});
    expect(screen.queryAllByTestId('order-ack-line')).toHaveLength(0);
    a.unmount();
    view(undefined);
    await act(async () => {});
    expect(screen.queryAllByTestId('order-ack-line')).toHaveLength(0);
    expect(ackReads()).toHaveLength(0);
  });

  it('scope holder (pharmacist): drug row keeps the button control; the test row shows read-only lines; no row shows both', async () => {
    fetchMock.mockImplementation((url: string) =>
      Promise.resolve({ data: { results: url.includes('o-cbc') ? [ack('a2', 'lab', 'Lena Exmple')] : [] } }),
    );
    view(readOnly({ on: true, keys: ['pharmacist'] }));
    expect(await screen.findByRole('button', { name: 'Acknowledge Amoxicillin' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Acknowledge Complete blood count' })).not.toBeInTheDocument();
    expect(await screen.findByText(/^Acknowledged by Lena Exmple \(lab\) · /)).toBeInTheDocument();
    expect(screen.getAllByTestId('order-ack')).toHaveLength(1);
    expect(screen.getAllByTestId('order-ack-lines')).toHaveLength(1);
    expect(ackReads()).toHaveLength(2);
  });

  it('nurse (scope on every row): today\'s control unchanged, no read-only block', async () => {
    fetchMock.mockResolvedValue({ data: { results: [] } });
    view(readOnly({ on: true, keys: ['nurse'] }));
    expect(await screen.findAllByRole('button', { name: /^Acknowledge / })).toHaveLength(2);
    expect(screen.queryAllByTestId('order-ack-lines')).toHaveLength(0);
  });

  it('lines wrap at 360 px (no nowrap / ellipsis on the line)', async () => {
    fetchMock.mockResolvedValue({ data: { results: [ack('a1', 'nurse', 'Asha Exmple With A Very Long Family Name')] } });
    view(readOnly());
    const [line] = await screen.findAllByTestId('order-ack-line');
    const style = (line.closest('[data-testid="order-ack-lines"]') as HTMLElement).getAttribute('style') ?? '';
    expect(style).not.toMatch(/nowrap|ellipsis/);
    expect(line.getAttribute('style') ?? '').not.toMatch(/nowrap|ellipsis/);
  });
});
