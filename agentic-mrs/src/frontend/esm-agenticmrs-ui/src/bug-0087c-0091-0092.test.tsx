/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// BUG-0087 round 3: medicines are safety information; the round-2 hold made them wait ~2.1 s (adults) / ~3.9 s
// (children, guardian read) on slow 3G for vitals, problems, the visit, programs, episodes and the guardian. Now what is
// under the strip shows slot by slot, top to bottom: medicines as soon as the strip is decided and their read answered.
// BUG-0091: the dock leaves its skeleton after DOCK_MAX_MS with the buttons whose facts are known. BUG-0092: a deep link
// shows everything at once when it is all ready, and only then scrolls to its target. Pixels and CLS: ui-tester.
// Synthetic data only.
import React from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { openmrsFetch, useConfig, usePatient, useSession } from '@openmrs/esm-framework';
import PatientSummary, { DOCK_MAX_MS } from './patient-summary/patient-summary.component';
import { BELOW_SLOTS, slotsToShow } from './patient-summary/summary-load-phase';
import * as resource from './resources/patient-summary.resource';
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
const mocked = resource as jest.Mocked<typeof resource>;
const ALLERGIES = [{ id: 'a1', allergen: 'Penicillin', reactions: ['Rash'], severity: 'severe', highCriticality: false }];
const MEDS = { data: { active: [{ id: 'm', name: 'Drug A', highAlert: false }], everRecorded: true } as never };
const VITALS = { data: { latest: {}, history: {} } as never };
const CONDITIONS = { data: { active: [{ id: 'c', name: 'Hypertension' }], everRecorded: true } as never };
const child = { ...fakePatient, birthDate: '2019-05-02' };

const summary = (route = `/patient/${PATIENT_UUID}/summary`) => (
  <MemoryRouter initialEntries={[route]}>
    <PatientSummary patientUuid={PATIENT_UUID} />
  </MemoryRouter>
);
const slot = (name: string) => screen.getByTestId(`summary-slot-${name}`);
const held = (name: string) => slot(name).getAttribute('data-held') === 'true';
const dockSkeleton = () => screen.queryByRole('status', { name: 'Loading visit actions…' });
const dockLabels = () => {
  const dock = screen.queryByRole('group', { name: 'Visit actions' });
  return dock ? within(dock).queryAllByRole('button').map((b) => b.textContent) : [];
};

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({ data: { results: [] } });
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { display: 'admin' } });
  (useConfig as jest.Mock).mockReturnValue(testConfig());
  (usePatient as jest.Mock).mockReturnValue({ patient: fakePatient, isLoading: false, error: null, patientUuid: PATIENT_UUID });
  mocked.useAllergies.mockReturnValue(tracked({ data: ALLERGIES as never }));
  mocked.useCriticalResults.mockReturnValue(tracked({ data: [] }));
  mocked.usePatientFlags.mockReturnValue(tracked({ data: [] }));
  mocked.useActiveMedications.mockReturnValue(tracked(MEDS));
  mocked.useLatestVitals.mockReturnValue(tracked(VITALS));
  mocked.useConditions.mockReturnValue(tracked(CONDITIONS));
  mocked.useActiveVisit.mockReturnValue(tracked({ data: null }));
});

afterEach(() => jest.useRealTimers());

describe('BUG-0087 round 3: release criteria (slots, top to bottom)', () => {
  it('slotsToShow: the ready ones in order; a deep link all or none', () => {
    const r = (meds: boolean, vitals: boolean, lists: boolean, rest: boolean) => ({ meds, vitals, lists, rest });
    expect(BELOW_SLOTS).toEqual(['meds', 'vitals', 'lists', 'rest']);
    expect(slotsToShow(r(false, true, true, true), false)).toBe(0);
    expect(slotsToShow(r(true, false, true, true), false)).toBe(1);
    expect(slotsToShow(r(true, true, false, true), false)).toBe(2);
    expect(slotsToShow(r(true, true, true, false), false)).toBe(3);
    expect(slotsToShow(r(true, true, true, true), false)).toBe(4);
    expect(slotsToShow(r(true, true, true, false), true)).toBe(0);
    expect(slotsToShow(r(true, true, true, true), true)).toBe(4);
  });

  it("medicines show when the strip is decided and their read answered: not after vitals, problems, the visit, flags or a child's guardian", async () => {
    (usePatient as jest.Mock).mockReturnValue({ patient: child, isLoading: false, error: null, patientUuid: PATIENT_UUID });
    mocked.usePatientFlags.mockReturnValue(tracked({ isLoading: true }));
    mocked.useLatestVitals.mockReturnValue(tracked({ isLoading: true }));
    mocked.useConditions.mockReturnValue(tracked({ isLoading: true }));
    mocked.useActiveVisit.mockReturnValue(tracked({ isLoading: true }));
    let answerGuardian!: (v: unknown) => void;
    fetchMock.mockImplementation((url: string) =>
      url.includes('/relationship?person=') ? new Promise((r) => (answerGuardian = r)) : Promise.resolve({ data: { results: [] } }),
    );
    const view = render(summary());
    // the first render already has the medicines: no wait for anything below them
    expect(held('meds')).toBe(false);
    expect(within(slot('meds')).getByText('Drug A')).toBeInTheDocument();
    expect(held('vitals')).toBe(true);
    expect(held('lists')).toBe(true);
    expect(held('rest')).toBe(true);
    expect(slot('rest')).toContainElement(screen.getByTestId('summary-context'));
    // one note, under the medicines, outside every slot (it appears in place of the next slot)
    const note = screen.getByTestId('summary-below-loading');
    expect(note).toHaveTextContent('Loading vitals and problems…');
    expect(slot('meds').compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(note.compareDocumentPosition(slot('vitals')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    BELOW_SLOTS.forEach((s) => expect(slot(s)).not.toContainElement(note));

    // vitals answer -> vitals; problems still loading -> labs + problems held
    mocked.useLatestVitals.mockReturnValue(tracked(VITALS));
    view.rerender(summary());
    await waitFor(() => expect(held('vitals')).toBe(false));
    expect(held('lists')).toBe(true);
    expect(screen.getByTestId('summary-below-loading')).toHaveTextContent('Loading results and problems…');
    // problems answer -> labs + problems; the context card (visit, guardian) still held: the visit is loading
    mocked.useConditions.mockReturnValue(tracked(CONDITIONS));
    view.rerender(summary());
    await waitFor(() => expect(held('lists')).toBe(false));
    expect(held('rest')).toBe(true);
    // the visit answers; the guardian read has not: the context card waits for it (it would push what is under it)
    // (flags too: they were still loading when the medicines showed, so their row stays, now "No patient flags")
    mocked.useActiveVisit.mockReturnValue(tracked({ data: null }));
    mocked.usePatientFlags.mockReturnValue(tracked({ data: [] }));
    view.rerender(summary());
    expect(screen.getByTestId('flags-none')).toHaveTextContent('No patient flags');
    await act(async () => undefined);
    expect(held('rest')).toBe(true);
    expect(held('meds')).toBe(false);
    await act(async () => answerGuardian({ data: { results: [] } }));
    await waitFor(() => expect(held('rest')).toBe(false));
    expect(screen.queryByTestId('summary-below-loading')).not.toBeInTheDocument();
  });

  it('a slot never shows above one still held (vitals ready, medicines not: nothing shows)', async () => {
    mocked.useActiveMedications.mockReturnValue(tracked({ isLoading: true }));
    render(summary());
    await act(async () => undefined);
    BELOW_SLOTS.forEach((s) => expect(held(s)).toBe(true));
    expect(screen.getByTestId('summary-below-loading')).toHaveTextContent('Loading medicines, vitals and problems…');
  });

  it('medicines wait while the strip is not decided (allergies or their status loading)', () => {
    mocked.useAllergies.mockReturnValue(tracked({ isLoading: true }));
    render(summary());
    expect(held('meds')).toBe(true);
  });

  it('flags that answered before anything showed: no extra flags row', async () => {
    render(summary());
    await waitFor(() => expect(held('meds')).toBe(false));
    expect(screen.queryByTestId('flags-none')).not.toBeInTheDocument();
    expect(screen.queryByTestId('flags-loading')).not.toBeInTheDocument();
  });
});

describe('BUG-0091: the dock never stays a skeleton', () => {
  it('medicines read hangs: after DOCK_MAX_MS the known buttons show (Start visit), Checkout only once the history answered', () => {
    jest.useFakeTimers();
    mocked.useActiveMedications.mockReturnValue(tracked({ isLoading: true }));
    const view = render(summary());
    expect(dockSkeleton()).toBeInTheDocument();
    act(() => {
      jest.advanceTimersByTime(DOCK_MAX_MS - 100);
    });
    expect(dockSkeleton()).toBeInTheDocument();
    act(() => {
      jest.advanceTimersByTime(200);
    });
    expect(dockSkeleton()).not.toBeInTheDocument();
    expect(dockLabels()).toContain('Start visit');
    expect(dockLabels()).not.toContain('Checkout');
    // the medicines answer: Checkout is added; the changed row re-arms the 500 ms tap guard
    act(() => {
      jest.advanceTimersByTime(1000);
    });
    expect(screen.getByTestId('action-dock')).not.toHaveAttribute('data-settling');
    mocked.useActiveMedications.mockReturnValue(tracked(MEDS));
    view.rerender(summary());
    expect(dockLabels()).toContain('Checkout');
    expect(dockLabels()[dockLabels().length - 1]).toBe('Start visit');
    expect(screen.getByTestId('action-dock')).toHaveAttribute('data-settling', 'true');
  });

  it('visit read hangs: no Start visit / Finish visit / Checkout after the limit (unknown precondition), no skeleton', () => {
    jest.useFakeTimers();
    mocked.useActiveVisit.mockReturnValue(tracked({ isLoading: true }));
    render(summary());
    expect(dockSkeleton()).toBeInTheDocument();
    act(() => {
      jest.advanceTimersByTime(DOCK_MAX_MS + 10);
    });
    expect(dockSkeleton()).not.toBeInTheDocument();
    expect(dockLabels()).not.toContain('Start visit');
    expect(dockLabels()).not.toContain('Finish visit');
    expect(dockLabels()).not.toContain('Checkout');
    expect(dockLabels()).not.toContain('Add to queue');
  });

  it('patient read hangs (deceased unknown): no buttons and no skeleton after the limit', () => {
    jest.useFakeTimers();
    (usePatient as jest.Mock).mockReturnValue({ patient: undefined, isLoading: true, error: null, patientUuid: PATIENT_UUID });
    render(summary());
    expect(dockSkeleton()).toBeInTheDocument();
    act(() => {
      jest.advanceTimersByTime(DOCK_MAX_MS + 10);
    });
    expect(dockSkeleton()).not.toBeInTheDocument();
    expect(dockLabels()).toEqual([]);
  });
});

describe('BUG-0092: a deep link scrolls to its target only after the content under the strip is in the layout', () => {
  const original = Element.prototype.scrollIntoView;
  afterEach(() => {
    Element.prototype.scrollIntoView = original;
  });

  // BUG-0142 (2026-12-18): a #section link holds the slots down to its own target only (then scrolls); the slots under
  // it show in order afterwards (they appear below the target, so the target does not move)
  it('#meds: scrolls to the medicines once their slot is ready; problems still loading do not hold it, they show later', async () => {
    const scrolled: Array<string> = [];
    Element.prototype.scrollIntoView = jest.fn(function (this: Element) {
      scrolled.push(this.id);
    });
    mocked.useConditions.mockReturnValue(tracked({ isLoading: true }));
    const route = `/patient/${PATIENT_UUID}/summary#meds`;
    const view = render(summary(route));
    await waitFor(() => expect(scrolled).toContain('amrs-meds'));
    expect(held('meds')).toBe(false);
    expect(held('lists')).toBe(true);
    mocked.useConditions.mockReturnValue(tracked(CONDITIONS));
    view.rerender(summary(route));
    await waitFor(() => expect(held('lists')).toBe(false));
  });

  it('#vitals: no scroll and nothing shown while the vitals are loading; medicines + vitals appear together, then scroll', async () => {
    const scrolled: Array<string> = [];
    Element.prototype.scrollIntoView = jest.fn(function (this: Element) {
      scrolled.push(this.id);
    });
    mocked.useLatestVitals.mockReturnValue(tracked({ isLoading: true }));
    const route = `/patient/${PATIENT_UUID}/summary#vitals`;
    const view = render(summary(route));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 350));
    });
    // medicines are ready, but the target (vitals) is not: nothing above it may show yet
    expect(held('meds')).toBe(true);
    expect(scrolled).toEqual([]);
    mocked.useLatestVitals.mockReturnValue(tracked(VITALS));
    view.rerender(summary(route));
    await waitFor(() => expect(scrolled).toContain('amrs-vitals'));
    expect(held('meds')).toBe(false);
    expect(held('vitals')).toBe(false);
  });
});
