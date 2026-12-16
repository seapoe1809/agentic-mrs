/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { openmrsFetch, useSession } from '@openmrs/esm-framework';
import { NewOrderView, type NewOrderViewProps } from './order-new.component';
import type { DrugItem, OrderEntryConfig } from '../resources/orders.resource';
import {
  KB_ORDER_DEFAULTS,
  type OrderDefaults,
  drugPrefill,
  normaliseOrderDefaults,
  resolveOptions,
  workedOutQuantity,
} from '../resources/order-defaults';
import { ok } from '../design-gallery/fixtures';
import { renderInApp } from '../test-utils/render';

// BUG-0078: order a lab test + one tablet within the TASK-0050 step-11 budget of 12 taps (was 25). Every tap is counted
// as in TASK-0050: a tap on a control, plus a "focus" tap for a text field that does not already have the focus; typed
// characters are not taps. Orders tab + New order (2 taps) happen before this screen and are added as a constant.
// Synthetic data only; option uuids mirror the dev server's CIEL concepts (dose form "Tablet" = unit "Tablet").

const fetchMock = openmrsFetch as jest.Mock;
beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({ data: { results: [] } });
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { display: 'admin' } });
});

const ciel = (code: string) => `${code}${'A'.repeat(36 - code.length)}`;
const P1 = '00000000-0000-4000-8000-000000000078';
const TAB = ciel('1513');
const CAP = ciel('1608');
const MG = ciel('161553');
const ORAL = ciel('160240');
const IV = ciel('160242');
const DAYS = ciel('1072');
const orderConfig: OrderEntryConfig = {
  doseUnits: [
    { uuid: ciel('162335'), display: 'Ampule(s)' },
    { uuid: CAP, display: 'Capsule' },
    { uuid: MG, display: 'Milligram' },
    { uuid: ciel('162263'), display: 'Milliliter' },
    { uuid: TAB, display: 'Tablet' },
  ],
  routes: [
    { uuid: ORAL, display: 'Oral' },
    { uuid: IV, display: 'Intravenous' },
    { uuid: ciel('160243'), display: 'Intramuscular' },
    { uuid: ciel('160245'), display: 'Subcutaneous' },
    { uuid: ciel('162393'), display: 'Rectally' },
  ],
  frequencies: [
    { uuid: 'f-od', display: 'Once daily' },
    { uuid: 'f-q2h', display: 'Every two hours' },
    { uuid: 'f-bd', display: 'Twice daily' },
    { uuid: 'f-tds', display: 'Thrice daily' },
    { uuid: 'f-q6h', display: 'Every six hours' },
  ],
  durationUnits: [
    { uuid: ciel('1822'), display: 'Hours' },
    { uuid: DAYS, display: 'Days' },
    { uuid: ciel('1073'), display: 'Weeks' },
    { uuid: ciel('1074'), display: 'Months' },
  ],
  dispensingUnits: [
    { uuid: ciel('162396'), display: 'Box' },
    { uuid: CAP, display: 'Capsule' },
    { uuid: TAB, display: 'Tablet' },
  ],
};
const perDay = { 'f-od': 1, 'f-q2h': 12, 'f-bd': 2, 'f-tds': 3, 'f-q6h': 4 };
const tests = [
  { uuid: 't-wbc', display: 'White blood cells', panel: false },
  { uuid: 't-hb', display: 'Haemoglobin', panel: false },
];
const para: DrugItem = { uuid: 'dr-para', display: 'Paracetamol 500mg', strength: '500mg', form: 'Tablet', formUuid: TAB, conceptUuid: ciel('70116'), generic: 'Acetaminophen' };
const amox: DrugItem = { uuid: 'dr-amox', display: 'Amoxicillin 500mg', form: 'Capsule', formUuid: CAP, conceptUuid: 'c-amox', generic: 'Amoxicillin' };
const noForm: DrugItem = { uuid: 'dr-x', display: 'Paracetamol 300mg', conceptUuid: ciel('70116') };

function setup(over: Partial<NewOrderViewProps> = {}) {
  const onSign = jest.fn((_orders: unknown) => Promise.resolve());
  renderInApp(
    <NewOrderView
      patientUuid={P1}
      patient={{ name: [{ given: ['Ezra'], family: 'Zzfv' }], gender: 'male', birthDate: '1980-03-03', identifier: [{ value: 'TEST-0078' }] }}
      visit={ok({ uuid: 'v1', type: 'OPD visit', started: '2026-12-15T08:00:00Z' })}
      allergies={ok([{ id: 'a1', allergen: 'Penicillins', reactions: ['Rash'], severity: 'moderate' as const, highCriticality: false }])}
      online
      providerUuid="pr1"
      orderConfig={ok(orderConfig)}
      labTests={ok(tests)}
      useDrugs={(q) => {
        const w = q.trim().toLowerCase();
        return ok(w.length < 2 ? [] : [para, amox, noForm].filter((d) => d.display.toLowerCase().includes(w)));
      }}
      orderDefaults={KB_ORDER_DEFAULTS}
      frequencyPerDay={perDay}
      onSign={onSign}
      {...over}
    />,
    `/patient/${P1}/orders/new`,
  );
  return { onSign };
}

/** TASK-0050 tap counter: taps on controls + focus taps on fields that are not focused yet. */
function tapCounter() {
  const user = userEvent.setup();
  const log: Array<string> = ['Orders tab (chart)', 'New order (orders list)'];
  return {
    log,
    tap: async (el: HTMLElement, why: string) => {
      log.push(why);
      await user.click(el);
    },
    type: async (el: HTMLElement, text: string, why: string) => {
      if (document.activeElement !== el) {
        log.push(`focus ${why}`);
        await user.click(el);
      }
      await user.keyboard(text);
    },
  };
}

const chip = (group: string, name: string | RegExp) =>
  within(screen.getByRole('group', { name: group })).getByRole('button', { name });

describe('BUG-0078 order a lab + a tablet: tap count', () => {
  it('lab then medicine by switching tab: 10 taps (budget 12, was 25); one Sign, review first', async () => {
    const { onSign } = setup();
    const c = tapCounter();
    // safety info with 0 taps: the allergy in the order screen's banner
    expect(screen.getAllByText('Allergies: Penicillins').length).toBeGreaterThan(0);

    await c.type(screen.getByLabelText('Search tests'), 'white', 'test search');
    await c.tap(screen.getByRole('radio', { name: /White blood cells/ }), 'White blood cells');
    // moving on to Meds puts the finished lab order in the basket (said in a toast + the basket list)
    await c.tap(screen.getByRole('radio', { name: 'Meds' }), 'Meds');
    expect(screen.getByRole('heading', { name: 'Basket (1)' })).toBeInTheDocument();
    expect(screen.getByText('White blood cells added to the basket.')).toBeInTheDocument();
    expect(screen.getByLabelText('Search medicines')).toHaveFocus();
    await c.type(screen.getByLabelText('Search medicines'), 'paracetamol 500', 'medicine search');
    await c.tap(screen.getByRole('radio', { name: /Paracetamol 500mg/ }), 'Paracetamol 500mg');

    // the medicine's own values: unit + dispensing unit = its form (Tablet), route = knowledgebase form -> route (Oral)
    await waitFor(() => expect(chip('Route', /Oral/)).toHaveAttribute('aria-pressed', 'true'));
    expect(within(screen.getAllByRole('group', { name: 'Unit' })[0]).getByRole('button', { name: /Tablet/ })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('Filled in from the medicine (Tablet): dose unit, route, dispensing unit. Check them.')).toBeInTheDocument();
    // never invented: no dose, no frequency, no duration chosen for the clinician
    expect(screen.getByLabelText('Dose')).toHaveValue('');
    expect(within(screen.getByRole('group', { name: 'How often' })).queryAllByRole('button', { pressed: true })).toHaveLength(0);
    expect(within(screen.getByRole('group', { name: 'For how long' })).queryAllByRole('button', { pressed: true })).toHaveLength(0);
    // the dose is next: it has the focus already
    expect(screen.getByLabelText('Dose')).toHaveFocus();
    await c.type(screen.getByLabelText('Dose'), '1', 'dose');
    await c.tap(chip('How often', 'Thrice daily'), 'Thrice daily');
    await c.tap(chip('For how long', '5 days'), '5 days');
    // quantity worked out from the clinician's own entries (1 Tablet × 3 a day × 5 days), editable
    expect(screen.getByLabelText('Quantity to dispense')).toHaveValue('15');
    expect(screen.getByText('Worked out: 1 × 3 a day × 5 days. Check it.')).toBeInTheDocument();

    expect(onSign).not.toHaveBeenCalled();
    await c.tap(screen.getByRole('button', { name: 'Review 2 orders' }), 'Review 2 orders');
    // review: both orders, every value, the allergy; nothing signed yet
    expect(screen.getByRole('heading', { name: 'Check before you sign' })).toBeInTheDocument();
    expect(screen.getByText('White blood cells')).toBeInTheDocument();
    expect(screen.getByText('1 Tablet')).toBeInTheDocument();
    expect(screen.getByText('Oral')).toBeInTheDocument();
    expect(screen.getByText('Thrice daily')).toBeInTheDocument();
    expect(screen.getByText('5 Days')).toBeInTheDocument();
    expect(screen.getByText('15 Tablet')).toBeInTheDocument();
    expect(onSign).not.toHaveBeenCalled();
    await c.tap(screen.getByRole('button', { name: 'Sign 2 orders' }), 'Sign 2 orders');

    expect(onSign).toHaveBeenCalledTimes(1);
    const [lab, med] = onSign.mock.calls[0][0] as Array<Record<string, unknown>>;
    expect(lab).toMatchObject({ kind: 'lab', test: { uuid: 't-wbc' }, urgency: 'ROUTINE' });
    expect(med).toMatchObject({
      kind: 'drug',
      drug: { uuid: 'dr-para' },
      dose: 1,
      doseUnits: { uuid: TAB },
      route: { uuid: ORAL },
      frequency: { uuid: 'f-tds' },
      duration: 5,
      durationUnits: { uuid: DAYS },
      quantity: 15,
      quantityUnits: { uuid: TAB },
      asNeeded: false,
    });
    expect(c.log).toEqual([
      'Orders tab (chart)',
      'New order (orders list)',
      'focus test search',
      'White blood cells',
      'Meds',
      'Paracetamol 500mg',
      'Thrice daily',
      '5 days',
      'Review 2 orders',
      'Sign 2 orders',
    ]);
    expect(c.log.length).toBe(10);
    expect(c.log.length).toBeLessThanOrEqual(12);
  });

  it('lab then medicine with the docked "Add another": 11 taps', async () => {
    const { onSign } = setup();
    const c = tapCounter();
    await c.type(screen.getByLabelText('Search tests'), 'white', 'test search');
    await c.tap(screen.getByRole('radio', { name: /White blood cells/ }), 'White blood cells');
    // docked pair with an order on the form: Add another / Review order (no Cancel: the back chevron asks)
    const bar = screen.getByTestId('bottom-action-bar');
    expect(within(bar).getAllByRole('button').map((b) => b.textContent)).toEqual(['Add another', 'Review order']);
    await c.tap(within(bar).getByRole('button', { name: 'Add another' }), 'Add another');
    expect(screen.getByRole('heading', { name: 'Basket (1)' })).toBeInTheDocument();
    await c.tap(screen.getByRole('radio', { name: 'Meds' }), 'Meds');
    await c.type(screen.getByLabelText('Search medicines'), 'para', 'medicine search');
    await c.tap(screen.getByRole('radio', { name: /Paracetamol 500mg/ }), 'Paracetamol 500mg');
    await waitFor(() => expect(screen.getByLabelText('Dose')).toHaveFocus());
    await c.type(screen.getByLabelText('Dose'), '1', 'dose');
    await c.tap(chip('How often', 'Thrice daily'), 'Thrice daily');
    await c.tap(chip('For how long', '5 days'), '5 days');
    await c.tap(screen.getByRole('button', { name: 'Review 2 orders' }), 'Review 2 orders');
    await c.tap(screen.getByRole('button', { name: 'Sign 2 orders' }), 'Sign 2 orders');
    expect(onSign).toHaveBeenCalledTimes(1);
    expect((onSign.mock.calls[0][0] as Array<unknown>).length).toBe(2);
    expect(c.log.length).toBe(11);
  });

  it('a knowledgebase order sentence fills dose + frequency in one tap, no keyboard (none pre-selected): 10 taps', async () => {
    const withSentence: OrderDefaults = {
      ...KB_ORDER_DEFAULTS,
      sentences: [{ concept: '70116', dose: 1, doseUnit: '1513', route: '160240', frequency: 'Thrice daily' }],
    };
    const { onSign } = setup({ orderDefaults: withSentence });
    const c = tapCounter();
    await c.type(screen.getByLabelText('Search tests'), 'white', 'test search');
    await c.tap(screen.getByRole('radio', { name: /White blood cells/ }), 'White blood cells');
    await c.tap(screen.getByRole('radio', { name: 'Meds' }), 'Meds');
    await c.type(screen.getByLabelText('Search medicines'), 'para', 'medicine search');
    await c.tap(screen.getByRole('radio', { name: /Paracetamol 500mg/ }), 'Paracetamol 500mg');
    const sentence = await waitFor(() => chip('Common doses (tap to fill in)', '1 Tablet · Thrice daily'));
    expect(sentence).toHaveAttribute('aria-pressed', 'false'); // offered, not chosen
    expect(screen.getByLabelText('Dose')).toHaveValue('');
    expect(screen.getByLabelText('Dose')).not.toHaveFocus(); // the sentence chips stay visible (no keyboard)
    await c.tap(sentence, 'order sentence');
    expect(screen.getByLabelText('Dose')).toHaveValue('1');
    expect(sentence).toHaveAttribute('aria-pressed', 'true');
    await c.tap(chip('For how long', '5 days'), '5 days');
    await c.tap(screen.getByRole('button', { name: 'Review 2 orders' }), 'Review 2 orders');
    await c.tap(screen.getByRole('button', { name: 'Sign 2 orders' }), 'Sign 2 orders');
    expect(onSign).toHaveBeenCalledTimes(1);
    expect((onSign.mock.calls[0][0] as Array<Record<string, unknown>>)[1]).toMatchObject({ dose: 1, frequency: { uuid: 'f-tds' }, quantity: 15 });
    expect(c.log.length).toBe(10);
  });
});

describe('BUG-0078 safety checks kept', () => {
  it('allergy hit: alert on the form, reason required on Review before Sign (same as before)', async () => {
    setup({ allergyClasses: [{ name: 'Penicillins', words: ['penicillins', 'penicillin', 'amoxicillin'] }] });
    const user = userEvent.setup();
    await user.click(screen.getByRole('radio', { name: 'Meds' }));
    await user.keyboard('amox');
    await user.click(screen.getByRole('radio', { name: /Amoxicillin 500mg/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/patient is allergic to Penicillins/);
    await user.keyboard('1');
    await user.click(chip('How often', 'Thrice daily'));
    await user.click(chip('For how long', '5 days'));
    expect(screen.getByLabelText('Quantity to dispense')).toHaveValue('15'); // Capsule × 3 × 5
    await user.click(screen.getByRole('button', { name: 'Review order' }));
    expect(screen.getByRole('button', { name: 'Sign order' })).toBeDisabled();
    expect(screen.getByText('Choose why you are ordering despite the allergy alert.')).toBeInTheDocument();
  });

  it('paediatric weight line stays under the dose (child)', async () => {
    setup({ patient: { name: [{ given: ['Kid'], family: 'Zzfv' }], gender: 'female', birthDate: '2020-05-01', identifier: [{ value: 'TEST-0079' }] } });
    const user = userEvent.setup();
    await user.click(screen.getByRole('radio', { name: 'Meds' }));
    await user.keyboard('para');
    await user.click(screen.getByRole('radio', { name: /Paracetamol 500mg/ }));
    expect(await screen.findByTestId('paeds-weight')).toBeInTheDocument();
  });

  it('a typed quantity is never worked out over; a typed duration ("Other") works', async () => {
    setup();
    const user = userEvent.setup();
    await user.click(screen.getByRole('radio', { name: 'Meds' }));
    await user.keyboard('para');
    await user.click(screen.getByRole('radio', { name: /Paracetamol 500mg/ }));
    await waitFor(() => expect(screen.getByLabelText('Dose')).toHaveFocus());
    await user.keyboard('2');
    await user.click(chip('How often', 'Twice daily'));
    await user.click(chip('For how long', 'Other'));
    await user.type(screen.getByLabelText('For'), '2');
    await user.click(within(screen.getAllByRole('group', { name: 'Unit' })[1]).getByRole('button', { name: 'Weeks' }));
    expect(screen.getByLabelText('Quantity to dispense')).toHaveValue('56'); // 2 × 2 a day × 14 days
    await user.clear(screen.getByLabelText('Quantity to dispense'));
    await user.type(screen.getByLabelText('Quantity to dispense'), '60');
    await user.click(chip('How often', 'Thrice daily'));
    expect(screen.getByLabelText('Quantity to dispense')).toHaveValue('60');
  });

  it('no form on the drug record: nothing filled in, every choice stays the clinician\'s', async () => {
    setup();
    const user = userEvent.setup();
    await user.click(screen.getByRole('radio', { name: 'Meds' }));
    await user.keyboard('para');
    await user.click(screen.getByRole('radio', { name: /Paracetamol 300mg/ }));
    await waitFor(() => expect(screen.getByLabelText('Dose')).toHaveFocus());
    expect(screen.queryByText(/Filled in from the medicine/)).not.toBeInTheDocument();
    expect(within(screen.getByRole('group', { name: 'Route' })).queryAllByRole('button', { pressed: true })).toHaveLength(0);
    expect(screen.getByLabelText('Route')).toHaveValue('');
    await user.click(screen.getByRole('button', { name: 'Review order' }));
    expect(screen.getByText('Choose a route.')).toBeInTheDocument();
    expect(screen.getByText('Enter the quantity to dispense.')).toBeInTheDocument();
  });

  it('"More" holds every server option (2 taps for an uncommon one, as before)', async () => {
    setup();
    const user = userEvent.setup();
    await user.click(screen.getByRole('radio', { name: 'Meds' }));
    await user.keyboard('para');
    await user.click(screen.getByRole('radio', { name: /Paracetamol 500mg/ }));
    await waitFor(() => expect(chip('Route', /Oral/)).toHaveAttribute('aria-pressed', 'true'));
    await user.selectOptions(screen.getByLabelText('Route'), 'Rectally');
    expect(screen.getByLabelText('Route')).toHaveValue(ciel('162393'));
    expect(chip('Route', /Oral/)).toHaveAttribute('aria-pressed', 'false');
  });
});

describe('BUG-0078 knowledgebase order defaults', () => {
  it('the knowledgebase file: draft, cited, no order sentences until clinical sign-off', () => {
    expect(KB_ORDER_DEFAULTS.status).toBe('draft');
    expect(KB_ORDER_DEFAULTS.sentences).toEqual([]);
    expect(KB_ORDER_DEFAULTS.formRoutes.map((r) => [r.form, r.route])).toEqual([
      ['1513', '160240'],
      ['1608', '160240'],
    ]);
    expect(resolveOptions(KB_ORDER_DEFAULTS.chips.frequencies, orderConfig.frequencies).map((o) => o.display)).toEqual([
      'Once daily',
      'Twice daily',
      'Thrice daily',
      'Every six hours',
    ]);
  });

  it('prefill and quantity are look-ups and arithmetic only', () => {
    expect(drugPrefill(para, orderConfig, KB_ORDER_DEFAULTS)).toEqual({
      doseUnits: { uuid: TAB, display: 'Tablet' },
      quantityUnits: { uuid: TAB, display: 'Tablet' },
      route: { uuid: ORAL, display: 'Oral' },
    });
    expect(drugPrefill(para, orderConfig, undefined)).not.toHaveProperty('route'); // no knowledgebase row, no route
    expect(drugPrefill(noForm, orderConfig, KB_ORDER_DEFAULTS)).toEqual({});
    const days = { uuid: DAYS, display: 'Days' };
    expect(workedOutQuantity({ dose: 1, doseUnits: TAB, quantityUnits: TAB, perDay: 3, duration: 5, durationUnits: days })).toBe(15);
    expect(workedOutQuantity({ dose: 0.5, doseUnits: TAB, quantityUnits: TAB, perDay: 3, duration: 5, durationUnits: days })).toBe(8);
    expect(workedOutQuantity({ dose: 500, doseUnits: MG, quantityUnits: TAB, perDay: 3, duration: 5, durationUnits: days })).toBeUndefined();
    expect(workedOutQuantity({ dose: 1, doseUnits: TAB, quantityUnits: TAB, perDay: 3, duration: 1, durationUnits: { uuid: 'm', display: 'Months' } })).toBeUndefined();
    expect(normaliseOrderDefaults({ order_sentences: [{ concept: '1', dose: -1, dose_unit: 'x', frequency: 'y' }] }).sentences).toEqual([]);
  });
});
