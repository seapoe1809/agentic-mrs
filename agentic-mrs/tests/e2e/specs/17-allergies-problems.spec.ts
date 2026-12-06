/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// Allergies / problems edit and resolve, past medicines (TASK-0026 P5). A synthetic free-text allergy and problem are
// created over REST on a Synthea patient; on the phone each change is one write after its confirm tap, checked over
// REST. Everything created is voided (the deletes are part of the test; cleanup voids again if a step failed).
import { REST, expect, test } from '../fixtures';
import { patientsWithActiveVisit } from '../data';

const OTHER = '5622AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const MILD = '1498AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const SEVERE = '1500AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const ids = (w: Array<{ method: string; url: string }>) => w.map((x) => `${x.method} ${x.url.replace(/[0-9a-f-]{36}/g, ':id')}`);

test.describe('allergies, problems, medicines @p5', () => {
  test('allergy: edit severity, then delete; one write each', async ({ app, page, api, cleanup }, info) => {
    test.skip(info.project.name !== 'phone-390x844-light', 'writes chart data: runs once (390x844 light)');
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, 'no seeded visit today');
    const name = `Zztest allergen ${Date.now().toString(36)}`;
    const r = await api.post(`${REST}/patient/${p.uuid}/allergy`, {
      data: { allergen: { allergenType: 'FOOD', codedAllergen: { uuid: OTHER }, nonCodedAllergen: name }, severity: { uuid: MILD }, reactions: [] },
    });
    expect(r.ok()).toBeTruthy();
    const a = await r.json();
    cleanup.push(() => api.delete(`${REST}/patient/${p.uuid}/allergy/${a.uuid}`));

    await app.goto(`/patient/${p.uuid}/summary`);
    const menu = await app.openMenu();
    await app.tap(menu.getByRole('link', { name: /^Allergies.*Edit or delete/ }));
    await expect(page.getByRole('heading', { level: 1, name: 'Allergies' })).toBeVisible();
    await app.settle();
    await app.tap(page.getByRole('button', { name: `Open ${name}, Mild` }));
    await app.tap(page.getByRole('dialog', { name }).getByRole('button', { name: 'Edit' }));
    const sheet = page.getByRole('dialog', { name: 'Edit allergy' });
    await expect(sheet.getByText(name)).toBeVisible();
    await app.tap(sheet.getByRole('radio', { name: 'Severe' }));
    expect(app.writes).toHaveLength(0);
    await app.tap(sheet.getByRole('button', { name: 'Save', exact: true }));
    await expect(page.getByText('Allergy updated.', { exact: true })).toBeVisible();
    expect(ids(app.writes)).toEqual(['POST /ws/rest/v1/patient/:id/allergy/:id']);
    const after = await (await api.get(`${REST}/patient/${p.uuid}/allergy/${a.uuid}?v=custom:(severity:(uuid),allergen:(nonCodedAllergen))`)).json();
    expect(after.severity.uuid).toBe(SEVERE);
    expect(after.allergen.nonCodedAllergen).toBe(name);

    await app.tap(page.getByRole('button', { name: `Open ${name}, Severe reaction` }));
    const detail = page.getByRole('dialog', { name });
    await app.tap(detail.getByRole('button', { name: 'Delete' }));
    expect(app.writes).toHaveLength(1);
    await app.tap(detail.getByRole('button', { name: 'Delete allergy' }));
    await expect(page.getByText('Allergy deleted.', { exact: true })).toBeVisible();
    expect(ids(app.writes.slice(1))).toEqual(['DELETE /ws/rest/v1/patient/:id/allergy/:id']);
    expect((await (await api.get(`${REST}/patient/${p.uuid}/allergy/${a.uuid}?v=custom:(voided)`)).json()).voided).toBe(true);
    await expect(page.getByRole('button', { name: new RegExp(`^Open ${name}`) })).toHaveCount(0);
  });

  test('problem: mark resolved, active again, delete; one write each; medicines read only', async ({ app, page, api, cleanup }, info) => {
    test.skip(info.project.name !== 'phone-390x844-light', 'writes chart data: runs once (390x844 light)');
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, 'no seeded visit today');
    const name = `Zztest problem ${Date.now().toString(36)}`;
    const r = await api.post(`${REST}/condition`, { data: { patient: p.uuid, condition: { nonCoded: name }, clinicalStatus: 'ACTIVE', onsetDate: '2026-11-01' } });
    expect(r.ok()).toBeTruthy();
    const c = await r.json();
    // core versions a condition on every update (old row voided, new uuid): find the current one by name
    const current = async () =>
      (await (await api.get(`${REST}/condition?patientUuid=${p.uuid}&includeInactive=true&v=custom:(uuid,clinicalStatus,endDate,condition:(nonCoded))`)).json()).results.find(
        (x: { condition?: { nonCoded?: string } }) => x.condition?.nonCoded === name,
      );
    cleanup.push(async () => {
      const cur = await current();
      if (cur) {
        await api.delete(`${REST}/condition/${cur.uuid}`);
      }
    });

    await app.goto(`/patient/${p.uuid}/summary`);
    let menu = await app.openMenu();
    await app.tap(menu.getByRole('link', { name: /^Problems.*Active and resolved/ }));
    await expect(page.getByRole('heading', { level: 1, name: 'Problems' })).toBeVisible();
    await app.settle();
    await app.tap(page.getByRole('button', { name: `Open ${name}` }));
    let sheet = page.getByRole('dialog', { name });
    await app.tap(sheet.getByRole('button', { name: 'Mark resolved…' }));
    expect(app.writes).toHaveLength(0);
    await app.tap(sheet.getByRole('button', { name: 'Mark resolved', exact: true }));
    await expect(page.getByText('Marked resolved.', { exact: true })).toBeVisible();
    expect(ids(app.writes)).toEqual(['POST /ws/rest/v1/condition/:id']);
    let rec = await current();
    expect(rec.uuid).not.toBe(c.uuid); // a new version
    expect(rec.clinicalStatus).toBe('INACTIVE');
    expect(rec.endDate).toBeTruthy();
    await expect(page.getByRole('list', { name: 'Resolved problems' }).getByText(name)).toBeVisible();

    await app.tap(page.getByRole('button', { name: `Open ${name}` }));
    await app.tap(page.getByRole('dialog', { name }).getByRole('button', { name: 'Mark active again' }));
    await expect(page.getByText('Marked active again.', { exact: true })).toBeVisible();
    rec = await current();
    expect(rec).toMatchObject({ clinicalStatus: 'ACTIVE', endDate: null });

    await app.tap(page.getByRole('button', { name: `Open ${name}` }));
    sheet = page.getByRole('dialog', { name });
    await app.tap(sheet.getByRole('button', { name: 'Delete' }));
    await app.tap(sheet.getByRole('button', { name: 'Delete problem' }));
    await expect(page.getByText('Problem deleted.', { exact: true })).toBeVisible();
    expect(ids(app.writes)).toEqual(['POST /ws/rest/v1/condition/:id', 'POST /ws/rest/v1/condition/:id', 'DELETE /ws/rest/v1/condition/:id']);
    expect((await (await api.get(`${REST}/condition/${rec.uuid}?v=custom:(voided)`)).json()).voided).toBe(true);
    expect(await current()).toBeUndefined();

    // past medicines: read only
    menu = await app.openMenu();
    await app.tap(menu.getByRole('link', { name: /^Medicines.*Active and past/ }));
    await expect(page.getByRole('heading', { level: 1, name: 'Medicines' })).toBeVisible();
    await app.settle();
    await expect(
      page.getByRole('heading', { name: /Past medicines/ }).or(page.getByText('No medicines ordered for this patient.')),
    ).toBeVisible();
    expect(app.writes).toHaveLength(3);
  });
});
