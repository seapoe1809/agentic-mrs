/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * humanizer TASK-0049: chart speed on long histories (measurement only).
 *
 * READ-ONLY: every REST/FHIR write is aborted in the browser and counted (must stay 0). No assistant call.
 * For each patient x route: the app shell is loaded on /today (JS warm in the HTTP cache), then a fresh page
 * navigates in-app (pushState) to the chart route, as a clinician does from the patient list. Measured:
 *  - usefulMs: navigation -> patient name in the chart header (not busy) and no skeleton left in the first screen (390x844);
 *  - settledMs: navigation -> last /ws/ response of the burst (2 s quiet);
 *  - calls, bytes (encoded response bodies), the 5 slowest /ws/ calls.
 * Profiles: 'lan' (no throttle) and 'slow3g' (CDP: 2000 ms RTT, 400 kbit/s down, 400 kbit/s up; DevTools "Slow 3G").
 * Synthetic patients only (Synthea). Results: artifacts/t49-perf/<label>.jsonl (label from env T49_LABEL).
 */
import * as fs from 'fs';
import * as path from 'path';
import { ARTIFACTS, expect, test, type Page } from '../fixtures';

const LONG = { key: 'gigi', uuid: 'fa48f468-eb4e-475a-80db-7678adc2e2c7', name: 'Gigi364 Wisozk929' }; // 510 enc / 4150 obs
const SHORT = { key: 'shamika', uuid: '04719978-b3c0-4520-ace1-7976fb167e42', name: 'Shamika26 Nikolaus26' }; // 43 enc / 139 obs
const ROUTES = ['summary', 'results', 'vitals/history', 'notes', 'medicines'];
const SPA_PATH = '/openmrs/spa/agenticmrs';
const LABEL = process.env.T49_LABEL ?? 'before';
const OUT = path.join(ARTIFACTS, 't49-perf', `${LABEL}.jsonl`);

test.use({ serviceWorkers: 'block' });
test.describe.configure({ mode: 'serial' });

interface Call {
  url: string;
  start: number;
  end?: number;
  bytes?: number;
  status?: number;
}

async function measure(page: Page, patientUuid: string, given: string, route: string, profile: 'lan' | 'slow3g') {
  await page.route('**/ws/**', (r) => {
    const m = r.request().method();
    const u = r.request().url();
    const read = m === 'GET' || /\/ws\/rest\/v1\/session(\?|$)|appointments\/search|conceptreferences/.test(u);
    return read ? r.continue() : r.abort();
  });
  let writes = 0;
  page.on('request', (r) => {
    if (r.method() !== 'GET' && r.url().includes('/ws/') && !/session|appointments\/search|conceptreferences/.test(r.url())) writes++;
  });
  await page.goto(`${SPA_PATH}/today`);
  await page.locator('main').first().waitFor({ timeout: 60_000 });
  await page.waitForLoadState('networkidle').catch(() => undefined);
  if (profile === 'slow3g') {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 2000,
      downloadThroughput: (400 * 1024) / 8,
      uploadThroughput: (400 * 1024) / 8,
    });
  }
  const calls: Array<Call> = [];
  const byReq = new Map<object, Call>();
  page.on('request', (r) => {
    if (!r.url().includes('/ws/')) return;
    const c: Call = { url: r.url().replace(/^.*\/ws\//, '/ws/'), start: Date.now() };
    byReq.set(r, c);
    calls.push(c);
  });
  const done = async (r: import('@playwright/test').Request, ok: boolean) => {
    const c = byReq.get(r);
    if (!c) return;
    c.end = Date.now();
    if (ok) {
      const s = await r.sizes().catch(() => null);
      c.bytes = s ? s.responseBodySize : 0;
    }
  };
  page.on('requestfinished', (r) => void done(r, true));
  page.on('requestfailed', (r) => void done(r, false));

  // the screen we leave must not count: mark its <main>, wait for a new one
  await page.evaluate(() => document.querySelector('main')?.setAttribute('data-t49-old', '1'));
  const t0 = Date.now();
  await page.evaluate((p) => {
    window.history.pushState({}, '', p);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, `${SPA_PATH}/patient/${patientUuid}/${route}`);
  const limit = profile === 'slow3g' ? 240_000 : 60_000;
  await page.waitForFunction(
    (given) => {
      const main = document.querySelector('main:not([data-t49-old])');
      if (!main || !main.textContent?.includes(given)) return false;
      if (document.querySelector('header[aria-busy="true"]')) return false;
      const sk = document.querySelectorAll('[data-testid="section-skeleton"], [data-testid="skeleton-list"], [data-testid="skeleton-tiles"], [aria-busy="true"]');
      for (const e of Array.from(sk)) {
        const r = (e as HTMLElement).getBoundingClientRect();
        if (r.height > 0 && r.top < window.innerHeight) return false;
      }
      return true;
    },
    given,
    { timeout: limit, polling: 50 },
  );
  const usefulMs = Date.now() - t0;
  // settled: 2 s (LAN) / 6 s (slow 3G) with no /ws/ call in flight, or the limit
  const quiet = profile === 'slow3g' ? 6000 : 2000;
  const stopAt = Date.now() + limit;
  while (Date.now() < stopAt) {
    const open = calls.some((c) => c.end === undefined);
    const lastEnd = Math.max(t0, ...calls.map((c) => c.end ?? Date.now()));
    if (!open && Date.now() - lastEnd > quiet) break;
    await page.waitForTimeout(250);
  }
  const ended = calls.filter((c) => c.end !== undefined);
  const settledMs = Math.max(0, ...ended.map((c) => c.end! - t0));
  const slowest = [...ended]
    .sort((a, b) => b.end! - b.start - (a.end! - a.start))
    .slice(0, 6)
    .map((c) => ({ ms: c.end! - c.start, kb: Math.round((c.bytes ?? 0) / 102.4) / 10, url: c.url.slice(0, 220) }));
  const urls: Record<string, number> = {};
  calls.forEach((c) => (urls[c.url] = (urls[c.url] ?? 0) + 1));
  const dupes = Object.entries(urls).filter(([, n]) => n > 1);
  return {
    usefulMs,
    settledMs,
    calls: calls.length,
    open: calls.filter((c) => c.end === undefined).length,
    kb: Math.round(ended.reduce((s, c) => s + (c.bytes ?? 0), 0) / 1024),
    slowest,
    dupes,
    allUrls: calls.map((c) => `${c.end ? c.end - c.start : -1}ms ${c.url}`),
    // ui-tester (TASK-0049 re-measure): request start / end offsets from the navigation, in send order
    starts: calls.map((c) => `${c.start - t0}-${c.end ? c.end - t0 : '?'} ${c.url.slice(0, 160)}`),
    writes,
  };
}

const record = (row: Record<string, unknown>) => {
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.appendFileSync(OUT, JSON.stringify({ at: new Date().toISOString(), label: LABEL, ...row }) + '\n');
};

for (const profile of ['lan', 'slow3g'] as const) {
  for (const p of [LONG, SHORT]) {
    for (const route of ROUTES) {
      if (profile === 'slow3g' && p === SHORT && route !== 'summary') continue;
      test(`t49 ${profile} ${p.key} ${route}`, async ({ browser }, info) => {
        test.skip(info.project.name !== 'phone-390x844-light', 'one project');
        test.setTimeout(profile === 'slow3g' ? 600_000 : 180_000);
        expect(p.name).toMatch(/\d/); // synthetic names only
        const ctx = await browser.newContext({
          viewport: { width: 390, height: 844 },
          isMobile: true,
          hasTouch: true,
          deviceScaleFactor: 2,
          serviceWorkers: 'block',
          baseURL: info.project.use.baseURL,
        });
        const { signIn } = await import('../fixtures');
        await signIn(ctx, 'admin');
        const page = await ctx.newPage();
        const m = await measure(page, p.uuid, p.name.split(' ')[0], route, profile);
        record({ profile, patient: p.key, route, ...m });
        console.log(`T49 ${LABEL} ${profile} ${p.key} ${route} useful=${m.usefulMs} settled=${m.settledMs} calls=${m.calls} kB=${m.kb} writes=${m.writes}`);
        for (const s of m.slowest) console.log(`   ${s.ms}ms ${s.kb}kB ${s.url}`);
        if (m.dupes.length) console.log(`   dupes ${JSON.stringify(m.dupes)}`);
        expect(m.writes).toBe(0);
        await ctx.close();
      });
    }
  }
}
