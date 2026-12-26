/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * ui-tester VERIFY50-B (episodes 1.9.8, roles v13, bundle 484e61158858). SYNTHETIC only; run with tools/verify50b_run.sh.
 *  G  the cleanup touches only this run's own patients     C  credentialing saves: every way out, held / lost / refused
 *  A  Add staff: every way out, no password left anywhere, second tap     E  reference letter     M  messages on the live relay
 *  K  the message key is never made twice     P  order templates     W  ward bed, "Open", counts     X  long names at 200%, dark landscape
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { REST, RUN_OUT, SPA, BASE, personaPassword, test, type Locator, type Page } from '../fixtures';
import { CFG, VP, ax, ctxFor, rec, secret, sh } from './verify47b-lib';
import { DIALOG, PREFIX, FLOWS, adminApi, openEntries, putInQueue, queuesHere, restPatient, sweep, tapNamed, textMark, textsSince, toClean, voidPatient, watchTexts, type Ctx, type Pt } from './writes-lib';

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

const CREDURL = /\/agenticmrs\/credentialing\/(?!.*(\/check|\/scan|\/extract))/;
const WAYS: Array<[string, (page: Page, d: Locator) => Promise<void>]> = [...CLOSERS, ['Cancel', async (_p, d) => { await d.locator('[data-sheet-foot] button').first().click(); }]];
const push = async (page: Page, u: string) => { await page.evaluate((x) => { window.history.pushState({}, '', x); window.dispatchEvent(new PopStateEvent('popstate', { state: {} })); }, `${new URL(SPA, BASE).pathname}${u}`); await page.waitForTimeout(800); };
interface Net { writes: string[]; started: Promise<void>; answered: Promise<void>; revive: () => void; free: () => Promise<void> }
/** The first matching write: held = answered late; lost = stored, the answer never comes; unsure = lost and the reads after it fail too; refused = 400, not stored. Everything else goes through and is written down. */
/** Send an upload again with the test file in it (Playwright leaves the bytes out of the form it caught). */
async function resend(page: Page, q: any) {
  const raw = (q.postDataBuffer() ?? Buffer.alloc(0)).toString('latin1'); const multipart: Record<string, any> = {};
  for (const m of raw.matchAll(/name="([^"]+)"(; filename="([^"]+)")?[^]*?\r\n\r\n([^]*?)\r\n--/g)) multipart[m[1]] = m[3] ? { name: m[3], mimeType: 'application/pdf', buffer: fs.readFileSync(path.join(DOCS, `licence-${TAG}.pdf`)) } : m[4];
  const headers = { ...q.headers() }; delete headers['content-type']; delete headers['content-length'];
  return page.request.post(q.url(), { headers, multipart });
}
async function net(page: Page, url: RegExp, mode: string, o: { ms?: number; only?: RegExp; seen?: (b: any) => void; dead?: RegExp; times?: number } = {}): Promise<Net> {
  const writes: string[] = []; let hit = 0, dead = false; let s1: () => void = () => undefined, a1: () => void = () => undefined; const started = new Promise<void>((r) => { s1 = r; }), answered = new Promise<void>((r) => { a1 = r; });
  const h = async (r: any) => { const q = r.request(); const m = q.method() as string, u = q.url() as string; if (m === 'GET') return dead && (o.dead ?? url).test(u) ? r.abort().catch(() => undefined) : r.fallback(); if (!url.test(u)) return r.fallback();
    const tag = `${m} ${(u.split('/rest/v1/')[1] ?? u).split('?')[0].replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ':id')}`; const mine = (!o.only || o.only.test(tag)) && hit < (o.times ?? 1); const wait = () => new Promise((z) => setTimeout(z, o.ms ?? 3500));
    if (mine) { hit++; s1(); } if (mine && mode === 'refused') { await wait(); writes.push(`${tag} refused here`); a1(); return r.fulfill({ status: 400, json: { error: { message: 'Synthetic refusal', code: 'x', globalErrors: [], fieldErrors: {} } } }).catch(() => undefined); }
    if (/multipart/.test(q.headers()['content-type'] ?? '') && !mine) { page.waitForResponse((z) => z.request() === q).then((z) => writes.push(`${tag} ${z.status()}`)).catch(() => undefined); return r.fallback(); } // a re-sent form loses the file's bytes
    const x = await (/multipart/.test(q.headers()['content-type'] ?? '') ? resend(page, q) : r.fetch()).catch(() => null); if (!x) return r.abort().catch(() => undefined); writes.push(`${tag} ${x.status()}`); if (o.seen) o.seen(await x.json().catch(() => null)); if (!mine) return r.fulfill({ response: x }).catch(() => undefined);
    if (mode === 'unsure') dead = true; await wait(); a1(); return mode === 'held' ? r.fulfill({ response: x }).catch(() => undefined) : r.abort().catch(() => undefined); };
  await page.route('**/ws/rest/**', h); const guard = setTimeout(() => { s1(); a1(); }, 25_000);
  return { writes, started, answered, revive: () => { dead = false; }, free: async () => { dead = false; clearTimeout(guard); await page.unroute('**/ws/rest/**', h); } };
}

test.describe('verify50b', () => {
  test('G the cleanup only touches the patients of this run', async () => {
    test.skip(!on('G'));
    const W = 'V50-G'; const api = await adminApi();
    const other = await restPatient(api, { visit: true, orders: true }); toClean.delete(other.uuid); // same family name, made by "somebody else"
    const mine = [await restPatient(api, { visit: true }), await restPatient(api, {})];
    const state = async (p: Pt) => (await rest('GET', `person/${p.uuid}?v=custom:(voided)`)).body?.voided;
    const visits = async () => ((await rest('GET', `visit?patient=${other.uuid}&v=custom:(uuid)`)).body?.results ?? []).length;
    const before = await visits(); const left = await sweep(api, 'V50 G');
    const after = { other: await state(other), otherVisits: await visits(), mine: [await state(mine[0]), await state(mine[1])] };
    const refused = await voidPatient(api, F.P.uuid); const fixture = (await rest('GET', `person/${F.P.uuid}?v=custom:(voided)`)).body?.voided;
    rec(W, `sweep voids its own ${PREFIX} patients and leaves another ${PREFIX} patient alone; a patient with another family name is refused`, left === 0 && after.other === false && after.otherVisits === before && after.mine.every((x) => x === true) && fixture === false && /refused/.test(JSON.stringify(refused)), { env: { SWEEP_ALL: process.env.SWEEP_ALL ?? '', OWN: process.env.SWEEP_OWN_ONLY, PREFIX }, left, after, refused, fixture });
    await voidPatient(api, other.uuid); rec(W, 'the "other" patient (made here) is voided by its id at the end', (await state(other)) === true); await api.dispose();
  });
  test('C credentialing: every way out while it saves', async ({ browser }) => {
    test.skip(!on('C')); test.setTimeout(3_000_000);
    const W = 'V50-C'; const s = await ctxFor(browser, 'login-credentialer'); const page = s.page; await watchTexts(page);
    const E = F.E.provider; const fam = F.E.name.split(' ').pop() as string;
    const all = async (p = E) => { const j = await cred(`provider/${p}`); return [...(j.credentials ?? []), ...(j.applications ?? []), ...(j.references ?? [])]; };
    const hits = async (mark: string) => (await all()).filter((x: any) => JSON.stringify(x).includes(mark)).length;
    const main = () => page.locator('main');
    const saveB = async (d: Locator) => { await page.waitForTimeout(700); await btn(d, 'Save').click(); await page.waitForTimeout(500); if (await vis(btn(d, 'Save anyway'))) { await btn(d, 'Save anyway').click(); await page.waitForTimeout(300); } };
    const openKind = async (kind: string, mark: string, edit?: string) => {
      await personPage(page, F.E.name);
      if (edit) await main().getByRole('button', { name: new RegExp(edit) }).first().click();
      else await btn(page, { reference: 'Add reference', application: 'Add application', licence: 'Add to Licences' }[kind] as string).click();
      const d = page.getByRole('dialog').last(); await d.waitFor(); await page.waitForTimeout(700);
      if (kind === 'reference') { await d.getByLabel('Referee name', { exact: true }).fill(mark); }
      if (kind === 'application') { if (!edit) await d.getByLabel('For', { exact: true }).selectOption({ label: 'Payer enrolment' }); await d.getByLabel('Hospital or payer', { exact: true }).fill(mark); }
      if (kind === 'licence') { if (!edit) await d.getByLabel('Type', { exact: true }).selectOption({ index: 1 }).catch(() => undefined); await d.getByLabel('Number', { exact: true }).fill(mark); if (!edit) await licenceRest(d); }
      return d;
    };
    const seedRef = async (k: string, status = 'requested') => { const u = crypto.randomUUID(); const name = `Zzref${k}${SFX}`; const r = await rest('POST', 'agenticmrs/credentialing/reference', 'super_admin', { uuid: u, provider: E, refereeName: name, refereeEmail: 'ref+test@example.org', status, ...(status === 'requested' ? { requestedOn: new Date().toISOString().slice(0, 10) } : {}) }); if (r.status >= 300) throw new Error(`ref ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`); return { u, name }; };
    const refState = (name: string) => async () => (await all()).find((x: any) => x.refereeName === name)?.status;
    type Job = { save: (mode: string) => Promise<Locator>; server: () => Promise<unknown>; good: unknown; bad: unknown; who: string };
    let k = 0; const mk = () => `Zz${LET}${(k++).toString(36).toUpperCase()}m`;
    const doc = await addRest('doctor', 'cord'); const D = doc.provider.uuid as string, dn = doc.provider.display as string, df = dn.split(' ').pop() as string;
    const ord = async () => (await cred(`provider/${D}`)).ordering.state; const card = page.getByTestId('ordering-card');
    const setOrd = async (path: string, b: object) => { const r = await rest('POST', `agenticmrs/credentialing/provider/${D}/${path}`, 'super_admin', b); if (r.status >= 300) throw new Error(`${path} ${r.status}`); };
    const ordJob = (label: RegExp, prep: () => Promise<unknown>, good: string, bad: string) => async (): Promise<Job> => ({ who: df, good, bad, server: ord, save: async () => {
      await prep(); await personPage(page, df); await card.getByRole('button', { name: label }).click(); const d = page.getByRole('dialog').last(); await page.waitForTimeout(900); const g = d.getByRole('group').first(); if (await vis(g)) await g.getByRole('button').first().click(); await d.locator('[data-sheet-foot] button').last().click(); return d; } });
    const credd = () => setOrd('ordering', { privileges: 'credentialed', reason: 'VERIFY50-B (synthetic)' }).catch(() => undefined), notc = () => setOrd('ordering', { privileges: 'not_credentialed', reason: 'VERIFY50-B (synthetic)' }).catch(() => undefined), react = () => setOrd('reactivate', { reason: 'VERIFY50-B (synthetic)' }).catch(() => undefined), deact = () => setOrd('deactivate', { reason: 'VERIFY50-B (synthetic)' }).catch(() => undefined);
    const JOBS: Array<[string, () => Promise<Job>]> = [];
    for (const kind of ['reference', 'application', 'licence']) {
      JOBS.push([`new ${kind}`, async () => { const m = mk(); return { who: fam, good: 1, bad: 0, server: () => hits(m), save: async () => { const d = await openKind(kind, m); await saveB(d); return d; } }; }]);
      JOBS.push([`edit ${kind}`, async () => { const a = mk(), b = mk(); return { who: fam, good: 1, bad: 0, server: () => hits(b), save: async () => { const d0 = await openKind(kind, a); await saveB(d0); await d0.waitFor({ state: 'detached', timeout: 15_000 }); const d = await openKind(kind, b, a); return d; } }; }]);
    }
    JOBS.push(['mark credentialed', ordJob(/^Mark credentialed/, async () => { await react(); await notc(); }, 'active', 'not_credentialed')], ['mark not credentialed', ordJob(/^Mark not credentialed/, async () => { await react(); await credd(); }, 'not_credentialed', 'active')],
      ['deactivate', ordJob(/^Deactivate/, async () => { await react(); await credd(); }, 'deactivated', 'active')], ['reactivate', ordJob(/^Reactivate/, async () => { await react(); await credd(); await deact(); }, 'active', 'deactivated')]);
    JOBS.push(['they declined', async () => { const r = await seedRef(`d${k++}`); return { who: fam, good: 'declined', bad: 'requested', server: refState(r.name), save: async () => { await personPage(page, F.E.name); await page.getByRole('button', { name: `They declined: ${r.name}` }).click(); const d = page.getByRole('dialog').last(); await page.waitForTimeout(800); await btn(d, 'They declined').click(); return d; } }; }]);
    JOBS.push(['request sent', async () => { const r = await seedRef(`q${k++}`, 'not_requested'); return { who: fam, good: 'requested', bad: 'not_requested', server: refState(r.name), save: async () => { await personPage(page, F.E.name); await page.getByRole('button', { name: new RegExp(`^(Request reference|Ask).*${r.name}`) }).first().click(); let d = page.getByRole('dialog').last(); await page.waitForTimeout(900); await btn(d, /^Yes, I sent it/).click(); return d; } }; }]);
    JOBS.push(['remove record', async () => { const id = crypto.randomUUID(); const num = mk(); await rest('POST', 'agenticmrs/credentialing/credential', 'super_admin', { uuid: id, provider: E, type: 'other', number: num, status: 'active', notes: 'VERIFY50-B (synthetic)' }); return { who: fam, good: 0, bad: 1, server: () => hits(num), save: async () => { await personPage(page, F.E.name); await main().getByRole('button', { name: new RegExp(num) }).first().click(); let d = page.getByRole('dialog').last(); await page.waitForTimeout(700); await btn(d, 'Remove this record').click(); await page.waitForTimeout(700); d = page.getByRole('dialog').last(); await d.getByRole('group', { name: 'Reason' }).getByRole('button').first().click(); await d.getByRole('button', { name: 'Remove', exact: true }).click(); return d; } }; }]);
    const only = (process.env.V49_FLOWS ?? '').split(',').filter(Boolean); let w = 0;
    const RUNS: Array<[string, boolean]> = [['held', false], ['held', true], ['refused', true], ['refused', false], ['lost', true], ['unsure', false], ['unsure', true]];
    for (const [name, make] of JOBS) { if (only.length && !only.includes(name)) continue;
      const runs = /new reference/.test(name) ? [...RUNS, ['held', false], ['held', false], ['held', false], ['held', false]] as typeof RUNS : RUNS;
      for (const [mode, gone] of runs) {
        const [way, close] = WAYS[w++ % WAYS.length];
        await step(page, W, `${name}, ${mode}, ${way}${gone ? ', then another page' : ''}: the sheet closes while it saves; the true result names the staff member; one record`, async () => {
          const job = await make(); const isEdit = name.startsWith('edit'); let n: Net | undefined;
          let d: Locator;
          if (isEdit) { d = await job.save(mode); n = await net(page, CREDURL, mode); await saveB(d); }
          else { n = await net(page, CREDURL, mode); d = await job.save(mode); }
          await n.started; await page.waitForTimeout(250); const from = await textMark(page);
          await close(page, d); await page.waitForTimeout(500); const open = await page.getByRole('dialog').count(); const q = open ? await text(page.getByRole('dialog').last()) : '';
          if (gone) await push(page, '/patients');
          await n.answered; await page.waitForTimeout(/lost|unsure/.test(mode) ? 9000 : 2500);
          const said = (await textsSince(page, from)).map(flat).filter((x) => new RegExp(job.who).test(x) && /saved|confirm|credential|activ|removed|declin|request|order/i.test(x) && x.length < 420).pop() ?? ''; const left = await text(page.getByTestId('left-save').first()).catch(() => ''); const body = await text(page.locator('body'));
          await sh(page, `${W}-${name}-${mode}-${gone ? 'gone' : 'stay'}`.replace(/ /g, '-')); if (w % 6 === 0) await ax(page, W, `${name} ${mode} after leaving`);
          const srv = await job.server(); await n.free(); const url = page.url().split('/spa')[1].replace(/[0-9a-f-]{36}/, 'S');
          const all1 = `${said} | ${left}`; const isBad = /not saved|wasn.t saved|didn.t save/i.test(all1), isUn = /not confirmed/i.test(all1);
          const word = mode === 'held' ? !isBad && !isUn : mode === 'refused' ? isBad : mode === 'lost' ? (srv === job.good ? !isBad : true) : isUn && !isBad;
          const under = name === 'remove record' && open === 1 && /Edit/.test(q); // the edit sheet it was opened from
          return { ok: (open === 0 || under) && all1.includes(job.who) && word && srv === (mode === 'refused' ? job.bad : job.good) && (gone ? /\/patients$/.test(url) : /credentialing/.test(url)), detail: { open, q: q.slice(0, 120), said: said.slice(0, 260), left: left.slice(0, 260), srv, writes: n.writes, url, body: all1.length < 8 ? body.slice(-300) : '' } };
        });
      }
      await step(page, W, `${name}: no answer at all, the sheet stays; a second tap writes nothing twice`, async () => {
        const job = await make(); const isEdit = name.startsWith('edit'); let d: Locator; let n: Net;
        if (isEdit) { d = await job.save('unsure'); n = await net(page, CREDURL, 'unsure'); await saveB(d); } else { n = await net(page, CREDURL, 'unsure'); d = await job.save('unsure'); }
        await n.answered; await page.waitForTimeout(9000); const said = await text(page.getByRole('dialog').last()); await sh(page, `${W}-${name}-again-1`.replace(/ /g, '-')); await ax(page, W, `${name}, not confirmed`);
        const s1 = await job.server(); n.revive(); const before = n.writes.length; const f = d.locator('[data-sheet-foot] button').last(); const label = await text(f).catch(() => ''); if (await vis(f)) await f.click(); await page.waitForTimeout(800); if (await vis(btn(d, 'Save anyway'))) await btn(d, 'Save anyway').click(); await page.waitForTimeout(3500);
        const s2 = await job.server(); const after = await text(page.locator('body')); await sh(page, `${W}-${name}-again-2`.replace(/ /g, '-')); await n.free();
        return { ok: /not confirmed/i.test(said) && s1 === job.good && s2 === job.good && !(await vis(d)), detail: { said: /[^.]*not confirmed[^.]*\.[^.]*\.[^.]*\./i.exec(said)?.[0] ?? said.slice(-300), label, s1, s2, again: n.writes.slice(before), after: /[^.]{0,60}(first time|Saved)[^.]{0,60}\./i.exec(after)?.[0] ?? '' } };
      });
    }
    await s.ctx.close();
  });

  test('A Add staff: every way out, no password left, second tap', async ({ browser }) => {
    test.skip(!on('A')); test.setTimeout(2_400_000);
    const W = 'V50-A'; const s = await ctxFor(browser, process.env.V47_LOGIN || 'login-credentialer'); const page = s.page; await watchTexts(page);
    const log: string[] = []; page.on('console', (m) => log.push(m.text())); page.on('pageerror', (e) => log.push(String(e)));
    let pw = ''; let i = 0;
    const url = /\/agenticmrs\/credentialing\/provider(\?|$)/;
    const seen = (b: any) => { reg('provider', b?.provider?.uuid); reg('person', b?.person?.uuid); reg('user', b?.account?.uuid); if (b?.account?.temporaryPassword) { pw = b.account.temporaryPassword; secret(pw); } };
    const people = async (fam: string) => { const p = (await rest('GET', `provider?q=${fam}&includeAll=true&v=custom:(uuid,identifier,display)`)).body?.results ?? []; const u = (await rest('GET', `user?q=${fam}&includeAll=true&v=custom:(uuid,username)`)).body?.results ?? []; return { p: p.map((x: any) => x.identifier.replace(SFX, '*')), u: u.length }; };
    const start = async (k: string, id = `ZZV47B-${TAG}-A${k}-${SFX}`) => { await home(page); await btn(page, 'Add staff member').click(); const d = dlg(page, 'Add staff member'); await d.getByRole('group', { name: 'Role' }).waitFor({ timeout: 20_000 }); const fam = `Fortysevenba${k}${LET}`; await fillStaff(d, { given: 'Zzstaff', family: fam, id }); await chip(d, 'Role', /(Clerk|Registration)/).click(); return { d, fam, id }; };
    const leaks = async () => { if (!pw) return ['no password seen']; const p = await page.evaluate(async (x) => { const out: string[] = []; const has = (v: unknown) => { const t = typeof v === 'string' ? v : JSON.stringify(v) ?? ''; return t.includes(x) || t.includes(btoa(x)) || t.includes(encodeURIComponent(x)); };
        if (has(document.documentElement.outerHTML)) out.push('page'); for (const e of Array.from(document.querySelectorAll('input,textarea'))) if (has((e as HTMLInputElement).value)) out.push('field'); if (has(location.href)) out.push('address'); if (has(history.state)) out.push('history'); if (has({ ...localStorage })) out.push('localStorage'); if (has({ ...sessionStorage })) out.push('sessionStorage'); if (has(document.cookie)) out.push('cookie');
        for (const db of (await indexedDB.databases?.()) ?? []) { const c = await new Promise<IDBDatabase | null>((r) => { const q = indexedDB.open(db.name!); q.onsuccess = () => r(q.result); q.onerror = () => r(null); }); if (!c) continue; for (const st of Array.from(c.objectStoreNames)) { const v = await new Promise((r) => { const q = c.transaction(st).objectStore(st).getAll(); q.onsuccess = () => r(q.result); q.onerror = () => r(null); }); if (has(v)) out.push(`indexedDB ${db.name}/${st}`); } c.close(); }
        for (const n of await caches.keys()) { const c = await caches.open(n); for (const q of await c.keys()) { const r = await c.match(q); if (r && has(await r.clone().text().catch(() => ''))) out.push(`cache ${n}`); } } return out; }, pw); if (log.some((x) => x.includes(pw))) p.push('console'); return p; };
    const texts = async (from: number) => (await textsSince(page, from)).some((x) => pw && x.includes(pw));
    const ask = () => dlg(page, 'Close before the answer?');
    for (const gone of [false, true]) for (const [way, close] of WAYS) await step(page, W, `${way} while it is being added${gone ? ', then another page' : ''}: asks first, closes, one person, told to have the password reset; the password is nowhere`, async () => {
      pw = ''; const { d, fam } = await start(`w${i++}`.replace(/\d/g, (c) => 'abcdefghij'[Number(c)])); const n = await net(page, url, 'held', { ms: 5000, seen }); await btn(d, 'Add staff member').click(); await n.started; await page.waitForTimeout(400); const from = await textMark(page);
      await close(page, d); await page.waitForTimeout(600); const asked = await vis(ask()); const words = asked ? await text(ask()) : ''; if (i === 1) { await sh(page, `${W}-question`); await ax(page, W, 'question while saving'); }
      if (asked) await ask().getByRole('button', { name: /^Close/ }).last().click(); await page.waitForTimeout(600); const open = await page.getByRole('dialog').count(); if (gone) await push(page, '/patients');
      await n.answered; await page.waitForTimeout(2500); const left = await text(page.getByTestId('left-save').first()).catch(() => ''); const dlgs = await page.getByRole('dialog').count(); await sh(page, `${W}-left-${way.replace(/\W+/g, '-')}-${gone ? 'gone' : 'stay'}`); if (i < 2) await ax(page, W, 'left, login made');
      const l1 = await leaks(); const t1 = await texts(from); const who = await people(fam); await n.free(); await page.reload(); await page.waitForTimeout(4000); const l2 = await leaks();
      return { ok: asked && open === 0 && dlgs === 0 && left.includes(fam) && /reset the password/i.test(left) && who.p.length === 1 && who.u === 1 && !l1.length && !t1 && !l2.length, detail: { asked, words, open, dlgs, left, who, l1, t1, l2, writes: n.writes } };
    });
    await step(page, W, 'Keep waiting: the password sheet comes as always; after Done and a reload the password is nowhere', async () => {
      pw = ''; const { d, fam } = await start('kw'); const n = await net(page, url, 'held', { seen }); await btn(d, 'Add staff member').click(); await n.started; await page.waitForTimeout(400); await btn(d, 'Close').click(); await ask().waitFor(); await page.waitForTimeout(500); await btn(ask(), 'Keep waiting').click(); await n.answered; await n.free();
      const l = loginSheet(page); await l.waitFor({ timeout: 20_000 }); const control = (await leaks()).includes('page'); const shown = control && (await l.locator('[data-private]').first().innerText()).trim() === pw; await btn(l, 'Done, open their page').click(); await page.waitForTimeout(3000); const l1 = await leaks(); await page.goBack().catch(() => undefined); await page.waitForTimeout(1500); const l2 = await leaks(); await page.reload(); await page.waitForTimeout(4000); const l3 = await leaks();
      return { ok: shown && !l1.length && !l2.length && !l3.length && (await people(fam)).p.length === 1, detail: { shown, l1, l2, l3 } };
    });
    await step(page, W, 'refused after the user closed: "not saved" with the name, what was entered, nobody added', async () => {
      const { d, fam } = await start('rf'); const n = await net(page, url, 'refused'); await btn(d, 'Add staff member').click(); await n.started; await page.waitForTimeout(400); await btn(d, 'Close').click(); await page.waitForTimeout(500); if (await vis(ask())) await ask().getByRole('button', { name: /^Close/ }).last().click(); await push(page, '/patients'); await n.answered; await page.waitForTimeout(2500); const left = await text(page.getByTestId('left-save').first()); await sh(page, `${W}-refused-left`); await ax(page, W, 'left, refused'); await n.free(); const who = await people(fam);
      return { ok: /Not saved/i.test(left) && left.includes(fam) && who.p.length === 0, detail: { left, who } };
    });
    await step(page, W, 'reply lost, the user closed: told what is true, one person, no password', async () => {
      pw = ''; const { d, fam } = await start('lo'); const n = await net(page, url, 'lost', { seen }); await btn(d, 'Add staff member').click(); await n.started; await page.waitForTimeout(400); await btn(d, 'Close').click(); await page.waitForTimeout(500); if (await vis(ask())) await ask().getByRole('button', { name: /^Close/ }).last().click(); await push(page, '/patients'); await n.answered; await page.waitForTimeout(9000); const left = await text(page.getByTestId('left-save').first()); await sh(page, `${W}-lost-left`); await n.free(); const who = await people(fam); const l = await leaks();
      return { ok: left.includes(fam) && /reset/i.test(left) && who.p.length === 1 && who.u === 1 && !l.length, detail: { left, who, l } };
    });
    for (const [k, change] of [['s1', false], ['s2', true]] as const) await step(page, W, `no answer, sheet stays, second tap${change ? ' after changing the staff ID and the name' : ''}: one person, one login, the truth is told`, async () => {
      pw = ''; const kk = k === 's1' ? 'sx' : 'sy'; const { d, fam, id } = await start(kk); const n = await net(page, url, 'unsure', { seen, dead: /credentialing|\/provider/ }); await btn(d, 'Add staff member').click(); await n.answered; await page.waitForTimeout(9000); const said = await text(d); await sh(page, `${W}-unsure-${k}`); await ax(page, W, `not confirmed ${k}`);
      if (change) { await d.getByLabel('Staff ID', { exact: true }).fill(`${id}X`); await d.getByLabel('First name', { exact: true }).fill('Zzstaffx'); await page.waitForTimeout(600); } n.revive(); await btn(d, 'Add staff member').click(); await page.waitForTimeout(6000); const then = await text(page.getByRole('dialog').last()); await sh(page, `${W}-second-tap-${k}`); await ax(page, W, `second tap ${k}`); const who = await people(fam); await n.free(); const l = await leaks();
      return { ok: /Not confirmed/.test(said) && who.p.length === 1 && who.u === 1 && who.p[0] === id.replace(SFX, '*') && /already added/i.test(then) && (!change || /not saved/i.test(then)) && /reset/i.test(then), detail: { said: /Not confirmed[^]*?twice\./.exec(said)?.[0], then, who, writes: n.writes, l } };
    });
    await step(page, W, 'reply lost, sheet closed, then the same person typed again with another staff ID: not added without a warning', async () => {
      pw = ''; const a = await start('sz'); const n = await net(page, url, 'lost', { seen }); await btn(a.d, 'Add staff member').click(); await n.started; await page.waitForTimeout(300); await btn(a.d, 'Close').click(); await page.waitForTimeout(500); if (await vis(ask())) await ask().getByRole('button', { name: /^Close/ }).last().click(); await n.answered; await page.waitForTimeout(8000); await n.free();
      const b = await start('sz', `${a.id}Y`); await btn(b.d, 'Add staff member').click(); await page.waitForTimeout(4000); const then = await text(page.getByRole('dialog').last()); await sh(page, `${W}-typed-again`); const who = await people(a.fam); return { ok: who.p.length === 1 && /match|already|same/i.test(then), detail: { then: then.slice(0, 400), who } };
    });
    await s.ctx.close();
  });

  test('E reference letter: uploaded, not yet marked as received', async ({ browser }) => {
    test.skip(!on('E')); test.setTimeout(1_200_000);
    const W = 'V50-E'; const s = await ctxFor(browser, 'login-credentialer'); const page = s.page; await watchTexts(page); const E = F.E.provider; const file = path.join(DOCS, `licence-${TAG}.pdf`);
    const state = async (name: string) => { const j = await cred(`provider/${E}`); const r = j.references.find((x: any) => x.refereeName === name); return { status: r?.status, docs: (j.documents ?? []).filter((x: any) => x.owner?.uuid === r?.uuid).length }; };
    const seed = async (k: string) => { const u = crypto.randomUUID(); const name = `Zzlet${k}${SFX}`; const r = await rest('POST', 'agenticmrs/credentialing/reference', 'super_admin', { uuid: u, provider: E, refereeName: name, refereeEmail: 'ref+test@example.org', status: 'requested', requestedOn: new Date().toISOString().slice(0, 10) }); if (r.status >= 300) throw new Error(`ref ${r.status}`); return { u, name }; };
    const up = async (name: string) => { await personPage(page, F.E.name); const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: `Upload letter from ${name}` }).click()]); return () => fc.setFiles(file); };
    const STEP2 = { only: /POST .*\/reference\// };
    for (const [mode, how] of [['refused', 'stay'], ['refused', 'reload'], ['refused', 'gone'], ['unsure', 'stay'], ['lost', 'stay'], ['held', 'gone']] as const) await step(page, W, `"received" step ${mode}, ${how}: ${mode === 'held' ? 'the result comes with the name' : mode === 'lost' ? 'read back, one letter' : 'what is said is true'}`, async () => {
      const r = await seed(`${mode.slice(0, 2)}${how}`); const go1 = await up(r.name); const n = await net(page, CREDURL, mode, { ...STEP2, dead: /credentialing/ }); const from = await textMark(page); await go1(); await n.started; await page.waitForTimeout(300); if (how === 'gone') await push(page, '/patients'); await n.answered; await page.waitForTimeout(/lost|unsure/.test(mode) ? 9000 : 3000);
      const left = await text(page.getByTestId('left-save').first()).catch(() => ''); const said = (await textsSince(page, from)).map(flat).filter((x) => x.includes(r.name) && x.length < 300).pop() ?? ''; const s1 = await state(r.name); await sh(page, `${W}-${mode}-${how}-1`); await n.free(); n.revive();
      if (mode === 'held' || mode === 'lost') { const s2 = await state(r.name); return { ok: s2.status === 'received' && s2.docs === 1 && (how !== 'gone' || said.includes(r.name)), detail: { said, left, s1, s2, writes: n.writes } }; }
      // the live server marks the reference itself when the letter is stored: "not marked as received" would be untrue
      const claim = /not marked as received/.test(`${left} ${said}`); const untrue = claim && s1.status === 'received'; await personPage(page, F.E.name); await page.waitForTimeout(1500); const notice0 = await vis(page.getByRole('alert').filter({ hasText: r.name }).filter({ has: page.getByRole('button', { name: 'Mark as received' }) }).first());
      return { ok: s1.docs === 1 && !untrue && !(notice0 && s1.status === 'received'), detail: { said, left, s1, notice0, writes: n.writes } };
    });
    for (const [mode, how] of [['plain', 'reload'], ['refused', 'reload'], ['unsure', 'stay'], ['lost', 'gone']] as const) await step(page, W, `a letter for a reference that is not marked (set back to requested), ${mode}, ${how}: the notice says so; "Mark as received" sends only that`, async () => {
      const r = await seed(`${mode.slice(0, 2)}b`); const go1 = await up(r.name); await go1(); await page.waitForTimeout(3500); const back = await rest('POST', `agenticmrs/credentialing/reference/${r.u}`, 'super_admin', { status: 'requested', receivedOn: null }); const s0 = await state(r.name);
      await page.reload(); await page.waitForTimeout(3500); if (!/credentialing\/[0-9a-f]/.test(page.url())) await personPage(page, F.E.name);
      const notice = page.getByRole('alert').filter({ hasText: r.name }).filter({ has: page.getByRole('button', { name: 'Mark as received' }) }).first(); const t = await text(notice); await notice.scrollIntoViewIfNeeded().catch(() => undefined); await sh(page, `${W}-back-${mode}-notice`); await ax(page, W, `letter notice ${mode}`);
      const n = await net(page, CREDURL, mode, { ...STEP2, dead: /credentialing/, times: mode === 'plain' ? 0 : 1 }); await btn(notice, 'Mark as received').click(); if (mode !== 'plain') await n.started; if (how === 'gone') await push(page, '/patients'); if (mode !== 'plain') await n.answered; await page.waitForTimeout(/lost|unsure/.test(mode) ? 9000 : 3500); const left = await text(page.getByTestId('left-save').first()).catch(() => ''); const s1 = await state(r.name); await sh(page, `${W}-back-${mode}-after`); const first = [...n.writes]; n.revive(); let again: string[] = [];
      if (/refused|unsure/.test(mode)) { await btn(notice, 'Mark as received').click(); await page.waitForTimeout(3500); again = n.writes.slice(first.length); } await n.free(); await page.reload(); await page.waitForTimeout(3500); const still = await vis(notice); const s2 = await state(r.name); const only = [...first, ...again].every((x) => /^POST agenticmrs\/credentialing\/reference\/:id/.test(x));
      return { ok: s0.status === 'requested' && s0.docs === 1 && /is uploaded/.test(t) && /Don.t upload the letter again/.test(t) && s2.status === 'received' && s2.docs === 1 && !still && only, detail: { back: back.status, t, left, s0, s1, s2, first, again, still } };
    });
    await step(page, W, 'upload itself without an answer: said so; the same file again makes no second letter', async () => {
      const r = await seed('up'); let go1 = await up(r.name); const n = await net(page, CREDURL, 'unsure', { only: /POST .*\/document/, dead: /credentialing/ }); const from = await textMark(page); await go1(); await n.answered; await page.waitForTimeout(9000); const said = `${(await textsSince(page, from)).map(flat).join(' ')} ${await text(page.locator('body'))}`; await sh(page, `${W}-upload-unsure`); n.revive(); const s1 = await state(r.name); await n.free();
      go1 = await up(r.name).catch(() => null as any); if (go1) { await go1(); await page.waitForTimeout(5000); } const s2 = await state(r.name); await sh(page, `${W}-upload-again`); return { ok: /Not confirmed/.test(said) && s2.docs === 1 && s2.status === 'received', detail: { said: /Not confirmed[^]*?first\./.exec(said)?.[0], s1, s2, writes: n.writes } };
    });
    await s.ctx.close();
  });
  test('P order templates: reply held, lost, refused; two versions', async ({ browser }) => {
    test.skip(!on('P')); test.setTimeout(2_400_000);
    const W = 'V50-P'; const s = await ctxFor(browser, 'login-super_admin'); const page = s.page; await watchTexts(page); const OT = /\/ordertemplates\/orderTemplate/; const CREATE = { only: /^POST ordertemplates\/orderTemplate$/ }, RETIRE = { only: /^DELETE ordertemplates\/orderTemplate\/:id$/ };
    const all = async () => { const o: any[] = []; for (let k = 0; ; k += 100) { const r = ((await rest('GET', `ordertemplates/orderTemplate?includeAll=true&v=custom:(uuid,name,retired,description)&limit=100&startIndex=${k}`, 'super_admin')).body?.results ?? []) as any[]; o.push(...r); if (r.length < 100) return o; } };
    const mine = async (n: string) => { const l = (await all()).filter((x) => x.name.includes(n)); l.forEach((x) => reg('ordertemplate', x.uuid)); return l; }; const act = async (n: string) => (await mine(n)).filter((x) => !x.retired);
    let k = 0; const nm = () => `ZZ V50B ${LET}${(k++).toString(36)}q`;
    const fill = async (n: string) => { await templates(page); await btn(page, /^(New template|Add the first template)$/).click(); const d = dlg(page, 'New template'); await d.waitFor(); await page.waitForTimeout(700); await chip(d, /What is it for/, /Test$/).click(); await d.getByLabel('Search tests').first().fill('white blood'); await d.getByRole('radio', { name: /^White blood cells$/ }).first().click(); await d.getByRole('radio', { name: 'STAT' }).click(); await d.getByLabel('Instructions (optional)').fill('Synthetic words'); await d.getByLabel('Template name').fill(n); await page.waitForTimeout(500); return d; };
    const make = async (n: string) => { const d = await fill(n); await btn(d, 'Save template').click(); await d.waitFor({ state: 'detached', timeout: 20_000 }); await page.waitForTimeout(1500); };
    const row = (n: string, p = page) => p.locator('main').getByRole('button', { name: new RegExp(n) }).first();
    const edit = async (n: string, words: string) => { await row(n).click(); await page.waitForTimeout(700); await page.getByRole('dialog').last().getByRole('button', { name: /^Edit/ }).first().click(); const d = dlg(page, /^Edit/); await d.waitFor(); await page.waitForTimeout(900); await d.getByLabel('Instructions (optional)').fill(words); return d; };
    const left = () => text(page.getByTestId('left-save').first()).catch(() => ''); let w = 0;
    for (const [mode, gone] of [['held', true], ['held', false], ['held', false], ['held', true], ['held', true], ['held', false], ['lost', true], ['refused', true], ['refused', false], ['unsure', true]] as const) { const [way, close] = WAYS[w++ % WAYS.length];
      await step(page, W, `new, ${mode}, ${way}${gone ? ', then another page' : ''}: closes, true result, one template${mode === 'refused' ? '; "Open the form" has everything' : ''}`, async () => {
        const n = nm(); const d = await fill(n); const x = await net(page, OT, mode, { ...CREATE, dead: OT }); await btn(d, 'Save template').click(); await x.started; await page.waitForTimeout(400); const from = await textMark(page); await close(page, d); await page.waitForTimeout(600); const open = await page.getByRole('dialog').count(); if (gone) await push(page, '/patients');
        await x.answered; await page.waitForTimeout(/lost|unsure/.test(mode) ? 9000 : 2500); const l = await left(); const said = (await textsSince(page, from)).map(flat).filter((t) => t.includes(n) && /saved|confirm|retired/i.test(t) && t.length < 400).pop() ?? ''; await sh(page, `${W}-new-${mode}-${way.replace(/\W+/g, '-')}`); await ax(page, W, `new ${mode} ${way} left`); const a = await act(n); let kept: any = null;
        if (mode === 'refused') { await x.free(); await btn(page.getByTestId('left-save').first(), 'Open the form').click(); await page.waitForTimeout(2500); const f = page.getByRole('dialog').last(); kept = { t: (await text(f)).slice(0, 160), name: await f.getByLabel('Template name').inputValue().catch(() => ''), ins: await f.getByLabel('Instructions (optional)').inputValue().catch(() => ''), test: /White blood cells/.test(await text(f)), stat: [(await f.getByRole('radio', { name: 'STAT' }).isChecked().catch(() => false)) ? 'STAT' : ''] }; await sh(page, `${W}-open-form-${gone}`); await ax(page, W, 'form opened again'); await btn(f, 'Save template').click(); await f.waitFor({ state: 'detached', timeout: 15_000 }).catch(() => undefined); }
        await x.free(); const b = await act(n); const both = `${l} | ${said}`; const good = mode === 'held' ? /saved/i.test(said) && !/not saved/i.test(both) : mode === 'refused' ? /not saved/i.test(l) && a.length === 0 && kept.name === n && kept.ins === 'Synthetic words' && kept.test && /STAT/.test(kept.stat.join()) : mode === 'lost' ? /saved/i.test(both) && !/not saved/i.test(both) : /not confirmed/i.test(l);
        return { ok: open === 0 && good && b.length === 1, detail: { open, l, said: said.slice(0, 200), a: a.length, b: b.length, kept, writes: x.writes } };
      }); }
    await step(page, W, 'new, no answer, the sheet stays; Save again: one template, the truth is told', async () => {
      const n = nm(); const d = await fill(n); const x = await net(page, OT, 'unsure', { ...CREATE, dead: OT }); await btn(d, 'Save template').click(); await x.answered; await page.waitForTimeout(9000); const said = await text(d); await sh(page, `${W}-new-unsure`); await ax(page, W, 'new, not confirmed'); x.revive(); const from = await textMark(page); await btn(d, 'Save template').click(); await page.waitForTimeout(4000); await x.free(); const then = (await textsSince(page, from)).map(flat).filter((t) => /saved/i.test(t) && t.length < 200).pop() ?? ''; const b = await act(n);
      return { ok: /not confirmed/i.test(said) && b.length === 1 && !(await vis(d)), detail: { said: /[^.]*not confirmed[^.]*\.[^.]*\./i.exec(said)?.[0], then, b: b.length, writes: x.writes } };
    });
    for (const [mode, gone] of [['held', true], ['lost', false], ['refused', true], ['unsure', true]] as const) { const [way, close] = WAYS[w++ % WAYS.length];
      await step(page, W, `edit, new version ${mode}, ${way}: closes, true result, one active version${mode === 'refused' ? ', the old name is back, "Open the form" has the change' : ''}`, async () => {
        const n = nm(); await make(n); const d = await edit(n, 'Changed words'); const x = await net(page, OT, mode, { ...CREATE, dead: OT }); await btn(d, /^Save/).click(); await x.started; await page.waitForTimeout(400); const from = await textMark(page); await close(page, d); await page.waitForTimeout(600); const open = await page.getByRole('dialog').count(); if (gone) await push(page, '/patients');
        await x.answered; await page.waitForTimeout(/lost|unsure/.test(mode) ? 9000 : 3000); const l = await left(); const said = (await textsSince(page, from)).map(flat).filter((t) => t.includes(n) && /saved|confirm|retired/i.test(t) && t.length < 400).pop() ?? ''; await sh(page, `${W}-edit-${mode}`); const a = await act(n); let kept: any = null;
        if (mode === 'refused') { await x.free(); await btn(page.getByTestId('left-save').first(), 'Open the form').click(); await page.waitForTimeout(3000); const f = page.getByRole('dialog').last(); kept = { t: (await text(f)).slice(0, 80), name: await f.getByLabel('Template name').inputValue().catch(() => ''), ins: await f.getByLabel('Instructions (optional)').inputValue().catch(() => '') }; await sh(page, `${W}-edit-open-form`); await btn(f, /^Save/).click(); await f.waitFor({ state: 'detached', timeout: 20_000 }).catch(() => undefined); }
        await x.free(); const b = await act(n); return { ok: open === 0 && (mode === 'refused' ? a.length === 1 && a[0].name === n && kept.ins === 'Changed words' && b.length === 1 && b[0].name === n : mode === 'unsure' ? /not confirmed/i.test(l) && a.length >= 1 : b.length === 1 && b[0].name === n && /saved/i.test(`${l}${said}`) && !/not saved/i.test(l)), detail: { open, l, said: said.slice(0, 200), a: a.map((q) => q.name), b: b.map((q) => q.name), kept, writes: x.writes } };
      }); }
    for (const [mode, how] of [['refused', 'stay'], ['refused', 'gone'], ['unsure', 'gone'], ['held', 'gone'], ['lost', 'stay']] as const) await step(page, W, `edit, retire of the old version ${mode}, ${how}: ${/held|lost/.test(mode) ? 'one active version, no alarm' : '"Two versions are active" here, after a reload and on a second phone; "Retire the old version" does only that'}`, async () => {
      const n = nm(); await make(n); const d = await edit(n, 'Second words'); const x = await net(page, OT, mode, { ...RETIRE, dead: OT }); await btn(d, /^Save/).click(); await x.started; await page.waitForTimeout(400); if (how === 'gone') { await btn(d, 'Close').click(); await page.waitForTimeout(500); await push(page, '/patients'); } await x.answered; await page.waitForTimeout(/lost|unsure/.test(mode) ? 9000 : 3000); const l = await left(); const inSheet = (await vis(d)) ? await text(d) : ''; await sh(page, `${W}-old-${mode}-${how}`); if (inSheet) await ax(page, W, 'old version still active, sheet'); await x.free(); const a = await act(n);
      if (/held|lost/.test(mode)) return { ok: a.length === 1 && !/still|both/i.test(l + inSheet), detail: { l, inSheet: inSheet.slice(-200), a: a.map((q) => q.name) } };
      const realTwo = a.length === 2; await templates(page); const T2 = new RegExp(`Two versions of "[^"]*${n}[^"]*" are active\\. Clinicians see both\\.`); const box = (p: Page) => p.getByRole('status').filter({ hasText: n }).filter({ has: p.getByRole('button', { name: 'Retire the old version' }) }).first(); const here = T2.test(await text(page.locator('main'))); const words = await text(box(page)); await sh(page, `${W}-two-${mode}-${how}`); await ax(page, W, `two versions ${mode} ${how}`);
      const s2 = await ctxFor(browser, 'login-super_admin'); await templates(s2.page); const there = T2.test(await text(s2.page.locator('main'))); let form: any = null;
      if (mode === 'refused' && how === 'stay') { const dr = await ctxFor(browser, null); await dr.ctx.request.get(`${REST}/session`, { headers: { Authorization: basic(DOC, personaPassword()) } }); await dr.ctx.request.post(`${REST}/session`, { data: { sessionLocation: '44c3efb0-2583-4c80-a79e-1f756a03c0a1' } }); await go(dr.page, `/patient/${UF.OR.uuid}/orders/new`); const labs = dr.page.getByRole('radio', { name: 'Labs' }); if (!(await labs.isChecked().catch(() => false))) await labs.click(); await dr.page.getByRole('searchbox', { name: 'Search tests' }).fill('white blood'); await dr.page.getByRole('radio', { name: /^White blood cells$/ }).first().click(); const g = dr.page.getByRole('group', { name: 'Templates (tap to fill in)' }); await g.waitFor({ timeout: 20_000 }); const chips = (await g.getByRole('button').allInnerTexts()).map(flat).filter((q) => q.includes(n)); const pressed = await g.getByRole('button', { pressed: true }).count(); const fills: string[] = []; for (let i = 0; i < chips.length; i++) { await g.getByRole('button').filter({ hasText: n }).nth(i).click(); await dr.page.waitForTimeout(700); fills.push(await dr.page.getByLabel(/^Instructions/).first().inputValue().catch(() => '?')); } await sh(dr.page, `${W}-order-form-two`); await ax(dr.page, W, 'order form with two versions'); form = { chips, pressed, fills }; await dr.ctx.close(); }
      if (!realTwo) { await s2.ctx.close(); return { ok: mode === 'unsure' && a.length === 1 && a[0].name === n && !here && !there && !/^NOT SAVED/.test(l), detail: { l, a: a.map((q) => q.name), here, there } }; }
      const wr: string[] = []; const h = (q: any) => { if (q.method() !== 'GET' && OT.test(q.url())) wr.push(q.method()); }; page.on('request', h); await btn(box(page), 'Retire the old version').click(); await page.waitForTimeout(3500); page.off('request', h); const b = await act(n); const gone1 = !T2.test(await text(page.locator('main'))); await sh(page, `${W}-two-fixed-${mode}-${how}`); await templates(s2.page); const gone2 = !T2.test(await text(s2.page.locator('main'))); await s2.ctx.close();
      return { ok: (mode === 'refused' ? realTwo && here && there && wr.length === 1 && wr[0] === 'DELETE' : here === realTwo) && b.length === 1 && b[0].name === n && gone1 && gone2, detail: { l, inSheet: inSheet.slice(-260), a: a.map((q) => q.name), here, words, there, form, wr, b: b.map((q) => q.name), gone1, gone2 } };
    }).catch(() => undefined);
    for (const [mode, gone] of [['held', true], ['lost', true], ['refused', true], ['unsure', false]] as const) { const [way, close] = WAYS[w++ % WAYS.length];
      await step(page, W, `retire, ${mode}, ${mode === 'unsure' ? 'the sheet stays, tapped again' : way}: true result, retired ${mode === 'refused' ? 'not' : 'once'}`, async () => {
        const n = nm(); await make(n); await row(n).click(); await page.waitForTimeout(700); await page.getByRole('dialog').last().getByRole('button', { name: 'Retire', exact: true }).click(); const d = dlg(page, /^Retire /); await d.waitFor(); await page.waitForTimeout(700); await btn(d, 'No longer used').click(); const x = await net(page, OT, mode, { ...RETIRE, dead: OT }); await btn(d, 'Retire template').click(); await x.started; await page.waitForTimeout(400); const from = await textMark(page); let open = 0; if (mode !== 'unsure') { await close(page, d); await page.waitForTimeout(600); open = await page.getByRole('dialog').count(); if (gone) await push(page, '/patients'); }
        await x.answered; await page.waitForTimeout(/lost|unsure/.test(mode) ? 9000 : 2500); const l = await left(); const inS = (await vis(d)) ? await text(d) : ''; const said = (await textsSince(page, from)).map(flat).filter((t) => t.includes(n) && /saved|confirm|retired/i.test(t) && t.length < 400).pop() ?? ''; await sh(page, `${W}-retire-${mode}`); if (mode === 'unsure') { x.revive(); await btn(d, 'Retire template').click(); await page.waitForTimeout(3500); } await x.free(); const b = await act(n);
        return { ok: open === 0 && (mode === 'refused' ? b.length === 1 && /not saved/i.test(l) : b.length === 0) && (mode === 'unsure' ? /not confirmed/i.test(inS) : (l + said).includes(n)), detail: { open, l, said: said.slice(0, 200), inS: inS.slice(-200), b: b.length, writes: x.writes } };
      }); }
    await s.ctx.close();
  });

  test('M messages on the live relay', async ({ browser }) => {
    test.skip(!on('M')); test.setTimeout(1_500_000);
    const W = 'V50-M'; const count = async () => (await rest('GET', 'provider?limit=1&totalCount=true&v=custom:(uuid)')).body.totalCount as number;
    let i = 0; const start = await count(); while ((await count()) < 112 && i < 70) { await addRest('clerk', `m${String.fromCharCode(97 + Math.floor(i / 26))}${String.fromCharCode(97 + (i % 26))}`, 'Zzfill'); i++; }
    const A = await addRest('nurse', 'zyto', 'Zzquillon'), B = await addRest('nurse', 'zyfrom'); const a = await ctxFor(browser, await firstPassword(A)), b = await ctxFor(browser, await firstPassword(B)); await go(a.page, '/messages', /Conversations/); await a.page.waitForTimeout(6000);
    const page = b.page; await watchTexts(page); let mode = ''; const ev: string[] = []; const looks: string[] = []; let sub = '';
    await page.routeWebSocket(/relay/, (ws) => { const srv = ws.connectToServer(); ws.onMessage((m) => { let j: any = null; try { j = JSON.parse(String(m)); } catch { /* not json */ } if (j?.[0] === 'EVENT') { ev.push(j[1].id); if (mode === 'never') return; } if (j?.[0] === 'REQ' && j[2]?.ids) { looks.push(j[2].ids[0]); sub = j[1]; } srv.send(m); });
      srv.onMessage((m) => { let j: any = null; try { j = JSON.parse(String(m)); } catch { /* not json */ } if (mode && j?.[0] === 'OK') return; if (mode === 'silent' && (j?.[0] === 'EVENT' || j?.[0] === 'EOSE') && j[1] === sub) return; ws.send(m); }); });
    await go(page, '/messages', /Conversations/); await page.waitForTimeout(4000); await btn(page, /^(New message|Message a colleague)$/).click(); const d = page.getByRole('dialog').last(); await page.waitForTimeout(1500); await d.getByRole('textbox').or(d.getByRole('searchbox')).first().fill(A.provider.display.split(' ').pop()); await page.waitForTimeout(2500); await d.getByRole('button', { name: new RegExp(A.provider.display) }).first().click(); await page.waitForTimeout(1500);
    const f = page.getByLabel(/^Message to/); const main = () => text(page.locator('main')); const n = (t: string, w: string) => t.split(w).length - 1; const inbox = async (w: string) => { const t = await text(a.page.locator('main')); return n(t, w); };
    const words = (k: string) => `Synthetic ${k} VERIFY50-B ${SFX}`;
    await a.page.waitForTimeout(500);
    const say = async (w: string) => { await f.fill(w); await btn(page, 'Send').click(); };
    await step(page, W, 'first message, all well: sent once', async () => { const w = words('one'); await say(w); await page.waitForTimeout(3500); return { ok: n(await main(), w) === 1, detail: { ev: ev.length, looks: looks.length } }; });
    await go(a.page, '/messages', /Conversations/); await a.page.waitForTimeout(6000); await a.page.locator('main').getByRole('list').getByRole('button').first().click(); await a.page.waitForTimeout(2000);
    await step(page, W, 'answer lost, the look-up by id works: shown as sent, one message on both phones', async () => { const w = words('two'); const e0 = ev.length, l0 = looks.length; mode = 'lostok'; await say(w); await page.waitForTimeout(12_000); const t = await main(); const box = await f.inputValue(); mode = ''; await sh(page, `${W}-lost-found`); const got = await inbox(w); return { ok: n(t, w) === 1 && box === '' && got === 1 && looks.slice(l0).includes(ev[e0]), detail: { looked: looks.length - l0, sameId: looks.slice(l0).every((x) => x === ev[e0]), events: new Set(ev.slice(e0)).size, got, t: t.slice(-160) } }; });
    await step(page, W, 'answer and look-up lost: "not confirmed", the words stay; Send again looks first: still one message', async () => { const w = words('three'); const e0 = ev.length; mode = 'silent'; await say(w); await page.waitForTimeout(13_000); const t = await text(page.locator('body')); const box = await f.inputValue(); await sh(page, `${W}-unsure`); await ax(page, W, 'message not confirmed'); mode = ''; const e1 = ev.length; const from = looks.length; await btn(page, 'Send').click(); await page.waitForTimeout(4500); const t2 = await main(); const got = await inbox(w); return { ok: /not confirmed|may (already )?have/i.test(t) && box === w && looks.length > from && !ev.slice(e1).includes(ev[e0]) && n(t2, w) === 1 && got === 1, detail: { said: /[^.]*(not confirmed|may (already )?have)[^.]*\.[^.]*\./i.exec(t)?.[0], looksAgain: looks.length - from, sentAgain: ev.slice(e1).filter((x) => x === ev[e0]).length, got } }; });
    await step(page, W, 'never reached the relay: "not sent", the words stay; Send again: the same message id, one message', async () => { const w = words('four'); const e0 = ev.length; mode = 'never'; await say(w); await page.waitForTimeout(13_000); const t = await text(page.locator('body')); const box = await f.inputValue(); await sh(page, `${W}-never`); await ax(page, W, 'message not sent'); mode = ''; const e1 = ev.length; await btn(page, 'Send').click(); await page.waitForTimeout(4500); const got = await inbox(w); return { ok: /not sent|didn.t send/i.test(t) && box === w && ev.slice(e1).includes(ev[e0]) && n(await main(), w) === 1 && got === 1, detail: { said: /[^.]*(not sent|didn.t send)[^.]*\.[^.]*\./i.exec(t)?.[0], sameId: ev.slice(e1).includes(ev[e0]), got } }; });
    await step(page, W, 'not confirmed, then the words are changed: told that the first one arrived; the changed one goes only on the next tap', async () => { const w = words('five'), v = words('fiveB'); mode = 'silent'; await say(w); await page.waitForTimeout(13_000); mode = ''; await say(v); await page.waitForTimeout(4500); const t = await text(page.locator('body')); await sh(page, `${W}-changed`); await ax(page, W, 'first one arrived'); const g1 = [await inbox(w), await inbox(v)]; if ((await f.inputValue()) === v) { await btn(page, 'Send').click(); await page.waitForTimeout(4500); } const g2 = [await inbox(w), await inbox(v)]; await sh(a.page, `${W}-receiver`); return { ok: g1[0] === 1 && g1[1] === 0 && g2[0] === 1 && g2[1] === 1, detail: { g1, g2, said: /[^.]*(first|arrived)[^.]*\.[^.]*\./i.exec(t.slice(-900))?.[0] } }; });
    await step(a.page, W, 'sender beyond the first 100 staff, after a reload: the name is there; how many reads it takes', async () => { const gets: string[] = []; const h = (r: any) => { if (/\/provider\?/.test(r.url())) gets.push(/startIndex=(\d+)/.exec(r.url())?.[1] ?? '0'); }; a.page.on('request', h); await go(a.page, '/messages', /Conversations/); await a.page.waitForTimeout(1500); const early = await text(a.page.locator('main').getByRole('list').last()); await a.page.waitForTimeout(6000); const t = await text(a.page.locator('main')); a.page.off('request', h); await sh(a.page, `${W}-sender-name`); await ax(a.page, W, 'inbox with name'); return { ok: t.includes(B.provider.display) && !/Unknown sender/.test(t) && !/Unknown sender/.test(early), detail: { staff: await count(), start, reads: gets, early: early.slice(0, 120), t: t.slice(-200) } }; });
    await step(a.page, W, 'the next pages fail: not called "Unknown sender", Try again brings the name', async () => { await a.page.route(/startIndex=/, (r) => r.abort()); await go(a.page, '/messages', /Conversations/); await a.page.waitForTimeout(6000); const t = await text(a.page.locator('main')); await sh(a.page, `${W}-names-failed`); await ax(a.page, W, 'names failed'); await a.page.unroute(/startIndex=/); await btn(a.page.locator('main'), 'Try again').click(); await a.page.waitForTimeout(4000); const t2 = await text(a.page.locator('main')); return { ok: !/Unknown sender/.test(t) && t2.includes(B.provider.display), detail: { t: t.slice(-260) } }; });
    await a.ctx.close(); await b.ctx.close(); let gone = 0; for (const u of JSON.parse(fs.readFileSync(path.join(RUN_OUT, `created-43-v47b-${TAG}.json`), 'utf8')).provider ?? []) { const x = await rest('GET', `provider/${u}?v=custom:(display,retired)`); if (/Zzfill/.test(x.body?.display ?? '') && !x.body.retired) { if ((await rest('DELETE', `provider/${u}?reason=VERIFY50-B%20(synthetic)`)).status < 300) gone++; } } rec(W, 'the extra staff are retired', gone >= i, { gone, i, now: await count() });
  });

  test('K the message key is never made twice', async ({ browser }) => {
    test.skip(!on('K')); test.setTimeout(900_000);
    const W = 'V50-K'; const S = await addRest('nurse', 'zksend'); const snd = await ctxFor(browser, await firstPassword(S)); await go(snd.page, '/messages', /Conversations/); await snd.page.waitForTimeout(5000);
    const watch = (p: Page, posts: string[]) => p.on('request', (r) => { if (r.method() === 'POST' && /\/agenticmrs\/me\/(userproperty|npub)/.test(r.url())) posts.push(r.url().split('/me/')[1]); });
    const reach = async (who: any, pages: Page[]) => { const w = `Synthetic key ${who.provider.display.split(' ').pop()}`; await go(snd.page, '/messages', /Conversations/); await snd.page.waitForTimeout(3500); await btn(snd.page, /^(New message|Message a colleague)$/).click(); const d = snd.page.getByRole('dialog').last(); await snd.page.waitForTimeout(1500); await d.getByRole('textbox').or(d.getByRole('searchbox')).first().fill(who.provider.display.split(' ').pop()); await snd.page.waitForTimeout(2500); const r = d.getByRole('button', { name: new RegExp(who.provider.display) }).first(); if (!(await vis(r))) return { listed: false, got: [] as boolean[], row: (await text(d)).slice(-160) }; await r.click(); await snd.page.waitForTimeout(1500); await snd.page.getByLabel(/^Message to/).fill(w); await btn(snd.page, 'Send').click(); await snd.page.waitForTimeout(6000); const got: boolean[] = []; for (const p of pages) got.push((await text(p.locator('main'))).includes(w)); return { listed: true, got }; };
    const fresh = async (acc: any, w: string) => { const c = await ctxFor(browser, acc); await go(c.page, '/messages', /Conversations/); await c.page.waitForTimeout(7000); const t = (await text(c.page.locator('main'))).includes(w); await sh(c.page, `${W}-later`); await c.ctx.close(); return t; };
    for (const [name, two] of [['one tab twice', 'same'], ['two tabs at the same moment', 'tabs'], ['two phones at the same moment', 'phones']] as const) await step(snd.page, W, `first open of Messages, ${name}: one key; a message reaches every open screen and a later one`, async () => {
      const P = await addRest('nurse', `zk${two.slice(0, 2)}`); const acc = await firstPassword(P); const c1 = await ctxFor(browser, acc); const posts: string[] = []; watch(c1.page, posts); let p2 = c1.page; let c2: any = null; if (two === 'tabs') { p2 = await c1.ctx.newPage(); watch(p2, posts); } if (two === 'phones') { c2 = await ctxFor(browser, acc); p2 = c2.page; watch(p2, posts); }
      if (two === 'same') { await go(c1.page, '/home'); await push(c1.page, '/messages'); await push(c1.page, '/home'); await push(c1.page, '/messages'); await c1.page.waitForTimeout(6000); } else { await Promise.all([go(c1.page, '/messages', /Conversations/), go(p2, '/messages', /Conversations/)]); await c1.page.waitForTimeout(6000); }
      await sh(p2, `${W}-${two}`); const r = await reach(P, two === 'same' ? [c1.page] : [c1.page, p2]); await sh(c1.page, `${W}-${two}-after`); const later = r.listed ? await fresh(acc, `Synthetic key ${P.provider.display.split(' ').pop()}`) : false; await c1.ctx.close(); if (c2) await c2.ctx.close(); const keys = posts.filter((x) => /userproperty/.test(x)).length; return { ok: keys === 1 && r.listed && r.got.every(Boolean) && later, detail: { keys, posts, ...r, later } };
    });
    await step(snd.page, W, 'two phones, the first one on a slow line (its second step arrives last): the colleague can still be written to, on both phones and later', async () => {
      const P = await addRest('nurse', 'zkslow'); const acc = await firstPassword(P); const c1 = await ctxFor(browser, acc), c2 = await ctxFor(browser, acc); const posts: string[] = []; watch(c1.page, posts); watch(c2.page, posts); await c1.page.route(/\/agenticmrs\/me\/npub/, async (q) => { await new Promise((z) => setTimeout(z, 6000)); await q.continue().catch(() => undefined); }); await c2.page.route(/\/agenticmrs\/me\/userproperty/, async (q) => { if (q.request().method() === 'POST') await new Promise((z) => setTimeout(z, 2000)); await q.continue().catch(() => undefined); });
      await Promise.all([go(c1.page, '/messages', /Conversations/), go(c2.page, '/messages', /Conversations/)]); await c1.page.waitForTimeout(10_000); const r = await reach(P, [c1.page, c2.page]); await sh(c1.page, `${W}-slow-1`); await sh(c2.page, `${W}-slow-2`); await sh(snd.page, `${W}-slow-sender`); const later = await fresh(acc, `Synthetic key ${P.provider.display.split(' ').pop()}`); await c1.ctx.close(); await c2.ctx.close(); return { ok: r.listed && r.got.some(Boolean) && later, detail: { posts, ...r, later } };
    });
    for (const mode of ['lost', 'unsure', 'refused'] as const) await step(snd.page, W, `the reply to "store the key" ${mode}: one key in the end, a message arrives`, async () => {
      const P = await addRest('nurse', `zk${mode.slice(0, 2)}x`); const acc = await firstPassword(P); const c = await ctxFor(browser, acc); const x = await net(c.page, /\/agenticmrs\/me\/userproperty/, mode, { dead: /messaging-key/ }); await go(c.page, '/messages'); await x.answered; await c.page.waitForTimeout(8000); const t = await text(c.page.locator('main')); await sh(c.page, `${W}-store-${mode}`); await ax(c.page, W, `key store ${mode}`); x.revive(); if (mode !== 'lost') { await btn(c.page, 'Try again').click().catch(() => undefined); await c.page.waitForTimeout(6000); } const r = await reach(P, [c.page]); await x.free(); const t9 = await text(c.page.locator('main')).catch(() => ''); await sh(c.page, `${W}-store-${mode}-after`); await c.ctx.close(); let laterListed: unknown; if (!r.listed) { await fresh(acc, 'none'); laterListed = (await reach(P, [])).listed; await sh(snd.page, `${W}-store-${mode}-picker`); } return { ok: r.listed && r.got[0] && (mode === 'lost' ? !/Try again/.test(t) : /Try again/.test(t)), detail: { t: t.slice(0, 220), after: t9.slice(0, 260), writes: x.writes, ...r, laterListed } };
    });
    await snd.ctx.close();
  });

  test('W ward bed after a discharge, Open goes to the right place, no false 0', async ({ browser }) => {
    test.skip(!on('W')); test.setTimeout(1_800_000);
    const W = 'V50-W'; const api = await adminApi(); const wards = ((await rest('GET', 'admissionLocation?v=custom:(ward:(uuid,display))')).body.results as any[]).map((x) => x.ward); const w1 = wards.find((x) => x.display === 'Ward 1').uuid as string;
    const signed = async (login: string) => { const s = await ctxFor(browser, null); await s.ctx.request.get(`${REST}/session`, { headers: { Authorization: basic(login, personaPassword()) } }); await s.ctx.request.post(`${REST}/session`, { data: { sessionLocation: '44c3efb0-2583-4c80-a79e-1f756a03c0a1' } }); await watchTexts(s.page); return s; };
    const beds = async () => ((await rest('GET', `admissionLocation/${w1}?v=custom:(bedLayouts:(bedNumber,bedId,status,patients:(uuid)))`)).body.bedLayouts as any[]).filter((b) => b.bedId);
    const BED = /\/rest\/v1\/beds\//; const tasks = async (c: Ctx, id: string) => FLOWS.find((f) => f.id === id)!.run(c);
    for (const [mode, how] of [['refused', 'stay'], ['unsure', 'stay'], ['lost', 'stay'], ['held', 'gone'], ['refused', 'gone'], ['unsure', 'gone']] as const) await step((await signed(DOC)).page, W, `discharge, bed reply ${mode}, ${how}: ${/held|lost/.test(mode) ? 'discharged, the bed is free' : 'said that the bed may be taken; "Free bed" frees it'}`, async () => {
      const s = await signed(DOC); const page = s.page; const p = keepPt(await restPatient(api, { visit: true })); const c = { page, api, P: p, Q: p, login: DOC, state: {} } as unknown as Ctx;
      try { await tasks(c, 'ward.admit'); await page.waitForTimeout(3000); const enc = ((await rest('GET', `encounter?patient=${p.uuid}&v=custom:(uuid,encounterType:(display))`)).body.results as any[]).find((e) => /admission/i.test(e.encounterType.display)); const free = (await beds()).find((b) => b.status === 'AVAILABLE' && !b.patients?.length); const put = await rest('POST', `beds/${free.bedId}`, 'admin', { patientUuid: p.uuid, encounterUuid: enc.uuid }); const inBed = async () => (await beds()).find((b) => b.bedId === free.bedId).patients.some((x: any) => x.uuid === p.uuid); if (!(await inBed())) throw new Error(`bed not assigned ${put.status} ${JSON.stringify(put.body).slice(0, 160)}`);
        const x = await net(page, BED, mode, { dead: /admissionLocation|beds/ }); await go(page, `/ward/${w1}`); await tapNamed(page, new RegExp(`^Open ${p.name}(\\.|$|,| )`)); await page.waitForTimeout(1200); await tapNamed(page, /^Discharge/); await page.waitForTimeout(1200); await tapNamed(page, /^Confirm discharge$/, DIALOG); await x.started; await page.waitForTimeout(400); if (how === 'gone') { await push(page, '/patients'); if (await page.getByRole('dialog').count()) await page.goBack().catch(() => undefined); } await x.answered; await page.waitForTimeout(/lost|unsure/.test(mode) ? 14_000 : 3000);
        const body = await text((await page.getByRole('dialog').count()) ? page.getByRole('dialog').last() : page.locator('body')); const left = await text(page.getByTestId('left-save').first()).catch(() => ''); await sh(page, `${W}-bed-${mode}-${how}`); await ax(page, W, `discharged, bed ${mode} ${how}`); const taken1 = await inBed(); x.revive(); const n0 = x.writes.length; const b = page.getByRole('button', { name: /^Free bed/ }).first(); const offered = await vis(b); let after = ''; if (offered) { await b.click(); await page.waitForTimeout(4000); after = await text(page.getByRole('dialog').last()).catch(() => ''); await sh(page, `${W}-bed-${mode}-freed`); await ax(page, W, `bed freed ${mode}`); } const taken2 = await inBed(); await x.free(); const types = ((await rest('GET', `encounter?patient=${p.uuid}&v=custom:(encounterType:(display))`)).body.results as any[]).map((e) => e.encounterType.display);
        return { ok: types.filter((t) => /discharge/i.test(t)).length === 1 && (/held|lost/.test(mode) ? !taken1 && !offered : how === 'stay' ? offered && /may still be marked taken/.test(body) && !taken2 : /bed/i.test(left)), detail: { body: body.slice(0, 260), left, taken1, offered, wrote: x.writes.slice(n0), writes: x.writes, after: after.slice(0, 200), taken2, types } };
      } finally { await s.ctx.close(); await voidPatient(api, p.uuid).catch(() => undefined); const still = (await beds()).filter((b) => b.patients?.some((x: any) => x.uuid === p.uuid)); for (const b of still) await rest('DELETE', `beds/${b.bedId}?patientUuid=${p.uuid}`); }
    });
    for (const [flow, login, want] of [['ward.transfer', DOC, /\/ward\//], ['ward.discharge', DOC, /\/patient\//], ['lab.start', 'lab_tech', /\/lab(\?|$)/], ['ward.admit', DOC, /\/(ward|patient)\//]] as const) await step((await signed(login)).page, W, `${flow}: left during the save, "Open" goes to the right place`, async () => {
      const s = await signed(login); const page = s.page; const p = keepPt(await restPatient(api, { visit: true, orders: flow === 'lab.start' })); const c = { page, api, P: p, Q: p, login, state: {} } as unknown as Ctx;
      try { if (/transfer|discharge/.test(flow)) { await tasks(c, 'ward.admit'); await page.waitForTimeout(3000); } await go(page, flow === 'lab.start' ? '/lab' : /admit/.test(flow) ? `/patient/${p.uuid}/summary` : `/ward/${w1}`); const run = tasks(c, flow).catch((e) => String(e)); const x = await net(page, /\/(encounter|fulfillerdetails)/, 'held'); await x.started; await page.waitForTimeout(400); await push(page, '/patients'); if (await page.getByRole('dialog').count()) await btn(page.getByRole('dialog').last(), 'Close').click().catch(() => undefined); await x.answered; await run; const o = page.getByRole('button', { name: /^Open: / }).or(page.getByRole('link', { name: /^Open: / })).first(); await o.waitFor({ timeout: 6000 }).catch(() => undefined); const label = await o.getAttribute('aria-label').catch(() => ''); await sh(page, `${W}-open-${flow}`); if (await vis(o)) await o.click(); await page.waitForTimeout(3000); await x.free(); const u = page.url().split('/spa')[1]; const t = await text(page.locator('body')); await sh(page, `${W}-opened-${flow}`); return { ok: Boolean(label?.includes(p.family)) && want.test(u) && t.includes(p.name), detail: { label, u: u.replace(p.uuid, 'P'), shows: t.includes(p.name) } }; } finally { await s.ctx.close(); await voidPatient(api, p.uuid).catch(() => undefined); }
    });
    { const s = await signed(DOC); const page = s.page; const L = /\/ws\/(?!rest\/v1\/(session|location|systemsetting|privilege|role|agenticmrs\/me))/; const ZERO = /\b0 (waiting|consults?|orders?|to cosign|new|patients?|of \d+ checked in)\b|\bwaiting 0\b|\bin consult 0\b|(waiting|cosign|consults?|requests?|results?)[^.\w]{1,3}0\b(?![:.]\d)/i;
      for (const mode of ['well', 'held', 'failing'] as const) for (const u of ['menu', '/home', '/tasks', '/cosign', '/consults', '/consults/mine', '/queue']) await step(page, W, `counts, lists ${mode}: ${u} shows ${mode === 'well' ? 'its numbers' : 'no 0 and no "none" for a list that did not load'}`, async () => { const held: Array<() => void> = []; if (mode !== 'well') await page.route(L, async (r) => { if (r.request().method() !== 'GET') return r.fallback(); if (mode === 'failing') return r.abort(); await new Promise<void>((z) => held.push(z)); return r.fallback().catch(() => undefined); }); await page.goto(`${SPA}${u === 'menu' ? '/more' : u}`, { waitUntil: 'commit' }); await page.locator('header').first().waitFor({ timeout: 30_000 }); await page.waitForTimeout(3500); if (u === 'menu') { await page.getByTestId('menu-button').click(); await page.waitForTimeout(900); } await page.waitForTimeout(2500); const t = u === 'menu' ? await text(page.getByRole('navigation', { name: 'Menu', exact: true })) : `${await text(page.locator('header').first())} ${await text(page.locator('main'))}`; await sh(page, `${W}-count-${u.replace(/\W+/g, '-')}-${mode}`); held.splice(0).forEach((z) => z()); await page.unroute(L).catch(() => undefined); const zero = ZERO.exec(t)?.[0]; const none = /No (orders|consults|requests)[^.]{0,40}(waiting|yet)[^.]*\.|Nothing (waiting|to do)[^.]*\./i.exec(t)?.[0]; return { ok: mode === 'well' ? true : !zero && !none, detail: { zero, none, t: t.slice(0, 420) } }; });
      await s.ctx.close(); }
    await sweep(api, 'V50 W'); await api.dispose();
  });

  test('X long names at 200%, dark landscape', async ({ browser }) => {
    test.skip(!on('X')); test.setTimeout(1_200_000);
    const W = 'V50-X'; const api = await adminApi(); const c = await ctxFor(browser, 'login-credentialer'); const n = await ctxFor(browser, null); await n.ctx.request.get(`${REST}/session`, { headers: { Authorization: basic(NUR, personaPassword()) } }); await n.ctx.request.post(`${REST}/session`, { data: { sessionLocation: '44c3efb0-2583-4c80-a79e-1f756a03c0a1' } }); const sa = await ctxFor(browser, 'login-super_admin');
    const L = await addRest('nurse', 'xlongfamilynamewithoutanybreak', 'Zzstaff'); const long = L.provider.display as string; const acc = await firstPassword(L); const lp = await ctxFor(browser, acc); await go(lp.page, '/messages', /Conversations/); await lp.page.waitForTimeout(5000); await lp.ctx.close();
    const title = (p: Page) => p.evaluate(() => { const out: any[] = []; document.querySelectorAll('header h1, header [data-title], [role="dialog"] h2, h1').forEach((h) => { const e = h as HTMLElement; const r = e.getBoundingClientRect(); if (!r.width) return; let cut = e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 3; const rg = document.createRange(); rg.selectNodeContents(e); const b = rg.getBoundingClientRect(); let q: HTMLElement | null = e; while (q && q !== document.body) { const s = getComputedStyle(q); const z = q.getBoundingClientRect(); if (/hidden|clip/.test(s.overflow + s.overflowX) && (b.right > z.right + 1 || b.bottom > z.bottom + 2 || b.left < z.left - 1)) cut = true; q = q.parentElement; } out.push({ t: e.innerText.slice(0, 60), cut, off: b.right > window.innerWidth + 1 || b.left < -1 }); }); return out; });
    const chat = async (p: Page) => { await go(p, '/messages', /Conversations/); await p.waitForTimeout(2500); await btn(p, /^(New message|Message a colleague)$/).click(); const d = p.getByRole('dialog').last(); await p.waitForTimeout(1200); await d.getByRole('textbox').or(d.getByRole('searchbox')).first().fill(long.split(' ').pop()!); await p.waitForTimeout(2500); await d.getByRole('button', { name: new RegExp(long) }).first().click(); await p.waitForTimeout(1500); };
    const SCR: Array<[string, Page, () => Promise<unknown>]> = [['staff page', c.page, () => go(c.page, `/settings/credentialing/${L.provider.uuid}`, /Licences/)], ['add licence for a long name', c.page, async () => { await go(c.page, `/settings/credentialing/${L.provider.uuid}`, /Licences/); await btn(c.page, 'Add to Licences').click(); }], ['conversation', n.page, () => chat(n.page)], ['patient summary', n.page, () => go(n.page, `/patient/${UF.OR.uuid}/summary`)], ['patient vitals', n.page, () => go(n.page, `/patient/${UF.OR.uuid}/vitals`)], ['order templates', sa.page, () => templates(sa.page)]];
    for (const land of [false, true]) for (const [name, p, open] of SCR) await step(p, W, `${name}, 200% text${land ? ', landscape' : ''}: the whole name can be read, nothing is wider than the screen`, async () => { await p.setViewportSize(land ? { width: VP[1], height: VP[0] } : { width: VP[0], height: VP[1] }); await open(); await p.waitForTimeout(800); await text200(p); await p.waitForTimeout(600); const t = await title(p); const over = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth); await sh(p, `${W}-${name.replace(/ /g, '-')}-200${land ? '-land' : ''}`); await ax(p, W, `${name} 200% ${land ? 'landscape' : 'portrait'}`); return { ok: over <= 1 && t.length > 0 && t.every((q) => !q.cut && !q.off), detail: { over, t } }; });
    // ordinary names too: is everything on the screen, also the Send button?
    const wide = (p: Page) => p.evaluate(() => [...document.querySelectorAll('main button, main p, main h2, main textarea, form button, form textarea, [role="dialog"] button')].filter((e) => { const b = e.getBoundingClientRect(); return b.width > 0 && getComputedStyle(e).visibility !== 'hidden' && !e.closest('[role="group"],[role="tablist"],[role="radiogroup"]') && (b.right > window.innerWidth + 1 || b.left < -1); }).map((e) => `${e.tagName} ${(e.getAttribute('aria-label') ?? (e as HTMLElement).innerText ?? '').slice(0, 40)} ${Math.round(e.getBoundingClientRect().right)}`));
    for (const big of [false, true]) for (const land of [false, true]) {
      const k = `${big ? '200' : '100'}${land ? '-land' : ''}`; const size = { width: VP[land ? 1 : 0], height: VP[land ? 0 : 1] };
      await step(n.page, W, `conversation with an ordinary name, ${k}: nothing runs off the screen, Send can be tapped`, async () => { const p = n.page; await p.setViewportSize(size); await go(p, '/messages', /Conversations/); await p.waitForTimeout(2500); await btn(p, /^(New message|Message a colleague)$/).click(); const d = p.getByRole('dialog').last(); await p.waitForTimeout(1500); await d.locator('button').filter({ hasText: /doctor|nurse/i }).filter({ hasNotText: /can.t be reached/i }).first().click(); await p.waitForTimeout(1500); if (big) await text200(p); await p.waitForTimeout(600); const off = await wide(p); await sh(p, `${W}-short-conversation-${k}`); const send = await p.getByRole('button', { name: /^Send/ }).last().boundingBox(); return { ok: !off.length && Boolean(send && send.x + send.width <= size.width + 1), detail: { off, send } }; });
      await step(c.page, W, `staff page with an ordinary name, ${k}: nothing runs off the screen`, async () => { const p = c.page; await p.setViewportSize(size); await go(p, `/settings/credentialing/${F.E.provider}`, /Licences/); await p.waitForTimeout(800); if (big) await text200(p); await p.waitForTimeout(600); const off = await wide(p); await sh(p, `${W}-short-staff-${k}`); return { ok: !off.length, detail: { off } }; });
    }
    for (const u of ['/home', '/patients', '/queue', '/tasks', '/more', '/messages', `/patient/${UF.OR.uuid}/summary`, `/patient/${UF.OR.uuid}/orders`, `/patient/${UF.AL.uuid}/medicines`]) await step(n.page, W, `landscape ${u.replace(/[0-9a-f-]{36}/, 'P')}: tab names readable at three scroll places`, async () => { await n.page.setViewportSize({ width: VP[1], height: VP[0] }); await go(n.page, u); const bad: any[] = []; const { default: AxeBuilder } = await import('@axe-core/playwright'); for (const y of [0, 180, 420]) { await n.page.evaluate((q) => { const e = document.scrollingElement!; e.scrollTop = q; document.querySelectorAll('main').forEach((m) => { (m as HTMLElement).scrollTop = q; }); }, y); await n.page.waitForTimeout(500); const r = await new AxeBuilder({ page: n.page }).withRules(['color-contrast']).analyze(); bad.push(...r.violations.flatMap((v) => v.nodes.map((q) => `${y}: ${q.target.join(' ')}`.slice(0, 140)))); await sh(n.page, `${W}-land-${u.replace(/[0-9a-f-]{36}/, 'P').replace(/\W+/g, '-')}-${y}`); } return { ok: !bad.length, detail: bad.slice(0, 6) }; });
    await c.ctx.close(); await n.ctx.close(); await sa.ctx.close(); await sweep(api, 'V50 X'); await api.dispose();
  });
//NEXT
});
