/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// BUG-0095: a cashier (billing role from config billing.dockCheckoutRoles) gets "Checkout" as the primary of the summary
// dock while a visit is open (J5.1 = 1 thumb-zone tap). BUG-0096: the patient Appointments screen docks "Check in" for
// today's booked appointment in the thumb zone, next to "Book appointment", after the read answers. Synthetic data only.
import React from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { openmrsFetch, useConfig, usePatient, useSession } from '@openmrs/esm-framework';
import PatientSummary from './patient-summary/patient-summary.component';
import { billsDuringVisit } from './patient-summary/checkout-dock';
import * as resource from './resources/patient-summary.resource';
import { resetEarlyForTests } from './resources/early-fetch';
import * as sheets from './patient-summary/summary-sheets';
import { PatientAppointmentsView } from './appointments/appointments.component';
import { fixtureAppointments } from './design-gallery/wire-gallery';
import { failed, ok } from './design-gallery/fixtures';
import { renderInApp } from './test-utils/render';
import { PATIENT_UUID, fakePatient, testConfig, tracked } from './test-utils/fixtures';
import type { TrackedResult } from './resources/use-tracked-swr';
import type { AppointmentRow } from './resources/appointments.resource';

jest.mock('./resources/patient-summary.resource', () => ({
  ...jest.requireActual('./resources/patient-summary.resource'),
  useAllergies: jest.fn(),
  useCriticalResults: jest.fn(),
  usePatientFlags: jest.fn(),
  useActiveMedications: jest.fn(),
  useLatestVitals: jest.fn(),
  useConditions: jest.fn(),
  useActiveVisit: jest.fn(),
}));

const fetchMock = openmrsFetch as jest.Mock;
const mocked = resource as jest.Mocked<typeof resource>;
const VISIT = { uuid: 'v', type: 'Facility Visit', started: '2026-12-16T06:00:00Z' };
const CLERK = { authenticated: true, user: { display: 'cashier', roles: [{ display: 'Organizational: Registration Clerk' }] } };
const NURSE = { authenticated: true, user: { display: 'nurse', roles: [{ display: 'Organizational: Nurse' }] } };

function summary() {
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <MemoryRouter initialEntries={[`/patient/${PATIENT_UUID}/summary`]}>
        <Routes>
          <Route path="/patient/:uuid/summary" element={<PatientSummary patientUuid={PATIENT_UUID} />} />
          <Route path="/patient/:uuid/checkout" element={<p>Checkout screen</p>} />
        </Routes>
      </MemoryRouter>
    </SWRConfig>,
  );
}
const dockLabels = async () => {
  const dock = await screen.findByRole('group', { name: 'Visit actions' });
  return within(dock).getAllByRole('button').map((b) => b.textContent ?? '');
};

describe('BUG-0095: Checkout in the summary dock during an open visit, for billing roles', () => {
  beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockResolvedValue({ data: { results: [] } });
    resetEarlyForTests();
    sheets.resetSheetPreloadForTests();
    (useConfig as jest.Mock).mockReturnValue(testConfig());
    (usePatient as jest.Mock).mockReturnValue({ patient: fakePatient, isLoading: false, error: null, patientUuid: PATIENT_UUID });
    mocked.useAllergies.mockReturnValue(tracked({ data: [{ id: 'a1', allergen: 'Penicillin', reactions: [], severity: 'severe', highCriticality: false }] as never }));
    mocked.useCriticalResults.mockReturnValue(tracked({ data: [] }));
    mocked.usePatientFlags.mockReturnValue(tracked({ data: [] }));
    mocked.useActiveMedications.mockReturnValue(tracked({ data: { active: [], everRecorded: true } as never }));
    mocked.useLatestVitals.mockReturnValue(tracked({ data: { latest: {}, history: {} } as never }));
    mocked.useConditions.mockReturnValue(tracked({ data: { active: [], everRecorded: true } as never }));
    mocked.useActiveVisit.mockReturnValue(tracked({ data: VISIT }));
  });

  it('roles come from config (existing O3 role names, case-insensitive); no config = nobody', () => {
    expect(testConfig().billing.dockCheckoutRoles).toEqual(['Organizational: Registration Clerk']);
    expect(billsDuringVisit(['Organizational: Registration Clerk'], ['organizational: registration clerk'])).toBe(true);
    expect(billsDuringVisit(['Organizational: Nurse'], ['Organizational: Registration Clerk'])).toBe(false);
    expect(billsDuringVisit(['Organizational: Registration Clerk'], undefined)).toBe(false);
  });

  it('cashier, visit open: Checkout is the dock primary (last, right); 1 tap opens the bill and writes nothing', async () => {
    (useSession as jest.Mock).mockReturnValue(CLERK);
    summary();
    const labels = await dockLabels();
    expect(labels[labels.length - 1]).toBe('Checkout');
    expect(labels.length).toBeLessThanOrEqual(3);
    const checkout = within(screen.getByRole('group', { name: 'Visit actions' })).getByRole('button', { name: 'Checkout' });
    expect(checkout.className).toMatch(/primary/);
    await waitFor(() => expect(screen.getByRole('group', { name: 'Visit actions' })).not.toHaveAttribute('data-settling'));
    await userEvent.click(checkout);
    expect(await screen.findByText('Checkout screen')).toBeInTheDocument();
    expect(fetchMock.mock.calls.filter(([, o]) => o?.method && o.method !== 'GET')).toHaveLength(0);
  });

  it('clinical role, visit open: unchanged (no Checkout in the dock)', async () => {
    (useSession as jest.Mock).mockReturnValue(NURSE);
    summary();
    const labels = await dockLabels();
    expect(labels).toContain('Finish visit');
    expect(labels).not.toContain('Checkout');
  });

  it('cashier with the role list emptied in config: no Checkout during the visit', async () => {
    (useSession as jest.Mock).mockReturnValue(CLERK);
    const cfg = testConfig();
    (useConfig as jest.Mock).mockReturnValue({ ...cfg, billing: { ...cfg.billing, dockCheckoutRoles: [] } });
    summary();
    expect(await dockLabels()).not.toContain('Checkout');
  });

  it('cashier, button checkout.takePayment hidden for the persona: no Checkout', async () => {
    (useSession as jest.Mock).mockReturnValue(CLERK);
    (useConfig as jest.Mock).mockReturnValue(
      testConfig({ buttons: { personas: [{ id: 'cashier', roles: ['Organizational: Registration Clerk'], show: { 'checkout.takePayment': 0 } }] } } as never),
    );
    summary();
    expect(await dockLabels()).not.toContain('Checkout');
  });
});

describe('BUG-0096: patient Appointments docks "Check in" in the thumb zone', () => {
  const now = new Date('2026-12-03T10:00:00');
  const mine = fixtureAppointments(now).filter((a) => a.uuid === 'ap-3');
  const view = (appointments: TrackedResult<Array<AppointmentRow>>, onCheckIn = jest.fn(() => Promise.resolve()), online = true) =>
    renderInApp(
      <PatientAppointmentsView
        patientUuid="fx-0004"
        appointments={appointments}
        services={ok([])}
        defaultDurationMins={15}
        locationName="OPD Block A"
        online={online}
        onCheckIn={onCheckIn}
        onBook={jest.fn()}
        now={now}
      />,
      '/patient/fx-0004/appointments',
    );
  beforeEach(() => {
    (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { display: 'admin' } });
  });

  it('booked today: dock = [Book appointment] · Check in (primary, last); the card has no second Check in; one tap, one write', async () => {
    expect(mine).toHaveLength(1);
    const onCheckIn = jest.fn(() => Promise.resolve());
    view(ok(mine), onCheckIn);
    const dock = screen.getByRole('group', { name: 'Appointment actions' });
    const buttons = within(dock).getAllByRole('button');
    expect(buttons.map((b) => b.textContent)).toEqual(['Book appointment', 'Check in']);
    expect(buttons[1].className).toMatch(/primary/);
    expect(buttons[1]).toHaveAccessibleName('Check in, Outpatient Department at 10:15');
    // only one Check in on the screen: the docked one
    expect(screen.getAllByRole('button', { name: /^Check in/ })).toHaveLength(1);
    expect(onCheckIn).not.toHaveBeenCalled();
    await waitFor(() => expect(dock).not.toHaveAttribute('data-settling'));
    await userEvent.click(buttons[1]);
    expect(onCheckIn).toHaveBeenCalledTimes(1);
    expect(onCheckIn).toHaveBeenCalledWith(expect.objectContaining({ uuid: mine[0].uuid }));
  });

  it('loading: a skeleton row of the same height, never Book first then Check in in its place', () => {
    view({ data: undefined, error: undefined, isLoading: true, retry: jest.fn() } as never);
    expect(screen.getByRole('status', { name: 'Loading appointment actions…' })).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Appointment actions' })).not.toBeInTheDocument();
  });

  it('nothing to check in (or read failed): Book appointment alone is the primary', () => {
    const r = view(ok([]));
    let dock = screen.getByRole('group', { name: 'Appointment actions' });
    expect(within(dock).getAllByRole('button').map((b) => b.textContent)).toEqual(['Book appointment']);
    expect(within(dock).getByRole('button').className).toMatch(/primary/);
    r.unmount();
    view(failed());
    dock = screen.getByRole('group', { name: 'Appointment actions' });
    expect(within(dock).getAllByRole('button').map((b) => b.textContent)).toEqual(['Book appointment']);
  });

  it('check-in fails: says what happened and what to do; offline: disabled', async () => {
    const onCheckIn = jest.fn().mockRejectedValueOnce({ response: { status: 500 } });
    const r = view(ok(mine), onCheckIn);
    const dock = screen.getByRole('group', { name: 'Appointment actions' });
    await waitFor(() => expect(dock).not.toHaveAttribute('data-settling'));
    await userEvent.click(within(dock).getByRole('button', { name: /^Check in/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent("Check-in didn't save. Check your connection and try again.");
    r.unmount();
    view(ok(mine), jest.fn(), false);
    expect(screen.getByRole('button', { name: /^Check in/ })).toBeDisabled();
  });
});
