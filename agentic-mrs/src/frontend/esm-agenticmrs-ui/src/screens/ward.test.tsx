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
import { WardView, type WardViewProps, WardsView } from './ward.component';
import {
  adtSupport,
  buildAdmitBody,
  buildDischargeBody,
  buildTransferRequestBody,
  mapAdmissions,
  mapBeds,
  mapEmrConfig,
  mapRequests,
  mapWards,
} from '../resources/ward.resource';
import { failed, loading, ok } from '../design-gallery/fixtures';
import { renderInApp } from '../test-utils/render';

const NOW = new Date('2026-12-05T12:00:00Z');
const wards = mapWards({
  results: [
    { ward: { uuid: 'w2', display: 'Ward 2' }, totalBeds: 0, occupiedBeds: 0 },
    { ward: { uuid: 'w1', display: 'Ward 1' }, totalBeds: 4, occupiedBeds: 1 },
  ],
});
const inpatients = mapAdmissions({
  results: [
    {
      visit: { uuid: 'v1' },
      patient: { uuid: 'p1', display: 'TEST-1 - Asha Example' },
      currentInpatientLocation: { uuid: 'w1', display: 'Ward 1' },
      encounterAssigningToCurrentInpatientLocation: { encounterDatetime: '2026-12-05T08:00:00.000+0000' },
      firstAdmissionOrTransferEncounter: { encounterDatetime: '2026-12-04T08:00:00.000+0000' },
      currentInpatientRequest: null,
    },
    {
      visit: { uuid: 'v2' },
      patient: { uuid: 'p2', display: 'TEST-2 - Ben Example' },
      currentInpatientLocation: { uuid: 'w1', display: 'Ward 1' },
      encounterAssigningToCurrentInpatientLocation: { encounterDatetime: '2026-12-05T09:00:00.000+0000' },
      currentInpatientRequest: { dispositionType: 'TRANSFER', dispositionLocation: { display: 'Ward 2' } },
    },
  ],
});
const requests = mapRequests({
  results: [
    {
      dispositionType: 'ADMIT',
      disposition: { display: 'Admit to hospital' },
      dispositionLocation: { uuid: 'w1', display: 'Ward 1' },
      patient: { uuid: 'p3', display: 'TEST-3 - Cara Example' },
      visit: { uuid: 'v3' },
      dispositionEncounter: { uuid: 'e3', encounterDatetime: '2026-12-05T10:00:00.000+0000', location: { display: 'Outpatient Clinic' }, encounterProviders: [{ encounterRole: { uuid: 'role' }, provider: { display: 'P-1 - Dr Test' } }] },
    },
    {
      dispositionType: 'TRANSFER',
      dispositionLocation: { uuid: 'w2', display: 'Ward 2' },
      patient: { uuid: 'p2', display: 'TEST-2 - Ben Example' },
      visit: { uuid: 'v2' },
      dispositionEncounter: { uuid: 'e2', encounterDatetime: '2026-12-05T11:00:00.000+0000', location: { display: 'Ward 1' } },
    },
  ],
}, ['role']);
const beds = mapBeds({
  bedLayouts: [
    { bedId: 12, bedUuid: 'b10', bedNumber: '10', status: 'AVAILABLE', patients: [] },
    { bedId: 2, bedUuid: 'b2', bedNumber: '2', status: 'OCCUPIED', patients: [{ uuid: 'p1', person: { display: 'Asha Example' } }] },
  ],
});
const config = mapEmrConfig({
  admissionEncounterType: { uuid: 'adm' },
  transferWithinHospitalEncounterType: { uuid: 'xfer' },
  exitFromInpatientEncounterType: { uuid: 'dis' },
  transferRequestEncounterType: { uuid: 'treq' },
  clinicianEncounterRole: { uuid: 'role' },
  dispositions: [
    { type: 'ADMIT', conceptCode: 'CIEL:168619' },
    { type: 'TRANSFER', conceptCode: 'CIEL:167731' },
  ],
  dispositionDescriptor: { dispositionSetConcept: { uuid: 'set' }, dispositionConcept: { uuid: 'disp' }, internalTransferLocationConcept: { uuid: 'loc' } },
});

function setup(over: Partial<WardViewProps> = {}) {
  const props: WardViewProps = {
    ward: wards[0],
    wards: ok(wards),
    inpatients: ok(inpatients),
    requests: ok(requests),
    beds: ok(beds),
    showBeds: true,
    config: ok(config),
    online: true,
    can: { admit: true, transfer: true, discharge: true },
    onAdmit: jest.fn(() => Promise.resolve()),
    onTransfer: jest.fn(() => Promise.resolve()),
    onDischarge: jest.fn(() => Promise.resolve()),
    now: NOW,
    ...over,
  };
  return { props, ...renderInApp(<WardView {...props} />, '/ward/w1') };
}
const chip = (name: string) => within(screen.getByRole('group', { name: 'Ward view' })).getByRole('button', { name: new RegExp(`^${name}`) });

describe('Wards and beds (TASK-0026 P8)', () => {
  it('mapping: wards sorted, beds by number, patient name/ID split, request from/to, emrapi config, payloads', () => {
    expect(wards.map((w) => w.name)).toEqual(['Ward 1', 'Ward 2']);
    expect(beds.map((b) => b.number)).toEqual(['2', '10']);
    expect(inpatients[1]).toMatchObject({ patientName: 'Ben Example', patientId: 'TEST-2', request: { type: 'TRANSFER', to: 'Ward 2' } });
    expect(requests[0]).toMatchObject({ type: 'ADMIT', fromName: 'Outpatient Clinic', toUuid: 'w1', requestedBy: 'Dr Test', visitUuid: 'v3' });
    // TASK-0042 #7: `request` (admission request from the chart) needs admissionLocationConcept, absent in this fixture
    expect(adtSupport(config)).toEqual({ admit: true, discharge: true, transfer: true, request: false });
    expect(adtSupport(mapEmrConfig({ admissionEncounterType: { uuid: 'a' } }))).toEqual({ admit: false, discharge: false, transfer: false, request: false });
    expect(buildAdmitBody(requests[0], 'w1', config, { providerUuid: 'prov' })).toEqual({
      patient: 'p3',
      encounterType: 'adm',
      location: 'w1',
      visit: 'v3',
      encounterProviders: [{ provider: 'prov', encounterRole: 'role' }],
    });
    expect(buildAdmitBody(requests[1], 'w2', config, {}).encounterType).toBe('xfer'); // accepting a transfer
    expect(buildDischargeBody(inpatients[0], 'w1', config, {})).toEqual({ patient: 'p1', encounterType: 'dis', location: 'w1', visit: 'v1' });
    expect(buildTransferRequestBody(inpatients[0], 'w1', 'w2', config, {}).obs).toEqual([
      { concept: 'set', groupMembers: [{ concept: 'loc', value: 'w2' }, { concept: 'disp', value: 'CIEL:167731' }] },
    ]);
  });

  it('ward list: patients, beds used and waiting requests per ward; tap opens the ward', async () => {
    const onOpen = jest.fn();
    renderInApp(<WardsView wards={{ ...ok(wards), bedsModule: true }} inpatients={ok(inpatients)} requests={ok(requests)} onOpen={onOpen} />, '/ward');
    const row = screen.getByRole('button', { name: 'Open Ward 1' });
    expect(row).toHaveTextContent('2 patients · 1 of 4 beds used');
    expect(row).toHaveTextContent('1 waiting');
    await userEvent.click(row);
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ uuid: 'w1' }));
  });

  it('ward: patients with bed and open request; beds tab; requests tab → Admit is one write', async () => {
    const { props } = setup();
    expect(chip('Patients')).toHaveTextContent('2');
    const list = screen.getByRole('list', { name: 'Patients' });
    expect(within(list).getByRole('button', { name: 'Open Asha Example' })).toHaveTextContent('Bed 2');
    expect(within(list).getByText('Transfer requested')).toBeInTheDocument();
    await userEvent.click(chip('Beds'));
    expect(screen.getByRole('list', { name: 'Beds' })).toHaveTextContent('Bed 10Free');
    await userEvent.click(chip('Requests'));
    await userEvent.click(screen.getByRole('button', { name: 'Open request for Cara Example' }));
    const sheet = screen.getByRole('dialog', { name: 'Admission request' });
    expect(within(sheet).getByText('Outpatient Clinic')).toBeInTheDocument();
    await userEvent.dblClick(within(sheet).getByRole('button', { name: 'Admit to Ward 1' }));
    expect(props.onAdmit).toHaveBeenCalledTimes(1);
    expect(props.onAdmit).toHaveBeenCalledWith(expect.objectContaining({ patientUuid: 'p3' }), expect.any(Function));
  });

  it('discharge saved, bed perhaps still taken: the next step says so and frees it in one tap', async () => {
    const onFreeBed = jest.fn().mockResolvedValue(undefined);
    setup({ onDischarge: jest.fn().mockResolvedValue('bed-not-freed'), onFreeBed });
    await userEvent.click(screen.getByRole('button', { name: 'Open Asha Example' }));
    await userEvent.click(within(screen.getByRole('dialog', { name: 'Asha Example' })).getByRole('button', { name: 'Discharge' }));
    await userEvent.click(within(screen.getByRole('dialog', { name: 'Asha Example' })).getByRole('button', { name: 'Confirm discharge' }));
    const next = await screen.findByRole('dialog', { name: 'Asha Example discharged' });
    expect(within(next).getByText('Bed 2 may still be marked taken.')).toBeInTheDocument();
    expect(within(next).queryByText(/Bed 2 is free/)).toBeNull();
    await userEvent.click(within(next).getByRole('button', { name: 'Free bed 2' }));
    expect(onFreeBed).toHaveBeenCalledTimes(1);
    expect(await within(next).findByText(/Bed 2 is free/)).toBeInTheDocument();
    expect(within(next).queryByRole('button', { name: 'Free bed 2' })).toBeNull();
  });

  it('discharge asks first, frees the bed, one write; transfer needs a ward, then one write', async () => {
    const { props } = setup();
    await userEvent.click(screen.getByRole('button', { name: 'Open Asha Example' }));
    let sheet = screen.getByRole('dialog', { name: 'Asha Example' });
    await userEvent.click(within(sheet).getByRole('button', { name: 'Discharge' }));
    expect(within(sheet).getByText(/Bed 2 is freed/)).toBeInTheDocument();
    expect(props.onDischarge).not.toHaveBeenCalled();
    await userEvent.dblClick(within(sheet).getByRole('button', { name: 'Confirm discharge' }));
    expect(props.onDischarge).toHaveBeenCalledTimes(1);
    expect(props.onDischarge).toHaveBeenCalledWith(expect.objectContaining({ patientUuid: 'p1' }), expect.objectContaining({ id: 2 }), expect.any(Function));

    await userEvent.click(screen.getByRole('button', { name: 'Open Asha Example' }));
    sheet = screen.getByRole('dialog', { name: 'Asha Example' });
    await userEvent.click(within(sheet).getByRole('button', { name: 'Transfer' }));
    await userEvent.click(within(sheet).getByRole('button', { name: 'Request transfer' }));
    expect(within(sheet).getByText('Choose a ward.')).toBeInTheDocument();
    expect(within(sheet).queryByRole('radio', { name: 'Ward 1' })).not.toBeInTheDocument(); // not to itself
    await userEvent.click(within(sheet).getByRole('radio', { name: 'Ward 2' }));
    await userEvent.click(within(sheet).getByRole('button', { name: 'Request transfer' }));
    expect(props.onTransfer).toHaveBeenCalledWith(expect.objectContaining({ patientUuid: 'p1' }), expect.objectContaining({ uuid: 'w2' }), expect.any(Function));
  });

  it('a pending transfer cannot be requested twice; persona 0 or missing server metadata hides writes', async () => {
    const a = setup();
    await userEvent.click(screen.getByRole('button', { name: 'Open Ben Example' }));
    expect(within(screen.getByRole('dialog', { name: 'Ben Example' })).getByRole('button', { name: 'Transfer' })).toBeDisabled();
    a.unmount();
    const b = setup({ can: { admit: false, transfer: false, discharge: false } });
    await userEvent.click(screen.getByRole('button', { name: 'Open Asha Example' }));
    expect(screen.queryByRole('button', { name: /^(Transfer|Discharge)$/ })).not.toBeInTheDocument();
    b.unmount();
    setup({ config: ok(mapEmrConfig({})) });
    await userEvent.click(chip('Requests'));
    await userEvent.click(screen.getByRole('button', { name: 'Open request for Cara Example' }));
    expect(screen.queryByRole('button', { name: /^Admit to/ })).not.toBeInTheDocument();
  });

  it('loading, empty, error + retry, offline (no write), no beds module', async () => {
    const a = setup({ inpatients: loading() });
    expect(screen.getByLabelText('Loading ward')).toBeInTheDocument();
    a.unmount();
    const b = setup({ inpatients: ok([]), showBeds: false });
    expect(screen.getByText('No patients on this ward.')).toBeInTheDocument();
    expect(within(screen.getByRole('group', { name: 'Ward view' })).queryByRole('button', { name: /^Beds/ })).not.toBeInTheDocument();
    b.unmount();
    const err = { ...failed<typeof inpatients>(), retry: jest.fn() };
    const c = setup({ inpatients: err });
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(err.retry).toHaveBeenCalled();
    c.unmount();
    const { props, unmount } = setup({ online: false });
    await userEvent.click(screen.getByRole('button', { name: 'Open Asha Example' }));
    expect(screen.getByText('Offline. Connect to admit, transfer or discharge.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Discharge' })).toBeDisabled();
    expect(props.onDischarge).not.toHaveBeenCalled();
    unmount();
    renderInApp(<WardsView wards={{ ...ok(wards), bedsModule: false }} inpatients={ok([])} requests={ok([])} onOpen={jest.fn()} />, '/ward');
    expect(screen.getByText(/Bed management is not installed/)).toBeInTheDocument();
  });
});
