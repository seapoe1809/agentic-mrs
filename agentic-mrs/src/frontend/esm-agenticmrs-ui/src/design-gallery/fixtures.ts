/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import dayjs from 'dayjs';
import type { TrackedResult } from '../resources/use-tracked-swr';
import type { CriticalResultRow, DayCount, PendingBill, PersonLite, QueueEntryRow, VisitRow } from '../resources/today.resource';

// SYNTHETIC design fixtures (TASK-0011 "UI first"). Obviously fictitious people ("Example", "Sample",
// "Test"), TEST- identifiers, Synthea-shaped records. Shown only on ${openmrsSpaBase}agenticmrs/design/*.
// Never real patient data.

export function ok<T>(data: T): TrackedResult<T> {
  return { data, error: undefined, isLoading: false, savedAt: new Date(), retry: () => undefined };
}
export function loading<T>(): TrackedResult<T> {
  return { data: undefined, error: undefined, isLoading: true, savedAt: undefined, retry: () => undefined };
}
export function failed<T>(status = 500): TrackedResult<T> {
  const error = Object.assign(new Error('fixture error'), { response: { status } });
  return { data: undefined, error, isLoading: false, savedAt: undefined, retry: () => undefined };
}

export const people: Array<PersonLite> = [
  { uuid: 'fx-0001', name: 'Asha Example', gender: 'F', age: 35, birthdate: '1991-02-14', identifier: 'TEST-000123' },
  { uuid: 'fx-0002', name: 'Ravi Sample', gender: 'M', age: 62, birthdate: '1964-06-02', identifier: 'TEST-000187' },
  { uuid: 'fx-0003', name: 'Meera Testcase', gender: 'F', age: 8, birthdate: '2018-09-20', identifier: 'TEST-000201' },
  { uuid: 'fx-0004', name: 'Jon Placeholder', gender: 'M', age: 41, birthdate: '1985-01-11', identifier: 'TEST-000245' },
  { uuid: 'fx-0005', name: 'Lena Fixture', gender: 'F', age: 29, birthdate: '1997-03-30', identifier: 'TEST-000256' },
  { uuid: 'fx-0006', name: 'Omar Dummy', gender: 'M', age: 73, birthdate: '1953-11-05', identifier: 'TEST-000270' },
  { uuid: 'fx-0007', name: 'Priya Mockley', gender: 'F', age: 51, birthdate: '1975-07-19', identifier: 'TEST-000288' },
];

export function fixtureToday(now = new Date()) {
  const at = (h: number, m: number) => dayjs(now).hour(h).minute(m).second(0).toISOString();
  const visits: Array<VisitRow> = [
    { uuid: 'v1', patient: people[0], start: at(8, 5), type: 'OPD' },
    { uuid: 'v2', patient: people[1], start: at(8, 40), type: 'OPD' },
    { uuid: 'v3', patient: people[2], start: at(9, 10), type: 'OPD' },
    { uuid: 'v4', patient: people[3], start: at(9, 25), type: 'OPD' },
    { uuid: 'v5', patient: people[4], start: at(7, 50), stop: at(8, 30), type: 'OPD' },
    { uuid: 'v6', patient: people[5], start: at(7, 30), stop: at(8, 10), type: 'OPD' },
    { uuid: 'v7', patient: people[6], start: at(9, 45), type: 'OPD' },
  ];
  const queue: Array<QueueEntryRow> = [
    { uuid: 'q1', status: 'Waiting', queue: 'Triage', startedAt: dayjs(now).subtract(25, 'minute').toISOString(), patient: people[0], priority: 'Not urgent' },
    { uuid: 'q2', status: 'Waiting', queue: 'Consultation', startedAt: dayjs(now).subtract(12, 'minute').toISOString(), patient: people[2], priority: 'Priority' },
    { uuid: 'q3', status: 'In Service', queue: 'Consultation', startedAt: dayjs(now).subtract(40, 'minute').toISOString(), patient: people[1] },
  ];
  const history: Array<DayCount> = [9, 6, 11, 14, 8, 12, 7].map((count, i) => ({
    date: dayjs(now).subtract(6 - i, 'day').format('YYYY-MM-DD'),
    count,
  }));
  const bills: Array<PendingBill> = [
    { uuid: 'b1', created: at(8, 35), patient: people[4] },
    { uuid: 'b2', created: at(8, 12), patient: people[5] },
  ];
  const critical: Array<CriticalResultRow> = [
    {
      id: 'o1',
      name: 'Potassium',
      value: '6.9',
      unit: 'mmol/L',
      interpretationCode: 'HH',
      effective: at(9, 2),
      patientUuid: people[1].uuid,
      patientName: people[1].name,
    },
  ];
  return { visits, queue, history, bills, critical };
}
