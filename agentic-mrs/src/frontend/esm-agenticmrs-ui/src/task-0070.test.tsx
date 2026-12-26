/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// TASK-0070 (cycle 4): cosign on the phone, against the TASK-0070 REST contract (episodes module 1.4.0, mocked here: the
// live server runs 1.2.1, where every /pendingorder call is a 404). Synthetic data only.
import * as fs from 'fs';
import * as path from 'path';
import React from 'react';
import { act, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes, useNavigate } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { openmrsFetch, useConfig, usePatient, useSession } from '@openmrs/esm-framework';
import { renderInApp } from './test-utils/render';
import { testConfig, tracked } from './test-utils/fixtures';
import { showToast } from './kit/overlays.component';
import { BUTTON_IDS, useShowButton } from './shell/buttons';
import { BUTTON_PRIVILEGES } from './shell/button-privileges';
import { COSIGN_BUILT, orderEntry, policyAllowsButton, resolvePersonaPolicy } from './shell/persona-policy';
import { Combobox, highlightPrefix } from './kit/combobox.component';
import { type CosignFeature, canDecide } from './components/cosign.component';
import { CosignerPicker } from './components/cosigner-picker.component';
import { CosignInboxSection, CosignTiles, PatientPendingOrders, ReturnedAlert, SentForCosignSection, sentOrder } from './screens/cosign-lists.component';
import { PendingOrderScreen, PendingOrderView } from './screens/cosign.component';
import NewOrderScreen, { NewOrderView } from './chart/order-new.component';
import RoleGate from './shell/role-gate.component';
import { cardAllowed, cardsSendForCosign } from './assistant/assistant-sheet.component';
import type { AssistAction } from './assistant/contract';
import {
  type PendingList,
  type PendingOrderItem,
  type RawPendingOrder,
  basketItemsFromPending,
  cosignPendingOrder,
  mapPendingOrder,
  pendingBasket,
  pendingErrorText,
  returnPendingOrder,
  sentUrl,
  useCosignerSearch,
  withdrawPendingOrder,
} from './resources/pending-order.resource';
import type { OrderEntryConfig } from './resources/orders.resource';
import { UUID_V4 } from './utils/client-uuid';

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
const ROLE = { doctor: 'Organizational: Doctor', nurse: 'Organizational: Nurse', admin: 'System Developer' };
const SUBMIT = 'AgenticMRS: Submit Orders For Cosign';
const COSIGN = 'AgenticMRS: Cosign Orders';
const P = '00000000-0000-4000-8000-0000000000d1';
const BASE = '/ws/rest/v1/agenticmrs/pendingorder';
const config = { ...testConfig(), buttons: KB_CFG };

const net = () => Promise.reject(new TypeError('Failed to fetch'));
const status = (s: number, message?: string) => Promise.reject({ response: { status: s }, responseBody: message ? { error: { message, code: 'agenticmrs.error' } } : undefined });
const page = (results: Array<unknown>) => ({ results, totalCount: results.length, startIndex: 0, limit: 50 });

const ADA = { uuid: 'prov-doc', display: 'Ada Okafor', familyName: 'Okafor', givenName: 'Ada', person: { uuid: 'pe-1', display: 'Ada Okafor' }, identifier: 'DOC-1', label: 'Doctor' };
const OLA = { uuid: 'prov-doc2', display: 'Ola Okoro', familyName: 'Okoro', givenName: 'Ola', person: { uuid: 'pe-2', display: 'Ola Okoro' }, identifier: 'DOC-2', label: 'Mid-level Provider' };

const orderConfig: OrderEntryConfig = {
  doseUnits: [{ uuid: 'u-tab', display: 'Tablet' }],
  routes: [{ uuid: 'r-oral', display: 'Oral' }],
  frequencies: [{ uuid: 'f-bd', display: 'Twice daily' }],
  durationUnits: [{ uuid: 'd-days', display: 'Days' }],
  dispensingUnits: [{ uuid: 'u-tab', display: 'Tablet' }],
};
const rawOrderEntry = {
  drugDosingUnits: orderConfig.doseUnits,
  drugRoutes: orderConfig.routes,
  orderFrequencies: orderConfig.frequencies,
  durationUnits: orderConfig.durationUnits,
  drugDispensingUnits: orderConfig.dispensingUnits,
};
const DRUG_LINE = {
  type: 'drugorder', action: 'NEW', patient: P, careSetting: 'cs', orderer: 'prov-nurse', drug: 'dr-para', dosingType: 'org.openmrs.SimpleDosingInstructions',
  dose: 1, doseUnits: 'u-tab', route: 'r-oral', frequency: 'f-bd', asNeeded: false, duration: 5, durationUnits: 'd-days', quantity: 10, quantityUnits: 'u-tab', numRefills: 0,
};
const TEST_LINE = { type: 'testorder', action: 'NEW', patient: P, careSetting: 'cs', orderer: 'prov-nurse', concept: 'c-cbc', urgency: 'ROUTINE' };
const rep = (over: Partial<RawPendingOrder> = {}): RawPendingOrder => ({
  uuid: 'po-1',
  status: 'PENDING',
  patient: { uuid: P, display: 'TEST-1 - Zzsc Example' },
  visit: { uuid: 'v-1' },
  location: { uuid: 'loc-1', display: 'Test ward' },
  submitter: { uuid: 'u-nurse', display: 'nia', provider: { uuid: 'prov-nurse', display: 'Nia Nurse' } },
  cosigner: { uuid: 'prov-doc', display: 'Ada Okafor' },
  note: 'please review',
  dateSubmitted: '2026-12-19T10:15:00.000+0000',
  dateDecided: null,
  decidedBy: null,
  returnReason: null,
  basket: { patient: P, encounterType: 'et', visit: 'v-1', location: 'loc-1', encounterProviders: [{ provider: 'prov-nurse', encounterRole: 'er' }], obs: [], orders: [DRUG_LINE, TEST_LINE] },
  cosignedBasket: null,
  lines: [
    { type: 'drugorder', action: 'NEW', name: 'Paracetamol 500 mg tablet', detail: '1 Tablet · Oral · Twice daily · 5 Days' },
    { type: 'testorder', action: 'NEW', name: 'Complete blood count', detail: 'Routine' },
  ],
  events: [{ action: 'SUBMITTED', user: { uuid: 'u-nurse', display: 'nia' }, provider: { uuid: 'prov-nurse', display: 'Nia Nurse' }, date: '2026-12-19T10:15:00.000+0000', detail: 'please review' }],
  ...over,
});
const user = (roles: Array<string>, privileges?: Array<string>) => ({
  uuid: roles.includes(ROLE.nurse) ? 'u-nurse' : 'u-doc',
  display: 'test user',
  roles: roles.map((display) => ({ display })),
  ...(privileges ? { privileges: privileges.map((display) => ({ display })) } : {}),
});
const signIn = (roles: Array<string>, privileges?: Array<string>, provider = roles.includes(ROLE.nurse) ? 'prov-nurse' : 'prov-doc') =>
  sessionMock.mockReturnValue({ authenticated: true, user: user(roles, privileges), sessionLocation: { uuid: 'loc-1', display: 'Test ward' }, currentProvider: { uuid: provider } });
const NURSE_PRIVS = ['Get Orders', SUBMIT, 'Get Concepts', 'Get Providers'];
const DOCTOR_PRIVS = ['Get Orders', COSIGN, ...BUTTON_PRIVILEGES['order.cosign']![0], ...BUTTON_PRIVILEGES['order.new']![0]];

const PATIENT_RAW = { resourceType: 'Patient', id: P, name: [{ given: ['Zzsc'], family: 'Example' }], gender: 'female', birthDate: '1990-01-01', identifier: [{ value: 'TEST-1', use: 'official' }] };
type Handler = (url: string, init?: { method?: string; body?: unknown; signal?: AbortSignal }) => unknown;
/** A fake server: `routes` answers what it knows (a value, or a rejected promise); everything else is an empty list. */
function serve(routes: Handler) {
  const calls: Array<{ url: string; method: string; body?: unknown }> = [];
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url: string, init?: { method?: string; body?: unknown; signal?: AbortSignal }) => {
    const method = init?.method ?? 'GET';
    calls.push({ url, method, body: init?.body });
    const r = routes(url, init);
    if (r instanceof Promise) {
      return r;
    }
    if (r !== undefined) {
      return { data: r };
    }
    // BUG-0320: the consult / cosign screens read the patient themselves (FHIR Patient/<uuid>), not via usePatient
    if (url === `/ws/fhir2/R4/Patient/${P}`) {
      return { data: PATIENT_RAW };
    }
    return { data: { results: [], entry: [] } };
  });
  return calls;
}
const wrap = (ui: React.ReactElement, route = '/tasks') => renderInApp(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{ui}</SWRConfig>, route);
const posts = (calls: Array<{ url: string; method: string; body?: unknown }>, re: RegExp) => calls.filter((c) => c.method === 'POST' && re.test(c.url));

beforeEach(() => {
  toast.mockClear();
  configMock.mockReturnValue(config);
  (usePatient as jest.Mock).mockReturnValue({ patient: { id: P, name: [{ given: ['Zzsc'], family: 'Example' }], gender: 'female', birthDate: '1990-01-01' }, isLoading: false });
});
afterEach(() => {
  jest.useRealTimers();
});

// ---------------------------------------------------------------------------------------------------------------
describe('TASK-0070 config: three switches, privileges, persona files', () => {
  it('BUG-0281: the New order shortcuts list both routes: Add Orders, or the submit privilege + its read (the nurse holds both)', () => {
    const nurse = files[FILES.indexOf('nurse')];
    for (const id of ['medicine.renew', 'medicine.changeDose', 'order.again', 'order.review']) {
      const entry = buttons.catalogue.find((b: { id: string }) => b.id === id);
      expect({ id, gated_by: entry.gated_by, privileges: entry.privileges }).toEqual({ id, gated_by: 'order.new', privileges: [['Add Orders'], [SUBMIT, 'Get Orders']] });
      expect([...nurse.privileges.baseline_read, ...nurse.privileges.for_shown_buttons]).toEqual(expect.arrayContaining(entry.privileges[1]));
    }
    // the same submit read the phone needs before it shows the cosign route (nav.cosignInbox, the "what I sent" list)
    expect(BUTTON_PRIVILEGES['nav.cosignInbox']).toContainEqual(['Get Orders', SUBMIT]);
  });

  it('in BUTTON_IDS, gated switches in buttons.json (default 0, privileges = the map), gone from proposed', () => {
    for (const id of ['order.submitForCosign', 'order.cosign', 'nav.cosignInbox']) {
      expect(BUTTON_IDS).toContain(id);
      const sw = buttons.buttons.find((b: { id: string }) => b.id === id);
      expect(sw).toMatchObject({ gated: true, default: 0 });
      expect(sw.privileges).toEqual(BUTTON_PRIVILEGES[id as never]);
    }
    expect(BUTTON_PRIVILEGES['order.submitForCosign']).toEqual([[SUBMIT]]);
    expect(BUTTON_PRIVILEGES['order.cosign']![0]).toEqual(expect.arrayContaining([COSIGN, 'Add Orders']));
    expect(BUTTON_PRIVILEGES['nav.cosignInbox']).toEqual([['Get Orders', COSIGN], ['Get Orders', SUBMIT]]);
    const proposed = readJson('proposed-buttons.json');
    expect(proposed.buttons.map((b: { id: string }) => b.id)).not.toEqual(expect.arrayContaining(['order.submitForCosign']));
    expect(proposed.proposed_privileges).not.toContain(SUBMIT);
    for (const p of files) {
      expect([p.id, p.proposed_show['order.cosign'], p.proposed_show['order.submitForCosign'], p.proposed_show['nav.cosignInbox']]).toEqual([p.id, undefined, undefined, undefined]);
    }
  });

  it('nurse submits; doctor / mid-level / admin cosign + inbox (admin: every switch 1, owner rule); others none', () => {
    const row = (p: { show: Record<string, number> }) => [p.show['order.submitForCosign'], p.show['order.cosign'], p.show['nav.cosignInbox']];
    expect(Object.fromEntries(files.map((p) => [p.id, row(p)]))).toEqual({
      doctor: [0, 1, 1], nurse: [1, 0, 0], midlevel: [0, 1, 1], pharmacist: [0, 0, 0], lab_tech: [0, 0, 0], clerk: [0, 0, 0], admin: [1, 1, 1],
    });
    const nurse = files.find((p) => p.id === 'nurse');
    expect(nurse.privileges.must_not_have).toContain('Add Orders');
    expect(nurse.privileges.for_shown_buttons).toContain(SUBMIT);
  });

  it('COSIGN_BUILT: the nurse (sign = cosign) gets order entry ending in Send for cosign; direct writes stay hidden', () => {
    expect(COSIGN_BUILT).toBe(true);
    const nurse = resolvePersonaPolicy(KB_CFG, [ROLE.nurse]);
    expect(orderEntry(nurse)).toBe('cosign');
    expect(['order.new', 'medicine.add', 'order.sign', 'order.stop', 'medicine.stop', 'referral.save'].map((id) => policyAllowsButton(nurse, id))).toEqual([true, true, false, false, false, false]);
    expect(orderEntry(resolvePersonaPolicy(KB_CFG, [ROLE.doctor, ROLE.nurse]))).toBe('sign');
  });
});

describe('TASK-0070 useShowButton: Send for cosign only once the module answers (hidden on 404 / no privilege)', () => {
  const ids = ['order.new', 'medicine.add', 'order.submitForCosign', 'order.sign', 'order.stop', 'referral.save'] as const;
  const showAs = () => {
    const { result } = renderHook(() => useShowButton(), { wrapper: ({ children }) => <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{children}</SWRConfig> });
    return result;
  };

  it('nurse with the privilege, module there: New order / Add medicine / Send for cosign; never Sign, Stop, Save referral', async () => {
    signIn([ROLE.nurse], NURSE_PRIVS);
    const calls = serve((url) => (url.startsWith(sentUrl(undefined)) ? page([]) : undefined));
    const result = showAs();
    expect(ids.map((id) => result.current(id))).toEqual([false, false, false, false, false, false]);
    await waitFor(() => expect(ids.map((id) => result.current(id))).toEqual([true, true, true, false, false, false]));
    expect(calls.map((c) => c.url)).toEqual([sentUrl(undefined)]);
  });

  it('module not deployed (404): nothing changes on the phone; without the privilege nothing is even asked', async () => {
    signIn([ROLE.nurse], NURSE_PRIVS);
    const calls = serve((url) => (url.includes('/pendingorder') ? status(404) : undefined));
    const result = showAs();
    await waitFor(() => expect(calls.length).toBe(1));
    await act(async () => undefined);
    expect(ids.map((id) => result.current(id))).toEqual([false, false, false, false, false, false]);
    signIn([ROLE.nurse], ['Get Orders']);
    const none = serve(() => undefined);
    const r2 = showAs();
    expect(r2.current('order.new')).toBe(false);
    expect(none).toEqual([]);
  });

  it('doctor: signs directly, no pending-order read from the shell', () => {
    signIn([ROLE.doctor], DOCTOR_PRIVS);
    const calls = serve(() => undefined);
    const result = showAs();
    expect(['order.new', 'order.sign', 'order.submitForCosign'].map((id) => result.current(id as never))).toEqual([true, true, false]);
    expect(calls).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('TASK-0070 kit Combobox (WAI-ARIA combobox + listbox)', () => {
  const opts = [
    { id: 'a', label: 'Ada Okafor', sub: 'Doctor · DOC-1' },
    { id: 'b', label: 'Ola Okoro', sub: 'Mid-level Provider · DOC-2' },
  ];
  function Harness({ status = 'ready' as const, options = opts, onSelect = jest.fn(), onRetry }: { status?: 'idle' | 'loading' | 'ready' | 'error' | 'offline'; options?: typeof opts; onSelect?: jest.Mock; onRetry?: () => void }) {
    const [q, setQ] = React.useState('');
    return (
      <Combobox
        label="Cosigning doctor"
        query={q}
        onQueryChange={setQ}
        options={q.trim().length >= 2 ? options : []}
        status={q.trim().length >= 2 ? status : 'idle'}
        onSelect={onSelect}
        listLabel="Who can cosign"
        loadingText="Searching…"
        emptyText="No one found who can cosign."
        offlineText="Offline. Connect to find a cosigning doctor."
        errorText="The search didn't work."
        onRetry={onRetry}
        countText={(n) => `${n} people found.`}
      />
    );
  }

  it('roles and keys: type opens the list; Down / Up move (wrap) via aria-activedescendant; Enter picks; Escape closes, then clears', async () => {
    const onSelect = jest.fn();
    render(<Harness onSelect={onSelect} />);
    const box = screen.getByRole('combobox', { name: 'Cosigning doctor' });
    expect(box).toHaveAttribute('aria-expanded', 'false');
    expect(box).toHaveAttribute('aria-autocomplete', 'list');
    const listId = box.getAttribute('aria-controls')!;
    await userEvent.type(box, 'ok');
    const list = screen.getByRole('listbox', { name: 'Who can cosign' });
    expect(list.id).toBe(listId);
    expect(box).toHaveAttribute('aria-expanded', 'true');
    const options = within(list).getAllByRole('option');
    expect(options).toHaveLength(2);
    expect(box).not.toHaveAttribute('aria-activedescendant');
    await userEvent.keyboard('{ArrowDown}');
    expect(box).toHaveAttribute('aria-activedescendant', options[0].id);
    expect(options[0]).toHaveAttribute('aria-selected', 'true');
    await userEvent.keyboard('{ArrowDown}{ArrowDown}');
    expect(box).toHaveAttribute('aria-activedescendant', options[0].id);
    await userEvent.keyboard('{ArrowUp}');
    expect(box).toHaveAttribute('aria-activedescendant', options[1].id);
    expect(box).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    expect(onSelect).toHaveBeenCalledWith(opts[1]);
    expect(box).toHaveAttribute('aria-expanded', 'false');
    await userEvent.type(box, 'a');
    expect(box).toHaveAttribute('aria-expanded', 'true');
    await userEvent.keyboard('{Escape}');
    expect(box).toHaveAttribute('aria-expanded', 'false');
    expect(box).toHaveValue('oka');
    await userEvent.keyboard('{Escape}');
    expect(box).toHaveValue('');
  });

  it('a tap on a row picks it; the matched part of the name is marked (bold + underline, not colour alone)', async () => {
    const onSelect = jest.fn();
    render(<Harness onSelect={onSelect} />);
    await userEvent.type(screen.getByRole('combobox'), 'ok');
    const first = screen.getAllByRole('option')[0];
    expect(first.querySelector('mark')?.textContent).toBe('Ok');
    expect(within(first).getByText('Doctor · DOC-1')).toBeInTheDocument();
    await userEvent.click(first);
    expect(onSelect).toHaveBeenCalledWith(opts[0]);
    const { container } = render(<>{highlightPrefix('Ada Okafor-Okoro', 'ok')}</>);
    expect(Array.from(container.querySelectorAll('mark')).map((m) => m.textContent)).toEqual(['Ok', 'Ok']);
  });

  it('states under the box: loading, empty, offline, error with Try again; nothing under 2 letters', async () => {
    const onRetry = jest.fn();
    const { unmount } = render(<Harness status="loading" />);
    await userEvent.type(screen.getByRole('combobox'), 'o');
    expect(screen.queryByTestId('combobox-state')).toBeNull();
    await userEvent.type(screen.getByRole('combobox'), 'k');
    expect(screen.getByTestId('combobox-state')).toHaveAttribute('data-state', 'loading');
    unmount();
    for (const [st, text] of [
      ['offline', 'Offline. Connect to find a cosigning doctor.'],
      ['error', "The search didn't work."],
    ] as const) {
      const r = render(<Harness status={st} onRetry={onRetry} />);
      await userEvent.type(screen.getByRole('combobox'), 'ok');
      expect(screen.getByText(text)).toBeInTheDocument();
      r.unmount();
    }
    render(<Harness status="error" onRetry={onRetry} />);
    await userEvent.type(screen.getByRole('combobox'), 'ok');
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalled();
    render(<Harness options={[]} />);
    await userEvent.type(screen.getAllByRole('combobox')[1], 'zz');
    expect(screen.getByText('No one found who can cosign.')).toBeInTheDocument();
    expect(screen.getAllByRole('combobox')[1]).toHaveAttribute('aria-expanded', 'false');
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('TASK-0070 cosigner type-ahead (GET cosigners?q=, debounced, abortable)', () => {
  it('nothing under 2 letters; one GET 250 ms after typing stops; a newer query aborts the older request; offline = no request', async () => {
    jest.useFakeTimers();
    const signals: Array<AbortSignal | undefined> = [];
    const fetcher = jest.fn((url: string, init?: { signal?: AbortSignal }) => {
      signals.push(init?.signal);
      return new Promise((resolve) => setTimeout(() => resolve({ data: { results: url.includes('q=oka') ? [ADA] : [ADA, OLA] } }), 500));
    }) as unknown as typeof openmrsFetch;
    const { result, rerender } = renderHook(({ q, online }) => useCosignerSearch(undefined, q, { enabled: true, online, fetcher }), { initialProps: { q: 'o', online: true } });
    expect(result.current.status).toBe('idle');
    act(() => jest.advanceTimersByTime(1000));
    expect(fetcher).not.toHaveBeenCalled();
    rerender({ q: 'ok', online: true });
    expect(result.current.status).toBe('loading');
    act(() => jest.advanceTimersByTime(249));
    expect(fetcher).not.toHaveBeenCalled();
    act(() => jest.advanceTimersByTime(1));
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect((fetcher as jest.Mock).mock.calls[0][0]).toBe(`${BASE}/cosigners?q=ok&limit=20`);
    rerender({ q: 'oka', online: true });
    expect(signals[0]?.aborted).toBe(true);
    await act(async () => {
      jest.advanceTimersByTime(250);
    });
    await act(async () => {
      jest.advanceTimersByTime(600);
    });
    expect(result.current.status).toBe('ready');
    expect(result.current.results.map((c) => c.name)).toEqual(['Ada Okafor']);
    rerender({ q: 'okaf', online: false });
    expect(result.current.status).toBe('offline');
    act(() => jest.advanceTimersByTime(1000));
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('picker: pre-filled with the doctor on the visit + Change; typing a last name lists eligible people; pick; Keep the previous one', async () => {
    serve((url) =>
      url.includes('/cosigners/default') ? { cosigner: ADA, source: 'visit' } : url.includes('/cosigners?q=ok') ? { results: [ADA, OLA] } : undefined,
    );
    function Host() {
      const [v, setV] = React.useState<null | { uuid: string; name: string }>(null);
      return (
        <>
          <CosignerPicker visitUuid="v-1" online value={v as never} onChange={setV as never} />
          <output data-testid="picked">{v?.name ?? ''}</output>
        </>
      );
    }
    wrap(<Host />);
    const chosen = await screen.findByTestId('cosigner-chosen');
    expect(within(chosen).getByText('Ada Okafor')).toBeInTheDocument();
    expect(within(chosen).getByText('Doctor · DOC-1 · Doctor on this visit')).toBeInTheDocument();
    expect(fetchMock.mock.calls.map((c) => c[0])).toContain(`${BASE}/cosigners/default?visit=v-1`);
    await userEvent.click(within(chosen).getByRole('button', { name: 'Change cosigning doctor, now Ada Okafor' }));
    const box = screen.getByRole('combobox', { name: 'Cosigning doctor' });
    await waitFor(() => expect(box).toHaveFocus());
    await userEvent.type(box, 'ok');
    const options = await screen.findAllByRole('option');
    expect(options.map((o) => o.textContent)).toEqual(['Ada OkaforDoctor · DOC-1', 'Ola OkoroMid-level Provider · DOC-2']);
    await userEvent.keyboard('{ArrowDown}{ArrowDown}{Enter}');
    expect(screen.getByTestId('picked')).toHaveTextContent('Ola Okoro');
    await userEvent.click(within(screen.getByTestId('cosigner-chosen')).getByRole('button', { name: /^Change/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Keep Ola Okoro' }));
    expect(screen.getByTestId('picked')).toHaveTextContent('Ola Okoro');
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('TASK-0070 New order ends in Send for cosign (nurse)', () => {
  const setUuid = config.orders.labOrderablesConceptSetUuid;
  const gets = (over?: Handler): Handler => (url, init) => {
    const o = over?.(url, init);
    if (o !== undefined) {
      return o;
    }
    if (url.startsWith(sentUrl(undefined))) {
      return page([]);
    }
    if (url.includes('/cosigners/default')) {
      return { cosigner: ADA, source: 'visit' };
    }
    if (url.includes('/visit?patient=')) {
      return { results: [{ uuid: 'v-1', visitType: { display: 'OPD' }, startDatetime: '2026-12-19T08:00:00.000+0000' }] };
    }
    if (setUuid && url.includes(`/concept/${setUuid}`)) {
      return { uuid: setUuid, setMembers: [{ uuid: 'c-cbc', display: 'Test-complete blood count', conceptClass: { display: 'Test' } }] };
    }
    return undefined;
  };
  const toReview = async () => {
    await userEvent.type(await screen.findByLabelText('Search tests'), 'compl');
    await userEvent.click(await screen.findByRole('radio', { name: /Test-complete blood count/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Review order' }));
  };

  it('review: cosigner box pre-filled, optional note, Send for cosign (no Sign); ONE POST with a client uuid, the basket, the cosigner', async () => {
    signIn([ROLE.nurse], NURSE_PRIVS);
    let posted = 0;
    const calls = serve(gets((url, init) => (init?.method === 'POST' && url === BASE ? (posted++, rep({ uuid: (init.body as { uuid: string }).uuid })) : undefined)));
    wrap(<NewOrderScreen patientUuid={P} />, `/patient/${P}/orders/new`);
    await toReview();
    expect(await screen.findByText('Review and send')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sign order' })).toBeNull();
    await screen.findByTestId('cosigner-chosen');
    await userEvent.type(screen.getByLabelText('Note for the cosigner (optional)'), 'BP high, please review');
    const send = await screen.findByRole('button', { name: 'Send for cosign' });
    await waitFor(() => expect(send).toBeEnabled());
    await userEvent.click(send);
    await waitFor(() => expect(posted).toBe(1));
    const body = posts(calls, /\/pendingorder$/)[0].body as { uuid: string; cosigner: string; patient: string; note: string; basket: Record<string, unknown> & { orders: Array<Record<string, unknown>> } };
    expect(body.uuid).toMatch(UUID_V4);
    expect(body).toMatchObject({ cosigner: 'prov-doc', patient: P, note: 'BP high, please review' });
    expect(body).not.toHaveProperty('previousPendingOrder');
    expect(body.basket).not.toHaveProperty('uuid');
    expect(body.basket).toMatchObject({ patient: P, visit: 'v-1', obs: [], encounterProviders: [{ provider: 'prov-nurse' }] });
    expect(body.basket.orders).toEqual([expect.objectContaining({ type: 'testorder', action: 'NEW', concept: 'c-cbc', orderer: 'prov-nurse' })]);
    expect(body.basket.orders.every((o) => !('uuid' in o))).toBe(true);
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Sent to Ada Okafor for cosign. Nothing is ordered until they cosign.'));
    expect(posts(calls, /\/encounter$/)).toEqual([]);
  });

  it('lost reply, read-back cannot run, Send again: the SAME uuid (the server returns the first row), one pending order', async () => {
    signIn([ROLE.nurse], NURSE_PRIVS);
    const modes = ['lose', 'ok'];
    const seen = new Set<string>();
    const calls = serve(
      gets((url, init) => {
        if (init?.method === 'POST' && url === BASE) {
          const u = (init.body as { uuid: string }).uuid;
          seen.add(u);
          return modes.shift() === 'lose' ? net() : rep({ uuid: u });
        }
        if (/\/pendingorder\/[0-9a-f-]{36}$/.test(url)) {
          return net();
        }
        return undefined;
      }),
    );
    wrap(<NewOrderScreen patientUuid={P} />, `/patient/${P}/orders/new`);
    await toReview();
    await screen.findByTestId('cosigner-chosen');
    await userEvent.click(await screen.findByRole('button', { name: 'Send for cosign' }));
    expect(await screen.findByText(/^Not confirmed\. The server did not answer, so this may already be sent/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Send for cosign' }));
    await waitFor(() => expect(posts(calls, /\/pendingorder$/)).toHaveLength(2));
    expect(seen.size).toBe(1);
  });

  it('VERIFY28: a lost reply read back as stored says the cosign words (not the generic "Saved…"); one POST', async () => {
    signIn([ROLE.nurse], NURSE_PRIVS);
    const calls = serve(
      gets((url, init) => {
        if (init?.method === 'POST' && url === BASE) {
          return net();
        }
        const m = /\/pendingorder\/([0-9a-f-]{36})$/.exec(url);
        return m ? rep({ uuid: m[1] }) : undefined;
      }),
    );
    wrap(<NewOrderScreen patientUuid={P} />, `/patient/${P}/orders/new`);
    await toReview();
    await screen.findByTestId('cosigner-chosen');
    await userEvent.click(await screen.findByRole('button', { name: 'Send for cosign' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Sent to Ada Okafor. It reached the server the first time. Nothing is ordered until they cosign.'));
    expect(toast).not.toHaveBeenCalledWith('Saved. It reached the server the first time.');
    expect(posts(calls, /\/pendingorder$/)).toHaveLength(1);
  });

  it('the server refuses the cosigner (ineligible / yourself): its own words are shown; no cosigner = "Choose who cosigns." and no POST', async () => {
    signIn([ROLE.nurse], NURSE_PRIVS);
    const calls = serve(
      gets((url, init) =>
        init?.method === 'POST' && url === BASE ? status(400, '[the chosen cosigner cannot cosign orders (needs AgenticMRS: Cosign Orders and Add Orders)]') : undefined,
      ),
    );
    wrap(<NewOrderScreen patientUuid={P} />, `/patient/${P}/orders/new`);
    await toReview();
    await screen.findByTestId('cosigner-chosen');
    await userEvent.click(await screen.findByRole('button', { name: 'Send for cosign' }));
    expect(
      await screen.findByText('Not sent. The server said: the chosen cosigner cannot cosign orders (needs AgenticMRS: Cosign Orders and Add Orders)'),
    ).toBeInTheDocument();
    expect(posts(calls, /\/pendingorder$/)).toHaveLength(1);
  });

  it('no default cosigner: Send asks who cosigns first, nothing is posted', async () => {
    signIn([ROLE.nurse], NURSE_PRIVS);
    const onSign = jest.fn(() => Promise.resolve());
    serve((url) => (url.includes('/cosigners/default') ? { cosigner: null, source: null } : url.startsWith(sentUrl(undefined)) ? page([]) : undefined));
    wrap(
      <NewOrderView
        patientUuid={P}
        visit={tracked({ data: { uuid: 'v-1', type: 'OPD' } })}
        allergies={tracked({ data: [] })}
        online
        providerUuid="prov-nurse"
        orderConfig={tracked({ data: orderConfig })}
        labTests={tracked({ data: [{ uuid: 'c-cbc', display: 'Complete blood count', panel: false }] })}
        useDrugs={() => tracked({ data: [] })}
        onSign={onSign}
        reviewMode="send"
        seedBasket={[{ id: 'b1', draft: { kind: 'lab', test: { uuid: 'c-cbc', display: 'Complete blood count' }, urgency: 'ROUTINE', instructions: '' } }]}
      />,
      `/patient/${P}/orders/new`,
    );
    await screen.findByRole('combobox', { name: 'Cosigning doctor' });
    await userEvent.click(await screen.findByRole('button', { name: 'Send for cosign' }));
    expect((await screen.findAllByText('Choose who cosigns.')).length).toBeGreaterThan(0);
    expect(onSign).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------------------------------------------
const feature = (over: Partial<CosignFeature> = {}): CosignFeature => ({
  path: undefined,
  canSubmit: false,
  canCosign: true,
  inboxOn: true,
  cosignAny: false,
  inbox: tracked<PendingList>({ data: { rows: [mapPendingOrder(rep())], total: 1 } }),
  sent: tracked<PendingList>(),
  inboxAvailability: 'available',
  sentAvailability: 'off',
  me: { user: 'u-doc', provider: 'prov-doc' },
  ...over,
});
const NOW = new Date('2026-12-19T12:00:00Z');
const BANNER_PATIENT = { name: [{ given: ['Zzsc'], family: 'Example' }], gender: 'female', birthDate: '1990-01-01', identifier: [{ value: 'TEST-1', use: 'official' }] };

describe('TASK-0070 Awaiting cosign (doctor)', () => {
  it('Tasks + Today: the inbox rows (patient, what, from whom, when) and the tile with the count', async () => {
    wrap(
      <>
        <CosignTiles feature={feature()} />
        <CosignInboxSection feature={feature()} now={NOW} />
      </>,
    );
    expect(screen.getByRole('button', { name: '1 order awaiting your cosign. Open the list.' })).toBeInTheDocument();
    const row = screen.getByRole('button', { name: /Zzsc Example, TEST-1, Paracetamol 500 mg tablet, Complete blood count, From Nia Nurse/ });
    expect(within(row).getByText('Today 10:15')).toBeInTheDocument();
    expect(within(row).getByText('Nia Nurse')).toBeInTheDocument();
    await userEvent.click(row);
    expect(screen.getByTestId('location')).toHaveTextContent('/cosign/po-1');
  });

  const view = (over: Partial<React.ComponentProps<typeof PendingOrderView>> = {}) => {
    const props = {
      item: tracked<PendingOrderItem>({ data: mapPendingOrder(rep()) }),
      feature: feature(),
      online: true,
      patient: BANNER_PATIENT,
      allergies: tracked({ data: [{ id: 'a1', allergen: 'Paracetamol', reactions: ['Rash'], severity: 'moderate' as const, highCriticality: false }] }),
      now: NOW,
      onCosign: jest.fn(async () => ({ alreadyCosigned: false, count: 2 })),
      onReturn: jest.fn(async () => undefined),
      onWithdraw: jest.fn(async () => undefined),
      onEditAndCosign: jest.fn(),
      onEditAndResend: jest.fn(),
      onDone: jest.fn(),
      ...over,
    };
    wrap(<PendingOrderView {...props} />, '/cosign/po-1');
    return props;
  };

  it('one order: allergy alert first, the server lines, the note; Cosign = one call, toast, back to the list', async () => {
    const p = view();
    expect(screen.getByRole('alert')).toHaveTextContent('Paracetamol 500 mg tablet: patient is allergic to Paracetamol');
    expect(screen.getByText('1 Tablet · Oral · Twice daily · 5 Days')).toBeInTheDocument();
    expect(screen.getByTestId('cosign-note')).toHaveTextContent('please review');
    expect(screen.getByText('Not active yet. Nothing goes to the lab or pharmacy until it is cosigned.')).toBeInTheDocument();
    const btn = screen.getByRole('button', { name: 'Cosign' });
    await userEvent.dblClick(btn);
    await waitFor(() => expect(p.onDone).toHaveBeenCalled());
    expect(p.onCosign).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenCalledWith('2 orders cosigned. They are active now, under your name.', 'success');
    await userEvent.click(screen.getByRole('button', { name: 'Edit and cosign' }));
    expect(p.onEditAndCosign).toHaveBeenCalled();
  });

  it('Return needs a reason; the reason is sent; a 403 says who may act', async () => {
    const p = view({ onReturn: jest.fn(async () => undefined) });
    await userEvent.click(screen.getByRole('button', { name: 'Return to Nia Nurse…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Return this order?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Return' }));
    expect(within(dialog).getByText('Write why you are returning it (at least 3 letters).')).toBeInTheDocument();
    expect(p.onReturn).not.toHaveBeenCalled();
    await userEvent.type(within(dialog).getByLabelText('Reason (required)'), 'Dose too high for weight');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Return' }));
    await waitFor(() => expect(p.onReturn).toHaveBeenCalledWith(expect.objectContaining({ uuid: 'po-1' }), 'Dose too high for weight'));
    expect(toast).toHaveBeenCalledWith('Returned to Nia Nurse with your reason.');
  });

  it('an error on Cosign keeps the screen and says what to do', async () => {
    view({ onCosign: jest.fn(() => Promise.reject({ response: { status: 403 } })) });
    await userEvent.click(screen.getByRole('button', { name: 'Cosign' }));
    expect(await screen.findByText(/You can't do this for this order\. Only the doctor it was sent to \(or a clinic admin\)/)).toBeInTheDocument();
  });

  it('BUG-0280: the banner shows the patient (name, sex · age · ID) and the allergy chip; the actions are on', () => {
    view();
    const banner = screen.getByTestId('patient-banner-compact');
    expect(within(banner).getByText('Zzsc Example')).toBeInTheDocument();
    expect(within(banner).getByText(/F · \d+ y · TEST-1/)).toBeInTheDocument();
    expect(within(banner).getByText('Allergies: Paracetamol')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cosign' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Edit and cosign' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Return to Nia Nurse…' })).toBeEnabled();
  });

  it('BUG-0280: while the patient loads, Cosign / Edit and cosign / Return stay off; the skeleton is a labelled status', async () => {
    const p = view({ patient: undefined, patientLoading: true });
    expect(screen.getByRole('status', { name: 'Loading patient' })).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByText("Loading the patient's name and ID…")).toBeInTheDocument();
    for (const name of ['Cosign', 'Edit and cosign', 'Return to Nia Nurse…']) {
      expect(screen.getByRole('button', { name })).toBeDisabled();
    }
    await userEvent.click(screen.getByRole('button', { name: 'Cosign' }));
    expect(p.onCosign).not.toHaveBeenCalled();
  });

  it('BUG-0280: the patient read fails: says so with Try again, actions stay off', async () => {
    const onPatientRetry = jest.fn();
    view({ patient: undefined, patientLoading: false, patientError: new Error('boom'), onPatientRetry });
    expect(screen.getByText("The patient's name and ID didn't load. Try again before you cosign or return this order.")).toBeInTheDocument();
    expect(screen.getByText("Cosign is off until the patient's name and ID load.")).toBeInTheDocument();
    expect(screen.queryByRole('status', { name: 'Loading patient' })).toBeNull();
    for (const name of ['Cosign', 'Edit and cosign', 'Return to Nia Nurse…']) {
      expect(screen.getByRole('button', { name })).toBeDisabled();
    }
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onPatientRetry).toHaveBeenCalled();
  });

  it('BUG-0280 screen: the Patient read starts with the request\'s patient uuid (not the URL, which has none)', async () => {
    signIn([ROLE.doctor], DOCTOR_PRIVS);
    const calls = serve((url) => (url.startsWith(`${BASE}?cosigner=me`) ? page([rep()]) : url === `${BASE}/po-1` ? rep() : undefined));
    wrap(
      <Routes>
        <Route path="/cosign/:pendingUuid" element={<PendingOrderScreen />} />
      </Routes>,
      '/cosign/po-1',
    );
    const banner = await screen.findByTestId('patient-banner-compact');
    expect(within(banner).getByText('Zzsc Example')).toBeInTheDocument();
    expect(within(banner).getByText(/TEST-1/)).toBeInTheDocument();
    expect(calls.filter((c) => c.url === `/ws/fhir2/R4/Patient/${P}`)).toHaveLength(1);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Cosign' })).toBeEnabled());
  });

  // the framework usePatient as it behaves after a routing event: the URL patient, none on /consult/... or /cosign/...
  const urlOnlyPatient = () =>
    (usePatient as jest.Mock).mockImplementation(() =>
      (document.querySelector('[data-testid="location"]')?.textContent ?? '').includes('/patient/')
        ? { patient: { id: P, name: [{ given: ['Zzsc'], family: 'Example' }], gender: 'female', birthDate: '1990-01-01' }, isLoading: false, error: null, patientUuid: P }
        : { patient: undefined, isLoading: false, error: null, patientUuid: null },
    );
  it('BUG-0320: Back + reopen (routing events, cached request): the banner loads again and Cosign is on', async () => {
    signIn([ROLE.doctor], DOCTOR_PRIVS);
    urlOnlyPatient();
    serve((url) => (url.startsWith(`${BASE}?cosigner=me`) ? page([rep()]) : url === `${BASE}/po-1` ? rep() : undefined));
    const Go = ({ to }: { to: string }) => {
      const navigate = useNavigate();
      return <button onClick={() => navigate(to)}>{`go ${to}`}</button>;
    };
    // single-spa fires this on every route change; the framework usePatient then took the (absent) URL patient
    const routingEvent = () => act(() => void window.dispatchEvent(new Event('single-spa:routing-event')));
    wrap(
      <>
        <Routes>
          <Route path="/cosign/:pendingUuid" element={<PendingOrderScreen />} />
          <Route path="/cosign" element={<p>the list</p>} />
        </Routes>
        <Go to="/cosign" />
        <Go to="/cosign/po-1" />
      </>,
      '/cosign/po-1',
    );
    expect(within(await screen.findByTestId('patient-banner-compact')).getByText('Zzsc Example')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'go /cosign' }));
    routingEvent();
    expect(await screen.findByText('the list')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'go /cosign/po-1' }));
    routingEvent();
    const banner = await screen.findByTestId('patient-banner-compact');
    expect(within(banner).getByText('Zzsc Example')).toBeInTheDocument();
    routingEvent();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Cosign' })).toBeEnabled());
    expect(screen.queryByText("Loading the patient's name and ID…")).toBeNull();
  });

  it('who may decide: the named cosigner or an admin override; never your own submission; PENDING only', () => {
    const row = mapPendingOrder(rep());
    expect(canDecide(feature(), row)).toBe(true);
    expect(canDecide(feature({ me: { user: 'u-x', provider: 'prov-other' } }), row)).toBe(false);
    expect(canDecide(feature({ me: { user: 'u-x', provider: 'prov-other' }, cosignAny: true }), row)).toBe(true);
    expect(canDecide(feature({ me: { user: 'u-nurse', provider: 'prov-doc' }, cosignAny: true }), row)).toBe(false);
    expect(canDecide(feature(), mapPendingOrder(rep({ status: 'COSIGNED' })))).toBe(false);
  });

  it('screen: Cosign posts {} once to /cosign; a repeat answer "alreadyCosigned" says nothing new was placed', async () => {
    signIn([ROLE.doctor], DOCTOR_PRIVS);
    const calls = serve((url, init) => {
      if (url.startsWith(`${BASE}?cosigner=me`)) {
        return page([rep()]);
      }
      if (url === `${BASE}/po-1` && (init?.method ?? 'GET') === 'GET') {
        return rep();
      }
      if (url === `${BASE}/po-1/cosign`) {
        return { pendingOrder: rep({ status: 'COSIGNED' }), encounter: { uuid: 'enc-1' }, orders: [{ uuid: 'o1' }, { uuid: 'o2' }], alreadyCosigned: true };
      }
      return undefined;
    });
    wrap(
      <Routes>
        <Route path="/cosign/:pendingUuid" element={<PendingOrderScreen />} />
      </Routes>,
      '/cosign/po-1',
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Cosign' }));
    await waitFor(() => expect(posts(calls, /\/cosign$/)).toHaveLength(1));
    expect(posts(calls, /\/cosign$/)[0].body).toEqual({});
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Already cosigned. Nothing new was placed.', 'info'));
  });

  it('Edit and cosign: New order opens on Review with the request (names from the server lines); Cosign 2 orders posts the edited basket', async () => {
    signIn([ROLE.doctor], DOCTOR_PRIVS);
    const calls = serve((url) => {
      if (url.startsWith(`${BASE}?cosigner=me`)) {
        return page([rep()]);
      }
      if (url === `${BASE}/po-1`) {
        return rep();
      }
      if (url.endsWith('/orderentryconfig')) {
        return rawOrderEntry;
      }
      if (url.includes('/visit?patient=')) {
        return { results: [{ uuid: 'v-1', visitType: { display: 'OPD' }, startDatetime: '2026-12-19T08:00:00.000+0000' }] };
      }
      if (url === `${BASE}/po-1/cosign`) {
        return { pendingOrder: rep({ status: 'COSIGNED' }), encounter: { uuid: 'enc-1' }, orders: [{ uuid: 'o1' }, { uuid: 'o2' }], alreadyCosigned: false };
      }
      return undefined;
    });
    wrap(<NewOrderScreen patientUuid={P} />, `/patient/${P}/orders/new?cosign=po-1`);
    expect(await screen.findByText('Review and cosign')).toBeInTheDocument();
    expect(screen.getByText("Editing Nia Nurse's order request")).toBeInTheDocument();
    expect(screen.getAllByText('Paracetamol 500 mg tablet').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Complete blood count').length).toBeGreaterThan(0);
    const btn = await screen.findByRole('button', { name: 'Cosign 2 orders' });
    await waitFor(() => expect(btn).toBeEnabled());
    await userEvent.click(btn);
    await waitFor(() => expect(posts(calls, /\/cosign$/)).toHaveLength(1));
    const basket = (posts(calls, /\/cosign$/)[0].body as { basket: { visit: string; uuid?: string; orders: Array<Record<string, unknown>> } }).basket;
    expect(basket.visit).toBe('v-1');
    expect(basket).not.toHaveProperty('uuid');
    expect(basket.orders.map((o) => [o.type, o.drug ?? o.concept, 'uuid' in o])).toEqual([
      ['drugorder', 'dr-para', false],
      ['testorder', 'c-cbc', false],
    ]);
    expect(posts(calls, /\/encounter$/)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('TASK-0070 Sent for cosign (nurse)', () => {
  const returned = mapPendingOrder(rep({ uuid: 'po-2', status: 'RETURNED', returnReason: 'Dose too high for weight', decidedBy: { uuid: 'u-doc', display: 'ada', provider: { uuid: 'prov-doc', display: 'Ada Okafor' } } }));
  const waiting = mapPendingOrder(rep({ uuid: 'po-3' }));
  const nurse = (over: Partial<CosignFeature> = {}) =>
    feature({ canCosign: false, inboxOn: false, canSubmit: true, inbox: tracked(), sent: tracked({ data: { rows: [waiting, returned], total: 2 } }), me: { user: 'u-nurse', provider: 'prov-nurse' }, ...over });

  it('returned first, with the reason and Edit and resend; a top-of-Tasks alert; the Today tile counts both', async () => {
    expect(sentOrder([waiting, returned]).map((r) => r.uuid)).toEqual(['po-2', 'po-3']);
    wrap(
      <>
        <ReturnedAlert feature={nurse()} />
        <CosignTiles feature={nurse()} />
        <SentForCosignSection feature={nurse()} now={NOW} />
      </>,
    );
    expect(screen.getByText('An order for Zzsc Example was returned to you. It was not placed.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sent for cosign: 1 waiting, 1 returned. Open tasks.' })).toBeInTheDocument();
    const reasons = screen.getAllByTestId('cosign-return-reason');
    expect(reasons[0]).toHaveTextContent('Reason: Dose too high for weight');
    await userEvent.click(screen.getByRole('button', { name: 'Edit and resend the order for Zzsc Example' }));
    expect(screen.getByTestId('location')).toHaveTextContent(`/patient/${P}/orders/new?resend=po-2`);
  });

  it('my waiting order: Withdraw (reason optional); my returned order: Edit and resend', async () => {
    const onWithdraw = jest.fn(async () => undefined);
    const onDone = jest.fn();
    wrap(
      <PendingOrderView
        item={tracked({ data: waiting })}
        feature={nurse()}
        online
        onCosign={jest.fn()}
        onReturn={jest.fn()}
        onWithdraw={onWithdraw}
        onEditAndCosign={jest.fn()}
        onEditAndResend={jest.fn()}
        onDone={onDone}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Cosign' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Withdraw' }));
    const dialog = await screen.findByRole('dialog', { name: 'Withdraw this order?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Withdraw' }));
    await waitFor(() => expect(onWithdraw).toHaveBeenCalledWith(expect.objectContaining({ uuid: 'po-3' }), ''));
    expect(onDone).toHaveBeenCalled();
  });

  it('Edit and resend: New order on Review with the reason; Send for cosign posts previousPendingOrder', async () => {
    signIn([ROLE.nurse], NURSE_PRIVS);
    const raw = rep({ uuid: 'po-2', status: 'RETURNED', returnReason: 'Dose too high for weight', decidedBy: { uuid: 'u-doc', provider: { uuid: 'prov-doc', display: 'Ada Okafor' } } });
    const calls = serve((url, init) => {
      if (url.startsWith(sentUrl(undefined))) {
        return page([raw]);
      }
      if (url === `${BASE}/po-2`) {
        return raw;
      }
      if (url.includes('/cosigners/default')) {
        return { cosigner: ADA, source: 'lastUsed' };
      }
      if (url.endsWith('/orderentryconfig')) {
        return rawOrderEntry;
      }
      if (url.includes('/visit?patient=')) {
        return { results: [{ uuid: 'v-1', visitType: { display: 'OPD' }, startDatetime: '2026-12-19T08:00:00.000+0000' }] };
      }
      if (init?.method === 'POST' && url === BASE) {
        return rep({ uuid: (init.body as { uuid: string }).uuid, previousPendingOrder: 'po-2' });
      }
      return undefined;
    });
    wrap(<NewOrderScreen patientUuid={P} />, `/patient/${P}/orders/new?resend=po-2`);
    expect(await screen.findByText('Review and send')).toBeInTheDocument();
    expect(screen.getByText('Returned by Ada Okafor')).toBeInTheDocument();
    expect(screen.getByText(/Reason: Dose too high for weight/)).toBeInTheDocument();
    await screen.findByTestId('cosigner-chosen');
    expect(screen.getByText('Doctor · DOC-1 · The doctor you chose last time')).toBeInTheDocument();
    const send = await screen.findByRole('button', { name: 'Send 2 orders for cosign' });
    await waitFor(() => expect(send).toBeEnabled());
    await userEvent.click(send);
    await waitFor(() => expect(posts(calls, /\/pendingorder$/)).toHaveLength(1));
    expect(posts(calls, /\/pendingorder$/)[0].body).toMatchObject({ previousPendingOrder: 'po-2', cosigner: 'prov-doc', patient: P });
  });
});

describe('TASK-0070 deep links while the server is asked (no flash of the wrong screen)', () => {
  it('nurse opens New order cold: a loading screen while the one read runs, then the form; 404 = "Not available for your role."', async () => {
    signIn([ROLE.nurse], NURSE_PRIVS);
    let answer: (v: unknown) => void = () => undefined;
    serve((url) => (url.startsWith(sentUrl(undefined)) ? new Promise((r) => (answer = r)) : undefined));
    wrap(
      <RoleGate screen="newOrder">
        <p>the form</p>
      </RoleGate>,
      `/patient/${P}/orders/new`,
    );
    expect(screen.queryByText('Not available for your role.')).toBeNull();
    expect(screen.getByRole('status', { name: 'Loading…' })).toBeInTheDocument();
    await act(async () => answer({ data: page([]) }));
    expect(await screen.findByText('the form')).toBeInTheDocument();
    serve((url) => (url.startsWith(sentUrl(undefined)) ? status(404) : undefined));
    wrap(
      <RoleGate screen="newOrder">
        <p>the form</p>
      </RoleGate>,
      `/patient/${P}/orders/new`,
    );
    expect(await screen.findByText('Not available for your role.')).toBeInTheDocument();
  });

  it('?cosign= for someone who cannot cosign: a plain "Not available for your role.", never an empty Sign form', async () => {
    signIn([ROLE.nurse], NURSE_PRIVS);
    const calls = serve((url) => (url.startsWith(sentUrl(undefined)) ? page([]) : undefined));
    wrap(<NewOrderScreen patientUuid={P} />, `/patient/${P}/orders/new?cosign=po-1`);
    expect(await screen.findByText('Not available for your role.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Sign order|Cosign/ })).toBeNull();
    expect(calls.some((c) => c.url.includes('/pendingorder/po-1'))).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('TASK-0070 hidden until the module is deployed; chart Orders section', () => {
  it('feature off: no tiles, no Tasks sections, no returned alert, no chart section (and no read)', () => {
    const off = feature({ canCosign: false, inboxOn: false, canSubmit: false, inbox: tracked(), sent: tracked(), inboxAvailability: 'missing', sentAvailability: 'missing' });
    const calls = serve(() => undefined);
    const { container } = wrap(
      <>
        <CosignTiles feature={off} />
        <CosignInboxSection feature={off} />
        <SentForCosignSection feature={off} />
        <ReturnedAlert feature={off} />
        <PatientPendingOrders patientUuid={P} feature={off} />
      </>,
    );
    expect(container.querySelector('[data-testid="patient-pending-orders"]')).toBeNull();
    expect(screen.queryByText(/cosign/i)).toBeNull();
    expect(calls).toEqual([]);
  });

  it("chart Orders: this patient's orders waiting for cosign (not active yet), each opens the request", async () => {
    serve((url) => (url.startsWith(`${BASE}?patient=${P}`) ? page([rep()]) : undefined));
    wrap(<PatientPendingOrders patientUuid={P} feature={feature()} now={NOW} />, `/patient/${P}/orders`);
    const section = await screen.findByTestId('patient-pending-orders');
    expect(within(section).getByText('Not active yet. Nothing goes to the lab or pharmacy until a doctor cosigns.')).toBeInTheDocument();
    await userEvent.click(within(section).getByRole('button', { name: /Paracetamol 500 mg tablet, Complete blood count/ }));
    expect(screen.getByTestId('location')).toHaveTextContent('/cosign/po-1');
  });
});

describe('TASK-0070 assistant order cards end in Send for cosign for cosign personas', () => {
  it('nurse (Send for cosign available, no Sign): the card is allowed and says "send for cosign"; doctor: sign', () => {
    const lab = { tool: 'draft_order', args: { kind: 'lab', name: 'CBC' } } as unknown as AssistAction;
    const nurseShow = (id: string) => ['order.new', 'medicine.add', 'order.submitForCosign'].includes(id);
    const doctorShow = (id: string) => ['order.new', 'medicine.add', 'order.sign'].includes(id);
    expect(cardAllowed(lab, nurseShow as never)).toBe(true);
    expect(cardsSendForCosign(nurseShow as never)).toBe(true);
    expect(cardsSendForCosign(doctorShow as never)).toBe(false);
    expect(cardAllowed(lab, ((id: string) => id === 'order.new') as never)).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('TASK-0070 pending-order resource (contract)', () => {
  it('maps the representation: patient id + name, people, lines, status, reason', () => {
    const r = mapPendingOrder(rep({ status: 'RETURNED', returnReason: ' too high ', previousPendingOrder: { uuid: 'po-0' } }));
    expect(r).toMatchObject({
      uuid: 'po-1', status: 'RETURNED', patientUuid: P, patientName: 'Zzsc Example', patientId: 'TEST-1', submitterUser: 'u-nurse', submitterProvider: 'prov-nurse',
      submitterName: 'Nia Nurse', cosignerUuid: 'prov-doc', cosignerName: 'Ada Okafor', returnReason: 'too high', previousPendingOrder: 'po-0', visitUuid: 'v-1',
    });
    expect(r.lines.map((l) => [l.kind, l.name])).toEqual([['drug', 'Paracetamol 500 mg tablet'], ['test', 'Complete blood count']]);
    expect(r.events[0]).toMatchObject({ action: 'SUBMITTED', by: 'Nia Nurse', text: 'please review' });
    expect(mapPendingOrder({ uuid: 'x', status: 'WEIRD' }).status).toBe('PENDING');
  });

  it('basket -> New order lines: names from the server lines, coded values from the order-entry lists; unmatched = needs dose', () => {
    const { items, dropped } = basketItemsFromPending(mapPendingOrder(rep()), orderConfig);
    expect(dropped).toBe(0);
    expect(items[0].draft).toMatchObject({ kind: 'drug', drug: { uuid: 'dr-para', display: 'Paracetamol 500 mg tablet' }, dose: 1, frequency: { uuid: 'f-bd', display: 'Twice daily' }, quantity: 10 });
    expect(items[1].draft).toEqual({ kind: 'lab', test: { uuid: 'c-cbc', display: 'Complete blood count' }, urgency: 'ROUTINE', instructions: '' });
    const odd = basketItemsFromPending(
      mapPendingOrder(rep({ basket: { orders: [{ ...DRUG_LINE, route: 'r-unknown' }, { ...TEST_LINE, concept: 'c-other', instructions: 'Physio review' }, { type: 'testorder' }] } as never })),
      orderConfig,
      'c-other',
    );
    expect(odd.items[0]).toMatchObject({ incomplete: { name: 'Paracetamol 500 mg tablet' } });
    expect(odd.items[1].draft).toEqual({ kind: 'other', text: 'Physio review', urgency: 'ROUTINE' });
    expect(odd.dropped).toBe(1);
    const revise = basketItemsFromPending(mapPendingOrder(rep({ basket: { orders: [{ ...DRUG_LINE, action: 'REVISE', previousOrder: 'ord-9' }] } as never })), orderConfig);
    expect(revise.items[0].draft).toMatchObject({ replaces: { previousOrder: 'ord-9' } });
  });

  it('writes: the basket without client uuids; cosign {} or {basket}; return / withdraw carry the reason; 400 words without "[...]"', async () => {
    const calls = serve(() => ({ uuid: 'po-1' }));
    expect(pendingBasket({ uuid: 'e-1', patient: P, encounterType: 'et', visit: 'v', encounterProviders: [], obs: [], orders: [{ uuid: 'o-1', type: 'testorder' }] })).toEqual({
      patient: P, encounterType: 'et', visit: 'v', encounterProviders: [], obs: [], orders: [{ type: 'testorder' }],
    });
    await cosignPendingOrder(undefined, 'po-1');
    await cosignPendingOrder(undefined, 'po-1', { patient: P } as never);
    await returnPendingOrder(undefined, 'po-1', '  Dose too high  ');
    await withdrawPendingOrder(undefined, 'po-1', '');
    expect(calls.map((c) => [c.url, c.body])).toEqual([
      [`${BASE}/po-1/cosign`, {}],
      [`${BASE}/po-1/cosign`, { basket: { patient: P } }],
      [`${BASE}/po-1/return`, { reason: 'Dose too high' }],
      [`${BASE}/po-1/withdraw`, {}],
    ]);
    expect(pendingErrorText({ response: { status: 400 }, responseBody: { error: { message: '[cosigner = yourself is not allowed]' } } })).toBe('cosigner = yourself is not allowed');
  });
});
