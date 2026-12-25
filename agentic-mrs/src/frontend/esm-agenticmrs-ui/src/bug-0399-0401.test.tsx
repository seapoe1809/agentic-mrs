/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import fs from 'node:fs';
import path from 'node:path';
import { renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SWRConfig } from 'swr';
import { openmrsFetch, useSession } from '@openmrs/esm-framework';
import { mapVisitNotes, useVisitNotes } from './resources/notes.resource';
import { mapRequests } from './resources/ward.resource';
import { onePersonInRole } from './resources/encounter-people';
import { resetUserNameCache } from './resources/user-names.resource';
import { VISIT_SUMMARY_REP, mapVisitSummary } from './chart/visit-summary.component';
import { NotesListView } from './screens/notes.component';
import { NoteReader } from './patient-summary/notes-timeline-section.component';
import { GlassMenu, MenuItem } from './kit/overlays.component';
import { ok } from './design-gallery/fixtures';
import { testConfig } from './test-utils/fixtures';
import { renderInApp } from './test-utils/render';

// BUG-0399 (dictation hint), BUG-0400 (note author by encounter role), BUG-0401 (solid account menu). Synthetic data only.

const cfg = testConfig().visitNote;
const CLIN = cfg.encounterRoleUuid;
const SUP = '5c0a1f57-0071-4a10-9a05-000000000001'; // docker/initializer/encounterroles: "Supervising provider"
const P = '00000000-0000-4000-8000-000000000400';
const ep = (role: string | undefined, uuid: string, name: string, over: Record<string, unknown> = {}) => ({
  ...(role ? { encounterRole: { uuid: role } } : {}),
  provider: { uuid, display: `ID-${uuid} - ${name}`, person: { display: name } },
  ...over,
});
const mid = ep(CLIN, 'mid', 'Test Midlevel Login');
const doc = ep(SUP, 'doc', 'Test Doctor Login');
const enc = (encounterProviders: Array<unknown> | undefined, creator: string | null = 'midlevel') => ({
  uuid: 'e1',
  encounterDatetime: '2026-12-25T03:00:00.000+0000',
  encounterProviders,
  ...(creator ? { auditInfo: { creator: { uuid: 'u-1', display: creator } } } : {}),
  obs: [{ uuid: 'o1', concept: { uuid: cfg.noteConceptUuid }, value: 'Cough for 3 days.' }],
});
const row = (providers: Array<unknown> | undefined, creator?: string | null) => mapVisitNotes({ results: [enc(providers, creator) as never] }, cfg)[0];
const ORDERS: Array<[string, Array<unknown>]> = [
  ['author first', [mid, doc]],
  ['supervisor first (core sorts by provider_id)', [doc, mid]],
];
const fetchMock = openmrsFetch as jest.Mock;

beforeEach(() => {
  fetchMock.mockReset();
  resetUserNameCache();
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { display: 'x', privileges: [] } });
});

describe('BUG-0400 the author comes from the encounter role', () => {
  it.each(ORDERS)('%s: author = the Clinician, supervisor apart', (_n, providers) => {
    expect(row(providers)).toMatchObject({ author: 'Test Midlevel Login', supervisor: 'Test Doctor Login' });
    expect(row(providers).recordedBy).toBeUndefined();
  });

  it('config carries the supervising role the initializer creates', () => {
    expect(cfg.supervisorRoleUuid).toBe(SUP);
  });

  it.each([
    ['only a supervisor', [doc]],
    ['two clinicians', [mid, ep(CLIN, 'other', 'Test Other')]],
    ['an unknown role', [ep('role-x', 'mid', 'Test Midlevel Login')]],
    ['no role in the reply', [ep(undefined, 'mid', 'Test Midlevel Login')]],
    ['no providers', undefined],
  ])('%s: no name is guessed, "recorded by" = who saved it', (_n, providers) => {
    const r = row(providers);
    expect(r.author).toBeUndefined();
    expect(r.recordedBy).toBe('midlevel');
    expect(row(providers, null).recordedBy).toBeUndefined();
  });

  it('voided entries do not count; the same person twice is one person', () => {
    expect(row([ep(CLIN, 'old', 'Test Old', { voided: true }), doc, mid, mid]).author).toBe('Test Midlevel Login');
    expect(onePersonInRole([ep(CLIN, 'a', 'A'), { encounterRole: { uuid: CLIN }, provider: { uuid: 'b' } }], [CLIN])).toBeUndefined();
  });

  it('the read asks for the role and the creator', async () => {
    fetchMock.mockResolvedValue({ data: { results: [enc([doc, mid])] } });
    const { result } = renderHook(() => useVisitNotes(P, cfg), { wrapper: ({ children }) => <SWRConfig value={{ provider: () => new Map() }}>{children}</SWRConfig> });
    await waitFor(() => expect(result.current.data?.[0].author).toBe('Test Midlevel Login'));
    const url = String(fetchMock.mock.calls[0][0]);
    expect(url).toContain('encounterProviders:(voided,encounterRole:(uuid),');
    expect(url).toContain('auditInfo:(creator:(uuid,display)');
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('/user/'))).toBe(false);
  });

  it('no author and the reader may look up staff: the recorder by name', async () => {
    (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { display: 'x', privileges: [{ display: 'Get Users' }] } });
    fetchMock.mockImplementation((u: string) => Promise.resolve({ data: u.includes('/user/') ? { person: { display: 'Test Recorder' } } : { results: [enc([doc])] } }));
    const { result } = renderHook(() => useVisitNotes(P, cfg), { wrapper: ({ children }) => <SWRConfig value={{ provider: () => new Map() }}>{children}</SWRConfig> });
    await waitFor(() => expect(result.current.data?.[0].recordedBy).toBe('Test Recorder'));
  });

  const list = (providers: Array<unknown>) =>
    renderInApp(<NotesListView patientUuid={P} visit={ok(null)} allergies={ok([])} notes={ok([row(providers)])} />, `/patient/${P}/notes`);

  it.each(ORDERS)('Visit notes, %s: "Visit note · Test Midlevel Login", the supervisor labelled', (_n, providers) => {
    list(providers);
    expect(screen.getByText(/· Visit note · Test Midlevel Login$/)).toBeInTheDocument();
    expect(screen.getByText('Supervising doctor: Test Doctor Login')).toBeInTheDocument();
  });

  it('Visit notes without an author: "Recorded by", the supervisor never stands in', () => {
    list([doc]);
    expect(screen.getByText(/· Visit note · Recorded by midlevel$/)).toBeInTheDocument();
    expect(screen.getByText('Supervising doctor: Test Doctor Login')).toBeInTheDocument();
  });

  it('the summary note reader says the same', () => {
    renderInApp(<NoteReader note={row([doc, mid])} onClose={jest.fn()} />);
    const d = screen.getByRole('dialog');
    expect(within(d).getByText(/Test Midlevel Login/)).toBeInTheDocument();
    expect(within(d).getByText('Supervising doctor: Test Doctor Login')).toBeInTheDocument();
  });
});

describe('BUG-0400 the same fault elsewhere', () => {
  const sum = (encounters: Array<unknown>) =>
    mapVisitSummary({ uuid: 'v', startDatetime: '2026-12-25T03:00:00.000+0000', encounters } as never, {
      noteEncounterTypeUuid: 'note',
      noteConceptUuid: cfg.noteConceptUuid,
      clinicianRoleUuids: [CLIN],
    }).clinician;
  const noteEnc = (encounterProviders: Array<unknown>) => ({ ...enc(encounterProviders), encounterType: { uuid: 'note', display: 'Visit Note' } });
  const orderEnc = (...who: Array<string>) => ({
    uuid: 'eo',
    encounterType: { display: 'Order' },
    orders: who.map((w) => ({ uuid: `o-${w}`, display: 'CBC', orderer: { uuid: w, display: `ID-${w} - ${w}` } })),
  });

  it.each(ORDERS)('visit summary, %s: the clinician who signs the paper is the author', (_n, providers) => {
    expect(sum([noteEnc(providers)])).toEqual({ uuid: 'mid', name: 'Test Midlevel Login' });
  });
  it('visit summary: nobody when the note names no single author, or several people ordered', () => {
    expect(sum([noteEnc([doc]), orderEnc('A')])).toBeUndefined();
    expect(sum([orderEnc('A', 'B')])).toBeUndefined();
    expect(sum([orderEnc('A', 'A')])).toEqual({ uuid: 'A', name: 'A' });
    expect(sum([{ uuid: 'x', encounterProviders: [doc, mid] }])).toEqual({ uuid: 'mid', name: 'Test Midlevel Login' });
    expect(VISIT_SUMMARY_REP).toContain('encounterRole:(uuid)');
  });

  it.each(ORDERS)('ward request, %s: "Requested by" the Clinician', (_n, providers) => {
    const r = (p: Array<unknown>) =>
      mapRequests({ results: [{ patient: { uuid: 'p', display: 'T-1 - Test' }, dispositionEncounter: { uuid: 'e', encounterProviders: p } }] as never }, [CLIN])[0].requestedBy;
    expect(r(providers)).toBe('Test Midlevel Login');
    expect(r([doc])).toBeUndefined();
  });
});

const read = (f: string) => fs.readFileSync(path.join(__dirname, f), 'utf8');
const block = (scss: string, sel: string) => scss.match(new RegExp(`^\\${sel} \\{\\n([\\s\\S]*?)^\\}`, 'm'))?.[1] ?? '';

describe('BUG-0401 the account menu is solid', () => {
  it('its own opaque surface, and not the glass class (a blur nested in the glass app bar does nothing)', async () => {
    renderInApp(
      <GlassMenu label="Account menu" trigger={(p) => <button {...p}>open</button>}>
        {() => <MenuItem onClick={jest.fn()}>Settings</MenuItem>}
      </GlassMenu>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'open' }));
    expect(screen.getByRole('menu')).toHaveClass('menu');
    expect(screen.getByRole('menu')).not.toHaveClass('glassStrong');
    expect(block(read('kit/kit.scss'), '.menu')).toMatch(/background: var\(--surface\);/);
  });
  it('--surface is opaque in every theme block', () => {
    const values = [...read('styles/smoother/tokens.css').matchAll(/--surface:\s*([^;]+);/g)].map((m) => m[1]);
    expect(values.length).toBeGreaterThanOrEqual(3);
    values.forEach((v) => expect(v).toMatch(/^#[0-9a-f]{6}$/i));
  });
});

describe('BUG-0399 the dictation hint has its own line', () => {
  it('the status is a full-width item of a label row that wraps', () => {
    const notes = read('notes-ai/notes-ai.scss');
    expect(block(notes, '.dictate')).toMatch(/display: contents;/);
    expect(block(notes, '.dictateStatus')).toMatch(/flex: 1 0 100%;/);
    expect(block(notes, '.aiHead')).toMatch(/flex-wrap: wrap;/);
    expect(block(read('screens/screens.scss'), '.noteLabel')).toMatch(/flex-wrap: wrap;/);
  });
});
