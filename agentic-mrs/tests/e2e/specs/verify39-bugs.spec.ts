/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * ui-tester VERIFY39 (bundle 9d13b83a3c49, episodes 1.7.10): BUG-0366 on the phone. The as-needed Give sheet shows one chip per
 * reason: an order condition that matches a fixed reason (trimmed, any case) is that fixed chip, and a tap on it saves the order's
 * own text in obs 109. A condition that is not a fixed reason is its own first chip. Nothing is preselected; Save is disabled with
 * "Choose what it is for." until a reason is tapped.
 * Fixtures: tests/e2e/tools/verify39_data.py setup <tag> (synthetic "Ivo Zzvk..." patients pp / pf / pu / pi). Env: V39_TAG, V33_VP, V33_THEME.
 * Rows -> results/v33.jsonl via verify33-lib rec().
 */
import { test } from '../fixtures';
import { CFG, ax, ctxFor, failed, get, goDue, load, rec, saveBtn, sh, sheet, toast } from './verify33-lib';

const PT = load(`v33-${process.env.V39_TAG ?? 'p390'}.json`).patients;
const C = '3a7d0174-0000-4000-8000-000000000';
async function stored(uuid: string) {
  const j = await get(`encounter/${uuid}?v=custom:(voided,obs:(order:(uuid),concept:(uuid),groupMembers:(concept:(uuid),value)))`);
  const g = (j.obs ?? []).find((o: any) => o.concept?.uuid === `${C}100`) ?? (j.obs ?? [])[0];
  const m: Record<string, unknown> = {};
  for (const x of g?.groupMembers ?? []) m[String(x.concept?.uuid).slice(-3)] = x.value && typeof x.value === 'object' ? String(x.value.uuid ?? x.value.display).replace(C, '') : x.value;
  return { order: g?.order?.uuid ?? null, m };
}

// key, chips expected, chip to tap, obs 109 expected (null = the order's own text, trimmed)
const CASES: Array<[string, string[], string, string | null]> = [
  ['pp', ['Pain', 'Fever', 'Nausea', 'Other'], 'Pain', null],
  ['pf', ['Pain', 'Fever', 'Nausea', 'Other'], 'Fever', 'Fever'],
  ['pu', ['Pain', 'Fever', 'Nausea', 'Other'], 'Pain', null],
  ['pi', ['Itching', 'Pain', 'Fever', 'Nausea', 'Other'], 'Itching', 'Itching'],
];

test.describe(`VERIFY39 BUG-0366 ${CFG}`, () => {
  test.setTimeout(300_000);
  test('B39 as-needed Give sheet: one chip per reason, nothing preselected, the tapped reason is saved', async ({ browser }) => {
    const n = await ctxFor(browser, 'login-nurse');
    for (const [key, chips, tap, want] of CASES) {
      const p = PT[key];
      const cond = String(p.condStored ?? p.cond);
      const expect109 = want ?? cond.trim();
      const F = `B39-${key}`;
      await goDue(n.page, p.uuid);
      const give = n.page.getByRole('button', { name: 'Give: Paracetamol 500mg' }).first();
      const enabled = await give.isEnabled().catch(() => false);
      rec(F, `condition ${JSON.stringify(cond)}: Give enabled on the Due list`, enabled, { enabled });
      if (!enabled) continue;
      await give.click();
      await sheet(n.page).waitFor();
      const group = sheet(n.page).getByRole('group', { name: 'Given for' });
      await group.waitFor();
      const btns = group.getByRole('button');
      const names = (await btns.allInnerTexts()).map((s) => s.replace(/[✓\s]+/g, ' ').trim());
      const pressed = await btns.evaluateAll((els) => els.map((e) => e.getAttribute('aria-pressed')));
      const save = saveBtn(n.page);
      const disabled = await save.isDisabled().catch(() => false);
      const why = (await sheet(n.page).getByTestId('mar-save-reason').innerText().catch(() => '')).trim();
      const sheetWords = (await sheet(n.page).innerText()).replace(/\s+/g, ' ');
      await sh(n.page, `${F}-sheet-open`);
      await ax(n.page, F, `as-needed Give sheet (condition ${JSON.stringify(cond)})`);
      rec(F, `chips are exactly ${chips.join(' · ')} (one per reason, no lowercase duplicate)`, JSON.stringify(names) === JSON.stringify(chips), { names });
      rec(F, 'no chip is preselected (every aria-pressed is false)', pressed.length > 0 && pressed.every((x) => x === 'false'), { pressed });
      rec(F, 'Save disabled with "Choose what it is for." before a tap', disabled && why === 'Choose what it is for.', { disabled, why, sheet: sheetWords.slice(0, 400) });
      await group.getByRole('button', { name: tap, exact: true }).click();
      const pressed2 = await btns.evaluateAll((els) => els.map((e) => `${(e as HTMLElement).innerText.replace(/[✓\s]+/g, ' ').trim()}=${e.getAttribute('aria-pressed')}`));
      const enabled2 = await save.isEnabled().catch(() => false);
      await sh(n.page, `${F}-sheet-tapped`);
      rec(F, `after a tap on ${tap}: only ${tap} pressed, Save enabled`, enabled2 && pressed2.filter((x) => x.endsWith('=true')).join() === `${tap}=true`, { pressed2, enabled2 });
      const k = n.saves.length;
      await save.click();
      const ok = await toast(n.page, /^Recorded: Paracetamol/);
      for (let i = 0; i < 40 && n.saves.length === k; i++) await n.page.waitForTimeout(250);
      await n.page.waitForTimeout(800);
      const sv = n.saves[n.saves.length - 1];
      const st = sv?.status === 201 && sv.uuid ? await stored(sv.uuid) : null;
      await sh(n.page, `${F}-saved`);
      await ax(n.page, F, 'Due after the as-needed save');
      rec(F, `Save 201 on the order, obs 109 = ${JSON.stringify(expect109)}`, sv?.status === 201 && Boolean(ok) && st?.order === p.orders.para && st?.m['109'] === expect109, { toast: ok, save: sv, st });
    }
    await n.ctx.close();
  });
  test.afterAll(() => {
    console.log(`VERIFY39 failures: ${failed()}`);
  });
});
