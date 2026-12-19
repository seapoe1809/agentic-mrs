/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { openmrsFetch, useConfig, usePatient, useSession } from '@openmrs/esm-framework';
import { AddToQueueSheet } from './queue/queue.component';
import AfterVitals from './queue/after-vitals.component';
import { EndVisitSheet, reviewedThisVisit } from './components/visit-sheets.component';
import { MedReviewStrip } from './chart/med-review-strip.component';
import { mapVisitSummary, patientLines, useSummaryWords } from './chart/visit-summary.component';
import { executeAction, priorityWord, type ExecDeps } from './assistant/executors';
import { cleanAction, type AssistAction } from './assistant/contract';
import { queueNamed } from './resources/queue.resource';
import { enrollmentsUrl, useCarePlans, useEpisodes } from './resources/episodes.resource';
import { patientEnrolmentsUrl, usePatientEnrolments } from './resources/programs.resource';
import { ok } from './design-gallery/fixtures';
import { fixtureQueueEntries, fixtureQueues } from './design-gallery/wire-gallery';
import { renderInApp } from './test-utils/render';
import { PATIENT_UUID, testConfig } from './test-utils/fixtures';

// Regression tests for BUG-0054..0057 + TASK-0041 handoffs (Finish visit links, shared enrolment read). Synthetic data.
const fetchMock = openmrsFetch as jest.Mock;
beforeEach(() => {
  fetchMock.mockReset();
  (useConfig as jest.Mock).mockReturnValue(testConfig());
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { uuid: 'u-doc', display: 'doc' }, sessionLocation: { uuid: 'loc-a', display: 'OPD' } });
});

describe('BUG-0054: assistant "Add to Consultation (urgent)" prefills Add to queue', () => {
  it('the card passes its queue and priority words to the summary (nothing written)', async () => {
    const navigate = jest.fn();
    const deps = { navigate, searchPatients: jest.fn(async () => []), context: { screen: 'summary', patientUuid: PATIENT_UUID }, t: (_k: string, d: string) => d } as unknown as ExecDeps;
    const a = cleanAction({ tool: 'add_to_queue', args: { queue: 'Consultation', priority: 'urgent', patientUuid: PATIENT_UUID }, confirm: 'review' }) as AssistAction;
    await executeAction(a, deps);
    expect(navigate.mock.calls[0][0]).toBe(`/patient/${PATIENT_UUID}/summary`);
    expect(JSON.stringify(navigate.mock.calls[0][1])).toContain('"sheet":"addToQueue","queueAdd":{"queue":"Consultation","priority":"urgent"}');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('priority words: urgent / emergency / not urgent; anything else = the sheet default', () => {
    expect(['Urgent', 'emergency', 'Not Urgent', 'routine', 'soon', undefined].map(priorityWord)).toEqual(['urgent', 'emergency', 'normal', 'normal', undefined, undefined]);
    expect(queueNamed('consult', fixtureQueues)?.uuid).toBe('q-consult');
    expect(queueNamed('pharmacy', fixtureQueues)).toBeUndefined();
  });

  const sheet = (assist?: { queue?: string; priority?: 'normal' | 'urgent' | 'emergency' }, onAdd = jest.fn(() => Promise.resolve())) => (
    <AddToQueueSheet
      open
      onClose={jest.fn()}
      queues={ok(fixtureQueues)}
      hasVisit
      visitTypes={ok([])}
      locationName="OPD Block A"
      waitingNames={['Waiting']}
      online
      onAdd={onAdd}
      assist={assist}
    />
  );

  it('opens on Consultation + Urgent; the Add tap is still the only write', async () => {
    const onAdd = jest.fn(() => Promise.resolve());
    renderInApp(sheet({ queue: 'Consultation', priority: 'urgent' }, onAdd));
    const dialog = screen.getByRole('dialog', { name: 'Add to queue' });
    await waitFor(() => expect(within(dialog).getByRole('radio', { name: 'Consultation' })).toHaveAttribute('aria-checked', 'true'));
    expect(within(dialog).getByRole('radio', { name: 'Urgent' })).toHaveAttribute('aria-checked', 'true');
    expect(onAdd).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add to queue' }));
    expect(onAdd).toHaveBeenCalledWith({ queue: fixtureQueues[1], priorityUuid: 'pr-u', statusUuid: 'st-wait', visitTypeUuid: undefined });
  });

  it('no proposal or an unknown queue word: the sheet keeps its own defaults (first queue, Not Urgent)', () => {
    renderInApp(sheet({ queue: 'Pharmacy' }));
    const dialog = screen.getByRole('dialog', { name: 'Add to queue' });
    expect(within(dialog).getByRole('radio', { name: 'Triage' })).toHaveAttribute('aria-checked', 'true');
    expect(within(dialog).getByRole('radio', { name: 'Not Urgent' })).toHaveAttribute('aria-checked', 'true');
  });
});

describe('BUG-0055: "Next patient" keeps its place after Send', () => {
  const entry = { ...fixtureQueueEntries(new Date('2026-12-10T10:00:00Z'))[4], uuid: 'qe-5', queueUuid: 'q-triage', queue: 'Triage', patient: { uuid: 'fx-0005', name: 'Lena Fixture' } };
  const queuesRest = { results: fixtureQueues.map((q) => ({ uuid: q.uuid, display: q.name, allowedStatuses: q.statuses.map((s) => ({ uuid: s.uuid, display: s.name })), allowedPriorities: q.priorities.map((p) => ({ uuid: p.uuid, display: p.name })) })) };
  it('left slot = Next patient before and after the patient has moved on', async () => {
    (useConfig as jest.Mock).mockReturnValue({ ...testConfig(), queue: { defaultQueueUuid: '', handOff: { 'q-triage': 'q-consult' }, urgentPriorityNames: ['Urgent'] } });
    let moved = false;
    fetchMock.mockImplementation((url: string, o?: { method?: string }) => {
      if (o?.method === 'POST') {
        moved = true;
        return Promise.resolve({ data: { uuid: 'qe-new' } });
      }
      if (url.includes('/queue-entry?')) {
        const q = moved ? { uuid: 'q-consult', display: 'Consultation' } : { uuid: 'q-triage', display: 'Triage' };
        return Promise.resolve({ data: { results: [{ uuid: moved ? 'qe-new' : 'qe-5', status: { uuid: 'st-wait', display: 'Waiting' }, priority: { display: 'Urgent' }, queue: q, patient: { uuid: 'fx-0005', display: 'Lena Fixture' } }] } });
      }
      if (url.includes('/queue?')) {
        return Promise.resolve({ data: queuesRest });
      }
      return Promise.resolve({ data: { results: [] } });
    });
    renderInApp(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <AfterVitals patientUuid="fx-0005" entry={entry} critical={[]} savedAt={new Date()} />
      </SWRConfig>,
      '/patient/fx-0005/vitals',
    );
    const send = await screen.findByRole('button', { name: 'Send to Consultation' });
    const bar = () => (screen.getByTestId('next-patient').parentElement as HTMLElement).querySelectorAll('button');
    expect([...bar()].map((b) => b.textContent)).toEqual(['Next patient', 'Send to Consultation']);
    await waitFor(() => expect(send).toBeEnabled());
    await userEvent.click(send);
    await screen.findByTestId('after-vitals-summary');
    expect([...bar()].map((b) => b.textContent)).toEqual(['Next patient', 'Open summary']);
    await userEvent.click(bar()[0]);
    expect(screen.getByTestId('location')).toHaveTextContent('/queue');
  });
});

describe('BUG-0056: visit summary uses short lab names, units after the value, one BP value', () => {
  const visit = {
    uuid: 'v',
    startDatetime: '2026-09-10T15:00:00.000+0000',
    encounters: [
      {
        uuid: 'e1',
        encounterType: { display: 'Lab Results' },
        obs: [
          { concept: { uuid: '159644AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', display: 'Glycosylated hemoglobin A measurement', units: '%' }, value: 7.4, interpretation: 'HIGH' },
          { concept: { uuid: '790AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', display: 'Serum creatinine (umol/L)', units: 'umol/L' }, value: 118, interpretation: 'HIGH' },
        ],
      },
      {
        uuid: 'e2',
        encounterType: { display: 'Vitals' },
        obs: [
          { concept: { uuid: 'wt', display: 'Weight (kg)', units: 'kg' }, value: 79.5, interpretation: 'NORMAL' },
          { concept: { uuid: 'dbp', display: 'Diastolic blood pressure', units: 'mmHg' }, value: 88, interpretation: 'HIGH' },
          { concept: { uuid: 'sbp', display: 'Systolic blood pressure', units: 'mmHg' }, value: 138, interpretation: 'HIGH' },
        ],
      },
    ],
  };
  it('patient part: "HbA1c 7.4 %, high; Serum creatinine 118 µmol/L, high"; vitals: one blood pressure line', () => {
    const doc = mapVisitSummary(visit, {
      labNames: { '159644AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA': 'HbA1c' },
      bloodPressure: { systolic: 'sbp', diastolic: 'dbp', name: 'Blood pressure' },
    });
    const { result } = renderHook(() => useSummaryWords());
    const lines = patientLines(doc, { clinic: 'Clinic' }, result.current);
    expect(lines).toContain('Results to know about: HbA1c 7.4 %, high; Serum creatinine 118 µmol/L, high.');
    expect(doc.vitals.map((v) => v.name)).toEqual(['Weight', 'Blood pressure']);
    expect(doc.vitals[1]).toEqual({ name: 'Blood pressure', value: '138/88', unit: 'mmHg', flag: 'high' });
  });
});

describe('BUG-0057: the summary review control sits in the Medicines head (no block under the list)', () => {
  it('head variant: one "Review" button named with the stamp; no stamp paragraph', async () => {
    (usePatient as jest.Mock).mockReturnValue({ patient: { id: PATIENT_UUID }, isLoading: false, error: null });
    fetchMock.mockImplementation((url: string) => {
      if (url.includes('/agenticmrs/medreview')) {
        return Promise.resolve({ data: { results: [] } });
      }
      if (url.includes('/visit?')) {
        return Promise.resolve({ data: { results: [{ uuid: 'v1', visitType: { display: 'OPD' }, startDatetime: '2026-12-10T09:00:00.000+0000' }] } });
      }
      return Promise.resolve({ data: { results: [] } });
    });
    renderInApp(
      <SWRConfig value={{ provider: () => new Map() }}>
        <MedReviewStrip variant="head" patientUuid={PATIENT_UUID} />
      </SWRConfig>,
    );
    const btn = await screen.findByTestId('med-review-head');
    expect(btn).toHaveTextContent(/^Review$/);
    expect(btn).toHaveAccessibleName('Medicines not reviewed yet. Review medicines');
    expect(screen.getByTestId('med-review-strip').tagName).toBe('SPAN');
  });
});

describe('TASK-0041 #7 handoffs: Finish visit links the visit summary and the medicine review', () => {
  it('reviewedThisVisit: by visit uuid, else saved after the visit start', () => {
    expect(reviewedThisVisit({ visitUuid: 'v1', dateReviewed: '2026-01-01T00:00:00.000+0000' }, { uuid: 'v1' })).toBe(true);
    expect(reviewedThisVisit({ visitUuid: 'v0', dateReviewed: '2026-12-10T10:00:00.000+0000' }, { uuid: 'v1', started: '2026-12-10T09:00:00Z' })).toBe(false);
    expect(reviewedThisVisit({ dateReviewed: '2026-12-10T10:00:00.000+0000' }, { started: '2026-12-10T09:00:00Z' })).toBe(true);
    expect(reviewedThisVisit({ dateReviewed: '2026-12-09T10:00:00.000+0000' }, { started: '2026-12-10T09:00:00Z' })).toBe(false);
    expect(reviewedThisVisit(null, { uuid: 'v1' })).toBe(false);
  });

  it('sheet shows "Medicines reviewed" (Not yet + Review link) and "Print visit summary"; nothing written', async () => {
    fetchMock.mockImplementation((url: string) => {
      if (url.includes('/agenticmrs/medreview')) {
        return Promise.resolve({ data: { results: [] } });
      }
      return Promise.resolve({ data: { results: [], encounters: [] } });
    });
    renderInApp(
      <SWRConfig value={{ provider: () => new Map() }}>
        <Routes>
          <Route
            path="/patient/:patientUuid/summary"
            element={<EndVisitSheet open onClose={jest.fn()} visit={{ uuid: 'v1', type: 'OPD', started: '2026-12-10T09:00:00Z' } as never} patientName="Asha Example" online onEnd={jest.fn()} />}
          />
        </Routes>
      </SWRConfig>,
      '/patient/fx-0001/summary',
    );
    const sheet = screen.getByRole('dialog', { name: 'Finish visit' });
    await waitFor(() => expect(within(sheet).getByTestId('finish-medreview')).toHaveTextContent('Not yet'));
    expect(within(sheet).getByRole('button', { name: 'Review: Medicines reviewed' })).toBeInTheDocument();
    expect(await within(sheet).findByRole('button', { name: 'Print visit summary' })).toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([u, o]) => o?.method === 'POST' && !String(u).includes('/appointments/search'))).toBe(false);
  });

  it('no review API on the server (404): the line is not shown', async () => {
    fetchMock.mockImplementation((url: string) =>
      url.includes('/agenticmrs/medreview') ? Promise.reject(Object.assign(new Error('404'), { response: { status: 404 } })) : Promise.resolve({ data: { results: [], encounters: [] } }),
    );
    renderInApp(
      <SWRConfig value={{ provider: () => new Map() }}>
        <Routes>
          <Route path="/patient/:patientUuid/summary" element={<EndVisitSheet open onClose={jest.fn()} visit={{ uuid: 'v1', type: 'OPD' } as never} online onEnd={jest.fn()} />} />
        </Routes>
      </SWRConfig>,
      '/patient/fx-0001/summary',
    );
    await waitFor(() => expect(fetchMock.mock.calls.some(([u]) => String(u).includes('/agenticmrs/medreview'))).toBe(true));
    await waitFor(() => expect(screen.queryByTestId('finish-medreview')).not.toBeInTheDocument());
  });
});

describe('TASK-0041 #17 perf: one enrolment read for Programs, Episodes and Care plans', () => {
  it('same SWR key; three hooks -> one GET', async () => {
    expect(enrollmentsUrl(PATIENT_UUID)).toBe(patientEnrolmentsUrl(PATIENT_UUID));
    const cfg = { episodeProgramUuid: 'prog-ep', episodeTitleAttributeTypeUuid: 'at-title', carePlanProgramUuids: ['prog-gen'] };
    fetchMock.mockResolvedValue({
      data: {
        results: [
          { uuid: 'e1', program: { uuid: 'prog-ep', name: 'Episode of care', display: 'Episode of care', allWorkflows: [] }, dateEnrolled: '2026-12-01T00:00:00.000+0000', attributes: [{ attributeType: { uuid: 'at-title' }, value: 'Chest pain' }], states: [] },
          { uuid: 'e2', program: { uuid: 'prog-ncd', name: 'NCD', display: 'NCD', allWorkflows: [] }, dateEnrolled: '2024-01-01T00:00:00.000+0000', states: [] },
        ],
      },
    });
    const wrapper = ({ children }: { children: React.ReactNode }) => <SWRConfig value={{ provider: () => new Map() }}>{children}</SWRConfig>;
    const { result } = renderHook(() => ({ p: usePatientEnrolments(PATIENT_UUID), e: useEpisodes(PATIENT_UUID, cfg), c: useCarePlans(PATIENT_UUID, cfg) }), { wrapper });
    await waitFor(() => expect(result.current.p.data).toBeDefined());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.current.e.data).toEqual([{ uuid: 'e1', title: 'Chest pain', start: '2026-12-01', end: undefined, open: true }]);
    expect(result.current.c.data).toEqual([]);
    expect(result.current.p.data?.map((x) => x.programUuid)).toEqual(['prog-ep', 'prog-ncd']);
  });
});
