/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// Maintained spec (TASK-0068): was ui-tester-verify23-regress.spec.ts. Output: tests/e2e/artifacts/$E2E_RUN (default latest), see fixtures RUN_OUT.
// ui-tester VERIFY23 (bundle 8c66a8652e95): copy of ui-tester-verify22-regress.spec.ts, output artifacts/ut-verify23.
/**
 * ui-tester VERIFY20 regression copy (bundle 991a1e0c40da): BUG-0142 / BUG-0094 in-app deep links, BUG-0087c matrix.
 * VERIFY22 copy (bundle 12714b405a2b): output artifacts/ut-verify23, sheet contentMs (BUG-0160) + visitRead. Artifacts: artifacts/ut-verify20/regress.jsonl (:80) and regress-h2.jsonl (:8443). Original header:
 * ui-tester VERIFY15 regression copy of verify12-regress (TASK-0056 bundle live 2026-12-16T10:56Z; artifacts/ut-verify17/regress.jsonl; adds the critical-result acks read and the full read timeline for the CritK medicines-delay check; env V10_PATIENTS, V10_NETS, V12_CACHES; adds
 * Dennis979 (2-line name), CritK and the Zzva 3-line-name patient for the BUG-0098 slow-3G probe).
 * Original header: ui-tester, verification round 11 (bundle live 2026-12-16T07:45Z): BUG-0093 (queue-entries read in load step 1 with
 * the 8 safety reads; dock fallback 10 s from when its last read started, so a normal slow-3G load paints the dock once)
 * and BUG-0094 (`?open=` sheet chunk imported before the summary's reads; steps 2/3 wait until the sheet mounts).
 * Copy of verify10 (BUG-0087c matrix, BUG-0091 stalls, BUG-0092 deep links, BUG-0090 revisits) with the new timings,
 * plus: per-patient dock paint time, request order (patient, 8 safety reads, queue, then step 2), and for `?open=`
 * the sheet's chunks (JS requested only by the `?open=` load) and its own reads vs the first step-2 read.
 *
 * Matrix per project (360x800 / 390x844, light / dark): Gigi364, Shamika26, a patient with 0 allergies / 0 flags /
 * 0 problems (under 18), Test Scenario-Child (guardian line) x slow 3G / LAN x cold / warm, sampled every 100 ms +
 * a MutationObserver on every slot's `data-held` (exact frame) + layout-shift entries + resource end times.
 *
 * READ-ONLY: every REST/FHIR write is aborted in the browser and counted. Synthetic (Synthea / generated) patients only.
 * Artifacts: artifacts/ut-verify11 (results.jsonl, screens/).
 */
import * as fs from 'fs';
import * as path from 'path';
import { ARTIFACTS, RUN_OUT, AxeBuilder, REST, expect, signIn, test, type BrowserContext, type Page } from '../fixtures';

const SPA_PATH = '/openmrs/spa/agenticmrs';
const spki = process.env.H2_SPKI;
test.use({ ignoreHTTPSErrors: true, ...(spki ? { launchOptions: { args: [`--ignore-certificate-errors-spki-list=${spki}`] } } : {}) });
const OUT = path.join(RUN_OUT, 'load-order');
const GIGI = { key: 'gigi', uuid: 'fa48f468-eb4e-475a-80db-7678adc2e2c7' };
const SHAMIKA = { key: 'shamika', uuid: '04719978-b3c0-4520-ace1-7976fb167e42' };
// 0 allergies (allergy list empty), 0 flags, 0 active conditions, under 18 (checked over REST/FHIR 2026-12-16)
const ZERO = { key: 'zero', uuid: 'd71f4c03-543d-4a98-a680-fa36b9c73b7e' };
const CHILD = { key: 'child', uuid: 'c6f58bbd-cf47-4cc6-a47b-05e5c20c8d3a' };
const DENNIS = { key: 'dennis', uuid: '0ff1d54c-091e-4d01-9df2-ca1369f23f3e' }; // 2-line name (BUG-0098)
const CRITK = { key: 'critk', uuid: 'e508fa15-1060-4ba9-94cf-405d743e17e4' };
const ZZ_FILE = path.join(RUN_OUT, 'zzva-none.json'); // optional 3-line-name patient {"long": uuid}
const ZZLONG = fs.existsSync(ZZ_FILE) ? [{ key: 'zzlong', uuid: JSON.parse(fs.readFileSync(ZZ_FILE, 'utf8')).long as string }] : [];
const MATRIX = [GIGI, SHAMIKA, ZERO, CHILD, DENNIS, CRITK, ...ZZLONG].filter((p) => !process.env.V10_PATIENTS || process.env.V10_PATIENTS.split(',').includes(p.key));
const NETS = (process.env.V10_NETS ?? 'slow3g,lan').split(',') as Array<'slow3g' | 'lan'>;
const SECTIONS = ['amrs-meds', 'amrs-vitals', 'amrs-labs', 'amrs-conditions'];
const SLOTS = ['meds', 'vitals', 'lists', 'rest'];
const SLOT_OF: Record<string, string> = { 'amrs-meds': 'meds', 'amrs-vitals': 'vitals', 'amrs-labs': 'lists', 'amrs-conditions': 'lists' };

const note = (k: string, v: unknown) => console.log(`UTV20R ${k} ${typeof v === 'string' ? v : JSON.stringify(v)}`);
const record = (row: Record<string, unknown>) => {
  fs.mkdirSync(OUT, { recursive: true });
  fs.appendFileSync(path.join(OUT, (process.env.AGENTICMRS_URL?.startsWith('https') ? 'regress-h2.jsonl' : 'regress.jsonl')), JSON.stringify({ at: new Date().toISOString(), ...row }) + '\n');
};
async function shot(page: Page, name: string) {
  const file = path.join(OUT, 'screens', `${name}${process.env.AGENTICMRS_URL?.startsWith('https') ? '-h2' : ''}.png`);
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
  const ctx: BrowserContext = await browser.newContext({ viewport: vp, isMobile: true, hasTouch: true, deviceScaleFactor: 2, serviceWorkers: 'block', ignoreHTTPSErrors: true, baseURL: info.project.use.baseURL, colorScheme: theme === 'dark' ? 'dark' : 'light' });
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
    return read ? r.fallback() : r.abort();
  });
  return { ctx, page, writes: () => writes };
}

async function slow3g(ctx: BrowserContext, page: Page) {
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 2000, downloadThroughput: (400 * 1024) / 8, uploadThroughput: (400 * 1024) / 8 });
}

/** 100 ms sampler + layout-shift observer + MutationObserver on every slot; marks the current main as old. */
const startSampler = (page: Page, target: string | null = null) =>
  page.evaluate(
    ({ SECS, SLOTS, TARGET }) => {
      document.querySelectorAll('main').forEach((m) => m.setAttribute('data-old', '1'));
      const w = window as any;
      w.__s = [];
      w.__ls = [];
      w.__ev = [];
      w.__dock = [];
      w.__t0 = performance.now();
      const now = () => Math.round(performance.now() - w.__t0);
      const curMain = () => document.querySelector('main:not([data-old])') as HTMLElement | null;
      const secVis = (main: HTMLElement | null) =>
        SECS.filter((id: string) => {
          const e = main?.querySelector(`#${id}`) as HTMLElement | null;
          return Boolean(e && e.getBoundingClientRect().height > 0);
        });
      const slotState = (main: HTMLElement | null) =>
        SLOTS.map((k: string) => {
          const e = main?.querySelector(`[data-testid="summary-slot-${k}"]`) as HTMLElement | null;
          return e ? (e.getAttribute('data-held') === 'true' ? '-' : k[0].toUpperCase()) : '.';
        }).join('');
      try {
        w.__po?.disconnect();
        w.__po = new PerformanceObserver((l) => {
          for (const e of l.getEntries() as any[]) {
            w.__ls.push({
              t: Math.round(e.startTime - w.__t0),
              v: Number(e.value.toFixed(4)),
              input: e.hadRecentInput,
              src: (e.sources ?? []).map((s: any) => `${s.node?.nodeName ?? '?'}${s.node?.className && typeof s.node.className === 'string' ? '.' + s.node.className.split(' ')[0].slice(-30) : ''}${s.node?.getAttribute?.('data-testid') ? '#' + s.node.getAttribute('data-testid') : ''}${s.node?.id ? '#' + s.node.id : ''} ${Math.round(s.previousRect.y)}->${Math.round(s.currentRect.y)} h${Math.round(s.previousRect.height)}->${Math.round(s.currentRect.height)}`),
            });
          }
        });
        w.__po.observe({ type: 'layout-shift', buffered: false });
      } catch {
        /* none */
      }
      // exact frame of each slot change (and what is visible then); dock changes and the settle guard
      try {
        w.__mo?.disconnect();
        let last = '';
        let lastDock = '';
        let lastDlg = false;
        const check = () => {
          const main = curMain();
          const b = main?.querySelector('[data-testid="summary-below"]') as HTMLElement | null;
          const below = b ? (b.getAttribute('data-held') === 'true' ? 'held' : 'shown') : 'none';
          const st = `${below}|${b?.getAttribute('data-slots') ?? ''}|${slotState(main)}`;
          if (st !== last) {
            const n = [...(main?.querySelectorAll('[data-testid="summary-below-loading"]') ?? [])].map((x) => (x as HTMLElement).innerText.trim().slice(0, 40));
            w.__ev.push({ t: now(), st: below, slots: b?.getAttribute('data-slots') ?? null, ss: slotState(main), secs: secVis(main), note: n });
            last = st;
          }
          const dl = document.querySelector('[data-testid="action-dock-loading"]');
          const db = document.querySelector('[data-testid="action-dock"]') as HTMLElement | null;
          const ds = dl ? 'loading' : db ? `buttons[${[...db.querySelectorAll('button')].map((x) => (x as HTMLElement).innerText.trim()).join(',')}]${db.getAttribute('data-settling') === 'true' ? ' settling' : ''}` : 'none';
          if (ds !== lastDock) {
            w.__dock.push({ t: now(), ds });
            lastDock = ds;
          }
          const dlg = Boolean([...document.querySelectorAll('[role="dialog"]')].some((d) => (d as HTMLElement).getBoundingClientRect().height > 0));
          if (dlg && !lastDlg && w.__dlgT === undefined) w.__dlgT = now();
          const vs = document.querySelector('[data-testid="visit-summary"]') as HTMLElement | null;
          if (w.__vsT === undefined && vs && vs.getBoundingClientRect().height > 0 && !vs.querySelector('[data-testid="skeleton-list"], [aria-busy="true"]') && vs.innerText.trim().length > 40) w.__vsT = now();
          lastDlg = dlg;
        };
        w.__dlgT = undefined;
        w.__vsT = undefined;
        w.__mo = new MutationObserver(check);
        w.__mo.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-held', 'data-slots', 'data-settling', 'aria-busy'] });
      } catch {
        /* none */
      }
      clearInterval(w.__iv);
      w.__iv = setInterval(() => {
        const main = curMain();
        const s = main?.querySelector('section[aria-labelledby="amrs-safety-heading"]') as HTMLElement | null;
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
        const below = main?.querySelector('[data-testid="summary-below"]') as HTMLElement | null;
        const notes = [...(main?.querySelectorAll('[data-testid="summary-below-loading"]') ?? [])] as HTMLElement[];
        const dl = document.querySelector('[data-testid="action-dock-loading"]') as HTMLElement | null;
        const db = document.querySelector('[data-testid="action-dock"]') as HTMLElement | null;
        const labels = db ? [...db.querySelectorAll('button')].map((b) => (b as HTMLElement).innerText.trim()) : [];
        const dbr = (dl ?? db)?.getBoundingClientRect();
        const idCard = main?.querySelector('[aria-label="Loading patient"], h2:not(#amrs-safety-heading)')?.closest('[class*="fullCard"]') as HTMLElement | null;
        const ctxR = ctxCard?.getBoundingClientRect();
        const medsEl = main?.querySelector('#amrs-meds') as HTMLElement | null;
        const tgt = TARGET ? (document.getElementById(TARGET) as HTMLElement | null) : null;
        const stripText = s ? s.innerText : '';
        w.__s.push({
          t: now(),
          top,
          idH: idCard ? `${Math.round(idCard.getBoundingClientRect().top - base)}+${Math.round(idCard.getBoundingClientRect().height)}${idCard.getAttribute('aria-busy') ? 'skel' : ''}` : null,
          h: s ? Math.round(s.getBoundingClientRect().height) : null,
          skel: Boolean(s?.querySelector('[data-testid="section-skeleton"]')),
          idSkel: Boolean(main && top !== null && [...main.querySelectorAll('.cds--skeleton, [class*="__skel"]')].some((e) => (e as HTMLElement).getBoundingClientRect().bottom <= absTop! + 1)),
          above,
          held: below ? (below.getAttribute('data-held') === 'true' ? 'held' : 'shown') : 'none',
          slots: below?.getAttribute('data-slots') ?? null,
          ss: SLOTS.map((k: string) => {
            const e = main?.querySelector(`[data-testid="summary-slot-${k}"]`) as HTMLElement | null;
            return e ? (e.getAttribute('data-held') === 'true' ? '-' : k[0].toUpperCase()) : '.';
          }).join(''),
          noteTop: notes.length ? Math.round(notes[0].getBoundingClientRect().top - base) : null,
          noteTxt: notes.map((x) => x.innerText.trim().slice(0, 40)),
          secs: secVis(main),
          medsTop: medsEl && medsEl.getBoundingClientRect().height > 0 ? Math.round(medsEl.getBoundingClientRect().top - base) : null,
          flagsRow: /No patient flags/.test(stripText) ? 'none-kept' : /Checking patient flags/.test(stripText) ? 'checking' : null,
          dock: dl ? 'loading' : db ? 'buttons' : 'none',
          labels,
          dockY: dbr ? Math.round(dbr.top) : null,
          dockH: dbr ? Math.round(dbr.height) : null,
          ctxTop: ctxR && ctxR.height > 0 ? Math.round(ctxR.top - base) : null,
          ctx: ctxCard && ctxR && ctxR.height > 0 ? ctxCard.innerText.replace(/\n+/g, ' / ').slice(0, 160) : null,
          tgtTop: tgt && tgt.getBoundingClientRect().height > 0 ? Math.round(tgt.getBoundingClientRect().top) : null,
          scrollTop: Math.round((scr?.scrollTop ?? 0) + window.scrollY),
        });
      }, 100);
    },
    { SECS: SECTIONS, SLOTS, TARGET: target },
  );

const stopSampler = (page: Page) =>
  page.evaluate(() => {
    const w = window as any;
    clearInterval(w.__iv);
    w.__po?.disconnect();
    w.__mo?.disconnect();
    const t0 = w.__t0;
    const res = (performance.getEntriesByType('resource') as PerformanceResourceTiming[])
      .filter((e) => e.startTime >= t0 && /\/ws\//.test(e.name))
      .map((e) => ({ start: Math.round(e.startTime - t0), end: Math.round(e.responseEnd - t0), u: e.name.replace(/^.*\/ws\//, '').replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, 'P').slice(0, 70) }));
    const js = (performance.getEntriesByType('resource') as PerformanceResourceTiming[])
      .filter((e) => e.startTime >= t0 && /\.js(\?|$)/.test(e.name))
      .map((e) => ({ start: Math.round(e.startTime - t0), end: Math.round(e.responseEnd - t0), u: e.name.replace(/^.*\//, ''), full: e.name }));
    return { samples: w.__s as Array<any>, ls: w.__ls as Array<any>, ev: w.__ev as Array<any>, dock: w.__dock as Array<any>, dlgT: (w.__dlgT ?? null) as number | null, vsT: (w.__vsT ?? null) as number | null, res, js };
  });

function clsOf(ls: Array<{ t: number; v: number; input: boolean }>) {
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
  return { window: Number(best.toFixed(4)), total: Number(ls.filter((x) => !x.input).reduce((a, b) => a + b.v, 0).toFixed(4)) };
}

function analyse(samples: Array<any>, ev: Array<any>, res: Array<{ start: number; end: number; u: string }>) {
  const withStrip = samples.filter((s) => s.top !== null);
  const painted = withStrip.filter((s) => !s.skel);
  const placeholder = withStrip.filter((s) => s.skel);
  const moves = (arr: Array<any>) => arr.filter((s, i) => i > 0 && s.top !== arr[i - 1].top).map((s) => `${s.t}ms top ${s.top}${s.skel ? ' (skel)' : ''}`);
  const stripMovesAll = moves(withStrip);
  const placeholderMoves = moves(placeholder);
  const stripMoves = moves(painted);
  const aboveFinal = withStrip.filter((s) => !s.idSkel && s.above.length);
  const aboveChanges: Array<string> = [];
  // verify10 note (not a defect): the identity card ends its entry transition at a .50 px top, so a line's rounded top
  // can flip by 1 px; compare with a 1 px tolerance (text, count and heights must match exactly).
  const sameAbove = (x: Array<string>, y: Array<string>) =>
    x.length === y.length &&
    x.every((e, i) => {
      const m1 = /^(-?\d+)\+(\d+) (.*)$/s.exec(e);
      const m2 = /^(-?\d+)\+(\d+) (.*)$/s.exec(y[i]);
      return m1 && m2 ? Math.abs(Number(m1[1]) - Number(m2[1])) <= 1 && m1[2] === m2[2] && m1[3] === m2[3] : e === y[i];
    });
  for (let i = 1; i < aboveFinal.length; i++) {
    const b = aboveFinal[i].above.join(' | ');
    if (!sameAbove(aboveFinal[i - 1].above, aboveFinal[i].above)) aboveChanges.push(`${aboveFinal[i].t}ms: ${b.slice(0, 200)}`);
  }
  const seq: Array<string> = [];
  const seqT: Array<string> = [];
  for (const s of samples) {
    const st = s.dock === 'buttons' ? `buttons[${s.labels.join(',')}]` : s.dock;
    if (seq[seq.length - 1] !== st) {
      seq.push(st);
      seqT.push(`${s.t}:${st}`);
    }
  }
  const firstButtons = samples.find((s) => s.dock === 'buttons' && s.labels.length);
  const primaries = [...new Set(samples.filter((s) => s.dock === 'buttons' && s.labels.length).map((s) => s.labels[s.labels.length - 1]))];
  const backToLoading = firstButtons ? samples.some((s) => s.t > firstButtons.t && s.dock === 'loading') : false;
  // hold (whole wrapper)
  const heldSeq: Array<string> = [];
  for (const s of samples) if (heldSeq[heldSeq.length - 1] !== s.held) heldSeq.push(s.held);
  const evHeld = ev.find((e) => e.st === 'held');
  const evShown = ev.find((e) => e.st === 'shown');
  const mountMs = ev.find((e) => e.st !== 'none')?.t ?? null;
  // per slot: first frame it is shown (MutationObserver)
  const slotShownMs: Record<string, number | null> = {};
  SLOTS.forEach((k, i) => {
    slotShownMs[k] = ev.find((e) => e.ss && e.ss[i] !== '-' && e.ss[i] !== '.')?.t ?? null;
  });
  const order = SLOTS.map((k) => slotShownMs[k]);
  const slotOrderOk = order.every((t, i) => i === 0 || t === null || (order[i - 1] !== null && order[i - 1]! <= t));
  const slotsSeq: Array<string> = [];
  for (const e of ev) if (e.ss && slotsSeq[slotsSeq.length - 1] !== e.ss) slotsSeq.push(e.ss);
  const reHeld = slotsSeq.some((ss, i) => i > 0 && [...ss].some((c, j) => c === '-' && slotsSeq[i - 1][j] !== '-' && slotsSeq[i - 1][j] !== '.'));
  // a section visible while its own slot is held (sampler + MutationObserver frames)
  const leak = new Set<string>();
  for (const x of [...samples, ...ev]) {
    if (!x.ss) continue;
    for (const id of x.secs) {
      const i = SLOTS.indexOf(SLOT_OF[id]);
      if (i >= 0 && x.ss[i] === '-') leak.add(`${id}@${x.t}`);
    }
  }
  const firstSecSeen: Record<string, number | null> = {};
  for (const id of SECTIONS) firstSecSeen[id] = samples.find((s) => s.secs.includes(id))?.t ?? null;
  const finalSecs = samples.length ? samples[samples.length - 1].secs : [];
  const readEnd = (re: RegExp) => res.filter((r) => re.test(r.u)).map((r) => r.end).sort((a, b) => a - b)[0] ?? null;
  const reads = {
    meds: readEnd(/MedicationRequest\?/),
    allergies: readEnd(/AllergyIntolerance\?/),
    labs: readEnd(/Observation\?patient=P&category=laboratory/),
    vitals: readEnd(/Observation\/\$lastn/),
    flowsheet: readEnd(/Observation\?patient=P&code=/),
    conditions: readEnd(/rest\/v1\/condition\?/),
    flags: readEnd(/patientflag\?/),
    visit: readEnd(/rest\/v1\/visit\?patient/),
    patient: readEnd(/R4\/Patient\/P/),
    queue: readEnd(/queue-entry\?/),
    guardian: readEnd(/relationship\?person/),
    acks: readEnd(/criticalresult\?patient=/),
    acksStart: res.find((r) => /criticalresult\?patient=/.test(r.u))?.start ?? null,
  };
  const medsDelta = slotShownMs.meds !== null && reads.meds !== null ? slotShownMs.meds - reads.meds : null;
  // medicines never move once shown (flags row kept)
  const medsTops = samples.filter((s) => s.medsTop !== null).map((s) => s.medsTop);
  const medsMoves = medsTops.filter((v, i) => i > 0 && v !== medsTops[i - 1]).length;
  const flagsRowSeq: Array<string> = [];
  for (const s of samples) {
    const f = s.flagsRow ?? 'none';
    if (flagsRowSeq[flagsRowSeq.length - 1] !== f) flagsRowSeq.push(f);
  }
  const notesSeq: Array<string> = [];
  for (const s of samples) {
    const n = s.noteTxt.join('+') || '-';
    if (notesSeq[notesSeq.length - 1] !== n) notesSeq.push(n);
  }
  const ctxFinal = [...samples].reverse().find((s) => s.ctx !== null);
  const releaseMs = evShown?.t ?? null;
  // BUG-0093: request order. Patient read, then the 8 safety reads, then the queue read, then step 2.
  const SAFETY: Array<[string, RegExp]> = [
    ['allergies', /^fhir2\/R4\/AllergyIntolerance\?/],
    ['allergyStatus', /^rest\/v1\/patient\/P\?v=custom:\(uuid,allergyStatus\)/],
    ['labs', /^fhir2\/R4\/Observation\?patient=P&category=laboratory/],
    ['meds', /^fhir2\/R4\/MedicationRequest\?/],
    ['flags', /^rest\/v1\/patientflags\/patientflag\?/],
    ['vitals', /^fhir2\/R4\/Observation\/\$lastn/],
    ['conditions', /^rest\/v1\/condition\?/],
    ['visit', /^rest\/v1\/visit\?patient=/],
    // VERIFY17: BUG-0106 fix made the critical-result acks a step-1 safety read (High, after the medicines) by design
    ['acks', /^rest\/v1\/agenticmrs\/criticalresult\?patient=/],
  ];
  const isPatient = (u: string) => /^fhir2\/R4\/Patient\/P(\?|$)/.test(u);
  const isQueue = (u: string) => /^rest\/v1\/queue-entry\?/.test(u);
  const isSheet = (u: string) => /^rest\/v1\/visit\/P\?|^rest\/v1\/provider\/P\?/.test(u);
  const isSafety = (u: string) => SAFETY.some(([, re]) => re.test(u));
  const firstOf = (f: (u: string) => boolean) => res.find((r) => f(r.u)) ?? null;
  const safetyStarts = SAFETY.map(([k, re]) => ({ k, start: res.find((r) => re.test(r.u))?.start ?? null }));
  const orderSeq = res.slice(0, 14).map((r) => (isPatient(r.u) ? 'patient' : SAFETY.find(([, re]) => re.test(r.u))?.[0] ?? (isQueue(r.u) ? 'QUEUE' : isSheet(r.u) ? 'sheet:' + r.u.slice(0, 30) : r.u.slice(0, 40))));
  const firstNonSafetyIdx = orderSeq.findIndex((x) => x !== 'patient' && !SAFETY.some(([k]) => k === x));
  const otherFirst = res.find((r) => !isPatient(r.u) && !isSafety(r.u) && !isQueue(r.u)) ?? null;
  const safetyFirst = safetyStarts.every((x) => x.start !== null && (otherFirst === null || x.start <= otherFirst.start) && (firstOf(isQueue) === null || x.start <= firstOf(isQueue)!.start));
  void firstNonSafetyIdx;
  const queueRead = firstOf(isQueue);
  // steps 2 / 3 (summary-load-phase.ts): medicine review + dosing lines, inpatient line, photo, immunizations, notes,
  // episodes, records, appointments, contact. Reads sent at mount by first-screen sections (flowsheet tiles, programs,
  // guardian, critical-result acks, visit types, queues) are not gated, so they are not step 2.
  const STEP23 = /^rest\/v1\/agenticmrs\/medreview|^rest\/v1\/order\?|^rest\/v1\/attachment|^rest\/v1\/person\/P\?|^fhir2\/R4\/Immunization|^rest\/v1\/encounter\?|^rest\/v1\/obs\?|^rest\/v1\/agenticmrs\/episodeencounter|^rest\/v1\/emrapi\/inpatient|^rest\/v1\/appointments\/search/;
  const step2 = res.filter((r) => STEP23.test(r.u));
  const firstStep2 = step2[0] ?? null;
  const lastSafetyStart = Math.max(...safetyStarts.map((x) => x.start ?? -1));
  const dockPaint = firstButtons ? { t: firstButtons.t, afterMount: mountMs !== null ? firstButtons.t - mountMs : null, labels: firstButtons.labels } : null;
  return {
    mountMs,
    firstStripMs: withStrip[0]?.t ?? null,
    firstPaintMs: painted[0]?.t ?? null,
    stripTops: [...new Set(withStrip.map((s) => s.top))],
    stripHs: [...new Set(withStrip.map((s) => `${s.h}${s.skel ? 's' : ''}`))],
    idHs: [...new Set(samples.map((s) => s.idH).filter(Boolean))],
    stripMovesAll,
    placeholderMoves,
    stripMoves,
    aboveChanges: aboveChanges.slice(0, 6),
    dockSeqT: seqT,
    dockSeq: seq,
    primaries,
    backToLoading,
    heldSeq,
    heldEver: Boolean(evHeld) || samples.some((s) => s.held === 'held'),
    heldFromMs: evHeld?.t ?? null,
    releaseMs,
    slotShownMs,
    slotOrderOk,
    slotsSeq,
    reHeld,
    leaks: [...leak].slice(0, 8),
    firstSecSeen,
    finalSecs,
    reads,
    medsDelta,
    medsGate: slotShownMs.meds !== null ? { allergies: reads.allergies, labs: reads.labs, meds: reads.meds, patient: reads.patient } : null,
    medsMoves,
    flagsRowSeq,
    notesSeq,
    ev: ev.slice(0, 10),
    timeline: res.map((r) => `${r.start}-${r.end} ${r.u}`),
    ctxFinal: ctxFinal ? { top: ctxFinal.ctxTop, text: ctxFinal.ctx } : null,
    stripBottomFinal: withStrip.length ? withStrip[withStrip.length - 1].top + withStrip[withStrip.length - 1].h : null,
    dockPaint,
    orderSeq,
    safetyFirst,
    safetyStarts,
    queueRead,
    queueInFirstWave: queueRead !== null && (firstStep2 === null || queueRead.start <= firstStep2.start) && queueRead.start <= lastSafetyStart + 300,
    firstStep2,
    lastSafetyStart,
  };
}

async function truth(api: any, uuid: string) {
  const j = async (u: string) => {
    const r = await api.get(u);
    return r.ok() && r.status() !== 204 ? r.json().catch(() => null) : null;
  };
  const visits = await j(`${REST}/visit?patient=${uuid}&includeInactive=false&v=custom:(uuid,visitType:(display))`);
  const conds = await j(`${REST}/condition?patientUuid=${uuid}&v=full`);
  const q = await j(`${REST}/queue-entry?isEnded=false&patient=${uuid}&v=custom:(uuid,status:(display),queue:(display))`);
  const allergies = await j(`${REST}/patient/${uuid}/allergy`);
  const flags = await j(`${REST}/patientflags/patientflag?patient=${uuid}`);
  return {
    visit: visits?.results?.[0]?.visitType?.display ?? null,
    activeConditions: (conds?.results ?? []).filter((c: any) => (c.clinicalStatus ?? '').toUpperCase() === 'ACTIVE').length,
    queue: (q?.results ?? []).map((e: any) => `${e.status?.display} · ${e.queue?.display}`),
    allergies: allergies?.results?.length ?? 0,
    flags: flags?.results?.length ?? 0,
  };
}

async function openSettings(ctx: BrowserContext, page: Page, net: 'slow3g' | 'lan') {
  await page.goto(`${SPA_PATH}/settings`);
  await page.locator('main').first().waitFor({ timeout: 60_000 });
  await page.waitForTimeout(1000);
  if (net === 'slow3g') {
    await slow3g(ctx, page);
    await page.waitForTimeout(3000);
  }
}

test.describe('ui-tester verify20-regress BUG-0087c @v22regress', () => {
  test('BUG-0087c matrix: medicines first, slots top to bottom, CLS, strip still, dock latched, axe', async ({ browser, api, theme }, info) => {
    test.setTimeout(2_400_000);
    const proj = info.project.name.replace('phone-', '');
    const fails: Array<string> = [];
    for (const p of MATRIX) {
      const gt = await truth(api, p.uuid);
      note(`truth-${p.key}`, gt);
      record({ kind: 'truth', patient: p.key, ...gt });
      for (const net of NETS) {
        const { ctx, page, writes } = await newCtx(browser, info, theme);
        await openSettings(ctx, page, net);
        for (const cache of ((process.env.V12_CACHES ?? 'cold,warm').split(',') as Array<'cold' | 'warm'>)) {
          if (cache === 'warm') {
            await spaNav(page, '/settings');
            await page.waitForFunction(() => location.pathname.endsWith('/settings') && !document.querySelector('section[aria-labelledby="amrs-safety-heading"]'), null, { timeout: 60_000 });
            await page.waitForTimeout(net === 'slow3g' ? 2500 : 800);
          }
          await startSampler(page);
          const t0 = Date.now();
          await spaNav(page, `/patient/${p.uuid}/summary`);
          const tag = `${p.key}-${net}-${cache}-${proj}`;
          await page.waitForFunction(() => {
            const s = document.querySelector('main:not([data-old]) section[aria-labelledby="amrs-safety-heading"]');
            return Boolean(s && !s.querySelector('[data-testid="section-skeleton"]'));
          }, null, { timeout: 120_000, polling: 50 });
          const stripShot = await shot(page, `${tag}-strip`);
          let medsShot: string | null = null;
          if (cache === 'cold') {
            const ok = await page
              .waitForFunction(() => Boolean(document.querySelector('main:not([data-old]) [data-testid="summary-slot-meds"]:not([data-held])')), null, { timeout: 15_000, polling: 50 })
              .then(() => true)
              .catch(() => false);
            if (ok) medsShot = await shot(page, `${tag}-meds`);
          }
          const settleMs = net === 'slow3g' ? 22_000 : 6_000;
          await page.waitForTimeout(Math.max(0, settleMs - (Date.now() - t0)));
          const { samples, ls, ev, dock, res } = await stopSampler(page);
          const settledShot = await shot(page, `${tag}-settled`);
          const a = analyse(samples, ev, res);
          const c = clsOf(ls);
          const ctxBelow = a.ctxFinal && a.stripBottomFinal !== null ? a.ctxFinal.top! >= a.stripBottomFinal - 1 : null;
          const t = a.ctxFinal?.text ?? '';
          const ctxCheck = {
            visit: gt.visit ? t.includes(gt.visit) && /started/.test(t) : !/started/.test(t),
            queue: gt.queue.every((q: string) => t.includes(q.split(' · ')[0])),
            problems: gt.activeConditions ? /Problem/i.test(t) : true,
            guardian: p.key === 'child' || p.key === 'zero' ? /guardian|parent/i.test(t) : true,
          };
          const ax = await axe(page);
          const row = { kind: 'v11-matrix', patient: p.key, net, cache, project: proj, ...a, cls: c, layoutShifts: ls, dockEv: dock, ctxBelow, ctxCheck, axe: ax, writes: writes(), shots: [stripShot, medsShot, settledShot] };
          note(tag, row);
          record(row);
          const chk = (ok: boolean, what: string) => {
            if (!ok) fails.push(`${tag}: ${what}`);
            expect.soft(ok, `${tag}: ${what}`).toBe(true);
          };
          chk(c.total <= 0.1, `total CLS ${c.total} <= 0.1 ${JSON.stringify(ls)}`);
          if (net === 'slow3g' && cache === 'cold') chk(a.medsDelta !== null && a.medsDelta <= 300, `medicines <= 0.3 s after their read: ${a.medsDelta} ms ${JSON.stringify(a.medsGate)} shown ${a.slotShownMs.meds}`);
          chk(a.placeholderMoves.length === 0, `strip placeholder never moves ${JSON.stringify(a.placeholderMoves)} id ${JSON.stringify(a.idHs)}`);
          chk(a.stripMoves.length === 0, `painted strip never moves ${JSON.stringify(a.stripMoves)} id ${JSON.stringify(a.idHs)}`);
          chk(a.stripMovesAll.length === 0, `strip top constant from placeholder to settled ${JSON.stringify(a.stripMovesAll)}`);
          chk(a.aboveChanges.length === 0, `nothing above the strip changes ${JSON.stringify(a.aboveChanges)}`);
          chk(a.medsMoves === 0, `medicines never move once shown (${a.medsMoves} moves) flags ${JSON.stringify(a.flagsRowSeq)}`);
          chk(a.primaries.length <= 1, `primary label constant ${JSON.stringify(a.primaries)}`);
          chk(!a.backToLoading, `dock never returns to skeleton ${JSON.stringify(a.dockSeqT)}`);
          chk(a.dockSeq.filter((x) => x.startsWith('buttons')).length <= 1, `one button set only ${JSON.stringify(a.dockSeq)}`);
          chk(a.slotOrderOk, `slots shown top to bottom ${JSON.stringify(a.slotShownMs)}`);
          chk(!a.reHeld, `no slot re-held ${JSON.stringify(a.slotsSeq)}`);
          chk(a.leaks.length === 0, `no section visible while its slot is held ${JSON.stringify(a.leaks)}`);
          chk(a.heldSeq[a.heldSeq.length - 1] === 'shown' && a.heldSeq.filter((x) => x === 'shown').length === 1, `all slots shown in the end, once ${JSON.stringify(a.heldSeq)}`);
          chk(ctxBelow !== false, 'context card under the strip');
          chk(ctxCheck.visit && ctxCheck.queue && ctxCheck.problems && ctxCheck.guardian, `context card lines ${JSON.stringify(ctxCheck)} "${t}"`);
          chk(ax.length === 0, `axe ${JSON.stringify(ax)}`);
          chk(writes() === 0, 'no writes');
          chk(a.dockPaint !== null, `dock painted ${JSON.stringify(a.dockSeqT)}`);
          if (cache === 'cold') {
            chk(a.safetyFirst, `8 safety reads first ${JSON.stringify(a.orderSeq)}`);
            chk(a.queueInFirstWave, `queue read in the first wave: queue ${JSON.stringify(a.queueRead)} last safety start ${a.lastSafetyStart} first step-2 ${JSON.stringify(a.firstStep2)} order ${JSON.stringify(a.orderSeq)}`);
          }
        }
        await ctx.close();
      }
    }
    record({ kind: 'v11-matrix-summary', project: proj, fails });
    note('fails', fails);
  });

  test('BUG-0091 hung reads: dock fallback ~10 s with only safe actions; 500 ms tap guard', async ({ browser, theme }, info) => {
    test.skip(!/390x844-light|360x800-dark/.test(info.project.name), 'two projects');
    test.setTimeout(900_000);
    const proj = info.project.name.replace('phone-', '');
    const stalls: Array<{ key: string; re: RegExp }> = [
      { key: 'meds', re: /\/ws\/fhir2\/R4\/MedicationRequest\?/ },
      { key: 'conditions', re: /\/ws\/rest\/v1\/condition\?/ },
      { key: 'visit', re: /\/ws\/rest\/v1\/visit\?patient=/ },
      { key: 'patient', re: /\/ws\/fhir2\/R4\/Patient\/[0-9a-f-]{36}(\?|$)/ },
    ];
    for (const st of stalls) {
      for (const net of ['lan', 'slow3g'] as const) {
        const { ctx, page, writes } = await newCtx(browser, info, theme);
        const held: Array<() => void> = [];
        let stalled = 0;
        await page.route(st.re, (r) => {
          if (r.request().method() !== 'GET' || !r.request().url().includes(GIGI.uuid)) return r.fallback();
          stalled++;
          return new Promise<void>((res) => held.push(() => r.fallback().catch(() => undefined).then(res)));
        });
        await openSettings(ctx, page, net);
        await startSampler(page);
        await spaNav(page, `/patient/${GIGI.uuid}/summary`);
        await page.waitForTimeout(net === 'slow3g' ? 18_000 : 13_000);
        const heldShot = await shot(page, `stall-${st.key}-${net}-${proj}`);
        const dialogsBefore = await page.locator('[role="dialog"]:visible').count();
        // release the hung read; when the action set changes, a tap within 500 ms is ignored
        let guard: Record<string, unknown> | null = null;
        if (st.key === 'meds' || st.key === 'conditions') {
          await page.evaluate(() => {
            const w = window as any;
            w.__setT = null;
            const mo = new MutationObserver(() => {
              const d = document.querySelector('[data-testid="action-dock"][data-settling="true"]');
              if (d && w.__setT === null) w.__setT = performance.now();
            });
            mo.observe(document.body, { subtree: true, attributes: true, childList: true, attributeFilter: ['data-settling'] });
          });
          held.splice(0).forEach((f) => f());
          const changed = await page
            .waitForFunction(() => (window as any).__setT !== null, null, { timeout: net === 'slow3g' ? 20_000 : 8_000, polling: 'raf' })
            .then(() => true)
            .catch(() => false);
          if (changed) {
            const btn = page.locator('[data-testid="action-dock"]').getByRole('button', { name: 'Start visit', exact: true });
            await btn.tap({ timeout: 2000 }).catch(() => undefined);
            const tapAfter = await page.evaluate(() => Math.round(performance.now() - (window as any).__setT));
            await page.waitForTimeout(700);
            const sheetAfterEarlyTap = await page.getByRole('dialog', { name: 'Start a visit?' }).isVisible().catch(() => false);
            const labelsAfter = await page.locator('[data-testid="action-dock"] button').allInnerTexts();
            await btn.tap({ timeout: 2000 }).catch(() => undefined);
            const sheetAfterLateTap = await page.getByRole('dialog', { name: 'Start a visit?' }).waitFor({ timeout: 3000 }).then(() => true).catch(() => false);
            guard = { tapAfterMs: tapAfter, sheetAfterEarlyTap, sheetAfterLateTap, labelsAfter };
            await shot(page, `stall-${st.key}-${net}-${proj}-guard`);
          } else guard = { changed: false };
        }
        const { samples, ls, ev, dock, res } = await stopSampler(page);
        const a = analyse(samples, ev, res);
        const c = clsOf(ls);
        const buttonsAt = dock.find((d: any) => d.ds.startsWith('buttons'))?.t ?? null;
        const loadingAt = dock.find((d: any) => d.ds === 'loading')?.t ?? null;
        const skelEndAt = loadingAt !== null ? dock.find((d: any) => d.t > loadingAt && d.ds !== 'loading')?.t ?? null : null;
        const labelSets = [...new Set(dock.filter((d: any) => d.ds.startsWith('buttons')).map((d: any) => d.ds.replace(/ settling$/, '')))];
        const beforeRelease = dock.filter((d: any) => d.t <= (net === 'slow3g' ? 18_000 : 13_000) + (a.mountMs ?? 0));
        const finalBeforeRelease = beforeRelease.length ? beforeRelease[beforeRelease.length - 1].ds.replace(/ settling$/, '') : null;
        const row = { kind: 'v11-stall', stall: st.key, net, project: proj, stalled, mountMs: a.mountMs, loadingAt, skelEndAt, skelForMs: skelEndAt !== null && a.mountMs !== null ? skelEndAt - a.mountMs : null, buttonsAt, finalBeforeRelease, dockEv: dock, labelSets, primaries: a.primaries, backToLoading: a.backToLoading, guard, dialogsBefore, releaseMs: a.releaseMs, slotShownMs: a.slotShownMs, cls: c, layoutShifts: ls, shot: heldShot, writes: writes() };
        note(`stall-${st.key}-${net}`, row);
        record(row);
        held.forEach((f) => f());
        const chk = (ok: boolean, what: string) => expect.soft(ok, `${st.key}/${net}: ${what}`).toBe(true);
        chk(stalled > 0, 'read was stalled');
        const fb = finalBeforeRelease ?? 'none';
        if (st.key === 'meds' || st.key === 'conditions') {
          chk(skelForMs(row) !== null && skelForMs(row)! <= 10_800, `skeleton gone by ~10 s (${row.skelForMs} ms)`);
          chk(/Start visit/.test(fb) && !/Checkout/.test(fb), `Start visit, no Checkout while hung: ${fb}`);
          chk(guard !== null && (guard as any).sheetAfterEarlyTap === false && (guard as any).tapAfterMs < 500, `tap within 500 ms ignored ${JSON.stringify(guard)}`);
          chk(guard !== null && (guard as any).sheetAfterLateTap === true, `later tap works ${JSON.stringify(guard)}`);
        }
        if (st.key === 'visit') {
          chk(!/Start visit|Finish visit|Checkout|Add to queue/.test(fb), `no visit / queue actions without the visit read: ${fb}`);
          chk(row.skelForMs !== null && row.skelForMs <= 10_800, `no skeleton after ~10 s (${row.skelForMs} ms)`);
        }
        if (st.key === 'patient') {
          chk(fb === 'none' && buttonsAt === null, `no dock while the patient read hangs: ${JSON.stringify(dock)}`);
        }
        chk(a.primaries.length <= 1, `primary constant ${JSON.stringify(a.primaries)}`);
        chk(!a.backToLoading, `never back to skeleton ${JSON.stringify(a.dockSeqT)}`);
        chk(c.total <= 0.1, `CLS ${c.total}`);
        expect(writes()).toBe(0);
        await ctx.close();
      }
    }
  });

  test('BUG-0092 deep links: held, CLS <= 0.1, target in view after the scroll, ?open= sheet at once', async ({ browser, theme }, info) => {
    test.skip(!/390x844-light|360x800-dark/.test(info.project.name), 'two projects');
    test.setTimeout(900_000);
    const proj = info.project.name.replace('phone-', '');
    const links = [
      { key: 'hash-meds', p: GIGI, suffix: '#meds', target: 'amrs-meds' },
      { key: 'hash-vitals', p: SHAMIKA, suffix: '#vitals', target: 'amrs-vitals' },
      { key: 'open-visit-summary', p: SHAMIKA, suffix: '?open=visit-summary', target: null },
    ];
    const baseJs: Record<string, Set<string>> = {};
    for (const l of links) {
      for (const net of ['slow3g', 'lan'] as const) {
        const { ctx, page, writes } = await newCtx(browser, info, theme);
        await openSettings(ctx, page, net);
        await startSampler(page, l.target);
        await spaNav(page, `/patient/${l.p.uuid}/summary${l.suffix}`);
        await page.waitForTimeout(net === 'slow3g' ? 20_000 : 6_000);
        const s = await shot(page, `deeplink-${l.key}-${net}-${proj}`);
        const vh = info.project.use.viewport!.height;
        const tgtFinal = l.target ? await page.evaluate((id) => Math.round(document.getElementById(id)?.getBoundingClientRect().top ?? -9999), l.target) : null;
        const { samples, ls, ev, dlgT, vsT, res, js } = await stopSampler(page);
        const a = analyse(samples, ev, res);
        if (l.key === 'hash-vitals') baseJs[net] = new Set(js.map((x: any) => x.u));
        // BUG-0094: the sheet's chunk = the JS file with the visit-summary sheet's strings (vsDischargeTitle)
        const sheetJs: Array<any> = [];
        if (l.target === null) {
          for (const x of js as Array<any>) {
            const body = await page.request.get(x.full).then((r) => r.text()).catch(() => '');
            if (/vsDischargeTitle/.test(body)) sheetJs.push({ start: x.start, end: x.end, u: x.u });
          }
        }
        const sheetReads = res.filter((r) => /^rest\/v1\/visit\/P\?|^rest\/v1\/provider\/P\?/.test(r.u));
        const sheet = l.target === null ? {
          openAfterMountMs: dlgT !== null && a.mountMs !== null ? dlgT - a.mountMs : null,
          contentMs: vsT,
          visitRead: res.filter((r) => /^rest\/v1\/visit\?patient=/.test(r.u)).map((r) => `${r.start}-${r.end}`),
          sheetJs,
          sheetJsLastEnd: sheetJs.length ? Math.max(...sheetJs.map((x: any) => x.end)) : null,
          sheetReads,
          firstStep2: a.firstStep2,
          chunksBeforeStep2: a.firstStep2 === null || sheetJs.every((x: any) => x.start <= a.firstStep2!.start),
          readsBeforeStep2: sheetReads.length > 0 && (a.firstStep2 === null || sheetReads[0].start <= a.firstStep2.start),
          orderSeq: a.orderSeq,
          allRes: res.map((r) => `${r.start}-${r.end} ${r.u}`),
          allJs: js.map((x: any) => `${x.start}-${x.end} ${x.u}`),
        } : null;
        const scrollSeq: Array<string> = [];
        for (const x of samples) {
          const v = `${x.scrollTop}`;
          if (scrollSeq[scrollSeq.length - 1]?.split(':')[1] !== v) scrollSeq.push(`${x.t}:${v}`);
        }
        const scrolledBeforeRelease = a.releaseMs !== null && samples.some((x) => x.t < a.releaseMs! && x.scrollTop > 0);
        const dialog = await page.locator('[role="dialog"]:visible').count();
        const c = clsOf(ls);
        const row = { kind: 'v11-deeplink', link: l.key, net, project: proj, mountMs: a.mountMs, heldEver: a.heldEver, releaseMs: a.releaseMs, slotShownMs: a.slotShownMs, slotsSeq: a.slotsSeq, notesSeq: a.notesSeq, firstSecSeen: a.firstSecSeen, scrollSeq: scrollSeq.slice(0, 12), scrolledBeforeRelease, tgtFinal, vh, dialog, dlgT, url: page.url().replace(/^.*\/spa/, ''), cls: c, layoutShifts: ls, dockSeqT: a.dockSeqT, primaries: a.primaries, dockPaint: a.dockPaint, sheet, safetyFirst: a.safetyFirst, shot: s, writes: writes() };
        note(`deeplink-${l.key}-${net}`, row);
        record(row);
        const chk = (ok: boolean, what: string) => expect.soft(ok, `${l.key}/${net}: ${what}`).toBe(true);
        chk(c.total <= 0.1, `CLS ${c.total} ${JSON.stringify(ls)}`);
        if (l.target) {
          chk(tgtFinal !== null && tgtFinal >= 0 && tgtFinal < vh * 0.5, `target in view at the end (top ${tgtFinal}, vh ${vh})`);
          chk(!scrolledBeforeRelease, `no scroll before the release ${JSON.stringify(scrollSeq.slice(0, 6))}`);
        } else {
          chk(dialog > 0 && dlgT !== null && (a.releaseMs === null || dlgT <= a.releaseMs), `sheet open at once (dialog ${dlgT} ms, release ${a.releaseMs} ms)`);
          if (net === 'slow3g') {
            chk(sheet!.sheetJs.length > 0, `sheet chunks identified ${JSON.stringify(sheet!.allJs)}`);
            chk(sheet!.chunksBeforeStep2, `sheet chunks requested before the first step-2 read ${JSON.stringify(sheet!.sheetJs)} step2 ${JSON.stringify(a.firstStep2)}`);
            chk(sheet!.readsBeforeStep2, `sheet's own reads before the first step-2 read ${JSON.stringify(sheet!.sheetReads)} step2 ${JSON.stringify(a.firstStep2)}`);
          }
          chk(a.safetyFirst, `8 safety reads first ${JSON.stringify(a.orderSeq)}`);
        }
        chk(a.primaries.length <= 1, `primary constant ${JSON.stringify(a.primaries)}`);
        expect(writes()).toBe(0);
        await ctx.close();
      }
    }
  });
});

function skelForMs(row: { skelForMs: number | null }) {
  return row.skelForMs;
}

test.describe('ui-tester verify20-regress BUG-0090 warm revisits @v22regress', () => {
  test('BUG-0090 warm revisits on slow 3G: dock never back to skeleton, primary constant, never re-held', async ({ browser, theme }, info) => {
    test.skip(!/390x844-light/.test(info.project.name), 'one project');
    test.setTimeout(1_200_000);
    const proj = info.project.name.replace('phone-', '');
    const n = Number(process.env.V10_REVISITS ?? '5');
    for (const p of [GIGI, SHAMIKA]) {
      const { ctx, page, writes } = await newCtx(browser, info, theme);
      await openSettings(ctx, page, 'slow3g');
      for (let i = 0; i <= n; i++) {
        if (i > 0) {
          await spaNav(page, '/settings');
          await page.waitForFunction(() => location.pathname.endsWith('/settings') && !document.querySelector('section[aria-labelledby="amrs-safety-heading"]'), null, { timeout: 60_000 });
          await page.waitForTimeout(2500);
        }
        await startSampler(page);
        await spaNav(page, `/patient/${p.uuid}/summary`);
        await page.waitForTimeout(i === 0 ? 22_000 : 15_000);
        const { samples, ls, ev, res } = await stopSampler(page);
        const a = analyse(samples, ev, res);
        const row = { kind: 'v11-revisit', patient: p.key, project: proj, i, dockSeqT: a.dockSeqT, backToLoading: a.backToLoading, primaries: a.primaries, slotsSeq: a.slotsSeq, reHeld: a.reHeld, stripMovesAll: a.stripMovesAll, cls: clsOf(ls), writes: writes() };
        note(`revisit-${p.key}-${i}`, row);
        record(row);
        if (i > 0) {
          expect.soft(a.backToLoading, `${p.key} revisit ${i}: dock never returns to the skeleton ${JSON.stringify(a.dockSeqT)}`).toBe(false);
          expect.soft(a.dockSeq.includes('loading'), `${p.key} revisit ${i}: warm = no skeleton at all ${JSON.stringify(a.dockSeqT)}`).toBe(false);
          expect.soft(a.primaries.length, `${p.key} revisit ${i}: primary constant ${JSON.stringify(a.primaries)}`).toBeLessThanOrEqual(1);
        }
        expect(writes()).toBe(0);
      }
      await ctx.close();
    }
  });
});

test.describe('ui-tester verify20-regress probe @v22regress', () => {
  test('probe: request issue order on LAN cold (page request events + exact startTime)', async ({ browser, theme }, info) => {
    test.skip(!process.env.V11_PROBE || !/390x844-light/.test(info.project.name), 'V11_PROBE=1, one project');
    test.setTimeout(600_000);
    for (const p of [CHILD, ZERO, SHAMIKA]) {
      for (let i = 0; i < Number(process.env.V11_REPS ?? '4'); i++) {
        const { ctx, page, writes } = await newCtx(browser, info, theme);
        await openSettings(ctx, page, 'lan');
        const reqs: Array<string> = [];
        page.on('request', (r) => {
          if (/\/ws\//.test(r.url()) && r.url().includes(p.uuid)) reqs.push(r.url().replace(/^.*\/ws\//, '').replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, 'P').slice(0, 50));
        });
        const t0 = await page.evaluate(() => performance.now());
        await spaNav(page, `/patient/${p.uuid}/summary`);
        await page.waitForTimeout(3000);
        const exact = await page.evaluate((t0) =>
          (performance.getEntriesByType('resource') as PerformanceResourceTiming[])
            .filter((e) => e.startTime >= t0 && /\/ws\//.test(e.name))
            .slice(0, 12)
            .map((e) => `${(e.startTime - t0).toFixed(3)} ${e.name.replace(/^.*\/ws\//, '').replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, 'P').slice(0, 50)}`), t0);
        const row = { kind: 'v11-probe-order', patient: p.key, i, reqs: reqs.slice(0, 12), exact, writes: writes() };
        note(`probe-order-${p.key}-${i}`, row);
        record(row);
        await ctx.close();
      }
    }
  });
});

// ui-tester VERIFY23 (bundle 8c66a8652e95): BUG-0160 step 4. In-app `?open=visit-summary` on slow 3G: while the sheet is open
// the 6 s cap is paused (slots with reads still out stay held); after closing the sheet (past 6 s) every slot shows at once.
// Read-only (writes aborted by newCtx). Output: artifacts/ut-verify23/regress.jsonl `kind: v23-close-sheet`.
test.describe('ui-tester verify23 BUG-0160 close sheet @v23close', () => {
  test('?open=visit-summary: slots held while open, all shown at once after Close', async ({ browser, theme }, info) => {
    test.skip(!/390x844-light|360x800-dark/.test(info.project.name), 'two projects');
    test.setTimeout(300_000);
    const proj = info.project.name.replace('phone-', '');
    for (let run = 1; run <= Number(process.env.V23_CLOSE_RUNS ?? 2); run++) {
      const { ctx, page, writes } = await newCtx(browser, info, theme);
      await openSettings(ctx, page, 'slow3g');
      await startSampler(page, null);
      await spaNav(page, `/patient/${SHAMIKA.uuid}/summary?open=visit-summary`);
      const slotState = () =>
        page.evaluate(() =>
          ['meds', 'vitals', 'lists', 'rest']
            .map((k) => {
              const e = document.querySelector(`main:not([data-old]) [data-testid="summary-slot-${k}"]`);
              return e ? (e.getAttribute('data-held') === 'true' ? '-' : k[0].toUpperCase()) : '.';
            })
            .join(''),
        );
      const t = () => page.evaluate(() => Math.round(performance.now() - (window as any).__t0));
      await page.locator('[data-testid="visit-summary"]').first().waitFor({ state: 'visible', timeout: 60_000 });
      await page.waitForFunction(() => {
        const vs = document.querySelector('[data-testid="visit-summary"]') as HTMLElement | null;
        return Boolean(vs && !vs.querySelector('[data-testid="skeleton-list"], [aria-busy="true"]') && vs.innerText.trim().length > 40);
      }, null, { timeout: 60_000, polling: 50 });
      const contentAt = await t();
      const atContent = await slotState();
      const tClose = Math.max(contentAt, 7000);
      while ((await t()) < tClose) await page.waitForTimeout(50);
      const beforeClose = await slotState();
      const closeAt = await t();
      await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).first().tap();
      const seq: Array<string> = [];
      let allAt: number | null = null;
      for (let i = 0; i < 60; i++) {
        const s = await slotState();
        const now = await t();
        if (seq[seq.length - 1]?.split(':')[1] !== s) seq.push(`${now}:${s}`);
        if (s === 'MVLR') {
          allAt = now;
          break;
        }
        await page.waitForTimeout(50);
      }
      const dialogs = await page.locator('[role="dialog"]:visible').count();
      const s = await shot(page, `v23-close-sheet-run${run}-${proj}`);
      const row = { kind: 'v23-close-sheet', project: proj, run, contentAt, atContent, beforeClose, closeAt, allAt, allAfterCloseMs: allAt === null ? null : allAt - closeAt, seq, dialogsAfter: dialogs, shot: s, writes: writes() };
      note(`v23-close-${run}`, row);
      record(row);
      expect(writes()).toBe(0);
      await ctx.close();
    }
  });
});
