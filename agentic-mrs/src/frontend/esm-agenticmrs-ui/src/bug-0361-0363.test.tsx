/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// BUG-0361 (phone side): after Change dose, a missed slot of the earlier order is carried onto the new item. A Given on
// it is shown and sent at the EARLIER order's dose: module 1.7.8 puts it on the slot (`slots[].dose` / `doseUnits` /
// `route`). The 1.7.7 fallback (GET /order/{uuid}) was removed on 2026-12-24 (server 1.7.10): a carried slot without
// its dose cannot be saved as Given (never the new dose), and no order is read. A doseMismatch refusal on a carried slot shows the server's words and one tap to Not given.
// BUG-0363: a refusal in the dose sheet is scrolled into view and takes focus. The server is mocked. Synthetic data only.
import React from 'react';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SWRConfig } from 'swr';
import { openmrsFetch, useConfig, useSession } from '@openmrs/esm-framework';
import { renderInApp } from './test-utils/render';
import { PATIENT_UUID, fakePatient, testConfig } from './test-utils/fixtures';
import { MAR, type MarItem, type MarPatientDue, type MarSlot, resetMarMissingCache, resetMyDoses, slotNamesDose } from './resources/mar.resource';
import { MedicinesDue, useMarFeature } from './chart/medicines-due.component';

jest.mock('./kit/overlays.component', () => ({ ...jest.requireActual('./kit/overlays.component'), showToast: jest.fn() }));

const fetchMock = openmrsFetch as jest.Mock;
const sessionMock = useSession as jest.Mock;
const configMock = useConfig as jest.Mock;

const NOW = Date.now();
const iso = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();
const ORDER_OLD = 'aaaaaaaa-0000-4000-8000-000000000301';
const ORDER_NEW = 'aaaaaaaa-0000-4000-8000-000000000302';
const VISIT = 'bbbbbbbb-0000-4000-8000-000000000003';
const TABLET = { uuid: 'u1', display: 'Tablet' };
const PATIENT_URL = `/ws/rest/v1/agenticmrs/mar?patient=${PATIENT_UUID}`;
const isDueUrl = (u: string) => u.startsWith(`${PATIENT_URL}&from=`) && !u.includes('&to=');
const isPost = (u: string, init?: { method?: string }) => u.startsWith('/ws/rest/v1/encounter?') && init?.method === 'POST';
const isOrderRead = (u: string) => u.startsWith(`/ws/rest/v1/order/${ORDER_OLD}?`);

// the new order after Change dose: 2 tablets
const item = (over: Partial<MarItem>): MarItem => ({
  order: ORDER_NEW,
  drug: { uuid: 'd1', display: 'Acetaminophen 325 mg', strength: '325 mg', dosageForm: { uuid: 'f1', display: 'Tablet' } },
  concept: { uuid: 'c-acetaminophen', display: 'Acetaminophen' },
  dose: 2,
  doseUnits: TABLET,
  route: { uuid: 'r1', display: 'Oral' },
  frequency: { uuid: 'q1', display: 'Every hour' },
  previousOrder: ORDER_OLD,
  kind: 'SCHEDULED',
  windowMinutes: 30,
  slots: [],
  records: [],
  warnings: [],
  ...over,
});
const due = (results: Array<MarItem>): MarPatientDue => ({ patient: PATIENT_UUID, configured: true, secondCheckMode: 'off', warnings: [], counts: { overdue: 1 }, results });

// 1.7.7: the carried 14:30-style slot of the earlier order (1 tablet), no dose on the slot
const CARRIED_177: MarSlot = { scheduled: iso(-90), windowStart: iso(-120), windowEnd: iso(-60), status: 'overdue', notRecorded: true, earlierOrder: true, order: ORDER_OLD };
// 1.7.8: the same slot with the earlier order's dose
const CARRIED_178: MarSlot = { ...CARRIED_177, dose: 1, doseUnits: TABLET, route: { uuid: 'r1', display: 'Oral' }, orderNumber: 'ORD-41' };
const OWN: MarSlot = { scheduled: iso(-90), windowStart: iso(-120), windowEnd: iso(-60), status: 'overdue', notRecorded: true, order: ORDER_NEW };

type Call = { url: string; method: string; body?: unknown };
function serve(routes: (url: string, init?: { method?: string; body?: unknown }) => unknown) {
  const calls: Array<Call> = [];
  fetchMock.mockImplementation(async (url: string, init?: { method?: string; body?: unknown }) => {
    calls.push({ url, method: init?.method ?? 'GET', body: init?.body });
    const r = routes(url, init);
    if (r instanceof Promise) {
      return r;
    }
    if (r !== undefined) {
      return { data: r };
    }
    if (url.includes('/Patient/')) {
      return { data: fakePatient };
    }
    if (url.includes('AllergyIntolerance') || url.includes('/Observation')) {
      return { data: { resourceType: 'Bundle', entry: [] } };
    }
    return { data: { results: [] } };
  });
  return calls;
}
const refuse = (s: number, code?: string, message?: string) =>
  Promise.reject({ response: { status: s }, responseBody: { error: { message: message ?? '[Invalid Submission]', ...(code ? { globalErrors: [{ code, message }] } : {}) } } });
const saved = (init: { body?: unknown } | undefined) => ({ uuid: (init?.body as { uuid: string }).uuid, patient: { uuid: PATIENT_UUID }, obs: [{ concept: { uuid: MAR.group }, groupMembers: [] }] });
const EARLIER_ORDER = { uuid: ORDER_OLD, dose: 1, doseUnits: TABLET, route: { uuid: 'r1', display: 'Oral' }, orderNumber: 'ORD-41' };

function Panel() {
  const feature = useMarFeature(PATIENT_UUID);
  return feature.shown ? <MedicinesDue patientUuid={PATIENT_UUID} visit={{ uuid: VISIT } as never} feature={feature} online /> : <p>no due segment</p>;
}
const view = () => renderInApp(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><Panel /></SWRConfig>, `/patient/${PATIENT_UUID}/medicines`);
const post = (calls: Array<Call>) => calls.find((c) => c.method === 'POST')?.body as { obs: Array<{ order: string; groupMembers: Array<{ concept: string; value: unknown }> }> } | undefined;
const doseSent = (calls: Array<Call>) => post(calls)?.obs[0].groupMembers.find((m) => m.concept === MAR.doseGiven)?.value;
const orderReads = (calls: Array<Call>) => calls.filter((c) => isOrderRead(c.url));

async function openGiven() {
  await userEvent.click(await screen.findByRole('button', { name: 'Given: Acetaminophen 325 mg' }));
  const sheet = await screen.findByTestId('dose-sheet');
  await userEvent.click(within(sheet).getByRole('button', { name: 'Patient away' }));
  return sheet;
}
async function save() {
  const btn = await screen.findByRole('button', { name: /^Save: Acetaminophen 325 mg given/ });
  await waitFor(() => expect(btn).toBeEnabled());
  await userEvent.click(btn);
}

const originalScroll = Element.prototype.scrollIntoView;
let scrolled: jest.Mock;
beforeEach(() => {
  fetchMock.mockReset();
  resetMarMissingCache();
  resetMyDoses();
  scrolled = jest.fn();
  Element.prototype.scrollIntoView = scrolled;
  configMock.mockReturnValue(testConfig({ mar: { lateEntryMaxHours: 24 } }));
  sessionMock.mockReturnValue({ authenticated: true, user: { uuid: 'u-nurse', display: 'nurse1', person: { display: 'Asha Rao' }, roles: [] }, sessionLocation: { uuid: 'loc-ward', display: 'Ward A' }, currentProvider: { uuid: 'prov-1' } });
});
afterEach(() => {
  Element.prototype.scrollIntoView = originalScroll;
});

describe('BUG-0361 resource', () => {
  it('slotNamesDose: a number, or null with orderNumber (1.7.8 free text); absent, or null alone = not named', () => {
    expect(slotNamesDose(CARRIED_178)).toBe(true);
    expect(slotNamesDose({ ...CARRIED_178, dose: null, doseUnits: null })).toBe(true);
    expect(slotNamesDose(CARRIED_177)).toBe(false);
    expect(slotNamesDose({ ...CARRIED_177, dose: null })).toBe(false);
    expect(slotNamesDose(undefined)).toBe(false);
  });
});

describe('BUG-0361 phone: a carried slot is given at the earlier order dose', () => {
  it('1.7.8 (dose on the slot): shows and sends 1 Tablet, on the earlier order, without reading the order', async () => {
    const calls = serve((url, init) => (isDueUrl(url) ? due([item({ slots: [CARRIED_178] })]) : isPost(url, init) ? saved(init) : undefined));
    view();
    const sheet = await openGiven();
    expect(within(sheet).getByTestId('mar-sheet-dose')).toHaveTextContent('Dose: 1 Tablet (as ordered on the earlier order)');
    await save();
    await waitFor(() => expect(post(calls)).toBeDefined());
    expect(doseSent(calls)).toBe(1);
    expect(post(calls)!.obs[0].order).toBe(ORDER_OLD);
    expect(orderReads(calls)).toHaveLength(0);
  });

  it('no dose on a carried slot (the 1.7.7 shape, fallback removed): no order read, Save off with why, nothing sent', async () => {
    const calls = serve((url, init) => (isDueUrl(url) ? due([item({ slots: [CARRIED_177] })]) : isOrderRead(url) ? EARLIER_ORDER : isPost(url, init) ? saved(init) : undefined));
    view();
    const sheet = await openGiven();
    const err = await within(sheet).findByTestId('mar-earlier-dose-error');
    expect(err).toHaveTextContent("The list doesn't show the earlier order's dose, so this dose can't be saved here.");
    expect(within(sheet).queryByText(/Dose: 2 Tablet/)).toBeNull();
    expect(screen.getByTestId('mar-save-reason')).toHaveTextContent("Saving is off: the earlier order's dose is not in the list.");
    expect(screen.getByRole('button', { name: /^Save: Acetaminophen 325 mg given/ })).toBeDisabled();
    expect(orderReads(calls)).toHaveLength(0);
    expect(post(calls)).toBeUndefined();
  });

  it('an own slot keeps "(as ordered)" at the item dose', async () => {
    const calls = serve((url) => (isDueUrl(url) ? due([item({ slots: [OWN] })]) : undefined));
    view();
    const sheet = await openGiven();
    expect(within(sheet).getByTestId('mar-sheet-dose')).toHaveTextContent('Dose: 2 Tablet (as ordered)');
    expect(within(sheet).getByTestId('mar-sheet-dose')).not.toHaveTextContent('earlier order');
    expect(orderReads(calls)).toHaveLength(0);
  });

  it('Not given on a carried slot (1.7.7) does not read the earlier order', async () => {
    const calls = serve((url) => (isDueUrl(url) ? due([item({ slots: [CARRIED_177] })]) : undefined));
    view();
    await userEvent.click(await screen.findByRole('button', { name: 'Not given: Acetaminophen 325 mg' }));
    await screen.findByText('Why was it not given?');
    expect(orderReads(calls)).toHaveLength(0);
  });

  it('doseMismatch on a carried slot: the server words (naming the earlier dose) and one tap to Not given', async () => {
    // the 1.7.8 words, as the server sends them
    const said =
      "Not recorded. The dose given (2) is not the dose of the earlier order ORD-41 (1 Tablet, Oral administration) for the 19 Dec 14:30 dose. This dose was due before the order was changed: record the earlier order's dose, or ask the prescriber.";
    serve((url, init) => (isDueUrl(url) ? due([item({ slots: [CARRIED_178] })]) : isPost(url, init) ? refuse(400, 'agenticmrs.mar.doseMismatch', said) : undefined));
    view();
    const sheet = await openGiven();
    await save();
    expect(await within(sheet).findByText(said)).toBeInTheDocument();
    await userEvent.click(within(sheet).getByTestId('mar-switch-not-given'));
    const ng = await screen.findByTestId('dose-sheet');
    expect(within(ng).getByText('Why was it not given?')).toBeInTheDocument();
  });

  it('1.7.8 free-text earlier order (dose null + orderNumber): the nurse types the dose, no order read', async () => {
    const calls = serve((url, init) =>
      isDueUrl(url) ? due([item({ slots: [{ ...CARRIED_178, dose: null, doseUnits: null }] })]) : isPost(url, init) ? saved(init) : undefined,
    );
    view();
    const sheet = await openGiven();
    await userEvent.type(within(sheet).getByLabelText('Dose given'), '1.5');
    await save();
    await waitFor(() => expect(post(calls)).toBeDefined());
    expect(doseSent(calls)).toBe(1.5);
    expect(orderReads(calls)).toHaveLength(0);
  });

  it('1.7.8 on an own slot: the item dose, as before', async () => {
    const calls = serve((url, init) =>
      isDueUrl(url) ? due([item({ slots: [{ ...OWN, dose: 2, doseUnits: TABLET, route: { uuid: 'r1', display: 'Oral' }, orderNumber: 'ORD-42' }] })]) : isPost(url, init) ? saved(init) : undefined,
    );
    view();
    const sheet = await openGiven();
    expect(within(sheet).getByTestId('mar-sheet-dose')).toHaveTextContent('Dose: 2 Tablet (as ordered)');
    await save();
    await waitFor(() => expect(post(calls)).toBeDefined());
    expect(doseSent(calls)).toBe(2);
    expect(orderReads(calls)).toHaveLength(0);
  });

  it('BUG-0362 orderNotActive (changed to as needed) on an own slot: the server words on the list, sheet closed', async () => {
    const said = 'Not recorded. The 14:30 dose belongs to the earlier order ORD-41, which was changed to as needed at 14:40. Missed doses of the earlier schedule are not carried to an as-needed order. Ask the prescriber and record it in a note.';
    serve((url, init) => (isDueUrl(url) ? due([item({ slots: [OWN] })]) : isPost(url, init) ? refuse(400, 'agenticmrs.mar.orderNotActive', said) : undefined));
    view();
    await openGiven();
    await save();
    expect(await screen.findByText(said)).toBeInTheDocument();
    expect(screen.queryByTestId('dose-sheet')).toBeNull();
  });

  it('doseMismatch on a carried slot without words: plain words', async () => {
    serve((url, init) => (isDueUrl(url) ? due([item({ slots: [CARRIED_178] })]) : isPost(url, init) ? refuse(400, 'agenticmrs.mar.doseMismatch') : undefined));
    view();
    const sheet = await openGiven();
    await save();
    expect(await within(sheet).findByText("Not recorded. The dose given is not the earlier order's dose. Record it as Not given and ask the prescriber.")).toBeInTheDocument();
    expect(within(sheet).getByRole('button', { name: 'Record as Not given' })).toBeInTheDocument();
  });

  it('doseMismatch on an own slot: the words, no switch to Not given', async () => {
    const said = 'Not recorded. The dose given (3) is not the ordered dose (2). A different dose needs a new order from the prescriber.';
    serve((url, init) => (isDueUrl(url) ? due([item({ slots: [OWN] })]) : isPost(url, init) ? refuse(400, 'agenticmrs.mar.doseMismatch', said) : undefined));
    view();
    const sheet = await openGiven();
    await save();
    expect(await within(sheet).findByText(said)).toBeInTheDocument();
    expect(within(sheet).queryByTestId('mar-switch-not-given')).toBeNull();
  });
});

describe('BUG-0363 phone: a refusal in the sheet is scrolled into view and focused', () => {
  it('orderNotActive on a carried slot: the alert + Record as Not given are scrolled to, focus on the alert', async () => {
    serve((url, init) => (isDueUrl(url) ? due([item({ slots: [CARRIED_178] })]) : isPost(url, init) ? refuse(400, 'agenticmrs.mar.orderNotActive') : undefined));
    view();
    const sheet = await openGiven();
    await save();
    const box = await within(sheet).findByTestId('mar-sheet-problem');
    const alert = within(box).getByRole('alert');
    expect(within(box).getByTestId('mar-switch-not-given')).toBeInTheDocument();
    await waitFor(() => expect(scrolled).toHaveBeenCalled());
    expect(scrolled.mock.instances.some((el: unknown) => el === box)).toBe(true);
    expect(scrolled).toHaveBeenCalledWith({ block: 'center' });
    await waitFor(() => expect(document.activeElement).toBe(alert));
    expect(alert).toHaveAttribute('tabindex', '-1');
  });

  it('works when scrollIntoView is missing (old WebViews): focus still moves', async () => {
    Element.prototype.scrollIntoView = undefined;
    serve((url, init) => (isDueUrl(url) ? due([item({ slots: [CARRIED_178] })]) : isPost(url, init) ? refuse(400, 'agenticmrs.mar.doseMismatch') : undefined));
    view();
    const sheet = await openGiven();
    await save();
    const box = await within(sheet).findByTestId('mar-sheet-problem');
    await waitFor(() => expect(document.activeElement).toBe(within(box).getByRole('alert')));
  });
});

describe('BUG-0361 due row: a carried slot shows its own order dose, never the new one', () => {
  const hhmm = (s: string) => {
    const d = new Date(s);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  };
  const historyButton = () => screen.getByRole('button', { name: /open dose history/ });

  it('1.7.8: "HH:MM · Not recorded · earlier order · 1 Tablet"; no "2 Tablet", frequency or new instructions on the row', async () => {
    const calls = serve((url) => (isDueUrl(url) ? due([item({ slots: [CARRIED_178], dosingInstructions: 'Take 2 tablets with water' })]) : undefined));
    view();
    const line = await screen.findByTestId('mar-earlier-slot-line');
    expect(line).toHaveTextContent(`${hhmm(CARRIED_178.scheduled)} · Not recorded · earlier order · 1 Tablet`);
    expect(screen.queryByText(/2 Tablet/)).toBeNull();
    expect(screen.queryByText(/Every hour/)).toBeNull();
    expect(screen.queryByText('Take 2 tablets with water')).toBeNull();
    expect(screen.getByText('Oral')).toBeInTheDocument();
    expect(historyButton()).toHaveAccessibleName(expect.stringContaining('earlier order, 1 Tablet'));
    expect(historyButton()).not.toHaveAccessibleName(expect.stringContaining('2 Tablet'));
    expect(orderReads(calls)).toHaveLength(0);
  });

  it('1.7.7 (no dose on the slot): the carried line has no dose, the row never shows the new dose, no order read', async () => {
    const calls = serve((url) => (isDueUrl(url) ? due([item({ slots: [CARRIED_177] })]) : undefined));
    view();
    const line = await screen.findByTestId('mar-earlier-slot-line');
    // H6 (TASK-0089): a slot that was due yesterday says so; that depends on when this test runs
    const day = new Date(CARRIED_177.scheduled).toDateString() === new Date(NOW).toDateString() ? '' : 'Yesterday ';
    expect(line).toHaveTextContent(new RegExp(`^${day}${hhmm(CARRIED_177.scheduled)} · Not recorded · earlier order$`));
    expect(screen.queryByText(/2 Tablet/)).toBeNull();
    expect(historyButton()).not.toHaveAccessibleName(expect.stringContaining('2 Tablet'));
    expect(orderReads(calls)).toHaveLength(0);
  });

  it('1.7.8 free-text earlier order (dose null): no dose on the line, never the new one', async () => {
    serve((url) => (isDueUrl(url) ? due([item({ slots: [{ ...CARRIED_178, dose: null, doseUnits: null }] })]) : undefined));
    view();
    const line = await screen.findByTestId('mar-earlier-slot-line');
    expect(line).toHaveTextContent(new RegExp(`earlier order$`));
    expect(screen.queryByText(/2 Tablet/)).toBeNull();
  });

  it('an own slot keeps the order line "2 Tablet · Oral · Every hour"', async () => {
    serve((url) => (isDueUrl(url) ? due([item({ slots: [{ ...OWN, dose: 2, doseUnits: TABLET, orderNumber: 'ORD-42' }] })]) : undefined));
    view();
    expect(await screen.findByText('2 Tablet · Oral · Every hour')).toBeInTheDocument();
    expect(screen.queryByTestId('mar-earlier-slot-line')).toBeNull();
  });
});
