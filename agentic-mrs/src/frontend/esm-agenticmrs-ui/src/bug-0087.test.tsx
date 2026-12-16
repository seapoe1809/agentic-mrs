/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// BUG-0087: on a slow line the summary's safety strip moved down when the banner's visit / problems / queue lines arrived,
// and the dock's primary changed from "Record allergies" to "Finish visit" in the same spot. Layout (pixels) is for
// ui-tester (tests/e2e/specs/ui-tester-verify5.spec.ts); here: DOM order, the dock skeleton, labels that never change
// in place while the reads answer one by one, and the tap guard after a later change. Synthetic data only.
import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { openmrsFetch, useConfig, usePatient, useSession } from '@openmrs/esm-framework';
import PatientSummary from './patient-summary/patient-summary.component';
import ActionDock, { DOCK_SETTLE_MS } from './components/action-dock.component';
import * as resource from './resources/patient-summary.resource';
import { PATIENT_UUID, fakePatient, testConfig, tracked } from './test-utils/fixtures';
import { findDockButton, renderInApp } from './test-utils/render';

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
const mocked = resource as jest.Mocked<typeof resource>;
const VISIT = { uuid: 'v', type: 'Facility Visit', started: '2026-12-16T03:30:00Z' };

/** The summary inside a router; `rerender(summary())` keeps its state (same tree) while the mocked hooks answer. */
const summary = () => (
  <MemoryRouter initialEntries={[`/patient/${PATIENT_UUID}/summary`]}>
    <PatientSummary patientUuid={PATIENT_UUID} />
  </MemoryRouter>
);

/** A reply the test sends later (one per URL pattern). */
function deferred() {
  let resolve!: (v: unknown) => void;
  const promise = new Promise((r) => (resolve = r));
  return { promise, resolve };
}

/** Primary (last) dock button label each time the DOM changes; null while there is no button. */
function watchPrimary() {
  const seen: Array<string | null> = [];
  const sample = () => {
    const group = document.querySelector('[data-testid="action-dock"]');
    const buttons = group ? group.querySelectorAll('button') : [];
    const label = buttons.length ? (buttons[buttons.length - 1].textContent ?? '') : null;
    if (seen[seen.length - 1] !== label) {
      seen.push(label);
    }
  };
  const mo = new MutationObserver(sample);
  mo.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
  return {
    painted: () => {
      sample();
      return seen.filter((l): l is string => l !== null);
    },
    stop: () => mo.disconnect(),
  };
}

beforeEach(() => {
  fetchMock.mockReset();
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { display: 'admin' } });
  (useConfig as jest.Mock).mockReturnValue(testConfig());
  (usePatient as jest.Mock).mockReturnValue({ patient: fakePatient, isLoading: false, error: null, patientUuid: PATIENT_UUID });
  mocked.useCriticalResults.mockReturnValue(tracked({ data: [] }));
  mocked.usePatientFlags.mockReturnValue(tracked({ data: [] }));
  mocked.useActiveMedications.mockReturnValue(tracked({ data: { active: [{ id: 'm', name: 'Drug A', highAlert: false }], everRecorded: true } as never }));
  mocked.useLatestVitals.mockReturnValue(tracked({ data: { latest: {}, history: {} } as never }));
});

describe('BUG-0087: the summary dock never changes its primary in place while the reads answer', () => {
  it('staggered replies (allergies, then status, conditions, visit, queue): skeleton dock, then one primary that stays', async () => {
    // cold start: allergies, conditions and the visit still on the wire; allergy status and queue entries over fetch
    mocked.useAllergies.mockReturnValue(tracked({ isLoading: true }));
    mocked.useConditions.mockReturnValue(tracked({ isLoading: true }));
    mocked.useActiveVisit.mockReturnValue(tracked({ isLoading: true }));
    const status = deferred();
    const queue = deferred();
    fetchMock.mockImplementation((url: string) => {
      if (url.includes('allergyStatus')) {
        return status.promise;
      }
      if (url.includes('/queue-entry?')) {
        return queue.promise;
      }
      return Promise.resolve({ data: { results: [] } });
    });
    const watch = watchPrimary();
    const view = render(summary());
    const rerender = () => view.rerender(summary());

    // a skeleton dock (same height, no buttons) while the facts load
    expect(screen.getByRole('status', { name: 'Loading visit actions…' })).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Visit actions' })).not.toBeInTheDocument();
    // the safety placeholder has the rows of a typical strip (allergies, critical results, flags)
    const skeleton = within(screen.getByRole('region', { name: 'Safety alerts' })).getByTestId('section-skeleton');
    expect(skeleton.children).toHaveLength(3);

    // 1. allergies answer (none listed) and their status ("unknown" = not recorded): the old dock showed
    //    "Record allergies" as the primary here
    mocked.useAllergies.mockReturnValue(tracked({ data: [] }));
    rerender();
    await act(async () => status.resolve({ data: { allergyStatus: 'Unknown' } }));
    expect(await screen.findByText('Allergies not recorded')).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Visit actions' })).not.toBeInTheDocument();
    expect(screen.getByRole('status', { name: 'Loading visit actions…' })).toBeInTheDocument();

    // 2. conditions answer: the Problems line goes UNDER the safety strip (nothing above the strip grows)
    mocked.useConditions.mockReturnValue(tracked({ data: { active: [{ id: 'c', name: 'Hypertension' }], everRecorded: true } as never }));
    rerender();
    const strip = screen.getByRole('region', { name: 'Safety alerts' });
    const problems = await screen.findByTestId('header-problems');
    expect(strip.compareDocumentPosition(problems) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // 3. the visit answers (the old dock flipped to "Finish visit" here); still the skeleton: the queue read is pending
    mocked.useActiveVisit.mockReturnValue(tracked({ data: VISIT as never }));
    rerender();
    const visitLine = await screen.findByText(/Facility Visit · started/);
    expect(strip.compareDocumentPosition(visitLine) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // the identity card above the strip holds only identity
    const card = screen.getByRole('heading', { level: 2, name: 'Asha Example' }).closest('div[class]')!.parentElement!;
    expect(card).not.toHaveTextContent(/Facility Visit|Problems/);
    await waitFor(() => expect(fetchMock.mock.calls.some(([u]) => String(u).includes('/queue-entry?'))).toBe(true));
    expect(screen.queryByRole('group', { name: 'Visit actions' })).not.toBeInTheDocument();

    // 4. the queue answers (not queued): the dock paints once, complete
    await act(async () => queue.resolve({ data: { results: [] } }));
    const dock = await screen.findByRole('group', { name: 'Visit actions' });
    expect(within(dock).getAllByRole('button').map((b) => b.textContent)).toEqual(['Record allergies', 'Finish visit', 'Add to queue']);
    expect(screen.queryByRole('status', { name: 'Loading visit actions…' })).not.toBeInTheDocument();

    // from first paint to complete data the primary label never changed
    expect(watch.painted()).toEqual(['Add to queue']);
    watch.stop();
  });

  it('deceased: no skeleton and no dock (nothing can apply)', () => {
    (usePatient as jest.Mock).mockReturnValue({ patient: { ...fakePatient, deceasedBoolean: true }, isLoading: false, error: null, patientUuid: PATIENT_UUID });
    mocked.useAllergies.mockReturnValue(tracked({ data: [] }));
    mocked.useConditions.mockReturnValue(tracked({ data: { active: [], everRecorded: true } as never }));
    mocked.useActiveVisit.mockReturnValue(tracked({ isLoading: true }));
    fetchMock.mockReturnValue(new Promise(() => undefined));
    renderInApp(<PatientSummary patientUuid={PATIENT_UUID} />, `/patient/${PATIENT_UUID}/summary`);
    expect(screen.queryByRole('status', { name: 'Loading visit actions…' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('action-dock')).not.toBeInTheDocument();
  });

  it('a later change (visit started elsewhere): taps on the new buttons are ignored for the settle time, then work', async () => {
    mocked.useAllergies.mockReturnValue(tracked({ data: [{ id: 'a', allergen: 'Penicillin', reactions: [], severity: 'severe', highCriticality: false }] as never }));
    mocked.useConditions.mockReturnValue(tracked({ data: { active: [], everRecorded: true } as never }));
    mocked.useActiveVisit.mockReturnValue(tracked({ data: null }));
    fetchMock.mockResolvedValue({ data: { results: [] } });
    const view = render(summary());
    await findDockButton('Start visit');
    // the visit starts (another phone, or the sheet): Start visit -> Add to queue in the primary spot
    mocked.useActiveVisit.mockReturnValue(tracked({ data: VISIT as never }));
    view.rerender(summary());
    const dock = screen.getByRole('group', { name: 'Visit actions' });
    const addToQueue = within(dock).getByRole('button', { name: 'Add to queue' });
    expect(dock).toHaveAttribute('data-settling', 'true');
    fireEvent.click(addToQueue); // aimed at "Start visit" a moment ago
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await userEvent.click(await findDockButton('Add to queue'));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });
});

describe('BUG-0087: ActionDock tap guard', () => {
  afterEach(() => jest.useRealTimers());

  it('loading -> buttons: taps ignored for DOCK_SETTLE_MS, then handled; same set again = no guard', () => {
    jest.useFakeTimers();
    const onStart = jest.fn();
    const onFinish = jest.fn();
    const view = render(<ActionDock label="Visit actions" loading loadingLabel="Loading visit actions…" />);
    expect(screen.getByRole('status', { name: 'Loading visit actions…' })).toBeInTheDocument();
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    const dock = (children: React.ReactNode) => view.rerender(<ActionDock label="Visit actions">{children}</ActionDock>);
    dock([
      <button key="start" type="button" onClick={onStart}>
        Start visit
      </button>,
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Start visit' }));
    expect(onStart).not.toHaveBeenCalled();
    act(() => {
      jest.advanceTimersByTime(DOCK_SETTLE_MS + 10);
    });
    expect(screen.getByTestId('action-dock')).not.toHaveAttribute('data-settling');
    fireEvent.click(screen.getByRole('button', { name: 'Start visit' }));
    expect(onStart).toHaveBeenCalledTimes(1);
    // a re-render with the same actions does not arm the guard
    dock([
      <button key="start" type="button" onClick={onStart}>
        Start visit
      </button>,
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Start visit' }));
    expect(onStart).toHaveBeenCalledTimes(2);
    // a different primary in the same spot arms it again
    dock([
      <button key="finish" type="button" onClick={onFinish}>
        Finish visit
      </button>,
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Finish visit' }));
    expect(onFinish).not.toHaveBeenCalled();
    act(() => {
      jest.advanceTimersByTime(DOCK_SETTLE_MS + 10);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Finish visit' }));
    expect(onFinish).toHaveBeenCalledTimes(1);
  });
});
