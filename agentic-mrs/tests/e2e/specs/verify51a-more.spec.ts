/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * ui-tester VERIFY51-A part 3 (episodes 1.9.9, bundle 5c6d79e71f71). SYNTHETIC only; staff from tools/verify47a_data.py setup <tag>.
 *  K same item reopened while the reply is held; a late answer and the sheet opened next (BUG-0475)
 *  Z known allergy on the summary and Review while other lists hang or fail   M empty words while not current (BUG-0496)
 *  G notes: ticked diagnoses, attachment delete, AI draft   L contrast and axe, portrait and landscape   C the shared cleanup
 */
import * as fs from 'fs';
import * as path from 'path';
import { REST, RUN_OUT, SPA, personaPassword, test, type BrowserContext, type Locator, type Page } from '../fixtures';
import { adminApi, restPatient, sweep, toClean, type Pt } from './writes-lib';
import { append } from './persona-lib';
import { CFG, THEME, VP, ax, rec, sh, taps, zero } from './verify33-lib';

const TAG = process.env.V47_TAG ?? 'n390';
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
    duration: 5, durationUnits: C(1072), quantity: 10, quantityUnits: C(1513), numRefills: 0, asNeeded: false, instructions: 'VERIFY51A (synthetic)' };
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
  const r = await rest('POST', 'agenticmrs/pendingorder', F.N.login, { uuid: u, cosigner: cosigner.provider, note: 'VERIFY51A (synthetic)', basket: { patient: p.uuid, encounterType: ET_ORDER, visit: p.visit, location: OUTPATIENT, encounterProviders: [{ provider: F.N.provider, encounterRole: CLIN }], obs: [], orders: [l] } });
  if (r.status >= 300) throw new Error(`fixture ask ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
  reg('pendingby', [F.N.login, u]);
  return u;
}

const PEN = C(162297);
async function pt(api: any): Promise<Pt & { visit: string }> { const p = await restPatient(api, { visit: true }); append('v51-patients.jsonl', { uuid: p.uuid, name: p.name }); return p as any; }
const givePen = async (p: Pt, sev = 1498) => (await rest('POST', `patient/${p.uuid}/allergy`, 'admin', { allergen: { allergenType: 'DRUG', codedAllergen: { uuid: PEN } }, severity: { uuid: C(sev) }, reactions: [{ reaction: { uuid: C(140238) } }], comment: 'synthetic' })).status;
type Hold = 'held' | 'slow' | 'fail';
/** every read about this patient, from now until `free()` */
async function holdReads(page: Page, uuid: string, kind: Hold, re?: RegExp) {
  const st = { on: false, held: [] as Array<() => void>, n: 0 };
  await page.route(/\/ws\//, (r) => {
    const q = r.request();
    if (!st.on || q.method() !== 'GET' || !(re ? re.test(q.url()) : q.url().includes(uuid))) return r.fallback();
    st.n++;
    if (kind === 'fail') return r.abort();
    if (kind === 'slow') { setTimeout(() => void r.fallback().catch(() => undefined), 9000); return; }
    st.held.push(() => void r.fallback().catch(() => undefined));
  });
  return { st, free: () => { st.on = false; st.held.splice(0).forEach((f) => f()); } };
}
const nav = (page: Page, p: string) => page.evaluate((u) => { history.pushState({}, '', u); dispatchEvent(new PopStateEvent('popstate', { state: {} })); }, `/openmrs/spa/agenticmrs${p}`);
async function fillMed(page: Page, q = 'Amoxicillin 500', re = /^Amoxicillin 500mg/) {
  await page.getByRole('radio', { name: 'Meds' }).click({ timeout: 45_000 });
  await page.getByRole('searchbox', { name: 'Search medicines' }).fill(q);
  await page.getByRole('radio', { name: re }).first().click();
  await page.waitForTimeout(1200);
  await page.getByLabel('Dose', { exact: true }).fill('1');
  if (!(await chosen(page, 'Unit'))) await pick(page, 'Unit', /^Tablet/);
  if (!(await chosen(page, 'Route'))) await pick(page, 'Route', /^Oral/);
  await pick(page, 'How often', /(Twice daily|BID|BD)/i);
  await pick(page, 'For how long', /^5 days$/);
  await page.waitForTimeout(500);
}
const review = async (page: Page) => { await page.getByRole('button', { name: REV }).first().click(); await page.waitForTimeout(2000); };
const rev = async (page: Page) => ({ sign: await page.getByRole('button', { name: /^(Sign order|Send for cosign)$/ }).isEnabled().catch(() => null), t: (await text(page.locator('main'))).slice(0, 600) });
const alertIn = (t: string) => /ALLERGY ALERT Amoxicillin 500mg: patient is allergic to Penicillins/i.test(t);
const active = async (p: Pt, d: RegExp) => (await orderOf(p.uuid, d)).filter((o: any) => !o.dateStopped).length;


const flatText = async (page: Page) => flat(await page.evaluate(() => document.body.innerText).catch(() => ''));
const REP = async (u: string) => (await rest('GET', u)).body;
test.describe(`VERIFY51-A more ${CFG}`, () => {
  test('K reopen while held; late answer and the next sheet', async ({ browser }) => {
    test.skip(!on('K'));
    test.setTimeout(1_800_000);
    const api = await adminApi();
    interface Kind { id: string; login: string; url: RegExp; setup: () => Promise<any>; at: (x: any) => string; open: (p: Page, x: any, second: boolean) => Promise<void>; go: RegExp; count: (x: any) => Promise<unknown> }
    const sheet = (p: Page) => p.getByRole('dialog').last();
    const po = async (u: string) => (await REP(`agenticmrs/pendingorder/${u}`))?.status;
    const words = async (p: Page, t: string) => { const a = sheet(p).locator('textarea').first(); if (await a.count()) await a.fill(t); };
    const two = async (p: any) => [await ask(p, 'Ondansetron'), await ask(p, 'Paracetamol 500mg')];
    const kinds: Kind[] = [
      { id: 'withdraw', login: F.N.login, url: /pendingorder\/[^/]+\/withdraw/, setup: async () => { const p = await pt(api); return { p, u: await two(p) }; }, at: (x) => `/cosign/${x.u[0]}`, go: /^Withdraw$/, count: (x) => po(x.u[0]),
        open: async (p, x, second) => { if (second) { await nav(p, `/cosign/${x.u[1]}`); await p.waitForTimeout(2500); } await p.getByRole('button', { name: /^Withdraw/ }).first().click({ timeout: 6000 }); await p.waitForTimeout(500); await words(p, second ? 'Zzwa SECOND' : 'Zzwa first'); } },
      { id: 'return', login: F.D.login, url: /pendingorder\/[^/]+\/return/, setup: async () => { const p = await pt(api); return { p, u: await two(p) }; }, at: (x) => `/cosign/${x.u[0]}`, go: /^Return$/, count: (x) => po(x.u[0]),
        open: async (p, x, second) => { if (second) { await nav(p, `/cosign/${x.u[1]}`); await p.waitForTimeout(2500); } await p.getByRole('button', { name: /^Return to/ }).first().click({ timeout: 6000 }); await p.waitForTimeout(500); await words(p, second ? 'Zzwa SECOND' : 'Zzwa first'); } },
      { id: 'request stop', login: F.N.login, url: /agenticmrs\/pendingorder$/, setup: async () => { const p = await pt(api); await sign(p, 'Ondansetron'); await sign(p, 'Paracetamol 500mg'); return { p }; }, at: (x) => `/patient/${x.p.uuid}/orders`, go: /^Send/, count: async (x) => ((await REP(`agenticmrs/pendingorder?patient=${x.p.uuid}&status=PENDING`))?.results ?? []).length,
        open: async (p, _x, second) => { await p.locator('li').filter({ hasText: second ? 'Paracetamol' : 'Ondansetron' }).first().getByRole('button', { name: /^Request stop/ }).click({ timeout: 6000 }); await p.waitForTimeout(1200); const s = sheet(p); await s.getByRole('radio', { name: 'Side effect' }).or(s.getByRole('button', { name: 'Side effect' })).first().click(); const c = s.getByRole('radio', { name: /Cosigner/ }); if (await c.count()) await c.first().click(); } },
      { id: 'stop order', login: F.D.login, url: /rest\/v1\/encounter(\?|$)/, setup: async () => { const p = await pt(api); await sign(p, 'Ondansetron'); await sign(p, 'Paracetamol 500mg'); return { p }; }, at: (x) => `/patient/${x.p.uuid}/orders`, go: /^Stop/, count: async (x) => (await orderOf(x.p.uuid, /./)).filter((o: any) => o.dateStopped).length,
        open: async (p, _x, second) => { await p.locator('li').filter({ hasText: second ? 'Paracetamol' : 'Ondansetron' }).first().getByRole('button', { name: /^Stop/ }).click({ timeout: 6000 }); await p.waitForTimeout(800); const s = sheet(p); const r = s.getByRole('radio', { name: 'Side effect' }).or(s.getByRole('button', { name: 'Side effect' })).first(); if (await r.count()) await r.click(); } },
      { id: 'delete allergy', login: F.D.login, url: /\/allergy\/[^/]+$/, setup: async () => { const p = await pt(api); await givePen(p); await rest('POST', `patient/${p.uuid}/allergy`, 'admin', { allergen: { allergenType: 'FOOD', codedAllergen: { uuid: C(162172) } }, severity: { uuid: C(1500) }, reactions: [{ reaction: { uuid: C(140238) } }] }); return { p }; }, at: (x) => `/patient/${x.p.uuid}/allergies`, go: /^Delete/, count: async (x) => ((await REP(`patient/${x.p.uuid}/allergy?v=custom:(uuid)`))?.results ?? []).length,
        open: async (p, _x, second) => { await p.locator('main').getByRole('button', { name: second ? /Peanuts/ : /Penicillins/ }).first().click({ timeout: 6000 }); await p.waitForTimeout(700); await sheet(p).getByRole('button', { name: /^Delete/ }).first().click({ timeout: 5000 }); await p.waitForTimeout(600); } },
      { id: 'decline consult', login: F.X.login, url: /consult\/[^/]+\/decline/, setup: async () => { const p = await pt(api); const u: string[] = []; for (const q of ['one', 'two']) { const id = crypto.randomUUID(); const r = await rest('POST', 'agenticmrs/consult', F.D.login, { uuid: id, patient: p.uuid, consultant: F.X.provider, question: `Zzwa question ${q} (synthetic)`, urgency: 'ROUTINE' }); if (r.status >= 300) throw new Error(`fixture consult ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`); reg('consultby', [F.D.login, id]); u.push(id); } return { p, u }; }, at: (x) => `/consult/${x.u[0]}`, go: /^Decline$/, count: async (x) => (await REP(`agenticmrs/consult/${x.u[0]}`))?.status,
        open: async (p, x, second) => { if (second) { await nav(p, `/consult/${x.u[1]}`); await p.waitForTimeout(2500); } await p.getByRole('button', { name: /^Decline/ }).first().click({ timeout: 6000 }); await p.waitForTimeout(500); await words(p, second ? 'Zzwa SECOND' : 'Zzwa first'); } },
    ];
    for (const k of kinds.filter((x) => !process.env.V48_FLOWS || x.id === process.env.V48_FLOWS))
      for (const fate of ['ok', 'lost', 'refuse'] as const) {
        const x = await k.setup();
        const d = await ctxUser(browser, k.login);
        const page = d.page;
        await step(page, 'K', `${k.id}, reply ${fate}: reopened = not sent again; late answer leaves the next sheet alone`, async () => {
          const o: any = { sent: 0 };
          let open: () => void = () => undefined;
          const gate = new Promise<void>((r) => { open = r; });
          await page.route(k.url, async (r) => {
            if (!['POST', 'DELETE'].includes(r.request().method())) return r.fallback();
            o.sent++;
            if (o.sent > 1) return r.fallback();
            if (fate === 'refuse') { await gate; return r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":{"message":"[Zzwa refused]"}}' }).catch(() => undefined); }
            const resp = await r.fetch(); await gate;
            if (fate === 'lost') return r.abort().catch(() => undefined);
            return r.fulfill({ response: resp }).catch(() => undefined);
          });
          await go(page, '/tasks'); await nav(page, k.at(x)); await page.waitForTimeout(4000);
          await k.open(page, x, false);
          await sheet(page).getByRole('button', { name: k.go }).last().click({ timeout: 6000 });
          await page.waitForTimeout(700);
          o.busy = (await text(sheet(page))).slice(-60);
          await sheet(page).getByRole('button', { name: /^Close/ }).first().click();
          await page.waitForTimeout(800);
          o.closed = !(await page.getByRole('dialog').count());
          // the same item once more
          o.again = await k.open(page, x, false).then(async () => { const b = sheet(page).getByRole('button', { name: k.go }).last(); if (!(await b.count())) return `no such button: ${(await text(sheet(page))).slice(0, 160)}`; if (!(await b.isEnabled())) return 'off'; await b.click({ timeout: 4000 }); await page.waitForTimeout(1200); return `tapped: ${(await flatText(page)).match(/[^.]*(still (being )?sav|still saving|not answered|already)[^.]*\./i)?.[0]?.slice(-160) ?? '(no words)'}`; }, (e) => `not offered: ${flat(String(e)).slice(0, 60)}`);
          await sh(page, `V51-reopen-${k.id.replace(/ /g, '')}-${fate}`);
          o.sentAgain = o.sent;
          for (let i = 0; i < 3 && (await page.getByRole('dialog').count()); i++) { await sheet(page).getByRole('button', { name: /^Close/ }).first().click().catch(() => undefined); await page.waitForTimeout(500); }
          await k.open(page, x, true);
          const n0 = await page.getByRole('dialog').count();
          const t0 = await text(sheet(page)); const v0 = await sheet(page).locator('textarea').first().inputValue({ timeout: 500 }).catch(() => null);
          open();
          await page.waitForTimeout(fate === 'lost' ? 5500 : 2500);
          const t1 = await text(sheet(page)); const v1 = await sheet(page).locator('textarea').first().inputValue({ timeout: 500 }).catch(() => null);
          o.next = { same: t0 === t1 && v0 === v1, n0, n1: await page.getByRole('dialog').count(), t0: t0.slice(0, 120), t1: t0 === t1 ? '' : t1.slice(0, 300) };
          o.toast = await text(page.getByTestId('toast-place')); o.left = (await text(page.getByTestId('left-save'))).slice(0, 260);
          await sh(page, `V51-next-${k.id.replace(/ /g, '')}-${fate}`);
          o.server = await k.count(x);
          const said = `${o.toast} ${o.left}`;
          return { ok: o.closed && o.sentAgain === 1 && o.next.same && o.next.n1 === n0 && said.includes(x.p.name) && (fate !== 'refuse' ? !/not saved|NOT SAVED|wasn't|was not/i.test(said) : /not/i.test(said)), detail: o };
        });
        await d.ctx.close();
      }
    await sweep(api, 'V51 K');
  });

  test('Z known allergy stays while other lists hang', async ({ browser }) => {
    test.skip(!on('Z'));
    test.setTimeout(900_000);
    const api = await adminApi();
    for (const kind of ['held', 'slow', 'fail'] as Hold[]) {
      const p = await pt(api); await givePen(p, 1500);
      const d = await ctxUser(browser, F.D.login);
      const page = d.page;
      await step(page, 'Z', `reads ${kind} after a save: summary and Review keep "Penicillins"`, async () => {
        const h = await holdReads(page, p.uuid, kind);
        await go(page, `/patient/${p.uuid}/summary`); await page.waitForTimeout(3500);
        await nav(page, `/patient/${p.uuid}/vitals`); await page.waitForTimeout(2500);
        await page.getByLabel(/^Systolic/).fill('121'); await page.getByLabel(/^Diastolic/).fill('79');
        h.st.on = true;
        await page.getByRole('button', { name: 'Save vitals' }).click();
        await page.waitForTimeout(500);
        if (!/summary/.test(page.url())) await nav(page, `/patient/${p.uuid}/summary`);
        const seen: any[] = []; const t0 = Date.now();
        while (Date.now() - t0 < 13_000) { const t = await text(page.locator('main')); const k = /Penicillins/.test(t); if (!seen.length || seen[seen.length - 1][1] !== k) seen.push([Date.now() - t0, k]); await page.waitForTimeout(150); }
        await sh(page, `V51-strip-${kind}`);
        const strip = (await text(page.locator('main'))).slice(0, 420);
        await nav(page, `/patient/${p.uuid}/orders/new`); await fillMed(page, 'Paracetamol 500', /^Paracetamol 500mg/); await review(page);
        const r = await rev(page);
        await sh(page, `V51-strip-${kind}-review`);
        h.free();
        return { ok: seen.length <= 2 && seen[seen.length - 1][1] === true && seen[0][0] < 1200 && /Penicillins/.test(r.t) && r.sign === true, detail: { seen, strip, r } };
      });
      await d.ctx.close();
    }
    await sweep(api, 'V51 Z');
  });

  test('M empty words while not current', async ({ browser }) => {
    test.skip(!on('M'));
    test.setTimeout(1_500_000);
    const api = await adminApi();
    const NONE = /\b(No (?!phone|address|contact|matter)[a-z][a-z' -]{2,50}|Nothing [a-z ]{3,40}|None\b[^.]{0,30}|[A-Z][a-z]+ not recorded|not recorded|0 (shown|notes|results|orders)|Not given yet)[^.]{0,40}\.?/g;
    const SCREENS = ['summary', 'allergies', 'problems', 'medicines', 'medicines?view=due', 'orders', 'results', 'notes', 'immunizations', 'programs', 'records', 'visits', 'vitals/history', 'appointments', 'consults', 'forms'];
    for (const kind of ['normal', 'held', 'fail'] as const) {
      const p = await pt(api);
      const d = await ctxUser(browser, F.D.login);
      const page = d.page;
      const h = kind === 'normal' ? null : await holdReads(page, p.uuid, kind);
      await go(page, `/patient/${p.uuid}/summary`); await page.waitForTimeout(2500);
      // every empty list is in the cache, as in normal use
      for (const s of SCREENS) { await nav(page, `/patient/${p.uuid}/${s}`); await page.waitForTimeout(1300); }
      if (h) {
        await nav(page, `/patient/${p.uuid}/vitals`); await page.waitForTimeout(2000);
        await page.getByLabel(/^Systolic/).fill('121'); await page.getByLabel(/^Diastolic/).fill('79');
        h.st.on = true;
        await page.getByRole('button', { name: 'Save vitals' }).click();
        await page.waitForTimeout(2500);
      }
      for (const s of SCREENS)
        await step(page, 'M', `${s}, reads ${kind}: ${h ? 'no "none" while not current' : 'no lasting Loading'}`, async () => {
          await nav(page, `/patient/${p.uuid}/${s}`);
          await page.waitForTimeout(h ? 2500 : 5000);
          const m = await text(page.locator('#amrs-main'));
          const bar = await page.locator('header').first().innerText().catch(() => '');
          const none = Array.from(m.replace(/Allergies not recorded/g, "").matchAll(NONE)).map((x) => x[0]);
          const zero = await page.locator('#amrs-main').evaluate((e) => Array.from(e.querySelectorAll('h2, h3, [role="tab"], button, span')).filter((x) => !x.children.length && x.textContent?.trim() === '0').length);
          const marked = /updating|not up to date/i.test(bar) || (await page.getByTestId('not-up-to-date').count()) > 0;
          const loading = (m.match(/Loading[^.…]*…/g) ?? []).concat((await page.locator('main [data-testid^="skeleton"], main [data-testid="section-skeleton"], main [aria-busy="true"]').count()) ? ['skeleton'] : []);
          await sh(page, `V51-empty-${kind}-${s.replace(/\W+/g, '')}`);
          return { ok: h ? !none.length && !zero : !loading.length && !marked, detail: { none, zero, marked, loading, m: m.slice(0, 700) } };
        });
      h?.free();
      await d.ctx.close();
    }
    await sweep(api, 'V51 M');
  });

  test('P the allergy chip after an allergy is added, reads hang', async ({ browser }) => {
    test.skip(!on('P'));
    test.setTimeout(900_000);
    const api = await adminApi();
    for (const kind of ['held', 'slow', 'fail'] as Hold[]) {
      const p = await pt(api); const d = await ctxUser(browser, F.D.login); const page = d.page;
      const h = await holdReads(page, p.uuid, kind);
      await go(page, `/patient/${p.uuid}/summary`); await page.waitForTimeout(2500);
      for (const s of ['medicines', 'vitals', 'orders', 'notes']) { await nav(page, `/patient/${p.uuid}/${s}`); await page.waitForTimeout(1200); }
      await nav(page, `/patient/${p.uuid}/allergies`); await page.waitForTimeout(2000);
      await page.getByRole('button', { name: /^Add allergy/ }).first().click(); await page.waitForTimeout(1200);
      const s = page.getByRole('dialog').last();
      await step(page, 'P', `Penicillins added, reads ${kind}: no screen says "not recorded"`, async () => {
        await s.getByRole('combobox').or(s.getByRole('searchbox')).or(s.locator('input[type="text"], input:not([type])')).first().fill('Penicillins'); await page.waitForTimeout(1500);
        await s.getByRole('option', { name: /^Penicillins/ }).or(s.getByRole('button', { name: /^Penicillins/ })).or(s.getByRole('radio', { name: /^Penicillins/ })).first().click({ timeout: 5000 });
        for (const n of [/^Severe/, /^(Rash|Hives)/]) { const x = s.getByRole('radio', { name: n }).or(s.getByRole('checkbox', { name: n })).or(s.getByRole('button', { name: n })).first(); if (await x.count()) await x.click({ timeout: 3000 }); }
        h.st.on = true; await s.getByRole('button', { name: /^(Save|Add)/ }).last().click(); await page.waitForTimeout(1500);
        const out: any = {}; const t0 = Date.now();
        for (const u of ['allergies', 'medicines', 'vitals', 'orders', 'notes', 'summary', 'orders/new', 'consults/new']) { await nav(page, `/patient/${p.uuid}/${u}`); await page.waitForTimeout(700); const t = await text(page.locator('#amrs-main')); out[u] = [Date.now() - t0, /Penicillins/.test(t) ? 'NAMED' : '', t.match(/.{0,20}(not recorded|No known|No allerg|Loading allerg|not up to date).{0,30}/i)?.[0] ?? '']; await sh(page, `V51-chip-${kind}-${u.replace('/', '')}`); }
        h.free(); await page.waitForTimeout(2500);
        const srv = ((await REP(`patient/${p.uuid}/allergy?v=custom:(display)`))?.results ?? []).length;
        return { ok: srv === 1 && !Object.values(out).some((v: any) => /not recorded|No known|No allerg/i.test(v[2]) && !/HR|Temp|RR/.test(v[2])), detail: { out, srv } };
      });
      await d.ctx.close();
    }
    await sweep(api, 'V51 P');
  });

  test('B phone Back on the dispense sheet', async ({ browser }) => {
    test.skip(!on('B'));
    test.setTimeout(600_000);
    const api = await adminApi(); const p = await pt(api); await sign(p, 'Ondansetron'); await sign(p, 'Paracetamol 500mg');
    for (const how of ['cold, not saving', 'from Today, not saving', 'from Today, second sheet', 'from Today, saving']) {
      const d = await ctxUser(browser, F.B.login); const page = d.page; page.setDefaultTimeout(8000);
      await step(page, 'B', `dispense sheet, ${how}: Back closes only the sheet`, async () => {
        const row = (re: RegExp) => page.locator('#amrs-main').getByRole('button', { name: new RegExp(`Open .*${re.source}.*${p.name}`) }).first();
        const n = () => page.evaluate(() => [location.pathname.split('/').slice(-1)[0] + location.search.slice(0, 8), JSON.stringify(history.state)?.slice(0, 90)]).catch(() => ['?']);
        if (/cold/.test(how)) await go(page, '/dispensing'); else { await go(page, '/'); await nav(page, '/dispensing'); }
        await page.waitForTimeout(3500); const o: any = { h0: await n() };
        await row(/Ondansetron/).click(); await page.waitForTimeout(1500); o.h1 = await n();
        if (/second/.test(how)) { await page.getByRole('dialog').last().getByRole('button', { name: /^Close/ }).first().click(); await page.waitForTimeout(700); o.h2 = await n(); await row(/Paracetamol/).click(); await page.waitForTimeout(1500); }
        if (/saving$/.test(how) && !/not/.test(how)) { await page.route(/MedicationDispense/, async (r) => { if (r.request().method() === 'GET') return r.fallback(); const x = await r.fetch(); await page.waitForTimeout(4000); await r.fulfill({ response: x }).catch(() => undefined); }); await page.getByRole('dialog').last().getByRole('button', { name: /^Dispense/ }).last().click(); await page.waitForTimeout(700); }
        o.open = await page.getByRole('dialog').count(); await page.goBack(); await page.waitForTimeout(900); o.after = await n(); o.sheets = await page.getByRole('dialog').count(); o.url = page.url().slice(-40);
        await sh(page, `V51-back-disp-${how.replace(/\W+/g, '')}`);
        return { ok: /dispensing/.test(o.url) && !o.sheets && o.open === 1, detail: o };
      });
      await d.ctx.close();
    }
    for (const [who, u] of [[F.D.login, '/'], [F.D.login, '/patients'], [F.D.login, '/ward'], [F.D.login, '/tasks'], [F.D.login, '/messages'], [F.B.login, '/dispensing'], [F.B.login, '/'], [F.D.login, `/patient/${p.uuid}/orders`]]) {
      const d = await ctxUser(browser, who); const page = d.page;
      await step(page, 'B', `menu open on ${u.replace(p.uuid, 'P')} opened cold (${who.split('-')[2]}): Back closes the menu`, async () => {
        await go(page, u); await page.waitForTimeout(2500);
        await page.locator('header').getByRole('button', { name: /menu/i }).first().click(); await page.waitForTimeout(900);
        const n0 = await page.getByRole('dialog').count(); await page.goBack(); await page.waitForTimeout(900);
        return { ok: n0 > 0 && /agenticmrs/.test(page.url()) && !(await page.getByRole('dialog').count()), detail: { n0, url: page.url().slice(-60) } };
      });
      await d.ctx.close();
    }
    await sweep(api, 'V51 B');
  });

  test('V visit diagnoses right after the note is saved', async ({ browser }) => {
    test.skip(!on('V'));
    test.setTimeout(600_000);
    const api = await adminApi();
    for (const kind of ['held', 'fail'] as Hold[]) {
      const p = await pt(api); const d = await ctxUser(browser, F.D.login); const page = d.page; const h = await holdReads(page, p.uuid, kind);
      await step(page, 'V', `note with a visit diagnosis, reads ${kind}: visits, notes and problems do not say none`, async () => {
        await go(page, `/patient/${p.uuid}/summary`); await page.waitForTimeout(2000);
        for (const u of ['visits', 'notes', 'problems']) { await nav(page, `/patient/${p.uuid}/${u}`); await page.waitForTimeout(1500); }
        await nav(page, `/patient/${p.uuid}/notes/new`); await page.waitForTimeout(3000);
        await page.getByLabel(/^Assessment/).first().fill('Zzwa visit diagnosis');
        const q = page.getByLabel(/Search diagnoses/i).first(); await q.fill('Asthma'); await page.waitForTimeout(2500);
        await page.getByRole('radio', { name: /Asthma/ }).or(page.getByRole('group', { name: 'Matching diagnoses' }).getByRole('button', { name: /Asthma/ })).first().click({ timeout: 6000 });
        h.st.on = true; await page.getByRole('button', { name: 'Save note' }).click(); await page.waitForTimeout(3000);
        const out: any = {};
        for (const u of ['visits', 'notes', 'problems', 'summary']) { await nav(page, `/patient/${p.uuid}/${u}`); await page.waitForTimeout(1800); out[u] = (await text(page.locator('#amrs-main'))).slice(0, 700); await sh(page, `V51-visitdx-${kind}-${u}`); }
        for (const [k, u] of [['dis', 'summary?open=discharge-summary'], ['vis', 'visits']]) {
          await nav(page, `/patient/${p.uuid}/${u}`); await page.waitForTimeout(2500);
          if (k === 'vis' && !(await page.getByRole('button', { name: /^Visit summary/ }).first().click({ timeout: 3000 }).then(() => true, () => false))) { out[k] = 'no button'; continue; }
          await page.waitForTimeout(1500); const s = page.getByRole('dialog').last(); const t = await text(s);
          out[k] = { dx: t.match(/Diagnoses: .{0,40}/)?.[0], print: await s.getByRole('button', { name: /^Print/ }).first().isEnabled({ timeout: 1000 }).catch(() => null), warn: t.match(/not up to date|Loading|didn.t load|still loading/gi) };
          await sh(page, `V51-printdx-${kind}-${k}`); await s.getByRole('button', { name: /^Close/ }).first().click().catch(() => undefined); await page.waitForTimeout(500);
        }
        h.free(); await page.waitForTimeout(2500); await nav(page, `/patient/${p.uuid}/visits`); await page.waitForTimeout(2500); out.after = (await text(page.locator('#amrs-main'))).slice(0, 400);
        return { ok: !/None recorded/.test(JSON.stringify([out.visits, out.dis, out.vis])) && /Asthma/.test(out.after), detail: out };
      });
      await d.ctx.close();
    }
    await sweep(api, 'V51 V');
  });

  test('H printed summaries while the lists are not current', async ({ browser }) => {
    test.skip(!on('H'));
    test.setTimeout(900_000);
    const api = await adminApi();
    for (const kind of ['held', 'fail'] as Hold[]) {
      const p = await pt(api); const d = await ctxUser(browser, F.D.login); const page = d.page; const h = await holdReads(page, p.uuid, kind);
      await step(page, 'H', `medicine just prescribed, reads ${kind}: discharge and visit summary never say "no medicines" and are not printable as such`, async () => {
        await go(page, `/patient/${p.uuid}/summary`); await page.waitForTimeout(2500);
        await nav(page, `/patient/${p.uuid}/summary?open=discharge-summary`); await page.waitForTimeout(3000);
        await page.getByRole('dialog').last().getByRole('button', { name: /^Close/ }).first().click(); await page.waitForTimeout(600);
        await nav(page, `/patient/${p.uuid}/visits`); await page.waitForTimeout(2000);
        await nav(page, `/patient/${p.uuid}/orders/new`); await fillMed(page, 'Paracetamol 500', /^Paracetamol 500mg/); await review(page);
        h.st.on = true; await page.getByRole('button', { name: /^Sign order$/ }).click(); await page.waitForTimeout(2500);
        const srv = await active(p, /Paracetamol/); const out: any = {};
        const read = async (k: string) => { const s = page.getByRole('dialog').last(); const t = await text(s); out[k] = { bad: t.match(/(No active medicines|No medicines|without medicines|None recorded)[^.]{0,60}/gi), named: /Paracetamol/.test(t), warn: t.match(/(not up to date|Loading|didn.t load|still loading)[^.]{0,50}/gi)?.slice(0, 3), print: await s.getByRole('button', { name: /^Print/ }).first().isEnabled({ timeout: 1000 }).catch(() => null), t: t.slice(0, 900) }; await sh(page, `V51-print-${kind}-${k}`); await s.getByRole('button', { name: /^Close/ }).first().click().catch(() => undefined); await page.waitForTimeout(500); };
        await nav(page, `/patient/${p.uuid}/summary?open=discharge-summary`); await page.waitForTimeout(2500); await read('discharge');
        await nav(page, `/patient/${p.uuid}/visits`); await page.waitForTimeout(1500); await page.getByRole('button', { name: /^Visit summary/ }).first().click({ timeout: 4000 }).then(() => page.waitForTimeout(2000)).then(() => read('visit'), (e) => { out.visit = { none: flat(String(e)).slice(0, 80) }; });
        await nav(page, `/patient/${p.uuid}/orders`); await page.waitForTimeout(1500); await page.getByRole('button', { name: /^For the patient/ }).first().click({ timeout: 4000 }).then(() => page.waitForTimeout(2000)).then(() => read('instructions'), (e) => { out.instructions = { none: flat(String(e)).slice(0, 80) }; });
        h.free();
        return { ok: srv === 1 && !Object.values(out).some((o: any) => o.bad?.some((b: string) => /medicines/i.test(b)) && !o.named), detail: { srv, out } };
      });
      await d.ctx.close();
    }
    await sweep(api, 'V51 H');
  });

  test('J printed summary when some reads fail', async ({ browser }) => {
    test.skip(!on('J'));
    test.setTimeout(900_000);
    const api = await adminApi();
    const p = await pt(api); await givePen(p); const d = await ctxUser(browser, F.D.login); const page = d.page;
    await go(page, `/patient/${p.uuid}/vitals`); await page.waitForTimeout(2500);
    await page.getByLabel(/^Systolic/).fill('121'); await page.getByLabel(/^Diastolic/).fill('79'); await page.getByRole('button', { name: 'Save vitals' }).click(); await page.waitForTimeout(3500);
    const h = await holdReads(page, p.uuid, 'fail', /./);
    for (const [w, re] of [['none failing', null], ['vitals and results (Observation)', /Observation|\/obs/], ['encounters', /encounter/i], ['diagnoses', /diagnos|condition/i], ['all about the patient', new RegExp(p.uuid)]] as Array<[string, RegExp | null]>)
      await step(page, 'J', `discharge summary, reads failing: ${w}: vitals 121/79 shown or said not loaded`, async () => {
        h.st.on = false; await page.unroute(/\/ws\//); let n = 0;
        if (re) await page.route(/\/ws\//, (r) => (r.request().method() === 'GET' && re.test(r.request().url()) ? (n++, r.abort()) : r.fallback()));
        await go(page, `/patient/${p.uuid}/summary?open=discharge-summary`).catch(() => undefined); await page.waitForTimeout(6000);
        const s = page.getByRole('dialog').last(); const t = await text(s); await sh(page, `V51-dsfail-${w.replace(/\W+/g, '')}`);
        const print = await s.getByRole('button', { name: /^Print/ }).first().isEnabled({ timeout: 1000 }).catch(() => null);
        const vit = t.match(/Vitals: .{0,60}/)?.[0]; const al = t.match(/Allerg.{0,80}/)?.[0];
        return { ok: !(print && /None recorded/.test(vit ?? '')), detail: { aborted: n, vit, al, res: t.match(/Results: .{0,40}/)?.[0], dx: t.match(/Diagnoses: .{0,40}/)?.[0], print, warn: t.match(/[^.]*(didn.t load|not up to date|Couldn.t)[^.]*\./g)?.slice(0, 4) } };
      });
    await d.ctx.close(); await sweep(api, 'V51 J');
  });

  test('G notes, attachment, AI draft', async ({ browser }) => {
    test.skip(!on('G'));
    test.setTimeout(1_500_000);
    const api = await adminApi();
    const conds = async (p: Pt) => ((await REP(`condition?patientUuid=${p.uuid}&includeInactive=true&v=custom:(uuid,display,condition:(coded:(display),nonCoded))`))?.results ?? []).map((c: any) => c.condition?.coded?.display ?? c.condition?.nonCoded ?? c.display);
    const encs = async (p: Pt) => ((await REP(`encounter?patient=${p.uuid}&v=custom:(uuid,encounterType:(display),obs:(display),diagnoses:(display))`))?.results ?? []);
    const DRAFT = (tag: string) => ({ source: 'llm', provider: 'claude-code', model: 'synthetic', sections: { subjective: `AI ${tag} subjective`, objective: `AI ${tag} objective`, assessment: `AI ${tag} assessment`, plan: `AI ${tag} plan` }, suggestedDiagnoses: [{ name: 'Asthma' }, { name: 'Headache' }], dropped: [] });
    /** the gateway's answer is made here and held until `free()` */
    const ai = async (page: Page) => {
      const st = { n: 0, free: () => undefined as void, tag: 'one', fail: false };
      await page.route(/chart-assist/, async (r) => { st.n++; const tag = st.tag, bad = st.fail; await new Promise<void>((z) => { st.free = () => z(); }); return bad ? r.fulfill({ status: 503, body: '{}' }).catch(() => undefined) : r.fulfill({ json: DRAFT(tag) }).catch(() => undefined); });
      return st;
    };
    const writes = (page: Page) => { const w: string[] = []; page.on('request', (r) => { if (!['GET', 'HEAD'].includes(r.method()) && /\/ws\//.test(r.url()) && !/session|safety|cdss|conceptref|appointments\/search/.test(r.url())) w.push(`${r.method()} ${r.url().split('/ws/')[1].slice(0, 60)}`); }); return w; };
    const boxes = async (page: Page) => Object.fromEntries(await Promise.all(['Subjective', 'Objective', 'Assessment', 'Plan'].map(async (k) => [k, await page.getByLabel(new RegExp(`^${k}`)).first().inputValue({ timeout: 2000 }).catch(() => null)])));
    const start = async (page: Page, p: Pt) => { await go(page, `/patient/${p.uuid}/summary`); await nav(page, `/patient/${p.uuid}/notes/new`); await page.waitForTimeout(3500); };
    const ask1 = async (page: Page, w: string) => { await page.getByLabel(/^A few words/).first().fill(w); await page.getByRole('button', { name: 'Draft with AI' }).click(); await page.waitForTimeout(500); };
    const box = (page: Page, k: string) => page.getByLabel(new RegExp(`^${k}`)).first();
    const save = (page: Page) => page.getByRole('button', { name: /^Save( note)?$/ }).last();

    for (const kind of ['note lost', 'note refused then saved', 'diagnosis lost', 'diagnosis refused'] as const) {
      const p = await pt(api); const d = await ctxUser(browser, F.D.login); const page = d.page;
      await step(page, 'G', `note with ticked diagnoses, ${kind}: each thing stored once and said truly`, async () => {
        const w = writes(page); let n = 0;
        const re = kind.startsWith('note') ? /rest\/v1\/encounter(\?|$)/ : /\/condition|\/Condition/;
        await page.route(re, async (r) => { if (r.request().method() !== 'POST') return r.fallback(); n++; if (n > 1) return r.fallback(); if (/refused/.test(kind)) return r.fulfill({ status: 500, json: { error: { message: '[Zzwa refused]' } } }); await r.fetch(); return r.abort(); });
        const a = await ai(page); await start(page, p); await ask1(page, 'cough three days'); a.free(); await page.waitForTimeout(3500);
        const before = w.slice();
        for (const x of ['Asthma', 'Headache']) await page.locator('label').filter({ hasText: x }).first().click({ timeout: 5000 });
        await box(page, 'Assessment').fill('Zzwa checked by the doctor');
        await sh(page, `V51-note-${kind.replace(/ /g, '')}-1`);
        await save(page).click(); const heard = new Set<string>(); for (let i = 0; i < 40; i++) { heard.add(await text(page.getByTestId('toast-place'))); await page.waitForTimeout(200); }
        const said1 = (await flatText(page)).match(/(Note saved|Saved|Not saved|not confirmed|not added|wasn.t saved)[^.]*\.[^.]*\./gi);
        const url1 = page.url().split('/').slice(-2).join('/');
        await sh(page, `V51-note-${kind.replace(/ /g, '')}-2`);
        if (/notes\/new/.test(page.url())) { await save(page).click({ timeout: 4000 }).catch(() => undefined); await page.waitForTimeout(6000); }
        const said2 = `${await text(page.getByTestId('toast-place'))} | ${(await flatText(page)).slice(0, 200)}`;
        const c = await conds(p); const e = await encs(p); const notes = e.filter((x: any) => JSON.stringify(x.obs).includes('Zzwa checked'));
        const wantC = kind === 'diagnosis refused' ? 1 : 2;
        return { ok: !before.length && notes.length === 1 && c.length === wantC && new Set(c).size === c.length, detail: { heard: [...heard].filter(Boolean), before, said1, url1, said2, c, notes: notes.length, w } };
      });
      await d.ctx.close();
    }
    {
      const p = await pt(api); const d = await ctxUser(browser, F.D.login); const page = d.page; const w = writes(page); const a = await ai(page);
      await step(page, 'G', 'AI draft comes while the user types: typed words stay, other boxes filled, nothing sent', async () => {
        await start(page, p); await ask1(page, 'cough'); await box(page, 'Assessment').click(); await page.keyboard.type('Zzwa my own words', { delay: 20 }); a.free();
        await page.keyboard.type(' typed on and on', { delay: 40 }); await page.waitForTimeout(1500);
        const b = await boxes(page); await sh(page, 'V51-ai-typing');
        return { ok: b.Assessment === 'Zzwa my own words typed on and on' && /^AI one/.test(b.Plan ?? '') && !w.length, detail: { b, w } };
      });
      await step(page, 'G', 'second draft (retry after a failure): typed and earlier boxes stay', async () => {
        await box(page, 'Plan').fill('Zzwa edited plan'); a.tag = 'two'; a.fail = true; await ask1(page, 'cough again'); a.free(); await page.waitForTimeout(1200);
        const f = (await flatText(page)).match(/AI (draft didn|engine is not)[^.]*\./)?.[0];
        a.fail = false; await page.getByRole('button', { name: 'Draft with AI' }).click(); await page.waitForTimeout(400); a.free(); await page.waitForTimeout(1200);
        const b = await boxes(page);
        return { ok: Boolean(f) && b.Assessment === 'Zzwa my own words typed on and on' && b.Plan === 'Zzwa edited plan' && !w.length, detail: { f, b, w } };
      });
      await step(page, 'G', 'left without Save: nothing reaches the chart', async () => {
        await page.getByRole('button', { name: 'Cancel' }).last().click(); await page.waitForTimeout(600);
        const dlg = page.getByRole('dialog').last(); const asked = await text(dlg); await dlg.getByRole('button', { name: /^(Discard|Leave|Yes)/ }).first().click({ timeout: 4000 }).catch(() => undefined); await page.waitForTimeout(1500);
        const c = await conds(p); const e = await encs(p);
        return { ok: !c.length && !e.length && !w.length, detail: { asked, c, e: e.length, w } };
      });
      await d.ctx.close();
    }
    {
      const p = await pt(api); const d = await ctxUser(browser, F.D.login); const page = d.page; const w = writes(page); const a = await ai(page);
      await step(page, 'G', 'draft answers while the note is being saved, save refused, saved again: only my words', async () => {
        let n = 0; let rel: () => void = () => undefined; const g = new Promise<void>((z) => { rel = z; });
        await page.route(/rest\/v1\/encounter(\?|$)/, async (r) => { if (r.request().method() !== 'POST' || n++) return r.fallback(); await g; return r.fulfill({ status: 500, json: { error: { message: '[Zzwa refused]' } } }); });
        await start(page, p); await ask1(page, 'cough'); await box(page, 'Assessment').fill('Zzwa only mine'); await save(page).click(); await page.waitForTimeout(700); a.free(); await page.waitForTimeout(1500);
        const during = await boxes(page); rel(); await page.waitForTimeout(6000); const after = await boxes(page); await sh(page, 'V51-ai-saving'); const said = (await flatText(page)).slice(0, 260);
        await save(page).click(); await page.waitForTimeout(4500);
        const e = await encs(p); const all = JSON.stringify(e);
        return { ok: !JSON.stringify([during, after]).includes('AI one') && all.includes('Zzwa only mine') && !all.includes('AI one') && !(await conds(p)).length && e.length === 1, detail: { during, after, said, e: e.map((x: any) => x.obs.map((o: any) => o.display)), w } };
      });
      await d.ctx.close();
    }
    for (const fate of ['lost', 'refused', 'held'] as const) {
      const p = await pt(api); const d = await ctxUser(browser, F.D.login); const page = d.page;
      await step(page, 'G', `attachment delete, reply ${fate}`, async () => {
        const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
        const count = async () => ((await REP(`attachment?patient=${p.uuid}&includeEncounterless=true&v=custom:(uuid)`))?.results ?? []).length;
        await go(page, `/patient/${p.uuid}/records`);
        await page.getByRole('button', { name: /^Add record$/ }).first().click(); const u = page.getByRole('dialog', { name: 'Add scanned record or photo' });
        await u.getByTestId('attach-file').setInputFiles({ name: 'zzwa.png', mimeType: 'image/png', buffer: png }); await u.getByLabel('Description').fill('Zzwa delete me'); await u.getByRole('button', { name: 'Upload', exact: true }).click(); await page.waitForTimeout(4000);
        const n0 = await count(); let sent = 0; let rel: () => void = () => undefined; const g = new Promise<void>((z) => { rel = z; });
        await page.route(/\/attachment\/[^/]+$/, async (r) => { if (r.request().method() !== 'DELETE') return r.fallback(); sent++; if (sent > 1) return r.fallback(); if (fate === 'refused') return r.fulfill({ status: 500, json: { error: { message: '[Zzwa refused]' } } }); const x = await r.fetch(); if (fate === 'lost') return r.abort(); await g; return r.fulfill({ response: x }).catch(() => undefined); });
        await page.locator('main').getByRole('button', { name: /^Open .*Zzwa|^Open / }).first().click(); await page.waitForTimeout(1200);
        await page.getByRole('button', { name: /^Delete record/ }).first().click(); await page.waitForTimeout(500);
        await page.getByRole('dialog').last().getByRole('button', { name: /^(Delete|Yes, delete)/ }).last().click(); await page.waitForTimeout(fate === 'held' ? 1500 : 6500);
        const said = (await flatText(page)).slice(-500); await sh(page, `V51-attdel-${fate}`);
        rel(); await page.waitForTimeout(2500);
        const end = `${await text(page.getByTestId('toast-place'))} | ${(await text(page.getByRole('dialog')))} | ${(await text(page.locator('main'))).slice(0, 260)}`;
        const n1 = await count();
        return { ok: n0 === 1 && n1 === (fate === 'refused' ? 1 : 0) && sent === 1 && (fate === 'refused' ? /not|didn|couldn|wasn/i.test(said) : !/Not (saved|deleted)/i.test(end)), detail: { n0, n1, sent, said, end } };
      });
      await d.ctx.close();
    }
    await sweep(api, 'V51 G');
  });

  test('L axe and contrast on the main screens', async ({ browser }) => {
    test.skip(!on('L'));
    test.setTimeout(1_500_000);
    const api = await adminApi(); const p = await pt(api); await givePen(p); await sign(p, 'Ondansetron'); await ask(p, 'Paracetamol 500mg');
    const { AxeBuilder } = await import('@axe-core/playwright');
    for (const theme of ['light', 'dark'])
      for (const turn of ['portrait', 'landscape']) {
        const d = await ctxUser(browser, F.D.login); const page = d.page;
        await page.addInitScript((th) => window.localStorage.setItem('agenticmrs.theme', th), theme); await page.emulateMedia({ colorScheme: theme as any });
        await page.setViewportSize(turn === 'portrait' ? { width: VP[0], height: VP[1] } : { width: VP[1], height: VP[0] });
        const U = `/patient/${p.uuid}`;
        for (const [n, u, act] of [['today', '/'], ['patients', '/patients'], ['tasks', '/tasks'], ['ward', '/ward'], ['summary', `${U}/summary`], ['orders', `${U}/orders`], ['ordernew', `${U}/orders/new`], ['allergies', `${U}/allergies`], ['due', `${U}/medicines?view=due`], ['notesnew', `${U}/notes/new`], ['vitals', `${U}/vitals`], ['stopsheet', `${U}/orders`, 'stop'], ['menu', '/', 'menu'], ['toast', `${U}/vitals`, 'toast'], ['scrolled', `${U}/summary`, 'scroll']] as string[][])
          await step(page, 'L', `${n} ${theme} ${turn}`, async () => {
            await go(page, u); await page.waitForTimeout(1200);
            if (act === 'stop') { await page.getByRole('button', { name: /^Stop/ }).first().click({ timeout: 5000 }); await page.waitForTimeout(900); }
            if (act === 'menu') { await page.locator('header').getByRole('button', { name: /menu/i }).first().click(); await page.waitForTimeout(900); }
            if (act === 'scroll') { await page.mouse.move(100, 200); await page.mouse.wheel(0, 330); await page.waitForTimeout(700); }
            if (act === 'toast') { await page.getByLabel(/^Systolic/).fill('121'); await page.getByLabel(/^Diastolic/).fill('79'); await page.getByRole('button', { name: 'Save vitals' }).click(); await page.waitForTimeout(1500); }
            const r = await new AxeBuilder({ page }).analyze();
            const bad = r.violations.filter((v: any) => ['serious', 'critical'].includes(v.impact)).map((v: any) => `${v.id}: ${v.nodes.slice(0, 3).map((x: any) => `${x.target} ${x.any?.[0]?.data?.contrastRatio ?? ''}`).join(' ; ')}`);
            const unsure = r.incomplete.filter((v: any) => v.id === 'color-contrast').flatMap((v: any) => v.nodes).length;
            const alpha = await page.evaluate(() => Array.from(new Set(Array.from(document.querySelectorAll('header, nav, [role="dialog"], [data-testid="toast-place"] *')).map((e) => getComputedStyle(e as Element).backgroundColor).filter((c) => /rgba|\/ 0|color/.test(c) && !/, 0\)|\/ 0\)/.test(c)))).slice(0, 5));
            const wide = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
            await sh(page, `V51-look-${n}-${theme}-${turn}`);
            return { ok: !bad.length && !wide, detail: { bad, unsure, alpha, wide } };
          });
        await d.ctx.close();
      }
    await sweep(api, 'V51 L');
  });

  test('C the shared cleanup voids only what this run made', async () => {
    test.skip(!on('C'));
    const api = await adminApi();
    const mine = [await pt(api), await pt(api)]; const other = await pt(api); toClean.delete(other.uuid);
    const all = (await REP(`person?q=Zzfb&v=custom:(uuid,voided)&limit=100`))?.results ?? [];
    const left = await sweep(api, 'V51 C');
    const v = async (u: string) => (await REP(`person/${u}?v=custom:(voided)`))?.voided;
    const other2 = (await REP(`person?q=Zzfb&v=custom:(uuid,voided)&limit=100`))?.results ?? [];
    const log = fs.readFileSync(path.join(RUN_OUT, 'results', 'cleanup.jsonl'), 'utf8').split('\n').filter((l) => all.some((o: any) => l.includes(o.uuid)));
    rec('C', 'own two voided, a third one with the same name and all of VERIFY50-B left alone', left === 0 && (await v(mine[0].uuid)) && (await v(mine[1].uuid)) && !(await v(other.uuid)) && !log.length, { left, bBefore: all.length, bAfter: other2.length, bInMyLog: log.length });
    const { voidPatient } = await import('./writes-lib'); await voidPatient(api, other.uuid);
  });
});
