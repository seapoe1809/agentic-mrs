/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// TASK-0073 (cycle 7a) + BUG-0330: `order.complete` = Mark done on an active test / other order, through the episodes
// module 1.7.1 endpoints (/agenticmrs/order/{uuid}/complete, /undo-complete, /completion; mocked here). Synthetic data only.
import * as fs from 'fs';
import * as path from 'path';
import React from 'react';
import { act, renderHook, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SWRConfig } from 'swr';
import { openmrsFetch, useConfig, useSession } from '@openmrs/esm-framework';
import { renderInApp } from './test-utils/render';
import { BUTTON_IDS, buttonVisible } from './shell/buttons';
import { BUTTON_PRIVILEGES, buttonAllowed } from './shell/button-privileges';
import { policyAllowsButton, resolvePersonaPolicy } from './shell/persona-policy';
import { OrdersView, completeProbeOrder } from './chart/chart-lists.component';
import { type OrderCompleteFeature, useOrderCompleteFeature } from './components/order-complete.component';
import { type OrderItem, ORDER_REP, mapOrder } from './resources/chart-lists.resource';
import {
  completeKnownMissing,
  completeRefusal,
  completeEligible,
  doneEvent,
  mapCompletion,
  markOrderDone,
  resetOrderCompleteCache,
  undoOrderDone,
} from './resources/order-complete.resource';
import { UUID_V4 } from './utils/client-uuid';
import writePaths from '../../../../docker/initializer/roles-tools/write-path-privileges.json';

const fetchMock = openmrsFetch as jest.Mock;
const sessionMock = useSession as jest.Mock;
const configMock = useConfig as jest.Mock;

const UI = path.resolve(__dirname, '../../../../knowledgebase/ui');
const readJson = (f: string) => JSON.parse(fs.readFileSync(path.join(UI, f), 'utf8'));
const FILES = ['doctor', 'nurse', 'midlevel', 'pharmacist', 'lab_tech', 'clerk', 'super_admin'];
const files = FILES.map((f) => readJson(`${f}.json`));
const buttons = readJson('buttons.json');
const KB_CFG = {
  default: buttons.default,
  defaults: Object.fromEntries(
    buttons.buttons.filter((b: { default?: number }) => b.default === 0 || b.default === 1).map((b: { id: string; default: number }) => [b.id, b.default]),
  ),
  personas: files.map((p) => ({ id: p.id, roles: p.roles, show: p.show, order_policy: p.order_policy, note_policy: p.note_policy })),
};
const ROLE = {
  doctor: 'Organizational: Doctor',
  nurse: 'Organizational: Nurse',
  pharmacist: 'Inventory Dispensing',
  admin: 'System Developer',
};
const PRIVS = ['Edit Orders', 'Get Orders'];
const DRUG = 'type-drug';
const TEST = 'type-test';
const OTHER = 'c-other';
const BASE = (u: string) => `/ws/rest/v1/agenticmrs/order/${u}`;
const COMPLETE = (u: string) => `${BASE(u)}/complete`;
const UNDO = (u: string) => `${BASE(u)}/undo-complete`;
const COMPLETION = (u: string) => `${BASE(u)}/completion`;
/** The module's answer (BUG-0330 contract). */
const answer = (over: { status?: string | null; done?: boolean; canUndo?: boolean; event?: Record<string, unknown> | null } = {}) => ({
  data: {
    order: 'o',
    fulfillerStatus: over.status === undefined ? 'COMPLETED' : over.status,
    fulfillerComment: null,
    done: over.done ?? true,
    canUndo: over.canUndo ?? true,
    event:
      over.event === null
        ? null
        : {
            uuid: 'ev-1',
            action: 'COMPLETED',
            user: { uuid: 'u-nurse', display: 'Asha Nurse', provider: null },
            date: '2026-12-20T08:10:00.000+0530',
            previousStatus: null,
            previousComment: null,
            status: 'COMPLETED',
            comment: null,
            reverses: null,
            ...(over.event ?? {}),
          },
  },
});

const transport = () => new Error('Failed to fetch');
const status = (s: number, message?: string) => ({ response: { status: s }, responseBody: message ? { error: { message } } : undefined });
const refusal = (code: string) => ({
  response: { status: 400 },
  responseBody: { error: { message: 'refused', globalErrors: [{ code: `agenticmrs.orderComplete.${code}`, message: 'refused' }] } },
});
const user = (privileges?: Array<string>) => ({
  uuid: 'u-nurse',
  display: 'nurse1',
  person: { display: 'Asha Rao' },
  roles: [],
  ...(privileges ? { privileges: privileges.map((display) => ({ display })) } : {}),
});

beforeEach(() => {
  fetchMock.mockReset();
  resetOrderCompleteCache();
  sessionMock.mockReturnValue({ authenticated: true, user: user(PRIVS), sessionLocation: { uuid: 'loc-1', display: 'Ward 1' } });
});

describe('TASK-0073 config: order.complete is a switch (nurse, admin), Edit Orders + Get Orders', () => {
  it('in BUTTON_IDS; gated switch in buttons.json (default 0, privileges = the map); gone from proposed', () => {
    expect(BUTTON_IDS).toContain('order.complete');
    expect(BUTTON_PRIVILEGES['order.complete']).toEqual([PRIVS]);
    const sw = buttons.buttons.find((b: { id: string }) => b.id === 'order.complete');
    expect(sw).toMatchObject({ gated: true, default: 0, privileges: [PRIVS] });
    for (const src of sw.sources) {
      expect([src, fs.existsSync(path.join(__dirname, src))]).toEqual([src, true]);
    }
    expect(readJson('proposed-buttons.json').buttons.map((b: { id: string }) => b.id)).not.toContain('order.complete'); // TASK-0074 built medicine.administer
    const wp = writePaths as unknown as { paths: Record<string, { requires: Array<Array<string>> }>; buttons: Record<string, Array<string>> };
    expect(wp.buttons['order.complete']).toEqual(['ORDER_COMPLETE']);
    expect(wp.paths.ORDER_COMPLETE.requires).toEqual([['Edit Orders'], ['Get Orders']]);
  });

  it('persona values moved from proposed_show to show as the files proposed them', () => {
    expect(Object.fromEntries(files.map((p) => [p.id, p.show['order.complete']]))).toEqual({
      doctor: 0, nurse: 1, midlevel: 0, pharmacist: 0, lab_tech: 0, clerk: 0, admin: 1,
    });
    for (const p of files) {
      expect(p.proposed_show['order.complete']).toBeUndefined();
    }
    const nurse = files.find((p) => p.id === 'nurse');
    expect(nurse.privileges.for_shown_buttons).toContain('Edit Orders');
    expect(nurse.privileges.for_proposed_buttons).not.toContain('Edit Orders');
  });

  it('visible for the nurse and admin; hidden without Edit Orders (the nurse until roles v10); never for a drug-only persona', () => {
    expect(buttonVisible(KB_CFG, [ROLE.nurse], 'order.complete')).toBe(true);
    expect(buttonVisible(KB_CFG, [ROLE.admin], 'order.complete')).toBe(true);
    expect(buttonVisible(KB_CFG, [ROLE.doctor], 'order.complete')).toBe(false);
    expect(buttonVisible(KB_CFG, [ROLE.pharmacist], 'order.complete')).toBe(false);
    expect(buttonAllowed(user(['Get Orders']) as never, 'order.complete')).toBe(false);
    expect(buttonAllowed(user(PRIVS) as never, 'order.complete')).toBe(true);
    expect(policyAllowsButton(resolvePersonaPolicy(KB_CFG, [ROLE.nurse]), 'order.complete')).toBe(true);
    // the pharmacist's order_types are ['drug']: Mark done is never offered (even if a file turned it on)
    expect(policyAllowsButton(resolvePersonaPolicy(KB_CFG, [ROLE.pharmacist]), 'order.complete')).toBe(false);
  });
});

describe('TASK-0073 rules: which rows', () => {
  it('completeEligible: never drug orders; tests only before the lab starts; other until closed; persona order types', () => {
    expect(completeEligible('meds', undefined, true)).toBe(false);
    expect(completeEligible('other', undefined, false)).toBe(false);
    expect(['', 'RECEIVED', 'IN_PROGRESS', 'COMPLETED', 'ON_HOLD', 'DECLINED', 'EXCEPTION'].map((s) => completeEligible('other', s || undefined, true))).toEqual([
      true, true, true, false, false, false, false,
    ]);
    expect(['', 'RECEIVED', 'IN_PROGRESS', 'COMPLETED'].map((s) => completeEligible('labs', s || undefined, true))).toEqual([true, true, false, false]);
  });

  it('the active-orders rep still reads the fulfiller status (the row decides when to ask /completion)', () => {
    expect(ORDER_REP).toContain('fulfillerStatus');
    expect(mapOrder({ uuid: 'o1', fulfillerStatus: 'COMPLETED' }).fulfillerStatus).toBe('COMPLETED');
  });

  it('the probe order: first COMPLETED non-drug row, else the first row that could offer Mark done, never a drug row', () => {
    const kinds = { drugOrderTypeUuid: DRUG, testOrderTypeUuid: TEST, otherConceptUuid: OTHER };
    const drugDone: OrderItem = { uuid: 'd', type: 'Drug Order', name: 'Amox', orderTypeUuid: DRUG, fulfillerStatus: 'COMPLETED' };
    const test: OrderItem = { uuid: 't', type: 'Test Order', name: 'CBC', orderTypeUuid: TEST, conceptUuid: 't-cbc' };
    const done: OrderItem = { uuid: 'x', type: 'Test Order', name: 'Other', orderTypeUuid: TEST, conceptUuid: OTHER, fulfillerStatus: 'COMPLETED' };
    const yes = () => true;
    expect(completeProbeOrder([drugDone, test, done], kinds, yes)).toBe('x');
    expect(completeProbeOrder([drugDone, test], kinds, yes)).toBe('t');
    expect(completeProbeOrder([drugDone, test], kinds, undefined)).toBeUndefined(); // no Mark done, no Done line: no probe
    expect(completeProbeOrder(undefined, kinds, yes)).toBeUndefined();
  });
});

describe('BUG-0330 resource: the module endpoints (never stock fulfillerdetails)', () => {
  const U = 'aaaaaaaa-0000-4000-8000-0000000000c1';

  it('mapCompletion: the Done-by event is the server user + server time; canUndo only when done; doneEvent only a Mark done', () => {
    const c = mapCompletion(answer().data);
    expect(c).toEqual({
      fulfillerStatus: 'COMPLETED',
      fulfillerComment: null,
      done: true,
      canUndo: true,
      event: { uuid: 'ev-1', action: 'COMPLETED', byName: 'Asha Nurse', byUser: 'u-nurse', at: '2026-12-20T08:10:00.000+05:30' },
    });
    expect(doneEvent(c)?.byName).toBe('Asha Nurse');
    expect(mapCompletion(answer({ done: false, canUndo: true }).data).canUndo).toBe(false);
    expect(doneEvent(mapCompletion(answer({ done: false }).data))).toBeUndefined();
    expect(doneEvent(mapCompletion(answer({ event: { action: 'UNDONE' } }).data))).toBeUndefined();
    expect(doneEvent(mapCompletion(answer({ event: null }).data))).toBeUndefined();
    expect(mapCompletion(undefined)).toEqual({ fulfillerStatus: null, fulfillerComment: null, done: false, canUndo: false });
  });

  it('markOrderDone: POST /complete with ONLY the client uuid; saved when the answer says done (not on a bare 2xx)', async () => {
    fetchMock.mockResolvedValueOnce(answer());
    const r = await markOrderDone(undefined, 'o1', U);
    expect(r).toMatchObject({ kind: 'saved', completion: { done: true, canUndo: true } });
    expect(fetchMock).toHaveBeenCalledWith(COMPLETE('o1'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: { uuid: U } });
    expect(JSON.stringify(fetchMock.mock.calls)).not.toContain('fulfiller');
    fetchMock.mockResolvedValueOnce({ data: {} });
    expect(await markOrderDone(undefined, 'o1', U)).toEqual({ kind: 'refused' });
    fetchMock.mockResolvedValueOnce(answer({ status: 'RECEIVED', done: false }));
    expect(await markOrderDone(undefined, 'o1', U)).toEqual({ kind: 'refused' });
    // a configured module path
    fetchMock.mockResolvedValueOnce(answer());
    await markOrderDone('/custom/', 'o1', U);
    expect(fetchMock.mock.calls.at(-1)[0]).toBe('/ws/rest/v1/custom/order/o1/complete');
  });

  it('refusal codes map; 403 forbidden; no answer / 5xx / 401 unknown; 404 refused', async () => {
    for (const code of ['drugOrder', 'notActive', 'invalid', 'changedSince', 'nothingToUndo']) {
      expect(completeRefusal(refusal(code))).toBe(code);
      fetchMock.mockRejectedValueOnce(refusal(code));
      expect(await markOrderDone(undefined, 'o1', U)).toEqual({ kind: 'refused', code });
    }
    expect(completeRefusal(refusal('somethingNew'))).toBeUndefined();
    expect(completeRefusal({ ...refusal('drugOrder'), response: { status: 403 } })).toBeUndefined();
    fetchMock.mockRejectedValueOnce(status(403));
    expect(await markOrderDone(undefined, 'o1', U)).toEqual({ kind: 'forbidden' });
    fetchMock.mockRejectedValueOnce(status(404));
    expect(await markOrderDone(undefined, 'o1', U)).toEqual({ kind: 'refused' });
    for (const e of [transport(), status(500), status(401)]) {
      fetchMock.mockRejectedValueOnce(e);
      expect(await markOrderDone(undefined, 'o1', U)).toEqual({ kind: 'unknown' });
    }
  });

  it('alreadyDone on a resend: read /completion; our own event = saved; someone else\'s = refused alreadyDone', async () => {
    fetchMock.mockRejectedValueOnce(refusal('alreadyDone')).mockResolvedValueOnce(answer({ event: { uuid: U } }));
    expect(await markOrderDone(undefined, 'o1', U)).toMatchObject({ kind: 'saved' });
    expect(fetchMock.mock.calls[1][0]).toBe(COMPLETION('o1'));
    fetchMock.mockReset();
    fetchMock.mockRejectedValueOnce(refusal('alreadyDone')).mockResolvedValueOnce(answer({ event: { uuid: 'someone-else' } }));
    expect(await markOrderDone(undefined, 'o1', U)).toEqual({ kind: 'refused', code: 'alreadyDone' });
    fetchMock.mockReset();
    fetchMock.mockRejectedValueOnce(refusal('alreadyDone')).mockRejectedValueOnce(transport());
    expect(await markOrderDone(undefined, 'o1', U)).toEqual({ kind: 'refused', code: 'alreadyDone' });
  });

  it('undoOrderDone: POST /undo-complete {event}; undone only when the answer no longer reads done (BUG-0330 read-back)', async () => {
    fetchMock.mockResolvedValueOnce(answer({ status: null, done: false, canUndo: false, event: { uuid: 'ev-2', action: 'UNDONE' } }));
    expect(await undoOrderDone(undefined, 'o1', 'ev-1')).toMatchObject({ kind: 'saved', completion: { fulfillerStatus: null, done: false } });
    expect(fetchMock).toHaveBeenCalledWith(UNDO('o1'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: { event: 'ev-1' } });
    // a 2xx that still reads COMPLETED is NOT an undo (the 1.6.1 stock-path bug)
    fetchMock.mockResolvedValueOnce(answer());
    expect(await undoOrderDone(undefined, 'o1', 'ev-1')).toEqual({ kind: 'refused' });
    fetchMock.mockResolvedValueOnce({ data: {} });
    expect(await undoOrderDone(undefined, 'o1', 'ev-1')).toEqual({ kind: 'saved', completion: expect.objectContaining({ done: false }) });
    fetchMock.mockRejectedValueOnce(refusal('changedSince'));
    expect(await undoOrderDone(undefined, 'o1', 'ev-1')).toEqual({ kind: 'refused', code: 'changedSince' });
    fetchMock.mockRejectedValueOnce(status(403));
    expect(await undoOrderDone(undefined, 'o1', 'ev-1')).toEqual({ kind: 'forbidden' });
    fetchMock.mockRejectedValueOnce(transport());
    expect(await undoOrderDone(undefined, 'o1', 'ev-1')).toEqual({ kind: 'unknown' });
  });
});

describe('BUG-0330 availability: live 1.6.1 (404) hides Mark done, once per session', () => {
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{children}</SWRConfig>
  );
  beforeEach(() => configMock.mockReturnValue({ criticalAck: { path: 'agenticmrs' } }));

  it('200 from /completion of a real order = on', async () => {
    fetchMock.mockResolvedValue(answer({ done: false, status: null, event: null }));
    const { result } = renderHook(() => useOrderCompleteFeature('o-probe'), { wrapper });
    await waitFor(() => expect(result.current.on).toBe(true));
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual([COMPLETION('o-probe')]);
    expect(result.current.path).toBe('agenticmrs');
  });

  it('404 = missing, remembered: the next screen does not ask again; 403 missing; no probe order = nothing asked', async () => {
    fetchMock.mockRejectedValue(status(404));
    const a = renderHook(() => useOrderCompleteFeature('o-probe'), { wrapper });
    await waitFor(() => expect(a.result.current.availability).toBe('missing'));
    expect(a.result.current.on).toBe(false);
    expect(completeKnownMissing('agenticmrs', 'u-nurse')).toBe(true);
    fetchMock.mockClear();
    const b = renderHook(() => useOrderCompleteFeature('o-other'), { wrapper });
    expect(b.result.current.availability).toBe('missing');
    expect(fetchMock).not.toHaveBeenCalled();
    resetOrderCompleteCache();
    fetchMock.mockReset();
    fetchMock.mockRejectedValue(status(403));
    const c = renderHook(() => useOrderCompleteFeature('o-probe'), { wrapper });
    await waitFor(() => expect(c.result.current.availability).toBe('missing'));
    fetchMock.mockReset();
    const d = renderHook(() => useOrderCompleteFeature(undefined), { wrapper });
    expect(d.result.current.on).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('no answer = unknown (hidden, asked again next time)', async () => {
    fetchMock.mockRejectedValue(transport());
    const { result } = renderHook(() => useOrderCompleteFeature('o-probe'), { wrapper });
    await waitFor(() => expect(result.current.availability).toBe('unknown'));
    expect(completeKnownMissing('agenticmrs', 'u-nurse')).toBe(false);
  });
});

describe('TASK-0073 + BUG-0330 chart Orders: Mark done on the row', () => {
  const ok = <T,>(data: T) => ({ data, error: undefined, isLoading: false, savedAt: undefined, retry: jest.fn() });
  const ON: OrderCompleteFeature = { on: true, availability: 'available', path: undefined, me: 'u-nurse' };
  const orders: Array<OrderItem> = [
    { uuid: 'o-amox', type: 'Drug Order', name: 'Amoxicillin', orderTypeUuid: DRUG, conceptUuid: 'c-amox', activated: '2026-12-18T08:00:00Z' },
    { uuid: 'o-cbc', type: 'Test Order', name: 'Complete blood count', orderTypeUuid: TEST, conceptUuid: 't-cbc', activated: '2026-12-18T08:00:00Z' },
    { uuid: 'o-run', type: 'Test Order', name: 'Malaria smear', orderTypeUuid: TEST, conceptUuid: 't-mal', fulfillerStatus: 'IN_PROGRESS', activated: '2026-12-18T08:00:00Z' },
    { uuid: 'o-dress', type: 'Test Order', name: 'Other', orderTypeUuid: TEST, conceptUuid: OTHER, instructions: 'Dressing change', fulfillerStatus: 'RECEIVED', fulfillerComment: 'seen', activated: '2026-12-18T09:00:00Z' },
    {
      uuid: 'o-done',
      type: 'Test Order',
      name: 'Other',
      orderTypeUuid: TEST,
      conceptUuid: OTHER,
      instructions: 'Wound check',
      fulfillerStatus: 'COMPLETED',
      // client text from the 1.6.1 era: never shown as "Done by" (the line is the server's event)
      fulfillerComment: 'Done by Someone Typed This · 2026-12-18T10:00:00.000Z',
      activated: '2026-12-18T07:00:00Z',
    },
  ];
  const canComplete = (o: OrderItem, k: 'labs' | 'meds' | 'other') => completeEligible(k, o.fulfillerStatus, true);
  /** The module, as the server answers; `doneEvent` = the latest step of o-done. */
  const route = (over: { complete?: () => unknown; undo?: () => unknown; doneAnswer?: unknown } = {}) =>
    fetchMock.mockImplementation((url: string) => {
      if (url === COMPLETION('o-done')) {
        return Promise.resolve(over.doneAnswer ?? answer({ canUndo: false, event: { uuid: 'ev-old', user: { uuid: 'u-ravi', display: 'Ravi Iyer' } } }));
      }
      if (url.endsWith('/complete')) {
        return over.complete ? Promise.resolve().then(over.complete) : Promise.resolve(answer());
      }
      if (url.endsWith('/undo-complete')) {
        return over.undo ? Promise.resolve().then(over.undo) : Promise.resolve(answer({ status: 'RECEIVED', done: false, canUndo: false, event: { uuid: 'ev-u', action: 'UNDONE' } }));
      }
      return Promise.resolve({ data: { results: [] } });
    });
  const view = (props: { online?: boolean; canComplete?: typeof canComplete; complete?: OrderCompleteFeature } = { canComplete, complete: ON }) =>
    renderInApp(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <OrdersView
          patientUuid="p1"
          allergies={ok([])}
          chartBasePath=""
          dashboard="orders"
          kinds={{ drugOrderTypeUuid: DRUG, testOrderTypeUuid: TEST, otherConceptUuid: OTHER }}
          orders={ok(orders)}
          online={props.online ?? true}
          canComplete={props.canComplete}
          complete={props.complete}
        />
        {/* OrdersView's AppShell has its own ToastHost */}
      </SWRConfig>,
      '/patient/p1/orders',
    );
  const calls = (u: string) => fetchMock.mock.calls.filter((c) => c[0] === u);

  it('on the unstarted test and the nursing order only; the Done-by line is the server event, never the comment text', async () => {
    route();
    view();
    expect(screen.getAllByRole('button', { name: /^Mark .* done$/ }).map((b) => b.getAttribute('aria-label'))).toEqual([
      'Mark Complete blood count done',
      'Mark Dressing change done',
    ]);
    expect(await screen.findByTestId('order-done-line')).toHaveTextContent(/^Done by Ravi Iyer · /);
    expect(screen.queryByText(/Someone Typed This/)).not.toBeInTheDocument();
    // canUndo false (someone else's Mark done): no Undo on the row
    expect(screen.queryByRole('button', { name: 'Undo mark done for Wound check' })).not.toBeInTheDocument();
    // only the COMPLETED row reads /completion; drug rows never
    expect(fetchMock.mock.calls.map((c) => c[0]).filter((u: string) => u.includes('/agenticmrs/order/'))).toEqual([COMPLETION('o-done')]);
  });

  it('a COMPLETED row with no Mark done event (the lab bench completed it) shows no Done-by line', async () => {
    route({ doneAnswer: answer({ done: false, canUndo: false, event: null }) });
    view();
    await waitFor(() => expect(calls(COMPLETION('o-done'))).toHaveLength(1));
    await act(async () => undefined);
    expect(screen.queryByTestId('order-done-line')).not.toBeInTheDocument();
  });

  it('module missing (live 1.6.1) or no feature: no Mark done, no Done-by line, no module calls', async () => {
    route();
    view({ canComplete, complete: { on: false, availability: 'missing' } });
    expect(screen.queryByRole('button', { name: /^Mark .* done$/ })).not.toBeInTheDocument();
    expect(screen.queryByTestId('order-done-line')).not.toBeInTheDocument();
    await act(async () => undefined);
    expect(fetchMock.mock.calls.filter((c) => String(c[0]).includes('/agenticmrs/order/'))).toHaveLength(0);
  });

  it('switch off / no privilege (no canComplete): no Mark done, the Done-by line still shows', async () => {
    route();
    view({ complete: ON });
    expect(screen.queryByRole('button', { name: /^Mark .* done$/ })).not.toBeInTheDocument();
    expect(await screen.findByTestId('order-done-line')).toHaveTextContent('Done by Ravi Iyer');
  });

  it('one tap: POST /complete with a v4 uuid; Done by from the answer; toast Undo names the event and reads the answer back', async () => {
    const u = userEvent.setup();
    route();
    view();
    await u.click(screen.getByRole('button', { name: 'Mark Dressing change done' }));
    await waitFor(() => expect(calls(COMPLETE('o-dress'))).toHaveLength(1));
    const body = calls(COMPLETE('o-dress'))[0][1].body;
    expect(Object.keys(body)).toEqual(['uuid']);
    expect(body.uuid).toMatch(UUID_V4);
    expect(await screen.findByText('Marked done. Saved with your name and the time.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Mark Dressing change done' })).not.toBeInTheDocument();
    expect(screen.getAllByTestId('order-done-line').map((e) => e.textContent)).toEqual(expect.arrayContaining([expect.stringMatching(/^Done by Asha Nurse · /)]));
    // Undo sits in the toast AND next to the line (canUndo)
    const undos = screen.getAllByRole('button', { name: 'Undo mark done for Dressing change' });
    expect(undos.length).toBe(2);
    await u.click(undos[0]);
    await waitFor(() => expect(calls(UNDO('o-dress'))).toHaveLength(1));
    expect(calls(UNDO('o-dress'))[0][1].body).toEqual({ event: 'ev-1' });
    expect(await screen.findByText('Undone. Dressing change is not marked done.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Mark Dressing change done' })).toBeInTheDocument();
    expect(JSON.stringify(fetchMock.mock.calls)).not.toContain('fulfillerdetails');
  });

  it('canUndo false in the answer: no Undo in the toast or on the row', async () => {
    const u = userEvent.setup();
    route({ complete: () => answer({ canUndo: false, event: { uuid: 'ev-9' } }) });
    view();
    await u.click(screen.getByRole('button', { name: 'Mark Complete blood count done' }));
    await waitFor(() => expect(screen.getAllByTestId('order-done-line').length).toBeGreaterThanOrEqual(2));
    expect(screen.queryByRole('button', { name: 'Undo mark done for Complete blood count' })).not.toBeInTheDocument();
  });

  it('Undo refused changedSince: "Changed since, not undone"; 403: only the person who marked it, 24 h', async () => {
    const u = userEvent.setup();
    let undoAnswer: () => unknown = () => Promise.reject(refusal('changedSince'));
    route({ doneAnswer: answer({ canUndo: true, event: { uuid: 'ev-old' } }), undo: () => undoAnswer() });
    view();
    await u.click(await screen.findByRole('button', { name: 'Undo mark done for Wound check' }));
    expect(await screen.findByText('Changed since, not undone. Someone updated this order after it was marked done. Check the order.')).toBeInTheDocument();
    expect(calls(UNDO('o-done'))[0][1].body).toEqual({ event: 'ev-old' });
    undoAnswer = () => Promise.reject(status(403));
    await u.click(await screen.findByRole('button', { name: 'Undo mark done for Wound check' }));
    expect(await screen.findByText('Not undone. Only the person who marked it done can undo it, within 24 hours.')).toBeInTheDocument();
  });

  it('a double tap sends one write', async () => {
    let release: (v: unknown) => void = () => undefined;
    fetchMock.mockImplementation((url: string) => (url === COMPLETE('o-cbc') ? new Promise((r) => (release = r)) : Promise.resolve({ data: { results: [] } })));
    view();
    const b = screen.getByRole('button', { name: 'Mark Complete blood count done' });
    act(() => {
      b.click();
      b.click();
    });
    await act(async () => release(answer()));
    expect(calls(COMPLETE('o-cbc'))).toHaveLength(1);
  });

  it('offline: says so, sends nothing', async () => {
    const u = userEvent.setup();
    route();
    view({ online: false, canComplete, complete: ON });
    await u.click(screen.getByRole('button', { name: 'Mark Complete blood count done' }));
    expect(await screen.findByText('Offline. Connect to mark this done.')).toBeInTheDocument();
    expect(fetchMock.mock.calls.filter((c) => String(c[0]).endsWith('/complete'))).toHaveLength(0);
  });

  it('403: "Not available for your role." and the button goes; 400 codes in plain words', async () => {
    const u = userEvent.setup();
    let dress: unknown = refusal('notActive');
    fetchMock.mockImplementation((url: string) =>
      url === COMPLETE('o-cbc') ? Promise.reject(status(403)) : url === COMPLETE('o-dress') ? Promise.reject(dress) : Promise.resolve({ data: { results: [] } }),
    );
    view();
    await u.click(screen.getByRole('button', { name: 'Mark Complete blood count done' }));
    expect(await screen.findByText('Not available for your role.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Mark Complete blood count done' })).not.toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Mark Dressing change done' }));
    expect(await screen.findByText('Not marked done. This order is stopped or expired. The list was reloaded.')).toBeInTheDocument();
    dress = refusal('drugOrder');
    await u.click(screen.getByRole('button', { name: 'Mark Dressing change done' }));
    expect(await screen.findByText('Not marked done. Medicines are completed by Dispense or the medicine round, not here.')).toBeInTheDocument();
    dress = { response: { status: 400 }, responseBody: { error: { message: 'x' } } };
    await u.click(screen.getByRole('button', { name: 'Mark Dressing change done' }));
    expect(await screen.findByText('Not marked done. This order may have been stopped or changed. The list was reloaded: check the order.')).toBeInTheDocument();
    // each refused tap was a new tap: a new uuid
    const uuids = calls(COMPLETE('o-dress')).map((c) => c[1].body.uuid);
    expect(new Set(uuids).size).toBe(3);
  });

  it('no answer: Try again sends the SAME uuid (the server returns the first event, nothing written twice)', async () => {
    const u = userEvent.setup();
    let n = 0;
    fetchMock.mockImplementation((url: string) => {
      if (url === COMPLETE('o-cbc')) {
        n += 1;
        return n === 1 ? Promise.reject(transport()) : Promise.resolve(answer());
      }
      return Promise.resolve({ data: { results: [] } });
    });
    view();
    await u.click(screen.getByRole('button', { name: 'Mark Complete blood count done' }));
    expect(await screen.findByText(/Not confirmed\. The server did not answer\./)).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Try again: mark Complete blood count done' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: /Complete blood count done$/ })).not.toBeInTheDocument());
    const sent = calls(COMPLETE('o-cbc')).map((c) => c[1].body.uuid);
    expect(sent).toHaveLength(2);
    expect(sent[0]).toBe(sent[1]);
  });
});
