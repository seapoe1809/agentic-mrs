/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useConfig, useSession } from '@openmrs/esm-framework';
import AppShell from './app-shell.component';
import { buildDesktopLinks } from './desktop-links';
import { uiStore } from '../assistant/assistant-store';
import { rememberPatient, clearRecentPatients } from '../resources/patients.resource';
import { renderInApp } from '../test-utils/render';
import { testConfig } from '../test-utils/fixtures';

// Synthetic only.
const P1 = '00000000-0000-4000-8000-000000000001';
const registry = {
  routes: {
    '@openmrs/esm-appointments-app': {
      extensions: [
        { name: 'x', slot: 'homepage-dashboard-slot', meta: { name: 'appointments', title: 'Appointments' } },
      ],
    },
    '@openmrs/esm-billing-app': {
      extensions: [{ name: 'b', slot: 'homepage-dashboard-slot', meta: { name: 'billing', title: 'billing' } }],
    },
    '@openmrs/esm-ward-app': {
      extensions: [{ name: 'w', slot: 'homepage-dashboard-slot', meta: { name: 'ward', title: 'Wards' } }],
    },
    '@openmrs/esm-new-thing-app': {
      extensions: [{ name: 'n', slot: 'homepage-dashboard-slot', meta: { name: 'new-thing', title: 'new thing' } }],
    },
    '@openmrs/esm-home-app': {},
    '@openmrs/esm-system-admin-app': {},
    '@openmrs/esm-implementer-tools-app': {},
  },
};

beforeEach(() => {
  uiStore.reset();
  clearRecentPatients();
  window.sessionStorage.clear();
  (useSession as jest.Mock).mockReturnValue({
    authenticated: true,
    user: { display: 'admin', person: { display: 'Nurse Sample' } },
    sessionLocation: { uuid: 'l1', display: 'OPD Block A' },
  });
  (useConfig as jest.Mock).mockReturnValue(testConfig());
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => registry })) as unknown as typeof fetch;
});

describe('desktop links (from the distro registry + config)', () => {
  it('keeps configured apps whose module is installed, adds unlisted home dashboards, splits groups', () => {
    const links = buildDesktopLinks(testConfig().navigation.desktopLinks, registry);
    const ids = links.map((l) => l.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        'appointments',
        'billing',
        'ward',
        'home',
        'system-administration',
        'implementer-tools',
        'home-new-thing',
      ]),
    );
    expect(ids).not.toContain('laboratory'); // module not in this registry
    expect(links.find((l) => l.id === 'home-new-thing')).toMatchObject({
      label: 'New thing',
      href: '/openmrs/spa/home/new-thing',
      group: 'clinic',
    });
    expect(links.find((l) => l.id === 'appointments')?.href).toBe('/openmrs/spa/home/appointments');
    expect(links.filter((l) => l.group === 'system').map((l) => l.id)).toEqual([
      'home',
      'system-administration',
      'implementer-tools',
    ]);
  });

  it('without a registry, shows the whole configured list', () => {
    expect(buildDesktopLinks(testConfig().navigation.desktopLinks, null).length).toBe(
      testConfig().navigation.desktopLinks.length,
    );
  });
});

describe('top-left menu (drawer)', () => {
  it('menu button on the left opens a glass drawer: who/where, This app, Recent patients, Sign out; no desktop links (TASK-0028)', async () => {
    rememberPatient({ uuid: P1, name: 'Asha Example', identifier: 'TEST-000123' });
    renderInApp(<AppShell title="Today">x</AppShell>, '/today');
    const header = screen.getByRole('banner');
    const buttons = within(header).getAllByRole('button');
    expect(buttons[0]).toHaveAccessibleName('Menu'); // left slot
    await userEvent.click(buttons[0]);
    const dialog = await screen.findByRole('dialog', { name: 'Menu' });
    expect(within(dialog).getByText('Nurse Sample')).toBeInTheDocument();
    expect(within(dialog).getByText('OPD Block A')).toBeInTheDocument();
    for (const h of ['This app', 'Recent patients']) {
      expect(await within(dialog).findByRole('heading', { name: h })).toBeInTheDocument();
    }
    // TASK-0028: phone first. No Clinic / Full system groups, no ↗ item: on app screens the drawer is top-LEFT.
    for (const h of ['This patient', 'Clinic', 'Full system', 'Desktop']) {
      expect(within(dialog).queryByRole('heading', { name: h })).not.toBeInTheDocument();
    }
    expect(within(dialog).queryByRole('link', { name: /full desktop view|Full system|Implementer tools/ })).not.toBeInTheDocument();
    expect(within(dialog).queryByText('Design gallery')).not.toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Sign out' })).toBeInTheDocument();

    await userEvent.click(within(dialog).getByRole('link', { name: /Asha Example/ }));
    expect(screen.getByTestId('location')).toHaveTextContent(`/patient/${P1}/summary`);
    expect(screen.queryByRole('dialog', { name: 'Menu' })).not.toBeInTheDocument();
  });

  it('TASK-0028: "Full system" in the top-right account menu is the one way to desktop (sets the desktop-view flag)', async () => {
    const assign = jest.fn();
    const orig = window.location;
    Object.defineProperty(window, 'location', { configurable: true, value: { ...orig, assign } });
    renderInApp(<AppShell title="Today">x</AppShell>, '/today');
    const header = screen.getByRole('banner');
    const buttons = within(header).getAllByRole('button');
    expect(buttons[buttons.length - 1]).toHaveAccessibleName(/^Account menu/); // top-right
    await userEvent.click(buttons[buttons.length - 1]);
    const item = await screen.findByRole('menuitem', { name: /Full system/ });
    expect(item).toHaveAccessibleName('Full system (full desktop view)');
    await userEvent.click(item);
    expect(window.sessionStorage.getItem('agenticmrs.desktopView')).toBe('1');
    expect(assign).toHaveBeenCalledWith('/openmrs/spa/home');
    Object.defineProperty(window, 'location', { configurable: true, value: orig });
  });

  it('Escape closes; the design gallery shows only with the dev flag', async () => {
    (useConfig as jest.Mock).mockReturnValue(
      testConfig({ navigation: { ...testConfig().navigation, showDesignGallery: true } }),
    );
    renderInApp(<AppShell title="Today">x</AppShell>, '/today');
    act(() => uiStore.openDrawer());
    const dialog = await screen.findByRole('dialog', { name: 'Menu' });
    expect(within(dialog).getByText('Design gallery')).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Menu' })).not.toBeInTheDocument());
  });

  it('Sign out asks first', async () => {
    renderInApp(<AppShell title="Today">x</AppShell>, '/today');
    act(() => uiStore.openDrawer());
    await userEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
    expect(await screen.findByRole('dialog', { name: 'Sign out of AgenticMRS on this phone?' })).toBeInTheDocument();
  });

  it('patient screens: Back stays left, Menu takes the avatar slot (top-right), drawer: This patient on the phone, then "Full system"', async () => {
    renderInApp(
      <AppShell title="Asha Example" back={{ label: 'Back', to: '/patients' }}>
        x
      </AppShell>,
      `/patient/${P1}/summary`,
    );
    const buttons = within(screen.getByRole('banner')).getAllByRole('button');
    expect(buttons[0]).toHaveAccessibleName('Back');
    expect(buttons[buttons.length - 1]).toHaveAccessibleName('Menu');
    expect(screen.queryByRole('button', { name: /Account menu/ })).not.toBeInTheDocument();
    await userEvent.click(buttons[buttons.length - 1]);
    const dialog = await screen.findByRole('dialog', { name: 'Menu' });
    // TASK-0036 #13: two groups, clinical first, then admin
    const clinical = within(dialog).getByRole('heading', { name: 'This patient · Clinical' }).closest('section')!;
    const group = within(dialog).getByRole('heading', { name: 'This patient · Admin' }).closest('section')!;
    expect(clinical.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const texts = (g: HTMLElement) =>
      within(g)
        .getAllByRole('link')
        .map((l) => l.textContent?.replace('(full desktop view)', '').trim());
    const clinicalItems = texts(clinical);
    expect(clinicalItems.slice(0, 4)).toEqual(['ProblemsActive and resolved', 'AllergiesEdit or delete', 'MedicinesActive and past', 'ImmunizationsDoses, due and overdue']);
    expect(clinicalItems).toContain('RecordsScanned records and photos');
    expect(clinicalItems).toContain('FamilyOn the summary');
    expect(clinicalItems.slice(-4)).toEqual([
      'VisitsPast visits and what was recorded',
      'ProgramsEnrol, status, complete',
      'Clinical formsFill a form for this visit',
      'Vitals historyEvery reading, with flags',
    ]);
    expect(within(clinical).getByRole('link', { name: /Immunizations/ })).toHaveAttribute('href', `/openmrs/spa/agenticmrs/patient/${P1}/immunizations`);
    expect(texts(group)).toEqual([
      'Appointments',
      'Bill and checkout',
      // TASK-0042 #7: admission starts on the phone (sheet on the summary)
      'Admit to ward…Request admission or admit now',
      'Edit patient detailsName, sex, date of birth',
      'Message about this patientSends a chart link only',
      'Add to queueQueue at this location',
    ]);
    expect(within(group).getByRole('link', { name: /Admit to ward/ })).toHaveAttribute('href', `/openmrs/spa/agenticmrs/patient/${P1}/summary?open=admit`);
    // TASK-0028: no desktop chart link in This patient; the top-right menu's one desktop item is "Full system".
    expect(within(group).queryByRole('link', { name: /full chart|full desktop view/ })).not.toBeInTheDocument();
    const desktop = within(dialog).getAllByRole('link', { name: /full desktop view/ });
    expect(desktop).toHaveLength(1);
    expect(desktop[0]).toHaveAccessibleName(/^Full system/);
    expect(desktop[0]).toHaveAttribute('href', '/openmrs/spa/home');
    // TASK-0021: chart link only, colleague picked in Messages
    expect(within(group).getByRole('link', { name: /Message about this patient/ })).toHaveAttribute(
      'href',
      `/openmrs/spa/agenticmrs/messages?about=${P1}`,
    );
    // TASK-0022: Bill moved here; Results / Orders live in the patient bar only
    expect(within(group).getByRole('link', { name: 'Bill and checkout' })).toHaveAttribute(
      'href',
      `/openmrs/spa/agenticmrs/patient/${P1}/checkout`,
    );
    expect(within(group).queryByRole('link', { name: 'Results' })).not.toBeInTheDocument();
    expect(within(group).queryByRole('link', { name: 'Orders' })).not.toBeInTheDocument();
    expect(within(clinical).getByRole('link', { name: /Allergies/ })).toHaveAttribute(
      'href',
      `/openmrs/spa/agenticmrs/patient/${P1}/allergies`,
    );
    expect(within(group).getByRole('link', { name: 'Appointments' })).toHaveAttribute(
      'href',
      `/openmrs/spa/agenticmrs/patient/${P1}/appointments`,
    );
  });
});

describe('bottom bars', () => {
  // BUG-0079: Queue joined the app bar (thumb zone); the Assistant stays the 4th slot, as on the patient bar
  it('app bar: Today · Patients · Queue · Assistant · Tasks · More, the Assistant opens the assistant', async () => {
    renderInApp(<AppShell title="Today">x</AppShell>, '/today');
    const nav = screen.getByRole('navigation', { name: 'Main navigation' });
    const items = Array.from(nav.querySelectorAll('a, button'));
    expect(items.map((i) => i.textContent)).toEqual(['Today', 'Patients', 'Queue', 'Ask', 'Tasks', 'More']);
    const assist = within(nav).getByRole('button', { name: 'Ask the assistant' });
    expect(assist).toHaveAttribute('aria-haspopup', 'dialog');
    await userEvent.click(assist);
    expect(await screen.findByRole('dialog', { name: 'Assistant' })).toBeInTheDocument();
  });

  it('patient bar on /patient/:uuid/*: Summary · Vitals · Results · Assistant · Orders · Notes (TASK-0022)', async () => {
    renderInApp(
      <AppShell title="Visit notes" back={{ label: 'Back', to: '/patients' }}>
        x
      </AppShell>,
      `/patient/${P1}/notes`,
    );
    expect(screen.queryByRole('navigation', { name: 'Main navigation' })).not.toBeInTheDocument();
    const nav = screen.getByRole('navigation', { name: 'Patient navigation' });
    expect(Array.from(nav.querySelectorAll('a, button')).map((i) => i.textContent)).toEqual([
      'Summary',
      'Vitals',
      'Results',
      'Ask',
      'Orders',
      'Notes',
    ]);
    expect(within(nav).getByRole('link', { name: 'Notes' })).toHaveAttribute('aria-current', 'page');
    expect(within(nav).queryByRole('link', { name: 'Bill' })).not.toBeInTheDocument();
    await userEvent.click(within(nav).getByRole('link', { name: 'Orders' }));
    expect(screen.getByTestId('location')).toHaveTextContent(`/patient/${P1}/orders`);
    expect(within(nav).getByRole('link', { name: 'Orders' })).toHaveAttribute('aria-current', 'page');
    await userEvent.click(within(nav).getByRole('link', { name: 'Results' }));
    expect(screen.getByTestId('location')).toHaveTextContent(`/patient/${P1}/results`);
  });

  it('assistant can be turned off in config (no centre item)', () => {
    (useConfig as jest.Mock).mockReturnValue(testConfig({ assistant: { ...testConfig().assistant, enabled: false } }));
    renderInApp(<AppShell title="Today">x</AppShell>, '/today');
    expect(
      within(screen.getByRole('navigation', { name: 'Main navigation' })).queryByRole('button', { name: /assistant/i }),
    ).not.toBeInTheDocument();
  });
});

describe('Messages in the menu (TASK-0021)', () => {
  it('unread count on the menu button and the Messages item', async () => {
    const { setUnreadCount } = jest.requireActual('../messages/unread');
    renderInApp(<AppShell title="Today">x</AppShell>, '/today');
    expect(screen.getByTestId('menu-button')).toHaveAccessibleName('Menu');
    act(() => setUnreadCount(3));
    expect(screen.getByTestId('menu-button')).toHaveAccessibleName('Menu, 3 unread messages');
    await userEvent.click(screen.getByTestId('menu-button'));
    const dialog = await screen.findByRole('dialog', { name: 'Menu' });
    const item = within(dialog).getByRole('link', { name: /Messages/ });
    expect(item).toHaveTextContent('3 unread');
    await userEvent.click(item);
    expect(screen.getByTestId('location')).toHaveTextContent('/messages');
    act(() => setUnreadCount(0));
  });
});

describe('L-12 limited mode (TASK-0035): pharmacist on role Inventory Dispensing', () => {
  const DISPENSE = 'Task: stockmanagement.stockItems.dispense';
  beforeEach(() => {
    (useSession as jest.Mock).mockReturnValue({
      authenticated: true,
      user: {
        display: 'persona-pharmacist',
        privileges: [{ display: 'Get Locations' }, { display: DISPENSE }],
        roles: [{ display: 'Inventory Dispensing' }],
      },
      sessionLocation: { uuid: 'l1', display: 'Pharmacy' },
    });
  });

  it('bottom bar: Dispensing + More, no Today/Patients/Tasks, no Assistant', () => {
    renderInApp(<AppShell title="Dispensing">x</AppShell>, '/dispensing');
    const bar = screen.getByRole('navigation', { name: 'Main navigation' });
    expect(within(bar).getAllByRole('link').map((l) => l.textContent)).toEqual(['Dispensing', 'More']);
    expect(within(bar).getByRole('link', { name: 'Dispensing' })).toHaveAttribute('aria-current', 'page');
    expect(within(bar).queryByRole('button', { name: /assistant/i })).not.toBeInTheDocument();
  });

  it('menu: Dispensing, More, Settings only; no patients, recent patients or queue', async () => {
    rememberPatient({ uuid: P1, name: 'Asha Example', identifier: 'TEST-000123' });
    renderInApp(<AppShell title="Dispensing">x</AppShell>, '/dispensing');
    await userEvent.click(screen.getByTestId('menu-button'));
    const dialog = await screen.findByRole('dialog', { name: 'Menu' });
    const nav = within(dialog).getByRole('navigation', { name: 'Menu' });
    expect(within(nav).getAllByRole('link').map((l) => l.querySelector('span span')?.textContent)).toEqual([
      'Dispensing',
      'More',
      'Settings',
    ]);
    expect(within(dialog).queryByRole('heading', { name: 'Recent patients' })).not.toBeInTheDocument();
    expect(within(dialog).queryByText('Asha Example')).not.toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Sign out' })).toBeInTheDocument();
    await userEvent.click(within(nav).getByRole('link', { name: /More/ }));
    expect(screen.getByTestId('location')).toHaveTextContent('/more');
  });

  it('BUG-0044: session without a person (role cannot read People): no Full system, one plain line instead', async () => {
    const assign = jest.fn();
    const orig = window.location;
    Object.defineProperty(window, 'location', { configurable: true, value: { ...orig, assign } });
    renderInApp(<AppShell title="Dispensing">x</AppShell>, '/dispensing');
    await userEvent.click(within(screen.getByRole('banner')).getByRole('button', { name: /Account menu/ }));
    const menu = await screen.findByRole('menu', { name: 'Account menu' });
    expect(within(menu).queryByRole('menuitem', { name: /Full system/ })).not.toBeInTheDocument();
    expect(within(menu).getByRole('note')).toHaveTextContent(
      'Full system needs a staff profile on your account. Ask your clinic admin.',
    );
    expect(within(menu).getByRole('menuitem', { name: 'Settings and account' })).toBeInTheDocument();
    expect(assign).not.toHaveBeenCalled();
    Object.defineProperty(window, 'location', { configurable: true, value: orig });
  });

  it('BUG-0044: limited session WITH a person keeps Full system', async () => {
    (useSession as jest.Mock).mockReturnValue({
      authenticated: true,
      user: {
        display: 'persona-pharmacist',
        person: { uuid: 'p1', display: 'Test Pharmacist Persona' },
        privileges: [{ display: 'Get Locations' }, { display: DISPENSE }],
        roles: [{ display: 'Inventory Dispensing' }],
      },
      sessionLocation: { uuid: 'l1', display: 'Pharmacy' },
    });
    renderInApp(<AppShell title="Dispensing">x</AppShell>, '/dispensing');
    await userEvent.click(within(screen.getByRole('banner')).getByRole('button', { name: /Account menu/ }));
    expect(await screen.findByRole('menuitem', { name: /Full system/ })).toBeInTheDocument();
    expect(screen.queryByRole('note')).not.toBeInTheDocument();
  });
});
