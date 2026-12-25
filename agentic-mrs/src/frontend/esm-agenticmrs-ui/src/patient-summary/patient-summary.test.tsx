/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { screen, waitFor, within } from '@testing-library/react';
import { findDockButton, renderInApp } from '../test-utils/render';
import userEvent from '@testing-library/user-event';
import { openmrsFetch, useConfig, usePatient } from '@openmrs/esm-framework';
import PatientSummary from './patient-summary.component';
import * as resource from '../resources/patient-summary.resource';
import { PATIENT_UUID, fakePatient, setOnline, testConfig, tracked } from '../test-utils/fixtures';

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

const mocked = resource as jest.Mocked<typeof resource>;
// The appointments module's search is a POST that only reads (care plan "Upcoming visits", TASK-0029).
const isWrite = (u: unknown, o?: { method?: string }) => o?.method === 'POST' && !String(u).endsWith('/appointments/search');
const mockUsePatient = usePatient as jest.Mock;
const mockUseConfig = useConfig as jest.Mock;

function loaded() {
  mocked.useAllergies.mockReturnValue(tracked({ data: [{ id: 'a', allergen: 'Penicillin', reactions: ['Rash'], severity: 'severe', highCriticality: false }] }));
  mocked.useCriticalResults.mockReturnValue(tracked({ data: [] }));
  mocked.usePatientFlags.mockReturnValue(tracked({ data: [] }));
  mocked.useActiveMedications.mockReturnValue(tracked({ data: { active: [{ id: 'm', name: 'Drug A', highAlert: false }], everRecorded: true } }));
  mocked.useLatestVitals.mockReturnValue(tracked({ data: { latest: {}, history: {} } }));
  mocked.useConditions.mockReturnValue(tracked({ data: { active: [], everRecorded: true } }));
  mocked.useActiveVisit.mockReturnValue(tracked({ data: { uuid: 'v', type: 'OPD visit', started: '2026-12-03T09:12:00Z' } }));
}

beforeEach(() => {
  jest.restoreAllMocks();
  mockUseConfig.mockReturnValue(testConfig());
  mockUsePatient.mockReturnValue({ patient: fakePatient, isLoading: false, error: null, patientUuid: PATIENT_UUID });
  loaded();
});

describe('PatientSummary', () => {
  it('shows banner identifiers, safety strip first, then meds/vitals/problems with 0 taps', () => {
    renderInApp(<PatientSummary patientUuid={PATIENT_UUID} />, '/patient/' + PATIENT_UUID + '/summary');
    // TASK-0036 #1: the bar says where you are; the name is the identity card's heading (not repeated in the bar)
    expect(screen.getByRole('heading', { level: 1, name: 'Patient summary' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Asha Example' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 1, name: 'Asha Example' })).not.toBeInTheDocument();
    expect(screen.getByText(/TEST-000123/)).toBeInTheDocument();
    expect(screen.getByText(/OPD visit · started/)).toBeInTheDocument();
    const regions = screen.getAllByRole('region').map((r) => r.getAttribute('aria-labelledby'));
    // TASK-0020: contact details come last (after the clinical sections)
    // TASK-0022: immunizations and the notes timeline after problems
    expect(regions).toEqual([
      'amrs-safety-heading',
      'amrs-meds-heading',
      'amrs-vitals-heading',
      'amrs-labs-heading', // TASK-0036 #4: latest labs under latest vitals
      'amrs-conditions-heading',
      'amrs-episodes-heading', // TASK-0036 #12
      'amrs-careplan-heading', // TASK-0029: care plan after the safety-relevant sections
      'amrs-careteam-heading', // TASK-0036 #9: care team is its own section
      'amrs-immunizations-heading',
      'amrs-notes-heading',
      'amrs-records-heading', // TASK-0023: scanned records and photos
      'amrs-family-heading', // TASK-0029
      'amrs-contact-heading',
    ]);
    expect(screen.getByText('Penicillin')).toBeInTheDocument();
    expect(screen.getByText('Drug A')).toBeInTheDocument();
  });

  it('BUG-0340: a dose recorder has Medicines due right above Active medicines; not on a deceased patient', () => {
    const { unmount } = renderInApp(<PatientSummary patientUuid={PATIENT_UUID} />, '/patient/' + PATIENT_UUID + '/summary');
    const row = screen.getByRole('button', { name: /^Medicines due/ });
    const meds = screen.getByRole('heading', { name: /Active medicines/ });
    expect(row.compareDocumentPosition(meds) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    unmount();
    mockUsePatient.mockReturnValue({ patient: { ...fakePatient, deceasedDateTime: '2026-12-01T10:00:00Z' }, isLoading: false, error: null, patientUuid: PATIENT_UUID });
    renderInApp(<PatientSummary patientUuid={PATIENT_UUID} />, '/patient/' + PATIENT_UUID + '/summary');
    expect(screen.queryByRole('button', { name: /^Medicines due/ })).not.toBeInTheDocument();
  });

  it('patient bar replaces the old action bar: Summary current, Results / Orders one tap (TASK-0013, TASK-0022)', async () => {
    renderInApp(<PatientSummary patientUuid={PATIENT_UUID} />, '/patient/' + PATIENT_UUID + '/summary');
    expect(screen.queryByTestId('bottom-action-bar')).not.toBeInTheDocument();
    const bar = screen.getByRole('navigation', { name: 'Patient navigation' });
    expect(within(bar).getByRole('link', { name: 'Summary' })).toHaveAttribute('aria-current', 'page');
    await userEvent.click(within(bar).getByRole('link', { name: 'Results' }));
    expect(screen.getByTestId('location')).toHaveTextContent(`/patient/${PATIENT_UUID}/results`);
  });

  it('Vitals in the patient bar opens the in-app vitals form (1 tap, J4.1)', async () => {
    renderInApp(<PatientSummary patientUuid={PATIENT_UUID} />, `/patient/${PATIENT_UUID}/summary`);
    await userEvent.click(within(screen.getByRole('navigation', { name: 'Patient navigation' })).getByRole('link', { name: 'Vitals' }));
    expect(screen.getByTestId('location')).toHaveTextContent(`/patient/${PATIENT_UUID}/vitals`);
  });

  it('W-08: Finish visit (was End visit) needs a confirm; nothing is written until "Finish visit" in the sheet', async () => {
    const fetchMock = openmrsFetch as jest.Mock;
    fetchMock.mockReset();
    fetchMock.mockResolvedValue({ data: { results: [] } });
    renderInApp(<PatientSummary patientUuid={PATIENT_UUID} />, `/patient/${PATIENT_UUID}/summary`);
    await userEvent.click(await findDockButton('Finish visit')); // TASK-0041 #7 header rename; BUG-0087 dock settles first
    const dialog = screen.getByRole('dialog', { name: 'Finish visit' }); // TASK-0041 #7 (was "End this visit?")
    expect(dialog).toHaveTextContent('OPD visit, started');
    expect(fetchMock.mock.calls.some(([u, o]) => isWrite(u, o))).toBe(false);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Keep visit open' }));
    expect(fetchMock.mock.calls.some(([u, o]) => isWrite(u, o))).toBe(false);
    await userEvent.click(await findDockButton('Finish visit'));
    await userEvent.click(within(screen.getByRole('dialog', { name: 'Finish visit' })).getByRole('button', { name: 'Finish visit' }));
    expect(fetchMock).toHaveBeenCalledWith('/ws/rest/v1/visit/v', expect.objectContaining({ method: 'POST', body: { stopDatetime: expect.any(String) } }));
  });

  it('W-08: no active visit -> "Start visit" opens the picker sheet', async () => {
    mocked.useActiveVisit.mockReturnValue(tracked({ data: null }));
    renderInApp(<PatientSummary patientUuid={PATIENT_UUID} />, `/patient/${PATIENT_UUID}/summary`);
    await userEvent.click(await findDockButton('Start visit'));
    expect(screen.getByRole('dialog', { name: 'Start a visit?' })).toBeInTheDocument();
  });

  it('loading: banner and sections show skeletons independently', () => {
    mockUsePatient.mockReturnValue({ patient: undefined, isLoading: true, error: null });
    mocked.useActiveMedications.mockReturnValue(tracked({ isLoading: true }));
    renderInApp(<PatientSummary patientUuid={PATIENT_UUID} />, '/patient/' + PATIENT_UUID + '/summary');
    expect(screen.getByText('Penicillin')).toBeInTheDocument();
    expect(screen.getByLabelText('Loading medicines')).toBeInTheDocument();
  });

  it('permission denied on the chart', () => {
    mockUsePatient.mockReturnValue({ patient: undefined, isLoading: false, error: { response: { status: 403 } } });
    renderInApp(<PatientSummary patientUuid={PATIENT_UUID} />, '/patient/' + PATIENT_UUID + '/summary');
    expect(screen.getByText(/You don't have access to this patient's chart/)).toBeInTheDocument();
  });

  it('offline with no saved patient', () => {
    setOnline(false);
    mockUsePatient.mockReturnValue({ patient: undefined, isLoading: false, error: new Error('network') });
    renderInApp(<PatientSummary patientUuid={PATIENT_UUID} />, '/patient/' + PATIENT_UUID + '/summary');
    expect(screen.getByText("This patient isn't saved on this phone. Connect to open the chart.")).toBeInTheDocument();
  });

  it('offline with cached data shows banner and saved-at stamps', () => {
    setOnline(false);
    const savedAt = new Date('2026-12-03T09:42:00');
    mocked.useActiveMedications.mockReturnValue(tracked({ data: { active: [], everRecorded: true }, savedAt }));
    renderInApp(<PatientSummary patientUuid={PATIENT_UUID} />, '/patient/' + PATIENT_UUID + '/summary');
    expect(screen.getByText('Offline · showing data saved at 09:42. It may be out of date.')).toBeInTheDocument();
    expect(screen.getAllByText('Saved at 09:42')).toHaveLength(8); // meds, vitals, labs (TASK-0036), conditions, immunizations, notes (TASK-0022), records (TASK-0023), contact (TASK-0020)
  });

  describe('TASK-0022 summary editing (integration)', () => {
    const fetchMock = openmrsFetch as jest.Mock;
    const route = (url: string, opts?: { method?: string }) => {
      if (opts?.method === 'POST') {
        return Promise.resolve({ data: { uuid: 'new-allergy' } });
      }
      if (url.includes('/concept/162552')) {
        return Promise.resolve({ data: { setMembers: [{ uuid: 'a1', display: 'Test-aspirin' }] } });
      }
      if (url.includes('/concept/')) {
        return Promise.resolve({ data: { setMembers: [] } });
      }
      return Promise.resolve({ data: { results: [], entry: [] } });
    };
    const posts = () => fetchMock.mock.calls.filter(([u, o]) => isWrite(u, o));
    const settled = () => waitFor(() => expect(document.activeElement?.getAttribute('role')).toBe('dialog'));

    it('opening every Add sheet writes nothing; one allergy Save = exactly one POST /patient/{uuid}/allergy', async () => {
      fetchMock.mockReset();
      fetchMock.mockImplementation(route);
      renderInApp(<PatientSummary patientUuid={PATIENT_UUID} />, `/patient/${PATIENT_UUID}/summary`);
      for (const [button, dialog] of [
        ['Add diagnoses', 'Add diagnoses'],
        ['Add immunization', 'Add immunization'],
        ['Add allergy', 'Add allergy'],
      ]) {
        await userEvent.click(await screen.findByRole('button', { name: button }));
        expect(screen.getByRole('dialog', { name: dialog })).toBeInTheDocument();
        if (dialog !== 'Add allergy') {
          await userEvent.click(within(screen.getByRole('dialog', { name: dialog })).getByRole('button', { name: 'Cancel' }));
        }
      }
      expect(posts()).toHaveLength(0);
      const dialog = screen.getByRole('dialog', { name: 'Add allergy' });
      await settled();
      await userEvent.type(within(dialog).getByLabelText('Search allergens'), 'asp');
      await userEvent.click(await within(dialog).findByRole('radio', { name: /Test-aspirin/ }));
      await userEvent.click(within(dialog).getByRole('radio', { name: 'Severe' }));
      expect(posts()).toHaveLength(0);
      await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(posts()).toHaveLength(1));
      expect(posts()[0][0]).toBe(`/ws/rest/v1/patient/${PATIENT_UUID}/allergy`);
      expect(posts()[0][1].body).toEqual({
        allergen: { allergenType: 'DRUG', codedAllergen: { uuid: 'a1' } },
        severity: { uuid: '1500AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' },
        reactions: [],
        uuid: expect.stringMatching(/^[0-9a-f-]{36}$/), // TASK-0052: client uuid, minted when the summary opened
      });
    });

    it('Add medicine opens the drug order form (Sign order there); deceased: no Add buttons', async () => {
      fetchMock.mockReset();
      fetchMock.mockImplementation(route);
      const { unmount } = renderInApp(<PatientSummary patientUuid={PATIENT_UUID} />, `/patient/${PATIENT_UUID}/summary`);
      await userEvent.click(screen.getByRole('button', { name: 'Add medicine' }));
      expect(screen.getByTestId('location')).toHaveTextContent(`/patient/${PATIENT_UUID}/orders/new?kind=drug`);
      unmount();
      mockUsePatient.mockReturnValue({ patient: { ...fakePatient, deceasedBoolean: true }, isLoading: false, error: null });
      renderInApp(<PatientSummary patientUuid={PATIENT_UUID} />, `/patient/${PATIENT_UUID}/summary`);
      expect(screen.queryByRole('button', { name: /^Add |^Stop / })).not.toBeInTheDocument();
    });
  });

  it('deceased patient: tag shown, actions hidden', () => {
    mockUsePatient.mockReturnValue({ patient: { ...fakePatient, deceasedBoolean: true }, isLoading: false, error: null });
    renderInApp(<PatientSummary patientUuid={PATIENT_UUID} />, '/patient/' + PATIENT_UUID + '/summary');
    expect(screen.getByText('Deceased')).toBeInTheDocument();
    expect(screen.queryByTestId('bottom-action-bar')).not.toBeInTheDocument();
  });

});
