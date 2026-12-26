/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * BUG-0103 (sign-in ended mid-save: the sheet over the screen, the login page's stale-session bounce) and BUG-0104 (care
 * plan / start episode sheets read their own lost-reply save as another record). The framework-level redirect itself
 * is tested in utils/auth-guard.test.ts. Synthetic data only.
 */
import React, { useState } from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import useSWR, { SWRConfig } from 'swr';
import { openmrsFetch, refetchCurrentUser, useSession } from '@openmrs/esm-framework';
import { renderInApp } from './test-utils/render';
import { showToast } from './kit/overlays.component';
import ReauthSheet from './components/reauth-sheet.component';
import { requestSignIn } from './utils/reauth';
import LoginScreen from './screens/login.component';
import { AddCarePlanSheet, todayIso } from './patient-summary/care-plan-section.component';
import { EpisodeSheet } from './patient-summary/episode-sheet.component';
import { type CarePlan, type Episode, addCarePlanChecked, mapCarePlans } from './resources/episodes.resource';
import { useKeyedClientUuids } from './hooks/useClientUuid';
import { renewAfter } from './utils/client-uuid';
import { ok } from './design-gallery/fixtures';

jest.mock('./kit/overlays.component', () => ({ ...jest.requireActual('./kit/overlays.component'), showToast: jest.fn() }));

const P = '00000000-0000-4000-8000-0000000000e1';
const fetchMock = openmrsFetch as jest.Mock;
const toast = showToast as jest.Mock;
const settle = () => act(() => new Promise((r) => setTimeout(r, 30)));

beforeEach(() => {
  toast.mockReset();
  fetchMock.mockReset();
  (refetchCurrentUser as jest.Mock).mockReset();
  window.history.pushState({}, '', '/openmrs/spa/agenticmrs/patient/p1/notes/new');
});
afterEach(() => {
  window.history.pushState({}, '', '/');
});

// ------------------------------------------------------------------------------------------------- BUG-0103
describe('BUG-0103: "Sign in again" over the screen', () => {
  it('a read that got 401 opens "Sign in again" with plain copy; the screen under it stays', async () => {
    render(<ReauthSheet />);
    act(() => requestSignIn('session'));
    expect(await screen.findByRole('dialog', { name: 'Sign in again' })).toBeInTheDocument();
    expect(screen.getByText('Your sign-in ended. Sign in to carry on. What you entered is kept.')).toBeInTheDocument();
  });

  it('more failed reads while the user types do not clear the password; a save that needs it switches to the save copy', async () => {
    render(<ReauthSheet />);
    act(() => requestSignIn('session'));
    await userEvent.type(await screen.findByLabelText('Password'), 'secret-test');
    act(() => {
      requestSignIn('session');
      requestSignIn('session');
    });
    expect(screen.getByLabelText('Password')).toHaveValue('secret-test');
    act(() => requestSignIn('save'));
    expect(await screen.findByRole('dialog', { name: 'Sign in again to save' })).toBeInTheDocument();
    expect(screen.getByLabelText('Password')).toHaveValue('secret-test');
  });

  it('"Not now": reads failing again do not reopen it at once; a save that needs it does', async () => {
    render(<ReauthSheet />);
    act(() => requestSignIn('session'));
    await userEvent.click(await screen.findByRole('button', { name: 'Not now' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    act(() => requestSignIn('session'));
    await settle();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    act(() => requestSignIn('save'));
    expect(await screen.findByRole('dialog', { name: 'Sign in again to save' })).toBeInTheDocument();
  });

  it('not over the app\'s own sign-in page', async () => {
    window.history.pushState({}, '', '/openmrs/spa/agenticmrs/login');
    render(<ReauthSheet />);
    act(() => requestSignIn('session'));
    await settle();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('signed in again: the sheet closes, the reads that failed load again, the toast says carry on', async () => {
    (refetchCurrentUser as jest.Mock).mockResolvedValue({ session: { authenticated: true } });
    const reads = jest.fn(async () => 'visit list');
    function Reader() {
      useSWR('/ws/rest/v1/visit?patient=test', reads);
      return null;
    }
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, revalidateOnFocus: false }}>
        <Reader />
        <ReauthSheet />
      </SWRConfig>,
    );
    await waitFor(() => expect(reads).toHaveBeenCalledTimes(1));
    act(() => requestSignIn('session'));
    await userEvent.type(await screen.findByLabelText('Username'), 'clerk-test');
    await userEvent.type(screen.getByLabelText('Password'), 'secret-test');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(refetchCurrentUser).toHaveBeenCalledWith('clerk-test', 'secret-test');
    expect(toast).toHaveBeenCalledWith('Signed in. You can carry on.', 'success', 6000);
    await waitFor(() => expect(reads).toHaveBeenCalledTimes(2)); // read again (reads only; nothing is resent)
  });
});

describe('BUG-0103: the login page does not bounce to Today on a stale "signed in"', () => {
  const location = { uuid: 'loc-1', display: 'Test OPD' };

  it('the server says the session is gone: the sign-in form stays (no jump to Today)', async () => {
    (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { uuid: 'u1' }, sessionLocation: location });
    (refetchCurrentUser as jest.Mock).mockImplementation(async () => {
      (useSession as jest.Mock).mockReturnValue({ authenticated: false });
      return { session: { authenticated: false } };
    });
    renderInApp(<LoginScreen />, '/login');
    await settle();
    expect(refetchCurrentUser).toHaveBeenCalledWith();
    expect(screen.getByTestId('location')).toHaveTextContent('/login');
    expect(screen.getByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
  });

  it('the server confirms the session: on to Today, as before', async () => {
    (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { uuid: 'u1' }, sessionLocation: location });
    (refetchCurrentUser as jest.Mock).mockResolvedValue({ session: { authenticated: true } });
    renderInApp(<LoginScreen />, '/login');
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/today'));
  });

  it('no answer from the server: on to Today (the next read asks again)', async () => {
    (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { uuid: 'u1' }, sessionLocation: location });
    (refetchCurrentUser as jest.Mock).mockRejectedValue(new TypeError('Failed to fetch'));
    renderInApp(<LoginScreen />, '/login');
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/today'));
  });
});

// ------------------------------------------------------------------------------------------------- BUG-0104
const GEN = 'prog-gen';
const cfg = { carePlanProgramUuids: [GEN] };
const types = ok([{ uuid: GEN, name: 'General care plan' }]);

/**
 * Fake server for program enrolments: the first POST is committed but its reply is lost, and the read-back by uuid is
 * dropped too (VERIFY14 "B"). The list read works, so the sheet re-reads and sees the plan its own Save made.
 */
function enrolmentServer() {
  const rows: Array<Record<string, unknown>> = [];
  const posts: Array<Record<string, unknown>> = [];
  let lose = 1;
  fetchMock.mockImplementation(async (url: string, init?: { method?: string; body?: Record<string, unknown> }) => {
    if (init?.method === 'POST' && /\/programenrollment$/.test(url.split('?')[0])) {
      posts.push(init.body!);
      if (rows.some((r) => r.uuid === init.body!.uuid)) {
        return Promise.reject({ response: { status: 500 }, responseBody: { error: { message: `Duplicate entry '${init.body!.uuid}' for key 'uuid'` } } });
      }
      rows.push({ uuid: init.body!.uuid, voided: false, dateEnrolled: init.body!.dateEnrolled, program: { uuid: init.body!.program, name: 'General care plan' }, patient: { uuid: P } });
      if (lose-- > 0) {
        return Promise.reject(new TypeError('Failed to fetch'));
      }
      return { data: { uuid: init.body!.uuid } };
    }
    if (/\/programenrollment\/[^/?]+/.test(url)) {
      return Promise.reject(new TypeError('Failed to fetch')); // the read-back is dropped too
    }
    if (url.includes('/programenrollment?patient=')) {
      return { data: { results: rows } };
    }
    return { data: {} };
  });
  return { rows, posts };
}

/** The care plan card's wiring (care-plan-card.component.tsx), with the list re-read after each try. */
function CarePlanHarness({ onClosed }: { onClosed: () => void }) {
  const planIds = useKeyedClientUuids(P);
  const [plans, setPlans] = useState<Array<CarePlan>>([]);
  const reread = async () => setPlans(mapCarePlans((await openmrsFetch(`/ws/rest/v1/programenrollment?patient=${P}`)).data, cfg));
  return (
    <AddCarePlanSheet
      open
      onClose={onClosed}
      types={types}
      activePlans={plans.filter((x) => x.active)}
      pendingUuid={(programUuid) => planIds.peek(programUuid)}
      online
      onSave={async (d) => {
        let res: { outcome: 'saved' | 'already-saved' };
        try {
          res = await renewAfter(() => planIds.renew(d.programUuid), addCarePlanChecked({ patientUuid: P, cfg, programUuid: d.programUuid, date: d.date, goals: d.goals, uuid: planIds.get(d.programUuid) }));
        } catch (e) {
          await reread();
          throw e;
        }
        await reread();
        showToast(res.outcome === 'already-saved' ? 'Saved. It reached the server the first time.' : 'Care plan saved.');
      }}
    />
  );
}

describe('BUG-0104: care plan sheet after its own lost-reply save', () => {
  it('"not saved, try again" only (no "already has an active plan"); Save stays enabled; the next tap finds it: one plan', async () => {
    const s = enrolmentServer();
    const closed = jest.fn();
    render(<CarePlanHarness onClosed={closed} />);
    await userEvent.click(await screen.findByRole('radio', { name: 'General care plan' }));
    await userEvent.type(screen.getByLabelText('Goal 1'), 'Test goal');
    await userEvent.click(screen.getByRole('button', { name: 'Save care plan' }));
    expect(await screen.findByText('The server did not answer, so this may already be saved. Your entries are kept. Tap the button again: it checks first and never saves twice.')).toBeInTheDocument();
    // the re-read list now holds the plan this sheet made: it is not "another active plan"
    expect(screen.queryByText(/already has an active plan of this type/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Already active since/)).not.toBeInTheDocument();
    const save = screen.getByRole('button', { name: 'Save care plan' });
    expect(save).toBeEnabled();
    await userEvent.click(save);
    await waitFor(() => expect(closed).toHaveBeenCalled());
    expect(toast).toHaveBeenCalledWith('Saved. It reached the server the first time.');
    expect(s.posts).toHaveLength(1); // found by the list re-check: nothing sent again
    expect(s.rows).toHaveLength(1);
  });

  it('another active plan of the type (not this sheet\'s uuid) still blocks Save, as before (BUG-0018)', async () => {
    const other: CarePlan = { uuid: 'someone-elses-plan', programUuid: GEN, type: 'General care plan', goals: [], start: '2026-12-01', active: true };
    render(<AddCarePlanSheet open onClose={jest.fn()} online types={types} activePlans={[other]} pendingUuid={() => 'this-sheets-uuid'} onSave={jest.fn()} />);
    await userEvent.click(await screen.findByRole('radio', { name: /General care plan/ }));
    expect(screen.getByText(/already has an active plan of this type/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save care plan' })).toBeDisabled();
  });
});

describe('BUG-0104: Start episode after its own lost-reply start', () => {
  const MINE = '66666666-6666-4666-8666-666666666666';
  const mine: Episode = { uuid: MINE, title: 'Zzvc episode 1', start: todayIso(), open: true };
  const base = { open: true, onClose: jest.fn(), online: true, canStart: true, canEnd: true, onChangeStart: jest.fn(), onEnd: jest.fn() };

  it('the Start form does not call its own episode "still open"; the button stays "Start episode"; nothing is "replaced"', async () => {
    const onStart = jest.fn((): Promise<void> => Promise.reject(new TypeError('Failed to fetch')));
    const { rerender } = render(<EpisodeSheet {...base} episodes={ok([])} onStart={onStart} pendingUuid={MINE} />);
    await userEvent.type(await screen.findByLabelText('Name (optional)'), 'Zzvc episode 1');
    await userEvent.click(screen.getByRole('button', { name: 'Start episode' }));
    expect(await screen.findByText('The server did not answer, so this may already be saved. Your entries are kept. Tap the button again: it checks first and never saves twice.')).toBeInTheDocument();
    // the summary re-reads: the episode this form started is now open on the server
    rerender(<EpisodeSheet {...base} episodes={ok([mine])} onStart={onStart} pendingUuid={MINE} />);
    await settle();
    expect(screen.queryByText(/is still open\. It ends on the start date of the new one/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'End current and start' })).not.toBeInTheDocument();
    onStart.mockImplementation(() => Promise.resolve());
    await userEvent.click(screen.getByRole('button', { name: 'Start episode' }));
    expect(onStart).toHaveBeenLastCalledWith({ date: todayIso(), title: 'Zzvc episode 1', replacing: undefined });
  });

  it('another open episode (not this form\'s uuid) is still "still open ... End current and start", as before', async () => {
    const other: Episode = { uuid: 'someone-elses-episode', title: 'Test pregnancy', start: '2026-11-01', open: true };
    render(<EpisodeSheet {...base} episodes={ok([other])} onStart={jest.fn()} pendingUuid={MINE} preset={{ action: 'start' }} />);
    expect(await screen.findByText('"Test pregnancy" is still open. It ends on the start date of the new one.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'End current and start' })).toBeInTheDocument();
  });
});

describe('BUG-0104: useKeyedClientUuids.peek never mints', () => {
  it('undefined before a try, the same uuid after get, undefined after renew', () => {
    let tools: ReturnType<typeof useKeyedClientUuids> | undefined;
    function Probe() {
      tools = useKeyedClientUuids(P);
      return null;
    }
    render(<Probe />);
    expect(tools!.peek(GEN)).toBeUndefined();
    const u = tools!.get(GEN);
    expect(tools!.peek(GEN)).toBe(u);
    tools!.renew(GEN);
    expect(tools!.peek(GEN)).toBeUndefined();
  });
});
