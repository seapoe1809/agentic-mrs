/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * TASK-0056 part 2, real code-split modules: the first download of each fails (as a dropped chunk would), the second
 * works. Today's "Appointments today" and the summary's Start visit sheet show their frame, then the failure with
 * Try again, then the real thing. Load order only: no clinical rule.
 */
import React from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { openmrsFetch, useConfig, usePatient, useSession } from '@openmrs/esm-framework';
import { TodayAppointments } from './screens/today.component';
import PatientSummary from './patient-summary/patient-summary.component';
import * as summaryResource from './resources/patient-summary.resource';
import { PATIENT_UUID, fakePatient, testConfig, tracked } from './test-utils/fixtures';

const loads = { appointments: 0, visitSheets: 0 };
// a jest module factory that throws is not cached: the next require (Try again) runs it again
jest.mock('./appointments/appointments.component', () => {
  loads.appointments += 1;
  if (loads.appointments === 1) {
    throw new Error('ChunkLoadError: appointments');
  }
  return jest.requireActual('./appointments/appointments.component');
});
jest.mock('./components/visit-sheets.component', () => {
  loads.visitSheets += 1;
  if (loads.visitSheets === 1) {
    throw new Error('ChunkLoadError: visit sheets');
  }
  return jest.requireActual('./components/visit-sheets.component');
});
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
const mocked = summaryResource as jest.Mocked<typeof summaryResource>;

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({ data: { results: [] } });
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { display: 'admin' } });
  (useConfig as jest.Mock).mockReturnValue(testConfig());
  jest.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(true);
});

describe('Today: "Appointments today" is not in the first chunk', () => {
  it('its loading state at once, a failed download with Try again, then the section', async () => {
    const result = tracked({
      data: [
        {
          uuid: 'a1',
          status: 'Scheduled',
          start: '2026-12-16T10:00:00Z',
          patient: { uuid: 'p1', name: 'Ravi Kumar' },
          service: 'General',
          providers: [],
        },
      ],
    }) as React.ComponentProps<typeof TodayAppointments>['result'];
    render(
      <MemoryRouter>
        <TodayAppointments result={result} online onCheckIn={jest.fn()} />
      </MemoryRouter>,
    );
    // same head as the real section, skeleton rows below it
    expect(screen.getByRole('heading', { name: 'Appointments today' })).toBeInTheDocument();
    const retry = await screen.findByRole('button', { name: /try again/i });
    expect(screen.getByText("Appointments didn't load. Try again.")).toBeInTheDocument();
    await userEvent.click(retry);
    expect(await screen.findByText('Ravi Kumar')).toBeInTheDocument();
    expect(screen.getByText('0 of 1 checked in')).toBeInTheDocument();
    expect(loads.appointments).toBe(2);
  });
});

describe('Summary: Start visit before its code is here', () => {
  it('the frame at once, the failure with Try again in the same frame, then the real sheet; nothing written', async () => {
    (usePatient as jest.Mock).mockReturnValue({ patient: fakePatient, isLoading: false, error: null, patientUuid: PATIENT_UUID });
    // step 1 never answers in this test, so the idle prefetch (after step 3) has not run: the tap is the first download
    mocked.useAllergies.mockReturnValue(tracked({ isLoading: true }));
    mocked.useCriticalResults.mockReturnValue(tracked({ data: [] }));
    mocked.usePatientFlags.mockReturnValue(tracked({ data: [] }));
    mocked.useActiveMedications.mockReturnValue(tracked({ data: { active: [], everRecorded: true } }));
    mocked.useLatestVitals.mockReturnValue(tracked({ data: { latest: {}, history: {} } }));
    mocked.useConditions.mockReturnValue(tracked({ data: { active: [], everRecorded: true } }));
    mocked.useActiveVisit.mockReturnValue(tracked({ data: null }));
    render(
      // the assistant's hand-off opens the sheet as the dock's Start visit does (setStarting)
      <MemoryRouter initialEntries={[{ pathname: `/patient/${PATIENT_UUID}/summary`, state: { assistantDraft: { sheet: 'startVisit' } } }]}>
        <PatientSummary patientUuid={PATIENT_UUID} />
      </MemoryRouter>,
    );
    const frame = await screen.findByRole('dialog', { name: 'Start a visit?' });
    const failed = await within(frame).findByTestId('sheet-failed');
    expect(failed).toHaveTextContent("This didn't open. Check your connection and try again.");
    expect(within(frame).getByRole('button', { name: 'Start visit' })).toBeDisabled();
    await userEvent.click(within(failed).getByRole('button', { name: /try again/i }));
    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: 'Start a visit?' })).toBeInTheDocument();
      expect(screen.queryByTestId('sheet-failed')).not.toBeInTheDocument();
      expect(screen.queryByTestId('sheet-skeleton')).not.toBeInTheDocument();
    });
    expect(loads.visitSheets).toBe(2);
    const writes = fetchMock.mock.calls.filter(([u, o]) => (o?.method ?? 'GET') !== 'GET' && !String(u).endsWith('/appointments/search'));
    expect(writes).toHaveLength(0);
  });
});
