/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * ui-tester verification of the BUG-0014 / BUG-0015 / BUG-0016 fixes (2026-12-06; BUG-0016 updated to the pre-POST guard). Read only, or writes refused by a
 * mocked server: nothing reaches the chart. Synthea patients only.
 */
import { AxeBuilder, REST, expect, test, type Page } from '../fixtures';
import { assertSynthetic, patientsWithActiveVisit } from '../data';

const WARD = 'ba685651-ed3b-4e63-9b35-78893060758a';
const HOST = '[data-testid="form-engine-host"]';
const note = (kind: string, what: string) => console.log(`UT-NOTE ${kind} ${what}`);

async function axe(page: Page, what: string) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  const bad = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect.soft(bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`), `axe on ${what}`).toEqual([]);
}

test.describe('ui-tester BUG-0014 CIWA anchors @uitester @bugs', () => {
  test.use({ sessionLocation: WARD });
  test('anchored levels show their official text before a choice; unanchored are not listed; chosen row marked', async ({ app, page, api }) => {
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, 'no seeded visit today');
    assertSynthetic(p);
    await app.goto(`/patient/${p.uuid}/vitals`);
    await page.getByRole('button', { name: /^CIWA-Ar/ }).first().click();
    const nausea = page.getByRole('group', { name: /Nausea/ }).first();
    await expect(nausea).toBeVisible();
    const before = (await nausea.innerText()).replace(/\s+/g, ' ');
    note('bug14-before', before.slice(0, 500));
    expect(before).toMatch(/0\s*No nausea and no vomiting/i);
    expect(before).toMatch(/7\s*Constant nausea, frequent dry heaves and vomiting/i);
    expect(before).toMatch(/\b1\s*Mild nausea/i);
    expect(before).toMatch(/\b4\s*Intermittent nausea/i);
    expect(before, 'unanchored level 2 has no anchor row').not.toMatch(/\b2\s+[A-Z][a-z]/);
    await nausea.getByRole('radio', { name: /^7/ }).click();
    const on = nausea.locator('[class*="anchorOn"]');
    await expect(on).toHaveCount(1);
    await expect(on).toContainText(/Constant nausea/);
    const weight = await on.evaluate((el) => getComputedStyle(el).fontWeight);
    note('bug14-chosen-weight', weight);
    expect(Number(weight)).toBeGreaterThanOrEqual(600);
    // radios keep "value, anchor" names; the visible list is aria-hidden (no double reading)
    await expect(nausea.getByRole('radio', { name: /^0, No nausea and no vomiting/ })).toHaveCount(1);
    await axe(page, 'CIWA-Ar with anchors');
    expect(app.writes).toHaveLength(0);
  });
});

test.describe('ui-tester BUG-0015 error words @uitester @bugs', () => {
  test('failed problem delete: "Not saved"/"Error" word, no CRITICAL, no "[null]", no "The server said:"', async ({ app, page, api }) => {
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, 'no seeded visit today');
    assertSynthetic(p);
    await page.route('**/ws/rest/v1/condition/**', (r) => (r.request().method() === 'DELETE' ? r.fulfill({ status: 500, json: { error: { message: null } } }) : r.fallback()));
    await app.goto(`/patient/${p.uuid}/summary`);
    const menu = await app.openMenu();
    await app.tap(menu.getByRole('link', { name: /^Problems.*Active and resolved/ }));
    await expect(page.getByRole('heading', { level: 1, name: 'Problems' })).toBeVisible();
    await app.settle();
    const open = page.getByRole('button', { name: /^Open / }).first();
    test.skip((await open.count()) === 0, 'patient has no problems');
    const name = ((await open.getAttribute('aria-label')) ?? (await open.innerText())).replace(/^Open /, '');
    await app.tap(open);
    const sheet = page.getByRole('dialog').last();
    await app.tap(sheet.getByRole('button', { name: 'Delete' }));
    await app.tap(sheet.getByRole('button', { name: 'Delete problem' }));
    await page.waitForTimeout(1500);
    const text = (await page.locator('body').innerText()).replace(/\s+/g, ' ');
    const alertText = (await page.getByRole('alert').allInnerTexts()).join(' | ').replace(/\s+/g, ' ');
    note('bug15-alert', alertText.slice(0, 300));
    await page.screenshot({ path: 'artifacts/ut29/bug15-problem-delete-500.png' });
    expect(alertText).toMatch(/Not saved|Error/);
    expect(text).not.toMatch(/CRITICAL/);
    expect(text).not.toContain('[null]');
    expect(text).not.toContain('The server said:');
    await axe(page, 'problem delete error');
    // the problem is still there (mocked refusal)
    const still = (await (await api.get(`${REST}/condition?patientUuid=${p.uuid}&v=custom:(uuid,voided)`)).json()).results ?? [];
    note('bug15-problem', `${name} conditions=${still.length}`);
    expect(still.length).toBeGreaterThan(0);
  });

  test('critical lab results still say "Critical" (the word is kept for clinical criticals)', async ({ app, page, api }) => {
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, 'no seeded visit today');
    await app.goto(`/patient/${p.uuid}/results`);
    const crit = page.getByRole('list', { name: /^Critical( results)?$/ });
    test.skip((await crit.count()) === 0, 'no critical results for this patient');
    await expect(crit.getByText(/Critical (high|low)/).first()).toBeVisible();
  });
});

test.describe('ui-tester BUG-0016 form range words @uitester @bugs', () => {
  // Intended (BUG-0016 follow-up fix): the phone checks number answers against the concept's absolute range before
  // the engine submits: no POST, field aria-invalid + described by the alert, focus on the field, plain words with the
  // limit read from the concept (no raw error.value.outOfRange key). Editing clears the mark.
  test('out-of-range number: blocked before any write, field marked and described, no raw key', async ({ app, page, api }) => {
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, 'no seeded visit today');
    assertSynthetic(p);
    const r = (await (await api.get(`${REST}/form?q=${encodeURIComponent('Test Form 1')}&v=custom:(uuid,name,published,retired)`)).json()).results ?? [];
    const form = r.find((f: { name: string; published: boolean; retired: boolean }) => f.name === 'Test Form 1' && f.published && !f.retired);
    test.skip(!form, 'no Test Form 1');
    const encBefore = ((await (await api.get(`${REST}/encounter?patient=${p.uuid}&v=custom:(uuid)&limit=100`)).json()).results ?? []).length;
    await app.goto(`/patient/${p.uuid}/forms/${form.uuid}`);
    const field = page.locator(`${HOST}`).locator('input[type="number"]').first();
    await expect(field).toBeVisible({ timeout: 30_000 });
    await field.fill('99999');
    await page.getByRole('button', { name: /^Save/ }).first().click();
    await expect(field).toHaveAttribute('aria-invalid', 'true', { timeout: 10_000 });
    await page.waitForTimeout(1500);
    const text = (await page.locator('body').innerText()).replace(/\s+/g, ' ');
    note('bug16-writes', JSON.stringify(app.writes.map((w) => `${w.method} ${w.url.replace(/[0-9a-f-]{36}/g, ':id')}`)));
    note('bug16-text', (text.match(/.{0,80}(Not saved|outOfRange|higher|lower|the most).{0,120}/)?.[0] ?? text.slice(0, 200)));
    await page.screenshot({ path: 'artifacts/ut29/bug16-form-outofrange.png' });
    expect(app.writesTo(/\/encounter/), 'no encounter POST for an out-of-range number').toHaveLength(0);
    expect(text).not.toMatch(/error\.value\.outOfRange/);
    expect(text).toMatch(/Not saved/);
    expect(text).toMatch(/99999 is more than \d+/);
    // described by the alert that carries the words
    const describedBy = (await field.getAttribute('aria-describedby')) ?? '';
    expect(describedBy, 'aria-describedby').not.toBe('');
    const descText = (await Promise.all(describedBy.split(/\s+/).filter(Boolean).map((id) => page.locator(`[id="${id}"]`).innerText().catch(() => '')))).join(' ');
    note('bug16-described-by', descText.replace(/\s+/g, ' ').slice(0, 200));
    expect(descText).toMatch(/99999 is more than/);
    expect(await field.evaluate((el) => el === document.activeElement), 'focus on the marked field').toBe(true);
    await axe(page, 'form out-of-range alert');
    // editing clears the mark (nothing saved here: we do not tap Save again)
    await field.fill('170');
    await expect(field).not.toHaveAttribute('aria-invalid', 'true');
    // low bound too
    await field.fill('1');
    await page.getByRole('button', { name: /^Save/ }).first().click();
    await expect(field).toHaveAttribute('aria-invalid', 'true', { timeout: 10_000 });
    await expect(page.getByText(/1 is less than \d+/).first()).toBeVisible();
    await field.fill('170');
    await expect(field).not.toHaveAttribute('aria-invalid', 'true');
    expect(app.writesTo(/\/encounter/)).toHaveLength(0);
    const encAfter = ((await (await api.get(`${REST}/encounter?patient=${p.uuid}&v=custom:(uuid)&limit=100`)).json()).results ?? []).length;
    expect(encAfter, 'no encounter created').toBe(encBefore);
  });
});
