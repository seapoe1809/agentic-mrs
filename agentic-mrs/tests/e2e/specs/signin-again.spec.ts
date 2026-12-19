/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// Maintained spec (TASK-0068): was ui-tester-verify20-signin.spec.ts. Output: tests/e2e/artifacts/$E2E_RUN (default latest), see fixtures RUN_OUT.
/**
 * ui-tester, verification round 19 (bundle agenticmrs-esm-agenticmrs-ui-2830d26f943c, deployed 2026-12-18T05:42:52Z;
 * roles rolled back to pre-TASK-0057 at 05:35Z).
 *   BUG-0120 Add allergy after "Sign in again to save": no "already recorded" on its own save, Save enabled, one allergy
 *            (summary: 390 light + 360 dark; Allergies screen: 390 light).
 *   BUG-0121 note read-back 401 -> sign in as the SAME user: session location stays Outpatient Clinic, second POST body
 *            identical (incl. location), "Saved. It reached the server the first time.", Today "This location (Outpatient
 *            Clinic)". DIFFERENT user: "Where are you working?" step in the sheet (pick / Not now).
 *   BUG-0122 cold start without a session (never / ended + reload) on /today, a summary link and /spa/home: app sign-in
 *            page with returnToUrl, location step, back to the deep link; no "Sign in again" sheet.
 *   BUG-0130 queue add read-back 401 -> sign in -> queues still listed, Add enabled, retry -> one entry; immunization 401:
 *            location unchanged.
 *   Regression: VERIFY16 BUG-0103 rows (Today session ended -> sheet; /spa/home without session phone + desktop; Full
 *            system from the phone menu with an ended session).
 * Techniques as VERIFY16/18: first POST reaches the server and its reply is dropped; for 401 the cookies are cleared right
 * after it. Generated "Ivo Zzvh<base36><digit>9" patients only, voided at the end. Results: artifacts/ut-verify19/.
 */
import * as fs from 'fs';
import * as path from 'path';
import { ARTIFACTS, RUN_OUT, AxeBuilder, BASE, FHIR, LOCATION, REST, SPA, adminApi, credentials, expect, signIn, test, type APIRequestContext, type BrowserContext, type Page } from '../fixtures';
import { assertSynthetic } from '../data';

// VERIFY20 copy (BUG-0150 live verify, bundle 991a1e0c40da): run with --grep "N21|D21". Prefix Zzvk.
const OUT = path.join(RUN_OUT, 'signin-again');
const FILED_UNDER = /It is saved under (.+?), who was signed in then\./;
const FIRST_VERSION = /The first version was saved under (.+?), who was signed in then\. Your later changes were not saved/;
const PREFIX = 'Zzvk';
const SPA_PATH = '/openmrs/spa/agenticmrs';
const IDGEN_SOURCE = '8549f706-7e85-4c1d-9424-217d50a2988b';
const OPENMRS_ID = '05a29f94-c0ed-11e2-94be-8c13b969e334';
const FACILITY_VISIT = '7b0f5697-27e3-40c4-8bae-f4049abfb4ed';
const OUTPATIENT_NAME = 'Outpatient Clinic';
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SAVED_FIRST = 'Saved. It reached the server the first time.';
const LATER_NOT_SAVED = /later changes were not saved/i;
const CONFLICT = /could not confirm|was not sent again/i;
const SERVER_TEXT =
  /Duplicate entry|ConstraintViolation|Exception|hibernate|\bSQL\b|stack ?trace|\bat (org|java|sun)\.|already associated with the session|visitCannotOverlap|duplicateAllergen|queue\.entry\.error|error\.detail/i;
const ADMIN = credentials('admin');
const LIGHT = 'phone-390x844-light';
const DARK = 'phone-360x800-dark';

const RUN = process.env.V19_RUN ?? new Date().toISOString().slice(0, 19);
const record = (row: Record<string, unknown>) => {
  fs.mkdirSync(OUT, { recursive: true });
  fs.appendFileSync(path.join(OUT, 'results.jsonl'), JSON.stringify({ run: RUN, at: new Date().toISOString(), ...row }) + '\n');
  console.log(`UTV19 ${JSON.stringify(row).slice(0, 2500)}`);
};
const cfgOf = (info: { project: { name: string } }) => info.project.name.replace('phone-', '');
const lightOnly = (info: { project: { name: string } }) => test.skip(info.project.name !== LIGHT, '390x844 light only');
async function shot(page: Page, cfg: string, name: string) {
  const file = path.join(OUT, 'screens', cfg, `${name}.png`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await page.screenshot({ path: file }).catch(() => undefined);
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
const spaNav = async (page: Page, p: string) =>
  page.evaluate((u) => {
    const idx = ((window.history.state as { idx?: number } | null)?.idx ?? 0) + 1;
    window.history.pushState({ usr: null, key: Math.random().toString(36).slice(2, 10), idx }, '', u);
    window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
  }, `${SPA_PATH}${p}`);
const visibleDialogs = (page: Page) =>
  page
    .evaluate(() =>
      [...document.querySelectorAll('[role="dialog"]')]
        .filter((d) => (d as HTMLElement).getBoundingClientRect().height > 0)
        .map((d) => (document.getElementById(d.getAttribute('aria-labelledby') ?? '')?.textContent ?? d.getAttribute('aria-label') ?? '').trim()),
    )
    .catch(() => [] as Array<string>);
async function sessionOf(ctx: BrowserContext) {
  const s = await (await ctx.request.get(`${REST}/session?v=custom:(authenticated,user:(username),sessionLocation:(uuid,display))`)).json().catch(() => ({}));
  return { authenticated: s.authenticated ?? null, user: s.user?.username ?? null, location: s.sessionLocation?.display ?? null };
}
/** SPA-navigates to Today and reads the scope chip "This location (<name>)". */
async function todayLocation(page: Page): Promise<string> {
  await spaNav(page, '/today');
  const chip = page.getByRole('button', { name: /^This location/ }).first();
  await chip.waitFor({ timeout: 30_000 }).catch(() => undefined);
  await page.waitForTimeout(1500);
  return (await chip.innerText().catch(() => '<none>')).replace(/\s+/g, ' ').trim();
}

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
const serverTextSeen = async (page: Page) => (await seenTexts(page)).filter((t) => SERVER_TEXT.test(t)).map((t) => t.replace(/\s+/g, ' ').slice(0, 200));
const conflictTextSeen = async (page: Page) => (await seenTexts(page)).filter((t) => CONFLICT.test(t) && t.length < 400).map((t) => t.replace(/\s+/g, ' ').slice(0, 200));
const toastsSeen = async (page: Page, re: RegExp) => [...new Set((await seenTexts(page)).filter((t) => t.length < 200 && re.test(t)))].slice(0, 8);

// ---------------- lost reply harness (VERIFY18) ----------------
interface PostRec {
  url: string;
  body: any;
  status: number | null;
  reply: string;
  lost: boolean;
  uuids: Array<string>;
}
interface Lost {
  posts: Array<PostRec>;
  verifies: Array<{ url: string; method: string; status: number | string }>;
  uuid: () => string;
  stop: () => Promise<void>;
}
let current: Lost | null = null;
const uuidKeys = (raw: string) => [...raw.matchAll(/"uuid"\s*:\s*"([0-9a-fA-F-]{36})"/g)].map((m) => m[1]);
/** First POST matching `post` reaches the server, its reply is dropped and the cookies are cleared (the session ends). */
async function arm401(page: Page, post: RegExp, opts: { verify?: (url: string, method: string) => boolean; uuidOf?: (b: any, raw: string) => string } = {}): Promise<Lost> {
  const posts: Array<PostRec> = [];
  const verifies: Lost['verifies'] = [];
  let uuid = '';
  const uuidOf = opts.uuidOf ?? ((b: any, raw: string) => b?.uuid ?? uuidKeys(raw)[0] ?? '');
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
      if (!uuid) uuid = uuidOf(body, raw);
      const first = posts.length === 0;
      let r;
      try {
        r = await route.fetch();
      } catch (e) {
        posts.push({ url: url.replace(BASE, ''), body, status: null, reply: String(e).slice(0, 200), lost: first, uuids: uuidKeys(raw) });
        return route.abort('failed');
      }
      posts.push({ url: url.replace(BASE, ''), body, status: r.status(), reply: (await r.text()).slice(0, 300), lost: first, uuids: uuidKeys(raw) });
      if (first) {
        await page.context().clearCookies();
        return route.abort('failed');
      }
      return route.fulfill({ response: r });
    }
    if (posts.length && isVerify(url, method)) {
      const r = await route.fetch();
      verifies.push({ url: url.replace(BASE, ''), method, status: r.status() });
      return route.fulfill({ response: r });
    }
    return route.fallback();
  };
  await page.route('**/ws/**', handler);
  current = { posts, verifies, uuid: () => uuid, stop: () => page.unroute('**/ws/**', handler) };
  return current;
}
const sameUuids = (l: Lost) => l.posts.length >= 2 && l.posts[0].uuids.length > 0 && l.posts.every((p) => JSON.stringify([...p.uuids].sort()) === JSON.stringify([...l.posts[0].uuids].sort()));
const postsLine = (l: Lost) => l.posts.map((x) => `${x.status}${x.lost ? ' (reply lost)' : ' ' + x.reply.slice(0, 70).replace(/\s+/g, ' ')}`);
const verLine = (l: Lost) => l.verifies.map((v) => `${v.status} ${v.method} ${v.url.replace(/\/ws\/(rest\/v1|fhir2\/R4)/, '').slice(0, 70)}`);
const flat = (o: any, pre = ''): Record<string, string> =>
  Object.entries(o ?? {}).reduce((a, [k, v]) => (v && typeof v === 'object' ? { ...a, ...flat(v, `${pre}${k}.`) } : { ...a, [`${pre}${k}`]: String(v) }), {} as Record<string, string>);
const bodyDiff = (l: Lost) => {
  const f0 = flat(l.posts[0]?.body);
  const f1 = flat(l.posts[1]?.body);
  return l.posts.length < 2 ? [] : [...new Set([...Object.keys(f0), ...Object.keys(f1)])].filter((k) => f0[k] !== f1[k]).map((k) => `${k}: ${f0[k]} -> ${f1[k]}`);
};

/**
 * "Sign in again to save" opens over the screen; sign in as `who`. When the sheet then shows "Where are you working?",
 * `pick` chooses a location by name, or 'notnow' closes it. Returns what was seen.
 */
async function reauth(page: Page, cfg: string, id: string, url0: string, who = ADMIN, pick: string | 'notnow' = OUTPATIENT_NAME): Promise<Record<string, any>> {
  const sheet = page.getByRole('dialog', { name: 'Sign in again to save' });
  await Promise.race([sheet.waitFor({ timeout: 25_000 }).catch(() => undefined), page.waitForURL((u) => u.toString() !== url0, { timeout: 25_000 }).catch(() => undefined)]);
  await page.waitForTimeout(2000);
  const early = { url: page.url().replace(SPA, ''), sameUrl: page.url() === url0, sheet: await sheet.isVisible().catch(() => false) };
  await shot(page, cfg, `${id}-401`);
  expect(early.sameUrl, 'stays on the same screen').toBe(true);
  await expect(sheet).toBeVisible({ timeout: 5000 });
  const sheetAxe = await axe(page);
  await sheet.getByLabel('Username').fill(who.user);
  await sheet.getByLabel('Password').fill(who.pass);
  await sheet.getByRole('button', { name: 'Sign in' }).click();
  const loc = page.getByRole('dialog', { name: 'Where are you working?' });
  await Promise.race([expect(sheet).toBeHidden({ timeout: 20_000 }).catch(() => undefined), loc.waitFor({ timeout: 20_000 }).catch(() => undefined)]);
  await page.waitForTimeout(1200);
  const out: Record<string, any> = { early, sheetAxe, locationStep: await loc.isVisible().catch(() => false) };
  if (out.locationStep) {
    out.locationStepText = (await loc.innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 400);
    await shot(page, cfg, `${id}-where-working`);
    out.locationStepAxe = await axe(page);
    if (pick === 'notnow') await loc.getByRole('button', { name: 'Not now' }).click();
    else await loc.getByRole('button', { name: new RegExp(`^${pick}`) }).first().click();
    await expect(loc).toBeHidden({ timeout: 20_000 });
  }
  await expect(sheet).toBeHidden({ timeout: 5_000 });
  await page.waitForTimeout(1500);
  out.toasts = await toastsSeen(page, /^Signed in/);
  out.sessionAfterSignIn = await sessionOf(page.context());
  return out;
}

// ---------------- generated patients + cleanup ----------------
interface Pt {
  uuid: string;
  name: string;
  visit?: string;
}
let seq = 0;
const toClean = new Set<string>();
async function restPatient(api: APIRequestContext, o: { visit?: boolean } = {}): Promise<Pt> {
  const family = `${PREFIX}${Date.now().toString(36)}${seq++ % 10}9`;
  const name = `Ivo ${family}`;
  assertSynthetic({ name });
  const oid = (await (await api.post(`${REST}/idgen/identifiersource/${IDGEN_SOURCE}/identifier`, { data: {} })).json()).identifier;
  const pr = await api.post(`${REST}/patient`, {
    data: { person: { names: [{ givenName: 'Ivo', familyName: family }], gender: 'M', birthdate: '1981-05-04' }, identifiers: [{ identifier: oid, identifierType: OPENMRS_ID, location: LOCATION, preferred: true }] },
  });
  expect(pr.ok(), `patient ${pr.status()}`).toBeTruthy();
  const uuid = (await pr.json()).uuid as string;
  toClean.add(uuid);
  let visit: string | undefined;
  if (o.visit) {
    const v = await api.post(`${REST}/visit`, { data: { patient: uuid, visitType: FACILITY_VISIT, location: LOCATION, startDatetime: new Date(Date.now() - 120_000).toISOString().replace('Z', '+0000') } });
    expect(v.ok(), `visit ${v.status()}`).toBeTruthy();
    visit = (await v.json()).uuid;
  }
  return { uuid, name, visit };
}
async function voidPatient(api: APIRequestContext, uuid: string): Promise<Array<string>> {
  const done: Array<string> = [];
  const p = await j(api, `${REST}/patient/${uuid}?v=custom:(person:(display))`);
  const disp: string = p?.person?.display ?? '';
  if (!/\d/.test(disp) || !disp.includes(PREFIX)) return [`refused: "${disp}" is not a ${PREFIX} test patient`];
  for (const e of (await j(api, `${REST}/queue-entry?isEnded=false&patient=${uuid}&v=custom:(uuid)`)).results ?? []) {
    done.push(`end queue ${(await api.post(`${REST}/queue-entry/${e.uuid}`, { data: { endedAt: new Date().toISOString() } })).status()}`);
  }
  for (const e of (await j(api, `${REST}/queue-entry?patient=${uuid}&v=custom:(uuid,voided)`)).results ?? []) {
    if (!e.voided) done.push(`void queue ${(await api.delete(`${REST}/queue-entry/${e.uuid}`)).status()}`);
  }
  for (const a of (await j(api, `${REST}/patient/${uuid}/allergy?v=custom:(uuid)`)).results ?? []) {
    done.push(`void allergy ${(await api.delete(`${REST}/patient/${uuid}/allergy/${a.uuid}`)).status()}`);
  }
  const fhirImm = await j(api, `${FHIR}/Immunization?patient=${uuid}&_count=50`);
  for (const e of fhirImm.entry ?? []) done.push(`delete immunization ${(await api.delete(`${FHIR}/Immunization/${e.resource.id}`)).status()}`);
  for (const o of (await j(api, `${REST}/obs?patient=${uuid}&v=custom:(uuid,voided)&limit=100`)).results ?? []) {
    if (!o.voided) done.push(`void obs ${(await api.delete(`${REST}/obs/${o.uuid}`)).status()}`);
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
const encounters = async (api: APIRequestContext, p: string) =>
  ((await j(api, `${REST}/encounter?patient=${p}&v=custom:(uuid,voided,location:(display),obs:(uuid),encounterProviders:(provider:(display)))`)).results ?? []).filter((e: any) => !e.voided);

// ================================================================================================================
test.describe('verify19: BUG-0120 / 0121 / 0122 / 0130 + BUG-0103 regression', () => {
  test.beforeEach(async ({ page }, info) => {
    test.skip(![LIGHT, DARK].includes(info.project.name), 'runs at 390x844 light and 360x800 dark');
    await watchTexts(page);
    current = null;
  });
  test.afterEach(async ({ page }, info) => {
    if (info.status !== info.expectedStatus) {
      await shot(page, cfgOf(info), `FAILED-${info.title.split(' ')[0]}`);
      record({
        kind: 'failed', cfg: cfgOf(info), id: info.title, error: (info.error?.message ?? '').replace(/\u001b\[[0-9;]*m/g, '').slice(0, 500), url: page.url().replace(SPA, ''),
        posts: current ? postsLine(current) : [], verifies: current ? verLine(current) : [], bodyDiff: current ? bodyDiff(current) : [],
        texts: (await seenTexts(page)).filter((t) => t.length < 220 && /saved|not |try|error|sign|added|location|working|recorded/i.test(t)).slice(-25),
      });
    }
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

  // ------------------------------------------------------------------ server default location (context for 0121/0130)
  test('P0 probe: location a fresh server session starts at; admin default location property', async ({ api, playwright }, info) => {
    lightOnly(info);
    const fresh = await playwright.request.newContext({ extraHTTPHeaders: { Authorization: 'Basic ' + Buffer.from(`${ADMIN.user}:${ADMIN.pass}`).toString('base64') } });
    const s = await (await fresh.get(`${REST}/session?v=custom:(sessionLocation:(display),user:(uuid,userProperties))`)).json();
    await fresh.dispose();
    const locs = ((await j(api, `${REST}/location?tag=Login%20Location&v=custom:(uuid,display)`)).results ?? []).map((l: any) => l.display);
    const im = await (await api.get(`${BASE}/spa/importmap.json`)).text().catch(() => '');
    const bundle = (im.match(/agenticmrs-esm-agenticmrs-ui-[0-9a-f]{12}/) ?? [''])[0];
    record({ kind: 'probe', id: 'P0 bundle', bundle });
    expect(bundle).toBe('agenticmrs-esm-agenticmrs-ui-2830d26f943c');
    record({ kind: 'probe', id: 'P0 server default location', freshSessionLocation: s.sessionLocation?.display ?? null, adminDefaultLocation: s.user?.userProperties?.defaultLocation ?? null, loginLocations: locs });
  });

  // ------------------------------------------------------------------ BUG-0121: note, same user
  test('N21 note read-back 401 -> sign in as the same user -> location kept, same body, first-time toast, one note', async ({ page, app, api }, info) => {
    test.setTimeout(220_000);
    const cfg = cfgOf(info);
    const p = await restPatient(api, { visit: true });
    await app.goto(`/patient/${p.uuid}/notes/new`);
    await page.getByLabel('Assessment', { exact: true }).fill('Zzvh assessment 19 reauth');
    await expect(page.getByRole('button', { name: 'Save note' })).toBeEnabled({ timeout: 20_000 });
    const before = await sessionOf(page.context());
    const lost = await arm401(page, /\/ws\/rest\/v1\/encounter$/);
    const url0 = page.url();
    await page.getByRole('button', { name: 'Save note' }).click();
    const ra = await reauth(page, cfg, 'N21', url0);
    const kept = await page.getByLabel('Assessment', { exact: true }).inputValue();
    await shot(page, cfg, 'N21-after-sign-in');
    await page.getByRole('button', { name: 'Save note' }).click();
    await page.waitForTimeout(6000);
    await shot(page, cfg, 'N21-saved');
    const toasts = await toastsSeen(page, /^(Saved\.|Signed in\.|Note saved|The first version)/);
    const diff = bodyDiff(lost);
    const encs = await encounters(api, p.uuid);
    const todayChip = await todayLocation(page);
    await shot(page, cfg, 'N21-today');
    const row = { kind: 'check', cfg, id: 'N21 note 401 same user', before, ...ra, kept, toasts, bodyDiff: diff, posts: postsLine(lost), verifies: verLine(lost), sameUuids: sameUuids(lost), server: encs.map((e: any) => `${e.uuid}@${e.location?.display}:obs${e.obs.length}`), todayChip };
    await lost.stop();
    await finish(page, row);
    expect(before.location).toBe(OUTPATIENT_NAME);
    expect(lost.verifies[0]?.status, 'read-back got a real 401').toBe(401);
    expect(ra.locationStep, 'same user: no location step').toBe(false);
    expect(ra.sessionAfterSignIn.location, 'session location kept').toBe(OUTPATIENT_NAME);
    expect(kept).toBe('Zzvh assessment 19 reauth');
    expect.soft(diff, 'second POST body identical').toEqual([]);
    expect.soft(toasts.some((t) => t.startsWith(SAVED_FIRST)), `toast "${SAVED_FIRST}"`).toBe(true);
    expect.soft(toasts.some((t) => LATER_NOT_SAVED.test(t)), 'no "later changes were not saved"').toBe(false);
    expect.soft(toasts.some((t) => FILED_UNDER.test(t)), 'same user: no "saved under" sentence').toBe(false);
    expect(encs.length, 'one note').toBe(1);
    expect(encs[0].uuid).toBe(lost.uuid());
    expect(lost.posts.length === 1 || sameUuids(lost)).toBe(true);
    expect.soft(todayChip, 'Today still Outpatient Clinic').toBe(`This location (${OUTPATIENT_NAME})`);
    expect.soft(ra.sheetAxe, 'axe on the sign-in sheet').toEqual([]);
  });

  // ------------------------------------------------------------------ BUG-0121: different user
  for (const how of ['pick', 'notnow', 'edit'] as const) {
    test(`D21-${how} note read-back 401 -> sign in as a DIFFERENT user -> "Where are you working?" (${how})`, async ({ page, app, api }, info) => {
      test.setTimeout(220_000);
      lightOnly(info);
      const cfg = cfgOf(info);
      const other = credentials('physician');
      const p = await restPatient(api, { visit: true });
      await app.goto(`/patient/${p.uuid}/notes/new`);
      await page.getByLabel('Assessment', { exact: true }).fill(`Zzvh assessment 19 other user ${how}`);
      await expect(page.getByRole('button', { name: 'Save note' })).toBeEnabled({ timeout: 20_000 });
      const lost = await arm401(page, /\/ws\/rest\/v1\/encounter$/);
      const url0 = page.url();
      await page.getByRole('button', { name: 'Save note' }).click();
      const ra = await reauth(page, cfg, `D21-${how}`, url0, other, how === 'notnow' ? 'notnow' : OUTPATIENT_NAME);
      if (how === 'edit') await page.getByLabel('Assessment', { exact: true }).fill(`Zzvk assessment edited after re-sign-in`);
      const warn = await toastsSeen(page, /no work location was chosen/i);
      await shot(page, cfg, `D21-${how}-after-step`);
      let saveToasts: Array<string> = [];
      const saveEnabled = await page.getByRole('button', { name: 'Save note' }).isEnabled().catch(() => false);
      if (saveEnabled) {
        await page.getByRole('button', { name: 'Save note' }).click();
        await page.waitForTimeout(6000);
        saveToasts = await toastsSeen(page, /^(Saved\.|Note saved|The first version|Note not saved|Not saved)/);
      }
      await shot(page, cfg, `D21-${how}-saved`);
      const encs = await encounters(api, p.uuid);
      const providers = encs.flatMap((e: any) => (e.encounterProviders ?? []).map((x: any) => x.provider?.display));
      const row = { kind: 'check', cfg, id: `D21 note 401 different user (${how})`, providers, ...ra, warnToast: warn, saveEnabled, saveToasts, bodyDiff: bodyDiff(lost), posts: postsLine(lost), verifies: verLine(lost), sameUuids: sameUuids(lost), server: encs.map((e: any) => `${e.uuid}@${e.location?.display}:obs${e.obs.length}`), url: page.url().replace(SPA, '') };
      await lost.stop();
      await finish(page, row);
      expect(ra.sessionAfterSignIn.user, 'other user signed in').toBe(other.user);
      expect(ra.locationStep, '"Where are you working?" appears').toBe(true);
      expect.soft(ra.locationStepText, 'says the earlier location').toContain(`Before, it was ${OUTPATIENT_NAME}.`);
      expect.soft(ra.locationStepAxe ?? [], 'axe on the location step').toEqual([]);
      // BUG-0150
      if (how === 'edit') {
        expect.soft(saveToasts.some((t) => FIRST_VERSION.test(t)), `edit: "The first version was saved under ..." ${JSON.stringify(saveToasts)}`).toBe(true);
      } else {
        expect.soft(saveToasts.some((t) => t.startsWith(SAVED_FIRST) && FILED_UNDER.test(t)), `"${SAVED_FIRST} It is saved under ..." ${JSON.stringify(saveToasts)}`).toBe(true);
        expect.soft(saveToasts.some((t) => LATER_NOT_SAVED.test(t)), `no "later changes were not saved" ${JSON.stringify(saveToasts)}`).toBe(false);
      }
      if (how !== 'notnow') expect(ra.sessionAfterSignIn.location).toBe(OUTPATIENT_NAME);
      else expect.soft(warn.length, 'warning toast "no work location was chosen"').toBeGreaterThan(0);
      expect(encs.length, 'one note').toBe(1);
      expect(encs[0].uuid).toBe(lost.uuid());
    });
  }

  // ------------------------------------------------------------------ BUG-0120: allergy (summary + Allergies screen)
  for (const where of ['summary', 'allergies'] as const) {
    test(`A20-${where} Add allergy read-back 401 -> sign in -> no "already recorded", Save enabled -> first-time toast, one allergy`, async ({ page, app, api }, info) => {
      test.setTimeout(220_000);
      if (where === 'allergies') lightOnly(info);
      const cfg = cfgOf(info);
      const p = await restPatient(api, { visit: true });
      await app.goto(`/patient/${p.uuid}/${where}`);
      if (where === 'summary') await page.getByRole('region', { name: 'Safety alerts' }).getByRole('button', { name: 'Record' }).click();
      else await page.getByRole('button', { name: 'Add allergy' }).first().click();
      const sheet = page.getByRole('dialog', { name: 'Add allergy' });
      await expect(sheet).toBeVisible();
      const allergen = `Zzvh peanut ${Date.now().toString(36)}`;
      await sheet.getByRole('searchbox', { name: 'Search allergens' }).fill(allergen);
      await sheet.getByRole('button', { name: `Use "${allergen}" as written` }).click();
      const cat = sheet.getByRole('radiogroup', { name: 'Category' });
      if (await cat.count()) await cat.getByRole('radio', { name: 'Food' }).click();
      await sheet.getByRole('radio', { name: 'Mild' }).click();
      const lost = await arm401(page, /\/ws\/rest\/v1\/patient\/[^/]+\/allergy$/);
      const url0 = page.url();
      await sheet.getByRole('button', { name: 'Save', exact: true }).click();
      const ra = await reauth(page, cfg, `A20-${where}`, url0);
      const allergyKept = await sheet.isVisible().catch(() => false);
      const t0 = Date.now();
      const samples: Array<string> = [];
      let everWarn = false;
      for (let i = 0; i < 8; i++) {
        const txt = (await sheet.innerText().catch(() => '')).replace(/\s+/g, ' ');
        const en = await sheet.getByRole('button', { name: 'Save', exact: true }).isEnabled().catch(() => false);
        everWarn ||= /already recorded/i.test(txt);
        samples.push(`${Date.now() - t0}ms save=${en ? 'on' : 'off'} warn=${/already recorded/i.test(txt)}`);
        await page.waitForTimeout(500);
      }
      const saveEnabled = await sheet.getByRole('button', { name: 'Save', exact: true }).isEnabled().catch(() => false);
      await shot(page, cfg, `A20-${where}-after-sign-in`);
      if (saveEnabled) {
        await sheet.getByRole('button', { name: 'Save', exact: true }).click();
        await waitText(page, SAVED_FIRST).catch(() => undefined);
        await expect(sheet).toBeHidden({ timeout: 15_000 }).catch(() => undefined);
      }
      await page.waitForTimeout(800);
      await shot(page, cfg, `A20-${where}-after-save`);
      const toasts = await toastsSeen(page, /^(Saved\.|Allergy saved|Allergy not saved)/);
      const server = ((await j(api, `${REST}/patient/${p.uuid}/allergy?v=custom:(uuid,voided)`)).results ?? []).filter((x: any) => !x.voided);
      const row = { kind: 'check', cfg, id: `A20 ${where} allergy 401`, ...ra, allergyKept, samples, everWarn, saveEnabled, toasts, posts: postsLine(lost), verifies: verLine(lost), sameUuids: sameUuids(lost), server: server.map((x: any) => x.uuid) };
      await lost.stop();
      await finish(page, row);
      expect(allergyKept, 'allergy sheet kept').toBe(true);
      expect(ra.sessionAfterSignIn.location).toBe(OUTPATIENT_NAME);
      expect.soft(everWarn, 'no "already recorded" on its own save').toBe(false);
      expect(saveEnabled, 'Save enabled after sign-in').toBe(true);
      expect.soft(toasts.some((t) => t.startsWith(SAVED_FIRST)), `toast "${SAVED_FIRST}"`).toBe(true);
      expect(server.length, 'one allergy').toBe(1);
      expect(server[0].uuid).toBe(lost.uuid());
    });
  }

  // ------------------------------------------------------------------ BUG-0130: queue add + immunization
  test('Q30 queue add read-back 401 -> sign in -> queues listed, Add enabled -> first-time toast, one entry', async ({ page, app, api }, info) => {
    test.setTimeout(220_000);
    lightOnly(info);
    const cfg = cfgOf(info);
    const p = await restPatient(api, { visit: true });
    await app.goto(`/patient/${p.uuid}/summary`);
    await page.getByRole('button', { name: 'Add to queue', exact: true }).first().click();
    const dlg = page.getByRole('dialog', { name: 'Add to queue' });
    await expect(dlg).toBeVisible();
    const add = dlg.getByRole('button', { name: 'Add to queue', exact: true });
    await expect(add).toBeEnabled({ timeout: 20_000 });
    const lost = await arm401(page, /\/ws\/rest\/v1\/visit-queue-entry$/, { uuidOf: (b) => b?.queueEntry?.uuid ?? '' });
    const url0 = page.url();
    await add.click();
    const ra = await reauth(page, cfg, 'Q30', url0);
    await page.waitForTimeout(1500);
    const dialogKept = await dlg.isVisible().catch(() => false);
    const addEnabled = await add.isEnabled().catch(() => false);
    const sheetText = (await dlg.innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 400);
    await shot(page, cfg, 'Q30-after-sign-in');
    if (addEnabled) {
      await add.click();
      await waitText(page, SAVED_FIRST).catch(() => undefined);
      await expect(dlg).toBeHidden({ timeout: 15_000 }).catch(() => undefined);
    }
    await page.waitForTimeout(800);
    await shot(page, cfg, 'Q30-after');
    const toasts = await toastsSeen(page, /^(Saved\.|.{0,60} added to|The patient wasn't added)/);
    const open = ((await j(api, `${REST}/queue-entry?isEnded=false&patient=${p.uuid}&v=custom:(uuid,voided,queue:(display,location:(display)))`)).results ?? []).filter((e: any) => !e.voided);
    const row = { kind: 'check', cfg, id: 'Q30 queue add 401', ...ra, dialogKept, addEnabled, sheetText, toasts, posts: postsLine(lost), verifies: verLine(lost), sameUuids: sameUuids(lost), server: open.map((e: any) => `${e.queue.display}@${e.queue.location?.display}:${e.uuid}`) };
    await lost.stop();
    await finish(page, row);
    expect(ra.sessionAfterSignIn.location).toBe(OUTPATIENT_NAME);
    expect(ra.locationStep).toBe(false);
    expect(dialogKept).toBe(true);
    expect.soft(sheetText, 'queues still listed').not.toMatch(/No queues at this location/);
    expect(addEnabled, 'Add to queue enabled').toBe(true);
    expect.soft(toasts.some((t) => t.startsWith(SAVED_FIRST)), `toast "${SAVED_FIRST}"`).toBe(true);
    expect(open.length, 'one queue entry').toBe(1);
    expect(UUID_V4.test(lost.uuid())).toBe(true);
    expect(open[0].uuid).toBe(lost.uuid());
  });

  test('I30 immunization look 401 -> sign in -> location unchanged, one dose', async ({ page, app, api }, info) => {
    test.setTimeout(200_000);
    lightOnly(info);
    const cfg = cfgOf(info);
    const p = await restPatient(api, { visit: true });
    await app.goto(`/patient/${p.uuid}/summary`);
    await page.getByRole('button', { name: 'Add immunization' }).first().click();
    const dlg = page.getByRole('dialog', { name: 'Add immunization' });
    await expect(dlg).toBeVisible();
    await dlg.getByRole('radiogroup', { name: 'Vaccine' }).getByRole('radio').first().click();
    await dlg.getByLabel('Dose number').fill('1');
    const lost = await arm401(page, /\/ws\/fhir2\/R4\/Immunization$/, { verify: (u, m) => m === 'GET' && u.includes('/Immunization?') && u.includes('patient=') });
    const url0 = page.url();
    await dlg.getByRole('button', { name: 'Save', exact: true }).click();
    const ra = await reauth(page, cfg, 'I30', url0);
    const dialogKept = await dlg.isVisible().catch(() => false);
    await dlg.getByRole('button', { name: 'Save', exact: true }).click();
    await waitText(page, SAVED_FIRST);
    await expect(dlg).toBeHidden({ timeout: 15_000 });
    await page.waitForTimeout(800);
    const list = ((await j(api, `${FHIR}/Immunization?patient=${p.uuid}&_count=50`)).entry ?? []).map((e: any) => e.resource.id);
    const todayChip = await todayLocation(page);
    const row = { kind: 'check', cfg, id: 'I30 immunization 401', ...ra, dialogKept, posts: postsLine(lost), verifies: verLine(lost), server: list, todayChip };
    await lost.stop();
    await finish(page, row);
    expect(ra.sessionAfterSignIn.location).toBe(OUTPATIENT_NAME);
    expect(lost.posts.length, 'look first found it: no 2nd POST').toBe(1);
    expect(list.length, 'one dose').toBe(1);
    expect.soft(todayChip).toBe(`This location (${OUTPATIENT_NAME})`);
  });

  // ------------------------------------------------------------------ BUG-0122: cold start without a session
  test('C22 cold start without a session (never / ended + reload): app sign-in page -> location step -> back to the deep link', async ({ browser, api }, info) => {
    test.setTimeout(1_200_000);
    const cfg = cfgOf(info);
    const p = await restPatient(api, { visit: true });
    const adminUser = (await j(api, `${REST}/session?v=custom:(user:(uuid,userProperties))`)).user;
    const propsBefore = adminUser?.userProperties ?? {};
    const rows: Array<Record<string, any>> = [];
    const targets: Array<[string, string, string]> = [
      ['today', `${SPA_PATH}/today`, `${SPA_PATH}/today`],
      ['summary', `${SPA_PATH}/patient/${p.uuid}/summary`, `${SPA_PATH}/patient/${p.uuid}/summary`],
      ['home', '/openmrs/spa/home', `${SPA_PATH}/today`],
    ];
    try {
      for (const how of ['never', 'ended'] as const) {
        for (const [key, target, expectBack] of targets) {
          const ctx: BrowserContext = await browser.newContext({ viewport: info.project.use.viewport, isMobile: true, hasTouch: true, deviceScaleFactor: 2, serviceWorkers: 'block', baseURL: `${BASE}/`, colorScheme: info.project.use.colorScheme });
          const theme = (info.project.metadata?.theme as string) === 'dark' ? 'dark' : 'light';
          await ctx.addInitScript((th) => {
            try {
              window.localStorage.setItem('agenticmrs.theme', th);
            } catch {
              /* none */
            }
          }, theme);
          const page = await ctx.newPage();
          await watchTexts(page);
          try {
            if (how === 'ended') {
              await signIn(ctx, 'admin');
              await page.goto(`${SPA_PATH}/today`, { timeout: 120_000 });
              await page.locator('main').first().waitFor({ timeout: 60_000 });
              await page.waitForTimeout(2500);
              await ctx.clearCookies();
            }
            await page.goto(target, { timeout: 120_000 });
            await page.waitForURL(/\/agenticmrs\/login/, { timeout: 45_000 }).catch(() => undefined);
            await page.waitForTimeout(3000);
            const u = new URL(page.url());
            const r: Record<string, any> = {
              how, target: key, url: u.pathname, returnToUrl: u.searchParams.get('returnToUrl'),
              reauthSheet: await page.getByRole('dialog', { name: /^Sign in again/ }).count(),
              signInHeading: await page.getByRole('heading', { name: 'Sign in', exact: true }).count(),
            };
            r.shot = await shot(page, cfg, `C22-${how}-${key}-login`);
            if (how === 'never' && key === 'today') r.axe = await axe(page);
            if (r.signInHeading) {
              await page.getByLabel('Username').fill(ADMIN.user);
              await page.getByLabel('Password', { exact: true }).fill(ADMIN.pass);
              await page.getByRole('button', { name: 'Sign in', exact: true }).click();
              const step = page.getByRole('heading', { name: 'Where are you working?' });
              await Promise.race([step.waitFor({ timeout: 20_000 }).catch(() => undefined), page.waitForURL((x) => !x.pathname.includes('/login'), { timeout: 20_000 }).catch(() => undefined)]);
              // admin has a saved default location: the step shows and picks it by itself (TASK-0028 J1.4)
              await page.waitForURL((x) => !x.pathname.includes('/login'), { timeout: 6_000 }).catch(() => undefined);
              r.locationStepOnScreen = page.url().includes('/login') && (await step.isVisible().catch(() => false));
              if (r.locationStepOnScreen) {
                await shot(page, cfg, `C22-${how}-${key}-where`);
                await page.getByRole('button', { name: new RegExp(`^${OUTPATIENT_NAME}`) }).first().click();
              }
              await page.waitForURL((x) => !x.pathname.includes('/login'), { timeout: 30_000 }).catch(() => undefined);
              await page.waitForTimeout(4000);
              r.locationStepSeen = (await seenTexts(page)).some((t) => t.includes('Where are you working?'));
              r.after = { url: new URL(page.url()).pathname, reauthSheet: await page.getByRole('dialog', { name: /^Sign in again/ }).count(), dialogs: await visibleDialogs(page) };
              r.session = await sessionOf(ctx);
              if (key === 'summary') r.patientShown = await page.getByText(p.name).first().isVisible().catch(() => false);
              r.afterShot = await shot(page, cfg, `C22-${how}-${key}-after`);
            }
            r.expectBack = expectBack;
            rows.push(r);
            record({ kind: 'check', cfg, id: 'C22 cold start', ...r });
          } finally {
            await ctx.close();
          }
        }
      }
    } finally {
      const after = (await j(api, `${REST}/session?v=custom:(user:(uuid,userProperties))`)).user?.userProperties ?? {};
      if ((after.defaultLocation ?? null) !== (propsBefore.defaultLocation ?? null) && adminUser?.uuid) {
        const st = (await api.post(`${REST}/user/${adminUser.uuid}`, { data: { userProperties: propsBefore } })).status();
        record({ kind: 'restore', id: 'admin defaultLocation', before: propsBefore.defaultLocation ?? null, after: after.defaultLocation ?? null, status: st });
      }
    }
    for (const r of rows) {
      const tag = `${r.how}/${r.target}`;
      expect.soft(r.url, `${tag}: app sign-in page`).toBe(`${SPA_PATH}/login`);
      expect.soft(r.returnToUrl, `${tag}: returnToUrl`).toBe(r.expectBack);
      expect.soft(r.reauthSheet, `${tag}: no "Sign in again" sheet`).toBe(0);
      expect.soft(r.after?.url, `${tag}: back to the requested page after sign-in`).toBe(r.expectBack);
      expect.soft(r.after?.reauthSheet ?? 1, `${tag}: no sheet after sign-in`).toBe(0);
      expect.soft(r.session?.location ?? null, `${tag}: a work location is set`).not.toBeNull();
      if (r.target === 'summary') expect.soft(r.patientShown, `${tag}: patient summary shown`).toBe(true);
    }
    expect.soft(rows.find((r) => r.axe)?.axe ?? [], 'axe on the sign-in page').toEqual([]);
  });

  // ------------------------------------------------------------------ BUG-0103 regression: Today session ended (sheet as before)
  test('R03 session ends on Today while open: "Sign in again" over Today, sign in -> lists load, location kept', async ({ page, app }, info) => {
    test.setTimeout(240_000);
    const cfg = cfgOf(info);
    await app.goto('/today');
    await page.waitForTimeout(5000);
    await page.context().clearCookies();
    await spaNav(page, '/patients');
    await page.waitForTimeout(1500);
    await spaNav(page, '/today');
    const sheet = page.getByRole('dialog', { name: /^Sign in again/ });
    const shown = await sheet.waitFor({ timeout: 120_000 }).then(() => true).catch(() => false);
    await page.waitForTimeout(1500);
    const at = { url: page.url().replace(SPA, ''), count: await page.getByRole('dialog', { name: /^Sign in again/ }).count(), body: shown ? (await sheet.innerText()).replace(/\s+/g, ' ').slice(0, 300) : '' };
    await shot(page, cfg, 'R03-today-expired');
    const ax = shown ? await axe(page) : [];
    let afterSignIn: Record<string, unknown> = {};
    if (shown) {
      await sheet.getByLabel('Username').fill(ADMIN.user);
      await sheet.getByLabel('Password').fill(ADMIN.pass);
      await sheet.getByRole('button', { name: 'Sign in' }).click();
      await expect(sheet).toBeHidden({ timeout: 20_000 });
      await page.waitForTimeout(8000);
      afterSignIn = {
        url: page.url().replace(SPA, ''), toast: await toastsSeen(page, /^Signed in/), loadingLeft: await page.getByText(/^Loading/).count(), dialogs: await visibleDialogs(page),
        session: await sessionOf(page.context()), chip: (await page.getByRole('button', { name: /^This location/ }).first().innerText().catch(() => '<none>')).replace(/\s+/g, ' ').trim(),
      };
      await shot(page, cfg, 'R03-today-after-sign-in');
    }
    record({ kind: 'check', cfg, id: 'R03 Today session ended', shown, at, axe: ax, afterSignIn });
    expect(shown, 'Sign in again opens over Today').toBe(true);
    expect(at.url).toBe('/today');
    expect(at.count).toBe(1);
    expect((afterSignIn as any).url).toBe('/today');
    expect((afterSignIn as any).loadingLeft, 'no endless Loading').toBe(0);
    expect.soft((afterSignIn as any).session?.location).toBe(OUTPATIENT_NAME);
    expect.soft((afterSignIn as any).chip).toBe(`This location (${OUTPATIENT_NAME})`);
    expect.soft(ax).toEqual([]);
  });

  test('R03 /spa/home without a session (phone + desktop, ended / never) -> a sign-in page, no sheet', async ({ browser }, info) => {
    test.setTimeout(400_000);
    lightOnly(info);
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
        await page.goto('/openmrs/spa/home', { timeout: 120_000 });
        await page.waitForTimeout(15_000);
        const r = { vp: `${vp.w}x${vp.h}`, how, url: page.url().replace(BASE, ''), reauth: await page.getByRole('dialog', { name: /^Sign in again/ }).count(), loginForm: await page.getByLabel(/^Username/i).count() };
        await shot(page, 'misc', `R03-home-${how}-${vp.w}`);
        rows.push(r);
        record({ kind: 'check', id: 'R03 /spa/home without a session', ...r });
        await ctx.close();
      }
    }
    for (const r of rows) {
      expect.soft(r.url as string, `${r.vp} ${r.how}: sign-in page`).toMatch(/\/login/);
      expect.soft(r.reauth, `${r.vp} ${r.how}: no sheet`).toBe(0);
      expect.soft(r.loginForm as number, `${r.vp} ${r.how}: a username field`).toBeGreaterThan(0);
    }
  });

  test('R03 Full system from the phone menu after the session ended -> stock sign-in page', async ({ page, app, api }, info) => {
    test.setTimeout(240_000);
    lightOnly(info);
    const cfg = cfgOf(info);
    const p = await restPatient(api, { visit: true });
    await app.goto(`/patient/${p.uuid}/summary`);
    await page.waitForTimeout(2500);
    await page.context().clearCookies();
    await page.getByTestId('menu-button').click();
    await page.getByRole('navigation', { name: 'Menu' }).getByText('Full system', { exact: true }).click({ timeout: 10_000 });
    await page.waitForTimeout(1500);
    const dialogs = await visibleDialogs(page);
    const go = page.getByRole('dialog').last().getByRole('button', { name: /Open|Full system|Continue/ }).last();
    if (dialogs.length && (await go.count())) await go.click().catch(() => undefined);
    await page.waitForTimeout(15_000);
    const r = { dialogsAfterMenu: dialogs, url: page.url().replace(BASE, ''), reauth: await page.getByRole('dialog', { name: /^Sign in again/ }).count(), loginForm: await page.getByLabel(/^Username/i).count() };
    await shot(page, cfg, 'R03-fullsystem-after');
    record({ kind: 'check', cfg, id: 'R03 Full system after session ended', ...r });
    expect.soft(r.url).toMatch(/\/spa\/login/);
    expect.soft(r.loginForm).toBeGreaterThan(0);
  });

  // ------------------------------------------------------------------ cleanup sweep
  test('Z cleanup: void every Zzvh patient (sweep)', async ({ api }, info) => {
    lightOnly(info);
    test.setTimeout(300_000);
    await cleanAll(api);
    const r = await j(api, `${REST}/patient?q=${PREFIX}&v=custom:(uuid,person:(display))&limit=100`);
    for (const x of (r.results ?? []).filter((x: any) => (x.person.display as string).includes(PREFIX))) record({ kind: 'cleanup-sweep', patient: x.uuid, name: x.person.display, done: await voidPatient(api, x.uuid) });
    const after = await j(api, `${REST}/patient?q=${PREFIX}&v=custom:(uuid)&limit=100`);
    record({ kind: 'cleanup-check', remaining: (after.results ?? []).length });
    expect((after.results ?? []).length).toBe(0);
  });
});
