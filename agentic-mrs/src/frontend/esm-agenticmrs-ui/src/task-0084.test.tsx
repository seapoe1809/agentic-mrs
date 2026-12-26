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
import { resetCurrencyForTests } from './resources/list-currency';
import { NewOrderView, type NewOrderViewProps } from './chart/order-new.component';
import type { DrugItem, LabTest, OrderEntryConfig } from './resources/orders.resource';
import { KB_ORDER_DEFAULTS, type OrderDefaults } from './resources/order-defaults';
import {
  MANAGE_ORDER_TEMPLATES,
  O3_DRUG_TEMPLATE_TYPE,
  type OrderTemplate,
  type TemplateApi,
  canManageOrderTemplates,
  checkTemplateForm,
  cleanNumber,
  emptyTemplateForm,
  formFromTemplate,
  numberText,
  otBase,
  parseOrderTemplate,
  parseOrderTemplates,
  TemplateNameInUseError,
  oldVersionName,
  saveTemplate,
  suggestedName,
  templateJson,
  templatePicks,
  templatesUrl,
  versionChain,
} from './resources/order-templates.resource';
import OrderTemplatesEntry from './order-templates/settings-entry.component';
import { OrderTemplatesView, type OrderTemplatesViewProps } from './order-templates/order-templates-home.component';
import { SettingsView } from './screens/settings.component';
import { mockEngineSettingsClient } from './assistant/settings-client';
import { ok } from './design-gallery/fixtures';
import { renderInApp } from './test-utils/render';

// TASK-0084 admin-built standard order templates (Settings › Order templates) shown as one-tap picks on the order form.
// Synthetic data only (option uuids mirror the dev server's CIEL concepts). Templates only PREFILL: nothing is
// pre-selected, the clinician reviews and signs, allergy / duplicate / basket checks run exactly as without a template.

const fetchMock = openmrsFetch as jest.Mock;
const sessionMock = useSession as jest.Mock;
beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({ data: { results: [] } });
  sessionMock.mockReturnValue({ authenticated: true, user: { display: 'admin' } });
});

const ciel = (code: string) => `${code}${'A'.repeat(36 - code.length)}`;
const P1 = '00000000-0000-4000-8000-000000000084';
const TAB = ciel('1513');
const CAP = ciel('1608');
const MG = ciel('161553');
const ORAL = ciel('160240');
const IV = ciel('160242');
const DAYS = ciel('1072');
const OTHER_CONCEPT = 'c-other-0084';
const cfg: OrderEntryConfig = {
  doseUnits: [
    { uuid: CAP, display: 'Capsule' },
    { uuid: MG, display: 'Milligram' },
    { uuid: TAB, display: 'Tablet' },
  ],
  routes: [
    { uuid: ORAL, display: 'Oral' },
    { uuid: IV, display: 'Intravenous' },
  ],
  frequencies: [
    { uuid: 'f-od', display: 'Once daily' },
    { uuid: 'f-bd', display: 'Twice daily' },
    { uuid: 'f-tds', display: 'Thrice daily' },
  ],
  durationUnits: [
    { uuid: DAYS, display: 'Days' },
    { uuid: ciel('1073'), display: 'Weeks' },
  ],
  dispensingUnits: [
    { uuid: CAP, display: 'Capsule' },
    { uuid: TAB, display: 'Tablet' },
  ],
};
const perDay = { 'f-od': 1, 'f-bd': 2, 'f-tds': 3 };
const tests: Array<LabTest> = [
  { uuid: 't-wbc', display: 'White blood cells', panel: false },
  { uuid: 't-hb', display: 'Haemoglobin', panel: false },
];
const para: DrugItem = { uuid: 'dr-para', display: 'Paracetamol 500mg', strength: '500mg', form: 'Tablet', formUuid: TAB, conceptUuid: ciel('70116'), generic: 'Acetaminophen' };
const amox: DrugItem = { uuid: 'dr-amox', display: 'Amoxicillin 500mg', form: 'Capsule', formUuid: CAP, conceptUuid: 'c-amox', generic: 'Amoxicillin' };

const drugRow = (over: Record<string, unknown> = {}, tpl: Record<string, unknown> = {}) => ({
  uuid: 'tpl-para-1',
  name: 'Paracetamol 1 tablet thrice daily 5 days',
  description: '1 Tablet · Oral · Thrice daily · 5 Days',
  retired: false,
  concept: { uuid: para.conceptUuid, display: 'Acetaminophen' },
  drug: { uuid: para.uuid, display: para.display },
  template: JSON.stringify({
    type: O3_DRUG_TEMPLATE_TYPE,
    dosingType: 'org.openmrs.SimpleDosingInstructions',
    dosingInstructions: {
      dose: [{ value: 1, default: true }],
      units: [{ valueCoded: TAB, value: 'Tablet', default: true }],
      route: [{ valueCoded: ORAL, value: 'Oral', default: true }],
      frequency: [{ valueCoded: 'f-tds', value: 'Thrice daily', default: true }],
      asNeeded: false,
      asNeededCondition: null,
    },
    agenticmrs: { v: 1, kind: 'drug', duration: 5, durationUnits: DAYS, replaces: null },
    ...tpl,
  }),
  auditInfo: { creator: { display: 'Test Admin-One' }, dateCreated: '2026-12-24T09:00:00.000+0000' },
  ...over,
});
const labRow = (over: Record<string, unknown> = {}) => ({
  uuid: 'tpl-wbc-1',
  name: 'White blood cells STAT',
  description: 'STAT',
  retired: false,
  concept: { uuid: 't-wbc', display: 'White blood cells' },
  drug: null,
  template: JSON.stringify({ type: 'agenticmrs/order/template/test/v1', agenticmrs: { v: 1, kind: 'lab', urgency: 'STAT', instructions: 'fasting', replaces: null } }),
  auditInfo: { creator: { display: 'Test Admin-One' }, dateCreated: '2026-12-24T09:00:00.000+0000' },
  ...over,
});
const otherRow = (over: Record<string, unknown> = {}) => ({
  uuid: 'tpl-physio-1',
  name: 'Physiotherapy review',
  description: 'Physiotherapy review · Routine',
  retired: false,
  concept: { uuid: OTHER_CONCEPT, display: 'Other order' },
  drug: null,
  template: JSON.stringify({ type: 'agenticmrs/order/template/test/v1', agenticmrs: { v: 1, kind: 'other', urgency: 'ROUTINE', text: 'Physiotherapy review', replaces: null } }),
  auditInfo: { creator: { display: 'Test Admin-One' }, dateCreated: '2026-12-24T09:00:00.000+0000' },
  ...over,
});
const parsed = (raw: unknown) => parseOrderTemplate(raw, OTHER_CONCEPT)!;

// ------------------------------------------------------------------------------------------------- resource

describe('TASK-0084 template parse', () => {
  it('reads a drug row (O3 simple drug template + our block), a lab row and an Other row', () => {
    const d = parsed(drugRow());
    expect(d).toMatchObject({ kind: 'drug', drug: { uuid: 'dr-para' }, concept: { uuid: para.conceptUuid }, created: { by: 'Test Admin-One' } });
    expect(d.dosing).toEqual({ dose: 1, doseUnits: TAB, route: ORAL, frequency: 'f-tds', duration: 5, durationUnits: DAYS, asNeeded: false });
    expect(parsed(labRow())).toMatchObject({ kind: 'lab', test: { urgency: 'STAT', instructions: 'fasting' } });
    expect(parsed(otherRow())).toMatchObject({ kind: 'other', test: { urgency: 'ROUTINE', text: 'Physiotherapy review' } });
  });

  it('a stock O3 drug template (no agenticmrs block) is read as a drug template', () => {
    const raw = drugRow({}, { agenticmrs: undefined });
    expect(parsed(raw)).toMatchObject({ kind: 'drug', dosing: { dose: 1, frequency: 'f-tds' } });
  });

  it('bad rows are dropped, never guessed', () => {
    const rows = [
      drugRow({ uuid: 'bad-json', template: '{not json' }),
      drugRow({ uuid: 'no-drug', drug: null }),
      drugRow({ uuid: 'no-concept', concept: null }),
      labRow({ uuid: 'lab-with-drug', drug: { uuid: 'dr-para' } }),
      otherRow({ uuid: 'other-no-text', template: JSON.stringify({ agenticmrs: { kind: 'other', urgency: 'ROUTINE' } }) }),
      otherRow({ uuid: 'other-wrong-concept', concept: { uuid: 'c-x' } }),
      drugRow({ uuid: 'no-kind', template: JSON.stringify({ type: 'x' }) }),
      drugRow({ uuid: 'ok' }),
    ];
    expect(parseOrderTemplates({ results: rows }, OTHER_CONCEPT).map((t) => t.uuid)).toEqual(['ok']);
    // a dose that is not a number > 0 is left out (the field stays empty)
    const zero = parsed(drugRow({}, { dosingInstructions: { dose: [{ value: 0 }], frequency: [{ valueCoded: 'f-bd' }] } }));
    expect(zero.dosing?.dose).toBeUndefined();
  });

  it('retired rows carry who / when / why from the stock audit columns', () => {
    const r = parsed(
      drugRow({
        retired: true,
        auditInfo: { creator: { display: 'A' }, dateCreated: '2026-12-24T09:00:00.000+0000', retiredBy: { display: 'B' }, dateRetired: '2026-12-24T10:00:00.000+0000', retireReason: 'replaced by tpl-2' },
      }),
    );
    expect(r.retiredInfo).toEqual({ by: 'B', at: '2026-12-24T10:00:00.000+0000', reason: 'replaced by tpl-2' });
  });

  it('picks keep only coded values the server lists (unknown uuids dropped, field left empty)', () => {
    const t = parsed(
      drugRow({}, { dosingInstructions: { dose: [{ value: 2, default: true }], units: [{ valueCoded: 'gone-unit' }], frequency: [{ valueCoded: 'f-bd' }], route: [{ valueCoded: 'gone-route' }] } }),
    );
    const [p] = templatePicks([t], { drug: 'dr-para' }, cfg);
    expect(p).toMatchObject({ dose: 2, frequency: { uuid: 'f-bd' } });
    expect(p.doseUnits).toBeUndefined();
    expect(p.route).toBeUndefined();
  });

  it('picks: only active templates of that orderable, A-Z', () => {
    const rows = [
      parsed(drugRow({ uuid: 'b', name: 'B para' })),
      parsed(drugRow({ uuid: 'a', name: 'A para' })),
      parsed(drugRow({ uuid: 'r', name: 'Retired para', retired: true })),
      parsed(drugRow({ uuid: 'x', name: 'Amox', drug: { uuid: 'dr-amox' } })),
      parsed(labRow()),
    ];
    expect(templatePicks(rows, { drug: 'dr-para' }, cfg).map((p) => p.key)).toEqual(['a', 'b']);
    expect(templatePicks(rows, { concept: 't-wbc', kind: 'lab' }, cfg).map((p) => p.key)).toEqual(['tpl-wbc-1']);
    expect(templatePicks(rows, null, cfg)).toEqual([]);
  });

  it('REST urls: the probed stock params (drug=, concept=, includeAll=true), never purge', () => {
    expect(templatesUrl({ drug: 'dr-para' })).toMatch(new RegExp(`^${otBase.replace(/[/.]/g, '\\$&')}\\?drug=dr-para&v=custom:`));
    expect(templatesUrl({ concept: 't-wbc' })).toContain('concept=t-wbc');
    expect(templatesUrl({ includeAll: true })).toContain('includeAll=true');
    expect(templatesUrl({ includeAll: true })).not.toContain('purge');
  });

  it('template JSON: O3 drug shape (stock O3 can read it) + our block; test / other type', () => {
    const j = JSON.parse(templateJson('drug', { dose: 500, doseUnits: MG, route: ORAL, frequency: 'f-bd', duration: 5, durationUnits: DAYS, asNeeded: true, asNeededFor: 'pain' }, { cfg, replaces: 'old-1' }));
    expect(j.type).toBe(O3_DRUG_TEMPLATE_TYPE);
    expect(j.dosingType).toBe('org.openmrs.SimpleDosingInstructions');
    expect(j.dosingInstructions.dose).toEqual([{ value: 500, default: true }]);
    expect(j.dosingInstructions.units).toEqual([{ valueCoded: MG, value: 'Milligram', default: true }]);
    expect(j.dosingInstructions.frequency).toEqual([{ valueCoded: 'f-bd', value: 'Twice daily', default: true }]);
    expect(j.dosingInstructions).toMatchObject({ asNeeded: true, asNeededCondition: 'pain' });
    expect(j.agenticmrs).toEqual({ v: 1, kind: 'drug', duration: 5, durationUnits: DAYS, replaces: 'old-1' });
    expect(JSON.parse(templateJson('other', { urgency: 'STAT', text: 'Physio' }))).toEqual({
      type: 'agenticmrs/order/template/test/v1',
      agenticmrs: { v: 1, kind: 'other', urgency: 'STAT', text: 'Physio', replaces: null },
    });
  });
});

describe('TASK-0084 form checks (deterministic, before Save)', () => {
  const med = () => ({ ...emptyTemplateForm('drug'), drug: para, dose: '500', doseUnits: MG, route: ORAL, frequency: 'f-bd', name: 'Para 500' });

  it('numbers: no trailing zero, leading zero kept, > 0 and finite only', () => {
    expect(cleanNumber('5.0')).toBe(5);
    expect(numberText(cleanNumber('5.0'))).toBe('5');
    expect(numberText(cleanNumber('.5'))).toBe('0.5');
    expect(numberText(0.1 + 0.2)).toBe('0.3');
    for (const bad of ['0', '-1', 'abc', '1e400', '', '1..2']) {
      expect(cleanNumber(bad)).toBeUndefined();
    }
  });

  it('a complete medicine template passes; dose > 0, unit, frequency, product needed', () => {
    expect(checkTemplateForm(med(), cfg, []).errors).toEqual({});
    expect(checkTemplateForm({ ...med(), dose: '0' }, cfg, []).errors.dose).toBe('doseInvalid');
    expect(checkTemplateForm({ ...med(), dose: '' }, cfg, []).errors.dose).toBe('doseRequired');
    expect(checkTemplateForm({ ...med(), drug: null }, cfg, []).errors.drug).toBe('productRequired');
    expect(checkTemplateForm({ ...med(), frequency: '' }, cfg, []).errors.frequency).toBe('frequencyRequired');
  });

  it('PRN needs its reason (ISMP); quantity > 0 when given; only server-listed coded values', () => {
    expect(checkTemplateForm({ ...med(), asNeeded: true }, cfg, []).errors.asNeededFor).toBe('prnReasonRequired');
    expect(checkTemplateForm({ ...med(), asNeeded: true, asNeededFor: 'pain' }, cfg, []).errors).toEqual({});
    expect(checkTemplateForm({ ...med(), quantity: '0', quantityUnits: TAB }, cfg, []).errors.quantity).toBe('quantityInvalid');
    expect(checkTemplateForm({ ...med(), route: 'not-listed' }, cfg, []).errors.route).toBe('codeUnknown');
  });

  it('test / other: orderable or words needed; Other needs the configured concept', () => {
    expect(checkTemplateForm({ ...emptyTemplateForm('lab'), name: 'x' }, cfg, []).errors.test).toBe('testRequired');
    expect(checkTemplateForm({ ...emptyTemplateForm('other'), name: 'x' }, cfg, [], { otherConceptUuid: OTHER_CONCEPT }).errors.text).toBe('textRequired');
    expect(checkTemplateForm({ ...emptyTemplateForm('other'), name: 'x', text: 'Physio' }, cfg, []).errors.text).toBe('otherNotSetUp');
  });

  it('name 1..255; BUG-0386: the name of another active template (any item, any case) blocks Save (the server refuses it)', () => {
    expect(checkTemplateForm({ ...med(), name: ' ' }, cfg, []).errors.name).toBe('nameRequired');
    expect(checkTemplateForm({ ...med(), name: 'x'.repeat(256) }, cfg, []).errors.name).toBe('nameTooLong');
    const existing = parsed(drugRow({ name: 'para 500' }));
    const r = checkTemplateForm(med(), cfg, [existing]);
    expect(r.nameTaken).toBe(true);
    expect(r.errors).toEqual({ name: 'nameInUse' });
    expect(checkTemplateForm(med(), cfg, [existing], { editing: existing.uuid }).errors).toEqual({});
    const otherItem = parsed(labRow({ name: 'PARA 500' }));
    expect(checkTemplateForm(med(), cfg, [otherItem]).errors.name).toBe('nameInUse');
    expect(checkTemplateForm(med(), cfg, [{ ...existing, retired: true }]).errors).toEqual({});
  });

  it('name suggested from the content', () => {
    const f = { ...med(), duration: '5', durationUnits: DAYS };
    expect(suggestedName(f, cfg)).toBe('Paracetamol 500mg 500 milligram oral twice daily 5 days');
    expect(suggestedName({ ...emptyTemplateForm('lab'), test: tests[0], urgency: 'STAT' }, cfg)).toBe('White blood cells STAT');
  });

  it('Edit form: coded values the server no longer lists stay empty', () => {
    const t = parsed(drugRow({}, { dosingInstructions: { dose: [{ value: 1 }], units: [{ valueCoded: 'gone' }], frequency: [{ valueCoded: 'f-tds' }] } }));
    const f = formFromTemplate(t, cfg);
    expect(f).toMatchObject({ dose: '1', doseUnits: '', frequency: 'f-tds', duration: '5', durationUnits: DAYS });
  });
});

beforeEach(resetCurrencyForTests); // "saved, updating" marks are kept for the whole session

/** A TemplateApi double: by default no other template uses the name (BUG-0386 reads every name before a save). */
const fakeApi = (over: Partial<TemplateApi> = {}, names: Array<{ uuid: string; name: string; retired: boolean }> = []): TemplateApi => ({
  create: jest.fn().mockResolvedValue({ uuid: 'new-1' }),
  retire: jest.fn().mockResolvedValue(undefined),
  rename: jest.fn().mockResolvedValue(undefined),
  names: jest.fn().mockResolvedValue(names),
  ...over,
});

describe('TASK-0084 edit = create + retire (versioned, never in place)', () => {
  const form = () => ({ ...emptyTemplateForm('drug'), drug: para, dose: '1', doseUnits: TAB, frequency: 'f-tds', name: 'Para 1 tab' });

  it('new: one POST (concept, drug, description NOT NULL, template string), nothing retired', async () => {
    const api = fakeApi({ create: jest.fn().mockResolvedValue({ uuid: 'new-1' }), retire: jest.fn() });
    await expect(saveTemplate(api, { form: form(), cfg })).resolves.toEqual({ uuid: 'new-1', oldRetired: true });
    const body = (api.create as jest.Mock).mock.calls[0][0];
    expect(body).toMatchObject({ name: 'Para 1 tab', concept: para.conceptUuid, drug: 'dr-para' });
    expect(body.description).toBe('1 Tablet · Thrice daily');
    expect(JSON.parse(body.template).agenticmrs.replaces).toBeNull();
    expect(api.retire).not.toHaveBeenCalled();
  });

  it('edit: create the new version (replaces = old) then retire the old with "replaced by <new>"', async () => {
    const old = parsed(drugRow());
    const order: Array<string> = [];
    const api = fakeApi({
      create: jest.fn(async () => (order.push('create'), { uuid: 'new-2' })),
      retire: jest.fn(async () => void order.push('retire')),
    });
    await expect(saveTemplate(api, { form: form(), cfg }, old)).resolves.toEqual({ uuid: 'new-2', oldRetired: true });
    expect(order).toEqual(['create', 'retire']);
    expect(JSON.parse((api.create as jest.Mock).mock.calls[0][0].template).agenticmrs.replaces).toBe(old.uuid);
    expect(api.retire).toHaveBeenCalledWith(old.uuid, 'replaced by new-2');
  });

  it('edit: the retire fails -> the new version is kept and oldRetired = false (the screen offers Retry)', async () => {
    const api = fakeApi({ create: jest.fn().mockResolvedValue({ uuid: 'new-3' }), retire: jest.fn().mockRejectedValue(new Error('net')) });
    await expect(saveTemplate(api, { form: form(), cfg }, parsed(drugRow()))).resolves.toEqual({ uuid: 'new-3', oldRetired: false });
  });

  it('version chain: newest first from any version', () => {
    const v1 = parsed(drugRow({ uuid: 'v1', retired: true }));
    const v2 = parsed(drugRow({ uuid: 'v2', retired: true }, { agenticmrs: { kind: 'drug', replaces: 'v1' } }));
    const v3 = parsed(drugRow({ uuid: 'v3' }, { agenticmrs: { kind: 'drug', replaces: 'v2' } }));
    const other = parsed(drugRow({ uuid: 'z' }));
    expect(versionChain([v1, v2, v3, other], 'v1').map((t) => t.uuid)).toEqual(['v3', 'v2', 'v1']);
    expect(versionChain([v1, v2, v3, other], 'v3').map((t) => t.uuid)).toEqual(['v3', 'v2', 'v1']);
  });
});

describe('TASK-0084 privilege gating', () => {
  const withPrivs = (privs: Array<string>) =>
    sessionMock.mockReturnValue({ authenticated: true, user: { display: 'u', privileges: privs.map((p) => ({ display: p, name: p })), roles: [] } });

  it('canManageOrderTemplates: only with Manage OrderTemplates; unknown privileges = no', () => {
    expect(canManageOrderTemplates({ privileges: [{ display: MANAGE_ORDER_TEMPLATES }] })).toBe(true);
    expect(canManageOrderTemplates({ privileges: [{ display: 'View OrderTemplates' }] })).toBe(false);
    expect(canManageOrderTemplates({ display: 'x' } as never)).toBe(false);
    expect(canManageOrderTemplates(undefined)).toBe(false);
  });

  it('Settings shows "Order templates" only to a session with the privilege', () => {
    withPrivs(['View OrderTemplates']);
    const { unmount } = renderInApp(
      <SettingsView settings={ok(undefined as never)} onChoose={jest.fn()} onRefresh={jest.fn()} orderTemplates={<OrderTemplatesEntry />} />,
      '/settings',
    );
    expect(screen.queryByRole('button', { name: /Order templates/ })).not.toBeInTheDocument();
    unmount();
    withPrivs([MANAGE_ORDER_TEMPLATES]);
    renderInApp(<SettingsView settings={ok(undefined as never)} onChoose={jest.fn()} onRefresh={jest.fn()} orderTemplates={<OrderTemplatesEntry />} />, '/settings');
    expect(screen.getByRole('button', { name: /Order templates/ })).toBeInTheDocument();
    void mockEngineSettingsClient;
  });
});

// ------------------------------------------------------------------------------------------------- order form

function orderSetup(over: Partial<NewOrderViewProps> = {}, rows: Array<unknown> = [drugRow(), labRow(), otherRow()]) {
  const onSign = jest.fn((_orders: unknown) => Promise.resolve());
  const all = parseOrderTemplates({ results: rows }, OTHER_CONCEPT);
  const seen: Array<unknown> = [];
  renderInApp(
    <NewOrderView
      patientUuid={P1}
      patient={{ name: [{ given: ['Ezra'], family: 'Zzfv' }], gender: 'male', birthDate: '1980-03-03', identifier: [{ value: 'TEST-0084' }] }}
      visit={ok({ uuid: 'v1', type: 'OPD visit', started: '2026-12-24T08:00:00Z' })}
      allergies={ok([{ id: 'a1', allergen: 'Penicillins', reactions: ['Rash'], severity: 'moderate' as const, highCriticality: false }])}
      online
      providerUuid="pr1"
      orderConfig={ok(cfg)}
      labTests={ok(tests)}
      otherConceptUuid={OTHER_CONCEPT}
      useDrugs={(q) => {
        const w = q.trim().toLowerCase();
        return ok(w.length < 2 ? [] : [para, amox].filter((d) => d.display.toLowerCase().includes(w)));
      }}
      orderDefaults={KB_ORDER_DEFAULTS}
      frequencyPerDay={perDay}
      useOrderTemplatePicks={(key) => {
        seen.push(key);
        return ok(key ? all : []);
      }}
      onSign={onSign}
      {...over}
    />,
    `/patient/${P1}/orders/new`,
  );
  return { onSign, seen };
}

const group = (name: string | RegExp) => screen.getByRole('group', { name });
const chip = (g: string | RegExp, name: string | RegExp) => within(group(g)).getByRole('button', { name });
const TPL = 'Templates (tap to fill in)';

function tapCounter() {
  const user = userEvent.setup();
  const log: Array<string> = ['Orders tab (chart)', 'New order (orders list)'];
  return {
    log,
    user,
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

describe('TASK-0084 order form: template picks', () => {
  it('J6T lab + tablet with a template: 9 taps (J6 today 12); chip not pre-selected; Review + Sign still needed', async () => {
    const { onSign } = orderSetup();
    const c = tapCounter();
    await c.type(screen.getByLabelText('Search tests'), 'white', 'test search');
    await c.tap(screen.getByRole('radio', { name: /White blood cells/ }), 'White blood cells');
    await c.tap(screen.getByRole('radio', { name: 'Meds' }), 'Meds');
    await c.type(screen.getByLabelText('Search medicines'), 'para', 'medicine search');
    await c.tap(screen.getByRole('radio', { name: /Paracetamol 500mg/ }), 'Paracetamol 500mg');
    const tpl = await waitFor(() => chip(TPL, /Paracetamol 1 tablet thrice daily 5 days/));
    // nothing pre-selected, even with one template
    expect(tpl).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByLabelText('Dose')).toHaveValue('');
    await c.tap(tpl, 'template chip');
    expect(tpl).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByLabelText('Dose')).toHaveValue('1');
    expect(chip('How often', /Thrice daily/)).toHaveAttribute('aria-pressed', 'true');
    expect(chip('For how long', /5 days/)).toHaveAttribute('aria-pressed', 'true');
    // the filled fields are said, so the clinician checks them
    expect(screen.getByText(/Filled in from the template "Paracetamol 1 tablet thrice daily 5 days": dose, unit, route, how often, for how long\. Check them\./)).toBeInTheDocument();
    // quantity worked out from the filled values (1 × 3 a day × 5 days)
    expect(screen.getByLabelText('Quantity to dispense')).toHaveValue('15');
    expect(onSign).not.toHaveBeenCalled();
    await c.tap(screen.getByRole('button', { name: 'Review 2 orders' }), 'Review 2 orders');
    expect(screen.getByRole('heading', { name: 'Check before you sign' })).toBeInTheDocument();
    expect(onSign).not.toHaveBeenCalled();
    await c.tap(screen.getByRole('button', { name: 'Sign 2 orders' }), 'Sign 2 orders');
    expect(onSign).toHaveBeenCalledTimes(1);
    const [, med] = onSign.mock.calls[0][0] as Array<Record<string, unknown>>;
    expect(med).toMatchObject({ dose: 1, doseUnits: { uuid: TAB }, route: { uuid: ORAL }, frequency: { uuid: 'f-tds' }, duration: 5, quantity: 15 });
    // the order does not reference the template (a template retired meanwhile cannot break signing)
    expect(JSON.stringify(med)).not.toContain('tpl-para-1');
    expect(c.log).toHaveLength(9);
  });

  it('fields stay editable after the tap; a change un-marks the chip', async () => {
    orderSetup();
    const user = userEvent.setup();
    await user.click(screen.getByRole('radio', { name: 'Meds' }));
    await user.keyboard('para');
    await user.click(screen.getByRole('radio', { name: /Paracetamol 500mg/ }));
    const tpl = await waitFor(() => chip(TPL, /Paracetamol 1 tablet/));
    await user.click(tpl);
    await user.click(chip('How often', 'Twice daily'));
    expect(chip('How often', /Twice daily/)).toHaveAttribute('aria-pressed', 'true');
    expect(tpl).toHaveAttribute('aria-pressed', 'false');
    await user.clear(screen.getByLabelText('Dose'));
    await user.type(screen.getByLabelText('Dose'), '2');
    expect(screen.getByLabelText('Dose')).toHaveValue('2');
  });

  it('templates come before the knowledgebase sentence chips', async () => {
    const withSentence: OrderDefaults = {
      ...KB_ORDER_DEFAULTS,
      sentences: [{ concept: '70116', dose: 2, doseUnit: '1513', route: '160240', frequency: 'Twice daily' }],
    };
    orderSetup({ orderDefaults: withSentence });
    const user = userEvent.setup();
    await user.click(screen.getByRole('radio', { name: 'Meds' }));
    await user.keyboard('para');
    await user.click(screen.getByRole('radio', { name: /Paracetamol 500mg/ }));
    const t = await waitFor(() => group(TPL));
    const s = group(/Common doses/);
    expect(t.compareDocumentPosition(s) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(t).queryAllByRole('button', { pressed: true })).toHaveLength(0);
    expect(within(s).queryAllByRole('button', { pressed: true })).toHaveLength(0);
  });

  it('a template on an allergen drug still raises the allergy stop (reason required before Sign)', async () => {
    const amoxRow = drugRow({ uuid: 'tpl-amox', name: 'Amoxicillin 500 mg thrice daily', drug: { uuid: 'dr-amox', display: amox.display }, concept: { uuid: 'c-amox' } }, {
      dosingInstructions: { dose: [{ value: 1, default: true }], units: [{ valueCoded: CAP, default: true }], route: [{ valueCoded: ORAL }], frequency: [{ valueCoded: 'f-tds' }] },
    });
    orderSetup({ allergyClasses: [{ name: 'Penicillins', words: ['penicillins', 'penicillin', 'amoxicillin'] }] }, [amoxRow]);
    const user = userEvent.setup();
    await user.click(screen.getByRole('radio', { name: 'Meds' }));
    await user.keyboard('amox');
    await user.click(screen.getByRole('radio', { name: /Amoxicillin 500mg/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/patient is allergic to Penicillins/);
    await user.click(await waitFor(() => chip(TPL, /Amoxicillin 500 mg thrice daily/)));
    expect(screen.getByRole('alert')).toHaveTextContent(/patient is allergic to Penicillins/);
    await user.click(screen.getByRole('button', { name: 'Review order' }));
    expect(screen.getByRole('button', { name: 'Sign order' })).toBeDisabled();
    expect(screen.getByText('Choose why you are ordering despite the allergy alert.')).toBeInTheDocument();
  });

  it('lab template: fills urgency + instructions; Other template: fills the words + urgency', async () => {
    const { seen } = orderSetup();
    const user = userEvent.setup();
    await user.click(screen.getByLabelText('Search tests'));
    await user.keyboard('white');
    await user.click(screen.getByRole('radio', { name: /White blood cells/ }));
    expect(seen).toContainEqual({ concept: 't-wbc', kind: 'lab' });
    const lab = await waitFor(() => chip(TPL, /White blood cells STAT/));
    expect(lab).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('radio', { name: 'Routine' })).toBeChecked();
    await user.click(lab);
    expect(screen.getByRole('radio', { name: 'STAT' })).toBeChecked();
    expect(screen.getByLabelText('Instructions (optional)')).toHaveValue('fasting');

    await user.click(screen.getByRole('radio', { name: 'Other' }));
    expect(seen).toContainEqual({ concept: OTHER_CONCEPT, kind: 'other' });
    const oth = await waitFor(() => chip(TPL, /Physiotherapy review/));
    expect(oth).toHaveAttribute('aria-pressed', 'false');
    await user.click(oth);
    expect(screen.getByLabelText('Describe the order')).toHaveValue('Physiotherapy review');
  });

  it('never on Renew / Change lines (replaces): no picks are asked for', async () => {
    const { seen } = orderSetup({
      prefill: {
        mode: 'change',
        order: ok({
          uuid: 'o-para',
          type: 'drugorder',
          active: true,
          display: 'Paracetamol 500mg',
          conceptUuid: para.conceptUuid,
          drug: para,
          dosing: {
            dose: 1,
            doseUnits: { uuid: TAB, display: 'Tablet' },
            route: { uuid: ORAL, display: 'Oral' },
            frequency: { uuid: 'f-tds', display: 'Thrice daily' },
            duration: 5,
            durationUnits: { uuid: DAYS, display: 'Days' },
            quantity: 15,
            quantityUnits: { uuid: TAB, display: 'Tablet' },
            asNeeded: false,
          },
        } as never),
      },
    });
    await waitFor(() => expect(screen.getByLabelText('Dose')).toHaveValue('1'));
    expect(screen.queryByRole('group', { name: TPL })).not.toBeInTheDocument();
    expect(seen.some((k) => k && typeof k === 'object' && 'drug' in (k as object))).toBe(false);
  });
});

// ------------------------------------------------------------------------------------------------- Settings screen

function homeSetup(over: Partial<OrderTemplatesViewProps> = {}, rows: Array<unknown> = [drugRow(), labRow(), otherRow()]) {
  const api = fakeApi({ create: jest.fn().mockResolvedValue({ uuid: 'new-1' }), retire: jest.fn().mockResolvedValue(undefined) });
  const onSaved = jest.fn();
  const all = parseOrderTemplates({ results: rows }, OTHER_CONCEPT);
  renderInApp(
    <OrderTemplatesView
      canManage
      online
      templates={ok(all.filter((t) => !t.retired))}
      useHistory={() => ok(all)}
      orderConfig={ok(cfg)}
      labTests={ok(tests)}
      useDrugs={(q) => {
        const w = q.trim().toLowerCase();
        return ok(w.length < 2 ? [] : [para, amox].filter((d) => d.display.toLowerCase().includes(w)));
      }}
      otherConceptUuid={OTHER_CONCEPT}
      orderDefaults={KB_ORDER_DEFAULTS}
      api={api}
      onSaved={onSaved}
      {...over}
    />,
    '/settings/order-templates',
  );
  return { api, onSaved };
}
function adminTaps() {
  const user = userEvent.setup();
  const log: Array<string> = [];
  return {
    log,
    user,
    tap: async (el: HTMLElement, why: string) => {
      log.push(why);
      await user.click(el);
    },
    type: async (el: HTMLElement, text: string) => {
      if (document.activeElement !== el) {
        await user.click(el); // typing (its focus tap counts with the typing, as in the TASK-0084 budget)
      }
      await user.keyboard(text);
    },
  };
}
const sheet = () => screen.getAllByRole('dialog').at(-1)!;

describe('TASK-0084 Settings › Order templates', () => {
  it('list grouped Medicines / Tests / Other, with search', async () => {
    homeSetup();
    expect(screen.getByRole('heading', { name: /Medicines/ })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /Tests/ })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /^Other/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Paracetamol 1 tablet thrice daily 5 days/ })).toBeInTheDocument();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('Search templates'), 'physio');
    expect(screen.queryByRole('button', { name: /Paracetamol 1 tablet/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Physiotherapy review/ })).toBeInTheDocument();
  });

  it('no privilege: says so, nothing to add', () => {
    homeSetup({ canManage: false });
    expect(screen.getByText(/Only a clinic admin can manage order templates/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'New template' })).not.toBeInTheDocument();
  });

  it('empty: says why and offers the next action', () => {
    homeSetup({}, []);
    expect(screen.getByText(/No order templates yet/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add the first template' })).toBeInTheDocument();
  });

  it('new medicine template: 8 taps + typing (route + units prefilled from the product)', async () => {
    const { api, onSaved } = homeSetup();
    const c = adminTaps();
    c.log.push('Settings', 'Order templates'); // before this screen
    await c.tap(screen.getByRole('button', { name: 'New template' }), 'New');
    await c.tap(within(sheet()).getByRole('button', { name: 'Medicine' }), 'Medicine');
    await c.type(within(sheet()).getByLabelText('Search medicines'), 'para');
    await c.tap(within(sheet()).getByRole('radio', { name: /Paracetamol 500mg/ }), 'pick product');
    // prefilled from the product: dose unit Tablet, route Oral (BUG-0078 rule), dispensing unit Tablet
    await waitFor(() => expect(within(within(sheet()).getByRole('group', { name: 'Route' })).getByRole('button', { name: /Oral/ })).toHaveAttribute('aria-pressed', 'true'));
    await c.type(within(sheet()).getByLabelText('Dose'), '1');
    await c.tap(within(within(sheet()).getByRole('group', { name: 'How often' })).getByRole('button', { name: 'Twice daily' }), 'frequency chip');
    await c.tap(within(within(sheet()).getByRole('group', { name: 'For how long' })).getByRole('button', { name: '5 days' }), 'duration chip');
    // the name is prefilled from the content, editable
    expect(within(sheet()).getByLabelText('Template name')).toHaveValue('Paracetamol 500mg 1 tablet oral twice daily 5 days');
    await c.tap(within(sheet()).getByRole('button', { name: 'Save template' }), 'Save');
    await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
    const body = (api.create as jest.Mock).mock.calls[0][0];
    expect(body).toMatchObject({ name: 'Paracetamol 500mg 1 tablet oral twice daily 5 days', concept: para.conceptUuid, drug: 'dr-para', description: '1 Tablet · Oral · Twice daily · 5 Days' });
    expect(JSON.parse(body.template).dosingInstructions.dose).toEqual([{ value: 1, default: true }]);
    expect(onSaved).toHaveBeenCalled();
    expect(c.log).toHaveLength(8);
  });

  it('PRN without its reason blocks Save with a message (ISMP)', async () => {
    const { api } = homeSetup();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'New template' }));
    await user.click(within(sheet()).getByRole('button', { name: 'Medicine' }));
    await user.type(within(sheet()).getByLabelText('Search medicines'), 'para');
    await user.click(within(sheet()).getByRole('radio', { name: /Paracetamol 500mg/ }));
    await user.type(within(sheet()).getByLabelText('Dose'), '1');
    await user.click(within(within(sheet()).getByRole('group', { name: 'How often' })).getByRole('button', { name: 'Twice daily' }));
    await user.click(within(sheet()).getByRole('switch', { name: /As needed/ }));
    await user.click(within(sheet()).getByRole('button', { name: 'Save template' }));
    expect(within(sheet()).getByText('Say what it is for (PRN reason).')).toBeInTheDocument();
    expect(api.create).not.toHaveBeenCalled();
  });

  it('edit: 4 taps (row, Edit, one chip, Save) = new version + retire the old one', async () => {
    const { api } = homeSetup();
    const c = adminTaps();
    await c.tap(screen.getByRole('button', { name: /Paracetamol 1 tablet thrice daily 5 days/ }), 'row');
    await c.tap(within(sheet()).getByRole('button', { name: 'Edit' }), 'Edit');
    await c.tap(within(within(sheet()).getByRole('group', { name: 'How often' })).getByRole('button', { name: 'Twice daily' }), 'chip');
    await c.tap(within(sheet()).getByRole('button', { name: 'Save template' }), 'Save');
    await waitFor(() => expect(api.retire).toHaveBeenCalledWith('tpl-para-1', 'replaced by new-1'));
    expect(JSON.parse((api.create as jest.Mock).mock.calls[0][0].template).agenticmrs.replaces).toBe('tpl-para-1');
    expect(c.log).toHaveLength(4);
  });

  it('edit: the old version did not retire -> said, with Retry', async () => {
    const retire = jest.fn().mockRejectedValueOnce(new Error('net')).mockResolvedValueOnce(undefined);
    homeSetup({ api: fakeApi({ create: jest.fn().mockResolvedValue({ uuid: 'new-9' }), retire }) });
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /Paracetamol 1 tablet thrice daily 5 days/ }));
    await user.click(within(sheet()).getByRole('button', { name: 'Edit' }));
    await user.click(within(sheet()).getByRole('button', { name: 'Save template' }));
    expect(await screen.findByText(/The new version is saved, but the old one is still active/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(retire).toHaveBeenCalledTimes(2));
    expect(retire).toHaveBeenLastCalledWith('tpl-para-1', 'replaced by new-9');
  });

  it('retire: 4 taps (row, Retire, reason chip, Confirm); stock retire with the reason', async () => {
    const { api } = homeSetup();
    const c = adminTaps();
    await c.tap(screen.getByRole('button', { name: /White blood cells STAT/ }), 'row');
    await c.tap(within(sheet()).getByRole('button', { name: 'Retire' }), 'Retire');
    await c.tap(within(within(sheet()).getByRole('group', { name: 'Reason' })).getByRole('button', { name: 'No longer used' }), 'reason');
    await c.tap(within(sheet()).getByRole('button', { name: 'Retire template' }), 'Confirm');
    await waitFor(() => expect(api.retire).toHaveBeenCalledWith('tpl-wbc-1', 'No longer used'));
    expect(c.log).toHaveLength(4);
  });

  it('retire with "Other" needs the typed reason', async () => {
    const { api } = homeSetup();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /White blood cells STAT/ }));
    await user.click(within(sheet()).getByRole('button', { name: 'Retire' }));
    await user.click(within(within(sheet()).getByRole('group', { name: 'Reason' })).getByRole('button', { name: 'Other' }));
    expect(within(sheet()).getByRole('button', { name: 'Retire template' })).toBeDisabled();
    await user.type(within(sheet()).getByLabelText('Other reason'), 'Lab stopped this test');
    await user.click(within(sheet()).getByRole('button', { name: 'Retire template' }));
    await waitFor(() => expect(api.retire).toHaveBeenCalledWith('tpl-wbc-1', 'Lab stopped this test'));
  });

  it('History: every version with who + when, and the retire with its reason', async () => {
    const v1 = drugRow({
      uuid: 'tpl-para-0',
      name: 'Paracetamol old',
      retired: true,
      auditInfo: { creator: { display: 'Test Admin-One' }, dateCreated: '2026-12-23T09:00:00.000+0000', retiredBy: { display: 'Test Admin-Two' }, dateRetired: '2026-12-24T09:00:00.000+0000', retireReason: 'replaced by tpl-para-1' },
    });
    const v2 = drugRow({ auditInfo: { creator: { display: 'Test Admin-Two' }, dateCreated: '2026-12-24T09:00:00.000+0000' } }, { agenticmrs: { v: 1, kind: 'drug', duration: 5, durationUnits: DAYS, replaces: 'tpl-para-0' } });
    homeSetup({}, [v1, v2]);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /Paracetamol 1 tablet thrice daily 5 days/ }));
    await user.click(within(sheet()).getByRole('button', { name: 'History' }));
    const list = within(sheet()).getByRole('list', { name: 'Versions, newest first' });
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent(/Version 2 \(in use\)/);
    expect(items[0]).toHaveTextContent(/Test Admin-Two/);
    expect(items[1]).toHaveTextContent(/Version 1/);
    expect(items[1]).toHaveTextContent(/Paracetamol old/);
    expect(items[1]).toHaveTextContent(/Retired.*Test Admin-Two.*replaced by a newer version/);
  });
});

// ------------------------------------------------------------------------------------------------- BUG-0386

// Stock ordertemplates 2.2.0: `order_template.name` is UNIQUE, retired rows included, case-insensitive (probed live
// 2026-12-24: "ZZ SYNTHETIC … a" then "… A" = 500 Duplicate entry; POST {name} renames an active or a retired row = 200).
describe('BUG-0386 template names are unique on the server (retired rows too)', () => {
  const NOW = new Date('2026-12-24T22:50:00Z');
  const OLD_NAME = 'Paracetamol 1 tablet thrice daily 5 days';
  const sameName = () => ({ ...emptyTemplateForm('drug'), drug: para, dose: '1', doseUnits: TAB, frequency: 'f-bd', name: OLD_NAME });
  const dup = () => Object.assign(new Error('500'), { status: 500, responseBody: { error: { message: "[could not execute statement => Duplicate entry 'X' for key 'name']" } } });

  it('the old-version name: original + date + uuid prefix, never over 255', () => {
    expect(oldVersionName(OLD_NAME, 'tpl-para-1', NOW)).toBe(`${OLD_NAME} (old version 2026-12-24 tpl-para)`);
    const long = oldVersionName('x'.repeat(255), 'abcdef12-0000', NOW);
    expect(long).toHaveLength(255);
    expect(long.endsWith('(old version 2026-12-24 abcdef12)')).toBe(true);
  });

  it('edit keeping the name: rename the old row first, create under the same name, then retire the old one', async () => {
    const old = parsed(drugRow());
    const steps: Array<string> = [];
    const api = fakeApi(
      {
        rename: jest.fn(async (u: string, n: string) => void steps.push(`rename ${u} ${n}`)),
        create: jest.fn(async (b) => (steps.push(`create ${b.name}`), { uuid: 'new-5' })),
        retire: jest.fn(async (u: string, r: string) => void steps.push(`retire ${u} ${r}`)),
      },
      [{ uuid: 'tpl-para-1', name: OLD_NAME, retired: false }],
    );
    await expect(saveTemplate(api, { form: sameName(), cfg }, old, NOW)).resolves.toEqual({ uuid: 'new-5', oldRetired: true });
    expect(steps).toEqual([
      `rename tpl-para-1 ${OLD_NAME} (old version 2026-12-24 tpl-para)`,
      `create ${OLD_NAME}`,
      'retire tpl-para-1 replaced by new-5',
    ]);
    expect(JSON.parse((api.create as jest.Mock).mock.calls[0][0].template).agenticmrs.replaces).toBe('tpl-para-1');
  });

  it('edit with a new name: nothing renamed', async () => {
    const api = fakeApi({}, [{ uuid: 'tpl-para-1', name: OLD_NAME, retired: false }]);
    await saveTemplate(api, { form: { ...sameName(), name: 'Para twice daily' }, cfg }, parsed(drugRow()), NOW);
    expect(api.rename).not.toHaveBeenCalled();
    expect(api.retire).toHaveBeenCalledWith('tpl-para-1', 'replaced by new-1');
  });

  it('new template named like a retired one (any case): the retired row is renamed, then the create', async () => {
    const api = fakeApi({}, [{ uuid: 'gone-0001-x', name: OLD_NAME.toUpperCase(), retired: true }]);
    await expect(saveTemplate(api, { form: sameName(), cfg }, undefined, NOW)).resolves.toEqual({ uuid: 'new-1', oldRetired: true });
    expect(api.rename).toHaveBeenCalledWith('gone-0001-x', `${OLD_NAME.toUpperCase()} (old version 2026-12-24 gone-000)`);
    expect(api.create).toHaveBeenCalledTimes(1);
  });

  it('another ACTIVE template has the name: refused before anything is written', async () => {
    const api = fakeApi({}, [{ uuid: 'other-1', name: OLD_NAME.toLowerCase(), retired: false }]);
    await expect(saveTemplate(api, { form: sameName(), cfg }, undefined, NOW)).rejects.toBeInstanceOf(TemplateNameInUseError);
    expect(api.rename).not.toHaveBeenCalled();
    expect(api.create).not.toHaveBeenCalled();
  });

  it('the create fails after the rename: the old name is put back; a duplicate refusal becomes "name in use"', async () => {
    const api = fakeApi({ create: jest.fn().mockRejectedValue(dup()) }, [{ uuid: 'tpl-para-1', name: OLD_NAME, retired: false }]);
    await expect(saveTemplate(api, { form: sameName(), cfg }, parsed(drugRow()), NOW)).rejects.toBeInstanceOf(TemplateNameInUseError);
    expect((api.rename as jest.Mock).mock.calls.map((c) => c[1])).toEqual([`${OLD_NAME} (old version 2026-12-24 tpl-para)`, OLD_NAME]);
    expect(api.retire).not.toHaveBeenCalled();
    const net = fakeApi({ create: jest.fn().mockRejectedValue(new Error('net')) });
    await expect(saveTemplate(net, { form: sameName(), cfg }, parsed(drugRow()), NOW)).rejects.toMatchObject({ kind: 'not-saved', unchecked: false }); // looked for after the lost reply: not there
  });

  it('retry-safe: the old row was already renamed by an earlier try -> renamed again by uuid, created, retired', async () => {
    const api = fakeApi({}, [{ uuid: 'tpl-para-1', name: `${OLD_NAME} (old version 2026-12-24 tpl-para)`, retired: false }]);
    await expect(saveTemplate(api, { form: sameName(), cfg }, parsed(drugRow()), NOW)).resolves.toEqual({ uuid: 'new-1', oldRetired: true });
    expect(api.create).toHaveBeenCalledTimes(1);
    expect(api.retire).toHaveBeenCalledWith('tpl-para-1', 'replaced by new-1');
  });

  it('History and lists show the name without the old-version suffix', () => {
    const t = parsed(drugRow({ retired: true, name: `${OLD_NAME} (old version 2026-12-24 tpl-para)` }));
    expect(t.name).toBe(OLD_NAME);
  });

  it('screen: edit keeping the name saves (no 500 text); a server duplicate says what to do', async () => {
    const { api } = homeSetup();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /Paracetamol 1 tablet thrice daily 5 days/ }));
    await user.click(within(sheet()).getByRole('button', { name: 'Edit' }));
    await user.click(within(sheet()).getByRole('button', { name: 'Save template' }));
    await waitFor(() => expect(api.retire).toHaveBeenCalledWith('tpl-para-1', 'replaced by new-1'));
    expect(api.rename).toHaveBeenCalledTimes(1);

    resetCurrencyForTests(); // a new session
    const second = fakeApi({ create: jest.fn().mockRejectedValue(dup()) });
    document.body.innerHTML = '';
    homeSetup({ api: second });
    await user.click(screen.getByRole('button', { name: /Paracetamol 1 tablet thrice daily 5 days/ }));
    await user.click(within(sheet()).getByRole('button', { name: 'Edit' }));
    await user.click(within(sheet()).getByRole('button', { name: 'Save template' }));
    expect(await screen.findByText('Another template already has this name. Choose a different name.')).toBeInTheDocument();
    expect(screen.queryByText(/Check your connection/)).not.toBeInTheDocument();
  });

  it('screen: typing the name of another active template says so on the field and blocks Save', async () => {
    const { api } = homeSetup();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'New template' }));
    await user.click(within(sheet()).getByRole('button', { name: 'Test' }));
    await user.type(within(sheet()).getByLabelText('Search tests'), 'haem');
    await user.click(within(sheet()).getByRole('radio', { name: /Haemoglobin/ }));
    const name = within(sheet()).getByLabelText('Template name');
    await user.clear(name);
    await user.type(name, 'paracetamol 1 tablet thrice daily 5 days');
    expect(within(sheet()).getByText('Another template already has this name. Choose a different name.')).toBeInTheDocument();
    await user.click(within(sheet()).getByRole('button', { name: 'Save template' }));
    expect(api.create).not.toHaveBeenCalled();
  });
});
