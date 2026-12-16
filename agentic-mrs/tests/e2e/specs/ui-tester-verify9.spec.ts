/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * ui-tester, verification round 9 (bundle live 2026-12-16T05:44Z): BUG-0087 round 2 (everything under the safety strip
 * is held - `summary-below[data-held]` + `summary-below-loading` note - until the strip is final, then shown in one
 * frame; 6 s fallback; deep links show at once; identity card reserves 2 name lines) and BUG-0090 (dock latched per
 * patient, useLastAnswered: never back to its skeleton).
 *
 * Matrix per project (360x800 / 390x844, light / dark): Gigi364, Shamika26, a patient with 0 allergies / 0 flags /
 * 0 problems, Test Scenario-Child (guardian line) x slow 3G / LAN x cold / warm, sampled every 100 ms + a
 * MutationObserver on the held wrapper (exact release time) + layout-shift entries + resource end times.
 *
 * READ-ONLY: every REST/FHIR write is aborted in the browser and counted. Synthetic (Synthea / generated) patients only.
 * Artifacts: artifacts/ut-verify9 (results.jsonl, screens/).
 */
import * as fs from 'fs';
import * as path from 'path';
import { ARTIFACTS, AxeBuilder, REST, expect, signIn, test, type BrowserContext, type Page } from '../fixtures';

const SPA_PATH = '/openmrs/spa/agenticmrs';
const OUT = path.join(ARTIFACTS, 'ut-verify9');
const GIGI = { key: 'gigi', uuid: 'fa48f468-eb4e-475a-80db-7678adc2e2c7' };
const SHAMIKA = { key: 'shamika', uuid: '04719978-b3c0-4520-ace1-7976fb167e42' };
// 0 allergies (allergy list empty), 0 flags, 0 active conditions (checked over REST/FHIR 2026-12-16)
const ZERO = { key: 'zero', uuid: 'd71f4c03-543d-4a98-a680-fa36b9c73b7e' };
const CHILD = { key: 'child', uuid: 'c6f58bbd-cf47-4cc6-a47b-05e5c20c8d3a' };
const MATRIX = [GIGI, SHAMIKA, ZERO, CHILD].filter((p) => !process.env.V9_PATIENTS || process.env.V9_PATIENTS.split(',').includes(p.key));
const NETS = (process.env.V9_NETS ?? 'slow3g,lan').split(',') as Array<'slow3g' | 'lan'>;
const SECTIONS = ['amrs-meds', 'amrs-vitals', 'amrs-conditions'];

const note = (k: string, v: unknown) => console.log(`UTV9 ${k} ${typeof v === 'string' ? v : JSON.stringify(v)}`);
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

async function slow3g(ctx: BrowserContext, page: Page) {
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 2000, downloadThroughput: (400 * 1024) / 8, uploadThroughput: (400 * 1024) / 8 });
}

/** 100 ms sampler + layout-shift observer + MutationObserver on the held wrapper; marks the current main as old. */
const startSampler = (page: Page) =>
  page.evaluate((SECS) => {
    document.querySelectorAll('main').forEach((m) => m.setAttribute('data-old', '1'));
    const w = window as any;
    w.__s = [];
    w.__ls = [];
    w.__ev = [];
    w.__t0 = performance.now();
    const now = () => Math.round(performance.now() - w.__t0);
    const curMain = () => document.querySelector('main:not([data-old])') as HTMLElement | null;
    const secVis = (main: HTMLElement | null) =>
      SECS.filter((id: string) => {
        const e = main?.querySelector(`#${id}`) as HTMLElement | null;
        return Boolean(e && e.getBoundingClientRect().height > 0);
      });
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
    // exact held -> shown time (and what is visible in that same task)
    try {
      w.__mo?.disconnect();
      let lastHeld: string | null = 'none';
      const check = () => {
        const main = curMain();
        const b = main?.querySelector('[data-testid="summary-below"]') as HTMLElement | null;
        const st = b ? (b.getAttribute('data-held') === 'true' ? 'held' : 'shown') : 'none';
        if (st !== lastHeld) {
          w.__ev.push({ t: now(), st, secs: secVis(main), note: Boolean(main?.querySelector('[data-testid="summary-below-loading"]')) });
          lastHeld = st;
        }
      };
      w.__mo = new MutationObserver(check);
      w.__mo.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-held'] });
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
      const heldNote = main?.querySelector('[data-testid="summary-below-loading"]') as HTMLElement | null;
      const dl = document.querySelector('[data-testid="action-dock-loading"]') as HTMLElement | null;
      const db = document.querySelector('[data-testid="action-dock"]') as HTMLElement | null;
      const labels = db ? [...db.querySelectorAll('button')].map((b) => (b as HTMLElement).innerText.trim()) : [];
      const dbr = (dl ?? db)?.getBoundingClientRect();
      const idCard = main?.querySelector('[aria-label="Loading patient"], h2:not(#amrs-safety-heading)')?.closest('[class*="fullCard"]') as HTMLElement | null;
      const ctxR = ctxCard?.getBoundingClientRect();
      w.__s.push({
        t: now(),
        top,
        idH: idCard ? `${Math.round(idCard.getBoundingClientRect().top - base)}+${Math.round(idCard.getBoundingClientRect().height)}${idCard.getAttribute('aria-busy') ? 'skel' : ''}` : null,
        h: s ? Math.round(s.getBoundingClientRect().height) : null,
        skel: Boolean(s?.querySelector('[data-testid="section-skeleton"]')),
        idSkel: Boolean(main && top !== null && [...main.querySelectorAll('.cds--skeleton, [class*="__skel"]')].some((e) => (e as HTMLElement).getBoundingClientRect().bottom <= absTop! + 1)),
        above,
        held: below ? (below.getAttribute('data-held') === 'true' ? 'held' : 'shown') : 'none',
        noteTop: heldNote ? Math.round(heldNote.getBoundingClientRect().top - base) : null,
        secs: secVis(main),
        dock: dl ? 'loading' : db ? 'buttons' : 'none',
        labels,
        dockY: dbr ? Math.round(dbr.top) : null,
        dockH: dbr ? Math.round(dbr.height) : null,
        ctxTop: ctxR && ctxR.height > 0 ? Math.round(ctxR.top - base) : null,
        ctx: ctxCard && ctxR && ctxR.height > 0 ? ctxCard.innerText.replace(/\n+/g, ' / ').slice(0, 160) : null,
      });
    }, 100);
  }, SECTIONS);

const stopSampler = (page: Page) =>
  page.evaluate(() => {
    const w = window as any;
    clearInterval(w.__iv);
    w.__po?.disconnect();
    w.__mo?.disconnect();
    const t0 = w.__t0;
    const res = (performance.getEntriesByType('resource') as PerformanceResourceTiming[])
      .filter((e) => e.startTime >= t0 && /\/ws\//.test(e.name))
      .map((e) => ({ end: Math.round(e.responseEnd - t0), u: e.name.replace(/^.*\/ws\//, '').replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, 'P').slice(0, 70) }));
    return { samples: w.__s as Array<any>, ls: w.__ls as Array<any>, ev: w.__ev as Array<any>, res };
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

function analyse(samples: Array<any>, ev: Array<any>, res: Array<{ end: number; u: string }>) {
  const withStrip = samples.filter((s) => s.top !== null);
  const painted = withStrip.filter((s) => !s.skel);
  const placeholder = withStrip.filter((s) => s.skel);
  const moves = (arr: Array<any>) => arr.filter((s, i) => i > 0 && s.top !== arr[i - 1].top).map((s) => `${s.t}ms top ${s.top}${s.skel ? ' (skel)' : ''}`);
  const stripMovesAll = moves(withStrip);
  const placeholderMoves = moves(placeholder);
  const stripMoves = moves(painted);
  const aboveFinal = withStrip.filter((s) => !s.idSkel && s.above.length);
  const aboveChanges: Array<string> = [];
  for (let i = 1; i < aboveFinal.length; i++) {
    const a = aboveFinal[i - 1].above.join(' | ');
    const b = aboveFinal[i].above.join(' | ');
    if (a !== b) aboveChanges.push(`${aboveFinal[i].t}ms: ${b.slice(0, 200)}`);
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
  // hold
  const heldSeq: Array<string> = [];
  for (const s of samples) if (heldSeq[heldSeq.length - 1] !== s.held) heldSeq.push(s.held);
  const heldSamples = samples.filter((s) => s.held === 'held');
  const evHeld = ev.find((e) => e.st === 'held');
  const evShown = ev.find((e) => e.st === 'shown');
  const mountMs = ev.find((e) => e.st !== 'none')?.t ?? null;
  const secsWhileHeld = [...new Set(heldSamples.flatMap((s) => s.secs))];
  const finalSecs = samples.length ? samples[samples.length - 1].secs : [];
  const firstSecSeen: Record<string, number | null> = {};
  for (const id of SECTIONS) firstSecSeen[id] = samples.find((s) => s.secs.includes(id))?.t ?? null;
  const notesTops = [...new Set(heldSamples.map((s) => s.noteTop))];
  const readEnd = (re: RegExp) => res.filter((r) => re.test(r.u)).map((r) => r.end).sort((a, b) => a - b)[0] ?? null;
  const reads = {
    meds: readEnd(/MedicationRequest\?/),
    vitals: readEnd(/Observation\/\$lastn|Observation\?patient=P&code=/),
    conditions: readEnd(/rest\/v1\/condition\?/),
    flags: readEnd(/patientflag\?/),
    visit: readEnd(/rest\/v1\/visit\?patient/),
    allergies: readEnd(/AllergyIntolerance\?/),
    patient: readEnd(/R4\/Patient\/P/),
    queue: readEnd(/queue-entry\?/),
  };
  const ctxFinal = [...samples].reverse().find((s) => s.ctx !== null);
  const releaseMs = evShown?.t ?? null;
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
    heldEver: Boolean(evHeld) || heldSamples.length > 0,
    heldFromMs: evHeld?.t ?? heldSamples[0]?.t ?? null,
    releaseMs,
    heldForMs: releaseMs !== null && evHeld ? releaseMs - evHeld.t : null,
    secsAtRelease: evShown?.secs ?? null,
    secsWhileHeld,
    finalSecs,
    firstSecSeen,
    noteTops: notesTops,
    reads,
    // hold cost: section shown at release vs its own read end (= when it showed before this round)
    delayVsRead: releaseMs === null ? null : { meds: reads.meds !== null ? releaseMs - reads.meds : null, vitals: reads.vitals !== null ? releaseMs - reads.vitals : null, conditions: reads.conditions !== null ? releaseMs - reads.conditions : null },
    ev: ev.slice(0, 6),
    ctxFinal: ctxFinal ? { top: ctxFinal.ctxTop, text: ctxFinal.ctx } : null,
    stripBottomFinal: withStrip.length ? withStrip[withStrip.length - 1].top + withStrip[withStrip.length - 1].h : null,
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

test.describe('ui-tester verify9 BUG-0087b @uitester @verify9', () => {
  test('BUG-0087b matrix: CLS, placeholder + strip still, held then shown together, primary stable, dock latched, axe', async ({ browser, api, theme }, info) => {
    test.setTimeout(2_400_000);
    const proj = info.project.name.replace('phone-', '');
    const fails: Array<string> = [];
    for (const p of MATRIX) {
      const gt = await truth(api, p.uuid);
      note(`truth-${p.key}`, gt);
      record({ kind: 'truth', patient: p.key, ...gt });
      for (const net of NETS) {
        const { ctx, page, writes } = await newCtx(browser, info, theme);
        await page.goto(`${SPA_PATH}/settings`);
        await page.locator('main').first().waitFor({ timeout: 60_000 });
        await page.waitForTimeout(1000);
        if (net === 'slow3g') {
          await slow3g(ctx, page);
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
          await page.waitForFunction(() => {
            const s = document.querySelector('main:not([data-old]) section[aria-labelledby="amrs-safety-heading"]');
            return Boolean(s && !s.querySelector('[data-testid="section-skeleton"]'));
          }, null, { timeout: 120_000, polling: 50 });
          const stripShot = await shot(page, `${tag}-strip`);
          const settleMs = net === 'slow3g' ? 22_000 : 6_000;
          await page.waitForTimeout(Math.max(0, settleMs - (Date.now() - t0)));
          const { samples, ls, ev, res } = await stopSampler(page);
          const settledShot = await shot(page, `${tag}-settled`);
          const a = analyse(samples, ev, res);
          const c = clsOf(ls);
          const ctxBelow = a.ctxFinal && a.stripBottomFinal !== null ? a.ctxFinal.top! >= a.stripBottomFinal - 1 : null;
          const t = a.ctxFinal?.text ?? '';
          const ctxCheck = {
            visit: gt.visit ? t.includes(gt.visit) && /started/.test(t) : !/started/.test(t),
            queue: gt.queue.every((q: string) => t.includes(q.split(' · ')[0])),
            problems: gt.activeConditions ? /Problem/i.test(t) : true,
            guardian: p.key === 'child' ? /guardian|parent/i.test(t) : true,
          };
          const ax = await axe(page);
          const row = { kind: 'v9-matrix', patient: p.key, net, cache, project: proj, ...a, cls: c, layoutShifts: ls, ctxBelow, ctxCheck, axe: ax, writes: writes(), shots: [stripShot, settledShot] };
          note(tag, row);
          record(row);
          const chk = (ok: boolean, what: string) => {
            if (!ok) fails.push(`${tag}: ${what}`);
            expect.soft(ok, `${tag}: ${what}`).toBe(true);
          };
          chk(c.total <= 0.1, `total CLS ${c.total} <= 0.1 ${JSON.stringify(ls)}`);
          chk(a.placeholderMoves.length === 0, `strip placeholder never moves ${JSON.stringify(a.placeholderMoves)}`);
          chk(a.stripMoves.length === 0, `painted strip never moves ${JSON.stringify(a.stripMoves)}`);
          chk(a.stripMovesAll.length === 0, `strip top constant from placeholder to settled ${JSON.stringify(a.stripMovesAll)}`);
          chk(a.aboveChanges.length === 0, `nothing above the strip changes ${JSON.stringify(a.aboveChanges)}`);
          chk(a.primaries.length <= 1, `primary label constant ${JSON.stringify(a.primaries)}`);
          chk(!a.backToLoading, `dock never returns to skeleton ${JSON.stringify(a.dockSeqT)}`);
          chk(a.dockSeq.filter((x) => x.startsWith('buttons')).length <= 1, `one button set only ${JSON.stringify(a.dockSeq)}`);
          chk(a.secsWhileHeld.length === 0, `no section visible while held ${JSON.stringify(a.secsWhileHeld)}`);
          chk(a.heldSeq.filter((x) => x === 'shown').length === 1 && a.heldSeq[a.heldSeq.length - 1] === 'shown', `held -> shown once ${JSON.stringify(a.heldSeq)}`);
          if (a.secsAtRelease) chk(a.finalSecs.every((s: string) => a.secsAtRelease!.includes(s)), `sections appear together at release ${JSON.stringify(a.secsAtRelease)} vs final ${JSON.stringify(a.finalSecs)}`);
          chk(ctxBelow !== false, 'context card under the strip');
          chk(ctxCheck.visit && ctxCheck.queue && ctxCheck.problems && ctxCheck.guardian, `context card lines ${JSON.stringify(ctxCheck)} "${t}"`);
          chk(ax.length === 0, `axe ${JSON.stringify(ax)}`);
          chk(writes() === 0, 'no writes');
        }
        await ctx.close();
      }
    }
    record({ kind: 'v9-matrix-summary', project: proj, fails });
    note('fails', fails);
  });

  test('BUG-0087b 6 s fallback: a read that hangs does not hold the sections forever', async ({ browser, theme }, info) => {
    test.skip(!/390x844-light|360x800-dark/.test(info.project.name), 'two projects');
    test.setTimeout(600_000);
    const proj = info.project.name.replace('phone-', '');
    const stalls: Array<{ key: string; re: RegExp }> = [
      { key: 'meds', re: /\/ws\/fhir2\/R4\/MedicationRequest\?/ },
      { key: 'conditions', re: /\/ws\/rest\/v1\/condition\?/ },
    ];
    for (const st of stalls) {
      for (const net of ['lan', 'slow3g'] as const) {
        const { ctx, page, writes } = await newCtx(browser, info, theme);
        const held: Array<() => void> = [];
        let stalled = 0;
        await page.route(st.re, (r) => {
          if (r.request().method() !== 'GET') return r.fallback();
          stalled++;
          return new Promise<void>((res) => held.push(() => r.continue().catch(() => undefined).then(res)));
        });
        await page.goto(`${SPA_PATH}/settings`);
        await page.locator('main').first().waitFor({ timeout: 60_000 });
        await page.waitForTimeout(1000);
        if (net === 'slow3g') {
          await slow3g(ctx, page);
          await page.waitForTimeout(3000);
        }
        await startSampler(page);
        await spaNav(page, `/patient/${GIGI.uuid}/summary`);
        await page.waitForTimeout(net === 'slow3g' ? 16_000 : 10_000);
        const heldShot = await shot(page, `stall-${st.key}-${net}-${proj}`);
        const { samples, ls, ev, res } = await stopSampler(page);
        const a = analyse(samples, ev, res);
        const c = clsOf(ls);
        const sinceMount = a.releaseMs !== null && a.mountMs !== null ? a.releaseMs - a.mountMs : null;
        const row = { kind: 'v9-stall', stall: st.key, net, project: proj, stalled, mountMs: a.mountMs, heldFromMs: a.heldFromMs, releaseMs: a.releaseMs, sinceMount, secsAtRelease: a.secsAtRelease, finalSecs: a.finalSecs, heldSeq: a.heldSeq, ev: a.ev, cls: c, layoutShifts: ls, dockSeqT: a.dockSeqT, shot: heldShot, writes: writes() };
        note(`stall-${st.key}-${net}`, row);
        record(row);
        held.forEach((f) => f());
        expect.soft(stalled, `${st.key} read was stalled`).toBeGreaterThan(0);
        expect.soft(a.heldEver, `${st.key}/${net}: held first`).toBe(true);
        expect.soft(a.releaseMs, `${st.key}/${net}: released despite the hung read`).not.toBeNull();
        if (sinceMount !== null) expect.soft(sinceMount >= 5700 && sinceMount <= 6800, `${st.key}/${net}: released ~6 s after mount (${sinceMount} ms)`).toBe(true);
        expect.soft(c.total, `${st.key}/${net}: total CLS`).toBeLessThanOrEqual(0.1);
        expect(writes()).toBe(0);
        await ctx.close();
      }
    }
  });

  test('BUG-0087b deep link (#meds, ?open=) shows everything at once, never held', async ({ browser, theme }, info) => {
    test.skip(!/390x844-light|360x800-dark/.test(info.project.name), 'two projects');
    test.setTimeout(600_000);
    const proj = info.project.name.replace('phone-', '');
    const links = [
      { key: 'hash-meds', p: GIGI, suffix: '#meds' },
      { key: 'hash-vitals', p: SHAMIKA, suffix: '#vitals' },
      { key: 'open-visit-summary', p: SHAMIKA, suffix: '?open=visit-summary' },
    ];
    for (const l of links) {
      for (const net of ['slow3g', 'lan'] as const) {
        const { ctx, page, writes } = await newCtx(browser, info, theme);
        await page.goto(`${SPA_PATH}/settings`);
        await page.locator('main').first().waitFor({ timeout: 60_000 });
        await page.waitForTimeout(1000);
        if (net === 'slow3g') {
          await slow3g(ctx, page);
          await page.waitForTimeout(3000);
        }
        await startSampler(page);
        await spaNav(page, `/patient/${l.p.uuid}/summary${l.suffix}`);
        await page.waitForTimeout(net === 'slow3g' ? 16_000 : 6_000);
        const s = await shot(page, `deeplink-${l.key}-${net}-${proj}`);
        const { samples, ls, ev, res } = await stopSampler(page);
        const a = analyse(samples, ev, res);
        const noteEver = samples.some((x) => x.noteTop !== null) || ev.some((e) => e.note);
        const dialog = await page.locator('[role="dialog"]:visible').count();
        const row = { kind: 'v9-deeplink', link: l.key, net, project: proj, heldEver: a.heldEver, noteEver, heldSeq: a.heldSeq, ev: a.ev, firstSecSeen: a.firstSecSeen, finalSecs: a.finalSecs, dialog, url: page.url().replace(/^.*\/spa/, ''), cls: clsOf(ls), layoutShifts: ls, dockSeqT: a.dockSeqT, primaries: a.primaries, scrollY: await page.evaluate(() => Math.round(window.scrollY)), shot: s, writes: writes() };
        note(`deeplink-${l.key}-${net}`, row);
        record(row);
        expect.soft(a.heldEver, `${l.key}/${net}: never held`).toBe(false);
        expect.soft(noteEver, `${l.key}/${net}: no "Loading medicines, vitals…" note`).toBe(false);
        expect(writes()).toBe(0);
        await ctx.close();
      }
    }
  });
});

test.describe('ui-tester verify9 hold probe @uitester @verify9', () => {
  test('BUG-0087b hold probe (slow 3G cold): every read end vs release', async ({ browser, theme }, info) => {
    test.skip(!process.env.V9_PROBE || !/390x844-light/.test(info.project.name), 'V9_PROBE=1, one project');
    test.setTimeout(300_000);
    for (const p of [GIGI, SHAMIKA, ZERO, CHILD]) {
      const { ctx, page, writes } = await newCtx(browser, info, theme);
      await page.goto(`${SPA_PATH}/settings`);
      await page.locator('main').first().waitFor({ timeout: 60_000 });
      await page.waitForTimeout(1000);
      await slow3g(ctx, page);
      await page.waitForTimeout(3000);
      await startSampler(page);
      await spaNav(page, `/patient/${p.uuid}/summary`);
      await page.waitForTimeout(12_000);
      const { samples, ev, res } = await stopSampler(page);
      const a = analyse(samples, ev, res);
      const row = { kind: 'v9-probe', patient: p.key, mountMs: a.mountMs, heldFromMs: a.heldFromMs, releaseMs: a.releaseMs, ends: res.sort((x, y) => x.end - y.end).map((r) => `${r.end} ${r.u}`), writes: writes() };
      note(`probe-${p.key}`, row);
      record(row);
      await ctx.close();
    }
    // a hung dock dependency (medicines): does the dock ever leave its skeleton?
    {
      const { ctx, page, writes } = await newCtx(browser, info, theme);
      const held: Array<() => void> = [];
      await page.route(/\/ws\/fhir2\/R4\/MedicationRequest\?/, (r) => new Promise<void>((res) => held.push(() => r.continue().catch(() => undefined).then(res))));
      await page.goto(`${SPA_PATH}/settings`);
      await page.locator('main').first().waitFor({ timeout: 60_000 });
      await page.waitForTimeout(1000);
      await startSampler(page);
      await spaNav(page, `/patient/${GIGI.uuid}/summary`);
      await page.waitForTimeout(45_000);
      const file = await shot(page, 'probe-stall-meds-dock-45s');
      const { samples, ev, res } = await stopSampler(page);
      const a = analyse(samples, ev, res);
      const row = { kind: 'v9-probe-stall-dock', dockSeqT: a.dockSeqT, heldSeq: a.heldSeq, releaseMs: a.releaseMs, shot: file, writes: writes() };
      note('probe-stall-dock', row);
      record(row);
      held.forEach((f) => f());
      await ctx.close();
    }
  });
});

test.describe('ui-tester verify9 BUG-0090 warm revisits @uitester @verify9', () => {
  test('BUG-0090 warm revisits on slow 3G: dock never back to skeleton, primary constant, never re-held', async ({ browser, theme }, info) => {
    test.skip(!/360x800-light|390x844-light/.test(info.project.name), 'two projects');
    test.setTimeout(1_800_000);
    const proj = info.project.name.replace('phone-', '');
    const n = Number(process.env.V9_REVISITS ?? '10');
    for (const p of [GIGI, SHAMIKA]) {
      const { ctx, page, writes } = await newCtx(browser, info, theme);
      await page.goto(`${SPA_PATH}/settings`);
      await page.locator('main').first().waitFor({ timeout: 60_000 });
      await slow3g(ctx, page);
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
        const { samples, ls, ev, res } = await stopSampler(page);
        const a = analyse(samples, ev, res);
        const row = { kind: 'v9-revisit', patient: p.key, project: proj, i, dockSeqT: a.dockSeqT, backToLoading: a.backToLoading, primaries: a.primaries, heldSeq: a.heldSeq, stripMovesAll: a.stripMovesAll, cls: clsOf(ls), writes: writes() };
        note(`revisit-${p.key}-${i}`, row);
        record(row);
        if (a.backToLoading) await shot(page, `revisit-${p.key}-${i}-${proj}`);
        if (i > 0) {
          expect.soft(a.backToLoading, `${p.key} revisit ${i}: dock never returns to the skeleton ${JSON.stringify(a.dockSeqT)}`).toBe(false);
          expect.soft(a.dockSeq.includes('loading'), `${p.key} revisit ${i}: warm = no skeleton at all ${JSON.stringify(a.dockSeqT)}`).toBe(false);
          expect.soft(a.primaries.length, `${p.key} revisit ${i}: primary constant ${JSON.stringify(a.primaries)}`).toBeLessThanOrEqual(1);
        }
      }
      await ctx.close();
    }
  });
});
