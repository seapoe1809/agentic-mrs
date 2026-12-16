/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * TASK-0038 Lane B (humanizer) regression, every project (360x800 / 390x844, light / dark). READ-ONLY: every chart
 * write is aborted in the browser and the test asserts none was attempted; the assistant gateway is mocked for the
 * proposal card (no AI call).
 *  #1 old facts unticked + Old, year in the fact text · #18 caret in Subjective, no sheet over the composer, Save names
 *  the visit · #2 no numbers in chips, Record vitals opens Vitals · #6 "what changed" answered on the phone · #7 card
 *  "Opens for review" + dosing, every button labelled (BUG-0036) · #8 one control line per medicine, ⋮ = Change dose /
 *  Stop · #12 no "10^" / "uL" on Results · #13 no badge on default notes · #15 plain Rx + PDF · #16 no move line, no error.
 * Synthea patients only.
 */
import { AxeBuilder, expect, test, type Page } from '../fixtures';
import { assertSynthetic } from '../data';

const A = { uuid: '0ff1d54c-091e-4d01-9df2-ca1369f23f3e', name: 'Dennis979 Keturah238 Stiedemann542' }; // active visit, 2 active meds
const C = { uuid: '557d1efa-b28b-4fd4-a2d3-c884aab64546', name: 'Ernie189 Fletcher87 Tremblay80' }; // no visit, old vitals, Sep 2025 Hb
const note = (k: string, v: string) => console.log(`T38B-NOTE ${k} ${v}`);

async function axe(page: Page, what: string) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  const bad = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect.soft(bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`), `axe on ${what}`).toEqual([]);
}
async function noSideways(page: Page, what: string) {
  const r = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, w: window.innerWidth }));
  expect.soft(r.sw, `${what}: sideways scroll`).toBeLessThanOrEqual(r.w + 1);
}

test.describe('TASK-0038 Lane B @t38b', () => {
  test.beforeEach(async ({ page }) => {
    // read-only run: abort any chart write the UI might attempt (the App fixture still records it)
    await page.route(/\/ws\/(rest|fhir2)\//, (route) => (['POST', 'PUT', 'PATCH', 'DELETE'].includes(route.request().method()) && !/\/session/.test(route.request().url()) ? route.abort() : route.fallback()));
  });

  test('notes: #1 old facts, #18 composer, #13 no default badge, #16 no move line', async ({ app, page }, info) => {
    assertSynthetic(C);
    const bad: Array<string> = [];
    page.on('response', (r) => r.status() >= 400 && bad.push(`${r.status()} ${r.url().replace(/\?.*$/, '')}`));
    await app.goto(`/patient/${C.uuid}/notes/new`);
    const subjective = page.getByLabel('Subjective', { exact: true });
    await expect(subjective).toBeFocused({ timeout: 10_000 });
    await expect(page.getByRole('dialog')).toHaveCount(0); // no Start-visit sheet over the composer
    const vit = page.getByRole('checkbox', { name: /^Vitals \(/ });
    await expect(vit).toBeVisible({ timeout: 15_000 });
    await expect(vit).not.toBeChecked();
    const vitText = (await page.locator('label', { has: vit }).innerText()).replace(/\s+/g, ' ');
    note('vitals-fact', vitText);
    expect(vitText).toMatch(/Vitals \(\d{1,2} [A-Z][a-z]{2} 20\d\d \d\d:\d\d\)/); // the saved text carries the year
    expect(vitText).toMatch(/Old/);
    const labs = page.getByRole('checkbox', { name: /Haemoglobin|Hemoglobin/i });
    if (await labs.count()) {
      await expect(labs.first()).not.toBeChecked();
    }
    await subjective.fill('Synthetic test text');
    const save = page.getByRole('button', { name: /Start visit and save|Save note/ });
    await expect(save).toHaveText(/Start visit and save/);
    await expect(save).toBeEnabled();
    await expect(page.getByText(/Save starts a new .+ and saves the note in it\./)).toBeVisible();
    await app.shot(`t38b-note-new-C-${info.project.name}`);
    await axe(page, 'note composer (C)');
    await noSideways(page, 'note composer (C)');

    await app.goto(`/patient/${A.uuid}/notes`);
    const list = page.getByRole('list', { name: /Recent notes|Notes by episode of care/ }).first();
    await expect(list).toBeVisible();
    expect(await list.locator('[data-level]').filter({ hasText: /^Visit note$|^Clinician note$/ }).count()).toBe(0);
    await expect(page.getByTestId('note-move-line')).toHaveCount(0);
    await axe(page, 'notes list (A)');
    expect(app.writes, 'no write attempted').toEqual([]);
    expect.soft(app.pageErrors).toEqual([]);
    expect.soft(bad).toEqual([]);
  });

  test('orders + medicines: #8 one control line, ⋮ sheet; #15 plain Rx + PDF; #12 units', async ({ app, page, browser }, info) => {
    assertSynthetic(A);
    await app.goto(`/patient/${A.uuid}/orders`);
    const meds = page.getByRole('list').filter({ has: page.getByRole('button', { name: /^Renew / }) }).first();
    await expect(meds).toBeVisible({ timeout: 15_000 });
    for (const row of await meds.getByRole('listitem').all()) {
      const tops = await row.getByRole('button').evaluateAll((bs) => bs.map((b) => Math.round(b.getBoundingClientRect().top)));
      expect.soft(new Set(tops).size, `one line of controls (${tops.join(',')})`).toBeLessThanOrEqual(1);
    }
    const first = meds.getByRole('button', { name: /^Actions for / }).first();
    await app.tap(first);
    const sheet = page.getByRole('dialog');
    await expect(sheet.getByRole('button', { name: /^Change dose of / })).toBeVisible();
    await expect(sheet.getByRole('button', { name: /^Stop / })).toBeVisible();
    await app.shot(`t38b-orders-sheet-A-${info.project.name}`);
    await axe(page, 'orders ⋮ sheet');
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);

    // #15 For the patient
    await app.tap(page.getByRole('button', { name: /^For the patient/ }));
    const rx = page.getByRole('dialog', { name: 'For the patient' });
    await expect(rx.getByText('Take 2 tablets (650 mg) by mouth, 3 times a day, for 30 days.')).toBeVisible({ timeout: 15_000 });
    await app.shot(`t38b-rx-A-${info.project.name}`);
    await axe(page, 'For the patient');
    await noSideways(page, 'For the patient');
    await app.tap(rx.getByRole('button', { name: 'Print or save PDF' }));
    const html = await page.locator('#amrs-rx-print').getAttribute('srcdoc');
    expect(html).toContain('Take 2 tablets (650 mg) by mouth, 3 times a day, for 30 days.');
    if (info.project.name.includes('390x844-light')) {
      const ctx = await browser.newContext();
      const p2 = await ctx.newPage();
      await p2.setContent(html ?? '');
      const pdf = await p2.pdf({ format: 'A5' });
      expect(pdf.subarray(0, 4).toString()).toBe('%PDF');
      note('rx-pdf-bytes', String(pdf.length));
      await ctx.close();
    }

    // #8 Medicines: same pattern
    await page.keyboard.press('Escape');
    await app.goto(`/patient/${A.uuid}/medicines`);
    const active = page.getByRole('list', { name: 'Active medicines' });
    await expect(active).toBeVisible({ timeout: 15_000 });
    for (const row of await active.getByRole('listitem').all()) {
      const tops = await row.getByRole('button').evaluateAll((bs) => bs.map((b) => Math.round(b.getBoundingClientRect().top)));
      expect.soft(new Set(tops).size).toBeLessThanOrEqual(1);
    }
    await expect(page.getByText(/^×\d+$/)).toHaveCount(0);
    await axe(page, 'medicines (A)');

    // #12 Results: no raw unit notation visible
    await app.goto(`/patient/${A.uuid}/results`);
    await page.waitForTimeout(1_000);
    const text = await page.locator('main').innerText();
    expect(text).not.toMatch(/10\^|\buL\b/);
    await app.shot(`t38b-results-A-${info.project.name}`);
    await axe(page, 'results (A)');
    await noSideways(page, 'results (A)');
    expect(app.writes, 'no write attempted').toEqual([]);
  });

  test('assistant: #2 chips, #6 what changed, #7 card (mocked gateway)', async ({ app, page }, info) => {
    assertSynthetic(A);
    const aiCalls: Array<string> = [];
    page.on('request', (r) => /\/v1\/assist/.test(r.url()) && aiCalls.push(r.url()));
    await app.goto(`/patient/${A.uuid}/summary`);
    await app.openAssistant('patient');
    const chips = page.getByRole('group', { name: 'Suggestions' });
    for (const label of await chips.getByRole('button').allInnerTexts()) {
      expect.soft(label, 'no numbers in a chip').not.toMatch(/\d/);
    }
    await app.tap(chips.getByRole('button', { name: 'Record vitals' }));
    await expect(page).toHaveURL(new RegExp(`/patient/${A.uuid}/vitals`));

    await app.goto(`/patient/${A.uuid}/summary`);
    await app.openAssistant('patient');
    await page.waitForTimeout(1_500); // the chart lists load while the sheet opens
    await page.getByLabel('Ask the assistant').fill('What changed since the last visit?');
    await app.tap(page.getByRole('button', { name: 'Send', exact: true }));
    const answer = page.getByText(/^(Since the last visit \(\d{1,2} [A-Z][a-z]{2} \d{4}\)|No earlier visit)/);
    await expect(answer).toBeVisible({ timeout: 10_000 });
    const said = await answer.innerText();
    note('what-changed', said);
    expect(said).toMatch(/new results? \(\d+ flagged\), \d+ notes?, \d+ orders?\./);
    expect(said).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    for (const l of ['New results', 'Notes', 'Orders']) {
      await expect(page.getByRole('button', { name: l, exact: true })).toBeVisible();
    }
    expect(aiCalls, 'answered on the phone').toEqual([]);
    await app.shot(`t38b-what-changed-A-${info.project.name}`);
    await axe(page, 'assistant what changed');

    // #7 proposal card from a mocked gateway (the open chart's order uuid comes from the API)
    await page.route(/\/v1\/assist/, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          contractVersion: 2,
          source: 'llm',
          reply: 'Ready.',
          actions: [
            { id: 'a1', tool: 'draft_order', args: { kind: 'drug', name: 'Ibuprofen', dose: 400, doseUnit: 'mg', route: 'oral', frequency: 'thrice daily', duration: 5, durationUnit: 'days', patientUuid: A.uuid }, confirm: 'one_tap' },
            { id: 'a2', tool: 'add_to_queue', args: { patientUuid: A.uuid }, confirm: 'one_tap' },
          ],
        }),
      }),
    );
    await page.getByLabel('Ask the assistant').fill('order ibuprofen 400 mg');
    await app.tap(page.getByRole('button', { name: 'Send', exact: true }));
    await expect(page.getByText('Opens for review').first()).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId('assistant-action-detail').first()).toHaveText('400 mg · oral · thrice daily · 5 days');
    await expect(page.getByRole('button', { name: 'Open Add to queue' })).toBeVisible();
    await expect(page.getByText('Runs when you tap')).toHaveCount(0);
    await app.shot(`t38b-card-A-${info.project.name}`);
    await axe(page, 'assistant card');
    expect(app.writes, 'no write attempted').toEqual([]);
  });
});
