/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// BUG-0093: on slow 3G the queue read answered at ~6.3 s, after the dock's 6 s fallback (BUG-0091) had painted, so the
// primary changed 0.3 s after paint ("Finish visit" -> "Send to…"). Now the queue read is a step-1 read (sent with the
// safety reads) and the dock's limit is DOCK_MAX_MS (10 s) from when its reads started. BUG-0094: `?open=` sheets get
// their code before the summary's reads, and steps 2 / 3 wait while the sheet loads. Synthetic data only.
import React from 'react';
import { act, render, screen, within } from '@testing-library/react';
import { createPortal } from 'react-dom';
import { MemoryRouter } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { openmrsFetch, useConfig, usePatient, useSession } from '@openmrs/esm-framework';
import PatientSummary, { DOCK_MAX_MS } from './patient-summary/patient-summary.component';
import { SECONDARY_AFTER_MS } from './patient-summary/summary-load-phase';
import * as sheets from './patient-summary/summary-sheets';
import * as resource from './resources/patient-summary.resource';
import { patientQueueEntriesUrl } from './resources/queue.resource';
import { resetEarlyForTests } from './resources/early-fetch';
import { ScreenFallbackShell } from './shell/screen-frame.component';
import { ScreenLoading } from './shell/screen-loading.component';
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
const VISIT = { uuid: 'v', type: 'Facility Visit', started: '2026-12-16T06:00:00Z' };
const WAITING = {
  uuid: 'qe-1',
  status: { uuid: 'st-w', display: 'Waiting' },
  priority: { uuid: 'pr-n', display: 'Not Urgent' },
  queue: { uuid: 'q-opd', display: 'Outpatient Consultation' },
  visit: { uuid: 'v' },
  patient: { uuid: PATIENT_UUID, display: 'Synthetic Patient' },
};

const fresh = (ui: React.ReactElement) => <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{ui}</SWRConfig>;
const summary = (route = `/patient/${PATIENT_UUID}/summary`) =>
  fresh(
    <MemoryRouter initialEntries={[route]}>
      <PatientSummary patientUuid={PATIENT_UUID} />
    </MemoryRouter>,
  );
const dockSkeleton = () => screen.queryByRole('status', { name: 'Loading visit actions…' });
const dockLabels = () => {
  const dock = screen.queryByRole('group', { name: 'Visit actions' });
  return dock ? within(dock).queryAllByRole('button').map((b) => b.textContent ?? '') : [];
};
const urls = () => fetchMock.mock.calls.filter(([, o]) => !o?.method || o.method === 'GET').map(([u]) => String(u));
const isStep2 = (u: string) => /\/emrapi\/inpatient\/admission|\/obs\?patient=|\/agenticmrs\/medreview|status=any&orderType=/.test(u);

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({ data: { results: [] } });
  resetEarlyForTests();
  sheets.resetSheetPreloadForTests();
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { display: 'admin' } });
  (useConfig as jest.Mock).mockReturnValue(testConfig());
  (usePatient as jest.Mock).mockReturnValue({ patient: fakePatient, isLoading: false, error: null, patientUuid: PATIENT_UUID });
  mocked.useAllergies.mockReturnValue(tracked({ data: ALLERGIES as never }));
  mocked.useCriticalResults.mockReturnValue(tracked({ data: [] }));
  mocked.usePatientFlags.mockReturnValue(tracked({ data: [] }));
  mocked.useActiveMedications.mockReturnValue(tracked(MEDS));
  mocked.useLatestVitals.mockReturnValue(tracked(VITALS));
  mocked.useConditions.mockReturnValue(tracked(CONDITIONS));
  mocked.useActiveVisit.mockReturnValue(tracked({ data: VISIT }));
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

async function advance(ms: number) {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
  // let the resolved responses reach SWR and React
  await act(async () => undefined);
}

describe('BUG-0093: the dock paints once with its final buttons when the queue read is merely slow', () => {
  it('the queue read is sent at once (step 1), not after the safety reads answer', () => {
    fetchMock.mockImplementation(() => new Promise(() => undefined));
    render(summary());
    expect(urls()).toContain(patientQueueEntriesUrl(PATIENT_UUID));
    expect(urls().filter((u) => u === patientQueueEntriesUrl(PATIENT_UUID))).toHaveLength(1);
  });

  it('staggered: queue answers at 6.3 s -> skeleton until then, then "Finish visit" + "Send to…" and no change after paint', async () => {
    jest.useFakeTimers();
    fetchMock.mockImplementation((url: string) =>
      String(url).includes('/queue-entry?')
        ? new Promise((r) => setTimeout(() => r({ data: { results: [WAITING] } }), 6300))
        : Promise.resolve({ data: { results: [] } }),
    );
    render(summary());
    const painted: Array<string> = [];
    const sample = () => {
      if (!dockSkeleton()) {
        const now = dockLabels().join(' | ');
        if (painted[painted.length - 1] !== now) {
          painted.push(now);
        }
      }
    };
    for (let t = 0; t < 12000; t += 100) {
      await advance(100);
      sample();
      if (t < 6200) {
        // BUG-0091's old 6 s fallback painted here without the queue fact
        expect(dockSkeleton()).toBeInTheDocument();
      }
    }
    // painted once, with its final buttons; the primary (last) never changed
    expect(painted).toHaveLength(1);
    expect(painted[0]).toContain('Finish visit');
    expect(painted[0]).toContain('Send to…');
    expect(dockLabels()[dockLabels().length - 1]).toBe('Send to…');
    expect(fetchMock.mock.calls.filter(([u]) => String(u).includes('/queue-entry?'))).toHaveLength(1);
  });

  it('queue read really hangs: skeleton until DOCK_MAX_MS, then the known buttons only (no Send to / Add to queue)', async () => {
    jest.useFakeTimers();
    fetchMock.mockImplementation((url: string) =>
      String(url).includes('/queue-entry?') ? new Promise(() => undefined) : Promise.resolve({ data: { results: [] } }),
    );
    render(summary());
    expect(DOCK_MAX_MS).toBeGreaterThanOrEqual(10000);
    await advance(DOCK_MAX_MS - 100);
    expect(dockSkeleton()).toBeInTheDocument();
    await advance(200);
    expect(dockSkeleton()).not.toBeInTheDocument();
    expect(dockLabels()).toContain('Finish visit');
    expect(dockLabels()).not.toContain('Send to…');
    expect(dockLabels()).not.toContain('Add to queue');
  });
});

describe('BUG-0094: an ?open= sheet gets its code before the summary reads', () => {
  const route = `/patient/${PATIENT_UUID}/summary?open=visit-summary`;

  // React.lazy keeps the first import it was given for the whole file (as for one page load in the app), so the test
  // that controls when the visit-summary chunk arrives runs first; the hung-chunk test uses the admit sheet.
  it('steps 2 and 3 wait while the sheet loads; the sheet and its own reads go first, then everything loads', async () => {
    let arrive!: () => void;
    jest.spyOn(sheets.sheetImports, 'visitSummary').mockImplementation(
      () =>
        new Promise((r) => {
          arrive = () =>
            r({
              VisitSummarySheet: () => {
                React.useEffect(() => {
                  void openmrsFetch('/sheet-own-read');
                }, []);
                // like the real Sheet (kit/overlays): portalled to <body>, so on screen even while the slot it sits in is held
                return createPortal(<div role="dialog" aria-label="Visit summary" />, document.body);
              },
            } as never);
        }),
    );
    render(summary(route));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 300));
    });
    // safety (and the dock's queue read) answered; no step-2 / step-3 read while the sheet's code is on its way
    expect(urls().some(isStep2)).toBe(false);
    expect(urls()).toContain(patientQueueEntriesUrl(PATIENT_UUID));
    await act(async () => {
      arrive();
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(screen.getByRole('dialog', { name: 'Visit summary' })).toBeInTheDocument();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 300));
    });
    const sheetRead = urls().indexOf('/sheet-own-read');
    const firstStep2 = urls().findIndex(isStep2);
    expect(sheetRead).toBeGreaterThanOrEqual(0);
    expect(firstStep2).toBeGreaterThan(sheetRead);
    // nothing asked twice
    const all = urls();
    expect(all.filter((u, i) => all.indexOf(u) !== i)).toEqual([]);
  });

  it('summary (code already here): the sheet import() is called before the first summary fetch', () => {
    const order: Array<string> = [];
    jest.spyOn(sheets.sheetImports, 'visitSummary').mockImplementation(() => {
      order.push('import');
      return new Promise(() => undefined);
    });
    fetchMock.mockImplementation((url: string) => {
      order.push(`fetch ${url}`);
      return new Promise(() => undefined);
    });
    render(summary(route));
    expect(order[0]).toBe('import');
    expect(order.filter((o) => o === 'import')).toHaveLength(1);
    expect(order.some((o) => o.startsWith('fetch '))).toBe(true);
  });

  it('loading shell (summary code still downloading): the sheet import() comes before the early safety reads', async () => {
    const order: Array<string> = [];
    jest.spyOn(sheets.sheetImports, 'visitSummary').mockImplementation(() => {
      order.push('import');
      return new Promise(() => undefined);
    });
    fetchMock.mockImplementation((url: string) => {
      order.push(`fetch ${url}`);
      return new Promise(() => undefined);
    });
    render(
      fresh(
        <MemoryRouter initialEntries={[route]}>
          <ScreenFallbackShell>
            <ScreenLoading />
          </ScreenFallbackShell>
        </MemoryRouter>,
      ),
    );
    await act(async () => undefined);
    const firstSafety = order.findIndex((o) => o.startsWith('fetch ') && !o.includes('/patient/'));
    expect(order.indexOf('import')).toBeGreaterThanOrEqual(0);
    expect(firstSafety).toBeGreaterThan(order.indexOf('import'));
  });

  it('a sheet chunk that never arrives holds steps 2 / 3 at most SECONDARY_AFTER_MS', async () => {
    jest.useFakeTimers();
    jest.spyOn(sheets.sheetImports, 'admit').mockImplementation(() => new Promise(() => undefined));
    render(summary(`/patient/${PATIENT_UUID}/summary?open=admit`));
    await advance(SECONDARY_AFTER_MS - 200);
    expect(urls().some(isStep2)).toBe(false);
    await advance(400);
    expect(urls().some(isStep2)).toBe(true);
  });
});
