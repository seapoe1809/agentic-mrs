/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { screen } from '@testing-library/react';
import { renderInApp } from '../test-utils/render';
import userEvent from '@testing-library/user-event';
import { navigate, openmrsFetch, useConfig, usePatient } from '@openmrs/esm-framework';
import Checkout from './checkout.component';
import * as resource from '../resources/checkout.resource';
import { PATIENT_UUID, fakePatient, setOnline, testConfig, testKeyValues, tracked } from '../test-utils/fixtures';

jest.mock('../resources/checkout.resource', () => {
  const actual = jest.requireActual('../resources/checkout.resource');
  return { ...actual, usePatientBill: jest.fn(), useBillableServices: jest.fn(), usePaymentModes: jest.fn() };
});

const mocked = resource as jest.Mocked<typeof resource>;
const mockUseConfig = useConfig as jest.Mock;

const services = [
  { uuid: 's1', name: 'Test base service', shortName: 'TST-BASE' },
  { uuid: 's2', name: 'Test modifier', shortName: 'TST-MOD' },
];
const openBill = {
  uuid: 'b1',
  status: 'PENDING',
  lineItems: [
    { uuid: 'l1', billableService: 's1:Test base service', quantity: 1, price: 20 },
    { uuid: 'l2', billableService: 's2:Test modifier', quantity: 1, price: 10 },
  ],
  payments: [],
};

beforeEach(() => {
  jest.restoreAllMocks();
  mockUseConfig.mockReturnValue(testConfig({ billing: { keyValues: testKeyValues, modifierCodes: ['TST-MOD'] } as never }));
  (usePatient as jest.Mock).mockReturnValue({ patient: fakePatient, isLoading: false, error: null });
  mocked.usePatientBill.mockReturnValue(tracked({ data: openBill }));
  mocked.useBillableServices.mockReturnValue(tracked({ data: services }));
  mocked.usePaymentModes.mockReturnValue(tracked({ data: [{ uuid: 'p1', name: 'Cash' }, { uuid: 'p2', name: 'UPI' }] }));
});

describe('Checkout (read-only)', () => {
  it('shows units x rate maths, modifier tag, totals and payment modes from config/server', () => {
    renderInApp(<Checkout patientUuid={PATIENT_UUID} />, '/patient/' + PATIENT_UUID + '/checkout');
    expect(screen.getByText('2 units × $10.00 = $20.00')).toBeInTheDocument();
    expect(screen.getByText('1 unit × $10.00 = $10.00')).toBeInTheDocument();
    expect(screen.getByText('Modifier')).toBeInTheDocument();
    expect(screen.getByText('Total units').nextSibling).toHaveTextContent('3');
    expect(screen.getByText('$10.00 per unit (from 1 Dec 2026)')).toBeInTheDocument();
    expect(screen.getByTestId('balance-hero')).toHaveTextContent('Balance due');
    expect(screen.getByTestId('balance-hero')).toHaveTextContent('$30.00');
    expect(screen.getByText('Cash')).toBeInTheDocument();
    expect(screen.getByText('UPI')).toBeInTheDocument();
  });

  it('a name that starts with its code shows the code once; the badge is the first word of the code', () => {
    mocked.useBillableServices.mockReturnValue(tracked({ data: [{ uuid: 's1', name: 'TST-BASE Test base service', shortName: 'TST-BASE' }, { uuid: 's2', name: 'Test modifier', shortName: 'TST-MOD' }] }));
    renderInApp(<Checkout patientUuid={PATIENT_UUID} />, '/patient/' + PATIENT_UUID + '/checkout');
    expect(screen.getByText('TST-BASE Test base service')).toBeInTheDocument();
    expect(screen.queryByText(/TST-BASE · /)).toBeNull();
    expect(screen.getByText('TST')).toBeInTheDocument();
    expect(screen.queryByText('OP-')).toBeNull();
    expect(screen.getByText(/TST-MOD · Test modifier/)).toBeInTheDocument(); // a name without its code keeps it
  });

  it('hands off to the existing billing flow and never submits a payment itself', async () => {
    renderInApp(<Checkout patientUuid={PATIENT_UUID} />, '/patient/' + PATIENT_UUID + '/checkout');
    await userEvent.click(screen.getByRole('button', { name: 'Take payment in Billing' }));
    expect(navigate).toHaveBeenCalledWith({ to: `\${openmrsSpaBase}/patient/${PATIENT_UUID}/chart/billing-history` }); // BUG-0033: O3 "${openmrsSpaBase}/…"
  });

  it('blocks with "Prices aren\'t set up" and shows no amounts when config is missing', () => {
    mockUseConfig.mockReturnValue(testConfig());
    renderInApp(<Checkout patientUuid={PATIENT_UUID} />, '/patient/' + PATIENT_UUID + '/checkout');
    expect(screen.getByText(/Prices aren't set up/)).toBeInTheDocument();
    expect(screen.queryByText(/\$/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Take payment in Billing' })).toBeDisabled();
  });

  it('loading: skeletons and no partial total', () => {
    mocked.usePatientBill.mockReturnValue(tracked({ isLoading: true }));
    renderInApp(<Checkout patientUuid={PATIENT_UUID} />, '/patient/' + PATIENT_UUID + '/checkout');
    expect(screen.getByLabelText('Loading bill')).toBeInTheDocument();
    expect(screen.queryByText('Balance due')).not.toBeInTheDocument();
    expect(screen.queryByText(/\$/)).not.toBeInTheDocument();
  });

  it('error with retry', async () => {
    const bill = tracked<resource.RestBill | null>({ error: new Error('x') });
    mocked.usePatientBill.mockReturnValue(bill);
    renderInApp(<Checkout patientUuid={PATIENT_UUID} />, '/patient/' + PATIENT_UUID + '/checkout');
    expect(screen.getByText("The bill didn't load. Try again.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(bill.retry).toHaveBeenCalled();
  });

  it('empty: nothing to bill yet', () => {
    mocked.usePatientBill.mockReturnValue(tracked({ data: null }));
    renderInApp(<Checkout patientUuid={PATIENT_UUID} />, '/patient/' + PATIENT_UUID + '/checkout');
    expect(screen.getByText('Nothing to bill yet. Items appear when the visit has a work-unit code.')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Totals' })).not.toBeInTheDocument();
  });

  it('price mismatch blocks the hand-off with the reason shown', () => {
    mocked.usePatientBill.mockReturnValue(
      tracked({ data: { ...openBill, lineItems: [{ uuid: 'l1', billableService: 's1:x', quantity: 1, price: 999 }] } }),
    );
    renderInApp(<Checkout patientUuid={PATIENT_UUID} />, '/patient/' + PATIENT_UUID + '/checkout');
    expect(screen.getByText(/The price for TST-BASE doesn't match the current rate/)).toBeInTheDocument();
    expect(screen.getByText('Fix the price mismatch before you take payment.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Take payment in Billing' })).toBeDisabled();
  });

  it('fully paid: no pay action', async () => {
    mocked.usePatientBill.mockReturnValue(tracked({ data: { ...openBill, status: 'PAID' } }));
    renderInApp(<Checkout patientUuid={PATIENT_UUID} />, '/patient/' + PATIENT_UUID + '/checkout');
    expect(screen.getByText('This bill is fully paid.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Take payment in Billing' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.getByTestId('location')).toHaveTextContent(`/patient/${PATIENT_UUID}/summary`);
  });

  it('never calls a write endpoint (read-only screen)', () => {
    renderInApp(<Checkout patientUuid={PATIENT_UUID} />, '/patient/' + PATIENT_UUID + '/checkout');
    const fetchMock = openmrsFetch as jest.Mock;
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method && init.method !== 'GET')).toHaveLength(0);
  });

  it('offline: bill viewable, payment disabled with the reason next to it', () => {
    setOnline(false);
    renderInApp(<Checkout patientUuid={PATIENT_UUID} />, '/patient/' + PATIENT_UUID + '/checkout');
    expect(screen.getByText('Offline. You can view the bill. Payments need a connection.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Take payment in Billing' })).toBeDisabled();
  });

  it('payment modes error is local to its section', () => {
    mocked.usePaymentModes.mockReturnValue(tracked({ error: new Error('x') }));
    renderInApp(<Checkout patientUuid={PATIENT_UUID} />, '/patient/' + PATIENT_UUID + '/checkout');
    expect(screen.getByText("Payment modes didn't load. Try again.")).toBeInTheDocument();
    expect(screen.getByTestId('balance-hero')).toHaveTextContent('Balance due');
  });
});
