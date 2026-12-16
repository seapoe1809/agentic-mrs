/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// TASK-0051 part 2 (humanizer, 2026-12-16), jsdom (no single-spa; the real single-spa run is
// task-0051b-single-spa.test.tsx):
// (1) the discharge summary's typed "course" is guarded (X, Escape, system Back ask "Discard the hospital course?");
// (2) system Back closes the top-most sheet / menu opened without a URL change, instead of leaving the screen;
// (3) `?open=visit-summary` whose active-visit read failed says so in the sheet, with Try again;
// (4) "For the patient" (size sm) keeps a 48 px hit area. Synthetic data only.
import fs from 'fs';
import path from 'path';
import React, { useState } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter, MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { openmrsFetch, useConfig, usePatient, useSession } from '@openmrs/esm-framework';
import { VisitSummarySheet } from './chart/visit-summary.component';
import { ForThePatientButton } from './chart/patient-instructions.component';
import PatientSummary from './patient-summary/patient-summary.component';
import * as sheets from './patient-summary/summary-sheets';
import * as resource from './resources/patient-summary.resource';
import { resetEarlyForTests } from './resources/early-fetch';
import { Drawer, Sheet } from './kit/overlays.component';
import { closeTopOverlay, overlayBackOpen, resetBackClosersForTests, resetHistoryTrailForTests, useLeaveGuard } from './hooks/useLeaveGuard';
import { handleNativeBack } from './shell/native-back';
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
const fresh = (ui: React.ReactElement) => <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{ui}</SWRConfig>;

const systemBack = () =>
  act(async () => {
    window.history.back();
    await new Promise((r) => setTimeout(r, 40));
  });

function Where() {
  const { pathname, search } = useLocation();
  return <output data-testid="where">{pathname + search}</output>;
}

function visitFetch() {
  fetchMock.mockImplementation((url: string) => {
    if (url.includes('/visit/v1?')) {
      return Promise.resolve({ data: { uuid: 'v1', startDatetime: '2026-12-07T18:30:00.000+0000', encounters: [] } });
    }
    return Promise.resolve({ data: { results: [] } });
  });
}

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({ data: { results: [] } });
  resetBackClosersForTests();
  resetHistoryTrailForTests();
  mocked.useActiveVisit.mockReturnValue(tracked({ data: null as never }));
  mocked.useAllergies.mockReturnValue(tracked({ data: [] as never }));
  mocked.useCriticalResults.mockReturnValue(tracked({ data: [] }));
  mocked.usePatientFlags.mockReturnValue(tracked({ data: [] }));
  mocked.useActiveMedications.mockReturnValue(tracked({ data: { active: [], everRecorded: true } as never }));
  mocked.useLatestVitals.mockReturnValue(tracked({ data: { latest: {}, history: {} } as never }));
  mocked.useConditions.mockReturnValue(tracked({ data: { active: [], everRecorded: true } as never }));
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, currentProvider: { uuid: 'prov' }, sessionLocation: { uuid: 'loc' }, user: { display: 'admin' } });
  (useConfig as jest.Mock).mockReturnValue({
    ...testConfig(),
    orders: { careSettingUuid: 'cs', drugOrderTypeUuid: 'drug' },
    visitNote: { encounterTypeUuid: 'vn', noteConceptUuid: 'note', encounterRoleUuid: 'role', formUuid: '', listLimit: 20 },
  });
});

afterEach(() => {
  jest.restoreAllMocks();
});

const DIS = { admitted: '7 Dec 2026', discharged: '10 Dec 2026' };

describe('TASK-0051 part 2 #1: the typed hospital course is not lost on close', () => {
  it('X with typed text asks first; Keep editing keeps the text; Escape asks too; Discard closes', async () => {
    visitFetch();
    const onClose = jest.fn();
    render(fresh(<MemoryRouter><VisitSummarySheet open onClose={onClose} patientUuid="p1" visitUuid="v1" discharge={DIS} /></MemoryRouter>));
    const course = await screen.findByRole('textbox', { name: /Course in hospital/ });
    await userEvent.type(course, 'Stable on discharge.');
    const sheet = screen.getByRole('dialog', { name: 'Discharge summary' });
    await userEvent.click(within(sheet).getByRole('button', { name: 'Close' }));
    const ask = await screen.findByRole('dialog', { name: 'Discard the hospital course?' });
    expect(ask).toHaveTextContent('The text you typed is not saved to the chart. Printing does not save it.');
    expect(onClose).not.toHaveBeenCalled();
    await userEvent.click(within(ask).getByRole('button', { name: 'Keep editing' }));
    expect(screen.queryByRole('dialog', { name: 'Discard the hospital course?' })).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: /Course in hospital/ })).toHaveValue('Stable on discharge.');
    // Escape on the summary sheet asks too; Escape on the prompt = Keep editing (does not bubble into a new ask)
    fireEvent.keyDown(screen.getByRole('textbox', { name: /Course in hospital/ }), { key: 'Escape' });
    const ask2 = await screen.findByRole('dialog', { name: 'Discard the hospital course?' });
    fireEvent.keyDown(within(ask2).getByRole('button', { name: 'Keep editing' }), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Discard the hospital course?' })).not.toBeInTheDocument());
    expect(onClose).not.toHaveBeenCalled();
    // scrim tap asks
    await userEvent.click(screen.getAllByTestId('sheet-scrim')[0]);
    await userEvent.click(within(await screen.findByRole('dialog', { name: 'Discard the hospital course?' })).getByRole('button', { name: 'Discard' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('nothing typed (or only the saved text): closes at once, no prompt', async () => {
    visitFetch();
    const onClose = jest.fn();
    render(fresh(<MemoryRouter><VisitSummarySheet open onClose={onClose} patientUuid="p1" visitUuid="v1" discharge={DIS} /></MemoryRouter>));
    await screen.findByRole('textbox', { name: /Course in hospital/ });
    await userEvent.click(within(screen.getByRole('dialog', { name: 'Discharge summary' })).getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog', { name: 'Discard the hospital course?' })).not.toBeInTheDocument();
  });

  it('opened by the URL (routed): system Back with typed text asks, the text and the URL stay; Discard finishes the Back', async () => {
    visitFetch();
    window.history.replaceState({ idx: 0, key: 'a', usr: null }, '', '/summary');
    function Page() {
      const [sp] = [new URLSearchParams(useLocation().search)];
      const navigate = useNavigate();
      return (
        <>
          <button type="button" onClick={() => navigate('/summary?open=discharge-summary')}>
            Discharge summary
          </button>
          {sp.get('open') ? <VisitSummarySheet open routed onClose={() => navigate(-1)} patientUuid="p1" visitUuid="v1" discharge={DIS} /> : null}
        </>
      );
    }
    render(fresh(<BrowserRouter><Page /><Where /></BrowserRouter>));
    await userEvent.click(screen.getByRole('button', { name: 'Discharge summary' }));
    await userEvent.type(await screen.findByRole('textbox', { name: /Course in hospital/ }), 'Stable.');
    await systemBack();
    expect(await screen.findByRole('dialog', { name: 'Discard the hospital course?' })).toBeInTheDocument();
    expect(screen.getByTestId('where')).toHaveTextContent('/summary?open=discharge-summary');
    expect(screen.getByRole('textbox', { name: /Course in hospital/ })).toHaveValue('Stable.');
    await userEvent.click(screen.getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent(/^\/summary$/));
    expect(screen.queryAllByRole('dialog')).toHaveLength(0);
  });
});

// a summary-like screen: sheets opened by a tap (no URL change), one of them with a text field that asks before closing
function Screen() {
  const [allergy, setAllergy] = useState(false);
  const [text, setText] = useState('');
  const [ask, setAsk] = useState(false);
  const [menu, setMenu] = useState(false);
  const [plain, setPlain] = useState(false);
  const close = () => (text ? setAsk(true) : setAllergy(false));
  return (
    <>
      <p>Summary screen</p>
      <button type="button" onClick={() => setAllergy(true)}>
        Add allergy
      </button>
      <button type="button" onClick={() => setPlain(true)}>
        Start visit
      </button>
      <button type="button" onClick={() => setMenu(true)}>
        Menu
      </button>
      <Sheet open={allergy} onClose={close} title="Add allergy">
        <label>
          Reaction
          <input value={text} onChange={(e) => setText(e.target.value)} />
        </label>
      </Sheet>
      <Sheet open={ask} onClose={() => setAsk(false)} title="Discard this allergy?">
        <button
          type="button"
          onClick={() => {
            setAsk(false);
            setText('');
            setAllergy(false);
          }}
        >
          Discard
        </button>
      </Sheet>
      <Sheet open={plain} onClose={() => setPlain(false)} title="Start a visit">
        <p>Visit type</p>
      </Sheet>
      <Drawer open={menu} onClose={() => setMenu(false)} label="Menu">
        <p>Menu items</p>
      </Drawer>
    </>
  );
}

function renderTwoEntries() {
  window.history.replaceState({ idx: 0, key: 'a', usr: null }, '', '/patients');
  function Patients() {
    const navigate = useNavigate();
    return (
      <button type="button" onClick={() => navigate('/summary')}>
        Open chart
      </button>
    );
  }
  render(
    <BrowserRouter>
      <Routes>
        <Route path="patients" element={<Patients />} />
        <Route path="summary" element={<Screen />} />
      </Routes>
      <Where />
    </BrowserRouter>,
  );
}

describe('TASK-0051 part 2 #2: system Back closes the sheet on top first (no URL change)', () => {
  it('Start visit sheet: Back closes it and stays on the summary; the next Back leaves', async () => {
    renderTwoEntries();
    await userEvent.click(screen.getByRole('button', { name: 'Open chart' }));
    await userEvent.click(screen.getByRole('button', { name: 'Start visit' }));
    expect(screen.getByRole('dialog', { name: 'Start a visit' })).toBeInTheDocument();
    expect(overlayBackOpen()).toBe(true);
    await systemBack();
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Start a visit' })).not.toBeInTheDocument());
    expect(screen.getByTestId('where')).toHaveTextContent('/summary');
    expect(window.location.pathname).toBe('/summary');
    expect(window.history.state?.idx).toBe(1);
    expect(overlayBackOpen()).toBe(false);
    await systemBack();
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/patients'));
  });

  it('a sheet with typed text: Back asks (text kept); Back on the prompt = keep editing; Discard closes; next Back leaves', async () => {
    renderTwoEntries();
    await userEvent.click(screen.getByRole('button', { name: 'Open chart' }));
    await userEvent.click(screen.getByRole('button', { name: 'Add allergy' }));
    await userEvent.type(screen.getByLabelText('Reaction'), 'Rash');
    await systemBack();
    expect(await screen.findByRole('dialog', { name: 'Discard this allergy?' })).toBeInTheDocument();
    expect(screen.getByLabelText('Reaction')).toHaveValue('Rash');
    expect(screen.getByTestId('where')).toHaveTextContent('/summary');
    // Back on the prompt closes only the prompt
    await systemBack();
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Discard this allergy?' })).not.toBeInTheDocument());
    expect(screen.getByRole('dialog', { name: 'Add allergy' })).toBeInTheDocument();
    expect(screen.getByLabelText('Reaction')).toHaveValue('Rash');
    await systemBack();
    await userEvent.click(within(await screen.findByRole('dialog', { name: 'Discard this allergy?' })).getByRole('button', { name: 'Discard' }));
    expect(screen.queryAllByRole('dialog')).toHaveLength(0);
    expect(screen.getByTestId('where')).toHaveTextContent('/summary');
    await systemBack();
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/patients'));
  });

  it('the menu drawer closes on Back too', async () => {
    renderTwoEntries();
    await userEvent.click(screen.getByRole('button', { name: 'Open chart' }));
    await userEvent.click(screen.getByRole('button', { name: 'Menu' }));
    await systemBack();
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Menu' })).not.toBeInTheDocument());
    expect(screen.getByTestId('where')).toHaveTextContent('/summary');
  });

  it('a screen leave guard does not also ask while a sheet is on top (the sheet takes the Back)', async () => {
    window.history.replaceState({ idx: 0, key: 'a', usr: null }, '', '/list');
    const onBack = jest.fn();
    function Form() {
      const [open, setOpen] = useState(false);
      useLeaveGuard(true, { onBack });
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Pick a template
          </button>
          <Sheet open={open} onClose={() => setOpen(false)} title="Templates">
            <p>T</p>
          </Sheet>
        </>
      );
    }
    function List() {
      const navigate = useNavigate();
      return (
        <button type="button" onClick={() => navigate('/form')}>
          Write
        </button>
      );
    }
    render(
      <BrowserRouter>
        <Routes>
          <Route path="list" element={<List />} />
          <Route path="form" element={<Form />} />
        </Routes>
        <Where />
      </BrowserRouter>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Write' }));
    await userEvent.click(screen.getByRole('button', { name: 'Pick a template' }));
    await systemBack();
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Templates' })).not.toBeInTheDocument());
    expect(onBack).not.toHaveBeenCalled();
    expect(screen.getByTestId('where')).toHaveTextContent('/form');
    // with no sheet open, the guard asks as before
    await systemBack();
    await waitFor(() => expect(onBack).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId('where')).toHaveTextContent('/form');
  });

  it('a routed sheet (opened by ?open=) does not take the Back: the URL change closes it', async () => {
    window.history.replaceState({ idx: 0, key: 'a', usr: null }, '', '/summary');
    function Page() {
      const open = new URLSearchParams(useLocation().search).get('open');
      const navigate = useNavigate();
      return (
        <>
          <button type="button" onClick={() => navigate('/summary?open=x')}>
            Open
          </button>
          <Sheet open={Boolean(open)} routed onClose={() => navigate(-1)} title="Routed">
            <p>R</p>
          </Sheet>
        </>
      );
    }
    render(<BrowserRouter><Page /><Where /></BrowserRouter>);
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    expect(overlayBackOpen()).toBe(false);
    await systemBack();
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent(/^\/summary$/));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('native bridge: closes the registered top sheet first (same onClose), nothing else happens', async () => {
    renderTwoEntries();
    await userEvent.click(screen.getByRole('button', { name: 'Open chart' }));
    await userEvent.click(screen.getByRole('button', { name: 'Start visit' }));
    const back = jest.spyOn(window.history, 'back');
    let r: string | undefined;
    act(() => {
      r = handleNativeBack({ minimizeApp: jest.fn() }, '/');
    });
    expect(r).toBe('closed-overlay');
    expect(back).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog', { name: 'Start a visit' })).not.toBeInTheDocument();
    expect(closeTopOverlay()).toBe(false);
  });
});

describe('TASK-0051 part 2 #3: ?open=visit-summary when the active visit does not load', () => {
  beforeEach(() => {
    resetEarlyForTests();
    sheets.resetSheetPreloadForTests();
    (usePatient as jest.Mock).mockReturnValue({ patient: fakePatient, isLoading: false, error: null, patientUuid: PATIENT_UUID });
    mocked.useAllergies.mockReturnValue(tracked({ data: [] as never }));
    mocked.useCriticalResults.mockReturnValue(tracked({ data: [] }));
    mocked.usePatientFlags.mockReturnValue(tracked({ data: [] }));
    mocked.useActiveMedications.mockReturnValue(tracked({ data: { active: [], everRecorded: true } as never }));
    mocked.useLatestVitals.mockReturnValue(tracked({ data: { latest: {}, history: {} } as never }));
    mocked.useConditions.mockReturnValue(tracked({ data: { active: [], everRecorded: true } as never }));
  });

  it('the same sheet frame says what happened, with Try again (not busy); Try again shows the loading sheet again', async () => {
    const retry = jest.fn();
    mocked.useActiveVisit.mockReturnValue(tracked({ data: undefined as never, error: new Error('x') as never, retry }));
    render(
      fresh(
        <MemoryRouter initialEntries={[`/patient/${PATIENT_UUID}/summary?open=visit-summary`]}>
          <PatientSummary patientUuid={PATIENT_UUID} />
          <Where />
        </MemoryRouter>,
      ),
    );
    const dialog = await screen.findByRole('dialog', { name: 'Visit summary' });
    expect(within(dialog).getByTestId('sheet-failed')).toHaveTextContent("The visit didn't load. Try again.");
    expect(within(dialog).queryByTestId('sheet-skeleton')).not.toBeInTheDocument();
    expect(within(dialog).getByRole('region', { name: 'Visit summary' })).not.toHaveAttribute('aria-busy');
    // same frame as the skeleton and the real sheet: full, footer there but disabled
    expect(dialog.className).toMatch(/sheetFull/);
    expect(within(dialog).getByRole('button', { name: 'Share' })).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: 'Print or save PDF' })).toBeDisabled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Try again' }));
    expect(retry).toHaveBeenCalledTimes(1);
    expect(await within(screen.getByRole('dialog', { name: 'Visit summary' })).findByTestId('sheet-skeleton')).toBeInTheDocument();
    // Close still drops the link
    await userEvent.click(within(screen.getByRole('dialog', { name: 'Visit summary' })).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent(new RegExp(`/patient/${PATIENT_UUID}/summary$`)));
  });

  it('discharge summary: its own title in the error frame', async () => {
    mocked.useActiveVisit.mockReturnValue(tracked({ data: undefined as never, error: new Error('x') as never }));
    render(
      fresh(
        <MemoryRouter initialEntries={[`/patient/${PATIENT_UUID}/summary?open=discharge-summary`]}>
          <PatientSummary patientUuid={PATIENT_UUID} />
        </MemoryRouter>,
      ),
    );
    const dialog = await screen.findByRole('dialog', { name: 'Discharge summary' });
    expect(within(dialog).getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });
});

describe('TASK-0051 part 2 #4: "For the patient" hit area', () => {
  it('is a kit sm button (36 px pill) whose ::after makes the hit area 48 px tall; never narrower than 48 px', () => {
    render(<ForThePatientButton onClick={jest.fn()} />);
    const b = screen.getByRole('button', { name: /For the patient/ });
    expect(b.className).toMatch(/\bsm\b/);
    const scss = fs.readFileSync(path.join(__dirname, 'kit', 'kit.scss'), 'utf8');
    const sm = scss.slice(scss.indexOf('\n.sm {'), scss.indexOf('\n.lg {'));
    expect(sm).toMatch(/min-height: 36px;/);
    expect(sm).toMatch(/min-width: 48px;/);
    // 36 + 2 x 6 = 48
    expect(sm).toMatch(/&::after \{[^}]*position: absolute;[^}]*inset: -6px 0;/);
  });
});
