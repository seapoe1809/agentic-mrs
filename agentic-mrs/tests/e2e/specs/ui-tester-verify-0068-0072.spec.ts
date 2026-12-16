/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * ui-tester, independent verification of BUG-0068..0072 (bundle live 2026-12-16T01:21Z) + TASK-0049 safety-first order.
 *
 * READ-ONLY: every REST/FHIR write is answered in the browser (500, or a MOCKED 201 for the one "after Save" history
 * check) and recorded, never sent: another ui-tester shares the server. Functional checks on 390x844 light; looks (axe
 * serious/critical, 48 px, screenshots) on all four projects (360x800 + 390x844, light + dark). Synthetic patients only.
 */
import * as fs from 'fs';
import * as path from 'path';
import { ARTIFACTS, AxeBuilder, expect, test, type Page } from '../fixtures';

const L = { uuid: '04719978-b3c0-4520-ace1-7976fb167e42', name: 'Shamika26 Nikolaus26' };
const K = { uuid: 'c6f58bbd-cf47-4cc6-a47b-05e5c20c8d3a', name: 'Test Scenario-Child' };
const C10 = { uuid: 'aebf64b8-5f89-44f4-bf5d-d8ff5d742d22', name: 'Abel832 Leonel449 Streich926' };
const GIGI = { uuid: 'fa48f468-eb4e-475a-80db-7678adc2e2c7', name: 'Gigi364 Wisozk929', temp: '2007', spo2: null as string | null };
const KORY = { uuid: '92e18cad-b9d6-48d6-85fd-5e37920bf4a6', name: 'Kory651', temp: '2020', spo2: '2023' as string | null };
const TIM = { uuid: '9187fc76-fe78-4313-a481-086e4d8dca5f', name: 'Tim88', temp: '2021', spo2: '2014' as string | null };
const MAIN = 'phone-390x844-light';
const SPA_PATH = '/openmrs/spa/agenticmrs';
const OUT = path.join(ARTIFACTS, 'ut-verify2');

test.use({ serviceWorkers: 'block' });

const note = (k: string, v: unknown) => console.log(`UTV2 ${k} ${typeof v === 'string' ? v : JSON.stringify(v)}`);
const record = (row: Record<string, unknown>) => {
  fs.mkdirSync(OUT, { recursive: true });
  fs.appendFileSync(path.join(OUT, 'results.jsonl'), JSON.stringify({ at: new Date().toISOString(), ...row }) + '\n');
};
async function axe(page: Page, what: string, project: string) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  const bad = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  const ids = bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`);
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
const spaNav = (page: Page, p: string) =>
  page.evaluate((u) => {
    const idx = ((window.history.state as { idx?: number } | null)?.idx ?? 0) + 1;
    window.history.pushState({ usr: null, key: Math.random().toString(36).slice(2, 10), idx }, '', u);
    window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
  }, `${SPA_PATH}${p}`);
const hist = (page: Page) => page.evaluate(() => ({ len: window.history.length, idx: (window.history.state as { idx?: number } | null)?.idx ?? null }));
const small = (page: Page, sel: string) =>
  page.evaluate((s) => {
    const out: Array<string> = [];
    document.querySelectorAll<HTMLElement>(s).forEach((root) =>
      root.querySelectorAll<HTMLElement>('button, a[href], [role=radio], [role=switch]').forEach((e) => {
        const r = e.getBoundingClientRect();
        if (!r.width || !e.offsetParent) return;
        const after = getComputedStyle(e, '::after');
        const hit = after.position === 'absolute' && after.content !== 'none' ? parseFloat(after.height) || 0 : 0;
        if (Math.max(r.height, hit) < 47.5) out.push(`${e.tagName} "${(e.getAttribute('aria-label') ?? e.textContent ?? '').trim().slice(0, 40)}" h=${Math.round(r.height)}`);
      }),
    );
    return out;
  }, sel);
const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);

type Sent = { method: string; url: string };
async function holdWrites(page: Page, mockOk = false): Promise<Array<Sent>> {
  const sent: Array<Sent> = [];
  await page.route(/\/ws\/(rest|fhir2)\//, async (route) => {
    const r = route.request();
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(r.method()) || /\/session(\?|$)|\/appointments\/search|\/conceptreferences/.test(r.url())) return route.fallback();
    sent.push({ method: r.method(), url: r.url().replace(/^.*\/ws\//, '/ws/') });
    if (mockOk) return route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ uuid: '00000000-0000-4000-8000-0000000e2e01', display: 'e2e mock' }) });
    return route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":{"message":"e2e: not sent"}}' });
  });
  return sent;
}
async function cancelStartVisit(page: Page) {
  const sv = page.getByRole('dialog', { name: /Start a visit/ });
  await page.waitForTimeout(800);
  if (await sv.isVisible().catch(() => false)) await sv.getByRole('button', { name: 'Cancel' }).click();
}

// =================================================================================================================
test.describe('ui-tester verify BUG-0068..0072 @uitester @verify2', () => {
  test('BUG-0068 system back: typed -> "Discard …?" sheet, text kept, Keep editing stays, Discard leaves; empty leaves; no extra history', async ({ page }, info) => {
    test.skip(info.project.name !== MAIN, 'functional: one project');
    test.setTimeout(240_000);
    const sent = await holdWrites(page);
    const dialogs: Array<string> = [];
    page.on('dialog', (d) => {
      dialogs.push(d.type());
      void d.dismiss();
    });
    const rows: Array<Record<string, unknown>> = [];
    const cases = [
      {
        name: 'note',
        origin: `/patient/${L.uuid}/notes`,
        form: `/patient/${L.uuid}/notes/new`,
        sheet: 'Discard this note?',
        ready: async () => expect(page.getByLabel('Subjective', { exact: true })).toBeVisible({ timeout: 20_000 }),
        type: async () => page.getByLabel('Subjective', { exact: true }).fill('e2e system-back text, never saved'),
        value: async () => page.getByLabel('Subjective', { exact: true }).inputValue().catch(() => '<gone>'),
        want: 'e2e system-back text, never saved',
      },
      {
        name: 'vitals',
        origin: `/patient/${L.uuid}/summary`,
        form: `/patient/${L.uuid}/vitals`,
        sheet: 'Discard these vitals?',
        ready: async () => expect(page.getByLabel(/^Pulse/)).toBeVisible({ timeout: 20_000 }),
        type: async () => page.getByLabel(/^Pulse/).fill('72'),
        value: async () => page.getByLabel(/^Pulse/).inputValue().catch(() => '<gone>'),
        want: '72',
      },
      {
        name: 'order',
        origin: `/patient/${C10.uuid}/orders`,
        form: `/patient/${C10.uuid}/orders/new`,
        sheet: 'Discard this order?',
        ready: async () => expect(page.getByRole('radiogroup', { name: 'What to order' })).toBeVisible({ timeout: 20_000 }),
        type: async () => {
          await page.getByRole('radiogroup', { name: 'What to order' }).getByRole('radio', { name: 'Meds' }).click();
          await page.getByLabel('Search medicines').fill('paracetamol');
          const list = page.getByRole('radiogroup', { name: 'Matching medicines' });
          await expect(list.getByRole('radio').first()).toBeVisible({ timeout: 20_000 });
          await list.getByRole('radio').filter({ hasText: /Paracetamol 500/ }).first().click();
          await page.getByLabel('Dose', { exact: true }).fill('250');
        },
        value: async () => page.getByLabel('Dose', { exact: true }).inputValue().catch(() => '<gone>'),
        want: '250',
      },
    ];
    for (const c of cases) {
      const row: Record<string, unknown> = { case: c.name };
      // 1. nothing typed: system back leaves at once
      await go(page, c.origin);
      await spaNav(page, c.form);
      await c.ready();
      await cancelStartVisit(page);
      await page.goBack({ timeout: 5000 }).catch(() => undefined);
      await page.waitForTimeout(1200);
      row.emptyBack = { url: page.url().replace(/^.*agenticmrs/, ''), sheet: await page.getByRole('dialog', { name: c.sheet }).isVisible().catch(() => false) };
      expect.soft(page.url(), `${c.name}: nothing typed -> back leaves at once`).toContain(c.origin);
      expect.soft(await page.getByRole('dialog', { name: c.sheet }).isVisible().catch(() => false)).toBe(false);
      // 2. typed: back asks, text kept
      await go(page, c.origin);
      const h0 = await hist(page);
      await spaNav(page, c.form);
      await c.ready();
      await cancelStartVisit(page);
      await c.type();
      const h1 = await hist(page);
      await page.goBack({ timeout: 5000 }).catch(() => undefined);
      const dlg = page.getByRole('dialog', { name: c.sheet });
      const asked = await dlg.waitFor({ state: 'visible', timeout: 5000 }).then(() => true).catch(() => false);
      await page.waitForTimeout(600);
      const h2 = await hist(page);
      row.typedBack = { asked, url: page.url().replace(/^.*agenticmrs/, ''), value: await c.value(), h0, h1, h2 };
      expect.soft(asked, `${c.name}: system back asks "${c.sheet}"`).toBe(true);
      expect.soft(page.url(), `${c.name}: URL stays on the form`).toContain(c.form);
      expect.soft(await c.value(), `${c.name}: typed text kept`).toBe(c.want);
      expect.soft(h2, `${c.name}: history position restored, nothing pushed`).toEqual(h1);
      if (asked) {
        await shot(page, `0068-${c.name}-system-back-sheet`, info.project.name);
        const focused = await page.evaluate(() => {
          const a = document.activeElement as HTMLElement | null;
          return { name: (a?.textContent ?? '').trim().slice(0, 30), inDialog: Boolean(a?.closest('[role=dialog]')) };
        });
        row.focus = focused;
        expect.soft(await small(page, '[role=dialog]'), `${c.name}: sheet buttons >= 48 px`).toEqual([]);
        expect.soft(await axe(page, `0068-${c.name}-sheet`, info.project.name)).toEqual([]);
        // Keep editing: stays, text kept
        await dlg.getByRole('button', { name: 'Keep editing' }).click();
        await expect(dlg).toBeHidden();
        await page.waitForTimeout(1000);
        row.keep = { url: page.url().replace(/^.*agenticmrs/, ''), value: await c.value(), hist: await hist(page), sheetAgain: await dlg.isVisible().catch(() => false) };
        expect.soft(page.url(), `${c.name}: Keep editing stays`).toContain(c.form);
        expect.soft(await c.value()).toBe(c.want);
        expect.soft(await dlg.isVisible().catch(() => false), `${c.name}: sheet does not pop again by itself`).toBe(false);
        // second back asks again
        await page.goBack({ timeout: 5000 }).catch(() => undefined);
        const asked2 = await dlg.waitFor({ state: 'visible', timeout: 5000 }).then(() => true).catch(() => false);
        row.asked2 = asked2;
        expect.soft(asked2, `${c.name}: second back asks again`).toBe(true);
        if (asked2) {
          await dlg.getByRole('button', { name: 'Discard', exact: true }).click();
          await page.waitForTimeout(1500);
          const h3 = await hist(page);
          row.discard = { url: page.url().replace(/^.*agenticmrs/, ''), h3 };
          expect.soft(page.url(), `${c.name}: Discard leaves to where Back was going`).toContain(c.origin);
          expect.soft(page.url()).not.toContain(c.form);
          expect.soft(h3.len, `${c.name}: no extra history entry after Discard`).toBe(h1.len);
          expect.soft(h3.idx, `${c.name}: one step back from the form`).toBe(h0.idx);
          // after Discard, the next Back leaves the origin normally (no trap, no sheet)
          const n0 = dialogs.length;
          await page.reload({ timeout: 8000 }).catch(() => undefined);
          await page.waitForTimeout(500);
          row.reloadDialogsAfterDiscard = dialogs.slice(n0);
          expect.soft(dialogs.slice(n0), `${c.name}: no leave prompt once discarded`).toEqual([]);
        }
      }
      note(`0068-${c.name}`, row);
      rows.push(row);
    }
    record({ kind: '0068', rows });
    expect(sent, 'nothing sent').toEqual([]);
  });

  test('BUG-0068 chevron Discard + real tap: Write note tap, type, chevron -> Discard: history after (no extra entry)', async ({ page }, info) => {
    test.skip(info.project.name !== MAIN, 'functional: one project');
    const sent = await holdWrites(page);
    page.on('dialog', (d) => void d.dismiss());
    await go(page, `/patient/${L.uuid}/notes`);
    const h0 = await hist(page);
    await page.getByRole('button', { name: 'Write note' }).first().click();
    await expect(page.getByLabel('Subjective', { exact: true })).toBeVisible({ timeout: 20_000 });
    await cancelStartVisit(page);
    const h1 = await hist(page);
    await page.getByLabel('Subjective', { exact: true }).fill('e2e chevron text, never saved');
    await page.getByRole('button', { name: 'Back to notes' }).click();
    const dlg = page.getByRole('dialog', { name: 'Discard this note?' });
    await expect(dlg).toBeVisible();
    await dlg.getByRole('button', { name: 'Discard', exact: true }).click();
    await expect(page).toHaveURL(/\/notes$/);
    const h2 = await hist(page);
    // system back now: where does it go?
    await page.goBack({ timeout: 5000 }).catch(() => undefined);
    await page.waitForTimeout(1200);
    const afterBack = page.url().replace(/^.*agenticmrs/, '').replace(L.uuid, 'L');
    note('0068-chevron-discard', { h0, h1, h2, afterBack });
    record({ kind: '0068-chevron', h0, h1, h2, afterBack });
    expect(h1.len, 'Write note pushed one entry').toBe(h0.len + 1);
    expect(sent).toEqual([]);
  });

  test('BUG-0068 after Save (MOCKED 201, nothing sent): system back from the saved list', async ({ page }, info) => {
    test.skip(info.project.name !== MAIN, 'functional: one project');
    const sent = await holdWrites(page, true);
    page.on('dialog', (d) => void d.dismiss());
    await go(page, `/patient/${L.uuid}/notes`);
    const h0 = await hist(page);
    await page.getByRole('button', { name: 'Write note' }).first().click();
    await expect(page.getByLabel('Subjective', { exact: true })).toBeVisible({ timeout: 20_000 });
    await cancelStartVisit(page);
    const h1 = await hist(page);
    await page.getByLabel('Subjective', { exact: true }).fill('e2e mocked save text');
    const save = page.getByRole('button', { name: /^(Save|Sign|Save note|Sign and save)/ }).last();
    note('0068-save-button', await save.innerText().catch(() => 'none'));
    await save.click();
    const confirm = page.getByRole('dialog').getByRole('button', { name: /^(Save|Sign|Confirm|Yes)/ });
    await page.waitForTimeout(800);
    if (await confirm.first().isVisible().catch(() => false)) await confirm.first().click();
    const left = await page.waitForURL(/\/notes$/, { timeout: 15_000 }).then(() => true).catch(() => false);
    const h2 = await hist(page);
    await page.goBack({ timeout: 5000 }).catch(() => undefined);
    await page.waitForTimeout(1500);
    const afterBack = page.url().replace(/^.*agenticmrs/, '').replace(L.uuid, 'L');
    const sheet = await page.getByRole('dialog', { name: 'Discard this note?' }).isVisible().catch(() => false);
    const subj = await page.getByLabel('Subjective', { exact: true }).inputValue().catch(() => null);
    const row = { left, h0, h1, h2, afterBack, sheet, subjAfterBack: subj, sent: sent.map((s) => `${s.method} ${s.url.slice(0, 60)}`) };
    note('0068-after-save', row);
    record({ kind: '0068-save', ...row });
    if (left) await shot(page, '0068-back-after-save', info.project.name);
    expect.soft(sheet, 'after Save no discard sheet on back').toBe(false);
  });

  test('BUG-0069 offline boundary + loading skeleton inside the app shell', async ({ page, context }, info) => {
    test.setTimeout(150_000);
    const sent = await holdWrites(page);
    await go(page, `/patient/${L.uuid}/summary`);
    await page.waitForTimeout(6000); // idle prefetch of chart screens
    await context.setOffline(true);
    await spaNav(page, `/patient/${L.uuid}/programs`);
    const err = page.getByTestId('screen-error');
    await expect(err).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(500);
    const shell = await page.evaluate(() => ({
      h1: [...document.querySelectorAll('header h1, h1')].map((e) => (e as HTMLElement).innerText.trim()).slice(0, 3),
      navs: [...document.querySelectorAll('nav, [role=navigation]')].map((e) => e.getAttribute('aria-label')),
      back: [...document.querySelectorAll('header button, header a')].map((e) => e.getAttribute('aria-label') ?? (e as HTMLElement).innerText.trim()).slice(0, 4),
    }));
    const body = await page.locator('body').innerText();
    const shellRow = { ...shell, patientName: body.includes('Shamika26'), errText: (await err.innerText()).replace(/\s+/g, ' ') };
    note(`0069-boundary-${info.project.name}`, shellRow);
    record({ kind: '0069-boundary', project: info.project.name, ...shellRow });
    expect.soft(shell.h1.join('|'), 'title in app bar').toMatch(/Programs/);
    expect.soft(shell.navs.join('|'), 'tab bar present').toMatch(/Patient navigation/);
    expect.soft(shellRow.patientName, 'patient banner (name) present').toBe(true);
    expect.soft(shell.back.join('|'), 'back in app bar').toMatch(/Back/);
    await expect(err).toContainText("This screen isn't on this phone yet. Connect to the internet, then tap Try again.");
    expect.soft(body, 'no chunk names / URLs').not.toMatch(/chunk|https?:\/\/|\.js\b|An error has occurred/i);
    expect.soft(await small(page, 'body'), '48 px').toEqual([]);
    expect.soft(await sideways(page), 'no sideways scroll').toBe(false);
    expect.soft(await axe(page, '0069-boundary', info.project.name)).toEqual([]);
    await shot(page, '0069-boundary-offline', info.project.name);
    if (info.project.name === MAIN) {
      // the app-bar back works offline (goes to the previous / summary screen)
      const back = page.locator('header').getByRole('button', { name: /Back/ }).or(page.locator('header').getByRole('link', { name: /Back/ })).first();
      await back.click();
      await page.waitForTimeout(1500);
      const backUrl = page.url().replace(/^.*agenticmrs/, '').replace(L.uuid, 'L');
      note('0069-back-offline', backUrl);
      expect.soft(backUrl).toMatch(/\/patient\/L\/summary/);
      // tab bar works offline: a prefetched tab opens
      await spaNav(page, `/patient/${L.uuid}/programs`);
      await expect(err).toBeVisible({ timeout: 20_000 });
      await context.setOffline(false);
      await err.getByRole('button', { name: 'Try again' }).click();
      await expect(err).toBeHidden({ timeout: 20_000 });
    }
    await context.setOffline(false);
    // loading skeleton inside the shell: every JS/CSS chunk held 6 s
    await go(page, `/patient/${L.uuid}/summary`);
    await page.route(/\.(js|css)(\?|$)/, async (route) => {
      await new Promise((r) => setTimeout(r, 6000));
      await route.fallback().catch(() => undefined);
    });
    await spaNav(page, `/patient/${L.uuid}/records`);
    const loading = page.getByTestId('screen-loading');
    const seen = await loading.waitFor({ state: 'visible', timeout: 3000 }).then(() => true).catch(() => false);
    const lshell = await page.evaluate(() => ({
      h1: [...document.querySelectorAll('h1')].map((e) => (e as HTMLElement).innerText.trim()).slice(0, 3),
      navs: [...document.querySelectorAll('nav, [role=navigation]')].map((e) => e.getAttribute('aria-label')),
      name: document.body.innerText.includes('Shamika26'),
    }));
    note(`0069-loading-${info.project.name}`, { seen, ...lshell });
    record({ kind: '0069-loading', project: info.project.name, seen, ...lshell });
    expect.soft(seen, 'loading skeleton shown (chunk held)').toBe(true);
    if (seen) {
      expect.soft(lshell.navs.join('|'), 'loading: tab bar').toMatch(/Patient navigation/);
      expect.soft(lshell.h1.length, 'loading: app-bar title').toBeGreaterThan(0);
      expect.soft(lshell.name, 'loading: patient banner').toBe(true);
      await shot(page, '0069-loading-in-shell', info.project.name);
      expect.soft(await axe(page, '0069-loading', info.project.name)).toEqual([]);
    }
    await page.unroute(/\.(js|css)(\?|$)/);
    await expect(loading).toBeHidden({ timeout: 45_000 });
    expect(sent).toEqual([]);
  });

  test('BUG-0070 K (MOCKED no relationship): "No parent or guardian linked. · Link"', async ({ page }, info) => {
    const sent = await holdWrites(page);
    await page.route(new RegExp(`/ws/rest/v1/relationship\\?.*${K.uuid}`), (r) =>
      r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ results: [] }) }),
    );
    await go(page, `/patient/${K.uuid}/summary`);
    const kg = page.getByTestId('header-guardian');
    await expect(kg.getByRole('button')).toBeVisible({ timeout: 20_000 });
    const kt = (await kg.innerText()).replace(/\s+/g, ' ').trim();
    const ka = (await kg.getByRole('button').getAttribute('aria-label')) ?? '';
    note(`0070-${info.project.name}`, { text: kt, aria: ka });
    record({ kind: '0070', project: info.project.name, text: kt, aria: ka });
    expect.soft(kt).toMatch(/No parent or guardian linked\. ?· ?Link/);
    expect.soft(kt).not.toMatch(/None linked/);
    expect.soft(await small(page, '[data-testid=header-guardian]')).toEqual([]);
    expect.soft(await sideways(page)).toBe(false);
    expect.soft(await axe(page, '0070-guardian', info.project.name)).toEqual([]);
    await kg.scrollIntoViewIfNeeded();
    await shot(page, '0070-guardian-none', info.project.name);
    expect(sent).toEqual([]);
  });

  test('BUG-0071 For the patient in हिन्दी: every Devanagari line on screen is inside lang="hi"', async ({ page }, info) => {
    const sent = await holdWrites(page);
    await go(page, `/patient/${L.uuid}/medicines`);
    await page.getByRole('button', { name: /For the patient/ }).first().click();
    const sheet = page.getByTestId('patient-instructions');
    await expect(sheet).toBeVisible();
    await page.waitForTimeout(2000);
    const controls = page.getByTestId('patient-print-controls');
    const enHi = await sheet.locator('[lang="hi"]').count();
    await controls.getByRole('radio', { name: 'हिन्दी' }).or(controls.getByRole('button', { name: 'हिन्दी' })).first().click();
    await page.waitForTimeout(900);
    const r = await sheet.evaluate((root) => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      const bad: Array<string> = [];
      let deva = 0;
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const t = n.textContent ?? '';
        if (!/[ऀ-ॿ]/.test(t)) continue;
        const el = n.parentElement;
        if (!el || el.offsetParent === null) continue;
        deva++;
        const lang = el.closest('[lang]')?.getAttribute('lang');
        if (lang !== 'hi') bad.push(`${lang}: ${t.trim().slice(0, 50)}`);
      }
      const hi = [...root.querySelectorAll('[lang="hi"]')].map((e) => (e as HTMLElement).innerText.trim().slice(0, 60));
      const intro = [...root.querySelectorAll('[lang="hi"]')].some((e) => /Hindi wording is a draft|Read it before you hand it over/.test((e as HTMLElement).innerText));
      return { deva, bad, hiCount: hi.length, hi: hi.slice(0, 12), draftInsideHi: intro };
    });
    const allergyHi = await sheet.locator('[lang="hi"]').filter({ hasText: /एलर्जी|Allerg/ }).count();
    note(`0071-${info.project.name}`, { enHi, ...r, allergyHi });
    record({ kind: '0071', project: info.project.name, enHi, allergyHi, ...r });
    expect.soft(enHi, 'English: no lang="hi"').toBe(0);
    expect.soft(r.hiCount, '>= 3 lang="hi" lines').toBeGreaterThanOrEqual(3);
    expect.soft(r.bad, 'every visible Devanagari text inside lang="hi"').toEqual([]);
    expect.soft(allergyHi, 'allergy line lang="hi"').toBeGreaterThan(0);
    expect.soft(r.draftInsideHi, 'clinician draft reminder not marked hi').toBe(false);
    await controls.getByRole('switch', { name: 'Large print' }).or(controls.getByLabel('Large print')).first().click();
    await page.waitForTimeout(500);
    expect.soft(await sideways(page)).toBe(false);
    expect.soft(await axe(page, '0071-rx-hi', info.project.name)).toEqual([]);
    await shot(page, '0071-rx-hindi-large', info.project.name);
    expect(sent).toEqual([]);
  });

  for (const p of [GIGI, KORY, TIM]) {
    test(`BUG-0072 Latest vitals ${p.name}: Temp ${p.temp}, SpO2 ${p.spo2 ?? 'Not recorded'}; one $lastn call`, async ({ page }, info) => {
      expect(p.name).toMatch(/\d/);
      const sent = await holdWrites(page);
      const obs: Array<string> = [];
      page.on('request', (r) => {
        if (/\/ws\/fhir2\/R4\/Observation/.test(r.url())) obs.push(decodeURIComponent(r.url().replace(/^.*\/ws\/fhir2\/R4\//, '')));
      });
      await go(page, `/patient/${p.uuid}/summary`);
      const tiles = page.getByTestId('vitals-tiles');
      await expect(tiles).toBeVisible({ timeout: 30_000 });
      await page.waitForTimeout(1500);
      const t = await tiles.evaluate((root) =>
        [...root.children].map((c) => ({
          aria: (c.getAttribute('aria-label') ?? c.querySelector('[aria-label]')?.getAttribute('aria-label') ?? '').slice(0, 160),
          text: (c as HTMLElement).innerText.replace(/\s+/g, ' ').trim(),
        })),
      );
      const find = (re: RegExp) => t.find((x) => re.test(x.text) || re.test(x.aria));
      const temp = find(/^Temp\b/);
      const spo2 = find(/^SpO/);
      const lastn = obs.filter((u) => u.includes('$lastn'));
      const vitalCodes = /5085AAAA|5087AAAA|5088AAAA|5092AAAA/;
      const searches100 = obs.filter((u) => !u.includes('$lastn') && vitalCodes.test(u) && /_count=100/.test(u));
      const row = { tiles: t, temp, spo2, lastn, searches100, obsCalls: obs.length };
      note(`0072-${p.name}-${info.project.name}`, row);
      record({ kind: '0072', project: info.project.name, patient: p.name, ...row });
      expect.soft(temp?.text ?? '', 'Temp tile shows its year').toContain(p.temp);
      expect.soft(`${temp?.text} ${temp?.aria}`, 'Temp: Older + age').toMatch(/Older/);
      expect.soft(`${temp?.text}`, 'Temp: age in words').toMatch(/years? ago|months? ago/);
      if (p.spo2) {
        expect.soft(spo2?.text ?? '', 'SpO2 tile shows its year').toContain(p.spo2);
        expect.soft(spo2?.text ?? '').toMatch(/Older/);
      } else {
        expect.soft(spo2?.text ?? '', 'SpO2: Not recorded').toMatch(/Not recorded/);
        expect.soft(spo2?.aria ?? '', 'SpO2 spoken: Not recorded').toMatch(/Not recorded/);
      }
      expect.soft(lastn.length, 'one $lastn call').toBe(1);
      expect.soft(lastn[0] ?? '', '$lastn shape').toMatch(/max=\d+.*_count=100|_count=100.*max=\d+/);
      expect.soft(searches100, 'no 100-reading vitals search on the summary').toEqual([]);
      await tiles.scrollIntoViewIfNeeded();
      expect.soft(await small(page, '[data-testid=vitals-tiles]')).toEqual([]);
      expect.soft(await sideways(page)).toBe(false);
      if (p === GIGI) expect.soft(await axe(page, '0072-vitals', info.project.name)).toEqual([]);
      await shot(page, `0072-vitals-${p.name.split(' ')[0]}`, info.project.name);
      expect(sent).toEqual([]);
    });
  }
});

// TASK-0049 after: request order (safety reads first) + allergies-on-screen time, Gigi summary, LAN + slow 3G
for (const profile of ['lan', 'slow3g'] as const) {
  test(`TASK-0049 after ${profile}: summary safety reads first; allergies on screen; vitals history first readings`, async ({ browser }, info) => {
    test.skip(info.project.name !== MAIN, 'one project');
    test.setTimeout(600_000);
    const { signIn } = await import('../fixtures');
    const out: Record<string, unknown> = { profile };
    for (const route of ['summary', 'vitals/history']) {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, serviceWorkers: 'block', baseURL: info.project.use.baseURL });
      await signIn(ctx, 'admin');
      const page = await ctx.newPage();
      await page.route('**/ws/**', (r) => {
        const read = r.request().method() === 'GET' || /\/session(\?|$)|appointments\/search|conceptreferences/.test(r.request().url());
        return read ? r.continue() : r.abort();
      });
      await page.goto(`${SPA_PATH}/today`);
      await page.locator('main').first().waitFor({ timeout: 60_000 });
      await page.waitForLoadState('networkidle').catch(() => undefined);
      if (profile === 'slow3g') {
        const cdp = await ctx.newCDPSession(page);
        await cdp.send('Network.enable');
        await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 2000, downloadThroughput: (400 * 1024) / 8, uploadThroughput: (400 * 1024) / 8 });
      }
      const calls: Array<{ url: string; start: number; end?: number }> = [];
      const byReq = new Map<object, { url: string; start: number; end?: number }>();
      let t0 = 0;
      page.on('request', (r) => {
        if (!r.url().includes('/ws/')) return;
        const c = { url: r.url().replace(/^.*\/ws\//, '').replace(GIGI.uuid, 'G'), start: Date.now() - t0 };
        byReq.set(r, c);
        calls.push(c);
      });
      const fin = (r: { url: () => string }) => {
        const c = byReq.get(r);
        if (c) c.end = Date.now() - t0;
      };
      page.on('requestfinished', fin);
      page.on('requestfailed', fin);
      await page.evaluate(() => document.querySelector('main')?.setAttribute('data-old', '1'));
      t0 = Date.now();
      await spaNav(page, `/patient/${GIGI.uuid}/${route}`);
      const limit = profile === 'slow3g' ? 240_000 : 60_000;
      if (route === 'summary') {
        await page.waitForFunction(() => {
          const s = document.querySelector('main:not([data-old]) section[aria-labelledby="amrs-safety-heading"]');
          return Boolean(s && !s.querySelector('[data-testid="section-skeleton"]') && (s as HTMLElement).innerText.trim().length > 0);
        }, null, { timeout: limit, polling: 50 });
        out.allergiesOnScreenMs = Date.now() - t0;
        await page.waitForFunction(() => {
          const v = document.querySelector('main:not([data-old]) #amrs-vitals, main:not([data-old]) [data-testid="vitals-tiles"]');
          return Boolean(document.querySelector('[data-testid="vitals-tiles"]') || (v && !v.querySelector('[data-testid="section-skeleton"]')));
        }, null, { timeout: limit, polling: 50 });
        out.vitalsTilesOnScreenMs = Date.now() - t0;
        await page.waitForTimeout(profile === 'slow3g' ? 20_000 : 3000);
        const first = calls.slice(0, 10).map((c) => `${c.start}-${c.end ?? '?'} ${c.url.slice(0, 90)}`);
        const allergy = calls.find((c) => /allergy\?|AllergyIntolerance/.test(c.url));
        out.summaryFirst10 = first;
        out.allergyResponseMs = allergy?.end;
        out.lastnCall = calls.filter((c) => c.url.includes('$lastn')).map((c) => `${c.start}-${c.end}`);
      } else {
        await page.waitForFunction(() => {
          const m = document.querySelector('main:not([data-old])');
          if (!m) return false;
          const busy = m.querySelector('[data-testid="section-skeleton"], [data-testid="skeleton-list"]');
          return !busy && /\d{2,3}\s*\/\s*\d{2,3}|bpm|°C|\d+ ?%/.test((m as HTMLElement).innerText);
        }, null, { timeout: limit, polling: 50 });
        out.vitalsHistoryFirstReadingsMs = Date.now() - t0;
        await page.waitForTimeout(profile === 'slow3g' ? 25_000 : 3000);
        out.vitalsHistoryCalls = calls.map((c) => `${c.start}-${c.end ?? '?'} ${c.url.slice(0, 80)}`);
        out.vitalsHistoryLoadingOlder = await page.getByText(/Loading older readings/).count();
        out.vitalsHistoryShowOlder = await page.getByRole('button', { name: 'Show older readings' }).count();
      }
      await ctx.close();
    }
    note(`t49-after-${profile}`, out);
    record({ kind: 't49-after', ...out });
  });
}
