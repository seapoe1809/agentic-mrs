/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// TASK-0018 criteria 3 + 4: "no write without confirm" for EVERY write tool the assistant can propose (CLAUDE.md rule 3,
// ADR 0006 contract v2, BUG-0037). Two table-driven stages, each keyed by tool name, and each fails when a tool is added
// to contract.WRITE_TOOLS without an entry here:
//   A. the assistant sheet: the card renders with 0 POST/PUT/PATCH/DELETE; dismissing it (closing the sheet) writes
//      nothing; the human tap only navigates to the form/sheet with the draft in route state (still 0 writes);
//   B. the form/sheet the card opens, prefilled with that draft: 0 writes on open; Cancel / Back / Keep writes nothing;
//      only the form's own Save / Sign / Send / Start tap calls its write handler, exactly once, with the drafted values.
// Synthetic data only.
import React from 'react';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { openmrsFetch, useConfig, usePatient, useSession } from '@openmrs/esm-framework';
import AppShell from '../shell/app-shell.component';
import { uiStore } from './assistant-store';
import { AssistantDepsContext, type AssistantClient } from './client';
import { type ToolName, WRITE_TOOLS, parseAssistResponse, tierFor } from './contract';
import type { AssistantDraftState } from './executors';
import { VitalsView } from '../screens/vitals.component';
import type { VitalsConceptConfig } from '../config-schema';
import { NoteComposeView } from '../screens/notes.component';
import { NewOrderView, type NewOrderViewProps } from '../chart/order-new.component';
import { AllergiesView } from '../chart/allergies-problems.component';
import { MedicinesView } from '../chart/medicines.component';
import { GiveVaccinesSheet, type GiveItem } from '../chart/immunizations.component';
import { EpisodeSheet } from '../patient-summary/episode-sheet.component';
import { EndVisitSheet, StartVisitSheet } from '../components/visit-sheets.component';
import { AddToQueueSheet, QueueView } from '../queue/queue.component';
import { SendToQueueSheet } from '../queue/send-to-queue.component';
import { BookAppointmentSheet, PatientAppointmentsView } from '../appointments/appointments.component';
import { ThreadView } from '../messages/messages.component';
import { type ExistingOrder, type OrderEntryConfig, mapExistingOrder } from '../resources/orders.resource';
import { splitMedicines } from '../resources/medicines-history.resource';
import { cielUuid } from '../resources/immunizations.resource';
import { ok } from '../design-gallery/fixtures';
import { fixtureAppointments, fixtureQueueEntries, fixtureQueues } from '../design-gallery/wire-gallery';
import { setOnline, testConfig } from '../test-utils/fixtures';
import { renderInApp } from '../test-utils/render';

const P1 = '00000000-0000-4000-8000-000000000001';
const ORDER = '00000000-0000-4000-8000-0000000000a1';
const NOW = new Date('2026-12-03T10:00:00Z');
const fetchMock = openmrsFetch as jest.Mock;

/**
 * Every request that could change data: any non-GET through openmrsFetch or window.fetch. The appointments module's
 * search is a POST that only reads, so it is not a write.
 */
function writes() {
  const isWrite = ([u, o]: [unknown, { method?: string } | undefined]) =>
    (o?.method ?? 'GET').toUpperCase() !== 'GET' && !String(u).endsWith('/appointments/search');
  const viaFetch = ((global.fetch as unknown as jest.Mock).mock?.calls ?? []) as Array<[unknown, { method?: string } | undefined]>;
  return [...(fetchMock.mock.calls as Array<[unknown, { method?: string } | undefined]>), ...viaFetch].filter(isWrite);
}

beforeEach(() => {
  uiStore.reset();
  setOnline(true);
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({ data: { results: [] } });
  (useConfig as jest.Mock).mockReturnValue(testConfig());
  (useSession as jest.Mock).mockReturnValue({
    authenticated: true,
    user: { uuid: 'u1', display: 'admin', person: { display: 'Nurse Sample' } },
    sessionLocation: { uuid: 'loc-a', display: 'OPD Block A' },
  });
  (usePatient as jest.Mock).mockReturnValue({ patient: { name: [{ given: ['Asha'], family: 'Example' }] }, isLoading: false, error: null });
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ routes: {} }) })) as unknown as typeof fetch;
});

// ======================= A. the card in the assistant sheet =======================

type Draft = NonNullable<AssistantDraftState['assistantDraft']>;
interface SheetCase {
  /** Raw gateway action (v2 wire shape); the client parses it like the real gateway client does. */
  args: Record<string, unknown>;
  /** The card's button (the only explicit human tap). */
  button: string;
  /** Where the tap goes, and the draft it carries to that form (undefined = none). */
  to: string;
  draft?: Draft;
}

const chart = (screen: string) => `/patient/${P1}/${screen}`;

/** One row per write tool, keyed by tool name. A new write tool without a row fails the coverage test below. */
const SHEET_CASES: Record<string, Array<SheetCase>> = {
  record_vitals: [
    { args: { patientUuid: P1, values: { systolic: 130, diastolic: 85 } }, button: 'Review vitals', to: chart('vitals'), draft: { vitals: { systolic: 130, diastolic: 85 } } },
  ],
  draft_note: [{ args: { patientUuid: P1, text: 'Cough 3 days.' }, button: 'Review note', to: chart('notes/new'), draft: { note: 'Cough 3 days.' } }],
  draft_clinical_note: [
    { args: { patientUuid: P1, subjective: 'Cough', plan: 'Review in 1 week' }, button: 'Review note', to: chart('notes/new'), draft: { clinicalNote: { subjective: 'Cough', plan: 'Review in 1 week' } } },
  ],
  draft_order: [
    {
      args: { patientUuid: P1, kind: 'lab', name: 'Complete blood count', urgency: 'stat' },
      button: 'Review order to sign',
      to: chart('orders/new'),
      draft: { order: { kind: 'lab', name: 'Complete blood count', urgency: 'stat' } },
    },
  ],
  change_medication: [
    {
      args: { patientUuid: P1, name: 'Metformin', change: 'change_dose', dose: 1000, doseUnit: 'mg', orderUuid: ORDER },
      button: 'Review order to sign',
      to: `${chart('orders/new')}?change=${ORDER}`,
      draft: { medChange: { name: 'Metformin', change: 'change_dose', dose: 1000, doseUnit: 'mg' } },
    },
    {
      args: { patientUuid: P1, name: 'Metformin', change: 'stop', orderUuid: ORDER },
      button: 'Open medicines to stop',
      to: chart('medicines'),
      draft: { medChange: { name: 'Metformin', change: 'stop', orderUuid: ORDER } },
    },
  ],
  add_allergy: [
    { args: { patientUuid: P1, allergen: 'Penicillins', reaction: 'Rash', severity: 'severe' }, button: 'Open allergies to add', to: chart('allergies'), draft: { allergy: { allergen: 'Penicillins', reaction: 'Rash', severity: 'severe' } } },
  ],
  start_episode: [{ args: { patientUuid: P1, name: 'Antenatal care' }, button: 'Open episodes', to: chart('summary'), draft: { episode: { action: 'start', name: 'Antenatal care' } } }],
  end_episode: [{ args: { patientUuid: P1 }, button: 'Open episodes', to: chart('summary'), draft: { episode: { action: 'end' } } }],
  start_visit: [{ args: { patientUuid: P1 }, button: 'Open Start visit', to: chart('summary'), draft: { sheet: 'startVisit' } }],
  end_visit: [{ args: { patientUuid: P1 }, button: 'Open End visit', to: chart('summary'), draft: { sheet: 'endVisit' } }],
  add_to_queue: [
    { args: { patientUuid: P1, queue: 'Consultation', priority: 'urgent' }, button: 'Open Add to queue', to: chart('summary'), draft: { sheet: 'addToQueue', queueAdd: { queue: 'Consultation', priority: 'urgent' } } },
  ],
  check_in_appointment: [{ args: { patientUuid: P1 }, button: 'Open appointments', to: chart('appointments') }],
  book_appointment: [{ args: { patientUuid: P1, date: '2027-03-10', time: '09:00' }, button: 'Open Book appointment', to: chart('summary'), draft: { booking: { date: '2027-03-10', time: '09:00' } } }],
  queue_transition: [
    { args: { patientUuid: P1, action: 'send', queue: 'Consultation', priority: 'urgent' }, button: 'Open Send to…', to: chart('summary'), draft: { sendTo: { queue: 'Consultation', priority: 'urgent' } } },
    { args: { patientUuid: P1, action: 'call' }, button: 'Open the queue', to: '/queue' },
    { args: { patientUuid: P1, action: 'done' }, button: 'Open the queue', to: '/queue' },
  ],
  add_immunization: [
    { args: { patientUuid: P1, vaccines: [{ name: 'BCG' }], date: '2026-12-01' }, button: 'Open Give vaccines', to: chart('immunizations'), draft: { immunization: { vaccines: [{ name: 'BCG' }], date: '2026-12-01' } } },
  ],
  send_message: [{ args: { to: 'Test Doctor-One', text: 'Bed 4 BP 180/110' }, button: 'Review message to send', to: '/messages', draft: { message: { to: 'Test Doctor-One', text: 'Bed 4 BP 180/110' } } }],
};

function StateProbe() {
  const loc = useLocation();
  return <output data-testid="route-state">{JSON.stringify(loc.state ?? null)}</output>;
}

function LocationProbe() {
  const { pathname, search } = useLocation();
  return <output data-testid="where">{`${pathname}${search}`}</output>;
}

async function openSheetWith(tool: ToolName, args: Record<string, unknown>, confirm: 'one_tap' | 'review') {
  const raw = { contractVersion: 2, source: 'llm', reply: 'Here is a draft.', actions: [{ id: 'a1', tool, args, confirm, summary: `Proposal: ${tool}` }] };
  const client: AssistantClient = {
    kind: 'gateway',
    status: jest.fn(async () => ({ mode: 'local', features: { assistant: true } })),
    assist: jest.fn(async () => parseAssistResponse(raw)),
  } as unknown as AssistantClient;
  render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <MemoryRouter initialEntries={[`/patient/${P1}/summary`]}>
        <AssistantDepsContext.Provider value={{ client, fallback: null }}>
          <AppShell title="Screen" back={{ label: 'Back', to: '/patients' }}>
            x
          </AppShell>
        </AssistantDepsContext.Provider>
        <LocationProbe />
        <StateProbe />
      </MemoryRouter>
    </SWRConfig>,
  );
  act(() => uiStore.openAssistant());
  const dialog = await screen.findByRole('dialog', { name: 'Assistant' });
  await act(() => new Promise((r) => setTimeout(r, 60)));
  await userEvent.type(within(dialog).getByLabelText('Ask the assistant'), 'do it{Enter}');
  return client;
}

const sheetRows = Object.entries(SHEET_CASES).flatMap(([tool, rows]) =>
  rows.flatMap((c, i) => (['one_tap', 'review'] as const).map((confirm) => [`${tool}${rows.length > 1 ? ` #${i + 1}` : ''} (${confirm})`, tool as ToolName, c, confirm] as const)),
);

describe('A. assistant card: rendered and dismissed with 0 writes; the tap only opens the form', () => {
  it('covers every write tool in contract.WRITE_TOOLS (add a row here when you add a write tool)', () => {
    expect(Object.keys(SHEET_CASES).sort()).toEqual([...WRITE_TOOLS].sort());
  });

  it('fallback card words (no server summary) never say Save or Confirm & save', () => {
    for (const [tool, rows] of Object.entries(SHEET_CASES)) {
      for (const c of rows) {
        for (const confirm of ['one_tap', 'review']) {
          const res = parseAssistResponse({ contractVersion: 2, source: 'llm', reply: '', actions: [{ id: 'a1', tool, args: c.args, confirm }] });
          expect(res.actions).toHaveLength(1);
          expect(res.actions[0].summary).not.toMatch(/^Save\b|Confirm & save/i);
        }
      }
    }
  });

  it.each(sheetRows)('%s', async (_name, tool, c, confirm) => {
    const client = await openSheetWith(tool, c.args, confirm);
    expect(client.assist).toHaveBeenCalledTimes(1);
    let dialog = screen.getByRole('dialog', { name: 'Assistant' });
    // the card is there (never auto-run: write tiers are one_tap or review, never auto) and nothing was written
    const button = await within(dialog).findByRole('button', { name: c.button });
    const card = button.closest('[role="group"]') as HTMLElement;
    // add_immunization is always review (contract tierFor); every other write keeps the tier the server proposed
    expect(card.getAttribute('data-tier')).toBe(tierFor(tool, confirm, 2));
    expect(card.getAttribute('data-tier')).not.toBe('auto');
    // TASK-0018 #3 wording: the card says it opens the form; its button never claims to save, sign or send by itself
    expect(card).toHaveTextContent(/opens for review/i);
    expect(c.button).toMatch(/^(Open|Review)\b/);
    expect(card).not.toHaveTextContent(/Confirm & save/i);
    expect(screen.getByTestId('where')).toHaveTextContent(`/patient/${P1}/summary`);
    expect(writes()).toHaveLength(0);

    // dismiss: close the sheet without tapping; nothing written, nowhere navigated
    await userEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Assistant' })).not.toBeInTheDocument());
    expect(writes()).toHaveLength(0);
    expect(screen.getByTestId('where')).toHaveTextContent(`/patient/${P1}/summary`);

    // reopen: the card is still there; the explicit human tap opens the form with the draft, and still writes nothing
    act(() => uiStore.openAssistant());
    dialog = await screen.findByRole('dialog', { name: 'Assistant' });
    await userEvent.click(within(dialog).getByRole('button', { name: c.button }));
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent(c.to));
    expect(screen.getByTestId('where').textContent).toBe(c.to);
    const state = JSON.parse(screen.getByTestId('route-state').textContent ?? 'null') as AssistantDraftState | null;
    expect(state?.assistantDraft).toEqual(c.draft);
    expect(writes()).toHaveLength(0);
    expect(fetchMock.mock.calls.filter(([, o]) => o?.method && o.method !== 'GET')).toHaveLength(0);
  });
});

// ======================= B. the form the card opens =======================

interface FormCase {
  name: string;
  /** Render the form/sheet as the card's draft opens it; returns the write handler (the screen's only write). */
  open: () => Promise<jest.Mock>;
  /** Back out the way a person would (Cancel, Back, Keep, or leaving the screen untouched). */
  cancel: () => Promise<void>;
  /** The explicit confirm on the form (Save, Sign, Send, Start…). */
  confirm: () => Promise<void>;
  /** The one call the confirm must make. */
  expectCall: (handler: jest.Mock) => void;
}

const patient = { name: [{ given: ['Asha'], family: 'Example' }], gender: 'female', birthDate: '1991-02-14', identifier: [{ value: 'TEST-000123' }] };
const visit = ok({ uuid: 'v1', type: 'OPD visit', started: '2026-12-03T08:00:00Z' });
const tap = (name: string | RegExp, within_?: HTMLElement) => userEvent.click((within_ ? within(within_) : screen).getByRole('button', { name }));
const inDialog = (name: string | RegExp) => screen.getByRole('dialog', { name });

const orderConfig: OrderEntryConfig = {
  doseUnits: [{ uuid: 'u-mg', display: 'Milligram' }],
  routes: [{ uuid: 'r-oral', display: 'Oral' }],
  frequencies: [{ uuid: 'f-bd', display: 'Twice daily' }],
  durationUnits: [{ uuid: 'd-days', display: 'Days' }],
  dispensingUnits: [{ uuid: 'u-tab', display: 'Tablet' }],
};
const rawMet = {
  uuid: ORDER,
  type: 'drugorder',
  orderNumber: 'ORD-1',
  action: 'NEW',
  orderType: { uuid: 'ot-drug' },
  concept: { uuid: 'c-met', display: 'Metformin' },
  drug: { uuid: 'dr-met', display: 'Metformin 500 mg' },
  dose: 500,
  doseUnits: { uuid: 'u-mg', display: 'Milligram' },
  route: { uuid: 'r-oral', display: 'Oral' },
  frequency: { uuid: 'f-bd', display: 'Twice daily' },
  duration: 30,
  durationUnits: { uuid: 'd-days', display: 'Days' },
  quantity: 60,
  quantityUnits: { uuid: 'u-tab', display: 'Tablet' },
  numRefills: 0,
  asNeeded: false,
  instructions: null,
  dosingInstructions: null,
  urgency: 'ROUTINE',
  dateActivated: '2026-12-01T08:00:00.000+0000',
  dateStopped: null,
  autoExpireDate: '2026-12-31T08:00:00.000+0000',
};

function orderView(over: Partial<NewOrderViewProps>, route: string) {
  const onSign = jest.fn((_o: unknown) => Promise.resolve());
  renderInApp(
    <NewOrderView
      patientUuid={P1}
      patient={patient}
      visit={visit}
      allergies={ok([])}
      online
      providerUuid="pr1"
      orderConfig={ok(orderConfig)}
      labTests={ok([{ uuid: 't-cbc', display: 'Complete blood count', panel: true }])}
      useDrugs={() => ok([])}
      onSign={onSign}
      drugOrderTypeUuid="ot-drug"
      {...over}
    />,
    route,
  );
  return onSign;
}

const vaccines: Array<GiveItem> = [
  { key: 's:bcg', vaccine: { uuid: cielUuid('886'), display: 'BCG vaccination' }, doseNumber: 1, label: 'BCG' },
  { key: 's:opv', vaccine: { uuid: cielUuid('783'), display: 'Polio vaccination, oral' }, doseNumber: 1, label: 'OPV-0' },
];
const queueEntry = { ...fixtureQueueEntries(NOW)[0], queue: 'Triage', queueUuid: 'q-triage', patient: { uuid: P1, name: 'Asha Example' } };
const statusNames = { waiting: ['Waiting'], consult: ['In Service'] };

function vitalsForm(): FormCase {
  return {
    name: 'record_vitals: Vitals form prefilled; Cancel → Discard; Save vitals',
    open: async () => {
      const onSave = jest.fn(() => Promise.resolve());
      renderInApp(
        <VitalsView
          patientUuid={P1}
          patient={patient}
          visit={visit}
          allergies={ok([])}
          latest={ok({ latest: {}, history: {} })}
          ranges={ok({})}
          concepts={{ systolicBloodPressure: 'c-sys', diastolicBloodPressure: 'c-dia', pulse: 'c-pulse' } as unknown as VitalsConceptConfig}
          unitLabels={{}}
          chartBasePath=""
          online
          onSave={onSave}
          draft={{ systolicBloodPressure: 130, diastolicBloodPressure: 85 }}
        />,
        chart('vitals'),
      );
      expect(screen.getByText('Draft from Assistant: review before saving')).toBeInTheDocument();
      return onSave;
    },
    cancel: async () => {
      await tap('Cancel');
      await tap('Discard');
      expect(screen.getByTestId('location')).toHaveTextContent(chart('summary'));
    },
    confirm: () => tap('Save vitals'),
    expectCall: (h) => expect(h).toHaveBeenCalledWith({ systolicBloodPressure: 130, diastolicBloodPressure: 85 }),
  };
}

function noteForm(clinical: boolean): FormCase {
  return {
    name: clinical ? 'draft_clinical_note: clinician note prefilled; Cancel → Discard; Save note' : 'draft_note: note prefilled; Cancel → Discard; Save note',
    open: async () => {
      const onSave = jest.fn(() => Promise.resolve());
      const onSaveClinical = jest.fn(() => Promise.resolve());
      renderInApp(
        <NoteComposeView
          patientUuid={P1}
          patient={patient}
          visit={visit}
          allergies={ok([])}
          chartBasePath=""
          online
          onSave={onSave}
          {...(clinical ? { onSaveClinical, clinicalDraft: { subjective: 'Cough', plan: 'Review in 1 week' } } : { draft: 'Cough 3 days.' })}
        />,
        chart('notes/new'),
      );
      expect(screen.getByText('Draft from Assistant: review before saving')).toBeInTheDocument();
      return clinical ? onSaveClinical : onSave;
    },
    cancel: async () => {
      await tap('Cancel');
      await tap('Discard');
      expect(screen.getByTestId('location')).toHaveTextContent(chart('notes'));
    },
    confirm: () => tap('Save note'),
    expectCall: (h) =>
      clinical
        ? expect(h).toHaveBeenCalledWith({ subjective: 'Cough', plan: 'Review in 1 week' }, [], undefined, { engine: 'assistant' })
        : expect(h).toHaveBeenCalledWith('Cough 3 days.', { engine: 'assistant' }),
  };
}

/** Rows per write tool, keyed by tool name. A new write tool without a row fails the coverage test below. */
const FORM_CASES: Record<string, Array<FormCase>> = {
  record_vitals: [vitalsForm()],
  draft_note: [noteForm(false)],
  draft_clinical_note: [noteForm(true)],
  draft_order: [
    {
      name: 'draft_order: order form prefilled; Back → Discard; Review order → Sign order',
      open: async () => {
        const onSign = orderView({ draft: { kind: 'lab', name: 'Complete blood count', urgency: 'stat' } }, chart('orders/new'));
        expect(await screen.findByText('Complete blood count')).toBeInTheDocument();
        return onSign;
      },
      cancel: async () => {
        // BUG-0078: with an order on the form the docked pair is Add another / Review; leaving = the back chevron (asks)
        await tap('Back to orders');
        await tap('Discard');
        expect(screen.getByTestId('location')).toHaveTextContent(chart('orders'));
      },
      confirm: async () => {
        await tap('Review order');
        await tap('Sign order');
      },
      expectCall: (h) => expect((h.mock.calls[0] as Array<Array<unknown>>)[0][0]).toMatchObject({ kind: 'lab', urgency: 'STAT' }),
    },
  ],
  change_medication: [
    {
      name: 'change_medication (change dose): order form on the active order; Back → Discard; Review → Sign',
      open: async () => {
        const onSign = orderView(
          { prefill: { mode: 'change', order: ok<ExistingOrder>(mapExistingOrder(rawMet, NOW)) }, medChange: { name: 'metformin', change: 'change_dose', dose: 1000, doseUnit: 'mg' } },
          `${chart('orders/new')}?change=${ORDER}`,
        );
        await waitFor(() => expect(screen.getByLabelText('Dose')).toHaveValue('1000'));
        return onSign;
      },
      cancel: async () => {
        // BUG-0078: with an order on the form the docked pair is Add another / Review; leaving = the back chevron (asks)
        await tap('Back to orders');
        await tap('Discard');
        expect(screen.getByTestId('location')).toHaveTextContent(chart('orders'));
      },
      confirm: async () => {
        await tap('Review order');
        await tap('Sign order');
      },
      expectCall: (h) =>
        expect((h.mock.calls[0] as Array<Array<unknown>>)[0][0]).toMatchObject({ dose: 1000, replaces: { mode: 'change', previousOrder: ORDER } }),
    },
    {
      name: 'change_medication (stop): Medicines opens the Stop confirm; Keep medicine; Stop medicine',
      open: async () => {
        const onStop = jest.fn((_m: unknown, _r: string) => Promise.resolve());
        Element.prototype.scrollIntoView = jest.fn();
        renderInApp(
          <MedicinesView patientUuid={P1} medicines={ok(splitMedicines([rawMet], NOW))} onStop={onStop} assistantFocus={{ name: 'metformin', orderUuid: ORDER, change: 'stop', seq: 1 }} />,
          chart('medicines'),
        );
        expect(await screen.findByRole('dialog', { name: 'Stop this medicine?' })).toBeInTheDocument();
        return onStop;
      },
      cancel: async () => {
        await tap('Keep medicine');
        await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Stop this medicine?' })).not.toBeInTheDocument());
      },
      confirm: () => tap('Stop medicine', inDialog('Stop this medicine?')),
      expectCall: (h) => expect(h.mock.calls[0][0]).toMatchObject({ uuid: ORDER }),
    },
  ],
  add_allergy: [
    {
      name: 'add_allergy: Add allergy prefilled; Cancel; Save',
      open: async () => {
        const onAdd = jest.fn((_d: unknown) => Promise.resolve());
        renderInApp(
          <AllergiesView
            patientUuid={P1}
            online
            records={ok([])}
            allergyStatus="unknown"
            can={{ add: true, edit: true, delete: true }}
            useOptions={() => ({ allergens: ok([{ uuid: 'al-pen', display: 'Penicillins', type: 'DRUG' as const }]), reactions: ok([{ uuid: 'r-rash', display: 'Rash' }]) })}
            onAdd={onAdd}
            onUpdate={jest.fn()}
            onDelete={jest.fn()}
            assistantDraft={{ allergen: 'penicillins', reaction: 'rash', severity: 'severe', seq: 1 }}
          />,
          chart('allergies'),
        );
        expect(await screen.findByRole('dialog', { name: 'Add allergy' })).toBeInTheDocument();
        return onAdd;
      },
      cancel: async () => {
        await tap('Cancel', inDialog('Add allergy'));
        // TASK-0051 handoff (TASK-0052 lane): a prefilled allergy asks before it is thrown away; Discard writes nothing
        await tap('Discard', inDialog('Discard what you entered?'));
        await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Add allergy' })).not.toBeInTheDocument());
      },
      confirm: () => tap('Save', inDialog('Add allergy')),
      expectCall: (h) => expect(h.mock.calls[0][0]).toMatchObject({ allergen: { uuid: 'al-pen' }, severity: 'severe' }),
    },
  ],
  start_episode: [
    {
      name: 'start_episode: episode sheet on Start with the name; Cancel; Start episode',
      open: async () => {
        const onStart = jest.fn(() => Promise.resolve());
        const onClose = jest.fn();
        render(<EpisodeSheet open onClose={onClose} episodes={ok([])} online canStart canEnd onStart={onStart} onChangeStart={jest.fn()} onEnd={jest.fn()} preset={{ action: 'start', name: 'Antenatal care' }} />);
        expect(screen.getByLabelText('Name (optional)')).toHaveValue('Antenatal care');
        return onStart;
      },
      cancel: () => tap('Cancel'),
      confirm: () => tap('Start episode'),
      expectCall: (h) => expect(h).toHaveBeenCalledWith(expect.objectContaining({ title: 'Antenatal care' })),
    },
  ],
  end_episode: [
    {
      name: 'end_episode: episode sheet on End; Back; End episode',
      open: async () => {
        const onEnd = jest.fn(() => Promise.resolve());
        render(
          <EpisodeSheet
            open
            onClose={jest.fn()}
            episodes={ok([{ uuid: 'e1', start: '2026-11-01', open: true, title: 'Test chest pain' }])}
            online
            canStart
            canEnd
            onStart={jest.fn()}
            onChangeStart={jest.fn()}
            onEnd={onEnd}
            preset={{ action: 'end' }}
          />,
        );
        expect(screen.getByText('End "Test chest pain"?')).toBeInTheDocument();
        return onEnd;
      },
      cancel: () => tap(/^(Back|Cancel)$/),
      confirm: () => tap('End episode'),
      expectCall: (h) => expect(h).toHaveBeenCalledTimes(1),
    },
  ],
  start_visit: [
    {
      name: 'start_visit: Start a visit? sheet; Cancel; Start visit',
      open: async () => {
        const onStart = jest.fn((_v: string) => Promise.resolve());
        renderInApp(<StartVisitSheet open onClose={jest.fn()} online locationName="OPD Block A" visitTypes={ok([{ uuid: 'vt-opd', name: 'OPD visit' }])} onStart={onStart} />);
        expect(screen.getByRole('dialog', { name: 'Start a visit?' })).toBeInTheDocument();
        return onStart;
      },
      cancel: () => tap('Cancel'),
      confirm: () => tap('Start visit'),
      expectCall: (h) => expect(h).toHaveBeenCalledWith('vt-opd'),
    },
  ],
  end_visit: [
    {
      name: 'end_visit: Finish visit sheet; Keep visit open; Finish visit',
      open: async () => {
        const onEnd = jest.fn(() => Promise.resolve());
        renderInApp(<EndVisitSheet open onClose={jest.fn()} online visit={{ uuid: 'v1', type: 'OPD visit', started: '2026-12-03T08:00:00Z' } as never} onEnd={onEnd} />);
        expect(screen.getByRole('dialog', { name: 'Finish visit' })).toBeInTheDocument();
        return onEnd;
      },
      cancel: () => tap('Keep visit open'),
      confirm: () => tap('Finish visit', inDialog('Finish visit')),
      expectCall: (h) => expect(h).toHaveBeenCalledTimes(1),
    },
  ],
  add_to_queue: [
    {
      name: 'add_to_queue: Add to queue on Consultation + Urgent; Cancel; Add to queue',
      open: async () => {
        const onAdd = jest.fn((_a: unknown) => Promise.resolve());
        renderInApp(
          <AddToQueueSheet open onClose={jest.fn()} queues={ok(fixtureQueues)} hasVisit visitTypes={ok([])} locationName="OPD Block A" waitingNames={['Waiting']} online onAdd={onAdd} assist={{ queue: 'Consultation', priority: 'urgent' }} />,
        );
        await waitFor(() => expect(within(inDialog('Add to queue')).getByRole('radio', { name: 'Consultation' })).toHaveAttribute('aria-checked', 'true'));
        return onAdd;
      },
      cancel: () => tap('Cancel'),
      confirm: () => tap('Add to queue', inDialog('Add to queue')),
      expectCall: (h) => expect(h).toHaveBeenCalledWith(expect.objectContaining({ queue: fixtureQueues[1], priorityUuid: 'pr-u' })),
    },
  ],
  check_in_appointment: [
    {
      name: 'check_in_appointment: patient Appointments; Back; the row Check in',
      open: async () => {
        const onCheckIn = jest.fn((_a: unknown) => Promise.resolve());
        const fx = fixtureAppointments(new Date('2026-12-03T10:00:00'));
        renderInApp(
          <PatientAppointmentsView
            patientUuid="fx-0004"
            appointments={ok(fx.filter((a) => a.patient.uuid === 'fx-0004'))}
            services={ok([])}
            defaultDurationMins={15}
            locationName="OPD Block A"
            online
            onCheckIn={onCheckIn}
            onBook={jest.fn()}
            now={new Date('2026-12-03T10:00:00')}
          />,
          '/patient/fx-0004/appointments',
        );
        return onCheckIn;
      },
      cancel: async () => {
        await userEvent.click(screen.getByRole('button', { name: 'Back to summary' }));
        expect(screen.getByTestId('location')).toHaveTextContent('/patient/fx-0004/summary');
      },
      confirm: () => tap(/^Check in/),
      expectCall: (h) => expect(h).toHaveBeenCalledWith(expect.objectContaining({ uuid: 'ap-3', patient: expect.objectContaining({ uuid: 'fx-0004' }) })),
    },
  ],
  book_appointment: [
    {
      name: 'book_appointment: Book appointment on the proposed day; Cancel; Book',
      open: async () => {
        const onBook = jest.fn((_a: unknown) => Promise.resolve());
        renderInApp(
          <BookAppointmentSheet
            open
            onClose={jest.fn()}
            locationName="OPD"
            services={ok([{ uuid: 's1', name: 'Outpatient Department' }])}
            defaultDurationMins={15}
            online
            onBook={onBook}
            now={NOW}
            initialDate="2027-03-10"
            initialTime="09:00"
          />,
        );
        expect(within(inDialog('Book appointment')).getByTestId('book-date-words')).toHaveTextContent('10 March 2027');
        return onBook;
      },
      cancel: () => tap('Cancel'),
      confirm: async () => {
        const sheet = inDialog('Book appointment');
        const svc = within(sheet).queryByRole('radio', { name: 'Outpatient Department' });
        if (svc && svc.getAttribute('aria-checked') !== 'true') {
          await userEvent.click(svc); // choosing the service is part of filling the form, not a write
        }
        await tap('Book', sheet);
      },
      expectCall: (h) => expect(h).toHaveBeenCalledWith(expect.objectContaining({ serviceUuid: 's1' })),
    },
  ],
  queue_transition: [
    {
      name: 'queue_transition (send): Send to… on Consultation; Cancel; Send to Consultation',
      open: async () => {
        const onSend = jest.fn((_a: unknown) => Promise.resolve());
        renderInApp(<SendToQueueSheet open onClose={jest.fn()} entry={queueEntry} queues={ok(fixtureQueues)} waitingNames={['Waiting']} online onSend={onSend} assist={{ queue: 'Consultation', priority: 'urgent' }} />);
        expect(within(inDialog('Send to another queue')).getByTestId('send-to-assist')).toBeInTheDocument();
        return onSend;
      },
      cancel: () => tap('Cancel'),
      confirm: () => userEvent.click(screen.getByTestId('send-to-queue')),
      expectCall: (h) => expect(h).toHaveBeenCalledWith(expect.objectContaining({ queue: fixtureQueues[1], priorityUuid: 'pr-u' }), expect.any(Function)),
    },
    {
      // the card opens the Queue screen; no form opens, so leaving it untouched is the cancel; the row tap is the confirm
      name: 'queue_transition (call / done): the Queue screen; untouched; the row Call in',
      open: async () => {
        const onCallIn = jest.fn((_e: unknown, _q: unknown) => Promise.resolve());
        renderInApp(<QueueView queues={ok(fixtureQueues)} entries={ok(fixtureQueueEntries(NOW))} selected="q-consult" onSelect={jest.fn()} statusNames={statusNames} online onCallIn={onCallIn} onDone={jest.fn()} now={NOW} />, '/queue');
        return onCallIn;
      },
      cancel: async () => undefined,
      confirm: () => tap('Call in Asha Example'),
      expectCall: (h) => expect(h).toHaveBeenCalledWith(expect.objectContaining({ uuid: 'qe-1' }), fixtureQueues[1], expect.any(Function)),
    },
  ],
  add_immunization: [
    {
      name: 'add_immunization: Give vaccines with BCG ticked; Cancel; Save',
      open: async () => {
        const onSave = jest.fn((_i: unknown, _d: string) => Promise.resolve([] as Array<string>));
        renderInApp(<GiveVaccinesSheet open onClose={jest.fn()} online hasVisit hasProvider items={vaccines} onSave={onSave} now={NOW} preset={{ keys: ['s:bcg'], missing: [], date: '2026-12-01' }} />);
        expect(within(inDialog('Give vaccines')).getByRole('checkbox', { name: /BCG/ })).toHaveAttribute('aria-checked', 'true');
        return onSave;
      },
      cancel: () => tap('Cancel', inDialog('Give vaccines')),
      confirm: () => tap(/^Save 1 vaccine/, inDialog('Give vaccines')),
      expectCall: (h) => expect(h).toHaveBeenCalledWith(expect.any(Array), '2026-12-01'),
    },
  ],
  send_message: [
    {
      name: 'send_message: the thread with the draft; Back to messages; Send',
      open: async () => {
        const onSend = jest.fn((_t: string) => Promise.resolve());
        renderInApp(
          <ThreadView
            peer="peer-1"
            colleague={{ providerUuid: 'p1', personUuid: 'x1', name: 'Test Doctor-One', identifier: 'AMRS-DR-0001', category: 'Doctor', pubkey: 'peer-1', email: null }}
            messages={[]}
            status="connected"
            online
            myName="Nurse Sample"
            onSend={onSend}
            onRetry={jest.fn()}
            onOpenChart={jest.fn()}
            now={NOW}
            draft={{ text: 'Bed 4 BP 180/110', fromAssistant: true }}
          />,
          '/messages/peer-1',
        );
        expect(screen.getByLabelText('Message to Test Doctor-One')).toHaveValue('Bed 4 BP 180/110');
        return onSend;
      },
      cancel: async () => {
        await userEvent.click(screen.getByRole('button', { name: 'Back to messages' }));
        expect(screen.getByTestId('location')).toHaveTextContent('/messages');
      },
      confirm: () => tap('Send'),
      expectCall: (h) => expect(h).toHaveBeenCalledWith('Bed 4 BP 180/110'),
    },
  ],
};

const formRows = Object.values(FORM_CASES).flatMap((rows) => rows.map((c) => [c.name, c] as const));

describe('B. the form the card opens: nothing on open, nothing on Cancel/Back; only its own confirm writes, once', () => {
  it('covers every write tool in contract.WRITE_TOOLS (add a row here when you add a write tool)', () => {
    expect(Object.keys(FORM_CASES).sort()).toEqual([...WRITE_TOOLS].sort());
  });

  it.each(formRows)('%s', async (_name, c) => {
    // open with the draft: nothing written
    let handler = await c.open();
    expect(handler).not.toHaveBeenCalled();
    expect(writes()).toHaveLength(0);
    // cancel / back: still nothing
    await c.cancel();
    expect(handler).not.toHaveBeenCalled();
    expect(writes()).toHaveLength(0);
    cleanup();

    // open again: only the form's own confirm calls the write, exactly once, with the drafted values
    handler = await c.open();
    expect(handler).not.toHaveBeenCalled();
    await c.confirm();
    await waitFor(() => expect(handler).toHaveBeenCalledTimes(1));
    c.expectCall(handler);
    // the view never posts by itself: its write handler (above) is the only write path
    expect(writes()).toHaveLength(0);
  });
});
