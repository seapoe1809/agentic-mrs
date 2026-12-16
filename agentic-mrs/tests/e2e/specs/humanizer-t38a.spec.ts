/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * TASK-0038 Lane A (humanizer) regression, every project (360x800 / 390x844, light / dark). READ-ONLY: every chart
 * write is aborted in the browser and the test asserts none was attempted.
 *  #3 200 % text (every computed font size x2, as the audit): tab labels never overlap, title <= 2 lines, last row clear
 *  of FAB and tab bar, no sideways scroll · #4 no cut-off patient name · #5 growth for the child, none for adults ·
 *  #9 one selected tab, Assistant not filled · #10 Systolic near the top, section buttons say Record · #11 no drug order
 *  under Upcoming orders · #12 no "10^"/"uL" on the summary · #14 vitals chips wrap, empty ones hidden · #17 free-text
 *  allergen needs a category · #19 Care team in the menu, Sign out out of the thumb zone.
 * Synthea patients only.
 */
import { AxeBuilder, expect, test, type Page } from '../fixtures';
import { assertSynthetic } from '../data';

const A = { uuid: '0ff1d54c-091e-4d01-9df2-ca1369f23f3e', name: 'Dennis979 Keturah238 Stiedemann542' }; // adult, active visit, 2 active meds
const C = { uuid: '557d1efa-b28b-4fd4-a2d3-c884aab64546', name: 'Ernie189 Fletcher87 Tremblay80' }; // adult, allergies, old vitals
const K = { uuid: '53489ba3-b553-4275-8286-4ba984aec14e', name: 'Bonita405 Bayer639' }; // child, 2 y

async function axe(page: Page, what: string) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  expect.soft(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`), `axe on ${what}`).toEqual([]);
}
async function settle(page: Page) {
  await page.locator('main').first().waitFor();
  await page.waitForLoadState('networkidle').catch(() => undefined);
  await page.waitForTimeout(800);
}
/** The audit's 200 % method: the app sizes text in px, so every element's computed font size is doubled. */
async function doubleText(page: Page) {
  await page.evaluate(() => {
    const els = [...document.querySelectorAll<HTMLElement>('body *')];
    const sizes = els.map((e) => parseFloat(getComputedStyle(e).fontSize));
    els.forEach((e, i) => e.style.setProperty('font-size', `${sizes[i] * 2}px`, 'important'));
  });
  await page.waitForTimeout(800);
}
async function cutNames(page: Page, name: string) {
  return page.evaluate((nm) => {
    const parts = nm.toUpperCase().split(/\s+/).slice(0, 2);
    return [...document.querySelectorAll<HTMLElement>('body *')]
      .filter((e) => e.getBoundingClientRect().width > 0 && /ellipsis/.test(getComputedStyle(e).textOverflow) && e.scrollWidth > e.clientWidth + 1)
      .filter((e) => parts.some((p) => (e.textContent ?? '').toUpperCase().includes(p)))
      .map((e) => (e.textContent ?? '').trim().slice(0, 40));
  }, name);
}

test.describe('TASK-0038 Lane A @t38a', () => {
  test.beforeEach(async ({ page }) => {
    await page.route(/\/ws\/(rest|fhir2)\//, (route) =>
      ['POST', 'PUT', 'PATCH', 'DELETE'].includes(route.request().method()) && !/\/session/.test(route.request().url()) ? route.abort() : route.fallback(),
    );
  });

  test('summary + shell: #9 one selected tab, #11 upcoming orders, #12 units, #5 no growth for adults, #4 names, #19 menu', async ({ app, page }) => {
    assertSynthetic(A);
    await app.goto(`/patient/${A.uuid}/summary`);
    await settle(page);
    const nav = page.getByRole('navigation', { name: 'Patient navigation' });
    await expect(nav.locator('[aria-current="page"]')).toHaveText(['Summary']);
    const pill = await nav.getByRole('button', { name: 'Assistant' }).locator('span').first().evaluate((e) => getComputedStyle(e).backgroundImage);
    expect(pill).toBe('none'); // filled only while the sheet is open
    const upcoming = page.locator('#amrs-careplan [role=group]').filter({ hasText: 'Upcoming orders' });
    if (await upcoming.count()) {
      await expect(upcoming).not.toContainText(/Drug Order/i);
    }
    expect(await page.locator('main').innerText()).not.toMatch(/10\^|\buL\b/);
    await expect(page.locator('#amrs-growth')).toHaveCount(0);
    await axe(page, 'summary (A)');
    for (const s of ['orders', 'allergies', 'results']) {
      await app.goto(`/patient/${A.uuid}/${s}`);
      await settle(page);
      expect(await cutNames(page, A.name), `${s}: cut-off name`).toEqual([]);
    }
    await page.getByTestId('menu-button').click();
    const menu = page.getByRole('dialog', { name: 'Menu' });
    await expect(menu.getByRole('link', { name: /Care team/ })).toBeVisible();
    const box = await page.getByTestId('menu-sign-out').boundingBox();
    const vh = page.viewportSize()!.height;
    expect(box!.y + box!.height).toBeLessThan(vh - 200);
    await axe(page, 'patient menu');
    expect(app.writes, 'no write attempted').toEqual([]);
  });

  test('vitals: #10 Systolic near the top, Record buttons; #14 chips; #5 growth for the child', async ({ app, page }, info) => {
    assertSynthetic(K);
    await app.goto(`/patient/${A.uuid}/vitals`);
    await settle(page);
    const sys = page.getByLabel(/^Systolic/).first();
    const top = (await sys.boundingBox())!.y;
    if (info.project.name.includes('360x800')) {
      expect(top, 'Systolic field top at 360x800').toBeLessThanOrEqual(400);
    }
    await expect(page.getByTestId('latest-vitals-line')).toBeVisible();
    await expect(page.locator('main').getByRole('button', { name: 'Add', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^Record Vital signs/ })).toBeVisible();
    await axe(page, 'record vitals (A)');

    await app.goto(`/patient/${K.uuid}/summary`);
    await settle(page);
    const growth = page.locator('#amrs-growth');
    await expect(growth).toContainText('Weight-for-age');
    await expect(growth).toContainText(/(Height|Length)-for-age/);
    await expect(growth).toContainText('BMI-for-age');
    await expect(growth).toContainText(/Centile [<>\d.]+/);
    await expect(growth).toContainText(/z [+−]\d\.\d/);
    await axe(page, 'summary growth (K)');

    await app.goto(`/patient/${K.uuid}/vitals/history`);
    await settle(page);
    const chips = page.getByRole('group', { name: 'Choose a vital' });
    const r = await chips.evaluate((g) => ({ scroll: g.scrollWidth > g.clientWidth + 1, off: [...g.children].some((c) => c.getBoundingClientRect().right > window.innerWidth), labels: [...g.querySelectorAll('button[aria-pressed]')].map((b) => b.textContent?.trim() ?? '') }));
    expect(r.scroll || r.off, 'chips scroll sideways').toBe(false);
    expect(r.labels.filter((l) => /\D0$/.test(l)), 'zero-count chips shown').toEqual([]);
    await expect(page.locator('#amrs-growth')).toContainText('Centile');
    await axe(page, 'vitals history (K)');
    expect(app.writes, 'no write attempted').toEqual([]);
  });

  test('#17 a free-text allergen cannot be saved without a category', async ({ app, page }) => {
    assertSynthetic(C);
    await app.goto(`/patient/${C.uuid}/allergies`);
    await settle(page);
    await page.getByRole('button', { name: /^(Add allergy|Add)$/ }).first().click();
    const dlg = page.getByRole('dialog', { name: 'Add allergy' });
    await expect(dlg).toBeFocused();
    await dlg.getByLabel('Search allergens').fill('Test latex synthetic');
    await dlg.getByRole('button', { name: /as written/ }).click();
    await expect(dlg.getByRole('radiogroup', { name: 'Category' }).getByRole('radio', { checked: true })).toHaveCount(0);
    await dlg.getByRole('radio', { name: 'Mild' }).click();
    await dlg.getByRole('button', { name: 'Save' }).click();
    await expect(dlg.getByText('Choose a category.')).toBeVisible();
    await axe(page, 'add allergy (C)');
    expect(app.writes, 'no write attempted').toEqual([]);
  });

  test('#3 #4 200 % text: tab labels, title, last row, names', async ({ app, page }, info) => {
    test.skip(!info.project.name.endsWith('light'), 'the audit measured 200 % in light only');
    for (const [p, s] of [[A, 'summary'], [A, 'orders'], [C, 'results'], [A, 'notes']] as const) {
      await app.goto(`/patient/${p.uuid}/${s}`);
      await settle(page);
      await doubleText(page);
      const z = await page.evaluate(() => {
        const nav = document.querySelector('nav[aria-label="Patient navigation"]')!;
        const boxes = [...nav.querySelectorAll<HTMLElement>('[data-seg-item]')].map((b) => {
          const l = b.querySelector<HTMLElement>('[data-seg-label]')!;
          const r = (getComputedStyle(l).position === 'absolute' ? b : l).getBoundingClientRect();
          return [r.left, r.right];
        });
        const h1 = document.querySelector('header h1')!;
        const lh = parseFloat(getComputedStyle(h1).lineHeight) || parseFloat(getComputedStyle(h1).fontSize) * 1.2;
        return {
          overlap: boxes.some((b, i) => i > 0 && b[0] < boxes[i - 1][1] - 0.5),
          lines: Math.round((h1.getBoundingClientRect().height - 4) / lh),
          sideways: document.documentElement.scrollWidth > window.innerWidth + 1,
        };
      });
      expect.soft(z, `${s} at 200 %`).toEqual({ overlap: false, lines: expect.any(Number), sideways: false });
      expect.soft(z.lines, `${s}: title lines`).toBeLessThanOrEqual(2);
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await page.waitForTimeout(900);
      const end = await page.evaluate(() => {
        const kids = [...document.querySelectorAll('main li, main section > *, main > *')].filter((e) => e.getBoundingClientRect().height > 0);
        const covers = [...document.querySelectorAll('[data-amrs-shell-root] > nav, [data-amrs-shell-root] > div[class*="fab"]')].map((e) => e.getBoundingClientRect().top);
        return { last: Math.max(...kids.map((e) => e.getBoundingClientRect().bottom)), cover: Math.min(...covers) };
      });
      expect.soft(end.last, `${s}: last row under the FAB / tab bar`).toBeLessThanOrEqual(end.cover + 1);
      expect.soft(await cutNames(page, p.name), `${s}: cut-off name at 200 %`).toEqual([]);
    }
    expect(app.writes, 'no write attempted').toEqual([]);
  });
});
