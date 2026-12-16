/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import SafetyStrip, { type SafetyStripProps } from './safety-strip.component';
import { PATIENT_UUID, tracked } from '../test-utils/fixtures';
import type { AllergyItem } from '../resources/patient-summary.resource';

const allergy = (id: string, allergen: string, severity: AllergyItem['severity'] = 'mild'): AllergyItem => ({
  id,
  allergen,
  reactions: ['Rash'],
  severity,
  highCriticality: false,
});

function setup(overrides: Partial<SafetyStripProps> = {}) {
  const props: SafetyStripProps = {
    patientUuid: PATIENT_UUID,
    chartBasePath: '${openmrsSpaBase}patient/${patientUuid}/chart',
    criticalCodes: ['HH', 'LL', 'AA'],
    allergies: tracked({ data: [] }),
    criticalResults: tracked({ data: [] }),
    flags: tracked({ data: [] }),
    ...overrides,
  };
  render(<SafetyStrip {...props} />);
  return props;
}

describe('SafetyStrip', () => {
  it('is a labelled region that is always rendered', () => {
    setup();
    expect(screen.getByRole('region', { name: 'Safety alerts' })).toBeInTheDocument();
  });

  it('shows a skeleton while loading, then "Loading allergies and alerts…" after 3 s', () => {
    jest.useFakeTimers();
    setup({ allergies: tracked({ isLoading: true }) });
    expect(screen.getByTestId('section-skeleton')).toBeInTheDocument();
    expect(screen.queryByText('Loading allergies and alerts…')).not.toBeInTheDocument();
    act(() => {
      jest.advanceTimersByTime(3100);
    });
    expect(screen.getByText('Loading allergies and alerts…')).toBeInTheDocument();
    jest.useRealTimers();
  });

  it('shows a blocking, non-dismissible error with retry when any safety call fails', async () => {
    const props = setup({ criticalResults: tracked({ error: new Error('x') }) });
    expect(screen.getByText(/Don't rely on this screen until they do/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /close/i })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(props.criticalResults.retry).toHaveBeenCalled();
  });

  it('shows "Allergies not recorded" with a Record action, never an empty space', () => {
    setup();
    expect(screen.getByText('Allergies not recorded')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Record' })).toBeInTheDocument();
  });

  it('lists allergies with severity word; all severe ones show even above 4; count + View all', () => {
    const data = [
      allergy('1', 'Dust'),
      allergy('2', 'Pollen'),
      allergy('3', 'Eggs'),
      allergy('4', 'Penicillin', 'severe'),
      allergy('5', 'Latex', 'severe'),
      allergy('6', 'Mold'),
    ];
    setup({ allergies: tracked({ data }) });
    expect(screen.getByText('Penicillin')).toBeInTheDocument();
    expect(screen.getByText('Latex')).toBeInTheDocument();
    expect(screen.getAllByText(/Severe/)).toHaveLength(2);
    expect(screen.getByText('(6)')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'View all 6 allergies' })).toBeInTheDocument();
    expect(screen.queryByText('Mold')).not.toBeInTheDocument();
  });

  it('shows critical results with value, unit and status word, and announces them', () => {
    setup({
      criticalResults: tracked({
        data: [{ id: 'o1', name: 'Potassium', value: '6.9', unit: 'mmol/L', interpretationCode: 'HH', effective: '2025-01-05T08:15:00Z' }],
      }),
    });
    expect(screen.getByText('Critical high', { selector: 'strong' })).toBeInTheDocument();
    expect(screen.getByText('6.9 mmol/L')).toHaveAttribute('aria-hidden', 'true');
    // TASK-0038 #12: screen readers hear the unit in words
    expect(screen.getByText('6.9 millimoles per litre')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('1 critical result: Potassium 6.9, Critical high');
  });

  it('shows patient flags as text with an icon', () => {
    setup({ flags: tracked({ data: [{ id: 'f', message: 'Fall risk' }] }) });
    expect(screen.getByRole('heading', { name: 'Patient flags' })).toBeInTheDocument();
    expect(screen.getByText('Fall risk')).toBeInTheDocument();
  });

  it('offline: says newer results are not shown; new patient: prompts to start', () => {
    setup({ offlineSince: new Date('2025-01-05T09:42:00Z'), newPatient: true });
    expect(screen.getByText(/Results since .* are not shown\./)).toBeInTheDocument();
    expect(screen.getByText(/New patient\. No history yet\./)).toBeInTheDocument();
  });
});

describe('TASK-0027 allergy words (FHIR AllergyIntolerance) and BUG-0005 later result', () => {
  it('"Allergy alert", never "Critical"; reaction severity words; "High risk" only for high criticality', () => {
    setup({
      allergies: tracked({
        data: [
          { ...allergy('a', 'Penicillin', 'severe'), highCriticality: true },
          allergy('b', 'Latex', 'moderate'),
          allergy('c', 'Dust', 'mild'),
        ],
      }),
    });
    expect(screen.getByText('Allergy alert')).toBeInTheDocument();
    expect(screen.queryByText('Critical')).not.toBeInTheDocument();
    // TASK-0036 #2: allergen, severity (icon + word badge), then reactions; severe first
    const row = (name: string) => screen.getByText(name).closest('li')!;
    expect(row('Penicillin')).toHaveTextContent('PenicillinSevereHigh riskRash');
    expect(row('Penicillin')).toHaveAttribute('aria-label', 'Allergy, Penicillin, severe, high risk, rash');
    expect(row('Penicillin').querySelector('[data-level="critical"]')).toHaveTextContent('Severe');
    expect(row('Latex')).toHaveTextContent('LatexModerateRash');
    expect(row('Latex').querySelector('[data-level="warning"]')).toHaveTextContent('Moderate');
    expect(row('Latex')).not.toHaveTextContent('High risk');
    expect(row('Dust')).toHaveTextContent('DustMildRash');
  });

  it('no known allergies vs not recorded are different states', () => {
    setup({ allergyStatus: 'none' });
    expect(screen.getByText('No known allergies')).toBeInTheDocument();
  });

  it('a critical result keeps showing with the later result alongside; empty says the window', () => {
    setup({
      criticalWindowHours: 72,
      criticalResults: tracked({
        data: [
          {
            id: 'k1',
            name: 'Serum potassium',
            value: '7.3',
            unit: 'mmol/L',
            interpretationCode: 'HH',
            effective: '2026-12-04T10:09:00Z',
            later: { id: 'k2', name: 'Serum potassium', value: '4.7', unit: 'mmol/L', interpretationCode: 'N', effective: '2026-12-04T10:39:00Z' },
          },
        ],
      }),
    });
    expect(screen.getByText(/later 4\.7 mmol\/L \(Normal\) at/)).toBeInTheDocument();
  });

  it('no critical results: says the rolling window', () => {
    setup({ criticalWindowHours: 72 });
    expect(screen.getByText('No critical results in the last 72 h.')).toBeInTheDocument();
  });

  it('TASK-0036 #2: no severity recorded = reactions only (with a separator); screen reader reads the allergy', () => {
    setup({ allergies: tracked({ data: [{ id: 'x', allergen: 'Bee stings', reactions: ['Hives', 'Swelling'], severity: 'unknown', highCriticality: false }] }) });
    const li = screen.getByText('Bee stings').closest('li')!;
    expect(li).toHaveTextContent('Bee stings · Hives, Swelling');
    expect(li.querySelector('[data-level]')).toBeNull();
    expect(li).toHaveAttribute('aria-label', 'Allergy, Bee stings, hives, swelling');
  });

  it('TASK-0036 #1: "no critical results" is one compact OK row, not an alert box; heading kept for screen readers', () => {
    setup({ criticalWindowHours: 72 });
    const ok = screen.getByText('No critical results in the last 72 h.');
    expect(ok.closest('[data-level]')).toHaveAttribute('data-level', 'success');
    expect(screen.getByRole('heading', { name: 'Critical results' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Safety alerts' })).toBeInTheDocument();
  });

  it('TASK-0036 #1: not recorded = one row with an inline Record action', async () => {
    setup({ onAddAllergy: jest.fn() });
    const row = screen.getByText('Allergies not recorded').closest('[data-level]')!;
    expect(row).toHaveAttribute('data-level', 'neutral');
    expect(row.querySelector('button')).toHaveTextContent('Record');
  });
});
