/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// TASK-0089 H7: "Orders to acknowledge" says what was ordered and who ordered it. Synthetic data only.
import React from 'react';
import { screen } from '@testing-library/react';
import { renderInApp } from './test-utils/render';
import { type PendingOrder, type PendingOrders, mapPendingOrder } from './resources/order-ack.resource';
import type { OrderAckFeature } from './components/order-ack.component';
import { OrdersToAcknowledgeView } from './screens/orders-to-acknowledge.component';

type Raw = Parameters<typeof mapPendingOrder>[0];

const MG = { uuid: 'u-mg', display: 'Milligram', names: [{ name: 'Milligram', conceptNameType: 'FULLY_SPECIFIED', locale: 'en' }, { name: 'mg', conceptNameType: 'SHORT', locale: 'en' }] };
const TABLET = { uuid: 'u-tab', display: 'Tablet', names: [{ name: 'Tablet', conceptNameType: 'FULLY_SPECIFIED', locale: 'en' }] };

/** A row as module 1.9.6 sends it (shape read from the live 1.9.5 reply plus GET /order's dosing fields). */
const drug = (over: Partial<Raw> = {}): Raw => ({
  uuid: 'o1',
  display: '(NEW) Amlodipine 5mg: 5.0 Milligram Oral Once daily',
  type: 'drugorder',
  orderType: { display: 'Drug Order' },
  concept: { display: 'Amlodipine' },
  patient: { uuid: 'p1', display: '1000EUU - Zzsc Zzscretry' },
  orderer: { display: 'AMRS-DR-0001 - Dr Kim', person: { display: 'Dr Kim' } },
  instructions: null,
  drug: { display: 'Amlodipine 5mg' },
  drugNonCoded: null,
  dosingType: 'org.openmrs.SimpleDosingInstructions',
  dose: 5.0,
  doseUnits: MG,
  route: { uuid: 'r', display: 'Oral' },
  frequency: { uuid: 'f', display: 'Once daily' },
  duration: null,
  durationUnits: null,
  asNeeded: false,
  asNeededCondition: null,
  dosingInstructions: null,
  ...over,
});
const NO_STRUCTURE = { dose: null, doseUnits: null, route: null, frequency: null } as const;

const show = (raw: Raw) => {
  const data: Array<PendingOrder> = [mapPendingOrder(raw)];
  const list: PendingOrders = { data, total: 1, error: undefined, isLoading: false, loadingMore: false, hasMore: false, loadMore: jest.fn(), retry: jest.fn() };
  const feature: OrderAckFeature = { on: true, availability: 'available', keys: ['pharmacist'], path: 'agenticmrs', types: {}, me: 'u-me' };
  const { unmount } = renderInApp(
    <OrdersToAcknowledgeView feature={feature} scope="pharmacist" onScope={jest.fn()} list={list} online needsLocation={false} referralOrdersSetUp={false} />,
    '/tasks',
  );
  const row = screen.getByRole('button', { name: /open orders/ });
  // eslint-disable-next-line testing-library/no-node-access
  const lines = Array.from(row.querySelectorAll('span[style*="block"]')).map((e) => e.textContent);
  const label = row.getAttribute('aria-label') ?? '';
  unmount();
  return { lines, label };
};

describe('TASK-0089 H7: a drug row shows the dose as ordered and who ordered it', () => {
  it('complete dosing; "Drug Order" is dropped; the screen reader hears the same lines', () => {
    const { lines, label } = show(drug());
    expect(lines).toEqual(['Amlodipine 5 mg · oral · once daily', 'Ordered by Dr Kim']);
    expect(label).toContain('Zzsc Zzscretry, 1000EUU, Amlodipine 5 mg · oral · once daily, Ordered by Dr Kim');
    expect(label).not.toContain('Drug Order');
  });

  it.each([
    [0.5, '0.5 mg'],
    [650.0, '650 mg'],
    [0.0625, '0.0625 mg'],
    [162.5, '162.5 mg'],
    [1000, '1000 mg'],
  ])('amount %p reads %p (never rounded)', (dose, text) => {
    expect(show(drug({ dose })).lines[0]).toBe(`Amlodipine ${text} · oral · once daily`);
  });

  it('as needed (with and without a reason), duration, abbreviations kept', () => {
    expect(show(drug({ asNeeded: true, asNeededCondition: 'pain' })).lines[0]).toBe('Amlodipine 5 mg · oral · once daily · as needed for pain');
    expect(show(drug({ asNeeded: true })).lines[0]).toBe('Amlodipine 5 mg · oral · once daily · as needed');
    expect(show(drug({ duration: 1, durationUnits: { display: 'Days' } })).lines[0]).toBe('Amlodipine 5 mg · oral · once daily · 1 day');
    expect(show(drug({ route: { display: 'IV' }, frequency: { display: 'BID' }, duration: 3, durationUnits: { display: 'Days' } })).lines[0]).toBe('Amlodipine 5 mg · IV · BID · 3 days');
  });

  it('the product is named when the dose alone does not say it (tablets, another strength)', () => {
    expect(show(drug({ dose: 2, doseUnits: TABLET, concept: { display: 'Acetaminophen' }, drug: { display: 'Acetaminophen 325 mg' } })).lines).toEqual([
      'Acetaminophen 2 Tablet · oral · once daily',
      'Product: Acetaminophen 325 mg',
      'Ordered by Dr Kim',
    ]);
  });

  it('free text order: the text, even when old structured values are left on it', () => {
    const free = { dosingType: 'org.openmrs.FreeTextDosingInstructions', dosingInstructions: '2 tablets today, then 1 daily' };
    expect(show(drug({ ...NO_STRUCTURE, ...free, drug: null })).lines[0]).toBe('Amlodipine · 2 tablets today, then 1 daily');
    expect(show(drug({ ...free, drug: null, asNeeded: true })).lines[0]).toBe('Amlodipine · 2 tablets today, then 1 daily · as needed');
  });

  it.each([
    ['dose', { dose: null }],
    ['a dose of 0', { dose: 0 }],
    ['unit', { doseUnits: null }],
    ['route', { route: null }],
    ['frequency', { frequency: null }],
    ['everything', NO_STRUCTURE],
  ])('missing %s: no partly filled dose', (_, over) => {
    expect(show(drug({ ...over, drug: null })).lines).toEqual(['Amlodipine · Dose not given', 'Ordered by Dr Kim']);
    expect(show(drug({ ...over, drug: null, instructions: 'As directed' })).lines[0]).toBe('Amlodipine · As directed');
  });

  it('extra instructions on a complete dose are kept, once each', () => {
    expect(show(drug({ instructions: 'Hold if dizzy', dosingInstructions: 'With food' })).lines[1]).toBe('Instructions: With food · Hold if dizzy');
    expect(show(drug({ instructions: 'With food', dosingInstructions: 'With food' })).lines[1]).toBe('Instructions: With food');
  });

  it('a revised order shows its own dose; a free-text drug and a long name are shown in full', () => {
    expect(show(drug({ dose: 10, drug: { display: 'Amlodipine 5mg' }, display: '(REVISE) Amlodipine' })).lines).toEqual([
      'Amlodipine 10 mg · oral · once daily',
      'Product: Amlodipine 5mg',
      'Ordered by Dr Kim',
    ]);
    const long = 'Synthetic compound '.repeat(13).trim();
    expect(show(drug({ drugNonCoded: long, drug: null, concept: { display: 'Other' } })).lines[0]).toBe(`${long} 5 mg · oral · once daily`);
  });

  it('other order types: name and type, no dose text, no empty parts', () => {
    const test: Raw = { uuid: 't1', type: 'testorder', orderType: { display: 'Test Order' }, concept: { display: 'Complete blood count' }, patient: { uuid: 'p1', display: '1000EUU - Zzsc Zzscretry' } };
    expect(show(test).lines).toEqual(['Complete blood count · Test Order']);
    expect(show({ ...test, orderType: null, orderer: { display: 'AMRS-DR-0001 - Dr Kim' } }).lines).toEqual(['Complete blood count', 'Ordered by Dr Kim']);
  });

  it('older module (no dosing fields): the old row and where the dose is', () => {
    const old: Raw = {
      uuid: 'o1',
      type: 'drugorder',
      display: '(NEW) Amlodipine 5mg: 5.0 Milligram Oral Once daily',
      instructions: null,
      orderType: { display: 'Drug Order' },
      concept: { display: 'Amlodipine' },
      patient: { uuid: 'p1', display: '1000EUU - Zzsc Zzscretry' },
      orderer: { display: 'AMRS-DR-0001 - Test Doctor-One' },
    };
    expect(show(old).lines).toEqual(['Amlodipine · Drug Order', 'The dose is in the chart.', 'Ordered by Test Doctor-One']);
  });

  it('orderer: the name, never the provider identifier; nothing when there is none', () => {
    expect(show(drug({ orderer: { display: 'Test - Super User', person: null } })).lines[1]).toBe('Ordered by Super User');
    expect(show(drug({ orderer: { display: ' - Super User' } })).lines[1]).toBe('Ordered by Super User');
    expect(show(drug({ orderer: null })).lines).toHaveLength(1);
  });
});
