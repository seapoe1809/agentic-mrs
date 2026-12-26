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
import { FormsView } from './chart/forms.component';
import { VisitsView } from './chart/visits.component';
import { failed, loading, ok } from './design-gallery/fixtures';
import { fixtureQueueEntries, fixtureQueues } from './design-gallery/wire-gallery';
import { NAME_REPAIR_MS, OrderTemplatesView } from './order-templates/order-templates-home.component';
import { QueueView } from './queue/queue.component';
import { resetCurrencyForTests } from './resources/list-currency';
import {
  NewerVersionError,
  type TemplateApi,
  type TemplateBody,
  TemplateNameInUseError,
  type TemplateName,
  emptyTemplateForm,
  nameLeftOver,
  parseOrderTemplates,
  putNameBack,
  saveTemplate,
} from './resources/order-templates.resource';
import { WardView, wardRowWords } from './screens/ward.component';
import { setOnline, testConfig } from './test-utils/fixtures';
import { renderInApp } from './test-utils/render';
import { SETTLE_MS, resetSettleForTests } from './utils/settle';

// BUG-0543 (plurals), 0544 (forms: "not filled" without an answer), 0555 / 0556 (vitals that did not load on ward and
// queue), 0559 / 0560 (order templates: two admins at once, a save that broke off). Generated data only.

const at = new Date('2026-12-26T10:00:00Z');
const P = 'p-test';
beforeEach(() => {
  resetCurrencyForTests();
  resetSettleForTests();
  setOnline(true);
  (useConfig as jest.Mock).mockReturnValue(testConfig());
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { uuid: 'u', display: 'u', privileges: [], roles: [{ display: 'System Developer' }] } });
});
afterEach(() => jest.useRealTimers());

describe('BUG-0543 one, or more', () => {
  it.each([[1, 'Details (1 encounter)'], [2, 'Details (2 encounters)']])('%s', (n, words) => {
    const encounters = Array.from({ length: n }, (_, i) => ({ uuid: `e${i}`, type: 'Note', datetime: '2026-12-26T09:00:00Z', providers: [] }));
    const visit = { uuid: 'v1', type: 'Clinic visit', start: '2026-12-26T08:00:00Z', encounters, summary: { diagnoses: [], orders: [], notes: [], results: 0 } };
    renderInApp(<VisitsView patientUuid={P} visits={ok([visit]) as never} useObs={(() => ok([])) as never} now={at} />);
    expect(screen.getByRole('button', { name: words })).toBeInTheDocument();
  });
});

describe('BUG-0544 Clinical forms', () => {
  const show = (filled: unknown, lastFilled?: string) =>
    renderInApp(<FormsView patientUuid={P} forms={ok([{ uuid: 'f1', name: 'Test form', lastFilled }]) as never} filled={filled as never} online canFill onOpen={() => undefined} />);
  it('the read of the filled forms hangs: Loading, never "not filled"', () => {
    show(loading());
    expect(screen.getByText('Loading…')).toBeInTheDocument();
    expect(screen.queryByText(/not filled/i)).toBeNull();
  });
  it('it failed: said on the row and above it, with Try again', async () => {
    const f = { ...failed(), retry: jest.fn() };
    show(f);
    expect(screen.getByText("didn't load")).toBeInTheDocument();
    expect(screen.queryByText(/not filled/i)).toBeNull();
    expect(screen.getByRole('button', { name: "Fill Test form. Last filled didn't load" })).toBeEnabled();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(f.retry).toHaveBeenCalledTimes(1);
  });
  it('normal: the date, or "not filled"', () => {
    const { unmount } = show(ok({}));
    expect(screen.getByText('not filled')).toBeInTheDocument();
    unmount();
    show(ok({ f1: '2026-12-26' }), '2026-12-26T09:00:00Z');
    expect(screen.getByText('26 Dec 2026')).toBeInTheDocument();
  });
});

describe('BUG-0555 Ward', () => {
  const ward = { uuid: 'w1', name: 'Ward 1' };
  const list = ['p1', 'p2'].map((u) => ({ patientUuid: u, patientName: `Test ${u}`, visitUuid: `v-${u}`, wardUuid: 'w1' }));
  const show = (rowFacts: Record<string, unknown> | undefined) =>
    renderInApp(
      <WardView
        {...({ ward, wards: ok([ward]), inpatients: ok(list), requests: ok([]), beds: ok([]), showBeds: false, config: ok({}), online: true, can: {}, onAdmit: jest.fn(), onTransfer: jest.fn(), onDischarge: jest.fn(), rowFacts, now: at } as never as React.ComponentProps<typeof WardView>)}
      />,
      '/ward/w1',
    );
  const tab = () => screen.getByRole('button', { name: /^Needs vitals/ });
  it('vitals did not load: no badge, no number, and the tab does not say that all is done', async () => {
    show({ p1: { vitalsFailed: true }, p2: { vitalsFailed: true } });
    expect(screen.getAllByText("Vitals didn't load")).toHaveLength(2);
    expect(screen.getAllByText('Needs vitals')).toHaveLength(1); // the tab only
    expect(tab()).not.toHaveTextContent(/\d/);
    await userEvent.click(tab());
    expect(screen.getByText("Vitals didn't load, so it is not known who needs them.")).toBeInTheDocument();
    expect(screen.queryByText(/has recent vitals/)).toBeNull();
  });
  it('normal: the ones without vitals are counted', () => {
    show({ p1: {}, p2: { vitalsAt: '2026-12-26T09:30:00Z' } });
    expect(tab()).toHaveTextContent('1');
    expect(screen.getAllByText('Needs vitals')).toHaveLength(2);
  });
  it('a critical lab result is still said', () => {
    const t = ((_: string, d: string) => d) as never;
    expect(wardRowWords({ vitalsFailed: true, labCritical: ['Potassium 6.8'] }, 8, t, at)).toMatchObject({ needsVitals: false, critical: expect.any(String) });
  });
});

describe('BUG-0556 Queue', () => {
  const show = (over: Partial<React.ComponentProps<typeof QueueView>>) =>
    renderInApp(<QueueView queues={ok(fixtureQueues)} entries={ok(fixtureQueueEntries(at))} selected="q-consult" onSelect={jest.fn()} statusNames={{ waiting: ['Waiting'], consult: ['In Service'] }} online onCallIn={jest.fn()} onDone={jest.fn()} now={at} {...over} />, '/queue');
  it('failed: on every row and in its spoken name', () => {
    show({ vitalsFailed: true });
    const n = screen.getAllByTestId('queue-vitals').length;
    expect(n).toBeGreaterThan(1);
    expect(screen.getAllByText("Vitals didn't load")).toHaveLength(n);
    expect(screen.getAllByRole('button', { name: /Vitals didn't load/ }).length).toBe(n);
    expect(screen.queryByText(/No vitals yet today/)).toBeNull();
  });
  it('still loading: nothing yet; loaded: as before', () => {
    const { unmount } = show({});
    expect(screen.queryByTestId('queue-vitals')).toBeNull();
    unmount();
    show({ vitals: {} });
    expect(screen.getAllByText('No vitals yet today').length).toBeGreaterThan(0);
  });
});

// ---------------- order templates ----------------

const OTHER = 'c-other';
const net = () => new TypeError('Failed to fetch');
const duplicate = () => Object.assign(new Error('500'), { response: { status: 500 }, responseBody: { error: { message: "Duplicate entry 'Physio' for key 'name'" } } });
const tpl = (text: string, replaces: string | null = null) => JSON.stringify({ type: 'agenticmrs/order/template/test/v1', agenticmrs: { v: 1, kind: 'other', urgency: 'ROUTINE', text, replaces } });
/** Real rows with unique names; `cut` = the line is gone from that write on. */
function world(...first: Array<Partial<TemplateName>>) {
  const w = {
    rows: first.map((r, i) => ({ uuid: `t${i + 1}`, name: 'Physio', retired: false, template: tpl('Old words'), ...r })) as Array<Required<TemplateName>>,
    cut: false,
    renames: 0,
    beforeCreate: undefined as undefined | (() => void),
    api: undefined as unknown as TemplateApi,
  };
  const line = () => {
    if (w.cut) throw net();
  };
  const free = (name: string, but?: string) => {
    if (w.rows.some((r) => r.name === name && r.uuid !== but)) throw duplicate();
  };
  w.api = {
    names: async () => (line(), w.rows.map((r) => ({ ...r }))),
    rename: async (u, name) => {
      line();
      w.renames += 1;
      free(name, u);
      w.rows.find((r) => r.uuid === u)!.name = name;
    },
    create: async (b: TemplateBody) => {
      w.beforeCreate?.();
      line();
      free(b.name);
      const uuid = `t${w.rows.length + 1}`;
      w.rows.push({ uuid, name: b.name, retired: false, template: b.template });
      return { uuid };
    },
    retire: async (u) => (line(), void (w.rows.find((r) => r.uuid === u)!.retired = true)),
  };
  return w;
}
const parsed = (w: ReturnType<typeof world>) =>
  parseOrderTemplates({ results: w.rows.filter((r) => !r.retired).map((r) => ({ ...r, description: r.name, concept: { uuid: OTHER }, drug: null, auditInfo: { dateCreated: '2026-12-20T09:00:00.000+0000' } })) }, OTHER);
const edit = (w: ReturnType<typeof world>, text = 'New words') => saveTemplate(w.api, { form: { ...emptyTemplateForm('other'), text, name: 'Physio' }, otherConceptUuid: OTHER }, parsed(w)[0]);
const LEFT = 'Physio (old version 2026-12-26 t1)';

describe('BUG-0559 two admins save the same template at once', () => {
  it('the second one is told that a newer version is there, not to choose another name; one version stays', async () => {
    const w = world({});
    w.beforeCreate = () => {
      w.beforeCreate = undefined;
      w.rows.push({ uuid: 'theirs', name: 'Physio', retired: false, template: tpl('Their words', 't1') });
    };
    await expect(edit(w)).rejects.toBeInstanceOf(NewerVersionError);
    expect(w.rows).toHaveLength(2);
  });
  it('really another template with that name: as before', async () => {
    const w = world({});
    w.beforeCreate = () => {
      w.beforeCreate = undefined;
      w.rows.push({ uuid: 'other', name: 'Physio', retired: false, template: tpl('Other') });
    };
    await expect(edit(w)).rejects.toBeInstanceOf(TemplateNameInUseError);
  });
});

describe('BUG-0560 a save that broke off after the old one was renamed', () => {
  it('leaves the "(old version …)" name; that is recognised and put back', async () => {
    const w = world({});
    w.beforeCreate = () => (w.cut = true);
    await expect(edit(w)).rejects.toBeTruthy();
    expect(w.rows.map((r) => r.name)[0]).toMatch(/^Physio \(old version /);
    expect(nameLeftOver(parsed(w)).map((x) => x.uuid)).toEqual(['t1']);
    w.cut = false;
    await expect(putNameBack(w.api, 't1')).resolves.toBe(true);
    expect(w.rows.map((r) => r.name)).toEqual(['Physio']);
  });
  it.each<[string, Array<Partial<TemplateName>>]>([
    ['a newer version is there', [{ name: LEFT }, { name: 'Physio', template: tpl('New', 't1') }]],
    ['a newer version was there and is retired', [{ name: LEFT }, { name: 'Physio two', retired: true, template: tpl('New', 't1') }]],
    ['the name is taken', [{ name: LEFT }, { name: 'physio' }]],
    ['it is retired', [{ name: LEFT, retired: true }]],
    ['the name is right already', [{}]],
    ['a very long name was cut', [{ name: `${'x'.repeat(255 - LEFT.length + 6)}${LEFT.slice(6)}` }]],
  ])('%s: nothing is renamed', async (_n, rows) => {
    const w = world(...rows);
    await expect(putNameBack(w.api, 't1')).resolves.toBe(false);
    expect(w.renames).toBe(0);
  });

  const home = (w: ReturnType<typeof world>, online = true) => {
    const Home = () => {
      const [, again] = React.useReducer((n: number) => n + 1, 0);
      return <OrderTemplatesView canManage online={online} templates={ok(parsed(w))} useHistory={() => ok([])} orderConfig={ok({ doseUnits: [], routes: [], frequencies: [], durationUnits: [], dispensingUnits: [] } as never)} labTests={ok([])} useDrugs={() => ok([])} otherConceptUuid={OTHER} api={w.api} onSaved={again} />;
    };
    renderInApp(<Home />, '/settings/order-templates');
  };
  const pass = (ms: number) => act(async () => void (await jest.advanceTimersByTimeAsync(ms)));
  it('at the next opening of the list the phone does it by itself, once', async () => {
    jest.useFakeTimers();
    const w = world({ name: LEFT });
    home(w);
    await pass(NAME_REPAIR_MS - 10);
    expect(w.renames).toBe(0); // an edit on another phone may be under way
    await pass(30);
    expect(w.rows[0].name).toBe('Physio');
    await pass(20000);
    expect(w.renames).toBe(1);
    expect(screen.queryByText(/broke off/)).toBeNull();
  });
  it('an edit on another phone was under way: its new version is found, nothing is renamed', async () => {
    jest.useFakeTimers();
    const w = world({ name: LEFT });
    home(w);
    await pass(1000);
    w.rows.push({ uuid: 't2', name: 'Physio', retired: false, template: tpl('New', 't1') });
    await pass(NAME_REPAIR_MS);
    expect(w.renames).toBe(0);
  });
  it.each(['fails', 'hangs'])('it %s: said, with a button that works', async (how) => {
    jest.useFakeTimers();
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    const w = world({ name: LEFT });
    const { names } = w.api;
    w.api.names = how === 'fails' ? () => Promise.reject(net()) : () => new Promise(() => undefined);
    home(w);
    await pass(NAME_REPAIR_MS + SETTLE_MS + 10);
    expect(screen.getByText('A save of "Physio" broke off. The order form says that it may be an old version.')).toBeInTheDocument();
    w.api.names = names;
    await user.click(screen.getByRole('button', { name: 'Put the name back' }));
    await waitFor(() => expect(w.rows[0].name).toBe('Physio'));
    await waitFor(() => expect(screen.queryByText(/broke off/)).toBeNull());
  });
  it('offline, or with a template open: not now', async () => {
    jest.useFakeTimers();
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    const w = world({ name: LEFT });
    home(w, false);
    await pass(NAME_REPAIR_MS * 2);
    expect(w.renames).toBe(0);
    document.body.innerHTML = '';
    home(w);
    await user.click(within(screen.getByRole('list')).getByRole('button', { name: /^Physio/ }));
    await pass(NAME_REPAIR_MS * 2);
    expect(w.renames).toBe(0);
  });
});
