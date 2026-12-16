/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * ui-tester, verification round 7 (bundle live 2026-12-16T04:48Z): BUG-0087 (nothing above the safety strip moves;
 * strip placeholder = typical strip; dock skeleton then buttons, primary label never changes; 500 ms tap guard; late
 * lines in the "summary-context" card under the strip).
 *
 * Matrix per project (360x800 / 390x844, light / dark): Gigi364 + Shamika26 x slow 3G / LAN x cold / warm.
 * cold = fresh context, app chunk for the summary not loaded, no SWR data; warm = same context, summary opened once,
 * back to /settings, opened again. Sampled every 100 ms in the page (strip top, everything above the strip, dock state,
 * context card) + layout-shift entries.
 *
 * READ-ONLY: every REST/FHIR write is aborted in the browser and counted. Synthetic (Synthea) patients only.
 * Artifacts: artifacts/ut-verify7 (results.jsonl, screens/).
 */
import * as fs from 'fs';
import * as path from 'path';
import { ARTIFACTS, AxeBuilder, REST, expect, signIn, test, type BrowserContext, type Page } from '../fixtures';

const SPA_PATH = '/openmrs/spa/agenticmrs';
const OUT = path.join(ARTIFACTS, 'ut-verify7');
const PATIENTS = [
  { key: 'gigi', uuid: 'fa48f468-eb4e-475a-80db-7678adc2e2c7', name: 'Gigi364 Wisozk929' },
  { key: 'shamika', uuid: '04719978-b3c0-4520-ace1-7976fb167e42', name: 'Shamika26 Nikolaus26' },
];
const CHILD = { key: 'child', uuid: 'c6f58bbd-cf47-4cc6-a47b-05e5c20c8d3a', name: 'Test Scenario-Child' };
const NETS = (process.env.V7_NETS ?? 'slow3g,lan').split(',') as Array<'slow3g' | 'lan'>;

const note = (k: string, v: unknown) => console.log(`UTV7 ${k} ${typeof v === 'string' ? v : JSON.stringify(v)}`);
const record = (row: Record<string, unknown>) => {
  fs.mkdirSync(OUT, { recursive: true });
  fs.appendFileSync(path.join(OUT, 'results.jsonl'), JSON.stringify({ at: new Date().toISOString(), ...row }) + '\n');
};
async function shot(page: Page, name: string) {
  const file = path.join(OUT, 'screens', `${name}.png`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await page.screenshot({ path: file });
  return file;
}
async function axe(page: Page) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  return r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`);
}
const spaNav = async (page: Page, p: string) =>
  page.evaluate((u) => {
    const idx = ((window.history.state as { idx?: number } | null)?.idx ?? 0) + 1;
    window.history.pushState({ usr: null, key: Math.random().toString(36).slice(2, 10), idx }, '', u);
    window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
  }, `${SPA_PATH}${p}`);

async function newCtx(browser: any, info: any, theme: string): Promise<{ ctx: BrowserContext; page: Page; writes: () => number }> {
  const vp = info.project.use.viewport;
  const ctx: BrowserContext = await browser.newContext({ viewport: vp, isMobile: true, hasTouch: true, deviceScaleFactor: 2, serviceWorkers: 'block', baseURL: info.project.use.baseURL, colorScheme: theme === 'dark' ? 'dark' : 'light' });
  await ctx.addInitScript((th) => {
    try {
      window.localStorage.setItem('agenticmrs.theme', th);
    } catch {
      /* none */
    }
  }, theme);
  await signIn(ctx, 'admin');
  const page = await ctx.newPage();
  let writes = 0;
  await page.route('**/ws/**', (r) => {
    const read = r.request().method() === 'GET' || /\/session(\?|$)|appointments\/search|conceptreferences/.test(r.request().url());
    if (!read) writes++;
    return read ? r.continue() : r.abort();
  });
  return { ctx, page, writes: () => writes };
}

/** Starts the 100 ms sampler + layout-shift observer; marks the current main as old. */
const startSampler = (page: Page) =>
  page.evaluate(() => {
    document.querySelectorAll('main').forEach((m) => m.setAttribute('data-old', '1'));
    const w = window as any;
    w.__s = [];
    w.__ls = [];
    w.__t0 = performance.now();
    try {
      w.__po?.disconnect();
      w.__po = new PerformanceObserver((l) => {
        for (const e of l.getEntries() as any[]) {
          w.__ls.push({
            t: Math.round(e.startTime - w.__t0),
            v: Number(e.value.toFixed(4)),
            input: e.hadRecentInput,
            src: (e.sources ?? []).map((s: any) => `${s.node?.nodeName ?? '?'}${s.node?.className && typeof s.node.className === 'string' ? '.' + s.node.className.split(' ')[0] : ''}${s.node?.getAttribute?.('data-testid') ? '#' + s.node.getAttribute('data-testid') : ''} ${Math.round(s.previousRect.y)}->${Math.round(s.currentRect.y)} h${Math.round(s.previousRect.height)}->${Math.round(s.currentRect.height)}`),
          });
        }
      });
      w.__po.observe({ type: 'layout-shift', buffered: false });
    } catch {
      /* none */
    }
    clearInterval(w.__iv);
    w.__iv = setInterval(() => {
      const main = document.querySelector('main:not([data-old])') as HTMLElement | null;
      const s = main?.querySelector('section[aria-labelledby="amrs-safety-heading"]') as HTMLElement | null;
      // positions relative to the animated screen element (amrs-screen-in is a transform: not a layout move)
      const scr = (main?.closest('[class*="shell__screen"]') ?? main) as HTMLElement | null;
      const base = scr ? scr.getBoundingClientRect().top : 0;
      const absTop = s ? s.getBoundingClientRect().top : null;
      const top = absTop === null ? null : Math.round(absTop - base);
      const above =
        main && top !== null
          ? [...main.querySelectorAll('*')]
              .filter((e) => {
                const r = (e as HTMLElement).getBoundingClientRect();
                return r.height > 1 && r.bottom <= absTop! + 1 && (e as HTMLElement).children.length === 0;
              })
              .map((e) => {
                const r = (e as HTMLElement).getBoundingClientRect();
                return `${Math.round(r.top - base)}+${Math.round(r.height)} ${((e as HTMLElement).innerText ?? '').trim().slice(0, 30) || e.tagName}`;
              })
          : [];
      const ctxCard = main?.querySelector('[data-testid="summary-context"]') as HTMLElement | null;
      const dl = document.querySelector('[data-testid="action-dock-loading"]') as HTMLElement | null;
      const db = document.querySelector('[data-testid="action-dock"]') as HTMLElement | null;
      const labels = db ? [...db.querySelectorAll('button')].map((b) => (b as HTMLElement).innerText.trim()) : [];
      const dbr = (dl ?? db)?.getBoundingClientRect();
      w.__s.push({
        t: Math.round(performance.now() - w.__t0),
        top,
        sy: Math.round(window.scrollY + ((document.scrollingElement as HTMLElement | null)?.scrollTop ?? 0) * 0) ,
        mainSt: main ? Math.round(main.scrollTop) : null,
        scr: [...document.querySelectorAll('*')].filter((e) => (e as HTMLElement).scrollTop > 0).map((e) => `${e.tagName}.${typeof (e as HTMLElement).className === 'string' ? (e as HTMLElement).className.split(' ')[0].slice(-28) : ''}:${Math.round((e as HTMLElement).scrollTop)}`).slice(0, 3),
        anim: document.getAnimations().filter((a) => a.playState === 'running').map((a: any) => `${a.animationName ?? a.transitionProperty ?? '?'}@${(a.effect?.target?.className ?? '').toString().split(' ')[0].slice(-30)}`).slice(0, 4),
        idH: (() => {
          const c = main?.querySelector('[aria-label="Loading patient"], h2:not(#amrs-safety-heading)')?.closest('[class*="fullCard"]') as HTMLElement | null;
          return c ? `${Math.round(c.getBoundingClientRect().top - base)}+${Math.round(c.getBoundingClientRect().height)}${c.getAttribute('aria-busy') ? 'skel' : ''}` : null;
        })(),
        h: s ? Math.round(s.getBoundingClientRect().height) : null,
        skel: Boolean(s?.querySelector('[data-testid="section-skeleton"]')),
        idSkel: Boolean(main && top !== null && [...main.querySelectorAll('.cds--skeleton, [class*="__skel"]')].some((e) => (e as HTMLElement).getBoundingClientRect().bottom <= absTop! + 1)),
        above,
        dock: dl ? 'loading' : db ? 'buttons' : 'none',
        labels,
        settling: db?.getAttribute('data-settling') ?? null,
        dockY: dbr ? Math.round(dbr.top) : null,
        dockH: dbr ? Math.round(dbr.height) : null,
        ctxTop: ctxCard ? Math.round(ctxCard.getBoundingClientRect().top - base) : null,
        ctx: ctxCard ? ctxCard.innerText.replace(/\n+/g, ' / ').slice(0, 160) : null,
      });
    }, 100);
  });

const stopSampler = (page: Page) =>
  page.evaluate(() => {
    const w = window as any;
    clearInterval(w.__iv);
    w.__po?.disconnect();
    return { samples: w.__s as Array<any>, ls: w.__ls as Array<any> };
  });

/** CLS = largest session window (gap 1 s, max 5 s) of shifts without recent input. */
function cls(ls: Array<{ t: number; v: number; input: boolean }>) {
  let best = 0;
  let cur = 0;
  let start = -1;
  let last = -1;
  for (const e of ls.filter((x) => !x.input)) {
    if (start < 0 || e.t - last > 1000 || e.t - start > 5000) {
      cur = 0;
      start = e.t;
    }
    cur += e.v;
    last = e.t;
    best = Math.max(best, cur);
  }
  return { cls: Number(best.toFixed(4)), total: Number(ls.reduce((a, b) => a + b.v, 0).toFixed(4)) };
}

function analyse(samples: Array<any>) {
  const withStrip = samples.filter((s) => s.top !== null);
  const firstStrip = withStrip[0];
  const painted = withStrip.filter((s) => !s.skel);
  const firstPaint = painted[0];
  const stripMovesAll = withStrip.filter((s, i) => i > 0 && s.top !== withStrip[i - 1].top).map((s) => `${s.t}ms top ${s.top}${s.skel ? ' (skel)' : ''}`);
  const stripMoves = painted.filter((s, i) => i > 0 && s.top !== painted[i - 1].top).map((s) => `${s.t}ms top ${s.top}`);
  // above the strip: after the identity card's first real paint (no skeleton above the strip), the set of y/heights is constant
  const aboveFinal = withStrip.filter((s) => !s.idSkel && s.above.length);
  const aboveChanges: Array<string> = [];
  for (let i = 1; i < aboveFinal.length; i++) {
    const a = aboveFinal[i - 1].above.join(' | ');
    const b = aboveFinal[i].above.join(' | ');
    if (a !== b) aboveChanges.push(`${aboveFinal[i].t}ms: ${b.slice(0, 200)}`);
  }
  // dock
  const seq: Array<string> = [];
  const seqT: Array<string> = [];
  for (const s of samples) {
    const st = s.dock === 'buttons' ? `buttons[${s.labels.join(',')}]` : s.dock;
    if (seq[seq.length - 1] !== st) {
      seq.push(st);
      seqT.push(`${s.t}:${st}`);
    }
  }
  const firstLoading = samples.find((s) => s.dock === 'loading');
  const firstButtons = samples.find((s) => s.dock === 'buttons' && s.labels.length);
  const primaries = [...new Set(samples.filter((s) => s.dock === 'buttons' && s.labels.length).map((s) => s.labels[s.labels.length - 1]))];
  const labelSets = [...new Set(samples.filter((s) => s.dock === 'buttons').map((s) => s.labels.join(',')))];
  const backToLoading = firstButtons ? samples.some((s) => s.t > firstButtons.t && s.dock === 'loading') : false;
  const dockYs = [...new Set(samples.filter((s) => s.dockY !== null).map((s) => `${s.dockY}+${s.dockH}`))];
  const ctxFinal = [...samples].reverse().find((s) => s.ctx !== null);
  return {
    firstStripMs: firstStrip?.t ?? null,
    firstStripSkel: firstStrip?.skel ?? null,
    firstStripTop: firstStrip?.top ?? null,
    firstPaintMs: firstPaint?.t ?? null,
    stripTops: [...new Set(withStrip.map((s) => s.top))],
    stripHs: [...new Set(withStrip.map((s) => `${s.h}${s.skel ? 's' : ''}`))],
    idHs: [...new Set(samples.map((s) => s.idH).filter(Boolean))],
    anims: [...new Set(samples.flatMap((s) => s.anim.map((x: string) => `${s.t}:${x}`)))].slice(0, 8),
    scrolls: [...new Set(samples.map((s) => `${s.sy}/${s.mainSt}/${s.scr.join(',')}`))].slice(0, 6),
    stripMovesAll,
    stripMoves,
    aboveFirst: aboveFinal[0]?.above ?? [],
    aboveChanges: aboveChanges.slice(0, 6),
    dockSeq: seq,
    dockSeqT: seqT,
    dockLoadingFromMs: firstLoading?.t ?? null,
    dockButtonsAtMs: firstButtons?.t ?? null,
    dockSkeletonMs: firstLoading && firstButtons ? firstButtons.t - firstLoading.t : null,
    primaries,
    labelSets,
    backToLoading,
    dockGeom: dockYs,
    ctxFinal: ctxFinal ? { top: ctxFinal.ctxTop, text: ctxFinal.ctx } : null,
    stripBottomFinal: withStrip.length ? withStrip[withStrip.length - 1].top + withStrip[withStrip.length - 1].h : null,
  };
}

async function truth(api: any, uuid: string) {
  const j = async (u: string) => {
    const r = await api.get(u);
    return r.ok() ? r.json().catch(() => null) : null;
  };
  const visits = await j(`${REST}/visit?patient=${uuid}&includeInactive=false&v=custom:(uuid,visitType:(display))`);
  const conds = await j(`${REST}/condition?patientUuid=${uuid}&v=full`);
  const q = await j(`${REST}/queue-entry?isEnded=false&patient=${uuid}&v=custom:(uuid,status:(display),queue:(display))`);
  const allergies = await j(`${REST}/patient/${uuid}/allergy`);
  return {
    visit: visits?.results?.[0]?.visitType?.display ?? null,
    activeConditions: (conds?.results ?? []).filter((c: any) => (c.clinicalStatus ?? '').toUpperCase() === 'ACTIVE').length,
    queue: (q?.results ?? []).map((e: any) => `${e.status?.display} · ${e.queue?.display}`),
    allergies: allergies?.results?.length ?? null,
  };
}

test.describe('ui-tester verify7 BUG-0087 @uitester @verify7', () => {
  test('BUG-0087 matrix: strip + above stay put, CLS, dock skeleton -> buttons, primary stable, context card, axe', async ({ browser, api, theme }, info) => {
    test.setTimeout(1_500_000);
    const proj = info.project.name.replace('phone-', '');
    const fails: Array<string> = [];
    for (const p of PATIENTS) {
      const gt = await truth(api, p.uuid);
      note(`truth-${p.key}`, gt);
      record({ kind: 'truth', patient: p.key, ...gt });
      for (const net of NETS) {
        const { ctx, page, writes } = await newCtx(browser, info, theme);
        await page.goto(`${SPA_PATH}/settings`);
        await page.locator('main').first().waitFor({ timeout: 60_000 });
        await page.waitForTimeout(1000);
        const cdp = await ctx.newCDPSession(page);
        await cdp.send('Network.enable');
        if (net === 'slow3g') {
          await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 2000, downloadThroughput: (400 * 1024) / 8, uploadThroughput: (400 * 1024) / 8 });
          await page.waitForTimeout(3000);
        }
        for (const cache of ['cold', 'warm'] as const) {
          if (cache === 'warm') {
            await spaNav(page, '/settings');
            await page.waitForFunction(() => location.pathname.endsWith('/settings') && !document.querySelector('section[aria-labelledby="amrs-safety-heading"]'), null, { timeout: 60_000 });
            await page.waitForTimeout(net === 'slow3g' ? 2500 : 800);
          }
          await startSampler(page);
          const t0 = Date.now();
          await spaNav(page, `/patient/${p.uuid}/summary`);
          const tag = `${p.key}-${net}-${cache}-${proj}`;
          // screenshots at the first strip paint and when dock buttons first appear
          await page.waitForFunction(() => {
            const s = document.querySelector('main:not([data-old]) section[aria-labelledby="amrs-safety-heading"]');
            return Boolean(s && !s.querySelector('[data-testid="section-skeleton"]'));
          }, null, { timeout: 120_000, polling: 50 });
          const stripShot = await shot(page, `${tag}-strip`);
          await page.locator('[data-testid="action-dock"]').waitFor({ timeout: 120_000 }).catch(() => undefined);
          const dockShot = await shot(page, `${tag}-dock`);
          const settleMs = net === 'slow3g' ? 22_000 : 6_000;
          await page.waitForTimeout(Math.max(0, settleMs - (Date.now() - t0)));
          const { samples, ls } = await stopSampler(page);
          const settledShot = await shot(page, `${tag}-settled`);
          const a = analyse(samples);
          const c = cls(ls);
          const ctxBelow = a.ctxFinal && a.stripBottomFinal !== null ? a.ctxFinal.top! >= a.stripBottomFinal - 1 : null;
          const t = a.ctxFinal?.text ?? '';
          const ctxCheck = {
            visit: gt.visit ? t.includes(gt.visit) && /started/.test(t) : !/started/.test(t),
            queue: gt.queue.every((q: string) => t.includes(q.split(' · ')[0])),
            problems: gt.activeConditions ? /Problem/i.test(t) : true,
          };
          const ax = cache === 'warm' ? await axe(page) : null;
          const row = { kind: 'v7-matrix', patient: p.key, net, cache, project: proj, ...a, cls: c, layoutShifts: ls.slice(0, 12), ctxBelow, ctxCheck, axe: ax, writes: writes(), shots: [stripShot, dockShot, settledShot] };
          note(tag, row);
          record(row);
          const chk = (ok: boolean, what: string) => {
            if (!ok) fails.push(`${tag}: ${what}`);
            expect.soft(ok, `${tag}: ${what}`).toBe(true);
          };
          chk(a.stripMovesAll.length === 0, `strip never moves (incl. skeleton) ${JSON.stringify(a.stripMovesAll)}`);
          chk(a.aboveChanges.length === 0, `nothing above the strip changes after first paint ${JSON.stringify(a.aboveChanges)}`);
          chk(c.cls <= 0.1, `CLS ${c.cls} <= 0.1`);
          chk(a.primaries.length === 1, `primary label constant ${JSON.stringify(a.primaries)}`);
          chk(!a.backToLoading, 'dock never returns to skeleton');
          chk(a.dockSeq.filter((x) => x.startsWith('buttons')).length === 1, `one button set only ${JSON.stringify(a.dockSeq)}`);
          if (cache === 'cold') chk(a.dockSeq.includes('loading'), `dock shows a skeleton first ${JSON.stringify(a.dockSeq)}`);
          chk(ctxBelow === true, 'context card under the strip');
          chk(ctxCheck.visit && ctxCheck.queue && ctxCheck.problems, `context card lines ${JSON.stringify(ctxCheck)} "${t}"`);
          if (ax) chk(ax.length === 0, `axe ${JSON.stringify(ax)}`);
          chk(writes() === 0, 'no writes');
        }
        await ctx.close();
      }
    }
    record({ kind: 'v7-matrix-summary', project: proj, fails });
    note('fails', fails);
  });

  test('BUG-0087 tap guard: taps within 500 ms of the skeleton -> buttons change are ignored; after 500 ms they work', async ({ browser, theme }, info) => {
    test.skip(!/390x844-light|360x800-dark/.test(info.project.name), 'two projects');
    test.setTimeout(300_000);
    const proj = info.project.name.replace('phone-', '');
    for (const p of PATIENTS) {
      for (const delay of [60, 250, 450, 650]) {
        const { ctx, page, writes } = await newCtx(browser, info, theme);
        await page.goto(`${SPA_PATH}/settings`);
        await page.locator('main').first().waitFor({ timeout: 60_000 });
        // in-page: when the button row appears, click the primary after `delay` ms (real click event through React)
        await page.evaluate((d) => {
          const w = window as any;
          w.__tap = null;
          const mo = new MutationObserver(() => {
            const db = document.querySelector('[data-testid="action-dock"]');
            if (!db || w.__tapArmed) return;
            w.__tapArmed = performance.now();
            mo.disconnect();
            setTimeout(() => {
              const bs = [...db.querySelectorAll('button')];
              const b = bs[bs.length - 1] as HTMLButtonElement | undefined;
              w.__tap = { at: Math.round(performance.now() - w.__tapArmed), label: b?.innerText.trim(), settling: db.getAttribute('data-settling') };
              b?.click();
              setTimeout(() => {
                w.__tap.dialog = [...document.querySelectorAll('[role="dialog"]')].filter((x) => (x as HTMLElement).getBoundingClientRect().height > 0).map((x) => x.getAttribute('aria-label') || (x as HTMLElement).innerText.slice(0, 30));
              }, 700);
            }, d);
          });
          mo.observe(document.body, { subtree: true, childList: true });
        }, delay);
        await spaNav(page, `/patient/${p.uuid}/summary`);
        await page.waitForFunction(() => (window as any).__tap?.dialog !== undefined, null, { timeout: 60_000 });
        const tap = await page.evaluate(() => (window as any).__tap);
        const opened = tap.dialog.length > 0;
        const row = { kind: 'v7-tapguard', patient: p.key, project: proj, delay, ...tap, opened, writes: writes() };
        note(`tapguard-${p.key}-${delay}`, row);
        record(row);
        if (delay < 500) expect.soft(opened, `${p.key} tap at +${tap.at} ms on "${tap.label}" ignored`).toBe(false);
        else expect.soft(opened, `${p.key} tap at +${tap.at} ms on "${tap.label}" opens its sheet`).toBe(true);
        expect(writes()).toBe(0);
        await ctx.close();
      }
      // a real Playwright tap as soon as the row is visible
      const { ctx, page } = await newCtx(browser, info, theme);
      await page.goto(`${SPA_PATH}/settings`);
      await page.locator('main').first().waitFor({ timeout: 60_000 });
      await spaNav(page, `/patient/${p.uuid}/summary`);
      const dock = page.locator('[data-testid="action-dock"]');
      await dock.waitFor({ timeout: 60_000 });
      const t1 = Date.now();
      await dock.locator('button').last().tap({ timeout: 2000 }).catch(() => undefined);
      const tappedAfter = Date.now() - t1;
      await page.waitForTimeout(700);
      const opened = await page.locator('[role="dialog"]:visible').count();
      record({ kind: 'v7-tapguard-real', patient: p.key, project: proj, tappedAfter, opened });
      note(`tapguard-real-${p.key}`, { tappedAfter, opened });
      if (tappedAfter < 400) expect.soft(opened, `${p.key} real tap ${tappedAfter} ms after the row appeared is ignored`).toBe(0);
      await ctx.close();
    }
  });

  test('BUG-0087 guardian line in the context card (child, LAN) + axe', async ({ browser, theme }, info) => {
    const { ctx, page, writes } = await newCtx(browser, info, theme);
    await page.goto(`${SPA_PATH}/patient/${CHILD.uuid}/summary`);
    await page.locator('[data-testid="action-dock"]').waitFor({ timeout: 60_000 });
    await page.waitForTimeout(3000);
    const g = await page.evaluate(() => {
      const s = document.querySelector('section[aria-labelledby="amrs-safety-heading"]') as HTMLElement;
      const c = document.querySelector('[data-testid="summary-context"]') as HTMLElement | null;
      return { stripBottom: Math.round(s.getBoundingClientRect().bottom), ctxTop: c ? Math.round(c.getBoundingClientRect().top) : null, text: c?.innerText.replace(/\n+/g, ' / ') ?? null };
    });
    const ax = await axe(page);
    const proj = info.project.name.replace('phone-', '');
    const file = await shot(page, `child-context-${proj}`);
    record({ kind: 'v7-child', project: proj, ...g, axe: ax, shot: file, writes: writes() });
    note(`child-${proj}`, { ...g, axe: ax });
    expect.soft(g.text ?? '', 'guardian / parent line in the context card').toMatch(/guardian|parent|mother|father|link/i);
    expect.soft((g.ctxTop ?? 0) >= g.stripBottom - 1, 'context card under the strip').toBe(true);
    expect.soft(ax, 'axe clean').toEqual([]);
    await ctx.close();
  });
});

test.describe('ui-tester verify7 BUG-0087 warm revisits @uitester @verify7', () => {
  test('BUG-0087 warm revisits on slow 3G: the dock never goes back to its skeleton once buttons showed', async ({ browser, theme }, info) => {
    test.skip(!/360x800-light|390x844-light/.test(info.project.name), 'two projects');
    test.setTimeout(900_000);
    const proj = info.project.name.replace('phone-', '');
    const n = Number(process.env.V7_REVISITS ?? '5');
    for (const p of PATIENTS) {
      const { ctx, page, writes } = await newCtx(browser, info, theme);
      await page.goto(`${SPA_PATH}/settings`);
      await page.locator('main').first().waitFor({ timeout: 60_000 });
      const cdp = await ctx.newCDPSession(page);
      await cdp.send('Network.enable');
      await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 2000, downloadThroughput: (400 * 1024) / 8, uploadThroughput: (400 * 1024) / 8 });
      await page.waitForTimeout(3000);
      for (let i = 0; i <= n; i++) {
        if (i > 0) {
          await spaNav(page, '/settings');
          await page.waitForFunction(() => location.pathname.endsWith('/settings') && !document.querySelector('section[aria-labelledby="amrs-safety-heading"]'), null, { timeout: 60_000 });
          await page.waitForTimeout(2500);
        }
        await startSampler(page);
        await spaNav(page, `/patient/${p.uuid}/summary`);
        await page.waitForTimeout(i === 0 ? 22_000 : 15_000);
        const { samples } = await stopSampler(page);
        const a = analyse(samples);
        const row = { kind: 'v7-revisit', patient: p.key, project: proj, i, dockSeqT: a.dockSeqT, backToLoading: a.backToLoading, primaries: a.primaries, stripMovesAll: a.stripMovesAll, writes: writes() };
        note(`revisit-${p.key}-${i}`, row);
        record(row);
        if (a.backToLoading) await shot(page, `revisit-${p.key}-${i}-${proj}`);
        if (i > 0) expect.soft(a.backToLoading, `${p.key} revisit ${i}: dock never returns to the skeleton ${JSON.stringify(a.dockSeqT)}`).toBe(false);
      }
      await ctx.close();
    }
  });
});
