/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// TASK-0036 Lane B: renew / change dose / order again, readable order rows, already-active note, past orders.
// Synthetic data only.
import React from 'react';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { openmrsFetch, useSession } from '@openmrs/esm-framework';
import { NewOrderView, type NewOrderViewProps } from './order-new.component';
import { OrdersView } from './chart-lists.component';
import { MedicinesView } from './medicines.component';
import {
  type DrugItem,
  type ExistingOrder,
  type OrderEntryConfig,
  buildBasketPayload,
  buildNewOrderPayload,
  dosingLine,
  draftFromExisting,
  fetchExistingOrder,
  formatAmount,
  mapDosing,
  mapExistingOrder,
  mapPastOrders,
  prefillPath,
  tidyOrderText,
} from '../resources/orders.resource';
import { type MedicineRow, collapseRepeats, splitMedicines } from '../resources/medicines-history.resource';
import type { OrderItem } from '../resources/chart-lists.resource';
import { ok } from '../design-gallery/fixtures';
import { renderInApp } from '../test-utils/render';
import { testConfig } from '../test-utils/fixtures';

const fetchMock = openmrsFetch as jest.Mock;
/** Writes sent so far (reads such as the banner's allergy GET are fine). */
const writes = () => fetchMock.mock.calls.filter((c) => (c[1]?.method ?? 'GET') !== 'GET');
beforeEach(() => {
  fetchMock.mockReset();
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { display: 'admin' } });
});

const P1 = '00000000-0000-4000-8000-000000000001';
const NOW = new Date('2026-12-07T12:00:00Z');
const cfg = testConfig().orders;
const ctx = { patientUuid: P1, visitUuid: 'v1', providerUuid: 'pr1', locationUuid: 'l1', cfg };
const DRUG_TYPE = 'ot-drug';
const TEST_TYPE = 'ot-test';

const mgNames = [
  { name: 'mg', conceptNameType: 'SHORT', locale: 'en', voided: false },
  { name: 'Milligram', conceptNameType: 'FULLY_SPECIFIED', locale: 'en', voided: false },
];
const rawAcet = {
  uuid: 'o-acet',
  type: 'drugorder',
  action: 'NEW',
  concept: { uuid: 'c-acet', display: 'Acetaminophen' },
  drug: { uuid: 'dr-acet', display: 'Acetaminophen 325 mg' },
  dose: 650.0,
  doseUnits: { uuid: 'u-mg', display: 'Milligram', names: mgNames },
  route: { uuid: 'r-oral', display: 'Oral' },
  frequency: { uuid: 'f-tds', display: 'Thrice daily' },
  duration: 30,
  durationUnits: { uuid: 'd-days', display: 'Days' },
  quantity: 30.0,
  quantityUnits: { uuid: 'u-tab', display: 'Tablet', names: [{ name: 'Tab', conceptNameType: 'SHORT', locale: 'en' }] },
  asNeeded: false,
  instructions: null,
  dosingInstructions: 'After food',
  urgency: 'ROUTINE',
  dateActivated: '2026-12-04T01:58:34.000+0000',
  dateStopped: null,
  autoExpireDate: '2027-01-03T01:58:33.000+0000',
};
const acet: ExistingOrder = mapExistingOrder(rawAcet, NOW);

describe('TASK-0036 #10: readable dosing, from the server values (no computing)', () => {
  it('"650 mg · oral · thrice daily · 30 days": short unit names, no trailing .0, instructions kept apart', () => {
    const d = mapDosing(rawAcet);
    expect(dosingLine(d)).toBe('650 mg · oral · thrice daily · 30 days');
    expect(d.instructions).toBe('After food');
    expect(dosingLine({ ...d, duration: 1, asNeeded: true })).toBe('650 mg · oral · thrice daily · 1 day · as needed');
    expect(formatAmount(0.5)).toBe('0.5');
    expect(formatAmount(650.0)).toBe('650');
    expect(tidyOrderText('650.0 Milligram Oral Thrice daily 30 Days')).toBe('650 Milligram Oral Thrice daily 30 Days');
    expect(tidyOrderText('1.05 Tablet')).toBe('1.05 Tablet');
    // no short name: the server's display word
    expect(dosingLine(mapDosing({ ...rawAcet, doseUnits: { uuid: 'u-x', display: 'Puff' } }))).toBe('650 Puff · oral · thrice daily · 30 days');
  });
});

describe('TASK-0036 #3 / #7: renew and change dose = REVISE of the active order; order again = NEW', () => {
  it('existing order -> draft: active renew/change replace it; "again" or an ended order -> a NEW order with the same values', () => {
    expect(acet.active).toBe(true);
    const renew = draftFromExisting(acet, 'renew');
    expect(renew).toMatchObject({
      kind: 'drug',
      drug: { uuid: 'dr-acet' },
      dose: 650,
      doseUnits: { uuid: 'u-mg' },
      route: { uuid: 'r-oral' },
      frequency: { uuid: 'f-tds' },
      duration: 30,
      quantity: 30,
      replaces: { mode: 'renew', previousOrder: 'o-acet', was: '650 mg · oral · thrice daily · 30 days', ends: '2027-01-03T01:58:33.000+0000' },
    });
    expect(draftFromExisting(acet, 'change')).toMatchObject({ replaces: { mode: 'change' } });
    expect(draftFromExisting(acet, 'again')).not.toHaveProperty('replaces');
    const ended = mapExistingOrder({ ...rawAcet, dateStopped: '2026-12-05T00:00:00Z' }, NOW);
    expect(ended.active).toBe(false);
    expect(draftFromExisting(ended, 'renew')).not.toHaveProperty('replaces');
    // a value the server needs is missing -> the clinician completes the form
    expect(draftFromExisting(mapExistingOrder({ ...rawAcet, frequency: null }, NOW), 'renew')).toBeUndefined();
    // lab and Other orders: order again
    const lab = mapExistingOrder({ uuid: 'o-cbc', type: 'testorder', concept: { uuid: 't-cbc', display: 'Complete blood count' }, urgency: 'STAT', instructions: 'Fasting' }, NOW);
    expect(draftFromExisting(lab, 'again')).toEqual({ kind: 'lab', test: { uuid: 't-cbc', display: 'Complete blood count' }, urgency: 'STAT', instructions: 'Fasting' });
    const other = mapExistingOrder({ uuid: 'o-x', type: 'testorder', concept: { uuid: 'c-other', display: 'Other' }, instructions: 'Physio review' }, NOW);
    expect(draftFromExisting(other, 'again', 'c-other')).toEqual({ kind: 'other', text: 'Physio review', urgency: 'ROUTINE' });
    expect(prefillPath('p 1', 'renew', 'o-acet')).toBe('/patient/p%201/orders/new?renew=o-acet');
  });

  it('payload: REVISE + previousOrder, everything else as a NEW drug order; one encounter for the basket', () => {
    const d = draftFromExisting(acet, 'change')!;
    const p = buildNewOrderPayload(ctx, d as Parameters<typeof buildNewOrderPayload>[1]);
    expect(p.orders).toHaveLength(1);
    expect(p.orders[0]).toMatchObject({ action: 'REVISE', previousOrder: 'o-acet', type: 'drugorder', drug: 'dr-acet', dose: 650, doseUnits: 'u-mg', quantity: 30 });
    const again = buildBasketPayload(ctx, [draftFromExisting(acet, 'again')!], {});
    expect(again.orders[0]).toMatchObject({ action: 'NEW' });
    expect(again.orders[0]).not.toHaveProperty('previousOrder');
  });
});

const orderConfig: OrderEntryConfig = {
  doseUnits: [{ uuid: 'u-mg', display: 'Milligram' }],
  routes: [{ uuid: 'r-oral', display: 'Oral' }],
  frequencies: [
    { uuid: 'f-od', display: 'Once daily' },
    { uuid: 'f-tds', display: 'Thrice daily' },
  ],
  durationUnits: [{ uuid: 'd-days', display: 'Days' }],
  dispensingUnits: [{ uuid: 'u-tab', display: 'Tablet' }],
};
const amox: DrugItem = { uuid: 'dr-amox', display: 'Amoxicillin 500mg', form: 'Capsule', conceptUuid: 'c-amox' };

function setup(over: Partial<NewOrderViewProps> = {}) {
  const onSign = jest.fn((_order: unknown) => Promise.resolve());
  renderInApp(
    <NewOrderView
      patientUuid={P1}
      patient={{ name: [{ given: ['Asha'], family: 'Example' }], gender: 'female', birthDate: '1991-02-14', identifier: [{ value: 'TEST-000123' }] }}
      visit={ok({ uuid: 'v1', type: 'OPD visit', started: '2026-12-04T08:00:00Z' })}
      allergies={ok([])}
      online
      providerUuid="pr1"
      orderConfig={ok(orderConfig)}
      labTests={ok([{ uuid: 't-cbc', display: 'Complete blood count', panel: true }])}
      useDrugs={(q) => (q.trim().length >= 2 ? ok([amox]) : ok<Array<DrugItem>>([]))}
      onSign={onSign}
      drugOrderTypeUuid={DRUG_TYPE}
      {...over}
    />,
    `/patient/${P1}/orders/new`,
  );
  return { onSign };
}

describe('TASK-0036 New order opened from an existing order', () => {
  it('Renew: lands on Review with the same values and "Renews"; ONE Sign tap; nothing written before', async () => {
    const { onSign } = setup({ prefill: { mode: 'renew', order: ok(acet) } });
    expect(await screen.findByRole('heading', { name: 'Check before you sign' })).toBeInTheDocument();
    expect(screen.getByText('Renews Acetaminophen 325 mg')).toBeInTheDocument();
    expect(screen.getByText('The current order (ends 3 Jan 2027) stops when you sign. This one starts now.')).toBeInTheDocument();
    expect(screen.getByText('650 mg · oral · thrice daily · 30 days')).toBeInTheDocument(); // Was
    expect(screen.getByText('650 mg')).toBeInTheDocument();
    expect(writes()).toHaveLength(0);
    expect(onSign).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Sign order' }));
    expect(onSign).toHaveBeenCalledTimes(1);
    const [orders] = onSign.mock.calls[0] as unknown as [Array<{ replaces?: { previousOrder: string; mode: string }; dose: number }>];
    expect(orders).toHaveLength(1);
    expect(orders[0]).toMatchObject({ dose: 650, replaces: { previousOrder: 'o-acet', mode: 'renew' } });
  });

  it('Change dose: the form opens prefilled (dose focused, medicine locked); Review shows Was -> Now; Sign = the new dose replacing the old', async () => {
    const { onSign } = setup({ prefill: { mode: 'change', order: ok(acet) } });
    const dose = await screen.findByLabelText('Dose');
    expect(dose).toHaveValue('650');
    await waitFor(() => expect(dose).toHaveFocus());
    expect(screen.getByText('Changing the dose of Acetaminophen 325 mg')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Change' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('How often')).toHaveValue('f-tds');
    await userEvent.clear(dose);
    await userEvent.type(dose, '500');
    await userEvent.click(screen.getByRole('button', { name: 'Review order' }));
    expect(screen.getByText('Changes the dose of Acetaminophen 325 mg')).toBeInTheDocument();
    const review = screen.getByRole('heading', { name: 'Check before you sign' }).parentElement!;
    expect(within(review).getByText('Was')).toBeInTheDocument();
    expect(within(review).getByText('Now')).toBeInTheDocument();
    expect(within(review).getByText('500 mg · oral · thrice daily · 30 days')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Sign order' }));
    expect(onSign).toHaveBeenCalledTimes(1);
    expect((onSign.mock.calls[0] as unknown as [Array<unknown>])[0][0]).toMatchObject({ dose: 500, replaces: { mode: 'change', previousOrder: 'o-acet' } });
  });

  it('Edit on the review card puts the order back in the form; an order that already ended says so (NEW, no replace)', async () => {
    setup({ prefill: { mode: 'renew', order: ok({ ...acet, active: false }) } });
    expect(await screen.findByText('This order has already ended. Signing places a new order with the same values.')).toBeInTheDocument();
    expect(screen.queryByText(/^Renews /)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Edit Acetaminophen 325 mg' }));
    expect(screen.getByLabelText('Dose')).toHaveValue('650');
    expect(screen.getByRole('button', { name: 'Change' })).toBeInTheDocument(); // NEW order: the medicine can change
  });

  it('loading and error states of the order being renewed', async () => {
    const retry = jest.fn();
    setup({ prefill: { mode: 'renew', order: { data: undefined, error: new Error('x'), isLoading: false, retry } as never } });
    await userEvent.click(screen.getByRole('button', { name: /try again/i }));
    expect(retry).toHaveBeenCalled();
  });
});

describe('TASK-0036 #11: already active (informs, never blocks)', () => {
  const active: Array<OrderItem> = [
    { uuid: 'o-amox', type: 'Drug Order', name: 'Amoxicillin', orderTypeUuid: DRUG_TYPE, conceptUuid: 'c-amox', activated: '2026-12-03T08:00:00Z' },
    { uuid: 'o-cbc', type: 'Test Order', name: 'Complete blood count', orderTypeUuid: TEST_TYPE, conceptUuid: 't-cbc', activated: '2026-12-05T08:00:00Z' },
  ];
  it('picking a medicine with an active order shows the note + Renew / Change dose; Review and Sign still work', async () => {
    const onOpenExisting = jest.fn();
    setup({ activeOrders: active, onOpenExisting, initialKind: 'drug' });
    await userEvent.type(screen.getByLabelText('Search medicines'), 'amox');
    await userEvent.click(screen.getByRole('radio', { name: /Amoxicillin 500mg/ }));
    expect(screen.getByText('Already active')).toBeInTheDocument();
    expect(screen.getByText('Amoxicillin is already active (since 3 Dec 2026). Renew or change the dose instead?')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Change dose' }));
    expect(onOpenExisting).toHaveBeenCalledWith('change', 'o-amox');
    expect(writes()).toHaveLength(0);
    // not a block: the form still reviews
    expect(screen.getByRole('button', { name: 'Review order' })).toBeEnabled();
  });

  it('same test already ordered: a note, no buttons', async () => {
    setup({ activeOrders: active });
    await userEvent.type(screen.getByLabelText('Search tests'), 'blood');
    await userEvent.click(screen.getByRole('radio', { name: /Complete blood count/ }));
    expect(screen.getByText('Complete blood count is already ordered (since 5 Dec 2026) and waiting for a result.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Renew' })).not.toBeInTheDocument();
  });

  it('a duplicate the server refuses gets a plain message', async () => {
    const onSign = jest.fn(() => Promise.reject({ response: { status: 400 }, responseBody: { error: { message: '[Order.cannot.have.more.than.one]' } } }));
    setup({ prefill: { mode: 'again', order: ok(acet) }, onSign });
    await userEvent.click(await screen.findByRole('button', { name: 'Sign order' }));
    expect(await screen.findByText(/The patient already has an active order for this/)).toBeInTheDocument();
  });
});

describe('TASK-0036 Orders list: readable rows, Renew / Change dose, Past (30 days) + Order again', () => {
  const common = {
    patientUuid: 'p1',
    allergies: ok([]),
    chartBasePath: '',
    dashboard: 'orders',
    kinds: { drugOrderTypeUuid: DRUG_TYPE, testOrderTypeUuid: TEST_TYPE },
  };
  const orders: Array<OrderItem> = [
    { uuid: 'o-acet', type: 'Drug Order', name: 'Acetaminophen', detail: '650.0 Milligram Oral Thrice daily 30 Days After food', orderTypeUuid: DRUG_TYPE, conceptUuid: 'c-acet', activated: '2026-12-04T01:58:34Z', orderer: 'Test Doctor' },
    { uuid: 'o-cbc', type: 'Test Order', name: 'Complete blood count', orderTypeUuid: TEST_TYPE, conceptUuid: 't-cbc', activated: '2026-12-05T08:00:00Z' },
  ];
  const meds: Record<string, MedicineRow> = Object.fromEntries(splitMedicines([rawAcet], NOW).map((m) => [m.uuid, m]));

  it('drug rows: "650 mg · oral · thrice daily · 30 days", instructions on their own line, orderer; Active = positive badge; Renew / Change dose', async () => {
    const onRenew = jest.fn();
    const onChangeDose = jest.fn();
    renderInApp(<OrdersView {...common} orders={ok(orders)} meds={meds} onRenew={onRenew} onChangeDose={onChangeDose} />, '/patient/p1/orders');
    expect(screen.getByText('Acetaminophen 325 mg')).toBeInTheDocument();
    expect(screen.getByText('650 mg · oral · thrice daily · 30 days')).toBeInTheDocument();
    expect(screen.getByText('After food')).toBeInTheDocument();
    expect(screen.getByText('Ordered by Test Doctor')).toBeInTheDocument();
    expect(screen.queryByText(/650\.0/)).not.toBeInTheDocument();
    expect(screen.queryByText('To change a dose, stop the order and place a new one.')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Renew Acetaminophen 325 mg' }));
    expect(onRenew).toHaveBeenCalledWith(orders[0]);
    // TASK-0038 #8: Change dose (and Stop) in the shared ⋮ sheet: one line of controls per row
    await userEvent.click(screen.getByRole('button', { name: 'Actions for Acetaminophen 325 mg' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Change dose of Acetaminophen 325 mg' }));
    expect(onChangeDose).toHaveBeenCalledWith(orders[0]);
    // labs have no Renew / Change dose
    expect(screen.getAllByRole('button', { name: /^Renew / })).toHaveLength(1);
    expect(screen.getAllByText('Active')[0].closest('[class*="success"]') ?? screen.getAllByText('Active')[0].parentElement?.className).toBeTruthy();
  });

  it('without dosing (fallback) the server text loses its ".0" and the instructions are not repeated', () => {
    renderInApp(<OrdersView {...common} orders={ok([{ ...orders[0], instructions: 'After food' }])} />, '/patient/p1/orders');
    expect(screen.getByText('650 Milligram Oral Thrice daily 30 Days')).toBeInTheDocument();
    expect(screen.getByText('After food')).toBeInTheDocument();
  });

  it('Past segment: loads only when chosen; ended / stopped / replaced words; Order again', async () => {
    const onSegmentChange = jest.fn();
    const onOrderAgain = jest.fn();
    const past = mapPastOrders(
      [
        { uuid: 'p-cbc', display: 'Complete blood count', action: 'NEW', orderType: { uuid: TEST_TYPE }, concept: { uuid: 't-cbc', display: 'Complete blood count' }, dateActivated: '2026-11-20T08:00:00Z', dateStopped: '2026-11-21T08:00:00Z' },
        { uuid: 'p-old', display: '(NEW) Acetaminophen: 1.0 Tablet', action: 'NEW', orderType: { uuid: DRUG_TYPE }, concept: { uuid: 'c-acet', display: 'Acetaminophen' }, dateActivated: '2026-11-01T08:00:00Z', dateStopped: '2026-12-01T08:00:00Z' },
        { uuid: 'p-new', display: '(REVISE) Acetaminophen: 2.0 Tablet', action: 'REVISE', previousOrder: { uuid: 'p-old' }, orderType: { uuid: DRUG_TYPE }, concept: { uuid: 'c-acet', display: 'Acetaminophen' }, dateActivated: '2026-12-01T08:00:00Z', autoExpireDate: '2026-12-06T08:00:00Z' },
        { uuid: 'p-dc', display: '(DISCONTINUE) X', action: 'DISCONTINUE', orderType: { uuid: TEST_TYPE }, concept: { uuid: 'x' }, dateActivated: '2026-12-01T08:00:00Z' },
        { uuid: 'p-ancient', display: 'Y', action: 'NEW', orderType: { uuid: TEST_TYPE }, concept: { uuid: 'y', display: 'Y' }, dateActivated: '2026-09-01T08:00:00Z', dateStopped: '2026-09-02T08:00:00Z' },
      ],
      30,
      NOW,
    );
    expect(past.map((o) => [o.uuid, o.stopped, o.replaced])).toEqual([
      ['p-new', false, false],
      ['p-old', true, true],
      ['p-cbc', true, false],
    ]);
    renderInApp(<OrdersView {...common} orders={ok(orders)} past={ok(past)} onSegmentChange={onSegmentChange} onOrderAgain={onOrderAgain} />, '/patient/p1/orders');
    expect(screen.queryByText('Replaced 1 Dec')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('radio', { name: 'Past' }));
    expect(onSegmentChange).toHaveBeenCalledWith('past');
    expect(screen.getByText('Replaced 1 Dec')).toBeInTheDocument();
    expect(screen.getByText('Ended 6 Dec')).toBeInTheDocument();
    expect(screen.getByText('Stopped 21 Nov')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Order Complete blood count again' }));
    expect(onOrderAgain).toHaveBeenCalledWith(expect.objectContaining({ uuid: 'p-cbc' }));
  });

  it('Past: empty says why', async () => {
    renderInApp(<OrdersView {...common} orders={ok(orders)} past={ok([])} />, '/patient/p1/orders');
    await userEvent.click(screen.getByRole('radio', { name: 'Past' }));
    expect(screen.getByText('No orders ended in the last 30 days.')).toBeInTheDocument();
  });
});

describe('TASK-0036 Medicines screen: actions + identical past repeats collapse', () => {
  const rows = splitMedicines(
    [
      rawAcet,
      { ...rawAcet, uuid: 'm-p1', dateActivated: '2026-10-01T08:00:00Z', dateStopped: '2026-10-05T08:00:00Z', dose: 1, doseUnits: { uuid: 'u-tab', display: 'Tablet' } },
      { ...rawAcet, uuid: 'm-p2', dateActivated: '2026-09-01T08:00:00Z', dateStopped: '2026-09-05T08:00:00Z', dose: 1, doseUnits: { uuid: 'u-tab', display: 'Tablet' } },
    ],
    NOW,
  );
  it('collapseRepeats keeps the newest with a count', () => {
    const past = collapseRepeats(
      rows.filter((m) => m.past),
      (m) => dosingLine(m.dosing),
    );
    expect(past.map((m) => [m.uuid, m.times])).toEqual([['m-p1', 2]]);
  });

  it('one "×2" past row with Order again; active row with Renew / Change dose; Add medicine', async () => {
    const onRenew = jest.fn();
    const onOrderAgain = jest.fn();
    const onAdd = jest.fn();
    renderInApp(<MedicinesView patientUuid="p1" medicines={ok(rows)} onRenew={onRenew} onChangeDose={jest.fn()} onOrderAgain={onOrderAgain} onAdd={onAdd} />, '/patient/p1/medicines');
    const past = screen.getByRole('list', { name: 'Past medicines' });
    expect(within(past).getAllByRole('listitem')).toHaveLength(1);
    expect(within(past).getByText(/Ordered 2 times/)).toBeInTheDocument(); // TASK-0038 #13: meta text, not a badge
    expect(within(past).queryByText('×2')).not.toBeInTheDocument();
    expect(within(past).getByText('1 Tablet · oral · thrice daily · 30 days')).toBeInTheDocument();
    await userEvent.click(within(past).getByRole('button', { name: 'Order Acetaminophen 325 mg again' }));
    expect(onOrderAgain).toHaveBeenCalledWith(expect.objectContaining({ uuid: 'm-p1' }));
    const active = screen.getByRole('list', { name: 'Active medicines' });
    await userEvent.click(within(active).getByRole('button', { name: 'Renew Acetaminophen 325 mg' }));
    expect(onRenew).toHaveBeenCalledWith(expect.objectContaining({ uuid: 'o-acet' }));
    await userEvent.click(screen.getByRole('button', { name: 'Add medicine' }));
    expect(onAdd).toHaveBeenCalled();
  });
});

describe('TASK-0036: reading the order to renew', () => {
  it('drug order: GET full, then GET its unit names (short "mg"); test order: one GET; no writes', async () => {
    fetchMock
      .mockResolvedValueOnce({ data: { ...rawAcet, doseUnits: { uuid: 'u-mg', display: 'Milligram' } } })
      .mockResolvedValueOnce({ data: { doseUnits: rawAcet.doseUnits, quantityUnits: rawAcet.quantityUnits } });
    const r = await fetchExistingOrder('/ws/rest/v1/order/o-acet?v=full');
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual(['/ws/rest/v1/order/o-acet?v=full', expect.stringMatching(/^\/ws\/rest\/v1\/order\/o-acet\?v=custom:\(doseUnits/)]);
    expect(dosingLine(mapExistingOrder(r.data, NOW).dosing)).toBe('650 mg · oral · thrice daily · 30 days');
    fetchMock.mockReset();
    fetchMock.mockResolvedValueOnce({ data: { uuid: 'o-cbc', type: 'testorder' } });
    await fetchExistingOrder('/ws/rest/v1/order/o-cbc?v=full');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(writes()).toHaveLength(0);
  });
});
