/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// TASK-0037 UI handoffs (Summary part): the chart screens consume the chart assistant's drafts (route state). The assistant only
// proposes: every screen opens its own sheet/form prefilled and the clinician's own tap is the only write.
// Synthetic data only.
import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { openmrsFetch, useConfig, usePatient, useSession } from '@openmrs/esm-framework';
import PatientSummary from './patient-summary.component';
import * as summaryResource from '../resources/patient-summary.resource';
import { PATIENT_UUID, fakePatient, testConfig, tracked } from '../test-utils/fixtures';

jest.mock('../resources/patient-summary.resource', () => ({
  ...jest.requireActual('../resources/patient-summary.resource'),
  useAllergies: jest.fn(),
  useCriticalResults: jest.fn(),
  usePatientFlags: jest.fn(),
  useActiveMedications: jest.fn(),
  useLatestVitals: jest.fn(),
  useConditions: jest.fn(),
  useActiveVisit: jest.fn(),
}));

const fetchMock = openmrsFetch as jest.Mock;
const writes = () => fetchMock.mock.calls.filter(([u, o]) => (o?.method ?? 'GET') !== 'GET' && !String(u).endsWith('/appointments/search'));

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({ data: { results: [] } });
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { display: 'admin' } });
  jest.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(true);
});

// ======================= 5. Summary: assistantDraft.sheet / episode =======================

describe('Summary opens the sheet the assistant asked for (start / end visit, add to queue, episode)', () => {
  const mocked = summaryResource as jest.Mocked<typeof summaryResource>;
  beforeEach(() => {
    (useConfig as jest.Mock).mockReturnValue(testConfig());
    (usePatient as jest.Mock).mockReturnValue({ patient: fakePatient, isLoading: false, error: null, patientUuid: PATIENT_UUID });
    mocked.useAllergies.mockReturnValue(tracked({ data: [] }));
    mocked.useCriticalResults.mockReturnValue(tracked({ data: [] }));
    mocked.usePatientFlags.mockReturnValue(tracked({ data: [] }));
    mocked.useActiveMedications.mockReturnValue(tracked({ data: { active: [], everRecorded: true } }));
    mocked.useLatestVitals.mockReturnValue(tracked({ data: { latest: {}, history: {} } }));
    mocked.useConditions.mockReturnValue(tracked({ data: { active: [], everRecorded: true } }));
    mocked.useActiveVisit.mockReturnValue(tracked({ data: { uuid: 'v', type: 'OPD visit', started: '2026-12-03T09:12:00Z' } }));
  });
  const renderWith = (draft: object) =>
    render(
      <MemoryRouter initialEntries={[{ pathname: `/patient/${PATIENT_UUID}/summary`, state: { assistantDraft: draft } }]}>
        <PatientSummary patientUuid={PATIENT_UUID} />
      </MemoryRouter>,
    );

  it('endVisit: the End visit confirm opens; nothing written', async () => {
    renderWith({ sheet: 'endVisit' });
    // TASK-0056 part 2: the sheet's code loads on first use (its frame first), so wait for the real sheet
    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: 'Finish visit' })).toBeInTheDocument(); // TASK-0041 #7
      expect(screen.queryByTestId('sheet-skeleton')).not.toBeInTheDocument();
    });
    expect(writes()).toHaveLength(0);
  });

  it('startVisit with no visit: the Start visit sheet opens; with a visit already: a note, no sheet', async () => {
    mocked.useActiveVisit.mockReturnValue(tracked({ data: null }));
    const { unmount } = renderWith({ sheet: 'startVisit' });
    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: 'Start a visit?' })).toBeInTheDocument();
      expect(screen.queryByTestId('sheet-skeleton')).not.toBeInTheDocument();
    });
    unmount();
    mocked.useActiveVisit.mockReturnValue(tracked({ data: { uuid: 'v', type: 'OPD visit', started: '2026-12-03T09:12:00Z' } }));
    renderWith({ sheet: 'startVisit' });
    expect(await screen.findByText('This patient already has an active visit. Nothing was started.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Start a visit?' })).not.toBeInTheDocument();
    expect(writes()).toHaveLength(0);
  });

  it('addToQueue: the Add to queue sheet opens once the queue entries are known; nothing written', async () => {
    renderWith({ sheet: 'addToQueue' });
    expect(await screen.findByRole('dialog', { name: /queue/i })).toBeInTheDocument();
    expect(writes()).toHaveLength(0);
  });

  it('episode with no episode program configured: says so, nothing opened or written', async () => {
    (useConfig as jest.Mock).mockReturnValue({ ...testConfig(), patientChart: { ...testConfig().patientChart, episodeProgramUuid: '' } });
    renderWith({ episode: { action: 'start', name: 'Antenatal care' } });
    expect(await screen.findByText('Episodes of care are not set up on this system.')).toBeInTheDocument();
    expect(writes()).toHaveLength(0);
  });

  it('episode start (program configured): the episode sheet opens on Start with the name', async () => {
    renderWith({ episode: { action: 'start', name: 'Antenatal care' } });
    expect(await screen.findByRole('dialog', { name: 'Episode of care' })).toBeInTheDocument();
    expect(screen.getByLabelText('Name (optional)')).toHaveValue('Antenatal care');
    expect(writes()).toHaveLength(0);
  });
});

