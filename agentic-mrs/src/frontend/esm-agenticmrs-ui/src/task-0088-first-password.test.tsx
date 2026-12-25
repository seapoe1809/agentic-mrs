/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// TASK-0088: first sign-in password change. A login with core user property forcePassword = "true" sees "Set a new
// password" before anything else (stock POST /ws/rest/v1/password {oldPassword, newPassword}); no skip, only Sign out;
// on success the session is refreshed and the app carries on to Today. Passwords are never stored or logged.
// Synthetic data only (the passwords below are test strings).
import React from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { openmrsFetch, refetchCurrentUser, useConfig, useSession } from '@openmrs/esm-framework';
import AccessGate from './shell/access-gate.component';
import { signOut } from './shell/sign-out.component';
import {
  DEFAULT_PASSWORD_RULES,
  checkPasswordForm,
  fetchPasswordRules,
  forgetPasswordChanges,
  markPasswordChanged,
  needsPasswordChange,
  passwordErrorKind,
  ruleChecks,
} from './resources/password.resource';
import { serverMessage } from './utils/errors';

jest.mock('./shell/sign-out.component', () => ({ ...jest.requireActual('./shell/sign-out.component'), signOut: jest.fn() }));

const fetchMock = openmrsFetch as jest.Mock;
const USER = 'aaaaaaaa-0088-4000-8000-000000000001';
const TEMP = 'Tmp-Zz0088-x';
const NEXT = 'Zzfresh0088';

const session = (props: Record<string, string> | undefined) => ({
  authenticated: true,
  sessionLocation: { uuid: 'loc-1', display: 'Test Clinic' },
  user: {
    uuid: USER,
    username: 'zzstaff.test',
    display: 'zzstaff.test',
    person: { display: 'Zzstaff Test' },
    privileges: [{ display: 'Get Patients' }],
    roles: [],
    userProperties: props,
  },
});

const restError = (status: number, message?: string) =>
  Object.assign(new Error('fail'), { response: { status }, responseBody: message ? { error: { message } } : undefined });

/**
 * The LIVE shape of a `POST /password` refusal (ui-tester VERIFY45, `ut-verify45/results/password-shapes.json`): 400 with the
 * serialized Java exception itself. The text is in a TOP-LEVEL `message`; there is no `error` object.
 */
const liveRefusal = (message: string | null, status = 400) =>
  Object.assign(new Error('fail'), {
    response: { status },
    responseBody: {
      cause: null,
      errors: null,
      localizedMessage: message,
      message,
      stackTrace: [{ className: 'org.openmrs.module.webservices.rest.web.v1_0.controller.openmrs1_8.ChangePasswordController1_8', methodName: 'changeOwnPassword', lineNumber: 58 }],
      suppressed: [],
    },
  });

/**
 * Core 2.9 texts (messages.properties; the locked one has no translation there, so its code is the text).
 * Confirmed on the live server (VERIFY45, episodes 1.9.4): the first six. The last three (letter, custom rule, locked)
 * are from core's source only: the current server rules never reach them.
 */
const LIVE_REFUSALS: Array<[string, ReturnType<typeof passwordErrorKind>, string]> = [
  ['Old password is not correct.', { kind: 'wrongCurrent' }, 'The temporary password is wrong. Enter it again, exactly as you were given it.'],
  ['New password is the same as old password.', { kind: 'sameAsCurrent' }, 'The new password must be different from the temporary one.'],
  ['Please choose a password that is at least 8 characters long', { kind: 'tooShort', min: 8 }, 'Password not changed. Use at least 8 characters.'],
  ['Please choose a password that contains both upper- and lower-case letters', { kind: 'mixedCase' }, 'Password not changed. Use both upper- and lower-case letters.'],
  ['Please choose a password that contains at least one number', { kind: 'digit' }, 'Password not changed. Add at least one number.'],
  ['Please choose a stronger password', { kind: 'weak' }, 'Password not changed. Choose a stronger one that is not your username.'],
  ['Please choose a password that contains at least one non digit character', { kind: 'letter' }, 'Password not changed. Add at least one letter.'],
  ['Please choose a different password.', { kind: 'custom' }, "Password not changed. It doesn't meet this server's own rule. Try a different password."],
  ['admin.password.is.locked', { kind: 'locked' }, "This account's password can't be changed here. Ask your system administrator."],
];
const GENERIC = 'Password not changed. Try again. If it keeps failing, ask your system administrator.';

const GP_ROWS = [
  { property: 'security.passwordMinimumLength', value: '10' },
  { property: 'security.passwordRequiresUpperAndLowerCase', value: 'true' },
  { property: 'security.passwordRequiresDigit', value: 'true' },
  { property: 'security.passwordRequiresNonDigit', value: 'true' },
  { property: 'security.passwordCannotMatchUsername', value: 'true' },
  { property: 'security.passwordCustomRegex', value: '' },
];

let passwordReply: () => Promise<unknown>;
let rulesReply: () => Promise<unknown>;

function Where() {
  const { pathname } = useLocation();
  return <output data-testid="where">{pathname}</output>;
}

function app(route = '/patients') {
  return render(
    <MemoryRouter initialEntries={[route]}>
      <AccessGate>
        <Routes>
          <Route path="today" element={<p>TODAY</p>} />
          <Route path="patients" element={<p>PATIENTS</p>} />
          <Route path="login" element={<p>LOGIN FLOW</p>} />
        </Routes>
      </AccessGate>
      <Where />
    </MemoryRouter>,
  );
}

const passwordCalls = () => fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/ws/rest/v1/password'));

beforeEach(() => {
  forgetPasswordChanges();
  fetchMock.mockReset();
  (refetchCurrentUser as jest.Mock).mockReset();
  (refetchCurrentUser as jest.Mock).mockResolvedValue({ session: { authenticated: true } });
  (signOut as jest.Mock).mockReset();
  (useConfig as jest.Mock).mockReturnValue({ access: { requiredPrivileges: ['Get Patients'] } });
  (useSession as jest.Mock).mockReturnValue(session({ forcePassword: 'true' }));
  passwordReply = async () => ({ data: '' });
  rulesReply = async () => ({ data: { results: GP_ROWS } });
  fetchMock.mockImplementation(async (url: string) => {
    if (String(url).includes('/systemsetting?q=security.password')) {
      return rulesReply();
    }
    if (String(url).endsWith('/password')) {
      return passwordReply();
    }
    return { data: { results: [] } };
  });
  localStorage.clear();
  sessionStorage.clear();
});

async function fill(current: string, next: string, confirm = next) {
  if (current) {
    await userEvent.type(screen.getByLabelText('Temporary password'), current);
  }
  if (next) {
    await userEvent.type(screen.getByLabelText('New password'), next);
  }
  if (confirm) {
    await userEvent.type(screen.getByLabelText('Type the new password again'), confirm);
  }
}

describe('needsPasswordChange (session user property forcePassword)', () => {
  it('only a signed-in user with forcePassword "true"; released in this page after a change', () => {
    expect(needsPasswordChange(session({ forcePassword: 'true' }))).toBe(true);
    expect(needsPasswordChange(session({ forcePassword: ' TRUE ' }))).toBe(true);
    expect(needsPasswordChange(session({ forcePassword: 'false' }))).toBe(false);
    expect(needsPasswordChange(session({}))).toBe(false);
    expect(needsPasswordChange(session(undefined))).toBe(false);
    expect(needsPasswordChange({ authenticated: false, user: { userProperties: { forcePassword: 'true' } } })).toBe(false);
    expect(needsPasswordChange(null)).toBe(false);
    markPasswordChanged(USER);
    expect(needsPasswordChange(session({ forcePassword: 'true' }))).toBe(false);
  });
});

describe('password rules and checks', () => {
  it('reads the server rules (security.password* GPs); unreadable (403) = core defaults, marked not known', async () => {
    expect(await fetchPasswordRules()).toEqual({ known: true, minLength: 10, mixedCase: true, digit: true, letter: true, notUsername: true, custom: false });
    expect(fetchMock.mock.calls[0][0]).toBe('/ws/rest/v1/systemsetting?q=security.password&v=custom:(property,value)');
    rulesReply = async () => Promise.reject(restError(403));
    expect(await fetchPasswordRules()).toEqual(DEFAULT_PASSWORD_RULES);
    rulesReply = async () => ({ data: { results: [] } });
    expect((await fetchPasswordRules()).known).toBe(false);
    rulesReply = async () => ({ data: { results: [{ property: 'security.passwordMinimumLength', value: '6' }, { property: 'security.passwordRequiresDigit', value: 'false' }, { property: 'security.passwordCustomRegex', value: '^.{6,}$' }] } });
    expect(await fetchPasswordRules()).toMatchObject({ known: true, minLength: 6, digit: false, mixedCase: true, custom: true });
  });

  it('ruleChecks and checkPasswordForm follow core validatePassword; rules enforced on the phone only when read', () => {
    const rules = { ...DEFAULT_PASSWORD_RULES, known: true };
    expect(ruleChecks(rules, 'abc', 'u')).toEqual([
      { key: 'length', met: false },
      { key: 'mixedCase', met: false },
      { key: 'digit', met: false },
      { key: 'letter', met: true },
      { key: 'notUsername', met: true },
    ]);
    expect(ruleChecks(rules, 'Zzstaff.test1', 'Zzstaff.test1').find((r) => r.key === 'notUsername')?.met).toBe(false);
    expect(ruleChecks(rules, '12345678', 'u').find((r) => r.key === 'letter')?.met).toBe(false);
    expect(checkPasswordForm({ current: '', next: '', confirm: '' }, rules)).toEqual({ current: 'currentMissing', next: 'newMissing' });
    expect(checkPasswordForm({ current: 'A', next: 'A', confirm: 'A' }, rules)).toEqual({ next: 'sameAsCurrent' });
    expect(checkPasswordForm({ current: 'A', next: 'short', confirm: 'short' }, rules)).toEqual({ next: 'rules' });
    expect(checkPasswordForm({ current: 'A', next: 'short', confirm: 'short' }, DEFAULT_PASSWORD_RULES)).toEqual({});
    expect(checkPasswordForm({ current: 'A', next: NEXT, confirm: 'other' }, rules)).toEqual({ confirm: 'confirmMismatch' });
  });

  it('server refusals map to plain kinds (core messages; never shown raw)', () => {
    expect(passwordErrorKind(restError(400, '[Old password is not correct.]'))).toEqual({ kind: 'wrongCurrent' });
    expect(passwordErrorKind(restError(400, "Passwords don't match"))).toEqual({ kind: 'wrongCurrent' });
    expect(passwordErrorKind(restError(400, '[New password is the same as old password.]'))).toEqual({ kind: 'sameAsCurrent' });
    expect(passwordErrorKind(restError(400, 'Please choose a password that is at least 12 characters long'))).toEqual({ kind: 'tooShort', min: 12 });
    expect(passwordErrorKind(restError(400, 'Please choose a password that contains both upper- and lower-case letters'))).toEqual({ kind: 'mixedCase' });
    expect(passwordErrorKind(restError(400, 'Please choose a password that contains at least one number'))).toEqual({ kind: 'digit' });
    expect(passwordErrorKind(restError(400, 'Please choose a password that contains at least one non digit character'))).toEqual({ kind: 'letter' });
    expect(passwordErrorKind(restError(400, 'Please choose a stronger password'))).toEqual({ kind: 'weak' });
    expect(passwordErrorKind(restError(400, 'Please choose a different password.'))).toEqual({ kind: 'custom' });
    expect(passwordErrorKind(restError(401))).toEqual({ kind: 'signedOut' });
    expect(passwordErrorKind(restError(403))).toEqual({ kind: 'forbidden' });
    expect(passwordErrorKind(new TypeError('Failed to fetch'))).toEqual({ kind: 'unreachable' });
    expect(passwordErrorKind(restError(500, 'boom'))).toEqual({ kind: 'other' });
  });

  it.each(LIVE_REFUSALS)('live shape (top-level message, no error object): "%s"', (text, kind) => {
    expect(passwordErrorKind(liveRefusal(text))).toEqual(kind);
  });

  it('live shape: unknown, empty or non-JSON text stays "other"; the shared reader never returns a top-level message', () => {
    expect(passwordErrorKind(liveRefusal('could not execute statement'))).toEqual({ kind: 'other' });
    expect(passwordErrorKind(liveRefusal(null))).toEqual({ kind: 'other' });
    expect(passwordErrorKind(Object.assign(new Error('fail'), { response: { status: 502 }, responseBody: '<html>Bad gateway</html>' }))).toEqual({ kind: 'other' });
    // other screens SHOW serverMessage text (BUG-0396): a raw exception body must stay unread there
    expect(serverMessage(liveRefusal('Old password is not correct.'))).toBeUndefined();
    expect(serverMessage(liveRefusal('Old password is not correct.'), { raw: true })).toBeUndefined();
  });
});

describe('Set a new password (full screen before anything else)', () => {
  it('forcePassword "true": the step replaces the app; three fields, the server rules, Save and Sign out only (no skip)', async () => {
    app();
    expect(screen.getByRole('heading', { level: 1, name: 'Set a new password' })).toBeInTheDocument();
    expect(screen.getByText('You signed in with a temporary password. Choose your own password to carry on.')).toBeInTheDocument();
    expect(screen.getByText('Signed in as Zzstaff Test')).toBeInTheDocument();
    expect(screen.queryByText('PATIENTS')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Temporary password')).toHaveAttribute('autocomplete', 'current-password');
    expect(screen.getByLabelText('New password')).toHaveAttribute('autocomplete', 'new-password');
    expect(screen.getByLabelText('Type the new password again')).toHaveAttribute('type', 'password');
    expect(await screen.findByText('At least 10 characters')).toBeInTheDocument();
    const rules = within(screen.getByRole('region', { name: 'Your new password needs' }));
    expect(rules.getAllByRole('listitem').map((li) => li.textContent)).toEqual(
      ['At least 10 characters', 'Upper- and lower-case letters (A and a)', 'At least one number (0-9)', 'Not only numbers', 'Not the same as your username'].map(
        (r) => `○${r}(not yet)`,
      ),
    );
    expect(screen.queryByText(/usual rules/)).not.toBeInTheDocument();
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Show passwords', 'Save new password', 'Sign out']);
    await userEvent.type(screen.getByLabelText('New password'), 'Abcdefghij1');
    expect(rules.getAllByRole('listitem').every((li) => li.textContent?.includes('(done)'))).toBe(true);
  });

  it('rules not readable: core defaults with "These are the usual rules…"', async () => {
    rulesReply = async () => Promise.reject(restError(403));
    app();
    expect(await screen.findByText(/These are the usual rules\. If this server asks for something else, it will say so when you save\./)).toBeInTheDocument();
    expect(screen.getByText('At least 8 characters')).toBeInTheDocument();
  });

  it('checks on the phone first: missing, mismatch, rules; nothing sent', async () => {
    app();
    await screen.findByText('At least 10 characters');
    await userEvent.click(screen.getByRole('button', { name: 'Save new password' }));
    expect(screen.getByText('Enter the temporary password you were given.')).toBeInTheDocument();
    expect(screen.getByText('Enter a new password.')).toBeInTheDocument();
    await fill(TEMP, NEXT, 'Zzfresh0089');
    await userEvent.click(screen.getByRole('button', { name: 'Save new password' }));
    expect(screen.getByText("The two new passwords don't match. Type it again.")).toBeInTheDocument();
    await userEvent.clear(screen.getByLabelText('New password'));
    await userEvent.type(screen.getByLabelText('New password'), 'short');
    await userEvent.click(screen.getByRole('button', { name: 'Save new password' }));
    expect(screen.getByText('The new password does not meet the rules below yet.')).toBeInTheDocument();
    expect(passwordCalls()).toEqual([]);
  });

  it('wrong temporary password: plain words on the field, the field is cleared, nothing else happens', async () => {
    passwordReply = async () => Promise.reject(restError(400, '[Old password is not correct.]'));
    app();
    await screen.findByText('At least 10 characters');
    await fill(TEMP, NEXT);
    await userEvent.click(screen.getByRole('button', { name: 'Save new password' }));
    expect(await screen.findAllByText('The temporary password is wrong. Enter it again, exactly as you were given it.')).not.toHaveLength(0);
    expect(screen.getByRole('alert')).toHaveTextContent('The temporary password is wrong.');
    expect(screen.getByLabelText('Temporary password')).toHaveValue('');
    expect(screen.getByLabelText('New password')).toHaveValue(NEXT);
    expect(passwordCalls()).toHaveLength(1);
    expect(refetchCurrentUser).not.toHaveBeenCalled();
    expect(screen.queryByText('PATIENTS')).not.toBeInTheDocument();
  });

  it.each([...LIVE_REFUSALS, ['could not execute statement; SQL [n/a]', { kind: 'other' }, GENERIC] as (typeof LIVE_REFUSALS)[number]])(
    'live refusal "%s": our own words only, never the server text or stack trace',
    async (text, _kind, shown) => {
      rulesReply = async () => Promise.reject(restError(403));
      passwordReply = async () => Promise.reject(liveRefusal(text));
      app();
      await fill(TEMP, NEXT);
      await userEvent.click(screen.getByRole('button', { name: 'Save new password' }));
      expect((await screen.findByRole('alert')).textContent).toContain(shown);
      expect(document.body.textContent).not.toContain(text);
      expect(document.body.textContent).not.toMatch(/org\.openmrs|ChangePasswordController|stackTrace/);
      expect(screen.getByRole('heading', { name: 'Set a new password' })).toBeInTheDocument();
    },
  );

  it('server password rule refusal and no connection say what happened and what to do', async () => {
    rulesReply = async () => Promise.reject(restError(403));
    passwordReply = async () => Promise.reject(restError(400, 'Please choose a password that is at least 12 characters long'));
    app();
    await fill(TEMP, NEXT);
    await userEvent.click(screen.getByRole('button', { name: 'Save new password' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Password not changed. Use at least 12 characters.');
    passwordReply = async () => Promise.reject(new TypeError('Failed to fetch'));
    await userEvent.click(screen.getByRole('button', { name: 'Save new password' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "Can't reach the server, so the password was not changed. Check the Wi-Fi or mobile data, then try again.",
    );
    passwordReply = async () => Promise.reject(restError(401));
    await userEvent.click(screen.getByRole('button', { name: 'Save new password' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Your sign-in ended, so the password was not changed.');
  });

  it('success: one stock POST /password, session refreshed, then Today; passwords not stored or logged anywhere', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((k) => jest.spyOn(console, k).mockImplementation(() => undefined));
    app('/patients');
    await screen.findByText('At least 10 characters');
    await fill(TEMP, NEXT);
    (refetchCurrentUser as jest.Mock).mockImplementation(async () => {
      (useSession as jest.Mock).mockReturnValue(session({}));
      return { session: { authenticated: true } };
    });
    await userEvent.click(screen.getByRole('button', { name: 'Save new password' }));
    expect(await screen.findByText('TODAY')).toBeInTheDocument();
    expect(screen.getByTestId('where')).toHaveTextContent('/today');
    expect(passwordCalls()).toHaveLength(1);
    expect(passwordCalls()[0][1]).toMatchObject({ method: 'POST', body: { oldPassword: TEMP, newPassword: NEXT } });
    expect(refetchCurrentUser).toHaveBeenCalledWith();
    const stored = JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }) + window.location.href;
    expect(stored).not.toContain(TEMP);
    expect(stored).not.toContain(NEXT);
    for (const s of spies) {
      expect(JSON.stringify(s.mock.calls)).not.toContain(TEMP);
      expect(JSON.stringify(s.mock.calls)).not.toContain(NEXT);
      s.mockRestore();
    }
  });

  it('success while the server still says forcePassword (stale session): the app carries on in this page', async () => {
    app('/patients');
    await screen.findByText('At least 10 characters');
    await fill(TEMP, NEXT);
    await userEvent.click(screen.getByRole('button', { name: 'Save new password' }));
    expect(await screen.findByText('TODAY')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Set a new password' })).not.toBeInTheDocument();
  });

  it('on the sign-in page the sign-in flow carries on (work location, then Today) instead of jumping', async () => {
    app('/login');
    expect(screen.queryByText('LOGIN FLOW')).not.toBeInTheDocument();
    await screen.findByText('At least 10 characters');
    await fill(TEMP, NEXT);
    await userEvent.click(screen.getByRole('button', { name: 'Save new password' }));
    expect(await screen.findByText('LOGIN FLOW')).toBeInTheDocument();
    expect(screen.getByTestId('where')).toHaveTextContent('/login');
  });

  it('tap budget: keyboard Next moves box to box (temporary box focused on arrival), Enter in the last box saves', async () => {
    app('/patients');
    await screen.findByText('At least 10 characters');
    expect(screen.getByLabelText('Temporary password')).toHaveFocus();
    await userEvent.keyboard(`${TEMP}{Enter}`);
    expect(screen.getByLabelText('New password')).toHaveFocus();
    await userEvent.keyboard(`${NEXT}{Enter}`);
    expect(screen.getByLabelText('Type the new password again')).toHaveFocus();
    expect(passwordCalls()).toEqual([]);
    await userEvent.keyboard(`${NEXT}{Enter}`);
    expect(await screen.findByText('TODAY')).toBeInTheDocument();
    expect(passwordCalls()).toHaveLength(1);
  });

  it('Sign out is the only way out; Show passwords reveals all three fields', async () => {
    app();
    await userEvent.click(screen.getByRole('button', { name: 'Show passwords' }));
    expect(screen.getByLabelText('Temporary password')).toHaveAttribute('type', 'text');
    expect(screen.getByRole('button', { name: 'Hide passwords' })).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(signOut).toHaveBeenCalled();
    expect(passwordCalls()).toEqual([]);
  });

  it('no forcePassword, or not signed in: the app as before (nothing asked)', () => {
    (useSession as jest.Mock).mockReturnValue(session({ defaultLocation: 'loc-1' }));
    const { unmount } = app();
    expect(screen.getByText('PATIENTS')).toBeInTheDocument();
    unmount();
    (useSession as jest.Mock).mockReturnValue({ authenticated: false });
    app();
    expect(screen.getByText('PATIENTS')).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
