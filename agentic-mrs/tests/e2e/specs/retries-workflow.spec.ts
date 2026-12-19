/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// Maintained spec (TASK-0068): was ui-tester-verify20-retry.spec.ts. Output: tests/e2e/artifacts/$E2E_RUN (default latest), see fixtures RUN_OUT.
/**
 * ui-tester, verification round 18 (bundle agenticmrs-esm-agenticmrs-ui-611f6351e6a8): the TASK-0052 phase-2 rows that
 * VERIFY14 did not reach (owner stop): queue add / Call in / Send to, lab results + critical notice, ward admit /
 * transfer / discharge / "Admit now", consent, guardian + family new person, immunization (summary + Give vaccines),
 * book appointment (both paths), Add record, result upload, typed result; plus the 360x800 dark subset.
 *
 * Lost reply, as VERIFY14: the first create POST reaches the server, then the browser drops its reply (`route.fetch()`
 * then `route.abort()`). The read-back that follows (GET by uuid, or the look-before-resend query) is then
 *   drop -> dropped too ("not saved ... try again"; the user taps again)
 *   500  -> answered 500 with Java text (plain "not saved", no conflict text, no server text)
 *   401  -> the session cookie is deleted right after the POST ("Sign in again to save" over the form; sign in; save)
 * Expect exactly one record per lost-reply path. Every POST's "uuid" values are compared between tries; every DOM text
 * seen is scanned for server text.
 *
 * VERIFY20 copy (BUG-0131 live verify, bundle 991a1e0c40da): run with --grep "W2|Q3|L2". Prefix Zzvj, artifacts
 * artifacts/ut-verify20/retry/. Original note:
 * Synthetic patients only ("Ivo Zzvg<base36><digit>8"), voided at the end with everything they got. Results:
 * artifacts/ut-verify18/results.jsonl, screens/.
 */
import * as fs from 'fs';
import * as path from 'path';
import { ARTIFACTS, RUN_OUT, AxeBuilder, BASE, FHIR, LOCATION, REST, SPA, adminApi, expect, test, type APIRequestContext, type Locator, type Page } from '../fixtures';
import { assertSynthetic } from '../data';

const OUT = path.join(RUN_OUT, 'retries-workflow');
const PREFIX = 'Zzvj';
const IDGEN_SOURCE = '8549f706-7e85-4c1d-9424-217d50a2988b';
const OPENMRS_ID = '05a29f94-c0ed-11e2-94be-8c13b969e334';
const FACILITY_VISIT = '7b0f5697-27e3-40c4-8bae-f4049abfb4ed';
const ORDER_ET = '39da3525-afe4-45ff-8977-c53b7b359158';
const CLINICIAN_ROLE = '240b26f9-dd88-4172-823d-4a8bfeb7841f';
const OUTPATIENT = '6f0c9a92-6f24-11e3-af88-005056821db0';
const WBC = '678AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const NOTICE_GROUP = 'c7e1a046-0000-4000-8000-000000000020';
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SAVED_FIRST = 'Saved. It reached the server the first time.';
const NOT_SAVED =
  /(not saved|not linked|not uploaded|wasn't added|wasn't moved|wasn't booked|didn't update|not admitted|not recorded)\b[\s\S]*\b(try again|tap)/i;
const CONFLICT = /could not confirm|was not sent again/i;
const SERVER_TEXT =
  /Duplicate entry|ConstraintViolation|Exception|hibernate|\bSQL\b|stack ?trace|\bat (org|java|sun)\.|already associated with the session|visitCannotOverlap|duplicateAllergen|queue\.entry\.error|error\.detail|Zzvg-injected/i;
const INJECTED_500 = { error: { message: '[Zzvg-injected] java.lang.NullPointerException at org.openmrs.Foo', code: 'org.openmrs.Foo:42', detail: 'java.lang.NullPointerException\n\tat org.openmrs.Foo.bar(Foo.java:42)' } };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const ADMIN = { user: process.env.AGENTICMRS_USER ?? 'admin', pass: process.env.AGENTICMRS_PASSWORD ?? 'Admin123' };

const RUN = process.env.V18_RUN ?? new Date().toISOString().slice(0, 19);
const record = (row: Record<string, unknown>) => {
  fs.mkdirSync(OUT, { recursive: true });
  fs.appendFileSync(path.join(OUT, 'results.jsonl'), JSON.stringify({ run: RUN, at: new Date().toISOString(), ...row }) + '\n');
  console.log(`UTV18 ${JSON.stringify(row).slice(0, 2000)}`);
};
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
const cfgOf = (info: { project: { name: string } }) => info.project.name.replace('phone-', '');
const LIGHT = 'phone-390x844-light';
const DARK = 'phone-360x800-dark';
const lightOnly = (info: { project: { name: string } }) => test.skip(info.project.name !== LIGHT, '390x844 light only');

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
const toastsSeen = async (page: Page, re: RegExp) => [...new Set((await seenTexts(page)).filter((t) => t.length < 160 && re.test(t)))].slice(0, 6);

// ---------------- lost reply harness ----------------
type Mode = 'drop' | '401' | '500';
interface PostRec {
  url: string;
  raw: string;
  body: any;
  status: number | null;
  reply: string;
  lost: boolean;
  uuids: Array<string>;
}
interface VerifyRec {
  url: string;
  method: string;
  status: number | string;
}
interface Lost {
  posts: Array<PostRec>;
  verifies: Array<VerifyRec>;
  others: Array<string>;
  uuid: () => string;
  stop: () => Promise<void>;
}
let current: Lost | null = null;
const uuidKeys = (raw: string) => [...raw.matchAll(/"uuid"\s*:\s*"([0-9a-fA-F-]{36})"/g)].map((m) => m[1]);

/**
 * The first POST whose path matches `post` reaches the server and its reply is dropped (and for 401 the cookies are
 * cleared right then). Later ones pass. After the drop, the first request `verify` accepts (default: a GET carrying the
 * posted uuid) is dropped (drop) / answered 500 (500); for 401 it goes to the server (which answers 401).
 */
async function arm(
  page: Page,
  post: RegExp,
  opts: { mode?: Mode; verify?: (url: string, method: string, body: string) => boolean; uuidOf?: (body: any, raw: string) => string } = {},
): Promise<Lost> {
  const mode = opts.mode ?? 'drop';
  const posts: Array<PostRec> = [];
  const verifies: Array<VerifyRec> = [];
  const others: Array<string> = [];
  let uuid = '';
  let hit = 0;
  const uuidOf = opts.uuidOf ?? ((b: any, raw: string) => b?.uuid ?? uuidKeys(raw)[0] ?? '');
  const isVerify = (url: string, method: string, body: string) =>
    opts.verify ? opts.verify(url, method, body) : method === 'GET' && Boolean(uuid) && url.includes(uuid);
  const handler = async (route: any) => {
    const req = route.request();
    const url: string = req.url();
    const method: string = req.method();
    const raw = req.postDataBuffer()?.toString('utf8') ?? '';
    if (method === 'POST' && post.test(url.split('?')[0])) {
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
    if (posts.length && isVerify(url, method, raw)) {
      if (hit === 0 && (mode === 'drop' || mode === '500')) {
        hit++;
        verifies.push({ url: url.replace(BASE, ''), method, status: mode === 'drop' ? 'dropped' : 'injected 500' });
        if (mode === 'drop') return route.abort('failed');
        return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify(INJECTED_500) });
      }
      hit++;
      const r = await route.fetch();
      verifies.push({ url: url.replace(BASE, ''), method, status: r.status() });
      return route.fulfill({ response: r });
    }
    if (posts.length && method !== 'GET') others.push(`${method} ${url.replace(BASE, '').split('?')[0]}`);
    return route.fallback();
  };
  await page.route('**/ws/**', handler);
  current = { posts, verifies, others, uuid: () => uuid, stop: () => page.unroute('**/ws/**', handler) };
  return current;
}
const sameUuids = (l: Lost) =>
  l.posts.length >= 2 && l.posts[0].uuids.length > 0 && l.posts.every((p) => JSON.stringify([...p.uuids].sort()) === JSON.stringify([...l.posts[0].uuids].sort()));
const postsLine = (l: Lost) => l.posts.map((x) => `${x.status}${x.lost ? ' (reply lost)' : ''}${x.lost ? '' : ' ' + x.reply.slice(0, 70).replace(/\s+/g, ' ')}`);
const verLine = (l: Lost) => l.verifies.map((v) => `${v.status} ${v.method} ${v.url.replace(/\/ws\/(rest\/v1|fhir2\/R4)/, '').slice(0, 70)}`);

// ---------------- synthetic patients (REST setup) ----------------
interface Pt {
  uuid: string;
  name: string;
  family: string;
  visit?: string;
  provider?: string;
  orderEncounter?: string;
  order?: string;
}
let seq = 0;
async function providerOf(api: APIRequestContext) {
  const session = await j(api, `${REST}/session?v=custom:(user:(uuid))`);
  return (await j(api, `${REST}/provider?user=${session.user.uuid}&v=custom:(uuid)`)).results[0].uuid as string;
}
async function restPatient(api: APIRequestContext, o: { visit?: boolean; child?: boolean; wbc?: boolean } = {}): Promise<Pt> {
  const family = `${PREFIX}${Date.now().toString(36)}${seq++ % 10}8`;
  const name = `Ivo ${family}`;
  assertSynthetic({ name });
  const oid = (await (await api.post(`${REST}/idgen/identifiersource/${IDGEN_SOURCE}/identifier`, { data: {} })).json()).identifier;
  const pr = await api.post(`${REST}/patient`, {
    data: {
      person: { names: [{ givenName: 'Ivo', familyName: family }], gender: 'M', birthdate: o.child ? '2021-05-04' : '1981-05-04' },
      identifiers: [{ identifier: oid, identifierType: OPENMRS_ID, location: LOCATION, preferred: true }],
    },
  });
  expect(pr.ok(), `patient ${pr.status()}`).toBeTruthy();
  const uuid = (await pr.json()).uuid as string;
  toClean.add(uuid);
  let visit: string | undefined;
  if (o.visit || o.wbc) {
    const v = await api.post(`${REST}/visit`, { data: { patient: uuid, visitType: FACILITY_VISIT, location: LOCATION, startDatetime: new Date(Date.now() - 120_000).toISOString().replace('Z', '+0000') } });
    expect(v.ok(), `visit ${v.status()}`).toBeTruthy();
    visit = (await v.json()).uuid;
  }
  const res: Pt = { uuid, name, family, visit };
  if (o.wbc) {
    const provider = await providerOf(api);
    const e = await api.post(`${REST}/encounter`, {
      data: {
        patient: uuid, encounterType: ORDER_ET, location: LOCATION, visit, encounterProviders: [{ provider, encounterRole: CLINICIAN_ROLE }],
        orders: [{ type: 'testorder', patient: uuid, concept: WBC, careSetting: OUTPATIENT, orderer: provider, urgency: 'STAT' }],
      },
    });
    expect(e.ok(), `order encounter ${e.status()}`).toBeTruthy();
    res.orderEncounter = (await e.json()).uuid;
    res.order = (await j(api, `${REST}/encounter/${res.orderEncounter}?v=custom:(orders:(uuid))`)).orders[0].uuid;
    res.provider = provider;
  }
  return res;
}

interface QueueMeta {
  uuid: string;
  display: string;
  allowedStatuses: Array<{ uuid: string; display: string }>;
  allowedPriorities: Array<{ uuid: string; display: string }>;
}
async function queuesHere(api: APIRequestContext): Promise<Array<QueueMeta>> {
  return ((await j(api, `${REST}/queue?location=${LOCATION}&v=custom:(uuid,display,retired,allowedStatuses:(uuid,display),allowedPriorities:(uuid,display))`)).results ?? []).filter(
    (q: any) => !q.retired && q.allowedStatuses.some((s: any) => /waiting/i.test(s.display)),
  );
}
async function putInQueue(api: APIRequestContext, p: Pt, q: QueueMeta) {
  const r = await api.post(`${REST}/visit-queue-entry`, {
    data: {
      visit: { uuid: p.visit },
      queueEntry: {
        status: { uuid: q.allowedStatuses.find((s) => /waiting/i.test(s.display))!.uuid },
        priority: { uuid: q.allowedPriorities[0].uuid },
        queue: { uuid: q.uuid },
        patient: { uuid: p.uuid },
        startedAt: new Date(Date.now() - 60_000).toISOString(),
      },
    },
  });
  expect(r.ok(), `queue entry ${r.status()}`).toBeTruthy();
}
const queueEntries = async (api: APIRequestContext, p: string, open: boolean) =>
  ((await j(api, `${REST}/queue-entry?${open ? 'isEnded=false&' : ''}patient=${p}&v=custom:(uuid,voided,endedAt,status:(display),queue:(display))`)).results ?? []).filter((e: any) => !e.voided);

/** Voids everything on a Zzvg patient, then the patient. Refuses any other name. */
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
  const appts = await (await api.post(`${REST}/appointments/search`, { data: { patientUuid: uuid, startDate: new Date(Date.now() - 2 * 86400_000).toISOString() } })).json().catch(() => []);
  for (const a of Array.isArray(appts) ? appts : []) {
    if (a.status !== 'Cancelled') done.push(`cancel appt ${(await api.post(`${REST}/appointments/${a.uuid}/status-change`, { data: { toStatus: 'Cancelled', onDate: new Date().toISOString() } })).status()}`);
  }
  for (const a of (await j(api, `${REST}/attachment?patient=${uuid}&includeEncounterless=true&v=custom:(uuid)`)).results ?? []) {
    done.push(`delete attachment ${(await api.delete(`${REST}/attachment/${a.uuid}`)).status()}`);
  }
  for (const r of (await j(api, `${REST}/relationship?person=${uuid}&v=custom:(uuid,personA:(uuid,display),personB:(uuid,display))`)).results ?? []) {
    done.push(`void relationship ${(await api.delete(`${REST}/relationship/${r.uuid}`)).status()}`);
    for (const side of [r.personA, r.personB]) {
      if (side?.uuid !== uuid && new RegExp(PREFIX).test(side?.display ?? '')) {
        const isPt = (await api.get(`${REST}/patient/${side.uuid}?v=custom:(uuid)`)).ok();
        if (!isPt) done.push(`void person ${(await api.delete(`${REST}/person/${side.uuid}`)).status()}`);
      }
    }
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
const toClean = new Set<string>();
async function cleanAll(api: APIRequestContext) {
  for (const u of toClean) {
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
/** 401 path: "Sign in again to save" opens over the current screen; sign in as the same user. */
async function reauth(page: Page, cfg: string, id: string, url0: string): Promise<Record<string, unknown>> {
  const sheet = page.getByRole('dialog', { name: 'Sign in again to save' });
  await Promise.race([sheet.waitFor({ timeout: 25_000 }).catch(() => undefined), page.waitForURL((u) => u.toString() !== url0, { timeout: 25_000 }).catch(() => undefined)]);
  await page.waitForTimeout(2500);
  const early = { url: page.url().replace(SPA, ''), sameUrl: page.url() === url0, sheet: await sheet.isVisible().catch(() => false) };
  await shot(page, cfg, `${id}-401`);
  record({ kind: 'observe', cfg, id: `${id} read-back 401: what the user sees`, ...early });
  expect(early.sameUrl, 'stays on the same screen').toBe(true);
  await expect(sheet).toBeVisible({ timeout: 5000 });
  const ax = await axe(page);
  const text = (await sheet.innerText()).replace(/\s+/g, ' ').slice(0, 300);
  await sheet.getByLabel('Username').fill(ADMIN.user);
  await sheet.getByLabel('Password').fill(ADMIN.pass);
  await sheet.getByRole('button', { name: 'Sign in' }).click();
  await expect(sheet).toBeHidden({ timeout: 20_000 });
  await page.waitForTimeout(1500);
  const s = await (await page.context().request.get(`${REST}/session?v=custom:(authenticated,sessionLocation:(display))`)).json().catch(() => ({}));
  return { reauthText: text, reauthAxe: ax, sessionAfterSignIn: { authenticated: s.authenticated, sessionLocation: s.sessionLocation?.display ?? null } };
}

// ================================================================================================================
test.describe('verify18: TASK-0052 phase 2, rows not reached in VERIFY14', () => {
  test.beforeEach(async ({ page }, info) => {
    test.skip(![LIGHT, DARK].includes(info.project.name), 'runs at 390x844 light and 360x800 dark');
    await watchTexts(page);
    current = null;
  });
  test.afterEach(async ({ page }, info) => {
    if (info.status !== info.expectedStatus) {
      await shot(page, cfgOf(info), `FAILED-${info.title.split(' ')[0]}`);
      record({
        kind: 'failed', cfg: cfgOf(info), id: info.title, error: (info.error?.message ?? '').replace(/\u001b\[[0-9;]*m/g, '').slice(0, 400), url: page.url().replace(SPA, ''),
        posts: current ? postsLine(current) : [], postUrls: current?.posts.map((x) => x.url), verifies: current ? verLine(current) : [], others: current?.others,
        sameUuids: current ? sameUuids(current) : null, serverText: await serverTextSeen(page),
        texts: (await seenTexts(page)).filter((t) => t.length < 220 && /saved|not |try|error|sign|added|moved|booked|linked|upload|admit|discharg|transfer|called/i.test(t)).slice(-25),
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
    expect(row.serverText, 'no server text shown').toEqual([]);
    expect(row.conflictText, 'no conflict text').toEqual([]);
  }

  // ------------------------------------------------------------------ QUEUE: add (summary dock)
  for (const mode of ['drop', '500', '401'] as const) {
    test(`Q1-${mode} queue add (summary): lost reply, read-back ${mode} -> again -> one queue entry, same uuids`, async ({ page, app, api }, info) => {
      test.setTimeout(180_000);
      lightOnly(info);
      const cfg = cfgOf(info);
      const p = await restPatient(api, { visit: true });
      await app.goto(`/patient/${p.uuid}/summary`);
      await page.getByRole('button', { name: 'Add to queue', exact: true }).first().click();
      const dlg = page.getByRole('dialog', { name: 'Add to queue' });
      await expect(dlg).toBeVisible();
      const add = dlg.getByRole('button', { name: 'Add to queue', exact: true });
      await expect(add).toBeEnabled({ timeout: 20_000 });
      const lost = await arm(page, /\/ws\/rest\/v1\/visit-queue-entry$/, { mode, uuidOf: (b) => b?.queueEntry?.uuid ?? '' });
      const url0 = page.url();
      await add.click();
      let extra: Record<string, unknown> = {};
      let ns = '';
      if (mode === '401') {
        extra = await reauth(page, cfg, `Q1-${mode}`, url0);
        extra.dialogKept = await dlg.isVisible().catch(() => false);
        extra.addEnabled = await dlg.getByRole('button', { name: 'Add to queue', exact: true }).isEnabled().catch(() => false);
        extra.sheetText = (await dlg.innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 300);
        extra.serverBeforeRetry = (await queueEntries(api, p.uuid, true)).map((e: any) => `${e.queue.display}:${e.uuid}`);
        await shot(page, cfg, `Q1-${mode}-after-sign-in`);
        record({ kind: 'observe', cfg, id: 'Q1-401 after sign-in', posts: postsLine(lost), verifies: verLine(lost), ...extra });
      } else {
        ns = await notSavedShown(page, dlg);
        await shot(page, cfg, `Q1-${mode}-not-saved`);
        extra.axe = await axe(page);
      }
      await dlg.getByRole('button', { name: 'Add to queue', exact: true }).click();
      await waitText(page, SAVED_FIRST);
      await expect(dlg).toBeHidden({ timeout: 15_000 });
      await shot(page, cfg, `Q1-${mode}-after`);
      await page.waitForTimeout(800);
      const open = await queueEntries(api, p.uuid, true);
      const row = { kind: 'check', cfg, id: `Q1 queue add, read-back ${mode}`, notSaved: ns, posts: postsLine(lost), verifies: verLine(lost), sameUuids: sameUuids(lost), uuids: lost.posts[0]?.uuids, server: open.map((e: any) => `${e.queue.display}:${e.status.display}:${e.uuid}`), ...extra };
      await lost.stop();
      expect(lost.posts.length, 'second POST resent').toBe(2);
      expect(row.sameUuids).toBe(true);
      expect(UUID_V4.test(lost.uuid())).toBe(true);
      expect(open.length, 'one queue entry').toBe(1);
      expect(open[0].uuid).toBe(lost.uuid());
      if (mode === '500') expect(ns).not.toMatch(CONFLICT);
      await finish(page, row);
    });
  }

  // ------------------------------------------------------------------ QUEUE: Call in (queue screen)
  test('Q2 Call in (queue screen): lost reply + blocked look -> Call in again -> found, no 2nd POST, one open entry', async ({ page, app, api }, info) => {
    test.setTimeout(180_000);
    lightOnly(info);
    const cfg = cfgOf(info);
    const qs = await queuesHere(api);
    test.skip(!qs.length, 'no queue with Waiting at this location');
    const q = qs[0];
    const p = await restPatient(api, { visit: true });
    await putInQueue(api, p, q);
    await app.goto('/queue');
    await page.getByRole('group', { name: 'Queue' }).getByRole('button', { name: new RegExp(`^${q.display}`) }).click();
    const call = page.getByRole('button', { name: `Call in ${p.name}` });
    await expect(call).toBeEnabled({ timeout: 20_000 });
    const lost = await arm(page, /\/ws\/rest\/v1\/queue-entry\/transition$/, {
      verify: (u, m) => m === 'GET' && u.includes('/queue-entry?') && u.includes(`patient=${p.uuid}`),
    });
    await call.click();
    const ns = await notSavedShown(page);
    await shot(page, cfg, 'Q2-callin-not-saved');
    const ax = await axe(page);
    await page.getByRole('button', { name: `Call in ${p.name}` }).click();
    await waitText(page, SAVED_FIRST);
    await shot(page, cfg, 'Q2-callin-after');
    await page.waitForTimeout(1000);
    const open = await queueEntries(api, p.uuid, true);
    const all = await queueEntries(api, p.uuid, false);
    const row = { kind: 'check', cfg, id: 'Q2 Call in (lookup)', notSaved: ns, posts: postsLine(lost), verifies: verLine(lost), url: page.url().replace(SPA, ''), open: open.map((e: any) => `${e.queue.display}:${e.status.display}`), allEntries: all.length, axe: ax };
    await lost.stop();
    expect(lost.posts.length, 'look first found it: no second POST').toBe(1);
    expect(open.length, 'one open entry').toBe(1);
    expect(open[0].status.display).not.toMatch(/waiting/i);
    expect(all.length, 'original (ended) + one new').toBe(2);
    await finish(page, row);
  });

  // ------------------------------------------------------------------ QUEUE: Send to (chart dock)
  test('Q3 Send to (chart): lost reply + blocked look -> Send again -> found, no 2nd POST, one entry in the next queue', async ({ page, app, api }, info) => {
    test.setTimeout(180_000);
    lightOnly(info);
    const cfg = cfgOf(info);
    const qs = await queuesHere(api);
    test.skip(qs.length < 2, 'needs two queues');
    const p = await restPatient(api, { visit: true });
    await putInQueue(api, p, qs[0]);
    await app.goto(`/patient/${p.uuid}/summary`);
    await page.getByTestId('chart-send-to').click();
    const dlg = page.getByRole('dialog', { name: 'Send to another queue' });
    await expect(dlg).toBeVisible();
    const send = dlg.getByTestId('send-to-queue');
    await expect(send).toBeEnabled({ timeout: 20_000 });
    const target = (await send.innerText()).replace(/^Send to /, '');
    const lost = await arm(page, /\/ws\/rest\/v1\/queue-entry\/transition$/, {
      verify: (u, m) => m === 'GET' && u.includes('/queue-entry?') && u.includes(`patient=${p.uuid}`),
    });
    await send.click();
    const ns = await notSavedShown(page, dlg);
    await shot(page, cfg, 'Q3-sendto-not-saved');
    const ax = await axe(page);
    await dlg.getByTestId('send-to-queue').click();
    await expect(dlg).toBeHidden({ timeout: 20_000 });
    const toasts = await toastsSeen(page, /sent to|Saved\. It reached/);
    await shot(page, cfg, 'Q3-sendto-after');
    await page.waitForTimeout(1000);
    const open = await queueEntries(api, p.uuid, true);
    const all = await queueEntries(api, p.uuid, false);
    const row = { kind: 'check', cfg, id: 'Q3 Send to (lookup)', target, notSaved: ns, toasts, posts: postsLine(lost), verifies: verLine(lost), open: open.map((e: any) => `${e.queue.display}:${e.status.display}`), allEntries: all.length, axe: ax };
    await lost.stop();
    expect(lost.posts.length, 'look first found it: no second POST').toBe(1);
    expect(open.length, 'one open entry').toBe(1);
    expect(open[0].queue.display).toBe(target);
    expect(all.length, 'original (ended) + one new').toBe(2);
    await finish(page, row);
  });

  // ------------------------------------------------------------------ LAB: results (worklist)
  test('L1 lab results (worklist): lost reply -> Save results again -> one result obs, request done', async ({ page, app, api }, info) => {
    test.setTimeout(180_000);
    lightOnly(info);
    const cfg = cfgOf(info);
    const p = await restPatient(api, { wbc: true });
    await app.goto('/lab');
    await page.getByRole('button', { name: `Open White blood cells for ${p.name}` }).first().click();
    await page.getByRole('dialog', { name: 'White blood cells' }).getByRole('button', { name: 'Enter results' }).click();
    const rs = page.getByRole('dialog', { name: 'Results: White blood cells' });
    await rs.getByLabel('White blood cells', { exact: true }).fill('7.2');
    const lost = await arm(page, /\/ws\/rest\/v1\/encounter\/[0-9a-f-]{36}$/, { uuidOf: () => '' });
    await rs.getByRole('button', { name: 'Save results' }).click();
    const ns = await notSavedShown(page, rs);
    await shot(page, cfg, 'L1-results-not-saved');
    const ax = await axe(page);
    const kept = await rs.getByLabel('White blood cells', { exact: true }).inputValue();
    await rs.getByRole('button', { name: /^(Save results|Mark done)$/ }).click();
    await page.waitForTimeout(4000);
    const after = { sheetOpen: await rs.isVisible().catch(() => false), sheetText: (await rs.innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 300) };
    const toasts = await toastsSeen(page, /^(Results saved|Saved\. It reached|Results not saved)/);
    await shot(page, cfg, 'L1-results-after');
    const obs = ((await j(api, `${REST}/obs?patient=${p.uuid}&concept=${WBC}&v=custom:(uuid,voided,value,order:(uuid))&limit=20`)).results ?? []).filter((o: any) => !o.voided);
    const status = (await j(api, `${REST}/order/${p.order}?v=custom:(fulfillerStatus)`)).fulfillerStatus;
    const row = { kind: 'check', cfg, id: 'L1 lab results (worklist)', notSaved: ns, kept, ...after, toasts, posts: postsLine(lost), verifies: verLine(lost), sameUuids: sameUuids(lost), uuids: lost.posts[0]?.uuids, server: obs.map((o: any) => `${o.value}:${o.uuid}`), fulfillerStatus: status, axe: ax };
    await lost.stop();
    record({ kind: 'observe', cfg, id: 'L1 detail', ...row });
    expect(kept).toBe('7.2');
    expect(obs.length, 'one WBC result').toBe(1);
    expect(after.sheetOpen, 'sheet closes after the retry').toBe(false);
    expect(status).toBe('COMPLETED');
    await finish(page, row);
  });

  // ------------------------------------------------------------------ LAB: critical notice
  // auto: only the read-back by uuid is dropped; the step's own notices re-read finds the record and closes as saved.
  test('L2-auto lab critical notice: lost reply, read-back by uuid dropped -> notices re-read finds it -> closes, one notice', async ({ page, app, api }, info) => {
    test.setTimeout(180_000);
    const cfg = cfgOf(info);
    const p = await restPatient(api, { wbc: true });
    await app.goto('/lab');
    await page.getByRole('button', { name: `Open White blood cells for ${p.name}` }).first().click();
    await page.getByRole('dialog', { name: 'White blood cells' }).getByRole('button', { name: 'Enter results' }).click();
    const rs = page.getByRole('dialog', { name: 'Results: White blood cells' });
    await rs.getByLabel('White blood cells', { exact: true }).fill('35');
    await rs.getByRole('button', { name: 'Save results' }).click();
    const crit = page.getByRole('dialog', { name: /Critical result/ });
    await expect(crit).toBeVisible({ timeout: 20_000 });
    await crit.getByRole('checkbox', { name: 'They read the value back to me' }).check();
    const lost = await arm(page, /\/ws\/rest\/v1\/obs$/);
    await crit.getByRole('button', { name: 'I told them', exact: true }).click();
    await expect(crit).toBeHidden({ timeout: 25_000 });
    await page.waitForTimeout(800);
    const toasts = await toastsSeen(page, /^(Recorded|Saved\. It reached|Not saved)/);
    const flashed = (await seenTexts(page)).filter((t) => t.length < 120 && NOT_SAVED.test(t));
    await shot(page, cfg, 'L2-auto-after');
    const groups = ((await j(api, `${REST}/obs?patient=${p.uuid}&concept=${NOTICE_GROUP}&v=custom:(uuid,voided)&limit=20`)).results ?? []).filter((o: any) => !o.voided);
    const allSeen = await seenTexts(page);
    const flipped = allSeen.filter((t) => t.length < 160 && /someone else again/i.test(t));
    const row = { kind: 'check', cfg, id: 'L2-auto lab critical notice', flashedNotSaved: [...new Set(flashed)], flippedToSomeoneElse: [...new Set(flipped)], toasts, posts: postsLine(lost), verifies: verLine(lost), server: groups.map((g: any) => g.uuid) };
    await lost.stop();
    expect(lost.posts.length).toBe(1);
    expect(groups.length, 'one notice').toBe(1);
    expect(groups[0].uuid).toBe(lost.uuid());
    await finish(page, row);
  });

  test('L2 lab critical notice: lost reply + blocked read-back + blocked notices re-read -> I told them again -> one notice group, same uuids', async ({ page, app, api }, info) => {
    test.setTimeout(180_000);
    const cfg = cfgOf(info);
    const p = await restPatient(api, { wbc: true });
    await app.goto('/lab');
    await page.getByRole('button', { name: `Open White blood cells for ${p.name}` }).first().click();
    await page.getByRole('dialog', { name: 'White blood cells' }).getByRole('button', { name: 'Enter results' }).click();
    const rs = page.getByRole('dialog', { name: 'Results: White blood cells' });
    await rs.getByLabel('White blood cells', { exact: true }).fill('35');
    await rs.getByRole('button', { name: 'Save results' }).click();
    const crit = page.getByRole('dialog', { name: /Critical result/ });
    await expect(crit).toBeVisible({ timeout: 20_000 });
    await crit.getByRole('checkbox', { name: 'They read the value back to me' }).check();
    const lost = await arm(page, /\/ws\/rest\/v1\/obs$/);
    let noticeDrops = 0;
    const blockNotices = async (route: any) => {
      const u: string = route.request().url();
      if (lost.posts.length && noticeDrops === 0 && route.request().method() === 'GET' && u.includes(`concept=${NOTICE_GROUP}`) && u.includes(`patient=${p.uuid}`)) {
        noticeDrops++;
        lost.verifies.push({ url: u.replace(BASE, ''), method: 'GET', status: 'dropped (notices re-read)' });
        return route.abort('failed');
      }
      return route.fallback();
    };
    await page.route('**/ws/rest/v1/obs?**', blockNotices);
    await crit.getByRole('button', { name: 'I told them', exact: true }).click();
    const ns = await notSavedShown(page, crit);
    await page.waitForTimeout(2500);
    const stillOpen = await crit.isVisible();
    await shot(page, cfg, 'L2-critical-not-saved');
    const ax = await axe(page);
    await page.unroute('**/ws/rest/v1/obs?**', blockNotices);
    const button = stillOpen ? (await crit.getByRole('button', { name: /^I told (them|someone else)$/ }).innerText().catch(() => '')) : '(closed)';
    if (stillOpen) await crit.getByRole('button', { name: /^I told (them|someone else)$/ }).click({ timeout: 5000 });
    await expect(crit).toBeHidden({ timeout: 20_000 });
    await page.waitForTimeout(800);
    const toasts = await toastsSeen(page, /^(Recorded|Saved\. It reached)/);
    await shot(page, cfg, 'L2-critical-after');
    const groups = ((await j(api, `${REST}/obs?patient=${p.uuid}&concept=${NOTICE_GROUP}&v=custom:(uuid,voided,groupMembers:(uuid))&limit=20`)).results ?? []).filter((o: any) => !o.voided);
    const row = { kind: 'check', cfg, id: 'L2 lab critical notice (all reads blocked)', notSaved: ns, stillOpen, retryButton: button, toasts, posts: postsLine(lost), verifies: verLine(lost), sameUuids: sameUuids(lost), uuids: lost.posts[0]?.uuids, server: groups.map((g: any) => `${g.uuid}:members${g.groupMembers?.length}`), axe: ax };
    await lost.stop();
    expect(stillOpen, 'step stays open for the retry').toBe(true);
    expect(lost.posts.length === 1 || sameUuids(lost), 'no second POST, or the same uuids resent').toBe(true);
    expect(groups.length, 'one notice').toBe(1);
    expect(groups[0].uuid).toBe(lost.uuid());
    await finish(page, row);
  });

  // ------------------------------------------------------------------ WARD
  async function adt(api: APIRequestContext) {
    const wards = ((await j(api, `${REST}/admissionLocation?v=custom:(ward:(uuid,display))`)).results ?? []).map((w: any) => w.ward);
    const w1 = wards.find((w: any) => w.display === 'Ward 1');
    const w2 = wards.find((w: any) => w.display === 'Ward 2');
    const c = await j(
      api,
      `${REST}/emrapi/configuration?v=custom:(transferRequestEncounterType:ref,admissionEncounterType:ref,transferWithinHospitalEncounterType:ref,exitFromInpatientEncounterType:ref,dispositions,dispositionDescriptor:(dispositionSetConcept:ref,dispositionConcept:ref,admissionLocationConcept:ref))`,
    );
    return { w1, w2, c };
  }
  const encsByType = async (api: APIRequestContext, p: string) => {
    const encs = ((await j(api, `${REST}/encounter?patient=${p}&v=custom:(uuid,voided,encounterType:(display),location:(display))`)).results ?? []).filter((e: any) => !e.voided);
    const t: Record<string, number> = {};
    encs.forEach((e: any) => (t[e.encounterType.display] = (t[e.encounterType.display] ?? 0) + 1));
    return { encs, tally: t };
  };

  test('W1 ward admit from request: lost reply + blocked read-back -> Admit again -> one admission, same uuid', async ({ page, app, api }, info) => {
    test.setTimeout(180_000);
    const cfg = cfgOf(info);
    const { w1, c } = await adt(api);
    test.skip(!w1, 'Ward 1 missing');
    const p = await restPatient(api, { visit: true });
    const provider = await providerOf(api);
    const admitCode = c.dispositions.find((d: any) => d.type === 'ADMIT').conceptCode;
    const req = await api.post(`${REST}/encounter`, {
      data: {
        patient: p.uuid, encounterType: c.transferRequestEncounterType.uuid, location: LOCATION, visit: p.visit, encounterProviders: [{ provider, encounterRole: CLINICIAN_ROLE }],
        obs: [{ concept: c.dispositionDescriptor.dispositionSetConcept.uuid, groupMembers: [{ concept: c.dispositionDescriptor.admissionLocationConcept.uuid, value: w1.uuid }, { concept: c.dispositionDescriptor.dispositionConcept.uuid, value: admitCode }] }],
      },
    });
    expect(req.ok(), `admission request ${req.status()}`).toBeTruthy();
    await page.waitForTimeout(1100);
    await app.goto(`/ward/${w1.uuid}`);
    await page.getByRole('group', { name: 'Ward view' }).getByRole('button', { name: /^Requests/ }).click();
    await page.getByRole('button', { name: `Open request for ${p.name}` }).click();
    const sheet = page.getByRole('dialog', { name: 'Admission request' });
    const lost = await arm(page, /\/ws\/rest\/v1\/encounter$/);
    await sheet.getByRole('button', { name: 'Admit to Ward 1' }).click();
    const ns = await notSavedShown(page, sheet);
    await shot(page, cfg, 'W1-admit-not-saved');
    const ax = await axe(page);
    await sheet.getByRole('button', { name: 'Admit to Ward 1' }).click();
    await waitText(page, SAVED_FIRST);
    await shot(page, cfg, 'W1-admit-after');
    await page.waitForTimeout(800);
    const { encs, tally } = await encsByType(api, p.uuid);
    const adm = encs.filter((e: any) => e.encounterType.display === c.admissionEncounterType.display);
    const row = { kind: 'check', cfg, id: 'W1 ward admit from request', notSaved: ns, posts: postsLine(lost), verifies: verLine(lost), sameUuids: sameUuids(lost), server: tally, axe: ax };
    await lost.stop();
    expect(lost.posts.length).toBe(2);
    expect(row.sameUuids).toBe(true);
    expect(adm.length, 'one admission').toBe(1);
    expect(adm[0].uuid).toBe(lost.uuid());
    await finish(page, row);
  });

  test('W2 ward chain: "Admit now" (request reply lost) -> transfer request (lost) -> discharge (read-back 500); one of each', async ({ page, app, api }, info) => {
    test.setTimeout(300_000);
    lightOnly(info);
    const cfg = cfgOf(info);
    const { w1, w2, c } = await adt(api);
    test.skip(!w1 || !w2, 'wards missing');
    const p = await restPatient(api, { visit: true });
    const rows: Array<Record<string, unknown>> = [];

    // "Admit now" from the chart (?open=admit): the request POST's reply is lost, its read-back dropped
    await app.goto(`/patient/${p.uuid}/summary?open=admit`);
    let dlg = page.getByRole('dialog', { name: 'Admit to ward' });
    await expect(dlg).toBeVisible({ timeout: 20_000 });
    await dlg.getByRole('radio', { name: 'Ward 1' }).click();
    let lost = await arm(page, /\/ws\/rest\/v1\/encounter$/);
    await dlg.getByTestId('admit-now').click();
    let ns = await notSavedShown(page, dlg);
    await shot(page, cfg, 'W2a-admitnow-not-saved');
    await dlg.getByTestId('admit-now').click();
    await expect(dlg).toBeHidden({ timeout: 20_000 });
    let toasts = await toastsSeen(page, /admitted|Saved\. It reached|requested/);
    await shot(page, cfg, 'W2a-admitnow-after');
    await page.waitForTimeout(800);
    let t = (await encsByType(api, p.uuid)).tally;
    rows.push({ step: 'Admit now', notSaved: ns, toasts, posts: postsLine(lost), postUuids: lost.posts.map((x) => x.uuids[0]), verifies: verLine(lost), server: { ...t } });
    await lost.stop();
    expect(lost.posts.length, 'request resent once + admission').toBe(3);
    expect(lost.posts[1].uuids[0], 'request resent with the same uuid').toBe(lost.posts[0].uuids[0]);
    expect(t[c.admissionEncounterType.display], 'one admission').toBe(1);
    expect(t[c.transferRequestEncounterType.display], 'one admission request').toBe(1);

    // transfer request Ward 1 -> Ward 2 (ward screen), lost reply + blocked read-back
    await app.goto(`/ward/${w1.uuid}`);
    await page.getByRole('button', { name: new RegExp(`^Open ${p.name}(\\.|$)`) }).click();
    let sheet = page.getByRole('dialog', { name: p.name });
    await sheet.getByRole('button', { name: 'Transfer' }).click();
    await sheet.getByRole('radio', { name: 'Ward 2' }).click();
    await page.waitForTimeout(1100);
    lost = await arm(page, /\/ws\/rest\/v1\/encounter$/);
    await sheet.getByRole('button', { name: 'Request transfer' }).click();
    ns = await notSavedShown(page, sheet);
    await shot(page, cfg, 'W2b-transfer-not-saved');
    await sheet.getByRole('button', { name: 'Request transfer' }).click();
    await waitText(page, SAVED_FIRST);
    await shot(page, cfg, 'W2b-transfer-after');
    await page.waitForTimeout(800);
    t = (await encsByType(api, p.uuid)).tally;
    rows.push({ step: 'transfer request', notSaved: ns, posts: postsLine(lost), verifies: verLine(lost), sameUuids: sameUuids(lost), server: { ...t } });
    await lost.stop();
    expect(sameUuids(lost)).toBe(true);
    expect(t[c.transferRequestEncounterType.display], 'admission request + one transfer request').toBe(2);

    // discharge from Ward 1, read-back answers 500
    await page.waitForTimeout(1100);
    await app.goto(`/ward/${w1.uuid}`);
    await page.getByRole('button', { name: new RegExp(`^Open ${p.name}(\\.|$)`) }).click();
    sheet = page.getByRole('dialog', { name: p.name });
    await sheet.getByRole('button', { name: 'Discharge' }).click();
    lost = await arm(page, /\/ws\/rest\/v1\/encounter$/, { mode: '500' });
    await sheet.getByRole('button', { name: 'Confirm discharge' }).click();
    ns = await notSavedShown(page, sheet);
    await shot(page, cfg, 'W2c-discharge-500-not-saved');
    const ax = await axe(page);
    await sheet.getByRole('button', { name: 'Confirm discharge' }).click();
    await page.waitForTimeout(3000);
    toasts = await toastsSeen(page, /discharged|Saved\. It reached/);
    await shot(page, cfg, 'W2c-discharge-after');
    t = (await encsByType(api, p.uuid)).tally;
    rows.push({ step: 'discharge (read-back 500)', notSaved: ns, toasts, posts: postsLine(lost), verifies: verLine(lost), sameUuids: sameUuids(lost), server: { ...t }, axe: ax });
    await lost.stop();
    const row = { kind: 'check', cfg, id: 'W2 ward chain', rows };
    record({ kind: 'observe', cfg, id: 'W2 detail', rows });
    expect(ns).not.toMatch(CONFLICT);
    expect(sameUuids(lost)).toBe(true);
    expect(t[c.exitFromInpatientEncounterType.display], 'one discharge').toBe(1);
    await finish(page, row);
  });

  // ------------------------------------------------------------------ GUARDIAN (new person) + CONSENT
  test('G guardian new person (person reply lost) + consent (obs reply lost): one person, one link, one consent', async ({ page, app, api }, info) => {
    test.setTimeout(240_000);
    lightOnly(info);
    const cfg = cfgOf(info);
    const p = await restPatient(api, { visit: true, child: true });
    await app.goto(`/patient/${p.uuid}/summary`);
    await page.getByRole('button', { name: 'Link guardian' }).first().click();
    const dlg = page.getByRole('dialog', { name: /parent or guardian$/ });
    await expect(dlg).toBeVisible();
    await dlg.getByRole('button', { name: 'Not in the record? Add name and phone' }).click();
    const gFamily = `${p.family.slice(0, -1)}5`;
    await dlg.getByLabel('First name').fill('Una');
    await dlg.getByLabel('Family name').fill(gFamily);
    await dlg.getByRole('radio', { name: 'Female' }).click();
    await dlg.getByLabel('Phone', { exact: true }).fill('+91 90000 00018');
    const types = dlg.getByRole('radiogroup', { name: /’s…$/ });
    if (!(await types.getByRole('radio', { checked: true }).count())) await types.getByRole('radio').first().click();
    let lost = await arm(page, /\/ws\/rest\/v1\/person$/);
    await dlg.getByRole('button', { name: 'Save', exact: true }).click();
    let ns = await notSavedShown(page, dlg);
    await shot(page, cfg, 'G-guardian-not-saved');
    let ax = await axe(page);
    const kept = await dlg.getByLabel('Family name').inputValue();
    await dlg.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(dlg).toBeHidden({ timeout: 20_000 });
    let toasts = await toastsSeen(page, /linked|Saved\. It reached/);
    await shot(page, cfg, 'G-guardian-after');
    await page.waitForTimeout(800);
    const persons = ((await j(api, `${REST}/person?q=${gFamily}&v=custom:(uuid,voided,display)`)).results ?? []).filter((x: any) => !x.voided);
    let rels = ((await j(api, `${REST}/relationship?person=${p.uuid}&v=custom:(uuid,voided,relationshipType:(display))`)).results ?? []).filter((x: any) => !x.voided);
    const g = { kind: 'check', cfg, id: 'G guardian new person', notSaved: ns, kept, toasts, posts: postsLine(lost), verifies: verLine(lost), sameUuids: sameUuids(lost), others: lost.others, persons: persons.map((x: any) => `${x.display}:${x.uuid}`), rels: rels.map((r: any) => r.relationshipType.display), axe: ax };
    await lost.stop();
    record({ kind: 'observe', cfg, id: 'G detail', ...g });
    expect(g.sameUuids).toBe(true);
    expect(persons.length, 'one person').toBe(1);
    expect(persons[0].uuid).toBe(lost.uuid());
    expect(rels.length, 'one link').toBe(1);
    await finish(page, g);

    // consent, given by that guardian
    await page.getByRole('button', { name: /^Care and health record: .*Record consent\.$/ }).first().click();
    const cs = page.getByRole('dialog', { name: /^Consent: / });
    await expect(cs).toBeVisible();
    await cs.getByRole('radio', { name: 'Given', exact: true }).click();
    const by = cs.getByRole('radiogroup', { name: 'Given by' });
    if (!(await by.getByRole('radio', { checked: true }).count())) await by.getByRole('radio').first().click();
    const how = cs.getByRole('radiogroup', { name: 'How was it checked?' });
    if (!(await how.getByRole('radio', { checked: true }).count())) await how.getByRole('radio').first().click();
    lost = await arm(page, /\/ws\/rest\/v1\/obs$/);
    await cs.getByRole('button', { name: 'Save', exact: true }).click();
    ns = await notSavedShown(page, cs);
    await shot(page, cfg, 'G-consent-not-saved');
    ax = await axe(page);
    await cs.getByRole('button', { name: 'Save', exact: true }).click();
    await waitText(page, SAVED_FIRST);
    await expect(cs).toBeHidden({ timeout: 15_000 });
    toasts = await toastsSeen(page, /Consent saved|Saved\. It reached/);
    await shot(page, cfg, 'G-consent-after');
    await page.waitForTimeout(800);
    const top = ((await j(api, `${REST}/obs?patient=${p.uuid}&v=custom:(uuid,voided,obsGroup:(uuid),concept:(display))&limit=50`)).results ?? []).filter((o: any) => !o.voided && !o.obsGroup);
    rels = ((await j(api, `${REST}/relationship?person=${p.uuid}&v=custom:(uuid,voided)`)).results ?? []).filter((x: any) => !x.voided);
    const c = { kind: 'check', cfg, id: 'G consent', notSaved: ns, toasts, posts: postsLine(lost), verifies: verLine(lost), sameUuids: sameUuids(lost), server: top.map((o: any) => `${o.concept.display}:${o.uuid}`), axe: ax };
    await lost.stop();
    expect(c.sameUuids).toBe(true);
    expect(top.length, 'one consent record').toBe(1);
    expect(top[0].uuid).toBe(lost.uuid());
    await finish(page, c);
  });

  // ------------------------------------------------------------------ FAMILY (new person)
  test('F family new person: person reply lost + blocked read-back -> Add and link again -> one person, one link', async ({ page, app, api }, info) => {
    test.setTimeout(180_000);
    lightOnly(info);
    const cfg = cfgOf(info);
    const p = await restPatient(api, { visit: true });
    await app.goto(`/patient/${p.uuid}/summary`);
    await page.getByRole('button', { name: 'Link family member' }).first().click();
    const dlg = page.getByRole('dialog', { name: /^(Link family member|Add a relative who is not a patient)$/ });
    await expect(dlg).toBeVisible();
    await dlg.getByRole('button', { name: 'Not a patient here? Add as a person' }).click();
    const fFamily = `${p.family.slice(0, -1)}6`;
    await dlg.getByLabel('First name').fill('Ola');
    await dlg.getByLabel('Family name').fill(fFamily);
    await dlg.getByRole('radio', { name: 'Female' }).click();
    await dlg.getByRole('radiogroup', { name: /’s…$/ }).getByRole('radio').first().click();
    const lost = await arm(page, /\/ws\/rest\/v1\/person$/);
    await dlg.getByRole('button', { name: 'Add and link' }).click();
    const ns = await notSavedShown(page, dlg);
    await shot(page, cfg, 'F-family-not-saved');
    const ax = await axe(page);
    await dlg.getByRole('button', { name: 'Add and link' }).click();
    await expect(dlg).toBeHidden({ timeout: 20_000 });
    const toasts = await toastsSeen(page, /linked as|Saved\. It reached/);
    await shot(page, cfg, 'F-family-after');
    await page.waitForTimeout(800);
    const persons = ((await j(api, `${REST}/person?q=${fFamily}&v=custom:(uuid,voided,display)`)).results ?? []).filter((x: any) => !x.voided);
    const rels = ((await j(api, `${REST}/relationship?person=${p.uuid}&v=custom:(uuid,voided,relationshipType:(display))`)).results ?? []).filter((x: any) => !x.voided);
    const row = { kind: 'check', cfg, id: 'F family new person', notSaved: ns, toasts, posts: postsLine(lost), verifies: verLine(lost), sameUuids: sameUuids(lost), others: lost.others, persons: persons.map((x: any) => `${x.display}:${x.uuid}`), rels: rels.map((r: any) => r.relationshipType.display), axe: ax };
    await lost.stop();
    expect(row.sameUuids).toBe(true);
    expect(persons.length, 'one person').toBe(1);
    expect(persons[0].uuid).toBe(lost.uuid());
    expect(rels.length, 'one link').toBe(1);
    await finish(page, row);
  });

  // ------------------------------------------------------------------ IMMUNIZATION
  // the look-before-resend GET is the first Immunization search after the lost POST (fhir2 calls carry _summary=data)
  const immLookup = (u: string, m: string) => m === 'GET' && u.includes('/Immunization?') && u.includes('patient=');
  const imms = async (api: APIRequestContext, p: string) => ((await j(api, `${FHIR}/Immunization?patient=${p}&_count=50`)).entry ?? []).map((e: any) => e.resource);

  for (const mode of ['drop', '401'] as const) {
    test(`I1-${mode} immunization (summary sheet): lost reply, look ${mode} -> Save again -> found, no 2nd POST, one dose`, async ({ page, app, api }, info) => {
      test.setTimeout(180_000);
      if (mode === '401') lightOnly(info);
      const cfg = cfgOf(info);
      const p = await restPatient(api, { visit: true });
      await app.goto(`/patient/${p.uuid}/summary`);
      await page.getByRole('button', { name: 'Add immunization' }).first().click();
      const dlg = page.getByRole('dialog', { name: 'Add immunization' });
      await expect(dlg).toBeVisible();
      await dlg.getByRole('radiogroup', { name: 'Vaccine' }).getByRole('radio').first().click();
      await dlg.getByLabel('Dose number').fill('1');
      const lost = await arm(page, /\/ws\/fhir2\/R4\/Immunization$/, { mode, verify: immLookup });
      const url0 = page.url();
      await dlg.getByRole('button', { name: 'Save', exact: true }).click();
      let ns = '';
      let extra: Record<string, unknown> = {};
      if (mode === '401') {
        extra = await reauth(page, cfg, `I1-${mode}`, url0);
        extra.dialogKept = await dlg.isVisible().catch(() => false);
      } else {
        ns = await notSavedShown(page, dlg);
        await shot(page, cfg, `I1-${mode}-not-saved`);
        extra.axe = await axe(page);
      }
      await dlg.getByRole('button', { name: 'Save', exact: true }).click();
      await waitText(page, SAVED_FIRST);
      await expect(dlg).toBeHidden({ timeout: 15_000 });
      await shot(page, cfg, `I1-${mode}-after`);
      await page.waitForTimeout(800);
      const list = await imms(api, p.uuid);
      const row = { kind: 'check', cfg, id: `I1 immunization summary, look ${mode}`, notSaved: ns, posts: postsLine(lost), verifies: verLine(lost), server: list.map((i: any) => `${i.vaccineCode?.coding?.[0]?.display ?? i.vaccineCode?.text}:${i.id}`), ...extra };
      await lost.stop();
      expect(lost.posts.length, 'look first found it: no second POST').toBe(1);
      expect(list.length, 'one dose').toBe(1);
      await finish(page, row);
    });
  }

  test('I2 Give vaccines (Immunizations screen): lost reply + blocked look -> Save again -> found, one dose', async ({ page, app, api }, info) => {
    test.setTimeout(180_000);
    lightOnly(info);
    const cfg = cfgOf(info);
    const p = await restPatient(api, { visit: true });
    await app.goto(`/patient/${p.uuid}/immunizations?give=1`);
    const dlg = page.getByRole('dialog', { name: 'Give vaccines' });
    await expect(dlg).toBeVisible({ timeout: 20_000 });
    await dlg.getByRole('checkbox').first().click();
    const lost = await arm(page, /\/ws\/fhir2\/R4\/Immunization$/, { verify: immLookup });
    await dlg.getByTestId('give-save').click();
    const ns = await notSavedShown(page, dlg);
    await shot(page, cfg, 'I2-give-not-saved');
    const ax = await axe(page);
    await dlg.getByTestId('give-save').click();
    await waitText(page, SAVED_FIRST);
    await expect(dlg).toBeHidden({ timeout: 15_000 });
    await shot(page, cfg, 'I2-give-after');
    await page.waitForTimeout(800);
    const list = await imms(api, p.uuid);
    const row = { kind: 'check', cfg, id: 'I2 Give vaccines', notSaved: ns, posts: postsLine(lost), verifies: verLine(lost), server: list.map((i: any) => i.id), axe: ax };
    await lost.stop();
    expect(lost.posts.length, 'look first found it: no second POST').toBe(1);
    expect(list.length, 'one dose').toBe(1);
    await finish(page, row);
  });

  // ------------------------------------------------------------------ APPOINTMENTS (both Book paths)
  for (const where of ['appointments', 'summary'] as const) {
    test(`B-${where} book appointment: lost reply + blocked look -> Book again -> found, no 2nd POST, one appointment`, async ({ page, app, api }, info) => {
      test.setTimeout(180_000);
      lightOnly(info);
      const cfg = cfgOf(info);
      const p = await restPatient(api, { visit: true });
      await app.goto(`/patient/${p.uuid}/${where}`);
      const dlg = page.getByRole('dialog', { name: 'Book appointment' });
      await expect(async () => {
        await page.getByRole('button', { name: 'Book appointment' }).last().click();
        await expect(dlg).toBeVisible({ timeout: 3000 });
      }).toPass({ timeout: 20_000 });
      const services = dlg.getByRole('radiogroup', { name: 'Service' });
      await expect(services.getByRole('radio').first()).toBeVisible({ timeout: 20_000 });
      if (!(await services.getByRole('radio', { checked: true }).count())) await services.getByRole('radio').first().click();
      await dlg.getByRole('button', { name: 'Tomorrow' }).click();
      await dlg.getByLabel('Time').fill(where === 'summary' ? '11:15' : '10:30');
      const lost = await arm(page, /\/ws\/rest\/v1\/appointment$/, {
        verify: (u, m, b) => m === 'POST' && u.includes('/appointments/search') && b.includes(p.uuid),
      });
      await dlg.getByRole('button', { name: 'Book', exact: true }).click();
      const ns = await notSavedShown(page, dlg);
      await shot(page, cfg, `B-${where}-not-saved`);
      const ax = await axe(page);
      await dlg.getByRole('button', { name: 'Book', exact: true }).click();
      await waitText(page, SAVED_FIRST);
      await expect(dlg).toBeHidden({ timeout: 15_000 });
      await shot(page, cfg, `B-${where}-after`);
      await page.waitForTimeout(800);
      const appts = ((await (await api.post(`${REST}/appointments/search`, { data: { patientUuid: p.uuid, startDate: new Date(Date.now() - 86400_000).toISOString() } })).json().catch(() => [])) as Array<any>).filter((a) => a.status !== 'Cancelled');
      const row = { kind: 'check', cfg, id: `B ${where} book appointment`, notSaved: ns, posts: postsLine(lost), verifies: verLine(lost), server: appts.map((a) => `${a.service?.name}:${a.startDateTime}:${a.uuid}`), axe: ax };
      await lost.stop();
      expect(lost.posts.length, 'look first found it: no second POST').toBe(1);
      expect(appts.length, 'one appointment').toBe(1);
      await finish(page, row);
    });
  }

  // ------------------------------------------------------------------ ATTACHMENTS: Add record (summary) + result upload
  const attLookup = (p: string) => (u: string, m: string) => m === 'GET' && u.includes(`/attachment?patient=${p}`);
  const attachments = async (api: APIRequestContext, p: string) =>
    (await j(api, `${REST}/attachment?patient=${p}&includeEncounterless=true&v=custom:(uuid,comment,filename)`)).results ?? [];

  test('R1 Add record (summary): lost reply + blocked look -> Upload again -> found, no 2nd POST, one attachment', async ({ page, app, api }, info) => {
    test.setTimeout(180_000);
    lightOnly(info);
    const cfg = cfgOf(info);
    const p = await restPatient(api, { visit: true });
    await app.goto(`/patient/${p.uuid}/summary`);
    await page.getByRole('button', { name: 'Add record' }).first().click();
    const dlg = page.getByRole('dialog', { name: 'Add scanned record or photo' });
    await expect(dlg).toBeVisible();
    await dlg.getByTestId('attach-file').setInputFiles({ name: 'zzvg-record.png', mimeType: 'image/png', buffer: PNG });
    await dlg.getByLabel('Description').fill('Zzvg referral letter 18');
    const lost = await arm(page, /\/ws\/rest\/v1\/attachment$/, { verify: attLookup(p.uuid) });
    await dlg.getByRole('button', { name: 'Upload', exact: true }).click();
    const ns = await notSavedShown(page, dlg);
    await shot(page, cfg, 'R1-record-not-saved');
    const ax = await axe(page);
    await dlg.getByRole('button', { name: 'Upload', exact: true }).click();
    await waitText(page, SAVED_FIRST);
    await expect(dlg).toBeHidden({ timeout: 15_000 });
    await shot(page, cfg, 'R1-record-after');
    await page.waitForTimeout(800);
    const list = await attachments(api, p.uuid);
    const row = { kind: 'check', cfg, id: 'R1 Add record (summary)', notSaved: ns, posts: postsLine(lost), verifies: verLine(lost), server: list.map((a: any) => `${a.comment}:${a.uuid}`), axe: ax };
    await lost.stop();
    expect(lost.posts.length, 'look first found it: no second POST').toBe(1);
    expect(list.length, 'one attachment').toBe(1);
    await finish(page, row);
  });

  test('R2 result upload (Results, photo): lost reply + blocked look -> Upload again -> found, no 2nd POST, one file', async ({ page, app, api }, info) => {
    test.setTimeout(180_000);
    lightOnly(info);
    const cfg = cfgOf(info);
    const p = await restPatient(api, { visit: true });
    await app.goto(`/patient/${p.uuid}/results`);
    await page.getByRole('button', { name: /^Add (a )?result$/ }).first().click();
    await page.getByRole('dialog', { name: 'Add a result' }).getByRole('radio', { name: /^Take a photo/ }).click();
    const dlg = page.getByRole('dialog', { name: 'Photo of a result' });
    await expect(dlg).toBeVisible();
    await dlg.getByTestId('result-file').setInputFiles({ name: 'zzvg-result.png', mimeType: 'image/png', buffer: PNG });
    await dlg.getByLabel('What is it?').fill('Zzvg CBC report 18');
    const lost = await arm(page, /\/ws\/rest\/v1\/attachment$/, { verify: attLookup(p.uuid) });
    await dlg.getByRole('button', { name: 'Upload', exact: true }).click();
    const ns = await notSavedShown(page, dlg);
    await shot(page, cfg, 'R2-upload-not-saved');
    const ax = await axe(page);
    await dlg.getByRole('button', { name: 'Upload', exact: true }).click();
    await waitText(page, SAVED_FIRST);
    await expect(dlg).toBeHidden({ timeout: 15_000 });
    await shot(page, cfg, 'R2-upload-after');
    await page.waitForTimeout(800);
    const list = await attachments(api, p.uuid);
    const row = { kind: 'check', cfg, id: 'R2 result upload', notSaved: ns, posts: postsLine(lost), verifies: verLine(lost), server: list.map((a: any) => `${a.comment}:${a.uuid}`), axe: ax };
    await lost.stop();
    expect(lost.posts.length, 'look first found it: no second POST').toBe(1);
    expect(list.length, 'one attachment').toBe(1);
    await finish(page, row);
  });

  // ------------------------------------------------------------------ TYPED RESULT
  test('T typed result (Results): lost reply + blocked read-back -> Save results again -> one encounter, same uuids', async ({ page, app, api }, info) => {
    test.setTimeout(180_000);
    lightOnly(info);
    const cfg = cfgOf(info);
    const p = await restPatient(api, { visit: true });
    await app.goto(`/patient/${p.uuid}/results`);
    await page.getByRole('button', { name: /^Add (a )?result$/ }).first().click();
    await page.getByRole('dialog', { name: 'Add a result' }).getByRole('radio', { name: /^Type the values/ }).click();
    const pick = page.getByRole('dialog', { name: 'Which test?' });
    await pick.getByLabel(/^(Search tests|Another test \(outside report\))$/).fill('white blood');
    await pick.getByRole('radio', { name: /^White blood cells/ }).first().click();
    const rs = page.getByRole('dialog', { name: 'Results: White blood cells' });
    await rs.getByLabel('White blood cells', { exact: true }).fill('6.8');
    const lost = await arm(page, /\/ws\/rest\/v1\/encounter$/);
    await rs.getByRole('button', { name: 'Save results' }).click();
    const ns = await notSavedShown(page, rs);
    await shot(page, cfg, 'T-typed-not-saved');
    const ax = await axe(page);
    await rs.getByRole('button', { name: 'Save results' }).click();
    await waitText(page, SAVED_FIRST);
    await expect(rs).toBeHidden({ timeout: 15_000 });
    await shot(page, cfg, 'T-typed-after');
    await page.waitForTimeout(800);
    const encs = ((await j(api, `${REST}/encounter?patient=${p.uuid}&v=custom:(uuid,voided,encounterType:(display),obs:(uuid))`)).results ?? []).filter((e: any) => !e.voided);
    const obs = ((await j(api, `${REST}/obs?patient=${p.uuid}&concept=${WBC}&v=custom:(uuid,voided,value)`)).results ?? []).filter((o: any) => !o.voided);
    const row = { kind: 'check', cfg, id: 'T typed result', notSaved: ns, posts: postsLine(lost), verifies: verLine(lost), sameUuids: sameUuids(lost), uuids: lost.posts[0]?.uuids, server: encs.map((e: any) => `${e.encounterType.display}:${e.uuid}:obs${e.obs.length}`), wbc: obs.map((o: any) => o.value), axe: ax };
    await lost.stop();
    expect(lost.posts.length).toBe(2);
    expect(row.sameUuids).toBe(true);
    expect(encs.length, 'one result encounter').toBe(1);
    expect(encs[0].uuid).toBe(lost.uuid());
    expect(obs.length, 'one WBC value').toBe(1);
    await finish(page, row);
  });

  // ------------------------------------------------------------------ NOTE (360x800 dark subset only; light ran in VERIFY14)
  test('N1 note (dark subset): lost reply + blocked read-back -> Try again -> one note, same uuids', async ({ page, app, api }, info) => {
    test.setTimeout(180_000);
    test.skip(info.project.name !== DARK, '360x800 dark only (390 light passed in VERIFY14)');
    const cfg = cfgOf(info);
    const p = await restPatient(api, { visit: true });
    await app.goto(`/patient/${p.uuid}/notes/new`);
    await page.getByLabel('Assessment', { exact: true }).fill('Zzvg assessment 18 dark');
    await expect(page.getByRole('button', { name: 'Save note' })).toBeEnabled({ timeout: 20_000 });
    const lost = await arm(page, /\/ws\/rest\/v1\/encounter$/);
    await page.getByRole('button', { name: 'Save note' }).click();
    const ns = await notSavedShown(page);
    await shot(page, cfg, 'N1-note-not-saved');
    const ax = await axe(page);
    await page.getByRole('button', { name: 'Save note' }).click();
    await waitText(page, SAVED_FIRST);
    await page.waitForTimeout(1000);
    const encs = ((await j(api, `${REST}/encounter?patient=${p.uuid}&v=custom:(uuid,voided,obs:(uuid))`)).results ?? []).filter((e: any) => !e.voided);
    const row = { kind: 'check', cfg, id: 'N1 note (dark)', notSaved: ns, posts: postsLine(lost), verifies: verLine(lost), sameUuids: sameUuids(lost), server: encs.map((e: any) => `${e.uuid}:obs${e.obs.length}`), axe: ax };
    await lost.stop();
    expect(row.sameUuids).toBe(true);
    expect(encs.length).toBe(1);
    expect(encs[0].uuid).toBe(lost.uuid());
    await finish(page, row);
  });

  test('Z cleanup: void every Zzvg patient and person (sweep)', async ({ api }, info) => {
    test.skip(info.project.name !== LIGHT, 'once');
    test.setTimeout(300_000);
    await cleanAll(api);
    const r = await j(api, `${REST}/patient?q=${PREFIX}&v=custom:(uuid,person:(display))&limit=100`);
    for (const x of (r.results ?? []).filter((x: any) => (x.person.display as string).includes(PREFIX))) record({ kind: 'cleanup-sweep', patient: x.uuid, name: x.person.display, done: await voidPatient(api, x.uuid) });
    const persons = ((await j(api, `${REST}/person?q=${PREFIX}&v=custom:(uuid,display,voided)&limit=100`)).results ?? []).filter((x: any) => !x.voided && (x.display as string).includes(PREFIX));
    for (const x of persons) record({ kind: 'cleanup-person', person: x.uuid, name: x.display, status: (await api.delete(`${REST}/person/${x.uuid}`)).status() });
    const after = await j(api, `${REST}/patient?q=${PREFIX}&v=custom:(uuid)&limit=100`);
    const afterP = ((await j(api, `${REST}/person?q=${PREFIX}&v=custom:(uuid,voided)&limit=100`)).results ?? []).filter((x: any) => !x.voided);
    record({ kind: 'cleanup-check', remainingPatients: (after.results ?? []).length, remainingPersons: afterP.length });
    expect((after.results ?? []).length).toBe(0);
  });
});
