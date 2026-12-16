/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// Today (today.md) and Tasks (tasks.md) on the seed-workflow clinic day.
import { expect, test } from '../fixtures';
import { patientsWithActiveVisit } from '../data';

test.describe('Today @today', () => {
  test('hero, KPI tiles, appointments, chips and today list render from seeded data', async ({ app, page, api }) => {
    const seeded = await patientsWithActiveVisit(api);
    await app.goto('/today');
    await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
    await expect(page.getByLabel('Patients today').first()).toBeVisible();
    for (const tile of [/waiting\. Show waiting patients\./, /in consult\. Show them\./, /bills to take payment for/, /critical results/]) {
      await expect(page.getByRole('button', { name: tile })).toBeVisible();
    }
    await expect(page.getByRole('heading', { name: 'Appointments today' })).toBeVisible();
    await expect(page.getByRole('group', { name: 'Filter patients' })).toBeVisible();
    if (seeded.length) {
      await expect(page.getByRole('button', { name: new RegExp(`^${seeded[0].name}`) }).first()).toBeVisible();
    }
    // AX-4: every status chip/badge carries a word.
    const empties = await page.locator('[data-status]').evaluateAll((els) => els.filter((e) => !(e.textContent ?? '').trim()).length);
    expect(empties).toBe(0);
  });

  test('Waiting tile filters the list; chip "All" restores it', async ({ app, page }) => {
    await app.goto('/today');
    await app.tap(page.getByRole('button', { name: /waiting\. Show waiting patients\./ }));
    const chips = page.getByRole('group', { name: 'Filter patients' });
    await expect(chips.getByRole('button', { name: /Waiting/ })).toHaveAttribute('aria-pressed', 'true');
    await chips.getByRole('button', { name: /^All/ }).click();
    await expect(chips.getByRole('button', { name: /^All/ })).toHaveAttribute('aria-pressed', 'true');
  });

  test('J2.1 patient in today list -> summary in 1 tap', async ({ app, page, api }) => {
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, 'no seeded visit today');
    await app.goto('/today');
    app.resetTaps();
    await app.tap(page.getByRole('button', { name: new RegExp(`^${p.name}`) }).first());
    await expect(page).toHaveURL(/\/summary$/);
    expect(app.taps).toBeLessThanOrEqual(1);
  });

  test('scope chips: This location / All locations', async ({ app, page }) => {
    await app.goto('/today');
    const all = page.getByRole('button', { name: 'All locations' }).or(page.getByRole('radio', { name: 'All locations' }));
    test.skip((await all.count()) === 0, 'scope chips hidden for this user (canScope=false)');
    await all.first().click();
    await expect(page.getByText('All locations').first()).toBeVisible();
  });

  test('FAB "Find patient" opens Patients with the search focused', async ({ app, page }) => {
    await app.goto('/today');
    await app.tap(page.getByRole('button', { name: 'Find patient' }).last());
    await expect(page).toHaveURL(/\/patients/);
    await expect(page.getByRole('searchbox').or(page.getByLabel('Search name or ID')).first()).toBeFocused();
  });

  test('To bill tile -> Tasks#bills; Critical tile -> Tasks#critical', async ({ app, page }) => {
    await app.goto('/today');
    await page.getByRole('button', { name: /bills to take payment for/ }).click();
    await expect(page).toHaveURL(/\/tasks#bills$/);
    await app.goto('/today');
    await page.getByRole('button', { name: /critical result/ }).click(); // TASK-0040: '1 critical result …' / 'N critical results not acknowledged yet …'
    await expect(page).toHaveURL(/\/tasks#critical$/);
  });
});

test.describe('Tasks @tasks', () => {
  test('critical results, waiting in queue, ready for payment sections', async ({ app, page }) => {
    await app.goto('/tasks');
    await expect(page.getByRole('heading', { level: 1, name: 'Tasks' })).toBeVisible();
    for (const h of [/^(Critical results · last \d+ h|Critical results to acknowledge)$/, 'Waiting in queue', 'Ready for payment']) {
      await expect(page.getByRole('heading', { name: h })).toBeVisible();
    }
    // seed-workflow makes >=1 critical (HH/LL) result and PENDING bills today.
    await expect(page.getByText('Critical').first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Checkout' }).first().or(page.getByRole('link', { name: 'Checkout' }).first())).toBeVisible();
  });

  test('"Open queue: call in, done" goes to the Queue screen', async ({ app, page }) => {
    await app.goto('/tasks');
    await page.getByRole('button', { name: 'Open queue: call in, done' }).or(page.getByRole('link', { name: 'Open queue: call in, done' })).first().click();
    await expect(page).toHaveURL(/\/queue$/);
  });

  test('bill row Checkout -> patient checkout (J5.1: 1 tap)', async ({ app, page }) => {
    await app.goto('/tasks#bills');
    app.resetTaps();
    await app.tap(page.getByRole('button', { name: 'Checkout' }).first().or(page.getByRole('link', { name: 'Checkout' }).first()));
    await expect(page).toHaveURL(/\/patient\/.+\/checkout$/);
    expect(app.taps).toBe(1);
  });
});
