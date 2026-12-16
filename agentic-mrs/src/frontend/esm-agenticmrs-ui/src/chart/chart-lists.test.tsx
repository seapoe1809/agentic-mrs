/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { renderHook, screen, waitFor, act, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { openmrsFetch, useSession } from '@openmrs/esm-framework';
import { OrdersView, ResultsView } from './chart-lists.component';
import { ORDER_REP, type ResultItem, type ResultsPages, mapOrder, mapResult, orderDetail, useActiveOrders, usePatientLabResults } from '../resources/chart-lists.resource';
import { groupLabResults } from '../resources/lab-review.resource';
import { failed, ok } from '../design-gallery/fixtures';
import { fixtureOrders, fixtureResults, fxOrderKinds } from '../design-gallery/wire-gallery';
import { renderInApp } from '../test-utils/render';

// Synthetic data only.
const fetchMock = openmrsFetch as jest.Mock;
beforeEach(() => {
  fetchMock.mockReset();
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { display: 'admin' } });
});
const common = {
  patientUuid: 'p1',
  patient: { name: [{ given: ['Asha'], family: 'Example' }], gender: 'female', birthDate: '1991-02-14', identifier: [{ value: 'TEST-000123' }] },
  allergies: ok([{ id: 'a', allergen: 'Penicillin', reactions: [], severity: 'severe' as const, highCriticality: true }]),
  chartBasePath: '${openmrsSpaBase}patient/${patientUuid}/chart',
};

describe('orders (W-13 list + TASK-0020 stop)', () => {
  it('rep has only fields every order type has (+ fulfiller status); detail from the server text; ACTIVE + care setting + paging', async () => {
    expect(ORDER_REP).not.toMatch(/dose|drug|route|frequency|\btype\b,/);
    expect(ORDER_REP).toContain('fulfillerStatus');
    expect(orderDetail('(NEW) Amlodipine 5mg: 5.0 Milligram Oral Once daily 30 Days')).toBe('5.0 Milligram Oral Once daily 30 Days');
    expect(
      mapOrder({ uuid: 'o', display: '(NEW) X: 1 tab', orderType: { uuid: 'ot', display: 'Drug Order' }, concept: { display: 'X' }, orderer: { display: 'DR-1 - Test Doctor' }, fulfillerStatus: 'IN_PROGRESS' }),
    ).toMatchObject({ name: 'X', detail: '1 tab', orderer: 'Test Doctor', fulfillerStatus: 'IN_PROGRESS', orderTypeUuid: 'ot' });
    fetchMock.mockResolvedValue({ data: { results: [], totalCount: 0 } });
    const { result } = renderHook(() => useActiveOrders('p1', 'cs-out'));
    await waitFor(() => expect(result.current.data).toEqual([]));
    expect(fetchMock.mock.calls[0][0]).toBe(`/ws/rest/v1/order?patient=p1&careSetting=cs-out&status=ACTIVE&limit=100&totalCount=true&v=${ORDER_REP}`);
  });

  it('view only (no handlers): grouped Labs / Meds / Other by order type (config), status + STAT as words, allergies on top, no order controls, no desktop link', () => {
    renderInApp(<OrdersView {...common} dashboard="orders" orders={ok(fixtureOrders)} kinds={fxOrderKinds} />, '/patient/p1/orders');
    expect(screen.getByText('Allergies: Penicillin')).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['Labs', 'Meds', 'Other orders']);
    expect(screen.queryByRole('heading', { name: 'Drug Order' })).not.toBeInTheDocument();
    // TASK-0030: an "Other" free-text order shows the clinician's words as its name
    expect(screen.getByText('Test physiotherapy review')).toBeInTheDocument();
    expect(screen.getByText('STAT')).toBeInTheDocument();
    expect(screen.getAllByText('Active').length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: /new order|stop|sign/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /full chart/ })).not.toBeInTheDocument();
  });

  it('New order FAB; Stop asks first, posts nothing until "Stop order", then passes the reason', async () => {
    const onNewOrder = jest.fn();
    const onStop = jest.fn(() => Promise.resolve());
    renderInApp(<OrdersView {...common} dashboard="orders" orders={ok(fixtureOrders)} kinds={fxOrderKinds} onNewOrder={onNewOrder} onStop={onStop} />);
    await userEvent.click(screen.getByRole('button', { name: 'New order' }));
    expect(onNewOrder).toHaveBeenCalled();
    const first = fixtureOrders[0];
    // TASK-0038 #8: a medicine's Stop sits in its ⋮ sheet (2 taps)
    await userEvent.click(screen.getByRole('button', { name: `Actions for ${first.name}` }));
    await userEvent.click(await screen.findByRole('button', { name: `Stop ${first.name}` }));
    const dialog = await screen.findByRole('dialog', { name: 'Stop this order?' });
    expect(onStop).not.toHaveBeenCalled();
    await waitFor(() => expect(dialog).toHaveFocus()); // the sheet takes focus on open
    await userEvent.type(within(dialog).getByLabelText('Reason (optional)'), 'Course complete');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Stop order' }));
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(onStop).toHaveBeenCalledWith(first, 'Course complete');
  });

  it('Stop is blocked with the reason (no visit / offline) and a failed stop says so', async () => {
    const onStop = jest.fn().mockRejectedValueOnce({ response: { status: 403 } });
    const { unmount } = renderInApp(
      <OrdersView {...common} dashboard="orders" orders={ok(fixtureOrders)} kinds={fxOrderKinds} onStop={onStop} stopBlocked="Orders are placed in a visit. Start a visit first." />,
    );
    await userEvent.click(screen.getByRole('button', { name: `Actions for ${fixtureOrders[0].name}` }));
    await userEvent.click(await screen.findByRole('button', { name: `Stop ${fixtureOrders[0].name}` }));
    expect(await screen.findByText('Orders are placed in a visit. Start a visit first.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Stop order' })).toBeDisabled();
    unmount();
    renderInApp(<OrdersView {...common} dashboard="orders" orders={ok(fixtureOrders)} kinds={fxOrderKinds} onStop={onStop} />);
    await userEvent.click(screen.getByRole('button', { name: `Actions for ${fixtureOrders[0].name}` }));
    await userEvent.click(await screen.findByRole('button', { name: `Stop ${fixtureOrders[0].name}` }));
    await userEvent.click(await screen.findByRole('button', { name: 'Stop order' }));
    expect(await screen.findByText(/You don't have access to stop orders/)).toBeInTheDocument();
  });

  it('empty (with Place an order), error and offline-stop states', async () => {
    const onNewOrder = jest.fn();
    const { unmount } = renderInApp(<OrdersView {...common} dashboard="orders" orders={ok([])} onNewOrder={onNewOrder} />);
    expect(screen.getByText('No active orders.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Place an order' }));
    expect(onNewOrder).toHaveBeenCalled();
    unmount();
    const r2 = renderInApp(<OrdersView {...common} dashboard="orders" orders={failed()} />);
    expect(screen.getByText("Orders didn't load. Try again.")).toBeInTheDocument();
    r2.unmount();
    renderInApp(<OrdersView {...common} dashboard="orders" orders={ok(fixtureOrders)} kinds={fxOrderKinds} onStop={jest.fn()} online={false} />);
    await userEvent.click(screen.getByRole('button', { name: `Actions for ${fixtureOrders[0].name}` }));
    await userEvent.click(await screen.findByRole('button', { name: `Stop ${fixtureOrders[0].name}` }));
    expect(await screen.findByText('Offline. Connect to stop an order.')).toBeInTheDocument();
  });
});

// ---------------- lab review ----------------

const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
function series(): Array<ResultItem> {
  // newest first, as the server sends them
  return [
    { id: 'k3', conceptUuid: 'K', name: 'Serum potassium', value: '6.9', numeric: 6.9, unit: 'mmol/L', interpretationCode: 'HH', effective: hoursAgo(1), range: '3.5–5.1', critical: '< 2.5 or > 6.5' },
    { id: 'n1', conceptUuid: 'NA', name: 'Serum sodium', value: '140', numeric: 140, unit: 'mmol/L', interpretationCode: 'N', effective: hoursAgo(1), range: '135–145' },
    { id: 'k2', conceptUuid: 'K', name: 'Serum potassium', value: '5.6', numeric: 5.6, unit: 'mmol/L', interpretationCode: 'H', effective: hoursAgo(30), range: '3.5–5.1' },
    { id: 'g1', conceptUuid: 'G', name: 'Serum glucose', value: '182', numeric: 182, unit: 'mg/dl', interpretationCode: 'H', effective: hoursAgo(40), range: '70–140' },
    { id: 'k1', conceptUuid: 'K', name: 'Serum potassium', value: '4.4', numeric: 4.4, unit: 'mmol/L', interpretationCode: 'N', effective: hoursAgo(80), range: '3.5–5.1' },
  ];
}
const pages = (data: Array<ResultItem> | undefined, over: Partial<ResultsPages> = {}): ResultsPages => ({
  data,
  total: data?.length,
  error: undefined,
  isLoading: !data,
  loadingMore: false,
  hasMore: false,
  loadMore: jest.fn(),
  retry: jest.fn(),
  ...over,
});

describe('lab review (TASK-0020): grouped by test, trend, server ranges and flags', () => {
  it('mapResult: normal range, critical range (FHIR "treatment" = KB critical limits) and the numeric value, all from the server', () => {
    const r = mapResult({
      id: 'x',
      code: { text: 'K' },
      valueQuantity: { value: 6.9, unit: 'mmol/L' },
      interpretation: [{ coding: [{ code: 'HH' }] }],
      referenceRange: [
        { low: { value: 3.5 }, high: { value: 5.1 }, type: { coding: [{ code: 'normal' }] } },
        { low: { value: 2.5 }, high: { value: 6.5 }, type: { coding: [{ code: 'treatment' }] } },
        { low: { value: 0 }, high: { value: 20 }, type: { coding: [{ code: 'absolute' }] } },
      ],
    });
    expect(r).toMatchObject({ value: '6.9', numeric: 6.9, interpretationCode: 'HH', range: '3.5–5.1', critical: '< 2.5 or > 6.5' });
    expect(mapResult({ id: 'y', code: { text: 'Blood group' }, valueString: 'O+' } as never)).not.toHaveProperty('numeric');
  });

  it('groups by test: latest value, trend oldest -> newest (last N), critical first, earlier flags counted', () => {
    const g = groupLabResults(series(), ['HH', 'LL'], 2);
    expect(g.map((x) => x.name)).toEqual(['Serum potassium', 'Serum glucose', 'Serum sodium']);
    expect(g[0]).toMatchObject({ level: 'critical-high', trend: [5.6, 6.9], earlierFlagged: 1 });
    expect(g[0].latest.id).toBe('k3');
    expect(g[0].history.map((h) => h.id)).toEqual(['k3', 'k2', 'k1']);
  });

  it('screen: one row per test with value, flag word, ranges, count and trend; tap shows history', async () => {
    renderInApp(<ResultsView {...common} dashboard="results" criticalCodes={['HH', 'LL']} results={pages(series())} />);
    const row = screen.getByRole('button', { name: /^Serum potassium, 6.9 millimoles per litre, Critical high/ });
    // TASK-0030: the critical test is listed once, in the Critical section at the top
    expect(within(screen.getByRole('list', { name: 'Critical' })).getByRole('button', { name: /^Serum potassium/ })).toBe(row);
    expect(row).toHaveAccessibleName(expect.stringContaining('last 3: 4.4, 5.6, 6.9'));
    expect(within(row).getByText('3 results')).toBeInTheDocument();
    expect(within(row).getByText(/Normal 3.5–5.1 · Critical < 2.5 or > 6.5/)).toBeInTheDocument();
    expect(within(row).getByTestId('sparkline')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /^Serum/ })).toHaveLength(3);
    await userEvent.click(row);
    const hist = screen.getByRole('list', { name: 'History of Serum potassium' });
    expect(within(hist).getAllByRole('listitem')).toHaveLength(3);
    expect(within(hist).getByText('High')).toBeInTheDocument();
  });

  it('"Flagged only" hides normal tests; starts on it from the assistant (?flagged=1); partial-page warning', async () => {
    const { unmount } = renderInApp(<ResultsView {...common} dashboard="results" criticalCodes={['HH']} results={pages(series())} />);
    await userEvent.click(screen.getByRole('button', { name: /Flagged only/ }));
    expect(screen.queryByRole('button', { name: /^Serum sodium/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Serum glucose/ })).toBeInTheDocument();
    unmount();
    renderInApp(<ResultsView {...common} dashboard="results" criticalCodes={['HH']} initialFilter="flagged" results={pages(series(), { hasMore: true, total: 400 })} />);
    expect(screen.getByRole('button', { name: /Flagged only/ })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('Checked the 5 newest results. Older results are not checked yet.')).toBeInTheDocument();
    expect(screen.getByText('Showing 5 of 400')).toBeInTheDocument();
  });

  it('no flagged tests: says so (not an empty screen)', async () => {
    renderInApp(<ResultsView {...common} dashboard="results" criticalCodes={['HH']} initialFilter="flagged" results={pages([series()[1]])} />);
    expect(screen.getByText('No flagged tests in the latest results.')).toBeInTheDocument();
  });

  it('pages follow link[next] ("Show older results"); total from Bundle.total; page size from config', async () => {
    const page = (n: number) => ({
      total: 3,
      entry: [{ resource: { id: `o${n}`, code: { text: `T${n}` }, valueQuantity: { value: n } } }],
      link: n < 2 ? [{ relation: 'next', url: `http://h/openmrs/ws/fhir2/R4?_getpages=r&_getpagesoffset=${n}` }] : [],
    });
    fetchMock.mockImplementation((url: string) => Promise.resolve({ data: page(url.includes('_getpages') ? 2 : 1) }));
    const { result } = renderHook(() => usePatientLabResults('p1', 100));
    await waitFor(() => expect(result.current.data).toHaveLength(1));
    expect(fetchMock.mock.calls[0][0]).toBe('/ws/fhir2/R4/Observation?patient=p1&category=laboratory&_sort=-date&_count=100&_summary=data');
    expect(result.current).toMatchObject({ total: 3, hasMore: true });
    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.data).toHaveLength(2));
    expect(result.current.hasMore).toBe(false);
  });

  it('loading / empty / error / 403 / later-page states', async () => {
    const retry = jest.fn();
    const r1 = renderInApp(<ResultsView {...common} dashboard="results" criticalCodes={['HH']} results={pages(undefined)} />);
    expect(screen.getByLabelText('Loading lab results')).toBeInTheDocument();
    r1.unmount();
    const r2 = renderInApp(<ResultsView {...common} dashboard="results" criticalCodes={['HH']} results={pages([])} />);
    expect(screen.getByText('No lab results recorded for this patient.')).toBeInTheDocument();
    r2.unmount();
    const r3 = renderInApp(<ResultsView {...common} dashboard="results" criticalCodes={['HH']} results={pages(undefined, { error: new Error('x'), retry })} />);
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(retry).toHaveBeenCalled();
    r3.unmount();
    const r4 = renderInApp(<ResultsView {...common} dashboard="results" criticalCodes={['HH']} results={pages(undefined, { error: Object.assign(new Error('x'), { response: { status: 403 } }) })} />);
    expect(screen.getByText(/You don't have access to lab results/)).toBeInTheDocument();
    r4.unmount();
    renderInApp(<ResultsView {...common} dashboard="results" criticalCodes={['HH']} results={pages(fixtureResults(), { error: new Error('page 2'), hasMore: true })} />);
    expect(screen.getByText("More results didn't load.")).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show older results' })).toBeInTheDocument();
  });
});
