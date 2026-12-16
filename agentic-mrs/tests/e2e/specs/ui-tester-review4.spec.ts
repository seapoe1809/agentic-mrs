/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * ui-tester review4 (2026-12-16): independent live review of TASK-0010 (Smoother re-skin), TASK-0011 (phone app shell),
 * TASK-0013 (phone nav + assistant + notes) and TASK-0021 (provider messaging, Nostr + mailto).
 *
 * Projects: phone-360x800-dark and phone-390x844-light (looks, 200 % text, axe serious/critical = 0, targets >= 48 px).
 * Writes run on 390x844 light only, on a fresh synthetic patient "Zzrv Review<digits>" (+ one visit) that is voided in
 * afterAll. Shared seeded patients are read only. Messaging uses only the dev-only synthetic users Test Clinician A/B
 * (and persona-therapist for first open); the relay must be same-origin (/relay on this machine): the spec stops before
 * Send if the websocket is anywhere else. mailto: links are read, never followed.
 */
import * as fs from 'fs';
import * as path from 'path';
import { ARTIFACTS, AxeBuilder, BASE, LOCATION, REST, SPA, expect, signIn, test, type APIRequestContext, type Page } from '../fixtures';
import { assertSynthetic } from '../data';

const MAIN = 'phone-390x844-light';
const OUT = path.join(ARTIFACTS, 'screens', 'ut-review4');
const RESULTS = path.join(ARTIFACTS, 'ui-tester-review4.jsonl');
const OPENMRS_ID = '05a29f94-c0ed-11e2-94be-8c13b969e334';
const IDGEN_SOURCE = '8549f706-7e85-4c1d-9424-217d50a2988b';
const FACILITY_VISIT = '7b0f5697-27e3-40c4-8bae-f4049abfb4ed';
const SHARED = { uuid: 'e508fa15-1060-4ba9-94cf-405d743e17e4', name: 'Test Scenario-CritK' }; // read only
const STAMP = new Date().toISOString().slice(11, 19);
const TAG = `[synthetic ui-tester review4 ${STAMP}]`;

const record = (row: Record<string, unknown>) => {
  fs.mkdirSync(ARTIFACTS, { recursive: true });
  fs.appendFileSync(RESULTS, JSON.stringify({ at: new Date().toISOString(), ...row }) + '\n');
};
const note = (k: string, v: unknown) => {
  console.log(`UR4 ${k} ${typeof v === 'string' ? v : JSON.stringify(v)}`);
  record({ kind: 'note', k, v });
};

async function shot(page: Page, name: string, full = false) {
  const file = path.join(OUT, `${name}.png`);
  fs.mkdirSync(OUT, { recursive: true });
  await page.screenshot({ path: file, fullPage: full });
  return file;
}

/** axe serious/critical + visible controls < 48 px (main, dialogs, bottom bar, app bar) + sideways scroll. */
async function looks(page: Page, what: string, project: string) {
  await page.waitForTimeout(500);
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  const serious = r.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`);
  const audit = await page.evaluate(() => {
    const out: Array<string> = [];
    if (document.documentElement.scrollWidth > window.innerWidth + 1) out.push(`sideways ${document.documentElement.scrollWidth}>${window.innerWidth}`);
    const px = (v: string) => (v.endsWith('px') ? parseFloat(v) : 0);
    const sel = [
      'main a[href]', 'main button', 'main [role=button]', 'main [role=radio]', 'main [role=switch]',
      '[role=dialog] a[href]', '[role=dialog] button', '[role=dialog] [role=radio]', '[role=dialog] input:not([type=hidden])', '[role=dialog] textarea',
      'nav[aria-label] a[href]', 'nav[aria-label] button', 'header a[href]', 'header button',
    ].join(', ');
    document.querySelectorAll<HTMLElement>(sel).forEach((el) => {
      const b = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      if (!b.width || !b.height || s.visibility === 'hidden' || el.closest('[aria-hidden="true"], [inert]') || (b.width <= 1 && b.height <= 1)) return;
      if (b.bottom < 0 || b.top > window.innerHeight * 3) return;
      // inline links inside running text are exempt (WCAG 2.5.8 inline exception)
      if (el.tagName === 'A' && getComputedStyle(el).display === 'inline' && el.closest('p')) return;
      let h = b.height;
      let w = b.width;
      for (const pseudo of ['::after', '::before']) {
        const ps = getComputedStyle(el, pseudo);
        if (ps.content !== 'none' && ps.position === 'absolute') {
          h = Math.max(h, b.height - px(ps.top) - px(ps.bottom));
          w = Math.max(w, b.width - px(ps.left) - px(ps.right));
        }
      }
      if (h < 47.5 || w < 47.5) out.push(`target ${el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') || el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 40)}" ${Math.round(w)}x${Math.round(h)}`);
    });
    return [...new Set(out)];
  });
  record({ kind: 'looks', what, project, serious, audit });
  if (serious.length || audit.length) note(`looks-${what}-${project}`, { serious, audit });
  expect.soft(serious, `axe serious/critical on ${what}`).toEqual([]);
  expect.soft(audit, `targets/sideways on ${what}`).toEqual([]);
}

/** 200 % text: every element's computed font size doubled (WCAG 1.4.4 resize text). */
async function doubleText(page: Page) {
  await page.evaluate(() => {
    const els = [...document.querySelectorAll<HTMLElement>('body *')];
    const sizes = els.map((e) => parseFloat(getComputedStyle(e).fontSize));
    els.forEach((e, i) => e.style.setProperty('font-size', `${sizes[i] * 2}px`, 'important'));
  });
  await page.waitForTimeout(800);
}

/** After doubleText: no sideways scroll, app bar title not clipped, bottom bar fully on screen with named items. */
async function bigTextOk(page: Page, what: string, project: string) {
  const r = await page.evaluate(() => {
    const out: Array<string> = [];
    if (document.documentElement.scrollWidth > window.innerWidth + 1) out.push(`sideways ${document.documentElement.scrollWidth}>${window.innerWidth}`);
    const h1 = document.querySelector<HTMLElement>('header h1');
    if (h1 && h1.scrollWidth > h1.clientWidth + 2 && getComputedStyle(h1).textOverflow !== 'ellipsis') out.push(`title clipped ${h1.scrollWidth}>${h1.clientWidth}`);
    const nav = document.querySelector<HTMLElement>('nav[aria-label="Main navigation"], nav[aria-label="Patient navigation"], [data-testid="bottom-action-bar"]');
    if (nav) {
      const b = nav.getBoundingClientRect();
      if (b.bottom > window.innerHeight + 1 || b.top < 0) out.push(`bottom bar off screen top ${Math.round(b.top)} bottom ${Math.round(b.bottom)}`);
      nav.querySelectorAll<HTMLElement>('a, button').forEach((el) => {
        const eb = el.getBoundingClientRect();
        const name = (el.getAttribute('aria-label') || el.innerText || '').trim();
        if (!name) out.push('bottom bar item without a name');
        if (eb.right > window.innerWidth + 1 || eb.left < -1) out.push(`bottom item "${name}" off screen`);
        if (eb.height < 47.5 || eb.width < 47.5) out.push(`bottom item "${name}" ${Math.round(eb.width)}x${Math.round(eb.height)}`);
      });
    }
    return out;
  });
  record({ kind: 'bigtext', what, project, r });
  if (r.length) note(`bigtext-${what}-${project}`, r);
  expect.soft(r, `200 % text on ${what}`).toEqual([]);
}

async function go(page: Page, p: string) {
  await page.goto(`${SPA}${p.startsWith('/') ? p : `/${p}`}`);
  await page.locator('[data-amrs-shell-root], main').first().waitFor({ timeout: 30_000 });
  await page
    .waitForFunction(() => !document.querySelector('[data-testid="skeleton-list"], [data-testid="skeleton-tiles"]'), undefined, { timeout: 20_000 })
    .catch(() => undefined);
  await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined);
}

/** Requests leaving this machine (fonts.googleapis etc.). */
function externals(page: Page): Array<string> {
  const list: Array<string> = [];
  page.on('request', (r) => {
    const u = r.url();
    if (/^(data|blob|about):/.test(u)) return;
    try {
      const h = new URL(u).hostname;
      if (!['localhost', '127.0.0.1'].includes(h)) list.push(u);
    } catch {
      list.push(u);
    }
  });
  return list;
}

// ------------------------------------------------------------------------------------------------- shared test patient
let api: APIRequestContext;
const zz = { uuid: '', name: '', visit: '' };
const madeEncounters: Array<string> = [];

async function ensurePatient(playwright: any) {
  if (zz.uuid) return;
  api = await playwright.request.newContext({ extraHTTPHeaders: { Authorization: 'Basic ' + Buffer.from('admin:Admin123').toString('base64'), Accept: 'application/json' } });
  const oid = (await (await api.post(`${REST}/idgen/identifiersource/${IDGEN_SOURCE}/identifier`, { data: {} })).json()).identifier;
  const family = `Review${String(Date.now()).slice(-6)}`;
  const pr = await api.post(`${REST}/patient`, {
    data: {
      person: { names: [{ givenName: 'Zzrv', familyName: family }], gender: 'F', birthdate: '1980-04-02' },
      identifiers: [{ identifier: oid, identifierType: OPENMRS_ID, location: LOCATION, preferred: true }],
    },
  });
  expect(pr.ok(), `patient ${pr.status()}`).toBeTruthy();
  zz.uuid = (await pr.json()).uuid;
  zz.name = `Zzrv ${family}`;
  assertSynthetic(zz);
  const vr = await api.post(`${REST}/visit`, {
    data: { patient: zz.uuid, visitType: FACILITY_VISIT, location: LOCATION, startDatetime: new Date(Date.now() - 120_000).toISOString().replace('Z', '+0000') },
  });
  expect(vr.ok(), `visit ${vr.status()}`).toBeTruthy();
  zz.visit = (await vr.json()).uuid;
  note('zz', zz);
}

test.afterAll(async () => {
  if (!zz.uuid || !api) return;
  for (const e of madeEncounters) await api.delete(`${REST}/encounter/${e}?reason=ui-tester+review4+cleanup`).catch(() => undefined);
  const encs = (await (await api.get(`${REST}/encounter?patient=${zz.uuid}&v=custom:(uuid)`)).json()).results ?? [];
  for (const e of encs) await api.delete(`${REST}/encounter/${e.uuid}?reason=ui-tester+review4+cleanup`).catch(() => undefined);
  await api.post(`${REST}/visit/${zz.visit}`, { data: { stopDatetime: new Date().toISOString().replace('Z', '+0000') } }).catch(() => undefined);
  await api.delete(`${REST}/visit/${zz.visit}?reason=ui-tester+review4+cleanup`).catch(() => undefined);
  const d = await api.delete(`${REST}/patient/${zz.uuid}?reason=ui-tester+review4+cleanup`);
  note('voided', { patient: zz.uuid, status: d.status() });
  zz.uuid = '';
});

// ================================================================================================== TASK-0010 Smoother
test.describe('review4 T10 Smoother @review4', () => {
  test('T10-2 fonts self-hosted: Fraunces + Inter loaded from this origin, no Google Fonts / external request', async ({ page }, info) => {
    const ext = externals(page);
    const fontReqs: Array<string> = [];
    page.on('request', (r) => {
      if (r.resourceType() === 'font' || /\.woff2?(\?|$)/.test(r.url())) fontReqs.push(r.url());
    });
    await go(page, `/patient/${SHARED.uuid}/summary`);
    await go(page, '/today');
    const fonts = await page.evaluate(async () => {
      await document.fonts.ready;
      return [...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family.replace(/"/g, ''));
    });
    const used = await page.evaluate(() => ({
      body: getComputedStyle(document.body).fontFamily,
      h1: getComputedStyle(document.querySelector('header h1') ?? document.body).fontFamily,
      big: [...document.querySelectorAll<HTMLElement>('main *')].map((e) => getComputedStyle(e).fontFamily).find((f) => /Fraunces/.test(f)) ?? null,
    }));
    note(`fonts-${info.project.name}`, { fonts: [...new Set(fonts)], fontReqs, used, ext });
    expect(ext, 'no request leaves the machine').toEqual([]);
    expect(fontReqs.every((u) => u.startsWith(BASE.replace(/\/openmrs$/, '')))).toBe(true);
    expect(new Set(fonts)).toContain('Inter');
    expect([...new Set(fonts)].some((f) => /Fraunces/.test(f))).toBe(true);
  });

  test('T10-4 O3 overlay on stock desktop screens (login, home, chart, billing): --cds-* mapped to Smoother, Inter', async ({ browser }, info) => {
    test.skip(info.project.name !== MAIN, 'stock O3 desktop check once');
    test.setTimeout(180_000);
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    const ext = externals(page);
    const probe = () =>
      page.evaluate(() => {
        const cs = getComputedStyle(document.documentElement);
        const probeEl = document.createElement('div');
        document.body.appendChild(probeEl);
        const resolve = (v: string) => {
          probeEl.style.color = `var(${v})`;
          return getComputedStyle(probeEl).color;
        };
        const res = {
          theme: !!document.querySelector('link[href*="agenticmrs-smoother-theme.css"]'),
          tokens: !!document.querySelector('link[href*="agenticmrs-smoother/tokens.css"]'),
          interactive: resolve('--cds-interactive'),
          accent: resolve('--accent'),
          brand01: resolve('--brand-01'),
          cdsBg: resolve('--cds-background'),
          bg: resolve('--bg'),
          bodyFont: getComputedStyle(document.body).fontFamily,
          raw: cs.getPropertyValue('--cds-interactive').trim(),
        };
        probeEl.remove();
        return res;
      });
    const out: Record<string, unknown> = {};
    await page.goto(`${BASE}/spa/login`);
    await page.waitForLoadState('networkidle').catch(() => undefined);
    await page.waitForTimeout(1500);
    out.login = await probe();
    await page.screenshot({ path: path.join(OUT, 't10-o3-login-desktop.png') });
    await signIn(ctx, 'admin');
    for (const [k, u] of [
      ['home', `${BASE}/spa/home`],
      ['chart', `${BASE}/spa/patient/${SHARED.uuid}/chart/Patient%20Summary`],
      ['billing', `${BASE}/spa/home/billing`],
    ] as const) {
      await page.goto(u);
      await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => undefined);
      await page.waitForTimeout(2500);
      out[k] = await probe();
      await page.screenshot({ path: path.join(OUT, `t10-o3-${k}-desktop.png`) });
    }
    note('overlay', { out, ext });
    for (const [k, v] of Object.entries(out) as Array<[string, any]>) {
      expect.soft(v.theme && v.tokens, `${k}: theme + tokens linked`).toBe(true);
      expect.soft(v.interactive, `${k}: --cds-interactive = --accent`).toBe(v.accent);
      expect.soft(v.cdsBg, `${k}: --cds-background = --bg`).toBe(v.bg);
      expect.soft(v.bodyFont, `${k}: Inter`).toMatch(/Inter/);
    }
    expect.soft(ext).toEqual([]);
    await ctx.close();
  });

  test('T10-6 one alert design: 5 levels with word + icon, critical not dismissible, badges; axe + 200 %', async ({ page }, info) => {
    await go(page, '/design/alerts');
    await shot(page, `t10-alerts-${info.project.name}`, true);
    const info2 = await page.evaluate(() => {
      const alerts = [...document.querySelectorAll<HTMLElement>('main [data-level], main [class*="alert" i][role], main [role=alert], main [role=status]')];
      return alerts.slice(0, 20).map((a) => ({
        level: a.getAttribute('data-level'),
        role: a.getAttribute('role'),
        text: a.innerText.replace(/\s+/g, ' ').slice(0, 90),
        svg: !!a.querySelector('svg'),
        dismiss: [...a.querySelectorAll('button')].map((b) => b.getAttribute('aria-label') || b.innerText).filter((x) => /dismiss|close/i.test(x ?? '')),
      }));
    });
    note(`alerts-${info.project.name}`, info2);
    // alerts.md: fixed words Critical / Warning / Info / OK / Note
    for (const w of ['Critical', 'Warning', 'Info', 'OK', 'Note']) await expect.soft(page.getByText(new RegExp(`^${w}`)).first()).toBeVisible();
    await expect.soft(page.getByText('Critical alerts are never dismissible.')).toBeVisible();
    const crit = info2.find((a) => a.level === 'critical' && !/badge/i.test(a.role ?? ''));
    expect.soft(crit?.dismiss ?? ['?'], 'critical has no dismiss').toEqual([]);
    expect.soft(info2.filter((a) => a.level).every((a) => a.svg), 'every alert has an icon').toBe(true);
    for (const b of ['Critical high', 'High', 'Pending', 'Normal', 'Not recorded']) await expect.soft(page.getByText(b, { exact: true }).first()).toBeVisible();
    await looks(page, 'design-alerts', info.project.name);
    await doubleText(page);
    await bigTextOk(page, 'design-alerts', info.project.name);
    await shot(page, `t10-alerts-200-${info.project.name}`);
  });

  test('T10-7 reduced motion respected (menu drawer, assistant sheet, tab indicator)', async ({ page }, info) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await go(page, '/today');
    const moving = async () =>
      page.evaluate(() => {
        const out: Array<string> = [];
        const dur = (v: string) => Math.max(...v.split(',').map((x) => (x.trim().endsWith('ms') ? parseFloat(x) / 1000 : parseFloat(x) || 0)));
        document.querySelectorAll<HTMLElement>('body *').forEach((el) => {
          const s = getComputedStyle(el);
          const t = s.transitionProperty !== 'none' && /transform|left|top|opacity|all|width|height/.test(s.transitionProperty) ? dur(s.transitionDuration) : 0;
          const a = s.animationName !== 'none' ? dur(s.animationDuration) * (s.animationIterationCount === 'infinite' ? 100 : 1) : 0;
          if (t > 0.05 || a > 0.05) out.push(`${el.tagName.toLowerCase()}.${String(el.className).slice(0, 30)} t=${t} a=${s.animationName}:${a}`);
        });
        return [...new Set(out)].slice(0, 15);
      });
    const atToday = await moving();
    await page.getByTestId('menu-button').click();
    await page.waitForTimeout(300);
    const atMenu = await moving();
    await page.keyboard.press('Escape');
    await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Assistant' }).click();
    await page.waitForTimeout(300);
    const atSheet = await moving();
    note(`reduced-motion-${info.project.name}`, { atToday, atMenu, atSheet });
    expect.soft([...atToday, ...atMenu, ...atSheet], 'no motion > 50 ms with prefers-reduced-motion').toEqual([]);
  });
});

// ============================================================================== TASK-0010/0011 screens: looks + 200 %
const READ_SCREENS: Array<[string, string]> = [
  ['today', '/today'],
  ['patients', '/patients'],
  ['tasks', '/tasks'],
  ['more', '/more'],
  ['messages', '/messages'],
  ['summary', `/patient/${SHARED.uuid}/summary`],
  ['checkout', `/patient/${SHARED.uuid}/checkout`],
  ['notes', `/patient/${SHARED.uuid}/notes`],
  ['vitals', `/patient/${SHARED.uuid}/vitals`],
  ['design-kit', '/design/kit'],
];
test.describe('review4 screens looks @review4', () => {
  for (const [name, p] of READ_SCREENS) {
    test(`looks + 200 % ${name}`, async ({ page }, info) => {
      await go(page, p);
      await shot(page, `${name}-${info.project.name}`);
      await looks(page, name, info.project.name);
      if (['summary', 'checkout', 'today', 'messages', 'notes'].includes(name)) {
        await doubleText(page);
        await bigTextOk(page, name, info.project.name);
        await shot(page, `${name}-200-${info.project.name}`);
      }
    });
  }

  test('T10-3 summary + checkout restyle: pill buttons, glass bottom bar, Fraunces numbers, section heads', async ({ page }, info) => {
    const probe = () =>
      page.evaluate(() => {
        const nav = document.querySelector<HTMLElement>('nav[aria-label="Patient navigation"], [data-testid="bottom-action-bar"]');
        const ns = nav ? getComputedStyle(nav) : null;
        const segBg = nav?.firstElementChild ? getComputedStyle(nav.firstElementChild as HTMLElement) : null;
        const pills = [...document.querySelectorAll<HTMLElement>('main button, [data-testid="bottom-action-bar"] button')]
          .filter((b) => b.offsetHeight > 0)
          .map((b) => parseFloat(getComputedStyle(b).borderTopLeftRadius) >= b.offsetHeight / 2 - 1);
        return {
          navBlur: (ns?.backdropFilter ?? '') + ' | ' + (segBg?.backdropFilter ?? ''),
          pillShare: pills.length ? pills.filter(Boolean).length / pills.length : null,
          fraunces: [...document.querySelectorAll<HTMLElement>('main *')].filter((e) => /Fraunces/.test(getComputedStyle(e).fontFamily) && (e.textContent ?? '').trim()).length,
          sectionHeads: document.querySelectorAll('main h2').length,
          cards: [...document.querySelectorAll<HTMLElement>('main div, main section, main article, main ul')].filter((e) => {
            const cs = getComputedStyle(e);
            return parseFloat(cs.borderTopLeftRadius) >= 16 && cs.backgroundColor !== 'rgba(0, 0, 0, 0)' && e.offsetWidth > 200;
          }).length,
        };
      });
    await go(page, `/patient/12833613-9462-4fe4-9b91-a8845b539218/summary`); // Alysha630 Fritsch593 (Synthea, has vitals), read only
    await page.waitForTimeout(3000);
    const s = await probe();
    await shot(page, `summary-alysha-${info.project.name}`, true);
    await go(page, `/patient/${SHARED.uuid}/checkout`);
    const c = await probe();
    note(`restyle-${info.project.name}`, { summary: s, checkout: c });
    expect.soft(s.navBlur, 'glass bottom bar (backdrop blur)').toMatch(/blur/);
    expect.soft(s.fraunces, 'Fraunces numbers/heads on summary').toBeGreaterThan(0);
    expect.soft(s.sectionHeads).toBeGreaterThan(1);
    expect.soft(s.cards).toBeGreaterThan(1);
    expect.soft(c.cards).toBeGreaterThan(0);
  });
});

// =========================================================================================== TASK-0011 shell flows
test.describe('review4 T11 sign-in + redirect @review4', () => {
  test.use({ persona: 'anonymous' });
  test('T11-1 phone redirect to sign-in, sign in, land on Today; login looks', async ({ page }, info) => {
    await page.goto(`${BASE}/spa/home`);
    await page.waitForURL(/agenticmrs\/login/, { timeout: 45_000 });
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
    await shot(page, `login-${info.project.name}`);
    await looks(page, 'login', info.project.name);
    await page.getByLabel('Username').fill('admin');
    await page.getByLabel('Password', { exact: true }).fill('Admin123');
    await page.getByRole('button', { name: 'Sign in' }).click();
    const where = page.getByRole('heading', { name: 'Where are you working?' });
    const today = page.getByRole('heading', { name: 'Today', level: 1 });
    await expect(where.or(today)).toBeVisible({ timeout: 30_000 });
    if (await where.isVisible()) await page.getByRole('button', { name: 'Outpatient Clinic', exact: true }).click();
    await expect(today).toBeVisible({ timeout: 30_000 });
  });
});

test.describe('review4 T11 screens live @review4', () => {
  test('T11-2/3 Today hero + KPI + FAB; Patients search finds a Synthea patient', async ({ page }, info) => {
    await go(page, '/today');
    const t = await page.evaluate(() => ({
      text: document.querySelector('main')?.innerText.replace(/\s+/g, ' ').slice(0, 300),
      fab: [...document.querySelectorAll<HTMLElement>('button, a')].filter((b) => /New visit|Find patient/i.test(b.innerText + (b.getAttribute('aria-label') ?? ''))).map((b) => b.innerText || b.getAttribute('aria-label')),
    }));
    note(`today-${info.project.name}`, t);
    expect.soft(t.fab.length, 'FAB New visit / Find patient').toBeGreaterThan(0);
    await go(page, '/patients');
    const box = page.getByRole('searchbox').or(page.getByRole('combobox')).or(page.getByLabel(/Search/i)).first();
    await box.fill('Alysha630');
    await expect(page.getByRole('button', { name: /Alysha630/ }).or(page.getByRole('link', { name: /Alysha630/ })).first()).toBeVisible({ timeout: 20_000 });
    const sb = await box.boundingBox();
    note(`patients-search-box-${info.project.name}`, sb);
    expect.soft(sb!.y, 'search field bottom-docked (thumb zone)').toBeGreaterThan(page.viewportSize()!.height / 2);
    await shot(page, `patients-search-${info.project.name}`);
    await looks(page, 'patients-search', info.project.name);
  });

  test('T11-7 More: location switch, theme, sign out, full desktop link', async ({ page }, info) => {
    await go(page, '/more');
    const txt = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
    note(`more-${info.project.name}`, txt.slice(0, 400));
    await expect.soft(page.getByRole('radiogroup', { name: /Theme|Appearance/i }).or(page.getByRole('switch', { name: /Dark/ })).first()).toBeVisible();
    await expect.soft(page.getByRole('button', { name: /Sign out/ }).first()).toBeVisible();
    await expect.soft(page.getByText(/location/i).first()).toBeVisible();
    // full desktop link: More or account menu ("Full system", TASK-0028)
    const full = await page.getByRole('link', { name: /Full system|desktop/i }).or(page.getByRole('button', { name: /Full system|desktop/i })).count();
    let inAccount = 0;
    if (!full) {
      await page.getByRole('button', { name: /^Account menu/ }).click();
      inAccount = await page.getByRole('link', { name: /Full system|desktop/i }).or(page.getByRole('button', { name: /Full system|desktop/i })).or(page.getByRole('menuitem', { name: /Full system/i })).count();
      await shot(page, `account-menu-${info.project.name}`);
    }
    note(`full-system-${info.project.name}`, { full, inAccount });
    expect.soft(full + inAccount).toBeGreaterThan(0);
  });
});

// ====================================================================================== writes on the Zzrv patient
test.describe.serial('review4 writes on Zzrv patient @review4', () => {
  test.beforeEach(async ({ playwright }, info) => {
    test.skip(info.project.name !== MAIN, 'writes on 390x844 light only');
    await ensurePatient(playwright);
  });

  test('T11-5 vitals: critical value -> confirm sheet; Save is the only write (POST intercepted, not stored)', async ({ page, app }) => {
    const posts: Array<string> = [];
    await page.route(/\/ws\/rest\/v1\/encounter(\?|$)/, async (route) => {
      if (route.request().method() === 'POST') {
        posts.push(route.request().postData() ?? '');
        return route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ uuid: '00000000-0000-4000-8000-00000000rv04'.slice(0, 36), obs: [] }) });
      }
      return route.continue();
    });
    await app.goto(`/patient/${zz.uuid}/vitals`);
    const rr = ((await (await api.get(`${REST}/conceptreferencerange?patient=${zz.uuid}&concept=5085AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA&v=custom:(hiAbsolute,hiCritical)`)).json()).results ?? [])[0] ?? {};
    note('systolic-range', rr);
    await page.getByLabel(/^Systolic/).fill(String(rr.hiCritical ?? 200));
    await page.getByLabel(/^Diastolic/).fill('80');
    await expect.soft(page.getByTestId('crit-systolicBloodPressure')).toContainText(/Critical/);
    await shot(page, 'vitals-critical');
    expect(posts.length).toBe(0);
    await page.getByRole('button', { name: 'Save vitals' }).click();
    const sheet = page.getByRole('dialog', { name: 'Check this value' });
    await expect(sheet).toBeVisible();
    await shot(page, 'vitals-critical-sheet');
    expect(posts.length, 'nothing before the confirm').toBe(0);
    const btns = await sheet.getByRole('button').allInnerTexts();
    note('vitals-sheet-buttons', btns);
    const confirm = sheet.getByRole('button', { name: /Values checked, save|correct|Save anyway|Confirm/i }).first();
    await confirm.click();
    await expect.poll(() => posts.length, { timeout: 15_000 }).toBe(1);
    note('vitals-post', posts[0].slice(0, 300));
  });

  test('T13-6 Notes: compose + human Save writes one visit note on the Zzrv patient', async ({ page, app }) => {
    await app.goto(`/patient/${zz.uuid}/notes`);
    await expect(page.getByRole('heading', { level: 1, name: 'Visit notes' })).toBeVisible();
    await looks(page, 'notes-empty-zz', MAIN);
    await app.tap(page.getByRole('button', { name: /Write (the first )?note/ }).first());
    const quick = page.getByRole('radio', { name: 'Quick note' });
    if (await quick.count()) await quick.click();
    await page.getByLabel('Note', { exact: true }).fill(`Synthetic review note ${TAG}`);
    await looks(page, 'notes-compose', MAIN);
    expect(app.writes.length, 'no write before Save').toBe(0);
    await app.tap(page.getByRole('button', { name: 'Save note' }));
    await expect(page.getByText('Note saved.')).toBeVisible();
    expect(app.writesTo(/\/ws\/rest\/v1\/encounter$/)).toHaveLength(1);
    await expect(page.getByText(`Synthetic review note ${TAG}`).first()).toBeVisible();
    await shot(page, 'notes-saved');
  });

  test('T13-4/5 assistant live: sheet, mic disabled, chips; record_vitals + draft_note prefill with 0 writes; show_tasks; open_checkout', async ({ page, app }) => {
    test.setTimeout(300_000);
    await app.goto(`/patient/${zz.uuid}/summary`);
    await app.openAssistant('patient');
    const sheet = page.getByRole('dialog').filter({ has: page.getByLabel('Ask the assistant') });
    await expect(sheet).toBeVisible();
    const sb = await sheet.boundingBox();
    note('assistant-sheet-box', sb);
    expect.soft(sb!.height, 'full-height sheet').toBeGreaterThan(page.viewportSize()!.height * 0.8);
    await expect.soft(page.getByRole('button', { name: 'Voice input' })).toBeDisabled();
    await expect.soft(page.getByText(/Voice coming soon/)).toBeVisible();
    const chips = await page.getByRole('group', { name: 'Suggestions' }).getByRole('button').allInnerTexts().catch(() => []);
    note('assistant-chips-patient', chips);
    expect.soft(chips.length).toBeGreaterThan(0);
    await looks(page, 'assistant-sheet', MAIN);
    await doubleText(page);
    await bigTextOk(page, 'assistant-sheet', MAIN);
    await shot(page, 'assistant-200');
    await page.reload();
    await app.settle();
    const w0 = app.writes.length;
    const ask = async (text: string) => {
      const resp = page.waitForResponse((r) => r.url().includes('/agenticmrs-ai/v1/assist') && r.request().method() === 'POST', { timeout: 90_000 });
      await page.getByLabel('Ask the assistant').fill(text);
      await page.getByRole('button', { name: 'Send', exact: true }).click();
      const r = await resp;
      await page.getByRole('status', { name: 'Thinking…' }).waitFor({ state: 'detached', timeout: 90_000 }).catch(() => undefined);
      const body = await r.json().catch(() => ({}));
      note(`assist "${text}"`, { status: r.status(), actions: (body.actions ?? []).map((a: any) => `${a.tool}:${a.confirm}`), provider: body.provider });
      return body as { actions?: Array<{ tool: string; confirm: string }> };
    };
    await app.openAssistant('patient');
    const v = await ask('record vitals: pulse 72, temperature 36.8');
    expect.soft((v.actions ?? []).map((a) => a.tool)).toContain('record_vitals');
    await shot(page, 'assistant-vitals-card');
    const card = page.locator('[data-tier]').last();
    await card.getByRole('button').first().click();
    await page.waitForURL(/\/vitals$/, { timeout: 20_000 });
    await expect.soft(page.getByLabel(/^Pulse/)).toHaveValue('72');
    await shot(page, 'assistant-vitals-prefilled');
    expect(app.writes.length - w0, 'record_vitals prefill writes nothing').toBe(0);
    await page.getByRole('button', { name: 'Cancel' }).click();
    const discard = page.getByRole('dialog').getByRole('button', { name: 'Discard' });
    if (await discard.isVisible().catch(() => false)) await discard.click();

    await app.goto(`/patient/${zz.uuid}/summary`);
    await app.openAssistant('patient');
    const n = await ask('draft a note: synthetic follow-up in two weeks, review blood pressure');
    expect.soft((n.actions ?? []).map((a) => a.tool)).toContain('draft_note');
    await page.locator('[data-tier]').last().getByRole('button').first().click();
    await page.waitForURL(/\/notes\/new$/, { timeout: 20_000 });
    const noteBox = page.getByLabel('Note', { exact: true }).or(page.locator('main textarea').first()).first();
    const drafted = await page.locator('main textarea').evaluateAll((els) => els.map((e) => (e as HTMLTextAreaElement).value).join(' | '));
    note('draft-note-values', drafted.slice(0, 300));
    expect.soft(drafted, 'draft text prefilled').toMatch(/two weeks|blood pressure|follow/i);
    await shot(page, 'assistant-note-draft');
    expect(app.writes.length - w0, 'draft_note writes nothing').toBe(0);
    void noteBox;

    await app.goto('/today');
    await app.openAssistant('main');
    const tsk = await ask("What's waiting?");
    note('show_tasks', tsk.actions);
    const card2 = page.locator('[data-tier]').last();
    if (await card2.count()) {
      await card2.getByRole('button').first().click();
      await page.waitForTimeout(1500);
      note('after show_tasks', page.url());
      expect.soft(page.url()).toMatch(/\/tasks|\/queue/);
    }
    await app.goto(`/patient/${zz.uuid}/summary`);
    await app.openAssistant('patient');
    const co = await ask('open checkout');
    expect.soft((co.actions ?? []).map((a) => a.tool)).toContain('open_checkout');
    const card3 = page.locator('[data-tier]').last();
    if (await card3.count()) {
      await card3.getByRole('button').first().click();
      await page.waitForURL(/\/checkout$/, { timeout: 20_000 }).catch(() => undefined);
      note('after open_checkout', page.url());
      expect.soft(page.url()).toMatch(/\/checkout$/);
    }
    expect(app.writes.length - w0, 'assistant flows wrote nothing').toBe(0);
  });
});

// ============================================================================================== TASK-0013 navigation
test.describe('review4 T13 navigation @review4', () => {
  test('T13-1/2/3 app bar, menu drawer, both bottom bars; looks + 200 %', async ({ page }, info) => {
    await go(page, '/today');
    const main = page.getByRole('navigation', { name: 'Main navigation' });
    const appItems = await main.locator('a, button').evaluateAll((els) => els.map((e) => (e.getAttribute('aria-label') || (e as HTMLElement).innerText).trim()));
    note(`app-bar-items-${info.project.name}`, appItems);
    expect.soft(appItems).toEqual(expect.arrayContaining(['Today', 'Patients', 'Assistant', 'Tasks', 'More']));
    const tabProbe = async () =>
      page.evaluate(() => {
        const nav = document.querySelector<HTMLElement>('nav[aria-label="Main navigation"], nav[aria-label="Patient navigation"]')!;
        return {
          fit: nav.getAttribute('data-fit'),
          items: [...nav.querySelectorAll<HTMLElement>('[data-seg-item]')].map((b) => {
            const l = b.querySelector<HTMLElement>('[data-seg-label]');
            const cs = l ? getComputedStyle(l) : null;
            return { name: (l?.textContent ?? '').trim(), slot: b.clientWidth, label: l?.scrollWidth, fs: cs?.fontSize, ls: cs?.letterSpacing, vis: cs ? cs.display !== 'none' && cs.visibility !== 'hidden' && l!.offsetHeight > 0 : false };
          }),
        };
      });
    const appTabs = await tabProbe();
    note(`tab-labels-app-${info.project.name}`, appTabs);
    expect.soft(appTabs.fit, 'app bar shows labels at default text size').not.toBe('icons');
    const menuBtn = page.getByTestId('menu-button');
    const mb = await menuBtn.boundingBox();
    expect.soft(mb!.x, 'menu top-left on app screens').toBeLessThan(80);
    await menuBtn.click();
    const menu = page.getByRole('navigation', { name: 'Menu' });
    await expect(menu).toBeVisible();
    const groups = await menu.getByRole('heading').allInnerTexts();
    const links = await menu.getByRole('link').allInnerTexts();
    note(`menu-${info.project.name}`, { groups, links: links.map((l) => l.replace(/\s+/g, ' ')) });
    await shot(page, `menu-${info.project.name}`);
    await looks(page, 'menu', info.project.name);
    await page.keyboard.press('Escape');
    // stock O3 apps: TASK-0028 moved desktop links to the account menu "Full system"
    await page.getByRole('button', { name: /^Account menu/ }).click();
    await page.waitForTimeout(400);
    await shot(page, `account-${info.project.name}`);
    const acc = await page.getByRole('dialog').or(page.getByRole('menu')).first().innerText().catch(() => '');
    note(`account-${info.project.name}`, acc.replace(/\s+/g, ' ').slice(0, 400));
    const full = page.getByRole('link', { name: /Full system/ }).or(page.getByRole('button', { name: /Full system/ })).first();
    if (await full.count()) {
      await full.click();
      await page.waitForTimeout(800);
      const stock = await page.locator('[role=dialog], [role=menu], nav').allInnerTexts();
      note(`full-system-${info.project.name}`, stock.join(' || ').replace(/\s+/g, ' ').slice(0, 800));
      await shot(page, `full-system-${info.project.name}`);
    }
    await go(page, `/patient/${SHARED.uuid}/summary`);
    const pnav = page.getByRole('navigation', { name: 'Patient navigation' });
    const pItems = await pnav.locator('a, button').evaluateAll((els) => els.map((e) => (e.getAttribute('aria-label') || (e as HTMLElement).innerText).trim()));
    note(`patient-bar-items-${info.project.name}`, pItems);
    const pTabs = await tabProbe();
    note(`tab-labels-patient-${info.project.name}`, pTabs);
    expect.soft(pTabs.fit, 'patient bar shows labels at default text size').not.toBe('icons');
    expect.soft(pItems).toEqual(expect.arrayContaining(['Summary', 'Vitals', 'Assistant', 'Notes']));
    const mb2 = await page.getByTestId('menu-button').boundingBox();
    note(`patient-menu-pos-${info.project.name}`, mb2);
    await page.getByTestId('menu-button').click();
    const pmenu = page.getByRole('navigation', { name: 'Menu' });
    const pgroups = await pmenu.getByRole('heading').allInnerTexts();
    const plinks = await pmenu.getByRole('link').allInnerTexts();
    note(`patient-menu-${info.project.name}`, { pgroups, plinks: plinks.map((l) => l.replace(/\s+/g, ' ')) });
    for (const l of ['Allergies', 'Medicines', 'Visits']) expect.soft(plinks.join('|')).toContain(l);
    await looks(page, 'patient-menu', info.project.name);
    await shot(page, `patient-menu-${info.project.name}`);
    await page.keyboard.press('Escape');
    await doubleText(page);
    await bigTextOk(page, 'patient-bar', info.project.name);
    await shot(page, `patient-bar-200-${info.project.name}`);
  });

  test('T13-4 assistant states from fixtures: off, error (rules fallback), mock; offline live', async ({ page, context }, info) => {
    for (const s of ['assistant', 'assistant-off', 'assistant-error', 'assistant-open-patient', 'assistant-pick', 'assistant-vitals', 'assistant-note']) {
      await go(page, `/design/${s}`);
      await shot(page, `${s}-${info.project.name}`);
      await looks(page, s, info.project.name);
    }
    await go(page, '/design/assistant-error');
    note(`assistant-error-text-${info.project.name}`, (await page.locator('body').innerText()).replace(/\s+/g, ' ').slice(0, 400));
    await go(page, '/today');
    await context.setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event('offline')));
    await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Assistant' }).click();
    await page.waitForTimeout(800);
    const offTxt = (await page.getByRole('dialog').last().innerText().catch(() => '')).replace(/\s+/g, ' ');
    note(`assistant-offline-${info.project.name}`, offTxt.slice(0, 400));
    await shot(page, `assistant-offline-${info.project.name}`);
    expect.soft(offTxt).toMatch(/offline|connection/i);
    await context.setOffline(false);
  });
});

// ============================================================================================== TASK-0021 messaging
const RELAY_OK = (u: string) => /^wss?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/relay\/?$/.test(u);

test.describe('review4 T21 messaging (Test Clinician A) @review4', () => {
  test.use({ persona: 'clinicianA' });

  test('T21-3/4/5 inbox, picker, thread, mailto subject only, about-patient link, relay local; looks + 200 %', async ({ page, app, browser, playwright }, info) => {
    test.setTimeout(240_000);
    const wsUrls: Array<string> = [];
    const sent: Array<string> = [];
    page.on('websocket', (ws) => {
      wsUrls.push(ws.url());
      ws.on('framesent', (f) => {
        const s = typeof f.payload === 'string' ? f.payload : f.payload.toString();
        if (s.startsWith('["EVENT"')) sent.push(s);
      });
    });
    await go(page, '/messages');
    await expect(page.getByRole('heading', { level: 1, name: 'Messages' })).toBeVisible();
    await page.waitForTimeout(1500);
    note(`ws-${info.project.name}`, wsUrls);
    expect(wsUrls.length, 'opened a relay socket').toBeGreaterThan(0);
    expect(wsUrls.every(RELAY_OK), 'relay is on this machine (same-origin /relay)').toBe(true);
    await shot(page, `messages-inbox-${info.project.name}`);
    await looks(page, 'messages-inbox', info.project.name);
    await app.tap(page.getByRole('button', { name: 'New message' }).first());
    const dlg = page.getByRole('dialog', { name: 'New message' });
    await expect(dlg).toBeVisible();
    await looks(page, 'messages-picker', info.project.name);
    const rows = await dlg.getByRole('button').allInnerTexts();
    note(`picker-${info.project.name}`, rows.map((r) => r.replace(/\s+/g, ' ')).slice(0, 20));
    await dlg.getByLabel('Search colleagues').fill('Clinician B');
    await app.tap(dlg.getByRole('button', { name: /Test Clinician B/ }));
    await page.waitForURL(/\/messages\/[^/]+$/);
    const email = page.getByRole('link', { name: /Email/ });
    const href = (await email.first().getAttribute('href').catch(() => null)) ?? '';
    note(`mailto-${info.project.name}`, href);
    expect.soft(href).toMatch(/^mailto:[^?]+@[^?]+\?subject=[^&]+$/);
    expect.soft(href).not.toMatch(/body=/);
    await shot(page, `messages-thread-${info.project.name}`);
    await looks(page, 'messages-thread', info.project.name);
    await doubleText(page);
    await bigTextOk(page, 'messages-thread', info.project.name);
    await shot(page, `messages-thread-200-${info.project.name}`);

    if (info.project.name !== MAIN) return;
    // ---- send A -> B (stays on the local dev relay), B sees unread, about-patient chart link
    await ensurePatient(playwright);
    await go(page, `/patient/${zz.uuid}/summary`);
    await app.tap(page.getByTestId('menu-button'));
    await app.tap(page.getByRole('navigation', { name: 'Menu' }).getByRole('link', { name: /^Message about this patient/ }));
    const dlg2 = page.getByRole('dialog', { name: 'New message' });
    await dlg2.getByLabel('Search colleagues').fill('Clinician B');
    await app.tap(dlg2.getByRole('button', { name: /Test Clinician B/ }));
    await expect(page.getByText('Patient chart link attached (link only, no chart details)')).toBeVisible();
    const box = page.getByLabel(/Message to Test Clinician B/);
    expect(await box.inputValue()).not.toMatch(/Zzrv|Review\d/);
    await box.fill(`Synthetic: please look when free ${TAG}`);
    expect(wsUrls.every(RELAY_OK)).toBe(true);
    const s0 = sent.length;
    const w0 = app.writes.length;
    await app.tap(page.getByRole('button', { name: 'Send', exact: true }));
    await expect(page.getByText('Sent.').first()).toBeVisible();
    await expect.poll(() => sent.length - s0).toBeGreaterThan(0);
    note('send', { events: sent.length - s0, chartWrites: app.writes.slice(w0) });
    // double-tap protection: one Send only
    for (const e of sent.slice(s0)) expect(e, 'event content is encrypted (no plain text / patient name)').not.toMatch(/please look when free|Zzrv/);
    await shot(page, 'messages-about-patient-sent');

    const ctxB = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    try {
      await signIn(ctxB, 'clinicianB');
      const pb = await ctxB.newPage();
      const wsB: Array<string> = [];
      pb.on('websocket', (ws) => wsB.push(ws.url()));
      await go(pb, '/messages');
      const thread = pb.getByRole('button', { name: /^Test Clinician A/ });
      await expect(thread).toBeVisible({ timeout: 30_000 });
      note('B-inbox-row', await thread.getAttribute('aria-label'));
      await expect.soft(thread).toHaveAccessibleName(/unread/);
      await thread.click();
      const bubble = pb.locator('li').filter({ hasText: `please look when free ${TAG}` }).last();
      await expect(bubble).toBeVisible({ timeout: 30_000 });
      await expect(bubble.getByRole('button', { name: 'Open patient chart' })).toBeVisible();
      expect((await bubble.innerText())).not.toMatch(/Zzrv/);
      await shot(pb, 'messages-B-received');
      expect(wsB.every(RELAY_OK)).toBe(true);
      await bubble.getByRole('button', { name: 'Open patient chart' }).click();
      await pb.waitForURL(new RegExp(`/patient/${zz.uuid}/`), { timeout: 20_000 });
    } finally {
      await ctxB.close();
    }
  });

  test('T21-6 assistant send_message: card -> prefilled thread, nothing sent before Send', async ({ page, app }, info) => {
    test.skip(info.project.name !== MAIN, 'once');
    test.setTimeout(180_000);
    const sent: Array<string> = [];
    const wsUrls: Array<string> = [];
    page.on('websocket', (ws) => {
      wsUrls.push(ws.url());
      ws.on('framesent', (f) => {
        const s = typeof f.payload === 'string' ? f.payload : f.payload.toString();
        if (s.startsWith('["EVENT"')) sent.push(s);
      });
    });
    await app.goto('/today');
    await app.openAssistant('main');
    const resp = page.waitForResponse((r) => r.url().includes('/agenticmrs-ai/v1/assist') && r.request().method() === 'POST', { timeout: 90_000 });
    await page.getByLabel('Ask the assistant').fill(`message Dr Test Clinician B: synthetic test, ignore ${TAG}`);
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    const body = await (await resp).json();
    await page.getByRole('status', { name: 'Thinking…' }).waitFor({ state: 'detached', timeout: 90_000 }).catch(() => undefined);
    note('send_message', (body.actions ?? []).map((a: any) => `${a.tool}:${a.confirm} ${JSON.stringify(a.args)}`));
    expect((body.actions ?? []).map((a: any) => a.tool)).toContain('send_message');
    expect(sent.length).toBe(0);
    await page.locator('[data-tier]').last().getByRole('button').first().click();
    await page.waitForURL(/\/messages\//, { timeout: 20_000 });
    await expect(page.getByText('Draft from Assistant: check it, then tap Send')).toBeVisible();
    await expect(page.getByLabel(/Message to Test Clinician B/)).toHaveValue(/synthetic test/i);
    await page.waitForTimeout(1500);
    expect(sent.length, 'nothing sent before the human taps Send').toBe(0);
    await shot(page, 'assistant-send-message-draft');
    expect(wsUrls.every(RELAY_OK)).toBe(true);
    // Send stays on the local relay (checked above)
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.getByText('Sent.').first()).toBeVisible();
    expect(sent.length).toBeGreaterThan(0);
  });

  test('T21-3 relay down + offline states', async ({ page }, info) => {
    await page.routeWebSocket(/\/relay/, (ws) => ws.close({ code: 1011, reason: 'test: relay down' }));
    await go(page, '/messages');
    await page.waitForTimeout(4000);
    const t = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
    note(`relay-down-${info.project.name}`, t.slice(0, 300));
    await shot(page, `messages-relay-down-${info.project.name}`);
    expect.soft(t).toMatch(/connection|can.t reach|not reachable|offline|Try again/i);
    await looks(page, 'messages-relay-down', info.project.name);
  });
});

test.describe('review4 T21 first open (persona-therapist, no key yet) @review4', () => {
  test.use({ persona: 'therapist' });
  test('T21-2 first open of Messages creates the identity; 403 on provider attribute handled', async ({ page }, info) => {
    test.skip(info.project.name !== MAIN, 'once (writes a key for the synthetic persona)');
    const calls: Array<string> = [];
    page.on('response', (r) => {
      if (/\/ws\/rest\/v1\/(user|provider)\//.test(r.url()) && r.request().method() !== 'GET') calls.push(`${r.request().method()} ${r.url().replace(BASE, '')} -> ${r.status()}`);
    });
    await go(page, '/messages');
    await page.waitForTimeout(5000);
    const t = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
    note('first-open', { calls, text: t.slice(0, 400) });
    await shot(page, 'messages-first-open-therapist');
    await looks(page, 'messages-first-open', info.project.name);
    expect.soft(t).not.toMatch(/Couldn.t set up|identityFailed/i);
    await expect(page.getByRole('button', { name: 'New message' }).first()).toBeVisible();
  });
});

// ================================================================================================= probes (defect evidence)
test.describe('review4 probes @review4 @probe', () => {
  test('probe: 200 % patient header card line overlap', async ({ page }, info) => {
    await go(page, `/patient/${SHARED.uuid}/summary`);
    await doubleText(page);
    const r = await page.evaluate(() => {
      const card = [...document.querySelectorAll<HTMLElement>('main *')].find((e) => /^Test Scenario-CritK$/.test((e.textContent ?? '').trim()) && e.children.length === 0)!;
      const meta = card.nextElementSibling as HTMLElement | null;
      const cs = getComputedStyle(card);
      const b1 = card.getBoundingClientRect();
      const b2 = meta?.getBoundingClientRect();
      return { tag: card.tagName, cls: String(card.className), fs: cs.fontSize, lh: cs.lineHeight, ws: cs.whiteSpace, ov: cs.overflow, h: b1.height, sh: card.scrollHeight, nameBottom: b1.bottom, metaTop: b2?.top, metaLh: meta ? getComputedStyle(meta).lineHeight : null, metaFs: meta ? getComputedStyle(meta).fontSize : null };
    });
    note(`probe-200-header-${info.project.name}`, r);
    await shot(page, `probe-200-header-${info.project.name}`);
  });
});
test.describe('review4 probes thread @review4 @probe', () => {
  test.use({ persona: 'clinicianA' });
  test('probe: thread header position after open', async ({ page }, info) => {
    await go(page, '/messages');
    await page.getByRole('button', { name: /^Test Clinician B/ }).first().click();
    await page.waitForURL(/\/messages\/[^/]+$/);
    const pos = [];
    for (const t of [200, 1500, 4000]) {
      await page.waitForTimeout(t);
      pos.push(await page.evaluate(() => ({ y: window.scrollY, vv: window.visualViewport?.offsetTop, hdr: document.querySelector('header')?.getBoundingClientRect().top, docH: document.documentElement.scrollHeight })));
    }
    note(`probe-thread-${info.project.name}`, pos);
    await shot(page, `probe-thread-${info.project.name}`);
  });
});
