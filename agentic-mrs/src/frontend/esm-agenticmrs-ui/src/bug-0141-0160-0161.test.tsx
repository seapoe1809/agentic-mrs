/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * VERIFY20 follow-ups (2026-12-18b). Load order and layout only (same reads, same count; no clinical rule; nothing
 * written). Synthetic data only.
 *  - BUG-0141 (reopened): the dock's sheet code starts with step 1 on HTTP/1.x (High, ahead of every Low read), once
 *    step 1 has answered on HTTP/2, after the sheet on an ?open= link.
 *  - BUG-0160: a visit-summary link gets the active visit right after the strip's reads, and the sheet's own reads go
 *    `high` inside the summary's window.
 *  - BUG-0161: Finish visit reserves the Print button and the hint line; Add to queue's loading body has its content's
 *    shape (frame and sheet).
 */
import React from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { openmrsFetch, useConfig, usePatient, useSession } from '@openmrs/esm-framework';
import PatientSummary from './patient-summary/patient-summary.component';
import { openNeedsVisitEarly, openSheetReadPrefixes, stepOneReadsToStart, stripReadUrls } from './patient-summary/summary-load-phase';
import { AddToQueueFrame, DOCK_PARTS, dockPartsMayStart, startDockParts } from './patient-summary/summary-parts';
import {
  deferOtherReads,
  endDeferOtherReads,
  fetchClaimingEarly,
  holdLowReadsUntil,
  preferHighReads,
  readFetchInit,
  resetEarlyForTests,
} from './resources/early-fetch';
import * as resource from './resources/patient-summary.resource';
import { EndVisitSheet, FinishHint } from './components/visit-sheets.component';
import { AddToQueueSheet } from './queue/queue.component';
import { ADD_TO_QUEUE_GUESS, addToQueueShape } from './queue/add-to-queue-skeleton.component';
import { fixtureQueues } from './design-gallery/wire-gallery';
import { loading, ok } from './design-gallery/fixtures';
import { PATIENT_UUID, fakePatient, testConfig, tracked } from './test-utils/fixtures';
import { renderInApp } from './test-utils/render';

jest.mock('./resources/patient-summary.resource', () => {
  const actual = jest.requireActual('./resources/patient-summary.resource');
  const out = { ...actual };
  for (const h of ['useAllergies', 'useCriticalResults', 'usePatientFlags', 'useActiveMedications', 'useLatestVitals', 'useConditions', 'useActiveVisit']) {
    out[h] = jest.fn(actual[h]);
  }
  return out;
});
jest.mock('./shell/screen-loading.component', () => ({
  ...jest.requireActual('./shell/screen-loading.component'),
  prefetchChartScreens: jest.fn(() => true),
}));
const mocked = resource as jest.Mocked<typeof resource>;
const fetchMock = openmrsFetch as jest.Mock;
const flush = () => act(async () => undefined);

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({ data: { results: [] } });
  resetEarlyForTests();
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('BUG-0141: when the dock sheet code starts', () => {
  it('dockPartsMayStart: HTTP/1.x once the strip has answered (BUG-0190); HTTP/2 after step 1; ?open= only after the sheet and step 1', () => {
    const at = (multiplexed: boolean, stepOneAnswered: boolean, openLink = false, sheetPending = false) =>
      dockPartsMayStart({ multiplexed, stepOneAnswered, stripAnswered: true, stepOneInFlight: stepOneAnswered ? 0 : 6, openLink, sheetPending });
    expect(at(false, false)).toBe(true);
    expect(at(true, false)).toBe(false);
    expect(at(true, true)).toBe(true);
    expect(at(false, true, true, true)).toBe(false);
    expect(at(false, false, true, false)).toBe(false);
    expect(at(true, true, true, false)).toBe(true);
  });

  it('startDockParts preloads every dock part; offline or Data Saver: nothing', () => {
    const spies = DOCK_PARTS.map((p) => jest.spyOn(p, 'preload').mockResolvedValue(undefined as never));
    expect(startDockParts()).toBe(true);
    spies.forEach((s) => expect(s).toHaveBeenCalledTimes(1));
    spies.forEach((s) => s.mockClear());
    const nav = navigator as Navigator & { connection?: { saveData?: boolean } };
    Object.defineProperty(nav, 'connection', { value: { saveData: true }, configurable: true });
    expect(startDockParts()).toBe(false);
    Object.defineProperty(nav, 'connection', { value: undefined, configurable: true });
    jest.spyOn(nav, 'onLine', 'get').mockReturnValue(false);
    expect(startDockParts()).toBe(false);
    spies.forEach((s) => expect(s).not.toHaveBeenCalled());
  });

  describe('in the summary (hooks mocked, step 1 still loading)', () => {
    beforeEach(() => {
      (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { display: 'admin' } });
      (useConfig as jest.Mock).mockReturnValue(testConfig());
      (usePatient as jest.Mock).mockReturnValue({ patient: fakePatient, isLoading: false, error: null, patientUuid: PATIENT_UUID });
      mocked.useAllergies.mockReturnValue(tracked({ data: [] as never }));
      mocked.useCriticalResults.mockReturnValue(tracked({ data: [] }));
      mocked.usePatientFlags.mockReturnValue(tracked({ isLoading: true }));
      mocked.useActiveMedications.mockReturnValue(tracked({ data: { active: [], everRecorded: false } as never }));
      mocked.useLatestVitals.mockReturnValue(tracked({ isLoading: true }));
      mocked.useConditions.mockReturnValue(tracked({ isLoading: true }));
      mocked.useActiveVisit.mockReturnValue(tracked({ isLoading: true }));
    });
    const view = (route = `/patient/${PATIENT_UUID}/summary`) => (
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <MemoryRouter initialEntries={[route]}>
          <PatientSummary patientUuid={PATIENT_UUID} />
        </MemoryRouter>
      </SWRConfig>
    );
    // jsdom has no navigation timing: the page's protocol as a Resource Timing navigation entry
    const perf = performance as unknown as { getEntriesByType?: unknown };
    const had = perf.getEntriesByType;
    const protocol = (p: string) => {
      perf.getEntriesByType = jest.fn(() => [{ nextHopProtocol: p }]);
    };
    afterEach(() => {
      perf.getEntriesByType = had;
    });

    it('HTTP/1.1: the dock code is asked for once the strip has answered, while the rest of step 1 is still loading', async () => {
      protocol('http/1.1');
      const spies = DOCK_PARTS.map((p) => jest.spyOn(p, 'preload').mockReturnValue(new Promise(() => undefined)));
      render(view());
      await flush();
      spies.forEach((s) => expect(s).toHaveBeenCalled());
    });

    it('HTTP/2: not before step 1 has answered; then at once (before step 3)', async () => {
      protocol('h2');
      const spies = DOCK_PARTS.map((p) => jest.spyOn(p, 'preload').mockReturnValue(new Promise(() => undefined)));
      const v = render(view());
      await flush();
      spies.forEach((s) => expect(s).not.toHaveBeenCalled());
      mocked.usePatientFlags.mockReturnValue(tracked({ data: [] }));
      mocked.useLatestVitals.mockReturnValue(tracked({ data: { latest: {}, history: {} } as never }));
      mocked.useConditions.mockReturnValue(tracked({ data: { active: [], everRecorded: false } as never }));
      mocked.useActiveVisit.mockReturnValue(tracked({ data: null }));
      v.rerender(view());
      await waitFor(() => spies.forEach((s) => expect(s).toHaveBeenCalled()));
    });

    it('?open=visit-summary on HTTP/1.1: not while the sheet is pending', async () => {
      protocol('http/1.1');
      const spies = DOCK_PARTS.map((p) => jest.spyOn(p, 'preload').mockReturnValue(new Promise(() => undefined)));
      render(view(`/patient/${PATIENT_UUID}/summary?open=visit-summary`));
      await flush();
      spies.forEach((s) => expect(s).not.toHaveBeenCalled());
    });
  });
});

describe('BUG-0160: a visit-summary link: visit early, the sheet reads high', () => {
  const cfg = testConfig();

  it('visitEarly: the active visit right after the strip reads (acks), never ahead of one; default order unchanged', () => {
    const uuid = 'p-0160';
    const plain = stepOneReadsToStart(uuid, cfg, () => true);
    const early = stepOneReadsToStart(uuid, cfg, () => true, { visitEarly: true });
    const visit = resource.activeVisitUrl(uuid);
    expect([...early].sort()).toEqual([...plain].sort());
    const strip = stripReadUrls(uuid, cfg);
    const lastStrip = Math.max(...strip.map((u) => early.indexOf(u)));
    expect(early.indexOf(visit)).toBe(lastStrip + 1);
    expect(plain.indexOf(visit)).toBeGreaterThan(plain.indexOf(resource.patientFlagsUrl(uuid)));
    // the visit already cached: not sent, nothing else moves
    const warm = stepOneReadsToStart(uuid, cfg, (k) => k !== visit, { visitEarly: true });
    expect(warm).toEqual(plain.filter((u) => u !== visit));
  });

  it('openNeedsVisitEarly / openSheetReadPrefixes', () => {
    expect(['visit-summary', 'discharge-summary', 'admit', null].map(openNeedsVisitEarly)).toEqual([true, true, false, false]);
    expect(openSheetReadPrefixes('v-1', 'pr-1')).toEqual(['/ws/rest/v1/visit/v-1?', '/ws/rest/v1/provider/pr-1?']);
    expect(openSheetReadPrefixes(undefined, undefined)).toEqual([]);
  });

  it('preferHighReads: inside the owner window those URLs go high (and skip the HTTP/2 gate); others low; cleared with the window', async () => {
    deferOtherReads('p1', Infinity);
    preferHighReads('p1', ['/ws/rest/v1/visit/v-1?']);
    expect(readFetchInit('/ws/rest/v1/visit/v-1?v=full')).toEqual({ priority: 'high' });
    expect(readFetchInit('/ws/rest/v1/visit/v-2?v=full')).toEqual({ priority: 'low' });
    holdLowReadsUntil('p1', [new Promise(() => undefined)], 60000, true);
    void fetchClaimingEarly('/ws/rest/v1/visit/v-1?v=full');
    void fetchClaimingEarly('/ws/rest/v1/obs?patient=p1');
    await flush();
    expect(fetchMock.mock.calls.map(([u]) => u)).toEqual(['/ws/rest/v1/visit/v-1?v=full']);
    expect(fetchMock.mock.calls[0][1]).toEqual({ priority: 'high' });
    // another patient's window: not applied
    deferOtherReads('p2', Infinity);
    expect(readFetchInit('/ws/rest/v1/visit/v-1?v=full')).toEqual({ priority: 'low' });
    endDeferOtherReads('p2');
    deferOtherReads('p1', Infinity);
    preferHighReads('p1', ['/ws/rest/v1/visit/v-1?']);
    endDeferOtherReads('p1');
    deferOtherReads('p1', Infinity);
    expect(readFetchInit('/ws/rest/v1/visit/v-1?v=full')).toEqual({ priority: 'low' });
  });

  it('summary?open=visit-summary: step 1 sends the visit after the strip; once it answers the sheet reads are high', async () => {
    (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { display: 'admin' }, currentProvider: { uuid: 'pr-1' } });
    (useConfig as jest.Mock).mockReturnValue(testConfig());
    (usePatient as jest.Mock).mockReturnValue({ patient: fakePatient, isLoading: false, error: null, patientUuid: PATIENT_UUID });
    ['useAllergies', 'useCriticalResults', 'usePatientFlags', 'useActiveMedications', 'useLatestVitals', 'useConditions'].forEach((h) =>
      (mocked[h as keyof typeof mocked] as jest.Mock).mockImplementation(jest.requireActual('./resources/patient-summary.resource')[h]),
    );
    mocked.useActiveVisit.mockReturnValue(tracked({ data: { uuid: 'v-0160', type: 'OPD', started: '2026-12-18T08:00:00Z' } as never }));
    renderInApp(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 2000 }}>
        <Routes>
          <Route path="/patient/:patientUuid/summary" element={<PatientSummary patientUuid={PATIENT_UUID} />} />
        </Routes>
      </SWRConfig>,
      `/patient/${PATIENT_UUID}/summary?open=visit-summary`,
    );
    await flush();
    const sent = fetchMock.mock.calls.map(([u]) => String(u));
    const visitAt = sent.indexOf(resource.activeVisitUrl(PATIENT_UUID));
    expect(visitAt).toBeGreaterThan(-1);
    expect(visitAt).toBeLessThan(sent.indexOf(resource.patientFlagsUrl(PATIENT_UUID)));
    expect(readFetchInit('/ws/rest/v1/visit/v-0160?v=custom:(uuid)')).toEqual({ priority: 'high' });
    expect(readFetchInit('/ws/rest/v1/provider/pr-1?v=custom:(person)')).toEqual({ priority: 'high' });
  });
});

describe('BUG-0161: sheets keep their height', () => {
  it('FinishHint: the space is always there; the reminder or "All done" only when known', () => {
    const v = renderInApp(<FinishHint show={null} />);
    expect(screen.getByTestId('finish-hint')).toBeInTheDocument();
    expect(screen.queryByTestId('finish-skip')).not.toBeInTheDocument();
    expect(screen.queryByTestId('finish-all-done')).not.toBeInTheDocument();
    v.rerender(<FinishHint show="skip" />);
    expect(screen.getByTestId('finish-skip')).toBeVisible();
    v.rerender(<FinishHint show="done" />);
    expect(screen.getByTestId('finish-all-done')).toHaveTextContent('All done. You can finish the visit.');
    expect(screen.queryByTestId('finish-skip')).not.toBeInTheDocument();
  });

  it('Finish visit: while the checklist is checking, the hint row and a disabled Print visit summary are already there', async () => {
    fetchMock.mockReturnValue(new Promise(() => undefined));
    renderInApp(
      <Routes>
        <Route
          path="/patient/:patientUuid/summary"
          element={<EndVisitSheet open onClose={jest.fn()} visit={{ uuid: 'v1', type: 'OPD', started: '2026-12-18T08:00:00Z' } as never} patientName="Asha Example" online onEnd={jest.fn()} />}
        />
      </Routes>,
      '/patient/fx-0001/summary',
    );
    const sheet = screen.getByRole('dialog', { name: 'Finish visit' });
    expect(within(sheet).getByTestId('finish-note')).toHaveTextContent('Checking…');
    expect(within(sheet).getByTestId('finish-hint')).toBeInTheDocument();
    const wait = within(sheet).queryByTestId('finish-visit-summary-wait');
    // the lazy button may already be here in a fast test run; either way the slot is in place from the first frame
    if (wait) {
      expect(wait).toBeDisabled();
      expect(wait).toHaveTextContent('Print visit summary');
    }
    expect(within(sheet).getByTestId('finish-visit-summary')).toBeInTheDocument();
  });

  it('addToQueueShape: the rows the sheet will show (default queue first), else the guess', () => {
    expect(addToQueueShape(undefined, undefined)).toEqual(ADD_TO_QUEUE_GUESS);
    const two = [fixtureQueues[0], { ...fixtureQueues[1], priorities: fixtureQueues[1].priorities.slice(0, 1) }];
    expect(addToQueueShape(two, 4, fixtureQueues[1].uuid)).toEqual({ queueRows: 2, priorities: 1, visitTypeRows: 4 });
    expect(addToQueueShape(two, 0)).toEqual({ queueRows: 2, priorities: fixtureQueues[0].priorities.length, visitTypeRows: 2 });
  });

  it('Add to queue frame: Queue rows, Priority row, and without a visit the visit note and Visit type rows', () => {
    const v = renderInApp(<AddToQueueFrame patientName="Asha" hasVisit shape={{ queueRows: 3, priorities: 2, visitTypeRows: 2 }} onClose={jest.fn()} />);
    const body = screen.getByTestId('sheet-skeleton');
    expect(body).toHaveTextContent('Queue');
    expect(body).toHaveTextContent('Priority');
    expect(within(body).getByTestId('choice-skeleton').children).toHaveLength(3);
    expect(within(body).getByTestId('segmented-skeleton').firstElementChild?.children).toHaveLength(2);
    // BUG-0161 (2026-12-18d): the shape is latched per opening, so a new opening (not a re-render) shows the new one
    v.unmount();
    renderInApp(<AddToQueueFrame patientName="Asha" hasVisit={false} locationName="OPD Block A" shape={{ queueRows: 1, priorities: 0, visitTypeRows: 2 }} onClose={jest.fn()} />);
    const b2 = screen.getByTestId('sheet-skeleton');
    expect(b2).not.toHaveTextContent('Priority');
    expect(b2).toHaveTextContent('No active visit. A visit starts now at OPD Block A');
    expect(within(b2).getAllByTestId('choice-skeleton').map((e) => e.children.length)).toEqual([1, 2]);
  });

  it('Add to queue sheet: loading has the same shape; with the queues the Priority row is there in the same render', () => {
    const props = {
      open: true,
      onClose: jest.fn(),
      hasVisit: true,
      visitTypes: ok([]),
      waitingNames: ['Waiting'],
      locationName: 'OPD Block A',
      online: true,
      onAdd: jest.fn(),
    };
    const v = renderInApp(<AddToQueueSheet {...props} queues={loading()} />);
    const dialog = screen.getByRole('dialog', { name: 'Add to queue' });
    expect(within(dialog).getByTestId('choice-skeleton').children).toHaveLength(ADD_TO_QUEUE_GUESS.queueRows);
    expect(within(dialog).getByTestId('segmented-skeleton')).toBeInTheDocument();
    v.unmount();
    renderInApp(<AddToQueueSheet {...props} queues={ok(fixtureQueues)} />);
    expect(screen.queryByTestId('choice-skeleton')).not.toBeInTheDocument();
    const real = screen.getByRole('dialog', { name: 'Add to queue' });
    expect(within(real).getByRole('radio', { name: 'Triage' })).toHaveAttribute('aria-checked', 'true');
    expect(within(real).getByRole('radiogroup', { name: 'Priority' })).toBeInTheDocument();
  });
});
