/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * TASK-0050 (ui-tester): Phase 1 exit measurement, "a clinician completes a full visit one-handed on a phone".
 *
 * One journey on a FRESH synthetic patient made by this spec ("Ezra Zzfv<base36>7"), everything voided afterwards:
 *   register -> find -> start visit -> queue -> triage (call in, vitals, send on) -> physician call in -> allergy check
 *   -> SOAP note -> order a lab + a medicine -> lab tech enters the result -> result seen in the chart
 *   -> patient paper (visit summary / prescription) -> finish visit -> checkout.
 * Persona switches are real UI sign-ins on separate phones (front desk, nurse, physician, lab tech, cashier), the
 * seeded dev users of TASK-0017 (`make seed-personas`; password from tests/e2e/.personas.local).
 *
 * Measured per step (budgets and rules: harness/board/TASK-0050.md, docs/journeys/tap-budgets.md):
 *   taps (typing and keyboard Next not counted; focusing a field by touch counted; a native select = 2),
 *   thumb zone (the primary action's centre in the lower 60 % of the viewport, visible without scrolling),
 *   tapped target size >= 48 x 48 CSS px (hit area incl. label / pseudo-element, as 18-screens),
 *   axe WCAG 2.2 AA serious/critical = 0 on every screen of the step,
 *   time to interactive (tap -> next screen's key control visible, skeletons gone) under 4x CPU throttling (Lighthouse
 *   mid-range-mobile convention; LAN network).
 *
 * Configs: 360x800, 390x844, 430x932 light + 390x844 dark (env FV_CONFIGS="360x800-light,..." to pick).
 * Run (one project; the spec makes its own phone contexts per config):
 *   npx playwright test specs/ui-tester-full-visit.spec.ts --project=phone-390x844-light --reporter=list \
 *     --output=artifacts/ut-journey/test-results
 * Results: tests/e2e/artifacts/ut-journey2/full-visit.jsonl (+ full-visit-<cfg>.json, screens/<cfg>/); env FV_OUT to change.
 *
 * Re-run 2 (bundle of 2026-12-16T03:09Z): visit actions are in the docked "Visit actions" bar (BUG-0079,
 * docs/design/patterns/thumb-zone.md), Queue is a tab, step 11 uses chips + docked "Add another" / "Review N orders"
 * (BUG-0078, tap-budgets J6). Extra re-verify tests at the end: BUG-0082 (two phones, vitals history), BUG-0079 /
 * BUG-0078 (200 % text, dock stacking, chips at 360 and dark, axe with dock + allergy sheet).
 */
import * as fs from 'fs';
import * as path from 'path';
import { App, ARTIFACTS, AxeBuilder, LOCATION, REST, SPA, expect, personaPassword, signIn as apiSignIn, test, type APIRequestContext, type Browser, type BrowserContext, type Locator, type Page } from '../fixtures';
import { assertSynthetic } from '../data';

const OUT = path.join(ARTIFACTS, process.env.FV_OUT ?? 'ut-journey2'); // run 1 (2026-12-16 01:53Z bundle): ut-journey
const ORDER_PATH = process.env.FV_ORDER_PATH ?? 'another'; // step 11: 'another' = docked Add another, 'tab' = Meds tab only
const LOG = path.join(OUT, 'full-visit.jsonl');
const RUN = process.env.FV_RUN ?? new Date().toISOString().slice(0, 19);
const MIN = 48;
const THUMB_TOP = 0.4; // thumb zone = lower 60 % of the viewport
const TTI_TARGET = 1000; // plan.md Phase 4 perf budget "screen < 1 s on mid-range Android"
const CPU = Number(process.env.FV_CPU ?? '4');
const PREFIX = process.env.FV_PREFIX ?? 'Zzfv'; // parallel lanes: own prefix (TASK-0057 re-run: Zzps)

interface Cfg {
  w: number;
  h: number;
  theme: 'light' | 'dark';
}
// VERIFY16 copy (ui-tester, 2026-12-17): phase-1 regression of the TASK-0050 journey; run with FV_PREFIX=Zzve
// FV_OUT=ut-verify16/journey FV_CONFIGS=390x844-light,360x800-dark (360x800 dark added here).
const ALL: Array<Cfg> = [
  { w: 360, h: 800, theme: 'light' },
  { w: 390, h: 844, theme: 'light' },
  { w: 430, h: 932, theme: 'light' },
  { w: 390, h: 844, theme: 'dark' },
  { w: 360, h: 800, theme: 'dark' },
];
const cfgName = (c: Cfg) => `${c.w}x${c.h}-${c.theme}`;
const WANT = (process.env.FV_CONFIGS ?? '').split(',').filter(Boolean);
const CONFIGS = WANT.length ? ALL.filter((c) => WANT.includes(cfgName(c))) : ALL;

interface TapRec {
  what: string;
  primary: boolean;
  cy: number; // centre y / viewport height
  inZone: boolean;
  belowFold: boolean;
  size: string;
  small: boolean;
}
interface Row {
  run: string;
  cfg: string;
  n: string;
  step: string;
  persona: string;
  budget: number | null;
  taps: number;
  tapLog: Array<TapRec>;
  thumb: 'yes' | 'no' | 'n/a';
  targets: 'yes' | 'no';
  smallTapped: Array<string>;
  screenSmall: Array<string>;
  axe: Array<string>;
  a11y: 'yes' | 'no';
  tti: Array<string>;
  ttiMax: number | null;
  desktop: string | null;
  result: 'pass' | 'fail' | 'not reached';
  failed: Array<string>;
  notes: Array<string>;
  shots: Array<string>;
}

function log(row: Row) {
  fs.mkdirSync(OUT, { recursive: true });
  fs.appendFileSync(LOG, JSON.stringify(row) + '\n');
}

// ---------------- one phone per persona ----------------
class Phone {
  app: App;
  typing = false;
  row: Row | null = null;
  constructor(
    public ctx: BrowserContext,
    public page: Page,
    public cfg: Cfg,
    public persona: string,
  ) {
    this.app = new App(page);
  }

  get H() {
    return this.cfg.h;
  }

  /** Hit area of the control the finger lands on (label for hidden radios, ::after extensions), viewport coords. */
  async box(l: Locator) {
    let last = '';
    let r: { x: number; y: number; w: number; h: number; hw: number; hh: number } | null = null;
    for (let i = 0; i < 6; i++) {
      r = await l.evaluate((el) => {
        const input = el as HTMLInputElement;
        const choice = el.tagName === 'INPUT' && ['radio', 'checkbox'].includes(input.type);
        const forLabel = choice && el.id ? document.querySelector(`label[for="${CSS.escape(el.id)}"]`) : null;
        const host = (choice && (el.closest('label') || forLabel)) || el;
        const b = host.getBoundingClientRect();
        let hw = b.width;
        let hh = b.height;
        for (const pseudo of ['::after', '::before']) {
          const ps = getComputedStyle(host, pseudo);
          if (ps.content === 'none' || ps.position !== 'absolute') continue;
          const px = (v: string) => (v.endsWith('px') ? parseFloat(v) : 0);
          hw = Math.max(hw, b.width - px(ps.left) - px(ps.right));
          hh = Math.max(hh, b.height - px(ps.top) - px(ps.bottom));
        }
        return { x: b.left, y: b.top, w: b.width, h: b.height, hw, hh };
      });
      const k = `${Math.round(r.x)},${Math.round(r.y)},${Math.round(r.w)},${Math.round(r.h)}`;
      if (k === last) break;
      last = k;
      await this.page.waitForTimeout(120);
    }
    return r!;
  }

  private async record(l: Locator, what: string, primary: boolean, taps: number) {
    let b = await this.box(l);
    // Off screen: the user scrolls first (not a tap), then reaches for it where it lands.
    const belowFold = b.y + b.h > this.H || b.y < 0;
    if (belowFold) {
      await l.scrollIntoViewIfNeeded();
      b = await this.box(l);
    }
    const cy = (b.y + b.h / 2) / this.H;
    const small = b.hw < MIN - 0.5 || b.hh < MIN - 0.5;
    const rec: TapRec = { what, primary, cy: Math.round(cy * 100) / 100, inZone: cy >= THUMB_TOP && cy <= 1, belowFold, size: `${Math.round(b.hw)}x${Math.round(b.hh)}`, small };
    if (this.row) {
      this.row.taps += taps;
      this.row.tapLog.push(rec);
      if (small) this.row.smallTapped.push(`${what} ${rec.size}`);
    }
    this.app.taps += taps;
  }

  /** One counted tap. `primary` = the step's main action (thumb-zone check). */
  async tap(l: Locator, what: string, primary = false) {
    await expect(l, `${what} visible`).toBeVisible();
    // BUG-0087 (thumb-zone "Stable actions"): a docked row ignores taps for 500 ms after its action set changed and
    // fades in meanwhile; a user taps once it has settled, so wait for that (not a tap: no extra count).
    if (await l.evaluate((el) => Boolean(el.closest('[data-testid="action-dock"]'))).catch(() => false)) {
      await this.page.waitForFunction(() => !document.querySelector('[data-testid="action-dock"][data-settling]'), null, { timeout: 5_000 });
    }
    await this.record(l, what, primary, 1);
    this.typing = false;
    await l.click();
  }

  /** Native select on a phone: open + choose = 2 taps. */
  async select(l: Locator, label: string, what: string) {
    await expect(l).toBeVisible();
    await this.record(l, what, false, 2);
    this.typing = false;
    await l.selectOption({ label });
  }

  /** Typing is free; reaching the field by touch is a tap unless the keyboard "Next" key brings you there. */
  async type(l: Locator, value: string, what: string, viaNext = true) {
    await expect(l).toBeVisible();
    const focused = await l.evaluate((el) => el === document.activeElement);
    if (!focused && !(viaNext && this.typing)) {
      await this.record(l, `focus ${what}`, false, 1);
      await l.click();
    }
    await l.fill(value);
    this.typing = true;
  }

  /** Time from an action to the next screen's key control (visible, enabled, skeletons gone). */
  async timed(label: string, action: () => Promise<void>, ready: Locator) {
    const t0 = Date.now();
    await action();
    await expect(ready).toBeVisible({ timeout: 45_000 });
    await this.page
      .waitForFunction(() => !document.querySelector('[data-testid="skeleton-list"], [data-testid="skeleton-tiles"], .cds--skeleton, [aria-busy="true"]'), undefined, { timeout: 20_000 })
      .catch(() => undefined);
    const ms = Date.now() - t0;
    if (this.row) {
      this.row.tti.push(`${label} ${ms} ms`);
      this.row.ttiMax = Math.max(this.row.ttiMax ?? 0, ms);
    }
    return ms;
  }

  mainNav() {
    return this.page.getByRole('navigation', { name: 'Main navigation' });
  }

  patientNav() {
    return this.page.getByRole('navigation', { name: 'Patient navigation' });
  }

  /** BUG-0079: the docked "Visit actions" bar on the patient summary. */
  dock() {
    return this.page.getByRole('group', { name: 'Visit actions' });
  }

  async dockLabels() {
    return (await this.dock().getByRole('button').allInnerTexts().catch(() => [])).map((x) => x.replace(/\s+/g, ' ').trim());
  }
}

async function newPhone(browser: Browser, cfg: Cfg, persona: string): Promise<Phone> {
  const ctx = await browser.newContext({
    viewport: { width: cfg.w, height: cfg.h },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 2,
    colorScheme: cfg.theme,
    locale: 'en-US',
    serviceWorkers: 'block',
  });
  await ctx.addInitScript((th) => {
    try {
      window.localStorage.setItem('agenticmrs.theme', th);
    } catch {
      /* storage off */
    }
    // Patient paper: count print() calls in any frame instead of opening a dialog.
    (window as unknown as { __prints: number }).__prints = 0;
    window.print = () => {
      try {
        (window.top as unknown as { __prints: number }).__prints += 1;
      } catch {
        /* cross-origin */
      }
    };
  }, cfg.theme);
  const page = await ctx.newPage();
  if (CPU > 1) {
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU });
  }
  return new Phone(ctx, page, cfg, persona);
}

// ---------------- audits ----------------
async function axe(ph: Phone, screen: string) {
  const r = await new AxeBuilder({ page: ph.page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  const bad = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  for (const v of bad) {
    ph.row?.axe.push(`${screen}: ${v.id} (${v.impact}) x${v.nodes.length} ${v.nodes.map((n) => n.target.join(' ')).slice(0, 2).join(' | ')}`);
  }
  const minor = r.violations.filter((v) => !(v.impact === 'serious' || v.impact === 'critical'));
  if (minor.length) ph.row?.notes.push(`axe ${screen}: minor/moderate ${minor.map((v) => `${v.id}(${v.impact})`).join(', ')}`);
}

/** Every visible control under 48 px in the viewport (same hit-area rules as 18-screens). Informational. */
async function scanTargets(ph: Phone, screen: string) {
  const found = await ph.page.evaluate((min) => {
    const out: Array<string> = [];
    const label = (el: Element) => (el.getAttribute('aria-label') || (el as HTMLElement).innerText || el.getAttribute('name') || '').replace(/\s+/g, ' ').trim().slice(0, 40);
    const sel = 'a[href], button, input:not([type=hidden]), select, textarea, [role=button], [role=tab], [role=radio], [role=checkbox], [role=switch], [role=link]';
    const seen = new Set<Element>();
    document.querySelectorAll(sel).forEach((el) => {
      const s = getComputedStyle(el);
      const r0 = el.getBoundingClientRect();
      if (!(r0.width > 0 && r0.height > 0 && s.visibility !== 'hidden' && s.display !== 'none') || el.closest('[aria-hidden="true"], [inert]')) return;
      if (r0.bottom < 0 || r0.top > window.innerHeight) return; // only what is on screen now
      const choice = el.tagName === 'INPUT' && ['radio', 'checkbox'].includes((el as HTMLInputElement).type);
      const forLabel = choice && el.id ? document.querySelector(`label[for="${CSS.escape(el.id)}"]`) : null;
      const host = (el.tagName === 'INPUT' && (el.closest('label') || forLabel)) || el;
      if (seen.has(host)) return;
      seen.add(host);
      const r = host.getBoundingClientRect();
      let w = r.width;
      let h = r.height;
      for (const pseudo of ['::after', '::before']) {
        const ps = getComputedStyle(host, pseudo);
        if (ps.content === 'none' || ps.position !== 'absolute') continue;
        const px = (v: string) => (v.endsWith('px') ? parseFloat(v) : 0);
        w = Math.max(w, r.width - px(ps.left) - px(ps.right));
        h = Math.max(h, r.height - px(ps.top) - px(ps.bottom));
      }
      if (w < min - 0.5 || h < min - 0.5) out.push(`${el.tagName.toLowerCase()} "${label(el)}" ${Math.round(w)}x${Math.round(h)}`);
    });
    if (document.documentElement.scrollWidth > window.innerWidth + 1) out.push(`page scrolls sideways ${document.documentElement.scrollWidth}>${window.innerWidth}`);
    return out;
  }, MIN);
  for (const f of found) ph.row?.screenSmall.push(`${screen}: ${f}`);
}

async function shot(ph: Phone, name: string) {
  const dir = path.join(OUT, 'screens', cfgName(ph.cfg));
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.png`);
  await ph.page.screenshot({ path: file });
  const rel = path.relative(path.join(__dirname, '..', '..', '..'), file);
  ph.row?.shots.push(rel);
  return rel;
}

/** Audit the current screen: axe + 48 px scan + screenshot. */
async function audit(ph: Phone, screen: string) {
  await ph.page.waitForTimeout(300);
  await axe(ph, screen);
  await scanTargets(ph, screen);
  await shot(ph, screen.replace(/\W+/g, '-'));
}

// ---------------- step wrapper ----------------
async function step(rows: Array<Row>, ph: Phone, n: string, name: string, budget: number | null, body: (row: Row) => Promise<void>) {
  const row: Row = {
    run: RUN,
    cfg: cfgName(ph.cfg),
    n,
    step: name,
    persona: ph.persona,
    budget,
    taps: 0,
    tapLog: [],
    thumb: 'n/a',
    targets: 'yes',
    smallTapped: [],
    screenSmall: [],
    axe: [],
    a11y: 'yes',
    tti: [],
    ttiMax: null,
    desktop: null,
    result: 'fail',
    failed: [],
    notes: [],
    shots: [],
  };
  rows.push(row);
  ph.row = row;
  ph.typing = false;
  let threw: Error | null = null;
  const e0 = test.info().errors.length;
  try {
    await body(row);
  } catch (e) {
    threw = e as Error;
    row.failed.push(`stopped: ${(e as Error).message.split('\n')[0].slice(0, 300)}`);
    await shot(ph, `${n}-failure`).catch(() => undefined);
  } finally {
    for (const e of test.info().errors.slice(e0)) row.failed.push(`check: ${(e.message ?? '').split('\n')[0].replace(/\x1b\[[0-9;]*m/g, '').slice(0, 200)}`);
    const prim = row.tapLog.filter((t) => t.primary);
    row.thumb = prim.length ? (prim.every((t) => t.inZone) ? 'yes' : 'no') : 'n/a';
    const scrolled = row.tapLog.filter((t) => t.belowFold).map((t) => `${t.what}${t.primary ? ' (primary)' : ''}`);
    if (scrolled.length) row.notes.push(`needed a scroll to reach: ${scrolled.join('; ')}`);
    if (row.thumb === 'no') row.failed.push(`primary action outside thumb zone: ${prim.filter((t) => !t.inZone).map((t) => `${t.what} @${Math.round(t.cy * 100)}%${t.belowFold ? ' (below fold)' : ''}`).join('; ')}`);
    row.targets = row.smallTapped.length ? 'no' : 'yes';
    if (row.smallTapped.length) row.failed.push(`tapped target < 48 px: ${row.smallTapped.join('; ')}`);
    row.a11y = row.axe.length ? 'no' : 'yes';
    if (row.axe.length) row.failed.push(`axe serious/critical: ${row.axe.length}`);
    if (row.budget !== null && row.taps > row.budget) row.failed.push(`taps ${row.taps} > budget ${row.budget}`);
    if (row.ttiMax !== null && row.ttiMax > TTI_TARGET) row.notes.push(`slowest screen ${row.ttiMax} ms > ${TTI_TARGET} ms target`);
    const out = row.tapLog.filter((t) => !t.inZone).map((t) => `${t.what} @${Math.round(t.cy * 100)}%`);
    if (out.length) row.notes.push(`taps outside thumb zone: ${out.join('; ')}`);
    row.result = row.failed.length ? 'fail' : 'pass';
    log(row);
    ph.row = null;
  }
  if (threw) throw threw;
}

// ---------------- sign-in (real UI) ----------------
async function signIn(rows: Array<Row>, ph: Phone, user: string, n: string) {
  await step(rows, ph, n, `sign in (${ph.persona})`, 3, async (row) => {
    const { page } = ph;
    await page.goto(`${SPA}/login`);
    await expect(page.getByLabel('Username')).toBeVisible({ timeout: 45_000 });
    await ph.type(page.getByLabel('Username'), user, 'Username', false);
    await ph.type(page.getByLabel('Password', { exact: true }), personaPassword(), 'Password');
    const where = page.getByRole('heading', { level: 1, name: 'Where are you working?' });
    const landed = page.getByRole('navigation', { name: 'Main navigation' });
    await ph.timed('sign in -> landing', () => ph.tap(page.getByRole('button', { name: 'Sign in' }), 'Sign in', true), where.or(landed).first());
    const sawWhere = await where.isVisible().catch(() => false);
    if (sawWhere) {
      // A saved default location redirects on its own (TASK-0028); wait a moment before choosing.
      await landed.waitFor({ timeout: 2500 }).catch(() => undefined);
      if (await landed.isVisible().catch(() => false)) row.notes.push('location picker flashed, then the saved location was used');
    }
    if (await where.isVisible().catch(() => false)) {
      row.notes.push('location asked');
      await ph.timed('location -> landing', () => ph.tap(page.getByRole('button', { name: 'Outpatient Clinic', exact: true }), 'Outpatient Clinic'), landed);
    } else {
      row.notes.push('location remembered (J1.4)');
    }
    row.notes.push(`landing ${new URL(page.url()).pathname.replace('/openmrs/spa/agenticmrs', '')}`);
    await audit(ph, `${n}-landing-${ph.persona}`);
  });
}

// ---------------- cleanup (admin REST, synthetic prefix only) ----------------
async function voidPatient(api: APIRequestContext, uuid: string): Promise<Array<string>> {
  const done: Array<string> = [];
  const j = async (u: string) => {
    const r = await api.get(u);
    const t = await r.text();
    try {
      return JSON.parse(t);
    } catch {
      done.push(`GET ${u.replace(REST, '')} -> ${r.status()} ${t.slice(0, 80)}`);
      return {};
    }
  };
  const p = await j(`${REST}/patient/${uuid}?v=custom:(person:(display))`);
  if (!/\d/.test(p?.person?.display ?? '') || !(p.person.display as string).includes(PREFIX)) return [`refused: ${p?.person?.display} is not a ${PREFIX} test patient`];
  for (const e of (await j(`${REST}/queue-entry?isEnded=false&patient=${uuid}&v=custom:(uuid)`)).results ?? []) {
    done.push(`end queue ${(await api.post(`${REST}/queue-entry/${e.uuid}`, { data: { endedAt: new Date().toISOString() } })).status()}`);
  }
  for (const a of (await j(`${REST}/patient/${uuid}/allergy?v=custom:(uuid)`)).results ?? []) {
    done.push(`void allergy ${(await api.delete(`${REST}/patient/${uuid}/allergy/${a.uuid}`)).status()}`);
  }
  for (const o of (await j(`${REST}/order?patient=${uuid}&v=custom:(uuid,voided)`)).results ?? []) {
    if (!o.voided) done.push(`void order ${(await api.delete(`${REST}/order/${o.uuid}`)).status()}`);
  }
  const visits = (await j(`${REST}/visit?patient=${uuid}&includeInactive=true&v=custom:(uuid,stopDatetime,encounters:(uuid))`)).results ?? [];
  for (const v of visits) {
    for (const e of v.encounters ?? []) done.push(`void encounter ${(await api.delete(`${REST}/encounter/${e.uuid}`)).status()}`);
    if (!v.stopDatetime) done.push(`end visit ${(await api.post(`${REST}/visit/${v.uuid}`, { data: { stopDatetime: new Date().toISOString().replace('Z', '+0000') } })).status()}`);
    done.push(`void visit ${(await api.delete(`${REST}/visit/${v.uuid}`)).status()}`);
  }
  done.push(`void patient ${(await api.delete(`${REST}/patient/${uuid}`)).status()}`);
  return done;
}

// ---------------- the journey ----------------
const WBC = 'White blood cells';
const DRUG = 'Paracetamol 500mg Tablet';

test.describe('VERIFY16 TASK-0050 one-handed full visit regression @v16journey', () => {
  test.beforeAll(() => {
    try {
      personaPassword();
    } catch {
      test.skip(true, 'persona users not seeded: make seed-personas');
    }
  });

  test('cleanup leftovers of earlier runs (Zzfv patients only)', async ({ api }, info) => {
    test.skip(info.project.name !== 'phone-390x844-light', 'runs once');
    const res = await api.get(`${REST}/patient?q=${PREFIX}&v=custom:(uuid,person:(display))&limit=50`);
    const txt = await res.text();
    console.log(`FV cleanup search ${res.status()} ${txt.slice(0, 120)}`);
    const r = txt ? JSON.parse(txt) : { results: [] };
    for (const p of r.results ?? []) {
      if (!(p.person.display as string).includes(PREFIX)) continue;
      console.log(`FV cleanup ${p.person.display}: ${(await voidPatient(api, p.uuid)).join(', ')}`);
    }
  });

  for (const cfg of CONFIGS) {
    test(`full visit ${cfgName(cfg)}`, async ({ browser, api }, info) => {
      test.skip(info.project.name !== 'phone-390x844-light', 'the spec makes its own phone contexts; run with --project=phone-390x844-light');
      test.setTimeout(15 * 60_000);
      const rows: Array<Row> = [];
      const phones: Array<Phone> = [];
      const family = `${PREFIX}${Date.now().toString(36)}7`;
      const name = `Ezra ${family}`;
      assertSynthetic({ name });
      let patient = '';
      const at = (p: string) => `/patient/${patient}${p}`;
      const open = async (persona: string, user: string, n: string) => {
        const ph = await newPhone(browser, cfg, persona);
        phones.push(ph);
        await signIn(rows, ph, user, n);
        return ph;
      };
      const PLAN = [
        '01 register',
        '02 find',
        '03 start visit',
        '04 add to queue',
        '05 triage: call in',
        '06 vitals',
        '07 send to consultation',
        '08 physician: call in',
        '09 allergy check',
        '10 SOAP note',
        '11 order lab + medicine',
        '12 lab result (labtech)',
        '13 result in chart',
        '14 patient paper',
        '15 finish visit',
        '16 checkout',
      ];
      try {
        // ---- front desk ----
        const fd = await open('frontdesk', 'persona-frontdesk', '00a');
        await step(rows, fd, '01', 'register', 7, async (row) => {
          const { page } = fd;
          await fd.timed('Patients tab', () => fd.tap(fd.mainNav().getByRole('link', { name: 'Patients' }), 'Patients tab'), page.getByRole('searchbox', { name: 'Search name or ID' }));
          await fd.type(page.getByRole('searchbox', { name: 'Search name or ID' }), name, 'search');
          const reg = page.getByRole('button', { name: 'Register new patient' });
          await expect(reg).toBeVisible({ timeout: 20_000 });
          row.notes.push('search-first: no match shown before Register (duplicate check)');
          await audit(fd, '01a-search-no-match');
          await fd.timed('Register new patient', () => fd.tap(reg, 'Register new patient', true), page.getByRole('button', { name: 'Register patient' }));
          await expect(page.getByLabel('Family name')).toHaveValue(family);
          await fd.tap(page.getByRole('radio', { name: 'Male', exact: true }), 'Sex: Male');
          await fd.tap(page.getByRole('radio', { name: 'Estimated age' }), 'Estimated age');
          await fd.type(page.getByLabel('Years'), '42', 'Years');
          await audit(fd, '01b-register-form');
          await fd.timed('Register patient -> summary', () => fd.tap(page.getByRole('button', { name: 'Register patient' }), 'Register patient', true), page.getByRole('heading', { name, level: 2 }));
          await expect(page).toHaveURL(/\/patient\/[0-9a-f-]{36}\/summary$/);
          patient = page.url().match(/patient\/([0-9a-f-]{36})\//)![1];
          row.notes.push(`patient ${patient}`);
          await audit(fd, '01c-summary-new-patient');
        });
        await step(rows, fd, '02', 'find', 3, async (row) => {
          const { page } = fd;
          await fd.app.goto('/today'); // start from Today (navigation reset, not counted)
          await fd.timed('Patients tab', () => fd.tap(fd.mainNav().getByRole('link', { name: 'Patients' }), 'Patients tab'), page.getByRole('searchbox', { name: 'Search name or ID' }));
          await fd.type(page.getByRole('searchbox', { name: 'Search name or ID' }), family, 'search');
          const hit = page.getByRole('button', { name: new RegExp(`^${name}`) }).first();
          await expect(hit).toBeVisible({ timeout: 20_000 });
          await audit(fd, '02a-search-hit');
          await fd.timed('result -> summary', () => fd.tap(hit, 'search result row', true), page.getByRole('heading', { name, level: 2 }));
          await expect(page).toHaveURL(new RegExp(`${patient}/summary`));
          const safety = page.getByRole('region', { name: 'Safety alerts' });
          await expect(safety).toBeVisible();
          row.notes.push(`safety strip on arrival: ${(await safety.innerText()).replace(/\s+/g, ' ').slice(0, 120)}`);
        });
        // TASK-0057 re-run: env FV_ADMIN_FALLBACK=1 = when a persona's save is refused upstream (03 start visit, 12 lab
        // result), admin REST does that part (03) or the journey goes on (12), so the later personas are still measured.
        // The refused step keeps its failure row.
        const FALLBACK = process.env.FV_ADMIN_FALLBACK === '1';
        const tolerate = async (fn: () => Promise<void>, fallback: () => Promise<void>) => {
          try {
            await fn();
          } catch (e) {
            if (!FALLBACK) throw e;
            test.info().annotations.push({ type: 'admin-fallback', description: (e as Error).message.split('\n')[0].slice(0, 200) });
            await fallback();
          }
        };
        await tolerate(
          () =>
            step(rows, fd, '03', 'start visit', 2, async (row) => {
              const { page } = fd;
              row.notes.push(`dock: ${(await fd.dockLabels()).join(' | ')}`);
              await fd.tap(fd.dock().getByRole('button', { name: 'Start visit', exact: true }), 'Start visit (dock)', true);
              const dlg = page.getByRole('dialog', { name: 'Start a visit?' });
              await expect(dlg).toBeVisible();
              await audit(fd, '03a-start-visit-sheet');
              await fd.timed('confirm -> visit started', () => fd.tap(dlg.getByRole('button', { name: 'Start visit' }), 'Start visit (sheet)', true), page.getByRole('button', { name: 'Finish visit' }));
              const v = (await (await api.get(`${REST}/visit?patient=${patient}&includeInactive=false&v=custom:(uuid,visitType:(display))`)).json()).results;
              expect(v.length, 'one active visit').toBe(1);
              row.notes.push(`visit ${v[0].visitType.display}`);
            }),
          async () => {
            const v = await api.post(`${REST}/visit`, { data: { patient, visitType: '7b0f5697-27e3-40c4-8bae-f4049abfb4ed', location: LOCATION, startDatetime: new Date(Date.now() - 60_000).toISOString().replace('Z', '+0000') } });
            console.log(`FV admin fallback: visit by admin ${v.status()}`);
            await fd.page.reload();
            await expect(fd.page.getByRole('heading', { name, level: 2 })).toBeVisible({ timeout: 30_000 });
            await fd.dock().getByRole('button', { name: 'Add to queue', exact: true }).waitFor({ timeout: 30_000 });
          },
        );
        await step(rows, fd, '04', 'add to queue', 2, async (row) => {
          const { page } = fd;
          row.notes.push(`dock: ${(await fd.dockLabels()).join(' | ')}`);
          await fd.tap(fd.dock().getByRole('button', { name: 'Add to queue', exact: true }), 'Add to queue (dock)', true);
          const dlg = page.getByRole('dialog', { name: 'Add to queue' });
          await expect(dlg).toBeVisible();
          await expect(dlg.getByRole('radio', { name: 'Outpatient Triage' })).toBeChecked();
          await audit(fd, '04a-add-to-queue-sheet');
          await fd.timed('confirm -> queued', () => fd.tap(dlg.getByRole('button', { name: 'Add to queue' }), 'Add to queue (sheet)', true), page.getByText(/Waiting · Outpatient Triage/));
          row.notes.push('queued: Outpatient Triage, Not Urgent (defaults)');
          await audit(fd, '04b-summary-queued');
        });

        // ---- nurse ----
        const nu = await open('nurse', 'persona-nurse', '00b');
        await step(rows, nu, '05', 'triage: queue -> call in', 2, async (row) => {
          const { page } = nu;
          await nu.timed('Queue tab', () => nu.tap(nu.mainNav().getByRole('link', { name: 'Queue', exact: true }), 'Queue tab'), page.getByRole('heading', { level: 1, name: 'Queue' }));
          const triage = page.getByRole('group', { name: 'Queue' }).getByRole('button', { name: /^Outpatient Triage/ });
          if ((await triage.getAttribute('aria-pressed')) !== 'true') await nu.tap(triage, 'Outpatient Triage chip');
          const call = page.getByRole('button', { name: `Call in ${name}` });
          await expect(call).toBeVisible({ timeout: 20_000 });
          await audit(nu, '05a-queue-triage');
          await nu.timed('Call in -> chart', () => nu.tap(call, 'Call in', true), page.getByRole('heading', { name, level: 2 }));
          await expect(page.getByText(/In Service · Outpatient Triage/)).toBeVisible();
          row.notes.push('Queue reached from the tab bar');
        });
        await step(rows, nu, '06', 'vitals', 2, async (row) => {
          const { page } = nu;
          await nu.timed('Vitals tab', () => nu.tap(nu.patientNav().getByRole('link', { name: 'Vitals' }), 'Vitals tab'), page.getByRole('button', { name: 'Save vitals' }));
          const sys = page.getByLabel('Systolic, mmHg');
          row.notes.push(`first field focused on arrival: ${await sys.evaluate((el) => el === document.activeElement)}`);
          await nu.type(sys, '128', 'Systolic');
          await nu.type(page.getByLabel('Diastolic, mmHg'), '82', 'Diastolic');
          await nu.type(page.getByLabel('Pulse, bpm'), '76', 'Pulse');
          await nu.type(page.getByLabel('Temperature, °C'), '36.8', 'Temperature');
          await nu.type(page.getByLabel('Respiratory rate, /min'), '16', 'RR');
          await nu.type(page.getByLabel('SpO₂, %'), '98', 'SpO2');
          await nu.type(page.getByLabel('Weight, kg'), '72', 'Weight');
          await nu.type(page.getByLabel('Height, cm'), '175', 'Height');
          await audit(nu, '06a-vitals-filled');
          await nu.timed('Save vitals -> saved', () => nu.tap(page.getByRole('button', { name: 'Save vitals' }), 'Save vitals', true), page.getByRole('heading', { level: 1, name: 'Vitals saved' }));
          await audit(nu, '06b-vitals-saved');
        });
        await step(rows, nu, '07', 'send to consultation', 1, async (row) => {
          const { page } = nu;
          const send = page.getByRole('button', { name: 'Send to Outpatient Consultation' });
          await nu.timed('Send -> sent', () => nu.tap(send, 'Send to Outpatient Consultation', true), page.getByText(/sent to Outpatient Consultation/));
          await audit(nu, '07a-sent');
          row.notes.push('one tap from the Vitals saved screen (docked)');
        });

        // ---- physician ----
        const dr = await open('physician', 'persona-physician', '00c');
        await step(rows, dr, '08', 'physician: queue -> call in', 2, async (row) => {
          const { page } = dr;
          await dr.timed('Queue tab', () => dr.tap(dr.mainNav().getByRole('link', { name: 'Queue', exact: true }), 'Queue tab'), page.getByRole('heading', { level: 1, name: 'Queue' }));
          const cons = page.getByRole('group', { name: 'Queue' }).getByRole('button', { name: /^Outpatient Consultation/ });
          if ((await cons.getAttribute('aria-pressed')) !== 'true') await dr.tap(cons, 'Outpatient Consultation chip');
          const call = page.getByRole('button', { name: `Call in ${name}` });
          await expect(call).toBeVisible({ timeout: 20_000 });
          await audit(dr, '08a-queue-consultation');
          await dr.timed('Call in -> chart', () => dr.tap(call, 'Call in', true), page.getByRole('heading', { name, level: 2 }));
          await expect(page.getByText(/In Service · Outpatient Consultation/)).toBeVisible();
          const vit = page.getByRole('region', { name: 'Latest vitals' });
          await expect(vit.getByRole('button', { name: /^BP, 128\/82/ })).toBeVisible();
          row.notes.push('nurse vitals visible on the summary with 0 taps');
          await audit(dr, '08b-summary-physician');
        });
        await step(rows, dr, '09', 'allergy check + record', 5, async (row) => {
          const { page } = dr;
          const safety = page.getByRole('region', { name: 'Safety alerts' });
          await expect(safety.getByRole('heading', { name: 'Allergies not recorded' })).toBeVisible();
          row.notes.push('allergy status visible with 0 taps (J3.1); "No known allergies" cannot be recorded on the phone (W-15, DEFERRED)');
          row.notes.push(`dock: ${(await dr.dockLabels()).join(' | ')}`);
          await dr.tap(dr.dock().getByRole('button', { name: 'Record allergies' }), 'Record allergies (dock)', true);
          const dlg = page.getByRole('dialog', { name: 'Add allergy' });
          await expect(dlg).toBeVisible();
          await page.waitForTimeout(400);
          const sheetBox = await dlg.boundingBox();
          row.notes.push(`allergy sheet ${sheetBox ? `top ${Math.round(sheetBox.y)} px, height ${Math.round((sheetBox.height / dr.H) * 100)}% of the screen` : '?'}`);
          await audit(dr, '09a0-allergy-sheet-open');
          await dr.type(dlg.getByRole('searchbox', { name: 'Search allergens' }), 'peni', 'allergen search');
          await dr.tap(dlg.getByRole('radio', { name: /^Penicillins/ }).first(), 'Penicillins');
          await dr.tap(dlg.getByRole('radio', { name: 'Moderate' }), 'Severity: Moderate');
          await audit(dr, '09a-allergy-sheet');
          await dr.tap(dlg.getByRole('button', { name: 'Save', exact: true }), 'Save allergy', true);
          await expect(dlg).toBeHidden({ timeout: 15_000 });
          await expect(safety).toContainText('Penicillins', { timeout: 10_000 });
          await audit(dr, '09b-summary-allergy');
        });
        await step(rows, dr, '10', 'SOAP note', 4, async (row) => {
          const { page } = dr;
          await dr.timed('Notes tab', () => dr.tap(dr.patientNav().getByRole('link', { name: 'Notes' }), 'Notes tab'), page.getByRole('heading', { level: 1, name: 'Visit notes' }));
          await dr.timed('Write note', () => dr.tap(page.getByRole('button', { name: 'Write note', exact: true }).last(), 'Write note', true), page.getByLabel('Subjective', { exact: true }));
          await expect(page.getByRole('radio', { name: 'Clinician note' })).toBeChecked();
          await dr.type(page.getByLabel('Subjective', { exact: true }), 'Synthetic: 3 days of sore throat and fever, no cough.', 'Subjective');
          await dr.type(page.getByLabel('Objective', { exact: true }), 'Synthetic: throat red, no exudate, neck soft.', 'Objective');
          await dr.type(page.getByLabel('Assessment', { exact: true }), 'Synthetic: viral pharyngitis likely.', 'Assessment');
          await dr.type(page.getByLabel('Plan', { exact: true }), 'Synthetic: paracetamol, fluids, WBC count, review if worse.', 'Plan');
          await audit(dr, '10a-note-compose');
          const save = page.getByRole('button', { name: 'Save note' });
          await expect(save).toBeEnabled();
          await dr.timed('Save note -> list', () => dr.tap(save, 'Save note', true), page.getByText('Note saved.'));
          await audit(dr, '10b-note-saved');
          row.notes.push('vitals block auto-included in Objective (read-only chart facts)');
        });
        await step(rows, dr, '11', 'order lab + medicine', 12, async (row) => {
          const { page } = dr;
          await dr.timed('Orders tab', () => dr.tap(dr.patientNav().getByRole('link', { name: 'Orders' }), 'Orders tab'), page.getByRole('button', { name: 'New order' }));
          await dr.timed('New order', () => dr.tap(page.getByRole('button', { name: 'New order' }), 'New order', true), page.getByRole('radiogroup', { name: 'What to order' }));
          const allergyShown = await page.getByText(/Penicillins/).first().isVisible().catch(() => false);
          row.notes.push(`allergy shown on the order screen without a tap: ${allergyShown}`);
          await expect(page.getByRole('radio', { name: 'Labs' })).toBeChecked();
          await dr.type(page.getByRole('searchbox', { name: 'Search tests' }), 'white blood', 'test search');
          await dr.tap(page.getByRole('radio', { name: WBC, exact: true }), WBC);
          await audit(dr, '11a-order-lab');
          if (ORDER_PATH === 'tab') {
            await dr.tap(page.getByRole('radio', { name: 'Meds' }), 'Meds tab (lab goes to the basket)');
          } else {
            await dr.tap(page.getByRole('button', { name: 'Add another' }), 'Add another (docked)');
            await dr.tap(page.getByRole('radio', { name: 'Meds' }), 'Meds');
          }
          const toast = await page.getByText(/added to the basket/i).first().isVisible().catch(() => false);
          row.notes.push(`path "${ORDER_PATH}"; basket toast seen: ${toast}`);
          await dr.type(page.getByRole('searchbox', { name: 'Search medicines' }), 'Paracetamol 500', 'medicine search');
          await dr.tap(page.getByRole('radio', { name: DRUG, exact: true }), DRUG);
          const dose = page.getByLabel('Dose', { exact: true });
          await expect(dose).toBeVisible();
          await page.waitForTimeout(300);
          const grp = (n: string) => page.getByRole('group', { name: n, exact: true });
          const chosen = (g: Locator) =>
            g.evaluate((el) => {
              const on = el.querySelector('button[aria-pressed="true"]');
              if (on) return (on.textContent ?? '').replace('✓', '').trim();
              const sel = el.querySelector('select') as HTMLSelectElement | null;
              return sel && sel.value ? `More: ${sel.selectedOptions[0]?.text ?? ''}` : '';
            });
          const unitGroups = grp('Unit');
          const pre = {
            doseFocused: await dose.evaluate((el) => el === document.activeElement),
            doseUnit: await chosen(unitGroups.first()),
            route: await chosen(grp('Route')),
            qtyUnit: await chosen(unitGroups.last()),
            filled: (await page.getByText(/^Filled in from the medicine/).first().innerText().catch(() => '')).trim(),
          };
          row.notes.push(`after picking ${DRUG}: dose focused ${pre.doseFocused}, dose unit "${pre.doseUnit}", route "${pre.route}", dispense unit "${pre.qtyUnit}"; line "${pre.filled}"`);
          await dr.type(dose, '1', 'Dose');
          if (!/^tablet/i.test(pre.doseUnit)) await dr.tap(unitGroups.first().getByRole('button', { name: /Tablet/ }), 'dose unit chip Tablet');
          if (!/^oral/i.test(pre.route)) await dr.tap(grp('Route').getByRole('button', { name: /Oral/ }), 'route chip Oral');
          await dr.tap(grp('How often').getByRole('button', { name: /Thrice daily/ }), 'how often chip Thrice daily');
          const forHow = grp('For how long');
          if (await forHow.isVisible().catch(() => false)) {
            await dr.tap(forHow.getByRole('button', { name: /^(✓\s*)?5 days$/ }), 'duration chip 5 days');
          } else {
            row.notes.push('no duration chips: For + unit');
            await dr.type(page.getByLabel('For', { exact: true }), '5', 'For');
            await dr.tap(grp('Unit').nth(1).getByRole('button', { name: /Days/ }), 'duration unit chip Days');
          }
          const qty = page.getByLabel('Quantity to dispense', { exact: true });
          const qv = await qty.inputValue();
          const hint = (await page.getByText(/^Worked out:/).first().innerText().catch(() => '')).trim();
          row.notes.push(`quantity worked out "${qv}" (${hint || 'no hint'})`);
          if (qv !== '15') await dr.type(qty, '15', 'Quantity');
          if (!/^tablet/i.test(await chosen(unitGroups.last()))) await dr.tap(unitGroups.last().getByRole('button', { name: /Tablet/ }), 'dispense unit chip Tablet');
          await audit(dr, '11b-order-drug');
          const chipSizes = await page.locator('fieldset button[aria-pressed]').evaluateAll((els) => els.map((e) => e.getBoundingClientRect()).map((r) => `${Math.round(r.width)}x${Math.round(r.height)}`));
          const smallChips = chipSizes.filter((x) => Number(x.split('x')[1]) < 47.5 || Number(x.split('x')[0]) < 47.5);
          row.notes.push(`chips on the form: ${chipSizes.length}, under 48 px: ${smallChips.length ? smallChips.join(', ') : 'none'}`);
          const review = page.getByRole('button', { name: /^Review 2 orders/ });
          await expect(review).toBeVisible();
          await dr.tap(review, 'Review 2 orders (docked)', true);
          await expect(page.getByRole('heading', { level: 1, name: 'Review and sign' })).toBeVisible();
          row.notes.push(`review: ${(await page.locator('main').innerText()).replace(/\s+/g, ' ').slice(0, 400)}`);
          await audit(dr, '11c-review-2-orders');
          const before = dr.app.writes.length;
          await dr.timed('Sign -> signed', () => dr.tap(page.getByRole('button', { name: /^Sign (2 orders|order)/ }), 'Sign 2 orders', true), page.getByText(/^(\d+ orders|Order) signed\.$/).first());
          row.notes.push(`writes on Sign: ${dr.app.writes.slice(before).map((w) => `${w.method} ${w.url.replace(/[0-9a-f-]{36}/g, ':id')}`).join(', ')}`);
          const o = (await (await api.get(`${REST}/order?patient=${patient}&status=ACTIVE&v=custom:(display)`)).json()).results.map((x: { display: string }) => x.display);
          expect(o.some((d: string) => /white blood/i.test(d)), 'WBC order active').toBeTruthy();
          expect(o.some((d: string) => /paracetamol/i.test(d)), 'paracetamol order active').toBeTruthy();
          await audit(dr, '11d-orders-signed');
        });

        // BUG-0077 (b): Results' Pending shows the signed order before the result (also primes the results cache, the
        // case that went stale in run 1). Not a journey step: budget null, taps not counted in the total.
        await step(rows, dr, '11p', 'check: Results Pending before the result', null, async (row) => {
          const { page } = dr;
          await dr.timed('Results tab', () => dr.tap(dr.patientNav().getByRole('link', { name: 'Results' }), 'Results tab'), page.getByRole('heading', { level: 1, name: 'Lab results' }));
          const pending = page.getByRole('list', { name: 'Pending' });
          const ok = await pending.getByText(WBC).first().isVisible({ timeout: 10_000 }).catch(() => false);
          row.notes.push(`Pending: ${ok ? '' : 'NOT '}showing ${WBC}; section: ${(await page.locator('main').innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 200)}`);
          await shot(dr, '11p-results-pending');
          expect.soft(ok, 'Pending lists the signed WBC order before the result').toBeTruthy();
          await audit(dr, '11p-results-pending');
          await dr.tap(dr.patientNav().getByRole('link', { name: 'Orders' }), 'Orders tab (back)');
          await expect(page.getByRole('button', { name: 'New order' })).toBeVisible();
        });

        // ---- lab tech ----
        const lt = await open('labtech', 'persona-labtech', '00d');
        await tolerate(() => step(rows, lt, '12', 'lab result (labtech)', 4, async (row) => {
          const { page } = lt;
          if (!/\/lab$/.test(page.url())) {
            await lt.timed(
              'menu -> Laboratory',
              async () => {
                const nav = lt.mainNav().getByRole('link', { name: 'Laboratory' });
                if (await nav.isVisible().catch(() => false)) await lt.tap(nav, 'Laboratory tab');
                else {
                  await lt.tap(page.getByRole('button', { name: 'Menu' }).first(), 'Menu');
                  await lt.tap(page.getByRole('navigation', { name: 'Menu' }).getByRole('link', { name: /^Laboratory/ }), 'Laboratory (menu)');
                }
              },
              page.getByRole('heading', { level: 1, name: 'Laboratory' }),
            );
          } else row.notes.push('labtech lands on Laboratory after sign-in');
          const req = page.getByRole('button', { name: `Open ${WBC} for ${name}` }).first();
          await expect(req).toBeVisible({ timeout: 30_000 });
          await audit(lt, '12a-lab-worklist');
          await lt.tap(req, 'open request', true);
          const sheet = page.getByRole('dialog', { name: WBC });
          await expect(sheet).toBeVisible();
          await audit(lt, '12b-lab-request-sheet');
          await lt.tap(sheet.getByRole('button', { name: 'Enter results' }), 'Enter results');
          const rs = page.getByRole('dialog', { name: `Results: ${WBC}` });
          await expect(rs).toBeVisible();
          await lt.type(rs.getByLabel(WBC, { exact: true }), '12.5', 'WBC value');
          await expect(rs.getByRole('button', { name: `High. Show ${WBC} trend` })).toBeVisible();
          await audit(lt, '12c-lab-results-sheet');
          await lt.timed('Save results', () => lt.tap(rs.getByRole('button', { name: 'Save results' }), 'Save results', true), page.getByText('Results saved.', { exact: true }));
          await audit(lt, '12d-lab-saved');
        }), async () => {
          console.log('FV admin fallback: lab result refused, journey continues (13 is expected to fail)');
        });

        // ---- physician again ----
        await tolerate(() => step(rows, dr, '13', 'result in chart', 1, async (row) => {
          const { page } = dr;
          const flag = page.getByRole('button', { name: new RegExp(`^High\\. Show ${WBC} trend$`) }).first();
          // sample the screen every 100 ms from the tap until the row shows (or 10 s): did it ever say "No lab results"?
          const seen = new Set<string>();
          let sampling = true;
          const sampler = (async () => {
            while (sampling) {
              const t = await page.locator('main').innerText().catch(() => '');
              if (/No lab results recorded/.test(t)) seen.add('empty line "No lab results recorded"');
              if (/Checking for new results/.test(t)) seen.add('"Checking for new results…"');
              if (await page.locator('[data-testid="skeleton-list"]').count().catch(() => 0)) seen.add('skeleton');
              await page.waitForTimeout(100);
            }
          })();
          const t0 = Date.now();
          await dr.timed('Results tab', () => dr.tap(dr.patientNav().getByRole('link', { name: 'Results' }), 'Results tab', true), page.getByRole('heading', { level: 1, name: 'Lab results' }));
          const ok = await flag.isVisible({ timeout: 10_000 }).catch(() => false);
          await flag.waitFor({ timeout: 10_000 }).catch(() => undefined);
          const ms = Date.now() - t0;
          sampling = false;
          await sampler;
          row.notes.push(`result row ${ok || (await flag.isVisible().catch(() => false)) ? `shown ${ms} ms after the tap` : 'not shown in 10 s'}, no reload; seen on the way: ${[...seen].join(', ') || 'nothing else'}`);
          expect.soft([...seen].filter((x) => x.startsWith('empty')), 'never shows "No lab results recorded" while refreshing').toEqual([]);
          if (!ok) {
            const txt = (await page.locator('main').innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 300);
            row.notes.push(`result not shown without a reload; screen said: ${txt}`);
            await shot(dr, '13-results-before-reload');
            expect.soft(ok, 'new result visible on Results without a reload').toBeTruthy();
            await page.reload();
            await dr.app.settle();
          }
          await expect(flag).toBeVisible();
          await expect(page.getByText('12.5').first()).toBeVisible();
          await audit(dr, '13a-results');
          await dr.app.goto(at('/summary'));
          const latest = await page.getByRole('region', { name: 'Latest labs' }).innerText();
          row.notes.push(`summary Latest labs: ${latest.replace(/\s+/g, ' ').slice(0, 100)}`);
          expect.soft(latest, 'summary Latest labs shows the WBC result').toMatch(/12\.5/);
        }), async () => {
          await dr.app.goto(at('/summary'));
          await expect(dr.page.getByRole('heading', { name, level: 2 })).toBeVisible({ timeout: 30_000 });
        });
        await step(rows, dr, '14', 'patient paper (visit summary + prescription)', 3, async (row) => {
          const { page } = dr;
          row.notes.push(`dock: ${(await dr.dockLabels()).join(' | ')}`);
          await dr.tap(dr.dock().getByRole('button', { name: 'Finish visit' }), 'Finish visit (dock)', true);
          const fin = page.getByRole('dialog', { name: 'Finish visit' });
          await expect(fin).toBeVisible();
          const checklist = await fin.getByRole('list', { name: 'Before you finish' }).innerText();
          row.notes.push(`checklist: ${checklist.replace(/\s+/g, ' ')}`);
          await audit(dr, '14a-finish-sheet');
          await dr.tap(fin.getByRole('button', { name: 'Print visit summary' }), 'Print visit summary', true);
          const vs = page.getByRole('dialog', { name: /Visit summary/ }).last();
          await expect(vs).toBeVisible();
          await expect(vs.getByText(/Paracetamol/).first()).toBeVisible({ timeout: 15_000 });
          await expect(vs.getByText(/Penicillin/).first()).toBeVisible();
          row.notes.push(`paper shows: medicine yes, allergy yes, WBC result ${await vs.getByText(/White blood|WBC/).first().isVisible().catch(() => false)}`);
          await audit(dr, '14b-visit-summary-sheet');
          const p0 = await page.evaluate(() => (window as unknown as { __prints: number }).__prints);
          await dr.tap(vs.getByRole('button', { name: 'Print or save PDF' }), 'Print or save PDF', true);
          await page.waitForTimeout(1500);
          const frames = page.frames().length;
          const p1 = await page.evaluate(() => (window as unknown as { __prints: number }).__prints);
          row.notes.push(`print requested (top-window print calls ${p1 - p0}, frames ${frames})`);
        });
        await step(rows, dr, '15', 'finish visit', 2, async (row) => {
          const { page } = dr;
          // close the paper (back to the finish sheet or the summary)
          const vs = page.getByRole('dialog', { name: /Visit summary/ });
          if (await vs.isVisible().catch(() => false)) await dr.tap(vs.getByRole('button', { name: /^(Close|Done|Back)/ }).first(), 'Close visit summary');
          let fin = page.getByRole('dialog', { name: 'Finish visit' });
          if (!(await fin.isVisible().catch(() => false))) {
            await dr.tap(dr.dock().getByRole('button', { name: 'Finish visit' }), 'Finish visit (dock)', true);
            fin = page.getByRole('dialog', { name: 'Finish visit' });
          }
          await expect(fin).toBeVisible();
          await dr.timed('Finish visit -> ended', () => dr.tap(fin.getByRole('button', { name: 'Finish visit' }), 'Finish visit (sheet)', true), page.getByRole('button', { name: 'Start visit', exact: true }).first());
          const v = (await (await api.get(`${REST}/visit?patient=${patient}&includeInactive=false&v=custom:(uuid)`)).json()).results;
          expect(v.length, 'no active visit after Finish').toBe(0);
          const q = (await (await api.get(`${REST}/queue-entry?isEnded=false&patient=${patient}&v=custom:(uuid)`)).json()).results ?? [];
          expect.soft(q.length, 'out of the queue after Finish').toBe(0);
          await audit(dr, '15a-summary-finished');
        });

        // ---- cashier ----
        const ca = await open('cashier', 'persona-cashier', '00e');
        await step(rows, ca, '16', 'checkout', 4, async (row) => {
          const { page } = ca;
          await ca.timed('Patients tab', () => ca.tap(ca.mainNav().getByRole('link', { name: 'Patients' }), 'Patients tab'), page.getByRole('searchbox', { name: 'Search name or ID' }));
          await ca.type(page.getByRole('searchbox', { name: 'Search name or ID' }), family, 'search');
          await ca.timed('result -> summary', () => ca.tap(page.getByRole('button', { name: new RegExp(`^${name}`) }).first(), 'search result row'), page.getByRole('heading', { name, level: 2 }));
          row.notes.push(`dock: ${(await ca.dockLabels()).join(' | ')}`);
          const dockCheckout = ca.dock().getByRole('button', { name: 'Checkout', exact: true });
          if (await dockCheckout.isVisible().catch(() => false)) {
            await ca.timed('Checkout (dock)', () => ca.tap(dockCheckout, 'Checkout (dock)', true), page.getByRole('heading', { name: 'Bill items' }));
          } else {
            row.notes.push('no Checkout in the dock: menu path');
            await ca.tap(page.getByRole('button', { name: 'Menu' }).first(), 'Menu');
            await ca.timed('Bill and checkout', () => ca.tap(page.getByRole('navigation', { name: 'Menu' }).getByRole('link', { name: /^Bill and checkout/ }), 'Bill and checkout', true), page.getByRole('heading', { name: 'Bill items' }));
          }
          await audit(ca, '16a-checkout');
          // BUG-0081: exactly the 5 knowledgebase payment modes, one Cash
          const modesSec = page.locator('#amrs-modes');
          await expect(modesSec.locator('li').first()).toBeVisible({ timeout: 15_000 });
          const modes = (await modesSec.locator('li').allInnerTexts()).map((x) => x.trim());
          row.notes.push(`payment modes: ${modes.join(', ')}`);
          expect.soft(modes, 'BUG-0081: payment modes = the knowledgebase list').toEqual(['Cash', 'Card', 'UPI', 'Insurance', 'Bitcoin']);
          await modesSec.scrollIntoViewIfNeeded();
          await shot(ca, '16b-payment-modes');
          const nothing = await page.getByText('Nothing to bill yet.', { exact: false }).isVisible().catch(() => false);
          const handoff = page.getByRole('button', { name: 'Take payment in Billing' });
          row.notes.push(`bill: ${nothing ? 'nothing to bill (no charge capture from the visit: W-18 awaiting approval)' : 'bill items shown'}`);
          await ca.box(handoff).then((b) => row.notes.push(`"Take payment in Billing" at ${Math.round(((b.y + b.h / 2) / ca.H) * 100)}% of the screen`));
          row.desktop = 'payment: "Take payment in Billing" hands off to the O3 Billing app (desktop layout, Full system); phone payment W-17 awaiting approval';
          expect.soft(nothing, 'a finished visit with a lab and a medicine has bill items to check out').toBeFalsy();
          row.failed.push('checkout cannot be completed on the phone (hand-off to desktop Billing)');
        });
      } finally {
        for (const n of PLAN) {
          if (!rows.some((r) => r.n === n.slice(0, 2))) {
            const r: Row = { run: RUN, cfg: cfgName(cfg), n: n.slice(0, 2), step: n.slice(3), persona: '-', budget: null, taps: 0, tapLog: [], thumb: 'n/a', targets: 'yes', smallTapped: [], screenSmall: [], axe: [], a11y: 'yes', tti: [], ttiMax: null, desktop: null, result: 'not reached', failed: [], notes: [], shots: [] };
            rows.push(r);
            log(r);
          }
        }
        if (patient) {
          const done = await voidPatient(api, patient);
          console.log(`FV ${cfgName(cfg)} cleanup ${name}: ${done.join(', ')}`);
        }
        for (const ph of phones) await ph.ctx.close().catch(() => undefined);
        fs.writeFileSync(path.join(OUT, `full-visit-${cfgName(cfg)}.json`), JSON.stringify({ run: RUN, cfg: cfgName(cfg), patient: name, rows }, null, 2));
        for (const r of rows) {
          console.log(`FV ${cfgName(cfg)} | ${r.n} ${r.step} | ${r.persona} | taps ${r.taps}/${r.budget ?? '-'} | thumb ${r.thumb} | 48px ${r.targets} | axe ${r.a11y} | tti ${r.ttiMax ?? '-'} | ${r.result}${r.failed.length ? ' | ' + r.failed.join(' / ') : ''}`);
        }
      }
    });
  }
});

// ======================================================================================================================
// Re-verify (run 2): BUG-0082, BUG-0079 (dock at 200 %, allergy sheet), BUG-0078 (chips at 360 / 200 % / dark).
// Fresh REST-made "Ezra Zzfv<base36>7" patients, voided afterwards. No order is signed here (the form is left).
// ======================================================================================================================
const IDGEN_SOURCE = '8549f706-7e85-4c1d-9424-217d50a2988b';
const OPENMRS_ID = '05a29f94-c0ed-11e2-94be-8c13b969e334';
const FACILITY_VISIT = '7b0f5697-27e3-40c4-8bae-f4049abfb4ed';
const RV = path.join(ARTIFACTS, process.env.FV_OUT ?? 'ut-journey2', 'reverify.jsonl');
const rv = (o: Record<string, unknown>) => {
  fs.mkdirSync(path.dirname(RV), { recursive: true });
  fs.appendFileSync(RV, JSON.stringify({ run: RUN, ...o }) + '\n');
  console.log(`RV ${JSON.stringify(o)}`);
};

async function restPatient(api: APIRequestContext, withVisit: boolean) {
  const family = `${PREFIX}${Date.now().toString(36)}7`;
  const name = `Ezra ${family}`;
  assertSynthetic({ name });
  const oid = (await (await api.post(`${REST}/idgen/identifiersource/${IDGEN_SOURCE}/identifier`, { data: {} })).json()).identifier;
  const pr = await api.post(`${REST}/patient`, {
    data: {
      person: { names: [{ givenName: 'Ezra', familyName: family }], gender: 'M', birthdate: '1984-03-02' },
      identifiers: [{ identifier: oid, identifierType: OPENMRS_ID, location: LOCATION, preferred: true }],
    },
  });
  expect(pr.ok(), `patient ${pr.status()}`).toBeTruthy();
  const uuid = (await pr.json()).uuid as string;
  if (withVisit) {
    const v = await api.post(`${REST}/visit`, { data: { patient: uuid, visitType: FACILITY_VISIT, location: LOCATION, startDatetime: new Date(Date.now() - 60_000).toISOString().replace('Z', '+0000') } });
    expect(v.ok(), `visit ${v.status()}`).toBeTruthy();
  }
  return { uuid, name, family };
}

async function sizeText(ph: Phone, how: 'double' | 'browser') {
  if (how === 'double') {
    // the audit's method (humanizer-t38a): every computed font size x2 (the app sizes text in px)
    await ph.page.evaluate(() => {
      const els = [...document.querySelectorAll<HTMLElement>('body *')];
      const sizes = els.map((e) => parseFloat(getComputedStyle(e).fontSize));
      els.forEach((e, i) => e.style.setProperty('font-size', `${sizes[i] * 2}px`, 'important'));
    });
  } else {
    // the browser's default text size 200 % (32 px): rem and media queries in rem follow it (Android WebView text zoom)
    const cdp = await ph.ctx.newCDPSession(ph.page);
    await cdp.send('Page.setFontSizes', { fontSizes: { standard: 32, fixed: 26 } });
  }
  await ph.page.waitForTimeout(900);
}

async function dockGeometry(ph: Phone) {
  return ph.page.evaluate(() => {
    const g = document.querySelector('[role="group"][aria-label="Visit actions"]');
    if (!g) return null;
    const bs = [...g.querySelectorAll('button')].map((b) => {
      const r = b.getBoundingClientRect();
      return { text: (b.textContent ?? '').trim(), x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height), clipped: b.scrollWidth > b.clientWidth + 1 || b.scrollHeight > b.clientHeight + 1 };
    });
    const dock = (g.closest('[class*="dock"]') ?? g).getBoundingClientRect();
    const rowsY = new Set(bs.map((b) => b.y));
    return { buttons: bs, rows: rowsY.size, stacked: rowsY.size === bs.length && bs.length > 1, primaryLast: bs.length ? bs[bs.length - 1].y >= Math.max(...bs.map((b) => b.y)) : true, dockTop: Math.round(dock.top), dockH: Math.round(dock.height), vh: window.innerHeight, sideways: document.documentElement.scrollWidth > window.innerWidth + 1 };
  });
}

/** Scroll to the end; is the last content row clear of the dock / tab bar? */
async function lastRowClear(ph: Phone) {
  await ph.page.evaluate(() => {
    window.scrollTo(0, document.documentElement.scrollHeight);
    document.querySelectorAll('main, [data-amrs-shell-root] *').forEach((e) => {
      const el = e as HTMLElement;
      if (el.scrollHeight > el.clientHeight + 4 && /(auto|scroll)/.test(getComputedStyle(el).overflowY)) el.scrollTop = el.scrollHeight;
    });
  });
  await ph.page.waitForTimeout(900);
  return ph.page.evaluate(() => {
    const kids = [...document.querySelectorAll('main section, main li, main p, main h2, main h3')].filter((e) => {
      const r = e.getBoundingClientRect();
      return r.height > 0 && !e.closest('[role="group"][aria-label="Visit actions"]');
    });
    const last = Math.max(...kids.map((e) => e.getBoundingClientRect().bottom));
    const g = document.querySelector('[role="group"][aria-label="Visit actions"]');
    const covers = [g?.parentElement, document.querySelector('nav[aria-label="Patient navigation"]')].filter(Boolean).map((e) => (e as Element).getBoundingClientRect().top);
    const cover = Math.min(...covers);
    return { last: Math.round(last), cover: Math.round(cover), clear: last <= cover + 1 };
  });
}

test.describe('VERIFY16 copy of TASK-0050 re-verify BUG-0077..0082 (not run in VERIFY16) @v16journey-extra', () => {
  test.beforeAll(() => {
    try {
      personaPassword();
    } catch {
      test.skip(true, 'persona users not seeded: make seed-personas');
    }
  });

  test('BUG-0082 two phones: nurse saves vitals, doctor sees them in Vitals history without a reload', async ({ browser, api }, info) => {
    test.skip(info.project.name !== 'phone-390x844-light', 'runs once');
    test.setTimeout(6 * 60_000);
    const cfg: Cfg = { w: 390, h: 844, theme: 'light' };
    const pt = await restPatient(api, true);
    const phones: Array<Phone> = [];
    try {
      const dr = await newPhone(browser, cfg, 'physician');
      const nu = await newPhone(browser, cfg, 'nurse');
      phones.push(dr, nu);
      await apiSignIn(dr.ctx, 'physician');
      await apiSignIn(nu.ctx, 'nurse');
      const hist = `/patient/${pt.uuid}/vitals/history`;
      await dr.app.goto(hist);
      await expect(dr.page.getByRole('heading', { level: 1, name: 'Vitals history' })).toBeVisible();
      await expect(dr.page.getByText('No vitals recorded for this patient yet.')).toBeVisible({ timeout: 20_000 });
      const record = async (sys: string, dia: string, hr: string) => {
        await nu.app.goto(`/patient/${pt.uuid}/vitals`);
        await expect(nu.page.getByRole('button', { name: 'Save vitals' })).toBeVisible({ timeout: 30_000 });
        await nu.page.getByLabel('Systolic, mmHg').fill(sys);
        await nu.page.getByLabel('Diastolic, mmHg').fill(dia);
        await nu.page.getByLabel('Pulse, bpm').fill(hr);
        await nu.page.getByLabel('Temperature, °C').fill('36.9');
        await nu.page.getByLabel('Respiratory rate, /min').fill('16');
        await nu.page.getByLabel('SpO₂, %').fill('98');
        await nu.page.getByLabel('Weight, kg').fill('71');
        await nu.page.getByLabel('Height, cm').fill('174');
        await nu.page.getByRole('button', { name: 'Save vitals' }).click();
        const confirm = nu.page.getByRole('button', { name: /^(Save anyway|Value is correct|Yes, save)/ });
        if (await confirm.first().isVisible({ timeout: 1500 }).catch(() => false)) await confirm.first().click();
        // in a queue: "Vitals saved" screen; not in a queue: back to the summary with the new tiles
        await expect(nu.page.getByRole('heading', { level: 1, name: 'Vitals saved' }).or(nu.page.getByRole('region', { name: 'Latest vitals' }).getByText(`${sys}/${dia}`)).first()).toBeVisible({ timeout: 20_000 });
      };
      const watchFor = async (text: string, ms: number) => {
        const seen = new Set<string>();
        const t0 = Date.now();
        while (Date.now() - t0 < ms) {
          const t = await dr.page.locator('main').innerText().catch(() => '');
          if (/No vitals recorded for this patient yet/.test(t)) seen.add('empty line');
          if (/Checking for new readings/.test(t)) seen.add('checking');
          if (t.includes(text)) return { ok: true, ms: Date.now() - t0, seen: [...seen] };
          await dr.page.waitForTimeout(100);
        }
        return { ok: false, ms, seen: [...seen] };
      };
      // A: nurse saves, doctor goes back to the summary and opens Vitals history again (in-app, no reload)
      await record('131', '84', '77');
      await dr.page.getByRole('link', { name: 'Back to summary' }).or(dr.page.getByRole('button', { name: 'Back to summary' })).first().click();
      await expect(dr.page.getByRole('heading', { name: pt.name, level: 2 })).toBeVisible({ timeout: 20_000 });
      const menu = await dr.app.openMenu();
      await menu.getByRole('link', { name: /^Vitals history/ }).click();
      const a = await watchFor('131/84', 15_000);
      await shot(dr, 'bug0082-a-reopen');
      rv({ bug: 'BUG-0082', check: 'A reopen via summary -> menu -> Vitals history', ...a });
      expect.soft(a.ok, 'BUG-0082 A: new reading on top after reopening, no reload').toBeTruthy();
      expect.soft(a.seen.includes('empty line'), 'BUG-0082 A: never "No vitals recorded" while refreshing').toBeFalsy();
      // B: doctor stays on Vitals history; nurse saves again; after > 10 s the doctor "switches back" (focus)
      await record('142', '91', '88');
      await dr.page.waitForTimeout(11_000);
      const still = (await dr.page.locator('main').innerText()).includes('142/91');
      const other = await dr.ctx.newPage();
      await other.bringToFront();
      await dr.page.waitForTimeout(500);
      await dr.page.bringToFront();
      await dr.page.evaluate(() => {
        document.dispatchEvent(new Event('visibilitychange'));
        window.dispatchEvent(new Event('focus'));
      });
      const b = await watchFor('142/91', 15_000);
      await other.close();
      await shot(dr, 'bug0082-b-focus');
      rv({ bug: 'BUG-0082', check: 'B focus after 11 s on the open screen', shownBeforeFocus: still, ...b });
      expect.soft(b.ok, 'BUG-0082 B: new reading after focus (>10 s), no reload').toBeTruthy();
      expect.soft(still, 'BUG-0082 B: (info) not shown before the focus event').toBeFalsy();
    } finally {
      for (const ph of phones) await ph.ctx.close().catch(() => undefined);
      console.log(`RV cleanup ${pt.name}: ${(await voidPatient(api, pt.uuid)).join(', ')}`);
    }
  });

  test('step 08 returning physician: the Queue screen reopens on the queue used last (same phone, app relaunch)', async ({ browser }, info) => {
    test.skip(info.project.name !== 'phone-390x844-light', 'runs once');
    const cfg: Cfg = { w: 390, h: 844, theme: 'light' };
    const a = await newPhone(browser, cfg, 'physician');
    await apiSignIn(a.ctx, 'physician');
    await a.app.goto('/today');
    await a.mainNav().getByRole('link', { name: 'Queue', exact: true }).click();
    await expect(a.page.getByRole('heading', { level: 1, name: 'Queue' })).toBeVisible();
    const chip = (ph: Phone) => ph.page.getByRole('group', { name: 'Queue' }).getByRole('button', { name: /^Outpatient Consultation/ });
    const first = await chip(a).getAttribute('aria-pressed');
    await chip(a).click();
    await expect(chip(a)).toHaveAttribute('aria-pressed', 'true');
    const state = await a.ctx.storageState();
    await a.ctx.close();
    // the same phone relaunched: same local storage, new session (sign-in)
    const ctx = await browser.newContext({ viewport: { width: cfg.w, height: cfg.h }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, storageState: { cookies: [], origins: state.origins }, serviceWorkers: 'block' });
    const b = new Phone(ctx, await ctx.newPage(), cfg, 'physician');
    await apiSignIn(ctx, 'physician');
    await b.app.goto('/today');
    await b.mainNav().getByRole('link', { name: 'Queue', exact: true }).click();
    await expect(b.page.getByRole('heading', { level: 1, name: 'Queue' })).toBeVisible();
    const again = await chip(b).getAttribute('aria-pressed');
    rv({ bug: 'step-08', check: 'last queue remembered per user on the device', freshDevice: first, afterRelaunch: again });
    expect(again, 'returning physician lands on Outpatient Consultation (Queue -> Call in = 2 taps)').toBe('true');
    await ctx.close();
  });

  const VCFGS: Array<Cfg> = [
    { w: 360, h: 800, theme: 'light' },
    { w: 390, h: 844, theme: 'light' },
    { w: 430, h: 932, theme: 'light' },
    { w: 390, h: 844, theme: 'dark' },
  ];
  for (const cfg of VCFGS) {
    test(`BUG-0079 / BUG-0078 dock, allergy sheet, chips, 200 % text ${cfgName(cfg)}`, async ({ browser, api }, info) => {
      test.skip(info.project.name !== 'phone-390x844-light', 'makes its own phone contexts');
      test.setTimeout(8 * 60_000);
      const pt = await restPatient(api, true);
      const out: Record<string, unknown> = { cfg: cfgName(cfg) };
      const axeBad: Array<string> = [];
      const ax = async (ph: Phone, where: string) => {
        const r = await new AxeBuilder({ page: ph.page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
        for (const v of r.violations.filter((x) => x.impact === 'serious' || x.impact === 'critical')) axeBad.push(`${where}: ${v.id} x${v.nodes.length} ${v.nodes.map((n) => n.target.join(' ')).slice(0, 2).join(' | ')}`);
      };
      let ph: Phone | null = null;
      const fresh = async () => {
        if (ph) await ph.ctx.close().catch(() => undefined);
        ph = await newPhone(browser, cfg, 'physician');
        await apiSignIn(ph.ctx, 'physician');
        return ph;
      };
      try {
        // --- 100 %: dock + allergy sheet
        let p = await fresh();
        await p.app.goto(`/patient/${pt.uuid}/summary`);
        await expect(p.dock()).toBeVisible({ timeout: 30_000 });
        await p.page.waitForTimeout(600);
        out.dock100 = await dockGeometry(p);
        await ax(p, 'summary+dock 100%');
        await shot(p, `rv-dock-100`);
        await p.dock().getByRole('button', { name: 'Record allergies' }).click();
        const dlg = p.page.getByRole('dialog', { name: 'Add allergy' });
        await expect(dlg).toBeVisible();
        await p.page.waitForTimeout(500);
        const save = dlg.getByRole('button', { name: 'Save', exact: true });
        const sb = await save.boundingBox();
        const db = await dlg.boundingBox();
        out.allergySheet = { sheetTop: db && Math.round(db.y), sheetH: db && Math.round(db.height), saveCy: sb && Math.round(((sb.y + sb.height / 2) / cfg.h) * 100), saveH: sb && Math.round(sb.height), saveOnScreen: !!sb && sb.y + sb.height <= cfg.h };
        await dlg.getByRole('searchbox', { name: 'Search allergens' }).fill('peni');
        await dlg.getByRole('radio', { name: /^Penicillins/ }).first().click();
        const sev = dlg.getByRole('radio', { name: 'Moderate' });
        await sev.scrollIntoViewIfNeeded();
        const sb2 = await save.boundingBox();
        out.allergySheet = { ...(out.allergySheet as object), saveOnScreenAfterSeverityScroll: !!sb2 && sb2.y + sb2.height <= cfg.h && sb2.y >= 0 };
        await ax(p, 'allergy sheet (full)');
        await shot(p, `rv-allergy-sheet`);
        // --- 200 % (audit method and browser text size), summary with dock: stacking + last row
        for (const how of ['double', 'browser'] as const) {
          p = await fresh();
          await p.app.goto(`/patient/${pt.uuid}/summary`);
          await expect(p.dock()).toBeVisible({ timeout: 30_000 });
          await p.page.waitForTimeout(600);
          await sizeText(p, how);
          const g = await dockGeometry(p);
          const end = await lastRowClear(p);
          out[`dock200_${how}`] = { ...g, end };
          await ax(p, `summary+dock 200% ${how}`);
          await shot(p, `rv-dock-200-${how}`);
          expect.soft(end.clear, `200 % (${how}): last row clear of the dock`).toBeTruthy();
          expect.soft(g?.sideways, `200 % (${how}): no sideways scroll`).toBeFalsy();
          expect.soft((g?.buttons ?? []).filter((b) => b.h < 47.5 || b.w < 47.5), `200 % (${how}): dock buttons >= 48`).toEqual([]);
          expect.soft((g?.buttons ?? []).filter((b) => b.clipped), `200 % (${how}): dock labels not clipped`).toEqual([]);
        }
        // --- order form chips (100 % and 200 %), no order signed
        for (const how of ['100', 'double', 'browser'] as const) {
          p = await fresh();
          await p.app.goto(`/patient/${pt.uuid}/orders`);
          await p.page.getByRole('button', { name: 'New order' }).click();
          await p.page.getByRole('radio', { name: 'Meds' }).click();
          await p.page.getByRole('searchbox', { name: 'Search medicines' }).fill('Paracetamol 500');
          await p.page.getByRole('radio', { name: DRUG, exact: true }).click();
          await expect(p.page.getByRole('group', { name: 'How often', exact: true })).toBeVisible({ timeout: 20_000 });
          if (how !== '100') await sizeText(p, how);
          await p.page.getByRole('group', { name: 'How often', exact: true }).getByRole('button', { name: /Thrice daily/ }).click();
          const chips = await p.page.locator('fieldset').evaluateAll((fs) =>
            fs.flatMap((f) =>
              [...f.querySelectorAll('button[aria-pressed], span:has(> select)')].map((b) => {
                const r = b.getBoundingClientRect();
                return { group: (f.querySelector('legend')?.textContent ?? '').trim(), text: (b.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 30), w: Math.round(r.width), h: Math.round(r.height), clipped: (b as HTMLElement).scrollWidth > (b as HTMLElement).clientWidth + 1, offRight: r.right > window.innerWidth + 0.5, pressed: b.getAttribute('aria-pressed') };
              }),
            ),
          );
          const sideways = await p.page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
          const pressed = chips.filter((c) => c.pressed === 'true').map((c) => `${c.group}: ${c.text}`);
          const small = chips.filter((c) => c.w < 47.5 || c.h < 47.5);
          const clipped = chips.filter((c) => c.clipped || c.offRight);
          out[`chips_${how}`] = { n: chips.length, pressed, small, clipped, sideways };
          await ax(p, `order form chips ${how}`);
          await p.page.getByRole('group', { name: 'How often', exact: true }).scrollIntoViewIfNeeded();
          await shot(p, `rv-chips-${how}`);
          expect.soft(small, `chips ${how}: >= 48 px`).toEqual([]);
          expect.soft(clipped, `chips ${how}: not clipped / off screen`).toEqual([]);
          expect.soft(sideways, `chips ${how}: no sideways scroll`).toBeFalsy();
          expect.soft(pressed.some((x) => /Thrice daily/.test(x)), `chips ${how}: Thrice daily shows as chosen`).toBeTruthy();
          expect(p.app.writes.filter((w) => /\/order|\/encounter/.test(w.url)), 'no order written').toEqual([]);
        }
        out.axe = axeBad;
        expect.soft(axeBad, 'axe serious/critical').toEqual([]);
      } finally {
        rv({ bug: 'BUG-0079/0078', ...out });
        if (ph) await (ph as Phone).ctx.close().catch(() => undefined);
        console.log(`RV cleanup ${pt.name}: ${(await voidPatient(api, pt.uuid)).join(', ')}`);
      }
    });
  }
});
