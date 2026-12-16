/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * setup TASK-0055: cold start of the chart on slow 3G (full page load, empty cache), with the waterfall.
 * Run once per gateway: AGENTICMRS_URL=http://localhost/openmrs or https://localhost:8443/openmrs (+ H2_SPKI, see
 * setup-h2.spec.ts). Per run a fresh browser context (cold HTTP cache, no service worker), slow 3G from the first byte
 * (2 s RTT, 400 kbit/s, as setup-h2 "full"). Milestones from navigation start:
 *   fp / fcp      first paint / first contentful paint (paint timing)
 *   loader        the index.html boot loader (#amrs-boot) is in the DOM and visible (TASK-0055)
 *   shell         first element rendered by a microfrontend inside #omrs-apps-container / the phone app
 *   allergies     safety strip painted without its skeleton (as setup-h2)
 * Waterfall: every resource (start, end, transfer bytes, protocol) -> waterfall-<label>-<run>.json; one summary row per
 * run -> results.jsonl. READ-ONLY: every REST/FHIR write is aborted. Synthetic (Synthea) patient only.
 */
import * as fs from 'fs';
import * as path from 'path';
import { ARTIFACTS, BASE, REST, test, type BrowserContext, type Page } from '../fixtures';

const OUT = process.env.COLD_OUT ? path.join(ARTIFACTS, process.env.COLD_OUT) : path.join(ARTIFACTS, 'setup-cold'); // COLD_OUT: a lane's own folder under artifacts/
const PATIENT = '04719978-b3c0-4520-ace1-7976fb167e42';
const SPA_PATH = '/openmrs/spa/agenticmrs';
const RUNS = Number(process.env.COLD_RUNS ?? 3);
const LABEL = (BASE.startsWith('https') ? 'h2-tls' : 'http1') + (process.env.COLD_TAG ? `-${process.env.COLD_TAG}` : '');

const spki = process.env.H2_SPKI;
test.use({ ignoreHTTPSErrors: true, ...(spki ? { launchOptions: { args: [`--ignore-certificate-errors-spki-list=${spki}`] } } : {}) });

const WATCH = () => {
  const w = window as any;
  try {
    performance.setResourceTimingBufferSize(2000);
  } catch {
    /* older engines */
  }
  w.__m = {};
  const now = () => Math.round(performance.now());
  const visible = (el: Element | null) => {
    if (!el) return false;
    const r = (el as HTMLElement).getBoundingClientRect();
    const cs = getComputedStyle(el as HTMLElement);
    return r.height > 0 && r.width > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0;
  };
  const check = () => {
    const m = w.__m;
    if (m.loader === undefined && visible(document.getElementById('amrs-boot'))) m.loader = now();
    if (m.loader !== undefined && m.loaderGone === undefined && !visible(document.getElementById('amrs-boot'))) m.loaderGone = now();
    const apps = document.getElementById('omrs-apps-container');
    if (m.shell === undefined && apps && apps.querySelector('*') && visible(apps.firstElementChild)) m.shell = now();
    const s = document.querySelector('section[aria-labelledby="amrs-safety-heading"]');
    if (m.allergies === undefined && s && !s.querySelector('[data-testid="section-skeleton"]') && (s as HTMLElement).getBoundingClientRect().height > 0) m.allergies = now();
  };
  w.__mo = new MutationObserver(check);
  w.__mo.observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style', 'hidden', 'data-testid', 'aria-busy'] });
  w.__iv = setInterval(check, 100);
};

async function newCtx(browser: any, info: any): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx: BrowserContext = await browser.newContext({ viewport: info.project.use.viewport, isMobile: true, hasTouch: true, deviceScaleFactor: 2, serviceWorkers: 'block', ignoreHTTPSErrors: true, baseURL: `${BASE}/`, colorScheme: info.project.use.colorScheme });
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

test.describe('setup TASK-0055 cold start @setup-cold', () => {
  test('cold full load on slow 3G', async ({ browser }, info) => {
    test.setTimeout(3_600_000);
    fs.mkdirSync(OUT, { recursive: true });
    const FIRST = Number(process.env.COLD_FIRST_RUN ?? 1);
    for (let run = FIRST; run < FIRST + RUNS; run++) {
      const { ctx, page } = await newCtx(browser, info);
      try {
        const cdp = await ctx.newCDPSession(page);
        await cdp.send('Network.enable');
        await cdp.send('Network.setCacheDisabled', { cacheDisabled: false });
        await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 2000, downloadThroughput: (400 * 1024) / 8, uploadThroughput: (400 * 1024) / 8 });
        // exact bytes on the wire per request (resource timing hides them for some types)
        const wire = new Map<string, { url: string; bytes: number }>();
        cdp.on('Network.requestWillBeSent', (e: any) => wire.set(e.requestId, { url: e.request.url, bytes: 0 }));
        cdp.on('Network.loadingFinished', (e: any) => {
          const w = wire.get(e.requestId);
          if (w) w.bytes = e.encodedDataLength;
        });
        const failed: Array<string> = [];
        page.on('requestfailed', (q) => failed.push(`${q.failure()?.errorText} ${q.url().replace(/^https?:\/\/[^/]+/, '')}`));
        await page.addInitScript(`(${WATCH.toString()})()`);
        const t = Date.now();
        await page.goto(`${SPA_PATH}/patient/${PATIENT}/summary`, { waitUntil: 'commit', timeout: 120_000 });
        await page
          .waitForFunction('(() => { const m = window.__m || {}; return m.allergies !== undefined; })()', null, { timeout: 240_000, polling: 250 })
          .catch(() => undefined);
        await page.waitForTimeout(1500);
        const r = await page.evaluate(() => {
          const w = window as any;
          w.__mo?.disconnect();
          clearInterval(w.__iv);
          const paint: Record<string, number> = {};
          for (const p of performance.getEntriesByType('paint')) paint[p.name] = Math.round(p.startTime);
          const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming;
          const res = (performance.getEntriesByType('resource') as PerformanceResourceTiming[]).map((e) => ({
            url: e.name.replace(location.origin, ''),
            type: e.initiatorType,
            start: Math.round(e.startTime),
            end: Math.round(e.responseEnd),
            ttfb: Math.round(e.responseStart),
            bytes: e.transferSize,
            body: e.encodedBodySize,
            decoded: e.decodedBodySize,
            proto: e.nextHopProtocol,
          }));
          return {
            m: w.__m,
            paint,
            doc: { end: Math.round(nav.responseEnd), bytes: nav.transferSize, dcl: Math.round(nav.domContentLoadedEventEnd), load: Math.round(nav.loadEventEnd), proto: nav.nextHopProtocol },
            res,
          };
        });
        const wireBy = new Map<string, number>();
        for (const w of wire.values()) wireBy.set(w.url.replace(/^https?:\/\/[^/]+/, ''), w.bytes);
        for (const x of r.res as any[]) x.wire = wireBy.get(x.url) ?? null;
        const totalWire = [...wire.values()].reduce((a, b) => a + b.bytes, 0);
        fs.writeFileSync(path.join(OUT, `waterfall-${LABEL}-${run}.json`), JSON.stringify({ label: LABEL, run, ...r }, null, 1));
        const row = {
          at: new Date().toISOString(),
          kind: 'cold-run',
          gateway: LABEL,
          run,
          project: info.project.name,
          fpMs: r.paint['first-paint'] ?? null,
          fcpMs: r.paint['first-contentful-paint'] ?? null,
          loaderMs: r.m.loader ?? null,
          loaderGoneMs: r.m.loaderGone ?? null,
          shellMs: r.m.shell ?? null,
          allergiesMs: r.m.allergies ?? null,
          docEndMs: r.doc.end,
          dclMs: r.doc.dcl,
          requests: r.res.length + 1,
          failed: failed.length,
          failedSample: failed.slice(0, 5),
          wireBytes: totalWire,
          wallMs: Date.now() - t,
        };
        console.log(`COLD ${LABEL} #${run} ${JSON.stringify(row)}`);
        fs.appendFileSync(path.join(OUT, 'results.jsonl'), JSON.stringify(row) + '\n');
      } finally {
        await ctx.close();
      }
    }
  });
});

/**
 * Loader look + no regressions (run with COLD_SHOTS=1): screenshots of the loader at 3 s on slow 3G (light, dark,
 * reduced motion), then the loader is gone on the phone chart, the phone landing redirect still works (/spa/home ->
 * agenticmrs/today) and a stock O3 page (desktop width) still draws with the loader removed.
 */
test.describe('setup TASK-0055 loader checks @setup-cold-shots', () => {
  test.skip(!process.env.COLD_SHOTS, 'COLD_SHOTS=1 to run');
  test('loader look and removal', async ({ browser }, info) => {
    test.setTimeout(600_000);
    fs.mkdirSync(OUT, { recursive: true });
    const rows: Array<Record<string, unknown>> = [];
    for (const v of [
      { name: 'light', colorScheme: 'light', reducedMotion: 'no-preference' },
      { name: 'dark', colorScheme: 'dark', reducedMotion: 'no-preference' },
      { name: 'light-reduced-motion', colorScheme: 'light', reducedMotion: 'reduce' },
    ] as const) {
      const { ctx, page } = await newCtx(browser, { project: { use: { ...info.project.use, colorScheme: v.colorScheme } } });
      try {
        await page.emulateMedia({ reducedMotion: v.reducedMotion, colorScheme: v.colorScheme });
        const cdp = await ctx.newCDPSession(page);
        await cdp.send('Network.enable');
        await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 2000, downloadThroughput: (400 * 1024) / 8, uploadThroughput: (400 * 1024) / 8 });
        await page.goto(`${SPA_PATH}/patient/${PATIENT}/summary`, { waitUntil: 'commit', timeout: 120_000 });
        await page.locator('#amrs-boot').waitFor({ state: 'visible', timeout: 30_000 });
        await page.waitForTimeout(1000);
        fs.writeFileSync(path.join(OUT, `loader-${LABEL}-${v.name}.png`), Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64')); // page.screenshot waits for web fonts
        const anim = await page.evaluate(() => getComputedStyle(document.querySelector('#amrs-boot .amrs-boot-bar span') as Element).animationName);
        await page.waitForTimeout(13_000);
        fs.writeFileSync(path.join(OUT, `loader-${LABEL}-${v.name}-slow.png`), Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64')); // page.screenshot waits for web fonts
        await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
        await page.locator('section[aria-labelledby="amrs-safety-heading"]').waitFor({ timeout: 120_000 });
        const gone = await page.locator('#amrs-boot').count();
        rows.push({ variant: v.name, barAnimation: anim, loaderLeftAfterChart: gone });
      } finally {
        await ctx.close();
      }
    }
    // phone landing still redirects, stock desktop page still draws
    {
      const { ctx, page } = await newCtx(browser, info);
      await page.goto('/openmrs/spa/home');
      await page.waitForURL(/agenticmrs\/today/, { timeout: 60_000 });
      await page.waitForFunction(() => !document.getElementById('amrs-boot'), null, { timeout: 60_000 });
      rows.push({ variant: 'phone-home-redirect', url: page.url().replace(/^https?:\/\/[^/]+/, '') });
      await ctx.close();
    }
    {
      const ctx: BrowserContext = await browser.newContext({ viewport: { width: 1280, height: 800 }, ignoreHTTPSErrors: true, baseURL: `${BASE}/` });
      const auth = 'Basic ' + Buffer.from(`${process.env.AGENTICMRS_USER ?? 'admin'}:${process.env.AGENTICMRS_PASSWORD ?? 'Admin123'}`).toString('base64');
      await ctx.request.get(`${REST}/session`, { headers: { Authorization: auth } });
      await ctx.request.post(`${REST}/session`, { data: { sessionLocation: process.env.SEED_LOCATION ?? '44c3efb0-2583-4c80-a79e-1f756a03c0a1' } });
      const page = await ctx.newPage();
      await page.goto(`/openmrs/spa/patient/${PATIENT}/chart`);
      await page.waitForFunction(() => !document.getElementById('amrs-boot'), null, { timeout: 90_000 });
      await page.waitForTimeout(4000);
      await page.screenshot({ path: path.join(OUT, `desktop-${LABEL}-chart.png`) });
      const helpMenu = await page.evaluate(() => Boolean((window as any).System?.has?.(new URL('openmrs-esm-help-menu-app-11.0.1-pre.6241/openmrs-esm-help-menu-app.js', location.origin + '/openmrs/spa/').href)));
      const css = await page.evaluate(() => [...document.querySelectorAll('link[data-amrs-css]')].map((l) => (l as HTMLLinkElement).media));
      rows.push({ variant: 'desktop-chart', url: page.url().replace(/^https?:\/\/[^/]+/, ''), cssMedia: css, helpMenuLoaded: helpMenu });
      await ctx.close();
    }
    console.log(`SHOTS ${LABEL} ${JSON.stringify(rows)}`);
    fs.writeFileSync(path.join(OUT, `checks-${LABEL}.json`), JSON.stringify(rows, null, 1));
  });
});
