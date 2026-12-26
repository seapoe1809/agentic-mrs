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
import { SWRConfig } from 'swr';
import { openmrsFetch, useConfig, usePatient, useSession } from '@openmrs/esm-framework';
import AppShell from './shell/app-shell.component';
import { uiStore } from './assistant/assistant-store';
import { AssistantDepsContext } from './assistant/client';
import type { AssistResponse } from './assistant/contract';
import { OrdersView, ResultsView } from './chart/chart-lists.component';
import { ConsultView } from './screens/consult.component';
import { NoteComposeView, NotesListView } from './screens/notes.component';
import { VitalsView } from './screens/vitals.component';
import { mapConsult } from './resources/consult.resource';
import type { VitalsConceptConfig } from './config-schema';
import type { AllergyItem } from './resources/patient-summary.resource';
import type { TrackedResult } from './resources/use-tracked-swr';
import { testConfig, tracked } from './test-utils/fixtures';
import { renderInApp } from './test-utils/render';

// TASK-0089 H1 / H5 on the screens outside ordering: notes, vitals, consult, orders, results and the assistant's
// medicine cards use the shared allergy chip. Display only: no button goes off. Synthetic data only.

const fetchMock = openmrsFetch as jest.Mock;
const P = '00000000-0000-4000-8000-000000000089';
const P2 = '00000000-0000-4000-8000-000000000090';
const PATIENT = { id: P, name: [{ given: ['Zzsc'], family: 'Example' }], gender: 'female', birthDate: '1990-01-01', identifier: [{ value: 'TEST-89', use: 'official' }] };
const allergy = (allergen: string, severity: AllergyItem['severity'] = 'moderate'): AllergyItem => ({ id: allergen, allergen, severity, highCriticality: false, reactions: [] });
type Allergies = TrackedResult<Array<AllergyItem>>;
const refused = (status: number) => Object.assign(new Error(String(status)), { response: { status } });

let recorded: string;
beforeEach(() => {
  uiStore.reset();
  recorded = 'Unknown';
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url: string) => ({ data: String(url).includes('allergyStatus') ? { allergyStatus: recorded } : { results: [] } }));
  (useConfig as jest.Mock).mockReturnValue(testConfig());
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { uuid: 'u-doc', display: 'doctor' }, currentProvider: { uuid: 'prov-doc' } });
  (usePatient as jest.Mock).mockReturnValue({ patient: PATIENT, isLoading: false, error: null });
});
const fresh = (ui: React.ReactElement) => <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{ui}</SWRConfig>;
const asked = (part: string) => fetchMock.mock.calls.filter(([u]) => String(u).includes(part)).length;

// ------------------------------------------------------------------------------------------------- the screens

const visit = tracked({ data: { uuid: 'v-1', type: 'OPD visit' } });
const listProps = { patientUuid: P, patient: PATIENT, chartBasePath: '' };
const consult = mapConsult({
  uuid: 'c-1',
  status: 'REQUESTED',
  urgency: 'ROUTINE',
  question: 'Dose for renal function?',
  patient: { uuid: P, display: 'TEST-89 - Zzsc Example' },
  allowedActions: ['accept', 'decline', 'answer'],
  dateRequested: '2026-12-25T03:00:00.000+0000',
} as never);
const vitals = (allergies: Allergies, onSave = jest.fn(async () => undefined)) => (
  <VitalsView
    patientUuid={P}
    patient={PATIENT}
    visit={visit as never}
    allergies={allergies}
    latest={tracked({ data: { latest: {}, history: {} } })}
    ranges={tracked({
      data: { 'c-pulse': { concept: 'c-pulse', units: 'bpm', lowNormal: 10, hiNormal: 20, lowCritical: 5, hiCritical: 30, lowAbsolute: 0, hiAbsolute: 50, allowDecimal: false } },
    })}
    concepts={{ pulse: 'c-pulse', temperature: 'c-temp', systolicBloodPressure: 'c-sys', diastolicBloodPressure: 'c-dia', respiratoryRate: 'c-rr', oxygenSaturation: 'c-spo2', weight: 'c-wt', height: 'c-ht', bmi: 'c-bmi' } as VitalsConceptConfig}
    unitLabels={{}}
    chartBasePath=""
    online
    onSave={onSave}
  />
);
const act0 = jest.fn(async () => undefined);
const SCREENS: Array<[string, (a: Allergies) => React.ReactElement]> = [
  ['notes list', (a) => <NotesListView patientUuid={P} patient={PATIENT} visit={visit as never} allergies={a} notes={tracked({ data: [] })} />],
  ['write note', (a) => <NoteComposeView patientUuid={P} patient={PATIENT} visit={visit as never} allergies={a} chartBasePath="" online onSave={act0} />],
  ['vitals', (a) => vitals(a)],
  [
    'consult',
    (a) => (
      <ConsultView
        item={tracked({ data: consult })}
        patient={PATIENT as never}
        allergies={a}
        online
        onAccept={act0}
        onDecline={act0}
        onWriteAnswer={act0}
        onClose={act0}
        onWithdraw={act0}
        onOpenNotes={act0}
        onDone={act0}
      />
    ),
  ],
  ['orders', (a) => <OrdersView {...listProps} allergies={a} dashboard="orders" orders={tracked({ data: [] })} />],
  ['results', (a) => <ResultsView {...listProps} allergies={a} dashboard="results" criticalCodes={['HH']} results={tracked({ data: [] }) as never} />],
];

describe.each(SCREENS)('H1 / H5 allergies in the patient header: %s', (_name, ui) => {
  const header = () => within(screen.getByTestId('patient-banner-compact'));
  const show = (a: Allergies) => renderInApp(fresh(ui(a)), `/patient/${P}/summary`);

  it('loading, failed, no access: said in words, one chip, never "no allergies"', () => {
    const cases: Array<[Allergies, string]> = [
      [tracked({ data: undefined }), 'Loading allergies…'],
      [tracked({ error: refused(500) }), "Allergies didn't load"],
      [tracked({ error: refused(403) }), 'Allergies not shown for your role'],
    ];
    for (const [state, words] of cases) {
      const { unmount } = show(state);
      expect(header().getAllByText(/allerg/i)).toHaveLength(1);
      expect(header().getByText(words)).toBeInTheDocument();
      expect(screen.queryByText('No known allergies')).not.toBeInTheDocument();
      unmount();
    }
    expect(asked('allergyStatus')).toBe(0);
  });

  it('an empty list is "not recorded" unless the server says there are none', async () => {
    const { unmount } = show(tracked({ data: [] }));
    expect(await header().findByText('Allergies not recorded')).toBeInTheDocument();
    expect(asked('allergyStatus')).toBe(1);
    unmount();
    recorded = 'No known allergies';
    show(tracked({ data: [] }));
    expect(await header().findByText('No known allergies')).toBeInTheDocument();
  });

  it('a severe allergy does not hide the others: named, or counted as "+N more"', () => {
    const { unmount } = show(tracked({ data: [allergy('Latex'), allergy('Peanut', 'severe')] }));
    expect(header().getByText('Allergies: Peanut (severe), Latex')).toBeInTheDocument();
    unmount();
    show(tracked({ data: [allergy('Peanut', 'severe'), ...[1, 2, 3, 4].map((n) => allergy(`Moderate allergen ${n}`))] }));
    expect(header().getByText('Allergies: Peanut (severe), Moderate allergen 1 +3 more')).toBeInTheDocument();
    expect(asked('allergyStatus')).toBe(0);
  });
});

describe('H1 is display only (owner decision 2)', () => {
  const failed = tracked({ error: refused(500) }) as Allergies;
  it('allergies not loaded: vitals save in one tap, a note saves, a consult can be accepted', async () => {
    const onVitals = jest.fn(async () => undefined);
    const a = renderInApp(fresh(vitals(failed, onVitals)));
    await userEvent.type(screen.getByLabelText('Pulse, bpm'), '15');
    await userEvent.click(screen.getByRole('button', { name: 'Save vitals' }));
    expect(onVitals).toHaveBeenCalledWith({ pulse: 15 });
    a.unmount();
    const b = renderInApp(fresh(SCREENS[1][1](failed)));
    await userEvent.type(screen.getByLabelText('Note'), 'Chest clear.');
    expect(screen.getByRole('button', { name: 'Save note' })).toBeEnabled();
    b.unmount();
    renderInApp(fresh(SCREENS[3][1](failed)));
    expect(screen.getByRole('button', { name: 'Accept' })).toBeEnabled();
  });
});

// ------------------------------------------------------------------------------------------------- assistant

describe('H1 / H5 on the assistant medicine card', () => {
  const reply = { source: 'llm', reply: 'Drafted.', actions: [{ tool: 'draft_order', args: { kind: 'drug', name: 'Ibuprofen' }, summary: 'Order: Ibuprofen', confirm: 'review' }] } as unknown as AssistResponse;
  const entry = (name: string, severity: string) => ({ resource: { resourceType: 'AllergyIntolerance', id: name, code: { text: name }, reaction: [{ severity, manifestation: [] }] } });
  async function card(list: () => Promise<unknown>) {
    fetchMock.mockImplementation(async (url: string) => {
      const u = String(url);
      return u.includes('AllergyIntolerance') ? list() : { data: u.includes('allergyStatus') ? { allergyStatus: recorded } : { results: [] } };
    });
    const client = { kind: 'gateway' as const, status: jest.fn(async () => ({ mode: 'local', features: { assistant: true } })), assist: jest.fn(async () => reply) };
    const view = renderInApp(
      fresh(
        <AssistantDepsContext.Provider value={{ client } as never}>
          <AppShell title="Screen">x</AppShell>
        </AssistantDepsContext.Provider>,
      ),
      `/patient/${P}/summary`,
    );
    act(() => uiStore.openAssistant());
    const dialog = await screen.findByRole('dialog', { name: 'Assistant' });
    await act(() => new Promise((r) => setTimeout(r, 60))); // the sheet takes the focus 30 ms after it opens
    await userEvent.type(within(dialog).getByLabelText('Ask the assistant'), 'order ibuprofen{Enter}');
    return { view, card: await within(dialog).findByRole('group', { name: 'Order: Ibuprofen' }) };
  }

  it('failed and not recorded are said on the card, and its button still works', async () => {
    const a = await card(async () => {
      throw refused(500);
    });
    expect(await within(a.card).findByText("Allergies didn't load")).toBeInTheDocument();
    expect(within(a.card).getAllByRole('button').every((b) => !(b as HTMLButtonElement).disabled)).toBe(true);
    a.view.unmount();
    uiStore.reset();
    const b = await card(async () => ({ data: { entry: [] } }));
    expect(await within(b.card).findByText('Allergies not recorded')).toBeInTheDocument();
  });

  it('every allergy is named (the sheet covers the patient header), from one request', async () => {
    const names = ['Moderate allergen 1', 'Moderate allergen 2', 'Moderate allergen 3'];
    const { card: c } = await card(async () => ({ data: { entry: [...names.map((n) => entry(n, 'moderate')), entry('Peanut', 'severe')] } }));
    expect(await within(c).findByText(`Allergies: Peanut (severe), ${names.join(', ')}`)).toBeInTheDocument();
    expect(within(c).getAllByText(/allerg/i)).toHaveLength(1);
    expect(asked('AllergyIntolerance')).toBe(1);
  });

  it("a card for another patient never shows this chart's allergies", async () => {
    const { card: c } = await card(async () => ({ data: { entry: [entry('Peanut', 'severe')] } }));
    expect(await within(c).findByText('Allergies: Peanut (severe)')).toBeInTheDocument();
    act(() => {
      const said = uiStore.get().messages;
      uiStore.clearConversation();
      said.forEach(({ id: _id, ...m }) => uiStore.addMessage({ ...m, patientUuid: P2 }));
    });
    await waitFor(() => expect(screen.getByText('This was for another screen or patient.')).toBeInTheDocument());
    expect(within(screen.getByRole('group', { name: 'Order: Ibuprofen' })).queryByText(/allerg/i)).not.toBeInTheDocument();
  });
});

// ------------------------------------------------------------------------------------------------- vitals focus

describe('vitals: the delayed focus after "Check again" and "Record"', () => {
  const none = tracked({ data: [allergy('Dust')] }) as Allergies;
  const wait = (ms: number) => act(() => new Promise((r) => setTimeout(r, ms)));
  async function checkAgain() {
    const view = renderInApp(fresh(vitals(none)));
    await userEvent.type(screen.getByLabelText('Pulse, bpm'), '35');
    await userEvent.click(screen.getByRole('button', { name: 'Save vitals' }));
    await userEvent.click(screen.getByRole('button', { name: 'Check again' }));
    return view;
  }

  it('goes to the value to check', async () => {
    await checkAgain();
    await waitFor(() => expect(screen.getByLabelText('Pulse, bpm')).toHaveFocus());
  });

  it('never leaves a field the user has chosen meanwhile', async () => {
    await checkAgain();
    act(() => screen.getByLabelText('Temperature').focus());
    await wait(120);
    expect(screen.getByLabelText('Temperature')).toHaveFocus();
  });

  it('is dropped when the screen goes: the next vitals screen keeps its own focus', async () => {
    const { unmount } = await checkAgain();
    unmount();
    renderInApp(fresh(vitals(none)));
    await wait(120);
    expect(screen.getByLabelText('Pulse, bpm')).not.toHaveFocus();
  });

  it('"Record" opens the section and goes to its first field, but not after another field was chosen', async () => {
    renderInApp(fresh(vitals(none)));
    const record = screen.getAllByRole('button', { name: /^Record / })[0];
    await userEvent.click(record);
    await waitFor(() => expect(document.activeElement?.tagName).toBe('INPUT'));
    act(() => {
      record.focus();
      record.click();
      screen.getByLabelText('Temperature').focus();
    });
    await wait(20);
    expect(screen.getByLabelText('Temperature')).toHaveFocus();
  });
});
