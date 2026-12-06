/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// Laboratory worklist (TASK-0026 P4, desktop "Laboratory"): two synthetic test orders are placed over REST for a Synthea
// patient; on the phone: menu → Laboratory → To do → Start test (one write) → In progress → Enter results → Save
// (results + status, one tap) → Done; the other request is declined with a reason (one write). Checked over REST
// (value stored against the order, interpretation set by the server, order COMPLETED / DECLINED). Encounter voided after.
import { LOCATION, REST, expect, test } from '../fixtures';
import { patientsWithActiveVisit } from '../data';

const ORDER_ENCOUNTER_TYPE = '39da3525-afe4-45ff-8977-c53b7b359158';
const CLINICIAN_ROLE = '240b26f9-dd88-4172-823d-4a8bfeb7841f';
const OUTPATIENT = '6f0c9a92-6f24-11e3-af88-005056821db0';
const WBC = '678AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'; // White blood cells (numeric; knowledgebase range)
const GLUCOSE = '887AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'; // Serum glucose

test.describe('laboratory @lab', () => {
  test('start → enter results → done; decline with a reason; one write per confirm tap', async ({ app, page, api, cleanup }, info) => {
    test.skip(info.project.name !== 'phone-390x844-light', 'writes orders and results: runs once (390x844 light)');
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, 'no seeded visit today');
    const session = await (await api.get(`${REST}/session?v=custom:(user:(uuid))`)).json();
    const provider = (await (await api.get(`${REST}/provider?user=${session.user.uuid}&v=custom:(uuid)`)).json()).results[0].uuid;
    const enc = await api.post(`${REST}/encounter`, {
      data: {
        patient: p.uuid,
        encounterType: ORDER_ENCOUNTER_TYPE,
        location: LOCATION,
        visit: p.visitUuid,
        encounterProviders: [{ provider, encounterRole: CLINICIAN_ROLE }],
        orders: [WBC, GLUCOSE].map((concept) => ({ type: 'testorder', patient: p.uuid, concept, careSetting: OUTPATIENT, orderer: provider, urgency: 'ROUTINE' })),
      },
    });
    expect(enc.ok(), `order encounter ${enc.status()}`).toBeTruthy();
    const e = await enc.json();
    cleanup.push(() => api.delete(`${REST}/encounter/${e.uuid}`)); // voids the orders and the results
    const placed = (await (await api.get(`${REST}/encounter/${e.uuid}?v=custom:(orders:(uuid,concept:(uuid)))`)).json()).orders;
    const orderOf = (c: string) => placed.find((o: { concept: { uuid: string } }) => o.concept.uuid === c).uuid;

    await app.goto('/today');
    const menu = await app.openMenu();
    await app.tap(menu.getByRole('link', { name: /^Laboratory.*Test requests/ }));
    await expect(page).toHaveURL(/\/lab$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Laboratory' })).toBeVisible();
    await app.settle();
    const chip = (name: string) => page.getByRole('group', { name: 'Lab request status' }).getByRole('button', { name: new RegExp(`^${name}`) });

    // start
    await app.tap(page.getByRole('button', { name: `Open White blood cells for ${p.name}` }).first());
    let sheet = page.getByRole('dialog', { name: 'White blood cells' });
    await app.tap(sheet.getByRole('button', { name: 'Start test' }));
    await expect(page.getByText('Test started. It is under In progress.')).toBeVisible();
    expect(app.writes.map((w) => `${w.method} ${w.url.replace(/[0-9a-f-]{36}/g, ':id')}`)).toEqual(['POST /ws/rest/v1/order/:id/fulfillerdetails/']);

    // results
    await app.tap(chip('In progress'));
    await app.tap(page.getByRole('button', { name: `Open White blood cells for ${p.name}` }).first());
    await app.tap(page.getByRole('dialog', { name: 'White blood cells' }).getByRole('button', { name: 'Enter results' }));
    sheet = page.getByRole('dialog', { name: 'Results: White blood cells' });
    await expect(sheet.getByText(/^Normal 4–11/)).toBeVisible(); // knowledgebase range, served by the server
    const w0 = app.writes.length;
    await sheet.getByLabel('White blood cells').fill('7.2');
    expect(app.writes.length).toBe(w0);
    await app.tap(sheet.getByRole('button', { name: 'Save results' }));
    await expect(page.getByText('Results saved.', { exact: true })).toBeVisible();
    expect(app.writes.slice(w0).map((w) => `${w.method} ${w.url.replace(/[0-9a-f-]{36}/g, ':id')}`)).toEqual([
      'POST /ws/rest/v1/encounter/:id',
      'POST /ws/rest/v1/order/:id/fulfillerdetails/',
    ]);
    const wbcOrder = orderOf(WBC);
    const obs = (await (await api.get(`${REST}/obs?patient=${p.uuid}&concept=${WBC}&limit=5&v=custom:(value,status,interpretation,order:(uuid))`)).json()).results;
    const mine = obs.find((o: { order?: { uuid: string } }) => o.order?.uuid === wbcOrder);
    expect(mine.value).toBe(7.2);
    expect(mine.status).toBe('FINAL');
    expect(mine.interpretation).toBe('NORMAL'); // set by the server from the knowledgebase range, not by the phone
    expect((await (await api.get(`${REST}/order/${wbcOrder}?v=custom:(fulfillerStatus)`)).json()).fulfillerStatus).toBe('COMPLETED');
    await app.tap(chip('Done'));
    await expect(page.getByRole('button', { name: `Open White blood cells for ${p.name}` }).first()).toBeVisible();

    // decline
    await app.tap(chip('To do'));
    await app.tap(page.getByRole('button', { name: `Open Serum glucose for ${p.name}` }).first());
    sheet = page.getByRole('dialog', { name: 'Serum glucose' });
    await app.tap(sheet.getByRole('button', { name: 'Decline' }));
    await sheet.getByLabel('Why is it declined?').fill('Synthetic test: sample not received');
    const w1 = app.writes.length;
    await app.tap(sheet.getByRole('button', { name: 'Decline request' }));
    await expect(page.getByText('Request declined.', { exact: true })).toBeVisible();
    expect(app.writes.slice(w1)).toHaveLength(1);
    const g = await (await api.get(`${REST}/order/${orderOf(GLUCOSE)}?v=custom:(fulfillerStatus,fulfillerComment)`)).json();
    expect(g).toMatchObject({ fulfillerStatus: 'DECLINED', fulfillerComment: 'Synthetic test: sample not received' });
  });

  // TASK-0027 items 1+2: flag while typing from the server's (knowledgebase) ranges, tap the flag for the trend.
  // WBC (knowledgebase): normal 4–11, critical 2/30, absolute 0–500. Nothing is saved; the order encounter is voided.
  test('flag while typing: impossible blocked, critical, normal; tap the flag for the trend', async ({ app, page, api, cleanup }, info) => {
    test.skip(info.project.name !== 'phone-390x844-light', 'writes an order: runs once (390x844 light)');
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, 'no seeded visit today');
    const session = await (await api.get(`${REST}/session?v=custom:(user:(uuid))`)).json();
    const provider = (await (await api.get(`${REST}/provider?user=${session.user.uuid}&v=custom:(uuid)`)).json()).results[0].uuid;
    const enc = await api.post(`${REST}/encounter`, {
      data: {
        patient: p.uuid,
        encounterType: ORDER_ENCOUNTER_TYPE,
        location: LOCATION,
        visit: p.visitUuid,
        encounterProviders: [{ provider, encounterRole: CLINICIAN_ROLE }],
        orders: [{ type: 'testorder', patient: p.uuid, concept: WBC, careSetting: OUTPATIENT, orderer: provider, urgency: 'STAT' }],
      },
    });
    expect(enc.ok(), `order encounter ${enc.status()}`).toBeTruthy();
    const e = await enc.json();
    cleanup.push(() => api.delete(`${REST}/encounter/${e.uuid}`));
    const order = (await (await api.get(`${REST}/encounter/${e.uuid}?v=custom:(orders:(uuid))`)).json()).orders[0].uuid;
    await api.post(`${REST}/order/${order}/fulfillerdetails/`, { data: { fulfillerStatus: 'IN_PROGRESS' } });

    await app.goto('/lab');
    await app.settle();
    await app.tap(page.getByRole('group', { name: 'Lab request status' }).getByRole('button', { name: /^In progress/ }));
    await app.tap(page.getByRole('button', { name: `Open White blood cells for ${p.name}` }).first());
    await app.tap(page.getByRole('dialog', { name: 'White blood cells' }).getByRole('button', { name: 'Enter results' }));
    const sheet = page.getByRole('dialog', { name: 'Results: White blood cells' });
    const input = sheet.getByLabel('White blood cells', { exact: true });
    const w0 = app.writes.length;

    await input.fill('600');
    await expect(sheet.getByText(/^Check the value\. The system accepts 0–500/)).toBeVisible(); // absolute: blocked
    await expect(sheet.getByRole('button', { name: /Show White blood cells trend/ })).toHaveCount(0);

    await input.fill('35');
    const flag = sheet.getByRole('button', { name: 'Critical high. Show White blood cells trend' });
    await expect(flag).toBeVisible();
    await expect(flag).toContainText('↑↑ Critical high');
    await app.shot('27-lab-flag-critical');
    await app.tap(flag);
    await expect(sheet.getByTestId('lab-trend').or(sheet.getByText(/No results for White blood cells/))).toBeVisible();
    await app.shot('27-lab-trend-inline');

    await input.fill('7.2');
    await expect(sheet.getByRole('button', { name: 'Normal. Show White blood cells trend' })).toBeVisible();
    expect(app.writes.length, 'typing writes nothing').toBe(w0);
    await app.tap(sheet.getByRole('button', { name: 'Cancel' }));
  });

  test('Results: tap a flag → time-scaled trend for that test', async ({ app, page, api }) => {
    // Synthea patient with a seeded potassium history (seed-workflow: 7.3 critical, then 4.7 normal)
    const hit = (await (await api.get(`${REST}/patient?q=10005A4&v=custom:(uuid)`)).json()).results[0];
    test.skip(!hit, 'seed-workflow patient 10005A4 not present');
    await app.goto(`/patient/${hit.uuid}/results`);
    await app.settle();
    const flag = page.getByRole('button', { name: /^(Critical high|Critical low|High|Low|Normal)\. Show Serum potassium trend$/ }).first();
    await expect(flag).toBeVisible();
    await app.tap(flag);
    const dialog = page.getByRole('dialog', { name: 'Trend: Serum potassium' });
    await expect(dialog.getByRole('list', { name: 'Results for Serum potassium, newest first' })).toBeVisible();
    await expect(dialog.getByTestId('time-chart')).toBeVisible();
    await expect(dialog.getByTestId('normal-band')).toBeVisible();
    await expect(dialog.getByTestId('mark-critical').first()).toBeVisible();
    await app.shot('27-results-trend');
  });
});

