/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { openmrsFetch } from '@openmrs/esm-framework';
import { ALLERGY_BATCH, SafetyFlagsProvider, StaticSafetyFlags, fetchAllergyFlags, foldAllergies } from './safety-flags.resource';
import PatientRow from '../screens/patient-row.component';
import { List } from '../kit/collections.component';
import { people } from '../design-gallery/fixtures';

const fetchMock = openmrsFetch as jest.Mock;
beforeEach(() => fetchMock.mockReset());

const allergy = (patient: string, extra: Record<string, unknown> = {}) => ({ resource: { id: `a-${patient}-${Math.random()}`, patient: { reference: `Patient/${patient}` }, ...extra } });

describe('safety indicators per row (W-16)', () => {
  it('folds active allergies per patient; severe = high criticality or severe reaction; inactive ignored', () => {
    const out = foldAllergies([
      allergy('p1').resource,
      allergy('p1', { reaction: [{ severity: 'severe' }] }).resource,
      allergy('p2', { criticality: 'low' }).resource,
      allergy('p3', { clinicalStatus: { coding: [{ code: 'inactive' }] } }).resource,
    ] as never);
    expect(out).toEqual({ p1: { count: 2, severe: true }, p2: { count: 1, severe: false } });
  });

  it('no N+1: one OR-list request per 50 patients, not one per row', async () => {
    const uuids = Array.from({ length: 120 }, (_, i) => `p${i}`);
    const fetcher = jest.fn((url: string) => Promise.resolve({ data: url.includes('p0,') ? { total: 1, entry: [allergy('p0')] } : { total: 0, entry: [] } }));
    const res = await fetchAllergyFlags(uuids, fetcher);
    expect(fetcher).toHaveBeenCalledTimes(Math.ceil(120 / ALLERGY_BATCH));
    expect(fetcher.mock.calls[0][0]).toContain(`AllergyIntolerance?patient=${uuids.slice(0, 50).join(',')}&_count=100`);
    expect(res.allergies).toEqual({ p0: { count: 1, severe: false } });
    expect(res.checked.size).toBe(120);
  });

  it('a failed batch leaves those patients "not checked" (the others still show)', async () => {
    const uuids = Array.from({ length: 60 }, (_, i) => `p${i}`);
    const fetcher = jest.fn((url: string) => (url.includes('p50') ? Promise.reject(new Error('down')) : Promise.resolve({ data: { total: 0, entry: [] } })));
    const res = await fetchAllergyFlags(uuids, fetcher);
    expect(res.checked.has('p1')).toBe(true);
    expect(res.checked.has('p55')).toBe(false);
  });

  it('row: icon + word badges, also in the spoken name; failed lookup = "Allergies not checked"', () => {
    render(
      <StaticSafetyFlags value={{ allergies: { 'fx-0001': { count: 1, severe: true } }, checked: new Set(['fx-0001', 'fx-0002']), critical: new Set(['fx-0002']), loading: false }}>
        <List>
          <PatientRow patient={people[0]} onOpen={jest.fn()} />
          <PatientRow patient={people[1]} onOpen={jest.fn()} />
          <PatientRow patient={people[2]} onOpen={jest.fn()} />
        </List>
      </StaticSafetyFlags>,
    );
    expect(screen.getByRole('button', { name: /^Asha Example, .*Severe allergy$/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Ravi Sample, .*Critical result$/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Meera Testcase, .*Allergies not checked$/ })).toBeInTheDocument();
    expect(screen.getByText('Severe allergy').closest('[data-level]')).toHaveAttribute('data-level', 'critical');
  });

  it('provider: one batched request for the whole list', async () => {
    fetchMock.mockResolvedValue({ data: { total: 1, entry: [allergy('fx-0001')] } });
    render(
      <SafetyFlagsProvider uuids={people.map((p) => p.uuid)} critical={[]}>
        <List>
          {people.map((p) => (
            <PatientRow key={p.uuid} patient={p} onOpen={jest.fn()} />
          ))}
        </List>
      </SafetyFlagsProvider>,
    );
    await waitFor(() => expect(screen.getByText('Allergies')).toBeInTheDocument());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Allergies not checked')).not.toBeInTheDocument();
  });
});
