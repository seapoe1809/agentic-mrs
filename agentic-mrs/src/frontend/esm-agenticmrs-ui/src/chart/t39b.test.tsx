/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// TASK-0039 Lane B regressions: per-vital dates (#2), queue hand-off (#4), immunization schedule + multi-give (#6),
// follow-up booking (#7), visit summaries (#10), BMI / "Other" wording (#14). Synthetic data only.
import React from 'react';
import fs from 'fs';
import path from 'path';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ok } from '../design-gallery/fixtures';
import { renderInApp } from '../test-utils/render';
import { LatestVitals, vitalDates } from './vitals-latest.component';
import { buildSendToQueueBody, nextQueueFor, type QueueRef } from '../resources/queue.resource';
import { SendToQueueSheet } from '../queue/send-to-queue.component';
import { BookAppointmentSheet, defaultBookTime, pickDate } from '../appointments/appointments.component';
import { GiveVaccinesSheet, type GiveItem } from './immunizations.component';
import { type ImmunizationItem, type ImmunizationSchedules, cielUuid, scheduleStatus, seriesStatus } from '../resources/immunizations.resource';
import { mapRichVisit, NoteSheet, orderName } from './visits.component';
import { orderTitle } from '../patient-summary/care-plan-section.component';
import type { VitalsSummary } from '../resources/patient-summary.resource';
import type { QueueEntryRow } from '../resources/today.resource';

const now = new Date('2026-12-09T10:00:00Z');

// ---------------- #2 ----------------
describe('#2 each vital shows its own date', () => {
  const data: VitalsSummary = {
    latest: {
      systolicBloodPressure: { value: '89', unit: 'mmHg', effective: '2026-10-26T09:00:00Z' },
      diastolicBloodPressure: { value: '70', unit: 'mmHg', effective: '2026-10-26T09:00:00Z' },
      pulse: { value: '70', unit: 'beats/min', effective: '2026-10-26T09:00:00Z' },
      weight: { value: '100', unit: 'kg', effective: '2026-12-07T19:38:00Z' },
    },
    history: {},
    lastRecorded: '2026-12-07T19:38:00Z',
  } as unknown as VitalsSummary;

  it('values older than the newest set are "older"; one set = same time (±1 h)', () => {
    const d = vitalDates(data, now);
    expect(d.mixed).toBe(true);
    expect(d.byKey.bp).toMatchObject({ date: '26 Oct', older: true });
    expect(d.byKey.pulse).toMatchObject({ date: '26 Oct', older: true });
    expect(d.byKey.weight).toMatchObject({ date: '7 Dec', older: false });
    const same = vitalDates({ ...data, latest: { weight: data.latest.weight, height: { value: '170', unit: 'cm', effective: '2026-12-07T19:10:00Z' } } } as VitalsSummary, now);
    expect(same.mixed).toBe(false);
  });

  it('the latest card says "Mixed dates" and puts the day on every value', () => {
    renderInApp(<LatestVitals latest={ok(data)} criticalCodes={['HH', 'LL']} unitLabels={{}} now={now} staleHours={9999} />);
    expect(screen.getAllByText('Mixed dates').length).toBeGreaterThan(0);
    expect(screen.getAllByTestId('vital-date-older').map((e) => e.textContent)).toEqual(['Older · 26 Oct', 'Older · 26 Oct']);
    expect(screen.getByTestId('vital-date')).toHaveTextContent('7 Dec');
  });
});

// ---------------- #4 ----------------
const triage: QueueRef = {
  uuid: 'q-tri',
  name: 'Outpatient Triage',
  statuses: [{ uuid: 's-wait', name: 'Waiting' }, { uuid: 's-in', name: 'In Service' }],
  priorities: [{ uuid: 'p-nu', name: 'Not Urgent' }, { uuid: 'p-u', name: 'Urgent' }, { uuid: 'p-e', name: 'Emergency' }],
};
const consult: QueueRef = { ...triage, uuid: 'q-con', name: 'Outpatient Consultation' };
const lab: QueueRef = { ...triage, uuid: 'q-lab', name: 'Lab' };
const entry: QueueEntryRow = {
  uuid: 'e1',
  status: 'In Service',
  queue: 'Outpatient Triage',
  queueUuid: 'q-tri',
  priority: 'Not Urgent',
  patient: { uuid: 'p1', name: 'Test Scenario-Triage' } as QueueEntryRow['patient'],
};

describe('#4 send to another queue (hand-off)', () => {
  it('one transition body with newQueue + newStatus + newPriority (+ comment)', () => {
    expect(
      buildSendToQueueBody({ entryUuid: 'e1', queueUuid: 'q-con', statusUuid: 's-wait', priorityUuid: 'p-u', comment: ' BP 84/50 ', now: new Date('2026-12-09T10:00:00.700Z') }),
    ).toEqual({
      queueEntryToTransition: 'e1',
      newQueue: 'q-con',
      newStatus: 's-wait',
      newPriority: 'p-u',
      newPriorityComment: 'BP 84/50',
      transitionDate: '2026-12-09T10:00:00.000Z',
    });
  });

  it('next queue: config map first, else the first other queue', () => {
    expect(nextQueueFor('q-tri', [triage, lab, consult], { 'q-tri': 'q-con' })?.uuid).toBe('q-con');
    expect(nextQueueFor('q-tri', [triage, lab, consult], {})?.uuid).toBe('q-lab');
  });

  it('2 taps: Send to… opens with the next queue and the priority kept; Send moves her', async () => {
    const onSend = jest.fn(() => Promise.resolve());
    renderInApp(
      <SendToQueueSheet open onClose={jest.fn()} entry={entry} queues={ok([triage, lab, consult])} handOff={{ 'q-tri': 'q-con' }} waitingNames={['Waiting']} online onSend={onSend} />,
    );
    const sheet = screen.getByRole('dialog', { name: 'Send to another queue' });
    expect(within(sheet).getByRole('radio', { name: 'Outpatient Consultation' })).toHaveAttribute('aria-checked', 'true');
    expect(within(sheet).getByRole('radio', { name: 'Not Urgent' })).toHaveAttribute('aria-checked', 'true');
    await userEvent.click(within(sheet).getByRole('button', { name: 'Send to Outpatient Consultation' }));
    expect(onSend).toHaveBeenCalledWith({ queue: consult, statusUuid: 's-wait', priorityUuid: 'p-nu', comment: '' }, expect.any(Function));
  });

  it('critical vitals in this visit suggest Urgent (says why); never lowers Emergency', () => {
    const { unmount } = renderInApp(
      <SendToQueueSheet open onClose={jest.fn()} entry={entry} queues={ok([triage, consult])} waitingNames={['Waiting']} suggestUrgent online onSend={jest.fn()} />,
    );
    expect(screen.getByRole('radio', { name: 'Urgent' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('urgent-suggested')).toHaveTextContent('because this visit has critical vitals');
    unmount();
    renderInApp(
      <SendToQueueSheet open onClose={jest.fn()} entry={{ ...entry, priority: 'Emergency' }} queues={ok([triage, consult])} waitingNames={['Waiting']} suggestUrgent online onSend={jest.fn()} />,
    );
    expect(screen.getByRole('radio', { name: 'Emergency' })).toHaveAttribute('aria-checked', 'true');
  });
});

// ---------------- #6 ----------------
const schedules = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, '../../../../../knowledgebase/clinical/immunization-schedule.json'), 'utf8'),
) as ImmunizationSchedules;
const dose = (id: string, ciel: string, date: string): ImmunizationItem => ({ id, vaccine: ciel, vaccineUuid: cielUuid(ciel), date });
// Test Scenario-Child shape: born 2025-10-08; birth BCG/OPV/HepB, 6 w DTP/OPV/Rota/PCV, 10 w DTP/OPV/Rota
const child = [
  dose('1', '886', '2025-10-08'),
  dose('2', '783', '2025-10-08'),
  dose('3', '782', '2025-10-08'),
  dose('4', '781', '2025-11-19'),
  dose('5', '783', '2025-11-19'),
  dose('6', '83531', '2025-11-19'),
  dose('7', '82215', '2025-11-19'),
  dose('8', '781', '2025-12-17'),
  dose('9', '783', '2025-12-17'),
  dose('10', '83531', '2025-12-17'),
];

describe('#6 immunization schedule (knowledgebase, India UIP draft)', () => {
  it('the file is a draft with sources for both markets', () => {
    expect(schedules.status).toBe('draft');
    expect(Object.keys(schedules.schedules)).toEqual(['IN-UIP', 'US-CDC']);
    expect(schedules.sources.some((s) => s.includes('nhm.gov.in'))).toBe(true);
    expect(schedules.sources.some((s) => s.includes('cdc.gov'))).toBe(true);
  });

  it('14-month child missing the 14-week and 9-month doses: those are overdue; complete series are complete', () => {
    const s = scheduleStatus(schedules, 'IN-UIP', '2025-10-08', child, now)!;
    const by = Object.fromEntries(s.rows.map((r) => [r.series.id, r]));
    expect(by['penta-dpt']).toMatchObject({ status: 'overdue', next: expect.objectContaining({ label: 'Pentavalent-3 (DPT after 1 year)' }) });
    expect(by.opv.next?.label).toBe('OPV-3');
    expect(by.rota.status).toBe('missed'); // Rotavirus is not given after 1 year
    expect(by.mr).toMatchObject({ status: 'overdue', next: expect.objectContaining({ label: 'MR-1' }) });
    expect(by.bcg.status).toBe('complete');
    // TASK-0040: JE is a local concept (uuid, CVX 129) and recordable; a server without it shows it, not recordable
    expect(by.je.recordUuid).toBe('496c0c4c-d7fb-448e-b3d6-f7fca89cf4f7');
    expect(scheduleStatus(schedules, 'IN-UIP', '2025-10-08', child, now, new Set([cielUuid('781')]))!.rows.find((r) => r.series.id === 'je')!.recordUuid).toBeUndefined();
    expect(s.rows[0].status).toBe('overdue'); // overdue first
  });

  it('a newborn: BCG due now; Pentavalent-1 upcoming at 6 weeks; 4-week minimum gap moves the next dose', () => {
    const r = seriesStatus(schedules.schedules['IN-UIP'].series.find((x) => x.id === 'bcg')!, '2026-12-08', [], now);
    expect(r.status).toBe('due');
    const p = seriesStatus(schedules.schedules['IN-UIP'].series.find((x) => x.id === 'penta-dpt')!, '2026-12-08', [], now);
    expect(p).toMatchObject({ status: 'upcoming', date: '2027-01-19' });
    // dose 1 given late at 9 weeks -> dose 2 due 4 weeks later, not at 10 weeks
    const late = seriesStatus(schedules.schedules['IN-UIP'].series.find((x) => x.id === 'penta-dpt')!, '2026-09-01', [dose('a', '781', '2026-11-03')], now);
    expect(late).toMatchObject({ status: 'due', date: '2026-12-01' });
  });

  it('several vaccines in one Save; each ticked row offers a lot number', async () => {
    const items: Array<GiveItem> = [
      { key: 's:penta', vaccine: { uuid: cielUuid('781'), display: 'DTP' }, doseNumber: 3, label: 'Pentavalent-3', level: 'warning', word: 'Overdue' },
      { key: 's:opv', vaccine: { uuid: cielUuid('783'), display: 'OPV' }, doseNumber: 4, label: 'OPV-3', level: 'warning', word: 'Overdue' },
      { key: 's:mr', vaccine: { uuid: cielUuid('162586'), display: 'MR' }, doseNumber: 1, label: 'MR-1', level: 'info', word: 'Due now' },
      { key: 'v:yf', vaccine: { uuid: cielUuid('5864'), display: 'Yellow fever vaccination' }, doseNumber: 1, label: 'Yellow fever vaccination' },
    ];
    const onSave = jest.fn(() => Promise.resolve([] as Array<string>));
    renderInApp(<GiveVaccinesSheet open onClose={jest.fn()} online hasVisit hasProvider items={items} onSave={onSave} now={now} />);
    const sheet = screen.getByRole('dialog', { name: 'Give vaccines' });
    expect(within(sheet).getByRole('group', { name: 'Due now' })).toBeInTheDocument();
    for (const n of ['Pentavalent-3', 'OPV-3', 'MR-1']) {
      await userEvent.click(within(sheet).getByRole('checkbox', { name: new RegExp(n) }));
    }
    await userEvent.type(within(sheet).getByLabelText('Lot number for MR-1 (optional)'), 'LOT-T1');
    await userEvent.click(within(sheet).getByRole('button', { name: 'Save 3 vaccines' }));
    expect(onSave).toHaveBeenCalledTimes(1);
    const [picked, date] = (onSave.mock.calls[0] as unknown) as [Array<GiveItem & { lot?: string }>, string];
    expect(picked.map((p) => [p.label, p.doseNumber, p.lot])).toEqual([
      ['Pentavalent-3', 3, undefined],
      ['OPV-3', 4, undefined],
      ['MR-1', 1, 'LOT-T1'],
    ]);
    expect(date).toBe('2026-12-09');
  });

  it('no visit or no provider: Save is blocked and the sheet says why', () => {
    renderInApp(<GiveVaccinesSheet open onClose={jest.fn()} online hasVisit={false} hasProvider={false} items={[]} onSave={jest.fn()} now={now} />);
    expect(screen.getByText('Vaccines are saved to the current visit. Start a visit, then save.')).toBeInTheDocument();
    expect(screen.getByText(/not linked to a provider/)).toBeInTheDocument();
  });
});

// ---------------- #7 ----------------
describe('#7 follow-up booking', () => {
  it('quick picks and clinic-hours default time', () => {
    expect(pickDate('3m', new Date('2026-12-10T10:00:00'))?.format('YYYY-MM-DD')).toBe('2027-03-10');
    expect(pickDate('2w', new Date('2026-12-10T10:00:00'))?.format('YYYY-MM-DD')).toBe('2026-12-24');
    expect(pickDate('soon', new Date())).toBeUndefined();
    expect(defaultBookTime(false, new Date('2026-12-10T22:50:00'), '09:00')).toBe('09:00');
    expect(defaultBookTime(true, new Date('2026-12-10T10:05:00'), '09:00')).toBe('10:15');
  });

  it('"In 3 months" sets the date (in words) and 09:00; provider defaults to me; chips wrap', async () => {
    const onBook = jest.fn(() => Promise.resolve());
    const local = new Date('2026-12-10T10:05:00');
    renderInApp(
      <BookAppointmentSheet
        open
        onClose={jest.fn()}
        locationName="OPD"
        services={ok([{ uuid: 's1', name: 'Outpatient Department' }])}
        defaultDurationMins={15}
        online
        onBook={onBook}
        now={local}
        me={{ uuid: 'prov-me', name: 'Dr Test' }}
      />,
    );
    const sheet = screen.getByRole('dialog', { name: 'Book appointment' });
    expect(within(sheet).getByRole('group', { name: 'Day' }).className).toMatch(/chipWrapRow/);
    expect(within(sheet).getByRole('radio', { name: 'Me (Dr Test)' })).toHaveAttribute('aria-checked', 'true');
    await userEvent.click(within(sheet).getByRole('button', { name: 'In 3 months' }));
    expect(within(sheet).getByTestId('book-date-words')).toHaveTextContent('Wednesday 10 March 2027');
    expect(within(sheet).getByLabelText('Time')).toHaveValue('09:00');
    await userEvent.click(within(sheet).getByRole('button', { name: 'Book' }));
    expect(onBook).toHaveBeenCalledWith({ serviceUuid: 's1', start: new Date('2027-03-10T09:00:00'), durationMins: 15, providerUuid: 'prov-me' });
  });

  it('after the last slot, Today is not offered and Tomorrow at the first slot is the default', () => {
    renderInApp(
      <BookAppointmentSheet open onClose={jest.fn()} locationName="OPD" services={ok([])} defaultDurationMins={15} online onBook={jest.fn()} now={new Date('2026-12-10T22:50:00')} />,
    );
    expect(screen.queryByRole('button', { name: 'Today' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Tomorrow' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByLabelText('Time')).toHaveValue('09:00');
  });
});

// ---------------- #10 ----------------
describe('#10 visit history shows what happened', () => {
  const raw = {
    uuid: 'v1',
    visitType: { display: 'Facility Visit' },
    startDatetime: '2026-09-10T15:00:00.000+0000',
    stopDatetime: '2026-09-10T15:45:00.000+0000',
    encounters: [
      { uuid: 'e-o', encounterDatetime: '2026-09-10T15:10:00.000+0000', encounterType: { display: 'Order' }, orders: [{ uuid: 'o1', display: '(NEW) Metformin 1000mg: 1000.0 Milligram Oral', action: 'NEW' }, { uuid: 'o2', display: '(NEW) HbA1c', action: 'NEW' }], obs: [] },
      { uuid: 'e-l', encounterDatetime: '2026-09-10T15:20:00.000+0000', encounterType: { display: 'Lab Results' }, obs: [{ uuid: 'x1', concept: { uuid: 'c1' }, value: 7.4 }, { uuid: 'x2', concept: { uuid: 'c2' }, value: 118 }] },
      { uuid: 'e-v', encounterDatetime: '2026-09-10T15:05:00.000+0000', encounterType: { display: 'Vitals' }, obs: [{ uuid: 'x3', concept: { uuid: 'c3' }, value: 156 }] },
      {
        uuid: 'e-n',
        encounterDatetime: '2026-09-10T15:40:00.000+0000',
        encounterType: { uuid: 'et-note', display: 'Visit Note' },
        diagnoses: [{ display: 'Essential hypertension', rank: 1, certainty: 'CONFIRMED' }, { display: 'Type 2 diabetes', rank: 2, certainty: 'PROVISIONAL' }],
        obs: [
          { uuid: 'n1', concept: { uuid: 'c-note' }, value: 'Subjective:\nFeels well.\n\nAssessment:\nBP better.\n\nPlan:\nReview in 3 months.' },
          { uuid: 'n2', concept: { uuid: 'c-assess' }, value: 'BP better.' },
        ],
      },
    ],
  };
  it('diagnoses, orders by name, results counted, vitals flagged, note text kept', () => {
    const v = mapRichVisit(raw, { noteEncounterTypeUuid: 'et-note', noteConceptUuid: 'c-note', sectionConceptUuids: ['c-assess'] });
    expect(v.summary.diagnoses).toEqual([
      { name: 'Essential hypertension', primary: true, confirmed: true },
      { name: 'Type 2 diabetes', primary: false, confirmed: false },
    ]);
    expect(v.summary.orders).toEqual(['Metformin 1000mg', 'HbA1c']);
    expect(v.summary.results).toBe(2);
    expect(v.summary.vitals).toBe(true);
    expect(v.summary.notes).toHaveLength(1);
    expect(orderName({ display: '(REVISE) Lasix 20mg: once daily' })).toBe('Lasix 20mg');
  });
  it('the note opens with its saved headings only, no duplicate section obs', () => {
    renderInApp(<NoteSheet note={{ text: raw.encounters[3].obs[0].value as string }} onClose={jest.fn()} />);
    const dl = screen.getByTestId('note-sections');
    expect(within(dl).getAllByRole('term').map((x) => x.textContent)).toEqual(['Subjective', 'Assessment', 'Plan']);
    expect(screen.getAllByText('BP better.')).toHaveLength(1);
  });
});

// ---------------- #14 ----------------
describe('#14 wording', () => {
  it('"Other" is never an order title', () => {
    expect(orderTitle({ name: 'Other', instructions: 'Ekg', type: 'Test Order' })).toBe('Ekg');
    expect(orderTitle({ name: 'Other', type: 'Test Order' })).toBe('Test Order');
    expect(orderTitle({ name: 'HbA1c', type: 'Test Order' })).toBe('HbA1c');
  });
});
