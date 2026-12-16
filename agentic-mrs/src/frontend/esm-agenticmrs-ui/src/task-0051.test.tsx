/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// TASK-0051: (1) a sheet-shaped skeleton while a `summary?open=…` sheet loads (same frame, busy, polite "Loading …",
// replaced in place); (2) the phone's Back on a cold start / deep link goes up (sheet -> summary -> patient list)
// instead of out of the app, and the native bridge for Capacitor. Synthetic data only.
import React, { useState } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter, MemoryRouter, Route, Routes, useHref, useLocation } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { openmrsFetch, useConfig, usePatient, useSession } from '@openmrs/esm-framework';
import PatientSummary from './patient-summary/patient-summary.component';
import * as sheets from './patient-summary/summary-sheets';
import * as resource from './resources/patient-summary.resource';
import { resetEarlyForTests } from './resources/early-fetch';
import { ScreenFallbackShell } from './shell/screen-frame.component';
import { ScreenLoading } from './shell/screen-loading.component';
import { Sheet, SheetSkeleton } from './kit/overlays.component';
import {
  chartParents,
  resetBackStackSeedForTests,
  resetHistoryTrailForTests,
  seedColdStartBackStack,
  useColdStartBackStack,
  useHistoryTrail,
  useLeaveGuard,
} from './hooks/useLeaveGuard';
import { handleNativeBack, registerNativeBack } from './shell/native-back';
import { PATIENT_UUID, fakePatient, testConfig, tracked } from './test-utils/fixtures';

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
const SUMMARY = `/patient/${PATIENT_UUID}/summary`;

function Where() {
  const { pathname, search } = useLocation();
  return <output data-testid="where">{pathname + search}</output>;
}

const fresh = (ui: React.ReactElement) => <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{ui}</SWRConfig>;
const summaryAt = (route: string) =>
  fresh(
    <MemoryRouter initialEntries={[route]}>
      <PatientSummary patientUuid={PATIENT_UUID} />
      <Where />
    </MemoryRouter>,
  );

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({ data: { results: [] } });
  resetEarlyForTests();
  sheets.resetSheetPreloadForTests();
  resetHistoryTrailForTests();
  resetBackStackSeedForTests();
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { display: 'admin' } });
  (useConfig as jest.Mock).mockReturnValue(testConfig());
  (usePatient as jest.Mock).mockReturnValue({ patient: fakePatient, isLoading: false, error: null, patientUuid: PATIENT_UUID });
  mocked.useAllergies.mockReturnValue(tracked({ data: [] as never }));
  mocked.useCriticalResults.mockReturnValue(tracked({ data: [] }));
  mocked.usePatientFlags.mockReturnValue(tracked({ data: [] }));
  mocked.useActiveMedications.mockReturnValue(tracked({ data: { active: [], everRecorded: true } as never }));
  mocked.useLatestVitals.mockReturnValue(tracked({ data: { latest: {}, history: {} } as never }));
  mocked.useConditions.mockReturnValue(tracked({ data: { active: [], everRecorded: true } as never }));
  mocked.useActiveVisit.mockReturnValue(tracked({ data: VISIT }));
});

afterEach(() => {
  jest.restoreAllMocks();
});

const dialogs = () => screen.queryAllByRole('dialog');

describe('TASK-0051 #1: a deep-linked sheet shows a sheet-shaped skeleton while it loads', () => {
  // React.lazy keeps the first import it was given for the whole file (one page load), so the test that controls when
  // the visit-summary chunk arrives runs first.
  it('sheet code on its way: same frame (title, patient line, footer disabled), busy, polite "Loading visit summary"; replaced in place', async () => {
    let arrive!: () => void;
    jest.spyOn(sheets.sheetImports, 'visitSummary').mockImplementation(
      () =>
        new Promise((r) => {
          arrive = () =>
            r({
              // the real sheet's frame (kit Sheet, full), as visit-summary.component renders it
              VisitSummarySheet: ({ onClose }: { onClose: () => void }) => (
                <Sheet open onClose={onClose} full kicker="Real sheet" title="Visit summary">
                  <p>Visit body</p>
                </Sheet>
              ),
            } as never);
        }),
    );
    render(summaryAt(`${SUMMARY}?open=visit-summary`));
    const dialog = await screen.findByRole('dialog', { name: 'Visit summary' });
    expect(within(dialog).getByTestId('sheet-skeleton')).toBeInTheDocument();
    // busy body (a full sheet's body is a named region), and the live region outside it
    expect(within(dialog).getByRole('region', { name: 'Visit summary' })).toHaveAttribute('aria-busy', 'true');
    const status = within(dialog).getByTestId('sheet-loading-status');
    expect(status).toHaveAttribute('role', 'status');
    expect(status).toHaveAttribute('aria-live', 'polite');
    await waitFor(() => expect(status).toHaveTextContent('Loading visit summary'));
    // the real sheet's footer, disabled; its patient line
    expect(within(dialog).getByRole('button', { name: 'Share' })).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: 'Print or save PDF' })).toBeDisabled();
    expect(dialog.className).toMatch(/sheetFull/);
    // first sheet on screen: it slides in (not `still`)
    expect(dialog.className).not.toMatch(/\bstill\b/);

    await act(async () => {
      arrive();
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(dialogs()).toHaveLength(1);
    const real = screen.getByRole('dialog', { name: 'Visit summary' });
    expect(within(real).getByText('Visit body')).toBeInTheDocument();
    expect(within(real).queryByTestId('sheet-skeleton')).not.toBeInTheDocument();
    // replaces the skeleton in place: no second slide-in / scrim fade
    expect(real.className).toMatch(/\bstill\b/);
    expect(screen.getByTestId('sheet-scrim').className).toMatch(/\bstill\b/);
  });

  it('active visit still being read (code already here): the skeleton shows; no visit -> no sheet, the note says why', async () => {
    const visit = tracked({ data: undefined as never, isLoading: true });
    mocked.useActiveVisit.mockReturnValue(visit);
    const { rerender } = render(summaryAt(`${SUMMARY}?open=visit-summary`));
    const dialog = await screen.findByRole('dialog', { name: 'Visit summary' });
    expect(within(dialog).getByTestId('sheet-skeleton')).toBeInTheDocument();
    mocked.useActiveVisit.mockReturnValue(tracked({ data: null as never }));
    rerender(summaryAt(`${SUMMARY}?open=visit-summary`));
    await waitFor(() => expect(dialogs()).toHaveLength(0));
    expect(await screen.findByText(/no active visit, so there is no visit summary/i)).toBeInTheDocument();
  });

  it('visit read failed: no skeleton left spinning', async () => {
    mocked.useActiveVisit.mockReturnValue(tracked({ data: undefined as never, error: new Error('x') as never }));
    render(summaryAt(`${SUMMARY}?open=discharge-summary`));
    await act(async () => undefined);
    expect(screen.queryByTestId('sheet-skeleton')).not.toBeInTheDocument();
  });

  it('discharge summary: its own title and words; Close drops the link', async () => {
    mocked.useActiveVisit.mockReturnValue(tracked({ data: undefined as never, isLoading: true }));
    render(summaryAt(`${SUMMARY}?open=discharge-summary`));
    const dialog = await screen.findByRole('dialog', { name: 'Discharge summary' });
    await waitFor(() => expect(within(dialog).getByTestId('sheet-loading-status')).toHaveTextContent('Loading discharge summary'));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent(new RegExp(`${SUMMARY}$`)));
    expect(dialogs()).toHaveLength(0);
  });

  it('admit (code on its way): "Admit to ward" skeleton, content-sized (not full), "Loading the admission form"', async () => {
    jest.spyOn(sheets.sheetImports, 'admit').mockImplementation(() => new Promise(() => undefined));
    render(summaryAt(`${SUMMARY}?open=admit`));
    const dialog = await screen.findByRole('dialog', { name: 'Admit to ward' });
    expect(dialog.className).not.toMatch(/sheetFull/);
    expect(within(dialog).getByRole('button', { name: 'Request admission' })).toBeDisabled();
    await waitFor(() => expect(within(dialog).getByTestId('sheet-loading-status')).toHaveTextContent('Loading the admission form'));
  });

  it('loading shell (summary code still downloading) already draws the sheet skeleton', async () => {
    jest.spyOn(sheets.sheetImports, 'visitSummary').mockImplementation(() => new Promise(() => undefined));
    fetchMock.mockImplementation(() => new Promise(() => undefined));
    render(
      fresh(
        <MemoryRouter initialEntries={[`${SUMMARY}?open=visit-summary`]}>
          <ScreenFallbackShell>
            <ScreenLoading />
          </ScreenFallbackShell>
        </MemoryRouter>,
      ),
    );
    const dialog = await screen.findByRole('dialog', { name: 'Visit summary' });
    expect(within(dialog).getByTestId('sheet-skeleton')).toBeInTheDocument();
  });

  it('no ?open=: nothing extra on the loading shell', async () => {
    fetchMock.mockImplementation(() => new Promise(() => undefined));
    render(
      fresh(
        <MemoryRouter initialEntries={[SUMMARY]}>
          <ScreenFallbackShell>
            <ScreenLoading />
          </ScreenFallbackShell>
        </MemoryRouter>,
      ),
    );
    await act(async () => undefined);
    expect(dialogs()).toHaveLength(0);
  });
});

describe('TASK-0051 #1: placeholder -> real sheet hand-off (kit)', () => {
  function Swap() {
    const [stage, setStage] = useState<'none' | 'placeholder' | 'real'>('none');
    return (
      <>
        <button type="button" onClick={() => setStage('placeholder')}>
          Open
        </button>
        <button type="button" onClick={() => setStage('real')} data-testid="arrive" style={{ display: 'none' }} />
        {stage === 'placeholder' ? <SheetSkeleton onClose={() => setStage('none')} title="Visit summary" label="Loading visit summary" full /> : null}
        {stage === 'real' ? (
          <Sheet open onClose={() => setStage('none')} title="Visit summary" full>
            <p>Body</p>
          </Sheet>
        ) : null}
      </>
    );
  }

  it('focus goes straight into the real sheet, and back to the opener when it closes', async () => {
    render(<Swap />);
    const opener = screen.getByRole('button', { name: 'Open' });
    opener.focus();
    await userEvent.click(opener);
    await waitFor(() => expect(screen.getByRole('dialog')).toHaveFocus());
    act(() => {
      fireEvent.click(screen.getByTestId('arrive'));
    });
    await waitFor(() => expect(screen.getByRole('dialog')).toHaveFocus());
    expect(screen.getByText('Body')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(opener).toHaveFocus());
  });

  it('a placeholder closed without a replacement gives focus back to the opener', async () => {
    render(<Swap />);
    const opener = screen.getByRole('button', { name: 'Open' });
    opener.focus();
    await userEvent.click(opener);
    await waitFor(() => expect(screen.getByRole('dialog')).toHaveFocus());
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(opener).toHaveFocus());
  });

  it('a sheet opened later (no placeholder around) slides in as usual', async () => {
    render(
      <Sheet open onClose={() => undefined} title="Add allergy">
        <p>x</p>
      </Sheet>,
    );
    expect(screen.getByRole('dialog').className).not.toMatch(/\bstill\b/);
  });
});

describe('TASK-0051 #2: parents of a chart route', () => {
  const P = '/patient/abc';
  it.each([
    [`${P}/summary?open=visit-summary`, ['/patients', `${P}/summary`]],
    [`${P}/summary?x=1&open=admit`, ['/patients', `${P}/summary`]],
    [`${P}/summary`, ['/patients']],
    [`${P}/vitals`, ['/patients', `${P}/summary`]],
    [`${P}/notes/new`, ['/patients', `${P}/summary`, `${P}/notes`]],
    [`${P}/orders/new`, ['/patients', `${P}/summary`, `${P}/orders`]],
    [`${P}/forms/f1`, ['/patients', `${P}/summary`, `${P}/forms`]],
    [`${P}/results`, ['/patients', `${P}/summary`]],
    ['/patients', []],
    ['/today', []],
  ])('%s -> %j', (path, parents) => {
    expect(chartParents(path)).toEqual(parents);
  });
});

/** The app's frame: build the cold-start back stack, record the trail, show where we are. */
function Frame({ children }: { children: React.ReactNode }) {
  const { pathname, search, hash } = useLocation();
  useColdStartBackStack(pathname, search, hash, useHref('/'));
  useHistoryTrail(pathname, search);
  return <>{children}</>;
}

function ColdForm() {
  const [text, setText] = useState('');
  const [ask, setAsk] = useState(false);
  useLeaveGuard(Boolean(text), { onBack: () => setAsk(true) });
  return (
    <>
      <label>
        Note
        <input value={text} onChange={(e) => setText(e.target.value)} />
      </label>
      {ask ? <div role="dialog" aria-label="Discard this note?" /> : null}
    </>
  );
}

describe('TASK-0051 #2: Back on a cold start goes up, not out (browser history)', () => {
  const settle = () => act(async () => new Promise((r) => setTimeout(r, 30)));
  let unmount: () => void = () => undefined;
  afterEach(() => unmount());

  function coldStart(url: string, routes: React.ReactNode) {
    // a fresh first entry with no router state, as after opening a link
    window.history.replaceState(null, '', url);
    ({ unmount } = render(
      fresh(
        <BrowserRouter>
          <Frame>
            <Routes>{routes}</Routes>
          </Frame>
          <Where />
        </BrowserRouter>,
      ),
    ));
  }

  it('sheet -> summary -> patient list; the URL and the screen do not change when the stack is built', async () => {
    const before = window.history.length;
    coldStart(`${SUMMARY}?open=visit-summary`, (
      <>
        <Route path="patients" element={<p>Patient list</p>} />
        <Route path="patient/:id/summary" element={<p>Summary</p>} />
      </>
    ));
    await settle();
    expect(window.location.pathname + window.location.search).toBe(`${SUMMARY}?open=visit-summary`);
    expect(window.history.state?.idx).toBe(2);
    expect(window.history.length).toBe(before + 2);
    expect(screen.getByTestId('where')).toHaveTextContent(`${SUMMARY}?open=visit-summary`);
    await act(async () => window.history.back());
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent(new RegExp(`${SUMMARY}$`)));
    await act(async () => window.history.back());
    await waitFor(() => expect(screen.getByText('Patient list')).toBeInTheDocument());
    expect(window.history.state?.idx).toBe(0);
  });

  it('not on a cold start (in-app history exists): nothing is added', async () => {
    window.history.replaceState({ idx: 3, key: 'k', usr: null }, '', `${SUMMARY}?open=visit-summary`);
    const before = window.history.length;
    expect(seedColdStartBackStack(`${SUMMARY}?open=visit-summary`, '')).toBe(false);
    expect(window.history.length).toBe(before);
  });

  it('only once per page load', () => {
    window.history.replaceState(null, '', SUMMARY);
    expect(seedColdStartBackStack(SUMMARY, '')).toBe(true);
    window.history.replaceState(null, '', SUMMARY);
    expect(seedColdStartBackStack(SUMMARY, '')).toBe(false);
  });

  it('a root screen opened first: nothing is added (Back leaves, as on any Android root screen)', () => {
    window.history.replaceState(null, '', '/today');
    const before = window.history.length;
    expect(seedColdStartBackStack('/today', '')).toBe(false);
    expect(window.history.length).toBe(before);
  });

  it('cold-start form with typed text: Back still asks (leave guard), the text stays', async () => {
    coldStart(`/patient/${PATIENT_UUID}/notes/new`, (
      <>
        <Route path="patient/:id/notes" element={<p>Notes list</p>} />
        <Route path="patient/:id/notes/new" element={<ColdForm />} />
      </>
    ));
    await settle();
    expect(window.history.state?.idx).toBe(3);
    await userEvent.type(screen.getByLabelText('Note'), 'Dizzy');
    await act(async () => window.history.back());
    await settle();
    expect(await screen.findByRole('dialog', { name: 'Discard this note?' })).toBeInTheDocument();
    expect(screen.getByLabelText('Note')).toHaveValue('Dizzy');
    expect(window.location.pathname).toBe(`/patient/${PATIENT_UUID}/notes/new`);
  });

  it('cold-start form, nothing typed: Back goes to its list (not out of the app)', async () => {
    coldStart(`/patient/${PATIENT_UUID}/notes/new`, (
      <>
        <Route path="patient/:id/notes" element={<p>Notes list</p>} />
        <Route path="patient/:id/notes/new" element={<ColdForm />} />
      </>
    ));
    await settle();
    await act(async () => window.history.back());
    expect(await screen.findByText('Notes list')).toBeInTheDocument();
  });

  it('closing a link-opened sheet steps back (no duplicate summary entry for the next Back to land on)', async () => {
    // the visit-summary chunk arrived in the first test of this file (React.lazy keeps it): the real-sheet stand-in
    coldStart(`${SUMMARY}?open=visit-summary`, (
      <>
        <Route path="patients" element={<p>Patient list</p>} />
        <Route path="patient/:id/summary" element={<PatientSummary patientUuid={PATIENT_UUID} />} />
      </>
    ));
    const dialog = await screen.findByRole('dialog', { name: 'Visit summary' });
    await within(dialog).findByText('Visit body');
    const len = window.history.length;
    await userEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(window.location.search).toBe(''));
    expect(window.history.state?.idx).toBe(1);
    expect(window.history.length).toBe(len);
    await act(async () => window.history.back());
    expect(await screen.findByText('Patient list')).toBeInTheDocument();
  });
});

describe('TASK-0051 #2: native (Capacitor) back bridge', () => {
  const app = () => ({ addListener: jest.fn(), minimizeApp: jest.fn(), exitApp: jest.fn() });

  it('an open sheet closes first (Escape), nothing else happens', () => {
    const a = app();
    const onKey = jest.fn();
    const back = jest.spyOn(window.history, 'back');
    render(
      <div role="dialog" aria-modal="true" onKeyDown={(e) => onKey(e.key)}>
        x
      </div>,
    );
    expect(handleNativeBack(a, '')).toBe('closed-overlay');
    expect(onKey).toHaveBeenCalledWith('Escape');
    expect(back).not.toHaveBeenCalled();
    expect(a.minimizeApp).not.toHaveBeenCalled();
  });

  it('inside the app: one history step back (the leave guard sees it)', () => {
    window.history.replaceState({ idx: 2, key: 'k', usr: null }, '', SUMMARY);
    const back = jest.spyOn(window.history, 'back').mockImplementation(() => undefined);
    expect(handleNativeBack(app(), '')).toBe('back');
    expect(back).toHaveBeenCalledTimes(1);
  });

  it('cold start on a sheet: builds the parents, then steps back to the summary (does not exit)', () => {
    window.history.replaceState(null, '', `/base${SUMMARY}?open=visit-summary`);
    const a = app();
    const back = jest.spyOn(window.history, 'back').mockImplementation(() => undefined);
    expect(handleNativeBack(a, '/base/')).toBe('back');
    expect(window.history.state?.idx).toBe(2);
    expect(back).toHaveBeenCalledTimes(1);
    expect(a.minimizeApp).not.toHaveBeenCalled();
  });

  it('a root screen with nothing behind it: the app goes to the background', () => {
    window.history.replaceState({ idx: 0, key: 'k', usr: null }, '', '/today');
    const a = app();
    jest.spyOn(window.history, 'back').mockImplementation(() => undefined);
    expect(handleNativeBack(a, '')).toBe('exit');
    expect(a.minimizeApp).toHaveBeenCalledTimes(1);
  });

  it('registerNativeBack listens to backButton', () => {
    const a = app();
    registerNativeBack(a, '');
    expect(a.addListener).toHaveBeenCalledWith('backButton', expect.any(Function));
  });
});
