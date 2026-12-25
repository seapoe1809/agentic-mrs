/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * ui-tester VERIFY38 (episodes 1.7.10, bundle 399877b39c3b): BUG-0365 on the phone. After `verify38_data.py nw` / `np` (a NEW order B
 * that names the stopped order A of the same drug as previousOrder, made over the stock REST), the nurse's Due list shows B with no
 * "earlier order" line and no carried as-needed dose, but still the "Check other order" badge (SAME_DRUG_OTHER_ORDER). The nurse
 * gives the as-needed dose on B: the sheet warns about the other order, Save is allowed (201 on B, warning stored).
 * Fixtures: tests/e2e/tools/verify38_data.py setup <tag> + nw + np (synthetic "Ivo Zzvk..." patients). Env: V38_TAG, V33_VP, V33_THEME.
 * Rows -> results/v33.jsonl via verify33-lib rec().
 */
import { test, type Page } from '../fixtures';
import { CFG, ax, ctxFor, failed, get, goDue, load, rec, saveBtn, sh, sheet, toast } from './verify33-lib';

const PT = load(`v33-${process.env.V38_TAG ?? 'n1'}.json`).patients;
const C = '3a7d0174-0000-4000-8000-000000000';
const txt = async (page: Page, sel = 'main') => (await page.locator(sel).first().innerText().catch(() => '')).replace(/\s+/g, ' ');
const rowOf = (page: Page, drug: RegExp) => page.locator('[data-testid="medicines-due"] li').filter({ hasText: drug });
async function stored(uuid: string) {
  const j = await get(`encounter/${uuid}?v=custom:(voided,obs:(order:(uuid),concept:(uuid),groupMembers:(concept:(uuid),value)))`);
  const g = (j.obs ?? []).find((o: any) => o.concept?.uuid === `${C}100`) ?? (j.obs ?? [])[0];
  const m: Record<string, unknown> = {};
  for (const x of g?.groupMembers ?? []) m[String(x.concept?.uuid).slice(-3)] = x.value && typeof x.value === 'object' ? String(x.value.uuid ?? x.value.display).replace(C, '') : x.value;
  return { order: g?.order?.uuid ?? null, m, flat: JSON.stringify(m) };
}

test.describe(`VERIFY38 BUG-0365 ${CFG}`, () => {
  test.setTimeout(300_000);
  test('N38 a NEW order naming a stopped order: nothing inherited, "Check other order" kept', async ({ browser }) => {
    const n = await ctxFor(browser, 'login-nurse');
    // scheduled: B has none of A's missed slots
    const s = PT.nw;
    await goDue(n.page, s.uuid);
    const rows = await rowOf(n.page, /^Acetaminophen 325 mg/).evaluateAll((els) => els.map((e) => (e as HTMLElement).innerText.replace(/\s+/g, ' ').trim()));
    const lines = await n.page.getByTestId('mar-earlier-slot-line').allInnerTexts();
    const due = await txt(n.page, '[data-testid="medicines-due"]');
    await sh(n.page, 'N38-scheduled-due');
    await ax(n.page, 'N38', 'Due, NEW order naming a stopped order (scheduled)');
    rec('N38', 'scheduled B: no "earlier order" line, no Overdue group for A\'s missed slots', rows.length >= 1 && lines.length === 0 && !/earlier order/.test(due) && !/Overdue/.test(due), { rows, lines, due: due.slice(0, 500) });
    rec('N38', 'scheduled B: the row still shows "Check other order" (A was given within 24 h)', rows.some((r) => /Check other order/.test(r)), rows);

    // as needed: no carried dose, Give allowed, warning kept
    const p = PT.np;
    await goDue(n.page, p.uuid);
    const prn = rowOf(n.page, /^Paracetamol 500mg/).first();
    await prn.scrollIntoViewIfNeeded().catch(() => undefined);
    const words = (await prn.innerText().catch(() => '')).replace(/\s+/g, ' ');
    const give = n.page.getByRole('button', { name: 'Give: Paracetamol 500mg' }).first();
    const enabled = await give.isEnabled().catch(() => false);
    await sh(n.page, 'N38-prn-due');
    await ax(n.page, 'N38', 'Due, NEW as-needed order naming a stopped order');
    rec('N38', 'as-needed B: no "earlier order", no "next allowed", Give enabled', !/earlier order/.test(words) && !/next allowed/i.test(words) && enabled, { words, enabled });
    rec('N38', 'as-needed B: row shows "Check other order"', /Check other order/.test(words), words);
    if (!enabled) { await n.ctx.close(); return; }
    await give.click();
    await sheet(n.page).waitFor();
    await sheet(n.page).getByRole('button', { name: /^pain$/i }).first().click().catch(() => undefined);
    const sheetWords = (await sheet(n.page).innerText()).replace(/\s+/g, ' ');
    await sh(n.page, 'N38-prn-sheet');
    await ax(n.page, 'N38', 'Give sheet with the other-order warning');
    rec('N38', 'Give sheet warns before Save (given ... on another order / has another order), no "earlier order"', /(was given .* on another order|has another order for this patient)/.test(sheetWords) && !/earlier order/.test(sheetWords), sheetWords.slice(0, 500));
    const k = n.saves.length;
    await saveBtn(n.page).click();
    const ok = await toast(n.page, /^Recorded: Paracetamol/);
    for (let i = 0; i < 40 && n.saves.length === k; i++) await n.page.waitForTimeout(250);
    await n.page.waitForTimeout(1200);
    const sv = n.saves[n.saves.length - 1];
    const st = sv?.status === 201 && sv.uuid ? await stored(sv.uuid) : null;
    const after = await txt(n.page, '[data-testid="medicines-due"]');
    await sh(n.page, 'N38-prn-saved');
    await ax(n.page, 'N38', 'Due after the as-needed save on B');
    rec('N38', 'Save allowed: 201 on B, stored warning SAME_DRUG_OTHER_ORDER, no SLOT_OF_RENEWED_ORDER', sv?.status === 201 && Boolean(ok) && st?.order === p.orders.new && /SAME_DRUG_OTHER_ORDER/.test(st?.flat ?? '') && !/SLOT_OF_RENEWED_ORDER/.test(st?.flat ?? ''), { toast: ok, save: sv, st });
    rec('N38', 'saved line warns "another order for this patient"', /another order for this patient/.test(after), after.match(/[^.]*another order for this patient[^.]*\./)?.[0] ?? after.slice(0, 300));
    await n.ctx.close();
  });
  test.afterAll(() => {
    console.log(`VERIFY38 failures: ${failed()}`);
  });
});
