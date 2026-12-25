/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// TASK-0088, episodes 1.9.4: (1) Add staff member: the 400 `agenticmrs.credentialing.saveFailed` (core / the DB refused
// the store, nothing stored; a password-rule refusal of the generated temporary password has its own fixed text) shows
// plain words + Try again, which resends the SAME client uuid (a late commit replays, never a second staff member).
// (2) "Set a new password": after the 200 the session is re-read; on >= 1.9.4 the in-page bypass is dropped once the
// fresh session confirms forcePassword is gone; older servers (or a failed / stale re-read) keep the bypass.
// FICTITIOUS staff only ("Test", "ZZ" names, TEST- ids); passwords are made-up test strings.
import React from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { openmrsFetch, refetchCurrentUser, useConfig, useSession } from '@openmrs/esm-framework';
import { renderInApp } from './test-utils/render';
import { ok } from './design-gallery/fixtures';
import { type AddStaffReply, type StaffPersona, CredError, addStaff } from './resources/credentialing.resource';
import { type AddStaffApi, AddStaffSheet } from './credentialing/add-staff.component';
import AccessGate from './shell/access-gate.component';
import {
  FORCE_PASSWORD_CLEAR_MIN_VERSION,
  forgetPasswordChanges,
  markPasswordChanged,
  needsPasswordChange,
  serverClearsForcePassword,
  settleAfterPasswordChange,
} from './resources/password.resource';

jest.mock('./shell/sign-out.component', () => ({ ...jest.requireActual('./shell/sign-out.component'), signOut: jest.fn() }));

const fetchMock = openmrsFetch as jest.Mock;
const MODULE = '/ws/rest/v1/module/agenticmrsepisodes?v=custom:(uuid,version,started)';
const NEW_UUID = '00000000-0000-4000-8000-000000000088';
const SAVE_FAILED_TEXT = 'the new staff member could not be saved on this server and nothing was stored; ask an administrator to check the server log (TASK-0088)';
const PASSWORD_TEXT =
  "this server's password rules (security.password* settings) refused the generated temporary password and nothing was stored; ask an administrator (TASK-0088)";

const PERSONAS: Array<StaffPersona> = [{ key: 'doctor', role: { uuid: 'r-doc', display: 'Organizational: Doctor' }, category: 'Doctor' }];

const reply = (over: Partial<AddStaffReply> = {}): AddStaffReply => ({
  provider: { uuid: NEW_UUID, display: 'Test ZZNewdoc', identifier: 'TEST-DR-0088' },
  person: { uuid: 'pers-88', gender: 'U', birthdate: null },
  account: { uuid: 'user-88', username: 'test.zznewdoc', persona: 'doctor', role: { uuid: 'r-doc', display: 'Organizational: Doctor' }, temporaryPassword: null, forcePasswordChange: true },
  ordering: { canOrder: false, state: 'not_credentialed', privileges: 'not_credentialed', reason: 'New staff member: ordering stays off until credentialed', changedBy: null, changedAt: null },
  created: false,
  warnings: [],
  ...over,
});

const refused = (globalErrors: Array<{ code: string; message?: string }>) => ({
  response: { status: 400 },
  responseBody: { error: { message: '[Invalid Submission]', code: 'webservices.rest.error.invalid.submission', globalErrors, fieldErrors: {} } },
});
const saveFailed = (message = SAVE_FAILED_TEXT) => new CredError('invalid', [{ code: 'saveFailed', message }], 400);

type Mocked<A> = { [K in keyof A]: A[K] & jest.Mock };
const fakeApi = (add: jest.Mock): Mocked<AddStaffApi> => ({ suggest: jest.fn(async () => 'test.zznewdoc'), add }) as unknown as Mocked<AddStaffApi>;

function renderSheet(api: Mocked<AddStaffApi>, onAdded = jest.fn()) {
  renderInApp(<AddStaffSheet open onClose={jest.fn()} personas={ok(PERSONAS)} api={api} onAdded={onAdded} />, '/settings/credentialing');
  return { onAdded };
}

async function fillRequired() {
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('First name'), 'Test');
  await user.type(screen.getByLabelText('Last name'), 'ZZNewdoc');
  await user.type(screen.getByLabelText('Staff ID'), 'TEST-DR-0088');
  await user.click(screen.getByRole('button', { name: 'Doctor' }));
  return user;
}

beforeEach(() => {
  fetchMock.mockReset();
  forgetPasswordChanges();
});

// ---------------------------------------------------------------------------------------------------------------
describe('Add staff member: saveFailed (episodes 1.9.4)', () => {
  it('resource: the 400 maps to code saveFailed with no field (the fixed text kept only as the message)', async () => {
    fetchMock.mockRejectedValue(refused([{ code: 'agenticmrs.credentialing.saveFailed', message: SAVE_FAILED_TEXT }]));
    const e = (await addStaff({ uuid: NEW_UUID, givenName: 'Test', familyName: 'ZZNewdoc', identifier: 'TEST-DR-0088', persona: 'doctor' }).catch((x) => x)) as CredError;
    expect(e).toBeInstanceOf(CredError);
    expect(e.kind).toBe('invalid');
    expect(e.issues).toEqual([{ code: 'saveFailed', message: SAVE_FAILED_TEXT, field: undefined }]);
  });

  it('plain words, nothing under the fields, the server text never shown; Try again resends the SAME uuid', async () => {
    const add = jest.fn().mockRejectedValueOnce(saveFailed()).mockResolvedValueOnce(reply());
    const { onAdded } = renderSheet(fakeApi(add));
    const user = await fillRequired();
    await user.click(screen.getByRole('button', { name: 'Add staff member' }));
    const alert = await screen.findByRole('alert', { name: "The staff member wasn't added. Nothing was saved." });
    expect(within(alert).getByText(/It is sent once, so they won't be added twice/)).toBeInTheDocument();
    expect(screen.queryByText(/server log/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Fix the fields marked below/)).not.toBeInTheDocument();
    expect(onAdded).not.toHaveBeenCalled();
    // the form is kept as typed
    expect(screen.getByLabelText('Staff ID')).toHaveValue('TEST-DR-0088');
    await user.click(within(alert).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(onAdded).toHaveBeenCalledWith(expect.objectContaining({ created: false })));
    expect(add).toHaveBeenCalledTimes(2);
    expect(add.mock.calls[1][0].uuid).toBe(add.mock.calls[0][0].uuid);
    expect(add.mock.calls[1][0]).toEqual(add.mock.calls[0][0]);
    expect(screen.queryByRole('alert', { name: /wasn't added/ })).not.toBeInTheDocument();
  });

  it('password-rule refusal: its own words (ask about the password settings), same Try again with the same uuid', async () => {
    const add = jest.fn().mockRejectedValueOnce(saveFailed(PASSWORD_TEXT)).mockRejectedValueOnce(saveFailed(PASSWORD_TEXT));
    renderSheet(fakeApi(add));
    const user = await fillRequired();
    await user.click(screen.getByRole('button', { name: 'Add staff member' }));
    const alert = await screen.findByRole('alert', { name: "The staff member wasn't added. Nothing was saved." });
    expect(within(alert).getByText(/password rules refused the temporary password/)).toBeInTheDocument();
    expect(within(alert).getByText(/check the password settings/)).toBeInTheDocument();
    await user.click(within(alert).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(add).toHaveBeenCalledTimes(2));
    expect(add.mock.calls[1][0].uuid).toBe(add.mock.calls[0][0].uuid);
    expect(await screen.findByRole('alert', { name: "The staff member wasn't added. Nothing was saved." })).toBeInTheDocument();
  });

  it('after "Add anyway" (confirmDuplicate), Try again keeps confirmDuplicate and the uuid', async () => {
    const add = jest
      .fn()
      .mockRejectedValueOnce(new CredError('invalid', [{ code: 'possibleDuplicate' }], 400, { duplicates: [] }))
      .mockRejectedValueOnce(saveFailed())
      .mockResolvedValueOnce(reply({ created: true }));
    const { onAdded } = renderSheet(fakeApi(add));
    const user = await fillRequired();
    await user.click(screen.getByRole('button', { name: 'Add staff member' }));
    await user.click(await screen.findByRole('button', { name: 'Add anyway' }));
    const alert = await screen.findByRole('alert', { name: "The staff member wasn't added. Nothing was saved." });
    await user.click(within(alert).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(onAdded).toHaveBeenCalled());
    const [first, second, third] = add.mock.calls.map((c) => c[0]);
    expect(second.confirmDuplicate).toBe(true);
    expect(third.confirmDuplicate).toBe(true);
    expect(new Set([first.uuid, second.uuid, third.uuid]).size).toBe(1);
  });

  it('the main Add staff member button retries with the same uuid too; a double tap on Try again = one POST', async () => {
    let resolve: (r: AddStaffReply) => void = () => undefined;
    const add = jest
      .fn()
      .mockRejectedValueOnce(saveFailed())
      .mockImplementationOnce(() => new Promise<AddStaffReply>((r) => (resolve = r)));
    renderSheet(fakeApi(add));
    const user = await fillRequired();
    await user.click(screen.getByRole('button', { name: 'Add staff member' }));
    const alert = await screen.findByRole('alert', { name: "The staff member wasn't added. Nothing was saved." });
    const retry = within(alert).getByRole('button', { name: 'Try again' });
    await user.click(retry);
    await user.click(retry);
    expect(add).toHaveBeenCalledTimes(2);
    expect(add.mock.calls[1][0].uuid).toBe(add.mock.calls[0][0].uuid);
    resolve(reply());
  });
});

// ---------------------------------------------------------------------------------------------------------------
const USER = 'aaaaaaaa-0088-4000-8000-000000000002';
const TEMP = 'Tmp-Zz0194-x';
const NEXT = 'Zzfresh0194';
const session = (props: Record<string, string> | undefined, uuid = USER) => ({
  authenticated: true,
  sessionLocation: { uuid: 'loc-1', display: 'Test Clinic' },
  user: { uuid, username: 'zzstaff.test', display: 'zzstaff.test', person: { display: 'Zzstaff Test' }, privileges: [{ display: 'Get Patients' }], roles: [], userProperties: props },
});

describe('Set a new password: after the change (episodes 1.9.4 clears forcePassword)', () => {
  it('serverClearsForcePassword: only episodes >= 1.9.4, started; older, stopped or unreadable = no', async () => {
    expect(FORCE_PASSWORD_CLEAR_MIN_VERSION).toBe('1.9.4');
    const cases: Array<[unknown, boolean]> = [
      [{ data: { version: '1.9.4', started: true } }, true],
      [{ data: { version: '1.10.0-SNAPSHOT', started: true } }, true],
      [{ data: { version: '1.9.3', started: true } }, false],
      [{ data: { version: '1.9.4', started: false } }, false],
      [{ data: {} }, false],
    ];
    for (const [res, want] of cases) {
      fetchMock.mockReset();
      fetchMock.mockResolvedValueOnce(res);
      await expect(serverClearsForcePassword()).resolves.toBe(want);
      expect(fetchMock.mock.calls[0][0]).toBe(MODULE);
    }
    fetchMock.mockReset();
    fetchMock.mockRejectedValueOnce(Object.assign(new Error('x'), { response: { status: 404 } }));
    await expect(serverClearsForcePassword()).resolves.toBe(false);
  });

  it('settleAfterPasswordChange: drops the bypass only when the server clears AND the fresh session confirms', () => {
    const stale = session({ forcePassword: 'true' });
    const check = (clears: boolean, fresh: unknown) => {
      forgetPasswordChanges();
      markPasswordChanged(USER);
      const dropped = settleAfterPasswordChange(USER, clears, fresh as Parameters<typeof settleAfterPasswordChange>[2]);
      return { dropped, stepBack: needsPasswordChange(stale) };
    };
    expect(check(true, session({}))).toEqual({ dropped: true, stepBack: true }); // the gate now reads the (fresh) session
    expect(check(false, session({}))).toEqual({ dropped: false, stepBack: false }); // older server: keep the bypass
    expect(check(true, stale)).toEqual({ dropped: false, stepBack: false }); // fresh session still says "true"
    expect(check(true, undefined)).toEqual({ dropped: false, stepBack: false }); // the re-read failed
    expect(check(true, session({}, 'someone-else'))).toEqual({ dropped: false, stepBack: false });
    expect(check(true, { authenticated: false })).toEqual({ dropped: false, stepBack: false });
  });

  function setup(version: string | undefined, freshProps: Record<string, string> | undefined) {
    (useConfig as jest.Mock).mockReturnValue({ access: { requiredPrivileges: ['Get Patients'] } });
    (useSession as jest.Mock).mockReturnValue(session({ forcePassword: 'true' }));
    fetchMock.mockImplementation(async (url: string) => {
      if (String(url).includes('/systemsetting?q=security.password')) {
        return { data: { results: [{ property: 'security.passwordMinimumLength', value: '8' }] } };
      }
      if (String(url).endsWith('/password')) {
        return { data: '' };
      }
      if (String(url) === MODULE) {
        return { data: version ? { version, started: true } : {} };
      }
      return { data: { results: [] } };
    });
    (refetchCurrentUser as jest.Mock).mockReset();
    (refetchCurrentUser as jest.Mock).mockImplementation(async () => {
      const fresh = session(freshProps);
      if (!freshProps || freshProps.forcePassword !== 'true') {
        (useSession as jest.Mock).mockReturnValue(fresh);
      }
      return { loaded: true, session: fresh };
    });
    render(
      <MemoryRouter initialEntries={['/patients']}>
        <AccessGate>
          <Routes>
            <Route path="today" element={<p>TODAY</p>} />
            <Route path="patients" element={<p>PATIENTS</p>} />
          </Routes>
        </AccessGate>
      </MemoryRouter>,
    );
  }

  async function change() {
    await screen.findByText('At least 8 characters');
    await userEvent.type(screen.getByLabelText('Temporary password'), TEMP);
    await userEvent.type(screen.getByLabelText('New password'), NEXT);
    await userEvent.type(screen.getByLabelText('Type the new password again'), NEXT);
    await userEvent.click(screen.getByRole('button', { name: 'Save new password' }));
    expect(await screen.findByText('TODAY')).toBeInTheDocument();
  }

  it('1.9.4: session re-read, flag gone, the bypass is dropped (the gate follows the server session)', async () => {
    setup('1.9.4', {});
    await change();
    expect(refetchCurrentUser).toHaveBeenCalledWith();
    expect(fetchMock.mock.calls.some(([u]) => u === MODULE)).toBe(true);
    // a later session that says "true" again (e.g. an admin set it) brings the step back: no stale bypass left
    expect(needsPasswordChange(session({ forcePassword: 'true' }))).toBe(true);
  });

  it('1.9.3: the bypass stays for this page (older servers never clear the flag)', async () => {
    setup('1.9.3', { forcePassword: 'true' });
    await change();
    expect(screen.queryByRole('heading', { name: 'Set a new password' })).not.toBeInTheDocument();
    expect(needsPasswordChange(session({ forcePassword: 'true' }))).toBe(false);
  });

  it('1.9.4 but the re-read failed: the bypass stays, the app carries on (never trapped)', async () => {
    setup('1.9.4', undefined);
    (refetchCurrentUser as jest.Mock).mockImplementation(async () => {
      throw new Error('offline');
    });
    await change();
    expect(needsPasswordChange(session({ forcePassword: 'true' }))).toBe(false);
  });
});
