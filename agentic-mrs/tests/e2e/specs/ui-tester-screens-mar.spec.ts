/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * README gallery "Consults & medicines" row (2026-12-20, episodes 1.7.4, bundle 7ae0db5b897d): four 390x844 light shots
 * as persona logins.
 *  consults        pharmacist: /consult/:uuid for a consult the doctor sent over REST (patient banner, Accept / Decline).
 *  medicines-due   nurse: chart > Medicines > Due with the safety strip (VERIFY32 fixture patient P).
 *  give-dose       nurse: Given sheet for Oxycodone 5mg (high-alert), scrolled to "Check the label" (nothing saved).
 *  mark-done       nurse: chart Orders after marking "Dressing change left forearm" done ("Done by" + other Mark done rows).
 * Data: fixtures from tests/e2e/tools/verify32_data.py setup g <run dir> (Synthea patients, synthetic orders); the consult
 * uuid is written to results/consult-created.jsonl for tools/verify31_cleanup.py; verify32_data.py cleanup undoes the rest.
 * Output: $SCREENS_DIR/personas/<name>.png. Run with --project=phone-390x844-light.
 */
import * as fs from 'fs';
import * as path from 'path';
import { randomUUID } from 'crypto';
import { request as pwRequest } from '@playwright/test';
import { REST, RUN_OUT, SPA, credentials, test, type Page } from '../fixtures';
import { append, go, newCtx } from './persona-lib';

// SEC[P3|PHI-AT-REST|SEC-0491]: writes screenshots into the repo (docs/); safe only on the Synthea dev stack
const OUT = path.resolve(__dirname, '..', '..', '..', process.env.SCREENS_DIR ?? 'tests/e2e/artifacts/screens-mar', 'personas');
const FX = JSON.parse(fs.readFileSync(path.join(RUN_OUT, 'fixtures-g.json'), 'utf8'));
const P = FX.P.uuid as string;
const PHARMACY = 'a9e1c072-0000-4000-8000-00000000001b';

async function snap(page: Page, name: string) {
  fs.mkdirSync(OUT, { recursive: true });
  await page.waitForTimeout(800);
  await page.screenshot({ path: path.join(OUT, `${name}.png`) });
  append('screens-mar.jsonl', { name, url: page.url() });
}
const sheet = (page: Page) => page.getByRole('dialog').filter({ has: page.getByTestId('dose-sheet') });

test.describe('consults & medicines gallery shots @screens-mar', () => {
  test('consults (pharmacist opens a consult)', async ({ browser }) => {
    const { user, pass } = credentials('login-doctor');
    const api = await pwRequest.newContext({ extraHTTPHeaders: { Authorization: 'Basic ' + Buffer.from(`${user}:${pass}`).toString('base64'), Accept: 'application/json' } });
    const uuid = randomUUID();
    const r = await api.post(`${REST}/agenticmrs/consult`, {
      data: { uuid, patient: P, visit: FX.P.visit, service: PHARMACY, urgency: 'URGENT', question: 'Please review the opioid dose and the amoxicillin allergy before the next round (synthetic).' },
    });
    append('consult-created.jsonl', { uuid, what: 'gallery consult', status: r.status() });
    await api.dispose();
    const { ctx, page } = await newCtx(browser, 'login-pharmacist');
    await go(page, `/consult/${uuid}`);
    await page.waitForTimeout(2500);
    await snap(page, 'consults');
    await ctx.close();
  });

  test('medicines-due, give-dose, mark-done (nurse)', async ({ browser }) => {
    const { ctx, page } = await newCtx(browser, 'login-nurse', { width: 390, height: 844 }, 'light', false);
    await page.goto(`${SPA}/patient/${P}/medicines?view=due`);
    await page.getByTestId('medicines-due').waitFor({ timeout: 30_000 });
    await page.waitForFunction(() => !document.querySelector('[data-testid="medicines-due"] [aria-busy="true"]'), undefined, { timeout: 20_000 }).catch(() => undefined);
    await page.waitForTimeout(2000);
    await snap(page, 'medicines-due');

    await page.getByRole('button', { name: 'Given: Oxycodone 5mg' }).first().click();
    await sheet(page).waitFor();
    await page.waitForTimeout(1200);
    await sheet(page).getByTestId('mar-label-step').scrollIntoViewIfNeeded().catch(() => undefined);
    await sheet(page).getByTestId('mar-label-step').evaluate((el) => el.scrollIntoView({ block: 'end' })).catch(() => undefined);
    await snap(page, 'give-dose');
    await sheet(page).getByRole('button', { name: 'Cancel' }).click().catch(() => undefined);

    await page.goto(`${SPA}/patient/${P}/orders`);
    await page.waitForTimeout(6000);
    const row = page.locator('li').filter({ hasText: 'Dressing change left forearm' }).first();
    await row.getByRole('button', { name: /^Mark .+ done$/ }).click();
    await page.getByText(/^Marked done\./).first().waitFor({ timeout: 15_000 }).catch(() => undefined);
    await page.waitForTimeout(1500);
    await page.reload(); // no toast over the header; the Done-by line comes from the server
    await page.waitForTimeout(6000);
    await row.evaluate((el) => el.scrollIntoView({ block: 'center' })).catch(() => undefined);
    await snap(page, 'mark-done');
    await ctx.close();
  });
});
