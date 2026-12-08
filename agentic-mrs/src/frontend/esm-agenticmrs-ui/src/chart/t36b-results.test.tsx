/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// TASK-0036 Lane B: Results "New" chip, "1 test", no duplicate "Showing n of n"; trend includes the tapped value.
// Synthetic data only.
import React from 'react';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { openmrsFetch, useSession } from '@openmrs/esm-framework';
import { ResultsView, newResultsSince } from './chart-lists.component';
import type { ResultItem, ResultsPages } from '../resources/chart-lists.resource';
import { LabTrendView, windowMonthsToInclude } from '../components/lab-trend.component';
import { mapLabTrend } from '../resources/lab-trend.resource';
import { ok } from '../design-gallery/fixtures';
import { renderInApp } from '../test-utils/render';

const fetchMock = openmrsFetch as jest.Mock;
beforeEach(() => {
  fetchMock.mockReset();
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { display: 'admin' } });
});

const common = { patientUuid: 'p1', allergies: ok([]), chartBasePath: '', dashboard: 'results' };
const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
const rows = (): Array<ResultItem> => [
  { id: 'n1', conceptUuid: 'NA', name: 'Serum sodium', value: '140', numeric: 140, unit: 'mmol/L', interpretationCode: 'N', effective: hoursAgo(2), range: '135–145' },
  { id: 'g1', conceptUuid: 'G', name: 'Serum glucose', value: '182', numeric: 182, unit: 'mg/dl', interpretationCode: 'H', effective: hoursAgo(5), range: '70–140' },
  { id: 'c1', conceptUuid: 'CR', name: 'Creatinine', value: '80', numeric: 80, unit: 'umol/L', interpretationCode: 'N', effective: hoursAgo(24 * 40), range: '60–110' },
];
const pages = (data: Array<ResultItem>, over: Partial<ResultsPages> = {}): ResultsPages => ({
  data,
  total: data.length,
  error: undefined,
  isLoading: false,
  loadingMore: false,
  hasMore: false,
  loadMore: jest.fn(),
  retry: jest.fn(),
  ...over,
});

describe('TASK-0036 #6: "New" results', () => {
  it('window = previous visit start (before the active one); no active visit = latest visit; none = last 24 h', () => {
    const now = new Date('2026-12-07T12:00:00Z');
    const visits = [
      { start: '2026-12-07T08:00:00Z' }, // active (no stop)
      { start: '2026-11-01T08:00:00Z', stop: '2026-11-01T10:00:00Z' },
      { start: '2026-06-01T08:00:00Z', stop: '2026-06-01T10:00:00Z' },
    ];
    expect(newResultsSince(visits, now)).toEqual({ since: '2026-11-01T08:00:00Z', byVisit: true });
    expect(newResultsSince(visits.slice(1), now)).toEqual({ since: '2026-11-01T08:00:00Z', byVisit: true });
    expect(newResultsSince([], now)).toEqual({ since: '2026-12-06T12:00:00.000Z', byVisit: false });
    expect(newResultsSince([visits[0]], now).byVisit).toBe(false);
  });

  it('chip lists only tests with a result in the window, newest first, flat; default stays All; empty says why', async () => {
    const { unmount } = renderInApp(
      <ResultsView {...common} criticalCodes={['HH']} results={pages(rows())} newSince={{ since: hoursAgo(24), byVisit: true }} />,
    );
    expect(screen.getByRole('button', { name: /All tests/ })).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(screen.getByRole('button', { name: /^New/ }));
    const list = screen.getByRole('list', { name: 'New' });
    expect(within(list).getAllByRole('button', { name: /^Serum|^Creatinine/ }).map((b) => b.getAttribute('aria-label')?.split(',')[0])).toEqual(['Serum sodium', 'Serum glucose']);
    expect(screen.queryByRole('button', { name: /^Creatinine/ })).not.toBeInTheDocument();
    expect(screen.getByText(/Results since the previous visit/)).toBeInTheDocument();
    unmount();
    renderInApp(<ResultsView {...common} criticalCodes={['HH']} initialFilter={'new' as never} results={pages(rows().slice(2))} newSince={{ since: hoursAgo(24), byVisit: false }} />);
    expect(screen.getByText('No new results in the last 24 hours.')).toBeInTheDocument();
  });

  it('"1 test" (singular) in a group head; no "Showing n of n" when everything is loaded, kept when partial', () => {
    const { unmount } = renderInApp(<ResultsView {...common} criticalCodes={['HH']} results={pages(rows().slice(0, 1))} />);
    expect(screen.getByText('1 test')).toBeInTheDocument();
    expect(screen.queryByText(/Showing 1 of 1/)).not.toBeInTheDocument();
    unmount();
    renderInApp(<ResultsView {...common} criticalCodes={['HH']} results={pages(rows(), { total: 90, hasMore: true })} />);
    expect(screen.getByText('Showing 3 of 90')).toBeInTheDocument();
  });
});

describe('TASK-0036 #8: the trend always includes the tapped value', () => {
  it('window widens to the tapped result month when it is older than the default window', () => {
    const now = new Date('2026-12-07T12:00:00Z');
    expect(windowMonthsToInclude(12, '2026-06-01T00:00:00Z', now)).toBe(12);
    expect(windowMonthsToInclude(12, undefined, now)).toBe(12);
    // 2 Sep 2025 -> back to 1 Sep 2025 = 15 whole months + 1
    const m = windowMonthsToInclude(12, '2025-09-02T08:00:00Z', now);
    expect(m).toBeGreaterThanOrEqual(16);
    const since = new Date(now);
    since.setMonth(since.getMonth() - m);
    expect(since.getTime()).toBeLessThanOrEqual(Date.parse('2025-09-02T08:00:00Z'));
  });

  it('a widened window says "Showing since <month>"', () => {
    const bundle = { entry: [{ resource: { id: 'h1', code: { text: 'Haemoglobin' }, valueQuantity: { value: 9.1, unit: 'g/dL' }, effectiveDateTime: '2025-09-02T08:00:00Z' } }] };
    renderInApp(
      <LabTrendView name="Haemoglobin" trend={ok(mapLabTrend(bundle as never, []))} all={false} onShowAll={jest.fn()} months={16} widenedFrom="2025-08-07T12:00:00Z" />,
    );
    expect(screen.getByText('Showing since Aug 2025')).toBeInTheDocument();
    expect(screen.getByText('9.1 g/dL')).toBeInTheDocument();
  });
});
