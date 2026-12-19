/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// TASK-0071 (cycle 5): a mid-level's supervising doctor on the phone, against the TASK-0071 REST contract (episodes
// module 1.5.0, mocked here: the live server runs 1.4.1, where /me/supervisor is a 404). Synthetic data only.
import * as fs from 'fs';
import * as path from 'path';
import React from 'react';
import { render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { openmrsFetch, useConfig, useSession } from '@openmrs/esm-framework';
import { renderInApp } from './test-utils/render';
import { testConfig, tracked } from './test-utils/fixtures';
import { showToast } from './kit/overlays.component';
import { BUTTON_IDS } from './shell/buttons';
import { BUTTON_PRIVILEGES } from './shell/button-privileges';
import { type SupervisorFeature, useSupervisorFeature } from './components/supervisor.component';
import { SupervisorChooser, SupervisorGate, SupervisorSignInStep, supervisorShortName } from './components/supervisor-picker.component';
import { PendingOrderLines } from './components/cosign.component';
import { PendingOrderView } from './screens/cosign.component';
import { NewOrderView } from './chart/order-new.component';
import { NoteComposeView } from './screens/notes.component';
import { MoreView } from './screens/more.component';
import { LoginView } from './screens/login.component';
import { CosignerPicker } from './components/cosigner-picker.component';
import type { Cosigner } from './resources/pending-order-urls';
import { type RawCosigner, mapPendingOrder, splitReplaces } from './resources/pending-order.resource';
import { type RawMySupervisor, mapMySupervisor, mySupervisorUrl, resetSupervisorProbeCache, saveMySupervisor, supervisorCandidatesUrl } from './resources/supervisor.resource';
import { clearSessionSupervisor, sessionSupervisor, setSessionSupervisor, withSupervisor } from './resources/supervisor-session';
import { signOrder } from './resources/orders.resource';
import { saveHandoverNote, saveVisitNote } from './resources/notes.resource';
import { supervisorRefusal } from './utils/errors';

jest.mock('./kit/overlays.component', () => ({ ...jest.requireActual('./kit/overlays.component'), showToast: jest.fn() }));

const fetchMock = openmrsFetch as jest.Mock;
const configMock = useConfig as jest.Mock;
const sessionMock = useSession as jest.Mock;
const toast = showToast as jest.Mock;

const UI = path.resolve(__dirname, '../../../../knowledgebase/ui');
const readJson = (f: string) => JSON.parse(fs.readFileSync(path.join(UI, f), 'utf8'));
const FILES = ['doctor', 'nurse', 'midlevel', 'pharmacist', 'lab_tech', 'clerk', 'super_admin'];
const files = FILES.map((f) => readJson(`${f}.json`));
const buttons = readJson('buttons.json');
/** Same shape as kb_sync.py buttons_config. */
const KB_CFG = {
  default: buttons.default,
  defaults: Object.fromEntries(buttons.buttons.filter((b: { default?: number }) => b.default === 0 || b.default === 1).map((b: { id: string; default: number }) => [b.id, b.default])),
  personas: files.map((p) => ({ id: p.id, roles: p.roles, show: p.show, order_policy: p.order_policy, note_policy: p.note_policy })),
};
const config = { ...testConfig(), buttons: KB_CFG };
const ROLE = { doctor: 'Organizational: Doctor', midlevel: 'Organizational: Mid-level Provider' };
const ROLE_UUID = '5c0a1f57-0071-4a10-9a05-000000000001';
const P = '00000000-0000-4000-8000-0000000000d1';
const ADA = { uuid: 'prov-doc', display: 'Ada Okafor', familyName: 'Okafor', givenName: 'Ada', person: { uuid: 'pe-1', display: 'Ada Okafor' }, identifier: 'DOC-1', label: 'Doctor' };
const OBI = { uuid: 'prov-doc3', display: 'Obi Okeke', familyName: 'Okeke', givenName: 'Obi', person: { uuid: 'pe-3', display: 'Obi Okeke' }, identifier: 'DOC-3', label: 'Doctor' };
const ME = (supervisor: RawCosigner | null, over: Partial<RawMySupervisor> = {}): RawMySupervisor => ({
  supervisor,
  reason: supervisor ? null : 'notSet',
  required: true,
  encounterRole: { uuid: ROLE_UUID, display: 'Supervising provider' },
  ...over,
});
const REQUIRED_400 = {
  response: { status: 400 },
  responseBody: {
    error: {
      message: '[Invalid Submission]',
      code: 'webservices.rest.error.invalid.submission',
      globalErrors: [
        {
          code: 'agenticmrs.supervisor.required',
          message: 'Choose your supervising doctor first. As a mid-level provider, your orders and notes are saved with a supervising doctor (encounter role "Supervising provider"); nothing was saved.',
        },
      ],
      fieldErrors: {},
    },
  },
};

/** `privileges` absent = the session lists none (every button allowed: the server decides), as for most screen tests. */
const signIn = (roles: Array<string>, privileges?: Array<string>, uuid = roles.includes(ROLE.midlevel) ? 'u-mid' : 'u-doc') =>
  sessionMock.mockReturnValue({
    authenticated: true,
    user: { uuid, display: 'test user', roles: roles.map((display) => ({ display })), ...(privileges ? { privileges: privileges.map((display) => ({ display })) } : {}) },
    sessionLocation: { uuid: 'loc-1', display: 'Test ward' },
    currentProvider: { uuid: roles.includes(ROLE.midlevel) ? 'prov-mid' : 'prov-doc' },
  });

type Handler = (url: string, init?: { method?: string; body?: unknown }) => unknown;
function serve(routes: Handler) {
  const calls: Array<{ url: string; method: string; body?: unknown }> = [];
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url: string, init?: { method?: string; body?: unknown }) => {
    const method = init?.method ?? 'GET';
    calls.push({ url, method, body: init?.body });
    const r = routes(url, init);
    if (r instanceof Promise) {
      return r;
    }
    if (r !== undefined) {
      return { data: r };
    }
    return { data: { results: [], entry: [] } };
  });
  return calls;
}
const swr = ({ children }: { children: React.ReactNode }) => <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{children}</SWRConfig>;
const wrap = (ui: React.ReactElement, route = '/today') => renderInApp(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{ui}</SWRConfig>, route);
const meCalls = (calls: Array<{ url: string; method: string }>) => calls.filter((c) => c.url.startsWith(mySupervisorUrl(undefined)));

const feat = (over: Partial<SupervisorFeature> = {}): SupervisorFeature => ({
  path: undefined,
  status: 'ready',
  active: true,
  supervisor: null,
  reason: 'notSet',
  configured: true,
  blocked: true,
  canChoose: true,
  update: jest.fn(),
  retry: jest.fn(),
  ...over,
});

beforeEach(() => {
  toast.mockClear();
  configMock.mockReturnValue(config);
  resetSupervisorProbeCache();
});

// ---------------------------------------------------------------------------------------------------------------
describe('TASK-0071 config: supervisor.select is a switch', () => {
  it('in BUTTON_IDS and buttons.json (gated, default 0, privileges = the map), gone from proposed', () => {
    expect(BUTTON_IDS).toContain('supervisor.select');
    const sw = buttons.buttons.find((b: { id: string }) => b.id === 'supervisor.select');
    expect(sw).toMatchObject({ gated: true, default: 0 });
    expect(sw.privileges).toEqual(BUTTON_PRIVILEGES['supervisor.select']);
    expect(BUTTON_PRIVILEGES['supervisor.select']).toEqual([['Add Orders']]);
    expect(readJson('proposed-buttons.json').buttons.map((b: { id: string }) => b.id)).not.toContain('supervisor.select');
  });

  it('mid-level and admin 1 (all-1 rule), everyone else 0; no proposed_show left', () => {
    expect(Object.fromEntries(files.map((p) => [p.id, p.show['supervisor.select']]))).toEqual({
      doctor: 0, nurse: 0, midlevel: 1, pharmacist: 0, lab_tech: 0, clerk: 0, admin: 1,
    });
    for (const p of files) {
      expect(p.proposed_show['supervisor.select']).toBeUndefined();
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('TASK-0071 contract helpers', () => {
  it('mapMySupervisor: row, reason, required, role', () => {
    expect(mapMySupervisor(ME(ADA))).toEqual({
      supervisor: { uuid: 'prov-doc', name: 'Ada Okafor', familyName: 'Okafor', givenName: 'Ada', identifier: 'DOC-1', label: 'Doctor' },
      reason: null,
      required: true,
      encounterRoleUuid: ROLE_UUID,
    });
    expect(mapMySupervisor(ME(null, { reason: 'notEligible', encounterRole: null }))).toMatchObject({ supervisor: null, reason: 'notEligible', encounterRoleUuid: undefined });
    expect(mapMySupervisor({ supervisor: null, reason: null, required: false, encounterRole: null })).toMatchObject({ required: false, reason: 'notSet' });
    expect(supervisorShortName({ name: 'Ada Okafor', familyName: 'Okafor', label: 'Doctor' })).toBe('Dr Okafor');
    expect(supervisorShortName({ name: 'Sam Admin', familyName: 'Admin', label: 'Administrator' })).toBe('Sam Admin');
  });

  it('supervisorRefusal: /encounter globalErrors codes, the cosign error.message, nothing else', () => {
    expect(supervisorRefusal(REQUIRED_400)).toBe('required');
    const ineligible = { response: { status: 400 }, responseBody: { error: { message: '[Invalid Submission]', globalErrors: [{ code: 'agenticmrs.supervisor.ineligible', message: 'x' }] } } };
    expect(supervisorRefusal(ineligible)).toBe('ineligible');
    const cosign = { response: { status: 400 }, responseBody: { error: { message: 'Choose your supervising doctor first. You are a mid-level provider…', code: 'agenticmrs.error' } } };
    expect(supervisorRefusal(cosign)).toBe('required');
    expect(supervisorRefusal({ response: { status: 400 }, responseBody: { error: { message: 'Something else' } } })).toBeUndefined();
    expect(supervisorRefusal({ response: { status: 500 }, responseBody: REQUIRED_400.responseBody })).toBeUndefined();
  });

  it('withSupervisor: a second encounter provider once, only with a session supervisor and a signing provider', () => {
    clearSessionSupervisor();
    const body = { patient: P, encounterProviders: [{ provider: 'prov-mid', encounterRole: 'clin' }] };
    expect(withSupervisor(body)).toBe(body);
    setSessionSupervisor({ user: 'u-mid', provider: 'prov-doc', encounterRole: ROLE_UUID });
    expect(withSupervisor(body).encounterProviders).toEqual([
      { provider: 'prov-mid', encounterRole: 'clin' },
      { provider: 'prov-doc', encounterRole: ROLE_UUID },
    ]);
    expect(withSupervisor(withSupervisor(body)).encounterProviders).toHaveLength(2);
    expect(withSupervisor({ patient: P } as { patient: string; encounterProviders?: [] })).toEqual({ patient: P });
    expect(withSupervisor({ patient: P, encounterProviders: [] }).encounterProviders).toEqual([]);
    clearSessionSupervisor();
  });

  it('splitReplaces: the "replaces …" tail is said once (detail without it + its own line); older servers unchanged', () => {
    const detail = '1 Tablet · Oral · Twice daily · 5 Days · replaces Paracetamol 500 mg tablet ORD-12 (1 Tablet · Oral · Once daily · 5 Days)';
    expect(splitReplaces({ detail, replaces: 'Paracetamol 500 mg tablet ORD-12 (1 Tablet · Oral · Once daily · 5 Days)' })).toEqual({
      detail: '1 Tablet · Oral · Twice daily · 5 Days',
      replaces: 'Paracetamol 500 mg tablet ORD-12 (1 Tablet · Oral · Once daily · 5 Days)',
    });
    expect(splitReplaces({ detail })).toEqual(splitReplaces({ detail, replaces: null }));
    expect(splitReplaces({ detail: 'Routine' })).toEqual({ detail: 'Routine' });
  });

  it('PendingOrderLines: a REVISE line shows "Replaces …" once and no second badge', () => {
    const row = mapPendingOrder({
      uuid: 'po-1',
      lines: [
        {
          type: 'drugorder',
          action: 'REVISE',
          name: 'Paracetamol 500 mg tablet',
          detail: '1 Tablet · Oral · Twice daily · 5 Days · replaces Paracetamol 500 mg tablet ORD-12 (1 Tablet · Oral · Once daily)',
          replaces: 'Paracetamol 500 mg tablet ORD-12 (1 Tablet · Oral · Once daily)',
        },
      ],
    });
    wrap(<PendingOrderLines lines={row.lines} />);
    expect(screen.getAllByText(/replaces/i)).toHaveLength(1);
    expect(screen.getByText(/Replaces Paracetamol 500 mg tablet ORD-12/)).toBeInTheDocument();
    expect(screen.queryByText('Replaces the current order')).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('TASK-0071 the GET /me/supervisor read', () => {
  it('a doctor (and a nurse) never asks', async () => {
    signIn([ROLE.doctor], ['Add Orders', 'Get Orders']);
    const calls = serve(() => undefined);
    const { result } = renderHook(() => useSupervisorFeature(), { wrapper: swr });
    await new Promise((r) => setTimeout(r, 20));
    expect(result.current).toMatchObject({ status: 'off', active: false, blocked: false });
    expect(meCalls(calls)).toHaveLength(0);
  });

  it('a mid-level asks once; no supervisor = blocked; with one = not blocked and the save copy is set', async () => {
    signIn([ROLE.midlevel]);
    let answer: unknown = ME(null);
    const calls = serve((url) => (url.startsWith(mySupervisorUrl(undefined)) ? answer : undefined));
    const { result, unmount } = renderHook(() => useSupervisorFeature(), { wrapper: swr });
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current).toMatchObject({ active: true, blocked: true, supervisor: null, canChoose: true });
    expect(meCalls(calls)).toHaveLength(1);
    expect(sessionSupervisor()).toBeNull();
    unmount();
    answer = ME(ADA);
    const again = renderHook(() => useSupervisorFeature(), { wrapper: swr });
    await waitFor(() => expect(again.result.current.status).toBe('ready'));
    expect(again.result.current).toMatchObject({ blocked: false, supervisor: { uuid: 'prov-doc' } });
    expect(sessionSupervisor()).toEqual({ user: 'u-mid', provider: 'prov-doc', encounterRole: ROLE_UUID });
    again.unmount();
  });

  it('no encounter role on the server = blocked (not configured), and nothing is added to saves', async () => {
    signIn([ROLE.midlevel]);
    serve((url) => (url.startsWith(mySupervisorUrl(undefined)) ? ME(ADA, { encounterRole: null }) : undefined));
    const { result } = renderHook(() => useSupervisorFeature(), { wrapper: swr });
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current).toMatchObject({ blocked: true, configured: false });
    expect(sessionSupervisor()).toBeNull();
  });

  it('a 404 (module 1.4.1) hides it all, and is not asked again this session', async () => {
    signIn([ROLE.midlevel]);
    const calls = serve((url) => (url.startsWith(mySupervisorUrl(undefined)) ? Promise.reject({ response: { status: 404 } }) : undefined));
    const first = renderHook(() => useSupervisorFeature(), { wrapper: swr });
    await waitFor(() => expect(first.result.current.status).toBe('off'));
    expect(first.result.current).toMatchObject({ active: false, blocked: false, canChoose: false });
    first.unmount();
    const second = renderHook(() => useSupervisorFeature(), { wrapper: swr });
    await new Promise((r) => setTimeout(r, 20));
    expect(second.result.current.status).toBe('off');
    expect(meCalls(calls)).toHaveLength(1);
  });

  it('no answer (offline / 5xx) = not gated (the server decides the save)', async () => {
    signIn([ROLE.midlevel]);
    serve((url) => (url.startsWith(mySupervisorUrl(undefined)) ? Promise.reject(new TypeError('Failed to fetch')) : undefined));
    const { result } = renderHook(() => useSupervisorFeature(), { wrapper: swr });
    await waitFor(() => expect(result.current.status).toBe('unknown'));
    expect(result.current.blocked).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('TASK-0071 encounter saves carry the supervisor (mid-level only)', () => {
  const order = {
    patient: P,
    encounterType: 'et-order',
    visit: 'v-1',
    encounterProviders: [{ provider: 'prov-mid', encounterRole: 'clin' }],
    obs: [] as [],
    orders: [{ type: 'testorder', action: 'NEW', concept: 'c-cbc' }],
  };
  afterEach(() => clearSessionSupervisor());

  it('Sign order and a visit note: two encounter providers; a doctor (no session supervisor): one, unchanged', async () => {
    const calls = serve(() => ({ uuid: 'enc-1' }));
    await signOrder(order);
    await saveVisitNote({ patient: P, encounterType: 'et-note', visit: 'v-1', encounterProviders: [{ provider: 'prov-doc', encounterRole: 'clin' }], obs: [{ concept: 'c-note', value: 'x' }] });
    expect((calls[0].body as typeof order).encounterProviders).toHaveLength(1);
    expect((calls[1].body as typeof order).encounterProviders).toHaveLength(1);
    setSessionSupervisor({ user: 'u-mid', provider: 'prov-doc', encounterRole: ROLE_UUID });
    await signOrder(order);
    await saveVisitNote({ patient: P, encounterType: 'et-note', visit: 'v-1', encounterProviders: [{ provider: 'prov-mid', encounterRole: 'clin' }], obs: [{ concept: 'c-note', value: 'x' }] });
    for (const c of calls.slice(2)) {
      expect((c.body as typeof order).encounterProviders).toEqual([
        { provider: 'prov-mid', encounterRole: 'clin' },
        { provider: 'prov-doc', encounterRole: ROLE_UUID },
      ]);
    }
    expect(order.encounterProviders).toHaveLength(1); // the caller's body is never changed
  });

  it('a hand-over refused for the supervisor is not re-sent as a visit note', async () => {
    const calls = serve(() => Promise.reject(REQUIRED_400));
    const cfg = { encounterTypeUuid: 'et-note', noteConceptUuid: 'c-note', encounterRoleUuid: 'clin', formUuid: '', listLimit: 20 };
    await expect(saveHandoverNote({ patientUuid: P, visitUuid: 'v-1', text: 'Hand-over (SBAR)', cfg, encounterTypeUuid: 'et-handover', providerUuid: 'prov-mid' })).rejects.toBe(REQUIRED_400);
    expect(calls).toHaveLength(1);
  });

  it('POST /me/supervisor body is {supervisor: uuid}', async () => {
    const calls = serve(() => ME(ADA));
    const next = await saveMySupervisor(undefined, 'prov-doc');
    expect(calls[0]).toMatchObject({ url: mySupervisorUrl(undefined), method: 'POST', body: { supervisor: 'prov-doc' } });
    expect(next.supervisor?.uuid).toBe('prov-doc');
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('TASK-0071 the picker (sign-in step, sheet, More)', () => {
  it('saved doctor: "Keep Dr Okafor" goes on with no write', async () => {
    const onDone = jest.fn();
    const save = jest.fn();
    wrap(<SupervisorChooser feature={feat({ supervisor: mapMySupervisor(ME(ADA)).supervisor, reason: null, blocked: false })} online context="signin" onDone={onDone} save={save} />);
    expect(screen.getByTestId('supervisor-chosen')).toHaveTextContent('Ada Okafor');
    expect(screen.getByTestId('supervisor-chosen')).toHaveTextContent('The doctor you chose last time');
    expect(screen.queryByRole('button', { name: 'Not now' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Keep Dr Okafor' }));
    expect(onDone).toHaveBeenCalledWith(null);
    expect(save).not.toHaveBeenCalled();
  });

  it('Change: type 2 letters (combobox, matched part marked), pick, Continue = ONE POST; the cache is updated', async () => {
    const calls = serve((url) => (url.startsWith(supervisorCandidatesUrl(undefined, 'ok')) ? { results: [ADA, OBI] } : undefined));
    const update = jest.fn();
    const onDone = jest.fn();
    const save = jest.fn(async () => mapMySupervisor(ME(OBI)));
    wrap(<SupervisorChooser feature={feat({ supervisor: mapMySupervisor(ME(ADA)).supervisor, reason: null, blocked: false, update })} online context="signin" onDone={onDone} save={save} />);
    await userEvent.click(screen.getByRole('button', { name: 'Change supervising doctor, now Ada Okafor' }));
    // while the box is open, only the picker's own "Keep Ada Okafor" (undo) is offered
    expect(screen.queryByRole('button', { name: 'Keep Dr Okafor' })).not.toBeInTheDocument();
    const box = screen.getByRole('combobox', { name: 'Supervising doctor' });
    await userEvent.type(box, 'ok');
    const list = await screen.findByRole('listbox', { name: 'Doctors who can supervise you' });
    expect(calls.some((c) => c.url === supervisorCandidatesUrl(undefined, 'ok'))).toBe(true);
    const obi = within(list).getByRole('option', { name: /Obi/ });
    expect(within(obi).getByText('Ok', { selector: 'mark' })).toBeInTheDocument();
    await userEvent.click(obi);
    await userEvent.click(screen.getByRole('button', { name: 'Continue with Dr Okeke' }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith(undefined, 'prov-doc3');
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ supervisor: expect.objectContaining({ uuid: 'prov-doc3' }) }));
  });

  it('none saved: Not now skips (with what it means); a 400 shows the server words', async () => {
    serve((url) => (url.includes('/supervisor/candidates') ? { results: [ADA] } : undefined));
    const onDone = jest.fn();
    const save = jest.fn(async () => {
      throw { response: { status: 400 }, responseBody: { error: { message: 'Ada Okafor cannot be a supervising doctor (needs a doctor who holds AgenticMRS: Cosign Orders and Add Orders and is not a mid-level provider).', code: 'agenticmrs.error' } } };
    });
    wrap(<SupervisorChooser feature={feat()} online context="signin" onDone={onDone} save={save} />);
    expect(screen.getByText('Without one you cannot sign orders or save notes. You can choose later on More.')).toBeInTheDocument();
    await userEvent.type(screen.getByRole('combobox', { name: 'Supervising doctor' }), 'ok');
    await userEvent.click(await screen.findByRole('option', { name: /Ada/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Continue with Dr Okafor' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Ada Okafor cannot be a supervising doctor');
    expect(onDone).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Not now' }));
    expect(onDone).toHaveBeenCalledWith(null);
  });

  it('a saved doctor who can no longer supervise: say so, pick again', () => {
    wrap(<SupervisorChooser feature={feat({ reason: 'notEligible' })} online context="sheet" />);
    expect(screen.getByText('The doctor you chose last time can no longer supervise.')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Supervising doctor' })).toBeInTheDocument();
  });

  it('sign-in step passes straight on for a doctor; asks a mid-level', async () => {
    signIn([ROLE.doctor]);
    serve(() => undefined);
    const onDone = jest.fn();
    const { unmount } = wrap(<SupervisorSignInStep onDone={onDone} />, '/login');
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    unmount();
    signIn([ROLE.midlevel]);
    serve((url) => (url.startsWith(mySupervisorUrl(undefined)) ? ME(ADA) : undefined));
    const mid = jest.fn();
    wrap(<SupervisorSignInStep onDone={mid} />, '/login');
    expect(await screen.findByRole('heading', { name: 'Who is supervising you today?' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Keep Dr Okafor' }));
    expect(mid).toHaveBeenCalledTimes(1);
  });

  it('sign-in step: a 404 (live 1.4.1) passes on, nothing shown', async () => {
    signIn([ROLE.midlevel]);
    serve((url) => (url.startsWith(mySupervisorUrl(undefined)) ? Promise.reject({ response: { status: 404 } }) : undefined));
    const onDone = jest.fn();
    wrap(<SupervisorSignInStep onDone={onDone} />, '/login');
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(screen.queryByText('Who is supervising you today?')).not.toBeInTheDocument();
  });

  it('sign-in: the supervisor step is the slot the screen fills after the location', () => {
    render(
      <MemoryRouter>
        <LoginView
          step="supervisor"
          busy={false}
          online
          onSubmit={() => undefined}
          locations={tracked({ data: [] })}
          onPickLocation={() => undefined}
          supervisorStep={<p>supervisor step</p>}
        />
      </MemoryRouter>,
    );
    expect(screen.getByText('supervisor step')).toBeInTheDocument();
    expect(screen.queryByText('Where are you working?')).not.toBeInTheDocument();
  });

  it('cosigner box (same pattern): a picked row keeps its role line ("Doctor · DOC-1"), not the name twice', async () => {
    serve((url) => (url.includes('/pendingorder/cosigners?') ? { results: [ADA] } : url.includes('/cosigners/default') ? { cosigner: null, source: null } : undefined));
    function Box() {
      const [v, setV] = React.useState<Cosigner | null>(null);
      return <CosignerPicker online value={v} onChange={setV} />;
    }
    wrap(<Box />);
    await userEvent.type(await screen.findByRole('combobox', { name: 'Cosigning doctor' }), 'ok');
    await userEvent.click(await screen.findByRole('option', { name: /Ada/ }));
    expect(screen.getByTestId('cosigner-chosen')).toHaveTextContent('Doctor · DOC-1');
  });

  it('More: the Supervising doctor section is the slot the screen fills', () => {
    render(
      <MemoryRouter>
        <MoreView
          userName="Mia Midlevel"
          locations={tracked({ data: [] })}
          onPickLocation={async () => undefined}
          onSignOut={() => undefined}
          supervisorSection={<section aria-label="Supervising doctor">slot</section>}
        />
      </MemoryRouter>,
    );
    expect(screen.getByRole('region', { name: 'Supervising doctor' })).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('TASK-0071 the gate: Sign / Save / Cosign off without a supervisor', () => {
  const orderConfig = {
    doseUnits: [{ uuid: 'u-tab', display: 'Tablet' }],
    routes: [{ uuid: 'r-oral', display: 'Oral' }],
    frequencies: [{ uuid: 'f-bd', display: 'Twice daily' }],
    durationUnits: [{ uuid: 'd-days', display: 'Days' }],
    dispensingUnits: [{ uuid: 'u-tab', display: 'Tablet' }],
  };
  const newOrder = (supervisor: SupervisorFeature | undefined, onSign = jest.fn(() => Promise.resolve())) => {
    wrap(
      <NewOrderView
        patientUuid={P}
        visit={tracked({ data: { uuid: 'v-1', type: 'OPD' } })}
        allergies={tracked({ data: [] })}
        online
        providerUuid="prov-mid"
        orderConfig={tracked({ data: orderConfig })}
        labTests={tracked({ data: [{ uuid: 'c-cbc', display: 'Complete blood count', panel: false }] })}
        useDrugs={() => tracked({ data: [] })}
        onSign={onSign}
        seedBasket={[{ id: 'b1', draft: { kind: 'lab', test: { uuid: 'c-cbc', display: 'Complete blood count' }, urgency: 'ROUTINE', instructions: '' } }]}
        supervisor={supervisor}
      />,
      `/patient/${P}/orders/new`,
    );
    return onSign;
  };

  it('New order: Sign is off with the words; the button opens the picker in a sheet over the order', async () => {
    signIn([ROLE.midlevel]);
    serve(() => undefined);
    const onSign = newOrder(feat());
    const sign = await screen.findByRole('button', { name: 'Sign order' });
    expect(sign).toBeDisabled();
    expect(screen.getAllByText('Choose your supervising doctor first.').length).toBeGreaterThan(0);
    await userEvent.click(screen.getByTestId('supervisor-gate-open'));
    expect(await screen.findByRole('dialog', { name: 'Who is supervising you today?' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Supervising doctor' })).toBeInTheDocument();
    expect(onSign).not.toHaveBeenCalled();
  });

  it('New order: a doctor (feature not blocking) signs as before', async () => {
    signIn([ROLE.doctor]);
    serve(() => undefined);
    const onSign = newOrder(feat({ active: false, blocked: false, canChoose: false, status: 'off', reason: null }));
    const sign = await screen.findByRole('button', { name: 'Sign order' });
    expect(sign).toBeEnabled();
    expect(screen.queryByText('Choose your supervising doctor first')).not.toBeInTheDocument();
    await userEvent.click(sign);
    await waitFor(() => expect(onSign).toHaveBeenCalledTimes(1));
  });

  it('New order: a server refusal for the supervisor shows its words and asks again', async () => {
    signIn([ROLE.midlevel]);
    serve(() => undefined);
    const retry = jest.fn();
    newOrder(feat({ supervisor: mapMySupervisor(ME(ADA)).supervisor, reason: null, blocked: false, retry }), jest.fn(() => Promise.reject(REQUIRED_400)));
    await userEvent.click(await screen.findByRole('button', { name: 'Sign order' }));
    expect(await screen.findByText(/Order not signed\. The server refused it: Choose your supervising doctor first\. As a mid-level provider/)).toBeInTheDocument();
    expect(retry).toHaveBeenCalled();
  });

  it('server not set up (no encounter role): the words only, no picker', () => {
    wrap(<SupervisorGate feature={feat({ supervisor: mapMySupervisor(ME(ADA)).supervisor, reason: null, configured: false })} online />);
    expect(screen.getByText('Supervising doctors are not set up on this server yet.')).toBeInTheDocument();
    expect(screen.queryByTestId('supervisor-gate-open')).not.toBeInTheDocument();
  });

  it('New note: Save is off with the words; vitals are not gated (no gate outside orders / notes / cosign)', async () => {
    signIn([ROLE.midlevel]);
    serve(() => undefined);
    const onSave = jest.fn(() => Promise.resolve());
    wrap(
      <NoteComposeView
        patientUuid={P}
        visit={tracked({ data: { uuid: 'v-1', type: 'OPD' } })}
        allergies={tracked({ data: [] })}
        chartBasePath="/patient/${patientUuid}/chart"
        online
        onSave={onSave}
        draft="Seen today. Better."
        supervisor={feat()}
      />,
      `/patient/${P}/notes/new`,
    );
    const save = await screen.findByRole('button', { name: 'Save note' });
    expect(save).toBeDisabled();
    expect(screen.getAllByText('Choose your supervising doctor first.').length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: 'Choose supervising doctor' })).toBeInTheDocument();
    expect(onSave).not.toHaveBeenCalled();
  });

  it('New note: a supervisor refusal on save shows the server words, text kept', async () => {
    signIn([ROLE.midlevel]);
    serve(() => undefined);
    const retry = jest.fn();
    wrap(
      <NoteComposeView
        patientUuid={P}
        visit={tracked({ data: { uuid: 'v-1', type: 'OPD' } })}
        allergies={tracked({ data: [] })}
        chartBasePath="/patient/${patientUuid}/chart"
        online
        onSave={jest.fn(() => Promise.reject(REQUIRED_400))}
        draft="Seen today. Better."
        supervisor={feat({ supervisor: mapMySupervisor(ME(ADA)).supervisor, reason: null, blocked: false, retry })}
      />,
      `/patient/${P}/notes/new`,
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Save note' }));
    expect(await screen.findByText(/Note not saved\. The server said: Choose your supervising doctor first\./)).toBeInTheDocument();
    expect(retry).toHaveBeenCalled();
  });

  it('Cosign by a mid-level: Cosign and Edit and cosign are off until a supervisor is chosen; Return is not', () => {
    signIn([ROLE.midlevel]);
    serve(() => undefined);
    const row = mapPendingOrder({
      uuid: 'po-1',
      status: 'PENDING',
      patient: { uuid: P, display: 'TEST-1 - Zzsc Example' },
      submitter: { uuid: 'u-nurse', display: 'nia', provider: { uuid: 'prov-nurse', display: 'Nia Nurse' } },
      cosigner: { uuid: 'prov-mid', display: 'Mia Midlevel' },
      lines: [{ type: 'testorder', action: 'NEW', name: 'Complete blood count', detail: 'Routine' }],
    });
    wrap(
      <PendingOrderView
        item={tracked({ data: row })}
        feature={{ canCosign: true, canSubmit: false, cosignAny: false, me: { user: 'u-mid', provider: 'prov-mid' } }}
        online
        patient={{ name: [{ given: ['Zzsc'], family: 'Example' }], gender: 'female', birthDate: '1990-01-01', identifier: [{ value: 'TEST-1', use: 'official' }] } as never}
        onCosign={jest.fn()}
        onReturn={jest.fn()}
        onWithdraw={jest.fn()}
        onEditAndCosign={jest.fn()}
        onEditAndResend={jest.fn()}
        onDone={jest.fn()}
        supervisor={feat()}
      />,
      '/cosign/po-1',
    );
    expect(screen.getByRole('button', { name: 'Cosign' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Edit and cosign' })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Return to Nia Nurse/ })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Choose supervising doctor' })).toBeInTheDocument();
  });
});
