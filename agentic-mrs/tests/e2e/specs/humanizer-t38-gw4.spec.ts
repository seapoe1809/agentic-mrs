/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// TASK-0038 handoff (ai-gateway prompt v4): add_allergy category reaches the sheet; chart context carries `changes`.
// Read only: the sheet is closed without Save. Synthetic seed patient.
import path from 'path';
import { BASE, expect, test } from '../fixtures';
import { assertSynthetic } from '../data';

const P = { uuid: '0ceb91f9-6246-44d9-a80c-503588e65f9d', name: 'Ramón841 Guillen740' };
const AI = `${BASE}/agenticmrs-ai/v1`;
const OUT = path.join(__dirname, '..', 'artifacts', 'screens');

test('humanizer T38 gateway v4: shrimp -> Food preselected, changes in chart context @humanizer @t38 @live-ai', async ({ app, page }, info) => {
  test.skip(info.project.name !== 'phone-390x844-light', 'runs once, 390x844 light');
  test.setTimeout(240_000);
  assertSynthetic(P);
  await app.goto(`/patient/${P.uuid}/summary`);
  await app.openAssistant('patient');
  const w0 = app.writes.length;
  await page.getByLabel('Ask the assistant').fill('allergic to shrimp, hives');
  const resP = page.waitForResponse((r) => r.url().startsWith(`${AI}/assist`) && r.request().method() === 'POST', { timeout: 120_000 });
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  const res = await resP;
  const body = await res.json();
  const req = res.request().postDataJSON();
  console.log('HZ-NOTE actions', JSON.stringify(body.actions), 'changes', JSON.stringify(req.context.chart?.changes));
  expect(req.context.chart?.changes?.since).toBeTruthy();
  expect(JSON.stringify(req).length).toBeLessThan(16 * 1024);
  const a = body.actions[0];
  expect(a?.tool).toBe('add_allergy');
  expect(a?.args.category).toBe('Food');
  const card = page.getByRole('group').filter({ hasText: /shrimp/i }).last();
  await expect(card).toContainText(/food/i);
  await page.screenshot({ path: path.join(OUT, 'hz38gw4-card.png') });
  await card.getByRole('button').first().click();
  await expect(page).toHaveURL(/\/allergies/);
  const dialog = page.getByRole('dialog', { name: 'Add allergy' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('radiogroup', { name: 'Category' }).getByRole('radio', { name: /Food/ })).toHaveAttribute('aria-checked', 'true');
  await page.screenshot({ path: path.join(OUT, 'hz38gw4-sheet.png') });
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  expect(app.writes.length).toBe(w0);
});
