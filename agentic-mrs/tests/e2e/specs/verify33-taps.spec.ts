/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/** ui-tester VERIFY33 item 1 (BUG-0340): taps counted by the browser (trusted pointerdown), who sees the row, counts against Due. */
import * as path from 'path';
import { RUN_OUT, SPA, test, type Page } from '../fixtures';
import { append } from './persona-lib';
import { CFG, TAG, ax, ctxFor, dueReady, failed, get, goDue, line, load, rec, row, saveBtn, sh, sheet, summary, taps, timing, timeline, toast, zero } from './verify33-lib';

const FX = load(`fixtures-${process.env.V33_J ?? TAG}.json`); // V33_J: a fresh journey patient for a re-run
const S = load(`v33-${TAG}.json`).patients;
const P = FX.P.uuid as string;
const btn = (page: Page, name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' }).first();

test.describe(`VERIFY33 taps ${CFG}`, () => {
  test.setTimeout(900_000);

  test('J journeys, real taps from the summary', async ({ browser }) => {
    const { ctx, page, saves } = await ctxFor(browser, 'login-nurse');
    const done = async (journey: string, spec: number, saved: string, extra = 0) => {
      const n = (await taps(page)) + extra;
      append('v33-taps.jsonl', { cfg: CFG, journey, taps: n, spec, cameraShutterAdded: extra, saved });
      rec('J', `${journey}: ${n} taps (spec ${spec})`, n === spec && Boolean(saved), { saved, last: saves[saves.length - 1] });
      await page.waitForTimeout(600);
    };
    const start = async () => {
      await summary(page, P);
      await page.waitForTimeout(1200);
      await zero(page);
      await row(page).click();
      await dueReady(page);
    };
    const photo = async (file: string) => {
      const fc = page.waitForEvent('filechooser', { timeout: 10_000 });
      await sheet(page).getByRole('button', { name: /^Check the label|^Retake photo$/ }).first().click();
      await (await fc).setFiles(path.join(RUN_OUT, 'labels', file));
      await page.waitForFunction(() => !/Reading the label/.test(document.querySelector('[data-testid="mar-label-step"]')?.textContent ?? ''), undefined, { timeout: 70_000 });
    };
    await summary(page, P);
    await page.waitForTimeout(2500);
    const box = await row(page).boundingBox();
    rec('J', 'row height >= 48 px', Boolean(box) && box!.height >= 48, box);
    await sh(page, 'J-summary');
    await ax(page, 'J', 'summary');
    await zero(page);
    await row(page).click();
    await dueReady(page);
    const url = page.url();
    const seg = page.getByRole('button', { name: 'Due', exact: true }).or(page.getByRole('radio', { name: 'Due', exact: true })).first();
    rec('J', 'summary → Medicines › Due', (await taps(page)) === 1 && /medicines\?view=due/.test(url), { taps: await taps(page), url: url.replace(/^.*\/spa/, ''), due: await seg.evaluate((e: any) => e.getAttribute('aria-pressed') ?? e.checked ?? e.getAttribute('aria-checked')).catch(() => null) });

    await start();
    await btn(page, 'Given: Acetaminophen 325 mg').click();
    const t1 = await sheet(page).getByTestId('mar-timing').innerText().catch(() => '');
    await saveBtn(page).click();
    await done('Give one due dose', 3, (await toast(page, /^Recorded: Acetaminophen 325 mg given at/)) || t1);

    await start();
    await btn(page, 'Given: Metformin 1000mg').click();
    await sheet(page).getByRole('button', { name: 'Busy with another patient' }).click();
    await saveBtn(page).click();
    await done('Late dose', 4, await toast(page, /^Recorded: Metformin 1000mg given at/));

    await start();
    await btn(page, 'Not given: Metformin Co 500mg').click();
    await sheet(page).getByRole('button', { name: 'Patient refused', exact: true }).click();
    await saveBtn(page).click();
    await done('Not given', 4, await toast(page, /^Recorded: Metformin Co 500mg not given/));

    await start();
    await btn(page, 'Not given: Vitamin C Co 500mg').click();
    await sheet(page).getByRole('button', { name: 'Held (clinical decision) instead' }).click();
    await sheet(page).getByRole('button', { name: 'Prescriber asked to hold', exact: true }).click();
    await saveBtn(page).click();
    await done('Held', 5, await toast(page, /^Recorded: Vitamin C Co 500mg held/));

    await start();
    await btn(page, 'Given: Amoxicillin 500mg').click();
    await sheet(page).getByRole('button', { name: 'Will monitor', exact: true }).click();
    await saveBtn(page).click();
    await done('Allergy match', 4, await toast(page, /^Recorded: Amoxicillin 500mg given at/));

    await start();
    await btn(page, 'Give: Paracetamol 500mg').click();
    await sheet(page).getByRole('button', { name: 'pain', exact: true }).click();
    await saveBtn(page).click();
    await done('As needed', 4, await toast(page, /^Recorded: Paracetamol 500mg given at/));

    await start();
    await btn(page, 'Given: Oxycodone 5mg').click();
    await photo('oxycodone-5mg.png');
    await saveBtn(page).click();
    await done('High-alert, label photo (+ OS confirm not counted)', 5, await toast(page, /^Recorded: Oxycodone 5mg given at/), 1);

    await start();
    await btn(page, 'Given: Tramadol 50mg').click();
    await photo('trazodone-50mg.png');
    await saveBtn(page).click();
    await btn(page, "I checked, it's correct").click();
    await page.keyboard.type('Pharmacy confirmed the box is tramadol (test)');
    await saveBtn(page).click();
    await done('High-alert, mismatch resolved', 7, await toast(page, /^Recorded: Tramadol 50mg given at/), 1);

    // two records to correct: the overdue Lisinopril slot (its next slot stays due), then a second phone without the Undo window
    await start();
    await btn(page, 'Given: Lisinopril 10 mg').click();
    await timing(page);
    await saveBtn(page).click();
    const l = await toast(page, /^Recorded: Lisinopril 10 mg given at/);
    rec('J', 'Lisinopril overdue slot recorded for the correction journeys', Boolean(l), l);
    await ctx.close();

    const B = await ctxFor(browser, 'login-nurse');
    // the colleague's phone, in the same minute: the dose history must show the dose just recorded
    const lisRow = () => B.page.locator('[data-testid="medicines-due"] li').filter({ hasText: /^Lisinopril 10 mg/ }).filter({ has: B.page.getByRole('button', { name: /^Given:/ }) }).first().getByRole('button').first();
    await goDue(B.page, P);
    await lisRow().click();
    await B.page.waitForTimeout(3000);
    const h = (await B.page.getByRole('dialog').innerText()).replace(/\s+/g, ' ');
    const rc = ((await get(`agenticmrs/mar?patient=${P}`)).results ?? []).find((x: any) => x.drug?.display === 'Lisinopril 10 mg')?.records?.[0];
    rec('H', 'second phone, dose history right after a dose: lists it', /Given/.test(h) && !/No doses recorded/.test(h), { h, server: rc, openedAt: new Date().toISOString() });
    await sh(B.page, 'H-history-same-minute');
    await B.page.waitForTimeout(65_000);
    const eie = async (journey: string, spec: number, path2: () => Promise<void>, drug: string) => {
      await summary(B.page, P);
      await B.page.waitForTimeout(1200);
      await zero(B.page);
      await row(B.page).click();
      await dueReady(B.page);
      await path2();
      const es = B.page.getByRole('dialog').filter({ hasText: 'Entered in error?' });
      await es.getByRole('button', { name: 'Recorded twice', exact: true }).click();
      const q = es.getByRole('button', { name: 'No', exact: true });
      const asked = await q.isVisible().catch(() => false);
      if (asked) await q.click();
      await es.getByRole('button', { name: 'Mark as entered in error' }).click();
      const t = await toast(B.page, new RegExp(`^Marked as entered in error: ${drug}`));
      const n = await taps(B.page);
      append('v33-taps.jsonl', { cfg: CFG, journey, taps: n, spec, saved: t });
      rec('J', `${journey}: ${n} taps (spec ${spec})`, n === spec && Boolean(t), { t, asked });
      await B.page.waitForTimeout(1000);
    };
    await eie('Entered in error, Given record, from a due row', 6, async () => {
      await lisRow().click();
      await B.page.getByRole('dialog').getByRole('button', { name: /^Entered in error: / }).first().click();
    }, 'Lisinopril 10 mg');
    await eie('Entered in error, Given record, from Given and recorded', 6, async () => {
      await B.page.getByRole('button', { name: /^Show given and recorded/ }).click();
      await B.page.getByRole('button', { name: /^Entered in error: Acetaminophen 325 mg/ }).first().click();
    }, 'Acetaminophen 325 mg');
    await eie('Entered in error, Not given record, from Given and recorded', 5, async () => {
      await B.page.getByRole('button', { name: /^Show given and recorded/ }).click();
      await B.page.getByRole('button', { name: /^Entered in error: Metformin Co 500mg/ }).first().click();
    }, 'Metformin Co 500mg');
    await B.ctx.close();
  });

  test('W who sees the row', async ({ browser }) => {
    for (const [login, want] of [['login-nurse', true], ['login-doctor', true], ['login-midlevel', true], ['login-super_admin', true], ['login-pharmacist', false], ['login-lab_tech', false], ['login-clerk', false]] as Array<[string, boolean]>) {
      const { ctx, page, mar } = await ctxFor(browser, login);
      await page.goto(`${SPA}/patient/${S.mix.uuid}/summary`);
      await page.getByText(S.mix.name.split(' ')[1]).first().waitFor({ timeout: 30_000 }).catch(() => undefined);
      await page.waitForTimeout(12_000);
      const n = await row(page).count();
      const ever = (await timeline(page)).filter((x) => x.text !== '(no row)');
      const named = await page.getByText(S.mix.name.split(' ')[1]).first().isVisible().catch(() => false);
      const gated = login === 'login-lab_tech' && !/\/patient\//.test(page.url()); // lab techs have no chart: the app sends them to Laboratory
      rec('W', `${login}: ${want ? 'row shown' : 'no row (ever) and no /agenticmrs/mar request from the summary'}`, (named || gated) && (want ? n === 1 && mar.length > 0 : n === 0 && ever.length === 0 && mar.length === 0), { rows: n, everSeen: ever.length, marRequests: mar.length, chartOpen: named, url: page.url().replace(/^.*\/spa/, '') });
      await sh(page, `W-${login}`);
      await ctx.close();
    }
    for (const slow of [false, true]) {
      const { ctx, page, mar } = await ctxFor(browser, 'login-nurse');
      if (slow) {
        await page.route(/\/ws\/(fhir2\/R4\/Patient|rest\/v1\/patient)\/[0-9a-f-]{36}/, async (r) => { await new Promise((f) => setTimeout(f, 5000)); await r.continue().catch(() => undefined); });
      }
      await page.goto(`${SPA}/patient/${S.dead.uuid}/summary`);
      await page.waitForTimeout(slow ? 25_000 : 14_000);
      const ever = (await timeline(page)).filter((x) => x.text !== '(no row)');
      const words = (await page.locator('body').innerText()).match(/[^\n]*(deceased|died)[^\n]*/i)?.[0] ?? '';
      rec('W', `deceased patient, nurse${slow ? ', patient read 5 s slow' : ''}: no row, no request`, (await row(page).count()) === 0 && ever.length === 0 && mar.length === 0 && Boolean(words), { ever, marRequests: mar.length, words });
      await sh(page, `W-deceased${slow ? '-slow' : ''}`);
      await ctx.close();
    }
  });

  test('N counts against the Due screen', async ({ browser }) => {
    const { ctx, page } = await ctxFor(browser, 'login-nurse');
    for (const [key, p] of [['none', S.none.uuid], ['stat', S.stat.uuid], ['mix', S.mix.uuid], ['ward patient', P]] as Array<[string, string]>) {
      await summary(page, p);
      await page.waitForFunction(() => !/Checking doses/.test(document.querySelector('#amrs-medicines-due')?.textContent ?? 'Checking doses'), undefined, { timeout: 30_000 }).catch(() => undefined);
      const text = await line(page);
      const num = (re: RegExp) => Number(text.match(re)?.[1] ?? 0);
      const r = { due: num(/(\d+) due/), overdue: num(/(\d+) overdue/), oneTime: num(/(\d+) one-time/), nst: num(/(\d+) no set times/) };
      if (key === 'stat' || key === 'mix') await sh(page, `N-${key}-summary`);
      await row(page).click();
      await dueReady(page);
      await page.waitForTimeout(500);
      const rows = (group: string) => page.getByRole('list', { name: group, exact: true }).locator(':scope > li').allInnerTexts();
      const over = await rows('Overdue');
      const now = await rows('Due now');
      const one = await rows('One-time / STAT');
      const nst = now.filter((x) => /No set times/.test(x)).length;
      const s = { overdue: over.length, dueNow: now.length - nst, oneTime: one.length, nst };
      const api = (await get(`agenticmrs/mar?patient=${p}`)).counts;
      const nothing = s.overdue + s.dueNow + s.oneTime + s.nst === 0;
      // a STAT dose inside the server's own 12 h period is in "n due" (counts) and in the One-time group on Due
      const total = r.due + r.oneTime + r.nst === s.overdue + s.dueNow + s.oneTime + s.nst;
      rec('N', `${key}: row "${text}" = Due screen`, total && r.nst === s.nst && (nothing ? text === 'No doses due now.' : text !== 'No doses due now.') && r.overdue >= s.overdue, { row: r, dueScreen: s, api });
      // VERIFY34 (1.7.6, BUG-0356): the period now looks back late_entry_max_hours (24 h), so a 14 h old STAT is inside it: "1 due · 1 overdue"
      if (key === 'stat') rec('N', 'STAT older than 12 h, never given: counted (1 one-time, or 1 due · 1 overdue inside the 24 h period), One-time group lists it', ['1 one-time', '1 due · 1 overdue'].includes(text) && one.length === 1, { text, one });
      await sh(page, `N-${key}-due`);
    }
    await ctx.close();
  });

  test.afterAll(() => append('v33-summary.jsonl', { spec: 'taps', cfg: CFG, failures: failed() }));
});
