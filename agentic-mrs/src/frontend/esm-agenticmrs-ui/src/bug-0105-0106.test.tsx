/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * BUG-0105 / BUG-0106 / VERIFY12 CritK: load order only (same reads, same count; no clinical rule).
 *  - in-app open: the Patient read is sent first (high), not 10th;
 *  - the critical-result acks are a safety read (high, right after the medicines): they gate the strip -> medicines;
 *  - on a multiplexed (HTTP/2) line the summary's deferred (`low`) reads wait for the strip's reads, at most
 *    LOW_GATE_MAX_MS; HTTP/1.1 is unchanged. Synthetic data only.
 */
import React from 'react';
import { act, waitFor } from '@testing-library/react';
import { SWRConfig } from 'swr';
import { openmrsFetch, useConfig, usePatient } from '@openmrs/esm-framework';
import { renderInApp } from './test-utils/render';
import { fakePatient, testConfig } from './test-utils/fixtures';
import PatientSummary from './patient-summary/patient-summary.component';
import { activeMedicationsUrl, allergiesUrl, criticalResultsUrl } from './resources/patient-summary.resource';
import { allergyStatusUrl } from './resources/allergies.resource';
import { criticalAcksUrl } from './resources/results.resource';
import {
  LOW_GATE_MAX_MS,
  deferOtherReads,
  endDeferOtherReads,
  fetchClaimingEarly,
  holdLowReadsUntil,
  lineIsMultiplexed,
  lowReadsHeld,
  resetEarlyForTests,
  startEarly,
} from './resources/early-fetch';
import { safetyReadsToStart, startStepOne, stepOneReadsToStart, stripReadUrls } from './patient-summary/summary-load-phase';
import { patientQueueEntriesUrl } from './resources/queue.resource';

const fetchMock = openmrsFetch as jest.Mock;
const mockUseConfig = useConfig as jest.Mock;
const mockUsePatient = usePatient as jest.Mock;

function deferred<T = unknown>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
const flush = () => act(async () => undefined);

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({ data: {} });
  resetEarlyForTests();
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('BUG-0106: deferred reads wait for the strip reads on a multiplexed line', () => {
  it('a low read is sent only after the strip reads answered, still low', async () => {
    const strip = deferred();
    deferOtherReads('p', Infinity);
    holdLowReadsUntil('p', [strip.promise], LOW_GATE_MAX_MS, true);
    expect(lowReadsHeld()).toBe(true);
    const read = fetchClaimingEarly('/ws/rest/v1/programenrollment?patient=p');
    await flush();
    expect(fetchMock).not.toHaveBeenCalled();
    strip.resolve({ data: [] });
    await read;
    expect(fetchMock).toHaveBeenCalledWith('/ws/rest/v1/programenrollment?patient=p', { priority: 'low' });
    expect(lowReadsHeld()).toBe(false);
  });

  it('a failed strip read releases too (an error never holds the page)', async () => {
    deferOtherReads('p', Infinity);
    const failed = Promise.reject(new Error('x'));
    holdLowReadsUntil('p', [failed], LOW_GATE_MAX_MS, true);
    await fetchClaimingEarly('/ws/rest/v1/visittype');
    expect(fetchMock).toHaveBeenCalledWith('/ws/rest/v1/visittype', { priority: 'low' });
  });

  it('a hung strip read holds them at most LOW_GATE_MAX_MS', async () => {
    jest.useFakeTimers();
    deferOtherReads('p', Infinity);
    holdLowReadsUntil('p', [new Promise(() => undefined)], LOW_GATE_MAX_MS, true);
    const read = fetchClaimingEarly('/ws/rest/v1/relationship?person=p');
    await flush();
    act(() => jest.advanceTimersByTime(LOW_GATE_MAX_MS - 1));
    await flush();
    expect(fetchMock).not.toHaveBeenCalled();
    act(() => jest.advanceTimersByTime(1));
    await read;
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('HTTP/1.1: no wait (the browser queues low reads itself); nothing pending: no gate', async () => {
    deferOtherReads('p', Infinity);
    holdLowReadsUntil('p', [new Promise(() => undefined)], LOW_GATE_MAX_MS, false);
    expect(lowReadsHeld()).toBe(false);
    holdLowReadsUntil('p', [undefined, null], LOW_GATE_MAX_MS, true);
    expect(lowReadsHeld()).toBe(false);
    await fetchClaimingEarly('/ws/rest/v1/queue');
    expect(fetchMock).toHaveBeenCalledWith('/ws/rest/v1/queue', { priority: 'low' });
  });

  it('a re-send of a safety read is never held; outside the window nothing is held', async () => {
    deferOtherReads('p', Infinity);
    startEarly(['/ws/fhir2/R4/AllergyIntolerance?patient=p']);
    fetchMock.mockClear();
    holdLowReadsUntil('p', [new Promise(() => undefined)], LOW_GATE_MAX_MS, true);
    // claimed once, then sent again (e.g. revalidation): high, at once
    await fetchClaimingEarly('/ws/fhir2/R4/AllergyIntolerance?patient=p');
    await fetchClaimingEarly('/ws/fhir2/R4/AllergyIntolerance?patient=p');
    expect(fetchMock).toHaveBeenCalledWith('/ws/fhir2/R4/AllergyIntolerance?patient=p', { priority: 'high' });
    // another patient's window: this gate does not apply
    deferOtherReads('q', Infinity);
    await fetchClaimingEarly('/ws/rest/v1/visittype?q');
    expect(fetchMock).toHaveBeenCalledWith('/ws/rest/v1/visittype?q', { priority: 'low' });
  });

  it('closing the window (summary left) sends the waiting reads at once, without a hint', async () => {
    deferOtherReads('p', Infinity);
    holdLowReadsUntil('p', [new Promise(() => undefined)], LOW_GATE_MAX_MS, true);
    const read = fetchClaimingEarly('/ws/rest/v1/obs?flowsheet');
    await flush();
    expect(fetchMock).not.toHaveBeenCalled();
    endDeferOtherReads('p');
    await read;
    expect(fetchMock).toHaveBeenCalledWith('/ws/rest/v1/obs?flowsheet');
  });

  it('the line: HTTP/1.x = not multiplexed; h2 / h3 / unknown = multiplexed', () => {
    // jsdom has no Resource Timing: no entry = unknown = multiplexed
    expect(lineIsMultiplexed()).toBe(true);
    const spy = jest.fn();
    Object.defineProperty(performance, 'getEntriesByType', { value: spy, configurable: true, writable: true });
    try {
      spy.mockReturnValue([{ nextHopProtocol: 'http/1.1' }]);
      expect(lineIsMultiplexed()).toBe(false);
      expect(spy).toHaveBeenCalledWith('navigation');
      spy.mockReturnValue([{ nextHopProtocol: 'h2' }]);
      expect(lineIsMultiplexed()).toBe(true);
      spy.mockReturnValue([{ nextHopProtocol: 'h3' }]);
      expect(lineIsMultiplexed()).toBe(true);
      spy.mockReturnValue([]);
      expect(lineIsMultiplexed()).toBe(true);
    } finally {
      delete (performance as unknown as { getEntriesByType?: unknown }).getEntriesByType;
    }
  });
});

describe('step 1: Patient first (BUG-0105), acks with the safety reads (CritK)', () => {
  const cfg = testConfig();
  const uuid = 'p-step1';

  it('the acks read sits right after the medicines, before flags / vitals / problems / visit / queue', () => {
    const safety = safetyReadsToStart(uuid, cfg, () => true);
    const step1 = stepOneReadsToStart(uuid, cfg, () => true);
    const acks = criticalAcksUrl(uuid, cfg.criticalAck?.path)!;
    expect(step1).toHaveLength(safety.length + 2);
    expect(step1.indexOf(acks)).toBe(step1.indexOf(activeMedicationsUrl(uuid)) + 1);
    expect(step1.slice(0, 5)).toEqual([allergiesUrl(uuid), allergyStatusUrl(uuid), criticalResultsUrl(uuid, cfg.criticalResultsLookbackCount), activeMedicationsUrl(uuid), acks]);
    expect(step1[step1.length - 1]).toBe(patientQueueEntriesUrl(uuid));
    // cached acks: not asked again
    expect(stepOneReadsToStart(uuid, cfg, (k) => k !== acks)).not.toContain(acks);
    expect(stripReadUrls(uuid, cfg)).toEqual([allergiesUrl(uuid), allergyStatusUrl(uuid), criticalResultsUrl(uuid, cfg.criticalResultsLookbackCount), acks, activeMedicationsUrl(uuid)]);
  });

  it('startStepOne: the Patient read goes first (high), then the safety reads; not sent when the patient is cached', () => {
    startStepOne('p-first', cfg, () => true);
    expect(String(fetchMock.mock.calls[0][0])).toBe('/ws/fhir2/R4/Patient/p-first');
    expect(fetchMock.mock.calls[0][1]).toEqual(expect.objectContaining({ priority: 'high' }));
    expect(fetchMock.mock.calls[1][0]).toBe(allergiesUrl('p-first'));
    expect(fetchMock.mock.calls.every(([, o]) => o?.priority === 'high')).toBe(true);

    fetchMock.mockClear();
    resetEarlyForTests();
    startStepOne('p-cached', cfg, (k) => !(Array.isArray(k) && k[0] === 'patient'));
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes('/Patient/'))).toBe(false);
    expect(fetchMock.mock.calls[0][0]).toBe(allergiesUrl('p-cached'));
  });
});

describe('summary open (in-app): Patient first, acks high, the deferred reads wait for the strip', () => {
  it('nothing low leaves before allergies, critical results, acks and medicines answered; then they go low', async () => {
    const uuid = 'p-gate-1';
    const cfg = testConfig();
    mockUseConfig.mockReturnValue(cfg);
    mockUsePatient.mockReturnValue({ patient: { ...fakePatient, id: uuid }, isLoading: false, error: null, patientUuid: uuid });
    const strip = new Set(stripReadUrls(uuid, cfg));
    const held: Array<() => void> = [];
    fetchMock.mockImplementation((url: string) => {
      const u = String(url);
      const answer = u.includes('/appointments/search')
        ? { data: [] }
        : u.includes('/ws/fhir2/')
          ? { data: { resourceType: 'Bundle', total: 0, entry: [] } }
          : { data: { results: [] } };
      if (strip.has(u)) {
        return new Promise((r) => held.push(() => r(answer)));
      }
      return Promise.resolve(answer);
    });
    renderInApp(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 2000 }}>
        <PatientSummary patientUuid={uuid} />
      </SWRConfig>,
      `/patient/${uuid}/summary`,
    );
    await waitFor(() => expect(held.length).toBe(strip.size));
    // BUG-0105: the Patient read is the first request, high
    expect(String(fetchMock.mock.calls[0][0])).toBe(`/ws/fhir2/R4/Patient/${uuid}`);
    expect(fetchMock.mock.calls[0][1]).toEqual(expect.objectContaining({ priority: 'high' }));
    // CritK: the acks read is high
    const acks = criticalAcksUrl(uuid, cfg.criticalAck?.path)!;
    expect(fetchMock.mock.calls.find(([c]) => String(c) === acks)?.[1]).toEqual({ priority: 'high' });
    // BUG-0106: mount-time reads that ask for low are held while the strip reads are in flight
    await flush();
    expect(fetchMock.mock.calls.filter(([, o]) => o?.priority === 'low')).toEqual([]);
    expect(lowReadsHeld()).toBe(true);
    // the strip answers: they go out, low
    act(() => held.forEach((r) => r()));
    await waitFor(() => expect(fetchMock.mock.calls.some(([, o]) => o?.priority === 'low')).toBe(true));
    expect(lowReadsHeld()).toBe(false);
  });
});
