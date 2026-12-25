/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SWRConfig } from 'swr';
import { openmrsFetch } from '@openmrs/esm-framework';
import { NewOrderView, type NewOrderViewProps } from './chart/order-new.component';
import { type DrugItem, type OrderEntryConfig, useDrugFacts } from './resources/orders.resource';
import { KB_ORDER_DEFAULTS, drugPrefill, parseStrength, quantityAfterCorrection, strengthTypedAsCount } from './resources/order-defaults';
import { type TemplateApi, parseOrderTemplates, templatesUrl } from './resources/order-templates.resource';
import { OrderTemplatesView } from './order-templates/order-templates-home.component';
import { ok } from './design-gallery/fixtures';
import { renderInApp } from './test-utils/render';

// BUG-0397: the live Amoxicillin 500mg is a Tablet, so the unit prefills Tablet and a dose typed as the strength reads
// "500 Tablet" with no word of warning. DRAFT rule, not clinically approved. Synthetic data only.

const fetchMock = openmrsFetch as jest.Mock;
beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({ data: { results: [] } });
});

const ciel = (code: string) => `${code}${'A'.repeat(36 - code.length)}`;
const [TAB, CAP, MG, ORAL, DAYS, MONTHS] = ['1513', '1608', '161553', '160240', '1072', '1074'].map(ciel);
const P1 = '00000000-0000-4000-8000-000000000397';
// as live: Tablet is a dose unit, Capsule is a dispensing unit only
const cfg: OrderEntryConfig = {
  doseUnits: [
    { uuid: MG, display: 'Milligram' },
    { uuid: TAB, display: 'Tablet' },
  ],
  routes: [{ uuid: ORAL, display: 'Oral' }],
  frequencies: [{ uuid: 'f-tds', display: 'Thrice daily' }],
  durationUnits: [
    { uuid: DAYS, display: 'Days' },
    { uuid: MONTHS, display: 'Months' },
  ],
  dispensingUnits: [
    { uuid: TAB, display: 'Tablet' },
    { uuid: CAP, display: 'Capsule' },
  ],
};
const capCfg: OrderEntryConfig = { ...cfg, doseUnits: [...cfg.doseUnits, { uuid: CAP, display: 'Capsule' }] };
const noMg: OrderEntryConfig = { ...cfg, doseUnits: cfg.doseUnits.filter((u) => u.uuid !== MG) };
const amox: DrugItem = { uuid: 'dr-amox', display: 'Amoxicillin 500mg', strength: '500mg', form: 'Tablet', formUuid: TAB, conceptUuid: 'c-amox', generic: 'Amoxicillin' };
const lora: DrugItem = { uuid: 'dr-lora', display: 'Lorazepam 1mg', strength: '1mg', form: 'Tablet', formUuid: TAB, conceptUuid: 'c-lora' };
const capsule: DrugItem = { uuid: 'dr-cap', display: 'Cefalexin 500mg', strength: '500mg', form: 'Capsule', formUuid: CAP, conceptUuid: 'c-cef' };
const syrup: DrugItem = { uuid: 'dr-syr', display: 'Amoxicillin 250mg/5ml', strength: '250mg/5ml', form: 'Tablet', formUuid: TAB, conceptUuid: 'c-amox' };
const DRUGS = [amox, lora, capsule, syrup];

const BODY = 'This medicine is 500 mg per tablet. Check the dose and unit.';
const TITLE = '500 tablets per dose?';
const notice = () => screen.queryByText(/per dose\?/)?.closest<HTMLElement>('[data-level]') ?? null;
const chip = (g: string, name: string | RegExp, i = 0) => within(screen.getAllByRole('group', { name: g })[i]).getByRole('button', { name });

describe('BUG-0397 the rule', () => {
  const check = (d: DrugItem, dose: number | undefined, unit: string, c = cfg) => strengthTypedAsCount(d, dose, unit, c.doseUnits);

  it('live Amoxicillin 500mg (form Tablet): the prefill is still Tablet; 500 Tablet is noticed', () => {
    expect(drugPrefill(amox, cfg, KB_ORDER_DEFAULTS).doseUnits?.uuid).toBe(TAB);
    expect(check(amox, 500, TAB)).toEqual({ dose: 500, form: { uuid: TAB, display: 'Tablet' }, strength: '500 mg', strengthUnit: { uuid: MG, display: 'Milligram' } });
  });

  it('nothing for another number, the strength unit, or no dose yet', () => {
    for (const dose of [1, 2, 50, 499, 5000, undefined]) {
      expect(check(amox, dose, TAB)).toBeUndefined();
    }
    expect(check(amox, 500, MG)).toBeUndefined();
    expect(check(amox, 500, '')).toBeUndefined();
  });

  it('strength 1 (1 mg tablet): 1 Tablet is right, no notice', () => {
    expect(check(lora, 1, TAB)).toBeUndefined();
    expect(check({ ...lora, strength: '1.0 mg' }, 1, TAB)).toBeUndefined();
  });

  it('ratio, combination, unreadable or missing strength: nothing', () => {
    for (const strength of ['250mg/5ml', '250 mg + 125 mg', '250', 'mg', '1,000 mg', '', undefined]) {
      for (const dose of [1, 5, 125, 250, 1000]) {
        expect(check({ ...amox, strength }, dose, TAB)).toBeUndefined();
      }
    }
  });

  it('a capsule whose form is no dose unit here: nothing (the unit is Milligram); where it is one: noticed', () => {
    expect(drugPrefill(capsule, cfg, KB_ORDER_DEFAULTS).doseUnits?.uuid).toBe(MG);
    expect(check(capsule, 500, MG)).toBeUndefined();
    expect(check(capsule, 500, TAB)).toBeUndefined();
    expect(check(capsule, 500, CAP, capCfg)?.form.display).toBe('Capsule');
  });

  it('no strength unit on this server: the notice has only the count correction', () => {
    const c = check(amox, 500, TAB, noMg);
    expect(c).toBeDefined();
    expect(c?.strengthUnit).toBeUndefined();
  });

  it('one strength parser: number and unit; an ambiguous "1,000 mg" keeps its unit only', () => {
    expect(parseStrength('2.5 mg')).toEqual({ value: 2.5, unit: 'mg' });
    expect(parseStrength('0,125mg')).toEqual({ value: 0.125, unit: 'mg' });
    expect(parseStrength('1,000 mg')).toEqual({ unit: 'mg' });
  });

  it('quantity after a correction: worked out again, cleared, or kept when it was typed', () => {
    const was = { dose: 500, doseUnits: TAB, quantityUnits: TAB, perDay: 3, duration: 5, durationUnits: cfg.durationUnits[0] };
    const one = { dose: 1, doseUnits: TAB };
    const mg = { dose: 500, doseUnits: MG };
    expect(quantityAfterCorrection(7500, was, one)).toBe(15);
    expect(quantityAfterCorrection(7500, was, mg)).toBeUndefined();
    expect(quantityAfterCorrection(15, was, one)).toBe(15);
    expect(quantityAfterCorrection(15, was, mg)).toBe(15);
    expect(quantityAfterCorrection(7500, { ...was, perDay: undefined }, one)).toBeUndefined();
    expect(quantityAfterCorrection(2, { ...was, quantityUnits: 'box' }, mg)).toBe(2);
  });
});

// ------------------------------------------------------------------------------------------------- order form + review

const row = (dose: number, over: Record<string, unknown> = {}) => ({
  uuid: 'tpl-amox',
  name: 'Amox standard',
  description: '500 Tablet',
  retired: false,
  concept: { uuid: 'c-amox', display: 'Amoxicillin' },
  drug: { uuid: 'dr-amox', display: 'Amoxicillin 500mg', strength: '500mg', dosageForm: { uuid: TAB, display: 'Tablet' } },
  template: JSON.stringify({
    type: 'https://schemas.openmrs.org/order/template/medication/simple/v1',
    dosingInstructions: { dose: [{ value: dose, default: true }], units: [{ valueCoded: TAB, default: true }], route: [{ valueCoded: ORAL }], frequency: [{ valueCoded: 'f-tds' }] },
    agenticmrs: { v: 1, kind: 'drug', duration: 5, durationUnits: DAYS, ...over },
  }),
});

function order(over: Partial<NewOrderViewProps> = {}, rows: Array<unknown> = []) {
  const onSign = jest.fn((_o: unknown) => Promise.resolve());
  const all = parseOrderTemplates({ results: rows }, 'c-other');
  renderInApp(
    <NewOrderView
      patientUuid={P1}
      patient={{ name: [{ given: ['Test'], family: 'Zz0397' }], gender: 'male', birthDate: '1980-03-03', identifier: [{ value: 'TEST-0397' }] }}
      visit={ok({ uuid: 'v1', type: 'OPD visit', started: '2026-12-24T08:00:00Z' })}
      allergies={ok([])}
      online
      providerUuid="pr1"
      orderConfig={ok(cfg)}
      labTests={ok([])}
      useDrugs={(q) => ok(q.trim().length < 2 ? [] : DRUGS.filter((d) => d.display.toLowerCase().includes(q.trim().toLowerCase())))}
      orderDefaults={KB_ORDER_DEFAULTS}
      frequencyPerDay={{ 'f-tds': 3 }}
      useOrderTemplatePicks={(key) => ok(key ? all : [])}
      initialKind="drug"
      onSign={onSign}
      {...over}
    />,
    `/patient/${P1}/orders/new`,
  );
  return { onSign, user: userEvent.setup() };
}
type U = ReturnType<typeof userEvent.setup>;
async function pick(user: U, name: string) {
  await user.type(screen.getByLabelText('Search medicines'), name);
  await user.click(screen.getByRole('radio', { name: new RegExp(name) }));
  await waitFor(() => expect(screen.getByLabelText('Dose')).toBeInTheDocument());
}
async function amox500(user: U) {
  await pick(user, 'Amoxicillin 500mg');
  await user.type(screen.getByLabelText('Dose'), '500');
  await user.click(chip('How often', 'Thrice daily'));
  await user.click(chip('For how long', '5 days'));
}
const signed = (onSign: jest.Mock) => (onSign.mock.calls[0][0] as Array<Record<string, unknown>>)[0];

describe('BUG-0397 order form', () => {
  it('500 typed on the prefilled Tablet: the notice, and nothing is changed', async () => {
    const { user } = order();
    await amox500(user);
    expect(chip('Unit', /Tablet/)).toHaveAttribute('aria-pressed', 'true');
    expect(notice()).toHaveTextContent(TITLE);
    expect(notice()).toHaveTextContent(BODY);
    expect(notice()).toHaveAttribute('role', 'status');
    expect(within(notice()!).getAllByRole('button').map((b) => b.textContent)).toEqual(['Change to 1 Tablet', 'Change to 500 Milligram']);
    expect(screen.getByLabelText('Dose')).toHaveValue('500');
    expect(screen.getByLabelText('Quantity to dispense')).toHaveValue('7500');
  });

  it('never blocks: Review and Sign go through with the notice showing', async () => {
    const { user, onSign } = order();
    await amox500(user);
    await user.click(screen.getByRole('button', { name: 'Review order' }));
    expect(screen.getByRole('heading', { name: 'Check before you sign' })).toBeInTheDocument();
    expect(notice()).toHaveTextContent(TITLE);
    const sign = screen.getByRole('button', { name: 'Sign order' });
    expect(sign).toBeEnabled();
    await user.click(sign);
    expect(signed(onSign)).toMatchObject({ dose: 500, doseUnits: { uuid: TAB }, quantity: 7500 });
  });

  it('Change to 1 Tablet: dose 1, quantity worked out again, focus on the line that says so', async () => {
    const { user } = order();
    await amox500(user);
    await user.click(screen.getByRole('button', { name: 'Change to 1 Tablet' }));
    expect(screen.getByLabelText('Dose')).toHaveValue('1');
    expect(chip('Unit', /Tablet/)).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() => expect(screen.getByLabelText('Quantity to dispense')).toHaveValue('15'));
    expect(notice()).toBeNull();
    expect(screen.getByText(/Dose changed to 1 Tablet\./)).toHaveFocus();
    await user.type(screen.getByLabelText('Dose'), '0');
    expect(screen.queryByText(/Dose changed to/)).not.toBeInTheDocument();
  });

  it('Change to 500 Milligram: unit changes, the 7500 is not kept', async () => {
    const { user } = order();
    await amox500(user);
    await user.click(screen.getByRole('button', { name: 'Change to 500 Milligram' }));
    expect(screen.getByLabelText('Dose')).toHaveValue('500');
    expect(chip('Unit', /Milligram/)).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() => expect(screen.getByLabelText('Quantity to dispense')).toHaveValue(''));
    expect(notice()).toBeNull();
  });

  it('a quantity the clinician typed is kept', async () => {
    const { user } = order();
    await amox500(user);
    await user.clear(screen.getByLabelText('Quantity to dispense'));
    await user.type(screen.getByLabelText('Quantity to dispense'), '15');
    await user.click(screen.getByRole('button', { name: 'Change to 500 Milligram' }));
    expect(screen.getByLabelText('Quantity to dispense')).toHaveValue('15');
  });

  it.each([
    ['Lorazepam 1mg', '1'],
    ['Amoxicillin 250mg/5ml', '250'],
    ['Cefalexin 500mg', '500'],
  ])('%s with dose %s: no notice', async (name, dose) => {
    const { user } = order();
    await pick(user, name);
    await user.type(screen.getByLabelText('Dose'), dose);
    expect(notice()).toBeNull();
  });

  it('a stored template with 500 Tablet: the notice as soon as it is picked (its fixed quantity goes with the correction)', async () => {
    const { user } = order({}, [row(500, { quantity: 7500, quantityUnits: TAB })]);
    await pick(user, 'Amoxicillin 500mg');
    expect(notice()).toBeNull();
    await user.click(await waitFor(() => chip('Templates (tap to fill in)', /Amox standard/)));
    expect(notice()).toHaveTextContent(TITLE);
    expect(screen.getByLabelText('Quantity to dispense')).toHaveValue('7500');
    await user.click(screen.getByRole('button', { name: 'Change to 1 Tablet' }));
    await waitFor(() => expect(screen.getByLabelText('Quantity to dispense')).toHaveValue('15'));
  });
});

describe('BUG-0397 review', () => {
  it('Change to 1 Tablet on the review: stays there, quantity 15, Sign sends it', async () => {
    const { user, onSign } = order();
    await amox500(user);
    await user.click(screen.getByRole('button', { name: 'Review order' }));
    await user.click(screen.getByRole('button', { name: 'Change to 1 Tablet' }));
    expect(screen.getByRole('heading', { name: 'Check before you sign' })).toBeInTheDocument();
    expect(notice()).toBeNull();
    expect(screen.getByText('Dose changed to 1 Tablet. Check the quantity to dispense too.')).toHaveFocus();
    expect(screen.getByText('15 Tablet')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Sign order' }));
    expect(signed(onSign)).toMatchObject({ dose: 1, doseUnits: { uuid: TAB }, quantity: 15 });
  });

  it('Change to 500 Milligram on the review: back on the form for the quantity (7500 never kept), then signed', async () => {
    const { user, onSign } = order();
    await amox500(user);
    await user.click(screen.getByRole('button', { name: 'Review order' }));
    await user.click(screen.getByRole('button', { name: 'Change to 500 Milligram' }));
    const qty = screen.getByLabelText('Quantity to dispense');
    expect(qty).toHaveValue('');
    expect(qty).toHaveFocus();
    expect(screen.getByText('Enter the quantity to dispense.')).toBeInTheDocument();
    await user.type(qty, '15');
    await user.click(screen.getByRole('button', { name: 'Review order' }));
    await user.click(screen.getByRole('button', { name: 'Sign order' }));
    expect(signed(onSign)).toMatchObject({ dose: 500, doseUnits: { uuid: MG }, quantity: 15, quantityUnits: { uuid: TAB } });
  });

  const seeded = {
    id: 'b1',
    draft: {
      kind: 'drug' as const,
      drug: { uuid: 'dr-amox', display: 'Amoxicillin 500mg' },
      dose: 500,
      doseUnits: cfg.doseUnits[1],
      route: cfg.routes[0],
      frequency: cfg.frequencies[0],
      duration: 5,
      durationUnits: cfg.durationUnits[0],
      quantity: 7500,
      quantityUnits: cfg.dispensingUnits[0],
      asNeeded: false,
    },
  };
  it('a request to cosign carries no strength: it is read by uuid, then the notice shows', () => {
    const asked: Array<Array<string>> = [];
    order({ seedBasket: [seeded], reviewMode: 'cosign', useDrugFacts: (ids) => (asked.push(ids), ids.length ? { 'dr-amox': amox } : {}) });
    expect(asked).toContainEqual(['dr-amox']);
    expect(notice()).toHaveTextContent(TITLE);
    expect(screen.getByRole('button', { name: 'Cosign order' })).toBeEnabled();
  });

  it('useDrugFacts: one read per medicine; one that fails is left out', async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes('dr-amox')) {
        return { data: { uuid: 'dr-amox', display: 'Amoxicillin 500mg', strength: '500mg', dosageForm: { uuid: TAB, display: 'Tablet' } } };
      }
      throw new Error('404');
    });
    const wrapper = ({ children }: { children: React.ReactNode }) => <SWRConfig value={{ provider: () => new Map() }}>{children}</SWRConfig>;
    const { result } = renderHook(() => useDrugFacts(['dr-amox', 'dr-gone', 'dr-amox']), { wrapper });
    await waitFor(() => expect(Object.keys(result.current)).toEqual(['dr-amox']));
    expect(result.current['dr-amox']).toMatchObject({ strength: '500mg', formUuid: TAB });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

// ------------------------------------------------------------------------------------------------- template form

describe('BUG-0397 order-template form', () => {
  function home(rows: Array<unknown>) {
    const api = {
      create: jest.fn().mockResolvedValue({ uuid: 'new-1' }),
      retire: jest.fn().mockResolvedValue(undefined),
      rename: jest.fn().mockResolvedValue(undefined),
      names: jest.fn().mockResolvedValue([]),
    } as unknown as TemplateApi;
    const all = parseOrderTemplates({ results: rows }, 'c-other');
    renderInApp(
      <OrderTemplatesView
        canManage
        online
        templates={ok(all)}
        useHistory={() => ok(all)}
        orderConfig={ok(cfg)}
        labTests={ok([])}
        useDrugs={(q) => ok(q.trim().length < 2 ? [] : DRUGS.filter((d) => d.display.toLowerCase().includes(q.trim().toLowerCase())))}
        otherConceptUuid="c-other"
        orderDefaults={KB_ORDER_DEFAULTS}
        api={api}
        onSaved={jest.fn()}
      />,
      '/settings/order-templates',
    );
    return { api, user: userEvent.setup() };
  }
  const saved = (api: TemplateApi) => JSON.parse((api.create as jest.Mock).mock.calls[0][0].template).dosingInstructions;

  async function newAmox(user: U) {
    await user.click(screen.getByRole('button', { name: 'Add the first template' }));
    await user.click(screen.getByRole('button', { name: 'Medicine' }));
    await pick(user, 'Amoxicillin 500mg');
    await user.type(screen.getByLabelText('Dose'), '500');
    await user.click(chip('How often', 'Thrice daily'));
  }

  it('new template: the notice shows and Save still saves what was typed', async () => {
    const { api, user } = home([]);
    await newAmox(user);
    expect(notice()).toHaveTextContent(TITLE);
    await user.click(screen.getByRole('button', { name: 'Save template' }));
    await waitFor(() => expect(api.create).toHaveBeenCalled());
    expect(saved(api)).toMatchObject({ dose: [{ value: 500 }], units: [{ valueCoded: TAB }] });
  });

  it.each([
    ['Change to 1 Tablet', 1, TAB],
    ['Change to 500 Milligram', 500, MG],
  ])('%s, then Save', async (name, dose, unit) => {
    const { api, user } = home([]);
    await newAmox(user);
    await user.click(screen.getByRole('button', { name }));
    expect(notice()).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Save template' }));
    await waitFor(() => expect(api.create).toHaveBeenCalled());
    expect(saved(api)).toMatchObject({ dose: [{ value: dose }], units: [{ valueCoded: unit }] });
  });

  it('Edit of a stored "500 Tablet" template: the notice is there on opening', async () => {
    const { user } = home([row(500)]);
    expect(templatesUrl()).toContain('drug:(uuid,display,strength,dosageForm:(uuid,display))');
    await user.click(screen.getByRole('button', { name: /Amox standard/ }));
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    expect(await screen.findByLabelText('Dose')).toHaveValue('500');
    expect(notice()).toHaveTextContent(TITLE);
  });
});
