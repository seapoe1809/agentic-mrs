/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * Independent ui-tester verification of BUG-0028 (desktop header panels clipped to an X) and BUG-0029 (phones
 * opened the desktop UI). Viewports are set per test (desktop, tablet, phone, Chrome "Desktop site"), so the suite
 * runs once, on the phone-360x800-light project; each test loops its own themes/viewports.
 * Index check (BUG-0029 cause 4): run `UT_INDEX_LABEL=before`, then `docker restart agenticmrs-frontend-1`
 * (inside the shared frontend lock), then `UT_INDEX_LABEL=after`; both must pass and the saved heads must match.
 * Synthetic data only (admin session, no patient data read).
 */
import { ARTIFACTS, BASE, expect, signIn, test, type Browser, type BrowserContext, type Page } from '../fixtures';
import * as fs from 'fs';
import * as path from 'path';

const ONLY = 'phone-360x800-light';
const SPA_BASE = `${BASE}/spa`;
const PILL = '#agenticmrs-phone-app-pill';
const note = (kind: string, what: string) => console.log(`UT-NOTE ${kind} ${what}`);

type Theme = 'light' | 'dark';
interface Ctx {
  context: BrowserContext;
  page: Page;
  errors: Array<string>;
}

async function open(
  browser: Browser,
  opts: { width: number; height: number; screen?: { width: number; height: number }; touch: boolean; mobile: boolean; theme: Theme; signedIn: boolean },
): Promise<Ctx> {
  const context = await browser.newContext({
    viewport: { width: opts.width, height: opts.height },
    screen: opts.screen ?? { width: opts.width, height: opts.height },
    isMobile: opts.mobile,
    hasTouch: opts.touch,
    deviceScaleFactor: opts.mobile ? 2 : 1,
    colorScheme: opts.theme,
    locale: 'en-US',
  });
  await context.addInitScript((th) => {
    try {
      window.localStorage.setItem('agenticmrs.theme', th);
    } catch {
      /* storage off */
    }
  }, opts.theme);
  if (opts.signedIn) {
    await signIn(context, 'admin');
  }
  const page = await context.newPage();
  const errors: Array<string> = [];
  page.on('pageerror', (e) => errors.push(e.message));
  return { context, page, errors };
}

async function shot(page: Page, name: string) {
  const file = path.join(ARTIFACTS, 'screens', 'bug0028-0029', `${name}.png`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await page.screenshot({ path: file });
}

/** Panel geometry + whether the panel is the topmost element at its centre and a few inner points. */
async function panelState(page: Page, selector: string) {
  return page.evaluate((sel) => {
    const panels = Array.from(document.querySelectorAll<HTMLElement>(sel)).filter((p) => {
      const r = p.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && getComputedStyle(p).visibility !== 'hidden';
    });
    const p = panels[0];
    if (!p) {
      return null;
    }
    const r = p.getBoundingClientRect();
    const pts = [
      [r.left + r.width / 2, r.top + Math.min(r.height / 2, 200)],
      [r.left + 24, r.top + 24],
      [r.right - 24, r.top + Math.min(r.height - 24, 120)],
    ];
    const onTop = pts.map(([x, y]) => {
      const hit = document.elementFromPoint(x, y);
      return Boolean(hit && (hit === p || p.contains(hit)));
    });
    const items = Array.from(p.querySelectorAll<HTMLElement>('a[href], button, [role="menuitem"]')).filter((e) => e.getBoundingClientRect().height > 0);
    return {
      x: Math.round(r.left),
      y: Math.round(r.top),
      w: Math.round(r.width),
      h: Math.round(r.height),
      onTop,
      items: items.length,
      sample: items.slice(0, 4).map((e) => (e.getAttribute('aria-label') ?? e.textContent ?? '').trim().slice(0, 40)),
    };
  }, selector);
}

// ---------------------------------------------------------------- BUG-0028
test.describe('ui-tester BUG-0028 desktop header panels @uitester @bug0028', () => {
  for (const width of [800, 1056, 1280, 1920]) {
    for (const theme of ['light', 'dark'] as const) {
      test(`${width}px ${theme}: App Menu, My Account and the left side nav open on top with items, and close`, async ({ browser }, info) => {
        test.skip(info.project.name !== ONLY, 'viewports set per test; run once');
        const height = width >= 1920 ? 1080 : 900;
        const { context, page, errors } = await open(browser, { width, height, touch: false, mobile: false, theme, signedIn: true });
        try {
          await page.goto(`${SPA_BASE}/home`);
          await expect(page, 'desktop stays on stock O3').toHaveURL(/\/spa\/home/, { timeout: 45_000 });
          const header = page.locator('.cds--header');
          await header.waitFor({ timeout: 45_000 });
          await page.waitForTimeout(1_500);
          await expect(page.locator(PILL), 'no Phone app pill on desktop').toHaveCount(0);

          const panelsChecked: Array<string> = [];
          for (const name of [/^App Menu$/i, /^(My Account|User menu|Users)$/i]) {
            const trigger = header.getByRole('button', { name }).first();
            await expect(trigger, `${name} trigger`).toBeVisible();
            await trigger.click();
            await page.waitForTimeout(500);
            const st = await panelState(page, '.cds--header-panel--expanded');
            note(`bug0028-${width}-${theme}-${name.source}`, JSON.stringify(st));
            expect(st, `${name} panel opens`).not.toBeNull();
            expect.soft(st!.h, `${name} panel taller than the header (not clipped)`).toBeGreaterThan(120);
            expect.soft(st!.w, `${name} panel width`).toBeGreaterThan(120);
            expect.soft(st!.onTop, `${name} panel is topmost (elementFromPoint)`).toEqual([true, true, true]);
            expect.soft(st!.items, `${name} panel has items`).toBeGreaterThan(0);
            await shot(page, `bug0028-${width}-${theme}-${name.source.replace(/[^A-Za-z]/g, '')}`);
            await trigger.click();
            await page.waitForTimeout(400);
            expect.soft(await panelState(page, '.cds--header-panel--expanded'), `${name} panel closes`).toBeNull();
            panelsChecked.push(name.source);
          }

          // Left side nav: Carbon shows the hamburger below the lg breakpoint (1056); above it the nav is not a
          // header menu, so only check it where the trigger is visible.
          const menuTrigger = header.locator('.cds--header__menu-trigger');
          const hasTrigger = (await menuTrigger.count()) > 0 && (await menuTrigger.first().isVisible());
          note(`bug0028-${width}-${theme}-sidenav-trigger`, String(hasTrigger));
          if (width < 1056) {
            expect(hasTrigger, 'small screens have the left menu trigger').toBe(true);
          }
          if (hasTrigger) {
            await menuTrigger.first().click();
            await page.waitForTimeout(500);
            const st = await panelState(page, '.cds--side-nav--expanded, .cds--side-nav__navigation.cds--side-nav--expanded, nav.cds--side-nav');
            note(`bug0028-${width}-${theme}-sidenav`, JSON.stringify(st));
            expect(st, 'left side nav opens').not.toBeNull();
            expect.soft(st!.h, 'left nav is not sized to the header pill (was 16 px)').toBeGreaterThan(height * 0.5);
            expect.soft(st!.w, 'left nav width').toBeGreaterThanOrEqual(200);
            expect.soft(st!.onTop.slice(0, 2), 'left nav is topmost (elementFromPoint)').toEqual([true, true]);
            expect.soft(st!.items, 'left nav has links').toBeGreaterThan(0);
            await shot(page, `bug0028-${width}-${theme}-sidenav`);
            await menuTrigger.first().click();
            await page.waitForTimeout(400);
            const closed = await page.evaluate(() =>
              Array.from(document.querySelectorAll<HTMLElement>('.cds--side-nav--expanded')).every((n) => n.getBoundingClientRect().width < 100),
            );
            expect.soft(closed, 'left nav closes').toBe(true);
          }
          expect.soft(errors, 'no page errors').toEqual([]);
          expect(panelsChecked.length).toBe(2);
        } finally {
          await context.close();
        }
      });
    }
  }
});

// ---------------------------------------------------------------- BUG-0029
const PHONES = [
  { name: 'pixel7', width: 412, height: 839, screen: { width: 412, height: 915 } },
  { name: '390x844', width: 390, height: 844 },
  { name: '360x800', width: 360, height: 800 },
];

test.describe('ui-tester BUG-0029 phones land on the phone app @uitester @bug0029', () => {
  for (const ph of PHONES) {
    test(`${ph.name}: logged out -> app login; signed in home + home/service-queues -> app`, async ({ browser }, info) => {
      test.skip(info.project.name !== ONLY, 'viewports set per test; run once');
      const out = await open(browser, { width: ph.width, height: ph.height, screen: ph.screen, touch: true, mobile: true, theme: 'light', signedIn: false });
      try {
        await out.page.goto(`${SPA_BASE}/home`);
        await expect(out.page).toHaveURL(/\/spa\/agenticmrs\/login/, { timeout: 45_000 });
        await out.page.goto(`${SPA_BASE}/login`);
        await expect(out.page).toHaveURL(/\/spa\/agenticmrs\/login/, { timeout: 45_000 });
        await expect(out.page.locator(PILL)).toHaveCount(0);
        expect.soft(out.errors, 'no page errors (logged out)').toEqual([]);
      } finally {
        await out.context.close();
      }
      const inn = await open(browser, { width: ph.width, height: ph.height, screen: ph.screen, touch: true, mobile: true, theme: 'dark', signedIn: true });
      try {
        for (const p of ['/home', '/home/service-queues']) {
          await inn.page.goto(`${SPA_BASE}${p}`);
          await expect(inn.page, `${p} lands on the app`).toHaveURL(/\/spa\/agenticmrs\/today/, { timeout: 45_000 });
          await inn.page.locator('[data-amrs-shell-root], main').first().waitFor({ timeout: 30_000 });
          await expect(inn.page.locator(PILL), 'no pill inside the app').toHaveCount(0);
        }
        await shot(inn.page, `bug0029-${ph.name}-today`);
        expect.soft(inn.errors, 'no page errors (signed in)').toEqual([]);
      } finally {
        await inn.context.close();
      }
    });
  }

  test('Chrome "Desktop site" mode (980 px viewport, touch, short side 412) lands on the app', async ({ browser }, info) => {
    test.skip(info.project.name !== ONLY, 'viewports set per test; run once');
    const c = await open(browser, { width: 980, height: 2014, screen: { width: 412, height: 915 }, touch: true, mobile: true, theme: 'light', signedIn: true });
    try {
      await c.page.goto(`${SPA_BASE}/home/service-queues`);
      const env = await c.page.evaluate(() => ({ w: window.innerWidth, sw: screen.width, sh: screen.height, coarse: matchMedia('(pointer: coarse)').matches }));
      note('bug0029-desktop-site-env', JSON.stringify(env));
      expect(env.w, 'emulated viewport is above the 671 px phone limit').toBeGreaterThan(671);
      expect(Math.min(env.sw, env.sh)).toBeLessThanOrEqual(671);
      expect(env.coarse, 'touch screen (pointer: coarse)').toBe(true);
      await expect(c.page).toHaveURL(/\/spa\/agenticmrs\/today/, { timeout: 45_000 });
      expect.soft(c.errors, 'no page errors').toEqual([]);
    } finally {
      await c.context.close();
    }
  });

  for (const theme of ['light', 'dark'] as const) {
    test(`Full system -> desktop with "Phone app" pill (bottom-left, >= 48 px) -> tap -> app (${theme})`, async ({ browser }, info) => {
      test.skip(info.project.name !== ONLY, 'viewports set per test; run once');
      const c = await open(browser, { width: 390, height: 844, touch: true, mobile: true, theme, signedIn: true });
      const { page } = c;
      try {
        await page.goto(`${SPA_BASE}/agenticmrs/today`);
        await page.locator('[data-amrs-shell-root], main').first().waitFor({ timeout: 45_000 });
        await page.getByRole('button', { name: /^Account menu/ }).click();
        await page.getByRole('menuitem', { name: 'Full system (full desktop view)' }).click();
        await expect(page).toHaveURL(/\/spa\/home/, { timeout: 45_000 });
        await page.waitForTimeout(2_000);
        expect(page.url(), 'opt-out holds: not bounced back to the app').not.toMatch(/\/spa\/agenticmrs\//);
        const pill = page.locator(PILL);
        await expect(pill).toBeVisible({ timeout: 20_000 });
        await expect(pill).toHaveAccessibleName('Back to the phone app');
        const box = (await pill.boundingBox())!;
        note(`bug0029-pill-${theme}`, JSON.stringify(box));
        expect.soft(box.height, 'pill >= 48 px tall').toBeGreaterThanOrEqual(48);
        expect.soft(box.width, 'pill >= 48 px wide').toBeGreaterThanOrEqual(48);
        expect.soft(box.x, 'pill on the left').toBeLessThan(40);
        expect.soft(box.y + box.height, 'pill at the bottom').toBeGreaterThan(844 - 60);
        const top = await page.evaluate((sel) => {
          const el = document.querySelector(sel)!;
          const r = el.getBoundingClientRect();
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return hit === el || el.contains(hit);
        }, PILL);
        expect.soft(top, 'pill is on top').toBe(true);
        await shot(page, `bug0029-fullsystem-pill-${theme}`);
        await pill.tap();
        await expect(page).toHaveURL(/\/spa\/agenticmrs\/today/, { timeout: 45_000 });
        const flag = await page.evaluate(() => sessionStorage.getItem('agenticmrs.desktopView'));
        expect.soft(flag, 'opt-out cleared').toBeNull();
        // After the pill the redirect is on again: stock home goes back to the app.
        await page.goto(`${SPA_BASE}/home/service-queues`);
        await expect(page).toHaveURL(/\/spa\/agenticmrs\/today/, { timeout: 45_000 });
        expect.soft(c.errors, 'no page errors').toEqual([]);
      } finally {
        await c.context.close();
      }
    });
  }

  for (const dev of [
    { name: 'tablet-800', width: 800, height: 1280, touch: true, mobile: true },
    { name: 'laptop-1280', width: 1280, height: 800, touch: false, mobile: false },
  ]) {
    test(`${dev.name} stays on the desktop, no pill`, async ({ browser }, info) => {
      test.skip(info.project.name !== ONLY, 'viewports set per test; run once');
      const out = await open(browser, { ...dev, theme: 'light', signedIn: false });
      try {
        await out.page.goto(`${SPA_BASE}/login`);
        await out.page.waitForTimeout(3_000);
        expect(out.page.url()).not.toMatch(/\/spa\/agenticmrs\//);
        await expect(out.page.locator(PILL)).toHaveCount(0);
      } finally {
        await out.context.close();
      }
      const c = await open(browser, { ...dev, theme: 'dark', signedIn: true });
      try {
        for (const p of ['/home', '/home/service-queues']) {
          await c.page.goto(`${SPA_BASE}${p}`);
          await c.page.locator('.cds--header').waitFor({ timeout: 45_000 });
          await c.page.waitForTimeout(2_000);
          expect(c.page.url(), `${p} stays desktop`).toMatch(/\/spa\/home/);
          await expect(c.page.locator(PILL), 'no pill').toHaveCount(0);
        }
        expect.soft(c.errors, 'no page errors').toEqual([]);
      } finally {
        await c.context.close();
      }
    });
  }

  test('served index.html <head>: charset + importmap intact, redirect script alone on its line (run before/after a frontend restart)', async ({ request }, info) => {
    test.skip(info.project.name !== ONLY, 'no viewport; run once');
    const label = process.env.UT_INDEX_LABEL ?? 'now';
    const r = await request.get(`${SPA_BASE}/index.html`, { headers: { 'Cache-Control': 'no-cache' } });
    expect(r.ok()).toBeTruthy();
    const html = await r.text();
    const head = html.slice(0, html.indexOf('</head>') + 7);
    const file = path.join(ARTIFACTS, `bug0029-index-head-${label}.html`);
    fs.mkdirSync(ARTIFACTS, { recursive: true });
    fs.writeFileSync(file, head);
    expect(head.indexOf('</head>'), '</head> present').toBeGreaterThan(0);
    expect(head, 'meta charset in <head>').toMatch(/<meta charset=["']?utf-8/i);
    expect(head, 'importmap in <head>').toMatch(/importmap/i);
    const lines = head.split('\n');
    const redirect = lines.filter((l) => l.includes('agenticmrs-phone-redirect'));
    expect(redirect.length, 'redirect script injected exactly once').toBe(1);
    expect(redirect[0].trim(), 'redirect script alone on its line').toMatch(/^<script src="\/openmrs\/spa\/agenticmrs-phone-redirect\.js\?v=[0-9a-f]+"><\/script>$/);
    const iRedirect = head.indexOf('agenticmrs-phone-redirect');
    expect(iRedirect, 'redirect script is first in <head>').toBeLessThan(head.indexOf('importmap'));
    note(`bug0029-index-${label}`, JSON.stringify({ lines: lines.length, bytes: head.length }));
    const other = path.join(ARTIFACTS, `bug0029-index-head-${label === 'after' ? 'before' : 'after'}.html`);
    if (label === 'after' && fs.existsSync(other)) {
      const before = fs.readFileSync(other, 'utf8');
      expect(head, 'head identical before and after the frontend restart').toBe(before);
    }
  });
});

// ---------------------------------------------------------------- BUG-0028 follow-up: rest of the header (2026-12-07)
test.describe('ui-tester BUG-0028 header did not regress (glass, location picker, search, tablet widths) @uitester @bug0028', () => {
  for (const width of [800, 1280]) {
    for (const theme of ['light', 'dark'] as const) {
      test(`${width}px ${theme}: glass pill header, location picker and patient search work on top`, async ({ browser }, info) => {
        test.skip(info.project.name !== ONLY, 'viewports set per test; run once');
        const { context, page, errors } = await open(browser, { width, height: 900, touch: false, mobile: false, theme, signedIn: true });
        try {
          await page.goto(`${SPA_BASE}/home`);
          const header = page.locator('.cds--header');
          await header.waitFor({ timeout: 45_000 });
          await page.waitForTimeout(1_500);
          // Glass look: pill header, blur on ::before (not on the header, which would trap fixed children), and
          // overflow visible so the panels are not clipped.
          const glass = await page.evaluate(() => {
            const h = document.querySelector<HTMLElement>('.cds--header')!;
            const cs = getComputedStyle(h);
            const b = getComputedStyle(h, '::before') as CSSStyleDeclaration & { webkitBackdropFilter?: string };
            const r = h.getBoundingClientRect();
            return {
              overflow: cs.overflow,
              headerBlur: cs.backdropFilter,
              headerBg: cs.backgroundColor,
              radius: parseFloat(cs.borderRadius),
              beforeBlur: b.backdropFilter || b.webkitBackdropFilter || '',
              beforeBg: b.backgroundColor,
              beforeRadius: parseFloat(b.borderRadius),
              h: Math.round(r.height),
              x: Math.round(r.left),
              y: Math.round(r.top),
            };
          });
          note(`bug0028-glass-${width}-${theme}`, JSON.stringify(glass));
          expect.soft(glass.overflow, 'header overflow visible (panels not clipped)').toBe('visible');
          expect.soft(glass.headerBlur, 'no backdrop-filter on the header itself').toBe('none');
          expect.soft(glass.headerBg, 'header itself transparent').toBe('rgba(0, 0, 0, 0)');
          expect.soft(glass.radius, 'header is a pill').toBeGreaterThanOrEqual(24);
          expect.soft(glass.beforeBlur, 'glass blur on ::before').toMatch(/blur\(/);
          expect.soft(glass.beforeBg, 'translucent glass background').toMatch(/rgba\(.*, 0?\.\d+\)/);
          expect.soft(glass.beforeRadius, '::before follows the pill').toBeGreaterThanOrEqual(24);
          expect.soft(glass.h, 'header 48 px').toBe(48);
          expect.soft(glass.x, 'floating pill inset from the left').toBeGreaterThan(0);
          expect.soft(glass.y, 'floating pill inset from the top').toBeGreaterThan(0);

          // Location picker: stock O3 navigates to the login/location chooser (a page, not a panel); it must list
          // locations with the current one selected, and Back returns to the desktop home.
          const loc = header.getByRole('button', { name: 'Change location' });
          await expect(loc).toBeVisible();
          const current = ((await loc.textContent()) ?? '').trim();
          expect(current, 'current location shown in the header').not.toBe('');
          await loc.click();
          await expect(page, 'location chooser opens').toHaveURL(/\/spa\/login\/location/, { timeout: 30_000 });
          const radios = page.getByRole('radio');
          await expect(radios.first(), 'location chooser lists locations').toBeVisible({ timeout: 30_000 });
          expect.soft(await radios.count(), 'several locations').toBeGreaterThan(1);
          await expect.soft(page.getByRole('radio', { name: current }), 'current location preselected').toBeChecked();
          expect(page.url(), 'desktop chooser, not the phone login').not.toMatch(/\/spa\/agenticmrs\//);
          await shot(page, `bug0028-header-location-${width}-${theme}`);
          await page.goBack();
          await page.locator('.cds--header').waitFor({ timeout: 45_000 });
          await page.waitForTimeout(1_000);

          // Patient search: opens an input on top, accepts typing, closes.
          const search = page.locator('.cds--header').getByRole('button', { name: /Search patient/i });
          await expect(search).toBeVisible();
          await search.click();
          const input = page.getByRole('searchbox').or(page.locator('input[type="search"], input[placeholder*="earch" i]')).first();
          await expect(input, 'search input appears').toBeVisible({ timeout: 15_000 });
          await input.fill('zz');
          await expect(input).toHaveValue('zz');
          const sOnTop = await input.evaluate((el) => {
            const r = el.getBoundingClientRect();
            const hit = document.elementFromPoint(r.left + Math.min(r.width / 2, 60), r.top + r.height / 2);
            return Boolean(hit && (hit === el || el.contains(hit) || hit.contains(el)));
          });
          expect.soft(sOnTop, 'search input on top').toBe(true);
          await shot(page, `bug0028-header-search-${width}-${theme}`);
          expect.soft(errors, 'no page errors').toEqual([]);
        } finally {
          await context.close();
        }
      });
    }
  }

  // Other tablet sizes where Carbon shows the hamburger (< 1056 px), portrait and landscape.
  for (const vp of [
    { width: 768, height: 1024 },
    { width: 1024, height: 768 },
    { width: 672, height: 900 },
  ]) {
    test(`tablet ${vp.width}x${vp.height}: left side menu (hamburger or permanent) full height on top with links`, async ({ browser }, info) => {
      test.skip(info.project.name !== ONLY, 'viewports set per test; run once');
      const { context, page, errors } = await open(browser, { ...vp, touch: false, mobile: false, theme: 'dark', signedIn: true });
      try {
        await page.goto(`${SPA_BASE}/home`);
        const header = page.locator('.cds--header');
        await header.waitFor({ timeout: 45_000 });
        await page.waitForTimeout(1_500);
        expect(page.url(), 'stays desktop').toMatch(/\/spa\/home/);
        const trigger = header.locator('.cds--header__menu-trigger').first();
        if (vp.width >= 1024) {
          // O3 switches to its desktop layout at 1024 px: the left nav is a permanent column, no hamburger.
          await expect(trigger, 'no hamburger in the O3 desktop layout').toHaveCount(0);
          const st = await panelState(page, 'nav.cds--side-nav, .cds--side-nav');
          note(`bug0028-tablet-${vp.width}x${vp.height}`, JSON.stringify(st));
          expect(st, 'permanent left nav visible').not.toBeNull();
          expect.soft(st!.h, 'left nav full height').toBeGreaterThan(vp.height * 0.8);
          expect.soft(st!.onTop.slice(0, 2), 'left nav on top').toEqual([true, true]);
          expect.soft(st!.items, 'left nav has links').toBeGreaterThan(0);
          await shot(page, `bug0028-tablet-${vp.width}x${vp.height}-sidenav`);
          expect.soft(errors, 'no page errors').toEqual([]);
          return;
        }
        await expect(trigger, 'hamburger visible below 1024 px').toBeVisible();
        await expect(trigger).toHaveAccessibleName(/menu/i);
        await trigger.click();
        await page.waitForTimeout(500);
        const st = await panelState(page, '.cds--side-nav--expanded, nav.cds--side-nav');
        note(`bug0028-tablet-${vp.width}x${vp.height}`, JSON.stringify(st));
        expect(st, 'left nav opens').not.toBeNull();
        expect.soft(st!.h, 'left nav full height').toBeGreaterThan(vp.height * 0.8);
        expect.soft(st!.onTop.slice(0, 2), 'left nav on top').toEqual([true, true]);
        expect.soft(st!.items, 'left nav has links').toBeGreaterThan(0);
        await shot(page, `bug0028-tablet-${vp.width}x${vp.height}-sidenav`);
        await trigger.click();
        await page.waitForTimeout(400);
        const closed = await page.evaluate(() =>
          Array.from(document.querySelectorAll<HTMLElement>('.cds--side-nav--expanded')).every((n) => n.getBoundingClientRect().width < 100),
        );
        expect.soft(closed, 'left nav closes').toBe(true);
        expect.soft(errors, 'no page errors').toEqual([]);
      } finally {
        await context.close();
      }
    });
  }
});

// ---------------------------------------------------------------- BUG-0029 follow-up (2026-12-07)
const IPHONE13_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 15_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/15.0 Mobile/15E148 Safari/604.1';

test.describe('ui-tester BUG-0029 follow-up (spa root, iPhone 13, pill contrast, no errors) @uitester @bug0029', () => {
  for (const ph of [
    { name: 'pixel7', width: 412, height: 839, screen: { width: 412, height: 915 } },
    { name: 'iphone13', width: 390, height: 664, screen: { width: 390, height: 844 }, ua: IPHONE13_UA },
    { name: '360x800', width: 360, height: 800 },
  ]) {
    test(`${ph.name}: signed in /spa/ and /spa land on the app; signed out /spa/ -> app login`, async ({ browser }, info) => {
      test.skip(info.project.name !== ONLY, 'viewports set per test; run once');
      for (const signedIn of [false, true]) {
        const context = await browser.newContext({
          viewport: { width: ph.width, height: ph.height },
          screen: ph.screen ?? { width: ph.width, height: ph.height },
          isMobile: true,
          hasTouch: true,
          deviceScaleFactor: 3,
          userAgent: ph.ua,
          locale: 'en-US',
        });
        if (signedIn) {
          await signIn(context, 'admin');
        }
        const page = await context.newPage();
        const errors: Array<string> = [];
        page.on('pageerror', (e) => errors.push(e.message));
        try {
          for (const p of ['/', '']) {
            await page.goto(`${SPA_BASE}${p}`);
            await expect(page, `${signedIn ? 'signed in' : 'signed out'} /spa${p}`).toHaveURL(
              signedIn ? /\/spa\/agenticmrs\/today/ : /\/spa\/agenticmrs\/login/,
              { timeout: 45_000 },
            );
          }
          if (signedIn) {
            await page.goto(`${SPA_BASE}/home`);
            await expect(page).toHaveURL(/\/spa\/agenticmrs\/today/, { timeout: 45_000 });
          }
          await page.waitForTimeout(1_000);
          await expect(page.locator(PILL), 'no pill inside the app').toHaveCount(0);
          expect.soft(errors, 'no page errors').toEqual([]);
        } finally {
          await context.close();
        }
      }
    });
  }

  for (const theme of ['light', 'dark'] as const) {
    test(`Phone app pill is legible and keyboard reachable (${theme})`, async ({ browser }, info) => {
      test.skip(info.project.name !== ONLY, 'viewports set per test; run once');
      const c = await open(browser, { width: 360, height: 800, touch: true, mobile: true, theme, signedIn: true });
      try {
        await c.page.goto(`${SPA_BASE}/agenticmrs/today`);
        await c.page.locator('[data-amrs-shell-root], main').first().waitFor({ timeout: 45_000 });
        await c.page.evaluate(() => sessionStorage.setItem('agenticmrs.desktopView', '1'));
        await c.page.goto(`${SPA_BASE}/home/service-queues`);
        const pill = c.page.locator(PILL);
        await expect(pill).toBeVisible({ timeout: 30_000 });
        await expect(pill).toHaveText('Phone app');
        await expect(pill).toHaveAccessibleName('Back to the phone app');
        const colours = await pill.evaluate((el) => {
          const cs = getComputedStyle(el);
          const lum = (s: string) => {
            const [r, g, b] = (s.match(/\d+(\.\d+)?/g) ?? ['0', '0', '0']).slice(0, 3).map((v) => {
              const c = Number(v) / 255;
              return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
            });
            return 0.2126 * r + 0.7152 * g + 0.0722 * b;
          };
          const a = lum(cs.color);
          const b = lum(cs.backgroundColor);
          return { fg: cs.color, bg: cs.backgroundColor, ratio: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05), tag: el.tagName, z: cs.zIndex };
        });
        note(`bug0029-pill-contrast-${theme}`, JSON.stringify(colours));
        expect.soft(colours.tag, 'native button').toBe('BUTTON');
        expect.soft(colours.ratio, 'text contrast >= 4.5:1 (WCAG AA)').toBeGreaterThanOrEqual(4.5);
        await pill.focus();
        await expect(pill, 'focusable').toBeFocused();
        await c.page.keyboard.press('Enter');
        await expect(c.page, 'Enter on the pill returns to the app').toHaveURL(/\/spa\/agenticmrs\/today/, { timeout: 45_000 });
        expect.soft(c.errors, 'no page errors').toEqual([]);
      } finally {
        await c.context.close();
      }
    });
  }

  for (const dev of [
    { name: 'tablet-800', width: 800, height: 1280, touch: true, mobile: true },
    { name: 'laptop-1280', width: 1280, height: 800, touch: false, mobile: false },
  ]) {
    test(`${dev.name}: /spa/ root stays desktop, no pill, no page errors signed out or in`, async ({ browser }, info) => {
      test.skip(info.project.name !== ONLY, 'viewports set per test; run once');
      for (const signedIn of [false, true]) {
        const c = await open(browser, { ...dev, theme: 'light', signedIn });
        try {
          await c.page.goto(`${SPA_BASE}/`);
          await c.page.waitForTimeout(4_000);
          expect(c.page.url(), 'not the phone app').not.toMatch(/\/spa\/agenticmrs\//);
          await expect(c.page.locator(PILL)).toHaveCount(0);
          expect.soft(c.errors, `no page errors (${signedIn ? 'signed in' : 'signed out'})`).toEqual([]);
        } finally {
          await c.context.close();
        }
      }
    });
  }
});

// ---------------------------------------------------------------- BUG-0030: header actions on a phone in Full system
/** Every visible header action: inside the viewport and hit-testable at its centre. */
async function headerActions(page: Page) {
  return page.evaluate(() => {
    const vw = window.innerWidth;
    // Header bar controls only (not the contents of the App Menu / My Account panels or the side nav).
    return Array.from(document.querySelectorAll<HTMLElement>('.cds--header button, .cds--header a'))
      .filter((b) => !b.closest('.cds--header-panel, .cds--side-nav'))
      .filter((b) => {
        const r = b.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && getComputedStyle(b).visibility !== 'hidden';
      })
      .map((b) => {
        const r = b.getBoundingClientRect();
        const hit = document.elementFromPoint(Math.min(Math.max(r.left + r.width / 2, 0), vw - 1), r.top + r.height / 2);
        return {
          name: (b.getAttribute('aria-label') ?? b.textContent ?? '').trim().slice(0, 30),
          left: Math.round(r.left),
          right: Math.round(r.right),
          w: Math.round(r.width),
          onScreen: r.left >= 0 && r.right <= vw,
          hit: Boolean(hit && (hit === b || b.contains(hit))),
        };
      });
  });
}

const noHScroll = (page: Page) =>
  page.evaluate(() => ({
    sw: document.documentElement.scrollWidth,
    bw: document.body.scrollWidth,
    vw: window.innerWidth,
  }));

test.describe('ui-tester BUG-0030 phone Full system header reachability @uitester @bug0030', () => {
  test('390px Full system: every header action is inside the viewport and hit-testable', async ({ browser }, info) => {
    test.skip(info.project.name !== ONLY, 'viewports set per test; run once');
    const c = await open(browser, { width: 390, height: 844, touch: true, mobile: true, theme: 'light', signedIn: true });
    try {
      await c.context.addInitScript(() => sessionStorage.setItem('agenticmrs.desktopView', '1'));
      await c.page.goto(`${SPA_BASE}/home/service-queues`);
      await c.page.locator('.cds--header').waitFor({ timeout: 45_000 });
      await c.page.waitForTimeout(2_000);
      const off = await c.page.evaluate(() =>
        ['Open menu', 'Change location', 'Search patient', 'My Account', 'App Menu'].filter((n) => {
          const b = document.querySelector<HTMLElement>(`.cds--header [aria-label="${n}"]`);
          if (!b) {
            return true;
          }
          const r = b.getBoundingClientRect();
          const hit = document.elementFromPoint(Math.min(r.left + r.width / 2, window.innerWidth - 1), r.top + r.height / 2);
          return r.right > window.innerWidth || !hit || !b.contains(hit);
        }),
      );
      note('bug0030-offscreen', JSON.stringify(off));
      expect(off, 'header actions off-screen').toEqual([]);
    } finally {
      await c.context.close();
    }
  });

  for (const width of [320, 360, 390, 412]) {
    for (const theme of ['light', 'dark'] as const) {
      test(`${width}px ${theme} Full system: actions on screen, My Account -> Logout, App Menu, location chooser, logo, no h-scroll`, async ({ browser }, info) => {
        test.skip(info.project.name !== ONLY, 'viewports set per test; run once');
        test.setTimeout(150_000);
        const height = 800;
        const c = await open(browser, { width, height, touch: true, mobile: true, theme, signedIn: true });
        const { page } = c;
        try {
          await c.context.addInitScript(() => sessionStorage.setItem('agenticmrs.desktopView', '1'));
          await page.goto(`${SPA_BASE}/home/service-queues`);
          const header = page.locator('.cds--header');
          await header.waitFor({ timeout: 45_000 });
          await page.waitForTimeout(2_000);
          expect(page.url(), 'stays on stock desktop (Full system)').toMatch(/\/spa\/home/);

          const acts = await headerActions(page);
          note(`bug0030-actions-${width}-${theme}`, JSON.stringify(acts));
          const bad = acts.filter((a) => !a.onScreen || !a.hit).map((a) => `${a.name} [${a.left}-${a.right}] hit=${a.hit}`);
          expect.soft(bad, 'every visible header action fully on screen and hit-testable').toEqual([]);
          for (const n of ['Open menu', 'Change location', 'Search patient', 'My Account', 'App Menu']) {
            expect.soft(acts.some((a) => a.name === n), `${n} visible`).toBe(true);
          }
          expect.soft(acts.filter((a) => a.name !== '' && a.w < 44 && /Open menu|Change location|Search patient|My Account|App Menu/.test(a.name)).map((a) => a.name), 'touch targets >= 44 px wide').toEqual([]);

          const logo = await page.evaluate(() => {
            const a = document.querySelector<HTMLElement>('.cds--header a[class*="logoLink"]');
            const img = a?.querySelector('img');
            const r = img?.getBoundingClientRect();
            return r ? { w: Math.round(r.width), h: Math.round(r.height), left: Math.round(r.left), right: Math.round(r.right) } : null;
          });
          note(`bug0030-logo-${width}-${theme}`, JSON.stringify(logo));
          if (width >= 389) {
            expect.soft(logo && logo.w > 0 && logo.h >= 16 && logo.right <= width, 'logo visible >= 389 px').toBe(true);
          }
          const hs = await noHScroll(page);
          note(`bug0030-hscroll-${width}-${theme}`, JSON.stringify(hs));
          expect.soft(Math.max(hs.sw, hs.bw), 'no horizontal scroll').toBeLessThanOrEqual(hs.vw);
          await shot(page, `bug0030-${width}-${theme}-header`);

          // My Account -> panel with Logout on screen.
          const acct = header.getByRole('button', { name: 'My Account' });
          await acct.click();
          await page.waitForTimeout(600);
          const st = await panelState(page, '.cds--header-panel--expanded');
          note(`bug0030-account-${width}-${theme}`, JSON.stringify(st));
          expect.soft(st, 'My Account panel opens').not.toBeNull();
          const logout = page.getByRole('button', { name: /^Log ?out$/i }).or(page.getByRole('menuitem', { name: /^Log ?out$/i })).first();
          await expect.soft(logout, 'Logout visible').toBeVisible({ timeout: 10_000 });
          if (await logout.isVisible()) {
            const lo = await logout.evaluate((el) => {
              const r = el.getBoundingClientRect();
              const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
              return { left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom), vw: innerWidth, vh: innerHeight, hit: Boolean(hit && (hit === el || el.contains(hit))) };
            });
            note(`bug0030-logout-${width}-${theme}`, JSON.stringify(lo));
            expect.soft(lo.left >= 0 && lo.right <= lo.vw && lo.top >= 0 && lo.bottom <= lo.vh, 'Logout fully on screen').toBe(true);
            expect.soft(lo.hit, 'Logout hit-testable').toBe(true);
          }
          await shot(page, `bug0030-${width}-${theme}-account`);
          await acct.click();
          await page.waitForTimeout(400);

          // App Menu -> panel with items.
          const appMenu = header.getByRole('button', { name: 'App Menu' });
          await appMenu.click();
          await page.waitForTimeout(600);
          const am = await panelState(page, '.cds--header-panel--expanded');
          note(`bug0030-appmenu-${width}-${theme}`, JSON.stringify(am));
          expect.soft(am, 'App Menu panel opens').not.toBeNull();
          expect.soft(am?.items ?? 0, 'App Menu has items').toBeGreaterThan(0);
          expect.soft(am ? am.x >= 0 && am.x + am.w <= width : false, 'App Menu panel within the viewport').toBe(true);
          await shot(page, `bug0030-${width}-${theme}-appmenu`);
          await appMenu.click();
          await page.waitForTimeout(400);

          // Location pin -> chooser.
          await header.getByRole('button', { name: 'Change location' }).click();
          await expect(page, 'location chooser opens').toHaveURL(/\/spa\/login\/location/, { timeout: 30_000 });
          await expect(page.getByRole('radio').first(), 'chooser lists locations').toBeVisible({ timeout: 30_000 });
          await shot(page, `bug0030-${width}-${theme}-location`);
          expect.soft(c.errors, 'no page errors').toEqual([]);
        } finally {
          await c.context.close();
        }
      });
    }
  }

  for (const vp of [
    { width: 800, height: 1280, touch: true, mobile: true },
    { width: 1280, height: 800, touch: false, mobile: false },
  ]) {
    test(`${vp.width}px: header unchanged (location label, logo, Implementer Tools present, actions on screen)`, async ({ browser }, info) => {
      test.skip(info.project.name !== ONLY, 'viewports set per test; run once');
      const c = await open(browser, { ...vp, theme: 'light', signedIn: true });
      const { page } = c;
      try {
        await page.goto(`${SPA_BASE}/home`);
        await page.locator('.cds--header').waitFor({ timeout: 45_000 });
        await page.waitForTimeout(2_000);
        const acts = await headerActions(page);
        note(`bug0030-wide-${vp.width}`, JSON.stringify(acts));
        expect.soft(acts.some((a) => a.name === 'Implementer Tools'), 'Implementer Tools present').toBe(true);
        expect.soft(acts.filter((a) => !a.onScreen || !a.hit).map((a) => a.name), 'actions on screen').toEqual([]);
        const st = await page.evaluate(() => {
          const t = document.querySelector<HTMLElement>('.cds--header [class*="currentLocationText"]');
          const img = document.querySelector<HTMLElement>('.cds--header a[class*="logoLink"] img');
          return {
            loc: t ? getComputedStyle(t).display !== 'none' && t.getBoundingClientRect().width > 0 : false,
            logoH: img ? Math.round(img.getBoundingClientRect().height) : 0,
          };
        });
        note(`bug0030-wide-${vp.width}-st`, JSON.stringify(st));
        expect.soft(st.loc, 'location label shown').toBe(true);
        expect.soft(st.logoH, 'logo shown at full size').toBeGreaterThan(22);
        await shot(page, `bug0030-wide-${vp.width}`);
      } finally {
        await c.context.close();
      }
    });
  }
});

// ---------------------------------------------------------------- BUG-0031 (open): Logout text invisible in My Account
const contrast = (fg: string, bg: string) => {
  const lum = (c: string) => {
    const [r, g, b] = (c.match(/\d+(\.\d+)?/g) ?? ['0', '0', '0']).slice(0, 3).map((v) => {
      const s = Number(v) / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [a, b] = [lum(fg), lum(bg)].sort((x, y) => y - x);
  return (a + 0.05) / (b + 0.05);
};

test.describe('ui-tester BUG-0031 My Account Logout legible @uitester @bug0031', () => {
  for (const vp of [
    { width: 390, height: 844, touch: true, mobile: true },
    { width: 1280, height: 800, touch: false, mobile: false },
  ]) {
   for (const theme of ['light', 'dark'] as const) {
    test(`${vp.width}px ${theme}: Logout label contrast >= 4.5:1`, async ({ browser }, info) => {
      test.skip(info.project.name !== ONLY, 'viewports set per test; run once');
      const c = await open(browser, { ...vp, theme, signedIn: true });
      try {
        await c.context.addInitScript(() => sessionStorage.setItem('agenticmrs.desktopView', '1'));
        await c.page.goto(`${SPA_BASE}/home/service-queues`);
        await c.page.locator('.cds--header').waitFor({ timeout: 45_000 });
        await c.page.waitForTimeout(1_500);
        await c.page.locator('.cds--header').getByRole('button', { name: 'My Account' }).click();
        const lo = c.page.getByRole('button', { name: /^Log ?out$/i }).first();
        await expect(lo).toBeVisible();
        const col = await lo.evaluate((el) => {
          let p: Element | null = el;
          let bg = 'rgba(0, 0, 0, 0)';
          while (p && /rgba\(0, 0, 0, 0\)|transparent/.test(bg)) {
            bg = getComputedStyle(p).backgroundColor;
            p = p.parentElement;
          }
          return { fg: getComputedStyle(el).color, bg };
        });
        const ratio = contrast(col.fg, col.bg);
        note(`bug0031-${vp.width}-${theme}`, JSON.stringify({ ...col, ratio: ratio.toFixed(2) }));
        await shot(c.page, `bug0031-verify-${vp.width}-${theme}`);
        expect(ratio, 'Logout label contrast').toBeGreaterThanOrEqual(4.5);
      } finally {
        await c.context.close();
      }
    });
   }
  }
});

// ---------------------------------------------------------------- BUG-0032 (open): Phone app pill covers page content at max scroll
test.describe('ui-tester BUG-0032 Phone app pill does not cover content @uitester @bug0032', () => {
  for (const [w, h] of [[390, 844], [360, 800]] as const) {
  test(`${w}px Full system service-queues: nothing tappable under the pill when scrolled to the end`, async ({ browser }, info) => {
    test.skip(info.project.name !== ONLY, 'viewports set per test; run once');
    const c = await open(browser, { width: w, height: h, touch: true, mobile: true, theme: 'light', signedIn: true });
    try {
      await c.context.addInitScript(() => sessionStorage.setItem('agenticmrs.desktopView', '1'));
      await c.page.goto(`${SPA_BASE}/home/service-queues`);
      await c.page.locator(PILL).waitFor({ timeout: 45_000 });
      await c.page.waitForTimeout(3_000);
      const covered = await c.page.evaluate(async (sel) => {
        const pill = document.querySelector<HTMLElement>(sel)!;
        document.scrollingElement!.scrollTop = 1e6;
        await new Promise((r) => setTimeout(r, 800));
        const pr = pill.getBoundingClientRect();
        pill.style.visibility = 'hidden';
        const out = new Set<string>();
        for (let x = pr.left + 4; x < pr.right; x += 8) {
          for (let y = pr.top + 4; y < pr.bottom; y += 8) {
            const i = (document.elementFromPoint(x, y) as HTMLElement | null)?.closest('a,button,input,select,textarea,[role=button],[role=link],[role=tab]');
            if (i) {
              out.add((i.getAttribute('aria-label') ?? i.textContent ?? '').trim().slice(0, 30));
            }
          }
        }
        pill.style.visibility = '';
        return [...out];
      }, PILL);
      note('bug0032-covered', JSON.stringify(covered));
      await shot(c.page, `bug0032-verify-${w}`);
      expect(covered, 'controls hidden under the Phone app pill at max scroll').toEqual([]);
    } finally {
      await c.context.close();
    }
  });
  }
});
