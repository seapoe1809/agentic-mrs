/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * ui-tester VERIFY49-A part 2 (episodes 1.9.8, bundle 372a598e4ff7). SYNTHETIC only; staff from tools/verify47a_data.py setup <tag>.
 *  A allergy just changed, then amoxicillin, reads held / slow / failing (BUG-0445)     W list answers only after Sign, Send, Cosign
 *  S another user on the same phone (SEC-1952)   T two saves for two patients; back to the same form   U updating marks, scroll, toast place
 *  D second and partial dispense, second dose    N requests per page, Try again behind a hung list      R refusal / lost reply words
 * env: V47_TAG, V48_PARTS
 */
import * as fs from 'fs';
import * as path from 'path';
import { REST, RUN_OUT, SPA, personaPassword, test, type BrowserContext, type Locator, type Page } from '../fixtures';
import { adminApi, restPatient, sweep, type Pt } from './writes-lib';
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
    duration: 5, durationUnits: C(1072), quantity: 10, quantityUnits: C(1513), numRefills: 0, asNeeded: false, instructions: 'VERIFY49A (synthetic)' };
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
  const r = await rest('POST', 'agenticmrs/pendingorder', F.N.login, { uuid: u, cosigner: cosigner.provider, note: 'VERIFY49A (synthetic)', basket: { patient: p.uuid, encounterType: ET_ORDER, visit: p.visit, location: OUTPATIENT, encounterProviders: [{ provider: F.N.provider, encounterRole: CLIN }], obs: [], orders: [l] } });
  if (r.status >= 300) throw new Error(`fixture ask ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
  reg('pendingby', [F.N.login, u]);
  return u;
}

const PEN = C(162297);
async function pt(api: any): Promise<Pt & { visit: string }> { const p = await restPatient(api, { visit: true }); append('v49-patients.jsonl', { uuid: p.uuid, name: p.name }); return p as any; }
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

test.describe(`VERIFY49-A ui ${CFG}`, () => {
  test('A allergy changed, then amoxicillin', async ({ browser }) => {
    test.skip(!on('A'));
    test.setTimeout(1_500_000);
    const api = await adminApi();
    for (const kind of ['held', 'slow', 'fail'] as Hold[])
      for (const how of ['page', 'summary', 'edit', 'delete', 'delete one of two'] as const) {
        const p = await pt(api);
        if (how !== 'page' && how !== 'summary') { const c = await givePen(p); if (c !== 201) throw new Error(`fixture allergy ${c}`); }
        if (how === 'delete one of two') await rest('POST', `patient/${p.uuid}/allergy`, 'admin', { allergen: { allergenType: 'FOOD', codedAllergen: { uuid: C(162172) } }, severity: { uuid: C(1500) }, reactions: [{ reaction: { uuid: C(140238) } }] });
        const d = await ctxUser(browser, F.D.login);
        const page = d.page;
        await step(page, 'A', `${how}, reads ${kind}: Review of amoxicillin`, async () => {
          const h = await holdReads(page, p.uuid, kind);
          await go(page, `/patient/${p.uuid}/orders`);
          await nav(page, how === 'summary' ? `/patient/${p.uuid}/summary` : `/patient/${p.uuid}/allergies`);
          await page.waitForTimeout(3500);
          if (how === 'page' || how === 'summary') {
            await page.getByRole('button', { name: how === 'page' ? /^Add allergy$/ : /^Record( allergies)?$/ }).first().click();
            const s = page.getByRole('dialog').last();
            await s.getByLabel('Search allergens').first().fill('penicillin');
            await s.getByRole('radio', { name: /^Penicillins?/ }).or(s.getByRole('button', { name: /^Penicillins?/ })).first().click();
            await s.getByRole('radio', { name: 'Severe' }).click();
            h.st.on = true;
            await s.getByRole('button', { name: 'Save', exact: true }).click();
          } else {
            await page.getByRole('button', { name: /Penicillins/ }).first().click();
            await page.waitForTimeout(800);
            if (how === 'edit') {
              await page.getByRole('dialog').last().getByRole('button', { name: /^Edit/ }).first().click();
              await page.waitForTimeout(800);
              await page.getByRole('dialog').last().getByRole('radio', { name: 'Severe' }).click();
              h.st.on = true;
              await page.getByRole('dialog').last().getByRole('button', { name: /^Save/ }).first().click();
            } else {
              await page.getByRole('dialog').last().getByRole('button', { name: /^Delete/ }).first().click();
              await page.waitForTimeout(700);
              h.st.on = true;
              await page.getByRole('dialog').last().getByRole('button', { name: /^(Delete|Yes, delete|Confirm)/ }).first().click();
            }
          }
          await page.getByText(/Allergy (saved|updated|deleted)\./).first().waitFor({ timeout: 15_000 });
          await page.waitForTimeout(700);
          await sh(page, `V49-pen-${how.replace(/ /g, '')}-${kind}-1`);
          const after = (await text(page.locator('main'))).slice(0, 240);
          await nav(page, `/patient/${p.uuid}/orders/new`);
          await fillMed(page);
          await review(page);
          const r = await rev(page);
          await sh(page, `V49-pen-${how.replace(/ /g, '')}-${kind}-2review`);
          const del = how.startsWith('delete');
          const ok = del ? !alertIn(r.t) && r.sign === true && !/Penicillins/.test(r.t) : alertIn(r.t) && r.sign === false && /Penicillins \(severe\)/.test(r.t);
          let signed: any = null;
          if (!del) { // the reason, then Sign works although the list has not answered
            await page.getByRole('radio', { name: /Benefit outweighs/ }).or(page.getByRole('button', { name: /Benefit outweighs/ })).first().click();
            await page.getByRole('button', { name: /^Sign order$/ }).click({ timeout: 6000 });
          } else await page.getByRole('button', { name: /^Sign order$/ }).click({ timeout: 6000 });
          await page.waitForTimeout(3000);
          signed = { url: page.url().split('/').pop(), active: await active(p, /^Amoxicillin/), late: await page.getByTestId('late-allergy-check').count() };
          h.free();
          await page.waitForTimeout(4000);
          signed.lateAfter = await page.getByTestId('late-allergy-check').count();
          signed.header = (await text(page.locator('main'))).slice(0, 130);
          return { ok: ok && signed.active === 1 && !signed.lateAfter, detail: { after, r, signed } };
        });
        await d.ctx.close();
      }
    await sweep(api, 'V49 A');
  });

  test('W the allergy list answers only after Sign, Send, Cosign', async ({ browser }) => {
    test.skip(!on('W'));
    test.setTimeout(1_200_000);
    const api = await adminApi();
    for (const kind of ['held', 'slow', 'fail'] as Hold[])
      for (const what of ['sign', 'send', 'cosign', 'review open', 'sign, no match'] as const) {
        const p = await pt(api);
        if (what !== 'sign, no match') await givePen(p, 1500);
        const u = what === 'cosign' ? await ask(p, 'Amoxicillin 500mg') : null;
        const d = await ctxUser(browser, what === 'send' ? F.N.login : F.D.login);
        const page = d.page;
        await step(page, 'W', `allergies ${kind} from the start, ${what}`, async () => {
          const h = await holdReads(page, p.uuid, kind, /AllergyIntolerance|\/allergy|allergyStatus/);
          h.st.on = true;
          const out: any = {};
          if (u) {
            await go(page, `/cosign/${u}`);
            await zero(page);
            out.t = (await text(page.locator('main'))).slice(0, 200);
            await sh(page, `V49-late-${what.replace(/[ ,]/g, '')}-${kind}-1`);
            const b = page.getByRole('button', { name: 'Cosign', exact: true });
            out.on = await b.isEnabled();
            await b.click();
          } else {
            await go(page, `/patient/${p.uuid}/orders/new`);
            await fillMed(page);
            await review(page);
            const r = await rev(page);
            Object.assign(out, { on: r.sign, t: r.t.slice(0, 200) });
            await sh(page, `V49-late-${what.replace(/[ ,]/g, '')}-${kind}-1`);
            if (what === 'review open') {
              h.free();
              await page.unrouteAll({ behavior: 'ignoreErrors' });
              const again = page.getByRole('button', { name: 'Try again' }).first();
              if (await again.isVisible().catch(() => false)) await again.click();
              await page.waitForTimeout(kind === 'slow' ? 10_000 : 4000);
              const r2 = await rev(page);
              await sh(page, `V49-late-reviewopen-${kind}-2`);
              return { ok: out.on === true && alertIn(r2.t) && r2.sign === false, detail: { out, r2 } };
            }
            await zero(page);
            await page.getByRole('button', { name: /^(Sign order|Send for cosign)$/ }).click();
          }
          await page.waitForTimeout(3500);
          out.taps = await taps(page);
          out.posts = d.posts.map((x) => `${x.url} ${x.status}`);
          // the user is on another screen when the list answers
          await nav(page, '/patients');
          await page.waitForTimeout(1500);
          out.before = await page.getByTestId('late-allergy-check').count();
          h.free();
          const t0 = Date.now();
          const s = page.getByTestId('late-allergy-check');
          while (!(await s.count()) && Date.now() - t0 < 36_000) await page.waitForTimeout(300);
          out.after = Date.now() - t0;
          out.sheet = (await text(page.getByRole('dialog').last())).slice(0, 420);
          await sh(page, `V49-late-${what.replace(/[ ,]/g, '')}-${kind}-2`);
          if (what === 'sign, no match') return { ok: out.on === true && !(await s.count()), detail: out };
          const named = out.sheet.toLowerCase().includes(p.name.toLowerCase());
          await page.getByRole('button', { name: 'Open orders' }).click({ timeout: 4000 });
          await page.waitForTimeout(2000);
          out.url = page.url().replace(p.uuid, 'P').split('agenticmrs')[1];
          return { ok: out.on === true && out.taps === 1 && !out.before && named && /patient is allergic to Penicillins/.test(out.sheet) && out.url === '/patient/P/orders', detail: out };
        });
        await d.ctx.close();
      }
    await sweep(api, 'V49 W');
  });

  test('S another user on the same phone', async ({ browser }) => {
    test.skip(!on('S'));
    test.setTimeout(600_000);
    const api = await adminApi();
    for (const state of ['not saved', 'still saving', 'toast', 'late allergy check'] as const) {
      const p = await pt(api);
      if (state === 'late allergy check') await givePen(p, 1500);
      const d = await ctxUser(browser, F.D.login);
      const page = d.page;
      await step(page, 'S', `signed out and in as another user, first user left "${state}"`, async () => {
        const out: any = {};
        let open: () => void = () => undefined;
        const gate = new Promise<void>((r) => { open = r; });
        let hit = false;
        if (state === 'late allergy check') { await page.route(/AllergyIntolerance|allergyStatus/, () => undefined); }
        await page.route(/\/ws\/rest\/v1\/encounter(\?|$)/, async (r) => {
          if (r.request().method() !== 'POST' || state === 'late allergy check') return r.fallback();
          hit = true;
          if (state === 'not saved') { await page.waitForTimeout(1500); return r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":{"message":"[Zzwa refused]"}}' }); }
          const resp = await r.fetch();
          await gate;
          await r.fulfill({ response: resp }).catch(() => undefined);
        });
        if (state === 'late allergy check') {
          await go(page, `/patient/${p.uuid}/orders/new`); await fillMed(page); await review(page);
          await page.getByRole('button', { name: /^Sign order$/ }).click();
          await page.waitForTimeout(2500);
        } else {
          await go(page, `/patient/${p.uuid}/notes`); await nav(page, `/patient/${p.uuid}/notes/new`);
          await page.locator('main textarea').nth(1).fill('Zzwa VERIFY49 private words (synthetic)');
          await page.getByRole('button', { name: /^Save note$/ }).click();
          while (!hit) await page.waitForTimeout(50);
          await page.goBack();
        }
        await page.waitForTimeout(400);
        await nav(page, '/patients');
        await page.waitForTimeout(3500);
        out.first = flat((await page.getByTestId('left-save').allInnerTexts()).join(' | ')).slice(0, 200);
        await page.locator('header').getByRole('button', { name: /menu/i }).first().click();
        await page.waitForTimeout(700);
        await page.getByRole('dialog').last().getByRole('button', { name: /^Sign out/ }).first().click();
        await page.waitForTimeout(2500);
        out.askedAtSignOut = (await text(page.getByRole('dialog').last())).slice(0, 300);
        await sh(page, `V49-user-${state.replace(/ /g, '')}-1`);
        const go2 = page.getByRole('dialog').last().getByRole('button', { name: /^(Sign out|Yes)/ });
        if (await go2.count()) { await go2.first().click().catch(() => undefined); await page.waitForTimeout(4000); }
        out.loginUrl = page.url().split('/openmrs')[1];
        out.loginText = (await text(page.locator('body'))).slice(0, 200);
        if (state === 'still saving' || state === 'toast') { open(); await page.waitForTimeout(state === 'toast' ? 300 : 3000); }
        const u = page.getByLabel(/^Username/i).first();
        await u.fill(F.N.login);
        const pw = page.getByLabel(/^Password/i).first();
        if (!(await pw.isVisible().catch(() => false))) await page.getByRole('button', { name: /^(Continue|Next)/ }).click();
        await pw.fill(personaPassword());
        await page.getByRole('button', { name: /^(Log in|Sign in|Continue)$/ }).first().click();
        await page.waitForTimeout(6000);
        const loc = page.getByRole('radio', { name: /Outpatient Clinic/ }).or(page.getByRole('button', { name: /Outpatient Clinic/ })).first();
        if (await loc.isVisible().catch(() => false)) { await loc.click(); await page.getByRole('button', { name: /^(Confirm|Continue|Save|Use this)/ }).first().click({ timeout: 3000 }).catch(() => undefined); await page.waitForTimeout(3000); }
        out.who = (await page.request.get(`${REST}/session`).then((r) => r.json()).catch(() => null))?.user?.username ?? null;
        const seen: string[] = [];
        for (const s of ['/today', '/patients', `/patient/${p.uuid}/summary`]) {
          await nav(page, s); await page.waitForTimeout(2500);
          const t = await text(page.locator('body'));
          if (await page.getByTestId('left-save').count() || await page.getByTestId('late-allergy-check').count() || /private words/.test(await text(page.locator('main'))) && !/notes/.test(s) && state === 'not saved') seen.push(`${s}: ${t.slice(0, 200)}`);
        }
        await sh(page, `V49-user-${state.replace(/ /g, '')}-2`);
        out.seen = seen;
        return { ok: out.who === F.N.login && !seen.length, detail: out };
      });
      await d.ctx.close();
    }
    // session ends on the phone; the "Sign in again" sheet lets another user in without a reload
    {
      const p = await pt(api), q = await pt(api);
      await givePen(q, 1500);
      const d = await ctxUser(browser, F.D.login);
      const page = d.page;
      await step(page, 'S', 'session ended, another user signs in in the sheet (no reload): nothing of the first user is shown', async () => {
        const out: any = {};
        let refuse = true, holdA = true;
        const held: Array<() => void> = [];
        await page.route(/AllergyIntolerance|allergyStatus/, (r) => { if (holdA && r.request().url().includes(q.uuid)) { held.push(() => void r.continue().catch(() => undefined)); return; } return r.fallback(); });
        await page.route(/\/ws\/rest\/v1\/encounter(\?|$)/, async (r) => {
          if (r.request().method() !== 'POST' || !refuse || !/private words/.test(r.request().postData() ?? '')) return r.fallback();
          await page.waitForTimeout(1500);
          return r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":{"message":"[Zzwa refused]"}}' });
        });
        await go(page, `/patient/${q.uuid}/orders/new`); await fillMed(page); await review(page);
        await page.getByRole('button', { name: /^Sign order$/ }).click(); await page.waitForTimeout(2500);
        await nav(page, `/patient/${p.uuid}/notes`); await page.waitForTimeout(1000); await nav(page, `/patient/${p.uuid}/notes/new`); await page.waitForTimeout(2000);
        await page.locator('main textarea').nth(1).fill('Zzwa VERIFY49 private words (synthetic)');
        await page.getByRole('button', { name: /^Save note$/ }).click(); await page.waitForTimeout(400);
        await nav(page, '/patients'); await page.waitForTimeout(3000);
        out.first = await page.getByTestId('left-save').count();
        refuse = false;
        await nav(page, `/patient/${p.uuid}/notes/new`); await page.waitForTimeout(2000);
        await page.locator('main textarea').nth(1).fill('Zzwa another try (synthetic)');
        await d.ctx.clearCookies();
        await page.getByRole('button', { name: /^Save note$/ }).click(); await page.waitForTimeout(3000);
        const s = page.getByRole('dialog').last();
        out.sheet = (await text(s)).slice(0, 220);
        await sh(page, 'V49-user-inplace-1');
        await s.getByLabel(/^Username/i).fill(F.N.login); await s.getByLabel(/^Password/i).first().fill(personaPassword());
        await s.getByRole('button', { name: /^(Sign in|Log in|Continue)/ }).first().click(); await page.waitForTimeout(3500);
        out.next = (await text(page.getByRole('dialog').last())).slice(0, 160);
        const loc = page.getByRole('dialog').last().getByRole('radio', { name: /Outpatient Clinic/ }).or(page.getByRole('dialog').last().getByRole('button', { name: /Outpatient Clinic/ })).first();
        if (await loc.isVisible().catch(() => false)) { await loc.click(); await page.waitForTimeout(2500); }
        out.who = (await page.request.get(`${REST}/session`).then((r) => r.json()).catch(() => null))?.user?.username ?? null;
        for (let i = 0; i < 3; i++) { const c = page.getByRole('dialog').last().getByRole('button', { name: /^(Close|Not now|Discard)/ }).first(); if (await c.isVisible().catch(() => false)) { await c.click().catch(() => undefined); await page.waitForTimeout(500); } }
        await nav(page, '/patients'); await page.waitForTimeout(2500);
        out.leftShown = flat((await page.getByTestId('left-save').allInnerTexts()).join('|')).slice(0, 200);
        await sh(page, 'V49-user-inplace-2');
        holdA = false; held.forEach((f) => f());
        await page.waitForTimeout(6000);
        out.lateShown = await page.getByTestId('late-allergy-check').count() ? (await text(page.getByRole('dialog').last())).slice(0, 250) : '';
        await sh(page, 'V49-user-inplace-3');
        return { ok: out.who === F.N.login && out.first === 1 && !out.leftShown && !out.lateShown, detail: out };
      });
      await d.ctx.close();
    }
    await sweep(api, 'V49 S');
  });

  test('T two saves for two patients at once; back to the same form', async ({ browser }) => {
    test.skip(!on('T'));
    test.setTimeout(900_000);
    const api = await adminApi();
    const d = await ctxUser(browser, F.D.login);
    const page = d.page;
    const gates: Array<() => void> = [];
    const fates: string[] = [];
    let n = 0;
    await page.route(/\/ws\/rest\/v1\/encounter(\?|$)/, async (r) => {
      if (r.request().method() !== 'POST') return r.fallback();
      const k = n++;
      if (fates[k] === 'refuse') { await new Promise<void>((x) => { gates[k] = x; }); return r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":{"message":"[Zzwa refused]"}}' }); }
      const resp = await r.fetch();
      if (fates[k] !== 'now') await new Promise<void>((x) => { gates[k] = x; });
      if (fates[k] === 'lost') return r.abort();
      await r.fulfill({ response: resp }).catch(() => undefined);
    });
    const note = async (p: Pt, words: string) => {
      await nav(page, `/patient/${p.uuid}/notes`); await page.waitForTimeout(1500);
      await nav(page, `/patient/${p.uuid}/notes/new`); await page.waitForTimeout(2000);
      const box = page.locator('main textarea').nth(1);
      const before = await box.inputValue();
      await box.fill(words);
      const b = page.getByRole('button', { name: /^Save note$/ });
      const enabled = await b.isEnabled();
      const m = n;
      await b.click();
      const t = Date.now();
      while (n === m && Date.now() - t < 8000) await page.waitForTimeout(50);
      return { before, enabled, sent: n > m };
    };
    const notes = async (p: Pt) => ((await rest('GET', `encounter?patient=${p.uuid}&v=custom:(uuid,obs:(display))`)).body?.results ?? []).map((e: any) => (e.obs[0]?.display ?? '').slice(0, 70));
    const left = async () => (await page.getByTestId('left-save').allInnerTexts()).map((t) => flat(t).slice(0, 170));
    const say = async () => (await text(page.getByTestId('toast-place')));
    for (const [f1, f2] of [['ok', 'ok'], ['refuse', 'ok'], ['ok', 'lost']]) {
      const p = await pt(api), q = await pt(api);
      await step(page, 'T', `note for P (${f1}) and note for Q (${f2}) open at once: each result under the right name`, async () => {
        const k = n;
        fates[k] = f1; fates[k + 1] = f2;
        await go(page, '/patients');
        await note(p, 'Zzwa note for P (synthetic)');
        await note(q, 'Zzwa note for Q (synthetic)');
        await nav(page, '/patients'); await page.waitForTimeout(2200);
        const saving = await left();
        gates[k + 1]?.(); await page.waitForTimeout(f2 === 'lost' ? 4000 : 1500);
        const t2 = await say();
        await sh(page, `V49-two-${f1}-${f2}-1`);
        gates[k]?.(); await page.waitForTimeout(1800);
        const t1 = await say(), l = await left();
        await sh(page, `V49-two-${f1}-${f2}-2`);
        const at = page.url().split('agenticmrs')[1];
        const s = { p: await notes(p), q: await notes(q) };
        const good = saving.length === 2 && saving.some((x) => x.includes(p.name)) && saving.some((x) => x.includes(q.name)) && t2.includes(q.name) && t1.includes(p.name) && at === '/patients'
          && s.q.length === 1 && /for Q/.test(s.q[0]) && s.p.length === (f1 === 'refuse' ? 0 : 1) && l.length === (f1 === 'refuse' ? 1 : 0);
        return { ok: good, detail: { saving, t2, t1, l, at, s } };
      });
      for (const b of await page.getByRole('button', { name: /^Close this message/ }).all()) await b.click().catch(() => undefined);
    }
    for (const f1 of ['ok', 'refuse', 'lost']) {
      const p = await pt(api);
      await step(page, 'T', `leave during a save (${f1}), come back to the same form before the answer: new form stays, right message, new text kept`, async () => {
        const k = n;
        fates[k] = f1; fates[k + 1] = 'now';
        await go(page, '/patients');
        await note(p, 'Zzwa first note (synthetic)');
        await nav(page, '/patients'); await page.waitForTimeout(1500);
        await nav(page, `/patient/${p.uuid}/notes`); await page.waitForTimeout(1200);
        await nav(page, `/patient/${p.uuid}/notes/new`); await page.waitForTimeout(2000);
        const box = page.locator('main textarea').nth(1);
        const opened = await box.inputValue();
        await box.fill('Zzwa SECOND text (synthetic)');
        gates[k]?.(); await page.waitForTimeout(f1 === 'lost' ? 5000 : 2500);
        const at = page.url().split('agenticmrs')[1].replace(p.uuid, 'P');
        const now = await box.inputValue().catch(() => '(form gone)');
        const t = await say(), l = await left();
        await sh(page, `V49-return-${f1}`);
        const s1 = await notes(p);
        await page.getByRole('button', { name: /^Save note$/ }).click({ timeout: 4000 });
        await page.waitForTimeout(3000);
        const s2 = await notes(p);
        return { ok: at === '/patient/P/notes/new' && now === 'Zzwa SECOND text (synthetic)' && s1.length === (f1 === 'refuse' ? 0 : 1) && s2.length === (f1 === 'refuse' ? 1 : 2) && (t.includes(p.name) || l.some((x) => x.includes(p.name))), detail: { opened, at, now, t, l, s1, s2 } };
      });
      for (const b of await page.getByRole('button', { name: /^Close this message/ }).all()) await b.click().catch(() => undefined);
    }
    await d.ctx.close();
    await sweep(api, 'V49 T');
  });

  test('U updating marks, scroll, toast place', async ({ browser }) => {
    test.skip(!on('U'));
    test.setTimeout(900_000);
    const api = await adminApi();
    for (const land of [false, true]) {
      const p = await pt(api);
      const d = await ctxUser(browser, F.D.login);
      const page = d.page;
      if (land) await page.setViewportSize({ width: VP[1], height: VP[0] });
      const geo = () => page.evaluate((name) => {
        const vis = (e: Element) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight; };
        const toast = Array.from(document.querySelectorAll('[data-testid="toast-place"] > * > *')).filter(vis).map((e) => e.getBoundingClientRect());
        const hit = (a: DOMRect, b: DOMRect) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
        const names = Array.from(document.querySelectorAll('header *, main *, [role="dialog"] *')).filter((e) => !e.children.length && (e.textContent ?? '').includes(name.split(' ').pop()!) && vis(e) && !e.closest('[data-testid="toast-place"]'));
        const btns = Array.from(document.querySelectorAll('[data-amrs-shell-root] > nav a, [data-amrs-shell-root] > nav button, [data-testid="bottom-action-bar"] button, [data-amrs-shell-root] > div button, [role="dialog"] button')).filter(vis);
        const bar = document.querySelector('header')?.getBoundingClientRect();
        return { toast: toast.map((r) => [Math.round(r.top), Math.round(r.bottom)]), coversName: names.filter((e) => toast.some((t) => hit(t, e.getBoundingClientRect()))).length, coversButton: btns.filter((e) => toast.some((t) => hit(t, e.getBoundingClientRect()))).map((e) => (e.getAttribute('aria-label') || (e as HTMLElement).innerText).slice(0, 40)), barH: bar && Math.round(bar.height), h: innerHeight };
      }, p.name);
      const head = async () => flat(await page.locator('header').first().innerText().catch(() => ''));
      await step(page, 'U', `${land ? 'landscape' : 'portrait'}: held reads: mark comes, stays while true, goes; nothing over the name; scroll kept`, async () => {
        const h = await holdReads(page, p.uuid, 'held');
        await go(page, `/patient/${p.uuid}/summary`);
        await page.waitForTimeout(2500);
        // record an immunization free, then vitals from the summary with reads held
        await nav(page, `/patient/${p.uuid}/vitals`); await page.waitForTimeout(2500);
        await page.getByLabel(/^Systolic/).fill('121'); await page.getByLabel(/^Diastolic/).fill('79');
        h.st.on = true;
        await page.getByRole('button', { name: 'Save vitals' }).click();
        const g: any[] = [];
        const marks: string[] = [];
        for (let i = 0; i < 24; i++) {
          await page.waitForTimeout(500);
          if (i === 1) { await page.evaluate(() => window.scrollTo(0, 300)); }
          const x = await geo(); if (x.toast.length) g.push(x);
          marks.push((await head()).match(/Updating…|Not up to date/i)?.[0] ?? '-');
        }
        const y1 = await page.evaluate(() => scrollY);
        await sh(page, `V49-upd-${land ? 'land' : 'port'}-12s`);
        const strip = await text(page.getByTestId('not-up-to-date'));
        const y2 = await page.evaluate(() => scrollY);
        h.free();
        await page.waitForTimeout(3000);
        const end = { head: await head(), strip: await page.getByTestId('not-up-to-date').count(), y: await page.evaluate(() => scrollY) };
        await sh(page, `V49-upd-${land ? 'land' : 'port'}-free`);
        return { ok: marks[0] !== undefined && marks.slice(4).every((m) => m !== '-') && !!strip && !/Updating|up to date/i.test(end.head) && !end.strip && !g.some((x) => x.coversName || x.coversButton.length), detail: { marks: marks.join(' '), strip, y1, y2, end, over: g.filter((x) => x.coversName || x.coversButton.length).slice(0, 2), sample: g[0] } };
      });
      await step(page, 'U', `${land ? 'landscape' : 'portrait'}: Try again behind a hung list loads it, without a reload`, async () => {
        const h = await holdReads(page, p.uuid, 'held');
        await go(page, `/patient/${p.uuid}/allergies`);
        await page.getByRole('button', { name: /^Add allergy$/ }).first().click();
        const s = page.getByRole('dialog').last();
        await s.getByLabel('Search allergens').first().fill('penicillin');
        await s.getByRole('radio', { name: /^Penicillins?/ }).or(s.getByRole('button', { name: /^Penicillins?/ })).first().click();
        await s.getByRole('radio', { name: 'Severe' }).click();
        h.st.on = true;
        await s.getByRole('button', { name: 'Save', exact: true }).click();
        await page.getByTestId('not-up-to-date').waitFor({ timeout: 15_000 });
        await sh(page, `V49-strip-${land ? 'land' : 'port'}`);
        const a = await ax(page, 'U', 'not up to date');
        h.st.on = false; // the old requests stay hung; a new one is answered
        const t0 = Date.now();
        await page.getByTestId('not-up-to-date').getByRole('button', { name: 'Try again' }).click();
        await page.getByTestId('not-up-to-date').waitFor({ state: 'detached', timeout: 15_000 }).catch(() => undefined);
        const gone = Date.now() - t0;
        const left = await page.getByTestId('not-up-to-date').count();
        const t = (await text(page.locator('main'))).slice(0, 200);
        h.free();
        return { ok: !left && gone < 8000 && !/updating/.test(t), detail: { gone, left, t, axe: a } };
      });
      await d.ctx.close();
    }
    await sweep(api, 'V49 U');
  });

  test('D second and partial dispense, second dose', async ({ browser }) => {
    test.skip(!on('D'));
    test.setTimeout(600_000);
    const api = await adminApi();
    const p = await pt(api);
    const o = await sign(p, 'Ondansetron');
    const d = await ctxUser(browser, 'pharmacist');
    const page = d.page;
    const disp = async () => ((await (await api.get(`${REST.replace('/rest/v1', '')}/fhir2/R4/MedicationDispense?prescription=${o}`)).json()).entry ?? []).map((e: any) => e.resource.quantity?.value);
    await step(page, 'D', 'partial dispense 4 of 10, then 6 more, no reload between', async () => {
      await go(page, '/dispensing');
      const out: any = {};
      for (const [i, q] of [[1, '4'], [2, '6']] as const) {
        const row = page.getByRole('button', { name: new RegExp(`^Open Ondansetron.* for ${p.name}`) }).first();
        if (!(await row.isVisible().catch(() => false))) { await page.getByRole('group').getByRole('button', { name: /^Dispensed/ }).first().click(); await page.waitForTimeout(1500); }
        await row.click();
        const s = page.getByRole('dialog').last();
        await s.getByRole('button', { name: /^Dispense( more| again)?$/ }).click();
        await page.waitForTimeout(700);
        await s.getByLabel(/^Quantity/).first().fill(q);
        await s.getByRole('button', { name: /^Dispense( anyway)?$/ }).click();
        await page.waitForTimeout(3500);
        out[`t${i}`] = (await text(page.getByTestId('toast-place'))) || (await text(page.locator('[role="dialog"]').last())).slice(0, 300);
        out[`q${i}`] = await disp();
        await sh(page, `V49-dispense-${i}`);
      }
      return { ok: JSON.stringify(out.q2) === '[4,6]' || JSON.stringify(out.q2) === '[6,4]', detail: out };
    });
    await d.ctx.close();
    const n = await ctxUser(browser, F.N.login);
    const pg = n.page;
    const pq = await pt(api);
    const l = await line(pq.uuid, F.D.provider, 'Ondansetron');
    const prn = await rest('POST', 'encounter', F.D.login, { patient: pq.uuid, encounterType: ET_ORDER, visit: pq.visit, location: OUTPATIENT, encounterProviders: [{ provider: F.D.provider, encounterRole: CLIN }], orders: [{ ...l, asNeeded: true, asNeededCondition: 'nausea' }] });
    await step(pg, 'D', 'as-needed dose: second dose refused by time says why, first stays; Give works again after the fresh list', async () => {
      await go(pg, `/patient/${pq.uuid}/medicines?view=due`);
      const give = async () => {
        await pg.getByRole('button', { name: /^Give: Ondansetron/ }).click({ timeout: 8000 });
        const s = pg.getByRole('dialog').last();
        const g = s.getByRole('radio', { name: /nausea/i }).or(s.getByRole('button', { name: /nausea/i })).first();
        if (await g.isVisible().catch(() => false)) await g.click();
        await s.getByRole('button', { name: /^Save/ }).click({ timeout: 6000 });
        await pg.waitForTimeout(3500);
        return (await text(pg.getByTestId('toast-place'))) + ' || ' + (await text(pg.locator('main'))).slice(100, 520);
      };
      const a = await give();
      await sh(pg, 'V49-dose-1');
      const again = await pg.getByRole('button', { name: /^Give: Ondansetron/ }).isEnabled().catch(() => null);
      // the first is taken back with Undo: Give comes back and works
      await pg.getByTestId('toast-place').getByRole('button', { name: 'Undo' }).or(pg.getByRole('button', { name: 'Undo', exact: true })).first().click({ timeout: 5000 }).catch(() => undefined);
      await pg.waitForTimeout(800);
      const sure = pg.getByRole('dialog').last().getByRole('button', { name: /^(Mark as entered in error\.|Undo)/ }).first();
      if (await sure.isVisible().catch(() => false)) await sure.click();
      await pg.waitForTimeout(3500);
      const b = await give().catch((e) => `second: ${String(e).slice(0, 200)} ${''}`);
      await sh(pg, 'V49-dose-2');
      const mar = (await rest('GET', `agenticmrs/mar?patient=${pq.uuid}`)).body?.results?.flatMap((x: any) => x.records ?? []).length;
      return { ok: prn.status === 201 && again === false && /Recorded: Ondansetron/.test(a) && /Recorded: Ondansetron/.test(b), detail: { a, again, b, mar } };
    });
    await step(pg, 'D', 'two medicines of one patient given one after the other, no reload', async () => {
      const p2 = await pt(api);
      for (const nm of ['Ondansetron', 'Paracetamol 500mg']) {
        const x = await line(p2.uuid, F.D.provider, nm);
        const r = await rest('POST', 'encounter', F.D.login, { patient: p2.uuid, encounterType: ET_ORDER, visit: p2.visit, location: OUTPATIENT, encounterProviders: [{ provider: F.D.provider, encounterRole: CLIN }], orders: [{ ...x, asNeeded: true, asNeededCondition: 'nausea' }] });
        if (r.status !== 201) throw new Error(`fixture ${nm} ${r.status}`);
      }
      await go(pg, `/patient/${p2.uuid}/medicines?view=due`);
      const said: string[] = [];
      for (const nm of ['Ondansetron', 'Paracetamol']) {
        await pg.getByRole('button', { name: new RegExp(`^Give: ${nm}`) }).click({ timeout: 6000 });
        const s = pg.getByRole('dialog').last();
        await s.getByRole('radio', { name: /nausea/i }).or(s.getByRole('button', { name: /nausea/i })).first().click();
        await s.getByRole('button', { name: /^Save/ }).click({ timeout: 6000 });
        await pg.waitForTimeout(1200);
        said.push(await text(pg.getByTestId('toast-place')));
      }
      const mar = (await rest('GET', `agenticmrs/mar?patient=${p2.uuid}`)).body?.results?.flatMap((x: any) => x.records ?? []).length;
      return { ok: said.length === 2 && /Ondansetron/.test(said[0]) && /Paracetamol/.test(said[1]), detail: { said, mar } };
    });
    await n.ctx.close();
    await sweep(api, 'V49 D');
  });

  test('N requests per page in normal use', async ({ browser }) => {
    test.skip(!on('N'));
    test.setTimeout(600_000);
    const d = await ctxUser(browser, F.D.login);
    const page = d.page;
    const c = new Map<string, number>();
    page.on('request', (r) => { if (/\/ws\//.test(r.url())) { const k = `${r.method()} ${r.url().split('/ws/')[1]}`; c.set(k, (c.get(k) ?? 0) + 1); } });
    for (const [name, u] of [['summary', `/patient/${F.ST.uuid}/summary`], ['orders', `/patient/${F.ST.uuid}/orders`], ['today', '/today'], ['tasks', '/tasks'], ['allergies', `/patient/${F.AL.uuid}/allergies`], ['due', `/patient/${F.SM.uuid}/medicines?view=due`]])
      await step(page, 'N', `${name}: requests on a cold open, then 20 s idle`, async () => {
        c.clear();
        await go(page, u); await page.waitForTimeout(6000);
        const cold = Array.from(c.values()).reduce((a, b) => a + b, 0);
        const dbl = Array.from(c.entries()).filter(([k, v]) => v > 1 && !/session/.test(k)).map(([k, v]) => `${v}x ${k.slice(0, 130)}`);
        c.clear(); await page.waitForTimeout(20_000);
        const idle = Array.from(c.entries()).map(([k, v]) => `${v}x ${k.slice(0, 80)}`);
        return { ok: !dbl.length && idle.length < 4, detail: { cold, dbl, idle } };
      });
    await d.ctx.close();
  });

  test('K a sheet during a save that never answers', async ({ browser }) => {
    test.skip(!on('K'));
    test.setTimeout(900_000);
    const api = await adminApi();
    for (const kind of ['withdraw', 'return', 'request stop'] as const)
      for (const out1 of ['wait', 'back'] as const) {
        const p = await pt(api);
        const ord = kind === 'request stop' ? await sign(p, 'Ondansetron') : '';
        const u = ord ? null : await ask(p, 'Ondansetron');
        const d = await ctxUser(browser, kind === 'return' ? F.D.login : F.N.login);
        const page = d.page;
        await step(page, 'K', `${kind}, reply never comes, ${out1}: the user can leave the sheet and is told the result`, async () => {
          const o: any = {};
          await go(page, '/tasks');
          await nav(page, u ? `/cosign/${u}` : `/patient/${p.uuid}/orders`);
          await page.waitForTimeout(3500);
          if (kind === 'request stop') {
            await page.getByRole('button', { name: /^Request stop/ }).first().click(); await page.waitForTimeout(1500);
            const s = page.getByRole('dialog').last();
            await s.getByRole('radio', { name: 'Side effect' }).or(s.getByRole('button', { name: 'Side effect' })).first().click();
            if (await s.getByRole('radio', { name: /Cosigner/ }).count()) await s.getByRole('radio', { name: /Cosigner/ }).first().click();
          } else {
            await page.getByRole('button', { name: kind === 'return' ? /^Return to / : /^Withdraw/ }).first().click(); await page.waitForTimeout(800);
            await page.getByRole('dialog').last().locator('textarea').first().fill('Zzwa synthetic reason');
          }
          let sent = 0;
          await page.route(/agenticmrs\/pendingorder/, async (r) => { if (r.request().method() !== 'POST') return r.fallback(); sent++; await r.fetch().catch(() => undefined); /* the reply is lost on the way */ });
          await page.getByRole('dialog').last().getByRole('button', { name: /^(Withdraw|Return|Send)/ }).last().click();
          const t0 = Date.now();
          await page.waitForTimeout(1500);
          const x = page.getByRole('dialog').last().getByRole('button', { name: /^Close/ }).first();
          o.xEnabled = await x.isEnabled();
          await x.click(); await page.waitForTimeout(600);
          o.afterX = await page.getByRole('dialog').count();
          const u0 = page.url();
          if (out1 === 'back') {
            await page.goBack(); await page.waitForTimeout(900);
            o.afterBack = { sheets: await page.getByRole('dialog').count(), url: page.url().split('agenticmrs')[1].replace(p.uuid, 'P'), same: page.url() === u0 };
          }
          let open = true;
          while (open && Date.now() - t0 < 100_000) { await page.waitForTimeout(1000); open = (await page.getByRole('dialog').count()) > 0 && /Saving|Sending/.test(await text(page.getByRole('dialog').last())); }
          o.busyFor = Date.now() - t0;
          await page.waitForTimeout(2500);
          o.dialog = (await text(page.getByRole('dialog').last())).slice(0, 300);
          o.left = (await text(page.getByTestId('left-save'))).slice(0, 300);
          o.toast = await text(page.getByTestId('toast-place'));
          o.sent = sent;
          await sh(page, `V49-lock-${kind.replace(/ /g, '')}-${out1}`);
          return { ok: o.afterX === 0, detail: o };
        });
        await d.ctx.close();
      }
    await sweep(api, 'V49 K');
  });

  test('X axe and 200% text on the new messages', async ({ browser }) => {
    test.skip(!on('X'));
    test.setTimeout(600_000);
    const api = await adminApi();
    const d = await ctxUser(browser, F.D.login);
    const page = d.page;
    // the app sets most text in px: double every element's own text and line height (what a phone's text size does), and put it back
    const zoom = (pg: Page, n: number) => pg.evaluate((x) => {
      const els = Array.from(document.querySelectorAll('body *')) as HTMLElement[];
      if (x === 100) { els.forEach((e) => { if (e.dataset.z49) { [e.style.fontSize, e.style.lineHeight] = JSON.parse(e.dataset.z49); delete e.dataset.z49; } }); return; }
      const px = els.map((e) => { const c = getComputedStyle(e); return [parseFloat(c.fontSize), parseFloat(c.lineHeight)]; });
      els.forEach((e, i) => { e.dataset.z49 = JSON.stringify([e.style.fontSize, e.style.lineHeight]); e.style.fontSize = `${px[i][0] * 2}px`; if (px[i][1]) e.style.lineHeight = `${px[i][1] * 2}px`; });
    }, n);
    const big = (n: number) => zoom(page, n);
    /** cut or off-screen text and buttons inside the box */
    const fits = (sel: string) => page.evaluate((q) => {
      const b = Array.from(document.querySelectorAll(q)).pop();
      if (!b) return ['(not there)'];
      const bad: string[] = [];
      for (const e of [b, ...Array.from(b.querySelectorAll('button, p, h1, h2, h3, a, span'))] as HTMLElement[]) {
        const r = e.getBoundingClientRect();
        if (!r.width) continue;
        if (r.left < -1 || r.right > innerWidth + 1) bad.push(`off side: ${e.innerText.slice(0, 40)}`);
        const st = getComputedStyle(e);
        if (/hidden|clip/.test(st.overflowX) && e.scrollWidth > e.clientWidth + 2 && e.clientWidth > 2) bad.push(`cut: ${e.innerText.slice(0, 40)}`);
        if (e.tagName === 'BUTTON' && (r.height < 43.5 || r.width < 43.5)) bad.push(`small ${Math.round(r.width)}x${Math.round(r.height)}: ${e.getAttribute('aria-label') || e.innerText.slice(0, 30)}`);
      }
      return bad;
    }, sel);
    const look = async (what: string, sel: string) => {
      const a = await ax(page, 'X', what);
      const f1 = await fits(sel);
      await sh(page, `V49-x-${what.replace(/ /g, '')}-100`);
      await big(200); await page.waitForTimeout(700);
      const f2 = await fits(sel);
      await sh(page, `V49-x-${what.replace(/ /g, '')}-200`);
      await big(100); await page.waitForTimeout(400);
      return { a, f1, f2, ok: !f1.length && !f2.length };
    };
    const p = await pt(api);
    await givePen(p, 1500);
    await step(page, 'X', 'late allergy sheet', async () => {
      let hold = true; const held: Array<() => void> = [];
      await page.route(/AllergyIntolerance|allergyStatus/, (r) => { if (hold) { held.push(() => void r.continue().catch(() => undefined)); return; } return r.continue(); });
      await go(page, `/patient/${p.uuid}/orders/new`); await fillMed(page); await review(page);
      await page.getByRole('button', { name: /^Sign order$/ }).click(); await page.waitForTimeout(2500);
      hold = false; held.forEach((f) => f());
      await page.getByTestId('late-allergy-check').first().waitFor({ timeout: 35_000 });
      const r = await look('late allergy sheet', '[role="dialog"]');
      await page.getByRole('button', { name: 'I have checked it' }).click(); await page.waitForTimeout(1200);
      const gone = await page.getByTestId('late-allergy-check').count();
      return { ok: r.ok && !gone, detail: { ...r, gone } };
    });
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await step(page, 'X', 'left save alert: not saved, what you entered, open the form', async () => {
      await page.route(/\/ws\/rest\/v1\/encounter(\?|$)/, async (r) => { if (r.request().method() !== 'POST') return r.fallback(); await page.waitForTimeout(1500); await r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":{"message":"[Zzwa refused]"}}' }); });
      await nav(page, `/patient/${p.uuid}/notes`); await page.waitForTimeout(1000); await nav(page, `/patient/${p.uuid}/notes/new`); await page.waitForTimeout(2000);
      await page.locator('main textarea').nth(1).fill('Zzwa words to keep (synthetic)');
      await page.getByRole('button', { name: /^Save note$/ }).click(); await page.waitForTimeout(300);
      await nav(page, '/patients'); await page.waitForTimeout(3500);
      const box = page.getByTestId('left-save');
      const lay = await page.evaluate(() => { const b = document.querySelector('[data-testid="left-save"]')?.getBoundingClientRect(); const h = document.querySelector('header')?.getBoundingClientRect(); return b && h ? { top: Math.round(b.top), bar: Math.round(h.bottom), bottom: Math.round(b.bottom), h: innerHeight } : null; });
      const r = await look('left save', '[data-testid="left-save"]');
      await box.getByText('What you entered').first().click(); await page.waitForTimeout(500);
      const words = await text(box);
      await sh(page, 'V49-x-leftsave-entered');
      await box.getByRole('button', { name: /^Open the form/ }).or(box.getByRole('link', { name: /^Open the form/ })).first().click(); await page.waitForTimeout(2500);
      const at = page.url().replace(p.uuid, 'P').split('agenticmrs')[1];
      const kept = await page.locator('main textarea').nth(1).inputValue().catch(() => null);
      await sh(page, 'V49-x-leftsave-form');
      return { ok: r.ok && /words to keep/.test(words) && at === '/patient/P/notes/new', detail: { lay, ...r, words, at, kept } };
    });
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    for (const b of await page.getByRole('button', { name: /^Close this message/ }).all()) await b.click().catch(() => undefined);
    await step(page, 'X', 'row wait on Medicines due and not up to date', async () => {
      const l = await line(p.uuid, F.D.provider, 'Ondansetron');
      await rest('POST', 'encounter', F.D.login, { patient: p.uuid, encounterType: ET_ORDER, visit: p.visit, location: OUTPATIENT, encounterProviders: [{ provider: F.D.provider, encounterRole: CLIN }], orders: [{ ...l, asNeeded: true, asNeededCondition: 'nausea' }] });
      const n = await ctxUser(browser, F.N.login); const pg = n.page;
      const h = await holdReads(pg, p.uuid, 'held');
      await go(pg, `/patient/${p.uuid}/medicines?view=due`);
      await pg.getByRole('button', { name: /^Give: Ondansetron/ }).click();
      const s = pg.getByRole('dialog').last();
      await s.getByRole('radio', { name: /nausea/i }).or(s.getByRole('button', { name: /nausea/i })).first().click();
      h.st.on = true;
      await s.getByRole('button', { name: /^Save/ }).click();
      await pg.getByTestId('row-wait').first().waitFor({ timeout: 10_000 });
      await pg.getByTestId('not-up-to-date').first().waitFor({ timeout: 12_000 });
      await pg.waitForTimeout(500);
      const a = await ax(pg, 'X', 'row wait');
      await sh(pg, 'V49-x-rowwait-100');
      await zoom(pg, 200); await pg.waitForTimeout(700);
      const wide = await pg.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      await sh(pg, 'V49-x-rowwait-200');
      h.free(); await n.ctx.close();
      return { ok: wide <= 0, detail: { a, wide } };
    });
    await d.ctx.close();
    await sweep(api, 'V49 X');
  });

  test('E finish visit twice while the summary does not answer', async ({ browser }) => {
    test.skip(!on('E'));
    test.setTimeout(300_000);
    const api = await adminApi();
    for (const kind of ['held', 'slow'] as Hold[]) {
      const p = await pt(api);
      const d = await ctxUser(browser, F.N.login);
      const page = d.page;
      await step(page, 'E', `reads ${kind}: a second Finish visit is not offered, or does not move the end time`, async () => {
        const h = await holdReads(page, p.uuid, kind);
        await go(page, `/patient/${p.uuid}/summary`);
        const end = async () => { await page.getByRole('button', { name: /^Finish visit$/ }).first().click({ timeout: 6000 }); await page.waitForTimeout(1500); await page.getByRole('dialog').last().getByRole('button', { name: /^(Finish visit|End visit|Finish and end visit)$/ }).click({ timeout: 6000 }); await page.waitForTimeout(1500); };
        h.st.on = true;
        await end();
        const t1 = (await rest('GET', `visit/${p.visit}?v=custom:(stopDatetime)`)).body.stopDatetime;
        const mark = (await text(page.locator('header').first())) + ' / ' + (await text(page.getByTestId('row-wait')));
        const t0 = Date.now();
        await page.waitForTimeout(kind === 'slow' ? 2500 : 9000);
        const e2 = await end().then(() => 'done', (e) => `not possible: ${flat(String(e)).slice(0, 120)}`);
        const said = await text(page.getByTestId('toast-place'));
        const t2 = (await rest('GET', `visit/${p.visit}?v=custom:(stopDatetime)`)).body.stopDatetime;
        await sh(page, `V49-endtwice-${kind}`);
        h.free();
        return { ok: t1 === t2, detail: { t1, t2, e2, said, mark, ms: Date.now() - t0 } };
      });
      await d.ctx.close();
    }
    await sweep(api, 'V49 E');
  });

  test('M how long Updating shows on a normal fast save', async ({ browser }) => {
    test.skip(!on('M'));
    test.setTimeout(300_000);
    const api = await adminApi();
    const d = await ctxUser(browser, 'doctor');
    const page = d.page;
    for (const gap of [0, 700, 2500]) {
      const p = await pt(api);
      await step(page, 'M', `order signed, list ${gap ? `opened ${gap} ms later` : 'the app itself opens'}: Updating… not seen`, async () => {
        await go(page, `/patient/${p.uuid}/orders`);
        await nav(page, `/patient/${p.uuid}/orders/new`); await fillMed(page, 'Paracetamol 500', /^Paracetamol 500mg/); await review(page);
        await page.evaluate(() => {
          const w = window as any; w.__m = []; w.__t0 = performance.now();
          const f = () => { const on = /updating…/i.test(document.querySelector('header')?.textContent ?? '') || /updating…/i.test(document.querySelector('main')?.textContent ?? ''); const last = w.__m[w.__m.length - 1]; if (!last || last[1] !== on) w.__m.push([Math.round(performance.now() - w.__t0), on]); w.__r = requestAnimationFrame(f); };
          f();
        });
        await page.getByRole('button', { name: /^Sign order$/ }).click();
        await page.getByText(/Order signed/).first().waitFor({ timeout: 15_000 });
        if (gap) { await page.waitForTimeout(gap); await nav(page, `/patient/${p.uuid}/medicines`); }
        await page.waitForTimeout(3000);
        const m = await page.evaluate(() => { cancelAnimationFrame((window as any).__r); return (window as any).__m; });
        const spans = m.filter((x: any) => x[1]).map((x: any) => (m.find((y: any) => y[0] > x[0] && !y[1])?.[0] ?? 9999) - x[0]);
        return { ok: !spans.length, detail: { m, spans } };
      });
    }
    await d.ctx.close();
    await sweep(api, 'V49 M');
  });

  test('Q what the row says after Acknowledge on Tasks', async ({ browser }) => {
    test.skip(!on('Q'));
    test.setTimeout(300_000);
    const api = await adminApi();
    for (const n of [1, 2]) {
      const p = await pt(api);
      const l = await line(p.uuid, F.D.provider, 'Ondansetron');
      const prov = (await rest('GET', 'provider?q=doctor&v=custom:(uuid,person:(display))')).body.results[0].uuid;
      const o = await rest('POST', 'encounter', 'admin', { patient: p.uuid, encounterType: ET_ORDER, visit: p.visit, location: OUTPATIENT, encounterProviders: [{ provider: prov, encounterRole: CLIN }], orders: [{ ...l, orderer: prov }] });
      const d = await ctxUser(browser, 'pharmacist');
      const page = d.page;
      await step(page, 'Q', `pharmacist acknowledges on Tasks (${n}): the row says Acknowledged with Undo`, async () => {
        await go(page, '/tasks');
        const b = page.getByRole('button', { name: new RegExp(`^Acknowledge .*${p.name}|^Acknowledge .*Ondansetron`) }).last();
        const row = page.locator('li').filter({ hasText: p.name }).first();
        for (let i = 0; i < 12 && !(await row.count()); i++) { await page.getByRole('button', { name: /^Show more \(/ }).first().click().catch(() => undefined); await page.waitForTimeout(1200); }
        const before = await text(row);
        await row.getByRole('button', { name: /^Acknowledge / }).click();
        const seen: any[] = []; const t0 = Date.now();
        while (Date.now() - t0 < 7000) { const t = await text(row).catch(() => ''); if (!seen.length || seen[seen.length - 1][1] !== t) seen.push([Date.now() - t0, t.slice(-160)]); await page.waitForTimeout(100); if (seen.length === 2) await sh(page, `V49-ackrow-${n}`); }
        const toast = await text(page.getByTestId('toast-place'));
        return { ok: seen.some((x) => /Acknowledged/.test(x[1])), detail: { st: o.status, before, seen, toast, b: await b.count() } };
      });
      await d.ctx.close();
    }
    await sweep(api, 'V49 Q');
  });
});
