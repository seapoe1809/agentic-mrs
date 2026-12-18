/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * README gallery "Personas" row (persona cycle 1, bundle 8c66a8652e95): four phone shots signed in AS a persona login
 * (username = persona id). Read only: every REST/FHIR write is aborted in the browser (newCtx) and must be zero.
 * Output: $SCREENS_DIR/personas/<name>.png (viewport-size, 390x844 light). Synthea data only.
 */
import * as fs from 'fs';
import * as path from 'path';
import { expect, test } from '../fixtures';
import { SHAMIKA, go, newCtx } from './ui-tester-verify23-lib';

// SEC[P3|PHI-AT-REST|SEC-0491]: writes screenshots into the repo (docs/); safe only on the Synthea dev stack
const OUT = path.resolve(__dirname, '..', '..', '..', process.env.SCREENS_DIR ?? 'tests/e2e/artifacts/screens-personas', 'personas');

test.describe('persona gallery shots @screens-personas', () => {
  // Run with --project=phone-390x844-light (one gallery size; newCtx sets 390x844 light itself).
  const cases: Array<{ name: string; persona: string; run: (page: any) => Promise<void> }> = [
    {
      name: 'manage-queues',
      persona: 'login-super_admin',
      run: async (page) => {
        await go(page, '/queue');
        await page.getByRole('button', { name: /^(Manage queues|Set up queues)$/ }).or(page.getByRole('link', { name: /^(Manage queues|Set up queues)$/ })).first().click();
        await expect(page).toHaveURL(/\/queue\/manage/);
        await page.waitForTimeout(1500);
      },
    },
    {
      name: 'clerk-note',
      persona: 'login-clerk',
      run: async (page) => {
        await go(page, `/patient/${SHAMIKA}/notes/new`);
        await expect(page.getByText('New admin note').first()).toBeVisible();
      },
    },
    {
      name: 'lab-tech-bar',
      persona: 'login-lab_tech',
      run: async (page) => {
        await go(page, '/lab');
        const nav = page.getByRole('navigation', { name: 'Main navigation' });
        await expect(nav.getByRole('button', { name: /Queue/ }).or(nav.getByRole('link', { name: /Queue/ })).first()).toBeVisible();
      },
    },
    {
      name: 'role-gate',
      persona: 'login-clerk',
      run: async (page) => {
        await go(page, `/patient/${SHAMIKA}/orders/new`);
        await expect(page.getByText('Not available for your role.')).toBeVisible();
      },
    },
    // Gallery helper: viewport-only capture of Results (the full-page capture stretches a 100vh block into a blank band).
    {
      name: 'results-viewport',
      persona: 'admin',
      run: async (page) => {
        await go(page, `/patient/${SHAMIKA}/results`);
        await expect(page.getByText('Critical and latest first')).toBeVisible();
      },
    },
  ];

  for (const c of cases) {
    test(`${c.name} (${c.persona})`, async ({ browser }) => {
      const { ctx, page, aborted } = await newCtx(browser, c.persona);
      await c.run(page);
      fs.mkdirSync(OUT, { recursive: true });
      await page.screenshot({ path: path.join(OUT, `${c.name}.png`) });
      await ctx.close();
      expect(aborted, 'writes aborted').toEqual([]);
    });
  }
});
