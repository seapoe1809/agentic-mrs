/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// TASK-0037 UI handoffs: the chart screens consume the chart assistant's drafts (route state). The assistant only
// proposes: every screen opens its own sheet/form prefilled and the clinician's own tap is the only write.
// Synthetic data only.
import React from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { openmrsFetch, useConfig, usePatient, useSession } from '@openmrs/esm-framework';
import { AllergiesView, type AllergiesViewProps } from '../chart/allergies-problems.component';
import { MedicinesView, matchMedicine } from '../chart/medicines.component';
import { NewOrderView, type NewOrderViewProps } from '../chart/order-new.component';
import { EpisodeSheet } from '../patient-summary/episode-sheet.component';
import { matchAllergen, matchReaction } from '../patient-summary/allergy-sheet.component';
import { type ExistingOrder, type OrderEntryConfig, mapExistingOrder } from '../resources/orders.resource';
import { type MedicineRow, splitMedicines } from '../resources/medicines-history.resource';
import type { Episode } from '../resources/episodes.resource';
import { ok } from '../design-gallery/fixtures';
import { testConfig } from '../test-utils/fixtures';
import { renderInApp } from '../test-utils/render';
import { type AssistantDraftEvent, useAssistantDraftEvent } from './use-assistant-draft';
import { allergyAlertParts } from './assistant-sheet.component';
import { openReview } from './executors';
import type { AssistAction } from './contract';



const fetchMock = openmrsFetch as jest.Mock;
/** Writes sent so far (the appointments search is a POST that only reads). */
const writes = () => fetchMock.mock.calls.filter(([u, o]) => (o?.method ?? 'GET') !== 'GET' && !String(u).endsWith('/appointments/search'));
const settled = async () => waitFor(() => expect(document.activeElement?.getAttribute('role')).toBe('dialog'));
const P1 = '00000000-0000-4000-8000-000000000001';
const NOW = new Date('2026-12-07T12:00:00Z');

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({ data: { results: [] } });
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { display: 'admin' } });
  jest.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(true);
});

// ======================= route state -> screen =======================

describe('useAssistantDraftEvent', () => {
  function Probe({ onEv }: { onEv: (e: AssistantDraftEvent | undefined) => void }) {
    const ev = useAssistantDraftEvent();
    const navigate = useNavigate();
    const loc = useLocation();
    onEv(ev);
    return (
      <>
        <output data-testid="state">{JSON.stringify(loc.state ?? null)}</output>
        <button type="button" onClick={() => navigate('/patient/p/summary', { state: { assistantDraft: { sheet: 'endVisit' } } })}>
          again
        </button>
      </>
    );
  }

  it('reads the draft on mount, clears the route state, and picks up a later draft while mounted (seq + 1)', async () => {
    const seen: Array<AssistantDraftEvent | undefined> = [];
    render(
      <MemoryRouter initialEntries={[{ pathname: '/patient/p/summary', state: { assistantDraft: { sheet: 'startVisit' } } }]}>
        <Probe onEv={(e) => seen.push(e)} />
      </MemoryRouter>,
    );
    expect(seen[0]).toEqual({ draft: { sheet: 'startVisit' }, seq: 1 });
    await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('null'));
    await userEvent.click(screen.getByRole('button', { name: 'again' }));
    await waitFor(() => expect(seen[seen.length - 1]).toEqual({ draft: { sheet: 'endVisit' }, seq: 2 }));
    expect(screen.getByTestId('state')).toHaveTextContent('null');
  });

  it('stop keeps the bound order id for Medicines; nothing is written by the executor', () => {
    const navigate = jest.fn();
    const action = { id: 'a1', tool: 'change_medication', args: { patientUuid: P1, name: 'Metformin', change: 'stop', orderUuid: 'o-met' }, summary: 'Stop Metformin', confirm: 'review' } as AssistAction;
    openReview(action, { navigate, searchPatients: jest.fn(), context: { screen: 'patient-summary', patientUuid: P1 } as never, t: (_k, d) => d });
    expect(navigate).toHaveBeenCalledWith(`/patient/${P1}/medicines`, { state: { assistantDraft: { medChange: { name: 'Metformin', change: 'stop', orderUuid: 'o-met' } } } });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

// ======================= 1. Allergies: Add allergy prefilled =======================

describe('Allergies: add_allergy draft opens Add allergy prefilled', () => {
  const allergens = ok([
    { uuid: 'al-pen', display: 'Penicillins', type: 'DRUG' as const },
    { uuid: 'al-asp', display: 'Aspirin', type: 'DRUG' as const },
  ]);
  const reactions = ok([
    { uuid: 'r-rash', display: 'Rash' },
    { uuid: 'r-wheeze', display: 'Wheeze' },
  ]);
  function setup(over: Partial<AllergiesViewProps> = {}) {
    const onAdd = jest.fn((_d: unknown) => Promise.resolve());
    renderInApp(
      <AllergiesView
        patientUuid={P1}
        online
        records={ok([])}
        allergyStatus="unknown"
        can={{ add: true, edit: true, delete: true }}
        useOptions={() => ({ allergens, reactions })}
        onAdd={onAdd}
        onUpdate={jest.fn()}
        onDelete={jest.fn()}
        {...over}
      />,
      `/patient/${P1}/allergies`,
    );
    return { onAdd };
  }

  it('coded allergen + reaction chip + severity filled in; "Draft from Assistant"; nothing saved until Save', async () => {
    const { onAdd } = setup({ assistantDraft: { allergen: 'penicillins', reaction: 'rash', severity: 'severe', seq: 1 } });
    const dialog = await screen.findByRole('dialog', { name: 'Add allergy' });
    expect(within(dialog).getByText('Draft from Assistant: review before saving')).toBeInTheDocument();
    expect(within(dialog).getByText('Penicillins')).toBeInTheDocument(); // the picked coded allergen
    expect(within(dialog).getByRole('button', { name: 'Rash' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(dialog).getByRole('radio', { name: 'Severe' })).toBeChecked();
    expect(onAdd).not.toHaveBeenCalled();
    expect(writes()).toHaveLength(0);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(onAdd).toHaveBeenCalledTimes(1);
    expect(onAdd.mock.calls[0][0]).toMatchObject({ allergen: { uuid: 'al-pen' }, reactions: [{ uuid: 'r-rash' }], severity: 'severe' });
  });

  it('unmatched words: allergen stays in the search box to choose, reaction goes to "Other reaction", no severity guessed', async () => {
    const { onAdd } = setup({ assistantDraft: { allergen: 'sulfa', reaction: 'swollen lips', seq: 1 } });
    const dialog = await screen.findByRole('dialog', { name: 'Add allergy' });
    expect(within(dialog).getByLabelText('Search allergens')).toHaveValue('sulfa');
    expect(within(dialog).getByRole('button', { name: 'Use "sulfa" as written' })).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Other reaction')).toHaveValue('swollen lips');
    expect(within(dialog).getByRole('radio', { name: 'Severe' })).not.toBeChecked();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(onAdd).not.toHaveBeenCalled(); // allergen + severity still required
  });

  it('no add access: a note, no sheet', async () => {
    setup({ can: { add: false, edit: false, delete: false }, assistantDraft: { allergen: 'Aspirin', seq: 1 } });
    expect(await screen.findByText("You don't have access to record allergies. Ask your clinic admin if you need it.")).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Add allergy' })).not.toBeInTheDocument();
  });

  it('matchers: exact name only (any case); reactions as said', () => {
    expect(matchAllergen(' ASPIRIN ', allergens.data!)?.uuid).toBe('al-asp');
    expect(matchAllergen('pen', allergens.data!)).toBeUndefined();
    expect(matchReaction('wheeze', reactions.data!)).toEqual({ reactions: [{ uuid: 'r-wheeze', display: 'Wheeze' }] });
    expect(matchReaction('hives', reactions.data!)).toEqual({ reactions: [], otherReaction: 'hives' });
    expect(matchReaction(undefined, reactions.data!)).toEqual({ reactions: [] });
  });
});

// ======================= 2. Change dose: the NEW dose =======================

const mgNames = [
  { name: 'mg', conceptNameType: 'SHORT', locale: 'en', voided: false },
  { name: 'Milligram', conceptNameType: 'FULLY_SPECIFIED', locale: 'en', voided: false },
];
const rawMet = {
  uuid: 'o-met',
  type: 'drugorder',
  action: 'NEW',
  concept: { uuid: 'c-met', display: 'Metformin' },
  drug: { uuid: 'dr-met', display: 'Metformin 500 mg' },
  dose: 500.0,
  doseUnits: { uuid: 'u-mg', display: 'Milligram', names: mgNames },
  route: { uuid: 'r-oral', display: 'Oral' },
  frequency: { uuid: 'f-bd', display: 'Twice daily' },
  duration: 30,
  durationUnits: { uuid: 'd-days', display: 'Days' },
  quantity: 60.0,
  quantityUnits: { uuid: 'u-tab', display: 'Tablet', names: [{ name: 'Tab', conceptNameType: 'SHORT', locale: 'en' }] },
  asNeeded: false,
  instructions: null,
  dosingInstructions: null,
  urgency: 'ROUTINE',
  dateActivated: '2026-12-01T08:00:00.000+0000',
  dateStopped: null,
  autoExpireDate: '2026-12-31T08:00:00.000+0000',
};
const met: ExistingOrder = mapExistingOrder(rawMet, NOW);
const orderConfig: OrderEntryConfig = {
  doseUnits: [
    { uuid: 'u-mg', display: 'Milligram' },
    { uuid: 'u-g', display: 'Gram' },
  ],
  routes: [{ uuid: 'r-oral', display: 'Oral' }],
  frequencies: [
    { uuid: 'f-od', display: 'Once daily' },
    { uuid: 'f-bd', display: 'Twice daily' },
  ],
  durationUnits: [{ uuid: 'd-days', display: 'Days' }],
  dispensingUnits: [{ uuid: 'u-tab', display: 'Tablet' }],
};

function orderSetup(over: Partial<NewOrderViewProps>) {
  const onSign = jest.fn((_o: unknown) => Promise.resolve());
  renderInApp(
    <NewOrderView
      patientUuid={P1}
      patient={{ name: [{ given: ['Asha'], family: 'Example' }], gender: 'female', birthDate: '1991-02-14', identifier: [{ value: 'TEST-000123' }] }}
      visit={ok({ uuid: 'v1', type: 'OPD visit', started: '2026-12-04T08:00:00Z' })}
      allergies={ok([])}
      online
      providerUuid="pr1"
      orderConfig={ok(orderConfig)}
      labTests={ok([])}
      useDrugs={() => ok([])}
      onSign={onSign}
      drugOrderTypeUuid="ot-drug"
      {...over}
    />,
    `/patient/${P1}/orders/new?change=o-met`,
  );
  return { onSign };
}

describe('Change dose from the assistant: the NEW dose is prefilled; Review shows Was / Now; only Sign writes', () => {
  it('"change the metformin to 1000 mg": form shows 1000 mg, Was 500 / Now 1000 on Review, Sign = REVISE with 1000', async () => {
    const { onSign } = orderSetup({ prefill: { mode: 'change', order: ok(met) }, medChange: { name: 'metformin', change: 'change_dose', dose: 1000, doseUnit: 'mg' } });
    const dose = await screen.findByLabelText('Dose');
    await waitFor(() => expect(dose).toHaveValue('1000'));
    expect(screen.getByText('Changing the dose of Metformin 500 mg')).toBeInTheDocument();
    expect(screen.getByText(/New dose filled in from what you said: 1000 mg\./)).toBeInTheDocument();
    expect(onSign).not.toHaveBeenCalled();
    expect(writes()).toHaveLength(0);
    await userEvent.click(screen.getByRole('button', { name: 'Review order' }));
    const review = screen.getByRole('heading', { name: 'Check before you sign' }).parentElement!;
    expect(within(review).getByText('Was')).toBeInTheDocument();
    expect(within(review).getByText('500 mg · oral · twice daily · 30 days')).toBeInTheDocument();
    expect(within(review).getByText('Now')).toBeInTheDocument();
    expect(within(review).getByText('1000 mg · oral · twice daily · 30 days')).toBeInTheDocument();
    expect(onSign).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Sign order' }));
    expect(onSign).toHaveBeenCalledTimes(1);
    expect((onSign.mock.calls[0] as unknown as [Array<unknown>])[0][0]).toMatchObject({ dose: 1000, doseUnits: { uuid: 'u-mg' }, replaces: { mode: 'change', previousOrder: 'o-met' } });
  });

  it('a unit the lists do not hold is left EMPTY (never the old unit); frequency said = matched', async () => {
    orderSetup({ prefill: { mode: 'change', order: ok(met) }, medChange: { name: 'metformin', change: 'change_dose', dose: 1, doseUnit: 'kilo', frequency: 'once daily' } });
    const dose = await screen.findByLabelText('Dose');
    await waitFor(() => expect(dose).toHaveValue('1'));
    expect(screen.getByLabelText('How often')).toHaveValue('f-od');
    const unit = screen.getAllByLabelText('Unit')[0];
    expect(unit).toHaveValue('');
  });

  it('no dose heard: the old values stay, and the note says to enter it', async () => {
    orderSetup({ prefill: { mode: 'change', order: ok(met) }, medChange: { name: 'metformin', change: 'change_dose' } });
    const dose = await screen.findByLabelText('Dose');
    expect(dose).toHaveValue('500');
    expect(screen.getByText('No new dose was heard. Enter it below. Nothing is ordered until you tap Sign order.')).toBeInTheDocument();
  });
});

// ======================= 3. Stop: Medicines highlights + opens Stop confirm =======================

describe('Stop from the assistant: Medicines scrolls to the medicine and opens its Stop confirm (never stops it)', () => {
  const rows: Array<MedicineRow> = splitMedicines(
    [
      rawMet,
      { ...rawMet, uuid: 'o-aml', concept: { uuid: 'c-aml', display: 'Amlodipine' }, drug: { uuid: 'dr-aml', display: 'Amlodipine 5 mg' }, dose: 5 },
      { ...rawMet, uuid: 'o-met2', drug: { uuid: 'dr-met2', display: 'Metformin 1000 mg XR' } },
    ],
    NOW,
  );

  it('bound order: row highlighted ("From Assistant"), confirm opens marked as a draft; nothing until "Stop medicine"', async () => {
    const onStop = jest.fn((_m: MedicineRow, _r: string) => Promise.resolve());
    const scroll = jest.fn();
    Element.prototype.scrollIntoView = scroll;
    renderInApp(
      <MedicinesView patientUuid={P1} medicines={ok(rows)} onStop={onStop} assistantFocus={{ name: 'metformin', orderUuid: 'o-met', change: 'stop', seq: 1 }} />,
      `/patient/${P1}/medicines`,
    );
    const dialog = await screen.findByRole('dialog', { name: 'Stop this medicine?' });
    expect(within(dialog).getByText('Draft from Assistant: check this is the right medicine')).toBeInTheDocument();
    expect(within(dialog).getByText('Metformin 500 mg')).toBeInTheDocument();
    expect(scroll).toHaveBeenCalled();
    const row = document.getElementById('amrs-med-o-met')!;
    expect(within(row).getByText('From Assistant')).toBeInTheDocument();
    expect(onStop).not.toHaveBeenCalled();
    expect(writes()).toHaveLength(0);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Keep medicine' }));
    expect(onStop).not.toHaveBeenCalled();
    // the row's own Stop still works, and is one confirm away
    // TASK-0038 #8: the row's ⋮ holds Change dose and Stop
    await userEvent.click(screen.getByRole('button', { name: 'Actions for Metformin 500 mg' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Stop Metformin 500 mg' }));
    await settled();
    await userEvent.click(screen.getByRole('button', { name: 'Stop medicine' }));
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(onStop.mock.calls[0][0]).toMatchObject({ uuid: 'o-met' });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Actions for Metformin 500 mg' })).not.toBeInTheDocument());
  });

  it('name matching two active medicines: both marked, no confirm opened, a note asks to choose', async () => {
    renderInApp(<MedicinesView patientUuid={P1} medicines={ok(rows)} onStop={jest.fn()} assistantFocus={{ name: 'metformin', change: 'stop', seq: 1 }} />, `/patient/${P1}/medicines`);
    expect(await screen.findByText('More than one active medicine matches "metformin". Choose the right one below.')).toBeInTheDocument();
    expect(screen.getAllByText('From Assistant')).toHaveLength(2);
    expect(screen.queryByRole('dialog', { name: 'Stop this medicine?' })).not.toBeInTheDocument();
  });

  it('no match: a warning; matcher prefers the bound order, then exact name, then contains', async () => {
    renderInApp(<MedicinesView patientUuid={P1} medicines={ok(rows)} onStop={jest.fn()} assistantFocus={{ name: 'warfarin', change: 'stop', seq: 1 }} />, `/patient/${P1}/medicines`);
    expect(await screen.findByText('No active medicine matches "warfarin". Find it in the list below.')).toBeInTheDocument();
    expect(matchMedicine(rows, { name: 'x', orderUuid: 'o-aml' }).map((m) => m.uuid)).toEqual(['o-aml']);
    expect(matchMedicine(rows, { name: 'amlodipine 5 mg' }).map((m) => m.uuid)).toEqual(['o-aml']);
    expect(matchMedicine(rows, { name: 'metformin' }).map((m) => m.uuid)).toEqual(['o-met', 'o-met2']);
  });
});

// ======================= 4. Episode sheet preset =======================

describe('Episode sheet opened by the assistant', () => {
  const ep = (uuid: string, start: string, title?: string): Episode => ({ uuid, start, open: true, title });
  it('start: Start form with the name filled in, draft note; nothing until Start episode', async () => {
    const onStart = jest.fn(() => Promise.resolve());
    render(<EpisodeSheet open onClose={jest.fn()} episodes={ok([])} online canStart canEnd onStart={onStart} onChangeStart={jest.fn()} onEnd={jest.fn()} preset={{ action: 'start', name: 'Antenatal care' }} />);
    expect(screen.getByLabelText('Name (optional)')).toHaveValue('Antenatal care');
    expect(screen.getByText('Nothing is saved until you tap Start episode.')).toBeInTheDocument();
    expect(onStart).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Start episode' }));
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(onStart).toHaveBeenCalledWith(expect.objectContaining({ title: 'Antenatal care' }));
  });

  it('end: opens on End for the open episode; nothing until End episode', async () => {
    const onEnd = jest.fn(() => Promise.resolve());
    const open = ep('e1', '2026-11-01', 'Test chest pain');
    render(<EpisodeSheet open onClose={jest.fn()} episodes={ok([open])} online canStart canEnd onStart={jest.fn()} onChangeStart={jest.fn()} onEnd={onEnd} preset={{ action: 'end' }} />);
    expect(screen.getByText('End "Test chest pain"?')).toBeInTheDocument();
    expect(screen.getByText('Nothing changes until you tap End episode.')).toBeInTheDocument();
    expect(onEnd).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'End episode' }));
    expect(onEnd).toHaveBeenCalledTimes(1);
  });
});

// ======================= 6. Allergy alert on proposal cards =======================

describe('Allergy alert on an assistant proposal', () => {
  const action = {
    id: 'a1',
    tool: 'change_medication',
    args: { name: 'Amoxicillin', change: 'renew', orderUuid: 'o-amox' },
    summary: 'ALLERGY ALERT: allergic to Penicillin. Renew Amoxicillin',
    confirm: 'review',
    alert: 'allergic to Penicillin',
  } as AssistAction;

  it('parts: drug, allergen, summary without the text prefix; no alert = null', () => {
    expect(allergyAlertParts(action)).toEqual({ drug: 'Amoxicillin', allergen: 'Penicillin', summary: 'Renew Amoxicillin' });
    expect(allergyAlertParts({ ...action, alert: undefined } as AssistAction)).toBeNull();
  });
});

// the card itself, in the real sheet (as assistant-sheet.test.tsx)
describe('Allergy alert card in the assistant sheet', () => {
  it('styled alert with icon + "Allergy alert" word, announced (role=alert), above the summary; nothing written', async () => {
    const { AssistantDepsContext } = await import('./client');
    const { uiStore } = await import('./assistant-store');
    const AppShell = (await import('../shell/app-shell.component')).default;
    const { SWRConfig } = await import('swr');
    (useConfig as jest.Mock).mockReturnValue(testConfig());
    (usePatient as jest.Mock).mockReturnValue({ patient: { name: [{ given: ['Asha'], family: 'Example' }] }, isLoading: false, error: null });
    global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ routes: {} }) })) as unknown as typeof fetch;
    const client = {
      kind: 'gateway' as const,
      status: jest.fn(async () => ({ mode: 'local', features: { assistant: true } })),
      assist: jest.fn(async () => ({
        source: 'llm',
        contractVersion: 2,
        reply: 'Warning: allergic to Penicillin. Review before you sign.',
        actions: [
          {
            id: 'a1',
            tool: 'change_medication',
            args: { patientUuid: P1, name: 'Amoxicillin', change: 'renew', orderUuid: 'o-amox' },
            summary: 'ALLERGY ALERT: allergic to Penicillin. Renew Amoxicillin',
            confirm: 'review',
            alert: 'allergic to Penicillin',
          },
        ],
      })),
    };
    uiStore.reset();
    renderInApp(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <AssistantDepsContext.Provider value={{ client: client as never }}>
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
    await userEvent.type(within(dialog).getByLabelText('Ask the assistant'), 'renew the amoxicillin{Enter}');
    const card = await within(dialog).findByRole('group', { name: 'Renew Amoxicillin' });
    const alert = within(card).getByRole('alert');
    expect(alert).toHaveAttribute('data-level', 'critical');
    expect(within(alert).getByText('Allergy alert')).toBeInTheDocument();
    expect(within(alert).getByText('Amoxicillin — patient allergic to Penicillin')).toBeInTheDocument();
    expect(within(card).queryByText(/ALLERGY ALERT:/)).not.toBeInTheDocument();
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(0);
  });
});
