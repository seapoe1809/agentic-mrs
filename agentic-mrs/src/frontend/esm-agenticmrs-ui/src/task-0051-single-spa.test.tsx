/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// TASK-0051 #2 under the REAL single-spa router (as in the O3 app shell; see bug-0068-single-spa.test.tsx for why the
// jsdom-only test is not enough): a form opened as the first entry (deep link / cold start) gets its parents under
// it, Back with typed text is cancelled by the leave guard (single-spa before-routing-event), Back with nothing typed
// goes up to the list, then the summary, then the patient list. Synthetic data only.
import React, { useState } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter, Route, Routes, useHref, useLocation } from 'react-router-dom';
import { registerApplication, start } from 'single-spa';
import { resetBackStackSeedForTests, resetHistoryTrailForTests, useColdStartBackStack, useHistoryTrail, useLeaveGuard } from './hooks/useLeaveGuard';

const P = '/patient/p1';

beforeAll(() => {
  window.history.replaceState(null, '', `${P}/notes/new`);
  registerApplication({
    name: 'test-app',
    app: async () => ({ bootstrap: async () => undefined, mount: async () => undefined, unmount: async () => undefined }),
    activeWhen: () => true,
  });
  start({ urlRerouteOnly: true });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
});

function Frame({ children }: { children: React.ReactNode }) {
  const { pathname, search, hash } = useLocation();
  useColdStartBackStack(pathname, search, hash, useHref('/'));
  useHistoryTrail(pathname, search);
  return <>{children}</>;
}

function Probe() {
  const { pathname } = useLocation();
  return <output data-testid="location">{pathname}</output>;
}

function Form() {
  const [text, setText] = useState('');
  const [ask, setAsk] = useState(false);
  const guard = useLeaveGuard(Boolean(text.trim()), { onBack: () => setAsk(true) });
  return (
    <>
      <label>
        Note
        <input value={text} onChange={(e) => setText(e.target.value)} />
      </label>
      {ask ? (
        <div role="dialog" aria-label="Discard this note?">
          <button type="button" onClick={() => guard.leave(() => undefined)}>
            Discard
          </button>
        </div>
      ) : null}
    </>
  );
}

const settle = () => new Promise((r) => setTimeout(r, 80));

let unmount: () => void = () => undefined;
afterEach(async () => {
  unmount();
  await settle();
});

function coldStart(url: string) {
  resetBackStackSeedForTests();
  resetHistoryTrailForTests();
  window.history.replaceState(null, '', url);
  ({ unmount } = render(
    <BrowserRouter>
      <Frame>
        <Routes>
          <Route path="patients" element={<p>Patient list</p>} />
          <Route path="patient/:id/summary" element={<p>Summary</p>} />
          <Route path="patient/:id/notes" element={<p>Notes list</p>} />
          <Route path="patient/:id/notes/new" element={<Form />} />
        </Routes>
      </Frame>
      <Probe />
    </BrowserRouter>,
  ));
}

describe('TASK-0051 cold-start Back under single-spa', () => {
  it('single-spa is in charge of popstate here', () => {
    expect(typeof (window as unknown as { singleSpaNavigate?: unknown }).singleSpaNavigate).toBe('function');
  });

  it('typed text: Back is cancelled and asks, text kept; Discard goes up to the notes list, not out of the app', async () => {
    coldStart(`${P}/notes/new`);
    await settle();
    expect(window.history.state?.idx).toBe(3);
    await userEvent.type(screen.getByLabelText('Note'), 'Dizzy on standing.');
    window.history.back();
    await settle();
    expect(await screen.findByRole('dialog', { name: 'Discard this note?' })).toBeInTheDocument();
    expect(screen.getByLabelText('Note')).toHaveValue('Dizzy on standing.');
    expect(window.location.pathname).toBe(`${P}/notes/new`);
    expect(window.history.state?.idx).toBe(3);
    await userEvent.click(screen.getByRole('button', { name: 'Discard' }));
    await settle();
    expect(await screen.findByText('Notes list')).toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent(`${P}/notes`);
  });

  it('nothing typed: Back walks up notes list -> summary -> patient list', async () => {
    coldStart(`${P}/notes/new`);
    await settle();
    window.history.back();
    await settle();
    expect(await screen.findByText('Notes list')).toBeInTheDocument();
    window.history.back();
    await settle();
    expect(await screen.findByText('Summary')).toBeInTheDocument();
    window.history.back();
    await settle();
    expect(await screen.findByText('Patient list')).toBeInTheDocument();
    expect(window.history.state?.idx).toBe(0);
  });
});
