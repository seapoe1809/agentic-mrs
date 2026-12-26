/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DispensingView, type DispensingViewProps } from './dispensing.component';
import {
  type FhirMedicationRequest,
  FULFILLER_STATUS_URL,
  FulfillerStatusNotSaved,
  buildDispensePayload,
  buildStatusDispensePayload,
  dispenseProblems,
  mapPrescriptions,
  mapValueSet,
  splitPatientDisplay,
} from '../resources/dispensing.resource';
import { failed, loading, ok } from '../design-gallery/fixtures';
import { renderInApp } from '../test-utils/render';

const NOW = new Date('2026-12-05T12:00:00Z');

const mr = (id: string, drug: string, at: string, over: Partial<FhirMedicationRequest> = {}): FhirMedicationRequest => ({
  resourceType: 'MedicationRequest',
  id,
  status: 'active',
  priority: 'routine',
  identifier: [{ value: `ORD-${id}` }],
  medicationReference: { reference: `Medication/drug-${id}`, display: drug },
  subject: { reference: `Patient/pt-${id}`, display: `Asha Example (OpenMRS ID: TEST-${id})` },
  encounter: { reference: `Encounter/enc-${id}` },
  requester: { display: 'Dr Test' },
  authoredOn: at,
  dosageInstruction: [
    {
      text: 'After food',
      timing: { code: { text: 'Once daily' }, repeat: { duration: 30, durationUnit: 'd' } },
      route: { text: 'Oral' },
      doseAndRate: [{ doseQuantity: { value: 5, unit: 'Milligram' } }],
    },
  ],
  dispenseRequest: { quantity: { value: 30, unit: 'Tablet', code: 'tab' }, numberOfRepeatsAllowed: 0, validityPeriod: { start: at } },
  ...over,
});
const fs = (code: string) => ({ extension: [{ url: FULFILLER_STATUS_URL, valueCode: code }] });

const resources = [
  { resourceType: 'Encounter', id: 'enc-1' },
  mr('1', 'Amlodipine 5mg', '2026-12-05T08:00:00Z'),
  mr('2', 'Metformin 500mg', '2026-12-05T09:00:00Z', { priority: 'stat' }),
  mr('3', 'Paracetamol 500mg', '2026-12-04T08:00:00Z'),
  mr('4', 'Ibuprofen 400mg', '2026-12-04T09:00:00Z', fs('ON_HOLD')),
  mr('5', 'Aspirin 75mg', '2026-12-03T08:00:00Z', fs('DECLINED')),
  mr('6', 'Atenolol 50mg', '2026-12-03T09:00:00Z', { status: 'cancelled' }),
  mr('7', 'Old order', '2026-08-01T09:00:00Z'),
  {
    resourceType: 'MedicationDispense',
    id: 'md-3',
    status: 'completed',
    authorizingPrescription: [{ reference: 'MedicationRequest/3' }],
    quantity: { value: 20, unit: 'Tablet' },
    whenHandedOver: '2026-12-04T10:00:00Z',
    performer: [{ actor: { display: 'PH-1 - Pat Pharmacist' } }],
  },
  {
    resourceType: 'MedicationDispense',
    id: 'md-4',
    status: 'on-hold',
    authorizingPrescription: [{ reference: 'MedicationRequest/4' }],
    whenHandedOver: '2026-12-04T10:00:00Z',
    statusReasonCodeableConcept: { coding: [{ code: 'r1', display: 'Medications unavailable' }] },
  },
];
const rows = mapPrescriptions(resources, 90, NOW);

const reasons = [
  { code: 'r1', display: 'Medications unavailable' },
  { code: 'r2', display: 'Allergy' },
];
const VS = { pauseReason: 'vs-pause', closeReason: 'vs-close', substitutionType: 'vs-type', substitutionReason: 'vs-reason' };

const chip = (name: string) => within(screen.getByRole('group', { name: 'Prescription status' })).getByRole('button', { name: new RegExp(`^${name}`) });

function setup(over: Partial<DispensingViewProps> = {}, allergies = ok([{ id: 'a1', allergen: 'Penicillin', reactions: ['Rash'], severity: 'severe' as const, highCriticality: true }])) {
  const props: DispensingViewProps = {
    worklist: ok(rows),
    days: 90,
    online: true,
    can: { dispense: true, pause: true, close: true, substitute: true },
    hooks: {
      useAllergies: () => allergies,
      useValueSet: (uuid) => (uuid ? ok(uuid === 'vs-type' ? [{ code: 't1', display: 'Generic composition substitution' }] : reasons) : loading()),
      useSubstitutes: (ref) => (ref ? ok([{ code: 'Medication/alt', display: 'Amlodipine 10mg' }]) : loading()),
    },
    valueSets: VS,
    onDispense: jest.fn(() => Promise.resolve()),
    onStatusChange: jest.fn(() => Promise.resolve()),
    onRetryStatus: jest.fn(() => Promise.resolve()),
    now: NOW,
    ...over,
  };
  return { props, ...renderInApp(<DispensingView {...props} />, '/dispensing') };
}

describe('Dispensing (TASK-0026 P7)', () => {
  it('mapping: four buckets from order status, fulfiller status, dispenses and expiry; STAT then oldest; value sets', () => {
    expect(rows.map((r) => [r.uuid, r.status, r.closedWhy])).toEqual([
      ['2', 'toDispense', undefined],
      ['4', 'paused', undefined],
      ['1', 'toDispense', undefined],
      ['3', 'dispensed', undefined],
      ['6', 'closed', 'cancelled'],
      ['5', 'closed', 'declined'],
      ['7', 'closed', 'expired'],
    ]);
    const r3 = rows.find((r) => r.uuid === '3')!;
    expect(r3).toMatchObject({ patientName: 'Asha Example', patientId: 'TEST-3', dispensed: 20, dose: '5 Milligram — Oral — Once daily — for 30 d' });
    expect(r3.dispenses[0]).toMatchObject({ status: 'completed', by: 'Pat Pharmacist' });
    expect(splitPatientDisplay('No id here')).toEqual({ name: 'No id here' });
    expect(
      mapValueSet({
        compose: {
          include: [
            { concept: [{ code: 'u1', display: 'A' }, { code: 'u1', display: 'A' }] },
            { system: 'https://cielterminology.org', concept: [{ code: '1', display: 'A' }] },
          ],
        },
      }),
    ).toEqual([{ code: 'u1', display: 'A' }]);
  });

  it('payloads: dispense in the order units (with substitution), pause/close with reason; entry checks', () => {
    const p = rows.find((r) => r.uuid === '1')!;
    const who = { providerUuid: 'prov', locationUuid: 'loc' };
    const body = buildDispensePayload(p, { quantity: ' 30 ', substitute: false }, who, NOW);
    expect(body).toMatchObject({
      resourceType: 'MedicationDispense',
      status: 'completed',
      authorizingPrescription: [{ reference: 'MedicationRequest/1', type: 'MedicationRequest' }],
      medicationReference: { reference: 'Medication/drug-1' },
      performer: [{ actor: { reference: 'Practitioner/prov' } }],
      location: { reference: 'Location/loc' },
      whenHandedOver: NOW.toISOString(),
      whenPrepared: NOW.toISOString(),
      quantity: { value: 30, unit: 'Tablet', code: 'tab' },
      substitution: { wasSubstituted: false },
    });
    const sub = buildDispensePayload(
      p,
      { quantity: '10', substitute: true, substituteRef: 'Medication/alt', substituteName: 'Amlodipine 10mg', substitutionType: 't1', substitutionReason: 'r1' },
      who,
      NOW,
    );
    expect(sub.medicationReference).toEqual({ reference: 'Medication/alt', display: 'Amlodipine 10mg' });
    expect(sub.substitution).toEqual({ wasSubstituted: true, type: { coding: [{ code: 't1' }] }, reason: [{ coding: [{ code: 'r1' }] }] });
    expect(buildStatusDispensePayload(p, 'pause', 'r1', {}, NOW)).toMatchObject({ status: 'on-hold', statusReasonCodeableConcept: { coding: [{ code: 'r1' }] } });
    expect(buildStatusDispensePayload(p, 'close', 'r2', {}, NOW)).toMatchObject({ status: 'declined' });
    expect(buildStatusDispensePayload(p, 'close', 'r2', {}, NOW)).not.toHaveProperty('performer');
    expect(dispenseProblems(p, { quantity: '', substitute: false })).toEqual(['quantityMissing']);
    expect(dispenseProblems(p, { quantity: 'abc', substitute: false })).toEqual(['quantityNotNumber']);
    expect(dispenseProblems(p, { quantity: '0', substitute: false })).toEqual(['quantityNotPositive']);
    expect(dispenseProblems(p, { quantity: '1', substitute: true })).toEqual(['substituteMissing', 'typeMissing', 'reasonMissing']);
    expect(dispenseProblems({ ...p, quantity: { value: 30 } }, { quantity: '1', substitute: false })).toEqual(['noUnits']);
  });

  it('tabs with counts; allergies shown on the prescription; Dispense prefilled from the order, one write', async () => {
    const { props } = setup();
    expect(screen.getByRole('heading', { level: 1, name: 'Dispensing' })).toBeInTheDocument();
    expect(chip('To dispense')).toHaveTextContent('2');
    const list = screen.getByRole('list', { name: 'To dispense' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    expect(within(list).getByText('STAT')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Open Amlodipine 5mg for Asha Example' }));
    const sheet = screen.getByRole('dialog', { name: 'Amlodipine 5mg' });
    expect(within(sheet).getByText(/Penicillin \(Rash\)/)).toBeInTheDocument();
    expect(within(sheet).getByText('5 Milligram — Oral — Once daily — for 30 d')).toBeInTheDocument();
    await userEvent.click(within(sheet).getByRole('button', { name: 'Dispense' }));
    const input = within(sheet).getByLabelText('Quantity to dispense');
    expect(input).toHaveValue('30');
    expect(within(sheet).getByText('Tablet')).toBeInTheDocument();
    expect(props.onDispense).not.toHaveBeenCalled();
    await userEvent.dblClick(within(sheet).getByRole('button', { name: 'Dispense' }));
    expect(props.onDispense).toHaveBeenCalledTimes(1);
    expect(props.onDispense).toHaveBeenCalledWith(expect.objectContaining({ uuid: '1' }), { quantity: '30', substitute: false }, expect.any(Function));
  });

  it('quantity is checked before any write; substitution needs drug, type and reason', async () => {
    const { props } = setup();
    await userEvent.click(screen.getByRole('button', { name: 'Open Amlodipine 5mg for Asha Example' }));
    const sheet = screen.getByRole('dialog', { name: 'Amlodipine 5mg' });
    await userEvent.click(within(sheet).getByRole('button', { name: 'Dispense' }));
    await act(() => new Promise((r) => setTimeout(r, 60)));
    const input = within(sheet).getByLabelText('Quantity to dispense');
    await userEvent.clear(input);
    await userEvent.click(within(sheet).getByRole('button', { name: 'Dispense' }));
    expect(within(sheet).getByText('Enter the quantity.')).toBeInTheDocument();
    await userEvent.type(input, '10');
    await userEvent.click(within(sheet).getByRole('switch', { name: 'Give a different formulation' }));
    await userEvent.click(within(sheet).getByRole('button', { name: 'Dispense' }));
    expect(within(sheet).getAllByText('Choose one.')).toHaveLength(3);
    expect(props.onDispense).not.toHaveBeenCalled();
    await userEvent.click(within(sheet).getByRole('radio', { name: 'Amlodipine 10mg' }));
    await userEvent.click(within(sheet).getByRole('radio', { name: 'Generic composition substitution' }));
    await userEvent.click(within(sheet).getByRole('radio', { name: 'Medications unavailable' }));
    await userEvent.click(within(sheet).getByRole('button', { name: 'Dispense' }));
    expect(props.onDispense).toHaveBeenCalledWith(expect.objectContaining({ uuid: '1' }), {
      quantity: '10',
      substitute: true,
      substituteRef: 'Medication/alt',
      substituteName: 'Amlodipine 10mg',
      substitutionType: 't1',
      substitutionReason: 'r1',
    }, expect.any(Function));
  });

  it('Pause and Close need a reason, then one write each; paused can be dispensed (resumes)', async () => {
    const { props } = setup();
    await userEvent.click(screen.getByRole('button', { name: 'Open Amlodipine 5mg for Asha Example' }));
    let sheet = screen.getByRole('dialog', { name: 'Amlodipine 5mg' });
    await userEvent.click(within(sheet).getByRole('button', { name: 'Pause' }));
    await userEvent.click(within(sheet).getByRole('button', { name: 'Confirm pause' }));
    expect(within(sheet).getByText('Choose one.')).toBeInTheDocument();
    expect(props.onStatusChange).not.toHaveBeenCalled();
    await userEvent.click(within(sheet).getByRole('radio', { name: 'Medications unavailable' }));
    await userEvent.click(within(sheet).getByRole('button', { name: 'Confirm pause' }));
    expect(props.onStatusChange).toHaveBeenCalledWith(expect.objectContaining({ uuid: '1' }), 'pause', 'r1', expect.any(Function));

    await userEvent.click(chip('Paused'));
    await userEvent.click(screen.getByRole('button', { name: 'Open Ibuprofen 400mg for Asha Example' }));
    sheet = screen.getByRole('dialog', { name: 'Ibuprofen 400mg' });
    expect(within(sheet).getByText(/Medications unavailable/)).toBeInTheDocument(); // history shows the reason
    expect(within(sheet).queryByRole('button', { name: 'Pause' })).not.toBeInTheDocument();
    await userEvent.click(within(sheet).getByRole('button', { name: 'Close prescription' }));
    await userEvent.click(within(sheet).getByRole('radio', { name: 'Allergy' }));
    await userEvent.click(within(sheet).getByRole('button', { name: 'Confirm close' }));
    expect(props.onStatusChange).toHaveBeenLastCalledWith(expect.objectContaining({ uuid: '4' }), 'close', 'r2', expect.any(Function));
  });

  it('saved but status not updated: Update status retries only the status', async () => {
    const onDispense = jest.fn(() => Promise.reject(new FulfillerStatusNotSaved(new Error('x'), null)));
    const { props } = setup({ onDispense });
    await userEvent.click(chip('Paused'));
    await userEvent.click(screen.getByRole('button', { name: 'Open Ibuprofen 400mg for Asha Example' }));
    const sheet = screen.getByRole('dialog', { name: 'Ibuprofen 400mg' });
    await userEvent.click(within(sheet).getByRole('button', { name: 'Dispense' }));
    await userEvent.click(within(sheet).getByRole('button', { name: 'Dispense' }));
    expect(await within(sheet).findByText(/Saved. The prescription status is not updated yet/)).toBeInTheDocument();
    await userEvent.click(within(sheet).getByRole('button', { name: 'Update status' }));
    expect(props.onRetryStatus).toHaveBeenCalledWith(expect.objectContaining({ uuid: '4' }), null, expect.any(Function));
    expect(onDispense).toHaveBeenCalledTimes(1);
  });

  it('dispensed: history + Dispense again; closed: read only with why; persona 0 hides actions', async () => {
    const a = setup();
    await userEvent.click(chip('Dispensed'));
    await userEvent.click(screen.getByRole('button', { name: 'Open Paracetamol 500mg for Asha Example' }));
    let sheet = screen.getByRole('dialog', { name: 'Paracetamol 500mg' });
    expect(within(sheet).getByRole('list', { name: 'Dispensing history' })).toHaveTextContent('Dispensed · 20 Tablet');
    expect(within(sheet).getByRole('button', { name: 'Dispense again' })).toBeInTheDocument();
    a.unmount();
    const b = setup();
    await userEvent.click(chip('Closed'));
    await userEvent.click(screen.getByRole('button', { name: 'Open Atenolol 50mg for Asha Example' }));
    sheet = screen.getByRole('dialog', { name: 'Atenolol 50mg' });
    expect(within(sheet).getByText('Closed: stopped by the prescriber')).toBeInTheDocument();
    expect(within(sheet).queryByRole('button', { name: /^(Dispense|Pause|Close prescription)$/ })).not.toBeInTheDocument();
    b.unmount();
    setup({ can: { dispense: false, pause: false, close: false, substitute: false } });
    await userEvent.click(screen.getByRole('button', { name: 'Open Amlodipine 5mg for Asha Example' }));
    expect(screen.queryByRole('button', { name: /^(Dispense|Pause|Close prescription)$/ })).not.toBeInTheDocument();
  });

  it('loading, empty, error + retry, offline (no write), allergies failed warns', async () => {
    const c = setup({ worklist: loading() });
    expect(screen.getByLabelText('Loading prescriptions')).toBeInTheDocument();
    c.unmount();
    const d = setup({ worklist: ok([]) });
    expect(screen.getByText('No prescriptions waiting from the last 90 days.')).toBeInTheDocument();
    d.unmount();
    const err = { ...failed<typeof rows>(), retry: jest.fn() };
    const e = setup({ worklist: err });
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(err.retry).toHaveBeenCalled();
    e.unmount();
    const f = setup({}, { ...failed<never>(), retry: jest.fn() });
    await userEvent.click(screen.getByRole('button', { name: 'Open Amlodipine 5mg for Asha Example' }));
    expect(screen.getByText(/Allergies didn't load. Check the patient's allergies before you dispense./)).toBeInTheDocument();
    f.unmount();
    const { props } = setup({ online: false });
    await userEvent.click(screen.getByRole('button', { name: 'Open Amlodipine 5mg for Asha Example' }));
    expect(screen.getByText('Offline. Connect to dispense.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Dispense' })).toBeDisabled();
    expect(props.onDispense).not.toHaveBeenCalled();
  });
});

describe('L-12 forbidden states (TASK-0035)', () => {
  const fhirForbidden = <T,>() => {
    const r = failed<T>(500);
    Object.assign(r.error as object, { responseBody: { issue: [{ diagnostics: 'Privileges required: Get Encounters' }] } });
    return r;
  };

  it('worklist refused by the server (FHIR 500 "Privileges required"): plain access message, no Try again, no chips', () => {
    setup({ worklist: { ...fhirForbidden<Array<never>>(), page: undefined } as unknown as DispensingViewProps['worklist'] });
    expect(screen.getByRole('heading', { level: 1, name: 'Dispensing' })).toBeInTheDocument();
    expect(screen.getByText("You don't have access to prescriptions.")).toBeInTheDocument();
    expect(screen.getByText('Ask your clinic admin if you need it.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    expect(screen.queryByText(/didn't load/)).not.toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Prescription status' })).not.toBeInTheDocument();
  });

  it('worklist REST 403 too; any other error keeps "didn\'t load" with Try again', () => {
    const { unmount } = setup({ worklist: { ...failed(403), page: undefined } as unknown as DispensingViewProps['worklist'] });
    expect(screen.getByText("You don't have access to prescriptions.")).toBeInTheDocument();
    unmount();
    setup({ worklist: { ...failed(500), page: undefined } as unknown as DispensingViewProps['worklist'] });
    expect(screen.getByText("Prescriptions didn't load. Try again.")).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('allergies refused: safety warning without retry; patient name missing: plain words; no Open patient in limited mode', async () => {
    const noName = rows.map((r) => (r.uuid === '1' ? { ...r, patientName: '', patientId: undefined } : r));
    setup({ worklist: ok(noName), canOpenPatient: false }, failed(403));
    const row = screen.getByRole('button', { name: 'Open Amlodipine 5mg for Patient details not available' });
    expect(row).toHaveTextContent('Patient details not available');
    await userEvent.click(row);
    const sheet = screen.getByRole('dialog', { name: 'Amlodipine 5mg' });
    expect(within(sheet).getByText("You can't see this patient's allergies. Check them before you dispense.")).toBeInTheDocument();
    expect(within(sheet).queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    expect(within(sheet).queryByRole('button', { name: 'Open patient' })).not.toBeInTheDocument();
    expect(within(sheet).getByRole('button', { name: 'Dispense' })).toBeInTheDocument();
  });
});

describe('BUG-0351 an empty allergy list is read with its recorded status', () => {
  it.each([
    ['none', ok('none' as const), 'No known allergies'],
    ['unknown', ok('unknown' as const), 'Allergies not recorded. Ask the patient before you dispense.'],
    ['failed', { error: new Error('x'), isLoading: false, retry: jest.fn() }, "Allergies couldn't be checked. Ask the patient before you dispense."],
    ['loading', { isLoading: true, retry: jest.fn() }, null],
  ])('%s', async (_n, status, words) => {
    const base = { useAllergies: () => ok([]), useValueSet: () => ok([]), useSubstitutes: () => ok([]), useAllergyStatus: () => status };
    setup({ hooks: base as DispensingViewProps['hooks'] });
    await userEvent.click(screen.getByRole('button', { name: 'Open Amlodipine 5mg for Asha Example' }));
    const sheet = screen.getByRole('dialog', { name: 'Amlodipine 5mg' });
    if (words) {
      expect(within(sheet).getByText(words)).toBeInTheDocument();
    } else {
      expect(within(sheet).queryByText(/No known|not recorded|No allergies/)).not.toBeInTheDocument();
    }
  });
});
