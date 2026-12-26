/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// BUG-0075 (leaving "Vitals saved" stacked the next screen on the vitals form's history entry) and BUG-0076 (the
// loading shell's early safety reads skipped "2g", i.e. the slow line they are for; summary chunk fetched earlier).
// Synthetic data only.
import { allergyStatusUrl } from './resources/allergies.resource';
import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SWRConfig } from 'swr';
import { BrowserRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { openmrsFetch, useConfig, usePatient, useSession } from '@openmrs/esm-framework';
import AfterVitals from './queue/after-vitals.component';
import { exitFormTo } from './hooks/useLeaveGuard';
import { fixtureQueueEntries, fixtureQueues } from './design-gallery/wire-gallery';
import { fakePatient, testConfig } from './test-utils/fixtures';
import { renderInApp } from './test-utils/render';
import PatientSummary from './patient-summary/patient-summary.component';
import { EARLY_TTL_MS, holdEarly, resetEarlyForTests, startEarly, takeEarly } from './resources/early-fetch';
import { safetyReadsToStart, stepOneReadsToStart } from './patient-summary/summary-load-phase';
import { patientQueueEntriesUrl } from './resources/queue.resource';
import { ScreenFallbackShell } from './shell/screen-frame.component';
import {
  ScreenLoading,
  prefetchSummaryChunk,
  registerSummaryPrefetch,
  resetChartPrefetchForTests,
} from './shell/screen-loading.component';
import PatientRow from './screens/patient-row.component';

const fetchMock = openmrsFetch as jest.Mock;
const mockUseConfig = useConfig as jest.Mock;
const mockUsePatient = usePatient as jest.Mock;

beforeEach(() => {
  fetchMock.mockReset();
  resetEarlyForTests();
  resetChartPrefetchForTests();
});

// ---------------------------------------------------------------------------------------------------------------
describe('BUG-0075: leaving "Vitals saved" never leaves the vitals form in the history', () => {
  const P = 'fx-0005';
  const summary = `/patient/${P}/summary`;
  const entry = {
    ...fixtureQueueEntries(new Date('2026-12-10T10:00:00Z'))[4],
    uuid: 'qe-5',
    patient: { uuid: P, name: 'Lena Fixture' },
  };
  const queuesRest = {
    results: fixtureQueues.map((q) => ({
      uuid: q.uuid,
      display: q.name,
      allowedStatuses: q.statuses.map((s) => ({ uuid: s.uuid, display: s.name })),
      allowedPriorities: q.priorities.map((p) => ({ uuid: p.uuid, display: p.name })),
    })),
  };
  const restEntry = {
    uuid: 'qe-5',
    status: { uuid: 'st-in', display: 'In Service' },
    priority: { display: 'Not Urgent' },
    queue: { uuid: 'q-triage', display: 'Triage' },
    patient: { uuid: P, display: 'Lena Fixture' },
  };

  function Probe() {
    const { pathname, state } = useLocation();
    return (
      <output
        data-testid="location"
        data-next={String(Boolean((state as { nextPatient?: boolean } | null)?.nextPatient))}
      >
        {pathname}
      </output>
    );
  }
  function Go({ to, label }: { to: string; label: string }) {
    const navigate = useNavigate();
    return (
      <button type="button" onClick={() => navigate(to)}>
        {label}
      </button>
    );
  }
  const saved = (
    <AfterVitals
      patientUuid={P}
      entry={{ ...entry, queueUuid: 'q-triage', queue: 'Triage' }}
      critical={[]}
      savedAt={new Date('2026-12-10T10:00:00Z')}
    />
  );

  let unmount: () => void = () => undefined;
  beforeEach(() => {
    (useSession as jest.Mock).mockReturnValue({
      authenticated: true,
      user: { uuid: 'u-n', display: 'nurse' },
      sessionLocation: { uuid: 'loc-a', display: 'OPD' },
    });
    mockUseConfig.mockReturnValue({
      ...testConfig(),
      queue: { defaultQueueUuid: '', handOff: { 'q-triage': 'q-consult' }, urgentPriorityNames: ['Urgent'] },
    });
    fetchMock.mockImplementation((url: string) => {
      if (url.includes('/queue-entry?')) {
        return Promise.resolve({ data: { results: [restEntry] } });
      }
      if (url.includes('/queue?')) {
        return Promise.resolve({ data: queuesRest });
      }
      return Promise.resolve({ data: { results: [] } });
    });
  });
  afterEach(() => unmount());

  /** Today -> `from` -> vitals form (now showing "Vitals saved"), in a real browser history (jsdom). */
  async function openSaved(from: string) {
    window.history.replaceState(null, '', '/today');
    ({ unmount } = render(
      <SWRConfig value={{ provider: () => new Map() }}>
        <BrowserRouter>
          <Routes>
            <Route path="today" element={<Go to={from} label="Open" />} />
            <Route path="patient/:p/summary" element={<Go to={`/patient/${P}/vitals`} label="Record vitals" />} />
            <Route
              path="patient/:p/vitals/history"
              element={<Go to={`/patient/${P}/vitals`} label="Record vitals" />}
            />
            <Route path="patient/:p/vitals" element={saved} />
            <Route path="queue" element={<p>Queue</p>} />
          </Routes>
          <Probe />
        </BrowserRouter>
      </SWRConfig>,
    ));
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Record vitals' }));
    await screen.findByText('Vitals saved');
    return window.history.state?.idx as number;
  }

  it('app-bar back (from the summary): steps back over the form entry; the next Back is Today', async () => {
    const formIdx = await openSaved(summary);
    await userEvent.click(screen.getByRole('button', { name: 'Back to summary' }));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(summary));
    expect(window.history.state?.idx).toBe(formIdx - 1);
    // nothing new pushed: wait out exitFormTo's own fallback, still the summary entry
    await new Promise((r) => setTimeout(r, 30));
    expect(window.history.state?.idx).toBe(formIdx - 1);
    act(() => window.history.back());
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/today'));
  });

  it('"Open summary" when the form was opened from vitals history: the summary takes the form entry\'s place', async () => {
    // the patient has moved on (queue read: no entry) -> the right slot is "Open summary"
    fetchMock.mockImplementation((url: string) =>
      Promise.resolve({ data: url.includes('/queue?') ? queuesRest : { results: [] } }),
    );
    const formIdx = await openSaved(`/patient/${P}/vitals/history`);
    await userEvent.click(await screen.findByTestId('after-vitals-summary'));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(summary));
    // back over the form (history), then the summary pushed where the form was: same index, the form entry is gone
    expect(window.history.state?.idx).toBe(formIdx);
    act(() => window.history.back());
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(`/patient/${P}/vitals/history`));
  });

  it('Next patient replaces the form entry (queue focus state kept); the next Back is the summary, not the form', async () => {
    const formIdx = await openSaved(summary);
    await userEvent.click(await screen.findByTestId('next-patient'));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/queue'));
    expect(screen.getByTestId('location')).toHaveAttribute('data-next', 'true');
    expect(window.history.state?.idx).toBe(formIdx);
    act(() => window.history.back());
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(summary));
  });

  it('exitFormTo on a cold start (form is the first entry) replaces it', async () => {
    window.history.replaceState({ idx: 0 }, '', '/form');
    const navigate = jest.fn();
    exitFormTo(navigate, '/patient/x/summary');
    expect(navigate).toHaveBeenCalledWith('/patient/x/summary', { replace: true, state: undefined });
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('BUG-0076: held early reads (loading shell) live while the chunk loads, then are handed over or dropped', () => {
  it('a held read does not age; the summary adopts it (fresh TTL); release drops only what was not adopted', async () => {
    let now = 1000;
    const clock = () => now;
    const f = jest.fn((u: string) => Promise.resolve({ data: u }));
    const { sent, release } = holdEarly(['/a', '/b'], f, clock);
    expect(sent).toEqual(['/a', '/b']);
    now += EARLY_TTL_MS * 3; // a slow chunk
    // the summary renders: its own start finds both, sends nothing, adopts /a only (say /b went warm in SWR)
    expect(startEarly(['/a'], f, clock)).toEqual([]);
    expect(f).toHaveBeenCalledTimes(2);
    release();
    await expect(takeEarly('/a', clock)).resolves.toEqual({ data: '/a' });
    expect(takeEarly('/b', clock)).toBeUndefined();
  });

  it('an adopted read gets the normal lifetime from the hand-over, not from when the shell sent it', () => {
    let now = 0;
    const clock = () => now;
    const { release } = holdEarly(['/x'], () => Promise.resolve({ data: 1 }), clock);
    now = 60_000;
    startEarly(['/x'], () => Promise.resolve({ data: 2 }), clock);
    release();
    now += EARLY_TTL_MS + 1;
    expect(takeEarly('/x', clock)).toBeUndefined();
  });

  describe('loading shell on a "2g" line (Chrome slow 3G)', () => {
    const conn = Object.getOwnPropertyDescriptor(window.navigator, 'connection');
    beforeEach(() => {
      Object.defineProperty(window.navigator, 'connection', {
        configurable: true,
        value: { effectiveType: '2g', rtt: 2100, downlink: 0.4 },
      });
    });
    afterEach(() => {
      if (conn) {
        Object.defineProperty(window.navigator, 'connection', conn);
      } else {
        delete (window.navigator as { connection?: unknown }).connection;
      }
      jest.restoreAllMocks();
    });
    const calls = () =>
      fetchMock.mock.calls.filter(([, o]) => !o?.method || o.method === 'GET').map(([u]) => String(u));
    function serve() {
      fetchMock.mockImplementation((url: string) =>
        Promise.resolve({
          data: String(url).includes('/appointments/search')
            ? []
            : String(url).includes('/ws/fhir2/')
              ? { resourceType: 'Bundle', total: 0, entry: [] }
              : { results: [] },
        }),
      );
    }

    it('starts the safety reads; a chunk slower than EARLY_TTL_MS still means one call per URL', async () => {
      serve();
      const uuid = 'p-2g-1';
      const cfg = testConfig();
      mockUseConfig.mockReturnValue(cfg);
      mockUsePatient.mockReturnValue({
        patient: { ...fakePatient, id: uuid },
        isLoading: false,
        error: null,
        patientUuid: uuid,
      });
      const safety = safetyReadsToStart(uuid, cfg, () => true);
      let chunkArrived: () => void = () => undefined;
      function Screen() {
        const [loaded, setLoaded] = React.useState(false);
        chunkArrived = () => setLoaded(true);
        return loaded ? (
          <PatientSummary patientUuid={uuid} />
        ) : (
          <ScreenFallbackShell>
            <ScreenLoading />
          </ScreenFallbackShell>
        );
      }
      renderInApp(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 2000 }}>
          <Screen />
        </SWRConfig>,
        `/patient/${uuid}/summary`,
      );
      // BUG-0093: the 8 safety reads (+ the critical-result acks after the medicines, CritK), then the dock's queue read
      const stepOne = stepOneReadsToStart(uuid, cfg, () => true);
      expect(stepOne).toHaveLength(safety.length + 2);
      expect(stepOne[stepOne.length - 1]).toBe(patientQueueEntriesUrl(uuid));
      await waitFor(() => expect(calls().length).toBeGreaterThanOrEqual(stepOne.length));
      expect(calls()).toEqual(stepOne);
      // the summary chunk takes longer than the early-response lifetime
      const t0 = Date.now();
      jest.spyOn(Date, 'now').mockImplementation(() => t0 + EARLY_TTL_MS + 5000);
      act(() => chunkArrived());
      // step 2 started (the summary rendered and its safety reads answered)
      await waitFor(() => expect(calls().some((u) => u.includes('/emrapi/inpatient/admission'))).toBe(true));
      for (const u of stepOne) {
        expect(calls().filter((c) => c === u)).toHaveLength(1);
      }
    });

    it('route changed before the chunk arrived: the held reads are dropped (nothing handed out later)', async () => {
      serve();
      const uuid = 'p-2g-2';
      const cfg = testConfig();
      mockUseConfig.mockReturnValue(cfg);
      mockUsePatient.mockReturnValue({
        patient: { ...fakePatient, id: uuid },
        isLoading: false,
        error: null,
        patientUuid: uuid,
      });
      const safety = safetyReadsToStart(uuid, cfg, () => true);
      const view = renderInApp(
        <SWRConfig value={{ provider: () => new Map() }}>
          <ScreenFallbackShell>
            <ScreenLoading />
          </ScreenFallbackShell>
        </SWRConfig>,
        `/patient/${uuid}/summary`,
      );
      await waitFor(() => expect(calls().length).toBeGreaterThanOrEqual(safety.length));
      view.unmount();
      for (const u of safety.slice(1)) {
        expect(takeEarly(u)).toBeUndefined();
      }
    });

    it('the error frame (chunk failed) does not start them again', async () => {
      serve();
      const uuid = 'p-2g-3';
      mockUseConfig.mockReturnValue(testConfig());
      mockUsePatient.mockReturnValue({
        patient: { ...fakePatient, id: uuid },
        isLoading: false,
        error: null,
        patientUuid: uuid,
      });
      renderInApp(
        <SWRConfig value={{ provider: () => new Map() }}>
          <ScreenFallbackShell earlyReads={false}>
            <p>error</p>
          </ScreenFallbackShell>
        </SWRConfig>,
        `/patient/${uuid}/summary`,
      );
      await new Promise((r) => setTimeout(r, 20));
      const safety = safetyReadsToStart(uuid, testConfig(), () => true);
      // TASK-0089 H1: with an empty list the banner's own chip also asks for the recorded allergy status, once
      const chipStatus = allergyStatusUrl(uuid);
      expect(calls().filter((c) => safety.slice(1).includes(c) && c !== chipStatus)).toEqual([]);
      expect(calls().filter((c) => c === chipStatus)).toHaveLength(1);
    });
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('BUG-0076: a patient row on screen fetches the summary chunk in idle time, once', () => {
  afterEach(() => jest.useRealTimers());

  it('first row queues one import(); more rows and re-renders do not', () => {
    jest.useFakeTimers();
    const load = jest.fn(() => Promise.resolve({}));
    registerSummaryPrefetch(load);
    const p = { uuid: 'fx-1', name: 'Asha Fixture', gender: 'F', identifier: '100001A' };
    renderInApp(
      <>
        <PatientRow patient={p} onOpen={() => undefined} />
        <PatientRow patient={{ ...p, uuid: 'fx-2' }} onOpen={() => undefined} />
      </>,
    );
    expect(load).not.toHaveBeenCalled(); // idle time, not during render
    act(() => jest.runOnlyPendingTimers());
    expect(load).toHaveBeenCalledTimes(1);
    expect(prefetchSummaryChunk()).toBe(false);
  });

  it('a failed fetch re-arms; offline does nothing', async () => {
    const load = jest.fn(() => Promise.reject(new Error('chunk')));
    registerSummaryPrefetch(load);
    jest.useFakeTimers();
    expect(prefetchSummaryChunk()).toBe(true);
    act(() => jest.runOnlyPendingTimers());
    jest.useRealTimers();
    await waitFor(() => expect(prefetchSummaryChunk()).toBe(true));
    const online = jest.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false);
    resetChartPrefetchForTests();
    registerSummaryPrefetch(load);
    expect(prefetchSummaryChunk()).toBe(false);
    online.mockRestore();
  });
});
