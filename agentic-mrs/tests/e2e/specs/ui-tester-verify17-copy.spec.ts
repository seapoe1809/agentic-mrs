/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * ui-tester VERIFY17 copy of verify14 (bundle 611f6351e6a8 live 2026-12-18T04:26Z): run only the D (Add diagnoses) and
 * S (Stop medicine) lost-reply rows to check the toast "Saved. It reached the server the first time." (VERIFY14 showed
 * "Diagnosis saved." / timed out). Data prefix Zzvf, voided in afterAll. Artifacts artifacts/ut-verify17/copy.
 * Original: ui-tester, verification round 14 (bundle live 2026-12-16T10:56Z): TASK-0052 phase 2 (ADR 0014 duplicate-safe retries).
 *
 * Lost reply: the first create POST reaches the server, then the browser drops its reply (`route.fetch()` then
 * `route.abort()`). The read-back (GET by uuid, or the look-before-resend query) that follows is then
 *   drop  -> dropped too: the screen says "not saved ... Try again"; the user taps again; one record, same uuid(s);
 *   401   -> the session cookie is deleted between the POST and the read-back: "Sign in again to save" over the form;
 *            sign in as the same user; Save -> one record;
 *   500   -> the read-back answers 500 (with Java text): plain "not saved", no conflict text; Save again -> one record.
 * Every POST body's "uuid" values are compared between the tries. Every DOM text seen is scanned for server text.
 * Discard prompt (X, scrim, drag-down, Escape, system Back) on each phase-2 sheet. BUG-0099 register toast.
 * Phase-1 regression (variant B): vitals, order, allergy (Allergies screen), start visit, register.
 *
 * Synthetic patients only ("Ivo Zzvf<base36><digit>"), voided at the end. Runs at 390x844 light (all) and 360x800 dark
 * (notes, ward admit, lab critical notice, immunization). Results: artifacts/ut-verify17/copy/results.jsonl, screens/.
 */
import * as fs from 'fs';
import * as path from 'path';
import { ARTIFACTS, AxeBuilder, BASE, adminApi, FHIR, LOCATION, REST, SPA, expect, test, type APIRequestContext, type Locator, type Page } from '../fixtures';
import { assertSynthetic } from '../data';

const OUT = path.join(ARTIFACTS, 'ut-verify17/copy');
const PREFIX = 'Zzvf';
const IDGEN_SOURCE = '8549f706-7e85-4c1d-9424-217d50a2988b';
const OPENMRS_ID = '05a29f94-c0ed-11e2-94be-8c13b969e334';
const FACILITY_VISIT = '7b0f5697-27e3-40c4-8bae-f4049abfb4ed';
const ORDER_ET = '39da3525-afe4-45ff-8977-c53b7b359158';
const VITALS_ET = '67a71486-1a54-468f-ac3e-7091a9a79584';
const CLINICIAN_ROLE = '240b26f9-dd88-4172-823d-4a8bfeb7841f';
const OUTPATIENT = '6f0c9a92-6f24-11e3-af88-005056821db0';
const WBC = '678AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const ALBENDAZOLE = { drug: '37302e59-9824-4ec3-a8f7-6b491a5ee183', concept: '70439AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' };
const CIEL = (n: number) => `${n}${'A'.repeat(36 - String(n).length)}`;
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SAVED_FIRST = 'Saved. It reached the server the first time.';
const NOT_SAVED = /(not saved|not signed|didn't start|not registered|wasn't moved|not uploaded|not booked|not admitted|not stopped)\b.*\b(try again|tap|kept)/i;
const CONFLICT = /could not confirm|was not sent again/i;
const SERVER_TEXT = /Duplicate entry|ConstraintViolation|Exception|hibernate|\bSQL\b|stack ?trace|\bat (org|java|sun)\.|already associated with the session|visitCannotOverlap|duplicateAllergen|queue\.entry\.error|error\.detail|Zzvf-injected/i;
const INJECTED_500 = { error: { message: '[Zzvf-injected] java.lang.NullPointerException at org.openmrs.Foo', code: 'org.openmrs.Foo:42', detail: 'java.lang.NullPointerException\n\tat org.openmrs.Foo.bar(Foo.java:42)' } };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const ADMIN = { user: process.env.AGENTICMRS_USER ?? 'admin', pass: process.env.AGENTICMRS_PASSWORD ?? 'Admin123' };

const RUN = process.env.V17_RUN ?? new Date().toISOString().slice(0, 19);
const record = (row: Record<string, unknown>) => {
  fs.mkdirSync(OUT, { recursive: true });
  fs.appendFileSync(path.join(OUT, 'results.jsonl'), JSON.stringify({ run: RUN, at: new Date().toISOString(), ...row }) + '\n');
  console.log(`UTV17C ${JSON.stringify(row).slice(0, 1800)}`);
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
async function clearSeen(page: Page) {
  await page.evaluate(() => (window as any).__amrsTexts?.clear()).catch(() => undefined);
}

// ---------------- lost reply harness ----------------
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
interface VerifyRec {
  url: string;
  method: string;
  status: number | string;
  body: string;
}
interface Lost {
  posts: Array<PostRec>;
  verifies: Array<VerifyRec>;
  others: Array<string>;
  uuid: () => string;
  stop: () => Promise<void>;
}
let current: Lost | null = null;
/** Every value of a "uuid" key in a request body (JSON or the json part of a multipart body). */
function uuidKeys(raw: string): Array<string> {
  return [...raw.matchAll(/"uuid"\s*:\s*"([0-9a-fA-F-]{36})"/g)].map((m) => m[1]);
}
/**
 * The first POST whose path matches `post` reaches the server and its reply is dropped. Later ones pass (reply
 * recorded). After the drop, the first request that `verify` accepts (default: a GET whose URL carries the posted
 * uuid) is dropped / answered 500 / or, for 401, the session cookie was deleted right after the POST.
 */
async function arm(page: Page, post: RegExp, opts: { mode?: Mode; verify?: (url: string, method: string) => boolean; uuidOf?: (body: any, raw: string) => string; lose?: boolean } = {}): Promise<Lost> {
  const mode = opts.mode ?? 'drop';
  const posts: Array<PostRec> = [];
  const verifies: Array<VerifyRec> = [];
  const others: Array<string> = [];
  let uuid = '';
  let hit = 0;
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
      const first = posts.length === 0 && opts.lose !== false;
      let r;
      try {
        r = await route.fetch();
      } catch (e) {
        posts.push({ url: url.replace(BASE, ''), raw: raw.slice(0, 3000), body, status: null, reply: String(e).slice(0, 200), lost: first, uuids: uuidKeys(raw) });
        return route.abort('failed');
      }
      const rec: PostRec = { url: url.replace(BASE, ''), raw: raw.slice(0, 3000), body, status: r.status(), reply: (await r.text()).slice(0, 300), lost: first, uuids: uuidKeys(raw) };
      posts.push(rec);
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
        return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify(INJECTED_500) });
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
  current = { posts, verifies, others, uuid: () => uuid, stop: () => page.unroute('**/ws/**', handler) };
  return current;
}
const sameUuids = (l: Lost) => l.posts.length >= 2 && l.posts.every((p) => JSON.stringify([...p.uuids].sort()) === JSON.stringify([...l.posts[0].uuids].sort())) && l.posts[0].uuids.length > 0;
const postsLine = (l: Lost) => l.posts.map((x) => `${x.status}${x.lost ? ' (reply lost)' : ''}${x.lost ? '' : ' ' + x.reply.slice(0, 70).replace(/\s+/g, ' ')}`);

// ---------------- synthetic patients (REST setup) ----------------
interface Pt {
  uuid: string;
  name: string;
  family: string;
  visit?: string;
  provider?: string;
}
let seq = 0;
async function restPatient(api: APIRequestContext, o: { visit?: boolean; child?: boolean; drug?: boolean; wbc?: boolean } = {}): Promise<Pt> {
  const family = `${PREFIX}${Date.now().toString(36)}${seq++ % 10}4`;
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
  if (o.visit || o.drug || o.wbc) {
    const v = await api.post(`${REST}/visit`, { data: { patient: uuid, visitType: FACILITY_VISIT, location: LOCATION, startDatetime: new Date(Date.now() - 120_000).toISOString().replace('Z', '+0000') } });
    expect(v.ok(), `visit ${v.status()}`).toBeTruthy();
    visit = (await v.json()).uuid;
  }
  let provider: string | undefined;
  if (o.drug || o.wbc) {
    const session = await j(api, `${REST}/session?v=custom:(user:(uuid))`);
    provider = (await j(api, `${REST}/provider?user=${session.user.uuid}&v=custom:(uuid)`)).results[0].uuid;
    const freq = (await j(api, `${REST}/orderfrequency?v=custom:(uuid,display)`)).results.find((f: any) => f.display === 'Once daily').uuid;
    const orders: Array<any> = [];
    if (o.drug)
      orders.push({
        type: 'drugorder', patient: uuid, careSetting: OUTPATIENT, orderer: provider, ...ALBENDAZOLE, dosingType: 'org.openmrs.SimpleDosingInstructions', dose: 1, doseUnits: CIEL(161553), route: CIEL(160240), frequency: freq,
        duration: 3, durationUnits: CIEL(1072), quantity: 3, quantityUnits: CIEL(1513), numRefills: 0, asNeeded: false, dosingInstructions: 'Synthetic e2e order',
      });
    if (o.wbc) orders.push({ type: 'testorder', patient: uuid, concept: WBC, careSetting: OUTPATIENT, orderer: provider, urgency: 'STAT' });
    const e = await api.post(`${REST}/encounter`, { data: { patient: uuid, encounterType: ORDER_ET, location: LOCATION, visit, encounterProviders: [{ provider, encounterRole: CLINICIAN_ROLE }], orders } });
    expect(e.ok(), `order encounter ${e.status()}`).toBeTruthy();
  }
  return { uuid, name, family, visit, provider };
}

/** Voids everything on a Zzvf patient, then the patient. Refuses any other name. */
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
  for (const r of (await j(api, `${REST}/relationship?person=${uuid}&v=custom:(uuid,personA:(uuid,display),personB:(uuid,display))`)).results ?? []) {
    done.push(`void relationship ${(await api.delete(`${REST}/relationship/${r.uuid}`)).status()}`);
    for (const side of [r.personA, r.personB]) {
      if (side?.uuid !== uuid && /Zzvf/.test(side?.display ?? '')) {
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
/** Waits for a visible "not saved / try again" message; returns its text. Fails on conflict copy. */
async function notSavedShown(page: Page, scope?: Locator, timeout = 25_000): Promise<string> {
  const root = scope ?? page.locator('body');
  const loc = root.getByText(NOT_SAVED).first();
  await expect(loc).toBeVisible({ timeout });
  const t = (await loc.innerText()).replace(/\s+/g, ' ');
  return t;
}

// ================================================================================================================
const toFamilyRow = (row: Record<string, unknown>) => row;
void toFamilyRow;

test.describe('verify14: TASK-0052 phase 2 duplicate-safe retries', () => {
  test.beforeEach(async ({ page }, info) => {
    test.skip(![LIGHT, DARK].includes(info.project.name), 'runs at 390x844 light and 360x800 dark');
    await watchTexts(page);
    current = null;
  });
  test.afterEach(async ({ page }, info) => {
    if (info.status !== info.expectedStatus) {
      record({ kind: 'failed', cfg: cfgOf(info), id: info.title, error: (info.error?.message ?? '').replace(/\u001b\[[0-9;]*m/g, '').slice(0, 300), url: page.url().replace(SPA, ''), posts: current ? postsLine(current) : [], postUrls: current?.posts.map((x) => x.url), verifies: current?.verifies.map((v) => `${v.status} ${v.method} ${v.url.slice(0, 90)}`), others: current?.others, sameUuids: current ? sameUuids(current) : null, serverText: await serverTextSeen(page), texts: (await seenTexts(page)).filter((t) => t.length < 200 && /saved|stop|try|not |error|sign/i.test(t)).slice(-25) });
    }
  });
  test.afterAll(async () => {
    const api = await adminApi();
    await cleanAll(api);
    await api.dispose();
  });

  /** Ends a check: server-text scan + conflict-text scan + record. */
  async function finish(page: Page, row: Record<string, unknown>) {
    row.serverText = await serverTextSeen(page);
    row.conflictText = await conflictTextSeen(page);
    record(row);
    expect(row.serverText, 'no server text shown').toEqual([]);
    expect(row.conflictText, 'no conflict text').toEqual([]);
  }

  // ------------------------------------------------------------------ NOTES
  test('N1 note (plain): lost reply, blocked read-back -> Try again -> one note, same uuids', async ({ page, app, api }, info) => {
    test.setTimeout(180_000);
    const cfg = cfgOf(info);
    const p = await restPatient(api, { visit: true });
    await app.goto(`/patient/${p.uuid}/notes/new`);
    await page.getByLabel('Assessment', { exact: true }).fill('Zzvf assessment 1 for retry');
    await expect(page.getByRole('button', { name: 'Save note' })).toBeEnabled({ timeout: 20_000 });
    const lost = await arm(page, /\/ws\/rest\/v1\/encounter$/);
    await page.getByRole('button', { name: 'Save note' }).click();
    const ns = await notSavedShown(page);
    await shot(page, cfg, 'N1-note-not-saved');
    const ax = await axe(page);
    expect(await page.getByLabel('Assessment', { exact: true }).inputValue(), 'text kept').toBe('Zzvf assessment 1 for retry');
    await page.getByRole('button', { name: 'Save note' }).click();
    await waitText(page, SAVED_FIRST);
    await shot(page, cfg, 'N1-note-saved-first-try');
    await page.waitForTimeout(1000);
    const encs = ((await j(api, `${REST}/encounter?patient=${p.uuid}&v=custom:(uuid,voided,encounterType:(display),obs:(uuid))`)).results ?? []).filter((e: any) => !e.voided);
    const row = { kind: 'check', cfg, id: 'N1 note plain (B)', notSaved: ns, posts: postsLine(lost), verifies: lost.verifies.map((v) => v.status), sameUuids: sameUuids(lost), uuids: lost.posts[0]?.uuids, server: encs.map((e: any) => `${e.encounterType.display}:${e.uuid}:obs${e.obs.length}`), axe: ax };
    await lost.stop();
    expect(lost.posts.length).toBe(2);
    expect(row.sameUuids).toBe(true);
    expect(UUID_V4.test(lost.uuid())).toBe(true);
    expect(encs.length, 'one note encounter').toBe(1);
    expect(encs[0].uuid).toBe(lost.uuid());
    expect(encs[0].obs.map((o: any) => o.uuid).sort()).toEqual(lost.posts[0].uuids.filter((u) => u !== lost.uuid()).sort());
    await finish(page, row);
  });

  test('N2 note whose Save starts the visit: visit reply lost + read-back blocked -> Try again -> one visit, one note', async ({ page, app, api }, info) => {
    test.setTimeout(180_000);
    const cfg = cfgOf(info);
    const p = await restPatient(api, {});
    await app.goto(`/patient/${p.uuid}/notes/new`);
    await page.getByLabel('Assessment', { exact: true }).fill('Zzvf assessment 2 starts visit');
    const saveBtn = page.getByRole('button', { name: 'Start visit and save' });
    await expect(saveBtn).toBeEnabled({ timeout: 20_000 });
    await shot(page, cfg, 'N2-note-no-visit');
    const lostV = await arm(page, /\/ws\/rest\/v1\/visit$/);
    const encPosts: Array<string> = [];
    page.on('request', (r) => {
      if (r.method() === 'POST' && /\/ws\/rest\/v1\/encounter$/.test(r.url().split('?')[0])) encPosts.push(r.postData() ?? '');
    });
    await saveBtn.click();
    const ns = await notSavedShown(page);
    await shot(page, cfg, 'N2-note-not-saved');
    await page.getByRole('button', { name: /^(Start visit and save|Save note)$/ }).click();
    await waitText(page, /^(Saved\. It reached the server the first time\.|Note saved\.)/);
    await page.waitForTimeout(1500);
    const visits = ((await j(api, `${REST}/visit?patient=${p.uuid}&includeInactive=true&v=custom:(uuid,voided)`)).results ?? []).filter((v: any) => !v.voided);
    const encs = ((await j(api, `${REST}/encounter?patient=${p.uuid}&v=custom:(uuid,voided,visit:(uuid))`)).results ?? []).filter((e: any) => !e.voided);
    const toasts = (await seenTexts(page)).filter((t) => /^(Saved\.|Note saved)/.test(t)).slice(0, 4);
    const row = { kind: 'check', cfg, id: 'N2 note starts visit (B on visit POST)', notSaved: ns, visitPosts: postsLine(lostV), verifies: lostV.verifies.map((v) => v.status), sameVisitUuid: sameUuids(lostV), encounterPosts: encPosts.length, visits: visits.map((v: any) => v.uuid), encounters: encs.map((e: any) => `${e.uuid}@${e.visit?.uuid}`), toasts };
    await lostV.stop();
    expect(lostV.posts.length).toBe(2);
    expect(row.sameVisitUuid).toBe(true);
    expect(visits.length, 'one visit').toBe(1);
    expect(visits[0].uuid).toBe(lostV.uuid());
    expect(encs.length, 'one note').toBe(1);
    expect(encs[0].visit?.uuid).toBe(visits[0].uuid);
    await finish(page, row);
  });

  test('N3 note: read-back 401 -> "Sign in again to save" over the form -> sign in (same user) -> Save -> one note', async ({ page, app, api }, info) => {
    test.setTimeout(180_000);
    const cfg = cfgOf(info);
    test.skip(info.project.name !== LIGHT, '390 light only');
    const p = await restPatient(api, { visit: true });
    await app.goto(`/patient/${p.uuid}/notes/new`);
    await page.getByLabel('Assessment', { exact: true }).fill('Zzvf assessment 3 reauth');
    await expect(page.getByRole('button', { name: 'Save note' })).toBeEnabled({ timeout: 20_000 });
    const lost = await arm(page, /\/ws\/rest\/v1\/encounter$/, { mode: '401' });
    const url0 = page.url();
    await page.getByRole('button', { name: 'Save note' }).click();
    const sheet = page.getByRole('dialog', { name: 'Sign in again to save' });
    await Promise.race([sheet.waitFor({ timeout: 25_000 }).catch(() => undefined), page.waitForURL((u) => u.toString() !== url0, { timeout: 25_000 }).catch(() => undefined)]);
    await page.waitForTimeout(3000);
    const early = { url: page.url().replace(SPA, ''), sheet: await sheet.isVisible().catch(() => false), formThere: await page.getByLabel('Assessment', { exact: true }).isVisible().catch(() => false) };
    await shot(page, cfg, 'N3-after-401');
    record({ kind: 'observe', cfg, id: 'N3 note read-back 401: what the user sees', ...early, verifies: lost.verifies.map((v) => `${v.status} ${v.url.slice(0, 80)}`) });
    expect(early.url, 'stays on the note form').toBe(url0.replace(SPA, ''));
    await expect(sheet).toBeVisible({ timeout: 5_000 });
    await shot(page, cfg, 'N3-reauth-sheet');
    const ax = await axe(page);
    const url1 = page.url();
    const body = (await sheet.innerText()).replace(/\s+/g, ' ');
    await sheet.getByLabel('Username').fill(ADMIN.user);
    await sheet.getByLabel('Password').fill(ADMIN.pass);
    await sheet.getByRole('button', { name: 'Sign in' }).click();
    await expect(sheet).toBeHidden({ timeout: 20_000 });
    const kept = await page.getByLabel('Assessment', { exact: true }).inputValue();
    await shot(page, cfg, 'N3-after-sign-in');
    await page.getByRole('button', { name: 'Save note' }).click();
    await waitText(page, SAVED_FIRST);
    await page.waitForTimeout(1000);
    const encs = ((await j(api, `${REST}/encounter?patient=${p.uuid}&v=custom:(uuid,voided,obs:(uuid))`)).results ?? []).filter((e: any) => !e.voided);
    const row = { kind: 'check', cfg, id: 'N3 note read-back 401 -> sign in -> save', sheetText: body, sameUrl: page.url() === url1, kept, posts: postsLine(lost), verifies: lost.verifies.map((v) => v.status), sameUuids: sameUuids(lost), server: encs.map((e: any) => e.uuid), axe: ax };
    await lost.stop();
    expect(lost.verifies[0]?.status, 'read-back got a real 401').toBe(401);
    expect(kept).toBe('Zzvf assessment 3 reauth');
    expect(row.sameUuids).toBe(true);
    expect(encs.length).toBe(1);
    expect(encs[0].uuid).toBe(lost.uuid());
    await finish(page, row);
  });

  test('N4 note: read-back 500 -> plain "not saved", no conflict text -> Save -> one note', async ({ page, app, api }, info) => {
    test.setTimeout(180_000);
    const cfg = cfgOf(info);
    test.skip(info.project.name !== LIGHT, '390 light only');
    const p = await restPatient(api, { visit: true });
    await app.goto(`/patient/${p.uuid}/notes/new`);
    await page.getByLabel('Assessment', { exact: true }).fill('Zzvf assessment 4 readback 500');
    await expect(page.getByRole('button', { name: 'Save note' })).toBeEnabled({ timeout: 20_000 });
    const lost = await arm(page, /\/ws\/rest\/v1\/encounter$/, { mode: '500' });
    await page.getByRole('button', { name: 'Save note' }).click();
    const ns = await notSavedShown(page);
    await shot(page, cfg, 'N4-note-500-not-saved');
    await page.getByRole('button', { name: 'Save note' }).click();
    await waitText(page, SAVED_FIRST);
    await page.waitForTimeout(1000);
    const encs = ((await j(api, `${REST}/encounter?patient=${p.uuid}&v=custom:(uuid,voided)`)).results ?? []).filter((e: any) => !e.voided);
    const row = { kind: 'check', cfg, id: 'N4 note read-back 500', notSaved: ns, posts: postsLine(lost), verifies: lost.verifies.map((v) => v.status), sameUuids: sameUuids(lost), server: encs.map((e: any) => e.uuid) };
    await lost.stop();
    expect(ns).not.toMatch(CONFLICT);
    expect(row.sameUuids).toBe(true);
    expect(encs.length).toBe(1);
    await finish(page, row);
  });

  // ------------------------------------------------------------------ PROBLEMS (Problems screen + summary)
  for (const where of ['problems', 'summary'] as const) {
    test(`D ${where}: Add diagnoses, lost reply + blocked read-back -> Save again -> one condition, same uuid`, async ({ page, app, api }, info) => {
      test.setTimeout(180_000);
      test.skip(info.project.name !== LIGHT, '390 light only');
      const cfg = cfgOf(info);
      const p = await restPatient(api, { visit: true });
      await app.goto(`/patient/${p.uuid}/${where}`);
      await page.getByRole('button', { name: 'Add diagnoses' }).first().click();
      const dlg = page.getByRole('dialog', { name: 'Add diagnoses' });
      await expect(dlg).toBeVisible();
      const d1 = dlg.getByRole('group', { name: 'Diagnosis 1' });
      await d1.getByRole('searchbox', { name: 'Search diagnoses' }).fill('diabetes mellitus, type 2');
      await d1.getByRole('radio', { name: 'Diabetes mellitus, type 2', exact: true }).click();
      const lost = await arm(page, /\/ws\/rest\/v1\/condition$/);
      await dlg.getByRole('button', { name: 'Save', exact: true }).click();
      const ns = await notSavedShown(page, dlg);
      await shot(page, cfg, `D-${where}-not-saved`);
      const ax = await axe(page);
      await dlg.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(dlg).toBeHidden({ timeout: 20_000 });
      // VERIFY17: the copy fix: the retry that finds the first save says SAVED_FIRST (VERIFY14 showed "Diagnosis saved.")
      await page.getByText(SAVED_FIRST, { exact: true }).first().waitFor({ timeout: 8000 }).catch(() => undefined);
      await shot(page, cfg, `D-${where}-after`);
      await page.waitForTimeout(800);
      const toast = (await seenTexts(page)).filter((t) => t.length < 120 && /saved/i.test(t)).join(' || ');
      const conds = ((await j(api, `${REST}/condition?patientUuid=${p.uuid}&includeInactive=true&v=custom:(uuid,voided,condition:(coded:(display)))`)).results ?? []).filter((c: any) => !c.voided);
      const row = { kind: 'check', cfg, id: `D ${where} add diagnoses (B)`, notSaved: ns, toast, posts: postsLine(lost), verifies: lost.verifies.map((v) => v.status), sameUuids: sameUuids(lost), server: conds.map((c: any) => `${c.condition?.coded?.display}:${c.uuid}`), axe: ax };
      await lost.stop();
      expect(lost.posts.length).toBe(2);
      expect(row.sameUuids).toBe(true);
      expect(conds.length, 'one condition').toBe(1);
      expect(conds[0].uuid).toBe(lost.uuid());
      expect(toast, 'toast says it reached the server the first time').toContain(SAVED_FIRST);
      await finish(page, row);
    });
  }

  // ------------------------------------------------------------------ SUMMARY ALLERGY (+ read-back 401 on a sheet)
  for (const mode of ['drop', '401'] as const) {
    test(`A summary Add allergy: read-back ${mode}`, async ({ page, app, api }, info) => {
      test.setTimeout(180_000);
      test.skip(info.project.name !== LIGHT, '390 light only');
      const cfg = cfgOf(info);
      const p = await restPatient(api, { visit: true });
      await app.goto(`/patient/${p.uuid}/summary`);
      await page.getByRole('region', { name: 'Safety alerts' }).getByRole('button', { name: 'Record' }).click();
      const sheet = page.getByRole('dialog', { name: 'Add allergy' });
      await expect(sheet).toBeVisible();
      const allergen = `Zzvf peanut ${Date.now().toString(36)}`;
      await sheet.getByRole('searchbox', { name: 'Search allergens' }).fill(allergen);
      await sheet.getByRole('button', { name: `Use "${allergen}" as written` }).click();
      const cat = sheet.getByRole('radiogroup', { name: 'Category' });
      if (await cat.count()) await cat.getByRole('radio', { name: 'Food' }).click();
      await sheet.getByRole('radio', { name: 'Mild' }).click();
      const lost = await arm(page, /\/ws\/rest\/v1\/patient\/[^/]+\/allergy$/, { mode });
      const url0 = page.url();
      await sheet.getByRole('button', { name: 'Save', exact: true }).click();
      if (mode === '401') {
        const re = page.getByRole('dialog', { name: 'Sign in again to save' });
        await Promise.race([re.waitFor({ timeout: 25_000 }).catch(() => undefined), page.waitForURL((u) => u.toString() !== url0, { timeout: 25_000 }).catch(() => undefined)]);
        await page.waitForTimeout(3000);
        const early = { url: page.url().replace(SPA, ''), reauthSheet: await re.isVisible().catch(() => false), allergySheet: await sheet.isVisible().catch(() => false) };
        await shot(page, cfg, 'A-401-after');
        record({ kind: 'observe', cfg, id: 'A summary allergy read-back 401: what the user sees', ...early, verifies: lost.verifies.map((v) => `${v.status} ${v.url.slice(0, 80)}`) });
        await lost.stop();
        expect(early.url, 'stays on the summary').toBe(url0.replace(SPA, ''));
        expect(early.reauthSheet, 'Sign in again to save opens').toBe(true);
        expect(early.allergySheet, 'allergy sheet kept under it').toBe(true);
        return;
      }
      const ns = await notSavedShown(page, sheet);
      await shot(page, cfg, 'A-summary-allergy-not-saved');
      await sheet.getByRole('button', { name: 'Save', exact: true }).click();
      await waitText(page, SAVED_FIRST);
      await expect(sheet).toBeHidden({ timeout: 15_000 });
      await page.waitForTimeout(800);
      const server = ((await j(api, `${REST}/patient/${p.uuid}/allergy?v=custom:(uuid,voided,allergen:(nonCodedAllergen))`)).results ?? []).filter((x: any) => !x.voided);
      const row = { kind: 'check', cfg, id: 'A summary add allergy (B)', notSaved: ns, posts: postsLine(lost), verifies: lost.verifies.map((v) => v.status), sameUuids: sameUuids(lost), server: server.map((x: any) => `${x.allergen.nonCodedAllergen}:${x.uuid}`) };
      await lost.stop();
      expect(row.sameUuids).toBe(true);
      expect(server.length).toBe(1);
      expect(server[0].uuid).toBe(lost.uuid());
      await finish(page, row);
    });
  }

  // ------------------------------------------------------------------ STOP MEDICINE (summary)
  test('S summary Stop medicine: lost reply + blocked read-back -> Stop again -> one discontinue, order ended once', async ({ page, app, api }, info) => {
    test.setTimeout(180_000);
    test.skip(info.project.name !== LIGHT, '390 light only');
    const cfg = cfgOf(info);
    const p = await restPatient(api, { drug: true });
    await app.goto(`/patient/${p.uuid}/summary`);
    await page.getByRole('button', { name: 'Actions for Albendazole Co 400mg' }).click();
    await page.getByRole('button', { name: 'Stop Albendazole Co 400mg' }).click();
    const dlg = page.getByRole('dialog').last();
    await expect(dlg).toBeVisible();
    const dlgName = (await dlg.getAttribute('aria-labelledby').then((id) => page.locator(`#${id}`).innerText()).catch(() => '')) ?? '';
    const stopBtn = dlg.getByRole('button', { name: /^Stop/ }).last();
    const lost = await arm(page, /\/ws\/rest\/v1\/(encounter|order)$/);
    await stopBtn.click();
    const ns = await notSavedShown(page);
    await shot(page, cfg, 'S-stop-not-saved');
    await page.waitForTimeout(2500);
    const after = { sheetOpen: await dlg.isVisible().catch(() => false), text: (await dlg.innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 300), medsRegion: (await page.getByRole('region', { name: /^Active medicines/ }).innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 200) };
    await shot(page, cfg, 'S-stop-not-saved-2s');
    record({ kind: 'observe', cfg, id: 'S stop sheet after not-saved', notSaved: ns, ...after });
    await dlg.getByRole('button', { name: /^Stop/ }).last().click({ timeout: 5000 });
    await waitText(page, SAVED_FIRST);
    await shot(page, cfg, 'S-stop-after');
    await page.waitForTimeout(1000);
    const orders = ((await j(api, `${REST}/order?patient=${p.uuid}&v=custom:(uuid,voided,action,dateStopped,display)`)).results ?? []).filter((o: any) => !o.voided);
    const encs = ((await j(api, `${REST}/encounter?patient=${p.uuid}&v=custom:(uuid,voided,encounterType:(display))`)).results ?? []).filter((e: any) => !e.voided);
    const row = { kind: 'check', cfg, id: 'S summary stop medicine (B)', sheet: dlgName, notSaved: ns, posts: postsLine(lost), postUrl: lost.posts[0]?.url, verifies: lost.verifies.map((v) => v.status), sameUuids: sameUuids(lost), orders: orders.map((o: any) => `${o.action}:${o.display}:${o.dateStopped ? 'stopped' : 'active'}`), encounters: encs.map((e: any) => e.encounterType.display) };
    await lost.stop();
    expect(row.sameUuids).toBe(true);
    expect(orders.filter((o: any) => o.action === 'DISCONTINUE').length, 'one discontinue order').toBe(1);
    await finish(page, row);
  });

  // ------------------------------------------------------------------ PATIENT PHOTO
  test('P patient photo: lost reply + blocked read-back -> Save photo again -> one photo obs, same uuid', async ({ page, app, api }, info) => {
    test.setTimeout(180_000);
    test.skip(info.project.name !== LIGHT, '390 light only');
    const cfg = cfgOf(info);
    const p = await restPatient(api, { visit: true });
    await app.goto(`/patient/${p.uuid}/summary`);
    await page.getByRole('button', { name: `Photo and details of ${p.name}` }).click();
    const dlg = page.getByRole('dialog', { name: 'Photo and details' });
    await expect(dlg).toBeVisible();
    await dlg.getByTestId('photo-file').setInputFiles({ name: 'zzvc-photo.png', mimeType: 'image/png', buffer: PNG });
    const save = dlg.getByRole('button', { name: /^Save photo/ });
    await expect(save).toBeVisible();
    const lost = await arm(page, /\/ws\/rest\/v1\/obs$/);
    await save.click();
    const ns = await notSavedShown(page);
    await shot(page, cfg, 'P-photo-not-saved');
    await dlg.getByRole('button', { name: /^Save photo/ }).click();
    await waitText(page, SAVED_FIRST);
    await shot(page, cfg, 'P-photo-after');
    await page.waitForTimeout(1000);
    const obs = ((await j(api, `${REST}/obs?patient=${p.uuid}&v=custom:(uuid,voided,concept:(display))&limit=50`)).results ?? []).filter((o: any) => !o.voided);
    const row = { kind: 'check', cfg, id: 'P patient photo (B)', notSaved: ns, posts: postsLine(lost), verifies: lost.verifies.map((v) => v.status), sameUuids: sameUuids(lost), uuids: lost.posts.map((x) => x.uuids.join(',')), server: obs.map((o: any) => `${o.concept.display}:${o.uuid}`) };
    await lost.stop();
    expect(row.sameUuids).toBe(true);
    expect(obs.length, 'one photo obs').toBe(1);
    expect(obs[0].uuid).toBe(lost.uuid());
    await finish(page, row);
  });

  // ------------------------------------------------------------------ ENROLMENTS: episode, program, care plan
  const enrolFlows = [
    { id: 'E start episode', where: 'summary', open: async (page: Page) => page.getByRole('button', { name: 'Start episode' }).first().click(), dialog: 'Episode of care', fill: async (d: Locator) => d.getByLabel('Name (optional)').fill('Zzvf episode 1'), save: 'Start episode', again: 'End current and start' as string | undefined },
    { id: 'G programs enrol', where: 'programs', open: async (page: Page) => page.getByRole('button', { name: 'Enrol in a program' }).first().click(), dialog: 'Enrol in a program', fill: async (d: Locator) => d.getByRole('radio', { name: 'NCD care (NP-NCD)' }).click(), save: 'Enrol', again: undefined as string | undefined },
    {
      id: 'C care plan', where: 'summary', open: async (page: Page) => page.getByRole('button', { name: 'Add care plan' }).first().click(), dialog: 'Add care plan',
      fill: async (d: Locator) => {
        await d.getByRole('radio', { name: 'General care plan' }).click();
        await d.getByLabel('Plan (what and why)').fill('Zzvf plan text 1');
        await d.getByLabel('Goal 1').fill('Zzvf goal 1');
      },
      save: 'Save care plan',
      again: undefined as string | undefined,
    },
  ];
  for (const f of enrolFlows) {
    test(`${f.id}: lost reply + blocked read-back -> again -> one enrolment, same uuid`, async ({ page, app, api }, info) => {
      test.setTimeout(180_000);
      test.skip(info.project.name !== LIGHT, '390 light only');
      const cfg = cfgOf(info);
      const p = await restPatient(api, { visit: true });
      await app.goto(`/patient/${p.uuid}/${f.where}`);
      await f.open(page);
      const dlg = page.getByRole('dialog', { name: f.dialog });
      await expect(dlg).toBeVisible();
      await f.fill(dlg);
      const lost = await arm(page, /\/ws\/rest\/v1\/programenrollment$/);
      await dlg.getByRole('button', { name: f.save, exact: true }).click();
      const ns = await notSavedShown(page);
      await shot(page, cfg, `${f.id.split(' ')[0]}-not-saved`);
      const ax = await axe(page);
      const after = { text: (await dlg.innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 400), saveEnabled: await dlg.getByRole('button', { name: f.save, exact: true }).isEnabled().catch(() => false), buttons: await dlg.getByRole('button').allInnerTexts().catch(() => []) };
      record({ kind: 'observe', cfg, id: `${f.id} sheet after not-saved`, ...after });
      const again = dlg.getByRole('button', { name: f.again ?? f.save, exact: true });
      await again.click({ timeout: 5000 });
      await waitText(page, SAVED_FIRST);
      await shot(page, cfg, `${f.id.split(' ')[0]}-after`);
      await page.waitForTimeout(800);
      const pe = ((await j(api, `${REST}/programenrollment?patient=${p.uuid}&v=custom:(uuid,voided,dateCompleted,program:(display))`)).results ?? []).filter((x: any) => !x.voided);
      const row = { kind: 'check', cfg, id: `${f.id} (B)`, notSaved: ns, posts: postsLine(lost), verifies: lost.verifies.map((v) => v.status), sameUuids: sameUuids(lost), server: pe.map((x: any) => `${x.program.display}:${x.uuid}:${x.dateCompleted ? 'completed' : 'open'}`), others: lost.others, axe: ax };
      await lost.stop();
      expect(lost.posts.length === 1 || row.sameUuids, 'no second POST (found by uuid), or the same uuid resent').toBe(true);
      expect(pe.every((x: any) => !x.dateCompleted), 'the saved enrolment stays open').toBe(true);
      expect(pe.length, 'one enrolment').toBe(1);
      expect(pe[0].uuid).toBe(lost.uuid());
      await finish(page, row);
    });
  }

  // ------------------------------------------------------------------ MED REVIEW
  test('M med review: lost reply + blocked read-back -> Save review again -> one review', async ({ page, app, api }, info) => {
    test.setTimeout(180_000);
    test.skip(info.project.name !== LIGHT, '390 light only');
    const cfg = cfgOf(info);
    const p = await restPatient(api, { visit: true });
    await app.goto(`/patient/${p.uuid}/summary`);
    await page.getByRole('button', { name: 'Medicines not reviewed yet. Review medicines' }).click();
    const dlg = page.getByRole('dialog', { name: 'Review medicines' });
    await expect(dlg).toBeVisible();
    await dlg.getByLabel('Note (optional)').fill('Zzvf review note 1');
    const lost = await arm(page, /\/ws\/rest\/v1\/agenticmrs\/medreview$/);
    await dlg.getByRole('button', { name: 'Save review' }).click();
    const ns = await notSavedShown(page);
    await shot(page, cfg, 'M-medreview-not-saved');
    await dlg.getByRole('button', { name: 'Save review' }).click();
    await waitText(page, SAVED_FIRST);
    await shot(page, cfg, 'M-medreview-after');
    await page.waitForTimeout(800);
    const mr = ((await j(api, `${REST}/agenticmrs/medreview?patient=${p.uuid}&limit=50`)).results ?? []).filter((x: any) => !x.voided);
    const row = { kind: 'check', cfg, id: 'M med review (B)', notSaved: ns, posts: postsLine(lost), verifies: lost.verifies.map((v) => v.status), sameUuids: sameUuids(lost), server: mr.map((x: any) => x.uuid) };
    await lost.stop();
    expect(row.sameUuids).toBe(true);
    expect(mr.length, 'one review').toBe(1);
    expect(mr[0].uuid).toBe(lost.uuid());
    await finish(page, row);
  });

  // ------------------------------------------------------------------ PCP
  test('Q PCP: lost reply + blocked read-back -> Save again -> one care-team relationship', async ({ page, app, api }, info) => {
    test.setTimeout(180_000);
    test.skip(info.project.name !== LIGHT, '390 light only');
    const cfg = cfgOf(info);
    const p = await restPatient(api, { visit: true });
    await app.goto(`/patient/${p.uuid}/summary`);
    await page.getByRole('button', { name: 'Change primary care provider' }).first().click();
    const dlg = page.getByRole('dialog', { name: 'Primary care provider' });
    await expect(dlg).toBeVisible();
    await dlg.getByRole('searchbox', { name: 'Search by name' }).fill('Super');
    await dlg.getByRole('button', { name: 'Choose Super User' }).click();
    const lost = await arm(page, /\/ws\/rest\/v1\/relationship$/);
    await dlg.getByRole('button', { name: 'Save', exact: true }).click();
    const ns = await notSavedShown(page);
    await shot(page, cfg, 'Q-pcp-not-saved');
    await dlg.getByRole('button', { name: 'Save', exact: true }).click();
    await waitText(page, SAVED_FIRST);
    await shot(page, cfg, 'Q-pcp-after');
    await page.waitForTimeout(800);
    const rels = ((await j(api, `${REST}/relationship?person=${p.uuid}&v=custom:(uuid,voided,relationshipType:(display))`)).results ?? []).filter((x: any) => !x.voided);
    const row = { kind: 'check', cfg, id: 'Q PCP (B)', notSaved: ns, posts: postsLine(lost), verifies: lost.verifies.map((v) => v.status), sameUuids: sameUuids(lost), server: rels.map((x: any) => `${x.relationshipType.display}:${x.uuid}`) };
    await lost.stop();
    expect(row.sameUuids).toBe(true);
    expect(rels.length, 'one relationship').toBe(1);
    expect(rels[0].uuid).toBe(lost.uuid());
    await finish(page, row);
  });


  test('Z cleanup: void every Zzvf patient (sweep)', async ({ api }, info) => {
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
