/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * ui-tester VERIFY40 (bundle 0d2b5d03cc36): TASK-0074 "Tap budgets 2026-12-24" re-measured on the live system, real taps (trusted
 * pointerdown) from the chart summary's Medicines due row. Copy of verify33-taps.spec.ts J with the new paths:
 *  - Held: Not given → a Held reason under "Or held (clinical decision): why?" (the "Held instead" switch is gone) → Save: held. Budget 4.
 *  - Entered in error: Show given and recorded → Entered in error (on the recorded row) → reason → the answer IS the Mark button
 *    ("It was given: mark" / ...) for a Given record; "Mark as entered in error" for a Not given record. Budget 5.
 *  - Label mismatch resolved: Given → Check the label → shutter → Save (refused) → [type the reason] → "I checked, it's correct: save". Budget 6.
 * Safety steps checked on the way (reason required, nothing preselected, buttons off until a reason / note, prescriber line, stored values).
 * Fixtures: verify32_data.py setup <tag> + verify33_data.py lis <tag> + labels/ (synthetic PNGs). Env: V33_TAG, V33_VP, V33_THEME.
 */
import * as path from 'path';
import { RUN_OUT, test, type Page } from '../fixtures';
import { append } from './persona-lib';
import { CFG, TAG, ax, ctxFor, dueReady, failed, get, goDue, load, rec, row, saveBtn, sh, sheet, summary, taps, timing, toast, zero } from './verify33-lib';

const FX = load(`fixtures-${TAG}.json`);
const P = FX.P.uuid as string;
const btn = (page: Page, name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' }).first();
const C = '3a7d0174-0000-4000-8000-000000000';
async function stored(uuid: string) {
  const j = await get(`encounter/${uuid}?v=custom:(voided,obs:(order:(uuid),concept:(uuid),groupMembers:(concept:(uuid),value)))`);
  const g = (j.obs ?? []).find((o: any) => o.concept?.uuid === `${C}100`) ?? (j.obs ?? [])[0];
  const m: Record<string, unknown> = {};
  for (const x of g?.groupMembers ?? []) m[String(x.concept?.uuid).slice(-3)] = x.value && typeof x.value === 'object' ? String(x.value.uuid ?? x.value.display).replace(C, '') : x.value;
  return m;
}

test.describe(`VERIFY40 taps ${CFG}`, () => {
  test.setTimeout(900_000);

  test('J journeys, real taps from the summary (TASK-0074 tap budgets 2026-12-24)', async ({ browser }) => {
    const { ctx, page, saves } = await ctxFor(browser, 'login-nurse');
    const done = async (journey: string, spec: number, saved: string, extra = 0, detail: Record<string, unknown> = {}) => {
      const n = (await taps(page)) + extra;
      append('v40-mar-taps.jsonl', { cfg: CFG, journey, taps: n, spec, cameraShutterAdded: extra, saved, ...detail });
      rec('V40-J', `${journey}: ${n} taps (budget ${spec})`, n === spec && Boolean(saved), { saved, last: saves[saves.length - 1], ...detail });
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

    await start();
    await btn(page, 'Given: Acetaminophen 325 mg').click();
    await saveBtn(page).click();
    await done('Give one due dose', 3, await toast(page, /^Recorded: Acetaminophen 325 mg given at/));

    await start();
    await btn(page, 'Not given: Metformin Co 500mg').click();
    await sheet(page).getByRole('button', { name: 'Patient refused', exact: true }).click();
    await saveBtn(page).click();
    await done('Not given', 4, await toast(page, /^Recorded: Metformin Co 500mg not given/));

    // Held (budget 4): Not given sheet → a Held reason (one tap switches to the Held sheet with it chosen) → Save: held
    await start();
    await btn(page, 'Not given: Vitamin C Co 500mg').click();
    await sheet(page).waitFor();
    const ngSave = saveBtn(page);
    const offFirst = await ngSave.isDisabled().catch(() => false);
    const other = sheet(page).getByTestId('mar-other-outcome-reasons');
    const otherWords = (await other.innerText().catch(() => '')).replace(/\s+/g, ' ');
    const insteadGone = (await sheet(page).getByRole('button', { name: 'Held (clinical decision) instead' }).count()) === 0;
    const pressed0 = await other.getByRole('button').evaluateAll((els) => els.map((e) => e.getAttribute('aria-pressed')));
    await sh(page, 'V40-J-held-notgiven-sheet');
    await ax(page, 'V40-J', 'Not given sheet with the Held reasons');
    await other.getByRole('button', { name: 'Prescriber asked to hold', exact: true }).click();
    await sheet(page).getByRole('heading', { name: 'Held' }).waitFor({ timeout: 10_000 });
    const heldWords = (await sheet(page).innerText()).replace(/\s+/g, ' ');
    const chosen = await sheet(page).getByRole('button', { name: 'Prescriber asked to hold', exact: true }).first().getAttribute('aria-pressed');
    await sh(page, 'V40-J-held-sheet');
    await ax(page, 'V40-J', 'Held sheet (reason chosen by the switch)');
    const k = saves.length;
    await saveBtn(page).click();
    const heldToast = await toast(page, /^Recorded: Vitamin C Co 500mg held/);
    for (let i = 0; i < 40 && saves.length === k; i++) await page.waitForTimeout(250);
    const hs = saves[saves.length - 1];
    const hm = hs?.status === 201 && hs.uuid ? await stored(hs.uuid) : {};
    rec('V40-J', 'Held safety: Save off before a reason on Not given, "Held instead" switch gone, Held reasons listed with nothing pressed, the tapped reason pressed on the Held sheet, prescriber line, stored outcome held (013) + reason 032',
      offFirst && insteadGone && otherWords.toLowerCase().includes('or held (clinical decision): why?') && pressed0.every((x) => x !== 'true') && chosen === 'true'
        && heldWords.toLowerCase().includes('the prescriber is not told automatically. tell them if the order should change.') && JSON.stringify(hm).includes('"013"') && JSON.stringify(hm).includes('"032"'),
      { offFirst, insteadGone, otherWords: otherWords.slice(0, 200), pressed0, chosen, hm });
    await done('Held', 4, heldToast);

    await start();
    await btn(page, 'Given: Amoxicillin 500mg').click();
    await sheet(page).getByRole('button', { name: 'Will monitor', exact: true }).click();
    await saveBtn(page).click();
    await done('Allergy match', 4, await toast(page, /^Recorded: Amoxicillin 500mg given at/));

    await start();
    await btn(page, 'Give: Paracetamol 500mg').click();
    await sheet(page).getByRole('group', { name: 'Given for' }).getByRole('button', { name: 'Pain', exact: true }).click();
    await saveBtn(page).click();
    await done('As needed', 4, await toast(page, /^Recorded: Paracetamol 500mg given at/));

    await start();
    await btn(page, 'Given: Oxycodone 5mg').click();
    await photo('oxycodone-5mg.png');
    await saveBtn(page).click();
    await done('High-alert, label photo (+ OS shutter counted)', 5, await toast(page, /^Recorded: Oxycodone 5mg given at/), 1);

    // Label mismatch resolved (budget 6): the refusal opens the reason field; "I checked, it's correct: save" is off until it is typed
    await start();
    await btn(page, 'Given: Tramadol 50mg').click();
    await photo('trazodone-50mg.png');
    const km = saves.length;
    await saveBtn(page).click();
    for (let i = 0; i < 40 && saves.length === km; i++) await page.waitForTimeout(250);
    const refused = saves[saves.length - 1];
    const checked = page.getByTestId('mar-label-checked-save');
    await checked.waitFor({ timeout: 15_000 }).catch(() => undefined);
    const offBefore = await checked.isDisabled().catch(() => false);
    const footerOff = await saveBtn(page).isDisabled().catch(() => false);
    const retake = await sheet(page).getByRole('button', { name: 'Retake photo' }).isVisible().catch(() => false);
    const dontGive = await sheet(page).getByRole('button', { name: "Don't give" }).isVisible().catch(() => false);
    await sh(page, 'V40-J-mismatch-refused');
    await ax(page, 'V40-J', 'label mismatch refused');
    // typing is not a tap (the reason field is already focused / open); fill keeps the pointer out of the count
    await sheet(page).getByLabel("If you checked and it's correct, say why (required to give it)").fill('Pharmacy confirmed the box is tramadol (VERIFY40 test)');
    const footerStillOff = await saveBtn(page).isDisabled().catch(() => false);
    const km2 = saves.length;
    await checked.click();
    const mmToast = await toast(page, /^Recorded: Tramadol 50mg given at/);
    for (let i = 0; i < 40 && saves.length === km2; i++) await page.waitForTimeout(250);
    const ok2 = saves[saves.length - 1];
    rec('V40-J', 'mismatch safety: 1st Save refused (400 labelMismatch), "I checked" off until the reason is typed, footer Save off before and after typing, Retake + Don\'t give kept, 2nd save 201 with the same client uuid',
      refused?.status === 400 && /labelMismatch/.test(String(refused?.code)) && offBefore && footerOff && footerStillOff && retake && dontGive && ok2?.status === 201 && ok2?.uuid === refused?.uuid,
      { refused, ok2, offBefore, footerOff, footerStillOff, retake, dontGive });
    await done('High-alert, mismatch resolved (+ OS shutter counted)', 6, mmToast, 1);

    await start();
    await btn(page, 'Given: Lisinopril 10 mg').click();
    await timing(page);
    await saveBtn(page).click();
    const l = await toast(page, /^Recorded: Lisinopril 10 mg given at/);
    rec('V40-J', 'Lisinopril overdue slot recorded for the correction journeys', Boolean(l), l);
    await ctx.close();

    // Entered in error (budget 5), on a colleague's phone (no Undo there)
    const B = await ctxFor(browser, 'login-nurse');
    const lisRow = () => B.page.locator('[data-testid="medicines-due"] li').filter({ hasText: /^Lisinopril 10 mg/ }).filter({ has: B.page.getByRole('button', { name: /^Given:/ }) }).first().getByRole('button').first();
    await B.page.waitForTimeout(5000);
    const eie = async (journey: string, path2: () => Promise<void>, drug: string, answer: string | null) => {
      await summary(B.page, P);
      await B.page.waitForTimeout(1200);
      await zero(B.page);
      await row(B.page).click();
      await dueReady(B.page);
      await path2();
      const es = B.page.getByRole('dialog').filter({ hasText: 'Entered in error?' });
      await es.waitFor({ timeout: 15_000 });
      const answers = es.getByTestId('mar-in-error-answers');
      const hasAnswers = (await answers.count()) > 0;
      const offs = hasAnswers ? await answers.getByRole('button').evaluateAll((els) => els.filter((e) => e.textContent !== 'Cancel').map((e) => (e as HTMLButtonElement).disabled)) : [];
      const markOff = await es.getByRole('button', { name: answer ?? 'Mark as entered in error', exact: true }).isDisabled().catch(() => null);
      await sh(B.page, `V40-J-eie-${drug.split(' ')[0]}`);
      await ax(B.page, 'V40-J', `Entered in error sheet (${drug})`);
      await es.getByRole('button', { name: 'Recorded twice', exact: true }).click();
      const del: Array<string> = [];
      B.page.on('request', (r) => { if (r.method() === 'DELETE' && /\/encounter\//.test(r.url())) del.push(decodeURIComponent(r.url().split('?reason=')[1] ?? '')); });
      await es.getByRole('button', { name: answer ?? 'Mark as entered in error', exact: true }).click();
      const t = await toast(B.page, new RegExp(`^Marked as entered in error: ${drug}`));
      const n = await taps(B.page);
      append('v40-mar-taps.jsonl', { cfg: CFG, journey, taps: n, spec: 5, saved: t, reason: del[0] });
      rec('V40-J', `${journey}: reason required first (answers / Mark off: ${hasAnswers ? JSON.stringify(offs) : markOff}), stored reason "${del[0]}"`,
        (hasAnswers ? offs.length === 3 && offs.every(Boolean) : markOff === true) && Boolean(del[0]) && /^Entered in error: Recorded twice\./.test(del[0] ?? ''), { offs, markOff, del });
      rec('V40-J', `${journey}: ${n} taps (budget 5)`, n === 5 && Boolean(t), { t });
      await B.page.waitForTimeout(1000);
    };
    await eie('Entered in error, Given record, from a due row', async () => {
      await lisRow().click();
      await B.page.getByRole('dialog').getByRole('button', { name: /^Entered in error: / }).first().click();
    }, 'Lisinopril 10 mg', 'Mark as entered in error. The dose was given.');
    await eie('Entered in error, Given record, from Show given and recorded', async () => {
      await B.page.getByRole('button', { name: /^Show given and recorded/ }).click();
      await B.page.getByRole('button', { name: /^Entered in error: Acetaminophen 325 mg/ }).first().click();
    }, 'Acetaminophen 325 mg', 'Mark as entered in error. Not sure if the dose was given.');
    await eie('Entered in error, Not given record, from Show given and recorded', async () => {
      await B.page.getByRole('button', { name: /^Show given and recorded/ }).click();
      await B.page.getByRole('button', { name: /^Entered in error: Metformin Co 500mg/ }).first().click();
    }, 'Metformin Co 500mg', null);
    await B.ctx.close();
  });

  test.afterAll(() => append('v40-summary.jsonl', { spec: 'taps', cfg: CFG, failures: failed() }));
});
