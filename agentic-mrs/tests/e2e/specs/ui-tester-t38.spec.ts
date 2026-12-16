/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * ui-tester, TASK-0038 review (independent of the builders' humanizer-t38a/b specs: other probes, other patients where
 * possible). Read-only: every REST/FHIR write is aborted in the browser and the App fixture asserts none was attempted.
 * Synthea only (fictitious):
 *   A = Dennis979 Keturah238 Stiedemann542 (active visit, 2 active meds), C = Ernie189 Fletcher87 Tremblay80 (no visit,
 *   old vitals), K = Bonita405 Bayer639 (child, 2 y), P = Ramón841 Guillen740 (Oxycodone/Acetaminophen active).
 * Covers: #3 (icons-only tab bar keeps names + 48 px at 200 %), #4 (no crumb with a banner), #9 (one selected tab on
 * every tab + Assistant fills only while open), #10 (latest line), #17 (coded peanut -> Food), #19 (Sign out asks first),
 * #8 (one control line), #13, BUG-0038 (no line break inside a word of the drug name, measured with Range rects).
 * Live AI (#7 on a real proposal) is tagged @live-ai and excluded from the offline regression.
 */
import { AxeBuilder, BASE, LOCATION, REST, expect, test, type Page } from '../fixtures';
import { assertSynthetic } from '../data';

const A = { uuid: '0ff1d54c-091e-4d01-9df2-ca1369f23f3e', name: 'Dennis979 Keturah238 Stiedemann542' };
const C = { uuid: '557d1efa-b28b-4fd4-a2d3-c884aab64546', name: 'Ernie189 Fletcher87 Tremblay80' };
const K = { uuid: '53489ba3-b553-4275-8286-4ba984aec14e', name: 'Bonita405 Bayer639' };
const P = { uuid: '0ceb91f9-6246-44d9-a80c-503588e65f9d', name: 'Ramón841 Guillen740' };
const J = { uuid: 'dc23c436-0c44-4875-89fc-45f6b6d53815', name: 'Jules135 Schmitt836' }; // born 2025-08-11 (15 months)
const HC = '5314AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const VITALS_TYPE = '67a71486-1a54-468f-ac3e-7091a9a79584';
const AI = `${BASE}/agenticmrs-ai/v1`;
const note = (k: string, v: string) => console.log(`UT-NOTE ${k} ${v}`);

async function axe(page: Page, what: string) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  const bad = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect.soft(bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`), `axe on ${what}`).toEqual([]);
}
async function settle(page: Page) {
  await page.locator('main').first().waitFor();
  await page.waitForLoadState('networkidle').catch(() => undefined);
  await page.waitForTimeout(700);
}
async function doubleText(page: Page) {
  await page.evaluate(() => {
    const els = [...document.querySelectorAll<HTMLElement>('body *')];
    const sizes = els.map((e) => parseFloat(getComputedStyle(e).fontSize));
    els.forEach((e, i) => e.style.setProperty('font-size', `${sizes[i] * 2}px`, 'important'));
  });
  await page.waitForTimeout(900);
}
/** Smallest side of the element's hit box (incl. an absolute ::after). */
async function hitMin(page: Page, sel: string) {
  return page.$$eval(sel, (els) =>
    els.map((el) => {
      const b = el.getBoundingClientRect();
      let [top, bottom, left, right] = [b.top, b.bottom, b.left, b.right];
      const a = getComputedStyle(el, '::after');
      if (a.content !== 'none' && a.position === 'absolute') {
        const px = (v: string) => (v.endsWith('px') ? parseFloat(v) : NaN);
        if (!isNaN(px(a.top))) top = Math.min(top, b.top + px(a.top));
        if (!isNaN(px(a.bottom))) bottom = Math.max(bottom, b.bottom - px(a.bottom));
        if (!isNaN(px(a.left))) left = Math.min(left, b.left + px(a.left));
        if (!isNaN(px(a.right))) right = Math.max(right, b.right - px(a.right));
      }
      return { name: el.getAttribute('aria-label') ?? el.textContent?.trim() ?? '', w: Math.round(right - left), h: Math.round(bottom - top) };
    }),
  );
}

test.describe('ui-tester TASK-0038 @uitester @t38', () => {
  test.beforeEach(async ({ page }) => {
    await page.route(/\/ws\/(rest|fhir2)\//, (route) =>
      ['POST', 'PUT', 'PATCH', 'DELETE'].includes(route.request().method()) && !/\/session/.test(route.request().url()) ? route.abort() : route.fallback(),
    );
  });

  test('#9 one selected tab on every tab, Assistant fills only while open; #4 no crumb with a banner; #19 Sign out asks', async ({ app, page }, info) => {
    assertSynthetic(A);
    await app.goto(`/patient/${A.uuid}/summary`);
    await settle(page);
    const nav = app.patientNav();
    const tabs = await nav.getByRole('link').allInnerTexts();
    note('tabs', JSON.stringify(tabs));
    for (const label of tabs) {
      await app.tap(nav.getByRole('link', { name: label }));
      await settle(page);
      // Vitals opens the record screen (action bar Cancel / Save vitals, no tab bar): nothing to compare there
      if (!(await nav.isVisible().catch(() => false))) {
        note('tab', `${label}: screen without the tab bar (${page.url().replace(BASE, '')})`);
        await page.goBack();
        await settle(page);
        continue;
      }
      await expect.soft(nav.locator('[aria-current="page"]'), `${label}: one aria-current`).toHaveCount(1);
      await expect.soft(nav.locator('[aria-current="page"]')).toHaveText(label);
      // the selected look: only the current link is bold; the Assistant pill has no fill while closed
      const looks = await nav.locator('[data-seg-item]').evaluateAll((els) =>
        els.map((e) => ({
          t: e.textContent?.trim(),
          bold: parseInt(getComputedStyle(e.querySelector('[data-seg-label]')!).fontWeight, 10) >= 700,
          pill: (() => {
            const p = e.querySelector<HTMLElement>('[class*="assistPill"]');
            if (!p) return null;
            const cs = getComputedStyle(p);
            return cs.backgroundImage !== 'none' || !/rgba\(0, 0, 0, 0\)|transparent/.test(cs.backgroundColor);
          })(),
        })),
      );
      expect.soft(looks.filter((l) => l.bold).map((l) => l.t), `${label}: bold labels`).toEqual([label]);
      expect.soft(looks.find((l) => l.pill !== null)?.pill, `${label}: Assistant pill filled while closed`).toBe(false);
      // #4: the banner is the identity line; no crumb carrying the name in the app bar
      const crumb = await page.locator('header').first().innerText();
      expect.soft(crumb.toUpperCase(), `${label}: app bar repeats the name`).not.toContain('STIEDEMANN542');
    }
    await app.openAssistant('patient');
    const pillOpen = await nav.locator('[class*="assistPill"]').evaluate((p) => {
      const cs = getComputedStyle(p);
      return cs.backgroundImage !== 'none' || !/rgba\(0, 0, 0, 0\)|transparent/.test(cs.backgroundColor);
    });
    expect.soft(pillOpen, 'Assistant pill fills while the sheet is open').toBe(true);
    await app.shot(`ut38-assistant-open-${info.project.name}`);
    await page.keyboard.press('Escape');

    // #19 Sign out at the top of the menu, asks first (Cancel keeps the session)
    await app.goto(`/patient/${A.uuid}/orders`);
    await page.getByTestId('menu-button').click();
    const menu = page.getByRole('dialog', { name: 'Menu' });
    await expect(menu.getByRole('link', { name: /Care team/ })).toBeVisible();
    const so = await page.getByTestId('menu-sign-out').boundingBox();
    expect.soft(so!.y + so!.height, 'Sign out out of the bottom 200 px').toBeLessThan(page.viewportSize()!.height - 200);
    await app.shot(`ut38-menu-${info.project.name}`);
    await page.getByTestId('menu-sign-out').click();
    const confirm = page.getByRole('dialog').filter({ hasText: /sign out/i }).last();
    await expect(confirm).toBeVisible();
    await app.shot(`ut38-signout-confirm-${info.project.name}`);
    await axe(page, 'Sign out confirm');
    await confirm.getByRole('button', { name: /^(Cancel|Stay signed in|Keep|Not now)/ }).first().click();
    await expect(page).toHaveURL(/\/orders/);
    expect((await page.request.get(`${BASE}/ws/rest/v1/session`).then((r) => r.json())).authenticated, 'still signed in').toBe(true);
    expect(app.writes, 'no write attempted').toEqual([]);
  });

  test('#3 200 % text on the shell: icons-only tabs keep names + 48 px, title 2 lines max, FAB clear (360 + 390, light + dark)', async ({ app, page }, info) => {
    for (const [p, s] of [[A, 'summary'], [K, 'vitals/history'], [P, 'medicines'], [C, 'allergies'], [A, 'orders'], [A, 'results'], [A, 'notes']] as const) {
      await app.goto(`/patient/${p.uuid}/${s}`);
      await settle(page);
      await doubleText(page);
      const nav = app.patientNav();
      const fit = await nav.getAttribute('data-fit');
      note(`200-${s}`, `data-fit=${fit}`);
      for (const name of ['Summary', 'Assistant']) {
        await expect.soft(nav.getByRole(name === 'Assistant' ? 'button' : 'link', { name }), `${s}: ${name} keeps its name`).toBeVisible();
      }
      const hits = await hitMin(page, 'nav[aria-label="Patient navigation"] [data-seg-item]');
      for (const h of hits) expect.soft(Math.min(h.w, h.h), `${s}: tab ${h.name} hit`).toBeGreaterThanOrEqual(47.5);
      const geo = await page.evaluate(() => {
        const h1 = [...document.querySelectorAll<HTMLElement>('header h1')].find((h) => h.getBoundingClientRect().width > 10)!;
        const rg = document.createRange();
        rg.selectNodeContents(h1);
        const labels = [...document.querySelectorAll<HTMLElement>('nav[aria-label="Patient navigation"] [data-seg-label]')].map((l) => l.getBoundingClientRect());
        const visible = labels.filter((r) => r.width > 2);
        return {
          lines: new Set([...rg.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top))).size,
          clipped: h1.scrollHeight > h1.clientHeight + 2 ? 'clamped' : 'full',
          overlap: visible.some((r, i) => i > 0 && r.left < visible[i - 1].right - 0.5),
          sideways: document.documentElement.scrollWidth > window.innerWidth + 1,
        };
      });
      note(`200-${s}`, JSON.stringify(geo));
      expect.soft(geo.lines, `${s}: title lines`).toBeLessThanOrEqual(2);
      expect.soft(geo.overlap, `${s}: tab labels overlap`).toBe(false);
      expect.soft(geo.sideways, `${s}: sideways scroll`).toBe(false);
      // scroll end: the last content box sits above the FAB and the tab bar
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await page.locator('main').evaluate((m) => m.scrollTo?.(0, m.scrollHeight));
      await page.waitForTimeout(900);
      const end = await page.evaluate(() => {
        const leaf = [...document.querySelectorAll<HTMLElement>('main *')].filter((e) => e.children.length === 0 && (e.textContent ?? '').trim() && e.getBoundingClientRect().height > 0);
        const last = Math.max(...leaf.map((e) => e.getBoundingClientRect().bottom));
        const navTop = document.querySelector('nav[aria-label="Patient navigation"]')!.getBoundingClientRect().top;
        const fab = document.querySelector<HTMLElement>('div[class*="__shell__fab"]');
        return { last: Math.round(last), navTop: Math.round(navTop), fabTop: fab ? Math.round(fab.getBoundingClientRect().top) : null };
      });
      note(`200-${s}-end`, JSON.stringify(end));
      expect.soft(end.last, `${s}: last text under the tab bar`).toBeLessThanOrEqual(end.navTop + 1);
      if (end.fabTop !== null) expect.soft(end.last, `${s}: last text under the FAB`).toBeLessThanOrEqual(end.fabTop + 1);
      // squeezed text: a text block with several words laid out one or two letters per line (column collapsed)
      const squeezed = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>('main *')]
          .filter((e) => [...e.childNodes].some((n) => n.nodeType === 3 && (n.textContent ?? '').trim().length >= 8))
          .map((e) => {
            const r = e.getBoundingClientRect();
            const fs = parseFloat(getComputedStyle(e).fontSize);
            return { t: (e.textContent ?? '').trim().slice(0, 40), w: Math.round(r.width), fs, h: Math.round(r.height) };
          })
          .filter((x) => x.w > 0 && x.w < x.fs * 3 && x.h > x.fs * 3),
      );
      note(`200-${s}-squeezed`, JSON.stringify(squeezed.slice(0, 6)));
      expect.soft(squeezed.map((x) => `${x.t} (${x.w}px wide)`), `${s}: text column collapsed at 200 % (BUG-0040)`).toEqual([]);
      await app.shot(`ut38-200-${s.replace('/', '-')}-${info.project.name}`);
      await page.screenshot({ path: `artifacts/screens/ut38-200-${s.replace('/', '-')}-full-${info.project.name}.png`, fullPage: true });
    }
    expect(app.writes, 'no write attempted').toEqual([]);
  });

  test('#3 200 % text on the app shell (Today, Patients, Queue, Tasks): main tabs keep names + 48 px, no overlap', async ({ app, page }, info) => {
    test.skip(!info.project.name.endsWith('light'), '200 % checked in light');
    for (const s of ['today', 'patients', 'queue', 'tasks']) {
      await app.goto(`/${s}`);
      await settle(page);
      await doubleText(page);
      const nav = app.mainNav();
      note(`200-app-${s}`, `data-fit=${await nav.getAttribute('data-fit')}`);
      await expect.soft(nav.getByRole('button', { name: 'Assistant' }), `${s}: Assistant keeps its name`).toBeVisible();
      expect.soft((await nav.getByRole('link').allTextContents()).filter((t) => t.trim()).length, `${s}: tab names`).toBeGreaterThanOrEqual(3);
      const hits = await hitMin(page, 'nav[aria-label="Main navigation"] [data-seg-item]');
      for (const h of hits) expect.soft(Math.min(h.w, h.h), `${s}: tab ${h.name} hit`).toBeGreaterThanOrEqual(47.5);
      const geo = await page.evaluate(() => {
        const labels = [...document.querySelectorAll<HTMLElement>('nav[aria-label="Main navigation"] [data-seg-label]')].map((l) => l.getBoundingClientRect()).filter((r) => r.width > 2);
        return { overlap: labels.some((r, i) => i > 0 && r.left < labels[i - 1].right - 0.5), sideways: document.documentElement.scrollWidth > window.innerWidth + 1 };
      });
      expect.soft(geo, `${s} at 200 %`).toEqual({ overlap: false, sideways: false });
      await app.shot(`ut38-200-app-${s}-${info.project.name}`);
    }
    expect(app.writes, 'no write attempted').toEqual([]);
  });

  test('#5 head circumference: field only under 24 months; growth card plots HC-for-age from a reading; cleaned up', async ({ app, page, api, cleanup }, info) => {
    assertSynthetic(J);
    // under 24 months (J, 15 months): the Record vitals form has a Head circumference field
    const hcField = () => page.locator('main').getByLabel(/^Head circumference/);
    await app.goto(`/patient/${J.uuid}/vitals`);
    await settle(page);
    const visitSheet = page.getByRole('dialog', { name: /Start a visit/ });
    if (await visitSheet.isVisible().catch(() => false)) await visitSheet.getByRole('button', { name: /^(Cancel|Not now|Close)$/ }).first().click();
    if (!(await hcField().count())) {
      for (const b of await page.locator('main').getByRole('button', { name: /^Biometrics/ }).all()) if ((await b.getAttribute('aria-expanded')) === 'false') await b.click();
    }
    await expect(hcField().first()).toBeAttached();
    await hcField().first().scrollIntoViewIfNeeded();
    await app.shot(`ut38-hc-field-J-${info.project.name}`);
    await axe(page, 'Record vitals (J, HC field)');
    // 30 months (K) and adult (A): no field
    for (const who of [K, A]) {
      await app.goto(`/patient/${who.uuid}/vitals`);
      await settle(page);
      for (const b of await page.locator('main').getByRole('button', { name: /^Biometrics/ }).all()) if ((await b.getAttribute('aria-expanded')) === 'false') await b.click().catch(() => undefined);
      await expect.soft(hcField(), `${who.name}: no Head circumference field`).toHaveCount(0);
    }
    // a temporary HC reading for J (REST, voided after): the growth card shows Head circumference-for-age
    const enc = await api.post(`${REST}/encounter`, {
      data: { patient: J.uuid, encounterType: VITALS_TYPE, location: LOCATION, encounterDatetime: new Date(Date.now() - 60_000).toISOString().replace('Z', '+0000'), obs: [{ concept: HC, value: 45.5 }] },
    });
    expect(enc.ok(), await enc.text()).toBeTruthy();
    const encUuid = (await enc.json()).uuid as string;
    cleanup.push(() => api.delete(`${REST}/encounter/${encUuid}?reason=ui-tester-t38`)); // purge is a 500 here: void
    const hcGets: Array<string> = [];
    page.on('response', (r) => /5314AAAA/.test(r.url()) && hcGets.push(`${r.status()} ${r.url().replace(BASE, '').slice(0, 120)}`));
    await app.goto(`/patient/${J.uuid}/summary`);
    await settle(page);
    const growth = page.locator('#amrs-growth');
    await growth.scrollIntoViewIfNeeded().catch(() => undefined);
    await page.waitForTimeout(2_000);
    note('hc-gets', JSON.stringify(hcGets));
    await app.goto(`/patient/${J.uuid}/vitals/history`);
    await settle(page);
    await page.waitForTimeout(2_000);
    note('hc-history', `${JSON.stringify(hcGets)} ${(await page.locator('#amrs-growth').innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 300)}`);
    await expect.soft(page.locator('#amrs-growth'), 'Vitals history: HC-for-age').toContainText('Head circumference-for-age');
    await app.shot(`ut38-hc-history-J-${info.project.name}`);
    await app.goto(`/patient/${J.uuid}/summary`);
    await settle(page);
    await page.waitForTimeout(1_500);
    await expect(growth, 'summary Growth: HC-for-age (BUG-0042)').toContainText('Head circumference-for-age', { timeout: 15_000 });
    note('hc-growth', (await growth.innerText()).replace(/\s+/g, ' ').slice(0, 300));
    await expect.soft(growth).toContainText(/Centile [<>\d.]+/);
    await growth.scrollIntoViewIfNeeded();
    await app.shot(`ut38-hc-growth-J-${info.project.name}`);
    await axe(page, 'summary growth (J with HC)');
    expect(app.writes, 'no write attempted from the UI').toEqual([]);
  });

  test('#17 a coded peanut preselects Food; Medicine stays one tap away; Cancel = 0 writes', async ({ app, page }, info) => {
    assertSynthetic(C);
    await app.goto(`/patient/${C.uuid}/allergies`);
    await settle(page);
    await page.getByRole('button', { name: /^(Add allergy|Add)$/ }).first().click();
    const dlg = page.getByRole('dialog', { name: 'Add allergy' });
    await expect(dlg).toBeVisible();
    await dlg.getByLabel('Search allergens').fill('Peanut');
    const opt = dlg.getByText('Peanuts', { exact: true }).first();
    await expect(opt).toBeVisible({ timeout: 15_000 });
    await opt.click();
    const cat = dlg.getByRole('radiogroup', { name: 'Category' });
    await expect(cat.getByRole('radio', { name: 'Food' })).toHaveAttribute('aria-checked', 'true');
    await expect(cat.getByRole('radio', { checked: true })).toHaveCount(1);
    const hits = await hitMin(page, '[data-testid="allergen-category"] [role="radio"]');
    for (const h of hits) expect.soft(Math.min(h.w, h.h), `category chip ${h.name}`).toBeGreaterThanOrEqual(47.5);
    await app.shot(`ut38-allergy-peanut-${info.project.name}`);
    await axe(page, 'Add allergy (peanut)');
    await dlg.getByRole('button', { name: 'Cancel' }).click();
    await expect(dlg).toBeHidden();
    expect(app.writes, 'no write attempted').toEqual([]);
  });

  test('#8 one control line per active medicine, ⋮ = Change dose + Stop; BUG-0038 no break inside a word', async ({ app, page }, info) => {
    assertSynthetic(P);
    await app.goto(`/patient/${P.uuid}/medicines`);
    const active = page.getByRole('list', { name: 'Active medicines' });
    await expect(active).toBeVisible({ timeout: 15_000 });
    for (const row of await active.getByRole('listitem').all()) {
      const tops = await row.getByRole('button').evaluateAll((bs) => bs.map((b) => Math.round(b.getBoundingClientRect().top + b.getBoundingClientRect().height / 2)));
      expect.soft(new Set(tops).size, `one control line (${tops.join(',')})`).toBeLessThanOrEqual(1);
    }
    // BUG-0038: each word of the drug name lies on one line box (Range rects over the title text)
    const words = await active.locator('b').first().evaluate((b) => {
      const text = b.textContent ?? '';
      const out: Array<{ w: string; lines: number }> = [];
      const walker = document.createTreeWalker(b, NodeFilter.SHOW_TEXT);
      const nodes: Array<Text> = [];
      for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n as Text);
      for (const node of nodes) {
        const re = /[A-Za-z]{4,}/g;
        for (let m = re.exec(node.data); m; m = re.exec(node.data)) {
          const r = document.createRange();
          r.setStart(node, m.index);
          r.setEnd(node, m.index + m[0].length);
          const tops = new Set([...r.getClientRects()].map((x) => Math.round(x.top)));
          out.push({ w: m[0], lines: tops.size });
        }
      }
      return { text, out, sideways: document.documentElement.scrollWidth > window.innerWidth + 1 };
    });
    note('bug0038', JSON.stringify(words));
    expect(words.text).toMatch(/Oxycodone\/Acetaminophen/);
    expect.soft(words.out.filter((x) => x.lines > 1).map((x) => x.w), 'words split over two lines').toEqual([]);
    expect.soft(words.sideways).toBe(false);
    await app.shot(`ut38-bug0038-medicines-${info.project.name}`);
    const more = active.getByRole('button', { name: /^Actions for / }).first();
    await app.tap(more);
    const sheet = page.getByRole('dialog');
    await expect(sheet.getByRole('button', { name: /^Change dose of / })).toBeVisible();
    await expect(sheet.getByRole('button', { name: /^Stop / })).toBeVisible();
    // the sheet's title name also wraps at the slash
    const split = await sheet.evaluate((d) => {
      const r: Array<string> = [];
      const walker = document.createTreeWalker(d, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const t = n as Text;
        const re = /Acetaminophen|Oxycodone/g;
        for (let m = re.exec(t.data); m; m = re.exec(t.data)) {
          const g = document.createRange();
          g.setStart(t, m.index);
          g.setEnd(t, m.index + m[0].length);
          if (new Set([...g.getClientRects()].map((x) => Math.round(x.top))).size > 1) r.push(m[0]);
        }
      }
      return r;
    });
    expect.soft(split, 'medicine sheet: word split').toEqual([]);
    await axe(page, 'medicine ⋮ sheet');
    await page.keyboard.press('Escape');
    expect(app.writes, 'no write attempted').toEqual([]);
  });
});

test.describe('ui-tester TASK-0038 live proposal card @uitester @t38 @live-ai', () => {
  test('#7 renew via the real assistant: "Opens for review" + dose line; reply names Sign order; 0 writes', async ({ app, page }, info) => {
    test.skip(!info.project.name.includes('390x844-light'), 'live AI: one project');
    assertSynthetic(P);
    note('engine', (await (await page.request.get(`${AI}/settings`)).json()).engine);
    await app.goto(`/patient/${P.uuid}/summary`);
    await app.openAssistant('patient');
    await page.getByLabel('Ask the assistant').fill('renew the oxycodone');
    const resP = page.waitForResponse((r) => r.url().startsWith(`${AI}/assist`) && r.request().method() === 'POST', { timeout: 120_000 });
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    const said = await (await resP).json();
    note('said', JSON.stringify({ reply: said.reply, actions: said.actions?.map((a: { tool: string; args: unknown }) => [a.tool, a.args]) }));
    const card = page.locator('[data-tier]').last();
    await expect(card).toBeVisible({ timeout: 30_000 });
    await expect.soft(card).toContainText(/Opens for review/);
    await expect.soft(card).not.toContainText(/Runs when you tap/i);
    const detail = await card.getByTestId('assistant-action-detail').first().innerText().catch(() => '');
    note('detail', detail);
    expect.soft(detail, 'dose · route · frequency · duration').toMatch(/\S+ · \S+.* · .+/);
    expect.soft(said.reply as string).toMatch(/Sign order/);
    await card.scrollIntoViewIfNeeded();
    await app.shot(`ut38-live-renew-card-${info.project.name}`);
    await axe(page, 'live renew card');
    expect(app.writes, '0 writes').toEqual([]);
  });
});
