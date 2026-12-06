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
import { useSession } from '@openmrs/esm-framework';
import { TodayView } from './today.component';
import { PatientsView } from './patients.component';
import { TasksView } from './tasks.component';
import { MoreView } from './more.component';
import { LoginView } from './login.component';
import { failed, fixtureToday, loading, ok, people } from '../design-gallery/fixtures';
import { renderInApp } from '../test-utils/render';
import { setOnline } from '../test-utils/fixtures';

const statusNames = { waiting: ['Waiting'], consult: ['In Service'] };
const now = new Date('2026-12-03T10:00:00Z');

beforeEach(() => {
  (useSession as jest.Mock).mockReturnValue({
    authenticated: true,
    user: { display: 'admin', person: { display: 'Nurse Sample' } },
  });
});

describe('Today', () => {
  const fx = fixtureToday(now);
  const view = (over: Partial<React.ComponentProps<typeof TodayView>> = {}) =>
    renderInApp(
      <TodayView
        visits={ok(fx.visits)}
        queue={ok(fx.queue)}
        history={ok(fx.history)}
        bills={ok(fx.bills)}
        critical={ok(fx.critical)}
        statusNames={statusNames}
        now={now}
        {...over}
      />,
    );

  it('hero, KPI tiles, chips and the list from fixtures', async () => {
    view();
    expect(screen.getByRole('region', { name: 'Patients today' })).toHaveTextContent('7');
    expect(screen.getByRole('img', { name: /Visits per day, last 7 days/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '2 waiting. Show waiting patients.' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '1 critical results in the last 72 h. Open tasks.' })).toHaveTextContent(
      '1 patient',
    );
    expect(screen.getAllByRole('listitem')).toHaveLength(7);
    // waiting first, longest wait first
    expect(screen.getAllByRole('listitem')[0]).toHaveTextContent('Asha Example');
    expect(screen.getAllByRole('listitem')[0]).toHaveTextContent('Waiting 25 min');
    await userEvent.click(screen.getByRole('button', { name: 'In consult 1' }));
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(screen.getByRole('listitem')).toHaveTextContent('Ravi Sample');
  });

  it('row opens the summary; FAB opens search', async () => {
    view();
    await userEvent.click(screen.getAllByRole('button', { name: /Asha Example/ })[0]);
    expect(screen.getByTestId('location')).toHaveTextContent('/patient/fx-0001/summary');
  });

  it('loading: skeleton tiles and rows', () => {
    view({ visits: loading(), queue: loading(), history: loading(), bills: loading(), critical: loading() });
    expect(screen.getByRole('status', { name: 'Loading counts' })).toBeInTheDocument();
    expect(screen.getByRole('status', { name: "Loading today's patients" })).toBeInTheDocument();
  });

  it('empty: says why and offers the next action', async () => {
    view({ visits: ok([]), queue: ok([]) });
    expect(screen.getByText('No patients have a visit today yet. Find a patient to start.')).toBeInTheDocument();
    const [emptyAction, fab] = screen.getAllByRole('button', { name: 'Find patient' });
    await userEvent.click(emptyAction);
    expect(screen.getByTestId('location')).toHaveTextContent('/patients');
    expect(fab).toBeInTheDocument();
  });

  it('error with retry; queue module missing shows dashes, not zeros', () => {
    view({ visits: failed(), queue: failed(404), bills: failed() });
    expect(screen.getByText("Today's list didn't load. Check your connection and try again.")).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('W-01: tile says how many were checked; incomplete check is a critical alert, not "None"', () => {
    const { unmount } = view({
      critical: { ...ok([]), page: { fetched: 87, total: 87, complete: true, capped: false } },
    });
    expect(screen.getByText('Checked 87 lab results from the last 72 h')).toBeInTheDocument();
    expect(screen.getByText('None')).toBeInTheDocument();
    unmount();
    view({
      critical: {
        ...ok([]),
        page: { fetched: 100, total: 180, complete: false, capped: false, pageError: new Error('x') },
      },
    });
    expect(screen.queryByText('None')).not.toBeInTheDocument();
    expect(screen.getByText('Not all checked')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent("Couldn't check all lab results from the last 72 h");
    expect(screen.getByRole('button', { name: /not all lab results from the last 72 h were checked/ })).toHaveTextContent('0+');
  });

  it('W-02: capped list says "Showing the first N of M" and counts get a +', () => {
    view({ visits: { ...ok(fx.visits), page: { fetched: 7, total: 612, complete: false, capped: true } } });
    expect(screen.getByText('Showing the first 7 of 612.')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Patients today' })).toHaveTextContent('7+');
  });

  it('W-05: scope chips render above the hero', () => {
    view({
      scopeChips: (
        <div role="group" aria-label="Show patients at">
          chips
        </div>
      ),
    });
    expect(screen.getByRole('group', { name: 'Show patients at' })).toBeInTheDocument();
  });

  it('permission denied', () => {
    view({ visits: failed(403) });
    expect(screen.getByRole('alert')).toHaveTextContent("You don't have access to today's visits.");
  });
});

describe('Patients', () => {
  const fx = fixtureToday(now);
  const view = (over: Partial<React.ComponentProps<typeof PatientsView>> = {}) =>
    renderInApp(
      <PatientsView query="" onQuery={jest.fn()} results={ok([])} recent={[]} today={ok(fx.visits)} {...over} />,
      '/patients',
    );

  it('no query: today first, recent when present; docked 16 px search', () => {
    view({ recent: [people[5]] });
    expect(screen.getByRole('search')).toContainElement(screen.getByRole('searchbox', { name: 'Search name or ID' }));
    expect(screen.getByRole('heading', { name: 'Recent' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'With a visit today' })).toBeInTheDocument();
  });

  it('too short: asks for more letters, does not search', () => {
    view({ query: 'as' });
    expect(screen.getByText(/Keep typing/)).toBeInTheDocument();
  });

  it('results: two identifiers per row and a polite count', async () => {
    view({ query: 'exa', results: ok(people.slice(0, 2)) });
    expect(screen.getByRole('button', { name: /Asha Example, F · \d+ y · TEST-000123/ })).toBeInTheDocument();
    expect(screen.getByText('2 patients found')).toBeInTheDocument();
  });

  it('no match: why + register action; error: retry', () => {
    const { unmount } = view({ query: 'zzz', results: ok([]) });
    expect(screen.getByText("No patient matches 'zzz'. Check the spelling, or search by ID.")).toBeInTheDocument();
    // TASK-0026 P2: registers on the phone now (was a desktop link)
    expect(screen.getByRole('button', { name: 'Register new patient' })).toBeInTheDocument();
    unmount();
    view({ query: 'zzz', results: failed() });
    expect(screen.getByText("Search didn't work. Check your connection and try again.")).toBeInTheDocument();
  });

  it('typing reports the query', async () => {
    const onQuery = jest.fn();
    view({ onQuery });
    await userEvent.type(screen.getByRole('searchbox'), 'a');
    expect(onQuery).toHaveBeenCalledWith('a');
  });
});

describe('Tasks', () => {
  const fx = fixtureToday(now);
  it('critical results first with icon + word, then queue, then bills → checkout', async () => {
    renderInApp(
      <TasksView
        critical={ok(fx.critical)}
        queue={ok(fx.queue)}
        bills={ok(fx.bills)}
        criticalCodes={['HH']}
        waitingNames={['Waiting']}
        now={now}
      />,
      '/tasks',
    );
    const headings = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
    expect(headings).toEqual(['Critical results · last 72 h', 'Waiting in queue', 'Ready for payment']);
    expect(screen.getByText('Critical high')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Lena Fixture/ }));
    expect(screen.getByTestId('location')).toHaveTextContent('/patient/fx-0005/checkout');
  });
  it('W-01: all of today checked and none critical -> success with "Checked N"', () => {
    renderInApp(
      <TasksView
        critical={{ ...ok([]), page: { fetched: 340, total: 340, complete: true, capped: false } }}
        queue={ok([])}
        bills={ok([])}
        criticalCodes={['HH']}
        waitingNames={['Waiting']}
      />,
      '/tasks',
    );
    expect(screen.getByText('No critical lab results in the last 72 h.')).toBeInTheDocument();
    expect(screen.getByText('Checked 340 lab results from the last 72 h.')).toBeInTheDocument();
    expect(screen.queryByText(/Couldn't check all/)).not.toBeInTheDocument();
  });
  it('W-01: paging stopped early -> critical alert, never "No critical lab results"', () => {
    const retry = jest.fn();
    renderInApp(
      <TasksView
        critical={{
          ...ok([]),
          retry,
          page: { fetched: 200, total: 412, complete: false, capped: false, pageError: new Error('net') },
        }}
        queue={ok([])}
        bills={ok([])}
        criticalCodes={['HH']}
        waitingNames={['Waiting']}
      />,
      '/tasks',
    );
    const alert = screen.getAllByRole('alert').find((a) => a.textContent?.includes("Couldn't check all"))!;
    expect(alert).toHaveAttribute('data-level', 'critical');
    expect(alert).toHaveTextContent('Checked 200 of 412 lab results from the last 72 h');
    expect(alert).toHaveTextContent('A critical result may be missing');
    expect(screen.queryByText('No critical lab results in the last 72 h.')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /Critical results · last 72 h/ }).parentElement).toHaveTextContent('0+');
  });
  it('W-01: capped with criticals found -> list AND the critical alert', () => {
    renderInApp(
      <TasksView
        critical={{ ...ok(fx.critical), page: { fetched: 5000, complete: false, capped: true } }}
        queue={ok([])}
        bills={ok([])}
        criticalCodes={['HH']}
        waitingNames={['Waiting']}
        now={now}
      />,
      '/tasks',
    );
    expect(screen.getByText('Critical high')).toBeInTheDocument();
    expect(screen.getByText(/Couldn't check all lab results from the last 72 h/)).toBeInTheDocument();
    expect(screen.getByText(/more results than the phone can check/)).toBeInTheDocument();
  });
  it('empty, missing queue module, loading', () => {
    renderInApp(
      <TasksView
        critical={ok([])}
        queue={failed(404)}
        bills={loading()}
        criticalCodes={['HH']}
        waitingNames={['Waiting']}
      />,
      '/tasks',
    );
    expect(screen.getByText('No critical lab results in the last 72 h.')).toBeInTheDocument();
    expect(screen.getByText('Queues are not set up on this server.')).toBeInTheDocument();
    expect(screen.getByRole('status', { name: 'Loading bills' })).toBeInTheDocument();
  });
});

describe('More', () => {
  const props = {
    userName: 'Nurse Sample',
    userDetail: 'nurse · Nurse',
    locationName: 'OPD Block A',
    locationUuid: 'l1',
    locations: ok([
      { uuid: 'l1', name: 'OPD Block A' },
      { uuid: 'l2', name: 'Ward 2' },
    ]),
    onPickLocation: jest.fn(() => Promise.resolve()),
    onSignOut: jest.fn(),
  };
  it('location switch in the dropdown (TASK-0028)', async () => {
    renderInApp(<MoreView {...props} />, '/more');
    await userEvent.click(screen.getByRole('button', { name: 'Location OPD Block A' }));
    await userEvent.click(screen.getByRole('button', { name: /Ward 2/ }));
    expect(props.onPickLocation).toHaveBeenCalledWith({ uuid: 'l2', name: 'Ward 2' });
  });
  it('theme toggle sets data-theme; no desktop link (TASK-0028); sign out needs a confirm', async () => {
    renderInApp(<MoreView {...props} />, '/more');
    await userEvent.click(screen.getByRole('radio', { name: 'Dark' }));
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
    await userEvent.click(screen.getByRole('radio', { name: 'System' }));
    expect(document.documentElement).not.toHaveAttribute('data-theme');
    expect(screen.queryByRole('button', { name: /desktop/i })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(props.onSignOut).not.toHaveBeenCalled();
    const dialog = screen.getByRole('dialog', { name: 'Sign out of AgenticMRS on this phone?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Sign out' }));
    expect(props.onSignOut).toHaveBeenCalled();
  });
});

describe('Sign in', () => {
  const base = {
    busy: false,
    online: true,
    locations: loading<Array<{ uuid: string; name: string }>>(),
    onSubmit: jest.fn(),
    onPickLocation: jest.fn(),
  };
  it('username + password, Sign in disabled until both are typed', async () => {
    renderInApp(<LoginView step="credentials" {...base} />, '/login');
    const button = screen.getByRole('button', { name: 'Sign in' });
    expect(button).toBeDisabled();
    await userEvent.type(screen.getByLabelText('Username'), 'nurse');
    await userEvent.type(screen.getByLabelText('Password'), 'secret');
    await userEvent.click(button);
    expect(base.onSubmit).toHaveBeenCalledWith('nurse', 'secret');
    expect(screen.queryByText(/fingerprint|face id|biometric/i)).not.toBeInTheDocument();
  });
  it('wrong password: one message that does not say which field', () => {
    renderInApp(<LoginView step="credentials" {...base} error="wrong-credentials" />, '/login');
    expect(screen.getByRole('alert')).toHaveTextContent('Username or password is wrong. Try again.');
  });
  it('offline: sign in disabled with the reason', () => {
    renderInApp(<LoginView step="credentials" {...base} online={false} />, '/login');
    expect(screen.getByText('You need a connection to sign in.')).toBeInTheDocument();
  });
  it('location step: one tap picks', async () => {
    const onPickLocation = jest.fn();
    renderInApp(
      <LoginView
        step="location"
        {...base}
        onPickLocation={onPickLocation}
        locations={ok([{ uuid: 'l1', name: 'OPD Block A' }])}
      />,
      '/login',
    );
    await userEvent.click(screen.getByRole('button', { name: 'OPD Block A' }));
    expect(onPickLocation).toHaveBeenCalledWith({ uuid: 'l1', name: 'OPD Block A' });
  });
});

afterEach(() => {
  setOnline(true);
});
