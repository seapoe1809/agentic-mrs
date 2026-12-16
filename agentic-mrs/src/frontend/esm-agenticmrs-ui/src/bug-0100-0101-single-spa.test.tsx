/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// BUG-0100 / BUG-0101 under the REAL single-spa router (as in the O3 app shell).
// BUG-0101: the ward's discharge summary is a tap-opened VisitSummarySheet rendered inside the ward patient sheet. With
// a typed hospital course, Escape and system Back must ask "Discard the hospital course?" (like X / scrim / drag-down),
// never close both sheets; reopening the patient after a close starts without the summary on top.
// BUG-0100: the admit sheet (`summary?open=admit`) and system Back: opened from the menu, Back 1 closes it, Back 2 goes
// to the patient list; opened by a cold deep link, Back 1 -> summary, Back 2 -> patient list. Synthetic data only.
import React, { useState } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter, Route, Routes, useHref, useLocation, useNavigate } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { registerApplication, start } from 'single-spa';
import { openmrsFetch, useConfig, useSession } from '@openmrs/esm-framework';
import { Sheet } from './kit/overlays.component';
import { VisitSummarySheet } from './chart/visit-summary.component';
import { AdmitSheetView } from './chart/admit-sheet.component';
import { useCloseLinkedSheet } from './patient-summary/close-linked-sheet';
import {
  overlayBackOpen,
  resetBackClosersForTests,
  resetBackStackSeedForTests,
  resetHistoryTrailForTests,
  useColdStartBackStack,
  useHistoryTrail,
} from './hooks/useLeaveGuard';
import { testConfig } from './test-utils/fixtures';

const fetchMock = openmrsFetch as jest.Mock;

beforeAll(() => {
  window.history.replaceState(null, '', '/ward');
  registerApplication({
    name: 'test-app',
    app: async () => ({ bootstrap: async () => undefined, mount: async () => undefined, unmount: async () => undefined }),
    activeWhen: () => true,
  });
  start({ urlRerouteOnly: true });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
});

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation((url: string) => {
    if (url.includes('/visit/v1?')) {
      return Promise.resolve({ data: { uuid: 'v1', startDatetime: '2026-12-07T18:30:00.000+0000', encounters: [] } });
    }
    return Promise.resolve({ data: { results: [] } });
  });
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, currentProvider: { uuid: 'prov' }, sessionLocation: { uuid: 'loc' }, user: { display: 'admin' } });
  (useConfig as jest.Mock).mockReturnValue({
    ...testConfig(),
    orders: { careSettingUuid: 'cs', drugOrderTypeUuid: 'drug' },
    visitNote: { encounterTypeUuid: 'vn', noteConceptUuid: 'note', encounterRoleUuid: 'role', formUuid: '', listLimit: 20 },
  });
});

const settle = () => new Promise((r) => setTimeout(r, 120));
const DIS = { admitted: '7 Dec 2026', discharged: '10 Dec 2026' };

function Probe() {
  const { pathname } = useLocation();
  return <output data-testid="location">{pathname}</output>;
}

function Wards() {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => navigate('/ward/w1')}>
      Ward 1
    </button>
  );
}

/** The ward screen's shape (screens/ward.component.tsx PatientSheet): patient sheet -> Discharge -> Write summary. */
function Ward() {
  const [patient, setPatient] = useState(false);
  const [summary, setSummary] = useState(false);
  return (
    <>
      <p>Ward patients</p>
      <button type="button" onClick={() => setPatient(true)}>
        Open Test Scenario-Ward
      </button>
      <Sheet open={patient} onClose={() => setPatient(false)} title="Test Scenario-Ward">
        <button type="button" onClick={() => setSummary(true)}>
          Write
        </button>
        <VisitSummarySheet open={summary} onClose={() => setSummary(false)} patientUuid="p1" visitUuid="v1" discharge={DIS} />
      </Sheet>
    </>
  );
}

let unmount: () => void = () => undefined;
afterEach(async () => {
  unmount();
  resetBackClosersForTests();
  await settle();
});

async function typedCourse() {
  window.history.replaceState({ idx: 0, key: 'a', usr: null }, '', '/ward');
  ({ unmount } = render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <BrowserRouter>
        <Routes>
          <Route path="ward" element={<Wards />} />
          <Route path="ward/:id" element={<Ward />} />
        </Routes>
        <Probe />
      </BrowserRouter>
    </SWRConfig>,
  ));
  await userEvent.click(screen.getByRole('button', { name: 'Ward 1' }));
  await settle();
  expect(window.history.state?.idx).toBe(1);
  await userEvent.click(screen.getByRole('button', { name: 'Open Test Scenario-Ward' }));
  await userEvent.click(within(screen.getByRole('dialog', { name: 'Test Scenario-Ward' })).getByRole('button', { name: 'Write' }));
  const course = await screen.findByRole('textbox', { name: /Course in hospital/ });
  await userEvent.type(course, 'Stable.');
  return course;
}

describe('BUG-0101: ward discharge summary, typed course, under single-spa', () => {
  it('Escape asks; Escape on the prompt keeps editing; both sheets and the text stay', async () => {
    const course = await typedCourse();
    fireEvent.keyDown(course, { key: 'Escape' });
    const ask = await screen.findByRole('dialog', { name: 'Discard the hospital course?' });
    expect(screen.getByRole('dialog', { name: 'Test Scenario-Ward' })).toBeInTheDocument();
    fireEvent.keyDown(within(ask).getByRole('button', { name: 'Keep editing' }), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Discard the hospital course?' })).not.toBeInTheDocument());
    expect(screen.getByRole('dialog', { name: 'Test Scenario-Ward' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: /Course in hospital/ })).toHaveValue('Stable.');
  });

  it('system Back asks (text, both sheets and the URL kept); Back on the prompt keeps editing; Discard closes only the summary', async () => {
    await typedCourse();
    window.history.back();
    await settle();
    expect(await screen.findByRole('dialog', { name: 'Discard the hospital course?' })).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Test Scenario-Ward' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: /Course in hospital/ })).toHaveValue('Stable.');
    expect(window.location.pathname).toBe('/ward/w1');
    expect(window.history.state?.idx).toBe(1);
    window.history.back();
    await settle();
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Discard the hospital course?' })).not.toBeInTheDocument());
    expect(screen.getByRole('textbox', { name: /Course in hospital/ })).toHaveValue('Stable.');
    window.history.back();
    await settle();
    await userEvent.click(within(await screen.findByRole('dialog', { name: 'Discard the hospital course?' })).getByRole('button', { name: 'Discard' }));
    await settle();
    expect(screen.queryByRole('dialog', { name: 'Discharge summary' })).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Test Scenario-Ward' })).toBeInTheDocument();
    expect(window.location.pathname).toBe('/ward/w1');
    // the next Back closes the ward patient sheet, the one after leaves the ward
    window.history.back();
    await settle();
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Test Scenario-Ward' })).not.toBeInTheDocument());
    expect(window.location.pathname).toBe('/ward/w1');
    window.history.back();
    await settle();
    expect(await screen.findByRole('button', { name: 'Ward 1' })).toBeInTheDocument();
  });
});

// ---------------- BUG-0100: admit sheet + system Back ----------------

/** The screen frame (root.component.tsx ScreenFrame): cold-start back stack, then the history trail with the query. */
function Frame({ children }: { children: React.ReactNode }) {
  const { pathname, search, hash } = useLocation();
  useColdStartBackStack(pathname, search, hash, useHref('/'));
  useHistoryTrail(pathname, search);
  return <>{children}</>;
}

function WhereFull() {
  const { pathname, search } = useLocation();
  return <output data-testid="where">{pathname + search}</output>;
}

const P = '/patient/p1';

function PatientList() {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => navigate(`${P}/summary`)}>
      Open Shamika
    </button>
  );
}

/** The summary's `?open=admit` wiring (patient-summary.component.tsx): routed admit sheet, closed by useCloseLinkedSheet. */
function AdmitSummary({ routed = true }: { routed?: boolean }) {
  const navigate = useNavigate();
  const open = new URLSearchParams(useLocation().search).get('open');
  const closeSheet = useCloseLinkedSheet();
  return (
    <>
      <p>Patient summary</p>
      <button type="button" onClick={() => navigate(`${P}/summary?open=admit`)}>
        Admit to ward…
      </button>
      {open === 'admit' ? (
        <AdmitSheetView
          open
          routed={routed}
          onClose={closeSheet}
          patientName="Shamika26 Nikolaus26"
          hasVisit
          stay={null}
          wards={{ data: [], retry: () => undefined }}
          config={{ data: undefined, retry: () => undefined }}
          online
          canAdmitNow={false}
          onSave={() => Promise.resolve()}
        />
      ) : null}
    </>
  );
}

function renderChart(url: string, routed = true) {
  resetBackStackSeedForTests();
  resetHistoryTrailForTests();
  window.history.replaceState(null, '', url);
  ({ unmount } = render(
    <BrowserRouter>
      <Frame>
        <Routes>
          <Route path="patients" element={<PatientList />} />
          <Route path="patient/:id/summary" element={<AdmitSummary routed={routed} />} />
        </Routes>
      </Frame>
      <WhereFull />
    </BrowserRouter>,
  ));
}

const admitDialog = () => screen.queryByRole('dialog', { name: 'Admit to ward' });

describe('BUG-0100: admit sheet and system Back, under single-spa', () => {
  it.each([
    ['routed (as the summary passes it)', true],
    ['not routed (the sheet takes the Back and closeSheet steps back)', false],
  ])('opened from the menu, %s: Back 1 closes it (URL summary), Back 2 -> patient list', async (_label, routed) => {
    renderChart('/patients', routed);
    await userEvent.click(screen.getByRole('button', { name: 'Open Shamika' }));
    await settle();
    await userEvent.click(screen.getByRole('button', { name: 'Admit to ward…' }));
    await settle();
    expect(admitDialog()).toBeInTheDocument();
    expect(screen.getByTestId('where')).toHaveTextContent(`${P}/summary?open=admit`);
    expect(overlayBackOpen()).toBe(!routed);
    window.history.back();
    await settle();
    await settle();
    await waitFor(() => expect(admitDialog()).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe(`${P}/summary`));
    expect(screen.getByText('Patient summary')).toBeInTheDocument();
    window.history.back();
    await settle();
    await settle();
    expect(await screen.findByRole('button', { name: 'Open Shamika' })).toBeInTheDocument();
    expect(screen.getByTestId('where').textContent).toBe('/patients');
  });

  it.each([
    ['routed', true],
    ['not routed', false],
  ])('cold deep link onto summary?open=admit (%s): Back 1 -> summary, Back 2 -> patient list (no "dead" Back)', async (_label, routed) => {
    renderChart(`${P}/summary?open=admit`, routed);
    await settle();

    expect(admitDialog()).toBeInTheDocument();
    expect(window.history.state?.idx).toBe(2);
    window.history.back();
    await settle();
    await settle();
    await waitFor(() => expect(admitDialog()).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe(`${P}/summary`));
    expect(window.history.state?.idx).toBe(1);
    window.history.back();
    await settle();
    await settle();
    expect(await screen.findByRole('button', { name: 'Open Shamika' })).toBeInTheDocument();
    expect(screen.getByTestId('where').textContent).toBe('/patients');
    expect(window.history.state?.idx).toBe(0);
  });

  it('X then one Back leaves the summary (the sheet entry is gone)', async () => {
    renderChart('/patients');
    await userEvent.click(screen.getByRole('button', { name: 'Open Shamika' }));
    await settle();
    await userEvent.click(screen.getByRole('button', { name: 'Admit to ward…' }));
    await settle();
    await userEvent.click(within(admitDialog()!).getByRole('button', { name: 'Close' }));
    await settle();
    expect(admitDialog()).not.toBeInTheDocument();
    expect(screen.getByTestId('where').textContent).toBe(`${P}/summary`);
    window.history.back();
    await settle();
    expect(await screen.findByRole('button', { name: 'Open Shamika' })).toBeInTheDocument();
  });
});
