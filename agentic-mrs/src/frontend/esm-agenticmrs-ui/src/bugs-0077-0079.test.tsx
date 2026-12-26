/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// BUG-0077 (Results said "No lab results recorded" from a stale cache after the lab tech saved a result) and BUG-0079
// (one-handed reach: visit actions, search results, Record allergy and Queue in the thumb zone). Synthetic data only.
import React from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SWRConfig } from 'swr';
import { MemoryRouter } from 'react-router-dom';
import { openmrsFetch, useConfig, usePatient, useSession } from '@openmrs/esm-framework';
import { ResultsView } from './chart/chart-lists.component';
import { RESULTS_FOCUS_THROTTLE_MS, usePatientLabResults } from './resources/chart-lists.resource';
import { PatientsView } from './screens/patients.component';
import AppShell from './shell/app-shell.component';
import PatientSummary from './patient-summary/patient-summary.component';
import * as resource from './resources/patient-summary.resource';
import { PATIENT_UUID, fakePatient, testConfig, tracked } from './test-utils/fixtures';
import { findDockButton, renderInApp } from './test-utils/render';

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

function chartHooks(visit: unknown, allergies: Array<unknown>) {
  (usePatient as jest.Mock).mockReturnValue({ patient: fakePatient, isLoading: false, error: null, patientUuid: PATIENT_UUID });
  mocked.useAllergies.mockReturnValue(tracked({ data: allergies as never }));
  mocked.useCriticalResults.mockReturnValue(tracked({ data: [] }));
  mocked.usePatientFlags.mockReturnValue(tracked({ data: [] }));
  mocked.useActiveMedications.mockReturnValue(tracked({ data: { active: [{ id: 'm', name: 'Drug A', highAlert: false }], everRecorded: true } as never }));
  mocked.useLatestVitals.mockReturnValue(tracked({ data: { latest: {}, history: {} } as never }));
  mocked.useConditions.mockReturnValue(tracked({ data: { active: [], everRecorded: true } as never }));
  mocked.useActiveVisit.mockReturnValue(tracked({ data: visit as never }));
}

beforeEach(() => {
  fetchMock.mockReset();
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { display: 'admin' } });
  (useConfig as jest.Mock).mockReturnValue(testConfig());
  chartHooks(null, []);
});

// ---------------------------------------------------------------------------------------------------------------
describe('BUG-0077: Results never says "No lab results" from a stale cache', () => {
  const P = 'p-0077';
  const wbc = {
    resourceType: 'Observation',
    id: 'obs-wbc',
    code: { coding: [{ code: 'WBC-C' }], text: 'White blood cells' },
    valueQuantity: { value: 12.5, unit: '10^3/uL' },
    interpretation: [{ coding: [{ code: 'H' }] }],
    effectiveDateTime: '2026-12-16T10:00:00Z',
    referenceRange: [{ low: { value: 4 }, high: { value: 11 } }],
  };
  const bundle = (entries: Array<unknown>) => ({ data: { resourceType: 'Bundle', total: entries.length, entry: entries.map((resource) => ({ resource })), link: [] } });
  const common = {
    patientUuid: P,
    patient: { name: [{ given: ['Ezra'], family: 'Fixture' }], gender: 'male', birthDate: '1990-01-01', identifier: [{ value: 'TEST-0077' }] },
    // TASK-0089: a recorded allergy, so the header chip asks nothing itself (an empty list asks for the recorded status)
    allergies: tracked({ data: [{ id: 'a', allergen: 'Dust', reactions: [], severity: 'mild' as const, highCriticality: false }] }),
    chartBasePath: '${openmrsSpaBase}patient/${patientUuid}/chart',
    dashboard: 'results',
    criticalCodes: ['HH', 'LL'],
  };
  function LiveResults() {
    const results = usePatientLabResults(P, 100);
    return <ResultsView {...common} results={results} />;
  }
  // one SWR cache for the whole "session", as in the app (O3's provider): the Orders screen / assistant loaded the
  // (then empty) results earlier, the physician opens Results later
  const cache = new Map();
  const app = (ui: React.ReactElement) => (
    <SWRConfig value={{ provider: () => cache, dedupingInterval: 0, revalidateOnFocus: false }}>
      <MemoryRouter initialEntries={[`/patient/${P}/results`]}>{ui}</MemoryRouter>
    </SWRConfig>
  );

  it('reopening Results asks the server again and shows the new result; while it asks, no empty line', async () => {
    // 1. earlier in the session: no results yet (cached)
    fetchMock.mockResolvedValue(bundle([]));
    const first = render(app(<LiveResults />));
    expect(await screen.findByText('No lab results recorded for this patient.')).toBeInTheDocument();
    first.unmount();

    // 2. the lab tech saves WBC 12.5 on another phone; the physician taps Results (same app, no reload)
    let answer!: (v: unknown) => void;
    fetchMock.mockReset();
    fetchMock.mockImplementation(() => new Promise((r) => (answer = r)));
    render(app(<LiveResults />));
    // before the fix the cached empty first page was reused (revalidateFirstPage: false): no request at all
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(fetchMock.mock.calls[0][0]).toContain(`/Observation?patient=${P}&category=laboratory`);
    // the stale empty list is not read as "nothing": the screen waits
    expect(screen.queryByText('No lab results recorded for this patient.')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Loading lab results')).toBeInTheDocument();
    await act(async () => answer(bundle([wbc])));
    expect(await screen.findAllByText(/White blood cells/)).not.toHaveLength(0);
    expect(screen.queryByText('No lab results recorded for this patient.')).not.toBeInTheDocument();
  });

  it('back in the app (focus) the results are asked again (O3 turns focus revalidation off; results turn it on)', async () => {
    expect(RESULTS_FOCUS_THROTTLE_MS).toBeLessThanOrEqual(10_000);
    const own = new Map();
    fetchMock.mockResolvedValue(bundle([]));
    // the app-wide default (openmrsComponentDecorator) is revalidateOnFocus: false
    render(
      <SWRConfig value={{ provider: () => own, dedupingInterval: 0, revalidateOnFocus: false }}>
        <MemoryRouter>
          <LiveResults />
        </MemoryRouter>
      </SWRConfig>,
    );
    expect(await screen.findByText('No lab results recorded for this patient.')).toBeInTheDocument();
    const before = fetchMock.mock.calls.length;
    fetchMock.mockResolvedValue(bundle([wbc]));
    // SWR ignores focus for focusThrottleInterval after mount: come back later than that
    const realNow = Date.now.bind(Date);
    const later = jest.spyOn(Date, 'now').mockImplementation(() => realNow() + RESULTS_FOCUS_THROTTLE_MS + 1000);
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(before));
    expect(await screen.findAllByText(/White blood cells/)).not.toHaveLength(0);
    later.mockRestore();
  });

  it('rows already on screen stay while newer ones load, with a "Checking" line; empty state offers Check again', async () => {
    const retry = jest.fn();
    const pages = (data: Array<never> | undefined, over = {}) => ({ data, total: data?.length, error: undefined, isLoading: false, loadingMore: false, hasMore: false, loadMore: jest.fn(), retry, ...over });
    const r1 = renderInApp(<ResultsView {...common} results={pages([], { refreshing: true })} />);
    expect(screen.queryByText('No lab results recorded for this patient.')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Loading lab results')).toBeInTheDocument();
    r1.unmount();
    renderInApp(<ResultsView {...common} results={pages([])} />);
    expect(screen.getByText('No lab results recorded for this patient.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect(retry).toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('BUG-0079: step-starting actions in the thumb zone', () => {
  function chart({ visit, allergies = [] as Array<unknown> }: { visit: unknown; allergies?: Array<unknown> }) {
    chartHooks(visit, allergies);
    fetchMock.mockResolvedValue({ data: { results: [] } });
    renderInApp(<PatientSummary patientUuid={PATIENT_UUID} />, `/patient/${PATIENT_UUID}/summary`);
  }
  const penicillin = { id: 'a', allergen: 'Penicillin', reactions: ['Rash'], severity: 'severe', highCriticality: false };

  it('active visit: Finish visit and Add to queue are in the dock above the patient bar, not in the header card', async () => {
    chart({ visit: { uuid: 'v', type: 'OPD visit', started: '2026-12-03T09:12:00Z' }, allergies: [penicillin] });
    const dock = await screen.findByRole('group', { name: 'Visit actions' });
    await waitFor(() => expect(within(dock).getAllByRole('button').map((b) => b.textContent)).toEqual(['Finish visit', 'Add to queue']));
    // primary last (right, nearest a right thumb)
    expect(within(dock).getByRole('button', { name: 'Add to queue' }).className).toMatch(/primary/);
    const card = screen.getByRole('heading', { level: 2, name: 'Asha Example' }).closest('div[class]')!.parentElement!;
    expect(within(card).queryByRole('button', { name: /Finish visit|Add to queue|Start visit/ })).not.toBeInTheDocument();
    await userEvent.click(await findDockButton('Finish visit')); // BUG-0087: taps wait for the dock to settle
    expect(screen.getByRole('dialog', { name: 'Finish visit' })).toBeInTheDocument();
  });

  it('no visit: Start visit is the primary (last); Checkout is 1 tap from the summary (J5.1)', async () => {
    chart({ visit: null, allergies: [penicillin] });
    const dock = await screen.findByRole('group', { name: 'Visit actions' });
    await waitFor(() => expect(within(dock).getAllByRole('button').map((b) => b.textContent)).toEqual(['Checkout', 'Add to queue', 'Start visit']));
    await userEvent.click(await findDockButton('Start visit')); // BUG-0087: taps wait for the dock to settle
    expect(screen.getByRole('dialog', { name: 'Start a visit?' })).toBeInTheDocument();
  });

  it('allergies not recorded: "Record allergies" in the dock (the strip still says it with 0 taps); Save is docked in the sheet', async () => {
    chart({ visit: { uuid: 'v', type: 'OPD visit', started: '2026-12-03T09:12:00Z' } });
    // the allergy-status read answers first (it used to be answered from the previous test's SWR cache)
    expect(await screen.findByText('Allergies not recorded')).toBeInTheDocument();
    const dock = await screen.findByRole('group', { name: 'Visit actions' });
    await waitFor(() => expect(within(dock).getByRole('button', { name: 'Record allergies' })).toBeInTheDocument());
    // at most 3 buttons
    expect(within(dock).getAllByRole('button').length).toBeLessThanOrEqual(3);
    await userEvent.click(await findDockButton('Record allergies')); // BUG-0087: taps wait for the dock to settle
    const sheet = screen.getByRole('dialog', { name: 'Add allergy' });
    // full sheet: the body scrolls, the footer (Save) is docked outside it
    const body = within(sheet).getByRole('region', { name: 'Add allergy' });
    const save = within(sheet).getByRole('button', { name: 'Save' });
    expect(body.contains(save)).toBe(false);
  });

  it('search results are anchored low, next to the docked search field (results and "Register new patient")', () => {
    const empty = tracked({ data: [] });
    renderInApp(
      <PatientsView query="Zzfv" onQuery={jest.fn()} results={empty} recent={[]} today={tracked({ data: [] })} />,
      '/patients',
    );
    const anchor = screen.getByTestId('search-anchor');
    expect(within(anchor).getByRole('button', { name: 'Register new patient' })).toBeInTheDocument();
    expect(anchor.className).toMatch(/searchAnchor/);
  });

  it('Queue is on the app bar (Queue -> Call in = 2 taps), not only in the top-left menu', async () => {
    renderInApp(<AppShell title="Today">x</AppShell>, '/today');
    const nav = screen.getByRole('navigation', { name: 'Main navigation' });
    const queue = within(nav).getByRole('link', { name: 'Queue' });
    await userEvent.click(queue);
    expect(screen.getByTestId('location')).toHaveTextContent('/queue');
  });
});
