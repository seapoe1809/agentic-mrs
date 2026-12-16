/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * setup HTTP2-GATEWAY (ADR 0013): cold chart loads on slow 3G, HTTP/1.1 (port 80) vs HTTP/2 (TLS port 8443).
 * Run once per gateway with AGENTICMRS_URL=http://localhost/openmrs or https://localhost:8443/openmrs and
 * H2_SPKI=<docker/data/certs/h2/spki.txt> (Chromium then trusts the dev cert, so its HTTP cache behaves as with a real one).
 * Per run, a fresh browser context (cold):
 *   nav    settings page loaded unthrottled, then slow 3G, then an in-app navigation to the patient summary (as verify11)
 *   open   same, to summary?open=visit-summary (time until the sheet's dialog is visible)
 *   full   slow 3G from the first byte: full page load of the summary URL (shell + JS chunks + reads)
 * Measured from the navigation: allergies visible (safety strip painted), summary first useful (medicines slot shown),
 * dock paint (action dock buttons), sheet (dialog visible); plus the protocol of the REST/FHIR reads (nextHopProtocol)
 * and their peak concurrency. READ-ONLY: every REST/FHIR write is aborted. Synthetic (Synthea) patient only.
 * Artifacts: artifacts/setup-h2/results.jsonl
 */
import * as fs from 'fs';
import * as path from 'path';
import { ARTIFACTS, BASE, REST, test, type BrowserContext, type Page } from '../fixtures';

const OUT = path.join(ARTIFACTS, 'setup-h2');
const SHAMIKA = '04719978-b3c0-4520-ace1-7976fb167e42';
const SPA_PATH = '/openmrs/spa/agenticmrs';
const RUNS = Number(process.env.H2_RUNS ?? 3);
const MODES = (process.env.H2_MODES ?? 'nav,open,full').split(',');
const LABEL = BASE.startsWith('https') ? 'h2-tls' : 'http1';

const spki = process.env.H2_SPKI;
test.use({ ignoreHTTPSErrors: true, ...(spki ? { launchOptions: { args: [`--ignore-certificate-errors-spki-list=${spki}`] } } : {}) });

const record = (row: Record<string, unknown>) => {
  fs.mkdirSync(OUT, { recursive: true });
  fs.appendFileSync(path.join(OUT, 'results.jsonl'), JSON.stringify({ at: new Date().toISOString(), gateway: LABEL, base: BASE, ...row }) + '\n');
};

async function newCtx(browser: any, info: any): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx: BrowserContext = await browser.newContext({ viewport: info.project.use.viewport, isMobile: true, hasTouch: true, deviceScaleFactor: 2, serviceWorkers: 'block', ignoreHTTPSErrors: true, baseURL: `${BASE}/` });
  const auth = 'Basic ' + Buffer.from(`${process.env.AGENTICMRS_USER ?? 'admin'}:${process.env.AGENTICMRS_PASSWORD ?? 'Admin123'}`).toString('base64');
  const r = await ctx.request.get(`${REST}/session`, { headers: { Authorization: auth } });
  if (!r.ok()) throw new Error(`session ${r.status()}`);
  await ctx.request.post(`${REST}/session`, { data: { sessionLocation: process.env.SEED_LOCATION ?? '44c3efb0-2583-4c80-a79e-1f756a03c0a1' } });
  const page = await ctx.newPage();
  await page.route('**/ws/**', (rt) => {
    const read = rt.request().method() === 'GET' || /\/session(\?|$)|appointments\/search|conceptreferences/.test(rt.request().url());
    return read ? rt.fallback() : rt.abort();
  });
  return { ctx, page };
}

async function slow3g(ctx: BrowserContext, page: Page) {
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 2000, downloadThroughput: (400 * 1024) / 8, uploadThroughput: (400 * 1024) / 8 });
}

/** Watches the four milestones with a MutationObserver (exact frame), times relative to t0 (performance.now()). */
const WATCH = (t0: number | null) => {
  const w = window as any;
  w.__t0 = t0 ?? performance.now();
  w.__m = {};
  const now = () => Math.round(performance.now() - w.__t0);
  const check = () => {
    const m = w.__m;
    const s = document.querySelector('section[aria-labelledby="amrs-safety-heading"]');
    if (m.allergies === undefined && s && !s.querySelector('[data-testid="section-skeleton"]') && (s as HTMLElement).getBoundingClientRect().height > 0) m.allergies = now();
    if (m.useful === undefined && document.querySelector('[data-testid="summary-slot-meds"]:not([data-held="true"])')) m.useful = now();
    const db = document.querySelector('[data-testid="action-dock"]');
    if (m.dock === undefined && db && db.querySelector('button')) m.dock = now();
    if (m.sheet === undefined && [...document.querySelectorAll('[role="dialog"]')].some((d) => (d as HTMLElement).getBoundingClientRect().height > 0)) m.sheet = now();
  };
  w.__mo?.disconnect();
  w.__mo = new MutationObserver(check);
  // observe the Document itself: an init script runs before <html> exists
  w.__mo.observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-held', 'data-testid', 'aria-busy', 'class'] });
  check();
};

const collect = (page: Page) =>
  page.evaluate(() => {
    const w = window as any;
    w.__mo?.disconnect();
    const t0 = w.__t0;
    const all = (performance.getEntriesByType('resource') as PerformanceResourceTiming[]).filter((e) => e.startTime >= t0 - 1);
    const ws = all.filter((e) => /\/ws\//.test(e.name));
    const protos: Record<string, number> = {};
    for (const e of all) protos[e.nextHopProtocol || '?'] = (protos[e.nextHopProtocol || '?'] ?? 0) + 1;
    // peak number of REST/FHIR reads in flight at once (6 is the HTTP/1.1 per-host ceiling)
    const ev = ws.flatMap((e) => [
      { t: e.startTime, d: 1 },
      { t: e.responseEnd, d: -1 },
    ]).sort((a, b) => a.t - b.t || a.d - b.d);
    let cur = 0;
    let peak = 0;
    for (const x of ev) peak = Math.max(peak, (cur += x.d));
    // time a read waited before its request went out (queueing behind the connection limit shows up here)
    const waits = ws.map((e) => Math.round((e.requestStart || e.startTime) - e.startTime)).sort((a, b) => a - b);
    const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
    return {
      m: w.__m,
      reads: ws.length,
      lastReadEnd: ws.length ? Math.round(Math.max(...ws.map((e) => e.responseEnd)) - t0) : null,
      peakInFlight: peak,
      readWaitP50: waits[Math.floor(waits.length / 2)] ?? null,
      readWaitMax: waits[waits.length - 1] ?? null,
      protos,
      docProto: nav?.nextHopProtocol ?? null,
      resources: all.length,
    };
  });

const spaNav = async (page: Page, p: string) =>
  page.evaluate((u) => {
    const idx = ((window.history.state as { idx?: number } | null)?.idx ?? 0) + 1;
    window.history.pushState({ usr: null, key: Math.random().toString(36).slice(2, 10), idx }, '', u);
    window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
  }, `${SPA_PATH}${p}`);

async function waitFor(page: Page, mode: string, capMs: number) {
  const done = mode === 'open' ? 'm.sheet !== undefined && m.allergies !== undefined' : 'm.allergies !== undefined && m.useful !== undefined && m.dock !== undefined';
  await page
    .waitForFunction(`(() => { const m = window.__m || {}; return ${done}; })()`, null, { timeout: capMs, polling: 100 })
    .catch(() => undefined);
  await page.waitForTimeout(1500);
}

test.describe('setup HTTP2-GATEWAY slow-3G chart @setup-h2', () => {
  test('cold chart on slow 3G', async ({ browser }, info) => {
    test.setTimeout(3_600_000);
    for (let run = 1; run <= RUNS; run++) {
      for (const mode of MODES) {
        const { ctx, page } = await newCtx(browser, info);
        try {
          if (mode === 'full') {
            await slow3g(ctx, page);
            // t0 = 0 = navigation start
            await page.addInitScript(`(${WATCH.toString()})(0)`);
            const t = Date.now();
            await page.goto(`${SPA_PATH}/patient/${SHAMIKA}/summary`, { waitUntil: 'commit', timeout: 120_000 });
            await page.waitForFunction(() => Boolean((window as any).__m), null, { timeout: 180_000, polling: 200 });
            await waitFor(page, mode, Math.max(10_000, 240_000 - (Date.now() - t)));
          } else {
            await page.goto(`${SPA_PATH}/settings`);
            await page.locator('main').first().waitFor({ timeout: 90_000 });
            await page.waitForTimeout(1000);
            await slow3g(ctx, page);
            await page.waitForTimeout(3000);
            await page.evaluate(`(${WATCH.toString()})(null)`);
            await spaNav(page, `/patient/${SHAMIKA}/summary${mode === 'open' ? '?open=visit-summary' : ''}`);
            await waitFor(page, mode, 90_000);
          }
          const r = await collect(page);
          const row = { kind: 'h2-run', mode, run, project: info.project.name, allergiesMs: r.m.allergies ?? null, usefulMs: r.m.useful ?? null, dockMs: r.m.dock ?? null, sheetMs: r.m.sheet ?? null, ...r };
          console.log(`H2 ${LABEL} ${mode} #${run} ${JSON.stringify(row)}`);
          record(row);
        } finally {
          await ctx.close();
        }
      }
    }
  });
});
