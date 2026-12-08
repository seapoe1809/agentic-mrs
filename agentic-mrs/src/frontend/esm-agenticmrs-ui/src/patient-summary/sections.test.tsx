/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { navigate } from '@openmrs/esm-framework';
import MedicationsSection from './medications-section.component';
import VitalsSection from './vitals-section.component';
import ConditionsSection from './conditions-section.component';
import { PATIENT_UUID, tracked } from '../test-utils/fixtures';
import type { MedicationSummary, VitalsSummary, ConditionSummary } from '../resources/patient-summary.resource';

const chart = '${openmrsSpaBase}patient/${patientUuid}/chart';

describe('MedicationsSection', () => {
  const r = (p = {}) => render(<MedicationsSection result={tracked<MedicationSummary>(p)} patientUuid={PATIENT_UUID} chartBasePath={chart} />);
  it('loading', () => {
    r({ isLoading: true });
    expect(screen.getByTestId('section-skeleton')).toBeInTheDocument();
  });
  it('error with retry', () => {
    r({ error: new Error('x') });
    expect(screen.getByText("Medicines didn't load. Try again.")).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });
  it('distinguishes none from not recorded', () => {
    const { unmount } = r({ data: { active: [], everRecorded: false } });
    expect(screen.getByText('Medicines not recorded.')).toBeInTheDocument();
    unmount();
    r({ data: { active: [], everRecorded: true } });
    expect(screen.getByText('No active medicines.')).toBeInTheDocument();
  });
  it('shows the first 3, high-alert tagged, then "View all"', () => {
    const active = ['A', 'B', 'C', 'D'].map((n, i) => ({ id: n, name: `Drug ${n}`, dose: '5 mg', route: 'oral', highAlert: i === 0 }));
    r({ data: { active, everRecorded: true } });
    expect(screen.getByText('Drug A')).toBeInTheDocument();
    expect(screen.getByText('High-alert')).toBeInTheDocument();
    expect(screen.queryByText('Drug D')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'View all 4 medicines' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: /Active medicines/ })).toBeInTheDocument();
  });
  it('W-07: medicine orders not all read -> warning, never "No active medicines"', () => {
    const page = { fetched: 100, total: 240, complete: false, capped: false, pageError: new Error('x') };
    const { unmount } = render(
      <MedicationsSection result={{ ...tracked<MedicationSummary>({ data: { active: [], everRecorded: true } }), page }} patientUuid={PATIENT_UUID} chartBasePath={chart} />,
    );
    expect(screen.getByText('Not all medicine orders loaded (100 read).')).toBeInTheDocument();
    expect(screen.queryByText('No active medicines.')).not.toBeInTheDocument();
    unmount();
    render(
      <MedicationsSection
        result={{ ...tracked<MedicationSummary>({ data: { active: [{ id: 'm', name: 'Drug A', highAlert: false }], everRecorded: true } }), page }}
        patientUuid={PATIENT_UUID}
        chartBasePath={chart}
      />,
    );
    expect(screen.getByText('Drug A')).toBeInTheDocument();
    expect(screen.getByText(/An active medicine may be missing/)).toBeInTheDocument();
  });

  it('offline stamp', () => {
    render(
      <MedicationsSection
        result={tracked<MedicationSummary>({ data: { active: [], everRecorded: true } })}
        patientUuid={PATIENT_UUID}
        chartBasePath={chart}
        savedAtStamp={new Date()}
      />,
    );
    expect(screen.getByText(/Saved at \d\d:\d\d/)).toBeInTheDocument();
  });
});

describe('VitalsSection', () => {
  const onRecord = jest.fn();
  const r = (p = {}, now?: Date) =>
    render(
      <VitalsSection
        result={tracked<VitalsSummary>(p)}
        criticalCodes={['HH', 'LL']}
        staleHours={24}
        unitLabels={{ 'DEG C': '°C' }}
        onRecord={onRecord}
        now={now}
      />,
    );
  it('loading and error', () => {
    const { unmount } = r({ isLoading: true });
    expect(screen.getByTestId('section-skeleton')).toBeInTheDocument();
    unmount();
    r({ error: new Error('x') });
    expect(screen.getByText("Vitals didn't load. Try again.")).toBeInTheDocument();
  });
  it('empty offers "Record vitals"', async () => {
    r({ data: { latest: {}, history: {} } });
    expect(screen.getByText('No vitals recorded for this patient yet.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Record vitals' }));
    expect(onRecord).toHaveBeenCalled();
  });
  it('renders value + unit + flag word, BP combined, stale label', () => {
    r(
      {
        data: {
          latest: {
            systolicBloodPressure: { id: 's', name: 'SBP', value: '168', unit: 'mmHg', interpretationCode: 'H' },
            diastolicBloodPressure: { id: 'd', name: 'DBP', value: '102', unit: 'mmHg', interpretationCode: 'H' },
            oxygenSaturation: { id: 'o', name: 'SpO2', value: '82', unit: '%', interpretationCode: 'LL' },
            temperature: { id: 't', name: 'Temp', value: '37.2', unit: 'DEG C' },
          },
          history: { oxygenSaturation: [95, 90, 82] },
          lastRecorded: '2026-11-30T09:30:00Z',
        },
      },
      new Date('2026-12-03T12:00:00Z'),
    );
    expect(screen.getByRole('group', { name: 'BP, 168/102 mmHg, High' })).toBeInTheDocument();
    expect(screen.getByText('High')).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'SpO₂, 82 %, Critical low' })).toBeInTheDocument();
    expect(screen.getByText('Critical low')).toBeInTheDocument();
    // human-friendly unit from config, never "DEG C"
    expect(screen.getByRole('group', { name: 'Temp, 37.2 °C' })).toBeInTheDocument();
    expect(screen.queryByText(/DEG C/)).not.toBeInTheDocument();
    expect(screen.getAllByTestId('sparkline')).toHaveLength(1);
    // TASK-0036 #5: stale = age in words + date in the head, an "Old" badge and the recorded time
    expect(screen.getByText('3 days ago')).toBeInTheDocument();
    expect(screen.getByTestId('vitals-stale')).toHaveTextContent('OldRecorded 30 Nov 09:30. Not today’s values.');
  });
  it('vitals history (parity #3): a tile opens that vital, "All readings" opens the list', async () => {
    const onOpenHistory = jest.fn();
    render(
      <VitalsSection
        result={tracked<VitalsSummary>({
          data: { latest: { pulse: { id: 'p', name: 'Pulse', value: '72', unit: 'beats/min' } }, history: {}, lastRecorded: '2026-12-03T09:30:00Z' },
        })}
        criticalCodes={['HH', 'LL']}
        staleHours={24}
        unitLabels={{}}
        onOpenHistory={onOpenHistory}
        now={new Date('2026-12-03T12:00:00Z')}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'HR, 72 beats/min. Show history' }));
    expect(onOpenHistory).toHaveBeenLastCalledWith('pulse');
    await userEvent.click(screen.getByRole('button', { name: 'All readings' }));
    expect(onOpenHistory).toHaveBeenLastCalledWith();
  });
});

describe('ConditionsSection', () => {
  const r = (p = {}) => render(<ConditionsSection result={tracked<ConditionSummary>(p)} patientUuid={PATIENT_UUID} chartBasePath={chart} />);
  it('loading, error, empty and list', () => {
    const a = r({ isLoading: true });
    expect(screen.getByTestId('section-skeleton')).toBeInTheDocument();
    a.unmount();
    const b = r({ error: new Error('x') });
    expect(screen.getByText("Problems didn't load. Try again.")).toBeInTheDocument();
    b.unmount();
    const c = r({ data: { active: [], everRecorded: false } });
    expect(screen.getByText('Problems not recorded.')).toBeInTheDocument();
    c.unmount();
    r({ data: { active: [{ id: '1', name: 'Hypertension', since: '2020-01-01' }], everRecorded: true } });
    expect(screen.getByText('Hypertension')).toBeInTheDocument();
    expect(screen.getByText('Since 1 Jan 2020')).toBeInTheDocument();
  });
});
