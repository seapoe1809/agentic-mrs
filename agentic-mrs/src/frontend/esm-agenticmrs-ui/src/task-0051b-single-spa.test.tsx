/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// TASK-0051 part 2 #2 under the REAL single-spa router (as in the O3 app shell; see bug-0068-single-spa.test.tsx for
// why the jsdom-only test is not enough): system Back with a sheet opened by a tap (no URL change) closes that sheet
// and stays on the screen (single-spa before-routing-event + cancelNavigation, then the history is put back); a sheet
// with typed text asks; Back on the prompt keeps editing; the next Back after closing leaves as usual. Also a
// URL-opened sheet with a leave guard (the discharge summary pattern). Synthetic data only.
import React, { useState } from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { registerApplication, start } from 'single-spa';
import { Sheet } from './kit/overlays.component';
import { overlayBackOpen, resetBackClosersForTests, useLeaveGuard } from './hooks/useLeaveGuard';

beforeAll(() => {
  window.history.replaceState(null, '', '/patients');
  registerApplication({
    name: 'test-app',
    app: async () => ({ bootstrap: async () => undefined, mount: async () => undefined, unmount: async () => undefined }),
    activeWhen: () => true,
  });
  start({ urlRerouteOnly: true });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
});

const settle = () => new Promise((r) => setTimeout(r, 100));

function Probe() {
  const { pathname, search } = useLocation();
  return <output data-testid="location">{pathname + search}</output>;
}

function Patients() {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => navigate('/summary')}>
      Open chart
    </button>
  );
}

function Summary() {
  const navigate = useNavigate();
  const open = new URLSearchParams(useLocation().search).get('open');
  const [visit, setVisit] = useState(false);
  const [allergy, setAllergy] = useState(false);
  const [reaction, setReaction] = useState('');
  const [ask, setAsk] = useState(false);
  return (
    <>
      <p>Summary</p>
      <button type="button" onClick={() => setVisit(true)}>
        Start visit
      </button>
      <button type="button" onClick={() => setAllergy(true)}>
        Add allergy
      </button>
      <button type="button" onClick={() => navigate('/summary?open=discharge-summary')}>
        Discharge summary
      </button>
      <Sheet open={visit} onClose={() => setVisit(false)} title="Start a visit">
        <p>Visit type</p>
      </Sheet>
      <Sheet open={allergy} onClose={() => (reaction ? setAsk(true) : setAllergy(false))} title="Add allergy">
        <label>
          Reaction
          <input value={reaction} onChange={(e) => setReaction(e.target.value)} />
        </label>
      </Sheet>
      <Sheet open={ask} onClose={() => setAsk(false)} title="Discard this allergy?">
        <button
          type="button"
          onClick={() => {
            setAsk(false);
            setReaction('');
            setAllergy(false);
          }}
        >
          Discard
        </button>
      </Sheet>
      {open ? <Discharge onClose={() => navigate(-1)} /> : null}
    </>
  );
}

/** The discharge summary's pattern (chart/visit-summary.component.tsx): routed sheet + leave guard + Discard sheet. */
function Discharge({ onClose }: { onClose: () => void }) {
  const [course, setCourse] = useState('');
  const [ask, setAsk] = useState(false);
  const guard = useLeaveGuard(Boolean(course.trim()), { onBack: () => setAsk(true) });
  return (
    <>
      <Sheet open routed onClose={() => (course.trim() ? setAsk(true) : onClose())} title="Discharge summary">
        <label>
          Course in hospital
          <textarea value={course} onChange={(e) => setCourse(e.target.value)} />
        </label>
      </Sheet>
      <Sheet
        open={ask}
        onClose={() => {
          guard.stay();
          setAsk(false);
        }}
        title="Discard the hospital course?"
      >
        <button
          type="button"
          onClick={() => {
            setAsk(false);
            guard.leave(onClose);
          }}
        >
          Discard
        </button>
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

async function onSummary() {
  window.history.replaceState({ idx: 0, key: 'a', usr: null }, '', '/patients');
  ({ unmount } = render(
    <BrowserRouter>
      <Routes>
        <Route path="patients" element={<Patients />} />
        <Route path="summary" element={<Summary />} />
      </Routes>
      <Probe />
    </BrowserRouter>,
  ));
  await userEvent.click(screen.getByRole('button', { name: 'Open chart' }));
  await settle();
  expect(screen.getByTestId('location')).toHaveTextContent('/summary');
  expect(window.history.state?.idx).toBe(1);
}

describe('TASK-0051 part 2: system Back closes the top sheet, under single-spa', () => {
  it('single-spa is in charge of popstate here', () => {
    expect(typeof (window as unknown as { singleSpaNavigate?: unknown }).singleSpaNavigate).toBe('function');
    expect(window.history.pushState).not.toBe(History.prototype.pushState);
  });

  it('Start visit sheet: Back closes it, the summary and its history entry stay; the next Back goes to the patient list', async () => {
    await onSummary();
    await userEvent.click(screen.getByRole('button', { name: 'Start visit' }));
    expect(overlayBackOpen()).toBe(true);
    window.history.back();
    await settle();
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Start a visit' })).not.toBeInTheDocument());
    expect(window.location.pathname).toBe('/summary');
    expect(window.history.state?.idx).toBe(1);
    expect(screen.getByText('Summary')).toBeInTheDocument();
    window.history.back();
    await settle();
    expect(await screen.findByRole('button', { name: 'Open chart' })).toBeInTheDocument();
    expect(window.location.pathname).toBe('/patients');
  });

  it('Add allergy with typed text: Back asks, text kept; Back on the prompt keeps editing; Discard closes; then Back leaves', async () => {
    await onSummary();
    await userEvent.click(screen.getByRole('button', { name: 'Add allergy' }));
    await userEvent.type(screen.getByLabelText('Reaction'), 'Rash');
    window.history.back();
    await settle();
    expect(await screen.findByRole('dialog', { name: 'Discard this allergy?' })).toBeInTheDocument();
    expect(screen.getByLabelText('Reaction')).toHaveValue('Rash');
    expect(window.location.pathname).toBe('/summary');
    expect(window.history.state?.idx).toBe(1);
    window.history.back();
    await settle();
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Discard this allergy?' })).not.toBeInTheDocument());
    expect(screen.getByRole('dialog', { name: 'Add allergy' })).toBeInTheDocument();
    expect(screen.getByLabelText('Reaction')).toHaveValue('Rash');
    window.history.back();
    await settle();
    await userEvent.click(within(await screen.findByRole('dialog', { name: 'Discard this allergy?' })).getByRole('button', { name: 'Discard' }));
    await settle();
    expect(screen.queryAllByRole('dialog')).toHaveLength(0);
    expect(window.location.pathname).toBe('/summary');
    window.history.back();
    await settle();
    expect(await screen.findByRole('button', { name: 'Open chart' })).toBeInTheDocument();
  });

  it('URL-opened discharge summary with typed course: Back asks (URL and text kept); Discard finishes the Back', async () => {
    await onSummary();
    await userEvent.click(screen.getByRole('button', { name: 'Discharge summary' }));
    await settle();
    expect(window.location.search).toBe('?open=discharge-summary');
    await userEvent.type(screen.getByLabelText('Course in hospital'), 'Stable.');
    window.history.back();
    await settle();
    expect(await screen.findByRole('dialog', { name: 'Discard the hospital course?' })).toBeInTheDocument();
    expect(window.location.search).toBe('?open=discharge-summary');
    expect(window.history.state?.idx).toBe(2);
    expect(screen.getByLabelText('Course in hospital')).toHaveValue('Stable.');
    await userEvent.click(screen.getByRole('button', { name: 'Discard' }));
    await settle();
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(/^\/summary$/));
    expect(screen.queryAllByRole('dialog')).toHaveLength(0);
    expect(window.history.state?.idx).toBe(1);
  });

  it('URL-opened sheet, nothing typed: Back just drops the query (not taken by the sheet)', async () => {
    await onSummary();
    await userEvent.click(screen.getByRole('button', { name: 'Discharge summary' }));
    await settle();
    expect(overlayBackOpen()).toBe(false);
    window.history.back();
    await settle();
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(/^\/summary$/));
    expect(screen.queryAllByRole('dialog')).toHaveLength(0);
  });
});
