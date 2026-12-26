/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// TASK-0085b: ordering is blocked only by an administrator ("Not credentialed" / "Deactivated"); an expired licence or
// DEA registration is a note, never a block (owner, 2026-12-24). Against the "REST contract for the phone" in
// harness/board/TASK-0085.md (episodes 1.9.1, mocked here). FICTITIOUS staff and patients only.
import * as fs from 'fs';
import * as path from 'path';
import React from 'react';
import { renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SWRConfig } from 'swr';
import { openmrsFetch, useConfig, useSession } from '@openmrs/esm-framework';
import { renderInApp } from './test-utils/render';
import { testConfig, tracked } from './test-utils/fixtures';
import { ok } from './design-gallery/fixtures';
import { showToast } from './kit/overlays.component';
import { BUTTON_PRIVILEGES } from './shell/button-privileges';
import { NewOrderView, type NewOrderViewProps } from './chart/order-new.component';
import { PendingOrderView } from './screens/cosign.component';
import type { CosignFeature } from './components/cosign.component';
import { type PendingOrderItem, type RawPendingOrder, mapPendingOrder } from './resources/pending-order.resource';
import type { OrderEntryConfig } from './resources/orders.resource';
import {
  ORDERING_MIN_VERSION,
  type OrderingFeature,
  type OrderingStatus,
  orderingRefusal,
  orderingStatusUrl,
  parseOrderingBlock,
  parseOrderingStatus,
  useOrderingStatus,
} from './resources/ordering-status.resource';
import {
  type CredConfig,
  type ProviderDetail,
  type ProviderRow,
  MANAGE_CREDENTIALS,
  VIEW_CREDENTIALS,
  credBase,
  deactivateProvider,
  historyUrl,
  providersUrl,
  providersInactiveUrl,
  reactivateProvider,
  setOrderingPrivileges,
} from './resources/credentialing.resource';
import { type OrderingApi, StaffDetailView } from './credentialing/staff-detail.component';
import { CredentialingHomeView } from './credentialing/credentialing-home.component';
import { HistorySheet, actionWord, changeLine } from './credentialing/history-sheet.component';
import { useCredT } from './credentialing/shared.component';

jest.mock('./kit/overlays.component', () => ({ ...jest.requireActual('./kit/overlays.component'), showToast: jest.fn() }));

const fetchMock = openmrsFetch as jest.Mock;
const sessionMock = useSession as jest.Mock;
const toast = showToast as jest.Mock;
const configMock = useConfig as jest.Mock;

// the knowledgebase persona switches (same shape as kb_sync.py buttons_config): Send for cosign shows for a nurse
const UI = path.resolve(__dirname, '../../../../knowledgebase/ui');
const readJson = (f: string) => JSON.parse(fs.readFileSync(path.join(UI, f), 'utf8'));
const personaFiles = ['doctor', 'nurse', 'midlevel', 'pharmacist', 'lab_tech', 'clerk', 'super_admin'].map((f) => readJson(`${f}.json`));
const kbButtons = readJson('buttons.json');
const KB_CONFIG = {
  ...testConfig(),
  buttons: {
    default: kbButtons.default,
    defaults: Object.fromEntries(kbButtons.buttons.filter((b: { default?: number }) => b.default === 0 || b.default === 1).map((b: { id: string; default: number }) => [b.id, b.default])),
    personas: personaFiles.map((p) => ({ id: p.id, roles: p.roles, show: p.show, order_policy: p.order_policy, note_policy: p.note_policy })),
  },
};
const PRIVS: Record<string, Array<string>> = {
  'Organizational: Nurse': ['Get Orders', 'AgenticMRS: Submit Orders For Cosign', 'Get Concepts', 'Get Providers'],
  'Organizational: Doctor': ['Get Orders', 'AgenticMRS: Cosign Orders', ...BUTTON_PRIVILEGES['order.cosign']![0], ...BUTTON_PRIVILEGES['order.new']![0]],
};
const asRole = (role: string, provider: string) => {
  configMock.mockReturnValue(KB_CONFIG);
  sessionMock.mockReturnValue({
    authenticated: true,
    user: { uuid: `u-${provider}`, display: 'test user', roles: [{ display: role }], privileges: (PRIVS[role] ?? []).map((display) => ({ display })) },
    currentProvider: { uuid: provider },
  });
};

const MODULE = '/ws/rest/v1/module/agenticmrsepisodes?v=custom:(uuid,version,started)';
const P = '00000000-0000-4000-8000-000000000085';

const refused = (code: string, message?: string, where: 'global' | 'top' = 'global') => ({
  response: { status: 400 },
  responseBody: {
    error:
      where === 'global'
        ? { message: '[Invalid Submission]', code: 'webservices.rest.error.invalid.submission', globalErrors: [{ code, ...(message ? { message } : {}) }], fieldErrors: {} }
        : { code, message: message ? `[${message}]` : undefined },
  },
});

const status = (over: Partial<OrderingStatus> = {}): OrderingStatus => ({
  canOrder: true,
  state: 'active',
  reason: null,
  changedAt: null,
  provider: { uuid: 'prov-doc', display: 'Test Doctor-Two' },
  notices: [],
  ...over,
});
const feat = (s: OrderingStatus | undefined, retry = jest.fn()): OrderingFeature => ({ status: s, retry });

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({ data: { results: [] } });
  toast.mockReset();
  configMock.mockReturnValue(testConfig());
  sessionMock.mockReturnValue({
    authenticated: true,
    user: { uuid: 'u-admin', display: 'admin', privileges: [VIEW_CREDENTIALS, MANAGE_CREDENTIALS].map((p) => ({ display: p, name: p })), roles: [] },
    currentProvider: { uuid: 'prov-admin' },
  });
});

// ------------------------------------------------------------------------------------------------- resource

describe('TASK-0085 ordering resource', () => {
  it('parses the ordering block; absent (older server) = undefined, never "blocked"', () => {
    expect(parseOrderingBlock(undefined)).toBeUndefined();
    expect(parseOrderingBlock({ canOrder: false, state: 'not_credentialed', privileges: 'not_credentialed', reason: 'Under review', changedBy: { uuid: 'u1', display: 'Clinic Admin' }, changedAt: '2026-12-24T10:15:30.000+0530' })).toEqual({
      canOrder: false,
      state: 'not_credentialed',
      privileges: 'not_credentialed',
      reason: 'Under review',
      changedBy: { uuid: 'u1', display: 'Clinic Admin' },
      changedAt: '2026-12-24T10:15:30.000+0530',
    });
    // an unknown state is not guessed as blocked: canOrder decides
    expect(parseOrderingBlock({ canOrder: true, state: 'weird' })).toMatchObject({ canOrder: true, state: 'active' });
    expect(parseOrderingBlock({ canOrder: false, state: 'deactivated' })).toMatchObject({ canOrder: false, state: 'deactivated', privileges: 'credentialed' });
  });

  it('parses own status: notices kept (known codes only), noProvider', () => {
    const s = parseOrderingStatus({
      canOrder: true,
      state: 'active',
      provider: { uuid: 'p', display: 'X' },
      notices: [{ code: 'licenceExpired', date: '2026-11-30' }, { code: 'deaExpiring', date: '2027-01-15' }, { code: 'bogus', date: '2027-01-01' }],
    });
    expect(s.notices.map((n) => n.code)).toEqual(['licenceExpired', 'deaExpiring']);
    expect(parseOrderingStatus({ canOrder: false, state: 'noProvider', provider: null })).toMatchObject({ canOrder: false, state: 'noProvider', provider: null });
  });

  it('every guard code is recognised (globalErrors or error.code); other 400s are not', () => {
    for (const c of ['providerNotCredentialed', 'providerDeactivated', 'supervisorNotPrivileged', 'submitterNotPrivileged', 'cosignerNotPrivileged']) {
      expect(orderingRefusal(refused(`agenticmrs.ordering.${c}`, 'Words.'))).toEqual({ code: c, message: 'Words.' });
      expect(orderingRefusal(refused(`agenticmrs.ordering.${c}`, 'Top words.', 'top'))).toEqual({ code: c, message: 'Top words.' });
    }
    expect(orderingRefusal(refused('agenticmrs.supervisor.required', 'x'))).toBeUndefined();
    expect(orderingRefusal({ response: { status: 500 } })).toBeUndefined();
    expect(orderingRefusal(refused('agenticmrs.ordering.providerDeactivated'))).toEqual({ code: 'providerDeactivated', message: undefined });
  });

  it('gating: module older than 1.9.1 = no status read; 1.9.1 = one GET /ordering/status', async () => {
    expect(ORDERING_MIN_VERSION).toBe('1.9.1');
    const wrapper = ({ children }: { children: React.ReactNode }) => <SWRConfig value={{ provider: () => new Map() }}>{children}</SWRConfig>;
    fetchMock.mockImplementation(async (url: string) => (url === MODULE ? { data: { version: '1.9.0', started: true } } : { data: status({ canOrder: false, state: 'deactivated' }) }));
    const old = renderHook(() => useOrderingStatus(true), { wrapper });
    await waitFor(() => expect(fetchMock.mock.calls.some((c) => String(c[0]) === MODULE)).toBe(true));
    await new Promise((r) => setTimeout(r, 20));
    expect(old.result.current.status).toBeUndefined();
    expect(fetchMock.mock.calls.some((c) => String(c[0]) === orderingStatusUrl)).toBe(false);
    old.unmount();

    fetchMock.mockReset();
    fetchMock.mockImplementation(async (url: string) => (url === MODULE ? { data: { version: '1.9.1', started: true } } : url === orderingStatusUrl ? { data: status({ canOrder: false, state: 'deactivated' }) } : { data: {} }));
    const now = renderHook(() => useOrderingStatus(true), { wrapper });
    await waitFor(() => expect(now.result.current.status).toMatchObject({ canOrder: false, state: 'deactivated' }));
    expect(fetchMock.mock.calls.filter((c) => String(c[0]) === orderingStatusUrl)).toHaveLength(1);
    now.unmount();

    fetchMock.mockReset();
    const off = renderHook(() => useOrderingStatus(false), { wrapper });
    await new Promise((r) => setTimeout(r, 20));
    expect(off.result.current.status).toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('admin writes: one POST each, body as the contract, reason trimmed', async () => {
    fetchMock.mockResolvedValue({ data: { canOrder: false, state: 'not_credentialed', privileges: 'not_credentialed', reason: 'Under review' } });
    const r = await setOrderingPrivileges('prov-0002', 'not_credentialed', '  Under review ');
    expect(r).toMatchObject({ canOrder: false, state: 'not_credentialed' });
    expect(fetchMock).toHaveBeenLastCalledWith(`${credBase}/provider/prov-0002/ordering`, expect.objectContaining({ method: 'POST', body: { privileges: 'not_credentialed', reason: 'Under review' } }));
    await deactivateProvider('prov-0002', 'Left the organisation');
    expect(fetchMock).toHaveBeenLastCalledWith(`${credBase}/provider/prov-0002/deactivate`, expect.objectContaining({ method: 'POST', body: { reason: 'Left the organisation' } }));
    await reactivateProvider('prov-0002', 'Returned to work');
    expect(fetchMock).toHaveBeenLastCalledWith(`${credBase}/provider/prov-0002/reactivate`, expect.objectContaining({ method: 'POST', body: { reason: 'Returned to work' } }));
    expect(providersInactiveUrl).toBe(`${providersUrl}?includeInactive=true`);
    expect(historyUrl('provider', 'prov-0002')).toBe(`${credBase}/provider/prov-0002/history`);
  });

  it('a refused admin write carries its code (selfChange) for the sheet', async () => {
    fetchMock.mockRejectedValue(refused('agenticmrs.credentialing.selfChange', 'You cannot change your own provider record.'));
    await expect(deactivateProvider('prov-admin', 'x')).rejects.toMatchObject({ kind: 'invalid', issues: [expect.objectContaining({ code: 'selfChange' })] });
  });
});

// ------------------------------------------------------------------------------------------------- New order

const orderConfig: OrderEntryConfig = { doseUnits: [], routes: [], frequencies: [], durationUnits: [], dispensingUnits: [] };
function newOrder(over: Partial<NewOrderViewProps> = {}) {
  const onSign = jest.fn((_o: unknown, _e?: unknown) => Promise.resolve());
  renderInApp(
    <NewOrderView
      patientUuid={P}
      visit={tracked({ data: { uuid: 'v-1', type: 'OPD' } })}
      allergies={tracked({ data: [] })}
      online
      providerUuid="prov-doc"
      orderConfig={tracked({ data: orderConfig })}
      labTests={tracked({ data: [{ uuid: 'c-cbc', display: 'Complete blood count', panel: false }] })}
      useDrugs={() => tracked({ data: [] })}
      onSign={onSign}
      seedBasket={[{ id: 'b1', draft: { kind: 'lab', test: { uuid: 'c-cbc', display: 'Complete blood count' }, urgency: 'ROUTINE', instructions: '' } }]}
      {...over}
    />,
    `/patient/${P}/orders/new`,
  );
  return onSign;
}

describe('TASK-0085b New order', () => {
  // a clinician session that lists no privileges (every button shown: the server decides), as in the other order tests
  beforeEach(() => sessionMock.mockReturnValue({ authenticated: true, user: { uuid: 'u-doc', display: 'doctor' }, currentProvider: { uuid: 'prov-doc' } }));
  it('not credentialed: banner says why with the reason (0 taps), Sign is off, stopping still works', async () => {
    const onSign = newOrder({ ordering: feat(status({ canOrder: false, state: 'not_credentialed', reason: 'Privileges suspended by committee' })) });
    const banner = await screen.findByTestId('ordering-blocked');
    expect(banner).toHaveTextContent("You can't sign new orders");
    expect(banner).toHaveTextContent('Your clinic marked you not credentialed for ordering.');
    expect(banner).toHaveTextContent('Reason: Privileges suspended by committee');
    expect(banner).toHaveTextContent('Stopping an order still works');
    expect(banner).toHaveTextContent('To turn ordering back on, ask your clinic admin.');
    expect(banner).not.toHaveTextContent(/licence|medical staff office/);
    const sign = screen.getByRole('button', { name: 'Sign order' });
    expect(sign).toBeDisabled();
    await userEvent.click(sign);
    expect(onSign).not.toHaveBeenCalled();
  });

  it('deactivated: its own words', async () => {
    newOrder({ ordering: feat(status({ canOrder: false, state: 'deactivated' })) });
    expect(await screen.findByTestId('ordering-blocked')).toHaveTextContent('Your clinic deactivated your provider record.');
    expect(screen.getByRole('button', { name: 'Sign order' })).toBeDisabled();
  });

  it('Send for cosign (nurse): "can\'t send orders for cosign", Send is off', async () => {
    fetchMock.mockImplementation(async (url: string) => (url.includes('/cosigners/default') ? { data: { cosigner: null, source: null } } : { data: { results: [] } }));
    asRole('Organizational: Nurse', 'prov-nurse');
    newOrder({ reviewMode: 'send', providerUuid: 'prov-nurse', ordering: feat(status({ canOrder: false, state: 'not_credentialed' })) });
    expect(await screen.findByTestId('ordering-blocked')).toHaveTextContent("You can't send orders for cosign");
    expect(screen.getByTestId('ordering-blocked')).toHaveTextContent('Request stop still works');
    expect(await screen.findByRole('button', { name: 'Send for cosign' })).toBeDisabled();
  });

  it('can order + expired licence / DEA: a note only; Sign stays on and signs', async () => {
    const onSign = newOrder({
      ordering: feat(status({ notices: [{ code: 'licenceExpired', date: '2026-11-30' }, { code: 'deaExpiring', date: '2027-01-15' }] })),
    });
    expect(screen.queryByTestId('ordering-blocked')).not.toBeInTheDocument();
    const note = await screen.findByTestId('ordering-notices');
    expect(note).toHaveTextContent('Your licence expired on 30 Nov 2026.');
    expect(note).toHaveTextContent('Your DEA registration expires on 15 Jan 2027.');
    expect(note).toHaveTextContent("This doesn't stop ordering.");
    const sign = screen.getByRole('button', { name: 'Sign order' });
    expect(sign).toBeEnabled();
    await userEvent.click(sign);
    await waitFor(() => expect(onSign).toHaveBeenCalledTimes(1));
  });

  it('older server (no status): nothing shown, Sign as before', async () => {
    const onSign = newOrder({ ordering: feat(undefined) });
    expect(screen.queryByTestId('ordering-blocked')).not.toBeInTheDocument();
    expect(screen.queryByTestId('ordering-notices')).not.toBeInTheDocument();
    await userEvent.click(await screen.findByRole('button', { name: 'Sign order' }));
    await waitFor(() => expect(onSign).toHaveBeenCalledTimes(1));
  });

  it('server refusal on Sign: the server words (names the provider), status asked again; no generic error', async () => {
    const retry = jest.fn();
    const words = "Test Doctor-Two can't sign new orders: an administrator marked them not credentialed for ordering. Stopping an order still works. Nothing was saved.";
    const onSign = jest.fn(() => Promise.reject(refused('agenticmrs.ordering.providerNotCredentialed', words)));
    newOrder({ onSign, ordering: feat(status(), retry) });
    await userEvent.click(await screen.findByRole('button', { name: 'Sign order' }));
    const alert = await screen.findByText(words);
    expect(alert).toBeInTheDocument();
    expect(screen.queryByText(/The server refused it/)).not.toBeInTheDocument();
    expect(retry).toHaveBeenCalled();
  });

  it('every code without server words still gets a plain message', async () => {
    const cases: Array<[string, NewOrderViewProps['reviewMode'], RegExp]> = [
      ['providerNotCredentialed', 'sign', /^Order not signed\. Your clinic marked you not credentialed for ordering\./],
      ['providerDeactivated', 'sign', /^Order not signed\. Your clinic deactivated your provider record\./],
      ['supervisorNotPrivileged', 'sign', /^Order not signed\. Your supervising doctor can't sign orders now/],
      ['submitterNotPrivileged', 'send', /^Not sent\. Your clinic turned off ordering for you\./],
      ['cosignerNotPrivileged', 'send', /^Not sent\. The cosigner you chose can't cosign orders now/],
      ['cosignerNotPrivileged', 'cosign', /^Not cosigned\. Your clinic turned off ordering for you\./],
    ];
    fetchMock.mockImplementation(async (url: string) =>
      url.includes('/cosigners/default') ? { data: { cosigner: { uuid: 'prov-doc', display: 'Ada Okafor', familyName: 'Okafor', givenName: 'Ada', person: { uuid: 'pe-1', display: 'Ada Okafor' }, identifier: 'DOC-1', label: 'Doctor' }, source: 'visit' } } : { data: { results: [] } },
    );
    for (const [code, mode, text] of cases) {
      if (mode === 'send') {
        asRole('Organizational: Nurse', 'prov-nurse');
      } else if (mode === 'cosign') {
        asRole('Organizational: Doctor', 'prov-doc');
      }
      const onSign = jest.fn(() => Promise.reject(refused(`agenticmrs.ordering.${code}`)));
      const view = renderInApp(
        <NewOrderView
          patientUuid={P}
          visit={tracked({ data: { uuid: 'v-1', type: 'OPD' } })}
          allergies={tracked({ data: [] })}
          online
          providerUuid="prov-doc"
          orderConfig={tracked({ data: orderConfig })}
          labTests={tracked({ data: [] })}
          useDrugs={() => tracked({ data: [] })}
          onSign={onSign}
          reviewMode={mode}
          seedBasket={[{ id: 'b1', draft: { kind: 'lab', test: { uuid: 'c-cbc', display: 'Complete blood count' }, urgency: 'ROUTINE', instructions: '' } }]}
          ordering={feat(status())}
        />,
        `/patient/${P}/orders/new`,
      );
      const name = mode === 'send' ? 'Send for cosign' : mode === 'cosign' ? 'Cosign order' : 'Sign order';
      const btn = await screen.findByRole('button', { name });
      if (mode === 'send') {
        await waitFor(() => expect(screen.getByTestId('cosign-box')).toHaveTextContent('Ada Okafor'));
      }
      await userEvent.click(btn);
      expect(await screen.findByText(text)).toBeInTheDocument();
      view.unmount();
    }
  });
});

// ------------------------------------------------------------------------------------------------- cosign screen

const rep = (over: Partial<RawPendingOrder> = {}): RawPendingOrder => ({
  uuid: 'po-85',
  status: 'PENDING',
  patient: { uuid: P, display: 'TEST-85 - Zzqa Example' },
  visit: { uuid: 'v-1' },
  location: { uuid: 'loc-1', display: 'Test ward' },
  submitter: { uuid: 'u-nurse', display: 'nia', provider: { uuid: 'prov-nurse', display: 'Test Nurse-Two' } },
  cosigner: { uuid: 'prov-doc', display: 'Test Doctor-Two' },
  note: null,
  dateSubmitted: '2026-12-24T10:15:00.000+0000',
  basket: { patient: P, encounterType: 'et', visit: 'v-1', location: 'loc-1', encounterProviders: [], obs: [], orders: [] },
  lines: [{ type: 'testorder', action: 'NEW', name: 'Complete blood count', detail: 'Routine' }],
  events: [],
  ...over,
});
const STOP = {
  type: 'drugorder',
  action: 'DISCONTINUE',
  name: 'Paracetamol 500 mg tablet',
  detail: 'Reason: Patient refused',
  previousOrder: 'o-para',
  reason: 'Patient refused',
  stops: 'Paracetamol 500 mg tablet ORD-12',
};
const cosignFeature: Pick<CosignFeature, 'canCosign' | 'canSubmit' | 'cosignAny' | 'me'> = { canCosign: true, canSubmit: false, cosignAny: false, me: { user: 'u-doc', provider: 'prov-doc' } };
const BANNER = { name: [{ given: ['Zzqa'], family: 'Example' }], gender: 'female', birthDate: '1990-01-01', identifier: [{ value: 'TEST-85', use: 'official' }] };
function pending(over: Partial<React.ComponentProps<typeof PendingOrderView>> = {}, row: RawPendingOrder = rep()) {
  const props = {
    item: tracked<PendingOrderItem>({ data: mapPendingOrder(row) }),
    feature: cosignFeature,
    online: true,
    patient: BANNER,
    allergies: tracked({ data: [] }),
    onCosign: jest.fn(async () => ({ alreadyCosigned: false, count: 1 })),
    onReturn: jest.fn(async () => undefined),
    onWithdraw: jest.fn(async () => undefined),
    onEditAndCosign: jest.fn(),
    onEditAndResend: jest.fn(),
    onDone: jest.fn(),
    ...over,
  };
  renderInApp(<PendingOrderView {...props} />, '/cosign/po-85');
  return props;
}

describe('TASK-0085b cosign screen', () => {
  it('blocked doctor: message on open, Cosign and Edit and cosign off, Return still works', async () => {
    const p = pending({ ordering: feat(status({ canOrder: false, state: 'not_credentialed', reason: 'Under review' })) });
    expect(screen.getByTestId('ordering-blocked')).toHaveTextContent("You can't cosign orders now");
    expect(screen.getByTestId('ordering-blocked')).toHaveTextContent('You can still return it');
    expect(screen.getByRole('button', { name: 'Cosign' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Edit and cosign' })).toBeDisabled();
    const ret = screen.getByRole('button', { name: /^Return to Test Nurse-Two/ });
    expect(ret).toBeEnabled();
    await userEvent.click(ret);
    await userEvent.type(screen.getByRole('textbox', { name: /Reason/ }), 'Please ask another doctor');
    await userEvent.click(screen.getByRole('button', { name: 'Return' }));
    await waitFor(() => expect(p.onReturn).toHaveBeenCalledTimes(1));
    expect(p.onCosign).not.toHaveBeenCalled();
  });

  it('a stop-only request can still be cosigned by a blocked doctor (stopping never adds risk)', async () => {
    const p = pending({ ordering: feat(status({ canOrder: false, state: 'deactivated' })) }, rep({ lines: [STOP] }));
    expect(screen.queryByTestId('ordering-blocked')).not.toBeInTheDocument();
    const btn = screen.getByRole('button', { name: 'Cosign stop' });
    expect(btn).toBeEnabled();
    await userEvent.click(btn);
    await waitFor(() => expect(p.onCosign).toHaveBeenCalledTimes(1));
  });

  it('server refusal on Cosign (cosignerNotPrivileged): its words, the order stays, status asked again', async () => {
    const retry = jest.fn();
    const words = "Test Doctor-Two can't cosign orders now: an administrator deactivated this provider record. The order is still waiting for cosign; you can return it.";
    const p = pending({ ordering: feat(status(), retry), onCosign: jest.fn(() => Promise.reject(refused('agenticmrs.ordering.cosignerNotPrivileged', words, 'top'))) });
    await userEvent.click(screen.getByRole('button', { name: 'Cosign' }));
    expect(await screen.findByText(words)).toBeInTheDocument();
    expect(screen.queryByText(/The server said/)).not.toBeInTheDocument();
    expect(retry).toHaveBeenCalled();
    expect(p.onDone).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /^Return to/ })).toBeEnabled();
  });

  it('cosign 200 with a submitterNotPrivileged warning: success toast plus the warning, not an error', async () => {
    const w = "Test Nurse-Two sent this order and can't order now. Your cosign was saved; you are the orderer.";
    const p = pending({ ordering: feat(status()), onCosign: jest.fn(async () => ({ alreadyCosigned: false, count: 1, warnings: [{ code: 'agenticmrs.ordering.submitterNotPrivileged', message: w }] })) });
    await userEvent.click(screen.getByRole('button', { name: 'Cosign' }));
    await waitFor(() => expect(p.onDone).toHaveBeenCalled());
    expect(toast).toHaveBeenCalledWith('1 order cosigned. It is active now, under your name.', 'success');
    expect(toast).toHaveBeenCalledWith(w, 'warning', expect.any(Number));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

// ------------------------------------------------------------------------------------------------- credentialing

const CONFIG: CredConfig = {
  configured: true,
  types: [{ id: 'medical_licence', label: 'State medical licence', providerSummary: 'licence' }],
  statuses: ['active', 'pending', 'expired', 'suspended', 'revoked'],
  verificationMethods: [],
  deaSchedules: [],
  applicationKinds: [],
  applicationStatuses: [],
  referenceStatuses: [],
  documents: { maxBytes: 10_485_760, mimeTypes: ['application/pdf'] },
};
const P2 = { uuid: 'prov-0002', display: 'Test Doctor-Two', identifier: 'AMRS-DR-0002' };
const detail = (ordering?: ProviderDetail['ordering']): ProviderDetail => ({
  provider: P2,
  summary: {},
  credentials: [{ uuid: 'c-lic', type: 'medical_licence', typeLabel: 'State medical licence', number: 'TEST-MED-000002', expiresOn: '2026-11-30', status: 'active', effectiveStatus: 'expired', daysLeft: -24, alertLevel: 'expired' }],
  applications: [],
  references: [],
  documents: [],
  ordering,
});
const ACTIVE = { canOrder: true, state: 'active' as const, privileges: 'credentialed' as const, reason: null, changedBy: null, changedAt: null };
const NOT_CRED = {
  canOrder: false,
  state: 'not_credentialed' as const,
  privileges: 'not_credentialed' as const,
  reason: 'Privileges suspended by committee',
  changedBy: { uuid: 'u1', display: 'Clinic Admin' },
  changedAt: '2026-12-24T10:15:30.000+0000',
};
const fakeOrdering = (over: Partial<OrderingApi> = {}): jest.Mocked<OrderingApi> =>
  ({
    setPrivileges: jest.fn(async () => NOT_CRED),
    deactivate: jest.fn(async () => ({ ...NOT_CRED, state: 'deactivated', privileges: 'credentialed' })),
    reactivate: jest.fn(async () => ACTIVE),
    ...over,
  }) as unknown as jest.Mocked<OrderingApi>;
function staff(o: { ordering?: ProviderDetail['ordering']; on?: boolean; manage?: boolean; self?: boolean; api?: OrderingApi; onChanged?: jest.Mock } = {}) {
  const api = o.api ?? fakeOrdering();
  const onChanged = o.onChanged ?? jest.fn();
  renderInApp(
    <SWRConfig value={{ provider: () => new Map() }}>
      <StaffDetailView
        detail={ok(detail('ordering' in o ? o.ordering : ACTIVE))}
        config={ok(CONFIG)}
        canManage={o.manage ?? true}
        extractFeature="off"
        api={{} as never}
        refs={{} as never}
        onChanged={onChanged}
        ordering={{ on: o.on ?? true, self: o.self ?? false, api }}
      />
    </SWRConfig>,
    '/settings/credentialing/prov-0002',
  );
  return { api, onChanged };
}

describe('TASK-0085b staff detail: Ordering card', () => {
  it('first section, before the licences; can order even with an expired licence', () => {
    staff();
    const card = screen.getByTestId('ordering-card');
    expect(card).toHaveTextContent('Ordering');
    expect(card).toHaveTextContent('Can order');
    expect(card).toHaveTextContent("An expired licence or DEA registration shows as an alert only. It doesn't stop ordering.");
    const licences = screen.getByRole('heading', { name: /^Licences/ });
    // eslint-disable-next-line no-bitwise
    expect(card.compareDocumentPosition(licences) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(card).getByRole('button', { name: 'Mark not credentialed' })).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: 'Deactivate' })).toBeInTheDocument();
  });

  it('not credentialed: chip, reason, by, when; Mark credentialed + Deactivate', () => {
    staff({ ordering: NOT_CRED });
    const card = screen.getByTestId('ordering-card');
    expect(card).toHaveTextContent('Not credentialed');
    expect(card).toHaveTextContent('Reason: Privileges suspended by committee');
    expect(card).toHaveTextContent('Clinic Admin');
    expect(card).toHaveTextContent('24 Dec 2026');
    expect(within(card).getByRole('button', { name: 'Mark credentialed' })).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: 'Deactivate' })).toBeInTheDocument();
    expect(within(card).queryByRole('button', { name: 'Mark not credentialed' })).not.toBeInTheDocument();
  });

  it('deactivated: Reactivate only', () => {
    staff({ ordering: { ...NOT_CRED, state: 'deactivated', privileges: 'credentialed', reason: 'Left the organisation' } });
    const card = screen.getByTestId('ordering-card');
    expect(card).toHaveTextContent('Deactivated');
    expect(within(card).getByRole('button', { name: 'Reactivate' })).toBeInTheDocument();
    expect(within(card).queryByRole('button', { name: 'Deactivate' })).not.toBeInTheDocument();
    expect(within(card).queryByRole('button', { name: /Mark/ })).not.toBeInTheDocument();
  });

  it('Mark not credentialed in 3 taps from the detail (button, reason chip, Confirm); the sheet says what it does', async () => {
    const { api, onChanged } = staff();
    await userEvent.click(screen.getByRole('button', { name: 'Mark not credentialed' }));
    const sheet = await screen.findByRole('dialog', { name: 'Mark Test Doctor-Two not credentialed?' });
    expect(sheet).toHaveTextContent("Test Doctor-Two can't sign or send orders until you turn this back on. Expired licences don't do this.");
    expect(sheet).toHaveTextContent('Stopping an order still works.');
    // TASK-0089 H26: the button names the action (was "Confirm")
    const confirm = within(sheet).getByRole('button', { name: 'Mark not credentialed' });
    expect(confirm).toBeDisabled();
    await userEvent.click(within(sheet).getByRole('button', { name: 'Privileges suspended' }));
    await userEvent.click(confirm);
    await waitFor(() => expect(api.setPrivileges).toHaveBeenCalledWith('prov-0002', 'not_credentialed', 'Privileges suspended'));
    expect(api.setPrivileges).toHaveBeenCalledTimes(1);
    expect(onChanged).toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith("Test Doctor-Two is marked not credentialed. They can't sign or send orders.", 'success');
  });

  it('Other needs words; the typed reason is sent', async () => {
    const { api } = staff({ ordering: NOT_CRED });
    await userEvent.click(screen.getByRole('button', { name: 'Mark credentialed' }));
    const sheet = await screen.findByRole('dialog', { name: 'Mark Test Doctor-Two credentialed?' });
    await userEvent.click(within(sheet).getByRole('button', { name: 'Other' }));
    expect(within(sheet).getByRole('button', { name: 'Mark credentialed' })).toBeDisabled();
    await userEvent.type(within(sheet).getByRole('textbox', { name: /Reason/ }), 'Committee approved 24 Dec');
    await userEvent.click(within(sheet).getByRole('button', { name: 'Mark credentialed' }));
    await waitFor(() => expect(api.setPrivileges).toHaveBeenCalledWith('prov-0002', 'credentialed', 'Committee approved 24 Dec'));
  });

  it('Deactivate and Reactivate call their endpoints', async () => {
    const api = fakeOrdering();
    staff({ api });
    await userEvent.click(screen.getByRole('button', { name: 'Deactivate' }));
    const sheet = await screen.findByRole('dialog', { name: 'Deactivate Test Doctor-Two?' });
    expect(sheet).toHaveTextContent("Test Doctor-Two can't sign or send orders until you reactivate them.");
    await userEvent.click(within(sheet).getByRole('button', { name: 'Left the organisation' }));
    await userEvent.click(within(sheet).getByRole('button', { name: 'Deactivate' }));
    await waitFor(() => expect(api.deactivate).toHaveBeenCalledWith('prov-0002', 'Left the organisation'));
  });

  it('a refused write says why in the sheet (selfChange, reasonRequired); nothing else changes', async () => {
    const { CredError } = jest.requireActual('./resources/credentialing.resource');
    const api = fakeOrdering({ setPrivileges: jest.fn(async () => Promise.reject(new CredError('invalid', [{ code: 'selfChange' }], 400))) });
    const { onChanged } = staff({ api });
    await userEvent.click(screen.getByRole('button', { name: 'Mark not credentialed' }));
    const sheet = await screen.findByRole('dialog');
    await userEvent.click(within(sheet).getByRole('button', { name: 'Under review' }));
    await userEvent.click(within(sheet).getByRole('button', { name: 'Mark not credentialed' }));
    expect(await within(sheet).findByText("You can't change your own provider record. Ask another clinic admin.")).toBeInTheDocument();
    expect(onChanged).not.toHaveBeenCalled();
  });

  it('hidden actions: without Manage Credentials, and on the admin\'s own record; History still opens', async () => {
    staff({ manage: false, ordering: NOT_CRED });
    let card = screen.getByTestId('ordering-card');
    expect(within(card).queryByRole('button', { name: /Mark|Deactivate|Reactivate/ })).not.toBeInTheDocument();
    expect(within(card).getByRole('button', { name: 'Ordering history' })).toBeInTheDocument();
    document.body.innerHTML = '';
    staff({ self: true });
    card = screen.getByTestId('ordering-card');
    expect(within(card).queryByRole('button', { name: /Mark|Deactivate/ })).not.toBeInTheDocument();
    expect(card).toHaveTextContent('This is your own record. Another clinic admin must change it.');
  });

  it('older server (no ordering block or not on): no card', () => {
    staff({ on: false });
    expect(screen.queryByTestId('ordering-card')).not.toBeInTheDocument();
    document.body.innerHTML = '';
    staff({ ordering: undefined });
    expect(screen.queryByTestId('ordering-card')).not.toBeInTheDocument();
  });
});

describe('TASK-0085b History of a provider (kind provider): readable, no raw ids', () => {
  const rows = [
    { uuid: 'h1', action: 'ordering', field: 'orderingPrivileges', oldValue: 'credentialed', newValue: 'not_credentialed', changedBy: { uuid: 'u1', display: 'Clinic Admin' }, changedAt: '2026-12-24T10:15:30.000+0000' },
    { uuid: 'h2', action: 'ordering', field: 'reason', oldValue: null, newValue: 'Privileges suspended', changedBy: { uuid: 'u1', display: 'Clinic Admin' }, changedAt: '2026-12-24T10:15:30.000+0000' },
    { uuid: 'h3', action: 'deactivate', field: 'active', oldValue: 'true', newValue: 'false', changedBy: { uuid: 'u1', display: 'Clinic Admin' }, changedAt: '2026-12-24T11:00:00.000+0000' },
    { uuid: 'h4', action: 'deactivate', field: 'reason', oldValue: null, newValue: 'Left the organisation', changedBy: { uuid: 'u1', display: 'Clinic Admin' }, changedAt: '2026-12-24T11:00:00.000+0000' },
    { uuid: 'h5', action: 'reactivate', field: 'active', oldValue: 'false', newValue: 'true', changedBy: { uuid: 'u1', display: 'Clinic Admin' }, changedAt: '2026-12-24T12:00:00.000+0000' },
  ];

  it('words for actions and fields', () => {
    const { result } = renderHook(() => useCredT());
    const t = result.current;
    expect(actionWord('ordering', t)).toBe('Ordering changed');
    expect(actionWord('deactivate', t)).toBe('Deactivated');
    expect(actionWord('reactivate', t)).toBe('Reactivated');
    expect(changeLine(rows[0], t)).toBe('Ordering: was Credentialed, now Not credentialed');
    expect(changeLine(rows[1], t)).toBe('Reason: Privileges suspended');
    expect(changeLine(rows[2], t)).toBe('Active: was Yes, now No');
  });

  it('the sheet reads /provider/{uuid}/history and shows one entry per change, newest first', async () => {
    fetchMock.mockImplementation(async (url: string) => (url === historyUrl('provider', 'prov-0002') ? { data: { results: rows } } : { data: {} }));
    renderInApp(
      <SWRConfig value={{ provider: () => new Map() }}>
        <HistorySheet open onClose={jest.fn()} kind="provider" uuid="prov-0002" what="Ordering · Test Doctor-Two" config={CONFIG} />
      </SWRConfig>,
    );
    const list = await screen.findByRole('list', { name: 'Changes, newest first' });
    const items = within(list).getAllByRole('listitem').filter((li) => li.parentElement === list);
    expect(items).toHaveLength(3);
    expect(items[0]).toHaveTextContent('Reactivated');
    expect(items[1]).toHaveTextContent('Deactivated');
    expect(items[1]).toHaveTextContent('Reason: Left the organisation');
    expect(items[2]).toHaveTextContent('Ordering changed');
    expect(items[2]).toHaveTextContent('Ordering: was Credentialed, now Not credentialed');
    expect(list.textContent).not.toMatch(/not_credentialed|orderingPrivileges|prov-0002|u1/);
  });
});

describe('TASK-0085b Credentialing home: state chips + Inactive filter', () => {
  const row = (p: { uuid: string; display: string }, ordering?: ProviderRow['ordering']): ProviderRow => ({ provider: p, status: 'active', nextDue: null, alertLevel: null, ordering });
  const ROWS = [
    row({ uuid: 'p-a', display: 'Test Doctor-Two' }, ACTIVE),
    row({ uuid: 'p-b', display: 'Test Doctor-Three' }, NOT_CRED),
    row({ uuid: 'p-c', display: 'Test Nurse-Four' }, { ...NOT_CRED, state: 'deactivated' }),
  ];
  const alerts = ok({ counts: { expired: 0, d30: 0, d60: 0, d90: 0, total: 0 }, results: [] });

  it('Working here by default (deactivated left out), chips say Ordering off; Deactivated shows only deactivated', async () => {
    renderInApp(<CredentialingHomeView alerts={alerts} providers={ok(ROWS)} onOpen={jest.fn()} orderingOn />);
    const staffList = screen.getByRole('list', { name: 'Staff' });
    expect(within(staffList).getByText('Test Doctor-Two')).toBeInTheDocument();
    expect(within(staffList).getByText('Test Doctor-Three')).toBeInTheDocument();
    expect(within(staffList).queryByText('Test Nurse-Four')).not.toBeInTheDocument();
    expect(within(staffList).getByText('Ordering off')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Deactivated' }));
    const inactive = screen.getByRole('list', { name: 'Staff' });
    expect(within(inactive).getByText('Test Nurse-Four')).toBeInTheDocument();
    expect(within(inactive).getByText('Deactivated')).toBeInTheDocument();
    expect(within(inactive).queryByText('Test Doctor-Two')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Deactivated' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('older server: no filter, list as before', () => {
    renderInApp(<CredentialingHomeView alerts={alerts} providers={ok(ROWS.slice(0, 2))} onOpen={jest.fn()} />);
    expect(screen.queryByRole('button', { name: 'Deactivated' })).not.toBeInTheDocument();
    expect(screen.queryByText('Ordering off')).not.toBeInTheDocument();
  });
});
