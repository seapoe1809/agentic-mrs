/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/** ui-tester VERIFY33 item 4 (BUG-0342): /agenticmrs/mar blocked while online on Due, ward Medicines and Tasks. */
import { SPA, test, type Page } from '../fixtures';
import { append } from './persona-lib';
import { CFG, MAR_RE, TAG, VP, ax, ctxFor, dueReady, failed, goDue, load, rec, saveBtn, sh, sheet, timing, toast } from './verify33-lib';

const FX = load(`fixtures-${TAG}.json`);
const S = load(`v33-${TAG}.json`).patients;
const P = FX.P.uuid as string;
const MIX = S.mix.uuid as string;
const HOW = VP[0] === 390 ? 'network error' : 'HTTP 500';
const hhmm = (ms: number) => new Date(ms).toISOString().slice(11, 16); // the browser runs in UTC
const notice = (page: Page) => page.getByRole('status').filter({ hasText: "Couldn't refresh." });
const only = (page: Page, re: RegExp) => page.route(re, (r) => (HOW === 'HTTP 500' ? r.fulfill({ status: 500, contentType: 'application/json', body: '{}' }) : r.abort('failed')));

test.describe(`VERIFY33 stale list ${CFG}`, () => {
  test.setTimeout(900_000);
  test('R Due, ward Medicines, Tasks', async ({ browser }) => {
    const run = async (screen: string, open: (p: Page) => Promise<void>, after: (x: Awaited<ReturnType<typeof ctxFor>>) => Promise<void>) => {
      const x = await ctxFor(browser, 'login-nurse', { location: FX.ward });
      await open(x.page);
      await x.page.waitForTimeout(1500);
      const before = await notice(x.page).count();
      await only(x.page, MAR_RE);
      const t0 = Date.now();
      const good = x.ok[x.ok.length - 1]?.at ?? 0;
      await notice(x.page).waitFor({ timeout: 80_000 }).catch(() => undefined);
      const s = Math.round((Date.now() - t0) / 1000);
      const txt = (await notice(x.page).innerText().catch(() => '')).replace(/\s+/g, ' ');
      const shown = txt.match(/last list from (\d\d:\d\d)/)?.[1];
      rec('R', `${screen}: warning within a refresh, with the time the list loaded (${HOW})`, before === 0 && Boolean(shown) && [hhmm(good), hhmm(good - 1500)].includes(shown!) && /Doses may have been given or become due since then\./.test(txt), { afterS: s, txt, loadedAt: hhmm(good) });
      await sh(x.page, `R-${screen.replace(/\W+/g, '-')}`);
      await ax(x.page, 'R', `${screen} with the warning`);
      const btn = notice(x.page).getByRole('button', { name: 'Try again' });
      const box = await btn.boundingBox();
      await btn.click();
      await x.page.waitForTimeout(2500);
      const still = (await notice(x.page).innerText().catch(() => '')).replace(/\s+/g, ' ');
      rec('R', `${screen}: Try again while still blocked keeps the warning and its time; button >= 48 px`, still.includes(`last list from ${shown}`) && (box?.height ?? 0) >= 48, { still: still.slice(0, 120), h: box?.height });
      await after(x);
      await x.ctx.close();
    };
    const clears = async (x: Awaited<ReturnType<typeof ctxFor>>, screen: string) => {
      await x.page.unroute(MAR_RE);
      const n = x.ok.length;
      await notice(x.page).getByRole('button', { name: 'Try again' }).click();
      await notice(x.page).waitFor({ state: 'detached', timeout: 15_000 }).catch(() => undefined);
      rec('R', `${screen}: Try again clears the warning once unblocked`, (await notice(x.page).count()) === 0 && x.ok.length > n, { newAnswers: x.ok.length - n });
    };
    const record = async (x: Awaited<ReturnType<typeof ctxFor>>, screen: string, drug: string) => {
      await x.page.getByRole('button', { name: `Given: ${drug}`, exact: true }).first().click();
      await sheet(x.page).waitFor();
      await timing(x.page);
      await saveBtn(x.page).click();
      const t = await toast(x.page, new RegExp(`^Recorded: ${drug} given at`));
      rec('R', `${screen}: a dose can still be recorded`, Boolean(t) && x.saves[x.saves.length - 1]?.status === 201, t);
    };
    const fromList = async (x: Awaited<ReturnType<typeof ctxFor>>, screen: string, drug: string) => {
      // the list read stays blocked; the patient's own read works again
      await x.page.unroute(MAR_RE);
      await only(x.page, /\/agenticmrs\/mar\?(?!.*patient=)/);
      await x.page.getByRole('button', { name: new RegExp(`^Open medicines due for .*${S.mix.name}`) }).click();
      await dueReady(x.page);
      await record(x, `${screen} (row of the old list → Due)`, drug);
      await x.page.goBack();
      await x.page.waitForTimeout(3000);
      if (screen === 'ward Medicines') { // the ward opens on Patients again
        await x.page.getByRole('button', { name: /^Medicines/ }).or(x.page.getByRole('tab', { name: /^Medicines/ })).or(x.page.getByRole('radio', { name: /^Medicines/ })).first().click().catch(() => undefined);
        await notice(x.page).waitFor({ timeout: 70_000 }).catch(() => undefined);
      }
      const back = (await notice(x.page).innerText().catch(() => '')).replace(/\s+/g, ' ');
      append('v33.jsonl', { cfg: CFG, flow: 'R', check: `${screen}: back on the list, still blocked`, pass: true, detail: { info: true, back } });
      await x.page.unroute(/\/agenticmrs\/mar\?(?!.*patient=)/);
      if (await notice(x.page).count()) await clears(x, screen);
      else rec('R', `${screen}: Try again clears the warning once unblocked`, false, 'no notice after coming back');
    };
    await run('Due', (p) => goDue(p, MIX), async (x) => {
      await record(x, 'Due, list still blocked', 'Amlodipine 5mg');
      await x.page.waitForTimeout(3000);
      // the list cannot refresh, so the given dose still has its button: the server must refuse a second one
      const again = x.page.getByRole('button', { name: 'Given: Amlodipine 5mg', exact: true }).first();
      if (await again.isVisible().catch(() => false)) {
        const warn = await notice(x.page).count();
        await again.click();
        await sheet(x.page).waitFor();
        await timing(x.page);
        const n = x.saves.length;
        await saveBtn(x.page).click();
        for (let i = 0; i < 40 && x.saves.length === n; i++) await x.page.waitForTimeout(250);
        const s = x.saves[x.saves.length - 1];
        rec('R', 'Due, list still blocked: a second Given for the same slot is refused (duplicate), warning still up', s?.code === 'agenticmrs.mar.duplicate' && warn === 1, { s, warn });
        await sh(x.page, 'R-Due-duplicate');
      } else {
        rec('R', 'Due, list still blocked: the given dose has no button any more', true, '');
      }
      await clears(x, 'Due');
    });
    await run('ward Medicines', async (p) => {
      await p.goto(`${SPA}/ward/${FX.ward}`);
      const chip = p.getByRole('button', { name: /^Medicines/ }).or(p.getByRole('tab', { name: /^Medicines/ })).or(p.getByRole('radio', { name: /^Medicines/ })).first();
      await chip.click({ timeout: 30_000 });
      await p.getByRole('button', { name: /^Open medicines due for/ }).first().waitFor({ timeout: 20_000 });
    }, (x) => fromList(x, 'ward Medicines', 'Esomeprazole 20mg'));
    await run('Tasks', async (p) => {
      await p.goto(`${SPA}/tasks`);
      await p.getByRole('button', { name: /^Open medicines due for/ }).first().waitFor({ timeout: 30_000 });
    }, (x) => fromList(x, 'Tasks', 'Acetaminophen 325 mg'));
    void P;
  });
  test.afterAll(() => append('v33-summary.jsonl', { spec: 'stale', cfg: CFG, failures: failed() }));
});
