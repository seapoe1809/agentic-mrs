/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { openmrsFetch, useConfig } from '@openmrs/esm-framework';
import PatientHeader from '../screens/patient-header.component';
import { NotesListView } from '../screens/notes.component';
import { IdentitySheet } from './identity-sheet.component';
import { FamilySectionView, LinkFamilySheet } from './family-section.component';
import { AddCarePlanSheet, CarePlanSectionView, CareRoleSheet, todayIso } from './care-plan-section.component';
import { AI_SUMMARY_WORDS, AiSummary, clearAiSummaryCache, summaryLines } from './ai-summary.component';
import { EpisodeSheet } from './episode-sheet.component';
import { type ChartDraft, type ChartingClient, ChartingClientContext } from '../notes-ai/charting-client';
import type { FamilyMember, PersonPick } from '../resources/relationships.resource';
import type { PersonLite } from '../resources/today.resource';
import type { Episode } from '../resources/episodes.resource';
import { failed, ok } from '../design-gallery/fixtures';
import { renderInApp } from '../test-utils/render';
import { PATIENT_UUID, fakePatient, testConfig, tracked } from '../test-utils/fixtures';

// TASK-0029 screens. Synthetic data only. The AI gateway is always a fake client here (never the cloud engine).
const fetchMock = openmrsFetch as jest.Mock;
beforeEach(() => {
  fetchMock.mockReset();
  (useConfig as jest.Mock).mockReturnValue(testConfig());
  clearAiSummaryCache();
});
// the Sheet moves focus into itself 30 ms after opening; wait so typing is not split
const settle = () => new Promise((r) => setTimeout(r, 60));
const writes = () => fetchMock.mock.calls.filter(([, o]) => o?.method && o.method !== 'GET');

describe('header avatar -> photo and details (TASK-0029 item 1)', () => {
  it('the avatar is a 1-tap button when onAvatar is given; shows the photo instead of initials', async () => {
    const onAvatar = jest.fn();
    const { container, rerender } = render(<PatientHeader patientUuid={PATIENT_UUID} patient={fakePatient} onAvatar={onAvatar} />);
    await userEvent.click(screen.getByRole('button', { name: 'Photo and details of Asha Example' }));
    expect(onAvatar).toHaveBeenCalledTimes(1);
    expect(container.querySelector('img')).toBeNull();
    rerender(<PatientHeader patientUuid={PATIENT_UUID} patient={fakePatient} onAvatar={onAvatar} photoSrc="/openmrs/ws/rest/v1/obs/o1/value" />);
    expect(container.querySelector('img')).toHaveAttribute('src', '/openmrs/ws/rest/v1/obs/o1/value');
  });

  const sheet = (over: Partial<React.ComponentProps<typeof IdentitySheet>> = {}) => {
    const props: React.ComponentProps<typeof IdentitySheet> = {
      open: true,
      onClose: jest.fn(),
      patientUuid: PATIENT_UUID,
      name: 'Asha Example',
      meta: 'F · 35 y · TEST-000123',
      photo: ok(null),
      contact: ok({ phone: '555-0100', address: { cityVillage: 'Testville' } }),
      pcp: ok({ name: 'Dr Test' }),
      online: true,
      rules: { maxBytes: 5 * 1048576, mimeTypes: ['image/jpeg', 'image/png'] },
      canPhoto: true,
      canEditName: true,
      canEditContact: true,
      canEditPcp: true,
      onSavePhoto: jest.fn(() => Promise.resolve()),
      onEditName: jest.fn(),
      onEditContact: jest.fn(),
      onEditPcp: jest.fn(),
      ...over,
    };
    render(<IdentitySheet {...props} />);
    return props;
  };

  it('camera or upload -> preview -> ONE "Save photo" tap; nothing saved before it', async () => {
    const p = sheet();
    const dialog = screen.getByRole('dialog', { name: 'Photo and details' });
    expect(within(dialog).getByRole('button', { name: 'Take photo' })).toBeInTheDocument();
    expect(within(dialog).getByTestId('photo-camera')).toHaveAttribute('capture', 'user');
    const file = new File(['x'], 'face.jpg', { type: 'image/jpeg' });
    await userEvent.upload(within(dialog).getByTestId('photo-file'), file);
    expect(p.onSavePhoto).not.toHaveBeenCalled();
    expect(screen.getByText('Check it is the right person, then tap Save photo.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Save photo' }));
    expect(p.onSavePhoto).toHaveBeenCalledTimes(1);
    expect(p.onSavePhoto).toHaveBeenCalledWith(file);
    expect(p.onClose).toHaveBeenCalled();
  });

  it('wrong file type is refused with words; offline disables Save; server error keeps the photo', async () => {
    const p = sheet({ onSavePhoto: jest.fn(() => Promise.reject({ response: { status: 500 } })) });
    await userEvent.upload(screen.getByTestId('photo-file'), new File(['x'], 'scan.pdf', { type: 'application/pdf' }), { applyAccept: false });
    expect(screen.getByRole('alert')).toHaveTextContent('Only photos (JPG or PNG) can be used.');
    await userEvent.upload(screen.getByTestId('photo-file'), new File(['x'], 'face.png', { type: 'image/png' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save photo' }));
    expect(await screen.findByText('Photo not saved. The server did not respond. Try again.')).toBeInTheDocument();
    expect(p.onClose).not.toHaveBeenCalled();
  });

  it('name, phone, address, PCP: each one tap to its editor', async () => {
    const p = sheet();
    expect(screen.getByText('555-0100')).toBeInTheDocument();
    expect(screen.getByText('Testville')).toBeInTheDocument();
    expect(screen.getByText('Dr Test')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Edit name, sex and birth' }));
    await userEvent.click(screen.getByRole('button', { name: 'Edit phone and address' }));
    await userEvent.click(screen.getByRole('button', { name: 'Change primary care provider' }));
    expect([p.onEditName, p.onEditContact, p.onEditPcp].map((f) => (f as jest.Mock).mock.calls.length)).toEqual([1, 1, 1]);
  });

  it('no access / deceased: view only', () => {
    sheet({ canPhoto: false, canEditName: false, canEditContact: false, canEditPcp: false });
    expect(screen.queryByRole('button', { name: /Take photo|Upload photo|Edit|Change/ })).not.toBeInTheDocument();
  });
});

const member = (uuid: string, relation: string, name: string, extra: Partial<FamilyMember['person']> = {}): FamilyMember => ({
  uuid: `r-${uuid}`,
  relation,
  typeUuid: 't',
  person: { uuid, name, identifier: `ID-${uuid}`, gender: 'F', age: 9, isPatient: true, ...extra },
});

describe('Family (TASK-0029 item 5)', () => {
  it('lists linked patients with relation tags; a row opens that chart; Unlink needs a confirm', async () => {
    const onOpen = jest.fn();
    const onUnlink = jest.fn(() => Promise.resolve());
    render(
      <FamilySectionView
        patientName="Asha Example"
        family={ok([member('k1', 'Child', 'Test Kid'), member('m1', 'Parent', 'Test Mum', { dead: true })])}
        online
        canLink
        canUnlink
        onOpen={onOpen}
        onAdd={jest.fn()}
        onUnlink={onUnlink}
      />,
    );
    expect(screen.getByRole('heading', { name: 'Family (2)' })).toBeInTheDocument();
    expect(screen.getByLabelText('Family by relation')).toHaveTextContent('Child · 1');
    await userEvent.click(screen.getByRole('button', { name: 'Open chart of Test Kid, Child' }));
    expect(onOpen).toHaveBeenCalledWith('k1');
    expect(screen.getByText('Deceased')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Unlink Test Mum' }));
    expect(onUnlink).not.toHaveBeenCalled();
    const dialog = screen.getByRole('dialog', { name: 'Unlink Test Mum?' });
    expect(dialog).toHaveTextContent('Test Mum stays a patient.');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Unlink' }));
    expect(onUnlink).toHaveBeenCalledTimes(1);
  });

  it('empty and error states say why and offer the next action', () => {
    const { rerender } = render(
      <FamilySectionView patientName="A" family={ok([])} online canLink canUnlink onOpen={jest.fn()} onAdd={jest.fn()} onUnlink={jest.fn()} />,
    );
    expect(screen.getByText(/No family linked/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Link family member' })).toBeInTheDocument();
    rerender(<FamilySectionView patientName="A" family={failed()} online canLink canUnlink onOpen={jest.fn()} onAdd={jest.fn()} onUnlink={jest.fn()} />);
    expect(screen.getByText("Family links didn't load. Try again.")).toBeInTheDocument();
  });

  it('link: search -> choose the person -> what they are to the patient -> ONE Link tap', async () => {
    const onLink = jest.fn(() => Promise.resolve());
    const useSearch = (q: string) => (q.length >= 3 ? ok([{ uuid: PATIENT_UUID, name: 'Asha Example' }, { uuid: 'k1', name: 'Test Kid', gender: 'F', age: 9, identifier: 'ID-k1' }, { uuid: 'x', name: 'Already Linked' }]) : tracked<Array<PersonLite>>());
    render(
      <LinkFamilySheet
        open
        onClose={jest.fn()}
        patientUuid={PATIENT_UUID}
        patientName="Asha Example"
        online
        types={ok([{ uuid: 't-parent', aIsToB: 'Parent', bIsToA: 'Child' }, { uuid: 't-sp', aIsToB: 'Spouse', bIsToA: 'Spouse' }])}
        linked={['x']}
        useSearch={useSearch}
        onLink={onLink}
      />,
    );
    await settle();
    await userEvent.type(screen.getByLabelText('Find the family member (name or ID)'), 'Test');
    const pick = await screen.findByRole('button', { name: 'Choose Test Kid' });
    expect(screen.queryByRole('button', { name: 'Choose Asha Example' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Choose Already Linked' })).not.toBeInTheDocument();
    await userEvent.click(pick);
    expect(screen.getByRole('button', { name: 'Link' })).toBeDisabled();
    await userEvent.click(screen.getByRole('radio', { name: 'Child' }));
    expect(screen.getByText('Test Kid will be shown as Asha Example’s child, from today.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Link' }));
    expect(onLink).toHaveBeenCalledTimes(1);
    expect(onLink).toHaveBeenCalledWith(expect.objectContaining({ uuid: 'k1' }), expect.objectContaining({ typeUuid: 't-parent', otherIs: 'B', label: 'Child' }), expect.stringMatching(/^[0-9a-f-]{36}$/));
  });
});

const draft = (sections: ChartDraft['sections']): ChartDraft => ({ source: 'llm', provider: 'medgemma', model: 'test', sections, suggestedDiagnoses: [], dropped: 0 });

describe('Care plan card (TASK-0029 items 3-4)', () => {
  const base = (over: Partial<React.ComponentProps<typeof CarePlanSectionView>> = {}) => {
    const props: React.ComponentProps<typeof CarePlanSectionView> = {
      carePlans: ok([{ uuid: 'cp', programUuid: 'onc', type: 'Oncology care plan', description: 'Adjuvant chemotherapy', goals: ['Complete 6 cycles'], start: '2026-11-01', active: true }]),
      orders: ok([{ uuid: 'o1', type: 'Test Order', name: 'Test-CBC', urgency: 'STAT', activated: '2026-12-05T10:00:00Z' }]),
      appointments: ok([{ uuid: 'a1', start: '2026-12-20T09:00:00Z', status: 'Scheduled', service: 'Oncology', providers: ['Dr Onc'], patient: { uuid: PATIENT_UUID, name: '' } }]),
      careTeam: ok({ pcp: { uuid: 'r', person: { uuid: 'd', name: 'Dr Primary' } }, proxy: null, specialists: [{ uuid: 's', person: { uuid: 'sp', name: 'Dr Special' } }] }),
      seen: ok([{ providerUuid: 'pv', name: 'Dr Seen', seenFor: ['Visit Note'], lastSeen: '2026-12-01T10:00:00Z', times: 1 }]),
      shown: 3,
      online: true,
      onAddPlan: jest.fn(),
      onSeeOrders: jest.fn(),
      onAddOrder: jest.fn(),
      onSeeVisits: jest.fn(),
      onBookVisit: jest.fn(),
      onSetRole: jest.fn(),
      ...over,
    };
    renderInApp(<CarePlanSectionView {...props} />);
    return props;
  };

  it('shows plans, upcoming orders and visits, proxy, PCP, specialists — each with Add where it is data', async () => {
    const p = base();
    const card = screen.getByRole('region', { name: 'Care plan' });
    for (const g of ['Care plans', 'Upcoming orders', 'Upcoming visits', 'Health care proxy', 'Primary care provider', 'Specialists and clinicians seen']) {
      expect(within(card).getByRole('group', { name: g })).toBeInTheDocument();
    }
    expect(card).toHaveTextContent('Adjuvant chemotherapy');
    expect(card).toHaveTextContent('Goals: Complete 6 cycles');
    expect(card).toHaveTextContent('Test-CBC');
    expect(within(card).getByText('Urgent')).toBeInTheDocument();
    expect(card).toHaveTextContent('Oncology');
    expect(card).toHaveTextContent('No health care proxy recorded.');
    expect(card).toHaveTextContent('Dr Primary');
    expect(card).toHaveTextContent('Dr Special');
    expect(card).toHaveTextContent('Dr Seen');
    await userEvent.click(screen.getByRole('button', { name: 'Add care plan' }));
    await userEvent.click(screen.getByRole('button', { name: 'Add order' }));
    await userEvent.click(screen.getByRole('button', { name: 'Book appointment' }));
    await userEvent.click(screen.getByRole('button', { name: 'Set health care proxy' }));
    await userEvent.click(screen.getByRole('button', { name: 'Change primary care provider' }));
    await userEvent.click(screen.getByRole('button', { name: 'Add specialist' }));
    expect(p.onAddPlan).toHaveBeenCalled();
    expect(p.onAddOrder).toHaveBeenCalled();
    expect(p.onBookVisit).toHaveBeenCalled();
    expect((p.onSetRole as jest.Mock).mock.calls.map((c) => c[0])).toEqual(['proxy', 'pcp', 'specialist']);
    expect(writes()).toEqual([]);
  });

  it('view only: no Add buttons; empty and error states have words', () => {
    base({ onAddPlan: undefined, onAddOrder: undefined, onBookVisit: undefined, onSetRole: undefined, carePlans: ok([]), orders: ok([]), appointments: failed() });
    expect(screen.queryByRole('button', { name: /^Add|^Book|^Set|^Change/ })).not.toBeInTheDocument();
    expect(screen.getByText('No care plan yet.')).toBeInTheDocument();
    expect(screen.getByText('No orders waiting to be done.')).toBeInTheDocument();
    expect(screen.getByText("Appointments didn't load. Try again.")).toBeInTheDocument();
  });

  it('Add care plan: type (e.g. oncology), start date today, plan, goals -> ONE Save tap', async () => {
    const onSave = jest.fn(() => Promise.resolve());
    render(<AddCarePlanSheet open onClose={jest.fn()} online types={ok([{ uuid: 'gen', name: 'General care plan' }, { uuid: 'onc', name: 'Oncology care plan' }])} onSave={onSave} />);
    await settle();
    expect(screen.getByLabelText('Start date')).toHaveValue(todayIso());
    expect(screen.getByRole('button', { name: 'Save care plan' })).toBeDisabled();
    await userEvent.click(screen.getByRole('radio', { name: 'Oncology care plan' }));
    await userEvent.type(screen.getByLabelText('Plan (what and why)'), 'Test chemo plan');
    await userEvent.type(screen.getByLabelText('Goal 1'), 'Test goal');
    await userEvent.click(screen.getByRole('button', { name: 'Save care plan' }));
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledWith({ programUuid: 'onc', date: todayIso(), description: 'Test chemo plan', goals: ['Test goal'] });
  });

  it('PCP / proxy / specialist: search, tap a name, ONE Save tap', async () => {
    const onSave = jest.fn(() => Promise.resolve());
    render(<CareRoleSheet open onClose={jest.fn()} role="pcp" current="Dr Old" online useSearch={(q) => (q.length >= 2 ? ok([{ personUuid: 'pp', name: 'Dr Test', sub: 'P1' }]) : tracked<Array<PersonPick>>())} onSave={onSave} />);
    expect(screen.getByText('Now: Dr Old. Saving replaces it.')).toBeInTheDocument();
    await settle();
    await userEvent.type(screen.getByLabelText('Search by name'), 'Dr');
    await userEvent.click(await screen.findByRole('button', { name: 'Choose Dr Test' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSave).toHaveBeenCalledWith({ personUuid: 'pp', name: 'Dr Test', sub: 'P1' }, expect.stringMatching(/^[0-9a-f-]{36}$/));
  });
});

describe('AI summary (TASK-0029 item 4): ai-gateway only, display only', () => {
  it('4 lines max from the draft sections', () => {
    expect(summaryLines(draft({ subjective: 'S.', objective: 'O.', assessment: 'A.', plan: 'P.', reasoning: 'R.' }))).toEqual(['S.', 'O.', 'A.', 'P.']);
    expect(summaryLines(draft({ subjective: 'S.', objective: '', assessment: 'A.', plan: 'P.', reasoning: 'R.' }))).toEqual(['S.', 'A.', 'P.', 'R.']);
  });

  it('labelled "AI summary · check before use"; one tap asks the gateway; nothing is written to the chart', async () => {
    const client: ChartingClient = {
      transcribe: jest.fn(),
      chartAssist: jest.fn(() => Promise.resolve(draft({ subjective: 'Known Test-asthma on Test-inhaler.', objective: 'Latest vitals normal.', assessment: 'Stable.', plan: 'Review in 4 weeks.' }))),
    };
    const facts = { conditions: ['Test-asthma'] };
    render(
      <ChartingClientContext.Provider value={client}>
        <AiSummary patientUuid={PATIENT_UUID} facts={facts} online />
      </ChartingClientContext.Provider>,
    );
    expect(screen.getByText('AI summary · check before use')).toBeInTheDocument();
    expect(client.chartAssist).not.toHaveBeenCalled(); // nothing leaves the phone until asked
    await userEvent.click(screen.getByRole('button', { name: 'Summarise with AI' }));
    expect(client.chartAssist).toHaveBeenCalledWith(AI_SUMMARY_WORDS, facts, expect.anything());
    const list = await screen.findByRole('list', { name: 'AI summary · check before use' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(4);
    expect(screen.getByText('From medgemma/test · not saved to the chart.')).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('engine off / unavailable / offline: plain words, no lines', async () => {
    const client: ChartingClient = { transcribe: jest.fn(), chartAssist: jest.fn(() => Promise.resolve({ ...draft(null), source: 'off' as const })) };
    const { rerender } = render(
      <ChartingClientContext.Provider value={client}>
        <AiSummary patientUuid={PATIENT_UUID} facts={{}} online />
      </ChartingClientContext.Provider>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Summarise with AI' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('AI is turned off on this server.');
    rerender(
      <ChartingClientContext.Provider value={client}>
        <AiSummary patientUuid="other" facts={{}} online={false} />
      </ChartingClientContext.Provider>,
    );
    expect(screen.getByRole('button', { name: 'Summarise with AI' })).toBeDisabled();
    expect(screen.getByText('Offline. Connect to summarise.')).toBeInTheDocument();
  });
});

const ep = (uuid: string, start: string, end?: string, title?: string): Episode => ({ uuid, start, end, open: !end, title });

describe('Episode of care (TASK-0029 item 2)', () => {
  const props = (over: Partial<React.ComponentProps<typeof EpisodeSheet>> = {}): React.ComponentProps<typeof EpisodeSheet> => ({
    open: true,
    onClose: jest.fn(),
    episodes: ok([]),
    online: true,
    canStart: true,
    canEnd: true,
    onStart: jest.fn(() => Promise.resolve()),
    onChangeStart: jest.fn(() => Promise.resolve()),
    onEnd: jest.fn(() => Promise.resolve()),
    ...over,
  });

  it('no episode: start date defaults to today, editable, not in the future; ONE Start tap', async () => {
    const p = props();
    render(<EpisodeSheet {...p} />);
    await settle();
    const date = screen.getByLabelText('Start date');
    expect(date).toHaveValue(todayIso());
    await userEvent.type(screen.getByLabelText('Name (optional)'), 'Test work-up');
    await userEvent.clear(date);
    await userEvent.type(date, '2026-12-01');
    await userEvent.click(screen.getByRole('button', { name: 'Start episode' }));
    expect(p.onStart).toHaveBeenCalledTimes(1);
    expect(p.onStart).toHaveBeenCalledWith({ date: '2026-12-01', title: 'Test work-up', replacing: undefined });
    expect(p.onEnd).not.toHaveBeenCalled();
  });

  it('open episode: change start date, end it, or end-and-start a new one; shows what is in it', async () => {
    const current = ep('e1', '2026-11-01', undefined, 'Test pregnancy');
    const p = props({ episodes: ok([current, ep('e0', '2026-01-01', '2026-02-01')]), groups: [{ episode: current, items: [{ uuid: 'n1', datetime: '2026-11-02T10:00:00Z', type: 'Visit Note' }] }] });
    render(<EpisodeSheet {...p} />);
    await settle();
    expect(screen.getByText('Test pregnancy')).toBeInTheDocument();
    expect(screen.getByText('In this episode (1)')).toBeInTheDocument();
    expect(screen.getByText('Past episodes')).toBeInTheDocument();
    const date = screen.getByLabelText('Start date');
    await userEvent.clear(date);
    await userEvent.type(date, '2026-10-28');
    await userEvent.click(screen.getByRole('button', { name: 'Save date' }));
    expect(p.onChangeStart).toHaveBeenCalledWith(current, '2026-10-28');
    await userEvent.click(screen.getByRole('button', { name: 'Start a new episode' }));
    await userEvent.click(screen.getByRole('button', { name: 'End current and start' }));
    // BUG-0017: the caller ends the replaced episode after its fresh re-check (startEpisodeChecked), not the sheet
    expect(p.onEnd).not.toHaveBeenCalled();
    expect(p.onStart).toHaveBeenCalledWith({ date: todayIso(), title: '', replacing: current });
  });

  it('a 400 from the server (overlapping dates) is explained', async () => {
    const p = props({ onStart: jest.fn(() => Promise.reject({ response: { status: 400 } })) });
    render(<EpisodeSheet {...p} />);
    await userEvent.click(screen.getByRole('button', { name: 'Start episode' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('they overlap another episode');
  });
});

describe('Notes grouped by episode (TASK-0029 item 6)', () => {
  const note = (uuid: string, datetime: string, text: string) => ({ uuid, datetime, text, author: 'Dr Test' });
  it('most recent episode first and expanded; others collapsed; tap to expand', async () => {
    renderInApp(
      <NotesListView
        patientUuid={PATIENT_UUID}
        patient={fakePatient}
        visit={ok(null)}
        allergies={ok([])}
        notes={ok([note('n1', '2026-12-03T10:00:00Z', 'Test note in open episode'), note('n2', '2026-10-05T10:00:00Z', 'Test old episode note'), note('n3', '2026-06-01T10:00:00Z', 'Test loose note')])}
        episodes={ok([ep('e2', '2026-12-01', undefined, 'Test chest pain'), ep('e1', '2026-10-01', '2026-10-20')])}
        episodeLinks={[]}
      />,
      `/patient/${PATIENT_UUID}/notes`,
    );
    const groups = within(screen.getByRole('list', { name: 'Notes by episode of care' }))
      .getAllByRole('button')
      .filter((b) => b.hasAttribute('aria-expanded'));
    expect(groups.map((b) => [b.querySelector('span span')?.textContent, b.getAttribute('aria-expanded')])).toEqual([
      ['Test chest pain', 'true'],
      ['Episode of care', 'false'],
      ['Not in an episode', 'false'],
    ]);
    expect(screen.getByText('Test note in open episode')).toBeInTheDocument();
    expect(screen.queryByText('Test old episode note')).not.toBeInTheDocument();
    await userEvent.click(groups[1]);
    expect(screen.getByText('Test old episode note')).toBeInTheDocument();
    await userEvent.click(groups[0]);
    expect(screen.queryByText('Test note in open episode')).not.toBeInTheDocument();
  });

  it('no episodes: the flat newest-first list as before', () => {
    renderInApp(
      <NotesListView patientUuid={PATIENT_UUID} patient={fakePatient} visit={ok(null)} allergies={ok([])} notes={ok([note('n1', '2026-12-03T10:00:00Z', 'Test flat note')])} episodes={ok([])} />,
      `/patient/${PATIENT_UUID}/notes`,
    );
    expect(screen.getByRole('list', { name: 'Recent notes' })).toHaveTextContent('Test flat note');
  });
});
