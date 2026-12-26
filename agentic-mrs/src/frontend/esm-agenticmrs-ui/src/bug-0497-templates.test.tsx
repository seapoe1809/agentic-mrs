/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import * as fs from 'fs';
import * as path from 'path';
import React from 'react';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { openmrsFetch, useConfig, useSession } from '@openmrs/esm-framework';
import { ok } from './design-gallery/fixtures';
import { leftSaves } from './hooks/useSaveSpot';
import { currentCount } from './hooks/useNone';
import { DraftWithAi } from './notes-ai/chart-assist.component';
import { type ChartingClient, ChartingClientContext } from './notes-ai/charting-client';
import { OrderTemplatesView } from './order-templates/order-templates-home.component';
import { deleteAttachment } from './resources/attachments.resource';
import { resetCurrencyForTests } from './resources/list-currency';
import type { OrderEntryConfig } from './resources/orders.resource';
import {
  NewerVersionError,
  type TemplateApi,
  type TemplateBody,
  emptyTemplateForm,
  parseOrderTemplates,
  saveTemplate,
  supersededTemplates,
} from './resources/order-templates.resource';
import { freeBed } from './resources/ward.resource';
import { CosignInboxSection, CosignTiles } from './screens/cosign-lists.component';
import type { CosignFeature } from './components/cosign.component';
import { testConfig } from './test-utils/fixtures';
import { renderInApp } from './test-utils/render';
import { ClientUuidError } from './utils/client-uuid';
import { SETTLE_MS, resetSettleForTests } from './utils/settle';
import { SECOND_STEP_MS } from './utils/within';

// Order templates, beds and records: leaving and lost replies as BUG-0475 / 0477, and BUG-0497 (tab names). The template
// "server" keeps real rows, so a second version or a second active one would show. Generated data only.

const OTHER = 'c-other';
const cfg = { doseUnits: [], routes: [], frequencies: [], durationUnits: [], dispensingUnits: [] } as unknown as OrderEntryConfig;
const net = () => new TypeError('Failed to fetch');
const refused = (status: number) => Object.assign(new Error(String(status)), { response: { status }, responseBody: { error: {} } });
const never = () => new Promise<never>(() => undefined);
type Mode = 'ok' | 'lost' | 'lost-stored' | 'hang' | 'refused';
interface Row { uuid: string; name: string; retired: boolean; template: string; description: string; reason?: string }

function templateServer() {
  const first = JSON.stringify({ type: 'agenticmrs/order/template/test/v1', agenticmrs: { v: 1, kind: 'other', urgency: 'ROUTINE', text: 'Physio review', replaces: null } });
  const s = {
    rows: [{ uuid: 'tpl-1', name: 'Physio', retired: false, template: first, description: 'Physio review' }] as Array<Row>,
    create: 'ok' as Mode,
    retire: 'ok' as Mode,
    read: 'ok' as 'ok' | 'fail' | 'hang',
    creates: 0,
    retires: 0,
    release: undefined as undefined | ((m: Mode) => void),
    hold: false,
  };
  const does = async (mode: Mode, store: () => void) => {
    if (mode === 'refused') throw refused(400);
    if (mode === 'ok' || mode === 'lost-stored') store();
    if (mode === 'hang') return never();
    if (mode !== 'ok') throw net();
  };
  const api: TemplateApi = {
    create: async (b: TemplateBody) => {
      s.creates += 1;
      const uuid = `new-${s.creates}`;
      const mode = s.hold ? await new Promise<Mode>((r) => (s.release = r)) : s.create;
      await does(mode, () => {
        if (s.rows.some((r) => r.name.toLowerCase() === b.name.toLowerCase())) throw Object.assign(refused(500), { responseBody: { error: { message: `Duplicate entry '${b.name}' for key 'name'` } } });
        s.rows.push({ uuid, name: b.name, retired: false, template: b.template, description: b.description });
      });
      return { uuid };
    },
    retire: async (uuid, reason) => {
      s.retires += 1;
      await does(s.retire, () => void Object.assign(s.rows.find((r) => r.uuid === uuid)!, { retired: true, reason }));
    },
    rename: async (uuid, name) => void Object.assign(s.rows.find((r) => r.uuid === uuid)!, { name }),
    names: async () => {
      if (s.read === 'hang') return never();
      if (s.read === 'fail') throw refused(503);
      return s.rows.map((r) => ({ ...r }));
    },
  };
  const active = () => s.rows.filter((r) => !r.retired);
  const list = () => parseOrderTemplates({ results: s.rows.map((r) => ({ ...r, concept: { uuid: OTHER }, drug: null })) }, OTHER).filter((x) => !x.retired);
  return { s, api, active, list };
}
const form = (text: string, name = 'Physio') => ({ ...emptyTemplateForm('other'), text, name });

beforeEach(() => {
  leftSaves.resetForTests();
  resetCurrencyForTests();
  resetSettleForTests();
  (useConfig as jest.Mock).mockReturnValue(testConfig());
  signIn('u-1');
});
afterEach(() => jest.useRealTimers());
const signIn = (uuid: string) => (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { uuid, display: uuid, privileges: [], roles: [{ display: 'System Developer' }] } });

describe('order template: lost replies', () => {
  const edit = (w: ReturnType<typeof templateServer>, text = 'Physio review today') => saveTemplate(w.api, { form: form(text), otherConceptUuid: OTHER }, w.list().find((x) => x.uuid === 'tpl-1') ?? oldOne);
  const oldOne = templateServer().list()[0];

  it('the new version was stored, its reply was lost: found, and only the old one is still retired', async () => {
    const w = templateServer();
    w.s.create = 'lost-stored';
    await expect(edit(w)).resolves.toMatchObject({ uuid: 'new-1', oldRetired: true });
    expect([w.s.creates, w.s.retires, w.active().length]).toEqual([1, 1, 1]);
    expect(w.active()[0].name).toBe('Physio');
  });

  it('it was not stored: "not saved", the old version keeps its name and stays active; the next tap saves once', async () => {
    const w = templateServer();
    w.s.create = 'lost';
    await expect(edit(w)).rejects.toMatchObject({ kind: 'not-saved', unchecked: false });
    expect(w.active()).toMatchObject([{ uuid: 'tpl-1', name: 'Physio' }]);
    w.s.create = 'ok';
    await edit(w);
    expect(w.active()).toMatchObject([{ uuid: 'new-2', name: 'Physio' }]);
  });

  it.each(['fail', 'hang'] as const)('stored, and the read-back %ss: "not confirmed"; the next tap sends no second version and finishes the retire', async (read) => {
    jest.useFakeTimers();
    const w = templateServer();
    const names = w.api.names;
    let n = 0;
    w.api.names = () => ((n += 1) === 2 ? (read === 'hang' ? never() : Promise.reject(refused(503))) : names());
    w.s.create = 'lost-stored';
    const first = edit(w).catch((e) => e);
    await act(async () => void (await jest.advanceTimersByTimeAsync(SETTLE_MS + 10)));
    const e = await first;
    expect(e).toBeInstanceOf(ClientUuidError);
    expect(e.unchecked).toBe(true);
    await expect(edit(w)).resolves.toMatchObject({ uuid: 'new-1', oldRetired: true, found: true });
    expect([w.s.creates, w.active().length]).toEqual([1, 1]);
  });

  it('the first version was stored and the entries were changed since: refused, no third version', async () => {
    const w = templateServer();
    w.s.create = 'ok';
    w.s.retire = 'refused';
    await expect(edit(w)).resolves.toMatchObject({ oldRetired: false });
    await expect(edit(w, 'Something else')).rejects.toBeInstanceOf(NewerVersionError);
    expect(w.s.creates).toBe(1);
  });

  it('New: a lost create is found by what this form sent; the same words from another form are "name in use"', async () => {
    const w = templateServer();
    const names = w.api.names;
    let n = 0;
    w.api.names = () => ((n += 1) === 2 ? Promise.reject(refused(503)) : names());
    w.s.create = 'lost-stored';
    const add = (tryId: string, text = 'Wound care') => saveTemplate(w.api, { form: form(text, 'Wound'), otherConceptUuid: OTHER, tryId });
    await expect(add('a')).rejects.toMatchObject({ unchecked: true });
    await expect(add('b')).rejects.toMatchObject({ code: 'nameInUse' });
    await expect(add('a', 'Changed')).rejects.toBeInstanceOf(NewerVersionError);
    await expect(add('a')).resolves.toMatchObject({ uuid: 'new-1', found: true });
    expect(w.s.creates).toBe(1);
  });

  it('the retire: lost but done = retired; no answer = asked again; unreadable = said to be unsure; never a new version', async () => {
    jest.useFakeTimers();
    const done = templateServer();
    done.s.retire = 'lost-stored';
    await expect(edit(done)).resolves.toMatchObject({ oldRetired: true });
    const hang = templateServer();
    hang.s.retire = 'hang';
    resetSettleForTests();
    const p = edit(hang);
    await act(async () => void (await jest.advanceTimersByTimeAsync(SECOND_STEP_MS + 10)));
    await expect(p).resolves.toEqual({ uuid: 'new-1', oldRetired: false });
    resetSettleForTests();
    const w = templateServer();
    w.s.retire = 'lost';
    const names = w.api.names;
    let n = 0;
    w.api.names = () => ((n += 1) === 2 ? Promise.reject(refused(503)) : names());
    await expect(edit(w)).resolves.toMatchObject({ oldRetired: false, unsure: true });
    w.s.retire = 'ok';
    await expect(edit(w)).resolves.toMatchObject({ uuid: 'new-1', oldRetired: true });
    expect([w.s.creates, w.active().length]).toEqual([1, 1]);
  });

  it('two active versions are found in the list, however they came about', () => {
    const w = templateServer();
    w.s.rows.push({ uuid: 'n', name: 'Physio 2', retired: false, description: 'x', template: w.s.rows[0].template.replace('"replaces":null', '"replaces":"tpl-1"') });
    expect(supersededTemplates(w.list()).map((x) => [x.old.uuid, x.newer.uuid])).toEqual([['tpl-1', 'n']]);
  });
});

describe('order template: the sheet can always be left', () => {
  function Home({ w }: { w: ReturnType<typeof templateServer> }) {
    const [, again] = React.useReducer((n: number) => n + 1, 0);
    return (
      <OrderTemplatesView canManage online templates={ok(w.list())} useHistory={() => ok([])} orderConfig={ok(cfg)} labTests={ok([])} useDrugs={() => ok([])} otherConceptUuid={OTHER} api={w.api} onSaved={again} />
    );
  }
  const sheet = () => screen.getAllByRole('dialog').at(-1)!;
  const start = async (w: ReturnType<typeof templateServer>) => {
    window.history.pushState({ idx: 0 }, '', '/settings');
    renderInApp(<Home w={w} />, '/settings/order-templates');
    await userEvent.click(screen.getByRole('button', { name: /^Physio/ }));
    await userEvent.click(within(sheet()).getByRole('button', { name: 'Edit' }));
    await userEvent.type(within(sheet()).getByLabelText('Order words'), ' today');
    w.s.hold = true;
    await userEvent.click(within(sheet()).getByRole('button', { name: 'Save template' }));
    await waitFor(() => expect(w.s.release).toBeDefined());
  };
  const ways: Array<[string, () => unknown]> = [
    ["Don't wait", () => userEvent.click(within(sheet()).getByRole('button', { name: "Don't wait" }))],
    ['X', () => userEvent.click(within(sheet()).getByRole('button', { name: 'Close' }))],
    ['the page behind it', () => userEvent.click(screen.getAllByTestId('sheet-scrim')[0])],
    ['Escape', () => fireEvent.keyDown(sheet(), { key: 'Escape' })],
  ];
  it.each(ways)('%s closes it while there is no answer, without a question', async (_n, leave) => {
    const w = templateServer();
    await start(w);
    await leave();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await act(async () => w.s.release!('ok'));
    expect((await screen.findAllByText('Order template "Physio" saved.')).length).toBeGreaterThan(0);
    expect(w.active()).toHaveLength(1);
  });

  it('refused after it was closed: the entries are in the message and "Open the form" brings them back; nobody else gets them', async () => {
    const w = templateServer();
    await start(w);
    await userEvent.click(within(sheet()).getByRole('button', { name: "Don't wait" }));
    await act(async () => w.s.release!('refused'));
    const msg = await screen.findByTestId('left-save');
    expect(msg).toHaveTextContent('Not saved');
    expect(msg).toHaveTextContent('Physio review today');
    await userEvent.click(within(msg).getByRole('button', { name: 'Open the form' }));
    expect(within(await screen.findByRole('dialog')).getByLabelText('Order words')).toHaveValue('Physio review today');
    w.s.hold = false;
    await userEvent.click(within(sheet()).getByRole('button', { name: 'Save template' }));
    await waitFor(() => expect(w.active()).toMatchObject([{ description: expect.stringContaining('Physio review today') }]));
    expect(w.active()).toHaveLength(1);
  });

  it('the kept entries are not opened for another user', async () => {
    const w = templateServer();
    await start(w);
    await userEvent.click(within(sheet()).getByRole('button', { name: "Don't wait" }));
    await act(async () => w.s.release!('refused'));
    const form = leftSaves.get()[0].form!;
    signIn('u-2');
    document.body.innerHTML = '';
    renderInApp(<Home w={w} />, form);
    await act(async () => void (await new Promise((r) => setTimeout(r, 50))));
    expect(screen.queryByTestId('left-save')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('closed between the two steps: "Partly saved", the list says two versions are active, one tap retires the old one', async () => {
    const w = templateServer();
    w.s.retire = 'refused';
    await start(w);
    await userEvent.click(within(sheet()).getByRole('button', { name: "Don't wait" }));
    await act(async () => w.s.release!('ok'));
    expect(await screen.findByTestId('left-save')).toHaveTextContent(/Partly saved.*the old one may still be active/s);
    expect(screen.getByText('Two versions of "Physio" are active. The order form offers only the new one.')).toBeInTheDocument();
    w.s.retire = 'ok';
    await userEvent.click(screen.getByRole('button', { name: 'Retire the old version' }));
    await waitFor(() => expect(w.active()).toMatchObject([{ uuid: 'new-1' }]));
    await waitFor(() => expect(screen.queryByText(/Two versions of/)).toBeNull());
    expect(w.s.creates).toBe(1);
  });
});

// ---------------- beds, records ----------------

describe('free a bed, delete a record: read back after a lost reply', () => {
  const fetchMock = openmrsFetch as jest.Mock;
  const server = (write: () => unknown, read: () => unknown) => {
    fetchMock.mockReset();
    fetchMock.mockImplementation(async (_u: string, i?: { method?: string }) => ({ data: await (i?.method === 'DELETE' ? write() : read()) }));
  };
  const writes = () => fetchMock.mock.calls.filter(([, i]) => i?.method === 'DELETE').length;
  const lost = () => Promise.reject(net());
  const beds = (...patients: Array<string>) => () => ({ bedLayouts: [{ bedId: 2, bedUuid: 'b', bedNumber: '2', patients: patients.map((uuid) => ({ uuid })) }] });
  const free = () => freeBed(2, 'p1', 'w1');

  it('bed: normal; lost and free; lost and still taken; unreadable, then the next tap looks first', async () => {
    server(() => ({}), beds());
    await expect(free()).resolves.toBe('saved');
    server(lost, beds('p2'));
    await expect(free()).resolves.toBe('already-saved');
    server(lost, beds('p1'));
    await expect(free()).rejects.toMatchObject({ kind: 'not-saved', unchecked: false });
    server(lost, () => Promise.reject(refused(500)));
    await expect(free()).rejects.toMatchObject({ unchecked: true });
    server(() => ({}), beds());
    await expect(free()).resolves.toBe('already-saved');
    expect(writes()).toBe(0);
  });

  it('bed: no answer at all is given up after the limits', async () => {
    jest.useFakeTimers();
    server(never, never);
    const p = free().catch((e) => e);
    await act(async () => void (await jest.advanceTimersByTimeAsync(2 * SECOND_STEP_MS + 50)));
    expect(await p).toMatchObject({ unchecked: true });
  });

  it('record: lost and gone; lost and still there; an answer that is not a list proves nothing', async () => {
    const del = () => deleteAttachment('a1', 'p1');
    server(lost, () => ({ results: [{ uuid: 'a2' }] }));
    await expect(del()).resolves.toBe('already-saved');
    server(lost, () => ({ results: [{ uuid: 'a1' }] }));
    await expect(del()).rejects.toMatchObject({ kind: 'not-saved', unchecked: false });
    server(lost, () => ({}));
    await expect(del()).rejects.toMatchObject({ unchecked: true });
  });
});

// ---------------- AI draft ----------------

describe('AI draft: it only fills boxes, never those of a note that is being saved', () => {
  const draft = { source: 'llm', provider: 'x', model: null, sections: { subjective: 'AI words' }, suggestedDiagnoses: [], dropped: 0 };
  const show = async () => {
    let come: (d: unknown) => void = () => undefined;
    const client = { chartAssist: () => new Promise((r) => (come = r)), transcribe: never } as unknown as ChartingClient;
    const was = jest.fn();
    const now = jest.fn();
    let set: (v: { disabled: boolean; late: boolean }) => void = () => undefined;
    function Host() {
      const [v, setV] = React.useState({ disabled: false, late: false });
      set = setV;
      return <DraftWithAi facts={{} as never} online disabled={v.disabled} onDraft={v.late ? now : was} />;
    }
    renderInApp(<ChartingClientContext.Provider value={client}><Host /></ChartingClientContext.Provider>, '/patient/p/notes/new');
    await userEvent.type(screen.getByRole('textbox'), 'cough');
    await userEvent.click(screen.getByRole('button', { name: 'Draft with AI' }));
    return { was, now, set: (v: Parameters<typeof set>[0]) => act(async () => set(v)), come: () => act(async () => come(draft)) };
  };
  it('a draft is filled in against the boxes as they are when it comes', async () => {
    const x = await show();
    await x.set({ disabled: false, late: true });
    await x.come();
    expect(x.was).not.toHaveBeenCalled();
    expect(x.now).toHaveBeenCalledTimes(1);
  });
  it('a draft that comes while the note is being saved is dropped', async () => {
    const x = await show();
    await x.set({ disabled: true, late: true });
    await x.come();
    expect(x.now).not.toHaveBeenCalled();
  });
});

// ---------------- counts ----------------

describe('counts from a list that is not current', () => {
  it('no number while it is behind a save or its reload failed', () => {
    expect([currentCount({}, 3), currentCount({}, 0), currentCount({ behind: true }, 3), currentCount({ error: new Error() }, 3)]).toEqual([3, 0, undefined, undefined]);
  });
  it('cosign section and tile', () => {
    const feature = (over: object) => ({ inboxOn: true, canSubmit: true, inbox: { ...ok({ rows: [], total: 0 }), ...over }, sent: { ...ok({ rows: [], total: 0 }), ...over } }) as unknown as CosignFeature;
    const { unmount } = renderInApp(<><CosignInboxSection feature={feature({ behind: true })} /><CosignTiles feature={feature({ behind: true })} /></>, '/today');
    expect(document.body.textContent).not.toMatch(/0|None/);
    unmount();
    renderInApp(<CosignInboxSection feature={feature({})} />, '/today');
    expect(document.body).toHaveTextContent('0');
  });
  it('source: the menu and the tiles take every number through currentCount', () => {
    for (const f of ['shell/nav-drawer.component.tsx', 'screens/cosign-lists.component.tsx']) {
      const s = fs.readFileSync(path.join(__dirname, f), 'utf8');
      expect(s).not.toMatch(/(count|meta|value)[:=]\s*\{?\s*\w+\.(inbox|sent)\.data\??\.total/);
    }
  });
});

// ---------------- BUG-0497 ----------------

describe('BUG-0497 text on glass is readable whatever is behind it', () => {
  const css = fs.readFileSync(path.join(__dirname, 'styles/smoother/tokens.css'), 'utf8');
  const hex = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const lum = (c: Array<number>) => c.map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i], 0);
  const ratio = (a: Array<number>, b: Array<number>) => {
    const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
    return (x + 0.05) / (y + 0.05);
  };
  const all = (name: string) => [...css.matchAll(new RegExp(`--${name}:\\s*([^;]+);`, 'g'))].map((m) => m[1]);
  it.each(['ink', 'ink-2', 'ink-3', 'accent-ink'])('--%s on the glass fill over white and over black: at least 4.5:1, light and dark', (ink) => {
    const fills = all('glass-bg-strong').map((v) => /rgb\((\d+) (\d+) (\d+) \/ ([\d.]+)\)/.exec(v)!.slice(1).map(Number));
    expect(fills).toHaveLength(3); // light, dark, dark by the phone's setting
    fills.forEach(([r, g, b, a], i) => {
      for (const behind of [0, 255]) {
        const back = [r, g, b].map((c) => Math.round(c * a + behind * (1 - a)));
        expect(ratio(hex(all(ink)[i]), back)).toBeGreaterThanOrEqual(4.5);
      }
    });
  });
  it('sticky section heads: the grey count over white and over black, on both page colours', () => {
    const share = Number(/color-mix\(in srgb, var\(--bg\) (\d+)%, transparent\)/.exec(fs.readFileSync(path.join(__dirname, 'kit/kit.scss'), 'utf8'))![1]) / 100;
    for (const page of ['bg', 'bg-chart']) {
      all(page).filter((v) => v.startsWith('#')).forEach((v) => {
        const dark = lum(hex(v.slice(0, 7))) < 0.2;
        const ink = hex(all('ink-3')[dark ? 1 : 0]);
        const back = hex(v.slice(0, 7)).map((c) => Math.round(c * share + (dark ? 255 : 0) * (1 - share)));
        expect(ratio(ink, back)).toBeGreaterThanOrEqual(4.5);
      });
    }
  });
  it('every glass bar uses that fill', () => {
    expect(fs.readFileSync(path.join(__dirname, 'styles/_tokens.scss'), 'utf8')).toMatch(/@mixin amrs-glass \{\s*background: var\(--glass-bg-strong\);/);
    expect(fs.readFileSync(path.join(__dirname, 'shell/shell.scss'), 'utf8')).toMatch(/\.seg \{[^}]*@include t\.amrs-glass;/);
  });
});
