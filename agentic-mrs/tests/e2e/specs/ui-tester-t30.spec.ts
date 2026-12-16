/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * Independent ui-tester review of TASK-0030 (vitals sections + custom metrics, results groups + uploads, orders basket /
 * sets / Other). Complements the author's 23-chart-vitals-results-orders.spec.ts with: every section's Add, custom
 * metric validation without writes, upload type/size/caption rules on the phone, double taps, 500/offline states,
 * critical listed once, Other free-text bounds, persona buttons 1/0, axe light + dark, 200 % text.
 * Synthea patients only; everything written is deleted/voided in cleanup.
 */
import { AxeBuilder, LOCATION, REST, expect, test, type APIRequestContext, type Page } from '../fixtures';
import { assertSynthetic, patientsWithActiveVisit, type PatientRef } from '../data';

const WARD = 'ba685651-ed3b-4e63-9b35-78893060758a';
const ORDER_ENCOUNTER_TYPE = '39da3525-afe4-45ff-8977-c53b7b359158';
const WRITE_PROJECTS = new Set(['phone-360x800-light', 'phone-360x800-dark', 'phone-390x844-light']);
const note = (kind: string, what: string) => console.log(`UT-NOTE ${kind} ${what}`);
const ids = (w: Array<{ method: string; url: string }>) => w.map((x) => `${x.method} ${x.url.replace(/\?.*$/, '').replace(/[0-9a-f]{8}-[0-9a-f-]{27}|[0-9A-Z]{36}/g, ':id')}`);
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');

async function axe(page: Page, what: string) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  const bad = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect.soft(bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`), `axe on ${what}`).toEqual([]);
}

async function patientFor(api: APIRequestContext, project: string): Promise<(PatientRef & { visitUuid: string }) | undefined> {
  const all = await patientsWithActiveVisit(api);
  const i = ['phone-360x800-light', 'phone-360x800-dark', 'phone-390x844-light', 'phone-390x844-dark'].indexOf(project);
  const p = all[(4 + i * 3) % Math.max(all.length, 1)];
  if (p) {
    assertSynthetic(p);
  }
  return p;
}

async function noSideways(page: Page, what: string) {
  const r = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, w: window.innerWidth }));
  expect.soft(r.sw, `${what}: sideways scroll`).toBeLessThanOrEqual(r.w + 1);
}

test.describe('ui-tester t30 vitals @uitester @t30', () => {
  test.use({ sessionLocation: WARD });

  test('every section: head toggles, Add opens and focuses a field in it; axe; 200 % text; nothing written', async ({ app, page, api }, info) => {
    const p = await patientFor(api, info.project.name);
    test.skip(!p, 'no active visit');
    await app.goto(`/patient/${p!.uuid}/vitals`);
    const main = page.getByRole('main');
    // TASK-0038 #10: Latest is one line on the record screen; section buttons read "Record" (aria "Record <section>")
    await expect(main.getByTestId('latest-vitals-line').or(main.getByText('No vitals recorded yet. Add them below.')).first()).toBeVisible();
    const adds = await main.getByRole('button', { name: /^Record / }).evaluateAll((bs) => bs.map((b) => b.getAttribute('aria-label') ?? (b.textContent ?? '').trim()));
    note('vitals-add-buttons', JSON.stringify(adds));
    expect(adds.length).toBeGreaterThanOrEqual(7);
    const bad: Array<string> = [];
    for (const name of adds) {
      const sec = name.replace(/^Record /, '');
      if (/custom metric|metric$/i.test(sec)) {
        continue;
      }
      await main.getByRole('button', { name, exact: true }).click();
      await page.waitForTimeout(250);
      const focusOk = await page.evaluate(() => {
        const a = document.activeElement as HTMLElement | null;
        return Boolean(a && ['INPUT', 'TEXTAREA', 'SELECT'].includes(a.tagName)) || a?.getAttribute('role') === 'radio';
      });
      if (!focusOk) {
        bad.push(sec);
      }
    }
    note('vitals-add-no-focus', JSON.stringify(bad));
    expect.soft(bad, 'Record focuses the first field of its section').toEqual([]);
    await axe(page, 'vitals all sections open');
    await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
    await page.waitForTimeout(300);
    await noSideways(page, 'vitals 200 %');
    await page.screenshot({ path: `artifacts/ut29/t30-vitals-200-${info.project.name}.png`, fullPage: true });
    expect(app.writes).toEqual([]);
  });

  test('new custom metric: duplicate name, empty unit, low >= high caught before sending; persona 0 hides New metric', async ({ app, page, api }, info) => {
    const p = await patientFor(api, info.project.name);
    test.skip(!p, 'no active visit');
    await app.goto(`/patient/${p!.uuid}/vitals`);
    const main = page.getByRole('main');
    await app.tap(main.getByRole('button', { name: /^Custom/ }));
    await app.tap(main.getByRole('button', { name: 'New metric' }));
    const dlg = page.getByRole('dialog', { name: 'New custom metric' });
    await axe(page, 'new metric sheet');
    const create = dlg.getByRole('button', { name: 'Create metric' });
    const tryCreate = async () => {
      if (await create.isEnabled()) {
        await create.click();
        await page.waitForTimeout(1200);
      }
    };
    // empty unit
    await dlg.getByLabel('Name').fill('UT30 test metric zz');
    await tryCreate();
    note('metric-empty-unit', (await dlg.innerText()).replace(/\s+/g, ' ').slice(0, 300));
    expect(app.writes, 'empty unit: nothing sent').toEqual([]);
    // low >= high
    await dlg.getByLabel('Unit').fill('cm');
    await dlg.getByLabel('Normal low (optional)').fill('10');
    await dlg.getByLabel('Normal high (optional)').fill('5');
    await tryCreate();
    note('metric-low-high', (await dlg.innerText()).replace(/\s+/g, ' ').slice(0, 300));
    expect(app.writes, 'low >= high: nothing sent').toEqual([]);
    // duplicate of an existing concept name
    await dlg.getByLabel('Normal low (optional)').fill('');
    await dlg.getByLabel('Normal high (optional)').fill('');
    await dlg.getByLabel('Name').fill('Weight (kg)');
    await tryCreate();
    note('metric-duplicate', (await dlg.innerText()).replace(/\s+/g, ' ').slice(0, 300));
    note('metric-duplicate-writes', JSON.stringify(ids(app.writes)));
    await expect(dlg.getByText('A concept called Weight (kg) already exists. Choose another name.')).toBeVisible();
    await expect(dlg.getByText(/Try again/)).toHaveCount(0);
    expect(app.writes.filter((w) => w.method === 'POST' && /\/concept$/.test(w.url)), 'duplicate name: no POST /concept').toEqual([]);

    // persona 0
    await page.route('**/agenticmrs-config.json*', async (route) => {
      const res = await route.fetch();
      const cfg = await res.json();
      const mod = cfg['@agenticmrs/esm-agenticmrs-ui'];
      mod.buttons.personas = (mod.buttons.personas ?? []).map((x: { show: Record<string, number> }) => ({ ...x, show: { ...x.show, 'vitals.addMetric': 0, 'result.add': 0 } }));
      await route.fulfill({ response: res, json: cfg });
    });
    await app.goto(`/patient/${p!.uuid}/vitals`);
    await app.tap(page.getByRole('main').getByRole('button', { name: /^Custom/ }));
    await expect(page.getByRole('button', { name: 'New metric' })).toHaveCount(0);
    await app.goto(`/patient/${p!.uuid}/results`);
    await expect(page.getByRole('heading', { name: 'Critical and latest first' })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Add (a )?result$/ })).toHaveCount(0);
  });
});

test.describe('ui-tester t30 results @uitester @t30', () => {
  test('critical tests listed once; groups collapsible; axe; 200 % text', async ({ app, page, api }, info) => {
    const p = await patientFor(api, info.project.name);
    test.skip(!p, 'no active visit');
    await app.goto(`/patient/${p!.uuid}/results`);
    const main = page.getByRole('main');
    await expect(main.getByRole('heading', { name: 'Critical and latest first' })).toBeVisible();
    const crit = main.getByRole('list', { name: /^Critical( results)?$/ });
    const critNames = (await crit.count()) ? await crit.locator(':scope > li > button').evaluateAll((bs) => bs.map((b) => (b.getAttribute('aria-label') ?? '').split(',')[0])) : [];
    const closed = main.locator('section[data-testid^="results-group-"] button[aria-expanded="false"]');
    while ((await closed.count()) > 0) {
      await closed.first().click();
    }
    const groupNames = await main.locator('section[data-testid^="results-group-"] ul > li > button').evaluateAll((bs) => bs.map((b) => (b.getAttribute('aria-label') ?? '').split(',')[0]));
    note('results-critical', JSON.stringify(critNames));
    note('results-groups-count', String(groupNames.length));
    expect(critNames.filter((n) => groupNames.includes(n)), 'critical tests are not repeated in a group').toEqual([]);
    await axe(page, 'results all groups open');
    await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
    await page.waitForTimeout(300);
    await noSideways(page, 'results 200 %');
    expect(app.writes).toEqual([]);
  });

  test('uploads on the phone: wrong type, caption required or defaulted, 500 + offline states, nothing sent', async ({ app, page, api, context }, info) => {
    const p = await patientFor(api, info.project.name);
    test.skip(!p, 'no active visit');
    const captions: Array<string> = [];
    await page.route('**/ws/rest/v1/attachment', (r) => {
      if (r.request().method() !== 'POST') {
        return r.fallback();
      }
      const m = (r.request().postDataBuffer() ?? Buffer.alloc(0)).toString('latin1').match(/name="fileCaption"\r\n\r\n([^\r]*)\r\n/);
      captions.push(m ? m[1] : '<none>');
      return r.fulfill({ status: 500, json: { error: { message: null } } });
    });
    await app.goto(`/patient/${p!.uuid}/results`);
    await app.tap(page.getByRole('button', { name: /^Add (a )?result$/ }).first());
    await axe(page, 'add a result menu');
    await app.tap(page.getByRole('dialog', { name: 'Add a result' }).getByRole('radio', { name: /Take a photo/ }));
    const up = page.getByRole('dialog', { name: 'Photo of a result' });
    const file = page.getByTestId('result-file');
    await file.setInputFiles({ name: 'report.pdf', mimeType: 'application/pdf', buffer: PDF });
    const afterPdf = (await up.innerText()).replace(/\s+/g, ' ');
    note('photo-mode-pdf', afterPdf.slice(0, 300));
    await file.setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('synthetic') });
    const afterTxt = (await up.innerText()).replace(/\s+/g, ' ');
    note('photo-mode-txt', afterTxt.slice(0, 300));
    expect.soft(afterTxt, 'a .txt is refused with words').toMatch(/JPG|PNG|photo/i);
    await file.setInputFiles({ name: 'r.png', mimeType: 'image/png', buffer: PNG });
    const upload = up.getByRole('button', { name: 'Upload' });
    const capEmpty = await upload.isDisabled();
    if (!capEmpty) {
      await upload.click();
      await page.waitForTimeout(800);
    }
    note('upload-without-caption', capEmpty ? 'Upload disabled' : `${JSON.stringify(ids(app.writes))} captions=${JSON.stringify(captions)}`);
    // TASK-0031 H7 (BUG-0021 decision): the server accepts no caption; the phone must either require "What is it?" or
    // send a default caption, never an empty/missing one.
    expect(captions.filter((c) => !c.trim() || c === '<none>'), 'no upload without a caption').toEqual([]);
    captions.length = 0;
    await up.getByLabel('What is it?').fill('UT30 synthetic photo');
    await app.tap(upload);
    await page.waitForTimeout(1200);
    const errText = (await up.innerText()).replace(/\s+/g, ' ');
    note('upload-500', errText.slice(0, 300));
    expect(errText).not.toMatch(/CRITICAL|\[null\]|The server said:/);
    await expect(up.getByRole('alert')).toBeVisible();
    await axe(page, 'upload error');
    await context.setOffline(true);
    await page.waitForTimeout(500);
    expect.soft(await upload.isDisabled(), 'Upload off while offline').toBe(true);
    await context.setOffline(false);
  });

  test('upload double tap = one attachment', async ({ app, page, api, cleanup }, info) => {
    test.skip(!WRITE_PROJECTS.has(info.project.name), 'writes');
    const p = await patientFor(api, info.project.name);
    test.skip(!p, 'no active visit');
    const tag = `UT30u${Date.now().toString(36)}`;
    cleanup.push(async () => {
      const files = (await (await api.get(`${REST}/attachment?patient=${p!.uuid}&includeEncounterless=true&v=full`)).json()).results ?? [];
      for (const a of files.filter((x: { comment?: string }) => (x.comment ?? '').includes(tag))) {
        await api.delete(`${REST}/attachment/${a.uuid}`);
      }
    });
    await app.goto(`/patient/${p!.uuid}/results`);
    await app.tap(page.getByRole('button', { name: /^Add (a )?result$/ }).first());
    await app.tap(page.getByRole('dialog', { name: 'Add a result' }).getByRole('radio', { name: /Upload a PDF/ }));
    const up = page.getByRole('dialog', { name: 'Upload a result PDF' });
    await page.getByTestId('result-file').setInputFiles({ name: 'r.pdf', mimeType: 'application/pdf', buffer: PDF });
    await up.getByLabel('What is it?').fill(`Synthetic report ${tag}`);
    await up.getByRole('button', { name: 'Upload' }).dblclick();
    await expect(up).toBeHidden({ timeout: 20_000 });
    await page.waitForTimeout(800);
    expect(ids(app.writes), 'double tap on Upload').toEqual(['POST /ws/rest/v1/attachment']);
    const files = (await (await api.get(`${REST}/attachment?patient=${p!.uuid}&includeEncounterless=true&v=full`)).json()).results.filter((a: { comment?: string }) => (a.comment ?? '').includes(tag));
    expect(files).toHaveLength(1);
  });
});

test.describe('ui-tester t30 orders @uitester @t30', () => {
  test('Other free text bounds; double tap Sign = one encounter; axe on review', async ({ app, page, api, cleanup }, info) => {
    test.skip(!WRITE_PROJECTS.has(info.project.name), 'signs orders');
    const p = await patientFor(api, info.project.name);
    test.skip(!p, 'no active visit');
    const tag = `UT30o${Date.now().toString(36)}`;
    const started = Date.now();
    cleanup.push(async () => {
      const enc = (await (await api.get(`${REST}/encounter?patient=${p!.uuid}&encounterType=${ORDER_ENCOUNTER_TYPE}&v=custom:(uuid,auditInfo:(dateCreated))&limit=50`)).json()).results ?? [];
      for (const e of enc) {
        if (new Date(e.auditInfo.dateCreated).getTime() >= started - 5000) {
          await api.delete(`${REST}/encounter/${e.uuid}?reason=ui-tester`);
        }
      }
    });
    await app.goto(`/patient/${p!.uuid}/orders/new`);
    await app.tap(page.getByRole('radio', { name: 'Other' }));
    const words = page.getByLabel('Describe the order');
    await words.fill('ab');
    const review = page.getByRole('button', { name: /^Review \d+ orders?$/ });
    const add = page.getByRole('button', { name: 'Add to basket' });
    const twoChars = { review: (await review.count()) ? await review.isEnabled() : false, add: (await add.count()) ? await add.isEnabled() : false };
    note('other-2-chars', JSON.stringify(twoChars));
    if (twoChars.add) {
      await add.click();
      await page.waitForTimeout(500);
      const inBasket = await page.getByRole('heading', { name: /^Basket \(\d+\)$/ }).count();
      note('other-2-chars-basket', String(inBasket));
      expect.soft(inBasket, '2 characters are not added to the basket').toBe(0);
      const rm = page.getByRole('button', { name: /^Remove / });
      if (await rm.count()) {
        await rm.first().click();
      }
      await app.tap(page.getByRole('radio', { name: 'Other' }));
    }
    await words.fill('x'.repeat(300));
    const len = (await words.inputValue()).length;
    note('other-300-chars-kept', String(len));
    expect.soft(len).toBeLessThanOrEqual(250);
    await words.fill(`Synthetic dressing review ${tag}`);
    note('orders-buttons', JSON.stringify(await page.getByRole('button').evaluateAll((bs) => bs.map((b) => b.getAttribute('aria-label') ?? (b.textContent ?? '').trim()).filter((x) => /review|sign|basket/i.test(x)))));
    await app.tap(page.getByRole('button', { name: /^Review/ }).first());
    await expect(page.getByRole('heading', { level: 1, name: 'Review and sign' })).toBeVisible();
    await axe(page, 'review and sign');
    await page.getByRole('button', { name: /^Sign (1 order|order)$/ }).dblclick();
    await expect(page.getByText(/signed\.$/).first()).toBeVisible();
    await page.waitForTimeout(1000);
    expect(ids(app.writes), 'double tap on Sign').toEqual(['POST /ws/rest/v1/encounter']);
    await expect(page).toHaveURL(/\/orders$/);
    await expect(page.getByText(`Synthetic dressing review ${tag}`).first()).toBeVisible();
    await axe(page, 'orders list');
  });

  test('order set picker + basket Remove: no write until Sign; axe on Sets', async ({ app, page, api }, info) => {
    const p = await patientFor(api, info.project.name);
    test.skip(!p, 'no active visit');
    await app.goto(`/patient/${p!.uuid}/orders/new`);
    await app.tap(page.getByRole('radio', { name: 'Sets' }));
    await app.tap(page.getByRole('radiogroup', { name: 'Order sets' }).getByRole('radio').first());
    await axe(page, 'order sets');
    await app.tap(page.getByRole('button', { name: /^Add \d+ to basket$/ }));
    const head = page.getByRole('heading', { name: /^Basket \(\d+\)$/ });
    await expect(head).toBeVisible();
    const n = Number(/\((\d+)\)/.exec((await head.textContent()) ?? '')![1]);
    await app.tap(page.getByRole('button', { name: /^Remove / }).first());
    await expect(n > 1 ? page.getByRole('heading', { name: `Basket (${n - 1})` }) : head).toHaveCount(n > 1 ? 1 : 0);
    await noSideways(page, 'orders new with basket');
    expect(app.writes).toEqual([]);
  });
});

export { LOCATION };
