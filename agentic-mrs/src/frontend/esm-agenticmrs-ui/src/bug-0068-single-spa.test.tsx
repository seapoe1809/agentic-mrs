/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// BUG-0068 (reopened): the system back under the REAL single-spa router, as in the O3 app shell. single-spa patches
// window.addEventListener('popstate') and calls app listeners itself, so a capture-phase listener can't stop
// react-router. This file starts single-spa before React mounts, so the test can't pass the way the jsdom-only test did.
// Synthetic data only.
import React, { useState } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { registerApplication, start } from 'single-spa';
import { exitForm, exitFormTo, useLeaveGuard } from './hooks/useLeaveGuard';

beforeAll(() => {
  window.history.replaceState(null, '', '/summary');
  // one always-active app, like the O3 shell's apps
  registerApplication({
    name: 'test-app',
    app: async () => ({ bootstrap: async () => undefined, mount: async () => undefined, unmount: async () => undefined }),
    activeWhen: () => true,
  });
  start({ urlRerouteOnly: true });
});

function Probe() {
  const { pathname } = useLocation();
  return <output data-testid="location">{pathname}</output>;
}

function DemoForm() {
  const navigate = useNavigate();
  const [text, setText] = useState('');
  const [ask, setAsk] = useState(false);
  const guard = useLeaveGuard(Boolean(text.trim()), { onBack: () => setAsk(true) });
  return (
    <>
      <label>
        Note
        <input value={text} onChange={(e) => setText(e.target.value)} />
      </label>
      <button type="button" onClick={() => exitForm(navigate, '/list')}>
        Save
      </button>
      <button type="button" onClick={() => exitFormTo(navigate, '/list')}>
        Save and open list
      </button>
      {ask ? (
        <div role="dialog" aria-label="Discard this note?">
          <button
            type="button"
            onClick={() => {
              guard.stay();
              setAsk(false);
            }}
          >
            Keep editing
          </button>
          <button type="button" onClick={() => guard.leave(() => exitForm(navigate, '/list'))}>
            Discard
          </button>
        </div>
      ) : null}
    </>
  );
}

function Start() {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => navigate('/form')}>
      Write note
    </button>
  );
}

let unmount: () => void = () => undefined;
afterEach(async () => {
  unmount();
  await settle();
});

function renderApp() {
  ({ unmount } = render(
    <BrowserRouter>
      <Routes>
        <Route path="summary" element={<Start />} />
        <Route path="form" element={<DemoForm />} />
        <Route path="list" element={<p>Notes list</p>} />
      </Routes>
      <Probe />
    </BrowserRouter>,
  ));
}

// Real time, NOT inside act(): act() holds React renders until its scope ends, which would hide react-router
// unmounting the form between the Back and a restore (the exact failure seen live).
const settle = () => new Promise((r) => setTimeout(r, 80));
const back = () => window.history.back();
beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
});

async function openForm() {
  // each test starts on a fresh summary entry
  window.history.pushState(null, '', '/summary');
  await settle();
  renderApp();
  await userEvent.click(await screen.findByRole('button', { name: 'Write note' }));
  await settle();
  expect(screen.getByTestId('location')).toHaveTextContent('/form');
}

describe('BUG-0068 system back under single-spa (as in the O3 app)', () => {
  it('single-spa is really in charge of popstate here', () => {
    expect(typeof (window as unknown as { singleSpaNavigate?: unknown }).singleSpaNavigate).toBe('function');
  });

  it('typed text: Back is cancelled, the text, URL and history position stay, the sheet opens; Discard leaves', async () => {
    await openForm();
    const formIdx = window.history.state?.idx;
    const before = window.history.length;
    await userEvent.type(screen.getByLabelText('Note'), 'Dizzy on standing.');
    back();
    await settle();
    expect(await screen.findByRole('dialog', { name: 'Discard this note?' })).toBeInTheDocument();
    expect(screen.getByLabelText('Note')).toHaveValue('Dizzy on standing.');
    expect(screen.getByTestId('location')).toHaveTextContent('/form');
    expect(window.location.pathname).toBe('/form');
    expect(window.history.state?.idx).toBe(formIdx);
    expect(window.history.length).toBe(before);

    // Keep editing stays; the entry behind the form still has its own URL (a second Back asks again)
    await userEvent.click(screen.getByRole('button', { name: 'Keep editing' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    back();
    await settle();
    expect(await screen.findByRole('dialog', { name: 'Discard this note?' })).toBeInTheDocument();
    expect(screen.getByLabelText('Note')).toHaveValue('Dizzy on standing.');

    // Discard finishes the original Back: to the summary, not a pushed list
    await userEvent.click(screen.getByRole('button', { name: 'Discard' }));
    await settle();
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/summary'));
    expect(window.location.pathname).toBe('/summary');
    expect(window.history.state?.idx).toBe(formIdx - 1);
  });

  it('nothing typed: Back leaves at once', async () => {
    await openForm();
    back();
    await settle();
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/summary'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('Save (exitForm) with typed text goes back one step: no extra entry, no guard sheet', async () => {
    await openForm();
    const formIdx = window.history.state?.idx;
    await userEvent.type(screen.getByLabelText('Note'), 'Saved text.');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await settle();
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/summary'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    // the summary entry itself, not a new one pushed on top of the form
    expect(window.history.state?.idx).toBe(formIdx - 1);
  });

  it('BUG-0075: exitFormTo a screen other than the one before: back over the form, then that screen in its place', async () => {
    await openForm();
    const formIdx = window.history.state?.idx;
    await userEvent.click(screen.getByRole('button', { name: 'Save and open list' }));
    await settle();
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/list'));
    // the list took the form's index: the form entry is gone, Back goes to the summary
    expect(window.history.state?.idx).toBe(formIdx);
    back();
    await settle();
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/summary'));
  });
});
