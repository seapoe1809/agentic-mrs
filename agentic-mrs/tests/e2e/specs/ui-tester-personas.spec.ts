/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * TASK-0017 (ui-tester, 2026-12-16): per-persona WRITE journeys + permission checks on the live phone app.
 * Clinician slices were done earlier (clinician-day, clinician-charting, full-visit). This spec covers the other seeded
 * personas (tests/e2e/personas/personas.json, existing O3 roles only):
 *   front desk  : sign in -> register -> start visit -> add to queue -> book appointment (Today) -> check in (Today)
 *   nurse       : sign in -> Queue -> call in -> vitals -> hand-over (SBAR) note
 *   therapist   : sign in -> find -> clinician note
 *   lab tech    : sign in (lab-only mode) -> worklist -> enter a CRITICAL result -> "who was told" record (ADR 0010)
 *   pharmacist  : sign in (dispensing-only mode) -> open the prescription -> dispense (server decides)
 *   cashier     : sign in -> find -> Bill and checkout -> hand-off to desktop Billing (BUG-0080: recorded, not failed)
 *   clinic admin: sign in -> Queue -> take the patient out of the queue (Done)
 *   permissions : deep links per persona (limited modes, no-access control), visible out-of-role write buttons.
 * One fresh synthetic patient per config ("Ivo Zzpr<base36>7"); lab/drug orders placed by admin REST as setup (the
 * prescriber's part is covered by full-visit). Everything is voided at the end and verified by a search.
 *
 * Measured per step: taps (typing not counted), thumb zone (primary action centre in the lower 60 %), tapped
 * target >= 48 px, axe WCAG 2.2 AA serious/critical = 0, and every write preceded by an explicit human tap
 * (CLAUDE.md rule 3: a write with no tap since the last navigation = "unprompted").
 *
 * Run: npx playwright test specs/ui-tester-personas.spec.ts --project=phone-390x844-light --output artifacts/ut-personas
 * Results (outside --output, which Playwright wipes): tests/e2e/artifacts/ut-personas-results/personas.jsonl, personas-<cfg>.json, screens/<cfg>/.
 */
import * as fs from 'fs';
import * as path from 'path';
import { App, ARTIFACTS, AxeBuilder, FHIR, LOCATION, REST, SPA, expect, personaPassword, test, type APIRequestContext, type Browser, type BrowserContext, type Locator, type Page } from '../fixtures';
import { assertSynthetic } from '../data';

const OUT = path.join(ARTIFACTS, process.env.UTP_OUT ?? 'ut-personas-results');
const LOG = path.join(OUT, 'personas.jsonl');
const RUN = process.env.UTP_RUN ?? new Date().toISOString().slice(0, 19);
const MIN = 48;
const THUMB_TOP = 0.4;
const PREFIX = process.env.UTP_PREFIX ?? 'Zzpr'; // parallel lanes: own prefix (TASK-0057 re-run: Zzps)
const IDGEN_SOURCE = '8549f706-7e85-4c1d-9424-217d50a2988b';
const ORDER_ET = '39da3525-afe4-45ff-8977-c53b7b359158';
const CLINICIAN_ROLE = '240b26f9-dd88-4172-823d-4a8bfeb7841f';
const OUTPATIENT = '6f0c9a92-6f24-11e3-af88-005056821db0';
const WBC_CONCEPT = '678AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const ALBENDAZOLE = { drug: '37302e59-9824-4ec3-a8f7-6b491a5ee183', concept: '70439AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' };
const CIEL = (n: number) => `${n}${'A'.repeat(36 - String(n).length)}`;
const CN_GROUP = 'c7e1a046-0000-4000-8000-000000000020';
const WBC = 'White blood cells';
const DRUG = 'Albendazole Co 400mg';

interface Cfg {
  w: number;
  h: number;
  theme: 'light' | 'dark';
}
const ALL: Array<Cfg> = [
  { w: 360, h: 800, theme: 'dark' },
  { w: 390, h: 844, theme: 'light' },
];
const cfgName = (c: Cfg) => `${c.w}x${c.h}-${c.theme}`;
const WANT = (process.env.UTP_CONFIGS ?? '').split(',').filter(Boolean);
const CONFIGS = WANT.length ? ALL.filter((c) => WANT.includes(cfgName(c))) : ALL;

interface TapRec {
  what: string;
  primary: boolean;
  cy: number;
  inZone: boolean;
  belowFold: boolean;
  size: string;
  small: boolean;
}
interface WriteRec {
  method: string;
  url: string;
  afterTap: string | null;
  msSinceTap: number | null;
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
  writes: Array<WriteRec>;
  unprompted: Array<string>;
  result: 'pass' | 'fail' | 'not reached' | 'recorded';
  failed: Array<string>;
  notes: Array<string>;
  shots: Array<string>;
}

function log(row: Row) {
  fs.mkdirSync(OUT, { recursive: true });
  fs.appendFileSync(LOG, JSON.stringify(row) + '\n');
}

class Phone {
  app: App;
  typing = false;
  row: Row | null = null;
  lastTap: { what: string; at: number } | null = null;
  constructor(
    public ctx: BrowserContext,
    public page: Page,
    public cfg: Cfg,
    public persona: string,
  ) {
    this.app = new App(page);
    page.on('request', (r) => {
      const m = r.method();
      if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(m)) return;
      const u = r.url();
      if (!u.includes('/ws/')) return;
      if (/\/appointments\/search|\/ws\/rest\/v1\/session(\?|$)|\/conceptreferences(\?|$)/.test(u)) return;
      const rec: WriteRec = {
        method: m,
        url: u.replace(/^https?:\/\/[^/]+\/openmrs/, '').replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ':id').replace(/\?.*$/, ''),
        afterTap: this.lastTap?.what ?? null,
        msSinceTap: this.lastTap ? Date.now() - this.lastTap.at : null,
      };
      if (this.row) {
        this.row.writes.push(rec);
        if (!this.lastTap) this.row.unprompted.push(`${rec.method} ${rec.url} (no tap since navigation)`);
      }
    });
  }

  get H() {
    return this.cfg.h;
  }

  async goto(p: string) {
    this.lastTap = null; // navigation by URL: any write before the next tap is unprompted
    await this.app.goto(p);
  }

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

  async tap(l: Locator, what: string, primary = false) {
    await expect(l, `${what} visible`).toBeVisible();
    if (await l.evaluate((el) => Boolean(el.closest('[data-testid="action-dock"]'))).catch(() => false)) {
      await this.page.waitForFunction(() => !document.querySelector('[data-testid="action-dock"][data-settling]'), null, { timeout: 5_000 }).catch(() => undefined);
    }
    await this.record(l, what, primary, 1);
    this.typing = false;
    this.lastTap = { what, at: Date.now() };
    await l.click();
  }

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

  mainNav() {
    return this.page.getByRole('navigation', { name: 'Main navigation' });
  }
  patientNav() {
    return this.page.getByRole('navigation', { name: 'Patient navigation' });
  }
  dock() {
    return this.page.getByRole('group', { name: 'Visit actions' });
  }
  async dockLabels() {
    return (await this.dock().getByRole('button').allInnerTexts().catch(() => [])).map((x) => x.replace(/\s+/g, ' ').trim());
  }
  async menu() {
    await this.tap(this.page.getByRole('button', { name: 'Menu' }).first(), 'Menu');
    const m = this.page.getByRole('navigation', { name: 'Menu' });
    await expect(m).toBeVisible();
    return m;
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
  }, cfg.theme);
  const page = await ctx.newPage();
  return new Phone(ctx, page, cfg, persona);
}

async function axe(ph: Phone, screen: string) {
  const r = await new AxeBuilder({ page: ph.page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  const bad = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  for (const v of bad) ph.row?.axe.push(`${screen}: ${v.id} (${v.impact}) x${v.nodes.length} ${v.nodes.map((n) => n.target.join(' ')).slice(0, 2).join(' | ')}`);
}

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
      if (r0.bottom < 0 || r0.top > window.innerHeight) return;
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

async function audit(ph: Phone, screen: string) {
  await ph.page.waitForTimeout(300);
  await axe(ph, screen);
  await scanTargets(ph, screen);
  await shot(ph, screen.replace(/\W+/g, '-'));
}

/** One measured step. Never throws (the next persona still runs); returns false when the step stopped. */
async function step(rows: Array<Row>, ph: Phone, n: string, name: string, budget: number | null, body: (row: Row) => Promise<void>, opts: { recordOnly?: boolean } = {}): Promise<boolean> {
  const row: Row = {
    run: RUN, cfg: cfgName(ph.cfg), n, step: name, persona: ph.persona, budget, taps: 0, tapLog: [], thumb: 'n/a', targets: 'yes', smallTapped: [], screenSmall: [], axe: [], a11y: 'yes',
    writes: [], unprompted: [], result: 'fail', failed: [], notes: [], shots: [],
  };
  rows.push(row);
  ph.row = row;
  ph.typing = false;
  let ok = true;
  try {
    await body(row);
  } catch (e) {
    ok = false;
    row.failed.push(`stopped: ${(e as Error).message.split('\n')[0].replace(/\x1b\[[0-9;]*m/g, '').slice(0, 300)}`);
    await shot(ph, `${n}-failure`).catch(() => undefined);
  } finally {
    const prim = row.tapLog.filter((t) => t.primary);
    row.thumb = prim.length ? (prim.every((t) => t.inZone) ? 'yes' : 'no') : 'n/a';
    if (row.thumb === 'no') row.failed.push(`primary action outside thumb zone: ${prim.filter((t) => !t.inZone).map((t) => `${t.what} @${Math.round(t.cy * 100)}%${t.belowFold ? ' (below fold)' : ''}`).join('; ')}`);
    const scrolled = row.tapLog.filter((t) => t.belowFold).map((t) => t.what);
    if (scrolled.length) row.notes.push(`needed a scroll to reach: ${scrolled.join('; ')}`);
    row.targets = row.smallTapped.length ? 'no' : 'yes';
    if (row.smallTapped.length) row.failed.push(`tapped target < 48 px: ${row.smallTapped.join('; ')}`);
    row.a11y = row.axe.length ? 'no' : 'yes';
    if (row.axe.length) row.failed.push(`axe serious/critical: ${row.axe.length}`);
    if (row.budget !== null && row.taps > row.budget) row.failed.push(`taps ${row.taps} > budget ${row.budget}`);
    if (row.unprompted.length) row.failed.push(`write without a human tap: ${row.unprompted.join('; ')}`);
    row.result = row.failed.length ? 'fail' : opts.recordOnly ? 'recorded' : 'pass';
    log(row);
    ph.row = null;
  }
  return ok;
}

async function uiSignIn(rows: Array<Row>, ph: Phone, user: string, n: string) {
  return step(rows, ph, n, `sign in (${ph.persona})`, 4, async (row) => {
    const { page } = ph;
    await page.goto(`${SPA}/login`);
    await expect(page.getByLabel('Username')).toBeVisible({ timeout: 45_000 });
    await ph.type(page.getByLabel('Username'), user, 'Username', false);
    await ph.type(page.getByLabel('Password', { exact: true }), personaPassword(), 'Password');
    const where = page.getByRole('heading', { level: 1, name: 'Where are you working?' });
    const landed = page.getByRole('navigation', { name: 'Main navigation' });
    const noAccess = page.getByRole('heading', { level: 1, name: "You don't have access to this app" });
    await ph.tap(page.getByRole('button', { name: 'Sign in' }), 'Sign in', true);
    await expect(where.or(landed).or(noAccess).first()).toBeVisible({ timeout: 45_000 });
    if (await where.isVisible().catch(() => false)) {
      await landed.waitFor({ timeout: 2500 }).catch(() => undefined);
    }
    if (await where.isVisible().catch(() => false)) {
      row.notes.push('location asked');
      await ph.tap(page.getByRole('button', { name: 'Outpatient Clinic', exact: true }), 'Outpatient Clinic');
      await expect(landed.or(noAccess).first()).toBeVisible({ timeout: 45_000 });
    }
    await ph.app.settle().catch(() => undefined);
    const tabs = (await landed.getByRole('link').allInnerTexts().catch(() => [])).concat(await landed.getByRole('button').allInnerTexts().catch(() => []));
    row.notes.push(`landing ${new URL(page.url()).pathname.replace('/openmrs/spa/agenticmrs', '')}; bottom bar: ${tabs.map((t) => t.replace(/\s+/g, ' ').trim()).join(' | ')}`);
    await audit(ph, `${n}-landing-${ph.persona}`);
  });
}

// ---------------- admin REST setup + cleanup (synthetic prefix only) ----------------
async function j(api: APIRequestContext, u: string) {
  const r = await api.get(u);
  const t = await r.text();
  try {
    return JSON.parse(t);
  } catch {
    return {};
  }
}

async function voidPatient(api: APIRequestContext, uuid: string): Promise<Array<string>> {
  const done: Array<string> = [];
  const p = await j(api, `${REST}/patient/${uuid}?v=custom:(person:(display))`);
  if (!/\d/.test(p?.person?.display ?? '') || !(p.person.display as string).includes(PREFIX)) return [`refused: ${p?.person?.display} is not a ${PREFIX} test patient`];
  for (const e of (await j(api, `${REST}/queue-entry?isEnded=false&patient=${uuid}&v=custom:(uuid)`)).results ?? []) {
    done.push(`end queue ${(await api.post(`${REST}/queue-entry/${e.uuid}`, { data: { endedAt: new Date().toISOString() } })).status()}`);
  }
  const appts = await (await api.post(`${REST}/appointments/search`, { data: { patientUuid: uuid, startDate: new Date(Date.now() - 86400_000).toISOString() } })).json().catch(() => []);
  for (const a of Array.isArray(appts) ? appts : []) {
    if (a.status !== 'Cancelled') done.push(`cancel appt ${(await api.post(`${REST}/appointments/${a.uuid}/status-change`, { data: { toStatus: 'Cancelled', onDate: new Date().toISOString() } })).status()}`);
  }
  for (const a of (await j(api, `${REST}/patient/${uuid}/allergy?v=custom:(uuid)`)).results ?? []) {
    done.push(`void allergy ${(await api.delete(`${REST}/patient/${uuid}/allergy/${a.uuid}`)).status()}`);
  }
  for (const o of (await j(api, `${REST}/order?patient=${uuid}&v=custom:(uuid,voided)`)).results ?? []) {
    const md = await j(api, `${FHIR}/MedicationDispense?prescription=${o.uuid}`);
    for (const x of md.entry ?? []) done.push(`delete dispense ${(await api.delete(`${FHIR}/MedicationDispense/${x.resource.id}`)).status()}`);
    if (!o.voided) done.push(`void order ${(await api.delete(`${REST}/order/${o.uuid}`)).status()}`);
  }
  const visits = (await j(api, `${REST}/visit?patient=${uuid}&includeInactive=true&v=custom:(uuid,stopDatetime,encounters:(uuid))`)).results ?? [];
  for (const v of visits) {
    for (const e of v.encounters ?? []) done.push(`void encounter ${(await api.delete(`${REST}/encounter/${e.uuid}`)).status()}`);
    if (!v.stopDatetime) done.push(`end visit ${(await api.post(`${REST}/visit/${v.uuid}`, { data: { stopDatetime: new Date().toISOString().replace('Z', '+0000') } })).status()}`);
    done.push(`void visit ${(await api.delete(`${REST}/visit/${v.uuid}`)).status()}`);
  }
  // encounters outside a visit (none expected)
  for (const e of (await j(api, `${REST}/encounter?patient=${uuid}&v=custom:(uuid)`)).results ?? []) done.push(`void encounter ${(await api.delete(`${REST}/encounter/${e.uuid}`)).status()}`);
  done.push(`void patient ${(await api.delete(`${REST}/patient/${uuid}`)).status()}`);
  return done;
}

async function adminProvider(api: APIRequestContext) {
  const s = await j(api, `${REST}/session?v=custom:(user:(uuid))`);
  return (await j(api, `${REST}/provider?user=${s.user.uuid}&v=custom:(uuid)`)).results[0].uuid as string;
}

/** Setup only (the prescriber's part is covered by full-visit): a STAT WBC test order + an Albendazole drug order. */
async function placeOrders(api: APIRequestContext, patient: string) {
  const visit = (await j(api, `${REST}/visit?patient=${patient}&includeInactive=false&v=custom:(uuid)`)).results?.[0]?.uuid;
  const provider = await adminProvider(api);
  const freq = (await j(api, `${REST}/orderfrequency?v=custom:(uuid,display)`)).results.find((f: { display: string }) => f.display === 'Once daily').uuid;
  const r = await api.post(`${REST}/encounter`, {
    data: {
      patient, encounterType: ORDER_ET, location: LOCATION, visit,
      encounterProviders: [{ provider, encounterRole: CLINICIAN_ROLE }],
      orders: [
        { type: 'testorder', patient, concept: WBC_CONCEPT, careSetting: OUTPATIENT, orderer: provider, urgency: 'STAT' },
        {
          type: 'drugorder', patient, careSetting: OUTPATIENT, orderer: provider, ...ALBENDAZOLE,
          dosingType: 'org.openmrs.SimpleDosingInstructions', dose: 1, doseUnits: CIEL(161553), route: CIEL(160240), frequency: freq,
          duration: 3, durationUnits: CIEL(1072), quantity: 3, quantityUnits: CIEL(1513), numRefills: 0, asNeeded: false, dosingInstructions: 'Synthetic persona e2e order',
        },
      ],
    },
  });
  expect(r.ok(), `order encounter ${r.status()} ${(await r.text()).slice(0, 200)}`).toBeTruthy();
  return (await r.json()).uuid as string;
}

// ---------------- permissions: deep links ----------------
interface DeepLink {
  path: string;
  /** what the matrix / config expects: 'redirect:/lab', 'no-access', 'screen' (full mode: screen opens) */
  expect: string;
}
async function deepLinks(ph: Phone, row: Row, links: Array<DeepLink>, patient: string) {
  for (const l of links) {
    const p = l.path.replace(':p', patient);
    await ph.goto(p);
    await ph.page.waitForTimeout(1200);
    const url = new URL(ph.page.url()).pathname.replace('/openmrs/spa/agenticmrs', '') + new URL(ph.page.url()).search;
    const h1 = (await ph.page.getByRole('heading', { level: 1 }).first().innerText({ timeout: 5000 }).catch(() => '')).trim();
    const assistant = await ph.page.getByRole('button', { name: 'Assistant' }).count();
    let got = `${url} "${h1}"`;
    let ok = true;
    if (l.expect.startsWith('redirect:')) {
      const want = l.expect.slice(9);
      ok = url.startsWith(want);
    } else if (l.expect === 'no-access') {
      ok = h1 === "You don't have access to this app";
    } else if (l.expect === 'screen') {
      ok = url.startsWith(p.split('?')[0]);
    }
    if (assistant) got += ` (Assistant button x${assistant})`;
    row.notes.push(`deep link ${l.path} -> ${got} [expect ${l.expect}: ${ok ? 'ok' : 'MISMATCH'}]`);
    if (!ok) row.failed.push(`deep link ${l.path}: expected ${l.expect}, got ${got}`);
  }
}

/** Out-of-role WRITE buttons visible to this persona on a screen (informational; BUG-0012 owner deferral: default 1). */
async function visibleWrites(ph: Phone, names: Array<RegExp | string>) {
  const seen: Array<string> = [];
  for (const n of names) {
    const c = await ph.page.getByRole('button', { name: n }).count();
    if (c) seen.push(String(n));
  }
  return seen;
}

// ================================================================================================================
test.describe('TASK-0017 per-persona write journeys @personas-write', () => {
  test.beforeAll(() => {
    try {
      personaPassword();
    } catch {
      test.skip(true, 'persona users not seeded: make seed-personas');
    }
  });

  test('cleanup leftovers of earlier runs (Zzpr patients only)', async ({ api }, info) => {
    test.skip(info.project.name !== 'phone-390x844-light', 'runs once');
    const r = await j(api, `${REST}/patient?q=${PREFIX}&v=custom:(uuid,person:(display))&limit=50`);
    for (const p of r.results ?? []) {
      if (!(p.person.display as string).includes(PREFIX)) continue;
      console.log(`UTP cleanup ${p.person.display}: ${(await voidPatient(api, p.uuid)).join(', ')}`);
    }
  });

  for (const cfg of CONFIGS) {
    test(`personas ${cfgName(cfg)}`, async ({ browser, api }, info) => {
      test.skip(info.project.name !== 'phone-390x844-light', 'the spec makes its own phone contexts; run with --project=phone-390x844-light');
      test.setTimeout(20 * 60_000);
      const rows: Array<Row> = [];
      const phones: Array<Phone> = [];
      const family = `${PREFIX}${Date.now().toString(36)}7`;
      const name = `Ivo ${family}`;
      assertSynthetic({ name });
      let patient = '';
      const open = async (persona: string, user: string, n: string) => {
        const ph = await newPhone(browser, cfg, persona);
        phones.push(ph);
        await uiSignIn(rows, ph, user, n);
        return ph;
      };
      const findPatient = async (ph: Phone) => {
        const { page } = ph;
        await ph.tap(ph.mainNav().getByRole('link', { name: 'Patients' }), 'Patients tab');
        await ph.type(page.getByRole('searchbox', { name: 'Search name or ID' }), family, 'search');
        const hit = page.getByRole('button', { name: new RegExp(`^${name}`) }).first();
        await expect(hit).toBeVisible({ timeout: 20_000 });
        await ph.tap(hit, 'search result row');
        await expect(page.getByRole('heading', { name, level: 2 })).toBeVisible({ timeout: 30_000 });
      };
      try {
        // ================= FRONT DESK =================
        const fd = await open('frontdesk', 'persona-frontdesk', 'FD0');
        await step(rows, fd, 'FD1', 'front desk: register (search first)', 7, async (row) => {
          const { page } = fd;
          await fd.tap(fd.mainNav().getByRole('link', { name: 'Patients' }), 'Patients tab');
          await fd.type(page.getByRole('searchbox', { name: 'Search name or ID' }), name, 'search');
          const reg = page.getByRole('button', { name: 'Register new patient' });
          await expect(reg).toBeVisible({ timeout: 20_000 });
          await fd.tap(reg, 'Register new patient', true);
          await expect(page.getByLabel('Family name')).toHaveValue(family);
          // double-submit / required: Register with sex missing writes nothing
          const w0 = fd.row!.writes.length;
          await page.getByRole('button', { name: 'Register patient' }).click(); // negative check, not part of the journey (not counted)
          await page.waitForTimeout(800);
          row.notes.push(`Register with sex/age missing: ${fd.row!.writes.length - w0} writes; message: ${(await page.getByText(/required|Choose|Enter/i).first().innerText().catch(() => 'none')).slice(0, 80)}`);
          expect.soft(fd.row!.writes.length - w0, 'missing required fields: nothing written').toBe(0);
          await fd.tap(page.getByRole('radio', { name: 'Male', exact: true }), 'Sex: Male');
          await fd.tap(page.getByRole('radio', { name: 'Estimated age' }), 'Estimated age');
          await fd.type(page.getByLabel('Years'), '38', 'Years');
          await audit(fd, 'FD1a-register-form');
          await fd.tap(page.getByRole('button', { name: 'Register patient' }), 'Register patient', true);
          await expect(page.getByRole('heading', { name, level: 2 })).toBeVisible({ timeout: 30_000 });
          patient = page.url().match(/patient\/([0-9a-f-]{36})\//)![1];
          row.notes.push(`patient ${patient}`);
          const posts = fd.row!.writes.filter((w) => /\/patient$/.test(w.url) && w.method === 'POST');
          expect.soft(posts.length, 'exactly one POST /patient').toBe(1);
          await audit(fd, 'FD1b-summary-new');
        });
        await step(rows, fd, 'FD2', 'front desk: start visit', 2, async (row) => {
          const { page } = fd;
          row.notes.push(`dock: ${(await fd.dockLabels()).join(' | ')}`);
          await fd.tap(fd.dock().getByRole('button', { name: 'Start visit', exact: true }), 'Start visit (dock)', true);
          const dlg = page.getByRole('dialog', { name: 'Start a visit?' });
          await expect(dlg).toBeVisible();
          expect.soft(fd.row!.writes.length, 'opening the sheet writes nothing').toBe(0);
          await audit(fd, 'FD2a-start-visit-sheet');
          await fd.tap(dlg.getByRole('button', { name: 'Start visit' }), 'Start visit (sheet)', true);
          await expect(page.getByRole('button', { name: 'Finish visit' }).first()).toBeVisible({ timeout: 20_000 });
          const v = (await j(api, `${REST}/visit?patient=${patient}&includeInactive=false&v=custom:(uuid)`)).results;
          expect(v.length, 'one active visit').toBe(1);
        });
        await step(rows, fd, 'FD3', 'front desk: add to queue', 2, async () => {
          const { page } = fd;
          await fd.tap(fd.dock().getByRole('button', { name: 'Add to queue', exact: true }), 'Add to queue (dock)', true);
          const dlg = page.getByRole('dialog', { name: 'Add to queue' });
          await expect(dlg).toBeVisible();
          await audit(fd, 'FD3a-queue-sheet');
          await fd.tap(dlg.getByRole('button', { name: 'Add to queue' }), 'Add to queue (sheet)', true);
          await expect(page.getByText(/Waiting · /).first()).toBeVisible({ timeout: 20_000 });
          const q = (await j(api, `${REST}/queue-entry?isEnded=false&patient=${patient}&v=custom:(uuid,queue:(display))`)).results ?? [];
          expect(q.length, 'one queue entry').toBe(1);
        });
        let bookedToday = false;
        await step(rows, fd, 'FD4', 'front desk: book appointment', null, async (row) => {
          const { page } = fd;
          const m = await fd.menu();
          await fd.tap(m.getByRole('link', { name: /^Appointments/ }), 'Appointments (menu)');
          await expect(page.getByRole('heading', { level: 1, name: 'Appointments' })).toBeVisible();
          await fd.tap(page.getByRole('button', { name: 'Book appointment' }), 'Book appointment', true);
          const sheet = page.getByRole('dialog').filter({ hasText: 'Book appointment' });
          await expect(sheet).toBeVisible();
          const services = sheet.getByRole('radiogroup', { name: 'Service' });
          if (!(await services.getByRole('radio', { checked: true }).count())) await fd.tap(services.getByRole('radio').first(), 'Service');
          const todayBtn = sheet.getByRole('button', { name: 'Today' });
          const hh = new Date().getHours();
          if (hh < 16 && (await todayBtn.isVisible().catch(() => false)) && (await todayBtn.isEnabled().catch(() => false))) {
            await fd.tap(todayBtn, 'Today');
            const t = `${String(Math.min(hh + 2, 17)).padStart(2, '0')}:00`;
            await fd.type(sheet.getByLabel('Time'), t, 'Time');
            bookedToday = true;
          } else {
            await fd.tap(sheet.getByRole('button', { name: 'Tomorrow' }), 'Tomorrow');
            await fd.type(sheet.getByLabel('Time'), '10:30', 'Time');
          }
          await audit(fd, 'FD4a-book-sheet');
          expect.soft(fd.row!.writes.filter((w) => /\/appointment$/.test(w.url)).length, 'nothing written before Book').toBe(0);
          await fd.tap(sheet.getByRole('button', { name: 'Book', exact: true }), 'Book', true);
          await expect(page.getByText('Appointment booked.')).toBeVisible({ timeout: 20_000 });
          row.notes.push(`booked ${bookedToday ? 'today' : 'tomorrow'}; writes ${fd.row!.writes.map((w) => `${w.method} ${w.url}`).join(', ')}`);
        });
        await step(rows, fd, 'FD5', 'front desk: check in (appointments dock)', 1, async (row) => {
          if (!bookedToday) {
            row.notes.push('not run: booked for tomorrow (after clinic hours)');
            return;
          }
          const { page } = fd;
          // Today offers the same check-in for the arriving patient (not counted: a look only)
          const todayBtn = await (async () => {
            const p2 = await fd.ctx.newPage();
            await p2.goto(`${SPA}/today`);
            const b = p2.getByRole('button', { name: `Check in ${name}` });
            const v = await b.isVisible({ timeout: 20_000 }).catch(() => false);
            await p2.close();
            return v;
          })();
          row.notes.push(`Today lists "Check in ${name}": ${todayBtn}`);
          // BUG-0096 (fixed, verified live 2026-12-16 VERIFY13): Check in is the docked primary of the patient's
          // Appointments screen (thumb zone), no longer the button on the upcoming card
          const btn = page.getByTestId('dock-check-in');
          await expect(btn).toBeVisible({ timeout: 15_000 });
          await audit(fd, 'FD5a-appointment-checkin');
          await fd.tap(btn, 'Check in (dock)', true);
          await expect(page.getByText(/checked in/i).first()).toBeVisible({ timeout: 20_000 });
          row.notes.push(`writes: ${fd.row!.writes.map((w) => `${w.method} ${w.url}`).join(', ')}`);
          await audit(fd, 'FD5b-checked-in');
        });
        await step(rows, fd, 'FD6', 'front desk: permissions', null, async (row) => {
          await deepLinks(fd, row, [
            { path: '/patient/:p/orders/new', expect: 'screen' },
            { path: '/patient/:p/vitals', expect: 'screen' },
            { path: '/lab', expect: 'screen' },
            { path: '/dispensing', expect: 'screen' },
          ], patient);
          await fd.goto(`/patient/${patient}/orders/new`);
          const w = await visibleWrites(fd, ['Add another', /^Review/, /^Sign/]);
          await fd.goto(`/patient/${patient}/vitals`);
          const w2 = await visibleWrites(fd, ['Save vitals']);
          await fd.goto(`/patient/${patient}/summary`);
          const w3 = await visibleWrites(fd, ['Record allergies', 'Add medicine', 'Add diagnoses']);
          row.notes.push(`out-of-role write controls visible to front desk (proposal matrix = 0; owner keeps default 1, BUG-0012 deferred): orders ${w.join(',') || 'none'}; vitals ${w2.join(',') || 'none'}; summary ${w3.join(',') || 'none'}`);
          await shot(fd, 'FD6-frontdesk-orders-deeplink');
        }, { recordOnly: true });

        // TASK-0057 re-run: when the front desk is blocked upstream (start visit / queue refused), env UTP_ADMIN_FALLBACK=1
        // lets admin REST make the visit + Outpatient Triage entry, so the later personas' journeys are still measured
        // on their own. Recorded as a row; the front desk rows keep their failure.
        if (process.env.UTP_ADMIN_FALLBACK === '1' && patient) {
          await step(rows, fd, 'FDX', 'admin fallback: visit + queue entry (front desk blocked)', null, async (row) => {
            let visit = (await j(api, `${REST}/visit?patient=${patient}&includeInactive=false&v=custom:(uuid)`)).results?.[0]?.uuid as string | undefined;
            if (!visit) {
              const v = await api.post(`${REST}/visit`, { data: { patient, visitType: '7b0f5697-27e3-40c4-8bae-f4049abfb4ed', location: LOCATION, startDatetime: new Date(Date.now() - 60_000).toISOString().replace('Z', '+0000') } });
              visit = (await v.json()).uuid;
              row.notes.push(`admin made the visit (${v.status()})`);
            }
            const q = (await j(api, `${REST}/queue-entry?isEnded=false&patient=${patient}&v=custom:(uuid)`)).results ?? [];
            if (!q.length) {
              const r = await api.post(`${REST}/visit-queue-entry`, {
                data: { visit: { uuid: visit }, queueEntry: { status: { uuid: '51ae5e4d-b72b-4912-bf31-a17efb690aeb' }, priority: { uuid: 'f4620bfa-3625-4883-bd3f-84c2cce14470' }, queue: { uuid: 'd692a223-e140-11ee-bad2-0242ac120002' }, patient: { uuid: patient }, startedAt: new Date().toISOString() } },
              });
              row.notes.push(`admin made the queue entry (${r.status()})`);
            }
          }, { recordOnly: true });
        }

        // ================= NURSE =================
        const nu = await open('nurse', 'persona-nurse', 'NU0');
        await step(rows, nu, 'NU1', 'nurse: queue -> call in', 2, async () => {
          const { page } = nu;
          await nu.tap(nu.mainNav().getByRole('link', { name: 'Queue', exact: true }), 'Queue tab');
          await expect(page.getByRole('heading', { level: 1, name: 'Queue' })).toBeVisible();
          const call = page.getByRole('button', { name: `Call in ${name}` });
          if (!(await call.isVisible({ timeout: 8000 }).catch(() => false))) {
            const triage = page.getByRole('group', { name: 'Queue' }).getByRole('button', { name: /^Outpatient Triage/ });
            if ((await triage.getAttribute('aria-pressed')) !== 'true') await nu.tap(triage, 'Outpatient Triage chip');
          }
          await expect(call).toBeVisible({ timeout: 20_000 });
          await audit(nu, 'NU1a-queue');
          await nu.tap(call, 'Call in (list row)');
          await expect(page.getByRole('heading', { name, level: 2 })).toBeVisible({ timeout: 30_000 });
        });
        await step(rows, nu, 'NU2', 'nurse: vitals', 2, async () => {
          const { page } = nu;
          await nu.tap(nu.patientNav().getByRole('link', { name: 'Vitals' }), 'Vitals tab');
          await expect(page.getByRole('button', { name: 'Save vitals' })).toBeVisible();
          await nu.type(page.getByLabel('Systolic, mmHg'), '124', 'Systolic');
          await nu.type(page.getByLabel('Diastolic, mmHg'), '80', 'Diastolic');
          await nu.type(page.getByLabel('Pulse, bpm'), '72', 'Pulse');
          await nu.type(page.getByLabel('Temperature, °C'), '36.7', 'Temperature');
          await nu.type(page.getByLabel('Respiratory rate, /min'), '16', 'RR');
          await nu.type(page.getByLabel('SpO₂, %'), '98', 'SpO2');
          await audit(nu, 'NU2a-vitals');
          expect.soft(nu.row!.writes.length, 'typing writes nothing').toBe(0);
          await nu.tap(page.getByRole('button', { name: 'Save vitals' }), 'Save vitals', true);
          await expect(page.getByRole('heading', { level: 1, name: 'Vitals saved' })).toBeVisible({ timeout: 20_000 });
          await audit(nu, 'NU2b-vitals-saved');
        });
        await step(rows, nu, 'NU3', 'nurse: MAR / medicine given', null, async (row) => {
          row.notes.push('no MAR / "medicine given" action exists in the phone app (grep of src: no administration screen); not testable');
        }, { recordOnly: true });
        await step(rows, nu, 'NU4', 'nurse: hand-over (SBAR) note', null, async (row) => {
          const { page } = nu;
          if (!(await nu.patientNav().isVisible().catch(() => false))) await nu.tap(page.getByRole('button', { name: /^Back/ }).first(), 'Back (from Vitals saved)');
          await nu.tap(nu.patientNav().getByRole('link', { name: 'Notes' }), 'Notes tab');
          await expect(page.getByRole('heading', { level: 1, name: 'Visit notes' })).toBeVisible();
          await nu.tap(page.getByRole('button', { name: 'Write note', exact: true }).last(), 'Write note', true);
          const ho = page.getByRole('radio', { name: 'Hand-over' });
          await expect(ho).toBeVisible();
          await nu.tap(ho, 'Hand-over kind');
          await nu.type(page.getByLabel('Situation', { exact: true }), 'Synthetic: stable after triage, waiting for doctor.', 'Situation');
          await nu.type(page.getByLabel('Background', { exact: true }), 'Synthetic: walk-in, no known history.', 'Background');
          await nu.type(page.getByLabel('Assessment', { exact: true }), 'Synthetic: vitals normal.', 'Assessment');
          await nu.type(page.getByLabel('Recommendation', { exact: true }), 'Synthetic: doctor review today.', 'Recommendation');
          await audit(nu, 'NU4a-handover');
          expect.soft(nu.row!.writes.length, 'nothing written before Save').toBe(0);
          await nu.tap(page.getByRole('button', { name: /^Save( note| hand-over)?$/ }).last(), 'Save note', true);
          await expect(page.getByText(/saved\./i).first()).toBeVisible({ timeout: 20_000 });
          row.notes.push(`writes: ${nu.row!.writes.map((w) => `${w.method} ${w.url}`).join(', ')}`);
          await audit(nu, 'NU4b-handover-saved');
        });
        await step(rows, nu, 'NU5', 'nurse: permissions', null, async (row) => {
          await nu.goto(`/patient/${patient}/orders/new`);
          const w = await visibleWrites(nu, ['Add another', /^Review/]);
          await nu.goto(`/patient/${patient}/summary`);
          const w3 = await visibleWrites(nu, ['Add medicine', 'Add diagnoses']);
          row.notes.push(`prescriber-only controls visible to nurse (proposal matrix = 0; BUG-0012 deferred): orders ${w.join(',') || 'none'}; summary ${w3.join(',') || 'none'}`);
        }, { recordOnly: true });

        // ================= THERAPIST =================
        const th = await open('therapist', 'persona-therapist', 'TH0');
        await step(rows, th, 'TH1', 'therapist: find + clinician note', null, async (row) => {
          const { page } = th;
          await findPatient(th);
          await th.tap(th.patientNav().getByRole('link', { name: 'Notes' }), 'Notes tab');
          await expect(page.getByRole('heading', { level: 1, name: 'Visit notes' })).toBeVisible();
          await th.tap(page.getByRole('button', { name: 'Write note', exact: true }).last(), 'Write note', true);
          await th.type(page.getByLabel('Subjective', { exact: true }), 'Synthetic: shoulder stiffness 2 weeks.', 'Subjective');
          await th.type(page.getByLabel('Plan', { exact: true }), 'Synthetic: range-of-motion exercises, review 1 week.', 'Plan');
          await audit(th, 'TH1a-note');
          await th.tap(page.getByRole('button', { name: 'Save note' }), 'Save note', true);
          await expect(page.getByText('Note saved.')).toBeVisible({ timeout: 20_000 });
          row.notes.push(`writes: ${th.row!.writes.map((w) => `${w.method} ${w.url}`).join(', ')}`);
        });
        await step(rows, th, 'TH2', 'therapist: permissions', null, async (row) => {
          await th.goto(`/patient/${patient}/orders/new`);
          const w = await visibleWrites(th, ['Add another', /^Review/]);
          await th.goto('/register');
          const reg = await visibleWrites(th, ['Register patient']);
          row.notes.push(`therapist sees: orders ${w.join(',') || 'none'}; register ${reg.join(',') || 'none'} (proposal matrix: no orders, no register; BUG-0012 deferred)`);
        }, { recordOnly: true });

        // ================= LAB TECH (orders placed as setup) =================
        await placeOrders(api, patient);
        const lt = await open('labtech', 'persona-labtech', 'LT0');
        await step(rows, lt, 'LT1', 'lab: critical result + who was told (ADR 0010)', 6, async (row) => {
          const { page } = lt;
          if (!/\/lab$/.test(page.url())) await lt.goto('/lab');
          else row.notes.push('lands on Laboratory after sign-in (limited mode)');
          await expect(page.getByRole('heading', { level: 1, name: 'Laboratory' })).toBeVisible();
          const req = page.getByRole('button', { name: `Open ${WBC} for ${name}` }).first();
          await expect(req).toBeVisible({ timeout: 30_000 });
          await audit(lt, 'LT1a-worklist');
          await lt.tap(req, 'open request (list row)');
          const sheet = page.getByRole('dialog', { name: WBC });
          await expect(sheet).toBeVisible();
          await lt.tap(sheet.getByRole('button', { name: 'Enter results' }), 'Enter results');
          const rs = page.getByRole('dialog', { name: `Results: ${WBC}` });
          await expect(rs).toBeVisible();
          await lt.type(rs.getByLabel(WBC, { exact: true }), '35', 'WBC value');
          await expect(rs.getByRole('button', { name: /Critical high/ })).toBeVisible();
          await audit(lt, 'LT1b-results-critical');
          expect.soft(lt.row!.writes.length, 'nothing written before Save results').toBe(0);
          await lt.tap(rs.getByRole('button', { name: 'Save results' }), 'Save results', true);
          const crit = page.getByRole('dialog', { name: /Critical result/ });
          await expect(crit).toBeVisible({ timeout: 20_000 });
          const w1 = lt.row!.writes.length;
          await audit(lt, 'LT1c-critical-step');
          const rb = crit.getByRole('checkbox', { name: 'They read the value back to me' });
          await lt.tap(rb, 'read-back tick');
          expect.soft(lt.row!.writes.length - w1, 'ticking writes nothing').toBe(0);
          await lt.tap(crit.getByRole('button', { name: 'I told them', exact: true }), 'I told them', true);
          await expect(crit).toBeHidden({ timeout: 20_000 });
          await page.waitForTimeout(1500);
          const told = lt.row!.writes.slice(w1).map((w) => `${w.method} ${w.url}`);
          row.notes.push(`writes after Save results: ${lt.row!.writes.slice(0, w1).map((w) => `${w.method} ${w.url}`).join(', ')}; after I told them: ${told.join(', ')}`);
          expect(told, 'one POST /obs (ADR 0010 obs group)').toEqual(['POST /ws/rest/v1/obs']);
          const g = (await j(api, `${REST}/obs?patient=${patient}&concept=${CN_GROUP}&v=custom:(uuid,groupMembers:(display))`)).results ?? [];
          row.notes.push(`stored notification groups: ${g.length}; ${JSON.stringify(g[0]?.groupMembers?.map((x: { display: string }) => x.display) ?? []).slice(0, 200)}`);
          expect(g.length, 'one stored notification record').toBe(1);
          await audit(lt, 'LT1d-after-told');
        });
        await step(rows, lt, 'LT2', 'lab: permissions (lab-only mode)', null, async (row) => {
          await deepLinks(lt, row, [
            { path: '/today', expect: 'redirect:/lab' },
            { path: '/patient/:p/summary', expect: 'redirect:/lab' },
            { path: '/patient/:p/orders/new', expect: 'redirect:/lab' },
            { path: '/patient/:p/vitals', expect: 'redirect:/lab' },
            { path: '/register', expect: 'redirect:/lab' },
            { path: '/queue', expect: 'redirect:/lab' },
            { path: '/dispensing', expect: 'redirect:/lab' },
            { path: '/patient/:p/results', expect: 'screen' },
          ], patient);
          await lt.goto('/lab');
          const a = await lt.page.getByRole('button', { name: 'Assistant' }).count();
          row.notes.push(`Assistant in lab-only mode: ${a ? 'shown' : 'hidden'}`);
          if (a) row.failed.push('Assistant shown in limited mode (config: no Assistant)');
          await shot(lt, 'LT2-lab-only');
        });

        // ================= PHARMACIST =================
        const ph = await open('pharmacist', 'persona-pharmacist', 'PH0');
        await step(rows, ph, 'PH1', 'pharmacist: dispense (dispensing-only mode)', null, async (row) => {
          const { page } = ph;
          if (!/\/dispensing$/.test(page.url())) await ph.goto('/dispensing');
          await expect(page.getByRole('heading', { level: 1, name: 'Dispensing' })).toBeVisible();
          const denied = page.getByText("You don't have access to prescriptions.");
          const rowBtn = page.getByRole('button', { name: `Open ${DRUG} for ${name}` });
          await expect(denied.or(rowBtn).first()).toBeVisible({ timeout: 30_000 });
          await audit(ph, 'PH1a-dispensing');
          if (await denied.isVisible().catch(() => false)) {
            row.notes.push('server refuses: "You don\'t have access to prescriptions." (role Inventory Dispensing has no patient/order privileges; pharmacist scope DEFERRED, persona-matrix-proposal §4). No dispense possible on the phone.');
            row.result = 'recorded';
            return;
          }
          await ph.tap(rowBtn, 'open prescription', true);
          const sheet = page.getByRole('dialog', { name: DRUG });
          await ph.tap(sheet.getByRole('button', { name: 'Dispense', exact: true }), 'Dispense');
          await ph.tap(sheet.getByRole('button', { name: 'Dispense', exact: true }), 'Dispense (confirm)', true);
          await expect(page.getByText(/Dispensed\.|don't have access/).first()).toBeVisible({ timeout: 20_000 });
          row.notes.push(`result: ${(await page.getByText(/Dispensed\.|don't have access/).first().innerText()).slice(0, 100)}`);
        }, { recordOnly: true });
        await step(rows, ph, 'PH2', 'pharmacist: permissions (dispensing-only mode)', null, async (row) => {
          await deepLinks(ph, row, [
            { path: '/today', expect: 'redirect:/dispensing' },
            { path: '/patient/:p/summary', expect: 'redirect:/dispensing' },
            { path: '/lab', expect: 'redirect:/dispensing' },
            { path: '/register', expect: 'redirect:/dispensing' },
          ], patient);
        });

        // ================= CASHIER =================
        const ca = await open('cashier', 'persona-cashier', 'CA0');
        await step(rows, ca, 'CA1', 'cashier: open bill -> payment hand-off', 4, async (row) => {
          const { page } = ca;
          await findPatient(ca);
          const dockCheckout = ca.dock().getByRole('button', { name: 'Checkout', exact: true });
          row.notes.push(`dock: ${(await ca.dockLabels()).join(' | ')}`);
          if (await dockCheckout.isVisible().catch(() => false)) {
            await ca.tap(dockCheckout, 'Checkout (dock)', true);
          } else {
            const m = await ca.menu();
            await ca.tap(m.getByRole('link', { name: /^Bill and checkout/ }), 'Bill and checkout (menu)', true);
          }
          await expect(page.getByRole('heading', { name: 'Bill items' })).toBeVisible({ timeout: 30_000 });
          await page.waitForTimeout(1500);
          await audit(ca, 'CA1a-checkout');
          const nothing = await page.getByText('Nothing to bill yet.', { exact: false }).isVisible().catch(() => false);
          row.notes.push(`bill: ${nothing ? 'Nothing to bill yet (no charge capture: W-18)' : (await page.locator('main').innerText()).replace(/\s+/g, ' ').slice(0, 200)}`);
          const handoff = page.getByRole('button', { name: 'Take payment in Billing' });
          const hv = await handoff.isVisible().catch(() => false);
          row.notes.push(`"Take payment in Billing" ${hv ? 'shown (hands off to desktop O3 Billing; BUG-0080 / W-17, recorded not failed)' : 'not shown'}`);
          expect.soft(ca.row!.writes.length, 'opening the bill writes nothing').toBe(0);
        });

        // ================= CLINIC ADMIN =================
        const ad = await open('clinicadmin', 'persona-clinicadmin', 'AD0');
        await step(rows, ad, 'AD1', 'clinic admin: take patient out of queue (Done)', 3, async (row) => {
          const { page } = ad;
          await ad.tap(ad.mainNav().getByRole('link', { name: 'Queue', exact: true }), 'Queue tab');
          await expect(page.getByRole('heading', { level: 1, name: 'Queue' })).toBeVisible();
          const q = (await j(api, `${REST}/queue-entry?isEnded=false&patient=${patient}&v=custom:(uuid,queue:(display),status:(display))`)).results ?? [];
          row.notes.push(`queue entry now: ${q.map((x: { queue: { display: string }; status: { display: string } }) => `${x.queue.display} / ${x.status.display}`).join(', ')}`);
          const qname = q[0]?.queue?.display as string | undefined;
          if (qname) {
            const chip = page.getByRole('group', { name: 'Queue' }).getByRole('button', { name: new RegExp(`^${qname}`) });
            if ((await chip.getAttribute('aria-pressed').catch(() => 'true')) !== 'true') await ad.tap(chip, `${qname} chip`);
          }
          const rowEl = page.getByRole('listitem').filter({ hasText: name }).first();
          await expect(rowEl).toBeVisible({ timeout: 20_000 });
          await audit(ad, 'AD1a-queue');
          const done = rowEl.getByRole('button', { name: /^(Done|Remove|Out of queue)/ }).first();
          const doneAny = page.getByRole('button', { name: new RegExp(`^(Done|Remove from queue|Take out).*${name}`) }).first();
          const target = (await done.isVisible().catch(() => false)) ? done : doneAny;
          if (!(await target.isVisible().catch(() => false))) {
            const btns = await rowEl.getByRole('button').allInnerTexts();
            row.notes.push(`row buttons: ${btns.join(' | ')}`);
            // row opens a sheet with the actions
            await ad.tap(rowEl.getByRole('button').first(), 'queue row');
          }
          const fin = (await target.isVisible().catch(() => false)) ? target : page.getByRole('button', { name: /^(Done|Remove from queue|Out of queue)/ }).first();
          await ad.tap(fin, 'Done', true);
          const confirm = page.getByRole('dialog').getByRole('button', { name: /^(Done|Remove|Confirm|Yes)/ }).first();
          if (await confirm.isVisible({ timeout: 2500 }).catch(() => false)) await ad.tap(confirm, 'confirm Done', true);
          await page.waitForTimeout(2000);
          const left = (await j(api, `${REST}/queue-entry?isEnded=false&patient=${patient}&v=custom:(uuid)`)).results ?? [];
          row.notes.push(`writes: ${ad.row!.writes.map((w) => `${w.method} ${w.url} (after "${w.afterTap}")`).join(', ')}; open queue entries after: ${left.length}`);
          expect(left.length, 'out of the queue').toBe(0);
        });
        await step(rows, ad, 'AD2', 'clinic admin: permissions', null, async (row) => {
          await ad.goto(`/patient/${patient}/orders/new`);
          const w = await visibleWrites(ad, ['Add another', /^Review/]);
          row.notes.push(`admin role (Organizational: System Administrator) sees prescriber controls: ${w.join(',') || 'none'} (buttons.json persona "admin" = all 1 by owner choice; proposal matrix: admin does not sign, AC-5)`);
        }, { recordOnly: true });

        // ================= NO ACCESS (control) =================
        const na = await open('noaccess', 'persona-noaccess', 'NA0');
        await step(rows, na, 'NA1', 'no access: deep links', null, async (row) => {
          await deepLinks(na, row, [
            { path: '/today', expect: 'no-access' },
            { path: '/patient/:p/summary', expect: 'no-access' },
            { path: '/patient/:p/vitals', expect: 'no-access' },
            { path: '/register', expect: 'no-access' },
            { path: '/lab', expect: 'no-access' },
            { path: '/patient/:p/checkout', expect: 'no-access' },
          ], patient);
          expect(na.app.writes, 'no-access user writes nothing').toHaveLength(0);
          await audit(na, 'NA1-no-access');
        });
      } finally {
        if (patient) {
          const done = await voidPatient(api, patient);
          console.log(`UTP ${cfgName(cfg)} cleanup ${name}: ${done.join(', ')}`);
        }
        for (const p of phones) await p.ctx.close().catch(() => undefined);
        fs.mkdirSync(OUT, { recursive: true });
        fs.writeFileSync(path.join(OUT, `personas-${cfgName(cfg)}.json`), JSON.stringify({ run: RUN, cfg: cfgName(cfg), patient: name, rows }, null, 2));
        for (const r of rows) {
          console.log(`UTP ${cfgName(cfg)} | ${r.n} ${r.step} | taps ${r.taps}/${r.budget ?? '-'} | thumb ${r.thumb} | 48px ${r.targets} | axe ${r.a11y} | writes ${r.writes.length} | ${r.result}${r.failed.length ? ' | ' + r.failed.join(' / ') : ''}`);
          for (const n of r.notes) console.log(`UTP    note: ${n}`);
          for (const a of r.axe) console.log(`UTP    axe: ${a}`);
        }
      }
    });
  }

  test('cleanup check: no Zzpr patient left (search)', async ({ api }, info) => {
    test.skip(info.project.name !== 'phone-390x844-light', 'runs once');
    const r = await j(api, `${REST}/patient?q=${PREFIX}&v=custom:(uuid,person:(display))&limit=50`);
    const left = (r.results ?? []).map((p: { person: { display: string } }) => p.person.display);
    console.log(`UTP cleanup check: ${left.length} left ${left.join(', ')}`);
    expect(left).toEqual([]);
  });
});
