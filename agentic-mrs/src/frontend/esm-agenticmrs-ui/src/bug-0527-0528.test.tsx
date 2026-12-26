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
import { useConfig, useSession } from '@openmrs/esm-framework';
import { NewOrderView, type NewOrderViewProps } from './chart/order-new.component';
import { ok } from './design-gallery/fixtures';
import { leftSaves } from './hooks/useSaveSpot';
import { OrderTemplatesView } from './order-templates/order-templates-home.component';
import { resetCurrencyForTests } from './resources/list-currency';
import {
  type OrderTemplate,
  type TemplateApi,
  type TemplateName,
  emptyTemplateForm,
  newestVersions,
  olderActive,
  parseOrderTemplates,
  retireWithOlder,
  saveTemplate,
} from './resources/order-templates.resource';
import type { OrderEntryConfig } from './resources/orders.resource';
import { testConfig } from './test-utils/fixtures';
import { renderInApp } from './test-utils/render';
import { resetSettleForTests } from './utils/settle';
import { SECOND_STEP_MS } from './utils/within';

// BUG-0527: an order form never fills in from an old template version unnoticed. BUG-0528: after a new version is saved
// its own name is not a clash. Generated data only.

const OTHER = 'c-other';
const P1 = '00000000-0000-4000-8000-000000000527';
const cfg = { doseUnits: [], routes: [], frequencies: [], durationUnits: [], dispensingUnits: [] } as unknown as OrderEntryConfig;
const refused = () => Object.assign(new Error('400'), { response: { status: 400 }, responseBody: { error: {} } });
const never = () => new Promise<never>(() => undefined);
interface Over {
  text?: string;
  replaces?: string | null;
  at?: string;
  retired?: boolean;
  concept?: string;
  kind?: 'lab' | 'other';
}
const raw = (uuid: string, name: string, o: Over = {}) => ({
  uuid,
  name,
  description: o.text ?? name,
  retired: o.retired ?? false,
  concept: { uuid: o.concept ?? OTHER, display: 'x' },
  drug: null,
  template: JSON.stringify({
    type: 'agenticmrs/order/template/test/v1',
    agenticmrs: { v: 1, kind: o.kind ?? 'other', urgency: 'ROUTINE', text: o.text ?? name, replaces: o.replaces ?? null },
  }),
  auditInfo: { dateCreated: o.at ?? '2026-12-20T09:00:00.000+0000' },
});
const parse = (...rows: Array<ReturnType<typeof raw>>) => parseOrderTemplates({ results: rows }, OTHER);
const oldName = (n: string) => `${n} (old version 2026-12-26 f9a98ecf)`;
const old = raw('a', oldName('Physio'), { text: 'Old words' });
const newer = raw('b', 'Physio', { text: 'New words', replaces: 'a', at: '2026-12-26T08:00:00.000+0000' });

beforeEach(() => {
  leftSaves.resetForTests();
  resetCurrencyForTests();
  resetSettleForTests();
  (useConfig as jest.Mock).mockReturnValue(testConfig());
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { uuid: 'u', display: 'u', privileges: [], roles: [{ display: 'System Developer' }] } });
});
afterEach(() => jest.useRealTimers());

describe('BUG-0527: which versions are offered', () => {
  const seen = (rows: Array<OrderTemplate>) => newestVersions(rows).map((x) => [x.uuid, x.unsure]);
  it('only the newest of a chain, also when it has another name', () => {
    expect(seen(parse(old, newer))).toEqual([['b', undefined]]);
    expect(seen(parse(raw('a', 'One'), raw('b', 'Two', { replaces: 'a' }), raw('c', 'Three', { replaces: 'b' }), raw('z', 'Unrelated')))).toEqual([['c', undefined], ['z', undefined]]);
  });
  it('the version between them is retired: the one that took over the name is the newest', () => {
    const c = raw('c', 'Physio', { replaces: 'gone', at: '2026-12-26T09:00:00.000+0000' });
    expect(seen(parse(old, c))).toEqual([['c', undefined]]);
  });
  it('cannot be told: both stay, both marked; an old name alone is marked too', () => {
    expect(seen(parse(old, raw('c', 'Physio two', { replaces: 'gone' })))).toEqual([['a', 'old'], ['c', 'versions']]);
    expect(seen(parse(old))).toEqual([['a', 'old']]);
    expect(seen(parse(raw('b', 'One', { replaces: 'a' }), raw('c', 'Two', { replaces: 'a' })))).toEqual([['b', 'versions'], ['c', 'versions']]);
    // two rows that claim to replace each other prove nothing
    expect(seen(parse(raw('a', 'One', { replaces: 'b' }), raw('b', 'Two', { replaces: 'a' }))).length).toBeLessThanOrEqual(2);
  });
});

describe('BUG-0527: the older versions are retired first', () => {
  const world = () => {
    const rows: Array<TemplateName> = [raw('a', 'One'), raw('b', 'Two', { replaces: 'a' })].map((r) => ({ uuid: r.uuid, name: r.name, retired: false, template: r.template }));
    const log: Array<string> = [];
    const api: TemplateApi = {
      create: async (b) => (rows.push({ uuid: 'c', name: b.name, retired: false, template: b.template }), { uuid: 'c' }),
      retire: async (u) => {
        log.push(u);
        if (fail.has(u)) throw refused();
        rows.find((r) => r.uuid === u)!.retired = true;
      },
      rename: async (u, name) => void (rows.find((r) => r.uuid === u)!.name = name),
      names: async () => rows.map((r) => ({ ...r })),
    };
    const fail = new Set<string>();
    return { rows, log, api, fail };
  };
  const b = parse(raw('b', 'Two', { replaces: 'a' }))[0];
  it('an Edit of the newer one also retires the forgotten older one, oldest first; if that fails the newer stays linked', async () => {
    const w = world();
    await expect(saveTemplate(w.api, { form: { ...emptyTemplateForm('other'), text: 'x', name: 'Three' }, otherConceptUuid: OTHER }, b)).resolves.toMatchObject({ oldRetired: true });
    expect(w.log).toEqual(['a', 'b']);
    const v = world();
    v.fail.add('a');
    await expect(saveTemplate(v.api, { form: { ...emptyTemplateForm('other'), text: 'x', name: 'Three' }, otherConceptUuid: OTHER }, b)).resolves.toMatchObject({ oldRetired: false });
    expect(v.rows.filter((r) => !r.retired).map((r) => r.uuid)).toEqual(['a', 'b', 'c']);
  });
  it('Retire takes the older ones with it', async () => {
    const w = world();
    const active = parse(raw('a', 'One'), raw('b', 'Two', { replaces: 'a' }));
    expect(olderActive(active, active[1])).toEqual(['a']);
    await retireWithOlder(w.api, 'b', olderActive(active, active[1]), 'x');
    expect(w.log).toEqual(['a', 'b']);
  });
  it('an Edit for another test: the old one gets the "old version" name, for it stands alone in its own list', async () => {
    const w = world();
    const lab = parse(raw('b', 'Two', { kind: 'lab', concept: 't-1' }))[0];
    w.fail.add('b');
    await saveTemplate(w.api, { form: { ...emptyTemplateForm('lab'), test: { uuid: 't-2', display: 'T2' }, name: 'Three' } }, lab);
    expect(w.rows.find((r) => r.uuid === 'b')!.name).toMatch(/^Two \(old version /);
  });
});

const loadedAt = (ms: number) => new Date(Date.now() - ms);
function orderForm(rows: Array<OrderTemplate>, over: Partial<NewOrderViewProps> = {}, savedAt: Date | null = loadedAt(0)) {
  renderInApp(
    <NewOrderView
      patientUuid={P1}
      patient={{ name: [{ given: ['Ezra'], family: 'Zzfv' }], gender: 'male', birthDate: '1980-03-03', identifier: [{ value: 'TEST-0527' }] }}
      visit={ok({ uuid: 'v1', type: 'OPD visit', started: '2026-12-24T08:00:00Z' })}
      allergies={ok([])}
      online
      providerUuid="pr1"
      orderConfig={ok(cfg)}
      labTests={ok([])}
      otherConceptUuid={OTHER}
      useDrugs={() => ok([])}
      initialKind={'other' as never}
      useOrderTemplatePicks={(key) => ({ ...ok(key ? rows : []), savedAt: savedAt ?? undefined })}
      onSign={jest.fn()}
      {...over}
    />,
    `/patient/${P1}/orders/new`,
  );
}
const chips = () => within(screen.getByRole('group', { name: 'Templates (tap to fill in)' })).getAllByRole('button');
const words = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: /order/i });

describe('BUG-0527: the order form', () => {
  it('two active versions: one button, the new words, and nothing more is said', async () => {
    orderForm(parse(old, newer));
    expect(chips().map((c) => c.textContent)).toEqual(['Physio']);
    await userEvent.click(chips()[0]);
    expect(words()).toHaveValue('New words');
    expect(screen.queryByText(/old version/i)).toBeNull();
  });
  it('cannot be told: both, each with its date', () => {
    orderForm(parse(old, raw('c', 'Physio two', { replaces: 'gone', at: '2025-12-21T09:00:00.000+0000' })));
    expect(chips().map((c) => c.textContent)).toEqual(['Physio (may be an old version, saved 20 Dec 09:00)', 'Physio two (saved 21 Dec 2025 09:00)']);
  });
  it.each([['kept from an earlier visit', null], ['loaded long ago', loadedAt(120_000)]])('a list %s: the tap asks first, the old version is not filled in, the new one is offered', async (_n, at) => {
    const read = jest.fn(async () => parse(old, newer));
    orderForm(parse(raw('a', 'Physio', { text: 'Old words' })), { readOrderTemplates: read }, at);
    await userEvent.click(chips()[0]);
    expect(await screen.findByText(/"Physio" was changed\. Nothing was filled in from the old version/)).toBeInTheDocument();
    expect(words()).toHaveValue('');
    await userEvent.click(chips()[0]);
    expect(words()).toHaveValue('New words');
    expect(read).toHaveBeenCalledTimes(2); // BUG-0541: every tap asks
  });
  it('still the newest: filled in after the check; retired: said, nothing filled in', async () => {
    const rows = parse(raw('a', 'Physio', { text: 'Words' }));
    const read = jest.fn(async () => rows);
    orderForm(rows, { readOrderTemplates: read }, null);
    await userEvent.click(chips()[0]);
    await waitFor(() => expect(words()).toHaveValue('Words'));
    document.body.innerHTML = '';
    orderForm(rows, { readOrderTemplates: async () => [] }, null);
    await userEvent.click(chips()[0]);
    expect(await screen.findByText('The template "Physio" is no longer in use. Nothing was filled in.')).toBeInTheDocument();
    expect(words()).toHaveValue('');
  });
  it.each(['hangs', 'fails'])('the check %s: filled in, and it says that it may be an old version', async (how) => {
    jest.useFakeTimers();
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    orderForm(parse(raw('a', 'Physio', { text: 'Words' })), { readOrderTemplates: how === 'hangs' ? never : () => Promise.reject(refused()) }, null);
    await user.click(chips()[0]);
    if (how === 'hangs') {
      expect(screen.getByText('Checking for a newer version…')).toBeInTheDocument();
      expect(words()).toHaveValue('');
    }
    await act(async () => void (await jest.advanceTimersByTimeAsync(SECOND_STEP_MS + 10)));
    expect(words()).toHaveValue('Words');
    expect(screen.getByText(/this template may be an old version \(saved 20 Dec 09:00\)\. Check every field\./)).toBeInTheDocument();
  });
  it('a slow check: what was typed meanwhile stays', async () => {
    let come: (r: Array<OrderTemplate>) => void = () => undefined;
    const rows = parse(raw('a', 'Physio', { text: 'Words' }));
    orderForm(rows, { readOrderTemplates: () => new Promise((r) => (come = r)) }, null);
    await userEvent.click(chips()[0]);
    await userEvent.type(words(), 'Mine');
    await act(async () => come(rows));
    expect(words()).toHaveValue('Mine');
    expect(screen.getByText(/Not filled in: you changed the form in the meantime/)).toBeInTheDocument();
  });
  it('filled in, then the list loads and the version is old: said', async () => {
    let rows = parse(raw('a', 'Physio', { text: 'Old words' }));
    let again: () => void = () => undefined;
    const at = loadedAt(0);
    const Rows = () => {
      const [, r] = React.useReducer((n: number) => n + 1, 0);
      again = r;
      return { ...ok(rows), savedAt: at };
    };
    orderForm([], { useOrderTemplatePicks: Rows });
    await userEvent.click(chips()[0]);
    expect(words()).toHaveValue('Old words');
    rows = parse(old, newer);
    act(() => again());
    expect(screen.getByText(/Filled in from "Physio", which was changed or retired since/)).toBeInTheDocument();
  });
});

describe('BUG-0528: new version saved, old one not retired', () => {
  it('only the line about the old one and Retry; the name is not called taken; Retry sends one retire', async () => {
    const rows = [raw('a', 'Physio', { text: 'Old words' })];
    let fail = true;
    const retire = jest.fn(async (u: string) => {
      if (fail) throw refused();
      rows.find((r) => r.uuid === u)!.retired = true;
    });
    const create = jest.fn(async (b: { name: string; template: string }) => (rows.push({ ...raw('b', b.name), template: b.template }), { uuid: 'b' }));
    const api = {
      create,
      retire,
      rename: async (u: string, name: string) => void (rows.find((r) => r.uuid === u)!.name = name),
      names: async () => rows.map((r) => ({ ...r })),
    } as unknown as TemplateApi;
    const Home = () => {
      const [, again] = React.useReducer((n: number) => n + 1, 0);
      return (
        <OrderTemplatesView canManage online templates={ok(parse(...rows).filter((x) => !x.retired))} useHistory={() => ok([])} orderConfig={ok(cfg)} labTests={ok([])} useDrugs={() => ok([])} otherConceptUuid={OTHER} api={api} onSaved={again} />
      );
    };
    renderInApp(<Home />, '/settings/order-templates');
    const sheet = () => within(screen.getAllByRole('dialog').at(-1)!);
    await userEvent.click(screen.getByRole('button', { name: /^Physio/ }));
    await userEvent.click(sheet().getByRole('button', { name: 'Edit' }));
    await userEvent.type(sheet().getByLabelText('Order words'), ' now');
    await userEvent.click(sheet().getByRole('button', { name: 'Save template' }));
    expect(await sheet().findByText(/The new version is saved, but the old one is still active/)).toBeInTheDocument();
    expect(sheet().queryByText(/already has this name/)).toBeNull();
    expect(sheet().queryByText(/Check the fields marked above/)).toBeNull();
    expect(sheet().queryByLabelText('Template name')).toBeNull();
    fail = false;
    await userEvent.click(sheet().getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(create).toHaveBeenCalledTimes(1);
    expect(rows.filter((r) => !r.retired).map((r) => r.uuid)).toEqual(['b']);
  });
});
