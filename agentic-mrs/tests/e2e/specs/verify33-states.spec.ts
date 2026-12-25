/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/** ui-tester VERIFY33 item 2: the summary row's words in every state (none may read as "nothing due"), layout shift, 200% text. */
import { SPA, test, type Page } from '../fixtures';
import { append } from './persona-lib';
import { CFG, MAR_RE, TAG, ctxFor, dueReady, failed, line, load, rec, row, sh, summary, timeline } from './verify33-lib';

const S = load(`v33-${TAG}.json`).patients;
const N = S.none.uuid as string; // nothing due now: the one patient where "No doses due now." is true
const NOTHING = /No doses due now/;
const waitLine = async (page: Page, re: RegExp, ms: number) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (re.test(await line(page))) return Date.now() - t0;
    await page.waitForTimeout(200);
  }
  return -1;
};
const pathname = (page: Page) => page.url().replace(/^.*\/spa/, '');

test.describe(`VERIFY33 states ${CFG}`, () => {
  test.setTimeout(900_000);

  test('S1 loading, first load fails, not configured (mocked)', async ({ browser }) => {
    const a = await ctxFor(browser, 'login-nurse');
    let release: () => void = () => undefined;
    const gate = new Promise<void>((f) => (release = f));
    await a.page.route(MAR_RE, async (r) => { await gate; await r.continue().catch(() => undefined); });
    await summary(a.page, N);
    await a.page.waitForTimeout(8000);
    const l = await line(a.page);
    rec('S', 'loading (request held in the browser): "Checking doses…"', l === 'Checking doses…', l);
    await sh(a.page, 'S-loading');
    release();
    await waitLine(a.page, NOTHING, 15_000);
    const tl = (await timeline(a.page)).map((x) => x.text);
    rec('S', 'then, once loaded with nothing due: "No doses due now."; never before', (await line(a.page)) === 'No doses due now.' && tl.filter((x) => NOTHING.test(x)).length === 1, tl);
    await a.ctx.close();
    for (const how of ['500', 'network error'] as const) {
      const b = await ctxFor(browser, 'login-nurse');
      await b.page.route(MAR_RE, (r) => (how === '500' ? r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":{"message":"blocked by the test"}}' }) : r.abort('failed')));
      await summary(b.page, N);
      await waitLine(b.page, /didn't load/, 20_000);
      const t = await line(b.page);
      const all = (await timeline(b.page)).map((x) => x.text);
      rec('S', `first load fails (${how}, browser block): "Doses due didn't load. Tap to open."`, t === "Doses due didn't load. Tap to open." && !all.some((x) => NOTHING.test(x)), all);
      if (how === '500') {
        await sh(b.page, 'S-failed');
        await row(b.page).click();
        await dueReady(b.page);
        const d = (await b.page.getByTestId('medicines-due').innerText()).replace(/\s+/g, ' ');
        rec('S', 'and the Due screen says it did not load', /didn't load\. Try again/.test(d) && !/No active medicines|Nothing due|No more doses/.test(d), d.slice(0, 300));
      }
      await b.ctx.close();
    }
    const c = await ctxFor(browser, 'login-nurse');
    await c.page.route(MAR_RE, async (r) => {
      const res = await r.fetch();
      const j = await res.json();
      await r.fulfill({ response: res, json: { ...j, configured: false, results: [], counts: Object.fromEntries(Object.keys(j.counts ?? {}).map((k) => [k, 0])) } });
    });
    await summary(c.page, N);
    await waitLine(c.page, /Not set up/, 20_000);
    const all = (await timeline(c.page)).map((x) => x.text);
    rec('S', 'MOCKED configured:false: "Can\'t show doses due. Not set up yet."', (await line(c.page)) === "Can't show doses due. Not set up yet." && !all.some((x) => NOTHING.test(x)), all);
    await sh(c.page, 'S-notconfigured');
    await row(c.page).click();
    await dueReady(c.page);
    const d = (await c.page.getByTestId('medicines-due').innerText()).replace(/\s+/g, ' ');
    rec('S', 'MOCKED configured:false, Due screen: not set up, never "No active medicines"', /not set up on this server/.test(d) && /See All medicines/.test(d) && !/No active medicines|Nothing due|No more doses/.test(d), d.slice(0, 300));
    await sh(c.page, 'S-notconfigured-due');
    await c.ctx.close();
  });

  test('S2 after a good load: refresh fails, refresh hangs, offline, back after minutes, phone asleep', async ({ browser }) => {
    const open = async () => {
      const x = await ctxFor(browser, 'login-nurse');
      await summary(x.page, N);
      const ms = await waitLine(x.page, NOTHING, 30_000);
      return { ...x, good: ms >= 0, at: Date.now() };
    };
    const fail = async () => {
      const x = await open();
      await x.page.route(MAR_RE, (r) => r.fulfill({ status: 500, contentType: 'application/json', body: '{}' }));
      await waitLine(x.page, /didn't load/, 75_000);
      const t = await line(x.page);
      rec('S', 'refresh fails after a good load: "didn\'t load"', x.good && t === "Doses due didn't load. Tap to open.", { t, afterS: Math.round((Date.now() - x.at) / 1000) });
      await sh(x.page, 'S-refresh-failed');
      await x.ctx.close();
    };
    const hang = async () => {
      const x = await open();
      await x.page.route(MAR_RE, () => undefined);
      await waitLine(x.page, /Checking/, 170_000);
      const s = Math.round((Date.now() - x.at) / 1000);
      rec('S', 'refresh hangs after a good load: "Checking doses…" once the list is over 2 min old', x.good && (await line(x.page)) === 'Checking doses…' && s <= 155, { afterS: s });
      await sh(x.page, 'S-refresh-hangs');
      await x.ctx.close();
    };
    const offline = async () => {
      const x = await open();
      await x.ctx.setOffline(true);
      await waitLine(x.page, /Offline/, 10_000);
      rec('S', 'offline after a good load: "Offline. Can\'t check doses due."', x.good && (await line(x.page)) === "Offline. Can't check doses due.", await line(x.page));
      await sh(x.page, 'S-offline');
      const hist = (await timeline(x.page)).length;
      await x.ctx.setOffline(false);
      await x.page.waitForTimeout(3000);
      rec('S', 'back online: the row recovers', NOTHING.test(await line(x.page)), (await timeline(x.page)).slice(hist - 1).map((e) => e.text));
      await x.ctx.close();
    };
    const back = async () => {
      const x = await open();
      await x.page.getByRole('navigation', { name: 'Patient navigation' }).getByRole('link', { name: /Vitals/ }).or(x.page.getByRole('navigation', { name: 'Patient navigation' }).getByRole('button', { name: /Vitals/ })).first().click();
      await x.page.waitForTimeout(2000);
      const away = pathname(x.page);
      let release: () => void = () => undefined;
      const gate = new Promise<void>((f) => (release = f));
      await x.page.route(MAR_RE, async (r) => { await gate; await r.continue().catch(() => undefined); });
      await x.page.waitForTimeout(190_000);
      const from = (await timeline(x.page)).length;
      await x.page.goBack(); // in the app, no reload
      await row(x.page).waitFor({ timeout: 20_000 });
      await x.page.waitForTimeout(6000);
      const seen = (await timeline(x.page)).slice(from).map((e) => e.text);
      await sh(x.page, 'S-back-after-3min');
      release();
      await waitLine(x.page, NOTHING, 15_000);
      rec('S', 'back on the summary after 190 s on Vitals (answer held): "Checking doses…", not the old "No doses due now."', x.good && /vitals/.test(away) && seen.length > 0 && seen.every((s) => !NOTHING.test(s)) && NOTHING.test(await line(x.page)), { away, seen, after: await line(x.page) });
      await x.ctx.close();
    };
    const asleep = async () => {
      // the phone in a pocket: Chrome freezes the page (timers stop) and resumes it; the read is slow to answer
      const x = await open();
      const cdp = await x.ctx.newCDPSession(x.page);
      await x.page.waitForTimeout(1000);
      await x.page.evaluate(() => { (window as any).__beat = 0; window.setInterval(() => (window as any).__beat++, 1000); });
      const loads0 = x.ok.length;
      await cdp.send('Page.setWebLifecycleState', { state: 'frozen' });
      await new Promise((f) => setTimeout(f, 240_000));
      let release: () => void = () => undefined;
      const gate = new Promise<void>((f) => (release = f));
      await x.page.route(MAR_RE, async (r) => { await gate; await r.continue().catch(() => undefined); });
      await cdp.send('Page.setWebLifecycleState', { state: 'active' });
      const t0 = Date.now();
      await x.page.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('focus')); });
      const first = await line(x.page);
      // did the freeze work? a running page beats about 240 times and refreshes the list 4 times
      const beats = await x.page.evaluate(() => (window as any).__beat as number);
      const lastLoadS = Math.round((t0 - (x.ok[x.ok.length - 1]?.at ?? 0)) / 1000);
      const loads = x.ok.length - loads0;
      await sh(x.page, 'S-woken');
      let stale = NOTHING.test(first) ? 0 : -1;
      while (NOTHING.test(await line(x.page)) && Date.now() - t0 < 170_000) { await x.page.waitForTimeout(250); stale = Date.now() - t0; }
      const next = await line(x.page);
      release();
      // allowed: a list at most 2 min old (docs/design/screens/mar.md)
      rec('S', 'woken after 240 s frozen (answer held): no "No doses due now." from a list over 2 min old', lastLoadS <= 60 ? stale <= (150 - lastLoadS) * 1000 : stale < 1000, { beatsWhileFrozen: beats, loadsWhileFrozen: loads, lastLoadS, first, staleForMs: stale, then: next, marRequestsAfterWake: x.mar.filter((m) => m.at >= t0).length });
      await x.ctx.close();
    };
    await Promise.all([fail(), hang(), offline(), back(), asleep()]);
  });

  test('S5 woken after sleep (SIMULATED clock jump)', async ({ browser }) => {
    // headless Chrome does not really freeze the page (S2 "woken": 240 beats in 240 s), so the sleep is a jump of the page's
    // clock: overdue timers fire once on wake, as on a phone. The answer is held.
    const x = await ctxFor(browser, 'login-nurse');
    await x.page.clock.install();
    await summary(x.page, N);
    await waitLine(x.page, NOTHING, 30_000);
    const good = await line(x.page);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((f) => (release = f));
    await x.page.route(MAR_RE, async (r) => { await gate; await r.continue().catch(() => undefined); });
    await x.page.clock.fastForward(300_000);
    const t0 = Date.now();
    let stale = 0;
    while (NOTHING.test(await line(x.page)) && Date.now() - t0 < 60_000) { await x.page.waitForTimeout(100); stale = Date.now() - t0; }
    const then = await line(x.page);
    release();
    const recovered = await waitLine(x.page, NOTHING, 95_000);
    rec('S', 'SIMULATED 5 min sleep, answer held: "Checking doses…" at once on wake, then the new answer', NOTHING.test(good) && stale < 1000 && then === 'Checking doses…' && NOTHING.test(await line(x.page)), { staleForMs: stale, recoveredAfterMs: recovered, then, after: await line(x.page) });
    await x.ctx.close();
  });

  test('S3 layout shift on slow connections', async ({ browser }) => {
    for (const [name, kbps, rtt] of [['fast (no throttle)', 0, 0], ['slow 4G 1.6 Mbps / 150 ms', 1600, 150], ['slow 3G 400 kbps / 400 ms', 400, 400]] as Array<[string, number, number]>) {
      const x = await ctxFor(browser, 'login-nurse');
      if (kbps) {
        const cdp = await x.ctx.newCDPSession(x.page);
        await cdp.send('Network.enable');
        await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: rtt, downloadThroughput: (kbps * 1000) / 8, uploadThroughput: (kbps * 1000) / 8 });
      }
      await x.page.goto(`${SPA}/patient/${S.mix.uuid}/summary`, { timeout: 180_000, waitUntil: 'commit' });
      await row(x.page).waitFor({ timeout: 240_000 });
      const box = () => x.page.evaluate(() => {
        const li = document.querySelector('#amrs-medicines-due') as HTMLElement;
        const next = [...document.querySelectorAll('h2, h3')].find((h) => /Active medicines/.test(h.textContent ?? '')) as HTMLElement | undefined;
        const top = window.scrollY;
        return { t: Math.round(performance.now()), rowY: Math.round(li.getBoundingClientRect().y + top), rowH: Math.round(li.getBoundingClientRect().height), nextY: next ? Math.round(next.getBoundingClientRect().y + top) : null, text: li.innerText.replace(/\s+/g, ' ') };
      });
      const samples: Array<any> = [];
      const t0 = Date.now();
      while (Date.now() - t0 < 120_000) {
        const b = await box().catch(() => null);
        const last = samples[samples.length - 1];
        if (b && (!last || last.text !== b.text || last.rowH !== b.rowH || last.rowY !== b.rowY || last.nextY !== b.nextY)) samples.push(b);
        if (b && /\d+ due/.test(b.text) && x.page && samples.length && Date.now() - t0 > 8000) break;
        await x.page.waitForTimeout(100);
      }
      await x.page.waitForTimeout(6000);
      const cls = (await x.page.evaluate(() => (window as any).__cls)) as Array<any>;
      const sum = Number(cls.filter((c) => !c.input).reduce((n, c) => n + c.v, 0).toFixed(4));
      const first = samples[0]?.t ?? 0;
      const after = cls.filter((c) => !c.input && c.t >= first);
      const hs = [...new Set(samples.map((s) => s.rowH))];
      const words = samples.findIndex((s) => /\d+ due/.test(s.text));
      const moved = words > 0 ? { row: samples[words].rowY - samples[words - 1].rowY, next: (samples[words].nextY ?? 0) - (samples[words - 1].nextY ?? 0) } : null;
      append('v33-cls.jsonl', { cfg: CFG, name, sum, after, samples, all: cls });
      rec('L', `${name}: the counts arriving move nothing (row height same, Active medicines same y)`, hs.length === 1 && words >= 0 && (!moved || (moved.row === 0 && moved.next === 0)), { rowHeights: hs, moved, samples: samples.slice(0, 6) });
      rec('L', `${name}: page CLS <= 0.1`, sum <= 0.1, { cls: sum, afterRow: after.reduce((n, c) => n + c.v, 0), shifts: cls.slice(0, 5) });
      await x.ctx.close();
    }
  });

  test('S4 200% text', async ({ browser }) => {
    const x = await ctxFor(browser, 'login-nurse');
    const check = async (state: string) => {
      const m = await x.page.evaluate(() => {
        const li = document.querySelector('#amrs-medicines-due') as HTMLElement;
        const b = li.querySelector('button') as HTMLElement;
        const cut = [b, ...Array.from(b.querySelectorAll('*'))].filter((e) => {
          const s = getComputedStyle(e as HTMLElement);
          return ((e as HTMLElement).scrollWidth > (e as HTMLElement).clientWidth + 1 && s.overflowX !== 'visible' && (e as HTMLElement).clientWidth > 0) || (s.textOverflow === 'ellipsis' && (e as HTMLElement).scrollWidth > (e as HTMLElement).clientWidth + 1);
        }).length;
        const r = b.getBoundingClientRect();
        const spans = Array.from(b.querySelectorAll('b, span')).filter((e) => (e as HTMLElement).innerText).map((e) => { const q = e.getBoundingClientRect(); return Math.round(q.right); });
        const sub = b.querySelector('span span') as HTMLElement | null;
        return { text: b.innerText.replace(/\s+/g, ' '), h: Math.round(r.height), right: Math.round(r.right), maxTextRight: Math.max(...spans), cut, subFont: sub ? getComputedStyle(sub).fontSize : '', sw: document.scrollingElement?.scrollWidth ?? 0, iw: window.innerWidth };
      });
      rec('T', `200% text, ${state}: wraps, nothing cut, no sideways scroll`, m.cut === 0 && m.sw <= m.iw + 1 && m.maxTextRight <= m.right + 1 && m.h >= 48, m);
      await row(x.page).scrollIntoViewIfNeeded();
      await sh(x.page, `T-200-${state.replace(/\W+/g, '-')}`);
    };
    await summary(x.page, S.mix.uuid);
    await waitLine(x.page, /\d+ due/, 20_000);
    // the app's font sizes are px, so html{font-size:200%} changes nothing (the method of the earlier runs). A phone's text
    // zoom doubles every text size: do the same here, font size and line height, element by element.
    const dbl = () => x.page.evaluate(() => {
      const els = Array.from(document.querySelectorAll('body *')).filter((e) => e instanceof HTMLElement && !(e as any).__dbl) as Array<HTMLElement>;
      const m = els.map((e) => { const c = getComputedStyle(e); return [parseFloat(c.fontSize), parseFloat(c.lineHeight)]; });
      els.forEach((e, i) => { (e as any).__dbl = 1; e.style.fontSize = `${m[i][0] * 2}px`; if (m[i][1]) e.style.lineHeight = `${m[i][1] * 2}px`; });
    });
    const h1 = (await row(x.page).boundingBox())?.height ?? 0;
    await dbl();
    await x.page.waitForTimeout(800);
    rec('T', '200% text really applied (row grows)', ((await row(x.page).boundingBox())?.height ?? 0) > h1 * 1.5, { before: h1, after: (await row(x.page).boundingBox())?.height });
    await check('all counts');
    await x.ctx.setOffline(true);
    await waitLine(x.page, /Offline/, 10_000);
    await check('offline');
    await x.ctx.setOffline(false);
    await x.ctx.close();
  });

  test.afterAll(() => append('v33-summary.jsonl', { spec: 'states', cfg: CFG, failures: failed() }));
});
