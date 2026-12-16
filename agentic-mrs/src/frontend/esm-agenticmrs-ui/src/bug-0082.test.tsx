/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// BUG-0082 (BUG-0077 follow-up): Vitals history reused the cached first page forever (SWR infinite,
// revalidateFirstPage: false), so a reading a nurse saved on another phone did not show until a reload. Page 1 is now
// asked again on open / focus / "Check again"; older pages stay cached unless page 1 changed; each URL once.
// Synthetic data only.
import React from 'react';
import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SWRConfig } from 'swr';
import { MemoryRouter } from 'react-router-dom';
import { openmrsFetch, useConfig } from '@openmrs/esm-framework';
import { VitalsHistoryView } from './chart/vitals-history.component';
import { useVitalsHistory, vitalsHistoryUrl } from './resources/vitals-history.resource';
import { RESULTS_FOCUS_THROTTLE_MS } from './resources/chart-lists.resource';
import { resetEarlyForTests } from './resources/early-fetch';
import type { VitalsConceptConfig } from './config-schema';
import { testConfig } from './test-utils/fixtures';

const fetchMock = openmrsFetch as jest.Mock;
const C = { systolicBloodPressure: 'c-sys', diastolicBloodPressure: 'c-dia', pulse: 'c-pulse' } as unknown as VitalsConceptConfig;

const o = (id: string, code: string, v: number, at: string, enc?: string) => ({
  resourceType: 'Observation',
  id,
  code: { coding: [{ code }] },
  valueQuantity: { value: v, unit: 'beats/min' },
  effectiveDateTime: at,
  ...(enc ? { encounter: { reference: `Encounter/${enc}` } } : {}),
});
const page = (entries: Array<object>, next?: string, total = entries.length) => ({
  data: {
    resourceType: 'Bundle',
    total,
    entry: entries.map((resource) => ({ resource })),
    link: next ? [{ relation: 'next', url: `http://host/openmrs${next}` }] : [],
  },
});
// vitals reads only (the patient header reads allergies on its own)
const urls = () => fetchMock.mock.calls.map(([u]) => String(u)).filter((u) => u.includes('/Observation?') || u.includes('_getpages'));

beforeEach(() => {
  fetchMock.mockReset();
  resetEarlyForTests();
  (useConfig as jest.Mock).mockReturnValue(testConfig());
});

describe('BUG-0082: Vitals history never shows a stale first page', () => {
  const P = 'p-0082';
  const patient = { name: [{ given: ['Ezra'], family: 'Fixture' }], gender: 'male', birthDate: '1990-01-01', identifier: [{ value: 'TEST-0082' }] };
  function LiveHistory() {
    const history = useVitalsHistory(P, C, 5);
    return (
      <VitalsHistoryView
        patientUuid={P}
        patient={patient}
        history={history}
        ranges={{ data: {}, error: undefined, isLoading: false, savedAt: undefined, retry: jest.fn() }}
        concepts={C}
        criticalCodes={['HH', 'LL']}
        unitLabels={{ 'beats/min': 'bpm' }}
        now={new Date('2026-12-15T12:00:00Z')}
      />
    );
  }
  // one SWR cache for the whole session, as in the app (O3's provider; focus revalidation off app-wide)
  const app = (cache: Map<unknown, unknown>) => (
    <SWRConfig value={{ provider: () => cache as never, dedupingInterval: 0, revalidateOnFocus: false }}>
      <MemoryRouter initialEntries={[`/patient/${P}/vitals/history?vital=pulse`]}>
        <LiveHistory />
      </MemoryRouter>
    </SWRConfig>
  );

  it('reopening asks for page 1 again: no "No vitals recorded" from the stale empty cache, then the new reading', async () => {
    const cache = new Map();
    // 1. earlier in the session: no readings (cached)
    fetchMock.mockResolvedValue(page([]));
    const first = render(app(cache));
    expect(await screen.findByText('No vitals recorded for this patient yet.')).toBeInTheDocument();
    first.unmount();

    // 2. the nurse records HR 128 on another phone; the doctor opens Vitals history again (no reload)
    let answer!: (v: unknown) => void;
    fetchMock.mockReset();
    fetchMock.mockImplementation((url: string) => (String(url).includes('/Observation?') ? new Promise((r) => (answer = r)) : Promise.resolve(page([]))));
    render(app(cache));
    // before the fix the cached empty page was reused: no request at all
    await waitFor(() => expect(urls()).toHaveLength(1));
    expect(urls()).toEqual([vitalsHistoryUrl(P, C)]);
    expect(screen.queryByText('No vitals recorded for this patient yet.')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Loading vitals history')).toBeInTheDocument();
    await act(async () => answer(page([o('p-new', 'c-pulse', 128, '2026-12-15T11:00:00Z')])));
    expect(await screen.findByRole('list', { name: 'Heart rate' })).toHaveTextContent('128 bpm');
    expect(screen.queryByText('No vitals recorded for this patient yet.')).not.toBeInTheDocument();
    expect(urls()).toEqual([vitalsHistoryUrl(P, C)]);
  });

  it('rows already on screen stay while page 1 is asked again ("Checking for new readings…"); empty list offers Check again', async () => {
    const cache = new Map();
    fetchMock.mockResolvedValue(page([o('p1', 'c-pulse', 80, '2026-12-01T10:00:00Z')]));
    const first = render(app(cache));
    expect(await screen.findByRole('list', { name: 'Heart rate' })).toHaveTextContent('80 bpm');
    first.unmount();

    let answer!: (v: unknown) => void;
    fetchMock.mockReset();
    fetchMock.mockImplementation((url: string) => (String(url).includes('/Observation?') ? new Promise((r) => (answer = r)) : Promise.resolve(page([]))));
    render(app(cache));
    expect(screen.getByRole('list', { name: 'Heart rate' })).toHaveTextContent('80 bpm');
    expect(screen.getByTestId('vitals-checking')).toHaveTextContent('Checking for new readings…');
    // the server now says: nothing (e.g. entered in error); the empty line comes from the server, with Check again
    await act(async () => answer(page([])));
    expect(await screen.findByText('No vitals recorded for this patient yet.')).toBeInTheDocument();
    expect(screen.queryByTestId('vitals-checking')).not.toBeInTheDocument();
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(page([o('p2', 'c-pulse', 90, '2026-12-15T10:00:00Z')]));
    await userEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect(await screen.findByRole('list', { name: 'Heart rate' })).toHaveTextContent('90 bpm');
    expect(urls()).toEqual([vitalsHistoryUrl(P, C)]);
  });
});

describe('BUG-0082: page 1 refresh keeps TASK-0049 paging (each URL once, older pages cached when nothing changed)', () => {
  const NEXT_A = '/ws/fhir2/R4?_getpages=a&_getpagesoffset=100&_count=100';
  const NEXT_B = '/ws/fhir2/R4?_getpages=b&_getpagesoffset=100&_count=100';
  const head = [o('p1', 'c-pulse', 80, '2026-12-01T10:00:00Z'), o('s1', 'c-sys', 150, '2025-01-01T10:00:00Z', 'e2')];
  const tail = [o('d1', 'c-dia', 95, '2025-01-01T10:00:00Z', 'e2'), o('p0', 'c-pulse', 70, '2025-01-01T10:00:00Z')];
  function shared(cache: Map<unknown, unknown>) {
    return function Wrapper({ children }: { children: React.ReactNode }) {
      return <SWRConfig value={{ provider: () => cache as never, dedupingInterval: 0, revalidateOnFocus: false }}>{children}</SWRConfig>;
    };
  }
  async function loadTwoPages(cache: Map<unknown, unknown>, P: string) {
    fetchMock.mockImplementation((url: string) =>
      Promise.resolve(String(url).includes('_getpages=a') ? page(tail, undefined, 4) : page(head, NEXT_A, 4)),
    );
    const r = renderHook(() => useVitalsHistory(P, C, 5), { wrapper: shared(cache) });
    await waitFor(() => expect(r.result.current.page?.complete).toBe(true));
    expect(r.result.current.data?.bp?.map((x) => x.value)).toEqual(['150/95']);
    r.unmount();
    fetchMock.mockReset();
  }

  it('same page 1 on reopen: one request (page 1), the older page is not read again', async () => {
    const cache = new Map();
    const P = 'p-0082-a';
    await loadTwoPages(cache, P);
    fetchMock.mockImplementation((url: string) =>
      Promise.resolve(String(url).includes('_getpages') ? page(tail, undefined, 4) : page(head, NEXT_B, 4)),
    );
    const { result } = renderHook(() => useVitalsHistory(P, C, 5), { wrapper: shared(cache) });
    expect(result.current.refreshing).toBe(true);
    await waitFor(() => expect(result.current.refreshing).toBe(false));
    expect(urls()).toEqual([vitalsHistoryUrl(P, C)]);
    expect(result.current.data?.pulse?.map((x) => x.value)).toEqual(['80', '70']);
    expect(result.current.data?.bp?.map((x) => x.value)).toEqual(['150/95']); // split BP still joined
  });

  it('new page 1: older pages are read again from the new paging link, one by one, each URL once', async () => {
    const cache = new Map();
    const P = 'p-0082-b';
    await loadTwoPages(cache, P);
    const newHead = [o('p9', 'c-pulse', 128, '2026-12-15T11:00:00Z'), ...head];
    fetchMock.mockImplementation((url: string) =>
      Promise.resolve(String(url).includes('_getpages=b') ? page(tail, undefined, 5) : page(newHead, NEXT_B, 5)),
    );
    const { result } = renderHook(() => useVitalsHistory(P, C, 5), { wrapper: shared(cache) });
    await waitFor(() => expect(result.current.page?.complete).toBe(true));
    await waitFor(() => expect(result.current.refreshing).toBe(false));
    expect(urls()).toEqual([vitalsHistoryUrl(P, C), NEXT_B]);
    expect(result.current.data?.pulse?.map((x) => x.value)).toEqual(['128', '80', '70']);
    expect(result.current.data?.bp?.map((x) => x.value)).toEqual(['150/95']);
  });

  it('back in the app (focus) page 1 is asked again, at most every RESULTS_FOCUS_THROTTLE_MS', async () => {
    const cache = new Map();
    const P = 'p-0082-c';
    let now = 1_000_000;
    const spy = jest.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      fetchMock.mockResolvedValue(page([o('p1', 'c-pulse', 80, '2026-12-01T10:00:00Z')]));
      const { result } = renderHook(() => useVitalsHistory(P, C, 5), { wrapper: shared(cache) });
      await waitFor(() => expect(result.current.data?.pulse?.length).toBe(1));
      expect(fetchMock).toHaveBeenCalledTimes(1);
      // first focus: nothing checked yet through this path, so it asks
      fetchMock.mockResolvedValue(page([o('p2', 'c-pulse', 99, '2026-12-15T10:00:00Z'), o('p1', 'c-pulse', 80, '2026-12-01T10:00:00Z')]));
      await act(async () => {
        window.dispatchEvent(new Event('focus'));
      });
      await waitFor(() => expect(result.current.data?.pulse?.map((x) => x.value)).toEqual(['99', '80']));
      expect(fetchMock).toHaveBeenCalledTimes(2);
      // again within the throttle: no request
      now += RESULTS_FOCUS_THROTTLE_MS - 1;
      await act(async () => {
        window.dispatchEvent(new Event('focus'));
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      // after it: one request
      now += 2;
      await act(async () => {
        window.dispatchEvent(new Event('focus'));
      });
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
      await waitFor(() => expect(result.current.refreshing).toBe(false));
    } finally {
      spy.mockRestore();
    }
  });
});
