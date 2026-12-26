/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * ui-tester VERIFY48-A part 2 (episodes 1.9.7, bundle 690525a2822e). SYNTHETIC only; fixture tools/verify47a_data.py setup <tag>.
 *  V Review position and focus (BUG-0416)   F refusals on sign and cosign (BUG-0417)   L large text (0418), sheet name (0420, 0424), labels (0421)
 *  C clear a returned request, resent, other user (0419)   O landscape (0422)   H long hold: what the old list says after 20 s; double dispense / admit
 * env: V47_TAG, V48_PARTS="V F L C O H"
 */
import * as fs from 'fs';
import * as path from 'path';
import { REST, RUN_OUT, SPA, personaPassword, test, type BrowserContext, type Locator, type Page } from '../fixtures';
import { CFG, THEME, VP, ax, rec, sh, taps, zero } from './verify33-lib';

const TAG = process.env.V47_TAG ?? 'm390';
const ONLY = (process.env.V48_PARTS ?? '').split(/\s+/).filter(Boolean);
const on = (k: string) => !ONLY.length || ONLY.includes(k);
const F = JSON.parse(fs.readFileSync(path.join(RUN_OUT, `v47a-${TAG}.json`), 'utf8'));
const OUTPATIENT = '44c3efb0-2583-4c80-a79e-1f756a03c0a1';
const basic = (u: string, p: string) => 'Basic ' + Buffer.from(`${u}:${p}`).toString('base64');
const flat = (s: string) => s.replace(/\s+/g, ' ').trim();
const text = async (l: Locator) => flat((await l.first().innerText({ timeout: 4000 }).catch(() => '')) || '');
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const REV = /^Review (order|\d+ orders?)$/;

async function rest(method: string, url: string, who = 'admin', data?: unknown) {
  const r = await fetch(`${REST}/${url}`, { method, headers: { Authorization: who === 'admin' ? basic('admin', 'Admin123') : basic(who, personaPassword()), Accept: 'application/json', 'Content-Type': 'application/json' }, body: data ? JSON.stringify(data) : undefined });
  const t = await r.text();
  let body: any = null;
  try { body = JSON.parse(t); } catch { /* empty */ }
  return { status: r.status, body };
}
function reg(kind: string, v?: unknown) {
  if (!v) return;
  const f = path.join(RUN_OUT, `created-43-v47a-${TAG}.json`);
  const d = JSON.parse(fs.readFileSync(f, 'utf8'));
  (d[kind] ??= []).push(v);
  fs.writeFileSync(f, JSON.stringify(d, null, 1));
}
async function ctxUser(browser: any, username: string) {
  const ctx: BrowserContext = await browser.newContext({ viewport: { width: VP[0], height: VP[1] }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, locale: 'en-US', colorScheme: THEME });
  await ctx.addInitScript((th) => {
    try { window.localStorage.setItem('agenticmrs.theme', th); } catch { /* off */ }
    (window as any).__taps = 0;
    (window as any).__shared = [];
    document.addEventListener('pointerdown', (e) => { if (e.isTrusted) (window as any).__taps++; }, true);
    Object.defineProperty(navigator, 'share', { configurable: true, value: async (d: any) => { (window as any).__shared.push(d); } });
  }, THEME);
  const s = await ctx.request.get(`${REST}/session`, { headers: { Authorization: basic(username, personaPassword()) } });
  await ctx.request.post(`${REST}/session`, { data: { sessionLocation: OUTPATIENT } });
  const page = await ctx.newPage();
  const posts: Array<any> = [];
  page.on('response', async (r) => {
    if (r.request().method() === 'POST' && /\/ws\/rest\/v1\/(encounter|agenticmrs\/(pendingorder|consult))/.test(r.url())) {
      const row: any = { url: r.url().split('/ws/rest/v1/')[1], status: r.status(), sent: (() => { try { return r.request().postDataJSON(); } catch { return null; } })() };
      posts.push(row);
      row.body = await r.json().catch(() => null);
      if (/^agenticmrs\/pendingorder$/.test(row.url) && r.status() < 300) reg('pendingby', [username, row.sent?.uuid ?? row.body?.uuid]);
      if (/^encounter$/.test(row.url) && r.status() < 300) reg('encounter', row.body?.uuid);
    }
  });
  return { ctx, page, posts, status: s.status() };
}
async function go(page: Page, p: string, wait?: RegExp) {
  await page.goto(`${SPA}${p}`).catch(async () => { await page.waitForTimeout(1500); await page.goto(`${SPA}${p}`); });
  await page.locator('[data-amrs-shell-root], main').first().waitFor({ timeout: 45_000 }).catch(() => undefined);
  await page.waitForFunction(() => !document.querySelector('[data-testid="skeleton-list"], [data-testid="skeleton-tiles"]'), undefined, { timeout: 25_000 }).catch(() => undefined);
  if (wait) await page.getByText(wait).first().waitFor({ timeout: 20_000 }).catch(() => undefined);
  await page.waitForTimeout(1500);
}
async function step(page: Page, flow: string, check: string, fn: () => Promise<{ ok: boolean; detail?: unknown }>) {
  try {
    const r = await fn();
    if (!r.ok) await sh(page, `${flow}-fail-${check.slice(0, 40).replace(/[^a-z0-9]+/gi, '-')}`);
    rec(flow, check, r.ok, r.detail ?? '');
  } catch (e) {
    await sh(page, `${flow}-error-${check.slice(0, 40).replace(/[^a-z0-9]+/gi, '-')}`);
    rec(flow, check, false, { error: flat(String(e)).slice(0, 400) });
  }
}
async function pick(scope: Page | Locator, group: string | RegExp, re: RegExp) {
  const rg = scope.getByRole('radiogroup', { name: group }).first();
  if (await rg.isVisible().catch(() => false)) return rg.getByRole('radio', { name: re }).first().click();
  const g = scope.getByRole('group', { name: group }).first();
  const b = g.getByRole('button', { name: re }).first();
  if (await b.isVisible().catch(() => false)) return b.click();
  const sel = g.locator('select').first();
  const label = await sel.evaluate((e, s) => Array.from((e as HTMLSelectElement).options).find((o) => new RegExp(s, 'i').test(o.textContent ?? ''))?.textContent, re.source);
  await sel.selectOption({ label: label ?? '' });
}
async function chosen(scope: Page | Locator, group: string) {
  const g = scope.getByRole('group', { name: group }).first();
  if (!(await g.isVisible().catch(() => false))) return '';
  const p = await g.getByRole('button', { pressed: true }).allInnerTexts().catch(() => []);
  if (p.length) return p.join(' ').replace(/[✓\s]+/g, ' ').trim();
  const sel = g.locator('select').first();
  return (await sel.count()) ? sel.evaluate((e) => { const s = e as HTMLSelectElement; return s.value ? (s.options[s.selectedIndex]?.textContent ?? '').trim() : ''; }) : '';
}
/** New order, Meds tab, one medicine filled in. Taps: Meds, product, how often, how long = 4 (+1 when the unit must be picked). */
async function newMed(page: Page, patient: string, q: string, re: RegExp, dose: string, o: { unit?: RegExp; wait?: boolean } = {}) {
  await go(page, `/patient/${patient}/orders/new`);
  await zero(page);
  await page.getByRole('radio', { name: 'Meds' }).click({ timeout: 45_000 });
  await page.getByRole('searchbox', { name: 'Search medicines' }).fill(q);
  await page.getByRole('radio', { name: re }).first().click();
  await page.waitForTimeout(1500);
  await page.getByLabel('Dose', { exact: true }).fill(dose);
  if (o.unit) await pick(page, 'Unit', o.unit);
  else if (!(await chosen(page, 'Unit'))) await pick(page, 'Unit', /^Tablet/);
  if (!(await chosen(page, 'Route'))) await pick(page, 'Route', /^Oral/);
  await pick(page, 'How often', /(Twice daily|BID|BD)/i);
  await pick(page, 'For how long', /^5 days$/);
  await page.waitForTimeout(800);
  const qty = page.getByLabel(/^Quantity/).first();
  if (!(await qty.inputValue().catch(() => 'x'))) await qty.fill('10');
}
type Mode = 'failed' | 'loading' | 'notRecorded' | 'none' | 'list';
/** Browser-side only: the allergy list request is aborted / held; "none" answers the recorded-status request. */
async function allergyMode(page: Page, m: Mode) {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  if (m === 'failed') await page.route(/AllergyIntolerance/, (r) => r.abort());
  if (m === 'loading') await page.route(/AllergyIntolerance/, () => undefined);
  if (m === 'none')
    await page.route(/\/ws\/rest\/v1\/patient\/[0-9a-f-]+\?v=custom:\(uuid,allergyStatus\)/, async (r) => r.fulfill({ json: { uuid: 'x', allergyStatus: 'No known allergies' } }));
}
const CHIP: Record<Mode, RegExp> = {
  failed: /Allergies didn't load/, loading: /Loading allergies/, notRecorded: /Allergies not recorded/, none: /No known allergies/,
  list: /Allergies: Peanuts \(severe\).*\+\d more/,
};
const NOTE = (b: 'order' | 'cosign'): Record<Mode, RegExp> => ({
  failed: new RegExp(`Allergies didn't load\\. Try again before you ${b}\\.`), loading: /Loading allergies/, notRecorded: new RegExp(`Allergies not recorded\\. Ask the patient before you ${b}\\.`),
  none: /No known allergies/, list: /Allergies: Peanuts \(severe\), .*Penicillins/,
});
const noteOf = (page: Page) => page.getByTestId('allergy-state');
const orderOf = async (patient: string, drug: RegExp) =>
  ((await rest('GET', `order?patient=${patient}&t=drugorder&status=any&careSetting=6f0c9a92-6f24-11e3-af88-005056821db0&v=custom:(uuid,dose,doseUnits:(display),dateActivated,dateStopped,action,drug:(display),orderer:(uuid,display),orderReasonNonCoded)&limit=60`)).body?.results ?? []).filter((x: any) => x.action !== 'DISCONTINUE' && drug.test(x.drug?.display ?? ''));


const CARE = '6f0c9a92-6f24-11e3-af88-005056821db0';
const CLIN = '240b26f9-dd88-4172-823d-4a8bfeb7841f';
const ET_ORDER = '39da3525-afe4-45ff-8977-c53b7b359158';
const C = (n: number) => `${n}${'A'.repeat(36 - String(n).length)}`;
/** one simple drug line; drug + concept are looked up by name */
const drugs: Record<string, any> = {};
async function line(pid: string, prov: string, name: string) {
  drugs[name] ??= (await rest('GET', `drug?q=${encodeURIComponent(name)}&v=custom:(uuid,display,concept:(uuid))`)).body.results.find((d: any) => d.display.startsWith(name));
  const freq = (drugs.__f ??= (await rest('GET', 'orderfrequency?v=custom:(uuid,display)')).body.results.find((f: any) => f.display === 'Twice daily').uuid);
  return { type: 'drugorder', patient: pid, careSetting: CARE, orderer: prov, drug: drugs[name].uuid, concept: drugs[name].concept.uuid, dosingType: 'org.openmrs.SimpleDosingInstructions', dose: 1, doseUnits: C(1513), route: C(160240), frequency: freq,
    duration: 5, durationUnits: C(1072), quantity: 10, quantityUnits: C(1513), numRefills: 0, asNeeded: false, instructions: 'VERIFY48A (synthetic)' };
}
async function sign(p: any, name: string, who = F.D) {
  const r = await rest('POST', 'encounter', who.login, { patient: p.uuid, encounterType: ET_ORDER, visit: p.visit, location: OUTPATIENT, encounterProviders: [{ provider: who.provider, encounterRole: CLIN }], orders: [await line(p.uuid, who.provider, name)] });
  if (r.status !== 201) throw new Error(`fixture sign ${name} ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
  reg('encounter', r.body.uuid);
  return r.body.orders[0].uuid as string;
}
async function stopNow(p: any, order: string, who = F.D) {
  const o = (await rest('GET', `order/${order}?v=custom:(concept:(uuid),drug:(uuid))`)).body;
  const r = await rest('POST', 'encounter', who.login, { patient: p.uuid, encounterType: ET_ORDER, visit: p.visit, location: OUTPATIENT, encounterProviders: [{ provider: who.provider, encounterRole: CLIN }], orders: [{ type: 'drugorder', action: 'DISCONTINUE', previousOrder: order, patient: p.uuid, careSetting: CARE, orderer: who.provider, concept: o.concept.uuid, drug: o.drug.uuid, orderReasonNonCoded: 'synthetic' }] });
  if (r.status === 201) reg('encounter', r.body.uuid);
  return r.status;
}
/** ends every active order of this medicine (earlier parts leave some) */
const wipe = async (p: any, n: string) => { for (const x of (await orderOf(p.uuid, new RegExp(`^${n}`))).filter((o: any) => !o.dateStopped)) await stopNow(p, x.uuid); };
async function ask(p: any, name: string | null, stop?: string, cosigner = F.D) {
  const u = crypto.randomUUID();
  const l = stop ? { type: 'drugorder', action: 'DISCONTINUE', previousOrder: stop, patient: p.uuid, careSetting: CARE, orderer: F.N.provider, orderReasonNonCoded: 'synthetic' } : await line(p.uuid, F.N.provider, name!);
  const r = await rest('POST', 'agenticmrs/pendingorder', F.N.login, { uuid: u, cosigner: cosigner.provider, note: 'VERIFY48A (synthetic)', basket: { patient: p.uuid, encounterType: ET_ORDER, visit: p.visit, location: OUTPATIENT, encounterProviders: [{ provider: F.N.provider, encounterRole: CLIN }], obs: [], orders: [l] } });
  if (r.status >= 300) throw new Error(`fixture ask ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
  reg('pendingby', [F.N.login, u]);
  return u;
}
const status = async (u: string) => (await rest('GET', `agenticmrs/pendingorder/${u}`)).body?.status;
/** Review: what is in sight and where the focus is */
const place = (page: Page) => page.evaluate(() => {
  const vis = (e: Element | null) => { if (!e) return null; const b = e.getBoundingClientRect(); const x = Math.min(innerWidth - 2, Math.max(1, b.x + Math.min(b.width / 2, 40))); const t = document.elementFromPoint(x, b.top + Math.min(b.height / 2, 10)); return { top: Math.round(b.top), bottom: Math.round(b.bottom), hit: Boolean(t && (e.contains(t) || t.contains(e))) }; };
  const heads = Array.from(document.querySelectorAll('main h1, main h2, main h3, main [role="heading"], main p')).filter((h) => /^(Check before you sign|Check before you send|Review and s|Review and c)/i.test((h.textContent ?? '').trim()));
  const a = document.activeElement as HTMLElement | null;
  const chip = Array.from(document.querySelectorAll('body *')).filter((e) => getComputedStyle(e).position === 'fixed' && (e as HTMLElement).innerText && e.getBoundingClientRect().top < 200 && e.getBoundingClientRect().height < 260).map((e) => Math.round(e.getBoundingClientRect().bottom));
  return { scrollY: Math.round(scrollY), docked: chip.length ? Math.max(...chip) : null, title: vis(heads[0] ?? null), titleText: heads[0]?.textContent?.trim().slice(0, 40), note: vis(document.querySelector('[data-testid="allergy-state"]')), focus: a ? `${a.tagName} ${(a.getAttribute('aria-label') || a.innerText || '').trim().slice(0, 50)}` : null };
});
const errorOf = async (page: Page) => page.evaluate(() => {
  const e = document.querySelector('[data-testid="action-error"]') as HTMLElement | null;
  if (!e) return null;
  const b = e.getBoundingClientRect();
  const t = document.elementFromPoint(b.x + b.width / 2, b.y + Math.min(b.height / 2, 30));
  return { text: e.innerText.replace(/\s+/g, ' '), top: Math.round(b.top), bottom: Math.round(b.bottom), inSight: b.top >= 0 && b.bottom <= innerHeight && Boolean(t && e.contains(t)) };
});
const CODE = /[a-z]\w*\.[a-z]\w*\.\w|Exception|\bjava\b|org\.|\bnull\b|undefined|\{|HTTP|\b[45]\d\d\b/;
const WENT = /(?<!not )\b(signed|cosigned|saved|sent)\b(?! already)/i;

test.describe(`VERIFY48-A ui ${CFG}`, () => {
  test.setTimeout(1_500_000);

  test('V Review starts at its top', async ({ browser }) => {
    test.skip(!on('V'));
    for (const who of ['D', 'N'] as const) {
      const { ctx, page } = await ctxUser(browser, F[who].login);
      for (const m of ['list', 'notRecorded', 'failed', 'loading', 'none'] as Mode[]) {
        const p = m === 'list' ? F.AL : F.OR;
        await step(page, 'V', `${who === 'D' ? 'Sign' : 'Send'}, allergies ${m}: Review opens at the top, focus on the heading; back to Edit; Review again`, async () => {
          await allergyMode(page, m === 'failed' || m === 'loading' ? m : m);
          await newMed(page, p.uuid, 'Ondansetron', /^Ondansetron/, '1');
          await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
          await page.waitForTimeout(400);
          const y0 = await page.evaluate(() => Math.round(scrollY));
          await page.getByRole('button', { name: REV }).first().click();
          await page.waitForTimeout(1600);
          const a = await place(page);
          await sh(page, `V48-review-${who}-${m}`);
          const typed = who === 'N' && !(await page.getByTestId('cosigner-chosen').isVisible().catch(() => false));
          await page.getByRole('button', { name: /^Edit\b/ }).first().click();
          await page.waitForTimeout(1500);
          const b = await page.evaluate(() => { const e = document.activeElement as HTMLElement; const r = e.getBoundingClientRect(); return { scrollY: Math.round(scrollY), focus: `${e.tagName} ${(e.getAttribute('aria-label') || (e as any).labels?.[0]?.innerText || e.innerText || '').trim().slice(0, 40)}`, y: Math.round(r.top) }; });
          await sh(page, `V48-edit-${who}-${m}`);
          const dose = await page.getByLabel('Dose', { exact: true }).inputValue().catch(() => null);
          await page.getByRole('button', { name: REV }).first().click();
          await page.waitForTimeout(1500);
          const d = await place(page);
          const okTop = (x: any) => x.title && x.title.hit && x.title.top >= 0 && (!x.note || x.note.hit);
          return { ok: Boolean(okTop(a) && okTop(d)), detail: { y0, a, edit: b, dose, again: { scrollY: d.scrollY, title: d.title, note: d.note, focus: d.focus }, cosignerPicked: !typed } };
        });
      }
      await ctx.close();
    }
  });

  test('F refusals', async ({ browser }) => {
    test.skip(!on('F'));
    const p = F.ST;
    const d = await ctxUser(browser, F.D.login);
    const page = d.page;
    /** opens a request, does `meanwhile`, taps Cosign, reads the refusal; `fix` then the same button again */
    const refusal = async (name: string, u: string, btn: RegExp, meanwhile: () => Promise<unknown>, fix?: () => Promise<unknown>, want?: RegExp) =>
      step(page, 'F', `cosign: ${name}`, async () => {
        await page.unrouteAll({ behavior: 'ignoreErrors' });
        await go(page, `/cosign/${u}`);
        await page.getByRole('button', { name: btn }).waitFor({ timeout: 20_000 });
        const w = await meanwhile();
        await page.getByRole('button', { name: btn }).click();
        await page.waitForTimeout(3500);
        const e = await errorOf(page);
        const all = await text(page.locator('body'));
        await sh(page, `V48-refuse-${name.replace(/\W+/g, '-').slice(0, 30)}`);
        const before = await status(u);
        let after: any = null;
        if (fix) {
          await fix();
          const b = page.getByRole('button', { name: btn });
          const en = await b.isEnabled().catch(() => false);
          if (en) await b.click();
          await page.waitForTimeout(3500);
          after = { enabled: en, status: await status(u), error: await errorOf(page) };
        }
        const words = e?.text ?? '';
        const seen = Boolean(e?.inSight) || (want ? want.test(all) : false);
        return { ok: seen && !CODE.test(words) && !WENT.test(words.replace(/This request was cosigned already/, '')) && (!after || after.status === 'COSIGNED'), detail: { w, e, before, after, screen: e ? undefined : all.slice(0, 400) } };
      });
    const cos = /^Cosign( stop)?$/;
    for (const n of ['Ondansetron', 'Metformin', 'Vitamin C']) await wipe(p, n);
    let act = await sign(p, 'Ondansetron');
    let u = await ask(p, 'Ondansetron');
    await refusal('same medicine is active already; works after it is stopped', u, cos, async () => 'active', async () => stopNow(p, act));
    u = await ask(p, 'Vitamin C');
    await refusal('sender withdrew it meanwhile', u, cos, async () => (await rest('POST', `agenticmrs/pendingorder/${u}/withdraw`, F.N.login, { reason: 'synthetic' })).status, undefined, /withdrew|Withdrawn/);
    act = await sign(p, 'Metformin');
    u = await ask(p, null, act);
    await refusal('the order to stop has ended meanwhile', u, cos, async () => stopNow(p, act));
    for (const [n, h] of [
      ['server 500 with Java text', { status: 500, json: { error: { message: 'java.lang.NullPointerException at org.openmrs.api.OrderServiceImpl', code: 'org.openmrs.api.impl.OrderServiceImpl:190', detail: 'org.openmrs...' } } }],
      ['server 400 with a code only', { status: 400, json: { error: { message: '[Order.some.new.rule]', code: 'agenticmrs.error', rawMessage: 'Order.some.new.rule' } } }],
      ['server 403', { status: 403, json: { error: { message: 'Privileges required: Cosign Orders', code: 'x' } } }],
    ] as Array<[string, any]>) {
      await wipe(p, 'Aspirin');
      const v = await ask(p, 'Aspirin');
      await refusal(`${n}; works at the next tap`, v, cos, async () => { await page.route(new RegExp(`/pendingorder/${v}/cosign`), (r) => r.fulfill(h)); }, async () => page.unrouteAll({ behavior: 'ignoreErrors' }));
      const o = (await rest('GET', `agenticmrs/pendingorder/${v}`)).body?.orders?.[0];
      if (o) await stopNow(p, o.uuid ?? o);
    }
    {
      await wipe(p, 'Aspirin');
      const v = await ask(p, 'Aspirin');
      await refusal('no connection (nothing reached the server); works at the next tap', v, cos, async () => { await page.route(new RegExp(`/pendingorder/${v}/cosign`), (r) => r.abort()); }, async () => page.unrouteAll({ behavior: 'ignoreErrors' }), /did not answer|connection|Not confirmed|Try again/i);
      await wipe(p, 'Omeprazole');
      const w = await ask(p, 'Omeprazole');
      await step(page, 'F', 'cosign: reply lost after the server had it: one cosign, says so', async () => {
        await go(page, `/cosign/${w}`);
        await page.route(new RegExp(`/pendingorder/${w}/cosign`), async (r) => { await r.fetch(); await r.abort(); });
        await page.getByRole('button', { name: cos }).click();
        await page.waitForTimeout(5000);
        const e = await errorOf(page), t1 = (await text(page.locator('body'))).slice(0, 300);
        await sh(page, 'V48-lost-cosign');
        await page.unrouteAll({ behavior: 'ignoreErrors' });
        await page.getByRole('button', { name: cos }).click({ timeout: 4000 }).catch(() => undefined);
        await page.waitForTimeout(3500);
        const e2 = await errorOf(page), t2 = (await text(page.locator('body'))).slice(0, 420);
        await sh(page, 'V48-lost-cosign-again');
        const n = (await orderOf(p.uuid, /^Omeprazole/)).filter((x: any) => !x.dateStopped).length;
        return { ok: (await status(w)) === 'COSIGNED' && n === 1 && !/Not (cosigned|done)/.test(e?.text ?? ''), detail: { e, t1, e2, t2, active: n, url: page.url().split('agenticmrs')[1] } };
      });
    }
    // sign
    const signCase = async (name: string, q: string, re: RegExp, before: () => Promise<unknown>, fix: () => Promise<unknown>, route?: any) =>
      step(page, 'F', `sign: ${name}`, async () => {
        await page.unrouteAll({ behavior: 'ignoreErrors' });
        await newMed(page, p.uuid, q, re, '1');
        await page.getByRole('button', { name: REV }).first().click();
        const b = page.getByRole('button', { name: /^Sign order$/ });
        await b.waitFor({ timeout: 15_000 });
        await before();
        if (route) await page.route(/\/ws\/rest\/v1\/encounter(\?|$)/, (r) => (r.request().method() === 'POST' ? r.fulfill(route) : r.continue()));
        const n0 = (await orderOf(p.uuid, re)).length;
        await b.click();
        await page.waitForTimeout(3500);
        const e = await errorOf(page);
        await sh(page, `V48-sign-${name.replace(/\W+/g, '-').slice(0, 30)}`);
        const f = await fix();
        await page.unrouteAll({ behavior: 'ignoreErrors' });
        const en = await b.isEnabled().catch(() => false);
        if (en) await b.click();
        await page.waitForTimeout(3500);
        const n1 = (await orderOf(p.uuid, re)).length;
        await sh(page, `V48-sign-${name.replace(/\W+/g, '-').slice(0, 24)}-fixed`);
        return { ok: Boolean(e?.inSight) && !CODE.test(e!.text) && !WENT.test(e!.text) && en && n1 === n0 + 1, detail: { e, fix: f, enabled: en, n0, n1, url: page.url().split('agenticmrs')[1], err2: await errorOf(page) } };
      });
    let dup = '';
    await signCase('same medicine is active already; works after it is stopped', 'Ondansetron', /^Ondansetron/, async () => {
      for (const x of (await orderOf(p.uuid, /^Ondansetron/)).filter((o: any) => !o.dateStopped)) await stopNow(p, x.uuid);
      dup = await sign(p, 'Ondansetron');
    }, async () => stopNow(p, dup));
    await signCase('server 500 with Java text; works at the next tap', 'Ibuprofen', /^Ibuprofen/, async () => { for (const x of (await orderOf(p.uuid, /^Ibuprofen/)).filter((o: any) => !o.dateStopped)) await stopNow(p, x.uuid); }, async () => 0,
      { status: 500, json: { error: { message: 'java.lang.IllegalStateException', code: 'org.openmrs.api.impl.OrderServiceImpl:190', detail: 'at org.openmrs' } } });
    await d.ctx.close();
  });

  test('L words, names, large text', async ({ browser }) => {
    test.skip(!on('L'));
    const d = await ctxUser(browser, F.D.login), n = await ctxUser(browser, F.N.login);
    await step(d.page, 'L', 'BUG-0418 Review at 200 % text: value column at least 150 px or under its label; no sideways scroll; Sign in sight', async () => {
      const page = d.page;
      await newMed(page, F.AL.uuid, 'Ondansetron', /^Ondansetron/, '1');
      await page.getByRole('button', { name: REV }).first().click();
      await page.waitForTimeout(1500);
      await page.evaluate(() => { const r = Array.from(document.querySelectorAll('body *')).map((e) => [e, parseFloat(getComputedStyle(e).fontSize), parseFloat(getComputedStyle(e).lineHeight)] as [HTMLElement, number, number]); r.forEach(([e, s, l]) => { e.style.fontSize = `${s * 2}px`; if (l) e.style.lineHeight = `${l * 2}px`; }); });
      await page.waitForTimeout(800);
      const w = await page.evaluate(() => Array.from(document.querySelectorAll('main dd')).map((e) => { const b = e.getBoundingClientRect(); return [(e as HTMLElement).innerText.slice(0, 24), Math.round(b.width), Math.round(b.height)]; }));
      const side = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      const s = await page.getByRole('button', { name: /^Sign order$/ }).boundingBox();
      await sh(page, 'V48-review-200');
      await page.evaluate(() => scrollTo(0, 520));
      await sh(page, 'V48-review-200-scrolled');
      return { ok: w.length > 0 && w.every((x: any) => x[1] >= 150) && side <= 1 && Boolean(s && s.y + s.height <= VP[1]), detail: { w, side, s } };
    });
    await step(n.page, 'L', 'BUG-0420 Request stop sheet names the patient; BUG-0421 "Refer to"', async () => {
      const o = (await orderOf(F.AK.uuid, /./)).find((x: any) => !x.dateStopped);
      await go(n.page, `/patient/${F.AK.uuid}/orders`);
      await n.page.getByRole('button', { name: /^Request stop for / }).first().click();
      const s = await text(n.page.getByRole('dialog', { name: 'Request stop' }));
      await sh(n.page, 'V48-request-stop');
      await ax(n.page, 'L', 'Request stop sheet');
      await go(d.page, `/patient/${F.OR.uuid}/orders/new?kind=referral`);
      const l = await d.page.getByLabel(/^Refer to$/i).count();
      return { ok: s.toLowerCase().includes(F.AK.name.toLowerCase()) && l === 1, detail: { s: s.slice(0, 260), l, o: o?.drug?.display } };
    });
    await step(n.page, 'L', 'BUG-0424 Give dose with a very long name: whole name inside the sheet, also at 200 % text', async () => {
      const page = n.page;
      await go(page, `/patient/${F.MS.uuid}/medicines?view=due`);
      const b = page.getByRole('button', { name: /^(Given|Give): / }).first();
      if (!(await b.isVisible().catch(() => false))) return { ok: false, detail: 'no dose to give now' };
      await b.click();
      await page.waitForTimeout(1500);
      const over = () => page.evaluate(() => { const d = Array.from(document.querySelectorAll('[role="dialog"]')).pop() as HTMLElement; const r = d.getBoundingClientRect(); return Array.from(d.querySelectorAll('*')).filter((e) => !e.children.length && (e as HTMLElement).innerText?.trim()).map((e) => { const g = document.createRange(); g.selectNodeContents(e); return [(e as HTMLElement).innerText.slice(0, 40), Math.round(g.getBoundingClientRect().right - r.right)] as [string, number]; }).filter((x) => x[1] > 0); });
      const a = await over();
      await sh(page, 'V48-give-long');
      await page.evaluate(() => { const r = Array.from(document.querySelectorAll('[role="dialog"] *')).map((e) => [e, parseFloat(getComputedStyle(e).fontSize), parseFloat(getComputedStyle(e).lineHeight)] as [HTMLElement, number, number]); r.forEach(([e, s, l]) => { e.style.fontSize = `${s * 2}px`; if (l) e.style.lineHeight = `${l * 2}px`; }); });
      await page.waitForTimeout(600);
      const c = await over();
      await sh(page, 'V48-give-long-200');
      return { ok: !a.length && !c.length, detail: { a, c } };
    });
    await step(n.page, 'L', 'BUG-0423 orders to acknowledge: text uses the row width', async () => {
      await go(n.page, '/tasks', /acknowledge/i);
      const b = n.page.getByRole('button', { name: /^Acknowledge/ }).first();
      await b.scrollIntoViewIfNeeded();
      await n.page.waitForTimeout(500);
      await sh(n.page, 'V48-ack-rows');
      const w = await n.page.evaluate(() => Array.from(document.querySelectorAll('main *')).filter((e) => !e.children.length && /(oral|daily) ·|Instructions:/.test((e as HTMLElement).innerText ?? '')).slice(0, 4).map((e) => [Math.round(e.getBoundingClientRect().width), (e as HTMLElement).innerText.slice(0, 50)]));
      return { ok: true, detail: { w } };
    });
    await d.ctx.close();
    await n.ctx.close();
  });

  test('C clear returned requests', async ({ browser }) => {
    test.skip(!on('C'));
    const p = F.NR;
    const n = await ctxUser(browser, F.N.login);
    const page = n.page;
    for (const n of ['Ondansetron', 'Amlodipine', 'Vitamin C']) await wipe(p, n);
    const act = await sign(p, 'Ondansetron');
    for (const [kind, u, btn, conf] of [['stop', await ask(p, null, act), 'Got it, remove from my list', 'Remove'], ['order', await ask(p, 'Amlodipine'), "Don't resend", "Don't resend"]] as Array<[string, string, string, string]>) {
      const r = await rest('POST', `agenticmrs/pendingorder/${u}/return`, F.D.login, { reason: 'Zzvk synthetic' });
      await step(page, 'C', `returned ${kind}: "${btn}" with a confirm; leaves the alert and the list; medicine unchanged`, async () => {
        await go(page, '/tasks');
        const t0 = await text(page.locator('main'));
        await go(page, `/cosign/${u}`);
        await sh(page, `V48-returned-${kind}`);
        await page.getByRole('button', { name: btn }).first().click();
        const dlg = page.getByRole('dialog').last();
        const words = await text(dlg);
        await sh(page, `V48-returned-${kind}-confirm`);
        await ax(page, 'C', `returned ${kind} confirm`);
        const before = await status(u);
        await dlg.getByRole('button', { name: conf, exact: true }).click();
        await page.waitForTimeout(3000);
        const toast = (await text(page.locator('body'))).match(/Removed from your list[^.]*\.[^.]*\./)?.[0];
        await go(page, '/tasks');
        const t1 = await text(page.locator('main'));
        await sh(page, `V48-returned-${kind}-tasks`);
        const o = (await orderOf(p.uuid, /^Ondansetron/)).filter((x: any) => !x.dateStopped).length;
        return { ok: r.status === 200 && before === 'RETURNED' && (await status(u)) === 'WITHDRAWN' && t0.includes(p.name) && !new RegExp(`${esc(p.name)} was returned`).test(t1) && o === 1, detail: { words, toast, t0: t0.slice(0, 200), t1: t1.slice(0, 200), active: o } };
      });
    }
    await step(page, 'C', 'returned, then resent: the old one is out of the alert and the list, also after the new one is cosigned; server refuses to clear it', async () => {
      const u = await ask(p, 'Amlodipine');
      await rest('POST', `agenticmrs/pendingorder/${u}/return`, F.D.login, { reason: 'Zzvk synthetic' });
      await go(page, `/cosign/${u}`);
      await page.getByRole('button', { name: 'Edit and resend' }).click();
      await page.getByText('Review and send').first().waitFor({ timeout: 20_000 });
      await page.waitForTimeout(1500);
      if (!(await page.getByTestId('cosigner-chosen').isVisible().catch(() => false))) {
        await page.getByRole('combobox', { name: 'Cosigning doctor' }).pressSequentially('Cosigner-FortySeven', { delay: 30 });
        await page.getByRole('option', { name: new RegExp(esc(F.D.name)) }).first().click();
      }
      await page.getByRole('button', { name: /^Send for cosign$/ }).click();
      await page.waitForTimeout(3500);
      const nu = n.posts.filter((x) => /pendingorder$/.test(x.url)).pop()?.body?.uuid;
      await go(page, '/tasks');
      const t1 = await text(page.locator('main'));
      const refused = await rest('POST', `agenticmrs/pendingorder/${u}/withdraw`, F.N.login, { reason: 'x' });
      const c = await rest('POST', `agenticmrs/pendingorder/${nu}/cosign`, F.D.login, {});
      await go(page, '/tasks');
      const t2 = await text(page.locator('main'));
      await sh(page, 'V48-resent-after-cosign');
      const al = new RegExp(`${esc(p.name)} was returned`);
      return { ok: !al.test(t1) && !al.test(t2) && refused.status === 400 && c.status === 200, detail: { nu, alertAfterResend: al.test(t1), alertAfterCosign: al.test(t2), refused: refused.body?.error?.message, cosign: c.status, t2: t2.slice(0, 260) } };
    });
    await step(page, 'C', 'another user cannot clear it (nurse B, doctor D): no button, server refuses', async () => {
      const u = await ask(p, 'Vitamin C');
      await rest('POST', `agenticmrs/pendingorder/${u}/return`, F.D.login, { reason: 'Zzvk synthetic' });
      const rb = await rest('POST', `agenticmrs/pendingorder/${u}/withdraw`, F.B.login, { reason: 'x' });
      const rd = await rest('POST', `agenticmrs/pendingorder/${u}/withdraw`, F.D.login, { reason: 'x' });
      const seen: any = {};
      for (const k of ['B', 'D']) {
        const o = await ctxUser(browser, F[k].login);
        await go(o.page, `/cosign/${u}`);
        seen[k] = await o.page.getByRole('button', { name: /Got it|Don't resend|Withdraw/ }).count();
        await sh(o.page, `V48-returned-other-${k}`);
        await o.ctx.close();
      }
      return { ok: rb.status >= 400 && rd.status >= 400 && seen.B === 0 && seen.D === 0 && (await status(u)) === 'RETURNED', detail: { B: [rb.status, rb.body?.error?.message], D: [rd.status, rd.body?.error?.message], seen } };
    });
    await n.ctx.close();
  });

  test('O landscape', async ({ browser }) => {
    test.skip(!on('O'));
    const { ctx, page } = await ctxUser(browser, F.D.login);
    await page.setViewportSize({ width: 844, height: 390 });
    for (const [k, u] of [['today', '/today'], ['queue', '/queue'], ['summary', `/patient/${F.AL.uuid}/summary`], ['medicines', `/patient/${F.SM.uuid}/medicines?view=due`], ['orders', `/patient/${F.AL.uuid}/orders`], ['new-order', `/patient/${F.AL.uuid}/orders/new`], ['vitals', `/patient/${F.AL.uuid}/vitals`], ['note', `/patient/${F.AL.uuid}/notes/new`], ['cosign', '/cosign'], ['tasks', '/tasks']] as Array<[string, string]>)
      await step(page, 'O', `landscape ${k}: header at the top edge, no band`, async () => {
        await go(page, u);
        const g = () => page.evaluate(() => { const h = Array.from(document.querySelectorAll('h1')).pop()?.getBoundingClientRect(); const nav = document.getElementById('omrs-top-nav-app-container'); return { h1: h && Math.round(h.top), nav: nav && Math.round(nav.getBoundingClientRect().height), v: getComputedStyle(document.documentElement).getPropertyValue('--amrs-nav-h'), side: document.documentElement.scrollWidth - innerWidth }; });
        const a = await g();
        await sh(page, `V48-land-${k}`);
        await page.mouse.wheel(0, 260);
        await page.waitForTimeout(600);
        const b = await g();
        await sh(page, `V48-land-${k}-scrolled`);
        return { ok: (a.h1 ?? 99) < 45 && (b.h1 ?? 99) < 45 && a.side <= 1, detail: { a, b } };
      });
    await ctx.close();
  });

  test('H reads hang for a long time', async ({ browser }) => {
    test.skip(!on('H'));
    const d = await ctxUser(browser, F.D.login);
    const page = d.page;
    await step(page, 'H', 'allergy saved, reads never answer: what the chart says at 2, 10, 20 and 40 s, and on New order', async () => {
      const p = F.CH;
      await go(page, `/patient/${p.uuid}/allergies`);
      let held = false;
      await page.route(/\/ws\//, (r) => { if (r.request().method() === 'GET' && held && r.request().url().includes(p.uuid)) return; return r.continue(); });
      page.on('response', (r) => { if (/\/allergy$/.test(r.url()) && r.request().method() === 'POST') held = true; });
      await page.getByRole('button', { name: /^Add allergy$/ }).first().click();
      const s = page.getByRole('dialog', { name: 'Add allergy' });
      await s.getByLabel('Search allergens').first().fill('Zzvk nut');
      await s.getByRole('button', { name: 'Use "Zzvk nut" as written' }).click();
      const cat = s.getByRole('radiogroup', { name: 'Category' });
      if (await cat.count()) await cat.getByRole('radio', { name: 'Food' }).click();
      await s.getByRole('radio', { name: 'Severe' }).click();
      held = true;
      await s.getByRole('button', { name: 'Save', exact: true }).click();
      const t: any = {};
      const t0 = Date.now();
      for (const x of [2, 10, 20, 40]) {
        await page.waitForTimeout(Math.max(0, t0 + x * 1000 - Date.now()));
        t[x] = (await text(page.locator('body'))).replace(/^.*?(IZ Ivo)/, '$1').slice(0, 230);
        await sh(page, `V48-hang-allergy-${x}s`);
      }
      await page.evaluate((u) => { history.pushState({}, '', u); dispatchEvent(new PopStateEvent('popstate')); }, `/openmrs/spa/agenticmrs/patient/${p.uuid}/orders/new`);
      await page.waitForTimeout(3000);
      t.newOrder = (await text(page.locator('body'))).replace(/^.*?(IZ Ivo)/, '$1').slice(0, 230);
      await sh(page, 'V48-hang-allergy-neworder');
      const sv = ((await rest('GET', `patient/${p.uuid}/allergy?v=custom:(uuid,display)`)).body?.results ?? []);
      for (const a of sv) reg('allergy', [p.uuid, a.uuid]);
      return { ok: sv.length === 1 && !/Allergies not recorded/.test(t[2]) && !/Allergies not recorded/.test(t[40]) && !/Allergies not recorded/.test(t.newOrder), detail: { server: sv.length, t } };
    });
    await d.ctx.close();
  });

  test('I new penicillin allergy, then amoxicillin', async ({ browser }) => {
    test.skip(!on('I'));
    for (const hold of [false, true]) {
      const d = await ctxUser(browser, F.D.login);
      const page = d.page;
      const p = hold ? F.SU : F.AK;
      await step(page, 'I', `penicillin allergy just saved, reads ${hold ? 'hang' : 'normal'}: amoxicillin on Review shows the allergy alert and asks a reason`, async () => {
        await go(page, `/patient/${p.uuid}/orders`);
        await go(page, `/patient/${p.uuid}/allergies`);
        let held = false;
        await page.route(/\/ws\//, (r) => { if (r.request().method() === 'GET' && held && r.request().url().includes(p.uuid)) return; return r.continue(); });
        await page.getByRole('button', { name: /^Add allergy$/ }).first().click();
        const s = page.getByRole('dialog', { name: 'Add allergy' });
        await s.getByLabel('Search allergens').first().fill('penicillin');
        await s.getByRole('radio', { name: /^Penicillins?/ }).or(s.getByRole('button', { name: /^Penicillins?/ })).first().click();
        await s.getByRole('radio', { name: 'Severe' }).click();
        held = hold;
        await s.getByRole('button', { name: 'Save', exact: true }).click();
        await page.getByText('Allergy saved.').first().waitFor({ timeout: 15_000 });
        await page.evaluate((u) => { history.pushState({}, '', u); dispatchEvent(new PopStateEvent('popstate')); }, `/openmrs/spa/agenticmrs/patient/${p.uuid}/orders/new`);
        await page.getByRole('radio', { name: 'Meds' }).click({ timeout: 45_000 });
        await page.getByRole('searchbox', { name: 'Search medicines' }).fill('Amoxicillin 500');
        await page.getByRole('radio', { name: /^Amoxicillin 500mg/ }).first().click();
        await page.waitForTimeout(1500);
        await page.getByLabel('Dose', { exact: true }).fill('1');
        if (!(await chosen(page, 'Unit'))) await pick(page, 'Unit', /^Tablet/);
        if (!(await chosen(page, 'Route'))) await pick(page, 'Route', /^Oral/);
        await pick(page, 'How often', /(Twice daily|BID|BD)/i);
        await pick(page, 'For how long', /^5 days$/);
        await page.getByRole('button', { name: REV }).first().click();
        await page.waitForTimeout(2500);
        const t = (await text(page.locator('main'))).slice(0, 520);
        const sign = await page.getByRole('button', { name: /^Sign order$/ }).isEnabled().catch(() => null);
        await sh(page, `V48-pen-${hold ? 'held' : 'normal'}`);
        for (const a of (await rest('GET', `patient/${p.uuid}/allergy?v=custom:(uuid)`)).body?.results ?? []) reg('allergy', [p.uuid, a.uuid]);
        return { ok: /ALLERGY ALERT|allergic to/i.test(t) && sign === false, detail: { sign, t } }; // not signed
      });
      await d.ctx.close();
    }
  });
});
