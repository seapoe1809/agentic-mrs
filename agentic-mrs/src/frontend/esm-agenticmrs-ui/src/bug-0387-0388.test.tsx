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
import { SWRConfig } from 'swr';
import { openmrsFetch, useConfig, useSession } from '@openmrs/esm-framework';
import OrderTemplatesScreen, { OrderTemplatesView } from './order-templates/order-templates-home.component';
import { MANAGE_ORDER_TEMPLATES, type TemplateApi, isOrderTemplatesKey, otBase, templatesUrl } from './resources/order-templates.resource';
import { KB_ORDER_DEFAULTS, drugPrefill, strengthAsUnit } from './resources/order-defaults';
import type { DrugItem, OrderEntryConfig } from './resources/orders.resource';
import { CredentialingHomeView } from './credentialing/credentialing-home.component';
import type { ProviderRow } from './resources/credentialing.resource';
import { ok } from './design-gallery/fixtures';
import { renderInApp } from './test-utils/render';

// BUG-0387: Settings › Order templates kept the old list after Save (the global SWR mutate misses O3's SWR provider).
// BUG-0388: two admin journeys one tap over budget: Reactivate (deactivated staff only under Inactive) and New medicine
// template (dose unit not prefilled from a "500mg" strength). Synthetic data only.

const fetchMock = openmrsFetch as jest.Mock;
const sessionMock = useSession as jest.Mock;
const configMock = useConfig as jest.Mock;
const OTHER_CONCEPT = 'c-other-0387';

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({ data: { results: [] } });
  sessionMock.mockReturnValue({
    authenticated: true,
    user: { display: 'super_admin', privileges: [{ display: MANAGE_ORDER_TEMPLATES, name: MANAGE_ORDER_TEMPLATES }], roles: [] },
  });
  configMock.mockReturnValue({ orders: { otherConceptUuid: OTHER_CONCEPT } });
});

const otherRow = (uuid: string, text: string) => ({
  uuid,
  name: text,
  description: `${text} · Routine`,
  retired: false,
  concept: { uuid: OTHER_CONCEPT, display: 'Other order' },
  drug: null,
  template: JSON.stringify({ type: 'agenticmrs/order/template/test/v1', agenticmrs: { v: 1, kind: 'other', urgency: 'ROUTINE', text, replaces: null } }),
  auditInfo: { creator: { display: 'Test Admin-One' }, dateCreated: '2026-12-24T09:00:00.000+0000' },
});

describe('BUG-0387 the list shows a saved template at once', () => {
  it('the template keys: Settings list, History and order-form picks (string or array keys)', () => {
    expect(isOrderTemplatesKey(templatesUrl())).toBe(true);
    expect(isOrderTemplatesKey(templatesUrl({ includeAll: true }))).toBe(true);
    expect(isOrderTemplatesKey(templatesUrl({ drug: 'd1' }))).toBe(true);
    expect(isOrderTemplatesKey(['amrs-paged', 'x', 10, templatesUrl()])).toBe(true);
    expect(isOrderTemplatesKey('/ws/rest/v1/order?patient=p1')).toBe(false);
  });

  it('screen inside an SWR provider (as O3 renders it): Save twice, each new template is listed without a reload', async () => {
    const stored: Array<ReturnType<typeof otherRow>> = [];
    fetchMock.mockImplementation(async (url: string, init?: { method?: string; body?: { name?: string; template?: string } }) => {
      if (url === otBase && init?.method === 'POST') {
        const tpl = JSON.parse(String(init.body?.template ?? '{}'));
        const uuid = `tpl-new-${stored.length + 1}`;
        stored.push(otherRow(uuid, tpl.agenticmrs?.text ?? String(init.body?.name)));
        return { data: { uuid } };
      }
      if (url.startsWith(otBase)) {
        return { data: { results: stored.map((r) => ({ ...r })) } };
      }
      return { data: { results: [] } };
    });
    renderInApp(
      <SWRConfig value={{ provider: () => new Map() }}>
        <OrderTemplatesScreen />
      </SWRConfig>,
      '/settings/order-templates',
    );
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Add the first template' }));
    const sheet = () => screen.getAllByRole('dialog').at(-1)!;
    await user.click(within(sheet()).getByRole('button', { name: 'Other' }));
    await user.type(within(sheet()).getByLabelText('Order words'), 'Physiotherapy review');
    await user.click(within(sheet()).getByRole('button', { name: 'Save template' }));
    // the list itself, without navigating away
    expect(await screen.findByRole('button', { name: /Physiotherapy review/ })).toBeInTheDocument();
    expect(screen.queryByText(/No order templates yet/)).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'New template' }));
    await user.click(within(sheet()).getByRole('button', { name: 'Other' }));
    await user.type(within(sheet()).getByLabelText('Order words'), 'Dressing change');
    await user.click(within(sheet()).getByRole('button', { name: 'Save template' }));
    expect(await screen.findByRole('button', { name: /Dressing change/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Physiotherapy review/ })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /Other/ })).toHaveTextContent('2');
  });
});

// ------------------------------------------------------------------------------------------------- BUG-0388

const ciel = (code: string) => `${code}${'A'.repeat(36 - code.length)}`;
const TAB = ciel('1513');
const CAP = ciel('1608');
const MG = ciel('161553');
const ML = ciel('162263');
const ORAL = ciel('160240');
const DAYS = ciel('1072');
// the dev server lists Capsule as a dispensing unit only, not as a dose unit (so the form gives no dose unit)
const cfg: OrderEntryConfig = {
  doseUnits: [
    { uuid: MG, display: 'Milligram' },
    { uuid: ML, display: 'Milliliter' },
    { uuid: TAB, display: 'Tablet' },
  ],
  routes: [{ uuid: ORAL, display: 'Oral' }],
  frequencies: [
    { uuid: 'f-od', display: 'Once daily' },
    { uuid: 'f-bd', display: 'Twice daily' },
    { uuid: 'f-tds', display: 'Thrice daily' },
  ],
  durationUnits: [{ uuid: DAYS, display: 'Days' }],
  dispensingUnits: [
    { uuid: TAB, display: 'Tablet' },
    { uuid: CAP, display: 'Capsule' },
  ],
  careSettingUuid: 'cs-out',
  drugOrderTypeUuid: 'ot-drug',
} as unknown as OrderEntryConfig;
const amox: DrugItem = { uuid: 'dr-amox', display: 'Amoxicillin 500mg', strength: '500mg', form: 'Capsule', formUuid: CAP, conceptUuid: 'c-amox', generic: 'Amoxicillin' };
const para: DrugItem = { uuid: 'dr-para', display: 'Paracetamol 500mg', strength: '500mg', form: 'Tablet', formUuid: TAB, conceptUuid: ciel('70116'), generic: 'Acetaminophen' };

describe('BUG-0388b dose unit from the product strength (shared BUG-0078 prefill)', () => {
  it('a single amount gives its unit; ratios, combinations and unknown words give nothing', () => {
    expect(strengthAsUnit('500mg', cfg.doseUnits)?.uuid).toBe(MG);
    expect(strengthAsUnit(' 500 mg ', cfg.doseUnits)?.uuid).toBe(MG);
    expect(strengthAsUnit('2.5ml', cfg.doseUnits)?.uuid).toBe(ML);
    expect(strengthAsUnit('250mg/5ml', cfg.doseUnits)).toBeUndefined();
    expect(strengthAsUnit('500 mg + 125 mg', cfg.doseUnits)).toBeUndefined();
    expect(strengthAsUnit('1 g', cfg.doseUnits)).toBeUndefined(); // Gram not listed on this server: left to the clinician
    expect(strengthAsUnit('', cfg.doseUnits)).toBeUndefined();
    expect(strengthAsUnit(undefined, cfg.doseUnits)).toBeUndefined();
  });

  it('the dosage form still comes first (Tablet); the strength only when the form is not a dose unit', () => {
    expect(drugPrefill(para, cfg, KB_ORDER_DEFAULTS).doseUnits?.uuid).toBe(TAB);
    const p = drugPrefill(amox, cfg, KB_ORDER_DEFAULTS);
    expect(p.doseUnits?.uuid).toBe(MG);
    expect(p.quantityUnits?.uuid).toBe(CAP); // dispensing unit stays the form, never the strength
    expect(drugPrefill({ ...amox, strength: undefined }, cfg, KB_ORDER_DEFAULTS).doseUnits).toBeUndefined();
  });

  it('new medicine template (Amoxicillin 500mg capsule): 8 taps + typing, unit Milligram prefilled', async () => {
    const api: TemplateApi = {
      create: jest.fn().mockResolvedValue({ uuid: 'new-1' }),
      retire: jest.fn().mockResolvedValue(undefined),
      rename: jest.fn().mockResolvedValue(undefined),
      names: jest.fn().mockResolvedValue([]),
    };
    renderInApp(
      <OrderTemplatesView
        canManage
        online
        templates={ok([])}
        useHistory={() => ok([])}
        orderConfig={ok(cfg)}
        labTests={ok([])}
        useDrugs={(q) => ok(q.trim().length < 2 ? [] : [amox, para].filter((d) => d.display.toLowerCase().includes(q.trim().toLowerCase())))}
        otherConceptUuid={OTHER_CONCEPT}
        orderDefaults={KB_ORDER_DEFAULTS}
        api={api}
        onSaved={jest.fn()}
      />,
      '/settings/order-templates',
    );
    const user = userEvent.setup();
    const log: Array<string> = ['Settings', 'Order templates'];
    const tap = async (el: HTMLElement, why: string) => {
      log.push(why);
      await user.click(el);
    };
    const sheet = () => screen.getAllByRole('dialog').at(-1)!;
    await tap(screen.getByRole('button', { name: 'Add the first template' }), 'Add the first template');
    await tap(within(sheet()).getByRole('button', { name: 'Medicine' }), 'Medicine');
    await user.click(within(sheet()).getByLabelText('Search medicines'));
    await user.keyboard('amox');
    await tap(within(sheet()).getByRole('radio', { name: /Amoxicillin 500mg/ }), 'Amoxicillin 500mg');
    await waitFor(() => expect(within(within(sheet()).getByRole('group', { name: 'Unit' })).getByRole('button', { name: /Milligram/ })).toHaveAttribute('aria-pressed', 'true'));
    await user.click(within(sheet()).getByLabelText('Dose'));
    await user.keyboard('500');
    await tap(within(within(sheet()).getByRole('group', { name: 'How often' })).getByRole('button', { name: 'Thrice daily' }), 'Thrice daily');
    await tap(within(within(sheet()).getByRole('group', { name: 'For how long' })).getByRole('button', { name: '5 days' }), '5 days');
    await tap(within(sheet()).getByRole('button', { name: 'Save template' }), 'Save template');
    await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
    const body = (api.create as jest.Mock).mock.calls[0][0];
    expect(JSON.parse(body.template).dosingInstructions.units).toEqual([expect.objectContaining({ valueCoded: MG, default: true })]);
    expect(log).toHaveLength(8);
  });
});

describe('BUG-0388a a search finds deactivated staff too (Reactivate in 6 taps)', () => {
  const ACTIVE = { state: 'credentialed' } as unknown as ProviderRow['ordering'];
  const row = (p: { uuid: string; display: string }, ordering?: ProviderRow['ordering']): ProviderRow => ({ provider: p, status: 'active', nextDue: null, alertLevel: null, ordering });
  const ROWS = [
    row({ uuid: 'p-a', display: 'Test Doctor-Two' }, ACTIVE),
    row({ uuid: 'p-c', display: 'Test Nurse-Four' }, { ...ACTIVE, state: 'deactivated' } as unknown as ProviderRow['ordering']),
    row({ uuid: 'p-d', display: 'Test Nurse-Five' }, ACTIVE),
  ];
  const alerts = ok({ counts: { expired: 0, d30: 0, d60: 0, d90: 0, total: 0 }, results: [] });

  it('no search: Active leaves deactivated staff out (as before); typed name: they are listed, marked Deactivated', async () => {
    const onOpen = jest.fn();
    renderInApp(<CredentialingHomeView alerts={alerts as never} providers={ok(ROWS)} onOpen={onOpen} orderingOn />, '/settings/credentialing');
    const staff = () => screen.getByRole('list', { name: 'Staff' });
    expect(within(staff()).queryByText('Test Nurse-Four')).not.toBeInTheDocument();
    const user = userEvent.setup();
    // tap budget (TASK-0085): Settings (1) › Credentialing (1) › type › row (1) › Reactivate (1) › reason (1) › Confirm (1)
    const log: Array<string> = ['Settings', 'Credentialing'];
    await user.click(screen.getByRole('searchbox'));
    await user.keyboard('nurse');
    expect(screen.getByRole('button', { name: 'Working here' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(staff()).getByText('Test Nurse-Five')).toBeInTheDocument();
    const off = within(staff()).getByText('Test Nurse-Four').closest('button')!;
    expect(within(off).getByText('Deactivated')).toBeInTheDocument();
    expect(within(within(staff()).getByText('Test Nurse-Five').closest('button')!).queryByText('Deactivated')).not.toBeInTheDocument();
    log.push('row');
    await user.click(off);
    expect(onOpen).toHaveBeenCalledWith('p-c');
    log.push('Reactivate', 'reason chip', 'Confirm'); // the staff page's sheet, unchanged (TASK-0085 tests)
    expect(log).toHaveLength(6);
  });

  it('Deactivated with a search still shows deactivated staff only', async () => {
    renderInApp(<CredentialingHomeView alerts={alerts as never} providers={ok(ROWS)} onOpen={jest.fn()} orderingOn />, '/settings/credentialing');
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Deactivated' }));
    await user.click(screen.getByRole('searchbox'));
    await user.keyboard('nurse');
    const staff = screen.getByRole('list', { name: 'Staff' });
    expect(within(staff).getByText('Test Nurse-Four')).toBeInTheDocument();
    expect(within(staff).queryByText('Test Nurse-Five')).not.toBeInTheDocument();
  });
});
