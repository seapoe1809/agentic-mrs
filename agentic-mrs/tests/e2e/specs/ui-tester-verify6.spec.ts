/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * ui-tester, independent verification round 6 (bundle live 2026-12-16T04:10Z):
 *  - BUG-0085: per-role default queue (physician -> Outpatient Consultation, nurse -> Outpatient Triage) on a fresh phone,
 *    step 08 = 2 taps (Queue tab -> Call in); a chip tap is remembered; sign out + sign in as another user in the same
 *    tab carries nothing over.
 *  - BUG-0086: 200 % text ("double" = every computed font size x2, "browser" = default text size 32 px) on the summary
 *    dock, vitals, new note, allergy sheet, finish-visit and sign-out sheets (footers), register: no sideways scroll,
 *    no control off screen or clipped by an ancestor, labels inside their buttons, targets >= 48 px, dock stacked.
 *    The order-form chips are re-run with the TASK-0050 spec (ui-tester-full-visit.spec.ts, FV_OUT=ut-verify6).
 * Synthetic patients only ("Ezra Zzv6<base36>7", made over REST, voided afterwards). Artifacts: artifacts/ut-verify6.
 * Run: npx playwright test specs/ui-tester-verify6.spec.ts --project=phone-390x844-light --output=artifacts/ut-verify6/test-results --reporter=list
 * Round 8 (BUG-0088 / BUG-0089, artifacts/ut-verify8): see the "verify 8" block at the end of this file. The shared
 * `layout()` audit now ignores aria-hidden glyphs when it measures a button label (vitals chevron false positive).
 */
import * as fs from 'fs';
import * as path from 'path';
import { ARTIFACTS, AxeBuilder, LOCATION, REST, SPA, expect, personaPassword, signIn as apiSignIn, test, type APIRequestContext, type Browser, type BrowserContext, type Locator, type Page } from '../fixtures';
import { assertSynthetic } from '../data';

const OUT = path.join(ARTIFACTS, 'ut-verify6');
const MAIN = 'phone-390x844-light';
const PREFIX = 'Zzv6';
const MIN = 48;
const IDGEN_SOURCE = '8549f706-7e85-4c1d-9424-217d50a2988b';
const OPENMRS_ID = '05a29f94-c0ed-11e2-94be-8c13b969e334';
const FACILITY_VISIT = '7b0f5697-27e3-40c4-8bae-f4049abfb4ed';

interface Cfg {
  w: number;
  h: number;
  theme: 'light' | 'dark';
}
const CFGS: Array<Cfg> = [
  { w: 360, h: 800, theme: 'light' },
  { w: 390, h: 844, theme: 'light' },
  { w: 430, h: 932, theme: 'light' },
  { w: 390, h: 844, theme: 'dark' },
];
const cfgName = (c: Cfg) => `${c.w}x${c.h}-${c.theme}`;

const record = (row: Record<string, unknown>) => {
  fs.mkdirSync(OUT, { recursive: true });
  fs.appendFileSync(path.join(OUT, 'results.jsonl'), JSON.stringify({ at: new Date().toISOString(), ...row }) + '\n');
  console.log(`UTV6 ${JSON.stringify(row).slice(0, 1500)}`);
};
async function shot(page: Page, name: string) {
  const file = path.join(OUT, 'screens', `${name}.png`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await page.screenshot({ path: file });
  return path.relative(path.join(__dirname, '..', '..', '..'), file);
}
async function axe(page: Page, include?: string) {
  let b = new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']);
  if (include) b = b.include(include);
  const r = await b.analyze();
  return r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id} x${v.nodes.length} ${v.nodes.map((n) => n.target.join(' ')).slice(0, 2).join(' | ')}`);
}

async function phone(browser: Browser, cfg: Cfg): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ viewport: { width: cfg.w, height: cfg.h }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, colorScheme: cfg.theme, locale: 'en-US', serviceWorkers: 'block' });
  await ctx.addInitScript((th) => {
    try {
      window.localStorage.setItem('agenticmrs.theme', th);
    } catch {
      /* storage off */
    }
  }, cfg.theme);
  return { ctx, page: await ctx.newPage() };
}
const go = async (page: Page, p: string) => {
  await page.goto(`${SPA}${p}`);
  await page.locator('main').first().waitFor({ timeout: 45_000 });
  await page.waitForFunction(() => !document.querySelector('[data-testid="skeleton-list"], [data-testid="skeleton-tiles"]'), undefined, { timeout: 20_000 }).catch(() => undefined);
  await page.waitForTimeout(700);
};
const queueStorage = (page: Page) =>
  page.evaluate(() => Object.fromEntries(Object.keys(localStorage).filter((k) => /queue/i.test(k)).map((k) => [k, localStorage.getItem(k)])));

async function restPatient(api: APIRequestContext, queueName: string | null) {
  const family = `${PREFIX}${Date.now().toString(36)}7`;
  const name = `Ezra ${family}`;
  assertSynthetic({ name });
  const oid = (await (await api.post(`${REST}/idgen/identifiersource/${IDGEN_SOURCE}/identifier`, { data: {} })).json()).identifier;
  const pr = await api.post(`${REST}/patient`, {
    data: { person: { names: [{ givenName: 'Ezra', familyName: family }], gender: 'M', birthdate: '1984-03-02' }, identifiers: [{ identifier: oid, identifierType: OPENMRS_ID, location: LOCATION, preferred: true }] },
  });
  expect(pr.ok(), `patient ${pr.status()}`).toBeTruthy();
  const uuid = (await pr.json()).uuid as string;
  const v = await api.post(`${REST}/visit`, { data: { patient: uuid, visitType: FACILITY_VISIT, location: LOCATION, startDatetime: new Date(Date.now() - 60_000).toISOString().replace('Z', '+0000') } });
  expect(v.ok(), `visit ${v.status()}`).toBeTruthy();
  const visitUuid = (await v.json()).uuid as string;
  if (queueName) {
    const qs = (await (await api.get(`${REST}/queue?location=${LOCATION}&v=custom:(uuid,display,allowedStatuses:(uuid,display),allowedPriorities:(uuid,display))`)).json()).results as Array<{
      uuid: string;
      display: string;
      allowedStatuses: Array<{ uuid: string; display: string }>;
      allowedPriorities: Array<{ uuid: string; display: string }>;
    }>;
    const q = qs.find((x) => x.display === queueName)!;
    const qr = await api.post(`${REST}/visit-queue-entry`, {
      data: {
        visit: { uuid: visitUuid },
        queueEntry: {
          status: { uuid: q.allowedStatuses.find((x) => /waiting/i.test(x.display))!.uuid },
          priority: { uuid: q.allowedPriorities.find((x) => /not urgent/i.test(x.display))?.uuid ?? q.allowedPriorities[0].uuid },
          queue: { uuid: q.uuid },
          patient: { uuid },
          startedAt: new Date(Date.now() - 60_000).toISOString(),
        },
      },
    });
    expect(qr.ok(), `queue entry ${qr.status()}`).toBeTruthy();
  }
  return { uuid, name };
}

async function voidPatient(api: APIRequestContext, uuid: string): Promise<string> {
  const j = async (u: string) => (await api.get(u)).json().catch(() => ({}));
  const p = await j(`${REST}/patient/${uuid}?v=custom:(person:(display))`);
  if (!String(p?.person?.display ?? '').includes(PREFIX)) return `refused: not a ${PREFIX} patient`;
  const done: Array<number> = [];
  for (const e of (await j(`${REST}/queue-entry?isEnded=false&patient=${uuid}&v=custom:(uuid)`)).results ?? []) done.push((await api.post(`${REST}/queue-entry/${e.uuid}`, { data: { endedAt: new Date().toISOString() } })).status());
  for (const a of (await j(`${REST}/patient/${uuid}/allergy?v=custom:(uuid)`)).results ?? []) done.push((await api.delete(`${REST}/patient/${uuid}/allergy/${a.uuid}`)).status());
  for (const v of (await j(`${REST}/visit?patient=${uuid}&includeInactive=true&v=custom:(uuid,stopDatetime,encounters:(uuid))`)).results ?? []) {
    for (const e of v.encounters ?? []) done.push((await api.delete(`${REST}/encounter/${e.uuid}`)).status());
    if (!v.stopDatetime) done.push((await api.post(`${REST}/visit/${v.uuid}`, { data: { stopDatetime: new Date().toISOString().replace('Z', '+0000') } })).status());
    done.push((await api.delete(`${REST}/visit/${v.uuid}`)).status());
  }
  done.push((await api.delete(`${REST}/patient/${uuid}`)).status());
  return done.join(',');
}

const chip = (page: Page, q: string) => page.getByRole('group', { name: 'Queue' }).getByRole('button', { name: new RegExp(`^${q}`) });
async function pressedQueue(page: Page) {
  await expect(page.getByRole('heading', { level: 1, name: 'Queue' })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('group', { name: 'Queue' }).getByRole('button').first()).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(800);
  const all = page.getByRole('group', { name: 'Queue' }).getByRole('button');
  const out: Array<string> = [];
  for (let i = 0; i < (await all.count()); i++) if ((await all.nth(i).getAttribute('aria-pressed')) === 'true') out.push((await all.nth(i).innerText()).replace(/\s+/g, ' ').trim());
  return out;
}
const queueTab = (page: Page) => page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Queue', exact: true });

async function uiSignIn(page: Page, user: string) {
  if (!(await page.getByLabel('Username').isVisible().catch(() => false))) await page.goto(`${SPA}/login`);
  await expect(page.getByLabel('Username')).toBeVisible({ timeout: 45_000 });
  await page.getByLabel('Username').fill(user);
  await page.getByLabel('Password', { exact: true }).fill(personaPassword());
  await page.getByRole('button', { name: 'Sign in' }).click();
  const where = page.getByRole('heading', { level: 1, name: 'Where are you working?' });
  const landed = page.getByRole('navigation', { name: 'Main navigation' });
  await expect(where.or(landed).first()).toBeVisible({ timeout: 45_000 });
  await landed.waitFor({ timeout: 2500 }).catch(() => undefined);
  if (await where.isVisible().catch(() => false)) await page.getByRole('button', { name: 'Outpatient Clinic', exact: true }).click();
  await expect(landed).toBeVisible({ timeout: 30_000 });
}
async function uiSignOut(page: Page) {
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'More', exact: true }).click();
  await page.getByRole('main').getByRole('button', { name: 'Sign out', exact: true }).click();
  const dlg = page.getByRole('dialog', { name: /Sign out of AgenticMRS/ });
  await expect(dlg).toBeVisible();
  await dlg.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page.getByLabel('Username')).toBeVisible({ timeout: 45_000 });
}

// ---------------- layout audit (BUG-0086) ----------------
async function sizeText(page: Page, ctx: BrowserContext, how: 'double' | 'browser') {
  if (how === 'double') {
    await page.evaluate(() => {
      const els = [...document.querySelectorAll<HTMLElement>('body *')];
      const sizes = els.map((e) => parseFloat(getComputedStyle(e).fontSize));
      els.forEach((e, i) => e.style.setProperty('font-size', `${sizes[i] * 2}px`, 'important'));
    });
  } else {
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('Page.setFontSizes', { fontSizes: { standard: 32, fixed: 26 } });
  }
  await page.waitForTimeout(900);
}

/** Every visible control in `scope` (whole document by default): off screen, clipped by an ancestor, label outside, < 48 px. */
async function layout(page: Page, scope?: string) {
  return page.evaluate(
    ({ scope, min }) => {
      const root = scope ? document.querySelector(scope) : document.body;
      const vw = window.innerWidth;
      const sel = 'a[href], button, input:not([type=hidden]), select, textarea, [role=button], [role=tab], [role=radio], [role=checkbox], [role=switch]';
      const label = (el: Element) => (el.getAttribute('aria-label') || (el as HTMLElement).innerText || el.getAttribute('name') || el.getAttribute('placeholder') || el.tagName).replace(/\s+/g, ' ').trim().slice(0, 40);
      const off: Array<string> = [];
      const clippedByAncestor: Array<string> = [];
      const labelOut: Array<string> = [];
      const small: Array<string> = [];
      const midWord: Array<string> = [];
      const seen = new Set<Element>();
      let n = 0;
      (root ?? document.body).querySelectorAll(sel).forEach((el) => {
        const s = getComputedStyle(el);
        const r0 = el.getBoundingClientRect();
        if (!(r0.width > 0 && r0.height > 0) || s.visibility === 'hidden' || el.closest('[aria-hidden="true"], [inert]')) return;
        const choice = el.tagName === 'INPUT' && ['radio', 'checkbox'].includes((el as HTMLInputElement).type);
        const forLabel = choice && el.id ? document.querySelector(`label[for="${CSS.escape(el.id)}"]`) : null;
        const host = (el.tagName === 'INPUT' && (el.closest('label') || forLabel)) || el;
        if (seen.has(host)) return;
        seen.add(host);
        n++;
        const r = host.getBoundingClientRect();
        // inside a deliberate sideways scroller (chip strip)? then off-screen is by design
        let scroller = false;
        for (let a = host.parentElement; a && a !== document.body; a = a.parentElement) {
          const as = getComputedStyle(a);
          // a sideways-only strip (chip strip) is a deliberate scroller; a vertical page scroller (overflow-y auto makes
          // overflow-x compute to auto too) is not: content wider than it is clipped / a 2-D scroll (WCAG 1.4.10)
          if (/(auto|scroll)/.test(as.overflowX) && !/(auto|scroll)/.test(as.overflowY) && a.scrollWidth > a.clientWidth + 1) {
            scroller = true;
            break;
          }
          if (/(auto|scroll)/.test(as.overflowX) && /(auto|scroll)/.test(as.overflowY)) {
            const ar = a.getBoundingClientRect();
            if (r.right > ar.right + 1 || r.left < ar.left - 1) clippedByAncestor.push(`${label(el)} [${Math.round(r.left)}..${Math.round(r.right)}] wider than scroller ${a.tagName.toLowerCase()}.${a.className.toString().slice(0, 30)} [${Math.round(ar.left)}..${Math.round(ar.right)}]`);
            break;
          }
          if (/(hidden|clip)/.test(as.overflowX)) {
            const ar = a.getBoundingClientRect();
            if (r.right > ar.right + 1 || r.left < ar.left - 1) clippedByAncestor.push(`${label(el)} [${Math.round(r.left)}..${Math.round(r.right)}] in ${a.className.toString().slice(0, 40)} [${Math.round(ar.left)}..${Math.round(ar.right)}]`);
            break;
          }
        }
        if (!scroller && (r.right > vw + 0.5 || r.left < -0.5)) off.push(`${label(el)} [${Math.round(r.left)}..${Math.round(r.right)}]`);
        if (el.tagName === 'BUTTON' || el.getAttribute('role') === 'button') {
          const he = el as HTMLElement;
          // text that is shown (skip visually-hidden labels: clip / clip-path inset(50%))
          const rects: Array<DOMRect> = [];
          const tw = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
          for (let tn = tw.nextNode(); tn; tn = tw.nextNode()) {
            const pe = tn.parentElement!;
            const ps = getComputedStyle(pe);
            // round 8: a decorative aria-hidden glyph (vitals section chevron, fixed 20 px box) may overhang its own box
            // at double; it is not the label (false positive in round 6)
            if (pe.closest('[aria-hidden="true"]')) continue;
            if (ps.clipPath.startsWith('inset(50%') || ps.clip === 'rect(0px, 0px, 0px, 0px)' || pe.getBoundingClientRect().width <= 1) continue;
            const rg = document.createRange();
            rg.selectNodeContents(tn);
            rects.push(...[...rg.getClientRects()].filter((x) => x.width > 0));
          }
          const tr = rects.length ? { left: Math.min(...rects.map((x) => x.left)), right: Math.max(...rects.map((x) => x.right)), width: Math.max(...rects.map((x) => x.right)) - Math.min(...rects.map((x) => x.left)) } : { left: r.left, right: r.right, width: 0 };
          const tooWide = he.scrollWidth > he.clientWidth + 1 && getComputedStyle(he).overflowX !== 'visible' ? true : tr.width > 0 && (tr.right > r.right + 1 || tr.left < r.left - 1);
          if (tooWide || he.scrollWidth > he.clientWidth + 1) labelOut.push(`${label(el)} text ${Math.round(tr.width)} / box ${Math.round(r.width)} (scrollW ${he.scrollWidth} clientW ${he.clientWidth})`);
        }
        // a word broken in the middle (overflow-wrap: anywhere): one word, more than one line box
        const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
        for (let tn = walker.nextNode(); tn; tn = walker.nextNode()) {
          const txt = tn.textContent ?? '';
          for (const m of txt.matchAll(/[^\s\-‐–—/]{3,}/g)) {
            const wr = document.createRange();
            wr.setStart(tn, m.index!);
            wr.setEnd(tn, m.index! + m[0].length);
            const lines = new Set([...wr.getClientRects()].filter((x) => x.width > 0).map((x) => Math.round(x.top)));
            if (lines.size > 1) midWord.push(`${label(el)}: "${m[0]}" on ${lines.size} lines`);
          }
        }
        let w = r.width;
        let h = r.height;
        for (const pseudo of ['::after', '::before']) {
          const ps = getComputedStyle(host, pseudo);
          if (ps.content === 'none' || ps.position !== 'absolute') continue;
          const px = (v: string) => (v.endsWith('px') ? parseFloat(v) : 0);
          w = Math.max(w, r.width - px(ps.left) - px(ps.right));
          h = Math.max(h, r.height - px(ps.top) - px(ps.bottom));
        }
        if (w < min - 0.5 || h < min - 0.5) small.push(`${el.tagName.toLowerCase()} "${label(el)}" ${Math.round(w)}x${Math.round(h)}`);
      });
      return { n, sideways: document.documentElement.scrollWidth > vw + 1 ? `${document.documentElement.scrollWidth}>${vw}` : false, off, clippedByAncestor, labelOut, small, midWord };
    },
    { scope: scope ?? null, min: MIN },
  );
}

async function dockGeometry(page: Page) {
  return page.evaluate(() => {
    const g = document.querySelector('[role="group"][aria-label="Visit actions"]');
    if (!g) return null;
    const bs = [...g.querySelectorAll('button')].map((b) => {
      const r = b.getBoundingClientRect();
      return { text: (b.textContent ?? '').trim(), x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height), clipped: b.scrollWidth > b.clientWidth + 1 };
    });
    const rowsY = new Set(bs.map((b) => b.y));
    const fullWidth = bs.every((b) => Math.abs(b.w - bs[0].w) <= 1);
    return { buttons: bs, rows: rowsY.size, stacked: rowsY.size === bs.length && bs.length > 1, fullWidth, primaryLast: bs.length ? bs[bs.length - 1].y >= Math.max(...bs.map((b) => b.y)) : true, sideways: document.documentElement.scrollWidth > window.innerWidth + 1 };
  });
}
async function lastRowClear(page: Page) {
  await page.evaluate(() => {
    window.scrollTo(0, document.documentElement.scrollHeight);
    document.querySelectorAll('main, [data-amrs-shell-root] *').forEach((e) => {
      const el = e as HTMLElement;
      if (el.scrollHeight > el.clientHeight + 4 && /(auto|scroll)/.test(getComputedStyle(el).overflowY)) el.scrollTop = el.scrollHeight;
    });
  });
  await page.waitForTimeout(900);
  return page.evaluate(() => {
    const kids = [...document.querySelectorAll('main section, main li, main p, main h2, main h3')].filter((e) => e.getBoundingClientRect().height > 0 && !e.closest('[role="group"][aria-label="Visit actions"]'));
    const last = Math.max(...kids.map((e) => e.getBoundingClientRect().bottom));
    const g = document.querySelector('[role="group"][aria-label="Visit actions"]');
    const covers = [g?.parentElement?.parentElement ?? g?.parentElement, document.querySelector('nav[aria-label="Patient navigation"]')].filter(Boolean).map((e) => (e as Element).getBoundingClientRect().top);
    const cover = Math.min(...covers);
    return { last: Math.round(last), cover: Math.round(cover), clear: last <= cover + 1 };
  });
}

test.use({ serviceWorkers: 'block' });

test.describe('ui-tester verify 6: BUG-0085, BUG-0086 @ut-verify6', () => {
  test.beforeAll(() => {
    try {
      personaPassword();
    } catch {
      test.skip(true, 'persona users not seeded: make seed-personas');
    }
  });

  // ---------------- BUG-0085 ----------------
  for (const cfg of CFGS) {
    test(`BUG-0085 fresh phone: physician lands on Consultation, step 08 = 2 taps; nurse lands on Triage ${cfgName(cfg)}`, async ({ browser, api }, info) => {
      test.skip(info.project.name !== MAIN, 'makes its own phone contexts');
      test.setTimeout(4 * 60_000);
      const pt = await restPatient(api, 'Outpatient Consultation');
      const ctxs: Array<BrowserContext> = [];
      try {
        // physician, fresh context (empty local storage)
        const dr = await phone(browser, cfg);
        ctxs.push(dr.ctx);
        await apiSignIn(dr.ctx, 'physician');
        await go(dr.page, '/today');
        const before = await queueStorage(dr.page);
        let taps = 0;
        await queueTab(dr.page).click();
        taps++;
        const pressed = await pressedQueue(dr.page);
        const call = dr.page.getByRole('button', { name: `Call in ${pt.name}` });
        await expect(call, 'own patient in Consultation, Call in visible with no chip tap').toBeVisible({ timeout: 20_000 });
        const cb = (await call.boundingBox())!;
        const sp = await shot(dr.page, `0085-physician-queue-${cfgName(cfg)}`);
        const ax = await axe(dr.page);
        const storedOnArrival = await queueStorage(dr.page);
        await call.click();
        taps++;
        await expect(dr.page.getByRole('heading', { name: pt.name, level: 2 })).toBeVisible({ timeout: 30_000 });
        const inService = await dr.page.getByText(/In Service · Outpatient Consultation/).isVisible({ timeout: 10_000 }).catch(() => false);
        // nurse, fresh context
        const nu = await phone(browser, cfg);
        ctxs.push(nu.ctx);
        await apiSignIn(nu.ctx, 'nurse');
        await go(nu.page, '/today');
        await queueTab(nu.page).click();
        const nPressed = await pressedQueue(nu.page);
        const sn = await shot(nu.page, `0085-nurse-queue-${cfgName(cfg)}`);
        const nAx = await axe(nu.page);
        const row = {
          bug: 'BUG-0085',
          check: 'fresh phone',
          cfg: cfgName(cfg),
          physician: { storageBefore: before, pressed, storedOnArrival, taps, callInSize: `${Math.round(cb.width)}x${Math.round(cb.height)}`, callInCy: Math.round(((cb.y + cb.height / 2) / cfg.h) * 100), callInOnScreen: cb.y + cb.height <= cfg.h, inService, axe: ax, shot: sp },
          nurse: { pressed: nPressed, axe: nAx, shot: sn },
        };
        record(row);
        expect.soft(pressed, 'physician: Outpatient Consultation pressed on arrival').toEqual([expect.stringMatching(/^Outpatient Consultation/)]);
        expect.soft(taps, 'step 08 taps (budget 2)').toBeLessThanOrEqual(2);
        // Call in position / size: informational here (the shared dev queue holds other people's entries above ours;
        // the button's 48 px hit area is a pseudo-element, measured by the TASK-0050 journey spec)
        expect.soft(Object.keys(storedOnArrival).length, 'role default not stored on arrival').toBe(Object.keys(before).length);
        expect.soft(nPressed, 'nurse: Outpatient Triage pressed on arrival').toEqual([expect.stringMatching(/^Outpatient Triage/)]);
        expect.soft([...ax, ...nAx], 'axe serious/critical').toEqual([]);
      } finally {
        for (const c of ctxs) await c.close().catch(() => undefined);
        console.log(`UTV6 cleanup ${pt.name}: ${await voidPatient(api, pt.uuid)}`);
      }
    });
  }

  test('BUG-0085 last-used: after a chip tap, Queue (in-app and next launch) opens on that queue', async ({ browser }, info) => {
    test.skip(info.project.name !== MAIN, 'makes its own phone contexts');
    const cfg = CFGS[1];
    const a = await phone(browser, cfg);
    try {
      await apiSignIn(a.ctx, 'physician');
      await go(a.page, '/today');
      await queueTab(a.page).click();
      const arrive = await pressedQueue(a.page);
      await chip(a.page, 'Outpatient Triage').click();
      await expect(chip(a.page, 'Outpatient Triage')).toHaveAttribute('aria-pressed', 'true');
      const stored = await queueStorage(a.page);
      // in-app: Today, then Queue again
      await a.page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Today', exact: true }).click();
      await a.page.waitForTimeout(800);
      await queueTab(a.page).click();
      const inApp = await pressedQueue(a.page);
      // next visit of the app: new page in the same context (reload) and a fresh context with the same storage (relaunch)
      await go(a.page, '/queue');
      const reload = await pressedQueue(a.page);
      const state = await a.ctx.storageState();
      const b = await browser.newContext({ viewport: { width: cfg.w, height: cfg.h }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, storageState: { cookies: [], origins: state.origins }, serviceWorkers: 'block' });
      await apiSignIn(b, 'physician');
      const bp = await b.newPage();
      await go(bp, '/today');
      await queueTab(bp).click();
      const relaunch = await pressedQueue(bp);
      // tap another chip ("Test"), relaunch again
      await chip(bp, 'Test').click();
      await expect(chip(bp, 'Test')).toHaveAttribute('aria-pressed', 'true');
      await go(bp, '/queue');
      const afterTest = await pressedQueue(bp);
      await b.close();
      record({ bug: 'BUG-0085', check: 'last used', arrive, stored, inApp, reload, relaunch, afterTest });
      expect.soft(arrive, 'arrive: Consultation').toEqual([expect.stringMatching(/^Outpatient Consultation/)]);
      expect.soft(inApp, 'in-app: Triage').toEqual([expect.stringMatching(/^Outpatient Triage/)]);
      expect.soft(reload, 'reload: Triage').toEqual([expect.stringMatching(/^Outpatient Triage/)]);
      expect.soft(relaunch, 'relaunch: Triage').toEqual([expect.stringMatching(/^Outpatient Triage/)]);
      expect.soft(afterTest, 'after tapping Test: Test').toEqual([expect.stringMatching(/^Test/)]);
    } finally {
      await a.ctx.close().catch(() => undefined);
    }
  });

  test('BUG-0085 sign out + sign in as another user in the same tab: no carry-over', async ({ browser }, info) => {
    test.skip(info.project.name !== MAIN, 'makes its own phone contexts');
    test.setTimeout(5 * 60_000);
    const cfg = CFGS[1];
    const { ctx, page } = await phone(browser, cfg);
    const steps: Array<Record<string, unknown>> = [];
    try {
      // 1. physician picks Triage (not his default)
      await uiSignIn(page, 'persona-physician');
      await queueTab(page).click();
      const p1 = await pressedQueue(page);
      await chip(page, 'Outpatient Triage').click();
      await expect(chip(page, 'Outpatient Triage')).toHaveAttribute('aria-pressed', 'true');
      steps.push({ user: 'persona-physician', arrive: p1, picked: 'Outpatient Triage', storage: await queueStorage(page) });
      await uiSignOut(page);
      // 2. another doctor in the same tab: must land on Consultation (role default), not Triage
      await uiSignIn(page, 'test-clinician-a');
      await queueTab(page).click();
      const p2 = await pressedQueue(page);
      await shot(page, '0085-signout-clinicianA');
      await chip(page, 'Test').click();
      await expect(chip(page, 'Test')).toHaveAttribute('aria-pressed', 'true');
      steps.push({ user: 'test-clinician-a', arrive: p2, picked: 'Test', storage: await queueStorage(page) });
      await uiSignOut(page);
      // 3. nurse in the same tab: Triage (role default), not Test
      await uiSignIn(page, 'persona-nurse');
      await queueTab(page).click();
      const p3 = await pressedQueue(page);
      await shot(page, '0085-signout-nurse');
      steps.push({ user: 'persona-nurse', arrive: p3 });
      await uiSignOut(page);
      // 4. a user with no role rule (front desk) in the same tab: config defaultQueueUuid / first queue, not Test
      await uiSignIn(page, 'persona-frontdesk');
      const hasQueue = await queueTab(page).isVisible().catch(() => false);
      let p4: Array<string> | string = 'no Queue tab';
      if (hasQueue) {
        await queueTab(page).click();
        p4 = await pressedQueue(page);
      }
      steps.push({ user: 'persona-frontdesk', arrive: p4 });
      await uiSignOut(page);
      // 5. the first physician again: his own last-used (Triage)
      await uiSignIn(page, 'persona-physician');
      await queueTab(page).click();
      const p5 = await pressedQueue(page);
      steps.push({ user: 'persona-physician (again)', arrive: p5 });
      record({ bug: 'BUG-0085', check: 'sign out / sign in same tab', steps });
      expect.soft(p1, '1 physician arrives on Consultation').toEqual([expect.stringMatching(/^Outpatient Consultation/)]);
      expect.soft(p2, '2 clinician A arrives on Consultation, not the previous user\'s Triage').toEqual([expect.stringMatching(/^Outpatient Consultation/)]);
      expect.soft(p3, '3 nurse arrives on Triage, not the previous user\'s Test').toEqual([expect.stringMatching(/^Outpatient Triage/)]);
      if (Array.isArray(p4)) expect.soft(p4.some((x) => /^Test/.test(x)), '4 front desk does not inherit Test').toBeFalsy();
      expect.soft(p5, '5 physician again: own last-used Triage').toEqual([expect.stringMatching(/^Outpatient Triage/)]);
    } finally {
      if (steps.length) record({ bug: 'BUG-0085', check: 'sign out partial', steps });
      await ctx.close().catch(() => undefined);
    }
  });

  // ---------------- BUG-0086 ----------------
  for (const cfg of CFGS) {
    test(`BUG-0086 200 % text: dock, vitals, note, allergy / finish / sign-out sheets, register ${cfgName(cfg)}`, async ({ browser, api }, info) => {
      test.skip(info.project.name !== MAIN, 'makes its own phone contexts');
      test.setTimeout(12 * 60_000);
      const pt = await restPatient(api, null);
      const rows: Array<Record<string, unknown>> = [];
      const fails: Array<string> = [];
      const ctxs: Array<BrowserContext> = [];
      const check = (where: string, how: string, l: Awaited<ReturnType<typeof layout>>, ax: Array<string>, extra: Record<string, unknown> = {}) => {
        const row = { where, how, ...l, axe: ax, ...extra };
        rows.push(row);
        if (l.sideways) fails.push(`${where} ${how}: sideways ${l.sideways}`);
        if (l.off.length) fails.push(`${where} ${how}: off screen ${l.off.join('; ')}`);
        if (l.clippedByAncestor.length) fails.push(`${where} ${how}: clipped ${l.clippedByAncestor.join('; ')}`);
        if (l.labelOut.length) fails.push(`${where} ${how}: label outside button ${l.labelOut.join('; ')}`);
        if (l.midWord.length) fails.push(`${where} ${how}: word broken mid-word ${l.midWord.join('; ')}`);
        if (l.small.length) fails.push(`${where} ${how}: < 48 px ${l.small.join('; ')}`);
        if (ax.length) fails.push(`${where} ${how}: axe ${ax.join('; ')}`);
      };
      try {
        for (const how of ['100', 'double', 'browser'] as const) {
          const tag = `${cfgName(cfg)}-${how}`;
          const fresh = async (persona: string) => {
            const p = await phone(browser, cfg);
            ctxs.push(p.ctx);
            await apiSignIn(p.ctx, persona);
            if (how === 'browser') await sizeText(p.page, p.ctx, 'browser');
            return p;
          };
          const big = async (p: { page: Page; ctx: BrowserContext }) => {
            if (how === 'double') await sizeText(p.page, p.ctx, 'double');
          };
          const p = await fresh('physician');
          // summary + dock
          await go(p.page, `/patient/${pt.uuid}/summary`);
          await expect(p.page.getByRole('group', { name: 'Visit actions' })).toBeVisible({ timeout: 30_000 });
          await big(p);
          const dock = await dockGeometry(p.page);
          const end = await lastRowClear(p.page);
          await p.page.evaluate(() => window.scrollTo(0, 0));
          check('summary', how, await layout(p.page), await axe(p.page), { dock, end, shot: await shot(p.page, `0086-summary-${tag}`) });
          if (how === '100') {
            if (dock?.stacked) fails.push(`dock 100: stacked at 100 % (expected one row)`);
          } else {
            if (!dock?.stacked) fails.push(`dock ${how}: not stacked (${dock?.rows} rows)`);
            if (!dock?.primaryLast) fails.push(`dock ${how}: primary not last`);
          }
          if ((dock?.buttons ?? []).some((b) => b.clipped || b.h < 47.5 || b.w < 47.5)) fails.push(`dock ${how}: ${JSON.stringify(dock?.buttons)}`);
          if (!end.clear) fails.push(`dock ${how}: last row under the dock ${JSON.stringify(end)}`);
          // allergy sheet (2-button footer)
          await go(p.page, `/patient/${pt.uuid}/summary`);
          await p.page.getByRole('group', { name: 'Visit actions' }).getByRole('button', { name: 'Record allergies' }).click();
          const dlg = p.page.getByRole('dialog', { name: 'Add allergy' });
          await expect(dlg).toBeVisible();
          await dlg.getByRole('searchbox', { name: 'Search allergens' }).fill('peni');
          await dlg.getByRole('radio', { name: /^Penicillins/ }).first().click();
          await p.page.waitForTimeout(600);
          await big(p);
          const save = dlg.getByRole('button', { name: 'Save', exact: true });
          await save.scrollIntoViewIfNeeded();
          const sb = await save.boundingBox();
          check('allergy sheet', how, await layout(p.page, '[role="dialog"]'), await axe(p.page), { saveOnScreen: !!sb && sb.y >= 0 && sb.y + sb.height <= cfg.h, shot: await shot(p.page, `0086-allergy-${tag}`) });
          if (!(sb && sb.y >= 0 && sb.y + sb.height <= cfg.h)) fails.push(`allergy sheet ${how}: Save not reachable on screen`);
          // finish-visit sheet (2-button footer)
          await go(p.page, `/patient/${pt.uuid}/summary`);
          await p.page.getByRole('group', { name: 'Visit actions' }).getByRole('button', { name: 'Finish visit' }).click();
          const fin = p.page.getByRole('dialog').filter({ has: p.page.getByRole('button', { name: 'Keep visit open' }) });
          await expect(fin).toBeVisible();
          await p.page.waitForTimeout(500);
          await big(p);
          check('finish-visit sheet', how, await layout(p.page, '[role="dialog"]'), await axe(p.page), { shot: await shot(p.page, `0086-finish-${tag}`) });
          const keep = fin.getByRole('button', { name: 'Keep visit open' });
          await keep.scrollIntoViewIfNeeded();
          const kb = await keep.boundingBox();
          const fb = await fin.getByRole('button', { name: /Finish visit/ }).last().boundingBox();
          const footer = { keep: kb && { y: Math.round(kb.y), w: Math.round(kb.width), h: Math.round(kb.height) }, finish: fb && { y: Math.round(fb.y), w: Math.round(fb.width), h: Math.round(fb.height) }, onScreen: !!kb && kb.y >= 0 && kb.y + kb.height <= cfg.h };
          rows.push({ where: 'finish-visit footer', how, footer, shot: await shot(p.page, `0086-finish-footer-${tag}`) });
          if (!footer.onScreen) fails.push(`finish-visit footer ${how}: Keep visit open not reachable ${JSON.stringify(footer)}`);
          await keep.click();
          // vitals
          await go(p.page, `/patient/${pt.uuid}/vitals`);
          await expect(p.page.getByRole('button', { name: 'Save vitals' })).toBeVisible({ timeout: 30_000 });
          await big(p);
          check('vitals', how, await layout(p.page), await axe(p.page), { shot: await shot(p.page, `0086-vitals-${tag}`) });
          // new note
          await go(p.page, `/patient/${pt.uuid}/notes/new`);
          await p.page.waitForTimeout(800);
          await big(p);
          check('new note', how, await layout(p.page), await axe(p.page), { shot: await shot(p.page, `0086-note-${tag}`) });
          // sign-out sheet (2-button footer)
          await go(p.page, '/more');
          await p.page.getByRole('main').getByRole('button', { name: 'Sign out', exact: true }).click();
          await expect(p.page.getByRole('dialog', { name: /Sign out of AgenticMRS/ })).toBeVisible();
          await p.page.waitForTimeout(500);
          await big(p);
          check('sign-out sheet', how, await layout(p.page, '[role="dialog"]'), await axe(p.page), { shot: await shot(p.page, `0086-signout-${tag}`) });
          // design kit sheet: 3-tile grid3 row + 2-button footer (the only 3-column kit row; no product sheet has 3 footer buttons)
          await go(p.page, '/design/kit');
          const openSheet = p.page.getByRole('button', { name: /sheet/i }).first();
          if (await openSheet.isVisible().catch(() => false)) {
            await openSheet.click();
            await p.page.waitForTimeout(600);
            await big(p);
            check('design kit sheet (grid3 + footer)', how, await layout(p.page, '[role="dialog"]'), [], { shot: await shot(p.page, `0086-kitsheet-${tag}`) });
          }
          // register (front desk)
          const fd = await fresh('frontdesk');
          await go(fd.page, '/register');
          await p.page.waitForTimeout(300);
          await big(fd);
          check('register', how, await layout(fd.page), await axe(fd.page), { shot: await shot(fd.page, `0086-register-${tag}`) });
          await fd.page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
          await shot(fd.page, `0086-register-end-${tag}`);
          await p.ctx.close();
          await fd.ctx.close();
        }
      } finally {
        record({ bug: 'BUG-0086', cfg: cfgName(cfg), rows, fails });
        for (const c of ctxs) await c.close().catch(() => undefined);
        console.log(`UTV6 cleanup ${pt.name}: ${await voidPatient(api, pt.uuid)}`);
      }
      expect.soft(fails, 'BUG-0086 200 % layout').toEqual([]);
    });
  }
});

// =====================================================================================================================
// ui-tester, verification round 8 (bundle live 2026-12-16T05:20Z): BUG-0088 (Segmented wraps, 2 + 2 at double, 48 px,
// no overlapping hit areas, APG radio-group keys) and BUG-0089 ("Change" in .picked rows never split; drops below the
// name at double; chips / dock pills no mid-word breaks). Artifacts: artifacts/ut-verify8.
// Run: npx playwright test specs/ui-tester-verify6.spec.ts --project=phone-390x844-light -g "verify 8" --output=artifacts/ut-verify8/test-results --reporter=list
// =====================================================================================================================
const OUT8 = path.join(ARTIFACTS, 'ut-verify8');
const CFGS8: Array<Cfg> = [
  { w: 360, h: 800, theme: 'light' },
  { w: 390, h: 844, theme: 'light' },
  { w: 430, h: 932, theme: 'light' },
  { w: 360, h: 800, theme: 'dark' },
  { w: 390, h: 844, theme: 'dark' },
  { w: 430, h: 932, theme: 'dark' },
];
const record8 = (row: Record<string, unknown>) => {
  fs.mkdirSync(OUT8, { recursive: true });
  fs.appendFileSync(path.join(OUT8, 'results.jsonl'), JSON.stringify({ at: new Date().toISOString(), ...row }) + '\n');
  console.log(`UTV8 ${JSON.stringify(row).slice(0, 1200)}`);
};
async function shot8(page: Page, name: string) {
  const file = path.join(OUT8, 'screens', `${name}.png`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await page.screenshot({ path: file });
  return path.relative(path.join(__dirname, '..', '..', '..'), file);
}

interface SegAudit {
  label: string;
  need: string | null;
  n: number;
  rows: Array<number>;
  card: string;
  minHit: number;
  outsideGroup: Array<string>;
  outsideCard: Array<string>;
  offScreen: Array<string>;
  overlaps: Array<string>;
  midWord: Array<string>;
  labelOut: Array<string>;
  opts: Array<{ text: string; x: number; y: number; w: number; h: number; hitH: number; lines: number }>;
}
/** Every visible radiogroup rendered by the kit Segmented (it carries data-need) in `scope`. */
async function segAudits(page: Page, scope?: string): Promise<Array<SegAudit>> {
  return page.evaluate((scope) => {
    const root = (scope ? document.querySelector(scope) : document.body) ?? document.body;
    const vw = window.innerWidth;
    const px = (v: string) => (v.endsWith('px') ? parseFloat(v) : 0);
    const out: Array<SegAudit> = [];
    root.querySelectorAll<HTMLElement>('[role="radiogroup"][data-need]').forEach((g) => {
      const gr = g.getBoundingClientRect();
      if (!(gr.width > 0 && gr.height > 0)) return;
      let card: Element | null = g.parentElement;
      while (card && card !== document.body && !/__card___|__sheet|role-dialog/.test(card.className.toString()) && card.getAttribute('role') !== 'dialog') card = card.parentElement;
      if (!card || card === document.body) card = g.closest('main') ?? document.body;
      const cr = card.getBoundingClientRect();
      const radios = [...g.querySelectorAll<HTMLElement>('[role="radio"]')];
      const hits: Array<{ t: string; l: number; r: number; tp: number; b: number }> = [];
      const a: SegAudit = { label: g.getAttribute('aria-label') ?? '', need: g.getAttribute('data-need'), n: radios.length, rows: [], card: `${card.className.toString().replace(/-esm-agenticmrs-ui__/g, '').slice(0, 40)} [${Math.round(cr.left)}..${Math.round(cr.right)}]`, minHit: 999, outsideGroup: [], outsideCard: [], offScreen: [], overlaps: [], midWord: [], labelOut: [], opts: [] };
      for (const b of radios) {
        const r = b.getBoundingClientRect();
        const t = (b.textContent ?? '').replace(/\s+/g, ' ').trim();
        const af = getComputedStyle(b, '::after');
        const abs = af.content !== 'none' && af.position === 'absolute';
        const hit = { t, l: abs ? r.left + px(af.left) : r.left, r: abs ? r.right - px(af.right) : r.right, tp: abs ? r.top + px(af.top) : r.top, b: abs ? r.bottom - px(af.bottom) : r.bottom };
        hits.push(hit);
        const hitH = hit.b - hit.tp;
        const hitW = hit.r - hit.l;
        a.minHit = Math.min(a.minHit, Math.round(Math.min(hitH, hitW)));
        // text lines + mid-word breaks
        const tops = new Set<number>();
        let tl = Infinity;
        let tr = -Infinity;
        const tw = document.createTreeWalker(b, NodeFilter.SHOW_TEXT);
        for (let tn = tw.nextNode(); tn; tn = tw.nextNode()) {
          const rg = document.createRange();
          rg.selectNodeContents(tn);
          for (const x of rg.getClientRects()) if (x.width > 0) {
            tops.add(Math.round(x.top));
            tl = Math.min(tl, x.left);
            tr = Math.max(tr, x.right);
          }
          const txt = tn.textContent ?? '';
          for (const m of txt.matchAll(/[^\s\-‐–—/]{3,}/g)) {
            const wr = document.createRange();
            wr.setStart(tn, m.index!);
            wr.setEnd(tn, m.index! + m[0].length);
            const lines = new Set([...wr.getClientRects()].filter((x) => x.width > 0).map((x) => Math.round(x.top)));
            if (lines.size > 1) a.midWord.push(`"${m[0]}" on ${lines.size} lines`);
          }
        }
        if (tl < r.left - 1 || tr > r.right + 1) a.labelOut.push(`${t} text [${Math.round(tl)}..${Math.round(tr)}] box [${Math.round(r.left)}..${Math.round(r.right)}]`);
        a.opts.push({ text: t, x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height), hitH: Math.round(hitH), lines: tops.size });
        if (r.left < gr.left - 1 || r.right > gr.right + 1 || r.bottom > gr.bottom + 1) a.outsideGroup.push(`${t} [${Math.round(r.left)}..${Math.round(r.right)}] group [${Math.round(gr.left)}..${Math.round(gr.right)}]`);
        if (r.left < cr.left - 1 || r.right > cr.right + 1) a.outsideCard.push(`${t} [${Math.round(r.left)}..${Math.round(r.right)}]`);
        if (r.left < -0.5 || r.right > vw + 0.5) a.offScreen.push(`${t} [${Math.round(r.left)}..${Math.round(r.right)}]`);
      }
      const rowTops: Array<number> = [];
      for (const o of a.opts) {
        const i = rowTops.findIndex((y) => Math.abs(y - o.y) <= 2);
        if (i < 0) rowTops.push(o.y);
      }
      rowTops.sort((x, y) => x - y);
      a.rows = rowTops.map((y) => a.opts.filter((o) => Math.abs(o.y - y) <= 2).length);
      for (let i = 0; i < hits.length; i++)
        for (let j = i + 1; j < hits.length; j++) {
          const ox = Math.min(hits[i].r, hits[j].r) - Math.max(hits[i].l, hits[j].l);
          const oy = Math.min(hits[i].b, hits[j].b) - Math.max(hits[i].tp, hits[j].tp);
          if (ox > 0.5 && oy > 0.5) a.overlaps.push(`${hits[i].t} x ${hits[j].t} (${Math.round(ox)}x${Math.round(oy)})`);
        }
      out.push(a);
    });
    return out;
  }, scope ?? null);
}

/** "name + Change" rows (.picked) in `scope`: Change on one line, never split, below the name when it does not fit, >= 48 px. */
async function pickedAudit(page: Page, scope: string) {
  return page.evaluate((scope) => {
    const px = (v: string) => (v.endsWith('px') ? parseFloat(v) : 0);
    const vw = window.innerWidth;
    return [...(document.querySelector(scope) ?? document.body).querySelectorAll<HTMLElement>('[class*="__picked___"]')]
      .filter((row) => row.getBoundingClientRect().height > 0)
      .map((row) => {
        const rr = row.getBoundingClientRect();
        const name = row.firstElementChild as HTMLElement | null;
        const btn = [...row.querySelectorAll<HTMLElement>('button')].pop() ?? null;
        const nr = name?.getBoundingClientRect();
        const br = btn?.getBoundingClientRect();
        const lines = (el: Element | null) => {
          if (!el) return 0;
          const rg = document.createRange();
          rg.selectNodeContents(el);
          return new Set([...rg.getClientRects()].filter((x) => x.width > 0).map((x) => Math.round(x.top))).size;
        };
        const midWord: Array<string> = [];
        const tw = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
        for (let tn = tw.nextNode(); tn; tn = tw.nextNode()) {
          for (const m of (tn.textContent ?? '').matchAll(/[^\s\-‐–—/·]{3,}/g)) {
            const wr = document.createRange();
            wr.setStart(tn, m.index!);
            wr.setEnd(tn, m.index! + m[0].length);
            const l = new Set([...wr.getClientRects()].filter((x) => x.width > 0).map((x) => Math.round(x.top)));
            // a word wider than the whole row may split by design (overflow-wrap: anywhere on the name)
            if (l.size > 1 && wr.getBoundingClientRect().width < rr.width - 2) midWord.push(`"${m[0]}" on ${l.size} lines`);
          }
        }
        let hitH = br ? br.height : 0;
        let hitW = br ? br.width : 0;
        if (btn && br) {
          for (const ps of ['::after', '::before']) {
            const s = getComputedStyle(btn, ps);
            if (s.content === 'none' || s.position !== 'absolute') continue;
            hitH = Math.max(hitH, br.height - px(s.top) - px(s.bottom));
            hitW = Math.max(hitW, br.width - px(s.left) - px(s.right));
          }
        }
        return {
          name: (name?.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 50),
          button: (btn?.textContent ?? '').trim(),
          row: { x: Math.round(rr.left), w: Math.round(rr.width) },
          nameBox: nr && { x: Math.round(nr.left), y: Math.round(nr.top), w: Math.round(nr.width), b: Math.round(nr.bottom) },
          btnBox: br && { x: Math.round(br.left), y: Math.round(br.top), w: Math.round(br.width), h: Math.round(br.height), r: Math.round(br.right) },
          btnLines: lines(btn),
          below: !!(nr && br && br.top >= nr.bottom - 1),
          sameRow: !!(nr && br && br.top < nr.bottom - 1),
          rightAligned: !!(br && Math.abs(br.right - rr.right) <= 2),
          btnInRow: !!(br && br.left >= rr.left - 1 && br.right <= rr.right + 1 && br.right <= vw + 0.5),
          hit: `${Math.round(hitW)}x${Math.round(hitH)}`,
          hitOk: hitH >= 47.5 && hitW >= 47.5,
          midWord,
        };
      });
  }, scope);
}

/** Order form: Meds -> Paracetamol picked. */
async function openOrderMed(page: Page, uuid: string) {
  await go(page, `/patient/${uuid}/orders`);
  await page.getByRole('button', { name: 'New order' }).click();
  await page.getByRole('radio', { name: 'Meds' }).click();
  await page.getByRole('searchbox', { name: 'Search medicines' }).fill('Paracetamol 500');
  await page.getByRole('radio', { name: 'Paracetamol 500mg Tablet', exact: true }).click();
  await expect(page.getByRole('group', { name: 'How often', exact: true })).toBeVisible({ timeout: 20_000 });
  await page.waitForTimeout(500);
}

test.describe('ui-tester verify 8: BUG-0088, BUG-0089 @ut-verify8', () => {
  test.beforeAll(() => {
    try {
      personaPassword();
    } catch {
      test.skip(true, 'persona users not seeded: make seed-personas');
    }
  });

  for (const cfg of CFGS8) {
    test(`verify 8 Segmented + picked rows + chips/dock, 100 / double / browser ${cfgName(cfg)}`, async ({ browser, api }, info) => {
      test.skip(info.project.name !== MAIN, 'makes its own phone contexts');
      test.setTimeout(15 * 60_000);
      const pt = await restPatient(api, null);
      const rows: Array<Record<string, unknown>> = [];
      const fails: Array<string> = [];
      const ctxs: Array<BrowserContext> = [];
      const seen = new Set<string>();
      const segCheck = (where: string, how: string, segs: Array<SegAudit>) => {
        for (const s of segs) {
          seen.add(`${s.label}@${how}`);
          const id = `${where} ${how} seg "${s.label}"`;
          if (s.offScreen.length) fails.push(`${id}: off screen ${s.offScreen.join('; ')}`);
          if (s.outsideGroup.length) fails.push(`${id}: outside its track ${s.outsideGroup.join('; ')}`);
          if (s.outsideCard.length) fails.push(`${id}: outside card ${s.card}: ${s.outsideCard.join('; ')}`);
          if (s.overlaps.length) fails.push(`${id}: hit areas overlap ${s.overlaps.join('; ')}`);
          if (s.midWord.length) fails.push(`${id}: mid-word ${s.midWord.join('; ')}`);
          if (s.labelOut.length) fails.push(`${id}: label outside pill ${s.labelOut.join('; ')}`);
          if (s.minHit < 47.5) fails.push(`${id}: hit < 48 (${s.minHit}) ${JSON.stringify(s.opts)}`);
          if (how === '100' && s.rows.length !== 1) fails.push(`${id}: ${s.rows.join('+')} rows at 100 % (expected 1)`);
          if (s.label === 'Sex' && how === 'double' && s.rows.join('+') !== '2+2') fails.push(`${id}: rows ${s.rows.join('+')} at double (expected 2+2)`);
        }
      };
      const pickCheck = (where: string, how: string, ps: Awaited<ReturnType<typeof pickedAudit>>) => {
        if (!ps.length) fails.push(`${where} ${how}: no .picked row found`);
        for (const p of ps) {
          const id = `${where} ${how} picked "${p.name}"`;
          if (p.btnLines !== 1) fails.push(`${id}: "${p.button}" on ${p.btnLines} lines`);
          if (p.midWord.length) fails.push(`${id}: mid-word ${p.midWord.join('; ')}`);
          if (!p.btnInRow) fails.push(`${id}: button outside row ${JSON.stringify(p.btnBox)} row ${JSON.stringify(p.row)}`);
          if (!p.hitOk) fails.push(`${id}: hit ${p.hit} < 48`);
          if (how === 'double' && !p.below) fails.push(`${id}: at double "${p.button}" not below the name ${JSON.stringify({ n: p.nameBox, b: p.btnBox })}`);
        }
      };
      const layCheck = (where: string, how: string, l: Awaited<ReturnType<typeof layout>>, ax: Array<string>) => {
        if (l.sideways) fails.push(`${where} ${how}: sideways ${l.sideways}`);
        if (l.off.length) fails.push(`${where} ${how}: off screen ${l.off.join('; ')}`);
        if (l.clippedByAncestor.length) fails.push(`${where} ${how}: clipped ${l.clippedByAncestor.join('; ')}`);
        if (l.labelOut.length) fails.push(`${where} ${how}: label outside button ${l.labelOut.join('; ')}`);
        if (l.midWord.length) fails.push(`${where} ${how}: mid-word ${l.midWord.join('; ')}`);
        if (l.small.length) fails.push(`${where} ${how}: < 48 px ${l.small.join('; ')}`);
        if (ax.length) fails.push(`${where} ${how}: axe ${ax.join('; ')}`);
      };
      const step = async (where: string, how: string, fn: () => Promise<void>) => {
        try {
          await fn();
        } catch (e) {
          fails.push(`${where} ${how}: step error ${String(e).split('\n')[0].slice(0, 200)}`);
        }
      };
      try {
        for (const how of ['100', 'double', 'browser'] as const) {
          const tag = `${cfgName(cfg)}-${how}`;
          const fresh = async (persona: string) => {
            const p = await phone(browser, cfg);
            ctxs.push(p.ctx);
            await apiSignIn(p.ctx, persona);
            if (how === 'browser') await sizeText(p.page, p.ctx, 'browser');
            return p;
          };
          const big = async (p: { page: Page; ctx: BrowserContext }) => {
            if (how === 'double') await sizeText(p.page, p.ctx, 'double');
          };
          // ---- register (front desk): Sex + How to enter birth
          const fd = await fresh('frontdesk');
          await step('register', how, async () => {
            await go(fd.page, '/register');
            await expect(fd.page.getByRole('radiogroup', { name: 'Sex', exact: true })).toBeVisible({ timeout: 30_000 });
            await big(fd);
            await fd.page.getByRole('radiogroup', { name: 'Sex', exact: true }).scrollIntoViewIfNeeded();
            const segs = await segAudits(fd.page);
            const l = await layout(fd.page);
            const ax = await axe(fd.page);
            segCheck('register', how, segs);
            layCheck('register', how, l, ax);
            rows.push({ where: 'register', how, segs, layout: l, axe: ax, shot: await shot8(fd.page, `register-${tag}`) });
          });
          // ---- patients: Today's list
          await step('patients', how, async () => {
            await go(fd.page, '/patients');
            await big(fd);
            const segs = await segAudits(fd.page);
            segCheck('patients', how, segs);
            rows.push({ where: 'patients', how, segs, shot: await shot8(fd.page, `patients-${tag}`) });
          });
          await fd.ctx.close();
          const p = await fresh('physician');
          // ---- summary + dock: no mid-word in dock pills
          await step('summary', how, async () => {
            await go(p.page, `/patient/${pt.uuid}/summary`);
            await expect(p.page.getByRole('group', { name: 'Visit actions' })).toBeVisible({ timeout: 30_000 });
            await big(p);
            const dock = await dockGeometry(p.page);
            const l = await layout(p.page, '[role="group"][aria-label="Visit actions"]');
            const ax = await axe(p.page);
            layCheck('dock', how, l, ax);
            if ((dock?.buttons ?? []).some((b) => b.clipped || b.h < 47.5 || b.w < 47.5)) fails.push(`dock ${how}: ${JSON.stringify(dock?.buttons)}`);
            if (dock?.sideways) fails.push(`dock ${how}: sideways`);
            rows.push({ where: 'dock', how, dock, layout: l, axe: ax, shot: await shot8(p.page, `dock-${tag}`) });
          });
          // ---- allergy sheet: Penicillins picked -> Change; Severity
          await step('allergy sheet', how, async () => {
            await go(p.page, `/patient/${pt.uuid}/summary`);
            await p.page.getByRole('group', { name: 'Visit actions' }).getByRole('button', { name: 'Record allergies' }).click();
            const dlg = p.page.getByRole('dialog', { name: 'Add allergy' });
            await expect(dlg).toBeVisible();
            await dlg.getByRole('searchbox', { name: 'Search allergens' }).fill('peni');
            await dlg.getByRole('radio', { name: /^Penicillins/ }).first().click();
            await p.page.waitForTimeout(600);
            await big(p);
            await dlg.getByRole('button', { name: 'Change', exact: true }).scrollIntoViewIfNeeded();
            const pk = await pickedAudit(p.page, '[role="dialog"]');
            const segs = await segAudits(p.page, '[role="dialog"]');
            const l = await layout(p.page, '[role="dialog"]');
            const ax = await axe(p.page);
            pickCheck('allergy sheet', how, pk);
            segCheck('allergy sheet', how, segs);
            layCheck('allergy sheet', how, l, ax);
            rows.push({ where: 'allergy sheet', how, picked: pk, segs, layout: l, axe: ax, shot: await shot8(p.page, `allergy-${tag}`) });
            await dlg.getByRole('radiogroup').first().scrollIntoViewIfNeeded().catch(() => undefined);
            await shot8(p.page, `allergy-severity-${tag}`);
          });
          // ---- diagnoses sheet (problems): picked row
          await step('diagnoses sheet', how, async () => {
            await go(p.page, `/patient/${pt.uuid}/problems`);
            await p.page.getByRole('button', { name: 'Add diagnoses' }).first().click();
            const dlg = p.page.getByRole('dialog', { name: 'Add diagnoses' });
            await expect(dlg).toBeVisible();
            await dlg.getByRole('searchbox', { name: 'Search diagnoses' }).first().fill('hypertension');
            await dlg.getByRole('radiogroup', { name: 'Matching diagnoses' }).getByRole('radio').first().click({ timeout: 20_000 });
            await p.page.waitForTimeout(600);
            await big(p);
            await dlg.getByRole('button', { name: 'Change', exact: true }).first().scrollIntoViewIfNeeded();
            const pk = await pickedAudit(p.page, '[role="dialog"]');
            const segs = await segAudits(p.page, '[role="dialog"]');
            const ax = await axe(p.page);
            pickCheck('diagnoses sheet', how, pk);
            segCheck('diagnoses sheet', how, segs);
            if (ax.length) fails.push(`diagnoses sheet ${how}: axe ${ax.join('; ')}`);
            rows.push({ where: 'diagnoses sheet', how, picked: pk, segs, axe: ax, shot: await shot8(p.page, `diagnoses-${tag}`) });
          });
          // ---- order form: medicine picked -> Change; What to order, Urgency; chips no mid-word
          await step('order form', how, async () => {
            await openOrderMed(p.page, pt.uuid);
            await big(p);
            const pk = await pickedAudit(p.page, 'main');
            const segs = await segAudits(p.page, 'main');
            const l = await layout(p.page, 'main');
            const ax = await axe(p.page);
            pickCheck('order form', how, pk);
            segCheck('order form', how, segs);
            layCheck('order form', how, l, ax);
            await p.page.getByRole('button', { name: 'Change', exact: true }).first().scrollIntoViewIfNeeded().catch(() => undefined);
            const s1 = await shot8(p.page, `order-picked-${tag}`);
            await p.page.getByRole('group', { name: 'How often', exact: true }).scrollIntoViewIfNeeded();
            const s2 = await shot8(p.page, `order-chips-${tag}`);
            await p.page.getByRole('radiogroup', { name: 'Urgency' }).first().scrollIntoViewIfNeeded().catch(() => undefined);
            const s3 = await shot8(p.page, `order-urgency-${tag}`);
            rows.push({ where: 'order form', how, picked: pk, segs, layout: l, axe: ax, shots: [s1, s2, s3] });
          });
          // ---- order form, lab: test picked -> Change; Urgency (Routine / Urgent / Emergency)
          await step('order form lab', how, async () => {
            await go(p.page, `/patient/${pt.uuid}/orders`);
            await p.page.getByRole('button', { name: 'New order' }).click();
            await expect(p.page.getByRole('radio', { name: 'Labs' })).toBeChecked();
            await p.page.getByRole('searchbox', { name: 'Search tests' }).fill('white blood');
            await p.page.getByRole('radio', { name: 'White blood cells', exact: true }).click();
            await expect(p.page.getByRole('radiogroup', { name: 'Urgency' }).first()).toBeVisible({ timeout: 20_000 });
            await p.page.waitForTimeout(500);
            await big(p);
            const pk = await pickedAudit(p.page, 'main');
            const segs = await segAudits(p.page, 'main');
            const l = await layout(p.page, 'main');
            const ax = await axe(p.page);
            pickCheck('order form lab', how, pk);
            segCheck('order form lab', how, segs);
            layCheck('order form lab', how, l, ax);
            await p.page.getByRole('radiogroup', { name: 'Urgency' }).first().scrollIntoViewIfNeeded();
            rows.push({ where: 'order form lab', how, picked: pk, segs, layout: l, axe: ax, shot: await shot8(p.page, `order-lab-${tag}`) });
          });
          // ---- new note: Kind of note
          await step('new note', how, async () => {
            await go(p.page, `/patient/${pt.uuid}/notes/new`);
            await p.page.waitForTimeout(800);
            await big(p);
            const segs = await segAudits(p.page);
            segCheck('new note', how, segs);
            rows.push({ where: 'new note', how, segs, shot: await shot8(p.page, `note-${tag}`) });
          });
          // ---- vitals: unit switches + section toggles (false-positive fix)
          await step('vitals', how, async () => {
            await go(p.page, `/patient/${pt.uuid}/vitals`);
            await expect(p.page.getByRole('button', { name: 'Save vitals' })).toBeVisible({ timeout: 30_000 });
            await big(p);
            const segs = await segAudits(p.page);
            const l = await layout(p.page);
            const ax = await axe(p.page);
            segCheck('vitals', how, segs);
            layCheck('vitals', how, l, ax);
            rows.push({ where: 'vitals', how, segs, layout: l, axe: ax, shot: await shot8(p.page, `vitals-${tag}`) });
          });
          // ---- queue: All / Mine
          await step('queue', how, async () => {
            await go(p.page, '/queue');
            await p.page.waitForTimeout(800);
            await big(p);
            const segs = await segAudits(p.page);
            segCheck('queue', how, segs);
            rows.push({ where: 'queue', how, segs, shot: await shot8(p.page, `queue-${tag}`) });
          });
          // ---- more: Theme
          await step('more', how, async () => {
            await go(p.page, '/more');
            await big(p);
            await p.page.getByRole('radiogroup', { name: 'Theme' }).scrollIntoViewIfNeeded().catch(() => undefined);
            const segs = await segAudits(p.page);
            const ax = await axe(p.page);
            segCheck('more', how, segs);
            if (ax.length) fails.push(`more ${how}: axe ${ax.join('; ')}`);
            rows.push({ where: 'more', how, segs, axe: ax, shot: await shot8(p.page, `more-${tag}`) });
          });
          await p.ctx.close();
        }
        // every named Segmented call site was found at 100 %
        for (const want of ['Sex', 'How to enter birth', "Today's list", 'Kind of note', 'Urgency', 'What to order', 'Theme', 'Show patients with staff', 'Severity']) {
          if (!seen.has(`${want}@100`)) fails.push(`Segmented "${want}" not found at 100 %`);
        }
      } finally {
        record8({ check: 'segmented+picked', cfg: cfgName(cfg), seen: [...seen], rows, fails });
        for (const c of ctxs) await c.close().catch(() => undefined);
        console.log(`UTV8 cleanup ${pt.name}: ${await voidPatient(api, pt.uuid)}`);
      }
      expect.soft(fails, 'BUG-0088 / BUG-0089').toEqual([]);
    });
  }

  for (const cfg of [CFGS8[0], CFGS8[4]]) {
    test(`verify 8 keyboard: Segmented one tab stop, arrows move + choose with wrap, Home / End ${cfgName(cfg)}`, async ({ browser }, info) => {
      test.skip(info.project.name !== MAIN, 'makes its own phone contexts');
      const { ctx, page } = await phone(browser, cfg);
      const log: Array<Record<string, unknown>> = [];
      try {
        await apiSignIn(ctx, 'frontdesk');
        await go(page, '/register');
        const sex = page.getByRole('radiogroup', { name: 'Sex', exact: true });
        await expect(sex).toBeVisible({ timeout: 30_000 });
        const state = () =>
          sex.evaluate((g) => {
            const rs = [...g.querySelectorAll<HTMLElement>('[role="radio"]')];
            const a = document.activeElement as HTMLElement | null;
            return {
              focus: a && g.contains(a) ? (a.textContent ?? '').trim() : `outside:${a?.tagName.toLowerCase()}${a?.getAttribute('aria-label') ? `[${a.getAttribute('aria-label')}]` : ''}`,
              checked: rs.filter((r) => r.getAttribute('aria-checked') === 'true').map((r) => (r.textContent ?? '').trim()),
              tabbable: rs.filter((r) => r.tabIndex >= 0).map((r) => (r.textContent ?? '').trim()),
            };
          });
        const press = async (k: string) => {
          await page.keyboard.press(k);
          await page.waitForTimeout(150);
          const s = await state();
          log.push({ key: k, ...s });
          return s;
        };
        log.push({ key: 'initial', ...(await state()) });
        // enter the group from the field before it: Tab
        await page.getByLabel(/Family name/i).first().focus();
        const in1 = await press('Tab');
        const out1 = await press('Tab');
        const back = await press('Shift+Tab');
        const r1 = await press('ArrowRight');
        const r2 = await press('ArrowRight');
        const r3 = await press('ArrowRight');
        const wrapF = await press('ArrowRight');
        const wrapB = await press('ArrowLeft');
        const home = await press('Home');
        const end = await press('End');
        const down = await press('ArrowDown');
        const up = await press('ArrowUp');
        await press('End');
        await press('Tab');
        const reenter = await press('Shift+Tab');
        // DOB group: same pattern, one tab stop
        const dob = page.getByRole('radiogroup', { name: 'How to enter birth' });
        const dobTab = await dob.evaluate((g) => [...g.querySelectorAll<HTMLElement>('[role="radio"]')].filter((r) => r.tabIndex >= 0).length);
        await dob.getByRole('radio').first().focus();
        await page.keyboard.press('ArrowRight');
        await page.waitForTimeout(200);
        const dobAfter = await dob.evaluate((g) => [...g.querySelectorAll<HTMLElement>('[role="radio"]')].map((r) => `${(r.textContent ?? '').trim()}:${r.getAttribute('aria-checked')}:${r.tabIndex}`));
        const ageFields = await page.getByLabel('Years').isVisible().catch(() => false);
        const sp = await shot8(page, `keyboard-${cfgName(cfg)}`);
        record8({ check: 'keyboard', cfg: cfgName(cfg), log, dobTab, dobAfter, ageFields, shot: sp });
        expect.soft(log[0].tabbable, 'initial: exactly one tab stop (first option, none chosen)').toEqual(['Female']);
        expect.soft(in1.focus, 'Tab from Family name lands in Sex on first option').toBe('Female');
        expect.soft(String(out1.focus).startsWith('outside'), 'second Tab leaves the group (one tab stop)').toBeTruthy();
        expect.soft(back.focus, 'Shift+Tab returns to the group').toBe('Female');
        expect.soft([r1, r2, r3].map((s) => `${s.focus}/${s.checked.join()}`), 'ArrowRight moves + chooses').toEqual(['Male/Male', 'Other/Other', 'Unknown/Unknown']);
        expect.soft(`${wrapF.focus}/${wrapF.checked.join()}`, 'ArrowRight on last wraps to first').toBe('Female/Female');
        expect.soft(`${wrapB.focus}/${wrapB.checked.join()}`, 'ArrowLeft on first wraps to last').toBe('Unknown/Unknown');
        expect.soft(`${home.focus}/${home.checked.join()}`, 'Home').toBe('Female/Female');
        expect.soft(`${end.focus}/${end.checked.join()}`, 'End').toBe('Unknown/Unknown');
        expect.soft(`${down.focus}/${down.checked.join()}`, 'ArrowDown wraps to first').toBe('Female/Female');
        expect.soft(`${up.focus}/${up.checked.join()}`, 'ArrowUp wraps to last').toBe('Unknown/Unknown');
        expect.soft(reenter.focus, 'Shift+Tab back in lands on the chosen option').toBe('Unknown');
        expect.soft(reenter.tabbable, 'one tab stop = the chosen option').toEqual(['Unknown']);
        expect.soft(dobTab, 'DOB group: one tab stop').toBe(1);
        expect.soft(ageFields, 'DOB ArrowRight -> Estimated age fields shown').toBeTruthy();
      } finally {
        if (log.length) record8({ check: 'keyboard partial', cfg: cfgName(cfg), log });
        await ctx.close().catch(() => undefined);
      }
    });
  }
});
