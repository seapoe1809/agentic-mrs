/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// Patient registration on the phone (TASK-0026 P2): search finds nobody → Register new patient (name prefilled) →
// sex + estimated age + phone → one ID reservation + one POST /patient on the tap → summary of the new patient.
// Synthetic, obviously fake name; the patient is voided afterwards.
import { REST, expect, test } from '../fixtures';

test.describe('register @register', () => {
  test('no match → register with estimated age; record has the generated OpenMRS ID, estimated birthdate, phone', async ({ app, page, api, cleanup }, info) => {
    test.skip(info.project.name !== 'phone-390x844-light', 'writes a patient: runs once (390x844 light)');
    const family = `Zztest${Date.now().toString(36)}`;
    await app.goto('/patients');
    await page.getByRole('search').getByLabel('Search name or ID').fill(`Ezra ${family}`);
    await app.tap(page.getByRole('button', { name: 'Register new patient' }));
    await expect(page).toHaveURL(/\/register\?name=/);
    await expect(page.getByLabel('First name')).toHaveValue('Ezra');
    await expect(page.getByLabel('Family name')).toHaveValue(family);
    await app.tap(page.getByRole('radio', { name: 'Male', exact: true }));
    await app.tap(page.getByRole('radio', { name: 'Estimated age' }));
    await page.getByLabel('Years').fill('42');
    await page.getByLabel('Phone (optional)').fill('555-0142');
    expect(app.writes).toHaveLength(0);
    await app.tap(page.getByRole('button', { name: 'Register patient' }));
    await expect(page.getByText(/^Patient registered: /)).toBeVisible();
    await expect(page).toHaveURL(/\/patient\/[0-9a-f-]{36}\/summary$/);
    const uuid = page.url().match(/patient\/([0-9a-f-]{36})\//)![1];
    cleanup.push(() => api.delete(`${REST}/patient/${uuid}`));
    expect(app.writes.map((w) => `${w.method} ${w.url.replace(/identifiersource\/[^/]+/, 'identifiersource/x')}`)).toEqual([
      'POST /ws/rest/v1/idgen/identifiersource/x/identifier',
      'POST /ws/rest/v1/patient',
    ]);
    const rec = await (await api.get(`${REST}/patient/${uuid}?v=custom:(identifiers:(identifier,identifierType:(display)),person:(gender,birthdateEstimated,display,attributes:(display)))`)).json();
    expect(rec.person.display).toBe(`Ezra ${family}`);
    expect(rec.person.gender).toBe('M');
    expect(rec.person.birthdateEstimated).toBe(true);
    expect(rec.identifiers[0].identifierType.display).toBe('OpenMRS ID');
    expect(JSON.stringify(rec.person.attributes)).toContain('555-0142');
    await expect(page.getByRole('heading', { name: `Ezra ${family}` }).first()).toBeVisible();

    // P2b: menu → Edit patient details → change the family name → only the name is written
    const menu = await app.openMenu();
    await app.tap(menu.getByRole('link', { name: /^Edit patient details/ }));
    await expect(page.getByRole('heading', { level: 1, name: 'Edit patient details' })).toBeVisible();
    await expect(page.getByLabel('Family name')).toHaveValue(family);
    const w0 = app.writes.length;
    await page.getByLabel('Family name').fill(`${family}x`);
    await app.tap(page.getByRole('button', { name: 'Save changes' }));
    await expect(page.getByText('Patient details saved.')).toBeVisible();
    await expect(page).toHaveURL(/\/summary$/);
    expect(app.writes.slice(w0).map((w) => w.method + ' ' + w.url.replace(/[0-9a-f-]{36}/g, ':id'))).toEqual(['POST /ws/rest/v1/person/:id/name/:id']);
    const after = await (await api.get(`${REST}/patient/${uuid}?v=custom:(person:(display,birthdateEstimated))`)).json();
    expect(after.person.display).toBe(`Ezra ${family}x`);
    expect(after.person.birthdateEstimated).toBe(true);
  });
});
