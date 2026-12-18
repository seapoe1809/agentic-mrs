/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * ui-tester VERIFY20 (bundle 991a1e0c40da, 2026-12-18) probe @v20touch: BUG-0123 follow-up. With mouse drags the
 * 2nd drag-down after "Keep editing" did nothing (8/8, `v20-drag2`). Repeat with real touch input (CDP
 * Input.dispatchTouchEvent, as a phone sends) and log the pointer events the sheet handle receives, so the cause is known.
 * READ-ONLY: every REST/FHIR write is aborted. Synthetic patient (Gigi364, Synthea). Results: artifacts/ut-verify20/touch.jsonl.
 */
import * as fs from 'fs';
import * as path from 'path';
import { ARTIFACTS, expect, test, type Locator, type Page } from '../fixtures';

const OUT = path.join(ARTIFACTS, 'ut-verify20');
const GIGI = 'fa48f468-eb4e-475a-80db-7678adc2e2c7';
const record = (row: Record<string, unknown>) => {
  fs.mkdirSync(OUT, { recursive: true });
  fs.appendFileSync(path.join(OUT, 'touch.jsonl'), JSON.stringify({ at: new Date().toISOString(), ...row }) + '\n');
};

test.describe('verify20 BUG-0123 touch probe @v20touch', () => {
  test('Add allergy: touch drag -> Keep editing -> touch drag again -> asks?', async ({ page, app }, info) => {
    test.setTimeout(300_000);
    const cfg = info.project.name.replace(/^phone-/, '');
    await page.route('**/ws/**', (r) => (r.request().method() === 'GET' || /\/session(\?|$)|conceptreferences|appointments\/search/.test(r.request().url()) ? r.fallback() : r.abort()));
    await page.addInitScript(() => {
      const w = window as any;
      w.__pe = [];
      for (const ev of ['pointerdown', 'pointerup', 'pointercancel', 'lostpointercapture', 'touchstart', 'touchend']) {
        document.addEventListener(
          ev,
          (e: Event) => {
            const t = e.target as HTMLElement;
            w.__pe.push(`${Math.round(performance.now())} ${ev}${(e as PointerEvent).pointerType ? `/${(e as PointerEvent).pointerType}#${(e as PointerEvent).pointerId}` : ''} ${t?.tagName ?? '?'}.${String(t?.className ?? '').replace(/-esm-agenticmrs-ui__kit__/g, '').replace(/___\w+/g, '').slice(0, 40)}`);
          },
          true,
        );
      }
    });
    const cdp = await page.context().newCDPSession(page);
    const touchDrag = async (dlg: Locator, dist: number) => {
      const h = await dlg.locator('[class*="sheetHandle"]').first().boundingBox();
      const x = Math.round(h!.x + h!.width / 2);
      const y = Math.round(h!.y + h!.height / 2);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      for (let i = 1; i <= 12; i++) {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + Math.round((i * dist) / 12) }] });
        await page.waitForTimeout(16);
      }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await page.waitForTimeout(900);
    };
    const prompt = page.getByRole('dialog', { name: 'Discard what you entered?' });
    const rows: Array<Record<string, unknown>> = [];
    for (const seq of ['touch-keep-touch', 'touch-keep-wait2s-touch']) {
      await app.goto(`/patient/${GIGI}/summary`);
      await page.waitForTimeout(2500);
      await page.evaluate(() => ((window as any).__pe = []));
      const dlg = page.getByRole('dialog', { name: 'Add allergy' });
      await page.getByRole('button', { name: /^(Record|Add)\b/ }).first().tap(); // the first is the allergy card's (Gigi has allergies: "Add")
      await dlg.waitFor({ timeout: 20_000 });
      await page.waitForTimeout(900);
      await dlg.getByRole('searchbox', { name: 'Search allergens' }).fill('Zzvi typed');
      await page.waitForTimeout(600);
      const box0 = await dlg.boundingBox();
      await touchDrag(dlg, 300);
      const asked1 = await prompt.isVisible().catch(() => false);
      if (asked1) await prompt.getByRole('button', { name: 'Keep editing' }).tap();
      await page.waitForTimeout(800 + (seq.includes('wait2s') ? 2000 : 0));
      const box1 = await dlg.boundingBox();
      const style1 = await dlg.getAttribute('style').catch(() => null);
      const kept = await dlg.getByRole('searchbox', { name: 'Search allergens' }).inputValue().catch(() => null);
      const pe1 = await page.evaluate(() => (window as any).__pe.splice(0));
      await touchDrag(dlg, 300);
      const asked2 = await prompt.isVisible().catch(() => false);
      const pe2 = await page.evaluate(() => (window as any).__pe.splice(0));
      const shotFile = path.join(OUT, 'screens', cfg, `v20-touch-${seq}.png`);
      fs.mkdirSync(path.dirname(shotFile), { recursive: true });
      await page.screenshot({ path: shotFile });
      let asked3: boolean | null = null;
      if (!asked2) {
        await touchDrag(dlg, 300);
        asked3 = await prompt.isVisible().catch(() => false);
      }
      let discardClosed: boolean | null = null;
      if (await prompt.isVisible().catch(() => false)) {
        await prompt.getByRole('button', { name: 'Discard', exact: true }).tap();
        await page.waitForTimeout(1000);
        discardClosed = !(await dlg.isVisible().catch(() => false));
      }
      const row = { kind: 'v20-touch', cfg, seq, asked1, box0, box1, style1, kept, asked2, asked3, discardClosed, pe1, pe2, shot: path.relative(path.join(__dirname, '..', '..', '..'), shotFile) };
      rows.push(row);
      record(row);
      console.log(`UTV20T ${JSON.stringify(row)}`);
      if (await prompt.isVisible().catch(() => false)) await prompt.getByRole('button', { name: 'Discard', exact: true }).tap();
    }
    for (const r of rows) expect.soft(r.asked2, `${r.seq}: 2nd drag after Keep editing asks`).toBe(true);
  });
});
