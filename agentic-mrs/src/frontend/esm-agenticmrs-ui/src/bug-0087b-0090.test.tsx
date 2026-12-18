/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// BUG-0087 (reopened, verify7): layout shift when the safety strip's placeholder is replaced (0-3 allergy rows, a
// flags row that comes and goes) moved every section under it. Now nothing under the strip is in the layout until the
// strip and the first screen are final; it then appears in one frame (appearing is not a layout shift). The identity
// card keeps room for 2 name lines. BUG-0090: the dock went back to its skeleton when a read had no data for a moment
// during a revalidation. Pixels and CLS are for ui-tester (tests/e2e/specs/ui-tester-verify7.spec.ts); here: the hold,
// its release, the latch, and the dock. Synthetic data only.
import React from 'react';
import { act, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { openmrsFetch, useConfig, usePatient, useSession } from '@openmrs/esm-framework';
import PatientSummary from './patient-summary/patient-summary.component';
import PatientHeader from './screens/patient-header.component';
import { HOLD_BELOW_MAX_MS, useLastAnswered } from './patient-summary/summary-load-phase';
import * as resource from './resources/patient-summary.resource';
import { PATIENT_UUID, fakePatient, testConfig, tracked } from './test-utils/fixtures';
import { findDockButton } from './test-utils/render';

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
const ALLERGIES = [
  { id: 'a1', allergen: 'Penicillin', reactions: ['Rash'], severity: 'severe', highCriticality: false },
  { id: 'a2', allergen: 'Peanut', reactions: [], severity: 'moderate', highCriticality: false },
  { id: 'a3', allergen: 'Latex', reactions: [], severity: 'mild', highCriticality: false },
];

const summary = (route = `/patient/${PATIENT_UUID}/summary`) => (
  <MemoryRouter initialEntries={[route]}>
    <PatientSummary patientUuid={PATIENT_UUID} />
  </MemoryRouter>
);
const below = () => screen.getByTestId('summary-below');

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({ data: { results: [] } });
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { display: 'admin' } });
  (useConfig as jest.Mock).mockReturnValue(testConfig());
  (usePatient as jest.Mock).mockReturnValue({ patient: fakePatient, isLoading: false, error: null, patientUuid: PATIENT_UUID });
  mocked.useAllergies.mockReturnValue(tracked({ data: ALLERGIES as never }));
  mocked.useCriticalResults.mockReturnValue(tracked({ data: [] }));
  mocked.usePatientFlags.mockReturnValue(tracked({ data: [] }));
  mocked.useActiveMedications.mockReturnValue(tracked({ data: { active: [{ id: 'm', name: 'Drug A', highAlert: false }], everRecorded: true } as never }));
  mocked.useLatestVitals.mockReturnValue(tracked({ data: { latest: {}, history: {} } as never }));
  mocked.useConditions.mockReturnValue(tracked({ data: { active: [{ id: 'c', name: 'Hypertension' }], everRecorded: true } as never }));
  mocked.useActiveVisit.mockReturnValue(tracked({ data: null }));
});

afterEach(() => jest.useRealTimers());

// Round 3 (BUG-0087c): the hold is per slot, top to bottom; the round-3 cases (medicines vs vitals / guardian, flags row,
// dock fallback, deep-link scroll order) are in bug-0087c-0091-0092.test.tsx.
describe('BUG-0087: nothing under the safety strip is in the layout until the strip is final', () => {
  it('flags still loading: the strip is decided (allergies, status, critical results), so medicines show; the flags row stays', async () => {
    mocked.usePatientFlags.mockReturnValue(tracked({ isLoading: true }));
    const view = render(summary());
    const strip = screen.getByRole('region', { name: 'Safety alerts' });
    expect(within(strip).getByText('Penicillin')).toBeInTheDocument();
    expect(within(strip).getByTestId('flags-loading')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('summary-slot-meds')).not.toHaveAttribute('data-held'));
    // flags answer (none): their row stays, as "No patient flags", so the medicines under the strip do not move up
    mocked.usePatientFlags.mockReturnValue(tracked({ data: [] }));
    view.rerender(summary());
    expect(within(strip).getByTestId('flags-none')).toHaveTextContent('No patient flags');
    await waitFor(() => expect(below()).not.toHaveAttribute('data-held'));
    expect(screen.queryByTestId('summary-below-loading')).not.toBeInTheDocument();
  });

  it('medicines wait for the critical-result acknowledgements when a critical result is on the strip (they change its rows)', async () => {
    mocked.useActiveMedications.mockReturnValue(tracked({ isLoading: true }));
    mocked.useCriticalResults.mockReturnValue(
      tracked({ data: [{ id: 'o1', conceptUuid: 'k', name: 'Potassium', value: '6.9', unit: 'mmol/L', interpretationCode: 'HH', effective: '2026-12-16T02:00:00Z' }] as never }),
    );
    let answerAcks!: (v: unknown) => void;
    fetchMock.mockImplementation((url: string) =>
      url.includes('/criticalresult?') ? new Promise((r) => (answerAcks = r)) : Promise.resolve({ data: { results: [] } }),
    );
    const view = render(summary());
    expect(screen.getByTestId('summary-slot-meds')).toHaveAttribute('data-held', 'true');
    mocked.useActiveMedications.mockReturnValue(tracked({ data: { active: [], everRecorded: true } as never }));
    view.rerender(summary());
    expect(screen.getByTestId('summary-slot-meds')).toHaveAttribute('data-held', 'true');
    await act(async () => answerAcks({ data: { results: [] } }));
    expect(screen.getByTestId('summary-slot-meds')).not.toHaveAttribute('data-held');
  });

  it('once shown it stays shown for this patient, even when a read reloads', async () => {
    const view = render(summary());
    await waitFor(() => expect(below()).not.toHaveAttribute('data-held'));
    mocked.useConditions.mockReturnValue(tracked({ isLoading: true }));
    mocked.usePatientFlags.mockReturnValue(tracked({ isLoading: true }));
    mocked.useActiveMedications.mockReturnValue(tracked({ isLoading: true }));
    view.rerender(summary());
    expect(below()).not.toHaveAttribute('data-held');
    expect(screen.queryByTestId('summary-below-loading')).not.toBeInTheDocument();
  });

  it('a read that hangs does not hide medicines and vitals for ever: shown after HOLD_BELOW_MAX_MS', () => {
    jest.useFakeTimers();
    fetchMock.mockReturnValue(new Promise(() => undefined));
    mocked.useAllergies.mockReturnValue(tracked({ isLoading: true }));
    render(summary());
    expect(below()).toHaveAttribute('data-held', 'true');
    expect(screen.getByTestId('summary-slot-meds')).toHaveAttribute('data-held', 'true');
    act(() => {
      jest.advanceTimersByTime(HOLD_BELOW_MAX_MS + 10);
    });
    expect(below()).not.toHaveAttribute('data-held');
  });

  it('a deep link to a section is never shown in parts: everything appears at once when all of it is ready', async () => {
    mocked.usePatientFlags.mockReturnValue(tracked({ isLoading: true }));
    mocked.useConditions.mockReturnValue(tracked({ isLoading: true }));
    const view = render(summary(`/patient/${PATIENT_UUID}/summary#immunizations`));
    // medicines are ready, but a deep link waits for the slots under them too (then scrolls, BUG-0092)
    await act(async () => undefined);
    expect(screen.getByTestId('summary-slot-meds')).toHaveAttribute('data-held', 'true');
    mocked.useConditions.mockReturnValue(tracked({ data: { active: [], everRecorded: false } as never }));
    // BUG-0142: a deep link loads steps 2-3 once step 1 (flags included) has answered, as a normal open does
    mocked.usePatientFlags.mockReturnValue(tracked({ data: [] }));
    view.rerender(summary(`/patient/${PATIENT_UUID}/summary#immunizations`));
    await waitFor(() => expect(below()).not.toHaveAttribute('data-held'));
  });
});

describe('BUG-0087: identity card keeps room for 2 name lines', () => {
  it('skeleton and loaded card use the same 2-line text column; the name is never clamped (BUG-0098), full text kept', () => {
    const view = render(<PatientHeader patientUuid={PATIENT_UUID} isLoading variant="full" onAvatar={() => undefined} />);
    const skeleton = screen.getByLabelText('Loading patient');
    expect(skeleton.querySelector('.fullText')).not.toBeNull();
    const long = { ...fakePatient, name: [{ given: ['Venkata', 'Lakshmi', 'Narasimha'], family: 'Subramanyam-Chakravarthy' }] };
    view.rerender(<PatientHeader patientUuid={PATIENT_UUID} patient={long as never} variant="full" onAvatar={() => undefined} />);
    const name = screen.getByRole('heading', { level: 2 });
    expect(name).toHaveClass('fullName');
    expect(name.parentElement).toHaveClass('fullText');
    expect(name.textContent).toMatch(/Venkata Lakshmi Narasimha Subramanyam-Chakravarthy/);
  });
});

describe('BUG-0090: the dock never goes back to its skeleton once its buttons showed', () => {
  it('reads with no data for a moment (revalidation, vitals fallback read, patient reload): same buttons, no skeleton', async () => {
    const view = render(summary());
    await findDockButton('Start visit');
    const labels = () => within(screen.getByRole('group', { name: 'Visit actions' })).getAllByRole('button').map((b) => b.textContent);
    const before = labels();
    // every dock dependency loses its data at once (the warm slow-3G case had one of them)
    mocked.useLatestVitals.mockReturnValue(tracked({ isLoading: true }));
    mocked.useActiveVisit.mockReturnValue(tracked({ isLoading: true }));
    mocked.useConditions.mockReturnValue(tracked({ isLoading: true }));
    mocked.useActiveMedications.mockReturnValue(tracked({ isLoading: true }));
    mocked.useAllergies.mockReturnValue(tracked({ isLoading: true }));
    (usePatient as jest.Mock).mockReturnValue({ patient: undefined, isLoading: true, error: null, patientUuid: PATIENT_UUID });
    view.rerender(summary());
    expect(screen.queryByRole('status', { name: 'Loading visit actions…' })).not.toBeInTheDocument();
    expect(labels()).toEqual(before);
    // and the strip / sections keep their data (no placeholder flash)
    expect(within(screen.getByRole('region', { name: 'Safety alerts' })).getByText('Penicillin')).toBeInTheDocument();
    expect(screen.queryByLabelText('Loading patient')).not.toBeInTheDocument();
  });

  it('useLastAnswered: keeps data for the same patient only, never an error, never across patients', () => {
    const first = { data: ['x'], error: undefined, isLoading: false };
    const { result, rerender } = renderHook(({ r, p }: { r: { data?: Array<string>; error?: Error; isLoading?: boolean }; p: string }) => useLastAnswered(r, p), {
      initialProps: { r: first, p: 'p1' },
    });
    expect(result.current.data).toEqual(['x']);
    rerender({ r: { data: undefined, error: undefined, isLoading: true }, p: 'p1' });
    expect(result.current.data).toEqual(['x']);
    expect(result.current.isLoading).toBe(false);
    const failed = new Error('boom');
    rerender({ r: { data: undefined, error: failed, isLoading: false }, p: 'p1' });
    expect(result.current.error).toBe(failed);
    expect(result.current.data).toBeUndefined();
    rerender({ r: { data: undefined, error: undefined, isLoading: true }, p: 'p2' });
    expect(result.current.data).toBeUndefined();
    expect(result.current.isLoading).toBe(true);
  });
});
