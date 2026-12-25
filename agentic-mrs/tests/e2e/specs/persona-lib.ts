/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// Maintained spec (TASK-0068): was ui-tester-verify26-lib.ts. Output: tests/e2e/artifacts/$E2E_RUN (default latest), see fixtures RUN_OUT.
// ui-tester VERIFY25 (bundle 13cb720079a1, narrow v5 roles): copy of the VERIFY24 file, output artifacts/ut-verify26.
// ui-tester VERIFY24 (bundle 520fbee8b1bd): copy of the VERIFY23 file, output artifacts/ut-verify24.
// ui-tester VERIFY23 (bundle 8c66a8652e95): copy of ui-tester-verify22-lib.ts, output artifacts/ut-verify24.
/**
 * ui-tester VERIFY21 helpers (bundle 567f3398d3d7, 2026-12-18): persona logins (username = persona id), read-only
 * browser (every REST/FHIR write is aborted and counted, except where a spec opts in), control dump, axe.
 */
import * as fs from 'fs';
import * as path from 'path';
import { AxeBuilder, RUN_OUT, BASE, LOCATION, SPA, isChartWrite, signIn, type BrowserContext, type Page } from '../fixtures';

export const OUT = path.join(RUN_OUT, 'results');
export const SPA_PATH = '/openmrs/spa/agenticmrs';
export const SHAMIKA = '04719978-b3c0-4520-ace1-7976fb167e42'; // Synthea, active visit
export const GIGI = 'fa48f468-eb4e-475a-80db-7678adc2e2c7'; // Synthea, no active visit

/** Persona login key (personas.json) -> persona file (knowledgebase/ui). */
export const LOGINS: Array<{ key: string; file: string }> = [
  { key: 'login-doctor', file: 'doctor' },
  { key: 'login-nurse', file: 'nurse' },
  { key: 'login-midlevel', file: 'midlevel' },
  { key: 'login-pharmacist', file: 'pharmacist' },
  { key: 'login-lab_tech', file: 'lab_tech' },
  { key: 'login-clerk', file: 'clerk' },
  { key: 'login-super_admin', file: 'super_admin' },
  { key: 'login-credentialer', file: 'credentialer' }, // VERIFY43: roles v13 (TASK-0086), username persona-credentialer
];

export function personaFile(file: string): { show: Record<string, number>; note_policy: any; order_policy: any } {
  return JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', '..', 'knowledgebase', 'ui', `${file}.json`), 'utf8'));
}

export function write(name: string, data: unknown) {
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, name), JSON.stringify(data, null, 2));
}
export function append(name: string, row: unknown) {
  fs.mkdirSync(OUT, { recursive: true });
  fs.appendFileSync(path.join(OUT, name), JSON.stringify(row) + '\n');
}

export async function newCtx(browser: any, persona: string, vp = { width: 390, height: 844 }, theme: 'light' | 'dark' = 'light', readOnly = true) {
  const ctx: BrowserContext = await browser.newContext({
    viewport: vp,
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 2,
    locale: 'en-US',
    colorScheme: theme,
    ignoreHTTPSErrors: true, // VERIFY25: :8443 dev certificate
  });
  await ctx.addInitScript((th) => {
    try {
      window.localStorage.setItem('agenticmrs.theme', th);
    } catch {
      /* storage off */
    }
  }, theme);
  const aborted: Array<string> = [];
  if (readOnly) {
    await ctx.route('**/ws/**', (route) => {
      const r = route.request();
      if (isChartWrite(r)) {
        aborted.push(`${r.method()} ${r.url().replace(BASE, '')}`);
        return route.abort('failed');
      }
      return route.continue();
    });
  }
  await signIn(ctx, persona, LOCATION);
  const page: Page = await ctx.newPage();
  return { ctx, page, aborted };
}

export async function go(page: Page, p: string) {
  await page.goto(`${SPA}${p}`);
  await page.locator('[data-amrs-shell-root], main').first().waitFor({ timeout: 30_000 }).catch(() => undefined);
  await page
    .waitForFunction(() => !document.querySelector('[data-testid="skeleton-list"], [data-testid="skeleton-tiles"], [aria-busy="true"]'), undefined, { timeout: 20_000 })
    .catch(() => undefined);
  await page.waitForTimeout(1500);
}

/** Every visible interactive control: role, accessible-ish name, testid, size. */
export async function controls(page: Page) {
  return page.evaluate(() => {
    const out: Array<{ tag: string; role: string; name: string; testid: string; w: number; h: number; disabled: boolean }> = [];
    const els = document.querySelectorAll('button, a[href], [role="button"], [role="tab"], [role="menuitem"], [role="link"], input[type="checkbox"], input[type="radio"], [role="switch"], summary');
    els.forEach((el) => {
      const h = el as HTMLElement;
      const r = h.getBoundingClientRect();
      const st = getComputedStyle(h);
      if (r.width === 0 || r.height === 0 || st.visibility === 'hidden' || st.display === 'none') {
        return;
      }
      const name = (h.getAttribute('aria-label') || h.innerText || h.getAttribute('title') || '').replace(/\s+/g, ' ').trim().slice(0, 80);
      out.push({ tag: h.tagName.toLowerCase(), role: h.getAttribute('role') ?? '', name, testid: h.getAttribute('data-testid') ?? '', w: Math.round(r.width), h: Math.round(r.height), disabled: (h as HTMLButtonElement).disabled === true || h.getAttribute('aria-disabled') === 'true' });
    });
    return out;
  });
}

export async function axe(page: Page) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  return r.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => ({ id: v.id, impact: v.impact, n: v.nodes.length, targets: v.nodes.slice(0, 4).map((n) => n.target.join(' ')) }));
}

export async function shot(page: Page, name: string) {
  const file = path.join(OUT, 'screens', `${name}.png`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await page.screenshot({ path: file });
  return path.relative(path.join(__dirname, '..', '..', '..'), file);
}
