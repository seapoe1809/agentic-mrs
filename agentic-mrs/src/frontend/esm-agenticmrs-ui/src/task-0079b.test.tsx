/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// TASK-0079 / TASK-0080 follow-up: the chart Medicines screen and the Summary "Active medicines" section get the same
// read-only "Acknowledged by …" lines (OrderAckLines) and the nurse's Request stop (RequestStopSheet) as chart Orders,
// with the same gating (feature objects from useOrderAckFeature({ read }) / useRequestStopFeature). Mocked modules.
// Synthetic data only.
import React from 'react';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SWRConfig } from 'swr';
import { openmrsFetch, useConfig } from '@openmrs/esm-framework';
import { renderInApp } from './test-utils/render';
import { testConfig, tracked } from './test-utils/fixtures';
import { resetOrderAckProbeCache } from './resources/order-ack.resource';
import type { OrderAckFeature } from './components/order-ack.component';
import type { RequestStopFeature } from './chart/use-stop-order';
import { MedicinesView, type MedicinesViewProps } from './chart/medicines.component';
import { MedicationsSectionView } from './patient-summary/medications-section.component';
import type { MedicineRow } from './resources/medicines-history.resource';
import type { MedicationSummary } from './resources/patient-summary.resource';

const fetchMock = openmrsFetch as jest.Mock;
const configMock = useConfig as jest.Mock;

const DRUG = 'type-drug';
const TEST = 'type-test';
const ACK = '/ws/rest/v1/agenticmrs/orderack';
const P = '00000000-0000-4000-8000-0000000000d2';

const readOnly = (over: Partial<OrderAckFeature> = {}): OrderAckFeature => ({
  on: false,
  read: true,
  availability: 'available',
  keys: [],
  path: 'agenticmrs',
  types: { drugOrderTypeUuid: DRUG, testOrderTypeUuid: TEST },
  me: 'u-doc',
  ...over,
});
const stopFeature = (over: Partial<RequestStopFeature> = {}): RequestStopFeature => ({
  pending: {},
  path: 'agenticmrs',
  visitUuid: 'v-1',
  onSend: jest.fn(async () => undefined),
  onStale: jest.fn(),
  ...over,
});
const ack = (uuid: string, scope: string, name: string, voided = false) => ({
  uuid,
  scope,
  voided,
  dateAcknowledged: '2026-12-18T08:00:00.000+0000',
  acknowledgedBy: { uuid: `u-${uuid}`, person: { display: name } },
});
const ADA = { uuid: 'prov-doc', display: 'Ada Okafor', familyName: 'Okafor', givenName: 'Ada', person: { uuid: 'pe-1', display: 'Ada Okafor' }, identifier: 'DOC-1', label: 'Doctor' };

const ok = <T,>(data: T) => ({ data, error: undefined, isLoading: false, savedAt: undefined, retry: jest.fn() });
const med = (uuid: string, name: string, over: Partial<MedicineRow> = {}): MedicineRow =>
  ({ uuid, name, type: 'Drug Order', orderTypeUuid: DRUG, past: false, activated: '2026-12-20T08:00:00Z', ...over }) as MedicineRow;
const ROWS = [med('m-amox', 'Amoxicillin'), med('m-para', 'Paracetamol'), med('m-old', 'Old drug', { past: true, stopped: '2026-12-01T00:00:00Z', ended: '2026-12-01T00:00:00Z' })];

const ackReads = () => fetchMock.mock.calls.map((c) => String(c[0])).filter((u) => u.startsWith(`${ACK}?order=`));
const wrap = (ui: React.ReactElement) => renderInApp(<SWRConfig value={{ provider: () => new Map() }}>{ui}</SWRConfig>, `/patient/${P}/medicines`);
const meds = (over: Partial<MedicinesViewProps> = {}) => wrap(<MedicinesView {...({ patientUuid: P, medicines: ok(ROWS), ...over } as MedicinesViewProps)} />);

const summary = tracked<MedicationSummary>({
  data: {
    active: [
      { id: 'm-amox', name: 'Amoxicillin', dose: '500 mg', route: 'oral', frequency: 'thrice daily', highAlert: false },
      { id: 'm-para', name: 'Paracetamol', dose: '1 g', route: 'oral', frequency: 'twice daily', highAlert: false },
    ],
    everRecorded: true,
  },
});
const section = (over: Partial<React.ComponentProps<typeof MedicationsSectionView>> = {}) =>
  wrap(<MedicationsSectionView result={summary} patientUuid={P} chartBasePath="" online {...over} />);

beforeEach(() => {
  fetchMock.mockReset();
  configMock.mockReturnValue({ ...testConfig(), criticalAck: { path: 'agenticmrs' }, orders: { ...(testConfig().orders ?? {}), drugOrderTypeUuid: DRUG, testOrderTypeUuid: TEST } });
  resetOrderAckProbeCache();
  fetchMock.mockImplementation(async (url: string) => {
    if (url.startsWith(`${ACK}?order=`)) {
      return { data: { results: url.includes('m-amox') ? [ack('a1', 'pharmacist', 'Priya Exmple'), ack('a0', 'nurse', 'Old Undone', true)] : [] } };
    }
    if (url.includes('/pendingorder/cosigners/default')) {
      return { data: { cosigner: ADA, source: 'visit' } };
    }
    return { data: { results: [] } };
  });
});

describe('TASK-0080b chart Medicines: read-only "Acknowledged by …" lines', () => {
  it('active rows show the lines (voided dropped), no button; past rows ask nothing; one GET per active order', async () => {
    meds({ ack: readOnly() });
    expect(await screen.findByText(/^Acknowledged by Priya Exmple \(pharmacist\) · /)).toBeInTheDocument();
    expect(screen.queryByText(/Old Undone/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Acknowledge|Undo/ })).not.toBeInTheDocument();
    const reads = ackReads();
    expect(reads).toHaveLength(2);
    expect(reads.some((u) => u.includes('m-old'))).toBe(false);
  });

  it('feature absent or endpoint missing: nothing and no reads', async () => {
    const a = meds({ ack: readOnly({ read: false, availability: 'missing' }) });
    await waitFor(() => expect(screen.getByText('Amoxicillin')).toBeInTheDocument());
    a.unmount();
    meds({});
    await waitFor(() => expect(screen.getByText('Amoxicillin')).toBeInTheDocument());
    expect(screen.queryAllByTestId('order-ack-line')).toHaveLength(0);
    expect(ackReads()).toHaveLength(0);
  });
});

describe('TASK-0079b chart Medicines: the nurse\'s Request stop', () => {
  it('⋮, Request stop, a reason chip, Send for cosign (4 taps): one send with the drug order; then the quiet line', async () => {
    const rs = stopFeature();
    meds({ requestStop: rs, online: true });
    await userEvent.click(screen.getByRole('button', { name: 'Actions for Amoxicillin' }));
    await userEvent.click(within(screen.getByRole('dialog', { name: 'Amoxicillin' })).getByRole('button', { name: 'Request stop for Amoxicillin' }));
    const dialog = await screen.findByRole('dialog', { name: 'Request stop' });
    expect(await within(dialog).findByText('Ada Okafor')).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Patient refused' }));
    await userEvent.dblClick(within(dialog).getByRole('button', { name: 'Send for cosign' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(rs.onSend).toHaveBeenCalledTimes(1);
    expect(rs.onSend).toHaveBeenCalledWith(expect.objectContaining({ uuid: 'm-amox', orderTypeUuid: DRUG }), 'Patient refused', expect.objectContaining({ uuid: 'prov-doc' }));
    expect(screen.getByText('Stop requested · waiting for Ada Okafor')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Actions for Amoxicillin' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Actions for Paracetamol' })).toBeInTheDocument();
  });

  it('a stop already waiting (server list): the line, no second request; past rows never offer it', () => {
    meds({ requestStop: stopFeature({ pending: { 'm-amox': { pendingUuid: 'po-9', cosignerName: 'Ada Okafor' } } }) });
    expect(screen.getByText('Stop requested · waiting for Ada Okafor')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Actions for Amoxicillin' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Actions for Old drug' })).toBeNull();
  });

  it('nobody sees both: with direct Stop, the sheet has Stop and no Request stop', async () => {
    meds({ requestStop: stopFeature(), onStop: jest.fn(async () => undefined) });
    await userEvent.click(screen.getByRole('button', { name: 'Actions for Amoxicillin' }));
    const sheet = screen.getByRole('dialog', { name: 'Amoxicillin' });
    expect(within(sheet).getByRole('button', { name: 'Stop Amoxicillin' })).toBeInTheDocument();
    expect(within(sheet).queryByRole('button', { name: /^Request stop/ })).toBeNull();
  });

  it('feature off (server < 1.9.0 or not a cosign persona): no ⋮ for a nurse without Change dose', () => {
    meds({});
    expect(screen.queryByRole('button', { name: /^Actions for / })).toBeNull();
    expect(screen.queryByRole('button', { name: /Request stop/ })).toBeNull();
  });

  it('offline: Send is off with plain words', async () => {
    meds({ requestStop: stopFeature(), online: false });
    await userEvent.click(screen.getByRole('button', { name: 'Actions for Paracetamol' }));
    await userEvent.click(screen.getByRole('button', { name: 'Request stop for Paracetamol' }));
    const dialog = await screen.findByRole('dialog', { name: 'Request stop' });
    expect(within(dialog).getByText('Offline. Connect to send a stop request.')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Send for cosign' })).toBeDisabled();
  });
});

describe('TASK-0079b / 0080b Summary "Active medicines"', () => {
  it('read-only ack lines on the shown rows, one GET per row', async () => {
    section({ ack: readOnly() });
    expect(await screen.findByText(/^Acknowledged by Priya Exmple \(pharmacist\) · /)).toBeInTheDocument();
    expect(ackReads()).toHaveLength(2);
    expect(screen.queryByRole('button', { name: /^Acknowledge|Undo/ })).not.toBeInTheDocument();
  });

  it('nurse: ⋮, Request stop, chip, Send; one send as a drug order; then the line and no ⋮ on that row', async () => {
    const rs = stopFeature();
    section({ requestStop: rs });
    await userEvent.click(screen.getByRole('button', { name: 'Actions for Paracetamol' }));
    await userEvent.click(screen.getByRole('button', { name: 'Request stop for Paracetamol' }));
    const dialog = await screen.findByRole('dialog', { name: 'Request stop' });
    await within(dialog).findByText('Ada Okafor');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Side effect' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Send for cosign' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(rs.onSend).toHaveBeenCalledTimes(1);
    expect(rs.onSend).toHaveBeenCalledWith(expect.objectContaining({ uuid: 'm-para', orderTypeUuid: DRUG, name: 'Paracetamol' }), 'Side effect', expect.anything());
    expect(screen.getByText('Stop requested · waiting for Ada Okafor')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Actions for Paracetamol' })).toBeNull();
  });

  it('nobody sees both: with direct Stop the sheet offers Stop only', async () => {
    section({ requestStop: stopFeature(), onStop: jest.fn(async () => undefined) });
    await userEvent.click(screen.getByRole('button', { name: 'Actions for Amoxicillin' }));
    expect(screen.getByRole('button', { name: 'Stop Amoxicillin' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Request stop/ })).toBeNull();
  });

  it('pending from the server: the line on the row', () => {
    section({ requestStop: stopFeature({ pending: { 'm-amox': { pendingUuid: 'po-1', cosignerName: 'Ada Okafor' } } }) });
    expect(screen.getByText('Stop requested · waiting for Ada Okafor')).toBeInTheDocument();
  });
});
