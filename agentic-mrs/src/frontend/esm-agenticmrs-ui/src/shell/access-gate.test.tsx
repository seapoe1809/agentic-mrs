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
import { Route, Routes } from 'react-router-dom';
import AccessGate, { NoAccessView } from './access-gate.component';
import { renderInApp } from '../test-utils/render';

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

  describe('limited mode (TASK-0035): pharmacist on role Inventory Dispensing', () => {
    const DISPENSE = 'Task: stockmanagement.stockItems.dispense';
    const limitedCfg = {
      access: {
        requiredPrivileges: ['Get Patients'],
        limitedEntries: [{ key: 'dispensing', path: '/dispensing', routes: ['/dispensing'], privileges: [DISPENSE], roles: [] }],
      },
    };
    const routed = (
      <AccessGate>
        <Routes>
          <Route path="today" element={<p>TODAY</p>} />
          <Route path="dispensing" element={<p>DISPENSING</p>} />
          <Route path="more" element={<p>MORE</p>} />
          <Route path="settings" element={<p>SETTINGS</p>} />
          <Route path="patient/:id/summary" element={<p>CHART</p>} />
        </Routes>
      </AccessGate>
    );
    beforeEach(() => {
      (useConfig as jest.Mock).mockReturnValue(limitedCfg);
      (useSession as jest.Mock).mockReturnValue({
        authenticated: true,
        user: {
          display: 'Test Pharmacist',
          privileges: [{ display: 'Get Locations' }, { display: DISPENSE }],
          roles: [{ display: 'Inventory Dispensing' }],
        },
      });
    });

    it.each(['/today', '/patient/p1/summary', '/patients'])('%s goes to Dispensing (replace), never the no-access screen', (path) => {
      renderInApp(routed, path);
      expect(screen.getByText('DISPENSING')).toBeInTheDocument();
      expect(screen.getByTestId('location')).toHaveTextContent('/dispensing');
      expect(screen.queryByText("You don't have access to this app")).not.toBeInTheDocument();
      expect(screen.queryByText('CHART')).not.toBeInTheDocument();
    });

    it.each([
      ['/more', 'MORE'],
      ['/settings', 'SETTINGS'],
      ['/dispensing', 'DISPENSING'],
    ])('%s stays', (path, text) => {
      renderInApp(routed, path);
      expect(screen.getByText(text)).toBeInTheDocument();
    });

    it('without the entry privilege: still the no-access screen', () => {
      (useSession as jest.Mock).mockReturnValue({
        authenticated: true,
        user: { display: 'Test Persona', privileges: [{ display: 'Get Locations' }], roles: [] },
      });
      renderInApp(routed, '/dispensing');
      expect(screen.getByRole('heading', { level: 1, name: "You don't have access to this app" })).toBeInTheDocument();
      expect(screen.queryByText('DISPENSING')).not.toBeInTheDocument();
    });

    it('with Get Patients: the full app, no redirect', () => {
      (useSession as jest.Mock).mockReturnValue({
        authenticated: true,
        user: { privileges: [{ display: 'Get Patients' }, { display: DISPENSE }], roles: [] },
      });
      renderInApp(routed, '/patient/p1/summary');
      expect(screen.getByText('CHART')).toBeInTheDocument();
    });
  });
});
