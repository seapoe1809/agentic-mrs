/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * ui-tester VERIFY47-A (episodes 1.9.6, roles v13, bundle bed96eb3432e). SYNTHETIC only; fixture tools/verify47a_data.py.
 *  A allergy words on read screens   B allergy states: Sign, Send, Cosign   S stop / new / mixed requests   K acknowledge list
 *  D large-count notice   M 0.125 / 0.0625 mg everywhere   U visit + discharge summary   R returned alert without a name
 *  G Give dose (patient, Save, "Yesterday 14:30")   X ordering blocked, supervising doctor on Review   T text 200%
 * env: V47_TAG (v47a-<tag>.json), V47_ONLY="A B S K D M U R G T X"
 */
import * as fs from 'fs';
import * as path from 'path';
import { BASE, REST, RUN_OUT, SPA, personaPassword, test, type BrowserContext, type Locator, type Page } from '../fixtures';
import { CFG, THEME, VP, ax, rec, sh, taps, zero } from './verify33-lib';

const TAG = process.env.V47_TAG ?? 'k390';
const ONLY = (process.env.V47_ONLY ?? '').split(/\s+/).filter(Boolean);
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

test.describe(`VERIFY47-A ${CFG}`, () => {
  test.setTimeout(1_500_000);

  // ------------------------------------------------------------------------------------------------ A
  test('A allergy words on every screen', async ({ browser }) => {
    test.skip(!on('A'));
    const { ctx, page } = await ctxUser(browser, F.D.login);
    const screens: Array<[string, string]> = [['summary', '/summary'], ['orders-new', '/orders/new'], ['note', '/notes/new'], ['vitals', '/vitals'], ['consult', '/consults/new'], ['orders', '/orders'], ['results', '/results'], ['medicines', '/medicines']];
    for (const [m, p] of [['list', F.AL], ['notRecorded', F.OR], ['none', F.OR], ['failed', F.AL], ['loading', F.AL]] as Array<[Mode, any]>) {
      for (const [k, url] of screens) {
        await step(page, 'A', `${m} on ${k}: header says it in words`, async () => {
          await allergyMode(page, m);
          await go(page, `/patient/${p.uuid}${url}`);
          await page.getByText(CHIP[m]).first().waitFor({ timeout: 12_000 }).catch(() => undefined);
          const main = await text(page.locator('body'));
          const hit = main.match(/(Allergies?: [^\n]{0,70}|Allergies (?:didn't load|not recorded|couldn't be checked|not shown)|No known allergies|Loading allergies…|No allerg[^.]{0,40})/g) ?? [];
          await sh(page, `A-${k}-${m}`);
          if (m === 'list' || (m === 'failed' && k !== 'medicines')) await ax(page, 'A', `${k} ${m}`);
          const sideways = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
          // the summary has its own allergy card instead of the header chip
          const want = k !== 'summary' ? CHIP[m] : m === 'list' ? /Allergy alert.*Peanuts Severe.*View all 5 allergies/i : m === 'loading' ? /Loading allergies/ : m === 'failed' ? /Allergies and alerts didn't load/ : CHIP[m];
          return { ok: (want.test(main) || (k === 'summary' && m === 'loading' && (await page.locator('[aria-busy="true"]').count()) > 0)) && sideways <= 1, detail: { hit: hit.slice(0, 4), sideways } };
        });
      }
    }
    await step(page, 'A', 'failed, then Try again on New order: the list loads', async () => {
      await allergyMode(page, 'failed');
      await go(page, `/patient/${F.AL.uuid}/orders/new`);
      const again = page.getByRole('button', { name: 'Try again' }).first();
      await again.waitFor({ timeout: 12_000 });
      const b = await again.boundingBox();
      await allergyMode(page, 'list');
      await again.click();
      await page.getByText(CHIP.list).first().waitFor({ timeout: 15_000 });
      return { ok: Boolean(b && b.height >= 44), detail: { b, note: await text(noteOf(page)) } };
    });
    for (const [m, p] of [['list', F.AL], ['failed', F.AL], ['notRecorded', F.OR]] as Array<[Mode, any]>) {
      await step(page, 'A', `assistant medicine card, ${m}: chip in words, full list, button still there`, async () => {
        await allergyMode(page, m);
        await page.route('**/agenticmrs-ai/v1/status', (r) => r.fulfill({ json: { mode: 'local', provider: null, model: null, features: { assistant: true } } }));
        await page.route('**/agenticmrs-ai/v1/assist', (r) => r.fulfill({ json: { contractVersion: 2, source: 'llm', reply: 'Draft ready.', actions: [{ tool: 'draft_order', args: { patientUuid: p.uuid, kind: 'drug', name: 'Amlodipine 5mg', dose: 1 }, summary: 'Order Amlodipine 5mg', confirm: 'review', allowed: true }] } }));
        await go(page, `/patient/${p.uuid}/summary`);
        await page.getByRole('button', { name: /assistant/i }).last().click();
        await page.getByRole('textbox', { name: 'Ask the assistant' }).fill('order amlodipine 5 mg');
        await page.getByRole('button', { name: 'Send', exact: true }).click();
        const card = page.getByRole('group', { name: /Order Amlodipine/ });
        await card.waitFor({ timeout: 20_000 });
        await page.waitForTimeout(2500);
        const c = await text(card);
        await card.scrollIntoViewIfNeeded();
        await sh(page, `A-assistant-${m}`);
        await ax(page, 'A', `assistant card ${m}`);
        const want = m === 'list' ? /Peanuts \(severe\)/.test(c) && /Penicillins/.test(c) && /Latex/.test(c) && /Shellfish/.test(c) && !/more/.test(c) : CHIP[m].test(c);
        return { ok: want && (await card.getByRole('button').count()) > 0, detail: c };
      });
    }
    await ctx.close();
  });

  // ------------------------------------------------------------------------------------------------ B
  test('B allergy states: Sign, Send, Cosign work, no extra step', async ({ browser }) => {
    test.skip(!on('B'));
    const d = await ctxUser(browser, F.D.login);
    const n = await ctxUser(browser, F.N.login);
    const run = async (who: typeof d, verb: 'Sign' | 'Send', m: Mode, patient: any, q: string, re: RegExp) => {
      if (process.env.V47_BONLY && process.env.V47_BONLY !== `${verb}-${m}`) return;
      const page = who.page;
      await step(page, 'B', `${verb}, allergies ${m}: words on form and Review, button on, 6 taps from New order, one POST, on the server`, async () => {
        await allergyMode(page, m);
        await newMed(page, patient.uuid, q, re, '1');
        const formNote = await text(noteOf(page));
        await page.getByRole('button', { name: REV }).first().click();
        const b = page.getByRole('button', { name: verb === 'Sign' ? /^Sign order$/ : /^Send for cosign$/ }).first();
        await b.waitFor({ timeout: 15_000 });
        await page.waitForTimeout(1200);
        const note = await text(noteOf(page));
        const enabled = await b.isEnabled();
        const nb = await noteOf(page).boundingBox();
        const hb = await page.getByText(/^(Allergies: Peanuts|Allergies didn't load$|Loading allergies|Allergies not recorded$|No known allergies$)/).first().boundingBox();
        const hidden = nb && hb ? Math.round(hb.y + hb.height - nb.y) : null; // > 0: the notice starts under the fixed patient header
        await sh(page, `B-review-${verb}-${m}`);
        await ax(page, 'B', `Review ${verb} ${m}`);
        const p0 = who.posts.length;
        await b.click();
        const t0 = Date.now();
        while (who.posts.length === p0 && Date.now() - t0 < 20_000) await page.waitForTimeout(300);
        await page.waitForTimeout(2500);
        const tp = await taps(page).catch(() => -1);
        const posts = who.posts.slice(p0).map((x) => ({ url: x.url, status: x.status }));
        const srv = verb === 'Sign' ? (await orderOf(patient.uuid, re)).length : (await rest('GET', `agenticmrs/pendingorder/${who.posts[p0]?.sent?.uuid}`)).body?.status;
        await sh(page, `B-after-${verb}-${m}`);
        return { ok: enabled && NOTE('order')[m].test(note) && posts.length === 1 && posts[0].status < 300 && tp <= 7 && (verb === 'Sign' ? srv === 1 : srv === 'PENDING'), detail: { hidden, scrollY: await page.evaluate(() => window.scrollY), formNote, note, enabled, tp, posts, srv } };
      });
    };
    await run(d, 'Sign', 'failed', F.NR, 'Amlodipine 5', /^Amlodipine 5mg/);
    await run(d, 'Sign', 'loading', F.NR, 'Amoxicillin 500', /^Amoxicillin 500mg/);
    await run(d, 'Sign', 'notRecorded', F.NR, 'Ondansetron', /^Ondansetron/);
    await run(d, 'Sign', 'none', F.NR, 'Omeprazole Co', /^Omeprazole Co 20mg/);
    await run(d, 'Sign', 'list', F.AL, 'Ibuprofen Co', /^Ibuprofen Co 400mg/);
    if (process.env.V47_BONLY) return;
    // the nurse has no default cosigner: chosen once here through her own first request (counted separately)
    await step(n.page, 'B', 'Send: the first request asks who cosigns (existing step)', async () => {
      await allergyMode(n.page, 'notRecorded');
      await newMed(n.page, F.OR.uuid, 'Ondansetron', /^Ondansetron/, '1');
      await n.page.getByRole('button', { name: REV }).first().click();
      const box = n.page.getByTestId('cosign-box');
      await box.waitFor({ timeout: 15_000 });
      const cb = box.getByRole('combobox').first();
      if (!(await cb.isVisible().catch(() => false))) await box.getByRole('button', { name: /^Change/ }).first().click().catch(() => undefined);
      if (await cb.isVisible().catch(() => false)) {
        await cb.fill('Cosigner-Forty');
        await n.page.getByRole('option', { name: new RegExp(esc(F.D.name)) }).first().click();
      }
      await n.page.waitForTimeout(500);
      const b = await text(box);
      await sh(n.page, 'B-send-cosigner');
      await n.page.getByRole('button', { name: 'Send for cosign' }).first().click();
      await n.page.waitForTimeout(3000);
      const last = n.posts[n.posts.length - 1];
      return { ok: b.includes(F.D.name) && last?.status < 300, detail: { b, status: last?.status } };
    });
    await run(n, 'Send', 'failed', F.OR, 'Amlodipine 5', /^Amlodipine 5mg/);
    await run(n, 'Send', 'loading', F.OR, 'Omeprazole Co', /^Omeprazole Co 20mg/);
    await run(n, 'Send', 'notRecorded', F.OR, 'Esomeprazole', /^Esomeprazole 20mg/);
    await run(n, 'Send', 'none', F.OR, 'Ibuprofen Co', /^Ibuprofen Co 400mg/);
    await run(n, 'Send', 'list', F.AL, 'Amlodipine 5', /^Amlodipine 5mg/);
    const cos = async (m: Mode, patient: any, key: string, drug: RegExp) => {
      const page = d.page;
      await step(page, 'B', `Cosign, allergies ${m}: words, Cosign on, 3 taps from Today at most, active on the server`, async () => {
        await allergyMode(page, m);
        await go(page, `/cosign/${patient.pend[key]}`, drug);
        await zero(page);
        await page.waitForTimeout(1500);
        const note = await text(noteOf(page));
        const b = page.getByRole('button', { name: 'Cosign', exact: true });
        const enabled = await b.isEnabled();
        const before = (await orderOf(patient.uuid, drug)).length;
        await sh(page, `B-cosign-${m}`);
        await ax(page, 'B', `Order for cosign ${m}`);
        await b.click();
        await page.waitForTimeout(3500);
        const tp = await taps(page);
        const after = (await orderOf(patient.uuid, drug)).length;
        const st = (await rest('GET', `agenticmrs/pendingorder/${patient.pend[key]}`)).body?.status;
        return { ok: enabled && NOTE('cosign')[m].test(note) && tp === 1 && after === before + 1 && /SIGNED|COSIGNED|APPROVED/i.test(st), detail: { note, enabled, tp, before, after, st } };
      });
    };
    await cos('failed', F.NR, 'acet', /^Acetaminophen 325/);
    await cos('loading', F.NR, 'met', /^Metformin 1000/);
    await cos('notRecorded', F.NR, 'ibu', /^Ibuprofen Co/);
    await cos('none', F.NR, 'vitc', /^Vitamin C Co/);
    await cos('list', F.AL, 'ome', /^Omeprazole Co/);
    await step(d.page, 'B', 'allergy match (Penicillins, Amoxicillin): Review asks the reason, Sign off until chosen, reason saved on the order', async () => {
      const page = d.page;
      await allergyMode(page, 'list');
      await newMed(page, F.AL.uuid, 'Amoxicillin 500', /^Amoxicillin 500mg/, '1');
      const formAlert = /llerg/.test(await text(page.locator('main')));
      await page.getByRole('button', { name: REV }).first().click();
      const s = page.getByRole('button', { name: /^Sign order$/ }).first();
      await s.waitFor({ timeout: 15_000 });
      const off = !(await s.isEnabled());
      const g = page.getByRole('radiogroup', { name: /Reason to order despite the allergy/ }).or(page.getByRole('group', { name: /Reason to order despite the allergy/ })).first();
      await g.scrollIntoViewIfNeeded();
      await sh(page, 'B-override');
      await ax(page, 'B', 'allergy override');
      await g.getByRole('radio').or(g.getByRole('button')).first().click();
      await page.waitForTimeout(400);
      const onNow = await s.isEnabled();
      await s.click();
      await page.waitForTimeout(3500);
      const o = await orderOf(F.AL.uuid, /^Amoxicillin 500/);
      return { ok: off && onNow && o.length === 1, detail: { formAlert, off, onNow, o } };
    });
    let sent = '';
    await step(n.page, 'B', 'allergy match, nurse Send: reason asked, Send off until chosen', async () => {
      const page = n.page;
      await allergyMode(page, 'list');
      await newMed(page, F.AL.uuid, 'Amoxicillin 500', /^Amoxicillin 500mg/, '2');
      await page.getByRole('button', { name: REV }).first().click();
      const s = page.getByRole('button', { name: /^Send for cosign$/ }).first();
      await s.waitFor({ timeout: 15_000 });
      const off = !(await s.isEnabled());
      await page.getByRole('radiogroup', { name: /Reason to order despite/ }).getByRole('radio', { name: /Will give with monitoring/ }).click();
      await page.waitForTimeout(400);
      const onNow = await s.isEnabled();
      await s.click();
      await page.waitForTimeout(3500);
      const last = n.posts[n.posts.length - 1];
      sent = last?.sent?.uuid;
      return { ok: off && onNow && last?.status < 300, detail: { off, onNow, status: last?.status, comment: last?.sent?.basket?.orders?.[0]?.commentToFulfiller } };
    });
    await step(d.page, 'B', 'allergy match on Order for cosign: allergen named, the sender\'s reason is on the screen, Cosign works', async () => {
      const page = d.page;
      await go(page, `/cosign/${sent || F.AL.pend.amox}`, /Amoxicillin/);
      const b = page.getByRole('button', { name: 'Cosign', exact: true });
      const enabled = await b.isEnabled();
      const main = await text(page.locator('main'));
      await page.getByText(/Will give with monitoring|given with monitoring/i).first().scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => undefined);
      await sh(page, 'B-cosign-override');
      const n0 = (await orderOf(F.AL.uuid, /^Amoxicillin 500/)).length;
      await b.click();
      await page.waitForTimeout(3500);
      const n1 = (await orderOf(F.AL.uuid, /^Amoxicillin 500/)).length;
      return { ok: enabled && /patient is allergic to Penicillins/.test(main) && /monitoring/i.test(main) && n1 === n0 + 1, detail: { enabled, n0, n1, main: main.slice(0, 1200) } };
    });
    await d.ctx.close();
    await n.ctx.close();
  });

  // ------------------------------------------------------------------------------------------------ S
  test('S stop, new and mixed requests', async ({ browser }) => {
    test.skip(!on('S'));
    const n = await ctxUser(browser, F.N.login);
    const d = await ctxUser(browser, F.D.login);
    const P = F.ST;
    const send = async (basket: Array<any>, note = 'VERIFY47A (synthetic)') => {
      const uuid = crypto.randomUUID();
      const r = await rest('POST', 'agenticmrs/pendingorder', F.N.login, { uuid, cosigner: F.D.provider, note, basket: { patient: P.uuid, encounterType: F.cfg.etOrder, visit: P.visit, location: OUTPATIENT, encounterProviders: [{ provider: F.N.provider, encounterRole: F.cfg.clin }], obs: [], orders: basket } });
      if (r.status < 300) reg('pendingby', [F.N.login, uuid]);
      return { uuid, status: r.status, err: r.body?.error?.message };
    };
    const base = { patient: P.uuid, careSetting: '', orderer: F.N.provider };
    const stopOf = (o: string) => ({ ...base, type: 'drugorder', action: 'DISCONTINUE', previousOrder: o, orderReasonNonCoded: 'Side effect (synthetic)' });
    const stops: Record<string, string> = {};
    if (process.env.V47_STOPUI) stops.ui = process.env.V47_STOPUI;
    else {
    await step(n.page, 'S', 'nurse Request stop (Omeprazole Co) on the phone: 3 taps after the row menu or button, toast, row stays active with the stop words', async () => {
      const page = n.page;
      await go(page, `/patient/${P.uuid}/orders`, /Omeprazole Co/);
      await zero(page);
      await page.getByRole('button', { name: /^Request stop for Omeprazole Co/ }).first().click();
      const dlg = page.getByRole('dialog', { name: 'Request stop' });
      await dlg.waitFor({ timeout: 15_000 });
      await dlg.getByRole('button', { name: 'Side effect' }).click();
      if (!(await text(dlg)).includes(F.D.name)) {
        const ch = dlg.getByRole('button', { name: /^Change cosign/ });
        if (await ch.isVisible().catch(() => false)) await ch.click();
        await dlg.getByRole('combobox').first().fill('Cosigner-Forty');
        await page.getByRole('option', { name: new RegExp(esc(F.D.name)) }).first().click();
      }
      await sh(page, 'S-request-sheet');
      await dlg.getByRole('button', { name: 'Send for cosign' }).click();
      const tEl = page.getByText(/^Stop request sent to /).first();
      await tEl.waitFor({ timeout: 20_000 });
      const toast = await tEl.innerText();
      const tp = await taps(page);
      await page.waitForTimeout(2500);
      stops.ui = n.posts[n.posts.length - 1]?.sent?.uuid;
      await go(page, `/patient/${P.uuid}/orders`, /Omeprazole Co/);
      const main = await text(page.locator('main'));
      await sh(page, 'S-orders-after-request');
      await ax(page, 'S', 'chart Orders with a stop request');
      const active = !(await orderOf(P.uuid, /^Omeprazole Co/))[0]?.dateStopped;
      return { ok: Boolean(stops.ui) && /Still active, stop requested/.test(main) && /These orders are still active until a doctor cosigns/.test(main) && !/Not active yet/.test(main) && active, detail: { toast, tp, main: main.slice(0, 900) } };
    });
    await step(n.page, 'S', 'nurse Tasks: Sent for cosign lists the stop as "Stop ..."', async () => {
      await go(n.page, '/tasks', /Sent for cosign/);
      const m = await text(n.page.locator('main'));
      await sh(n.page, 'S-tasks-nurse');
      await ax(n.page, 'S', 'nurse Tasks');
      return { ok: /Stop Omeprazole Co/.test(m) && /Still active, stop requested/.test(m), detail: m.slice(0, 900) };
    });
    }
    await step(d.page, 'S', 'doctor: Today, row, Cosign stop = 3 taps; "Stop request" title, no "not active yet"; toast; ordered medicine ENDED on the server', async () => {
      const page = d.page;
      await go(page, '/today');
      await zero(page);
      await page.getByText('Awaiting your cosign').first().click();
      const r = page.getByRole('button', { name: /Stop Omeprazole Co/ }).first();
      await r.waitFor({ timeout: 20_000 });
      const inbox = await text(page.locator('main'));
      await sh(page, 'S-inbox');
      await ax(page, 'S', 'cosign inbox');
      await r.click();
      const b = page.getByRole('button', { name: 'Cosign stop', exact: true });
      await b.waitFor({ timeout: 20_000 });
      await page.waitForTimeout(1500);
      const m = await text(page.locator('body'));
      await sh(page, 'S-stop-screen');
      await ax(page, 'S', 'stop request screen');
      const before = (await orderOf(P.uuid, /^Omeprazole Co/)).find((x: any) => x.uuid === P.orders.ome);
      await b.click();
      const t = page.getByText(/The order is stopped now, under your name/).first();
      await t.waitFor({ timeout: 20_000 }).catch(() => undefined);
      const toast = await text(t);
      const tp = await taps(page);
      await sh(page, 'S-stop-cosigned');
      const after = (await rest('GET', `order/${P.orders.ome}?v=custom:(uuid,dateStopped,action)`)).body;
      const st = (await rest('GET', `agenticmrs/pendingorder/${stops.ui}`)).body?.status;
      return { ok: tp <= 3 && /Stop request/.test(m) && !/not active yet/i.test(m) && !/Edit and cosign/.test(m) && Boolean(toast) && !before?.dateStopped && Boolean(after?.dateStopped), detail: { tp, toast, st, before: before?.dateStopped, after: after?.dateStopped, inbox: inbox.slice(0, 400), m: m.slice(0, 900) } };
    });
    const mixedNew = { ...base, type: 'drugorder', action: 'NEW', urgency: 'ROUTINE', drug: '0', dose: 1 } as any;
    const src = (await rest('GET', `order/${P.orders.acet}?v=full`)).body;
    Object.assign(mixedNew, { concept: src?.concept?.uuid, dosingType: 'org.openmrs.SimpleDosingInstructions', doseUnits: src?.doseUnits?.uuid, route: src?.route?.uuid, frequency: src?.frequency?.uuid, duration: 5, durationUnits: src?.durationUnits?.uuid, quantity: 10, quantityUnits: src?.quantityUnits?.uuid, numRefills: 0, careSetting: src?.careSetting?.uuid });
    base.careSetting = src?.careSetting?.uuid;
    const VITC = (await rest('GET', 'drug?q=Vitamin%20C%20Co&v=custom:(uuid,display,concept:(uuid))')).body?.results?.[0];
    const newVitc = { ...mixedNew, drug: VITC?.uuid, concept: VITC?.concept?.uuid };
    await step(d.page, 'S', 'mixed request: both named, "Cosign", words for each kind; toast names both; server: new active, old ended', async () => {
      const page = d.page;
      const q = await send([newVitc, { ...stopOf(P.orders.eso), careSetting: base.careSetting }]);
      if (q.status >= 300) return { ok: false, detail: q };
      await go(n.page, `/patient/${P.uuid}/orders`, /Vitamin C/);
      const chart = await text(n.page.locator('main'));
      await sh(n.page, 'S-orders-mixed');
      await go(page, `/cosign/${q.uuid}`, /Vitamin C/);
      const m = await text(page.locator('body'));
      await sh(page, 'S-mixed-screen');
      await ax(page, 'S', 'mixed request');
      await page.getByRole('button', { name: /^Cosign( stop)?$/ }).first().click();
      const t = page.getByText(/^Cosigned, /).first();
      await t.waitFor({ timeout: 20_000 }).catch(() => undefined);
      const toast = await text(t);
      const eso = (await rest('GET', `order/${P.orders.eso}?v=custom:(dateStopped)`)).body?.dateStopped;
      const vit = (await orderOf(P.uuid, /^Vitamin C/))[0];
      return { ok: /new orders are active now, and the orders to stop are stopped/.test(toast) && Boolean(eso) && Boolean(vit) && !vit.dateStopped && /Both wait for a doctor to cosign/.test(chart) && /Stop Esomeprazole/.test(m), detail: { toast, eso, vit, chart: chart.slice(0, 700), m: m.slice(0, 900) } };
    });
    await step(d.page, 'S', 'return a stop: "Return this stop request?"; still active on the server; nurse sees it returned', async () => {
      const page = d.page;
      const q = await send([{ ...stopOf(P.orders.metco), careSetting: base.careSetting }]);
      await go(page, `/cosign/${q.uuid}`, /Metformin/);
      await page.getByRole('button', { name: /^Return to / }).click();
      const dlg = page.getByRole('dialog', { name: 'Return this stop request?' });
      await dlg.waitFor({ timeout: 10_000 });
      await sh(page, 'S-return-dialog');
      await dlg.getByLabel('Reason (required)').fill('Keep it for now (synthetic)');
      await dlg.getByRole('button', { name: /^Return/ }).last().click();
      await page.waitForTimeout(1000);
      const toast = await text(page.getByRole('status').filter({ hasText: /eturn/ }));
      await page.waitForTimeout(2000);
      const x = (await rest('GET', `order/${P.orders.metco}?v=custom:(dateStopped)`)).body?.dateStopped;
      await go(n.page, `/cosign/${q.uuid}`, /Metformin/);
      const m = await text(n.page.locator('main'));
      await sh(n.page, 'S-returned-nurse');
      return { ok: !x && (await rest('GET', `agenticmrs/pendingorder/${q.uuid}`)).body?.status === 'RETURNED' && !/not active yet/i.test(m), detail: { q, x, toast, m: m.slice(0, 700) } };
    });
    for (const [k, w] of [['stop', /Withdrawn\. Nothing was stopped\./], ['mixed', /Withdrawn\. Nothing was ordered or stopped\./], ['new', /Withdrawn\. The order(s were| was) not placed\./]] as Array<[string, RegExp]>) {
      await step(n.page, 'S', `nurse withdraws a ${k} request: right words`, async () => {
        const page = n.page;
        const st = { ...stopOf(P.orders.ibu), careSetting: base.careSetting };
        const q = await send(k === 'stop' ? [st] : k === 'mixed' ? [{ ...newVitc, dose: 2 }, st] : [{ ...newVitc, dose: 2 }]);
        await go(page, `/cosign/${q.uuid}`, /Ibuprofen|Vitamin/);
        const m = await text(page.locator('main'));
        await sh(page, `S-sent-${k}`);
        await page.getByRole('button', { name: /^Withdraw/ }).first().click();
        const dlg = page.getByRole('dialog').last();
        await dlg.waitFor({ timeout: 10_000 });
        const dt = await text(dlg);
        await dlg.getByLabel(/^Reason/).fill('Not needed (synthetic)').catch(() => undefined);
        await dlg.getByRole('button', { name: /^Withdraw/ }).last().click();
        const t = page.getByText(/^Withdrawn\./).first();
        await t.waitFor({ timeout: 15_000 }).catch(() => undefined);
        const toast = await text(t);
        return { ok: w.test(toast), detail: { q, toast, dt: dt.slice(0, 260), m: m.slice(0, 500) } };
      });
    }
    await n.ctx.close();
    await d.ctx.close();
  });

  // ------------------------------------------------------------------------------------------------ K
  test('K acknowledge list', async ({ browser }) => {
    test.skip(!on('K'));
    for (const who of ['nurse', 'pharmacist']) {
      const { ctx, page } = await ctxUser(browser, who);
      await step(page, 'K', `${who}: list loads; dose, route, how often, prescriber match the stored orders`, async () => {
        let status = 0;
        page.on('response', (r) => { if (/agenticmrs\/orderack\/pending/.test(r.url())) status = r.status(); });
        await go(page, '/tasks', /Orders to acknowledge/);
        await page.waitForTimeout(2000);
        const rows = page.locator('li').filter({ hasText: F.AK.name });
        const m = page.locator('main');
        for (let i = 0; i < 12 && (await rows.count()) < 5; i++) {
          const more = m.getByRole('button', { name: /^Show more/ }).first();
          if (!(await more.isVisible().catch(() => false))) break;
          await more.click();
          await page.waitForTimeout(1500);
        }
        const got = (await rows.allInnerTexts()).map(flat);
        await rows.first().scrollIntoViewIfNeeded().catch(() => undefined);
        await sh(page, `K-${who}-1`);
        await rows.last().scrollIntoViewIfNeeded().catch(() => undefined);
        await sh(page, `K-${who}-2`);
        await ax(page, 'K', `${who} acknowledge list`);
        const has = (...re: Array<RegExp>) => got.some((g) => re.every((x) => x.test(g)));
        const c = {
          plain: has(/Amlodipine/, /5 mg/i, /oral/i, /once daily/i, /Ordered by Test Doctor Login/),
          prn: has(/Paracetamol|Acetaminophen/, /1 tab(let)?\b/i, /every six hours/i, /oral/i, /as needed for pain/i),
          free: has(/Metformin/, /Half a tablet at night if dizzy/),
          small: has(/Levothyroxine/, /0\.0625 mg/i, /\biv\b|intravenous/i, /twice daily/i),
          bare: has(/Omeprazole/) && !got.some((g) => /Omeprazole/.test(g) && /undefined|null|NaN/.test(g)),
        };
        return { ok: status === 200 && Object.values(c).every(Boolean), detail: { status, c, got } };
      });
      await ctx.close();
    }
  });

  // ------------------------------------------------------------------------------------------------ D
  test('D large-count notice', async ({ browser }) => {
    test.skip(!on('D'));
    const { ctx, page } = await ctxUser(browser, F.D.login);
    const big = () => page.getByText(/\d+ (tablets|capsules) per dose( is [\d,]+ (mg|g))?\.$/).first();
    const strong = () => page.getByText(/^\d+ tablets per dose\?$/).first();
    for (const [dose, w] of [['10', 'none'], ['11', 'big'], ['1000', 'big'], ['500', 'strong']] as const) {
      await step(page, 'D', `order form, ${dose} of Amoxicillin 500mg: ${w}; Review and Sign stay on; Review says the same`, async () => {
        await allergyMode(page, 'notRecorded');
        await newMed(page, F.NR.uuid, 'Amoxicillin 500', /^Amoxicillin 500mg/, dose);
        const see = async () => ({ big: (await big().isVisible()) ? await text(big()) : '', strong: await strong().isVisible() });
        const a = await see();
        if (w !== 'none') await (w === 'big' ? big() : strong()).scrollIntoViewIfNeeded();
        await sh(page, `D-form-${dose}`);
        if (dose === '1000') await ax(page, 'D', 'form 1000');
        const r = page.getByRole('button', { name: REV }).first();
        const en = await r.isEnabled();
        await r.click();
        const s = page.getByRole('button', { name: /^Sign order$/ }).first();
        await s.waitFor({ timeout: 15_000 });
        await page.waitForTimeout(700);
        const b = await see();
        const sign = await s.isEnabled();
        await sh(page, `D-review-${dose}`);
        const good = (x: typeof a) => (w === 'none' ? !x.big && !x.strong : w === 'strong' ? x.strong && !x.big : Boolean(x.big) && !x.strong);
        return { ok: good(a) && good(b) && en && sign && (dose !== '1000' || /500,000 mg/.test(a.big + b.big)), detail: { a, b, en, sign } };
      });
    }
    await step(page, 'D', 'liquid (Amoxicillin 250mg/5ml), 1000 Milliliter: no notice', async () => {
      await go(page, `/patient/${F.NR.uuid}/orders/new`);
      await page.getByRole('radio', { name: 'Meds' }).click();
      await page.getByRole('searchbox', { name: 'Search medicines' }).fill('Amoxicillin 250');
      await page.getByRole('radio', { name: /250 ?mg ?\/ ?5 ?ml/i }).first().click();
      await page.waitForTimeout(1500);
      await page.getByLabel('Dose', { exact: true }).fill('1000');
      await pick(page, 'Unit', /^(Millilit|mL)/i);
      await page.waitForTimeout(600);
      await sh(page, 'D-liquid');
      const m = await text(page.locator('main'));
      return { ok: !/per dose( is|\.|\?)|Check the dose/.test(m), detail: { unit: await chosen(page, 'Unit') } };
    });
    for (const [k, w] of [['10', 'none'], ['11', 'big'], ['1000', 'big'], ['500', 'strong']] as const) {
      await step(page, 'D', `Order for cosign, ${k} tablets: ${w}; how to correct it; Cosign stays on`, async () => {
        await go(page, `/cosign/${F.OR.pend[k]}`, /for cosign/i);
        const m = await text(page.locator('main'));
        await sh(page, `D-cosign-${k}`);
        if (k === '1000') await ax(page, 'D', 'cosign 1000');
        const en = await page.getByRole('button', { name: 'Cosign', exact: true }).isEnabled();
        const isBig = /tablets per dose( is [\d,]+ (mg|g))?\. ?Check the dose/.test(m);
        const isStrong = /500 tablets per dose\?/.test(m);
        const tail = m.match(/To correct it[^.]*\.( Or [^.]*\.)?/)?.[0] ?? '';
        return { ok: en && (w === 'none' ? !isBig && !isStrong && !tail : w === 'big' ? isBig && !isStrong && /tap Edit and cosign/.test(tail) : isStrong && !isBig && /tap Edit and cosign/.test(tail)), detail: { en, isBig, isStrong, tail, seen: m.match(/\d+ tablets per dose[^.?]*[.?]/)?.[0] } };
      });
    }
    await ctx.close();
    const a = await ctxUser(browser, 'super_admin');
    for (const [dose, w] of [['10', 'none'], ['1000', 'big'], ['500', 'strong']] as const) {
      await step(a.page, 'D', `order template form, ${dose} tablets: ${w}, Save on (not saved)`, async () => {
        const p = a.page;
        await go(p, '/settings/order-templates');
        await p.getByRole('button', { name: /^(New template|Add the first template)$/ }).first().click();
        const dlg = p.getByRole('dialog').last();
        await dlg.waitFor({ timeout: 15_000 });
        await pick(dlg, /What is it for/, /^Medicine$/);
        await dlg.getByLabel('Template name').fill('Zzvk VERIFY47A not saved');
        await dlg.getByRole('searchbox', { name: 'Search medicines' }).or(dlg.getByLabel('Search medicines')).first().fill('Amoxicillin 500');
        await dlg.getByRole('radio', { name: /^Amoxicillin 500mg/ }).or(dlg.getByRole('option', { name: /^Amoxicillin 500mg/ })).first().click();
        await p.waitForTimeout(1500);
        await dlg.getByLabel('Dose', { exact: true }).fill(dose);
        if (!(await chosen(dlg, 'Unit'))) await pick(dlg, 'Unit', /^Tablet/);
        await p.waitForTimeout(700);
        const m = await text(dlg);
        const isBig = /tablets per dose( is [\d,]+ (mg|g))?\. ?Check the dose/.test(m);
        const isStrong = /500 tablets per dose\?/.test(m);
        await dlg.getByText(/per dose/).first().scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => undefined);
        await sh(p, `D-template-${dose}`);
        const save = await dlg.getByRole('button', { name: 'Save template' }).isEnabled();
        return { ok: save && (w === 'none' ? !isBig && !isStrong : w === 'big' ? isBig && !isStrong : isStrong && !isBig), detail: { isBig, isStrong, save } };
      });
    }
    await a.ctx.close();
  });

  // ------------------------------------------------------------------------------------------------ M
  test('M small doses read exactly', async ({ browser }) => {
    test.skip(!on('M'));
    const d = await ctxUser(browser, F.D.login);
    const page = d.page;
    const P = F.SM;
    const allMeds = async (p: Page) => {
      await p.getByRole('radio', { name: 'All medicines' }).or(p.getByRole('button', { name: 'All medicines' })).first().click({ timeout: 5000 }).catch(() => undefined);
      await p.waitForTimeout(1500);
    };
    const exact = (m: string) => ({ a: /0\.125\s*(mg|milligram)/i.test(m), b: /0\.0625\s*(mg|milligram)/i.test(m), bad: m.match(/(?<![\d.])(0\.12|0\.13|0\.06|0\.063|0\.1|\.125|\.0625|0,125|0,0625)\s*(mg|milligram)\b/gi) ?? [] });
    const good = (x: ReturnType<typeof exact>) => x.a && x.b && !x.bad.length;
    await step(page, 'M', 'server holds 0.125 and 0.0625', async () => {
      const o = await orderOf(P.uuid, /Levo|Amlo/);
      const v = o.map((x: any) => x.dose).sort();
      return { ok: JSON.stringify(v) === '[0.0625,0.125]', detail: v };
    });
    for (const [k, url] of [['summary', '/summary'], ['orders', '/orders'], ['medicines', '/medicines'], ['due', '/medicines?view=due']] as const) {
      await step(page, 'M', `${k}: 0.125 and 0.0625 exact`, async () => {
        await go(page, `/patient/${P.uuid}${url}`, /Levothyroxine/);
        if (k === 'medicines') await allMeds(page);
        const m = await text(page.locator('main'));
        await page.getByText(/0\.0625/).first().scrollIntoViewIfNeeded().catch(() => undefined);
        await sh(page, `M-${k}`);
        const x = exact(m);
        return { ok: good(x), detail: { x, seen: m.match(/.{25}0\.\d+.{20}/g)?.slice(0, 5) } };
      });
    }
    await step(page, 'M', 'Review: 0.0625 Milligram typed, shown as typed, signed, stored as 0.0625', async () => {
      await allergyMode(page, 'notRecorded');
      await newMed(page, F.OR.uuid, 'Levothyroxine', /^Levothyroxine sodium/, '0.0625', { unit: /^Milligram/ });
      await page.getByRole('button', { name: REV }).first().click();
      await page.getByRole('button', { name: /^Sign order$/ }).first().waitFor({ timeout: 15_000 });
      const m = await text(page.locator('main'));
      await sh(page, 'M-review');
      await page.getByRole('button', { name: /^Sign order$/ }).first().click();
      await page.waitForTimeout(3500);
      const stored = (await orderOf(F.OR.uuid, /^Levothyroxine/)).map((x: any) => x.dose);
      return { ok: stored.length === 1 && stored[0] === 0.0625 && /0\.0625/.test(m) && !/0\.06\b|0\.063\b/.test(m), detail: { stored, m: m.slice(0, 400) } };
    });
    await step(page, 'M', 'Order for cosign: 0.0625', async () => {
      await go(page, `/cosign/${P.pend}`, /Ondansetron/);
      const m = await text(page.locator('main'));
      await sh(page, 'M-cosign');
      return { ok: /0\.0625/.test(m), detail: m.slice(0, 500) };
    });
    await step(page, 'M', 'Review medicines sheet: exact', async () => {
      await go(page, `/patient/${P.uuid}/medicines`, /Levothyroxine/);
      await allMeds(page);
      await page.getByRole('button', { name: /Review medicines/ }).first().click();
      const s = page.getByTestId('med-review-sheet');
      await s.waitFor({ timeout: 15_000 });
      await page.waitForTimeout(1500);
      const m = await text(s);
      await sh(page, 'M-med-review');
      await ax(page, 'M', 'medicine review');
      return { ok: good(exact(m)), detail: m.slice(0, 500) };
    });
    await step(page, 'M', 'patient instructions, English, Hindi, print: exact', async () => {
      await go(page, `/patient/${P.uuid}/medicines`, /Levothyroxine/);
      await allMeds(page);
      await page.getByRole('button', { name: /^For the patient/ }).first().click();
      const s = page.getByTestId('patient-instructions');
      await s.waitFor({ timeout: 15_000 });
      await page.waitForTimeout(2500);
      const en = await text(s);
      await page.getByText(/0\.0625/).last().scrollIntoViewIfNeeded().catch(() => undefined);
      await sh(page, 'M-instructions-en');
      await ax(page, 'M', 'patient instructions');
      await s.getByRole('radio', { name: 'हिन्दी' }).click();
      await page.waitForTimeout(1200);
      const hi = await text(s);
      await page.getByText(/0\.0625/).last().scrollIntoViewIfNeeded().catch(() => undefined);
      await sh(page, 'M-instructions-hi');
      const print = async () => {
        await page.getByRole('button', { name: /Print or save PDF/ }).last().click();
        await page.waitForTimeout(1200);
        return flat(((await page.locator('iframe#amrs-rx-print').last().getAttribute('srcdoc').catch(() => '')) ?? '').replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' '));
      };
      const ph = await print();
      const n = (x: string) => /0\.125/.test(x) && /0\.0625/.test(x) && !/0\.12\b|0\.13\b|0\.06\b|0\.063\b/.test(x);
      return { ok: n(en) && n(hi) && n(ph), detail: { en: en.match(/.{30}0\.\d+.{40}/g), hi: hi.match(/.{30}0\.\d+.{40}/g), print: ph.match(/.{30}0\.\d+.{40}/g) } };
    });
    await step(page, 'M', '14 kg child: 0.0625 mg = 0.0045 mg/kg on the form', async () => {
      await newMed(page, F.CH.uuid, 'Levothyroxine', /^Levothyroxine sodium/, '0.0625', { unit: /^Milligram/ });
      const m = await text(page.locator('main'));
      await page.getByText(/mg\/kg|per kg/).first().scrollIntoViewIfNeeded().catch(() => undefined);
      await sh(page, 'M-child');
      await ax(page, 'M', 'child form');
      return { ok: /0\.0045 mg\/kg/.test(m), detail: m.match(/.{60}(mg\/kg|per kg).{40}/)?.[0] };
    });
    await d.ctx.close();
    const n = await ctxUser(browser, F.N.login);
    await step(n.page, 'M', 'Give dose + dose history: exact, screen and spoken label; server value given', async () => {
      const p = n.page;
      await go(p, `/patient/${P.uuid}/medicines?view=due`, /Levothyroxine/);
      const due = await text(p.locator('main'));
      await sh(p, 'M-due-nurse');
      const g = p.getByRole('button', { name: /^(Given|Give): Levothyroxine/ }).first();
      const label = await g.getAttribute('aria-label');
      await g.click();
      await p.getByTestId('dose-sheet').waitFor({ timeout: 15_000 });
      await p.waitForTimeout(1500);
      const s = await text(p.getByRole('dialog').last());
      await sh(p, 'M-give');
      await p.getByRole('dialog').last().getByRole('button', { name: /^(Close|Cancel)/ }).first().click();
      const h = p.getByRole('button', { name: /dose history/i }).first();
      let hist = '(no history row)';
      if (await h.isVisible().catch(() => false)) {
        await h.click();
        await p.waitForTimeout(2000);
        hist = await text(p.getByRole('dialog').last());
        await sh(p, 'M-history');
      }
      return { ok: /0\.0625/.test(s) && good(exact(due)) && /0\.(125|0625)/.test(hist), detail: { label, s: s.slice(0, 400), hist: hist.slice(0, 300) } };
    });
    await n.ctx.close();
  });

  // ------------------------------------------------------------------------------------------------ U
  test('U visit and discharge summary', async ({ browser }) => {
    test.skip(!on('U'));
    const { ctx, page } = await ctxUser(browser, F.D.login);
    for (const kind of ['visit', 'discharge'] as const) {
      await step(page, 'U', `${kind} summary: all results on screen and print, no admission or note text as a result, Share = flagged only`, async () => {
        if (kind === 'visit') {
          await go(page, `/patient/${F.SU.uuid}/visits`);
          await page.getByRole('button', { name: /Visit summary/ }).first().click();
        } else await go(page, `/patient/${F.SU.uuid}/summary?open=discharge-summary`);
        const s = page.getByTestId('visit-summary');
        await s.waitFor({ timeout: 25_000 });
        await page.waitForTimeout(3500);
        const m = await text(s);
        await sh(page, `U-${kind}-top`);
        await s.getByText(/Potassium/i).first().scrollIntoViewIfNeeded().catch(() => undefined);
        await sh(page, `U-${kind}-results`);
        await ax(page, 'U', `${kind} summary`);
        await page.getByRole('button', { name: /^Share/ }).last().click();
        await page.waitForTimeout(800);
        const share: string = (await page.evaluate(() => (window as any).__shared.slice(-1)[0]))?.text ?? '';
        await page.getByRole('button', { name: /Print or save PDF/ }).last().click();
        await page.waitForTimeout(1200);
        const print = flat(((await page.locator('iframe#amrs-rx-print').last().getAttribute('srcdoc').catch(() => '')) ?? '').replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' '));
        const all = (x: string) => ({ k68: /6\.8/.test(x), k42: /4\.2/.test(x), k51: /5\.1/.test(x), hb: /14\.2/.test(x) && /\b14\b/.test(x), text: /Positive/.test(x), na: /140/.test(x), cl: /101/.test(x), creat: /81\.25/.test(x) });
        const res = (x: string) => x.slice(Math.max(0, x.search(/Results|Tests/)), x.search(/Results|Tests/) + 1600);
        const a = all(m), b = all(print);
        const sh1 = { k: /6\.8/.test(share) && /4\.2/.test(share) && /5\.1/.test(share), unflagged: /14\.2|\b140\b|\b101\b/.test(share) };
        return { ok: Object.values(a).every(Boolean) && Object.values(b).every(Boolean) && sh1.k && !sh1.unflagged && !/note words stay out/.test(res(m)), detail: { a, b, sh1, share: share.slice(0, 900), res: res(m).slice(0, 1200), admission: m.match(/.{30}dmission.{40}/g) } };
      });
    }
    await ctx.close();
  });

  // ------------------------------------------------------------------------------------------------ R
  test('R returned alert without a name', async ({ browser }) => {
    test.skip(!on('R'));
    const n = await ctxUser(browser, F.N.login);
    await step(n.page, 'R', 'the only returned order, patient voided then restored on the stock page (name stays voided): whole sentence without a name', async () => {
      const p = n.page;
      const c = JSON.parse(fs.readFileSync(path.join(RUN_OUT, `created-43-v47a-${TAG}.json`), 'utf8'));
      for (const [who, pu] of c.pendingby) {
        const st = (await rest('GET', `agenticmrs/pendingorder/${pu}`, who)).body?.status;
        if (pu !== F.RE.pend && st === 'RETURNED') await rest('POST', `agenticmrs/pendingorder/${pu}/withdraw`, who, { reason: 'VERIFY47A' });
      }
      const r = await rest('POST', `agenticmrs/pendingorder/${F.RE.pend}/return`, F.D.login, { reason: 'Dose please (synthetic)' });
      const alertOf = async () => {
        await go(p, '/tasks', /returned to you/);
        return (await text(p.locator('main'))).match(/(An?|\d+) [^.]{0,80}returned to you\.[^.]*\./)?.[0] ?? '';
      };
      const named = await alertOf();
      const x = await rest('DELETE', `patient/${F.RE.uuid}?reason=VERIFY47A`);
      const gone = await alertOf();
      const adm = await browser.newContext();
      await adm.request.get(`${REST}/session`, { headers: { Authorization: basic('admin', 'Admin123') } });
      const ap = await adm.newPage();
      await ap.goto(`${BASE}/admin/patients/patient.form?patientId=${F.RE.id}`);
      await ap.waitForTimeout(1500);
      await ap.locator('#patientFormVoided input[type="submit"][value="Restore Patient"]').click();
      await ap.waitForLoadState('load');
      await ap.waitForTimeout(1500);
      await adm.close();
      const back = await alertOf();
      await sh(p, 'R-tasks');
      await ax(p, 'R', 'Tasks, returned without a name');
      return { ok: named.includes(F.RE.name) && gone === '' && back === 'An order was returned to you. It was not placed.', detail: { ret: r.status, del: x.status, named, gone, back } };
    });
    await n.ctx.close();
  });

  // ------------------------------------------------------------------------------------------------ G
  test('G Give dose: patient, Save, yesterday', async ({ browser }) => {
    test.skip(!on('G'));
    const { ctx, page, posts } = await ctxUser(browser, F.N.login);
    const P = F.MS ?? F.SM;
    for (const vp of [VP, [360, 640], [844, 390]]) {
      await step(page, 'G', `Give dose at ${vp.join('x')}: name, ID and Save on screen at top and scrolled to the end`, async () => {
        await page.setViewportSize({ width: vp[0], height: vp[1] });
        await go(page, `/patient/${P.uuid}/medicines?view=due`, /Levothyroxine/);
        await page.getByRole('button', { name: /^(Given|Give): / }).first().evaluate((e) => e.scrollIntoView({ block: 'end' })); // clear of the header in landscape
        await page.mouse.wheel(0, 170);
        await page.waitForTimeout(500);
        await page.getByRole('button', { name: /^(Given|Give): / }).first().click();
        const s = page.getByRole('dialog').last();
        await page.getByTestId('dose-sheet').waitFor({ timeout: 15_000 });
        await page.waitForTimeout(1500);
        const see = async () => {
          const out: any = {};
          for (const [k, l] of [['who', page.getByTestId('mar-sheet-who')], ['save', s.getByRole('button', { name: /^Save/ }).first()]] as Array<[string, Locator]>) {
            const b = await l.boundingBox();
            out[k] = Boolean(b && b.y >= -1 && b.y + b.height <= vp[1] + 1 && b.x >= -1 && b.x + b.width <= vp[0] + 1);
          }
          return out;
        };
        const who = await text(page.getByTestId('mar-sheet-who'));
        const top = await see();
        await sh(page, `G-give-${vp.join('x')}-top`);
        await page.evaluate(() => { document.querySelectorAll('[role="dialog"], [role="dialog"] *').forEach((e) => { if (e.scrollHeight > e.clientHeight + 4) e.scrollTop = e.scrollHeight; }); });
        await page.waitForTimeout(400);
        const end = await see();
        await sh(page, `G-give-${vp.join('x')}-end`);
        if (vp === VP) await ax(page, 'G', 'Give dose sheet');
        return { ok: who.includes(P.name) && who.includes(P.ident) && top.who && top.save && end.who && end.save, detail: { who, top, end } };
      });
    }
    await page.setViewportSize({ width: VP[0], height: VP[1] });
    if (F.MS) {
      await step(page, 'G', 'missed dose: "Yesterday 14:30" on the row, in the spoken label and in the sheet', async () => {
        await go(page, `/patient/${P.uuid}/medicines?view=due`, /Levothyroxine/);
        const m = await text(page.locator('main'));
        const labels = await page.locator('main button[aria-label]').evaluateAll((x) => x.map((e) => e.getAttribute('aria-label')).filter((s) => /Levo/.test(s ?? '')));
        await sh(page, 'G-missed-row');
        await ax(page, 'G', 'Medicines due with a missed dose');
        await page.getByRole('button', { name: /^(Given|Give): .*yesterday/i }).or(page.getByRole('button', { name: /^(Given|Give): / })).first().click();
        await page.waitForTimeout(2000);
        const s = await text(page.getByRole('dialog').last());
        await sh(page, 'G-missed-sheet');
        return { ok: /Yesterday 14:30/i.test(m) && labels.some((l) => /yesterday 14:30/i.test(l ?? '')) && /yesterday 14:30/i.test(s), detail: { m: m.slice(0, 500), labels, s: s.slice(0, 500) } };
      });
      await step(page, 'G', 'give it: taps, saved, on the server', async () => {
        await go(page, `/patient/${P.uuid}/summary`, /Medicines due/);
        await zero(page);
        await page.getByRole('button', { name: /^Medicines due/ }).click();
        await page.getByRole('button', { name: /^(Given|Give): / }).first().click({ timeout: 30_000 });
        await page.getByTestId('dose-sheet').waitFor({ timeout: 15_000 });
        await page.waitForTimeout(1500);
        const s = page.getByRole('dialog').last();
        const late = /^Late/.test(await text(page.getByTestId('mar-timing')));
        if (late) await s.getByRole('button', { name: 'Patient away' }).click();
        await s.getByRole('button', { name: /^Save/ }).first().click();
        await page.waitForTimeout(4000);
        const tp = await taps(page);
        const last = posts[posts.length - 1];
        await sh(page, 'G-given');
        const m = await text(page.locator('main'));
        // the record, on the server and in the dose history
        const srv = JSON.stringify((await rest('GET', `encounter/${last?.body?.uuid}?v=full`)).body?.obs?.map((o: any) => o.display ?? '') ?? []);
        await go(page, `/patient/${P.uuid}/medicines?view=due`, /Levothyroxine/);
        await page.getByRole('button', { name: /^Show given and recorded/ }).click();
        await page.getByRole('button', { name: /dose history/i }).first().click();
        await page.waitForTimeout(2000);
        const hist = await text(page.getByRole('dialog').last());
        await sh(page, 'G-history');
        return { ok: last?.status === 201 && tp === (late ? 4 : 3) && /0\.0625/.test(srv) && /0\.0625/.test(hist) && /given/i.test(hist), detail: { srv, hist: hist.slice(0, 300), tp, late, status: last?.status, err: last?.body?.error?.message, m: m.slice(0, 500) } };
      });
    }
    await ctx.close();
  });

  // ------------------------------------------------------------------------------------------------ T
  test('T text 200%', async ({ browser }) => {
    test.skip(!on('T'));
    const d = await ctxUser(browser, F.D.login);
    // the app sets most text in px, so a 200% root font size alone changes little: double every element's own text size
    // (what a phone's text size setting does in a WebView)
    const big = (p: Page) => p.evaluate(() => {
      const els = Array.from(document.querySelectorAll<HTMLElement>('body *'));
      const px = els.map((e) => { const c = getComputedStyle(e); return [parseFloat(c.fontSize), parseFloat(c.lineHeight)]; });
      els.forEach((e, i) => {
        e.style.setProperty('font-size', `${px[i][0] * 2}px`, 'important');
        if (Number.isFinite(px[i][1])) e.style.setProperty('line-height', `${px[i][1] * 2}px`, 'important');
      });
    });
    const wide = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    await step(d.page, 'T', 'header chip at 200%', async () => {
      await go(d.page, `/patient/${F.AL.uuid}/orders`, /Peanuts/);
      await big(d.page);
      await d.page.waitForTimeout(800);
      const chip = await d.page.getByText(/Allergies: Peanuts/).first().boundingBox();
      await sh(d.page, 'T-chip');
      return { ok: (await wide(d.page)) <= 1 && Boolean(chip && chip.x >= 0 && chip.x + chip.width <= VP[0]), detail: { chip } };
    });
    await step(d.page, 'T', 'Review at 200%: no sideways scroll, Sign reachable', async () => {
      await newMed(d.page, F.AL.uuid, 'Esomeprazole', /^Esomeprazole 20mg/, '1');
      await d.page.getByRole('button', { name: REV }).first().click();
      const s = d.page.getByRole('button', { name: /^Sign order$/ }).first();
      await s.waitFor({ timeout: 15_000 });
      await big(d.page);
      await d.page.waitForTimeout(800);
      const b = await s.boundingBox();
      await sh(d.page, 'T-review');
      return { ok: (await wide(d.page)) <= 1 && Boolean(b && b.y + b.height <= VP[1] + 1 && b.x + b.width <= VP[0] + 1), detail: { b } };
    });
    await d.ctx.close();
    const n = await ctxUser(browser, F.N.login);
    await step(n.page, 'T', 'Give dose at 200%: patient, ID, Save on screen', async () => {
      const P = F.MS ?? F.SM;
      await go(n.page, `/patient/${P.uuid}/medicines?view=due`, /Levothyroxine/);
      await n.page.getByRole('button', { name: /^(Given|Give): / }).first().click();
      await n.page.getByTestId('dose-sheet').waitFor({ timeout: 15_000 });
      await big(n.page);
      await n.page.waitForTimeout(1000);
      const w = await n.page.getByTestId('mar-sheet-who').boundingBox();
      const s = await n.page.getByRole('dialog').last().getByRole('button', { name: /^Save/ }).first().boundingBox();
      await sh(n.page, 'T-give');
      return { ok: (await wide(n.page)) <= 1 && Boolean(w && s && w.y >= -1 && s.y + s.height <= VP[1] + 1 && s.y > w.y), detail: { w, s } };
    });
    await n.ctx.close();
  });

  // ------------------------------------------------------------------------------------------------ X
  test('X ordering blocked, supervising doctor on Review', async ({ browser }) => {
    test.skip(!on('X'));
    const y = await ctxUser(browser, F.Y.login);
    await step(y.page, 'X', 'H16 mid-level Review names the supervising doctor; Change opens the sheet and changes it', async () => {
      const p = y.page;
      const s0 = await rest('POST', `agenticmrs/credentialing/provider/${F.X.provider}/ordering`, 'super_admin', { privileges: 'credentialed', reason: 'VERIFY47A synthetic check' });
      const s1 = await rest('POST', 'agenticmrs/me/supervisor', F.Y.login, { supervisor: F.D.provider });
      await newMed(p, F.OR.uuid, 'Ondansetron', /^Ondansetron/, '1');
      await p.getByRole('button', { name: REV }).first().click();
      const box = p.getByTestId('review-supervisor');
      await box.waitFor({ timeout: 15_000 });
      const t0 = await text(box);
      await box.scrollIntoViewIfNeeded();
      await sh(p, 'X-supervisor-review');
      await ax(p, 'X', 'Review with supervising doctor');
      await box.getByRole('button', { name: /^Change supervising doctor, now / }).click();
      const dlg = p.getByRole('dialog', { name: /Who is supervising you today/ });
      await dlg.waitFor({ timeout: 10_000 });
      await dlg.getByRole('button', { name: /^Change/ }).first().click(); // the sheet opens on the current doctor: a second Change
      await dlg.getByRole('combobox').first().fill('Blocked-Forty');
      await p.getByRole('option', { name: new RegExp(esc(F.X.name)) }).first().click();
      await sh(p, 'X-supervisor-sheet');
      await dlg.getByRole('button', { name: /^Save/ }).first().click();
      await p.waitForTimeout(2500);
      const t1 = await text(box);
      await sh(p, 'X-supervisor-changed');
      const sign = await p.getByRole('button', { name: /^Sign order$/ }).first().isEnabled().catch(() => null);
      const srv = (await rest('GET', 'agenticmrs/me/supervisor', F.Y.login)).body;
      return { ok: t0.includes(F.D.name) && t1.includes(F.X.name) && sign === true && JSON.stringify(srv).includes(F.X.provider), detail: { set: [s0.status, s1.status], t0, t1, sign } };
    });
    await y.ctx.close();
    const off = await rest('POST', `agenticmrs/credentialing/provider/${F.X.provider}/ordering`, 'super_admin', { privileges: 'not_credentialed', reason: 'VERIFY47A synthetic check' });
    rec('X', 'admin marks generated doctor X not credentialed', off.status < 300, { status: off.status, err: off.body?.error?.message });
    const x = await ctxUser(browser, F.X.login);
    const page = x.page;
    await step(page, 'X', 'blocked: banner says why and who turns it on; Review order off; says Refer still works', async () => {
      await go(page, `/patient/${F.OR.uuid}/orders/new`, /Ordering/);
      const b = await text(page.getByTestId('ordering-blocked'));
      const en = await page.getByRole('button', { name: REV }).first().isEnabled();
      await sh(page, 'X-blocked');
      await ax(page, 'X', 'New order blocked');
      return { ok: !en && /ask your clinic admin/.test(b) && /You can still refer the patient: tap Refer\./.test(b), detail: { b, en, main: (await text(page.locator('main'))).slice(-200) } };
    });
    await step(page, 'X', 'blocked: Refer really saves (visit note on the server)', async () => {
      await page.getByRole('radio', { name: /^Refer/ }).click();
      await page.getByLabel(/^(Refer )?to$/i).fill('Zzvk Cardiology, District Hospital (synthetic)');
      await page.getByLabel('Reason for referral').fill('Zzvk chest pain review (synthetic)');
      await sh(page, 'X-refer-form');
      await page.getByRole('button', { name: 'Save referral' }).click();
      await page.getByText('Referral saved in this visit’s notes.').first().waitFor({ timeout: 20_000 });
      await sh(page, 'X-refer-saved');
      const e = (await rest('GET', `encounter?patient=${F.OR.uuid}&v=custom:(uuid,encounterType:(display),obs:(value))&limit=50`)).body?.results ?? [];
      return { ok: e.some((q: any) => /Zzvk Cardiology/.test(JSON.stringify(q.obs))), detail: { posts: x.posts.map((q) => [q.url, q.status]) } };
    });
    await step(page, 'X', 'blocked: Request a consult really sends; the receiver sees it', async () => {
      await go(page, `/patient/${F.OR.uuid}/orders/new`, /Ordering/);
      await page.getByRole('radio', { name: /^Refer/ }).click();
      await page.getByRole('button', { name: 'Request a consult' }).first().click();
      await page.waitForURL(/consults\/new/, { timeout: 15_000 });
      await page.getByRole('radio', { name: 'A colleague' }).click();
      await page.getByRole('combobox', { name: 'Colleague' }).fill('Cosigner-Forty');
      await page.getByRole('option', { name: new RegExp(esc(F.D.name)) }).first().click();
      await page.getByLabel('Question (required)').fill('Zzvk VERIFY47A please advise (synthetic)');
      await sh(page, 'X-consult-form');
      await page.getByRole('button', { name: 'Send consult request' }).last().click();
      const t = page.getByText(/^Consult request sent to /).first();
      await t.waitFor({ timeout: 20_000 });
      const post = x.posts.filter((q) => /^agenticmrs\/consult$/.test(q.url)).pop();
      const uuid = post?.sent?.uuid;
      reg('consultby', [F.X.login, uuid]);
      const inbox = JSON.stringify((await rest('GET', 'agenticmrs/consult?assignee=me', F.D.login)).body ?? '');
      return { ok: post?.status < 300 && inbox.includes(uuid), detail: { toast: await text(t), status: post?.status } };
    });
    await step(page, 'X', 'H21 blocked doctor on Order for cosign: dose notice says "return it", never "tap Edit and cosign"', async () => {
      await go(page, `/cosign/${F.OR.pendX}`, /cosign/i);
      const m = await text(page.locator('main'));
      await page.getByText(/tablets per dose/).first().scrollIntoViewIfNeeded().catch(() => undefined);
      await sh(page, 'X-cosign-blocked');
      await ax(page, 'X', 'Order for cosign, blocked');
      const en = await page.getByRole('button', { name: 'Cosign', exact: true }).isEnabled().catch(() => null);
      return { ok: /To correct it, return it to /.test(m) && !/tap Edit and cosign/.test(m) && en === false, detail: { en, m: m.slice(0, 700) } };
    });
    await x.ctx.close();
    void BASE;
  });
});
