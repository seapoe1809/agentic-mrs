/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * ui-tester, independent verification round 5 (bundle live 2026-12-16T03:35Z): BUG-0083 (app-bar "Back to <parent>"
 * chevrons step back via goUpTo), BUG-0084 (i18next plurals: "1 unit"), TASK-0049 cold path (allergies paint before
 * patient flags; no empty-allergy wording before the status; flags placeholder below, nothing above moves).
 *
 * READ-ONLY: every REST/FHIR write is answered in the browser (500) and recorded, never sent. Synthetic patients only.
 * Artifacts: artifacts/ut-verify5 (results.jsonl, screens/).
 */
import * as fs from 'fs';
import * as path from 'path';
import { ARTIFACTS, AxeBuilder, REST, expect, signIn, test, type Page } from '../fixtures';

const L = { uuid: '04719978-b3c0-4520-ace1-7976fb167e42', name: 'Shamika26 Nikolaus26' };
const C10 = { uuid: 'aebf64b8-5f89-44f4-bf5d-d8ff5d742d22', name: 'Abel832 Leonel449 Streich926' };
const K = { uuid: 'c6f58bbd-cf47-4cc6-a47b-05e5c20c8d3a', name: 'Test Scenario-Child' };
const GIGI = { uuid: 'fa48f468-eb4e-475a-80db-7678adc2e2c7', name: 'Gigi364 Wisozk929' };
const RAMON = { uuid: '0ceb91f9-6246-44d9-a80c-503588e65f9d', name: 'Ramón841 Guillen740' };
const MAIN = 'phone-390x844-light';
const SPA_PATH = '/openmrs/spa/agenticmrs';
const OUT = path.join(ARTIFACTS, 'ut-verify5');

test.use({ serviceWorkers: 'block' });

const note = (k: string, v: unknown) => console.log(`UTV5 ${k} ${typeof v === 'string' ? v : JSON.stringify(v)}`);
const record = (row: Record<string, unknown>) => {
  fs.mkdirSync(OUT, { recursive: true });
  fs.appendFileSync(path.join(OUT, 'results.jsonl'), JSON.stringify({ at: new Date().toISOString(), ...row }) + '\n');
};
async function axe(page: Page, what: string, project: string) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  const ids = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`);
  record({ kind: 'axe', what, project, serious: ids });
  if (ids.length) note(`axe-${what}-${project}`, ids);
  return ids;
}
async function shot(page: Page, name: string, project: string) {
  const file = path.join(OUT, 'screens', `${name}-${project.replace('phone-', '')}.png`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await page.screenshot({ path: file });
  return file;
}
async function settle(page: Page, ms = 900) {
  await page.locator('main').first().waitFor();
  await page.waitForLoadState('networkidle').catch(() => undefined);
  await page.waitForTimeout(ms);
}
const go = async (page: Page, p: string) => {
  await page.goto(`spa/agenticmrs${p}`);
  await settle(page);
};
/** In-app navigation the way react-router's navigate() pushes (state carries idx), no document load. */
const spaNav = async (page: Page, p: string) => {
  await page.evaluate((u) => {
    const idx = ((window.history.state as { idx?: number } | null)?.idx ?? 0) + 1;
    window.history.pushState({ usr: null, key: Math.random().toString(36).slice(2, 10), idx }, '', u);
    window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
  }, `${SPA_PATH}${p}`);
  await page.waitForTimeout(400);
};
const hist = (page: Page) => page.evaluate(() => ({ len: window.history.length, idx: (window.history.state as { idx?: number } | null)?.idx ?? null }));
const here = (page: Page, ...uuids: Array<string>) => {
  let u = page.url().replace(/^.*agenticmrs/, '');
  for (const x of uuids) u = u.split(x).join('P');
  return u;
};
const chevron = (page: Page, name: string) => page.locator('header').getByRole('button', { name, exact: true }).or(page.locator('header').getByRole('link', { name, exact: true })).first();
const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);

async function holdWrites(page: Page): Promise<Array<string>> {
  const sent: Array<string> = [];
  await page.route(/\/ws\/(rest|fhir2)\//, async (route) => {
    const r = route.request();
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(r.method()) || /\/session(\?|$)|\/appointments\/search|\/conceptreferences/.test(r.url())) return route.fallback();
    sent.push(`${r.method()} ${r.url().replace(/^.*\/ws\//, '/ws/').slice(0, 80)}`);
    return route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":{"message":"e2e: not sent"}}' });
  });
  return sent;
}
async function cancelStartVisit(page: Page) {
  const sv = page.getByRole('dialog', { name: /Start a visit/ });
  await page.waitForTimeout(800);
  if (await sv.isVisible().catch(() => false)) await sv.getByRole('button', { name: 'Cancel' }).click();
}
/** Records pathname + h1 on every animation frame and DOM mutation until stopped (flash detection). */
const startFrames = (page: Page) =>
  page.evaluate(() => {
    const w = window as any;
    w.__frames = [];
    w.__framesOn = true;
    const take = () => {
      const h1 = [...document.querySelectorAll('h1')].map((h) => (h as HTMLElement).innerText.trim()).filter(Boolean).join(' | ');
      const last = w.__frames[w.__frames.length - 1];
      const s = `${location.pathname.replace(/^.*agenticmrs/, '')} :: ${h1}`;
      if (!last || last !== s) w.__frames.push(s);
    };
    const loop = () => {
      if (!w.__framesOn) return;
      take();
      requestAnimationFrame(loop);
    };
    w.__mo = new MutationObserver(take);
    w.__mo.observe(document.body, { subtree: true, childList: true, characterData: true });
    loop();
  });
const stopFrames = (page: Page) =>
  page.evaluate(() => {
    const w = window as any;
    w.__framesOn = false;
    w.__mo?.disconnect();
    return w.__frames as Array<string>;
  });

// =================================================================================================================
// BUG-0083 1: checkout chevron (re-run of verify3 "BUG-0075 Checkout ..." chevron fields, now asserted)
// =================================================================================================================
test.describe('ui-tester verify5 BUG-0083 checkout chevron @uitester @verify5', () => {
  test('BUG-0083 checkout (paid + pending): bottom button and app-bar chevron both step back; next Back = Today', async ({ page, api, theme }, info) => {
    test.setTimeout(240_000);
    const pj = info.project.name;
    const sent = await holdWrites(page);
    const rows: Array<Record<string, unknown>> = [];
    const paid = (await (await api.get(`${REST}/billing/bill?status=PAID&v=custom:(uuid,patient:(uuid))&limit=20`)).json()).results as Array<any>;
    const pending = (await (await api.get(`${REST}/billing/bill?status=PENDING&v=custom:(uuid,patient:(uuid))&limit=20`)).json()).results as Array<any>;
    for (const kind of ['done', 'pending'] as const) {
      const pool = [...new Set((kind === 'done' ? paid : pending).map((b) => b.patient?.uuid).filter(Boolean))].slice(0, 8) as Array<string>;
      let found = false;
      for (const p of pool) {
        await go(page, '/today');
        await spaNav(page, `/patient/${p}/summary`);
        await settle(page, 400);
        const h0 = await hist(page);
        await spaNav(page, `/patient/${p}/checkout`);
        await settle(page, 800);
        const isPaid = await page.getByText('This bill is fully paid.').isVisible().catch(() => false);
        const btn = page.locator('footer, [data-testid="bottom-action-bar"], main').getByRole('button', { name: kind === 'done' ? 'Done' : 'Back to summary', exact: true }).last();
        if ((kind === 'done') !== isPaid || !(await btn.isVisible().catch(() => false))) continue;
        found = true;
        const hC = await hist(page);
        await btn.click();
        await page.waitForTimeout(1800);
        const left = { url: here(page, p), h: await hist(page) };
        await page.goBack({ timeout: 5000 }).catch(() => undefined);
        await page.waitForTimeout(1500);
        const afterBack = { url: here(page, p), h: await hist(page) };
        // app-bar chevron: summary -> checkout -> chevron -> Back
        await page.goForward({ timeout: 5000 }).catch(() => undefined);
        await page.waitForTimeout(800);
        const hS2 = await hist(page);
        await spaNav(page, `/patient/${p}/checkout`);
        await settle(page, 600);
        const hC2 = await hist(page);
        await shot(page, `0083-checkout-${kind}-${theme}`, pj);
        expect.soft(await axe(page, `0083-checkout-${kind}`, pj)).toEqual([]);
        await startFrames(page);
        await chevron(page, 'Back to summary').click();
        await page.waitForTimeout(1500);
        const frames = await stopFrames(page);
        const chev = { url: here(page, p), h: await hist(page), hS2, hC2 };
        await page.goBack({ timeout: 5000 }).catch(() => undefined);
        await page.waitForTimeout(1500);
        const chevronBack = here(page, p);
        const row = { kind, project: pj, patient: p, h0, hC, left, afterBack, chevron: chev, chevronBack, frames };
        rows.push(row);
        note(`0083-checkout-${kind}-${pj}`, row);
        expect.soft(left.url, `checkout ${kind} bottom -> summary`).toBe('/patient/P/summary');
        expect.soft(left.h.idx, `checkout ${kind} bottom: back on the summary entry`).toBe(h0.idx);
        expect.soft(afterBack.url, `checkout ${kind} bottom -> Back: Today`).toMatch(/\/today$/);
        expect.soft(chev.url, `checkout ${kind} chevron -> summary`).toBe('/patient/P/summary');
        expect.soft(chev.h.idx, `checkout ${kind} chevron: summary entry (checkout idx - 1)`).toBe((hC2.idx ?? 0) - 1);
        expect.soft(chev.h.len, `checkout ${kind} chevron: no extra entry`).toBe(hC2.len);
        expect.soft(chevronBack, `checkout ${kind} chevron -> Back: Today, not checkout`).toMatch(/\/today$/);
        expect.soft(frames.filter((f) => !/\/checkout|\/summary/.test(f)), 'no other screen flashed').toEqual([]);
        break;
      }
      if (!found) rows.push({ kind, project: pj, skipped: 'no patient with that bill state on checkout' });
      expect.soft(found, `a ${kind} checkout found`).toBe(true);
    }
    record({ kind: '0083-checkout', project: pj, rows });
    expect(sent).toEqual([]);
  });
});

// =================================================================================================================
// BUG-0083 2: chart-list chevrons (sweep)
// =================================================================================================================
const LISTS: Array<{ key: string; route: string; patient: string }> = [
  { key: 'medicines', route: 'medicines', patient: L.uuid },
  { key: 'results', route: 'results', patient: L.uuid },
  { key: 'vitals-history', route: 'vitals/history', patient: L.uuid },
  { key: 'visits', route: 'visits', patient: L.uuid },
  { key: 'notes', route: 'notes', patient: L.uuid },
  { key: 'orders', route: 'orders', patient: C10.uuid },
  { key: 'allergies', route: 'allergies', patient: L.uuid },
  { key: 'problems', route: 'problems', patient: L.uuid },
  { key: 'immunizations', route: 'immunizations', patient: K.uuid },
  { key: 'programs', route: 'programs', patient: L.uuid },
  { key: 'appointments', route: 'appointments', patient: L.uuid },
  { key: 'records', route: 'records', patient: L.uuid },
  { key: 'forms', route: 'forms', patient: L.uuid },
];
test.describe('ui-tester verify5 BUG-0083 chart-list chevrons @uitester @verify5', () => {
  test('BUG-0083 chart lists: Today -> summary -> list -> chevron "Back to summary" (one step back) -> system Back = Today', async ({ page, theme }, info) => {
    test.setTimeout(420_000);
    const pj = info.project.name;
    const sent = await holdWrites(page);
    page.on('dialog', (d) => void d.dismiss());
    const rows: Array<Record<string, unknown>> = [];
    for (const l of LISTS) {
      await go(page, '/today');
      await spaNav(page, `/patient/${l.patient}/summary`);
      await settle(page, 300);
      const h0 = await hist(page);
      await spaNav(page, `/patient/${l.patient}/${l.route}`);
      await settle(page, 500);
      const hL = await hist(page);
      const chev = chevron(page, 'Back to summary');
      const has = await chev.isVisible().catch(() => false);
      const axeIds = await axe(page, `0083-list-${l.key}`, pj);
      expect.soft(axeIds, `${l.key}: axe`).toEqual([]);
      expect.soft(await sideways(page), `${l.key}: no sideways scroll`).toBe(false);
      if (theme === 'dark' || pj === MAIN) await shot(page, `0083-list-${l.key}-${theme}`, pj);
      if (!has) {
        rows.push({ list: l.key, has });
        expect.soft(has, `${l.key}: chevron "Back to summary"`).toBe(true);
        continue;
      }
      await startFrames(page);
      await chev.click();
      await page.waitForTimeout(1300);
      const frames = await stopFrames(page);
      const left = { url: here(page, l.patient), h: await hist(page) };
      await page.goBack({ timeout: 5000 }).catch(() => undefined);
      await page.waitForTimeout(1300);
      const back = here(page, l.patient);
      const row = { list: l.key, h0, hL, left, back, frames: frames.slice(0, 8) };
      rows.push(row);
      note(`0083-list-${l.key}-${pj}`, row);
      expect.soft(left.url, `${l.key}: chevron -> summary`).toBe('/patient/P/summary');
      expect.soft(left.h.idx, `${l.key}: chevron = one step back (summary entry)`).toBe(h0.idx);
      expect.soft(left.h.len, `${l.key}: chevron adds no entry`).toBe(hL.len);
      expect.soft(back, `${l.key}: chevron -> system Back = Today`).toMatch(/\/today$/);
      expect.soft(frames.filter((f) => /^\/today/.test(f)), `${l.key}: no flash of Today on the way to the summary`).toEqual([]);
    }
    record({ kind: '0083-lists', project: pj, rows });
    expect(sent).toEqual([]);
  });

  test('BUG-0083 after a reload on medicines (trail empty): chevron steps back to the summary, Back = Today', async ({ page }, info) => {
    test.setTimeout(120_000);
    const pj = info.project.name;
    const sent = await holdWrites(page);
    // reload case: summary -> medicines, reload (trail empty) -> chevron -> summary (step back and check), Back = Today
    await go(page, '/today');
    await spaNav(page, `/patient/${L.uuid}/summary`);
    await settle(page, 300);
    const h0 = await hist(page);
    await spaNav(page, `/patient/${L.uuid}/medicines`);
    await page.reload();
    await settle(page, 600);
    const hR = await hist(page);
    await startFrames(page);
    await chevron(page, 'Back to summary').click();
    await page.waitForTimeout(1500);
    const frames = await stopFrames(page);
    const left = { url: here(page, L.uuid), h: await hist(page) };
    await page.goBack({ timeout: 5000 }).catch(() => undefined);
    await page.waitForTimeout(1500);
    const back = here(page, L.uuid);
    const row = { project: pj, h0, hR, left, back, frames };
    note(`0083-reload-${pj}`, row);
    record({ kind: '0083-reload', ...row });
    expect.soft(left.url).toBe('/patient/P/summary');
    expect.soft(left.h.idx, 'after reload: summary entry').toBe(h0.idx);
    expect.soft(back, 'after reload: chevron -> Back = Today').toMatch(/\/today$/);
    expect(sent).toEqual([]);
  });
});

// =================================================================================================================
// BUG-0083 3: opened from Tasks -> chevron opens the parent on top, no flash of Tasks
// =================================================================================================================
test.describe('ui-tester verify5 BUG-0083 opened from Tasks @uitester @verify5', () => {
  test('BUG-0083 Tasks -> checkout / results -> chevron: summary pushed, Tasks never painted in between; Back = the child; Back = Tasks', async ({ page, app, theme }, info) => {
    test.setTimeout(240_000);
    const pj = info.project.name;
    const sent = await holdWrites(page);
    const rows: Array<Record<string, unknown>> = [];
    for (const sec of ['bills', 'critical'] as const) {
      await go(page, '/today');
      await app.mainNav().getByRole('link', { name: 'Tasks' }).or(app.mainNav().getByRole('button', { name: 'Tasks' })).first().click();
      await expect(page).toHaveURL(/\/tasks/);
      await settle(page, 800);
      const rowBtn = page.locator(`#amrs-${sec} button[aria-label]`).first();
      if (!(await rowBtn.isVisible({ timeout: 15_000 }).catch(() => false))) {
        rows.push({ sec, skipped: 'no row in this Tasks section' });
        note(`0083-tasks-${sec}-${pj}`, 'no row');
        continue;
      }
      const hT = await hist(page);
      await rowBtn.click();
      await expect(page).toHaveURL(sec === 'bills' ? /\/checkout$/ : /\/results$/, { timeout: 15_000 });
      await settle(page, 700);
      const uuid = page.url().match(/patient\/([0-9a-f-]{36})\//)![1];
      const hC = await hist(page);
      if (sec === 'bills') await shot(page, `0083-tasks-checkout-${theme}`, pj);
      await startFrames(page);
      await chevron(page, 'Back to summary').click();
      await page.waitForTimeout(2000);
      const frames = await stopFrames(page);
      const left = { url: here(page, uuid), h: await hist(page) };
      await page.goBack({ timeout: 5000 }).catch(() => undefined);
      await page.waitForTimeout(1500);
      const back1 = here(page, uuid);
      await page.goBack({ timeout: 5000 }).catch(() => undefined);
      await page.waitForTimeout(1500);
      const back2 = here(page, uuid);
      const tasksFlash = frames.filter((f) => /^\/tasks/.test(f) || /:: .*\bTasks\b/.test(f));
      const row = { sec, project: pj, hT, hC, left, back1, back2, frames, tasksFlash };
      rows.push(row);
      note(`0083-tasks-${sec}-${pj}`, row);
      expect.soft(left.url, `${sec}: chevron -> summary`).toBe('/patient/P/summary');
      expect.soft(left.h.idx, `${sec}: summary pushed on top of the child`).toBe((hC.idx ?? 0) + 1);
      expect.soft(tasksFlash, `${sec}: Tasks never shown between the child and the summary`).toEqual([]);
      expect.soft(back1, `${sec}: Back -> the child again`).toMatch(sec === 'bills' ? /\/checkout$/ : /\/results$/);
      expect.soft(back2, `${sec}: Back -> Tasks`).toMatch(/\/tasks/);
    }
    record({ kind: '0083-tasks', project: pj, rows });
    expect(sent).toEqual([]);
  });
});

// =================================================================================================================
// BUG-0083 4: leave guards on dirty forms still ask (chevron and system Back)
// =================================================================================================================
const FORMS = [
  { name: 'note', origin: `/patient/${L.uuid}/notes`, open: 'Write note', sheet: 'Discard this note?', chev: 'Back to notes', field: (p: Page) => p.getByLabel('Subjective', { exact: true }), val: 'e2e guard text, never saved' },
  { name: 'vitals', origin: `/patient/${L.uuid}/summary`, open: 'Record vitals', sheet: 'Discard these vitals?', chev: 'Back to summary', field: (p: Page) => p.getByLabel(/^Pulse/), val: '72' },
];
test.describe('ui-tester verify5 BUG-0083 leave guards @uitester @verify5', () => {
  for (const f of FORMS) {
    test(`BUG-0083 ${f.name}: typed -> chevron asks; Keep editing keeps text; system Back asks; Discard -> origin`, async ({ page, theme }, info) => {
      test.setTimeout(120_000);
      const pj = info.project.name;
      const sent = await holdWrites(page);
      page.on('dialog', (d) => void d.dismiss());
      await go(page, '/today');
      await spaNav(page, f.origin);
      await settle(page, 600);
      await page.getByRole('button', { name: f.open }).first().click();
      await expect(f.field(page)).toBeVisible({ timeout: 20_000 });
      await cancelStartVisit(page);
      await f.field(page).fill(f.val);
      const url0 = page.url();
      await chevron(page, f.chev).click();
      const dlg = page.getByRole('dialog', { name: f.sheet });
      const askedChevron = await dlg.isVisible({ timeout: 5000 }).catch(() => false);
      if (askedChevron) {
        await shot(page, `0083-guard-${f.name}-${theme}`, pj);
        expect.soft(await axe(page, `0083-guard-${f.name}`, pj)).toEqual([]);
        await dlg.getByRole('button', { name: /Keep editing/ }).click();
      }
      await page.waitForTimeout(500);
      const keptChevron = await f.field(page).inputValue({ timeout: 2000 }).catch(() => '<gone>');
      const urlAfterChevron = page.url() === url0;
      await page.goBack({ timeout: 5000 }).catch(() => undefined);
      const askedBack = await dlg.isVisible({ timeout: 5000 }).catch(() => false);
      if (askedBack) await dlg.getByRole('button', { name: /Keep editing/ }).click();
      await page.waitForTimeout(500);
      const keptBack = await f.field(page).inputValue({ timeout: 2000 }).catch(() => '<gone>');
      await chevron(page, f.chev).click();
      await expect(dlg).toBeVisible({ timeout: 5000 });
      await dlg.getByRole('button', { name: 'Discard', exact: true }).click();
      await page.waitForTimeout(1500);
      const left = here(page, L.uuid);
      const row = { form: f.name, project: pj, askedChevron, keptChevron, urlAfterChevron, askedBack, keptBack, left, sent };
      note(`0083-guard-${f.name}-${pj}`, row);
      record({ kind: '0083-guard', ...row });
      expect.soft(askedChevron, 'chevron on a dirty form asks').toBe(true);
      expect.soft(keptChevron, 'Keep editing keeps the text').toBe(f.val);
      expect.soft(urlAfterChevron, 'still on the form').toBe(true);
      expect.soft(askedBack, 'system Back on a dirty form asks').toBe(true);
      expect.soft(keptBack).toBe(f.val);
      expect.soft(left, 'Discard -> origin').toBe(f.origin.replace(L.uuid, 'P'));
      expect(sent).toEqual([]);
    });
  }
});

// =================================================================================================================
// BUG-0084: plurals
// =================================================================================================================
const NOUNS = 'units?|results?|readings?|notes?|orders?|tests?|items?|patients?|allerg(?:y|ies)|problems?|conditions?|immunizations?|medicines?|bills?|critical results?|critical values?|diagnos(?:is|es)|sentences?|days?|messages?|visits?|entries|entry|values?|doses?|forms?|appointments?|programs?|records?';
test.describe('ui-tester verify5 BUG-0084 plurals @uitester @verify5', () => {
  test('BUG-0084 checkout Ramón841 (1-unit bill): "1 unit" in the badge and the item line', async ({ page, theme }, info) => {
    test.setTimeout(120_000);
    const pj = info.project.name;
    const sent = await holdWrites(page);
    await go(page, '/today');
    await spaNav(page, `/patient/${RAMON.uuid}/checkout`);
    await settle(page, 1000);
    const text = await page.locator('main').innerText();
    const unitPhrases = [...text.matchAll(/\b\d+ units?\b[^\n]{0,40}/g)].map((m) => m[0]);
    const file = await shot(page, `0084-checkout-ramon-${theme}`, pj);
    const ids = await axe(page, '0084-checkout', pj);
    const row = { project: pj, unitPhrases, file };
    note(`0084-checkout-${pj}`, row);
    record({ kind: '0084-checkout', ...row });
    expect.soft(ids).toEqual([]);
    expect.soft(unitPhrases.length, 'unit wording present').toBeGreaterThan(0);
    expect.soft(unitPhrases.filter((p) => /\b1 units\b/.test(p)), 'no "1 units"').toEqual([]);
    expect.soft(unitPhrases.some((p) => /^1 unit × /.test(p)), '"1 unit × ₹…" item line').toBe(true);
    expect(sent).toEqual([]);
  });

  test('BUG-0084 sweep: Today tiles, Tasks, summaries, results, notes, medicines, vitals history, checkout: singular/plural', async ({ page, theme }, info) => {
    test.setTimeout(420_000);
    const pj = info.project.name;
    const sent = await holdWrites(page);
    const screens: Array<string> = ['/today', '/tasks'];
    for (const p of [L.uuid, GIGI.uuid, RAMON.uuid, C10.uuid, K.uuid]) for (const r of ['summary', 'results', 'notes', 'medicines', 'vitals/history', 'allergies', 'orders']) screens.push(`/patient/${p}/${r}`);
    screens.push(`/patient/${L.uuid}/checkout`);
    const found: Record<string, Array<string>> = {};
    const bad: Array<string> = [];
    const re1 = new RegExp(`(^|[^\\d.,:/])1 (${NOUNS})\\b`, 'gi');
    const reN = new RegExp(`(^|[^\\d.,:/])([02-9]|\\d{2,}) (${NOUNS})\\b`, 'gi');
    const singular = /^(unit|result|reading|note|order|test|item|patient|allergy|problem|condition|immunization|medicine|bill|critical result|critical value|diagnosis|sentence|day|message|visit|entry|value|dose|form|appointment|program|record)$/i;
    await go(page, '/today');
    for (const s of screens) {
      if (s === '/today') await settle(page, 1500);
      else {
        await spaNav(page, s);
        await settle(page, 900);
      }
      const texts = await page.evaluate(() => {
        const m = document.querySelector('main') as HTMLElement | null;
        const labels = [...document.querySelectorAll('main [aria-label], header [aria-label], nav [aria-label]')].map((e) => e.getAttribute('aria-label') ?? '');
        const links = [...document.querySelectorAll('main a, main button')].map((e) => (e as HTMLElement).innerText.trim()).filter((t) => /^(View|Show|See|All) /.test(t));
        return { body: m?.innerText ?? '', labels, links };
      });
      const all = [texts.body, ...texts.labels].join('\n');
      const hits: Array<string> = [];
      for (const m of all.matchAll(re1)) {
        const phrase = `1 ${m[2]}`;
        hits.push(phrase);
        if (!singular.test(m[2])) bad.push(`${s.replace(/[0-9a-f-]{36}/, 'P')}: "${all.slice(Math.max(0, m.index! - 10), m.index! + 50).replace(/\n/g, ' ')}"`);
      }
      for (const m of all.matchAll(reN)) {
        const phrase = `${m[2]} ${m[3]}`;
        hits.push(phrase);
        if (singular.test(m[3]) && !/^(entry|diagnosis)$/i.test(m[3])) bad.push(`${s.replace(/[0-9a-f-]{36}/, 'P')}: plural expected "${all.slice(Math.max(0, m.index! - 10), m.index! + 50).replace(/\n/g, ' ')}"`);
        if (/^(entry|diagnosis)$/i.test(m[3])) bad.push(`${s.replace(/[0-9a-f-]{36}/, 'P')}: plural expected "${phrase}"`);
      }
      const parens = [...all.matchAll(/\w+\(s\)|\(es\)/g)].map((m) => m[0]);
      if (parens.length) bad.push(`${s}: "(s)" wording ${parens.join(', ')}`);
      found[s.replace(/[0-9a-f-]{36}/, 'P').replace(/^\/patient\/P/, `/patient/${s.match(/[0-9a-f-]{36}/)?.[0]?.slice(0, 4) ?? ''}`)] = [...new Set([...hits, ...texts.links])];
      if (s === '/today') await shot(page, `0084-today-${theme}`, pj);
    }
    const row = { project: pj, found, bad };
    note(`0084-sweep-${pj}`, row);
    record({ kind: '0084-sweep', ...row });
    expect.soft(bad, 'no "1 <plural>" / "<n> <singular>" / "(s)" wording').toEqual([]);
    expect(sent).toEqual([]);
  });
});

// =================================================================================================================
// TASK-0049 cold path (after4): allergies paint without waiting for flags; no early empty-allergy wording; no jump
// =================================================================================================================
const SAFETY = [
  ['allergies', /AllergyIntolerance\?patient=/],
  ['allergyStatus', /\/patient\/(G|[0-9a-f-]{36})\?v=custom:\(uuid,allergyStatus\)/],
  ['critical', /Observation\?patient=[^&]+&category=laboratory&_sort=-date/],
  ['meds', /MedicationRequest\?patient=/],
  ['flags', /patientflags\/patientflag\?patient=/],
  ['vitals', /(\$|%24)lastn/],
  ['conditions', /\/condition\?patientUuid=/],
  ['visit', /\/visit\?patient=[^&]+&includeInactive=false/],
] as const;
test.describe('ui-tester verify5 TASK-0049 cold chunk after4 @uitester @verify5', () => {
  test('TASK-0049 after4: slow-3G cold-chunk Gigi364 summary: allergies ~2.3 s, no empty-allergy wording before status, flags row causes no jump above', async ({ browser }, info) => {
    test.skip(info.project.name !== MAIN, 'one project (timing)');
    test.setTimeout(600_000);
    const label = process.env.T49_LABEL ?? 'after4';
    const runs: Array<Record<string, unknown>> = [];
    for (const variant of ['held', 'fromSettings'] as const) {
      for (let run = 1; run <= 2; run++) {
        const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, serviceWorkers: 'block', baseURL: info.project.use.baseURL });
        await signIn(ctx, 'admin');
        const page = await ctx.newPage();
        let writes = 0;
        await page.route('**/ws/**', (r) => {
          const read = r.request().method() === 'GET' || /\/session(\?|$)|appointments\/search|conceptreferences/.test(r.request().url());
          if (!read) writes++;
          return read ? r.continue() : r.abort();
        });
        // held: every app JS chunk asked for after the first screen is held until t0 + 6 s (verify4 cold-chunk probe)
        let holding = false;
        let release: () => void = () => undefined;
        const released = new Promise<void>((res) => (release = res));
        const held: Array<string> = [];
        await page.route(/agenticmrs-esm-agenticmrs-ui-[^/]+\/.+\.js(\?|$)/, async (r) => {
          if (holding) {
            held.push(r.request().url().replace(/^.*\//, ''));
            await released;
          }
          return r.continue();
        });
        await page.goto(`${SPA_PATH}/settings`);
        await page.locator('main').first().waitFor({ timeout: 60_000 });
        if (variant === 'held') holding = true;
        const cdp = await ctx.newCDPSession(page);
        await cdp.send('Network.enable');
        await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 2000, downloadThroughput: (400 * 1024) / 8, uploadThroughput: (400 * 1024) / 8 });
        await page.waitForTimeout(3000);
        const conn = await page.evaluate(() => (navigator as any).connection?.effectiveType ?? null);
        const calls: Array<{ url: string; start: number; end?: number }> = [];
        const js: Array<string> = [];
        const byReq = new Map<object, { url: string; start: number; end?: number }>();
        let t0 = 0;
        page.on('request', (r) => {
          if (t0 && /\.js(\?|$)/.test(r.url())) js.push(`${Date.now() - t0} ${r.url().replace(/^.*\//, '')}`);
          if (!r.url().includes('/ws/') || !t0) return;
          const c = { url: r.url().replace(/^.*\/ws\//, '').replace(new RegExp(GIGI.uuid, 'g'), 'G'), start: Date.now() - t0 };
          byReq.set(r, c);
          calls.push(c);
        });
        const fin = (r: object) => {
          const c = byReq.get(r);
          if (c) c.end = Date.now() - t0;
        };
        page.on('requestfinished', fin);
        page.on('requestfailed', fin);
        // in-page sampler: every 100 ms (plus layout-shift entries)
        await page.evaluate(() => {
          document.querySelector('main')?.setAttribute('data-old', '1');
          const w = window as any;
          w.__s = [];
          w.__ls = [];
          try {
            new PerformanceObserver((l) => {
              for (const e of l.getEntries() as any[]) {
                w.__ls.push({ t: Math.round(e.startTime - w.__t0), v: Number(e.value.toFixed(4)), src: (e.sources ?? []).map((s: any) => `${s.node?.nodeName ?? '?'}${s.node?.className && typeof s.node.className === 'string' ? '.' + s.node.className.split(' ')[0] : ''} ${Math.round(s.previousRect.y)}->${Math.round(s.currentRect.y)}`) });
              }
            }).observe({ type: 'layout-shift', buffered: false });
          } catch {
            /* none */
          }
          w.__t0 = performance.now();
          w.__iv = setInterval(() => {
            const s = document.querySelector('main:not([data-old]) section[aria-labelledby="amrs-safety-heading"]') as HTMLElement | null;
            const txt = s?.innerText ?? '';
            const fl = s?.querySelector('[data-testid="flags-loading"]') as HTMLElement | null;
            const flRow = fl ? (fl.closest('[data-level]') as HTMLElement | null) ?? fl : null;
            const flTop = flRow ? flRow.getBoundingClientRect().top : null;
            const above = s
              ? [...s.querySelectorAll('h3, li, p, [data-level]')]
                  .filter((e) => !flRow || !(flRow.contains(e) || e.contains(flRow)))
                  .map((e) => ({ k: `${e.tagName}:${((e as HTMLElement).innerText || '').trim().slice(0, 24)}`, y: Math.round(e.getBoundingClientRect().top) }))
                  .filter((x) => flTop === null || x.y < flTop)
              : [];
            w.__s.push({
              t: Math.round(performance.now() - w.__t0),
              sec: Boolean(s),
              skel: Boolean(s?.querySelector('[data-testid="section-skeleton"]')),
              nka: /No known allergies/.test(txt),
              anr: /Allergies not recorded/.test(txt),
              flagsLoading: Boolean(fl),
              flagsTitle: /Patient flags/.test(txt),
              secTop: s ? Math.round(s.getBoundingClientRect().top) : null,
              flTop: flTop === null ? null : Math.round(flTop),
              above,
              head: txt.slice(0, 60).replace(/\n/g, ' / '),
            });
          }, 100);
        });
        const heldBeforeNav = [...held];
        t0 = Date.now();
        if (variant === 'held') setTimeout(() => release(), 6000);
        await spaNav(page, `/patient/${GIGI.uuid}/summary`);
        await page.waitForFunction(() => {
          const s = document.querySelector('main:not([data-old]) section[aria-labelledby="amrs-safety-heading"]');
          return Boolean(s && !s.querySelector('[data-testid="section-skeleton"]') && (s as HTMLElement).innerText.trim().length > 0);
        }, null, { timeout: 240_000, polling: 50 });
        const allergiesOnScreenMs = Date.now() - t0;
        await page.waitForTimeout(20_000);
        const { samples, ls } = await page.evaluate(() => {
          const w = window as any;
          clearInterval(w.__iv);
          return { samples: w.__s as Array<any>, ls: w.__ls as Array<any> };
        });
        if (run === 1) await shot(page, `t49-after4-${variant}-settled`, MAIN);
        const urls: Record<string, number> = {};
        calls.forEach((c) => (urls[c.url] = (urls[c.url] ?? 0) + 1));
        const safety = SAFETY.map(([k, re]) => {
          const hits = calls.filter((c) => re.test(c.url));
          return { k, n: hits.length, start: hits[0]?.start ?? null, end: hits[0]?.end ?? null };
        });
        const get = (k: string) => safety.find((s) => s.k === k)!;
        const statusEnd = get('allergyStatus').end ?? Infinity;
        const firstPaint = samples.find((s) => s.sec && !s.skel && s.head);
        const earlyEmpty = samples.filter((s) => (s.nka || s.anr) && s.t < statusEnd + 50);
        const anyEmpty = samples.filter((s) => s.nka || s.anr).length;
        const flagsLoadingSeen = samples.filter((s) => s.flagsLoading);
        // nothing above the flags row moves from first paint until 2 s after flags arrive
        const painted = samples.filter((s) => s.sec && !s.skel);
        const pos: Record<string, number> = {};
        const moved: Array<string> = [];
        for (const s of painted) {
          for (const a of s.above as Array<{ k: string; y: number }>) {
            // relative to the strip top: the flags row must not move anything above it inside the strip
            const y = a.y - (s.secTop ?? 0);
            if (pos[a.k] !== undefined && Math.abs(pos[a.k] - y) > 1) moved.push(`${s.t}ms ${a.k} ${pos[a.k]}->${y}`);
            pos[a.k] = y;
          }
        }
        const secTops = [...new Set(painted.map((s) => s.secTop))];
        const stripMoves = painted.filter((s, i) => i > 0 && s.secTop !== painted[i - 1].secTop).map((s) => `${s.t}ms top ${s.secTop}`);
        const row = {
          label,
          variant,
          run,
          conn,
          heldBeforeNav,
          held,
          jsAfterNav: js.slice(0, 15),
          allergiesOnScreenMs,
          firstPaintSample: firstPaint ? { t: firstPaint.t, flagsLoading: firstPaint.flagsLoading, head: firstPaint.head } : null,
          flagsLoadingFrom: flagsLoadingSeen[0]?.t ?? null,
          flagsLoadingTo: flagsLoadingSeen[flagsLoadingSeen.length - 1]?.t ?? null,
          safety,
          dupes: Object.entries(urls).filter(([, n]) => n > 1),
          calls: calls.length,
          writes,
          earlyEmpty: earlyEmpty.slice(0, 5),
          anyEmptySamples: anyEmpty,
          moved: moved.slice(0, 10),
          secTops,
          stripMoves,
          layoutShifts: ls,
          samples: samples.length,
        };
        runs.push(row);
        note(`t49-after4-${variant}-${run}`, row);
        record({ kind: 't49-after4', ...row });
        fs.mkdirSync(path.join(ARTIFACTS, 't49-perf'), { recursive: true });
        fs.appendFileSync(path.join(ARTIFACTS, 't49-perf', `${label}.jsonl`), JSON.stringify({ at: new Date().toISOString(), label, profile: 'slow3g-coldchunk', patient: 'gigi', route: 'summary', ...row }) + '\n');
        expect.soft(earlyEmpty, `${variant}-${run}: no "No known allergies" / "Allergies not recorded" before the status read answered`).toEqual([]);
        expect.soft(moved, `${variant}-${run}: nothing above the flags row moves`).toEqual([]);
        expect.soft(row.dupes, `${variant}-${run}: no duplicate /ws/ calls`).toEqual([]);
        // BUG-0087: the patient banner grows (visit / problems / queue lines) after the strip painted and pushes it down
        expect.soft(stripMoves, `${variant}-${run}: safety strip stays put once painted (BUG-0087)`).toEqual([]);
        expect.soft(allergiesOnScreenMs, `${variant}-${run}: allergies on screen ~2.3 s (< 3 s)`).toBeLessThan(3000);
        expect(writes).toBe(0);
        await ctx.close();
      }
    }
  });
});
