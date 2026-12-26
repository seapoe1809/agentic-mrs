/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * ui-tester VERIFY52-A, new part (episodes 1.9.10, bundle c55474649748). SYNTHETIC only; staff from tools/verify47a_data.py setup <tag>.
 *  C Review notice of an unconfirmed template (BUG-0541)   D dispensing: unfinished, closed, stopped, all given, changed meanwhile, parts, refill (BUG-0542)
 *  P every paper with each part failing or held, the saved note (BUG-0545)   K Try again, words for one, axe (BUG-0543)   the parts below are from VERIFY51-A
 *  B phone Back on a page opened first: menu, every kind of sheet, nested, during a save, second Back (BUG-0510)
 *  U "Not finished": pause, close, dispense whose second step was lost, also after a reload and on a second phone (BUG-0510)
 *  T two active template versions, old lists, slow / failing / lost answer (BUG-0527)   O Review order, completed orders, checkout
 *  S landscape bars, 100% and 200% text (BUG-0514)   F today, ward, queue, checklists with reads held or failing (BUG-0511, 0513, 0529)
 *  G long name, pill, dark tabs, toast place, Call next (BUG-0515, 0516, 0517, 0533)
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
    duration: 5, durationUnits: C(1072), quantity: 10, quantityUnits: C(1513), numRefills: 0, asNeeded: false, instructions: 'VERIFY52A (synthetic)' };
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
  const r = await rest('POST', 'agenticmrs/pendingorder', F.N.login, { uuid: u, cosigner: cosigner.provider, note: 'VERIFY52A (synthetic)', basket: { patient: p.uuid, encounterType: ET_ORDER, visit: p.visit, location: OUTPATIENT, encounterProviders: [{ provider: F.N.provider, encounterRole: CLIN }], obs: [], orders: [l] } });
  if (r.status >= 300) throw new Error(`fixture ask ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
  reg('pendingby', [F.N.login, u]);
  return u;
}

const PEN = C(162297);
async function pt(api: any): Promise<Pt & { visit: string }> { const p = await restPatient(api, { visit: true }); append('v52-patients.jsonl', { uuid: p.uuid, name: p.name }); return p as any; }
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

const HOST = REST.replace('/rest/v1', '');
const N0 = (page: Page) => page.evaluate(() => [location.href.slice(-60), history.length, (history.state as any)?.idx ?? null]).catch(() => ['left']);
const inApp = (page: Page) => /agenticmrs/.test(page.url());
const dialogs = (page: Page) => page.getByRole('dialog').count();
const back = async (page: Page) => { await page.goBack({ timeout: 4000, waitUntil: 'commit' }).catch(() => null); await page.waitForTimeout(900); };
/** Back until the app is left; how often, and whether a sheet came back on the way */
async function leaveAll(page: Page, max = 8) {
  const seen: any[] = [];
  for (let i = 1; i <= max; i++) { await back(page); if (!inApp(page)) return { n: i, seen, left: true }; seen.push([page.url().split('agenticmrs')[1], await dialogs(page)]); }
  return { n: max, seen, left: false };
}
async function fhirDisp(api: any, p: any): Promise<any[]> {
  const b = await (await api.get(`${HOST}/fhir2/R4/MedicationRequest?patient=${p.uuid}&_revinclude=MedicationDispense:prescription&_count=100`)).json();
  return (b.entry ?? []).map((e: any) => e.resource).filter((r: any) => r.resourceType === 'MedicationDispense');
}
/** "<last dispense event> <fulfiller status>" of the Ondansetron order */
async function rxState(api: any, p: any) {
  const ds = (await fhirDisp(api, p)).sort((a, b) => String(a.whenHandedOver).localeCompare(String(b.whenHandedOver)));
  const o = (await REP(`order?patient=${p.uuid}&v=custom:(display,fulfillerStatus,action)`)).results.find((x: any) => /Ondansetron/.test(x.display));
  return `${ds[ds.length - 1]?.status ?? 'none'} ${o?.fulfillerStatus ?? '-'}`;
}
async function pauseIn(g: Page, word: 'Pause' | 'Close') {
  const s = g.getByRole('dialog').last();
  await s.getByRole('button', { name: word === 'Pause' ? /^Pause/ : /^Close (prescription|order)|^Close$/ }).last().click();
  await g.waitForTimeout(1200);
  const r = s.getByRole('radio').first(); const c = s.getByRole('group').getByRole('button').first(); const sel = s.locator('select').first();
  if (await r.count()) await r.click(); else if (await sel.count()) await sel.selectOption({ index: 1 }); else await c.click();
  await g.waitForTimeout(300);
  await s.getByRole('button', { name: word === 'Pause' ? 'Confirm pause' : 'Confirm close' }).click();
}
test.describe(`VERIFY52A new ${CFG}`, () => {
  // ---------------- VERIFY52-A ----------------
  const shareStub = (page: Page) => page.addInitScript(() => { (window as any).__shared = []; Object.defineProperty(navigator, 'share', { configurable: true, value: async (d: any) => { (window as any).__shared.push(`${d.title ?? ''} ${d.text ?? ''}`); } }); });
  const paperOf = (page: Page) => page.evaluate(() => { const f = document.getElementById('amrs-rx-print') as HTMLIFrameElement | null; const t = f?.contentDocument?.body?.innerText?.replace(/\s+/g, ' ') ?? ''; return { t, html: f?.srcdoc ?? '' }; });

  test('C the Review notice of a template that could not be confirmed', async ({ browser }) => {
    test.skip(!on('C')); test.setTimeout(1_500_000);
    const api = await adminApi(); const p = await pt(api); const SA = 'super_admin'; const OTRE = /ordertemplates\/orderTemplate/;
    const dr = (await REP('drug?q=Ondansetron&v=custom:(uuid,display,concept:(uuid))')).results.find((x: any) => x.display.startsWith('Ondansetron')); const WBC = (await REP('concept?q=white%20blood%20cells&v=custom:(uuid,display)')).results.find((x: any) => /^White blood cells$/i.test(x.display))?.uuid;
    const fq = (await REP('orderfrequency?v=custom:(uuid,display,concept:(uuid))')).results.find((x: any) => x.display === 'Twice daily');
    for (const kind of ['drug', 'lab'] as const) for (const ans of ['slow', 'fail', 'lost', 'normal'] as const) {
      const [OLD] = kind === 'drug' ? [8] : ['Old words']; const n = `Synthetic 52 ${TAG} ${kind} c${Date.now().toString(36).slice(-5)}`;
      const tpl = kind === 'drug' ? { type: 'https://openmrs.org/order/template/drug/simple/v1', dosingType: 'org.openmrs.SimpleDosingInstructions', dosingInstructions: { dose: [{ value: OLD, default: true }], units: [{ valueCoded: C(1513), value: 'Tablet', default: true }], route: [{ valueCoded: C(160240), value: 'Oral', default: true }], frequency: [{ valueCoded: fq.concept?.uuid ?? fq.uuid, value: 'Twice daily', default: true }] }, agenticmrs: { v: 1, duration: 5, durationUnits: C(1072) } } : { type: 'agenticmrs/order/template/test/v1', agenticmrs: { v: 1, kind, urgency: 'ROUTINE', instructions: OLD, replaces: null } };
      const a = (await rest('POST', 'ordertemplates/orderTemplate', SA, { name: n, description: 'Synthetic', template: JSON.stringify(tpl), concept: kind === 'drug' ? dr.concept.uuid : WBC, ...(kind === 'drug' ? { drug: dr.uuid } : {}) })).body.uuid;
      const d = await ctxUser(browser, F.D.login); const page = d.page; page.setDefaultTimeout(9000); 
      await step(page, 'C', `${kind}, check ${ans}: Review ${ans === 'normal' ? 'says nothing' : 'says it may be old'}; stays after another field is edited, goes by confirming or a new dose; Sign on all the time`, async () => {
        await go(page, `/patient/${p.uuid}/orders/new`); if (kind === 'drug') { await page.getByRole('radio', { name: 'Meds' }).click(); await page.getByRole('searchbox', { name: 'Search medicines' }).fill('Ondansetron'); await page.getByRole('radio', { name: /^Ondansetron/ }).first().click(); } else { await page.getByRole('radio', { name: 'Labs' }).click(); await page.getByRole('searchbox', { name: 'Search tests' }).fill('white blood'); await page.getByRole('radio', { name: /^White blood cells/ }).or(page.getByRole('button', { name: /^White blood cells/ })).first().click(); }
        await page.waitForTimeout(1500); if (ans !== 'normal') await page.route(OTRE, async (r) => { if (ans === 'fail') return r.fulfill({ status: 500, body: '{}' }); if (ans === 'lost') { await r.fetch().catch(() => null); return r.abort(); } await new Promise((f) => setTimeout(f, 9000)); return r.fallback().catch(() => undefined); });
        const t0 = Date.now(); await page.getByRole('group', { name: 'Templates (tap to fill in)' }).getByRole('button', { name: new RegExp(n) }).first().click(); const val = () => (kind === 'drug' ? page.getByLabel('Dose', { exact: true }) : page.getByLabel(/^Instructions/)).first().inputValue({ timeout: 3000 }).catch(() => '?');
        while (Date.now() - t0 < 6000 && (await val()) !== String(OLD)) await page.waitForTimeout(40); const o: any = { ms: Date.now() - t0, v: await val() };
        if (kind === 'drug') { await pick(page, 'How often', /(Twice daily|BID|BD)/i).catch(() => undefined); await pick(page, 'For how long', /^5 days$/).catch(() => undefined); }
        await page.waitForTimeout(400); await review(page); const note = () => page.getByTestId('review-template').count(); const signOn = () => page.getByRole('button', { name: /^Sign( \d+)?( orders?)?$/ }).first().isEnabled({ timeout: 2000 }).catch(() => null);
        o.note = [await note(), await signOn()]; o.words = o.note[0] ? await text(page.getByTestId('review-template')) : ''; await sh(page, `V52-C-${kind}-${ans}`);
        const edit = async (f: () => Promise<unknown>) => { await page.getByRole('button', { name: /^Edit/ }).first().click(); await page.waitForTimeout(700); await f(); await page.waitForTimeout(400); await page.getByRole('button', { name: /^(Review|Save|Update|Done).*/ }).last().click(); await page.waitForTimeout(1200); };
        if (o.note[0]) {
          await edit(() => (kind === 'drug' ? page.getByLabel(/^Instructions|Notes/).first().fill('with water') : page.getByRole('radio', { name: 'STAT' }).first().click())); o.afterOther = [await note(), await signOn()];
          if (ans === 'fail') { await edit(() => (kind === 'drug' ? page.getByLabel('Dose', { exact: true }).fill('4') : page.getByLabel(/^Instructions/).first().fill('New words typed'))); o.how = 'dose/text change'; } else if (ans === 'slow') { await page.getByRole('button', { name: /^The (dose|text) is right$/ }).click(); await page.waitForTimeout(400); o.how = 'confirm'; } else o.how = 'left as it is';
          o.gone = [await note(), await signOn()];
        }
        const before = (await REP(`order?patient=${p.uuid}&v=custom:(uuid)&limit=100`)).results.length; await zero(page); await page.getByRole('button', { name: /^Sign( \d+)?( orders?)?$/ }).first().click(); await page.waitForTimeout(4000); const after = (await REP(`order?patient=${p.uuid}&v=custom:(uuid,display,instructions)&limit=100`)).results; o.placed = after.length - before; o.signTaps = await taps(page); o.last = after.map((x: any) => [x.display, x.instructions]).slice(-3); o.sent = JSON.stringify(after).includes('old version');
        return { ok: o.v === String(OLD) && (ans === 'normal' ? !o.note[0] && o.ms < 1500 : o.note[0] === 1 && o.afterOther[0] === 1 && o.afterOther[1] && o.gone[0] === (ans === 'lost' ? 1 : 0)) && o.note[1] === true && o.placed === 1 && !o.sent, detail: o };
      });
      await page.unrouteAll({ behavior: 'ignoreErrors' }); await d.ctx.close(); await rest('DELETE', `ordertemplates/orderTemplate/${a}?reason=synthetic`, SA); await wipe(p, 'Ondansetron');
      if (kind === 'lab') for (const x of (await REP(`order?patient=${p.uuid}&v=custom:(uuid,display,dateStopped)&limit=100`)).results.filter((q: any) => /White/.test(q.display) && !q.dateStopped)) await rest('DELETE', `order/${x.uuid}?reason=synthetic`, 'admin');
    }
    await sweep(api, 'V52 C');
  });

  test('D dispensing: unfinished, closed, stopped, all given, changed meanwhile, parts, refill', async ({ browser }) => {
    test.skip(!on('D')); test.setTimeout(1_800_000);
    const api = await adminApi(); const S = (g: Page) => g.getByRole('dialog').last();
    const open = async (login = 'pharmacist') => { const d = await ctxUser(browser, login); d.page.setDefaultTimeout(9000); await go(d.page, '/dispensing'); await d.page.waitForTimeout(3000); return d; };
    const row = (g: Page, p: any) => g.locator('#amrs-main').getByRole('button', { name: new RegExp(`Open Ondansetron.*${p.name}`) }).first();
    const show = async (g: Page, p: any, tabs = [/^To dispense/, /^Paused/, /^Dispensed/, /^Closed/]) => { for (const t of tabs) { if (await row(g, p).isVisible().catch(() => false)) break; await g.locator('#amrs-main').getByRole('button', { name: t }).first().click().catch(() => undefined); await g.waitForTimeout(900); } await row(g, p).click(); await g.waitForTimeout(1800); };
    const btns = async (g: Page) => (await S(g).getByRole('button').evaluateAll((bs) => bs.map((b: any) => `${(b.innerText || b.getAttribute('aria-label') || '').trim()}${b.disabled || b.getAttribute('aria-disabled') === 'true' ? ' (off)' : ''}`))).filter(Boolean);
    const has = (b: string[], re: RegExp) => b.some((x) => re.test(x));
    const give = async (g: Page, q?: string) => { await S(g).getByRole('button', { name: /^Dispense( again)?$/ }).last().click(); await g.waitForTimeout(700); if (q) await S(g).getByLabel(/^Quantity to dispense/).fill(q); await S(g).getByRole('button', { name: /^Dispense$/ }).last().click(); await g.waitForTimeout(3500); };
    const recs = async (p: any) => (await fhirDisp(api, p)).map((x: any) => `${x.status} ${x.quantity?.value ?? ''}`.trim()).sort();
    const done = (r: string[]) => r.filter((x) => /^completed/.test(x)).length;
    const fresh = async () => { const p = await pt(api); await sign(p, 'Ondansetron'); return p; };

    for (const kind of ['pause', 'close', 'dispense'] as const) {
      const p = await fresh(); const d = await open(); const page = d.page;
      await step(page, 'D', `${kind} not finished: second phone has one main button, "Update status"; it sends only the status`, async () => {
        if (kind === 'dispense') { await show(page, p); await pauseIn(page, 'Pause'); await page.waitForTimeout(3500); await page.keyboard.press('Escape'); await page.waitForTimeout(500); }
        await page.route(/MedicationRequest/, (r) => (r.request().method() === 'PATCH' ? r.abort() : r.fallback())); await show(page, p); if (kind === 'dispense') await give(page); else await pauseIn(page, kind === 'pause' ? 'Pause' : 'Close'); await page.waitForTimeout(4500);
        const o: any = { s0: await rxState(api, p), r0: await recs(p) }; const e = await open(); const g = e.page; await show(g, p); o.b = await btns(g); o.t = (await text(S(g))).slice(0, 420); await sh(g, `V52-D-unf-${kind}`); const w: string[] = []; g.on('request', (q) => { if (q.method() !== 'GET' && /MedicationRequest|MedicationDispense/.test(q.url())) w.push(q.method()); });
        await S(g).getByRole('button', { name: 'Update status' }).last().click(); await g.waitForTimeout(4500); o.w = w; o.s1 = await rxState(api, p); o.r1 = await recs(p); await g.keyboard.press('Escape'); await g.waitForTimeout(500); await show(g, p); o.b2 = await btns(g); o.t2 = (await text(S(g))).slice(0, 420); await e.ctx.close();
        return { ok: has(o.b, /^Update status$/) && !has(o.b, /^(Dispense|Pause|Close pres)/) && w.join() === 'PATCH' && o.r0.length === o.r1.length && has(o.b2, /^Dispense/) === (kind === 'pause'), detail: o };
      });
      await page.unrouteAll({ behavior: 'ignoreErrors' }); await d.ctx.close();
    }
    for (const kind of ['closed', 'stopped', 'fully supplied', 'paused'] as const) for (const when of ['old row opened after it', 'step open meanwhile'] as const) {
      const p = await fresh(); const d = await open(); const page = d.page;
      await step(page, 'D', `${kind} on another phone, ${when}: no dispense, and it is said`, async () => {
        if (when !== 'old row opened after it') { await show(page, p); await S(page).getByRole('button', { name: /^Dispense/ }).last().click(); await page.waitForTimeout(600); } else await row(page, p).waitFor();
        if (kind === 'stopped') await wipe(p, 'Ondansetron'); else { const e = await open(); await show(e.page, p); if (kind === 'fully supplied') await give(e.page); else await pauseIn(e.page, kind === 'closed' ? 'Close' : 'Pause'); await e.page.waitForTimeout(3500); await e.ctx.close(); }
        const o: any = { r0: await recs(p) }; if (when === 'old row opened after it') { await row(page, p).click({ timeout: 5000 }).catch(() => { o.row = 'gone from the list'; }); await page.waitForTimeout(2500); } else { await S(page).getByRole('button', { name: /^Dispense$/ }).last().click().catch(() => { o.btn = 'gone'; }); await page.waitForTimeout(3500); }
        o.b = await dialogs(page) ? await btns(page) : []; o.t = await dialogs(page) ? (await text(S(page))).slice(0, 520) : ''; await sh(page, `V52-D-${kind.replace(' ', '')}-${when.slice(0, 3)}`); o.r1 = await recs(p);
        return { ok: o.r0.join() === o.r1.join() && (kind === 'paused' ? /Paused/.test(o.t) : !has(o.b, /^Dispense/)) && (when[0] === 'o' || /changed on another phone/.test(o.t)), detail: o };
      });
      await d.ctx.close();
    }
    { const p = await fresh(); const d = await open(); const page = d.page;
      await step(page, 'D', 'normal dispense: 3 taps, the list does not wait', async () => { await row(page, p).waitFor(); await zero(page); const n: string[] = []; page.on('request', (q) => { if (/MedicationRequest|MedicationDispense/.test(q.url())) n.push(q.method()); }); await row(page, p).click(); const t0 = Date.now(); await S(page).getByRole('button', { name: /^Dispense$/ }).last().click(); const on1 = Date.now() - t0; await page.waitForTimeout(400); await S(page).getByRole('button', { name: /^Dispense$/ }).last().click(); await page.waitForTimeout(4000); return { ok: (await taps(page)) === 3 && done(await recs(p)) === 1, detail: { on1, n, taps: await taps(page), r: await recs(p) } }; });
      await step(page, 'D', 'fully supplied, own phone after a reload: "whole quantity is dispensed", no Dispense', async () => { await go(page, '/dispensing'); await page.waitForTimeout(2500); await show(page, p, [/^Dispensed/]); const b = await btns(page); const t = await text(S(page)); await sh(page, 'V52-D-full'); return { ok: !has(b, /^Dispense/) && /whole quantity is dispensed/i.test(t), detail: { b, t: t.slice(0, 500) } }; });
      await d.ctx.close(); }
    { const p = await fresh(); const d = await open(); const page = d.page;
      await step(page, 'D', 'a part (4 of 10), a second part (6), then none', async () => { const o: any = {}; await show(page, p); await give(page, '4'); o.r1 = await recs(p); await go(page, '/dispensing'); await page.waitForTimeout(2500); await show(page, p); o.b1 = await btns(page); await S(page).getByRole('button', { name: /^Dispense( again)?$/ }).last().click(); await page.waitForTimeout(600); o.prefill = await S(page).getByLabel(/^Quantity to dispense/).inputValue(); await S(page).getByLabel(/^Quantity to dispense/).fill('6'); await S(page).getByRole('button', { name: /^Dispense$/ }).last().click(); await page.waitForTimeout(3500); o.r2 = await recs(p); await go(page, '/dispensing'); await page.waitForTimeout(2500); await show(page, p); o.b2 = await btns(page); return { ok: o.r1.join() === 'completed 4' && done(o.r2) === 2 && !has(o.b2, /^Dispense/), detail: o }; });
      await d.ctx.close(); }
    { const p = await pt(api); const l = { ...(await line(p.uuid, F.D.provider, 'Ondansetron')), numRefills: 1 }; const r = await rest('POST', 'encounter', F.D.login, { patient: p.uuid, encounterType: ET_ORDER, visit: p.visit, location: OUTPATIENT, encounterProviders: [{ provider: F.D.provider, encounterRole: CLIN }], orders: [l] }); const d = await open(); const page = d.page;
      await step(page, 'D', 'one refill: 10, then 10 again, then none', async () => { const o: any = { st: r.status }; await show(page, p); await give(page); o.r1 = await recs(p); await go(page, '/dispensing'); await page.waitForTimeout(2500); await show(page, p); o.b1 = await btns(page); await give(page); o.r2 = await recs(p); await go(page, '/dispensing'); await page.waitForTimeout(2500); await show(page, p); o.b2 = await btns(page); o.t = (await text(S(page))).slice(0, 300); return { ok: done(o.r1) === 1 && has(o.b1, /^Dispense/) && done(o.r2) === 2 && !has(o.b2, /^Dispense/), detail: o }; });
      await d.ctx.close(); }
    for (const how of ['fail', 'held'] as const) { const p = await fresh(); const d = await open(); const page = d.page;
      await step(page, 'D', `the check at opening ${how}: said, Dispense still works, one record`, async () => { await row(page, p).waitFor(); await page.route(/MedicationRequest\?encounter=/, (r) => (how === 'fail' ? r.abort() : undefined)); await row(page, p).click(); await page.waitForTimeout(5500); const o: any = { t: (await text(S(page))).slice(0, 400), b: await btns(page) }; await sh(page, `V52-D-check-${how}`); await give(page); await page.waitForTimeout(4500); o.r = await recs(p); return { ok: /Could not check if this prescription was changed/.test(o.t) && done(o.r) === 1, detail: o }; });
      await page.unrouteAll({ behavior: 'ignoreErrors' }); await d.ctx.close(); }
    await sweep(api, 'V52 D');
  });

  test('E after a part: what the next dispense suggests, and more than ordered', async ({ browser }) => {
    test.skip(!on('E')); test.setTimeout(300_000); const api = await adminApi(); const p = await pt(api); await sign(p, 'Ondansetron'); const d = await ctxUser(browser, 'pharmacist'); const page = d.page; page.setDefaultTimeout(9000); const S = page.getByRole('dialog').last(); const row = page.locator('#amrs-main').getByRole('button', { name: new RegExp(`Open Ondansetron.*${p.name}`) }).first();
    const find = async () => { await go(page, '/dispensing'); await page.waitForTimeout(3000); for (const t of [/^To dispense/, /^Dispensed/]) { if (await row.isVisible().catch(() => false)) break; await page.locator('#amrs-main').getByRole('button', { name: t }).first().click(); await page.waitForTimeout(900); } await row.click(); await page.waitForTimeout(1800); };
    await step(page, 'E', '4 of 10 given: the next dispense suggests 6, or warns before 14 of 10', async () => { const o: any = {}; await find(); await S.getByRole('button', { name: /^Dispense/ }).last().click(); await S.getByLabel(/^Quantity to dispense/).fill('4'); await S.getByRole('button', { name: /^Dispense$/ }).last().click(); await page.waitForTimeout(3500); await find(); await S.getByRole('button', { name: /^Dispense/ }).last().click(); await page.waitForTimeout(700); o.prefill = await S.getByLabel(/^Quantity to dispense/).inputValue(); o.t = await text(S); await sh(page, 'V52-E-second-part'); await S.getByRole('button', { name: /^Dispense$/ }).last().click(); await page.waitForTimeout(3500); o.after = (await dialogs(page)) ? (await text(S)).slice(0, 300) : (await text(page.getByTestId('toast-place'))); o.r = (await fhirDisp(api, p)).map((x: any) => x.quantity?.value); return { ok: o.prefill === '6' || o.r.reduce((a: number, b: number) => a + b, 0) <= 10, detail: o }; });
    await d.ctx.close(); await sweep(api, 'V52 E');
  });

  test('H Hindi papers with a gap, refused diagnosis words', async ({ browser }) => {
    test.skip(!on('H')); test.setTimeout(400_000); const api = await adminApi(); const p = await pt(api); await givePen(p); await sign(p, 'Ondansetron');
    for (const [n, re] of [['nothing', null], ['medicines', /MedicationRequest|\/order\?/], ['allergies', /AllergyIntolerance|\/allergy|allergyStatus/i]] as Array<[string, RegExp | null]>) for (const u of ['discharge-summary', 'visit-summary']) {
      const d = await ctxUser(browser, F.D.login); const page = d.page; page.setDefaultTimeout(8000); await shareStub(page);
      await step(page, 'H', `Hindi ${u}, ${n} failed`, async () => { if (re) await page.route(/\/ws\//, (r) => (r.request().method() === 'GET' && re.test(r.request().url()) ? r.fulfill({ status: 500, contentType: 'application/json', body: '{}' }) : r.fallback())); await go(page, `/patient/${p.uuid}/summary?open=${u}`); await page.waitForTimeout(6000); const s = page.getByRole('dialog').last(); await s.getByText('हिन्दी', { exact: true }).first().click(); await page.waitForTimeout(800); await sh(page, `V52-H-${u}-${n}`); await s.getByRole('button', { name: /^Print or save PDF/ }).first().click(); await page.waitForTimeout(1200); const t = (await paperOf(page)).t; await s.getByRole('button', { name: /^Share/ }).first().click().catch(() => undefined); await page.waitForTimeout(800); const sh2 = (await page.evaluate(() => (window as any).__shared ?? [])).join(' '); return { ok: /[\u0900-\u097F]/.test(t), detail: { t, shared: sh2 } }; });
      await page.unrouteAll({ behavior: 'ignoreErrors' }); await d.ctx.close();
    }
    const d = await ctxUser(browser, F.D.login); const g = d.page; g.setDefaultTimeout(8000);
    await step(g, 'H', 'BUG-0543: a refused diagnosis says "Diagnosis was not saved"', async () => { await g.route(/patientdiagnos|\/encounterdiagnos|\/condition/i, (r) => (r.request().method() === 'POST' ? r.fulfill({ status: 400, contentType: 'application/json', body: '{"error":{"message":"synthetic"}}' }) : r.fallback())); await go(g, `/patient/${p.uuid}/notes/new`); await g.waitForTimeout(2500); await g.getByLabel(/^Assessment/).first().fill('Synthetic'); await g.getByLabel(/Search diagnoses/i).first().fill('Asthma'); await g.waitForTimeout(2500); await g.getByRole('radio', { name: /Asthma/ }).or(g.getByRole('group', { name: 'Matching diagnoses' }).getByRole('button', { name: /Asthma/ })).first().click(); await g.getByRole('button', { name: 'Save note' }).click(); await g.waitForTimeout(3500); await sh(g, 'V52-H-dx'); const t = (await text(g.locator('body'))).match(/[^.]*(iagnos[ei]s)[^.]*not saved[^.]*/gi); return { ok: !!t && /Diagnosis was not saved/.test(t.join(' ')) && !/Diagnoses was/.test(t.join(' ')), detail: { t } }; });
    await d.ctx.close(); await sweep(api, 'V52 H');
  });

  test('J refused diagnosis: words', async ({ browser }) => {
    test.skip(!on('J')); test.setTimeout(400_000); const api = await adminApi(); const p = await pt(api); await givePen(p); await sign(p, 'Ondansetron');
    const d = await ctxUser(browser, F.D.login); const g = d.page; g.setDefaultTimeout(8000);
    await step(g, 'J', 'BUG-0543: a refused diagnosis says "Diagnosis was not saved"', async () => { const posts: string[] = []; g.on('response', (r) => { if (r.request().method() === 'POST' && /\/ws\//.test(r.url())) posts.push(`${r.status()} ${r.url().split('/ws/')[1]} ${(r.request().postData() ?? '').slice(0, 160)}`); }); await g.route(/patientdiagnos|\/encounterdiagnos|\/condition/i, (r) => (r.request().method() === 'POST' ? r.fulfill({ status: 400, contentType: 'application/json', body: '{"error":{"message":"synthetic"}}' }) : r.fallback())); await go(g, `/patient/${p.uuid}/notes/new`); await g.waitForTimeout(2500); await g.getByLabel(/^Assessment/).first().fill('Synthetic'); await g.getByLabel(/Search diagnoses/i).first().fill('Asthma'); await g.waitForTimeout(2500); await g.getByRole('radio', { name: /Asthma/ }).or(g.getByRole('group', { name: 'Matching diagnoses' }).getByRole('button', { name: /Asthma/ })).first().click(); await g.getByRole('button', { name: 'Save note' }).click(); const seen: string[] = []; for (let k = 0; k < 14; k++) { seen.push(await text(g.locator('body'))); await g.waitForTimeout(500); } await sh(g, 'V52-J-dx'); const t = seen.join(' ').match(/[^.]*(iagnos[ei]s)[^.]*not saved[^.]*/gi); return { ok: !!t && /Diagnosis was not saved/.test(t.join(' ')) && !/Diagnoses was/.test(t.join(' ')), detail: { t: t?.slice(0, 2), posts } }; });
    await d.ctx.close(); await sweep(api, 'V52 J');
  });

  test('X what is left to dispense (BUG-0570)', async ({ browser }) => {
    test.skip(!on('X')); test.setTimeout(1_200_000); const api = await adminApi(); const S = (g: Page) => g.getByRole('dialog').last(); const drug = 'Ondansetron';
    const open = async () => { const d = await ctxUser(browser, 'pharmacist'); d.page.setDefaultTimeout(9000); await go(d.page, '/dispensing'); await d.page.waitForTimeout(3000); return d; };
    const row = (g: Page, p: any, n = drug) => g.locator('#amrs-main').getByRole('button', { name: new RegExp(`Open ${n}.*${p.name}`) }).first();
    const show = async (g: Page, p: any, n = drug) => { for (const t of [/^To dispense/, /^Dispensed/]) { if (await row(g, p, n).isVisible().catch(() => false)) break; await g.locator('#amrs-main').getByRole('button', { name: t }).first().click().catch(() => undefined); await g.waitForTimeout(900); } await row(g, p, n).click(); await g.waitForTimeout(1800); };
    const again = async (g: Page, p: any, n = drug) => { await go(g, '/dispensing'); await g.waitForTimeout(2500); await show(g, p, n); };
    const qf = (g: Page) => S(g).getByLabel(/^Quantity to dispense/); const conf = (g: Page) => S(g).getByRole('button', { name: /^Dispense$/ }).last();
    const st = async (g: Page) => { await S(g).getByRole('button', { name: /^Dispense( again)?$/ }).last().click(); await g.waitForTimeout(700); return look(g); };
    const look = async (g: Page) => { const t = await text(S(g)); return { v: await qf(g).inputValue(), hint: t.match(/Ordered: .*?(?= Give| This is| WARNING| Dose and)/)?.[0] ?? '', warn: t.match(/This is more than ordered\.[^.]*\d[^.]*\./)?.[0] ?? '' }; };
    const send = async (g: Page) => { await conf(g).click(); await g.waitForTimeout(3500); };
    const q = async (p: any) => (await fhirDisp(api, p)).filter((x: any) => x.status === 'completed').map((x: any) => x.quantity?.value).sort((a: number, b: number) => a - b);
    const mk = async (over: any = {}) => { const p = await pt(api); const l = { ...(await line(p.uuid, F.D.provider, drug)), ...over }; const r = await rest('POST', 'encounter', F.D.login, { patient: p.uuid, encounterType: ET_ORDER, visit: p.visit, location: OUTPATIENT, encounterProviders: [{ provider: F.D.provider, encounterRole: CLIN }], orders: [l] }); if (r.status !== 201) throw new Error(`order ${r.status}`); return p; };
    const T = async (name: string, over: any, body: (g: Page, p: any, o: any) => Promise<boolean>) => { if (process.env.V48_FLOWS === 'subst') return; const p = await mk(over); const d = await open(); await step(d.page, 'X', name, async () => { const o: any = {}; const ok = await body(d.page, p, o); return { ok, detail: o }; }); await d.page.unrouteAll({ behavior: 'ignoreErrors' }); await d.ctx.close(); };

    await T('first step starts with 10; 4 given; then 6 and "already 4"; normal taps give 10; then none', {}, async (g, p, o) => {
      await show(g, p); o.a = await st(g); await sh(g, 'V53-first'); await qf(g).fill('4'); await send(g); o.r1 = await q(p); await again(g, p); o.b = await st(g); await sh(g, 'V53-second'); await ax(g, 'X', 'dispense step, 4 of 10 given'); await send(g); o.r2 = await q(p); await again(g, p); o.end = (await text(S(g))).includes('whole quantity is dispensed');
      return o.a.v === '10' && !o.a.warn && /10/.test(o.a.hint) && o.r1.join() === '4' && o.b.v === '6' && /Already dispensed: 4/.test(o.b.hint) && !o.b.warn && o.r2.join() === '4,6' && o.end; });
    await T('old row: 4 given on another phone after the list loaded, then opened here: 6', {}, async (g, p, o) => {
      await row(g, p).waitFor(); const e = await open(); await show(e.page, p); await st(e.page); await qf(e.page).fill('4'); await send(e.page); await e.ctx.close(); await row(g, p).click(); await g.waitForTimeout(2500); o.b = await st(g); await sh(g, 'V53-oldrow'); await send(g); o.r = await q(p);
      return o.b.v === '6' && /Already dispensed: 4/.test(o.b.hint) && o.r.join() === '4,6'; });
    for (const typed of [false, true]) await T(`step open${typed ? ' and 9 typed' : ''} while another phone gives 4: refused with words, then 6`, {}, async (g, p, o) => {
      await show(g, p); o.a = await st(g); if (typed) await qf(g).fill('9'); const e = await open(); await show(e.page, p); await st(e.page); await qf(e.page).fill('4'); await send(e.page); await e.ctx.close(); await send(g); o.said = /changed on another phone/.test(await text(S(g))); o.r1 = await q(p); o.b = await st(g); await sh(g, `V53-open-${typed}`); await send(g); o.r = await q(p);
      return o.said && o.r1.join() === '4' && (typed ? o.b.v === '6' || !!o.b.warn : o.b.v === '6' && o.r.join() === '4,6'); });
    await T('one refill: 4 of 10 given: 6; 10 of 10 given: 10; 20 given: none', { numRefills: 1 }, async (g, p, o) => {
      await show(g, p); o.a = await st(g); await qf(g).fill('4'); await send(g); await again(g, p); o.b = await st(g); await sh(g, 'V53-refill-6'); await send(g); await again(g, p); o.c = await st(g); await sh(g, 'V53-refill-10'); await send(g); o.r = await q(p); await again(g, p); o.end = (await text(S(g))).includes('whole quantity is dispensed');
      return o.a.v === '10' && o.b.v === '6' && o.c.v === '10' && !o.c.warn && o.r.join() === '4,6,10' && o.end; });
    await T('first dispense, 11 typed: warned, not blocked, no extra tap; 10 takes the warning away', {}, async (g, p, o) => {
      await show(g, p); await st(g); await qf(g).fill('11'); await g.waitForTimeout(300); o.w = await look(g); await sh(g, 'V53-more-first'); await ax(g, 'X', 'dispense step with the warning'); await qf(g).fill('10'); await g.waitForTimeout(300); o.n = await look(g); await qf(g).fill('11'); await zero(g); await send(g); o.taps = await taps(g); o.r = await q(p);
      return !!o.w.warn && !o.n.warn && o.taps === 1 && o.r.join() === '11'; });
    await T('4 given, 7 typed: warned with 6 left, not blocked', {}, async (g, p, o) => {
      await show(g, p); await st(g); await qf(g).fill('4'); await send(g); await again(g, p); await st(g); await qf(g).fill('7'); await g.waitForTimeout(300); o.w = await look(g); await sh(g, 'V53-more-second'); await send(g); o.r = await q(p); return /6 Tablet/.test(o.w.warn) && o.r.join() === '4,7'; });
    await T('emptied field stays empty and is refused; 0 and words refused; nothing sent', {}, async (g, p, o) => {
      await show(g, p); await st(g); await qf(g).fill(''); await g.waitForTimeout(600); o.v = await qf(g).inputValue(); await conf(g).click(); await g.waitForTimeout(1200); o.v2 = await qf(g).inputValue(); o.t1 = (await text(S(g))).match(/Enter the quantity\./)?.[0]; await sh(g, 'V53-empty'); await qf(g).fill('0'); await conf(g).click(); await g.waitForTimeout(500); o.t2 = (await text(S(g))).match(/Enter more than 0\./)?.[0]; await qf(g).fill('abc'); await conf(g).click(); await g.waitForTimeout(500); o.t3 = (await text(S(g))).match(/Enter a number[^.]*\./)?.[0]; o.r = await q(p); return o.v === '' && o.v2 === '' && !!o.t1 && !!o.t2 && !!o.t3 && !o.r.length; });
    await T('decimals: 0.3 of 1 given, then 0.7; 2.5 of 7.5 given, then 5', { quantity: 1 }, async (g, p, o) => {
      await show(g, p); await st(g); await qf(g).fill('0.3'); await send(g); await again(g, p); o.b = await st(g); await sh(g, 'V53-decimal'); await send(g); o.r = await q(p); await again(g, p); o.end = (await text(S(g))).includes('whole quantity is dispensed'); 
      const p2 = await mk({ quantity: 7.5 }); await again(g, p2); await st(g); await qf(g).fill('2.5'); await send(g); await again(g, p2); o.c = await st(g); await send(g); o.r2 = await q(p2); return o.b.v === '0.7' && !o.b.warn && o.r.join() === '0.3,0.7' && o.end && o.c.v === '5' && o.r2.join() === '2.5,5'; });
    if (!process.env.V48_FLOWS || process.env.V48_FLOWS === 'subst') { const SUB = 'Omeprazole Co 20mg'; const p = await pt(api); await sign(p, SUB); const d = await open(); const g = d.page; const o: any = {};
      await step(g, 'X', 'a different formulation after 4 of 10: starts with 6, given and counted', async () => {
        await show(g, p, SUB); await st(g); await qf(g).fill('4'); await send(g); await again(g, p, SUB); o.b = await st(g); await S(g).getByText('Give a different formulation').click(); await g.waitForTimeout(2500); o.v = await qf(g).inputValue(); const grp = S(g).getByRole('radio'); o.radios = await grp.evaluateAll((x) => x.map((r: any) => (r.innerText || r.parentElement?.innerText || '').trim()));
        await send(g); o.refused = (await text(S(g))).match(/Choose[^.]*\./g); o.r1 = await q(p); await grp.first().click(); await grp.filter({ hasText: /^Equivalent substitution/ }).first().click(); await grp.filter({ hasText: /^Supplies not available/ }).first().click(); await qf(g).fill('7'); await g.waitForTimeout(300); o.w = (await look(g)).warn; await qf(g).fill('6'); await sh(g, 'V53-subst'); await ax(g, 'X', 'dispense step, other formulation'); await send(g); o.r = await q(p); o.sub = (await fhirDisp(api, p)).map((x: any) => [x.quantity?.value, x.substitution?.wasSubstituted, x.medicationReference?.display]); await again(g, p, SUB); o.end = (await text(S(g))).includes('whole quantity is dispensed'); return { ok: o.b.v === '6' && o.v === '6' && o.r1.join() === '4' && !!o.w && o.r.join() === '4,6' && o.sub.some((x: any) => x[1]) && o.end, detail: o }; }); await d.ctx.close(); }
    await sweep(api, 'V53 X');
  });

  test('P every paper, each part failing or held', async ({ browser }) => {
    test.skip(!on('P')); test.setTimeout(2_400_000);
    const api = await adminApi(); const p = await pt(api); await givePen(p); await sign(p, 'Ondansetron');
    { const d0 = await ctxUser(browser, F.D.login); const g = d0.page; await go(g, `/patient/${p.uuid}/notes/new`); await g.waitForTimeout(2500); await g.getByLabel(/^Assessment/).first().fill('Synthetic'); await g.getByLabel(/Search diagnoses/i).first().fill('Asthma'); await g.waitForTimeout(2500); await g.getByRole('radio', { name: /Asthma/ }).or(g.getByRole('group', { name: 'Matching diagnoses' }).getByRole('button', { name: /Asthma/ })).first().click({ timeout: 6000 }); await g.getByRole('button', { name: 'Save note' }).click(); await g.waitForTimeout(3500); await d0.ctx.close(); }
    const dx = { status: 'note' };
    const PARTS: Array<[string, RegExp | null, RegExp]> = [['nothing', null, /never/], ['allergies', /AllergyIntolerance|\/allergy|allergyStatus/i, /Allergies did not load|may be more allergies|not recorded or not confirmed|not checked yet/i], ['medicines', /MedicationRequest|\/order\?/, /Medicines did not load|How to take the medicines did not load|Some medicines may/i], ['next visit', /appointments?\/search/, /next visit did not load/i], ['reg. no.', /\/provider\/[0-9a-f-]{36}/, /Reg\. No\.: did not load/i], ['visit and diagnoses', /\/visit(\/|\?)/, /diagnoses did not load|newest entries/i]];
    const PAPERS: Array<[string, string, string[]]> = [['discharge summary', 'summary?open=discharge-summary', ['allergies', 'medicines', 'next visit', 'reg. no.', 'visit and diagnoses']], ['visit summary', 'summary?open=visit-summary', ['allergies', 'next visit', 'reg. no.', 'visit and diagnoses']], ['take-home medicines', 'orders', ['allergies', 'medicines', 'next visit', 'reg. no.', 'visit and diagnoses']], ['referral letter', 'orders/new', ['allergies', 'medicines', 'reg. no.', 'visit and diagnoses']]];
    for (const [paper, url, which] of PAPERS) for (const [part, re, words] of PARTS) for (const how of re ? ['fail', 'held'] : ['-']) {
      if (re && !which.includes(part)) continue; if (process.env.V48_FLOWS && !process.env.V48_FLOWS.split(',').includes(paper)) continue;
      const d = await ctxUser(browser, F.D.login); const page = d.page; page.setDefaultTimeout(7000); await shareStub(page);
      await step(page, 'P', `${paper}, ${part} ${how}: ${re ? 'the paper and the shared text say it, or Print waits' : 'no such words'}`, async () => {
        const o: any = { hit: 0, dx: dx.status }; const free: Array<() => void> = []; let on = paper !== 'take-home medicines';
        if (re) await page.route(/\/ws\//, (r) => { const q = r.request(); if (!on || !re.test(q.url()) || (q.method() !== 'GET' && part !== 'next visit')) return r.fallback(); o.hit++; if (how === 'fail') return r.fulfill({ status: 500, contentType: 'application/json', body: '{}' }); free.push(() => void r.fallback().catch(() => undefined)); });
        await go(page, `/patient/${p.uuid}/${url}`); await page.waitForTimeout(3000); let s = page.getByRole('dialog').last();
        if (paper === 'take-home medicines') { on = true; await page.getByRole('button', { name: /^For the patient/ }).first().click(); await page.waitForTimeout(3500); }
        else if (paper === 'referral letter') { await page.getByRole('radio', { name: 'Refer' }).click(); await page.getByLabel(/^(Refer )?to$/i).fill('Synthetic clinic'); await page.getByLabel('Reason for referral').fill('Synthetic reason'); await page.waitForTimeout(2500); await page.getByRole('button', { name: 'Save referral' }).click().catch(() => undefined); await page.waitForTimeout(3500); s = page.locator('#amrs-main'); } else await page.waitForTimeout(3500);
        o.screen = (await text(s)).match(/[^.]*(did not load|didn.t load|not checked|not confirmed|may be more|Some medicines may)[^.]*\./gi)?.slice(0, 5) ?? []; await sh(page, `V52-P-${paper.split(' ')[0]}-${part.replace(/\W/g, '')}-${how}`);
        const b = (paper === 'referral letter' ? page : s).getByRole('button', { name: /^Print or save PDF/ }).first(); o.print = await b.isEnabled({ timeout: 1000 }).catch(() => null);
        if (o.print) { await b.click(); await page.waitForTimeout(1200); o.paper = (await paperOf(page)).t; const sb = s.getByRole('button', { name: /^Share/ }).first(); if (await sb.isEnabled({ timeout: 800 }).catch(() => false)) { await sb.click(); await page.waitForTimeout(900); o.shared = (await page.evaluate(() => (window as any).__shared ?? [])).join(' ').replace(/\s+/g, ' '); } }
        if (how === 'fail') { on = false; const ta = s.getByRole('button', { name: /^Try again$/ }).first(); if (await ta.isVisible().catch(() => false)) { await ta.click(); await page.waitForTimeout(3500); o.again = (await text(s)).match(/[^.]*(did not load|didn.t load)[^.]*\./gi) ?? 'all loaded'; if (o.print) { await b.click(); await page.waitForTimeout(1000); o.paperAgain = words.test((await paperOf(page)).t) ? 'still says it' : 'clean'; } } else o.again = 'no Try again'; }
        const GAP = /did not load|may be more allergies|Some medicines may/i; const none = /(Medicines|Diagnoses|Diagnosis)[^.:]{0,20}: ?(None|No )/i.test(o.paper ?? '') || /no known allergies/i.test(o.paper ?? '');
        const ok = !re ? o.print === true && !GAP.test(o.paper) && (!o.shared || !GAP.test(o.shared)) : !none && (o.print !== true ? true : words.test(o.paper) && (o.shared === undefined || part === 'reg. no.' || words.test(o.shared))) && (o.again === undefined || o.again === 'all loaded') && (!o.paperAgain || o.paperAgain === 'clean');
        return { ok: ok && (!re || o.hit > 0), detail: o };
      });
      await page.unrouteAll({ behavior: 'ignoreErrors' }); await d.ctx.close();
    }
    if (!process.env.V48_FLOWS || process.env.V48_FLOWS.includes('note')) for (const how of ['fail', 'normal']) {
      const d = await ctxUser(browser, F.D.login); const page = d.page; page.setDefaultTimeout(9000);
      await step(page, 'P', `discharge note saved to the chart, medicines ${how}: ${how === 'fail' ? 'says not loaded, never None' : 'lists them'}`, async () => {
        if (how === 'fail') await page.route(/MedicationRequest|\/order\?/, (r) => (r.request().method() === 'GET' ? r.fulfill({ status: 500, contentType: 'application/json', body: '{}' }) : r.fallback())); await go(page, `/patient/${p.uuid}/summary?open=discharge-summary`); await page.waitForTimeout(6000); await page.getByRole('dialog').last().getByRole('textbox').first().fill(`Synthetic course ${how}`); await page.waitForTimeout(400); await page.getByRole('dialog').last().getByRole('button', { name: 'Save to chart' }).click(); await page.waitForTimeout(4000);
        const es = (await REP(`encounter?patient=${p.uuid}&v=custom:(uuid,obs:(value,display))&order=desc&limit=20`)).results; const t = es.flatMap((e: any) => e.obs.map((x: any) => String(x.value?.display ?? x.value))).filter((x: string) => x.includes(`Synthetic course ${how}`)); return { ok: t.length === 1 && (how === 'fail' ? /did not load/i.test(t[0]) && !/None/.test(t[0]) : /ONDANSETRON|Ondansetron/.test(t[0]) && !/did not load/.test(t[0])), detail: { t } };
      });
      await page.unrouteAll({ behavior: 'ignoreErrors' }); await d.ctx.close();
    }
    await sweep(api, 'V52 P');
  });

  test('K Try again on screens that share it; words for one', async ({ browser }) => {
    test.skip(!on('K')); test.setTimeout(900_000);
    const api = await adminApi(); const p = await pt(api); await givePen(p); await sign(p, 'Ondansetron');
    for (const [n, url, re] of [['visits', 'visits', /\/visit\?/], ['orders', 'orders', /\/order\?/], ['allergies', 'allergies', /AllergyIntolerance|\/allergy/], ['results', 'results', /Observation/], ['notes', 'notes', /\/encounter/], ['forms', 'forms', /\/form\?/], ['summary', 'summary', /MedicationRequest|Observation|condition/]] as Array<[string, string, RegExp]>) {
      const d = await ctxUser(browser, F.D.login); const page = d.page; page.setDefaultTimeout(7000);
      await step(page, 'K', `${n}: read fails, "Try again" asks the server and loads`, async () => { let on = true; const o: any = { hit: 0, again: 0 }; await page.route(/\/ws\//, (r) => { const q = r.request(); if (q.method() !== 'GET' || !re.test(q.url())) return r.fallback(); if (!on) { o.again++; return r.fallback(); } o.hit++; return r.fulfill({ status: 500, contentType: 'application/json', body: '{}' }); }); await go(page, `/patient/${p.uuid}/${url}`); await page.waitForTimeout(4500); const m = page.locator('#amrs-main'); o.t0 = (await text(m)).match(/[^.]*didn.t load[^.]*/gi)?.slice(0, 4); on = false; for (let i = 0; i < 6; i++) { const b = m.getByRole('button', { name: /^Try again/ }).first(); if (!(await b.isVisible().catch(() => false))) break; await b.click(); await page.waitForTimeout(1800); o.n = i + 1; } if (n === 'allergies') await page.waitForTimeout(12_000); o.t1 = (await text(m)).match(/[^.]*didn.t load[^.]*/gi); await sh(page, `V52-K-${n}`); return { ok: !!o.t0 && !o.t1 && o.again > 0, detail: o }; });
      await page.unrouteAll({ behavior: 'ignoreErrors' }); await d.ctx.close();
    }
    const d = await ctxUser(browser, F.D.login); const page = d.page; page.setDefaultTimeout(9000);
    await step(page, 'K', 'BUG-0543: "1 medicine", "1 encounter", "Diagnosis was not saved"', async () => { const o: any = {}; await go(page, `/patient/${p.uuid}/visits`); await page.waitForTimeout(3000); o.v = (await text(page.locator('#amrs-main'))).match(/Details \([^)]*\)/)?.[0]; await go(page, `/patient/${p.uuid}/summary`); await page.waitForTimeout(3000); await page.getByRole('button', { name: /^Finish visit/ }).first().click(); await page.waitForTimeout(2500); o.f = (await text(page.getByRole('dialog').last())).match(/\d+ medicines?/)?.[0]; return { ok: o.v === 'Details (1 encounter)' && o.f === '1 medicine', detail: o }; });
    for (const u of [`/patient/${p.uuid}/forms`, `/patient/${p.uuid}/visits`, '/dispensing', `/patient/${p.uuid}/orders/new`, `/patient/${p.uuid}/summary?open=discharge-summary`]) { const who = u === '/dispensing' ? 'pharmacist' : F.D.login; const x = await ctxUser(browser, who); await step(x.page, 'K', `opened for axe: ${u.replace(p.uuid, 'P')}`, async () => { await go(x.page, u); await x.page.waitForTimeout(4000); if (u === '/dispensing') { await x.page.locator('#amrs-main').getByRole('button', { name: /^Open / }).first().click(); await x.page.waitForTimeout(2000); } await ax(x.page, 'K', u.replace(p.uuid, 'P')); return { ok: true, detail: '' }; }); await x.ctx.close(); }
    await d.ctx.close(); await sweep(api, 'V52 K');
  });

  test('B phone Back on a page opened first', async ({ browser }) => {
    test.skip(!on('B')); test.setTimeout(2_400_000);
    const api = await adminApi(); const p = await pt(api); await givePen(p); const ondo = await sign(p, 'Ondansetron'); await sign(p, 'Paracetamol 500mg'); void ondo;
    const D = F.D.login, N = F.N.login; const u = `/patient/${p.uuid}`;
    const PAGES: Array<[string, string]> = [[D, '/today'], [D, '/patients'], [D, '/queue'], [D, '/tasks'], [D, '/more'], [D, '/ward'], [D, '/ward/184ac7d9-225a-41f8-bac7-c87b1327e1b0'], [D, '/messages'], [D, '/cosign'], [D, '/supervised'], [D, '/consults'], ['pharmacist', '/dispensing'], ['lab_tech', '/lab'], ['super_admin', '/settings'], ['super_admin', '/settings/order-templates'], ['super_admin', '/settings/credentialing'], ['super_admin', '/queue/manage'], ['clerk', '/register'], [D, `${u}/summary`], [D, `${u}/orders`], [D, `${u}/notes/new`], [D, `${u}/orders/new`]];
    for (const [who, url] of process.env.V48_FLOWS ? [] : PAGES) {
      const d = await ctxUser(browser, who); const page = d.page;
      await step(page, 'B', `menu on ${url.replace(p.uuid, 'P')} opened first: Back closes it, twice in a row, then Back leaves`, async () => {
        await go(page, url); await page.waitForTimeout(1500); const o: any = { h0: await N0(page) }; const at = page.url();
        for (const k of [1, 2]) {
          const b = page.locator('header').getByRole('button', { name: /menu/i }).first();
          if (!(await b.isVisible().catch(() => false))) { o.menu = 'none here'; break; }
          await b.click(); await page.waitForTimeout(800); const n = await dialogs(page); await back(page); o[`r${k}`] = [n, await dialogs(page), page.url() === at];
          if (!inApp(page)) break;
        }
        o.leave = inApp(page) ? await leaveAll(page) : 'already left';
        const ok = o.menu || (o.r1?.[0] === 1 && o.r1[1] === 0 && o.r1[2] && o.r2?.[0] === 1 && o.r2[1] === 0 && o.r2[2]);
        const most = url.includes('/patient/') ? 6 : 2;
        return { ok: !!ok && o.leave.left === true && o.leave.n <= most && o.leave.seen.every((x: any) => !x[1]), detail: o };
      });
      await d.ctx.close();
    }
    const S = (page: Page) => page.getByRole('dialog').last();
    const c1 = (page: Page, re: RegExp) => page.locator('#amrs-main').getByRole('button', { name: re }).first().click({ timeout: 8000 });
    const SHEETS: Array<[string, string, string, (p: Page) => Promise<unknown>, number]> = [
      ['location', D, '/more', (g) => c1(g, /^Location/), 1],
      ['account menu', D, '/today', (g) => g.locator('header').getByRole('button').last().click(), 1],
      ['assistant', D, '/today', (g) => g.getByRole('navigation').last().getByRole('button', { name: /Ask|Assistant/ }).or(g.getByRole('navigation').last().getByRole('link', { name: /Ask|Assistant/ })).first().click(), 1],
      ['prescription', 'pharmacist', '/dispensing', (g) => c1(g, new RegExp(`Open Ondansetron.*${p.name}`)), 1],
      ['pause form in the prescription', 'pharmacist', '/dispensing', async (g) => { await c1(g, new RegExp(`Open Ondansetron.*${p.name}`)); await g.waitForTimeout(900); await S(g).getByRole('button', { name: /^Pause/ }).first().click(); }, 1],
      ['add allergy', D, `${u}/allergies`, (g) => g.getByRole('button', { name: /^Add allergy/ }).first().click(), 1],
      ['allergy, then Delete', D, `${u}/allergies`, async (g) => { await c1(g, /Penicillins/); await g.waitForTimeout(700); await S(g).getByRole('button', { name: /^Delete/ }).first().click(); }, 2],
      ['stop order', D, `${u}/orders`, (g) => c1(g, /^Stop/), 1],
      ['request stop', N, `${u}/orders`, (g) => c1(g, /^Request stop/), 1],
      ['give dose', N, `/patient/${F.MS.uuid}/medicines?view=due`, (g) => c1(g, /^Give(n)?:/), 1],
      ['discharge summary', D, `${u}/summary?open=discharge-summary`, async () => undefined, 1],
      ['new template', 'super_admin', '/settings/order-templates', (g) => g.getByRole('button', { name: /^(New template|Add the first template)$/ }).first().click(), 1],
      ['new message', D, '/messages', (g) => g.getByRole('button', { name: /New message/ }).first().click(), 1],
    ];
    for (const [n, who, url, open, deep] of process.env.V48_FLOWS ? [] : SHEETS) {
      const d = await ctxUser(browser, who); const page = d.page; page.setDefaultTimeout(9000);
      await step(page, 'B', `${n}, page opened first: Back closes one sheet at a time and the page stays, then Back leaves`, async () => {
        await go(page, url); await page.waitForTimeout(3000); await open(page); await page.waitForTimeout(1300);
        const o: any = { n0: await dialogs(page), h0: await N0(page), t: (await text(S(page))).slice(0, 80), steps: [] }; const at = page.url().split('?')[0];
        for (let i = 0; i < 4 && inApp(page) && (await dialogs(page)); i++) { await back(page); o.steps.push([await dialogs(page), page.url().split('?')[0] === at, (await text(S(page))).slice(0, 50)]); }
        await sh(page, `V52-back-${n.replace(/\W+/g, '')}`);
        o.leave = inApp(page) ? await leaveAll(page) : 'already left';
        return { ok: o.n0 >= 1 && o.steps.length >= 1 && o.steps.length <= deep + 1 && o.steps.every((x: any) => x[1]) && o.steps[o.steps.length - 1][0] === 0 && o.leave.left === true && o.leave.seen.every((x: any) => !x[1]) && o.leave.n <= (url.includes('/patient/') ? 6 : 2), detail: o };
      });
      await d.ctx.close();
    }
    for (const [n, url, re] of [['account menu', '/today', /^Account menu/], ['location list', '/more', /^Location/]] as Array<[string, string, RegExp]>) for (const how of ['opened first', 'after another page']) {
      const d = await ctxUser(browser, D); const page = d.page; page.setDefaultTimeout(9000);
      await step(page, 'B', `${n}, ${how}: Back closes it and the page stays`, async () => {
        if (how !== 'opened first') { await go(page, '/patients'); await page.getByRole('navigation').last().getByRole('link', { name: n === 'account menu' ? 'Today' : 'More' }).or(page.getByRole('navigation').last().getByRole('button', { name: n === 'account menu' ? 'Today' : 'More' })).first().click(); await page.waitForTimeout(2500); } else await go(page, url);
        await page.getByRole('button', { name: re }).first().click(); await page.waitForTimeout(900); const vis = () => page.getByText(n === 'account menu' ? 'Dark mode' : 'Community Outreach').first().isVisible().catch(() => false); const o: any = { open: await vis() }; await back(page); o.after = [page.url().slice(-40), await vis()]; return { ok: o.open && page.url().includes(url) && !o.after[1], detail: o };
      });
      await d.ctx.close();
    }
    if (process.env.V48_FLOWS === 'menu') { await sweep(api, 'V52 B'); return; }
    // during a save, page opened first
    const mk = async (k: string) => { const q = await pt(api); if (k === 'allergy') await givePen(q); else await sign(q, 'Ondansetron'); return q; };
    const SAVES: Array<[string, string, (q: any) => string, RegExp, (g: Page, q: any) => Promise<unknown>, (q: any) => Promise<unknown>, unknown]> = [
      ['dispense', 'pharmacist', () => '/dispensing', /MedicationDispense/, async (g, q) => { await c1(g, new RegExp(`Open Ondansetron.*${q.name}`)); await g.waitForTimeout(1200); await S(g).getByRole('button', { name: /^Dispense/ }).last().click(); await g.waitForTimeout(500); const again = S(g).getByRole('button', { name: /^Dispense( anyway)?$/ }).last(); if (await S(g).getByLabel(/^Quantity/).count()) await again.click(); }, async (q) => (await fhirDisp(api, q)).length, 1],
      ['pause', 'pharmacist', () => '/dispensing', /MedicationDispense|MedicationRequest\/[0-9a-f-]+$/, async (g, q) => { await c1(g, new RegExp(`Open Ondansetron.*${q.name}`)); await g.waitForTimeout(1200); await pauseIn(g, 'Pause'); }, async (q) => rxState(api, q), 'on-hold ON_HOLD'],
      ['delete allergy', D, (q) => `/patient/${q.uuid}/allergies`, /\/allergy\//, async (g) => { await c1(g, /Penicillins/); await g.waitForTimeout(700); await S(g).getByRole('button', { name: /^Delete/ }).first().click(); await g.waitForTimeout(700); await S(g).getByRole('button', { name: /^Delete/ }).last().click(); }, async (q) => ((await REP(`patient/${q.uuid}/allergy?v=custom:(uuid)`))?.results ?? []).length, 0],
      ['stop order', D, (q) => `/patient/${q.uuid}/orders`, /rest\/v1\/encounter(\?|$)/, async (g) => { await c1(g, /^Stop/); await g.waitForTimeout(800); const r = S(g).getByRole('radio', { name: 'Side effect' }).or(S(g).getByRole('button', { name: 'Side effect' })).first(); if (await r.count()) await r.click(); await S(g).getByRole('button', { name: /^Stop/ }).last().click(); }, async (q) => active(q, /Ondansetron/), 0],
    ];
    for (const [n, who, at, re, act, srv, want] of SAVES.filter((x) => !process.env.V48_FLOWS || x[0] === 'pause')) {
      const q = await mk(/allergy/.test(n) ? 'allergy' : 'order'); const d = await ctxUser(browser, who); const page = d.page; page.setDefaultTimeout(9000);
      await step(page, 'B', `${n}, page opened first, Back while it saves: page stays, the result is told with the name, saved once and whole`, async () => {
        const w: string[] = [];
        await page.route(re, async (r) => { if (r.request().method() === 'GET') return r.fallback(); w.push(r.request().method()); const x = await r.fetch(); await new Promise((f) => setTimeout(f, 3500)); await r.fulfill({ response: x }).catch(() => undefined); });
        await go(page, at(q)); await page.waitForTimeout(3000); await act(page, q); await page.waitForTimeout(800); const o: any = { n0: await dialogs(page), w0: w.length };
        await back(page); o.after = [await dialogs(page), page.url().split('agenticmrs')[1]];
        let said = ''; for (let i = 0; i < 24; i++) { const x = await text(page.getByTestId('toast-place')); if (x && !said.includes(x)) said += ` | ${x}`; await page.waitForTimeout(400); }
        o.said = said; o.left = (await text(page.getByTestId('left-save'))).slice(0, 200); o.server = await srv(q); o.w = w;
        await sh(page, `V52-backsave-${n.replace(/\W+/g, '')}`); const app = inApp(page); o.leave = app ? await leaveAll(page) : 'already left';
        return { ok: app && o.w0 >= 1 && o.after[0] === 0 && o.server === want && (o.said + o.left).includes(q.name) && !/not saved/i.test(o.said + o.left) && o.leave.left, detail: o };
      });
      await d.ctx.close();
    }
    await sweep(api, 'V52 B');
  });

  test('U Not finished: only the second step is sent', async ({ browser }) => {
    test.skip(!on('U')); test.setTimeout(1_800_000);
    const api = await adminApi(); const S = (page: Page) => page.getByRole('dialog').last();
    for (const kind of ['pause', 'close', 'dispense'] as const)
      for (const where of ['same page', 'after a reload', 'second phone'] as const) {
        const p = await pt(api); await sign(p, 'Ondansetron'); const d = await ctxUser(browser, 'pharmacist'); const page = d.page; page.setDefaultTimeout(9000);
        const row = (g: Page) => g.locator('#amrs-main').getByRole('button', { name: new RegExp(`Open Ondansetron.*${p.name}`) }).first();
        const tab = async (g: Page) => { if (await row(g).isVisible().catch(() => false)) return; for (const n of [/^Paused/, /^Closed/, /^Dispensed/, /^To dispense/]) { await g.locator('#amrs-main').getByRole('button', { name: n }).first().click().catch(() => undefined); await g.waitForTimeout(700); if (await row(g).isVisible().catch(() => false)) return; } };
        await step(page, 'U', `${kind}, second step lost, ${where}: "Not finished", the button sends only the status, one record`, async () => {
          await go(page, '/dispensing'); await page.waitForTimeout(2500);
          if (kind === 'dispense') { await row(page).click(); await page.waitForTimeout(1200); await pauseIn(page, 'Pause'); await page.waitForTimeout(3500); await page.keyboard.press('Escape'); await page.waitForTimeout(600); }
          let lose = true; const w: string[] = [];
          await page.route(/MedicationRequest|MedicationDispense/, (r) => { const m = r.request().method(); if (m === 'GET') return r.fallback(); w.push(m); return m === 'PATCH' && lose ? r.abort() : r.fallback(); });
          await tab(page); await row(page).click(); await page.waitForTimeout(1200);
          if (kind === 'dispense') { await S(page).getByRole('button', { name: /^Dispense/ }).last().click(); await page.waitForTimeout(600); if (await S(page).getByLabel(/^Quantity/).count()) await S(page).getByRole('button', { name: /^Dispense( anyway)?$/ }).last().click(); } else await pauseIn(page, kind === 'pause' ? 'Pause' : 'Close');
          await page.waitForTimeout(5500); const o: any = { w0: [...w], state0: await rxState(api, p), first: (await text(S(page))).slice(0, 420) }; await sh(page, `V52-unf-${kind}-${where.replace(/ /g, '')}-1`);
          w.length = 0; lose = false; let g = page; let other: any = null;
          if (where === 'after a reload') { await page.reload(); await page.waitForTimeout(5000); }
          if (where === 'second phone') { other = await ctxUser(browser, F.B.login.replace('-b-', '-b-')); await other.ctx.close(); other = await ctxUser(browser, 'pharmacist'); g = other.page; g.on('request', (r: any) => { if (r.method() !== 'GET' && /MedicationRequest|MedicationDispense/.test(r.url())) w.push(r.method()); }); await go(g, '/dispensing'); await g.waitForTimeout(3500); }
          if (where !== 'same page') { await tab(g); const li = g.locator('#amrs-main li').filter({ has: row(g) }).first(); o.badge = /Not finished/.test((await text(li)) || (await text(row(g)))); await sh(g, `V52-unf-${kind}-${where.replace(/ /g, '')}-row`); await row(g).click(); await g.waitForTimeout(1300); }
          o.sheet = (await text(S(g))).slice(0, 520); await sh(g, `V52-unf-${kind}-${where.replace(/ /g, '')}-2`);
          o.dispenseOffered = await S(g).getByRole('button', { name: /^Dispense/ }).count();
          await S(g).getByRole('button', { name: 'Update status' }).click(); await g.waitForTimeout(4000); o.w1 = [...w]; o.state1 = await rxState(api, p); o.records = (await fhirDisp(api, p)).map((x: any) => x.status);
          await g.reload(); await g.waitForTimeout(4500); await tab(g); o.badgeAfter = /Not finished/.test(await text(g.locator('#amrs-main li').filter({ has: row(g) }).first())); if (other) await other.ctx.close();
          const want = { pause: 'on-hold ON_HOLD', close: 'declined DECLINED', dispense: 'completed -' }[kind];
          return { ok: (where === 'same page' || o.badge) && JSON.stringify(o.w1) === '["PATCH"]' && o.state1 === want && o.records.filter((x: string) => x === (kind === 'dispense' ? 'completed' : kind === 'pause' ? 'on-hold' : 'declined')).length === 1 && !o.badgeAfter, detail: o };
        });
        await d.ctx.close();
      }
    await sweep(api, 'V52 U');
  });

  test('W Not finished, then the big Dispense button', async ({ browser }) => {
    test.skip(!on('W')); test.setTimeout(600_000);
    const api = await adminApi(); const S = (g: Page) => g.getByRole('dialog').last();
    for (const kind of ['close', 'dispense'] as const) {
      const p = await pt(api); await sign(p, 'Ondansetron'); const d = await ctxUser(browser, 'pharmacist'); const page = d.page; page.setDefaultTimeout(9000);
      const row = (g: Page) => g.locator('#amrs-main').getByRole('button', { name: new RegExp(`Open Ondansetron.*${p.name}`) }).first();
      const tab = async (g: Page, n: RegExp) => { if (await row(g).isVisible().catch(() => false)) return; await g.locator('#amrs-main').getByRole('button', { name: n }).first().click(); await g.waitForTimeout(900); };
      const disp = async (g: Page) => { await S(g).getByRole('button', { name: /^Dispense/ }).last().click(); await g.waitForTimeout(900); const t = await text(S(g)); await S(g).getByRole('button', { name: /^Dispense( anyway)?$/ }).last().click(); await g.waitForTimeout(3500); return t; };
      await step(page, 'W', `${kind} not finished: a second person taps the main button "Dispense": warned or refused, no second dispense`, async () => {
        await go(page, '/dispensing'); await page.waitForTimeout(2500); if (kind === 'dispense') { await row(page).click(); await page.waitForTimeout(1200); await pauseIn(page, 'Pause'); await page.waitForTimeout(3500); await page.keyboard.press('Escape'); await page.waitForTimeout(600); await tab(page, /^Paused/); }
        await page.route(/MedicationRequest/, (r) => (r.request().method() === 'PATCH' ? r.abort() : r.fallback())); await row(page).click(); await page.waitForTimeout(1200); if (kind === 'close') await pauseIn(page, 'Close'); else await disp(page); await page.waitForTimeout(5000);
        const o: any = { state0: await rxState(api, p) }; const e = await ctxUser(browser, 'pharmacist'); const g = e.page; g.setDefaultTimeout(9000); await go(g, '/dispensing'); await g.waitForTimeout(3000); await tab(g, kind === 'close' ? /^To dispense/ : /^Paused/); await row(g).click(); await g.waitForTimeout(1500);
        o.form = (await disp(g)).slice(0, 700); await sh(g, `V52-W-${kind}`); o.said = (await text(g.getByTestId('toast-place'))) || (await text(S(g))).slice(0, 300); o.state1 = await rxState(api, p); o.records = (await fhirDisp(api, p)).map((x: any) => `${x.status} ${x.quantity?.value ?? ''}`); await e.ctx.close();
        return { ok: o.records.filter((x: string) => /completed/.test(x)).length === (kind === 'close' ? 0 : 1), detail: o };
      });
      await d.ctx.close();
    }
    await sweep(api, 'V52 W');
  });

  test('T two active versions of a template, old lists', async ({ browser }) => {
    test.skip(!on('T')); test.setTimeout(1_800_000);
    const api = await adminApi(); const p = await pt(api); const SA = 'super_admin'; const own: string[] = [];
    const dr = (await REP('drug?q=Ondansetron&v=custom:(uuid,display,concept:(uuid))')).results.find((x: any) => x.display.startsWith('Ondansetron')); const WBC = (await REP('concept?q=white%20blood%20cells&v=custom:(uuid,display)')).results.find((x: any) => /^White blood cells$/i.test(x.display))?.uuid;
    const fq = (await REP('orderfrequency?v=custom:(uuid,display,concept:(uuid))')).results.find((x: any) => x.display === 'Twice daily'); let k = 0;
    const make = async (kind: 'drug' | 'lab', name: string, val: number | string, replaces: string | null = null) => {
      const tpl = kind === 'drug'
        ? { type: 'https://openmrs.org/order/template/drug/simple/v1', dosingType: 'org.openmrs.SimpleDosingInstructions', dosingInstructions: { dose: [{ value: val, default: true }], units: [{ valueCoded: C(1513), value: 'Tablet', default: true }], route: [{ valueCoded: C(160240), value: 'Oral', default: true }], frequency: [{ valueCoded: fq.concept?.uuid ?? fq.uuid, value: 'Twice daily', default: true }] }, agenticmrs: { v: 1, kind, duration: 5, durationUnits: C(1072), replaces } }
        : { type: 'agenticmrs/order/template/test/v1', agenticmrs: { v: 1, kind, urgency: 'ROUTINE', instructions: val, replaces } };
      const r = await rest('POST', 'ordertemplates/orderTemplate', SA, { name, description: 'Synthetic', template: JSON.stringify(tpl), concept: kind === 'drug' ? dr.concept.uuid : WBC, ...(kind === 'drug' ? { drug: dr.uuid } : {}) });
      if (r.status >= 300) throw new Error(`template ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`); own.push(r.body.uuid); return r.body.uuid as string;
    };
    const rename = (u: string, name: string) => rest('POST', `ordertemplates/orderTemplate/${u}`, SA, { name }); const retire = (u: string) => rest('DELETE', `ordertemplates/orderTemplate/${u}?reason=synthetic`, SA);
    const OTRE = /ordertemplates\/orderTemplate/; const seen = new Set<string>();
    const openForm = async (g: Page, kind: 'drug' | 'lab') => { await go(g, `/patient/${p.uuid}/orders/new`); await choose(g, kind); };
    const choose = async (g: Page, kind: 'drug' | 'lab') => { if (kind === 'drug') { await g.getByRole('radio', { name: 'Meds' }).click(); await g.getByRole('searchbox', { name: 'Search medicines' }).fill('Ondansetron'); await g.getByRole('radio', { name: /^Ondansetron/ }).first().click(); } else { await g.getByRole('radio', { name: 'Labs' }).click(); await g.getByRole('searchbox', { name: 'Search tests' }).fill('white blood'); await g.getByRole('radio', { name: /^White blood cells$/ }).first().click(); } await g.waitForTimeout(2000); };
    const chips = (g: Page, n: string) => g.getByRole('group', { name: 'Templates (tap to fill in)' }).getByRole('button', { name: new RegExp(n) });
    const val = async (g: Page, kind: string) => (kind === 'drug' ? g.getByLabel('Dose', { exact: true }) : g.getByLabel(/^Instructions/)).first().inputValue({ timeout: 3000 }).catch(() => '?');
    const warn = async (g: Page) => (await text(g.locator('#amrs-main'))).match(/[^.]*(old version|was changed|no longer in use|changed or retired since)[^.]*\./i)?.[0]?.slice(-220) ?? '';
    if (process.env.V48_FLOWS !== 'window') for (const kind of ['drug', 'lab'] as const) {
      const [OLD, NEW] = kind === 'drug' ? [8, 4] : ['Old words', 'New words']; const nm = () => `Synthetic 52 ${TAG} ${kind} ${(k++).toString(36)}${Date.now().toString(36).slice(-4)}x`;
      const d = await ctxUser(browser, F.D.login); const page = d.page; page.setDefaultTimeout(9000);
      await step(page, 'T', `${kind}, one version, normal use: fills at once, no extra tap, no warning`, async () => {
        const n = nm(); const a = await make(kind, n, NEW); await openForm(page, kind); await zero(page); const t0 = Date.now(); await chips(page, n).first().click(); let v = ''; while (Date.now() - t0 < 6000 && (v = await val(page, kind)) !== String(NEW)) await page.waitForTimeout(40); const ms = Date.now() - t0;
        const o = { ms, v, taps: await taps(page), warn: await warn(page) }; await sh(page, `V52-tpl-${kind}-one`); await retire(a); return { ok: v === String(NEW) && ms < 1500 && o.taps === 1 && !o.warn, detail: o };
      });
      await step(page, 'T', `${kind}, two active versions: one button, the new values`, async () => {
        const n = nm(); const a = await make(kind, n, OLD); await rename(a, `${n} (old version 2026-12-26 aaaa)`); const b = await make(kind, n, NEW, a); await openForm(page, kind); const c = (await chips(page, n).allInnerTexts()).map(flat); await chips(page, n).first().click(); await page.waitForTimeout(800); const v = await val(page, kind); await sh(page, `V52-tpl-${kind}-two`); await retire(a); await retire(b);
        return { ok: c.length === 1 && v === String(NEW), detail: { c, v, warn: await warn(page) } };
      });
      for (const [age, gap] of [['just loaded', 0], ['65 s old', 65_000]] as const) for (const ans of ['normal', 'slow', 'fail', 'lost'] as const) {
        if (gap === 0 && ans !== 'normal' && ans !== 'fail') continue;
        await step(page, 'T', `${kind}, list ${age} and from before an edit on another phone, answer ${ans}: never the old value without a warning`, async () => {
          const n = nm(); const a = await make(kind, n, OLD); await page.unrouteAll({ behavior: 'ignoreErrors' }); await openForm(page, kind); const c0 = (await chips(page, n).allInnerTexts()).map(flat);
          await rename(a, `${n} (old version 2026-12-26 bbbb)`); const b = await make(kind, n, NEW, a); await retire(a); if (gap) await page.waitForTimeout(gap);
          if (ans !== 'normal') await page.route(OTRE, async (r) => { if (ans === 'fail') return r.fulfill({ status: 500, body: '{}' }); if (ans === 'lost') { await r.fetch().catch(() => null); return r.abort(); } await new Promise((f) => setTimeout(f, 7000)); return r.fallback().catch(() => undefined); });
          await chips(page, n).first().click(); await page.waitForTimeout(700); const early = [await val(page, kind), await warn(page)]; await page.waitForTimeout(4600); const at5 = [await val(page, kind), await warn(page)]; await sh(page, `V52-tpl-${kind}-${gap}-${ans}`); await page.waitForTimeout(4500); const at10 = [await val(page, kind), await warn(page)];
          const c1 = (await chips(page, n).allInnerTexts()).map(flat); let v2 = ''; if (at10[0] !== String(OLD) || at10[1]) { await chips(page, n).last().click().catch(() => undefined); await page.waitForTimeout(1500); v2 = await val(page, kind); }
          await retire(b); const bad = [early, at5, at10].some(([v, w]) => v === String(OLD) && !w);
          return { ok: !bad, detail: { c0, early, at5, at10, c1, v2 } };
        });
      }
      await d.ctx.close();
    }
    for (const kind of ['drug', 'lab'] as const) {
      const d = await ctxUser(browser, F.D.login); const page = d.page; page.setDefaultTimeout(9000); const [OLD, NEW] = kind === 'drug' ? [8, 4] : ['Old words', 'New words'];
      await step(page, 'T', `${kind}, changed on another phone, tapped 10 s after the list loaded, then Review after 75 s and Sign: said before the order is placed`, async () => {
        const n = `Synthetic 52 ${TAG} ${kind} w${Date.now().toString(36).slice(-5)}`; const a = await make(kind, n, OLD); await page.unrouteAll({ behavior: 'ignoreErrors' }); let gets = 0; page.on('request', (q) => { if (OTRE.test(q.url())) gets++; }); await openForm(page, kind); await rename(a, `${n} (old version 2026-12-26 cccc)`); const b = await make(kind, n, NEW, a); await retire(a);
        await page.waitForTimeout(8000); await chips(page, n).first().click(); await page.waitForTimeout(700); const o: any = { early: [await val(page, kind), await warn(page)], gets0: gets }; await sh(page, `V52-tpl-${kind}-window`); await page.evaluate(() => { window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange')); }); await page.waitForTimeout(70_000); o.at75 = [await val(page, kind), await warn(page)];
        if (kind === 'drug') await pick(page, 'How often', /(Twice daily|BID|BD)/i).catch((e: any) => { o.pick = String(e).slice(0, 150); });
        await review(page); o.onReview = await page.getByRole('button', { name: /^Sign/ }).allInnerTexts(); o.review = (await text(page.locator('#amrs-main'))).slice(0, 700); o.warnReview = await warn(page); await sh(page, `V52-tpl-${kind}-window-review`); o.gets = gets; const w = o.early[1] || o.at75[1] || o.warnReview; const before = (await orderOf(p.uuid, /./)).length;
        if (!w) { await page.getByRole('button', { name: /^Sign( \d+)?( orders?)?$/ }).click({ timeout: 5000 }).catch(() => undefined); await page.waitForTimeout(4000); o.placed = (await orderOf(p.uuid, /./)).length - before; o.said = (await text(page.getByTestId('toast-place'))) + (await warn(page)); } await retire(b);
        return { ok: o.early[0] !== String(OLD) || !!w, detail: o };
      });
      await d.ctx.close();
    }
    for (const u of own) await retire(u); void seen;
    const left = (await rest('GET', 'ordertemplates/orderTemplate?v=custom:(uuid,name)&limit=100', SA)).body.results.filter((x: any) => own.includes(x.uuid)); rec('T', 'cleanup: every template of this part retired', !left.length, left);
    await sweep(api, 'V52 T');
  });

  test('O Review order, completed orders, checkout', async ({ browser }) => {
    test.skip(!on('O')); test.setTimeout(900_000);
    const api = await adminApi(); const p = await pt(api); const med = await sign(p, 'Ondansetron'); await sign(p, 'Paracetamol 500mg');
    const WBC = (await REP('concept?q=white%20blood%20cells&v=custom:(uuid,display)')).results.find((x: any) => /^White blood cells$/i.test(x.display))?.uuid;
    const t = await rest('POST', 'encounter', F.D.login, { patient: p.uuid, encounterType: ET_ORDER, visit: p.visit, location: OUTPATIENT, encounterProviders: [{ provider: F.D.provider, encounterRole: CLIN }], orders: [0, 1].map((i) => ({ type: 'testorder', patient: p.uuid, concept: i ? C(21) : WBC, careSetting: CARE, orderer: F.D.provider, urgency: 'ROUTINE' })) });
    const full = (await REP(`encounter/${t.body.uuid}?v=custom:(orders:(uuid,display,concept:(uuid)))`)).orders; const wbc = full.find((x: any) => x.concept.uuid === WBC).uuid; const other = full.find((x: any) => x.concept.uuid !== WBC).uuid;
    for (const [who, login] of [['doctor', F.D.login], ['nurse', F.N.login], ['mid-level', F.Y.login], ['pharmacist', 'pharmacist']]) {
      const d = await ctxUser(browser, login); const page = d.page; page.setDefaultTimeout(9000);
      await step(page, 'O', `${who}: "Review order" is off until something is chosen, on every tab`, async () => {
        await go(page, `/patient/${p.uuid}/orders/new`); await page.waitForTimeout(1500); const o: any = {}; const b = page.getByRole('button', { name: REV }).last(); const tabs = (await page.getByRole('radio').allInnerTexts()).map(flat).filter((x) => /^(Labs|Sets|Meds|Other|Refer)$/.test(x));
        for (const n of tabs.length ? tabs : ['(no tabs)']) { if (tabs.length) await page.getByRole('radio', { name: n, exact: true }).click(); await page.waitForTimeout(900); o[n] = [await text(b), await b.isEnabled({ timeout: 800 }).catch(() => null)]; }
        await sh(page, `V52-review-${who}`); if (tabs.length) await page.getByRole('radio', { name: 'Meds', exact: true }).click(); await page.getByRole('searchbox', { name: 'Search medicines' }).fill('Paracetamol 500'); await page.getByRole('radio', { name: /^Paracetamol 500mg/ }).first().click(); await page.waitForTimeout(1200); o.chosen = await b.isEnabled();
        return { ok: Object.entries(o).every(([n, x]: any) => n === 'chosen' || x[1] !== true) && o.chosen === true, detail: o };
      });
      await d.ctx.close();
    }
    const done = [] as number[]; for (const u of [wbc, med]) done.push((await rest('POST', `order/${u}/fulfillerdetails`, 'admin', { fulfillerStatus: 'COMPLETED', fulfillerComment: 'synthetic' })).status);
    for (const [who, login] of [['doctor', F.D.login], ['nurse', F.N.login]]) {
      const d = await ctxUser(browser, login); const page = d.page;
      await step(page, 'O', `${who}, orders: a completed test offers no Acknowledge or Request stop; the medicine and the open test do`, async () => {
        await go(page, `/patient/${p.uuid}/orders`); await page.waitForTimeout(3000); const li = async (re: RegExp) => { const l = page.locator('#amrs-main li').filter({ hasText: re }).first(); return { t: (await text(l)).slice(0, 220), b: (await l.getByRole('button').allInnerTexts()).map(flat) }; };
        const o = { done, wbc: await li(/White blood/i), other: await li(/(Haemoglobin|Hemoglobin)/i), med: await li(/Ondansetron/) }; await sh(page, `V52-completed-${who}`); const has = (x: any, re: RegExp) => x.b.some((q: string) => re.test(q));
        const nurse = who === 'nurse'; return { ok: /Completed/.test(o.wbc.t) && !has(o.wbc, /Acknowledge|Request stop/) && (!nurse || (has(o.other, /Acknowledge/) && has(o.other, /Request stop/) && has(o.med, /Acknowledge/) && has(o.med, /Request stop/))), detail: o };
      });
      if (who === 'nurse') await step(page, 'O', 'nurse, Tasks: the medicine and the open test are still listed to acknowledge', async () => {
        const srv = (await rest('GET', `agenticmrs/orderack?status=PENDING`, F.N.login)); await go(page, '/tasks', /Orders to acknowledge/); await page.waitForTimeout(3000); for (let i = 0; i < 12; i++) { const m = page.locator('#amrs-main').getByRole('button', { name: /^Show (more|all)/ }).last(); if (!(await m.isVisible().catch(() => false))) break; await m.click().catch(() => undefined); await page.waitForTimeout(800); }
        const rows = (await page.locator('#amrs-main li').filter({ hasText: p.name }).allInnerTexts()).map(flat); await sh(page, 'V52-tasks-nurse'); return { ok: rows.some((r) => /Paracetamol/.test(r)) && rows.some((r) => /(Haemoglobin|Hemoglobin|White blood)/i.test(r)), detail: { srv: srv.status, rows, count: (await text(page.locator('#amrs-main'))).match(/Orders to acknowledge \d+/)?.[0] } };
      });
      await d.ctx.close();
    }
    const d = await ctxUser(browser, 'clerk'); await step(d.page, 'O', 'checkout: code once, badge OP, 2 x 5,000 + 5,000 = 15,000', async () => {
      const nick = (await REP('patient?q=10004EY&v=custom:(uuid,display)')).results[0]; await go(d.page, `/patient/${nick.uuid}/checkout`); await d.page.waitForTimeout(3500); const t1 = await text(d.page.locator('#amrs-main')); await sh(d.page, 'V52-checkout'); return { ok: !/OP-NEW · OP-NEW|PR-MIN · PR-MIN/.test(t1) && /15,000\.00/.test(t1) && /2 units × ₹5,000\.00 = ₹10,000\.00/.test(t1), detail: t1.slice(0, 500) };
    }); await d.ctx.close(); void other; await sweep(api, 'V52 O');
  });

  test('S landscape bars and text size', async ({ browser }) => {
    test.skip(!on('S')); test.setTimeout(2_400_000);
    const api = await adminApi(); const p = await pt(api); await givePen(p); await sign(p, 'Ondansetron'); const po = await ask(p, 'Paracetamol 500mg'); const u = `/patient/${p.uuid}`;
    const L: Array<[string, string, string]> = [['today', F.D.login, '/today'], ['patients', F.D.login, '/patients'], ['queue', F.N.login, '/queue'], ['tasks', F.N.login, '/tasks'], ['more', F.D.login, '/more'], ['ward', F.N.login, '/ward/184ac7d9-225a-41f8-bac7-c87b1327e1b0'], ['messages', F.D.login, '/messages'], ['dispensing', 'pharmacist', '/dispensing'], ['lab', 'lab_tech', '/lab'], ['cosignone', F.D.login, `/cosign/${po}`], ['summary', F.D.login, `${u}/summary`], ['vitals', F.N.login, `${u}/vitals`], ['orders', F.D.login, `${u}/orders`], ['ordernew', F.D.login, `${u}/orders/new`], ['notes', F.D.login, `${u}/notes`], ['notesnew', F.D.login, `${u}/notes/new`], ['due', F.N.login, `${u}/medicines?view=due`], ['allergies', F.D.login, `${u}/allergies`], ['results', F.D.login, `${u}/results`], ['consultnew', F.D.login, `${u}/consults/new`], ['checkout', 'clerk', `${u}/checkout`], ['templates', 'super_admin', '/settings/order-templates'], ['credentialing', 'super_admin', '/settings/credentialing'], ['register', 'clerk', '/register']];
    for (const turn of ['landscape', 'portrait'] as const) for (const size of [100, 200]) for (const [n, who, url] of L) {
      if (turn === 'portrait' && size === 100) continue; if (process.env.V48_FLOWS === 'big' && size !== 200 && n !== 'summary') continue;
      const d = await ctxUser(browser, who); const page = d.page; await page.setViewportSize(turn === 'landscape' ? { width: VP[1], height: VP[0] } : { width: VP[0], height: VP[1] });
      await step(page, 'S', `${n} ${turn} ${size}%: every fixed button whole, reachable, not covered; content can be reached`, async () => {
        await go(page, url); if (size === 200) for (let pass = 0; pass < 2; pass++) { await page.evaluate(() => { const els = Array.from(document.querySelectorAll('body *')).filter((e) => !(e as HTMLElement).dataset.z51) as HTMLElement[]; const px = els.map((e) => { const c = getComputedStyle(e); return [parseFloat(c.fontSize), parseFloat(c.lineHeight), (e.parentElement as HTMLElement)?.closest('[data-z51]') ? 1 : 0]; }); els.forEach((e, i) => { e.dataset.z51 = '1'; const k = px[i][2] ? 1 : 2; e.style.fontSize = `${px[i][0] * k}px`; if (px[i][1]) e.style.lineHeight = `${px[i][1] * k}px`; }); window.dispatchEvent(new Event('resize')); }); await page.waitForTimeout(700); } await page.waitForTimeout(1800);
        const probe = () => page.evaluate(() => {
          const W = innerWidth, H = innerHeight; const out: any = { cov: [], off: [], overlap: [] }; const vis = (e: Element) => { const c = getComputedStyle(e); return c.visibility !== 'hidden' && c.display !== 'none' && +c.opacity > 0.05; };
          const fixed = (e: Element | null): boolean => { for (let x = e; x; x = x.parentElement) { const q = getComputedStyle(x).position; if (q === 'fixed' || (q === 'sticky' && !x.closest('#amrs-main'))) return true; } return false; };
          const bs = Array.from(document.querySelectorAll('button, a[href], [role="tab"], [role="button"]')).filter((e) => vis(e) && fixed(e) && e.getBoundingClientRect().width > 4); const name = (e: Element) => ((e as HTMLElement).innerText || e.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().slice(0, 40);
          const rs = bs.map((e) => ({ e, r: e.getBoundingClientRect() }));
          for (const { e, r } of rs) { if (r.left < -1 || r.right > W + 1 || r.top < -1 || r.bottom > H + 1) { let sc: Element | null = e.parentElement; let scroll = false; for (; sc; sc = sc.parentElement) if (sc.scrollWidth > sc.clientWidth + 2 && /auto|scroll/.test(getComputedStyle(sc).overflowX)) scroll = true; if (!scroll) out.off.push([name(e), Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)]); continue; } const t = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); if (t && t !== e && !e.contains(t) && !t.contains(e)) out.cov.push([name(e), name(t) || t.tagName]); }
          for (let i = 0; i < rs.length; i++) for (let j = i + 1; j < rs.length; j++) { const a = rs[i], b = rs[j]; if (a.e.contains(b.e) || b.e.contains(a.e)) continue; const x = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left), y = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top); if (x > 3 && y > 3) out.overlap.push([name(a.e), name(b.e), Math.round(x), Math.round(y)]); }
          let top = 0, bot = H; for (const e of Array.from(document.querySelectorAll('header, nav, [class*="actionBar"], [class*="dock"]'))) { if (!vis(e) || !fixed(e)) continue; const r = e.getBoundingClientRect(); if (r.height < 4) continue; if (r.top < H / 3) top = Math.max(top, r.bottom); else if (r.bottom > H / 2) bot = Math.min(bot, r.top); }
          out.free = Math.round(bot - top); out.H = H; out.wide = document.documentElement.scrollWidth - W; out.n = rs.map((x) => name(x.e)); return out; });
        const a = await probe(); await sh(page, `V52-bars-${n}-${turn}-${size}`); await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight)); await page.waitForTimeout(700); const b = await probe(); await sh(page, `V52-bars-${n}-${turn}-${size}-end`);
        const o = { top: a, end: { cov: b.cov, off: b.off, overlap: b.overlap, free: b.free } }; return { ok: ![a, b].some((x) => x.cov.length || x.off.length || x.overlap.length) && a.wide <= 1 && a.free > 60, detail: o };
      });
      await d.ctx.close();
    }
    await sweep(api, 'V52 S');
  });

  test('F today, ward, queue, checklists: reads held or failing', async ({ browser }) => {
    test.skip(!on('F')); test.setTimeout(1_800_000);
    const api = await adminApi(); const p = await pt(api); await givePen(p); await sign(p, 'Ondansetron');
    const NONE = /\b(No (?!phone|address|contact|matter|longer)[a-z][a-z' -]{2,50}|Nothing [a-z ]{3,40}|None\b[^.]{0,30}|of 0\b|0 (waiting|finished|shown|of)|Not given yet|not filled|\b0 (patients|orders))[^.]{0,40}/g;
    const SCR: Array<[string, string, string, ((g: Page) => Promise<unknown>)?]> = [['today', F.D.login, '/today'], ['queue', F.N.login, '/queue'], ['tasks', F.N.login, '/tasks'], ['ward list', F.N.login, '/ward'], ['ward', F.N.login, '/ward/184ac7d9-225a-41f8-bac7-c87b1327e1b0'], ['patients', F.D.login, '/patients'], ['dispensing', 'pharmacist', '/dispensing'], ['lab', 'lab_tech', '/lab'], ['cosign', F.D.login, '/cosign'], ['finish checklist', F.D.login, `/patient/${p.uuid}/summary`, (g) => g.getByRole('button', { name: /^Finish visit/ }).first().click({ timeout: 6000 })], ['discharge summary', F.D.login, `/patient/${p.uuid}/summary?open=discharge-summary`], ['visit summary', F.D.login, `/patient/${p.uuid}/summary?open=visit-summary`], ['results', F.D.login, `/patient/${p.uuid}/results`], ['visits', F.D.login, `/patient/${p.uuid}/visits`], ['forms', F.D.login, `/patient/${p.uuid}/forms`], ['credentialing', 'super_admin', '/settings/credentialing'], ['orders', F.D.login, `/patient/${p.uuid}/orders`], ['due', F.N.login, `/patient/${p.uuid}/medicines?view=due`]];
    // what a page needs to open at all is let through
    const PASS = /\/(session|systemsetting|privilege|role|user|app|concept|visittype|encountertype|location|metadata|orderentryconfig|orderfrequency)(\/|$)|translations|R4\/Patient\/|\/patient\/[0-9a-f-]+$/i; const pathOf = (u: string) => u.split('?')[0];
    for (const kind of ['normal', 'held', 'fail'] as const) for (const [n, who, url, act] of SCR) {
      const d = await ctxUser(browser, who); const page = d.page; let hit = 0;
      await step(page, 'F', `${n}, reads ${kind}: ${kind === 'normal' ? 'no lasting Loading' : 'no "none" and no 0'}`, async () => {
        if (kind !== 'normal') await page.route(/\/ws\//, (r) => { const q = r.request(); if (q.method() !== 'GET' || PASS.test(pathOf(q.url()))) return r.fallback(); hit++; return kind === 'fail' ? r.fulfill({ status: 500, contentType: 'application/json', body: '{}' }) : undefined; });
        await go(page, url); await page.waitForTimeout(kind === 'normal' ? 4000 : 6500); let acted = ''; if (act) { acted = await act(page).then(() => 'done', (e) => flat(String(e)).slice(0, 90)); await page.waitForTimeout(2500); }
        const dl = await dialogs(page); const m = dl ? await text(page.getByRole('dialog').last()) : await text(page.locator('#amrs-main')); const none = Array.from(m.replace(/Allergies not recorded/g, '').matchAll(NONE)).map((x) => x[0]); const load = m.match(/Loading[^.…]*…/g) ?? []; const print = dl ? await page.getByRole('dialog').last().getByRole('button', { name: /^Print/ }).first().isEnabled({ timeout: 600 }).catch(() => null) : null;
        const zero = await page.locator(dl ? '[role="dialog"]' : '#amrs-main').last().evaluate((e) => Array.from(e.querySelectorAll('h2, h3, [role="tab"], button, span, p, strong')).filter((x) => !x.children.length && x.textContent?.trim() === '0').length).catch(() => 0);
        await sh(page, `V52-none-${kind}-${n.replace(/\W+/g, '')}`); return { ok: kind === 'normal' ? !load.length : !none.length && !zero, detail: { hit, acted, none, zero, load, print, failed: m.match(/[^.]{0,40}(didn.t load|not up to date)[^.]{0,30}/gi)?.slice(0, 6), m: m.slice(0, 600) } };
      });
      await page.unrouteAll({ behavior: 'ignoreErrors' }); await d.ctx.close();
    }
    await sweep(api, 'V52 F');
  });

  test('N summaries of a visit that HAS vitals, a result and a diagnosis, reads held or failing', async ({ browser }) => {
    test.skip(!on('N')); test.setTimeout(900_000);
    const api = await adminApi(); const p = await pt(api); await givePen(p); const d0 = await ctxUser(browser, F.D.login); const g = d0.page;
    await go(g, `/patient/${p.uuid}/vitals`); await g.waitForTimeout(2000); await g.getByLabel(/^Systolic/).fill('121'); await g.getByLabel(/^Diastolic/).fill('79'); await g.getByRole('button', { name: 'Save vitals' }).click(); await g.waitForTimeout(3500);
    await go(g, `/patient/${p.uuid}/notes/new`); await g.waitForTimeout(2500); await g.getByLabel(/^Assessment/).first().fill('Synthetic'); await g.getByLabel(/Search diagnoses/i).first().fill('Asthma'); await g.waitForTimeout(2500); await g.getByRole('radio', { name: /Asthma/ }).or(g.getByRole('group', { name: 'Matching diagnoses' }).getByRole('button', { name: /Asthma/ })).first().click({ timeout: 6000 }); await g.getByRole('button', { name: 'Save note' }).click(); await g.waitForTimeout(3500); await d0.ctx.close();
    const WBC = (await REP('concept?q=white%20blood%20cells&v=custom:(uuid,display)')).results.find((x: any) => /^White blood cells$/i.test(x.display))?.uuid; const ob = await rest('POST', 'encounter', F.D.login, { patient: p.uuid, encounterType: ET_ORDER, visit: p.visit, location: OUTPATIENT, encounterProviders: [{ provider: F.D.provider, encounterRole: CLIN }], obs: [{ concept: WBC, value: 7.1 }] });
    const PASS2 = /\/session|systemsetting|\/privilege|\/role\b|\/user\b|\/app\b|translations|encountertype|visittype/i;
    for (const [n, url] of [['discharge summary', 'summary?open=discharge-summary'], ['visit summary', 'summary?open=visit-summary'], ['visits', 'visits'], ['finish checklist', 'summary']]) for (const [k, re] of [['nothing', null], ['obs and FHIR observations', /\/obs\b|Observation/], ['the visit list', /\/visit/], ['encounters', /encounter/i], ['diagnoses', /diagnos|condition/i], ['everything but the visit list', /^(?!.*(\/visit\?|\/patient\/[0-9a-f-]+(\?|$)|R4\/Patient)).*$/]] as Array<[string, RegExp | null]>) for (const how of re ? ['held', 'fail'] : ['-']) {
      const d = await ctxUser(browser, F.D.login); const page = d.page; const hit = new Set<string>(); const short = (u: string) => u.split('/ws/')[1].replace(/[0-9a-f]{8}-[0-9a-f-]+/g, ':id').slice(0, 70);
      await step(page, 'N', `${n}, ${k} ${how}: no "None recorded" for what is there`, async () => {
        if (re) await page.route(/\/ws\//, (r) => { const q = r.request(); if (q.method() !== 'GET' || PASS2.test(q.url().split('?')[0]) || !re.test(q.url())) return r.fallback(); hit.add(short(q.url())); return how === 'fail' ? r.fulfill({ status: 500, contentType: 'application/json', body: '{}' }) : undefined; });
        await go(page, `/patient/${p.uuid}/${url}`); await page.waitForTimeout(6000); if (n === 'finish checklist') { await page.getByRole('button', { name: /^Finish visit/ }).first().click({ timeout: 6000 }).catch(() => undefined); await page.waitForTimeout(1500); } const s = (await dialogs(page)) ? page.getByRole('dialog').last() : page.locator('#amrs-main'); const t = await text(s); await sh(page, `V52-sum-${n.replace(/ /g, '')}-${k.replace(/\W+/g, '').slice(0, 12)}-${how}`); const print = await s.getByRole('button', { name: /^Print/ }).first().isEnabled({ timeout: 800 }).catch(() => null);
        const f = { dx: t.match(/Diagnoses:? .{0,45}/)?.[0], vit: t.match(/Vitals: .{0,50}/)?.[0], res: t.match(/Results: .{0,45}/)?.[0], al: t.match(/Allergies.{0,40}/)?.[0] }; const none = Object.values(f).filter((x) => /^(Diagnoses:?|Vitals:|Results:) (None recorded|No )/.test(x ?? '')).concat(n === 'finish checklist' ? (t.match(/(Note|Diagnoses|Prescription) ?Not yet/g) ?? []).filter((x) => !/Presc/.test(x)) : []); (f as any).t = n === 'finish checklist' ? t.slice(0, 400) : undefined;
        return { ok: !none.length, detail: { ob: ob.status, f, print, warn: t.match(/[^.]*(didn.t load|not up to date|still loading|Not confirmed)[^.]*/gi)?.slice(0, 3), hit: [...hit].slice(0, 14) } };
      });
      await page.unrouteAll({ behavior: 'ignoreErrors' }); await d.ctx.close();
    }
    await sweep(api, 'V52 N');
  });

  test('Q a form that was filled, the read of filled forms held or failing', async ({ browser }) => {
    test.skip(!on('Q')); test.setTimeout(300_000);
    const api = await adminApi(); const p = await pt(api); const forms = (await REP('form?v=custom:(uuid,name,published,retired,encounterType:(uuid))&limit=100')).results.filter((x: any) => x.published && !x.retired && x.encounterType);
    const made: any[] = []; for (const f of forms.slice(0, 8)) made.push([f.name, (await rest('POST', 'encounter', F.D.login, { patient: p.uuid, encounterType: f.encounterType.uuid, form: f.uuid, visit: p.visit, location: OUTPATIENT, encounterProviders: [{ provider: F.D.provider, encounterRole: CLIN }] })).status]);
    for (const kind of ['normal', 'held', 'fail']) { const d = await ctxUser(browser, F.D.login); const page = d.page; let n = 0;
      await step(page, 'Q', `forms, filled today, that read ${kind}: ${kind === 'normal' ? 'says when' : 'never "not filled"'}`, async () => { if (kind !== 'normal') await page.route(/\/encounter\?patient=[^&]+&fromdate/, (r) => { n++; return kind === 'fail' ? r.fulfill({ status: 500, contentType: 'application/json', body: '{}' }) : undefined; }); await go(page, `/patient/${p.uuid}/forms`); await page.waitForTimeout(6000); const t = await text(page.locator('#amrs-main')); await sh(page, `V52-forms-${kind}`); return { ok: kind === 'normal' ? /last filled/i.test(t) : !/not filled/i.test(t), detail: { n, made, t: t.slice(0, 700) } }; });
      await page.unrouteAll({ behavior: 'ignoreErrors' }); await d.ctx.close(); }
    await sweep(api, 'V52 Q');
  });

  test('R appointment reads (POST) held or failing', async ({ browser }) => {
    test.skip(!on('R')); test.setTimeout(300_000); const api = await adminApi(); const p = await pt(api);
    for (const kind of ['held', 'fail']) for (const [n, url] of [['summary', `/patient/${p.uuid}/summary`], ['finish checklist', `/patient/${p.uuid}/summary`], ['today', '/today']]) { const d = await ctxUser(browser, F.D.login); const page = d.page; let hit = 0;
      await step(page, 'R', `${n}, appointments ${kind}: no "none"`, async () => { await page.route(/\/ws\/.*appointments?\//, (r) => { hit++; return kind === 'fail' ? r.fulfill({ status: 500, contentType: 'application/json', body: '{}' }) : undefined; }); await go(page, url); await page.waitForTimeout(6000); if (n === 'finish checklist') { await page.getByRole('button', { name: /^Finish visit/ }).first().click({ timeout: 6000 }); await page.waitForTimeout(1500); } const t = await text((await dialogs(page)) ? page.getByRole('dialog').last() : page.locator('#amrs-main')); await sh(page, `V52-appt-${n.replace(' ', '')}-${kind}`); const bad = t.match(/(No appointments[^.]{0,30}|Follow-up Not yet|0 of 0)/gi); return { ok: hit > 0 && !bad, detail: { hit, bad, near: t.match(/(Follow-up|Upcoming visits|Appointments today).{0,140}/)?.[0] } }; });
      await page.unrouteAll({ behavior: 'ignoreErrors' }); await d.ctx.close(); }
    await sweep(api, 'V52 R');
  });

  test('Y printed summaries and the discharge checklist, reads held or failing', async ({ browser }) => {
    test.skip(!on('Y')); test.setTimeout(900_000); const api = await adminApi();
    const ROUTES: Array<[string, RegExp | null]> = [['normal', null], ['all but the visit', /^(?!.*(\/visit(\/|\?|$)|\/patient\/[0-9a-f-]+(\?|$)|R4\/Patient)).*$/], ['the visit', /\/visit(\/|\?|$)/]];
    const KEEP = /\/(session|systemsetting|privilege|role|user|app|location|encountertype|visittype|concept)(\/|$)/;
    const block = async (page: Page, re: RegExp | null, how: string) => { let hit = 0; if (re) await page.route(/\/ws\//, (r) => { const q = r.request(); if (q.method() !== 'GET' || KEEP.test(q.url().split('?')[0]) || !re.test(q.url())) return r.fallback(); hit++; return how === 'fail' ? r.fulfill({ status: 500, contentType: 'application/json', body: '{}' }) : undefined; }); return () => hit; };
    if (process.env.V48_FLOWS !== 'ward') for (const n of ['discharge-summary', 'visit-summary']) for (const [k, re] of ROUTES) for (const how of re ? ['held', 'fail'] : ['-']) {
      const d = await ctxUser(browser, F.D.login); const page = d.page; page.setDefaultTimeout(9000);
      await step(page, 'Y', `print ${n}, ${k} ${how}: nothing falsely "none" on paper`, async () => {
        const hit = await block(page, re, how); await go(page, `/patient/${F.SU.uuid}/summary?open=${n}`); await page.waitForTimeout(6000); const b = page.getByRole('dialog').last().getByRole('button', { name: /^Print/ }).first(); const en = await b.isEnabled({ timeout: 800 }).catch(() => null); const o: any = { hit: hit(), en, screen: (await text(page.getByRole('dialog').last())).slice(0, 200) };
        if (en) { await b.click(); await page.waitForTimeout(1500); o.paper = await page.evaluate(() => (document.getElementById('amrs-rx-print') as HTMLIFrameElement | null)?.contentDocument?.body?.innerText?.replace(/\s+/g, ' ') ?? null); const doc = await page.evaluate(() => (document.getElementById('amrs-rx-print') as HTMLIFrameElement | null)?.srcdoc ?? ''); if (doc) { const g = await d.ctx.newPage(); await g.setContent(doc); await g.screenshot({ path: path.join(RUN_OUT, 'results/screens', `V52-paper-${process.env.V33_THEME}-${n}-${k.replace(/ /g, '')}-${how}.png`), fullPage: true }).catch(() => undefined); await g.close(); } }
        return { ok: en ? !!o.paper && !/(Results|Vitals|Medicines[^.]{0,20}|Allergies): ?(None|No )/i.test(o.paper) : how !== '-', detail: o };
      });
      await page.unrouteAll({ behavior: 'ignoreErrors' }); await d.ctx.close();
    }
    const p = await pt(api); await sign(p, 'Ondansetron'); const WBC = (await REP('concept?q=white%20blood%20cells&v=custom:(uuid,display)')).results.find((x: any) => /^White blood cells$/i.test(x.display))?.uuid;
    await rest('POST', 'encounter', F.D.login, { patient: p.uuid, encounterType: ET_ORDER, visit: p.visit, location: OUTPATIENT, encounterProviders: [{ provider: F.D.provider, encounterRole: CLIN }], orders: [{ type: 'testorder', patient: p.uuid, concept: WBC, careSetting: CARE, orderer: F.D.provider, urgency: 'ROUTINE' }] });
    const W1 = '184ac7d9-225a-41f8-bac7-c87b1327e1b0'; const adm = await rest('POST', 'encounter', 'admin', { patient: p.uuid, encounterType: 'e22e39fd-7db2-45e7-80f1-60fa0d5a4378', visit: p.visit, location: W1, encounterProviders: [{ provider: F.D.provider, encounterRole: CLIN }] });
    for (const [k, re] of ROUTES.slice(0, 2)) { const d = await ctxUser(browser, F.D.login); const page = d.page; page.setDefaultTimeout(9000);
      await step(page, 'Y', `paper of a patient with a medicine, ${k} ${re ? 'fail' : '-'}: the medicines, or that they are missing`, async () => { await block(page, re, 'fail'); await go(page, `/patient/${p.uuid}/summary?open=discharge-summary`); await page.waitForTimeout(6000); await page.getByRole('dialog').last().getByRole('button', { name: /^Print/ }).first().click(); await page.waitForTimeout(1500); const paper = await page.evaluate(() => (document.getElementById('amrs-rx-print') as HTMLIFrameElement | null)?.contentDocument?.body?.innerText?.replace(/\s+/g, ' ') ?? ''); return { ok: re ? /Medicines.{0,60}(not|didn)/i.test(paper) : /Medicines to take/i.test(paper), detail: { paper } }; });
      await page.unrouteAll({ behavior: 'ignoreErrors' }); await d.ctx.close(); }
    for (const [k, re] of ROUTES) for (const how of re ? ['held', 'fail'] : ['-']) {
      const d = await ctxUser(browser, F.D.login); const page = d.page; page.setDefaultTimeout(9000);
      await step(page, 'Y', `discharge checklist, ${k} ${how}: no false "None" or "Not saved yet"`, async () => {
        await go(page, `/ward/${W1}`); await page.waitForTimeout(3500); const hit = await block(page, re, how); await page.getByRole('button', { name: new RegExp(`^Open ${p.name}`) }).first().click(); await page.waitForTimeout(3500); const s = page.getByRole('dialog').last(); await s.getByRole('button', { name: /^Discharge/ }).first().click(); await page.waitForTimeout(3000); const t = await text(page.getByRole('dialog').last()); await sh(page, `V52-discheck-${k.replace(/ /g, '')}-${how}`); const bad = t.match(/(pending ?None|Not saved yet|0 tests)/gi);
        return { ok: how === '-' ? /1 test waiting/.test(t) : !bad, detail: { adm: adm.status, hit: hit(), bad, t: t.slice(0, 700) } };
      });
      await page.unrouteAll({ behavior: 'ignoreErrors' }); await d.ctx.close();
    }
    await sweep(api, 'V52 Y');
  });

  test('G names, pill, dark tabs, toast place, Call next', async ({ browser }) => {
    test.skip(!on('G')); test.setTimeout(900_000);
    const api = await adminApi(); const p = await pt(api); await sign(p, 'Ondansetron'); const po = [await ask(p, 'Paracetamol 500mg'), await ask(p, 'Ondansetron')];
    for (const turn of ['portrait', 'landscape'] as const) for (const theme of ['light', 'dark'] as const) {
      const d = await ctxUser(browser, F.D.login); const page = d.page; await page.addInitScript((th) => window.localStorage.setItem('agenticmrs.theme', th), theme); await page.emulateMedia({ colorScheme: theme }); await page.setViewportSize(turn === 'landscape' ? { width: VP[1], height: VP[0] } : { width: VP[0], height: VP[1] }); page.setDefaultTimeout(8000);
      await step(page, 'G', `menu: name and Sign out apart, ${turn} ${theme}`, async () => { await go(page, '/today'); await page.locator('header').getByRole('button', { name: /menu/i }).first().click(); await page.waitForTimeout(900); const s = page.getByRole('dialog').last(); const o = await s.evaluate((e) => { const all = Array.from(e.querySelectorAll('*')).filter((x) => !x.children.length); const rr = (x?: Element) => { if (!x) return null; const g = document.createRange(); g.selectNodeContents(x); const r = g.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom].map(Math.round); }; return { name: rr(all.find((x) => /Cosigner-Forty/.test(x.textContent ?? ''))), out: rr(all.find((x) => /^Sign out$/.test((x.textContent ?? '').trim()))) }; }); await sh(page, `V52-menu-${turn}-${theme}`); const [a, b] = [o.name, o.out] as any; return { ok: !!a && !!b && !(a[2] > b[0] && a[0] < b[2] && a[3] > b[1] && a[1] < b[3]), detail: o }; });
      await step(page, 'G', `chosen tab and pill, ${turn} ${theme}`, async () => { await go(page, `/patient/${p.uuid}/medicines?view=due`); const seg = await page.evaluate(() => { const lum = (c: string) => { const m = (c.match(/[\d.]+/g) ?? []).map(Number); const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(m[0]) + 0.7152 * f(m[1]) + 0.0722 * f(m[2]); }; const on = Array.from(document.querySelectorAll('#amrs-main [role="radio"][aria-checked="true"], #amrs-main [role="tab"][aria-selected="true"], #amrs-main input[type="radio"]:checked + *')).pop() as HTMLElement | undefined; if (!on) return 'no segment'; let t: HTMLElement | null = on.parentElement; while (t && /rgba\(0, 0, 0, 0\)|transparent/.test(getComputedStyle(t).backgroundColor)) t = t.parentElement; let c: HTMLElement = on; const bg = getComputedStyle(c).backgroundColor; const a = lum(bg), b = lum(getComputedStyle(t!).backgroundColor); return { bg, track: getComputedStyle(t!).backgroundColor, ratio: +((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)).toFixed(2), shadow: getComputedStyle(on).boxShadow.slice(0, 90), border: getComputedStyle(on).border }; }); await sh(page, `V52-seg-${turn}-${theme}`); await go(page, `/patient/${p.uuid}/summary`); await sh(page, `V52-pill-${turn}-${theme}`); return { ok: typeof seg !== 'string', detail: seg }; });
      await d.ctx.close();
      const n = await ctxUser(browser, F.N.login); const q = n.page; await q.addInitScript((th) => window.localStorage.setItem('agenticmrs.theme', th), theme); await q.emulateMedia({ colorScheme: theme }); await q.setViewportSize(turn === 'landscape' ? { width: VP[1], height: VP[0] } : { width: VP[0], height: VP[1] }); q.setDefaultTimeout(8000);
      await step(q, 'G', `Call next after a scroll: whole name, ${turn} ${theme}`, async () => { await go(q, '/queue'); await q.waitForTimeout(2500); const b = q.getByRole('button', { name: /^Call next/ }).first(); const m = () => b.evaluate((e) => ({ sw: e.scrollWidth, cw: e.clientWidth, t: (e as HTMLElement).innerText })).catch(() => null); const a = await m(); await q.mouse.move(100, 200); await q.mouse.wheel(0, 300); await q.waitForTimeout(1200); const z = await m(); const y = await q.evaluate(() => scrollY); await sh(q, `V52-callnext-${turn}-${theme}`); return { ok: !!z && z.sw <= z.cw + 1 && y > 0, detail: { a, z, y } }; });
      await step(q, 'G', `a late "not saved" never lies on the reason box, ${turn} ${theme}`, async () => { await go(q, `/cosign/${po[0]}`); let free: () => void = () => undefined; const g = new Promise<void>((r) => { free = r; }); await q.route(/withdraw/, async (r) => { await g; await r.fulfill({ status: 500, contentType: 'application/json', body: '{}' }).catch(() => undefined); }); await q.getByRole('button', { name: /^Withdraw/ }).first().click(); await q.waitForTimeout(500); const s = q.getByRole('dialog').last(); const a0 = s.locator('textarea').first(); if (await a0.count()) await a0.fill('first'); await s.getByRole('button', { name: /^Withdraw$/ }).last().click(); await q.waitForTimeout(500); await s.getByRole('button', { name: /^Close/ }).first().click(); await q.waitForTimeout(500); await nav(q, `/cosign/${po[1]}`); await q.waitForTimeout(2500); await q.getByRole('button', { name: /^Withdraw/ }).first().click(); await q.waitForTimeout(700); const ta = q.getByRole('dialog').last().locator('textarea').first(); await ta.fill('second reason'); free(); await q.waitForTimeout(1500); const o = await q.evaluate(() => { const r = (e: Element | null) => { if (!e) return null; const x = e.getBoundingClientRect(); return [x.left, x.top, x.right, x.bottom].map(Math.round); }; const t = document.querySelector('[data-testid="toast-place"]'); return { toast: r(t?.firstElementChild ?? null), box: r(Array.from(document.querySelectorAll('[role="dialog"] textarea')).pop() ?? null), words: t?.textContent?.slice(0, 140) }; }); await sh(q, `V52-toast-${turn}-${theme}`); const [a, b] = [o.toast, o.box] as any; return { ok: !!a && !!b && a[3] - a[1] > 5 && !(a[3] > b[1] + 1 && a[1] < b[3] - 1), detail: o }; });
      await n.ctx.close();
    }
    await sweep(api, 'V52 G');
  });
});
