/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/** ui-tester verify5 probe: what sits above the safety strip on a slow-3G summary open, sampled every 100 ms. Read-only. */
import * as fs from 'fs';
import * as path from 'path';
import { ARTIFACTS, REST, expect, signIn, test } from '../fixtures';

const SPA_PATH = '/openmrs/spa/agenticmrs';
const OUT = path.join(ARTIFACTS, 'ut-verify5');

test('verify5 probe: blocks above the safety strip over time (slow 3G, Gigi364 + an empty-allergy patient)', async ({ browser, api }, info) => {
  test.skip(info.project.name !== 'phone-390x844-light', 'one project');
  test.setTimeout(400_000);
  const pids = (process.env.PROBE_PATIENTS ?? 'fa48f468-eb4e-475a-80db-7678adc2e2c7').split(',');
  for (const pid of pids) {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, serviceWorkers: 'block', baseURL: info.project.use.baseURL });
    await signIn(ctx, 'admin');
    const page = await ctx.newPage();
    let writes = 0;
    await page.route('**/ws/**', (r) => {
      const read = r.request().method() === 'GET' || /\/session(\?|$)|appointments\/search|conceptreferences/.test(r.request().url());
      if (!read) writes++;
      return read ? r.continue() : r.abort();
    });
    await page.goto(`${SPA_PATH}/settings`);
    await page.locator('main').first().waitFor({ timeout: 60_000 });
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 2000, downloadThroughput: (400 * 1024) / 8, uploadThroughput: (400 * 1024) / 8 });
    await page.waitForTimeout(3000);
    const ends: Array<string> = [];
    let t0 = 0;
    page.on('requestfinished', (r) => {
      if (t0 && r.url().includes('/ws/')) ends.push(`${Date.now() - t0} ${r.url().replace(/^.*\/ws\//, '').replace(pid, 'P').slice(0, 70)}`);
    });
    await page.evaluate(() => {
      document.querySelector('main')?.setAttribute('data-old', '1');
      const w = window as any;
      w.__s = [];
      w.__t0 = performance.now();
      let last = '';
      w.__iv = setInterval(() => {
        const s = document.querySelector('main:not([data-old]) section[aria-labelledby="amrs-safety-heading"]') as HTMLElement | null;
        if (!s) return;
        const top = Math.round(s.getBoundingClientRect().top);
        // every element above the strip that is in the document flow and visible: tag.class(first) y h text
        const above = [...document.querySelectorAll('main:not([data-old]) *')]
          .filter((e) => {
            const r = (e as HTMLElement).getBoundingClientRect();
            return r.height > 0 && r.bottom <= top + 1 && (e as HTMLElement).children.length === 0 && ((e as HTMLElement).innerText ?? '').trim();
          })
          .map((e) => `${Math.round((e as HTMLElement).getBoundingClientRect().top)} ${((e as HTMLElement).innerText ?? '').trim().slice(0, 40)}`);
        const txt = s.innerText;
        const key = JSON.stringify({ top, above, nka: /No known allergies/.test(txt), anr: /Allergies not recorded/.test(txt), skel: Boolean(s.querySelector('[data-testid="section-skeleton"]')), fl: Boolean(s.querySelector('[data-testid="flags-loading"]')) });
        if (key !== last) w.__s.push({ t: Math.round(performance.now() - w.__t0), ...JSON.parse(key), head: txt.slice(0, 70).replace(/\n/g, ' / ') });
        last = key;
      }, 100);
    });
    t0 = Date.now();
    await page.evaluate((u) => {
      const idx = ((window.history.state as { idx?: number } | null)?.idx ?? 0) + 1;
      window.history.pushState({ usr: null, key: 'p5', idx }, '', u);
      window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
    }, `${SPA_PATH}/patient/${pid}/summary`);
    const shots: Array<string> = [];
    for (const at of [3000, 5000]) {
      await page.waitForTimeout(at - (Date.now() - t0));
      const f = path.join(OUT, 'screens', `t49-after4-probe-${pid.slice(0, 4)}-${at}ms.png`);
      await page.screenshot({ path: f });
      shots.push(f);
    }
    await page.waitForTimeout(15_000);
    const samples = await page.evaluate(() => (window as any).__s);
    const row = { kind: 't49-after4-probe', pid: pid.slice(0, 8), samples, ends: ends.slice(0, 20), shots, writes };
    console.log(`UTV5P ${JSON.stringify(row)}`);
    fs.appendFileSync(path.join(OUT, 'results.jsonl'), JSON.stringify({ at: new Date().toISOString(), ...row }) + '\n');
    expect(writes).toBe(0);
    await ctx.close();
  }
});
