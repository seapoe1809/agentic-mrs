/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * ui-tester, verification round 13 (bundle live 2026-12-16T09:42Z).
 *
 * TASK-0052 phase 1 (ADR 0014 duplicate-safe retries), live, with a lost reply: the first create POST reaches the
 * server, then the browser drops the response (`route.fetch()` then `route.abort()`).
 *   A "lost reply": the phone reads the record back by uuid on its own -> "Saved. It reached the server the first time."
 *     with one POST and one record.
 *   B "blocked read-back": the read-back is dropped too -> "not saved ... Try again" -> the user taps again -> the
 *     second POST carries the SAME uuid(s) (server: duplicate) -> read-back -> one record.
 *   C (vitals) the user edits a value between the tries -> warning toast, the server keeps the first value.
 * Per flow (vitals, order sign lab + tablet, allergy add on the Allergies screen, start visit, register patient):
 * exactly one record on the server by REST GET, nested uuids (obs, order lines) the same in every POST body,
 * registration person.uuid == uuid with one idgen POST. Every DOM text seen during a test is scanned for server text
 * (duplicate key, stack traces, Hibernate). LAN: the app on plain http://<LAN IP> (not a secure context) mints v4 uuids
 * with getRandomValues. Coded problems: REST POST /condition (not FHIR), shown on the summary and on FHIR Condition
 * reads, from the Problems screen and from an AI note.
 *
 * BUG-0095: cashier (and front desk by design) sees Checkout in the dock while a visit is open; nurse does not.
 * BUG-0096: front desk, patient Appointments: Check in in the dock (lower 60 %), one status-change POST, no layout shift.
 *
 * Synthetic patients only ("Ivo Zzvb<base36>3"), voided at the end. Run with --project=phone-360x800-dark and
 * --project=phone-390x844-light. Results: artifacts/ut-verify13/results.jsonl, screens/.
 */
import * as fs from 'fs';
import * as path from 'path';
import { ARTIFACTS, AxeBuilder, BASE, adminApi, FHIR, LOCATION, REST, SPA, expect, test, type APIRequestContext, type Page } from '../fixtures';
import { assertSynthetic } from '../data';

const OUT = path.join(ARTIFACTS, 'ut-verify13');
const PREFIX = 'Zzvb';
const IDGEN_SOURCE = '8549f706-7e85-4c1d-9424-217d50a2988b';
const OPENMRS_ID = '05a29f94-c0ed-11e2-94be-8c13b969e334';
const FACILITY_VISIT = '7b0f5697-27e3-40c4-8bae-f4049abfb4ed';
const VITALS_ET = '67a71486-1a54-468f-ac3e-7091a9a79584';
const TRIAGE = 'd692a223-e140-11ee-bad2-0242ac120002';
const WAITING = '51ae5e4d-b72b-4912-bf31-a17efb690aeb';
const NOT_URGENT = 'f4620bfa-3625-4883-bd3f-84c2cce14470';
const OPD_SERVICE = '1ef43565-9c96-4f58-bfd2-c864c7cedac1';
const OTHER_ALLERGEN = '5622AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const MILD = '1498AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const LAN = process.env.V13_LAN ?? 'http://192.168.1.233/openmrs';
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SAVED_FIRST = 'Saved. It reached the server the first time.';
const FIRST_VERSION = 'The first version was saved. Your later changes were not saved. Check it and add the changes if needed.';
const SERVER_TEXT = /Duplicate entry|ConstraintViolation|Exception|hibernate|\bSQL\b|stack ?trace|\bat (org|java|sun)\.|already associated with the session|visitCannotOverlap|duplicateAllergen|queue\.entry\.error|error\.detail/i;
const THUMB_TOP = 0.4;

const RUN = process.env.V13_RUN ?? new Date().toISOString().slice(0, 19);
const record = (row: Record<string, unknown>) => {
  fs.mkdirSync(OUT, { recursive: true });
  fs.appendFileSync(path.join(OUT, 'results.jsonl'), JSON.stringify({ run: RUN, at: new Date().toISOString(), ...row }) + '\n');
  console.log(`UTV13 ${JSON.stringify(row).slice(0, 1500)}`);
};
async function shot(page: Page, cfg: string, name: string) {
  const file = path.join(OUT, 'screens', cfg, `${name}.png`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await page.screenshot({ path: file });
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
async function serverTextSeen(page: Page): Promise<Array<string>> {
  const texts: Array<string> = await page.evaluate(() => [...((window as any).__amrsTexts ?? [])]).catch(() => []);
  const now = await page.locator('body').innerText().catch(() => '');
  return [...texts, now].filter((t) => SERVER_TEXT.test(t)).map((t) => t.replace(/\s+/g, ' ').slice(0, 200));
}

// ---------------- lost reply harness ----------------
interface PostRec {
  url: string;
  body: any;
  status: number | null;
  reply: string;
  lost: boolean;
}
interface VerifyRec {
  url: string;
  status: number | string;
  body: string;
}
interface Lost {
  posts: Array<PostRec>;
  verifies: Array<VerifyRec>;
  uuid: () => string;
  stop: () => Promise<void>;
}
/**
 * Arms the page: the first POST matching `post` is sent to the server and its reply is dropped (route.fetch() then
 * route.abort()). Later matching POSTs pass (reply recorded). GETs whose URL carries the posted uuid are the
 * read-backs: with `blockVerify` the first one is dropped as well.
 */
async function armLostReply(page: Page, post: RegExp, opts: { blockVerify?: boolean; uuidOf?: (body: any) => string } = {}): Promise<Lost> {
  const posts: Array<PostRec> = [];
  const verifies: Array<VerifyRec> = [];
  let uuid = '';
  let blocked = 0;
  const uuidOf = opts.uuidOf ?? ((b: any) => b?.uuid ?? '');
  const handler = async (route: any) => {
    const req = route.request();
    const url: string = req.url();
    if (req.method() === 'POST' && post.test(url.split('?')[0])) {
      let body: any = null;
      try {
        body = req.postDataJSON();
      } catch {
        body = req.postData();
      }
      if (!uuid) uuid = uuidOf(body);
      const first = posts.length === 0;
      const r = await route.fetch();
      const rec: PostRec = { url: url.replace(BASE, '').replace(LAN, ''), body, status: r.status(), reply: (await r.text()).slice(0, 400), lost: first };
      posts.push(rec);
      if (first) return route.abort('failed');
      return route.fulfill({ response: r });
    }
    if (req.method() === 'GET' && uuid && url.includes(uuid)) {
      if (opts.blockVerify && blocked === 0) {
        blocked++;
        verifies.push({ url: url.replace(BASE, '').replace(LAN, ''), status: 'dropped', body: '' });
        return route.abort('failed');
      }
      const r = await route.fetch();
      verifies.push({ url: url.replace(BASE, '').replace(LAN, ''), status: r.status(), body: (await r.text()).slice(0, 400) });
      return route.fulfill({ response: r });
    }
    return route.fallback();
  };
  await page.route('**/ws/**', handler);
  return { posts, verifies, uuid: () => uuid, stop: () => page.unroute('**/ws/**', handler) };
}

/** Every `uuid` inside an array of nested items (obs groupMembers, orders). */
function nestedUuids(items: Array<any> | undefined): Array<string> {
  const out: Array<string> = [];
  const walk = (xs: Array<any> | undefined) =>
    (xs ?? []).forEach((x) => {
      if (x?.uuid) out.push(x.uuid);
      walk(x?.groupMembers);
    });
  walk(items);
  return out;
}

// ---------------- synthetic patients (REST setup) ----------------
interface Pt {
  uuid: string;
  name: string;
  family: string;
  visit?: string;
}
let seq = 0;
async function restPatient(api: APIRequestContext, withVisit: boolean): Promise<Pt> {
  const family = `${PREFIX}${Date.now().toString(36)}${seq++}3`;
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
  let visit: string | undefined;
  if (withVisit) {
    const v = await api.post(`${REST}/visit`, { data: { patient: uuid, visitType: FACILITY_VISIT, location: LOCATION, startDatetime: new Date(Date.now() - 120_000).toISOString().replace('Z', '+0000') } });
    expect(v.ok(), `visit ${v.status()}`).toBeTruthy();
    visit = (await v.json()).uuid;
  }
  return { uuid, name, family, visit };
}

/** Voids everything on a Zzvb patient, then the patient. Refuses any other name. */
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
  for (const a of (await j(api, `${REST}/patient/${uuid}/allergy?v=custom:(uuid)`)).results ?? []) {
    done.push(`void allergy ${(await api.delete(`${REST}/patient/${uuid}/allergy/${a.uuid}`)).status()}`);
  }
  for (const c of (await j(api, `${REST}/condition?patientUuid=${uuid}&includeInactive=true&v=custom:(uuid)`)).results ?? []) {
    done.push(`void condition ${(await api.delete(`${REST}/condition/${c.uuid}`)).status()}`);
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
  return done;
}

const toClean = new Set<string>();
async function cleanAll(api: APIRequestContext) {
  for (const u of toClean) {
    record({ kind: 'cleanup', patient: u, done: await voidPatient(api, u) });
    toClean.delete(u);
  }
}

async function waitForToast(page: Page, text: string, timeout = 20_000) {
  await expect(page.getByText(text, { exact: true }).first()).toBeVisible({ timeout });
}

// ================================================================================================================
test.describe('verify13: TASK-0052 duplicate-safe retries, BUG-0095, BUG-0096', () => {
  test.beforeEach(async ({ page }, info) => {
    test.skip(!['phone-360x800-dark', 'phone-390x844-light'].includes(info.project.name), 'runs at 360x800 dark and 390x844 light');
    await watchTexts(page);
  });
  test.afterAll(async () => {
    const api = await adminApi();
    await cleanAll(api);
    await api.dispose();
  });

  // -------------------------------------------- VITALS --------------------------------------------
  test('T1 vitals: lost reply / blocked read-back / edited between tries', async ({ page, app, api }, info) => {
    test.setTimeout(240_000);
    const cfg = cfgOf(info);
    const p = await restPatient(api, true);
    toClean.add(p.uuid);
    const encs = async () => ((await j(api, `${REST}/encounter?patient=${p.uuid}&encounterType=${VITALS_ET}&v=custom:(uuid,voided,obs:(uuid,display,value,groupMembers:(uuid)))`)).results ?? []).filter((e: any) => !e.voided);
    const fill = async (sys: string, dia: string, pulse: string) => {
      await page.getByLabel(/^Systolic/).fill(sys);
      await page.getByLabel(/^Diastolic/).fill(dia);
      await page.getByLabel(/^Pulse/).fill(pulse);
    };
    const open = async () => {
      await app.goto(`/patient/${p.uuid}/vitals`);
      await expect(page.getByRole('heading', { level: 1, name: 'Record vitals' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Save vitals' })).toBeEnabled({ timeout: 20_000 });
    };

    // A: lost reply -> read-back finds it -> "Saved. It reached the server the first time." (no second POST)
    await open();
    await fill('121', '79', '71');
    let lost = await armLostReply(page, /\/ws\/rest\/v1\/encounter$/);
    await page.getByRole('button', { name: 'Save vitals' }).click();
    await waitForToast(page, SAVED_FIRST);
    await shot(page, cfg, 'T1A-vitals-saved-first-try');
    await page.waitForTimeout(800);
    let list = await encs();
    const rowA = {
      kind: 'check', cfg, id: 'T1A vitals lost reply', posts: lost.posts.map((x) => `${x.status}${x.lost ? ' (reply lost)' : ''}`), verifies: lost.verifies.map((v) => v.status),
      uuidV4: UUID_V4.test(lost.uuid()), serverEncounters: list.length, serverUuid: list[0]?.uuid, postedUuid: lost.uuid(),
      obsMatch: JSON.stringify(nestedUuids(lost.posts[0]?.body?.obs).sort()) === JSON.stringify(list[0]?.obs?.flatMap((o: any) => [o.uuid, ...(o.groupMembers ?? []).map((g: any) => g.uuid)]).sort()),
      url: page.url().replace(SPA, ''),
    };
    record(rowA);
    expect(lost.posts.length, 'one POST (read-back decided, no resend)').toBe(1);
    expect(list.length, 'one vitals encounter').toBe(1);
    expect(list[0].uuid).toBe(lost.uuid());
    expect(rowA.uuidV4).toBe(true);
    expect(rowA.obsMatch, 'server obs uuids are the posted obs uuids').toBe(true);
    await lost.stop();

    // B: lost reply + read-back dropped -> "Vitals not saved ... Try again" -> tap again -> same uuids -> one record
    await open();
    await fill('122', '78', '73');
    lost = await armLostReply(page, /\/ws\/rest\/v1\/encounter$/, { blockVerify: true });
    await page.getByRole('button', { name: 'Save vitals' }).click();
    const notSaved = page.getByRole('alert').filter({ hasText: 'Vitals not saved. The server did not respond. Your entries are kept. Try again.' });
    await expect(notSaved).toBeVisible({ timeout: 20_000 });
    await shot(page, cfg, 'T1B-vitals-not-saved');
    const axeB = await axe(page);
    expect(await page.getByLabel(/^Pulse/).inputValue(), 'entries kept').toBe('73');
    await page.getByRole('button', { name: 'Save vitals' }).click();
    await waitForToast(page, SAVED_FIRST);
    await page.waitForTimeout(800);
    list = await encs();
    const bodies = lost.posts.map((x) => ({ uuid: x.body?.uuid, obs: nestedUuids(x.body?.obs) }));
    const rowB = {
      kind: 'check', cfg, id: 'T1B vitals blocked read-back', posts: lost.posts.map((x) => `${x.status}${x.lost ? ' (reply lost)' : ''} ${x.lost ? '' : x.reply.slice(0, 60).replace(/\s+/g, ' ')}`), verifies: lost.verifies.map((v) => v.status),
      sameUuid: bodies.length === 2 && bodies[0].uuid === bodies[1].uuid, sameObs: bodies.length === 2 && JSON.stringify(bodies[0].obs) === JSON.stringify(bodies[1].obs) && bodies[0].obs.length > 0,
      serverNew: list.length - 1, axe: axeB,
    };
    record(rowB);
    expect(lost.posts.length).toBe(2);
    expect(rowB.sameUuid, 'same encounter uuid on both tries').toBe(true);
    expect(rowB.sameObs, 'same obs uuids on both tries').toBe(true);
    expect(list.length, 'still one record per save (2 saves in total)').toBe(2);
    expect(list.map((e: any) => e.uuid)).toContain(bodies[0].uuid);
    await lost.stop();

    // C: blocked read-back, then the user edits Pulse before the second tap -> warning, server keeps the FIRST value
    await open();
    await fill('123', '77', '74');
    lost = await armLostReply(page, /\/ws\/rest\/v1\/encounter$/, { blockVerify: true });
    await page.getByRole('button', { name: 'Save vitals' }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'Vitals not saved.' })).toBeVisible({ timeout: 20_000 });
    await page.getByLabel(/^Pulse/).fill('88');
    await page.getByRole('button', { name: 'Save vitals' }).click();
    await waitForToast(page, FIRST_VERSION);
    await shot(page, cfg, 'T1C-vitals-first-version');
    await page.waitForTimeout(1200);
    list = await encs();
    const mine = list.find((e: any) => e.uuid === lost.uuid());
    const pulseObs = (mine?.obs ?? []).map((o: any) => o.display).filter((d: string) => /pulse/i.test(d));
    const rowC = {
      kind: 'check', cfg, id: 'T1C vitals edited between tries', posts: lost.posts.map((x) => x.status), sameUuid: lost.posts[0]?.body?.uuid === lost.posts[1]?.body?.uuid,
      serverPulse: pulseObs, encounters: list.length, landed: page.url().replace(SPA, ''),
    };
    record(rowC);
    expect(rowC.sameUuid).toBe(true);
    expect(list.length).toBe(3);
    expect(pulseObs.join(' '), 'server keeps the first value').toMatch(/74/);
    expect(pulseObs.join(' ')).not.toMatch(/88/);
    expect(page.url(), 'opens Vitals history').toMatch(/\/vitals\/history/);
    await lost.stop();
    const leaked = await serverTextSeen(page);
    record({ kind: 'check', cfg, id: 'T1 server text shown', leaked });
    expect(leaked).toEqual([]);
  });

  // -------------------------------------------- ORDERS --------------------------------------------
  test('T2 order sign (lab + tablet in one basket): blocked read-back -> same encounter + line uuids -> one encounter, 2 orders', async ({ page, app, api }, info) => {
    test.setTimeout(240_000);
    const cfg = cfgOf(info);
    const p = await restPatient(api, true);
    toClean.add(p.uuid);
    await app.goto(`/patient/${p.uuid}/orders/new`);
    await expect(page.getByRole('radio', { name: 'Labs' })).toBeChecked({ timeout: 20_000 });
    await page.getByRole('searchbox', { name: 'Search tests' }).fill('complete blood');
    await page.getByRole('radio', { name: 'Complete blood count panel', exact: true }).click();
    await page.getByRole('button', { name: 'Add another' }).click();
    await page.getByRole('radio', { name: 'Meds' }).click();
    const search = page.getByRole('searchbox', { name: 'Search medicines' });
    await search.fill('Paracetamol 500');
    await page.getByRole('radio', { name: /^Paracetamol 500mg\b/ }).first().click();
    await shot(page, cfg, 'T2-order-drug-form');
    // TASK-0050 form: unit, route and dispensing unit are filled in from the medicine (Tablet); chips for the rest
    await page.getByLabel('Dose', { exact: true }).fill('1');
    await page.getByRole('radio', { name: 'Once daily' }).or(page.getByRole('button', { name: 'Once daily' })).first().click();
    const threeDays = page.getByRole('radio', { name: '3 days' }).or(page.getByRole('button', { name: '3 days' })).first();
    await threeDays.click();
    const qty = page.getByLabel('Quantity to dispense', { exact: true });
    if ((await qty.count()) && !(await qty.first().inputValue().catch(() => ''))) await qty.first().fill('3');
    await shot(page, cfg, 'T2-order-drug-filled');
    await page.getByRole('button', { name: /^Review/ }).first().click();
    await expect(page.getByRole('heading', { level: 1, name: 'Review and sign' })).toBeVisible();
    await shot(page, cfg, 'T2-order-review');
    const sign = page.getByRole('button', { name: /^Sign/ }).last();
    const lost = await armLostReply(page, /\/ws\/rest\/v1\/encounter$/, { blockVerify: true });
    await sign.click();
    const ns = page.getByRole('alert').filter({ hasText: 'Order not signed. The server did not respond. Your entries are kept. Try again.' });
    await expect(ns).toBeVisible({ timeout: 20_000 });
    await shot(page, cfg, 'T2-order-not-signed');
    await page.getByRole('button', { name: /^Sign/ }).last().click();
    await waitForToast(page, SAVED_FIRST);
    await shot(page, cfg, 'T2-order-saved-first-try');
    await page.waitForTimeout(1000);
    const bodies = lost.posts.map((x) => ({ uuid: x.body?.uuid, orders: (x.body?.orders ?? []).map((o: any) => `${o.type}:${o.uuid}`) }));
    const orders = ((await j(api, `${REST}/order?patient=${p.uuid}&v=custom:(uuid,display,voided,orderType:(display),encounter:(uuid))`)).results ?? []).filter((o: any) => !o.voided);
    const encs = ((await j(api, `${REST}/encounter?patient=${p.uuid}&v=custom:(uuid,voided,encounterType:(display))`)).results ?? []).filter((e: any) => !e.voided);
    const postedLines = (lost.posts[0]?.body?.orders ?? []).map((o: any) => o.uuid).sort();
    const row = {
      kind: 'check', cfg, id: 'T2 order sign lab+tablet blocked read-back', posts: lost.posts.map((x) => `${x.status}${x.lost ? ' (reply lost)' : ''}`), verifies: lost.verifies.map((v) => v.status), bodies,
      serverOrders: orders.map((o: any) => `${o.orderType?.display}:${o.display}:${o.uuid}:enc=${o.encounter?.uuid}`), serverEncounters: encs.map((e: any) => `${e.encounterType.display}:${e.uuid}`),
      linesMatch: JSON.stringify(orders.map((o: any) => o.uuid).sort()) === JSON.stringify(postedLines),
    };
    record(row);
    expect(lost.posts.length).toBe(2);
    expect(bodies[0].uuid).toBe(bodies[1].uuid);
    expect(bodies[0].orders.length).toBe(2);
    expect(bodies[0].orders).toEqual(bodies[1].orders);
    expect(encs.length, 'one order encounter').toBe(1);
    expect(encs[0].uuid).toBe(bodies[0].uuid);
    expect(orders.length, 'one lab + one drug order').toBe(2);
    expect(row.linesMatch).toBe(true);
    await lost.stop();
    expect(await serverTextSeen(page)).toEqual([]);
  });

  // -------------------------------------------- ALLERGY --------------------------------------------
  test('T3 allergy add (Allergies screen): lost reply, then blocked read-back', async ({ page, app, api }, info) => {
    test.setTimeout(200_000);
    const cfg = cfgOf(info);
    const p = await restPatient(api, true);
    toClean.add(p.uuid);
    const add = async (allergen: string) => {
      await page.getByRole('button', { name: 'Add allergy' }).first().click();
      const sheet = page.getByRole('dialog', { name: 'Add allergy' });
      await expect(sheet).toBeVisible();
      await sheet.getByRole('searchbox', { name: 'Search allergens' }).or(sheet.getByLabel('Search allergens')).first().fill(allergen);
      await sheet.getByRole('button', { name: `Use "${allergen}" as written` }).click();
      await sheet.getByRole('radiogroup', { name: 'Category' }).getByRole('radio', { name: 'Food' }).click();
      await sheet.getByRole('radio', { name: 'Mild' }).click();
      return sheet;
    };
    await app.goto(`/patient/${p.uuid}/allergies`);
    await expect(page.getByRole('heading', { level: 1, name: 'Allergies' })).toBeVisible();
    // A
    const a1 = `Zzvb peanut ${Date.now().toString(36)}`;
    let sheet = await add(a1);
    let lost = await armLostReply(page, /\/ws\/rest\/v1\/patient\/[^/]+\/allergy$/);
    await sheet.getByRole('button', { name: 'Save', exact: true }).click();
    await waitForToast(page, SAVED_FIRST);
    await shot(page, cfg, 'T3A-allergy-saved-first-try');
    let server = ((await j(api, `${REST}/patient/${p.uuid}/allergy?v=custom:(uuid,voided,allergen:(nonCodedAllergen))`)).results ?? []).filter((x: any) => !x.voided);
    const rowA = { kind: 'check', cfg, id: 'T3A allergy lost reply', posts: lost.posts.map((x) => `${x.status}${x.lost ? ' (reply lost)' : ''}`), verifies: lost.verifies.map((v) => `${v.status} ${v.body.slice(0, 160)}`), server: server.map((x: any) => `${x.allergen.nonCodedAllergen}:${x.uuid}`), posted: lost.uuid() };
    record(rowA);
    expect(lost.posts.length).toBe(1);
    expect(server.filter((x: any) => x.allergen.nonCodedAllergen === a1).length).toBe(1);
    expect(server[0].uuid).toBe(lost.uuid());
    expect(lost.verifies[0]?.body ?? '', 'read-back carries the patient').toContain(p.uuid);
    await lost.stop();
    await expect(page.getByRole('button', { name: new RegExp(`^Open ${a1}`) })).toBeVisible({ timeout: 15_000 });
    // the A toast must be gone, so the B toast is B's own
    await expect(page.getByText(SAVED_FIRST, { exact: true })).toHaveCount(0, { timeout: 20_000 });
    // B
    const a2 = `Zzvb shrimp ${Date.now().toString(36)}`;
    sheet = await add(a2);
    lost = await armLostReply(page, /\/ws\/rest\/v1\/patient\/[^/]+\/allergy$/, { blockVerify: true });
    await sheet.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(sheet.getByText('Allergy not saved. Your entries are kept. Try again.')).toBeVisible({ timeout: 20_000 });
    await shot(page, cfg, 'T3B-allergy-not-saved');
    const axeB = await axe(page);
    await sheet.getByRole('button', { name: 'Save', exact: true }).click();
    await waitForToast(page, SAVED_FIRST);
    await expect(sheet).toBeHidden({ timeout: 15_000 });
    await shot(page, cfg, 'T3B-allergy-saved-first-try');
    server = ((await j(api, `${REST}/patient/${p.uuid}/allergy?v=custom:(uuid,voided,allergen:(nonCodedAllergen))`)).results ?? []).filter((x: any) => !x.voided);
    const rowB = {
      kind: 'check', cfg, id: 'T3B allergy blocked read-back', posts: lost.posts.map((x) => `${x.status}${x.lost ? ' (reply lost)' : ''} ${x.lost ? '' : x.reply.slice(0, 80).replace(/\s+/g, ' ')}`), verifies: lost.verifies.map((v) => v.status),
      sameUuid: lost.posts[0]?.body?.uuid === lost.posts[1]?.body?.uuid, server: server.map((x: any) => x.allergen.nonCodedAllergen), axe: axeB,
    };
    record(rowB);
    expect(lost.posts.length).toBe(2);
    expect(rowB.sameUuid).toBe(true);
    expect(lost.verifies.map((v) => v.status), 'dropped read-back, then a read-back after the second try').toEqual(['dropped', 200]);
    expect(server.filter((x: any) => x.allergen.nonCodedAllergen === a2).length).toBe(1);
    expect(server.length).toBe(2);
    await lost.stop();
    expect(await serverTextSeen(page)).toEqual([]);
  });

  // -------------------------------------------- START VISIT --------------------------------------------
  test('T4 start visit: lost reply, then blocked read-back', async ({ page, app, api }, info) => {
    test.setTimeout(200_000);
    const cfg = cfgOf(info);
    for (const variant of ['A', 'B'] as const) {
      const p = await restPatient(api, false);
      toClean.add(p.uuid);
      await app.goto(`/patient/${p.uuid}/summary`);
      await page.getByRole('button', { name: 'Start visit' }).first().click();
      const dlg = page.getByRole('dialog', { name: 'Start a visit?' });
      await expect(dlg).toBeVisible();
      const lost = await armLostReply(page, /\/ws\/rest\/v1\/visit$/, { blockVerify: variant === 'B' });
      await dlg.getByRole('button', { name: 'Start visit' }).click();
      if (variant === 'B') {
        await expect(page.getByText("The visit didn't start. Check your connection and try again.").first()).toBeVisible({ timeout: 20_000 });
        await shot(page, cfg, 'T4B-visit-not-started');
        await dlg.getByRole('button', { name: 'Start visit' }).click();
      }
      await waitForToast(page, SAVED_FIRST);
      await shot(page, cfg, `T4${variant}-visit-saved-first-try`);
      await page.waitForTimeout(800);
      const visits = ((await j(api, `${REST}/visit?patient=${p.uuid}&includeInactive=true&v=custom:(uuid,voided,stopDatetime)`)).results ?? []).filter((v: any) => !v.voided);
      const row = {
        kind: 'check', cfg, id: `T4${variant} start visit`, posts: lost.posts.map((x) => `${x.status}${x.lost ? ' (reply lost)' : ''} ${x.lost ? '' : x.reply.slice(0, 90).replace(/\s+/g, ' ')}`), verifies: lost.verifies.map((v) => v.status),
        sameUuid: lost.posts.every((x) => x.body?.uuid === lost.uuid()), server: visits.map((v: any) => v.uuid), posted: lost.uuid(),
        finishVisitShown: await page.getByRole('button', { name: 'Finish visit' }).first().isVisible().catch(() => false),
      };
      record(row);
      expect(lost.posts.length).toBe(variant === 'A' ? 1 : 2);
      expect(row.sameUuid).toBe(true);
      expect(visits.length, 'one visit').toBe(1);
      expect(visits[0].uuid).toBe(lost.uuid());
      await lost.stop();
    }
    expect(await serverTextSeen(page)).toEqual([]);
  });

  // -------------------------------------------- REGISTER --------------------------------------------
  test('T5 register patient: lost reply, then blocked read-back; one idgen POST, person.uuid == uuid', async ({ page, app, api }, info) => {
    test.setTimeout(200_000);
    const cfg = cfgOf(info);
    for (const variant of ['A', 'B'] as const) {
      const family = `${PREFIX}${Date.now().toString(36)}${variant}3`;
      const name = `Ivo ${family}`;
      assertSynthetic({ name });
      await app.goto(`/register?name=${encodeURIComponent(name)}`);
      await expect(page.getByLabel('Family name')).toHaveValue(family, { timeout: 20_000 });
      await page.getByRole('radio', { name: 'Male', exact: true }).click();
      await page.getByRole('radio', { name: 'Estimated age' }).click();
      await page.getByLabel('Years').fill('41');
      const w0 = app.writes.length;
      const lost = await armLostReply(page, /\/ws\/rest\/v1\/patient$/, { blockVerify: variant === 'B' });
      await page.getByRole('button', { name: 'Register patient' }).click();
      if (variant === 'B') {
        await expect(page.getByRole('alert').filter({ hasText: 'Patient not registered. The server did not respond. Your entries are kept. Try again.' })).toBeVisible({ timeout: 20_000 });
        await shot(page, cfg, 'T5B-register-not-registered');
        await page.getByRole('button', { name: 'Register patient' }).click();
      }
      await expect(page).toHaveURL(/\/patient\/[0-9a-f-]{36}\/summary$/, { timeout: 30_000 });
      const toastText = await page.getByText(/^(Saved\. It reached the server the first time\.|Patient registered: .+)$/).first().innerText({ timeout: 10_000 }).catch(() => '(no toast seen)');
      await shot(page, cfg, `T5${variant}-register-after`);
      const uuid = page.url().match(/patient\/([0-9a-f-]{36})\//)![1];
      toClean.add(uuid);
      const found = ((await j(api, `${REST}/patient?q=${family}&v=custom:(uuid,identifiers:(identifier,voided))`)).results ?? []) as Array<any>;
      const writes = app.writes.slice(w0).map((w) => `${w.method} ${w.url.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ':id')}`);
      const row = {
        kind: 'check', cfg, id: `T5${variant} register`, posts: lost.posts.map((x) => `${x.status}${x.lost ? ' (reply lost)' : ''} ${x.lost ? '' : x.reply.slice(0, 90).replace(/\s+/g, ' ')}`), verifies: lost.verifies.map((v) => v.status), writes,
        personUuidEqual: lost.posts.every((x) => x.body?.person?.uuid === x.body?.uuid && x.body?.uuid === lost.uuid()),
        identifiers: lost.posts.map((x) => (x.body?.identifiers ?? []).map((i: any) => i.identifier).join(',')),
        server: found.map((f) => `${f.uuid} ${f.identifiers.map((i: any) => i.identifier).join(',')}`), toast: toastText,
      };
      record(row);
      expect(lost.posts.length).toBe(variant === 'A' ? 1 : 2);
      expect(row.personUuidEqual, 'person.uuid == uuid on every try').toBe(true);
      expect(new Set(row.identifiers).size, 'same identifier each try').toBe(1);
      expect(writes.filter((w) => /idgen/.test(w)).length, 'one idgen POST').toBe(1);
      expect(found.length, 'one patient').toBe(1);
      expect(found[0].uuid).toBe(lost.uuid());
      expect(uuid).toBe(lost.uuid());
      await lost.stop();
    }
    expect(await serverTextSeen(page)).toEqual([]);
  });

  // -------------------------------------------- LAN (plain http, not a secure context) --------------------------------------------
  test('T6 LAN IP over plain http: not a secure context, uuid from getRandomValues (v4), lost reply still one record', async ({ browser, api }, info) => {
    test.setTimeout(200_000);
    const cfg = cfgOf(info);
    const p = await restPatient(api, true);
    toClean.add(p.uuid);
    const ctx = await browser.newContext({ ...info.project.use, baseURL: `${LAN}/`, serviceWorkers: 'block' } as any);
    const theme = (info.project.metadata as { theme?: string }).theme ?? 'light';
    await ctx.addInitScript((th) => {
      try {
        window.localStorage.setItem('agenticmrs.theme', th);
      } catch {
        /* none */
      }
      const w = window as any;
      w.__grv = [];
      const orig = crypto.getRandomValues.bind(crypto);
      crypto.getRandomValues = ((a: any) => {
        w.__grv.push(a?.length ?? -1);
        return orig(a);
      }) as any;
    }, theme);
    const s = await ctx.request.get(`${LAN}/ws/rest/v1/session`, { headers: { Authorization: 'Basic ' + Buffer.from('admin:Admin123').toString('base64') } });
    expect(s.ok()).toBeTruthy();
    await ctx.request.post(`${LAN}/ws/rest/v1/session`, { data: { sessionLocation: LOCATION } });
    const page = await ctx.newPage();
    await watchTexts(page);
    await page.goto(`${LAN}/spa/agenticmrs/patient/${p.uuid}/vitals`);
    await expect(page.getByRole('heading', { level: 1, name: 'Record vitals' })).toBeVisible({ timeout: 45_000 });
    const env = await page.evaluate(() => ({ secure: window.isSecureContext, randomUUID: typeof (crypto as any).randomUUID, origin: location.origin }));
    await expect(page.getByRole('button', { name: 'Save vitals' })).toBeEnabled({ timeout: 20_000 });
    await page.getByLabel(/^Systolic/).fill('119');
    await page.getByLabel(/^Diastolic/).fill('77');
    await page.getByLabel(/^Pulse/).fill('70');
    const lost = await armLostReply(page, /\/ws\/rest\/v1\/encounter$/);
    await page.getByRole('button', { name: 'Save vitals' }).click();
    await waitForToast(page, SAVED_FIRST);
    await shot(page, cfg, 'T6-lan-saved-first-try');
    const grv: Array<number> = await page.evaluate(() => (window as any).__grv);
    const body = lost.posts[0]?.body;
    const all = [body?.uuid, ...nestedUuids(body?.obs)];
    const encs = ((await j(api, `${REST}/encounter?patient=${p.uuid}&encounterType=${VITALS_ET}&v=custom:(uuid,voided)`)).results ?? []).filter((e: any) => !e.voided);
    const row = { kind: 'check', cfg, id: 'T6 LAN plain http', env, getRandomValues16: grv.filter((n) => n === 16).length, uuids: all.length, allV4: all.every((u) => UUID_V4.test(u ?? '')), distinct: new Set(all).size === all.length, posts: lost.posts.map((x) => x.status), server: encs.map((e: any) => e.uuid) };
    record(row);
    expect(env.secure, 'plain http LAN is not a secure context').toBe(false);
    expect(env.randomUUID, 'crypto.randomUUID is not there').toBe('undefined');
    expect(row.getRandomValues16, 'getRandomValues(16 bytes) used per uuid').toBeGreaterThanOrEqual(all.length);
    expect(row.allV4).toBe(true);
    expect(row.distinct).toBe(true);
    expect(encs.length).toBe(1);
    expect(encs[0].uuid).toBe(body.uuid);
    expect(await serverTextSeen(page)).toEqual([]);
    await lost.stop();
    await ctx.close();
  });

  // -------------------------------------------- CODED PROBLEMS --------------------------------------------
  test('T7 coded problem: REST POST /condition from Problems screen and from an AI note; on summary and FHIR Condition', async ({ page, app, api }, info) => {
    test.setTimeout(300_000);
    const cfg = cfgOf(info);
    const p = await restPatient(api, true);
    toClean.add(p.uuid);
    // (a) Problems screen
    await app.goto(`/patient/${p.uuid}/problems`);
    await expect(page.getByRole('heading', { level: 1, name: 'Problems' })).toBeVisible();
    await page.getByRole('button', { name: 'Add diagnoses' }).first().click();
    const dlg = page.getByRole('dialog', { name: 'Add diagnoses' });
    await expect(dlg).toBeVisible();
    const d1 = dlg.getByRole('group', { name: 'Diagnosis 1' });
    await d1.getByRole('searchbox', { name: 'Search diagnoses' }).fill('diabetes mellitus, type 2');
    await d1.getByRole('radio', { name: 'Diabetes mellitus, type 2', exact: true }).click();
    const w0 = app.writes.length;
    const reqs: Array<{ url: string; body: any }> = [];
    const onReq = (r: any) => {
      if (r.method() === 'POST' && /\/(condition|Condition)(\?|$)/.test(r.url())) reqs.push({ url: r.url().replace(BASE, ''), body: r.postDataJSON() });
    };
    page.on('request', onReq);
    await dlg.getByRole('button', { name: /^Save/ }).click();
    await expect(dlg).toBeHidden({ timeout: 20_000 });
    await page.waitForTimeout(1000);
    const rest = ((await j(api, `${REST}/condition?patientUuid=${p.uuid}&v=custom:(uuid,voided,clinicalStatus,condition:(coded:(display),nonCoded))`)).results ?? []).filter((c: any) => !c.voided);
    const fhir = await j(api, `${FHIR}/Condition?patient=${p.uuid}&_count=50`);
    const fhirIds = (fhir.entry ?? []).map((e: any) => `${e.resource.id}:${e.resource.code?.text ?? e.resource.code?.coding?.[0]?.display}`);
    await app.goto(`/patient/${p.uuid}/summary`);
    const region = page.getByRole('region', { name: /^Active problems/ });
    await expect(region).toContainText('Diabetes mellitus, type 2', { timeout: 20_000 });
    await shot(page, cfg, 'T7a-summary-coded-problem');
    const rowA = { kind: 'check', cfg, id: 'T7a coded problem from Problems screen', writes: app.writes.slice(w0).map((w) => `${w.method} ${w.url}`), bodies: reqs.map((r) => `${r.url} ${JSON.stringify(r.body)}`), rest: rest.map((c: any) => `${c.uuid}:${c.condition?.coded?.display}`), fhir: fhirIds };
    record(rowA);
    expect(reqs.length).toBe(1);
    expect(reqs[0].url).toMatch(/\/ws\/rest\/v1\/condition$/);
    expect(reqs[0].body?.condition?.coded, 'coded via REST').toBeTruthy();
    expect(rest.length).toBe(1);
    expect(fhirIds.some((x: string) => x.startsWith(rest[0].uuid)), 'FHIR Condition read lists it').toBe(true);

    // (b) AI note: Draft with AI -> tick a suggested coded diagnosis -> Save note
    reqs.length = 0;
    await app.goto(`/patient/${p.uuid}/notes/new`);
    await expect(page.getByRole('radio', { name: 'Clinician note' })).toBeChecked({ timeout: 20_000 });
    await page.getByLabel('A few words', { exact: true }).fill('burning urination 3 days, no fever');
    const resp = page.waitForResponse((r) => r.url().includes('/agenticmrs-ai/v1/chart-assist') && r.request().method() === 'POST', { timeout: 120_000 });
    await page.getByRole('button', { name: 'Draft with AI' }).click();
    const r = await resp;
    const aiBody = (await r.json().catch(() => ({}))) as { engine?: string; suggestedDiagnoses?: Array<{ name: string }> };
    const group = page.getByRole('group', { name: /Suggested diagnoses/ });
    await expect(group).toBeVisible({ timeout: 30_000 });
    const boxes = group.getByRole('checkbox');
    const names = await boxes.evaluateAll((bs) => bs.map((b) => b.getAttribute('aria-label') ?? (b as HTMLInputElement).labels?.[0]?.textContent ?? ''));
    let idx = names.findIndex((n) => /Saved as:/.test(n));
    const codedPick = idx >= 0;
    idx = idx < 0 ? 0 : idx;
    const savedAs = /Saved as: (.+)$/.exec(names[idx])?.[1]?.trim() ?? names[idx].split(' · ')[0].trim();
    await boxes.nth(idx).check();
    await page.getByRole('button', { name: 'Save note' }).click();
    await expect(page.getByText('Note saved.').first()).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(1200);
    const rest2 = ((await j(api, `${REST}/condition?patientUuid=${p.uuid}&v=custom:(uuid,voided,condition:(coded:(display),nonCoded))`)).results ?? []).filter((c: any) => !c.voided);
    const fhir2 = await j(api, `${FHIR}/Condition?patient=${p.uuid}&_count=50`);
    const fhirIds2 = (fhir2.entry ?? []).map((e: any) => e.resource.id);
    const added = rest2.filter((c: any) => c.uuid !== rest[0].uuid);
    await app.goto(`/patient/${p.uuid}/summary`);
    const shown = await page.getByRole('region', { name: /^Active problems/ }).innerText({ timeout: 20_000 }).catch(() => '');
    await shot(page, cfg, 'T7b-summary-ai-note-problem');
    const rowB = {
      kind: 'check', cfg, id: 'T7b coded problem from AI note', engine: aiBody.engine, suggested: names, codedPick, savedAs, bodies: reqs.map((q) => `${q.url} ${JSON.stringify(q.body)}`),
      rest: added.map((c: any) => `${c.uuid}:${c.condition?.coded?.display ?? c.condition?.nonCoded}`), inFhir: added.map((c: any) => fhirIds2.includes(c.uuid)), onSummary: shown.toLowerCase().includes(savedAs.toLowerCase().slice(0, 8)),
    };
    record(rowB);
    page.off('request', onReq);
    expect(reqs.length).toBe(1);
    expect(reqs[0].url).toMatch(/\/ws\/rest\/v1\/condition$/);
    if (codedPick) expect(reqs[0].body?.condition?.coded, 'coded via REST').toBeTruthy();
    expect(added.length).toBe(1);
    expect(rowB.inFhir).toEqual([true]);
    expect(rowB.onSummary).toBe(true);
    expect(await serverTextSeen(page)).toEqual([]);
  });

  // -------------------------------------------- BUG-0095 --------------------------------------------
  for (const who of ['cashier', 'frontdesk', 'nurse'] as const) {
    test.describe(`BUG-0095 ${who}`, () => {
      test.use({ persona: who });
      test(`BUG-0095 ${who}: Checkout in the dock while a visit is open`, async ({ page, app, api }, info) => {
        test.setTimeout(150_000);
        const cfg = cfgOf(info);
        const p = await restPatient(api, true);
        toClean.add(p.uuid);
        const q = await api.post(`${REST}/visit-queue-entry`, {
          data: { visit: { uuid: p.visit }, queueEntry: { status: { uuid: WAITING }, priority: { uuid: NOT_URGENT }, queue: { uuid: TRIAGE }, patient: { uuid: p.uuid }, startedAt: new Date().toISOString() } },
        });
        const al = await api.post(`${REST}/patient/${p.uuid}/allergy`, { data: { allergen: { allergenType: 'FOOD', codedAllergen: { uuid: OTHER_ALLERGEN }, nonCodedAllergen: `Zzvb sesame ${Date.now().toString(36)}` }, severity: { uuid: MILD }, reactions: [] } });
        await app.goto('/patients');
        app.resetTaps();
        await page.getByRole('searchbox', { name: 'Search name or ID' }).fill(p.family);
        const hit = page.getByRole('button', { name: new RegExp(`^${p.name}`) }).first();
        await expect(hit).toBeVisible({ timeout: 20_000 });
        await app.tap(hit);
        await expect(page.getByRole('heading', { name: p.name, level: 2 })).toBeVisible({ timeout: 30_000 });
        const dock = page.getByRole('group', { name: 'Visit actions' });
        await expect(dock).toBeVisible({ timeout: 30_000 });
        await page.waitForFunction(() => !document.querySelector('[data-testid="action-dock-loading"]') && !document.querySelector('[data-testid="action-dock"][data-settling]'), null, { timeout: 20_000 }).catch(() => undefined);
        await page.waitForTimeout(600);
        const labels = (await dock.getByRole('button').allInnerTexts()).map((x) => x.replace(/\s+/g, ' ').trim());
        const co = page.getByTestId('dock-checkout');
        const has = await co.isVisible().catch(() => false);
        const vh = page.viewportSize()!.height;
        const ax = await axe(page);
        await shot(page, cfg, `BUG0095-${who}-dock`);
        const row: Record<string, unknown> = { kind: 'check', cfg, id: `BUG-0095 ${who}`, setup: `queue ${q.status()} allergy ${al.status()}`, dock: labels, checkout: has, axe: ax };
        if (who === 'nurse') {
          record(row);
          expect(has, 'nurse dock unchanged (no Checkout)').toBe(false);
          return;
        }
        expect(has, `${who}: Checkout in the dock`).toBe(true);
        const b = (await co.boundingBox())!;
        row.cy = Math.round(((b.y + b.height / 2) / vh) * 100) / 100;
        row.size = `${Math.round(b.width)}x${Math.round(b.height)}`;
        row.primaryLast = labels[labels.length - 1] === 'Checkout';
        const w0 = app.writes.length;
        app.resetTaps();
        await app.tap(co);
        await expect(page.getByRole('heading', { name: 'Bill items' })).toBeVisible({ timeout: 30_000 });
        await page.waitForTimeout(1500);
        row.tapsToBill = app.taps;
        row.writesOnBill = app.writes.slice(w0).map((w) => `${w.method} ${w.url}`);
        row.billAxe = await axe(page);
        await shot(page, cfg, `BUG0095-${who}-bill`);
        record(row);
        expect(row.cy as number).toBeGreaterThanOrEqual(THUMB_TOP);
        expect(b.height).toBeGreaterThanOrEqual(47.5);
        expect(b.width).toBeGreaterThanOrEqual(47.5);
        expect(row.primaryLast, 'Checkout is the primary (last)').toBe(true);
        expect(row.tapsToBill).toBe(1);
        expect(row.writesOnBill).toEqual([]);
        expect(ax).toEqual([]);
        expect(row.billAxe).toEqual([]);
      });
    });
  }

  // -------------------------------------------- BUG-0096 --------------------------------------------
  test.describe('BUG-0096 front desk', () => {
    test.use({ persona: 'frontdesk' });
    test('BUG-0096: Check in in the dock on patient Appointments: lower 60 %, one status-change POST, no layout shift', async ({ page, app, api }, info) => {
      test.setTimeout(150_000);
      const cfg = cfgOf(info);
      const p = await restPatient(api, false);
      toClean.add(p.uuid);
      const start = new Date(Date.now() + 90 * 60_000);
      if (start.getUTCDate() !== new Date().getUTCDate()) start.setTime(Date.now() + 5 * 60_000);
      const ar = await api.post(`${REST}/appointment`, {
        data: { appointmentKind: 'Scheduled', status: 'Scheduled', patientUuid: p.uuid, serviceUuid: OPD_SERVICE, locationUuid: LOCATION, startDateTime: start.toISOString(), endDateTime: new Date(start.getTime() + 15 * 60_000).toISOString(), providers: [], comments: '' },
      });
      expect(ar.ok(), `appointment ${ar.status()}`).toBeTruthy();
      const appt = (await ar.json()).uuid as string;
      await page.addInitScript(() => {
        const w = window as any;
        w.__ls = [];
        w.__dockLog = [];
        try {
          new PerformanceObserver((l) => {
            for (const e of l.getEntries() as any[]) w.__ls.push({ t: Math.round(e.startTime), v: e.value, input: e.hadRecentInput, src: (e.sources ?? []).map((s: any) => `${s.node?.nodeName}${s.node?.getAttribute?.('data-testid') ? '#' + s.node.getAttribute('data-testid') : ''} ${Math.round(s.previousRect.y)}->${Math.round(s.currentRect.y)}`) });
          }).observe({ type: 'layout-shift', buffered: true });
        } catch {
          /* none */
        }
        const iv = setInterval(() => {
          const g = document.querySelector('[role="group"][aria-label="Appointment actions"]') as HTMLElement | null;
          const busy = document.querySelector('[data-testid="action-dock-loading"]') as HTMLElement | null;
          const card = document.querySelector('main li, main [role="listitem"]') as HTMLElement | null;
          const el = g ?? busy;
          const r = el?.getBoundingClientRect();
          const st = `${busy ? 'loading' : g ? [...g.querySelectorAll('button')].map((b) => (b as HTMLElement).innerText.trim()).join('|') : 'none'} top${r ? Math.round(r.top) : '-'} h${r ? Math.round(r.height) : '-'} card${card ? Math.round(card.getBoundingClientRect().top) : '-'}`;
          if (w.__dockLog[w.__dockLog.length - 1]?.st !== st) w.__dockLog.push({ t: Math.round(performance.now()), st });
          if (w.__dockLog.length > 200) clearInterval(iv);
        }, 50);
      });
      await app.goto(`/patient/${p.uuid}/appointments`);
      const btn = page.getByTestId('dock-check-in');
      await expect(btn).toBeVisible({ timeout: 30_000 });
      await page.waitForTimeout(1200);
      const vh = page.viewportSize()!.height;
      const b = (await btn.boundingBox())!;
      const name = await btn.getAttribute('aria-label');
      const dockLabels = (await page.getByRole('group', { name: 'Appointment actions' }).getByRole('button').allInnerTexts()).map((x) => x.replace(/\s+/g, ' ').trim());
      const checkIns = await page.getByRole('button', { name: /^Check in/ }).count();
      const ax = await axe(page);
      await shot(page, cfg, 'BUG0096-appointments-dock');
      const before = await page.evaluate(() => ({ ls: (window as any).__ls, dock: (window as any).__dockLog }));
      const w0 = app.writes.length;
      app.resetTaps();
      await app.tap(btn);
      await expect(page.getByText(/checked in/i).first()).toBeVisible({ timeout: 20_000 });
      await page.waitForTimeout(1500);
      const writes = app.writes.slice(w0).map((w) => `${w.method} ${w.url.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ':id')}`);
      const status = await (await api.post(`${REST}/appointments/search`, { data: { patientUuid: p.uuid, startDate: new Date(Date.now() - 86400_000).toISOString() } })).json();
      await shot(page, cfg, 'BUG0096-after-check-in');
      const cls = (before.ls as Array<{ v: number; input: boolean }>).filter((e) => !e.input).reduce((s, e) => s + e.v, 0);
      const row = {
        kind: 'check', cfg, id: 'BUG-0096 dock check-in', cy: Math.round(((b.y + b.height / 2) / vh) * 100) / 100, size: `${Math.round(b.width)}x${Math.round(b.height)}`, name, dockLabels, checkInButtons: checkIns,
        writes, serverStatus: (status as Array<any>).filter((a) => a.uuid === appt).map((a) => a.status), cls: Number(cls.toFixed(4)), shifts: before.ls, dockTimeline: before.dock, axe: ax, taps: app.taps,
      };
      record(row);
      expect(row.cy).toBeGreaterThanOrEqual(THUMB_TOP);
      expect(b.height).toBeGreaterThanOrEqual(47.5);
      expect(checkIns, 'one Check in on screen (the docked one)').toBe(1);
      expect(writes).toEqual(['POST /ws/rest/v1/appointments/:id/status-change']);
      expect(row.serverStatus).toEqual(['CheckedIn']);
      expect(row.cls, 'no layout shift while the dock loads').toBeLessThan(0.01);
      expect(ax).toEqual([]);
    });
  });

  test('Z cleanup: void every Zzvb patient made here', async ({ api }) => {
    await cleanAll(api);
    const r = await j(api, `${REST}/patient?q=${PREFIX}&v=custom:(uuid,person:(display))&limit=50`);
    const left = (r.results ?? []).filter((x: any) => (x.person.display as string).includes(PREFIX));
    for (const x of left) record({ kind: 'cleanup-sweep', patient: x.uuid, name: x.person.display, done: await voidPatient(api, x.uuid) });
    const after = await j(api, `${REST}/patient?q=${PREFIX}&v=custom:(uuid)&limit=50`);
    record({ kind: 'cleanup-check', remaining: (after.results ?? []).length });
    expect((after.results ?? []).length).toBe(0);
  });
});
