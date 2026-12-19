/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// Maintained spec (TASK-0068): was ui-tester-verify26.spec.ts. Output: tests/e2e/artifacts/$E2E_RUN (default latest), see fixtures RUN_OUT.
// ui-tester VERIFY25 (bundle 13cb720079a1, narrow v5 roles): copy of the VERIFY24 file, output artifacts/ut-verify26.
// ui-tester VERIFY24 (bundle 520fbee8b1bd): copy of the VERIFY23 file, output artifacts/ut-verify24.
// ui-tester VERIFY23 (bundle 8c66a8652e95): copy of ui-tester-verify22.spec.ts, output artifacts/ut-verify24.
/**
 * ui-tester VERIFY22 (bundle agenticmrs-esm-agenticmrs-ui-12714b405a2b, 2026-12-18): copy of the VERIFY20 spec, output
 * artifacts/ut-verify24. Adds: summary slot times (m.slot_meds / _vitals / _lists / _rest), dock chunk CDP priority and
 * request time in @v22tap, CLS after the real sheet settled, V22_TEXT200=1 (html font-size 200 %). Used for BUG-0141,
 * BUG-0161 and the VERIFY20 regression guard (@v22nav: :8443 vitals, allergies h2 vs h1).
 * Original header:
 * ui-tester VERIFY20 (bundle agenticmrs-esm-agenticmrs-ui-991a1e0c40da, 2026-12-18): copy of the VERIFY17 spec, used for
 * BUG-0140 (vitals card :8443), BUG-0106 (allergies h2 <= h1, stagger, navigator.connection.effectiveType under CDP),
 * BUG-0141 (early dock tap :80, @v22tap), BUG-0142 (@v22hash, + target scroll time, 360x800 dark via V20_VP/V20_THEME),
 * BUG-0124 / BUG-0094 (@v22cold-link: cold `?open=visit-summary` and `#vitals` CLS). Artifacts: artifacts/ut-verify20.
 * Original header:
 * ui-tester VERIFY17 (BUG-0105 / BUG-0106 fixes, bundle agenticmrs-esm-agenticmrs-ui-611f6351e6a8 live 2026-12-18T04:26Z;
 * gateway :80 HTTP/1.1 and :8443 HTTP/2 + dev cert). Copy of the VERIFY15 spec (tap / assist / fonts parts, data prefix
 * Zzvf) plus:
 *  @v22nav    chart opened from the Patients list (search, tap the row) on slow 3G, 3 runs per patient (Shamika, CritK,
 *             Gigi): Patient read order / start / end / priority, allergies, medicines (first useful), dock, vitals card,
 *             flowsheet tiles; the 6 mount-time reads vs the strip reads; acks priority. Outliers (> 30 % off the other
 *             two) are repeated and noted.
 *  @v22link   direct chart link (fresh context): number of FHIR Patient requests for the patient (expect exactly 1).
 * Original header (VERIFY15):
 * ui-tester, verification round 15 (TASK-0056 parts 1 + 2, bundle agenticmrs-esm-agenticmrs-ui-9ace03220dd4 live
 * 2026-12-16T10:56Z; gateway :80 HTTP/1.1 and :8443 HTTP/2 + dev cert). Slow 3G = CDP 2 s latency, 400 kbit/s.
 *  @v22prio   in-app nav to the summary on slow 3G (setup-h2 "nav"): allergies / first useful / dock, CDP
 *             `request.initialPriority` of every REST/FHIR read, JS chunks requested vs the step-3 reads.
 *  @v22cold   cold full load (empty cache, slow 3G from the first byte) of /today, /patients and the chart deep link:
 *             module files + wire bytes, time to first list row / allergies / first useful, fonts, Today appointments.
 *  @v22tap    tap-only sheets (Start visit, Finish visit, Add to queue, Send to…): tap at the dock's first paint
 *             (before step 3) vs after step 3 + idle; airplane mode on the first tap; Growth frame (child) / no growth
 *             chunk (adult).
 *  @v22assist first assistant open on Today (frame then sheet), in a chart after step 3 (at once), offline (failed).
 *  @v22fonts  Latin-ext patient name fetches the -ext font files (Zzvf patient, voided by @v22clean); desktop pages.
 * READ-ONLY: every REST/FHIR write is aborted in the browser and counted. Synthetic (Synthea / generated) data only.
 * Artifacts: artifacts/ut-verify17 (results.jsonl, screens/).
 */
import * as fs from 'fs';
import * as path from 'path';
import { ARTIFACTS, RUN_OUT, AxeBuilder, BASE, LOCATION, REST, adminApi, signIn, test, type BrowserContext, type Page } from '../fixtures';

const OUT = RUN_OUT;
const SPA_PATH = '/openmrs/spa/agenticmrs';
const PORT = BASE.startsWith('https') ? 'h2' : 'http1';
const SHAMIKA = '04719978-b3c0-4520-ace1-7976fb167e42'; // active visit + queue entry: Finish visit, Send to…
const GIGI = 'fa48f468-eb4e-475a-80db-7678adc2e2c7'; // no active visit: Start visit, Add to queue
const CHILD = 'c6f58bbd-cf47-4cc6-a47b-05e5c20c8d3a'; // Test Scenario-Child (growth)
const OPENMRS_ID = '05a29f94-c0ed-11e2-94be-8c13b969e334';
const IDGEN_SOURCE = '8549f706-7e85-4c1d-9424-217d50a2988b';
const ZZ_FILE = path.join(OUT, 'zzvf.json');
const RUNS = Number(process.env.V15_RUNS ?? 3);
const MOD = '/agenticmrs-esm-agenticmrs-ui-';
/** Chunk markers (translation keys only in that component's code) to label on-demand chunks. */
const MARKERS: Array<[string, string]> = [
  ['visit-sheets', 'finishChecklist'],
  ['send-to', 'handOffReason'],
  ['queue', 'pickQueue'],
  ['growth', 'growthAboveCentile'],
  ['assistant', 'actFindPatient'],
  ['appointments', 'allAppointmentsToday'],
  ['med-review', 'medHowTakenPh'],
];

const spki = process.env.H2_SPKI;
test.use({ ignoreHTTPSErrors: true, ...(spki ? { launchOptions: { args: [`--ignore-certificate-errors-spki-list=${spki}`] } } : {}) });

const note = (k: string, v: unknown) => console.log(`UTV20 ${k} ${typeof v === 'string' ? v : JSON.stringify(v)}`);
const record = (row: Record<string, unknown>) => {
  fs.mkdirSync(OUT, { recursive: true });
  fs.appendFileSync(path.join(OUT, 'results.jsonl'), JSON.stringify({ at: new Date().toISOString(), port: PORT, ...row }) + '\n');
};
async function shot(page: Page, name: string) {
  const file = path.join(OUT, 'screens', `${name}-${PORT}.png`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    const s = await page.context().newCDPSession(page);
    fs.writeFileSync(file, Buffer.from((await s.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
    await s.detach();
  } catch {
    /* none */
  }
  return path.relative(path.join(__dirname, '..', '..', '..'), file);
}
async function axe(page: Page) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  return r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`);
}

async function newCtx(browser: any, info: any, vp?: { width: number; height: number }, mobile = true) {
  const ctx: BrowserContext = await browser.newContext({ viewport: vp ?? info.project.use.viewport, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: mobile ? 2 : 1, serviceWorkers: 'block', ignoreHTTPSErrors: true, baseURL: `${BASE}/`, colorScheme: info.project.use.colorScheme ?? 'light', locale: 'en-US' });
  await ctx.addInitScript((th: string) => {
    try {
      window.localStorage.setItem('agenticmrs.theme', th);
    } catch {
      /* none */
    }
  }, info.project.use.colorScheme === 'dark' ? 'dark' : 'light');
  if (process.env.V22_TEXT200) await ctx.addInitScript(() => document.addEventListener('DOMContentLoaded', () => { document.documentElement.style.fontSize = '200%'; }));
  await signIn(ctx, 'admin');
  const page = await ctx.newPage();
  const writes: Array<string> = [];
  await page.route('**/ws/**', (r) => {
    const u = r.request().url();
    const read = r.request().method() === 'GET' || /\/session(\?|$)|appointments\/search|conceptreferences/.test(u);
    if (read) return r.fallback();
    writes.push(`${r.request().method()} ${u.replace(/^.*\/ws\//, '')}`);
    return r.abort();
  });
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Network.enable');
  // every request: priority, wire bytes, protocol-independent; times from resource timing in the page
  const reqs = new Map<string, { url: string; prio: string; bytes: number; type: string; failed?: string; ts: number }>();
  cdp.on('Network.requestWillBeSent', (e: any) => reqs.set(e.requestId, { url: e.request.url, prio: e.request.initialPriority, bytes: 0, type: e.type, ts: e.timestamp }));
  cdp.on('Network.loadingFinished', (e: any) => {
    const x = reqs.get(e.requestId);
    if (x) x.bytes = e.encodedDataLength;
  });
  cdp.on('Network.loadingFailed', (e: any) => {
    const x = reqs.get(e.requestId);
    if (x) x.failed = e.errorText;
  });
  return { ctx, page, writes, cdp, reqs };
}
const SLOW = { offline: false, latency: 2000, downloadThroughput: (400 * 1024) / 8, uploadThroughput: (400 * 1024) / 8 };
const FAST = { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 };
const OFFLINE = { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 };
const net = (cdp: any, c: any) => cdp.send('Network.emulateNetworkConditions', c);

const spaNav = async (page: Page, p: string) =>
  page.evaluate((u) => {
    const idx = ((window.history.state as { idx?: number } | null)?.idx ?? 0) + 1;
    window.history.pushState({ usr: null, key: Math.random().toString(36).slice(2, 10), idx }, '', u);
    window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
  }, `${SPA_PATH}${p}`);
const short = (u: string) => u.replace(/^https?:\/\/[^/]+/, '').replace(/^.*\/ws\//, '').replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, 'P');
const file = (u: string) => u.replace(/^.*\//, '').replace(/\?.*$/, '');

// Step 1 (8 safety reads + patient + queue) / deferred reads (steps 2 and 3), as summary-load-phase.ts + verify11.
const SAFETY: Array<[string, RegExp]> = [
  ['allergies', /^fhir2\/R4\/AllergyIntolerance\?/],
  ['allergyStatus', /^rest\/v1\/patient\/P\?v=custom:\(uuid,allergyStatus\)/],
  ['labs', /^fhir2\/R4\/Observation\?patient=P&category=laboratory/],
  ['meds', /^fhir2\/R4\/MedicationRequest\?/],
  ['flags', /^rest\/v1\/patientflags\/patientflag\?/],
  ['vitals', /^fhir2\/R4\/Observation\/\$lastn/],
  ['conditions', /^rest\/v1\/condition\?/],
  ['visit', /^rest\/v1\/visit\?patient=/],
];
const isPatient = (u: string) => /^fhir2\/R4\/Patient\/P(\?|$)/.test(u);
const isQueue = (u: string) => /^rest\/v1\/queue-entry\?/.test(u);
const STEP3 = /^fhir2\/R4\/Immunization|^rest\/v1\/encounter\?|^rest\/v1\/attachment|^rest\/v1\/appointments\/search|^rest\/v1\/obs\?|^rest\/v1\/agenticmrs\/episodeencounter|^rest\/v1\/order\?/;
const STEP2 = /^rest\/v1\/agenticmrs\/medreview|^rest\/v1\/person\/P\?|^rest\/v1\/emrapi\/inpatient/;
const classOf = (u: string) =>
  isPatient(u) ? 'patient' : SAFETY.find(([, re]) => re.test(u))?.[0] ?? (isQueue(u) ? 'queue' : STEP3.test(u) ? 'step3' : STEP2.test(u) ? 'step2' : 'other');

/** Milestones (MutationObserver + 100 ms poll), times from t0. */
const WATCH = (t0: number | null) => {
  const w = window as any;
  try {
    performance.setResourceTimingBufferSize(3000);
  } catch {
    /* none */
  }
  w.__t0 = t0 ?? performance.now();
  w.__m = {};
  w.__dlg = [];
  w.__growth = [];
  w.__ls = [];
  const now = () => Math.round(performance.now() - w.__t0);
  const vis = (el: Element | null) => {
    if (!el) return false;
    const r = (el as HTMLElement).getBoundingClientRect();
    return r.height > 0 && r.width > 0;
  };
  try {
    new PerformanceObserver((l) => {
      for (const e of l.getEntries() as any[]) if (!e.hadRecentInput) w.__ls.push({ t: Math.round(e.startTime - w.__t0), v: Number(e.value.toFixed(4)), src: (e.sources ?? []).map((s: any) => `${s.node?.nodeName ?? '?'}#${s.node?.id ?? ''} ${Math.round(s.previousRect.y)}->${Math.round(s.currentRect.y)}`) });
    }).observe({ type: 'layout-shift', buffered: false });
  } catch {
    /* none */
  }
  const seen = new WeakSet<Element>();
  const titleOf = (d: Element) => (document.getElementById(d.getAttribute('aria-labelledby') ?? '')?.textContent ?? d.getAttribute('aria-label') ?? '').trim();
  let lastSig = '';
  let lastGrowth = '';
  const check = () => {
    const m = w.__m;
    if (m.loader === undefined && vis(document.getElementById('amrs-boot'))) m.loader = now();
    const main = document.querySelector('main');
    if (m.main === undefined && main && vis(main)) m.main = now();
    const row = [...document.querySelectorAll('main ul > li')].find((li) => vis(li) && !li.closest('[aria-busy="true"]') && (li.textContent ?? '').trim().length > 2);
    if (m.firstRow === undefined && row) {
      m.firstRow = now();
      m.firstRowText = (row.textContent ?? '').trim().slice(0, 40);
    }
    const skel = document.querySelector('main [data-testid="skeleton-list"], main [data-testid="section-skeleton"]');
    if (skel && m.firstSkel === undefined) m.firstSkel = now();
    if (m.firstSkel !== undefined && !skel && m.noSkel === undefined) m.noSkel = now();
    const s = document.querySelector('section[aria-labelledby="amrs-safety-heading"]');
    if (m.allergies === undefined && s && !s.querySelector('[data-testid="section-skeleton"]') && vis(s)) m.allergies = now();
    if (m.useful === undefined && document.querySelector('[data-testid="summary-slot-meds"]:not([data-held="true"])')) m.useful = now();
    // VERIFY22: when each below-the-strip slot shows (BUG-0141 `rest` slot cost)
    for (const k of ['meds', 'vitals', 'lists', 'rest']) if (m[`slot_${k}`] === undefined && document.querySelector(`[data-testid="summary-slot-${k}"]:not([data-held="true"])`)) m[`slot_${k}`] = now();
    // VERIFY17: vitals card (core tiles) and flowsheet tiles (BUG-0106 trade-off)
    const vt = document.querySelector('#amrs-vitals [data-testid="vitals-tiles"]');
    if (m.vitals === undefined && vt && vis(vt)) m.vitals = now();
    const ft = document.querySelector('#amrs-vitals [data-testid="flowsheet-tiles"]');
    if (m.flowsheet === undefined && ft && vis(ft)) m.flowsheet = now();
    const db = document.querySelector('[data-testid="action-dock"]');
    if (m.dock === undefined && db && db.querySelector('button')) {
      m.dock = now();
      m.dockLabels = [...db.querySelectorAll('button')].map((b) => (b.textContent ?? '').trim());
    }
    // Today "Appointments today": head + skeleton (frame), then rows / empty line
    const appt = [...document.querySelectorAll('main section, main [class*="section"]')].find((x) => /^Appointments today/.test((x.querySelector('h2,h3')?.textContent ?? '').trim()));
    if (appt) {
      const st = appt.querySelector('[aria-busy="true"]') ? 'loading' : appt.querySelector('[data-testid="section-error"], [role="alert"]') ? 'error' : appt.querySelector('li') ? 'rows' : 'empty';
      if (m.apptFirst === undefined) m.apptFirst = `${now()}:${st}`;
      if (m.apptLast !== st) {
        m.apptSeq = [...(m.apptSeq ?? []), `${now()}:${st}`];
        m.apptLast = st;
      }
    }
    // dialogs (sheets): each new element once
    document.querySelectorAll('[role="dialog"]').forEach((d) => {
      if (seen.has(d)) return;
      seen.add(d);
      const cs = getComputedStyle(d);
      w.__dlg.push({ t: now(), ev: 'new', title: titleOf(d), anim: cs.animationName, still: /still/.test(String((d as HTMLElement).className)), skel: Boolean(d.querySelector('[data-testid="sheet-skeleton"]')), failed: Boolean(d.querySelector('[data-testid="sheet-failed"]')), rect: (() => { const r = d.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.height)]; })() });
    });
    const ds = [...document.querySelectorAll('[role="dialog"]')].filter((d) => vis(d));
    const sig = ds.map((d) => `${titleOf(d)}|${d.querySelector('[data-testid="sheet-skeleton"]') ? 'skel' : d.querySelector('[data-testid="sheet-failed"]') ? 'failed' : 'real'}|held=${d.getAttribute('data-held') === 'true' || Boolean(d.querySelector('[data-held="true"]')) || Boolean(d.closest('[data-held="true"]'))}|h=${Math.round(d.getBoundingClientRect().height)}|fy=${[...d.querySelectorAll('button')].slice(-2).map((b) => Math.round(b.getBoundingClientRect().top)).join(',')}|${(() => { const b = d.querySelector('[data-scroll-body]') as HTMLElement | null; const f = d.querySelector('[data-sheet-foot]') as HTMLElement | null; const r = d.getBoundingClientRect(); const fr = f?.getBoundingClientRect(); const rows = [...d.querySelectorAll('li[data-testid^="finish-"]')].map((li) => Math.round(li.getBoundingClientRect().height)).join(','); return `sb=${b ? `${b.scrollHeight}:${b.clientHeight}:${Math.round(b.scrollTop)}` : '-'}|st=${Math.round((d as HTMLElement).scrollTop)}:${(d as HTMLElement).scrollHeight > (d as HTMLElement).clientHeight + 1 ? 'ovf' : 'fit'}|ft=${fr ? Math.round(fr.top) : '-'}|pb=${fr ? Math.round(r.bottom - fr.bottom) : '-'}|vb=${Math.round(r.bottom)}:${window.innerHeight}|rows=${rows || '-'}`; })()}|${Math.round(d.getBoundingClientRect().top)}`).join(' / '); // VERIFY24: + scroll body sh:ch:top, sheet scrollTop, footer top, sheet-bottom minus footer-bottom, finish rows; VERIFY23: + held, height, last 2 buttons' top (BUG-0161 / BUG-0191)
    if (sig !== lastSig) {
      w.__dlg.push({ t: now(), ev: 'state', sig, footer: ds.length ? [...ds[ds.length - 1].querySelectorAll('button')].slice(-3).map((b) => `${(b.textContent ?? '').trim() || b.getAttribute('aria-label')}${(b as HTMLButtonElement).disabled ? '(off)' : ''}`) : [] });
      lastSig = sig;
    }
    const g = document.getElementById('amrs-growth');
    const gs = g ? `${g.querySelector('[data-testid="section-skeleton"]') ? 'frame' : g.querySelector('[data-testid="section-error"]') ? 'failed' : 'rows'} top${Math.round(g.getBoundingClientRect().top + (document.scrollingElement?.scrollTop ?? 0))} h${Math.round(g.getBoundingClientRect().height)}` : 'none';
    if (gs !== lastGrowth) {
      w.__growth.push(`${now()}:${gs}`);
      lastGrowth = gs;
    }
  };
  const start = () => {
    w.__mo?.disconnect();
    w.__mo = new MutationObserver(check);
    w.__mo.observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-held', 'data-testid', 'aria-busy', 'class', 'style'] });
    clearInterval(w.__iv);
    w.__iv = setInterval(check, 100);
    check();
  };
  start();
};

const collect = (page: Page) =>
  page.evaluate(() => {
    const w = window as any;
    const t0 = w.__t0;
    const res = (performance.getEntriesByType('resource') as PerformanceResourceTiming[]).map((e) => ({ name: e.name, start: Math.round(e.startTime - t0), end: Math.round(e.responseEnd - t0), proto: e.nextHopProtocol, transfer: e.transferSize }));
    return { m: { ...w.__m }, dlg: [...w.__dlg], growth: [...w.__growth], ls: [...w.__ls], res };
  });

async function markChunks(ctx: BrowserContext, urls: Array<string>) {
  const out: Record<string, string> = {};
  for (const u of urls.filter((x) => x.includes(MOD) && /\.js$/.test(x))) {
    try {
      const body = await (await ctx.request.get(u)).text();
      const hit = MARKERS.filter(([, k]) => body.includes(k)).map(([n]) => n);
      out[file(u)] = `${hit.join('+') || '-'} (${Math.round(body.length / 1024)} KB raw)`;
    } catch {
      out[file(u)] = '?';
    }
  }
  return out;
}

const median = (a: Array<number | null | undefined>) => {
  const v = a.filter((x): x is number => typeof x === 'number').sort((x, y) => x - y);
  return v.length ? v[Math.floor(v.length / 2)] : null;
};

// ============================================================================================ 1. priority + nav timing
test.describe('ui-tester verify20 priority @v22prio', () => {
  test('safety reads High, deferred Low; allergies / useful on slow 3G nav', async ({ browser }, info) => {
    test.setTimeout(1_800_000);
    const rows: Array<any> = [];
    for (let run = 1; run <= RUNS; run++) {
      const { ctx, page, writes, cdp, reqs } = await newCtx(browser, info);
      try {
        await page.goto(`${SPA_PATH}/settings`);
        await page.locator('main').first().waitFor({ timeout: 90_000 });
        await page.waitForTimeout(1000);
        await net(cdp, SLOW);
        await page.waitForTimeout(3000);
        reqs.clear();
        await page.evaluate(`(${WATCH.toString()})(null)`);
        await spaNav(page, `/patient/${SHAMIKA}/summary`);
        await page.waitForFunction('(() => { const m = window.__m || {}; return m.allergies !== undefined && m.useful !== undefined && m.dock !== undefined; })()', null, { timeout: 90_000, polling: 100 }).catch(() => undefined);
        // step 3 + the 2 s low window + idle prefetch of the dock parts
        await page.waitForTimeout(16_000);
        const r = await collect(page);
        const prioBy = new Map<string, string>();
        for (const x of reqs.values()) prioBy.set(x.url, x.prio);
        const ws = r.res.filter((e) => e.start >= 0 && /\/ws\//.test(e.name)).map((e) => ({ u: short(e.name), c: classOf(short(e.name)), prio: prioBy.get(e.name) ?? '?', start: e.start, end: e.end }));
        const byClass: Record<string, Record<string, number>> = {};
        for (const x of ws) {
          byClass[x.c] = byClass[x.c] ?? {};
          byClass[x.c][x.prio] = (byClass[x.c][x.prio] ?? 0) + 1;
        }
        const firstStep3 = ws.filter((x) => x.c === 'step3').sort((a, b) => a.start - b.start)[0] ?? null;
        const js = r.res.filter((e) => e.start >= 0 && e.name.includes(MOD) && /\.js$/.test(e.name)).map((e) => ({ f: file(e.name), start: e.start, end: e.end, prio: prioBy.get(e.name) ?? '?' }));
        const marks = await markChunks(ctx, r.res.filter((e) => e.start >= 0).map((e) => e.name));
        const allergiesRead = ws.find((x) => x.c === 'allergies');
        const row = {
          kind: 'v22-prio',
          run,
          allergiesMs: r.m.allergies ?? null,
          usefulMs: r.m.useful ?? null,
          dockMs: r.m.dock ?? null,
          allergiesRead: allergiesRead ? [allergiesRead.start, allergiesRead.end] : null,
          byClass,
          lowSafety: ws.filter((x) => ['patient', 'queue', ...SAFETY.map(([k]) => k)].includes(x.c) && x.prio !== 'High').map((x) => `${x.c}:${x.prio}`),
          highDeferred: ws.filter((x) => (x.c === 'step2' || x.c === 'step3') && x.prio !== 'Low').map((x) => `${x.u.slice(0, 50)}@${x.start}:${x.prio}`),
          firstStep3: firstStep3 ? { u: firstStep3.u.slice(0, 50), start: firstStep3.start } : null,
          js: js.map((j) => `${j.start}-${j.end} ${j.f} ${marks[j.f] ?? ''} ${j.prio}`),
          reads: ws.map((x) => `${x.start}-${x.end} ${x.prio} ${x.c} ${x.u.slice(0, 60)}`),
          writes: writes.length,
        };
        rows.push(row);
        note(`prio-${run}`, { a: row.allergiesMs, u: row.usefulMs, d: row.dockMs, byClass, lowSafety: row.lowSafety, highDeferred: row.highDeferred });
        record(row);
      } finally {
        await ctx.close();
      }
    }
    const sum = { kind: 'v22-prio-summary', allergiesMedian: median(rows.map((r) => r.allergiesMs)), usefulMedian: median(rows.map((r) => r.usefulMs)), dockMedian: median(rows.map((r) => r.dockMs)), runs: rows.map((r) => [r.allergiesMs, r.usefulMs, r.dockMs]) };
    note('prio-summary', sum);
    record(sum);
  });
});

// ============================================================================================ 2. cold start per route
test.describe('ui-tester verify20 cold @v22cold', () => {
  test('cold full load: today, patients, chart deep link', async ({ browser }, info) => {
    test.setTimeout(3_600_000);
    const routes = (process.env.V15_ROUTES ?? 'today,patients,chart').split(',');
    for (const route of routes) {
      for (let run = 1; run <= RUNS; run++) {
        let attempt = 0;
        for (;;) {
          attempt++;
          const { ctx, page, writes, cdp, reqs } = await newCtx(browser, info);
          let retry = false;
          try {
            await net(cdp, SLOW);
            // A/B probe (V15_BLOCK=2055.js,268.js,...): drop the chart preloads on a non-chart route (preload errors are ignored by the boot script)
            const block = (process.env.V15_BLOCK ?? '').split(',').filter(Boolean);
            if (block.length) await page.route((u) => u.pathname.includes(MOD) && block.includes(file(u.pathname)), (rt) => rt.abort());
            await page.addInitScript(`(${WATCH.toString()})(0)`);
            const url = route === 'chart' ? `${SPA_PATH}/patient/${SHAMIKA}/summary` : `${SPA_PATH}/${route}`;
            await page.goto(url, { waitUntil: 'commit', timeout: 120_000 });
            const done = route === 'chart' ? 'm.allergies !== undefined && m.useful !== undefined' : 'm.firstRow !== undefined || m.noSkel !== undefined';
            await page.waitForFunction(`(() => { const m = window.__m || {}; return ${done}; })()`, null, { timeout: 240_000, polling: 250 }).catch(() => undefined);
            await page.waitForTimeout(route === 'today' ? 12_000 : 3000);
            const r = await collect(page);
            const wire = new Map<string, number>();
            const prio = new Map<string, string>();
            const failed: Array<string> = [];
            for (const x of reqs.values()) {
              wire.set(x.url, x.bytes);
              prio.set(x.url, x.prio);
              if (x.failed) failed.push(`${x.failed} ${short(x.url)}`);
            }
            if (failed.some((f) => /NETWORK_CHANGED/.test(f))) retry = attempt < 3;
            const milestone = route === 'chart' ? r.m.useful ?? r.m.allergies : r.m.firstRow ?? r.m.noSkel;
            const mod = r.res.filter((e) => e.name.includes(MOD) && /\.(js|css)$/.test(e.name));
            const before = mod.filter((e) => milestone !== undefined && e.start <= milestone);
            const sumKB = (arr: Array<any>) => Number((arr.reduce((a, e) => a + (wire.get(e.name) ?? e.transfer ?? 0), 0) / 1024).toFixed(1));
            const marks = await markChunks(ctx, mod.map((e) => e.name));
            const fonts = r.res.filter((e) => /\.woff2?(\?|$)/.test(e.name)).map((e) => `${file(e.name)} ${e.start}-${e.end}`);
            const ws = r.res.filter((e) => /\/ws\//.test(e.name)).map((e) => `${e.start}-${e.end} ${prio.get(e.name) ?? '?'} ${classOf(short(e.name))} ${short(e.name).slice(0, 60)}`);
            // JS waves before the milestone: clusters of module-file start times more than 1.5 s apart
            const starts = before.map((e) => e.start).sort((a, b) => a - b);
            const waves = starts.filter((s, i) => i === 0 || s - starts[i - 1] > 1500).length;
            const row = {
              kind: 'v22-cold',
              route,
              blocked: block,
              run,
              attempt,
              loaderMs: r.m.loader ?? null,
              mainMs: r.m.main ?? null,
              firstRowMs: r.m.firstRow ?? null,
              firstRowText: r.m.firstRowText ?? null,
              noSkelMs: r.m.noSkel ?? null,
              allergiesMs: r.m.allergies ?? null,
              usefulMs: r.m.useful ?? null,
              dockMs: r.m.dock ?? null,
              appt: { first: r.m.apptFirst ?? null, seq: r.m.apptSeq ?? [] },
              moduleFiles: mod.length,
              moduleKB: sumKB(mod),
              moduleFilesBefore: before.length,
              moduleKBBefore: sumKB(before),
              waves,
              modFiles: mod.map((e) => `${e.start}-${e.end} ${file(e.name)} ${((wire.get(e.name) ?? 0) / 1024).toFixed(1)}KB ${marks[file(e.name)] ?? ''}`),
              fonts,
              ws,
              requests: r.res.length,
              wireKB: Math.round([...wire.values()].reduce((a, b) => a + b, 0) / 1024),
              failed,
              cls: Number(r.ls.reduce((a: number, b: any) => a + b.v, 0).toFixed(4)),
              writes: writes.length,
            };
            note(`cold-${route}-${run}`, { firstRow: row.firstRowMs, noSkel: row.noSkelMs, allergies: row.allergiesMs, useful: row.usefulMs, files: row.moduleFiles, kb: row.moduleKB, before: [row.moduleFilesBefore, row.moduleKBBefore], waves, fonts, appt: row.appt, failed: failed.length, attempt });
            record(row);
            if (run === 1) await shot(page, `cold-${route}`);
          } finally {
            await ctx.close();
          }
          if (!retry) break;
          note('retry', `${route} ${run} NETWORK_CHANGED`);
        }
      }
    }
  });
});

// ============================================================================================ 3. tap-only parts
interface TapCase {
  id: string;
  patient: string;
  button: RegExp;
  title: RegExp;
  close: string;
}
const TAPS: Array<TapCase> = [
  { id: 'start-visit', patient: GIGI, button: /^Start visit$/, title: /Start a visit/, close: 'Cancel' },
  { id: 'add-to-queue', patient: GIGI, button: /^Add to queue$/, title: /Add to queue/, close: 'Cancel' },
  { id: 'finish-visit', patient: SHAMIKA, button: /^Finish visit$/, title: /Finish visit/, close: 'Keep visit open' },
  { id: 'send-to', patient: SHAMIKA, button: /^Send to/, title: /Send to another queue/, close: 'Cancel' },
];

async function summaryOnSlow(page: Page, cdp: any, patient: string) {
  await page.goto(`${SPA_PATH}/settings`);
  await page.locator('main').first().waitFor({ timeout: 90_000 });
  await page.waitForTimeout(1000);
  await net(cdp, SLOW);
  await page.waitForTimeout(3000);
  await page.evaluate(`(${WATCH.toString()})(null)`);
  await spaNav(page, `/patient/${patient}/summary`);
}
const dockBtn = (page: Page, re: RegExp) => page.locator('[data-testid="action-dock"] button').filter({ hasText: re }).first();
const tNow = (page: Page) => page.evaluate(() => Math.round(performance.now() - (window as any).__t0));

test.describe('ui-tester verify20 tap-only parts @v22tap', () => {
  test('dock sheets: early tap frame -> real sheet in place; late tap at once; chunks after step 3', async ({ browser }, info) => {
    test.setTimeout(2_400_000);
    const only = process.env.V15_TAPS?.split(',');
    for (const c of TAPS.filter((x) => !only || only.includes(x.id))) {
      for (const when of ['early', 'late'] as const) {
        const { ctx, page, writes, cdp, reqs } = await newCtx(browser, info);
        try {
          await summaryOnSlow(page, cdp, c.patient);
          const btn = dockBtn(page, c.button);
          await btn.waitFor({ state: 'visible', timeout: 90_000 });
          // VERIFY17: the dock ignores taps while data-settling (BUG-0087 guard, DOCK_SETTLE_MS); "early" = first moment it accepts one
          await page.waitForFunction(() => !document.querySelector('[data-testid="action-dock"][data-settling="true"]'), null, { timeout: 10_000, polling: 16 }).catch(() => undefined);
          if (when === 'late') await page.waitForTimeout(18_000);
          const tapAt = await tNow(page);
          await btn.tap({ timeout: 10_000 });
          // real sheet: a visible dialog with the title and no skeleton / failure
          await page
            .waitForFunction((src) => {
              const re = new RegExp(src);
              return [...document.querySelectorAll('[role="dialog"]')].some((d) => {
                const t = (document.getElementById(d.getAttribute('aria-labelledby') ?? '')?.textContent ?? '').trim();
                return re.test(t) && !d.querySelector('[data-testid="sheet-skeleton"]') && !d.querySelector('[data-testid="sheet-failed"]') && (d as HTMLElement).getBoundingClientRect().height > 0;
              });
            }, c.title.source, { timeout: 60_000, polling: 16 })
            .catch(() => undefined);
          await page.waitForTimeout(Number(process.env.V23_SHOT_WAIT ?? 800)); // VERIFY23: V23_SHOT_WAIT=6000 for settled held-sheet shots
          const sheetShot = await shot(page, `tap-${c.id}-${when}${process.env.V22_TEXT200 ? '-text200' : ''}${process.env.V23_SHOT_WAIT ? '-settled' : ''}-${info.project.name.replace('phone-', '')}`);
          const ax = await axe(page);
          const r = await collect(page);
          const dl = r.dlg.filter((d: any) => d.t >= tapAt - 50);
          const states = dl.filter((d: any) => d.ev === 'state');
          const firstFrame = states.find((d: any) => c.title.test(d.sig));
          const real = states.find((d: any) => new RegExp(`${c.title.source}[^/]*\\|real`).test(d.sig));
          const news = dl.filter((d: any) => d.ev === 'new');
          const ws = r.res.filter((e) => e.start >= 0 && /\/ws\//.test(e.name)).map((e) => ({ c: classOf(short(e.name)), start: e.start, end: e.end, u: short(e.name) }));
          const firstStep3 = ws.filter((x) => x.c === 'step3').sort((a, b) => a.start - b.start)[0] ?? null;
          const marks = await markChunks(ctx, r.res.map((e) => e.name));
          const prioBy = new Map<string, string>();
          for (const x of reqs.values()) prioBy.set(x.url, x.prio);
          const js = r.res.filter((e) => e.start >= 0 && e.name.includes(MOD) && /\.js$/.test(e.name)).map((e) => `${e.start}-${e.end} ${file(e.name)} ${marks[file(e.name)] ?? ''} ${prioBy.get(e.name) ?? '?'}`);
          const dockJs = r.res.filter((e) => e.start >= 0 && e.name.includes(MOD) && /\.js$/.test(e.name) && /visit-sheets|send-to|queue/.test(marks[file(e.name)] ?? '')).map((e) => ({ f: file(e.name), mark: marks[file(e.name)], start: e.start, end: e.end, prio: prioBy.get(e.name) ?? '?' }));
          const firstStep2 = ws.filter((x) => x.c === 'step2').sort((a, b) => a.start - b.start)[0] ?? null;
          const settledAt = real ? real.t + 400 : null;
          const clsAfterSettle = settledAt === null ? null : r.ls.filter((x: any) => x.t >= settledAt);
          const row = {
            kind: 'v22-tap',
            text200: Boolean(process.env.V22_TEXT200),
            slots: { meds: r.m.slot_meds ?? null, vitals: r.m.slot_vitals ?? null, lists: r.m.slot_lists ?? null, rest: r.m.slot_rest ?? null },
            dockJs,
            firstStep2At: firstStep2?.start ?? null,
            clsAfterSettle,
            clsAfterSettleSum: clsAfterSettle ? Number(clsAfterSettle.reduce((a: number, x: any) => a + x.v, 0).toFixed(4)) : null,
            clsSum: Number(r.ls.filter((x: any) => x.t >= tapAt).reduce((a: number, x: any) => a + x.v, 0).toFixed(4)),
            id: c.id,
            when,
            tapAt,
            dockAt: r.m.dock ?? null,
            step3At: firstStep3?.start ?? null,
            beforeStep3: firstStep3 === null || tapAt < firstStep3.start,
            frameAfterTapMs: firstFrame ? firstFrame.t - tapAt : null,
            frameWasSkeleton: firstFrame ? /\|skel/.test(firstFrame.sig) : null,
            frameFooter: firstFrame?.footer ?? null,
            realAfterTapMs: real ? real.t - tapAt : null,
            sameTop: firstFrame && real ? firstFrame.sig.split('|').pop() === real.sig.split('|').pop() : null,
            dialogsInserted: news.map((d: any) => `${d.t - tapAt}ms ${d.title} anim=${d.anim} still=${d.still} skel=${d.skel} top=${d.rect[0]} h=${d.rect[1]}`),
            slideIns: news.filter((d: any) => d.anim && d.anim !== 'none' && !d.still).length,
            states: states.map((d: any) => `${d.t - tapAt}ms ${d.sig} [${(d.footer ?? []).join(',')}]`),
            cls: r.ls.filter((x: any) => x.t >= tapAt),
            js,
            axe: ax,
            writes: writes.length,
            shot: sheetShot,
          };
          note(`tap-${c.id}-${when}`, { frame: row.frameAfterTapMs, skel: row.frameWasSkeleton, real: row.realAfterTapMs, before: row.beforeStep3, slideIns: row.slideIns, inserted: row.dialogsInserted, states: row.states });
          record(row);
          // close without writing
          await page.getByRole('button', { name: c.close, exact: true }).last().tap({ timeout: 5000 }).catch(async () => page.keyboard.press('Escape'));
          await page.waitForTimeout(500);
        } finally {
          await ctx.close();
        }
      }
    }
  });

  test('airplane mode on the first tap: failed frame + Try again, works once online', async ({ browser }, info) => {
    test.setTimeout(600_000);
    const { ctx, page, writes, cdp } = await newCtx(browser, info);
    try {
      await summaryOnSlow(page, cdp, GIGI);
      const btn = dockBtn(page, /^Start visit$/);
      await btn.waitFor({ state: 'visible', timeout: 90_000 });
      await page.waitForFunction(() => !document.querySelector('[data-testid="action-dock"][data-settling="true"]'), null, { timeout: 10_000, polling: 16 }).catch(() => undefined);
      await net(cdp, OFFLINE);
      const tapAt = await tNow(page);
      await btn.tap({ timeout: 10_000 });
      const failed = await page.locator('[role="dialog"] [data-testid="sheet-failed"]').waitFor({ state: 'visible', timeout: 30_000 }).then(() => true).catch(() => false);
      await page.waitForTimeout(500);
      const failedText = failed ? ((await page.locator('[role="dialog"] [data-testid="sheet-failed"]').first().textContent()) ?? '').trim() : null;
      const failedShot = await shot(page, 'tap-offline-failed');
      const axFailed = await axe(page);
      const tryBtn = page.locator('[role="dialog"] [data-testid="sheet-failed"] button').filter({ hasText: /Try again/ }).first();
      const tryBox = await tryBtn.boundingBox();
      // still offline: Try again stays on the failed frame
      await tryBtn.tap().catch(() => undefined);
      await page.waitForTimeout(3000);
      const offlineRetry = await page.locator('[role="dialog"] [data-testid="sheet-failed"]').count();
      await net(cdp, SLOW);
      await page.waitForTimeout(1500);
      await page.locator('[role="dialog"] [data-testid="sheet-failed"] button').filter({ hasText: /Try again/ }).first().tap().catch(() => undefined);
      const real = await page
        .waitForFunction(() => [...document.querySelectorAll('[role="dialog"]')].some((d) => /Start a visit/.test(document.getElementById(d.getAttribute('aria-labelledby') ?? '')?.textContent ?? '') && !d.querySelector('[data-testid="sheet-skeleton"],[data-testid="sheet-failed"]')), null, { timeout: 60_000, polling: 50 })
        .then(() => true)
        .catch(() => false);
      await page.waitForTimeout(800);
      const realShot = await shot(page, 'tap-offline-then-online');
      const r = await collect(page);
      const row = { kind: 'v22-tap-offline', tapAt, failed, failedText, tryAgainBox: tryBox ? [Math.round(tryBox.width), Math.round(tryBox.height)] : null, offlineRetryStillFailed: offlineRetry > 0, realAfterOnline: real, states: r.dlg.filter((d: any) => d.ev === 'state' && d.t >= tapAt).map((d: any) => `${d.t - tapAt}ms ${d.sig} [${(d.footer ?? []).join(',')}]`), axeFailed: axFailed, writes: writes.length, shots: [failedShot, realShot] };
      note('tap-offline', row);
      record(row);
    } finally {
      await ctx.close();
    }
  });

  test('growth: child frame then rows without a jump; adult no growth chunk', async ({ browser }, info) => {
    test.setTimeout(600_000);
    for (const [who, uuid] of [
      ['child', CHILD],
      ['adult', GIGI],
    ] as const) {
      const { ctx, page, writes, cdp } = await newCtx(browser, info);
      try {
        await summaryOnSlow(page, cdp, uuid);
        await page.waitForFunction('(() => { const m = window.__m || {}; return m.useful !== undefined; })()', null, { timeout: 90_000, polling: 100 }).catch(() => undefined);
        await page.waitForTimeout(20_000);
        if (who === 'child') await page.locator('#amrs-growth').scrollIntoViewIfNeeded().catch(() => undefined);
        await page.waitForTimeout(500);
        const gShot = who === 'child' ? await shot(page, 'growth-child') : null;
        const r = await collect(page);
        const marks = await markChunks(ctx, r.res.map((e) => e.name));
        const growthChunks = Object.entries(marks).filter(([, v]) => /^growth \(/.test(v)).map(([k]) => k);
        const js = r.res.filter((e) => e.start >= 0 && e.name.includes(MOD) && /\.js$/.test(e.name)).map((e) => `${e.start}-${e.end} ${file(e.name)} ${marks[file(e.name)] ?? ''}`);
        const row = { kind: 'v22-growth', who, growthSeq: r.growth, growthOnlyChunks: growthChunks, js, layoutShifts: r.ls, cls: Number(r.ls.reduce((a: number, b: any) => a + b.v, 0).toFixed(4)), useful: r.m.useful ?? null, writes: writes.length, shot: gShot };
        note(`growth-${who}`, row);
        record(row);
      } finally {
        await ctx.close();
      }
    }
  });
});

// ============================================================================================ 4. assistant first open
// VERIFY24 (BUG-0200 step 4): axe (all impacts) + keyboard Tab order on an open held sheet. Read-only (writes aborted).
test.describe('ui-tester verify24 held sheet a11y @v24held', () => {
  test('held Add to queue / Finish visit: no scrollable-region-focusable / aria-hidden-focus; Tab reaches body then footer', async ({ browser }, info) => {
    test.setTimeout(900_000);
    const only = process.env.V15_TAPS?.split(',');
    for (const c of TAPS.filter((x) => (only ? only.includes(x.id) : ['add-to-queue', 'finish-visit'].includes(x.id)))) {
      const { ctx, page, writes, cdp } = await newCtx(browser, info);
      try {
        await summaryOnSlow(page, cdp, c.patient);
        const btn = dockBtn(page, c.button);
        await btn.waitFor({ state: 'visible', timeout: 90_000 });
        await page.waitForFunction(() => !document.querySelector('[data-testid="action-dock"][data-settling="true"]'), null, { timeout: 10_000, polling: 16 }).catch(() => undefined);
        await btn.tap({ timeout: 10_000 });
        await page
          .waitForFunction((src) => [...document.querySelectorAll('[role="dialog"]')].some((d) => new RegExp(src).test((document.getElementById(d.getAttribute('aria-labelledby') ?? '')?.textContent ?? '').trim()) && !d.querySelector('[data-testid="sheet-skeleton"]')), c.title.source, { timeout: 60_000, polling: 50 })
          .catch(() => undefined);
        await page.waitForTimeout(6000);
        await net(cdp, FAST);
        const held = await page.evaluate(() => Boolean(document.querySelector('[role="dialog"][data-held="true"]')));
        const full = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
        const all = full.violations.map((v) => ({ id: v.id, impact: v.impact, n: v.nodes.length, t: v.nodes.slice(0, 3).map((n) => n.target.join(' ')) }));
        const watched = all.filter((v) => ['scrollable-region-focusable', 'aria-hidden-focus'].includes(v.id));
        const body = await page.evaluate(() => {
          const d = document.querySelector('[role="dialog"][data-held="true"]') ?? [...document.querySelectorAll('[role="dialog"]')].pop();
          const b = d?.querySelector('[data-scroll-body]') as HTMLElement | null;
          const reserves = [...(d?.querySelectorAll('[data-testid$="-reserve"]') ?? [])].map((r) => ({ ah: r.getAttribute('aria-hidden'), vis: getComputedStyle(r).visibility, btnTab: [...r.querySelectorAll('button')].map((x) => x.getAttribute('tabindex')) }));
          return b ? { role: b.getAttribute('role'), tabindex: b.getAttribute('tabindex'), labelledby: b.getAttribute('aria-labelledby'), name: document.getElementById(b.getAttribute('aria-labelledby') ?? '')?.textContent?.trim(), sh: b.scrollHeight, ch: b.clientHeight, oy: getComputedStyle(b).overflowY, reserves } : { none: true, reserves };
        });
        // keyboard: focus the dialog, then Tab
        await page.evaluate(() => (document.querySelector('[role="dialog"][data-held="true"]') as HTMLElement | null ?? [...document.querySelectorAll('[role="dialog"]')].pop() as HTMLElement)?.focus());
        const order: Array<string> = [];
        for (let i = 0; i < 18; i++) {
          await page.keyboard.press('Tab');
          order.push(
            await page.evaluate(() => {
              const a = document.activeElement as HTMLElement | null;
              if (!a) return 'none';
              const where = a.closest('[data-sheet-foot]') ? 'FOOT' : a.hasAttribute('data-scroll-body') ? 'BODY' : a.closest('[data-scroll-body]') ? 'in-body' : a.closest('[role="dialog"]') ? 'head' : 'OUTSIDE';
              const rsv = a.closest('[data-testid$="-reserve"]') ? ' RESERVE!' : '';
              return `${where}:${a.tagName.toLowerCase()}${a.getAttribute('role') ? `[${a.getAttribute('role')}]` : ''} "${(a.getAttribute('aria-label') || a.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 40)}"${rsv}`;
            }),
          );
        }
        const firstBody = order.findIndex((x) => x.startsWith('BODY'));
        const firstFoot = order.findIndex((x) => x.startsWith('FOOT'));
        const row = { kind: 'v24-held-a11y', id: c.id, cfg: info.project.name, text200: Boolean(process.env.V22_TEXT200), held, watched, all, body, order, bodyBeforeFoot: firstBody >= 0 && firstFoot > firstBody, reserveFocused: order.some((x) => x.includes('RESERVE')), outside: order.filter((x) => x.startsWith('OUTSIDE')).length, writes: writes.length, shot: await shot(page, `held-a11y-${c.id}-${info.project.name.replace('phone-', '')}`) };
        note(`held-a11y-${c.id}`, { held, watched, bodyBeforeFoot: row.bodyBeforeFoot, order: order.slice(0, 10) });
        record(row);
      } finally {
        await ctx.close();
      }
    }
  });
});

test.describe('ui-tester verify20 assistant @v22assist', () => {
  const askBtn = (page: Page) => page.getByRole('button', { name: 'Ask the assistant' }).first();
  const waitReal = (page: Page) =>
    page
      .waitForFunction(() => [...document.querySelectorAll('[role="dialog"]')].some((d) => (d as HTMLElement).getBoundingClientRect().height > 0 && !d.querySelector('[data-testid="sheet-skeleton"],[data-testid="sheet-failed"]') && !/Opening the assistant/.test(document.getElementById(d.getAttribute('aria-labelledby') ?? '')?.textContent ?? '')), null, { timeout: 90_000, polling: 16 })
      .then(() => true)
      .catch(() => false);

  test('Today (no prefetch yet), chart after step 3, offline', async ({ browser }, info) => {
    test.setTimeout(900_000);
    // a. Today, slow 3G, tap within 15 s of the shell mount
    {
      const { ctx, page, writes, cdp } = await newCtx(browser, info);
      try {
        await page.goto(`${SPA_PATH}/today`);
        await askBtn(page).waitFor({ timeout: 90_000 });
        const mountedAt = Date.now();
        await net(cdp, SLOW);
        await page.evaluate(`(${WATCH.toString()})(null)`);
        await page.waitForTimeout(1000);
        const tapAt = await tNow(page);
        await askBtn(page).tap();
        const ok = await waitReal(page);
        await page.waitForTimeout(600);
        const s = await shot(page, 'assist-today');
        const r = await collect(page);
        const marks = await markChunks(ctx, r.res.map((e) => e.name));
        const row = { kind: 'v22-assist', where: 'today', tapAfterMountMs: Date.now() - mountedAt, real: ok, states: r.dlg.filter((d: any) => d.t >= tapAt - 20).map((d: any) => (d.ev === 'state' ? `${d.t - tapAt}ms ${d.sig}` : `${d.t - tapAt}ms NEW ${d.title} anim=${d.anim} still=${d.still} skel=${d.skel}`)), js: r.res.filter((e) => e.start >= 0 && e.name.includes(MOD) && /\.js$/.test(e.name)).map((e) => `${e.start - tapAt}-${e.end - tapAt} ${file(e.name)} ${marks[file(e.name)] ?? ''}`), axe: await axe(page), writes: writes.length, shot: s };
        note('assist-today', row);
        record(row);
      } finally {
        await ctx.close();
      }
    }
    // b. chart after step 3 + idle: prefetched, opens at once
    {
      const { ctx, page, writes, cdp } = await newCtx(browser, info);
      try {
        await summaryOnSlow(page, cdp, SHAMIKA);
        await page.waitForFunction('(() => { const m = window.__m || {}; return m.dock !== undefined; })()', null, { timeout: 90_000, polling: 100 }).catch(() => undefined);
        await page.waitForTimeout(25_000);
        const tapAt = await tNow(page);
        await askBtn(page).tap();
        const ok = await waitReal(page);
        await page.waitForTimeout(600);
        const s = await shot(page, 'assist-chart');
        const r = await collect(page);
        const marks = await markChunks(ctx, r.res.map((e) => e.name));
        const states = r.dlg.filter((d: any) => d.t >= tapAt - 20);
        const row = { kind: 'v22-assist', where: 'chart-after-step3', real: ok, sawFrame: states.some((d: any) => /Opening the assistant/.test(d.sig ?? d.title ?? '')), states: states.map((d: any) => (d.ev === 'state' ? `${d.t - tapAt}ms ${d.sig}` : `${d.t - tapAt}ms NEW ${d.title} anim=${d.anim} still=${d.still}`)), js: r.res.filter((e) => e.start >= 0 && e.name.includes(MOD) && /\.js$/.test(e.name)).map((e) => `${e.start - tapAt}-${e.end - tapAt} ${file(e.name)} ${marks[file(e.name)] ?? ''}`), writes: writes.length, shot: s };
        note('assist-chart', row);
        record(row);
      } finally {
        await ctx.close();
      }
    }
    // c. offline on the first open: failed frame + Try again; online again -> sheet
    {
      const { ctx, page, writes, cdp } = await newCtx(browser, info);
      try {
        await page.goto(`${SPA_PATH}/today`);
        await askBtn(page).waitFor({ timeout: 90_000 });
        await page.evaluate(`(${WATCH.toString()})(null)`);
        await net(cdp, OFFLINE);
        await page.waitForTimeout(500);
        const tapAt = await tNow(page);
        await askBtn(page).tap();
        const failed = await page.locator('[role="dialog"] [data-testid="sheet-failed"]').waitFor({ state: 'visible', timeout: 30_000 }).then(() => true).catch(() => false);
        await page.waitForTimeout(500);
        const text = failed ? ((await page.locator('[role="dialog"] [data-testid="sheet-failed"]').first().textContent()) ?? '').trim() : null;
        const s1 = await shot(page, 'assist-offline-failed');
        const ax = await axe(page);
        await net(cdp, FAST);
        await page.waitForTimeout(1000);
        await page.locator('[role="dialog"] [data-testid="sheet-failed"] button').filter({ hasText: /Try again/ }).first().tap().catch(() => undefined);
        const ok = await waitReal(page);
        await page.waitForTimeout(600);
        const s2 = await shot(page, 'assist-offline-then-online');
        const r = await collect(page);
        const row = { kind: 'v22-assist', where: 'today-offline', failed, text, realAfterOnline: ok, states: r.dlg.filter((d: any) => d.ev === 'state' && d.t >= tapAt - 20).map((d: any) => `${d.t - tapAt}ms ${d.sig}`), axeFailed: ax, writes: writes.length, shots: [s1, s2] };
        note('assist-offline', row);
        record(row);
      } finally {
        await ctx.close();
      }
    }
  });
});

// ============================================================================================ 5. fonts
function zz(): { uuid: string; name: string } {
  return JSON.parse(fs.readFileSync(ZZ_FILE, 'utf8'));
}
test.describe('ui-tester verify20 fonts @v22fonts', () => {
  test('setup: Zzvf patient with a Latin-ext name', async () => {
    if (fs.existsSync(ZZ_FILE)) return;
    const api = await adminApi();
    const oid = (await (await api.post(`${REST}/idgen/identifiersource/${IDGEN_SOURCE}/identifier`, { data: {} })).json()).identifier;
    const sfx = String(Date.now()).slice(-4).replace(/\d/g, (d) => 'abcdefghij'[Number(d)]);
    const family = `Dvořák${sfx}`;
    const r = await api.post(`${REST}/patient`, { data: { person: { names: [{ givenName: 'Zzvf Łucja', familyName: family }], gender: 'F', birthdate: '1980-05-02' }, identifiers: [{ identifier: oid, identifierType: OPENMRS_ID, location: LOCATION, preferred: true }] } });
    if (!r.ok()) throw new Error(`patient ${r.status()} ${await r.text()}`);
    const uuid = (await r.json()).uuid as string;
    fs.mkdirSync(OUT, { recursive: true });
    fs.writeFileSync(ZZ_FILE, JSON.stringify({ uuid, name: `Zzvf Łucja ${family}` }));
    record({ kind: 'zz-created', uuid, name: `Zzvf Łucja ${family}` });
    await api.dispose();
  });

  test('English screens: latin files only; Latin-ext name: -ext files; desktop styled', async ({ browser }, info) => {
    test.setTimeout(600_000);
    const fontsOf = (res: Array<any>) => res.filter((e) => /\.woff2?(\?|$)/.test(e.name)).map((e) => file(e.name));
    // English: today -> patients -> a chart (LAN, fresh context)
    {
      const { ctx, page } = await newCtx(browser, info);
      try {
        const seen: Array<string> = [];
        page.on('request', (q) => {
          if (/\.woff2?(\?|$)/.test(q.url())) seen.push(`${file(q.url())} @${short(page.url()).replace(/^.*agenticmrs/, '')}`);
        });
        for (const p of ['/today', '/patients', `/patient/${SHAMIKA}/summary`]) {
          await page.goto(`${SPA_PATH}${p}`);
          await page.locator('main').first().waitFor({ timeout: 60_000 });
          await page.waitForTimeout(4000);
        }
        const rendered = await page.evaluate(async () => {
          await document.fonts.ready;
          return { inter: document.fonts.check('16px Inter', 'Abc'), fraunces: document.fonts.check('600 24px Fraunces', 'Abc'), loaded: [...document.fonts].filter((f) => f.status === 'loaded').map((f) => `${f.family} ${f.weight} ${f.unicodeRange.slice(0, 14)}`), h1: getComputedStyle(document.querySelector('h1') ?? document.body).fontFamily.slice(0, 40), body: getComputedStyle(document.body).fontFamily.slice(0, 40) };
        });
        const row = { kind: 'v22-fonts', where: 'english', requested: seen, rendered };
        note('fonts-english', row);
        record(row);
      } finally {
        await ctx.close();
      }
    }
    // Latin-ext name
    if (fs.existsSync(ZZ_FILE)) {
      const z = zz();
      const { ctx, page } = await newCtx(browser, info);
      try {
        await page.goto(`${SPA_PATH}/today`);
        await page.locator('main').first().waitFor({ timeout: 60_000 });
        await page.waitForTimeout(3000);
        const r0 = await page.evaluate(() => (performance.getEntriesByType('resource') as PerformanceResourceTiming[]).map((e) => ({ name: e.name })));
        await spaNav(page, `/patient/${z.uuid}/summary`);
        await page.getByText('Łucja', { exact: false }).first().waitFor({ timeout: 60_000 });
        await page.waitForTimeout(3000);
        const r1 = await page.evaluate(() => (performance.getEntriesByType('resource') as PerformanceResourceTiming[]).map((e) => ({ name: e.name })));
        const s = await shot(page, 'fonts-latin-ext-name');
        const glyph = await page.evaluate(async () => {
          await document.fonts.ready;
          const el = [...document.querySelectorAll('h1, h2, [class*="name"]')].find((e) => /Łucja/.test(e.textContent ?? '')) as HTMLElement | undefined;
          return { el: el ? `${el.tagName} ${getComputedStyle(el).fontFamily.slice(0, 40)} ${getComputedStyle(el).fontWeight}` : null, interExt: document.fonts.check('16px Inter', 'Łř'), loaded: [...document.fonts].filter((f) => f.status === 'loaded').map((f) => `${f.family} ${f.unicodeRange.slice(0, 14)}`) };
        });
        const row = { kind: 'v22-fonts', where: 'latin-ext-name', name: z.name, beforeNav: fontsOf(r0), afterNav: fontsOf(r1), glyph, shot: s };
        note('fonts-ext', row);
        record(row);
      } finally {
        await ctx.close();
      }
    }
    // desktop "Full system" pages still styled
    {
      const { ctx, page } = await newCtx(browser, info, { width: 1280, height: 800 }, false);
      try {
        const out: Array<any> = [];
        for (const p of ['/openmrs/spa/home', `/openmrs/spa/patient/${SHAMIKA}/chart/Patient%20Summary`]) {
          await page.goto(p);
          await page.waitForFunction(() => !document.getElementById('amrs-boot'), null, { timeout: 90_000 }).catch(() => undefined);
          await page.waitForTimeout(6000);
          const s = await shot(page, `desktop-${p.includes('chart') ? 'chart' : 'home'}`);
          const st = await page.evaluate(() => {
            const h = document.querySelector('h1, h2, h3, h4') as HTMLElement | null;
            const css = [...document.styleSheets].length;
            const btn = document.querySelector('.cds--btn, button') as HTMLElement | null;
            return { url: location.pathname.slice(0, 60), sheets: css, h: h ? `${h.tagName} "${(h.textContent ?? '').trim().slice(0, 30)}" ${getComputedStyle(h).fontFamily.slice(0, 50)} w${getComputedStyle(h).fontWeight}` : null, body: getComputedStyle(document.body).fontFamily.slice(0, 50), header: Boolean(document.querySelector('.cds--header, header')), btnBg: btn ? getComputedStyle(btn).backgroundColor : null, fonts: (performance.getEntriesByType('resource') as PerformanceResourceTiming[]).filter((e) => /\.woff2?/.test(e.name)).map((e) => e.name.replace(/^.*\//, '')) };
          });
          out.push({ ...st, shot: s });
        }
        const row = { kind: 'v22-desktop', pages: out };
        note('desktop', row);
        record(row);
      } finally {
        await ctx.close();
      }
    }
  });

  test('cleanup: void the Zzvf patient', async () => {
    test.skip(!process.env.V15_CLEANUP, 'V15_CLEANUP=1');
    if (!fs.existsSync(ZZ_FILE)) return;
    const z = zz();
    const api = await adminApi();
    const encs = (await (await api.get(`${REST}/encounter?patient=${z.uuid}&v=custom:(uuid)`)).json()).results ?? [];
    for (const e of encs) await api.delete(`${REST}/encounter/${e.uuid}?reason=ui-tester+verify17+cleanup`).catch(() => undefined);
    const visits = (await (await api.get(`${REST}/visit?patient=${z.uuid}&includeInactive=true&v=custom:(uuid)`)).json()).results ?? [];
    for (const v of visits) await api.delete(`${REST}/visit/${v.uuid}?reason=ui-tester+verify17+cleanup`).catch(() => undefined);
    const d = await api.delete(`${REST}/patient/${z.uuid}?reason=ui-tester+verify17+cleanup`);
    record({ kind: 'zz-voided', uuid: z.uuid, encounters: encs.length, visits: visits.length, status: d.status() });
    fs.renameSync(ZZ_FILE, ZZ_FILE.replace('.json', `.voided-${Date.now()}.json`));
    await api.dispose();
  });
});

// ============================================================================================ 6. VERIFY17 nav from the Patients list
const CRITK = 'e508fa15-1060-4ba9-94cf-405d743e17e4';
const NAV_PT: Record<string, string> = { shamika: SHAMIKA, critk: CRITK, gigi: GIGI };
/** The 6 reads first-screen sections sent at mount (VERIFY15: all Low, at ~40 ms). Acks are now a step-1 safety read. */
const MOUNT6: Array<[string, RegExp]> = [
  ['flowsheet', /^fhir2\/R4\/Observation\?patient=P&code=/],
  ['programs', /^rest\/v1\/programenrollment\?/],
  ['relationship', /^rest\/v1\/relationship\?/],
  ['acks', /^rest\/v1\/agenticmrs\/criticalresult\?patient=/],
  ['visittype', /^rest\/v1\/visittype/],
  ['queueList', /^rest\/v1\/queue\?/],
];
/** The reads the strip waits for (summary-load-phase.ts stripReadUrls + the Patient read). */
const STRIP: Array<[string, RegExp]> = [
  ['patient', /^fhir2\/R4\/Patient\/P(\?|$)/],
  ['allergies', /^fhir2\/R4\/AllergyIntolerance\?/],
  ['allergyStatus', /^rest\/v1\/patient\/P\?v=custom:\(uuid,allergyStatus\)/],
  ['labs', /^fhir2\/R4\/Observation\?patient=P&category=laboratory/],
  ['acks', /^rest\/v1\/agenticmrs\/criticalresult\?patient=/],
  ['meds', /^fhir2\/R4\/MedicationRequest\?/],
];
const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function navFromList(browser: any, info: any, key: string, run: number, extra = false) {
  const uuid = NAV_PT[key];
  const { ctx, page, writes, cdp, reqs } = await newCtx(browser, info);
  try {
    const pn = await (await ctx.request.get(`${BASE}/ws/rest/v1/patient/${uuid}?v=custom:(person:(preferredName:(givenName,familyName)))`)).json();
    const given: string = pn.person.preferredName.givenName;
    const family: string = pn.person.preferredName.familyName;
    await page.goto(`${SPA_PATH}/patients`);
    await page.locator('main').first().waitFor({ timeout: 90_000 });
    const search = page.getByRole('searchbox').first();
    await search.fill(`${given} ${family}`);
    const rowBtn = page.locator('[data-testid="search-anchor"]').getByRole('button', { name: new RegExp(`^(?!Add ).*${escRe(given)}.*${escRe(family)}`) }).first();
    await rowBtn.waitFor({ state: 'visible', timeout: 60_000 });
    await page.waitForTimeout(1500);
    await net(cdp, SLOW);
    await page.waitForTimeout(3000);
    const conn = await page.evaluate(() => { const c = (navigator as any).connection; return c ? { et: c.effectiveType, rtt: c.rtt, down: c.downlink, saveData: c.saveData } : null; });
    const navProto = await page.evaluate(() => (performance.getEntriesByType('navigation')[0] as any)?.nextHopProtocol ?? null);
    reqs.clear();
    await page.evaluate(`(${WATCH.toString()})(null)`);
    await rowBtn.tap({ timeout: 10_000 });
    await page.waitForFunction('(() => { const m = window.__m || {}; return m.allergies !== undefined && m.useful !== undefined && m.dock !== undefined; })()', null, { timeout: 90_000, polling: 100 }).catch(() => undefined);
    await page.waitForTimeout(12_000);
    const r = await collect(page);
    const prioBy = new Map<string, string>();
    for (const x of reqs.values()) prioBy.set(x.url, x.prio);
    const ws = r.res
      .filter((e) => e.start >= 0 && /\/ws\//.test(e.name))
      .sort((a, b) => a.start - b.start)
      .map((e) => ({ u: short(e.name), prio: prioBy.get(e.name) ?? '?', start: e.start, end: e.end, proto: e.proto }));
    const find = (re: RegExp) => ws.filter((x) => re.test(x.u));
    const patientReads = ws.filter((x) => STRIP[0][1].test(x.u));
    const p0 = patientReads[0] ?? null;
    const patientIdx = p0 ? ws.indexOf(p0) + 1 : null;
    const stripEnd = Math.max(...STRIP.map(([, re]) => find(re)[0]?.end ?? -1));
    const mount = MOUNT6.map(([k, re]) => {
      const x = find(re)[0];
      return { k, start: x?.start ?? null, end: x?.end ?? null, prio: x?.prio ?? null };
    });
    const lowMount = mount.filter((x) => x.k !== 'acks' && x.start !== null);
    const acks = mount.find((x) => x.k === 'acks')!;
    const strip = STRIP.map(([k, re]) => {
      const x = find(re)[0];
      return `${k} ${x ? `${x.start}-${x.end} ${x.prio}` : 'none'}`;
    });
    const row = {
      kind: 'v22-nav',
      patient: key,
      run,
      extra,
      proto: ws[0]?.proto ?? null,
      conn,
      navProto,
      allergiesMs: r.m.allergies ?? null,
      usefulMs: r.m.useful ?? null,
      dockMs: r.m.dock ?? null,
      vitalsMs: r.m.vitals ?? null,
      flowsheetMs: r.m.flowsheet ?? null,
      slots: { meds: r.m.slot_meds ?? null, vitals: r.m.slot_vitals ?? null, lists: r.m.slot_lists ?? null, rest: r.m.slot_rest ?? null },
      dockJs: r.res.filter((e) => e.start >= 0 && e.name.includes(MOD) && /\.js$/.test(e.name)).slice(0, 8).map((e) => `${e.start}-${e.end} ${file(e.name)} ${prioBy.get(e.name) ?? '?'}`),
      patientReads: patientReads.length,
      patientIdx,
      patientRead: p0 ? [p0.start, p0.end, p0.prio] : null,
      allergiesRead: find(STRIP[1][1])[0] ? [find(STRIP[1][1])[0].start, find(STRIP[1][1])[0].end] : null,
      medsRead: find(STRIP[5][1])[0] ? [find(STRIP[5][1])[0].start, find(STRIP[5][1])[0].end] : null,
      stripEnd,
      strip,
      acks,
      mount: mount.map((x) => `${x.k} ${x.start}-${x.end} ${x.prio}`),
      lowMountFirstStart: lowMount.length ? Math.min(...lowMount.map((x) => x.start!)) : null,
      lowMountAfterStrip: lowMount.length ? lowMount.every((x) => x.start! >= stripEnd - 5) : null,
      first10: ws.slice(0, 10).map((x) => `${x.start} ${x.prio} ${x.u.slice(0, 45)}`),
      reads: ws.map((x) => `${x.start}-${x.end} ${x.prio} ${x.u.slice(0, 60)}`),
      writes: writes.length,
    };
    note(`nav-${key}-${run}${extra ? '-extra' : ''}`, { a: row.allergiesMs, u: row.usefulMs, d: row.dockMs, v: row.vitalsMs, f: row.flowsheetMs, pIdx: patientIdx, p: row.patientRead, n: row.patientReads, acks: acks.prio, lowAfter: row.lowMountAfterStrip, lowFirst: row.lowMountFirstStart, stripEnd, conn });
    record(row);
    if (run === 1 && !extra) await shot(page, `nav-${key}`);
    return row;
  } finally {
    await ctx.close();
  }
}

test.describe('ui-tester verify20 nav from the Patients list @v22nav', () => {
  test('slow 3G, chart opened from the Patients list: patient read, allergies, medicines, vitals, mount reads', async ({ browser }, info) => {
    test.setTimeout(3_600_000);
    const keys = (process.env.V17_PATIENTS ?? 'shamika,critk,gigi').split(',');
    const all: Array<any> = [];
    for (const key of keys) {
      const rows: Array<any> = [];
      for (let run = 1; run <= RUNS; run++) rows.push(await navFromList(browser, info, key, run));
      // load from other lanes: a run > 30 % off the other two (medicines time) is repeated once and noted
      const outlier = (i: number) => {
        const others = rows.filter((_, j) => j !== i).map((x) => x.usefulMs).filter((x) => typeof x === 'number');
        const v = rows[i].usefulMs;
        if (typeof v !== 'number' || others.length < 2) return typeof v !== 'number';
        const ref = (others[0] + others[1]) / 2;
        return Math.abs(v - ref) / ref > 0.3;
      };
      const out = rows.map((_, i) => i).filter(outlier);
      for (const i of out) {
        rows[i].outlier = true;
        record({ kind: 'v22-outlier', patient: key, run: rows[i].run, usefulMs: rows[i].usefulMs, others: rows.filter((_, j) => j !== i).map((x) => x.usefulMs) });
        rows.push(await navFromList(browser, info, key, rows[i].run, true));
      }
      const kept = rows.filter((x) => !x.outlier);
      const sum = {
        kind: 'v22-nav-summary',
        patient: key,
        runs: kept.map((x) => ({ a: x.allergiesMs, u: x.usefulMs, d: x.dockMs, v: x.vitalsMs, f: x.flowsheetMs, rest: x.slots?.rest, pIdx: x.patientIdx, p: x.patientRead, acks: x.acks.prio, lowAfter: x.lowMountAfterStrip })),
        repeated: out.map((i) => rows[i].run),
        allergiesMedian: median(kept.map((x) => x.allergiesMs)),
        usefulMedian: median(kept.map((x) => x.usefulMs)),
        dockMedian: median(kept.map((x) => x.dockMs)),
        vitalsMedian: median(kept.map((x) => x.vitalsMs)),
        flowsheetMedian: median(kept.map((x) => x.flowsheetMs)),
        restMedian: median(kept.map((x) => x.slots?.rest)),
      };
      note(`nav-summary-${key}`, sum);
      record(sum);
      all.push(sum);
    }
  });
});

// ============================================================================================ 6b. probe: in-app #vitals link
test.describe('ui-tester verify20 hash-link probe @v22hash', () => {
  test('in-app #vitals / #meds link on slow 3G: reads, chunks, layout shifts, vitals tiles time', async ({ browser }, info) => {
    test.setTimeout(900_000);
    for (const [key, uuid, hash] of [
      ['shamika', SHAMIKA, '#vitals'],
      ['gigi', GIGI, '#meds'],
      ['shamika-nohash', SHAMIKA, ''],
    ] as const) {
      const { ctx, page, writes, cdp, reqs } = await newCtx(browser, info);
      try {
        await page.goto(`${SPA_PATH}/settings`);
        await page.locator('main').first().waitFor({ timeout: 90_000 });
        await page.waitForTimeout(1000);
        await net(cdp, SLOW);
        await page.waitForTimeout(3000);
        reqs.clear();
        await page.evaluate(`(${WATCH.toString()})(null)`);
        const conn = await page.evaluate(() => { const c = (navigator as any).connection; return c ? { et: c.effectiveType, rtt: c.rtt, down: c.downlink } : null; });
        await page.evaluate((h) => {
          const w = window as any;
          w.__sc = [];
          let last = -1;
          const tgt = h === '#vitals' ? '#amrs-vitals' : h === '#meds' ? '[data-testid="summary-slot-meds"]' : null;
          w.__sciv = setInterval(() => {
            const y = Math.round(document.scrollingElement?.scrollTop ?? 0);
            const el = tgt ? document.querySelector(tgt) : null;
            const r = el ? (el as HTMLElement).getBoundingClientRect() : null;
            const inView = r ? r.height > 0 && r.top >= -2 && r.top < window.innerHeight - 40 : null;
            const sig = `${y}|${inView}`;
            if (sig !== String(last)) {
              w.__sc.push({ t: Math.round(performance.now() - w.__t0), y, inView, top: r ? Math.round(r.top) : null });
              last = sig as any;
            }
          }, 50);
        }, hash);
        await spaNav(page, `/patient/${uuid}/summary${hash}`);
        await page.waitForTimeout(16_000);
        const sc = await page.evaluate(() => (window as any).__sc);
        const r = await collect(page);
        const prioBy = new Map<string, string>();
        for (const x of reqs.values()) prioBy.set(x.url, x.prio);
        const row = {
          kind: 'v22-hash',
          key,
          hash,
          vp: `${info.project.use.viewport?.width}x${info.project.use.viewport?.height}-${info.project.use.colorScheme ?? 'light'}`,
          conn,
          scroll: sc,
          targetInViewAt: (sc as any[]).find((x) => x.inView && x.y > 0)?.t ?? null,
          stepOneLastEnd: null as number | null,
          firstJsAfterNav: null as string | null,
          firstStep23: null as string | null,
          m: { allergies: r.m.allergies ?? null, useful: r.m.useful ?? null, vitals: r.m.vitals ?? null, dock: r.m.dock ?? null },
          ls: r.ls,
          cls: Number(r.ls.reduce((a: number, b: any) => a + b.v, 0).toFixed(4)),
          reads: r.res.filter((e) => e.start >= 0 && /\/ws\//.test(e.name)).sort((a, b) => a.start - b.start).map((e) => `${e.start}-${e.end} ${prioBy.get(e.name) ?? '?'} ${short(e.name).slice(0, 60)}`),
          js: r.res.filter((e) => e.start >= 0 && /\.js(\?|$)/.test(e.name)).map((e) => `${e.start}-${e.end} ${file(e.name)}`),
          writes: writes.length,
        };
        {
          const ws = r.res.filter((e) => e.start >= 0 && /\/ws\//.test(e.name)).map((e) => ({ u: short(e.name), c: classOf(short(e.name)), start: e.start, end: e.end }));
          const s1 = ws.filter((x) => x.c === 'patient' || x.c === 'queue' || SAFETY.some(([k]) => k === x.c));
          row.stepOneLastEnd = s1.length ? Math.max(...s1.map((x) => x.end)) : null;
          const js0 = r.res.filter((e) => e.start >= 0 && /\.js(\?|$)/.test(e.name)).sort((a, b) => a.start - b.start)[0];
          row.firstJsAfterNav = js0 ? `${js0.start} ${file(js0.name)}` : null;
          const d0 = ws.filter((x) => x.c === 'step2' || x.c === 'step3').sort((a, b) => a.start - b.start)[0];
          row.firstStep23 = d0 ? `${d0.start} ${d0.u.slice(0, 50)}` : null;
        }
        note(`hash-${key}`, { vp: row.vp, conn, m: row.m, cls: row.cls, ls: row.ls, inView: row.targetInViewAt, s1end: row.stepOneLastEnd, js0: row.firstJsAfterNav, d0: row.firstStep23 });
        record(row);
        await shot(page, `hash-${key}-${info.project.name}`);
      } finally {
        await ctx.close();
      }
    }
  });
});

// ============================================================================================ 7. VERIFY17 direct chart link
test.describe('ui-tester verify20 direct link @v22link', () => {
  test('direct chart link: exactly one FHIR Patient request', async ({ browser }, info) => {
    test.setTimeout(1_800_000);
    const nets = (process.env.V17_LINK_NETS ?? 'lan,lan,lan,slow3g').split(',');
    let i = 0;
    for (const n of nets) {
      i++;
      const { ctx, page, writes, cdp } = await newCtx(browser, info);
      try {
        const seen: Array<string> = [];
        page.on('request', (q) => {
          if (/\/ws\/fhir2\/R4\/Patient\//.test(q.url()) && q.url().includes(SHAMIKA)) seen.push(`${q.method()} ${short(q.url())}`);
        });
        if (n === 'slow3g') await net(cdp, SLOW);
        await page.addInitScript(`(${WATCH.toString()})(0)`);
        await page.goto(`${SPA_PATH}/patient/${SHAMIKA}/summary`, { waitUntil: 'commit', timeout: 120_000 });
        await page.waitForFunction('(() => { const m = window.__m || {}; return m.allergies !== undefined && m.useful !== undefined && m.dock !== undefined; })()', null, { timeout: 240_000, polling: 250 }).catch(() => undefined);
        await page.waitForTimeout(n === 'slow3g' ? 15_000 : 5000);
        const r = await collect(page);
        const pt = r.res.filter((e) => /\/ws\/fhir2\/R4\/Patient\//.test(e.name) && e.name.includes(SHAMIKA)).map((e) => `${e.start}-${e.end} ${short(e.name)}`);
        const row = { kind: 'v22-link', net: n, run: i, patientRequests: seen.length, seen, timing: pt, usefulMs: r.m.useful ?? null, allergiesMs: r.m.allergies ?? null, writes: writes.length };
        note(`link-${n}-${i}`, row);
        record(row);
      } finally {
        await ctx.close();
      }
    }
  });
});

// ============================================================================================ VERIFY20 probe: 2nd-wave reads fail fast
// Seen once on :80 (Shamika run 3): the 6 non-strip step-1 reads failed at ~0.32 s; the safety section lost its skeleton at
// 0.34 s while the allergies read was still in flight (ended 2.10 s). What does the strip show meanwhile?
test.describe('ui-tester verify20 probe @v22failprobe', () => {
  test('non-strip step-1 reads fail at once: safety section text over time', async ({ browser }, info) => {
    test.setTimeout(600_000);
    const FAIL = /\/ws\/rest\/v1\/patientflags\/patientflag\?|\/ws\/fhir2\/R4\/Observation\/\$lastn|\/ws\/rest\/v1\/condition\?|\/ws\/rest\/v1\/visit\?patient=|\/ws\/rest\/v1\/queue-entry\?|\/ws\/fhir2\/R4\/Observation\?patient=[^&]+&code=/;
    for (const mode of (process.env.V20_FAIL_MODES ?? 'flags,all6').split(',')) {
      const { ctx, page, cdp } = await newCtx(browser, info);
      try {
        let failed = 0;
        await page.goto(`${SPA_PATH}/settings`);
        await page.locator('main').first().waitFor({ timeout: 90_000 });
        await page.waitForTimeout(1000);
        await net(cdp, SLOW);
        await page.waitForTimeout(3000);
        await page.route('**/ws/**', (r) => {
          const u = r.request().url();
          const hit = mode === 'flags' ? /patientflags\/patientflag\?/.test(u) : FAIL.test(u);
          if (hit && failed < 12 && r.request().method() === 'GET') {
            failed++;
            return r.abort('failed');
          }
          return r.fallback();
        });
        await page.evaluate(`(${WATCH.toString()})(null)`);
        await page.evaluate(() => {
          const w = window as any;
          w.__safety = [];
          let last = '';
          w.__siv = setInterval(() => {
            const s = document.querySelector('section[aria-labelledby="amrs-safety-heading"]');
            const t = s ? `${s.querySelector('[data-testid="section-skeleton"]') ? '[skel] ' : ''}${(s as HTMLElement).innerText.replace(/\s+/g, ' ').trim().slice(0, 300)}` : '(none)';
            if (t !== last) {
              w.__safety.push({ t: Math.round(performance.now() - w.__t0), text: t });
              last = t;
            }
          }, 50);
        });
        await spaNav(page, `/patient/${SHAMIKA}/summary`);
        await page.waitForTimeout(900);
        const early = await shot(page, `failprobe-${mode}-0.9s`);
        await page.waitForTimeout(9000);
        const late = await shot(page, `failprobe-${mode}-10s`);
        const safety = await page.evaluate(() => (window as any).__safety);
        const r = await collect(page);
        const row = { kind: 'v22-failprobe', mode, failed, allergiesMs: r.m.allergies ?? null, usefulMs: r.m.useful ?? null, dockMs: r.m.dock ?? null, safety, shots: [early, late] };
        note(`failprobe-${mode}`, row);
        record(row);
      } finally {
        await ctx.close();
      }
    }
  });
});
