/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * ui-tester, independent review of TASK-0044 Lane A #1-#10 (B10): per-screen error boundary + skeleton + chart prefetch
 * (offline / slow 3G), leave-guard (back chevron, Cancel, reload), offline banner wording, three allergy states on patient
 * papers, no internal codes on patient papers, how-to-take on the discharge summary, English / हिन्दी + Large print,
 * paediatric weight / mg/kg line + stale-weight warning, guardian line, "Show older notes".
 *
 * READ-ONLY: every REST/FHIR write is answered in the browser with a 500 and recorded, never sent (other ui-testers share
 * the server). Leave-guard checks type text but never save. Some states the data can't produce are made by answering a
 * GET in the browser (allergy status "No known allergies", a full notes page): marked MOCKED in the test title.
 * Functional checks on 390x844 light; looks (axe, 48 px, screenshots) on 390x844 light + dark and 360x800 light + dark;
 * 200 % text on 360x800 dark. Service workers are blocked so offline means offline (no SW cache of the module's chunks).
 * Synthetic patients only (Synthea / "Test Scenario-*").
 */
import * as fs from 'fs';
import * as path from 'path';
import { ARTIFACTS, AxeBuilder, expect, test, type Page } from '../fixtures';

const L = { uuid: '04719978-b3c0-4520-ace1-7976fb167e42', name: 'Shamika26 Nikolaus26' }; // F 63 y, longest history
const K = { uuid: 'c6f58bbd-cf47-4cc6-a47b-05e5c20c8d3a', name: 'Test Scenario-Child' }; // M 14 mo, weight 8 Oct
const C10 = { uuid: 'aebf64b8-5f89-44f4-bf5d-d8ff5d742d22', name: 'Abel832 Leonel449 Streich926' }; // M 10 y, Parent linked
const LONG = { uuid: 'fa48f468-eb4e-475a-80db-7678adc2e2c7', name: 'Gigi364 Wisozk929' }; // TASK-0047 long history (loading)
const MAIN = 'phone-390x844-light';
const ZOOM = 'phone-360x800-dark';
const SPA_PATH = '/openmrs/spa/agenticmrs';

test.use({ serviceWorkers: 'block' });

const note = (k: string, v: unknown) => console.log(`UT44 ${k} ${typeof v === 'string' ? v : JSON.stringify(v)}`);
const RESULTS = path.join(ARTIFACTS, 'ui-tester-t44.jsonl');
const record = (row: Record<string, unknown>) => {
  fs.mkdirSync(ARTIFACTS, { recursive: true });
  fs.appendFileSync(RESULTS, JSON.stringify({ at: new Date().toISOString(), ...row }) + '\n');
};
function synthetic(p: { name: string }) {
  expect(p.name, 'synthetic patients only').toMatch(/\d|^Test Scenario-/);
}
async function axe(page: Page, what: string, project: string) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  const bad = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  const ids = bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`);
  record({ kind: 'axe', what, project, serious: ids });
  if (ids.length) note(`axe-${what}`, ids);
  return bad.map((v) => v.id);
}
async function shot(page: Page, name: string) {
  const file = path.join(ARTIFACTS, 'screens', 'ut44', `${name}.png`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await page.screenshot({ path: file });
  return file;
}
async function settle(page: Page, ms = 900) {
  await page.locator('main').first().waitFor();
  await page.waitForLoadState('networkidle').catch(() => undefined);
  await page.waitForTimeout(ms);
}
async function doubleText(page: Page) {
  await page.evaluate(() => {
    const els = [...document.querySelectorAll<HTMLElement>('body *')];
    const sizes = els.map((e) => parseFloat(getComputedStyle(e).fontSize));
    els.forEach((e, i) => e.style.setProperty('font-size', `${sizes[i] * 2}px`, 'important'));
  });
  await page.waitForTimeout(700);
}
const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
/** Visible interactive elements inside `sel` lower than 48 px (name + height). */
const small = (page: Page, sel: string) =>
  page.evaluate((s) => {
    const out: Array<string> = [];
    document.querySelectorAll<HTMLElement>(s).forEach((root) =>
      root.querySelectorAll<HTMLElement>('button, a[href], input[type=checkbox], [role=radio], [role=switch], textarea').forEach((e) => {
        const r = e.getBoundingClientRect();
        if (!r.width || !e.offsetParent) return;
        if (e.tagName === 'INPUT' && e.closest('label') && e.closest('label')!.getBoundingClientRect().height >= 47.5) return;
        // ADR 0008: compact controls (segmented 40 px, chips 36 px) get a 48 px hit area from an absolute ::after
        const after = getComputedStyle(e, '::after');
        const hit = after.position === 'absolute' && after.content !== 'none' ? parseFloat(after.height) || 0 : 0;
        if (Math.max(r.height, hit) < 47.5) out.push(`${e.tagName} "${(e.getAttribute('aria-label') ?? e.textContent ?? '').trim().slice(0, 40)}" h=${Math.round(r.height)}`);
      }),
    );
    return out;
  }, sel);

type Sent = { method: string; url: string };
/** Answers every REST/FHIR write in the browser with a 500 and records it; nothing reaches the server. */
async function holdWrites(page: Page): Promise<Array<Sent>> {
  const sent: Array<Sent> = [];
  await page.route(/\/ws\/(rest|fhir2)\//, async (route) => {
    const r = route.request();
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(r.method()) || /\/session(\?|$)|\/appointments\/search|\/conceptreferences/.test(r.url())) return route.fallback();
    sent.push({ method: r.method(), url: r.url().replace(/^.*\/ws\//, '/ws/') });
    return route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":{"message":"e2e: not sent"}}' });
  });
  return sent;
}
/** window.print() counted, never opens a dialog; navigator.share captured (share text). */
async function stubPrintShare(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { print: () => void; top: { __prints?: number }; __shared?: Array<string> };
    w.print = () => {
      try {
        w.top.__prints = (w.top.__prints ?? 0) + 1;
      } catch {
        /* cross-origin */
      }
    };
    (window as unknown as { __shared: Array<string> }).__shared = [];
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: async (d: { text?: string; title?: string }) => {
        (window as unknown as { __shared: Array<string> }).__shared.push(`${d.title ?? ''}\n${d.text ?? ''}`);
      },
    });
  });
}
const shared = (page: Page) => page.evaluate(() => (window as unknown as { __shared?: Array<string> }).__shared ?? []);
/** The print document (iframe) matching `re`: text, <html lang>, body font size. */
async function printDoc(page: Page, re: RegExp) {
  for (const f of page.frames()) {
    const d = await f
      .evaluate(() => ({
        text: document.body?.innerText ?? '',
        html: document.documentElement.outerHTML,
        lang: document.documentElement.lang,
        font: document.body ? getComputedStyle(document.body).fontSize : '',
      }))
      .catch(() => null);
    if (d && f !== page.mainFrame() && re.test(d.text)) return d;
  }
  return { text: '', html: '', lang: '', font: '' };
}
const go = async (page: Page, p: string) => {
  await page.goto(`spa/agenticmrs${p}`);
  await settle(page);
};
/** In-app navigation (works offline: no document load), the way a tap on a link moves. */
const spaNav = (page: Page, p: string) =>
  page.evaluate((u) => {
    window.history.pushState({}, '', u);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, `${SPA_PATH}${p}`);
/** Text a patient reads must never carry these (internal codes / words). */
const leaks = (t: string) => [...t.matchAll(new RegExp(INTERNAL.source, 'g'))].map((m) => t.slice(Math.max(0, (m.index ?? 0) - 50), (m.index ?? 0) + m[0].length + 15).replace(/\s+/g, ' '));
const INTERNAL = /\bOther\b(?=[,.\n])|\((disorder|finding|procedure|situation|morphologic abnormality)\)|kg\/m2\b|\burgent\b|very high, urgent|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-|AAAAAAAAAAAA|\bnull\b|\bundefined\b|NaN/;

// =================================================================================================================
test.describe('ui-tester TASK-0044 Lane A #1-#10 @uitester @t44', () => {
  test('#1a offline: a screen whose code never loaded shows the plain boundary inside the app; Try again works once online', async ({ page, context }, info) => {
    test.skip(info.project.name !== MAIN, 'functional: one project');
    synthetic(L);
    const sent = await holdWrites(page);
    await go(page, `/patient/${L.uuid}/summary`);
    await page.waitForTimeout(6000); // idle-time prefetch of the 10 chart screens
    await context.setOffline(true);
    await spaNav(page, `/patient/${L.uuid}/programs`); // Programs is not in the prefetch list
    const err = page.getByTestId('screen-error');
    await expect(err).toBeVisible({ timeout: 20_000 });
    const text = await page.locator('body').innerText();
    note('boundary', (await err.innerText()).replace(/\s+/g, ' '));
    await expect(err).toContainText("This screen isn't on this phone yet. Connect to the internet, then tap Try again.");
    expect(text, 'no chunk names, no URLs, no generic crash').not.toMatch(/chunk|https?:\/\/|\.css|\.js\b|An error has occurred/i);
    await expect(err.getByRole('button', { name: 'Try again' })).toBeVisible();
    await expect(err.getByRole('button', { name: 'Back' })).toBeVisible();
    expect(await small(page, '[data-testid=screen-error]'), 'boundary buttons >= 48 px').toEqual([]);
    // inside the app shell? (app bar / tab bar still there)
    const shell = {
      appBar: await page.locator('header h1').count(),
      tabs: await page.getByRole('navigation').count(),
    };
    note('boundary-shell', shell);
    record({ kind: 'boundary-shell', ...shell });
    expect.soft(shell.tabs, 'BUG-0069: boundary shown inside the app shell (navigation still there)').toBeGreaterThan(0);
    expect.soft(await axe(page, 'boundary', info.project.name)).toEqual([]);
    await shot(page, '01-boundary-offline-390-light');
    // other screens keep working (prefetched chart screen)
    await spaNav(page, `/patient/${L.uuid}/notes`);
    await expect(page.getByTestId('screen-error')).toBeHidden({ timeout: 10_000 });
    await expect(page.locator('main h1, header h1').first()).toBeVisible();
    note('notes-offline-after-boundary', (await page.locator('main').first().innerText()).replace(/\s+/g, ' ').slice(0, 200));
    // Try again still offline: stays on the boundary, no loop
    await spaNav(page, `/patient/${L.uuid}/programs`);
    await expect(err).toBeVisible({ timeout: 20_000 });
    let reqs = 0;
    page.on('request', () => (reqs += 1));
    await page.waitForTimeout(3000);
    note('requests-while-on-boundary-3s', reqs);
    expect(reqs, 'no automatic retry loop offline').toBeLessThan(5);
    await err.getByRole('button', { name: 'Try again' }).click();
    await expect(err).toBeVisible({ timeout: 15_000 });
    // back online: Try again loads the screen
    await context.setOffline(false);
    await err.getByRole('button', { name: 'Try again' }).click();
    await expect(err).toBeHidden({ timeout: 20_000 });
    await expect(page.locator('body')).toContainText(/Programs|programme|Enrol/i, { timeout: 20_000 });
    expect(sent).toEqual([]);
  });

  test('#1b chart screens prefetched: summary opened online, line drops, Notes / Results / Visits / Vitals / New order still open', async ({ page, context }, info) => {
    test.skip(info.project.name !== MAIN, 'functional: one project');
    const sent = await holdWrites(page);
    const chunks: Array<string> = [];
    page.on('request', (r) => /\.(js|css)(\?|$)/.test(r.url()) && chunks.push(r.url().replace(/^.*\//, '')));
    await go(page, `/patient/${L.uuid}/summary`);
    const before = chunks.length;
    await page.waitForTimeout(7000);
    note('chunks-fetched-after-summary-idle', chunks.length - before);
    await context.setOffline(true);
    const out: Record<string, string> = {};
    for (const p of ['notes', 'results', 'visits', 'vitals', 'orders', 'medicines', 'immunizations', 'notes/new', 'orders/new', 'vitals/history']) {
      await spaNav(page, `/patient/${L.uuid}/${p}`);
      await page.waitForTimeout(1500);
      const errVisible = await page.getByTestId('screen-error').isVisible().catch(() => false);
      out[p] = errVisible ? 'BOUNDARY' : ((await page.locator('header h1').first().innerText().catch(() => '?')) || '?');
    }
    note('offline-chart-screens', out);
    record({ kind: 'prefetch', out });
    for (const [p, v] of Object.entries(out)) expect.soft(v, `${p} opens offline after prefetch`).not.toBe('BOUNDARY');
    await context.setOffline(false);
    expect(sent).toEqual([]);
  });

  test('#1c slow 3G: a screen whose code is still loading shows the skeleton + "Loading…", then the slow line (no blank page)', async ({ page, context }, info) => {
    test.skip(info.project.name !== MAIN, 'functional: one project');
    await holdWrites(page);
    await go(page, `/patient/${L.uuid}/summary`);
    // slow 3G profile (CDP), plus every JS/CSS chunk held 7 s so the lazy screen is reliably still loading
    const cdp = await context.newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 400, downloadThroughput: (400 * 1024) / 8, uploadThroughput: (400 * 1024) / 8 });
    await page.route(/\.(js|css)(\?|$)/, async (route) => {
      await new Promise((r) => setTimeout(r, 7000));
      await route.fallback();
    });
    await spaNav(page, `/patient/${L.uuid}/records`);
    const loading = page.getByTestId('screen-loading');
    await expect(loading).toBeVisible({ timeout: 3000 });
    await expect(loading.getByLabel('Loading…').or(loading.getByText('Loading…')).first()).toBeAttached();
    await shot(page, '02-screen-loading-skeleton-390-light');
    await expect(loading.getByText('Still loading. The connection is slow.')).toBeVisible({ timeout: 8000 });
    await shot(page, '03-screen-loading-slow-390-light');
    expect.soft(await axe(page, 'screen-loading', info.project.name)).toEqual([]);
    await expect(loading).toBeHidden({ timeout: 45_000 });
    await page.unroute(/\.(js|css)(\?|$)/);
    // cold open of a chart on the slow line (B8 is out of scope: record the time only)
    const t0 = Date.now();
    await page.goto(`spa/agenticmrs/patient/${C10.uuid}/summary`);
    await page.locator('main').first().waitFor({ timeout: 60_000 });
    note('cold-summary-3g-ms', Date.now() - t0);
    record({ kind: 'slow3g', coldSummaryMs: Date.now() - t0 });
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  });

  test('#2 leave-guard: back chevron + Cancel ask "Discard …?" (Keep editing default), reload asks; nothing typed leaves at once (no save)', async ({ page }, info) => {
    test.skip(info.project.name !== MAIN, 'functional: one project');
    const sent = await holdWrites(page);
    const rows: Array<Record<string, unknown>> = [];
    const dialogs: Array<string> = [];
    let acceptLeave = false;
    page.on('dialog', (d) => {
      dialogs.push(d.type());
      void (acceptLeave ? d.accept() : d.dismiss());
    });
    const cases = [
      {
        name: 'note',
        path: `/patient/${L.uuid}/notes/new`,
        back: 'Back to notes',
        sheet: 'Discard this note?',
        type: async () => page.getByLabel('Subjective', { exact: true }).fill('e2e leave-guard text, never saved'),
        check: async () => expect(page.getByLabel('Subjective', { exact: true })).toHaveValue('e2e leave-guard text, never saved'),
        left: /\/notes$/,
      },
      {
        name: 'vitals',
        path: `/patient/${L.uuid}/vitals`,
        back: 'Back to summary',
        sheet: 'Discard these vitals?',
        type: async () => page.getByLabel(/^Pulse/).fill('72'),
        check: async () => expect(page.getByLabel(/^Pulse/)).toHaveValue('72'),
        left: /\/summary$/,
      },
    ];
    for (const c of cases) {
      // nothing typed: back leaves at once
      await go(page, c.path);
      const sv = page.getByRole('dialog', { name: /Start a visit/ });
      if (await sv.isVisible().catch(() => false)) await sv.getByRole('button', { name: 'Cancel' }).click();
      await page.getByRole('button', { name: c.back }).click();
      await expect(page, `${c.name}: nothing typed -> back leaves, 0 extra taps`).toHaveURL(c.left, { timeout: 10_000 });
      // typed: back chevron asks
      await go(page, c.path);
      if (await sv.isVisible().catch(() => false)) await sv.getByRole('button', { name: 'Cancel' }).click();
      await c.type();
      await page.getByRole('button', { name: c.back }).click();
      const dlg = page.getByRole('dialog', { name: c.sheet });
      await expect(dlg, `${c.name}: back chevron asks`).toBeVisible();
      await page.waitForTimeout(400);
      const focused = await page.evaluate(() => {
        const a = document.activeElement as HTMLElement | null;
        return { tag: a?.tagName, name: (a?.getAttribute('aria-label') ?? a?.textContent ?? '').trim().slice(0, 40), inDialog: Boolean(a?.closest('[role=dialog]')) };
      });
      rows.push({ case: c.name, focusedOnOpen: focused });
      expect.soft(await small(page, '[role=dialog]'), `${c.name}: discard sheet buttons >= 48 px`).toEqual([]);
      if (c.name === 'note') {
        expect.soft(await axe(page, 'discard-note', info.project.name)).toEqual([]);
        await shot(page, '04-discard-note-sheet-390-light');
      }
      await dlg.getByRole('button', { name: 'Keep editing' }).click();
      await expect(dlg).toBeHidden();
      await c.check();
      // Cancel asks too
      const cancel = page.locator('main').getByRole('button', { name: 'Cancel', exact: true }).last();
      if (await cancel.isVisible().catch(() => false)) {
        await cancel.click();
        await expect(dlg, `${c.name}: Cancel asks`).toBeVisible();
        await dlg.getByRole('button', { name: 'Keep editing' }).click();
      }
      // reload asks (beforeunload): dismissed -> still here with the text
      const n0 = dialogs.length;
      await page.reload({ timeout: 4000 }).catch(() => undefined);
      await page.waitForTimeout(500);
      rows.push({ case: c.name, reloadDialog: dialogs.slice(n0) });
      expect.soft(dialogs.slice(n0), `${c.name}: reload asks (beforeunload)`).toContain('beforeunload');
      await c.check().catch(() => rows.push({ case: c.name, textAfterReloadDismiss: 'lost' }));
      // system back (Android back gesture / browser back) from an in-app visit: observed (acceptance names the chevron)
      acceptLeave = true;
      await go(page, `/patient/${L.uuid}/summary`);
      acceptLeave = false;
      await spaNav(page, c.path);
      await page.waitForTimeout(1500);
      if (await sv.isVisible().catch(() => false)) await sv.getByRole('button', { name: 'Cancel' }).click();
      await c.type();
      await page.goBack({ timeout: 4000 }).catch(() => undefined);
      await page.waitForTimeout(1000);
      const askSheet = await page.getByRole('dialog', { name: c.sheet }).isVisible().catch(() => false);
      const stillHere = await c.check().then(() => true).catch(() => false);
      rows.push({ case: c.name, systemBack: { asks: askSheet, textKept: stillHere, url: page.url().replace(/^.*agenticmrs/, '').replace(L.uuid, 'L') } });
      if (!stillHere) await shot(page, `17-system-back-${c.name}-lost-390-light`);
      expect.soft(stillHere || askSheet, `BUG-0068: ${c.name}: system back keeps the typed text or asks`).toBe(true);
      // discard for real (leaving this page now is fine: nothing was saved)
      acceptLeave = true;
      await go(page, c.path);
      acceptLeave = false;
      if (await sv.isVisible().catch(() => false)) await sv.getByRole('button', { name: 'Cancel' }).click();
      await c.type();
      await page.getByRole('button', { name: c.back }).click();
      await page.getByRole('dialog', { name: c.sheet }).getByRole('button', { name: 'Discard', exact: true }).click();
      await expect(page).toHaveURL(c.left);
      // after Discard: no beforeunload left behind
      const n1 = dialogs.length;
      await page.reload({ timeout: 8000 }).catch(() => undefined);
      expect.soft(dialogs.slice(n1), `${c.name}: no prompt once discarded`).toEqual([]);
    }
    note('leave-guard', rows);
    record({ kind: 'leave-guard', rows });
    expect(sent, 'nothing saved').toEqual([]);
  });

  test('#2 leave-guard on New order: a drug chosen + dose typed -> back asks "Discard this order?"; reload asks (no save)', async ({ page }, info) => {
    test.skip(info.project.name !== MAIN, 'functional: one project');
    const sent = await holdWrites(page);
    const dialogs: Array<string> = [];
    page.on('dialog', (d) => {
      dialogs.push(d.type());
      void d.dismiss();
    });
    await go(page, `/patient/${C10.uuid}/orders/new`);
    await page.getByRole('button', { name: 'Back to orders' }).click();
    await expect(page, 'nothing chosen -> leaves at once').toHaveURL(/\/orders$/);
    await go(page, `/patient/${C10.uuid}/orders/new`);
    await page.getByRole('radiogroup', { name: 'What to order' }).getByRole('radio', { name: 'Meds' }).click();
    await page.getByLabel('Search medicines').fill('paracetamol');
    const list = page.getByRole('radiogroup', { name: 'Matching medicines' });
    await expect(list.getByRole('radio').first()).toBeVisible({ timeout: 20_000 });
    await list.getByRole('radio').filter({ hasText: /Paracetamol 500/ }).first().click();
    await page.getByLabel('Dose', { exact: true }).fill('250');
    await page.getByRole('button', { name: 'Back to orders' }).click();
    const dlg = page.getByRole('dialog', { name: 'Discard this order?' });
    await expect(dlg).toBeVisible();
    await dlg.getByRole('button', { name: 'Keep editing' }).click();
    await expect(page.getByLabel('Dose', { exact: true })).toHaveValue('250');
    await page.reload({ timeout: 4000 }).catch(() => undefined);
    await page.waitForTimeout(500);
    note('order-reload-dialogs', dialogs);
    expect.soft(dialogs).toContain('beforeunload');
    expect(sent).toEqual([]);
  });

  test('#3 offline banner: no sync promise; an unloaded section says why; summary "saved at" banner unchanged', async ({ page, context }, info) => {
    test.skip(info.project.name !== MAIN, 'functional: one project');
    const sent = await holdWrites(page);
    await go(page, `/patient/${L.uuid}/summary`);
    await page.waitForTimeout(5000);
    await context.setOffline(true);
    await page.waitForTimeout(1500);
    const sumText = await page.locator('body').innerText();
    note('summary-offline-banner', sumText.match(/Offline[^\n]*/g));
    expect(sumText).not.toMatch(/We'll sync|will sync|sync when/i);
    await shot(page, '05-offline-summary-390-light');
    const seen: Record<string, Array<string>> = {};
    for (const p of ['visits', 'results', 'notes', 'immunizations', 'orders']) {
      await spaNav(page, `/patient/${L.uuid}/${p}`);
      await page.waitForTimeout(2500);
      const t = await page.locator('body').innerText();
      seen[p] = [...(t.match(/Offline[^\n]*/g) ?? []), ...(t.match(/Not loaded before[^\n]*|didn't load[^\n]*/g) ?? [])];
      expect.soft(t, `${p}: no sync promise`).not.toMatch(/We'll sync|will sync|sync when/i);
      if (p === 'results') await shot(page, '06-offline-results-390-light');
    }
    note('offline-screens', seen);
    record({ kind: 'offline-banner', seen });
    const all = Object.values(seen).flat().join('\n');
    expect(all, 'default offline banner wording').toContain("Offline. You can read what's already on screen. Saving needs a connection.");
    expect.soft(all, 'offline section errors never say plain "didn\'t load. Try again."').not.toMatch(/didn't load\. Try again/);
    expect.soft(await axe(page, 'offline-banner', info.project.name)).toEqual([]);
    await context.setOffline(false);
    expect(sent).toEqual([]);
  });

  test('#3 offline section error wording: a section whose read failed while offline', async ({ page, context }, info) => {
    test.skip(info.project.name !== MAIN, 'functional: one project');
    await holdWrites(page);
    // results never loaded: open the results screen with its reads held, then drop the line
    await go(page, `/patient/${C10.uuid}/summary`);
    await page.waitForTimeout(5000);
    await context.setOffline(true);
    await spaNav(page, `/patient/${C10.uuid}/results`);
    await page.waitForTimeout(6000);
    const t = await page.locator('main').first().innerText();
    note('results-offline', t.replace(/\s+/g, ' ').slice(0, 500));
    const hasWhy = /Not loaded before the connection dropped\. It loads again when you're back online\./.test(t);
    record({ kind: 'offline-section-error', hasWhy });
    expect.soft(hasWhy, 'offline section error says why').toBe(true);
    if (hasWhy) await expect(page.locator('main').getByRole('button', { name: 'Try again' }).first(), 'Try again stays').toBeVisible();
    await shot(page, '07-offline-section-error-390-light');
    await context.setOffline(false);
  });

  test('#4 #5 #7 "For the patient" (L, allergies not checked): plain names, three-state allergy line, हिन्दी + Large print; print + share', async ({ page }, info) => {
    test.skip(info.project.name !== MAIN, 'functional: one project');
    synthetic(L);
    const sent = await holdWrites(page);
    await stubPrintShare(page);
    await go(page, `/patient/${L.uuid}/medicines`);
    await page.getByRole('button', { name: /For the patient/ }).first().click();
    const sheet = page.getByTestId('patient-instructions');
    await expect(sheet).toBeVisible();
    await page.waitForTimeout(2500);
    const en = await sheet.innerText();
    note('rx-en', en.replace(/\s+/g, ' ').slice(0, 900));
    expect(en).toContain('Allergies: not checked yet. Tell the doctor or pharmacist about any allergy.');
    expect(en).not.toMatch(/No allergies recorded|No known allergies/);
    expect.soft(leaks(en), 'no internal codes').toEqual([]);
    const controls = page.getByTestId('patient-print-controls');
    await expect(controls).toBeVisible();
    expect(await small(page, '[data-testid=patient-print-controls]'), 'language + large print >= 48 px').toEqual([]);
    await page.getByRole('button', { name: 'Print or save PDF' }).click();
    await page.waitForTimeout(1500);
    let doc = await printDoc(page, /Your medicines/);
    note('rx-print-en', { lang: doc.lang, font: doc.font, text: doc.text.replace(/\s+/g, ' ').slice(0, 600) });
    expect(doc.text).toMatch(/Allergies: not checked yet/);
    expect(doc.lang).toBe('en');
    expect.soft(leaks(doc.text)).toEqual([]);
    await page.getByRole('button', { name: 'Share', exact: true }).click();
    await page.waitForTimeout(800);
    const sh = await shared(page);
    note('rx-share-en', (sh[sh.length - 1] ?? '').slice(0, 500));
    expect(sh.join('\n')).toMatch(/Allergies: not checked yet/);
    // हिन्दी
    await controls.getByRole('radio', { name: 'हिन्दी' }).or(controls.getByRole('button', { name: 'हिन्दी' })).first().click();
    await page.waitForTimeout(800);
    const hi = await sheet.innerText();
    note('rx-hi', hi.replace(/\s+/g, ' ').slice(0, 900));
    expect(hi).toMatch(/[ऀ-ॿ]{3,}/);
    await expect(controls.getByText('Hindi wording is a draft. Read it before you hand it over.')).toBeVisible();
    expect.soft(hi, 'drug names stay in Latin capitals').toMatch(/FUROSEMIDE|LASIX/);
    expect.soft(await sheet.locator('[lang="hi"]').count(), 'BUG-0071: patient lines carry lang="hi"').toBeGreaterThan(0);
    // Large print
    await controls.getByRole('switch', { name: 'Large print' }).or(controls.getByLabel('Large print')).first().click();
    await page.waitForTimeout(500);
    await shot(page, '08-rx-hindi-large-390-light');
    expect.soft(await axe(page, 'rx-hindi-large', info.project.name)).toEqual([]);
    await page.getByRole('button', { name: 'Print or save PDF' }).click();
    await page.waitForTimeout(1500);
    doc = await printDoc(page, /[ऀ-ॿ]{3,}/);
    note('rx-print-hi', { lang: doc.lang, font: doc.font, text: doc.text.replace(/\s+/g, ' ').slice(0, 600) });
    expect(doc.lang, '<html lang="hi">').toBe('hi');
    expect(doc.text, 'draft reminder never printed').not.toMatch(/Hindi wording is a draft/);
    expect.soft(doc.html, 'Devanagari font stack').toMatch(/Devanagari|Mangal|Lohit|Kohinoor/i);
    expect.soft(parseFloat(doc.font), 'Large print body 20 px').toBeGreaterThanOrEqual(19.5);
    expect.soft(doc.text).not.toMatch(/No allergies recorded/);
    record({ kind: 'rx', en: en.slice(0, 300), hi: hi.slice(0, 300), lang: doc.lang, font: doc.font });
    expect(sent).toEqual([]);
  });

  test('#4 MOCKED allergy status "No known allergies" (L): Rx + visit summary say "No known allergies"; C10 bee sting -> the list', async ({ page }, info) => {
    test.skip(info.project.name !== MAIN, 'functional: one project');
    const sent = await holdWrites(page);
    await stubPrintShare(page);
    // the dev server can't set allergyStatus (REST read-only, see allergies.resource.ts); answer the status read in the browser
    await page.route(new RegExp(`/ws/rest/v1/patient/${L.uuid}\\?v=custom:\\(uuid,allergyStatus\\)`), (r) =>
      r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ uuid: L.uuid, allergyStatus: 'No known allergies' }) }),
    );
    await go(page, `/patient/${L.uuid}/medicines`);
    await page.getByRole('button', { name: /For the patient/ }).first().click();
    const sheet = page.getByTestId('patient-instructions');
    await expect(sheet).toContainText('No known allergies', { timeout: 15_000 });
    expect(await sheet.innerText()).not.toMatch(/not checked yet/);
    await page.getByRole('button', { name: 'Print or save PDF' }).click();
    await page.waitForTimeout(1500);
    const doc = await printDoc(page, /Your medicines/);
    expect(doc.text).toMatch(/No known allergies/);
    await page.keyboard.press('Escape');
    await go(page, `/patient/${L.uuid}/summary?open=visit-summary`);
    const vs = page.getByTestId('visit-summary');
    await expect(vs.getByTestId('vs-allergy-line')).toHaveText(/No known allergies/, { timeout: 20_000 });
    // C10: recorded allergy -> the list
    await page.unroute(new RegExp(`/ws/rest/v1/patient/${L.uuid}`));
    await go(page, `/patient/${C10.uuid}/summary?open=visit-summary`);
    const line = page.getByTestId('visit-summary').getByTestId('vs-allergy-line');
    await expect(line).toBeVisible({ timeout: 20_000 });
    const c10 = await line.innerText();
    note('c10-allergy-line', c10);
    record({ kind: 'allergy-states', c10 });
    expect(c10).toMatch(/^Allergies: .*(bee|sting|venom|insect)/i);
    expect(sent).toEqual([]);
  });

  test('#5 #7 visit summary (L, 7 Dec): no "Other", no "(disorder)", BMI never urgent, kg/m²; Hindi + Large print print doc', async ({ page }, info) => {
    test.skip(info.project.name !== MAIN, 'functional: one project');
    const sent = await holdWrites(page);
    await stubPrintShare(page);
    await go(page, `/patient/${L.uuid}/visits`);
    const btns = page.getByRole('button', { name: 'Visit summary' });
    await expect(btns.first()).toBeVisible({ timeout: 20_000 });
    const vs = page.getByTestId('visit-summary');
    // the audit's visit: 7 Dec 2026 (free-text "Other" order, Lasix, BMI 30.9)
    let found = false;
    for (let i = 0; i < Math.min(5, await btns.count()) && !found; i++) {
      await btns.nth(i).click();
      await expect(vs).toContainText(/came to|stayed with us/, { timeout: 20_000 });
      await page.waitForTimeout(1200);
      found = /on 7 Dec 2026/.test(await vs.innerText());
      if (!found) {
        await page.getByRole('dialog').getByRole('button', { name: /^Close/ }).first().click();
        await expect(vs).toBeHidden();
      }
    }
    note('vs-7dec-found', found);
    expect.soft(found, "the audit's 7 Dec visit").toBe(true);
    const t = await vs.innerText();
    note('vs-L', t.replace(/\s+/g, ' ').slice(0, 1200));
    const patientPart = t.split(/For the next doctor or nurse/)[0];
    note('vs-L-leaks-whole-sheet', leaks(t));
    expect.soft(leaks(patientPart), 'no internal words').toEqual([]);
    expect.soft(t).not.toMatch(/Tests we asked for: Other/);
    if (/Body mass index|BMI/.test(t)) {
      expect.soft(t, 'BMI unit').toMatch(/kg\/m²/);
      expect.soft(t, 'BMI never urgent').not.toMatch(/Body mass index[^\n]*(urgent|critical)/i);
    }
    if (/Lasix|FUROSEMIDE|Furosemide/i.test(t)) expect.soft(t, 'generic name first').toMatch(/Furosemide|FUROSEMIDE/);
    expect(t).toMatch(/You came to|Your child came to/);
    await page.getByRole('button', { name: 'Print or save PDF' }).click();
    await page.waitForTimeout(1500);
    let doc = await printDoc(page, /Visit summary/);
    note('vs-print-en', doc.text.replace(/\s+/g, ' ').slice(0, 900));
    expect.soft(leaks(doc.text.split(/For the next doctor or nurse/)[0]), 'print, patient part: no internal words').toEqual([]);
    note('vs-print-leaks-whole', leaks(doc.text));
    expect.soft(doc.text, 'print: BMI never urgent').not.toMatch(/Body mass index[^\n]*(urgent|critical)/i);
    expect.soft(doc.text).toMatch(/Allergies: not checked yet/);
    const controls = page.getByTestId('patient-print-controls');
    await controls.getByRole('radio', { name: 'हिन्दी' }).or(controls.getByRole('button', { name: 'हिन्दी' })).first().click();
    await controls.getByRole('switch', { name: 'Large print' }).or(controls.getByLabel('Large print')).first().click();
    await page.waitForTimeout(800);
    const hi = await vs.innerText();
    note('vs-hi', hi.replace(/\s+/g, ' ').slice(0, 900));
    expect(hi).toMatch(/[ऀ-ॿ]{3,}/);
    await shot(page, '09-visit-summary-hindi-large-390-light');
    expect.soft(await axe(page, 'visit-summary-hi', info.project.name)).toEqual([]);
    expect(await small(page, '[data-testid=patient-print-controls]')).toEqual([]);
    await page.getByRole('button', { name: 'Print or save PDF' }).click();
    await page.waitForTimeout(1500);
    doc = await printDoc(page, /[ऀ-ॿ]{3,}/);
    note('vs-print-hi', { lang: doc.lang, font: doc.font, text: doc.text.replace(/\s+/g, ' ').slice(0, 700) });
    expect(doc.lang).toBe('hi');
    expect(doc.text).not.toMatch(/Hindi wording is a draft/);
    expect.soft(parseFloat(doc.font)).toBeGreaterThanOrEqual(19.5);
    await page.getByRole('button', { name: 'Share', exact: true }).click();
    await page.waitForTimeout(800);
    const sh = (await shared(page)).join('\n');
    note('vs-share-hi', sh.slice(0, 600));
    expect.soft(leaks(sh)).toEqual([]);
    record({ kind: 'visit-summary-L', en: t.slice(0, 600), hiLang: doc.lang, font: doc.font });
    expect(sent).toEqual([]);
  });

  test('#6 discharge summary (L, open visit, Lasix): each home medicine with its plain instruction; screen + print + share; no write', async ({ page }, info) => {
    test.skip(info.project.name !== MAIN, 'functional: one project');
    const sent = await holdWrites(page);
    await stubPrintShare(page);
    await go(page, `/patient/${L.uuid}/summary?open=discharge-summary`);
    const sum = page.getByRole('dialog', { name: /Discharge summary/ });
    await expect(sum).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(3000);
    const t = await sum.innerText();
    note('discharge-L', t.replace(/\s+/g, ' ').slice(0, 1200));
    expect(t).toMatch(/Medicines to take at home/);
    expect(t, 'one plain instruction per home medicine').toMatch(/FUROSEMIDE: Take [^\n]+\./);
    expect.soft(t).not.toMatch(/Medicines to take at home: [A-Za-z]/);
    await page.getByRole('button', { name: 'Print or save PDF' }).click();
    await page.waitForTimeout(1500);
    const doc = await printDoc(page, /Discharge summary|Medicines to take at home/);
    note('discharge-print', doc.text.replace(/\s+/g, ' ').slice(0, 800));
    expect(doc.text).toMatch(/FUROSEMIDE: Take /);
    await sum.getByRole('button', { name: 'Share', exact: true }).click();
    await page.waitForTimeout(800);
    const sh = (await shared(page)).join('\n');
    expect(sh).toMatch(/FUROSEMIDE: Take /);
    await shot(page, '10-discharge-howto-390-light');
    expect.soft(await axe(page, 'discharge', info.project.name)).toEqual([]);
    // Hindi: instruction composed in Hindi, name stays Latin capitals
    const controls = sum.getByTestId('patient-print-controls');
    await controls.getByRole('radio', { name: 'हिन्दी' }).or(controls.getByRole('button', { name: 'हिन्दी' })).first().click();
    await page.waitForTimeout(1500);
    const hi = await sum.innerText();
    note('discharge-hi', hi.replace(/\s+/g, ' ').slice(0, 900));
    expect.soft(hi).toMatch(/FUROSEMIDE: [^\n]*[ऀ-ॿ]/);
    expect(sent, 'opening + printing the discharge summary writes nothing').toEqual([]);
  });

  test('#8 paediatric weight line: C10 (29.8 kg, recent) "= x mg/kg per dose"; K (8 Oct) stale warning; adult L nothing', async ({ page }, info) => {
    test.skip(info.project.name !== MAIN, 'functional: one project');
    const sent = await holdWrites(page);
    const pick = async (uuid: string, drug: RegExp, q: string) => {
      await go(page, `/patient/${uuid}/orders/new`);
      const sv = page.getByRole('dialog', { name: /Start a visit/ });
      if (await sv.isVisible().catch(() => false)) {
        note('start-visit-dialog', uuid);
        await sv.getByRole('button', { name: /Cancel|Not now|Order without/ }).first().click();
        await page.waitForTimeout(500);
        note('after-start-visit-cancel', page.url().replace(/^.*agenticmrs/, ''));
        if (!/orders\/new/.test(page.url())) return false;
      }
      await page.getByRole('radiogroup', { name: 'What to order' }).getByRole('radio', { name: 'Meds' }).click();
      await page.getByLabel('Search medicines').fill(q);
      const list = page.getByRole('radiogroup', { name: 'Matching medicines' });
      await expect(list.getByRole('radio').first()).toBeVisible({ timeout: 20_000 });
      await list.getByRole('radio').filter({ hasText: drug }).first().click();
      return true;
    };
    await pick(C10.uuid, /Paracetamol 500/, 'paracetamol');
    const w = page.getByTestId('paeds-weight');
    await expect(w).toBeVisible({ timeout: 15_000 });
    await expect(w).toContainText(/Weight 29\.8 kg · \d+ \w+ \d{4} \(\d+ days ago\)|Weight 29\.8 kg · 29 Nov/);
    await page.getByLabel('Dose', { exact: true }).fill('300');
    const unit = page.getByLabel(/^(Dose unit|Unit)$/).first();
    if (await unit.isVisible().catch(() => false)) {
      const opts = await unit.locator('option').allInnerTexts();
      const mg = opts.find((o) => /^\s*(mg|milligram)/i.test(o));
      if (mg) await unit.selectOption({ label: mg });
      note('unit-options', opts.slice(0, 10));
    }
    await page.waitForTimeout(500);
    const c10 = await w.innerText();
    note('paeds-c10', c10);
    expect(c10, 'arithmetic: 300 / 29.8 = 10.1 mg/kg').toMatch(/= 10\.1 mg\/kg per dose/);
    expect(c10, 'no advice, no limit').not.toMatch(/max|too high|too low|recommended|range/i);
    expect(c10).not.toMatch(/days old/);
    await shot(page, '11-paeds-c10-390-light');
    expect.soft(await axe(page, 'paeds-c10', info.project.name)).toEqual([]);
    // K: weight 8 Oct -> stale
    if (!(await pick(K.uuid, /Paracetamol 100/, 'paracetamol'))) {
      // K has no open visit and Cancel on "Start a visit" leaves the form (no write allowed): MOCKED C10 with K's weight
      note('paeds-k', 'K needs a visit: stale weight checked on C10 with the weight read answered as 9.1 kg on 8 Oct 2026 (MOCKED)');
      await page.route(/\/ws\/fhir2\/R4\/Observation\?patient=[^&]+&code=[^&]+&_sort=-date&_count=1/, (r) =>
        r.fulfill({
          status: 200,
          contentType: 'application/fhir+json',
          body: JSON.stringify({ resourceType: 'Bundle', type: 'searchset', total: 1, entry: [{ resource: { resourceType: 'Observation', status: 'final', effectiveDateTime: '2026-10-08T14:05:00+00:00', valueQuantity: { value: 9.1, unit: 'kg' } } }] }),
        }),
      );
      await pick(C10.uuid, /Paracetamol 500/, 'paracetamol');
    }
    const k = page.getByTestId('paeds-weight');
    await expect(k).toBeVisible({ timeout: 15_000 });
    await page.waitForTimeout(800);
    const kt = await k.innerText();
    note('paeds-k', kt);
    expect(kt).toMatch(/Weight 9\.1 kg/);
    expect(kt).toMatch(/Weight is \d+ days old\. Weigh again before dosing\./);
    await shot(page, '12-paeds-k-stale-390-light');
    // adult: nothing
    await page.unroute(/\/ws\/fhir2\/R4\/Observation\?patient=/).catch(() => undefined);
    await pick(L.uuid, /Paracetamol 500/, 'paracetamol');
    await page.waitForTimeout(1500);
    await expect(page.getByTestId('paeds-weight'), 'adult: nothing').toHaveCount(0);
    record({ kind: 'paeds', c10, k: kt });
    expect(sent).toEqual([]);
  });

  test('#8 MOCKED no weight recorded (C10 weight read empty): "No weight recorded. Weigh the child before dosing." (word + icon)', async ({ page }, info) => {
    test.skip(info.project.name !== MAIN, 'functional: one project');
    await holdWrites(page);
    await page.route(/\/ws\/fhir2\/R4\/Observation\?patient=[^&]+&code=[^&]+&_sort=-date&_count=1/, (r) =>
      r.fulfill({ status: 200, contentType: 'application/fhir+json', body: JSON.stringify({ resourceType: 'Bundle', type: 'searchset', total: 0, entry: [] }) }),
    );
    await go(page, `/patient/${C10.uuid}/orders/new`);
    await page.getByRole('radiogroup', { name: 'What to order' }).getByRole('radio', { name: 'Meds' }).click();
    await page.getByLabel('Search medicines').fill('paracetamol');
    const list = page.getByRole('radiogroup', { name: 'Matching medicines' });
    await expect(list.getByRole('radio').first()).toBeVisible({ timeout: 20_000 });
    await list.getByRole('radio').filter({ hasText: /Paracetamol 500/ }).first().click();
    const w = page.getByTestId('paeds-weight');
    await expect(w).toContainText('No weight recorded. Weigh the child before dosing.', { timeout: 15_000 });
    expect.soft(await w.locator('svg, [class*=icon], [aria-hidden=true]').count(), 'warning icon next to the words').toBeGreaterThan(0);
    await shot(page, '13-paeds-no-weight-390-light');
  });

  test('#9 guardian line: C10 shows Parent (tap opens them); K none -> Link to Family; adult none; "Your child came to…" under 12 y', async ({ page }, info) => {
    test.skip(info.project.name !== MAIN, 'functional: one project');
    const sent = await holdWrites(page);
    await go(page, `/patient/${C10.uuid}/summary`);
    const g = page.getByTestId('header-guardian');
    await expect(g).toBeVisible({ timeout: 20_000 });
    const gt = await g.innerText();
    note('guardian-c10', gt.replace(/\s+/g, ' '));
    expect(gt).toMatch(/Parent\/guardian/);
    expect(gt).toMatch(/Ramón841 Guillen740.*\(Parent\)/);
    expect(await small(page, '[data-testid=header-guardian]'), 'guardian line >= 48 px').toEqual([]);
    await shot(page, '14-guardian-c10-390-light');
    expect.soft(await axe(page, 'guardian-c10', info.project.name)).toEqual([]);
    const btn = g.getByRole('button');
    if (await btn.count()) {
      await btn.first().click();
      await expect(page).toHaveURL(/patient\/0ceb91f9-6246-44d9-a80c-503588e65f9d\//, { timeout: 15_000 });
    } else note('guardian-c10-not-tappable', 'guardian is not a patient?');
    // K live: since 2026-12-16 00:56 another lane linked "Test Scenario-Guardian" (Guardian, a person, not a patient)
    await go(page, `/patient/${K.uuid}/summary`);
    const kLive = page.getByTestId('header-guardian');
    await expect(kLive).toBeVisible({ timeout: 20_000 });
    const kLiveText = (await kLive.innerText()).replace(/\s+/g, ' ');
    const kLiveButtons = await kLive.getByRole('button').count();
    note('guardian-k-live', { text: kLiveText, buttons: kLiveButtons });
    record({ kind: 'guardian-k-live', text: kLiveText, buttons: kLiveButtons });
    if (/Guardian\)/.test(kLiveText)) {
      expect(kLiveText).toMatch(/Test Scenario-Guardian \(Guardian\)/);
      expect(kLiveButtons, 'a guardian who is not a patient: plain line, nothing to tap').toBe(0);
      await shot(page, '15b-guardian-k-nonpatient-390-light');
    }
    // K none linked: MOCKED relationship read answered empty (the live K now has a guardian)
    await page.route(new RegExp(`/ws/rest/v1/relationship\\?.*${K.uuid}`), (r) =>
      r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ results: [] }) }),
    );
    await go(page, `/patient/${K.uuid}/summary`);
    const kg = page.getByTestId('header-guardian');
    await expect(kg.getByRole('button')).toBeVisible({ timeout: 20_000 });
    await expect(kg).toBeVisible({ timeout: 20_000 });
    const kt = await kg.innerText();
    const ka = (await kg.getByRole('button').getAttribute('aria-label')) ?? '';
    note('guardian-k', { text: kt.replace(/\s+/g, ' '), aria: ka });
    record({ kind: 'guardian', c10: gt, k: kt, kAria: ka });
    expect.soft(`${kt} ${ka}`, 'acceptance wording "No parent or guardian linked." + Link (visible or spoken)').toMatch(/No parent or guardian linked\./);
    expect.soft(kt, 'BUG-0070 (S4): visible text is "None linked · Link", acceptance says "No parent or guardian linked."').toMatch(/No parent or guardian linked/);
    expect(kt).toMatch(/Link/);
    await shot(page, '15-guardian-k-none-390-light');
    await kg.getByRole('button').click();
    await page.waitForTimeout(1200);
    const fam = page.getByText(/^Family$/).first();
    const famInView = await fam.evaluate((e) => {
      const r = e.getBoundingClientRect();
      return r.top >= 0 && r.top < window.innerHeight;
    }).catch(() => false);
    const linkSheet = await page.getByRole('dialog').filter({ hasText: /Link|family/i }).isVisible().catch(() => false);
    note('guardian-k-link', { famInView, linkSheet });
    expect(famInView || linkSheet, 'Link goes to Family / its Link sheet').toBe(true);
    await page.unroute(new RegExp(`/ws/rest/v1/relationship`)).catch(() => undefined);
    // adult: no line
    await go(page, `/patient/${L.uuid}/summary`);
    await page.waitForTimeout(1500);
    await expect(page.getByTestId('header-guardian')).toHaveCount(0);
    // under 12 y: the visit summary speaks to the parent
    await go(page, `/patient/${C10.uuid}/summary?open=visit-summary`);
    const vs = page.getByTestId('visit-summary');
    await expect(vs).toContainText(/came to/, { timeout: 20_000 });
    const vt = await vs.innerText();
    note('vs-c10', vt.replace(/\s+/g, ' ').slice(0, 700));
    expect(vt).toMatch(/Your child came to/);
    expect.soft(vt).toMatch(/your child's medicines/i);
    expect.soft(leaks(vt), 'no internal words').toEqual([]);
    expect(sent).toEqual([]);
  });

  test('#10 notes: live L list (count, no dead button); MOCKED full page -> "Show older notes" +20 (meta "40 shown") -> "No older notes."', async ({ page }, info) => {
    test.skip(info.project.name !== MAIN, 'functional: one project');
    await holdWrites(page);
    await go(page, `/patient/${L.uuid}/notes`);
    await page.waitForTimeout(1500);
    const live = await page.locator('main').first().innerText();
    const liveShown = live.match(/(\d+) shown/)?.[1];
    note('notes-L-live', { shown: liveShown, older: await page.getByTestId('notes-show-older').count() });
    if (liveShown && Number(liveShown) < 20) await expect(page.getByTestId('notes-show-older'), 'fewer than a page: no Show older').toHaveCount(0);
    // MOCKED: the visit-note read answers `limit` notes for limit=20 and 40, and 47 when asked for 60
    const limits: Array<number> = [];
    await page.route(/\/ws\/rest\/v1\/encounter\?patient=[^&]+&encounterType=d7151f82-c1f3-4152-a605-2f9ea7414a79&order=desc&limit=(\d+)/, async (route) => {
      const limit = Number(route.request().url().match(/limit=(\d+)/)![1]);
      limits.push(limit);
      const n = limit >= 60 ? 47 : limit;
      const results = Array.from({ length: n }, (_, i) => ({
        uuid: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
        encounterDatetime: new Date(Date.UTC(2026, 11, 14) - i * 7 * 86400000).toISOString(),
        visit: null,
        encounterProviders: [{ provider: { person: { display: 'Test Doctor-One' } } }],
        obs: [{ uuid: `10000000-0000-4000-8000-${String(i).padStart(12, '0')}`, concept: { uuid: '162169AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' }, value: `e2e synthetic note ${i + 1}`, obsDatetime: new Date().toISOString(), comment: null }],
      }));
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ results }) });
    });
    await go(page, `/patient/${L.uuid}/notes`);
    const more = page.getByTestId('notes-show-older');
    await expect(more).toBeVisible({ timeout: 20_000 });
    await expect(page.locator('main').first()).toContainText('20 shown');
    expect(await small(page, 'main')).toEqual(expect.not.arrayContaining([expect.stringContaining('Show older notes')]));
    await shot(page, '16-notes-show-older-390-light');
    await more.click();
    await expect(page.locator('main').first()).toContainText('40 shown', { timeout: 15_000 });
    await more.click();
    await expect(page.getByTestId('notes-no-older')).toHaveText('No older notes.', { timeout: 15_000 });
    await expect(page.locator('main').first()).toContainText('47 shown');
    note('notes-limits-asked', limits);
    record({ kind: 'notes-older', limits });
    expect.soft(await axe(page, 'notes-older', info.project.name)).toEqual([]);
  });

  test('long-history patient (TASK-0047) if loaded: summary + notes + visits open, timings', async ({ page }, info) => {
    test.skip(info.project.name !== MAIN, 'functional: one project');
    await holdWrites(page);
    const r = await page.request.get(`/openmrs/ws/rest/v1/patient/${LONG.uuid}?v=custom:(uuid)`);
    test.skip(!r.ok(), 'TASK-0047 long-history patient not loaded yet');
    const out: Record<string, unknown> = {};
    for (const p of ['summary', 'notes', 'visits', 'results', 'vitals/history']) {
      const t0 = Date.now();
      await go(page, `/patient/${LONG.uuid}/${p}`);
      out[p] = { ms: Date.now() - t0, nodes: await page.evaluate(() => document.querySelectorAll('*').length), meta: (await page.locator('main').first().innerText()).match(/\d+ shown/)?.[0] };
    }
    note('long-history', out);
    record({ kind: 'long-history', out });
  });

  // ---------------- looks: light + dark, 390 + 360; 200 % at 360 dark ----------------
  test('looks: boundary, print controls (हिन्दी), guardian, paeds line, notes: axe 0 serious/critical, 48 px, no sideways scroll', async ({ page, context }, info) => {
    test.skip(info.project.name === MAIN, 'functional project already covered these (looks on the other three)');
    const sent = await holdWrites(page);
    const p = info.project.name;
    const bad: Record<string, Array<string>> = {};
    const smallOut: Record<string, Array<string>> = {};
    const side: Record<string, boolean> = {};
    const check = async (what: string, sel: string) => {
      bad[what] = await axe(page, what, p);
      smallOut[what] = await small(page, sel);
      side[what] = await sideways(page);
      await shot(page, `${what}-${p}`);
    };
    // guardian (C10) + visit summary in Hindi
    await go(page, `/patient/${C10.uuid}/summary`);
    await expect(page.getByTestId('header-guardian')).toBeVisible({ timeout: 20_000 });
    await check('guardian', '[data-testid=header-guardian]');
    await go(page, `/patient/${C10.uuid}/summary?open=visit-summary`);
    const controls = page.getByTestId('patient-print-controls');
    await expect(controls).toBeVisible({ timeout: 20_000 });
    await controls.getByRole('radio', { name: 'हिन्दी' }).or(controls.getByRole('button', { name: 'हिन्दी' })).first().click();
    await page.waitForTimeout(800);
    await check('vs-hindi', '[data-testid=patient-print-controls]');
    if (p === ZOOM) {
      await doubleText(page);
      side['vs-hindi-200'] = await sideways(page);
      await shot(page, `vs-hindi-200-${p}`);
    }
    // paeds line, stale weight (C10 with K's 8 Oct weight, MOCKED: K has no open visit and the run is write-free)
    await page.route(/\/ws\/fhir2\/R4\/Observation\?patient=[^&]+&code=[^&]+&_sort=-date&_count=1/, (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/fhir+json',
        body: JSON.stringify({ resourceType: 'Bundle', type: 'searchset', total: 1, entry: [{ resource: { resourceType: 'Observation', status: 'final', effectiveDateTime: '2026-10-08T14:05:00+00:00', valueQuantity: { value: 9.1, unit: 'kg' } } }] }),
      }),
    );
    await go(page, `/patient/${C10.uuid}/orders/new`);
    await page.getByRole('radiogroup', { name: 'What to order' }).getByRole('radio', { name: 'Meds' }).click();
    await page.getByLabel('Search medicines').fill('paracetamol');
    const list = page.getByRole('radiogroup', { name: 'Matching medicines' });
    await expect(list.getByRole('radio').first()).toBeVisible({ timeout: 20_000 });
    await list.getByRole('radio').filter({ hasText: /Paracetamol 500/ }).first().click();
    await expect(page.getByTestId('paeds-weight')).toContainText(/days old/, { timeout: 15_000 });
    await check('paeds', '[data-testid=paeds-weight]');
    if (p === ZOOM) {
      await doubleText(page);
      side['paeds-200'] = await sideways(page);
      await shot(page, `paeds-200-${p}`);
    }
    // boundary offline
    await go(page, `/patient/${L.uuid}/summary`);
    await page.waitForTimeout(5000);
    await context.setOffline(true);
    await spaNav(page, `/patient/${L.uuid}/forms`);
    await expect(page.getByTestId('screen-error')).toBeVisible({ timeout: 20_000 });
    await check('boundary', '[data-testid=screen-error]');
    if (p === ZOOM) {
      await doubleText(page);
      side['boundary-200'] = await sideways(page);
      await shot(page, `boundary-200-${p}`);
    }
    // offline banner on a chart list
    await spaNav(page, `/patient/${L.uuid}/visits`);
    await page.waitForTimeout(2000);
    await check('offline-visits', 'main');
    await context.setOffline(false);
    note(`looks-${p}`, { bad, smallOut, side });
    record({ kind: 'looks', project: p, bad, smallOut, side });
    for (const [k, v] of Object.entries(bad)) expect.soft(v, `axe ${k}`).toEqual([]);
    for (const k of ['guardian', 'vs-hindi', 'paeds', 'boundary']) expect.soft(smallOut[k], `48 px ${k}`).toEqual([]);
    for (const [k, v] of Object.entries(side)) expect.soft(v, `no sideways scroll ${k}`).toBe(false);
    expect(sent).toEqual([]);
  });
});
