/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// BUG-0260: the pharmacist's order.stop = 1 had no target on Orders (Stop sat on test rows only). Stop is now on every
// row the persona's order_types allow (pharmacist: drug rows; doctor: all), through the one stop flow
// (chart/use-stop-order.ts) that Medicines and the Summary use. The nurse (cosign) gets no Stop. Synthetic data only.
import * as fs from 'fs';
import * as path from 'path';
import React from 'react';
import { act, renderHook, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useConfig, useSession } from '@openmrs/esm-framework';
import { useShowButton } from './shell/buttons';
import { orderListKindAllowed, resolvePersonaPolicy } from './shell/persona-policy';
import { OrdersView } from './chart/chart-lists.component';
import { useStopOrder } from './chart/use-stop-order';
import { discontinueOrderOnce } from './resources/orders.resource';
import type { OrderItem } from './resources/chart-lists.resource';
import { ALLERGIES_STAY } from './resources/revalidate';
import { ok } from './design-gallery/fixtures';
import { renderInApp } from './test-utils/render';

jest.mock('./resources/orders.resource', () => ({
  ...jest.requireActual('./resources/orders.resource'),
  discontinueOrderOnce: jest.fn(() => Promise.resolve({ outcome: 'saved' })),
}));
const mockRevalidate = jest.fn(() => Promise.resolve());
jest.mock('./resources/revalidate', () => ({
  ...jest.requireActual('./resources/revalidate'),
  useRevalidatePatient: () => mockRevalidate,
}));

const UI = path.resolve(__dirname, '../../../../knowledgebase/ui');
const readJson = (f: string) => JSON.parse(fs.readFileSync(path.join(UI, f), 'utf8'));
const files = ['doctor', 'nurse', 'pharmacist'].map((f) => readJson(`${f}.json`));
const buttons = readJson('buttons.json');
const KB_CFG = {
  default: buttons.default,
  defaults: Object.fromEntries(
    buttons.buttons.filter((b: { default?: number }) => b.default === 0 || b.default === 1).map((b: { id: string; default: number }) => [b.id, b.default]),
  ),
  personas: files.map((p) => ({ id: p.id, roles: p.roles, show: p.show, order_policy: p.order_policy, note_policy: p.note_policy })),
};
const ROLE = { doctor: 'Organizational: Doctor', nurse: 'Organizational: Nurse', pharmacist: 'Organizational: Pharmacist' };
const useAs = (roles: Array<string>) => {
  (useConfig as jest.Mock).mockReturnValue({ buttons: KB_CFG, orders: { careSettingUuid: 'cs' } });
  (useSession as jest.Mock).mockReturnValue({
    authenticated: true,
    user: { display: 'u', roles: roles.map((display) => ({ display })) },
    currentProvider: { uuid: 'prov-1' },
    sessionLocation: { uuid: 'loc-1' },
  });
};
afterEach(() => {
  (useConfig as jest.Mock).mockReset();
  (useSession as jest.Mock).mockReset();
  jest.clearAllMocks();
});

const DRUG = 'ot-drug';
const TEST = 'ot-test';
const orders: Array<OrderItem> = [
  { uuid: 'o-lasix', type: 'Drug Order', name: 'Lasix 20mg', detail: '20 mg oral', orderTypeUuid: DRUG, conceptUuid: 'c-lasix', activated: '2026-12-04T01:58:34Z' },
  { uuid: 'o-bmp', type: 'Test Order', name: 'Basic metabolic panel', orderTypeUuid: TEST, conceptUuid: 't-bmp', activated: '2026-12-05T08:00:00Z' },
];
const common = {
  patientUuid: 'p1',
  allergies: ok([]),
  chartBasePath: '',
  dashboard: 'orders',
  kinds: { drugOrderTypeUuid: DRUG, testOrderTypeUuid: TEST },
  orders: ok(orders),
  onRenew: jest.fn(),
  onChangeDose: jest.fn(),
};

describe('BUG-0260 Orders: Stop on the rows the persona may act on', () => {
  it('pharmacist (drug only): Stop on the drug row, not on the test row; Stop -> Stop order stops that drug order', async () => {
    useAs([ROLE.pharmacist]);
    const policy = resolvePersonaPolicy(KB_CFG, [ROLE.pharmacist]);
    const onStop = jest.fn(() => Promise.resolve());
    renderInApp(<OrdersView {...common} onStop={onStop} canActOn={(k) => orderListKindAllowed(policy, k)} />, '/patient/p1/orders');
    expect(screen.getByRole('button', { name: 'Renew Lasix 20mg' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Stop Basic metabolic panel' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Stop Lasix 20mg' }));
    const sheet = screen.getByRole('dialog', { name: 'Stop this order?' });
    await userEvent.click(within(sheet).getByRole('button', { name: 'Stop order' }));
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(onStop).toHaveBeenCalledWith(expect.objectContaining({ uuid: 'o-lasix' }), '');
    // stopped here: no second Stop on that row (BUG-0001)
    expect(screen.queryByRole('button', { name: 'Stop Lasix 20mg' })).not.toBeInTheDocument();
  });

  it('the drug row ⋮ sheet holds Change dose only (Stop is on the row, no second Stop)', async () => {
    useAs([ROLE.pharmacist]);
    renderInApp(<OrdersView {...common} onStop={jest.fn(() => Promise.resolve())} canActOn={(k) => k === 'meds'} />, '/patient/p1/orders');
    await userEvent.click(screen.getByRole('button', { name: 'Actions for Lasix 20mg' }));
    const sheet = screen.getByRole('dialog');
    expect(within(sheet).getByRole('button', { name: 'Change dose of Lasix 20mg' })).toBeInTheDocument();
    expect(within(sheet).queryByRole('button', { name: /^Stop/ })).not.toBeInTheDocument();
  });

  it('doctor (every type): Stop on the drug row and the test row', () => {
    useAs([ROLE.doctor]);
    const policy = resolvePersonaPolicy(KB_CFG, [ROLE.doctor]);
    renderInApp(<OrdersView {...common} onStop={jest.fn(() => Promise.resolve())} canActOn={(k) => orderListKindAllowed(policy, k)} />, '/patient/p1/orders');
    expect(screen.getByRole('button', { name: 'Stop Lasix 20mg' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Stop Basic metabolic panel' })).toBeInTheDocument();
  });

  it('no order.stop (onStop absent, e.g. the nurse): no Stop on any row', () => {
    useAs([ROLE.nurse]);
    renderInApp(<OrdersView {...common} />, '/patient/p1/orders');
    expect(screen.queryByRole('button', { name: /^Stop / })).not.toBeInTheDocument();
  });

  it('switches: order.stop is on for the pharmacist and the doctor, off for the nurse (cosign)', () => {
    const shows = (roles: Array<string>) => {
      useAs(roles);
      return renderHook(() => useShowButton()).result.current('order.stop');
    };
    expect([shows([ROLE.pharmacist]), shows([ROLE.doctor]), shows([ROLE.nurse])]).toEqual([true, true, false]);
  });
});

describe('BUG-0260 useStopOrder: the one stop flow', () => {
  it('one DISCONTINUE with the same client uuids on a retry, then reload and the given toast word', async () => {
    useAs([ROLE.pharmacist]);
    const { result } = renderHook(() => useStopOrder('p1', 'visit-1'));
    await act(() => result.current('o-lasix', 'side effect', 'Medicine stopped.'));
    await act(() => result.current('o-lasix', 'side effect', 'Medicine stopped.'));
    const calls = (discontinueOrderOnce as jest.Mock).mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[0][0]).toMatchObject({ patientUuid: 'p1', visitUuid: 'visit-1', providerUuid: 'prov-1', locationUuid: 'loc-1' });
    expect(calls[0][1]).toBe('o-lasix');
    expect(calls[0][2]).toBe('side effect');
    expect(calls[1][3].encounterUuid).toBe(calls[0][3].encounterUuid);
    expect(calls[1][3].orderUuid).toBe(calls[0][3].orderUuid);
    expect(mockRevalidate).toHaveBeenCalledWith('p1', ALLERGIES_STAY); // BUG-0445: a stop cannot change allergies; all else counts as old
  });
});
