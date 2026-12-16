/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * TASK-0056 part 2: the summary's tap-only parts load on first use. The frame (same head and footer as the sheet)
 * shows at once on a tap, a failed download says so with Try again, and the dock's sheets are fetched in idle time
 * once the summary's step 3 has started (BUG-0091/0093: a dock tap must not wait on a download). Load order only.
 */
import React, { useState } from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { openmrsFetch, useConfig, usePatient, useSession } from '@openmrs/esm-framework';
import { lazyPart } from './shell/lazy-part';
import { Sheet } from './kit/overlays.component';
import {
  DOCK_PARTS,
  LATER_PARTS_AFTER_MS,
  LazySheet,
  StartVisitFrame,
  addToQueuePart,
  bookPart,
  endVisitPart,
  prefetchSummaryParts,
  sendToPart,
  startVisitPart,
} from './patient-summary/summary-parts';
import { medReviewSheetPart } from './chart/med-review-strip.component';
import PatientSummary from './patient-summary/patient-summary.component';
import * as summaryResource from './resources/patient-summary.resource';
import { PATIENT_UUID, fakePatient, testConfig, tracked } from './test-utils/fixtures';

jest.mock('./resources/patient-summary.resource', () => ({
  ...jest.requireActual('./resources/patient-summary.resource'),
  useAllergies: jest.fn(),
  useCriticalResults: jest.fn(),
  usePatientFlags: jest.fn(),
  useActiveMedications: jest.fn(),
  useLatestVitals: jest.fn(),
  useConditions: jest.fn(),
  useActiveVisit: jest.fn(),
}));

const fetchMock = openmrsFetch as jest.Mock;
const mocked = summaryResource as jest.Mocked<typeof summaryResource>;

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({ data: { results: [] } });
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { display: 'admin' } });
  jest.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(true);
});
afterEach(() => jest.useRealTimers());

// ---------------- the lazy boundary (controlled download) ----------------

type FakeProps = { open: boolean; onClose: () => void; patientName?: string };
function FakeSheet({ open, onClose, patientName }: FakeProps) {
  return (
    <Sheet open={open} onClose={onClose} title="Start a visit?" kicker={patientName}>
      <p>real sheet body</p>
    </Sheet>
  );
}

function deferred() {
  let resolve!: () => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<{ default: React.ComponentType<FakeProps> }>((res, rej) => {
    resolve = () => res({ default: FakeSheet });
    reject = rej;
  });
  return { promise, resolve, reject };
}

function Host({ part }: { part: ReturnType<typeof lazyPart<FakeProps>> }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button onClick={() => setOpen(true)}>Start visit</button>
      <LazySheet
        part={part}
        frame={(failed) => <StartVisitFrame patientName="Asha Rao" onClose={() => setOpen(false)} failed={failed} />}
        props={{ open, onClose: () => setOpen(false), patientName: 'Asha Rao' }}
      />
    </>
  );
}

describe('LazySheet (summary-parts.tsx)', () => {
  it('nothing before the first tap; the frame at once on the tap; the real sheet replaces it when the code arrives', async () => {
    const loads: Array<ReturnType<typeof deferred>> = [];
    const part = lazyPart<FakeProps>(() => {
      const d = deferred();
      loads.push(d);
      return d.promise;
    });
    render(<Host part={part} />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(loads).toHaveLength(0); // no download until it is needed
    await userEvent.click(screen.getByRole('button', { name: 'Start visit' }));
    // the frame: same title, patient line and footer (disabled) as the real sheet, a skeleton body
    const frame = screen.getByRole('dialog', { name: 'Start a visit?' });
    expect(within(frame).getByTestId('sheet-skeleton')).toBeInTheDocument();
    expect(within(frame).getByText('Asha Rao')).toBeInTheDocument();
    expect(within(frame).getByRole('button', { name: 'Start visit' })).toBeDisabled();
    expect(within(frame).getByRole('button', { name: 'Cancel' })).toBeDisabled();
    expect(loads).toHaveLength(1);
    await act(async () => loads[0].resolve());
    const real = await screen.findByText('real sheet body');
    expect(real).toBeInTheDocument();
    expect(screen.queryByTestId('sheet-skeleton')).not.toBeInTheDocument();
    expect(part.isLoaded()).toBe(true);
  });

  it('a failed download: the same frame says so with Try again; Try again downloads again and opens the sheet', async () => {
    const loads: Array<ReturnType<typeof deferred>> = [];
    const part = lazyPart<FakeProps>(() => {
      const d = deferred();
      loads.push(d);
      return d.promise;
    });
    render(<Host part={part} />);
    await userEvent.click(screen.getByRole('button', { name: 'Start visit' }));
    await act(async () => loads[0].reject(new Error('ChunkLoadError')));
    const failed = await screen.findByTestId('sheet-failed');
    expect(failed).toHaveTextContent("This didn't open. Check your connection and try again.");
    expect(screen.getByRole('dialog', { name: 'Start a visit?' })).toBeInTheDocument();
    await userEvent.click(within(failed).getByRole('button', { name: /try again/i }));
    expect(loads).toHaveLength(2);
    expect(screen.getByTestId('sheet-skeleton')).toBeInTheDocument();
    await act(async () => loads[1].resolve());
    expect(await screen.findByText('real sheet body')).toBeInTheDocument();
  });

  it('closed before the code came: the frame goes; the next tap tries again', async () => {
    const loads: Array<ReturnType<typeof deferred>> = [];
    const part = lazyPart<FakeProps>(() => {
      const d = deferred();
      loads.push(d);
      return d.promise;
    });
    render(<Host part={part} />);
    await userEvent.click(screen.getByRole('button', { name: 'Start visit' }));
    await act(async () => loads[0].reject(new Error('offline')));
    await screen.findByTestId('sheet-failed');
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('sheet-failed')).not.toBeInTheDocument());
    await userEvent.click(screen.getByRole('button', { name: 'Start visit' }));
    expect(loads).toHaveLength(2);
    await act(async () => loads[1].resolve());
    expect(await screen.findByText('real sheet body')).toBeInTheDocument();
  });
});

// ---------------- idle prefetch ----------------

describe('prefetchSummaryParts: the dock sheets first, then booking and medicine review', () => {
  const later = [medReviewSheetPart, bookPart];
  it('dock sheets at the next idle moment, the others LATER_PARTS_AFTER_MS later; cancel stops what has not started', () => {
    jest.useFakeTimers();
    const spies = [...DOCK_PARTS, ...later].map((p) => jest.spyOn(p, 'preload').mockResolvedValue(undefined as never));
    const cancel = prefetchSummaryParts();
    expect(spies.every((s) => s.mock.calls.length === 0)).toBe(true);
    act(() => jest.advanceTimersByTime(0));
    expect(DOCK_PARTS).toEqual([startVisitPart, endVisitPart, addToQueuePart, sendToPart]);
    spies.slice(0, 4).forEach((s) => expect(s).toHaveBeenCalledTimes(1));
    spies.slice(4).forEach((s) => expect(s).not.toHaveBeenCalled());
    cancel();
    act(() => jest.advanceTimersByTime(LATER_PARTS_AFTER_MS));
    spies.slice(4).forEach((s) => expect(s).not.toHaveBeenCalled());
    const cancel2 = prefetchSummaryParts();
    act(() => jest.advanceTimersByTime(LATER_PARTS_AFTER_MS));
    spies.slice(4).forEach((s) => expect(s).toHaveBeenCalledTimes(1));
    cancel2();
    spies.forEach((s) => s.mockRestore());
  });

  it('Data Saver or offline: nothing is fetched ahead', () => {
    jest.useFakeTimers();
    const spies = DOCK_PARTS.map((p) => jest.spyOn(p, 'preload').mockResolvedValue(undefined as never));
    Object.defineProperty(navigator, 'connection', { value: { saveData: true }, configurable: true });
    prefetchSummaryParts();
    act(() => jest.advanceTimersByTime(LATER_PARTS_AFTER_MS));
    spies.forEach((s) => expect(s).not.toHaveBeenCalled());
    Object.defineProperty(navigator, 'connection', { value: undefined, configurable: true });
    jest.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false);
    prefetchSummaryParts();
    act(() => jest.advanceTimersByTime(LATER_PARTS_AFTER_MS));
    spies.forEach((s) => expect(s).not.toHaveBeenCalled());
    spies.forEach((s) => s.mockRestore());
  });
});

// ---------------- in the summary ----------------

describe('patient summary: dock sheets fetched after step 3, not before', () => {
  beforeEach(() => {
    (useConfig as jest.Mock).mockReturnValue(testConfig());
    (usePatient as jest.Mock).mockReturnValue({ patient: fakePatient, isLoading: false, error: null, patientUuid: PATIENT_UUID });
    mocked.useCriticalResults.mockReturnValue(tracked({ data: [] }));
    mocked.usePatientFlags.mockReturnValue(tracked({ data: [] }));
    mocked.useActiveMedications.mockReturnValue(tracked({ data: { active: [], everRecorded: true } }));
    mocked.useLatestVitals.mockReturnValue(tracked({ data: { latest: {}, history: {} } }));
    mocked.useConditions.mockReturnValue(tracked({ data: { active: [], everRecorded: true } }));
    mocked.useActiveVisit.mockReturnValue(tracked({ data: null }));
  });
  const renderSummary = () =>
    render(
      <MemoryRouter initialEntries={[`/patient/${PATIENT_UUID}/summary`]}>
        <PatientSummary patientUuid={PATIENT_UUID} />
      </MemoryRouter>,
    );

  it('while the safety reads are still out (step 1), no sheet code is fetched', async () => {
    mocked.useAllergies.mockReturnValue(tracked({ isLoading: true }));
    const spy = jest.spyOn(startVisitPart, 'preload');
    renderSummary();
    await act(() => new Promise((r) => setTimeout(r, 300)));
    expect(spy).not.toHaveBeenCalled();
    expect(startVisitPart.isLoaded()).toBe(false);
    spy.mockRestore();
  });

  it('once step 3 has started, the dock sheets load without a tap; Start visit then opens the real sheet at once', async () => {
    mocked.useAllergies.mockReturnValue(tracked({ data: [] }));
    renderSummary();
    await waitFor(() => DOCK_PARTS.forEach((p) => expect(p.isLoaded()).toBe(true)), { timeout: 5000 });
    const dock = await screen.findByRole('group', { name: 'Visit actions' });
    await waitFor(() => expect(screen.getByTestId('action-dock')).not.toHaveAttribute('data-settling'), { timeout: 2000 });
    await userEvent.click(within(dock).getByRole('button', { name: 'Start visit' }));
    // already loaded: the real sheet, no frame in between
    expect(screen.getByRole('dialog', { name: 'Start a visit?' })).toBeInTheDocument();
    expect(screen.queryByTestId('sheet-skeleton')).not.toBeInTheDocument();
  });
});
