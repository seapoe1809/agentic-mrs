/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// Maintained spec (TASK-0068): was ui-tester-verify26b.spec.ts. Output: tests/e2e/artifacts/$E2E_RUN (default latest), see fixtures RUN_OUT.
// ui-tester VERIFY25 (bundle 13cb720079a1, narrow v5 roles): copy of the VERIFY24 file, output artifacts/ut-verify26.
// ui-tester VERIFY24 (bundle 520fbee8b1bd): copy of the VERIFY23 file, output artifacts/ut-verify24.
// ui-tester VERIFY23 (bundle 8c66a8652e95): copy of ui-tester-verify22b.spec.ts, output artifacts/ut-verify24.
/**
 * ui-tester, verification round 16 (bundle 611f6351e6a8 live 2026-12-18T04:26Z; boot files 04:02Z).
 *   @v16nav     BUG-0100 admit sheet + system Back (menu-opened, cold deep link, X then Back);
 *               BUG-0101 ward -> Discharge -> Discharge summary: X / scrim / drag / Escape / Back all ask, nested close order.
 *   @v16boot    BUG-0102 boot loader: shell script aborted once on a slow-3G cold ?open= load -> failure state + Try again;
 *               deep-link CLS; O3 top nav still on /spa/home (phone + desktop). (setup-boot2.spec.ts runs separately.)
 *   @v16retry   BUG-0103 read-back 401 (note, summary allergy), session ended on Today, Full system with an ended session;
 *               BUG-0104 care plan / start episode after their own lost-reply save; BUG-0099 register retry toast;
 *               VERIFY14 S4 copy (Add diagnoses, Stop medicine retry toast).
 *   @v16discard Discard prompt (X, scrim, drag-down, Escape, Back) on the TASK-0052 phase-2 sheets.
 * Techniques as VERIFY12/14: dropped replies (`route.fetch()` then `route.abort()`), cleared cookies, aborted shell script.
 * Generated "Ivo Zzve<base36><digit>" patients only (voided at the end); Synthea patients read only (writes aborted).
 * Results: artifacts/ut-verify16/results.jsonl, screens/<cfg>/.
 */
import * as fs from 'fs';
import * as path from 'path';
import { ARTIFACTS, RUN_OUT, AxeBuilder, BASE, adminApi, FHIR, LOCATION, REST, SPA, expect, signIn, test, type APIRequestContext, type BrowserContext, type Locator, type Page } from '../fixtures';
import { assertSynthetic } from '../data';

const OUT = RUN_OUT;
const PREFIX = 'Zzvi';
const SPA_PATH = '/openmrs/spa/agenticmrs';
const IDGEN_SOURCE = '8549f706-7e85-4c1d-9424-217d50a2988b';
const OPENMRS_ID = '05a29f94-c0ed-11e2-94be-8c13b969e334';
const FACILITY_VISIT = '7b0f5697-27e3-40c4-8bae-f4049abfb4ed';
const ORDER_ET = '39da3525-afe4-45ff-8977-c53b7b359158';
const CLINICIAN_ROLE = '240b26f9-dd88-4172-823d-4a8bfeb7841f';
const OUTPATIENT = '6f0c9a92-6f24-11e3-af88-005056821db0';
const WARD = '184ac7d9-225a-41f8-bac7-c87b1327e1b0';
const ALBENDAZOLE = { drug: '37302e59-9824-4ec3-a8f7-6b491a5ee183', concept: '70439AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' };
const CIEL = (n: number) => `${n}${'A'.repeat(36 - String(n).length)}`;
const SAVED_FIRST = 'Saved. It reached the server the first time.';
const NOT_SAVED = /(not saved|not signed|didn't start|not registered|wasn't moved|not uploaded|not booked|not admitted|not stopped)\b.*\b(try again|tap|kept)/i;
const CONFLICT = /could not confirm|was not sent again/i;
const SERVER_TEXT = /Duplicate entry|ConstraintViolation|Exception|hibernate|\bSQL\b|stack ?trace|\bat (org|java|sun)\.|already associated with the session|visitCannotOverlap|duplicateAllergen|queue\.entry\.error|error\.detail/i;
const ADMIN = { user: process.env.AGENTICMRS_USER ?? 'admin', pass: process.env.AGENTICMRS_PASSWORD ?? 'Admin123' };
const ENTRY = /\/openmrs\/spa\/openmrs\.[0-9a-f]{16}\.js$/;
const LIGHT = 'phone-390x844-light';
const DARK = 'phone-360x800-dark';

const RUN = process.env.V16_RUN ?? new Date().toISOString().slice(0, 19);
const record = (row: Record<string, unknown>) => {
  fs.mkdirSync(OUT, { recursive: true });
  fs.appendFileSync(path.join(OUT, 'results.jsonl'), JSON.stringify({ run: RUN, at: new Date().toISOString(), ...row }) + '\n');
  console.log(`UTV16 ${JSON.stringify(row).slice(0, 2000)}`);
};
const cfgOf = (info: { project: { name: string } }) => info.project.name.replace('phone-', '');
async function shot(page: Page, cfg: string, name: string, cdp = false) {
  const file = path.join(OUT, 'screens', cfg, `${name}.png`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (cdp) {
    const s = await page.context().newCDPSession(page);
    fs.writeFileSync(file, Buffer.from((await s.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
    await s.detach().catch(() => undefined);
  } else await page.screenshot({ path: file }).catch(() => undefined);
  return path.relative(path.join(__dirname, '..', '..', '..'), file);
}
async function axe(page: Page) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  return r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}(${v.impact}) x${v.nodes.length}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 2).join(' | ')}`);
}
async function j(api: APIRequestContext, u: string) {
  const r = await api.get(u);
  const t = await r.text();
  try {
    return JSON.parse(t);
  } catch {
    return {};
  }
}

// ---------------- navigation helpers (VERIFY12) ----------------
async function newCtx(browser: any, info: any, o: { allowWritesFor?: string } = {}) {
  const vp = info.project.use.viewport;
  const theme = (info.project.metadata?.theme as string) === 'dark' ? 'dark' : 'light';
  const ctx: BrowserContext = await browser.newContext({ viewport: vp, isMobile: true, hasTouch: true, deviceScaleFactor: 2, serviceWorkers: 'block', ignoreHTTPSErrors: true, baseURL: `${BASE}/`, colorScheme: theme });
  await ctx.addInitScript((th) => {
    try {
      window.localStorage.setItem('agenticmrs.theme', th);
    } catch {
      /* none */
    }
  }, theme);
  await signIn(ctx, 'admin');
  const page = await ctx.newPage();
  const writes: Array<string> = [];
  await page.route('**/ws/**', (r) => {
    const u = r.request().url();
    const read = r.request().method() === 'GET' || /\/session(\?|$)|appointments\/search|conceptreferences/.test(u);
    if (read) return r.fallback();
    const body = r.request().postData() ?? '';
    if (o.allowWritesFor && (u.includes(o.allowWritesFor) || body.includes(o.allowWritesFor))) {
      writes.push(`ALLOWED ${r.request().method()} ${u.replace(/^.*\/ws\//, '')}`);
      return r.fallback();
    }
    writes.push(`${r.request().method()} ${u.replace(/^.*\/ws\//, '')}`);
    return r.abort();
  });
  return { ctx, page, writes, theme };
}
const spaNav = async (page: Page, p: string) =>
  page.evaluate((u) => {
    const idx = ((window.history.state as { idx?: number } | null)?.idx ?? 0) + 1;
    window.history.pushState({ usr: null, key: Math.random().toString(36).slice(2, 10), idx }, '', u);
    window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
  }, `${SPA_PATH}${p}`);
const where = (page: Page) => page.url().replace(/^.*\/spa\/agenticmrs/, '').replace(/^data:.*/, 'LEFT(data:)').replace(/^about:blank$/, 'LEFT(blank)').replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, 'P');
async function back(page: Page) {
  await page.goBack({ timeout: 5000, waitUntil: 'commit' }).catch(() => undefined);
  await page.waitForTimeout(1500);
}
async function stripReady(page: Page, timeout = 60_000) {
  await page.waitForFunction(() => {
    const s = document.querySelector('section[aria-labelledby="amrs-safety-heading"]');
    return Boolean(s && !s.querySelector('[data-testid="section-skeleton"]'));
  }, null, { timeout, polling: 100 });
}
const visibleDialogs = (page: Page) =>
  page
    .evaluate(() =>
      [...document.querySelectorAll('[role="dialog"]')]
        .filter((d) => (d as HTMLElement).getBoundingClientRect().height > 0)
        .map((d) => (document.getElementById(d.getAttribute('aria-labelledby') ?? '')?.textContent ?? d.getAttribute('aria-label') ?? '').trim()),
    )
    .catch(() => [] as Array<string>);
const hs = (page: Page) => page.evaluate(() => ({ len: history.length, idx: (history.state as any)?.idx ?? null })).catch(() => ({ len: null, idx: null }));

// ---------------- every text the DOM ever showed (toasts vanish) ----------------
async function watchTexts(page: Page) {
  await page.addInitScript(() => {
    const w = window as any;
    w.__amrsTexts = new Set<string>();
    const add = (n: Node | null) => {
      const t = (n as HTMLElement | null)?.textContent ?? (n?.nodeValue ?? '');
      if (t && t.trim()) w.__amrsTexts.add(t.trim().slice(0, 600));
    };
    const start = () => {
      new MutationObserver((ms) => {
        for (const m of ms) {
          if (m.type === 'characterData') add(m.target);
          m.addedNodes.forEach((n) => add(n));
        }
      }).observe(document.documentElement, { subtree: true, childList: true, characterData: true });
    };
    if (document.documentElement) start();
    else document.addEventListener('DOMContentLoaded', start);
  });
}
async function seenTexts(page: Page): Promise<Array<string>> {
  const texts: Array<string> = await page.evaluate(() => [...((window as any).__amrsTexts ?? [])]).catch(() => []);
  const now = await page.locator('body').innerText().catch(() => '');
  return [...texts, now];
}
async function serverTextSeen(page: Page): Promise<Array<string>> {
  return (await seenTexts(page)).filter((t) => SERVER_TEXT.test(t)).map((t) => t.replace(/\s+/g, ' ').slice(0, 200));
}
async function conflictTextSeen(page: Page): Promise<Array<string>> {
  return (await seenTexts(page)).filter((t) => CONFLICT.test(t) && t.length < 400).map((t) => t.replace(/\s+/g, ' ').slice(0, 200));
}

// ---------------- lost reply harness (VERIFY14) ----------------
type Mode = 'drop' | '401' | '500' | 'pass';
interface PostRec {
  url: string;
  raw: string;
  body: any;
  status: number | null;
  reply: string;
  lost: boolean;
  uuids: Array<string>;
}
interface Lost {
  posts: Array<PostRec>;
  verifies: Array<{ url: string; method: string; status: number | string; body: string }>;
  others: Array<string>;
  uuid: () => string;
  stop: () => Promise<void>;
}
function uuidKeys(raw: string): Array<string> {
  return [...raw.matchAll(/"uuid"\s*:\s*"([0-9a-fA-F-]{36})"/g)].map((m) => m[1]);
}
async function arm(page: Page, post: RegExp, opts: { mode?: Mode; verify?: (url: string, method: string) => boolean } = {}): Promise<Lost> {
  const mode = opts.mode ?? 'drop';
  const posts: Array<PostRec> = [];
  const verifies: Lost['verifies'] = [];
  const others: Array<string> = [];
  let uuid = '';
  let hit = 0;
  const isVerify = (url: string, method: string) => (opts.verify ? opts.verify(url, method) : method === 'GET' && Boolean(uuid) && url.includes(uuid));
  const handler = async (route: any) => {
    const req = route.request();
    const url: string = req.url();
    const method: string = req.method();
    if (method === 'POST' && post.test(url.split('?')[0])) {
      const raw = req.postDataBuffer()?.toString('utf8') ?? '';
      let body: any = null;
      try {
        body = JSON.parse(raw);
      } catch {
        body = null;
      }
      if (!uuid) uuid = body?.uuid ?? uuidKeys(raw)[0] ?? '';
      const first = posts.length === 0;
      let r;
      try {
        r = await route.fetch();
      } catch (e) {
        posts.push({ url: url.replace(BASE, ''), raw: raw.slice(0, 3000), body, status: null, reply: String(e).slice(0, 200), lost: first, uuids: uuidKeys(raw) });
        return route.abort('failed');
      }
      posts.push({ url: url.replace(BASE, ''), raw: raw.slice(0, 3000), body, status: r.status(), reply: (await r.text()).slice(0, 300), lost: first, uuids: uuidKeys(raw) });
      if (first) {
        if (mode === '401') await page.context().clearCookies();
        return route.abort('failed');
      }
      return route.fulfill({ response: r });
    }
    if (posts.length && isVerify(url, method)) {
      if (hit === 0 && (mode === 'drop' || mode === '500')) {
        hit++;
        verifies.push({ url: url.replace(BASE, ''), method, status: mode === 'drop' ? 'dropped' : 'injected 500', body: '' });
        if (mode === 'drop') return route.abort('failed');
        return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { message: 'x' } }) });
      }
      hit++;
      const r = await route.fetch();
      verifies.push({ url: url.replace(BASE, ''), method, status: r.status(), body: (await r.text()).slice(0, 300) });
      return route.fulfill({ response: r });
    }
    if (posts.length && method !== 'GET') others.push(`${method} ${url.replace(BASE, '').split('?')[0]}`);
    return route.fallback();
  };
  await page.route('**/ws/**', handler);
  return { posts, verifies, others, uuid: () => uuid, stop: () => page.unroute('**/ws/**', handler) };
}
const sameUuids = (l: Lost) => l.posts.length >= 2 && l.posts.every((p) => JSON.stringify([...p.uuids].sort()) === JSON.stringify([...l.posts[0].uuids].sort())) && l.posts[0].uuids.length > 0;
const postsLine = (l: Lost) => l.posts.map((x) => `${x.status}${x.lost ? ' (reply lost)' : ''}${x.lost ? '' : ' ' + x.reply.slice(0, 70).replace(/\s+/g, ' ')}`);

// ---------------- generated patients (REST setup) + cleanup ----------------
interface Pt {
  uuid: string;
  name: string;
  family: string;
  visit?: string;
}
let seq = 0;
const toClean = new Set<string>();
async function restPatient(api: APIRequestContext, o: { visit?: boolean; drug?: boolean } = {}): Promise<Pt> {
  const family = `${PREFIX}${Date.now().toString(36)}${seq++ % 10}6`;
  const name = `Ivo ${family}`;
  assertSynthetic({ name });
  const oid = (await (await api.post(`${REST}/idgen/identifiersource/${IDGEN_SOURCE}/identifier`, { data: {} })).json()).identifier;
  const pr = await api.post(`${REST}/patient`, {
    data: {
      person: { names: [{ givenName: 'Ivo', familyName: family }], gender: 'M', birthdate: '1981-05-04' },
      identifiers: [{ identifier: oid, identifierType: OPENMRS_ID, location: LOCATION, preferred: true }],
    },
  });
  expect(pr.ok(), `patient ${pr.status()}`).toBeTruthy();
  const uuid = (await pr.json()).uuid as string;
  toClean.add(uuid);
  let visit: string | undefined;
  if (o.visit || o.drug) {
    const v = await api.post(`${REST}/visit`, { data: { patient: uuid, visitType: FACILITY_VISIT, location: LOCATION, startDatetime: new Date(Date.now() - 120_000).toISOString().replace('Z', '+0000') } });
    expect(v.ok(), `visit ${v.status()}`).toBeTruthy();
    visit = (await v.json()).uuid;
  }
  if (o.drug) {
    const session = await j(api, `${REST}/session?v=custom:(user:(uuid))`);
    const provider = (await j(api, `${REST}/provider?user=${session.user.uuid}&v=custom:(uuid)`)).results[0].uuid;
    const freq = (await j(api, `${REST}/orderfrequency?v=custom:(uuid,display)`)).results.find((f: any) => f.display === 'Once daily').uuid;
    const orders = [
      {
        type: 'drugorder', patient: uuid, careSetting: OUTPATIENT, orderer: provider, ...ALBENDAZOLE, dosingType: 'org.openmrs.SimpleDosingInstructions', dose: 1, doseUnits: CIEL(161553), route: CIEL(160240), frequency: freq,
        duration: 3, durationUnits: CIEL(1072), quantity: 3, quantityUnits: CIEL(1513), numRefills: 0, asNeeded: false, dosingInstructions: 'Synthetic e2e order',
      },
    ];
    const e = await api.post(`${REST}/encounter`, { data: { patient: uuid, encounterType: ORDER_ET, location: LOCATION, visit, encounterProviders: [{ provider, encounterRole: CLINICIAN_ROLE }], orders } });
    expect(e.ok(), `order encounter ${e.status()}`).toBeTruthy();
  }
  return { uuid, name, family, visit };
}

async function voidPatient(api: APIRequestContext, uuid: string): Promise<Array<string>> {
  const done: Array<string> = [];
  const p = await j(api, `${REST}/patient/${uuid}?v=custom:(person:(display))`);
  const disp: string = p?.person?.display ?? '';
  if (!/\d/.test(disp) || !disp.includes(PREFIX)) return [`refused: "${disp}" is not a ${PREFIX} test patient`];
  for (const e of (await j(api, `${REST}/queue-entry?isEnded=false&patient=${uuid}&v=custom:(uuid)`)).results ?? []) {
    done.push(`end queue ${(await api.post(`${REST}/queue-entry/${e.uuid}`, { data: { endedAt: new Date().toISOString() } })).status()}`);
  }
  for (const a of (await j(api, `${REST}/attachment?patient=${uuid}&includeEncounterless=true&v=custom:(uuid)`)).results ?? []) {
    done.push(`delete attachment ${(await api.delete(`${REST}/attachment/${a.uuid}`)).status()}`);
  }
  for (const a of (await j(api, `${REST}/patient/${uuid}/allergy?v=custom:(uuid)`)).results ?? []) {
    done.push(`void allergy ${(await api.delete(`${REST}/patient/${uuid}/allergy/${a.uuid}`)).status()}`);
  }
  for (const c of (await j(api, `${REST}/condition?patientUuid=${uuid}&includeInactive=true&v=custom:(uuid)`)).results ?? []) {
    done.push(`void condition ${(await api.delete(`${REST}/condition/${c.uuid}`)).status()}`);
  }
  for (const pe of (await j(api, `${REST}/programenrollment?patient=${uuid}&v=custom:(uuid)`)).results ?? []) {
    done.push(`void enrolment ${(await api.delete(`${REST}/programenrollment/${pe.uuid}`)).status()}`);
  }
  for (const m of (await j(api, `${REST}/agenticmrs/medreview?patient=${uuid}&limit=50`)).results ?? []) {
    done.push(`void medreview ${(await api.delete(`${REST}/agenticmrs/medreview/${m.uuid}`)).status()}`);
  }
  for (const r of (await j(api, `${REST}/relationship?person=${uuid}&v=custom:(uuid)`)).results ?? []) {
    done.push(`void relationship ${(await api.delete(`${REST}/relationship/${r.uuid}`)).status()}`);
  }
  const fhirImm = await j(api, `${FHIR}/Immunization?patient=${uuid}&_count=50`);
  for (const e of fhirImm.entry ?? []) done.push(`delete immunization ${(await api.delete(`${FHIR}/Immunization/${e.resource.id}`)).status()}`);
  for (const o of (await j(api, `${REST}/obs?patient=${uuid}&v=custom:(uuid,voided)&limit=100`)).results ?? []) {
    if (!o.voided) done.push(`void obs ${(await api.delete(`${REST}/obs/${o.uuid}`)).status()}`);
  }
  for (const o of (await j(api, `${REST}/order?patient=${uuid}&v=custom:(uuid,voided)`)).results ?? []) {
    if (!o.voided) done.push(`void order ${(await api.delete(`${REST}/order/${o.uuid}`)).status()}`);
  }
  const visits = (await j(api, `${REST}/visit?patient=${uuid}&includeInactive=true&v=custom:(uuid,stopDatetime,encounters:(uuid))`)).results ?? [];
  for (const v of visits) {
    for (const e of v.encounters ?? []) done.push(`void encounter ${(await api.delete(`${REST}/encounter/${e.uuid}`)).status()}`);
    if (!v.stopDatetime) done.push(`end visit ${(await api.post(`${REST}/visit/${v.uuid}`, { data: { stopDatetime: new Date().toISOString().replace('Z', '+0000') } })).status()}`);
    done.push(`void visit ${(await api.delete(`${REST}/visit/${v.uuid}`)).status()}`);
  }
  for (const e of (await j(api, `${REST}/encounter?patient=${uuid}&v=custom:(uuid)`)).results ?? []) done.push(`void encounter ${(await api.delete(`${REST}/encounter/${e.uuid}`)).status()}`);
  done.push(`void patient ${(await api.delete(`${REST}/patient/${uuid}`)).status()}`);
  const tally: Record<string, number> = {};
  done.forEach((d) => (tally[d] = (tally[d] ?? 0) + 1));
  return Object.entries(tally).map(([k, n]) => `${k} x${n}`);
}
async function cleanAll(api: APIRequestContext) {
  for (const u of [...toClean]) {
    record({ kind: 'cleanup', patient: u, done: await voidPatient(api, u) });
    toClean.delete(u);
  }
}
async function waitText(page: Page, text: string | RegExp, timeout = 25_000) {
  await expect(page.getByText(text, typeof text === 'string' ? { exact: true } : undefined).first()).toBeVisible({ timeout });
}
async function notSavedShown(page: Page, scope?: Locator, timeout = 25_000): Promise<string> {
  const loc = (scope ?? page.locator('body')).getByText(NOT_SAVED).first();
  await expect(loc).toBeVisible({ timeout });
  return (await loc.innerText()).replace(/\s+/g, ' ');
}

// =================================================================================================== @v16nav
test.describe('verify16 BUG-0100 / BUG-0101 navigation @v16nav', () => {
  test.beforeEach(async ({}, info) => {
    test.skip(![LIGHT, DARK].includes(info.project.name), '390x844 light + 360x800 dark');
  });
  test.afterAll(async () => {
    const api = await adminApi();
    await cleanAll(api);
    await api.dispose();
  });

  test('BUG-0100 admit sheet + system Back: menu-opened, X then Back, cold deep link', async ({ browser, api }, info) => {
    test.setTimeout(900_000);
    const cfg = cfgOf(info);
    const chk = (ok: boolean, what: string) => expect.soft(ok, `${cfg}: ${what}`).toBe(true);
    const pt = await restPatient(api, { visit: true });
    const openMenuAdmit = async (page: Page) => {
      await page.getByTestId('menu-button').click();
      const menu = page.getByRole('navigation', { name: 'Menu' });
      await menu.getByRole('link', { name: /^Admit/ }).or(menu.getByRole('button', { name: /^Admit/ })).first().click({ timeout: 10_000 });
      await page.getByRole('dialog', { name: 'Admit to ward' }).waitFor({ timeout: 30_000 });
      await page.waitForTimeout(1500);
    };
    // A: menu-opened, Back x up to 4 (history per step)
    for (const how of ['menu-back', 'menu-x-back'] as const) {
      const { ctx, page, writes } = await newCtx(browser, info);
      try {
        await page.goto(`${SPA_PATH}/patients`, { timeout: 120_000 });
        await page.locator('main').first().waitFor({ timeout: 60_000 });
        await page.waitForTimeout(1000);
        await spaNav(page, `/patient/${pt.uuid}/summary`);
        await stripReady(page);
        await page.waitForTimeout(1500);
        await openMenuAdmit(page);
        const s = await shot(page, cfg, `B100-${how}-open`);
        const steps: Array<Record<string, unknown>> = [{ at: 'open', url: where(page), dialogs: await visibleDialogs(page), ...(await hs(page)) }];
        if (how === 'menu-x-back') {
          await page.getByRole('dialog', { name: 'Admit to ward' }).getByRole('button', { name: 'Close' }).first().click();
          await page.waitForTimeout(1500);
          steps.push({ at: 'X', url: where(page), dialogs: await visibleDialogs(page), ...(await hs(page)) });
        }
        for (let i = 0; i < 4; i++) {
          await back(page);
          steps.push({ at: `back${i + 1}`, url: where(page), dialogs: await visibleDialogs(page), ...(await hs(page)) });
          if (/^LEFT|\/patients$/.test(String(steps[steps.length - 1].url))) break;
        }
        const row = { kind: 'v16-b100', how, cfg, steps, writes, shot: s };
        record(row);
        const st = (k: string) => steps.find((x) => x.at === k) as any;
        chk(st('open').dialogs.includes('Admit to ward'), `${how}: sheet open`);
        if (how === 'menu-back') {
          chk(st('back1')?.url === '/patient/P/summary' && st('back1')?.dialogs.length === 0, `${how}: Back 1 closes the sheet, URL summary ${JSON.stringify(st('back1'))}`);
          chk(st('back2')?.url === '/patients', `${how}: Back 2 -> patient list ${JSON.stringify(st('back2'))}`);
        } else {
          chk(st('X')?.url === '/patient/P/summary' && st('X')?.dialogs.length === 0, `${how}: X closes, URL summary ${JSON.stringify(st('X'))}`);
          chk(st('back1')?.url === '/patients', `${how}: then one Back -> patient list ${JSON.stringify(st('back1'))}`);
        }
        chk(writes.length === 0, `${how}: no writes ${JSON.stringify(writes)}`);
      } finally {
        await ctx.close();
      }
    }
    // B: cold deep link
    {
      const { ctx, page, writes } = await newCtx(browser, info);
      try {
        await page.goto('data:text/html,<p>before</p>');
        await page.goto(`${SPA_PATH}/patient/${pt.uuid}/summary?open=admit`, { timeout: 120_000 });
        const dlg = page.getByRole('dialog', { name: 'Admit to ward' });
        const shown = await dlg.waitFor({ timeout: 90_000 }).then(() => true).catch(() => false);
        await page.waitForTimeout(3000);
        await dlg.getByRole('heading').first().click().catch(() => undefined);
        const steps: Array<Record<string, unknown>> = [{ at: 'open', url: where(page), dialogs: await visibleDialogs(page), ...(await hs(page)) }];
        for (let i = 0; i < 4; i++) {
          await back(page);
          steps.push({ at: `back${i + 1}`, url: where(page), dialogs: await visibleDialogs(page), ...(await hs(page)) });
          if (/^LEFT/.test(String(steps[steps.length - 1].url))) break;
        }
        const row = { kind: 'v16-b100', how: 'cold-deeplink', cfg, shown, steps, writes };
        record(row);
        const st = (k: string) => steps.find((x) => x.at === k) as any;
        chk(shown, 'deeplink: admit sheet shown');
        chk(st('back1')?.url === '/patient/P/summary' && st('back1')?.dialogs.length === 0, `deeplink: Back 1 -> summary, sheet closed ${JSON.stringify(st('back1'))}`);
        chk(st('back2')?.url === '/patients', `deeplink: Back 2 -> patient list ${JSON.stringify(st('back2'))}`);
        chk(/^LEFT/.test(String(st('back3')?.url)), `deeplink: Back 3 leaves the app ${JSON.stringify(st('back3'))}`);
        chk(writes.length === 0, 'deeplink: no writes');
      } finally {
        await ctx.close();
      }
    }
  });

  test('BUG-0101 ward -> Discharge -> Discharge summary: every close asks; Discard closes only the summary; reopen clean', async ({ browser }, info) => {
    test.setTimeout(900_000);
    const cfg = cfgOf(info);
    const chk = (ok: boolean, what: string) => expect.soft(ok, `${cfg}: ${what}`).toBe(true);
    const TEXT = `Zzve verify16 course ${Date.now()}: admitted for observation, improved, synthetic test text.`;
    const { ctx, page, writes } = await newCtx(browser, info);
    try {
      await page.goto(`${SPA_PATH}/ward`, { timeout: 120_000 });
      await page.locator('main').first().waitFor({ timeout: 60_000 });
      await page.waitForTimeout(1000);
      await spaNav(page, `/ward/${WARD}`);
      const dlg = page.getByRole('dialog', { name: 'Discharge summary' });
      const course = dlg.getByRole('textbox', { name: /Course in hospital/ });
      const prompt = page.getByRole('dialog', { name: 'Discard the hospital course?' });
      const patientBtn = page.locator('main button').filter({ hasText: /Test Scenario-Ward(?!Transfer)/ }).first();
      const openWard = async () => {
        if (!(await page.getByTestId('discharge-summary-open').isVisible().catch(() => false))) {
          if (!/\/ward\/[0-9a-f-]{36}$/.test(page.url())) await spaNav(page, `/ward/${WARD}`);
          await patientBtn.click({ timeout: 30_000 });
          await page.getByRole('button', { name: 'Discharge', exact: true }).click({ timeout: 20_000 });
        }
        await page.getByTestId('discharge-summary-open').click({ timeout: 20_000 });
        await expect(dlg).toBeVisible({ timeout: 30_000 });
      };
      await openWard();
      const urlBefore = where(page);
      const res: Record<string, unknown> = {};
      const reopened: Array<string> = [];
      const closers: Array<[string, () => Promise<unknown>]> = [
        ['X', () => dlg.getByRole('button', { name: 'Close' }).first().click()],
        [
          'scrim',
          async () => {
            const b = (await dlg.boundingBox())!;
            await page.mouse.click(b.x + b.width / 2, Math.max(1, b.y / 2));
          },
        ],
        [
          'drag',
          async () => {
            const h = await dlg.locator('[class*="sheetHandle"]').first().boundingBox();
            const b = h ?? (await dlg.getByRole('heading').first().boundingBox())!;
            const x = b.x + b.width / 2;
            const y = b.y + b.height / 2;
            await page.mouse.move(x, y);
            await page.mouse.down();
            for (let i = 1; i <= 12; i++) await page.mouse.move(x, y + i * 40);
            await page.mouse.up();
          },
        ],
        [
          'Escape',
          async () => {
            await course.focus();
            await page.keyboard.press('Escape');
          },
        ],
        ['Back', () => back(page)],
      ];
      await expect(course).toBeVisible({ timeout: 30_000 });
      await course.fill(TEXT);
      for (const [k, fn] of closers) {
        if (!(await dlg.isVisible().catch(() => false)) || (await course.inputValue().catch(() => '')) !== TEXT) {
          reopened.push(k);
          if (!(await dlg.isVisible().catch(() => false))) await openWard();
          await expect(course).toBeVisible({ timeout: 30_000 });
          await course.fill(TEXT);
        }
        await fn();
        await page.waitForTimeout(800);
        const asked = await prompt.isVisible().catch(() => false);
        const dialogsAsked = await visibleDialogs(page);
        const urlAsked = where(page);
        const idxAsked = await hs(page);
        let onPrompt: unknown = null;
        if (asked && k === 'Escape') {
          await page.keyboard.press('Escape');
          await page.waitForTimeout(600);
          onPrompt = { prompt: await prompt.isVisible().catch(() => false), sheet: await dlg.isVisible().catch(() => false), text: (await course.inputValue().catch(() => '<gone>')) === TEXT, dialogs: await visibleDialogs(page) };
        }
        if (asked && k === 'Back') {
          await back(page);
          onPrompt = { prompt: await prompt.isVisible().catch(() => false), sheet: await dlg.isVisible().catch(() => false), text: (await course.inputValue().catch(() => '<gone>')) === TEXT, url: where(page), dialogs: await visibleDialogs(page) };
        }
        if (await prompt.isVisible().catch(() => false)) await prompt.getByRole('button', { name: 'Keep editing' }).click();
        await page.waitForTimeout(400);
        const kept = (await course.inputValue().catch(() => '<gone>')) === TEXT;
        res[k] = { asked, dialogsAsked, urlAsked, idxAsked, kept, sheet: await dlg.isVisible().catch(() => false), onPrompt, others: await visibleDialogs(page) };
        if (asked) await shot(page, cfg, `B101-${k}-asked`);
        chk(asked && kept, `ward ${k}: asks, Keep editing keeps the text ${JSON.stringify(res[k])}`);
        if (k === 'Escape') chk((onPrompt as any)?.prompt === false && (onPrompt as any)?.sheet === true && (onPrompt as any)?.text === true, `Escape on the prompt = Keep editing ${JSON.stringify(onPrompt)}`);
        if (k === 'Back') chk((onPrompt as any)?.prompt === false && (onPrompt as any)?.sheet === true && (onPrompt as any)?.text === true, `Back on the prompt = Keep editing ${JSON.stringify(onPrompt)}`);
        if (k === 'Back') chk(urlAsked === urlBefore, `Back asks with the URL kept ${urlAsked} vs ${urlBefore}`);
      }
      // Back -> prompt -> Discard: only the summary closes; next Back closes the ward sheet; next Back leaves the ward
      await back(page);
      const askedFinal = await prompt.isVisible().catch(() => false);
      if (askedFinal) await prompt.getByRole('button', { name: 'Discard', exact: true }).click();
      await page.waitForTimeout(1500);
      const afterDiscard = { url: where(page), dialogs: await visibleDialogs(page) };
      await back(page);
      const afterBack2 = { url: where(page), dialogs: await visibleDialogs(page) };
      // reopen the patient: no discharge summary on top by itself
      await patientBtn.click({ timeout: 30_000 }).catch(() => undefined);
      await page.waitForTimeout(1500);
      const reopen = { url: where(page), dialogs: await visibleDialogs(page) };
      await shot(page, cfg, 'B101-reopen');
      await page.getByRole('dialog').first().getByRole('button', { name: 'Close' }).first().click().catch(() => undefined);
      await page.waitForTimeout(1000);
      await back(page);
      const afterBack3 = { url: where(page), dialogs: await visibleDialogs(page) };
      const row = { kind: 'v16-b101', cfg, urlBefore, res, reopened, askedFinal, afterDiscard, afterBack2, reopen, afterBack3, writes };
      record(row);
      chk(askedFinal && afterDiscard.dialogs.length === 1 && !afterDiscard.dialogs.includes('Discharge summary') && afterDiscard.url === urlBefore, `Discard closes only the summary ${JSON.stringify(afterDiscard)}`);
      chk(afterBack2.dialogs.length === 0 && afterBack2.url === urlBefore, `next Back closes the ward sheet ${JSON.stringify(afterBack2)}`);
      chk(!reopen.dialogs.includes('Discharge summary'), `reopen: no summary on top ${JSON.stringify(reopen)}`);
      chk(writes.length === 0, `no writes ${JSON.stringify(writes)}`);
    } finally {
      await ctx.close();
    }
  });
});

// =================================================================================================== @v16boot
const WATCH = () => {
  const w = window as any;
  w.__b = { seq: [], ls: [], failedAt: null, goneAt: null };
  const now = () => Math.round(performance.now());
  new PerformanceObserver((l) => {
    for (const e of l.getEntries() as any[])
      w.__b.ls.push({
        t: Math.round(e.startTime),
        v: Number(e.value.toFixed(5)),
        input: e.hadRecentInput,
        src: (e.sources ?? []).map((s: any) => {
          const n = s.node as Element | null;
          const id = n ? `${n.nodeName}${n.id ? '#' + n.id : ''}.${String((n as any).className ?? '').slice(0, 40)}` : '?';
          return `${id} y ${Math.round(s.previousRect.y)}->${Math.round(s.currentRect.y)} h ${Math.round(s.previousRect.height)}->${Math.round(s.currentRect.height)}`;
        }),
      });
  }).observe({ type: 'layout-shift', buffered: true });
  let last = '';
  setInterval(() => {
    const b = document.getElementById('amrs-boot');
    const st = !b ? 'gone' : b.classList.contains('amrs-boot-failed') ? 'failed' : b.classList.contains('amrs-boot-leave') ? 'leaving' : 'opening';
    if (st !== last) {
      w.__b.seq.push(`${now()}:${st}`);
      if (st === 'failed' && w.__b.failedAt === null) w.__b.failedAt = now();
      if (st === 'gone' && w.__b.goneAt === null) w.__b.goneAt = now();
      last = st;
    }
  }, 50);
};
async function slow3g(ctx: BrowserContext, page: Page) {
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 2000, downloadThroughput: (400 * 1024) / 8, uploadThroughput: (400 * 1024) / 8 });
  return cdp;
}
const chartUp = (page: Page, timeout: number) =>
  page.waitForFunction(() => !document.getElementById('amrs-boot') && Boolean(document.querySelector('section[aria-labelledby="amrs-safety-heading"]')), null, { timeout, polling: 250 }).then(() => true).catch(() => false);

test.describe('verify16 BUG-0102 boot loader @v16boot', () => {
  test.beforeEach(async ({}, info) => {
    test.skip(![LIGHT, DARK].includes(info.project.name), '390x844 light + 360x800 dark');
  });

  test('stuck probe (VERIFY12 @v12stuck, entry aborted once) on ?open= links: failure state, Try again -> chart', async ({ browser }, info) => {
    test.setTimeout(1_200_000);
    const cfg = cfgOf(info);
    for (const o of ['visit-summary', 'none']) {
      const { ctx, page, writes } = await newCtx(browser, info);
      try {
        await page.addInitScript(`(${WATCH.toString()})()`);
        await slow3g(ctx, page);
        let done = false;
        await page.route(ENTRY, (rt) => {
          if (done) return rt.fallback();
          done = true;
          return rt.abort('internetdisconnected');
        });
        const errs: Array<string> = [];
        page.on('pageerror', (e) => errs.push(e.message.slice(0, 160)));
        const t0 = Date.now();
        await page.goto(`${SPA_PATH}/patient/04719978-b3c0-4520-ace1-7976fb167e42/summary${o === 'none' ? '' : `?open=${o}`}`, { waitUntil: 'commit', timeout: 120_000 });
        const failed = await page.locator('#amrs-boot.amrs-boot-failed').waitFor({ timeout: 150_000 }).then(() => true).catch(() => false);
        const failMs = Date.now() - t0;
        const st = await page.evaluate(() => {
          const b = document.getElementById('amrs-boot');
          if (!b) return null;
          const alert = b.querySelector('[role="alert"]') as HTMLElement | null;
          const btn = b.querySelector('button') as HTMLButtonElement | null;
          const r = btn?.getBoundingClientRect();
          return { role: b.getAttribute('role'), live: b.getAttribute('aria-live'), alert: alert?.innerText.replace(/\s+/g, ' ').trim() ?? null, btn: btn ? { text: btn.innerText.trim(), w: Math.round(r!.width), h: Math.round(r!.height) } : null };
        });
        const s = await shot(page, cfg, `B102-stuck-${o}`, true);
        await page.keyboard.press('Tab');
        const focused = await page.evaluate(() => (document.activeElement as HTMLElement | null)?.innerText?.trim() ?? null);
        let recovered = false;
        let opened: Array<string> = [];
        if (failed) {
          await page.locator('#amrs-boot button').first().click();
          recovered = await chartUp(page, 180_000);
          await page.waitForTimeout(2500);
          opened = await visibleDialogs(page);
        }
        const row = { kind: 'v16-b102-stuck', open: o, cfg, failed, failMs, state: st, tabFocus: focused, recovered, dialogsAfter: opened, errs: errs.slice(0, 4), writes, shot: s };
        record(row);
        expect.soft(failed, `${o}: failure state, not a stuck loader`).toBe(true);
        expect.soft(st?.alert ?? '', `${o}: alert text`).toMatch(/Couldn.t open\. Check your connection\./);
        expect.soft((st?.btn?.h ?? 0) >= 48, `${o}: Try again >= 48 px`).toBe(true);
        expect.soft(focused, `${o}: Tab -> Try again`).toBe('Try again');
        expect.soft(recovered, `${o}: Try again opens the chart`).toBe(true);
        if (o === 'visit-summary') expect.soft(opened.includes('Visit summary'), `${o}: the ?open= sheet opens after Try again ${JSON.stringify(opened)}`).toBe(true);
      } finally {
        await ctx.close();
      }
    }
  });

  test('deep-link CLS (?open=visit-summary, slow 3G cold): no DIV 60->0 at loader removal, CLS <= 0.01', async ({ browser }, info) => {
    test.setTimeout(600_000);
    const cfg = cfgOf(info);
    const { ctx, page } = await newCtx(browser, info);
    try {
      await page.addInitScript(`(${WATCH.toString()})()`);
      await slow3g(ctx, page);
      await page.goto(`${SPA_PATH}/patient/04719978-b3c0-4520-ace1-7976fb167e42/summary?open=visit-summary`, { waitUntil: 'commit', timeout: 120_000 });
      const up = await chartUp(page, 240_000);
      await page.waitForTimeout(4000);
      const b = await page.evaluate(() => (window as any).__b);
      const shifts = (b.ls as Array<any>).filter((e) => !e.input);
      const cls = shifts.reduce((a: number, e: any) => a + e.v, 0);
      const nearGone = shifts.filter((e) => b.goneAt !== null && Math.abs(e.t - b.goneAt) < 1500);
      const appsJump = shifts.filter((e) => e.src.some((s: string) => /omrs-apps-container/.test(s)));
      const row = { kind: 'v16-b102-cls', cfg, chartUp: up, everFailed: b.failedAt !== null, goneAt: b.goneAt, seq: b.seq, cls: Number(cls.toFixed(4)), shifts, nearGone, appsJump };
      record(row);
      expect.soft(up && b.failedAt === null, 'normal load: no false failure').toBe(true);
      expect.soft(appsJump.length, 'no #omrs-apps-container shift').toBe(0);
      expect.soft(cls <= 0.01, `CLS ${cls.toFixed(4)} <= 0.01`).toBe(true);
    } finally {
      await ctx.close();
    }
  });

  test('O3 top nav still shown on /spa/home (phone and desktop 1280x800)', async ({ browser }, info) => {
    test.setTimeout(300_000);
    test.skip(info.project.name !== LIGHT, 'once');
    const out: Array<Record<string, unknown>> = [];
    for (const vp of [{ width: 390, height: 844, mobile: true }, { width: 1280, height: 800, mobile: false }]) {
      const ctx: BrowserContext = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, isMobile: vp.mobile, hasTouch: vp.mobile, serviceWorkers: 'block', baseURL: `${BASE}/` });
      await signIn(ctx, 'admin');
      const page = await ctx.newPage();
      if (vp.mobile) {
        // a phone sends a typed /spa/home to the phone app (phone-first); the way to O3 is the menu's "Full system"
        await page.goto(`${SPA_PATH}/patient/04719978-b3c0-4520-ace1-7976fb167e42/summary`, { timeout: 120_000 });
        await stripReady(page);
        await page.waitForTimeout(1500);
        await page.getByTestId('menu-button').click();
        await page.getByRole('navigation', { name: 'Menu' }).getByText('Full system', { exact: true }).click({ timeout: 10_000 });
      } else await page.goto('/openmrs/spa/home', { timeout: 120_000 });
      await page.waitForFunction(() => {
        const n = document.getElementById('omrs-top-nav-app-container');
        return Boolean(n && n.getBoundingClientRect().height > 0 && n.children.length > 0);
      }, null, { timeout: 90_000 }).catch(() => undefined);
      await page.waitForTimeout(2000);
      const nav = await page.evaluate(() => {
        const n = document.getElementById('omrs-top-nav-app-container');
        return { display: n ? getComputedStyle(n).display : null, h: n ? Math.round(n.getBoundingClientRect().height) : null, kids: n?.children.length ?? 0, bootPhone: document.documentElement.classList.contains('amrs-boot-phone'), shellAttr: document.documentElement.hasAttribute('data-amrs-shell'), url: location.pathname };
      });
      await shot(page, 'misc', `B102-home-${vp.width}`);
      out.push({ vp: `${vp.width}x${vp.height}`, ...nav });
      expect.soft(nav.display !== 'none' && (nav.h ?? 0) > 0, `${vp.width}: O3 top nav visible ${JSON.stringify(nav)}`).toBe(true);
      await ctx.close();
    }
    record({ kind: 'v16-b102-topnav', out });
  });
});

// =================================================================================================== @v16retry
test.describe('verify16 retries BUG-0103 / BUG-0104 / BUG-0099 / S4 copy @v16retry', () => {
  test.beforeEach(async ({ page }, info) => {
    test.skip(![LIGHT, DARK].includes(info.project.name), '390x844 light + 360x800 dark');
    await watchTexts(page);
  });
  test.afterAll(async () => {
    const api = await adminApi();
    await cleanAll(api);
    await api.dispose();
  });
  async function finish(page: Page, row: Record<string, unknown>) {
    row.serverText = await serverTextSeen(page);
    row.conflictText = await conflictTextSeen(page);
    record(row);
    expect.soft(row.serverText, 'no server text shown').toEqual([]);
    expect.soft(row.conflictText, 'no conflict text').toEqual([]);
  }

  test('BUG-0103 N3 note: read-back 401 -> "Sign in again to save" over the form -> sign in -> Save -> one note', async ({ page, app, api }, info) => {
    test.setTimeout(200_000);
    const cfg = cfgOf(info);
    const p = await restPatient(api, { visit: true });
    await app.goto(`/patient/${p.uuid}/notes/new`);
    await page.getByLabel('Assessment', { exact: true }).fill('Zzve assessment 3 reauth');
    await expect(page.getByRole('button', { name: 'Save note' })).toBeEnabled({ timeout: 20_000 });
    const lost = await arm(page, /\/ws\/rest\/v1\/encounter$/, { mode: '401' });
    const url0 = page.url();
    const navs: Array<string> = [];
    page.on('framenavigated', (f) => {
      if (f === page.mainFrame()) navs.push(f.url().replace(BASE, ''));
    });
    await page.evaluate(() => {
      const w = window as any;
      w.__urls = [];
      const p0 = history.pushState.bind(history);
      const r0 = history.replaceState.bind(history);
      history.pushState = (...a: any[]) => (w.__urls.push(`push ${a[2]}`), p0(...(a as [any, string, string])));
      history.replaceState = (...a: any[]) => (w.__urls.push(`replace ${a[2]}`), r0(...(a as [any, string, string])));
    });
    await page.getByRole('button', { name: 'Save note' }).click();
    const sheet = page.getByRole('dialog', { name: 'Sign in again to save' });
    await Promise.race([sheet.waitFor({ timeout: 25_000 }).catch(() => undefined), page.waitForURL((u) => u.toString() !== url0, { timeout: 25_000 }).catch(() => undefined)]);
    await page.waitForTimeout(3000);
    const early = { url: page.url().replace(SPA, ''), sheet: await sheet.isVisible().catch(() => false), formThere: await page.getByLabel('Assessment', { exact: true }).isVisible().catch(() => false), urlCalls: await page.evaluate(() => (window as any).__urls ?? []).catch(() => []) };
    await shot(page, cfg, 'B103-N3-reauth-sheet');
    record({ kind: 'observe', cfg, id: 'B103 N3 note read-back 401: what the user sees', ...early, navs, verifies: lost.verifies.map((v) => `${v.status} ${v.url.slice(0, 80)}`) });
    expect(early.url, 'stays on the note form').toBe(url0.replace(SPA, ''));
    await expect(sheet).toBeVisible({ timeout: 5_000 });
    const ax = await axe(page);
    const body = (await sheet.innerText()).replace(/\s+/g, ' ');
    await sheet.getByLabel('Username').fill(ADMIN.user);
    await sheet.getByLabel('Password').fill(ADMIN.pass);
    await sheet.getByRole('button', { name: 'Sign in' }).click();
    await expect(sheet).toBeHidden({ timeout: 20_000 });
    const kept = await page.getByLabel('Assessment', { exact: true }).inputValue();
    await page.waitForTimeout(1500);
    const beforeSave = { dialogs: await visibleDialogs(page), alerts: (await page.getByRole('alert').allInnerTexts().catch(() => [])).map((t) => t.replace(/\s+/g, ' ').slice(0, 160)), saveEnabled: await page.getByRole('button', { name: 'Save note' }).isEnabled().catch(() => false) };
    await shot(page, cfg, 'B103-N3-after-sign-in');
    const postsBefore = lost.posts.length;
    await page.getByRole('button', { name: 'Save note' }).click();
    await page.waitForTimeout(6000);
    await shot(page, cfg, 'B103-N3-saved');
    const toasts = (await seenTexts(page)).filter((t) => /^(Saved\.|Signed in\.|Note saved|The first version)/.test(t) && t.length < 200);
    const flat = (o: any, pre = ''): Record<string, string> => Object.entries(o ?? {}).reduce((a, [k, v]) => (v && typeof v === 'object' ? { ...a, ...flat(v, `${pre}${k}.`) } : { ...a, [`${pre}${k}`]: String(v) }), {} as Record<string, string>);
    const f0 = flat(lost.posts[0]?.body);
    const f1 = flat(lost.posts[1]?.body);
    const bodyDiff = [...new Set([...Object.keys(f0), ...Object.keys(f1)])].filter((k) => f0[k] !== f1[k]).map((k) => `${k}: ${f0[k]} -> ${f1[k]}`);
    record({ kind: 'observe', cfg, id: 'B103 N3 after sign-in + Save', bodyDiff, beforeSave, toasts, url: page.url().replace(SPA, ''), postsAfterSignIn: lost.posts.length - postsBefore, posts: postsLine(lost), verifies: lost.verifies.map((v) => `${v.status} ${v.method} ${v.url.slice(0, 70)}`) });
    expect.soft(toasts.some((t) => t.startsWith(SAVED_FIRST)), `retry toast "${SAVED_FIRST}" ${JSON.stringify(toasts)}`).toBe(true);
    const encs = ((await j(api, `${REST}/encounter?patient=${p.uuid}&v=custom:(uuid,voided,obs:(uuid))`)).results ?? []).filter((e: any) => !e.voided);
    const row = { kind: 'check', cfg, id: 'B103 N3 note read-back 401 -> sign in -> save', sheetText: body, kept, posts: postsLine(lost), verifies: lost.verifies.map((v) => v.status), sameUuids: sameUuids(lost), server: encs.map((e: any) => e.uuid), axe: ax };
    await lost.stop();
    expect(lost.verifies[0]?.status, 'read-back got a real 401').toBe(401);
    expect(kept).toBe('Zzve assessment 3 reauth');
    expect(encs.length, 'one note').toBe(1);
    expect(encs[0].uuid).toBe(lost.uuid());
    expect(lost.posts.length === 1 || sameUuids(lost), 'no 2nd POST, or the same uuids').toBe(true);
    expect(ax, 'axe on the sign-in sheet').toEqual([]);
    await finish(page, row);
  });

  test('BUG-0103 summary Add allergy: read-back 401 -> sheet over the allergy sheet -> sign in -> Save -> one allergy', async ({ page, app, api }, info) => {
    test.setTimeout(200_000);
    const cfg = cfgOf(info);
    const p = await restPatient(api, { visit: true });
    await app.goto(`/patient/${p.uuid}/summary`);
    await page.getByRole('region', { name: 'Safety alerts' }).getByRole('button', { name: 'Record' }).click();
    const sheet = page.getByRole('dialog', { name: 'Add allergy' });
    await expect(sheet).toBeVisible();
    const allergen = `Zzve peanut ${Date.now().toString(36)}`;
    await sheet.getByRole('searchbox', { name: 'Search allergens' }).fill(allergen);
    await sheet.getByRole('button', { name: `Use "${allergen}" as written` }).click();
    const cat = sheet.getByRole('radiogroup', { name: 'Category' });
    if (await cat.count()) await cat.getByRole('radio', { name: 'Food' }).click();
    await sheet.getByRole('radio', { name: 'Mild' }).click();
    const lost = await arm(page, /\/ws\/rest\/v1\/patient\/[^/]+\/allergy$/, { mode: '401' });
    const url0 = page.url();
    await sheet.getByRole('button', { name: 'Save', exact: true }).click();
    const re = page.getByRole('dialog', { name: 'Sign in again to save' });
    await Promise.race([re.waitFor({ timeout: 25_000 }).catch(() => undefined), page.waitForURL((u) => u.toString() !== url0, { timeout: 25_000 }).catch(() => undefined)]);
    await page.waitForTimeout(3000);
    const early = { url: page.url().replace(SPA, ''), reauthSheet: await re.isVisible().catch(() => false), allergySheet: await sheet.isVisible().catch(() => false), dialogs: await visibleDialogs(page) };
    await shot(page, cfg, 'B103-A-reauth');
    record({ kind: 'observe', cfg, id: 'B103 summary allergy read-back 401: what the user sees', ...early, verifies: lost.verifies.map((v) => `${v.status} ${v.url.slice(0, 80)}`) });
    expect(early.url, 'stays on the summary').toBe(url0.replace(SPA, ''));
    expect(early.reauthSheet, 'Sign in again to save opens').toBe(true);
    expect(early.allergySheet, 'allergy sheet kept under it').toBe(true);
    await re.getByLabel('Username').fill(ADMIN.user);
    await re.getByLabel('Password').fill(ADMIN.pass);
    await re.getByRole('button', { name: 'Sign in' }).click();
    await expect(re).toBeHidden({ timeout: 20_000 });
    const tSigned = Date.now();
    const samples: Array<string> = [];
    for (let i = 0; i < 8; i++) {
      const txt = (await sheet.innerText().catch(() => '')).replace(/\s+/g, ' ');
      const en = await sheet.getByRole('button', { name: 'Save', exact: true }).isEnabled().catch(() => false);
      samples.push(`${Date.now() - tSigned}ms save=${en ? 'on' : 'off'} warn=${/already recorded/i.test(txt)}`);
      await page.waitForTimeout(500);
    }
    const afterSign = { saveEnabled: await sheet.getByRole('button', { name: 'Save', exact: true }).isEnabled().catch(() => false), alerts: (await sheet.getByText(/already recorded|not saved|Signed in/i).allInnerTexts().catch(() => [])).map((t) => t.replace(/\s+/g, ' ')), toasts: (await seenTexts(page)).filter((t) => /^Signed in\./.test(t)).slice(0, 2), samples };
    await shot(page, cfg, 'B103-A-after-sign-in');
    record({ kind: 'observe', cfg, id: 'B103 summary allergy after sign-in', ...afterSign });
    expect.soft(afterSign.saveEnabled, 'Save enabled after sign-in ("Tap Save again")').toBe(true);
    if (afterSign.saveEnabled) {
      await sheet.getByRole('button', { name: 'Save', exact: true }).click();
      await waitText(page, SAVED_FIRST);
      await expect(sheet).toBeHidden({ timeout: 15_000 });
    }
    await page.waitForTimeout(800);
    const server = ((await j(api, `${REST}/patient/${p.uuid}/allergy?v=custom:(uuid,voided)`)).results ?? []).filter((x: any) => !x.voided);
    const row = { kind: 'check', cfg, id: 'B103 summary allergy read-back 401 -> sign in -> save', posts: postsLine(lost), verifies: lost.verifies.map((v) => v.status), sameUuids: sameUuids(lost), server: server.map((x: any) => x.uuid) };
    await lost.stop();
    expect(server.length, 'one allergy').toBe(1);
    expect(server[0].uuid).toBe(lost.uuid());
    await finish(page, row);
  });

  test('BUG-0103 session ends on Today: "Sign in again" over Today, no endless Loading; sign in -> lists load', async ({ page, app }, info) => {
    test.setTimeout(240_000);
    const cfg = cfgOf(info);
    await app.goto('/today');
    await page.waitForTimeout(5000);
    await page.context().clearCookies();
    const t0 = Date.now();
    // make the screen read again: tab away and back (SPA), then wait for the polls
    await spaNav(page, '/patients');
    await page.waitForTimeout(1500);
    await spaNav(page, '/today');
    const sheet = page.getByRole('dialog', { name: /^Sign in again/ });
    const shown = await sheet.waitFor({ timeout: 120_000 }).then(() => true).catch(() => false);
    const shownMs = Date.now() - t0;
    await page.waitForTimeout(1500);
    const at = { url: page.url().replace(SPA, ''), title: shown ? ((await sheet.getAttribute('aria-labelledby').then((id) => page.locator(`#${id}`).innerText()).catch(() => '')) ?? '') : '', count: await page.getByRole('dialog', { name: /^Sign in again/ }).count(), body: shown ? (await sheet.innerText()).replace(/\s+/g, ' ').slice(0, 300) : '' };
    await shot(page, cfg, 'B103-today-expired');
    const ax = shown ? await axe(page) : [];
    let afterSignIn: Record<string, unknown> = {};
    if (shown) {
      await sheet.getByLabel('Username').fill(ADMIN.user);
      await sheet.getByLabel('Password').fill(ADMIN.pass);
      await sheet.getByRole('button', { name: 'Sign in' }).click();
      await expect(sheet).toBeHidden({ timeout: 20_000 });
      await page.waitForTimeout(8000);
      const texts = await seenTexts(page);
      afterSignIn = {
        url: page.url().replace(SPA, ''),
        toast: texts.filter((t) => /^Signed in\./.test(t)).slice(0, 2),
        loadingLeft: await page.getByText(/^Loading/).count(),
        skeletons: await page.locator('[data-testid^="skeleton"], [data-testid="section-skeleton"]').count(),
        dialogs: await visibleDialogs(page),
        main: (await page.locator('main').first().innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 300),
      };
      await shot(page, cfg, 'B103-today-after-sign-in');
    } else {
      afterSignIn = { url: page.url().replace(SPA, ''), loadingLeft: await page.getByText(/^Loading/).count(), main: (await page.locator('main').first().innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 300) };
    }
    const row = { kind: 'check', cfg, id: 'B103 Today session ended', shown, shownMs, at, axe: ax, afterSignIn };
    record(row);
    expect(shown, 'Sign in again opens over Today').toBe(true);
    expect(at.url).toBe('/today');
    expect(at.count, 'one sheet').toBe(1);
    expect((afterSignIn as any).url).toBe('/today');
    expect((afterSignIn as any).loadingLeft, 'no endless Loading').toBe(0);
    expect.soft(ax).toEqual([]);
  });

  test('BUG-0103 Full system with an ended session -> a sign-in page (probe: phone/desktop, ended vs never signed in)', async ({ browser }, info) => {
    test.setTimeout(400_000);
    test.skip(info.project.name !== LIGHT, 'once');
    const rows: Array<Record<string, unknown>> = [];
    for (const vp of [{ w: 390, h: 844, mobile: true }, { w: 1280, h: 800, mobile: false }]) {
      for (const how of ['ended', 'never'] as const) {
        const ctx: BrowserContext = await browser.newContext({ viewport: { width: vp.w, height: vp.h }, isMobile: vp.mobile, hasTouch: vp.mobile, serviceWorkers: 'block', baseURL: `${BASE}/` });
        const page = await ctx.newPage();
        if (how === 'ended') {
          await signIn(ctx, 'admin');
          await page.goto(`${SPA_PATH}/today`, { timeout: 120_000 });
          await page.locator('main').first().waitFor({ timeout: 60_000 });
          await page.waitForTimeout(2500);
          await ctx.clearCookies();
        }
        const chain: Array<string> = [];
        page.on('framenavigated', (f) => {
          if (f === page.mainFrame()) chain.push(`nav ${f.url().replace(BASE, '')}`);
        });
        await page.addInitScript(() => {
          const w = window as any;
          const p0 = history.pushState.bind(history);
          const r0 = history.replaceState.bind(history);
          const log = (k: string, u: unknown) => {
            try {
              const a = JSON.parse(sessionStorage.getItem('__v16urls') ?? '[]');
              a.push(`${k} ${String(u)}`);
              sessionStorage.setItem('__v16urls', JSON.stringify(a.slice(-30)));
            } catch {
              /* none */
            }
          };
          history.pushState = (...a: any[]) => (log('push', a[2]), p0(...(a as [any, string, string])));
          history.replaceState = (...a: any[]) => (log('replace', a[2]), r0(...(a as [any, string, string])));
          void w;
        });
        await page.goto('/openmrs/spa/home', { timeout: 120_000 });
        await page.waitForTimeout(15_000);
        const r = {
          vp: `${vp.w}x${vp.h}`, how, url: page.url().replace(BASE, ''),
          reauth: await page.getByRole('dialog', { name: /^Sign in again/ }).count(),
          loginForm: await page.getByLabel(/^Username/i).count(),
          history: await page.evaluate(() => JSON.parse(sessionStorage.getItem('__v16urls') ?? '[]')).catch(() => []),
          chain,
        };
        await shot(page, 'misc', `B103-home-${how}-${vp.w}`);
        rows.push(r);
        record({ kind: 'probe', id: 'B103 /spa/home without a session', ...r });
        await ctx.close();
      }
    }
    for (const r of rows) {
      expect.soft(r.url as string, `${r.vp} ${r.how}: ends on a sign-in page`).toMatch(/\/login/);
      expect.soft(r.reauth, `${r.vp} ${r.how}: no "Sign in again" sheet over an app screen`).toBe(0);
    }
  });

  // ------------------------------------------------------------------ BUG-0104
  const enrolFlows = [
    { id: 'E start episode', open: async (page: Page) => page.getByRole('button', { name: 'Start episode' }).first().click(), dialog: 'Episode of care', fill: async (d: Locator) => d.getByLabel('Name (optional)').fill('Zzve episode 1'), save: 'Start episode' },
    {
      id: 'C care plan', open: async (page: Page) => page.getByRole('button', { name: 'Add care plan' }).first().click(), dialog: 'Add care plan',
      fill: async (d: Locator) => {
        await d.getByRole('radio', { name: 'General care plan' }).click();
        await d.getByLabel('Plan (what and why)').fill('Zzve plan text 1');
        await d.getByLabel('Goal 1').fill('Zzve goal 1');
      },
      save: 'Save care plan',
    },
  ];
  for (const f of enrolFlows) {
    test(`BUG-0104 ${f.id}: lost reply + blocked read-back -> only "not saved, Try again", button enabled -> again -> first-time toast, one enrolment`, async ({ page, app, api }, info) => {
      test.setTimeout(200_000);
      const cfg = cfgOf(info);
      const p = await restPatient(api, { visit: true });
      await app.goto(`/patient/${p.uuid}/summary`);
      await f.open(page);
      const dlg = page.getByRole('dialog', { name: f.dialog });
      await expect(dlg).toBeVisible();
      await f.fill(dlg);
      const lost = await arm(page, /\/ws\/rest\/v1\/programenrollment$/);
      await dlg.getByRole('button', { name: f.save, exact: true }).click();
      const ns = await notSavedShown(page);
      await page.waitForTimeout(2500);
      await shot(page, cfg, `B104-${f.id.split(' ')[0]}-not-saved`);
      const ax = await axe(page);
      const text = (await dlg.innerText().catch(() => '')).replace(/\s+/g, ' ');
      const after = { text: text.slice(0, 500), saveEnabled: await dlg.getByRole('button', { name: f.save, exact: true }).isEnabled().catch(() => false), buttons: await dlg.getByRole('button').allInnerTexts().catch(() => []), contradict: /already has an active plan|Already active since|is still open|End current and start/i.test(text) };
      record({ kind: 'observe', cfg, id: `B104 ${f.id} sheet after not-saved`, ...after });
      expect.soft(after.contradict, 'no "already active / still open" copy about its own save').toBe(false);
      expect.soft(after.saveEnabled, `${f.save} enabled`).toBe(true);
      await dlg.getByRole('button', { name: f.save, exact: true }).click({ timeout: 5000 });
      await waitText(page, SAVED_FIRST);
      await shot(page, cfg, `B104-${f.id.split(' ')[0]}-after`);
      await page.waitForTimeout(800);
      const pe = ((await j(api, `${REST}/programenrollment?patient=${p.uuid}&v=custom:(uuid,voided,dateCompleted,program:(display))`)).results ?? []).filter((x: any) => !x.voided);
      const row = { kind: 'check', cfg, id: `B104 ${f.id} (B)`, notSaved: ns, after, posts: postsLine(lost), verifies: lost.verifies.map((v) => v.status), sameUuids: sameUuids(lost), server: pe.map((x: any) => `${x.program.display}:${x.uuid}:${x.dateCompleted ? 'completed' : 'open'}`), others: lost.others, axe: ax };
      await lost.stop();
      expect(lost.posts.length === 1 || sameUuids(lost), 'no 2nd POST, or the same uuid').toBe(true);
      expect(pe.length, 'one enrolment').toBe(1);
      expect(pe[0].uuid).toBe(lost.uuid());
      expect(pe.every((x: any) => !x.dateCompleted), 'stays open').toBe(true);
      await finish(page, row);
    });
  }

  // ------------------------------------------------------------------ BUG-0099
  for (const variant of ['A', 'B'] as const) {
    test(`BUG-0099 register (${variant}): retry that finds the first save -> "Saved. It reached the server the first time. ID <ID>"`, async ({ page, app, api }, info) => {
      test.setTimeout(200_000);
      const cfg = cfgOf(info);
      const family = `${PREFIX}${Date.now().toString(36)}${variant}6`;
      const name = `Ivo ${family}`;
      assertSynthetic({ name });
      await app.goto(`/register?name=${encodeURIComponent(name)}`);
      await expect(page.getByLabel('Family name')).toHaveValue(family, { timeout: 20_000 });
      await page.getByRole('radio', { name: 'Male', exact: true }).click();
      await page.getByRole('radio', { name: 'Estimated age' }).click();
      await page.getByLabel('Years').fill('41');
      const lost = await arm(page, /\/ws\/rest\/v1\/patient$/, { mode: variant === 'B' ? 'drop' : 'pass' });
      await page.getByRole('button', { name: 'Register patient' }).click();
      if (variant === 'B') {
        await expect(page.getByRole('alert').filter({ hasText: /Patient not registered/ })).toBeVisible({ timeout: 25_000 });
        await page.getByRole('button', { name: 'Register patient' }).click();
      }
      await expect(page).toHaveURL(/\/patient\/[0-9a-f-]{36}\/summary$/, { timeout: 30_000 });
      const uuid = page.url().match(/patient\/([0-9a-f-]{36})\//)![1];
      toClean.add(uuid);
      await page.waitForTimeout(1500);
      await shot(page, cfg, `B099-${variant}-after`);
      const toasts = (await seenTexts(page)).filter((t) => /^(Saved\. It reached|Patient registered)/.test(t) && t.length < 200);
      const found = ((await j(api, `${REST}/patient?q=${family}&v=custom:(uuid,identifiers:(identifier))`)).results ?? []) as Array<any>;
      const ids = found.flatMap((f) => f.identifiers.map((i: any) => i.identifier));
      const row = { kind: 'check', cfg, id: `B099 register ${variant}`, toasts, posts: postsLine(lost), verifies: lost.verifies.map((v) => v.status), server: found.map((f) => `${f.uuid} ${f.identifiers.map((i: any) => i.identifier).join(',')}`) };
      await lost.stop();
      expect(found.length, 'one patient').toBe(1);
      expect(toasts.some((t) => t.startsWith(SAVED_FIRST) && ids.some((id) => t.includes(id))), `toast is "${SAVED_FIRST} ID <ID>" ${JSON.stringify(toasts)}`).toBe(true);
      expect(toasts.some((t) => /^Patient registered/.test(t)), 'not the plain success text').toBe(false);
      await finish(page, row);
    });
  }

  // ------------------------------------------------------------------ S4 copy (VERIFY14 follow-up)
  for (const where2 of ['problems', 'summary'] as const) {
    test(`S4 copy: Add diagnoses on ${where2} (B) -> "${SAVED_FIRST}"`, async ({ page, app, api }, info) => {
      test.setTimeout(200_000);
      test.skip(info.project.name !== LIGHT, '390 light');
      const cfg = cfgOf(info);
      const p = await restPatient(api, { visit: true });
      await app.goto(`/patient/${p.uuid}/${where2}`);
      await page.getByRole('button', { name: 'Add diagnoses' }).first().click();
      const dlg = page.getByRole('dialog', { name: 'Add diagnoses' });
      await expect(dlg).toBeVisible();
      const d1 = dlg.getByRole('group', { name: 'Diagnosis 1' });
      await d1.getByRole('searchbox', { name: 'Search diagnoses' }).fill('diabetes mellitus, type 2');
      await d1.getByRole('radio', { name: 'Diabetes mellitus, type 2', exact: true }).click();
      const lost = await arm(page, /\/ws\/rest\/v1\/condition$/);
      await dlg.getByRole('button', { name: 'Save', exact: true }).click();
      await notSavedShown(page, dlg);
      await dlg.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(dlg).toBeHidden({ timeout: 20_000 });
      await page.waitForTimeout(1200);
      const toasts = (await seenTexts(page)).filter((t) => /^(Saved\. It reached|Diagnos[ie]s? saved|.{0,40} saved\.)/.test(t) && t.length < 120);
      const conds = ((await j(api, `${REST}/condition?patientUuid=${p.uuid}&includeInactive=true&v=custom:(uuid,voided)`)).results ?? []).filter((c: any) => !c.voided);
      const row = { kind: 'check', cfg, id: `S4 add diagnoses ${where2}`, toasts, posts: postsLine(lost), sameUuids: sameUuids(lost), server: conds.map((c: any) => c.uuid) };
      await lost.stop();
      expect(conds.length).toBe(1);
      expect(toasts, 'retry toast').toContain(SAVED_FIRST);
      await finish(page, row);
    });
  }
  test(`S4 copy: summary Stop medicine (B) -> "${SAVED_FIRST}"`, async ({ page, app, api }, info) => {
    test.setTimeout(200_000);
    test.skip(info.project.name !== LIGHT, '390 light');
    const cfg = cfgOf(info);
    const p = await restPatient(api, { drug: true });
    await app.goto(`/patient/${p.uuid}/summary`);
    await page.getByRole('button', { name: 'Actions for Albendazole Co 400mg' }).click();
    await page.getByRole('button', { name: 'Stop Albendazole Co 400mg' }).click();
    const dlg = page.getByRole('dialog').last();
    await expect(dlg).toBeVisible();
    const lost = await arm(page, /\/ws\/rest\/v1\/(encounter|order)$/);
    await dlg.getByRole('button', { name: /^Stop/ }).last().click();
    await notSavedShown(page);
    await page.waitForTimeout(1500);
    await dlg.getByRole('button', { name: /^Stop/ }).last().click({ timeout: 5000 });
    await page.waitForTimeout(3000);
    const toasts = (await seenTexts(page)).filter((t) => /^(Saved\. It reached|Medicine stopped)/.test(t) && t.length < 120);
    const orders = ((await j(api, `${REST}/order?patient=${p.uuid}&v=custom:(uuid,voided,action)`)).results ?? []).filter((o: any) => !o.voided);
    const row = { kind: 'check', cfg, id: 'S4 stop medicine summary', toasts, posts: postsLine(lost), sameUuids: sameUuids(lost), discontinues: orders.filter((o: any) => o.action === 'DISCONTINUE').length };
    await lost.stop();
    expect(row.discontinues).toBe(1);
    expect(toasts, 'retry toast').toContain(SAVED_FIRST);
    await finish(page, row);
  });
});

// =================================================================================================== @v16discard
test.describe('verify16 discard prompts on the TASK-0052 phase-2 sheets @v16discard', () => {
  test.beforeEach(async ({}, info) => {
    test.skip(![LIGHT, DARK].includes(info.project.name), '390x844 light + 360x800 dark');
  });
  test.afterAll(async () => {
    const api = await adminApi();
    await cleanAll(api);
    await api.dispose();
  });

  interface SheetCase {
    key: string;
    path: string;
    open: (page: Page) => Promise<unknown>;
    title: string;
    dirty: (d: Locator, page: Page) => Promise<unknown>;
    value: (d: Locator) => Promise<string>;
  }
  const cases: Array<SheetCase> = [
    {
      key: 'allergy-summary', path: 'summary', title: 'Add allergy',
      open: (page) => page.getByRole('region', { name: 'Safety alerts' }).getByRole('button', { name: 'Record' }).click(),
      dirty: (d) => d.getByRole('searchbox', { name: 'Search allergens' }).fill('Zzve typed allergen'),
      value: (d) => d.getByRole('searchbox', { name: 'Search allergens' }).inputValue(),
    },
    {
      key: 'allergy-screen', path: 'allergies', title: 'Add allergy',
      open: (page) => page.getByRole('button', { name: 'Add allergy' }).first().click(),
      dirty: (d) => d.getByRole('searchbox', { name: 'Search allergens' }).fill('Zzve typed allergen'),
      value: (d) => d.getByRole('searchbox', { name: 'Search allergens' }).inputValue(),
    },
    {
      key: 'diagnoses-summary', path: 'summary', title: 'Add diagnoses',
      open: (page) => page.getByRole('button', { name: 'Add diagnoses' }).first().click(),
      dirty: (d) => d.getByRole('group', { name: 'Diagnosis 1' }).getByRole('searchbox', { name: 'Search diagnoses' }).fill('Zzve typed diagnosis'),
      value: (d) => d.getByRole('group', { name: 'Diagnosis 1' }).getByRole('searchbox', { name: 'Search diagnoses' }).inputValue(),
    },
    {
      key: 'immunization-summary', path: 'summary', title: 'Add immunization',
      open: (page) => page.getByRole('button', { name: 'Add immunization' }).first().click(),
      dirty: (d) => d.getByPlaceholder('Filter vaccines').fill('Zzve'),
      value: (d) => d.getByPlaceholder('Filter vaccines').inputValue(),
    },
    {
      key: 'med-review', path: 'summary', title: 'Review medicines',
      open: (page) => page.getByRole('button', { name: 'Medicines not reviewed yet. Review medicines' }).click(),
      dirty: (d) => d.getByLabel('Note (optional)').fill('Zzve review note typed'),
      value: (d) => d.getByLabel('Note (optional)').inputValue(),
    },
    {
      key: 'add-record', path: 'records', title: 'Add scanned record or photo',
      open: (page) => page.getByRole('button', { name: 'Add record' }).first().click(),
      dirty: (d) => d.getByLabel('Description').fill('Zzve typed description'),
      value: (d) => d.getByLabel('Description').inputValue(),
    },
  ];

  test('Discard prompt: X, scrim, drag-down, Escape, Back ask; Keep editing keeps; Discard closes', async ({ page, app, api }, info) => {
    test.setTimeout(1_200_000);
    const cfg = cfgOf(info);
    const p = await restPatient(api, { visit: true });
    const prompt = page.getByRole('dialog', { name: 'Discard what you entered?' });
    const writes: Array<string> = [];
    await page.route('**/ws/**', (r) => {
      const m = r.request().method();
      const u = r.request().url();
      if (m === 'GET' || /\/session(\?|$)|appointments\/search|conceptreferences/.test(u)) return r.fallback();
      writes.push(`${m} ${u.replace(/^.*\/ws\//, '')}`);
      return r.abort();
    });
    const summary: Array<Record<string, unknown>> = [];
    for (const c of cases) {
      await app.goto(`/patient/${p.uuid}/${c.path}`);
      await page.waitForTimeout(1500);
      const dlg = page.getByRole('dialog', { name: c.title });
      const ensureOpen = async () => {
        if (!(await dlg.isVisible().catch(() => false))) {
          await c.open(page);
          await expect(dlg).toBeVisible({ timeout: 20_000 });
          await page.waitForTimeout(600);
        }
        if (!(await c.value(dlg).catch(() => ''))) await c.dirty(dlg, page);
      };
      const res: Record<string, unknown> = {};
      let openErr = '';
      try {
        await ensureOpen();
      } catch (e) {
        openErr = String(e).slice(0, 200);
      }
      if (openErr) {
        summary.push({ key: c.key, openErr });
        record({ kind: 'v16-discard', cfg, sheet: c.key, openErr });
        expect.soft(openErr, `${c.key}: sheet opened`).toBe('');
        continue;
      }
      const urlOpen = where(page);
      const closers: Array<[string, () => Promise<unknown>]> = [
        ['X', () => dlg.getByRole('button', { name: 'Close' }).first().click()],
        [
          'scrim',
          async () => {
            const b = (await dlg.boundingBox())!;
            await page.mouse.click(b.x + b.width / 2, Math.max(1, b.y / 2));
          },
        ],
        [
          'drag',
          async () => {
            const h = await dlg.locator('[class*="sheetHandle"]').first().boundingBox();
            const b = h ?? (await dlg.getByRole('heading').first().boundingBox())!;
            const x = b.x + b.width / 2;
            const y = b.y + b.height / 2;
            await page.mouse.move(x, y);
            await page.mouse.down();
            for (let i = 1; i <= 12; i++) await page.mouse.move(x, y + i * 40);
            await page.mouse.up();
          },
        ],
        ['Escape', () => page.keyboard.press('Escape')],
        ['Back', () => back(page)],
      ];
      try {
      for (const [k, fn] of closers) {
        await ensureOpen();
        const before = await c.value(dlg);
        await fn();
        await page.waitForTimeout(800);
        const asked = await prompt.isVisible().catch(() => false);
        const urlAsked = where(page);
        let onPrompt: unknown = null;
        if (asked && (k === 'Back' || k === 'Escape')) {
          if (k === 'Back') await back(page);
          else {
            await page.keyboard.press('Escape');
            await page.waitForTimeout(600);
          }
          onPrompt = { prompt: await prompt.isVisible().catch(() => false), sheet: await dlg.isVisible().catch(() => false), kept: (await c.value(dlg).catch(() => '<gone>')) === before, url: where(page) };
        }
        if (asked) await shot(page, cfg, `discard-${c.key}-${k}`);
        if (await prompt.isVisible().catch(() => false)) await prompt.getByRole('button', { name: 'Keep editing' }).click();
        await page.waitForTimeout(400);
        const kept = (await c.value(dlg).catch(() => '<gone>')) === before;
        res[k] = { asked, kept, sheet: await dlg.isVisible().catch(() => false), urlAsked, onPrompt };
        expect.soft(asked && kept, `${c.key} ${k}: asks, Keep editing keeps ${JSON.stringify(res[k])}`).toBe(true);
        if (k === 'Back') expect.soft(urlAsked === urlOpen, `${c.key} Back: URL kept (${urlAsked} vs ${urlOpen})`).toBe(true);
        if (onPrompt) expect.soft((onPrompt as any).prompt === false && (onPrompt as any).sheet === true && (onPrompt as any).kept === true, `${c.key} ${k} on the prompt = Keep editing ${JSON.stringify(onPrompt)}`).toBe(true);
      }
      // axe with the prompt open, then Discard
      await ensureOpen();
      await dlg.getByRole('button', { name: 'Close' }).first().click();
      await prompt.waitFor({ timeout: 5000 }).catch(() => undefined);
      const ax = (await prompt.isVisible().catch(() => false)) ? await axe(page) : ['prompt not shown'];
      if (await prompt.isVisible().catch(() => false)) await prompt.getByRole('button', { name: 'Discard', exact: true }).click();
      await page.waitForTimeout(1000);
      const afterDiscard = { sheet: await dlg.isVisible().catch(() => false), dialogs: await visibleDialogs(page), url: where(page) };
      // clean sheet closes without asking
      await c.open(page).catch(() => undefined);
      await page.waitForTimeout(800);
      const reopenedEmpty = (await c.value(dlg).catch(() => 'x')) === '';
      await dlg.getByRole('button', { name: 'Close' }).first().click().catch(() => undefined);
      await page.waitForTimeout(800);
      const cleanClose = { prompt: await prompt.isVisible().catch(() => false), sheet: await dlg.isVisible().catch(() => false) };
      if (cleanClose.prompt) await prompt.getByRole('button', { name: 'Discard', exact: true }).click().catch(() => undefined);
      const row = { kind: 'v16-discard', cfg, sheet: c.key, res, axe: ax, afterDiscard, reopenedEmpty, cleanClose };
      record(row);
      summary.push({ key: c.key, ok: Object.values(res).every((x: any) => x.asked && x.kept) });
      expect.soft(ax, `${c.key}: axe on the prompt`).toEqual([]);
      expect.soft(afterDiscard.sheet === false && afterDiscard.dialogs.length === 0 && afterDiscard.url === urlOpen, `${c.key}: Discard closes, URL kept ${JSON.stringify(afterDiscard)}`).toBe(true);
      expect.soft(!cleanClose.prompt && !cleanClose.sheet, `${c.key}: an untouched sheet closes without asking ${JSON.stringify(cleanClose)}`).toBe(true);
      } catch (e) {
        const err = String(e).replace(/\u001b\[[0-9;]*m/g, '').slice(0, 400);
        const s = await shot(page, cfg, `discard-${c.key}-error`);
        record({ kind: 'v16-discard', cfg, sheet: c.key, res, error: err, shot: s, box: await dlg.boundingBox().catch(() => null) });
        summary.push({ key: c.key, error: err.slice(0, 120) });
        expect.soft(err, `${c.key}: no error`).toBe('');
        await page.keyboard.press('Escape').catch(() => undefined);
        if (await prompt.isVisible().catch(() => false)) await prompt.getByRole('button', { name: 'Discard', exact: true }).click().catch(() => undefined);
      }
    }
    record({ kind: 'v16-discard-summary', cfg, summary, writes });
    expect.soft(writes, 'no writes').toEqual([]);
  });
});

// =================================================================================================== probes
test.describe('verify16 probes @v16probe', () => {
  test.beforeEach(async ({}, info) => {
    test.skip(![LIGHT, DARK].includes(info.project.name), '390x844 light + 360x800 dark');
  });
  test.afterAll(async () => {
    const api = await adminApi();
    await cleanAll(api);
    await api.dispose();
  });
  test('probe: summary Add immunization sheet position before / after typing in Filter vaccines', async ({ page, app, api }, info) => {
    test.setTimeout(240_000);
    const cfg = cfgOf(info);
    const p = await restPatient(api, { visit: true });
    await page.route('**/ws/**', (r) => (r.request().method() === 'GET' || /\/session(\?|$)|conceptreferences/.test(r.request().url()) ? r.fallback() : r.abort()));
    await app.goto(`/patient/${p.uuid}/summary`);
    await page.waitForTimeout(2000);
    const dlg = page.getByRole('dialog', { name: 'Add immunization' });
    const geo = async (at: string) => ({
      at,
      box: await dlg.boundingBox().catch(() => null),
      close: await dlg.getByRole('button', { name: 'Close' }).first().boundingBox().catch(() => null),
      scrollY: await page.evaluate(() => window.scrollY),
      vv: await page.evaluate(() => ({ h: window.visualViewport?.height ?? null, top: window.visualViewport?.offsetTop ?? null })),
      inner: await page.evaluate(() => {
        const d = document.querySelector('[role="dialog"]') as HTMLElement | null;
        return d ? { scrollTop: d.scrollTop, cls: d.className.slice(0, 120), style: d.getAttribute('style') } : null;
      }),
    });
    const steps: Array<unknown> = [];
    await page.getByRole('button', { name: 'Add immunization' }).first().click();
    await dlg.waitFor({ timeout: 20_000 });
    await page.waitForTimeout(1200);
    steps.push(await geo('open'));
    await shot(page, cfg, 'probe-imm-open');
    await dlg.getByPlaceholder('Filter vaccines').fill('Zzve');
    await page.waitForTimeout(1200);
    steps.push(await geo('typed'));
    await shot(page, cfg, 'probe-imm-typed');
    await dlg.getByPlaceholder('Filter vaccines').fill('');
    await page.waitForTimeout(800);
    steps.push(await geo('cleared'));
    await dlg.getByPlaceholder('Filter vaccines').fill('BCG');
    await page.waitForTimeout(1200);
    steps.push(await geo('typed-bcg'));
    await shot(page, cfg, 'probe-imm-typed-bcg');
    record({ kind: 'probe', cfg, id: 'immunization sheet geometry', steps });
  });

  test('probe: drag-down -> Discard prompt -> Keep editing: where does the sheet end up?', async ({ page, app, api }, info) => {
    test.setTimeout(240_000);
    const cfg = cfgOf(info);
    const p = await restPatient(api, { visit: true });
    await page.route('**/ws/**', (r) => (r.request().method() === 'GET' || /\/session(\?|$)|conceptreferences/.test(r.request().url()) ? r.fallback() : r.abort()));
    const prompt = page.getByRole('dialog', { name: 'Discard what you entered?' });
    const rows: Array<unknown> = [];
    for (const c of [
      { key: 'immunization', title: 'Add immunization', open: () => page.getByRole('button', { name: 'Add immunization' }).first().click(), dirty: (d: Locator) => d.getByPlaceholder('Filter vaccines').fill('Zzve') },
      { key: 'allergy', title: 'Add allergy', open: () => page.getByRole('region', { name: 'Safety alerts' }).getByRole('button', { name: 'Record' }).click(), dirty: (d: Locator) => d.getByRole('searchbox', { name: 'Search allergens' }).fill('Zzve typed') },
    ]) {
      await app.goto(`/patient/${p.uuid}/summary`);
      await page.waitForTimeout(1500);
      const dlg = page.getByRole('dialog', { name: c.title });
      await c.open();
      await dlg.waitFor({ timeout: 20_000 });
      await page.waitForTimeout(800);
      await c.dirty(dlg);
      await page.waitForTimeout(800);
      const box0 = await dlg.boundingBox();
      for (const dist of [160, 480]) {
        const h = await dlg.locator('[class*="sheetHandle"]').first().boundingBox();
        const x = h!.x + h!.width / 2;
        const y = h!.y + h!.height / 2;
        await page.mouse.move(x, y);
        await page.mouse.down();
        for (let i = 1; i <= 12; i++) await page.mouse.move(x, y + (i * dist) / 12);
        await page.mouse.up();
        await page.waitForTimeout(800);
        const asked = await prompt.isVisible().catch(() => false);
        if (asked) await prompt.getByRole('button', { name: 'Keep editing' }).click();
        await page.waitForTimeout(1500);
        const box1 = await dlg.boundingBox();
        const drag = await dlg.evaluate((d) => (d as HTMLElement).getAttribute('style')).catch(() => null);
        const s = await shot(page, cfg, `probe-drag-${c.key}-${dist}`);
        rows.push({ key: c.key, dist, asked, box0, box1, drag, vh: page.viewportSize()?.height, offscreenPx: box1 ? Math.round(box1.y + box1.height - (page.viewportSize()?.height ?? 0)) : null, shot: s });
        // put it back if it stayed down (to keep the next step comparable)
        if (box1 && box0 && Math.abs(box1.y - box0.y) > 4) break;
      }
      await page.keyboard.press('Escape');
      if (await prompt.isVisible().catch(() => false)) await prompt.getByRole('button', { name: 'Discard', exact: true }).click();
    }
    record({ kind: 'probe', cfg, id: 'drag-down then Keep editing: sheet position', rows });
  });

  test('probe: phone cold start with no session (never signed in / ended): sign-in screen or "Sign in again" sheet?', async ({ browser }, info) => {
    test.setTimeout(400_000);
    const cfg = cfgOf(info);
    const rows: Array<Record<string, unknown>> = [];
    for (const how of ['never', 'ended'] as const) {
      for (const target of ['/today', '/patient/04719978-b3c0-4520-ace1-7976fb167e42/summary']) {
        const ctx: BrowserContext = await browser.newContext({ viewport: info.project.use.viewport, isMobile: true, hasTouch: true, deviceScaleFactor: 2, serviceWorkers: 'block', baseURL: `${BASE}/`, colorScheme: info.project.use.colorScheme });
        const page = await ctx.newPage();
        if (how === 'ended') {
          await signIn(ctx, 'admin');
          await page.goto(`${SPA_PATH}/today`, { timeout: 120_000 });
          await page.locator('main').first().waitFor({ timeout: 60_000 });
          await page.waitForTimeout(2500);
          await ctx.clearCookies();
        }
        await page.goto(`${SPA_PATH}${target}`, { timeout: 120_000 });
        await page.waitForTimeout(15_000);
        const sheet = page.getByRole('dialog', { name: /^Sign in again/ });
        const r: Record<string, unknown> = {
          how, target: target.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/, 'P'), url: where(page),
          reauthSheet: await sheet.count(),
          sheetText: (await sheet.innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 200),
          loginScreen: await page.getByRole('heading', { name: /sign in/i }).count(),
          mainText: (await page.locator('main').first().innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 160),
        };
        const s = await shot(page, cfg, `probe-cold-${how}-${target.includes('summary') ? 'summary' : 'today'}`);
        if ((r.reauthSheet as number) > 0) {
          await sheet.getByRole('button', { name: 'Not now' }).click().catch(() => undefined);
          await page.waitForTimeout(4000);
          r.afterNotNow = { url: where(page), dialogs: await visibleDialogs(page), main: (await page.locator('main').first().innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 160), signInControls: await page.getByRole('button', { name: /sign in/i }).count() + (await page.getByRole('link', { name: /sign in/i }).count()) };
          await shot(page, cfg, `probe-cold-${how}-${target.includes('summary') ? 'summary' : 'today'}-notnow`);
        }
        r.shot = s;
        rows.push(r);
        record({ kind: 'probe', cfg, id: 'phone cold start without a session', ...r });
        await ctx.close();
      }
    }
  });

  test('probe: Full system from the phone menu after the session ended', async ({ page, app, api }, info) => {
    test.setTimeout(240_000);
    test.skip(info.project.name !== LIGHT, 'once');
    const cfg = cfgOf(info);
    const p = await restPatient(api, { visit: true });
    await app.goto(`/patient/${p.uuid}/summary`);
    await page.waitForTimeout(2500);
    await page.context().clearCookies();
    await page.getByTestId('menu-button').click();
    const menu = page.getByRole('navigation', { name: 'Menu' });
    await menu.getByText('Full system', { exact: true }).click({ timeout: 10_000 });
    await page.waitForTimeout(1500);
    const dialogs = await visibleDialogs(page);
    await shot(page, cfg, 'probe-fullsystem-menu');
    // a confirm sheet may come first
    const go = page.getByRole('dialog').last().getByRole('button', { name: /Open|Full system|Continue/ }).last();
    if (dialogs.length && (await go.count())) await go.click().catch(() => undefined);
    await page.waitForTimeout(15_000);
    const r = { dialogsAfterMenu: dialogs, url: page.url().replace(BASE, ''), reauth: await page.getByRole('dialog', { name: /^Sign in again/ }).count(), topNav: await page.evaluate(() => { const n = document.getElementById('omrs-top-nav-app-container'); return n ? `${getComputedStyle(n).display} h${Math.round(n.getBoundingClientRect().height)}` : null; }) };
    await shot(page, cfg, 'probe-fullsystem-after');
    record({ kind: 'probe', cfg, id: 'Full system after session ended', ...r });
  });
});

// =================================================================================================== cleanup
test.describe('verify16 cleanup @v16clean', () => {
  test('void every Zzve patient (sweep)', async ({ api }, info) => {
    test.skip(info.project.name !== LIGHT, 'once');
    test.setTimeout(300_000);
    await cleanAll(api);
    const r = await j(api, `${REST}/patient?q=${PREFIX}&v=custom:(uuid,person:(display))&limit=100`);
    for (const x of (r.results ?? []).filter((x: any) => (x.person.display as string).includes(PREFIX))) record({ kind: 'cleanup-sweep', patient: x.uuid, name: x.person.display, done: await voidPatient(api, x.uuid) });
    const after = await j(api, `${REST}/patient?q=${PREFIX}&v=custom:(uuid)&limit=100`);
    record({ kind: 'cleanup-check', remaining: (after.results ?? []).length });
    expect((after.results ?? []).length).toBe(0);
  });
});

// =================================================================================================== VERIFY20 additions
// ui-tester VERIFY22 (bundle 12714b405a2b): copy, output artifacts/ut-verify24; @v22cls adds vsAt (visit summary content). VERIFY20 (bundle 991a1e0c40da, 2026-12-18). Data prefix Zzvi. Results: artifacts/ut-verify20/results.jsonl.
//   @v22cls   BUG-0124 / BUG-0142 / BUG-0094: cold slow-3G `?open=visit-summary` and `#vitals` (Shamika): CLS from the
//             first byte, no BODY / heldNote entry; `?open=` sheet open time + its own reads vs the first step-2 read.
//   @v22drag  BUG-0123: drag-down on a guarded sheet -> Discard prompt -> Keep editing -> sheet back, Save / Cancel in view.
const SHAMIKA20 = '04719978-b3c0-4520-ace1-7976fb167e42';
const shortU = (u: string) => u.replace(/^https?:\/\/[^/]+/, '').replace(/^.*\/ws\//, '').replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, 'P');
const STEP2_20 = /^rest\/v1\/agenticmrs\/medreview|^rest\/v1\/person\/P\?|^rest\/v1\/emrapi\/inpatient/;
const STEP3_20 = /^fhir2\/R4\/Immunization|^rest\/v1\/encounter\?|^rest\/v1\/attachment|^rest\/v1\/appointments\/search|^rest\/v1\/obs\?|^rest\/v1\/agenticmrs\/episodeencounter|^rest\/v1\/order\?/;

test.describe('verify20 deep-link CLS @v22cls', () => {
  test.beforeEach(async ({}, info) => {
    test.skip(![LIGHT, DARK].includes(info.project.name), '390x844 light + 360x800 dark');
  });
  test('cold slow 3G ?open=visit-summary and #vitals: CLS <= 0.01, no BODY / heldNote shift', async ({ browser }, info) => {
    test.setTimeout(1_800_000);
    const cfg = cfgOf(info);
    const runs = Number(process.env.V20_CLS_RUNS ?? 3);
    for (const link of (process.env.V20_LINKS ?? '?open=visit-summary,#vitals').split(',')) {
      for (let run = 1; run <= runs; run++) {
        const { ctx, page, writes } = await newCtx(browser, info);
        try {
          await page.addInitScript(`(${WATCH.toString()})()`);
          await page.addInitScript(() => {
            const w = window as any;
            w.__dlgAt = null;
            setInterval(() => {
              if (w.__dlgAt === null && [...document.querySelectorAll('[role="dialog"]')].some((d) => (d as HTMLElement).getBoundingClientRect().height > 0)) w.__dlgAt = Math.round(performance.now());
              // VERIFY22 (BUG-0160): visit summary content = sheet body with no skeleton
              const vs = document.querySelector('[data-testid="visit-summary"]') as HTMLElement | null;
              if (w.__vsAt === undefined && vs && vs.getBoundingClientRect().height > 0 && !vs.querySelector('[data-testid="skeleton-list"], [aria-busy="true"]') && vs.innerText.trim().length > 40) w.__vsAt = Math.round(performance.now());
            }, 50);
            try {
              performance.setResourceTimingBufferSize(3000);
            } catch {
              /* none */
            }
          });
          await slow3g(ctx, page);
          await page.goto(`${SPA_PATH}/patient/${SHAMIKA20}/summary${link}`, { waitUntil: 'commit', timeout: 120_000 });
          const up = await chartUp(page, 240_000);
          await page.waitForTimeout(link.startsWith('#') ? 14_000 : 12_000);
          const b = await page.evaluate(() => (window as any).__b);
          const extra = await page.evaluate(() => ({
            dlgAt: (window as any).__dlgAt,
            vsAt: (window as any).__vsAt ?? null,
            et: (navigator as any).connection?.effectiveType ?? null,
            scrollY: Math.round(document.scrollingElement?.scrollTop ?? 0),
            vitTop: Math.round(document.getElementById('amrs-vitals')?.getBoundingClientRect().top ?? -9999),
            res: (performance.getEntriesByType('resource') as PerformanceResourceTiming[]).filter((e) => /\/ws\//.test(e.name)).map((e) => ({ u: e.name, start: Math.round(e.startTime), end: Math.round(e.responseEnd) })),
          }));
          const res = extra.res.map((r: any) => ({ ...r, u: shortU(r.u) })).sort((a: any, c: any) => a.start - c.start);
          const shifts = (b.ls as Array<any>).filter((e) => !e.input);
          const cls = shifts.reduce((a: number, e: any) => a + e.v, 0);
          const bodyShift = shifts.filter((e) => e.src.some((s: string) => /^BODY/.test(s)));
          const heldShift = shifts.filter((e) => e.src.some((s: string) => /heldNote|patient-summary__hel/i.test(s)));
          const sheetReads = res.filter((r: any) => /^rest\/v1\/visit\/P\?|^rest\/v1\/provider\/P\?/.test(r.u));
          const firstStep2 = res.find((r: any) => STEP2_20.test(r.u)) ?? null;
          const firstStep3 = res.find((r: any) => STEP3_20.test(r.u)) ?? null;
          const s = await shot(page, cfg, `v20-cls-${link.replace(/[^a-z]/gi, '')}-run${run}`, true);
          const row = {
            kind: 'v22-cls', port: BASE.startsWith('https') ? 'h2' : 'http1', cfg, link, run, chartUp: up, everFailed: b.failedAt !== null, goneAt: b.goneAt, et: extra.et,
            cls: Number(cls.toFixed(4)), shifts, bodyShift: bodyShift.length, heldShift: heldShift.length,
            dlgAt: extra.dlgAt, vsAt: extra.vsAt, contentAfterSheetMs: extra.vsAt && extra.dlgAt ? extra.vsAt - extra.dlgAt : null, sheetReads: sheetReads.map((r: any) => `${r.start}-${r.end} ${r.u.slice(0, 50)}`),
            firstStep2: firstStep2 ? `${firstStep2.start} ${firstStep2.u.slice(0, 50)}` : null,
            firstStep3: firstStep3 ? `${firstStep3.start} ${firstStep3.u.slice(0, 50)}` : null,
            sheetReadsBeforeStep2: sheetReads.length > 0 && (!firstStep2 || sheetReads[0].start <= firstStep2.start),
            scrollY: extra.scrollY, vitTop: extra.vitTop, writes: writes.length, shot: s,
          };
          record(row);
          expect.soft(up && b.failedAt === null, `${link} run ${run}: normal load`).toBe(true);
          expect.soft(bodyShift.length, `${link} run ${run}: no BODY shift`).toBe(0);
          expect.soft(heldShift.length, `${link} run ${run}: no heldNote shift`).toBe(0);
          expect.soft(cls <= 0.01, `${link} run ${run}: CLS ${cls.toFixed(4)} <= 0.01`).toBe(true);
        } finally {
          await ctx.close();
        }
      }
    }
  });
});

test.describe('verify20 BUG-0123 drag then Keep editing @v22drag', () => {
  test.beforeEach(async ({}, info) => {
    test.skip(![LIGHT, DARK].includes(info.project.name), '390x844 light + 360x800 dark');
  });
  test.afterAll(async () => {
    const api = await adminApi();
    await cleanAll(api);
    await api.dispose();
  });
  test('allergy 160 px / immunization 480 px drag -> Keep editing -> sheet back; Discard closes; short drag; clean drag closes', async ({ page, app, api }, info) => {
    test.setTimeout(400_000);
    const cfg = cfgOf(info);
    const p = await restPatient(api, { visit: true });
    const writes: Array<string> = [];
    await page.route('**/ws/**', (r) => {
      if (r.request().method() === 'GET' || /\/session(\?|$)|conceptreferences/.test(r.request().url())) return r.fallback();
      writes.push(`${r.request().method()} ${r.request().url().replace(/^.*\/ws\//, '')}`);
      return r.abort();
    });
    const prompt = page.getByRole('dialog', { name: 'Discard what you entered?' });
    const vh = page.viewportSize()!.height;
    const drag = async (dlg: Locator, dist: number) => {
      const h = await dlg.locator('[class*="sheetHandle"]').first().boundingBox();
      const x = h!.x + h!.width / 2;
      const y = h!.y + h!.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      for (let i = 1; i <= 12; i++) await page.mouse.move(x, y + (i * dist) / 12);
      await page.mouse.up();
      await page.waitForTimeout(900);
    };
    const footerInView = async (dlg: Locator, names: Array<string>) => {
      const out: Record<string, boolean> = {};
      for (const n of names) {
        const bb = await dlg.getByRole('button', { name: n, exact: true }).last().boundingBox().catch(() => null);
        out[n] = Boolean(bb && bb.y >= 0 && bb.y + bb.height <= vh + 1);
      }
      return out;
    };
    const cases = [
      { key: 'allergy', title: 'Add allergy', dist: 160, open: () => page.getByRole('region', { name: 'Safety alerts' }).getByRole('button', { name: 'Record' }).click(), input: (d: Locator) => d.getByRole('searchbox', { name: 'Search allergens' }), text: 'Zzvi typed' },
      { key: 'immunization', title: 'Add immunization', dist: 480, open: () => page.getByRole('button', { name: 'Add immunization' }).first().click(), input: (d: Locator) => d.getByPlaceholder('Filter vaccines'), text: 'Zzvi' },
    ];
    const rows: Array<Record<string, unknown>> = [];
    for (const c of cases) {
      await app.goto(`/patient/${p.uuid}/summary`);
      await page.waitForTimeout(1500);
      const dlg = page.getByRole('dialog', { name: c.title });
      await c.open();
      await dlg.waitFor({ timeout: 20_000 });
      await page.waitForTimeout(900);
      await c.input(dlg).fill(c.text);
      await page.waitForTimeout(800);
      const box0 = await dlg.boundingBox();
      // 1. long drag -> prompt -> Keep editing
      await drag(dlg, c.dist);
      const asked = await prompt.isVisible().catch(() => false);
      const styleDuringPrompt = await dlg.evaluate((d) => (d as HTMLElement).getAttribute('style')).catch(() => null);
      const boxDuringPrompt = await dlg.boundingBox().catch(() => null);
      if (asked) await prompt.getByRole('button', { name: 'Keep editing' }).click();
      await page.waitForTimeout(1200);
      const box1 = await dlg.boundingBox();
      const style1 = await dlg.evaluate((d) => (d as HTMLElement).getAttribute('style')).catch(() => null);
      const kept = await c.input(dlg).inputValue().catch(() => null);
      const foot = await footerInView(dlg, ['Cancel', 'Save']);
      const s1 = await shot(page, cfg, `v20-drag-${c.key}-${c.dist}-kept`);
      // 2. short drag (40 px): springs back, no prompt
      await drag(dlg, 40);
      const shortAsked = await prompt.isVisible().catch(() => false);
      if (shortAsked) await prompt.getByRole('button', { name: 'Keep editing' }).click();
      const box2 = await dlg.boundingBox().catch(() => null);
      // 3. long drag -> Discard closes
      await drag(dlg, c.dist);
      const asked2 = await prompt.isVisible().catch(() => false);
      if (asked2) await prompt.getByRole('button', { name: 'Discard', exact: true }).click();
      await page.waitForTimeout(1000);
      const closedByDiscard = !(await dlg.isVisible().catch(() => false));
      const s3 = await shot(page, cfg, `v20-drag-${c.key}-${c.dist}-after-discard`);
      const style3 = await dlg.evaluate((d) => (d as HTMLElement).getAttribute('style')).catch(() => null);
      const box3 = await dlg.boundingBox().catch(() => null);
      if (!closedByDiscard) {
        record({ kind: 'v22-drag-step3', cfg, key: c.key, asked2, closedByDiscard, style3, box3, shot: s3 });
        await page.keyboard.press('Escape');
        await page.waitForTimeout(600);
        if (await prompt.isVisible().catch(() => false)) await prompt.getByRole('button', { name: 'Discard', exact: true }).click();
        await page.waitForTimeout(800);
      }
      // 4. clean sheet: drag closes without a prompt
      await c.open();
      await dlg.waitFor({ timeout: 20_000 });
      await page.waitForTimeout(900);
      await drag(dlg, c.dist);
      const cleanAsked = await prompt.isVisible().catch(() => false);
      const cleanClosed = !(await dlg.isVisible().catch(() => false));
      if (!cleanClosed) await page.keyboard.press('Escape');
      const row = {
        kind: 'v22-drag', cfg, key: c.key, dist: c.dist, vh, asked, styleDuringPrompt, boxDuringPrompt, box0, box1, style1, kept, foot,
        dy: box0 && box1 ? Math.round(box1.y - box0.y) : null, shortAsked, shortDy: box0 && box2 ? Math.round(box2.y - box0.y) : null,
        asked2, closedByDiscard, cleanAsked, cleanClosed, shot: s1,
      };
      rows.push(row);
      record(row);
      const chk = (ok: boolean, what: string) => expect.soft(ok, `${c.key}: ${what}`).toBe(true);
      chk(asked, 'drag asks');
      chk(row.dy !== null && Math.abs(row.dy) <= 4, `sheet back at open y (dy ${row.dy})`);
      chk(/--drag:\s*0px/.test(style1 ?? '--drag: 0px') || !/--drag/.test(style1 ?? ''), `style ${style1}`);
      chk(kept === c.text, `text kept (${kept})`);
      chk(foot.Cancel && foot.Save, `Cancel / Save in view ${JSON.stringify(foot)}`);
      chk(!shortAsked && row.shortDy !== null && Math.abs(row.shortDy) <= 4, `short drag springs back (asked ${shortAsked}, dy ${row.shortDy})`);
      chk(asked2 && closedByDiscard, 'Discard closes');
      chk(!cleanAsked && cleanClosed, 'clean sheet: drag closes, no prompt');
    }
    expect.soft(writes, 'no writes').toEqual([]);
  });
});

test.describe('verify20 BUG-0123 probe: second drag after Keep editing @v22drag2', () => {
  test.beforeEach(async ({}, info) => {
    test.skip(![LIGHT, DARK].includes(info.project.name), '390x844 light + 360x800 dark');
  });
  test.afterAll(async () => {
    const api = await adminApi();
    await cleanAll(api);
    await api.dispose();
  });
  test('Add allergy: drag -> Keep editing -> drag again (with / without a wait, short drag between) -> asks?', async ({ page, app, api }, info) => {
    test.setTimeout(400_000);
    const cfg = cfgOf(info);
    const p = await restPatient(api, { visit: true });
    await page.route('**/ws/**', (r) => (r.request().method() === 'GET' || /\/session(\?|$)|conceptreferences|appointments\/search/.test(r.request().url()) ? r.fallback() : r.abort()));
    const prompt = page.getByRole('dialog', { name: 'Discard what you entered?' });
    const drag = async (dlg: Locator, dist: number, how: 'mouse' | 'touch' = 'mouse') => {
      const h = await dlg.locator('[class*="sheetHandle"]').first().boundingBox();
      const x = h!.x + h!.width / 2;
      const y = h!.y + h!.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      for (let i = 1; i <= 12; i++) await page.mouse.move(x, y + (i * dist) / 12);
      await page.mouse.up();
      await page.waitForTimeout(900);
    };
    const rows: Array<Record<string, unknown>> = [];
    for (const seq of [
      { id: 'long-keep-long', waitMs: 0, short: false },
      { id: 'long-keep-wait2s-long', waitMs: 2000, short: false },
      { id: 'long-keep-short-long', waitMs: 0, short: true },
      { id: 'long-keep-X', waitMs: 0, short: false, x: true },
    ] as Array<{ id: string; waitMs: number; short: boolean; x?: boolean }>) {
      await app.goto(`/patient/${p.uuid}/summary`);
      await page.waitForTimeout(1500);
      const dlg = page.getByRole('dialog', { name: 'Add allergy' });
      await page.getByRole('region', { name: 'Safety alerts' }).getByRole('button', { name: 'Record' }).click();
      await dlg.waitFor({ timeout: 20_000 });
      await page.waitForTimeout(900);
      await dlg.getByRole('searchbox', { name: 'Search allergens' }).fill('Zzvi typed');
      await page.waitForTimeout(600);
      await drag(dlg, 160);
      const asked1 = await prompt.isVisible().catch(() => false);
      if (asked1) await prompt.getByRole('button', { name: 'Keep editing' }).click();
      await page.waitForTimeout(800 + seq.waitMs);
      const cls = await dlg.evaluate((d) => (d as HTMLElement).className.replace(/-esm-agenticmrs-ui__kit__/g, '').replace(/___\w+/g, '')).catch(() => null);
      let shortAsked = null as boolean | null;
      if (seq.short) {
        await drag(dlg, 40);
        shortAsked = await prompt.isVisible().catch(() => false);
      }
      let asked2 = false;
      if (seq.x) {
        await dlg.getByRole('button', { name: 'Close' }).first().click();
        await page.waitForTimeout(800);
        asked2 = await prompt.isVisible().catch(() => false);
      } else {
        await drag(dlg, 160);
        asked2 = await prompt.isVisible().catch(() => false);
      }
      const style2 = await dlg.evaluate((d) => (d as HTMLElement).getAttribute('style')).catch(() => null);
      const s = await shot(page, cfg, `v20-drag2-${seq.id}`);
      // a third drag, for the record
      let asked3: boolean | null = null;
      if (!asked2 && !seq.x) {
        await drag(dlg, 160);
        asked3 = await prompt.isVisible().catch(() => false);
      }
      let discardClosed: boolean | null = null;
      if (await prompt.isVisible().catch(() => false)) {
        await prompt.getByRole('button', { name: 'Discard', exact: true }).click();
        await page.waitForTimeout(1000);
        discardClosed = !(await dlg.isVisible().catch(() => false));
      }
      const row = { kind: 'v22-drag2', cfg, seq: seq.id, asked1, cls, shortAsked, asked2, asked3, discardClosed, style2, shot: s };
      rows.push(row);
      record(row);
      if (await prompt.isVisible().catch(() => false)) await prompt.getByRole('button', { name: 'Discard', exact: true }).click();
      await page.keyboard.press('Escape');
      await page.waitForTimeout(500);
      if (await prompt.isVisible().catch(() => false)) await prompt.getByRole('button', { name: 'Discard', exact: true }).click();
    }
    for (const r of rows) expect.soft(r.asked2, `${r.seq}: second close attempt asks`).toBe(true);
    for (const r of rows) expect.soft(r.discardClosed, `${r.seq}: Discard closes`).toBe(true);
  });
});
