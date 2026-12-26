/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useNavigate, useParams } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { openmrsFetch, useConfig, useSession } from '@openmrs/esm-framework';
import clerk from '../../../../../knowledgebase/ui/clerk.json';
import doctor from '../../../../../knowledgebase/ui/doctor.json';
import {
  type Credential,
  type ProviderDetail,
  MANAGE_CREDENTIALS,
  VIEW_CREDENTIALS,
  credBase,
  detailAfterWrite,
  rowsAfterAdd,
} from '../resources/credentialing.resource';
import { REFRESH_SLOW_MS } from '../resources/revalidate';
import CredentialingHomeScreen from './credentialing-home.component';
import { NEW_STAFF_REASON } from './role-ordering';
import StaffDetailScreen from './staff-detail.component';

// BUG-0462 (after "Saved." no old list without a hint), BUG-0460 (reactivate: words and refusals), BUG-0435 (the role on
// later visits). The real screens against a small in-memory server. Generated staff only.

const fetchMock = openmrsFetch as jest.Mock;
const U = 'prov-0002';
const PAGE = `${credBase}/provider/${U}`;
const NAME = 'Test ZZClerk';
const CONFIG = {
  configured: true,
  types: [{ id: 'medical_licence', label: 'State medical licence', providerSummary: 'licence', numberCheck: 'none', jurisdiction: 'required', expires: 'required' }],
  statuses: ['active'],
  verificationMethods: [],
  deaSchedules: [],
  applicationKinds: [{ id: 'recredentialing', label: 'Recredentialing' }],
  applicationStatuses: ['draft', 'submitted'],
  referenceStatuses: ['not_requested', 'requested', 'received', 'declined'],
  documents: { maxBytes: 10_485_760, mimeTypes: ['application/pdf', 'image/jpeg', 'image/png'] },
};
const LIC: Credential = { uuid: 'c-lic', type: 'medical_licence', typeLabel: 'State medical licence', number: 'TEST-MED-2', expiresOn: '2027-01-15', status: 'active', effectiveStatus: 'active', daysLeft: 21, alertLevel: '30' };
const DOC = { uuid: 'd-1', owner: { kind: 'provider' as const, uuid: U }, fileName: 'cv.pdf', mimeType: 'application/pdf', sizeBytes: 2048 };
const REF = { uuid: 'r-1', refereeName: 'Test Referee-One', refereeEmail: 'referee.one@example.org', status: 'requested' as const };
const ACTIVE = { canOrder: true, state: 'active' as const, privileges: 'credentialed' as const, reason: null, changedBy: null, changedAt: null };
const base = (over: Partial<ProviderDetail> = {}): ProviderDetail => ({
  provider: { uuid: U, display: NAME, identifier: 'TEST-CL-0002' },
  summary: { licenseNumber: 'TEST-MED-2' },
  credentials: [LIC],
  applications: [],
  references: [REF],
  documents: [DOC],
  ordering: ACTIVE,
  ...over,
});
const rowOf = (uuid: string, display: string, over = {}) => ({ provider: { uuid, display }, status: 'active' as const, nextDue: null, alertLevel: null, ordering: ACTIVE, ...over });
const never = () => new Promise<never>(() => undefined);
const refused = (status: number, error: Record<string, unknown>) => Object.assign(new Error(String(status)), { response: { status }, responseBody: { error } });

/** After the first write, reads do what `after` says. */
let after: 'answer' | 'held' | 'fail';
let wrote = 0;
let stored: ProviderDetail;
let staffRows: Array<unknown>;
let alerts: Array<unknown>;
let write: (url: string, body: Record<string, unknown>) => unknown;
beforeEach(() => {
  after = 'held';
  wrote = 0;
  stored = base();
  staffRows = [rowOf(U, NAME)];
  alerts = [{ kind: 'credential', level: '30', daysLeft: 21, dueOn: '2027-01-15', provider: { uuid: U, display: NAME }, record: { uuid: 'c-lic', label: 'State medical licence' } }];
  write = () => ({});
  (useConfig as jest.Mock).mockReturnValue({ buttons: { personas: [clerk, doctor] } });
  (useSession as jest.Mock).mockReturnValue({
    authenticated: true,
    user: { uuid: 'u-crd', display: 'credentialer', privileges: [VIEW_CREDENTIALS, MANAGE_CREDENTIALS].map((p) => ({ display: p, name: p })), roles: [] },
  });
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url: string, init?: { method?: string; body?: Record<string, unknown> }) => {
    const u = String(url);
    if (init?.method && init.method !== 'GET') {
      const data = await write(u, init.body ?? {});
      wrote += 1;
      return { data };
    }
    if (u.includes('/module/agenticmrsepisodes')) {
      return { data: { version: '1.9.8', started: true } };
    }
    if (u === `${credBase}/config`) {
      return { data: CONFIG };
    }
    if (u === `${credBase}/staff-personas`) {
      return { data: { results: [{ key: 'clerk', role: { uuid: 'r', display: 'Clerk' }, category: 'Registration Clerk' }] } };
    }
    if (wrote && u.startsWith(credBase) && after !== 'answer') {
      return after === 'held' ? never() : Promise.reject(refused(500, {}));
    }
    if (u === PAGE) {
      return { data: stored };
    }
    if (u.startsWith(`${credBase}/providers`)) {
      return { data: { results: staffRows } };
    }
    if (u.startsWith(`${credBase}/alerts`)) {
      return { data: { counts: { expired: 0, d30: alerts.length, d60: 0, d90: 0, total: alerts.length }, results: alerts } };
    }
    if (u.endsWith('/history')) {
      return { data: { results: [{ uuid: 'h1', action: 'create', field: 'number', oldValue: null, newValue: 'OLD-HISTORY', changedAt: '2026-12-20T09:00:00Z' }] } };
    }
    return { data: {} };
  });
});

function app(at = `/settings/credentialing/${U}`) {
  const Staff = () => <StaffDetailScreen providerUuid={useParams().uuid!} />;
  const Go = () => {
    const navigate = useNavigate();
    return (
      <>
        <button type="button" onClick={() => navigate('/settings/credentialing')}>
          to home
        </button>
        <button type="button" onClick={() => navigate(`/settings/credentialing/${U}`)}>
          to person
        </button>
      </>
    );
  };
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <MemoryRouter initialEntries={[at]}>
        <Routes>
          <Route path="/settings/credentialing" element={<CredentialingHomeScreen />} />
          <Route path="/settings/credentialing/:uuid" element={<Staff />} />
        </Routes>
        <Go />
      </MemoryRouter>
    </SWRConfig>,
  );
}
const tap = (name: string | RegExp) => userEvent.click(screen.getByRole('button', { name }));
const listed = (section: string) => within(screen.getByRole('list', { name: section }));
const addReference = async () => {
  await tap('Add reference');
  await userEvent.type(screen.getByLabelText('Referee name'), 'Test Referee-New');
  await tap('Save');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
};

describe('BUG-0462 the person page after "Saved."', () => {
  it('the read never answers: the new reference is on the page at once, the rest stays', async () => {
    write = (_u, b) => ({ ...b, uuid: 'r-new', status: 'not_requested' });
    app();
    await screen.findByText('Test Referee-One');
    await addReference();
    const refs = listed('References').getAllByRole('listitem');
    expect(refs).toHaveLength(2);
    expect(refs[0]).toHaveTextContent('Test Referee-New'); // newest first, as the server lists them
    expect(listed('Documents').getByText('cv.pdf')).toBeInTheDocument();
    expect(wrote).toBe(1);
  });

  it('the server then answers: its list counts', async () => {
    after = 'answer';
    write = (_u, b) => {
      const saved = { ...b, uuid: 'r-new', refereeName: 'Test Referee-New', status: 'not_requested' as const };
      stored = base({ references: [{ ...saved, refereeRole: 'From the server' }, REF] });
      return saved;
    };
    app();
    await screen.findByText('Test Referee-One');
    await addReference();
    expect(await screen.findByText('From the server')).toBeInTheDocument();
    expect(listed('References').getAllByRole('listitem')).toHaveLength(2);
  });

  it('the read fails: the page says so, with Try again; not the old list as if it were current', async () => {
    after = 'fail';
    write = (_u, b) => ({ ...b, uuid: 'r-new', status: 'not_requested' });
    app();
    await screen.findByText('Test Referee-One');
    await addReference();
    expect(await screen.findByText("This person's credentials didn't load. Try again.")).toBeInTheDocument();
  });

  it('an answer that does not hold the record: the page is loading, the old list is gone', async () => {
    app();
    await screen.findByText('Test Referee-One');
    await addReference();
    expect(screen.getByRole('status', { name: 'Loading credentials' })).toBeInTheDocument();
    expect(screen.queryByText('Test Referee-One')).toBeNull();
  });

  it('still not answered after a while: the page says that it is not up to date, for as long as that is true', async () => {
    write = (_u, b) => ({ ...b, uuid: 'r-new', status: 'not_requested' });
    app();
    await screen.findByText('Test Referee-One');
    await addReference();
    expect(await screen.findByTestId('not-up-to-date', undefined, { timeout: REFRESH_SLOW_MS + 2000 })).toBeInTheDocument();
    expect(listed('References').getByText('Test Referee-New')).toBeInTheDocument();
  });

  it('a licence: listed at once; the licence facts above say Loading, not the values from before', async () => {
    write = (u, b) => (u.endsWith('/check') ? { errors: [], warnings: [] } : { ...b, uuid: 'c-new', typeLabel: 'State medical licence', status: 'active', effectiveStatus: 'active', daysLeft: 700 });
    app();
    expect(await screen.findByText('TEST-MED-2', { selector: 'dd' })).toBeInTheDocument();
    await tap('Add to Licences');
    await userEvent.type(screen.getByLabelText('Number'), 'TEST-NEW-9');
    await tap('Save');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(listed('Licences').getAllByRole('listitem')).toHaveLength(2);
    expect(screen.queryByText('TEST-MED-2', { selector: 'dd' })).toBeNull();
    expect(screen.getAllByText('Loading…', { selector: 'dd' })).toHaveLength(5);
    expect(screen.getByText('TEST-CL-0002', { selector: 'dd' })).toBeInTheDocument();
  });

  it('a document that is uploaded, and one that is removed', async () => {
    write = (u) => (u.endsWith('/document') ? { ...DOC, uuid: 'd-2', fileName: 'id-card.pdf' } : {});
    app();
    await screen.findByText('cv.pdf');
    await userEvent.upload(screen.getByLabelText('Staff document file'), new File(['x'], 'id-card.pdf', { type: 'application/pdf' }));
    await waitFor(() => expect(listed('Documents').getAllByRole('listitem')).toHaveLength(2));
    await userEvent.click(listed('Documents').getByRole('button', { name: /cv\.pdf/ }));
    await tap('Remove document');
    await tap('Added by mistake');
    await tap('Remove');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.queryByText('cv.pdf')).toBeNull();
    expect(screen.getByText('id-card.pdf')).toBeInTheDocument();
  });

  it('the staff list, the alerts and a history seen before are loading, not the ones from before', async () => {
    (useSession as jest.Mock).mockReturnValue({
      authenticated: true,
      user: { uuid: 'u-crd', display: 'credentialer', privileges: [VIEW_CREDENTIALS, MANAGE_CREDENTIALS].map((p) => ({ display: p, name: p })), roles: [] },
    });
    write = () => ({ ...ACTIVE, canOrder: false, state: 'deactivated', reason: 'On leave' });
    app('/settings/credentialing');
    await screen.findByText(/State medical licence for/);
    await tap('to person');
    await screen.findByTestId('ordering-card');
    await tap('Ordering history');
    await screen.findByText(/OLD-HISTORY/);
    await userEvent.click(within(screen.getByRole('dialog')).getAllByRole('button', { name: 'Close' })[0]);
    await tap('Deactivate');
    await tap('On leave');
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Deactivate' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByTestId('ordering-card')).toHaveTextContent('Deactivated'); // the server's answer, at once
    await tap('Ordering history');
    expect(screen.queryByText(/OLD-HISTORY/)).toBeNull();
    await userEvent.click(within(screen.getByRole('dialog')).getAllByRole('button', { name: 'Close' })[0]);
    await tap('to home');
    expect(screen.getByRole('status', { name: 'Loading renewal alerts' })).toBeInTheDocument();
    expect(screen.getByRole('status', { name: 'Loading staff' })).toBeInTheDocument();
    expect(screen.queryByText(/State medical licence for/)).toBeNull();
  });

  it('detailAfterWrite: replaces, adds, removes; undefined when the answer is not enough', () => {
    const d = base();
    expect(detailAfterWrite(d, { reference: { ...REF, status: 'declined' } })!.references).toEqual([{ ...REF, status: 'declined' }]);
    expect(detailAfterWrite(d, { application: { uuid: 'a', kind: 'recredentialing', status: 'draft' } })!.applications).toHaveLength(1);
    expect(detailAfterWrite(d, { removed: { kind: 'credential', uuid: 'c-lic' } })).toMatchObject({ credentials: [], summaryOutdated: true });
    const letter = base({ references: [{ ...REF, documents: [DOC] }] });
    expect(detailAfterWrite(letter, { removed: { kind: 'document', uuid: 'd-1' } })).toMatchObject({ documents: [], references: [{ documents: [] }] });
    expect(d).toEqual(base()); // the cached object itself is not changed
    [undefined, {}, { credential: {} }, { application: { uuid: 'a' } }, { reference: { uuid: 'r' } }, { document: { uuid: 'd' } }, { reference: REF, document: {} }].forEach((w) => expect(detailAfterWrite(d, w)).toBeUndefined());
    expect(detailAfterWrite(undefined, { reference: REF })).toBeUndefined();
  });
});

describe('BUG-0462 the staff list after Add staff member', () => {
  const reply = { provider: { uuid: 'new', display: 'Test ZZNew' }, ordering: { ...ACTIVE, canOrder: false, state: 'not_credentialed' as const } };
  it('added after the active ones, before the deactivated; the same person again changes nothing', () => {
    const rows = [rowOf('a', 'A'), rowOf('z', 'Z', { ordering: { ...ACTIVE, state: 'deactivated' as const } })];
    const next = rowsAfterAdd(rows, reply)!;
    expect(next.map((r) => r.provider.uuid)).toEqual(['a', 'new', 'z']);
    expect(next[1].status).toBeNull();
    expect(rowsAfterAdd(next, reply)).toBe(next);
    expect(rowsAfterAdd(undefined, reply)).toBeUndefined();
  });
});

describe('BUG-0435 / BUG-0460 the role from the server, on any visit', () => {
  const fresh = { canOrder: false, state: 'not_credentialed' as const, privileges: 'not_credentialed' as const, reason: NEW_STAFF_REASON, changedBy: null, changedAt: null };
  const off = { ...fresh, state: 'deactivated' as const, reason: 'On leave' };
  const card = async () => screen.findByTestId('ordering-card');

  it('clerk: "Not in this role", no red chip, nothing to mark', async () => {
    stored = base({ persona: 'clerk', ordering: fresh });
    app();
    const c = await card();
    expect(c).toHaveTextContent('Not in this role');
    expect(c).toHaveTextContent('This role doesn’t place orders.');
    expect(c).not.toHaveTextContent('Not credentialed');
    expect(within(c).queryByRole('button', { name: /Mark/ })).toBeNull();
  });

  it.each([
    ['null (not certain)', null],
    ['missing (older server)', undefined],
    ['a doctor', 'doctor'],
    ['a role this phone does not know', 'zz_new_role'],
  ])('%s: as today', async (_n, persona) => {
    stored = base({ persona, ordering: fresh });
    app();
    const c = await card();
    expect(c).toHaveTextContent('Not credentialed');
    expect(within(c).getByRole('button', { name: 'Mark credentialed' })).toBeInTheDocument();
  });

  const reactivate = async () => {
    await userEvent.click(within(await card()).getByRole('button', { name: 'Reactivate' }));
    const d = screen.getByRole('dialog');
    await userEvent.click(within(d).getByRole('button', { name: 'Returned to work' }));
    return d;
  };

  it('clerk, deactivated and reactivated: no word about ordering again', async () => {
    stored = base({ persona: 'clerk', ordering: off });
    write = () => fresh;
    app();
    expect(await card()).toHaveTextContent(`${NAME} is marked as not working here. This role doesn’t place orders.`);
    expect(within(await card()).queryByRole('button', { name: 'Mark credentialed' })).toBeNull();
    const d = await reactivate();
    expect(d).toHaveTextContent(`${NAME} is marked as working here again.`);
    expect(document.body).not.toHaveTextContent(/can order again/);
    await userEvent.click(within(d).getByRole('button', { name: 'Reactivate' }));
    expect(await screen.findByText(`${NAME} is active again.`)).toBeInTheDocument();
    expect(await card()).toHaveTextContent('Not in this role');
    expect(document.body).not.toHaveTextContent(/can order again/);
  });

  it('doctor: the words of before', async () => {
    stored = base({ persona: 'doctor', ordering: { ...off, privileges: 'credentialed' } });
    write = () => ACTIVE;
    app();
    const d = await reactivate();
    expect(d).toHaveTextContent(`${NAME} can order again, unless they are marked not credentialed.`);
    await userEvent.click(within(d).getByRole('button', { name: 'Reactivate' }));
    expect(await screen.findByText(`${NAME} can order again.`)).toBeInTheDocument();
  });

  const field = (...m: Array<string>) => refused(400, { code: 'webservices.rest.error.invalid.submission', message: 'Invalid Submission', globalErrors: [], fieldErrors: { activeAttributes: m.map((x) => ({ code: 'error.required', message: x })) } });
  const THREE = ['Licence Expiry Date is required', 'Registration Authority is required', 'Registration/Licence No. is required'];
  it.each([
    ['older server, doctor', 'doctor', field(...THREE), 'Not saved. The server needs these on file first: licence expiry date, who issued the licence, licence number. Add the licence on this page, then try again.'],
    ['older server, clerk (no licence to add)', 'clerk', field(...THREE), 'Not saved. The server needs these on file first: licence expiry date, who issued the licence, licence number. Ask your system administrator.'],
    ['something else is missing', 'doctor', field('Staff Category is required'), 'Not saved. The server needs these on file first: Staff Category. Ask your system administrator.'],
    ['a reason the phone does not know', 'doctor', refused(400, { code: 'zz', message: 'org.openmrs.X: boom' }), "Not saved. The server refused it, and trying again won't help. Ask your system administrator."],
    ['own record', 'doctor', refused(400, { globalErrors: [{ code: 'agenticmrs.credentialing.selfChange', message: 'x' }] }), "You can't change your own provider record. Ask another clinic admin."],
    ['no answer', 'doctor', new TypeError('Failed to fetch'), "Didn't save. Check the connection and try again."],
  ])('refused, %s: the reason and what helps, never "Reload"', async (_n, persona, error, words) => {
    stored = base({ persona, ordering: off });
    write = () => Promise.reject(error);
    app();
    const d = await reactivate();
    await userEvent.click(within(d).getByRole('button', { name: 'Reactivate' }));
    expect((await within(d).findByRole('alert')).textContent).toContain(words);
    expect(d).not.toHaveTextContent(/Reload|org\.openmrs|Invalid Submission/);
    await act(async () => undefined);
    expect(screen.getByTestId('ordering-card')).toHaveTextContent('Deactivated');
  });
});
