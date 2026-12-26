/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * ui-tester VERIFY47-B (episodes 1.9.6, roles v13, bundle bed96eb3432e). SYNTHETIC only; fixture tools/verify47b_data.py setup <tag>.
 * TASK-0089 / docs/ux/humanizer-review-2026-12-25.md, checked against the review and the owner decisions:
 *  S  add staff: H3 one-time password, H19 possible match, H20 role line, taps   P  first sign-in + password step (H23)
 *  C  credentialing: H10 H11 H17 H26 words   R  H12 H14 H15 H22 H25, scan and reference taps
 *  T  order templates H9, taps   L  H4 long sheets   D  H13 dictation (fake microphone)   M  BUG-0405 menu, Messages, supervised words
 * A temporary password is only ever held in memory; every place that can show one is blurred by a style before the first paint
 * (SECRET_CSS), and traces are off. env: V47_TAG, V47_ONLY="S P C R T L D M", V47_LOGIN (S, C: one login only)
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { REST, RUN_OUT, SPA, BASE, personaPassword, test, type Locator, type Page } from '../fixtures';
import { CFG, VP, append47, ax, ctxFor, rec, secret, sh, taps, zero } from './verify47b-lib';
import { addDays, dayLabel, serverToday } from './server-date';

test.use({ trace: 'off', screenshot: 'off' });

/** The public key for a messaging key (nostr-tools of the app; loaded only when used). */
function npubFromNsec(nsec: string): string {
  const root = path.resolve(__dirname, '../../../src/frontend/esm-agenticmrs-ui/node_modules/nostr-tools/lib/cjs');
  const nip19 = require(`${root}/nip19.js`);
  const { getPublicKey } = require(`${root}/pure.js`);
  return nip19.npubEncode(getPublicKey(nip19.decode(nsec).data));
}
const TAG = process.env.V47_TAG ?? 'b390';
const ONLY = (process.env.V47_ONLY ?? '').split(/\s+/).filter(Boolean);
const on = (k: string) => !ONLY.length || ONLY.includes(k);
const F = JSON.parse(fs.readFileSync(path.join(RUN_OUT, `v47b-${TAG}.json`), 'utf8'));
const SFX = Date.now().toString(36).slice(-4).toUpperCase();
const LET = SFX.replace(/[0-9]/g, (c) => 'ABCDEFGHIJ'[Number(c)]);
const DOCS = path.join(RUN_OUT, 'cred-docs');
const LOGINS = process.env.V47_LOGIN ? [process.env.V47_LOGIN] : ['login-super_admin', 'login-credentialer'];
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

/** H4: title and primary button on screen at the top and at the end of the scroll, and after the last field. */
async function longSheet(page: Page, d: Locator, save: RegExp, label: string, expectLong = true) {
  const look = async () =>
    d.evaluate((el, re) => {
      const rx = new RegExp(re);
      const box = (e: Element) => { const r = e.getBoundingClientRect(); return { y: Math.round(r.top), b: Math.round(r.bottom), h: Math.round(r.height) }; };
      const seen = (e?: Element | null) => {
        if (!e) return false;
        const r = e.getBoundingClientRect();
        if (r.top < -1 || r.bottom > innerHeight + 1 || r.height < 1) return false;
        const at = document.elementFromPoint(r.left + Math.min(r.width / 2, 40), r.top + r.height / 2);
        return Boolean(at && (e.contains(at) || at.contains(e)) && el.contains(at));
      };
      const h = el.querySelector('h2');
      const saveB = [...el.querySelectorAll('[data-sheet-foot] button, [class*="sheetDock"] button')].find((b) => rx.test((b.getAttribute('aria-label') || (b as HTMLElement).innerText).trim()));
      const body = el.querySelector('[data-scroll-body]') as HTMLElement | null;
      return { title: seen(h), save: seen(saveB), titleBox: h && box(h), saveBox: saveB && box(saveB), sheet: box(el), body: body && { ...box(body), sh: body.scrollHeight, ch: body.clientHeight, st: Math.round(body.scrollTop) }, sheetScroll: el.scrollHeight - el.clientHeight, over: document.documentElement.scrollWidth - innerWidth };
    }, save.source);
  await page.waitForTimeout(500);
  const top = await look();
  await d.evaluate((el) => { const b = (el.querySelector('[data-scroll-body]') ?? el) as HTMLElement; b.scrollTop = b.scrollHeight; });
  await page.waitForTimeout(300);
  const end = await look();
  await sh(page, `V47-L-${label}-end`);
  await d.evaluate((el) => { const b = (el.querySelector('[data-scroll-body]') ?? el) as HTMLElement; b.scrollTop = 0; });
  rec('V47-L', `${label}: title and ${save.source} on screen at the top and at the end of the scroll${expectLong ? '' : ' (short sheet: no scroller)'}`,
    top.title && top.save && end.title && end.save && top.over <= 0 && (expectLong ? Boolean(top.body) : !top.body && top.sheetScroll <= 1), { top, end });
  return look;
}
/** A focused field with a lower viewport (stands in for the keyboard), then 200 % text. */
async function keyboardAnd200(page: Page, d: Locator, field: Locator, save: RegExp, label: string, look: () => Promise<any>) {
  await field.focus();
  await page.setViewportSize({ width: VP[0], height: VP[1] - 300 });
  await page.waitForTimeout(500);
  await field.scrollIntoViewIfNeeded().catch(() => undefined);
  await page.waitForTimeout(300);
  const k = await look();
  const f = await field.boundingBox();
  const inside = Boolean(f && k.saveBox && k.titleBox && f.y >= k.titleBox.b - 2 && f.y + f.height <= k.saveBox.y + 2);
  await sh(page, `V47-L-${label}-keyboard`);
  rec('V47-L', `${label}: viewport 300 px lower with a field focused: title, field and Save all on screen`, k.title && k.save && inside, { k, field: f });
  await page.setViewportSize({ width: VP[0], height: VP[1] });
  // the app's text is in px, so the root size alone does nothing: double each element's own size, as Android's text zoom does in a WebView
  await page.evaluate(() => {
    const els = [...document.querySelectorAll<HTMLElement>('body *')];
    const fs = els.map((e) => parseFloat(getComputedStyle(e).fontSize));
    els.forEach((e, k) => e.style.setProperty('font-size', `${fs[k] * 2}px`, 'important'));
  });
  await page.waitForTimeout(600);
  const big = await look();
  await sh(page, `V47-L-${label}-200-top`);
  // reachable: either docked, or the sheet itself scrolls and Save can be brought into view
  await d.evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await page.waitForTimeout(200);
  const big2 = await look();
  await sh(page, `V47-L-${label}-200`);
  await d.evaluate((el) => { el.scrollTop = 0; });
  rec('V47-L', `${label}: 200 % text: title and Save on screen or one scroll away, no sideways scroll`, big.title && big2.save && (big2.title || !big.save) && big.over <= 0, { big, big2 });
  await page.evaluate(() => document.querySelectorAll<HTMLElement>('body *').forEach((e) => e.style.removeProperty('font-size')));
  await page.waitForTimeout(400);
}

test.describe(`VERIFY47-B ${CFG}`, () => {
  test.setTimeout(1_500_000);

  // ------------------------------------------------------------------------------------------------ S add staff
  for (const LOGIN of LOGINS) {
    test(`S add staff as ${LOGIN}`, async ({ browser }) => {
      test.skip(!on('S'));
      const W = `V47-S-${LOGIN.replace('login-', '')}`;
      const s = await ctxFor(browser, LOGIN);
      const page = s.page;
      await s.ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(BASE).origin });
      const posts = watchAdd(page);
      const fam = `Fortysevenb${LOGIN.includes('super') ? 'A' : 'C'}${LET}`;
      const IDN = `ZZV47B-${TAG}-${LOGIN.includes('super') ? 'A' : 'C'}-${SFX}`;
      let firstUuid = '';
      const open = async () => {
        await btn(page, 'Add staff member').click();
        const d = dlg(page, 'Add staff member');
        await d.getByRole('group', { name: 'Role' }).waitFor({ timeout: 20_000 });
        return d;
      };
      await step(page, W, 'H20 role line: every role chip; ordering roles say "can’t order until", the others "doesn’t place orders"', async () => {
        await home(page);
        const d = await open();
        const line = async () => text(d.locator('[class*="form"] > p').first());
        const got: Record<string, string> = { '(none chosen)': await line() };
        const g = d.getByRole('group', { name: 'Role' });
        for (const n of (await g.getByRole('button').allInnerTexts()).map((x) => flat(x).replace(/^✓ ?/, ''))) {
          await g.getByRole('button', { name: new RegExp(`${n}$`) }).first().click();
          await page.waitForTimeout(150);
          got[n] = await line();
        }
        await sh(page, `${W}-H20`);
        await ax(page, W, 'Add staff member');
        const no = Object.entries(got).filter(([, v]) => /This role doesn’t place orders\.$/.test(v)).map(([k]) => k);
        const yes = Object.entries(got).filter(([, v]) => /They can’t order until you mark them credentialed\.$/.test(v)).map(([k]) => k);
        // expected from the persona files (order_policy.sign), not from the phone
        const none = ['clerk', 'credentialer', 'lab_tech', 'doctor', 'nurse', 'midlevel', 'pharmacist'].filter((k) => JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', '..', 'knowledgebase', 'ui', `${k}.json`), 'utf8')).order_policy?.sign === 'none');
        return { ok: no.length === none.length && no.length + yes.length === Object.keys(got).length && no.every((n) => /clerk|registration|lab|credential/i.test(n)), detail: { got, none } };
      });
      await step(page, W, 'Add form with a role chosen: X asks "Discard what you entered?"; Discard closes', async () => {
        const d = dlg(page, 'Add staff member');
        await d.getByRole('button', { name: 'Close', exact: true }).first().click();
        const q = dlg(page, 'Discard what you entered?');
        await q.waitFor({ timeout: 5000 });
        await btn(q, 'Discard').click();
        await page.waitForTimeout(500);
        return { ok: !(await vis(d)) && posts.length === 0 };
      });
      // ---- journey with real taps from Settings
      await step(page, W, 'taps: Settings › Credentialing › Add staff member › role › Add staff member › Done = 5 (review: 5)', async () => {
        await go(page, '/settings', /Credentialing/);
        await zero(page);
        await btn(page, /^Credentialing/).click();
        const d = await open();
        await fillStaff(d, { given: 'Zzstaff', family: fam, id: `${IDN}-1`, birth: '1981-02-02' });
        await chip(d, 'Role', /Doctor$/).click();
        await btn(d, 'Add staff member').click();
        const l = loginSheet(page);
        await l.waitFor({ timeout: 30_000 });
        const before = await taps(page);
        const note = await text(l);
        const pw = secret((await l.locator('[data-private]').first().innerText()).trim());
        await page.waitForTimeout(500);
        await sh(page, `${W}-one-time`);
        await ax(page, W, 'one-time password sheet');
        // ---- H3: each way out asks; "Keep it open" keeps the same password
        for (const [name, close] of CLOSERS) {
          await step(page, W, `H3 ${name}: asks "Close without the password?" (Keep it open / Close); Keep it open shows the same password`, async () => {
            await close(page, l);
            const q = askLose(page);
            const asked = await q.waitFor({ timeout: 4000 }).then(() => true).catch(() => false);
            const qt = await text(q);
            if (name === 'X') { await sh(page, `${W}-H3-question`); await ax(page, W, 'H3 question'); }
            const buttons = (await q.locator('[data-sheet-foot] button').allInnerTexts()).map(flat);
            await btn(q, 'Keep it open').click();
            await page.waitForTimeout(500);
            const same = (await l.locator('[data-private]').first().innerText().catch(() => '')).trim() === pw;
            return { ok: asked && same && !(await vis(q)) && /It can't be shown again\. Copy it or write it down first\./.test(qt) && buttons.join('|') === 'Keep it open|Close' && /\/settings\/credentialing$/.test(page.url()), detail: { asked, same, buttons, qt: qt.replace(pw, '<pwd>'), url: page.url().split('/spa')[1] } };
          });
        }
        // the question itself: Back and Escape mean "keep"
        for (const [name, close] of CLOSERS.filter(([n]) => n === 'phone Back' || n === 'Escape')) {
          await step(page, W, `H3 ${name} on the question itself keeps the password sheet`, async () => {
            await l.getByRole('button', { name: 'Close', exact: true }).first().click();
            const q = askLose(page);
            await q.waitFor({ timeout: 4000 });
            await page.waitForTimeout(300);
            await close(page, q);
            await page.waitForTimeout(500);
            return { ok: !(await vis(q)) && (await l.locator('[data-private]').first().innerText().catch(() => '')).trim() === pw };
          });
        }
        await zero(page);
        await btn(l, 'Done, open their page').click();
        await page.getByText('Next: credentials and documents').first().waitFor({ timeout: 20_000 });
        const total = before + (await taps(page));
        const asked = await vis(askLose(page));
        firstUuid = page.url().split('/credentialing/')[1] ?? '';
        await page.waitForTimeout(800);
        await sh(page, `${W}-page`);
        const main = await text(page.locator('main'));
        const kept = await page.evaluate((p) => [JSON.stringify(localStorage), JSON.stringify(sessionStorage), location.href, JSON.stringify(history.state ?? {}), document.documentElement.outerHTML].some((x) => x.includes(p)), pw);
        append47('taps.jsonl', { cfg: CFG, login: LOGIN, journey: 'Add staff with a login', taps: total, review: 5 });
        return { ok: total <= 5 && !asked && !kept && /Ordering: Not credentialed\. They can’t sign or send orders until you mark them credentialed\./.test(note) && main.includes('can’t order yet'), detail: { total, asked, passwordLeft: kept, note: note.replace(pw, '<pwd>').slice(0, 400), main: main.slice(0, 300) } };
      });
      // ---- H3: Close on the question does close, and a non-ordering role
      await step(page, W, 'H20 + H3: a clerk: "This role doesn’t place orders." on the password sheet; question › Close goes to their page, password gone', async () => {
        await home(page);
        const d = await open();
        await fillStaff(d, { given: 'Zzstaff', family: `${fam}k`, id: `${IDN}-2`, birth: '1981-02-03' });
        await chip(d, 'Role', /(Clerk|Registration)/).click();
        await btn(d, 'Add staff member').click();
        const l = loginSheet(page);
        await l.waitFor({ timeout: 30_000 });
        const t = await text(l);
        const pw = secret((await l.locator('[data-private]').first().innerText()).trim());
        await sh(page, `${W}-H20-clerk`);
        await l.getByRole('button', { name: 'Close', exact: true }).first().click();
        await btn(askLose(page), 'Close without the password').click();
        await page.waitForTimeout(2500);
        const main = await text(page.locator('main'));
        await sh(page, `${W}-H20-clerk-page`);
        return { ok: /This role doesn’t place orders\./.test(t) && !/until you mark them credentialed/.test(t) && !(await vis(l)) && !(await page.content()).includes(pw) && /This role doesn’t place orders\./.test(main), detail: { t: t.replace(pw, '<pwd>').slice(0, 300), url: page.url().split('/spa')[1], main: main.slice(0, 300) } };
      });
      // ---- closing while saving
      for (const [name, close] of CLOSERS) {
        await step(page, W, `H3 ${name} while the save is on its way: the sheet stays, then the password shows (1 POST)`, async () => {
          await home(page);
          await page.route(/\/agenticmrs\/credentialing\/provider(\?|$)/, async (r) => {
            if (r.request().method() === 'POST') await new Promise((ok) => setTimeout(ok, 3500));
            await r.continue().catch(() => undefined);
          });
          const n = posts.length;
          const d = await open();
          await fillStaff(d, { given: 'Zzstaff', family: `${fam}s${name[0].toLowerCase()}${name.length % 7 ? 'x' : 'y'}`, id: `${IDN}-S${CLOSERS.findIndex((c) => c[0] === name)}` });
          await chip(d, 'Role', /(Clerk|Registration)/).click();
          await btn(d, 'Add staff member').click();
          await page.waitForTimeout(500);
          await close(page, d);
          await page.waitForTimeout(600);
          const still = await vis(d);
          const asked = await vis(dlg(page, 'Discard what you entered?'));
          const url = page.url();
          // a second try: Back must keep working as "stay" while it is busy
          if (name === 'phone Back') await page.goBack({ timeout: 3000 }).catch(() => undefined);
          const l = loginSheet(page);
          const shown = await l.waitFor({ timeout: 15_000 }).then(() => true).catch(() => false);
          const pw = shown ? (await l.locator('[data-private]').first().innerText().catch(() => '')).trim() : '';
          await sh(page, `${W}-H3-saving-${name.replace(/ /g, '-')}`);
          await page.unroute(/\/agenticmrs\/credentialing\/provider(\?|$)/);
          if (shown) await btn(l, 'Done, open their page').click();
          return { ok: still && !asked && shown && pw.length >= 8 && posts.length === n + 1 && posts[n].status === 201, detail: { still, asked, shown, pwdLen: pw.length, posts: posts.slice(n), url: url.split('/spa')[1] } };
        });
      }
      // ---- lost answer: added, no password to show -> no question
      await step(page, W, 'H3 no password issued (first answer lost, tapped again): "was already added", every way out closes at once', async () => {
        const out: Record<string, unknown> = {};
        for (const [name, close] of CLOSERS) {
          await home(page);
          let first = true;
          await page.route(/\/agenticmrs\/credentialing\/provider(\?|$)/, async (r) => {
            if (r.request().method() === 'POST' && first) {
              first = false;
              const resp = await r.fetch();
              const b = await resp.json().catch(() => null);
              reg('provider', b?.provider?.uuid); reg('person', b?.person?.uuid); reg('user', b?.account?.uuid);
              return r.abort('failed');
            }
            return r.continue();
          });
          const d = await open();
          await fillStaff(d, { given: 'Zzstaff', family: `${fam}n${'abcde'[CLOSERS.findIndex((c) => c[0] === name)]}`, id: `${IDN}-N${CLOSERS.findIndex((c) => c[0] === name)}` });
          await chip(d, 'Role', /(Clerk|Registration)/).click();
          await btn(d, 'Add staff member').click();
          await d.getByText("Didn't save. Check the connection and try again.").first().waitFor({ timeout: 15_000 });
          await btn(d, 'Add staff member').click();
          const l = loginSheet(page);
          await l.waitFor({ timeout: 20_000 });
          await page.waitForTimeout(400);
          const t = await text(l);
          if (name === 'X') { await sh(page, `${W}-H3-no-password`); await ax(page, W, 'already added, no password'); }
          await close(page, l);
          await page.waitForTimeout(900);
          out[name] = { already: /was already added/.test(t), again: /The temporary password can’t be shown again\. Ask your clinic admin to reset it\./.test(t), asked: await vis(askLose(page)), closed: !(await vis(l)), url: page.url().split('/spa')[1] };
          await page.unroute(/\/agenticmrs\/credentialing\/provider(\?|$)/);
        }
        return { ok: Object.values(out).every((x: any) => x.already && x.again && !x.asked && x.closed), detail: out };
      });
      // ---- H19
      await step(page, W, 'H19 possible match: words, the match is a row; tap asks "Discard what you entered?"; Keep keeps the form; Discard opens that person', async () => {
        await home(page);
        const d = await open();
        const n = posts.length;
        await fillStaff(d, { given: 'Zzstaff', family: fam, id: `${IDN}-DUP`, birth: '1981-02-02' });
        await chip(d, 'Role', /Nurse$/).click();
        await btn(d, 'Add staff member').click();
        const a = d.getByRole('alert', { name: 'This person may already be here' });
        await a.waitFor({ timeout: 20_000 });
        await page.waitForTimeout(500);
        const at = await text(a);
        await sh(page, `${W}-H19`);
        await ax(page, W, 'possible match');
        const row = a.getByRole('button', { name: new RegExp(fam) }).first();
        await row.click();
        const q = dlg(page, 'Discard what you entered?');
        await q.waitFor({ timeout: 5000 });
        await btn(q, 'Keep editing').click();
        await page.waitForTimeout(400);
        const kept = (await d.getByLabel('Last name', { exact: true }).inputValue()) === fam;
        await row.click();
        await q.waitFor({ timeout: 5000 });
        await btn(q, 'Discard').click();
        await page.getByRole('heading', { name: 'Licences' }).first().waitFor({ timeout: 20_000 });
        await page.waitForTimeout(700);
        const opened = page.url().split('/credentialing/')[1];
        await sh(page, `${W}-H19-opened`);
        await page.goBack();
        await page.waitForTimeout(1200);
        const back = page.url().split('/spa')[1];
        return { ok: kept && opened === firstUuid && posts.length === n + 1 && posts[n].status === 400 && at.includes('Staff with the same name and date of birth. Nothing was added. Tap one to check, or add anyway if this is a different person.') && /\/settings\/credentialing$/.test(back), detail: { at, kept, opened, firstUuid, back, posts: posts.slice(n) } };
      });
      await step(page, W, 'H19 a deactivated match says "They were deactivated. You may only need to reactivate them."', async () => {
        const de = await rest('POST', `agenticmrs/credentialing/provider/${firstUuid}/deactivate`, LOGIN.includes('super') ? 'super_admin' : 'persona-credentialer', { reason: 'On leave' });
        await home(page);
        const d = await open();
        await fillStaff(d, { given: 'Zzstaff', family: fam, id: `${IDN}-DUP2`, birth: '1981-02-02' });
        await chip(d, 'Role', /Nurse$/).click();
        await btn(d, 'Add staff member').click();
        const a = d.getByRole('alert', { name: 'This person may already be here' });
        await a.waitFor({ timeout: 20_000 });
        const at = await text(a);
        await page.waitForTimeout(400);
        await sh(page, `${W}-H19-deactivated`);
        await ax(page, W, 'possible match, deactivated');
        return { ok: de.status === 200 && /They were deactivated\. You may only need to reactivate them\./.test(at) && /· Deactivated/.test(at), detail: { st: de.status, at } };
      });
      await s.ctx.close();
    });
  }

  // ------------------------------------------------------------------------------------------------ P first sign-in
  test('P first sign-in and password step (H23)', async ({ browser }) => {
    test.skip(!on('P'));
    const W = 'V47-P';
    const add = await rest('POST', 'agenticmrs/credentialing/provider', 'persona-credentialer', { uuid: crypto.randomUUID(), givenName: 'Zzstaff', familyName: `Fortysevenbpw${LET}`, identifier: `ZZV47B-${TAG}-PW-${SFX}`, persona: 'nurse', birthdate: '1983-02-02' });
    reg('provider', add.body?.provider?.uuid); reg('user', add.body?.account?.uuid); reg('person', add.body?.person?.uuid);
    const user: string = add.body.account.username;
    const temp: string = secret(add.body.account.temporaryPassword);
    const good = strong();
    const s = await ctxFor(browser, null);
    const page = s.page;
    const L = (n: string) => page.getByLabel(n, { exact: true });
    const signInUi = async (p: string) => {
      await page.goto(`${SPA}/login`);
      await page.getByLabel('Username').fill(user);
      await page.getByRole('textbox', { name: 'Password' }).fill(p);
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    };
    const order = () => page.evaluate(() => {
      const y = (e?: Element | null) => (e ? Math.round(e.getBoundingClientRect().top + scrollY) : -1);
      const lab = (t: string) => { const l = [...document.querySelectorAll('label')].find((x) => (x.textContent ?? '').trim().startsWith(t)); return l; };
      const show = [...document.querySelectorAll('button')].find((b) => /^(Show|Hide) passwords$/.test(b.textContent?.trim() ?? ''));
      return { show: y(show), temp: y(lab('Temporary password')), next: y(lab('New password')), rules: y(document.getElementById('amrs-pw-rules')), again: y(lab('Type the new password again')), boxes: [...document.querySelectorAll('main input')].filter((i) => !(i as HTMLInputElement).hidden).map((i) => ({ type: (i as HTMLInputElement).type, ac: i.getAttribute('autocomplete') })) };
    });
    await step(page, W, 'H23: Show passwords above the boxes, rules directly under New password, three boxes as before; axe', async () => {
      await signInUi(temp);
      await page.getByRole('heading', { name: 'Set a new password' }).waitFor({ timeout: 40_000 });
      await page.waitForTimeout(1500);
      const o = await order();
      await sh(page, `${W}-step`);
      await ax(page, W, 'Set a new password');
      return { ok: o.show < o.temp && o.temp < o.next && o.next < o.rules && o.rules < o.again && o.boxes.length === 3 && o.boxes.every((b) => b.type === 'password') && o.boxes.map((b) => b.ac).join() === 'current-password,new-password,new-password', detail: o };
    });
    await step(page, W, 'H23: with New password focused and a viewport 300 px lower, the box and all five rules fit on screen together (one scroll)', async () => {
      await L('New password').focus();
      await page.setViewportSize({ width: VP[0], height: VP[1] - 300 });
      await page.waitForTimeout(400);
      await L('New password').scrollIntoViewIfNeeded();
      await page.waitForTimeout(300);
      const b = (await L('New password').boundingBox())!;
      const r = (await page.locator('section[aria-labelledby="amrs-pw-rules"]').boundingBox())!;
      const li = await page.locator('section[aria-labelledby="amrs-pw-rules"] li').evaluateAll((els) => els.map((e) => ({ t: (e as HTMLElement).innerText.replace(/\s+/g, ' '), seen: e.getBoundingClientRect().bottom <= innerHeight })));
      await sh(page, `${W}-keyboard`);
      await page.locator('section[aria-labelledby="amrs-pw-rules"] li').last().scrollIntoViewIfNeeded();
      await page.waitForTimeout(200);
      const b2 = (await L('New password').boundingBox())!;
      const last = (await page.locator('section[aria-labelledby="amrs-pw-rules"] li').last().boundingBox())!;
      await sh(page, `${W}-keyboard-scrolled`);
      await page.setViewportSize({ width: VP[0], height: VP[1] });
      return { ok: b2.y >= 0 && last.y + last.height <= VP[1] - 300 + 1, detail: { withoutScrolling: { box: b, rules: r, seen: li.filter((x) => x.seen).length, of: li.length }, scrolled: { box: b2, last } } };
    });
    await step(page, W, 'Show passwords shows all three, Hide hides; rules tick while typing; wrong repeat refused on the phone', async () => {
      await btn(page, 'Show passwords').click();
      const t1 = (await order()).boxes.map((b) => b.type);
      await btn(page, 'Hide passwords').click();
      const t2 = (await order()).boxes.map((b) => b.type);
      await L('Temporary password').fill(temp);
      await L('New password').fill('abc');
      const m1 = await page.locator('section[aria-labelledby="amrs-pw-rules"] li[data-met]').count();
      await L('New password').fill(good);
      const m2 = await page.locator('section[aria-labelledby="amrs-pw-rules"] li[data-met]').count();
      await L('Type the new password again').fill(`${good}x`);
      const posts: number[] = [];
      const h = (r: any) => { if (/\/ws\/rest\/v1\/password$/.test(r.url())) posts.push(1); };
      page.on('request', h);
      await btn(page, 'Save new password').click();
      await page.waitForTimeout(800);
      page.off('request', h);
      const err = await text(page.locator('main'));
      await sh(page, `${W}-mismatch`);
      await ax(page, W, 'Set a new password, repeat differs');
      return { ok: t1.every((x) => x === 'text') && t2.every((x) => x === 'password') && m2 > m1 && posts.length === 0, detail: { t1, t2, m1, m2, err: err.slice(0, 700) } };
    });
    await step(page, W, 'right passwords: changed, app opens; old one refused, new one signs in without the step; flag cleared on the server', async () => {
      await L('Type the new password again').fill(good);
      await btn(page, 'Save new password').click();
      await page.getByRole('heading', { name: 'Set a new password' }).waitFor({ state: 'detached', timeout: 30_000 });
      await page.waitForTimeout(3000);
      await sh(page, `${W}-after`);
      const se = async (p: string) => (await (await fetch(`${REST}/session`, { headers: { Authorization: basic(user, p), Accept: 'application/json' } })).json()) as any;
      const oldS = await se(temp);
      const newS = await se(good);
      const flag = newS.user?.userProperties?.forcePassword;
      return { ok: oldS.authenticated === false && newS.authenticated === true && flag !== 'true', detail: { old: oldS.authenticated, now: newS.authenticated, flag, url: page.url().split('/spa')[1], main: (await text(page.locator('main'))).slice(0, 200) } };
    });
    await s.ctx.close();
  });

  // ------------------------------------------------------------------------------------------------ C credentialing words
  for (const LOGIN of LOGINS) {
    test(`C credentialing words and alerts as ${LOGIN}`, async ({ browser }) => {
      test.skip(!on('C'));
      const W = `V47-C-${LOGIN.replace('login-', '')}`;
      const s = await ctxFor(browser, LOGIN);
      const page = s.page;
      const today = await serverToday();
      const D = F.D;
      const list = (n: string) => page.getByRole('list', { name: n });
      const items = async (n: string) => (await list(n).locator(':scope > li').allInnerTexts().catch(() => [])).map(flat);
      if (today !== F.today) rec(W, `NOTE: fixture made on ${F.today}, server day is ${today}`, false);
      await step(page, W, 'H10 home: yesterday / today / tomorrow sentences, Overdue for applications, count line from the parts that are not zero', async () => {
        await go(page, '/settings/credentialing', /Due for renewal/);
        const mine = (await items('Due for renewal')).filter((x) => x.includes(D.name));
        const line = await text(page.locator('#cred-alerts p, section:has([aria-label="Due for renewal"]) p').first());
        const c = await cred('alerts');
        const ov = c.results.filter((x: any) => x.kind === 'application' && x.level === 'expired').length;
        const ex = c.counts.expired - ov;
        const want = [ex ? `${ex} expired` : '', ov === 1 ? '1 application overdue' : ov ? `${ov} applications overdue` : '', c.counts.d30 ? `${c.counts.d30} within 30 days` : '', c.counts.d60 ? `${c.counts.d60} within 60 days` : '', c.counts.d90 ? `${c.counts.d90} within 90 days` : ''].filter(Boolean).join(' · ') + '.';
        await sh(page, `${W}-H10-home`);
        await ax(page, W, 'Credentialing home');
        const has = (re: RegExp, chipRe: RegExp) => mine.some((x) => re.test(x) && chipRe.test(x));
        const checks = {
          credYesterday: has(/BLS certification for .* expired yesterday\./, /Expired/), credToday: has(/ACLS certification for .* expires today\./, /Within 30 days/), credTomorrow: has(/insurance for .* expires tomorrow\./, /Within 30 days/),
          appYesterday: has(/Recredentialing.* was due yesterday\./, /Overdue/), app5: has(/Payer enrolment.* was due 5 days ago\./, /Overdue/), appTomorrow: has(/Hospital privileges.* is due tomorrow\./, /Within 30 days/),
          noBad: !mine.some((x) => /\b1 days\b|\b0 days|Expired.*Recredentialing/.test(x)), line: line === want };
        return { ok: Object.values(checks).every(Boolean), detail: { checks, mine, line, want } };
      });
      await step(page, W, 'H17 / H26 home: filter "Working here / Deactivated"; staff chips "Records active", "Ordering off", "No records yet"; no bare "Active"', async () => {
        const filter = (await page.getByRole('radiogroup', { name: 'Show staff' }).or(page.getByRole('group', { name: 'Show staff' })).first().innerText()).replace(/\s+/g, ' ');
        const rows = await items('Staff');
        const of = (n: string) => rows.find((x) => x.includes(n)) ?? '';
        const bare = rows.filter((x) => /(^|[^a-z] )Active\b/.test(x) && !/Records active/.test(x));
        await page.getByRole('searchbox').first().fill('Fortysevenb');
        await page.waitForTimeout(700);
        await sh(page, `${W}-H17-staff`);
        return { ok: /Working here/.test(filter) && /Deactivated/.test(filter) && /Records active/.test(of(F.K.name)) && /No records yet/.test(of(F.E.name)) && /Ordering off/.test(of(F.L.name)) && bare.length === 0, detail: { filter, K: of(F.K.name), E: of(F.E.name), L: of(F.L.name), D: of(D.name), O: of(F.O.name), S: of(F.S.name), bare: bare.slice(0, 5) } };
      });
      await step(page, W, 'H10 banner per person: D "1 expired, 2 applications overdue, 3 due soon", O "1 application overdue", S "1 due soon"', async () => {
        const got: Record<string, string> = {};
        const chips: Record<string, unknown> = {};
        for (const k of ['D', 'O', 'S']) {
          await go(page, `/settings/credentialing/${F[k].provider}`, /Licences/);
          got[k] = await text(page.locator('main [role="status"], main [class*="alert"]').first());
          chips[k] = { apps: await items('Applications'), other: await items('Other credentials') };
          await sh(page, `${W}-H10-person-${k}`);
          if (k === 'D') await ax(page, W, 'person page with a banner');
        }
        return { ok: /1 expired, 2 applications overdue, 3 due soon\. Renew or update them\./.test(got.D) && /1 application overdue\. Renew or update them\./.test(got.O) && !/0 /.test(got.O) && /1 due soon\. Start the renewal\./.test(got.S) && !/Expired/.test(JSON.stringify((chips.O as any).apps)), detail: { got, chips } };
      });
      await step(page, W, 'H17 / H26 person page: status word per record type, "Not verified yet" / "Verified <date>", empty facts "Not recorded"', async () => {
        await go(page, `/settings/credentialing/${F.K.provider}`, /Licences/);
        const all = [...(await items('Licences')), ...(await items('Board certifications')), ...(await items('Other credentials'))];
        const of = (re: RegExp) => all.find((x) => re.test(x)) ?? '';
        const main = await text(page.locator('main'));
        await sh(page, `${W}-H17-types`);
        await go(page, `/settings/credentialing/${F.E.provider}`, /Licences/);
        const empty = await text(page.locator('main'));
        await sh(page, `${W}-H26-empty`);
        await ax(page, W, 'person page, empty');
        const checks = { lic: /Licence active.*Not verified yet/.test(of(/^State medical licence/)), nmc: /Registration active.*Verified \d/.test(of(/^NMC registration/)), board: /Certification active.*Not verified yet/.test(of(/^Board certification/)), bls: /Certification active/.test(of(/^BLS/)), ins: /Insurance active/.test(of(/insurance/)), other: / Active/.test(of(/^Other/)),
          notRec: (empty.match(/Not recorded/g) ?? []).length >= 1 && !/ — | – /.test(empty.slice(0, empty.indexOf('Licences'))), docs: /No documents yet\. Tap Upload document, or scan one when you add a licence\./.test(empty) };
        return { ok: Object.values(checks).every(Boolean), detail: { checks, all, main: main.slice(0, 250), empty: empty.slice(0, 900) } };
      });
      for (const [re, title, kind] of [[/BLS certification for .* expired yesterday/, /^Edit BLS certification/, 'credential'], [/Recredentialing.* was due yesterday/, /^Edit application/, 'application']] as const) {
        await step(page, W, `H11 tap the ${kind} alert: its edit sheet is open${kind === 'credential' ? ' with Scan document at the top' : ''}; Close stays on the person; Back does not open it again`, async () => {
          await go(page, '/settings/credentialing', /Due for renewal/);
          await list('Due for renewal').getByRole('button', { name: re }).filter({ hasText: D.name }).first().click();
          const d = dlg(page, title);
          await d.waitFor({ timeout: 20_000 });
          await page.waitForTimeout(700);
          const scan = await d.getByRole('button', { name: /Scan document|Attach document/ }).boundingBox();
          await sh(page, `${W}-H11-${kind}`);
          await ax(page, W, `H11 ${kind} sheet`);
          await d.getByRole('button', { name: 'Close', exact: true }).first().click();
          await page.waitForTimeout(700);
          const closed = !(await vis(d));
          const at = page.url().endsWith(D.provider);
          await page.reload();
          await page.getByRole('heading', { name: 'Licences' }).first().waitFor({ timeout: 40_000 });
          await page.waitForTimeout(1500);
          const again = await vis(d);
          await page.goBack();
          await page.waitForTimeout(1200);
          return { ok: closed && at && !again && /\/settings\/credentialing$/.test(page.url()) && (kind === 'application' || Boolean(scan && scan.y < VP[1])), detail: { closed, at, again, scan, back: page.url().split('/spa')[1] } };
        });
      }
      await step(page, W, 'H11 the record is gone (removed after the list loaded): the person page opens, no sheet, no error', async () => {
        const id = crypto.randomUUID();
        const mk = await rest('POST', 'agenticmrs/credentialing/credential', 'super_admin', { uuid: id, provider: F.S.provider, type: 'acls', status: 'active', issuedOn: addDays(today, -600), expiresOn: addDays(today, 9), notes: 'VERIFY47-B (synthetic)' });
        await go(page, '/settings/credentialing', /Due for renewal/);
        const b = list('Due for renewal').getByRole('button', { name: /ACLS certification for .* expires in 9 days/ }).filter({ hasText: F.S.name }).first();
        await b.waitFor({ timeout: 15_000 });
        const del = await rest('DELETE', `agenticmrs/credentialing/credential/${id}?reason=VERIFY47-B%20gone`, 'super_admin');
        await b.click();
        await page.getByRole('heading', { name: 'Licences' }).first().waitFor({ timeout: 20_000 });
        await page.waitForTimeout(1500);
        await sh(page, `${W}-H11-gone`);
        return { ok: mk.status < 300 && del.status < 300 && (await page.getByRole('dialog').count()) === 0 && (await text(page.locator('main'))).includes('BLS'), detail: { mk: mk.status, del: del.status, main: (await text(page.locator('main'))).slice(0, 200) } };
      });
      await step(page, W, 'H26 ordering sheets: the confirm button says the action; reason needed; stored on the server', async () => {
        await go(page, `/settings/credentialing/${F.K.provider}`, /Licences/);
        const out: Array<unknown> = [];
        const card = page.getByTestId('ordering-card');
        const doIt = async (open: string, reason: string, want: string) => {
          await btn(card, open).click();
          const d = page.getByRole('dialog').last();
          await d.waitFor();
          await page.waitForTimeout(400);
          const foot = (await d.locator('[data-sheet-foot] button').allInnerTexts()).map(flat);
          const off = await d.locator('[data-sheet-foot] button').last().isDisabled();
          await sh(page, `${W}-H26-${open.replace(/ /g, '-')}`);
          if (open === 'Deactivate') await ax(page, W, 'Deactivate sheet');
          await btn(d, reason).click();
          await d.locator('[data-sheet-foot] button').last().click();
          await d.waitFor({ state: 'detached', timeout: 15_000 });
          await page.waitForTimeout(1200);
          const st = (await cred(`provider/${F.K.provider}`)).ordering?.state;
          out.push({ open, foot, off, st });
          return foot[1] === open && off && st === want;
        };
        const start = (await cred(`provider/${F.K.provider}`)).ordering?.state;
        const seq: boolean[] = [];
        if (start === 'not_credentialed') seq.push(await doIt('Mark credentialed', 'Privileges approved', 'active'));
        seq.push(await doIt('Mark not credentialed', 'Under review', 'not_credentialed'));
        seq.push(await doIt('Mark credentialed', 'Set in error', 'active'));
        seq.push(await doIt('Deactivate', 'On leave', 'deactivated'));
        seq.push(await doIt('Reactivate', 'Returned to work', 'active'));
        return { ok: seq.every(Boolean), detail: { start, out } };
      });
      await s.ctx.close();
    });
  }

  // ------------------------------------------------------------------------------------------------ R records
  test('R scan, refused saves, references, remove', async ({ browser }) => {
    test.skip(!on('R'));
    const LOGIN = process.env.V47_LOGIN || (VP[0] === 390 ? 'login-credentialer' : 'login-super_admin');
    const W = `V47-R-${LOGIN.replace('login-', '')}`;
    const E = F.E;
    const s = await ctxFor(browser, LOGIN);
    const page = s.page;
    await s.ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(BASE).origin });
    const writes: Array<{ m: string; url: string; status: number }> = [];
    page.on('response', (r) => { if (r.request().method() !== 'GET' && /\/agenticmrs\/credentialing\//.test(r.url()) && !/credential\/check$/.test(r.url())) writes.push({ m: r.request().method(), url: r.url().split('/credentialing/')[1], status: r.status() }); });
    const mails: string[] = [];
    page.on('request', (r) => { if (r.url().startsWith('mailto:')) mails.push(r.url()); });
    const openE = async () => personPage(page, E.name);
    const pick = async (b: Locator, file: string) => {
      const fc = page.waitForEvent('filechooser', { timeout: 10_000 });
      await b.click();
      await (await fc).setFiles(path.join(DOCS, file));
    };
    const toPerson = async () => {
      await go(page, '/settings', /Credentialing/);
      await zero(page);
      await btn(page, /^Credentialing/).click();
      await page.getByRole('list', { name: 'Staff' }).waitFor({ timeout: 30_000 });
      await page.getByRole('searchbox').first().fill(E.name); // typing, not counted
      await page.waitForTimeout(600);
      await page.getByRole('list', { name: 'Staff' }).getByRole('button', { name: new RegExp(E.name) }).first().click();
      await page.getByRole('heading', { name: 'Licences' }).first().waitFor({ timeout: 30_000 });
    };
    await step(page, W, 'taps: licence from a scan, live AI reading = 6 (review: 6, 7 with a warning); stored on the server with its document', async () => {
      await toPerson();
      await btn(page, 'Add to Licences').click();
      const d = dlg(page, 'Add licence');
      await d.waitFor();
      await pick(btn(d, 'Scan document'), `licence-${TAG}.pdf`);
      await d.getByText(/Filled in from the document|Couldn't read|not available/).first().waitFor({ timeout: 95_000 });
      await page.waitForTimeout(1500);
      const w0 = writes.length;
      const t = await text(d);
      await sh(page, `${W}-scan-live`);
      await ax(page, W, 'licence filled in by the scan');
      await btn(d, 'Save').click();
      await page.waitForTimeout(2000);
      const warned = await vis(btn(d, 'Save anyway'));
      const wt = warned ? await text(d.locator('[role="status"]').first()) : '';
      if (warned) await btn(d, 'Save anyway').click();
      await d.waitFor({ state: 'detached', timeout: 20_000 });
      const n = (await taps(page)) + 1; // the file chooser
      append47('taps.jsonl', { cfg: CFG, login: LOGIN, journey: 'Add a licence from a scan', taps: n, warned, review: '6 (7 with a warning)' });
      await page.waitForTimeout(1500);
      const j = await cred(`provider/${E.provider}`);
      const c = (j.credentials ?? []).find((x: any) => x.number === 'TEST-MED-004747');
      return { ok: w0 === 0 && n <= (warned ? 7 : 6) && c?.expiresOn === '2028-03-31' && j.documents?.length === 1, detail: { n, warned, wt, stored: c && { number: c.number, expiresOn: c.expiresOn, issuedOn: c.issuedOn, a: c.issuingAuthority }, docs: j.documents?.length, t: t.slice(0, 500), writes } };
    });
    await step(page, W, 'H26 document: "Read by AI. Checked by <name> on <date>." without the model; History shows the model', async () => {
      await openE();
      await page.getByRole('list', { name: 'Documents' }).getByRole('button').first().click();
      const d = page.getByRole('dialog').last();
      await d.waitFor();
      await page.waitForTimeout(500);
      const t = await text(d);
      const model = (await cred(`provider/${E.provider}`)).documents?.[0]?.extraction?.model;
      await sh(page, `${W}-H26-document`);
      await btn(d, 'History').click();
      await page.waitForTimeout(1500);
      const h = await text(page.getByRole('dialog').last());
      await sh(page, `${W}-H26-document-history`);
      await ax(page, W, 'document history');
      return { ok: /Read by AI\. Checked by .+ on \d+ \w+ \d{4}\./.test(t) && !(model && t.includes(model)) && Boolean(model && h.includes(model)), detail: { t: t.slice(0, 300), model, h: h.slice(0, 500) } };
    });
    const FULL = { readable: true, reason: null, engine: 'local', model: 'mock-v47', local: true, sha256: null, printed: {}, checks: {},
      fields: { doc_type: 'medical_license', holder_name: E.name, number: 'DOC-NUM-9', issuing_authority: 'Document Board', jurisdiction: 'Testland', issued_on: '2024-01-15', expires_on: '2029-05-31', dea_schedules: [] },
      confidence: { doc_type: 0.9, number: 0.95, issuing_authority: 0.3, jurisdiction: 0.95, issued_on: 0.9, expires_on: 0.9 } };
    await step(page, W, 'H14 scan over typed values: "Suggested. Was <old>." and Undo on the replaced fields only; Undo restores one field; nothing saved', async () => {
      await page.route('**/credential-extract', (r) => r.fulfill({ status: 200, json: FULL }));
      await openE();
      const before = (await cred(`provider/${E.provider}`)).credentials.length;
      await btn(page, 'Add to Licences').click();
      const d = dlg(page, 'Add licence');
      await d.waitFor();
      const v = async () => ({ number: await d.getByLabel('Number', { exact: true }).inputValue(), by: await d.getByLabel('Issued by', { exact: true }).inputValue(), state: await d.getByLabel('State or country', { exact: true }).inputValue(), issued: await d.getByLabel('Issued on', { exact: true }).inputValue(), exp: await d.getByLabel('Expires on', { exact: true }).inputValue() });
      await d.getByLabel('Number', { exact: true }).fill('TYPED-1');
      await d.getByLabel('Issued by', { exact: true }).fill('Typed Board');
      await d.getByLabel('Expires on', { exact: true }).fill('2027-02-03');
      const w0 = writes.length;
      await pick(btn(d, 'Scan document'), `licence-${TAG}.pdf`);
      await d.getByText(/Filled in from the document/).first().waitFor({ timeout: 30_000 });
      await page.waitForTimeout(1200);
      const after = await v();
      const t = await text(d);
      const undos = (await d.getByRole('button', { name: /^Undo / }).evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')))) as string[];
      await d.getByLabel('Number', { exact: true }).scrollIntoViewIfNeeded();
      await sh(page, `${W}-H14-replaced`);
      await ax(page, W, 'H14 replaced values');
      await btn(d, 'Undo Number').click();
      await page.waitForTimeout(400);
      const u1 = await v();
      const t1 = await text(d);
      const focusIn = await d.evaluate((e) => e.contains(document.activeElement));
      await btn(d, 'Undo Expires on').click();
      await page.waitForTimeout(300);
      const u2 = await v();
      await sh(page, `${W}-H14-undone`);
      const left = (await d.getByRole('button', { name: /^Undo / }).evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')))) as string[];
      await d.getByRole('button', { name: 'Close', exact: true }).first().click();
      await btn(dlg(page, 'Discard what you entered?'), 'Discard').click();
      await page.waitForTimeout(500);
      const now = (await cred(`provider/${E.provider}`)).credentials.length;
      return { ok: after.number === 'DOC-NUM-9' && /Suggested\. Was TYPED-1\./.test(t) && /Was Typed Board\./.test(t) && /Was 3 Feb 2027\./.test(t) && undos.sort().join('|') === 'Undo Expires on|Undo Issued by|Undo Number' && u1.number === 'TYPED-1' && u1.by === 'Document Board' && u1.exp === '2029-05-31' && focusIn && u2.exp === '2027-02-03' && u2.by === 'Document Board' && u2.number === 'TYPED-1' && left.join() === 'Undo Issued by' && writes.length === w0 && now === before, detail: { after, undos, u1, u2, left, focusIn, writes: writes.slice(w0), hint: (t.match(/Suggested[^.]*\.[^.]*\./g) ?? []).slice(0, 6), t1: t1.includes('TYPED-1') } };
    });
    await step(page, W, 'H14 on a saved record: the scan shows the saved value as "Was", closing asks, the server keeps the old values', async () => {
      await openE();
      await page.getByRole('list', { name: 'Licences' }).getByRole('button').first().click();
      const d = dlg(page, /^Edit /);
      await d.waitFor();
      const w0 = writes.length;
      await pick(btn(d, 'Scan document'), `licence-${TAG}.pdf`);
      await d.getByText(/Filled in from the document/).first().waitFor({ timeout: 30_000 });
      await page.waitForTimeout(1000);
      const t = await text(d);
      await page.goBack();
      const q = dlg(page, 'Discard what you entered?');
      const asked = await q.waitFor({ timeout: 4000 }).then(() => true).catch(() => false);
      await btn(q, 'Discard').click();
      await page.waitForTimeout(700);
      const c = (await cred(`provider/${E.provider}`)).credentials[0];
      return { ok: /Was TEST-MED-004747\./.test(t) && /Was 31 Mar 2028\./.test(t) && asked && c.number === 'TEST-MED-004747' && c.expiresOn === '2028-03-31' && writes.length === w0, detail: { was: t.match(/Was [^.]*\./g), asked, writes: writes.slice(w0) } };
    });
    await page.unroute('**/credential-extract');

    // ---- H12
    const noteSeen = async (d: Locator) => {
      const n = d.getByTestId('save-refused');
      await n.waitFor({ timeout: 10_000 }).catch(() => undefined);
      const nb = await n.boundingBox();
      const sb = await btn(d, 'Save').boundingBox();
      return { t: await text(n), near: Boolean(nb && sb && Math.abs(nb.y - (sb.y + sb.height)) < 60 && nb.y + nb.height <= VP[1]), nb, sb };
    };
    await step(page, W, 'H12 application: refused on the phone (nothing chosen) and by the server (decision before submitted): the reason is next to Save, on screen; nothing stored', async () => {
      await openE();
      await btn(page, 'Add application').click();
      const d = dlg(page, 'Add application');
      await d.waitFor();
      await d.evaluate((el) => { const b = (el.querySelector('[data-scroll-body]') ?? el) as HTMLElement; b.scrollTop = b.scrollHeight; });
      await btn(d, 'Save').click();
      const a = await noteSeen(d);
      await sh(page, `${W}-H12-application`);
      await d.getByLabel('For', { exact: true }).selectOption({ label: 'Payer enrolment' });
      const td = await serverToday();
      await d.getByLabel('Submitted on', { exact: true }).fill(addDays(td, -2));
      await d.getByLabel('Decision on', { exact: true }).fill(addDays(td, -9));
      await btn(d, 'Save').click();
      await page.waitForTimeout(1500);
      const b = await noteSeen(d);
      await sh(page, `${W}-H12-application-server`);
      await ax(page, W, 'application refused');
      const n = (await cred(`provider/${E.provider}`)).applications.length;
      await d.getByLabel('Decision on', { exact: true }).fill(addDays(td, -1));
      await btn(d, 'Save').click();
      await d.waitFor({ state: 'detached', timeout: 15_000 });
      const m = (await cred(`provider/${E.provider}`)).applications.length;
      return { ok: /^⚠ Not saved\. Choose what the application is for\./.test(a.t) && a.near && /Not saved\. /.test(b.t) && b.near && n === 0 && m === 1, detail: { a, b, n, m, writes: writes.slice(-3) } };
    });
    await step(page, W, 'H12 reference: no name, bad email, server refusal and no connection: each shown next to Save', async () => {
      await openE();
      await btn(page, 'Add reference').click();
      const d = dlg(page, 'Add reference');
      await d.waitFor();
      const out: any = {};
      await btn(d, 'Save').click();
      out.name = await noteSeen(d);
      await sh(page, `${W}-H12-reference`);
      await d.getByLabel('Referee name', { exact: true }).fill('Test Refused');
      await d.getByLabel('Email', { exact: true }).fill('nope');
      await btn(d, 'Save').click();
      await page.waitForTimeout(300);
      out.email = await noteSeen(d);
      await d.getByLabel('Email', { exact: true }).fill('ok@example.org');
      for (const [k, st, json] of [['forbidden', 403, { error: { message: 'Privileges required: Manage Credentials' } }], ['down', 503, { error: { message: 'x' } }]] as const) {
        await page.route(/\/credentialing\/reference$/, (r) => (r.request().method() === 'POST' ? r.fulfill({ status: st, json }) : r.continue()));
        await btn(d, 'Save').click();
        await page.waitForTimeout(1200);
        out[k] = await noteSeen(d);
        await page.unroute(/\/credentialing\/reference$/);
      }
      await sh(page, `${W}-H12-reference-down`);
      await ax(page, W, 'reference refused');
      await d.getByRole('button', { name: 'Close', exact: true }).first().click();
      await btn(dlg(page, 'Discard what you entered?'), 'Discard').click();
      return { ok: /Enter the referee’s name/.test(out.name.t) && /email address doesn't look right/.test(out.email.t) && /Only a credentialing admin/.test(out.forbidden.t) && /Not saved\. Check the connection and try again\./.test(out.down.t) && Object.values(out).every((x: any) => x.near && !/Privileges required/.test(x.t)), detail: out };
    });

    // ---- H15 / H25
    const plain = (x: string) => String(x).replace(/&amp;/g, '&').replace(/&#0?39;/g, "'"); // the REST answer escapes "&"
    const REF = "Zoë O'Référée & Söns";
    await step(page, W, 'taps: request a reference = 7 (review: 7), H15 words; "Copy the text" = the mailto text; marked requested on the server', async () => {
      await toPerson();
      await btn(page, 'Add reference').click();
      const d = dlg(page, 'Add reference');
      await d.waitFor();
      await d.getByLabel('Referee name', { exact: true }).fill(REF);
      await d.getByLabel('Role and organisation').fill('Head of Surgery, City 50% Hospital');
      await d.getByLabel('Email', { exact: true }).fill('ref+test@example.org');
      await btn(d, 'Save').click();
      await d.waitFor({ state: 'detached', timeout: 15_000 });
      await page.waitForTimeout(1200);
      await page.getByRole('button', { name: `Request reference from ${REF}` }).click();
      const q = dlg(page, 'Did you send it?');
      await q.waitFor({ timeout: 15_000 });
      await page.waitForTimeout(800);
      const n0 = await taps(page);
      const t = await text(q);
      await sh(page, `${W}-H15`);
      await ax(page, W, 'Did you send it?');
      const href = mails[mails.length - 1] ?? '';
      const [, to, qs] = /^mailto:([^?]*)\?(.*)$/.exec(href) ?? [];
      const h = Object.fromEntries((qs ?? '').split('&').map((x) => [x.split('=')[0], decodeURIComponent(x.split('=').slice(1).join('='))]));
      const want = `To: ${decodeURIComponent(to ?? '')}\nSubject: ${h.subject}\n\n${(h.body ?? '').replace(/\r\n/g, '\n')}`;
      await btn(q, 'Copy the text').click();
      await page.waitForTimeout(500);
      const clip = (await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, '\n');
      const copied = await vis(btn(q, 'Copied'));
      // the phone refuses the clipboard: the text is shown, the same words
      await page.evaluate(() => { (navigator.clipboard as any).writeText = () => Promise.reject(new Error('denied')); });
      await btn(q, 'Copied').click();
      await page.waitForTimeout(400);
      const shown = await q.getByTestId('mail-text').evaluate((e) => e.textContent ?? '').catch(() => '');
      const fail = await text(q);
      await sh(page, `${W}-H15-copy-failed`);
      await ax(page, W, 'Copy the text failed');
      const st0 = (await cred(`provider/${E.provider}`)).references.find((x: any) => plain(x.refereeName) === REF)?.status;
      await zero(page);
      await btn(q, 'Yes, I sent it').click();
      await q.waitFor({ state: 'detached', timeout: 15_000 });
      const n = n0 + (await taps(page)) + 1; // Send in the mail app
      append47('taps.jsonl', { cfg: CFG, login: LOGIN, journey: 'Request a reference', taps: n, review: 7 });
      const r = (await cred(`provider/${E.provider}`)).references.find((x: any) => plain(x.refereeName) === REF);
      return { ok: n <= 7 && t.includes(`We asked your mail app to open an email to ${REF}.`) && /No email opened\? Copy the text/.test(t) && decodeURIComponent(to ?? '') === 'ref+test@example.org' && clip === want && copied && shown === want && /Couldn't copy\. Press and hold the text below to copy it\./.test(fail) && st0 === 'not_requested' && r?.status === 'requested', detail: { n, t, same: clip === want, shownSame: shown === want, clip: clip.slice(0, 500), st0, r: r && { s: r.status, on: r.requestedOn } } };
    });
    await step(page, W, 'H25 They declined: asks first, Cancel changes nothing, a failed save says so, then stored as declined; no Request button after', async () => {
      await openE();
      const b = page.getByRole('button', { name: `They declined: ${REF}` });
      const get = async () => (await cred(`provider/${E.provider}`)).references.find((x: any) => plain(x.refereeName) === REF);
      const r0 = await get();
      await page.locator('#cred-references').scrollIntoViewIfNeeded().catch(() => undefined);
      await b.scrollIntoViewIfNeeded();
      await sh(page, `${W}-H25-row`);
      await b.click();
      const q = dlg(page, `Did ${REF} decline?`);
      await q.waitFor({ timeout: 5000 });
      await page.waitForTimeout(400);
      await sh(page, `${W}-H25-confirm`);
      await ax(page, W, 'They declined, confirm');
      await btn(q, 'Cancel').click();
      await page.waitForTimeout(400);
      const r1 = await get();
      await b.click();
      await q.waitFor();
      await page.route(/\/credentialing\/reference\//, (r) => (r.request().method() === 'POST' ? r.abort('failed') : r.continue()));
      await btn(q, 'They declined').click();
      await page.waitForTimeout(1000);
      const failT = await text(q);
      await page.unroute(/\/credentialing\/reference\//);
      const r2 = await get();
      await btn(q, 'They declined').click();
      await q.waitFor({ state: 'detached', timeout: 15_000 });
      await page.waitForTimeout(1500);
      const r3 = await get();
      const row = await text(page.getByRole('list', { name: 'References' }).locator(':scope > li').first());
      await sh(page, `${W}-H25-declined`);
      const hist = await cred(`reference/${r3.uuid}/history`);
      return { ok: r1.status === 'requested' && r2.status === 'requested' && /Didn't save/.test(failT) && r3.status === 'declined' && r3.requestedOn === r0.requestedOn && /Declined/.test(row) && !/Ask again|Request reference|They declined/.test(row) && /Upload letter/.test(row) && /declined/.test(JSON.stringify(hist)), detail: { r0: r0.status, r1: r1.status, r2: r2.status, r3: r3.status, failT: failT.slice(0, 250), row } };
    });
    await step(page, W, 'H22 remove: reason chips, Remove off until one is chosen; the chip words and the typed "Other" words are what History stores', async () => {
      const out: any[] = [];
      for (const [i, [pickName, typed, want]] of ([['Added by mistake', '', 'Added by mistake'], ['Wrong person', '', 'Wrong person'], ['Duplicate', '', 'Duplicate'], ['Other', 'Typed for the wrong hospital', 'Typed for the wrong hospital']] as const).entries()) {
        const id = crypto.randomUUID();
        await rest('POST', 'agenticmrs/credentialing/credential', 'super_admin', { uuid: id, provider: E.provider, type: 'other', number: `RM-${i}`, status: 'active', notes: 'VERIFY47-B (synthetic)' });
        await openE();
        await page.getByRole('list', { name: 'Other credentials' }).getByRole('button', { name: new RegExp(`RM-${i}`) }).first().click();
        const d = dlg(page, /^Edit /);
        await d.waitFor();
        await btn(d, 'Remove this record').click();
        const q = dlg(page, /^Remove .*\?$/);
        await q.waitFor();
        await page.waitForTimeout(300);
        const chips = (await q.getByRole('group', { name: 'Reason' }).getByRole('button').allInnerTexts()).map((x) => flat(x));
        const off = await q.getByRole('button', { name: 'Remove', exact: true }).isDisabled();
        await chip(q, 'Reason', new RegExp(`${pickName}$`)).click();
        let offOther = true;
        if (typed) {
          offOther = await q.getByRole('button', { name: 'Remove', exact: true }).isDisabled();
          await q.getByLabel('Other reason').fill(typed);
        }
        if (i === 0 || typed) { await sh(page, `${W}-H22-${i}`); await ax(page, W, `Remove, ${pickName}`); }
        await q.getByRole('button', { name: 'Remove', exact: true }).click();
        await page.getByText('Removed. It stays in the audit history.').first().waitFor({ timeout: 15_000 });
        await page.waitForTimeout(800);
        const h = await cred(`credential/${id}/history`);
        const v0 = (h?.results ?? []).filter((x: any) => x.action === 'void');
        out.push({ pickName, chips, off, offOther, stored: JSON.stringify(v0).includes(want), v0: JSON.stringify(v0).slice(0, 250), left: (await cred(`provider/${E.provider}`)).credentials.some((c: any) => c.uuid === id) });
      }
      return { ok: out.every((x) => x.off && x.offOther && x.stored && !x.left && x.chips.join('|').replace(/✓ ?/g, '') === 'Added by mistake|Wrong person|Duplicate|Other'), detail: out };
    });
    await s.ctx.close();
  });

  // ------------------------------------------------------------------------------------------------ T order templates
  test('T order templates (super_admin)', async ({ browser }) => {
    test.skip(!on('T'));
    const W = 'V47-T';
    const s = await ctxFor(browser, 'login-super_admin');
    const page = s.page;
    const tw: Array<{ m: string; status: number; uuid?: string }> = [];
    page.on('response', async (r) => {
      if (!/ordertemplates\/orderTemplate/.test(r.url()) || r.request().method() === 'GET') return;
      const u = (await r.json().catch(() => null))?.uuid;
      if (r.status() < 300) reg('ordertemplate', u);
      tw.push({ m: r.request().method(), status: r.status(), uuid: u });
    });
    const NAME = `ZZ V47B Amox ${TAG} ${SFX} (synthetic)`;
    const openNew = async () => {
      await templates(page);
      await btn(page, /^(New template|Add the first template)$/).click();
      const d = dlg(page, 'New template');
      await d.waitFor();
      await page.waitForTimeout(900);
      return d;
    };
    const askQ = () => dlg(page, 'Discard what you entered?');
    await step(page, W, 'H9 nothing entered, a kind chip only, or a search only: every way out closes without a question', async () => {
      const out: any = {};
      for (const [name, close] of CLOSERS) {
        const d = await openNew();
        if (name !== 'X') await chip(d, /What is it for/, /Medicine$/).click();
        if (name === 'swipe down') await d.getByLabel('Search medicines').fill('Amox');
        await page.waitForTimeout(500);
        await close(page, d);
        await page.waitForTimeout(600);
        out[name] = { asked: await vis(askQ()), closed: !(await vis(d)), url: page.url().split('/spa')[1] };
      }
      return { ok: Object.values(out).every((x: any) => !x.asked && x.closed && /order-templates$/.test(x.url)), detail: out };
    });
    await step(page, W, 'H9 with an entry: every way out and Cancel ask; Keep editing keeps the entry; Discard closes, nothing sent', async () => {
      const d = await openNew();
      await chip(d, /What is it for/, /Other$/).click();
      await d.getByLabel('Order words').fill('Physio review (synthetic)');
      const out: any = {};
      for (const [name, close] of [...CLOSERS, ['Cancel', async (_p: Page, x: Locator) => { await btn(x, 'Cancel').click(); }] as (typeof CLOSERS)[number]]) {
        await close(page, d);
        const q = askQ();
        const asked = await q.waitFor({ timeout: 4000 }).then(() => true).catch(() => false);
        if (name === 'X') {
          await page.waitForTimeout(1500);
          const bb = await btn(q, 'Keep editing').boundingBox();
          rec(W, 'the question sheet is fully on screen once it has settled', !!bb && bb.y + bb.height <= VP[1], bb);
          await sh(page, `${W}-H9-question`); await ax(page, W, 'H9 question'); }
        await btn(q, 'Keep editing').click({ timeout: 3000 }).catch(() => undefined);
        await page.waitForTimeout(500);
        out[name] = { asked, kept: await d.getByLabel('Order words').inputValue({ timeout: 2000 }).catch(() => '(closed)') };
      }
      await btn(d, 'Cancel').click();
      await btn(askQ(), 'Discard').click();
      await page.waitForTimeout(500);
      return { ok: Object.values(out).every((x: any) => x.asked && x.kept === 'Physio review (synthetic)') && !(await vis(d)) && tw.length === 0, detail: out };
    });
    await step(page, W, 'nearby: another kind chip tapped after entries: are they dropped without a question?', async () => {
      const d = await openNew();
      await chip(d, /What is it for/, /Other$/).click();
      await d.getByLabel('Order words').fill('Physio review (synthetic)');
      await chip(d, /What is it for/, /Test$/).click();
      await page.waitForTimeout(500);
      const asked = await vis(askQ());
      if (!asked) await chip(d, /What is it for/, /Other$/).click();
      await page.waitForTimeout(300);
      const left = await d.getByLabel('Order words').inputValue({ timeout: 2000 }).catch(() => '?');
      await d.getByRole('button', { name: 'Close', exact: true }).first().click();
      await page.waitForTimeout(300);
      if (await vis(askQ())) await btn(askQ(), 'Discard').click();
      return { ok: asked || left === 'Physio review (synthetic)', detail: { asked, left } };
    });
    await step(page, W, 'taps: new medicine template from Settings = 9 or fewer (review: 9); stored on the server', async () => {
      await go(page, '/settings', /Order templates/);
      await zero(page);
      await btn(page, /^Order templates/).click();
      await btn(page, /^(New template|Add the first template)$/).click();
      const d = dlg(page, 'New template');
      await d.waitFor();
      await chip(d, /What is it for/, /Medicine$/).click();
      const sb = d.getByLabel('Search medicines');
      await sb.waitFor();
      await page.waitForTimeout(600);
      const auto = await sb.evaluate((e) => e === document.activeElement);
      if (!auto) await sb.click();
      await sb.pressSequentially('Amoxicillin 500', { delay: 20 });
      await d.getByRole('radio', { name: /^Amoxicillin 500mg/ }).first().click();
      await d.getByLabel('Dose', { exact: true }).click();
      await page.keyboard.type('500');
      await page.waitForTimeout(400);
      const unit = await text(d.getByRole('group', { name: 'Unit' }).first().getByRole('button', { pressed: true }).first());
      const route = await text(d.getByRole('group', { name: 'Route' }).getByRole('button', { pressed: true }).first());
      await chip(d, 'How often', /(Thrice daily|Three times|TID|Twice)/i).click();
      await chip(d, 'For how long', /5 days$/).click();
      await d.getByLabel('Template name').fill(NAME);
      await sh(page, `${W}-form`);
      await ax(page, W, 'medicine template form');
      await btn(d, 'Save template').click();
      await page.getByText(/^Template saved\./).first().waitFor({ timeout: 20_000 });
      const n = await taps(page);
      append47('taps.jsonl', { cfg: CFG, login: 'login-super_admin', journey: 'New medicine template', taps: n, review: 9 });
      const srv = await rest('GET', 'ordertemplates/orderTemplate?v=default&limit=100', 'super_admin');
      const mine = (srv.body?.results ?? []).filter((x: any) => x.name === NAME);
      return { ok: n <= 9 && tw.filter((x) => x.m === 'POST' && x.status === 201).length === 1 && mine.length === 1, detail: { n, auto, unit, route, tw, mine, st: srv.status } };
    });
    await step(page, W, 'H9 edit a stored template: closing unchanged does not ask; changed, it asks', async () => {
      await templates(page);
      const openEdit = async () => {
        await page.getByRole('button', { name: new RegExp(NAME.replace(/[()]/g, '\\$&')) }).first().click();
        await page.waitForTimeout(700);
        const e = page.getByRole('button', { name: /^Edit/ }).last();
        if (!(await vis(dlg(page, 'Edit template')))) await e.click();
        const d = dlg(page, 'Edit template');
        await d.waitFor({ timeout: 10_000 });
        await page.waitForTimeout(900);
        return d;
      };
      let d = await openEdit();
      await sh(page, `${W}-edit`);
      await d.getByRole('button', { name: 'Close', exact: true }).first().click();
      await page.waitForTimeout(600);
      const a1 = await vis(askQ());
      if (a1) await btn(askQ(), 'Discard').click();
      const closed = !(await vis(d));
      await templates(page);
      d = await openEdit();
      const dose = d.getByLabel('Dose', { exact: true });
      await dose.fill('250');
      await d.getByRole('button', { name: 'Close', exact: true }).first().click();
      await page.waitForTimeout(500);
      const a2 = await vis(askQ());
      if (a2) await btn(askQ(), 'Keep editing').click();
      await page.waitForTimeout(300);
      await dose.fill('500');
      await d.getByRole('button', { name: 'Close', exact: true }).first().click();
      await page.waitForTimeout(500);
      const a3 = await vis(askQ()); // changed back: nothing to lose
      return { ok: !a1 && closed && a2 && !a3, detail: { unchangedAsked: a1, closed, changedAsked: a2, changedBackAsked: a3 } };
    });
    await s.ctx.close();
  });

  // ------------------------------------------------------------------------------------------------ L long sheets
  test('X long sheets: a finger cannot push the title and Save away', async ({ browser }) => {
    test.skip(!on('X'));
    const s = await ctxFor(browser, 'login-credentialer');
    const page = s.page;
    const cdp = await s.ctx.newCDPSession(page);
    const drag = async (x: number, y0: number, y1: number) => {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: y0 }] });
      for (let i = 1; i <= 12; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y0 + ((y1 - y0) * i) / 12 }] }); await page.waitForTimeout(16); }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await page.waitForTimeout(700);
    };
    for (const [sec, title, field] of [['Applications', 'Add application', 'Notes'], ['Licences', 'Add licence', 'Notes'], ['References', 'Add reference', 'Notes']] as const) {
      for (const kb of [0, 300]) {
        await step(page, 'V47-X', `${title}, viewport ${kb} px lower: a finger drag on the body, then on the footer, leaves the title and Save on screen`, async () => {
          await page.setViewportSize({ width: VP[0], height: VP[1] });
          await personPage(page, F.E.name);
          await page.locator('section, div').filter({ has: page.getByRole('heading', { name: new RegExp(`^${sec}`) }) }).last().getByRole('button', { name: /^Add/ }).first().click();
          const d = dlg(page, title);
          await d.waitFor();
          await page.waitForTimeout(900);
          if (kb) { await d.getByLabel(field, { exact: true }).focus(); await page.setViewportSize({ width: VP[0], height: VP[1] - kb }); await page.waitForTimeout(600); }
          const look = () => d.evaluate((el) => {
            const h = el.querySelector('h2')!.getBoundingClientRect(); const b = [...el.querySelectorAll('button')].find((x) => /^Save$/.test((x as HTMLElement).innerText.trim()))!.getBoundingClientRect(); const r = el.getBoundingClientRect();
            return { sheetTop: Math.round(r.top), titleY: Math.round(h.top), saveB: Math.round(b.bottom), scrollTop: Math.round(el.scrollTop), room: el.scrollHeight - el.clientHeight };
          });
          const a = await look();
          await drag(VP[0] / 2, a.saveB - 120, a.saveB - 300);
          await drag(VP[0] / 2, a.saveB - 120, a.saveB - 300);
          const body = await look();
          await drag(VP[0] / 4, a.saveB - 24, a.saveB - 260);
          const foot = await look();
          await sh(page, `V47-X-${title.replace(/ /g, '-')}-${kb}`);
          const same = (x: typeof a) => x.titleY === a.titleY && x.saveB === a.saveB;
          return { ok: same(body) && same(foot), detail: { a, body, foot } };
        });
      }
    }
    await s.ctx.close();
  });

  test('L long sheets: title and Save stay', async ({ browser }) => {
    test.skip(!on('L'));
    const s = await ctxFor(browser, 'login-super_admin');
    const page = s.page;
    const E = F.E;
    const person = () => personPage(page, E.name);
    const sheets: Array<[string, () => Promise<Locator>, (d: Locator) => Locator, RegExp]> = [
      ['add-staff', async () => { await home(page); await btn(page, 'Add staff member').click(); const d = dlg(page, 'Add staff member'); await d.getByRole('group', { name: 'Role' }).waitFor(); return d; }, (d) => d.getByLabel('Phone', { exact: true }), /^Add staff member$/],
      ['licence', async () => { await person(); await btn(page, 'Add to Licences').click(); const d = dlg(page, 'Add licence'); await d.waitFor(); return d; }, (d) => d.getByLabel('Notes', { exact: true }), /^Save$/],
      ['application', async () => { await person(); await btn(page, 'Add application').click(); const d = dlg(page, 'Add application'); await d.waitFor(); return d; }, (d) => d.getByLabel('Notes', { exact: true }), /^Save$/],
      ['reference', async () => { await person(); await btn(page, 'Add reference').click(); const d = dlg(page, 'Add reference'); await d.waitFor(); return d; }, (d) => d.getByLabel('Notes', { exact: true }), /^Save$/],
      ['template', async () => { await templates(page); await page.waitForTimeout(2500); await btn(page, /^(New template|Add the first template)$/).click(); const d = dlg(page, 'New template'); await d.waitFor(); await chip(d, /What is it for/, /Medicine$/).click(); await page.waitForTimeout(700); return d; }, (d) => d.getByLabel('Template name'), /^Save template$/],
    ];
    for (const [name, open, field, save] of sheets) {
      await step(page, 'V47-L', `${name}: opens and is measured`, async () => {
        const d = await open();
        await page.waitForTimeout(500);
        await sh(page, `V47-L-${name}`);
        const isLong = await d.evaluate((e) => Boolean(e.querySelector('[data-scroll-body]')));
        const look = await longSheet(page, d, save, name, isLong);
        await ax(page, 'V47-L', `${name} (long sheet)`);
        await keyboardAnd200(page, d, field(d), save, name, look);
        return { ok: true, detail: { isLong } };
      });
      for (const [cn, close] of CLOSERS) {
        await step(page, 'V47-L', `${name}: ${cn} closes the untouched sheet`, async () => {
          const d = await open();
          await page.waitForTimeout(400);
          if (cn === 'swipe down') await d.evaluate((el) => { const b = (el.querySelector('[data-scroll-body]') ?? el) as HTMLElement; b.scrollTop = 200; });
          await close(page, d);
          await page.waitForTimeout(700);
          return { ok: !(await vis(d)) && !(await vis(dlg(page, 'Discard what you entered?'))), detail: page.url().split('/spa')[1] };
        });
      }
    }
    // short sheets: no scroller, footer straight under the content
    await step(page, 'V47-L', 'short sheets unchanged: discard question and "Did they decline / Mark not credentialed" have no scroller, no line above the buttons', async () => {
      const m = (d: Locator) => d.evaluate((el) => { const f = el.querySelector('[data-sheet-foot]') as HTMLElement; const c = getComputedStyle(f); const b = f.previousElementSibling as HTMLElement; return { scroll: Boolean(el.querySelector('[data-scroll-body]')), region: Boolean(el.querySelector('[role="region"]')), line: c.borderTopWidth, gap: Math.round(f.getBoundingClientRect().top - b.getBoundingClientRect().bottom), over: el.scrollHeight - el.clientHeight, bottom: Math.round(innerHeight - el.getBoundingClientRect().bottom) }; });
      await person();
      await btn(page, 'Add reference').click();
      const d = dlg(page, 'Add reference');
      await d.getByLabel('Referee name', { exact: true }).fill('x');
      await d.getByRole('button', { name: 'Close', exact: true }).first().click();
      const q = dlg(page, 'Discard what you entered?');
      await q.waitFor();
      await page.waitForTimeout(500);
      const a = await m(q);
      await sh(page, 'V47-L-short');
      await btn(q, 'Discard').click();
      await page.waitForTimeout(400);
      await btn(page.getByTestId('ordering-card'), /^Mark /).click();
      const o = page.getByRole('dialog').last();
      await page.waitForTimeout(500);
      const b = await m(o);
      await btn(o, 'Cancel').click();
      return { ok: [a, b].every((x) => !x.scroll && !x.region && x.line === '0px' && x.gap === 16 && x.over <= 1 && x.bottom === 6), detail: { a, b } };
    });
    await s.ctx.close();
    // ---- Give dose
    const n = await ctxFor(browser, 'login-nurse');
    const np = n.page;
    const saves: string[] = [];
    np.on('request', (r) => { if (r.method() === 'POST' && /\/ws\/rest\/v1\/encounter/.test(r.url())) saves.push(r.url()); });
    const openDose = async () => {
      await go(np, `/patient/${F.P.uuid}/medicines?view=due`, /PRN|Later today|Amoxicillin/);
      await np.getByRole('button', { name: /^Give: / }).first().click();
      const d = np.getByRole('dialog').filter({ has: np.getByTestId('dose-sheet') }).last();
      await d.waitFor({ timeout: 15_000 });
      await np.waitForTimeout(900);
      return d;
    };
    await step(np, 'V47-L', 'give dose: title with the patient\'s name and ID, and Save, stay on screen at the top and at the end', async () => {
      const d = await openDose();
      await sh(np, 'V47-L-give-dose');
      const isLong = await d.evaluate((e) => Boolean(e.querySelector('[data-scroll-body]')));
      const look = await longSheet(np, d, /^Save/, 'give-dose', isLong);
      const head = await d.evaluate((e) => { const h = e.querySelector('[class*="sheetHead"]') as HTMLElement; return { t: h.innerText.replace(/\s+/g, ' '), y: h.getBoundingClientRect().top }; });
      await ax(np, 'V47-L', 'give dose');
      const f = d.locator('input:not([type="radio"]):not([type="file"]):not([type="hidden"]), textarea').last();
      if (await f.count()) await keyboardAnd200(np, d, f, /^Save/, 'give-dose', look);
      return { ok: head.t.includes(F.P.name.split(' ')[1]) && head.t.includes(F.P.identifier) && head.y >= 0, detail: { head, isLong } };
    });
    for (const [cn, close] of CLOSERS) {
      await step(np, 'V47-L', `give dose: ${cn} closes the untouched sheet, nothing sent`, async () => {
        const d = await openDose();
        await close(np, d);
        await np.waitForTimeout(700);
        const q = await vis(dlg(np, /Discard/));
        return { ok: !(await vis(d)) && saves.length === 0, detail: { q, saves } };
      });
    }
    await n.ctx.close();
  });

  // ------------------------------------------------------------------------------------------------ D dictation
  test('D dictation (H13), fake microphone', async ({ playwright }) => {
    test.skip(!on('D'));
    const W = 'V47-D';
    const browser = await playwright.chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
    const s = await ctxFor(browser, 'login-doctor');
    const page = s.page;
    const sent: Array<{ sha: string; n: number }> = [];
    const chart: string[] = [];
    page.on('request', (r) => { if (r.method() !== 'GET' && /\/ws\/(rest|fhir2)/.test(r.url()) && !/\/session|appointments\/search/.test(r.url())) chart.push(`${r.method()} ${r.url().split('/ws/')[1]}`); });
    await page.addInitScript(() => { const o = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices); (window as any).__mic = 0; navigator.mediaDevices.getUserMedia = async (c) => { (window as any).__mic++; const st = await o(c); (window as any).__tracks = st.getTracks(); return st; }; });
    let reply: any = null;
    await page.route('**/agenticmrs-ai/v1/transcribe', async (r) => {
      const b = r.request().postDataBuffer() ?? Buffer.alloc(0);
      const i = b.indexOf('RIFF'); // the multipart boundary changes; the audio must not
      const j = b.lastIndexOf('\r\n--');
      const wav = i >= 0 ? b.subarray(i, j > i ? j : undefined) : b;
      sent.push({ sha: crypto.createHash('sha256').update(wav).digest('hex').slice(0, 16), n: wav.length });
      if (reply === 'abort') return r.abort('failed');
      if (typeof reply === 'number') return r.fulfill({ status: reply, json: { error: 'x' } });
      return r.fulfill({ status: 200, json: { engine: 'asr', local: true, check: false, checkReasons: [], refused: false, reason: null, ...reply } });
    });
    const box = page.getByLabel('Assessment', { exact: true });
    const dict = () => page.getByRole('button', { name: 'Dictate into Assessment', exact: true });
    const stopB = () => page.getByRole('button', { name: /^Stop dictation/ });
    const retryB = () => page.getByRole('button', { name: 'Try again: send the recording for Assessment again' });
    const discB = () => page.getByRole('button', { name: 'Discard the recording for Assessment' });
    const mic = () => page.evaluate(() => (window as any).__mic as number);
    const live = () => page.evaluate(() => ((window as any).__tracks ?? []).some((t: MediaStreamTrack) => t.readyState === 'live'));
    const hint = () => dict().or(stopB()).first().locator('xpath=..').locator('[role="status"]').evaluate((e) => [...e.childNodes].filter((n) => (n as HTMLElement).getAttribute?.('aria-hidden') === 'true' || n.nodeType === 3).map((n) => n.textContent).join(' ').trim() || (e as HTMLElement).innerText);
    const openN = () => go(page, `/patient/${F.P.uuid}/notes/new`);
    const record = async (ms: number) => { await dict().click(); await stopB().waitFor({ timeout: 10_000 }); await page.waitForTimeout(ms); await stopB().click(); };
    await step(page, W, 'recording line: "Recording 0:05 of 1:50. Speak, then tap Stop."; words go in the box; nothing saved', async () => {
      await openN();
      reply = { text: 'stable today' };
      await dict().click();
      await stopB().waitFor();
      await page.waitForTimeout(5300);
      const t = await hint();
      const full = await text(dict().or(stopB()).first().locator('xpath=..'));
      await sh(page, `${W}-recording`);
      await ax(page, W, 'recording');
      await stopB().click();
      await page.waitForFunction(() => /stable today/.test((document.querySelector('main') as any)?.innerHTML ?? '') || [...document.querySelectorAll('textarea')].some((x) => /stable today/.test(x.value)), undefined, { timeout: 15_000 });
      return { ok: /^Recording 0:0[56] of 1:50\. Speak, then tap Stop\.$/.test(t) && (await box.inputValue()) === 'stable today' && chart.length === 0 && !(await live()), detail: { t, full, sent, chart } };
    });
    await step(page, W, 'failure (no connection, then 503): recording kept, Try again re-sends the same audio without the microphone, then the words land once', async () => {
      await openN();
      sent.length = 0;
      reply = 'abort';
      await record(2500);
      await retryB().waitFor({ timeout: 15_000 });
      const m0 = await mic();
      const t = await hint();
      await page.waitForTimeout(300);
      await sh(page, `${W}-failed`);
      await ax(page, W, 'dictation failed, recording kept');
      reply = 503;
      await retryB().click();
      await page.waitForTimeout(1500);
      const again = await vis(retryB());
      reply = { text: 'second try words' };
      await retryB().dblclick().catch(() => undefined);
      await page.waitForTimeout(2000);
      const v = await box.inputValue();
      return { ok: /Dictation didn't work this time\. Your recording is kept while this screen is open\. Try again, or type\./.test(t) && again && sent.length === 3 && new Set(sent.map((x) => x.sha)).size === 1 && sent[0].n > 20_000 && (await mic()) === m0 && v === 'second try words' && !(await vis(retryB())) && !(await live()) && chart.length === 0, detail: { t, again, sent, mic: [m0, await mic()], v, chart } };
    });
    await step(page, W, 'Discard drops the recording: buttons gone, nothing sent, Dictate records anew', async () => {
      await openN();
      reply = 'abort';
      await record(1500);
      await discB().waitFor({ timeout: 15_000 });
      const n = sent.length;
      await discB().click();
      await page.waitForTimeout(600);
      const gone = !(await vis(retryB())) && !(await vis(discB()));
      const t = await hint();
      reply = { text: 'new words' };
      await record(1500);
      await page.waitForTimeout(1800);
      return { ok: gone && t === '' && sent.length === n + 1 && (await mic()) === 2 && (await box.inputValue()) === 'new words', detail: { gone, t, sent: sent.slice(-2) } };
    });
    await step(page, W, 'leaving the screen drops it: after a failure, and while recording (microphone off, nothing sent)', async () => {
      await openN();
      reply = 'abort';
      await record(1500);
      await retryB().waitFor({ timeout: 15_000 });
      const n = sent.length;
      const leave = async () => {
        await page.getByRole('navigation', { name: 'Patient navigation' }).getByRole('button', { name: /Summary/ }).or(page.getByRole('navigation', { name: 'Patient navigation' }).getByRole('link', { name: /Summary/ })).first().click({ timeout: 4000 }).catch(() => page.goBack());
        await page.waitForTimeout(1500);
        for (const b of ['Discard', 'Leave', 'Discard note']) if (await vis(page.getByRole('dialog').getByRole('button', { name: b, exact: true }))) await btn(page.getByRole('dialog').last(), b).click();
        await page.waitForTimeout(800);
      };
      await leave();
      const away = page.url().split('/spa')[1];
      await page.goBack();
      await page.waitForTimeout(2500);
      const back1 = { at: page.url().split('/spa')[1], retry: await vis(retryB()) };
      await openN();
      reply = { text: 'must not appear' };
      await dict().click();
      await stopB().waitFor();
      await page.waitForTimeout(1500);
      const l0 = await live();
      await leave();
      const away2 = page.url().split('/spa')[1];
      const l1 = await live();
      return { ok: !back1.retry && l0 && !l1 && sent.length === n && !/notes\/new/.test(away) && !/notes\/new/.test(away2), detail: { away, back1, away2, mic: [l0, l1], sentAfter: sent.length - n } };
    });
    await step(page, W, 'refused and "no words" wording as before; no Try again of the old recording', async () => {
      const out: any = {};
      for (const [k, r] of [['refused', { refused: true, reason: 'too_many_words', text: 'zzbad' }], ['empty', { text: '' }]] as const) {
        await openN();
        reply = r;
        await record(1300);
        await page.waitForTimeout(1800);
        out[k] = { t: await hint(), v: await box.inputValue(), retry: await vis(retryB()) };
        await sh(page, `${W}-${k}`);
      }
      return { ok: out.refused.t === "The words weren't clear enough to use. Nothing was added. Try again, or type." && out.refused.v === '' && !out.refused.retry && /^Didn't catch any words\. Try again closer to the phone\.$/.test(out.empty.t) && !out.empty.retry, detail: out };
    });
    await step(page, W, 'auto-stop at 1:50 (real time): "Stopped at 1:50. Tap Dictate to go on.", words in the box, a second dictation adds to them', async () => {
      await openN();
      reply = { text: 'long words' };
      sent.length = 0;
      await dict().click();
      await stopB().waitFor();
      await page.waitForTimeout(104_000);
      const near = await hint();
      await dict().waitFor({ timeout: 20_000 });
      await page.waitForTimeout(3500);
      const t = await hint();
      await sh(page, `${W}-limit`);
      await ax(page, W, 'stopped at the limit');
      const v1 = await box.inputValue();
      reply = { text: 'and more' };
      await record(1500);
      await page.waitForTimeout(1800);
      const v2 = await box.inputValue();
      return { ok: /of 1:50/.test(near) && t === 'Stopped at 1:50. Tap Dictate to go on.' && v1 === 'long words' && v2 === 'long words and more' && !(await live()) && chart.length === 0, detail: { near, t, v1, v2, bytes: sent.map((x) => x.n), chart } };
    });
    await s.ctx.close();
    await browser.close();
  });

  // ------------------------------------------------------------------------------------------------ M menu, messages, supervised
  test('M account menu, Messages, supervised words, H24', async ({ browser }) => {
    test.skip(!on('M'));
    const W = 'V47-M';
    for (const login of ['login-doctor', 'login-clerk', 'login-credentialer', 'login-super_admin']) {
      const s = await ctxFor(browser, login);
      const page = s.page;
      await step(page, W, `BUG-0405 ${login}: axe clean, roles, Dark mode state, whole menu by keyboard`, async () => {
        await go(page, '/today', /./);
        const trig = page.getByRole('button', { name: /^Account menu/ });
        await trig.focus();
        await page.keyboard.press('Enter');
        const menu = page.getByRole('menu', { name: 'Account menu' });
        await menu.waitFor({ timeout: 8000 });
        await page.waitForTimeout(500);
        await sh(page, `${W}-menu-${login}`);
        await ax(page, W, `${login} account menu`);
        const roles = await menu.evaluate((m) => [...m.children].map((c) => `${c.getAttribute('role')}:${(c as HTMLElement).innerText.replace(/\s+/g, ' ')}`));
        const active = () => page.evaluate(() => ((document.activeElement as HTMLElement)?.innerText ?? '').replace(/\s+/g, ' ').trim());
        const seen = [await active()];
        const items = roles.filter((r) => !r.startsWith('separator')).length;
        for (let i = 0; i < items; i++) { await page.keyboard.press('ArrowDown'); seen.push(await active()); }
        const dm = page.getByRole('menuitemcheckbox', { name: 'Dark mode' });
        const st0 = await dm.getAttribute('aria-checked');
        await dm.focus();
        await page.keyboard.press('Space');
        await page.waitForTimeout(500);
        const st1 = await dm.getAttribute('aria-checked').catch(() => null);
        const stillOpen = await vis(menu);
        await sh(page, `${W}-menu-${login}-toggled`);
        await ax(page, W, `${login} account menu after Dark mode`);
        await page.keyboard.press('Enter');
        await page.waitForTimeout(400);
        const st2 = await dm.getAttribute('aria-checked').catch(() => null);
        await page.keyboard.press('Escape');
        await page.waitForTimeout(300);
        const closed = !(await vis(menu));
        const focusBack = await trig.evaluate((e) => e === document.activeElement);
        await page.keyboard.press('Enter');
        await menu.waitFor();
        await page.waitForTimeout(200);
        await page.keyboard.press('ArrowDown');
        await page.keyboard.press('Enter');
        await page.waitForTimeout(1200);
        const at = page.url().split('/spa')[1];
        const dark = VP[0] === 360;
        return { ok: st0 === String(dark) && st1 === String(!dark) && st2 === String(dark) && stillOpen && closed && focusBack && seen[0] === 'Dark mode' && seen[items] === 'Dark mode' && new Set(seen).size === items && roles.every((r) => /^(menuitem|menuitemcheckbox|separator):/.test(r)) && /\/more$/.test(at), detail: { roles, seen, st: [st0, st1, st2], stillOpen, closed, focusBack, at } };
      });
      await s.ctx.close();
    }
    // two generated users write to each other
    const mk = async (k: string) => {
      const add = await rest('POST', 'agenticmrs/credentialing/provider', 'persona-credentialer', { uuid: crypto.randomUUID(), givenName: 'Zzstaff', familyName: `Fortysevenbmsg${k}${LET}`, identifier: `ZZV47B-${TAG}-M${k}-${SFX}`, persona: 'nurse' });
      reg('provider', add.body?.provider?.uuid); reg('user', add.body?.account?.uuid); reg('person', add.body?.person?.uuid);
      const user = add.body.account.username;
      const temp = secret(add.body.account.temporaryPassword);
      const pass = strong();
      const r = await fetch(`${REST}/password`, { method: 'POST', headers: { Authorization: basic(user, temp), 'Content-Type': 'application/json' }, body: JSON.stringify({ oldPassword: temp, newPassword: pass }) });
      if (!r.ok) throw new Error(`password ${r.status}`);
      return { user, pass, name: add.body.provider.display as string, provider: add.body.provider.uuid as string };
    };
    // the secret key stays in this process: only the public key leaves it
    const npubOf = async (pg: Page) => {
      const nsec = secret(((await pg.evaluate(async (u) => (await fetch(u, { credentials: 'include' })).json(), `${REST}/agenticmrs/me/messaging-key`)) as any).nsec);
      return npubFromNsec(nsec);
    };
    const A = await mk('a');
    const B = await mk('b');
    const a = await ctxFor(browser, A);
    const b = await ctxFor(browser, B);
    await step(b.page, W, 'inbox line when colleagues can’t find you: "ask your clinic admin to turn on messages for you", no "messaging key"', async () => {
      await b.page.route(/\/agenticmrs\/me\/npub/, (r) => r.fulfill({ status: 500, json: {} }));
      await go(b.page, '/messages', /Conversations|Colleagues/);
      await b.page.waitForTimeout(5000);
      const t = await text(b.page.locator('main'));
      await sh(b.page, `${W}-inbox-not-listed`);
      await ax(b.page, W, 'inbox, not listed');
      await b.page.unroute(/\/agenticmrs\/me\/npub/);
      return { ok: /Colleagues can’t find you yet\./.test(t) && /ask your clinic admin to turn on messages for you\./.test(t) && !/messaging key|staff record/i.test(t), detail: t.slice(0, 400) };
    });
    await step(a.page, W, 'chat without an email: no "No email on file" line; the message shows; next day the inbox and the chat say "Yesterday"', async () => {
      await go(a.page, '/messages', /Conversations/);
      await a.page.waitForTimeout(6000);
      await go(b.page, '/messages', /Conversations/);
      await b.page.waitForTimeout(2000);
      await btn(b.page, /^(New message|Message a colleague)$/).click();
      const d = b.page.getByRole('dialog').last();
      await d.getByRole('searchbox').or(d.getByRole('textbox')).first().fill('Fortysevenbmsga').catch(() => undefined);
      await b.page.waitForTimeout(1500);
      let row = await text(d.getByRole('listitem').filter({ hasText: A.name }).first());
      const firstRow = row;
      await sh(b.page, `${W}-picker`);
      // tapping such a row must do something (no key, no email)
      const opens = b.page.getByRole('dialog').last().getByRole('button', { name: new RegExp(A.name) }).first();
      if (await vis(opens)) await opens.click(); // BUG-0432: not a button when there is nothing to open
      await b.page.waitForTimeout(2500);
      rec(W, 'picker: a colleague with neither messages nor an email is not offered as "Email only", or the tap says why nothing opens',
        !/Email only/.test(firstRow) || (await b.page.getByRole('dialog').count()) > 0 || /\/messages\/npub/.test(b.page.url()) || (await b.page.getByRole('status').filter({ hasText: /email|message/i }).count()) > 1, { firstRow, url: b.page.url().split('/spa')[1] });
      await sh(b.page, `${W}-picker-after-tap`);
      // the clinic admin's step, on the two generated users only: their public key on the staff record
      for (const [pg, u] of [[a.page, A], [b.page, B]] as const) {
        const npub = await npubOf(pg);
        const one = await rest('POST', `provider/${u.provider}/attribute`, 'super_admin', { attributeType: 'a9e1c021-0000-4000-8000-000000000001', value: npub });
        rec(W, 'a clinic admin can put the public key on a staff member added on the phone', one.status === 201, { status: one.status, why: JSON.stringify(one.body?.error?.fieldErrors ?? one.body?.error?.message ?? '').slice(0, 300) });
        if (one.status !== 201) { // refused while the licence fields are empty: synthetic ones, on the generated person only
          const A5 = 'a9e1c005-0000-4000-8000-00000000000';
          const all = await rest('POST', `provider/${u.provider}`, 'super_admin', { attributes: [['1', 'Nurse'], ['4', 'TEST-47'], ['5', 'Test Council'], ['6', '2027-12-31'], ['8', 'pending'], ['a', 'not_credentialed']].map(([k, value]) => ({ attributeType: A5 + k, value })).concat([{ attributeType: 'a9e1c021-0000-4000-8000-000000000001', value: npub }]) });
          rec(W, 'the same with synthetic licence fields (test setup)', all.status === 200, { status: all.status, why: JSON.stringify(all.body?.error?.fieldErrors ?? '').slice(0, 300) });
        }
      }
      await go(a.page, '/messages', /Conversations/);
      await a.page.waitForTimeout(5000);
      await go(b.page, '/messages', /Conversations/);
      await b.page.waitForTimeout(3000);
      await btn(b.page, /^(New message|Message a colleague)$/).click();
      await b.page.getByRole('dialog').last().getByRole('textbox').first().fill('Fortysevenbmsga');
      await b.page.waitForTimeout(1500);
      row = await text(b.page.getByRole('dialog').last().getByRole('button', { name: new RegExp(A.name) }).first());
      rec(W, 'picker row for A (first read, last read)', !/Email only/.test(row), { firstRow, row });
      await b.page.getByRole('dialog').last().getByRole('button', { name: new RegExp(A.name) }).first().click();
      await b.page.waitForTimeout(1500);
      const t0 = await text(b.page.locator('main'));
      await b.page.getByLabel(new RegExp(`^Message to`)).fill('Synthetic hello from VERIFY47-B');
      await btn(b.page, 'Send').click();
      await b.page.waitForTimeout(3000);
      await sh(b.page, `${W}-chat`);
      await ax(b.page, W, 'chat');
      const t1 = await text(b.page.locator('main'));
      await a.page.clock.setFixedTime(new Date(Date.now() + 86_400_000));
      await go(a.page, '/messages', /Conversations/);
      await a.page.waitForTimeout(6000);
      const inbox = await text(a.page.locator('main'));
      await sh(a.page, `${W}-inbox-yesterday`);
      await ax(a.page, W, 'inbox');
      return { ok: !/email/i.test(t0) && !/No email on file/.test(t1) && /Synthetic hello/.test(t1) && /Yesterday/.test(inbox), detail: { t0: t0.slice(0, 250), t1: t1.slice(0, 250), inbox: inbox.slice(0, 400) } };
    });
    await a.ctx.close();
    await b.ctx.close();
    const s = await ctxFor(browser, 'login-doctor');
    await step(s.page, W, 'supervised list: "mid-level providers", never "mid-levels" (More row and the list)', async () => {
      await go(s.page, '/more', /Signed under/);
      const more = await text(s.page.locator('main'));
      await go(s.page, '/supervised', /Signed under/);
      const t = await text(s.page.locator('main'));
      await sh(s.page, `${W}-supervised`);
      await ax(s.page, W, 'supervised list');
      return { ok: /mid-level providers signed with you as supervisor/.test(more) && /mid-level providers signed with you as their supervising doctor/.test(t) && !/mid-levels/i.test(more + t), detail: { more: more.slice(0, 300), t: t.slice(0, 250) } };
    });
    await s.ctx.close();
    // H24: every settings / account text met on the way
    for (const [login, routes] of [['login-doctor', ['/more', '/settings', '/settings/credentialing', '/settings/order-templates', '/today', '/tasks', '/queue', '/cosign']], ['login-clerk', ['/more', '/settings', '/today', '/queue', '/supervised']], ['login-super_admin', ['/more', '/settings', '/settings/credentialing', '/settings/order-templates', '/queue/manage']], ['login-credentialer', ['/today', '/more', '/settings', '/settings/order-templates']]] as const) {
      const c = await ctxFor(browser, login);
      await step(c.page, W, `H24 ${login}: no "system admin", "medical staff office" or "an administrator" on ${routes.length} screens`, async () => {
        const hits: string[] = [];
        for (const r of routes) {
          await go(c.page, r);
          const t = await text(c.page.locator('body'));
          for (const m of t.match(/.{0,60}(system admin(?!istrator)|medical staff office|an administrator).{0,40}/gi) ?? []) hits.push(`${r}: ${m}`);
        }
        return { ok: hits.length === 0, detail: hits };
      });
      await c.ctx.close();
    }
  });
});
