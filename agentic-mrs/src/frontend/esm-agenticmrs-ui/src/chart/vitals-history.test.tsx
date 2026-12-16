/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { VitalsHistoryView, type VitalsHistoryViewProps } from './vitals-history.component';
import { mapVitalsHistory, vitalsHistoryUrl } from '../resources/vitals-history.resource';
import type { FhirObservation } from '../resources/fhir-types';
import type { VitalsConceptConfig } from '../config-schema';
import { failed, loading, ok } from '../design-gallery/fixtures';
import { renderInApp } from '../test-utils/render';

const NOW = new Date('2026-12-05T12:00:00Z');
const C: VitalsConceptConfig = {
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

const obs = (id: string, concept: string, value: number, unit: string, at: string, enc?: string, code?: string): FhirObservation => ({
  id,
  code: { coding: [{ code: concept }, { system: 'https://cielterminology.org', code: '5087' }] },
  valueQuantity: { value, unit },
  effectiveDateTime: at,
  ...(enc ? { encounter: { reference: `Encounter/${enc}` } } : {}),
  ...(code ? { interpretation: [{ coding: [{ code }] }] } : {}),
});

// Newest first, as the server sorts them (_sort=-date).
const bundle: Array<FhirObservation> = [
  obs('s2', 'c-sys', 168, 'mmHg', '2026-12-05T10:00:00Z', 'e2', 'H'),
  obs('d2', 'c-dia', 102, 'mmHg', '2026-12-05T10:00:00Z', 'e2', 'H'),
  obs('p2', 'c-pulse', 128, 'beats/min', '2026-12-05T10:00:00Z', 'e2', 'HH'),
  obs('s1', 'c-sys', 120, 'mmHg', '2026-12-01T09:00:00Z', 'e1', 'N'),
  obs('d1', 'c-dia', 80, 'mmHg', '2026-12-01T09:00:00Z', 'e1'),
  obs('p1', 'c-pulse', 72, 'beats/min', '2026-12-01T09:00:00Z', 'e1', 'N'),
  obs('x1', 'c-other', 5, 'mmol/L', '2026-12-01T09:00:00Z', 'e1'),
];

const patient = { name: [{ given: ['Asha'], family: 'Example' }], gender: 'female', birthDate: '1991-02-14', identifier: [{ value: 'TEST-000123' }] };

function setup(over: Partial<VitalsHistoryViewProps> = {}, route = '/patient/p1/vitals/history') {
  const props: VitalsHistoryViewProps = {
    patientUuid: 'p1',
    patient,
    history: { ...ok(mapVitalsHistory(bundle, C)), page: { fetched: 7, complete: true, capped: false } },
    ranges: ok({ 'c-pulse': { concept: 'c-pulse', units: 'beats/min', lowNormal: 60, hiNormal: 100 } }),
    concepts: C,
    criticalCodes: ['HH', 'LL'],
    unitLabels: { 'beats/min': 'bpm' },
    now: NOW,
    ...over,
  };
  return { props, ...renderInApp(<VitalsHistoryView {...props} />, route) };
}

describe('vitals history resource (parity #3)', () => {
  it('pairs systolic/diastolic by encounter, keeps server order and flags, drops unknown concepts', () => {
    const h = mapVitalsHistory(bundle, C);
    expect(h.bp?.map((r) => r.value)).toEqual(['168/102', '120/80']);
    expect(h.bp?.[0].interpretations).toEqual(['H', 'H']);
    expect(h.pulse?.map((r) => [r.value, r.unit, r.interpretations[0]])).toEqual([
      ['128', 'beats/min', 'HH'],
      ['72', 'beats/min', 'N'],
    ]);
    expect(Object.keys(h).sort()).toEqual(['bp', 'pulse']);
  });

  it('a lone half of BP shows a dash, never a guessed number', () => {
    const h = mapVitalsHistory([obs('s9', 'c-sys', 140, 'mmHg', '2026-12-02T09:00:00Z')], C);
    expect(h.bp?.[0].value).toBe('140/–');
  });

  it('reads the configured concepts over FHIR, newest first, paged at the server maximum', () => {
    const url = vitalsHistoryUrl('p1', C)!;
    expect(url).toContain('/Observation?patient=p1&code=c-sys,c-dia,c-pulse');
    expect(url).toContain('_sort=-date&_count=100');
    expect(vitalsHistoryUrl('', C)).toBeNull();
  });
});

describe('VitalsHistoryView', () => {
  it('opens on the vital from the link, newest first, flag as icon + word, server range and unit label', () => {
    setup({}, '/patient/p1/vitals/history?vital=pulse');
    expect(screen.getByRole('heading', { level: 1, name: 'Vitals history' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /HR/ })).toHaveAttribute('aria-pressed', 'true');
    const list = screen.getByRole('list', { name: 'Heart rate' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows[0]).toHaveAccessibleName(/^128 bpm, Critical high, /);
    expect(within(rows[0]).getByText('Critical high')).toBeInTheDocument();
    expect(rows[1]).toHaveAccessibleName(/^72 bpm, /);
    expect(screen.getByText('Normal 60–100 bpm')).toBeInTheDocument();
  });

  it('chips switch the vital; BP shows pairs; a vital with no range says so', async () => {
    setup({}, '/patient/p1/vitals/history?vital=pulse');
    await userEvent.click(screen.getByRole('button', { name: /BP/ }));
    expect(screen.getByTestId('location')).toHaveTextContent('vital=bp');
    const rows = within(screen.getByRole('list', { name: 'Blood pressure' })).getAllByRole('listitem');
    expect(rows[0]).toHaveAccessibleName(/^168\/102 mmHg, High, /);
    expect(screen.getByText('No normal range is set for this patient.')).toBeInTheDocument();
    // TASK-0038 #14: vitals with no readings wait behind "Show all"
    expect(screen.queryByRole('button', { name: /Temp/ })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Show all/ }));
    await userEvent.click(screen.getByRole('button', { name: /Temp/ }));
    expect(screen.getByText('No temperature readings recorded.')).toBeInTheDocument();
  });

  it('BP range: both server ranges, the shared unit once', () => {
    setup({
      ranges: ok({
        'c-sys': { concept: 'c-sys', units: 'mmHg', lowNormal: 100, hiNormal: 120 },
        'c-dia': { concept: 'c-dia', units: 'mmHg', lowNormal: 60, hiNormal: 80 },
      }),
    });
    expect(screen.getByText('Normal systolic 100–120, diastolic 60–80 mmHg')).toBeInTheDocument();
  });

  it('loading, error (retry) and empty (record) states', async () => {
    const { unmount } = setup({ history: loading() });
    expect(screen.getByLabelText('Loading vitals history')).toBeInTheDocument();
    unmount();
    const retry = jest.fn();
    const r2 = setup({ history: { ...failed(), retry } });
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(retry).toHaveBeenCalled();
    r2.unmount();
    const onRecord = jest.fn();
    setup({ history: ok({}), onRecord });
    expect(screen.getByText('No vitals recorded for this patient yet.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Record vitals' }));
    expect(onRecord).toHaveBeenCalled();
  });

  it('says when the list stopped at the page cap', () => {
    setup({ history: { ...ok(mapVitalsHistory(bundle, C)), page: { fetched: 500, total: 640, complete: false, capped: true } } });
    expect(screen.getByText('Showing the first 500 of 640.')).toBeInTheDocument();
  });
});
