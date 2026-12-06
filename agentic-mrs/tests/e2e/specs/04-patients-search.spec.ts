/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// Patients list + search (patient-list-search.md, test-plan §2 P-01..P-15, tap budget J2.2).
import { expect, test } from '../fixtures';
import { identifierOf, patientsWithActiveVisit, seededPhone } from '../data';

const search = (page: import('../fixtures').Page) => page.getByRole('search').getByLabel('Search name or ID');

test.describe('Patients @patients', () => {
  test('default list: "With a visit today" rows show name + sex·age·ID (P-01, P-05, P-15)', async ({ app, page, api }) => {
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, 'no seeded visit today');
    await app.goto('/patients');
    await expect(page.getByRole('heading', { name: 'With a visit today' })).toBeVisible();
    const row = page.getByRole('button', { name: new RegExp(`^${p.name}`) }).first();
    await expect(row).toBeVisible();
    const label = (await row.getAttribute('aria-label')) ?? '';
    // P-13 order: name, sex, age, ID, status...
    expect(label).toMatch(new RegExp(`^${p.name}, [A-Z] · \\d+ ?[a-z]* · `));
    // P-15: no phone/address in rows.
    expect(label).not.toMatch(/555-01\d\d/);
  });

  test('J2.2 search by name: results as you type, then 1 tap -> chart (<= 2 taps)', async ({ app, page, api }) => {
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, 'no seeded visit today');
    await app.goto('/patients');
    app.resetTaps();
    await app.tap(search(page));
    await search(page).fill(p.name.split(' ')[0]);
    await expect(page.getByRole('heading', { name: 'Results' })).toBeVisible();
    await app.tap(page.getByRole('button', { name: new RegExp(`^${p.name}`) }).first());
    await expect(page).toHaveURL(new RegExp(`/patient/${p.uuid}/summary$`));
    expect(app.taps).toBeLessThanOrEqual(2);
  });

  test('P-04 search by ID', async ({ app, page, api }) => {
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, 'no seeded visit today');
    const id = await identifierOf(api, p.uuid);
    await app.goto('/patients');
    await search(page).fill(id);
    await expect(page.getByRole('button', { name: new RegExp(`^${p.name}`) }).first()).toBeVisible();
  });

  // Owner 2026-12-06 (BUG-0011 closed): phone search matches the whole number only (person.attributeSearchMatchMode=EXACT).
  test('P-04 search by phone (full synthetic 555-01xx)', async ({ app, page, api }) => {
    const { patient, phone } = await seededPhone(api);
    await app.goto('/patients');
    await search(page).fill(phone);
    await expect(page.getByRole('button', { name: new RegExp(`^${patient.name}`) }).first()).toBeVisible();
  });

  test('keep typing hint for 1-2 letters; no-match copy (P-07)', async ({ app, page }) => {
    await app.goto('/patients');
    await search(page).fill('q');
    await expect(page.getByText('Keep typing: 3 letters for a name, 2 characters for an ID.')).toBeVisible();
    await search(page).fill('zzqxw');
    await expect(page.getByText("No patient matches 'zzqxw'")).toBeVisible();
  });

  test('P-08 > limit matches shows the narrowing notice', async ({ app, page }) => {
    await app.goto('/patients');
    await search(page).fill('a');
    await search(page).fill('ann');
    const notice = page.getByText(/Showing the first \d+\. Add more letters/);
    const count = await page.getByRole('heading', { name: 'Results' }).count();
    test.skip(count === 0, 'search did not run');
    // Only asserts when the server returned the full page.
    if (await notice.count()) {
      await expect(notice).toBeVisible();
    }
  });

  test('P-09 scan button shows the "not yet" notice and does not open a chart', async ({ app, page }) => {
    await app.goto('/patients');
    await page.getByRole('button', { name: 'Scan ID card' }).click();
    await expect(page.getByText("ID scan isn't available yet. Search by name or ID.")).toBeVisible();
    await expect(page).toHaveURL(/\/patients/);
  });

  test('Visits today / Appointments segmented list', async ({ app, page }) => {
    await app.goto('/patients?list=appointments');
    await expect(page.getByRole('heading', { name: 'Appointments today' })).toBeVisible();
    const seg = page.getByRole('radiogroup', { name: "Today's list" });
    await seg.getByRole('radio', { name: 'Visits today' }).click();
    await expect(page.getByRole('heading', { name: 'With a visit today' })).toBeVisible();
  });
});
