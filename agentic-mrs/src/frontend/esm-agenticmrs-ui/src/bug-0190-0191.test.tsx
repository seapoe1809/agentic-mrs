/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * VERIFY22 follow-ups (2026-12-18d). Load order and layout only (same reads, same count; no clinical rule; nothing
 * written). Synthetic data only.
 *  - BUG-0190: on HTTP/1.x the dock's sheet code is asked for only once the strip's reads have answered (allergies and
 *    the critical results never wait behind code chunks), and every step-1 read still out has a connection.
 *  - BUG-0160: an `?open=visit-summary` link on HTTP/1.x holds the rest of step 1 and the low reads until the sheet has
 *    sent its own reads; the slots under the sheet show in order and the cap does not show a loading slot.
 *  - BUG-0191 / BUG-0161: a sheet opened before its options keeps one height for that opening.
 */
import React, { useEffect } from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { openmrsFetch, useConfig, usePatient, useSession } from '@openmrs/esm-framework';
import PatientSummary from './patient-summary/patient-summary.component';
import {
  BELOW_SLOTS,
  type BelowSlot,
  HOLD_BELOW_MAX_MS,
  SHEET_FIRST_MAX_MS,
  releaseSheetFirst,
  sheetFirstHeld,
  startStepOne,
  stripReadUrls,
  useBelowStripSlots,
} from './patient-summary/summary-load-phase';
import { AddToQueueFrame, DOCK_PARTS, HTTP1_CONNECTIONS, dockPartsMayStart } from './patient-summary/summary-parts';
import { deferOtherReads, endDeferOtherReads, fetchClaimingEarly, lowReadsHeld, resetEarlyForTests } from './resources/early-fetch';
import * as resource from './resources/patient-summary.resource';
import { conditionListUrl } from './resources/conditions.resource';
import { patientQueueEntriesUrl } from './resources/queue.resource';
import { Sheet, SheetSkeleton } from './kit/overlays.component';
import { StartVisitSheet } from './components/visit-sheets.component';
import { AddToQueueSheet } from './queue/queue.component';
import { SendToQueueSheet } from './queue/send-to-queue.component';
import { fixtureQueues } from './design-gallery/wire-gallery';
import { loading, ok } from './design-gallery/fixtures';
import { PATIENT_UUID, fakePatient, testConfig } from './test-utils/fixtures';
import { renderInApp } from './test-utils/render';

jest.mock('./shell/screen-loading.component', () => ({
  ...jest.requireActual('./shell/screen-loading.component'),
  prefetchChartScreens: jest.fn(() => true),
}));
const fetchMock = openmrsFetch as jest.Mock;
const flush = () => act(async () => undefined);
const EMPTY = { data: { results: [] } };

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(EMPTY);
  resetEarlyForTests();
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

// jsdom has no navigation timing: the page's protocol as a navigation entry
const perf = performance as unknown as { getEntriesByType?: unknown };
const hadEntries = perf.getEntriesByType;
const protocol = (p: string) => {
  perf.getEntriesByType = jest.fn(() => [{ nextHopProtocol: p }]);
};
afterEach(() => {
  perf.getEntriesByType = hadEntries;
});

/** openmrsFetch answers only when the test says so (per URL, every call of it). */
function controlledFetch() {
  const waiting = new Map<string, Array<(v: unknown) => void>>();
  fetchMock.mockImplementation(
    (url: string) =>
      new Promise((res) => {
        const u = String(url);
        waiting.set(u, [...(waiting.get(u) ?? []), res]);
      }),
  );
  return {
    sent: () => fetchMock.mock.calls.map(([u]) => String(u)),
    answer: async (url: string, value: unknown = EMPTY) => {
      const r = waiting.get(url) ?? [];
      waiting.delete(url);
      await act(async () => r.forEach((f) => f(value)));
    },
  };
}

describe('BUG-0190: on HTTP/1.x the strip reads answer before any dock chunk is asked for', () => {
  const base = { multiplexed: false, stepOneAnswered: false, stripAnswered: true, stepOneInFlight: 6, openLink: false, sheetPending: false };

  it('dockPartsMayStart: HTTP/1.x needs the strip answered and at most HTTP1_CONNECTIONS step-1 reads out', () => {
    expect(HTTP1_CONNECTIONS).toBe(6);
    expect(dockPartsMayStart(base)).toBe(true);
    expect(dockPartsMayStart({ ...base, stripAnswered: false })).toBe(false);
    expect(dockPartsMayStart({ ...base, stripAnswered: false, stepOneInFlight: 1 })).toBe(false);
    expect(dockPartsMayStart({ ...base, stepOneInFlight: 7 })).toBe(false);
    // step 1 answered, or a hung read past step 2's fallback: always
    expect(dockPartsMayStart({ ...base, stripAnswered: false, stepOneInFlight: 12, stepOneAnswered: true })).toBe(true);
    expect(dockPartsMayStart({ ...base, stripAnswered: false, stepOneInFlight: 12, fallback: true })).toBe(true);
    // HTTP/2 unchanged: only once step 1 has answered
    expect(dockPartsMayStart({ ...base, multiplexed: true, stepOneInFlight: 1 })).toBe(false);
    expect(dockPartsMayStart({ ...base, multiplexed: true, stepOneAnswered: true })).toBe(true);
    // ?open=: only once the sheet is on screen and step 1 has answered (or the late fallback)
    expect(dockPartsMayStart({ ...base, openLink: true, stepOneInFlight: 0 })).toBe(false);
    expect(dockPartsMayStart({ ...base, openLink: true, stepOneAnswered: true, sheetPending: true })).toBe(false);
    expect(dockPartsMayStart({ ...base, openLink: true, stepOneAnswered: true })).toBe(true);
    expect(dockPartsMayStart({ ...base, openLink: true, fallback: true })).toBe(true);
  });

  describe('in the summary (real hooks, reads answered one by one)', () => {
    beforeEach(() => {
      (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { display: 'admin' } });
      (useConfig as jest.Mock).mockReturnValue(testConfig());
      (usePatient as jest.Mock).mockReturnValue({ patient: fakePatient, isLoading: false, error: null, patientUuid: PATIENT_UUID });
    });
    const view = (route = `/patient/${PATIENT_UUID}/summary`) => (
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <MemoryRouter initialEntries={[route]}>
          <PatientSummary patientUuid={PATIENT_UUID} />
        </MemoryRouter>
      </SWRConfig>
    );

    it('HTTP/1.1: no dock chunk while any strip read is out; asked for once the last one answers (rest of step 1 still out)', async () => {
      protocol('http/1.1');
      const net = controlledFetch();
      const order: Array<string> = [];
      DOCK_PARTS.forEach((p) =>
        jest.spyOn(p, 'preload').mockImplementation(() => {
          order.push('dock-chunk');
          return new Promise(() => undefined);
        }),
      );
      render(view());
      await flush();
      const strip = stripReadUrls(PATIENT_UUID, testConfig());
      // step 1 went out (strip first), no chunk yet
      strip.forEach((u) => expect(net.sent()).toContain(u));
      expect(order).toEqual([]);
      // every strip read but allergies answers: still no chunk
      for (const u of strip.filter((x) => x !== resource.allergiesUrl(PATIENT_UUID))) {
        await net.answer(u);
        order.push(`answered ${u}`);
      }
      await flush();
      expect(order.includes('dock-chunk')).toBe(false);
      // allergies answer: now the chunks (vitals, problems, visit, queue still out)
      order.push('allergies answer');
      await net.answer(resource.allergiesUrl(PATIENT_UUID));
      await waitFor(() => expect(order).toContain('dock-chunk'));
      expect(order.indexOf('dock-chunk')).toBeGreaterThan(order.indexOf('allergies answer'));
      expect(net.sent()).toContain(resource.latestVitalsUrl(PATIENT_UUID, testConfig().vitals));
    });

    it('HTTP/2: the strip alone is not enough (unchanged: after step 1)', async () => {
      protocol('h2');
      const net = controlledFetch();
      const spies = DOCK_PARTS.map((p) => jest.spyOn(p, 'preload').mockReturnValue(new Promise(() => undefined)));
      render(view());
      await flush();
      for (const u of stripReadUrls(PATIENT_UUID, testConfig())) {
        await net.answer(u);
      }
      await flush();
      spies.forEach((s) => expect(s).not.toHaveBeenCalled());
    });
  });
});

describe('BUG-0160: an ?open= visit summary on HTTP/1.x: the sheet reads first, slots in order under the sheet', () => {
  const cfg = testConfig();
  const uuid = 'p-0160d';
  // the rest of step 1: vitals, problems, the dock's queue read
  const held = [resource.latestVitalsUrl(uuid, cfg.vitals), conditionListUrl(uuid), patientQueueEntriesUrl(uuid)];

  it('HTTP/1.1 + visitEarly: strip, flags and visit at once; vitals / problems / queue / extra after releaseSheetFirst', async () => {
    startStepOne(uuid, cfg, () => true, ['/ws/fhir2/R4/Observation?patient=x&code=tiles'], { visitEarly: true, multiplexed: false });
    await flush();
    const first = fetchMock.mock.calls.map(([u]) => String(u));
    stripReadUrls(uuid, cfg).forEach((u) => expect(first).toContain(u));
    expect(first).toContain(resource.patientFlagsUrl(uuid));
    expect(first).toContain(resource.activeVisitUrl(uuid));
    held.forEach((u) => expect(first).not.toContain(u));
    expect(first).not.toContain('/ws/fhir2/R4/Observation?patient=x&code=tiles');
    expect(sheetFirstHeld(uuid)).toBe(true);
    // the summary's low reads wait too
    deferOtherReads(uuid, Infinity);
    expect(lowReadsHeld()).toBe(true);
    void fetchClaimingEarly('/ws/rest/v1/programenrollment?patient=p-0160d');
    await flush();
    expect(fetchMock.mock.calls.map(([u]) => String(u))).not.toContain('/ws/rest/v1/programenrollment?patient=p-0160d');
    // the sheet has sent its reads: everything held goes out (same URLs, once each)
    releaseSheetFirst(uuid);
    await flush();
    const after = fetchMock.mock.calls.map(([u]) => String(u));
    held.forEach((u) => expect(after).toContain(u));
    expect(after).toContain('/ws/fhir2/R4/Observation?patient=x&code=tiles');
    expect(after).toContain('/ws/rest/v1/programenrollment?patient=p-0160d');
    expect(new Set(after).size).toBe(after.length);
    expect(sheetFirstHeld()).toBe(false);
    endDeferOtherReads(uuid);
  });

  it('at most SHEET_FIRST_MAX_MS; HTTP/2 or no visitEarly: nothing held', async () => {
    jest.useFakeTimers();
    startStepOne(uuid, cfg, () => true, [], { visitEarly: true, multiplexed: false });
    expect(sheetFirstHeld(uuid)).toBe(true);
    await act(async () => {
      jest.advanceTimersByTime(SHEET_FIRST_MAX_MS);
    });
    expect(sheetFirstHeld()).toBe(false);
    resetEarlyForTests();
    fetchMock.mockClear();
    startStepOne('p-h2', cfg, () => true, [], { visitEarly: true, multiplexed: true });
    expect(sheetFirstHeld()).toBe(false);
    startStepOne('p-plain', cfg, () => true, [], { multiplexed: false });
    expect(sheetFirstHeld()).toBe(false);
    await act(async () => {
      jest.advanceTimersByTime(1000);
    });
    expect(fetchMock.mock.calls.map(([u]) => String(u))).toContain(resource.latestVitalsUrl('p-plain', cfg.vitals));
  });

  function Slots({ ready, all, paused, onN }: { ready: Record<BelowSlot, boolean>; all: boolean | BelowSlot; paused: boolean; onN: (n: number) => void }) {
    const n = useBelowStripSlots('p-slots', ready, all, paused);
    useEffect(() => {
      onN(n);
    });
    return null;
  }

  it('useBelowStripSlots: capPaused (sheet open) keeps a loading slot hidden past the cap; closing the sheet applies it', async () => {
    jest.useFakeTimers();
    let n = -1;
    const ready = { meds: true, vitals: false, lists: true, rest: false };
    const v = render(<Slots ready={ready} all={false} paused onN={(x) => (n = x)} />);
    expect(n).toBe(1);
    await act(async () => {
      jest.advanceTimersByTime(HOLD_BELOW_MAX_MS + 10);
    });
    expect(n).toBe(1);
    v.rerender(<Slots ready={{ ...ready, vitals: true }} all={false} paused onN={(x) => (n = x)} />);
    expect(n).toBe(3);
    v.rerender(<Slots ready={{ ...ready, vitals: true }} all={false} paused={false} onN={(x) => (n = x)} />);
    expect(n).toBe(BELOW_SLOTS.length);
  });
});

describe('BUG-0191 / BUG-0161: a sheet opened before its options keeps one height', () => {
  let mounts = 0;
  function Counted() {
    useEffect(() => {
      mounts += 1;
    }, []);
    return <p>body</p>;
  }
  beforeEach(() => {
    mounts = 0;
  });

  it('Sheet ready=false at open: held (data-held); the body is drawn anew once when it arrives; the hold stays for this opening', () => {
    const props = { open: true, onClose: jest.fn(), title: 'Start a visit?', footer: <button type="button">Start visit</button> };
    const v = render(
      <Sheet {...props} ready={false}>
        <Counted />
      </Sheet>,
    );
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAttribute('data-held', 'true');
    expect(mounts).toBe(1);
    v.rerender(
      <Sheet {...props} ready>
        <Counted />
      </Sheet>,
    );
    expect(screen.getByRole('dialog')).toHaveAttribute('data-held', 'true');
    expect(mounts).toBe(2);
    v.rerender(
      <Sheet {...props} ready>
        <Counted />
      </Sheet>,
    );
    expect(mounts).toBe(2);
    // a new opening with the content already there: not held
    v.rerender(
      <Sheet {...props} open={false} ready>
        <Counted />
      </Sheet>,
    );
    v.rerender(
      <Sheet {...props} ready>
        <Counted />
      </Sheet>,
    );
    expect(screen.getByRole('dialog')).not.toHaveAttribute('data-held');
  });

  it('a real sheet replacing a held placeholder in the same commit keeps the height; one replacing a plain one does not', () => {
    const Swap = ({ real, hold }: { real: boolean; hold: boolean }) =>
      real ? (
        <Sheet open onClose={jest.fn()} title="Send to another queue">
          <p>real</p>
        </Sheet>
      ) : (
        <SheetSkeleton onClose={jest.fn()} title="Send to another queue" label="Loading the queues" hold={hold} />
      );
    const v = render(<Swap real={false} hold />);
    expect(screen.getByRole('dialog')).toHaveAttribute('data-held', 'true');
    v.rerender(<Swap real hold />);
    expect(screen.getByRole('dialog')).toHaveAttribute('data-held', 'true');
    v.unmount();
    const w = render(<Swap real={false} hold={false} />);
    expect(screen.getByRole('dialog')).not.toHaveAttribute('data-held');
    w.rerender(<Swap real hold={false} />);
    expect(screen.getByRole('dialog')).not.toHaveAttribute('data-held');
  });

  it('Start visit / Send to / Add to queue: held when opened before their data, natural when it is there', () => {
    const sv = { open: true, onClose: jest.fn(), patientName: 'Asha Example', locationName: 'OPD Block A', online: true, onStart: jest.fn() };
    const a = renderInApp(<StartVisitSheet {...sv} visitTypes={loading()} />);
    expect(screen.getByRole('dialog', { name: 'Start a visit?' })).toHaveAttribute('data-held', 'true');
    a.unmount();
    const b = renderInApp(<StartVisitSheet {...sv} visitTypes={ok([{ uuid: 'vt1', name: 'OPD' }] as never)} />);
    expect(screen.getByRole('dialog', { name: 'Start a visit?' })).not.toHaveAttribute('data-held');
    b.unmount();

    const st = { open: true, onClose: jest.fn(), entry: undefined, waitingNames: ['Waiting'], online: true, onSend: jest.fn() };
    const c = renderInApp(<SendToQueueSheet {...st} queues={loading()} />);
    expect(screen.getByRole('dialog', { name: 'Send to another queue' })).toHaveAttribute('data-held', 'true');
    c.unmount();
    const d = renderInApp(<SendToQueueSheet {...st} queues={ok(fixtureQueues)} />);
    expect(screen.getByRole('dialog', { name: 'Send to another queue' })).not.toHaveAttribute('data-held');
    d.unmount();

    const aq = { open: true, onClose: jest.fn(), waitingNames: ['Waiting'], locationName: 'OPD Block A', online: true, onAdd: jest.fn() };
    const e = renderInApp(<AddToQueueSheet {...aq} hasVisit={false} queues={ok(fixtureQueues)} visitTypes={loading()} />);
    expect(screen.getByRole('dialog', { name: 'Add to queue' })).toHaveAttribute('data-held', 'true');
    e.unmount();
    renderInApp(<AddToQueueSheet {...aq} hasVisit queues={ok(fixtureQueues)} visitTypes={loading()} />);
    expect(screen.getByRole('dialog', { name: 'Add to queue' })).not.toHaveAttribute('data-held');
  });

  it('Add to queue frame: held, and its shape is the one it opened with (the queue list landing adds no rows)', () => {
    const Host = ({ rows }: { rows: number }) => (
      <MemoryRouter>
        <AddToQueueFrame patientName="Asha" hasVisit shape={{ queueRows: rows, priorities: 3, visitTypeRows: 2 }} onClose={jest.fn()} />
      </MemoryRouter>
    );
    const v = render(<Host rows={2} />);
    expect(screen.getByRole('dialog', { name: 'Add to queue' })).toHaveAttribute('data-held', 'true');
    v.rerender(<Host rows={5} />);
    expect(within(screen.getByTestId('sheet-skeleton')).getByTestId('choice-skeleton').children).toHaveLength(2);
  });
});
