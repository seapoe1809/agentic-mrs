/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// BUG-0120, BUG-0121, BUG-0122, BUG-0130: follow-ups of the BUG-0103 "Sign in again" sheet. Synthetic data only.
import React from 'react';
import { act, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { getSessionStore, openmrsFetch, refetchCurrentUser, setSessionLocation, useConfig } from '@openmrs/esm-framework';
import { renderInApp } from './test-utils/render';
import { testConfig, tracked } from './test-utils/fixtures';
import { showToast } from './kit/overlays.component';
import ReauthSheet from './components/reauth-sheet.component';
import { requestSignIn } from './utils/reauth';
import { resetSessionMemoryForTests } from './utils/session-memory';
import { useClientUuid, withoutSessionContext } from './hooks/useClientUuid';
import AllergySheet from './patient-summary/allergy-sheet.component';
import type { AllergyItem } from './resources/patient-summary.resource';
import { ClientUuidError } from './utils/client-uuid';

jest.mock('./kit/overlays.component', () => ({ ...jest.requireActual('./kit/overlays.component'), showToast: jest.fn() }));

const OPD = { uuid: '00000000-0000-4000-8000-00000000c0d1', display: 'Test Outpatient' };
const WARD = { uuid: '00000000-0000-4000-8000-00000000c0d2', display: 'Test Ward' };
const toast = showToast as jest.Mock;
const fetchMock = openmrsFetch as jest.Mock;
const setLoc = setSessionLocation as unknown as jest.Mock;
type Store = { setState: (s: unknown, replace?: boolean) => void };
const store = () => (getSessionStore as unknown as () => Store)();
const signedInAs = (userUuid: string, location = OPD) =>
  store().setState({ loaded: true, session: { authenticated: true, sessionId: 's', user: { uuid: userUuid }, sessionLocation: location } }, true);
const settle = () => act(() => new Promise((r) => setTimeout(r, 30)));

beforeEach(() => {
  toast.mockReset();
  fetchMock.mockReset();
  setLoc.mockReset();
  setLoc.mockResolvedValue(undefined);
  (refetchCurrentUser as jest.Mock).mockReset();
  (useConfig as jest.Mock).mockReturnValue(testConfig());
  resetSessionMemoryForTests();
  store().setState({ loaded: false, session: null }, true);
  window.history.pushState({}, '', '/openmrs/spa/agenticmrs/patient/p1/notes/new');
});
afterEach(() => {
  window.history.pushState({}, '', '/');
});

/** The new server session after the sheet's sign-in starts at another location (as live: Inpatient Ward). */
const serverSignsInAs = (userUuid: string) =>
  (refetchCurrentUser as jest.Mock).mockImplementation(async () => {
    const state = { loaded: true, session: { authenticated: true, sessionId: 's2', user: { uuid: userUuid }, sessionLocation: WARD } };
    store().setState(state, true);
    return state;
  });

async function signInThroughSheet() {
  await userEvent.type(await screen.findByLabelText('Username'), 'clerk-test');
  await userEvent.type(screen.getByLabelText('Password'), 'secret-test');
  await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
}

// ------------------------------------------------------------------------------------------- BUG-0121 / BUG-0130
describe('BUG-0121 / BUG-0130: "Sign in again" keeps the work location', () => {
  it('same user: the earlier location is set again on the new session before the sheet closes; "Tap Save again"', async () => {
    signedInAs('u1');
    serverSignsInAs('u1');
    renderInApp(<ReauthSheet />, '/patient/p1/notes/new');
    act(() => requestSignIn('save'));
    await signInThroughSheet();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(setLoc).toHaveBeenCalledTimes(1);
    expect(setLoc.mock.calls[0][0]).toBe(OPD.uuid);
    // set before the toast (the sheet's retry then runs at the old location)
    expect(setLoc.mock.invocationCallOrder[0]).toBeLessThan(toast.mock.invocationCallOrder[0]);
    expect(toast).toHaveBeenCalledWith('Signed in. Tap Save again. It is sent once, so it will not be saved twice.', 'success', 6000);
    expect(screen.getByTestId('location')).toHaveTextContent('/patient/p1/notes/new'); // nothing navigated
  });

  it('the new session already has that location: nothing more is sent', async () => {
    signedInAs('u1', WARD);
    serverSignsInAs('u1');
    renderInApp(<ReauthSheet />, '/today');
    act(() => requestSignIn('session'));
    await signInThroughSheet();
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Signed in. You can carry on.', 'success', 6000));
    expect(setLoc).not.toHaveBeenCalled();
  });

  it('another user signs in: not switched silently; the sheet asks where they work (earlier location named), one tap sets it', async () => {
    signedInAs('u1');
    serverSignsInAs('u2');
    fetchMock.mockImplementation(async (url: string) =>
      url.includes('/Location?')
        ? { data: { resourceType: 'Bundle', total: 2, entry: [{ resource: { id: OPD.uuid, name: OPD.display } }, { resource: { id: WARD.uuid, name: WARD.display } }] } }
        : { data: {} },
    );
    renderInApp(<ReauthSheet />, '/patient/p1/summary');
    act(() => requestSignIn('save'));
    await signInThroughSheet();
    const dialog = await screen.findByRole('dialog', { name: 'Where are you working?' });
    expect(within(dialog).getByText('Signed in. Choose where you are working. Before, it was Test Outpatient.')).toBeInTheDocument();
    expect(setLoc).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();
    await userEvent.click(await within(dialog).findByRole('button', { name: /Test Outpatient/ }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(setLoc.mock.calls[0][0]).toBe(OPD.uuid);
    expect(toast).toHaveBeenCalledWith('Signed in. Tap Save again. It is sent once, so it will not be saved twice.', 'success', 6000);
  });

  it('the server refuses the earlier location: the location step, never a silent switch; "Not now" says so', async () => {
    signedInAs('u1');
    serverSignsInAs('u1');
    setLoc.mockRejectedValueOnce(Object.assign(new Error('refused'), { response: { status: 400 } }));
    fetchMock.mockImplementation(async () => ({ data: { resourceType: 'Bundle', total: 0, entry: [] } }));
    renderInApp(<ReauthSheet />, '/queue');
    act(() => requestSignIn('session'));
    await signInThroughSheet();
    const dialog = await screen.findByRole('dialog', { name: 'Where are you working?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Not now' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(toast).toHaveBeenCalledWith('Signed in, but no work location was chosen. Check it on More before you save.', 'warning', 8000);
  });

  it('wrong password: no location call, the sheet stays', async () => {
    signedInAs('u1');
    (refetchCurrentUser as jest.Mock).mockResolvedValue({ loaded: true, session: { authenticated: false } });
    renderInApp(<ReauthSheet />, '/today');
    act(() => requestSignIn('save'));
    await signInThroughSheet();
    expect(await screen.findByText('Username or password is wrong. Try again.')).toBeInTheDocument();
    expect(setLoc).not.toHaveBeenCalled();
  });
});

describe('BUG-0121: the session location is not an "edit" of a retried save', () => {
  it('a retry whose body differs only in the session location is not edited; a typed change still is', () => {
    const { result } = renderHook(() => useClientUuid('p1'));
    const body = { patient: 'p1', location: OPD.uuid, obs: [{ value: 'Assessment text' }] };
    expect(result.current[2].editedSinceFirstTry(body)).toBe(false);
    expect(result.current[2].editedSinceFirstTry({ ...body, location: WARD.uuid })).toBe(false);
    expect(result.current[2].editedSinceFirstTry({ ...body, location: WARD.uuid, obs: [{ value: 'Assessment text, edited' }] })).toBe(true);
    expect(withoutSessionContext({ a: 1, location: 'x', locationUuid: 'y' })).toEqual({ a: 1 });
    expect(withoutSessionContext([1, 2])).toEqual([1, 2]);
  });
});

// ------------------------------------------------------------------------------------------------- BUG-0122
describe('BUG-0122: no sign-in at all when the app opens = the sign-in page, not "Sign in again"', () => {
  it('a 401 before any sign-in in this page load goes to the app\'s sign-in page, returning here after it', async () => {
    store().setState({ loaded: true, session: { authenticated: false, sessionId: '' } }, true);
    window.history.pushState({}, '', '/openmrs/spa/agenticmrs/patient/p1/summary');
    renderInApp(<ReauthSheet />, '/patient/p1/summary');
    act(() => {
      requestSignIn('session');
      requestSignIn('session');
    });
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/login?returnToUrl='));
    expect(decodeURIComponent(screen.getByTestId('location').textContent!.split('returnToUrl=')[1])).toBe('/openmrs/spa/agenticmrs/patient/p1/summary');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByText(/What you entered is kept/)).not.toBeInTheDocument();
  });

  it('signed in earlier in this page load (the session ended while in use): "Sign in again" over the screen, as before', async () => {
    signedInAs('u1');
    store().setState({ loaded: true, session: { authenticated: false, sessionId: '' } }, true); // ended since
    renderInApp(<ReauthSheet />, '/today');
    act(() => requestSignIn('session'));
    expect(await screen.findByRole('dialog', { name: 'Sign in again' })).toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent(/^\/today$/);
  });

  it('a save that needs a sign-in always asks in place (its entries are on screen)', async () => {
    renderInApp(<ReauthSheet />, '/patient/p1/notes/new');
    act(() => requestSignIn('save'));
    expect(await screen.findByRole('dialog', { name: 'Sign in again to save' })).toBeInTheDocument();
    await settle();
    expect(screen.getByTestId('location')).toHaveTextContent('/patient/p1/notes/new');
  });
});

// ------------------------------------------------------------------------------------------------- BUG-0120
describe('BUG-0120: Add allergy after "Sign in again to save" does not call its own first save a duplicate', () => {
  const MINE = '00000000-0000-4000-8000-0000000000a1';
  const allergens = tracked({ data: [{ uuid: 'a2', display: 'Test-peanut', type: 'FOOD' as const }] });
  const reactions = tracked({ data: [{ uuid: 'r1', display: 'Rash' }] });
  const peanut = (id: string): AllergyItem => ({ id, allergen: 'Test-peanut', reactions: [], severity: 'mild', highCriticality: false });
  const settled = async () => waitFor(() => expect(document.activeElement?.getAttribute('role')).toBe('dialog'));

  it('first save unknown (401), list revalidated with this sheet\'s own record: no "already recorded", Save enabled, tap sends again', async () => {
    const onSave = jest.fn().mockRejectedValueOnce(new ClientUuidError('not-saved', false, true)).mockResolvedValueOnce(undefined);
    const props = { open: true, onClose: jest.fn(), online: true, allergens, reactions, onSave, pendingUuid: MINE };
    const { rerender } = render(<AllergySheet {...props} existing={[]} />);
    await settled();
    const dialog = screen.getByRole('dialog', { name: 'Add allergy' });
    await userEvent.type(within(dialog).getByLabelText('Search allergens'), 'peanut');
    await userEvent.click(within(dialog).getByRole('radio', { name: /Test-peanut/ }));
    await userEvent.click(within(dialog).getByRole('radio', { name: 'Mild' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    // after the sign-in every read is revalidated: the list now holds the allergy this sheet posted (same uuid)
    rerender(<AllergySheet {...props} existing={[peanut(MINE)]} />);
    expect(within(dialog).queryByText('Test-peanut is already recorded for this patient.')).not.toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeEnabled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(onSave).toHaveBeenCalledTimes(2);
  });

  it('another record of the same allergen (not this sheet\'s uuid) still blocks Save, as before', async () => {
    render(<AllergySheet open onClose={jest.fn()} online allergens={allergens} reactions={reactions} onSave={jest.fn()} pendingUuid={MINE} existing={[peanut('someone-else')]} />);
    await settled();
    const dialog = screen.getByRole('dialog', { name: 'Add allergy' });
    await userEvent.type(within(dialog).getByLabelText('Search allergens'), 'peanut');
    await userEvent.click(within(dialog).getByRole('radio', { name: /Test-peanut/ }));
    expect(within(dialog).getByText('Test-peanut is already recorded for this patient.')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeDisabled();
  });
});
