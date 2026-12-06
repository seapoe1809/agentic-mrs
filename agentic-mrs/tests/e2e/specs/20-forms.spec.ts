/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// Clinical forms (TASK-0026 P6, desktop "Clinical forms"): menu → Forms → a form → the server's own O3 form engine
// renders it on the phone → Save (double tap) → one POST /encounter in the active visit → REST verified → voided.
// Also: Cancel with answers asks first and writes nothing; list error + retry; offline. Synthea patient only.
import { REST, expect, test } from '../fixtures';
import { patientsWithActiveVisit } from '../data';

const HOST = '[data-testid="form-engine-host"]';

async function formByName(api: import('../fixtures').APIRequestContext, name: string) {
  const r = (await (await api.get(`${REST}/form?q=${encodeURIComponent(name)}&v=custom:(uuid,name,published,retired)`)).json()).results ?? [];
  return r.find((f: { name: string; published: boolean; retired: boolean }) => f.name === name && f.published && !f.retired) as { uuid: string; name: string } | undefined;
}

test.describe('clinical forms @forms', () => {
  test('fill and save a form: one encounter in the active visit, double tap = one write', async ({ app, page, api, cleanup }, info) => {
    test.skip(info.project.name !== 'phone-390x844-light', 'writes an encounter: runs once (390x844 light)');
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, 'no seeded visit today');
    // the reference distro's one-question form (Height, numeric): the content comes from the server
    const form = await formByName(api, 'Test Form 1');
    test.skip(!form, 'no published "Test Form 1" on this server');

    await app.goto(`/patient/${p.uuid}/summary`);
    const menu = await app.openMenu();
    await app.tap(menu.getByRole('link', { name: /^Clinical forms/ }));
    await expect(page).toHaveURL(/\/forms$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Clinical forms' })).toBeVisible();
    await app.tap(page.getByRole('button', { name: new RegExp(`^Fill ${form!.name}\\.`) }));
    await expect(page).toHaveURL(new RegExp(`/forms/${form!.uuid}$`));
    await expect(page.getByRole('heading', { level: 1, name: form!.name })).toBeVisible();

    const field = page.locator(`${HOST} input[type="number"]`).first();
    await expect(field).toBeVisible({ timeout: 30_000 });
    await field.fill('170');
    expect(app.writes).toHaveLength(0);
    await page.getByRole('button', { name: 'Save', exact: true }).dblclick();
    await expect(page.getByText(`${form!.name} saved.`, { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(page).toHaveURL(/\/forms$/);
    expect(app.writes.map((w) => `${w.method} ${w.url.replace(/\?.*$/, '')}`)).toEqual(['POST /ws/rest/v1/encounter']);

    const encs = (
      await (await api.get(`${REST}/encounter?patient=${p.uuid}&v=custom:(uuid,voided,form:(uuid),visit:(uuid),obs:(value,voided))&limit=100`)).json()
    ).results.filter((e: { voided: boolean; form?: { uuid: string } }) => !e.voided && e.form?.uuid === form!.uuid);
    expect(encs.length).toBeGreaterThan(0);
    const enc = encs[encs.length - 1];
    cleanup.push(() => api.delete(`${REST}/encounter/${enc.uuid}`));
    expect(enc.visit?.uuid).toBe(p.visitUuid);
    expect(enc.obs.filter((o: { voided: boolean }) => !o.voided).map((o: { value: number }) => Number(o.value))).toContain(170);

    // the list says it was filled today
    await expect(page.getByRole('button', { name: new RegExp(`^Fill ${form!.name}\\. Last filled`) })).toBeVisible();
  });

  test('Cancel with answers asks first; Keep editing keeps them; Discard writes nothing', async ({ app, page, api }, info) => {
    test.skip(!info.project.name.endsWith('light'), 'behaviour, not theme: light projects');
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, 'no seeded visit today');
    const form = await formByName(api, 'Test Form 1');
    test.skip(!form, 'no published "Test Form 1" on this server');
    await app.goto(`/patient/${p.uuid}/forms/${form!.uuid}`);
    const field = page.locator(`${HOST} input[type="number"]`).first();
    await expect(field).toBeVisible({ timeout: 30_000 });
    await field.fill('171');
    await app.tap(page.getByRole('button', { name: 'Cancel', exact: true }));
    const ask = page.getByRole('dialog', { name: 'Discard this form?' });
    await expect(ask).toBeVisible();
    await app.tap(ask.getByRole('button', { name: 'Keep editing' }));
    await expect(field).toHaveValue('171');
    // the app bar Back asks too
    await app.tap(page.getByRole('button', { name: 'Back to forms' }));
    await app.tap(page.getByRole('dialog', { name: 'Discard this form?' }).getByRole('button', { name: 'Discard' }));
    await expect(page).toHaveURL(/\/forms$/);
    expect(app.writes).toHaveLength(0);
  });

  test('a long form (SOAP note) renders on the phone: chart-panel launchers hidden, one page scroll, no errors', async ({ app, page, api }) => {
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, 'no seeded visit today');
    const form = await formByName(api, 'Structured SOAP note');
    test.skip(!form, 'no published "Structured SOAP note" on this server');
    await app.goto(`/patient/${p.uuid}/forms/${form!.uuid}`);
    await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeVisible({ timeout: 30_000 });
    for (const name of ['+ Allergies', '+ Immunizations', '+ Orders', '+ conditions', 'Add Lab Orders']) {
      await expect(page.locator(HOST).getByRole('button', { name, exact: true })).toBeHidden();
    }
    // the engine's own inner scroller is released: the page scrolls, nothing sticks out sideways
    const sideways = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    expect(sideways).toBe(false);
    await page.getByRole('button', { name: 'Save', exact: true }).scrollIntoViewIfNeeded();
    await expect(page.getByRole('button', { name: 'Cancel', exact: true })).toBeInViewport();
    expect(app.pageErrors).toEqual([]);
    expect(app.writes).toHaveLength(0);
  });

  test('list: error + retry, offline note on a form, 48 px rows', async ({ app, page, api, context }) => {
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, 'no seeded visit today');
    let fail = true;
    await page.route(/\/ws\/rest\/v1\/form\?/, (route) => (fail ? route.fulfill({ status: 500, body: '{}' }) : route.continue()));
    await app.goto(`/patient/${p.uuid}/forms`);
    await expect(page.getByText("The form list didn't load. Try again.")).toBeVisible();
    fail = false;
    await app.tap(page.getByRole('button', { name: 'Try again' }));
    const rows = page.getByRole('button', { name: /^Fill / });
    await expect(rows.first()).toBeVisible();
    for (const box of await rows.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height))) {
      expect(box).toBeGreaterThanOrEqual(48);
    }
    const form = await formByName(api, 'Test Form 1');
    test.skip(!form, 'no published "Test Form 1" on this server');
    await context.setOffline(true);
    await app.tap(page.getByRole('button', { name: new RegExp(`^Fill ${form!.name}\\.`) }));
    await expect(page.getByText('Offline. Connect to open the form. Forms are filled and saved online.')).toBeVisible();
    await expect(page.locator(HOST)).toHaveCount(0);
    await context.setOffline(false);
    await expect(page.locator(`${HOST} input[type="number"]`).first()).toBeVisible({ timeout: 30_000 });
    expect(app.writes).toHaveLength(0);
  });
});
