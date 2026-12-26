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
import { MemoryRouter } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { openmrsFetch, useConfig, useSession } from '@openmrs/esm-framework';
import { NewOrderView, type NewOrderViewProps } from './chart/order-new.component';
import { PatientInstructionsSheet, allergyGap, gapOf, referralNoteText, referralPrintHtml, rxShareText } from './chart/patient-instructions.component';
import { VisitSummarySheet } from './chart/visit-summary.component';
import { ok } from './design-gallery/fixtures';
import { leftSaves } from './hooks/useSaveSpot';
import { dischargeNoteText } from './resources/discharge-note.resource';
import { canDispense, fullySupplied, leftToSupply, mapPrescriptions, resetDispenseTriesForTests, suggestedQuantity } from './resources/dispensing.resource';
import { startEarly } from './resources/early-fetch';
import { allergiesUrl } from './resources/patient-summary.resource';
import { resetCurrencyForTests } from './resources/list-currency';
import { O3_DRUG_TEMPLATE_TYPE, type OrderTemplate, parseOrderTemplates } from './resources/order-templates.resource';
import type { DrugItem, OrderEntryConfig } from './resources/orders.resource';
import DispensingScreen from './screens/dispensing.component';
import { setOnline, testConfig } from './test-utils/fixtures';
import { renderInApp } from './test-utils/render';
import { resetSettleForTests } from './utils/settle';
import { SECOND_STEP_MS } from './utils/within';

// BUG-0541: a template is asked for again on every tap, and Review shows what could not be confirmed. BUG-0542: no
// Dispense on an unfinished, closed or fully supplied prescription, also from an old row. BUG-0545: every paper says which
// part did not load. Generated data only.

const fetchMock = openmrsFetch as jest.Mock;
const never = () => new Promise<never>(() => undefined);
const refused = (status = 500) => Object.assign(new Error(String(status)), { response: { status }, responseBody: { error: {} } });
const P = '00000000-0000-4000-8000-000000000541';
beforeEach(() => {
  leftSaves.resetForTests();
  resetCurrencyForTests();
  resetSettleForTests();
  resetDispenseTriesForTests();
  setOnline(true);
  document.getElementById('amrs-rx-print')?.remove();
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => ({ data: { results: [], entry: [] } }));
  (useConfig as jest.Mock).mockReturnValue(testConfig());
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { uuid: 'u', display: 'u', privileges: [], roles: [{ display: 'System Developer' }], person: { display: 'Test Doctor' } }, currentProvider: { uuid: 'prov' }, sessionLocation: { uuid: 'loc', display: 'Test Clinic' } });
});
afterEach(() => jest.useRealTimers());

// ------------------------------------------------------------------------------------------------- 0541

const OTHER = 'c-other';
const cfg = {
  doseUnits: [{ uuid: 'tab', display: 'Tablet' }],
  routes: [{ uuid: 'oral', display: 'Oral' }],
  frequencies: [{ uuid: 'bd', display: 'Twice daily' }, { uuid: 'od', display: 'Once daily' }],
  durationUnits: [{ uuid: 'days', display: 'Days' }],
  dispensingUnits: [{ uuid: 'tab', display: 'Tablet' }],
} as unknown as OrderEntryConfig;
const onda: DrugItem = { uuid: 'dr-1', display: 'Ondansetron 4mg', strength: '4mg', form: 'Tablet', formUuid: 'tab', conceptUuid: 'c-1', generic: 'Ondansetron' };
const drugTpl = (uuid: string, dose: number, replaces: string | null = null, name = 'Usual dose') => ({
  uuid,
  name,
  description: name,
  retired: false,
  concept: { uuid: 'c-1', display: 'Ondansetron' },
  drug: { uuid: 'dr-1', display: onda.display },
  template: JSON.stringify({
    type: O3_DRUG_TEMPLATE_TYPE,
    dosingInstructions: { dose: [{ value: dose }], units: [{ valueCoded: 'tab' }], route: [{ valueCoded: 'oral' }], frequency: [{ valueCoded: 'bd' }] },
    agenticmrs: { v: 1, kind: 'drug', duration: 5, durationUnits: 'days', replaces },
  }),
  auditInfo: { dateCreated: '2026-12-20T09:00:00.000+0000' },
});
const parse = (...rows: Array<unknown>) => parseOrderTemplates({ results: rows }, OTHER);
const v8 = parse(drugTpl('a', 8));

async function drugForm(read: NewOrderViewProps['readOrderTemplates'], user = userEvent.setup()) {
  const onSign = jest.fn(async (_o: unknown) => undefined);
  renderInApp(
    <NewOrderView
      patientUuid={P}
      patient={{ name: [{ given: ['Ezra'], family: 'Zzfv' }], gender: 'male', birthDate: '1980-03-03', identifier: [{ value: 'TEST-0541' }] }}
      visit={ok({ uuid: 'v1', type: 'OPD visit', started: '2026-12-24T08:00:00Z' })}
      allergies={ok([])}
      online
      providerUuid="pr1"
      orderConfig={ok(cfg)}
      labTests={ok([])}
      otherConceptUuid={OTHER}
      frequencyPerDay={{ bd: 2, od: 1 }}
      useDrugs={(q) => ok(q.length > 1 ? [onda] : [])}
      // the list came from the server just now
      useOrderTemplatePicks={(key) => ({ ...ok(key ? v8 : []), savedAt: LOADED })}
      readOrderTemplates={read}
      onSign={onSign}
    />,
    `/patient/${P}/orders/new`,
  );
  await user.click(screen.getByRole('radio', { name: 'Meds' }));
  await user.type(screen.getByLabelText('Search medicines'), 'onda');
  await user.click(await screen.findByRole('radio', { name: /Ondansetron/ }));
  return { onSign, user };
}
const LOADED = new Date();
const chip = () => within(screen.getByRole('group', { name: 'Templates (tap to fill in)' })).getByRole('button');
const dose = () => screen.getByLabelText<HTMLInputElement>('Dose');
const reviewNote = () => screen.queryByTestId('review-template');

describe('BUG-0541: the template is asked for on every tap', () => {
  it('changed a moment after the list loaded: the old dose is not filled in; the new one is', async () => {
    const read = jest.fn(async () => parse(drugTpl('b', 4, 'a')));
    const { user } = await drugForm(read);
    await user.click(chip());
    expect(await screen.findByText(/"Usual dose" was changed\. Nothing was filled in from the old version/)).toBeInTheDocument();
    expect(dose()).toHaveValue('');
    await user.click(chip());
    await waitFor(() => expect(dose()).toHaveValue('4'));
    expect(read).toHaveBeenCalledTimes(2);
    await user.click(screen.getByRole('button', { name: 'Review order' }));
    expect(reviewNote()).toBeNull();
  });
  it('normal: filled in, nothing more on Review', async () => {
    const { user, onSign } = await drugForm(async () => v8);
    await user.click(chip());
    await waitFor(() => expect(dose()).toHaveValue('8'));
    await user.click(screen.getByRole('button', { name: 'Review order' }));
    expect(reviewNote()).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Sign order' }));
    expect(onSign).toHaveBeenCalledTimes(1);
  });
  it.each(['hangs', 'fails'])('the read %s: Review says so; Sign is never held back; nothing extra is sent', async (how) => {
    jest.useFakeTimers();
    const { user, onSign } = await drugForm(how === 'hangs' ? never : () => Promise.reject(refused()), userEvent.setup({ advanceTimers: jest.advanceTimersByTime }));
    await user.click(chip());
    await act(async () => void (await jest.advanceTimersByTimeAsync(SECOND_STEP_MS + 10)));
    expect(dose()).toHaveValue('8');
    await user.click(screen.getByRole('button', { name: 'Review order' }));
    expect(reviewNote()).toHaveTextContent(/Filled in from the template "Usual dose" \(saved 20 Dec 09:00\)\. It may be an old version\./);
    const sign = screen.getByRole('button', { name: 'Sign order' });
    expect(sign).toBeEnabled();
    await user.click(sign);
    expect(JSON.stringify(onSign.mock.calls[0][0])).not.toMatch(/Usual dose|unconfirmed/);
  });
  it('a slow read (inside the time) is not a doubt', async () => {
    jest.useFakeTimers();
    const { user } = await drugForm(() => new Promise<Array<OrderTemplate>>((r) => setTimeout(() => r(v8), SECOND_STEP_MS - 500)), userEvent.setup({ advanceTimers: jest.advanceTimersByTime }));
    await user.click(chip());
    expect(screen.getByText('Checking for a newer version…')).toBeInTheDocument();
    await act(async () => void (await jest.advanceTimersByTimeAsync(SECOND_STEP_MS)));
    await user.click(screen.getByRole('button', { name: 'Review order' }));
    expect(reviewNote()).toBeNull();
  });
  it('goes when the dose is confirmed on Review', async () => {
    const { user } = await drugForm(() => Promise.reject(refused()));
    await user.click(chip());
    await waitFor(() => expect(dose()).toHaveValue('8'));
    await user.click(screen.getByRole('button', { name: 'Review order' }));
    await user.click(within(reviewNote()!).getByRole('button', { name: 'The dose is right' }));
    expect(reviewNote()).toBeNull();
  });
  it('Edit without a new dose keeps it (also when another field changed); a new dose ends it', async () => {
    const { user } = await drugForm(() => Promise.reject(refused()));
    await user.click(chip());
    await waitFor(() => expect(dose()).toHaveValue('8'));
    await user.click(screen.getByRole('button', { name: 'Review order' }));
    await user.click(screen.getByRole('button', { name: /^Edit Ondansetron/ }));
    await user.type(screen.getByLabelText('Instructions (optional)'), 'with water');
    await user.click(screen.getByRole('button', { name: 'Review order' }));
    expect(reviewNote()).not.toBeNull();
    await user.click(screen.getByRole('button', { name: /^Edit Ondansetron/ }));
    await user.clear(dose());
    await user.type(dose(), '4');
    await user.click(screen.getByRole('button', { name: 'Review order' }));
    expect(reviewNote()).toBeNull();
  });
});

// ------------------------------------------------------------------------------------------------- 0542

const RX = '00000000-0000-4000-8000-000000000542';
const today = new Date().toISOString();
const STATUS = 'http://fhir.openmrs.org/ext/medicationrequest/fulfillerstatus';
interface Server {
  fulfiller?: string;
  status: string;
  refills?: number;
  events: Array<{ status: string; qty?: number }>;
}
const request = (s: Server) => ({ resourceType: 'MedicationRequest', id: RX, status: s.status, encounter: { reference: 'Encounter/e1' }, subject: { reference: `Patient/${P}`, display: 'Zzrx Example (OpenMRS ID: TEST-542)' }, authoredOn: today, medicationReference: { reference: 'Medication/m1', display: 'Amoxicillin 500mg' }, dispenseRequest: { quantity: { value: 10, unit: 'Tablet', code: 'tab' }, numberOfRepeatsAllowed: s.refills, validityPeriod: { start: today } }, ...(s.fulfiller ? { extension: [{ url: STATUS, valueCode: s.fulfiller }] } : {}) });
const bundle = (s: Server) => [
  request(s),
  ...s.events.map((e, i) => ({ resourceType: 'MedicationDispense', id: `d${i}`, status: e.status, authorizingPrescription: [{ reference: `MedicationRequest/${RX}` }], ...(e.qty ? { quantity: { value: e.qty, unit: 'Tablet' } } : {}), whenHandedOver: new Date(Date.now() - 60000 + i * 1000).toISOString() })),
];
const rxOf = (over: Partial<Server>) => mapPrescriptions(bundle({ status: 'active', events: [], ...over }) as never, 90)[0];

describe('BUG-0542: what may be dispensed', () => {
  it.each<[string, Partial<Server>, boolean]>([
    ['new', {}, true],
    ['a part given', { events: [{ status: 'completed', qty: 4 }] }, true],
    ['all given', { events: [{ status: 'completed', qty: 4 }, { status: 'completed', qty: 6 }] }, false],
    ['all given once, a refill is left', { refills: 1, events: [{ status: 'completed', qty: 10 }] }, true],
    ['all refills given', { refills: 1, events: [{ status: 'completed', qty: 10 }, { status: 'completed', qty: 10 }] }, false],
    ['closed', { fulfiller: 'DECLINED', events: [{ status: 'declined' }] }, false],
    ['stopped', { status: 'stopped' }, false],
  ])('%s: %s', (_n, over, can) => expect(canDispense(rxOf(over))).toBe(can));
  it('parts with decimals add up; no ordered quantity = not known, so not "all given"', () => {
    expect(fullySupplied({ quantity: { value: 0.3 }, dispensed: 0.1 + 0.2 - 1e-9 })).toBe(true);
    expect(fullySupplied({ quantity: {}, dispensed: 5 })).toBe(false);
  });
});

type Mode = 'ok' | 'hang' | 'fail' | 'slow';
/** `list` = what the worklist still says; `now` = how it is on the server. */
function pharmacy(list: Partial<Server>, now: Partial<Server> = list, read: Mode = 'ok') {
  const s = { list: { status: 'active', events: [], ...list } as Server, now: { status: 'active', events: [], ...now } as Server, read, writes: [] as Array<{ method: string; body: Record<string, unknown> }>, holdList: false };
  fetchMock.mockImplementation(async (raw: string, init: { method?: string; body?: Record<string, unknown> } = {}) => {
    const url = String(raw);
    if (init.method === 'PATCH' || (init.method === 'POST' && url.endsWith('/MedicationDispense'))) {
      s.writes.push({ method: init.method, body: init.body! });
      if (init.method === 'PATCH') s.now.fulfiller = (init.body!.extension as Array<{ valueCode: string }>)[0].valueCode ?? undefined;
      else s.now.events = [...s.now.events, { status: String(init.body!.status), qty: (init.body!.quantity as { value: number } | undefined)?.value }];
      return { data: { id: 'd' } };
    }
    if (url.includes('encountersWithMedicationRequests')) {
      return s.holdList ? never() : { data: { entry: bundle(s.list).map((resource) => ({ resource })) } };
    }
    if (url.includes('_revinclude=MedicationDispense')) {
      if (s.read === 'hang') return never();
      if (s.read === 'fail') throw refused();
      if (s.read === 'slow') await new Promise((r) => setTimeout(r, 300));
      return { data: { entry: bundle(s.now).map((resource) => ({ resource })) } };
    }
    return { data: { results: [], entry: [] } };
  });
  render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <MemoryRouter initialEntries={['/dispensing']}>
        <DispensingScreen />
      </MemoryRouter>
    </SWRConfig>,
  );
  return s;
}
const openRow = async (tab?: string) => {
  if (tab) await userEvent.click(await screen.findByRole('button', { name: new RegExp(`^${tab}`) }));
  await userEvent.click(await screen.findByRole('button', { name: /^Open Amoxicillin/ }));
  return within(await screen.findByRole('dialog'));
};
const buttons = () => within(screen.getByRole('dialog')).getAllByRole('button').map((b) => b.textContent);
const DISPENSE = { name: /^Dispense/ };
const posts = (s: { writes: Array<{ method: string }> }) => s.writes.filter((w) => w.method === 'POST').length;

describe('BUG-0542: on the screen', () => {
  it('a close that was not finished: Update status is the one main button; no Dispense, Pause or Close; after it a fresh list first', async () => {
    const s = pharmacy({ events: [{ status: 'declined' }] });
    const d = await openRow();
    expect(d.getByText('The closing was saved, but not finished. Do not dispense it.')).toBeInTheDocument();
    await waitFor(() => expect(d.getAllByRole('button', { name: 'Update status' })).toHaveLength(1));
    expect(buttons().join()).not.toMatch(/Dispense|Pause|Close prescription/);
    s.holdList = true;
    await userEvent.click(d.getByRole('button', { name: 'Update status' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(s.writes.map((w) => w.method)).toEqual(['PATCH']);
    await openRow();
    expect(within(screen.getByRole('dialog')).queryByRole('button', DISPENSE)).toBeNull();
    expect(posts(s)).toBe(0);
  });
  it('a dispense of a paused one that was not finished: settled first; the rest can be given then', async () => {
    const half: Partial<Server> = { fulfiller: 'ON_HOLD', events: [{ status: 'on-hold' }, { status: 'completed', qty: 4 }] };
    const s = pharmacy(half);
    let d = await openRow('Paused');
    expect(d.queryByRole('button', DISPENSE)).toBeNull();
    s.list = { ...s.list, fulfiller: undefined };
    await userEvent.click(d.getByRole('button', { name: 'Update status' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    d = await openRow('Dispensed');
    const again = await d.findByRole('button', { name: 'Dispense again' });
    await waitFor(() => expect(again).toBeEnabled());
    await userEvent.click(again);
    await userEvent.clear(d.getByLabelText('Quantity to dispense'));
    await userEvent.type(d.getByLabelText('Quantity to dispense'), '6');
    await userEvent.click(d.getByRole('button', { name: 'Dispense' }));
    await waitFor(() => expect(posts(s)).toBe(1));
  });
  it.each<[string, Partial<Server>, RegExp]>([
    ['closed', { fulfiller: 'DECLINED', events: [{ status: 'declined' }] }, /Closed by pharmacy/],
    ['closed but not finished', { events: [{ status: 'declined' }] }, /Do not dispense it/],
    ['all given', { events: [{ status: 'completed', qty: 10 }] }, /The whole quantity is dispensed/],
  ])('an old row, meanwhile %s on another phone: no Dispense', async (_n, now, says) => {
    pharmacy({}, now);
    const d = await openRow();
    await waitFor(() => expect(d.queryByRole('button', DISPENSE)).toBeNull());
    expect(screen.getByRole('dialog')).toHaveTextContent(says);
  });
  it('all given, on the list itself: said, no Dispense', async () => {
    pharmacy({ events: [{ status: 'completed', qty: 10 }] });
    const d = await openRow('Dispensed');
    expect(d.queryByRole('button', DISPENSE)).toBeNull();
    expect(d.getByText('For more, the patient needs a new prescription.')).toBeInTheDocument();
  });
  it('a slow check: Dispense waits for it, then works', async () => {
    const s = pharmacy({}, {}, 'slow');
    const d = await openRow();
    expect(d.getByRole('button', DISPENSE)).toBeDisabled();
    expect(d.getByText('Checking for changes…')).toBeInTheDocument();
    await waitFor(() => expect(d.getByRole('button', DISPENSE)).toBeEnabled());
    await userEvent.click(d.getByRole('button', DISPENSE));
    await userEvent.click(d.getByRole('button', { name: 'Dispense' }));
    await waitFor(() => expect(posts(s)).toBe(1));
  });
  it('the check fails: said, Try again, and Dispense is there', async () => {
    const s = pharmacy({}, {}, 'fail');
    const d = await openRow();
    expect(await d.findByText(/Could not check if this prescription was changed on another phone/)).toBeInTheDocument();
    expect(d.getByRole('button', DISPENSE)).toBeEnabled();
    s.read = 'ok';
    await userEvent.click(d.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(d.queryByText(/Could not check/)).toBeNull());
  });
  it('the check hangs: Dispense comes at the time limit, with the warning', async () => {
    jest.useFakeTimers();
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    pharmacy({}, {}, 'hang');
    await user.click(await screen.findByRole('button', { name: /^Open Amoxicillin/ }));
    const d = within(screen.getByRole('dialog'));
    expect(d.getByRole('button', DISPENSE)).toBeDisabled();
    await act(async () => void (await jest.advanceTimersByTimeAsync(SECOND_STEP_MS + 10)));
    expect(d.getByRole('button', DISPENSE)).toBeEnabled();
    expect(d.getByText(/Could not check/)).toBeInTheDocument();
  });
  // BUG-0570
  it('a part given: the step starts with what is left and says what was given; more than that is warned about, never held back', async () => {
    const s = pharmacy({ events: [{ status: 'completed', qty: 4 }] });
    const d = await openRow('Dispensed');
    const again = await d.findByRole('button', { name: 'Dispense again' });
    await waitFor(() => expect(again).toBeEnabled());
    await userEvent.click(again);
    const field = d.getByLabelText('Quantity to dispense');
    expect(field).toHaveValue('6');
    expect(screen.getByRole('dialog')).toHaveTextContent(/Already dispensed: 4/);
    expect(d.queryByText('This is more than ordered.')).toBeNull();
    await userEvent.clear(field);
    expect(field).toHaveValue(''); // an emptied field stays empty
    await userEvent.type(field, '10');
    expect(d.getByText('This is more than ordered.')).toBeInTheDocument();
    await userEvent.clear(field);
    await userEvent.type(field, '6');
    await userEvent.click(d.getByRole('button', { name: 'Dispense' }));
    await waitFor(() => expect(posts(s)).toBe(1));
    expect((s.writes[0].body.quantity as { value: number }).value).toBe(6);
  });
  it('a part given on another phone, the row is old: still what is left', async () => {
    pharmacy({}, { events: [{ status: 'completed', qty: 4 }] });
    const d = await openRow();
    await waitFor(() => expect(d.getByRole('button', DISPENSE)).toBeEnabled());
    await userEvent.click(d.getByRole('button', DISPENSE));
    expect(d.getByLabelText('Quantity to dispense')).toHaveValue('6');
  });
  it.each([
    [10, 0, 0, 10, 10],
    [10, 0, 4, 6, 6],
    [10, 1, 4, 6, 16],
    [10, 1, 10, 10, 10],
    [10, 1, 14, 6, 6],
    [0.3, 0, 0.1, 0.2, 0.2],
  ])('ordered %s, refills %s, given %s: start with %s, left %s', (value, refills, dispensed, start, left) => {
    expect(suggestedQuantity({ quantity: { value }, refills, dispensed })).toBe(start);
    expect(leftToSupply({ quantity: { value }, refills, dispensed })).toBe(left);
  });
  it('closed on another phone while the dispense step is open: nothing is sent, and it is said', async () => {
    const s = pharmacy({});
    const d = await openRow();
    await waitFor(() => expect(d.getByRole('button', DISPENSE)).toBeEnabled());
    await userEvent.click(d.getByRole('button', DISPENSE));
    s.now = { status: 'active', fulfiller: 'DECLINED', events: [{ status: 'declined' }] };
    s.holdList = true;
    await userEvent.click(d.getByRole('button', { name: 'Dispense' }));
    expect(await d.findByText(/changed on another phone\. Nothing was dispensed now/)).toBeInTheDocument();
    expect(d.queryByRole('button', DISPENSE)).toBeNull();
    expect(s.writes).toEqual([]);
  });
});

// ------------------------------------------------------------------------------------------------- 0545

const DIS = { admitted: '24 Dec 2026', discharged: '26 Dec 2026' };
const order = { uuid: 'o1', action: 'NEW', dateActivated: '2026-12-24T08:00:00.000+0000', drug: { display: 'Ondansetron 4mg', strength: '4mg', dosageForm: { display: 'Tablet' } }, concept: { display: 'Ondansetron' }, dose: 1, doseUnits: { display: 'Tablet' }, route: { display: 'Oral' }, frequency: { display: 'Twice daily' }, duration: 5, durationUnits: { display: 'Days' }, orderer: { uuid: 'prov2', display: 'D-1 - Test Orderer' } };
type Part = 'allergies' | 'meds' | 'howto' | 'appts' | 'visit' | 'note' | 'provider';
function chart(bad: Partial<Record<Part, 'fail' | 'hang'>>) {
  const posts: Array<string> = [];
  (useConfig as jest.Mock).mockReturnValue({ ...testConfig(), orders: { careSettingUuid: 'cs', drugOrderTypeUuid: 'drug' }, visitNote: { encounterTypeUuid: 'vn', noteConceptUuid: 'note', encounterRoleUuid: 'role', formUuid: '', listLimit: 20 } });
  const part = (url: string): Part | undefined =>
    url.includes('/appointments/search')
      ? 'appts'
      : url.includes('AllergyIntolerance') || url.includes('/allergy')
        ? 'allergies'
        : url.includes('/provider/')
          ? 'provider'
          : url.includes('encounterType=vn')
            ? 'note'
            : url.includes('status=ACTIVE')
              ? url.includes('asNeededCondition,orderer')
                ? 'howto'
                : 'meds'
              : url.includes('includeInactive=false')
                ? 'visit'
                : undefined;
  fetchMock.mockImplementation(async (raw: string, init?: { method?: string; body?: { obs?: Array<{ value: string }> } }) => {
    const url = String(raw);
    if (init?.method === 'POST' && url.includes('/encounter')) {
      posts.push(init.body!.obs![0].value);
      return { data: { uuid: 'n' } };
    }
    const k = part(url);
    if (k && bad[k]) return bad[k] === 'hang' ? never() : Promise.reject(refused());
    if (url.includes('/visit/v1')) return { data: { uuid: 'v1', startDatetime: '2026-12-24T08:00:00.000+0000', encounters: [{ uuid: 'e', orders: [{ ...order, orderType: { display: 'Drug Order' } }], diagnoses: [{ display: 'Gastroenteritis', rank: 1, certainty: 'CONFIRMED' }] }] } };
    if (k === 'meds' || k === 'howto') return { data: { results: [order] } };
    if (k === 'provider') return { data: { person: { display: 'Test Orderer' }, attributes: [] } };
    return { data: k === 'appts' ? [] : { results: [], entry: [] } };
  });
  return posts;
}
const app = (el: React.ReactElement) =>
  render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <MemoryRouter>{el}</MemoryRouter>
    </SWRConfig>,
  );
/** What stands on the paper: text only. */
const paper = async () => {
  const b = screen.getByRole('button', { name: 'Print or save PDF' });
  await waitFor(() => expect(b).toBeEnabled());
  await userEvent.click(b);
  const html = (document.getElementById('amrs-rx-print') as HTMLIFrameElement).srcdoc;
  return new DOMParser().parseFromString(html, 'text/html').body.textContent!;
};
const summary = (discharge: typeof DIS | undefined = DIS) => app(<VisitSummarySheet open onClose={jest.fn()} patientUuid={P} patient={{ name: [{ given: ['Test'], family: 'Paper' }] } as never} visitUuid="v1" discharge={discharge} />);
const count = (s: string, x: string) => s.split(x).length - 1;
const MEDS = 'Medicines did not load. Do not use this paper as the medicine list.';

describe('BUG-0545: the discharge summary', () => {
  it('everything loaded: no such words, the medicines with their instructions', async () => {
    chart({});
    summary();
    await screen.findByRole('list', { name: 'Medicines to take at home' });
    const p = await paper();
    expect(p).toContain('ONDANSETRON: Take 1 tablet by mouth, 2 times a day, for 5 days.');
    expect(p).not.toMatch(/did not load|may be missing/);
    expect(screen.queryByTestId('paper-gaps')).toBeNull();
  });
  it('both reads of the medicines fail: said to the patient and to the clinician, on the phone before printing, and in the saved note', async () => {
    const notes = chart({ meds: 'fail', howto: 'fail' });
    summary();
    await waitFor(() => expect(screen.getByTestId('paper-gaps')).toHaveTextContent(MEDS));
    expect(count(await paper(), MEDS)).toBe(2);
    await userEvent.type(screen.getByRole('textbox', { name: /Course in hospital/ }), 'Stable.');
    await userEvent.click(screen.getByRole('button', { name: 'Save to chart' }));
    await waitFor(() => expect(notes).toHaveLength(1));
    expect(notes[0]).toContain(`- ${MEDS}`);
    expect(notes[0]).not.toContain('- None');
  });
  it('one of the two is enough for the list; without the instructions that is said', async () => {
    chart({ meds: 'fail' });
    const a = summary();
    await screen.findByText(/ONDANSETRON: Take 1 tablet/);
    let p = await paper();
    expect(p).not.toContain(MEDS);
    expect(count(p, 'ONDANSETRON: Take 1 tablet')).toBe(2);
    a.unmount();
    chart({ howto: 'fail' });
    summary();
    await screen.findByText('Not everything loaded. The paper will say so:');
    p = await paper();
    expect(p).toContain('Medicines to take at home: Ondansetron 4mg.');
    expect(p).toContain('How to take the medicines did not load. Ask the doctor or pharmacist before you go.');
  });
  it.each<[Part, string]>([
    ['allergies', 'Allergies did not load. Tell the doctor or pharmacist about any allergy.'],
    ['appts', 'The next visit did not load. Ask us for the date.'],
    ['note', 'The saved course in hospital did not load.'],
    ['provider', 'Reg. No.: did not load'],
  ])('%s fails: said', async (part, words) => {
    chart({ [part]: 'fail' });
    summary();
    await screen.findByRole('list', { name: 'Medicines to take at home' });
    await waitFor(async () => expect(await paper()).toContain(words));
  });
  it('only the registration number is missing: said on the phone, and Try again brings it', async () => {
    chart({ provider: 'fail' });
    summary();
    expect(await screen.findByTestId('paper-gaps')).toHaveTextContent('Reg. No.: did not load');
    chart({});
    await userEvent.click(within(screen.getByTestId('paper-gaps')).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByTestId('paper-gaps')).toBeNull());
    expect(await paper()).not.toContain('did not load');
  });
  it('Try again asks the server, also when a request that failed was sent ahead', async () => {
    chart({ allergies: 'fail' });
    summary();
    await screen.findByTestId('paper-gaps');
    startEarly([allergiesUrl(P)]); // the summary behind the sheet sent the read again: it fails too
    chart({});
    await userEvent.click(within(screen.getByTestId('paper-gaps')).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByTestId('paper-gaps')).toBeNull());
  });
  it('the next visit never answers: Print is not held, and the paper says it', async () => {
    chart({ appts: 'hang' });
    summary(undefined);
    await screen.findByText(/New medicines/);
    expect(await paper()).toContain('The next visit did not load. Ask us for the date.');
    expect(screen.queryByTestId('paper-gaps')).toBeNull(); // still loading: not said as failed on the phone
  });
  it('the Hindi copy says it in Hindi to the patient and in English to the clinician', async () => {
    chart({ meds: 'fail', howto: 'fail' });
    summary();
    await screen.findByTestId('paper-gaps');
    await userEvent.click(screen.getByRole('radio', { name: 'हिन्दी' }));
    const p = await paper();
    expect(p).toContain('दवाइयाँ लोड नहीं हुईं। इस कागज़ को दवाइयों की सूची न मानें।');
    expect(count(p, MEDS)).toBe(1);
    await userEvent.click(screen.getByRole('radio', { name: 'English' }));
  });
  it('Share says it too', async () => {
    const share = jest.fn(async (_d: { text: string }) => undefined);
    Object.assign(navigator, { share });
    chart({ meds: 'fail', howto: 'fail' });
    summary();
    await screen.findByTestId('paper-gaps');
    await userEvent.click(screen.getByRole('button', { name: 'Share' }));
    expect(share.mock.calls[0][0].text).toContain(MEDS);
    delete (navigator as { share?: unknown }).share;
  });
});

describe('BUG-0545: the other papers', () => {
  it('take-home medicines: next visit, allergies and registration number', async () => {
    chart({ appts: 'fail', allergies: 'fail', provider: 'fail' });
    app(<PatientInstructionsSheet open onClose={jest.fn()} patientUuid={P} patient={{ name: [{ given: ['Test'], family: 'Paper' }] } as never} />);
    await screen.findByTestId('paper-gaps');
    const p = await paper();
    for (const x of ['The next visit did not load.', 'Allergies did not load.', 'Reg. No.: did not load']) expect(p).toContain(x);
    expect(screen.queryByText(/registration number is not set/)).toBeNull(); // nobody knows that
  });
  it('the share text of the medicines, older than a save', () => {
    const w = { title: 'Your medicines', allergies: 'Allergies', noAllergies: 'none', total: 'Total' };
    const text = rxShareText({ patientName: 'A', date: 'd', allergies: ['Penicillin'], gaps: { medicinesSome: 'loading', allergiesSome: 'loading', nextVisit: 'failed' } }, [], w);
    expect(text).toContain('Allergies: Penicillin. There may be more allergies');
    expect(text).toContain('Some medicines may be missing or changed. Do not use this paper as the medicine list.');
    expect(text).toContain('The next visit did not load.');
  });
  it('the referral letter and its note', () => {
    const r = { to: 'Cardiology', reason: 'x', urgency: 'routine' as const, medicines: [], gaps: { medicines: 'failed' as const } };
    const h = { patientName: 'A', date: 'd', allergies: [], gaps: { diagnoses: 'failed' as const, allergies: 'failed' as const }, prescriber: { name: 'Dr', notLoaded: true } };
    const w = Object.fromEntries(['title', 'to', 'urgency', 'reason', 'diagnoses', 'summary', 'medicines', 'allergies', 'noAllergies', 'allergiesUnknown', 'signature', 'regNo', 'date'].map((k) => [k, k])) as never;
    for (const text of [referralPrintHtml(h, r, w), referralNoteText(r, h)]) {
      expect(text).toContain(MEDS);
      expect(text).toContain('The diagnoses did not load, so they are not on this paper.');
      expect(text).toMatch(/Allergies did not load|not recorded or not confirmed/);
    }
    expect(referralPrintHtml(h, r, w)).toContain('regNo: did not load');
  });
  it('the saved discharge note: "None" only when that is known', () => {
    expect(dischargeNoteText({ course: 'x', homeMedicines: [] })).toContain('- None');
    expect(dischargeNoteText({ course: 'x', homeMedicines: ['A'], medicinesNote: 'Some may be missing.' })).toMatch(/- A\n- Some may be missing\./);
  });
  it('which part is missing: failed, loading, older than a save, known', () => {
    expect(gapOf({ error: new Error('x') }, 'medicines')).toEqual({ medicines: 'failed' });
    expect(gapOf({}, 'medicines')).toEqual({ medicines: 'loading' });
    expect(gapOf({ data: [1], updating: true }, 'medicines', 'medicinesSome')).toEqual({ medicinesSome: 'loading' });
    expect(gapOf({ data: null }, 'course')).toEqual({});
    expect(allergyGap({ data: [] }, { data: 'none' })).toEqual({});
    expect(allergyGap({ data: [] }, { error: new Error('x') })).toEqual({ allergies: 'failed' });
  });
});
