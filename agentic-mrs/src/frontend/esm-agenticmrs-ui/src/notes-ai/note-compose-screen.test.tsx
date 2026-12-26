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
import { openmrsFetch, useConfig, usePatient, useSession } from '@openmrs/esm-framework';
import { NoteComposeScreen } from '../screens/notes.component';
import { renderInApp } from '../test-utils/render';
import { testConfig } from '../test-utils/fixtures';
import { ChartingClientContext, type ChartingClient } from './charting-client';

const revalidateSpy = jest.fn(async (_uuid: string) => undefined);
jest.mock('../resources/revalidate', () => ({ ...jest.requireActual('../resources/revalidate'), useRevalidatePatient: () => revalidateSpy }));

// Container: BUG-0001 (notes list refreshes after Save, through the provider-bound revalidation) and TASK-0023 (ticked
// diagnoses are written only after the note, on the Save tap). Synthetic data only.
const P1 = '00000000-0000-4000-8000-000000000001';
const fetchMock = openmrsFetch as jest.Mock;
const order: Array<string> = [];

beforeEach(() => {
  order.length = 0;
  revalidateSpy.mockClear();
  revalidateSpy.mockImplementation(async () => {
    order.push('revalidate');
  });
  (useConfig as jest.Mock).mockReturnValue(testConfig());
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { display: 'admin' }, sessionLocation: { uuid: 'loc1' }, currentProvider: { uuid: 'pr1' } });
  (usePatient as jest.Mock).mockReturnValue({ patient: { name: [{ given: ['Asha'], family: 'Example' }], gender: 'female', birthDate: '1968-02-14' }, isLoading: false });
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url: string, init?: { method?: string }) => {
    if (init?.method === 'POST') {
      order.push(`POST ${url}`);
      return { data: url.includes('Condition') ? { id: 'cond-1' } : { uuid: 'enc-1' } };
    }
    if (url.includes('/visit?patient=')) {
      return { data: { results: [{ uuid: 'v1', visitType: { display: 'OPD' }, startDatetime: '2026-12-04T08:00:00Z' }] } };
    }
    if (url.includes('/concept?name=')) {
      return { data: { results: [{ uuid: 'c-ace', display: 'ACE inhibitor-induced cough' }] } };
    }
    return { data: { results: [], entry: [] } };
  });
});

const client: ChartingClient = {
  transcribe: jest.fn(),
  chartAssist: jest.fn(async () => ({
    source: 'llm' as const,
    provider: 'medgemma',
    model: 'medgemma2:latest',
    sections: { assessment: 'Likely ACE inhibitor cough.' },
    suggestedDiagnoses: [{ name: 'ACE inhibitor-induced cough' }],
    dropped: 0,
  })),
};

function renderScreen() {
  renderInApp(
    <ChartingClientContext.Provider value={client}>
      <NoteComposeScreen patientUuid={P1} />
    </ChartingClientContext.Provider>,
    `/patient/${P1}/notes/new`,
  );
}

it('BUG-0001: Save note -> ONE encounter POST, then the patient lists are revalidated, then back to the list', async () => {
  renderScreen();
  await userEvent.type(await screen.findByLabelText('Assessment'), 'Hyperkalaemia');
  await waitFor(() => expect(screen.getByRole('button', { name: 'Save note' })).toBeEnabled());
  await userEvent.click(screen.getByRole('button', { name: 'Save note' }));
  await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(`/patient/${P1}/notes`));
  // TASK-0039 #9: the appointment search (a POST read for "This visit" follow-up) is not a write
  expect(order.filter((x) => !x.includes('/appointments/search'))).toEqual(['POST /ws/rest/v1/encounter', 'revalidate']);
  // BUG-0415: with which cached lists the note has made out of date (emptied, so the next list never shows them as current)
  expect(revalidateSpy).toHaveBeenCalledWith(P1, { outdated: expect.any(Function), stillValid: expect.any(Function) });
});

it('TASK-0023: AI draft + ticked diagnosis: nothing written before Save; then note first, condition second', async () => {
  renderScreen();
  await userEvent.type(await screen.findByLabelText('A few words'), 'cough on lisinopril');
  await userEvent.click(screen.getByRole('button', { name: 'Draft with AI' }));
  await userEvent.click(await screen.findByRole('checkbox', { name: /ACE inhibitor-induced cough · Saved as/ }));
  // the draft and the tick wrote nothing (the appointment search is a POST read; it used to be cached by the test above)
  const writes = () => order.filter((x) => !x.includes('/appointments/search'));
  expect(writes()).toEqual([]);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Save note' })).toBeEnabled());
  await userEvent.click(screen.getByRole('button', { name: 'Save note' }));
  await waitFor(() => expect(order).toContain('revalidate'));
  // TASK-0052: coded problems are REST POST /condition now (fhir2 ignored the client uuid)
  expect(writes()).toEqual(['POST /ws/rest/v1/encounter', 'POST /ws/rest/v1/condition', 'revalidate']);
  const condition = fetchMock.mock.calls.find(([u]) => String(u).endsWith('/condition'))![1].body;
  expect(condition).toMatchObject({ condition: { coded: 'c-ace' }, patient: P1, clinicalStatus: 'ACTIVE' });
});

it('BUG-0448: the link to the open episode never answers: the saved note does not wait for it', async () => {
  const cfg = testConfig();
  (useConfig as jest.Mock).mockReturnValue({ ...cfg, patientChart: { ...cfg.patientChart, episodeProgramUuid: 'prog-ep', episodeEncounterPath: '/agenticmrs/episodeencounter' } });
  const before = fetchMock.getMockImplementation()!;
  let linked = 0;
  fetchMock.mockImplementation((url: string, init?: { method?: string }) => {
    if (init?.method === 'POST' && url.includes('/episodeencounter')) {
      linked += 1;
      return new Promise(() => undefined);
    }
    if (url.includes('/programenrollment')) {
      return Promise.resolve({ data: { results: [{ uuid: 'ep-1', program: { uuid: 'prog-ep', display: 'Episode' }, dateEnrolled: '2026-12-01T00:00:00.000+0000', dateCompleted: null }] } });
    }
    return before(url, init);
  });
  renderScreen();
  await userEvent.type(await screen.findByLabelText('Assessment'), 'Hyperkalaemia');
  await waitFor(() => expect(screen.getByRole('button', { name: 'Save note' })).toBeEnabled());
  await userEvent.click(screen.getByRole('button', { name: 'Save note' }));
  await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(`/patient/${P1}/notes`));
  await waitFor(() => expect(screen.getByTestId('location')).not.toHaveTextContent('/new'));
  expect(linked).toBe(1);
});
