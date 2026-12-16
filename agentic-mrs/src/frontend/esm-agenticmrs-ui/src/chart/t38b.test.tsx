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
import { openmrsFetch, useConfig, usePatient, useSession } from '@openmrs/esm-framework';
import { SWRConfig } from 'swr';
import AppShell from '../shell/app-shell.component';
import { uiStore } from '../assistant/assistant-store';
import { changesAnswer, proposalDetail, useSuggestions } from '../assistant/assistant-sheet.component';
import { isWhatChangedQuestion, summarizeChanges } from '../assistant/chart-changes';
import { AssistantDepsContext, type AssistantDeps } from '../assistant/client';
import { type AssistAction, cleanAction } from '../assistant/contract';
import { buildObjectiveFacts, composeNoteText, recordDateTime } from '../resources/clinical-note.resource';
import { NoteComposeView, NotesListView } from '../screens/notes.component';
import { noteMoves, NoteMoveLine } from '../screens/move-note-sheet.component';
import { MedicinesView } from './medicines.component';
import { plainFrequency, plainInstruction, rxPrintHtml, rxShareText, toRxLines } from './patient-instructions.component';
import { displayUnit, formatValueDisplayUnit, spokenUnit, spokenValueUnit } from '../utils/units';
import { ok } from '../design-gallery/fixtures';
import { renderInApp } from '../test-utils/render';
import { testConfig } from '../test-utils/fixtures';

// TASK-0038 Lane B regression tests. Synthetic data only.
const P1 = '00000000-0000-4000-8000-000000000001';
const fetchMock = openmrsFetch as jest.Mock;
const patient = { name: [{ given: ['Asha'], family: 'Example' }], gender: 'female', birthDate: '1991-02-14', identifier: [{ value: 'TEST-000123' }] };
const allergies = ok([{ id: 'a', allergen: 'Penicillin', reactions: [], severity: 'severe' as const, highCriticality: true }]);

beforeEach(() => {
  uiStore.reset();
  fetchMock.mockReset();
  (useConfig as jest.Mock).mockReturnValue(testConfig());
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { display: 'admin' } });
  (usePatient as jest.Mock).mockReturnValue({ patient: { name: [{ given: ['Asha'], family: 'Example' }] }, isLoading: false, error: null });
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ routes: {} }) })) as unknown as typeof fetch;
});

describe('#12 lab units for display (stored unit untouched)', () => {
  it('10^3/uL -> ×10³/µL, uL -> µL, umol -> µmol; enzyme U/L and unknown units unchanged; words for screen readers', () => {
    expect(displayUnit('10^3/uL')).toBe('×10³/µL');
    expect(displayUnit('10*6/uL')).toBe('×10⁶/µL');
    expect(displayUnit('uL')).toBe('µL');
    expect(displayUnit('umol/L')).toBe('µmol/L');
    expect(displayUnit('U/L')).toBe('U/L');
    expect(displayUnit('mmol/L')).toBe('mmol/L');
    expect(displayUnit(undefined)).toBeUndefined();
    expect(formatValueDisplayUnit(261, '10^3/mL')).toBe('261 ×10³/mL');
    expect(spokenUnit('10^3/uL')).toBe('thousand per microlitre');
    expect(spokenUnit('mmol/L')).toBe('millimoles per litre');
    expect(spokenUnit('g/dL')).toBe('grams per decilitre');
    expect(spokenValueUnit('6.4', '10^3/uL')).toBe('6.4 thousand per microlitre');
    for (const u of ['10^3/uL', 'uL', '10^6/uL']) {
      expect(displayUnit(u)).not.toMatch(/10\^|uL/);
    }
  });
});

describe('#1 old chart facts start unticked, saved text has the year', () => {
  const vitals = {
    lastRecorded: '2026-01-13T04:40:00Z',
    latest: { pulse: { value: 72, unit: 'beats/min', effective: '2026-01-13T04:40:00Z' } },
  } as never;
  const labs = [{ id: 'hb', name: 'Haemoglobin', value: '9.1', unit: 'g/dL', interpretationCode: 'L', effective: '2025-09-02T10:00:00Z' }] as never;
  it('facts older than the windows are marked old; the date carries the year', () => {
    const facts = buildObjectiveFacts({
      vitals,
      labs,
      criticalCodes: ['HH', 'LL'],
      flagWord: (l) => (l === 'low' ? 'Low' : ''),
      when: recordDateTime,
      vitalsOldBefore: '2026-12-08T00:00:00Z',
      labsOldBefore: '2026-12-03T00:00:00Z',
    });
    expect(facts.map((f) => [f.id, f.old])).toEqual([
      ['vitals', true],
      ['lab-hb', true],
    ]);
    expect(composeNoteText({ assessment: 'x' }, facts)).toMatch(/2026 \d\d:\d\d/);
    expect(composeNoteText({ assessment: 'x' }, facts)).toMatch(/2 Sep 2025/);
    expect(recordDateTime('2026-12-09T10:00:00Z')).toMatch(/^9 Dec 2026 /);
  });
  it('compose: old facts unticked with "Old" + age; fresh facts ticked', async () => {
    renderInApp(
      <NoteComposeView
        patientUuid={P1}
        patient={patient}
        visit={ok({ uuid: 'v1', type: 'OPD visit', started: '2026-12-03T08:00:00Z' })}
        allergies={allergies}
        chartBasePath=""
        online
        onSave={jest.fn()}
        onSaveClinical={jest.fn()}
        facts={{
          data: [
            { id: 'vitals', kind: 'vitals', text: 'Vitals (13 Jan 2026 04:40): Pulse 72 bpm', at: '2026-01-13T04:40:00Z', old: true },
            { id: 'lab-k', kind: 'lab', text: 'Serum potassium 6.9 mmol/L (Critical high)', level: 'critical-high', at: new Date().toISOString() },
          ],
        }}
      />,
      `/patient/${P1}/notes/new`,
    );
    await waitFor(() => expect(screen.getByRole('checkbox', { name: /Vitals/ })).not.toBeChecked());
    expect(screen.getByRole('checkbox', { name: /Serum potassium/ })).toBeChecked();
    expect(screen.getByText('Old')).toBeInTheDocument();
    expect(screen.getByText(/months ago/)).toBeInTheDocument();
  });
});

describe('#18 note composer: caret in Subjective; no visit = usable at once, Save names the visit', () => {
  it('focus on arrival; with no visit no sheet covers the form and Save says "Start visit and save"', async () => {
    const onSaveClinical = jest.fn(() => Promise.resolve());
    renderInApp(
      <NoteComposeView
        patientUuid={P1}
        patient={patient}
        visit={ok(null)}
        allergies={allergies}
        chartBasePath=""
        online
        onSave={jest.fn()}
        onSaveClinical={onSaveClinical}
        facts={{ data: [] }}
        visitStart={{ visitTypes: ok([{ uuid: 'vt', name: 'Facility Visit' }]), defaultVisitTypeUuid: 'vt', locationName: 'Outpatient Clinic', onStart: jest.fn() }}
        startOnSave={{ visitTypeName: 'Facility Visit', locationName: 'Outpatient Clinic' }}
      />,
      `/patient/${P1}/notes/new`,
    );
    await waitFor(() => expect(screen.getByLabelText('Subjective')).toHaveFocus());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByText('Save starts a new Facility Visit at Outpatient Clinic and saves the note in it.')).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Subjective'), 'Cough');
    await userEvent.click(screen.getByRole('button', { name: 'Start visit and save' }));
    expect(onSaveClinical).toHaveBeenCalledTimes(1);
  });
});

describe('#16 note move history (behind the API)', () => {
  const episodes = [
    { uuid: 'e1', title: 'Diabetes care', start: '2026-11-01', open: false, end: '2026-12-01' },
    { uuid: 'e2', title: 'Pregnancy', start: '2026-12-01', open: true },
  ];
  it('voided link + new link at the same time = "Moved from X to Y"; no voided links = nothing', () => {
    const moves = noteMoves(
      [
        { uuid: 'l1', voided: true, dateVoided: '2026-12-05T10:00:00Z', voidedBy: { person: { display: 'Dr Test' } }, episode: { uuid: 'e1' }, encounter: { uuid: 'n1' } },
        { uuid: 'l2', voided: false, dateCreated: '2026-12-05T10:00:01Z', episode: { uuid: 'e2' }, encounter: { uuid: 'n1' } },
      ],
      episodes,
    );
    expect(moves.n1).toEqual([{ from: 'Diabetes care', to: 'Pregnancy', when: '2026-12-05T10:00:00Z', by: 'Dr Test' }]);
    expect(noteMoves([{ uuid: 'l2', voided: false, episode: { uuid: 'e2' }, encounter: { uuid: 'n1' } }], episodes)).toEqual({});
    render(<NoteMoveLine moves={moves.n1} />);
    expect(screen.getByTestId('note-move-line')).toHaveTextContent(/^Moved from Diabetes care to Pregnancy on 5 Dec 2026 by Dr Test$/);
  });
  it('no new link with the void (already in the target): "to" comes from the reason the phone sent, else the active link', () => {
    const voided = { uuid: 'l1', voided: true, dateVoided: '2026-12-05T10:00:00Z', episode: { uuid: 'e1' }, encounter: { uuid: 'n1' } };
    const active = { uuid: 'l2', voided: false, dateCreated: '2026-11-02T10:00:00Z', episode: { uuid: 'e2' }, encounter: { uuid: 'n1' } };
    expect(noteMoves([{ ...voided, voidReason: 'moved to Asthma review' }], episodes).n1[0].to).toBe('Asthma review');
    expect(noteMoves([{ ...voided, voidReason: 'unlinked' }, active], episodes).n1[0].to).toBe('Pregnancy');
    const out = noteMoves([{ ...voided, voidReason: 'Removed from episode' }], episodes).n1;
    expect(out[0]).toEqual({ from: 'Diabetes care', to: undefined, when: '2026-12-05T10:00:00Z', by: undefined });
    render(<NoteMoveLine moves={out} />);
    expect(screen.getByTestId('note-move-line')).toHaveTextContent(/^Taken out of Diabetes care on 5 Dec 2026$/);
  });
  it('NotesListView shows the move line on the moved note only', () => {
    renderInApp(
      <NotesListView
        patientUuid={P1}
        patient={patient}
        visit={ok(null)}
        allergies={allergies}
        notes={ok([
          { uuid: 'n1', datetime: '2026-12-03T08:40:00Z', text: 'Cough' },
          { uuid: 'n2', datetime: '2026-12-02T08:40:00Z', text: 'Fever' },
        ])}
        moves={{ n1: [{ from: 'Diabetes care', to: 'Pregnancy', when: '2026-12-05T10:00:00Z', by: 'Dr Test' }] }}
      />,
    );
    expect(screen.getAllByTestId('note-move-line')).toHaveLength(1);
    expect(screen.getByTestId('note-move-line')).toHaveTextContent('Moved from Diabetes care to Pregnancy on 5 Dec 2026 by Dr Test');
  });
  it('list without history shows no move line and no error', () => {
    renderInApp(
      <NotesListView patientUuid={P1} patient={patient} visit={ok(null)} allergies={allergies} notes={ok([{ uuid: 'n1', datetime: '2026-12-03T08:40:00Z', text: 'Cough' }])} moves={{}} />,
    );
    expect(screen.queryByTestId('note-move-line')).not.toBeInTheDocument();
  });
});

describe('#13 + #8 Medicines: grey empty line; one control line per active row', () => {
  it('no active medicines = a plain line (not an alert box); active row = Renew + ⋮ (Change dose, Stop)', async () => {
    const past = { uuid: 'm1', type: 'Drug Order', name: 'Test-drug A', past: true, ended: '2026-11-01T00:00:00Z', activated: '2026-10-01T00:00:00Z' };
    const { unmount } = renderInApp(<MedicinesView patientUuid={P1} medicines={ok([past]) as never} />);
    expect(screen.getByText('No active medicines.').tagName).toBe('P');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    unmount();
    const onChangeDose = jest.fn();
    renderInApp(
      <MedicinesView
        patientUuid={P1}
        medicines={ok([{ uuid: 'm2', type: 'Drug Order', name: 'Test-drug B', past: false, activated: '2026-12-01T00:00:00Z' }]) as never}
        onRenew={jest.fn()}
        onChangeDose={onChangeDose}
        onStop={jest.fn()}
      />,
    );
    const row = screen.getByRole('list', { name: 'Active medicines' });
    expect(within(row).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['Renew Test-drug B', 'Actions for Test-drug B']);
    await userEvent.click(within(row).getByRole('button', { name: 'Actions for Test-drug B' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Change dose of Test-drug B' }));
    expect(onChangeDose).toHaveBeenCalledWith(expect.objectContaining({ uuid: 'm2' }));
  });
});

describe('#15 plain take-home instructions (no AI, read-only)', () => {
  const acet = {
    uuid: 'o-acet',
    dateActivated: '2026-12-04T01:58:34Z',
    drug: { display: 'Acetaminophen 325 mg', strength: '325mg', dosageForm: { display: 'Tablet' } },
    dose: 650,
    doseUnits: { display: 'Milligram' },
    route: { display: 'Oral' },
    frequency: { display: 'Thrice daily' },
    duration: 30,
    durationUnits: { display: 'Days' },
    quantity: 30,
    quantityUnits: { display: 'Tablet' },
    asNeeded: false,
    orderer: { display: 'DR-1 - Test Doctor' },
  };
  it('A\'s order reads as the acceptance text; half tablets; no count when the strength does not divide; as needed', () => {
    expect(plainInstruction(acet)).toBe('Take 2 tablets (650 mg) by mouth, 3 times a day, for 30 days.');
    expect(plainInstruction({ ...acet, dose: 162.5 })).toBe('Take half a tablet (162.5 mg) by mouth, 3 times a day, for 30 days.');
    expect(plainInstruction({ ...acet, dose: 400 })).toBe('Take 400 mg by mouth, 3 times a day, for 30 days.');
    expect(plainInstruction({ ...acet, asNeeded: true, asNeededCondition: 'pain', duration: 1, durationUnits: { display: 'Weeks' } })).toBe(
      'Take 2 tablets (650 mg) by mouth, 3 times a day, for 1 week, only when needed for pain.',
    );
    expect(plainFrequency('Twice daily')).toBe('2 times a day');
    expect(plainFrequency('Every 8 hours')).toBe('every 8 hours');
    const lines = toRxLines([acet]);
    expect(lines[0]).toMatchObject({ name: 'Acetaminophen 325 mg', total: '30 tablets', prescriber: 'Test Doctor' });
  });
  it('print page and share text: allergies on top, values escaped', () => {
    const h = { patientName: 'Asha <Example>', date: '9 Dec 2026', allergies: ['Penicillin'], clinic: 'Outpatient Clinic' };
    const words = { title: 'Your medicines', allergies: 'Allergies', noAllergies: 'No allergies recorded', total: 'Total', prescriber: 'Prescribed by', keep: 'Keep this paper.', signature: 'Signature' };
    const html = rxPrintHtml(h, toRxLines([acet]), words);
    expect(html).toContain('Asha &lt;Example&gt;');
    expect(html).toContain('Allergies: Penicillin');
    expect(html).toContain('Take 2 tablets (650 mg) by mouth, 3 times a day, for 30 days.');
    expect(rxShareText(h, toRxLines([acet]), words)).toMatch(/^Your medicines - Asha <Example> \(Outpatient Clinic\)\n9 Dec 2026\nAllergies: Penicillin/);
  });
});

describe('#2 #6 #7 assistant (chart)', () => {
  function Chips({ uuid }: { uuid?: string }) {
    const s = useSuggestions(uuid ? { screen: 'summary', patientUuid: uuid } : { screen: 'today' });
    return (
      <ul>
        {s.map((x) => (
          <li key={x.label} data-open={x.open ?? ''} data-send={String(Boolean(x.send))}>
            {x.label}
          </li>
        ))}
      </ul>
    );
  }
  it('#2 no chip contains a number; "Record vitals" opens Vitals (no send)', () => {
    render(<Chips uuid={P1} />);
    const items = screen.getAllByRole('listitem');
    expect(items.filter((i) => /\d/.test(i.textContent ?? ''))).toHaveLength(0);
    const rv = screen.getByText('Record vitals');
    expect(rv).toHaveAttribute('data-open', `/patient/${P1}/vitals`);
    expect(rv).toHaveAttribute('data-send', 'false');
  });

  it('#6 recognises the question; counts since the previous visit; display date, links', () => {
    expect(isWhatChangedQuestion('What changed since the last visit?')).toBe(true);
    expect(isWhatChangedQuestion("what's new")).toBe(true);
    expect(isWhatChangedQuestion('kya badla')).toBe(true);
    expect(isWhatChangedQuestion('what changed in her potassium')).toBe(false);
    expect(isWhatChangedQuestion('record bp 120/80')).toBe(false);
    const c = summarizeChanges({
      since: '2026-12-03T08:00:00Z',
      byVisit: true,
      criticalCodes: ['HH'],
      results: [
        { id: 'r1', name: 'K', value: '6.9', effective: '2026-12-05T08:00:00Z', interpretationCode: 'HH' },
        { id: 'r2', name: 'Na', value: '140', effective: '2026-12-05T08:00:00Z', interpretationCode: 'N' },
        { id: 'r3', name: 'Hb', value: '12', effective: '2026-11-05T08:00:00Z' },
      ] as never,
      notes: [{ uuid: 'n1', datetime: '2026-12-04T08:00:00Z', text: 'x' }],
      orders: [{ uuid: 'o1', type: 'Drug Order', name: 'X', activated: '2026-12-04T01:00:00Z' }],
      medicines: [{ uuid: 'o1', type: 'Drug Order', name: 'X', activated: '2026-12-04T01:00:00Z', past: false }],
    });
    expect(c).toMatchObject({ results: { count: 2, flagged: 1 }, notes: { count: 1 }, orders: { count: 1 } });
    const t = (_k: string, d: string, o?: Record<string, unknown>) => d.replace(/\{\{(\w+)\}\}/g, (_m, k) => String(o?.[k] ?? ''));
    const msg = changesAnswer(c, P1, t);
    expect(msg.text).toBe('Since the last visit (3 Dec 2026): 2 new results (1 flagged), 1 note, 1 order.');
    expect(msg.text).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    expect(msg.links?.map((l) => l.to)).toEqual([`/patient/${P1}/results?new=1`, `/patient/${P1}/notes`, `/patient/${P1}/orders`]);
  });

  async function openSheet(deps: Partial<AssistantDeps>) {
    renderInApp(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <AssistantDepsContext.Provider value={deps}>
          <AppShell title="Screen" back={{ label: 'Back', to: '/patients' }}>
            x
          </AppShell>
        </AssistantDepsContext.Provider>
      </SWRConfig>,
      `/patient/${P1}/summary`,
    );
    act(() => uiStore.openAssistant());
    const dialog = await screen.findByRole('dialog', { name: 'Assistant' });
    await act(() => new Promise((r) => setTimeout(r, 60)));
    return dialog;
  }

  it('#6 in a chart the question is answered on the phone: 0 AI calls, 0 writes, links', async () => {
    fetchMock.mockResolvedValue({ data: { results: [], entry: [], total: 0, totalCount: 0 } });
    const assist = jest.fn();
    const dialog = await openSheet({ client: { kind: 'gateway', status: jest.fn(async () => ({ mode: 'local', features: { assistant: true } })), assist } as never, fallback: null });
    await waitFor(() => expect(fetchMock.mock.calls.some(([u]) => String(u).includes('/visit?'))).toBe(true));
    await act(() => new Promise((r) => setTimeout(r, 50)));
    await userEvent.type(within(dialog).getByLabelText('Ask the assistant'), 'What changed since the last visit?{Enter}');
    expect(await within(dialog).findByText(/new results/)).toBeInTheDocument();
    expect(assist).not.toHaveBeenCalled();
    expect(within(dialog).getByRole('button', { name: 'New results' })).toBeInTheDocument();
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method && init.method !== 'GET')).toHaveLength(0);
  });

  it('#7 proposal card: "Opens for review", dosing line, allergy chip; every tool has a button label (BUG-0036)', async () => {
    const renew = cleanAction({ tool: 'change_medication', args: { name: 'Amoxicillin 500mg', change: 'renew', orderUuid: '7d348168-d91c-4d6e-9779-d4da26ddfd60' }, confirm: 'one_tap' }, 2) as AssistAction;
    const meds = [
      {
        uuid: '7d348168-d91c-4d6e-9779-d4da26ddfd60',
        type: 'Drug Order',
        name: 'Amoxicillin 500mg',
        past: false,
        dosing: { dose: 500, doseUnits: { uuid: 'u', display: 'Milligram', short: 'mg' }, route: { uuid: 'r', display: 'Oral' }, frequency: { uuid: 'f', display: 'Thrice daily' }, duration: 30, durationUnits: { uuid: 'd', display: 'Days' } },
      },
    ];
    expect(proposalDetail(renew, meds as never)).toEqual({ line: '500 mg · oral · thrice daily · 30 days' });
    const dose = cleanAction({ tool: 'change_medication', args: { name: 'Amoxicillin 500mg', change: 'change_dose', dose: 250, doseUnit: 'mg', frequency: 'twice daily' }, confirm: 'one_tap' }, 2) as AssistAction;
    expect(proposalDetail(dose, meds as never)).toEqual({ line: '500 mg · oral · thrice daily · 30 days', next: '250 mg · twice daily' });
    const order = cleanAction({ tool: 'draft_order', args: { kind: 'drug', name: 'Ibuprofen', dose: 400, doseUnit: 'mg', route: 'oral', frequency: 'thrice daily', duration: 5, durationUnit: 'days' }, confirm: 'one_tap' }, 2) as AssistAction;
    expect(proposalDetail(order, [])).toEqual({ line: '400 mg · oral · thrice daily · 5 days' });

    const actions = [
      { id: 'a1', tool: 'draft_order', args: { kind: 'drug', name: 'Ibuprofen', dose: 400, doseUnit: 'mg', route: 'oral', frequency: 'thrice daily', duration: 5, durationUnit: 'days', patientUuid: P1 }, confirm: 'one_tap' },
      { id: 'a2', tool: 'add_to_queue', args: { patientUuid: P1 }, confirm: 'one_tap' },
      { id: 'a3', tool: 'start_visit', args: { patientUuid: P1 }, confirm: 'one_tap' },
      { id: 'a4', tool: 'end_visit', args: { patientUuid: P1 }, confirm: 'one_tap' },
    ];
    fetchMock.mockResolvedValue({ data: { results: [], entry: [], total: 0 } });
    const assist = jest.fn(async () => ({ contractVersion: 2, source: 'llm', reply: 'Ready.', actions }));
    (useConfig as jest.Mock).mockReturnValue(testConfig());
    const dialog = await openSheet({ client: { kind: 'gateway', status: jest.fn(async () => ({ mode: 'local', features: { assistant: true } })), assist } as never, fallback: null });
    await userEvent.type(within(dialog).getByLabelText('Ask the assistant'), 'order ibuprofen{Enter}');
    const tiers = await within(dialog).findAllByText('Opens for review');
    expect(tiers).toHaveLength(4);
    const card = tiers[0].closest('[data-tier]') as HTMLElement;
    expect(within(card).getByTestId('assistant-action-detail')).toHaveTextContent('400 mg · oral · thrice daily · 5 days');
    expect(within(dialog).queryByText(/Runs when you tap/)).not.toBeInTheDocument();
    for (const label of ['Open Add to queue', 'Open Start visit', 'Open End visit']) {
      expect(within(dialog).getByRole('button', { name: label })).toBeInTheDocument();
    }
    for (const b of within(dialog).getAllByRole('button')) {
      expect((b.getAttribute('aria-label') ?? b.textContent ?? '').trim()).not.toBe('');
    }
  });
});
