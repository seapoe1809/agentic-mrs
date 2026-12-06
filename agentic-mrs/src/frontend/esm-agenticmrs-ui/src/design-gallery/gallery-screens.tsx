/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useState } from 'react';
import { LoginView } from '../screens/login.component';
import { MoreView } from '../screens/more.component';
import { PatientsView } from '../screens/patients.component';
import { TasksView } from '../screens/tasks.component';
import { VitalsView } from '../screens/vitals.component';
import type { VitalsConceptConfig } from '../config-schema';
import { failed, fixtureToday, loading, ok, people } from './fixtures';
import { navGalleryScreens } from './nav-gallery';
import { wireGalleryScreens } from './wire-gallery';

// SYNTHETIC fixtures only (see ./fixtures.ts). design/<name> renders each screen without the backend.

const concepts: VitalsConceptConfig = {
  systolicBloodPressure: 'c-sys',
  diastolicBloodPressure: 'c-dia',
  pulse: 'c-pulse',
  temperature: 'c-temp',
  respiratoryRate: 'c-rr',
  oxygenSaturation: 'c-spo2',
  weight: 'c-wt',
  height: 'c-ht',
  bmi: 'c-bmi',
};
// Fixture ranges are placeholders to exercise the UI states; real ranges always come from the backend.
const ranges = Object.fromEntries(
  (
    [
      ['c-sys', 'mmHg', 100, 140, 85, 180, 0, 250, false],
      ['c-dia', 'mmHg', 55, 90, 40, 120, 0, 150, false],
      ['c-pulse', 'beats/min', 55, 100, 45, 130, 0, 230, false],
      ['c-temp', 'DEG C', 35, 37.7, null, 39, 25, 43, true],
      ['c-rr', 'breaths/min', 12, 18, 8, 26, 0, 99, false],
      ['c-spo2', '%', 95, null, 90, null, 0, 100, true],
      ['c-wt', 'kg', null, null, null, null, 0, 250, true],
      ['c-ht', 'cm', null, null, null, null, 10, 272, true],
    ] as Array<[string, string, number | null, number | null, number | null, number | null, number, number, boolean]>
  ).map(([concept, units, lowNormal, hiNormal, lowCritical, hiCritical, lowAbsolute, hiAbsolute, allowDecimal]) => [
    concept,
    { concept, units, lowNormal, hiNormal, lowCritical, hiCritical, lowAbsolute, hiAbsolute, allowDecimal },
  ]),
);
const unitLabels = { 'DEG C': '°C', 'beats/min': 'bpm', 'breaths/min': '/min' };
const fhirPatient = {
  name: [{ given: ['Asha'], family: 'Example' }],
  gender: 'female',
  birthDate: '1991-02-14',
  identifier: [{ value: 'TEST-000123' }],
};
const latest = ok({
  latest: {
    systolicBloodPressure: { id: 'x1', name: 'Systolic', value: '128', unit: 'mmHg', effective: new Date(Date.now() - 2 * 864e5).toISOString() },
    pulse: { id: 'x2', name: 'Pulse', value: '84', unit: 'beats/min', effective: new Date(Date.now() - 2 * 864e5).toISOString() },
  },
  history: {},
});

function Patients({ q = '' }: { q?: string }) {
  const [query, setQuery] = useState(q);
  const fx = fixtureToday();
  return (
    <PatientsView
      query={query}
      onQuery={setQuery}
      results={q ? ok(people.slice(0, 4)) : ok([])}
      recent={people.slice(4, 6)}
      today={ok(fx.visits)}
      locationName="OPD Block A"
    />
  );
}

function Vitals({ visit = true, draft }: { visit?: boolean; draft?: Partial<Record<keyof VitalsConceptConfig, number>> }) {
  return (
    <VitalsView
      patientUuid="fx-0001"
      patient={fhirPatient}
      visit={ok(visit ? { uuid: 'v1', type: 'OPD visit', started: new Date().toISOString() } : null)}
      allergies={ok([{ id: 'a1', allergen: 'Penicillin', reactions: ['Hives'], severity: 'severe', highCriticality: true }])}
      latest={latest}
      ranges={ok(ranges)}
      concepts={concepts}
      unitLabels={unitLabels}
      chartBasePath="${openmrsSpaBase}patient/${patientUuid}/chart"
      online
      onSave={async () => undefined}
      draft={draft}
    />
  );
}

const noop = async () => undefined;

export const galleryScreens: Record<string, () => React.ReactElement> = {
  patients: () => <Patients />,
  'patients-search': () => <Patients q="exa" />,
  tasks: () => {
    const fx = fixtureToday();
    return <TasksView critical={ok(fx.critical)} queue={ok(fx.queue)} bills={ok(fx.bills)} criticalCodes={['HH', 'LL']} waitingNames={['Waiting']} locationName="OPD Block A" />;
  },
  'tasks-empty': () => <TasksView critical={ok([])} queue={failed(404)} bills={loading()} criticalCodes={['HH']} waitingNames={['Waiting']} />,
  more: () => (
    <MoreView
      userName="Nurse Sample"
      userDetail="nurse.sample · Nurse"
      locationName="OPD Block A"
      locationUuid="l1"
      locations={ok([
        { uuid: 'l1', name: 'OPD Block A' },
        { uuid: 'l2', name: 'Ward 2' },
      ])}
      onPickLocation={noop}
      onSignOut={() => undefined}
    />
  ),
  login: () => <LoginView step="credentials" busy={false} online locations={loading()} onSubmit={() => undefined} onPickLocation={() => undefined} />,
  'login-error': () => (
    <LoginView step="credentials" busy={false} online error="wrong-credentials" locations={loading()} onSubmit={() => undefined} onPickLocation={() => undefined} />
  ),
  'login-location': () => (
    <LoginView
      step="location"
      busy={false}
      online
      locations={ok([
        { uuid: 'l1', name: 'OPD Block A' },
        { uuid: 'l2', name: 'Ward 2' },
        { uuid: 'l3', name: 'Mobile Clinic' },
      ])}
      onSubmit={() => undefined}
      onPickLocation={() => undefined}
    />
  ),
  vitals: () => <Vitals />,
  'vitals-novisit': () => <Vitals visit={false} />,
  // TASK-0013: assistant draft (review tier) prefilled, still range-checked, human Save
  'vitals-draft': () => <Vitals draft={{ systolicBloodPressure: 150, diastolicBloodPressure: 95, pulse: 88, temperature: 37.9 }} />,
  ...navGalleryScreens,
  ...wireGalleryScreens,
};
