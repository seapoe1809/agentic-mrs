/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * TASK-0056: fetch Priority Hints. The summary's safety reads ask for `priority: 'high'`, its other reads (while it
 * loads) for `priority: 'low'`; outside the summary no init is added. Load order / hints only: no clinical rule.
 */
import React from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { SWRConfig } from 'swr';
import { openmrsFetch, useConfig, usePatient } from '@openmrs/esm-framework';
import { renderInApp } from './test-utils/render';
import { fakePatient, testConfig } from './test-utils/fixtures';
import PatientSummary from './patient-summary/patient-summary.component';
import {
  activeMedicationsUrl,
  activeVisitUrl,
  allergiesUrl,
  criticalResultsUrl,
  latestVitalsUrl,
  patientFlagsUrl,
} from './resources/patient-summary.resource';
import { allergyStatusUrl } from './resources/allergies.resource';
import { conditionListUrl } from './resources/conditions.resource';
import { patientQueueEntriesUrl } from './resources/queue.resource';
import { criticalAcksUrl } from './resources/results.resource';
import {
  DEFERRED_FETCH_INIT,
  SAFETY_FETCH_INIT,
  deferOtherReads,
  deferWindow,
  endDeferOtherReads,
  fetchClaimingEarly,
  holdEarly,
  readFetchInit,
  resetEarlyForTests,
  startEarly,
} from './resources/early-fetch';
import { DEFER_TAIL_MS, LATER_AFTER_MS, useSummaryLoadSteps } from './patient-summary/summary-load-phase';

const fetchMock = openmrsFetch as jest.Mock;
const mockUseConfig = useConfig as jest.Mock;
const mockUsePatient = usePatient as jest.Mock;

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({ data: {} });
  resetEarlyForTests();
});
afterEach(() => jest.useRealTimers());

describe('init options (resources/early-fetch.ts)', () => {
  it('the hints are the Fetch standard values', () => {
    expect(SAFETY_FETCH_INIT).toEqual({ priority: 'high' });
    expect(DEFERRED_FETCH_INIT).toEqual({ priority: 'low' });
  });

  it('startEarly sends with priority high, a fresh init object per call (openmrsFetch adds headers to it)', () => {
    startEarly(['/ws/rest/v1/a', '/ws/rest/v1/b']);
    expect(fetchMock).toHaveBeenNthCalledWith(1, '/ws/rest/v1/a', { priority: 'high' });
    expect(fetchMock).toHaveBeenNthCalledWith(2, '/ws/rest/v1/b', { priority: 'high' });
    expect(fetchMock.mock.calls[0][1]).not.toBe(fetchMock.mock.calls[1][1]);
    expect(fetchMock.mock.calls[0][1]).not.toBe(SAFETY_FETCH_INIT);
  });

  it("the loading shell's held start is high too", () => {
    const { release } = holdEarly(['/ws/rest/v1/held']);
    expect(fetchMock).toHaveBeenCalledWith('/ws/rest/v1/held', { priority: 'high' });
    release();
  });

  it('outside the summary window a read is sent exactly as before (no init)', async () => {
    await fetchClaimingEarly('/ws/rest/v1/plain');
    expect(fetchMock).toHaveBeenCalledWith('/ws/rest/v1/plain');
    expect(fetchMock.mock.calls[0]).toHaveLength(1);
    expect(readFetchInit('/ws/rest/v1/plain')).toBeUndefined();
  });

  it('inside the window: other reads low, a re-send of a safety read high, none after the window ends', async () => {
    let now = 1000;
    startEarly(['/ws/fhir2/R4/AllergyIntolerance?patient=p']);
    deferOtherReads('p', 5000);
    expect(readFetchInit('/ws/rest/v1/attachment?patient=p', () => now)).toEqual({ priority: 'low' });
    expect(readFetchInit('/ws/fhir2/R4/AllergyIntolerance?patient=p', () => now)).toEqual({ priority: 'high' });
    now = 5001;
    expect(readFetchInit('/ws/rest/v1/attachment?patient=p', () => now)).toBeUndefined();

    deferOtherReads('p', Infinity);
    fetchMock.mockClear();
    await fetchClaimingEarly('/ws/rest/v1/attachment?patient=p');
    expect(fetchMock).toHaveBeenCalledWith('/ws/rest/v1/attachment?patient=p', { priority: 'low' });
  });

  it('a claimed early response is not sent again (hint or not)', async () => {
    deferOtherReads('p', Infinity);
    startEarly(['/ws/rest/v1/x']);
    fetchMock.mockClear();
    await fetchClaimingEarly('/ws/rest/v1/x');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('only the owner ends its window (a patient switch keeps the new one)', () => {
    deferOtherReads('a', Infinity);
    deferOtherReads('b', Infinity);
    endDeferOtherReads('a');
    expect(deferWindow()).toEqual({ owner: 'b', until: Infinity });
    endDeferOtherReads('b');
    expect(deferWindow()).toBeNull();
  });
});

describe('the window follows the summary load steps', () => {
  it('open with no end until step 3, then DEFER_TAIL_MS; closed on unmount', () => {
    jest.useFakeTimers();
    const { rerender, unmount } = renderHook(({ ok }) => useSummaryLoadSteps('a', ok, false), { initialProps: { ok: false } });
    expect(deferWindow()).toEqual({ owner: 'a', until: Infinity });
    rerender({ ok: true });
    expect(deferWindow()?.until).toBe(Infinity);
    const before = Date.now();
    act(() => jest.advanceTimersByTime(LATER_AFTER_MS));
    const w = deferWindow();
    expect(w?.owner).toBe('a');
    expect(w!.until).toBeGreaterThanOrEqual(before + LATER_AFTER_MS + DEFER_TAIL_MS);
    expect(w!.until).toBeLessThan(Infinity);
    // a re-render does not move the end
    rerender({ ok: true });
    expect(deferWindow()?.until).toBe(w!.until);
    act(() => jest.advanceTimersByTime(DEFER_TAIL_MS + 1));
    expect(readFetchInit('/ws/rest/v1/late')).toBeUndefined();
    unmount();
    expect(deferWindow()).toBeNull();
  });

  it('a deep link (everything at once) still sends the others low for DEFER_TAIL_MS', () => {
    renderHook(() => useSummaryLoadSteps('a', false, true));
    const w = deferWindow();
    expect(w?.owner).toBe('a');
    expect(w!.until).toBeLessThanOrEqual(Date.now() + DEFER_TAIL_MS);
    expect(readFetchInit('/ws/rest/v1/attachment?patient=a')).toEqual({ priority: 'low' });
  });
});

describe('summary open: safety high, the rest low', () => {
  it('the 8 safety reads and the queue read go high; the step 2 / 3 reads go low', async () => {
    fetchMock.mockImplementation((url: string) => {
      const u = String(url);
      if (u.includes('/appointments/search')) {
        return Promise.resolve({ data: [] });
      }
      if (u.includes('/ws/fhir2/')) {
        return Promise.resolve({ data: { resourceType: 'Bundle', total: 0, entry: [] } });
      }
      return Promise.resolve({ data: { results: [] } });
    });
    const uuid = 'p-prio-1';
    const cfg = testConfig();
    mockUseConfig.mockReturnValue(cfg);
    mockUsePatient.mockReturnValue({ patient: { ...fakePatient, id: uuid }, isLoading: false, error: null, patientUuid: uuid });
    renderInApp(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 2000 }}>
        <PatientSummary patientUuid={uuid} />
      </SWRConfig>,
      `/patient/${uuid}/summary`,
    );
    const high = [
      allergiesUrl(uuid),
      allergyStatusUrl(uuid),
      criticalResultsUrl(uuid, cfg.criticalResultsLookbackCount),
      activeMedicationsUrl(uuid),
      patientFlagsUrl(uuid),
      latestVitalsUrl(uuid, cfg.vitals)!,
      conditionListUrl(uuid),
      activeVisitUrl(uuid),
      patientQueueEntriesUrl(uuid),
      // BUG-0105: the Patient read (in-app open); VERIFY12 CritK: the critical-result acks
      `/ws/fhir2/R4/Patient/${uuid}`,
      criticalAcksUrl(uuid, cfg.criticalAck?.path)!,
    ];
    const prio = (u: string) => fetchMock.mock.calls.find(([c]) => String(c) === u)?.[1]?.priority;
    await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(high.length));
    for (const u of high) {
      expect([u, prio(u)]).toEqual([u, 'high']);
    }
    // step 2 / 3 reads (photo, inpatient line, immunizations, records, ...) that go through the shared fetcher
    await waitFor(() => expect(fetchMock.mock.calls.some(([c, o]) => !high.includes(String(c)) && o?.priority === 'low')).toBe(true), {
      timeout: 4000,
    });
    // nothing the summary sends asks for high except the safety + queue reads
    const otherHigh = fetchMock.mock.calls.filter(([c, o]) => o?.priority === 'high' && !high.includes(String(c)));
    expect(otherHigh).toEqual([]);
  });
});

describe('lazy shell parts (shell/lazy-part.tsx)', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { lazyPart, prefetchPartWhenIdle } = require('./shell/lazy-part') as typeof import('./shell/lazy-part');
  const { render, screen: s } = require('@testing-library/react') as typeof import('@testing-library/react');

  function deferred<T>() {
    let resolve!: (v: T) => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  }
  const Real = ({ word }: { word: string }) => <p>real {word}</p>;

  it('shows the loading frame, then the part; afterwards it renders at once', async () => {
    const d = deferred<{ default: typeof Real }>();
    const load = jest.fn(() => d.promise);
    const part = lazyPart(load);
    const view = render(<part.Part props={{ word: 'x' }} loading={<p>frame</p>} failed={() => <p>failed</p>} />);
    expect(s.getByText('frame')).toBeInTheDocument();
    await act(async () => d.resolve({ default: Real }));
    expect(s.getByText('real x')).toBeInTheDocument();
    view.unmount();
    render(<part.Part props={{ word: 'y' }} loading={<p>frame</p>} failed={() => <p>failed</p>} />);
    expect(s.getByText('real y')).toBeInTheDocument();
    expect(s.queryByText('frame')).not.toBeInTheDocument();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('a failed download shows the failed frame (no throw to a boundary); Try again asks again', async () => {
    const load = jest.fn().mockRejectedValueOnce(new Error('ChunkLoadError')).mockResolvedValueOnce({ default: Real });
    const part = lazyPart<{ word: string }>(load);
    render(<part.Part props={{ word: 'z' }} loading={<p>frame</p>} failed={(retry) => <button onClick={retry}>Try again</button>} />);
    const again = await s.findByRole('button', { name: 'Try again' });
    await act(async () => again.click());
    expect(await s.findByText('real z')).toBeInTheDocument();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('idle prefetch: after the delay, not with Data Saver, cancellable', () => {
    jest.useFakeTimers();
    const load = jest.fn(() => Promise.resolve({ default: Real }));
    const part = lazyPart(load);
    const cancel = prefetchPartWhenIdle(part, 1000);
    jest.advanceTimersByTime(999);
    expect(load).not.toHaveBeenCalled();
    jest.advanceTimersByTime(2);
    expect(load).toHaveBeenCalledTimes(1);
    cancel();

    const other = jest.fn(() => Promise.resolve({ default: Real }));
    const c2 = prefetchPartWhenIdle(lazyPart(other), 1000);
    c2();
    jest.advanceTimersByTime(5000);
    expect(other).not.toHaveBeenCalled();

    const conn = Object.getOwnPropertyDescriptor(navigator, 'connection');
    Object.defineProperty(navigator, 'connection', { value: { saveData: true }, configurable: true });
    const saver = jest.fn(() => Promise.resolve({ default: Real }));
    prefetchPartWhenIdle(lazyPart(saver), 10);
    jest.advanceTimersByTime(100);
    expect(saver).not.toHaveBeenCalled();
    if (conn) {
      Object.defineProperty(navigator, 'connection', conn);
    } else {
      delete (navigator as unknown as { connection?: unknown }).connection;
    }
  });
});
