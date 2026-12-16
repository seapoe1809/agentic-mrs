/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * ui-tester, independent review of TASK-0015: W-01 failure states (critical results read page by page; forced paging,
 * page-2 503, page cap, page-1 503) and the Queue "Call next" confirm.
 *
 * READ-ONLY on shared data: failures are forced with page.route only (smaller page size, 503 on a later page). The browser
 * clock starts at 2026-12-10T12:00Z so the 72 h window covers the seeded Test Scenario lab results. The W-01 FHIR scan is
 * reached by answering the criticalresult module with 404 (the documented fallback). Call next Cancel runs on the live queue
 * with every write blocked in the browser; the one real confirm uses a fresh synthetic patient made here ("Ut15 W01q…"),
 * shown alone on the board by filtering the board response, and is ended + voided afterwards.
 * Run: --project phone-390x844-light --project phone-390x844-dark.
 */
import * as fs from 'fs';
import * as path from 'path';
import { assertSynthetic } from '../data';
import { ARTIFACTS, AxeBuilder, LOCATION, REST, expect, test, type APIRequestContext, type Page } from '../fixtures';
import type { Route } from '@playwright/test';

const CLOCK = new Date('2026-12-10T12:00:00Z');
const IDGEN_SOURCE = '8549f706-7e85-4c1d-9424-217d50a2988b';
const OPENMRS_ID = '05a29f94-c0ed-11e2-94be-8c13b969e334';
const VISIT_TYPE = '7b0f5697-27e3-40c4-8bae-f4049abfb4ed';
const OBS_FIRST = /\/ws\/fhir2\/R4\/Observation\?category=laboratory&/;
const GETPAGES = /\/ws\/fhir2\/R4\?_getpages=/;
const MODULE = /\/ws\/rest\/v1\/agenticmrs\/criticalresult\?/;

const RESULTS = path.join(ARTIFACTS, 'ui-tester-t15-w01.jsonl');
const record = (row: Record<string, unknown>) => {
  fs.mkdirSync(ARTIFACTS, { recursive: true });
  fs.appendFileSync(RESULTS, JSON.stringify({ at: new Date().toISOString(), ...row }) + '\n');
};
const note = (k: string, v: unknown) => console.log(`UT15 ${k} ${typeof v === 'string' ? v : JSON.stringify(v)}`);

async function axe(page: Page, what: string, project: string) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  const bad = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  const ids = bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`);
  record({ kind: 'axe', what, project, serious: ids });
  if (ids.length) note(`axe-${what}`, ids);
  return ids;
}
async function shot(page: Page, name: string, project: string) {
  const file = path.join(ARTIFACTS, 'screens', 'ut15', `${name}-${project}.png`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await page.screenshot({ path: file });
  return file;
}
async function settle(page: Page, ms = 900) {
  await page.locator('main').first().waitFor();
  await page.waitForLoadState('networkidle').catch(() => undefined);
  await page.waitForTimeout(ms);
}

type Writes = Array<{ method: string; url: string; body?: string | null }>;
/** Every request that could change data (fixtures' isChartWrite rules), seen at the network layer. */
function watchWrites(page: Page): Writes {
  const w: Writes = [];
  page.on('request', (r) => {
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(r.method())) return;
    if (/\/session(\?|$)|\/appointments\/search|\/conceptreferences/.test(r.url())) return;
    if (!/\/ws\//.test(r.url())) return;
    w.push({ method: r.method(), url: r.url().replace(/^.*\/ws\//, '/ws/'), body: r.postData() });
  });
  return w;
}
/** Answers every write with 500 in the browser so nothing reaches the server (belt and braces for Cancel). */
async function blockWrites(page: Page) {
  await page.route(/\/ws\/(rest|fhir2)\//, (route) => {
    const r = route.request();
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(r.method()) || /\/session(\?|$)|\/appointments\/search|\/conceptreferences/.test(r.url())) return route.fallback();
    return route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":{"message":"ui-tester: blocked"}}' });
  });
}

interface Scan {
  total?: number;
  pages: number;
  failed: number;
}
/**
 * W-01 FHIR scan with a forced small page: the module answers 404 (fallback), the first Observation page is asked with
 * _count=`size`, and (optionally) the `failPage`-th follow-up page answers 503.
 */
async function forceScan(page: Page, size: number, failPage?: number): Promise<Scan> {
  const s: Scan = { pages: 0, failed: 0 };
  await page.route(MODULE, (route) => route.fulfill({ status: 404, contentType: 'application/json', body: '{"error":{"message":"ui-tester: no module"}}' }));
  await page.route(OBS_FIRST, async (route: Route) => {
    const url = route.request().url().replace(/_count=\d+/, `_count=${size}`);
    const res = await route.fetch({ url });
    const body = await res.json();
    s.total = body.total;
    s.pages += 1;
    await route.fulfill({ response: res, json: body });
  });
  await page.route(GETPAGES, async (route: Route) => {
    // page k (1-based) of a _count=size walk starts at offset (k-1)*size; fail that page on every load
    if (failPage !== undefined && new RegExp(`_getpagesoffset=${(failPage - 1) * size}(&|$)`).test(route.request().url())) {
      s.failed += 1;
      return route.fulfill({ status: 503, contentType: 'text/plain', body: 'Service Unavailable' });
    }
    s.pages += 1;
    return route.continue();
  });
  return s;
}

/** Module worklist (REST) with a forced small page and a wider server window; optional 503 on the `failPage`-th page. */
async function forceModule(page: Page, limit: number, failPage?: number) {
  const s = { pages: 0, failed: 0, total: undefined as number | undefined, rows: 0 };
  await page.route(MODULE, async (route: Route) => {
    if (failPage !== undefined && new RegExp(`startIndex=${(failPage - 1) * limit}(&|$)`).test(route.request().url())) {
      s.failed += 1;
      return route.fulfill({ status: 503, contentType: 'text/plain', body: 'Service Unavailable' });
    }
    const url = route.request().url().replace(/limit=\d+/, `limit=${limit}`).replace(/windowHours=\d+/, 'windowHours=240');
    const res = await route.fetch({ url });
    const body = await res.json();
    s.pages += 1;
    s.total = body.totalCount ?? s.total;
    s.rows += (body.results ?? []).length;
    await route.fulfill({ response: res, json: body });
  });
  return s;
}

const tasksCritical = (page: Page) => page.locator('#amrs-critical');
const incomplete = (page: Page) => page.getByRole('alert').filter({ hasText: /Couldn't check all (lab results|critical values) from the last 72 h/ });

test.describe('TASK-0015 W-01 failure states @ut15', () => {
  test.beforeEach(async ({ page }) => {
    await page.clock.install({ time: CLOCK });
  });

  test('W-01 scan, forced paging (_count=10): every page read, "Checked N", critical rows, no incomplete alert', async ({ page, app }, ti) => {
    test.setTimeout(300_000);
    const t0 = Date.now();
    const writes = watchWrites(page);
    const s = await forceScan(page, 10);
    await app.goto('/tasks');
    const sec = tasksCritical(page);
    await expect(sec.getByRole('heading', { name: /Critical results · last 72 h/ })).toBeVisible({ timeout: 60_000 });
    await expect(sec.getByText(/Checked \d+ lab results from the last 72 h|critical/i).first()).toBeVisible({ timeout: 200_000 });
    await expect.poll(() => s.pages, { timeout: 200_000 }).toBe(Math.ceil((s.total ?? 1e9) / 10));
    await settle(page, 1500);
    note('scan-forced', { ...s, ms: Date.now() - t0 });
    expect(s.total, 'server total').toBeGreaterThan(10);
    expect(s.pages, 'pages read = ceil(total/10)').toBe(Math.ceil((s.total ?? 0) / 10));
    await expect(incomplete(page)).toHaveCount(0);
    const text = (await sec.innerText()).replace(/\s+/g, ' ');
    note('scan-forced-text', text.slice(0, 400));
    // rows are shown, or (none critical) the success line says how many were checked
    const rows = await sec.getByRole('listitem').count();
    if (rows === 0) {
      await expect(sec.getByText(`Checked ${s.total} lab results from the last 72 h`)).toBeVisible();
    }
    expect(rows, 'seeded HH/LL lab results in the window are listed').toBeGreaterThan(0);
    expect(text).not.toMatch(/\+/);
    // Today tile: count without "+", line "Checked N lab results from the last 72 h"
    const tasksPages = s.pages;
    await app.goto('/today');
    const tile = page.getByRole('button', { name: /critical result/i }).first();
    await expect(tile).toContainText(`Checked ${s.total} lab results`, { timeout: 200_000 });
    const tileText = (await tile.innerText()).replace(/\s+/g, ' ');
    note('scan-forced-tile', tileText);
    expect(tileText).toContain(`Checked ${s.total} lab results from the last 72 h`);
    expect(tileText).not.toMatch(/Not all checked/);
    await shot(page, 'scan-forced-today', ti.project.name);
    expect(await axe(page, 'today-scan-forced', ti.project.name)).toEqual([]);
    expect(writes, 'no writes').toEqual([]);
    record({ kind: 'scan-forced', project: ti.project.name, ...s, tasksPages, rows, tileText });
  });

  test('W-01 scan, 503 on page 2: rows of page 1 kept, critical "Couldn\'t check all", never "No critical"; Try again completes', async ({ page, app }, ti) => {
    test.setTimeout(300_000);
    const writes = watchWrites(page);
    const s = await forceScan(page, 10, 2);
    await app.goto('/tasks');
    const sec = tasksCritical(page);
    await expect(incomplete(page)).toBeVisible({ timeout: 60_000 });
    await settle(page);
    const alertText = (await incomplete(page).innerText()).replace(/\s+/g, ' ');
    note('scan-503-alert', alertText);
    expect(s.failed).toBeGreaterThanOrEqual(1);
    expect(alertText).toContain(`Checked 10 of ${s.total} lab results from the last 72 h`);
    expect(alertText).toContain('The connection stopped while checking.');
    expect(alertText).toContain('A critical result may be missing');
    await expect(sec.getByText(/No critical lab results/)).toHaveCount(0);
    await expect(sec.getByText(/^\d+\+$/)).toBeVisible();
    await expect(incomplete(page).getByRole('button', { name: 'Try again' })).toBeVisible();
    await shot(page, 'scan-503-tasks', ti.project.name);
    expect(await axe(page, 'tasks-scan-503', ti.project.name)).toEqual([]);

    // Today: tile says "Not all checked", "+", aria says not all were checked; the alert is repeated under the tiles
    await app.goto('/today');
    await expect(incomplete(page)).toBeVisible({ timeout: 60_000 });
    const tile = page.getByRole('button', { name: /not all lab results from the last 72 h were checked/ });
    await expect(tile).toBeVisible();
    const tileText = (await tile.innerText()).replace(/\s+/g, ' ');
    note('scan-503-tile', tileText);
    expect(tileText).toMatch(/\d+\+/);
    expect(tileText).toContain('Not all checked');
    expect(tileText).toContain(`Checked 10 of ${s.total}`);
    await shot(page, 'scan-503-today', ti.project.name);
    expect(await axe(page, 'today-scan-503', ti.project.name)).toEqual([]);

    // Try again with the network healthy: the alert goes, every page is read
    await page.unroute(GETPAGES);
    await page.route(GETPAGES, (route) => {
      s.pages += 1;
      return route.continue();
    });
    await incomplete(page).getByRole('button', { name: 'Try again' }).click();
    await expect(incomplete(page)).toHaveCount(0, { timeout: 200_000 });
    await expect(page.getByRole('button', { name: /critical result/i }).first()).toContainText(`Checked ${s.total} lab results`, { timeout: 200_000 });
    expect(writes, 'no writes').toEqual([]);
    record({ kind: 'scan-503', project: ti.project.name, ...s, alertText, tileText });
  });

  test('W-01 scan, page cap (_count=5 > 50 pages): "more results than the phone can check", never "No critical"', async ({ page, app }, ti) => {
    test.setTimeout(300_000);
    const s = await forceScan(page, 5);
    await app.goto('/tasks');
    await expect(incomplete(page)).toBeVisible({ timeout: 90_000 });
    await settle(page);
    const alertText = (await incomplete(page).innerText()).replace(/\s+/g, ' ');
    note('scan-cap', { s, alertText });
    expect(s.pages).toBe(50);
    expect(alertText).toContain(`Checked 250 of ${s.total} lab results`);
    expect(alertText).toContain('There are more results than the phone can check.');
    await expect(tasksCritical(page).getByText(/No critical lab results/)).toHaveCount(0);
    await shot(page, 'scan-cap-tasks', ti.project.name);
    expect(await axe(page, 'tasks-scan-cap', ti.project.name)).toEqual([]);
    record({ kind: 'scan-cap', project: ti.project.name, ...s, alertText });
  });

  test('W-01 page 1 503: blocking error, no "No critical", no count', async ({ page, app }, ti) => {
    await page.route(MODULE, (route) => route.fulfill({ status: 404, contentType: 'application/json', body: '{}' }));
    await page.route(OBS_FIRST, (route) => route.fulfill({ status: 503, contentType: 'text/plain', body: 'Service Unavailable' }));
    await app.goto('/tasks');
    const sec = tasksCritical(page);
    await expect(sec.getByText("Critical results didn't load. Check the lab list in the full chart, and try again.")).toBeVisible({ timeout: 60_000 });
    await expect(sec.getByText(/No critical lab results/)).toHaveCount(0);
    await settle(page);
    await shot(page, 'scan-p1-503-tasks', ti.project.name);
    expect(await axe(page, 'tasks-scan-p1-503', ti.project.name)).toEqual([]);
    await app.goto('/today');
    await settle(page, 1500);
    const tile = page.getByRole('button', { name: /critical result/i }).first();
    const tileText = (await tile.innerText()).replace(/\s+/g, ' ');
    note('p1-503-tile', tileText);
    expect(tileText).toContain("didn't load");
    expect(tileText).not.toMatch(/None/);
    record({ kind: 'scan-p1-503', project: ti.project.name, tileText });
  });

  test('W-01 module worklist, forced paging (limit=2) and 503 on page 2', async ({ page, app }, ti) => {
    const writes = watchWrites(page);
    const s = await forceModule(page, 2);
    await app.goto('/tasks');
    const sec = tasksCritical(page);
    await expect(sec.getByRole('heading', { name: 'Critical results to acknowledge' })).toBeVisible({ timeout: 60_000 });
    await settle(page, 1500);
    note('module-forced', s);
    expect(s.total).toBeGreaterThan(2);
    expect(s.pages).toBeGreaterThanOrEqual(Math.ceil((s.total ?? 0) / 2));
    await expect(incomplete(page)).toHaveCount(0);
    const forcedText = (await sec.innerText()).replace(/\s+/g, ' ');
    note('module-forced-text', forcedText.slice(0, 400));
    expect(await sec.getByRole('listitem').count()).toBeGreaterThan(0);

    // now 503 on the 2nd module request (startIndex=2)
    await page.unroute(MODULE);
    const s2 = await forceModule(page, 2, 2);
    await app.goto('/tasks');
    await expect(incomplete(page)).toBeVisible({ timeout: 60_000 });
    await settle(page);
    const alertText = (await incomplete(page).innerText()).replace(/\s+/g, ' ');
    note('module-503', { s2, alertText });
    expect(s2.failed).toBeGreaterThanOrEqual(1);
    expect(alertText).toContain(`Checked 2 of ${s2.total}`);
    // BUG-0062 (re-verify 2026-12-16): the module worklist count names what was counted (critical values, not lab results)
    expect(alertText).toContain(`Checked 2 of ${s2.total} critical values`);
    expect(alertText).toContain("Couldn't check all critical values from the last");
    expect(alertText).not.toMatch(/lab results/);
    expect(alertText).toContain('The connection stopped while checking.');
    await expect(sec.getByText(/No critical results waiting/)).toHaveCount(0);
    await shot(page, 'module-503-tasks', ti.project.name);
    expect(await axe(page, 'tasks-module-503', ti.project.name)).toEqual([]);
    await app.goto('/today');
    await expect(incomplete(page)).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole('button', { name: /not all critical values from the last 72 h were checked/ })).toContainText('Not all checked'); // BUG-0062
    expect(writes, 'no writes').toEqual([]);
    record({ kind: 'module', project: ti.project.name, forced: s, failed: s2, alertText });
  });
});

// ---------------- Call next ----------------

async function ownQueuedPatient(api: APIRequestContext, cleanup: Array<() => Promise<unknown>>) {
  const idr = await api.post(`${REST}/idgen/identifiersource/${IDGEN_SOURCE}/identifier`, { data: {} });
  expect(idr.ok(), `idgen ${idr.status()}`).toBeTruthy();
  const identifier = (await idr.json()).identifier;
  const family = `W01q${String(Date.now()).slice(-6)}`;
  const pr = await api.post(`${REST}/patient`, {
    data: {
      person: { names: [{ givenName: 'Ut15', familyName: family }], gender: 'M', birthdate: '1975-04-05' },
      identifiers: [{ identifier, identifierType: OPENMRS_ID, location: LOCATION, preferred: true }],
    },
  });
  expect(pr.ok(), `patient ${pr.status()}`).toBeTruthy();
  const uuid = (await pr.json()).uuid as string;
  const name = `Ut15 ${family}`;
  assertSynthetic({ name });
  cleanup.push(() => api.delete(`${REST}/patient/${uuid}`));
  const vr = await api.post(`${REST}/visit`, {
    data: { patient: uuid, visitType: VISIT_TYPE, location: LOCATION, startDatetime: new Date(Date.now() - 120_000).toISOString().replace('Z', '+0000') },
  });
  expect(vr.ok(), `visit ${vr.status()}`).toBeTruthy();
  const visitUuid = (await vr.json()).uuid as string;
  cleanup.push(() => api.post(`${REST}/visit/${visitUuid}`, { data: { stopDatetime: new Date().toISOString().replace('Z', '+0000') } }));
  const qs = (await (await api.get(`${REST}/queue?location=${LOCATION}&v=custom:(uuid,display,retired,allowedStatuses:(uuid,display),allowedPriorities:(uuid,display))`)).json()).results as Array<{
    uuid: string;
    display: string;
    retired?: boolean;
    allowedStatuses: Array<{ uuid: string; display: string }>;
    allowedPriorities: Array<{ uuid: string; display: string }>;
  }>;
  const queue = qs.find((q) => !q.retired && q.allowedStatuses.some((x) => /waiting/i.test(x.display)) && q.allowedStatuses.some((x) => /in service/i.test(x.display)))!;
  expect(queue, 'a queue with Waiting + In Service').toBeTruthy();
  const qr = await api.post(`${REST}/visit-queue-entry`, {
    data: {
      visit: { uuid: visitUuid },
      queueEntry: {
        status: { uuid: queue.allowedStatuses.find((x) => /waiting/i.test(x.display))!.uuid },
        priority: { uuid: queue.allowedPriorities[0].uuid },
        queue: { uuid: queue.uuid },
        patient: { uuid },
        startedAt: new Date(Date.now() - 60_000).toISOString(),
      },
    },
  });
  expect(qr.ok(), `queue entry ${qr.status()}`).toBeTruthy();
  const entryUuid = ((await (await api.get(`${REST}/queue-entry?isEnded=false&patient=${uuid}&v=custom:(uuid)`)).json()).results ?? [])[0]?.uuid as string | undefined;
  expect(entryUuid, 'own queue entry').toBeTruthy();
  cleanup.push(async () => {
    const open = (await (await api.get(`${REST}/queue-entry?isEnded=false&patient=${uuid}&v=custom:(uuid)`)).json()).results ?? [];
    for (const e of open) await api.post(`${REST}/queue-entry/${e.uuid}`, { data: { endedAt: new Date().toISOString() } });
  });
  return { uuid, name, visitUuid, queue, entryUuid };
}

test.describe('TASK-0015 Queue "Call next" confirm @ut15', () => {
  test('Call next asks first and names who; Cancel and Escape write nothing (live queue, writes blocked)', async ({ page, app }, ti) => {
    const writes = watchWrites(page);
    await blockWrites(page);
    await app.goto('/queue');
    await settle(page, 1500);
    // pick a queue chip that has waiting patients
    const chips = page.getByRole('group', { name: 'Queue' }).getByRole('button');
    const n = await chips.count();
    let picked = false;
    for (let i = 0; i < n; i++) {
      await chips.nth(i).click();
      await page.waitForTimeout(500);
      if (await page.getByRole('button', { name: 'Call next', exact: true }).isVisible()) {
        picked = true;
        break;
      }
    }
    test.skip(!picked, 'no queue with a waiting patient right now');
    const firstWaiting = page.locator('[data-next-call-in="true"]');
    const nextName = ((await firstWaiting.getAttribute('aria-label')) ?? '').replace(/^Call in /, '');
    expect(nextName).not.toBe('');
    const callNext = page.getByRole('button', { name: 'Call next', exact: true });
    await callNext.click();
    const sheet = page.getByRole('dialog');
    await expect(sheet).toBeVisible();
    await expect(sheet).toContainText(`Call ${nextName}?`);
    await expect(sheet).toContainText('Next in the queue order (priority, then longest wait).');
    await expect(sheet.getByRole('button', { name: 'Cancel' })).toBeVisible();
    await expect(sheet.getByRole('button', { name: /^Call in( and open chart)?$/ })).toBeVisible();
    await settle(page, 600);
    await shot(page, 'call-next-sheet', ti.project.name);
    const ax = await axe(page, 'queue-call-next-sheet', ti.project.name);
    await sheet.getByRole('button', { name: 'Cancel' }).click();
    await expect(sheet).toBeHidden();
    await expect(page).toHaveURL(/\/queue/);
    // keyboard: Escape closes too, nothing written
    await callNext.click();
    await expect(page.getByRole('dialog')).toBeVisible();
    const focusIn = await page
      .waitForFunction(() => Boolean(document.activeElement?.closest('[role=dialog]')), undefined, { timeout: 3000 })
      .then(() => true)
      .catch(() => false);
    note('focus-moved-into-sheet', focusIn);
    expect(focusIn, 'focus moves into the confirm sheet').toBe(true);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toBeHidden();
    await page.waitForTimeout(1500);
    note('call-next-cancel', { nextName, writes });
    expect(writes, 'Cancel / Escape sent no write').toEqual([]);
    expect(ax).toEqual([]);
    record({ kind: 'call-next-cancel', project: ti.project.name, nextName, writes: writes.length });
  });

  test('Call next confirm on an own synthetic patient: one transition POST for the named entry', async ({ page, app, api, cleanup }, ti) => {
    test.skip(!/light/.test(ti.project.name), 'one real confirm is enough (light only)');
    const own = await ownQueuedPatient(api, cleanup);
    note('own', { name: own.name, entry: own.entryUuid, queue: own.queue.display });
    const writes = watchWrites(page);
    // only our entry on the board, so "next" is ours and no shared patient can be called
    await page.route(/\/ws\/rest\/v1\/queue-entry\?isEnded=false/, async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      const res = await route.fetch();
      const body = await res.json();
      body.results = (body.results ?? []).filter((e: { patient?: { uuid?: string } }) => e.patient?.uuid === own.uuid);
      body.totalCount = body.results.length;
      delete body.links;
      await route.fulfill({ response: res, json: body });
    });
    // any write not about our entry is refused in the browser
    await page.route(/\/ws\/(rest|fhir2)\//, (route) => {
      const r = route.request();
      if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(r.method()) || /\/session(\?|$)|\/appointments\/search|\/conceptreferences/.test(r.url())) return route.fallback();
      if (/\/queue-entry\/transition$/.test(r.url()) && (r.postData() ?? '').includes(own.entryUuid ?? '@@')) return route.fallback();
      return route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":{"message":"ui-tester: blocked"}}' });
    });
    await app.goto('/queue');
    await page.getByRole('group', { name: 'Queue' }).getByRole('button', { name: new RegExp(`^${own.queue.display}`) }).click();
    await expect(page.getByRole('button', { name: `Call in ${own.name}` })).toBeVisible({ timeout: 30_000 });
    await page.getByRole('button', { name: 'Call next', exact: true }).click();
    const sheet = page.getByRole('dialog');
    await expect(sheet).toContainText(`Call ${own.name}?`);
    expect(writes, 'opening the confirm writes nothing').toEqual([]);
    await sheet.getByRole('button', { name: /^Call in( and open chart)?$/ }).click();
    await expect.poll(() => writes.length, { timeout: 20_000 }).toBeGreaterThan(0);
    await page.waitForTimeout(1500);
    note('confirm-writes', writes);
    expect(writes).toHaveLength(1);
    expect(writes[0].url).toMatch(/\/queue-entry\/transition$/);
    expect(JSON.parse(writes[0].body ?? '{}').queueEntryToTransition).toBe(own.entryUuid);
    const after = (await (await api.get(`${REST}/queue-entry?isEnded=false&patient=${own.uuid}&v=custom:(uuid,status:(display))`)).json()).results;
    note('after', after);
    expect(after.some((e: { status: { display: string } }) => /in service/i.test(e.status.display))).toBe(true);
    record({ kind: 'call-next-confirm', project: ti.project.name, patient: own.name, writes });
  });
});
