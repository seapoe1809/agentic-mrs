/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// Visit history (TASK-0026 P1, desktop "Visits"): menu → Visits → visit cards → encounter sheet with recorded values. Read only.
import { REST, expect, test } from '../fixtures';
import { patientsWithActiveVisit } from '../data';

test.describe('visits @visits', () => {
  test('menu → Visits: visits newest first, an encounter opens with its values; nothing written', async ({ app, page, api }) => {
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, 'no seeded visit today');
    const r = await api.get(`${REST}/visit?patient=${p.uuid}&includeInactive=true&limit=1&v=custom:(uuid,visitType:(display))`);
    const firstType = ((await r.json()).results ?? [])[0]?.visitType?.display;
    await app.goto(`/patient/${p.uuid}/summary`);
    const menu = await app.openMenu();
    await app.tap(menu.getByRole('link', { name: /^Visits.*Past visits/ }));
    await expect(page).toHaveURL(/\/visits$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Visits' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Active' }).or(page.getByText('Active')).first()).toBeVisible(); // seeded visit today is active
    if (firstType) {
      await expect(page.getByRole('heading', { name: firstType }).first()).toBeVisible();
    }
    // TASK-0039 #10: a visit card shows diagnoses + counts; its encounters sit behind "Details (n encounters)"
    const details = page.getByRole('button', { name: /^Details \(\d+ encounters?\)/ }).first();
    if (await details.isVisible().catch(() => false)) await app.tap(details);
    const enc = page.getByRole('button', { name: /^Open / }).first();
    await expect(enc).toBeVisible();
    await app.tap(enc);
    const sheet = page.getByRole('dialog');
    await expect(sheet).toBeVisible();
    await expect(sheet.locator('dt').first().or(sheet.getByText('Nothing was recorded in this encounter.'))).toBeVisible();
    await sheet.getByRole('button', { name: 'Close' }).first().click();
    expect(app.writes).toHaveLength(0);
  });
});
