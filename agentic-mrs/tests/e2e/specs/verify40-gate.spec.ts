/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * ui-tester VERIFY40 (TASK-0077, roles v12): who sees Settings › Credentialing. Every login of personas/personas.json signs in on the
 * phone. With View Credentials (super_admin, persona-clinicadmin = Organizational: System Administrator; persona-sysadmin = System
 * Developer, which passes every privilege check by design, spec "Persona and access"): the row with the badge, and both routes
 * load. Everyone else: no row, the routes say "Not available for your role.", and the session sends NO credentialing request
 * (no staff PII is asked for). REST 403 for the same logins: verify40_data.py rest. Env: V40_TAG, V33_VP, V33_THEME.
 */
import { PERSONAS, SPA, test } from '../fixtures';
import { CFG, ax, ctxFor, failed, load, rec, sh } from './verify33-lib';

const F = load(`v40-${process.env.V40_TAG ?? 'c390'}.json`);
// VERIFY43: roles v13 (TASK-0086) gives Organizational: Credentialer View + Manage Credentials
const ALLOWED = new Set(['login-super_admin', 'clinicadmin', 'sysadmin', 'login-credentialer']);

test.describe(`VERIFY40 credentialing gate ${CFG}`, () => {
  test.setTimeout(900_000);
  test('G every persona login: Settings row, routes, no credentialing request without the privilege', async ({ browser }) => {
    for (const p of PERSONAS) {
      const want = ALLOWED.has(p.key);
      let c: Awaited<ReturnType<typeof ctxFor>>;
      try {
        c = await ctxFor(browser, p.key);
      } catch (e) {
        rec('V40-G', `${p.key}: signs in`, false, String(e).slice(0, 200));
        continue;
      }
      const reqs: Array<string> = [];
      c.page.on('request', (r) => { if (/\/agenticmrs\/credentialing\//.test(r.url())) reqs.push(`${r.method()} ${r.url().split('/credentialing/')[1]}`); });
      await c.page.goto(`${SPA}/settings`);
      await c.page.waitForLoadState('networkidle').catch(() => undefined);
      await c.page.waitForTimeout(3000);
      const url1 = c.page.url().replace(/^.*\/spa/, '');
      const row = c.page.getByRole('button', { name: /^Credentialing/ });
      const n = await row.count();
      const aria = n ? await row.first().getAttribute('aria-label') : null;
      const head = await c.page.getByRole('heading', { name: 'Staff administration' }).count();
      await sh(c.page, `V40-G-${p.key}-settings`);
      if (p.key === 'clinicadmin' || p.key === 'noaccess' || p.key === 'login-nurse') await ax(c.page, 'V40-G', `${p.key} Settings`);
      const reqSettings = [...reqs];
      await c.page.goto(`${SPA}/settings/credentialing`);
      await c.page.waitForTimeout(3500);
      const homeTxt = (await c.page.locator('main').first().innerText().catch(() => '')).replace(/\s+/g, ' ');
      const url2 = c.page.url().replace(/^.*\/spa/, '');
      await c.page.goto(`${SPA}/settings/credentialing/${F.A.provider}`);
      await c.page.waitForTimeout(3500);
      const detTxt = (await c.page.locator('main').first().innerText().catch(() => '')).replace(/\s+/g, ' ');
      const url3 = c.page.url().replace(/^.*\/spa/, '');
      await sh(c.page, `V40-G-${p.key}-detail-route`);
      if (p.key === 'noaccess' || p.key === 'login-nurse') await ax(c.page, 'V40-G', `${p.key} credentialing route (refused)`);
      const pii = /Test Alerts-Forty|TEST-POL-004041|AMRS-V40A/.test(homeTxt + detTxt);
      const detail = { roles: p.roles, rows: n, aria, head, url1, url2, url3, reqSettings, reqs, home: homeTxt.slice(0, 160), det: detTxt.slice(0, 160) };
      if (want) {
        rec('V40-G', `${p.key}: Settings › Staff administration › Credentialing with the badge; home + staff detail load`,
          n === 1 && head === 1 && /^Credentialing, \d+ due for renewal$/.test(aria ?? '') && /Due for renewal/.test(homeTxt) && detTxt.includes(F.A.identifier) && reqSettings.some((x) => x.startsWith('GET alerts')), detail);
      } else {
        const refused = (t: string, u: string) => t.includes('Not available for your role.') || t.includes("You don't have access to this app") || !/\/settings\/credentialing/.test(u);
        rec('V40-G', `${p.key}: no Credentialing row, routes refused ("Not available for your role." or sent away), no credentialing request, no staff data`,
          n === 0 && head === 0 && refused(homeTxt, url2) && refused(detTxt, url3) && reqs.length === 0 && !pii, detail);
      }
      await c.ctx.close();
    }
  });
  test.afterAll(() => console.log(`VERIFY40 gate failures: ${failed()}`));
});
