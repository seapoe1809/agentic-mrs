/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { navigate, openmrsFetch, useConfig } from '@openmrs/esm-framework';
import { PATIENT_UUID, testConfig, tracked } from '../test-utils/fixtures';
import type { MedicationSummary } from '../resources/patient-summary.resource';
import MedicationsSection from './medications-section.component';

// TASK-0036 follow-ups: compact Active medicines rows (one ⋮ per row -> actions sheet), Add in the section head,
// EmptyNote for an empty list. Synthetic data only.
const chart = '${openmrsSpaBase}patient/${patientUuid}/chart';
const fetchMock = openmrsFetch as jest.Mock;

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({ data: { results: [] } });
  (useConfig as jest.Mock).mockReturnValue(testConfig());
  (navigate as jest.Mock).mockClear();
});

const meds: MedicationSummary = {
  active: [
    { id: 'm1', name: 'Test-drug A', dose: '650.0 mg', route: 'oral', frequency: 'thrice daily', highAlert: true },
    { id: 'm2', name: 'Test-drug B', dose: '500 mg', highAlert: false },
    { id: 'm3', name: 'Test-drug C', dose: '5 mg', highAlert: false },
  ],
  everRecorded: true,
};
const result = () => ({ ...tracked<MedicationSummary>({ data: meds }), page: { fetched: 3, complete: true } }) as never;

describe('Active medicines: compact rows', () => {
  it('each row has ONE actions button; no inline Renew / Change dose / Stop; high-alert badge stays visible', () => {
    render(<MedicationsSection result={result()} patientUuid={PATIENT_UUID} chartBasePath={chart} onStop={jest.fn()} onAdd={jest.fn()} />);
    const region = screen.getByRole('region', { name: /Active medicines/ });
    const rows = within(region).getAllByRole('listitem');
    expect(rows).toHaveLength(3);
    rows.forEach((row) => expect(within(row).getAllByRole('button')).toHaveLength(1));
    expect(within(region).queryByRole('button', { name: /^Renew |^Change dose|^Stop / })).not.toBeInTheDocument();
    expect(within(region).getByText('High-alert')).toBeInTheDocument();
    expect(within(region).getByText('650 mg · oral · thrice daily')).toBeInTheDocument();
  });

  it('Renew in 2 taps (⋮, Renew) opens the order form prefilled; nothing written', async () => {
    render(<MedicationsSection result={result()} patientUuid={PATIENT_UUID} chartBasePath={chart} onStop={jest.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Actions for Test-drug A' }));
    const sheet = screen.getByRole('dialog', { name: 'Test-drug A' });
    expect(within(sheet).getByText('650 mg · oral · thrice daily')).toBeInTheDocument();
    await userEvent.click(within(sheet).getByRole('button', { name: 'Renew Test-drug A' }));
    expect(navigate).toHaveBeenCalledWith({ to: expect.stringContaining('orders/new?renew=m1') });
    expect(fetchMock.mock.calls.filter(([, o]) => o?.method && o.method !== 'GET')).toHaveLength(0);
  });

  it('Change dose from the sheet; Stop from the sheet opens the stop confirm', async () => {
    const onStop = jest.fn(() => Promise.resolve());
    render(<MedicationsSection result={result()} patientUuid={PATIENT_UUID} chartBasePath={chart} onStop={onStop} />);
    await userEvent.click(screen.getByRole('button', { name: 'Actions for Test-drug B' }));
    await userEvent.click(screen.getByRole('button', { name: 'Change dose of Test-drug B' }));
    expect(navigate).toHaveBeenCalledWith({ to: expect.stringContaining('orders/new?change=m2') });
    await userEvent.click(screen.getByRole('button', { name: 'Actions for Test-drug B' }));
    await userEvent.click(screen.getByRole('button', { name: 'Stop Test-drug B' }));
    expect(screen.queryByRole('dialog', { name: 'Test-drug B' })).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Stop this medicine?' })).toBeInTheDocument();
    expect(onStop).not.toHaveBeenCalled();
  });

  it('Add medicine sits in the section head (one sm button, name "Add medicine")', async () => {
    const onAdd = jest.fn();
    render(<MedicationsSection result={result()} patientUuid={PATIENT_UUID} chartBasePath={chart} onAdd={onAdd} />);
    const head = screen.getByRole('heading', { name: /Active medicines/ }).parentElement as HTMLElement;
    await userEvent.click(within(head).getByRole('button', { name: 'Add medicine' }));
    expect(onAdd).toHaveBeenCalledTimes(1);
  });

  it('empty: one plain line (EmptyNote, no NOTE alert box); Add stays in the head', () => {
    render(
      <MedicationsSection
        result={tracked<MedicationSummary>({ data: { active: [], everRecorded: false } })}
        patientUuid={PATIENT_UUID}
        chartBasePath={chart}
        onAdd={jest.fn()}
      />,
    );
    const line = screen.getByText('Medicines not recorded.');
    expect(line.tagName).toBe('P');
    expect(screen.queryByText(/^note$/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    const head = screen.getByRole('heading', { name: /Active medicines/ }).parentElement as HTMLElement;
    expect(within(head).getByRole('button', { name: 'Add medicine' })).toBeInTheDocument();
  });
});
