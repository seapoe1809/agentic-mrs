/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import * as fs from 'fs';
import * as path from 'path';
import React from 'react';
import { act, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import useSWR, { SWRConfig } from 'swr';
import { openmrsFetch, useConfig, usePatient, useSession } from '@openmrs/esm-framework';
import NewOrderScreen, { NewOrderView, type NewOrderViewProps } from './chart/order-new.component';
import { RequestStopSheet } from './chart/request-stop-sheet.component';
import { useRequestStop, useStopOrder } from './chart/use-stop-order';
import type { CosignFeature } from './components/cosign.component';
import { useVisitStart } from './components/visit-start';
import { showToast } from './kit/overlays.component';
import { useActiveOrders } from './resources/chart-lists.resource';
import type { OrderEntryConfig } from './resources/orders.resource';
import {
  type PendingList,
  type RawPendingOrder,
  inboxUrl,
  mapPendingOrder,
  pageAfterWrite,
  patientPendingUrl,
  pendingErrorText,
  refusalWords,
  sentUrl,
  withoutResent,
} from './resources/pending-order.resource';
import { REFRESH_SLOW_MS, REFRESH_WAIT_MS, useRevalidatePatient, useRevalidateWithin } from './resources/revalidate';
import { PendingOrderScreen, PendingOrderView } from './screens/cosign.component';
import { CosignTiles, ReturnedAlert, SentForCosignSection } from './screens/cosign-lists.component';
import { BUTTON_PRIVILEGES } from './shell/button-privileges';
import { testConfig, tracked } from './test-utils/fixtures';
import { renderInApp } from './test-utils/render';

// BUG-0415 (a confirmed write is told at once), BUG-0416 (Review opens at its top), BUG-0417 (plain refusals by the
// button), BUG-0418 (values under labels), BUG-0419 (returned requests can go), BUG-0420, BUG-0421. Synthetic data only.

jest.mock('./kit/overlays.component', () => ({ ...jest.requireActual('./kit/overlays.component'), showToast: jest.fn() }));
const toast = showToast as jest.Mock;
const fetchMock = openmrsFetch as jest.Mock;
const P = '00000000-0000-4000-8000-000000000415';
const BASE = '/ws/rest/v1/agenticmrs/pendingorder';
const BEHIND = 'Saved. Some lists are still loading and may be out of date. Check them before you do the same again.';
const PATIENT = { id: P, name: [{ given: ['Zzsc'], family: 'Example' }], gender: 'female', birthDate: '1990-01-01', identifier: [{ value: 'TEST-415', use: 'official' }] };
const never = () => new Promise<never>(() => undefined);
const refused = (status: number, error?: Record<string, unknown>) => Object.assign(new Error(String(status)), { response: { status }, responseBody: error ? { error } : undefined });

type Init = { method?: string; body?: Record<string, unknown> };
type Handler = (url: string, init?: Init) => unknown;
function serve(routes: Handler) {
  const calls: Array<{ url: string; method: string; body?: Record<string, unknown> }> = [];
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url: string, init?: Init) => {
    calls.push({ url: String(url), method: init?.method ?? 'GET', body: init?.body });
    const r = routes(String(url), init);
    if (r instanceof Promise) {
      return r;
    }
    if (r !== undefined) {
      return { data: r };
    }
    return { data: String(url).includes(`/Patient/${P}`) ? PATIENT : { results: [], entry: [] } };
  });
  return calls;
}
const posts = (calls: Array<{ url: string; method: string }>, re: RegExp) => calls.filter((c) => c.method === 'POST' && re.test(c.url));
const own = (children: React.ReactNode, map = new Map()) => <SWRConfig value={{ provider: () => map, dedupingInterval: 0 }}>{children}</SWRConfig>;

let clock = Date.now();
beforeEach(() => {
  toast.mockReset();
  // the "may be out of date" toast is said once per 8 s: every test starts well after the last one
  clock += 3600_000;
  (useConfig as jest.Mock).mockReturnValue(testConfig());
  (useSession as jest.Mock).mockReturnValue({
    authenticated: true,
    user: { uuid: 'u-doc', display: 'ada', roles: [{ display: 'System Developer' }], privileges: ['Get Orders', ...BUTTON_PRIVILEGES['order.cosign']![0], ...BUTTON_PRIVILEGES['order.new']![0]].map((display) => ({ display })) },
    sessionLocation: { uuid: 'loc-1', display: 'Test ward' },
    currentProvider: { uuid: 'prov-doc' },
  });
  (usePatient as jest.Mock).mockReturnValue({ patient: PATIENT, isLoading: false });
});
afterEach(() => jest.useRealTimers());

// ------------------------------------------------------------------------------------------------- the shared helper

describe('BUG-0415 the shared refresh', () => {
  /** One list on screen; `answers` = what each load does. */
  function list(answers: Array<() => Promise<string>>) {
    jest.useFakeTimers({ now: clock });
    let n = 0;
    const fetcher = jest.fn(() => answers[Math.min(n++, answers.length - 1)]());
    const wrapper = ({ children }: { children: React.ReactNode }) => own(children);
    const h = renderHook(
      () => {
        const { data, error } = useSWR(`/list?patient=${P}`, fetcher, { shouldRetryOnError: false }); // read here: SWR only re-renders for what is read
        return { row: { data, error }, patient: useRevalidatePatient(), within: useRevalidateWithin() };
      },
      { wrapper },
    );
    return { ...h, fetcher };
  }
  const flush = (ms = 0) => act(async () => void (await jest.advanceTimersByTimeAsync(ms)));

  it('normal: nothing to await, the new data arrives, no extra words', async () => {
    const { result } = list([async () => 'old', async () => 'new']);
    await flush();
    expect(result.current.row.data).toBe('old');
    let returned: unknown = 'x';
    act(() => void (returned = result.current.patient(P)));
    expect(returned).toBeUndefined();
    await flush(REFRESH_SLOW_MS * 2);
    expect(result.current.row.data).toBe('new');
    expect(toast).not.toHaveBeenCalled();
  });

  it('never settles: the caller goes on at once; the old data is said to be old, once', async () => {
    const { result } = list([async () => 'old', never]);
    await flush();
    act(() => result.current.patient(P));
    await flush(REFRESH_SLOW_MS - 1);
    expect(toast).not.toHaveBeenCalled();
    act(() => result.current.patient(P));
    await flush(REFRESH_SLOW_MS + 1);
    expect(toast.mock.calls).toEqual([[BEHIND, 'warning', 8000]]);
  });

  it('fails: never throws at the caller; old data still on screen is said to be old', async () => {
    const { result } = list([async () => 'old', () => Promise.reject(refused(500))]);
    await flush();
    act(() => result.current.patient(P));
    await flush();
    expect(result.current.row.data).toBe('old');
    expect(toast.mock.calls).toEqual([[BEHIND, 'warning', 8000]]);
  });

  it('a list the write made wrong is emptied at once: "loading" or "failed", never the old rows as current', async () => {
    const { result } = list([async () => 'old', () => Promise.reject(refused(500))]);
    await flush();
    act(() => result.current.patient(P, { outdated: () => true }));
    expect(result.current.row.data).toBeUndefined();
    await flush();
    expect(result.current.row.data).toBeUndefined();
    expect(result.current.row.error).toBeTruthy();
    expect(toast).not.toHaveBeenCalled(); // the list itself says that it did not load
  });

  it('other patients are left alone', async () => {
    const { result, fetcher } = list([async () => 'old']);
    await flush();
    act(() => result.current.patient('someone-else'));
    act(() => result.current.patient(''));
    await flush();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('the limited wait: true as soon as the list answers, false at the limit, never longer and never a rejection', async () => {
    const ok = list([async () => 'old', async () => 'new']);
    await flush();
    let got: boolean | undefined;
    act(() => void ok.result.current.within(() => true).then((x) => (got = x)));
    await flush();
    expect(got).toBe(true);
    ok.unmount();
    const hung = list([async () => 'old', never]);
    await flush();
    let late: boolean | undefined;
    act(() => void hung.result.current.within(() => true).then((x) => (late = x)));
    await flush(REFRESH_WAIT_MS - 1);
    expect(late).toBeUndefined();
    await flush(1);
    expect(late).toBe(false);
    expect(toast).toHaveBeenCalledWith(BEHIND, 'warning', 8000);
  });

  it('no screen waits for the unlimited refresh again (source check)', () => {
    const bad: Array<string> = [];
    const walk = (dir: string) => {
      for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, f.name);
        if (f.isDirectory()) {
          walk(p);
        } else if (/\.tsx?$/.test(f.name) && !/\.test\./.test(f.name)) {
          fs.readFileSync(p, 'utf8').split('\n').forEach((line, i) => {
            if (/await (Promise\.\w+\(\[)?(revalidate|revalidatePatient|refreshVisits|refreshQueue|refreshLists|refreshCosign)\(/.test(line)) {
              bad.push(`${path.relative(__dirname, p)}:${i + 1}`);
            }
          });
        }
      }
    };
    walk(__dirname);
    expect(bad).toEqual([]);
  });
});

// ------------------------------------------------------------------------------------------------- Sign

const rawOrderEntry = {
  drugDosingUnits: [{ uuid: 'u-tab', display: 'Tablet' }],
  drugRoutes: [{ uuid: 'r-oral', display: 'Oral' }],
  orderFrequencies: [{ uuid: 'f-bd', display: 'Twice daily' }],
  durationUnits: [{ uuid: 'd-days', display: 'Days' }],
  drugDispensingUnits: [{ uuid: 'u-tab', display: 'Tablet' }],
};
const orderRow = (uuid: string, name: string) => ({ uuid, display: `(NEW) ${name}`, orderType: { uuid: 'ot', display: 'Test order' }, concept: { uuid: `c-${uuid}`, display: name }, dateActivated: '2026-12-19T08:00:00.000+0000' });

describe('BUG-0415 New order: Sign', () => {
  const setUuid = testConfig().orders.labOrderablesConceptSetUuid;
  const careSetting = testConfig().orders.careSettingUuid;
  function OrdersList() {
    const o = useActiveOrders(P, careSetting);
    return <p data-testid="orders">{o.data ? o.data.map((x) => x.name).join(', ') || 'none' : o.error ? 'did not load' : 'loading'}</p>;
  }
  /** `after`: how the patient's reads behave once the order is on the server. */
  async function sign(after: { allergies?: () => Promise<unknown>; orders?: () => Promise<unknown> }, post?: () => Promise<unknown>) {
    let placed = false;
    const calls = serve((url, init) => {
      if (init?.method === 'POST' && /\/encounter$/.test(url)) {
        if (post) {
          return post();
        }
        placed = true;
        return { uuid: 'enc-1' };
      }
      if (placed && /AllergyIntolerance|\/allergy/.test(url) && after.allergies) {
        return after.allergies();
      }
      if (url.includes('/order?patient=')) {
        return placed ? (after.orders ? after.orders() : { results: [orderRow('new', 'New test'), orderRow('old', 'Old test')] }) : { results: [orderRow('old', 'Old test')] };
      }
      if (url.includes('/visit?patient=')) {
        return { results: [{ uuid: 'v-1', visitType: { display: 'OPD' }, startDatetime: '2026-12-19T08:00:00.000+0000' }] };
      }
      if (url.includes(`/concept/${setUuid}`)) {
        return { uuid: setUuid, setMembers: [{ uuid: 'c-cbc', display: 'Test-complete blood count', conceptClass: { display: 'Test' } }] };
      }
      return url.endsWith('/orderentryconfig') ? rawOrderEntry : undefined;
    });
    renderInApp(
      own(
        <Routes>
          <Route path="/patient/:patientUuid/orders/new" element={<NewOrderScreen patientUuid={P} />} />
          <Route path="/patient/:patientUuid/orders" element={<OrdersList />} />
        </Routes>,
      ),
      `/patient/${P}/orders/new`,
    );
    await userEvent.type(await screen.findByLabelText('Search tests'), 'compl');
    await userEvent.click(await screen.findByRole('radio', { name: /Test-complete blood count/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Review order' }));
    const button = await screen.findByRole('button', { name: 'Sign order' });
    await waitFor(() => expect(button).toBeEnabled());
    await userEvent.dblClick(button);
    return calls;
  }

  it('the allergy request never answers: "Order signed." and Orders at once; two taps = one order', async () => {
    const calls = await sign({ allergies: never });
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Order signed.'));
    await waitFor(() => expect(screen.getByTestId('orders')).toHaveTextContent('New test, Old test'));
    expect(posts(calls, /\/encounter$/)).toHaveLength(1);
  });

  it('normal: the new order is on the list as soon as its refresh arrives', async () => {
    const calls = await sign({});
    await waitFor(() => expect(screen.getByTestId('orders')).toHaveTextContent('New test, Old test'));
    expect(toast.mock.calls.filter(([m]) => m === 'Order signed.')).toHaveLength(1);
    expect(posts(calls, /\/encounter$/)).toHaveLength(1);
  });

  it('the orders request itself never answers: signed is said, the list says loading and never shows the old list as current', async () => {
    await sign({ orders: never });
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Order signed.'));
    expect(await screen.findByTestId('orders')).toHaveTextContent('loading');
  });

  it('the orders request fails: signed is said, the list says it did not load', async () => {
    await sign({ orders: () => Promise.reject(refused(500)) });
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Order signed.'));
    await waitFor(() => expect(screen.getByTestId('orders')).toHaveTextContent('did not load'));
  });

  it('BUG-0417: a refused Sign is said by the button in plain words, no code, nothing said to be signed', async () => {
    await sign({}, () => Promise.reject(refused(400, { message: '[DrugOrder.error.doseIsNullForDosingTypeSimple]', code: 'x' })));
    const bar = await screen.findByTestId('bottom-action-bar');
    const alert = await within(bar).findByRole('alert');
    expect(alert).toHaveTextContent("Order not signed. The dose details are not complete or don't fit. Check the dose, unit, route, how often and quantity.");
    expect(alert).not.toHaveTextContent('DrugOrder');
    expect(toast).not.toHaveBeenCalled();
    // the refusal belongs to that Review: gone after Add more
    await userEvent.click(screen.getByRole('button', { name: 'Add more' }));
    await userEvent.click(screen.getByRole('button', { name: /^Review/ }));
    expect(within(screen.getByTestId('bottom-action-bar')).queryByRole('alert')).toBeNull();
  });
});

// ------------------------------------------------------------------------------------------------- Cosign

const DRUG_LINE = { type: 'drugorder', action: 'NEW', name: 'Amoxicillin 500mg', detail: '1 Capsule' };
const STOP_LINE = { type: 'drugorder', action: 'DISCONTINUE', name: 'Amoxicillin 500mg', previousOrder: 'o-1', reason: 'Side effect', stops: 'Amoxicillin 500mg ORD-1' };
const rep = (over: Partial<RawPendingOrder> = {}): RawPendingOrder => ({
  uuid: 'po-1',
  status: 'PENDING',
  patient: { uuid: P, display: 'Zzsc Example' },
  visit: { uuid: 'v-1' },
  submitter: { uuid: 'u-nurse', display: 'nia', provider: { uuid: 'prov-nurse', display: 'Nia Nurse' } },
  cosigner: { uuid: 'prov-doc', display: 'Ada Okafor' },
  dateSubmitted: '2026-12-19T10:15:00.000+0000',
  lines: [DRUG_LINE],
  events: [],
  ...over,
});
const page = (results: Array<RawPendingOrder>) => ({ results, totalCount: results.length });

describe('BUG-0415 / 0417 Order for cosign (screen)', () => {
  async function open(post: () => unknown, after: () => Promise<unknown> = async () => ({ data: { results: [] } })) {
    let done = false;
    const calls = serve((url, init) => {
      if (init?.method === 'POST') {
        const r = post();
        done = !(r instanceof Promise);
        return r;
      }
      if (done && /AllergyIntolerance|pendingorder/.test(url)) {
        return after();
      }
      if (url.startsWith(inboxUrl(undefined))) {
        return page([rep(), rep({ uuid: 'po-9', patient: { uuid: 'p-9', display: 'Other Person' } })]);
      }
      return url === `${BASE}/po-1` ? rep() : undefined;
    });
    const map = new Map();
    renderInApp(
      own(
        <Routes>
          <Route path="/cosign/:pendingUuid" element={<PendingOrderScreen />} />
          <Route path="/cosign" element={<p>the inbox</p>} />
        </Routes>,
        map,
      ),
      '/cosign/po-1',
    );
    const button = await screen.findByRole('button', { name: 'Cosign' });
    await waitFor(() => expect(button).toBeEnabled());
    await userEvent.dblClick(button);
    const inbox = () => (map.get(inboxUrl(undefined)) as { data?: { data?: { results?: Array<{ uuid: string }>; totalCount?: number } } })?.data?.data;
    return { calls, inbox };
  }

  it.each([
    ['never answers', never],
    ['fails', () => Promise.reject(refused(500))],
  ])('the reload %s: cosigned is said, the list opens without that request, one POST for two taps', async (_n, after) => {
    const { calls, inbox } = await open(() => ({ pendingOrder: rep({ status: 'COSIGNED' }), orders: [{ uuid: 'o-9' }] }), after as () => Promise<unknown>);
    await waitFor(() => expect(toast).toHaveBeenCalledWith('1 order cosigned. It is active now, under your name.', 'success'));
    expect(await screen.findByText('the inbox', undefined, { timeout: 3000 })).toBeInTheDocument();
    expect(posts(calls, /\/cosign$/)).toHaveLength(1);
    expect(inbox()).toMatchObject({ results: [{ uuid: 'po-9' }], totalCount: 1 });
  });

  it('already active (the tester\'s 400): plain words right above the button, read out, no code, nothing said to be done', async () => {
    await open(() => Promise.reject(refused(400, { message: 'Order.cannot.have.more.than.one', code: 'agenticmrs.error', translatedMessage: 'Cannot have more than one active order for the same orderable and care setting at same time' })));
    const alert = await within(await screen.findByTestId('bottom-action-bar')).findByRole('alert');
    expect(alert).toHaveTextContent('Not cosigned. This medicine is already active for the patient. Edit it or return it.');
    expect(document.body).not.toHaveTextContent('Order.cannot');
    expect(document.body).not.toHaveTextContent('Cannot have more than one');
    expect(toast).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Cosign' })).toBeEnabled();
  });

  it('decided meanwhile: says so and reads the request again', async () => {
    const { calls } = await open(() => Promise.reject(refused(400, { message: '[this order was withdrawn and cannot be cosigned]' })));
    expect(await screen.findByText('Not cosigned. The sender withdrew this request.')).toBeInTheDocument();
    await waitFor(() => expect(calls.filter((c) => c.method === 'GET' && c.url === `${BASE}/po-1`).length).toBeGreaterThan(1));
  });
});

describe('BUG-0417 refusal words', () => {
  const t = ((_k: string, d: string) => d) as never;
  it.each([
    ['Order.cannot.discontinue.inactive', /has ended already/],
    ['[orders[0].previousOrder is not active any more (stopped, expired or voided); start a new order instead]', /has ended already/],
    ['Order.orderable.doesnot.match', /doesn't match the order it replaces/],
    ['DrugOrder.error.quantityIsNullForOutPatient', /dose details are not complete/],
    ['Order.type.cannot.determine', /Choose it again/],
    ['Encounter.datetimeShouldBeBeforeCurrent', /doesn't fit the visit/],
    ['[this order was returned and cannot be cosigned]', /returned to the sender already/],
    ['[this order was cosigned and cannot be returned]', /cosigned already/],
    ['[a stop request cannot be edited; cosign it as sent or return it with a reason]', /can't be edited/],
    ['[this order was already sent again and cannot be withdrawn; open the new request]', /You sent this request again already\. Open the new request from Tasks\./],
  ])('%s', (message, words) => {
    expect(refusalWords(refused(400, { message }), t)).toMatch(words);
  });

  it('no mapping: the server\'s words, else its translatedMessage; a raw code, class name or SQL alone is never shown', () => {
    const say = (error: Record<string, unknown>) => [refusalWords(refused(400, error), t), pendingErrorText(refused(400, error))];
    expect(say({ message: '[the visit is not this patient\'s]' })).toEqual([undefined, "the visit is not this patient's"]);
    expect(say({ message: 'Some.new.code', translatedMessage: 'Words for people' })).toEqual([undefined, 'Words for people']);
    expect(say({ message: 'Some.new.code', translatedMessage: 'Some.new.code' })).toEqual([undefined, undefined]);
    expect(say({ message: '[Some.code]' })).toEqual([undefined, undefined]);
    expect(say({ message: 'org.openmrs.api.APIException: x' })).toEqual([undefined, undefined]);
    expect(say({})).toEqual([undefined, undefined]);
  });
});

// ------------------------------------------------------------------------------------------------- BUG-0419 / 0420

const feature = (over: Partial<CosignFeature> = {}): CosignFeature => ({
  path: undefined, canSubmit: true, canCosign: false, inboxOn: false, cosignAny: false, inbox: tracked<PendingList>(), sent: tracked<PendingList>(), inboxAvailability: 'off', sentAvailability: 'available',
  me: { user: 'u-nurse', provider: 'prov-nurse' },
  ...over,
});
function view(raw: RawPendingOrder, over: Partial<React.ComponentProps<typeof PendingOrderView>> = {}) {
  const props = { onCosign: jest.fn(), onReturn: jest.fn(async () => undefined), onWithdraw: jest.fn(async () => undefined), onEditAndCosign: jest.fn(), onEditAndResend: jest.fn(), onDone: jest.fn() };
  serve(() => undefined);
  renderInApp(own(<PendingOrderView item={tracked({ data: mapPendingOrder(raw) })} feature={feature()} online patient={PATIENT as never} allergies={tracked({ data: [] })} {...props} {...over} />), '/cosign/po-1');
  return props;
}
const returnedStop = rep({ status: 'RETURNED', returnReason: 'Keep it for now', lines: [STOP_LINE] });
const returnedOrder = rep({ status: 'RETURNED', returnReason: 'Dose too high' });

describe('BUG-0419 a returned request can leave my list', () => {
  it('stop: "Got it, remove from my list", confirm, one withdraw, leaves', async () => {
    const p = view(returnedStop);
    await userEvent.click(screen.getByRole('button', { name: 'Got it, remove from my list' }));
    expect(p.onWithdraw).not.toHaveBeenCalled();
    const dialog = await screen.findByRole('dialog', { name: /Remove from your list\?/ });
    expect(dialog).toHaveTextContent('Zzsc Example');
    expect(within(dialog).queryByRole('textbox')).toBeNull();
    await userEvent.dblClick(within(dialog).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(p.onDone).toHaveBeenCalledTimes(1));
    expect(p.onWithdraw).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenCalledWith('Removed from your list. Nothing was stopped.', 'info');
  });

  it('order: "Don\'t resend" next to Edit and resend; "Keep it" changes nothing', async () => {
    const p = view(returnedOrder);
    expect(screen.getByRole('button', { name: 'Edit and resend' })).toBeEnabled();
    await userEvent.click(screen.getByRole('button', { name: "Don't resend" }));
    let dialog = await screen.findByRole('dialog', { name: /Don't resend this order\?/ });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Keep it' }));
    expect(p.onWithdraw).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: "Don't resend" }));
    dialog = await screen.findByRole('dialog', { name: /Don't resend this order\?/ });
    await userEvent.click(within(dialog).getByRole('button', { name: "Don't resend" }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Removed from your list. Nothing was ordered.', 'info'));
  });

  it.each([
    ['an older server', refused(400, { message: '[this order was returned and cannot be withdrawn]' }), "Not removed. Your server can't do this yet, so the request stays on your list. Ask your clinic admin."],
    ['sent again already', refused(400, { message: '[this order was already sent again and cannot be withdrawn; open the new request]' }), 'Not removed. You sent this request again already. Open the new request from Tasks.'],
    ['no answer', new TypeError('Failed to fetch'), 'Not done. The server did not respond. Try again.'],
  ])('%s: said plainly, the request stays', async (_n, error, words) => {
    const p = view(returnedStop, { onWithdraw: jest.fn(() => Promise.reject(error)) });
    await userEvent.click(screen.getByRole('button', { name: 'Got it, remove from my list' }));
    const dialog = await screen.findByRole('dialog', { name: /Remove from your list\?/ });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(words);
    expect(p.onDone).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();
    expect(screen.getByText(/Returned by/)).toBeInTheDocument();
  });

  it('not offered to anyone but the sender; off while offline', () => {
    view(returnedStop, { feature: feature({ me: { user: 'u-other', provider: 'prov-x' } }) });
    expect(screen.queryByRole('button', { name: 'Got it, remove from my list' })).toBeNull();
    view(returnedStop, { online: false });
    expect(screen.getByRole('button', { name: 'Got it, remove from my list' })).toBeDisabled();
  });
});

describe('BUG-0419 a returned request that was sent again', () => {
  const A = rep({ uuid: 'a', status: 'RETURNED', returnReason: 'Dose too high' });
  const lists = (...raw: Array<RawPendingOrder>) => {
    const f = feature({ sent: tracked<PendingList>({ data: { rows: raw.map(mapPendingOrder), total: raw.length } }) });
    renderInApp(
      <>
        <ReturnedAlert feature={f} />
        <CosignTiles feature={f} />
        <SentForCosignSection feature={f} />
      </>,
    );
    return within(screen.getByRole('list', { name: 'Sent for cosign' })).getAllByRole('listitem');
  };

  it('returned and not sent again (another request for the same medicine is no proof): still shown and counted', () => {
    expect(lists(A, rep({ uuid: 'other' }))).toHaveLength(2);
    expect(screen.getByText(/An order for Zzsc Example was returned to you/)).toBeInTheDocument();
    expect(screen.getByText('1 returned')).toBeInTheDocument();
  });

  it('returned and sent again (the newer one names it): not in the alert, the count or the list', () => {
    expect(lists(rep({ uuid: 'b', previousPendingOrder: 'a' }), A)).toHaveLength(1);
    expect(screen.queryByText(/returned to you/)).toBeNull();
    expect(screen.queryByText('1 returned')).toBeNull();
  });

  it('the one sent again is returned too: shown once', () => {
    expect(lists(rep({ uuid: 'b', status: 'RETURNED', returnReason: 'Still too high', previousPendingOrder: { uuid: 'a' } }), A)).toHaveLength(1);
    expect(screen.getByText(/An order for Zzsc Example was returned to you/)).toBeInTheDocument();
    expect(screen.getByText('1 returned')).toBeInTheDocument();
    expect(withoutResent([A].map(mapPendingOrder))).toHaveLength(1);
  });
});

describe('BUG-0415 the cached request lists after a write', () => {
  const inbox = inboxUrl(undefined);
  const mine = sentUrl(undefined);
  const chart = patientPendingUrl(undefined, P);
  const uuids = (p: ReturnType<typeof pageAfterWrite>) => p?.data?.results?.map((r) => r.uuid);
  it('a sent request shows on the chart and in Sent for cosign; never in another patient\'s list or someone\'s inbox', () => {
    const empty = { data: page([]) };
    expect(uuids(pageAfterWrite(chart, empty, rep(), true))).toEqual(['po-1']);
    expect(uuids(pageAfterWrite(mine, empty, rep(), true))).toEqual(['po-1']);
    expect(pageAfterWrite(mine, empty, rep(), false)).toBe(empty);
    expect(pageAfterWrite(patientPendingUrl(undefined, 'p-other'), empty, rep(), true)).toBe(empty);
    expect(pageAfterWrite(inbox, empty, rep(), true)).toBe(empty);
  });
  it('a decided request leaves the lists of waiting ones; a returned one stays with the sender, with its new state', () => {
    const one = { data: page([rep()]) };
    expect(pageAfterWrite(inbox, one, { uuid: 'po-1', status: 'COSIGNED' }, false)?.data).toEqual({ results: [], totalCount: 0 });
    expect(uuids(pageAfterWrite(chart, one, rep({ status: 'RETURNED' }), false))).toEqual([]);
    expect(pageAfterWrite(mine, one, rep({ status: 'RETURNED' }), false)?.data?.results?.[0].status).toBe('RETURNED');
    expect(uuids(pageAfterWrite(mine, one, { uuid: 'po-1', status: 'WITHDRAWN' }, false))).toEqual([]);
  });
  it('nothing usable in the reply (no lines, no status): the list waits for its reload', () => {
    const empty = { data: page([]) };
    expect(pageAfterWrite(chart, empty, { uuid: 'x' }, true)).toBe(empty);
    expect(pageAfterWrite(chart, undefined, rep(), true)).toBeUndefined();
  });
});

describe('BUG-0420', () => {
  const cosigner = { path: undefined, visitUuid: 'v-1', online: true, onClose: () => undefined, onSend: async () => undefined };
  it('Request stop names the patient', async () => {
    serve(() => undefined);
    renderInApp(
      own(
        <Routes>
          <Route path="/patient/:patientUuid/orders" element={<RequestStopSheet open title="Amoxicillin 500mg" {...cosigner} />} />
        </Routes>,
      ),
      `/patient/${P}/orders`,
    );
    expect(await within(await screen.findByRole('dialog', { name: /Request stop/ })).findByText('Zzsc Example')).toBeInTheDocument();
  });
  it('returning a stop: the example fits a stop; returning an order keeps its own', async () => {
    const doctor = feature({ canSubmit: false, canCosign: true, me: { user: 'u-doc', provider: 'prov-doc' } });
    view(rep({ lines: [STOP_LINE] }), { feature: doctor });
    await userEvent.click(screen.getByRole('button', { name: /^Return to/ }));
    const dialog = await screen.findByRole('dialog', { name: /Return this stop request\?/ });
    expect(dialog).toHaveTextContent('For example: Still needed until the review.');
    expect(dialog).not.toHaveTextContent('weight');
  });
});

// ------------------------------------------------------------------------------------------------- BUG-0416 / 0418 / 0421

const cfg: OrderEntryConfig = {
  doseUnits: [{ uuid: 'u-tab', display: 'Tablet' }],
  routes: [{ uuid: 'r-oral', display: 'Oral' }],
  frequencies: [{ uuid: 'f-bd', display: 'Twice daily' }],
  durationUnits: [{ uuid: 'd-days', display: 'Days' }],
  dispensingUnits: [{ uuid: 'u-tab', display: 'Tablet' }],
};
function form(over: Partial<NewOrderViewProps> = {}) {
  serve(() => undefined);
  renderInApp(
    own(
      <NewOrderView
        patientUuid={P}
        patient={PATIENT as never}
        visit={tracked({ data: { uuid: 'v-1', type: 'OPD' } })}
        allergies={tracked({ data: [] })}
        online
        providerUuid="prov-doc"
        orderConfig={tracked({ data: cfg })}
        labTests={tracked({ data: [{ uuid: 'c-cbc', display: 'Complete blood count', panel: false }] })}
        useDrugs={() => tracked({ data: [] })}
        onSign={jest.fn(async () => undefined)}
        {...over}
      />,
    ),
    `/patient/${P}/orders/new`,
  );
}

describe('BUG-0416 every step of New order opens at its top', () => {
  it('form -> Review -> Add more -> Review -> Edit: top of the page, focus on that step\'s heading', async () => {
    const scroll = jest.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
    form();
    await userEvent.type(screen.getByLabelText('Search tests'), 'compl');
    await userEvent.click(await screen.findByRole('radio', { name: /Complete blood count/ }));
    const step = async (button: string | RegExp, heading: string) => {
      scroll.mockClear();
      await userEvent.click(screen.getByRole('button', { name: button }));
      const h = await screen.findByRole('heading', { name: heading });
      await waitFor(() => expect(h).toHaveFocus());
      expect(scroll).toHaveBeenCalledWith(0, 0);
    };
    await step('Review order', 'Check before you sign');
    await step('Add more', 'Order details');
    await step(/^Review/, 'Check before you sign');
    await step(/^Edit Complete/, 'Order details');
    expect(screen.getByText('Complete blood count')).toBeInTheDocument(); // the order is back in the form
    scroll.mockRestore();
  });

  it('opening the form moves neither the page nor the focus', () => {
    form();
    expect(screen.getByRole('heading', { name: 'Order details' })).not.toHaveFocus();
  });
});

it('BUG-0418: each value is grouped with its label, so it can go under it at large text', () => {
  form({ seedBasket: [{ id: 'b1', draft: { kind: 'lab', test: { uuid: 'c-cbc', display: 'Complete blood count' }, urgency: 'ROUTINE', instructions: '' } }] });
  const terms = screen.getAllByRole('term');
  expect(terms.length).toBeGreaterThan(2);
  terms.forEach((dt) => {
    expect(dt.parentElement!.tagName).toBe('DIV');
    expect(dt.nextElementSibling!.tagName).toBe('DD');
  });
});

it('BUG-0421: the form says "Refer to"; the printed letter keeps "To"', () => {
  const en = JSON.parse(fs.readFileSync(path.join(__dirname, '../translations/en.json'), 'utf8'));
  expect([en.referTo, en.referralTo]).toEqual(['Refer to', 'To']);
  const src = fs.readFileSync(path.join(__dirname, 'chart/order-new.component.tsx'), 'utf8');
  expect(src.match(/t\('referralTo'/g)).toHaveLength(1);
  expect(src).toContain("label={t('referTo', 'Refer to')}");
});

// ------------------------------------------------------------------------------------------------- the other writes

describe('BUG-0415 stop, request stop, start visit', () => {
  /** Runs `use` next to a patient read that never answers again after the first time. */
  function beside<T>(use: () => T, post: Handler) {
    let first = true;
    const calls = serve((url, init) => {
      if (init?.method === 'POST') {
        return post(url, init);
      }
      if (url.includes('/allergy-probe')) {
        const r = first ? { results: [] } : never();
        first = false;
        return r;
      }
      return /\/order\/o-1/.test(url) ? { uuid: 'o-1', type: 'drugorder', concept: { uuid: 'c' }, careSetting: { uuid: 'cs' }, drug: { uuid: 'd' } } : undefined;
    });
    const h = renderHook(
      () => {
        useSWR(`/allergy-probe?patient=${P}`, (u: string) => openmrsFetch(u));
        return use();
      },
      { wrapper: ({ children }) => own(children) },
    );
    return { ...h, calls };
  }
  const settled = async () => act(async () => void (await new Promise((r) => setTimeout(r, 20))));

  it('Stop order: said at once although a patient read hangs', async () => {
    const { result, calls } = beside(() => useStopOrder(P, 'v-1'), () => ({ uuid: 'enc-2' }));
    await settled();
    await act(async () => result.current('o-1', 'Side effect', 'Order stopped.'));
    expect(toast).toHaveBeenCalledWith('Order stopped.');
    expect(posts(calls, /\/encounter$/)).toHaveLength(1);
  });

  it('Request stop: said at once', async () => {
    const { result, calls } = beside(() => useRequestStop(P, 'v-1'), (_u, init) => rep({ uuid: init!.body!.uuid as string, lines: [STOP_LINE] }));
    await settled();
    await act(async () => result.current({ uuid: 'o-1', name: 'Amoxicillin', type: 'Drug order' }, 'Side effect', { uuid: 'prov-doc', name: 'Ada Okafor' }));
    expect(toast).toHaveBeenCalledWith('Stop request sent to Ada Okafor. The order stays active until they cosign.');
    expect(posts(calls, /\/pendingorder$/)).toHaveLength(1);
  });

  it('Start visit: said at once; a patient read that is not the visit is never waited for', async () => {
    const { result } = beside(() => useVisitStart(P), () => ({ uuid: 'v-9' }));
    await settled();
    await act(async () => result.current.onStart('vt-1'));
    expect(toast).toHaveBeenCalledWith('Visit started.');
  });

  it('Start visit: the visit read never answers: said at once, and free again at the limit', async () => {
    let started = false;
    serve((url, init) => {
      if (init?.method === 'POST') {
        started = true;
        return { uuid: 'v-9' };
      }
      return url.includes('/visit?patient=') && started ? never() : undefined;
    });
    jest.useFakeTimers({ now: clock });
    const { result } = renderHook(
      () => {
        useSWR(`/ws/rest/v1/visit?patient=${P}`, (u: string) => openmrsFetch(u));
        return useVisitStart(P);
      },
      { wrapper: ({ children }) => own(children) },
    );
    await act(async () => void (await jest.advanceTimersByTimeAsync(0)));
    let free = false;
    act(() => void result.current.onStart('vt-1').then(() => (free = true)));
    await act(async () => void (await jest.advanceTimersByTimeAsync(REFRESH_WAIT_MS - 1)));
    expect(toast).toHaveBeenCalledWith('Visit started.');
    expect(free).toBe(false);
    await act(async () => void (await jest.advanceTimersByTimeAsync(1)));
    expect(free).toBe(true);
  });
});
