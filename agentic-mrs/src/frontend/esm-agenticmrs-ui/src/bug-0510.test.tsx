/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// BUG-0510 in a plain page (no single-spa), as in bug-0068.test.tsx. A page that is the first one of the tab: Back
// closes what is open, also while it saves; with nothing open it leaves. Generated data only.
import React, { useState } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter, Route, Routes, useHref, useLocation, useNavigate } from 'react-router-dom';
import { Sheet } from './kit/overlays.component';
import {
  exitForm,
  goUpTo,
  pagesBehind,
  resetBackClosersForTests,
  resetBackStackSeedForTests,
  resetHistoryTrailForTests,
  useColdStartBackStack,
  useHistoryTrail,
} from './hooks/useLeaveGuard';
import { handleNativeBack } from './shell/native-back';

const settle = (ms = 120) => new Promise((r) => setTimeout(r, ms));
beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
});

function Frame() {
  const { pathname, search, hash } = useLocation();
  useColdStartBackStack(pathname, search, hash, useHref('/'));
  useHistoryTrail(pathname, search);
  return <output data-testid="where">{pathname + search}</output>;
}
function Page() {
  const navigate = useNavigate();
  const [menu, setMenu] = useState(false);
  const [rx, setRx] = useState(false);
  const [ask, setAsk] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setMenu(true)}>Menu</button>
      <button type="button" onClick={() => setRx(true)}>Prescription</button>
      <button type="button" onClick={() => navigate('/form')}>Form</button>
      <button type="button" onClick={() => navigate('/dispensing?tab=paused', { replace: true })}>Tab</button>
      <Sheet open={menu} onClose={() => setMenu(false)} title="Menu">
        <button type="button" onClick={() => navigate('/form')}>To form</button>
      </Sheet>
      <Sheet open={rx} onClose={() => setRx(false)} title="Rx">
        <button type="button" onClick={() => setAsk(true)}>Ask</button>
      </Sheet>
      <Sheet open={ask} onClose={() => setAsk(false)} title="Ask?">x</Sheet>
    </>
  );
}
function Form() {
  const navigate = useNavigate();
  const [pick, setPick] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setPick(true)}>Pick</button>
      <button type="button" onClick={() => exitForm(navigate, '/dispensing')}>Done</button>
      <button type="button" onClick={() => goUpTo(navigate, '/dispensing')}>Up</button>
      <Sheet open={pick} onClose={() => setPick(false)} title="Pick one">x</Sheet>
    </>
  );
}
let unmount: () => void = () => undefined;
const first = async (path = '/dispensing') => {
  resetBackClosersForTests();
  resetHistoryTrailForTests();
  resetBackStackSeedForTests();
  window.history.pushState({ outside: true }, '', '/outside');
  window.history.pushState(null, '', path);
  ({ unmount } = render(
    <BrowserRouter>
      <Routes>
        <Route path="dispensing" element={<Page />} />
        <Route path="form" element={<Form />} />
        <Route path="outside" element={<p>Outside</p>} />
      </Routes>
      <Frame />
    </BrowserRouter>,
  ));
  await settle(20);
};
const tap = async (name: string) => {
  await userEvent.click(screen.getByRole('button', { name }));
  await settle(30);
};
const back = async () => {
  window.history.back();
  await settle();
};
const dialogs = () => screen.queryAllByRole('dialog').map((d) => d.getAttribute('aria-labelledby')).length;
const where = () => window.location.pathname + window.location.search;
afterEach(() => unmount());

describe('BUG-0510: the first page of the tab', () => {
  it('Back closes the sheet and the page stays; the next Back leaves', async () => {
    await first();
    await tap('Prescription');
    await back();
    await waitFor(() => expect(dialogs()).toBe(0));
    expect(where()).toBe('/dispensing');
    expect(pagesBehind()).toBe(0);
    await back();
    expect(where()).toBe('/outside');
  });
  it('one Back per sheet, top first; a second quick Back never leaves the app', async () => {
    await first();
    await tap('Prescription');
    await tap('Ask');
    expect(dialogs()).toBe(2);
    await back();
    await waitFor(() => expect(dialogs()).toBe(1));
    window.history.back();
    window.history.back();
    await settle(300);
    expect(where()).toBe('/dispensing');
    expect(screen.getByRole('button', { name: 'Menu' })).toBeInTheDocument();
  });
  it('nothing was opened: Back leaves at once, nothing is added', async () => {
    await first();
    expect(window.history.state?.amrsFloor).toBeUndefined();
    expect(window.history.state?.idx ?? 0).toBe(0);
    await back();
    expect(where()).toBe('/outside');
  });
  it('the address changed since (a tab in the query): the sheet still closes; then Back leaves in one', async () => {
    await first();
    await tap('Menu');
    await back();
    await tap('Tab');
    await tap('Prescription');
    await back();
    await waitFor(() => expect(dialogs()).toBe(0));
    expect(where()).toBe('/dispensing?tab=paused');
    expect(screen.getByTestId('where')).toHaveTextContent('/dispensing?tab=paused');
    await back();
    expect(where()).toBe('/outside');
  });
  it('from the menu to another page: Back comes back to the page, the next one leaves', async () => {
    await first();
    await tap('Menu');
    await tap('To form');
    expect(pagesBehind()).toBe(1);
    await back();
    expect(where()).toBe('/dispensing');
    await back();
    expect(where()).toBe('/outside');
  });
  it.each(['Done', 'Up'])('a form opened first, a sheet used in it, then %s: its list, not the form again and not out of the app', async (how) => {
    await first('/form');
    await tap('Pick');
    await back();
    await waitFor(() => expect(dialogs()).toBe(0));
    await tap(how);
    await settle();
    expect(where()).toBe('/dispensing');
    await back();
    expect(where()).toBe('/outside');
  });
  it('the same tab after a reload: the sheet still closes', async () => {
    await first();
    await tap('Menu');
    await back();
    unmount();
    resetBackClosersForTests();
    const flag = window.sessionStorage.getItem('amrs-back-floor');
    resetBackStackSeedForTests();
    window.sessionStorage.setItem('amrs-back-floor', flag!);
    ({ unmount } = render(
      <BrowserRouter>
        <Routes>
          <Route path="dispensing" element={<Page />} />
        </Routes>
        <Frame />
      </BrowserRouter>,
    ));
    await settle(20);
    expect(pagesBehind()).toBe(0);
    await tap('Prescription');
    await back();
    await waitFor(() => expect(dialogs()).toBe(0));
    expect(where()).toBe('/dispensing');
  });
  it('the Android wrapper: the sheet first, then the app goes to the background, with no step in between', async () => {
    await first();
    await tap('Prescription');
    const minimizeApp = jest.fn();
    expect(handleNativeBack({ minimizeApp }, '')).toBe('closed-overlay');
    await waitFor(() => expect(dialogs()).toBe(0));
    expect(handleNativeBack({ minimizeApp }, '')).toBe('exit');
    expect(minimizeApp).toHaveBeenCalledTimes(1);
    expect(where()).toBe('/dispensing');
  });
});
