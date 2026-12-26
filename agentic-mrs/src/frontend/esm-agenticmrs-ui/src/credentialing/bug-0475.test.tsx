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
import LeftSaves from '../components/left-saves.component';
import { leftSaves } from '../hooks/useSaveSpot';
import { ToastHost, dismissToast, showToast } from '../kit/overlays.component';
import { type ProviderDetail, MANAGE_CREDENTIALS, VIEW_CREDENTIALS, credBase, resetCredentialSettleForTests } from '../resources/credentialing.resource';
import { resetSettleForTests } from '../utils/settle';
import CredentialingHomeScreen from './credentialing-home.component';
import StaffDetailScreen from './staff-detail.component';

// BUG-0475 in Credentialing: every sheet can be closed while its save is unanswered (item 1), the result then names the
// staff member (2), a lost reply is read back and never called "not saved" (3), the letter that is uploaded but not marked
// (4), "none" only about a current list (6). The real screens and resource against a small server. Generated staff only.

const fetchMock = openmrsFetch as jest.Mock;
const U = 'prov-0002';
const NAME = 'Test ZZClerk';
const PAGE = `${credBase}/provider/${U}`;
const CONFIG = {
  configured: true,
  types: [{ id: 'medical_licence', label: 'State medical licence', providerSummary: 'licence', numberCheck: 'none', jurisdiction: 'optional', expires: 'optional' }],
  statuses: ['active'],
  verificationMethods: [],
  deaSchedules: [],
  applicationKinds: [{ id: 'recredentialing', label: 'Recredentialing' }],
  applicationStatuses: ['draft', 'submitted'],
  referenceStatuses: ['not_requested', 'requested', 'received', 'declined'],
  documents: { maxBytes: 10_485_760, mimeTypes: ['application/pdf'] },
};
const TEMP = 'Made-Up-Test-Pw-1';
const BLOCK = { canOrder: true, state: 'active', privileges: 'credentialed', reason: null, changedBy: null, changedAt: null };
type Rec = Record<string, unknown>;
type Reply = 'answer' | 'lost' | 'cut' | 'held' | 'refused';
const lost = () => new TypeError('Failed to fetch');
const http = (status: number, error: Rec = {}) => Object.assign(new Error(String(status)), { response: { status }, responseBody: { error } });

/** `lost`: stored, no reply. `cut`: never arrived. `held`: stored when `release()` is called. */
let mode: Array<Reply>;
let reads: 'answer' | 'fail';
let letterMarks = false; // the live server marks the reference in the same step as its letter
let release: () => void;
let db: { person: ProviderDetail; kind: Record<string, Record<string, Rec>>; staff: Record<string, Rec> };
let sent: Array<{ method: string; url: string; body: Rec }>;
let pageHeld: boolean;

function store(method: string, url: string, body: Rec): unknown {
  const p = url.replace(credBase, '').split('?')[0].split('/').filter(Boolean);
  if (p[0] === 'provider' && p.length === 1) {
    const had = db.staff[String(body.uuid)];
    if (had) {
      if (had.identifier !== body.identifier) {
        throw http(400, { globalErrors: [{ code: 'uuidUsed', message: 'uuidUsed' }] });
      }
      return { provider: { uuid: body.uuid, display: `${had.givenName} ${had.familyName}` }, account: { uuid: 'a', username: had.username, persona: 'clerk', temporaryPassword: null }, ordering: { ...BLOCK }, created: false, warnings: [] };
    }
    db.staff[String(body.uuid)] = { ...body, username: body.username ?? 'tzznew' };
    return { provider: { uuid: body.uuid, display: `${body.givenName} ${body.familyName}`, identifier: body.identifier }, account: { uuid: 'a', username: body.username ?? 'tzznew', persona: 'clerk', temporaryPassword: TEMP }, ordering: { ...BLOCK }, created: true, warnings: [] };
  }
  if (p[0] === 'provider') {
    db.person = { ...db.person, ordering: { ...BLOCK, ...(p[2] === 'deactivate' ? { canOrder: false, state: 'deactivated' } : p[2] === 'ordering' ? { canOrder: body.privileges === 'credentialed', state: body.privileges === 'credentialed' ? 'active' : 'not_credentialed', privileges: body.privileges } : {}) } as never };
    return { ordering: db.person.ordering };
  }
  const all = (db.kind[p[0]] ??= {});
  if (method === 'DELETE') {
    delete all[p[1]];
    return {};
  }
  if (p[2] === 'requested') {
    all[p[1]] = { ...all[p[1]], status: 'requested', requestedOn: body.sentOn };
    return all[p[1]];
  }
  if (p[0] === 'document') {
    const uuid = `doc-${Object.keys(all).length + 1}`;
    all[uuid] = { uuid, ...body, dateCreated: new Date().toISOString() };
    const owner = body.owner as { kind: string; uuid: string };
    if (letterMarks && owner.kind === 'reference') {
      db.kind.reference[owner.uuid] = { ...db.kind.reference[owner.uuid], status: 'received' };
    }
    return all[uuid];
  }
  const uuid = p[1] ?? String(body.uuid);
  if (!p[1] && all[uuid]) {
    return all[uuid]; // the first version, as the real server
  }
  all[uuid] = { ...all[uuid], ...body, uuid };
  return all[uuid];
}
/** A document upload is a FormData: what the server would keep of it. */
function bodyOf(body: unknown): Rec {
  if (!(body instanceof FormData)) {
    return typeof body === 'string' ? JSON.parse(body) : ((body as Rec) ?? {});
  }
  const file = body.get('file') as File;
  const kind = ['credential', 'application', 'reference'].find((k) => body.get(k));
  return { owner: kind ? { kind, uuid: String(body.get(kind)) } : { kind: 'provider', uuid: U }, fileName: file.name, mimeType: file.type, sizeBytes: file.size };
}

beforeEach(() => {
  localStorage.clear();
  for (let id = showToast('reset'); id > 0; id--) {
    dismissToast(id); // toasts outlive a test
  }
  leftSaves.resetForTests();
  resetSettleForTests();
  resetCredentialSettleForTests();
  mode = [];
  reads = 'answer';
  letterMarks = false;
  pageHeld = false;
  sent = [];
  db = {
    person: { provider: { uuid: U, display: NAME, identifier: 'TEST-CL-0002' }, summary: {}, credentials: [], applications: [], references: [], documents: [], ordering: BLOCK as never },
    kind: { credential: {}, application: {}, reference: { 'r-1': { uuid: 'r-1', refereeName: 'Test Referee-One', status: 'requested', requestedOn: '2026-12-01' } }, document: {} },
    staff: {},
  };
  (useConfig as jest.Mock).mockReturnValue({ buttons: { personas: [clerk] } });
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { uuid: 'u-crd', display: 'credentialer', privileges: [VIEW_CREDENTIALS, MANAGE_CREDENTIALS].map((p) => ({ display: p, name: p })), roles: [] } });
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (raw: string, init?: { method?: string; body?: unknown }) => {
    const url = String(raw);
    const method = init?.method ?? 'GET';
    if (method !== 'GET') {
      const body = bodyOf(init?.body);
      if (url.endsWith('/check')) {
        return { data: { errors: [], warnings: [] } };
      }
      sent.push({ method, url: url.replace(credBase, ''), body });
      const how = mode.shift() ?? 'answer';
      if (how === 'refused') {
        throw http(403);
      }
      if (how === 'cut') {
        throw lost();
      }
      if (how === 'held') {
        await new Promise<void>((r) => (release = r));
        const late = mode.shift() ?? 'answer';
        if (late === 'refused') {
          throw http(403);
        }
        if (late === 'cut') {
          throw lost();
        }
      }
      const data = store(method, url, body);
      if (how === 'lost') {
        throw lost();
      }
      return { data };
    }
    if (url.includes('/module/agenticmrsepisodes')) {
      return { data: { version: '1.9.8', started: true } };
    }
    if (url === `${credBase}/config`) {
      return { data: CONFIG };
    }
    if (url === `${credBase}/staff-personas`) {
      return { data: { results: [{ key: 'clerk', role: { uuid: 'r', display: 'Clerk' }, category: 'Registration Clerk' }] } };
    }
    if (url.includes('suggest') || url.includes('username')) {
      return { data: {} };
    }
    if (reads === 'fail') {
      throw lost();
    }
    if (url === PAGE) {
      if (pageHeld) {
        await new Promise(() => undefined);
      }
      return { data: { ...db.person, credentials: Object.values(db.kind.credential), applications: Object.values(db.kind.application), references: Object.values(db.kind.reference), documents: Object.values(db.kind.document)  } };
    }
    const one = new RegExp(`^${credBase}/(credential|application|reference|document|provider)/([^/?]+)$`).exec(url);
    if (one) {
      const r = one[1] === 'provider' ? (db.staff[one[2]] ? { provider: { uuid: one[2], display: `${db.staff[one[2]].givenName} ${db.staff[one[2]].familyName}` }, ordering: BLOCK } : undefined) : db.kind[one[1]][one[2]];
      if (!r) {
        throw http(404);
      }
      return { data: r };
    }
    if (url.startsWith(`${credBase}/document?`)) {
      return { data: { results: Object.values(db.kind.document) } };
    }
    if (url.startsWith(`${credBase}/providers`)) {
      return { data: { results: [{ provider: db.person.provider, status: 'active', nextDue: null, alertLevel: null, ordering: BLOCK }] } };
    }
    if (url.startsWith(`${credBase}/alerts`)) {
      return { data: { counts: { expired: 0, d30: 0, d60: 0, d90: 0, total: 0 }, results: [] } };
    }
    return { data: { results: [] } };
  });
});

function app(at = `/settings/credentialing/${U}`) {
  const Staff = () => <StaffDetailScreen providerUuid={useParams().uuid!} />;
  const Go = () => {
    const navigate = useNavigate();
    return (
      <button type="button" onClick={() => navigate('/elsewhere')}>
        go away
      </button>
    );
  };
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <MemoryRouter initialEntries={[at]}>
        <LeftSaves />
        <ToastHost />
        <Routes>
          <Route path="/settings/credentialing" element={<CredentialingHomeScreen />} />
          <Route path="/settings/credentialing/:uuid" element={<Staff />} />
          <Route path="/elsewhere" element={<h1>Elsewhere</h1>} />
        </Routes>
        <Go />
      </MemoryRouter>
    </SWRConfig>,
  );
}
const button = (name: string | RegExp) => screen.findByRole('button', { name });
const tap = async (name: string | RegExp) => userEvent.click(await button(name));
const inSheet = async (name: string | RegExp) => {
  const d = (await screen.findAllByRole('dialog')).pop()!;
  await userEvent.click(within(d).getAllByRole('button', { name }).pop()!);
};
const noSheet = () => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
const text = () => document.body.textContent ?? '';
const finish = () => act(async () => release());
const writes = () => sent.map((s) => `${s.method} ${s.url.split('?')[0]}`);
const pdf = () => new File(['%PDF-1.4 made up'], 'letter.pdf', { type: 'application/pdf' });
const pickFile = (n: number, f = pdf()) => userEvent.upload(document.querySelectorAll<HTMLInputElement>('input[type=file]')[n], f);
/** The page's hidden file inputs: the letter's and the staff document's, by what happens next. */
const otherReason = async () => {
  const d = (await screen.findAllByRole('dialog')).pop()!;
  await userEvent.click(within(d).getByText('Other'));
  await userEvent.type(within(d).getByRole('textbox'), 'Test reason');
};
const letter = async () => {
  await tap('Upload letter from Test Referee-One');
  await pickFile(Array.from(document.querySelectorAll('input[type=file]')).findIndex((x) => /letter/i.test(x.getAttribute('aria-label') ?? x.getAttribute('data-testid') ?? '')));
};

const newReference = async (name = 'Test Referee-New') => {
  await tap('Add reference');
  await userEvent.type(await screen.findByLabelText('Referee name'), name);
  await inSheet('Save');
};
const referees = () => Object.values(db.kind.reference).map((r) => r.refereeName);

describe('items 1 and 2: a sheet closes at any time, and the result names the staff member', () => {
  const cases: Array<[string, () => Promise<unknown>, RegExp]> = [
    ['reference', () => newReference(), /Test ZZClerk: Reference from Test Referee-New saved\./],
    ['application', async () => { await tap('Add application'); await userEvent.selectOptions(await screen.findByLabelText('For'), 'recredentialing'); await inSheet('Save'); }, /Test ZZClerk: Recredentialing saved\./],
    ['declined', async () => { await tap('They declined: Test Referee-One'); await inSheet('They declined'); }, /Test ZZClerk: Test Referee-One is marked as declined\./],
  ];
  it.each(cases)('%s: Close works while saving; same page; one save only', async (_n, start, words) => {
    mode = ['held'];
    app();
    await start();
    await inSheet('Close');
    await noSheet();
    expect(text()).not.toContain('Discard what you entered?');
    await finish();
    await waitFor(() => expect(text()).toMatch(words));
    expect(sent).toHaveLength(1);
  });

  it('a refused save after leaving the page: a card with the name and what was entered; the user is not moved', async () => {
    mode = ['held', 'refused'];
    app();
    await newReference();
    await userEvent.click(screen.getByText('go away'));
    await screen.findByRole('heading', { name: 'Elsewhere' });
    await finish();
    await waitFor(() => expect(leftSaves.get()).toHaveLength(1));
    expect(leftSaves.get()[0]).toMatchObject({ state: 'not-saved', patientName: NAME, typed: expect.stringContaining('Test Referee-New') });
    expect(screen.getByRole('heading', { name: 'Elsewhere' })).toBeInTheDocument();
  });

  it('a lost reply after leaving is "not confirmed", never "not saved"', async () => {
    mode = ['held', 'cut'];
    app();
    await newReference('Test Referee-Cut');
    await userEvent.click(screen.getByText('go away'));
    reads = 'fail';
    await finish();
    await waitFor(() => expect(leftSaves.get()[0]).toMatchObject({ state: 'not-confirmed', patientName: NAME }));
    expect(text()).not.toMatch(/Referee-Cut was not saved/);
    expect(text()).toContain('Reference from Test Referee-Cut is not confirmed.');
  });

  it('ordering: closes while unanswered; its button waits, so it is not sent twice; then the result', async () => {
    mode = ['held'];
    app();
    await tap(/Mark not credentialed/);
    await otherReason();
    await inSheet(/Mark not credentialed/);
    await inSheet('Close');
    await noSheet();
    screen.getAllByRole('button', { name: 'Saving…' }).forEach((b) => expect(b).toBeDisabled());
    await finish();
    await waitFor(() => expect(text()).toContain(`${NAME}`));
    expect(await button(/Mark credentialed/)).toBeEnabled();
    expect(sent).toHaveLength(1);
  });

  it('remove: the confirm sheet closes while unanswered; the record goes when the server says so', async () => {
    mode = ['held'];
    app();
    await userEvent.click(await screen.findByText('Test Referee-One'));
    await inSheet(/Remove/);
    await otherReason();
    await inSheet(/Remove/);
    expect(sent).toHaveLength(1);
    await inSheet('Close');
    await finish();
    await waitFor(() => expect(text()).toMatch(/Test ZZClerk: .*removed/i));
    await noSheet();
    expect(referees()).toEqual([]);
  });
});

describe('item 3: lost replies', () => {
  it('stored, reply lost: read back, "Saved.", one record', async () => {
    mode = ['lost'];
    app();
    await newReference();
    await noSheet();
    expect(text()).toContain('Saved.');
    expect(sent).toHaveLength(1);
  });

  it('never arrived: "Not saved" after the check; a second tap sends it', async () => {
    mode = ['cut'];
    app();
    await newReference();
    expect(await screen.findByTestId('save-refused')).toHaveTextContent('Not saved.');
    await inSheet('Save');
    await noSheet();
    expect(referees()).toEqual(['Test Referee-One', 'Test Referee-New']);
  });

  it('no check possible: "Not confirmed"; the second tap looks first and sends nothing when it is there', async () => {
    mode = ['lost'];
    app();
    await newReference();
    // the sheet is open: now the line is gone for the read too
    await noSheet();
    mode = ['lost'];
    await tap('Add reference');
    await userEvent.type(await screen.findByLabelText('Referee name'), 'Test Referee-Two');
    reads = 'fail';
    await inSheet('Save');
    expect(await screen.findByTestId('save-refused')).toHaveTextContent('Not confirmed.');
    expect(text()).not.toMatch(/Not saved/);
    const before = sent.length;
    reads = 'answer';
    await inSheet('Save');
    await noSheet();
    expect(sent).toHaveLength(before);
    expect(referees().filter((x) => x === 'Test Referee-Two')).toHaveLength(1);
  });

  it('changed after the lost reply: the first record gets the change, no second record', async () => {
    mode = ['lost'];
    app();
    await tap('Add reference');
    await userEvent.type(await screen.findByLabelText('Referee name'), 'Test Referee-Two');
    reads = 'fail';
    await inSheet('Save');
    await screen.findByTestId('save-refused');
    reads = 'answer';
    await userEvent.type(screen.getByLabelText('Referee name'), 'b');
    await inSheet('Save');
    await noSheet();
    expect(referees()).toEqual(['Test Referee-One', 'Test Referee-Twob']);
    expect(writes()[1]).toMatch(/^POST \/reference\/.+/);
  });

  it('closing after "Not confirmed" does not claim it is not saved', async () => {
    mode = ['lost'];
    app();
    await tap('Add reference');
    await userEvent.type(await screen.findByLabelText('Referee name'), 'Test Referee-Two');
    reads = 'fail';
    await inSheet('Save');
    await screen.findByTestId('save-refused');
    await inSheet('Cancel');
    expect(await screen.findByRole('dialog', { name: 'Close without checking?' })).toHaveTextContent('may already be saved');
  });

  it('ordering: a lost reply is settled by the ordering block', async () => {
    mode = ['lost'];
    app();
    await tap(/Mark not credentialed/);
    await otherReason();
    await inSheet(/Mark not credentialed/);
    await noSheet();
    expect(sent).toHaveLength(1);
    expect(await button(/Mark credentialed/)).toBeInTheDocument();
  });

  it('a document: found again by owner, size and time; the second tap does not store it twice', async () => {
    mode = ['lost'];
    app();
    await button('Upload letter from Test Referee-One');
    reads = 'fail';
    await letter();
    await waitFor(() => expect(text()).toContain('the letter may already be uploaded'));
    expect(Object.keys(db.kind.document)).toHaveLength(1);
    reads = 'answer';
    await letter();
    await waitFor(() => expect(text()).toContain('Letter saved. Marked as received.'));
    expect(Object.keys(db.kind.document)).toHaveLength(1);
    expect(writes().filter((w) => w === 'POST /document')).toHaveLength(1);
  });
});

describe('item 4: the letter is uploaded, "received" failed', () => {
  it('says exactly that; the button sends only the missing step', async () => {
    mode = ['answer', 'refused', 'answer'];
    app();
    await letter();
    expect(await screen.findByText('The letter from Test Referee-One is uploaded, but not marked as received.')).toBeInTheDocument();
    expect(text()).not.toContain("letter didn't upload");
    await tap('Mark as received');
    await waitFor(() => expect(screen.queryByText(/but not marked as received/)).toBeNull());
    expect(writes()).toEqual(['POST /document', 'POST /reference/r-1', 'POST /reference/r-1']);
    expect(db.kind.reference['r-1'].status).toBe('received');
  });

  it.each([['refused' as const], ['cut' as const]])('BUG-0530: the letter marked it already and "received" is %s: saved, nothing left to do', async (how) => {
    letterMarks = true;
    mode = ['answer', how];
    app();
    await letter();
    await waitFor(() => expect(text()).toContain('Letter saved. Marked as received.'));
    expect(text()).not.toMatch(/not marked as received|not confirmed that/);
    expect(leftSaves.get()).toEqual([]);
  });

  it('BUG-0530: refused and the read fails too: never said as done; the next read tells the truth', async () => {
    letterMarks = true;
    mode = ['answer', 'refused'];
    app();
    await button('Upload letter from Test Referee-One');
    reads = 'fail';
    await letter();
    await waitFor(() => expect(writes()).toEqual(['POST /document', 'POST /reference/r-1']));
    await waitFor(() => expect(text()).toMatch(/didn't load/));
    expect(text()).not.toContain('Marked as received.');
    reads = 'answer';
    await tap('Try again');
    await waitFor(() => expect(text()).toContain('Test Referee-One'));
    expect(text()).not.toContain('but not marked as received');
  });

  it('left before it failed: the card says what is missing, and the page still offers the step later', async () => {
    mode = ['held', 'answer', 'refused'];
    app();
    await letter();
    await userEvent.click(screen.getByText('go away'));
    await finish();
    await waitFor(() => expect(leftSaves.get()[0]).toMatchObject({ state: 'partly', patientName: NAME, detail: 'The letter is uploaded, but the reference is not marked as received.' }));
  });

  it('after a reload the step is still offered', async () => {
    db.kind.document['doc-1'] = { uuid: 'doc-1', owner: { kind: 'reference', uuid: 'r-1' }, fileName: 'letter.pdf', sizeBytes: 9 };
    app();
    expect(await button('Mark as received')).toBeEnabled();
  });
});

describe('item 6: "none" only about a list that is newer than the last change', () => {
  it('after a removal, while the list has not come back, the empty section does not say "none"', async () => {
    app();
    await userEvent.click(await screen.findByText('Test Referee-One'));
    await inSheet(/Remove/);
    await otherReason();
    pageHeld = true;
    await inSheet(/Remove/);
    await noSheet();
    await waitFor(() => expect(within(screen.getByRole('region', { name: /References/ })).getByText('Loading…')).toBeInTheDocument());
    expect(text()).not.toContain('No references yet');
    expect(text()).not.toContain('No documents yet');
  });
  it('a current empty list says "none"', async () => {
    db.kind.reference = {};
    app();
    expect(await screen.findByText(/^No references yet/)).toBeInTheDocument();
  });
});

describe('Add staff', () => {
  const fill = async (id = 'TEST-NEW-1') => {
    app('/settings/credentialing');
    await tap('Add staff member');
    await userEvent.type(await screen.findByLabelText('First name'), 'Test');
    await userEvent.type(screen.getByLabelText('Last name'), 'ZZNew');
    await userEvent.type(screen.getByLabelText('Staff ID'), id);
    await userEvent.click(await screen.findByRole('button', { name: 'Registration Clerk' }).catch(() => screen.getByRole('radio', { name: 'Registration Clerk' })));
  };
  const everywhere = () => text() + JSON.stringify(leftSaves.get()) + JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage });

  it('leaving before the answer warns; staying shows the password', async () => {
    mode = ['held'];
    await fill();
    await inSheet('Add staff member');
    await inSheet('Close');
    expect(await screen.findByRole('dialog', { name: 'Close before the answer?' })).toHaveTextContent('your clinic admin must reset it');
    await inSheet('Keep waiting');
    await finish();
    expect(await screen.findByText(TEMP)).toBeInTheDocument();
  });

  it('leaving anyway: the login was created, the admin must reset it; the password is nowhere', async () => {
    mode = ['held'];
    await fill();
    await inSheet('Add staff member');
    await inSheet('Close');
    await inSheet('Close without the password');
    await noSheet();
    await finish();
    await waitFor(() => expect(leftSaves.get()[0]).toMatchObject({ state: 'partly', patientName: 'Test ZZNew' }));
    expect(leftSaves.get()[0].detail).toMatch(/login tzznew was created.*Ask your clinic admin to reset the password/);
    expect(everywhere()).not.toContain(TEMP);
  });

  it('leaving anyway, then refused / no answer: the true result', async () => {
    mode = ['held', 'cut'];
    await fill();
    await inSheet('Add staff member');
    await inSheet('Close');
    await inSheet('Close without the password');
    reads = 'fail';
    await finish();
    await waitFor(() => expect(leftSaves.get()[0]).toMatchObject({ state: 'not-confirmed', detail: expect.stringContaining('the login may exist') }));
  });

  it('reply lost: the person is found: "already added", reset the password; never a second person', async () => {
    mode = ['lost'];
    await fill();
    await inSheet('Add staff member');
    expect(await screen.findByRole('dialog', { name: 'Test ZZNew was already added' })).toHaveTextContent('Ask your clinic admin to reset it');
    expect(sent).toHaveLength(1);
  });

  it('not confirmed, ID changed, second tap: it looks first; one person; says the change is not saved', async () => {
    mode = ['lost'];
    await fill();
    reads = 'fail';
    await inSheet('Add staff member');
    await waitFor(() => expect(text()).toContain('they may already be added'));
    expect(text()).not.toContain("Didn't save");
    await userEvent.type(screen.getByLabelText('Staff ID'), 'X');
    reads = 'answer';
    await inSheet('Add staff member');
    expect(await screen.findByRole('dialog', { name: 'Test ZZNew was already added' })).toHaveTextContent('What you changed after the first tap is not saved');
    expect(Object.keys(db.staff)).toHaveLength(1);
    expect(sent).toHaveLength(1);
  });

  it('the first tap arrives late, after a check said no: the changed second tap keeps the id, so still one person', async () => {
    mode = ['cut'];
    await fill();
    await inSheet('Add staff member');
    await waitFor(() => expect(text()).toContain("Didn't save"));
    const first = sent[0].body;
    await userEvent.type(screen.getByLabelText('Staff ID'), 'X');
    // it arrives between the look and the send
    const real = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (u: string, i?: { method?: string }) => {
      if (i?.method === 'POST' && String(u) === `${credBase}/provider`) {
        db.staff[String(first.uuid)] ??= { ...first, username: 'tzznew' };
      }
      return real(u, i);
    });
    await inSheet('Add staff member');
    expect(await screen.findByRole('dialog', { name: 'Test ZZNew was already added' })).toBeInTheDocument();
    expect(Object.keys(db.staff)).toHaveLength(1);
    expect(sent[1].body.uuid).toBe(first.uuid);
  });
});
