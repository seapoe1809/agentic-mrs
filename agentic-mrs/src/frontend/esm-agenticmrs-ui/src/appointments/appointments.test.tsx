/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import dayjs from 'dayjs';
import { renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { openmrsFetch, useSession } from '@openmrs/esm-framework';
import { AppointmentList, BookAppointmentSheet, PatientAppointmentsView } from './appointments.component';
import { buildAppointmentPayload, checkInAppointment, mapAppointment, useAppointmentsOn } from '../resources/appointments.resource';
import { PatientsView } from '../screens/patients.component';
import { failed, fixtureToday, ok } from '../design-gallery/fixtures';
import { fixtureAppointments } from '../design-gallery/wire-gallery';
import { renderInApp } from '../test-utils/render';

const fetchMock = openmrsFetch as jest.Mock;
const now = new Date('2026-12-03T10:00:00');
beforeEach(() => {
  fetchMock.mockReset();
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { display: 'admin' } });
});

describe('appointments resource (W-09)', () => {
  it('searches with full ISO date-times (date-only forDate is a 500), filters location on the phone, sorts by time', async () => {
    fetchMock.mockResolvedValue({
      data: [
        { uuid: 'b', startDateTime: dayjs(now).hour(11).valueOf(), status: 'Scheduled', location: { uuid: 'loc-a' }, patient: { uuid: 'p2', name: 'B' } },
        { uuid: 'a', startDateTime: dayjs(now).hour(9).valueOf(), status: 'CheckedIn', location: { uuid: 'loc-a' }, patient: { uuid: 'p1', name: 'A' } },
        { uuid: 'x', startDateTime: dayjs(now).hour(9).valueOf(), status: 'Scheduled', location: { uuid: 'loc-other' }, patient: { uuid: 'p3', name: 'X' } },
        { uuid: 'v', startDateTime: dayjs(now).hour(9).valueOf(), status: 'Scheduled', voided: true, patient: { uuid: 'p4', name: 'V' } },
      ],
    });
    const { result } = renderHook(() => useAppointmentsOn(now, 'loc-a'));
    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(result.current.data!.map((a) => a.uuid)).toEqual(['a', 'b']);
    const [url, opts] = fetchMock.mock.calls[0];
    expect(url).toBe('/ws/rest/v1/appointments/search');
    expect(opts.method).toBe('POST');
    expect(opts.body.startDate).toMatch(/^2026-12-03T00:00:00\.000[+-]\d{4}$/);
    expect(opts.body.endDate).toMatch(/^2026-12-03T23:59:59\.999[+-]\d{4}$/);
  });

  it('maps the module shape to a two-identifier row', () => {
    const a = mapAppointment({
      uuid: 'u',
      startDateTime: 1796302200000,
      status: 'Scheduled',
      service: { uuid: 's', name: 'OPD' },
      providers: [{ name: 'Dr A', response: 'ACCEPTED' }, { name: 'Dr B', response: 'CANCELLED' }],
      patient: { uuid: 'p', name: 'Asha Example', gender: 'F', age: 35, identifier: 'TEST-1', birthDate: 666489600000 },
    });
    expect(a.patient).toMatchObject({ uuid: 'p', name: 'Asha Example', gender: 'F', identifier: 'TEST-1' });
    expect(a.providers).toEqual(['Dr A']);
  });

  it('book payload = esm-appointments-app shape; check-in = status change', async () => {
    const p = buildAppointmentPayload({ patientUuid: 'p', serviceUuid: 's', start: new Date('2026-12-03T10:15:00Z'), durationMins: 30, locationUuid: 'loc' });
    expect(p).toMatchObject({ appointmentKind: 'Scheduled', status: 'Scheduled', patientUuid: 'p', serviceUuid: 's', locationUuid: 'loc' });
    expect(p.startDateTime).toBe('2026-12-03T10:15:00.000Z');
    expect(p.endDateTime).toBe('2026-12-03T10:45:00.000Z');
    fetchMock.mockResolvedValue({ data: {} });
    await checkInAppointment('ap1', new Date('2026-12-03T10:00:00Z'));
    expect(fetchMock).toHaveBeenCalledWith('/ws/rest/v1/appointments/ap1/status-change', expect.objectContaining({ method: 'POST', body: { toStatus: 'CheckedIn', onDate: '2026-12-03T10:00:00.000Z' } }));
  });
});

describe('appointments UI (W-09)', () => {
  const fx = fixtureAppointments(now);

  it('Patients segment: Visits today / Appointments; Check in only on booked rows today, one tap, no auto-write', async () => {
    const onCheckIn = jest.fn(() => Promise.resolve());
    const onList = jest.fn();
    renderInApp(
      <PatientsView query="" onQuery={jest.fn()} results={ok([])} recent={[]} today={ok(fixtureToday(now).visits)} list="appointments" onList={onList} appointments={ok(fixtureAppointments())} onCheckIn={onCheckIn} />,
      '/patients',
    );
    expect(screen.getByRole('radio', { name: 'Appointments' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getAllByRole('button', { name: /^Check in / })).toHaveLength(3);
    expect(screen.getAllByText('Checked in')).toHaveLength(2);
    expect(screen.getByText('Missed')).toBeInTheDocument();
    expect(onCheckIn).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Check in Jon Placeholder' }));
    expect(onCheckIn).toHaveBeenCalledWith(expect.objectContaining({ uuid: 'ap-3' }));
    await userEvent.click(screen.getByRole('radio', { name: 'Visits today' }));
    expect(onList).toHaveBeenCalledWith('visits');
  });

  it('check-in failure says what to do; 404 = module not set up; error has retry', async () => {
    const onCheckIn = jest.fn().mockRejectedValueOnce({ response: { status: 403 } });
    const { unmount } = renderInApp(<AppointmentList result={ok(fx)} onOpen={jest.fn()} onCheckIn={onCheckIn} now={now} empty="none" />);
    await userEvent.click(screen.getByRole('button', { name: 'Check in Jon Placeholder' }));
    expect(await screen.findByRole('alert')).toHaveTextContent("You don't have access to check patients in.");
    unmount();
    const r = renderInApp(<AppointmentList result={failed(404)} onOpen={jest.fn()} empty="none" />);
    expect(screen.getByText('Appointments are not set up on this server.')).toBeInTheDocument();
    r.unmount();
    renderInApp(<AppointmentList result={failed()} onOpen={jest.fn()} empty="none" />);
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('book sheet: service + day + time; Book disabled until valid; past time blocked; one tap books', async () => {
    const onBook = jest.fn(() => Promise.resolve());
    const services = ok([
      { uuid: 's1', name: 'Outpatient Department' },
      { uuid: 's2', name: 'Rehabilitation service', durationMins: 30 },
    ]);
    renderInApp(<BookAppointmentSheet open onClose={jest.fn()} patientName="Jon Placeholder" locationName="OPD Block A" services={services} defaultDurationMins={15} online onBook={onBook} now={now} />);
    const dialog = screen.getByRole('dialog', { name: 'Book appointment' });
    const book = within(dialog).getByRole('button', { name: 'Book' });
    expect(book).toBeDisabled();
    await userEvent.click(within(dialog).getByRole('radio', { name: 'Rehabilitation service' }));
    expect(dialog).toHaveTextContent('Thu 3 Dec 2026 10:15, 30 min, at OPD Block A.');
    const time = within(dialog).getByLabelText('Time');
    await userEvent.clear(time);
    await userEvent.type(time, '08:00');
    expect(within(dialog).getByText('That time has passed. Pick a later time.')).toBeInTheDocument();
    expect(book).toBeDisabled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Tomorrow' }));
    expect(book).toBeEnabled();
    await userEvent.click(book);
    expect(onBook).toHaveBeenCalledWith({ serviceUuid: 's2', start: new Date('2026-12-04T08:00:00'), durationMins: 30, providerUuid: undefined });
  });

  it('patient screen: upcoming list titled by service, docked Book appointment opens the booking sheet', async () => {
    renderInApp(
      <PatientAppointmentsView
        patientUuid="fx-0004"
        appointments={ok(fx.filter((a) => a.patient.uuid === 'fx-0004'))}
        services={ok([])}
        defaultDurationMins={15}
        locationName="OPD Block A"
        online
        onCheckIn={jest.fn()}
        onBook={jest.fn()}
        now={now}
      />,
      '/patient/fx-0004/appointments',
    );
    expect(screen.getByRole('button', { name: /Outpatient Department, 10:15, Booked/ })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Book appointment' }));
    expect(screen.getByRole('dialog', { name: 'Book appointment' })).toHaveTextContent('No appointment services are set up.');
  });
});
