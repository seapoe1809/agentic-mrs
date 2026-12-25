/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/** ui-tester VERIFY33 item 3 (BUG-0341): a child's weight age on the strip, in the dose sheet and on the server. */
import { test } from '../fixtures';
import { append } from './persona-lib';
import { CFG, TAG, ax, ctxFor, failed, get, goDue, load, rec, saveBtn, sh, sheet, timing, toast } from './verify33-lib';

const S = load(`v33-${TAG}.json`).patients;
// expected by the rule: 30 days from 1 year, 7 days under 1 year (elapsed time)
const CASES: Array<[string, 'old' | 'fresh' | 'none', number]> = [['kid45d', 'old', 30], ['kid30d2h', 'old', 30], ['kid10d', 'fresh', 30], ['kidNone', 'none', 30], ['inf8d', 'old', 7], ['inf29d', 'old', 7], ['inf5d', 'fresh', 7]];

test(`VERIFY33 child weight ${CFG}`, async ({ browser }) => {
  test.setTimeout(900_000);
  const { ctx, page, saves } = await ctxFor(browser, 'login-nurse');
  for (const [key, want, max] of CASES) {
    const p = S[key];
    await goDue(page, p.uuid);
    await page.waitForFunction(() => !/Loading/.test((document.querySelector('[data-testid="mar-safety-strip"]') as HTMLElement)?.innerText ?? ''), undefined, { timeout: 15_000 }).catch(() => undefined);
    const strip = (await page.getByTestId('mar-safety-strip').innerText()).replace(/\s+/g, ' ');
    const s: string = /Weight [\d.]+ kg · \d+ days old .*Weigh the child before weight-based doses/.test(strip) ? 'old' : /No weight recorded\. Weigh the child/.test(strip) ? 'none' : /Weight [\d.]+ kg/.test(strip) ? 'fresh' : '?';
    await sh(page, `P-${key}-strip`);
    // ordinary medicine: the server asks for a reason when there is no usable weight
    await page.getByRole('button', { name: 'Given: Acetaminophen 325 mg' }).first().click();
    await sheet(page).waitFor();
    await sheet(page).getByTestId('paeds-weight').waitFor({ timeout: 10_000 }).catch(() => undefined);
    await page.waitForTimeout(500);
    const pw = (await sheet(page).getByTestId('paeds-weight').innerText().catch(() => '')).replace(/\s+/g, ' ');
    const w = /No weight/i.test(pw) ? 'none' : /old/i.test(pw) ? 'old' : /[\d.]+ kg/.test(pw) ? 'fresh' : '?';
    await sh(page, `P-${key}-sheet`);
    if (key === 'inf8d') await ax(page, 'P', 'infant dose sheet');
    await timing(page);
    const before = saves.length;
    await saveBtn(page).click();
    for (let i = 0; i < 40 && saves.length === before; i++) await page.waitForTimeout(250);
    await page.waitForTimeout(700);
    const sv = saves[saves.length - 1];
    const server = sv.status === 201 ? 'fresh' : /older than/.test(sv.message ?? '') ? 'old' : /No weight/.test(sv.message ?? '') ? 'none' : `? ${sv.status} ${sv.message}`;
    const daysOk = server !== 'old' || new RegExp(`older than ${max} days`).test(sv.message);
    rec('P', `${key} (weight ${p.weight ? `${Math.round(p.weight.ageHours / 2.4) / 10} days old` : 'missing'}): strip, sheet and server all "${want}"`, s === want && w === want && server === want && daysOk && saves.length === before + 1, { strip, sheet: pw, server: { status: sv.status, code: sv.code, message: sv.message } });
    if (sv.status !== 201) {
      await sheet(page).getByRole('button', { name: 'Cancel' }).click();
      await page.waitForTimeout(500);
    } else {
      await toast(page, /^Recorded: Acetaminophen/);
    }
    // high-alert medicine: refused outright without a usable weight, accepted with one
    await page.getByRole('button', { name: 'Given: Oxycodone', exact: true }).first().click();
    await sheet(page).waitFor();
    await timing(page);
    await sheet(page).getByRole('button', { name: 'Skip the photo' }).click();
    await sheet(page).getByRole('button', { name: 'Label damaged', exact: true }).click();
    const b2 = saves.length;
    await saveBtn(page).click();
    for (let i = 0; i < 40 && saves.length === b2; i++) await page.waitForTimeout(250);
    await page.waitForTimeout(700);
    const ha = saves[saves.length - 1];
    const kd = await get(`agenticmrs/mar?patient=${p.uuid}`);
    const stored = (kd.results ?? []).find((x: any) => x.order === p.orders.oxy)?.records?.length ?? 0;
    rec('P', `${key}: high-alert dose ${want === 'fresh' ? 'saved' : 'refused, nothing stored'}`, want === 'fresh' ? ha.status === 201 && stored === 1 : ha.status === 400 && ha.code === 'agenticmrs.mar.paediatricWeight' && stored === 0, { status: ha.status, code: ha.code, message: ha.message, stored });
  }
  append('v33-summary.jsonl', { spec: 'paeds', cfg: CFG, failures: failed() });
  await ctx.close();
});
