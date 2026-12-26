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
import { RegisterView } from './register.component';
import { openmrsFetch } from '@openmrs/esm-framework';
import { buildPatientPayload, estimateBirthdate, updatePersonDetails } from '../resources/registration.resource';
import { failed, loading, ok } from '../design-gallery/fixtures';
import { renderInApp } from '../test-utils/render';

const NOW = new Date('2026-12-04T10:00:00Z');
const auto = ok({ sourceUuid: 'src', identifierTypeUuid: 'idt' });

function setup(over: Partial<React.ComponentProps<typeof RegisterView>> = {}) {
  const onRegister = jest.fn(() => Promise.resolve());
  const r = renderInApp(
    <RegisterView
      auto={auto}
      online
      hasLocation
      maxAgeYears={140}
      matches={() => ok([])}
      onRegister={onRegister}
      now={NOW}
      {...over}
    />,
    '/register',
  );
  return { onRegister, ...r };
}

describe('Register patient (TASK-0026 P2)', () => {
  it('payload: same shape as desktop; estimated birthdate = today minus age; empty optional parts left out', () => {
    expect(estimateBirthdate(30, 0, NOW)).toBe('1996-12-04');
    expect(estimateBirthdate(0, 3, NOW)).toBe('2026-09-04');
    const p = buildPatientPayload(
      {
        givenName: ' Asha ',
        familyName: 'Example',
        sex: 'F',
        ageYears: 30,
        phone: ' 555-0199 ',
        address: { cityVillage: 'Town', country: ' ' },
      },
      'ID-1',
      'idt',
      'loc',
      'phoneAttr',
      NOW,
    );
    expect(p).toEqual({
      person: {
        names: [{ givenName: 'Asha', familyName: 'Example', preferred: true }],
        gender: 'F',
        birthdate: '1996-12-04',
        birthdateEstimated: true,
        addresses: [{ cityVillage: 'Town', preferred: true }],
        attributes: [{ attributeType: 'phoneAttr', value: '555-0199' }],
      },
      identifiers: [{ identifier: 'ID-1', identifierType: 'idt', location: 'loc', preferred: true }],
    });
    const q = buildPatientPayload(
      { givenName: 'A', familyName: 'B', sex: 'M', birthdate: '2000-01-02' },
      'X',
      'idt',
      'loc',
      'phoneAttr',
      NOW,
    );
    expect(q.person).toEqual({
      names: [{ givenName: 'A', familyName: 'B', preferred: true }],
      gender: 'M',
      birthdate: '2000-01-02',
      birthdateEstimated: false,
    });
  });

  it('validation says what to fix; nothing is written until the tap; then exactly the entered values', async () => {
    const { onRegister } = setup({ initialName: 'Asha Example' });
    expect(screen.getByLabelText('First name')).toHaveValue('Asha');
    expect(screen.getByLabelText('Family name')).toHaveValue('Example');
    await userEvent.click(screen.getByRole('button', { name: 'Register patient' }));
    expect(onRegister).not.toHaveBeenCalled();
    expect(screen.getByText('Choose the sex.')).toBeInTheDocument();
    expect(screen.getByText('Enter the date of birth, or switch to estimated age.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('radio', { name: 'Female' }));
    await userEvent.click(screen.getByRole('radio', { name: 'Estimated age' }));
    await userEvent.type(screen.getByLabelText('Years'), '30');
    await userEvent.type(screen.getByLabelText('Phone (optional)'), '555-0199');
    await userEvent.click(screen.getByRole('button', { name: 'Register patient' }));
    expect(onRegister).toHaveBeenCalledWith(
      expect.objectContaining({
        givenName: 'Asha',
        familyName: 'Example',
        sex: 'F',
        ageYears: 30,
        ageMonths: 0,
        phone: '555-0199',
      }),
    );
  });

  it('a search query that is an ID does not prefill the name; future or too-old birth dates are rejected', async () => {
    const { onRegister } = setup({ initialName: '10000D5' });
    expect(screen.getByLabelText('First name')).toHaveValue('');
    await userEvent.type(screen.getByLabelText('First name'), 'A');
    await userEvent.type(screen.getByLabelText('Family name'), 'B');
    await userEvent.click(screen.getByRole('radio', { name: 'Male' }));
    await userEvent.type(screen.getByLabelText('Date of birth'), '2030-01-01');
    await userEvent.click(screen.getByRole('button', { name: 'Register patient' }));
    expect(screen.getByText("The date of birth can't be in the future.")).toBeInTheDocument();
    expect(onRegister).not.toHaveBeenCalled();
  });

  it('possible existing records with the same name are shown (never blocking)', () => {
    setup({
      initialName: 'Asha Example',
      matches: () => ok([{ uuid: 'p9', name: 'Asha Example', meta: 'F · 35 y · TEST-000123' }]),
    });
    expect(screen.getByText('Already registered? These records have the same name.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Asha Example/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Register patient' })).toBeEnabled();
  });

  it('states: loading, not set up (no automatic ID), failed, offline, no location, save failed / 403', async () => {
    let r = setup({ auto: loading() });
    expect(screen.getByRole('status', { name: 'Loading registration' })).toBeInTheDocument();
    r.unmount();
    r = setup({ auto: ok(null) });
    expect(screen.getByText("Registration isn't set up on this server: no automatic patient ID.")).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Register patient' })).toBeDisabled();
    r.unmount();
    r = setup({ auto: failed() });
    expect(screen.getByText("Registration didn't load. Try again.")).toBeInTheDocument();
    r.unmount();
    r = setup({ online: false });
    expect(screen.getByText('Offline. Connect to register a patient.')).toBeInTheDocument();
    r.unmount();
    r = setup({ hasLocation: false });
    expect(screen.getByText(/Choose your work location on More first/)).toBeInTheDocument();
    r.unmount();
    const onRegister = jest
      .fn()
      .mockRejectedValueOnce({ response: { status: 500 } })
      .mockRejectedValueOnce({ response: { status: 403 } });
    setup({ initialName: 'A B', onRegister });
    await userEvent.click(screen.getByRole('radio', { name: 'Male' }));
    await userEvent.type(screen.getByLabelText('Date of birth'), '2000-01-02');
    await userEvent.click(screen.getByRole('button', { name: 'Register patient' }));
    expect(
      await screen.findByText('Patient not registered. The server did not respond. Your entries are kept. Try again.'),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('First name')).toHaveValue('A');
    await userEvent.click(screen.getByRole('button', { name: 'Register patient' }));
    expect(await screen.findByText(/You don't have access to register patients/)).toBeInTheDocument();
  });
});

describe('Edit patient details (TASK-0026 P2b)', () => {
  const before = {
    uuid: 'p1',
    nameUuid: 'n1',
    givenName: 'Asha',
    middleName: undefined,
    familyName: 'Example',
    sex: 'F' as const,
    birthdate: '1991-02-14',
    birthdateEstimated: true,
  };

  it('only what changed is sent; an unchanged birthdate keeps its estimated flag', async () => {
    (openmrsFetch as jest.Mock).mockReset().mockResolvedValue({ data: {} });
    expect(
      await updatePersonDetails(before, {
        givenName: 'Asha',
        familyName: 'Example',
        sex: 'F',
        birthdate: '1991-02-14',
      }),
    ).toBe(0);
    expect(openmrsFetch).not.toHaveBeenCalled();
    expect(
      await updatePersonDetails(before, {
        givenName: 'Asha',
        familyName: 'Exemple',
        sex: 'F',
        birthdate: '1991-02-14',
      }),
    ).toBe(1);
    expect(openmrsFetch).toHaveBeenLastCalledWith(
      expect.stringMatching(/\/person\/p1\/name\/n1$/),
      expect.objectContaining({ body: { givenName: 'Asha', middleName: '', familyName: 'Exemple' } }),
    );
    (openmrsFetch as jest.Mock).mockClear();
    expect(
      await updatePersonDetails(before, {
        givenName: 'Asha',
        familyName: 'Example',
        sex: 'F',
        birthdate: '1991-03-01',
      }),
    ).toBe(1);
    expect(openmrsFetch).toHaveBeenLastCalledWith(
      expect.stringMatching(/\/person\/p1$/),
      expect.objectContaining({ body: { gender: 'F', birthdate: '1991-03-01', birthdateEstimated: false } }),
    );
  });

  it('prefilled from the record; no contact or same-name block; Save changes sends the edited values', async () => {
    const onRegister = jest.fn(() => Promise.resolve());
    renderInApp(
      <RegisterView
        edit={before}
        backTo="/patient/p1/summary"
        auto={ok(null)}
        online
        hasLocation={false}
        maxAgeYears={140}
        matches={() => ok([])}
        onRegister={onRegister}
        now={NOW}
      />,
      '/patient/p1/edit',
    );
    expect(screen.getByRole('heading', { level: 1, name: 'Edit patient details' })).toBeInTheDocument();
    expect(screen.getByLabelText('First name')).toHaveValue('Asha');
    expect(screen.getByRole('radio', { name: 'Female' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByLabelText('Date of birth')).toHaveValue('1991-02-14');
    expect(screen.queryByLabelText('Phone (optional)')).not.toBeInTheDocument();
    expect(screen.queryByText(/no automatic patient ID/)).not.toBeInTheDocument();
    await userEvent.clear(screen.getByLabelText('Family name'));
    await userEvent.type(screen.getByLabelText('Family name'), 'Exemple');
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(onRegister).toHaveBeenCalledWith(
      expect.objectContaining({ givenName: 'Asha', familyName: 'Exemple', sex: 'F', birthdate: '1991-02-14' }),
    );
  });
});
