/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import fs from 'fs';
import path from 'path';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { openmrsFetch, useConfig, usePatient, useSession } from '@openmrs/esm-framework';
import VitalsSection from './patient-summary/vitals-section.component';
import { testConfig } from './test-utils/fixtures';
import { TEST_FLOWSHEET } from './test-utils/flowsheet-fixture';
import { OrderText, ResultsView } from './chart/chart-lists.component';
import type { ResultItem, ResultsPages } from './resources/chart-lists.resource';
import { ImmunizationSheet } from './patient-summary/immunizations-section.component';
import {
  type ImmunizationSchedules,
  NoPerformerError,
  buildImmunizationPayload,
  cielUuid,
  saveImmunization,
  seriesStatus,
} from './resources/immunizations.resource';
import SafetyStrip from './patient-summary/safety-strip.component';
import { mapAcks, undoAcknowledgements } from './resources/results.resource';
import { undoQueueTransition } from './resources/queue.resource';
import { Sheet, ToastHost, dismissToast, showToast } from './kit/overlays.component';
import { labShortName } from './utils/units';
import { buildObjectiveFacts, recordDateTime } from './resources/clinical-note.resource';
import { BookAppointmentSheet, dayKeyForDate } from './appointments/appointments.component';
import { isoDatesInWords } from './utils/format';
import { cleanAction, type AssistAction } from './assistant/contract';
import { executeAction, type ExecDeps } from './assistant/executors';
import { ok } from './design-gallery/fixtures';
import { renderInApp } from './test-utils/render';

// Regression tests for the ui-tester's TASK-0039 review bugs BUG-0046..0053 (phone side). Synthetic data only.
const fetchMock = openmrsFetch as jest.Mock;
beforeEach(() => {
  fetchMock.mockReset();
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { display: 'admin' } });
});

const P = '00000000-0000-4000-8000-0000000000a1';
const common = {
  patientUuid: P,
  patient: { name: [{ given: ['Test'], family: 'Example' }], gender: 'female', birthDate: '1968-02-14', identifier: [{ value: 'TEST-000046' }] },
  allergies: ok([]),
  chartBasePath: '${openmrsSpaBase}patient/${patientUuid}/chart',
};
const HBA1C = '159644AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const CREAT = '790AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

describe('BUG-0046: the plain Trend button is a sibling of the Results row, never inside it', () => {
  const ago = (d: number) => new Date(Date.now() - d * 86400e3).toISOString();
  const rows: Array<ResultItem> = [4.6, 4.8, 5.0].map((v, i) => ({
    id: `h${i}`,
    conceptUuid: HBA1C,
    name: 'Glycosylated hemoglobin A measurement',
    value: String(v),
    numeric: v,
    unit: '%',
    interpretationCode: 'N',
    effective: ago(i * 90 + 1),
  }));
  it('Trend is its own button (no button in a button) and uses the short name', async () => {
    const pages: ResultsPages = { data: rows, total: 3, error: undefined, isLoading: false, loadingMore: false, hasMore: false, loadMore: jest.fn(), retry: jest.fn() };
    renderInApp(<ResultsView {...common} dashboard="results" criticalCodes={['HH', 'LL']} results={pages} labDisplayNames={{ [HBA1C]: 'HbA1c' }} />);
    const trend = screen.getByRole('button', { name: 'Show HbA1c trend' });
    expect(trend.parentElement?.closest('button')).toBeNull();
    for (const b of Array.from(document.querySelectorAll('button'))) {
      expect(b.querySelector('button')).toBeNull();
    }
    await userEvent.click(trend);
    expect(screen.getByRole('dialog', { name: 'Trend: HbA1c' })).toBeInTheDocument();
  });
});

describe('BUG-0047: no Immunization is ever sent without a Clinician performer', () => {
  const vaccines = ok([{ uuid: 'v1', display: 'Test-BCG' }]);
  it('summary Add immunization: without a provider record Save is blocked and the sheet says why', async () => {
    const onSave = jest.fn(() => Promise.resolve());
    renderInApp(<ImmunizationSheet open onClose={jest.fn()} online hasVisit hasProvider={false} vaccines={vaccines} history={[]} onSave={onSave} />);
    expect(screen.getByText(/Your account is not linked to a provider, so vaccines cannot be saved/)).toBeInTheDocument();
    const save = screen.getByRole('button', { name: /^Save/ });
    await userEvent.click(save);
    expect(onSave).not.toHaveBeenCalled();
  });
  it('the resource refuses a body without a performer (no request at all)', async () => {
    const body = buildImmunizationPayload({ patientUuid: P, visitUuid: 'vis', draft: { vaccine: { uuid: 'v1', display: 'A' }, date: '2026-12-10' } });
    await expect(saveImmunization(body)).rejects.toBeInstanceOf(NoPerformerError);
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockResolvedValueOnce({ data: {} });
    await saveImmunization(buildImmunizationPayload({ patientUuid: P, visitUuid: 'vis', providerUuid: 'prov', draft: { vaccine: { uuid: 'v1', display: 'A' }, date: '2026-12-10' } }));
    expect(fetchMock.mock.calls[0][1].body.performer[0].actor.reference).toBe('Practitioner/prov');
  });
});

describe('BUG-0048: Undo for an acknowledgement and for Send to', () => {
  const crit = [
    { id: 'o1', name: 'Serum potassium', value: '7.2', unit: 'mmol/L', interpretationCode: 'HH', effective: '2026-12-10T05:20:00Z', conceptUuid: 'c-k' },
  ];
  const strip = {
    patientUuid: P,
    chartBasePath: '/chart',
    criticalCodes: ['HH', 'LL'],
    allergies: { data: [], isLoading: false, retry: jest.fn() },
    flags: { data: [], isLoading: false, retry: jest.fn() },
  };
  it('the toast offers Undo (48 px button); Undo voids the acks this tap created', async () => {
    const onAcknowledge = jest.fn(() => Promise.resolve(['ack-1']));
    const onUndo = jest.fn(() => Promise.resolve());
    renderInApp(
      <>
        <SafetyStrip
          {...strip}
          criticalResults={{ data: crit, isLoading: false, retry: jest.fn() }}
          acks={{ data: {} }}
          onAcknowledge={onAcknowledge}
          onUndoAcknowledge={onUndo}
        />
        <ToastHost />
      </>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Acknowledge Serum potassium 7.2' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Acknowledge' }));
    const undo = await screen.findByRole('button', { name: 'Undo acknowledgement of Serum potassium' });
    expect(undo).toHaveTextContent('Undo');
    await userEvent.click(undo);
    await waitFor(() => expect(onUndo).toHaveBeenCalledWith(['ack-1']));
    expect(await screen.findByText(/Acknowledgement undone/)).toBeInTheDocument();
  });
  it('server calls: DELETE criticalresultack/<uuid> and DELETE queue-entry/transition {queueEntry}', async () => {
    fetchMock.mockResolvedValue({ data: {} });
    await undoAcknowledgements(undefined, ['a1']);
    expect(fetchMock.mock.calls[0][0]).toMatch(/\/agenticmrs\/criticalresultack\/a1\?reason=/);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: 'DELETE' });
    await undoQueueTransition('qe-new');
    expect(fetchMock.mock.calls[1][0]).toMatch(/\/queue-entry\/transition$/);
    expect(fetchMock.mock.calls[1][1]).toMatchObject({ method: 'DELETE', body: { queueEntry: 'qe-new' } });
  });
  it('an action toast stays longer and can be dismissed', () => {
    jest.useFakeTimers();
    try {
      renderInApp(<ToastHost />);
      let id = 0;
      act(() => {
        id = showToast('Sent.', 'success', undefined, { label: 'Undo', onAction: jest.fn() });
      });
      act(() => jest.advanceTimersByTime(4000));
      expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument();
      act(() => dismissToast(id));
      expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('BUG-0049: acknowledgements name the person, not the login', () => {
  it('TASK-0040: uses acknowledgedBy.person.display from the module; an older module keeps the login', () => {
    const acks = mapAcks({
      results: [
        {
          uuid: 'o1',
          acknowledgements: [
            {
              uuid: 'a',
              acknowledgedBy: { uuid: 'u1', display: 'persona-physician', person: { uuid: 'p1', display: 'Test Physician Persona' } },
              action: 'REVIEWED',
            },
          ],
        },
        { uuid: 'o2', acknowledgements: [{ uuid: 'b', acknowledgedBy: { uuid: 'u1', display: 'persona-physician' }, action: 'REVIEWED' }] },
      ],
    });
    expect(acks?.o1[0].by).toBe('Test Physician Persona');
    expect(acks?.o2[0].by).toBe('persona-physician');
  });
});

describe('BUG-0050: short lab names and display units', () => {
  it('knowledgebase short name first, else the concept name without a bracketed unit', () => {
    expect(labShortName('Glycosylated hemoglobin A measurement', HBA1C, { [HBA1C]: 'HbA1c' })).toBe('HbA1c');
    expect(labShortName('Serum creatinine (umol/L)', CREAT, {})).toBe('Serum creatinine');
    expect(labShortName('Weight (kg)')).toBe('Weight');
    expect(labShortName('Haemoglobin')).toBe('Haemoglobin');
    expect(labShortName('ALT (SGPT)')).toBe('ALT (SGPT)');
    expect(labShortName('Platelets (10^3/uL)')).toBe('Platelets');
  });
  it('note facts use the short name and µmol/L', () => {
    const facts = buildObjectiveFacts({
      labs: [
        { id: 'c', conceptUuid: CREAT, name: 'Serum creatinine (umol/L)', value: '118', unit: 'umol/L', interpretationCode: 'H', effective: '2026-12-07T10:00:00Z' },
        { id: 'h', conceptUuid: HBA1C, name: 'Glycosylated hemoglobin A measurement', value: '7.4', unit: '%', interpretationCode: 'H', effective: '2026-12-07T10:00:00Z' },
      ],
      criticalCodes: [],
      flagWord: () => 'High',
      when: recordDateTime,
      labNames: { [CREAT]: 'Serum creatinine', [HBA1C]: 'HbA1c' },
    });
    expect(facts.map((f) => f.text)).toEqual([
      'Serum creatinine 118 µmol/L (High) · 7 Dec 2026 10:00',
      'HbA1c 7.4 % (High) · 7 Dec 2026 10:00',
    ]);
  });
});

describe('BUG-0051: the assistant booking opens the sheet with the proposed date', () => {
  const now = new Date('2026-12-10T10:05:00');
  it('proposed date -> the matching chip (In 3 months), else Other date; past dates ignored', () => {
    expect(dayKeyForDate('2027-03-10', now, ['2w', '1m', '3m', '6m'])).toEqual({ day: '3m' });
    expect(dayKeyForDate('2027-02-01', now, ['3m'])).toEqual({ day: 'other', otherDate: '2027-02-01' });
    expect(dayKeyForDate('tomorrow', now, [])).toEqual({ day: 'tomorrow' });
    expect(dayKeyForDate('2026-01-01', now, [])).toBeUndefined();
  });
  it('the sheet opens on 10 Mar 2027 at the proposed time; nothing booked until Book', async () => {
    const onBook = jest.fn(() => Promise.resolve());
    renderInApp(
      <BookAppointmentSheet
        open
        onClose={jest.fn()}
        locationName="OPD"
        services={ok([{ uuid: 's1', name: 'Outpatient Department' }])}
        defaultDurationMins={15}
        online
        onBook={onBook}
        now={now}
        me={{ uuid: 'prov-me', name: 'Dr Test' }}
        initialDate="2027-03-10"
        initialTime="09:00"
      />,
    );
    const sheet = screen.getByRole('dialog', { name: 'Book appointment' });
    expect(within(sheet).getByRole('button', { name: 'In 3 months' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(sheet).getByTestId('book-date-words')).toHaveTextContent('Wednesday 10 March 2027');
    expect(within(sheet).getByLabelText('Time')).toHaveValue('09:00');
    expect(onBook).not.toHaveBeenCalled();
  });
  it('the card opens the summary with the booking draft (not the Appointments list); ISO dates read as words', async () => {
    const navigate = jest.fn();
    const deps = {
      navigate,
      searchPatients: jest.fn(async () => []),
      context: { screen: 'summary', patientUuid: P },
      t: (_k: string, d: string) => d,
    } as unknown as ExecDeps;
    const a = cleanAction({ tool: 'book_appointment', args: { date: '2027-03-10', time: '09:00', patientUuid: P }, confirm: 'review' }) as AssistAction;
    await executeAction(a, deps);
    expect(navigate.mock.calls[0][0]).toBe(`/patient/${P}/summary`);
    expect(JSON.stringify(navigate.mock.calls[0][1])).toContain('"booking":{"date":"2027-03-10","time":"09:00"}');
    expect(isoDatesInWords('Book: Appointment, 2027-03-10')).toBe('Book: Appointment, 10 Mar 2027');
    expect(isoDatesInWords('ref 12027-03-10x')).toBe('ref 12027-03-10x');
  });
});

describe('BUG-0052: a full sheet body that scrolls is reachable by keyboard', () => {
  it('is a named region with tabIndex 0', () => {
    renderInApp(
      <Sheet open onClose={jest.fn()} full title="For the patient">
        <p>Text only</p>
      </Sheet>,
    );
    const region = screen.getByRole('region', { name: 'For the patient' });
    expect(region).toHaveAttribute('tabindex', '0');
  });
  it('a short (not full) sheet is unchanged: no extra tab stop', () => {
    renderInApp(
      <Sheet open onClose={jest.fn()} title="Short">
        <p>Text only</p>
      </Sheet>,
    );
    expect(screen.queryByRole('region', { name: 'Short' })).toBeNull();
  });
});

describe('TASK-0039 review: catch-up doses say "dose 1, late" (schedule stays draft)', () => {
  const schedules = JSON.parse(
    fs.readFileSync(path.resolve(__dirname, '../../../../knowledgebase/clinical/immunization-schedule.json'), 'utf8'),
  ) as ImmunizationSchedules;
  const fipv = schedules.schedules['IN-UIP'].series.find((x) => x.id === 'fipv')!;
  it('first fIPV at 14 months fills the fIPV-3 slot but is the child\'s dose 1, given late', () => {
    expect(schedules.status).toBe('draft');
    const r = seriesStatus(fipv, '2025-10-08', [], new Date('2026-12-10T10:00:00Z'));
    expect(r.next?.label).toBe('fIPV-3');
    expect(r.missed.map((m) => m.label)).toEqual(['fIPV-1', 'fIPV-2']);
    expect(r).toMatchObject({ nextDoseNumber: 1, late: true });
  });
  it('on time: dose number = schedule dose, not late', () => {
    const r = seriesStatus(fipv, '2026-10-01', [], new Date('2026-11-13T10:00:00Z'));
    expect(r).toMatchObject({ nextDoseNumber: 1 });
    expect(r.late).toBeUndefined();
    const two = seriesStatus(fipv, '2026-08-01', [{ id: 'a', vaccine: '1422', vaccineUuid: cielUuid('1422'), date: '2026-09-12' }], new Date('2026-11-13T10:00:00Z'));
    expect(two).toMatchObject({ nextDoseNumber: 2 });
  });
});

describe('BUG-0053: "Ordered by" is its own text next to the status badge', () => {
  it('the meta line keeps "Ordered by …" as one element', () => {
    renderInApp(<OrderText line="650 mg · oral" meta="Ordered by Super User" status={<span>Active</span>} />);
    expect(screen.getByText(/^Ordered by /)).toHaveTextContent('Ordered by Super User');
    expect(screen.getByText('Active')).toBeInTheDocument();
  });
});

describe('BUG-0050 #4: the adult BMI tile on the summary carries its category', () => {
  it('reads the patient (birth date) by uuid and shows the band word, never "Critical"', () => {
    const cfg = testConfig() as unknown as Record<string, unknown>;
    (useConfig as jest.Mock).mockReturnValue({
      ...cfg,
      flowsheet: {
        ...JSON.parse(JSON.stringify(TEST_FLOWSHEET)),
        bmi: {
          activeStandard: 'asianIndian',
          adultAgeYears: 18,
          standards: {
            asianIndian: { label: 'Asian-Indian', bands: [{ min: 0, label: 'Underweight', level: 'warning' }, { min: 18.5, label: 'Normal', level: 'success' }, { min: 23, label: 'Overweight', level: 'warning' }, { min: 25, label: 'Obese', level: 'warning' }] },
          },
        },
      },
    });
    (usePatient as jest.Mock).mockImplementation((id?: string) => ({ patient: id === P ? common.patient : undefined, isLoading: false, error: null }));
    fetchMock.mockResolvedValue({ data: {} });
    renderInApp(
      <VitalsSection
        patientUuid={P}
        result={ok({ latest: { bmi: { value: '30.9', unit: 'kg/m²', interpretationCode: 'HH', effective: '2026-12-07T10:00:00Z' } }, history: {}, lastRecorded: '2026-12-07T10:00:00Z' } as never)}
        criticalCodes={['HH', 'LL']}
        staleHours={99999}
        unitLabels={{}}
      />,
    );
    expect(screen.getByText('Obese')).toBeInTheDocument();
    expect(screen.queryByText(/Critical/)).toBeNull();
  });
});
