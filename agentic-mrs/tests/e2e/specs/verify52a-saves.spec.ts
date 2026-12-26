/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * ui-tester VERIFY52-A (episodes 1.9.9, bundle 5c6d79e71f71), from verify48a-new.spec.ts: every save against reads that hang, fail or are slow.
 * SYNTHETIC only: Zzwa patients made here and voided at the end; staff from tools/verify47a_data.py setup <tag>.
 * From the moment the FIRST write is accepted, every read of /ws/ (except session and metadata) is
 *   normal  untouched            held   never answered until released      fail  aborted
 *   slow    answered after 9 s   dbl    untouched, each main button is tapped twice (90 ms and 250 ms later, at the same spot)
 *   back    history.back() at once after the write
 *   menu / tab / hback   the reply waits while the user leaves with real taps: menu, Patients, the next patient | the tab bar | Back;
 *           V49_FATE says what the reply is then: ok | refuse (500, nothing stored) | lost (stored, no reply) | dead (as lost, and reads fail too)
 *   lost    the write reaches the server, its reply is dropped
 * Records: writes that reached the server, when the success words came (ms after the last reply), where the screen is, the list the
 * item belongs to (opened inside the app, so the cache counts), the "still loading" message, and the server's own count.
 * env: V47_TAG, V48_MODES, V48_GROUPS, V48_FLOWS
 */
import * as fs from 'fs';
import * as path from 'path';
import { BASE, FHIR, LOCATION, REST, RUN_OUT, SPA, personaPassword, test, type BrowserContext, type Page, type Route } from '../fixtures';
import { append } from './persona-lib';
import { CFG, THEME, VP, rec, sh } from './verify33-lib';
import { ALBENDAZOLE, CIEL, CLINICIAN_ROLE, DIALOG, FACILITY_VISIT, FLOWS, ORDER_ET, OUTPATIENT, adminApi, dlg, fillDrug, go, j, need, openEntries, pickDefaults, providerOf, restPatient, sendForCosign, sweep, tapNamed, toClean, type Ctx, type Pt } from './writes-lib';

const TAG = process.env.V47_TAG ?? 'm390';
const F = JSON.parse(fs.readFileSync(path.join(RUN_OUT, `v47a-${TAG}.json`), 'utf8'));
const list = (v: string | undefined, d: string) => (v || d).split(/[ ,]+/).filter(Boolean);
const MODES = list(process.env.V48_MODES, 'normal held fail slow dbl back lost menu tab hback');
/** closes only the sheet, and stays on the page: X, the phone's Back, swipe down, the page behind, "Don't wait" */
const CLOSE = ['x', 'sback', 'swipe', 'outside', 'dontwait'];
const LEAVE = ['menu', 'tab', 'hback', ...CLOSE];
const FATE = process.env.V49_FATE || 'ok';
const GROUPS = list(process.env.V48_GROUPS, 'chart prog visit lab ward cosign disp give consult declined more');
const ONLYF = list(process.env.V48_FLOWS, '');
const basic = (u: string, p: string) => 'Basic ' + Buffer.from(`${u}:${p}`).toString('base64');
const flat = (s: string) => s.replace(/\s+/g, ' ').trim();
const body = async (page: Page) => flat(await page.evaluate(() => { const d = document.querySelectorAll('[role="dialog"]'); return ((d.length ? (d[d.length - 1] as HTMLElement).innerText + ' || ' : '') + ((document.querySelector('main') as HTMLElement | null)?.innerText ?? document.body.innerText)); }).catch(() => ''));
const WARN = /Some of the chart is still loading/;
const LOADINGWORDS = /Loading|didn['’]t load|couldn['’]t (be )?load|Try again|couldn['’]t be checked/i;
/** app and metadata reads that are not about the patient */
const PASS_READ = /\/session|\/systemsetting|\/concept|\/privilege|\/role\b|\/user|\/app\b|\/orderfrequency|\/orderentryconfig|\/location|\/provider|\/form\b|\/visittype|\/encountertype|\/ValueSet|\/Location|\/appointmentService|\/program\?|\/drug|\/adt|\/config|\/ordertemplates|\/queue\?|\/ordertype|\/caresetting|\/attribute|\/personattributetype|\/patientidentifiertype|\/module|\/me\//i;

async function rest(method: string, url: string, who = 'admin', data?: unknown) {
  const r = await fetch(`${REST}/${url}`, { method, headers: { Authorization: who === 'admin' ? basic('admin', 'Admin123') : basic(who, personaPassword()), Accept: 'application/json', 'Content-Type': 'application/json' }, body: data ? JSON.stringify(data) : undefined });
  const t = await r.text();
  let b: any = null;
  try { b = JSON.parse(t); } catch { /* empty */ }
  return { status: r.status, body: b };
}
/** pending requests and consults are withdrawn by the 47A cleanup */
function reg(kind: string, v: unknown) {
  const f = path.join(RUN_OUT, `created-43-v47a-${TAG}.json`);
  const d = JSON.parse(fs.readFileSync(f, 'utf8'));
  (d[kind] ??= []).push(v);
  fs.writeFileSync(f, JSON.stringify(d, null, 1));
}

interface W { m: string; url: string; at: number; status: number }
interface Net { mode: string; armed: boolean; writes: W[]; held: Array<() => void>; reads: number; dropped: number; hit?: boolean; gate?: Promise<void>; open?: () => void; count: Record<string, number> }
async function open(browser: any, login: string) {
  const ctx: BrowserContext = await browser.newContext({ viewport: { width: VP[0], height: VP[1] }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, locale: 'en-US', colorScheme: THEME });
  await ctx.addInitScript((th) => {
    try { window.localStorage.setItem('agenticmrs.theme', th); } catch { /* off */ }
    const w = window as any;
    w.__say = [];
    const add = (n: Node | null) => {
      const t = ((n as HTMLElement | null)?.textContent ?? '').trim();
      if (t && t.length < 700) w.__say.push({ at: Date.now(), t });
    };
    const start = () => new MutationObserver((ms) => ms.forEach((m) => (m.type === 'characterData' ? add(m.target) : m.addedNodes.forEach(add)))).observe(document.documentElement, { subtree: true, childList: true, characterData: true });
    if (document.documentElement) start(); else document.addEventListener('DOMContentLoaded', start);
    document.addEventListener('click', (e) => {
      const el = (e.target as HTMLElement).closest?.('button') as HTMLElement | null;
      if (!w.__dbl || !e.isTrusted || !el) return;
      const name = (el.getAttribute('aria-label') || el.innerText || '').trim();
      if (!/^(Save|Sign|Send|Book|Enrol|Upload|Start|Finish|Stop|Confirm|Request|Admit|Delete|Yes|Complete|Add to queue|Call in|Done|Dispense|Decline|Cosign|Return|Withdraw|Accept|Remove|Don't resend|End|Change status|Pause|Close prescription)/i.test(name)) return;
      const { clientX: x, clientY: y } = e;
      for (const ms of [90, 250]) setTimeout(() => { w.__dbls = (w.__dbls ?? 0) + 1; (document.elementFromPoint(x, y)?.closest('button') as HTMLElement | null)?.click(); }, ms);
    }, true);
  }, THEME);
  await ctx.request.get(`${REST}/session`, { headers: { Authorization: basic(login, personaPassword()) } });
  await ctx.request.post(`${REST}/session`, { data: { sessionLocation: LOCATION } });
  const page = await ctx.newPage();
  const net: Net = { mode: 'normal', armed: false, writes: [], held: [], reads: 0, dropped: 0, count: {} };
  await ctx.route(/\/ws\//, async (route: Route) => {
    const rq = route.request();
    const m = rq.method();
    const u = rq.url();
    const isRead = m === 'GET' || /\/appointments\/search|\/safety|\/flags|cdss|conceptreferences/.test(u);
    if (/\/session|\/log/.test(u)) return route.continue().catch(() => undefined);
    if (isRead) { const k = u.split('/ws/')[1]; net.count[k] = (net.count[k] ?? 0) + 1; }
    if (isRead) {
      if (!net.armed || PASS_READ.test(u.replace(/\?.*(?=v=)/, '?'))) return route.continue().catch(() => undefined);
      net.reads++;
      if (net.mode === 'held') { net.held.push(() => void route.continue().catch(() => undefined)); return; }
      if (net.mode === 'fail') return route.abort().catch(() => undefined);
      if (net.mode === 'slow') { setTimeout(() => void route.continue().catch(() => undefined), 9000); return; }
      return route.continue().catch(() => undefined);
    }
    const away = LEAVE.includes(net.mode) && !net.hit;
    if (away && FATE === 'refuse') {
      net.hit = true;
      await net.gate;
      net.writes.push({ m, url: 'REFUSED', at: Date.now(), status: 500 });
      return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { message: '[org.openmrs.api.APIException: Zzwa refused]', code: 'x:1', detail: '' } }) }).catch(() => undefined);
    }
    let resp;
    try { resp = await route.fetch(); } catch { return route.abort().catch(() => undefined); }
    const w: W = { m, url: u.split('/ws/')[1].split('?')[0].replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ':id').replace(/\b\d+A{20,}/g, ':c'), at: Date.now(), status: resp.status() };
    if (/agenticmrs\/pendingorder$/.test(u) && resp.ok()) { const b = await resp.json().catch(() => null); if (b?.uuid) reg('pendingby', [login, b.uuid]); }
    if (/agenticmrs\/consult$/.test(u) && resp.ok()) { const b = await resp.json().catch(() => null); if (b?.uuid) reg('consultby', [login, b.uuid]); }
    const first = !net.writes.length;
    if (['held', 'fail', 'slow'].includes(net.mode)) net.armed = true;
    if (away) {
      net.hit = true;
      await net.gate;
      w.at = Date.now();
      if (FATE === 'dead') { net.mode = 'fail'; net.armed = true; }
      if (FATE !== 'ok' && resp.ok()) { net.writes.push(w); net.dropped++; return route.abort().catch(() => undefined); }
    }
    net.writes.push(w);
    if (net.mode === 'lost' && first && resp.ok()) { net.dropped++; return route.abort().catch(() => undefined); }
    await route.fulfill({ response: resp }).catch(() => undefined);
    if (net.mode === 'back' && first) await page.evaluate(() => window.history.back()).catch(() => undefined);
  });
  return { ctx, page, net, login };
}
/** Goes to another screen inside the app: the cache stays, as with a tap. */
const nav = (page: Page, p: string) => page.evaluate((u) => { window.history.pushState({}, '', u); window.dispatchEvent(new PopStateEvent('popstate', { state: {} })); }, `${new URL(SPA, BASE).pathname}${p}`);

const topSheet = (page: Page) => page.locator('[role="dialog"][aria-modal="true"]').last();
async function closeSheetBy(page: Page, how: string): Promise<string> {
  const d = topSheet(page);
  if (!(await d.count())) { // a form on a page: only Don't wait makes sense here
    const w = page.getByRole('button', { name: "Don't wait" }).first();
    if (how === 'dontwait' && (await w.count())) { await w.click({ timeout: 3000 }); await page.waitForTimeout(600); return "page: Don't wait"; }
    return 'NO SHEET';
  }
  const name = flat(await d.innerText().catch(() => '')).slice(0, 60);
  const n0 = await page.locator('[role="dialog"][aria-modal="true"]').count();
  if (how === 'x') await d.getByRole('button', { name: /^Close( menu)?$/ }).first().click({ timeout: 3000 });
  if (how === 'sback') await page.goBack();
  if (how === 'dontwait') await d.getByRole('button', { name: "Don't wait" }).first().click({ timeout: 3000 });
  if (how === 'outside') await page.mouse.click(VP[0] / 2, 8);
  if (how === 'swipe') {
    const b = (await d.boundingBox())!;
    await page.mouse.move(VP[0] / 2, b.y + 14); await page.mouse.down();
    for (let i = 1; i <= 8; i++) await page.mouse.move(VP[0] / 2, b.y + 14 + i * 45);
    await page.mouse.up();
  }
  await page.waitForTimeout(700);
  const n1 = await page.locator('[role="dialog"][aria-modal="true"]').count();
  return `${n1 < n0 ? 'closed' : 'STILL OPEN'} "${name}"`;
}

/** Leaves the screen with real taps. Returns how; the last screen is where the user means to be. */
async function leaveBy(page: Page, how: string, q: Pt): Promise<string> {
  if (CLOSE.includes(how)) return closeSheetBy(page, how);
  const said: string[] = [];
  const closeSheets = async () => {
    for (let i = 0; i < 4; i++) {
      const d = page.locator('[role="dialog"][aria-modal="true"]').last();
      if (!(await d.count()) || !(await d.isVisible().catch(() => false))) return;
      const name = flat(await d.innerText().catch(() => '')).slice(0, 40);
      const disc = d.getByRole('button', { name: /^(Discard|Leave|Yes, discard)/ });
      if (await disc.count()) await disc.first().click({ timeout: 3000 });
      else await d.getByRole('button', { name: /^Close( menu)?$/ }).first().click({ timeout: 3000 }).catch(async () => { said.push('close button off'); await page.goBack(); });
      await page.waitForTimeout(450);
      const stuck = (await page.locator('[role="dialog"][aria-modal="true"]').last().innerText().catch(() => '')) || '';
      if (flat(stuck).slice(0, 40) === name && i >= 1) { said.push(`X DOES NOTHING on "${name}", phone Back used`); await page.goBack(); await page.waitForTimeout(900); }
      else said.push(`closed "${name}"`);
    }
  };
  if (how === 'hback') {
    const sheet = await page.locator('[role="dialog"][aria-modal="true"]').count();
    await page.goBack();
    await page.waitForTimeout(500);
    if (sheet) { await closeSheets(); await page.getByRole('banner').getByRole('button', { name: /^Back/ }).or(page.locator('header a[aria-label^="Back"]')).first().click({ timeout: 4000 }).catch(() => said.push('no Back in the bar')); }
    else await closeSheets();
    await page.waitForTimeout(700);
    return said.join('; ');
  }
  await closeSheets();
  if (how === 'tab') {
    const bar = page.locator('[data-amrs-shell-root] > nav');
    for (let i = 0; i < 3 && !(await bar.count()); i++) { said.push('no tab bar here: Back first'); await page.goBack(); await page.waitForTimeout(900); await closeSheets(); }
    const t = bar.locator('a, button').filter({ hasText: /^(Vitals|Patients)$/ }).first();
    if (await t.getAttribute('aria-current').catch(() => null)) await bar.locator('a, button').filter({ hasText: /^(Results|Today)$/ }).first().click({ timeout: 4000 });
    else await t.click({ timeout: 5000 });
    await page.waitForTimeout(900);
    return said.join('; ');
  }
  await page.locator('header').getByRole('button', { name: /menu/i }).first().click({ timeout: 5000 });
  await page.waitForTimeout(500);
  const l = page.getByRole('dialog').last().getByRole('link', { name: /^Patients/ }).or(page.getByRole('dialog').last().getByRole('button', { name: /^Patients/ }));
  await l.first().click({ timeout: 5000 });
  await page.waitForTimeout(700);
  await closeSheets();
  const row = page.locator('main').getByRole('button', { name: new RegExp(q.name) }).or(page.locator('main').getByRole('link', { name: new RegExp(q.name) })).first();
  if (await row.isVisible({ timeout: 6000 }).catch(() => false) || await row.waitFor({ timeout: 8000 }).then(() => true, () => false)) await row.click({ timeout: 4000 });
  else said.push('next patient not in the list: stayed on Patients');
  await page.waitForTimeout(900);
  return said.join('; ');
}
const leftText = async (page: Page) => (await page.getByTestId('left-save').allInnerTexts().catch(() => [] as string[])).map((t) => flat(t).slice(0, 420));

interface V48Flow {
  id: string; group: string; login: string;
  run: (c: Ctx) => Promise<{ ok: RegExp; server?: () => Promise<unknown> }>;
  /** the list the item belongs to, and what it says there after the save (`gone`: must not say it any more) */
  list: (c: Ctx) => string; shows?: RegExp | ((c: Ctx) => RegExp); gone?: RegExp | ((c: Ctx) => RegExp);
}
const lib = (id: string) => FLOWS.find((f) => f.id === id)!.run;
const P = (s: string) => (c: Ctx) => `/patient/${c.P.uuid}/${s}`;
const DOC = F.D.login, NUR = F.N.login, DOC2 = F.X.login;
const drugLine = (c: Ctx, provider: string, drug: any, x: any = {}) => ({ type: 'drugorder', patient: c.P.uuid, careSetting: OUTPATIENT, orderer: provider, ...drug, dosingType: 'org.openmrs.SimpleDosingInstructions', dose: 1, doseUnits: CIEL(161553), route: CIEL(160240),
  frequency: c.state.freq, duration: 30, durationUnits: CIEL(1072), quantity: 30, quantityUnits: CIEL(1513), numRefills: 0, asNeeded: false, dosingInstructions: 'Synthetic VERIFY48 order', ...x });
async function placed(c: Ctx, drug: any, x: any = {}) {
  const pr = await providerOf(c.api);
  const r = await c.api.post(`${REST}/encounter`, { data: { patient: c.P.uuid, encounterType: ORDER_ET, location: LOCATION, visit: c.P.visit, encounterProviders: [{ provider: pr, encounterRole: CLINICIAN_ROLE }], orders: [drugLine(c, pr, drug, x)] } });
  need(r.ok(), `fixture order ${r.status()} ${(await r.text()).slice(0, 200)}`);
}
/** a request the nurse sent to the doctor (made over REST) */
async function pending(c: Ctx, drug: any, stop?: string) {
  const u = crypto.randomUUID();
  const line = stop ? { type: 'drugorder', action: 'DISCONTINUE', previousOrder: stop, patient: c.P.uuid, careSetting: OUTPATIENT, orderer: F.N.provider, orderReasonNonCoded: 'Zzwa synthetic' } : drugLine(c, F.N.provider, drug, { dosingInstructions: undefined, instructions: 'Synthetic VERIFY48 order' });
  const r = await rest('POST', 'agenticmrs/pendingorder', NUR, { uuid: u, cosigner: F.D.provider, note: 'VERIFY52A (synthetic)', basket: { patient: c.P.uuid, encounterType: ORDER_ET, visit: c.P.visit, location: LOCATION, encounterProviders: [{ provider: F.N.provider, encounterRole: CLINICIAN_ROLE }], obs: [], orders: [line] } });
  need(r.status < 300, `fixture request ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
  reg('pendingby', [NUR, u]);
  return u;
}
const poStatus = (u: () => string) => async () => (await rest('GET', `agenticmrs/pendingorder/${u()}`)).body?.status;
const orders = (c: Ctx) => async () => ((await j(c.api, `${REST}/order?patient=${c.P.uuid}&v=custom:(display,action,dateStopped)`)).results ?? []).map((o: any) => `${o.action}:${o.display}${o.dateStopped ? ' (stopped)' : ''}`.slice(0, 60)).sort();
const DR = {
  allegra: { drug: '14af1c0c-decd-41c0-ba07-95059f167ed2', concept: '8f446491-b746-43ae-bb22-1511aa0c5e29' }, albend: ALBENDAZOLE,
};
const back2 = async (page: Page, p: string, seed: string) => { await go(page, seed); await nav(page, p); await page.waitForTimeout(2500); };

const LIST: V48Flow[] = [
  { id: 'vitals.save', group: 'chart', login: DOC, run: lib('vitals.save'), list: P('summary'), shows: /121 ?\/ ?79/ },
  { id: 'allergy.add', group: 'chart', login: DOC, run: lib('allergy.add'), list: P('allergies'), shows: (c) => new RegExp(c.state.allergen, 'i') },
  { id: 'allergy.edit', group: 'chart', login: DOC, run: lib('allergy.edit'), list: P('allergies'), shows: /Moderate/ },
  { id: 'allergy.delete', group: 'chart', login: DOC, run: lib('allergy.delete'), list: P('allergies'), gone: (c) => new RegExp(c.state.allergen, 'i') },
  { id: 'diagnosis.add', group: 'chart', login: DOC, run: lib('diagnosis.add'), list: P('problems'), shows: /Diabetes mellitus, type 2/ },
  { id: 'condition.edit', group: 'chart', login: DOC, run: lib('condition.edit'), list: P('problems'), shows: /Inactive|Resolved/ },
  { id: 'note.save', group: 'chart', login: DOC, run: async (c) => { await go(c.page, `/patient/${c.P.uuid}/notes`); return lib('note.save')(c); }, list: P('notes'), shows: /VERIFY25/ },
  { id: 'immunization.add', group: 'chart', login: DOC, run: lib('immunization.add'), list: P('summary'), shows: /Dose 1|dose 1/ },
  { id: 'order.new', group: 'chart', login: DOC, run: lib('order.new'), list: P('orders'), shows: /Complete blood count/ },
  { id: 'medicine.add', group: 'chart', login: DOC, run: lib('medicine.add'), list: P('orders'), shows: /Paracetamol/ },
  { id: 'order.stop', group: 'chart', login: DOC, run: lib('order.stop'), list: P('orders'), gone: /Complete blood count/ },
  { id: 'medicine.stop', group: 'chart', login: DOC, run: lib('medicine.stop'), list: P('summary'), gone: /Active medicines[^]{0,200}Albendazole|Actions for Albendazole/ },
  { id: 'referral.save', group: 'chart', login: DOC, run: lib('referral.save'), list: P('notes'), shows: /Referral|Cardiology/ },
  { id: 'med.review', group: 'chart', login: DOC, list: P('summary'), shows: /reviewed (today|\d)|Medicines reviewed/i,
    run: async (c) => {
      await go(c.page, `/patient/${c.P.uuid}/summary`);
      need(await tapNamed(c.page, /Review medicines|^Review$/), 'Review medicines');
      const d = c.page.getByRole('dialog', { name: 'Review medicines' });
      const t = d.getByRole('radio', { name: 'Taking', exact: true }).or(d.getByRole('button', { name: /^Taking$/ }));
      for (let i = 0; i < (await t.count()); i++) await t.nth(i).click();
      await d.getByRole('button', { name: 'Save review' }).click();
      return { ok: /review(ed)? saved|Medicines reviewed|Reviewed/i };
    } },
  { id: 'record.add', group: 'chart', login: DOC, run: lib('record.add'), list: P('records'), shows: /VERIFY25 record/ },
  { id: 'contact.edit', group: 'visit', login: 'clerk', run: lib('contact.edit'), list: P('summary'), shows: /90000 ?00025/ },
  { id: 'appointment.book', group: 'prog', login: DOC, run: lib('appointment.book'), list: P('appointments'), shows: /10:30/ },
  { id: 'program.enrol', group: 'prog', login: DOC, run: lib('program.enrol'), list: P('programs'), shows: /Change status|Complete/ },
  { id: 'program.changeState', group: 'prog', login: DOC, run: lib('program.changeState'), list: P('programs'), shows: /./ },
  { id: 'program.complete', group: 'prog', login: DOC, run: lib('program.complete'), list: P('programs'), shows: /Completed/ },
  { id: 'episode.start', group: 'prog', login: DOC, run: lib('episode.start'), list: P('summary'), shows: /Zzwa episode/ },
  { id: 'carePlan.add', group: 'prog', login: DOC, run: lib('carePlan.add'), list: P('summary'), shows: /Zzwa (plan text|goal)/ },
  { id: 'visit.start', group: 'visit', login: NUR, run: async (c) => {
      for (const v of (await j(c.api, `${REST}/visit?patient=${c.Q.uuid}&includeInactive=false&v=custom:(uuid)`)).results ?? []) await c.api.post(`${REST}/visit/${v.uuid}`, { data: { stopDatetime: new Date().toISOString() } });
      return lib('visit.start')(c);
    }, list: (c) => `/patient/${c.Q.uuid}/summary`, gone: /Start visit/ },
  { id: 'queue.add', group: 'visit', login: NUR, list: () => '/queue', shows: (c) => new RegExp(c.P.family),
    run: async (c) => {
      await go(c.page, '/queue');
      await nav(c.page, `/patient/${c.P.uuid}/summary`);
      await c.page.waitForTimeout(3000);
      need(await tapNamed(c.page, /^Add to queue$/), 'Add to queue');
      await c.page.waitForTimeout(2000);
      const d = dlg(c.page);
      const tri = d.getByRole('radio', { name: /^Outpatient Triage/ });
      if (await tri.count()) await tri.first().click();
      const sel = flat(await d.innerText());
      const checked = (await d.getByRole('radio', { checked: true }).allInnerTexts()).join('|');
      need(!/^Test\b|best queue|TestingA/i.test(checked), `refused queue: ${checked}`);
      need(await tapNamed(c.page, /^Add to queue$/, DIALOG), `Add to queue in sheet: ${sel.slice(0, 120)}`);
      return { ok: /(added to|is in|in the) .*queue|Added to/i, server: async () => (await openEntries(c.api, c.P.uuid)).map((e: any) => `${e.queue.display}:${e.status.display}`) };
    } },
  { id: 'queue.callIn', group: 'visit', login: NUR, run: lib('queue.callIn'), list: () => '/queue', gone: (c) => new RegExp(`Call in ${c.P.name}`) },
  { id: 'queue.sendTo', group: 'visit', login: NUR, list: P('summary'), shows: /Outpatient Consultation/,
    run: async (c) => {
      if (!(await openEntries(c.api, c.P.uuid)).length) await queued(c);
      await go(c.page, `/patient/${c.P.uuid}/summary`);
      await c.page.getByTestId('chart-send-to').click();
      const s = c.page.getByRole('dialog', { name: 'Send to another queue' }).getByTestId('send-to-queue');
      need(/Outpatient (Consultation|Triage)/.test(await s.innerText()), `refused queue: ${await s.innerText()}`);
      await s.click();
      return { ok: /sent to Outpatient/i, server: async () => (await openEntries(c.api, c.P.uuid)).map((e: any) => `${e.queue.display}:${e.status.display}`) };
    } },
  { id: 'queue.done', group: 'visit', login: NUR, list: () => '/queue', gone: (c) => new RegExp(`Done with ${c.P.name}`),
    run: async (c) => {
      for (const e of await openEntries(c.api, c.P.uuid)) await c.api.post(`${REST}/queue-entry/${e.uuid}`, { data: { endedAt: new Date().toISOString() } });
      await queued(c, /service/i);
      return lib('queue.done')(c);
    } },
  { id: 'visit.end', group: 'visit', login: NUR, run: lib('visit.end'), list: P('summary'), shows: /Start visit/ },
  { id: 'lab.start', group: 'lab', login: 'lab_tech', run: lib('lab.start'), list: () => '/lab', shows: (c) => new RegExp(c.P.family) },
  { id: 'lab.enterResults', group: 'lab', login: 'lab_tech', run: lib('lab.enterResults'), list: P('results'), shows: /7\.2/ },
  { id: 'lab.decline', group: 'lab', login: 'lab_tech', run: lib('lab.decline'), list: () => '/lab', shows: /./ },
  { id: 'result.add', group: 'lab', login: 'lab_tech', run: lib('result.add'), list: P('results'), shows: /6\.8/ },
  { id: 'ward.admit', group: 'ward', login: DOC, run: lib('ward.admit'), list: P('summary'), shows: /Ward 1/ },
  { id: 'ward.transfer', group: 'ward', login: DOC, run: lib('ward.transfer'), list: () => `/ward/${WARDS['Ward 1']}`, shows: (c) => new RegExp(`${c.P.name}.{0,160}Transfer requested`) },
  { id: 'ward.admitHere', group: 'ward', login: DOC, list: () => `/ward/${WARDS['Ward 2']}`, shows: /Patients 1/,
    run: async (c) => {
      await go(c.page, `/ward/${WARDS['Ward 2']}`);
      need(await tapNamed(c.page, /^Requests/), 'Requests tab');
      need(await tapNamed(c.page, new RegExp(`${c.P.name}`)), 'request row on Ward 2');
      need(await tapNamed(c.page, /^Admit to Ward 2$/, DIALOG), 'Admit to Ward 2');
      return { ok: /admitted to Ward 2/, server: adt(c) };
    } },
  { id: 'ward.discharge', group: 'ward', login: DOC, list: () => `/ward/${WARDS['Ward 2']}`, gone: (c) => new RegExp(`Open ${c.P.name}`),
    run: async (c) => {
      await go(c.page, `/ward/${WARDS['Ward 2']}`);
      need(await tapNamed(c.page, new RegExp(`^Open ${c.P.name}(\\.|$)`)), 'Open patient on Ward 2');
      need(await tapNamed(c.page, /^Discharge/, DIALOG), 'Discharge');
      need(await tapNamed(c.page, /^Confirm discharge$/, DIALOG), 'Confirm discharge');
      return { ok: /discharged\./i, server: adt(c) };
    } },
  { id: 'cosign.send', group: 'cosign', login: NUR, list: P('orders'), shows: /Awaiting cosign.*Paracetamol/,
    run: async (c) => {
      await go(c.page, `/patient/${c.P.uuid}/orders`);
      need(await tapNamed(c.page, /^(New order|Place an order)$/), 'New order');
      await c.page.getByRole('radio', { name: 'Meds' }).click();
      await fillDrug(c, 'Paracetamol 500', /^Paracetamol 500mg\b/);
      need(await tapNamed(c.page, /^Review/), 'Review');
      await c.page.waitForTimeout(1500);
      if (!(await c.page.getByTestId('cosigner-chosen').isVisible().catch(() => false))) {
        await c.page.getByRole('combobox', { name: 'Cosigning doctor' }).pressSequentially('Cosigner-FortySeven', { delay: 30 });
        await c.page.getByRole('option', { name: new RegExp(F.D.name.split(' ').pop()!) }).first().click();
      }
      need(await sendForCosign(c, 'sent'), 'Send for cosign');
      return { ok: /Sent to .* for cosign/, server: async () => ((await j(c.api, `${REST}/agenticmrs/pendingorder?patient=${c.P.uuid}`)).results ?? []).length };
    } },
  { id: 'cosign.withdraw', group: 'cosign', login: NUR, list: P('orders'), gone: /Awaiting cosign.*Allegra/,
    run: async (c) => {
      const u = await pending(c, DR.allegra);
      await back2(c.page, `/cosign/${u}`, `/patient/${c.P.uuid}/orders`);
      await c.page.getByRole('button', { name: 'Withdraw', exact: true }).click();
      await dlg(c.page).getByRole('button', { name: 'Withdraw', exact: true }).click();
      return { ok: /Withdrawn/, server: poStatus(() => u) };
    } },
  { id: 'cosign.cosign', group: 'cosign', login: DOC, list: P('orders'), shows: /Active.{0,400}Allegra|Allegra.{0,120}Active/,
    run: async (c) => {
      const u = await pending(c, DR.allegra);
      await back2(c.page, `/cosign/${u}`, `/patient/${c.P.uuid}/orders`);
      await c.page.getByRole('button', { name: 'Cosign', exact: true }).click();
      return { ok: /Cosigned|cosigned/, server: orders(c) };
    } },
  { id: 'cosign.edit', group: 'cosign', login: DOC, list: P('orders'), shows: /Albendazole.{0,60}2 /,
    run: async (c) => {
      const u = await pending(c, DR.albend);
      await back2(c.page, `/cosign/${u}`, `/patient/${c.P.uuid}/orders`);
      await c.page.getByRole('button', { name: 'Edit and cosign', exact: true }).click();
      await c.page.getByRole('button', { name: /^Edit Albendazole/ }).click();
      await c.page.getByLabel('Dose', { exact: true }).fill('2');
      need(await tapNamed(c.page, /^Review/), 'Review');
      await c.page.getByRole('button', { name: /^Cosign (order|\d+ orders?)$/ }).click();
      return { ok: /cosigned/i, server: orders(c) };
    } },
  { id: 'cosign.requestStop', group: 'cosign', login: NUR, list: P('orders'), shows: /stop requested/i,
    run: async (c) => {
      await go(c.page, `/patient/${c.P.uuid}/orders`);
      need(await tapNamed(c.page, /^Request stop for Albendazole/) || ((await tapNamed(c.page, /^Actions for Albendazole/)) && (await tapNamed(c.page, /^Request stop/))), 'Request stop');
      const d = c.page.getByRole('dialog', { name: 'Request stop' });
      await d.getByRole('button', { name: 'Side effect' }).click();
      await c.page.waitForTimeout(1500);
      if (!flat(await d.innerText()).includes(F.D.name)) {
        await d.getByRole('combobox').first().pressSequentially('Cosigner-FortySeven', { delay: 30 });
        await c.page.getByRole('option', { name: new RegExp(F.D.name.split(' ').pop()!) }).first().click();
      }
      await d.getByRole('button', { name: 'Send for cosign' }).click();
      return { ok: /Stop request sent|Sent to|sent to/i, server: async () => ((await j(c.api, `${REST}/agenticmrs/pendingorder?patient=${c.P.uuid}`)).results ?? []).filter((x: any) => x.status === 'PENDING').length };
    } },
  { id: 'cosign.cosignStop', group: 'cosign', login: DOC, list: P('orders'), gone: /Meds.*Albendazole.{0,200}Active/,
    run: async (c) => {
      const u = (await j(c.api, `${REST}/agenticmrs/pendingorder?patient=${c.P.uuid}`)).results?.find((x: any) => x.status === 'PENDING')?.uuid;
      need(Boolean(u), 'no pending stop');
      await back2(c.page, `/cosign/${u}`, `/patient/${c.P.uuid}/orders`);
      await c.page.getByRole('button', { name: 'Cosign stop', exact: true }).click();
      return { ok: /Cosigned/, server: orders(c) };
    } },
  { id: 'cosign.return', group: 'cosign', login: DOC, list: () => '/cosign', gone: (c) => new RegExp(`${c.P.family} Albendazole`),
    run: async (c) => {
      c.state.ret = await pending(c, DR.albend);
      await back2(c.page, `/cosign/${c.state.ret}`, '/cosign');
      await c.page.getByRole('button', { name: /^Return to / }).click();
      await dlg(c.page).getByLabel('Reason (required)').fill('Zzwa synthetic reason');
      await dlg(c.page).getByRole('button', { name: 'Return', exact: true }).click();
      return { ok: /Returned to/, server: poStatus(() => c.state.ret) };
    } },
  { id: 'cosign.clear', group: 'cosign', login: NUR, list: () => '/tasks', gone: (c) => new RegExp(`${c.P.name} was returned`),
    run: async (c) => {
      if (!c.state.ret || (await poStatus(() => c.state.ret)()) !== 'RETURNED') {
        c.state.ret = await pending(c, DR.albend);
        await rest('POST', `agenticmrs/pendingorder/${c.state.ret}/return`, DOC, { reason: 'Zzwa synthetic reason' });
      }
      await back2(c.page, `/cosign/${c.state.ret}`, '/tasks');
      await c.page.getByRole('button', { name: "Don't resend" }).first().click();
      await dlg(c.page).getByRole('button', { name: "Don't resend" }).click();
      return { ok: /removed|Withdrawn|not be sent|won't/i, server: poStatus(() => c.state.ret) };
    } },
  { id: 'dispense.dispense', group: 'disp', login: 'pharmacist', list: () => '/dispensing', gone: (c) => new RegExp(`Allegra 180mg[^]{0,40}${c.P.family}|Open Allegra 180mg for ${c.P.name}`),
    run: async (c) => {
      if (process.env.V48_MODES?.includes('hback')) await go(c.page, '/today');
      await placed(c, DR.allegra); await placed(c, DR.albend);
      if (process.env.V48_MODES?.includes('hback')) { await go(c.page, '/today'); await nav(c.page, '/dispensing'); await c.page.waitForTimeout(3000); } else await go(c.page, '/dispensing');
      await c.page.getByRole('button', { name: `Open Allegra 180mg for ${c.P.name}` }).click();
      const s = c.page.getByRole('dialog', { name: 'Allegra 180mg' });
      await s.getByRole('button', { name: 'Dispense', exact: true }).click();
      await s.getByRole('button', { name: 'Dispense', exact: true }).click();
      return { ok: /Dispensed\. It is under/, server: disp(c) };
    } },
  { id: 'dispense.pause', group: 'disp', login: 'pharmacist', list: () => '/dispensing', gone: (c) => new RegExp(`Open Albendazole Co 400mg for ${c.P.name}`),
    run: async (c) => {
      if (process.env.V48_MODES?.includes('hback')) { await go(c.page, '/today'); await nav(c.page, '/dispensing'); await c.page.waitForTimeout(3000); } else await go(c.page, '/dispensing');
      await c.page.getByRole('button', { name: `Open Albendazole Co 400mg for ${c.P.name}` }).click();
      const s = c.page.getByRole('dialog', { name: 'Albendazole Co 400mg' });
      await s.getByRole('button', { name: 'Pause' }).click();
      await s.getByRole('radio', { name: 'Medications unavailable' }).first().click();
      await s.getByRole('button', { name: 'Confirm pause' }).click();
      return { ok: /Prescription paused/ };
    } },
  { id: 'dispense.close', group: 'disp', login: 'pharmacist', list: () => '/dispensing', shows: /./,
    run: async (c) => {
      const o = ((await j(c.api, `${REST}/order?patient=${c.P.uuid}&v=custom:(uuid,display)`)).results ?? []).length;
      need(o > 0, 'no order'); await placed(c, { drug: ALBENDAZOLE.drug, concept: ALBENDAZOLE.concept }).catch(() => undefined);
      if (process.env.V48_MODES?.includes('hback')) { await go(c.page, '/today'); await nav(c.page, '/dispensing'); await c.page.waitForTimeout(3000); } else await go(c.page, '/dispensing');
      await tapNamed(c.page, /^Paused/);
      await c.page.getByRole('button', { name: `Open Albendazole Co 400mg for ${c.P.name}` }).first().click();
      const s = c.page.getByRole('dialog', { name: 'Albendazole Co 400mg' });
      await s.getByRole('button', { name: 'Close prescription' }).click();
      await s.getByRole('radio', { name: 'Duplicate therapy' }).first().click();
      await s.getByRole('button', { name: 'Confirm close' }).click();
      return { ok: /Prescription closed/, server: disp(c) };
    } },
  { id: 'give.prn', group: 'give', login: NUR, list: P('medicines?view=due'), shows: /Last given|Given and recorded/,
    run: async (c) => {
      await placed(c, DR.albend, { asNeeded: true, asNeededCondition: 'pain' });
      await go(c.page, `/patient/${c.P.uuid}/medicines?view=due`);
      await c.page.getByRole('button', { name: /^Give: Albendazole/ }).click();
      const s = dlg(c.page);
      const g = s.getByRole('radio', { name: /pain/i }).or(s.getByRole('button', { name: /pain/i })).first();
      if (await g.isVisible().catch(() => false)) await g.click(); else await pickDefaults(c.page);
      await s.getByRole('button', { name: /^Save/ }).click();
      return { ok: /Recorded: .*given/i, server: async () => ((await j(c.api, `${REST}/encounter?patient=${c.P.uuid}&v=custom:(uuid,obs:(display))`)).results ?? []).filter((e: any) => e.obs.some((o: any) => /Medication administration/.test(o.display))).length };
    } },
  { id: 'give.error', group: 'give', login: NUR, list: P('medicines?view=due'), shows: /./,
    run: async (c) => {
      await go(c.page, `/patient/${c.P.uuid}/medicines?view=due`);
      await tapNamed(c.page, /^Show given and recorded/);
      need(await tapNamed(c.page, /^Entered in error: Albendazole/), 'Entered in error');
      const es = c.page.getByRole('dialog').filter({ hasText: 'Entered in error?' });
      await es.getByRole('button', { name: 'Recorded twice', exact: true }).click();
      const no = es.getByRole('button', { name: 'No', exact: true });
      if (await no.isVisible().catch(() => false)) await no.click();
      await es.getByRole('button', { name: /^Mark as entered in error\./ }).first().click();
      return { ok: /Marked as entered in error/ };
    } },
  { id: 'consult.request', group: 'consult', login: DOC, list: P('consults'), shows: /VERIFY48/,
    run: async (c) => {
      await go(c.page, `/patient/${c.P.uuid}/consults`);
      await nav(c.page, `/patient/${c.P.uuid}/consults/new`);
      await c.page.getByRole('radio', { name: 'A colleague' }).click({ timeout: 30_000 });
      await c.page.getByRole('combobox', { name: 'Colleague' }).pressSequentially('Blocked-FortySeven', { delay: 30 });
      await c.page.getByRole('option', { name: new RegExp(F.X.name.split(' ').pop()!) }).first().click();
      await c.page.getByLabel('Question (required)').fill('Zzwa VERIFY48 please advise (synthetic)');
      await c.page.getByRole('button', { name: 'Send consult request' }).last().click();
      return { ok: /Consult request sent/, server: consults(c) };
    } },
  { id: 'consult.accept', group: 'consult', login: DOC2, list: () => '/consults', shows: /Accepted|accepted/,
    run: async (c) => {
      const u = ((await rest('GET', `agenticmrs/consult?patient=${c.P.uuid}`)).body?.results ?? [])[0]?.uuid;
      need(Boolean(u), 'no consult');
      c.state.consult = u;
      await back2(c.page, `/consult/${u}`, '/consults');
      await c.page.getByRole('button', { name: /^Accept$/ }).last().click();
      return { ok: /Accepted\./, server: consults(c) };
    } },
  { id: 'consult.decline', group: 'declined', login: DOC2, list: () => '/consults', shows: /./,
    run: async (c) => {
      const u = crypto.randomUUID();
      const r = await rest('POST', 'agenticmrs/consult', DOC, { uuid: u, patient: c.P.uuid, visit: c.P.visit, urgency: 'ROUTINE', question: 'Zzwa VERIFY49 please advise (synthetic)', consultant: F.X.provider });
      need(r.status < 300, `fixture consult ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
      reg('consultby', [DOC, r.body.uuid]);
      await back2(c.page, `/consult/${r.body.uuid}`, '/consults');
      await c.page.getByRole('button', { name: /^Decline…$/ }).last().click();
      await dlg(c.page).getByLabel('Reason (required)').fill('Not my area (synthetic)');
      await dlg(c.page).getByRole('button', { name: 'Decline', exact: true }).click();
      return { ok: /Declined/, server: consults(c) };
    } },
  { id: 'consult.answer', group: 'consult', login: DOC2, list: (c) => `/consult/${c.state.consult}`, shows: /Answered by/,
    run: async (c) => {
      await go(c.page, `/consult/${c.state.consult}`);
      await c.page.getByRole('button', { name: /^Write answer$/ }).last().click();
      await c.page.getByTestId('consult-answering').waitFor({ timeout: 20_000 });
      const t = c.page.locator('main textarea');
      for (let i = 0; i < Math.min(await t.count(), 6); i++) if (await t.nth(i).isVisible().catch(() => false)) await t.nth(i).fill('Zzwa VERIFY48 answer (synthetic)');
      await c.page.getByRole('button', { name: /^Save and answer$/ }).last().click();
      return { ok: /Consult answered/, server: consults(c) };
    } },
  { id: 'note.quick', group: 'more', login: DOC, list: P('notes'), shows: /VERIFY49 quick/,
    run: async (c) => {
      await go(c.page, `/patient/${c.P.uuid}/notes`);
      await nav(c.page, `/patient/${c.P.uuid}/notes/new`);
      await c.page.getByRole('radio', { name: 'Quick note' }).or(c.page.getByRole('tab', { name: 'Quick note' })).first().click({ timeout: 15_000 });
      await c.page.locator('main textarea').last().fill('Zzwa VERIFY49 quick note (synthetic)');
      await c.page.getByRole('button', { name: /^Save note$/ }).click();
      return { ok: /Note saved/, server: async () => (await adt(c)()).filter((x: string) => /Note/.test(x)).length };
    } },
  { id: 'note.handover', group: 'more', login: DOC, list: P('notes'), shows: /VERIFY49 hand/,
    run: async (c) => {
      await go(c.page, `/patient/${c.P.uuid}/notes`);
      await nav(c.page, `/patient/${c.P.uuid}/notes/new`);
      await c.page.getByRole('radio', { name: 'Hand-over' }).or(c.page.getByRole('tab', { name: 'Hand-over' })).first().click({ timeout: 15_000 });
      await c.page.locator('main textarea').first().fill('Zzwa VERIFY49 hand-over (synthetic)');
      await c.page.getByRole('button', { name: /^Save note$/ }).click();
      return { ok: /Note saved/, server: async () => (await adt(c)()).filter((x: string) => /Note/.test(x)).length };
    } },
  { id: 'episode.for.move', group: 'more', login: DOC, run: lib('episode.start'), list: P('summary'), shows: /Zzwa episode/ },
  { id: 'note.move', group: 'more', login: DOC, list: P('notes'), shows: /./,
    run: async (c) => {
      // a second, open episode to move the note to
      const en = ((await j(c.api, `${REST}/programenrollment?patient=${c.P.uuid}&v=custom:(uuid,program:(uuid),dateCompleted)`)).results ?? []).filter((x: any) => !x.dateCompleted);
if (en.length < 2) { const r = await c.api.post(`${REST}/programenrollment`, { data: { patient: c.P.uuid, program: 'b6a91e34-324c-4a29-b525-438fc91530c9', dateEnrolled: new Date(Date.now() - 6 * 86400_000).toISOString(), dateCompleted: new Date(Date.now() - 3 * 86400_000).toISOString(), location: LOCATION } }); need(r.ok(), `second episode ${r.status()} ${(await r.text()).slice(0, 160)}`); }
      await go(c.page, `/patient/${c.P.uuid}/notes`);
      need(await tapNamed(c.page, /^Move note from /), 'Move note');
      await dlg(c.page).getByRole('radio').first().click();
      await dlg(c.page).getByRole('button', { name: 'Move note' }).click();
      return { ok: /Note moved/ };
    } },
  { id: 'episode.end', group: 'more', login: DOC, run: lib('episode.end'), list: P('summary'), shows: /./ },
  { id: 'dx.for.delete', group: 'more', login: DOC, run: lib('diagnosis.add'), list: P('problems'), shows: /Diabetes/ },
  { id: 'condition.delete', group: 'more', login: DOC, run: lib('condition.delete'), list: P('problems'), gone: /Diabetes/ },
  { id: 'family.link', group: 'more', login: DOC, run: lib('family.link'), list: P('summary'), shows: /./ },
  { id: 'patient.photo', group: 'more', login: 'clerk', run: lib('patient.photo'), list: P('summary'), shows: /./ },
  { id: 'record.for.delete', group: 'more', login: DOC, run: lib('record.add'), list: P('records'), shows: /VERIFY25 record/ },
  { id: 'record.delete', group: 'more', login: DOC, run: lib('record.delete'), list: P('records'), gone: /VERIFY25 record/ },
  { id: 'critical.ack', group: 'more', login: DOC, list: P('results'), shows: /Acknowledged by/,
    run: async (c) => {
      const r = await c.api.post(`${REST}/encounter`, { data: { patient: c.P.uuid, encounterType: ORDER_ET, visit: c.P.visit, location: LOCATION, obs: [{ concept: CIEL(1133), value: 7.2 }] } });
      need(r.ok(), `critical value ${r.status()}`);
      await go(c.page, `/patient/${c.P.uuid}/results`);
      need(await tapNamed(c.page, /^Acknowledge .*potassium/i), 'Acknowledge');
      await c.page.getByRole('dialog', { name: 'Acknowledge this critical result?' }).getByRole('button', { name: 'Acknowledge', exact: true }).click();
      return { ok: /Acknowledged/ };
    } },
  { id: 'discharge.summary', group: 'more', login: DOC, list: P('notes'), shows: /VERIFY49 course|Discharge/,
    run: async (c) => {
      await go(c.page, `/patient/${c.P.uuid}/summary`);
      await go(c.page, `/patient/${c.P.uuid}/summary?open=discharge-summary`);
      const d = c.page.getByRole('dialog', { name: 'Discharge summary' });
      await d.getByRole('textbox', { name: /Course in hospital/ }).fill('Zzwa VERIFY49 course (synthetic)');
      await d.getByRole('button', { name: 'Save to chart' }).click();
      return { ok: /Discharge summary saved/, server: async () => (await adt(c)()).length };
    } },
  { id: 'order.ack', group: 'more', login: NUR, list: P('orders'), shows: /Acknowledged/,
    run: async (c) => {
      await placed(c, DR.albend);
      await go(c.page, `/patient/${c.P.uuid}/orders`);
      need(await tapNamed(c.page, /^Acknowledge /), 'Acknowledge order');
      return { ok: /Acknowledged/ };
    } },
];
const consults = (c: Ctx) => async () => ((await rest('GET', `agenticmrs/consult?patient=${c.P.uuid}`)).body?.results ?? []).map((x: any) => x.status);
const adt = (c: Ctx) => async () => ((await j(c.api, `${REST}/encounter?patient=${c.P.uuid}&v=custom:(encounterType:(display))`)).results ?? []).map((e: any) => e.encounterType.display).sort();
const disp = (c: Ctx) => async () => {
  let n = 0;
  for (const o of (await j(c.api, `${REST}/order?patient=${c.P.uuid}&v=custom:(uuid)`)).results ?? []) n += ((await j(c.api, `${FHIR}/MedicationDispense?prescription=${o.uuid}`)).entry ?? []).length;
  return n;
};
let WARDS: Record<string, string> = {};
async function queued(c: Ctx, st = /waiting/i) {
  const q = ((await j(c.api, `${REST}/queue?location=${LOCATION}&v=custom:(uuid,display,allowedStatuses:(uuid,display),allowedPriorities:(uuid,display))`)).results ?? []).find((x: any) => x.display === 'Outpatient Triage');
  need(Boolean(q), 'Outpatient Triage');
  await c.api.post(`${REST}/visit-queue-entry`, { data: { visit: { uuid: c.P.visit }, queueEntry: { status: { uuid: q.allowedStatuses.find((s: any) => st.test(s.display)).uuid }, priority: { uuid: q.allowedPriorities[0].uuid }, queue: { uuid: q.uuid }, patient: { uuid: c.P.uuid }, startedAt: new Date(Date.now() - 60_000).toISOString() } } });
}
const rx = (r: RegExp | ((c: Ctx) => RegExp) | undefined, c: Ctx) => (typeof r === 'function' ? r(c) : r);

for (const mode of MODES)
  for (const group of GROUPS)
    test(`saves ${mode} ${group} ${CFG}`, async ({ browser }) => {
      test.setTimeout(1_800_000);
      const flows = LIST.filter((f) => f.group === group && (!ONLYF.length || ONLYF.includes(f.id)));
      test.skip(!flows.length);
      const api = await adminApi();
      WARDS = Object.fromEntries(((await j(api, `${REST}/admissionLocation?v=custom:(ward:(uuid,display))`)).results ?? []).map((w: any) => [w.ward.display, w.ward.uuid]));
      const p: Pt = await restPatient(api, { visit: true, orders: group === 'chart' || group === 'lab' });
      const q: Pt = await restPatient(api, { visit: true });
      for (const x of [p, q]) append('v52-patients.jsonl', { uuid: x.uuid, name: x.name });
      const freq = (await j(api, `${REST}/orderfrequency?v=custom:(uuid,display)`)).results.find((f: { display: string }) => f.display === 'Once daily').uuid;
      const state: Record<string, any> = { freq };
      const ctxs: Record<string, Awaited<ReturnType<typeof open>>> = {};
      for (const f of flows) {
        const S = (ctxs[f.login] ??= await open(browser, f.login));
        const { page, net } = S;
        const c: Ctx = { page, api, P: p, Q: q, login: f.login, state };
        Object.assign(net, { mode, armed: false, writes: [], held: [], reads: 0, dropped: 0, hit: false });
        if (LEAVE.includes(mode)) net.gate = new Promise<void>((r) => { net.open = r; });
        const row: any = { cfg: CFG, mode, flow: f.id };
        const where = () => page.url().replace(/^.*\/agenticmrs/, '').replace(p.uuid, 'P').replace(q.uuid, 'Q');
        const errs: string[] = [];
        const onErr = (e: Error) => errs.push(e.message.slice(0, 160));
        page.on('pageerror', onErr);
        try {
          // the app is loaded and its list is in the cache before the save (as in real use)
          await go(page, f.list(c));
          await page.evaluate((d) => { (window as any).__dbl = d; }, mode === 'dbl').catch(() => undefined);
          page.once('load', () => void page.evaluate((d) => { (window as any).__dbl = d; }, mode === 'dbl').catch(() => undefined));
          if (mode === 'dbl') await S.ctx.addInitScript(() => { (window as any).__dbl = true; });
          const before = f.id;
          const r = await f.run(c);
          if (LEAVE.includes(mode)) {
            const t1 = Date.now();
            while (!net.hit && Date.now() - t1 < 12_000) await page.waitForTimeout(100);
            if (!net.hit) throw new Error(`no write sent; screen: ${(await body(page)).slice(0, 260)}`);
            row.fate = FATE;
            row.how = await leaveBy(page, mode, q);
            const u0 = where();
            // something else is open when the late answer comes: it must stay
            if (mode === 'x') { await page.locator('header').getByRole('button', { name: /menu/i }).first().click({ timeout: 3000 }).catch(() => undefined); await page.waitForTimeout(500); row.next0 = await page.getByRole('dialog').count(); }
            await sh(page, `V52S-${FATE}-${mode}-${f.id}-1left`);
            await page.waitForTimeout(1300);
            row.saving = await leftText(page);
            const at = Date.now();
            net.open?.();
            await page.waitForTimeout(FATE === 'ok' ? 2600 : 7000);
            const u1 = where();
            const mine = (await page.evaluate((t) => ((window as any).__say ?? []).filter((x: any) => x.at >= t).map((x: any) => x.t), at).catch(() => [])) as string[];
            const toast = page.locator('[data-testid="toast-place"]');
            row.toast = flat(await toast.innerText().catch(() => ''));
            row.told = Array.from(new Set(mine.map(flat).filter((t) => t.includes(p.name) && t.length < 260))).slice(0, 5);
            row.u0 = u0; row.u1 = u1; row.stays = u0 === u1;
            if (mode === 'x') { row.next1 = await page.getByRole('dialog').count(); }
            row.left = await leftText(page);
            await sh(page, `V52S-${FATE}-${mode}-${f.id}-2after`);
            const op = toast.getByRole('button', { name: /^(Open|Open: .*)$/ }).first();
            if (await op.count()) { await op.click({ timeout: 3000 }).catch(() => undefined); await page.waitForTimeout(1500); row.open = { url: where(), named: (await body(page)).includes(p.name) }; }
            row.writes = net.writes.map((w) => `${w.m} ${w.status} ${w.url}`);
            row.server = r.server ? await r.server().catch((e) => String(e).slice(0, 100)) : undefined;
            if (mode === 'x') { await page.keyboard.press('Escape'); await page.waitForTimeout(500); }
            row.sheetsEnd = await page.getByRole('dialog').count();
            for (const b of await page.getByTestId('left-save').getByRole('button', { name: /^Close this message/ }).all()) await b.click({ timeout: 2000 }).catch(() => undefined);
            append('v52-leave.jsonl', row);
            continue;
          }
          const t0 = Date.now();
          while (!net.writes.length && Date.now() - t0 < 12_000) await page.waitForTimeout(200);
          if (!net.writes.length) throw new Error(`no write sent; screen: ${(await body(page)).slice(0, 260)}`);
          await page.waitForTimeout(mode === 'lost' ? 6000 : 2500);
          const last = () => net.writes[net.writes.length - 1].at;
          const says = async () => (await page.evaluate(() => (window as any).__say ?? []).catch(() => [])) as Array<{ at: number; t: string }>;
          const first = net.writes[0].at;
          const okAt = (await says()).find((x) => x.at >= first - 30 && r.ok.test(x.t));
          row.saidMs = okAt ? okAt.at - last() : null;
          row.said = okAt ? flat(okAt.t).slice(0, 140) : (await says()).filter((x) => x.at >= first).map((x) => flat(x.t).slice(0, 70)).filter((x, i, a) => a.indexOf(x) === i).slice(0, 8);
          row.url1 = where();
          row.busy = await page.evaluate(() => Array.from(document.querySelectorAll('button')).map((b) => (b as HTMLElement).innerText.trim()).filter((t) => /…$/.test(t) && !/^(Admit to ward|Send to|Decline|Delete|Open Send)/.test(t)));
          await sh(page, `V52S-${mode}-${before}-1after`);
          if (mode === 'lost') {
            row.afterLost = (await body(page)).slice(0, 500);
            // the user taps the same button again when the app says it is not saved
            row.lostWords = (row.afterLost.match(/(Not (saved|confirmed|sent|signed|recorded)[^.]*\.[^.]*\.?)/i) ?? [])[0] ?? null;
          }
          // the list, opened inside the app
          {
            const target = f.list(c);
            if (!page.url().endsWith(target)) await nav(page, target);
            await page.waitForTimeout(1500);
            const look = async () => {
              const t = await body(page);
              const names = (await page.evaluate(() => Array.from(document.querySelectorAll('button')).map((b) => b.getAttribute('aria-label') || b.innerText).join(' ; ')).catch(() => '')) as string;
              const all = `${t} ## ${names}`;
              const sk = await page.locator('main [aria-busy="true"], [data-testid^="skeleton"]').count();
              const s = rx(f.shows, c), g = rx(f.gone, c);
              return { right: (!s || s.test(all)) && (!g || !g.test(all)), loading: sk > 0 || LOADINGWORDS.test(t), warn: /Updating…|Not up to date|not up to date|Saved, updating|still loading/.test(await page.evaluate(() => document.body.innerText).catch(() => '')), text: t.slice(0, 260) };
            };
            row.list1 = await look();
            await sh(page, `V52S-${mode}-${before}-2list`);
            const wait = first + 8200 - Date.now();
            if (['held', 'fail', 'slow'].includes(mode)) {
              if (wait > 0) await page.waitForTimeout(wait);
              row.list2 = await look();
              row.warned = (await says()).some((x) => x.at >= first && WARN.test(x.t));
              await sh(page, `V52S-${mode}-${before}-3later`);
              net.armed = false; net.mode = 'normal';
              net.held.splice(0).forEach((h) => h());
              await page.waitForTimeout(mode === 'slow' ? 8000 : 5000);
              row.list3 = await look();
            } else {
              await page.waitForTimeout(3500);
              row.list3 = await look();
              row.flash = (await says()).filter((x) => x.at >= first && /Updating…|up to date|updating…/.test(x.t)).map((x) => x.at - first).slice(0, 4);
            }
          }
          row.writes = net.writes.map((w) => `${w.m} ${w.status} ${w.url}`);
          row.dbls = mode === 'dbl' ? await page.evaluate(() => (window as any).__dbls ?? 0).catch(() => null) : undefined;
          row.server = r.server ? await r.server().catch((e) => String(e).slice(0, 100)) : undefined;
        } catch (e) {
          row.error = flat(String((e as Error).message ?? e)).slice(0, 420);
          row.writes = net.writes.map((w) => `${w.m} ${w.status} ${w.url}`);
          row.at = where();
          await sh(page, `V52S-${mode}-${f.id}-error`);
        }
        net.open?.();
        net.armed = false; net.mode = 'normal';
        net.held.splice(0).forEach((h) => h());
        row.pageErrors = errs.length ? errs : undefined;
        page.off('pageerror', onErr);
        append(LEAVE.includes(mode) ? 'v52-leave.jsonl' : 'v52-saves.jsonl', row);
        console.log(JSON.stringify(row).slice(0, 700));
        // the next flow needs what this one should have made: a save that failed by the test's own doing is repaired there
      }
      for (const s of Object.values(ctxs)) await s.ctx.close();
      const left = await sweep(api, `V49 ${mode} ${group}`);
      rec('V49', `${mode} ${group}: patients left after the sweep`, left === 0, left);
      await api.dispose();
    });

/** Last step: voids every patient this run made and that is still there (a stopped run leaves some). Only names from v52-patients.jsonl. */
test('sweep51', async () => {
  test.setTimeout(600_000);
  const api = await adminApi();
  const f = path.join(RUN_OUT, 'results', 'v52-patients.jsonl');
  for (const l of fs.readFileSync(f, 'utf8').split('\n').filter(Boolean)) {
    const u = JSON.parse(l).uuid;
    if ((await j(api, `${REST}/person/${u}?v=custom:(voided)`))?.voided === false) toClean.add(u);
  }
  const n = toClean.size;
  rec('V49', `sweep51: ${n} patients were left, all voided`, (await sweep(api, 'sweep51')) === 0, n);
  await api.dispose();
});

/** Reads hang after the first save. How long the sheet waits, then the same thing is tried again from the old row: how many writes go out, what the server keeps. */
test(`exact again ${CFG}`, async ({ browser }) => {
  test.setTimeout(1_500_000);
  const api = await adminApi();
  WARDS = Object.fromEntries(((await j(api, `${REST}/admissionLocation?v=custom:(ward:(uuid,display))`)).results ?? []).map((w: any) => [w.ward.display, w.ward.uuid]));
  const freq = (await j(api, `${REST}/orderfrequency?v=custom:(uuid,display)`)).results.find((f: { display: string }) => f.display === 'Once daily').uuid;
  const one = async (name: string, login: string, start: (c: Ctx) => Promise<string>, act: (c: Ctx) => Promise<unknown>, server: (c: Ctx) => Promise<unknown>) => {
    if (ONLYF.length && !ONLYF.includes(name)) return;
    const p = await restPatient(api, { visit: true });
    append('v52-patients.jsonl', { uuid: p.uuid, name: p.name });
    const S = await open(browser, login);
    const c: Ctx = { page: S.page, api, P: p, Q: p, login, state: { freq } };
    const row: any = { cfg: CFG, mode: 'again', flow: name };
    try {
      await go(S.page, await start(c));
      S.net.writes = [];
      S.net.mode = process.env.V48_AGAIN || 'held';
      row.reads = S.net.mode;
      await act(c);
      const t0 = Date.now();
      while (!S.net.writes.length && Date.now() - t0 < 10_000) await S.page.waitForTimeout(100);
      const t1 = S.net.writes[0].at;
      while (Date.now() - t1 < 20_000 && (await S.page.getByRole('button', { name: /^(Saving|Dispensing|Working|Ending|Stopping|Admitting)/ }).count().catch(() => 0))) await S.page.waitForTimeout(100);
      row.waitedMs = Date.now() - t1;
      await S.page.waitForTimeout(800);
      row.after1 = (await body(S.page)).slice(0, 420);
      await sh(S.page, `V52S-again-${name}-1`);
      const n1 = S.net.writes.length;
      row.server1 = await server(c);
      await act(c).catch((e) => { row.second = `not possible: ${flat(String(e.message ?? e)).slice(0, 160)}`; });
      await S.page.waitForTimeout(6000);
      row.newWrites = S.net.writes.slice(n1).map((w) => `${w.m} ${w.status} ${w.url}`);
      row.server2 = await server(c);
      row.after2 = (await body(S.page)).slice(0, 420);
      await sh(S.page, `V52S-again-${name}-2`);
    } catch (e) { row.error = flat(String((e as Error).message ?? e)).slice(0, 300); await sh(S.page, `V52S-again-${name}-error`); }
    append('v52-again.jsonl', row);
    console.log(JSON.stringify(row));
    S.net.held.splice(0).forEach((h) => h());
    await S.ctx.close();
  };
  const inp = async (c: Ctx, type: string, w1 = 'Ward 1') => {
    // admitted over REST the way the phone does it is long; the phone does it once with free reads
    await go(c.page, `/patient/${c.P.uuid}/summary`);
    await lib('ward.admit')(c);
    await c.page.waitForTimeout(3000);
    if (type === 'transfer') { await lib('ward.transfer')(c); await c.page.waitForTimeout(3000); }
    return w1;
  };
  const enc = (re: RegExp) => async (c: Ctx) => (await adt(c)()).filter((x: string) => re.test(x)).length;
  await one('dispense', 'pharmacist', async (c) => { await placed(c, DR.allegra); return '/dispensing'; }, async (c) => {
    const s = c.page.getByRole('dialog', { name: 'Allegra 180mg' });
    if (!(await s.isVisible().catch(() => false))) await c.page.getByRole('button', { name: `Open Allegra 180mg for ${c.P.name}` }).click();
    await s.getByRole('button', { name: 'Dispense', exact: true }).click();
    await s.getByRole('button', { name: 'Dispense', exact: true }).click({ timeout: 5000 });
  }, (c) => disp(c)());
  await one('ward.admit', DOC, async (c) => { await inp(c, 'transfer'); return `/ward/${WARDS['Ward 2']}`; }, async (c) => {
    if (!(await c.page.getByRole('dialog').count())) { await tapNamed(c.page, /^Requests/); need(await tapNamed(c.page, new RegExp(c.P.name)), 'the request row'); }
    need(await tapNamed(c.page, /^Admit to Ward 2$/, DIALOG), 'Admit to Ward 2');
  }, enc(/^(Transfer|Admission)$/));
  await one('ward.discharge', DOC, async (c) => { await inp(c, 'admit'); return `/ward/${WARDS['Ward 1']}`; }, async (c) => {
    if (!(await c.page.getByRole('dialog').count())) need(await tapNamed(c.page, new RegExp(`^Open ${c.P.name}(\\.|$)`)), 'the patient row');
    need(await tapNamed(c.page, /^Discharge/, DIALOG), 'Discharge');
    need(await tapNamed(c.page, /^Confirm discharge$/, DIALOG), 'Confirm discharge');
  }, enc(/^Discharge$/));
  await one('medicine.stop', DOC, async (c) => { await placed(c, DR.albend); return `/patient/${c.P.uuid}/summary`; }, async (c) => {
    need(await tapNamed(c.page, /^Actions for Albendazole/), 'Actions'); need(await tapNamed(c.page, /^Stop Albendazole/), 'Stop'); await pickDefaults(c.page); need(await tapNamed(c.page, /^Stop/, DIALOG), 'confirm stop');
  }, async (c) => (await orders(c)()).filter((x: string) => x.startsWith('DISCONTINUE')).length);
  await one('queue.done', NUR, async (c) => { await queued(c); await lib('queue.callIn')(c); await c.page.waitForTimeout(2500); return '/queue'; }, async (c) => {
    await tapNamed(c.page, /^Outpatient Triage/); need(await tapNamed(c.page, new RegExp(`^Done with ${c.P.name}`)), 'Done'); await tapNamed(c.page, /^(Done|Remove|Take out|Yes|Confirm)/, DIALOG).catch(() => false);
  }, async (c) => (await openEntries(c.api, c.P.uuid)).length);
  await one('visit.end', NUR, async (c) => `/patient/${c.P.uuid}/summary`, async (c) => {
    need(await tapNamed(c.page, /^Finish visit$/), 'Finish visit'); await c.page.waitForTimeout(2000); need(await tapNamed(c.page, /^(Finish visit|End visit|Finish and end visit)$/, DIALOG), 'confirm');
  }, async (c) => (await j(c.api, `${REST}/visit?patient=${c.P.uuid}&includeInactive=false&v=custom:(uuid)`)).results?.length);
  await one('give.prn', NUR, async (c) => { await placed(c, DR.albend, { asNeeded: true, asNeededCondition: 'pain' }); return `/patient/${c.P.uuid}/medicines?view=due`; }, async (c) => {
    await c.page.getByRole('button', { name: /^Give: Albendazole/ }).click({ timeout: 6000 });
    const s = dlg(c.page); const g = s.getByRole('radio', { name: /pain/i }).or(s.getByRole('button', { name: /pain/i })).first(); await g.click();
    await s.getByRole('button', { name: /^Save/ }).click({ timeout: 6000 });
  }, async (c) => ((await j(c.api, `${REST}/encounter?patient=${c.P.uuid}&v=custom:(uuid,obs:(display))`)).results ?? []).filter((e: any) => e.obs.some((o: any) => /Medication administration/.test(o.display))).length);
  rec('V49', 'again: patients left after the sweep', (await sweep(api, 'V49 again')) === 0);
  await api.dispose();
});

/** The reply of a save is dropped; then the user taps Save once more. What does the server hold? */
test(`exact relost ${CFG}`, async ({ browser }) => {
  test.setTimeout(600_000);
  const api = await adminApi();
  for (const [name, login] of [['referral.save', DOC], ['contact.edit', 'clerk'], ['visit.end', NUR], ['allergy.edit', DOC]] as const) {
    const p = await restPatient(api, { visit: true });
    append('v52-patients.jsonl', { uuid: p.uuid, name: p.name });
    const S = await open(browser, login);
    const c: Ctx = { page: S.page, api, P: p, Q: p, login, state: {} };
    const row: any = { cfg: CFG, mode: 'relost', flow: name };
    try {
      if (name === 'allergy.edit') { await lib('allergy.add')(c); await S.page.waitForTimeout(2500); }
      S.net.writes = [];
      S.net.mode = 'lost';
      await lib(name)(c);
      await S.page.waitForTimeout(5000);
      const again = S.page.getByRole('button', { name: /^(Save referral|Save|Finish visit|Save contact details)$/ }).last();
      row.again = await again.innerText().catch(() => null);
      await again.click({ timeout: 5000 });
      await S.page.waitForTimeout(5000);
      row.writes = S.net.writes.map((w) => `${w.m} ${w.status} ${w.url}`);
      row.enc = ((await j(api, `${REST}/encounter?patient=${p.uuid}&v=custom:(uuid,encounterType:(display))`)).results ?? []).map((e: any) => e.encounterType.display);
      row.attrs = ((await j(api, `${REST}/person/${p.uuid}?v=custom:(attributes:(display))`)).attributes ?? []).map((a: any) => a.display);
      row.end = (await body(S.page)).slice(0, 300);
      await sh(S.page, `V52S-relost-${name}`);
    } catch (e) { row.error = flat(String((e as Error).message ?? e)).slice(0, 300); await sh(S.page, `V52S-relost-${name}`); }
    append('v52-again.jsonl', row);
    await S.ctx.close();
  }
  await sweep(api, 'V49 relost');
  await api.dispose();
});

/** Real taps: while the save is still being answered (4 s), the user opens the menu and goes to Patients, or taps Back. Where does the app end up? */
test(`exact tapaway ${CFG}`, async ({ browser }) => {
  test.setTimeout(900_000);
  const api = await adminApi();
  const freq = (await j(api, `${REST}/orderfrequency?v=custom:(uuid,display)`)).results.find((f: { display: string }) => f.display === 'Once daily').uuid;
  for (const how of ['menu', 'back'] as const) for (const [name, login] of [['order.new', DOC], ['note.save', DOC], ['vitals.save', NUR]] as const) {
    const p = await restPatient(api, { visit: true });
    append('v52-patients.jsonl', { uuid: p.uuid, name: p.name });
    const S = await open(browser, login);
    const c: Ctx = { page: S.page, api, P: p, Q: p, login, state: { freq } };
    const row: any = { cfg: CFG, mode: 'tapaway', flow: `${name} ${how}` };
    try {
      await go(S.page, '/home');
      let hit = false;
      await S.page.route(/\/ws\/rest\/v1\/encounter(\?|$)/, async (r) => {
        if (r.request().method() !== 'POST' || hit) return r.fallback();
        hit = true;
        const resp = await r.fetch();
        await new Promise((x) => setTimeout(x, 5000));
        await r.fulfill({ response: resp }).catch(() => undefined);
      });
      const run = lib(name)(c).catch((e) => { row.run = flat(String(e.message ?? e)).slice(0, 120); });
      while (!hit) await S.page.waitForTimeout(50);
      await S.page.waitForTimeout(400);
      if (how === 'back') row.tapped = await tapNamed(S.page, /^Back/);
      else {
        row.menuBtn = await tapNamed(S.page, /menu/i);
        await S.page.waitForTimeout(800);
        const l = S.page.getByRole('link', { name: /^Patients/ }).or(S.page.getByRole('button', { name: /^Patients/ })).or(S.page.getByRole('menuitem', { name: /^Patients/ })).last();
        row.tapped = await l.click({ timeout: 3000 }).then(() => true, () => false);
      }
      await S.page.waitForTimeout(1000);
      row.url1 = new URL(S.page.url()).pathname.replace(p.uuid, 'P');
      row.text1 = (await body(S.page)).slice(0, 200);
      await sh(S.page, `V52S-tapaway-${name}-${how}-1`);
      await S.page.waitForTimeout(6500);
      await run;
      row.url2 = new URL(S.page.url()).pathname.replace(p.uuid, 'P');
      row.text2 = (await body(S.page)).slice(0, 200);
      await sh(S.page, `V52S-tapaway-${name}-${how}-2`);
    } catch (e) { row.error = flat(String((e as Error).message ?? e)).slice(0, 300); await sh(S.page, `V52S-tapaway-${name}-${how}-2`); }
    append('v52-again.jsonl', row);
    await S.ctx.close();
  }
  // Dispense: reply lost, tapped again
  {
    const p = await restPatient(api, { visit: true });
    append('v52-patients.jsonl', { uuid: p.uuid, name: p.name });
    const S = await open(browser, 'pharmacist');
    const c: Ctx = { page: S.page, api, P: p, Q: p, login: 'pharmacist', state: { freq } };
    const row: any = { cfg: CFG, mode: 'relost', flow: 'dispense' };
    try {
      await placed(c, DR.allegra);
      await go(S.page, '/dispensing');
      const s = S.page.getByRole('dialog', { name: 'Allegra 180mg' });
      await S.page.getByRole('button', { name: `Open Allegra 180mg for ${p.name}` }).click();
      await s.getByRole('button', { name: 'Dispense', exact: true }).click();
      S.net.writes = [];
      S.net.mode = 'lost';
      await s.getByRole('button', { name: 'Dispense', exact: true }).click();
      await S.page.waitForTimeout(6000);
      row.words = (await body(S.page)).slice(0, 700);
      await sh(S.page, 'V52S-relost-dispense-1');
      await s.getByRole('button', { name: 'Dispense', exact: true }).click({ timeout: 5000 });
      await S.page.waitForTimeout(5000);
      row.writes = S.net.writes.map((w) => `${w.m} ${w.status} ${w.url}`);
      row.server = await disp(c)();
      row.end = (await body(S.page)).slice(0, 300);
      await sh(S.page, 'V52S-relost-dispense-2');
    } catch (e) { row.error = flat(String((e as Error).message ?? e)).slice(0, 300); await sh(S.page, 'V52S-relost-dispense-2'); }
    append('v52-again.jsonl', row);
    await S.ctx.close();
  }
  await sweep(api, 'V49 tapaway');
  await api.dispose();
});

/** "Not saved" after a lost reply: is it true, and what does a second tap do? */
test(`lostwords ${CFG}`, async ({ browser }) => {
  test.setTimeout(600_000);
  const api = await adminApi();
  const S = await open(browser, DOC);
  const p = await restPatient(api, { visit: true });
  append('v52-patients.jsonl', { uuid: p.uuid, name: p.name });
  const c: Ctx = { page: S.page, api, P: p, Q: p, login: DOC, state: {} };
  const hist = async () => ({
    allergies: ((await j(api, `${REST}/patient/${p.uuid}/allergy?v=custom:(uuid,display)`)).results ?? []).length,
    states: ((await j(api, `${REST}/programenrollment?patient=${p.uuid}&v=custom:(uuid,dateCompleted,states:(uuid,voided,startDate,endDate,state:(concept:(display))))`)).results ?? []).map((x: any) => ({ done: x.dateCompleted, st: x.states.map((q: any) => `${q.state.concept.display}${q.voided ? ' VOIDED' : ''} ${q.startDate}>${q.endDate}`) })),
  });
  for (const [first, id, again] of [['allergy.add', 'allergy.delete', /^Delete( allergy)?$/], ['program.enrol', 'program.changeState', /^Change status$/]] as const) {
    const row: any = { cfg: CFG, mode: 'lostwords', flow: id };
    try {
      S.net.mode = 'normal';
      const get = (x: string) => LIST.find((k) => k.id === x)?.run ?? lib(x);
      await get(first)(c); await S.page.waitForTimeout(3000);
      row.before = await hist();
      S.net.writes = []; S.net.mode = 'lost';
      await get(id)(c); await S.page.waitForTimeout(6000);
      row.words = flat(await dlg(S.page).innerText().catch(() => '')).slice(-260);
      row.after1 = await hist();
      S.net.mode = 'normal';
      await dlg(S.page).getByRole('button', { name: again }).last().click({ timeout: 5000 });
      await S.page.waitForTimeout(4000);
      row.words2 = flat(await dlg(S.page).innerText().catch(() => '')).slice(-260);
      row.toast = flat(await S.page.getByTestId('toast-place').innerText().catch(() => ''));
      row.writes = S.net.writes.map((w) => `${w.m} ${w.status} ${w.url}`);
      row.after2 = await hist();
      await sh(S.page, `V52S-lostwords-${id}`);
    } catch (e) { row.error = flat(String(e)).slice(0, 400); await sh(S.page, `V52S-lostwords-${id}-error`); }
    append('v52-lostwords.jsonl', row);
  }
  await S.ctx.close();
  await sweep(api, 'V49 lostwords');
  await api.dispose();
});
