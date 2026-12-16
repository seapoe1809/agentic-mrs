/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * Regression for TASK-0035 / L-12: the pharmacist persona (role Inventory Dispensing only, `make seed-personas`) lands
 * on the Dispensing screen in limited mode instead of "You don't have access to this app". Screens it can't read show
 * a plain access message, never "didn't load". Admin keeps the full app. No role or privilege is changed; no writes.
 * Runs on every phone project (360x800, 390x844; light, dark). Synthetic users and Synthea data only.
 */
import { AxeBuilder, ARTIFACTS, expect, requirePersonas, test, type Page } from '../fixtures';
import * as fs from 'fs';
import * as path from 'path';

async function shot(page: Page, name: string, project: string) {
  const file = path.join(ARTIFACTS, 'screens', `${name}-${project}.png`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await page.screenshot({ path: file, fullPage: false });
}

async function noSideways(page: Page, what: string) {
  const r = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, w: window.innerWidth }));
  expect.soft(r.sw, `${what}: sideways scroll`).toBeLessThanOrEqual(r.w + 1);
}

test.describe('L-12 pharmacist (limited mode) @persona', () => {
  test.use({ persona: 'pharmacist' });

  test('Today redirects to Dispensing; plain access message or rows; bar = Dispensing + More', async ({ app, page }, info) => {
    requirePersonas();
    await app.goto('/today');
    await expect(page).toHaveURL(/\/agenticmrs\/dispensing$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Dispensing' })).toBeVisible();
    await expect(page.getByRole('heading', { name: "You don't have access to this app" })).toHaveCount(0);
    // the server decides: today the role cannot read encounters, so the access message; rows once the owner grants it
    const access = page.getByText("You don't have access to prescriptions.");
    const list = page.getByRole('group', { name: 'Prescription status' });
    await expect(access.or(list)).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText(/didn't load/)).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Try again' })).toHaveCount(0);

    const bar = page.getByRole('navigation', { name: 'Main navigation' });
    await expect(bar.getByRole('link')).toHaveText(['Dispensing', 'More']);
    await expect(bar.getByRole('button', { name: 'Assistant' })).toHaveCount(0);
    for (const l of await bar.getByRole('link').all()) {
      const b = (await l.boundingBox())!;
      expect.soft(Math.min(b.width, b.height), 'bar target ≥ 48 px').toBeGreaterThanOrEqual(48);
    }
    await noSideways(page, 'Dispensing');
    const axe = await new AxeBuilder({ page }).include('#amrs-main').withRules(['color-contrast']).analyze();
    expect.soft(axe.violations.flatMap((v) => v.nodes.map((n) => n.target.join(' '))), 'axe color-contrast').toEqual([]);
    await shot(page, 'hz35-pharmacist-dispensing', info.project.name);
    expect(app.writes).toHaveLength(0);
  });

  test('menu lists Dispensing, More, Settings; a typed chart URL goes back to Dispensing; More opens', async ({ app, page }, info) => {
    requirePersonas();
    await app.goto('/patient/00000000-0000-4000-8000-000000000001/summary');
    await expect(page).toHaveURL(/\/agenticmrs\/dispensing$/);
    await page.getByTestId('menu-button').click();
    const menu = page.getByRole('dialog', { name: 'Menu' });
    await expect(menu.getByRole('navigation', { name: 'Menu' }).getByRole('link')).toHaveText([/^Dispensing/, /^More/, /^Settings/]);
    await expect(menu.getByRole('heading', { name: 'Recent patients' })).toHaveCount(0);
    await page.waitForTimeout(500); // drawer slide-in
    await shot(page, 'hz35-pharmacist-menu', info.project.name);
    await menu.getByRole('link', { name: /^More/ }).click();
    await expect(page).toHaveURL(/\/agenticmrs\/more$/);
    await expect(page.getByText(/didn't load/)).toHaveCount(0);
    await page.waitForTimeout(500); // tab indicator slide
    await shot(page, 'hz35-pharmacist-more', info.project.name);
    await app.goto('/settings');
    await expect(page).toHaveURL(/\/agenticmrs\/settings$/);
    await expect(page.getByText(/didn't load/)).toHaveCount(0);
    await shot(page, 'hz35-pharmacist-settings', info.project.name);
    expect(app.writes).toHaveLength(0);
  });
});

test.describe('L-12 admin keeps the full app', () => {
  test('admin: Today stays, full bar with Assistant; Dispensing reachable with the worklist', async ({ app, page }, info) => {
    await app.goto('/today');
    await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
    const bar = page.getByRole('navigation', { name: 'Main navigation' });
    await expect(bar.getByRole('link')).toHaveText(['Today', 'Patients', 'Tasks', 'More']);
    await expect(bar.getByRole('button', { name: 'Assistant' })).toBeVisible();
    await app.goto('/dispensing');
    await expect(page.getByRole('group', { name: 'Prescription status' })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText("You don't have access to prescriptions.")).toHaveCount(0);
    await shot(page, 'hz35-admin-dispensing', info.project.name);
    expect(app.writes).toHaveLength(0);
  });
});
