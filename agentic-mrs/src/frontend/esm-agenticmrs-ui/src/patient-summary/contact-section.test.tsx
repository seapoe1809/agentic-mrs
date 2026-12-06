/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { openmrsFetch } from '@openmrs/esm-framework';
import { ContactSectionView } from './contact-section.component';
import { type ContactDetails, contactDiff, mapContact, saveContact } from '../resources/patient-details.resource';
import { failed, loading, ok } from '../design-gallery/fixtures';
import { renderInApp } from '../test-utils/render';
import { testConfig } from '../test-utils/fixtures';

// Synthetic data only.
const fetchMock = openmrsFetch as jest.Mock;
const PHONE_TYPE = testConfig().patientDetails.phoneAttributeTypeUuid;
const before: ContactDetails = { phone: '555-0100', phoneAttributeUuid: 'at1', address: { cityVillage: 'Testville', country: 'IN' }, addressUuid: 'ad1' };
beforeEach(() => fetchMock.mockReset());

describe('contact details resource (person attribute + address REST)', () => {
  it('phone attribute type defaults to core "Telephone Number"; mapping ignores voided and other attributes', () => {
    expect(PHONE_TYPE).toBe('14d4f066-15f5-102d-96e4-000c29c2a5d7');
    expect(
      mapContact(
        {
          attributes: [
            { uuid: 'old', value: '111', voided: true, attributeType: { uuid: PHONE_TYPE } },
            { uuid: 'x', value: 'a@b', attributeType: { uuid: 'email' } },
            { uuid: 'at1', value: ' 555-0100 ', attributeType: { uuid: PHONE_TYPE } },
          ],
          preferredAddress: { uuid: 'ad1', cityVillage: 'Testville', address1: null, country: 'IN' },
        },
        PHONE_TYPE,
      ),
    ).toEqual(before);
  });

  it('saves only what changed: update attribute + update address (2 POSTs), create when none exists', async () => {
    fetchMock.mockResolvedValue({ data: {} });
    const change = contactDiff(before, { phone: '555-0199', address: { cityVillage: 'Testville', country: 'IN', address1: '12 Test Lane' } });
    expect(change).toEqual({ phone: '555-0199', address: { address1: '12 Test Lane' } });
    await saveContact('p1', PHONE_TYPE, before, change);
    expect(fetchMock.mock.calls.map((c) => [c[0], c[1].body])).toEqual([
      ['/ws/rest/v1/person/p1/attribute/at1', { value: '555-0199' }],
      ['/ws/rest/v1/person/p1/address/ad1', { address1: '12 Test Lane' }],
    ]);
    fetchMock.mockClear();
    await saveContact('p1', PHONE_TYPE, { address: {} }, { phone: '555-0123' });
    expect(fetchMock).toHaveBeenCalledWith('/ws/rest/v1/person/p1/attribute', expect.objectContaining({ method: 'POST', body: { attributeType: PHONE_TYPE, value: '555-0123' } }));
    expect(contactDiff(before, { phone: '555-0100', address: { cityVillage: 'Testville', country: 'IN' } })).toEqual({});
  });
});

describe('Contact details section', () => {
  it('shows phone (tap to call) and address; edit sheet saves only on the Save tap', async () => {
    const onSave = jest.fn(() => Promise.resolve());
    renderInApp(<ContactSectionView contact={ok(before)} online onSave={onSave} />);
    expect(screen.getByRole('link', { name: '555-0100' })).toHaveAttribute('href', 'tel:5550100');
    expect(screen.getByText('Testville · IN')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Edit contact details' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit contact details' });
    await waitFor(() => expect(dialog).toHaveFocus());
    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeDisabled(); // nothing changed yet
    const phone = within(dialog).getByLabelText('Phone');
    await userEvent.clear(phone);
    await userEvent.type(phone, 'abc');
    expect(within(dialog).getByText(/Use digits, spaces/)).toBeInTheDocument();
    await userEvent.clear(phone);
    expect(within(dialog).getByText(/can be changed here, not removed/)).toBeInTheDocument();
    await userEvent.type(phone, '+91 90000 00001');
    expect(onSave).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(onSave).toHaveBeenCalledWith(before, { phone: '+91 90000 00001', address: before.address });
  });

  it('loading, error, empty (with Add), offline and save-failed states', async () => {
    const r1 = renderInApp(<ContactSectionView contact={loading()} online onSave={jest.fn()} />);
    expect(screen.getByLabelText('Loading contact details')).toBeInTheDocument();
    r1.unmount();
    const r2 = renderInApp(<ContactSectionView contact={failed()} online onSave={jest.fn()} />);
    expect(screen.getByText("Contact details didn't load. Try again.")).toBeInTheDocument();
    r2.unmount();
    const onSave = jest.fn().mockRejectedValueOnce({ response: { status: 403 } });
    const r3 = renderInApp(<ContactSectionView contact={ok({ address: {} })} online onSave={onSave} />);
    expect(screen.getByText('No phone or address recorded.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Add contact details' }));
    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(dialog).toHaveFocus());
    await userEvent.type(within(dialog).getByLabelText('City or village'), 'Testville');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByText(/You don't have access to edit patient details/)).toBeInTheDocument();
    r3.unmount();
    renderInApp(<ContactSectionView contact={ok(before)} online={false} onSave={jest.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Edit contact details' }));
    expect(await screen.findByText('Offline. Connect to save contact details.')).toBeInTheDocument();
  });

  it('deceased / no edit: details shown, no edit control', () => {
    renderInApp(<ContactSectionView contact={ok(before)} online canEdit={false} onSave={jest.fn()} />);
    expect(screen.queryByRole('button', { name: 'Edit contact details' })).not.toBeInTheDocument();
  });
});
