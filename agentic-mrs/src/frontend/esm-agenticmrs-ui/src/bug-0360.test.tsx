/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// BUG-0360 (phone side): module 1.7.7 carries a missed slot of an earlier order in the renewal chain onto the renewed
// order's due item (`slots[].earlierOrder`, `slots[].order`). The phone labels it "earlier order", saves on that order,
// shows the orderNotActive refusal for a late Given with a one-tap switch to Not given, and treats the stored warning
// SLOT_OF_RENEWED_ORDER as information (no "another order" warning). 1.7.6 (no slot.order) is unchanged. The server is
// mocked in both shapes. Synthetic data only.
import React from 'react';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SWRConfig } from 'swr';
import { openmrsFetch, useConfig, useSession } from '@openmrs/esm-framework';
import { renderInApp } from './test-utils/render';
import { PATIENT_UUID, fakePatient, testConfig } from './test-utils/fixtures';
import {
  MAR,
  type MarItem,
  type MarPatientDue,
  type MarSlot,
  buildDoseBody,
  groupDue,
  isEarlierOrderSlot,
  otherOrderWarning,
  resetMarMissingCache,
  resetMyDoses,
  savedOnEarlierOrder,
  slotOrder,
} from './resources/mar.resource';
import { MedicinesDue, useMarFeature } from './chart/medicines-due.component';

jest.mock('./kit/overlays.component', () => ({ ...jest.requireActual('./kit/overlays.component'), showToast: jest.fn() }));

const fetchMock = openmrsFetch as jest.Mock;
const sessionMock = useSession as jest.Mock;
const configMock = useConfig as jest.Mock;

const NOW = Date.now();
const iso = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();
const hhmm = (s: string) => {
  const d = new Date(s);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};
const ORDER_OLD = 'aaaaaaaa-0000-4000-8000-000000000201';
const ORDER_NEW = 'aaaaaaaa-0000-4000-8000-000000000202';
const VISIT = 'bbbbbbbb-0000-4000-8000-000000000001';
const PATIENT_URL = `/ws/rest/v1/agenticmrs/mar?patient=${PATIENT_UUID}`;
const isDueUrl = (u: string) => u.startsWith(`${PATIENT_URL}&from=`) && !u.includes('&to=');
const isPost = (u: string, init?: { method?: string }) => u.startsWith('/ws/rest/v1/encounter?') && init?.method === 'POST';

const item = (over: Partial<MarItem>): MarItem => ({
  order: ORDER_NEW,
  drug: { uuid: 'd1', display: 'Paracetamol 500 mg', strength: '500 mg', dosageForm: { uuid: 'f1', display: 'Tablet' } },
  concept: { uuid: 'c-acetaminophen', display: 'Acetaminophen' },
  dose: 1,
  doseUnits: { uuid: 'u1', display: 'Tablet' },
  route: { uuid: 'r1', display: 'Oral' },
  frequency: { uuid: 'q1', display: 'Every 4 hours' },
  previousOrder: ORDER_OLD,
  kind: 'SCHEDULED',
  windowMinutes: 60,
  slots: [],
  records: [],
  warnings: [],
  ...over,
});
const due = (results: Array<MarItem>): MarPatientDue => ({ patient: PATIENT_UUID, configured: true, secondCheckMode: 'off', warnings: [], counts: { overdue: 1 }, results });

// 1.7.7+: the 14:30-style dose of the earlier order nobody recorded, carried onto the renewed item (with the earlier
// order's dose on the slot, 1.7.8+: the phone no longer reads the order itself, 2026-12-24)
const CARRIED: MarSlot = {
  scheduled: iso(-150),
  windowStart: iso(-210),
  windowEnd: iso(-90),
  status: 'overdue',
  notRecorded: true,
  earlierOrder: true,
  order: ORDER_OLD,
  dose: 1,
  doseUnits: { uuid: 'u1', display: 'Tablet' },
  route: { uuid: 'r1', display: 'Oral' },
  orderNumber: 'ORD-40',
};
const RENEWED = item({ slots: [CARRIED] });
// 1.7.6: the same overdue slot, no slot.order / earlierOrder
const OWN_176: MarSlot = { scheduled: iso(-150), windowStart: iso(-210), windowEnd: iso(-90), status: 'overdue', notRecorded: true };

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
const savedWith = (init: { body?: unknown } | undefined, warnings?: string) => {
  const b = init?.body as { uuid: string };
  return {
    uuid: b.uuid,
    patient: { uuid: PATIENT_UUID },
    obs: [{ concept: { uuid: MAR.group }, groupMembers: warnings ? [{ concept: { uuid: MAR.warnings }, value: warnings }] : [] }],
  };
};

function Panel() {
  const feature = useMarFeature(PATIENT_UUID);
  return feature.shown ? <MedicinesDue patientUuid={PATIENT_UUID} visit={{ uuid: VISIT } as never} feature={feature} online /> : <p>no due segment</p>;
}
const view = () =>
  renderInApp(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><Panel /></SWRConfig>, `/patient/${PATIENT_UUID}/medicines`);
const postBody = (calls: Array<Call>) => calls.find((c) => c.method === 'POST')?.body as { obs: Array<{ order: string }> } | undefined;

/** Given on the late carried slot: the late reason, then Save. */
async function saveGiven() {
  await userEvent.click(await screen.findByRole('button', { name: 'Given: Paracetamol 500 mg' }));
  const sheet = await screen.findByTestId('dose-sheet');
  await userEvent.click(within(sheet).getByRole('button', { name: 'Patient away' }));
  const save = await screen.findByRole('button', { name: /^Save: Paracetamol 500 mg given/ });
  await waitFor(() => expect(save).toBeEnabled());
  await userEvent.click(save);
  return sheet;
}
async function saveNotGiven() {
  await userEvent.click(await screen.findByRole('button', { name: 'Not given: Paracetamol 500 mg' }));
  const sheet = await screen.findByTestId('dose-sheet');
  await userEvent.click(within(sheet).getByRole('button', { name: 'Missed' }));
  const save = await screen.findByRole('button', { name: /^Save: Paracetamol 500 mg not given/ });
  await waitFor(() => expect(save).toBeEnabled());
  await userEvent.click(save);
}

beforeEach(() => {
  fetchMock.mockReset();
  resetMarMissingCache();
  resetMyDoses();
  configMock.mockReturnValue(testConfig({ mar: { lateEntryMaxHours: 24 } }));
  sessionMock.mockReturnValue({ authenticated: true, user: { uuid: 'u-nurse', display: 'nurse1', person: { display: 'Asha Rao' }, roles: [] }, sessionLocation: { uuid: 'loc-ward', display: 'Ward A' }, currentProvider: { uuid: 'prov-1' } });
});

describe('BUG-0360 resource: a carried slot of the earlier order', () => {
  it('isEarlierOrderSlot: the server flag, or a slot order other than the item; 1.7.6 (no order) and PRN = no', () => {
    const it0 = item({});
    expect(isEarlierOrderSlot(it0, CARRIED)).toBe(true);
    expect(isEarlierOrderSlot(it0, { ...OWN_176, order: ORDER_OLD })).toBe(true);
    expect(isEarlierOrderSlot(it0, { ...OWN_176, order: { uuid: ORDER_OLD } })).toBe(true);
    expect(isEarlierOrderSlot(it0, { ...OWN_176, order: ORDER_NEW })).toBe(false);
    expect(isEarlierOrderSlot(it0, OWN_176)).toBe(false);
    expect(isEarlierOrderSlot(it0, undefined)).toBe(false);
    expect(isEarlierOrderSlot(item({ kind: 'PRN' }), CARRIED)).toBe(false);
  });

  it('slotOrder: the slot order when named, else the item order', () => {
    expect(slotOrder(RENEWED, CARRIED)).toBe(ORDER_OLD);
    expect(slotOrder(RENEWED, { ...OWN_176, order: { uuid: ORDER_OLD } })).toBe(ORDER_OLD);
    expect(slotOrder(RENEWED, OWN_176)).toBe(ORDER_NEW);
    expect(slotOrder(RENEWED, undefined)).toBe(ORDER_NEW);
    expect(slotOrder(item({ kind: 'PRN' }), CARRIED)).toBe(ORDER_NEW);
  });

  it('the save body: obs.order = the earlier order for a carried slot, the item order for 1.7.6', () => {
    const body = (slot: MarSlot) =>
      buildDoseBody({ uuid: 'u-1', patientUuid: PATIENT_UUID, visitUuid: VISIT, draft: { outcome: 'not_given', item: RENEWED, slot, at: new Date(NOW), reason: 'x' } });
    expect(body(CARRIED).obs[0].order).toBe(ORDER_OLD);
    expect(body(OWN_176).obs[0].order).toBe(ORDER_NEW);
  });

  it('groupDue: a carried slot is keyed by its own order (never clashes with the item own slot)', () => {
    const g = groupDue(due([item({ slots: [CARRIED, { ...OWN_176, order: ORDER_NEW }] })]));
    const keys = g.overdue.map((e) => e.key);
    expect(new Set(keys).size).toBe(2);
    expect(keys).toContain(`slot:${ORDER_OLD}|${CARRIED.scheduled}`);
  });

  it('SLOT_OF_RENEWED_ORDER is information, not an "another order" warning', () => {
    expect(otherOrderWarning(['SLOT_OF_RENEWED_ORDER'])).toBe(false);
    expect(otherOrderWarning(['SLOT_OF_RENEWED_ORDER', 'SAME_DRUG_OTHER_ORDER'])).toBe(true);
    expect(savedOnEarlierOrder(['RECORDED_LATE', 'SLOT_OF_RENEWED_ORDER'])).toBe(true);
    expect(savedOnEarlierOrder(['RECORDED_LATE'])).toBe(false);
  });
});

describe('BUG-0360 phone: label, save, refusal', () => {
  it('the row and the dose sheet say "HH:mm · Not recorded · earlier order"', async () => {
    serve((url) => (isDueUrl(url) ? due([RENEWED]) : undefined));
    view();
    const words = `${hhmm(CARRIED.scheduled)} · Not recorded · earlier order`;
    expect(await screen.findByTestId('mar-earlier-slot-line')).toHaveTextContent(words);
    await userEvent.click(screen.getByRole('button', { name: 'Not given: Paracetamol 500 mg' }));
    const sheet = await screen.findByTestId('dose-sheet');
    expect(within(sheet).getByTestId('mar-sheet-earlier-slot')).toHaveTextContent(words);
  });

  it('1.7.6 (no slot.order): no "earlier order" label, saved on the item order', async () => {
    const calls = serve((url, init) => (isDueUrl(url) ? due([item({ slots: [OWN_176] })]) : isPost(url, init) ? savedWith(init) : undefined));
    view();
    await screen.findByText('Not recorded');
    expect(screen.queryByTestId('mar-earlier-slot-line')).toBeNull();
    await saveNotGiven();
    await waitFor(() => expect(postBody(calls)).toBeDefined());
    expect(postBody(calls)!.obs[0].order).toBe(ORDER_NEW);
  });

  it('Not given on a carried slot: saved on the earlier order; SLOT_OF_RENEWED_ORDER = an information line, no double-dose warning', async () => {
    const calls = serve((url, init) => (isDueUrl(url) ? due([RENEWED]) : isPost(url, init) ? savedWith(init, 'RECORDED_LATE;SLOT_OF_RENEWED_ORDER') : undefined));
    view();
    await saveNotGiven();
    const note = await screen.findByTestId('mar-saved-earlier-order');
    expect(note).toHaveTextContent('Saved on the earlier order. It was due before the order was changed.');
    expect(note.closest('[data-level]')).toHaveAttribute('data-level', 'success');
    expect(screen.queryByTestId('mar-saved-other-order')).toBeNull();
    expect(postBody(calls)!.obs[0].order).toBe(ORDER_OLD);
  });

  it('Given refused (orderNotActive, no words): the sheet stays open with plain words and one tap to Not given', async () => {
    serve((url, init) => (isDueUrl(url) ? due([RENEWED]) : isPost(url, init) ? refuse(400, 'agenticmrs.mar.orderNotActive') : undefined));
    view();
    const sheet = await saveGiven();
    expect(
      await within(sheet).findByText('Not recorded. This dose was due on the earlier order, before it was changed. Record it as Not given and ask the prescriber.'),
    ).toBeInTheDocument();
    await userEvent.click(within(sheet).getByTestId('mar-switch-not-given'));
    const ng = await screen.findByTestId('dose-sheet');
    expect(within(ng).getByText('Why was it not given?')).toBeInTheDocument();
    expect(within(ng).getByTestId('mar-sheet-earlier-slot')).toHaveTextContent('earlier order');
  });

  it('Given refused with the server words (also over 500): those words, the switch offered', async () => {
    const said = 'Not recorded. This dose time belongs to the earlier order, which was renewed or changed at 14:40. Record it as Not given and ask the prescriber.';
    serve((url, init) => (isDueUrl(url) ? due([RENEWED]) : isPost(url, init) ? refuse(500, 'agenticmrs.mar.orderNotActive', said) : undefined));
    view();
    const sheet = await saveGiven();
    expect(await within(sheet).findByText(said)).toBeInTheDocument();
    expect(within(sheet).getByRole('button', { name: 'Record as Not given' })).toBeInTheDocument();
  });

  it('orderNotActive on the item own slot (1.7.6 shape): unchanged, the sheet closes and the list says why', async () => {
    serve((url, init) => (isDueUrl(url) ? due([item({ slots: [OWN_176] })]) : isPost(url, init) ? refuse(400, 'agenticmrs.mar.orderNotActive') : undefined));
    view();
    await saveGiven();
    expect(await screen.findByText('Not recorded. This order is no longer active. Check All medicines.')).toBeInTheDocument();
    expect(screen.queryByTestId('dose-sheet')).toBeNull();
    expect(screen.queryByTestId('mar-switch-not-given')).toBeNull();
  });
});
