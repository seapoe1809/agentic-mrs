/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import * as framework from '@openmrs/esm-framework';
import { openmrsFetch as frameworkFetch, useConfig, useSession as frameworkUseSession } from '@openmrs/esm-framework';
import { decodeServerText, isDecoded, openmrsFetch, usePatient, useSession } from './utils/server-text';
import { type Episode, type EpisodeLink, episodeIdsFor, filterByEpisode, moveEncounterToEpisode } from './resources/episodes.resource';
import { birthdateFromAgeOrYear, buildPersonPayload, createPerson, newPersonProblems } from './resources/relationships.resource';
import { buildStandaloneResultEncounter, localDay, reportDateProblem, reportDateTime } from './resources/result-groups.resource';
import { MoveNoteSheet } from './screens/move-note-sheet.component';
import { NotesListView } from './screens/notes.component';
import { LinkFamilySheet } from './patient-summary/family-section.component';
import { OrdersView, ResultsView } from './chart/chart-lists.component';
import type { OrderItem, ResultItem, ResultsPages } from './resources/chart-lists.resource';
import type { LabRequest, LabTestDefinition } from './resources/lab-worklist.resource';
import { ok } from './design-gallery/fixtures';
import { renderInApp } from './test-utils/render';
import { PATIENT_UUID, testConfig } from './test-utils/fixtures';

// TASK-0034. Synthetic data only.
const fetchMock = frameworkFetch as jest.Mock;
beforeEach(() => {
  fetchMock.mockReset();
  (useConfig as jest.Mock).mockReturnValue(testConfig());
  (frameworkUseSession as jest.Mock).mockReturnValue({ authenticated: true, user: { display: 'admin' } });
});

// ---------------- 1. server text decoded once, at the fetch boundary ----------------

describe('TASK-0034 item 1: server free text decoded once where it enters the phone', () => {
  it('decodeServerText: strings in nested objects and arrays, one pass only; numbers/booleans/null untouched', () => {
    const raw = { display: 'Tom &amp; Jerry', n: 3, b: true, z: null, list: [{ v: '&lt;b&gt;bold&lt;/b&gt;' }, 'a &amp;amp; b'] };
    const out = decodeServerText(raw);
    expect(out).toEqual({ display: 'Tom & Jerry', n: 3, b: true, z: null, list: [{ v: '<b>bold</b>' }, 'a &amp; b'] });
    expect(raw.display).toBe('Tom &amp; Jerry'); // a copy: the server object is not changed
    expect(isDecoded(out)).toBe(true);
    expect(decodeServerText(out)).toBe(out); // the same decoded object is never decoded again
    expect(decodeServerText(out).list[1]).toBe('a &amp; b'); // typed "&amp;" stays "&amp;"
  });

  it('openmrsFetch: REST and FHIR JSON decoded; other paths (AI gateway) and non-JSON left alone; same call arguments', async () => {
    fetchMock.mockImplementation(async () => ({ data: { results: [{ display: 'Ward &lt;A&gt; &amp; B' }] } }));
    const rest = await openmrsFetch('/ws/rest/v1/location?q=x');
    expect(rest.data.results[0].display).toBe('Ward <A> & B');
    const fhir = await openmrsFetch('/ws/fhir2/R4/Patient/p1');
    expect(fhir.data.results[0].display).toBe('Ward <A> & B');
    const ai = await openmrsFetch('/agenticmrs-ai/v1/chat', { method: 'POST', body: {} });
    expect(ai.data.results[0].display).toBe('Ward &lt;A&gt; &amp; B');
    expect(fetchMock.mock.calls[0]).toEqual(['/ws/rest/v1/location?q=x']);
    expect(fetchMock.mock.calls[2]).toEqual(['/agenticmrs-ai/v1/chat', { method: 'POST', body: {} }]);
    fetchMock.mockResolvedValueOnce({ data: undefined, status: 204 });
    await expect(openmrsFetch('/ws/rest/v1/relationship/r1', { method: 'DELETE' })).resolves.toMatchObject({ status: 204 });
  });

  it('openmrsFetch: a response already decoded (same object again) is not decoded a second time', async () => {
    const once = decodeServerText({ text: 'x &amp;amp; y' });
    fetchMock.mockResolvedValue({ data: once });
    const res = await openmrsFetch('/ws/rest/v1/obs/o1');
    expect(res.data).toBe(once);
    expect(res.data.text).toBe('x &amp; y');
  });

  it('usePatient and useSession: names decoded once (headers, lists)', () => {
    const mock = framework.usePatient as unknown as jest.Mock;
    const original = mock.getMockImplementation();
    mock.mockReturnValue({
      isLoading: false,
      patient: { id: 'p1', name: [{ given: ['O&#39;Neil &amp; co'], family: 'Test &lt;b&gt;' }] },
      patientUuid: 'p1',
      error: null,
    } as never);
    const { result } = renderHook(() => usePatient('p1'));
    expect(result.current.patient?.name?.[0]).toEqual({ given: ["O&#39;Neil & co"], family: 'Test <b>' });
    mock.mockImplementation(original);
    (frameworkUseSession as jest.Mock).mockReturnValue({ authenticated: true, user: { display: 'Dr A &amp; B' }, sessionLocation: { display: 'Room &lt;1&gt;' } });
    const s = renderHook(() => useSession());
    expect(s.result.current.user?.display).toBe('Dr A & B');
    expect(s.result.current.sessionLocation?.display).toBe('Room <1>');
  });

  it('decoded text renders as text, never as HTML', () => {
    const note = decodeServerText({ text: '&lt;b&gt;not bold&lt;/b&gt; &amp; done' });
    render(<p>{note.text}</p>);
    expect(screen.getByText('<b>not bold</b> & done')).toBeInTheDocument();
    expect(document.querySelector('b')).toBeNull();
  });
});

// ---------------- 2. move a note between episodes ----------------

const EP_A: Episode = { uuid: 'ep-a', title: 'Chest pain', start: '2026-11-01', end: '2026-11-20', open: false };
const EP_B: Episode = { uuid: 'ep-b', title: 'Diabetes review', start: '2026-12-01', open: true };
const chartCfg = { episodeProgramUuid: 'prog-ep', episodeEncounterPath: '/agenticmrs/episodeencounter' };

describe('TASK-0034 item 2: move a note to another episode', () => {
  it('moveEncounterToEpisode: links to the target first, then voids (DELETE with a reason) the old link; history kept', async () => {
    fetchMock.mockResolvedValue({ data: {} });
    const links: Array<EpisodeLink> = [{ uuid: 'l1', episodeUuid: 'ep-a', encounterUuid: 'enc-1' }];
    await moveEncounterToEpisode(chartCfg, 'enc-1', 'ep-b', links, [EP_A, EP_B]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][0]).toBe('/ws/rest/v1/agenticmrs/episodeencounter');
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: 'POST', body: { episode: 'ep-b', encounter: 'enc-1' } });
    expect(fetchMock.mock.calls[1]).toEqual(['/ws/rest/v1/agenticmrs/episodeencounter/l1?reason=moved%20to%20Diabetes%20review', { method: 'DELETE' }]);
    expect(fetchMock.mock.calls[1][0]).not.toMatch(/purge/);
  });

  it('moving out of every episode only voids; a note already linked to the target is not linked again', async () => {
    fetchMock.mockResolvedValue({ data: {} });
    const links: Array<EpisodeLink> = [
      { uuid: 'l1', episodeUuid: 'ep-a', encounterUuid: 'enc-1' },
      { uuid: 'l2', episodeUuid: 'ep-b', encounterUuid: 'enc-1' },
    ];
    await moveEncounterToEpisode(chartCfg, 'enc-1', null, links, [EP_A, EP_B]);
    expect(fetchMock.mock.calls.map((c) => c[1].method)).toEqual(['DELETE', 'DELETE']);
    expect(fetchMock.mock.calls[0][0]).toContain('reason=Removed%20from%20episode');
    fetchMock.mockClear();
    await moveEncounterToEpisode(chartCfg, 'enc-1', 'ep-b', links, [EP_A, EP_B]);
    expect(fetchMock.mock.calls.map((c) => [c[0], c[1].method])).toEqual([['/ws/rest/v1/agenticmrs/episodeencounter/l1?reason=moved%20to%20Diabetes%20review', 'DELETE']]);
  });

  it('the episode rule: an explicit link wins, else the most recent episode whose dates contain the note', () => {
    const links = [{ uuid: 'l1', episodeUuid: 'ep-a', encounterUuid: 'enc-1' }];
    expect(episodeIdsFor('enc-1', '2026-12-03T10:00:00Z', [EP_A, EP_B], links)).toEqual(['ep-a']);
    expect(episodeIdsFor('enc-2', '2026-12-03T10:00:00Z', [EP_A, EP_B], links)).toEqual(['ep-b']);
    expect(episodeIdsFor('enc-3', '2026-10-01T10:00:00Z', [EP_A, EP_B], links)).toEqual([]);
  });

  const note = { uuid: 'enc-1', datetime: '2026-11-25T09:00:00Z', text: 'Follow-up call.', author: 'Dr Test' };

  it('sheet: choose where -> preview -> ONE "Move note" tap; nothing sent before it', async () => {
    const onMove = jest.fn(() => Promise.resolve());
    const onClose = jest.fn();
    // the note's date (25 Nov) is in no episode, so "Not in an episode" is offered
    render(<MoveNoteSheet note={note} episodes={[EP_A, EP_B]} links={[{ uuid: 'l1', episodeUuid: 'ep-a', encounterUuid: 'enc-1' }]} online onClose={onClose} onMove={onMove} />);
    const dlg = await screen.findByRole('dialog', { name: 'Move note to another episode' });
    expect(within(dlg).getByText('Now in: Chest pain')).toBeInTheDocument();
    expect(within(dlg).queryByRole('radio', { name: /Chest pain/ })).not.toBeInTheDocument(); // not offered: it is already there
    expect(within(dlg).getByRole('radio', { name: /Not in an episode/ })).toBeInTheDocument();
    const move = within(dlg).getByRole('button', { name: 'Move note' });
    expect(move).toBeDisabled();
    await userEvent.click(within(dlg).getByRole('radio', { name: /Diabetes review/ }));
    expect(within(dlg).getByText(/The note moves from Chest pain to Diabetes review/)).toBeInTheDocument();
    expect(onMove).not.toHaveBeenCalled();
    await userEvent.click(move);
    expect(onMove).toHaveBeenCalledTimes(1);
    expect(onMove).toHaveBeenCalledWith(note, 'ep-b');
    expect(onClose).toHaveBeenCalled();
  });

  it('sheet: a note dated inside an episode cannot be moved out of all of them; a failed move says so; offline blocks', async () => {
    const inA = { ...note, datetime: '2026-11-10T09:00:00Z' };
    const onMove = jest.fn().mockRejectedValueOnce({ response: { status: 500 } });
    const { rerender } = render(<MoveNoteSheet note={inA} episodes={[EP_A, EP_B]} links={[]} online onClose={jest.fn()} onMove={onMove} />);
    const dlg = await screen.findByRole('dialog', { name: 'Move note to another episode' });
    expect(within(dlg).queryByRole('radio', { name: /Not in an episode/ })).not.toBeInTheDocument();
    expect(within(dlg).getByText(/Its date is inside "Chest pain"/)).toBeInTheDocument();
    await userEvent.click(within(dlg).getByRole('radio', { name: /Diabetes review/ }));
    await userEvent.click(within(dlg).getByRole('button', { name: 'Move note' }));
    expect(await within(dlg).findByText('Note not moved. The server did not respond. Try again.')).toBeInTheDocument();
    rerender(<MoveNoteSheet note={inA} episodes={[EP_A, EP_B]} links={[]} online={false} onClose={jest.fn()} onMove={onMove} />);
    expect(screen.getByText('Offline. Connect to save.')).toBeInTheDocument();
  });

  it('Notes list: "Move" on each note only when the move handler is given; opens the sheet', async () => {
    const props = {
      patientUuid: PATIENT_UUID,
      patient: { name: [{ given: ['Asha'], family: 'Example' }], gender: 'female', birthDate: '1991-02-14' },
      visit: ok(null),
      allergies: ok([]),
      notes: ok([{ ...note, datetime: '2026-12-03T09:00:00Z' }]),
      episodes: ok([EP_A, EP_B]),
      episodeLinks: [],
    };
    const { unmount } = renderInApp(<NotesListView {...props} />, `/patient/${PATIENT_UUID}/notes`);
    expect(screen.queryByRole('button', { name: /^Move note from/ })).not.toBeInTheDocument();
    // TASK-0038 follow-up: one note in an episode group reads "1 note", not "1 notes"
    expect(screen.getAllByText(/\b1 note\b/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/\b1 notes\b/)).not.toBeInTheDocument();
    unmount();
    const onMoveNote = jest.fn(() => Promise.resolve());
    renderInApp(<NotesListView {...props} onMoveNote={onMoveNote} />, `/patient/${PATIENT_UUID}/notes`);
    await userEvent.click(await screen.findByRole('button', { name: /^Move note from .* to another episode$/ }));
    expect(await screen.findByRole('dialog', { name: 'Move note to another episode' })).toBeInTheDocument();
    expect(onMoveNote).not.toHaveBeenCalled();
  });
});

// ---------------- 3. create an outside person (PCP / proxy / relative) ----------------

describe('TASK-0034 item 3: add a person who is not a patient here', () => {
  const NOW = new Date(2026, 11, 7, 10, 0, 0);

  it('birthdateFromAgeOrYear: age -> estimated date; year -> 1 Jan; empty -> none; nonsense -> null', () => {
    expect(birthdateFromAgeOrYear('45', NOW)).toBe('1981-12-07');
    expect(birthdateFromAgeOrYear('0', NOW)).toBe('2026-12-07');
    expect(birthdateFromAgeOrYear('1980', NOW)).toBe('1980-01-01');
    expect(birthdateFromAgeOrYear('  ', NOW)).toBeUndefined();
    expect(birthdateFromAgeOrYear(undefined, NOW)).toBeUndefined();
    for (const bad of ['121', '1899', '2027', '4x', '-3', '12.5']) {
      expect(birthdateFromAgeOrYear(bad, NOW)).toBeNull();
    }
  });

  it('problems: first name, family name and sex are required; a bad age/year is flagged', () => {
    expect(newPersonProblems({ givenName: ' ', familyName: '', sex: '', ageOrYear: '300' }, NOW)).toEqual({ given: true, family: true, sex: true, ageOrYear: true });
    expect(newPersonProblems({ givenName: 'Ravi', familyName: 'Test', sex: 'M' }, NOW)).toEqual({});
  });

  it('payload: names trimmed, estimated birthdate only when given, phone as the configured attribute only', () => {
    expect(buildPersonPayload({ givenName: ' Ravi ', familyName: 'Test ', sex: 'M', ageOrYear: '1970', phone: ' +91 90000 00000 ' }, 'phone-at', NOW)).toEqual({
      names: [{ givenName: 'Ravi', familyName: 'Test', preferred: true }],
      gender: 'M',
      birthdate: '1970-01-01',
      birthdateEstimated: true,
      attributes: [{ attributeType: 'phone-at', value: '+91 90000 00000' }],
    });
    const bare = buildPersonPayload({ givenName: 'A', familyName: 'B', sex: 'F', phone: '123' }, undefined, NOW);
    expect(bare).not.toHaveProperty('birthdate');
    expect(bare).not.toHaveProperty('attributes');
  });

  it('createPerson: ONE POST /person (no patient, no identifier); returns the uuid and name to link', async () => {
    fetchMock.mockResolvedValueOnce({ data: { uuid: 'new-person' } });
    await expect(createPerson({ givenName: 'Ravi', familyName: 'Test', sex: 'M' }, undefined, NOW)).resolves.toEqual({ uuid: 'new-person', name: 'Ravi Test' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('/ws/rest/v1/person');
    expect(fetchMock.mock.calls[0][1].method).toBe('POST');
    expect(fetchMock.mock.calls[0][1].body).not.toHaveProperty('identifiers');
  });

  it('Family sheet: "Add as a person" -> fields -> relation -> ONE tap creates then links; a failed link does not create a second person', async () => {
    const onCreatePerson = jest.fn(() => Promise.resolve({ uuid: 'new-p', name: 'Ravi Test' }));
    const onLink = jest.fn().mockRejectedValueOnce({ response: { status: 500 } }).mockResolvedValueOnce(undefined);
    const onClose = jest.fn();
    render(
      <LinkFamilySheet
        open
        onClose={onClose}
        patientUuid={PATIENT_UUID}
        patientName="Asha Example"
        online
        types={ok([{ uuid: 't-sib', aIsToB: 'Sibling', bIsToA: 'Sibling' }])}
        linked={[]}
        useSearch={() => ok([])}
        onLink={onLink}
        onCreatePerson={onCreatePerson}
      />,
    );
    await userEvent.click(await screen.findByRole('button', { name: /Add as a person/ }));
    const dlg = await screen.findByRole('dialog', { name: 'Add a relative who is not a patient' });
    await userEvent.click(within(dlg).getByRole('radio', { name: 'Sibling' }));
    await userEvent.click(within(dlg).getByRole('button', { name: 'Add and link' }));
    expect(onCreatePerson).not.toHaveBeenCalled(); // required fields missing
    expect(within(dlg).getByText('Enter the first name.')).toBeInTheDocument();
    await userEvent.type(within(dlg).getByLabelText('First name'), 'Ravi');
    await userEvent.type(within(dlg).getByLabelText('Family name'), 'Test');
    await userEvent.click(within(dlg).getByRole('radio', { name: 'Male' }));
    await userEvent.click(within(dlg).getByRole('button', { name: 'Add and link' }));
    await waitFor(() => expect(onLink).toHaveBeenCalledTimes(1));
    expect(await within(dlg).findByText('Ravi Test was added but not linked yet. Tap Add and link again.')).toBeInTheDocument();
    await userEvent.click(within(dlg).getByRole('button', { name: 'Add and link' }));
    await waitFor(() => expect(onLink).toHaveBeenCalledTimes(2));
    expect(onCreatePerson).toHaveBeenCalledTimes(1);
    expect(onLink).toHaveBeenLastCalledWith(expect.objectContaining({ uuid: 'new-p', name: 'Ravi Test' }), expect.objectContaining({ typeUuid: 't-sib' }), expect.any(String));
    // TASK-0052: the link retry carries the SAME link uuid (one intent)
    expect(onLink.mock.calls[0][2]).toBe(onLink.mock.calls[1][2]);
    expect(onClose).toHaveBeenCalled();
  });
});

// ---------------- 4. backdated outside result ----------------

describe('TASK-0034 item 4: a typed outside result can carry its report date', () => {
  const NOW = new Date(2026, 11, 7, 15, 30, 0); // local time (TZ=UTC in the test run)

  it('reportDateProblem: empty / future / before birth; today and past are fine', () => {
    expect(reportDateProblem('', '1991-02-14', NOW)).toBe('empty');
    expect(reportDateProblem('2026-12-08', '1991-02-14', NOW)).toBe('future');
    expect(reportDateProblem('1990-12-31', '1991-02-14T00:00:00Z', NOW)).toBe('beforeBirth');
    expect(reportDateProblem('2026-12-07', '1991-02-14', NOW)).toBeUndefined();
    expect(reportDateProblem('2026-11-30', undefined, NOW)).toBeUndefined();
    expect(localDay(NOW)).toBe('2026-12-07');
  });

  it('reportDateTime: today -> none (server stamps now); a past day -> 12:00 local that day with the offset', () => {
    expect(reportDateTime('2026-12-07', NOW)).toBeUndefined();
    expect(reportDateTime(undefined, NOW)).toBeUndefined();
    expect(reportDateTime('2026-11-30', NOW)).toBe('2026-11-30T12:00:00.000+0000');
  });

  it('backdated payload: no visit; encounter and every obs (incl. panel members) carry the report date', () => {
    const at = '2026-11-30T12:00:00.000+0000';
    const p = buildStandaloneResultEncounter({
      patientUuid: 'p1',
      encounterTypeUuid: 'et-lab',
      visitUuid: 'v-today',
      locationUuid: 'loc',
      obs: [{ concept: 'K', value: 4.1 }, { concept: 'panel', groupMembers: [{ concept: 'NA', value: 140 }] }],
      encounterDatetime: at,
    });
    expect(p).not.toHaveProperty('visit');
    expect(p.encounterDatetime).toBe(at);
    expect(p.obs).toEqual([
      { concept: 'K', value: 4.1, obsDatetime: at },
      { concept: 'panel', obsDatetime: at, groupMembers: [{ concept: 'NA', value: 140, obsDatetime: at }] },
    ]);
    const today = buildStandaloneResultEncounter({ patientUuid: 'p1', encounterTypeUuid: 'et-lab', visitUuid: 'v-today', obs: [{ concept: 'K', value: 4.1 }] });
    expect(today).toMatchObject({ visit: 'v-today' });
    expect(today).not.toHaveProperty('encounterDatetime');
    expect(today.obs[0]).not.toHaveProperty('obsDatetime');
  });
});

// ---------------- 5. episode chips on Results and Orders ----------------

describe('TASK-0034 item 5: Results and Orders filter by episode (same rule as notes)', () => {
  const links: Array<EpisodeLink> = [{ uuid: 'l1', episodeUuid: 'ep-a', encounterUuid: 'enc-linked' }];
  const items = [
    { id: 'linked', encounterUuid: 'enc-linked', datetime: '2026-12-05T10:00:00Z' }, // dated in B, linked to A
    { id: 'inB', encounterUuid: 'enc-b', datetime: '2026-12-04T10:00:00Z' },
    { id: 'inA', encounterUuid: 'enc-a', datetime: '2026-11-10T10:00:00Z' },
    { id: 'none', datetime: '2026-10-01T10:00:00Z' },
  ];
  const of = (x: (typeof items)[number]) => ({ encounterUuid: x.encounterUuid, datetime: x.datetime });

  it('filterByEpisode: all / one episode (explicit link wins) / none', () => {
    expect(filterByEpisode(items, 'all', [EP_A, EP_B], links, of)).toBe(items);
    expect(filterByEpisode(items, 'ep-a', [EP_A, EP_B], links, of).map((x) => x.id)).toEqual(['linked', 'inA']);
    expect(filterByEpisode(items, 'ep-b', [EP_A, EP_B], links, of).map((x) => x.id)).toEqual(['inB']);
    expect(filterByEpisode(items, 'none', [EP_A, EP_B], links, of).map((x) => x.id)).toEqual(['none']);
  });

  const common = {
    patientUuid: 'p1',
    patient: { name: [{ given: ['Asha'], family: 'Example' }], gender: 'female', birthDate: '1991-02-14' },
    allergies: ok([]),
    chartBasePath: '',
    episodes: [EP_A, EP_B],
    episodeLinks: links,
  };

  it('Orders: chips only with episodes; "All episodes" first; choosing one filters; empty says so', async () => {
    const orders: Array<OrderItem> = [
      { uuid: 'o1', type: 'Drug Order', name: 'Test-metformin', activated: '2026-12-04T10:00:00Z', encounterUuid: 'enc-b', urgency: 'ROUTINE' },
      { uuid: 'o2', type: 'Test Order', name: 'Test-troponin', activated: '2026-11-10T10:00:00Z', encounterUuid: 'enc-a', urgency: 'ROUTINE' },
    ] as Array<OrderItem>;
    const { unmount } = renderInApp(<OrdersView {...common} episodes={[]} dashboard="orders" orders={ok(orders)} />);
    expect(screen.queryByRole('button', { name: /All episodes/ })).not.toBeInTheDocument();
    unmount();
    renderInApp(<OrdersView {...common} dashboard="orders" orders={ok(orders)} />);
    expect(screen.getByRole('button', { name: /All episodes/ })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('Test-metformin')).toBeInTheDocument();
    expect(screen.getByText('Test-troponin')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Chest pain/ }));
    expect(screen.queryByText('Test-metformin')).not.toBeInTheDocument();
    expect(screen.getByText('Test-troponin')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /^Not in an episode/ }));
    expect(screen.getByText('No active orders in this episode.')).toBeInTheDocument();
  });

  it('Results: choosing an episode filters the tests, but a critical result is always shown', async () => {
    const r = (id: string, name: string, value: number, effective: string, encounterUuid: string, code?: string): ResultItem =>
      ({ id, name, conceptUuid: name, value: String(value), numeric: value, unit: 'mmol/L', effective, encounterUuid, interpretationCode: code }) as ResultItem;
    const data = [
      r('k1', 'Serum potassium', 6.9, '2026-11-10T10:00:00Z', 'enc-a', 'HH'),
      r('g1', 'Serum glucose', 5.2, '2026-12-04T10:00:00Z', 'enc-b'),
      r('n1', 'Serum sodium', 140, '2026-11-11T10:00:00Z', 'enc-a2'),
    ];
    const pages: ResultsPages = { data, total: 3, error: undefined, isLoading: false, loadingMore: false, hasMore: false, loadMore: jest.fn(), retry: jest.fn() };
    renderInApp(<ResultsView {...common} dashboard="results" criticalCodes={['HH', 'LL']} results={pages} now={new Date('2026-11-11T12:00:00Z')} />);
    expect(screen.getByRole('button', { name: /^Serum glucose/ })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /^Not in an episode/ }));
    expect(screen.queryByRole('button', { name: /^Serum glucose/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Serum sodium/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Serum potassium/ })).toBeInTheDocument(); // critical: never hidden
    expect(screen.getByText('Critical results are always shown, whatever the episode.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Diabetes review/ }));
    expect(screen.getByRole('button', { name: /^Serum glucose/ })).toBeInTheDocument();
  });
});

// ---------------- the typed-result sheet with a report date ----------------

describe('TASK-0034 item 4 (screen): Report date field in the typed outside result', () => {
  const def: LabTestDefinition = {
    uuid: 'ESR',
    name: 'Erythrocyte sedimentation rate',
    panel: false,
    fields: [{ uuid: 'ESR', name: 'Erythrocyte sedimentation rate', kind: 'numeric', units: 'mm/h', allowDecimal: false, normal: {}, critical: {}, absolute: { low: 0 }, answers: [] }],
  } as LabTestDefinition;

  it('defaults to today; a future date blocks saving; a past date is passed on and the note says it is not in today’s visit', async () => {
    const add = {
      online: true,
      canEnterOrdered: true,
      labTests: ok([{ uuid: 'ESR', display: 'Erythrocyte sedimentation rate', panel: false }]),
      useDefinition: () => ({ data: def, error: undefined, isLoading: false, retry: jest.fn() }),
      onSaveOrdered: jest.fn(() => Promise.resolve()),
      onSaveTyped: jest.fn(() => Promise.resolve()),
      onMarkDone: jest.fn(() => Promise.resolve()),
      onUpload: jest.fn(() => Promise.resolve()),
      rules: { maxBytes: 5 * 1048576, mimeTypes: ['image/jpeg'] },
    };
    const pages: ResultsPages = { data: [], total: 0, error: undefined, isLoading: false, loadingMore: false, hasMore: false, loadMore: jest.fn(), retry: jest.fn() };
    renderInApp(
      <ResultsView
        patientUuid="p1"
        patient={{ name: [{ given: ['Asha'], family: 'Example' }], gender: 'female', birthDate: '1991-02-14' }}
        allergies={ok([])}
        chartBasePath=""
        dashboard="results"
        criticalCodes={['HH']}
        results={pages}
        pending={ok<Array<LabRequest>>([])}
        files={ok([])}
        add={add}
        now={new Date(2026, 11, 7, 10, 0, 0)}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: /Add (a )?result/ }));
    await userEvent.click(within(await screen.findByRole('dialog', { name: 'Add a result' })).getByRole('radio', { name: /Type the values/ }));
    const pick = await screen.findByRole('dialog', { name: 'Which test?' });
    await waitFor(() => expect(pick).toHaveFocus()); // the sheet takes focus on open: type only after that
    await userEvent.type(within(pick).getByLabelText('Search tests'), 'eryth');
    await userEvent.click(await within(pick).findByRole('radio', { name: /Erythrocyte sedimentation rate/ }, { timeout: 4000 })); // the search is debounced
    const dlg = await screen.findByRole('dialog', { name: 'Results: Erythrocyte sedimentation rate' });
    await waitFor(() => expect(dlg).toHaveFocus());
    const date = within(dlg).getByLabelText(/Report date/) as HTMLInputElement;
    expect(date.value).toBe('2026-12-07');
    await userEvent.type(within(dlg).getByLabelText(/Erythrocyte sedimentation rate/, { selector: 'input:not([type=date])' }), '22');
    await userEvent.clear(date);
    await userEvent.type(date, '2026-12-09');
    expect(within(dlg).getByText('The report date cannot be in the future.')).toBeInTheDocument();
    await userEvent.click(within(dlg).getByRole('button', { name: 'Save results' }));
    expect(add.onSaveTyped).not.toHaveBeenCalled(); // blocked until the date is fixed
    await userEvent.clear(date);
    await userEvent.type(date, '2026-11-30');
    expect(within(dlg).getByText(/dated .* It is not added to today’s visit\./)).toBeInTheDocument();
    await userEvent.click(within(dlg).getByRole('button', { name: 'Save results' }));
    expect(add.onSaveTyped).toHaveBeenCalledTimes(1);
    expect((add.onSaveTyped.mock.calls[0] as unknown as Array<unknown>)[3]).toBe('2026-11-30');
  }, 20_000); // many taps and typing: slow when the whole suite runs in parallel
});
