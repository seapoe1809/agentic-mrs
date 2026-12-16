/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// TASK-0030 patient chart: vitals (latest on top, collapsible sections with Add, GCS, Custom metric), results (critical
// + latest first, groups from the "Result groups" concept set, pending below, add by typing / photo / PDF, upload limits
// and view back), orders (Labs / Meds / Other, basket signed together, order set, Other free text). Synthea patients
// only; everything written is voided / retired / deleted after. Writes run once (390x844 light); read checks run on
// every phone project.
import { LOCATION, REST, AxeBuilder, expect, test } from '../fixtures';
import { VITALS_ENCOUNTER_TYPE, assertSynthetic, newestEncounter, patientsWithActiveVisit } from '../data';

const WARD = 'ba685651-ed3b-4e63-9b35-78893060758a'; // Inpatient Ward: no flowsheet preset -> every section
const ORDER_ENCOUNTER_TYPE = '39da3525-afe4-45ff-8977-c53b7b359158';
const LAB_RESULTS_ENCOUNTER_TYPE = '3596fafb-6f6f-4396-8c87-6e63a0f1bd71';
const CLINICIAN_ROLE = '240b26f9-dd88-4172-823d-4a8bfeb7841f';
const OUTPATIENT = '6f0c9a92-6f24-11e3-af88-005056821db0';
const CRP = '161500AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'; // C-reactive protein (orderable, numeric)
const CUSTOM_SET = 'd74a7d78-2884-4165-94d2-e09329963fd8'; // TASK-0031 H8 "Custom vital signs"
const WRITES = 'phone-390x844-light';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 72 72]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');
const shortWrites = (w: Array<{ method: string; url: string }>) => w.map((x) => `${x.method} ${x.url.replace(/\?.*$/, '').replace(/[0-9a-f-]{36}|[0-9A-Z]{36}/g, ':id')}`);

test.describe('TASK-0030 vitals @t30', () => {
  test.use({ sessionLocation: WARD });

  test('latest on top; every section collapsible with Add (GCS and Custom included); Add opens + focuses; no desktop link', async ({ app, page, api }) => {
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, 'no active visit');
    assertSynthetic(p);
    await app.goto(`/patient/${p.uuid}/vitals`);
    const main = page.getByRole('main');
    // TASK-0038 #10: on the record screen Latest is one line ("Old · Last set …" or "Last set …" + Show) above the form
    const latest = main.getByTestId('latest-vitals-line').or(main.getByText('No vitals recorded yet. Add them below.'));
    await expect(latest.first()).toBeVisible();
    for (const name of ['Vital signs', 'Biometrics', 'Glucose', 'Intake & output', 'Glasgow Coma Scale', 'Mental status', 'CIWA-Ar (alcohol withdrawal)', 'Custom']) {
      await expect(main.getByRole('button', { name: new RegExp(`^${name.replace(/[()&]/g, '.')}`) })).toHaveAttribute('aria-expanded', /true|false/);
    }
    // the latest card is above the first section
    const card = latest.first();
    const first = main.getByRole('button', { name: /^Vital signs/ });
    expect((await card.boundingBox())!.y).toBeLessThan((await first.boundingBox())!.y);
    const gcs = main.getByRole('button', { name: /^Glasgow Coma Scale/ });
    await expect(gcs).toHaveAttribute('aria-expanded', 'false');
    await app.tap(main.getByRole('button', { name: 'Record Glasgow Coma Scale' }));
    await expect(gcs).toHaveAttribute('aria-expanded', 'true');
    await expect(main.getByRole('radio', { name: '4, Spontaneous' })).toBeFocused();
    const add = await main.getByRole('button', { name: 'Record Glasgow Coma Scale' }).boundingBox();
    expect(add!.height).toBeGreaterThanOrEqual(36); // visual; the 48 px hit area is checked by 18-screens
    await expect(page.getByRole('link', { name: /full chart|↗/ })).toHaveCount(0);
    const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
    expect(axe.violations.map((v) => v.id)).toEqual([]);
    expect(app.writes).toEqual([]);
  });

  test('admin adds a custom metric (concept in the set), then records it with GCS in ONE vitals encounter', async ({ app, page, api, cleanup }, info) => {
    test.skip(info.project.name !== WRITES, 'creates a concept and an encounter: runs once');
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, 'no active visit');
    const name = `Test metric T30 ${Date.now().toString(36)}`;
    await app.goto(`/patient/${p.uuid}/vitals`);
    const main = page.getByRole('main');
    await app.tap(main.getByRole('button', { name: /^Custom/ }));
    await app.tap(main.getByRole('button', { name: 'New metric' }));
    const dlg = page.getByRole('dialog', { name: 'New custom metric' });
    await dlg.getByLabel('Name').fill(name);
    await dlg.getByLabel('Unit').fill('score');
    await dlg.getByLabel('Normal low (optional)').fill('0');
    await dlg.getByLabel('Normal high (optional)').fill('5');
    await app.tap(dlg.getByRole('button', { name: 'Create metric' }));
    await expect(page.getByText('Metric created. You can record it now.')).toBeVisible();
    expect(shortWrites(app.writes)).toEqual(['POST /ws/rest/v1/concept', 'POST /ws/rest/v1/concept/:id']);
    const found = (await (await api.get(`${REST}/concept?q=${encodeURIComponent(name)}&v=custom:(uuid,display,hiNormal)`)).json()).results[0];
    expect(found.hiNormal).toBe(5);
    cleanup.push(async () => {
      // out of the set (other members kept), then retired: nothing left behind in the section
      const set = await (await api.get(`${REST}/concept/${CUSTOM_SET}?v=custom:(setMembers:(uuid))`)).json();
      await api.post(`${REST}/concept/${CUSTOM_SET}`, { data: { set: true, setMembers: set.setMembers.map((m: { uuid: string }) => m.uuid).filter((u: string) => u !== found.uuid) } });
      await api.delete(`${REST}/concept/${found.uuid}?reason=test`);
    });

    const box = main.getByLabel(`${name}, score`);
    await expect(box).toBeVisible();
    await box.fill('7');
    await expect(main.getByRole('region', { name: 'Custom' }).getByText('High', { exact: true })).toBeVisible();
    await app.tap(main.getByRole('button', { name: 'Record Glasgow Coma Scale' }));
    await app.tap(main.getByRole('radio', { name: '4, Spontaneous' }));
    await app.tap(main.getByRole('radio', { name: '5, Oriented' }));
    await app.tap(main.getByRole('radio', { name: '6, Obeys commands' }));
    let body: { obs: Array<{ concept: string; value?: number; groupMembers?: Array<unknown> }> } | undefined;
    page.on('request', (r) => {
      if (r.method() === 'POST' && /\/ws\/rest\/v1\/encounter$/.test(r.url())) body = r.postDataJSON();
    });
    const w0 = app.writes.length;
    await app.tap(page.getByRole('button', { name: 'Save vitals' }));
    await expect(page.getByText(/^Vitals saved( at \d{1,2}:\d{2})?\.$/).first()).toBeVisible();
    expect(shortWrites(app.writes.slice(w0))).toEqual(['POST /ws/rest/v1/encounter']);
    const enc = await newestEncounter(api, p.uuid, VITALS_ENCOUNTER_TYPE);
    if (enc) cleanup.push(() => api.delete(`${REST}/encounter/${enc}?reason=test`));
    expect(body!.obs.find((o) => o.concept === found.uuid)?.value).toBe(7);
    expect(body!.obs.some((o) => o.groupMembers?.length)).toBe(true); // GCS panel
    // the newest entry now shows under the section heads
    await app.goto(`/patient/${p.uuid}/vitals`);
    await expect(page.getByTestId('last-gcs')).toContainText('GCS 15');
    await expect(page.getByTestId('last-custom')).toContainText(`${name} 7`);
  });
});

test.describe('TASK-0030 results @t30', () => {
  test('critical/latest first, groups from the Result groups set, pending below, no desktop link (read only)', async ({ app, page, api }) => {
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, 'no active visit');
    await app.goto(`/patient/${p.uuid}/results`);
    const main = page.getByRole('main');
    await expect(main.getByRole('heading', { name: 'Critical and latest first' })).toBeVisible();
    await expect(main.getByRole('heading', { name: 'Pending' })).toBeVisible();
    const heads = await main.locator('[data-testid^="results-group-"] h2').allTextContents();
    const allowed = /^›(Chemistry|Hematology|Pathology|Radiology|Microbiology|Other)/;
    for (const h of heads) expect(h).toMatch(allowed);
    await expect(page.getByRole('link', { name: /full chart/ })).toHaveCount(0);
    const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
    expect(axe.violations.map((v) => v.id)).toEqual([]);
    expect(app.writes).toEqual([]);
  });

  test('pending order -> Enter result; typed outside result; photo + PDF upload (limits, view back)', async ({ app, page, api, cleanup }, info) => {
    test.skip(info.project.name !== WRITES, 'writes results and attachments: runs once');
    const tag = `T30-${Date.now().toString(36)}`;
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, 'no active visit');
    const session = await (await api.get(`${REST}/session?v=custom:(user:(uuid))`)).json();
    const provider = (await (await api.get(`${REST}/provider?user=${session.user.uuid}&v=custom:(uuid)`)).json()).results[0].uuid;
    const enc = await api.post(`${REST}/encounter`, {
      data: {
        patient: p.uuid,
        encounterType: ORDER_ENCOUNTER_TYPE,
        location: LOCATION,
        visit: p.visitUuid,
        encounterProviders: [{ provider, encounterRole: CLINICIAN_ROLE }],
        orders: [{ type: 'testorder', patient: p.uuid, concept: CRP, careSetting: OUTPATIENT, orderer: provider, urgency: 'ROUTINE' }],
      },
    });
    expect(enc.ok()).toBeTruthy();
    const e = await enc.json();
    cleanup.push(() => api.delete(`${REST}/encounter/${e.uuid}?reason=test`));

    await app.goto(`/patient/${p.uuid}/results`);
    const pending = page.getByRole('list', { name: 'Pending' });
    await expect(pending.getByText('C-reactive protein').first()).toBeVisible();
    await app.tap(page.getByRole('button', { name: 'Enter result for C-reactive protein' }).first());
    let sheet = page.getByRole('dialog', { name: 'Results: C-reactive protein' });
    await sheet.getByLabel(/C-reactive protein/).fill('4');
    let w0 = app.writes.length;
    await app.tap(sheet.getByRole('button', { name: 'Save results' }));
    await expect(page.getByText('Results saved.', { exact: true })).toBeVisible();
    expect(shortWrites(app.writes.slice(w0))).toEqual(['POST /ws/rest/v1/encounter/:id', 'POST /ws/rest/v1/order/:id/fulfillerdetails/']);

    // typed outside result (no order): ONE Lab Results encounter
    await app.tap(page.getByRole('button', { name: 'Add result' }));
    await app.tap(page.getByRole('dialog', { name: 'Add a result' }).getByRole('radio', { name: /Type the values/ }));
    const pick = page.getByRole('dialog', { name: 'Which test?' });
    await pick.getByRole('searchbox').fill('C-reactive');
    await app.tap(pick.getByRole('radio', { name: /^C-reactive protein/ }).last());
    sheet = page.getByRole('dialog', { name: 'Results: C-reactive protein' });
    await expect(sheet.getByText(/Saved as a final result in the chart/)).toBeVisible();
    await sheet.getByLabel(/C-reactive protein/).fill('3');
    w0 = app.writes.length;
    await app.tap(sheet.getByRole('button', { name: 'Save results' }));
    await expect(page.getByText('Results saved.', { exact: true }).first()).toBeVisible();
    expect(shortWrites(app.writes.slice(w0))).toEqual(['POST /ws/rest/v1/encounter']);
    const labEnc = await newestEncounter(api, p.uuid, LAB_RESULTS_ENCOUNTER_TYPE);
    expect(labEnc).toBeTruthy();
    cleanup.push(() => api.delete(`${REST}/encounter/${labEnc}?reason=test`));

    // photo: too large refused on the phone (no request), then a PNG uploads and opens back
    await app.tap(page.getByRole('button', { name: 'Add result' }));
    await app.tap(page.getByRole('dialog', { name: 'Add a result' }).getByRole('radio', { name: /Take a photo/ }));
    let up = page.getByRole('dialog', { name: 'Photo of a result' });
    const file = page.getByTestId('result-file');
    w0 = app.writes.length;
    await file.setInputFiles({ name: 'big.jpg', mimeType: 'image/jpeg', buffer: Buffer.alloc(6 * 1024 * 1024, 1) });
    await expect(up.getByText(/larger than 5 MB/)).toBeVisible();
    await file.setInputFiles({ name: 'test-result.png', mimeType: 'image/png', buffer: PNG });
    await up.getByLabel('What is it?').fill(`Test CBC photo ${tag}`);
    await app.tap(up.getByRole('button', { name: 'Upload' }));
    await expect(page.getByText('Result added. It is under Result files.')).toBeVisible();
    expect(shortWrites(app.writes.slice(w0))).toEqual(['POST /ws/rest/v1/attachment']);

    // PDF
    await app.tap(page.getByRole('button', { name: 'Add result' }));
    await app.tap(page.getByRole('dialog', { name: 'Add a result' }).getByRole('radio', { name: /Upload a PDF/ }));
    up = page.getByRole('dialog', { name: 'Upload a result PDF' });
    await page.getByTestId('result-file').setInputFiles({ name: 'test-report.pdf', mimeType: 'application/pdf', buffer: PDF });
    await up.getByLabel('What is it?').fill(`Test X-ray report ${tag}`);
    await app.tap(up.getByRole('button', { name: 'Upload' }));
    await expect(up).toBeHidden(); // closes only after the server accepted the file

    const files = (await (await api.get(`${REST}/attachment?patient=${p.uuid}&includeEncounterless=true&v=full`)).json()).results.filter((a: { comment?: string }) => (a.comment ?? '').endsWith(tag));
    for (const a of files) cleanup.push(() => api.delete(`${REST}/attachment/${a.uuid}`));
    expect(files.map((a: { comment: string }) => a.comment).sort()).toEqual([`Lab result: Test CBC photo ${tag}`, `Lab result: Test X-ray report ${tag}`]);
    // view back: both listed under Result files, and the bytes open
    const link = page.getByRole('link', { name: `Open Test X-ray report ${tag}` });
    await expect(link).toBeVisible();
    const bytes = await page.request.get(await link.getAttribute('href') as string);
    expect(bytes.ok()).toBe(true);
    expect(bytes.headers()['content-type']).toContain('pdf');
    // server limits (H7): the same upload path refuses a wrong type and a file over 5 MB
    const bad = await page.request.post(`${REST}/attachment`, { multipart: { fileCaption: 'Lab result: Test wrong type T30', patient: p.uuid, file: { name: 'x.txt', mimeType: 'text/plain', buffer: Buffer.from('test') } } });
    expect(bad.ok()).toBe(false);
    const huge = await page.request.post(`${REST}/attachment`, { multipart: { fileCaption: 'Lab result: Test huge T30', patient: p.uuid, file: { name: 'big.pdf', mimeType: 'application/pdf', buffer: Buffer.concat([PDF, Buffer.alloc(6 * 1024 * 1024, 32)]) } } });
    expect(huge.ok()).toBe(false);
    for (const r of [bad, huge]) {
      if (r.ok()) cleanup.push(async () => api.delete(`${REST}/attachment/${(await r.json()).uuid}`));
    }
  });
});

test.describe('TASK-0030 orders @t30', () => {
  test('orders list: Labs / Meds / Other headings only, no desktop link; New order tabs Labs / Sets / Meds / Other / Refer (read only)', async ({ app, page, api }) => {
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, 'no active visit');
    await app.goto(`/patient/${p.uuid}/orders`);
    const heads = await page.getByRole('main').getByRole('heading', { level: 2 }).allTextContents();
    for (const h of heads.filter((x) => !/Allerg|Latest/.test(x))) expect(h).toMatch(/^(Labs|Meds|Other|Other orders)\d*$/); // TASK-0039 #14: "Other orders"
    await expect(page.getByRole('link', { name: /full chart/ })).toHaveCount(0);
    await app.goto(`/patient/${p.uuid}/orders/new`);
    const tabs = page.getByRole('radiogroup', { name: 'What to order' }).getByRole('radio');
    await expect(tabs).toHaveText(['Labs', 'Sets', 'Meds', 'Other', 'Refer']); // TASK-0039 #17 added Refer (ui-tester: outdated expectation)
    expect(app.writes).toEqual([]);
  });

  test('basket: a lab + an order set + an Other free-text order -> ONE Sign -> ONE encounter with every order', async ({ app, page, api, cleanup }, info) => {
    test.skip(info.project.name !== WRITES, 'signs orders: runs once');
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, 'no active visit');
    await app.goto(`/patient/${p.uuid}/orders/new`);
    await page.getByLabel('Search tests').fill('C-reactive');
    await app.tap(page.getByRole('radio', { name: /^C-reactive protein/ }).first());
    await app.tap(page.getByRole('button', { name: 'Add to basket' }));
    await expect(page.getByRole('heading', { name: 'Basket (1)' })).toBeVisible();
    await app.tap(page.getByRole('radio', { name: 'Sets' }));
    await app.tap(page.getByRole('radio', { name: /^Demo: basic labs/ }));
    await app.tap(page.getByRole('button', { name: 'Add 2 to basket' }));
    await expect(page.getByRole('heading', { name: 'Basket (3)' })).toBeVisible();
    await app.tap(page.getByRole('radio', { name: 'Other' }));
    await page.getByLabel('Describe the order').fill('Test physiotherapy review T30');
    await app.tap(page.getByRole('button', { name: 'Review 4 orders' }));
    await expect(page.getByRole('heading', { level: 1, name: 'Review and sign' })).toBeVisible();
    expect(app.writes).toEqual([]);
    let body: { orders: Array<{ concept: string; instructions?: string }> } | undefined;
    page.on('request', (r) => {
      if (r.method() === 'POST' && /\/ws\/rest\/v1\/encounter$/.test(r.url())) body = r.postDataJSON();
    });
    await app.tap(page.getByRole('button', { name: 'Sign 4 orders' }));
    await expect(page.getByText('4 orders signed.')).toBeVisible();
    expect(shortWrites(app.writes)).toEqual(['POST /ws/rest/v1/encounter']);
    expect(body!.orders).toHaveLength(4);
    expect(body!.orders.find((o) => o.instructions === 'Test physiotherapy review T30')?.concept).toBe('5622AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA');
    const enc = await newestEncounter(api, p.uuid, ORDER_ENCOUNTER_TYPE);
    cleanup.push(() => api.delete(`${REST}/encounter/${enc}?reason=test`));
    const placed = (await (await api.get(`${REST}/encounter/${enc}?v=custom:(orders:(uuid))`)).json()).orders;
    expect(placed).toHaveLength(4);
    // the list shows them under Labs and Other
    await expect(page).toHaveURL(/\/orders$/);
    await expect(page.getByRole('heading', { name: /^Labs/ })).toBeVisible();
    await expect(page.getByRole('heading', { name: /^Other/ })).toBeVisible();
    await expect(page.getByText('Test physiotherapy review T30', { exact: true })).toBeVisible();
  });
});
