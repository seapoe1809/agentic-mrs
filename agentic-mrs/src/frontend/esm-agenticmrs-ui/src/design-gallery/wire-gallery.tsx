/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useState } from 'react';
import dayjs from 'dayjs';
import { PatientAppointmentsView } from '../appointments/appointments.component';
import { AddToQueueSheet, QueueView } from '../queue/queue.component';
import { OrdersView, ResultsView } from '../chart/chart-lists.component';
import type { OrderItem, ResultItem, ResultsPages } from '../resources/chart-lists.resource';
import type { QueueRef } from '../resources/queue.resource';
import type { QueueEntryRow } from '../resources/today.resource';
import { type PatientsList, PatientsView } from '../screens/patients.component';
import { type AppointmentRow, sortAppointments } from '../resources/appointments.resource';
import { failed, fixtureToday, loading, ok, people } from './fixtures';

// TASK-0015 "UI first": SYNTHETIC fixtures for appointments, queue, orders and results (design/<name>).
// Obviously fictitious people and TEST- identifiers only.

const fhirPatient = { name: [{ given: ['Asha'], family: 'Example' }], gender: 'female', birthDate: '1991-02-14', identifier: [{ value: 'TEST-000123' }] };
const noop = async () => undefined;

export function fixtureAppointments(now = new Date()): Array<AppointmentRow> {
  const at = (d: number, h: number, m: number) => dayjs(now).add(d, 'day').hour(h).minute(m).second(0).toISOString();
  const row = (i: number, p: number, start: string, status: string, service = 'Outpatient Department'): AppointmentRow => ({
    uuid: `ap-${i}`,
    start,
    end: dayjs(start).add(15, 'minute').toISOString(),
    status,
    service,
    serviceUuid: 'svc-opd',
    locationUuid: 'loc-a',
    locationName: 'OPD Block A',
    providers: ['Test Doctor-One'],
    patient: people[p],
  });
  return sortAppointments([
    row(1, 0, at(0, 8, 30), 'CheckedIn'),
    row(2, 2, at(0, 9, 0), 'CheckedIn', 'General Medicine service'),
    row(3, 3, at(0, 10, 15), 'Scheduled'),
    row(4, 4, at(0, 11, 0), 'Scheduled', 'Rehabilitation service'),
    row(5, 6, at(0, 11, 45), 'Scheduled'),
    row(6, 5, at(0, 7, 45), 'Missed'),
  ]);
}

const services = ok([
  { uuid: 'svc-gm', name: 'General Medicine service' },
  { uuid: 'svc-opd', name: 'Outpatient Department' },
  { uuid: 'svc-rehab', name: 'Rehabilitation service', durationMins: 30 },
]);

function PatientsAppointments({ appts = ok(fixtureAppointments()) as ReturnType<typeof ok<Array<AppointmentRow>>> }) {
  const [list, setList] = useState<PatientsList>('appointments');
  return (
    <PatientsView
      query=""
      onQuery={() => undefined}
      results={ok([])}
      recent={[]}
      today={ok(fixtureToday().visits)}
      locationName="OPD Block A"
      list={list}
      onList={setList}
      appointments={appts}
      onCheckIn={noop}
    />
  );
}

function PatientAppts({ book = false, empty = false }: { book?: boolean; empty?: boolean }) {
  const mine = fixtureAppointments()
    .filter((a) => a.patient.uuid === people[3].uuid)
    .concat([{ ...fixtureAppointments()[3], uuid: 'ap-next', start: dayjs().add(7, 'day').hour(9).minute(30).toISOString(), patient: people[3] }]);
  const view = (
    <PatientAppointmentsView
      patientUuid="fx-0004"
      patient={{ ...fhirPatient, name: [{ given: ['Jon'], family: 'Placeholder' }], gender: 'male', identifier: [{ value: 'TEST-000245' }] }}
      visit={null}
      appointments={ok(empty ? [] : mine)}
      services={services}
      defaultDurationMins={15}
      locationName="OPD Block A"
      online
      onCheckIn={noop}
      onBook={noop}
      initialBooking={book}
    />
  );
  return view;
}


const STATUSES = [
  { uuid: 'st-wait', name: 'Waiting' },
  { uuid: 'st-in', name: 'In Service' },
  { uuid: 'st-done', name: 'Finished Service' },
];
const PRIORITIES = [
  { uuid: 'pr-nu', name: 'Not Urgent' },
  { uuid: 'pr-u', name: 'Urgent' },
  { uuid: 'pr-e', name: 'Emergency' },
];
export const fixtureQueues: Array<QueueRef> = [
  { uuid: 'q-triage', name: 'Triage', locationUuid: 'loc-a', statuses: STATUSES, priorities: PRIORITIES },
  { uuid: 'q-consult', name: 'Consultation', locationUuid: 'loc-a', statuses: STATUSES, priorities: PRIORITIES },
];

export function fixtureQueueEntries(now = new Date()): Array<QueueEntryRow> {
  const ago = (m: number) => dayjs(now).subtract(m, 'minute').toISOString();
  const e = (i: number, p: number, queue: QueueRef, status: string, priority: string, startedAt: string, sortWeight = 0): QueueEntryRow => ({
    uuid: `qe-${i}`,
    status,
    statusUuid: STATUSES.find((s) => s.name === status)?.uuid,
    queue: queue.name,
    queueUuid: queue.uuid,
    priority,
    startedAt,
    sortWeight,
    patient: people[p],
  });
  const [tri, con] = fixtureQueues;
  return [
    e(1, 0, con, 'Waiting', 'Not Urgent', ago(42)),
    e(2, 2, con, 'Waiting', 'Urgent', ago(9), 1),
    e(3, 3, con, 'Waiting', 'Not Urgent', ago(25)),
    e(4, 1, con, 'In Service', 'Not Urgent', ago(60)),
    e(5, 4, tri, 'Waiting', 'Not Urgent', ago(5)),
  ];
}

function Queue({ entries = ok(fixtureQueueEntries()) as ReturnType<typeof ok<Array<QueueEntryRow>>>, queues = ok(fixtureQueues) as ReturnType<typeof ok<Array<QueueRef>>> }) {
  const [sel, setSel] = useState('q-consult');
  return (
    <QueueView
      queues={queues}
      entries={entries}
      selected={sel}
      onSelect={setSel}
      statusNames={{ waiting: ['Waiting'], consult: ['In Service'] }}
      online
      locationName="OPD Block A"
      onCallIn={noop}
      onDone={noop}
    />
  );
}

function AddQueue({ hasVisit = true }: { hasVisit?: boolean }) {
  return (
    <AddToQueueSheet
      open
      onClose={() => undefined}
      patientName="Asha Example"
      queues={ok(fixtureQueues)}
      hasVisit={hasVisit}
      visitTypes={ok([
        { uuid: 'vt-fac', name: 'Facility Visit' },
        { uuid: 'vt-opd', name: 'OPD Visit' },
      ])}
      defaultVisitTypeUuid="vt-fac"
      locationName="OPD Block A"
      waitingNames={['Waiting']}
      online
      onAdd={noop}
    />
  );
}


// TASK-0030: order types decide Labs / Meds / Other (core uuids, as in the config defaults)
export const FX_DRUG_TYPE = '131168f4-15f5-102d-96e4-000c29c2a5d7';
export const FX_TEST_TYPE = '52a447d3-a64a-11e3-9aeb-50e549534c5e';
export const FX_OTHER_CONCEPT = '5622AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
export const fxOrderKinds = { drugOrderTypeUuid: FX_DRUG_TYPE, testOrderTypeUuid: FX_TEST_TYPE, otherConceptUuid: FX_OTHER_CONCEPT };
export const fixtureOrders: Array<OrderItem> = [
  { uuid: 'o1', number: 'ORD-1', type: 'Drug Order', orderTypeUuid: FX_DRUG_TYPE, name: 'Test-amlodipine 5 mg', detail: '5 Milligram Oral Once daily 30 Days', activated: dayjs().subtract(3, 'day').toISOString(), expires: dayjs().add(27, 'day').toISOString(), urgency: 'ROUTINE', orderer: 'Test Doctor-One' },
  { uuid: 'o2', number: 'ORD-2', type: 'Drug Order', orderTypeUuid: FX_DRUG_TYPE, name: 'Test-paracetamol 500 mg', detail: '1000 Milligram Oral Thrice daily 5 Days', activated: dayjs().subtract(1, 'day').toISOString(), urgency: 'ROUTINE', orderer: 'Test Doctor-One' },
  { uuid: 'o3', number: 'ORD-3', type: 'Test Order', orderTypeUuid: FX_TEST_TYPE, name: 'Serum potassium', activated: dayjs().subtract(2, 'hour').toISOString(), urgency: 'STAT', orderer: 'Test Doctor-Two' },
  { uuid: 'o4', number: 'ORD-4', type: 'Test Order', orderTypeUuid: FX_TEST_TYPE, conceptUuid: FX_OTHER_CONCEPT, name: 'Other', instructions: 'Test physiotherapy review', activated: dayjs().subtract(1, 'hour').toISOString(), urgency: 'ROUTINE', orderer: 'Test Doctor-Two' },
];

export function fixtureResults(now = new Date()): Array<ResultItem> {
  const ago = (h: number) => dayjs(now).subtract(h, 'hour').toISOString();
  return [
    { id: 'r1', name: 'Serum potassium', value: '6.9', unit: 'mmol/L', interpretationCode: 'HH', effective: ago(2), range: '3.5–5.1' },
    { id: 'r2', name: 'Serum sodium', value: '142', unit: 'mmol/L', interpretationCode: 'N', effective: ago(2), range: '135–145' },
    { id: 'r3', name: 'Serum glucose', value: '182', unit: 'mg/dl', interpretationCode: 'H', effective: ago(26), range: '70–140' },
    { id: 'r4', name: 'Haemoglobin', value: '11.2', unit: 'g/dl', interpretationCode: 'L', effective: ago(50), range: '12–16' },
    { id: 'r5', name: 'Serum creatinine', value: '0.9', unit: 'mg/dl', interpretationCode: 'N', effective: ago(50), range: '0.6–1.2' },
  ];
}

function pages(data: Array<ResultItem> | undefined, over: Partial<ResultsPages> = {}): ResultsPages {
  return { data, total: data ? 233 : undefined, error: undefined, isLoading: !data, loadingMore: false, hasMore: Boolean(data?.length), loadMore: () => undefined, retry: () => undefined, ...over };
}

const chartCommon = {
  patientUuid: 'fx-0001',
  patient: fhirPatient,
  visit: { type: 'OPD visit', started: new Date().toISOString() },
  allergies: ok([{ id: 'a1', allergen: 'Penicillin', reactions: ['Hives'], severity: 'severe' as const, highCriticality: true }]),
  chartBasePath: '${openmrsSpaBase}patient/${patientUuid}/chart',
};

export const wireGalleryScreens: Record<string, () => React.ReactElement> = {
  'appointments-today': () => <PatientsAppointments />,
  'appointments-loading': () => <PatientsAppointments appts={loading()} />,
  'appointments-empty': () => <PatientsAppointments appts={ok([])} />,
  'appointments-error': () => <PatientsAppointments appts={failed()} />,
  'patient-appointments': () => <PatientAppts />,
  'patient-appointments-empty': () => <PatientAppts empty />,
  'patient-appointments-book': () => <PatientAppts book />,
  queue: () => <Queue />,
  'queue-loading': () => <Queue entries={loading()} queues={loading()} />,
  'queue-empty': () => <Queue entries={ok([])} />,
  'queue-error': () => <Queue entries={failed()} />,
  'queue-add': () => <AddQueue />,
  'queue-add-novisit': () => <AddQueue hasVisit={false} />,
  orders: () => <OrdersView {...chartCommon} dashboard="orders" orders={ok(fixtureOrders)} kinds={fxOrderKinds} />,
  'orders-loading': () => <OrdersView {...chartCommon} dashboard="orders" orders={loading()} />,
  'orders-empty': () => <OrdersView {...chartCommon} dashboard="orders" orders={ok([])} />,
  'orders-error': () => <OrdersView {...chartCommon} dashboard="orders" orders={failed()} />,
  results: () => <ResultsView {...chartCommon} dashboard="results" criticalCodes={['HH', 'LL', 'AA']} results={pages(fixtureResults())} />,
  'results-loading': () => <ResultsView {...chartCommon} dashboard="results" criticalCodes={['HH']} results={pages(undefined)} />,
  'results-empty': () => <ResultsView {...chartCommon} dashboard="results" criticalCodes={['HH']} results={pages([], { total: 0 })} />,
  'results-error': () => <ResultsView {...chartCommon} dashboard="results" criticalCodes={['HH']} results={pages(undefined, { error: Object.assign(new Error('x'), { response: { status: 500 } }), isLoading: false })} />,
};
