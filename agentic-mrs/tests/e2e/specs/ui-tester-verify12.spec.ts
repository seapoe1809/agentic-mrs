/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * ui-tester, verification round 12 (combined bundle live 2026-12-16T09:42Z, frontend recreated, gateway :80 + :8443 h2):
 *  - TASK-0051 part 1: `summary?open=visit-summary|discharge-summary|admit` sheet skeleton on a slow-3G cold full load
 *    (CLS, safety strip still, one announcement, no second slide-in, reduced motion), close before load, cold-start
 *    Back stack (sheet, notes/new), menu-opened sheet + X then one Back.
 *  - TASK-0051 part 2: Back closes the top sheet (Start visit, Send to…, menu drawer, admit), discharge "course" leave
 *    guard on X / scrim / drag-down / Escape / Back / reload, ward discharge summary, failed active-visit read + Try again.
 *  - BUG-0097 tab labels ("Ask"), BUG-0098 identity card at 200 % / 100 %.
 *  - TASK-0055 loader timing, 200 % text on the loader, desktop chart styled, /spa/home on a phone.
 * Writes: aborted and counted, except the discharge course "Save to chart" on a Zzva patient created here (voided by
 * the cleanup test). Synthetic (Synthea / generated) patients only. Artifacts: artifacts/ut-verify12.
 */
import * as fs from 'fs';
import * as path from 'path';
import { ARTIFACTS, AxeBuilder, BASE, LOCATION, REST, adminApi, expect, signIn, test, type BrowserContext, type Page } from '../fixtures';

const OUT = path.join(ARTIFACTS, 'ut-verify12');
const SPA_PATH = '/openmrs/spa/agenticmrs';
const PORT = BASE.startsWith('https') ? 'h2' : 'http1';
const SHAMIKA = '04719978-b3c0-4520-ace1-7976fb167e42'; // active visit + queue entry
const GIGI = 'fa48f468-eb4e-475a-80db-7678adc2e2c7'; // no active visit
const CRITK = 'e508fa15-1060-4ba9-94cf-405d743e17e4'; // Test Scenario-CritK (allergy alert)
const DENNIS = '0ff1d54c-091e-4d01-9df2-ca1369f23f3e'; // longest Synthea name (34 chars)
const WARD = '184ac7d9-225a-41f8-bac7-c87b1327e1b0';
const OPENMRS_ID = '05a29f94-c0ed-11e2-94be-8c13b969e334';
const IDGEN_SOURCE = '8549f706-7e85-4c1d-9424-217d50a2988b';
const FACILITY_VISIT = '7b0f5697-27e3-40c4-8bae-f4049abfb4ed';
const ZZ_FILE = path.join(OUT, 'zzva.json');

const spki = process.env.H2_SPKI;
test.use({ ignoreHTTPSErrors: true, ...(spki ? { launchOptions: { args: [`--ignore-certificate-errors-spki-list=${spki}`] } } : {}) });

const note = (k: string, v: unknown) => console.log(`UTV12 ${k} ${typeof v === 'string' ? v : JSON.stringify(v)}`);
const record = (row: Record<string, unknown>) => {
  fs.mkdirSync(OUT, { recursive: true });
  fs.appendFileSync(path.join(OUT, 'results.jsonl'), JSON.stringify({ at: new Date().toISOString(), port: PORT, ...row }) + '\n');
};
async function shot(page: Page, name: string, cdp = false) {
  const file = path.join(OUT, 'screens', `${name}.png`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (cdp) {
    const s = await page.context().newCDPSession(page);
    fs.writeFileSync(file, Buffer.from((await s.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
  } else await page.screenshot({ path: file }).catch(() => undefined);
  return path.relative(path.join(__dirname, '..', '..', '..'), file);
}
async function axe(page: Page) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  return r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`);
}
function zz(): { long: string; visitPt: string; visit: string; longName: string } {
  return JSON.parse(fs.readFileSync(ZZ_FILE, 'utf8'));
}

interface Opts {
  vp?: { width: number; height: number };
  theme?: 'light' | 'dark';
  reducedMotion?: 'reduce' | 'no-preference';
  allowWritesFor?: string;
}
async function newCtx(browser: any, info: any, o: Opts = {}) {
  const vp = o.vp ?? info.project.use.viewport;
  const theme = o.theme ?? ((info.project.metadata?.theme as string) === 'dark' ? 'dark' : 'light');
  const ctx: BrowserContext = await browser.newContext({ viewport: vp, isMobile: true, hasTouch: true, deviceScaleFactor: 2, serviceWorkers: 'block', ignoreHTTPSErrors: true, baseURL: `${BASE}/`, colorScheme: theme, reducedMotion: o.reducedMotion ?? 'no-preference' });
  await ctx.addInitScript((th) => {
    try {
      window.localStorage.setItem('agenticmrs.theme', th);
    } catch {
      /* none */
    }
  }, theme);
  await signIn(ctx, 'admin');
  const page = await ctx.newPage();
  const writes: Array<string> = [];
  await page.route('**/ws/**', (r) => {
    const u = r.request().url();
    const read = r.request().method() === 'GET' || /\/session(\?|$)|appointments\/search|conceptreferences/.test(u);
    if (read) return r.fallback();
    const body = r.request().postData() ?? '';
    if (o.allowWritesFor && (u.includes(o.allowWritesFor) || body.includes(o.allowWritesFor))) {
      writes.push(`ALLOWED ${r.request().method()} ${u.replace(/^.*\/ws\//, '')}`);
      return r.fallback();
    }
    writes.push(`${r.request().method()} ${u.replace(/^.*\/ws\//, '')}`);
    return r.abort();
  });
  return { ctx, page, writes, theme };
}
async function slow3g(ctx: BrowserContext, page: Page) {
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 2000, downloadThroughput: (400 * 1024) / 8, uploadThroughput: (400 * 1024) / 8 });
  return cdp;
}
async function fast(cdp: any) {
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
}
const spaNav = async (page: Page, p: string) =>
  page.evaluate((u) => {
    const idx = ((window.history.state as { idx?: number } | null)?.idx ?? 0) + 1;
    window.history.pushState({ usr: null, key: Math.random().toString(36).slice(2, 10), idx }, '', u);
    window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
  }, `${SPA_PATH}${p}`);
const where = (page: Page) => page.url().replace(/^.*\/spa\/agenticmrs/, '').replace(/^data:.*/, 'LEFT(data:)').replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, 'P');
async function back(page: Page) {
  await page.goBack({ timeout: 5000, waitUntil: 'commit' }).catch(() => undefined);
  await page.waitForTimeout(1200);
}
async function stripReady(page: Page, timeout = 60_000) {
  await page.waitForFunction(() => {
    const s = document.querySelector('section[aria-labelledby="amrs-safety-heading"]');
    return Boolean(s && !s.querySelector('[data-testid="section-skeleton"]'));
  }, null, { timeout, polling: 100 });
}
const visibleDialogs = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('[role="dialog"]')]
      .filter((d) => (d as HTMLElement).getBoundingClientRect().height > 0)
      .map((d) => (document.getElementById(d.getAttribute('aria-labelledby') ?? '')?.textContent ?? d.getAttribute('aria-label') ?? '').trim()),
  );

/** 200 % text: every element's computed font size doubled (WCAG 1.4.4, the suite's method). */
async function doubleText(page: Page, sel = 'body *') {
  await page.evaluate((s) => {
    const els = [...document.querySelectorAll<HTMLElement>(s)];
    const sizes = els.map((e) => parseFloat(getComputedStyle(e).fontSize));
    els.forEach((e, i) => e.style.setProperty('font-size', `${sizes[i] * 2}px`, 'important'));
  }, sel);
  await page.waitForTimeout(900);
}

// --------------------------------------------------------------------------------------------- deep-link sheet recorder
const DL_WATCH = () => {
  const w = window as any;
  if (w.__d) return;
  w.__d = { dialogs: [], gone: [], status: [], busy: [], samples: [], ls: [] };
  const now = () => Math.round(performance.now());
  const seen = new WeakSet<Element>();
  const seenSt = new WeakMap<Element, string>();
  try {
    new PerformanceObserver((l) => {
      for (const e of l.getEntries() as any[]) w.__d.ls.push({ t: Math.round(e.startTime), v: Number(e.value.toFixed(5)), input: e.hadRecentInput, src: (e.sources ?? []).map((s: any) => `${s.node?.nodeName ?? '?'}.${String(s.node?.className ?? '').slice(0, 40)} ${Math.round(s.previousRect.y)}->${Math.round(s.currentRect.y)}`) });
    }).observe({ type: 'layout-shift', buffered: true });
  } catch {
    /* none */
  }
  const titleOf = (d: Element) => (document.getElementById(d.getAttribute('aria-labelledby') ?? '')?.textContent ?? '').trim();
  let lastBusy: boolean | null = null;
  let lastCount = 0;
  const check = () => {
    const ds = [...document.querySelectorAll('[role="dialog"]')];
    ds.forEach((d) => {
      if (seen.has(d)) return;
      seen.add(d);
      const cs = getComputedStyle(d);
      const scrim = d.previousElementSibling as HTMLElement | null;
      const r = d.getBoundingClientRect();
      w.__d.dialogs.push({
        t: now(),
        title: titleOf(d),
        anim: cs.animationName,
        dur: cs.animationDuration,
        still: /still/.test(String((d as HTMLElement).className)),
        scrimAnim: scrim && scrim.getAttribute('data-testid') === 'sheet-scrim' ? getComputedStyle(scrim).animationName : null,
        placeholder: Boolean(d.querySelector('[data-testid="sheet-loading-status"]')),
        skel: Boolean(d.querySelector('[data-testid="sheet-skeleton"]')),
        failed: Boolean(d.querySelector('[data-testid="sheet-failed"]')),
        rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)],
        footer: [...d.querySelectorAll('button')].map((b) => `${(b.textContent ?? '').trim() || b.getAttribute('aria-label')}${(b as HTMLButtonElement).disabled ? '(off)' : ''}`).slice(0, 6),
        kicker: (d.querySelector('[class*="label"]')?.textContent ?? '').trim(),
      });
    });
    if (ds.length === 0 && lastCount > 0) w.__d.gone.push(now());
    lastCount = ds.length;
    document.querySelectorAll('[data-testid="sheet-loading-status"]').forEach((s) => {
      const txt = (s.textContent ?? '').trim();
      const prev = seenSt.get(s);
      if (prev === undefined) {
        seenSt.set(s, txt);
        w.__d.status.push({ t: now(), ev: 'insert', txt });
      } else if (prev !== txt) {
        seenSt.set(s, txt);
        w.__d.status.push({ t: now(), ev: 'change', from: prev, txt });
      }
    });
    const busy = Boolean(document.querySelector('[role="dialog"] > [aria-busy="true"]'));
    if (busy !== lastBusy) {
      w.__d.busy.push({ t: now(), busy });
      lastBusy = busy;
    }
  };
  const start = () => {
    new MutationObserver(check).observe(document, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['aria-busy', 'class'] });
    setInterval(() => {
      check();
      const d = [...document.querySelectorAll('[role="dialog"]')].find((x) => (x as HTMLElement).getBoundingClientRect().height > 0) as HTMLElement | undefined;
      const s = document.querySelector('section[aria-labelledby="amrs-safety-heading"]') as HTMLElement | null;
      const boot = document.getElementById('amrs-boot');
      let hit: boolean | null = null;
      let shimmer = 0;
      if (d) {
        const r = d.getBoundingClientRect();
        const e = document.elementFromPoint(r.left + r.width / 2, Math.min(window.innerHeight - 5, r.top + 40));
        hit = Boolean(e && d.contains(e));
        d.querySelectorAll('[data-testid="sheet-skeleton"] *').forEach((x) => {
          const cs = getComputedStyle(x);
          if (cs.animationName !== 'none' && parseFloat(cs.animationDuration) > 0) shimmer++;
        });
      }
      const dr = d ? { top: d.offsetTop, height: d.offsetHeight } : undefined;
      let sl: number | null = null;
      if (s && s.getBoundingClientRect().height > 0) {
        sl = 0;
        let e: HTMLElement | null = s;
        while (e) {
          sl += e.offsetTop;
          e = e.offsetParent as HTMLElement | null;
        }
        let p: HTMLElement | null = s.parentElement;
        while (p) {
          sl -= p.scrollTop;
          p = p.parentElement;
        }
      }
      w.__d.samples.push({
        t: now(),
        dlg: d ? `${titleOf(d)}${d.querySelector('[data-testid="sheet-skeleton"]') ? '[skel]' : d.querySelector('[data-testid="sheet-failed"]') ? '[failed]' : ''}` : null,
        dlgRect: dr ? [Math.round(dr.top), Math.round(dr.height)] : null,
        hit,
        shimmer,
        focusIn: d ? d.contains(document.activeElement) : null,
        strip: sl === null ? null : Math.round(sl),
        stripRect: s && s.getBoundingClientRect().height > 0 ? Math.round(s.getBoundingClientRect().top) : null,
        stripSkel: s ? Boolean(s.querySelector('[data-testid="section-skeleton"]')) : null,
        boot: Boolean(boot && boot.getBoundingClientRect().height > 0),
      });
    }, 100);
  };
  if (document.documentElement) start();
  else document.addEventListener('readystatechange', start, { once: true });
};
const dlData = (page: Page) => page.evaluate(() => (window as any).__d);
const isReal = (d: any) => !d.placeholder && !d.skel && !d.failed;

function analyseDeepLink(d: any, wantTitle: string) {
  const dialogs = d.dialogs.filter((x: any) => x.title === wantTitle);
  const first = dialogs[0] ?? null;
  const real = dialogs.find(isReal) ?? null;
  const later = dialogs.slice(1);
  const slideIns = later.filter((x: any) => x.anim !== 'none' && parseFloat(x.dur) > 0 && !x.still);
  const rects = [...new Set(d.samples.filter((s: any) => s.dlgRect && s.dlg?.startsWith(wantTitle)).map((s: any) => s.dlgRect.join('+')))];
  const strips = d.samples.filter((s: any) => s.strip !== null);
  const stripTops = [...new Set(strips.map((s: any) => s.strip))];
  const announcements = d.status.filter((s: any) => s.ev === 'change' && s.txt);
  const quietInserts = d.status.filter((s: any) => s.ev === 'insert' && s.txt);
  const ls = d.ls.filter((x: any) => !x.input);
  const cls = Number(ls.reduce((a: number, b: any) => a + b.v, 0).toFixed(4));
  const firstVisible = d.samples.find((s: any) => s.dlg?.startsWith(wantTitle) && s.hit) ?? null;
  const bootGone = d.samples.find((s: any, i: number) => i > 0 && !s.boot && d.samples[i - 1].boot)?.t ?? null;
  const gapsBeforeReal = real ? d.gone.filter((t: number) => first && t > first.t && t < real.t) : d.gone;
  const busySeq = d.busy.map((b: any) => `${b.t}:${b.busy}`);
  const busyOffAfterReal = real ? d.busy.filter((b: any) => b.t >= real.t - 150).some((b: any) => b.busy === false) || !d.busy.length || d.busy[d.busy.length - 1].busy === false : null;
  const shimmerMax = Math.max(0, ...d.samples.map((s: any) => s.shimmer));
  const focusAtEnd = d.samples.length ? d.samples[d.samples.length - 1].focusIn : null;
  return {
    firstMs: first?.t ?? null,
    firstVisibleMs: firstVisible?.t ?? null,
    realMs: real?.t ?? null,
    bootGoneMs: bootGone,
    dialogs: dialogs.map((x: any) => ({ t: x.t, anim: x.anim, dur: x.dur, still: x.still, scrim: x.scrimAnim, ph: x.placeholder, skel: x.skel, rect: x.rect.join(','), footer: x.footer, kicker: x.kicker })),
    otherDialogs: d.dialogs.filter((x: any) => x.title !== wantTitle).map((x: any) => `${x.t}:${x.title}`),
    slideIns: slideIns.length,
    firstAnim: first ? `${first.anim} ${first.dur}` : null,
    rects,
    stripTops,
    stripFirst: strips[0]?.t ?? null,
    announcements: announcements.map((a: any) => `${a.t}:${a.txt}`),
    quietInserts: quietInserts.map((a: any) => `${a.t}:${a.txt}`),
    cls,
    ls: ls.slice(0, 8),
    gapsBeforeReal,
    busySeq,
    busyOffAfterReal,
    shimmerMax,
    focusAtEnd,
  };
}

// =============================================================================================== setup / cleanup (Zzva)
test.describe('ui-tester verify12 data @verify12 @v12data', () => {
  test('setup: Zzva patients (one with a 3-line name, one with an active visit)', async ({}, info) => {
    test.skip(!/390x844-light/.test(info.project.name), 'one project');
    if (fs.existsSync(ZZ_FILE)) {
      note('zz-existing', zz());
      return;
    }
    const api = await adminApi();
    const mk = async (given: string, family: string, middle?: string) => {
      const oid = (await (await api.post(`${REST}/idgen/identifiersource/${IDGEN_SOURCE}/identifier`, { data: {} })).json()).identifier;
      const r = await api.post(`${REST}/patient`, {
        data: { person: { names: [{ givenName: given, middleName: middle, familyName: family }], gender: 'F', birthdate: '1979-03-11' }, identifiers: [{ identifier: oid, identifierType: OPENMRS_ID, location: LOCATION, preferred: true }] },
      });
      expect(r.ok(), `patient ${r.status()} ${await r.text()}`).toBeTruthy();
      return (await r.json()).uuid as string;
    };
    const sfx = String(Date.now()).slice(-5);
    const longName = `Zzva Maximiliana-Evangelina Featherstonehaugh-Wolfeschlegel${sfx}`;
    const long = await mk('Zzva', `Featherstonehaugh-Wolfeschlegel${sfx}`, 'Maximiliana-Evangelina');
    const visitPt = await mk('Zzva', `Course${sfx}`);
    const vr = await api.post(`${REST}/visit`, { data: { patient: visitPt, visitType: FACILITY_VISIT, location: LOCATION, startDatetime: new Date(Date.now() - 600_000).toISOString().replace('Z', '+0000') } });
    expect(vr.ok(), `visit ${vr.status()}`).toBeTruthy();
    const visit = (await vr.json()).uuid;
    fs.mkdirSync(OUT, { recursive: true });
    fs.writeFileSync(ZZ_FILE, JSON.stringify({ long, visitPt, visit, longName }, null, 1));
    note('zz', { long, visitPt, visit, longName });
    record({ kind: 'zz-created', long, visitPt, visit, longName });
    await api.dispose();
  });

  test('cleanup: void the Zzva patients (encounters, visit, patient)', async ({}, info) => {
    test.skip(!process.env.V12_CLEANUP || !/390x844-light/.test(info.project.name), 'V12_CLEANUP=1, one project');
    if (!fs.existsSync(ZZ_FILE)) return;
    const z = zz();
    const api = await adminApi();
    const out: Record<string, unknown> = {};
    for (const p of [z.long, z.visitPt]) {
      const encs = (await (await api.get(`${REST}/encounter?patient=${p}&v=custom:(uuid)`)).json()).results ?? [];
      for (const e of encs) await api.delete(`${REST}/encounter/${e.uuid}?reason=ui-tester+verify12+cleanup`).catch(() => undefined);
      const visits = (await (await api.get(`${REST}/visit?patient=${p}&includeInactive=true&v=custom:(uuid)`)).json()).results ?? [];
      for (const v of visits) {
        await api.post(`${REST}/visit/${v.uuid}`, { data: { stopDatetime: new Date().toISOString().replace('Z', '+0000') } }).catch(() => undefined);
        await api.delete(`${REST}/visit/${v.uuid}?reason=ui-tester+verify12+cleanup`).catch(() => undefined);
      }
      const q = (await (await api.get(`${REST}/queue-entry?isEnded=false&patient=${p}&v=custom:(uuid)`)).json()).results ?? [];
      for (const e of q) await api.delete(`${REST}/queue-entry/${e.uuid}?reason=ui-tester+verify12+cleanup`).catch(() => undefined);
      const d = await api.delete(`${REST}/patient/${p}?reason=ui-tester+verify12+cleanup`);
      out[p] = { encounters: encs.length, visits: visits.length, queue: q.length, voidStatus: d.status() };
    }
    record({ kind: 'zz-voided', ...out });
    note('zz-voided', out);
    fs.renameSync(ZZ_FILE, ZZ_FILE.replace('.json', `.voided-${Date.now()}.json`));
    await api.dispose();
  });
});

// ===================================================================================== TASK-0051 part 1: deep-link skeleton
test.describe('ui-tester verify12 TASK-0051 deep-link skeleton @verify12 @v12dl', () => {
  test('?open= sheets on a slow-3G cold full load: skeleton in place, one announcement, no second slide-in, CLS, strip still', async ({ browser }, info) => {
    test.skip(!/390x844-light|360x800-dark/.test(info.project.name), 'two projects');
    test.setTimeout(1_800_000);
    const proj = info.project.name.replace('phone-', '');
    const runs: Array<{ open: string; title: string; rm: 'reduce' | 'no-preference' }> = [
      { open: 'visit-summary', title: 'Visit summary', rm: 'no-preference' },
      { open: 'discharge-summary', title: 'Discharge summary', rm: 'no-preference' },
      { open: 'admit', title: 'Admit to ward', rm: 'no-preference' },
      { open: 'visit-summary', title: 'Visit summary', rm: 'reduce' },
    ].filter((r) => !process.env.V12_OPENS || process.env.V12_OPENS.split(',').includes(`${r.open}${r.rm === 'reduce' ? '-rm' : ''}`)) as any;
    for (const r of runs) {
     for (let attempt = 1; attempt <= 3; attempt++) {
      const { ctx, page, writes } = await newCtx(browser, info, { reducedMotion: r.rm });
      const netChanged: Array<string> = [];
      page.on('requestfailed', (q) => {
        if (/NETWORK_CHANGED/.test(q.failure()?.errorText ?? '')) netChanged.push(q.url().replace(/^.*\//, ''));
      });
      try {
        await page.addInitScript(`(${DL_WATCH.toString()})()`);
        const cdp = await slow3g(ctx, page);
        const tag = `dl-${r.open}${r.rm === 'reduce' ? '-rm' : ''}-${proj}`;
        await page.goto(`${SPA_PATH}/patient/${SHAMIKA}/summary?open=${r.open}`, { waitUntil: 'commit', timeout: 120_000 });
        // a screenshot of the skeleton when it first shows
        let skelShot: string | null = null;
        const sawSkel = await page
          .waitForFunction((t) => (window as any).__d?.samples?.some((s: any) => s.dlg === `${t}[skel]` && s.hit), r.title, { timeout: 150_000, polling: 200 })
          .then(() => true)
          .catch(() => false);
        if (sawSkel) skelShot = await shot(page, `${tag}-skeleton`, true);
        await page
          .waitForFunction((t) => (window as any).__d?.dialogs?.some((x: any) => x.title === t && !x.placeholder && !x.skel && !x.failed), r.title, { timeout: 150_000, polling: 200 })
          .catch(() => undefined);
        await page.waitForTimeout(4000);
        const realShot = await shot(page, `${tag}-real`, true);
        const d = await dlData(page);
        const a = analyseDeepLink(d, r.title);
        const url = where(page);
        if (a.firstMs === null && netChanged.length && attempt < 3) {
          // test-environment artefact: another container started on the host network (Chromium ERR_NETWORK_CHANGED)
          record({ kind: 'v12-deeplink-env-retry', open: r.open, reducedMotion: r.rm, project: proj, attempt, netChanged });
          note('env-retry', { open: r.open, attempt, netChanged });
          continue;
        }
        const ax = await axe(page).catch((e) => [`axe failed ${e}`]);
        const row = { kind: 'v12-deeplink', open: r.open, reducedMotion: r.rm, project: proj, ...a, url, axe: ax, writes, shots: [skelShot, realShot] };
        note(tag, row);
        record(row);
        const chk = (ok: boolean, what: string) => expect.soft(ok, `${tag}: ${what}`).toBe(true);
        chk(a.firstMs !== null && a.dialogs[0]?.skel === true, `a skeleton dialog first ${JSON.stringify(a.dialogs[0])}`);
        chk(a.realMs !== null, 'real sheet arrived');
        chk(a.rects.length <= 1, `same box skeleton -> real ${JSON.stringify(a.rects)}`);
        chk(a.cls <= 0.1, `CLS ${a.cls} ${JSON.stringify(a.ls)}`);
        chk(a.stripTops.length <= 1, `strip never moves ${JSON.stringify(a.stripTops)}`);
        chk(a.announcements.length === 1, `one announcement ${JSON.stringify(a.announcements)} quiet ${JSON.stringify(a.quietInserts)}`);
        chk(a.slideIns === 0, `no second slide-in ${JSON.stringify(a.dialogs)}`);
        chk(a.gapsBeforeReal.length === 0, `no gap between skeleton and sheet ${JSON.stringify(a.gapsBeforeReal)}`);
        // busy samples before the first dialog are 'false' (nothing on screen): from the skeleton to the swap it must be true
        const busyFromSkel = a.busySeq.filter((b: string) => a.firstMs !== null && Number(b.split(':')[0]) >= a.firstMs);
        chk(busyFromSkel.length >= 2 && busyFromSkel[0].endsWith('true') && busyFromSkel[busyFromSkel.length - 1].endsWith('false') && a.realMs !== null && Math.abs(Number(busyFromSkel[busyFromSkel.length - 1].split(':')[0]) - a.realMs) <= 150, `aria-busy true until swap ${JSON.stringify(a.busySeq)}`);
        chk(a.focusAtEnd === true, 'focus in the sheet at the end');
        if (r.rm === 'reduce') {
          chk(a.shimmerMax === 0, `no shimmer (${a.shimmerMax} animated)`);
          chk(a.dialogs.every((x: any) => x.anim === 'none' || parseFloat(x.dur) < 0.01), `no slide ${JSON.stringify(a.dialogs.map((x: any) => x.anim + ' ' + x.dur))}`);
        }
        chk(ax.length === 0, `axe ${JSON.stringify(ax)}`);
        chk(writes.length === 0, `no writes ${JSON.stringify(writes)}`);
        await fast(cdp).catch(() => undefined);
        break;
      } finally {
        await ctx.close();
      }
     }
    }
  });

  test('close the skeleton before the sheet arrives: link dropped, nothing opens later', async ({ browser }, info) => {
    test.skip(!/390x844-light|360x800-dark/.test(info.project.name), 'two projects');
    test.setTimeout(600_000);
    const proj = info.project.name.replace('phone-', '');
    for (const stage of ['shell', 'summary'] as const) {
      const { ctx, page, writes } = await newCtx(browser, info);
      try {
        await page.addInitScript(`(${DL_WATCH.toString()})()`);
        await slow3g(ctx, page);
        await page.goto(`${SPA_PATH}/patient/${SHAMIKA}/summary?open=visit-summary`, { waitUntil: 'commit', timeout: 120_000 });
        // 'shell' = close as soon as the skeleton is visible; 'summary' = once the strip has painted (summary mounted)
        await page.waitForFunction(() => (window as any).__d?.samples?.some((s: any) => s.dlg === 'Visit summary[skel]' && s.hit), null, { timeout: 150_000, polling: 100 });
        if (stage === 'summary') await page.waitForFunction(() => (window as any).__d?.samples?.some((s: any) => s.dlg === 'Visit summary[skel]' && s.strip !== null && s.stripSkel === false), null, { timeout: 150_000, polling: 100 }).catch(() => undefined);
        const stillSkel = await page.evaluate(() => Boolean(document.querySelector('[role="dialog"] [data-testid="sheet-skeleton"]')));
        const closedAt = await page.evaluate(() => Math.round(performance.now()));
        await page.getByRole('dialog', { name: 'Visit summary' }).getByRole('button', { name: 'Close' }).click({ timeout: 10_000 });
        await page.waitForTimeout(500);
        const urlAfterClose = where(page);
        await stripReady(page, 150_000).catch(() => undefined);
        await page.waitForTimeout(20_000);
        const d = await dlData(page);
        const after = d.dialogs.filter((x: any) => x.t > closedAt + 100);
        const vis = await visibleDialogs(page);
        const row = { kind: 'v12-close-early', stage, project: proj, stillSkelWhenClosed: stillSkel, closedAt, urlAfterClose, urlEnd: where(page), dialogsAfter: after.map((x: any) => `${x.t}:${x.title}`), visibleAtEnd: vis, writes, shot: await shot(page, `close-early-${stage}-${proj}`) };
        note(`close-early-${stage}`, row);
        record(row);
        expect.soft(stillSkel, `${stage}: closed while still the skeleton`).toBe(true);
        expect.soft(/open=/.test(row.urlEnd), `${stage}: link dropped ${row.urlEnd}`).toBe(false);
        expect.soft(after.length, `${stage}: nothing opens later ${JSON.stringify(row.dialogsAfter)}`).toBe(0);
        expect.soft(vis, `${stage}: no dialog at the end`).toEqual([]);
        expect(writes).toEqual([]);
      } finally {
        await ctx.close();
      }
    }
  });
});

// ======================================================================================== TASK-0051 cold-start Back stack
test.describe('ui-tester verify12 TASK-0051 cold-start Back @verify12 @v12back', () => {
  test('cold start on summary?open=visit-summary, notes/new; menu-opened sheet + X then one Back', async ({ browser }, info) => {
    test.skip(!/390x844-light|360x800-dark/.test(info.project.name), 'two projects');
    test.setTimeout(900_000);
    const proj = info.project.name.replace('phone-', '');
    const rows: Array<Record<string, unknown>> = [];
    const chk = (ok: boolean, what: string) => expect.soft(ok, `${PORT}/${proj}: ${what}`).toBe(true);
    const start = async (p: string) => {
      const c = await newCtx(browser, info);
      await c.page.goto('data:text/html,<p>before the app</p>');
      await c.page.goto(`${SPA_PATH}${p}`, { timeout: 120_000 });
      return c;
    };
    // 1. sheet deep link, one tap first
    for (const touch of [true, false]) {
      const { ctx, page, writes } = await start(`/patient/${SHAMIKA}/summary?open=visit-summary`);
      const dlg = page.getByRole('dialog', { name: 'Visit summary' });
      await expect(dlg).toBeVisible({ timeout: 90_000 });
      await page.waitForFunction(() => !document.querySelector('[role="dialog"] [data-testid="sheet-skeleton"]'), null, { timeout: 60_000 });
      const hist = await page.evaluate(() => window.history.length);
      if (touch) await dlg.getByRole('heading', { name: 'Visit summary' }).click();
      const steps: Array<{ url: string; dialogs: Array<string> }> = [{ url: where(page), dialogs: await visibleDialogs(page) }];
      for (let i = 0; i < 3; i++) {
        await back(page);
        steps.push({ url: where(page), dialogs: await visibleDialogs(page) });
        if (steps[steps.length - 1].url.startsWith('LEFT')) break;
      }
      const row = { kind: 'v12-coldback-sheet', touch, project: proj, historyLength: hist, steps, writes };
      rows.push(row);
      note(`coldback-sheet-touch${touch}`, row);
      record(row);
      if (touch) {
        chk(steps[1]?.url === '/patient/P/summary' && steps[1].dialogs.length === 0, `Back 1 -> summary, sheet closed ${JSON.stringify(steps[1])}`);
        chk(steps[2]?.url === '/patients', `Back 2 -> patient list ${JSON.stringify(steps[2])}`);
        chk(steps[3]?.url?.startsWith('LEFT') === true, `Back 3 leaves ${JSON.stringify(steps[3])}`);
      }
      chk(writes.length === 0, 'no writes');
      await ctx.close();
    }
    // 2. notes/new cold start: typed -> prompt, text kept, Discard -> notes list; not typed -> notes -> summary -> patients
    for (const typed of [true, false]) {
      const { ctx, page, writes } = await start(`/patient/${SHAMIKA}/notes/new`);
      const subj = page.getByLabel('Subjective', { exact: true });
      await expect(subj).toBeVisible({ timeout: 90_000 });
      await subj.click();
      const steps: Array<Record<string, unknown>> = [];
      if (typed) {
        await subj.fill('verify12 cold-start text, never saved');
        await back(page);
        const prompt = page.getByRole('dialog', { name: 'Discard this note?' });
        const promptShown = await prompt.isVisible().catch(() => false);
        const kept = await subj.inputValue().catch(() => '<gone>');
        steps.push({ after: 'back', url: where(page), promptShown, kept });
        if (promptShown) {
          await prompt.getByRole('button', { name: 'Discard', exact: true }).click();
          await page.waitForTimeout(1500);
        }
        steps.push({ after: 'discard', url: where(page), dialogs: await visibleDialogs(page) });
        await back(page);
        steps.push({ after: 'back', url: where(page) });
        await back(page);
        steps.push({ after: 'back', url: where(page) });
        chk(promptShown && kept === 'verify12 cold-start text, never saved', `typed: prompt + text kept ${JSON.stringify(steps[0])}`);
        chk(steps[1].url === '/patient/P/notes', `Discard -> notes list ${JSON.stringify(steps[1])}`);
        chk(steps[2].url === '/patient/P/summary' && steps[3].url === '/patients', `then summary, patients ${JSON.stringify(steps.slice(2))}`);
      } else {
        for (let i = 0; i < 4; i++) {
          await back(page);
          steps.push({ after: 'back', url: where(page), dialogs: await visibleDialogs(page) });
          if (String(steps[steps.length - 1].url).startsWith('LEFT')) break;
        }
        chk(steps[0]?.url === '/patient/P/notes' && steps[1]?.url === '/patient/P/summary' && steps[2]?.url === '/patients' && String(steps[3]?.url).startsWith('LEFT'), `notes -> summary -> patients -> leaves ${JSON.stringify(steps)}`);
      }
      const row = { kind: 'v12-coldback-note', typed, project: proj, steps, writes };
      note(`coldback-note-typed${typed}`, row);
      record(row);
      chk(writes.length === 0, `no writes ${JSON.stringify(writes)}`);
      await ctx.close();
    }
    // 3. a sheet opened on top of the summary (menu "Admit to ward…"; visit summary pushed in-app as the assistant's
    //    finish target does: the menu has no visit-summary item) closed with X: one Back leaves the summary
    for (const how of ['admit-menu', 'visit-summary-push'] as const) {
      const { ctx, page, writes } = await newCtx(browser, info);
      await page.goto(`${SPA_PATH}/patients`, { timeout: 120_000 });
      await page.locator('main').first().waitFor({ timeout: 60_000 });
      await page.waitForTimeout(1000);
      await spaNav(page, `/patient/${SHAMIKA}/summary`);
      await stripReady(page);
      await page.waitForTimeout(1500);
      const title = how === 'admit-menu' ? 'Admit to ward' : 'Visit summary';
      if (how === 'admit-menu') {
        await page.getByTestId('menu-button').click();
        const menu = page.getByRole('navigation', { name: 'Menu' });
        await expect(menu).toBeVisible();
        await menu.getByRole('link', { name: /^Admit to ward/ }).or(menu.getByRole('button', { name: /^Admit to ward/ })).first().click();
      } else await spaNav(page, `/patient/${SHAMIKA}/summary?open=visit-summary`);
      const dlg = page.getByRole('dialog', { name: title });
      await expect(dlg).toBeVisible({ timeout: 30_000 });
      await page.waitForTimeout(1500);
      const steps: Array<Record<string, unknown>> = [{ after: 'open', url: where(page) }];
      await dlg.getByRole('button', { name: 'Close' }).first().click();
      await page.waitForTimeout(1200);
      steps.push({ after: 'X', url: where(page), dialogs: await visibleDialogs(page) });
      await back(page);
      steps.push({ after: 'back', url: where(page), dialogs: await visibleDialogs(page) });
      const row = { kind: 'v12-sheet-x-back', how, project: proj, steps, writes };
      note(`sheet-x-back-${how}`, row);
      record(row);
      chk(steps[1]?.url === '/patient/P/summary' && (steps[1]?.dialogs as Array<string>)?.length === 0, `${how}: X closes, stays on summary ${JSON.stringify(steps[1])}`);
      chk(steps[2]?.url === '/patients', `${how}: one Back leaves the summary ${JSON.stringify(steps[2])}`);
      chk(writes.length === 0, 'no writes');
      await ctx.close();
    }
  });
});

// ======================================================================================== TASK-0051 part 2: Back closes sheets
test.describe('ui-tester verify12 TASK-0051 part 2 @verify12 @v12p2', () => {
  test('Back closes the top sheet: Start visit, Send to…, menu drawer, admit; no flash of another screen', async ({ browser }, info) => {
    test.skip(!/390x844-light|360x800-dark/.test(info.project.name), 'two projects');
    test.setTimeout(900_000);
    const proj = info.project.name.replace('phone-', '');
    const chk = (ok: boolean, what: string) => expect.soft(ok, `${proj}: ${what}`).toBe(true);
    const cases: Array<{ key: string; patient: string; open: (page: Page) => Promise<string> }> = [
      {
        key: 'start-visit',
        patient: GIGI,
        open: async (page) => {
          await page.locator('[data-testid="action-dock"]').getByRole('button', { name: 'Start visit', exact: true }).click({ timeout: 30_000 });
          return 'Start a visit?';
        },
      },
      {
        key: 'send-to',
        patient: SHAMIKA,
        open: async (page) => {
          await page.getByTestId('chart-send-to').click({ timeout: 30_000 });
          await page.waitForTimeout(800);
          return (await visibleDialogs(page))[0] ?? '?';
        },
      },
      {
        key: 'menu',
        patient: SHAMIKA,
        open: async (page) => {
          await page.getByTestId('menu-button').click();
          await expect(page.getByRole('navigation', { name: 'Menu' })).toBeVisible();
          return 'MENU';
        },
      },
      {
        key: 'admit-menu',
        patient: SHAMIKA,
        open: async (page) => {
          await page.getByTestId('menu-button').click();
          const menu = page.getByRole('navigation', { name: 'Menu' });
          await menu.getByRole('link', { name: /^Admit/ }).or(menu.getByRole('button', { name: /^Admit/ })).first().click({ timeout: 10_000 });
          await page.waitForTimeout(1500);
          return (await visibleDialogs(page))[0] ?? '?';
        },
      },
    ];
    for (const c of cases) {
      const { ctx, page, writes } = await newCtx(browser, info);
      try {
        await page.goto(`${SPA_PATH}/patients`, { timeout: 120_000 });
        await page.locator('main').first().waitFor({ timeout: 60_000 });
        await page.waitForTimeout(1000);
        await spaNav(page, `/patient/${c.patient}/summary`);
        await stripReady(page);
        await page.waitForFunction(() => Boolean(document.querySelector('[data-testid="action-dock"] button')), null, { timeout: 30_000 }).catch(() => undefined);
        await page.waitForTimeout(1500);
        const urlBefore = where(page);
        const title = await c.open(page);
        const openShot = await shot(page, `p2-${c.key}-open-${proj}`);
        const menuOpen = async () => page.getByRole('navigation', { name: 'Menu' }).isVisible().catch(() => false);
        const openNow = c.key === 'menu' ? await menuOpen() : (await visibleDialogs(page)).includes(title);
        const urlOpen = where(page);
        // watch for a flash of another screen during the Back
        await page.evaluate(() => {
          const w = window as any;
          w.__paths = [location.pathname + location.search];
          w.__pathIv = setInterval(() => {
            const p = location.pathname + location.search;
            if (w.__paths[w.__paths.length - 1] !== p) w.__paths.push(p);
            const list = document.querySelector('main [data-testid="patient-list"], main input[type="search"]');
            if (list && !w.__paths.includes('LIST-DRAWN')) w.__paths.push('LIST-DRAWN');
          }, 16);
        });
        await back(page);
        const paths = await page.evaluate(() => {
          clearInterval((window as any).__pathIv);
          return ((window as any).__paths as Array<string>).map((p) => p.replace(/^.*\/spa\/agenticmrs/, '').replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, 'P'));
        });
        const after1 = { url: where(page), dialogs: await visibleDialogs(page), menu: await menuOpen() };
        await back(page);
        const after2 = { url: where(page), dialogs: await visibleDialogs(page) };
        const row = { kind: 'v12-p2-back', case: c.key, project: proj, title, openNow, urlBefore, urlOpen, paths, after1, after2, writes, shot: openShot };
        note(`p2-${c.key}`, row);
        record(row);
        chk(openNow, `${c.key}: opened (${title})`);
        chk(after1.url === urlBefore && after1.dialogs.length === 0 && !after1.menu, `${c.key}: Back closes it, URL stays ${JSON.stringify(after1)} (open url ${urlOpen})`);
        chk(paths.every((p) => p.startsWith('/patient/P/summary')), `${c.key}: no flash of another screen ${JSON.stringify(paths)}`);
        chk(after2.url === '/patients', `${c.key}: second Back -> patient list ${JSON.stringify(after2)}`);
        chk(writes.length === 0, `${c.key}: no writes ${JSON.stringify(writes)}`);
      } finally {
        await ctx.close();
      }
    }
    // admit deep link: Back closes the sheet (same as X)
    {
      const { ctx, page, writes } = await newCtx(browser, info);
      await page.goto('data:text/html,<p>before</p>');
      await page.goto(`${SPA_PATH}/patient/${SHAMIKA}/summary?open=admit`, { timeout: 120_000 });
      const dlg = page.getByRole('dialog', { name: 'Admit to ward' });
      const shown = await dlg.waitFor({ timeout: 90_000 }).then(() => true).catch(() => false);
      await page.waitForTimeout(3000);
      await dlg.getByRole('heading').first().click().catch(() => undefined);
      await back(page);
      const a1 = { url: where(page), dialogs: await visibleDialogs(page) };
      await back(page);
      const a2 = { url: where(page), dialogs: await visibleDialogs(page) };
      const row = { kind: 'v12-p2-admit-deeplink-back', project: proj, shown, a1, a2, writes };
      note('p2-admit-deeplink', row);
      record(row);
      chk(shown, 'admit sheet shown');
      chk(a1.url === '/patient/P/summary' && a1.dialogs.length === 0, `admit: Back closes the sheet ${JSON.stringify(a1)}`);
      chk(a2.url === '/patients', `admit: next Back -> patient list ${JSON.stringify(a2)}`);
      chk(writes.length === 0, 'no writes');
      await ctx.close();
    }
  });

  test('discharge course guard: X, scrim, drag-down, Escape, Back, reload; Save then X; ward discharge summary', async ({ browser }, info) => {
    test.skip(!/390x844-light|360x800-dark/.test(info.project.name), 'two projects');
    test.setTimeout(900_000);
    const proj = info.project.name.replace('phone-', '');
    const z = zz();
    const chk = (ok: boolean, what: string) => expect.soft(ok, `${proj}: ${what}`).toBe(true);
    const TEXT = `Zzva verify12 course ${Date.now()}: admitted for observation, improved, synthetic test text.`;
    const runPaths = async (page: Page, dlg: ReturnType<Page['getByRole']>, via: string, withBack: boolean, reopen: () => Promise<unknown>) => {
      const course = dlg.getByRole('textbox', { name: /Course in hospital/ });
      await expect(course).toBeVisible({ timeout: 30_000 });
      await course.fill(TEXT);
      const reopened: Array<string> = [];
      const prompt = page.getByRole('dialog', { name: 'Discard the hospital course?' });
      const res: Record<string, unknown> = {};
      const closers: Array<[string, () => Promise<unknown>]> = [
        ['X', () => dlg.getByRole('button', { name: 'Close' }).first().click()],
        [
          'scrim',
          async () => {
            const b = (await dlg.boundingBox())!;
            await page.mouse.click(b.x + b.width / 2, Math.max(1, b.y / 2));
          },
        ],
        [
          'drag',
          async () => {
            const h = await dlg.locator('[class*="sheetHandle"]').first().boundingBox();
            const b = h ?? (await dlg.getByRole('heading').first().boundingBox())!;
            const x = b.x + b.width / 2;
            const y = b.y + b.height / 2 + (h ? 0 : 0);
            await page.mouse.move(x, y);
            await page.mouse.down();
            for (let i = 1; i <= 12; i++) await page.mouse.move(x, y + i * 40);
            await page.mouse.up();
          },
        ],
        [
          'Escape',
          async () => {
            await course.focus();
            await page.keyboard.press('Escape');
          },
        ],
        ...(withBack ? ([['Back', () => back(page)]] as Array<[string, () => Promise<unknown>]>) : []),
      ];
      for (const [k, fn] of closers) {
        if (!(await dlg.isVisible().catch(() => false)) || (await course.inputValue().catch(() => '')) !== TEXT) {
          reopened.push(k);
          if (!(await dlg.isVisible().catch(() => false))) await reopen();
          await expect(course).toBeVisible({ timeout: 30_000 });
          await course.fill(TEXT);
        }
        const sheetBox = await dlg.boundingBox();
        await fn();
        await page.waitForTimeout(700);
        const asked = await prompt.isVisible().catch(() => false);
        const urlAsked = where(page);
        let backOnPrompt: unknown = null;
        if (asked && k === 'Back') {
          await back(page);
          backOnPrompt = { prompt: await prompt.isVisible().catch(() => false), sheet: await dlg.isVisible().catch(() => false), text: await course.inputValue().catch(() => '<gone>'), url: where(page) };
        }
        if (await prompt.isVisible().catch(() => false)) await prompt.getByRole('button', { name: 'Keep editing' }).click();
        await page.waitForTimeout(400);
        const kept = await course.inputValue().catch(() => '<gone>');
        res[k] = { asked, urlAsked, kept: kept === TEXT, sheet: await dlg.isVisible().catch(() => false), backOnPrompt, sheetTop: sheetBox ? Math.round(sheetBox.y) : null, others: await visibleDialogs(page) };
        chk(asked && kept === TEXT, `${via} ${k}: asks, Keep editing keeps the text ${JSON.stringify(res[k])}`);
        if (k === 'Back') chk((backOnPrompt as any)?.prompt === false && (backOnPrompt as any)?.text === TEXT && (backOnPrompt as any)?.sheet === true, `${via} Back on the prompt = Keep editing ${JSON.stringify(backOnPrompt)}`);
      }
      res.reopenedBefore = reopened;
      return { res, course, prompt };
    };
    // A: URL-opened on the Zzva patient with an active visit
    {
      const { ctx, page, writes } = await newCtx(browser, info, { allowWritesFor: z.visitPt });
      const dialogsSeen: Array<string> = [];
      page.on('dialog', async (d) => {
        dialogsSeen.push(`${d.type()}: ${d.message()}`);
        await d.dismiss().catch(() => undefined);
      });
      await page.goto(`${SPA_PATH}/patients`, { timeout: 120_000 });
      await page.locator('main').first().waitFor({ timeout: 60_000 });
      await page.waitForTimeout(800);
      await spaNav(page, `/patient/${z.visitPt}/summary`);
      await stripReady(page);
      await spaNav(page, `/patient/${z.visitPt}/summary?open=discharge-summary`);
      const dlg = page.getByRole('dialog', { name: 'Discharge summary' });
      await expect(dlg).toBeVisible({ timeout: 30_000 });
      await page.waitForFunction(() => !document.querySelector('[role="dialog"] [data-testid="sheet-skeleton"]'), null, { timeout: 30_000 });
      const reopenUrl = async () => {
        await spaNav(page, `/patient/${z.visitPt}/summary?open=discharge-summary`);
        await expect(dlg).toBeVisible({ timeout: 30_000 });
        await page.waitForFunction(() => !document.querySelector('[role="dialog"] [data-testid="sheet-skeleton"]'), null, { timeout: 30_000 });
      };
      const { res, course, prompt } = await runPaths(page, dlg, 'url-opened', true, reopenUrl);
      await shot(page, `course-kept-${proj}`);
      // reload with typed text -> browser prompt (dismissed = stay)
      await page.reload({ timeout: 5000 }).catch(() => undefined);
      await page.waitForTimeout(1500);
      const reloadPrompt = dialogsSeen.some((d) => d.startsWith('beforeunload'));
      const textAfterReload = await course.inputValue().catch(() => '<gone>');
      // Back -> prompt -> Discard: sheet closes and ?open drops
      await back(page);
      const asked = await prompt.isVisible().catch(() => false);
      if (asked) await prompt.getByRole('button', { name: 'Discard', exact: true }).click();
      await page.waitForTimeout(1500);
      const afterDiscard = { url: where(page), dialogs: await visibleDialogs(page) };
      // Save to chart, then X closes without asking
      await spaNav(page, `/patient/${z.visitPt}/summary?open=discharge-summary`);
      await expect(dlg).toBeVisible({ timeout: 30_000 });
      await page.waitForFunction(() => !document.querySelector('[role="dialog"] [data-testid="sheet-skeleton"]'), null, { timeout: 30_000 });
      await dlg.getByRole('textbox', { name: /Course in hospital/ }).fill(TEXT);
      await dlg.getByTestId('discharge-save').click();
      const saved = await dlg.getByText(/Saved to the chart/).waitFor({ timeout: 20_000 }).then(() => true).catch(() => false);
      await dlg.getByRole('button', { name: 'Close' }).first().click();
      await page.waitForTimeout(900);
      const afterSaveX = { prompt: await prompt.isVisible().catch(() => false), dialogs: await visibleDialogs(page), url: where(page) };
      const row = { kind: 'v12-course-url', project: proj, res, reloadPrompt, dialogsSeen, textAfterReload: textAfterReload === TEXT, askedOnBackDiscard: asked, afterDiscard, saved, afterSaveX, writes };
      note('course-url', row);
      record(row);
      chk(reloadPrompt && textAfterReload === TEXT, `reload with typed text -> browser prompt ${JSON.stringify(dialogsSeen)}`);
      chk(asked && !/open=/.test(afterDiscard.url) && afterDiscard.dialogs.length === 0, `Back + Discard closes, ?open dropped ${JSON.stringify(afterDiscard)}`);
      chk(saved, 'Save to chart worked (Zzva)');
      chk(!afterSaveX.prompt && afterSaveX.dialogs.length === 0, `after Save, X closes without asking ${JSON.stringify(afterSaveX)}`);
      chk(writes.every((w) => w.startsWith('ALLOWED')), `only Zzva writes ${JSON.stringify(writes)}`);
      await ctx.close();
    }
    // B: ward -> discharge -> Discharge summary (state-opened), read-only
    {
      const { ctx, page, writes } = await newCtx(browser, info);
      await page.goto(`${SPA_PATH}/ward`, { timeout: 120_000 });
      await page.locator('main').first().waitFor({ timeout: 60_000 });
      await page.waitForTimeout(1000);
      await spaNav(page, `/ward/${WARD}`);
      const dlg = page.getByRole('dialog', { name: 'Discharge summary' });
      const openWard = async () => {
        if (!(await page.getByTestId('discharge-summary-open').isVisible().catch(() => false))) {
          if (!/\/ward\/[0-9a-f-]{36}$/.test(page.url())) await spaNav(page, `/ward/${WARD}`);
          await page.locator('main button').filter({ hasText: /Test Scenario-Ward(?!Transfer)/ }).first().click({ timeout: 30_000 });
          await page.getByRole('button', { name: 'Discharge', exact: true }).click({ timeout: 20_000 });
        }
        await page.getByTestId('discharge-summary-open').click({ timeout: 20_000 });
        await expect(dlg).toBeVisible({ timeout: 30_000 });
      };
      await openWard();
      const urlBefore = where(page);
      const { res } = await runPaths(page, dlg, 'ward', true, openWard);
      const row = { kind: 'v12-course-ward', project: proj, urlBefore, urlEnd: where(page), res, writes, shot: await shot(page, `course-ward-${proj}`) };
      note('course-ward', row);
      record(row);
      chk(writes.length === 0, `ward: no writes ${JSON.stringify(writes)}`);
      await ctx.close();
    }
  });

  test('?open=visit-summary with the active-visit read failing: message + Try again, offline wording, retry -> sheet', async ({ browser }, info) => {
    test.skip(!/390x844-light|360x800-dark/.test(info.project.name), 'two projects');
    test.setTimeout(600_000);
    const proj = info.project.name.replace('phone-', '');
    const { ctx, page, writes } = await newCtx(browser, info);
    let blocked = 0;
    let block = true;
    await page.route(/\/ws\/rest\/v1\/visit\?patient=/, (r) => {
      if (!block) return r.fallback();
      blocked++;
      return r.abort('failed');
    });
    await page.addInitScript(`(${DL_WATCH.toString()})()`);
    await page.goto(`${SPA_PATH}/patient/${SHAMIKA}/summary?open=visit-summary`, { timeout: 120_000 });
    const dlg = page.getByRole('dialog', { name: 'Visit summary' });
    await expect(dlg).toBeVisible({ timeout: 60_000 });
    const msg = dlg.getByText("The visit didn't load. Try again.");
    const msgShown = await msg.waitFor({ timeout: 60_000 }).then(() => true).catch(() => false);
    await page.waitForTimeout(1500);
    const retry = dlg.getByRole('button', { name: /Try again/ });
    const rb = await retry.boundingBox();
    const busyNow = await dlg.locator('[aria-busy="true"]').count();
    const failShot = await shot(page, `visit-failed-${proj}`);
    const ax = await axe(page);
    const tOff = await page.evaluate(() => Math.round(performance.now()));
    // offline: Try again -> offline wording
    await ctx.setOffline(true);
    await retry.click();
    await page.waitForTimeout(2500);
    const offlineText = (await dlg.innerText()).replace(/\s+/g, ' ').slice(0, 300);
    const offShot = await shot(page, `visit-failed-offline-${proj}`);
    await ctx.setOffline(false);
    await page.waitForTimeout(1500);
    // block removed -> Try again -> skeleton -> real sheet
    block = false;
    const tRetry = await page.evaluate(() => Math.round(performance.now()));
    await dlg.getByRole('button', { name: /Try again/ }).click({ timeout: 10_000 }).catch(() => undefined);
    const real = await page.waitForFunction(() => (window as any).__d.dialogs.some((x: any) => x.title === 'Visit summary' && !x.placeholder && !x.skel && !x.failed), null, { timeout: 30_000 }).then(() => true).catch(() => false);
    await page.waitForTimeout(2500);
    const d = await dlData(page);
    const pre = analyseDeepLink({ ...d, ls: d.ls.filter((x: any) => x.t < tOff), samples: d.samples.filter((x: any) => x.t < tOff) }, 'Visit summary');
    const post = analyseDeepLink({ ...d, ls: d.ls.filter((x: any) => x.t >= tRetry), samples: d.samples.filter((x: any) => x.t >= tRetry) }, 'Visit summary');
    const offShifts = d.ls.filter((x: any) => x.t >= tOff && x.t < tRetry && !x.input);
    const a = { ...pre, slideIns: analyseDeepLink(d, 'Visit summary').slideIns, dialogs: analyseDeepLink(d, 'Visit summary').dialogs };
    const afterRetry = d.dialogs.filter((x: any) => x.title === 'Visit summary' && x.t >= tRetry).map((x: any) => ({ t: x.t, anim: x.anim, still: x.still, skel: x.skel, failed: x.failed, ph: x.placeholder }));
    const row = { kind: 'v12-visit-failed', project: proj, blocked, msgShown, retryBox: rb, busyWhileFailed: busyNow, offlineText, real, afterRetry, cls: a.cls, ls: a.ls, stripTops: a.stripTops, rects: a.rects, retryCls: post.cls, retryStripTops: post.stripTops, retryRects: post.rects, offlineShifts: offShifts, slideIns: a.slideIns, axe: ax, writes, shots: [failShot, offShot, await shot(page, `visit-failed-retried-${proj}`)] };
    note('visit-failed', row);
    record(row);
    const chk = (ok: boolean, what: string) => expect.soft(ok, `${proj}: ${what}`).toBe(true);
    chk(blocked > 0 && msgShown, `"The visit didn't load. Try again." shown (${blocked} blocked)`);
    chk(rb !== null && rb.height >= 47.5 && rb.width >= 47.5, `Try again >= 48 px ${JSON.stringify(rb)}`);
    chk(busyNow === 0, 'not aria-busy while failed');
    chk(/offline|connection|connect/i.test(offlineText), `offline wording: ${offlineText}`);
    chk(real, 'retry -> real sheet');
    chk(a.slideIns === 0, `no second slide-in ${JSON.stringify(a.dialogs)}`);
    chk(a.cls <= 0.1 && post.cls <= 0.1, `CLS ${a.cls} (retry ${post.cls})`);
    chk(a.stripTops.length <= 1 && post.stripTops.length <= 1, `strip y unchanged ${JSON.stringify(a.stripTops)} retry ${JSON.stringify(post.stripTops)}`);
    chk(a.rects.length <= 1 && post.rects.length <= 1, `same box ${JSON.stringify(a.rects)} retry ${JSON.stringify(post.rects)}`);
    chk(ax.length === 0, `axe ${JSON.stringify(ax)}`);
    chk(writes.length === 0, 'no writes');
    await ctx.close();
  });
});

// ============================================================================================================ BUG-0097
test.describe('ui-tester verify12 BUG-0097 tab labels @verify12 @v12tabs', () => {
  test('both bars: labels fit at 360/390/412/430 default text, Ask, icons at 200 %, slots >= 48, no overlap with FAB/dock', async ({ browser }, info) => {
    test.skip(!/390x844-light/.test(info.project.name), 'one project (loops its own viewports)');
    test.setTimeout(1_200_000);
    const vps: Array<{ width: number; height: number; themes: Array<'light' | 'dark'> }> = [
      { width: 360, height: 800, themes: ['light', 'dark'] },
      { width: 390, height: 844, themes: ['light', 'dark'] },
      { width: 412, height: 915, themes: ['light'] },
      { width: 430, height: 932, themes: ['dark'] },
    ];
    const screens = [
      { key: 'today', p: '/today', nav: 'Main navigation' },
      { key: 'summary', p: `/patient/${SHAMIKA}/summary`, nav: 'Patient navigation' },
      { key: 'results', p: `/patient/${SHAMIKA}/results`, nav: 'Patient navigation' },
    ];
    const probe = (page: Page, navName: string) =>
      page.evaluate((n) => {
        const nav = document.querySelector<HTMLElement>(`nav[aria-label="${n}"]`);
        if (!nav) return null;
        const nr = nav.getBoundingClientRect();
        const items = [...nav.querySelectorAll<HTMLElement>('[data-seg-item]')].map((b) => {
          const l = b.querySelector<HTMLElement>('[data-seg-label]');
          const cs = l ? getComputedStyle(l) : null;
          const lr = l?.getBoundingClientRect();
          const br = b.getBoundingClientRect();
          return {
            label: (l?.textContent ?? '').trim(),
            name: b.getAttribute('aria-label') || (b.textContent ?? '').trim(),
            current: b.getAttribute('aria-current'),
            slot: b.clientWidth,
            w: Math.round(br.width),
            h: Math.round(br.height),
            lw: l?.scrollWidth ?? null,
            fs: cs?.fontSize,
            vis: Boolean(cs && cs.display !== 'none' && cs.visibility !== 'hidden' && l!.offsetHeight > 0 && Number(cs.opacity) > 0),
            clipped: Boolean(lr && (lr.left < br.left - 0.5 || lr.right > br.right + 0.5)),
          };
        });
        const others = [...document.querySelectorAll<HTMLElement>('[data-testid="action-dock"], [data-testid="action-dock-loading"], [class*="fab"], [data-testid*="fab"]')]
          .filter((e) => e.getBoundingClientRect().height > 0 && !nav.contains(e))
          .map((e) => {
            const r = e.getBoundingClientRect();
            return { el: e.getAttribute('data-testid') ?? String(e.className).slice(0, 30), top: Math.round(r.top), bottom: Math.round(r.bottom), overlap: r.bottom > nr.top + 0.5 && r.top < nr.bottom - 0.5 };
          });
        return { fit: nav.getAttribute('data-fit'), compact: /tabbarCompact/.test(nav.className), top: Math.round(nr.top), bottom: Math.round(nr.bottom), vh: window.innerHeight, items, others, bottomReal: getComputedStyle(document.documentElement).getPropertyValue('--amrs-bottom-real').trim() };
      }, navName);
    for (const vp of vps) {
      for (const theme of vp.themes) {
        const { ctx, page, writes } = await newCtx(browser, info, { vp: { width: vp.width, height: vp.height }, theme });
        for (const s of screens) {
          await page.goto(`${SPA_PATH}${s.p}`, { timeout: 90_000 });
          await page.locator('main').first().waitFor({ timeout: 60_000 });
          if (s.key !== 'today') await stripReady(page).catch(() => undefined);
          await page.waitForTimeout(2500);
          const tag = `tabs-${s.key}-${vp.width}-${theme}`;
          const p100 = await probe(page, s.nav);
          const s100 = await shot(page, `${tag}-100`);
          const askBtn = await page.getByRole('navigation', { name: s.nav }).getByRole('button', { name: 'Ask the assistant' }).count();
          await doubleText(page);
          const p200 = await probe(page, s.nav);
          const s200 = await shot(page, `${tag}-200`);
          const row = { kind: 'v12-tabs', screen: s.key, vp: `${vp.width}x${vp.height}`, theme, p100, p200, askBtn, shots: [s100, s200] };
          note(tag, row);
          record(row);
          const chk = (ok: boolean, what: string) => expect.soft(ok, `${tag}: ${what}`).toBe(true);
          chk(p100 !== null, 'bar present');
          if (!p100 || !p200) continue;
          chk(p100.fit === null, `no data-fit at 100 % (${p100.fit})`);
          chk(p100.items.every((i) => i.lw !== null && i.lw <= i.slot - 2 && i.vis && !i.clipped), `labels fit + visible ${JSON.stringify(p100.items.map((i) => `${i.label}:${i.lw}/${i.slot}${i.vis ? '' : ' hidden'}${i.clipped ? ' clipped' : ''}`))}`);
          chk(p100.items.some((i) => i.label === 'Ask') && askBtn === 1, `"Ask" label + "Ask the assistant" name (${askBtn})`);
          chk(p100.items.every((i) => i.w >= 48 && i.h >= 48), `slots >= 48 ${JSON.stringify(p100.items.map((i) => `${i.w}x${i.h}`))}`);
          chk(p100.others.every((o) => !o.overlap), `no overlap with dock/FAB ${JSON.stringify(p100.others)} nav ${p100.top}-${p100.bottom}`);
          chk(p200.fit === 'icons', `icons at 200 % (${p200.fit})`);
          chk(p200.items.every((i) => i.name && i.name.length > 1), `names intact at 200 % ${JSON.stringify(p200.items.map((i) => i.name))}`);
          chk(p200.bottom <= p200.vh + 1, `bar on screen at 200 % ${p200.bottom}/${p200.vh}`);
        }
        expect(writes).toEqual([]);
        await ctx.close();
      }
    }
  });
});

// ============================================================================================================ BUG-0098
test.describe('ui-tester verify12 BUG-0098 identity card @verify12 @v12id', () => {
  test('identity card at 100 % and 200 %: full name, no clip, no overlap; kicker lines', async ({ browser }, info) => {
    test.skip(!/390x844-light|360x800-dark|360x800-light|390x844-dark/.test(info.project.name), 'four projects');
    test.setTimeout(900_000);
    const proj = info.project.name.replace('phone-', '');
    const z = zz();
    const pts = [
      { key: 'critk', uuid: CRITK, name: 'Test Scenario-CritK' },
      { key: 'dennis', uuid: DENNIS, name: 'Dennis979 Keturah238 Stiedemann542' },
      { key: 'zzlong', uuid: z.long, name: z.longName },
    ];
    const probe = (page: Page) =>
      page.evaluate(() => {
        const main = document.querySelector('main')!;
        const h2 = [...main.querySelectorAll<HTMLElement>('h2')].find((h) => h.id !== 'amrs-safety-heading' && h.closest('[class*="fullCard"]')) ?? null;
        const card = h2?.closest('[class*="fullCard"]') as HTMLElement | null;
        const meta = h2?.nextElementSibling as HTMLElement | null;
        const col = h2?.parentElement as HTMLElement | null;
        const strip = main.querySelector<HTMLElement>('section[aria-labelledby="amrs-safety-heading"]');
        const kick = [...(strip?.querySelectorAll<HTMLElement>('[class*="rowWord"]') ?? [])].map((k) => {
          const r = k.getBoundingClientRect();
          const nx = k.nextElementSibling as HTMLElement | null;
          const nr = nx?.getBoundingClientRect();
          return { txt: k.innerText.trim(), h: Math.round(r.height), sh: k.scrollHeight, ch: k.clientHeight, lh: getComputedStyle(k).lineHeight, fs: getComputedStyle(k).fontSize, bottom: r.bottom, nextTop: nr?.top ?? null, touch: nr ? r.bottom > nr.top + 0.5 : false };
        });
        const hr = h2?.getBoundingClientRect();
        const mr = meta?.getBoundingClientRect();
        const lh = h2 ? parseFloat(getComputedStyle(h2).lineHeight) : 0;
        return {
          name: h2?.innerText.trim() ?? null,
          nameFs: h2 ? getComputedStyle(h2).fontSize : null,
          nameLh: h2 ? getComputedStyle(h2).lineHeight : null,
          nameLines: hr && lh ? Math.round(hr.height / lh) : null,
          sh: h2?.scrollHeight ?? null,
          chH: h2?.clientHeight ?? null,
          sw: h2?.scrollWidth ?? null,
          cw: h2?.clientWidth ?? null,
          ellipsis: h2 ? getComputedStyle(h2).textOverflow : null,
          clamp: h2 ? (getComputedStyle(h2) as any).webkitLineClamp : null,
          nameBottom: hr ? Math.round(hr.bottom * 10) / 10 : null,
          metaTop: mr ? Math.round(mr.top * 10) / 10 : null,
          meta: meta?.innerText.trim().slice(0, 80) ?? null,
          metaSh: meta?.scrollHeight ?? null,
          metaCh: meta?.clientHeight ?? null,
          colH: col ? Math.round(col.getBoundingClientRect().height) : null,
          cardH: card ? Math.round(card.getBoundingClientRect().height) : null,
          cardBottom: card ? Math.round(card.getBoundingClientRect().bottom) : null,
          stripTop: strip ? Math.round(strip.getBoundingClientRect().top) : null,
          kick,
          sideways: document.documentElement.scrollWidth > window.innerWidth + 1,
        };
      });
    for (const p of pts) {
      const { ctx, page, writes } = await newCtx(browser, info);
      await page.goto(`${SPA_PATH}/patient/${p.uuid}/summary`, { timeout: 90_000 });
      await stripReady(page);
      await page.waitForTimeout(3000);
      const tag = `id-${p.key}-${proj}`;
      const a = await probe(page);
      const s100 = await shot(page, `${tag}-100`);
      await doubleText(page);
      const b = await probe(page);
      const s200 = await shot(page, `${tag}-200`);
      const row = { kind: 'v12-identity', patient: p.key, project: proj, expectName: p.name, p100: a, p200: b, writes, shots: [s100, s200] };
      note(tag, row);
      record(row);
      const chk = (ok: boolean, what: string) => expect.soft(ok, `${tag}: ${what}`).toBe(true);
      for (const [lvl, r] of [['100', a], ['200', b]] as const) {
        chk(r.name === p.name, `${lvl} %: full name "${r.name}"`);
        chk(r.sh !== null && r.chH !== null && r.sh <= r.chH + 1 && r.sw! <= r.cw! + 1, `${lvl} %: name not clipped sh ${r.sh}/${r.chH} sw ${r.sw}/${r.cw} clamp ${r.clamp}`);
        chk(r.nameBottom !== null && r.metaTop !== null && r.nameBottom <= r.metaTop + 0.5, `${lvl} %: name bottom ${r.nameBottom} <= meta top ${r.metaTop}`);
        chk(r.metaSh! <= r.metaCh! + 1, `${lvl} %: meta not clipped ${r.metaSh}/${r.metaCh}`);
        chk(r.cardBottom !== null && r.stripTop !== null && r.cardBottom <= r.stripTop + 1, `${lvl} %: card above the strip ${r.cardBottom}/${r.stripTop}`);
        chk(r.kick.every((k) => !k.touch && k.sh <= k.ch + 1), `${lvl} %: kicker lines ok ${JSON.stringify(r.kick)}`);
        chk(!r.sideways, `${lvl} %: no sideways scroll`);
      }
      if (p.key !== 'zzlong') chk(a.colH === 64, `100 %: column 64 px (${a.colH}), card ${a.cardH}`);
      expect(writes).toEqual([]);
      await ctx.close();
    }
  });
});

// ============================================================================================================ TASK-0055
test.describe('ui-tester verify12 TASK-0055 loader @verify12 @v12boot', () => {
  test('loader: Opening… ~2 s, slow-line message after 12 s, gone after the chart, 200 % text; /spa/home; desktop chart styled', async ({ browser }, info) => {
    test.skip(!/390x844-light|360x800-dark/.test(info.project.name), 'two projects');
    test.setTimeout(900_000);
    const proj = info.project.name.replace('phone-', '');
    const chk = (ok: boolean, what: string) => expect.soft(ok, `${PORT}/${proj}: ${what}`).toBe(true);
    const BOOT_WATCH = () => {
      const w = window as any;
      w.__b = { seq: [] };
      const now = () => Math.round(performance.now());
      let last = '';
      const vis = (e: Element | null) => {
        if (!e) return false;
        const r = (e as HTMLElement).getBoundingClientRect();
        const cs = getComputedStyle(e as HTMLElement);
        return r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0.05;
      };
      setInterval(() => {
        const b = document.getElementById('amrs-boot');
        const st = !b ? 'gone' : `${vis(b) ? 'shown' : 'hidden'}|msg:${vis(b.querySelector('.amrs-boot-msg')) ? (b.querySelector('.amrs-boot-msg')!.textContent ?? '').trim() : '-'}|slow:${vis(b.querySelector('.amrs-boot-slow')) ? 'y' : 'n'}`;
        if (st !== last) {
          w.__b.seq.push(`${now()}:${st}`);
          last = st;
        }
      }, 50);
    };
    {
      const { ctx, page, writes } = await newCtx(browser, info);
      await page.addInitScript(`(${BOOT_WATCH.toString()})()`);
      const cdp = await slow3g(ctx, page);
      await page.goto(`${SPA_PATH}/patient/${SHAMIKA}/summary`, { waitUntil: 'commit', timeout: 120_000 });
      await page.locator('#amrs-boot').waitFor({ state: 'visible', timeout: 30_000 });
      await page.waitForTimeout(14_000);
      const slowShot = await shot(page, `boot-slow-${PORT}-${proj}`, true);
      // 200 % text on the loader (suite method, loader only)
      const before = await page.evaluate(() => {
        const b = document.getElementById('amrs-boot');
        return b ? [...b.querySelectorAll<HTMLElement>('p')].map((p) => getComputedStyle(p).fontSize) : null;
      });
      await doubleText(page, '#amrs-boot, #amrs-boot *');
      const big = await page.evaluate(() => {
        const b = document.getElementById('amrs-boot');
        if (!b) return null;
        return {
          sideways: document.documentElement.scrollWidth > window.innerWidth + 1,
          ps: [...b.querySelectorAll<HTMLElement>('p')].map((p) => {
            const r = p.getBoundingClientRect();
            return { txt: p.innerText.trim().slice(0, 40), fs: getComputedStyle(p).fontSize, left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom), sw: p.scrollWidth, cw: p.clientWidth, sh: p.scrollHeight, ch: p.clientHeight };
          }),
          vw: window.innerWidth,
          vh: window.innerHeight,
        };
      });
      const bigShot = await shot(page, `boot-200-${PORT}-${proj}`, true);
      await fast(cdp);
      await stripReady(page, 120_000).catch(() => undefined);
      await page.waitForTimeout(2000);
      const seq = await page.evaluate(() => (window as any).__b.seq);
      const left = await page.locator('#amrs-boot').count();
      const t = (re: RegExp) => {
        const x = (seq as Array<string>).find((s) => re.test(s));
        return x ? Number(x.split(':')[0]) : null;
      };
      const openingMs = t(/shown\|msg:Opening/);
      const slowMs = t(/slow:y/);
      const overlaps = big ? big.ps.some((p, i) => i > 0 && p.top < big.ps[i - 1].bottom - 0.5 && p.txt && big.ps[i - 1].txt) : null;
      const row = { kind: 'v12-boot', project: proj, seq, openingMs, slowMs, leftAfterChart: left, before, big, overlaps, writes, shots: [slowShot, bigShot] };
      note('boot', row);
      record(row);
      chk(openingMs !== null && openingMs <= 3500, `"Opening…" at ${openingMs} ms`);
      chk(slowMs !== null && slowMs >= 11_000 && slowMs <= 15_000, `slow-line message at ${slowMs} ms`);
      chk(left === 0, 'loader removed after the chart');
      chk(big !== null && !big.sideways && big.ps.every((p) => p.left >= -1 && p.right <= big.vw + 1 && p.sw <= p.cw + 1 && p.bottom <= big.vh + 1) && overlaps === false, `200 % loader text fits ${JSON.stringify(big)}`);
      await ctx.close();
    }
    // /spa/home on a phone -> today
    {
      const { ctx, page } = await newCtx(browser, info);
      await page.goto('/openmrs/spa/home', { timeout: 90_000 });
      const ok = await page.waitForURL(/agenticmrs\/today/, { timeout: 60_000 }).then(() => true).catch(() => false);
      const row = { kind: 'v12-home-redirect', project: proj, ok, url: where(page) };
      record(row);
      chk(ok, `/spa/home -> today (${row.url})`);
      await ctx.close();
    }
    // desktop chart: fully styled, help + implementer tools buttons (only once per port)
    if (/390x844-light/.test(info.project.name)) {
      const ctx: BrowserContext = await browser.newContext({ viewport: { width: 1280, height: 800 }, ignoreHTTPSErrors: true, baseURL: `${BASE}/` });
      await signIn(ctx, 'admin');
      const page = await ctx.newPage();
      await page.goto(`/openmrs/spa/patient/${SHAMIKA}/chart`, { timeout: 90_000 });
      await page.waitForFunction(() => !document.getElementById('amrs-boot'), null, { timeout: 90_000 });
      await page.waitForTimeout(6000);
      const r = await page.evaluate(() => {
        const css = [...document.querySelectorAll('link[data-amrs-css]')].map((l) => (l as HTMLLinkElement).media);
        const btns = [...document.querySelectorAll<HTMLElement>('button, a')].map((b) => (b.getAttribute('aria-label') || b.innerText || '').trim()).filter(Boolean);
        const header = document.querySelector('header');
        const hcs = header ? getComputedStyle(header) : null;
        return { css, help: btns.filter((b) => /help/i.test(b)).slice(0, 3), impl: btns.filter((b) => /implementer/i.test(b)).slice(0, 3), headerBg: hcs?.backgroundColor ?? null, headerH: header ? Math.round(header.getBoundingClientRect().height) : null, bodyFont: getComputedStyle(document.body).fontFamily.slice(0, 60) };
      });
      const s = await shot(page, `desktop-chart-${PORT}`);
      const row = { kind: 'v12-desktop', ...r, shot: s };
      note('desktop', row);
      record(row);
      chk(r.css.length > 0 && r.css.every((m) => m === 'all'), `stylesheets applied ${JSON.stringify(r.css)}`);
      chk(r.help.length > 0, `help button ${JSON.stringify(r.help)}`);
      chk(r.impl.length > 0, `implementer tools button ${JSON.stringify(r.impl)}`);
      // the Smoother header paints its glass pill on a child; `header` itself is transparent by design (screenshot checked)
      await ctx.close();
    }
  });
});

// ================================================================================================= probes (defect evidence)
test.describe('ui-tester verify12 probes @verify12 @v12probe', () => {
  test('probe: admit sheet + Back (menu-opened and deep link), history entries per step', async ({ browser }, info) => {
    test.skip(!/390x844-light|360x800-dark/.test(info.project.name), 'two projects');
    test.setTimeout(600_000);
    const proj = info.project.name.replace('phone-', '');
    const hs = (page: Page) => page.evaluate(() => ({ len: history.length, idx: (history.state as any)?.idx ?? null }));
    for (const how of ['menu', 'deeplink', 'menu-visit-summary-push'] as const) {
      const { ctx, page, writes } = await newCtx(browser, info);
      if (how === 'deeplink') {
        await page.goto('data:text/html,<p>before</p>');
        await page.goto(`${SPA_PATH}/patient/${SHAMIKA}/summary?open=admit`, { timeout: 120_000 });
      } else {
        await page.goto(`${SPA_PATH}/patients`, { timeout: 120_000 });
        await page.locator('main').first().waitFor({ timeout: 60_000 });
        await page.waitForTimeout(1000);
        await spaNav(page, `/patient/${SHAMIKA}/summary`);
        await stripReady(page);
        await page.waitForTimeout(1500);
        if (how === 'menu') {
          await page.getByTestId('menu-button').click();
          const menu = page.getByRole('navigation', { name: 'Menu' });
          await menu.getByRole('link', { name: /^Admit to ward/ }).or(menu.getByRole('button', { name: /^Admit to ward/ })).first().click();
        } else await spaNav(page, `/patient/${SHAMIKA}/summary?open=visit-summary`);
      }
      const title = how === 'menu-visit-summary-push' ? 'Visit summary' : 'Admit to ward';
      await page.getByRole('dialog', { name: title }).waitFor({ timeout: 90_000 });
      await page.waitForTimeout(2500);
      await page.getByRole('dialog', { name: title }).getByRole('heading').first().click().catch(() => undefined);
      const steps: Array<Record<string, unknown>> = [{ at: 'open', url: where(page), dialogs: await visibleDialogs(page), ...(await hs(page)) }];
      for (let i = 0; i < 4; i++) {
        await page.goBack({ timeout: 5000, waitUntil: 'commit' }).catch(() => undefined);
        await page.waitForTimeout(2500);
        steps.push({ at: `back${i + 1}`, url: where(page), dialogs: await visibleDialogs(page), ...(await hs(page).catch(() => ({}))) });
        if (String(steps[steps.length - 1].url).startsWith('LEFT') || /\/patients$/.test(String(steps[steps.length - 1].url))) break;
      }
      const row = { kind: 'v12-probe-admit-back', how, project: proj, steps, writes };
      note(`probe-admit-back-${how}`, row);
      record(row);
      await ctx.close();
    }
  });

  test('probe: failed active-visit read on the plain summary vs ?open=: layout shifts, what moves', async ({ browser }, info) => {
    test.skip(!/390x844-light|360x800-dark/.test(info.project.name), 'two projects');
    test.setTimeout(600_000);
    const proj = info.project.name.replace('phone-', '');
    for (const q of ['', '?open=visit-summary']) {
      for (const failMode of ['blocked', 'ok'] as const) {
        const { ctx, page, writes } = await newCtx(browser, info);
        const hits: Array<number> = [];
        await page.route(/\/ws\/rest\/v1\/visit\?patient=/, (r) => {
          hits.push(Date.now());
          return failMode === 'blocked' ? r.abort('failed') : r.fallback();
        });
        await page.addInitScript(`(${DL_WATCH.toString()})()`);
        const t0 = Date.now();
        await page.goto(`${SPA_PATH}/patient/${SHAMIKA}/summary${q}`, { timeout: 120_000 });
        await page.waitForTimeout(12_000);
        const tag = `probe-visitfail-${q ? 'open' : 'plain'}-${failMode}-${proj}`;
        if (q) {
          await page.getByRole('dialog', { name: 'Visit summary' }).getByRole('button', { name: 'Close' }).click().catch(() => undefined);
          await page.waitForTimeout(800);
        }
        const s = await shot(page, tag);
        const d = await dlData(page);
        const strips = d.samples.filter((x: any) => x.strip !== null);
        const stripSeq: Array<string> = [];
        for (const x of strips) if (!stripSeq.length || stripSeq[stripSeq.length - 1].split(':')[1] !== String(x.strip)) stripSeq.push(`${x.t}:${x.strip}`);
        const above = await page.evaluate(() => {
          const s = document.querySelector('section[aria-labelledby="amrs-safety-heading"]') as HTMLElement | null;
          const top = s?.getBoundingClientRect().top ?? 0;
          return [...document.querySelectorAll<HTMLElement>('main *')].filter((e) => e.children.length === 0 && e.getBoundingClientRect().bottom <= top + 1 && e.getBoundingClientRect().height > 1).map((e) => `${Math.round(e.getBoundingClientRect().top)} ${(e.innerText || e.tagName).trim().slice(0, 50)}`);
        });
        const row = { kind: 'v12-probe-visitfail', q, failMode, project: proj, visitReads: hits.map((h) => h - t0), cls: Number(d.ls.filter((x: any) => !x.input).reduce((a: number, b: any) => a + b.v, 0).toFixed(4)), ls: d.ls.filter((x: any) => !x.input && x.v > 0.001), stripSeq, above, writes, shot: s };
        note(tag, row);
        record(row);
        await ctx.close();
      }
    }
  });
});

test.describe('ui-tester verify12 probe stuck loader @verify12 @v12stuck', () => {
  test('probe: slow-3G cold ?open= load: pending requests when the loader is still up', async ({ browser }, info) => {
    test.setTimeout(1_800_000);
    const proj = info.project.name.replace('phone-', '');
    const opens = (process.env.V12_STUCK_OPENS ?? 'visit-summary,admit,none').split(',');
    for (const o of opens) {
      const { ctx, page, writes } = await newCtx(browser, info);
      const cdp = await slow3g(ctx, page);
      const reqs = new Map<string, { u: string; s: number; e?: number; f?: string; st?: number }>();
      const t0 = Date.now();
      cdp.on('Network.requestWillBeSent', (e: any) => reqs.set(e.requestId, { u: e.request.url.replace(/^https?:\/\/[^/]+/, ''), s: Date.now() - t0 }));
      cdp.on('Network.responseReceived', (e: any) => {
        const r = reqs.get(e.requestId);
        if (r) r.st = e.response.status;
      });
      cdp.on('Network.loadingFinished', (e: any) => {
        const r = reqs.get(e.requestId);
        if (r) r.e = Date.now() - t0;
      });
      cdp.on('Network.loadingFailed', (e: any) => {
        const r = reqs.get(e.requestId);
        if (r) {
          r.e = Date.now() - t0;
          r.f = e.errorText;
        }
      });
      if (process.env.V12_STUCK_ABORT) {
        let done = false;
        await page.route(/\/openmrs\/spa\/openmrs\.[0-9a-f]{16}\.js$/, (rt) => {
          if (done) return rt.fallback();
          done = true;
          return rt.abort('internetdisconnected');
        });
      }
      const errs: Array<string> = [];
      page.on('pageerror', (e) => errs.push(e.message.slice(0, 200)));
      page.on('console', (m) => {
        if (m.type() === 'error') errs.push(`console: ${m.text().slice(0, 200)}`);
      });
      await page.goto(`${SPA_PATH}/patient/${SHAMIKA}/summary${o === 'none' ? '' : `?open=${o}`}`, { waitUntil: 'commit', timeout: 120_000 });
      await page.locator('#amrs-boot').waitFor({ state: 'attached', timeout: 60_000 });
      const ok = await page.waitForFunction(() => !document.getElementById('amrs-boot'), null, { timeout: 120_000, polling: 500 }).then(() => true).catch(() => false);
      const gone = Date.now() - t0;
      const pending = [...reqs.values()].filter((r) => r.e === undefined).map((r) => `${r.s} ${r.u.slice(0, 120)}`);
      const failed = [...reqs.values()].filter((r) => r.f).map((r) => `${r.s}-${r.e} ${r.f} ${r.u.slice(0, 120)}`);
      const bad = [...reqs.values()].filter((r) => r.st && r.st >= 400).map((r) => `${r.st} ${r.u.slice(0, 120)}`);
      const last = [...reqs.values()].sort((a, b) => (b.e ?? 0) - (a.e ?? 0)).slice(0, 5).map((r) => `${r.s}-${r.e} ${r.u.slice(0, 100)}`);
      const dom = await page.evaluate(() => ({ apps: document.getElementById('omrs-apps-container')?.innerHTML.length ?? -1, css: [...document.querySelectorAll('link[data-amrs-css]')].map((l) => (l as HTMLLinkElement).media), err: Boolean(document.querySelector('.omrs-app-error')), title: document.title }));
      const row = { kind: 'v12-probe-stuck', open: o, project: proj, loaderGone: ok, goneMs: gone, requests: reqs.size, pending, failed, bad, last, errs: errs.slice(0, 10), dom, writes };
      note(`stuck-${o}`, row);
      record(row);
      if (!ok) await shot(page, `stuck-${o}-${proj}`, true);
      await ctx.close();
    }
  });
});
