/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/** ui-tester VERIFY44 probe (read only, nothing signed): doctor New order › Amoxicillin 500mg › dose 500 with the prefilled unit -> Review: any dose warning? */
import * as fs from 'fs';
import * as path from 'path';
import { RUN_OUT, SPA, test } from '../fixtures';
import { ctxFor, rec, sh } from './verify33-lib';

const F = JSON.parse(fs.readFileSync(path.join(RUN_OUT, `v43-${process.env.V43_TAG ?? 'w390'}.json`), 'utf8'));
test('probe Amoxicillin 500mg dose 500 with prefilled unit', async ({ browser }) => {
  test.setTimeout(240_000);
  const s = await ctxFor(browser, 'login-doctor');
  const p = s.page;
  const posts: Array<string> = [];
  p.on('request', (r) => { if (r.method() === 'POST' && /\/ws\/rest\/v1\/(encounter|order)/.test(r.url())) posts.push(r.url()); });
  await p.goto(`${SPA}/patient/${F.P.uuid}/orders/new`);
  await p.getByRole('radio', { name: 'Meds' }).click({ timeout: 45_000 });
  await p.getByRole('searchbox', { name: 'Search medicines' }).fill('Amoxicillin 500');
  const opts = await p.getByRole('radio', { name: /^Amoxicillin 500mg/ }).allInnerTexts();
  await p.getByRole('radio', { name: /^Amoxicillin 500mg/ }).first().click();
  await p.waitForTimeout(1500);
  const unit = (await p.getByRole('group', { name: 'Unit' }).first().getByRole('button', { pressed: true }).allInnerTexts()).join(' ');
  await p.getByLabel('Dose', { exact: true }).fill('500');
  const g = async (name: string, re: RegExp) => { const b = p.getByRole('group', { name }).first().getByRole('button', { name: re }).first(); if (await b.isVisible().catch(() => false)) await b.click(); };
  await g('How often', /(Thrice daily|Three times|TID)/i);
  await g('For how long', /^5 days$/);
  await p.waitForTimeout(800);
  const form = (await p.locator('main').innerText()).replace(/\s+/g, ' ');
  await sh(p, 'V44-PROBE-amox-500-tablet-form');
  const rv = p.getByRole('button', { name: /^Review (order|\d+ orders?)$/ }).first();
  let review = '';
  if (await rv.isEnabled().catch(() => false)) { await rv.click(); await p.waitForTimeout(2000); review = (await p.locator('main').innerText()).replace(/\s+/g, ' '); }
  await sh(p, 'V44-PROBE-amox-500-tablet-review');
  rec('V44-PROBE', 'Amoxicillin 500mg: prefilled unit; dose 500 -> any warning on the form / review (nothing signed)', true, { opts, unit, warnForm: (form.match(/[^.]*(high|exceed|maximum|check the dose|unusual|too)[^.]*\./gi) ?? []).slice(0, 5), review: review.slice(0, 700), posts });
  await s.ctx.close();
});
