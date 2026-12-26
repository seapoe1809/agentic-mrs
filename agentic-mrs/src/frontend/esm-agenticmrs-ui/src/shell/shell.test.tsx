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
import { useSession } from '@openmrs/esm-framework';
import AppShell, { activeTab } from './app-shell.component';
// The boot script is plain JS served by the frontend container; its pure rule is exported for tests.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { phoneTarget } = require('../../../../../docker/frontend/agenticmrs-phone-redirect.js');
import { applyTheme, readTheme, setTheme } from './theme';
import { renderInApp } from '../test-utils/render';
import { setOnline } from '../test-utils/fixtures';

beforeEach(() => {
  (useSession as jest.Mock).mockReturnValue({
    authenticated: true,
    user: { display: 'admin', person: { display: 'Nurse Sample' } },
  });
  setTheme('system');
});

describe('AppShell', () => {
  it('glass app bar with title + crumb, tab bar with the current tab marked, FAB', async () => {
    renderInApp(
      <AppShell title="Today" crumb="OPD Block A" fab={<button>Find patient</button>}>
        <p>content</p>
      </AppShell>,
      '/today',
    );
    expect(screen.getByRole('heading', { level: 1, name: 'Today' })).toBeInTheDocument();
    expect(screen.getByText('OPD Block A')).toBeInTheDocument();
    const nav = screen.getByRole('navigation', { name: 'Main navigation' });
    expect(screen.getByRole('link', { name: 'Today' })).toHaveAttribute('aria-current', 'page');
    expect(nav).toHaveTextContent('Patients');
    await userEvent.click(screen.getByRole('link', { name: 'Tasks' }));
    expect(screen.getByTestId('location')).toHaveTextContent('/tasks');
    expect(document.documentElement).toHaveAttribute('data-amrs-shell');
    expect(document.documentElement).toHaveAttribute('data-amrs-auto-theme');
  });

  it('sub-screens: back button, action bar replaces the tab bar', async () => {
    renderInApp(
      <AppShell
        title="Record vitals"
        back={{ label: 'Back to summary', to: '/patient/p1/summary' }}
        actionBar={<div>bar</div>}
      >
        x
      </AppShell>,
      '/patient/p1/vitals',
    );
    expect(screen.queryByRole('navigation', { name: 'Main navigation' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Back to summary' }));
    expect(screen.getByTestId('location')).toHaveTextContent('/patient/p1/summary');
  });

  it('account menu: dark mode switch and settings link', async () => {
    renderInApp(<AppShell title="Today">x</AppShell>);
    await userEvent.click(screen.getByRole('button', { name: 'Account menu, Nurse Sample' }));
    await userEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Dark mode' }));
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
    expect(readTheme()).toBe('dark');
  });

  it('shows the offline banner when offline', () => {
    setOnline(false);
    renderInApp(<AppShell title="Today">x</AppShell>);
    expect(screen.getByText(/Offline\. You can read what's already on screen/)).toBeInTheDocument();
  });

  it('activeTab matches tab roots and their children only', () => {
    expect(activeTab('/patients')).toBe('patients');
    expect(activeTab('/tasks/x')).toBe('tasks');
    expect(activeTab('/patient/1/summary')).toBeNull();
  });
});

describe('theme', () => {
  it('system removes data-theme; light/dark set it and persist', () => {
    setTheme('light');
    expect(document.documentElement).toHaveAttribute('data-theme', 'light');
    setTheme('system');
    expect(document.documentElement).not.toHaveAttribute('data-theme');
    window.localStorage.setItem('agenticmrs.theme', 'dark');
    applyTheme();
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
  });
});

describe('phone redirect (docker/frontend/agenticmrs-phone-redirect.js)', () => {
  const spa = '/openmrs/spa/';
  it('sends the O3 home and login to the app; leaves everything else alone', () => {
    expect(phoneTarget('/openmrs/spa/home', '', spa)).toBe('/openmrs/spa/agenticmrs/today');
    expect(phoneTarget('/openmrs/spa/home/', '', spa)).toBe('/openmrs/spa/agenticmrs/today');
    expect(phoneTarget('/openmrs/spa/login', '', spa)).toBe('/openmrs/spa/agenticmrs/login');
    expect(phoneTarget('/openmrs/spa/login/location', '', spa)).toBe('/openmrs/spa/agenticmrs/login');
    // BUG-0029: stock home sub-apps also land phones on the app (Full system sets the opt-out instead).
    expect(phoneTarget('/openmrs/spa/home/service-queues', '', spa)).toBe('/openmrs/spa/agenticmrs/today');
    expect(phoneTarget('/openmrs/spa/patient/x/chart', '', spa)).toBeNull();
    expect(phoneTarget('/openmrs/spa/agenticmrs/today', '', spa)).toBeNull();
  });
  it('keeps returnToUrl only when it points into the app', () => {
    expect(phoneTarget('/openmrs/spa/login', '?returnToUrl=/openmrs/spa/agenticmrs/tasks', spa)).toBe(
      '/openmrs/spa/agenticmrs/login?returnToUrl=%2Fopenmrs%2Fspa%2Fagenticmrs%2Ftasks',
    );
    expect(phoneTarget('/openmrs/spa/login', '?returnToUrl=https://evil.example.com', spa)).toBe(
      '/openmrs/spa/agenticmrs/login',
    );
  });
});
