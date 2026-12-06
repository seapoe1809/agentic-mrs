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
import { useConfig, useSession } from '@openmrs/esm-framework';
import AccessGate, { NoAccessView } from './access-gate.component';

const cfg = { access: { requiredPrivileges: ['Get Patients'] } };
const app = <AccessGate>APP</AccessGate>;

describe('L-12 app access gate (display only)', () => {
  beforeEach(() => (useConfig as jest.Mock).mockReturnValue(cfg));

  it('signed in without the configured privilege: no-access screen with Sign out only, no app', () => {
    (useSession as jest.Mock).mockReturnValue({
      authenticated: true,
      user: { display: 'Test Persona', privileges: [], roles: [] },
    });
    render(app);
    expect(screen.getByRole('heading', { level: 1, name: "You don't have access to this app" })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Ask your clinic admin to add the access you need, then sign in again.',
    );
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Sign out']);
    expect(screen.queryByText('APP')).not.toBeInTheDocument();
  });

  it('with the privilege, or as System Developer: the app', () => {
    (useSession as jest.Mock).mockReturnValue({
      authenticated: true,
      user: { privileges: [{ display: 'Get Patients' }], roles: [] },
    });
    const { unmount } = render(app);
    expect(screen.getByText('APP')).toBeInTheDocument();
    unmount();
    (useSession as jest.Mock).mockReturnValue({
      authenticated: true,
      user: { privileges: [], roles: [{ display: 'System Developer' }] },
    });
    render(app);
    expect(screen.getByText('APP')).toBeInTheDocument();
  });

  it('not signed in: the app (login screen) is untouched', () => {
    (useSession as jest.Mock).mockReturnValue({ authenticated: false });
    render(app);
    expect(screen.getByText('APP')).toBeInTheDocument();
  });

  it('Sign out calls the handler', async () => {
    const onSignOut = jest.fn();
    render(<NoAccessView name="Test Persona" onSignOut={onSignOut} />);
    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(onSignOut).toHaveBeenCalled();
  });
});
