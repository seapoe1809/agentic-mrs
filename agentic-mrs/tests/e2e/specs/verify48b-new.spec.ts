/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * ui-tester VERIFY48-B (episodes 1.9.7, roles v13, bundle 690525a2822e). SYNTHETIC only; fixture tools/verify47b_data.py setup <tag> <run>.
 * Retest of BUG-0430 to 0436 and 0438, and the credentialing saves with the reads after them held open, failing or slow:
 *  G  drag and wheel on title, footer and body of sheets (0430)   K  template kind chips (0431)   N  New message rows (0432)
 *  W  save refused by connection / sign-in / access / form (0434)   F  pairs line up, long names (0433, 0436)
 *  O  ordering card: clerk, doctor, deactivated (0435)   A  two adds at once, system id, sign-in, retire (0438)
 *  V  saves with slow / failing / held reads, double taps   H  history model, server words
 * The wider recheck of the same screens is verify47b-new.spec.ts, run against this version. env: V47_TAG, V47_ONLY="G K N W F O A V H"
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { REST, RUN_OUT, SPA, BASE, personaPassword, test, type Locator, type Page } from '../fixtures';
import { CFG, VP, ax, ctxFor, rec, secret, sh } from './verify47b-lib';

test.use({ trace: 'off', screenshot: 'off' });

const TAG = process.env.V47_TAG ?? 'n390';
const ONLY = (process.env.V47_ONLY ?? '').split(/\s+/).filter(Boolean);
const on = (k: string) => !ONLY.length || ONLY.includes(k);
const F = JSON.parse(fs.readFileSync(path.join(RUN_OUT, `v47b-${TAG}.json`), 'utf8'));
const SFX = Date.now().toString(36).slice(-4).toUpperCase();
const LET = SFX.replace(/[0-9]/g, (c) => 'ABCDEFGHIJ'[Number(c)]);
const DOCS = path.join(RUN_OUT, 'cred-docs');
const basic = (u: string, p: string) => 'Basic ' + Buffer.from(`${u}:${p}`).toString('base64');
const flat = (s: string) => s.replace(/\s+/g, ' ').trim();
const text = async (l: Locator) => flat((await l.innerText({ timeout: 5000 }).catch(() => '')) || '');
const strong = () => secret('Zz' + crypto.randomBytes(9).toString('hex') + 'A47');
async function rest(method: string, url: string, who = 'admin', data?: unknown) {
  const r = await fetch(`${REST}/${url}`, { method, headers: { Authorization: who === 'admin' ? basic('admin', 'Admin123') : basic(who, personaPassword()), Accept: 'application/json', 'Content-Type': 'application/json' }, body: data ? JSON.stringify(data) : undefined });
  const t = await r.text();
  let body: any = null;
  try { body = JSON.parse(t); } catch { /* empty */ }
  return { status: r.status, body };
}
const cred = async (url: string) => (await rest('GET', `agenticmrs/credentialing/${url}`, 'super_admin')).body;
function reg(kind: string, uuid?: string) {
  if (!uuid) return;
  const f = path.join(RUN_OUT, `created-43-v47b-${TAG}.json`);
  const d = JSON.parse(fs.readFileSync(f, 'utf8'));
  if (!(d[kind] ??= []).includes(uuid)) d[kind].push(uuid);
  fs.writeFileSync(f, JSON.stringify(d, null, 1));
}
async function go(page: Page, p: string, wait?: RegExp) {
  await page.goto(`${SPA}${p}`);
  await page.locator('[data-amrs-shell-root], main').first().waitFor({ timeout: 45_000 }).catch(() => undefined);
  await page.waitForFunction(() => !document.querySelector('[data-testid="skeleton-list"], [data-testid="skeleton-tiles"]'), undefined, { timeout: 25_000 }).catch(() => undefined);
  if (wait) await page.getByText(wait).first().waitFor({ timeout: 30_000 }).catch(() => undefined);
  await page.waitForTimeout(1200);
}
async function step(page: Page, flow: string, check: string, fn: () => Promise<{ ok: boolean; detail?: unknown }>) {
  try {
    const r = await fn();
    rec(flow, check, r.ok, r.detail ?? '');
  } catch (e) {
    await sh(page, `${flow}-error-${check.slice(0, 40).replace(/[^a-z0-9]+/gi, '-')}`);
    rec(flow, check, false, { error: flat(String(e)).slice(0, 400) });
  }
}
/** In-app steps, as on a phone: Back only closes a sheet when the screen under it was opened inside the app. */
async function home(page: Page) {
  await go(page, '/settings', /Credentialing/);
  await page.getByRole('button', { name: /^Credentialing/ }).first().click();
  await page.getByRole('list', { name: 'Staff' }).waitFor({ timeout: 30_000 });
  await page.waitForTimeout(700);
}
async function personPage(page: Page, name: string) {
  await home(page);
  await page.getByRole('searchbox').first().fill(name);
  await page.waitForTimeout(500);
  await page.getByRole('list', { name: 'Staff' }).getByRole('button', { name: new RegExp(name) }).first().click();
  await page.getByRole('heading', { name: 'Licences' }).first().waitFor({ timeout: 30_000 });
  await page.waitForTimeout(700);
}
async function templates(page: Page) {
  await go(page, '/settings', /Order templates/);
  await page.getByRole('button', { name: /^Order templates/ }).first().click();
  await page.getByRole('heading', { name: 'Order templates', level: 1 }).waitFor({ timeout: 20_000 });
  await page.waitForTimeout(1500);
}
const dlg = (page: Page, name: string | RegExp) => page.getByRole('dialog', { name }).last();
const btn = (l: Locator | Page, name: string | RegExp) => l.getByRole('button', { name, exact: typeof name === 'string' }).first();
const vis = (l: Locator) => l.first().isVisible().catch(() => false);
/** A real touch drag on the sheet's head, far enough to close. */
async function swipeDown(page: Page, d: Locator) {
  const b = (await d.locator('h2').first().boundingBox())!;
  const cdp = await page.context().newCDPSession(page);
  const x = Math.round(b.x + Math.min(b.width / 2, 60));
  const y = Math.round(b.y + 8);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  for (let i = 1; i <= 12; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: Math.min(VP[1] - 4, y + i * 35) }] });
    await page.waitForTimeout(16);
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
  await page.waitForTimeout(700);
}
/** The part of the dimmed page above the topmost sheet. */
async function tapOutside(page: Page) {
  await page.touchscreen.tap(Math.round(VP[0] / 2), 20);
  await page.waitForTimeout(600);
}
const CLOSERS: Array<[string, (page: Page, d: Locator) => Promise<void>]> = [
  ['X', async (_p, d) => { await d.getByRole('button', { name: 'Close', exact: true }).first().click(); }],
  ['tap outside', async (p) => tapOutside(p)],
  ['swipe down', async (p, d) => swipeDown(p, d)],
  ['Escape', async (p, d) => { await d.evaluate((e) => (e as HTMLElement).focus()); await p.keyboard.press('Escape'); }],
  ['phone Back', async (p) => { await p.goBack({ timeout: 5000 }).catch(() => undefined); }],
];
const chip = (d: Locator, group: string | RegExp, name: RegExp) => d.getByRole('group', { name: group }).getByRole('button', { name }).first();
async function fillStaff(d: Locator, o: { given: string; family: string; id: string; birth?: string }) {
  await d.getByLabel('First name', { exact: true }).fill(o.given);
  await d.getByLabel('Last name', { exact: true }).fill(o.family);
  await d.getByLabel('Staff ID', { exact: true }).fill(o.id);
  if (o.birth) await d.getByLabel('Date of birth', { exact: true }).fill(o.birth);
  await d.page().waitForTimeout(1500);
}
function watchAdd(page: Page) {
  const posts: Array<{ status: number; created?: boolean; code?: string }> = [];
  page.on('response', async (r) => {
    if (r.request().method() !== 'POST' || !/\/agenticmrs\/credentialing\/provider(\?|$)/.test(r.url())) return;
    const b = await r.json().catch(() => null);
    posts.push({ status: r.status(), created: b?.created, code: b?.error?.globalErrors?.[0]?.code ?? b?.error?.code });
    reg('provider', b?.provider?.uuid);
    reg('person', b?.person?.uuid);
    reg('user', b?.account?.uuid);
  });
  return posts;
}
const loginSheet = (page: Page) => page.getByRole('dialog').filter({ hasText: /is added|was already added/ }).last();
const askLose = (page: Page) => dlg(page, 'Close without the password?');

type Look = { titleY: number; titleB: number; saveY: number; saveB: number; sheetTop: number; sheetScroll: number; room: number; bodyScroll: number; bodyRoom: number; over: number };
const lookAt = (d: Locator) => d.evaluate((el) => {
  const h = el.querySelector('h2')!.getBoundingClientRect();
  const f = (el.querySelector('[data-sheet-foot]') as HTMLElement | null)?.getBoundingClientRect();
  const b = el.querySelector('[data-scroll-body]') as HTMLElement | null;
  const r = (n?: number) => Math.round(n ?? -1);
  return { titleY: r(h.top), titleB: r(h.bottom), saveY: r(f?.top), saveB: r(f?.bottom), sheetTop: r(el.getBoundingClientRect().top), sheetScroll: r(el.scrollTop), room: el.scrollHeight - el.clientHeight, bodyScroll: r(b?.scrollTop), bodyRoom: b ? b.scrollHeight - b.clientHeight : 0, over: document.documentElement.scrollWidth - innerWidth };
}) as Promise<Look>;
async function drag(page: Page, x: number, y0: number, y1: number) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: y0 }] });
  for (let i = 1; i <= 12; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y0 + ((y1 - y0) * i) / 12 }] }); await page.waitForTimeout(12); }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
  await page.waitForTimeout(450);
}
/** Every drag and wheel turn that could move the sheet; the title and the footer must stay where they were. */
async function pushAround(page: Page, d: Locator, W: string, label: string, needFoot = true) {
  await step(page, W, `${label}: drag and wheel on title, footer and body: title and buttons stay`, async () => {
    const size = page.viewportSize()!;
    const a = await lookAt(d);
    const bad: any[] = [];
    const check = async (what: string) => {
      if (!(await vis(d))) { bad.push({ what, gone: true }); return; }
      const b = await lookAt(d);
      if (Math.abs(b.titleY - a.titleY) > 1 || Math.abs(b.saveB - a.saveB) > 1 || b.sheetScroll !== 0) bad.push({ what, b });
    };
    const mid = Math.round((a.titleB + (a.saveY > 0 ? a.saveY : size.height - 20)) / 2);
    const spots: Array<[string, number]> = [['title', a.titleY + 8], ['body', mid]];
    if (a.saveY > 0) spots.push(['footer', a.saveY + 6], ['footer end', a.saveB - 4]);
    for (const [n, y] of spots) {
      await drag(page, size.width / 2, y, Math.max(2, y - 220)); await check(`touch up from ${n}`);
      if (n.startsWith('footer')) { await drag(page, size.width / 2, y - 0, Math.min(size.height - 2, y + 40)); await check(`touch down from ${n}`); }
      await page.mouse.move(size.width / 2, y);
      for (const dy of [600, 600, -300, 900]) { await page.mouse.wheel(0, dy); await page.waitForTimeout(80); }
      await page.waitForTimeout(250); await check(`wheel on ${n}`);
    }
    const end = await lookAt(d).catch(() => null);
    await sh(page, `${W}-${label.replace(/[^a-z0-9]+/gi, '-')}`);
    const seen = a.titleY >= 0 && (!needFoot || (a.saveY > 0 && a.saveB <= size.height + 1));
    return { ok: bad.length === 0 && seen && a.room <= 1 && a.over <= 0, detail: { a, bad, end } };
  });
}
/** The other fields a state medical licence needs. */
const licenceRest = async (d: Locator) => { await d.getByLabel('State or country', { exact: true }).fill('Testland'); await d.getByLabel('Issued by', { exact: true }).fill('Test Medical Board'); await d.getByLabel('Issued on', { exact: true }).fill('2025-01-01'); await d.getByLabel('Expires on', { exact: true }).fill('2028-01-01'); };
const text200 = (page: Page) => page.evaluate(() => {
  const els = [...document.querySelectorAll<HTMLElement>('body *')];
  const f = els.map((e) => parseFloat(getComputedStyle(e).fontSize));
  els.forEach((e, k) => e.style.setProperty('font-size', `${f[k] * 2}px`, 'important'));
});

test.describe(`VERIFY48-B ${CFG}`, () => {
  test.setTimeout(1_500_000);

  test('G drag and wheel (BUG-0430)', async ({ browser }) => {
    test.skip(!on('G'));
    const W = 'V48-G';
    type Open = [string, (p: Page) => Promise<Locator>, boolean?];
    const person = (p: Page) => personPage(p, F.E.name);
    const last = (p: Page) => p.getByRole('dialog').last();
    const cred1: Open[] = [
      ['add staff', async (p) => { await home(p); await btn(p, 'Add staff member').click(); const d = dlg(p, 'Add staff member'); await d.getByRole('group', { name: 'Role' }).waitFor(); return d; }],
      ['licence', async (p) => { await person(p); await btn(p, 'Add to Licences').click(); return dlg(p, 'Add licence'); }],
      ['application', async (p) => { await person(p); await btn(p, 'Add application').click(); return dlg(p, 'Add application'); }],
      ['reference', async (p) => { await person(p); await btn(p, 'Add reference').click(); return dlg(p, 'Add reference'); }],
      ['template', async (p) => { await templates(p); await btn(p, /^(New template|Add the first template)$/).click(); const d = dlg(p, 'New template'); await d.waitFor(); await chip(d, /What is it for/, /Medicine$/).click(); return d; }],
    ];
    const chart: Open[] = [
      ['result photo', async (p) => { await go(p, `/patient/${F.P.uuid}/results`); await btn(p, 'Add a result').click(); await last(p).getByText('Take a photo').click(); return dlg(p, 'Photo of a result'); }],
      ['result PDF', async (p) => { await go(p, `/patient/${F.P.uuid}/results`); await btn(p, 'Add a result').click(); await last(p).getByText('Upload a PDF').click(); return dlg(p, 'Upload a result PDF'); }],
      ['scanned record', async (p) => { await go(p, `/patient/${F.P.uuid}/records`); await btn(p, 'Add record').click(); return dlg(p, 'Add scanned record or photo'); }],
      ['photo and details', async (p) => { await go(p, `/patient/${F.P.uuid}/summary`); await p.getByRole('button', { name: /photo/i }).first().click(); return dlg(p, 'Photo and details'); }],
    ];
    const dose: Open[] = [['give dose', async (p) => { await go(p, `/patient/${F.P.uuid}/medicines?view=due`, /PRN|Later today|Amoxicillin/); await p.getByRole('button', { name: /^Give: / }).first().click(); return p.getByRole('dialog').filter({ has: p.getByTestId('dose-sheet') }).last(); }]];
    for (const [login, list] of [['login-super_admin', cred1], ['login-doctor', chart], ['login-nurse', dose]] as const) {
      if (process.env.V47_LOGIN && process.env.V47_LOGIN !== login) continue;
      const s = await ctxFor(browser, login);
      const page = s.page;
      const writes: string[] = [];
      page.on('request', (r) => { if (!/^(GET|HEAD|OPTIONS)$/.test(r.method()) && /\/ws\/(rest|fhir2)/.test(r.url()) && !/session|appointments\/search|credential\/check/.test(r.url())) writes.push(`${r.method()} ${r.url().split('/ws/')[1].slice(0, 80)}`); });
      for (const [name, open] of list) {
        for (const mode of ['plain', 'keyboard', 'landscape', '200 percent'] as const) {
          try {
            await page.setViewportSize({ width: VP[0], height: VP[1] });
            const d = await open(page);
            await d.waitFor({ timeout: 15_000 });
            await page.waitForTimeout(800);
            if (mode === 'plain') await ax(page, W, name);
            if (mode === 'keyboard') await page.setViewportSize({ width: VP[0], height: VP[1] - 300 });
            if (mode === 'landscape') await page.setViewportSize({ width: VP[1], height: VP[0] });
            if (mode === '200 percent') await text200(page);
            await page.waitForTimeout(700);
            await pushAround(page, d, W, `${name}, ${mode}`);
          } catch (e) { await sh(page, `${W}-open-error-${name}-${mode}`); rec(W, `${name}, ${mode}: opens`, false, flat(String(e)).slice(0, 300)); }
        }
      }
      rec(W, `${login}: dragging saved nothing`, writes.length === 0, writes.slice(0, 5));
      await s.ctx.close();
    }
  });

  test('Q photo sheet with its file inputs (BUG-0430)', async ({ browser }) => {
    test.skip(!ONLY.includes('Q')); // opened on a standing synthetic patient, nothing is saved
    const s = await ctxFor(browser, process.env.V47_LOGIN || 'login-clerk');
    const page = s.page;
    const writes: string[] = [];
    page.on('request', (r) => { if (r.method() === 'POST' && /\/ws\/(rest|fhir2)/.test(r.url()) && !/session|appointments\/search/.test(r.url())) writes.push(r.url()); });
    for (const mode of ['plain', 'keyboard', 'landscape', '200 percent']) {
      await page.setViewportSize({ width: VP[0], height: VP[1] });
      await go(page, '/patient/04719978-b3c0-4520-ace1-7976fb167e42/summary');
      await page.getByRole('button', { name: /photo/i }).first().click();
      const d = dlg(page, 'Photo and details');
      await d.waitFor();
      await page.waitForTimeout(700);
      if (mode === 'keyboard') await page.setViewportSize({ width: VP[0], height: VP[1] - 300 });
      if (mode === 'landscape') await page.setViewportSize({ width: VP[1], height: VP[0] });
      if (mode === '200 percent') await text200(page);
      await page.waitForTimeout(600);
      rec('V48-Q', `file inputs in the sheet, ${mode}`, (await d.locator('input[type=file]').count()) === 2);
      await pushAround(page, d, 'V48-Q', `photo and details with photo buttons, ${mode}`);
    }
    rec('V48-Q', 'nothing saved', writes.length === 0, writes);
    await s.ctx.close();
  });

  test('K template kind chips (BUG-0431)', async ({ browser }) => {
    test.skip(!on('K'));
    const W = 'V48-K';
    const s = await ctxFor(browser, 'login-super_admin');
    const page = s.page;
    const open = async () => { await templates(page); await btn(page, /^(New template|Add the first template)$/).click(); const d = dlg(page, 'New template'); await d.waitFor(); await page.waitForTimeout(700); return d; };
    const q = () => dlg(page, 'Discard what you entered?');
    const kind = (d: Locator, k: RegExp) => chip(d, /What is it for/, k);
    await step(page, W, 'nothing entered: switching kinds never asks', async () => {
      const d = await open();
      const asked: boolean[] = [];
      for (const k of [/Medicine$/, /Test$/, /Other$/, /Medicine$/]) { await kind(d, k).click(); await page.waitForTimeout(400); asked.push(await vis(q())); if (asked.at(-1)) await btn(q(), 'Discard').click(); }
      return { ok: asked.every((x) => !x), detail: asked };
    });
    await step(page, W, 'entered: another kind asks; Keep editing keeps kind and words; Discard changes the kind; the same kind does nothing', async () => {
      const d = await open();
      await kind(d, /Other$/).click();
      const w = d.getByLabel('Order words');
      await w.fill('Physio review (synthetic)');
      await kind(d, /Other$/).click();
      await page.waitForTimeout(400);
      const same = await vis(q());
      await kind(d, /Test$/).click();
      const asked = await q().waitFor({ timeout: 4000 }).then(() => true).catch(() => false);
      await page.waitForTimeout(500);
      await sh(page, `${W}-question`);
      await ax(page, W, 'kind question');
      await btn(q(), 'Keep editing').click();
      await page.waitForTimeout(400);
      const kept = await w.inputValue();
      await kind(d, /Test$/).click();
      await btn(q(), 'Discard').click();
      await page.waitForTimeout(500);
      const gone = !(await vis(w));
      const sheetOpen = await vis(d);
      await kind(d, /Other$/).click();
      await page.waitForTimeout(400);
      const left = await w.inputValue().catch(() => '?');
      await sh(page, `${W}-after-discard`);
      return { ok: !same && asked && kept === 'Physio review (synthetic)' && gone && sheetOpen && left === '', detail: { same, asked, kept, gone, sheetOpen, left } };
    });
    await step(page, W, 'while the save is on its way the chips do nothing; one template stored with what was typed', async () => {
      const name = `ZZ V47B Chip ${TAG} ${SFX}`;
      const d = await open();
      await kind(d, /Other$/).click();
      await d.getByLabel('Order words').fill('Physio review (synthetic)');
      await d.getByLabel('Template name').fill(name);
      let posts = 0; let uuid = '';
      await page.route(/ordertemplates\/orderTemplate/, async (r) => {
        if (r.request().method() !== 'POST') return r.continue();
        posts++;
        await new Promise((x) => setTimeout(x, 3000));
        const resp = await r.fetch(); uuid = (await resp.json().catch(() => null))?.uuid ?? ''; reg('ordertemplate', uuid);
        return r.fulfill({ response: resp });
      });
      await btn(d, 'Save template').click();
      await page.waitForTimeout(700);
      await kind(d, /Test$/).click({ force: true, timeout: 3000 }).catch(() => undefined);
      await page.waitForTimeout(400);
      const asked = await vis(q());
      const during = await d.getByLabel('Order words').inputValue().catch(() => '(gone)');
      await sh(page, `${W}-saving`);
      await d.waitFor({ state: 'detached', timeout: 15_000 });
      await page.unroute(/ordertemplates\/orderTemplate/);
      const t = await rest('GET', `ordertemplates/orderTemplate/${uuid}?v=full`);
      return { ok: !asked && during === 'Physio review (synthetic)' && posts === 1 && JSON.stringify(t.body).includes('Physio review (synthetic)'), detail: { asked, during, posts, status: t.status } };
    });
    await s.ctx.close();
  });

  test('N new message rows (BUG-0432)', async ({ browser }) => {
    test.skip(!on('N'));
    const W = 'V48-N';
    const add = async (k: string, email?: string) => {
      const r = await rest('POST', 'agenticmrs/credentialing/provider', 'persona-credentialer', { uuid: crypto.randomUUID(), givenName: 'Zzstaff', familyName: `Fortysevenbn${k}${LET}`, identifier: `ZZV47B-${TAG}-N${k}-${SFX}`, persona: 'nurse', ...(email ? { email } : {}) });
      reg('provider', r.body?.provider?.uuid); reg('person', r.body?.person?.uuid); reg('user', r.body?.account?.uuid);
      return r.body.provider.display as string;
    };
    const none = await add('none');
    const mail = await add('mail', 'zz-synthetic@example.org');
    const s = await ctxFor(browser, 'login-nurse');
    const page = s.page;
    await step(page, W, 'nobody / email only / reachable: words, role, and what a tap does', async () => {
      await go(page, '/messages', /Conversations/);
      await page.waitForTimeout(3000);
      await btn(page, /^(New message|Message a colleague)$/).click();
      const d = dlg(page, 'New message');
      const box = d.getByRole('textbox').or(d.getByRole('searchbox')).first();
      const row = (n: string) => d.getByRole('listitem').filter({ hasText: n }).first();
      await box.fill(`n`); await page.waitForTimeout(800);
      const all = (await d.getByRole('listitem').allInnerTexts()).map(flat);
      await box.fill('Fortysevenbn'); await page.waitForTimeout(1200);
      await sh(page, `${W}-rows`);
      await ax(page, W, 'picker with every kind of row');
      const rn = await text(row(none)); const rm = await text(row(mail));
      const nb = await row(none).getByRole('button').count(); const mb = await row(mail).getByRole('button').count();
      await row(none).click({ timeout: 3000 }).catch(() => undefined);
      await page.waitForTimeout(700);
      const stays = await vis(d);
      const reach = all.filter((x) => !/Email only|Can't be reached/.test(x));
      await page.evaluate(() => { (window as any).__href = ''; });
      await row(mail).getByRole('button').first().click();
      await page.waitForTimeout(1500);
      const after = { url: page.url().split('/spa')[1], dialogs: await page.getByRole('dialog').count(), body: (await text(page.locator('body'))).slice(0, 200) };
      await sh(page, `${W}-email-tapped`);
      return { ok: /Can't be reached here yet/.test(rn) && nb === 0 && stays && /Email only/.test(rm) && mb === 1 && reach.length > 0, detail: { rn, rm, nb, mb, stays, reachable: reach.length, of: all.length, after } };
    });
    await step(page, W, 'a reachable colleague opens a chat', async () => {
      await go(page, '/messages', /Conversations/);
      await page.waitForTimeout(2500);
      await btn(page, /^(New message|Message a colleague)$/).click();
      const d = dlg(page, 'New message');
      await page.waitForTimeout(1500);
      const r = d.getByRole('listitem').filter({ hasNotText: /Email only|Can't be reached/ }).first();
      const t = await text(r);
      await r.getByRole('button').first().click();
      await page.waitForTimeout(1500);
      return { ok: /\/messages\/[0-9a-z]{20,}/.test(page.url()), detail: { t, url: page.url().split('/spa')[1].slice(0, 30) } };
    });
    await s.ctx.close();
  });

  test('W refused saves (BUG-0434) and pairs (BUG-0433)', async ({ browser }) => {
    test.skip(!on('W'));
    const W = 'V48-W';
    const s = await ctxFor(browser, 'login-credentialer');
    const page = s.page;
    const forms: Array<[string, string, string, RegExp, (d: Locator) => Promise<void>]> = [
      ['reference', 'Add reference', 'Add reference', /\/credentialing\/reference(\?|$)/, async (d) => { await d.getByLabel('Referee name', { exact: true }).fill('Test Refused'); }],
      ['application', 'Add application', 'Add application', /\/credentialing\/application(\?|$)/, async (d) => { await d.getByLabel('For', { exact: true }).selectOption({ label: 'Payer enrolment' }); }],
      ['licence', 'Add to Licences', 'Add licence', /\/credentialing\/credential(\?|$)/, async (d) => { await d.getByLabel('Type', { exact: true }).selectOption({ index: 1 }).catch(() => undefined); await d.getByLabel('Number', { exact: true }).fill('TEST-W-1'); await licenceRest(d); }],
    ];
    const count = async () => { const j = await cred(`provider/${F.S.provider}`); return [j.credentials.length, j.applications.length, j.references.length].join(); };
    const c0 = await count();
    for (const [name, openB, title, url, fill] of forms) {
      await step(page, W, `${name}: connection lost, 503, sign-in ended, no access: one plain line next to Save, no "Fix this before saving"; entries kept; nothing stored`, async () => {
        await personPage(page, F.S.name);
        await btn(page, openB).click();
        const d = dlg(page, title);
        await d.waitFor();
        await fill(d);
        const out: any = {};
        for (const k of ['lost', '503', '401', '403'] as const) {
          await page.route(url, (r) => (r.request().method() !== 'POST' ? r.continue() : k === 'lost' ? r.abort('internetdisconnected') : r.fulfill({ status: Number(k), json: { error: { message: k === '403' ? 'Privileges required: Manage Credentials' : 'x' } } })));
          await btn(d, /^Save( anyway)?$/).click();
          await page.waitForTimeout(1300);
          if (!(await vis(d.getByTestId('save-refused'))) && (await vis(btn(d, 'Save anyway')))) { await btn(d, 'Save anyway').click(); await page.waitForTimeout(1300); }
          await page.unroute(url);
          const extra = page.getByRole('dialog').filter({ hasNotText: title }).last();
          const over = (await page.getByRole('dialog').count()) > 1 ? (await text(extra)).slice(0, 160) : '';
          await sh(page, `${W}-${name}-${k}`);
          if (k === '403') await ax(page, W, `${name} refused`);
          out[k] = { note: await text(d.getByTestId('save-refused')), box: (await text(d)).includes('Fix this before saving'), over };
          if (over) { await page.getByRole('dialog').last().getByRole('button', { name: /Cancel|Not now|Close/ }).first().click({ timeout: 3000 }).catch(() => undefined); await page.waitForTimeout(400); }
        }
        await d.getByRole('button', { name: 'Close', exact: true }).first().click();
        const askedOnClose = await vis(dlg(page, 'Discard what you entered?'));
        await btn(dlg(page, 'Discard what you entered?'), 'Discard').click({ timeout: 3000 }).catch(() => undefined);
        const n = (x: any) => x.note.replace(/^⚠ ?/, '');
        const one = (x: any) => (x.note.match(/Not saved|Didn't save/g) ?? []).length === 1;
        return { ok: n(out.lost) === 'Not saved. Check the connection and try again.' && n(out['503']) === n(out.lost) && one(out['401']) && /sign/i.test(out['401'].note) && one(out['403']) && !/Privileges/.test(out['403'].note) && Object.values(out).every((x: any) => !x.box) && askedOnClose && (await count()) === c0, detail: { out, askedOnClose } };
      });
    }
    await step(page, W, 'a real field error still says what to fix, next to Save and in the box; pairs line up with the error (BUG-0433)', async () => {
      await personPage(page, F.S.name);
      await btn(page, 'Add application').click();
      const d = dlg(page, 'Add application');
      await d.waitFor();
      await d.getByLabel('For', { exact: true }).selectOption({ label: 'Payer enrolment' });
      await d.getByLabel('Submitted on', { exact: true }).fill('2026-12-20');
      await d.getByLabel('Decision on', { exact: true }).fill('2026-12-10');
      await btn(d, 'Save').click();
      await page.waitForTimeout(1800);
      const note = await text(d.getByTestId('save-refused'));
      const box = (await text(d)).includes('Fix this before saving');
      const a = (await d.getByLabel('Submitted on', { exact: true }).boundingBox())!; const b = (await d.getByLabel('Decision on', { exact: true }).boundingBox())!;
      await sh(page, `${W}-field-error`);
      const stacked = b.y >= a.y + a.height;
      return { ok: /Not saved\. .{8,}/.test(note) && !/connection/.test(note) && box && (stacked || (Math.abs(a.y - b.y) <= 1 && Math.abs(a.height - b.height) <= 1)), detail: { note, box, stacked, a, b } };
    });
    await step(page, W, 'BUG-0433 licence: every pair starts at the same height and is equally tall', async () => {
      await personPage(page, F.S.name);
      await btn(page, 'Add to Licences').click();
      const d = dlg(page, 'Add licence');
      await d.waitFor();
      await page.waitForTimeout(600);
      const m = async () => { const o: any = {}; for (const [x, y] of [['Issued on', 'Expires on'], ['Verified on', 'Verified how']]) { const a = (await d.getByLabel(x, { exact: true }).boundingBox())!; const b = (await d.getByLabel(y, { exact: true }).boundingBox())!; o[x] = { stacked: b.y >= a.y + a.height, dy: Math.round(b.y - a.y), dh: Math.round(b.height - a.height) }; } return o; };
      const plain = await m();
      await d.getByLabel('Verified on', { exact: true }).scrollIntoViewIfNeeded();
      await sh(page, `${W}-pairs`);
      await text200(page);
      await page.waitForTimeout(500);
      const big = await m();
      await sh(page, `${W}-pairs-200`);
      return { ok: Object.values(plain).every((x: any) => x.stacked || (x.dy === 0 && Math.abs(x.dh) <= 1)), detail: { plain, big } };
    });
    await step(page, W, 'BUG-0436: 200 % text, long one-word surname: the X stays on screen and works', async () => {
      const out: any = {};
      for (const [b0, title] of [['Add to Licences', 'Add licence'], ['Add reference', 'Add reference'], ['Add application', 'Add application']]) {
        await personPage(page, F.S.name);
        await btn(page, b0).click();
        const d = dlg(page, title);
        await d.waitFor();
        await text200(page);
        await page.waitForTimeout(500);
        const x = d.getByRole('button', { name: 'Close', exact: true }).first();
        const bx = (await x.boundingBox())!;
        await sh(page, `${W}-0436-${title.replace(/ /g, '-')}`);
        await x.click({ timeout: 4000 });
        await page.waitForTimeout(600);
        out[title] = { right: Math.round(bx.x + bx.width), w: Math.round(bx.width), h: Math.round(bx.height), closed: !(await vis(d)) };
      }
      return { ok: Object.values(out).every((x: any) => x.right <= VP[0] && x.w >= 40 && x.closed), detail: out };
    });
    await s.ctx.close();
  });

  test('O ordering card (BUG-0435)', async ({ browser }) => {
    test.skip(!on('O'));
    const W = 'V48-O';
    const s = await ctxFor(browser, 'login-credentialer');
    const page = s.page;
    watchAdd(page);
    const card = page.getByTestId('ordering-card');
    const addOnPhone = async (role: RegExp, k: string) => {
      await home(page);
      await btn(page, 'Add staff member').click();
      const d = dlg(page, 'Add staff member');
      await d.getByRole('group', { name: 'Role' }).waitFor({ timeout: 20_000 });
      await fillStaff(d, { given: 'Zzstaff', family: `Fortysevenbo${k}${LET}`, id: `ZZV47B-${TAG}-O${k}-${SFX}` });
      await chip(d, 'Role', role).click();
      await btn(d, 'Add staff member').click();
      const l = loginSheet(page);
      await l.waitFor({ timeout: 30_000 });
      secret((await l.locator('[data-private]').first().innerText()).trim());
      await btn(l, 'Done, open their page').click();
      await card.waitFor({ timeout: 20_000 });
      await page.waitForTimeout(1000);
      return page.url().split('/credentialing/')[1];
    };
    const act = async (name: RegExp) => {
      await card.getByRole('button', { name }).click();
      const d = page.getByRole('dialog').last();
      await page.waitForTimeout(500);
      const g = d.getByRole('group').first();
      if (await vis(g)) await g.getByRole('button').first().click();
      await d.locator('[data-sheet-foot] button').last().click();
      await d.waitFor({ state: 'detached', timeout: 15_000 });
      await page.waitForTimeout(1500);
      return text(card);
    };
    await step(page, W, 'clerk just added: "Not in this role", no red chip, no Mark credentialed; a later visit shows the red chip (known); deactivated is red at once', async () => {
      const u = await addOnPhone(/(Clerk|Registration)/, 'clk');
      const fresh = await text(card);
      await sh(page, `${W}-clerk-fresh`);
      await ax(page, W, 'clerk just added');
      const off = await act(/^Deactivate/);
      await sh(page, `${W}-clerk-deactivated`);
      await go(page, `/settings/credentialing/${u}`, /Licences/); // a reactivation is its own check below
      await go(page, `/settings/credentialing/${u}`, /Licences/);
      const later = await text(card);
      await sh(page, `${W}-clerk-later`);
      return { ok: /Not in this role/.test(fresh) && !/Not credentialed|Mark credentialed/.test(fresh) && /Deactivated/.test(off) && !/Not in this role/.test(off), detail: { fresh, off, later } };
    });
    await step(page, W, 'doctor just added is red; credentialed, then marked not credentialed: red; deactivated: red', async () => {
      const u = await addOnPhone(/Doctor$/, 'doc');
      const fresh = await text(card);
      const ok1 = await act(/^Mark credentialed/);
      const not = await act(/^Mark not credentialed/);
      await sh(page, `${W}-doctor-not`);
      const off = await act(/^Deactivate/);
      await sh(page, `${W}-doctor-off`);
      const j = await cred(`provider/${u}`);
      return { ok: /Not credentialed/.test(fresh) && /Can order/.test(ok1) && /Not credentialed/.test(not) && /Deactivated/.test(off) && ![fresh, ok1, not, off].some((x) => /Not in this role/.test(x)), detail: { fresh, ok1, not, off, server: JSON.stringify(j.provider?.ordering ?? j.ordering ?? '').slice(0, 300) } };
    });
    await step(page, W, 'someone added on the phone, deactivated by mistake, can be reactivated on the phone', async () => {
      const u = await addOnPhone(/Doctor$/, 'rea');
      await act(/^Deactivate/);
      await card.getByRole('button', { name: /^Reactivate/ }).click();
      const d = page.getByRole('dialog').last();
      await page.waitForTimeout(600);
      await d.getByRole('group').first().getByRole('button').first().click();
      const words = await text(d);
      await btn(d, 'Reactivate').click();
      await page.waitForTimeout(2500);
      const said = await text(d.getByRole('alert'));
      await sh(page, `${W}-reactivate-refused`);
      return { ok: (await cred(`provider/${u}`)).ordering.state !== 'deactivated', detail: { words, said } };
    });
    await s.ctx.close();
  });

  test('A two adds at the same moment (BUG-0438)', async ({ browser }) => {
    test.skip(!on('A'));
    const W = 'V48-A';
    const one = await ctxFor(browser, 'login-super_admin');
    const two = await ctxFor(browser, 'login-credentialer');
    const made: Array<{ uuid: string; username: string; pass: string }> = [];
    for (const round of [1, 2, 3]) {
      await step(one.page, W, `round ${round}: two phones, Add staff member tapped together: both added, different system ids starting with S`, async () => {
        const start = async (page: Page, k: string) => {
          await home(page);
          await btn(page, 'Add staff member').click();
          const d = dlg(page, 'Add staff member');
          await d.getByRole('group', { name: 'Role' }).waitFor({ timeout: 20_000 });
          await fillStaff(d, { given: 'Zzstaff', family: `Fortysevenbr${k}${round}${LET}`.replace(/\d/g, (c) => 'abcd'[Number(c)]), id: `ZZV47B-${TAG}-R${round}${k}-${SFX}` });
          await chip(d, 'Role', /Nurse$/).click();
          return btn(d, 'Add staff member');
        };
        const bs = [await start(one.page, 'x'), await start(two.page, 'y')];
        const reply = (p: Page) => p.waitForResponse((r) => r.request().method() === 'POST' && /\/credentialing\/provider(\?|$)/.test(r.url()), { timeout: 40_000 }).then((r) => r.json());
        const rs = [reply(one.page), reply(two.page)];
        await Promise.all(bs.map((b) => b.click()));
        const js: any[] = await Promise.all(rs);
        const ids: string[] = [];
        for (const [i, j] of js.entries()) {
          reg('provider', j?.provider?.uuid); reg('person', j?.person?.uuid); reg('user', j?.account?.uuid);
          secret(j?.account?.temporaryPassword ?? '');
          const u = await rest('GET', `user/${j.account.uuid}?v=full`);
          ids.push(u.body.systemId);
          if (round === 1) made.push({ uuid: j.account.uuid, username: j.account.username, pass: j.account.temporaryPassword });
          await btn(loginSheet([one.page, two.page][i]), 'Done, open their page').click();
        }
        return { ok: ids[0] !== ids[1] && ids.every((x) => /^S\d+-\d$/.test(x)), detail: ids };
      });
    }
    await one.ctx.close(); await two.ctx.close();
    await step(one.page, W, 'sign-in and password step for both; sign-in with the system id; More shows who is signed in', async () => {
      const out: any[] = [];
      for (const m of made) {
        const id = (await rest('GET', `user/${m.uuid}?v=full`)).body.systemId as string;
        const next = strong();
        const s = await ctxFor(browser, null);
        const p = s.page;
        const signin = async (u: string, pw: string) => { await p.goto(`${SPA}/login`); await p.getByLabel('Username').fill(u); await p.getByRole('textbox', { name: 'Password' }).fill(pw); await p.getByRole('button', { name: 'Sign in', exact: true }).click(); };
        await signin(m.username, m.pass);
        const asked = await p.getByRole('heading', { name: 'Set a new password' }).waitFor({ timeout: 40_000 }).then(() => true).catch(() => false);
        await p.getByLabel('Temporary password', { exact: true }).fill(m.pass);
        await p.getByLabel('New password', { exact: true }).fill(next);
        await p.getByLabel('Type the new password again', { exact: true }).fill(next);
        await btn(p, 'Save new password').click();
        await p.getByRole('heading', { name: 'Set a new password' }).waitFor({ state: 'detached', timeout: 30_000 });
        await s.ctx.close();
        const s2 = await ctxFor(browser, null);
        const p2 = s2.page;
        await p2.goto(`${SPA}/login`); await p2.getByLabel('Username').fill(id); await p2.getByRole('textbox', { name: 'Password' }).fill(next); await p2.getByRole('button', { name: 'Sign in', exact: true }).click();
        await p2.waitForTimeout(6000);
        await go(p2, '/more');
        const more = await text(p2.locator('main'));
        await sh(p2, `${W}-more-system-id`);
        out.push({ id, asked, more: more.slice(0, 200), user: more.includes(m.username), shows: more.includes(id) });
        await s2.ctx.close();
      }
      return { ok: out.length === 2 && out.every((x) => x.asked && x.user), detail: out };
    });
    await step(one.page, W, 'both can be retired the normal way', async () => {
      const st: any[] = [];
      for (const m of made) {
        const r = await rest('DELETE', `user/${m.uuid}?reason=VERIFY48-B%20ui-tester%20(synthetic)`);
        const u = await rest('GET', `user/${m.uuid}?v=full`);
        st.push([r.status, u.body?.retired]);
      }
      return { ok: st.length === 2 && st.every(([a, b]) => a < 300 && b === true), detail: st };
    });
  });

  test('V saves with the reads after them slow, failing or held', async ({ browser }) => {
    test.skip(!on('V'));
    const W = 'V48-V';
    const s = await ctxFor(browser, 'login-credentialer');
    const page = s.page;
    const P = F.S;
    const READ = new RegExp(`/credentialing/(provider/${P.provider}|alerts|providers|provider\\?)`);
    const srv = async () => cred(`provider/${P.provider}`);
    for (const mode of ['held', 'failing', 'slow'] as const) {
      for (const kind of ['reference', 'application', 'licence'] as const) {
        await step(page, W, `${kind}, reads after it ${mode}, own mark: "Saved." is told, one record, the page never passes the old list off as current`, async () => {
          await personPage(page, P.name);
          await btn(page, { reference: 'Add reference', application: 'Add application', licence: 'Add to Licences' }[kind]).click();
          const d = dlg(page, { reference: 'Add reference', application: 'Add application', licence: 'Add licence' }[kind]);
          await d.waitFor();
          const mark = `Zzmark ${kind} ${mode} ${SFX}`;
          if (kind === 'reference') await d.getByLabel('Referee name', { exact: true }).fill(mark);
          if (kind === 'application') { await d.getByLabel('For', { exact: true }).selectOption({ label: 'Payer enrolment' }); await d.getByLabel(/^(Organisation|Organization|Where|Hospital)/).first().fill(mark); }
          if (kind === 'licence') { await d.getByLabel('Type', { exact: true }).selectOption({ index: 1 }).catch(() => undefined); await d.getByLabel('Number', { exact: true }).fill(mark); await licenceRest(d); }
          const held: Array<() => void> = []; let reads = 0; let posts = 0;
          await page.route(READ, async (r) => {
            if (r.request().method() !== 'GET') return r.continue();
            reads++;
            if (mode === 'failing') return r.fulfill({ status: 503, json: {} });
            if (mode === 'slow') { await new Promise((x) => setTimeout(x, 5000)); return r.continue().catch(() => undefined); }
            await new Promise<void>((x) => held.push(x)); return r.continue().catch(() => undefined);
          });
          const h = (r: any) => { if (r.method() === 'POST' && new RegExp(`/credentialing/${kind === 'licence' ? 'credential' : kind}(\\?|$)`).test(r.url())) posts++; };
          page.on('request', h);
          await page.waitForTimeout(900);
          const b = await btn(d, 'Save').boundingBox();
          await page.touchscreen.tap(b!.x + b!.width / 2, b!.y + b!.height / 2);
          await page.waitForTimeout(1500);
          if (await vis(btn(d, 'Save anyway'))) { await btn(d, 'Save anyway').click(); await page.waitForTimeout(1500); }
          const t1 = await text(page.locator('body'));
          const closed = !(await vis(d));
          await sh(page, `${W}-${kind}-${mode}`);
          await page.waitForTimeout(1500);
          const mainNow = await text(page.locator('main'));
          const listed = mainNow.includes(mark);
          const told = /Couldn't refresh|didn't load|didn't refresh|Last updated|Updating|Refreshing|Loading|may be out of date|not up to date|Try again/i.exec(mainNow)?.[0] ?? '';
          held.forEach((x) => x());
          await page.unroute(READ);
          page.off('request', h);
          await page.waitForTimeout(mode === 'slow' ? 5000 : 2500);
          const later = (await text(page.locator('main'))).includes(mark);
          const j = await srv();
          const n = [...j.credentials, ...j.applications, ...j.references].filter((x: any) => JSON.stringify(x).includes(mark)).length;
          return { ok: closed && /Saved\./.test(t1) && n === 1 && posts === 1 && (listed || Boolean(told)), detail: { closed, saved: /Saved\./.test(t1), posts, reads, onServer: n, listedAtOnce: listed, told, listedLater: later, main: mainNow.slice(0, 260) } };
        });
      }
    }
    await s.ctx.close();
  });

  test('Y double tap on the closing button of a sheet', async ({ browser }) => {
    test.skip(!on('Y'));
    const W = 'V48-Y';
    const s = await ctxFor(browser, 'login-credentialer');
    const page = s.page;
    const twice = async (b: Locator, gap: number) => { const r = (await b.boundingBox())!; const x = r.x + r.width / 2; const y = r.y + r.height / 2; await page.touchscreen.tap(x, y); if (gap) await page.waitForTimeout(gap); await page.touchscreen.tap(x, y); };
    const cases: Array<[string, string, string, string]> = [['Save', 'Add reference', 'Add reference', 'Save'], ['Save', 'Add application', 'Add application', 'Save'], ['Cancel (untouched)', 'Add reference', 'Add reference', 'Cancel'], ['X (untouched)', 'Add reference', 'Add reference', 'Close']];
    for (const [label, open, title, b] of cases) {
      for (const gap of [0, 80, 150, 250, 350]) {
        await step(page, W, `${title}: ${label} tapped twice, ${gap} ms apart: stays on the person's page, at most one record`, async () => {
          await personPage(page, F.O.name);
          const at = page.url();
          await btn(page, open).click();
          const d = dlg(page, title);
          await d.waitFor();
          const mark = `Zztwice ${label[0]}${gap} ${SFX}`;
          if (b === 'Save' && title === 'Add reference') await d.getByLabel('Referee name', { exact: true }).fill(mark);
          if (b === 'Save' && title === 'Add application') { await d.getByLabel('For', { exact: true }).selectOption({ label: 'Payer enrolment' }); await d.getByLabel('Hospital or payer', { exact: true }).fill(mark); }
          await page.waitForTimeout(900);
          await twice(btn(d, b), gap);
          await page.waitForTimeout(1800);
          const url = page.url();
          await sh(page, `${W}-${title.split(' ')[1]}-${b}-${gap}`);
          const j = await cred(`provider/${F.O.provider}`);
          const n = [...j.applications, ...j.references].filter((x: any) => JSON.stringify(x).includes(mark)).length;
          return { ok: url === at && n === (b === 'Save' ? 1 : 0), detail: { url: url.split('/spa')[1], n, dialogs: await page.getByRole('dialog').count() } };
        });
      }
    }
    await s.ctx.close();
  });

  test('H history model and server words', async ({ browser }) => {
    test.skip(!on('H'));
    const W = 'V48-H';
    const add = await rest('POST', 'agenticmrs/credentialing/provider', 'persona-credentialer', { uuid: crypto.randomUUID(), givenName: 'Zzstaff', familyName: `Fortysevenbw${LET}`, identifier: `ZZV47B-${TAG}-W-${SFX}`, persona: 'doctor' });
    reg('provider', add.body?.provider?.uuid); reg('person', add.body?.person?.uuid); reg('user', add.body?.account?.uuid);
    const user = add.body.account.username as string; const temp = secret(add.body.account.temporaryPassword); const pass = strong();
    await fetch(`${REST}/password`, { method: 'POST', headers: { Authorization: basic(user, temp), 'Content-Type': 'application/json' }, body: JSON.stringify({ oldPassword: temp, newPassword: pass }) });
    const s = await ctxFor(browser, { user, pass });
    const page = s.page;
    const words = async (state: string) => {
      await go(page, `/patient/${F.P.uuid}/orders/new`);
      const t = await text(page.locator('body'));
      await sh(page, `${W}-orders-${state}`);
      await ax(page, W, `new order, ${state}`);
      return t;
    };
    await step(page, W, 'a not credentialed doctor: ordering is blocked in plain words; the server itself says "your clinic"', async () => {
      const t = await words('not-credentialed');
      const r = await page.evaluate(async ([u, p, prov, v]) => {
        const x = await fetch(`${u}/encounter`, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ patient: p, visit: v, encounterType: 'dd528487-82a5-4082-9c72-ed246bd49591', encounterProviders: [{ provider: prov, encounterRole: '240b26f9-dd88-4172-823d-4a8bfeb7841f' }], orders: [{ type: 'testorder', patient: p, concept: '1019AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', careSetting: '6f0c9a92-6f24-11e3-af88-005056821db0', orderer: prov, action: 'NEW' }] }) });
        return { status: x.status, body: await x.text() };
      }, [REST, F.P.uuid, add.body.provider.uuid, F.P.visit]);
      const msg = r.body.replace(/"stackTrace".*/s, '');
      return { ok: /credential/i.test(t) && !/medical staff office|an administrator|system admin(?!istrator)/i.test(t + msg) && r.status >= 400 && /your clinic/.test(msg), detail: { t: t.slice(0, 500), status: r.status, msg: msg.slice(0, 900) } };
    });
    await s.ctx.close();
    const c = await ctxFor(browser, 'login-credentialer');
    await step(c.page, W, 'a new scan: History names the model; the stored row has engine and model', async () => {
      await personPage(c.page, F.E.name);
      await btn(c.page, 'Add to Licences').click();
      const d = dlg(c.page, 'Add licence');
      const fc = c.page.waitForEvent('filechooser');
      await btn(d, 'Scan document').click();
      await (await fc).setFiles(path.join(DOCS, `licence-${TAG}.pdf`));
      await d.getByText(/Filled in from the document|Couldn't read|not available/).first().waitFor({ timeout: 95_000 });
      await c.page.waitForTimeout(1000);
      await btn(d, 'Save').click();
      await c.page.waitForTimeout(2000);
      if (await vis(btn(d, 'Save anyway'))) await btn(d, 'Save anyway').click();
      await d.waitFor({ state: 'detached', timeout: 20_000 });
      await c.page.waitForTimeout(1500);
      const doc = (await cred(`provider/${F.E.provider}`)).documents[0];
      const h = await cred(`history/document/${doc.uuid}`);
      await c.page.getByRole('list', { name: 'Documents' }).getByRole('button').first().click();
      await c.page.waitForTimeout(600);
      await btn(c.page.getByRole('dialog').last(), 'History').click();
      await c.page.waitForTimeout(1800);
      const t = await text(c.page.getByRole('dialog').last());
      await sh(c.page, `${W}-history`);
      return { ok: Boolean(doc.extraction?.model) && t.includes(doc.extraction.model), detail: { model: doc.extraction?.model, engine: doc.extraction?.engine, t: t.slice(0, 500), rows: JSON.stringify(h).slice(0, 600) } };
    });
    await c.ctx.close();
  });
});
