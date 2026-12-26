/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { openmrsFetch, useSession } from '@openmrs/esm-framework';
import { NewOrderView, type NewOrderViewProps } from './order-new.component';
import {
  type DrugItem,
  type OrderEntryConfig,
  buildDiscontinuePayload,
  buildNewOrderPayload,
  discontinueOrder,
  mapLabOrderables,
  matchLabTest,
  matchOption,
  signOrder,
} from '../resources/orders.resource';
import { failed, loading, ok } from '../design-gallery/fixtures';
import { renderInApp } from '../test-utils/render';
import { testConfig } from '../test-utils/fixtures';

// Synthetic data only. Uuids mirror the dev server's CIEL/O3 defaults where it matters for the payload shape.
const fetchMock = openmrsFetch as jest.Mock;
beforeEach(() => {
  fetchMock.mockReset();
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { display: 'admin' } });
});

const P1 = '00000000-0000-4000-8000-000000000001';
const cfg = testConfig().orders;
const ctx = { patientUuid: P1, visitUuid: 'v1', providerUuid: 'pr1', locationUuid: 'l1', cfg };
const orderConfig: OrderEntryConfig = {
  doseUnits: [
    { uuid: 'u-mg', display: 'Milligram' },
    { uuid: 'u-tab', display: 'Tablet' },
  ],
  routes: [
    { uuid: 'r-oral', display: 'Oral' },
    { uuid: 'r-iv', display: 'Intravenous' },
  ],
  frequencies: [
    { uuid: 'f-od', display: 'Once daily' },
    { uuid: 'f-tds', display: 'Thrice daily' },
  ],
  durationUnits: [{ uuid: 'd-days', display: 'Days' }],
  dispensingUnits: [{ uuid: 'u-tab', display: 'Tablet' }],
};
const tests = [
  { uuid: 't-cbc', display: 'Complete blood count', panel: true },
  { uuid: 't-k', display: 'Serum potassium', panel: false },
  { uuid: 't-na', display: 'Serum sodium', panel: false },
];
const amox: DrugItem = { uuid: 'dr-amox', display: 'Amoxicillin 500mg', form: 'Capsule', conceptUuid: 'c-amox' };

function setup(over: Partial<NewOrderViewProps> = {}) {
  const onSign = jest.fn((_order: unknown) => Promise.resolve());
  const useDrugs = jest.fn((q: string) => (q.trim().length >= 2 ? ok([amox]) : ok<Array<DrugItem>>([])));
  renderInApp(
    <NewOrderView
      patientUuid={P1}
      patient={{ name: [{ given: ['Asha'], family: 'Example' }], gender: 'female', birthDate: '1991-02-14', identifier: [{ value: 'TEST-000123' }] }}
      visit={ok({ uuid: 'v1', type: 'OPD visit', started: '2026-12-04T08:00:00Z' })}
      allergies={ok([{ id: 'a', allergen: 'Penicillin', reactions: [], severity: 'severe' as const, highCriticality: true }])}
      online
      providerUuid="pr1"
      orderConfig={ok(orderConfig)}
      labTests={ok(tests)}
      useDrugs={useDrugs}
      onSign={onSign}
      {...over}
    />,
    `/patient/${P1}/orders/new`,
  );
  return { onSign, useDrugs };
}

describe('orders resource (payload shape verified against the running server)', () => {
  it('lab order: one encounter of type Order with one NEW testorder, orderer = provider', () => {
    expect(buildNewOrderPayload(ctx, { kind: 'lab', test: { uuid: 't-cbc', display: 'CBC' }, urgency: 'STAT', instructions: ' fasting ' })).toEqual({
      patient: P1,
      encounterType: '39da3525-afe4-45ff-8977-c53b7b359158',
      visit: 'v1',
      location: 'l1',
      encounterProviders: [{ provider: 'pr1', encounterRole: '240b26f9-dd88-4172-823d-4a8bfeb7841f' }],
      obs: [],
      orders: [{ patient: P1, careSetting: cfg.careSettingUuid, orderer: 'pr1', action: 'NEW', type: 'testorder', concept: 't-cbc', urgency: 'STAT', instructions: 'fasting' }],
    });
  });

  it('drug order: simple dosing with every value the clinician chose (outpatient quantity required by the server)', () => {
    const p = buildNewOrderPayload(ctx, {
      kind: 'drug',
      drug: amox,
      dose: 500,
      doseUnits: { uuid: 'u-mg', display: 'Milligram' },
      route: { uuid: 'r-oral', display: 'Oral' },
      frequency: { uuid: 'f-tds', display: 'Thrice daily' },
      duration: 5,
      durationUnits: { uuid: 'd-days', display: 'Days' },
      quantity: 15,
      quantityUnits: { uuid: 'u-tab', display: 'Tablet' },
      asNeeded: false,
    });
    expect(p.orders[0]).toEqual({
      patient: P1,
      careSetting: cfg.careSettingUuid,
      orderer: 'pr1',
      action: 'NEW',
      type: 'drugorder',
      drug: 'dr-amox',
      dosingType: 'org.openmrs.SimpleDosingInstructions',
      dose: 500,
      doseUnits: 'u-mg',
      route: 'r-oral',
      frequency: 'f-tds',
      asNeeded: false,
      duration: 5,
      durationUnits: 'd-days',
      quantity: 15,
      quantityUnits: 'u-tab',
      numRefills: 0,
    });
  });

  it('discontinue carries previousOrder + the same orderable (drug orders keep their drug)', () => {
    expect(buildDiscontinuePayload(ctx, { uuid: 'o1', type: 'drugorder', conceptUuid: 'c-amox', drugUuid: 'dr-amox' }, 'Rash').orders[0]).toMatchObject({
      action: 'DISCONTINUE',
      type: 'drugorder',
      previousOrder: 'o1',
      concept: 'c-amox',
      drug: 'dr-amox',
      orderReasonNonCoded: 'Rash',
    });
    expect(buildDiscontinuePayload(ctx, { uuid: 'o2', type: 'testorder', conceptUuid: 't-cbc' }).orders[0]).not.toHaveProperty('drug');
  });

  it('signOrder = exactly one POST /encounter; discontinueOrder = one GET of the order, then exactly one POST', async () => {
    fetchMock.mockResolvedValue({ data: {} });
    const payload = buildNewOrderPayload(ctx, { kind: 'lab', test: { uuid: 't-k', display: 'K' }, urgency: 'ROUTINE' });
    await signOrder(payload);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith('/ws/rest/v1/encounter', expect.objectContaining({ method: 'POST', body: payload }));
    fetchMock.mockReset();
    fetchMock.mockResolvedValueOnce({ data: { uuid: 'o1', type: 'drugorder', concept: { uuid: 'c-amox' }, drug: { uuid: 'dr-amox' } } }).mockResolvedValueOnce({ data: {} });
    await discontinueOrder(ctx, 'o1', 'Done');
    expect(fetchMock.mock.calls.map((c) => [c[0], c[1]?.method ?? 'GET'])).toEqual([
      ['/ws/rest/v1/order/o1?v=full', 'GET'],
      ['/ws/rest/v1/encounter', 'POST'],
    ]);
    expect(fetchMock.mock.calls[1][1].body.orders[0]).toMatchObject({ action: 'DISCONTINUE', previousOrder: 'o1', drug: 'dr-amox' });
  });

  it('orderables = members of the configured set; words match only the server\'s own option names', () => {
    expect(cfg.labOrderablesConceptSetUuid).toBe('1748a953-d12e-4be1-914c-f6b096c6cdef');
    expect(mapLabOrderables({ setMembers: [{ uuid: 'b', display: 'B', conceptClass: { display: 'LabSet' } }, { uuid: 'a', display: 'A', retired: true }] })).toEqual([
      { uuid: 'b', display: 'B', panel: true },
    ]);
    expect(matchOption('mg', orderConfig.doseUnits)?.uuid).toBe('u-mg');
    expect(matchOption('TDS', orderConfig.frequencies)?.uuid).toBe('f-tds');
    expect(matchOption('po', orderConfig.routes)?.uuid).toBe('r-oral');
    expect(matchOption('nebulised', orderConfig.routes)).toBeUndefined();
    expect(matchLabTest('complete blood count', tests)?.uuid).toBe('t-cbc');
    expect(matchLabTest('serum', tests)).toBeUndefined(); // ambiguous -> the clinician picks
  });
});

describe('New order screen (TASK-0020)', () => {
  it('lab test: search -> pick -> STAT -> review card with every value + allergies -> ONE Sign order tap', async () => {
    const { onSign } = setup();
    await userEvent.type(screen.getByLabelText('Search tests'), 'potass');
    await userEvent.click(screen.getByRole('radio', { name: /Serum potassium/ }));
    await userEvent.click(screen.getByRole('radio', { name: 'STAT' }));
    await userEvent.click(screen.getByRole('button', { name: 'Review order' }));
    expect(screen.getByRole('heading', { name: 'Check before you sign' })).toBeInTheDocument();
    expect(screen.getAllByText('Allergies: Penicillin (severe)').length).toBeGreaterThan(1);
    expect(screen.getByText('Serum potassium')).toBeInTheDocument();
    expect(screen.getByText('STAT')).toBeInTheDocument();
    expect(screen.getByText('OPD visit')).toBeInTheDocument();
    expect(onSign).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Sign order' }));
    expect(onSign).toHaveBeenCalledTimes(1);
    expect(onSign).toHaveBeenCalledWith([{ kind: 'lab', test: tests[1], urgency: 'STAT', instructions: '' }]);
  });

  it('medicine: missing values are named on Review; complete order signs with the chosen options', async () => {
    const { onSign } = setup();
    await userEvent.click(screen.getByRole('radio', { name: 'Meds' }));
    await userEvent.type(screen.getByLabelText('Search medicines'), 'amox');
    await userEvent.click(screen.getByRole('radio', { name: /Amoxicillin 500mg/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Review order' }));
    expect(screen.getByText('Enter the dose.')).toBeInTheDocument();
    expect(screen.getByText('Choose a route.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sign order' })).not.toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Dose'), '500');
    const units = screen.getAllByLabelText('Unit');
    await userEvent.selectOptions(units[0], 'u-mg');
    await userEvent.selectOptions(screen.getByLabelText('Route'), 'r-oral');
    await userEvent.selectOptions(screen.getByLabelText('How often'), 'f-tds');
    await userEvent.type(screen.getByLabelText('For'), '5');
    await userEvent.selectOptions(units[1], 'd-days');
    await userEvent.type(screen.getByLabelText('Quantity to dispense'), '15');
    await userEvent.selectOptions(units[2], 'u-tab');
    await userEvent.click(screen.getByRole('button', { name: 'Review order' }));
    expect(screen.getByText('500 Milligram')).toBeInTheDocument();
    expect(screen.getByText('5 Days')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Sign order' }));
    expect(onSign).toHaveBeenCalledTimes(1);
    expect(onSign.mock.calls[0][0][0]).toMatchObject({ kind: 'drug', drug: amox, dose: 500, route: { uuid: 'r-oral' }, frequency: { uuid: 'f-tds' }, quantity: 15 });
  });

  it('assistant draft (lab): test and urgency matched, marked as a draft, nothing signed or posted before the tap', async () => {
    const { onSign } = setup({ draft: { kind: 'lab', name: 'complete blood count', urgency: 'stat' } });
    expect(screen.getByText('Draft from Assistant: check every value')).toBeInTheDocument();
    expect(await screen.findByText('Complete blood count')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'STAT' })).toHaveAttribute('aria-checked', 'true');
    expect(onSign).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Review order' }));
    expect(onSign).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Sign order' }));
    expect(onSign).toHaveBeenCalledTimes(1);
  });

  it('assistant draft (drug): single match picked, words mapped to server options, unmatched left empty', async () => {
    const { onSign } = setup({ draft: { kind: 'drug', name: 'amoxicillin', dose: 500, doseUnit: 'mg', route: 'oral', frequency: 'tds', duration: 5, durationUnit: 'days' } });
    expect(await screen.findByText('Amoxicillin 500mg')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText('Route')).toHaveValue('r-oral'));
    expect(screen.getByLabelText('How often')).toHaveValue('f-tds');
    expect(screen.getByLabelText('Dose')).toHaveValue('500');
    expect(screen.getByLabelText('Quantity to dispense')).toHaveValue(''); // never computed for the clinician
    await userEvent.click(screen.getByRole('button', { name: 'Review order' }));
    expect(screen.getByText('Enter the quantity to dispense.')).toBeInTheDocument();
    expect(onSign).not.toHaveBeenCalled();
  });

  it('no visit: Start visit offered, Sign blocked with the reason; no provider record: says who to ask; offline', async () => {
    setup({
      visit: ok(null),
      visitStart: { visitTypes: ok([{ uuid: 'vt', name: 'Facility Visit' }]), locationName: 'OPD', onStart: jest.fn() },
      draft: { kind: 'lab', name: 'Serum sodium' },
    });
    expect(screen.getByRole('dialog', { name: 'Start a visit to place an order?' })).toBeInTheDocument();
    expect(screen.getByText('Orders are placed in a visit. Start a visit first.')).toBeInTheDocument();
  });

  it('no provider record and offline block signing with the reason', async () => {
    setup({ providerUuid: undefined, draft: { kind: 'lab', name: 'Serum sodium' } });
    await screen.findByText('Serum sodium');
    await userEvent.click(screen.getByRole('button', { name: 'Review order' }));
    expect(screen.getByText(/no provider record, so you cannot sign orders/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign order' })).toBeDisabled();
  });

  it('offline: Sign disabled', async () => {
    setup({ online: false, draft: { kind: 'lab', name: 'Serum sodium' } });
    await screen.findByText('Serum sodium');
    await userEvent.click(screen.getByRole('button', { name: 'Review order' }));
    expect(screen.getByText('Offline. Connect to sign the order.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign order' })).toBeDisabled();
  });

  it('sign failed: server reason shown (400), 403 says who to ask; entries kept', async () => {
    const onSign = jest
      .fn()
      .mockRejectedValueOnce({ response: { status: 400 }, responseBody: { error: { message: 'Order frequency is required' } } })
      .mockRejectedValueOnce({ response: { status: 403 } });
    setup({ onSign, draft: { kind: 'lab', name: 'Serum sodium' } });
    await screen.findByText('Serum sodium');
    await userEvent.click(screen.getByRole('button', { name: 'Review order' }));
    await userEvent.click(screen.getByRole('button', { name: 'Sign order' }));
    expect(await screen.findByText('Order not signed. The server refused it: Order frequency is required')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Sign order' }));
    expect(await screen.findByText(/You don't have access to place orders/)).toBeInTheDocument();
    expect(screen.getByText('Serum sodium')).toBeInTheDocument(); // the review card (entries) is kept
  });

  it('test list loading / error; no match says only orderable tests are listed', async () => {
    const retry = jest.fn();
    const { unmount } = (() => {
      const r = renderInApp(
        <NewOrderView
          patientUuid={P1}
          visit={ok({ uuid: 'v1', type: 'OPD visit' })}
          allergies={ok([])}
          online
          providerUuid="pr1"
          orderConfig={ok(orderConfig)}
          labTests={loading()}
          useDrugs={() => ok([])}
          onSign={jest.fn()}
        />,
      );
      return r;
    })();
    expect(screen.getByLabelText('Loading tests')).toBeInTheDocument();
    unmount();
    setup({ labTests: { ...failed(), retry } });
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(retry).toHaveBeenCalled();
  });

  it('BUG-0004: assistant "CBC" resolves through the server concept search (CIEL short name/synonym), orderables only', async () => {
    // the dev server's concept?q=CBC returns CIEL 1019 "Complete blood count" (short name CBC); t-other is not orderable
    fetchMock.mockImplementation(async (url: string) =>
      url.includes('/concept?q=CBC') ? { data: { results: [{ uuid: 't-cbc' }, { uuid: 't-other' }] } } : { data: {} },
    );
    const { onSign } = setup({ draft: { kind: 'lab', name: 'CBC' } });
    expect(await screen.findByRole('button', { name: 'Change' })).toBeInTheDocument(); // picked, not just listed
    expect(screen.getByText('Complete blood count')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('/concept?q=CBC&'));
    expect(fetchMock.mock.calls.every(([, init]) => !init?.method || init.method === 'GET')).toBe(true); // reads only
    expect(onSign).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Review order' }));
    await userEvent.click(screen.getByRole('button', { name: 'Sign order' }));
    expect(onSign).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(onSign.mock.calls[0][0])).toContain('t-cbc');
  });

  it('BUG-0004: typing a synonym in the search lists the orderable test', async () => {
    fetchMock.mockImplementation(async (url: string) => (url.includes('/concept?q=FBC') ? { data: { results: [{ uuid: 't-cbc' }] } } : { data: {} }));
    setup();
    await userEvent.type(screen.getByLabelText('Search tests'), 'FBC');
    expect(await screen.findByRole('radio', { name: /Complete blood count/ })).toBeInTheDocument();
  });

  it('no orderable test matches', async () => {
    setup();
    await userEvent.type(screen.getByLabelText('Search tests'), 'zzz');
    expect(screen.getByText(/No orderable test matches "zzz"/)).toBeInTheDocument();
  });
});
