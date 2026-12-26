/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * TASK-0049: chart speed on long histories. Query shapes (every FHIR search stays narrow and narrative-free), the
 * summary's load order (safety reads first, below the fold last, nothing asked twice) and the progressive vitals
 * history with "Show older readings". No clinical rule is tested here because none changed.
 */
import React from 'react';
import { act, renderHook, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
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
import { EARLY_TTL_MS, fetchClaimingEarly, resetEarlyForTests, startEarly, takeEarly } from './resources/early-fetch';
import { useVitalsHistory, vitalsHistoryUrl } from './resources/vitals-history.resource';
import { LATER_AFTER_MS, SECONDARY_AFTER_MS, safetyReadsToStart, stepOneReadsToStart, useSummaryLoadSteps } from './patient-summary/summary-load-phase';
import { patientQueueEntriesUrl } from './resources/queue.resource';
import { criticalAcksUrl } from './resources/results.resource';
import { VitalsHistoryView, type VitalsHistoryViewProps } from './chart/vitals-history.component';
import type { VitalsConceptConfig } from './config-schema';
import { ScreenFallbackShell } from './shell/screen-frame.component';
import { ScreenLoading } from './shell/screen-loading.component';

const fetchMock = openmrsFetch as jest.Mock;
const mockUseConfig = useConfig as jest.Mock;
const mockUsePatient = usePatient as jest.Mock;

const VITALS: VitalsConceptConfig = {
  systolicBloodPressure: 'c-sys',
  diastolicBloodPressure: 'c-dia',
  pulse: 'c-pulse',
  temperature: 'c-temp',
  respiratoryRate: 'c-rr',
  oxygenSaturation: 'c-spo2',
  weight: 'c-wt',
  height: 'c-ht',
  bmi: 'c-bmi',
};

beforeEach(() => {
  fetchMock.mockReset();
  resetEarlyForTests();
});

// ---------------------------------------------------------------------------------------------------------------
describe('query shapes (TASK-0049 #2)', () => {
  const P = 'p-shape';
  it('every chart FHIR search the summary and vitals history send asks for _summary=data (no narrative: 3.5 s -> 0.05 s on 4150 obs)', () => {
    const fhir = [allergiesUrl(P), criticalResultsUrl(P, 50), activeMedicationsUrl(P), latestVitalsUrl(P, VITALS)!, vitalsHistoryUrl(P, VITALS)!];
    for (const u of fhir) {
      expect(u).toMatch(/^\/ws\/fhir2\/R4\//);
      expect(u).toContain('_summary=data');
      expect(u).toMatch(/[?&]patient=p-shape(&|$)/);
    }
  });

  it('observation searches are bounded and newest first (specific codes or category, _sort=-date, _count)', () => {
    expect(criticalResultsUrl(P, 50)).toBe('/ws/fhir2/R4/Observation?patient=p-shape&category=laboratory&_sort=-date&_count=50&_summary=data');
    // BUG-0072: the tiles read the newest readings PER VITAL ($lastn, 9 codes x 11 = one 100-row page); the history
    // list keeps the plain newest-first search
    expect(latestVitalsUrl(P, VITALS)).toBe(
      '/ws/fhir2/R4/Observation/$lastn?patient=p-shape&code=c-sys,c-dia,c-pulse,c-temp,c-rr,c-spo2,c-wt,c-ht,c-bmi&max=11&_count=100&_summary=data',
    );
    expect(vitalsHistoryUrl(P, VITALS)).toBe(
      '/ws/fhir2/R4/Observation?patient=p-shape&code=c-sys,c-dia,c-pulse,c-temp,c-rr,c-spo2,c-wt,c-ht,c-bmi&_sort=-date&_count=100&_summary=data',
    );
    expect(latestVitalsUrl('', VITALS)).toBeNull();
    expect(latestVitalsUrl(P, {} as VitalsConceptConfig)).toBeNull();
  });

  it('the REST safety reads keep their narrow custom representations', () => {
    expect(allergyStatusUrl(P)).toBe('/ws/rest/v1/patient/p-shape?v=custom:(uuid,allergyStatus)');
    expect(patientFlagsUrl(P)).toBe('/ws/rest/v1/patientflags/patientflag?patient=p-shape&v=custom:(uuid,message,voided,flag:(display))');
    expect(activeVisitUrl(P)).toContain('/ws/rest/v1/visit?patient=p-shape&includeInactive=false&v=custom:(');
    expect(activeMedicationsUrl(P)).toBe('/ws/fhir2/R4/MedicationRequest?patient=p-shape&_count=100&_summary=data');
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('early start (resources/early-fetch.ts)', () => {
  it('sends each URL once, hands the same response out once, then fetches normally', async () => {
    const f = jest.fn((u: string) => Promise.resolve({ data: u }));
    expect(startEarly(['/a', '/b', null, '/a'], f)).toEqual(['/a', '/b']);
    expect(f).toHaveBeenCalledTimes(2);
    await expect(takeEarly('/a')).resolves.toEqual({ data: '/a' });
    expect(takeEarly('/a')).toBeUndefined();
    fetchMock.mockResolvedValueOnce({ data: 'fresh' });
    await expect(fetchClaimingEarly('/a')).resolves.toEqual({ data: 'fresh' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('an unclaimed response expires (never served stale after a save + revalidate)', () => {
    let now = 1000;
    startEarly(['/x'], () => Promise.resolve({ data: 1 }), () => now);
    now += EARLY_TTL_MS + 1;
    expect(takeEarly('/x', () => now)).toBeUndefined();
  });

  it('an early request that fails is not an unhandled rejection; the claimer gets the error', async () => {
    startEarly(['/err'], () => Promise.reject(new Error('boom')));
    await expect(takeEarly('/err')).rejects.toThrow('boom');
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('summary load steps (useSummaryLoadSteps)', () => {
  afterEach(() => jest.useRealTimers());

  it('step 2 when the safety reads answered, step 3 shortly after; a new patient starts again', () => {
    jest.useFakeTimers();
    const { result, rerender } = renderHook(({ p, ok, all }) => useSummaryLoadSteps(p, ok, all), { initialProps: { p: 'a', ok: false, all: false } });
    expect(result.current).toEqual({ secondary: false, later: false });
    rerender({ p: 'a', ok: true, all: false });
    expect(result.current).toEqual({ secondary: true, later: false });
    act(() => jest.advanceTimersByTime(LATER_AFTER_MS));
    expect(result.current).toEqual({ secondary: true, later: true });
    rerender({ p: 'b', ok: false, all: false });
    expect(result.current).toEqual({ secondary: false, later: false });
  });

  it('a hanging safety read never holds the page: step 2 after SECONDARY_AFTER_MS anyway', () => {
    jest.useFakeTimers();
    const { result } = renderHook(() => useSummaryLoadSteps('a', false, false));
    act(() => jest.advanceTimersByTime(SECONDARY_AFTER_MS));
    expect(result.current.secondary).toBe(true);
    act(() => jest.advanceTimersByTime(LATER_AFTER_MS));
    expect(result.current.later).toBe(true);
  });

  it('a deep link (#immunizations, ?open=) loads everything at once', () => {
    const { result } = renderHook(() => useSummaryLoadSteps('a', false, true));
    expect(result.current).toEqual({ secondary: true, later: true });
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('summary open on a long history: order and dedupe', () => {
  const calls = () => fetchMock.mock.calls.filter(([, o]) => !o?.method || o.method === 'GET').map(([u]) => String(u));
  const isBelowFold = (u: string) =>
    /\/Immunization\?|\/attachment\?|\/appointments\/search|\/encounter\?patient=[^&]+&encounterType=|episodeencounter|\/person\/[^?]+\?v=custom/.test(u);
  // BUG-0093: the queue entries moved to step 1 (the dock needs them)
  const isSecondary = (u: string) => /\/emrapi\/inpatient\/admission|\/obs\?patient=|\/agenticmrs\/medreview|status=any&orderType=/.test(u);

  function serve() {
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
  }

  function renderSummary(uuid: string, route = `/patient/${uuid}/summary`) {
    mockUseConfig.mockReturnValue(testConfig());
    mockUsePatient.mockReturnValue({ patient: { ...fakePatient, id: uuid }, isLoading: false, error: null, patientUuid: uuid });
    return renderInApp(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 2000 }}>
        <PatientSummary patientUuid={uuid} />
      </SWRConfig>,
      route,
    );
  }

  it('the safety reads are the first requests sent, before any child section read', async () => {
    serve();
    const uuid = 'p-order-1';
    const cfg = testConfig();
    renderSummary(uuid);
    // BUG-0105: the Patient read first (in-app open); CritK / BUG-0106: the critical-result acks after the medicines
    const safety = [
      `/ws/fhir2/R4/Patient/${uuid}`,
      allergiesUrl(uuid),
      allergyStatusUrl(uuid),
      criticalResultsUrl(uuid, cfg.criticalResultsLookbackCount),
      activeMedicationsUrl(uuid),
      criticalAcksUrl(uuid, cfg.criticalAck?.path)!,
      patientFlagsUrl(uuid),
      latestVitalsUrl(uuid, cfg.vitals)!,
      conditionListUrl(uuid),
      activeVisitUrl(uuid),
    ];
    await waitFor(() => expect(calls().length).toBeGreaterThanOrEqual(safety.length + 1));
    expect(calls().slice(0, safety.length)).toEqual(safety);
    // BUG-0093: then the dock's queue read, still before any child section read
    expect(calls()[safety.length]).toBe(patientQueueEntriesUrl(uuid));
  });

  it('handoff: the loading shell (summary code still downloading) starts the 8 safety reads; the summary claims them, each URL once', async () => {
    serve();
    const uuid = 'p-order-shell';
    const cfg = testConfig();
    mockUseConfig.mockReturnValue(cfg);
    mockUsePatient.mockReturnValue({ patient: { ...fakePatient, id: uuid }, isLoading: false, error: null, patientUuid: uuid });
    // step 1 = the 8 safety reads with the critical-result acks after the medicines (CritK), minus the queue read
    const safety = stepOneReadsToStart(uuid, cfg, () => true).slice(0, -1);
    expect(safety).toHaveLength(safetyReadsToStart(uuid, cfg, () => true).length + 1);
    // one app-wide SWR provider, as in the app; Suspense swaps the loading shell for the summary when the chunk arrives
    let chunkArrived: () => void = () => undefined;
    function Route() {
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
        <Route />
      </SWRConfig>,
      `/patient/${uuid}/summary`,
    );
    // the banner's own allergy read (its chip) goes first and is not sent a second time; then the rest, in order;
    // BUG-0093: then the dock's queue read
    await waitFor(() => expect(calls().length).toBeGreaterThanOrEqual(safety.length + 1));
    expect(calls()).toEqual([...safety, patientQueueEntriesUrl(uuid)]);
    expect(stepOneReadsToStart(uuid, cfg, () => true)).toEqual([...safety, patientQueueEntriesUrl(uuid)]);
    // the chunk arrived: the summary renders and claims the started reads (no second call for any of them)
    act(() => chunkArrived());
    await waitFor(() => expect(calls().some(isSecondary)).toBe(true));
    for (const u of [...safety, patientQueueEntriesUrl(uuid)]) {
      expect(calls().filter((c) => c === u)).toHaveLength(1);
    }
    // other screens' loading shells don't start them
    fetchMock.mockClear();
    resetEarlyForTests();
    renderInApp(
      <SWRConfig value={{ provider: () => new Map() }}>
        <ScreenFallbackShell>
          <ScreenLoading />
        </ScreenFallbackShell>
      </SWRConfig>,
      `/patient/${uuid}/notes`,
    );
    await new Promise((r) => setTimeout(r, 20));
    // (the banner's own allergy chip reads are not an early start; TASK-0089 H1: with an empty list it also asks for the
    // recorded status, once, to say "No known allergies" or "not recorded")
    const chipStatus = allergyStatusUrl(uuid);
    expect(calls().filter((c) => safety.slice(1).includes(c) && c !== chipStatus)).toEqual([]);
    expect(calls().filter((c) => c === chipStatus)).toHaveLength(1);
  });

  it('below-the-fold reads wait for the last step; then every read is sent once (no duplicate call)', async () => {
    serve();
    const uuid = 'p-order-2';
    renderSummary(uuid);
    // safety answered -> step 2 starts; step 3 is LATER_AFTER_MS later
    await waitFor(() => expect(calls().some(isSecondary)).toBe(true));
    expect(calls().filter(isBelowFold)).toEqual([]);
    await waitFor(() => expect(calls().some((u) => u.includes('/Immunization?'))).toBe(true), { timeout: LATER_AFTER_MS + 3000 });
    await waitFor(() => expect(calls().some((u) => u.includes('/attachment?'))).toBe(true));
    const firstBelow = calls().findIndex(isBelowFold);
    const lastSecondary = calls().reduce((i, u, n) => (isSecondary(u) ? n : i), -1);
    expect(firstBelow).toBeGreaterThan(lastSecondary);
    const all = calls();
    const dupes = all.filter((u, i) => all.indexOf(u) !== i);
    expect(dupes).toEqual([]);
  });

  it('a link to a lower section (#immunizations) loads it at once', async () => {
    serve();
    const uuid = 'p-order-3';
    renderSummary(uuid, `/patient/${uuid}/summary#immunizations`);
    await waitFor(() => expect(calls().some((u) => u.includes('/Immunization?'))).toBe(true), { timeout: 500 });
  });

  it('only reads not in the SWR cache yet are started early (a return to an open patient is not asked twice)', () => {
    const cfg = testConfig();
    const uuid = 'p-order-4';
    const all = safetyReadsToStart(uuid, cfg, () => true);
    expect(all).toHaveLength(8);
    expect(all[0]).toBe(allergiesUrl(uuid));
    expect(safetyReadsToStart(uuid, cfg, () => false)).toEqual([]);
    // the medicines list is paged: its cache key is the page key, not the URL
    const warmMeds = safetyReadsToStart(uuid, cfg, (k) => !Array.isArray(k));
    expect(warmMeds).not.toContain(activeMedicationsUrl(uuid));
    expect(warmMeds).toHaveLength(7);
    expect(safetyReadsToStart('', cfg, () => true)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('vitals history: first page at once, older pages follow, then "Show older readings"', () => {
  const C = { systolicBloodPressure: 'c-sys', diastolicBloodPressure: 'c-dia', pulse: 'c-pulse' } as unknown as VitalsConceptConfig;
  const o = (id: string, code: string, v: number, at: string, enc?: string) => ({
    resourceType: 'Observation',
    id,
    code: { coding: [{ code }] },
    valueQuantity: { value: v, unit: 'x' },
    effectiveDateTime: at,
    ...(enc ? { encounter: { reference: `Encounter/${enc}` } } : {}),
  });
  const page = (entries: Array<object>, next?: string, total = 999) => ({
    data: { resourceType: 'Bundle', total, entry: entries.map((resource) => ({ resource })), link: next ? [{ relation: 'next', url: `http://host/openmrs${next}` }] : [] },
  });

  function wrapper({ children }: { children: React.ReactNode }) {
    return <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{children}</SWRConfig>;
  }

  it('shows page 1 while page 2 is still on its way; holds back a blood pressure split across the pages', async () => {
    let release2: (v: unknown) => void = () => undefined;
    fetchMock.mockImplementation((url: string) => {
      if (String(url).includes('_getpagesoffset=100')) {
        return new Promise((r) => (release2 = r));
      }
      // page 1: two pulse readings, a whole BP, and the systolic half of an older BP (its diastolic is on page 2)
      return Promise.resolve(
        page(
          [
            o('p1', 'c-pulse', 80, '2026-12-01T10:00:00Z'),
            o('s1', 'c-sys', 130, '2026-12-01T10:00:00Z', 'e1'),
            o('d1', 'c-dia', 85, '2026-12-01T10:00:00Z', 'e1'),
            o('s2', 'c-sys', 150, '2025-01-01T10:00:00Z', 'e2'),
          ],
          '/ws/fhir2/R4?_getpages=abc&_getpagesoffset=100&_count=100',
        ),
      );
    });
    const { result } = renderHook(() => useVitalsHistory('p-vh-1', C, 5), { wrapper });
    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(result.current.loadingOlder).toBe(true);
    expect(result.current.data?.pulse?.map((r) => r.value)).toEqual(['80']);
    expect(result.current.data?.bp?.map((r) => r.value)).toEqual(['130/85']); // 150/– held back
    expect(result.current.page?.complete).toBe(false);
    expect(result.current.canShowOlder).toBe(false);
    await act(async () => release2(page([o('d2', 'c-dia', 95, '2025-01-01T10:00:00Z', 'e2'), o('p2', 'c-pulse', 70, '2025-01-01T10:00:00Z')])));
    await waitFor(() => expect(result.current.loadingOlder).toBe(false));
    expect(result.current.data?.bp?.map((r) => r.value)).toEqual(['130/85', '150/95']);
    expect(result.current.data?.pulse?.map((r) => r.value)).toEqual(['80', '70']);
    expect(result.current.page).toEqual(expect.objectContaining({ complete: true, capped: false, fetched: 6 }));
    // the follow-up page goes to the same origin under /ws/ (session cookie), in order
    expect(fetchMock.mock.calls.map(([u]) => u)).toEqual([vitalsHistoryUrl('p-vh-1', C), '/ws/fhir2/R4?_getpages=abc&_getpagesoffset=100&_count=100']);
  });

  it('stops at maxPages; "Show older readings" reads exactly one more page per tap', async () => {
    fetchMock.mockImplementation((url: string) => {
      const m = String(url).match(/_getpagesoffset=(\d+)/);
      const n = m ? Number(m[1]) / 100 : 0;
      return Promise.resolve(page([o(`p${n}`, 'c-pulse', 60 + n, `2026-0${9 - n}-01T10:00:00Z`)], `/ws/fhir2/R4?_getpages=q&_getpagesoffset=${(n + 1) * 100}&_count=100`));
    });
    const { result } = renderHook(() => useVitalsHistory('p-vh-2', C, 2), { wrapper });
    await waitFor(() => expect(result.current.canShowOlder).toBe(true));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.current.data?.pulse?.length).toBe(2);
    act(() => result.current.showOlder());
    await waitFor(() => expect(result.current.data?.pulse?.length).toBe(3));
    await waitFor(() => expect(result.current.canShowOlder).toBe(true));
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('a failed later page keeps the rows and says the list is partial (Try again), never "none recorded"', async () => {
    fetchMock.mockImplementation((url: string) =>
      String(url).includes('_getpages')
        ? Promise.reject(new Error('timeout'))
        : Promise.resolve(page([o('p1', 'c-pulse', 80, '2026-12-01T10:00:00Z')], '/ws/fhir2/R4?_getpages=z&_getpagesoffset=100&_count=100')),
    );
    const { result } = renderHook(() => useVitalsHistory('p-vh-3', C, 5), { wrapper });
    await waitFor(() => expect(result.current.page?.pageError).toBeDefined());
    expect(result.current.error).toBeUndefined();
    expect(result.current.data?.pulse?.length).toBe(1);
    expect(result.current.loadingOlder).toBe(false);
  });
});

describe('VitalsHistoryView while older readings load', () => {
  const C = { systolicBloodPressure: 'c-sys', diastolicBloodPressure: 'c-dia', pulse: 'c-pulse', temperature: 'c-temp' } as unknown as VitalsConceptConfig;
  const base = (history: Partial<VitalsHistoryViewProps['history']>): VitalsHistoryViewProps => ({
    patientUuid: 'p1',
    patient: { name: [{ given: ['Asha'], family: 'Example' }], gender: 'female', birthDate: '1991-02-14', identifier: [{ value: 'TEST-1' }] } as never,
    history: { data: { pulse: [{ id: 'r', value: '80', num: 80, unit: 'x', effective: '2026-12-01T10:00:00Z', interpretations: [] }] }, error: undefined, isLoading: false, savedAt: undefined, retry: jest.fn(), ...history },
    ranges: { data: {}, error: undefined, isLoading: false, savedAt: undefined, retry: jest.fn() },
    concepts: C,
    criticalCodes: ['HH', 'LL'],
    unitLabels: {},
    now: new Date('2026-12-15T10:00:00Z'),
  });

  it('says older readings are loading, and never "No temperature readings recorded." before they are read', () => {
    mockUseConfig.mockReturnValue(testConfig());
    renderInApp(<VitalsHistoryView {...base({ loadingOlder: true, page: { fetched: 100, complete: false, capped: false } })} />, '/patient/p1/vitals/history?vital=temperature');
    expect(screen.getByTestId('vitals-loading-older')).toHaveTextContent('Loading older readings…');
    expect(screen.getByText('No temperature readings found yet. Older readings are loading.')).toBeInTheDocument();
    expect(screen.queryByText('No temperature readings recorded.')).not.toBeInTheDocument();
  });

  it('past the automatic pages: "Show older readings" (no "open it on a computer")', async () => {
    mockUseConfig.mockReturnValue(testConfig());
    const showOlder = jest.fn();
    renderInApp(
      <VitalsHistoryView {...base({ canShowOlder: true, showOlder, page: { fetched: 500, total: 4150, complete: false, capped: true } })} />,
      '/patient/p1/vitals/history?vital=temperature',
    );
    expect(screen.getByText('No temperature readings in the newest ones. Tap Show older readings to look further back.')).toBeInTheDocument();
    expect(screen.queryByText(/on a computer/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Show older readings' }));
    expect(showOlder).toHaveBeenCalledTimes(1);
  });
});
