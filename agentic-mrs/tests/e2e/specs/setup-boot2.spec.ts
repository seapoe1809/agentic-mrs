/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * setup BUG-0102: boot loader failure state ("Couldn't open." + Try again) and loader removal without layout shift.
 * Cold full loads of the phone chart, fresh context each, slow 3G from the first byte (2 s RTT, 400 kbit/s, as
 * setup-cold). Scenarios (BOOT2_CASES, comma list, default all):
 *   entry-once     abort openmrs.<hash>.js once          -> failure state, then Try again -> chart opens
 *   chunk-once     abort the first request of the biggest shell chunk (its preload) -> chart xor failure state
 *   module-twice   abort our module entry twice (preload + SystemJS script) -> failure state (soft error + quiet)
 *   stall          openmrs.<hash>.js never answers (no error event) -> failure state from the stall watchdog
 *   normal         plain slow-3G load (light + dark)     -> failure state never shown, loader gone, CLS + sources
 *   look           failure state look: light, dark, reduced motion, 200 % text (no throttling, entry aborted)
 * Rows -> artifacts/<BOOT2_OUT|setup-boot2>/results.jsonl, screenshots next to it. READ-ONLY: every write is aborted.
 */
import * as fs from 'fs';
import * as path from 'path';
import { ARTIFACTS, BASE, REST, expect, test, type BrowserContext, type Page } from '../fixtures';

const OUT = path.join(ARTIFACTS, process.env.BOOT2_OUT ?? 'setup-boot2');
const PATIENT = '04719978-b3c0-4520-ace1-7976fb167e42';
const CHART = `/openmrs/spa/agenticmrs/patient/${PATIENT}/summary`;
const TAG = process.env.BOOT2_TAG ?? (BASE.includes(':18080') ? 'staging' : 'live');
const CASES = (process.env.BOOT2_CASES ?? 'entry-once,chunk-once,module-twice,stall,normal,look').split(',');
const ENTRY = /\/openmrs\/spa\/openmrs\.[0-9a-f]{16}\.js$/;

const WATCH = () => {
  const w = window as any;
  w.__b = { seq: [], ls: [], failedAt: null, goneAt: null };
  const now = () => Math.round(performance.now());
  new PerformanceObserver((l) => {
    for (const e of l.getEntries() as any[])
      w.__b.ls.push({
        t: Math.round(e.startTime),
        v: Number(e.value.toFixed(5)),
        input: e.hadRecentInput,
        src: (e.sources ?? []).map((s: any) => {
          const n = s.node as Element | null;
          const id = n ? `${n.nodeName}${n.id ? '#' + n.id : ''}.${String((n as any).className ?? '').slice(0, 50)}` : '?';
          const par = n?.parentElement ? `${n.parentElement.nodeName}${n.parentElement.id ? '#' + n.parentElement.id : ''}.${String(n.parentElement.className ?? '').slice(0, 30)}` : '';
          return `${id} <${par}> y ${Math.round(s.previousRect.y)}->${Math.round(s.currentRect.y)} h ${Math.round(s.previousRect.height)}->${Math.round(s.currentRect.height)}`;
        }),
      });
  }).observe({ type: 'layout-shift', buffered: true });
  let last = '';
  setInterval(() => {
    const b = document.getElementById('amrs-boot');
    const st = !b ? 'gone' : b.classList.contains('amrs-boot-failed') ? 'failed' : b.classList.contains('amrs-boot-leave') ? 'leaving' : 'opening';
    if (st !== last) {
      w.__b.seq.push(`${now()}:${st}`);
      if (st === 'failed' && w.__b.failedAt === null) w.__b.failedAt = now();
      if (st === 'gone' && w.__b.goneAt === null) w.__b.goneAt = now();
      last = st;
    }
  }, 50);
};

async function newCtx(browser: any, info: any, opts: { colorScheme?: 'light' | 'dark' } = {}): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx: BrowserContext = await browser.newContext({ viewport: info.project.use.viewport, isMobile: true, hasTouch: true, deviceScaleFactor: 2, serviceWorkers: 'block', ignoreHTTPSErrors: true, baseURL: `${BASE}/`, colorScheme: opts.colorScheme ?? info.project.use.colorScheme });
  const auth = 'Basic ' + Buffer.from(`${process.env.AGENTICMRS_USER ?? 'admin'}:${process.env.AGENTICMRS_PASSWORD ?? 'Admin123'}`).toString('base64');
  const r = await ctx.request.get(`${REST}/session`, { headers: { Authorization: auth } });
  if (!r.ok()) throw new Error(`session ${r.status()}`);
  await ctx.request.post(`${REST}/session`, { data: { sessionLocation: process.env.SEED_LOCATION ?? '44c3efb0-2583-4c80-a79e-1f756a03c0a1' } });
  const page = await ctx.newPage();
  await page.route('**/ws/**', (rt) => {
    const read = rt.request().method() === 'GET' || /\/session(\?|$)|appointments\/search|conceptreferences/.test(rt.request().url());
    return read ? rt.fallback() : rt.abort();
  });
  await page.addInitScript(`(${WATCH.toString()})()`);
  return { ctx, page };
}

async function slow3g(ctx: BrowserContext, page: Page) {
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 2000, downloadThroughput: (400 * 1024) / 8, uploadThroughput: (400 * 1024) / 8 });
  return cdp;
}

/** abort the first n requests matching re */
async function abortFirst(page: Page, re: RegExp, n: number) {
  let left = n;
  await page.route(re, (rt) => {
    if (left <= 0) return rt.fallback();
    left--;
    return rt.abort('internetdisconnected');
  });
}

const failState = (page: Page) =>
  page.evaluate(() => {
    const b = document.getElementById('amrs-boot');
    if (!b) return null;
    const alert = b.querySelector('[role="alert"]');
    const btn = b.querySelector('button') as HTMLButtonElement | null;
    const r = btn?.getBoundingClientRect();
    const cs = btn ? getComputedStyle(btn) : null;
    return {
      cls: b.className,
      outerRole: b.getAttribute('role'),
      outerLive: b.getAttribute('aria-live'),
      alert: alert ? (alert as HTMLElement).innerText.replace(/\s+/g, ' ').trim() : null,
      btn: btn ? { text: btn.innerText.trim(), w: Math.round(r!.width), h: Math.round(r!.height), bg: cs!.backgroundColor, fg: cs!.color, inViewport: r!.top >= 0 && r!.bottom <= innerHeight && r!.left >= 0 && r!.right <= innerWidth } : null,
      bodyBg: getComputedStyle(b).backgroundColor,
      inlineHandlers: [...b.querySelectorAll('*')].some((e) => [...e.attributes].some((a) => a.name.startsWith('on'))),
    };
  });

const chartUp = (page: Page, timeout: number) =>
  page.waitForFunction(() => !document.getElementById('amrs-boot') && Boolean(document.querySelector('section[aria-labelledby="amrs-safety-heading"]')), null, { timeout, polling: 250 }).then(() => true).catch(() => false);

function record(row: Record<string, unknown>) {
  fs.mkdirSync(OUT, { recursive: true });
  const r = { at: new Date().toISOString(), tag: TAG, ...row };
  console.log(`BOOT2 ${JSON.stringify(r)}`);
  fs.appendFileSync(path.join(OUT, 'results.jsonl'), JSON.stringify(r) + '\n');
}

async function shot(page: Page, name: string) {
  const cdp = await page.context().newCDPSession(page);
  fs.writeFileSync(path.join(OUT, `${name}-${TAG}.png`), Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
  await cdp.detach();
}

test.describe('setup BUG-0102 boot failure state @setup-boot2', () => {
  test('failure, recovery, no false failure, CLS', async ({ browser }, info) => {
    test.setTimeout(3_600_000);
    fs.mkdirSync(OUT, { recursive: true });
    const proj = info.project.name.replace('phone-', '');

    for (const c of ['entry-once', 'module-twice', 'stall'] as const) {
      if (!CASES.includes(c)) continue;
      const { ctx, page } = await newCtx(browser, info);
      try {
        await slow3g(ctx, page);
        const errs: Array<string> = [];
        page.on('pageerror', (e) => errs.push(e.message.slice(0, 160)));
        if (c === 'entry-once') await abortFirst(page, ENTRY, 1);
        if (c === 'module-twice') await abortFirst(page, /agenticmrs-esm-agenticmrs-ui-[0-9a-f]+\/agenticmrs-esm-agenticmrs-ui\.js$/, 2);
        let hung = 0;
        if (c === 'stall')
          await page.route(ENTRY, (rt) => {
            if (hung++ === 0) return; // never answered: no error event, only the watchdog can tell
            return rt.fallback();
          });
        const t0 = Date.now();
        await page.goto(CHART, { waitUntil: 'commit', timeout: 120_000 });
        const failed = await page.locator('#amrs-boot.amrs-boot-failed').waitFor({ timeout: 150_000 }).then(() => true).catch(() => false);
        const failMs = Date.now() - t0;
        const st = await failState(page);
        if (failed) await shot(page, `fail-${c}-${proj}`);
        // keyboard: Tab reaches the button first
        await page.keyboard.press('Tab');
        const focused = await page.evaluate(() => document.activeElement?.className ?? null);
        let recovered = false;
        let recoverMs: number | null = null;
        if (failed) {
          const t1 = Date.now();
          await page.locator('#amrs-boot .amrs-boot-retry').click();
          recovered = await chartUp(page, 150_000);
          recoverMs = Date.now() - t1;
        }
        const b = await page.evaluate(() => (window as any).__b);
        record({ kind: 'boot2-fail', case: c, project: proj, failed, failMs, state: st, tabFocus: focused, recovered, recoverMs, seqAfterReload: b?.seq, errs: errs.slice(0, 4) });
        expect.soft(failed, `${c}: failure state`).toBe(true);
        expect.soft(st?.alert, `${c}: alert text`).toBe('Couldn’t open. Check your connection.');
        expect.soft((st?.btn?.h ?? 0) >= 48 && (st?.btn?.w ?? 0) >= 48, `${c}: button >= 48 px`).toBe(true);
        expect.soft(focused, `${c}: Tab -> Try again`).toBe('amrs-boot-retry');
        expect.soft(recovered, `${c}: Try again opens the chart`).toBe(true);
      } finally {
        await ctx.close();
      }
    }

    if (CASES.includes('chunk-once')) {
      // The first request of the biggest shell chunk is its <link rel="preload">; dropping it is either harmless (the
      // <script> fetches again) or fatal (Chromium reuses the failed preload). Either way the loader must tell the
      // truth: chart opens and no failure state, or no chart and the failure state. False failure = both.
      const { ctx, page } = await newCtx(browser, info);
      try {
        await slow3g(ctx, page);
        const errs: Array<string> = [];
        page.on('pageerror', (e) => errs.push(e.message.slice(0, 160)));
        const failedReq: Array<string> = [];
        page.on('requestfailed', (q) => failedReq.push(`${q.failure()?.errorText} ${q.resourceType()} ${q.url().replace(/^https?:\/\/[^/]+/, '')}`));
        await abortFirst(page, /\/openmrs\/spa\/9c5822bb56afb9b1\.js$/, 1);
        const t0 = Date.now();
        await page.goto(CHART, { waitUntil: 'commit', timeout: 120_000 });
        const up = await chartUp(page, 120_000);
        const b = await page.evaluate(() => (window as any).__b);
        const everFailed = b.failedAt !== null;
        record({ kind: 'boot2-chunk-preload-once', project: proj, chartUp: up, ms: Date.now() - t0, everFailed, failedAt: b.failedAt, seq: b.seq, failedReq, errs: errs.slice(0, 4), truthful: up !== everFailed });
        expect.soft(up !== everFailed, 'preload drop: chart xor failure state').toBe(true);
      } finally {
        await ctx.close();
      }
    }

    if (CASES.includes('normal')) {
      for (const scheme of ['light', 'dark'] as const) {
        const { ctx, page } = await newCtx(browser, info, { colorScheme: scheme });
        try {
          await slow3g(ctx, page);
          const t0 = Date.now();
          await page.goto(CHART, { waitUntil: 'commit', timeout: 120_000 });
          const up = await chartUp(page, 180_000);
          await page.waitForTimeout(3000);
          const b = await page.evaluate(() => (window as any).__b);
          const cls = (b.ls as Array<any>).filter((e) => !e.input).reduce((a: number, e: any) => a + e.v, 0);
          const nearGone = (b.ls as Array<any>).filter((e) => b.goneAt !== null && Math.abs(e.t - b.goneAt) < 1500);
          record({ kind: 'boot2-normal', scheme, project: proj, chartUp: up, ms: Date.now() - t0, everFailed: b.failedAt !== null, goneAt: b.goneAt, seq: b.seq, cls: Number(cls.toFixed(4)), shifts: b.ls, nearGone });
          expect.soft(up && b.failedAt === null, `normal ${scheme}: no false failure`).toBe(true);
        } finally {
          await ctx.close();
        }
      }
    }

    if (CASES.includes('look')) {
      for (const v of [
        { name: 'light', colorScheme: 'light', reducedMotion: 'no-preference' },
        { name: 'dark', colorScheme: 'dark', reducedMotion: 'no-preference' },
        { name: 'light-reduced-motion', colorScheme: 'light', reducedMotion: 'reduce' },
      ] as const) {
        const { ctx, page } = await newCtx(browser, info, { colorScheme: v.colorScheme });
        try {
          await page.emulateMedia({ reducedMotion: v.reducedMotion, colorScheme: v.colorScheme });
          await abortFirst(page, ENTRY, 1);
          await page.goto(CHART, { waitUntil: 'commit', timeout: 120_000 });
          await page.locator('#amrs-boot.amrs-boot-failed').waitFor({ timeout: 60_000 });
          const st = await failState(page);
          await shot(page, `look-${v.name}-${proj}`);
          await page.keyboard.press('Tab');
          await shot(page, `look-${v.name}-focus-${proj}`);
          const ring = await page.evaluate(() => {
            const cs = getComputedStyle(document.activeElement as Element);
            return `${cs.outlineStyle} ${cs.outlineWidth} ${cs.outlineColor}`;
          });
          // 200 % text, suite method (font sizes doubled on the loader)
          await page.evaluate(() => {
            const els = [...document.querySelectorAll<HTMLElement>('#amrs-boot, #amrs-boot *')];
            const sizes = els.map((e) => parseFloat(getComputedStyle(e).fontSize));
            els.forEach((e, i) => e.style.setProperty('font-size', `${sizes[i] * 2}px`, 'important'));
          });
          await page.waitForTimeout(300);
          const big = await page.evaluate(() => {
            const b = document.getElementById('amrs-boot')!;
            return {
              sideways: document.documentElement.scrollWidth > innerWidth + 1,
              parts: [...b.querySelectorAll<HTMLElement>('p, button')].map((p) => {
                const r = p.getBoundingClientRect();
                return { txt: p.innerText.trim().slice(0, 30), fs: getComputedStyle(p).fontSize, top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right), clipped: p.scrollWidth > p.clientWidth + 1 };
              }),
              vh: innerHeight,
              vw: innerWidth,
            };
          });
          await shot(page, `look-${v.name}-200-${proj}`);
          const anim = await page.evaluate(() => [...document.querySelectorAll('#amrs-boot *')].filter((e) => getComputedStyle(e).animationName !== 'none').length);
          record({ kind: 'boot2-look', variant: v.name, project: proj, state: st, focusRing: ring, text200: big, animatedNodes: anim });
          expect.soft(st?.inlineHandlers, 'no inline handlers').toBe(false);
          expect.soft(big.sideways, '200 %: no sideways scroll').toBe(false);
        } finally {
          await ctx.close();
        }
      }
    }
  });
});
