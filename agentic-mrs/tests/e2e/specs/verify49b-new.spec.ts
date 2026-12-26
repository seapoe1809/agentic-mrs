/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * ui-tester VERIFY49-B (episodes 1.9.8, roles v13, bundle 372a598e4ff7). SYNTHETIC only; fixtures tools/verify47b_data.py setup <tag> <run>
 * and tools/verify47a_data.py setup u390|u360 <run>. env: V47_TAG, V47_ONLY.
 *  O  deactivate / reactivate, ordering before and after, later visits (0460, 0435)   R  returned request sent again (0419)
 *  Y  second tap at 0 to 400 ms (0461)   N  normal quick work is not hindered   V  credentialing saves, reads held / slow / failing (0462)
 *  M  New message with more than 100 staff (0463)   L  the user leaves during a save (0450) and taps again after a lost reply (0447)
 *  T  landscape and 200% text on the changed screens
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { REST, RUN_OUT, SPA, BASE, personaPassword, test, type Locator, type Page } from '../fixtures';
import { CFG, VP, ax, ctxFor, rec, secret, sh } from './verify47b-lib';
import { DIALOG, PREFIX, FLOWS, adminApi, openEntries, putInQueue, queuesHere, restPatient, sweep, tapNamed, voidPatient, type Ctx, type Pt } from './writes-lib';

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
const licenceRest = async (d: Locator) => { await d.getByLabel('State or country', { exact: true }).fill('Testland'); await d.getByLabel('Issued by', { exact: true }).fill('Test Medical Board'); await d.getByLabel('Issued on', { exact: true }).fill('2025-01-01'); await d.getByLabel('Expires on', { exact: true }).fill('2028-01-01'); };

const text200 = (page: Page) => page.evaluate(() => {
  const els = [...document.querySelectorAll<HTMLElement>('body *')];
  const f = els.map((e) => parseFloat(getComputedStyle(e).fontSize));
  els.forEach((e, k) => e.style.setProperty('font-size', `${f[k] * 2}px`, 'important'));
});


const UF = JSON.parse(fs.readFileSync(path.join(RUN_OUT, `v47a-${process.env.V47_UTAG || `u${VP[0]}`}.json`), 'utf8'));
const DOC = UF.D.login as string, NUR = UF.N.login as string;
const tapAt = async (page: Page, b: Locator) => { const r = (await b.boundingBox())!; const x = r.x + r.width / 2, y = r.y + r.height / 2; await page.touchscreen.tap(x, y); return { x, y }; };
const keepPt = (p: Pt) => { fs.appendFileSync(path.join(RUN_OUT, 'results', 'v48-patients.jsonl'), JSON.stringify({ uuid: p.uuid, name: p.name }) + '\n'); return p; };
const addRest = async (persona: string, k: string, given = 'Zzstaff') => {
  const r = await rest('POST', 'agenticmrs/credentialing/provider', 'persona-credentialer', { uuid: crypto.randomUUID(), givenName: given, familyName: `Fortysevenb${k}${LET}`, identifier: `ZZV47B-${TAG}-${k.toUpperCase()}-${SFX}`, persona });
  reg('provider', r.body?.provider?.uuid); reg('person', r.body?.person?.uuid); reg('user', r.body?.account?.uuid);
  if (r.body?.account?.temporaryPassword) secret(r.body.account.temporaryPassword);
  if (r.status >= 300) throw new Error(`add ${persona} ${r.status} ${JSON.stringify(r.body?.error ?? '').slice(0, 200)}`);
  return r.body;
};
async function firstPassword(b: any) {
  const user = b.account.username as string, temp = b.account.temporaryPassword as string, pass = strong();
  const r = await fetch(`${REST}/password`, { method: 'POST', headers: { Authorization: basic(user, temp), 'Content-Type': 'application/json' }, body: JSON.stringify({ oldPassword: temp, newPassword: pass }) });
  if (!r.ok) throw new Error(`password ${r.status}`);
  return { user, pass };
}

test.describe('verify49b', () => {
  test('O reactivate, ordering before and after, later visits', async ({ browser }) => {
    test.skip(!on('O')); test.setTimeout(1_500_000);
    const W = 'V49-O';
    const s = await ctxFor(browser, process.env.V47_LOGIN || 'login-credentialer');
    const page = s.page; watchAdd(page);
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
      await page.waitForTimeout(900);
      const g = d.getByRole('group').first();
      if (await vis(g)) await g.getByRole('button').first().click();
      const words = await text(d);
      await d.locator('[data-sheet-foot] button').last().click();
      await d.waitFor({ state: 'detached', timeout: 15_000 });
      const toast = await text(page.locator('body'));
      await page.waitForTimeout(1500);
      return { words, card: await text(card), toast: /([^.]{0,80}(active again|can order again|deactivated)[^.]{0,40}\.)/i.exec(toast)?.[0] ?? '' };
    };
    const later = async (u: string) => { await go(page, `/settings/credentialing/${u}`, /Licences/); await card.waitFor({ timeout: 20_000 }); return text(card); };
    const NO = /Not in this role/;
    for (const [role, k, orders] of [[/(Clerk|Registration)/, 'clk', false], [/Doctor$/, 'doc', true], [/^(?!.*(Assistant|Practitioner)).*Nurse$/, 'nur', false]] as const) {
      await step(page, W, `${k}: later visit, deactivate, reactivate; ordering the same before and after; no "can order" for a role that places no orders`, async () => {
        const u = await addOnPhone(role, k);
        const srv = async () => (await cred(`provider/${u}`));
        const fresh = await text(card);
        const visit2 = await later(u);
        await sh(page, `${W}-${k}-later`);
        const s0 = await srv();
        const off = await act(/^Deactivate/);
        const s1 = await srv();
        const offLater = await later(u);
        await sh(page, `${W}-${k}-off-later`);
        const back = await act(/^Reactivate/);
        const s2 = await srv();
        const backLater = await later(u);
        await sh(page, `${W}-${k}-back-later`);
        await ax(page, W, `${k} reactivated`);
        const noOrd = NO.test(visit2);
        const claims = [back.words, back.toast, back.card].filter((x) => /can order again/i.test(x));
        const ok = s1.ordering.state === 'deactivated' && s2.ordering.state === s0.ordering.state && !s2.provider?.retired && /Deactivated/.test(offLater) && !NO.test(offLater)
          && noOrd === (k === 'clk' ? true : noOrd) && (noOrd ? !claims.length && !/Not credentialed/.test(visit2 + backLater) : true) && (orders ? /Not credentialed/.test(visit2) && /Not credentialed/.test(backLater) && !noOrd : true);
        return { ok, detail: { persona: s0.persona, states: [s0, s1, s2].map((x) => x.ordering), fresh, visit2, offWords: off.words, offLater, backWords: back.words, backToast: back.toast, backLater } };
      });
    }
    await step(page, W, 'doctor credentialed, deactivated and reactivated can order again; marked not credentialed first: still not credentialed after it', async () => {
      const b = await addRest('doctor', 'ord'); const u = b.provider.uuid;
      await personPage(page, b.provider.display.split(' ').pop());
      await act(/^Mark credentialed/); const a0 = (await cred(`provider/${u}`)).ordering.state;
      await act(/^Deactivate/); const r1 = await act(/^Reactivate/); const a1 = (await cred(`provider/${u}`)).ordering.state;
      await act(/^Mark not credentialed/); const a2 = (await cred(`provider/${u}`)).ordering.state;
      await act(/^Deactivate/); const r3 = await act(/^Reactivate/); const a3 = (await cred(`provider/${u}`)).ordering.state;
      const red = await later(u); await sh(page, `${W}-doctor-notcred-back`);
      return { ok: a0 === a1 && a2 === a3 && a0 !== a2 && /Not credentialed/.test(red), detail: { a0, a1, a2, a3, r1: r1.words, r3: r3.toast, red } };
    });
    await step(page, W, 'every add-staff role on a later visit: persona from the server, the card agrees; null persona = red as before', async () => {
      const out: any[] = [];
      for (const p of ['doctor', 'nurse', 'midlevel', 'pharmacist', 'lab_tech', 'clerk', 'credentialer']) {
        const b = await addRest(p, `r${p.replace(/[^a-z]/g, '').slice(0, 4)}`).catch((e) => ({ error: String(e).slice(0, 160) }) as any);
        if (b.error) { out.push([p, b.error]); continue; }
        const t = await later(b.provider.uuid);
        await sh(page, `${W}-role-${p}`);
        let nul = '';
        if (p === 'clerk') {
          await page.route(new RegExp(`credentialing/provider/${b.provider.uuid}(\\?|$)`), async (r) => { const q = await r.fetch(); const j = await q.json(); j.persona = null; await r.fulfill({ response: q, json: j }); });
          nul = await later(b.provider.uuid); await page.unroute(new RegExp(`credentialing/provider/${b.provider.uuid}(\\?|$)`));
        }
        out.push([p, (await cred(`provider/${b.provider.uuid}`)).persona, NO.test(t) ? 'no orders' : /Not credentialed/.test(t) ? 'red' : t.slice(0, 80), nul && (/Not credentialed/.test(nul) ? 'null: red' : nul.slice(0, 60))]);
      }
      const m = Object.fromEntries(out.map((x) => [x[0], x]));
      return { ok: out.every((x) => x[0] === x[1]) && m.clerk[2] === 'no orders' && m.clerk[3] === 'null: red' && m.credentialer[2] === 'no orders' && m.doctor[2] === 'red', detail: out };
    });
    await step(page, W, 'a refusal says what is missing (pharmacist without Staff Category)', async () => {
      const b = await addRest('pharmacist', 'phm'); const u = b.provider.uuid;
      await personPage(page, b.provider.display.split(' ').pop());
      await act(/^Deactivate/);
// Staff Category cannot be removed over REST (400), so the server's refusal is given here in the shape it had on 1.9.7
      const del = 'refusal given by the test';
      await page.route(new RegExp(`credentialing/provider/${u}/reactivate`), (r) => r.fulfill({ status: 400, json: { error: { code: 'webservices.rest.error.invalid.submission', message: 'Invalid Submission', globalErrors: [], fieldErrors: { activeAttributes: [{ code: 'error.required', message: 'Staff Category is required' }] } } } }));
      await page.waitForTimeout(500);
      await card.getByRole('button', { name: /^Reactivate/ }).click();
      const d = page.getByRole('dialog').last();
      await page.waitForTimeout(900);
      await d.getByRole('group').first().getByRole('button').first().click();
      await d.locator('[data-sheet-foot] button').last().click();
      await page.waitForTimeout(2500);
      const said = await text(page.getByRole('dialog').last());
      await sh(page, `${W}-refused`); await ax(page, W, 'reactivate refused');
      return { ok: /Staff Category/i.test(said) && !/Reload/i.test(said), detail: { del, said, state: (await cred(`provider/${u}`)).ordering.state } };
    });
    await s.ctx.close();
  });

  test('R returned request sent again', async ({ browser }) => {
    test.skip(!on('R')); test.setTimeout(900_000);
    const W = 'V49-R';
    const api = await adminApi();
    const p = keepPt(await restPatient(api, { visit: true }));
    const freq = (await (await api.get(`${REST}/orderfrequency?v=custom:(uuid,display)`)).json()).results.find((f: any) => f.display === 'Once daily').uuid;
    const C = (n: number) => String(n) + 'A'.repeat(36 - String(n).length);
    const regA = (u: string) => { const f = path.join(RUN_OUT, `created-43-v47a-${process.env.V47_UTAG || `u${VP[0]}`}.json`); const d = JSON.parse(fs.readFileSync(f, 'utf8')); (d.pendingby ??= []).push([NUR, u]); fs.writeFileSync(f, JSON.stringify(d, null, 1)); };
    const send = async (prev?: string) => {
      const u = crypto.randomUUID();
      const r = await rest('POST', 'agenticmrs/pendingorder', NUR, { uuid: u, cosigner: UF.D.provider, note: 'VERIFY49B (synthetic)', ...(prev ? { previousPendingOrder: prev } : {}), basket: { patient: p.uuid, encounterType: UF.cfg.etOrder, visit: p.visit, location: '44c3efb0-2583-4c80-a79e-1f756a03c0a1', encounterProviders: [{ provider: UF.N.provider, encounterRole: UF.cfg.clin }], obs: [], orders: [{ type: 'drugorder', patient: p.uuid, careSetting: '6f0c9a92-6f24-11e3-af88-005056821db0', orderer: UF.N.provider, drug: '14af1c0c-decd-41c0-ba07-95059f167ed2', concept: '8f446491-b746-43ae-bb22-1511aa0c5e29', dosingType: 'org.openmrs.SimpleDosingInstructions', dose: 1, doseUnits: C(161553), route: C(160240), frequency: freq, duration: 3, durationUnits: C(1072), quantity: 3, quantityUnits: C(1513), numRefills: 0, asNeeded: false, instructions: 'Synthetic VERIFY49 order' }] } });
      if (r.status >= 300) throw new Error(`send ${r.status} ${JSON.stringify(r.body?.error ?? r.body).slice(0, 250)}`);
      regA(u); return u;
    };
    const mine = async () => { const b = (await rest('GET', 'agenticmrs/pendingorder?submitter=me&status=PENDING,RETURNED&limit=50', NUR)).body; return { total: b?.totalCount ?? b?.total, ids: (b?.results ?? []).map((x: any) => x.uuid as string), keys: Object.keys(b ?? {}) }; };
    const s = await ctxFor(browser, null);
    await s.ctx.request.get(`${REST}/session`, { headers: { Authorization: basic(NUR, personaPassword()) } });
    await s.ctx.request.post(`${REST}/session`, { data: { sessionLocation: '44c3efb0-2583-4c80-a79e-1f756a03c0a1' } });
    for (const end of ['cosign', 'withdraw', 'return'] as const) {
      await step(s.page, W, `sent again, then the newer one ${end}ed: the old one is gone from list, total and Tasks`, async () => {
        const a = await send();
        const r1 = await rest('POST', `agenticmrs/pendingorder/${a}/return`, DOC, { reason: 'Zzwa synthetic reason' });
        const l1 = await mine();
        const b = await send(a);
        const l2 = await mine();
        const r2 = end === 'cosign' ? await rest('POST', `agenticmrs/pendingorder/${b}/cosign`, DOC, {}) : end === 'withdraw' ? await rest('POST', `agenticmrs/pendingorder/${b}/withdraw`, NUR, { reason: 'Zzwa synthetic' }) : await rest('POST', `agenticmrs/pendingorder/${b}/return`, DOC, { reason: 'Zzwa synthetic reason two' });
        const l3 = await mine();
        await go(s.page, '/tasks'); await s.page.waitForTimeout(2000);
        const t = await text(s.page.locator('main'));
        const rows = (t.match(new RegExp(`${p.name} was returned|${p.name}`, 'g')) ?? []).length;
        await sh(s.page, `${W}-tasks-${end}`);
        const one = await rest('GET', `agenticmrs/pendingorder/${a}`, NUR);
        const pat = (await rest('GET', `agenticmrs/pendingorder?patient=${p.uuid}`, NUR)).body?.results?.map((x: any) => x.uuid) ?? [];
        return { ok: r1.status < 300 && r2.status < 300 && l1.ids.includes(a) && !l2.ids.includes(a) && l2.ids.includes(b) && !l3.ids.includes(a) && (end === 'return' ? l3.ids.includes(b) : true) && one.status === 200 && pat.includes(a), detail: { st: [r1.status, r2.status, one.status], why: JSON.stringify(r2.body?.error?.message ?? '').slice(0, 160), totals: [l1.total, l2.total, l3.total], n: [l1.ids.length, l2.ids.length, l3.ids.length], bLeft: l3.ids.includes(b), inPatientList: pat.includes(a), rows, tasks: t.slice(0, 300) } };
      });
    }
    await s.ctx.close(); await api.dispose();
  });

  test('Y second tap at 0 to 400 ms', async ({ browser }) => {
    test.skip(!on('Y')); test.setTimeout(2_400_000);
    const W = 'V49-Y';
    const s = await ctxFor(browser, 'login-credentialer');
    const page = s.page;
    const GAPS = [0, 80, 150, 250, 350, 400];
    const spot = async (page: Page, d: Locator, how: string) => {
      if (how === 'outside') return { x: Math.round(VP[0] / 2), y: 20 };
      const r = (await btn(d, how).boundingBox())!; return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    };
    // a sheet of the credentialing page: the first tap closes it, the second lands `gap` ms later on the same place
    for (const how of ['Save', 'Cancel', 'Close', 'outside', 'swipe', 'Escape', 'Back']) for (const gap of GAPS) {
      await step(page, W, `reference: ${how}, second tap after ${gap} ms: still on the person's page, no other sheet, one record or none`, async () => {
        await personPage(page, F.O.name);
        const at = page.url();
        const before = JSON.stringify((await cred(`provider/${F.O.provider}`)).references).length;
        await btn(page, 'Add reference').click();
        const d = dlg(page, 'Add reference'); await d.waitFor(); await page.waitForTimeout(900);
        const mark = `Zztwo ${how} ${gap} ${SFX}`;
        if (how === 'Save') await d.getByLabel('Referee name', { exact: true }).fill(mark);
        await page.waitForTimeout(300);
        const footer = await spot(page, d, 'Save');
        if (how === 'swipe') await swipeDown(page, d); // its own wait is 700 ms; the gap below is counted from there
        else if (how === 'Escape') await page.keyboard.press('Escape');
        else if (how === 'Back') void page.goBack({ timeout: 5000 }).catch(() => undefined);
        else { const q = await spot(page, d, how); await page.touchscreen.tap(q.x, q.y); }
        const q2 = ['swipe', 'Escape', 'Back'].includes(how) ? footer : await Promise.resolve(how === 'outside' ? { x: VP[0] / 2, y: 20 } : footer && (how === 'Save' ? footer : null)) ?? footer;
        if (gap) await page.waitForTimeout(gap);
        if (how !== 'swipe') await page.touchscreen.tap(q2!.x, q2!.y);
        await page.waitForTimeout(1800);
        const url = page.url(); const n = await page.getByRole('dialog').count();
        if (url !== at || n) await sh(page, `${W}-ref-${how}-${gap}`);
        const refs = JSON.stringify((await cred(`provider/${F.O.provider}`)).references);
        const recs = refs.split(mark).length - 1;
        return { ok: url === at && !n && (how === 'Save' ? recs === 1 : refs.length === before), detail: { url: url.split('/spa')[1], dialogs: n, recs } };
      });
    }
    await s.ctx.close();
  });

  test('Z second tap on sheets of the ward, queue, results, chart and templates', async ({ browser }) => {
    test.skip(!on('Z')); test.setTimeout(2_400_000);
    const W = 'V49-Y';
    // nothing is saved: only opened and closed
    const others: Array<[string, string, (p: Page) => Promise<void>, () => string]> = [];
    const api = await adminApi();
    const p = keepPt(await restPatient(api, { visit: true, orders: true }));
    await putInQueue(api, p);
    const adm = keepPt(await restPatient(api, { visit: true }));
    const wards = ((await (await api.get(`${REST}/admissionLocation?v=custom:(ward:(uuid,display))`)).json()).results ?? []).map((w: any) => w.ward);
    const ward1 = wards.find((w: any) => w.display === 'Ward 1').uuid;
    const D = await ctxFor(browser, null);
    await D.ctx.request.get(`${REST}/session`, { headers: { Authorization: basic(DOC, personaPassword()) } });
    await D.ctx.request.post(`${REST}/session`, { data: { sessionLocation: '44c3efb0-2583-4c80-a79e-1f756a03c0a1' } });
    const c = { page: D.page, api, P: adm, Q: adm, login: DOC, state: {} } as Ctx;
    await step(D.page, W, 'fixture: patient admitted to Ward 1 on the phone', async () => { await FLOWS.find((f) => f.id === 'ward.admit')!.run(c); await D.page.waitForTimeout(3000); return { ok: true }; });
    others.push(['ward patient sheet', `/ward/${ward1}`, async (q) => { if (!(await tapNamed(q, new RegExp(`^Open ${adm.name}(\\.|$)`)))) throw new Error('ward row'); }, () => '']);
    others.push(['queue Send to', `/patient/${p.uuid}/summary`, async (q) => { await q.getByTestId('chart-send-to').click(); }, () => '']);
    others.push(['results add', `/patient/${UF.SU.uuid}/results`, async (q) => { if (!(await tapNamed(q, /^Add (a )?result$/))) throw new Error('Add result'); }, () => '']);
    others.push(['admit to ward (chart)', `/patient/${p.uuid}/summary`, async (q) => { await q.getByTestId('menu-button').click(); await q.waitForTimeout(900); if (!(await tapNamed(q, /^Admit to ward…/))) throw new Error('menu entry'); }, () => '']);
    const NP = await ctxFor(browser, null); await NP.ctx.request.get(`${REST}/session`, { headers: { Authorization: basic(NUR, personaPassword()) } }); await NP.ctx.request.post(`${REST}/session`, { data: { sessionLocation: '44c3efb0-2583-4c80-a79e-1f756a03c0a1' } });
    const DP = D.page;
    for (const [name, url, open] of others) for (const how of ['Close', 'outside', 'Escape', 'Back']) for (const gap of [0, 80, 150, 250, 350, 400]) {
      const pg = name.startsWith('queue') ? NP.page : DP;
      await step(pg, W, `${name}: ${how}, second tap after ${gap} ms: same screen, no other sheet, nothing written`, async () => {
        const w: string[] = []; const h = (r: any) => { if (r.method() !== 'GET' && !/session|search|safety|flags|cdss|conceptref|log/.test(r.url())) w.push(`${r.method()} ${r.url().split('/ws/')[1]}`); };
        await go(pg, '/home'); await pg.evaluate((u) => { window.history.pushState({}, '', u); window.dispatchEvent(new PopStateEvent('popstate', { state: {} })); }, `${new URL(SPA, BASE).pathname}${url}`);
        await pg.waitForTimeout(3000);
        const at = pg.url(); await open(pg);
        const d = pg.getByRole('dialog').last(); await d.waitFor({ timeout: 10_000 }); await pg.waitForTimeout(900);
        const x = (await btn(d, 'Close').boundingBox())!; const foot = await d.getByRole('button').last().boundingBox();
        pg.on('request', h);
        let q = { x: x.x + x.width / 2, y: x.y + x.height / 2 };
        if (how === 'outside') q = { x: VP[0] / 2, y: 20 };
        if (how === 'Escape' || how === 'Back') { q = foot ? { x: 30, y: Math.min(foot.y + foot.height / 2, VP[1] - 20) } : q; if (how === 'Escape') await pg.keyboard.press('Escape'); else void pg.goBack({ timeout: 5000 }).catch(() => undefined); } else await pg.touchscreen.tap(q.x, q.y);
        if (gap) await pg.waitForTimeout(gap);
        await pg.touchscreen.tap(q.x, q.y);
        await pg.waitForTimeout(1500);
        pg.off('request', h);
        const n = await pg.getByRole('dialog').count(); const now = pg.url();
        if (n || now !== at || w.length) await sh(pg, `${W}-${name.replace(/\W+/g, '-')}-${how}-${gap}`);
        return { ok: !n && now === at && !w.length, detail: { dialogs: n, url: now.split('/spa')[1].replace(/[0-9a-f-]{36}/g, ':id'), w } };
      });
    }
    await NP.ctx.close(); await D.ctx.close();
    const T = await ctxFor(browser, 'login-super_admin');
    for (const how of ['Cancel', 'Close', 'outside', 'Escape', 'Back']) for (const gap of [0, 80, 250, 400]) {
      await step(T.page, W, `order template: ${how}, second tap after ${gap} ms: still the list, no other sheet`, async () => {
        await templates(T.page); const at = T.page.url();
        await btn(T.page, /^(New template|Add the first template)$/).click();
        const d = T.page.getByRole('dialog').last(); await d.waitFor(); await T.page.waitForTimeout(900);
        const b = ['Cancel', 'Close'].includes(how) ? (await btn(d, how).boundingBox())! : null;
        const q = b ? { x: b.x + b.width / 2, y: b.y + b.height / 2 } : { x: VP[0] / 2, y: how === 'outside' ? 20 : VP[1] - 60 };
        if (how === 'Escape') await T.page.keyboard.press('Escape'); else if (how === 'Back') void T.page.goBack({ timeout: 5000 }).catch(() => undefined); else await T.page.touchscreen.tap(q.x, q.y);
        if (gap) await T.page.waitForTimeout(gap);
        await T.page.touchscreen.tap(q.x, q.y); await T.page.waitForTimeout(1500);
        const n = await T.page.getByRole('dialog').count();
        if (n || T.page.url() !== at) await sh(T.page, `${W}-template-${how}-${gap}`);
        return { ok: !n && T.page.url() === at, detail: { dialogs: n, url: T.page.url().split('/spa')[1] } };
      });
    }
    await T.ctx.close(); await sweep(api, 'V49 Y'); await api.dispose();
  });

  test('N normal quick work is not hindered', async ({ browser }) => {
    test.skip(!on('N')); test.setTimeout(900_000);
    const W = 'V49-N';
    const s = await ctxFor(browser, 'login-credentialer'); const page = s.page;
    for (const gap of [500, 550, 600, 700]) for (const how of ['Close', 'Escape', 'Back']) await step(page, W, `sheet closed by ${how}, a deliberate tap ${gap} ms later opens the next sheet`, async () => {
      await personPage(page, F.O.name); const o = btn(page, 'Add reference'); await o.scrollIntoViewIfNeeded(); await o.click();
      const d = dlg(page, 'Add reference'); await d.waitFor(); await page.waitForTimeout(900);
      const next = btn(page, 'Add reference'); const r = (await next.boundingBox())!;
      if (how === 'Close') await tapAt(page, btn(d, 'Close')); else if (how === 'Escape') await page.keyboard.press('Escape'); else await page.goBack({ timeout: 5000 }).catch(() => undefined);
      await page.waitForTimeout(gap); await page.touchscreen.tap(r.x + r.width / 2, r.y + r.height / 2);
      return { ok: await d.waitFor({ timeout: 1500 }).then(() => true, () => false) };
    });
    await step(page, W, 'typing at once after the sheet opens (keyboard focus, no wait) is kept in full', async () => {
      await personPage(page, F.O.name); await btn(page, 'Add reference').click(); const d = dlg(page, 'Add reference'); await d.waitFor();
      const f = d.getByLabel('Referee name', { exact: true }); await f.focus(); await page.keyboard.type('Zzquick typed at once'); return { ok: (await f.inputValue()) === 'Zzquick typed at once', detail: await f.inputValue() };
    });
    await step(page, W, 'nested question: changed sheet, X, "Keep it open" after 500 ms; then X, "Close" after 500 ms', async () => {
      const d = dlg(page, 'Add reference'); await page.waitForTimeout(600); await tapAt(page, btn(d, 'Close')); await page.waitForTimeout(500);
      const q = page.getByRole('dialog').last(); const names = await q.getByRole('button').allInnerTexts(); const keep = q.getByRole('button', { name: /Keep/ }).first(); await tapAt(page, keep); await page.waitForTimeout(700);
      const kept = await d.getByLabel('Referee name', { exact: true }).inputValue(); await tapAt(page, btn(d, 'Close')); await page.waitForTimeout(500);
      const q2 = page.getByRole('dialog').last(); await tapAt(page, q2.getByRole('button', { name: /^(Discard|Close|Close without saving|Discard changes)$/ }).last()); await page.waitForTimeout(900);
      return { ok: kept === 'Zzquick typed at once' && !(await page.getByRole('dialog').count()), detail: { names, kept } };
    });
    await step(page, W, 'touch scroll 500 ms after a sheet closes moves the page', async () => {
      await personPage(page, F.K.name); await btn(page, 'Add reference').click(); const d = dlg(page, 'Add reference'); await d.waitFor(); await page.waitForTimeout(900);
      const top = () => page.evaluate(() => Math.max(window.scrollY, ...Array.from(document.querySelectorAll('*')).filter((e) => e.scrollHeight > e.clientHeight + 50 && e.clientHeight > 300).map((e) => e.scrollTop)));
      await tapAt(page, btn(d, 'Close')); await page.waitForTimeout(500); const y0 = await top();
      const cdp = await page.context().newCDPSession(page); const up = y0 < 100;
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 200, y: up ? 600 : 250 }] });
      for (let i = 1; i <= 10; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 200, y: (up ? 600 : 250) + (up ? -30 : 30) * i }] }); await page.waitForTimeout(16); }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await page.waitForTimeout(500);
      const y1 = await top(); return { ok: Math.abs(y1 - y0) > 100, detail: { y0, y1 } };
    });
    await s.ctx.close();
    const api = await adminApi(); const p = keepPt(await restPatient(api, { visit: true })); await putInQueue(api, p);
    const N = await ctxFor(browser, null); await N.ctx.request.get(`${REST}/session`, { headers: { Authorization: basic(NUR, personaPassword()) } }); await N.ctx.request.post(`${REST}/session`, { data: { sessionLocation: '44c3efb0-2583-4c80-a79e-1f756a03c0a1' } });
    await step(N.page, W, 'Send to a queue: Undo in the toast, tapped 500 ms after it shows, takes it back', async () => {
      const q = N.page; await go(q, `/patient/${p.uuid}/summary`); await q.getByTestId('chart-send-to').click(); await q.waitForTimeout(1000);
      const b = q.getByRole('dialog', { name: 'Send to another queue' }).getByTestId('send-to-queue'); if (!/Outpatient/.test(await b.innerText())) throw new Error('queue'); await tapAt(q, b);
      const u = q.getByRole('button', { name: /^Undo/ }).first(); const has = await u.waitFor({ timeout: 8000 }).then(() => true, () => false); const mid = (await openEntries(api, p.uuid)).map((e: any) => e.queue.display);
      await sh(q, `${W}-undo`); if (has) { await q.waitForTimeout(500); await tapAt(q, u); await q.waitForTimeout(3500); }
      const end = (await openEntries(api, p.uuid)).map((e: any) => e.queue.display); return { ok: has && /Consultation/.test(mid.join()) && end.length === 1 && /Triage/.test(end.join()), detail: { has, mid, end } };
    });
    await N.ctx.close(); await sweep(api, 'V49 N'); await api.dispose();
  });

  test('V credentialing saves with reads held, failing, slow', async ({ browser }) => {
    test.skip(!on('V')); test.setTimeout(2_400_000);
    const W = 'V49-V'; const s = await ctxFor(browser, 'login-credentialer'); const page = s.page; watchAdd(page);
    const READ = /\/agenticmrs\/credentialing\//;
    const arm = async (mode: string) => {
      const held: Array<() => void> = []; let on1 = false; const posts: string[] = [];
      await page.route(READ, async (r) => {
        const m = r.request().method();
        if (m !== 'GET') { posts.push(`${m} ${r.request().url().split('/credentialing/')[1].replace(/[0-9a-f-]{36}/g, ':id')}`); const q = await r.fetch(); on1 = true; return r.fulfill({ response: q }).catch(() => undefined); }
        if (!on1) return r.continue();
        if (mode === 'failing') return r.fulfill({ status: 503, json: {} });
        if (mode === 'slow') { await new Promise((x) => setTimeout(x, 6000)); return r.continue().catch(() => undefined); }
        await new Promise<void>((x) => held.push(x)); return r.continue().catch(() => undefined);
      });
      return { posts, free: async () => { held.forEach((x) => x()); await page.unroute(READ); await page.waitForTimeout(mode === 'slow' ? 6500 : 3000); const again = page.locator('main').getByRole('button', { name: 'Try again' }).first(); if (await vis(again)) { await again.click(); await page.waitForTimeout(3000); } } };
    };
    const TELL = /Couldn't refresh|didn.t load|didn.t refresh|Updating|Refreshing|Loading|may be out of date|not up to date|Try again/i;
    const P = F.S.provider;
    const main = () => text(page.locator('main'));
    const saveTap = async (d: Locator) => { await page.waitForTimeout(900); await tapAt(page, btn(d, 'Save')); await page.waitForTimeout(1500); if (await vis(btn(d, 'Save anyway'))) { await btn(d, 'Save anyway').click(); await page.waitForTimeout(1500); } };
    for (const mode of ['held', 'failing', 'slow']) {
      for (const kind of ['reference', 'application', 'licence'] as const) for (const edit of [false, true]) {
        const mark = `Zzm${kind.slice(0, 3)}${mode}${edit ? 'E' : 'N'}${SFX}`;
        await step(page, W, `${edit ? 'edited' : 'new'} ${kind}, reads ${mode}: one write, listed at once or said to be loading, right after`, async () => {
          await personPage(page, F.S.name);
          const title = { reference: 'reference', application: 'application', licence: 'licence' }[kind];
          if (edit) await page.locator('main').getByRole('button', { name: new RegExp(`Zzm${kind.slice(0, 3)}${mode}N${SFX}`) }).first().click();
          else await btn(page, { reference: 'Add reference', application: 'Add application', licence: 'Add to Licences' }[kind]).click();
          let d = page.getByRole('dialog').last(); await d.waitFor(); await page.waitForTimeout(700);
          if (edit && !(await vis(btn(d, 'Save')))) { await d.getByRole('button', { name: /^Edit/ }).first().click(); await page.waitForTimeout(900); d = page.getByRole('dialog').last(); }
          if (kind === 'reference') await d.getByLabel('Referee name', { exact: true }).fill(mark);
          if (kind === 'application') { if (!edit) await d.getByLabel('For', { exact: true }).selectOption({ label: 'Payer enrolment' }); await d.getByLabel('Hospital or payer', { exact: true }).fill(mark); }
          if (kind === 'licence') { if (!edit) await d.getByLabel('Type', { exact: true }).selectOption({ index: 1 }).catch(() => undefined); await d.getByLabel('Number', { exact: true }).fill(mark); if (!edit) await licenceRest(d); }
          const a = await arm(mode); await saveTap(d);
          const closed = !(await vis(d)); const now = await main(); const said = /Saved\./.test(await text(page.locator('body')));
          await sh(page, `${W}-${kind}-${edit ? 'edit' : 'new'}-${mode}`); if (mode === 'held') await ax(page, W, `${title} ${edit ? 'edit' : 'new'} held`);
          await a.free(); const later = await main();
          const j = await cred(`provider/${P}`); const n = [...j.credentials, ...j.applications, ...j.references].filter((x: any) => JSON.stringify(x).includes(mark)).length;
          const old = edit && now.includes(mark.replace(/E(?=[A-Z0-9]{4}$)/, 'N'));
          return { ok: closed && n === 1 && a.posts.filter((x) => !/scan|document|check/.test(x)).length === 1 && (now.includes(mark) || TELL.test(now)) && !old && later.includes(mark), detail: { closed, said, n, posts: a.posts, listed: now.includes(mark), told: TELL.exec(now)?.[0], oldShown: old, later: later.includes(mark) } };
        });
      }
      await step(page, W, `Mark credentialed, reads ${mode}: the card says it at once; right after`, async () => {
        const b = await addRest('doctor', `v${mode}`); await personPage(page, b.provider.display.split(' ').pop()); const card = page.getByTestId('ordering-card');
        await card.getByRole('button', { name: /^Mark credentialed/ }).click(); const d = page.getByRole('dialog').last(); await page.waitForTimeout(900); const g = d.getByRole('group').first(); if (await vis(g)) await g.getByRole('button').first().click();
        const a = await arm(mode); await tapAt(page, d.locator('[data-sheet-foot] button').last()); await page.waitForTimeout(2500);
        const now = await text(card).catch(() => ''); const all = await main(); await sh(page, `${W}-mark-${mode}`); await a.free(); const later = await text(card);
        return { ok: a.posts.length === 1 && (/Can order/.test(now) || TELL.test(now + all)) && !/Not credentialed/.test(now) && /Can order/.test(later), detail: { posts: a.posts, now: now.slice(0, 200), later: later.slice(0, 120) } };
      });
      await step(page, W, `Add staff member, reads ${mode}: password sheet comes, one person, their page opens, then in the list`, async () => {
        await home(page); await btn(page, 'Add staff member').click(); const d = dlg(page, 'Add staff member'); await d.getByRole('group', { name: 'Role' }).waitFor({ timeout: 20_000 });
        const fam = `Fortysevenbz${mode}${LET}`; await fillStaff(d, { given: 'Zzstaff', family: fam, id: `ZZV47B-${TAG}-Z${mode}-${SFX}` }); await chip(d, 'Role', /(Clerk|Registration)/).click();
        const a = await arm(mode); await btn(d, 'Add staff member').click(); const l = loginSheet(page); await l.waitFor({ timeout: 30_000 }); secret((await l.locator('[data-private]').first().innerText()).trim());
        await btn(l, 'Done, open their page').click(); await page.waitForTimeout(2500); const pg = await main(); const skel = await page.locator('[data-testid^="skeleton"], main [aria-busy="true"]').count(); await sh(page, `${W}-staff-page-${mode}`);
        await page.goBack().catch(() => undefined); await page.waitForTimeout(2000); const box = page.getByRole('searchbox').first(); if (await vis(box)) { await box.fill(fam); await page.waitForTimeout(700); }
        const lst = await main(); await sh(page, `${W}-staff-list-${mode}`); await page.waitForTimeout(1500); await sh(page, `${W}-staff-list-${mode}-b`); await a.free();
        const n = ((await rest('GET', `provider?q=${fam}&v=custom:(uuid,display)`)).body?.results ?? []).length;
        return { ok: n === 1 && (pg.length > 20 || skel > 0) && (lst.includes(fam) || TELL.test(lst)), detail: { posts: a.posts, n, page: pg.slice(0, 200), listed: lst.includes(fam), told: TELL.exec(lst)?.[0] } };
      });
    }
    await s.ctx.close();
  });

  test('M New message with over 100 staff', async ({ browser }) => {
    test.skip(!on('M')); test.setTimeout(1_500_000);
    const W = 'V49-M';
    const count = async () => (await rest('GET', 'provider?limit=1&totalCount=true&v=custom:(uuid)')).body.totalCount as number;
    let i = 0; const start = await count();
    while ((await count()) < 112 && i < 70) { const k = `m${String.fromCharCode(97 + Math.floor(i / 26))}${String.fromCharCode(97 + (i % 26))}`; await addRest('clerk', k, 'Zzfill'); i++; }
    const A = await addRest('nurse', 'zylast', 'Zzquillon'), B = await addRest('nurse', 'zysend');
    const a = await ctxFor(browser, await firstPassword(A)), b = await ctxFor(browser, await firstPassword(B));
    await go(a.page, '/messages', /Conversations/); await a.page.waitForTimeout(6000);
    const page = b.page; await go(page, '/messages', /Conversations/); await page.waitForTimeout(4000);
    await btn(page, /^(New message|Message a colleague)$/).click(); const d = page.getByRole('dialog').last(); const f = d.getByRole('textbox').or(d.getByRole('searchbox')).first(); await page.waitForTimeout(1500);
    const note = () => text(d.getByTestId('colleague-note'));
    rec(W, 'the list says it is not complete before typing', /Only the first \d+ colleagues/.test(await note()), { start, now: await count(), note: await note() });
    await sh(page, `${W}-first-page`); await ax(page, W, 'picker, incomplete list');
    const fam = A.provider.display.split(' ').pop() as string; const id = `ZZV47B-${TAG}-ZYLAST-${SFX}`;
    for (const [k, q, found] of [['first name', 'Zzquillon', true], ['last name', fam, true], ['ID', id, true], ['part of the last name', fam.slice(0, 16), true], ['both names', `Zzquillon ${fam}`, true], ['lower case', fam.toLowerCase(), true], ['last then first', `${fam} Zzquillon`, true], ['a wrong name', 'Qqxxnobody', false]] as const) await step(page, W, `search by ${k}: ${found ? 'found' : 'says nobody matches'}`, async () => {
      await f.fill(''); await page.waitForTimeout(400); await f.fill(q); await page.waitForTimeout(2500); const t = await text(d); await sh(page, `${W}-search-${k.replace(/\W+/g, '-')}`);
      return { ok: found ? t.includes(A.provider.display) : /No colleague matches/.test(t) && !t.includes(A.provider.display), detail: { q: q.replace(SFX, '*'), note: await note(), t: t.slice(0, 220) } };
    });
    const SRCH = /\/provider\?.*q=/;
    await step(page, W, 'fast typing: at most a few requests, the answer is for the last text', async () => { let n = 0; const h = (r: any) => { if (SRCH.test(r.url())) n++; }; page.on('request', h); await f.fill(''); await f.pressSequentially(fam, { delay: 40 }); await page.waitForTimeout(2500); page.off('request', h); const t = await text(d); return { ok: n > 0 && n <= 4 && t.includes(A.provider.display), detail: { n, letters: fam.length } }; });
    await step(page, W, 'slow search says Searching, never "No colleague matches" meanwhile; an old answer is not shown for a new text', async () => {
      let k = 0; await page.route(SRCH, async (r) => { k++; await new Promise((x) => setTimeout(x, k === 1 ? 6000 : 3000)); await r.continue().catch(() => undefined); });
      await f.fill('Qqxx'); await page.waitForTimeout(700); await f.fill(fam); await page.waitForTimeout(1200); const mid = await text(d); await sh(page, `${W}-slow`); await page.waitForTimeout(7000); const end = await text(d); await page.unroute(SRCH);
      return { ok: /Searching|Loading/.test(mid) && !/No colleague matches/.test(mid) && end.includes(A.provider.display), detail: { mid: mid.slice(0, 200), end: end.slice(0, 160) } };
    });
    await step(page, W, 'failed search says so with Try again; Try again finds the person', async () => {
      await page.route(SRCH, (r) => r.abort()); await f.fill(''); await f.fill(fam); await page.waitForTimeout(2500); const bad = await text(d); await sh(page, `${W}-failed`); await ax(page, W, 'search failed'); await page.unroute(SRCH);
      await btn(d, /Try again/).click(); await page.waitForTimeout(2500); const good = await text(d); return { ok: /search didn.t work/.test(bad) && !/No colleague matches/.test(bad) && good.includes(A.provider.display), detail: { bad: bad.slice(0, 240) } };
    });
    await step(page, W, 'the message reaches the last-added person', async () => {
      const row = d.getByRole('button', { name: new RegExp(A.provider.display) }).first(); const can = await vis(row); if (!can) return { ok: false, detail: await text(d) };
      await row.click(); await page.waitForTimeout(1500); const words = `Synthetic hello VERIFY49-B ${SFX}`; await page.getByLabel(/^Message to/).fill(words); await btn(page, 'Send').click(); await page.waitForTimeout(3500); await sh(page, `${W}-chat`);
      const sent = (await text(page.locator('main'))).includes(words); await go(a.page, '/messages', /Conversations/); await a.page.waitForTimeout(6000); const inbox = await text(a.page.locator('main')); await sh(a.page, `${W}-inbox`);
      return { ok: sent && inbox.includes('Synthetic hello'), detail: { sent, inbox: inbox.slice(0, 300) } };
    });
    await a.ctx.close(); await b.ctx.close();
    const F2 = path.join(RUN_OUT, `created-43-v47b-${TAG}.json`); // the extra people go at once: the other tester works on this server
    let gone = 0; for (const u of JSON.parse(fs.readFileSync(F2, 'utf8')).provider ?? []) { const x = await rest('GET', `provider/${u}?v=custom:(display,retired)`); if (/Zzfill/.test(x.body?.display ?? '') && !x.body.retired) { const r = await rest('DELETE', `provider/${u}?reason=VERIFY49-B%20(synthetic)`); if (r.status < 300) gone++; } }
    rec(W, 'the extra staff are retired', gone >= i, { gone, i, now: await count() });
  });

  test('L leaving during a save, and a second tap after a lost reply', async ({ browser }) => {
    test.skip(!on('L')); test.setTimeout(5_400_000);
    const W = 'V49-L'; const api = await adminApi();
    const NO = /\/session|\/log|\/appointments\/search|\/safety|\/flags|cdss|conceptreferences/;
    const own: Array<[string, string, (c: Ctx) => Promise<unknown>, (c: Ctx) => Promise<unknown>, string?]> = [];
    const lib = (id: string) => async (c: Ctx) => { c.state.server = (await FLOWS.find((f) => f.id === id)!.run(c)).server; };
    const types = async (c: Ctx) => ((await (await api.get(`${REST}/encounter?patient=${c.P.uuid}&v=custom:(encounterType:(display))`)).json()).results ?? []).map((e: any) => e.encounterType.display).sort();
    const q = async (c: Ctx) => (await openEntries(api, c.P.uuid)).map((e: any) => `${e.queue.display}:${e.status.display}`);
    const st = (k: string) => async (c: Ctx) => { const o = await (await api.get(`${REST}/order/${c.P.orders[k]}?v=custom:(fulfillerStatus)`)).json(); const obs = ((await (await api.get(`${REST}/obs?patient=${c.P.uuid}&v=custom:(display,order:(uuid))&limit=50`)).json()).results ?? []).map((x: any) => x.display.slice(0, 40)); return { status: o.fulfillerStatus, obs }; };
    const appts = async (c: Ctx) => (((await (await api.post(`${REST}/appointments/search`, { data: { patientUuid: c.P.uuid, startDate: new Date(Date.now() - 86400_000).toISOString() } })).json().catch(() => [])) as any[]) ?? []).map((x) => x.status);
    const nurse = NUR, doc = DOC;
    own.push(['ward.admit', doc, lib('ward.admit'), types], ['ward.transfer', doc, async (c) => { await lib('ward.admit')(c); await c.page.waitForTimeout(3000); c.state.arm(); await lib('ward.transfer')(c); }, types, 'late'], ['ward.discharge', doc, async (c) => { await lib('ward.admit')(c); await c.page.waitForTimeout(3000); c.state.arm(); await lib('ward.discharge')(c); }, types, 'late'],
      ['queue.add', nurse, async (c) => { await c.page.goto(`${SPA}/patient/${c.P.uuid}/summary`); await c.page.waitForTimeout(4000); if (!(await tapNamed(c.page, /^Add to queue$/))) throw new Error('Add to queue'); await c.page.waitForTimeout(1500); const d = c.page.getByRole('dialog').last(); const t = d.getByRole('radio', { name: /^Outpatient Triage/ }); if (await t.count()) await t.first().click(); if (!(await tapNamed(c.page, /^Add to queue$/, DIALOG))) throw new Error('sheet button'); }, q],
      ['queue.callIn', nurse, lib('queue.callIn'), q], ['queue.done', nurse, async (c) => { const x = (await queuesHere(api))[0]; await api.post(`${REST}/visit-queue-entry`, { data: { visit: { uuid: c.P.visit }, queueEntry: { status: { uuid: x.allowedStatuses.find((z: any) => /^In Service/i.test(z.display)).uuid }, priority: { uuid: x.allowedPriorities[0].uuid }, queue: { uuid: x.uuid }, patient: { uuid: c.P.uuid }, startedAt: new Date(Date.now() - 60_000).toISOString() } } }); await lib('queue.done')(c); }, q],
      ['queue.sendTo', nurse, async (c) => { await putInQueue(api, c.P); await c.page.goto(`${SPA}/patient/${c.P.uuid}/summary`); await c.page.getByTestId('chart-send-to').click({ timeout: 25_000 }); const b = c.page.getByRole('dialog', { name: 'Send to another queue' }).getByTestId('send-to-queue'); if (!/Outpatient/.test(await b.innerText())) throw new Error('queue'); await c.page.waitForTimeout(600); await b.click(); }, q],
      ['lab.start', 'lab_tech', lib('lab.start'), st('wbc')], ['lab.enterResults', 'lab_tech', async (c) => { await c.page.goto(`${SPA}/lab`); await c.page.waitForTimeout(3000); if (!(await tapNamed(c.page, new RegExp(`^Open White blood cells for ${c.P.name}`)))) throw new Error('row'); await tapNamed(c.page, /^Enter results$/, DIALOG); const r = c.page.getByRole('dialog', { name: 'Results: White blood cells' }); await r.getByLabel('White blood cells', { exact: true }).fill('7.2'); await c.page.waitForTimeout(600); await r.getByRole('button', { name: 'Save results' }).click(); }, st('wbc')], ['lab.decline', 'lab_tech', lib('lab.decline'), st('hb')],
      ['lab.criticalStep', 'lab_tech', async (c) => { await c.page.goto(`${SPA}/lab`); await c.page.waitForTimeout(4000); if (!(await tapNamed(c.page, new RegExp(`^Open White blood cells for ${c.P.name}`)))) throw new Error('row'); await tapNamed(c.page, /^Enter results$/, DIALOG); const r = c.page.getByRole('dialog', { name: 'Results: White blood cells' }); await r.getByLabel('White blood cells', { exact: true }).fill('35'); await r.getByRole('button', { name: 'Save results' }).click(); const k = c.page.getByRole('dialog', { name: /Critical result/ }); await k.waitFor({ timeout: 20_000 }); await c.page.waitForTimeout(1500); c.state.arm(); await k.getByRole('button', { name: 'I told them', exact: true }).click(); await c.page.waitForTimeout(700); await k.getByRole('button', { name: 'Save without read-back', exact: true }).click(); }, st('wbc'), 'late'],
      ['appointment.book', doc, lib('appointment.book'), appts], ['appointment.checkIn', 'clerk', lib('appointment.checkIn'), appts], ['visit.start', nurse, lib('visit.start'), async (c) => ((await (await api.get(`${REST}/visit?patient=${c.Q.uuid}&includeInactive=false&v=custom:(uuid)`)).json()).results ?? []).length],
      ['patient.edit', 'clerk', async (c) => { await c.page.goto(`${SPA}/patient/${c.P.uuid}/summary`); await c.page.waitForTimeout(1500); await lib('patient.edit')(c); }, async (c) => (await (await api.get(`${REST}/person/${c.P.uuid}?v=custom:(display)`)).json()).display], ['patient.register', 'clerk', async (c) => { const fam = `${PREFIX}${Date.now().toString(36)}r8`; c.state.fam = fam; await c.page.goto(`${SPA}/register?name=${encodeURIComponent(`Ivo ${fam}`)}`); await c.page.getByLabel('Family name').waitFor({ timeout: 25_000 }); await c.page.getByRole('radio', { name: 'Male', exact: true }).click(); await c.page.getByRole('radio', { name: 'Estimated age' }).click(); await c.page.getByLabel('Years').fill('41'); await c.page.getByRole('button', { name: 'Register patient' }).click(); }, async (c) => { const r = ((await (await api.get(`${REST}/patient?q=${c.state.fam}&v=custom:(uuid,display)`)).json()).results ?? []); r.forEach((x: any) => keepPt({ uuid: x.uuid, name: x.display, family: '', orders: {} })); for (const x of r) c.state.made.push(x.uuid); return r.length; }]);
    const only = (process.env.V49_FLOWS ?? '').split(/[ ,]+/).filter(Boolean); const ways = (process.env.V49_WAYS || 'menu back tab patient refused lost again closeRefused').split(' ');
    for (const [name, login, run, server, late] of own) { if (only.length && !only.includes(name)) continue;
      for (const how of ways) {
        const p = keepPt(await restPatient(api, { visit: name !== 'patient.register', orders: /^lab/.test(name) })); const o = keepPt(await restPatient(api, {}));
        const s = await ctxFor(browser, null); await s.ctx.request.get(`${REST}/session`, { headers: { Authorization: basic(login, personaPassword()) } }); await s.ctx.request.post(`${REST}/session`, { data: { sessionLocation: '44c3efb0-2583-4c80-a79e-1f756a03c0a1' } });
        const page = s.page;
        await page.addInitScript(() => { const w = window as any; w.__say = []; const add = (n: Node | null) => { const t = ((n as HTMLElement | null)?.textContent ?? '').replace(/\s+/g, ' ').trim(); if (t && t.length < 500) w.__say.push({ at: Date.now(), t }); }; const go1 = () => new MutationObserver((ms) => ms.forEach((m) => (m.type === 'characterData' ? add(m.target) : m.addedNodes.forEach(add)))).observe(document.documentElement, { subtree: true, childList: true, characterData: true }); if (document.documentElement) go1(); else document.addEventListener('DOMContentLoaded', go1); });
        let answered = 0; let armed = !late, hit = 0; const writes: string[] = []; const made: string[] = [];
        const c = { page, api, P: p, Q: o, login, state: { arm: () => { armed = true; }, made } } as unknown as Ctx;
        await page.route(/\/ws\//, async (r) => { const m = r.request().method(), u = r.request().url(); if (m === 'GET' || NO.test(u) || !armed) return r.fallback(); const first = !hit; if (/refused/i.test(how) && first) { hit++; writes.push(`${m} refused here`); await new Promise((x) => setTimeout(x, 4000)); answered = Date.now(); return r.fulfill({ status: 400, json: { error: { message: 'Synthetic refusal', globalErrors: [], fieldErrors: {} } } }).catch(() => undefined); }
          const x = await r.fetch().catch(() => null); if (!x) return r.abort().catch(() => undefined); hit++; writes.push(`${m} ${x.status()} ${u.split('/ws/')[1].split('?')[0].replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ':id')}`);
          if (first) { if (how === 'lost' || how === 'again') { if (how === 'lost') await new Promise((z) => setTimeout(z, 4000)); answered = Date.now(); return r.abort().catch(() => undefined); } await new Promise((z) => setTimeout(z, 4000)); answered = Date.now(); }
          return r.fulfill({ response: x }).catch(() => undefined); });
        await step(page, W, `${name}, ${how}: ${how === 'again' ? 'reply lost, tapped again: no second record' : 'left during the save: the user stays where they went, the result names the patient'}`, async () => {
          await go(page, '/home'); /* from here on inside the app, as on a phone: a page load would lose the message (known) */ (page as any).goto = async (u: string) => { await page.evaluate((x) => { window.history.pushState({}, '', x); window.dispatchEvent(new PopStateEvent('popstate', { state: {} })); }, u.startsWith('http') ? new URL(u).pathname + new URL(u).search : u); await page.waitForTimeout(2500); return null; }; let loads = 0; page.on('domcontentloaded', () => { loads++; }); let runErr = ''; const r = run(c).catch((e) => { runErr = flat(String(e.message ?? e)).slice(0, 160); }); const t0 = Date.now(); while (!hit && !runErr && Date.now() - t0 < 90_000) await page.waitForTimeout(40); if (!hit) { await page.waitForTimeout(2000); }
          if (!hit) throw new Error(`no write: ${runErr} ${(await text(page.locator('main'))).slice(0, 160)}`);
          if (how === 'again') { await r; await page.waitForTimeout(3500); const said = (await text(page.locator('body'))).match(/(Not (saved|confirmed|sent|recorded)[^.]*\.[^.]*\.|not be confirmed[^.]*\.)/i)?.[0] ?? ''; await sh(page, `${W}-${name}-again-1`); const s1 = await server(c); const foot = page.getByRole('dialog').last().locator('[data-sheet-foot] button').last(); const label = (await vis(foot)) ? await text(foot) : ''; if (label && !/^(Close|Cancel)$/.test(label) && (await foot.isEnabled())) { await foot.click().catch(() => undefined); } else { const m = page.locator('main').getByRole('button', { name: /^(Register patient|Save|Save changes|Check in|Start visit|Call in|Done)/ }).last(); if (await vis(m)) await m.click({ timeout: 4000 }).catch(() => undefined); } await page.waitForTimeout(4500); const s2 = await server(c); await sh(page, `${W}-${name}-again-2`); const norm = (x: unknown) => JSON.stringify(x);
            return { ok: norm(s1) === norm(s2), detail: { said, label, s1, s2, writes, end: (await text(page.locator('body'))).slice(-260), runErr } }; }
          await page.waitForTimeout(300); const tab = page.locator('nav[data-variant] a'); let steps = '';
          if (how === 'patient') { await page.evaluate((u) => { window.history.pushState({}, '', u); window.dispatchEvent(new PopStateEvent('popstate', { state: {} })); }, `${new URL(SPA, BASE).pathname}/patient/${o.uuid}/vitals`); steps = 'other patient'; }
          else { const sheet = await page.getByRole('dialog').count(); if (sheet || how === 'back' || how === 'closeRefused') { await page.goBack({ timeout: 4000 }).catch(() => undefined); steps += 'back '; await page.waitForTimeout(1100); for (let k = 0; k < 2 && how !== 'back' && how !== 'closeRefused' && (await page.getByRole('dialog').count()); k++) { await btn(page.getByRole('dialog').last(), 'Close').click({ timeout: 3000 }).catch(() => undefined); steps += 'X '; await page.waitForTimeout(900); } }
            if (how === 'menu') { await tapAt(page, page.getByTestId('menu-button')).catch(() => { steps += '(no menu) '; }); await page.waitForTimeout(800); const l = page.getByRole('navigation', { name: 'Menu', exact: true }).locator('button, a').filter({ hasText: /^(Patients|Today|Queue|Laboratory|Settings)/ }).filter({ hasNotText: /this patient/i }).last(); steps += (await vis(l)) ? await text(l) : '(no link)'; await l.click({ timeout: 4000 }).catch(() => undefined); }
            if (['tab', 'refused', 'lost'].includes(how)) { const l = page.locator('nav[data-variant] a:not([aria-current])').filter({ hasText: /(Today|Patients|Queue|More|Results|Notes)/ }).last(); steps += (await vis(l)) ? await text(l) : '(no tab)'; await tapAt(page, l).catch(() => undefined); } }
          await page.waitForTimeout(700); const u1 = page.url(), d1 = await page.getByRole('dialog').count(); const early = await text(page.locator('body')); await sh(page, `${W}-${name}-${how}-1`);
          await r; await page.waitForTimeout(4200); const u2 = page.url(); const body = await text(page.locator('body')); const left = await text(page.getByTestId('left-save').first()).catch(() => ''); await sh(page, `${W}-${name}-${how}-2`); await ax(page, W, `${name} ${how} left`); const srv = await server(c);
          const who = name === 'patient.register' ? c.state.fam : name === 'visit.start' ? o.family : p.family; const said = ((await page.evaluate(() => (window as any).__say ?? [])) as Array<{ at: number; t: string }>).filter((x) => x.at >= answered - 20 && /saved|added|sent|called|admitted|transfer|discharge|declined|started|booked|checked in|registered|out of the queue|recorded|confirmed|refus|visit/i.test(x.t)).map((x) => x.t).filter((x, i, a) => a.indexOf(x) === i); const toast = said.slice(0, 5).join(' | '); const named = toast.includes(who) || left.includes(who); const stays = u2 === u1; const wrong = how === 'patient' && name !== 'visit.start' && toast.includes(o.family);
          const word = /refused/i.test(how) ? /Not saved|not saved|refus|didn.t save/i.test(left + toast) : how === 'lost' ? /Not confirmed|Not saved/i.test(left) || (/admitted|added|saved|sent|requested|discharged|started|declined|booked|checked in|called in|out of the queue|registered|recorded/i.test(toast) && !/not saved|not confirmed/i.test(toast)) : !/Not saved|Not confirmed/.test(left);
          return { ok: stays && word && !wrong && (['back', 'closeRefused'].includes(how) ? Boolean(toast || left) : named), detail: { steps, d1, u1: u1.split('/spa')[1].replace(p.uuid, 'P').replace(o.uuid, 'O'), u2: u2.split('/spa')[1].replace(p.uuid, 'P').replace(o.uuid, 'O'), named, wrong, toast: toast.slice(0, 260), left: left.slice(0, 260), still: /Still saving/.test(early), srv, writes, runErr, loads } };
        });
        await server(c).catch(() => undefined);
        await s.ctx.close(); for (const u of [p.uuid, o.uuid, ...made]) await voidPatient(api, u).catch(() => undefined);
      } }
    await sweep(api, 'V49 L'); await api.dispose();
  });

  test('H the same thing again while the list is not fresh', async ({ browser }) => {
    test.skip(!on('H')); test.setTimeout(900_000);
    const W = 'V49-H'; const api = await adminApi();
    const nav = (page: Page, u: string) => page.evaluate((x) => { window.history.pushState({}, '', x); window.dispatchEvent(new PopStateEvent('popstate', { state: {} })); }, `${new URL(SPA, BASE).pathname}${u}`);
    for (const mode of ['held', 'failing'] as const) for (const flow of ['queue.callIn', 'queue.done', 'queue.add', 'appointment.book', 'appointment.checkIn', 'lab.start'] as const) {
      const login = flow === 'lab.start' ? 'lab_tech' : flow === 'appointment.checkIn' ? 'clerk' : flow === 'appointment.book' ? DOC : NUR;
      const p = keepPt(await restPatient(api, { visit: true, orders: flow === 'lab.start' }));
      const s = await ctxFor(browser, null); await s.ctx.request.get(`${REST}/session`, { headers: { Authorization: basic(login, personaPassword()) } }); await s.ctx.request.post(`${REST}/session`, { data: { sessionLocation: '44c3efb0-2583-4c80-a79e-1f756a03c0a1' } });
      const page = s.page; let armed = false; const writes: string[] = []; const held: Array<() => void> = [];
      await page.route(/\/ws\//, async (r) => { const m = r.request().method(), u = r.request().url(); if (/\/session|\/log|\/concept|\/privilege/.test(u)) return r.fallback(); const read = m === 'GET' || /appointments\/search/.test(u);
        if (read) { if (!armed) return r.fallback(); if (mode === 'failing') return r.abort(); await new Promise<void>((x) => held.push(x)); return r.fallback().catch(() => undefined); }
        const x = await r.fetch().catch(() => null); if (!x) return r.abort(); armed = true; writes.push(`${m} ${x.status()} ${u.split('/ws/')[1].split('?')[0].replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ':id')}`); return r.fulfill({ response: x }).catch(() => undefined); });
      const c = { page, api, P: p, Q: p, login, state: {} } as unknown as Ctx;
      await step(page, W, `${flow}, reads ${mode} after it: the list says what is true or that it is updating; the same action is not offered or makes no second record`, async () => {
        const list = flow.startsWith('queue') ? '/queue' : flow === 'lab.start' ? '/lab' : `/patient/${p.uuid}/appointments`;
        await go(page, list);
        if (flow === 'queue.done') { const x = (await queuesHere(api))[0]; const r = await api.post(`${REST}/visit-queue-entry`, { data: { visit: { uuid: p.visit }, queueEntry: { status: { uuid: x.allowedStatuses.find((z: any) => /^In Service/i.test(z.display)).uuid }, priority: { uuid: x.allowedPriorities[0].uuid }, queue: { uuid: x.uuid }, patient: { uuid: p.uuid }, startedAt: new Date(Date.now() - 60_000).toISOString() } } }); if (!r.ok()) throw new Error(`queue fixture ${r.status()}`); }
        const run = await FLOWS.find((f) => f.id === flow)!.run(c); await page.waitForTimeout(2500);
        if (!page.url().endsWith(list)) await nav(page, list);
        await page.waitForTimeout(1500); if (/^queue/.test(flow)) await tapNamed(page, /^Outpatient Triage/);
        const s1 = run.server ? await run.server() : null; const n1 = writes.length; const header = await text(page.locator('header').first());
        const names = await page.evaluate((n) => Array.from(document.querySelectorAll('button')).filter((b) => (b.getAttribute('aria-label') || b.innerText).includes(n)).map((b) => `${b.getAttribute('aria-label') || b.innerText}${b.disabled ? ' (off)' : ''}`), p.name);
        const m = await text(page.locator('main')); const at = m.indexOf(p.name); const row = at < 0 ? '(not in the list)' : m.slice(at, at + 120); await sh(page, `${W}-${flow}-${mode}`);
        const act = flow === 'queue.callIn' ? `Call in ${p.name}` : flow === 'queue.done' ? `Done with ${p.name}` : ''; let second = '';
        if (act && names.some((x) => x.startsWith(act) && !x.endsWith('(off)'))) { await tapNamed(page, new RegExp(`^${act}`)).catch((e) => { second = String(e).slice(0, 100); }); await page.waitForTimeout(3000); }
        if (flow === 'appointment.checkIn' && (await tapNamed(page, /^Check in/))) { await tapNamed(page, /^Check in/, DIALOG); await page.waitForTimeout(3000); }
        const s2 = run.server ? await run.server() : null; await sh(page, `${W}-${flow}-${mode}-again`);
        const said = (await page.locator('[data-testid^="skeleton"], main [aria-busy="true"]').count()) > 0 || /Updating|not up to date|Loading|Try again|didn.t load/i.test(header + m);
        const denies = flow === 'appointment.book' && /No upcoming appointments/.test(m);
        return { ok: JSON.stringify(s1) === JSON.stringify(s2) && (said || row !== '(not in the list)') && !denies, detail: { header, row, names, writes, extra: writes.slice(n1), s1, s2, denies, second, main: m.slice(0, 200) } };
      });
      held.splice(0).forEach((x) => x()); await s.ctx.close(); await voidPatient(api, p.uuid).catch(() => undefined);
    }
    await sweep(api, 'V49 H'); await api.dispose();
  });

  test('B phone Back on the lab request sheet, real taps only', async ({ browser }) => {
    test.skip(!on('B'));
    const W = 'V49-B'; const api = await adminApi(); const p = keepPt(await restPatient(api, { visit: true, orders: true }));
    const s = await ctxFor(browser, 'login-lab_tech'); const page = s.page;
    for (const saving of [false, true]) await step(page, W, `Back ${saving ? 'while Start test is saving' : 'with nothing going on'} closes the request sheet and stays on Laboratory`, async () => {
      await go(page, '/more'); await page.locator('nav[data-variant] a').filter({ hasText: 'Laboratory' }).click(); await page.waitForTimeout(3000);
      if (!(await tapNamed(page, new RegExp(`^Open White blood cells for ${p.name}`)))) throw new Error('row'); await page.waitForTimeout(900);
      if (saving) { await page.route(/fulfillerdetails/, async (r) => { const x = await r.fetch(); await new Promise((z) => setTimeout(z, 4000)); await r.fulfill({ response: x }); }); await btn(page.getByRole('dialog').last(), 'Start test').click(); await page.waitForTimeout(500); }
      await page.goBack({ timeout: 4000 }).catch(() => undefined); await page.waitForTimeout(1200); const n = await page.getByRole('dialog').count(); await sh(page, `${W}-back-${saving}`); const u = page.url().split('/spa')[1];
      await page.waitForTimeout(3500); return { ok: n === 0 && /\/lab$/.test(u), detail: { n, u, later: await page.getByRole('dialog').count() } };
    });
    await s.ctx.close(); await sweep(api, 'V49 B'); await api.dispose();
  });

  test('T landscape and 200% text on changed screens', async ({ browser }) => {
    test.skip(!on('T')); test.setTimeout(900_000);
    const W = 'V49-T'; const s = await ctxFor(browser, 'login-credentialer');
    const n = await ctxFor(browser, null); await n.ctx.request.get(`${REST}/session`, { headers: { Authorization: basic(NUR, personaPassword()) } }); await n.ctx.request.post(`${REST}/session`, { data: { sessionLocation: '44c3efb0-2583-4c80-a79e-1f756a03c0a1' } });
    const api = await adminApi(); const pt = keepPt(await restPatient(api, { visit: true })); let page = s.page;
    const wide = async () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    for (const mode of ['landscape', '200%'] as const) for (const scr of ['person', 'ordering sheet', 'reference sheet', 'left save', 'picker'] as const) await step(page, W, `${scr}, ${mode}: nothing cut off sideways, title and Save reachable, axe`, async () => {
      page = scr === 'picker' || scr === 'left save' ? n.page : s.page;
      if (mode === 'landscape') await page.setViewportSize({ width: VP[1], height: VP[0] }); else await page.setViewportSize({ width: VP[0], height: VP[1] });
      if (scr === 'left save') { // the card of a save that was refused after the user left
        await n.page.route(/visit-queue-entry/, async (r) => { await new Promise((x) => setTimeout(x, 3500)); await r.fulfill({ status: 400, json: { error: { message: 'Synthetic refusal' } } }); });
        await go(page, '/home'); const push = (u: string) => page.evaluate((x) => { window.history.pushState({}, '', x); window.dispatchEvent(new PopStateEvent('popstate', { state: {} })); }, `${new URL(SPA, BASE).pathname}${u}`);
        await push(`/patient/${pt.uuid}/summary`); await page.waitForTimeout(3500); await tapNamed(page, /^Add to queue$/); await page.waitForTimeout(1500); await dlg(page, 'Add to queue').locator('[data-sheet-foot] button').last().click(); await page.waitForTimeout(400); await push('/tasks'); await page.getByTestId('left-save').getByText('Not saved').waitFor({ timeout: 15_000 });
      } else if (scr === 'picker') { await go(page, '/messages', /Conversations/); await btn(page, /^(New message|Message a colleague)$/).click(); }
      else { await personPage(page, F.S.name); if (scr === 'ordering sheet') await page.getByTestId('ordering-card').getByRole('button').last().click(); if (scr === 'reference sheet') await btn(page, 'Add reference').click(); }
      await page.waitForTimeout(1200); if (mode === '200%') await text200(page); await page.waitForTimeout(500);
      const over = await wide(); const d = page.getByRole('dialog').last(); let foot: any = null; if (await vis(d)) { const r = await d.locator('[data-sheet-foot] button').last().boundingBox().catch(() => null); const hgt = page.viewportSize()!.height; foot = r && { bottom: Math.round(r.y + r.height), h: hgt, in: r.y >= 0 && r.y + r.height <= hgt + 1 }; }
      await sh(page, `${W}-${scr.replace(' ', '-')}-${mode.replace('%', '')}`); await ax(page, W, `${scr} ${mode}`); return { ok: over <= 1 && (!foot || foot.in), detail: { over, foot } };
    });
    await s.ctx.close(); await n.ctx.close(); await sweep(api, 'V49 T'); await api.dispose();
  });
});
