/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// TASK-0028 phone shell: brand logo, location dropdown + default + Add location, Add to queue from the list row and
// the chart menu, chart background, desktop only via "Full system", assistant locked to the chart's patient.
// Synthetic data only; the assistant gateway is a jest mock (no engine is called).
import React from 'react';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SWRConfig } from 'swr';
import { openmrsFetch, restBaseUrl, setSessionLocation, useConfig, usePatient, useSession } from '@openmrs/esm-framework';
import AppShell from './app-shell.component';
import BrandLogo from '../components/brand-logo.component';
import LocationPicker from '../components/location-picker.component';
import { LoginView } from '../screens/login.component';
import LoginScreen from '../screens/login.component';
import { PatientsView } from '../screens/patients.component';
import AddToQueueFor from '../queue/add-to-queue-for.component';
import { uiStore } from '../assistant/assistant-store';
import { AssistantDepsContext, type AssistantDeps } from '../assistant/client';
import type { AssistAction, AssistResponse } from '../assistant/contract';
import { chartAllows, lockToPatient } from '../assistant/scope-lock';
import { saveDefaultLocation } from '../resources/session.resource';
import { clearRecentPatients } from '../resources/patients.resource';
import { fixtureToday, loading, ok, people } from '../design-gallery/fixtures';
import { renderInApp } from '../test-utils/render';
import { setOnline, testConfig } from '../test-utils/fixtures';

const P1 = '00000000-0000-4000-8000-000000000001';
const P2 = '00000000-0000-4000-8000-000000000002';
const fetchMock = openmrsFetch as jest.Mock;
const fresh = (ui: React.ReactElement) => <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{ui}</SWRConfig>;
const settle = () => act(() => new Promise((r) => setTimeout(r, 60)));
const nurseOnly = () =>
  testConfig({
    buttons: { default: 1, personas: [{ id: 'nurse', roles: ['Nurse'], show: { 'queue.add': 0, 'location.add': 0 } }] },
  } as never);

beforeEach(() => {
  uiStore.reset();
  clearRecentPatients();
  fetchMock.mockReset();
  window.sessionStorage.clear();
  document.documentElement.removeAttribute('data-amrs-chart');
  (useConfig as jest.Mock).mockReturnValue(testConfig());
  (useSession as jest.Mock).mockReturnValue({
    authenticated: true,
    user: { uuid: 'u1', display: 'admin', person: { display: 'Nurse Sample' }, roles: [] },
    sessionLocation: { uuid: 'l1', display: 'OPD Block A' },
  });
  (usePatient as jest.Mock).mockReturnValue({ patient: { name: [{ given: ['Asha'], family: 'Example' }] }, isLoading: false, error: null });
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ routes: {} }) })) as unknown as typeof fetch;
  setOnline(true);
});

// ---------------------------------------------------------------- brand
describe('brand logo', () => {
  it('uses the served light and dark logo files (cropped to the mark), with one accessible name', () => {
    renderInApp(<BrandLogo />);
    const logo = screen.getByRole('img', { name: 'AgenticMRS' });
    const hrefs = Array.from(logo.querySelectorAll('image')).map((i) => i.getAttribute('href'));
    expect(hrefs).toEqual(['/openmrs/spa/agenticmrs-logo-on-light.svg', '/openmrs/spa/agenticmrs-logo-on-dark.svg']);
    expect(logo.querySelectorAll('svg[aria-hidden="true"]')).toHaveLength(2);
  });
  it('sign-in shows the logo, not the old plus mark', () => {
    renderInApp(<LoginView step="credentials" busy={false} online locations={loading()} onSubmit={jest.fn()} onPickLocation={jest.fn()} />, '/login');
    expect(screen.getByTestId('brand-logo')).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------- location dropdown
describe('location dropdown', () => {
  const many = Array.from({ length: 12 }, (_, i) => ({ uuid: `l${i + 1}`, name: i === 0 ? 'OPD Block A' : `Site ${i + 1}` }));

  it('closed: a 48 px control with the current place; open: list with the current one ticked', async () => {
    const onPick = jest.fn();
    renderInApp(<LocationPicker label="Location" value="l1" locations={ok(many.slice(0, 3))} onPick={onPick} />);
    const trigger = screen.getByRole('button', { name: 'Location OPD Block A' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('button', { name: /Site 2/ })).not.toBeInTheDocument();
    await userEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('button', { name: /OPD Block A\s*Current/ })).toHaveAttribute('aria-current', 'true');
    await userEvent.click(screen.getByRole('button', { name: 'Site 2' }));
    expect(onPick).toHaveBeenCalledWith({ uuid: 'l2', name: 'Site 2' });
  });

  it('long list: search on top filters; no match says so; Escape closes', async () => {
    renderInApp(<LocationPicker label="Location" locations={ok(many)} onPick={jest.fn()} defaultOpen />);
    const search = screen.getByRole('searchbox', { name: 'Find a location' });
    await userEvent.type(search, 'site 1');
    expect(screen.getAllByRole('button', { name: /^Site 1/ }).map((b) => b.textContent)).toEqual(['Site 10', 'Site 11', 'Site 12']);
    await userEvent.clear(search);
    await userEvent.type(search, 'zzz');
    expect(screen.getByText("No location matches 'zzz'.")).toHaveAttribute('role', 'status');
    await userEvent.keyboard('{Escape}');
    expect(screen.getByRole('button', { name: /^Location/ })).toHaveAttribute('aria-expanded', 'false');
  });

  it('short list: no search field', () => {
    renderInApp(<LocationPicker label="Location" locations={ok(many.slice(0, 8))} onPick={jest.fn()} defaultOpen />);
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
  });

  it('error and empty states say what happened and what to do', async () => {
    const retry = jest.fn();
    const { unmount } = renderInApp(
      <LocationPicker label="Location" locations={{ data: undefined, error: new Error('x'), retry }} onPick={jest.fn()} defaultOpen />,
    );
    await userEvent.click(screen.getByRole('button', { name: /Try again|Retry/ }));
    expect(retry).toHaveBeenCalled();
    unmount();
    renderInApp(<LocationPicker label="Location" locations={ok([])} onPick={jest.fn()} defaultOpen />);
    expect(screen.getByText(/No work locations are set up yet/)).toBeInTheDocument();
  });

  it('"Add location" (location.add): name + tags, Login Location preselected, one POST /location, then chosen', async () => {
    fetchMock.mockImplementation(async (url: string, init?: { method?: string; body?: unknown }) => {
      if (url.includes('/locationtag')) {
        return { data: { results: [{ uuid: 't-login', display: 'Login Location' }, { uuid: 't-visit', display: 'Visit Location' }, { uuid: 't-old', display: 'Old', retired: true }] } };
      }
      if (url.endsWith('/location') && init?.method === 'POST') {
        return { data: { uuid: 'l-new', name: 'Test Ward 9' } };
      }
      throw new Error(`unexpected ${url}`);
    });
    const onPick = jest.fn();
    renderInApp(fresh(<LocationPicker label="Location" locations={ok([])} onPick={onPick} defaultOpen />));
    await userEvent.click(screen.getByRole('button', { name: 'Add location' }));
    const sheet = await screen.findByRole('dialog', { name: 'Add location' });
    expect(await within(sheet).findByRole('button', { name: 'Login Location' })).toHaveAttribute('aria-pressed', 'true');
    await settle(); // the sheet moves focus to itself 30 ms after opening (kit Sheet); type after that, as a person would
    expect(within(sheet).queryByRole('button', { name: 'Old' })).not.toBeInTheDocument();
    const save = within(sheet).getByRole('button', { name: 'Add and use' });
    expect(save).toBeDisabled();
    await userEvent.type(within(sheet).getByLabelText('Name'), '  Test Ward 9 ');
    await userEvent.click(within(sheet).getByRole('button', { name: 'Visit Location' }));
    await userEvent.click(save);
    await waitFor(() => expect(onPick).toHaveBeenCalledWith({ uuid: 'l-new', name: 'Test Ward 9' }));
    const posts = fetchMock.mock.calls.filter(([, i]) => i?.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(posts[0][0]).toBe(`${restBaseUrl}/location`);
    expect(posts[0][1].body).toEqual({ name: 'Test Ward 9', tags: ['t-login', 't-visit'] });
  });

  it('Add location: 403 says who to ask; hidden for a persona with location.add = 0', async () => {
    fetchMock.mockImplementation(async (url: string, init?: { method?: string }) => {
      if (url.includes('/locationtag')) {
        return { data: { results: [{ uuid: 't-login', display: 'Login Location' }] } };
      }
      if (init?.method === 'POST') {
        throw Object.assign(new Error('forbidden'), { response: { status: 403 } });
      }
      return { data: {} };
    });
    const { unmount } = renderInApp(fresh(<LocationPicker label="Location" locations={ok([])} onPick={jest.fn()} defaultOpen />));
    await userEvent.click(screen.getByRole('button', { name: 'Add location' }));
    const sheet = await screen.findByRole('dialog', { name: 'Add location' });
    await settle();
    await userEvent.type(within(sheet).getByLabelText('Name'), 'X');
    await userEvent.click(within(sheet).getByRole('button', { name: 'Add and use' }));
    expect(await within(sheet).findByRole('alert')).toHaveTextContent("You don't have access to add locations. Ask your system admin.");
    unmount();
    (useConfig as jest.Mock).mockReturnValue(nurseOnly());
    (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { roles: [{ display: 'Nurse' }] } });
    renderInApp(<LocationPicker label="Location" locations={ok([])} onPick={jest.fn()} defaultOpen />);
    expect(screen.queryByRole('button', { name: 'Add location' })).not.toBeInTheDocument();
  });

  it('sign-in step: the list is open on arrival, so choosing stays one tap', async () => {
    const onPickLocation = jest.fn();
    renderInApp(<LoginView step="location" busy={false} online locations={ok(many.slice(0, 3))} onSubmit={jest.fn()} onPickLocation={onPickLocation} />, '/login');
    expect(screen.getByText(/Saved as your default for the next sign-in/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Site 3' }));
    expect(onPickLocation).toHaveBeenCalledWith({ uuid: 'l3', name: 'Site 3' });
  });
});

// ---------------------------------------------------------------- default location (H5)
describe('default location (user property defaultLocation)', () => {
  const httpErr = (status: number) => Object.assign(new Error(`http ${status}`), { response: { status } });
  const props = { defaultLocale: 'en', 'agenticmrs.nostr.nsec': 'synthetic-not-a-key', defaultLocation: 'old' };
  const posts = () => fetchMock.mock.calls.filter(([, i]) => i?.method === 'POST');

  it('saveDefaultLocation (TASK-0058) posts ONE key to the own-settings endpoint; no other property is re-sent', async () => {
    fetchMock.mockImplementation(async (url: string, init?: { method?: string }) =>
      init?.method === 'POST' ? { data: { key: 'defaultLocation', set: true } } : { data: { user: { uuid: 'u1', userProperties: props } } },
    );
    await saveDefaultLocation('l9');
    expect(posts()).toHaveLength(1);
    expect(posts()[0][0]).toBe(`${restBaseUrl}/agenticmrs/me/userproperty`);
    expect(posts()[0][1].body).toEqual({ key: 'defaultLocation', value: 'l9' });
  });

  it('saveDefaultLocation on an older module (endpoint 404) falls back to /user with EVERY existing property (POST replaces the map)', async () => {
    fetchMock.mockImplementation(async (url: string, init?: { method?: string }) => {
      if (url.includes('/agenticmrs/me/')) {
        throw httpErr(404);
      }
      return init?.method === 'POST' ? { data: {} } : { data: { user: { uuid: 'u1', userProperties: props } } };
    });
    await saveDefaultLocation('l9');
    expect(posts()).toHaveLength(2);
    expect(posts()[1][0]).toBe(`${restBaseUrl}/user/u1`);
    expect(posts()[1][1].body).toEqual({ userProperties: { ...props, defaultLocation: 'l9' } });
  });

  it('saveDefaultLocation refused (403, endpoint or fallback) resolves quietly and writes nothing else', async () => {
    fetchMock.mockImplementation(async (url: string, init?: { method?: string }) => {
      if (init?.method === 'POST') {
        throw httpErr(403);
      }
      return { data: { user: { uuid: 'u1', userProperties: props } } };
    });
    await expect(saveDefaultLocation('l9')).resolves.toBeUndefined();
    expect(posts()).toHaveLength(1);
    fetchMock.mockClear();
    fetchMock.mockImplementation(async (url: string, init?: { method?: string }) => {
      if (url.includes('/agenticmrs/me/')) {
        throw httpErr(404);
      }
      if (init?.method === 'POST') {
        throw httpErr(403);
      }
      return { data: { user: { uuid: 'u1', userProperties: props } } };
    });
    await expect(saveDefaultLocation('l9')).resolves.toBeUndefined();
  });

  it('saveDefaultLocation still reports other failures (e.g. 500) to the caller', async () => {
    fetchMock.mockImplementation(async (url: string, init?: { method?: string }) => {
      if (init?.method === 'POST') {
        throw httpErr(500);
      }
      return { data: { user: { uuid: 'u1', userProperties: props } } };
    });
    await expect(saveDefaultLocation('l9')).rejects.toThrow('http 500');
  });

  it('saveDefaultLocation does not write when the default is already that place', async () => {
    fetchMock.mockResolvedValue({ data: { user: { uuid: 'u1', userProperties: { defaultLocation: 'l9' } } } });
    await saveDefaultLocation('l9');
    expect(fetchMock.mock.calls.filter(([, i]) => i?.method === 'POST')).toHaveLength(0);
  });

  function loginFetch(defaultLocation: string | null, locations: Array<{ id: string; name: string }>) {
    fetchMock.mockImplementation(async (url: string, init?: { method?: string }) => {
      if (url.includes('/Location?_tag=Login')) {
        return { data: { resourceType: 'Bundle', total: locations.length, entry: locations.map((resource) => ({ resource })) } };
      }
      if (url.includes('/session?v=custom:(user:(uuid,userProperties))')) {
        return { data: { user: { uuid: 'u1', userProperties: defaultLocation ? { defaultLocation } : {} } } };
      }
      if (init?.method === 'POST') {
        return { data: {} };
      }
      return { data: {} };
    });
  }

  it('next sign-in: the saved default is used without asking (no write)', async () => {
    (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { uuid: 'u1' }, sessionLocation: undefined });
    (setSessionLocation as jest.Mock).mockResolvedValue(undefined);
    loginFetch('l2', [
      { id: 'l1', name: 'OPD Block A' },
      { id: 'l2', name: 'Ward 2' },
    ]);
    renderInApp(fresh(<LoginScreen />), '/login');
    await waitFor(() => expect(setSessionLocation).toHaveBeenCalledWith('l2', expect.anything()));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/today'));
    expect(fetchMock.mock.calls.filter(([, i]) => i?.method === 'POST')).toHaveLength(0);
  });

  it('first sign-in: the picked place becomes the default', async () => {
    (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { uuid: 'u1' }, sessionLocation: undefined });
    (setSessionLocation as jest.Mock).mockResolvedValue(undefined);
    loginFetch(null, [
      { id: 'l1', name: 'OPD Block A' },
      { id: 'l2', name: 'Ward 2' },
    ]);
    renderInApp(fresh(<LoginScreen />), '/login');
    await userEvent.click(await screen.findByRole('button', { name: 'Ward 2' }));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/today'));
    expect(setSessionLocation).toHaveBeenCalledWith('l2', expect.anything());
    const post = fetchMock.mock.calls.find(([, i]) => i?.method === 'POST');
    expect(post[0]).toBe(`${restBaseUrl}/agenticmrs/me/userproperty`);
    expect(post[1].body).toEqual({ key: 'defaultLocation', value: 'l2' });
  });
});

// ---------------------------------------------------------------- add to queue
describe('Add to queue from the patient', () => {
  const base = {
    query: '',
    onQuery: jest.fn(),
    results: ok([]),
    today: { ...ok(fixtureToday().visits), page: undefined },
  };

  it('Patients rows: "Queue" beside each row (own 48 px target) opens Add to queue for that patient', async () => {
    const onQueue = jest.fn();
    renderInApp(<PatientsView {...base} recent={people.slice(0, 2)} onQueue={onQueue} />, '/patients');
    const btn = screen.getAllByRole('button', { name: `Add ${people[0].name} to queue` })[0];
    expect(btn).toHaveTextContent('Queue');
    await userEvent.click(btn);
    expect(onQueue).toHaveBeenCalledWith(people[0]);
    expect(screen.getByTestId('location')).toHaveTextContent('/patients'); // the row itself did not open
  });

  it('Patients rows: no Queue button for a persona with queue.add = 0, or offline', () => {
    (useConfig as jest.Mock).mockReturnValue(nurseOnly());
    (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { roles: [{ display: 'Nurse' }] } });
    const { unmount } = renderInApp(<PatientsView {...base} recent={people.slice(0, 2)} onQueue={jest.fn()} />, '/patients');
    expect(screen.queryByRole('button', { name: /to queue$/ })).not.toBeInTheDocument();
    unmount();
    (useConfig as jest.Mock).mockReturnValue(testConfig());
    renderInApp(<PatientsView {...base} recent={people.slice(0, 2)} onQueue={jest.fn()} online={false} />, '/patients');
    expect(screen.queryByRole('button', { name: /to queue$/ })).not.toBeInTheDocument();
  });

  function queueFetch(entries: Array<unknown>) {
    fetchMock.mockImplementation(async (url: string, init?: { method?: string; body?: unknown }) => {
      if (url.includes('/queue-entry?isEnded=false')) {
        return { data: { results: entries } };
      }
      if (url.includes('/queue?')) {
        return {
          data: {
            results: [
              {
                uuid: 'q1',
                display: 'Triage',
                location: { uuid: 'l1' },
                allowedStatuses: [{ uuid: 's-wait', display: 'Waiting' }],
                allowedPriorities: [{ uuid: 'p1', display: 'Not urgent' }],
              },
            ],
          },
        };
      }
      if (url.includes('/visit?') || url.includes('/visit?patient')) {
        return { data: { results: [{ uuid: 'v1', startDatetime: '2026-12-06T08:00:00.000+0000', visitType: { display: 'Facility Visit' } }] } };
      }
      if (url.includes('/visittype')) {
        return { data: { results: [] } };
      }
      if (init?.method === 'POST') {
        return { data: { uuid: 'vqe1' } };
      }
      return { data: { results: [] } };
    });
  }

  it('sheet: not queued -> queue + priority picked, one POST /visit-queue-entry in the active visit', async () => {
    queueFetch([]);
    const onClose = jest.fn();
    renderInApp(fresh(<AddToQueueFor patientUuid={P1} patientName="Asha Example" onClose={onClose} />));
    const sheet = await screen.findByRole('dialog', { name: 'Add to queue' });
    const add = within(sheet).getByRole('button', { name: 'Add to queue' });
    await waitFor(() => expect(add).toBeEnabled());
    await userEvent.click(add);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const posts = fetchMock.mock.calls.filter(([, i]) => i?.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(posts[0][0]).toBe(`${restBaseUrl}/visit-queue-entry`);
    expect(posts[0][1].body).toMatchObject({ visit: { uuid: 'v1' }, queueEntry: { queue: { uuid: 'q1' }, status: { uuid: 's-wait' }, priority: { uuid: 'p1' }, patient: { uuid: P1 } } });
  });

  it('sheet: already queued -> the hand-off sheet (TASK-0039 #4), no add button', async () => {
    queueFetch([{ uuid: 'e1', status: { uuid: 's-wait', display: 'Waiting' }, queue: { uuid: 'q1', display: 'Triage' }, patient: { uuid: P1, display: 'Asha Example' } }]);
    renderInApp(fresh(<AddToQueueFor patientUuid={P1} onClose={jest.fn()} />));
    const sheet = await screen.findByRole('dialog', { name: 'Send to another queue' });
    expect(within(sheet).getByText(/Now: Triage · Waiting/)).toBeInTheDocument();
    expect(within(sheet).getByText('Asha Example')).toBeInTheDocument(); // name from the cached patient record
    expect(within(sheet).queryByRole('button', { name: 'Add to queue' })).not.toBeInTheDocument();
  });

  it('chart menu (top-right on patient screens): "Add to queue" opens the sheet', async () => {
    queueFetch([]);
    renderInApp(
      fresh(
        <AppShell title="Asha Example" back={{ label: 'Back', to: '/patients' }}>
          x
        </AppShell>,
      ),
      `/patient/${P1}/vitals`,
    );
    act(() => uiStore.openDrawer());
    const menu = await screen.findByRole('dialog', { name: 'Menu' });
    await userEvent.click(within(menu).getByRole('link', { name: /^Add to queue/ }));
    expect(await screen.findByRole('dialog', { name: 'Add to queue' })).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------- chart background
describe('patient chart background', () => {
  it('chart screens mark the shell and <html> (sage page token); app screens do not', () => {
    const { unmount, container } = renderInApp(
      <AppShell title="Asha Example" back={{ label: 'Back', to: '/patients' }}>
        x
      </AppShell>,
      `/patient/${P1}/summary`,
    );
    expect(container.querySelector('[data-amrs-shell-root]')).toHaveAttribute('data-amrs-chart', '');
    expect(document.documentElement).toHaveAttribute('data-amrs-chart');
    unmount();
    expect(document.documentElement).not.toHaveAttribute('data-amrs-chart');
    const app = renderInApp(<AppShell title="Today">x</AppShell>, '/today');
    expect(app.container.querySelector('[data-amrs-shell-root]')).not.toHaveAttribute('data-amrs-chart');
    expect(document.documentElement).not.toHaveAttribute('data-amrs-chart');
  });
});

// ---------------------------------------------------------------- assistant chart lock
describe('assistant: in a chart it acts on that patient only', () => {
  const a = (x: Record<string, unknown>) => ({ id: 'a1', summary: 's', confirm: 'auto', ...x }) as unknown as AssistAction;

  it('chartAllows: this patient yes; other patients, lookups, patientFrom and app-wide lists no', () => {
    expect(chartAllows(a({ tool: 'record_vitals', args: { patientUuid: P1, values: {} }, confirm: 'review' }), P1)).toBe(true);
    expect(chartAllows(a({ tool: 'record_vitals', args: { values: {} }, confirm: 'review' }), P1)).toBe(true);
    expect(chartAllows(a({ tool: 'open_screen', args: { screen: 'results' } }), P1)).toBe(true);
    expect(chartAllows(a({ tool: 'send_message', args: { to: 'Dr Sample', text: 'x' }, confirm: 'review' }), P1)).toBe(true);
    expect(chartAllows(a({ tool: 'record_vitals', args: { patientUuid: P2, values: {} }, confirm: 'review' }), P1)).toBe(false);
    expect(chartAllows(a({ tool: 'open_patient', args: { query: 'someone' } }), P1)).toBe(false);
    expect(chartAllows(a({ tool: 'search_by_phone', args: { phone: '+15550100' } }), P1)).toBe(false);
    expect(chartAllows(a({ tool: 'draft_note', args: { text: 'x' }, patientFrom: 'a0', confirm: 'review' }), P1)).toBe(false);
    expect(chartAllows(a({ tool: 'show_tasks', args: {} }), P1)).toBe(false);
    expect(chartAllows(a({ tool: 'open_screen', args: { screen: 'queue' } }), P1)).toBe(false);
  });

  it('lockToPatient: outside a chart nothing changes', () => {
    const res = { contractVersion: 2, source: 'llm', reply: 'ok', actions: [a({ tool: 'open_patient', args: { query: 'x' } })] } as unknown as AssistResponse;
    expect(lockToPatient(res, undefined)).toEqual({ res, refused: 0 });
    expect(lockToPatient(res, P1).refused).toBe(1);
    expect(lockToPatient(res, P1).res.actions).toEqual([]);
  });

  async function openAssistant(reply: Record<string, unknown>, route: string) {
    const client = {
      kind: 'gateway' as const,
      status: jest.fn(async () => ({ mode: 'local', features: { assistant: true } })),
      assist: jest.fn(async () => reply as unknown as AssistResponse),
    };
    const deps: Partial<AssistantDeps> = { client, fallback: null };
    renderInApp(
      fresh(
        <AssistantDepsContext.Provider value={deps}>
          <AppShell title="Screen" back={route.startsWith('/patient') ? { label: 'Back', to: '/patients' } : undefined}>
            x
          </AppShell>
        </AssistantDepsContext.Provider>,
      ),
      route,
    );
    act(() => uiStore.openAssistant());
    const dialog = await screen.findByRole('dialog', { name: 'Assistant' });
    await act(() => new Promise((r) => setTimeout(r, 60)));
    return { dialog, client };
  }

  const mixed = {
    source: 'llm',
    reply: 'Here you go.',
    actions: [
      { tool: 'open_patient', args: { query: 'Ben Sample' }, summary: 'Open patient: Ben Sample', confirm: 'tap' },
      { tool: 'record_vitals', args: { patientUuid: P1, values: { systolic: 120 } }, summary: 'Record vitals (review): BP 120', confirm: 'review' },
      { tool: 'draft_note', args: { patientUuid: P2, text: 'x' }, summary: 'Draft note (review): x', confirm: 'review' },
    ],
  };

  it('in a chart: scope line shown; cross-patient steps refused with a plain message; this patient still works', async () => {
    const { dialog, client } = await openAssistant(mixed, `/patient/${P1}/summary`);
    expect(within(dialog).getByTestId('assistant-scope')).toHaveTextContent('Only for Asha Example while this chart is open.');
    await userEvent.type(within(dialog).getByLabelText('Ask the assistant'), 'open Ben Sample and bp 120{Enter}');
    // TASK-0037: the chart summary goes with the message; it is the OPEN patient's only (name from this chart)
    expect(client.assist).toHaveBeenCalledWith(
      expect.objectContaining({ context: expect.objectContaining({ screen: 'summary', patientUuid: P1, chart: expect.objectContaining({ patient: expect.objectContaining({ name: 'Asha Example' }) }) }) }),
    );
    const sent = (client.assist.mock.calls[0] as unknown as [{ context: { chart: unknown } }])[0].context.chart;
    expect(JSON.stringify(sent)).not.toContain(P2);
    expect(await within(dialog).findByText(/In this chart I only work on Asha Example/)).toBeInTheDocument();
    expect(within(dialog).getByRole('group', { name: 'Record vitals (review): BP 120' })).toBeInTheDocument();
    expect(within(dialog).queryByRole('group', { name: 'Open patient: Ben Sample' })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('group', { name: 'Draft note (review): x' })).not.toBeInTheDocument();
  });

  it('outside a chart: today\'s scope (no lock, no scope line)', async () => {
    const { dialog } = await openAssistant({ source: 'llm', reply: 'ok', actions: [mixed.actions[0]] }, '/today');
    expect(within(dialog).queryByTestId('assistant-scope')).not.toBeInTheDocument();
    await userEvent.type(within(dialog).getByLabelText('Ask the assistant'), 'open Ben Sample{Enter}');
    expect(await within(dialog).findByRole('group', { name: 'Open patient: Ben Sample' })).toBeInTheDocument();
    expect(within(dialog).queryByText(/In this chart I only work on/)).not.toBeInTheDocument();
  });

  it('an older "open another patient" card is refused while a chart is open', async () => {
    uiStore.addMessage({ role: 'assistant', text: 'Earlier.', source: 'llm', actions: [mixed.actions[0]] as unknown as AssistResponse['actions'] });
    const { dialog } = await openAssistant({ source: 'llm', reply: '', actions: [] }, `/patient/${P1}/notes`);
    const card = within(dialog).getByRole('group', { name: 'Open patient: Ben Sample' });
    await userEvent.click(within(card).getByRole('button'));
    expect(await within(dialog).findByText(/In this chart I only work on Asha Example/)).toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent(`/patient/${P1}/notes`);
  });
});
