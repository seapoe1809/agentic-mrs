/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SWRConfig, mutate as globalMutate } from 'swr';
import i18next from 'i18next';
import { openmrsFetch, useSession } from '@openmrs/esm-framework';
import { useTrackedSWR } from './use-tracked-swr';
import { useRevalidatePatient } from './revalidate';
import { groupLabResults, isFlaggedGroup } from './lab-review.resource';
import type { ResultItem, ResultsPages } from './chart-lists.resource';
import { OrdersView, ResultsView, rangeLine } from '../chart/chart-lists.component';
import { fixtureOrders } from '../design-gallery/wire-gallery';
import { ok } from '../design-gallery/fixtures';
import { formatWait } from '../utils/format';
import { serverMessage } from '../utils/errors';
import { renderInApp } from '../test-utils/render';

// Regression tests for the ui-tester's clinician-day bugs (harness/board/BUG-0001/2/5/6). Synthetic data only.
const fetchMock = openmrsFetch as jest.Mock;
beforeEach(() => {
  fetchMock.mockReset();
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { display: 'admin' } });
});

const P = 'pat-0001';
const common = {
  patientUuid: P,
  patient: { name: [{ given: ['Asha'], family: 'Example' }], gender: 'female', birthDate: '1991-02-14', identifier: [{ value: 'TEST-000123' }] },
  allergies: ok([]),
  chartBasePath: '${openmrsSpaBase}patient/${patientUuid}/chart',
};

describe('BUG-0001: lists refresh after a write (provider-bound mutate)', () => {
  function Probe() {
    const r = useTrackedSWR<{ v: number }, number>(`/ws/rest/v1/person/${P}?v=x`, (raw) => raw.v);
    const revalidate = useRevalidatePatient();
    return (
      <>
        <output data-testid="v">{r.data ?? '-'}</output>
        <button onClick={() => revalidate(P)}>scoped</button>
        <button onClick={() => globalMutate(`/ws/rest/v1/person/${P}?v=x`)}>global</button>
      </>
    );
  }

  it('useRevalidatePatient reaches a hook inside an SWR provider (as O3 renders us); the global mutate does not', async () => {
    let n = 0;
    fetchMock.mockImplementation(() => Promise.resolve({ data: { v: ++n } }));
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <Probe />
      </SWRConfig>,
    );
    await waitFor(() => expect(screen.getByTestId('v')).toHaveTextContent('1'));
    await userEvent.click(screen.getByRole('button', { name: 'global' }));
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(screen.getByTestId('v')).toHaveTextContent('1'); // the bug: stale
    await userEvent.click(screen.getByRole('button', { name: 'scoped' }));
    await waitFor(() => expect(screen.getByTestId('v')).toHaveTextContent('2'));
  });

  it('Stop: a stopped order shows "Stopped" with no Stop button (no second DISCONTINUE); a refused stop shows the server text', async () => {
    const onStop = jest
      .fn()
      .mockRejectedValueOnce({ response: { status: 500 }, responseBody: { error: { message: 'Cannot discontinue an order that is already stopped' } } })
      .mockResolvedValueOnce(undefined);
    renderInApp(<OrdersView {...common} dashboard="orders" orders={ok(fixtureOrders)} onStop={onStop} />);
    const first = fixtureOrders[0];
    await userEvent.click(screen.getByRole('button', { name: `Stop ${first.name}` }));
    const dialog = await screen.findByRole('dialog', { name: 'Stop this order?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Stop order' }));
    expect(await within(dialog).findByText('Order not stopped. The server said:')).toBeInTheDocument();
    expect(within(dialog).getByText('Cannot discontinue an order that is already stopped')).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Stop order' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Stop this order?' })).not.toBeInTheDocument());
    expect(onStop).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('button', { name: `Stop ${first.name}` })).not.toBeInTheDocument();
    expect(screen.getByText('Stopped')).toBeInTheDocument();
  });

  it('serverMessage reads REST and FHIR error bodies', () => {
    expect(serverMessage({ responseBody: { error: { message: ' Refused ' } } })).toBe('Refused');
    expect(serverMessage({ responseBody: { issue: [{ diagnostics: 'No encounter' }] } })).toBe('No encounter');
    expect(serverMessage(new Error('x'))).toBeUndefined();
  });
});

describe('BUG-0002: range comparison symbols are not HTML-escaped', () => {
  it('with real i18next (default escapeValue: true) the line keeps "<" and ">"', async () => {
    const i18n = i18next.createInstance();
    await i18n.init({ lng: 'en', resources: { en: { translation: {} } } });
    const t = (key: string, fallback: string, opts: Record<string, unknown>) => i18n.t(key, { defaultValue: fallback, ...opts });
    // control: the default really escapes, which was the bug
    expect(i18n.t('x', { defaultValue: 'Critical {{range}}', range: '< 2.5' })).toBe('Critical &lt; 2.5');
    expect(rangeLine(t, { range: '3.5–5.1', critical: '< 2.5 or > 6.5' })).toBe('Normal 3.5–5.1 · Critical < 2.5 or > 6.5');
  });
});

describe('BUG-0005: "Flagged only" includes a test whose earlier result was critical', () => {
  const ago = (h: number) => new Date(Date.now() - h * 3600e3).toISOString();
  const rows: Array<ResultItem> = [
    { id: 'k2', conceptUuid: 'K', name: 'Serum potassium', value: '4.7', numeric: 4.7, unit: 'mmol/L', interpretationCode: 'N', effective: ago(1) },
    { id: 'h1', conceptUuid: 'HB', name: 'Haemoglobin', value: '9.1', numeric: 9.1, unit: 'g/dL', interpretationCode: 'L', effective: ago(2) },
    { id: 'n1', conceptUuid: 'NA', name: 'Serum sodium', value: '140', numeric: 140, unit: 'mmol/L', interpretationCode: 'N', effective: ago(2) },
    { id: 'k1', conceptUuid: 'K', name: 'Serum potassium', value: '7.3', numeric: 7.3, unit: 'mmol/L', interpretationCode: 'HH', effective: ago(3) },
  ];

  it('grouping: earlierCritical set, flagged, sorted before abnormal', () => {
    const g = groupLabResults(rows, ['HH', 'LL'], 6);
    expect(g.map((x) => x.name)).toEqual(['Serum potassium', 'Haemoglobin', 'Serum sodium']);
    expect(g[0]).toMatchObject({ level: 'normal', earlierCritical: true });
    expect(g.filter(isFlaggedGroup).map((x) => x.name)).toEqual(['Serum potassium', 'Haemoglobin']);
  });

  it('screen: Flagged only (2) lists potassium with "Earlier result critical"', async () => {
    const pages: ResultsPages = { data: rows, total: 4, error: undefined, isLoading: false, loadingMore: false, hasMore: false, loadMore: jest.fn(), retry: jest.fn() };
    renderInApp(<ResultsView {...common} dashboard="results" criticalCodes={['HH', 'LL']} results={pages} />);
    await userEvent.click(screen.getByRole('button', { name: /Flagged only/ }));
    const row = screen.getByRole('button', { name: /^Serum potassium/ });
    // TASK-0027: the critical value and its time stay in view next to the later normal result. TASK-0039 #5: in the
    // Critical group the critical value is the headline and the later normal result is the "repeat" line.
    expect(within(row).getByText('7.3 mmol/L')).toBeInTheDocument();
    expect(within(row).getByText(/repeat 4\.7 mmol\/L \(Normal\)/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Serum sodium/ })).not.toBeInTheDocument();
  });

  it('TASK-0027 item 2: tap the flag on Results opens that test\'s trend', async () => {
    const pages: ResultsPages = { data: rows, total: 4, error: undefined, isLoading: false, loadingMore: false, hasMore: false, loadMore: jest.fn(), retry: jest.fn() };
    renderInApp(<ResultsView {...common} dashboard="results" criticalCodes={['HH', 'LL']} results={pages} />);
    const flag = screen.getByRole('button', { name: 'Low. Show Haemoglobin trend' });
    expect(flag).toHaveTextContent('↓ Low');
    await userEvent.click(flag);
    expect(screen.getByRole('dialog', { name: 'Trend: Haemoglobin' })).toBeInTheDocument();
  });

  it('TASK-0027 one rule: an earlier critical counts only inside the rolling window (lab.criticalWindowHours, 72 h)', () => {
    const old = rows.map((r) => (r.id === 'k1' ? { ...r, effective: ago(80) } : r));
    const g72 = groupLabResults(old, ['HH', 'LL'], 6, { windowHours: 72 });
    expect(g72.find((x) => x.name === 'Serum potassium')).toMatchObject({ earlierCritical: false });
    const g96 = groupLabResults(old, ['HH', 'LL'], 6, { windowHours: 96 });
    expect(g96.find((x) => x.name === 'Serum potassium')).toMatchObject({ earlierCritical: true });
    expect(g96.find((x) => x.name === 'Serum potassium')?.earlierCriticalItem?.value).toBe('7.3');
  });
});

describe('BUG-0006: waiting times read as minutes, hours or days', () => {
  const t = ((k: string, d: string, o: Record<string, number>) => d.replace(/\{\{(\w+)\}\}/g, (_, n) => String(o[n]))) as never;
  it.each([
    [0, '0 min'],
    [45, '45 min'],
    [60, '1 h'],
    [125, '2 h 5 min'],
    [1600, '1 d 2 h'],
    [2880, '2 d'],
  ])('%i minutes -> %s', (m, s) => {
    expect(formatWait(m, t)).toBe(s);
  });
});
