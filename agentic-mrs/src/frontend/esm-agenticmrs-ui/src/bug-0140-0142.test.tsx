/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * Speed round (2026-12-18), load order only (same reads, same count; no clinical rule). Synthetic data only.
 *  - BUG-0140: the flowsheet tiles' read is sent with step 1 (high), not held with the deferred reads, so the vitals
 *    card no longer waits a round trip for it on HTTP/2.
 *  - BUG-0106 remainder: on a slow multiplexed line the non-strip step-1 reads leave STEP_ONE_REST_DELAY_MS after the
 *    strip's reads (their answers do not share the line with allergies); HTTP/1.1 / fast lines: no delay.
 *  - BUG-0141: the chart screens' code prefetch starts only once the dock's sheets have arrived (cap DOCK_FIRST_MAX_MS).
 *  - BUG-0142: a #section link waits for step 1 before steps 2-3 and the code prefetch, and holds only the slots down
 *    to its target.
 *  - BUG-0124: a deep link keeps the patient-flags row (its held note does not move up when the flags answer).
 */
import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { openmrsFetch, useConfig, usePatient, useSession } from '@openmrs/esm-framework';
import PatientSummary from './patient-summary/patient-summary.component';
import { BELOW_SLOTS, deepLinkSlot, slotsToShow, startStepOne, stripReadUrls } from './patient-summary/summary-load-phase';
import { DOCK_FIRST_MAX_MS, DOCK_PARTS, prefetchSummaryParts } from './patient-summary/summary-parts';
import {
  STEP_ONE_REST_DELAY_MS,
  fetchClaimingEarly,
  lineIsSlow,
  resetEarlyForTests,
  staggeredSafetyFetch,
  startEarly,
} from './resources/early-fetch';
import { flowsheetLatestUrl, normalizeFlowsheet } from './resources/flowsheet.resource';
import * as resource from './resources/patient-summary.resource';
import { prefetchChartScreens } from './shell/screen-loading.component';
import { TEST_FLOWSHEET } from './test-utils/flowsheet-fixture';
import { PATIENT_UUID, fakePatient, testConfig, tracked } from './test-utils/fixtures';
import { renderInApp } from './test-utils/render';

const HOOKS = ['useAllergies', 'useCriticalResults', 'usePatientFlags', 'useActiveMedications', 'useLatestVitals', 'useConditions', 'useActiveVisit'] as const;
jest.mock('./resources/patient-summary.resource', () => {
  const actual = jest.requireActual('./resources/patient-summary.resource');
  const out = { ...actual };
  for (const h of ['useAllergies', 'useCriticalResults', 'usePatientFlags', 'useActiveMedications', 'useLatestVitals', 'useConditions', 'useActiveVisit']) {
    out[h] = jest.fn(actual[h]);
  }
  return out;
});
const actualResource = jest.requireActual('./resources/patient-summary.resource');
const mocked = resource as jest.Mocked<typeof resource>;

jest.mock('./shell/screen-loading.component', () => ({
  ...jest.requireActual('./shell/screen-loading.component'),
  prefetchChartScreens: jest.fn(() => true),
}));

const fetchMock = openmrsFetch as jest.Mock;
const prefetchChartMock = prefetchChartScreens as jest.Mock;
const flush = () => act(async () => undefined);

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({ data: {} });
  prefetchChartMock.mockClear();
  resetEarlyForTests();
  // real hooks unless a test sets a value
  HOOKS.forEach((h) => (mocked[h] as jest.Mock).mockImplementation(actualResource[h]));
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('BUG-0106 remainder: step 1 staggered on a slow multiplexed line', () => {
  it('strip reads at once (high); the others STEP_ONE_REST_DELAY_MS later (high), still claimable at once', async () => {
    jest.useFakeTimers();
    const f = staggeredSafetyFetch(['/strip'], STEP_ONE_REST_DELAY_MS, true);
    startEarly(['/strip', '/vitals'], f);
    expect(fetchMock.mock.calls.map(([u]) => u)).toEqual(['/strip']);
    // the hook renders before the delayed read leaves: it gets the same request (no second call)
    const claimed = fetchClaimingEarly('/vitals');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => {
      jest.advanceTimersByTime(STEP_ONE_REST_DELAY_MS);
    });
    expect(fetchMock.mock.calls.map(([u]) => u)).toEqual(['/strip', '/vitals']);
    expect(fetchMock.mock.calls.every(([, o]) => o?.priority === 'high')).toBe(true);
    await expect(claimed).resolves.toEqual({ data: {} });
  });

  it('HTTP/1.1 or a fast line: everything at once (no delay)', () => {
    startEarly(['/s', '/v'], staggeredSafetyFetch(['/s'], STEP_ONE_REST_DELAY_MS, false));
    expect(fetchMock.mock.calls.map(([u]) => u)).toEqual(['/s', '/v']);
  });

  it('lineIsSlow: effectiveType below 4g = slow; 4g or no API = not slow', () => {
    const nav = navigator as Navigator & { connection?: unknown };
    const had = Object.getOwnPropertyDescriptor(nav, 'connection');
    try {
      expect(lineIsSlow()).toBe(false);
      for (const [et, slow] of [
        ['2g', true],
        ['3g', true],
        ['slow-2g', true],
        ['4g', false],
      ] as const) {
        Object.defineProperty(nav, 'connection', { value: { effectiveType: et }, configurable: true });
        expect(lineIsSlow()).toBe(slow);
      }
    } finally {
      if (had) {
        Object.defineProperty(nav, 'connection', had);
      } else {
        delete (nav as { connection?: unknown }).connection;
      }
    }
  });
});

describe('BUG-0140: the flowsheet tiles read is part of step 1', () => {
  const fs = normalizeFlowsheet(TEST_FLOWSHEET);
  const cfg = testConfig();

  it('startStepOne sends the extra (flowsheet) read high after the step-1 reads; the hook claims it; warm: not sent', async () => {
    const url = flowsheetLatestUrl('p-fs', fs)!;
    expect(url).toContain('/Observation?patient=p-fs&code=');
    startStepOne('p-fs', cfg, () => true, [url]);
    const call = fetchMock.mock.calls.find(([u]) => u === url);
    expect(call?.[1]).toEqual({ priority: 'high' });
    expect(fetchMock.mock.calls[fetchMock.mock.calls.length - 1][0]).toBe(url);
    const n = fetchMock.mock.calls.length;
    await fetchClaimingEarly(url);
    expect(fetchMock).toHaveBeenCalledTimes(n);

    fetchMock.mockClear();
    resetEarlyForTests();
    startStepOne('p-fs2', cfg, (k) => k !== flowsheetLatestUrl('p-fs2', fs), [flowsheetLatestUrl('p-fs2', fs)]);
    expect(fetchMock.mock.calls.some(([u]) => u === flowsheetLatestUrl('p-fs2', fs))).toBe(false);
    expect(fetchMock).toHaveBeenCalled();
  });

  it('no flowsheet configured (classic vitals): no extra read', () => {
    expect(flowsheetLatestUrl('p', normalizeFlowsheet(undefined))).toBeNull();
  });

  it('summary open (in-app, HTTP/2 gate on): the flowsheet read leaves high while the strip reads are still in flight', async () => {
    const uuid = 'p-fs-open';
    const c = { ...testConfig(), flowsheet: TEST_FLOWSHEET };
    (useConfig as jest.Mock).mockReturnValue(c);
    (usePatient as jest.Mock).mockReturnValue({ patient: { ...fakePatient, id: uuid }, isLoading: false, error: null, patientUuid: uuid });
    const strip = new Set(stripReadUrls(uuid, c));
    const held: Array<() => void> = [];
    fetchMock.mockImplementation((u: string) => {
      const answer = String(u).includes('/ws/fhir2/') ? { data: { resourceType: 'Bundle', total: 0, entry: [] } } : { data: { results: [] } };
      return strip.has(String(u)) ? new Promise((r) => held.push(() => r(answer))) : Promise.resolve(answer);
    });
    renderInApp(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 2000 }}>
        <PatientSummary patientUuid={uuid} />
      </SWRConfig>,
      `/patient/${uuid}/summary`,
    );
    await waitFor(() => expect(held.length).toBe(strip.size));
    await flush();
    const fsUrl = flowsheetLatestUrl(uuid, normalizeFlowsheet(TEST_FLOWSHEET))!;
    const fsCalls = fetchMock.mock.calls.filter(([u]) => u === fsUrl);
    expect(fsCalls).toHaveLength(1);
    expect(fsCalls[0][1]).toEqual({ priority: 'high' });
    act(() => held.forEach((r) => r()));
    await flush();
    expect(fetchMock.mock.calls.filter(([u]) => u === fsUrl)).toHaveLength(1);
  });
});

describe('BUG-0141: the dock sheets first, then the chart screens code', () => {
  function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>((r) => {
      resolve = r;
    });
    return { promise, resolve };
  }

  it('`then` runs once, only after every dock sheet has arrived', async () => {
    const gates = DOCK_PARTS.map(() => deferred());
    DOCK_PARTS.forEach((p, i) => {
      jest.spyOn(p, 'isLoaded').mockReturnValue(false);
      jest.spyOn(p, 'preload').mockReturnValue(gates[i].promise);
    });
    const then = jest.fn();
    const cancel = prefetchSummaryParts(then);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
    gates.slice(0, -1).forEach((g) => g.resolve());
    await flush();
    expect(then).not.toHaveBeenCalled();
    gates[gates.length - 1].resolve();
    await waitFor(() => expect(then).toHaveBeenCalledTimes(1));
    cancel();
  });

  it('a dock chunk that hangs holds it at most DOCK_FIRST_MAX_MS; cancel before that: never', async () => {
    jest.useFakeTimers();
    DOCK_PARTS.forEach((p) => {
      jest.spyOn(p, 'isLoaded').mockReturnValue(false);
      jest.spyOn(p, 'preload').mockReturnValue(new Promise(() => undefined));
    });
    const then = jest.fn();
    prefetchSummaryParts(then);
    await act(async () => {
      jest.advanceTimersByTime(DOCK_FIRST_MAX_MS - 1);
    });
    expect(then).not.toHaveBeenCalled();
    await act(async () => {
      jest.advanceTimersByTime(1);
    });
    expect(then).toHaveBeenCalledTimes(1);

    const never = jest.fn();
    const cancel = prefetchSummaryParts(never);
    cancel();
    await act(async () => {
      jest.advanceTimersByTime(DOCK_FIRST_MAX_MS * 2);
    });
    expect(never).not.toHaveBeenCalled();
  });
});

describe('BUG-0142: deep-link slots and load order', () => {
  it('deepLinkSlot: meds / vitals / lists sections; anything else = everything', () => {
    expect(deepLinkSlot('#meds')).toBe('meds');
    expect(deepLinkSlot('#vitals')).toBe('vitals');
    expect(['#labs', '#conditions', '#growth'].map(deepLinkSlot)).toEqual(['lists', 'lists', 'lists']);
    expect(['#immunizations', '#episodes', '', '#'].map(deepLinkSlot)).toEqual(['rest', 'rest', 'rest', 'rest']);
  });

  it('slotsToShow with a target: none until the target slot (and all above) are ready, then the ready prefix', () => {
    const r = (meds: boolean, vitals: boolean, lists: boolean, rest: boolean) => ({ meds, vitals, lists, rest });
    expect(slotsToShow(r(true, false, true, true), 'vitals')).toBe(0);
    expect(slotsToShow(r(true, true, false, false), 'vitals')).toBe(2);
    expect(slotsToShow(r(true, true, true, false), 'vitals')).toBe(3);
    expect(slotsToShow(r(true, false, false, false), 'meds')).toBe(1);
    expect(slotsToShow(r(true, true, true, false), 'rest')).toBe(0);
    expect(slotsToShow(r(true, true, true, true), 'rest')).toBe(BELOW_SLOTS.length);
  });

  describe('summary with #section (hooks mocked)', () => {
    beforeEach(() => {
      (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { display: 'admin' } });
      (useConfig as jest.Mock).mockReturnValue(testConfig());
      (usePatient as jest.Mock).mockReturnValue({ patient: fakePatient, isLoading: false, error: null, patientUuid: PATIENT_UUID });
      fetchMock.mockResolvedValue({ data: { results: [] } });
      mocked.useAllergies.mockReturnValue(tracked({ data: [] as never }));
      mocked.useCriticalResults.mockReturnValue(tracked({ data: [] }));
      mocked.usePatientFlags.mockReturnValue(tracked({ isLoading: true }));
      mocked.useActiveMedications.mockReturnValue(tracked({ data: { active: [], everRecorded: false } as never }));
      mocked.useLatestVitals.mockReturnValue(tracked({ data: { latest: {}, history: {} } as never }));
      mocked.useConditions.mockReturnValue(tracked({ data: { active: [], everRecorded: false } as never }));
      mocked.useActiveVisit.mockReturnValue(tracked({ data: null }));
    });
    const view = (route: string) => (
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <MemoryRouter initialEntries={[route]}>
          <PatientSummary patientUuid={PATIENT_UUID} />
        </MemoryRouter>
      </SWRConfig>
    );
    const immunizationReads = () => fetchMock.mock.calls.filter(([u]) => String(u).includes('/Immunization?'));

    it('#immunizations: no below-the-fold read and no code prefetch before step 1 has answered; then both', async () => {
      const route = `/patient/${PATIENT_UUID}/summary#immunizations`;
      const v = render(view(route));
      await act(async () => {
        await new Promise((r) => setTimeout(r, 50));
      });
      expect(immunizationReads()).toHaveLength(0);
      expect(prefetchChartMock).not.toHaveBeenCalled();
      // step 1 done (the flags answer)
      mocked.usePatientFlags.mockReturnValue(tracked({ data: [] }));
      v.rerender(view(route));
      await waitFor(() => expect(immunizationReads().length).toBeGreaterThan(0));
    });

    it('BUG-0124: the flags row stays reserved on a deep link ("No patient flags") when the flags answer with none', async () => {
      const route = `/patient/${PATIENT_UUID}/summary#vitals`;
      const v = render(view(route));
      await flush();
      mocked.usePatientFlags.mockReturnValue(tracked({ data: [] }));
      v.rerender(view(route));
      await waitFor(() => expect(screen.getByTestId('flags-none')).toBeInTheDocument());
    });
  });
});
