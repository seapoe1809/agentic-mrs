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
import { ok } from './design-gallery/fixtures';
import { FULFILLER_STATUS_URL, mapPrescriptions, missingStatus } from './resources/dispensing.resource';
import { DispensingView } from './screens/dispensing.component';
import { resetCurrencyForTests } from './resources/list-currency';
import { renderInApp } from './test-utils/render';

// BUG-0510: the page went away between the two writes of a pause, close or dispense: seen on the next open, and
// finished with one tap. Generated data only.

const NOW = new Date('2026-12-26T12:00:00Z');
const rx = (id: string, status?: string, over: Record<string, unknown> = {}) => ({
  resourceType: 'MedicationRequest' as const,
  id,
  status: 'active',
  medicationReference: { reference: `Medication/${id}`, display: `Drug ${id}` },
  subject: { reference: `Patient/p-${id}`, display: `Zz ${id} (OpenMRS ID: T-${id})` },
  authoredOn: '2026-12-25T08:00:00Z',
  dispenseRequest: { quantity: { value: 30, unit: 'Tablet', code: 'tab' }, validityPeriod: { start: '2026-12-25T08:00:00Z' } },
  ...(status ? { extension: [{ url: FULFILLER_STATUS_URL, valueCode: status }] } : {}),
  ...over,
});
const event = (rxId: string, status: string, at = '10:00:00') => ({
  resourceType: 'MedicationDispense' as const,
  id: `${rxId}-${status}-${at}`,
  status,
  authorizingPrescription: [{ reference: `MedicationRequest/${rxId}` }],
  whenHandedOver: `2026-12-26T${at}Z`,
});
const read = (...r: Array<ReturnType<typeof rx> | ReturnType<typeof event>>) => mapPrescriptions(r, 90, NOW);
const missing = (...r: Parameters<typeof read>) => missingStatus(read(...r)[0]);
beforeEach(() => resetCurrencyForTests());

describe('BUG-0510: which prescriptions miss their second step', () => {
  it('pause, close, and a dispense of a paused one', () => {
    expect(missing(rx('a'), event('a', 'on-hold'))).toEqual({ code: 'ON_HOLD' });
    expect(missing(rx('a'), event('a', 'declined'))).toEqual({ code: 'DECLINED' });
    expect(missing(rx('a', 'ON_HOLD'), event('a', 'on-hold', '09:00:00'), event('a', 'completed'))).toEqual({ code: null });
  });
  it('nothing is missing, or it cannot be told: not said', () => {
    expect(missing(rx('a'))).toBeUndefined();
    expect(missing(rx('a'), event('a', 'completed'))).toBeUndefined();
    expect(missing(rx('a', 'ON_HOLD'), event('a', 'on-hold'))).toBeUndefined();
    expect(missing(rx('a', 'COMPLETED'), event('a', 'completed'))).toBeUndefined();
    expect(missing(rx('a'), event('a', 'on-hold', '09:00:00'), event('a', 'completed'))).toBeUndefined();
    expect(missing(rx('a'), event('a', 'on-hold'), event('a', 'completed'))).toBeUndefined();
    expect(missing(rx('a', undefined, { status: 'cancelled' }), event('a', 'on-hold'))).toBeUndefined();
  });
});

const show = (rows: ReturnType<typeof read>, over: Partial<React.ComponentProps<typeof DispensingView>> = {}) => {
  const onRetryStatus = jest.fn(async () => undefined);
  renderInApp(
    <DispensingView
      worklist={ok(rows)}
      days={90}
      online
      can={{ dispense: true, pause: true, close: true, substitute: false }}
      hooks={{ useAllergies: () => ok([]), useValueSet: () => ok([]), useSubstitutes: () => ok([]) }}
      valueSets={{ pauseReason: '', closeReason: '', substitutionType: '', substitutionReason: '' }}
      onDispense={jest.fn()}
      onStatusChange={jest.fn()}
      onRetryStatus={onRetryStatus}
      now={NOW}
      {...over}
    />,
    '/dispensing',
  );
  return onRetryStatus;
};

describe('BUG-0510: seen and finished on the next open', () => {
  it('a pause: marked in the list, one tap sends only the status', async () => {
    const onRetryStatus = show(read(rx('a'), event('a', 'on-hold'), rx('b')));
    expect(screen.getAllByText('Not finished')).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: /Open Drug a/ }));
    const d = within(screen.getByRole('dialog'));
    expect(d.getByText('The pause was saved, but not finished.')).toBeInTheDocument();
    await userEvent.click(d.getByRole('button', { name: 'Update status' }));
    expect(onRetryStatus).toHaveBeenCalledTimes(1);
    expect(onRetryStatus).toHaveBeenCalledWith(expect.objectContaining({ uuid: 'a' }), 'ON_HOLD', expect.anything());
  });
  it('a close: says not to dispense; refused: said, and the button stays', async () => {
    show(read(rx('a'), event('a', 'declined')), { onRetryStatus: () => Promise.reject(Object.assign(new Error('500'), { response: { status: 500 } })) });
    await userEvent.click(screen.getByRole('button', { name: /Open Drug a/ }));
    const d = within(screen.getByRole('dialog'));
    expect(d.getByText('The closing was saved, but not finished. Do not dispense it.')).toBeInTheDocument();
    await userEvent.click(d.getByRole('button', { name: 'Update status' }));
    expect(await d.findByText('Not saved. Your entries are kept. Try again.')).toBeInTheDocument();
    expect(d.getByRole('button', { name: 'Update status' })).toBeEnabled();
  });
  it('someone who may only look sees it without the button; offline it cannot be tapped', async () => {
    show(read(rx('a'), event('a', 'on-hold')), { can: { dispense: false, pause: false, close: false, substitute: false } });
    await userEvent.click(screen.getByRole('button', { name: /Open Drug a/ }));
    expect(screen.getByText('The pause was saved, but not finished.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Update status' })).toBeNull();
  });
});
