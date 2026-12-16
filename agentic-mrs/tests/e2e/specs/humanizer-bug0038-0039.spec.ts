/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * Regression for BUG-0038 (medicine names broke mid-word: "Oxycodone/Acetami | nophen") and BUG-0039 (clinical form
 * date placeholder "dd/mm/yyyy" at 2.13:1). Runs on every phone project (360x800, 390x844; light, dark). Read-only:
 * no chart writes. Synthea data only.
 */
import { AxeBuilder, ARTIFACTS, expect, REST, test, type Page } from '../fixtures';
import { patientsWithActiveVisit } from '../data';
import * as fs from 'fs';
import * as path from 'path';

/** Synthea Ramón841 Guillen740: active "Oxycodone/Acetaminophen 5mg+325mg" (BUG-0038 steps). */
const MED_PATIENT = '0ceb91f9-6246-44d9-a80c-503588e65f9d';

async function shot(page: Page, name: string, project: string) {
  const file = path.join(ARTIFACTS, 'screens', `${name}-${project}.png`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await page.screenshot({ path: file, fullPage: false });
}

async function noSideways(page: Page, what: string) {
  const r = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, w: window.innerWidth }));
  expect.soft(r.sw, `${what}: sideways scroll`).toBeLessThanOrEqual(r.w + 1);
}

test.describe('BUG-0038 medicine names wrap at "/" or a space', () => {
  test('Medicines row: "Oxycodone/" and "Acetaminophen" each stay whole', async ({ app, page }, info) => {
    await app.goto(`/patient/${MED_PATIENT}/medicines`);
    const title = page.locator('li b', { hasText: /Oxycodone\/Acetaminophen/i }).first();
    const present = await title.waitFor({ timeout: 20_000 }).then(() => true, () => false);
    test.skip(!present, 'Oxycodone/Acetaminophen not on this chart');
    await title.scrollIntoViewIfNeeded();
    const r = await title.evaluate((b) => {
      const text = b.textContent ?? '';
      // every word ("Oxycodone/", "Acetaminophen", "5mg+325mg") must sit on one line: one client rect per word
      const walker = document.createTreeWalker(b, NodeFilter.SHOW_TEXT);
      const split: Array<string> = [];
      for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
        const re = /[^\s/]+\/?/g;
        for (let m = re.exec(n.data); m; m = re.exec(n.data)) {
          const range = document.createRange();
          range.setStart(n, m.index);
          range.setEnd(n, m.index + m[0].length);
          const tops = new Set(Array.from(range.getClientRects()).map((c) => Math.round(c.top)));
          if (tops.size > 1) {
            split.push(m[0]);
          }
        }
      }
      const box = b.getBoundingClientRect();
      return { text, split, wbr: b.querySelectorAll('wbr').length, right: box.right, vw: window.innerWidth, wrap: getComputedStyle(b).overflowWrap };
    });
    expect(r.text).toMatch(/^Oxycodone\/Acetaminophen/i);
    expect.soft(r.wbr, 'a <wbr> after the slash').toBeGreaterThan(0);
    expect.soft(r.wrap, 'overflow-wrap').toBe('break-word');
    expect.soft(r.split, 'words broken across lines').toEqual([]);
    expect.soft(r.right, 'title inside the viewport').toBeLessThanOrEqual(r.vw);
    await noSideways(page, 'Medicines');
    await shot(page, 'hz38-medicines', info.project.name);
    expect(app.writes).toHaveLength(0);
  });
});

test.describe('BUG-0039 form date placeholder contrast', () => {
  let patient: string | undefined;
  let form: string | undefined;
  test.beforeAll(async ({ api }) => {
    // today's seeded visit, else the BUG-0038 patient (open visit since 2026-12-05); read-only either way
    patient = (await patientsWithActiveVisit(api))[0]?.uuid ?? MED_PATIENT;
    const forms = (await (await api.get(`${REST}/form?q=Mental%20Health%20Assessment&v=custom:(uuid,published,retired)`)).json()).results ?? [];
    form = forms.find((f: { published: boolean; retired: boolean }) => f.published && !f.retired)?.uuid;
  });

  test('"dd / mm / yyyy" segments reach 4.5:1 on the field', async ({ app, page }, info) => {
    test.skip(!patient || !form, 'needs a visit today and the Mental Health Assessment form');
    await app.goto(`/patient/${patient}/forms/${form}`);
    await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeVisible({ timeout: 30_000 });
    const seg = page.locator('[role="spinbutton"][data-placeholder]').first();
    await expect(seg).toBeVisible({ timeout: 20_000 });
    await seg.scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    const ratios = await page.evaluate(() => {
      const cv = document.createElement('canvas');
      cv.width = cv.height = 1;
      const ctx = cv.getContext('2d', { willReadFrequently: true })!;
      const rgb = (paints: Array<string>) => {
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, 1, 1);
        for (const p of paints) {
          ctx.fillStyle = p;
          ctx.fillRect(0, 0, 1, 1);
        }
        const d = ctx.getImageData(0, 0, 1, 1).data;
        return [d[0], d[1], d[2]];
      };
      const lum = ([r, g, b]: Array<number>) => {
        const f = (v: number) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
        return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
      };
      const hex = (c: Array<number>) => '#' + c.map((v) => v.toString(16).padStart(2, '0')).join('');
      const els = Array.from(document.querySelectorAll<HTMLElement>('[data-placeholder]')).filter((e) => e.getBoundingClientRect().width > 0);
      // the separators next to unfilled segments are part of the hint too
      els.push(...Array.from(document.querySelectorAll<HTMLElement>('[data-placeholder] + [data-readonly]')));
      return els.map((el) => {
        const bgs: Array<string> = [];
        for (let a: HTMLElement | null = el; a; a = a.parentElement) {
          const bg = getComputedStyle(a).backgroundColor;
          if (bg && bg !== 'transparent' && bg !== 'rgba(0, 0, 0, 0)') {
            bgs.unshift(bg);
          }
        }
        const back = rgb(bgs);
        const fore = rgb([...bgs, getComputedStyle(el).color]);
        const [l1, l2] = [lum(fore), lum(back)].sort((x, y) => y - x);
        return { text: el.textContent, fg: hex(fore), bg: hex(back), ratio: Math.round(((l1 + 0.05) / (l2 + 0.05)) * 100) / 100 };
      });
    });
    console.log(`HZ39 ${info.project.name} ${JSON.stringify(ratios)}`);
    expect(ratios.length).toBeGreaterThan(0);
    for (const r of ratios) {
      expect.soft(r.ratio, `${r.text} ${r.fg} on ${r.bg}`).toBeGreaterThanOrEqual(4.5);
    }
    const axe = await new AxeBuilder({ page }).withRules(['color-contrast']).include('[role="spinbutton"]').analyze();
    expect.soft(axe.violations.flatMap((v) => v.nodes.map((n) => n.target.join(' '))), 'axe color-contrast on the date segments').toEqual([]);
    await noSideways(page, 'Form');
    await seg.evaluate((e) => e.scrollIntoView({ block: 'center' }));
    await shot(page, 'hz39-form-date', info.project.name);
    expect(app.writes).toHaveLength(0);
  });
});
