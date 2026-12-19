/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// Maintained spec (TASK-0068): was ui-tester-verify21-discover.spec.ts. Output: tests/e2e/artifacts/$E2E_RUN (default latest), see fixtures RUN_OUT.
/**
 * ui-tester VERIFY21 discovery (read-only): dumps the visible controls of every screen for one login, so the button
 * matrix probes (ui-tester-verify21.spec.ts) can be written against real labels. V21_LOGIN = personas.json key.
 */
import { test } from '../fixtures';
import { GIGI, SHAMIKA, controls, go, newCtx, write } from './persona-lib';

const LOGIN = process.env.V21_LOGIN ?? 'login-super_admin';
const P = process.env.V21_PATIENT ?? SHAMIKA;
const ROUTES = [
  '/today', '/patients', '/queue', '/queue/manage', '/lab', '/dispensing', '/ward', '/more', '/messages',
  `/patient/${P}/summary`, `/patient/${P}/vitals`, `/patient/${P}/results`, `/patient/${P}/orders`, `/patient/${P}/orders/new`,
  `/patient/${P}/notes`, `/patient/${P}/notes/new`, `/patient/${P}/appointments`, `/patient/${P}/allergies`, `/patient/${P}/problems`,
  `/patient/${P}/medicines`, `/patient/${P}/programs`, `/patient/${P}/records`, `/patient/${P}/immunizations`, `/patient/${P}/forms`,
  `/patient/${P}/checkout`, `/patient/${P}/visits`, `/patient/${GIGI}/summary`,
];

test('discover controls', async ({ browser }) => {
  test.setTimeout(600_000);
  const { ctx, page, aborted } = await newCtx(browser, LOGIN);
  const dump: Record<string, unknown> = {};
  for (const r of ROUTES) {
    await go(page, r);
    dump[r] = { url: page.url(), controls: await controls(page) };
    if (r === '/today' || r.endsWith('/summary')) {
      const btn = page.getByTestId('menu-button');
      if (await btn.isVisible().catch(() => false)) {
        await btn.click();
        await page.waitForTimeout(800);
        dump[`${r} [menu]`] = await controls(page);
        await page.keyboard.press('Escape');
        await page.waitForTimeout(400);
      }
    }
  }
  dump.aborted = aborted;
  write(`discover-${LOGIN}${process.env.V21_PATIENT ? '-' + P.slice(0, 4) : ''}.json`, dump);
  await ctx.close();
});

const RAMON = '0ceb91f9-6246-44d9-a80c-503588e65f9d'; // Synthea, allergy + family + record + active visit
const DMHTN = 'cac64717-ad19-4485-a50d-519f95e886c2'; // generated scenario patient, 2 programs + records
const DRILL: Array<[string, RegExp]> = [
  [`/patient/${SHAMIKA}/summary`, /^Actions for Lasix/],
  [`/patient/${SHAMIKA}/summary`, /^Photo and details of/],
  [`/patient/${SHAMIKA}/medicines`, /^Actions for Lasix/],
  [`/patient/${SHAMIKA}/problems`, /^Open Hyperglycaemia/],
  [`/patient/${RAMON}/summary`, /^Record vitals$/],
  [`/patient/${RAMON}/allergies`, /./],
  [`/patient/${RAMON}/records`, /./],
  [`/patient/${DMHTN}/programs`, /./],
  [`/patient/${DMHTN}/records`, /^Open /],
  [`/patient/${GIGI}/checkout`, /./],
  [`/patient/${SHAMIKA}/orders/new`, /^Refer$/],
  [`/patient/${SHAMIKA}/orders/new`, /^Labs$/],
  [`/patient/${SHAMIKA}/vitals`, /Custom/],
  ['/lab', /^Open Serum potassium/],
  ['/lab', /^In progress/],
  ['/dispensing', /^Open /],
  ['/ward', /^Open Inpatient Ward/],
  ['/ward', /^Open Ward 1/],
  ['/more', /^Outpatient Clinic$/],
  ['/queue/manage', /^Edit Test$/],
];

test('drill controls', async ({ browser }) => {
  test.setTimeout(900_000);
  const { ctx, page, aborted } = await newCtx(browser, LOGIN);
  const dump: Record<string, unknown> = {};
  for (const [r, re] of DRILL) {
    await go(page, r);
    const before = await controls(page);
    const target = page.getByRole('button', { name: re }).or(page.getByRole('link', { name: re })).or(page.getByRole('tab', { name: re })).first();
    let clicked = 'none';
    if (re.source !== '.' && (await target.count())) {
      clicked = (await target.textContent().catch(() => '')) ?? '';
      await target.click().catch((e) => (clicked += ' ERR ' + String(e).slice(0, 80)));
      await page.waitForTimeout(1500);
    }
    const after = await controls(page);
    const bn = new Set(before.map((c) => c.name));
    dump[`${r} :: ${re.source}`] = { clicked, url: page.url(), all: before.map((c) => c.name), added: after.filter((c) => !bn.has(c.name)).map((c) => `${c.name}${c.disabled ? ' (disabled)' : ''}`) };
  }
  dump.aborted = aborted;
  write(`drill-${LOGIN}.json`, dump);
  await ctx.close();
});

test('messages screen per login', async ({ browser }) => {
  for (const key of (process.env.V21_MSG ?? 'login-lab_tech,login-clerk').split(',')) {
    const { ctx, page } = await newCtx(browser, key);
    await go(page, '/messages');
    await page.waitForTimeout(4000);
    const txt = (await page.locator('body').innerText()).replace(/\s+/g, ' ').slice(0, 400);
    const { shot } = await import('./persona-lib');
    write(`messages-${key}.json`, { url: page.url(), txt, shot: await shot(page, `${key}-messages`) });
    await ctx.close();
  }
});
