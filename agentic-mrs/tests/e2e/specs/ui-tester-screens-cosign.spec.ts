/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * README gallery "Cosign & supervision" row (bundle 5e387e5590ab, 2026-12-19): four 390x844 light shots as persona logins.
 *  send-for-cosign      nurse: New order (CBC) -> Review -> Change cosigning doctor -> 2 letters typed, rows open.
 *  awaiting-cosign      doctor: /cosign/:uuid for the request the nurse just sent (banner, lines, Cosign / Return).
 *  orders-to-acknowledge nurse: Tasks, "Orders to acknowledge" section (read only).
 *  supervisor-pick      midlevel: UI sign-in, "Who is supervising you today?", 2 letters typed, rows open (nothing saved).
 * Synthea patient (SHAMIKA, active visit). The one pending order created is withdrawn by the nurse at the end and listed
 * in results/cosign-created.jsonl for tools/verify28_cleanup.py (row + nurse lastCosigner). The midlevel's supervisor is
 * cleared before and after. Output: $SCREENS_DIR/personas/<name>.png. Run with --project=phone-390x844-light.
 */
import * as fs from 'fs';
import * as path from 'path';
import { request as pwRequest } from '@playwright/test';
import { REST, SPA, credentials, expect, test, type Page } from '../fixtures';
import { SHAMIKA, append, go, newCtx } from './persona-lib';
import { tapNamed } from './writes-lib';

// SEC[P3|PHI-AT-REST|SEC-0491]: writes screenshots into the repo (docs/); safe only on the Synthea dev stack
const OUT = path.resolve(__dirname, '..', '..', '..', process.env.SCREENS_DIR ?? 'tests/e2e/artifacts/screens-cosign', 'personas');
const basic = (u: string, p: string) => 'Basic ' + Buffer.from(`${u}:${p}`).toString('base64');
const snap = async (page: Page, name: string) => {
  fs.mkdirSync(OUT, { recursive: true });
  await page.screenshot({ path: path.join(OUT, `${name}.png`) });
};

async function midlevelSup(value: string | null) {
  const { user, pass } = credentials('login-midlevel');
  const a = await pwRequest.newContext({ extraHTTPHeaders: { Authorization: basic(user, pass), Accept: 'application/json' } });
  try {
    return (await a.post(`${REST}/agenticmrs/me/supervisor`, { data: { supervisor: value } })).status();
  } finally {
    await a.dispose();
  }
}

test.describe('cosign gallery shots @screens-cosign', () => {
  test('send-for-cosign + awaiting-cosign (nurse -> doctor, withdrawn after)', async ({ browser }) => {
    test.setTimeout(300_000);
    const N = await newCtx(browser, 'login-nurse', { width: 390, height: 844 }, 'light', false);
    const nurse = N.page;
    let reqUuid = '';
    nurse.on('response', async (r) => {
      if (r.request().method() === 'POST' && /\/agenticmrs\/pendingorder(\?|$)/.test(r.url())) {
        const u = (await r.json().catch(() => null))?.uuid;
        if (u) {
          reqUuid = u;
          append('cosign-created.jsonl', { kind: 'pending', label: 'gallery', uuid: u });
        }
      }
    });
    try {
      await go(nurse, `/patient/${SHAMIKA}/orders`);
      expect(await tapNamed(nurse, /^(New order|Place an order)$/)).toBeTruthy();
      await expect(nurse.getByRole('radio', { name: 'Labs' })).toBeChecked({ timeout: 20_000 });
      await nurse.getByRole('searchbox', { name: 'Search tests' }).fill('complete blood');
      await nurse.getByRole('radio', { name: 'Complete blood count panel', exact: true }).click();
      expect(await tapNamed(nurse, /^Review/)).toBeTruthy();
      await nurse.getByText('Review and send').first().waitFor({ timeout: 15_000 });
      const change = nurse.getByRole('button', { name: /^Change cosigning doctor/ });
      if (await change.isVisible().catch(() => false)) await change.click();
      const cb = nurse.getByRole('combobox', { name: 'Cosigning doctor' });
      await cb.fill('');
      await cb.pressSequentially('Lo', { delay: 60 });
      await nurse.getByRole('listbox', { name: 'Who can cosign' }).getByRole('option').first().waitFor({ timeout: 10_000 });
      await nurse.waitForTimeout(600);
      await cb.scrollIntoViewIfNeeded();
      await nurse.evaluate(() => {
        const c = document.querySelector('[role="combobox"]') as HTMLElement | null;
        c?.scrollIntoView({ block: 'start' });
        window.scrollBy(0, -140);
      });
      await nurse.waitForTimeout(400);
      await snap(nurse, 'send-for-cosign');

      // choose the doctor login and send (one pending order on the Synthea patient)
      const names = await nurse.getByRole('option').allInnerTexts();
      const idx = names.findIndex((x) => /Doctor/.test(x));
      expect(idx, names.join(' | ')).toBeGreaterThanOrEqual(0);
      for (let i = 0; i <= idx; i++) await cb.press('ArrowDown');
      await cb.press('Enter');
      await nurse.getByRole('button', { name: /^Send (for cosign|\d+ orders? for cosign)$/ }).click();
      await expect.poll(() => reqUuid, { timeout: 20_000 }).not.toBe('');

      const D = await newCtx(browser, 'login-doctor', { width: 390, height: 844 }, 'light', true);
      try {
        await go(D.page, `/cosign/${reqUuid}`);
        await expect(D.page.getByRole('button', { name: 'Cosign', exact: true })).toBeVisible({ timeout: 20_000 });
        await D.page.waitForTimeout(800);
        await snap(D.page, 'awaiting-cosign');
        expect(D.aborted, 'doctor writes aborted').toEqual([]);
      } finally {
        await D.ctx.close();
      }
    } finally {
      if (reqUuid) {
        const w = await N.ctx.request.post(`${REST}/agenticmrs/pendingorder/${reqUuid}/withdraw`, { data: { reason: 'gallery screenshot (synthetic)' } });
        append('cosign-created.jsonl', { kind: 'withdraw', uuid: reqUuid, status: w.status() });
      }
      await N.ctx.close();
    }
  });

  test('orders-to-acknowledge (nurse Tasks, read only)', async ({ browser }) => {
    const { ctx, page, aborted } = await newCtx(browser, 'login-nurse');
    await go(page, '/tasks');
    const h = page.getByText('Orders to acknowledge', { exact: true }).first();
    await h.waitFor({ timeout: 20_000 });
    await page.waitForTimeout(3000);
    // scroll the section heading to just under the header (whichever box scrolls: window or the shell's own container)
    const pos = await h.evaluate((el) => {
      let s: HTMLElement | null = el.parentElement;
      while (s && !(s.scrollHeight > s.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(s).overflowY))) s = s.parentElement;
      const top = el.getBoundingClientRect().top;
      if (s) s.scrollTop += top - 76;
      else window.scrollTo({ top: window.scrollY + top - 76, behavior: 'instant' as ScrollBehavior });
      const se = document.scrollingElement as HTMLElement;
      const chain: Array<string> = [];
      for (let a: HTMLElement | null = el as HTMLElement; a && chain.length < 14; a = a.parentElement) {
        const cs = getComputedStyle(a);
        chain.push(`${a.tagName}.${String(a.className).slice(0, 30)} ${cs.overflowY} ${cs.position} ${a.scrollHeight}/${a.clientHeight}`);
      }
      return { container: s ? s.tagName + '.' + s.className : 'window', top, after: el.getBoundingClientRect().top, se: `${se.scrollHeight}/${se.clientHeight}/${se.scrollTop}`, chain };
    });
    append('cosign-gallery.jsonl', { shot: 'orders-to-acknowledge', pos });
    await page.waitForTimeout(600);
    await snap(page, 'orders-to-acknowledge');
    await ctx.close();
    expect(aborted, 'writes aborted').toEqual([]);
  });

  test('supervisor-pick (midlevel sign-in, nothing saved)', async ({ browser }) => {
    test.setTimeout(180_000);
    expect(await midlevelSup(null)).toBeLessThan(300);
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, locale: 'en-US', colorScheme: 'light' });
    await ctx.addInitScript(() => {
      try {
        window.localStorage.setItem('agenticmrs.theme', 'light');
      } catch {
        /* storage off */
      }
    });
    const posts: Array<string> = [];
    try {
      const page = await ctx.newPage();
      page.on('request', (r) => {
        if (/\/agenticmrs\/me\/supervisor/.test(r.url()) && r.method() === 'POST') posts.push(r.url());
      });
      const { user, pass } = credentials('login-midlevel');
      await page.goto(`${SPA}/login`);
      await page.getByLabel('Username').fill(user);
      await page.getByLabel('Password', { exact: true }).fill(pass);
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
      const sup = page.getByRole('heading', { name: 'Who is supervising you today?' });
      const where = page.getByRole('heading', { name: 'Where are you working?' });
      const t0 = Date.now();
      while (Date.now() - t0 < 30_000 && !(await sup.isVisible().catch(() => false))) {
        if (await where.isVisible().catch(() => false)) {
          const b = page.getByRole('button', { name: /^Outpatient Clinic/ }).first();
          if (await b.isVisible().catch(() => false)) await b.click();
        }
        await page.waitForTimeout(250);
      }
      await expect(sup).toBeVisible();
      const cb = page.getByRole('combobox', { name: 'Supervising doctor' });
      await cb.pressSequentially('Lo', { delay: 60 });
      await page.getByRole('option').first().waitFor({ timeout: 10_000 });
      await page.waitForTimeout(600);
      await snap(page, 'supervisor-pick');
      expect(posts, 'no supervisor saved').toEqual([]);
    } finally {
      await ctx.close();
      expect(await midlevelSup(null)).toBeLessThan(300);
    }
  });
});
