/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * setup, after a phone deploy: open the main screens as a few persona logins and record console errors, page errors, failed requests and
 * the bundle that was loaded. Read only: every chart write is aborted (persona-lib newCtx) and counted; none is expected.
 * Env: E2E_RUN (artifact dir), PHONE_LABEL (result file prefix), PHONE_BUNDLE (expected bundle id).
 */
import { expect, test } from '../fixtures';
import { SHAMIKA, go, newCtx, shot, write } from './persona-lib';

const L = process.env.PHONE_LABEL ?? 'now';
const S = `/patient/${SHAMIKA}`;
const PAGES: Record<string, string[]> = {
  'login-doctor': ['/today', '/patients', `${S}/summary`, `${S}/orders`, `${S}/orders/new`, '/queue', '/cosign'],
  'login-nurse': ['/today', `${S}/summary`, `${S}/vitals`, '/tasks', '/ward'],
  'login-pharmacist': ['/today', '/dispensing', '/tasks'],
  'login-credentialer': ['/today', '/settings/credentialing'],
};

for (const [login, paths] of Object.entries(PAGES)) {
  test(`phone load ${login}`, async ({ browser }) => {
    test.setTimeout(240_000);
    const { ctx, page, aborted } = await newCtx(browser, login);
    const errors: string[] = [];
    const failed: string[] = [];
    const bundles = new Set<string>();
    page.on('console', (m) => m.type() === 'error' && errors.push(`${page.url().replace(/.*\/spa/, '')} | ${m.text().slice(0, 300)}`));
    page.on('pageerror', (e) => errors.push(`${page.url().replace(/.*\/spa/, '')} | pageerror ${String(e).slice(0, 300)}`));
    page.on('response', (r) => {
      const b = /esm-agenticmrs-ui-([0-9a-f]{12})/.exec(r.url());
      if (b) bundles.add(b[1]);
      if (r.status() >= 400) failed.push(`${r.status()} ${r.request().method()} ${r.url().replace(/^https?:\/\/[^/]+/, '').slice(0, 160)}`);
    });
    const screens: Array<{ path: string; url: string; chars: number; text: string }> = [];
    for (const p of paths) {
      await go(page, p);
      const text = ((await page.locator('body').innerText()) ?? '').replace(/\s+/g, ' ');
      screens.push({ path: p, url: page.url().replace(/.*\/spa/, ''), chars: text.length, text: text.slice(0, 160) });
      await shot(page, `${L}-${login}-${paths.indexOf(p)}`);
    }
    write(`${L}-${login}.json`, { login, bundles: [...bundles], errors, failed, aborted, screens });
    await ctx.close();
    expect(aborted).toEqual([]);
    expect([...bundles]).toEqual([process.env.PHONE_BUNDLE]);
    expect(screens.every((s) => s.chars > 40)).toBe(true);
    expect(errors).toEqual([]);
  });
}
