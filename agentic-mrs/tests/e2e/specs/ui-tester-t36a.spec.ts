/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * Independent ui-tester review of TASK-0036 Lane A + follow-ups (adopted and extended from the authors' smokes,
 * tests/e2e/artifacts/t36a-smoke/ and t36c-smoke/). Every project (360x800 / 390x844, light / dark):
 *  1. summary fold + header (#1), one section pattern + Care team (#9), A/B/C audit patients (read only)
 *  2. allergy severity word + icon + reactions + screen-reader text (#2), compact banner (#14): pinned, <= 64 px,
 *     severe chip, tap -> summary, under sheets, keyboard focus order, 200 % text
 *  3. latest labs (#4, one request), stale vitals (#5), episodes (#12) -> Notes ?episode= (opened + focused),
 *     Move note opens the destination group, A&P-first note preview (#17)
 *  4. patient menu groups (#13), "Sex" label, BUG-0033 links (banner back-link, View all problems)
 *  5. summary medicine actions sheet (Renew <= 2 taps to Review, Change dose, Stop confirm; no write before Sign)
 * Plus axe (serious/critical = 0), 48 px hit areas, no sideways scroll, no page / console errors, HTTP >= 400 = 0.
 * Synthea patients only; every allergy, episode, encounter and link written is voided / deleted in cleanup.
 */
import { AxeBuilder, BASE, LOCATION, REST, expect, test, type Locator, type Page } from '../fixtures';
import { assertSynthetic, identifierOf } from '../data';

const A = { uuid: '0ff1d54c-091e-4d01-9df2-ca1369f23f3e', name: 'Dennis979 Keturah238 Stiedemann542' }; // F 28 y, 2 active meds, active visit
const B = { uuid: '1292fc13-1c97-43d2-a116-0d06061c08ed', name: 'Antonio44 Angelita915 Lubowitz58' }; // F 81 y, queue
const C = { uuid: '557d1efa-b28b-4fd4-a2d3-c884aab64546', name: 'Ernie189 Fletcher87 Tremblay80' }; // M 46 y, 2 allergies, old vitals
const EPISODE_PROGRAM = 'b6a91e34-324c-4a29-b525-438fc91530c9';
const EPISODE_TITLE = 'aa0cc5aa-e955-44b4-b870-8d5e10073ce0';
const NOTE_TYPE = 'd7151f82-c1f3-4152-a605-2f9ea7414a79';
const NOTE_CONCEPT = '162169AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const VITALS_TYPE = '67a71486-1a54-468f-ac3e-7091a9a79584';
const WEIGHT = '5089AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const CLINICIAN = '240b26f9-dd88-4172-823d-4a8bfeb7841f';
const OTHER = '5622AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const SEVERE = '1500AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const ANAPHYLAXIS = '148888AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const HEADACHE = '139084AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const LINK = `${REST}/agenticmrs/episodeencounter`;
const SUB_SCREENS = ['vitals', 'results', 'orders', 'notes', 'medicines', 'visits', 'allergies', 'problems'];
const note = (kind: string, what: string) => console.log(`UT-NOTE ${kind} ${what}`);
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function axe(page: Page, what: string) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  const bad = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect.soft(bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`), `axe on ${what}`).toEqual([]);
}

async function noSideways(page: Page, what: string) {
  const r = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, w: window.innerWidth }));
  expect.soft(r.sw, `${what}: sideways scroll`).toBeLessThanOrEqual(r.w + 1);
}

/** 48 px hit area (ADR 0008): box grown by an absolute ::after, clipped by overflow ancestors. */
async function hit48(l: Locator, what: string) {
  await l.scrollIntoViewIfNeeded();
  await l.click({ trial: true });
  const r = await l.evaluate((el) => {
    const target = (el.closest('label') as HTMLElement | null) ?? (el as HTMLElement);
    const b = target.getBoundingClientRect();
    let [top, bottom, left, right] = [b.top, b.bottom, b.left, b.right];
    const a = getComputedStyle(target, '::after');
    if (a.content !== 'none' && a.position === 'absolute') {
      const px = (v: string) => (v.endsWith('px') ? parseFloat(v) : NaN);
      const [t, bo, le, ri] = [px(a.top), px(a.bottom), px(a.left), px(a.right)];
      if (!isNaN(t)) top = Math.min(top, b.top + t);
      if (!isNaN(bo)) bottom = Math.max(bottom, b.bottom - bo);
      if (!isNaN(le)) left = Math.min(left, b.left + le);
      if (!isNaN(ri)) right = Math.max(right, b.right - ri);
    }
    for (let p = target.parentElement; p; p = p.parentElement) {
      const cs = getComputedStyle(p);
      const pb = p.getBoundingClientRect();
      if (/(hidden|auto|scroll|clip)/.test(cs.overflowY)) {
        top = Math.max(top, pb.top);
        bottom = Math.min(bottom, pb.bottom);
      }
      if (/(hidden|auto|scroll|clip)/.test(cs.overflowX)) {
        left = Math.max(left, Math.min(pb.left, b.left));
        right = Math.min(right, Math.max(pb.right, b.right));
      }
    }
    return { w: Math.round(right - left), h: Math.round(bottom - top), box: `${Math.round(b.width)}x${Math.round(b.height)}` };
  });
  note('hit', `${what}: visual ${r.box}, hit ${r.w}x${r.h}`);
  expect.soft(Math.min(r.w, r.h), `${what} (visual ${r.box}, hit ${r.w}x${r.h}): 48 px hit area`).toBeGreaterThanOrEqual(47.5);
}

/** Collects HTTP >= 400 and returns the page / console errors at the end. */
function watch(page: Page) {
  const bad: Array<string> = [];
  page.on('response', (r) => r.status() >= 400 && bad.push(`${r.status()} ${r.request().method()} ${r.url().replace(/\?.*$/, '')}`));
  return bad;
}
function expectClean(app: { console: Array<string>; pageErrors: Array<string> }, bad: Array<string>) {
  const consoleErr = app.console.filter((c) => c.startsWith('error'));
  note('errors', JSON.stringify({ page: app.pageErrors, console: consoleErr, http: bad }));
  expect.soft(app.pageErrors, 'page errors').toEqual([]);
  expect.soft(consoleErr, 'console errors').toEqual([]);
  expect.soft(bad, 'HTTP >= 400').toEqual([]);
}

async function openSummary(app: { goto: (p: string) => Promise<void> }, page: Page, uuid: string) {
  await app.goto(`/patient/${uuid}/summary`);
  await expect(page.getByRole('region', { name: 'Safety alerts' })).toBeVisible();
  await expect(page.locator('[data-testid="section-skeleton"]')).toHaveCount(0, { timeout: 25_000 });
  await page.waitForTimeout(800);
}

async function bundleOf(api: { get: (u: string) => Promise<{ text: () => Promise<string> }> }) {
  return /agenticmrs-esm-agenticmrs-ui-[0-9a-f]+/.exec(await (await api.get(`${BASE}/spa/importmap.json`)).text().catch(() => ''))?.[0] ?? 'unknown';
}

/** Box of the compact banner and whether it is the top-most element at its own centre. */
async function bannerProbe(page: Page) {
  return page.evaluate(() => {
    const b = document.querySelector('[data-testid="patient-banner-compact"]');
    if (!b) return null;
    const r = b.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return { top: Math.round(r.top), h: Math.round(r.height), bottom: Math.round(r.bottom), onTop: Boolean(hit && b.contains(hit)), hitTag: hit ? `${hit.tagName}.${(hit as HTMLElement).className}`.slice(0, 80) : '' };
  });
}

test.describe('ui-tester TASK-0036 Lane A + follow-ups @uitester @t36a', () => {
  test.describe.configure({ timeout: 420_000 });

  test('#1 fold + header, #9 section pattern + Care team on A / B / C (read only)', async ({ app, page, api }, info) => {
    [A, B, C].forEach(assertSynthetic);
    note('bundle', await bundleOf(api));
    const bad = watch(page);
    for (const [key, p] of [['A', A], ['C', C], ['B', B]] as const) {
      await openSummary(app, page, p.uuid);
      // bar title, no duplicate name
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Patient summary');
      const nameHead = page.getByRole('heading', { level: 2, name: p.name });
      await expect(nameHead).toBeVisible();
      expect.soft(await page.getByText(p.name, { exact: true }).count(), `${key}: name shown once`).toBe(1);
      const m = await page.evaluate((name) => {
        const r = (el: Element | null | undefined) => (el ? el.getBoundingClientRect() : undefined);
        const h2 = [...document.querySelectorAll('h2')].find((h) => h.textContent?.trim() === name);
        const card = h2?.closest('[class*="fullCard"]') ?? h2?.closest('header');
        const tab = r(document.querySelector('nav[aria-label="Patient navigation"]'));
        const safety = document.querySelector('section[aria-labelledby="amrs-safety-heading"]') as HTMLElement | null;
        const vitals = r(document.getElementById('amrs-vitals-heading'));
        const medsLis = [...document.querySelectorAll('#amrs-meds li')].slice(0, 3).map((e) => Math.round(e.getBoundingClientRect().bottom));
        const medsEmpty = document.querySelector('#amrs-meds p');
        const crit = [...(safety?.querySelectorAll('*') ?? [])].find((e) => /^(No critical results|Critical results)/.test(e.textContent?.trim() ?? '') && e.children.length === 0);
        const allergy = [...(safety?.querySelectorAll('h3, li') ?? [])].find((e) => /allerg/i.test(e.textContent ?? ''));
        return {
          headerH: card ? Math.round(card.getBoundingClientRect().height) : -1,
          // TASK-0041 #4/#10: one 48 px "Problems" / "Programs" line per kind in the header card (by design)
          headLines: card ? card.querySelectorAll('[aria-label^="Problems:"], [aria-label^="Programs:"]').length : 0,
          tabTop: tab ? Math.round(tab.top) : window.innerHeight,
          safetyBottom: safety ? Math.round(safety.getBoundingClientRect().bottom) : -1,
          allergyText: allergy?.textContent?.trim().slice(0, 80) ?? null,
          allergyBottom: allergy ? Math.round(allergy.getBoundingClientRect().bottom) : 9999,
          critText: crit?.textContent?.trim().slice(0, 60) ?? null,
          critBottom: crit ? Math.round(crit.getBoundingClientRect().bottom) : 9999,
          medsBottoms: medsLis,
          medsEmpty: medsEmpty?.textContent?.trim() ?? null,
          medsEmptyBottom: medsEmpty ? Math.round(medsEmpty.getBoundingClientRect().bottom) : 9999,
          vitalsHeadBottom: vitals ? Math.round(vitals.bottom) : 9999,
          scrollY: window.scrollY,
        };
      }, p.name);
      note(`fold-${key}`, JSON.stringify(m));
      await app.shot(`ut36a-fold-${key}-${info.project.name}`);
      expect(m.scrollY).toBe(0);
      if (key !== 'B') expect.soft(m.headerH, `${key}: header <= 170 px + 52 px per Problems/Programs line`).toBeLessThanOrEqual(170 + 52 * m.headLines);
      expect.soft(m.allergyText, `${key}: allergy state shown`).not.toBeNull();
      expect.soft(m.allergyBottom, `${key}: allergy state above the tab bar`).toBeLessThanOrEqual(m.tabTop);
      expect.soft(m.critText, `${key}: critical-results line`).not.toBeNull();
      expect.soft(m.critBottom, `${key}: critical-results line above the tab bar`).toBeLessThanOrEqual(m.tabTop);
      if (m.medsBottoms.length) for (const b of m.medsBottoms) expect.soft(b, `${key}: medicine row above the tab bar`).toBeLessThanOrEqual(m.tabTop);
      else expect.soft(m.medsEmptyBottom, `${key}: medicines empty line above the tab bar`).toBeLessThanOrEqual(m.tabTop);
      expect.soft(m.vitalsHeadBottom, `${key}: Latest vitals head above the tab bar`).toBeLessThanOrEqual(m.tabTop);

      // #9: every summary section head is the kit SectionHead; no NOTE box for an empty section
      const sections = await page.evaluate(() =>
        [...document.querySelectorAll('main section[id^="amrs-"]')].map((s) => {
          const h = s.querySelector('h2');
          return {
            id: s.id,
            head: Boolean(h?.parentElement && /sectionHead/.test(h.parentElement.className)),
            noteBox: [...s.querySelectorAll('*')].some((e) => e.children.length === 0 && /^note$/i.test(e.textContent?.trim() ?? '') && (e as HTMLElement).offsetParent !== null),
            caps: [...s.querySelectorAll('h3, h4')].filter((x) => getComputedStyle(x).textTransform === 'uppercase').map((x) => x.textContent?.trim()),
          };
        }),
      );
      note(`sections-${key}`, JSON.stringify(sections));
      for (const s of sections) {
        expect.soft(s.head, `${key} #${s.id}: kit SectionHead`).toBe(true);
        expect.soft(s.noteBox, `${key} #${s.id}: no NOTE box`).toBe(false);
      }
      expect.soft(sections.map((s) => s.id), `${key}: Care team is its own section`).toContain('amrs-careteam');
      expect.soft(sections.map((s) => s.id), `${key}: Episodes section`).toContain('amrs-episodes');
      expect.soft(sections.map((s) => s.id), `${key}: Latest labs section`).toContain('amrs-labs');
      // head actions: 48 px each
      const heads = page.locator('main [class*="sectionHeadEnd"] button');
      for (let i = 0; i < (await heads.count()); i++) {
        const b = heads.nth(i);
        await hit48(b, `${key} head action ${(await b.getAttribute('aria-label')) ?? (await b.textContent())}`);
      }
      const dots = page.locator('#amrs-meds').getByRole('button', { name: /^Actions for / });
      for (let i = 0; i < (await dots.count()); i++) await hit48(dots.nth(i), `${key} medicine actions ⋮ ${i}`);
      await page.evaluate(() => window.scrollTo(0, 0));
      await axe(page, `summary ${key}`);
      await noSideways(page, `summary ${key}`);
      await page.screenshot({ path: `${__dirname}/../artifacts/screens/ut36a-summary-full-${key}-${info.project.name}.png`, fullPage: true });
    }
    expect(app.writes, 'summary is read only').toEqual([]);
    expectClean(app, bad);
  });

  test('#2 allergy severity + reactions, #14 compact banner (pinned, sheets, keyboard, 200 % text)', async ({ app, page, api, cleanup }, info) => {
    assertSynthetic(C);
    const bad = watch(page);
    const stamp = Date.now().toString(36).slice(-4);
    const mk = async (name: string, severity: string | null, reaction: string) => {
      const r = await api.post(`${REST}/patient/${C.uuid}/allergy`, {
        data: {
          allergen: { allergenType: 'OTHER', codedAllergen: { uuid: OTHER }, nonCodedAllergen: name },
          ...(severity ? { severity: { uuid: severity } } : {}),
          reactions: [{ reaction: { uuid: reaction } }],
        },
      });
      expect(r.ok(), await r.text()).toBeTruthy();
      const u = (await r.json()).uuid;
      cleanup.push(() => api.delete(`${REST}/patient/${C.uuid}/allergy/${u}`));
    };
    const sev = `Zzut severe ${stamp}`;
    const nosev = `Zzut nosev ${stamp}`;
    await mk(nosev, null, HEADACHE);
    await mk(sev, SEVERE, ANAPHYLAXIS);

    // ---- #2 on the summary ----
    await openSummary(app, page, C.uuid);
    const strip = page.locator('section[aria-labelledby="amrs-safety-heading"]');
    const items = await strip.locator('li').evaluateAll((els) =>
      els.map((e) => ({ text: e.textContent?.replace(/\s+/g, ' ').trim(), aria: e.getAttribute('aria-label') ?? e.querySelector('[aria-label]')?.getAttribute('aria-label') ?? null, svg: e.querySelectorAll('svg').length })),
    );
    note('strip-items', JSON.stringify(items));
    const iSev = items.findIndex((x) => x.text?.includes(sev));
    const iNo = items.findIndex((x) => x.text?.includes(nosev));
    expect(iSev, 'severe allergy listed').toBeGreaterThanOrEqual(0);
    expect.soft(iSev, 'severe first').toBe(0);
    expect.soft(items[iSev].text).toMatch(/Severe/);
    expect.soft(items[iSev].text).toMatch(/Anaphylaxis/i);
    expect.soft(items[iSev].svg, 'severity has an icon (not colour only)').toBeGreaterThan(0);
    expect.soft(items[iSev].aria ?? '', 'screen reader').toMatch(new RegExp(`^Allergy, ${esc(sev)}, severe, .*anaphylaxis`, 'i'));
    if (iNo >= 0) {
      expect.soft(items[iNo].text, 'no severity: reactions only').toMatch(/Headache/i);
      expect.soft(items[iNo].text, 'no severity: no severity word').not.toMatch(/Severe|Moderate|Mild/);
      expect.soft(items[iNo].aria ?? '').toMatch(new RegExp(`^Allergy, ${esc(nosev)}, .*headache`, 'i'));
    } else {
      // may be behind "View all n allergies"
      note('strip-nosev', 'not in the first rows (View all)');
    }
    await app.shot(`ut36a-allergy-strip-${info.project.name}`);
    await axe(page, 'summary with severe allergy');

    // ---- #14 compact banner on every chart sub-screen ----
    for (const s of SUB_SCREENS) {
      await app.goto(`/patient/${C.uuid}/${s}`);
      await page.waitForTimeout(600);
      const b = page.getByTestId('patient-banner-compact');
      // Record vitals without a visit opens the "Start a visit" sheet: the banner must sit under it, then Cancel
      const startSheet = page.getByRole('dialog', { name: /Start a visit/ });
      if (await startSheet.isVisible().catch(() => false)) {
        const under = (await bannerProbe(page))!;
        note(`banner-${s}-under-start-visit`, JSON.stringify(under));
        expect.soft(under.onTop, `${s}: banner under the start-visit sheet (top element ${under.hitTag})`).toBe(false);
        await app.shot(`ut36a-banner-under-start-visit-${info.project.name}`);
        await startSheet.getByRole('button', { name: 'Cancel' }).click();
        await expect(startSheet).toBeHidden();
      }
      await expect(b, `${s}: compact banner`).toBeVisible();
      const box = (await bannerProbe(page))!;
      const chip = await b.textContent();
      note(`banner-${s}`, JSON.stringify({ ...box, chip }));
      // BUG-0035 fix (verified 2026-12-07): a long name no longer truncates; the allergy chip moves under the name, so
      // the banner may take two rows (C: 86 px at 390x844). Bound: two rows at 100 % text, <= 100 px (was 64 px).
      expect.soft(box.h, `${s}: banner <= 100 px (two rows)`).toBeLessThanOrEqual(100);
      expect.soft(chip ?? '', `${s}: severe allergy named in the chip`).toContain(sev);
      expect.soft(chip ?? '', `${s}: only severe ones named when one is severe`).not.toContain(nosev);
      expect.soft(await page.getByRole('heading', { level: 2, name: C.name }).count(), `${s}: no full card`).toBe(0);
      await hit48(b.getByRole('link'), `${s}: banner link`);
      // pinned: scroll and re-measure
      await page.mouse.wheel(0, 1500);
      await page.waitForTimeout(500);
      const after = (await bannerProbe(page))!;
      const scrolled = await page.evaluate(() => window.scrollY);
      note(`banner-${s}-scrolled`, JSON.stringify({ ...after, scrollY: scrolled }));
      if (scrolled > 0) {
        expect.soft(after.top, `${s}: pinned after scroll`).toBe(box.top);
        expect.soft(after.onTop, `${s}: banner on top of the content after scroll (${after.hitTag})`).toBe(true);
      }
      await noSideways(page, s);
      if (s === 'results' || s === 'vitals' || s === 'orders') await axe(page, `${s} with compact banner`);
    }
    await app.shot(`ut36a-banner-results-scrolled-${info.project.name}`);

    // tap -> summary (BUG-0033 back-link)
    await app.goto(`/patient/${C.uuid}/results`);
    await app.tap(page.getByTestId('patient-banner-compact').getByRole('link'));
    await expect(page).toHaveURL(new RegExp(`/spa/agenticmrs/patient/${C.uuid}/summary`));
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Patient summary');

    // ---- under sheets: the banner must not sit over a sheet ----
    await app.goto(`/patient/${C.uuid}/results`);
    const trend = page.getByRole('button', { name: /Trend/ }).first();
    if (await trend.isVisible().catch(() => false)) {
      await trend.click();
      const dlg = page.getByRole('dialog').first();
      await expect(dlg).toBeVisible();
      await page.waitForTimeout(600);
      const under = (await bannerProbe(page))!;
      note('banner-under-sheet', JSON.stringify(under));
      expect.soft(under.onTop, `banner under the trend sheet / scrim (top element ${under.hitTag})`).toBe(false);
      await app.shot(`ut36a-banner-under-sheet-${info.project.name}`);
      await page.keyboard.press('Escape');
    }
    await app.goto(`/patient/${C.uuid}/results`);
    await app.openAssistant('patient');
    await page.waitForTimeout(800);
    const underA = (await bannerProbe(page))!;
    note('banner-under-assistant', JSON.stringify(underA));
    expect.soft(underA.onTop, `banner under the assistant sheet (top element ${underA.hitTag})`).toBe(false);
    await page.keyboard.press('Escape');

    // ---- keyboard: banner link is the first focus stop after the app bar ----
    await app.goto(`/patient/${C.uuid}/orders`);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    const order: Array<string> = [];
    let bannerAt = -1;
    for (let i = 0; i < 25; i++) {
      await page.keyboard.press('Tab');
      const f = await page.evaluate(() => {
        const e = document.activeElement as HTMLElement | null;
        if (!e) return { d: '', inBanner: false, inBar: false, main: false };
        return {
          d: `${e.tagName}:${(e.getAttribute('aria-label') ?? e.textContent ?? '').trim().slice(0, 40)}`,
          inBanner: Boolean(e.closest('[data-testid="patient-banner-compact"]')),
          inBar: Boolean(e.closest('header, [class*="appBar"], [class*="appbar"], [data-amrs-appbar]')) && !e.closest('[data-testid="patient-banner-compact"]'),
          main: Boolean(e.closest('main')) && !e.closest('[data-testid="patient-banner-compact"]'),
        };
      });
      order.push(`${f.d}${f.inBanner ? ' [banner]' : f.inBar ? ' [bar]' : f.main ? ' [main]' : ''}`);
      if (f.inBanner) {
        bannerAt = i;
        break;
      }
      if (f.main) break;
    }
    note('focus-order', JSON.stringify(order));
    expect.soft(bannerAt, 'banner link reached by Tab before the screen content').toBeGreaterThanOrEqual(0);
    const focusVisible = await page.evaluate(() => {
      const e = document.activeElement as HTMLElement;
      const cs = getComputedStyle(e);
      return cs.outlineStyle !== 'none' || cs.boxShadow !== 'none';
    });
    expect.soft(focusVisible, 'banner link shows a focus ring').toBe(true);
    await app.shot(`ut36a-banner-focus-${info.project.name}`);

    // ---- 200 % text: chip wraps, placeholder grows, nothing hidden under the banner, no sideways scroll ----
    await app.goto(`/patient/${C.uuid}/results`);
    await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
    // the app sizes text in px, so a root 200 % alone does not grow it; simulate Android WebView textZoom 200 % on the
    // banner by doubling every element's computed font size (all measured first, then applied)
    await page.evaluate(() => {
      const els = [document.querySelector('[data-testid="patient-banner-compact"]'), ...document.querySelectorAll('[data-testid="patient-banner-compact"] *')] as Array<HTMLElement>;
      const sizes = els.map((e) => parseFloat(getComputedStyle(e).fontSize));
      els.forEach((e, i) => e.style.setProperty('font-size', `${sizes[i] * 2}px`, 'important'));
    });
    await page.waitForTimeout(800);
    const big = await page.evaluate(() => {
      const b = document.querySelector('[data-testid="patient-banner-compact"]') as HTMLElement;
      const wrap = b.parentElement as HTMLElement;
      const r = b.getBoundingClientRect();
      const chip = b.querySelector('[class*="compactChips"]') as HTMLElement | null;
      const h1 = document.querySelector('h1')?.getBoundingClientRect();
      // first content element after the placeholder
      const next = wrap.nextElementSibling?.getBoundingClientRect();
      return {
        bannerH: Math.round(r.height),
        bannerBottom: Math.round(r.bottom),
        placeholderH: Math.round(wrap.getBoundingClientRect().height),
        nextTop: next ? Math.round(next.top) : null,
        chipClipped: chip ? chip.scrollHeight > chip.clientHeight + 1 || chip.scrollWidth > chip.clientWidth + 1 : null,
        h1Bottom: h1 ? Math.round(h1.bottom) : null,
        vh: window.innerHeight,
      };
    });
    note('banner-200', JSON.stringify(big));
    await app.shot(`ut36a-banner-200pct-${info.project.name}`);
    expect.soft(big.placeholderH, '200 %: placeholder follows the banner height').toBeGreaterThanOrEqual(big.bannerH - 2);
    if (big.nextTop !== null) expect.soft(big.nextTop, '200 %: content starts below the banner').toBeGreaterThanOrEqual(big.bannerBottom - 2);
    // name / ID / chip truncation at 100 % and 200 %: see the @bug0035 test
    await noSideways(page, 'results at 200 %');

    expect(app.writes, 'UI wrote nothing').toEqual([]);
    expectClean(app, bad);
  });

  test('#4 latest labs, #5 stale vitals, #12 episodes -> Notes ?episode=, Move note, #17 A&P preview', async ({ app, page, api, cleanup }, info) => {
    [A, C].forEach(assertSynthetic);
    const bad = watch(page);
    const tag = `UT36A${info.project.name.slice(6, 9)}${info.project.name.endsWith('dark') ? 'd' : 'l'}${Date.now().toString(36).slice(-4)}`;
    const session = await (await api.get(`${REST}/session?v=custom:(user:(uuid))`)).json();
    const provider = (await (await api.get(`${REST}/provider?user=${session.user.uuid}&v=custom:(uuid)`)).json()).results[0].uuid as string;
    const visit = (await (await api.get(`${REST}/visit?patient=${A.uuid}&includeInactive=false&v=custom:(uuid)`)).json()).results[0]?.uuid as string | undefined;
    test.skip(!visit, 'patient A has no active visit (make seed-workflow)');

    // ---- #4 latest labs on A: requests counted while the summary loads ----
    const gets: Array<string> = [];
    page.on('request', (r) => r.method() === 'GET' && /\/ws\/(fhir2|rest)\//.test(r.url()) && gets.push(r.url().replace(BASE, '')));
    await openSummary(app, page, A.uuid);
    await page.waitForTimeout(2_000);
    const labs = page.getByRole('region', { name: 'Latest labs' });
    await labs.scrollIntoViewIfNeeded();
    const head = (await labs.locator('[class*="sectionHead"]').first().textContent()) ?? '';
    const rows = await labs.getByRole('listitem').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') ?? e.querySelector('[aria-label]')?.getAttribute('aria-label') ?? e.textContent ?? ''));
    note('labs', JSON.stringify({ head, rows, text: (await labs.textContent())?.slice(0, 400) }));
    expect.soft(head).toMatch(/Latest labs.*(Today|Yesterday|\d{1,2} \w{3})/);
    expect(rows.length).toBeGreaterThan(0);
    expect.soft(rows.length, '<= 5 tests').toBeLessThanOrEqual(5);
    const flagged = rows.map((r) => /\b(Critical high|Critical low|Critical|High|Low|Abnormal)\b/.test(r));
    expect.soft(flagged.indexOf(false) === -1 || !flagged.slice(flagged.indexOf(false)).includes(true), `flagged first: ${JSON.stringify(flagged)}`).toBe(true);
    const obsGets = gets.filter((u) => /Observation|\/obs\b|\/obs\?/.test(u));
    const dups = obsGets.filter((u, i) => obsGets.indexOf(u) !== i);
    note('obs-gets', JSON.stringify(obsGets));
    expect.soft(dups, 'no lab request fetched twice for the summary').toEqual([]);
    await hit48(labs.getByRole('button', { name: 'All results' }), 'Latest labs: All results');
    await axe(page, 'summary A (labs)');
    await app.tap(labs.getByRole('button', { name: 'All results' }));
    await expect(page).toHaveURL(new RegExp(`/patient/${A.uuid}/results`));

    // ---- #5 stale vitals on C; fresh vitals (today, synthetic) on A show neither ----
    await openSummary(app, page, C.uuid);
    const v = page.locator('#amrs-vitals');
    await v.scrollIntoViewIfNeeded();
    const vHead = (await v.locator('[class*="sectionHead"]').first().textContent()) ?? '';
    note('vitals-C', JSON.stringify({ head: vHead, stale: await page.getByTestId('vitals-stale').first().textContent().catch(() => null) }));
    expect.soft(vHead).toMatch(/\d+ months? ago|a year ago|\d+ years? ago/);
    await expect(page.getByTestId('vitals-stale').first()).toContainText('Old');
    await expect(v.getByRole('button', { name: 'Record vitals' })).toBeVisible();
    await hit48(v.getByRole('button', { name: 'Record vitals' }), 'stale vitals: Record vitals');
    await app.shot(`ut36a-stale-vitals-${info.project.name}`);
    await axe(page, 'summary C (stale vitals)');
    await app.goto(`/patient/${C.uuid}/vitals`);
    // TASK-0038 #10: the record screen collapses Latest to one line; the Old badge + age lead it, Show expands the card
    const line = page.getByTestId('latest-vitals-line');
    await expect(line).toContainText('Old');
    await expect.soft(line).toContainText(/months? ago|a year ago|years? ago/);
    // C has no visit: the Start-visit sheet opens over the form; close it without starting one, then expand Latest
    const visitSheet = page.getByRole('dialog', { name: /Start a visit/ });
    if (await visitSheet.isVisible().catch(() => false)) {
      await visitSheet.getByRole('button', { name: /^(Cancel|Not now|Close)$/ }).first().click();
      await expect(visitSheet).toBeHidden();
    }
    await app.tap(line.getByRole('button', { name: 'Show latest vitals' }));
    await expect(page.getByTestId('vitals-stale').first()).toBeVisible();
    const fresh = await api.post(`${REST}/encounter`, {
      data: { patient: A.uuid, encounterType: VITALS_TYPE, visit, location: LOCATION, encounterProviders: [{ provider, encounterRole: CLINICIAN }], obs: [{ concept: WEIGHT, value: 61.5 }] },
    });
    expect(fresh.ok(), await fresh.text()).toBeTruthy();
    const freshEnc = (await fresh.json()).uuid as string;
    cleanup.push(() => api.delete(`${REST}/encounter/${freshEnc}?reason=ui-tester-t36a`));
    await openSummary(app, page, A.uuid);
    const vA = page.locator('#amrs-vitals');
    await expect(vA).toContainText('61.5');
    expect.soft(await page.getByTestId('vitals-stale').count(), 'today: no Old line').toBe(0);
    expect.soft((await vA.locator('[class*="sectionHead"]').first().textContent()) ?? '', 'today: no "ago"').not.toMatch(/ago/);

    // ---- #17 A&P first: a synthetic note with a preamble ----
    const noteText = `Subjective: ${tag} feels fine, long preamble about the weekend.\nAssessment: ${tag} stable.\nPlan: ${tag} continue current care.`;
    const enc = await api.post(`${REST}/encounter`, {
      data: { patient: A.uuid, encounterType: NOTE_TYPE, visit, location: LOCATION, encounterProviders: [{ provider, encounterRole: CLINICIAN }], obs: [{ concept: NOTE_CONCEPT, value: noteText }] },
    });
    expect(enc.ok(), await enc.text()).toBeTruthy();
    const noteEnc = (await enc.json()).uuid as string;
    cleanup.push(() => api.delete(`${REST}/encounter/${noteEnc}?reason=ui-tester-t36a`));
    cleanup.push(async () => {
      const all = ((await (await api.get(`${LINK}?patient=${A.uuid}&includeAll=true&v=custom:(uuid,voided,encounter:(uuid))`)).json()).results ?? []).filter(
        (l: { encounter: { uuid: string } }) => l.encounter.uuid === noteEnc,
      );
      // the link resource does not support purge (400); DELETE voids it
      for (const l of all) await api.delete(`${LINK}/${l.uuid}?reason=ui-tester-t36a`).catch(() => undefined);
    });
    await openSummary(app, page, A.uuid);
    const notesSec = page.locator('#amrs-notes');
    await notesSec.scrollIntoViewIfNeeded();
    const preview = notesSec.getByRole('listitem').filter({ hasText: tag }).first();
    await expect(preview).toBeVisible();
    const pText = (await preview.textContent()) ?? '';
    note('note-preview', pText);
    expect.soft(pText).toContain(`Assessment: ${tag} stable.`);
    expect.soft(pText, 'preamble not first').not.toMatch(/Subjective/);

    // ---- #12 episodes: one open + one closed (API), open first, past collapsed ----
    const mkEp = async (body: Record<string, unknown>) => {
      const r = await api.post(`${REST}/programenrollment`, { data: { patient: A.uuid, program: EPISODE_PROGRAM, ...body } });
      expect(r.ok(), await r.text()).toBeTruthy();
      const u = (await r.json()).uuid as string;
      cleanup.push(() => api.delete(`${REST}/programenrollment/${u}?reason=ui-tester-t36a`));
      return u;
    };
    const closedTitle = `Zz ${tag} past`;
    const openTitle = `Zz ${tag} open`;
    const closed = await mkEp({ dateEnrolled: '2025-01-01', dateCompleted: '2025-12-31', attributes: [{ attributeType: EPISODE_TITLE, value: closedTitle }] });
    const open = await mkEp({ dateEnrolled: '2026-11-01', attributes: [{ attributeType: EPISODE_TITLE, value: openTitle }] });
    await openSummary(app, page, A.uuid);
    const eps = page.locator('#amrs-episodes');
    await eps.scrollIntoViewIfNeeded();
    await expect(eps.getByRole('button', { name: new RegExp(`^${esc(openTitle)}`) })).toBeVisible();
    await expect(eps.getByRole('button', { name: new RegExp(`^${esc(closedTitle)}`) })).toHaveCount(0);
    const pastToggle = eps.getByRole('button', { name: '1 past episode' });
    await expect(pastToggle).toHaveAttribute('aria-expanded', 'false');
    await hit48(pastToggle, 'Episodes: 1 past episode');
    await hit48(eps.getByRole('button', { name: /episode of care/i }).first(), 'Episodes head action');
    await pastToggle.click();
    await expect(eps.getByRole('button', { name: new RegExp(`^${esc(closedTitle)}`) })).toBeVisible();
    const epAria = await eps.getByRole('button', { name: new RegExp(`^${esc(openTitle)}`) }).getAttribute('aria-label');
    note('episode-aria', String(epAria));
    await app.shot(`ut36a-episodes-${info.project.name}`);
    await axe(page, 'summary A (episodes)');
    // tap the open one -> Notes ?episode=open, group expanded + focused, others collapsed
    await app.tap(eps.getByRole('button', { name: new RegExp(`^${esc(openTitle)}`) }));
    await page.waitForURL(new RegExp(`notes\\?episode=${open}`));
    await page.waitForTimeout(1_200);
    const grp = page.locator(`li[data-episode="${open}"]`);
    const grpHead = grp.locator('button[aria-expanded]').first();
    await expect(grpHead).toHaveAttribute('aria-expanded', 'true');
    const st = {
      focused: await grpHead.evaluate((e) => e === document.activeElement),
      othersOpen: await page.locator(`li[data-episode]:not([data-episode="${open}"]) button[aria-expanded="true"]`).count(),
      noteInGroup: (await grp.textContent())?.includes(tag),
      groupTop: Math.round((await grp.boundingBox())!.y),
      banner: await bannerProbe(page),
    };
    note('notes-episode-open', JSON.stringify(st));
    expect.soft(st.focused, 'episode group head focused').toBe(true);
    expect.soft(st.othersOpen, 'other groups collapsed').toBe(0);
    expect.soft(st.noteInGroup, 'today\'s note sits in the open episode (date rule)').toBe(true);
    expect.soft(st.groupTop, 'group not hidden under the banner').toBeGreaterThanOrEqual((st.banner?.bottom ?? 0) - 2);
    await app.shot(`ut36a-notes-episode-${info.project.name}`);
    await axe(page, 'notes ?episode=');
    // closed one via URL
    await app.goto(`/patient/${A.uuid}/notes?episode=${closed}`);
    await page.waitForTimeout(1_200);
    await expect(page.locator(`li[data-episode="${closed}"] button[aria-expanded]`).first()).toHaveAttribute('aria-expanded', 'true');
    await expect(page.locator(`li[data-episode="${closed}"]`)).toContainText('No notes in this episode yet.');
    // unknown id = default view, no error
    await app.goto(`/patient/${A.uuid}/notes?episode=00000000-0000-0000-0000-000000000000`);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();

    // ---- Move note: destination group opens afterwards ----
    await app.goto(`/patient/${A.uuid}/notes?episode=${open}`);
    await page.waitForTimeout(1_000);
    const row = page.getByRole('listitem').filter({ hasText: `Assessment: ${tag}` }).or(page.getByRole('listitem').filter({ hasText: `Subjective: ${tag}` }));
    const moveBtn = row.getByRole('button', { name: /^Move note from .* to another episode$/ }).first();
    await expect(moveBtn).toBeVisible();
    await app.tap(moveBtn);
    const sheet = page.getByRole('dialog', { name: 'Move note to another episode' });
    await expect(sheet).toBeVisible();
    await app.tap(sheet.getByRole('radio', { name: new RegExp(esc(closedTitle)) }));
    const w0 = app.writes.length;
    await app.tap(sheet.getByRole('button', { name: 'Move note' }));
    await expect(sheet).toBeHidden();
    await page.waitForTimeout(1_200);
    note('move-writes', JSON.stringify(app.writes.slice(w0)));
    const dest = page.locator(`li[data-episode="${closed}"]`);
    await expect(dest.locator('button[aria-expanded]').first(), 'destination group expanded after the move').toHaveAttribute('aria-expanded', 'true');
    await expect(dest).toContainText(tag);
    await app.shot(`ut36a-move-dest-open-${info.project.name}`);

    expectClean(app, bad);
  });

  test('#13 patient menu, "Sex" label, BUG-0033 links (View all problems, banner back-link)', async ({ app, page, api, cleanup }, info) => {
    [A, B].forEach(assertSynthetic);
    const bad = watch(page);
    await openSummary(app, page, A.uuid);
    const menu = await app.openMenu();
    await page.waitForTimeout(500);
    const groups = (await menu.getByRole('heading').allTextContents()).map((s) => s.trim());
    note('menu-groups', JSON.stringify(groups));
    const ci = groups.indexOf('This patient · Clinical');
    const ai = groups.indexOf('This patient · Admin');
    expect(ci).toBeGreaterThanOrEqual(0);
    expect(ai).toBe(ci + 1);
    const labels = async (title: string) =>
      menu.locator('section, div, ul').filter({ has: page.getByRole('heading', { name: title, exact: true }) }).last().getByRole('link').evaluateAll((els) => els.map((e) => (e.querySelector('b, strong, [class*="label"]')?.textContent ?? e.textContent ?? '').trim()));
    const clinical = await labels('This patient · Clinical');
    const admin = await labels('This patient · Admin');
    note('menu-clinical', JSON.stringify(clinical));
    note('menu-admin', JSON.stringify(admin));
    const want = ['Problems', 'Allergies', 'Medicines', 'Immunizations', 'Records', 'Family', 'Episodes of care', 'Visits', 'Programs', 'Clinical forms', 'Vitals history'];
    const got = want.map((w) => clinical.findIndex((c) => c.startsWith(w)));
    expect.soft(got.every((x) => x >= 0), `clinical has all: ${JSON.stringify(got)}`).toBe(true);
    expect.soft([...got].sort((a, b) => a - b), 'clinical order').toEqual(got);
    const wantAdmin = ['Appointments', 'Bill and checkout', 'Edit patient details', 'Message', 'Add to queue'];
    const gotA = wantAdmin.map((w) => admin.findIndex((c) => c.startsWith(w)));
    note('menu-admin-idx', JSON.stringify(gotA));
    expect.soft([...gotA.filter((x) => x >= 0)].sort((a, b) => a - b), 'admin order').toEqual(gotA.filter((x) => x >= 0));
    expect.soft(gotA.slice(0, 2).every((x) => x >= 0), 'Appointments + Bill and checkout present').toBe(true);
    for (const n of ['Problems', 'Immunizations', 'Vitals history']) await hit48(menu.getByRole('link', { name: new RegExp(`^${n}`) }).first(), `menu ${n}`);
    await app.shot(`ut36a-menu-${info.project.name}`);
    await axe(page, 'menu');
    await app.tap(menu.getByRole('link', { name: /^Immunizations/ }).first());
    await page.waitForTimeout(1_500);
    // TASK-0039 #6: Immunizations is its own phone screen now (schedule + every dose), no longer a summary anchor
    await expect(page).toHaveURL(/\/immunizations$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Immunizations' })).toBeVisible();

    // BUG-0033: "View all n problems" + banner back-link stay in the phone app
    // > 5 active problems on A so "View all n problems" shows (synthetic, deleted in cleanup)
    const have = (await (await api.get(`${REST}/condition?patientUuid=${A.uuid}&v=custom:(uuid,clinicalStatus)`)).json()).results.filter((c: { clinicalStatus: string }) => c.clinicalStatus === 'ACTIVE').length;
    for (let i = have; i < 6; i++) {
      const r = await api.post(`${REST}/condition`, { data: { patient: A.uuid, condition: { nonCoded: `Zzut problem ${i} ${Date.now().toString(36).slice(-4)}` }, clinicalStatus: 'ACTIVE', onsetDate: '2026-11-01' } });
      expect(r.ok(), await r.text()).toBeTruthy();
      const u = (await r.json()).uuid as string;
      cleanup.push(() => api.delete(`${REST}/condition/${u}`));
    }
    let viewAll: Locator | null = null;
    for (const p of [A]) {
      await openSummary(app, page, p.uuid);
      const l = page.locator('#amrs-conditions, #amrs-problems').getByRole('link', { name: /^View all \d+ problems/ }).or(page.getByRole('button', { name: /^View all \d+ problems/ }));
      if (await l.first().isVisible().catch(() => false)) {
        viewAll = l.first();
        break;
      }
    }
    if (viewAll) {
      const href = await viewAll.getAttribute('href');
      note('view-all-problems-href', String(href));
      await app.tap(viewAll);
      await page.waitForTimeout(1_000);
      await expect(page).toHaveURL(/\/spa\/agenticmrs\/patient\/[^/]+\/problems/);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    } else expect(viewAll, '"View all n problems" shown with 6 active problems').not.toBeNull();
    const brokenAll: Array<string> = [];
    for (const p of [A, B]) {
      for (const s of ['summary', 'results', 'notes', 'problems']) {
        await app.goto(`/patient/${p.uuid}/${s}`);
        brokenAll.push(...(await page.evaluate(() => [...document.querySelectorAll('a[href]')].map((a) => a.getAttribute('href')!).filter((h) => /\/spa[a-z]/.test(h)))));
      }
    }
    expect.soft(brokenAll, 'hrefs without the slash after /spa').toEqual([]);

    // "Sex" label on the new-person form (Family: Link family member -> Add as a person)
    await openSummary(app, page, A.uuid);
    const fam = page.locator('#amrs-family');
    await fam.scrollIntoViewIfNeeded();
    await fam.getByRole('button', { name: 'Link family member' }).click();
    await page.getByRole('button', { name: 'Not a patient here? Add as a person' }).click();
    const dlg = page.getByRole('dialog', { name: 'Add a relative who is not a patient' });
    await expect(dlg).toBeVisible();
    const sexLabel = dlg.locator('[aria-hidden="true"]', { hasText: /^Sex$/ }).first();
    await expect(sexLabel).toBeVisible();
    const st = await sexLabel.evaluate((e) => {
      const other = [...(e.closest('[role="dialog"]')?.querySelectorAll('label') ?? [])].find((l) => /Given name|First name|Family name/i.test(l.textContent ?? ''));
      const pick = (x: Element | null | undefined) => (x ? (({ textTransform, fontSize, letterSpacing, color }) => ({ textTransform, fontSize, letterSpacing, color }))(getComputedStyle(x)) : null);
      const otherLabelText = other ? (other.querySelector('span, [class*="Label"], [class*="label"]') ?? other) : null;
      return { sex: pick(e), other: pick(otherLabelText), otherText: otherLabelText?.textContent?.trim() ?? null };
    });
    note('sex-label', JSON.stringify(st));
    expect.soft(st.sex?.textTransform, 'Sex label uppercase like the other field labels').toBe('uppercase');
    if (st.other) expect.soft(st.sex, `Sex label styled like "${st.otherText}"`).toEqual(st.other);
    const group = dlg.getByRole('radiogroup', { name: 'Sex' }).or(dlg.getByRole('group', { name: 'Sex' }));
    expect.soft(await group.count(), 'the segmented control carries the name "Sex"').toBeGreaterThan(0);
    await app.shot(`ut36a-family-sex-${info.project.name}`);
    await axe(page, 'Add a relative sheet');
    expect(app.writes, 'read only').toEqual([]);
    expectClean(app, bad);
  });

  // BUG-0035: the compact banner ellipsizes the patient name (100 %: C and A at 360 px) and, at 200 % text, the ID too;
  // test plan AX-3 / S-13: name, ID and allergy are must-not-truncate fields.
  test('compact banner never truncates name, ID or allergy chip (100 % and 200 % text) @bug0035', async ({ app, page, api }, info) => {
    [A, C].forEach(assertSynthetic);
    const cut = () =>
      page.evaluate(() => {
        const b = document.querySelector('[data-testid="patient-banner-compact"]') as HTMLElement;
        const br = b.getBoundingClientRect();
        const q = (s: string) => b.querySelector(`[class*="${s}"]`) as HTMLElement | null;
        // cut = wider than its box, taller than its box, or styled with an ellipsis / single-line nowrap
        const ell = (e: HTMLElement | null) => {
          if (!e) return false;
          const cs = getComputedStyle(e);
          return (
            e.scrollWidth > e.clientWidth + 1 ||
            e.scrollHeight > e.clientHeight + 1 ||
            cs.textOverflow === 'ellipsis' ||
            cs.whiteSpace === 'nowrap'
          );
        };
        const chip = q('compactChips');
        let chipOut = false;
        if (chip && chip.textContent?.trim()) {
          const rg = document.createRange();
          rg.selectNodeContents(chip);
          const rr = rg.getBoundingClientRect();
          chipOut = rr.right > br.right + 1 || rr.left < br.left - 1;
        }
        return { name: ell(q('compactName')), meta: ell(q('compactMeta')), chipOut };
      });
    // the full name and the ID are rendered as text in the banner and its rows stay within the viewport (no sideways)
    const whole = async (p: { uuid: string; name: string }, tag: string) => {
      const b = page.getByTestId('patient-banner-compact');
      const txt = (await b.innerText()).replace(/\s+/g, ' ');
      for (const w of p.name.split(' ')) expect.soft(txt, `${tag}: banner shows "${w}"`).toContain(w);
      expect.soft(txt, `${tag}: banner shows the ID`).toContain(await identifierOf(api, p.uuid));
      const box = await b.boundingBox();
      const vh = page.viewportSize()!.height;
      expect.soft(box!.height, `${tag}: banner <= 25 % of the viewport`).toBeLessThanOrEqual(vh * 0.25);
    };
    const res: Record<string, unknown> = {};
    for (const p of [A, C]) {
      await app.goto(`/patient/${p.uuid}/results`);
      await page.waitForTimeout(800);
      res[`${p === A ? 'A' : 'C'}-100`] = await cut();
      await whole(p, `${p === A ? 'A' : 'C'}-100`);
      await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
      await page.evaluate(() => {
        const els = [document.querySelector('[data-testid="patient-banner-compact"]'), ...document.querySelectorAll('[data-testid="patient-banner-compact"] *')] as Array<HTMLElement>;
        const sizes = els.map((e) => parseFloat(getComputedStyle(e).fontSize));
        els.forEach((e, i) => e.style.setProperty('font-size', `${sizes[i] * 2}px`, 'important'));
      });
      await page.waitForTimeout(600);
      res[`${p === A ? 'A' : 'C'}-200`] = await cut();
      await whole(p, `${p === A ? 'A' : 'C'}-200`);
      await app.shot(`ut37-bug0035-${p === A ? 'A' : 'C'}-200pct-${info.project.name}`);
    }
    note('bug0035', JSON.stringify(res));
    for (const [k, v] of Object.entries(res)) expect.soft(v, `${k}: nothing truncated`).toEqual({ name: false, meta: false, chipOut: false });
  });

  test('summary medicine ⋮ sheet: Renew in 2 taps, Change dose, Stop confirm; no write before Sign', async ({ app, page, api }, info) => {
    assertSynthetic(A);
    const bad = watch(page);
    const active = (await (await api.get(`${REST}/order?patient=${A.uuid}&careSetting=6f0c9a92-6f24-11e3-af88-005056821db0&status=ACTIVE&v=default`)).json()).results.filter((o: { type: string }) => o.type === 'drugorder');
    test.skip(!active.length, 'patient A has no active medicine');
    await openSummary(app, page, A.uuid);
    const meds = page.locator('#amrs-meds');
    await meds.scrollIntoViewIfNeeded();
    expect.soft(await meds.locator('[class*="sectionHead"]').getByRole('button', { name: 'Add medicine' }).count(), 'Add in the head').toBe(1);
    expect.soft(await meds.getByRole('button', { name: /^(Renew|Change dose of|Stop) / }).count(), 'no inline row actions').toBe(0);
    const dots = meds.getByRole('button', { name: /^Actions for / });
    await expect(dots.first()).toHaveAttribute('aria-haspopup', 'dialog');
    const medName = ((await dots.first().getAttribute('aria-label')) ?? '').replace(/^Actions for /, '');
    app.resetTaps();
    await app.tap(dots.first());
    const sheet = page.getByRole('dialog');
    await expect(sheet.getByRole('button', { name: /^Renew / })).toBeVisible();
    await page.waitForTimeout(500);
    const btns = (await sheet.getByRole('button').allTextContents()).map((s) => s.trim()).filter(Boolean);
    note('sheet-buttons', JSON.stringify(btns));
    expect.soft(btns.filter((b) => /^(Renew|Change dose|Stop)$/.test(b))).toEqual(['Renew', 'Change dose', 'Stop']);
    await expect(sheet).toContainText(medName);
    for (const n of [/^Renew /, /^Change dose of /, /^Stop /]) await hit48(sheet.getByRole('button', { name: n }), `sheet ${n.source}`);
    await app.shot(`ut36a-med-sheet-${info.project.name}`);
    await axe(page, 'medicine actions sheet');
    // Escape closes and returns focus to ⋮
    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();
    const back = await dots.first().evaluate((e) => e === document.activeElement);
    note('focus-return', String(back));
    expect.soft(back, 'focus returns to ⋮ after the sheet closes').toBe(true);
    // Renew: ⋮ + Renew = 2 taps to Review, nothing written
    app.resetTaps();
    await app.tap(dots.first());
    await app.tap(page.getByRole('dialog').getByRole('button', { name: /^Renew / }));
    await page.waitForURL(/\/spa\/agenticmrs\/patient\/[^/]+\/orders\/new\?renew=/);
    await expect(page.getByRole('heading', { name: 'Check before you sign' })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText(/^Renews /).first()).toBeVisible();
    expect(app.taps, 'Renew to Review in 2 taps').toBeLessThanOrEqual(2);
    expect(app.writes, 'no write before Sign').toEqual([]);
    await app.shot(`ut36a-renew-review-${info.project.name}`);
    await axe(page, 'renew review');
    // Change dose
    await openSummary(app, page, A.uuid);
    await page.locator('#amrs-meds').getByRole('button', { name: /^Actions for / }).first().click();
    await app.tap(page.getByRole('dialog').getByRole('button', { name: /^Change dose of / }));
    await page.waitForURL(/\/spa\/agenticmrs\/patient\/[^/]+\/orders\/new\?change=/);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    // Stop -> confirm -> Keep: nothing written
    await openSummary(app, page, A.uuid);
    await page.locator('#amrs-meds').getByRole('button', { name: /^Actions for / }).first().click();
    await page.getByRole('dialog').getByRole('button', { name: /^Stop / }).click();
    const confirm = page.getByRole('dialog', { name: 'Stop this medicine?' });
    await expect(confirm).toBeVisible();
    await axe(page, 'stop confirm');
    await page.getByRole('button', { name: 'Keep medicine' }).click();
    await expect(confirm).toBeHidden();
    expect(app.writes, 'nothing written').toEqual([]);
    // C: empty state is one grey line, Add in the head
    await openSummary(app, page, C.uuid);
    const cm = page.locator('#amrs-meds');
    note('C-meds', ((await cm.textContent()) ?? '').trim());
    await expect(cm.getByText(/^(Medicines not recorded\.|No active medicines\.)$/)).toBeVisible();
    expect.soft(await cm.locator('[role="status"], [role="alert"]').count(), 'no NOTE box').toBe(0);
    expectClean(app, bad);
  });
});
