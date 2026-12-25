/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * BUG-0385: a credentialing upload refused with 401 (nginx `{"error":"unauthenticated"}` or the module's
 * agenticmrs.session.revoked) showed the save wording ("Tap Save again … could not check whether your last save
 * reached the server"). An upload refused with 401 is known NOT stored and the file has to be picked again, so it has
 * its own words; real saves keep theirs. Synthetic data only.
 */
import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { openmrsFetch, refetchCurrentUser } from '@openmrs/esm-framework';
import { showToast } from './kit/overlays.component';
import ReauthSheet from './components/reauth-sheet.component';
import { type SignInReason, onSignInRequested, requestSignIn } from './utils/reauth';
import { CredError, extractCredential, saveReference, uploadDocument } from './resources/credentialing.resource';
import { issueText } from './credentialing/shared.component';

jest.mock('./kit/overlays.component', () => ({ ...jest.requireActual('./kit/overlays.component'), showToast: jest.fn() }));

const fetchMock = openmrsFetch as jest.Mock;
const toast = showToast as jest.Mock;
const t = (_k: string, d: string) => d;

const UPLOAD_TITLE = 'Sign in again to upload';
const UPLOAD_BODY = "Your sign-in ended, so the file wasn't uploaded. Sign in, then pick the file again.";
const UPLOAD_BODY_REVOKED = "You were signed out, so the file wasn't uploaded. Sign in, then pick the file again.";
const UPLOAD_DONE = 'Signed in. Pick the file again to upload it.';
const SAVE_BODY =
  'Your sign-in ended, so the app could not check whether your last save reached the server. Sign in, then tap Save again. Your entries are kept.';

beforeEach(() => {
  toast.mockReset();
  fetchMock.mockReset();
  (refetchCurrentUser as jest.Mock).mockReset();
  window.history.pushState({}, '', '/openmrs/spa/agenticmrs/settings/credentialing/prov-0002');
});
afterEach(() => window.history.pushState({}, '', '/'));

describe('BUG-0385: the sign-in sheet after an upload got 401', () => {
  it('gateway 401 (guard asks "session", then the upload asks "upload"): upload title and body, no Save wording', async () => {
    render(<ReauthSheet />);
    act(() => {
      requestSignIn('session');
      requestSignIn('upload');
    });
    expect(await screen.findByRole('dialog', { name: UPLOAD_TITLE })).toBeInTheDocument();
    expect(screen.getByText(UPLOAD_BODY)).toBeInTheDocument();
    expect(screen.queryByText(SAVE_BODY)).not.toBeInTheDocument();
    expect(screen.queryByText(/tap Save/i)).not.toBeInTheDocument();
  });

  it('a revoked session then the upload: "You were signed out, so the file wasn\'t uploaded …"', async () => {
    render(<ReauthSheet />);
    act(() => {
      requestSignIn('revoked');
      requestSignIn('upload');
    });
    expect(await screen.findByRole('dialog', { name: UPLOAD_TITLE })).toBeInTheDocument();
    expect(screen.getByText(UPLOAD_BODY_REVOKED)).toBeInTheDocument();
  });

  it('signed in after an upload: the toast says pick the file again (not "Tap Save again")', async () => {
    (refetchCurrentUser as jest.Mock).mockResolvedValue({ session: { authenticated: true } });
    render(<ReauthSheet />);
    act(() => requestSignIn('upload'));
    await userEvent.type(await screen.findByLabelText('Username'), 'admin-test');
    await userEvent.type(screen.getByLabelText('Password'), 'secret-test');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(toast).toHaveBeenCalledWith(UPLOAD_DONE, 'success', 6000);
    expect(toast).not.toHaveBeenCalledWith(expect.stringContaining('Tap Save again'), expect.anything(), expect.anything());
  });

  it('"Not now" quiet time does not hide an upload\'s sheet (the user tapped Upload)', async () => {
    render(<ReauthSheet />);
    act(() => requestSignIn('session'));
    await userEvent.click(await screen.findByRole('button', { name: 'Not now' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    act(() => requestSignIn('upload'));
    expect(await screen.findByRole('dialog', { name: UPLOAD_TITLE })).toBeInTheDocument();
  });

  it('real saves keep the save wording, and a save wins over an upload while the sheet is open', async () => {
    render(<ReauthSheet />);
    act(() => requestSignIn('save'));
    expect(await screen.findByRole('dialog', { name: 'Sign in again to save' })).toBeInTheDocument();
    expect(screen.getByText(SAVE_BODY)).toBeInTheDocument();
    act(() => requestSignIn('upload'));
    expect(screen.getByRole('dialog', { name: 'Sign in again to save' })).toBeInTheDocument();
  });
});

describe('BUG-0385: the credentialing resource asks with the right reason', () => {
  const reasons: Array<SignInReason> = [];
  let off: () => void;
  beforeEach(() => {
    reasons.length = 0;
    off = onSignInRequested((r) => reasons.push(r));
  });
  afterEach(() => off());
  const unauth = () => Object.assign(new Error('401'), { response: { status: 401 }, responseBody: { error: 'unauthenticated' } });

  it('uploadDocument 401: asks "upload"; the error says the file was not uploaded (toast text matches the sheet)', async () => {
    fetchMock.mockRejectedValue(unauth());
    const err = await uploadDocument({ provider: 'prov-0002', file: new Blob(['x'], { type: 'application/pdf' }), owner: { kind: 'reference', uuid: 'ref-1' } }).catch(
      (e) => e,
    );
    expect(reasons).toEqual(['upload']);
    expect(err).toBeInstanceOf(CredError);
    expect((err as CredError).kind).toBe('signIn');
    const code = (err as CredError).issues[0]?.code;
    expect(code).toBe('uploadSignIn');
    // staff-detail's letter toast = issueText of the first issue
    expect(issueText({ code }, t)).toBe(UPLOAD_BODY);
  });

  it('a real save 401 still asks "save"', async () => {
    fetchMock.mockRejectedValue(unauth());
    const err = await saveReference({ status: 'received' }, 'ref-1').catch((e) => e);
    expect(reasons).toEqual(['save']);
    expect((err as CredError).kind).toBe('signIn');
  });

  it('credential-extract 401: the picked file is still attached, so the plain "sign-in ended" sheet (not save, not upload)', async () => {
    fetchMock.mockRejectedValue(unauth());
    const out = await extractCredential(undefined, new Blob(['x'], { type: 'application/pdf' }), 'application/pdf');
    expect(out).toEqual({ kind: 'unavailable', why: 'signIn' });
    expect(reasons).toEqual(['session']);
  });
});
