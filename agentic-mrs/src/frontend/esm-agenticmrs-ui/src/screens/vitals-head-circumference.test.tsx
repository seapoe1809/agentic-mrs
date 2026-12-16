/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useSession } from '@openmrs/esm-framework';
import { VitalsView } from './vitals.component';
import { ok } from '../design-gallery/fixtures';
import { renderInApp } from '../test-utils/render';
import type { VitalsConceptConfig } from '../config-schema';
import { ageMonths, buildFlowsheetObs, fieldsForAge, normalizeFlowsheet } from '../resources/flowsheet.resource';

// TASK-0038 #5: head circumference on Record vitals, only for children under 2 years (knowledgebase `maxAgeMonths`).
// Test-only placeholder concept; the real field lives in knowledgebase/clinical/flowsheet-fields.json.

const concepts = { weight: 'c-wt', height: 'c-ht', bmi: 'c-bmi' } as VitalsConceptConfig;
const flowsheet = normalizeFlowsheet({
  groups: [
    {
      id: 'biometrics',
      label: 'Biometrics',
      fields: [
        { id: 'weight', type: 'vital', vitalsKey: 'weight' },
        { id: 'headCircumference', label: 'Head circumference', type: 'number', concept: 'c-hc', unit: 'cm', min: 10, max: 100, decimals: 1, maxAgeMonths: 24 },
      ],
    },
  ],
});

const iso = (d: Date) => d.toISOString().slice(0, 10);
const monthsAgo = (m: number) => {
  const d = new Date();
  d.setDate(1);
  d.setMonth(d.getMonth() - m);
  return iso(d);
};
const person = (birthDate: string) => ({ name: [{ given: ['Test'], family: 'Child-Example' }], gender: 'female', birthDate, identifier: [{ value: 'T-38-HC' }] });

function setup(birthDate: string) {
  const onSave = jest.fn(() => Promise.resolve());
  renderInApp(
    <VitalsView
      patientUuid="p1"
      patient={person(birthDate)}
      visit={ok({ uuid: 'v1', type: 'OPD visit', started: '2026-12-03T08:00:00Z' })}
      allergies={ok([])}
      latest={ok({ latest: {}, history: {} })}
      ranges={ok({})}
      concepts={concepts}
      unitLabels={{}}
      chartBasePath="${openmrsSpaBase}patient/${patientUuid}/chart"
      online
      onSave={onSave}
      flowsheet={flowsheet}
    />,
    '/patient/p1/vitals',
  );
  return { onSave };
}

beforeEach(() => {
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { display: 'admin' } });
});

describe('TASK-0038 #5 head circumference field (under 2 years only)', () => {
  it('normalizeFlowsheet keeps maxAgeMonths; fieldsForAge keeps the field under 24 months only, unknown age hides it', () => {
    const hc = flowsheet.groups[0].fields.find((f) => f.id === 'headCircumference')!;
    expect(hc.maxAgeMonths).toBe(24);
    const now = new Date(2026, 11, 9);
    const ids = (b?: string) => fieldsForAge(flowsheet.groups, b, now).flatMap((g) => g.fields.map((f) => f.id));
    expect(ids('2025-06-01')).toEqual(['weight', 'headCircumference']);
    expect(ids('2024-12-10')).toEqual(['weight', 'headCircumference']); // 23 months, the day before turning 2
    expect(ids('2024-12-09')).toEqual(['weight']); // 2nd birthday
    expect(ids('1990-01-01')).toEqual(['weight']);
    expect(ids(undefined)).toEqual(['weight']);
    expect(ageMonths('2024-12-10', now)).toBe(23);
    // a group with only age-limited fields disappears for older patients
    const only = normalizeFlowsheet({ groups: [{ id: 'g', label: 'G', fields: [flowsheet.groups[0].fields[1]].map((f) => ({ ...f, concept: 'c-hc', unit: 'cm', min: 10, max: 100 })) }] });
    expect(fieldsForAge(only.groups, '1990-01-01', now)).toEqual([]);
  });

  it('a 10-month-old sees "Head circumference, cm"; 44.5 is saved as an obs on the configured concept', async () => {
    const { onSave } = setup(monthsAgo(10));
    const input = screen.getByLabelText(/^Head circumference/);
    await userEvent.type(input, '44.5');
    await userEvent.click(screen.getByRole('button', { name: 'Save vitals' }));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ headCircumference: 44.5 }));
    expect(buildFlowsheetObs(flowsheet.groups, { headCircumference: 44.5 })).toEqual([expect.objectContaining({ concept: 'c-hc', value: 44.5 })]);
  });

  it('out of the 10-100 cm range says it cannot be right and does not save', async () => {
    const { onSave } = setup(monthsAgo(10));
    await userEvent.type(screen.getByLabelText(/^Head circumference/), '150');
    expect(screen.getByText(/150 cm can't be right/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Save vitals' }));
    expect(onSave).not.toHaveBeenCalled();
  });

  it('a 3-year-old does not see the field (adults: unit test above)', () => {
    setup(monthsAgo(36));
    expect(screen.queryByLabelText(/^Head circumference/)).not.toBeInTheDocument();
    expect(screen.getByLabelText(/^Weight/)).toBeInTheDocument();
  });
});
