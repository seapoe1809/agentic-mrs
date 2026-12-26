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
import dayjs from 'dayjs';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { openmrsFetch, useSession } from '@openmrs/esm-framework';
import { mapWorklist, splitPatientDisplay } from './resources/critical-worklist.resource';
import { TodayView } from './screens/today.component';
import { TasksView } from './screens/tasks.component';
import { ResultsView } from './chart/chart-lists.component';
import { NewOrderView } from './chart/order-new.component';
import type { ResultItem, ResultsPages } from './resources/chart-lists.resource';
import {
  aliasSetMembers,
  labSetsToOrderSets,
  withoutLabAliases,
  type OrderSetItem,
} from './resources/orders.resource';
import {
  type ImmunizationItem,
  type ImmunizationSchedules,
  applyVaccineConfig,
  cielUuid,
  labelImmunizations,
  scheduleStatus,
} from './resources/immunizations.resource';
import { buildAssistChart } from './assistant/chart-context';
import { cleanAction, type AssistAction } from './assistant/contract';
import { executeAction } from './assistant/executors';
import { SendToQueueSheet } from './queue/send-to-queue.component';
import { GiveVaccinesSheet, matchAssistVaccines, type GiveItem } from './chart/immunizations.component';
import { type QueueRef, queueForWord, raisePriority } from './resources/queue.resource';
import type { QueueEntryRow } from './resources/today.resource';
import { fixtureToday, ok } from './design-gallery/fixtures';
import { renderInApp } from './test-utils/render';
import { testConfig } from './test-utils/fixtures';

// TASK-0040 (phone part) regression tests. Synthetic data only.
const fetchMock = openmrsFetch as jest.Mock;
beforeEach(() => {
  fetchMock.mockReset();
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { display: 'admin' } });
});

const K = '1000794-K';
const NA = 'na-concept';
const PULSE = '5087AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const row = (uuid: string, patient: string, concept: string, name: string, value: unknown, at: string, interp = 'CRITICALLY_HIGH') => ({
  uuid,
  patient: { uuid: patient, display: `${patient.toUpperCase()}1 - Test ${patient}` },
  obs: { uuid, concept: { uuid: concept, display: name }, value, obsDatetime: at },
  interpretation: interp,
});

describe('#1 cross-patient worklist (module rows -> one row per patient + test)', () => {
  const raw = [
    row('o1', 'pa', K, 'Serum potassium', 7.0, '2026-12-09T08:00:00.000+0000'),
    row('o2', 'pa', K, 'Serum potassium', 7.2, '2026-12-10T08:00:00.000+0000'),
    row('o3', 'pb', NA, 'Serum sodium', 118, '2026-12-10T06:00:00.000+0000', 'CRITICALLY_LOW'),
    row('o4', 'pc', PULSE, 'Pulse', 160, '2026-12-10T09:00:00.000+0000'),
  ];
  it('groups, counts, newest first, maps HH/LL, short names + units, leaves vital signs out', () => {
    const rows = mapWorklist(raw, new Set([PULSE]), { [K]: 'Potassium' }, { [K]: 'mmol/L' });
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      id: 'o2',
      name: 'Potassium',
      value: '7.2',
      unit: 'mmol/L',
      interpretationCode: 'HH',
      patientUuid: 'pa',
      patientName: 'Test pa',
      patientId: 'PA1',
      count: 2,
    });
    expect(rows[1]).toMatchObject({ id: 'o3', interpretationCode: 'LL', count: 1 });
    expect(rows[1].unit).toBeUndefined();
  });
  it('patient display "identifier - name" splits; a name without identifier stays whole', () => {
    expect(splitPatientDisplay('10007A2 - Test Scenario-Triage')).toEqual({ id: '10007A2', name: 'Test Scenario-Triage' });
    expect(splitPatientDisplay('Just A Name')).toEqual({ name: 'Just A Name' });
  });
});

describe('#1 Today tile and Tasks list (unacknowledged)', () => {
  const now = new Date('2026-12-10T10:00:00Z');
  const fx = fixtureToday(now);
  const crit = (n: number, patients = n) =>
    Array.from({ length: n }, (_, i) => ({
      id: `o${i}`,
      name: 'Serum potassium',
      value: '7.2',
      unit: 'mmol/L',
      interpretationCode: 'HH',
      effective: '2026-12-10T08:00:00Z',
      conceptUuid: K,
      patientUuid: `p${i % patients}`,
      patientName: `Test Person ${i % patients}`,
      patientId: `ID${i % patients}`,
      count: i === 0 ? 3 : 1,
    }));
  const today = (critical: ReturnType<typeof crit>) =>
    renderInApp(
      <TodayView
        visits={ok(fx.visits)}
        queue={ok(fx.queue)}
        history={ok(fx.history)}
        bills={ok(fx.bills)}
        critical={ok(critical)}
        criticalSource="ack"
        statusNames={{ waiting: ['Waiting'], consult: ['In Service'] }}
        now={now}
      />,
    );
  it('plain words and correct plurals; the tap opens the list', async () => {
    const { unmount } = today(crit(1));
    const one = screen.getByRole('button', { name: '1 critical result not acknowledged yet, for 1 patient. Open the list.' });
    expect(one).toHaveTextContent('Not acknowledged · last 72 h');
    unmount();
    today(crit(3, 2));
    const many = screen.getByRole('button', { name: '3 critical results not acknowledged yet, for 2 patients. Open the list.' });
    expect(many).toHaveTextContent('2 patients');
    await userEvent.click(many);
    expect(screen.getByTestId('location')).toHaveTextContent('/tasks#critical');
  });
  it('none open: says so (no "0 critical results")', () => {
    today([]);
    expect(screen.getByRole('button', { name: 'No critical results waiting to be acknowledged. Open tasks.' })).toHaveTextContent('None');
  });
  it('Tasks: rows name patient, ID, test, value, count and time; tap opens that patient\'s Results', async () => {
    // TASK-0042: the row time is "Today/Yesterday hh:mm" from the clock (tasks.component reads the real clock for it, not
    // `now`), so the clock is pinned to `now` (timers keep running for userEvent); 08:00 the same day = "Today 08:00".
    jest.useFakeTimers({ now, advanceTimers: true });
    try {
      await tasksRowsCase();
    } finally {
      jest.useRealTimers();
    }
  });
  const tasksRowsCase = async () => {
    renderInApp(
      <TasksView
        critical={ok(crit(2))}
        criticalSource="ack"
        queue={ok([])}
        bills={ok([])}
        criticalCodes={['HH', 'LL']}
        waitingNames={['Waiting']}
        now={now}
      />,
      '/tasks',
    );
    expect(screen.getByRole('heading', { name: 'Critical results to acknowledge' })).toBeInTheDocument();
    expect(screen.getByText(/Tap a patient to see the result and acknowledge it/)).toBeInTheDocument();
    const first = screen.getByRole('button', { name: /^Test Person 0, ID0, Serum potassium 7.2 mmol\/L · 3 critical values, Critical high/ });
    expect(first).toHaveTextContent('Today 08:00');
    await userEvent.click(first);
    expect(screen.getByTestId('location')).toHaveTextContent('/patient/p0/results');
  };
  it('Tasks: nothing open = success line, not an empty list', () => {
    renderInApp(
      <TasksView critical={ok([])} criticalSource="ack" queue={ok([])} bills={ok([])} criticalCodes={['HH']} waitingNames={['Waiting']} now={now} />,
      '/tasks',
    );
    expect(screen.getByText('No critical results waiting to be acknowledged (last 72 h).')).toBeInTheDocument();
  });
});

describe('#1/#2 Results: Acknowledge in the Critical group; acknowledger by person name', () => {
  const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
  // Always earlier today (local), so 'Today' holds at any clock time, incl. just after midnight.
  const earlierToday = () => {
    const start = dayjs().startOf('day');
    return start.add(Math.floor(dayjs().diff(start) / 2), 'ms').toISOString();
  };
  const results: Array<ResultItem> = [
    { id: 'k2', conceptUuid: K, name: 'Serum potassium', value: '7.2', numeric: 7.2, unit: 'mmol/L', interpretationCode: 'HH', effective: hoursAgo(2) },
    { id: 'k1', conceptUuid: K, name: 'Serum potassium', value: '7.0', numeric: 7.0, unit: 'mmol/L', interpretationCode: 'HH', effective: hoursAgo(20) },
    { id: 'n1', conceptUuid: NA, name: 'Serum sodium', value: '118', numeric: 118, unit: 'mmol/L', interpretationCode: 'LL', effective: hoursAgo(3) },
  ];
  const pages = (data: Array<ResultItem>): ResultsPages => ({
    data,
    total: data.length,
    error: undefined,
    isLoading: false,
    loadingMore: false,
    hasMore: false,
    loadMore: jest.fn(),
    retry: jest.fn(),
  });
  const common = { patientUuid: 'p1', allergies: ok([]), chartBasePath: '', dashboard: 'results' };
  it('open test: "2 critical values not acknowledged yet" + Acknowledge sends both obs; acknowledged test: who, when, what', async () => {
    const onAcknowledge = jest.fn(() => Promise.resolve(['ack1', 'ack2']));
    const retry = jest.fn();
    renderInApp(
      <ResultsView
        {...common}
        criticalCodes={['HH', 'LL']}
        results={pages(results)}
        acks={{
          data: {
            k1: [],
            k2: [],
            n1: [{ uuid: 'a', by: 'Test Physician Persona', at: earlierToday(), action: 'ACTION_TAKEN' }],
          },
          retry,
        }}
        onAcknowledge={onAcknowledge}
      />,
      '/patient/p1/results',
    );
    expect(screen.getByText('2 critical values not acknowledged yet')).toBeInTheDocument();
    expect(screen.getByText(/^Acknowledged by Test Physician Persona · Today \d\d:\d\d · Action taken$/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Acknowledge Serum potassium 7.2' }));
    const sheet = screen.getByRole('dialog', { name: 'Acknowledge this critical result?' });
    expect(within(sheet).getByText(/all 2 critical values of this test/)).toBeInTheDocument();
    await userEvent.click(within(sheet).getByRole('radio', { name: 'Patient informed' }));
    await userEvent.click(within(sheet).getByRole('button', { name: 'Acknowledge' }));
    expect(onAcknowledge).toHaveBeenCalledWith(expect.objectContaining({ obsIds: ['k2', 'k1'], name: 'Serum potassium' }), 'PATIENT_INFORMED', '');
    expect(retry).toHaveBeenCalled();
  });
  it('module missing (no acks): no Acknowledge, Critical group as before', () => {
    renderInApp(<ResultsView {...common} criticalCodes={['HH', 'LL']} results={pages(results)} acks={{ error: new Error('404') }} />, '/patient/p1/results');
    expect(screen.queryByRole('button', { name: /^Acknowledge/ })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Critical' })).toBeInTheDocument();
  });
});

describe('#3 lab catalog: unit duplicates hidden, Diabetes review set', () => {
  const ALIASES = { '164364AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA': '790AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' };
  const tests = [
    { uuid: '790AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', display: 'Serum creatinine (umol/L)', panel: false },
    { uuid: '164364AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', display: 'Serum creatinine (mg/dL)', panel: false },
    { uuid: '159644AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', display: 'HbA1c', panel: false },
  ];
  const catalog = [
    {
      id: 'diabetes-review',
      uuid: '750a814a-3ab8-4037-87d4-e2a07e4c1a44',
      name: 'Diabetes review',
      status: 'draft',
      tests: [
        { uuid: '159644AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', label: 'HbA1c' },
        { uuid: '160912AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', label: 'Fasting glucose' },
        { uuid: '790AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', label: 'Serum creatinine' },
        { uuid: '1010AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', label: 'Lipid profile', panel: true },
      ],
      derived: [{ label: 'eGFR', fromUuid: '790AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' }],
      missing: [{ label: 'Urine albumin-creatinine ratio' }],
    },
  ];
  it('search list drops the hidden unit; server sets order the kept concept once', () => {
    expect(withoutLabAliases(tests, ALIASES).map((x) => x.display)).toEqual(['Serum creatinine (umol/L)', 'HbA1c']);
    expect(withoutLabAliases(tests, {})).toHaveLength(3);
    const server: Array<OrderSetItem> = [
      {
        uuid: 's1',
        name: 'Renal',
        members: [
          { uuid: 'm1', kind: 'lab', conceptUuid: '164364AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', name: 'Serum creatinine (mg/dL)' },
          { uuid: 'm2', kind: 'lab', conceptUuid: '790AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', name: 'Serum creatinine (umol/L)' },
        ],
      },
    ];
    expect(aliasSetMembers(server, ALIASES)[0].members).toEqual([
      { uuid: 'm1', kind: 'lab', conceptUuid: '790AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', name: 'Serum creatinine' },
    ]);
  });
  it('Diabetes review: Draft tag, 4 orderable tests, eGFR calculated, urine ACR shown greyed and not orderable', async () => {
    const sets = labSetsToOrderSets(catalog);
    expect(sets[0].members.map((m) => m.name)).toEqual(['HbA1c', 'Fasting glucose', 'Serum creatinine', 'Lipid profile']);
    expect(sets[0].missing).toEqual(['Urine albumin-creatinine ratio']);
    renderInApp(
      <NewOrderView
        patientUuid="p1"
        visit={ok({ uuid: 'v1', type: 'OPD visit' })}
        allergies={ok([])}
        online
        providerUuid="pr1"
        orderConfig={ok({ doseUnits: [], routes: [], frequencies: [], durationUnits: [], quantityUnits: [] } as never)}
        labTests={ok(withoutLabAliases(tests, ALIASES))}
        useDrugs={() => ok([])}
        orderSets={ok(sets)}
        onSign={jest.fn(() => Promise.resolve())}
      />,
      '/patient/p1/orders/new',
    );
    await userEvent.click(screen.getByRole('radio', { name: 'Sets' }));
    await userEvent.click(screen.getByRole('radio', { name: /Diabetes review.*4 items · Draft/ }));
    expect(screen.getByText('Draft')).toBeInTheDocument();
    expect(screen.getByText('Calculated from Serum creatinine, no order')).toBeInTheDocument();
    expect(screen.getByLabelText('Urine albumin-creatinine ratio: not orderable here yet')).toHaveTextContent('Not orderable here yet');
    await userEvent.click(screen.getByRole('button', { name: 'Add 4 to basket' }));
    expect(screen.getByRole('heading', { name: 'Basket (4)' })).toBeInTheDocument();
    expect(screen.queryByText(/Urine albumin/)).toBeNull();
  });
});

describe('#4 immunizations: pentavalent and JE', () => {
  const schedules = JSON.parse(
    fs.readFileSync(path.resolve(__dirname, '../../../../knowledgebase/clinical/immunization-schedule.json'), 'utf8'),
  ) as ImmunizationSchedules;
  const now = new Date('2026-12-09T10:00:00Z');
  const dose = (id: string, code: string, date: string): ImmunizationItem => ({
    id,
    vaccine: code,
    vaccineUuid: code.length === 36 ? code : cielUuid(code),
    date,
  });
  const PENTA = cielUuid('1686');
  const DTP = cielUuid('781');
  const JE = '496c0c4c-d7fb-448e-b3d6-f7fca89cf4f7';
  const onServer = new Set([PENTA, DTP, JE, cielUuid('886')]);
  const penta = (birth: string, given: Array<ImmunizationItem>) =>
    scheduleStatus(schedules, 'IN-UIP', birth, given, now, onServer)!.rows.find((r) => r.series.id === 'penta-dpt')!;
  it('doses on DTP (older records) and on pentavalent both count; Give records pentavalent under 1 year', () => {
    const r = penta('2026-08-01', [dose('a', '781', '2026-09-12'), dose('b', '1686', '2026-10-12')]);
    expect(r.given.map((g) => g.id)).toEqual(['a', 'b']);
    expect(r.next?.label).toBe('Pentavalent-3 (DPT after 1 year)');
    expect(r.recordUuid).toBe(PENTA);
  });
  it('over 1 year the missed primary dose is DPT; boosters are DPT', () => {
    expect(penta('2025-10-08', [dose('a', '1686', '2025-11-19'), dose('b', '1686', '2025-12-17')]).recordUuid).toBe(DTP);
    const boost = penta('2025-06-01', [dose('a', '1686', '2025-07-13'), dose('b', '1686', '2025-08-10'), dose('c', '1686', '2025-09-07')]);
    expect(boost.next?.label).toBe('DPT booster-1');
    expect(boost.recordUuid).toBe(DTP);
  });
  it('JE counts on its local concept and is recordable when the server has it', () => {
    const rows = scheduleStatus(schedules, 'IN-UIP', '2025-10-08', [dose('j', JE, '2026-07-10')], now, onServer)!.rows;
    const je = rows.find((r) => r.series.id === 'je')!;
    expect(je.given).toHaveLength(1);
    expect(je.recordUuid).toBe(JE);
  });
  it('phone labels + hidden answers from config; the record keeps the server name', () => {
    const cfg = testConfig().immunizations!;
    const opts = applyVaccineConfig(
      [
        { uuid: PENTA, display: 'DPT/HIB/HEPB vaccination' },
        { uuid: JE, display: 'Japanese encephalitis vaccination' },
        { uuid: cielUuid('1423'), display: 'Pentavalent pneumovax' },
        { uuid: cielUuid('86339'), display: 'Vitamin A' },
      ],
      cfg.vaccineLabels,
      cfg.hiddenVaccines,
    );
    expect(opts.map((o) => [o.display, Boolean(o.hidden)])).toEqual([
      ['JE (Japanese encephalitis)', false],
      ['Pentavalent (DTP-HepB-Hib)', false],
      ['Pentavalent pneumovax', true],
      ['Vitamin A', true],
    ]);
    expect(opts.find((o) => o.uuid === PENTA)?.serverDisplay).toBe('DPT/HIB/HEPB vaccination');
    expect(labelImmunizations([dose('a', '1686', '2026-01-01')], cfg.vaccineLabels)[0].vaccine).toBe('Pentavalent (DTP-HepB-Hib)');
  });
});

describe('#5 chart context: queue state for the gateway', () => {
  const entry = (over: Partial<QueueEntryRow>): QueueEntryRow => ({
    uuid: 'q1',
    status: 'Waiting',
    queue: 'Outpatient Triage',
    priority: 'Urgent',
    startedAt: dayjs('2026-12-10T05:00:00Z').toISOString(),
    patient: { uuid: 'p1', name: 'Test' },
    ...over,
  });
  it('queued = {queue, status, priority, since}; not queued = null; not loaded = absent', () => {
    expect(buildAssistChart({ queue: [entry({})] }).queue).toEqual({
      queue: 'Outpatient Triage',
      status: 'Waiting',
      priority: 'Urgent',
      since: '2026-12-10',
    });
    expect(buildAssistChart({ queue: [] }).queue).toBeNull();
    expect('queue' in buildAssistChart({})).toBe(false);
    // newest open entry wins
    expect(
      buildAssistChart({
        queue: [entry({ queue: 'Old', startedAt: '2026-12-09T05:00:00Z' }), entry({ queue: 'Consultation', status: 'In Service' })],
      }).queue,
    ).toMatchObject({ queue: 'Consultation', status: 'In Service' });
  });
});

// ---------------- gateway hookup: queue_transition "send" + add_immunization ----------------
const P = '00000000-0000-4000-8000-0000000000aa';
const tri: QueueRef = {
  uuid: 'q-tri',
  name: 'Outpatient Triage',
  statuses: [{ uuid: 's-wait', name: 'Waiting' }],
  priorities: [{ uuid: 'p-nu', name: 'Not Urgent' }, { uuid: 'p-u', name: 'Urgent' }, { uuid: 'p-e', name: 'Emergency' }],
};
const con: QueueRef = { ...tri, uuid: 'q-con', name: 'Outpatient Consultation' };
const lab: QueueRef = { ...tri, uuid: 'q-lab', name: 'Laboratory' };
const qEntry: QueueEntryRow = {
  uuid: 'e1',
  status: 'Waiting',
  queue: 'Outpatient Triage',
  queueUuid: 'q-tri',
  priority: 'Not Urgent',
  patient: { uuid: P, name: 'Test Scenario-Triage' } as QueueEntryRow['patient'],
};
const tt = (_k: string, f: string) => f;
const execDeps = () => ({ navigate: jest.fn(), searchPatients: jest.fn(async () => []), context: { screen: 'summary' as const, patientUuid: P }, t: tt });

describe('contract: queue_transition "send" and add_immunization', () => {
  it('send keeps queue word + a known priority; unknown priority dropped; summary and tier', () => {
    const a = cleanAction({ tool: 'queue_transition', args: { patientUuid: P, action: 'send', queue: 'Consultation', priority: 'URGENT' }, confirm: 'one_tap' }, 2)!;
    expect(a).toMatchObject({ tool: 'queue_transition', args: { action: 'send', queue: 'Consultation', priority: 'urgent', patientUuid: P }, confirm: 'one_tap' });
    expect(cleanAction({ tool: 'queue_transition', args: { action: 'send', priority: 'asap' } }, 2)!.args).toEqual({ action: 'send' });
    expect(cleanAction({ tool: 'queue_transition', args: { action: 'send', queue: 'Consultation', priority: 'urgent' } }, 2, 'a1')!.summary).toBeTruthy();
    expect(cleanAction({ tool: 'queue_transition', args: { action: 'teleport' } }, 2)).toBeNull();
  });
  it('add_immunization: always review; names required; dose 1-9 only; future date dropped; max 10', () => {
    const a = cleanAction(
      {
        tool: 'add_immunization',
        args: {
          patientUuid: P,
          vaccines: [{ name: 'Pentavalent', concept: '1686AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', doseNumber: 3 }, { name: 'OPV', doseNumber: 12 }, { doseNumber: 1 }],
          date: '2999-01-01',
        },
        confirm: 'one_tap',
      },
      2,
    )!;
    expect(a.confirm).toBe('review');
    expect(a.args).toEqual({
      patientUuid: P,
      vaccines: [{ name: 'Pentavalent', concept: '1686AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', doseNumber: 3 }, { name: 'OPV' }],
    });
    expect(cleanAction({ tool: 'add_immunization', args: { vaccines: [] } }, 2)).toBeNull();
    expect(cleanAction({ tool: 'add_immunization', args: { vaccines: [{ name: 'BCG' }], date: '2026-01-02' } }, 2)!.args).toMatchObject({ date: '2026-01-02' });
  });
  it('executors only navigate with route state (no request): Send to… on the summary; Give vaccines on Immunizations', async () => {
    fetchMock.mockReset();
    const d = execDeps();
    const send = cleanAction({ tool: 'queue_transition', args: { patientUuid: P, action: 'send', queue: 'Consultation', priority: 'urgent' } }, 2)!;
    await executeAction(send as AssistAction, d);
    expect(d.navigate).toHaveBeenCalledWith(`/patient/${P}/summary`, { state: { assistantDraft: { sendTo: { queue: 'Consultation', priority: 'urgent' } } } });
    const imm = cleanAction({ tool: 'add_immunization', args: { patientUuid: P, vaccines: [{ name: 'BCG' }] } }, 2)!;
    await executeAction(imm as AssistAction, d);
    expect(d.navigate).toHaveBeenLastCalledWith(`/patient/${P}/immunizations`, { state: { assistantDraft: { immunization: { vaccines: [{ name: 'BCG' }] } } } });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('Send to… prefilled by the assistant: destination word, priority only raised', () => {
  it('queue word matches inside the name, else the configured next queue; priority never lowered', () => {
    expect(queueForWord('consultation', 'q-tri', [tri, lab, con])?.uuid).toBe('q-con');
    expect(queueForWord('xray', 'q-tri', [tri, lab, con], { 'q-tri': 'q-con' })?.uuid).toBe('q-con');
    expect(raisePriority(con, 'p-nu', 'urgent')).toBe('p-u');
    expect(raisePriority(con, 'p-e', 'urgent')).toBe('p-e');
    expect(raisePriority(con, 'p-u', 'normal')).toBe('p-u');
    expect(raisePriority(con, 'p-nu', undefined)).toBe('p-nu');
  });
  it('sheet opens on the named queue with Urgent; says the assistant filled it; Send is the only write', async () => {
    const onSend = jest.fn(() => Promise.resolve());
    renderInApp(
      <SendToQueueSheet open onClose={jest.fn()} entry={qEntry} queues={ok([tri, lab, con])} waitingNames={['Waiting']} online onSend={onSend} assist={{ queue: 'Consultation', priority: 'urgent' }} />,
    );
    const sheet = screen.getByRole('dialog', { name: 'Send to another queue' });
    expect(within(sheet).getByRole('radio', { name: 'Outpatient Consultation' })).toHaveAttribute('aria-checked', 'true');
    expect(within(sheet).getByRole('radio', { name: 'Urgent' })).toHaveAttribute('aria-checked', 'true');
    expect(within(sheet).getByTestId('send-to-assist')).toHaveTextContent('Filled in by the assistant');
    expect(onSend).not.toHaveBeenCalled();
    await userEvent.click(within(sheet).getByRole('button', { name: 'Send to Outpatient Consultation' }));
    expect(onSend).toHaveBeenCalledWith(expect.objectContaining({ queue: con, priorityUuid: 'p-u' }), expect.any(Function));
  });
});

describe('Give vaccines prefilled by the assistant: only the named vaccines ticked', () => {
  const items: Array<GiveItem> = [
    { key: 's:penta', vaccine: { uuid: cielUuid('1686'), display: 'Pentavalent (DTP-HepB-Hib)', serverDisplay: 'DPT/HIB/HEPB vaccination' }, doseNumber: 3, label: 'Pentavalent-3 (DPT after 1 year)', level: 'warning', word: 'Overdue' },
    { key: 's:opv', vaccine: { uuid: cielUuid('783'), display: 'Polio vaccination, oral' }, doseNumber: 4, label: 'OPV-3', level: 'warning', word: 'Overdue' },
    { key: 'v:yf', vaccine: { uuid: cielUuid('5864'), display: 'Yellow fever vaccination' }, doseNumber: 1, label: 'Yellow fever vaccination' },
  ];
  it('match by concept, else name words; dose only when named; not found is listed', () => {
    expect(
      matchAssistVaccines(items, {
        vaccines: [{ name: 'penta', concept: '1686AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', doseNumber: 3 }, { name: 'OPV' }, { name: 'Typhoid' }],
      }),
    ).toEqual({ keys: ['s:penta', 's:opv'], doses: { 's:penta': 3 }, missing: ['Typhoid'] });
    // over 1 year the schedule row records DTP; "penta" with the pentavalent concept still ticks the schedule row
    const older = [{ ...items[0], vaccine: { uuid: cielUuid('781'), display: 'DTP' } }, { key: 'v:penta', vaccine: { uuid: cielUuid('1686'), display: 'Pentavalent (DTP-HepB-Hib)' }, label: 'Pentavalent (DTP-HepB-Hib)' }];
    const older2 = [{ ...older[0], counts: [cielUuid('1686'), cielUuid('781')] }, older[1]];
    expect(matchAssistVaccines(older2, { vaccines: [{ name: 'Pentavalent (DTP-HepB-Hib)', concept: cielUuid('1686'), doseNumber: 3 }] }).keys).toEqual(['s:penta']);
    expect(matchAssistVaccines(older, { vaccines: [{ name: 'penta', concept: cielUuid('1686') }] }).keys).toEqual(['s:penta']);
  });
  it('sheet ticks them, keeps the date, lists the missing one; Save is the only write', async () => {
    const onSave = jest.fn(() => Promise.resolve([] as Array<string>));
    renderInApp(
      <GiveVaccinesSheet
        open
        onClose={jest.fn()}
        online
        hasVisit
        hasProvider
        items={items}
        onSave={onSave}
        now={new Date('2026-12-09T10:00:00Z')}
        preset={{ keys: ['s:penta', 's:opv'], missing: ['Typhoid'], date: '2026-12-08' }}
      />,
    );
    const sheet = screen.getByRole('dialog', { name: 'Give vaccines' });
    expect(within(sheet).getByRole('checkbox', { name: /Pentavalent-3/ })).toHaveAttribute('aria-checked', 'true');
    expect(within(sheet).getByRole('checkbox', { name: /OPV-3/ })).toHaveAttribute('aria-checked', 'true');
    expect(within(sheet).getByRole('checkbox', { name: /Yellow fever/ })).toHaveAttribute('aria-checked', 'false');
    expect(within(sheet).getByText(/Not found in the vaccine list: Typhoid/)).toBeInTheDocument();
    expect(onSave).not.toHaveBeenCalled();
    await userEvent.click(within(sheet).getByRole('button', { name: 'Save 2 vaccines' }));
    expect(onSave).toHaveBeenCalledWith(expect.any(Array), '2026-12-08');
  });
  it('chart context sends doses on record (labels, date, dose); absent when not loaded', () => {
    expect(buildAssistChart({ immunizations: [{ id: 'i', vaccine: 'Pentavalent (DTP-HepB-Hib)', date: '2026-01-19T00:00:00Z', dose: 1 }] }).immunizations).toEqual([
      { vaccine: 'Pentavalent (DTP-HepB-Hib)', date: '2026-01-19', dose: 1 },
    ]);
    expect(buildAssistChart({ immunizations: [] }).immunizations).toEqual([]);
    expect('immunizations' in buildAssistChart({})).toBe(false);
  });
});
