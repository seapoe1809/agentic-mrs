/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// TASK-0088: Settings › Credentialing › Add staff member (credentialer + admin): one sheet, a new login, the temporary
// password shown ONCE, then the new staff detail with Add credential / Upload document ready. Against the "REST
// contract — for the phone" in harness/board/TASK-0088.md (episodes 1.9.3, mocked here). FICTITIOUS staff only
// ("Test", "ZZ" names, TEST- ids, example.org addresses); the temporary password is a made-up test string.
import React from 'react';
import { renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SWRConfig } from 'swr';
import { openmrsFetch, useSession } from '@openmrs/esm-framework';
import { renderInApp } from './test-utils/render';
import { ok } from './design-gallery/fixtures';
import { showToast } from './kit/overlays.component';
import {
  type AddStaffReply,
  type CredConfig,
  type ProviderDetail,
  type ProviderRow,
  type StaffPersona,
  ADD_STAFF_MIN_VERSION,
  CredError,
  MANAGE_CREDENTIALS,
  VIEW_CREDENTIALS,
  addStaff,
  credBase,
  staffPersonasUrl,
  suggestUsername,
  useAddStaffSupport,
} from './resources/credentialing.resource';
import { type AddStaffApi, AddStaffSheet, NewLoginSheet } from './credentialing/add-staff.component';
import { CredentialingHomeView } from './credentialing/credentialing-home.component';
import { StaffDetailView } from './credentialing/staff-detail.component';

jest.mock('./kit/overlays.component', () => ({ ...jest.requireActual('./kit/overlays.component'), showToast: jest.fn() }));

const fetchMock = openmrsFetch as jest.Mock;
const sessionMock = useSession as jest.Mock;
const toast = showToast as jest.Mock;

const MODULE = '/ws/rest/v1/module/agenticmrsepisodes?v=custom:(uuid,version,started)';
const TEMP = 'Tmp-Test-7Qx9-Zz';
const NEW_UUID = '00000000-0000-4000-8000-000000000088';

const PERSONAS: Array<StaffPersona> = [
  { key: 'doctor', role: { uuid: 'r-doc', display: 'Organizational: Doctor' }, category: 'Doctor' },
  { key: 'nurse', role: { uuid: 'r-nur', display: 'Organizational: Nurse' }, category: 'Nurse' },
  { key: 'midlevel', role: { uuid: 'r-mid', display: 'AgenticMRS: Midlevel' }, category: 'Mid-level provider' },
  { key: 'pharmacist', role: { uuid: 'r-pha', display: 'Organizational: Pharmacist' }, category: 'Pharmacist' },
  { key: 'lab_tech', role: { uuid: 'r-lab', display: 'AgenticMRS: Lab Technician' }, category: 'Lab technician' },
  { key: 'clerk', role: { uuid: 'r-clk', display: 'Organizational: Registration Clerk' }, category: 'Clerk' },
  { key: 'credentialer', role: { uuid: 'r-crd', display: 'AgenticMRS: Credentialer' }, category: 'Credentialer' },
];

const reply = (over: Partial<AddStaffReply> = {}): AddStaffReply => ({
  provider: { uuid: NEW_UUID, display: 'Test ZZNewdoc', identifier: 'TEST-DR-0088' },
  person: { uuid: 'pers-88', gender: 'U', birthdate: null },
  account: { uuid: 'user-88', username: 'test.zznewdoc', persona: 'doctor', role: { uuid: 'r-doc', display: 'Organizational: Doctor' }, temporaryPassword: TEMP, forcePasswordChange: true },
  ordering: { canOrder: false, state: 'not_credentialed', privileges: 'not_credentialed', reason: 'New staff member: ordering stays off until credentialed', changedBy: null, changedAt: null },
  created: true,
  warnings: [],
  ...over,
});

const refused = (globalErrors: Array<{ code: string; message?: string }>, extra: Record<string, unknown> = {}) => ({
  response: { status: 400 },
  responseBody: { error: { message: '[Invalid Submission]', code: 'webservices.rest.error.invalid.submission', globalErrors, fieldErrors: {}, ...extra } },
});
const code = (c: string) => `agenticmrs.credentialing.${c}`;

type Mocked<A> = { [K in keyof A]: A[K] & jest.Mock };
const fakeApi = (over: Partial<AddStaffApi> = {}): Mocked<AddStaffApi> =>
  ({
    suggest: jest.fn(async () => 'test.zznewdoc'),
    add: jest.fn(async () => reply()),
    ...over,
  }) as unknown as Mocked<AddStaffApi>;

const session = (privileges: Array<string>) =>
  sessionMock.mockReturnValue({
    authenticated: true,
    user: { uuid: 'u-crd', display: 'credentialer', privileges: privileges.map((p) => ({ display: p, name: p })), roles: [] },
  });

beforeEach(() => {
  fetchMock.mockReset();
  toast.mockReset();
  session([VIEW_CREDENTIALS, MANAGE_CREDENTIALS]);
});

function renderSheet(api = fakeApi(), onAdded = jest.fn(), onClose = jest.fn(), personas = ok(PERSONAS)) {
  renderInApp(<AddStaffSheet open onClose={onClose} personas={personas} api={api} onAdded={onAdded} />, '/settings/credentialing');
  return { api, onAdded, onClose };
}

async function fillRequired(user = userEvent.setup()) {
  await user.type(screen.getByLabelText('First name'), 'Test');
  await user.type(screen.getByLabelText('Last name'), 'ZZNewdoc');
  await user.type(screen.getByLabelText('Staff ID'), 'TEST-DR-0088');
  await user.click(screen.getByRole('button', { name: 'Doctor' }));
  return user;
}

// ---------------------------------------------------------------------------------------------------------------
describe('resource (REST contract, episodes 1.9.3)', () => {
  it('addStaff: one POST /provider with the body as given; the reply as the server sent it', async () => {
    fetchMock.mockResolvedValue({ data: reply() });
    const r = await addStaff({ uuid: NEW_UUID, givenName: 'Test', familyName: 'ZZNewdoc', identifier: 'TEST-DR-0088', persona: 'doctor' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${credBase}/provider`);
    expect(init.method).toBe('POST');
    expect(init.body).toEqual({ uuid: NEW_UUID, givenName: 'Test', familyName: 'ZZNewdoc', identifier: 'TEST-DR-0088', persona: 'doctor' });
    expect(r.account.temporaryPassword).toBe(TEMP);
    expect(r.ordering.state).toBe('not_credentialed');
  });

  it('addStaff refusal: codes short, field from the message, duplicates and suggestion kept', async () => {
    fetchMock.mockRejectedValue(
      refused([{ code: code('possibleDuplicate'), message: 'possible duplicate: 1 staff member with this name and birth date' }], {
        duplicates: [{ provider: { uuid: 'p-old', display: 'Test ZZNewdoc', identifier: 'TEST-DR-0001' }, birthdate: '1980-02-03', active: true }],
      }),
    );
    const e = (await addStaff({ givenName: 'Test', familyName: 'ZZNewdoc', identifier: 'X', persona: 'doctor' }).catch((x) => x)) as CredError;
    expect(e).toBeInstanceOf(CredError);
    expect(e.kind).toBe('invalid');
    expect(e.issues[0].code).toBe('possibleDuplicate');
    expect(e.detail?.duplicates?.[0].provider.identifier).toBe('TEST-DR-0001');

    fetchMock.mockRejectedValue(
      refused([
        { code: code('usernameTaken'), message: 'the username test.zznewdoc is taken' },
        { code: code('required'), message: 'givenName is required' },
      ], { suggestion: 'test.zznewdoc2' }),
    );
    const e2 = (await addStaff({ givenName: '', familyName: 'ZZNewdoc', identifier: 'X', persona: 'doctor' }).catch((x) => x)) as CredError;
    expect(e2.issues.map((i) => i.code)).toEqual(['usernameTaken', 'required']);
    expect(e2.issues[1].field).toBe('givenName');
    expect(e2.detail?.suggestion).toBe('test.zznewdoc2');
  });

  it('suggestUsername: GET with both names encoded; any failure = null (the server picks one on Save)', async () => {
    fetchMock.mockResolvedValue({ data: { username: 'test.zznewdoc' } });
    await expect(suggestUsername('Test', 'ZZ Newdoc')).resolves.toBe('test.zznewdoc');
    expect(fetchMock.mock.calls[0][0]).toBe(`${credBase}/provider/username-suggestion?givenName=Test&familyName=ZZ%20Newdoc`);
    fetchMock.mockRejectedValue({ response: { status: 500 } });
    await expect(suggestUsername('Test', 'ZZNewdoc')).resolves.toBeNull();
  });

  it('useAddStaffSupport: available only on episodes >= 1.9.3, started', async () => {
    expect(ADD_STAFF_MIN_VERSION).toBe('1.9.3');
    const run = async (version: string, started = true) => {
      fetchMock.mockReset();
      fetchMock.mockImplementation(async (u: string) => (u === MODULE ? { data: { version, started } } : { data: {} }));
      const wrapper = ({ children }: { children: React.ReactNode }) => <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{children}</SWRConfig>;
      const { result } = renderHook(() => useAddStaffSupport(true), { wrapper });
      await waitFor(() => expect(result.current).not.toBe('checking'));
      return result.current;
    };
    await expect(run('1.9.2')).resolves.toBe('missing');
    await expect(run('1.9.3')).resolves.toBe('available');
    await expect(run('1.10.0-SNAPSHOT')).resolves.toBe('available');
    await expect(run('1.9.3', false)).resolves.toBe('missing');
    const { result } = renderHook(() => useAddStaffSupport(false));
    expect(result.current).toBe('off');
  });

  it('staff personas URL is the contract one', () => {
    expect(staffPersonasUrl).toBe(`${credBase}/staff-personas`);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('Credentialing home: Add staff member button', () => {
  const ROWS: Array<ProviderRow> = [{ provider: { uuid: 'p2', display: 'Test Doctor-Two', identifier: 'TEST-DR-0002' }, status: 'active', nextDue: null, alertLevel: null }];
  const alerts = ok({ counts: { expired: 0, d30: 0, d60: 0, d90: 0, total: 0 }, results: [] });

  it('shown with addStaff (credentialer / admin on 1.9.3); absent otherwise', () => {
    const { unmount } = renderInApp(<CredentialingHomeView alerts={alerts} providers={ok(ROWS)} onOpen={jest.fn()} onAddStaff={jest.fn()} />, '/settings/credentialing');
    expect(screen.getByRole('button', { name: 'Add staff member' })).toBeInTheDocument();
    unmount();
    renderInApp(<CredentialingHomeView alerts={alerts} providers={ok(ROWS)} onOpen={jest.fn()} />, '/settings/credentialing');
    expect(screen.queryByRole('button', { name: 'Add staff member' })).not.toBeInTheDocument();
  });

  it('empty list with Add: says how to add the first one', () => {
    renderInApp(<CredentialingHomeView alerts={alerts} providers={ok([])} onOpen={jest.fn()} onAddStaff={jest.fn()} />, '/settings/credentialing');
    expect(screen.getByText('No staff yet. Tap Add staff member to add the first one.')).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('Add staff member sheet', () => {
  it('role chips come from /staff-personas (label = category), no admin role; fields in the contract', () => {
    renderSheet();
    const group = screen.getByRole('group', { name: 'Role' });
    expect(within(group).getAllByRole('button').map((b) => b.textContent)).toEqual(PERSONAS.map((p) => p.category));
    expect(screen.queryByRole('button', { name: /admin/i })).not.toBeInTheDocument();
    for (const l of ['First name', 'Last name', 'Staff ID', 'Username', 'Email', 'Phone', 'Date of birth']) {
      expect(screen.getByLabelText(l)).toBeInTheDocument();
    }
  });

  it('roles that did not load: says so with Try again, and Save stays off', async () => {
    const retry = jest.fn();
    renderSheet(fakeApi(), jest.fn(), jest.fn(), { data: undefined, error: new Error('x'), isLoading: false, savedAt: undefined, retry });
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(retry).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Add staff member' })).toBeDisabled();
  });

  it('username is prefilled from the suggestion once both names are in; still editable', async () => {
    const { api } = renderSheet();
    const user = await fillRequired();
    await waitFor(() => expect(screen.getByLabelText('Username')).toHaveValue('test.zznewdoc'));
    expect(api.suggest).toHaveBeenLastCalledWith('Test', 'ZZNewdoc');
    await user.clear(screen.getByLabelText('Username'));
    await user.type(screen.getByLabelText('Username'), 'tzz');
    expect(screen.getByLabelText('Username')).toHaveValue('tzz');
  });

  it('Save: one POST with a client uuid, names, ID, persona, username; empty optional fields left out', async () => {
    const { api, onAdded } = renderSheet();
    const user = await fillRequired();
    await waitFor(() => expect(screen.getByLabelText('Username')).toHaveValue('test.zznewdoc'));
    await user.click(screen.getByRole('button', { name: 'Add staff member' }));
    await waitFor(() => expect(onAdded).toHaveBeenCalledWith(expect.objectContaining({ created: true })));
    expect(api.add).toHaveBeenCalledTimes(1);
    const body = api.add.mock.calls[0][0];
    expect(body.uuid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(body).toEqual({ uuid: body.uuid, givenName: 'Test', familyName: 'ZZNewdoc', identifier: 'TEST-DR-0088', persona: 'doctor', username: 'test.zznewdoc' });
  });

  it('optional email, phone and birth date are sent when filled', async () => {
    const { api } = renderSheet();
    const user = await fillRequired();
    await user.type(screen.getByLabelText('Email'), 'zz.newdoc@example.org');
    await user.type(screen.getByLabelText('Phone'), '+1 555 0100');
    await user.type(screen.getByLabelText('Date of birth'), '1985-04-12');
    await user.click(screen.getByRole('button', { name: 'Add staff member' }));
    await waitFor(() => expect(api.add).toHaveBeenCalled());
    expect(api.add.mock.calls[0][0]).toEqual(expect.objectContaining({ email: 'zz.newdoc@example.org', phone: '+1 555 0100', birthdate: '1985-04-12' }));
  });

  it('client checks before any POST: required fields, ID characters, username format, email, phone', async () => {
    const { api } = renderSheet();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Add staff member' }));
    expect(api.add).not.toHaveBeenCalled();
    expect(screen.getByText('Enter the first name.')).toBeInTheDocument();
    expect(screen.getByText('Enter the last name.')).toBeInTheDocument();
    expect(screen.getByText('Enter the staff ID.')).toBeInTheDocument();
    expect(screen.getByText('Choose a role.')).toBeInTheDocument();
    await fillRequired(user);
    await user.clear(screen.getByLabelText('Staff ID'));
    await user.type(screen.getByLabelText('Staff ID'), '#bad');
    await user.clear(screen.getByLabelText('Username'));
    await user.type(screen.getByLabelText('Username'), '9X');
    await user.type(screen.getByLabelText('Email'), 'not-an-email');
    await user.type(screen.getByLabelText('Phone'), 'abc');
    await user.click(screen.getByRole('button', { name: 'Add staff member' }));
    expect(api.add).not.toHaveBeenCalled();
    expect(screen.getByText('Use letters, numbers, spaces and . _ / - only. Start with a letter or number.')).toBeInTheDocument();
    expect(screen.getByText('3 to 50 lower-case letters, numbers and . _ - , starting with a letter.')).toBeInTheDocument();
    expect(screen.getByText("This email address doesn't look right.")).toBeInTheDocument();
    expect(screen.getByText('Use numbers, spaces, ( ) - and a + at the start.')).toBeInTheDocument();
  });

  it('possible duplicate: shows the matches, nothing is stored; "Add anyway" resends the SAME uuid with confirmDuplicate', async () => {
    const api = fakeApi({
      add: jest
        .fn()
        .mockRejectedValueOnce(
          new CredError('invalid', [{ code: 'possibleDuplicate', message: 'possible duplicate' }], 400, {
            duplicates: [{ provider: { uuid: 'p-old', display: 'Test ZZNewdoc', identifier: 'TEST-DR-0001' }, birthdate: '1985-04-12', active: false }],
          }),
        )
        .mockResolvedValueOnce(reply({ warnings: [{ code: 'possibleDuplicateConfirmed' }] })),
    });
    const { onAdded } = renderSheet(api);
    const user = await fillRequired();
    await user.click(screen.getByRole('button', { name: 'Add staff member' }));
    const alert = await screen.findByRole('alert', { name: /may already be here/i });
    expect(within(alert).getByText(/TEST-DR-0001/)).toBeInTheDocument();
    expect(within(alert).getByText(/Deactivated/)).toBeInTheDocument();
    expect(within(alert).getByText('They were deactivated. You may only need to reactivate them.')).toBeInTheDocument();
    expect(onAdded).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Add anyway' }));
    await waitFor(() => expect(onAdded).toHaveBeenCalled());
    const [first, second] = api.add.mock.calls.map((c) => c[0]);
    expect(first.confirmDuplicate).toBeUndefined();
    expect(second.confirmDuplicate).toBe(true);
    expect(second.uuid).toBe(first.uuid);
  });

  it('username taken: says so under Username and offers the server suggestion in one tap', async () => {
    const api = fakeApi({
      add: jest
        .fn()
        .mockRejectedValueOnce(new CredError('invalid', [{ code: 'usernameTaken', message: 'taken', field: 'username' }], 400, { suggestion: 'test.zznewdoc2' }))
        .mockResolvedValueOnce(reply()),
    });
    renderSheet(api);
    const user = await fillRequired();
    await user.click(screen.getByRole('button', { name: 'Add staff member' }));
    expect(await screen.findByText('This username is already taken.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Use test.zznewdoc2' }));
    expect(screen.getByLabelText('Username')).toHaveValue('test.zznewdoc2');
    await user.click(screen.getByRole('button', { name: 'Add staff member' }));
    await waitFor(() => expect(api.add).toHaveBeenCalledTimes(2));
    expect(api.add.mock.calls[1][0].username).toBe('test.zznewdoc2');
  });

  it('identifier clash and role not allowed: plain words, under the field', async () => {
    const api = fakeApi({
      add: jest
        .fn()
        .mockRejectedValueOnce(new CredError('invalid', [{ code: 'duplicateIdentifier', field: 'identifier' }], 400))
        .mockRejectedValueOnce(new CredError('invalid', [{ code: 'roleNotAllowed', field: 'persona' }], 400))
        .mockRejectedValueOnce(new CredError('invalid', [{ code: 'roleNotAvailable', field: 'persona' }], 400)),
    });
    renderSheet(api);
    const user = await fillRequired();
    await user.click(screen.getByRole('button', { name: 'Add staff member' }));
    expect(await screen.findAllByText('Another staff member already has this ID. Check the ID.')).not.toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Add staff member' }));
    expect(await screen.findAllByText("This role can't be given here. Choose another role.")).not.toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Add staff member' }));
    expect(await screen.findAllByText("This role isn't set up on this server. Ask your system administrator.")).not.toHaveLength(0);
  });

  it('retry-safe: after a lost answer, Save again sends the same client uuid (stored at most once)', async () => {
    const api = fakeApi({ add: jest.fn().mockRejectedValueOnce(new CredError('failed')).mockResolvedValueOnce(reply()) });
    const { onAdded } = renderSheet(api);
    const user = await fillRequired();
    await user.click(screen.getByRole('button', { name: 'Add staff member' }));
    expect(await screen.findAllByText(/^Not confirmed\. The server did not answer, so they may already be added/)).not.toHaveLength(0); // BUG-0475 item 3
    await user.click(screen.getByRole('button', { name: 'Add staff member' }));
    await waitFor(() => expect(onAdded).toHaveBeenCalled());
    expect(api.add.mock.calls[1][0].uuid).toBe(api.add.mock.calls[0][0].uuid);
  });

  it('a double tap sends one POST', async () => {
    let resolve: (r: AddStaffReply) => void = () => undefined;
    const api = fakeApi({ add: jest.fn(() => new Promise<AddStaffReply>((r) => (resolve = r))) });
    renderSheet(api);
    const user = await fillRequired();
    const save = screen.getByRole('button', { name: 'Add staff member' });
    await user.click(save);
    await user.click(save);
    expect(api.add).toHaveBeenCalledTimes(1);
    resolve(reply());
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('New login sheet (temporary password, once)', () => {
  afterEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  it('shows username + temporary password, the forced change, ordering off; Copy puts it on the clipboard', async () => {
    const writeText = jest.fn(async () => undefined);
    Object.defineProperty(window.navigator, 'clipboard', { value: { writeText }, configurable: true });
    renderInApp(<NewLoginSheet reply={reply()} onDone={jest.fn()} />, '/settings/credentialing');
    expect(screen.getByRole('heading', { name: 'Test ZZNewdoc is added' })).toBeInTheDocument();
    expect(screen.getByText('test.zznewdoc')).toBeInTheDocument();
    expect(screen.getByText(TEMP)).toBeInTheDocument();
    expect(screen.getByText('They must change it at first sign-in.')).toBeInTheDocument();
    expect(screen.getByText(/shown only this once/)).toBeInTheDocument();
    expect(screen.getByText(/Not credentialed/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Copy password' }));
    expect(writeText).toHaveBeenCalledWith(TEMP);
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument();
  });

  it('Done: leaves nothing behind (DOM, localStorage, sessionStorage) and calls onDone', async () => {
    const onDone = jest.fn();
    const Host = () => {
      const [r, setR] = React.useState<AddStaffReply | null>(reply());
      return r ? <NewLoginSheet reply={r} onDone={() => (setR(null), onDone())} /> : null;
    };
    renderInApp(<Host />, '/settings/credentialing');
    await userEvent.click(screen.getByRole('button', { name: 'Done, open their page' }));
    expect(onDone).toHaveBeenCalled();
    expect(screen.queryByText(TEMP)).not.toBeInTheDocument();
    const stored = [...Object.values({ ...window.localStorage }), ...Object.values({ ...window.sessionStorage })].join(' ');
    expect(stored).not.toContain(TEMP);
  });

  it('same client uuid again (created: false, no password): says so, shows no password', () => {
    renderInApp(<NewLoginSheet reply={reply({ created: false, account: { ...reply().account, temporaryPassword: null } })} onDone={jest.fn()} />, '/settings/credentialing');
    expect(screen.getByRole('heading', { name: 'Test ZZNewdoc was already added' })).toBeInTheDocument();
    expect(screen.getByText(/can’t be shown again/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Copy password' })).not.toBeInTheDocument();
  });

  it('contact not stored: the warning is shown', () => {
    renderInApp(<NewLoginSheet reply={reply({ warnings: [{ code: 'contactNotStored', message: 'no contact attribute type here' }] })} onDone={jest.fn()} />, '/settings/credentialing');
    expect(screen.getByText("The email and phone weren't stored on this server. Add them later in their account.")).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('Staff detail right after adding', () => {
  const CONFIG: CredConfig = {
    configured: true,
    types: [{ id: 'medical_licence', label: 'State medical licence', numberCheck: 'none', numberRequired: true, jurisdiction: 'required', expires: 'required', schedules: false, providerSummary: 'licence' }],
    statuses: [],
    verificationMethods: [],
    deaSchedules: [],
    applicationKinds: [],
    applicationStatuses: [],
    referenceStatuses: [],
    documents: { maxBytes: 10_485_760, mimeTypes: ['application/pdf', 'image/jpeg', 'image/png'] },
  };
  const DETAIL: ProviderDetail = {
    provider: { uuid: NEW_UUID, display: 'Test ZZNewdoc', identifier: 'TEST-DR-0088' },
    credentials: [],
    applications: [],
    references: [],
    documents: [],
    ordering: { canOrder: false, state: 'not_credentialed', privileges: 'not_credentialed', reason: 'New staff member: ordering stays off until credentialed', changedBy: null, changedAt: null },
  };
  const setup = (justAdded: boolean, canManage = true) => {
    const refs = { upload: jest.fn(async (_a: unknown) => ({ uuid: 'doc-88' })), getMailto: jest.fn(), markRequested: jest.fn(), saveReference: jest.fn(), fetchBlob: jest.fn() };
    const onChanged = jest.fn();
    const { unmount } = renderInApp(
      <StaffDetailView
        detail={ok(DETAIL)}
        config={ok(CONFIG)}
        canManage={canManage}
        extractFeature="off"
        api={{ check: jest.fn(), saveCredential: jest.fn(), saveApplication: jest.fn(), saveReference: jest.fn(), upload: jest.fn(), saveExtraction: jest.fn(), extract: jest.fn(), voidRecord: jest.fn() } as never}
        refs={refs as never}
        onChanged={onChanged}
        ordering={{ on: true, self: false, api: { setPrivileges: jest.fn(), deactivate: jest.fn(), reactivate: jest.fn() } }}
        justAdded={justAdded}
      />,
      `/settings/credentialing/${NEW_UUID}`,
    );
    return { refs, onChanged, unmount };
  };

  it('next steps card: Add credential + Upload document ready; ordering shows Not credentialed', () => {
    setup(true);
    const card = screen.getByRole('region', { name: 'Next: credentials and documents' });
    expect(within(card).getByRole('button', { name: 'Add credential' })).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: 'Upload document' })).toBeInTheDocument();
    expect(screen.getAllByText('Not credentialed').length).toBeGreaterThan(0);
  });

  it('Add credential opens the credential sheet (licence)', async () => {
    setup(true);
    await userEvent.click(screen.getByRole('button', { name: 'Add credential' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('Upload document: pick a PDF = one upload for this person (no owner), toast, reload', async () => {
    const { refs, onChanged } = setup(true);
    const input = screen.getByLabelText('Staff document file') as HTMLInputElement;
    const f = new File(['%PDF-1.4'], 'licence.pdf', { type: 'application/pdf' });
    await userEvent.upload(input, f);
    await waitFor(() => expect(refs.upload).toHaveBeenCalledTimes(1));
    expect(refs.upload.mock.calls[0][0]).toEqual({ provider: NEW_UUID, file: f });
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(toast).toHaveBeenCalledWith('Document saved.');
  });

  it('a wrong file type is refused before any upload', async () => {
    const { refs } = setup(true);
    const input = screen.getByLabelText('Staff document file') as HTMLInputElement;
    await userEvent.upload(input, new File(['x'], 'notes.txt', { type: 'text/plain' }), { applyAccept: false });
    expect(refs.upload).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith('Use a PDF, JPG or PNG file.', 'warning');
  });

  it('Documents section has Upload for Manage; no next-steps card when not just added; view only = no upload', () => {
    const { unmount } = setup(false);
    expect(screen.queryByRole('region', { name: 'Next: credentials and documents' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Upload document' })).toBeInTheDocument();
    unmount();
    setup(true, false);
    expect(screen.queryByRole('button', { name: 'Upload document' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Next: credentials and documents' })).not.toBeInTheDocument();
  });
});
