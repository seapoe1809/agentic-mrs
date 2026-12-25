/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/** ui-tester VERIFY33 probes: a renewed / stopped order whose dose was just given (BUG-0352); the allergy line while the due list is missing (BUG-0351). */
import { SPA, test } from '../fixtures';
import { append } from './persona-lib';
import { fillDrug } from './writes-lib';
import { CFG, MAR_RE, TAG, ctxFor, dueReady, failed, get, goDue, line, load, rec, row, saveBtn, sh, sheet, summary, timing, toast } from './verify33-lib';

const X = load(`v33-${process.env.V33_X ?? 'extra'}.json`).patients;
const S = load(`v33-${TAG}.json`).patients;
const FX = load(`fixtures-${TAG}.json`);

test.describe(`VERIFY33 probes ${CFG}`, () => {
  test.setTimeout(400_000);
  test('E1 dose given, order renewed before the slot time', async ({ browser }) => {
    const p = X.phone;
    const n = await ctxFor(browser, 'login-nurse');
    const slots = async () => ((await get(`agenticmrs/mar?patient=${p.uuid}`)).results ?? []).filter((x: any) => /Acetaminophen/.test(x.drug?.display)).map((x: any) => ({ order: x.order, slots: x.slots.slice(0, 2).map((s: any) => `${s.scheduled} ${s.status}`), records: x.records.length }));
    const give = async () => {
      await goDue(n.page, p.uuid);
      const b = n.page.getByRole('button', { name: 'Given: Acetaminophen 325 mg' }).first();
      const shown = await b.isVisible().catch(() => false);
      if (!shown) return { shown };
      await b.click();
      await sheet(n.page).waitFor();
      const words = (await sheet(n.page).innerText()).replace(/\s+/g, ' ');
      const t = await timing(n.page);
      await saveBtn(n.page).click();
      const ok = await toast(n.page, /^Recorded: Acetaminophen/);
      return { shown, t, ok, save: n.saves[n.saves.length - 1], words };
    };
    const a = await give();
    const before = await slots();
    const d = await ctxFor(browser, 'login-doctor');
    await d.page.goto(`${SPA}/patient/${p.uuid}/medicines`);
    await d.page.getByRole('radio', { name: 'All medicines', exact: true }).or(d.page.getByRole('button', { name: 'All medicines', exact: true })).first().click({ timeout: 30_000 });
    await d.page.getByRole('button', { name: /^Renew Acetaminophen/ }).first().click();
    await d.page.getByRole('button', { name: /^Sign (order|\d+ orders?)$/ }).last().click();
    const signed = await toast(d.page, /signed/i, 20_000);
    await d.ctx.close();
    const at = new Date().toISOString();
    const after = await slots();
    await summary(n.page, p.uuid);
    await n.page.waitForTimeout(3000);
    const l = await line(n.page);
    await sh(n.page, 'E1-summary-after-renew');
    await goDue(n.page, p.uuid);
    const due = (await n.page.getByTestId('medicines-due').innerText()).replace(/\s+/g, ' ');
    await sh(n.page, 'E1-due-after-renew');
    const b = await give();
    await sh(n.page, 'E1-second-dose');
    rec('E', 'dose given for a slot, then the order is renewed: the slot is not due again and a second dose is refused or warned about', !(b as any).ok, { first: { ok: a.ok, status: a.save?.status }, before, signed, renewedAt: at, after, summary: l, due: due.slice(0, 500), second: b });
    await n.ctx.close();
  });
  test('E3 as-needed dose given, order renewed: the interval still counts', async ({ browser }) => {
    const p = X.phone;
    const n = await ctxFor(browser, 'login-nurse');
    const row1 = () => n.page.locator('[data-testid="medicines-due"] li').filter({ hasText: /^Paracetamol 500mg/ }).first();
    const give = async () => {
      await goDue(n.page, p.uuid);
      const b = n.page.getByRole('button', { name: 'Give: Paracetamol 500mg' });
      const words = (await row1().innerText()).replace(/\s+/g, ' ');
      if (!(await b.isEnabled().catch(() => false))) return { enabled: false, words };
      await b.click();
      await sheet(n.page).getByRole('button', { name: /^pain$/i }).first().click();
      await saveBtn(n.page).click();
      const ok = await toast(n.page, /^Recorded: Paracetamol/);
      await n.page.waitForTimeout(1500);
      return { enabled: true, words, ok, save: n.saves[n.saves.length - 1] };
    };
    const a = await give();
    await goDue(n.page, p.uuid);
    const blocked = await n.page.getByRole('button', { name: 'Give: Paracetamol 500mg' }).isDisabled();
    const d = await ctxFor(browser, 'login-doctor');
    await d.page.goto(`${SPA}/patient/${p.uuid}/medicines`);
    await d.page.getByRole('radio', { name: 'All medicines', exact: true }).or(d.page.getByRole('button', { name: 'All medicines', exact: true })).first().click({ timeout: 30_000 });
    await d.page.getByRole('button', { name: /^Renew Paracetamol/ }).first().click();
    await d.page.getByRole('button', { name: /^Sign (order|\d+ orders?)$/ }).last().click();
    const signed = await toast(d.page, /signed/i, 20_000);
    await d.ctx.close();
    await goDue(n.page, p.uuid);
    await row1().scrollIntoViewIfNeeded();
    await sh(n.page, 'E3-prn-after-renew');
    const b = await give();
    rec('E', 'as-needed dose given (every 4 h), order renewed: the next dose is still held back', a.enabled && blocked && !(b as any).ok, { first: a, blockedBeforeRenew: blocked, signed, afterRenew: b });
    await n.ctx.close();
  });
  test('E5 all medicines, inpatient orders; E6 sign a medicine already active; E7 change dose after a dose', async ({ browser }) => {
    const d = await ctxFor(browser, 'login-doctor');
    const all = async (p: string) => {
      await d.page.goto(`${SPA}/patient/${p}/medicines`);
      await d.page.getByRole('radio', { name: 'All medicines', exact: true }).or(d.page.getByRole('button', { name: 'All medicines', exact: true })).first().click({ timeout: 30_000 });
      await d.page.waitForTimeout(4000);
    };
    const body = async () => (await d.page.locator('main').first().innerText()).replace(/\s+/g, ' ');
    await all(S.none.uuid);
    const t = await body();
    await sh(d.page, 'E5-all-medicines-inpatient');
    rec('E', 'patient with two active inpatient-setting orders: All medicines does not say there are none', !/No medicines ordered/.test(t), t.slice(0, 300));
    // E7 first: nurse gives the as-needed dose, doctor changes the dose
    const p = X.full;
    const n = await ctxFor(browser, 'login-nurse');
    await goDue(n.page, p.uuid);
    await n.page.getByRole('button', { name: 'Give: Paracetamol 500mg' }).click();
    await sheet(n.page).getByRole('button', { name: /^pain$/i }).first().click();
    await saveBtn(n.page).click();
    const first = await toast(n.page, /^Recorded: Paracetamol/);
    await all(p.uuid);
    // E6: sign a second Paracetamol
    await d.page.getByRole('button', { name: 'Add medicine', exact: true }).or(d.page.getByRole('link', { name: 'Add medicine', exact: true })).first().click();
    const m = d.page.getByRole('radio', { name: 'Meds' });
    if (await m.isVisible({ timeout: 5000 }).catch(() => false)) await m.click();
    await fillDrug({ page: d.page } as any, 'Paracetamol 500', /^Paracetamol 500mg\b/);
    const form = await body();
    await sh(d.page, 'E6-form');
    await d.page.getByRole('button', { name: /^Review (order|\d+ orders?)$/ }).last().click();
    await d.page.getByRole('button', { name: /^Sign (order|\d+ orders?)$/ }).last().click();
    await d.page.waitForTimeout(4000);
    await sh(d.page, 'E6-sign');
    const r = await body();
    rec('E', 'signing a medicine that is already active: the error says so', !/did not respond/.test(r), { formWarns: form.match(/[^.]*already[^.]*\./i)?.[0] ?? null, afterSign: r.match(/Order not signed[^E]*?again\./)?.[0] ?? r.slice(-300) });
    // E7: change dose
    await all(p.uuid);
    await d.page.getByRole('button', { name: /^Actions for Paracetamol/ }).first().click();
    await d.page.getByRole('button', { name: /^Change dose of Paracetamol/ }).or(d.page.getByRole('menuitem', { name: /^Change dose of Paracetamol/ })).first().click();
    await d.page.getByLabel('Dose', { exact: true }).fill('2');
    await d.page.getByRole('button', { name: /^Review (order|\d+ orders?)$/ }).last().click();
    await d.page.getByRole('button', { name: /^Sign (order|\d+ orders?)$/ }).last().click();
    const signed = await toast(d.page, /signed/i, 20_000);
    await goDue(n.page, p.uuid);
    const li = n.page.locator('[data-testid="medicines-due"] li').filter({ hasText: /^Paracetamol 500mg/ }).first();
    const words = (await li.innerText()).replace(/\s+/g, ' ');
    const enabled = await n.page.getByRole('button', { name: 'Give: Paracetamol 500mg' }).isEnabled();
    await li.scrollIntoViewIfNeeded();
    await sh(n.page, 'E7-after-change-dose');
    rec('E', 'as-needed dose given, then Change dose: the next dose is still held back', Boolean(first) && !enabled, { first, signed, words, enabled });
    await n.ctx.close();
    await d.ctx.close();
  });
  test('E8 a daily dose missed more than 12 h ago', async ({ browser }) => {
    const p = load('v33-missed.json').patients.missed;
    const x = await ctxFor(browser, 'login-nurse');
    await summary(x.page, p.uuid);
    await x.page.waitForTimeout(3000);
    const l = await line(x.page);
    await sh(x.page, 'E8-summary');
    await goDue(x.page, p.uuid);
    const due = (await x.page.getByTestId('medicines-due').innerText()).replace(/\s+/g, ' ');
    await sh(x.page, 'E8-due');
    const from = new Date(Date.now() - 20 * 3600_000).toISOString();
    const wide = (await get(`agenticmrs/mar?patient=${p.uuid}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(new Date().toISOString())}`)).results?.[0]?.slots;
    rec('E', "today's 08:00 dose never recorded: the summary and Due still show it", /overdue/.test(l) && /Overdue/.test(due), { now: new Date().toISOString(), summary: l, due, server20h: wide });
    await x.ctx.close();
  });
  test('E2 allergy line on Due while the list is loading or failed', async ({ browser }) => {
    // S.none has no allergies recorded (not "no known allergies"); the ward patient has a recorded allergy
    for (const how of ['failed', 'loading'] as const) {
      const x = await ctxFor(browser, 'login-nurse');
      await x.page.route(MAR_RE, (r) => (how === 'failed' ? r.fulfill({ status: 500, contentType: 'application/json', body: '{}' }) : undefined));
      await x.page.goto(`${SPA}/patient/${S.none.uuid}/medicines?view=due`);
      await x.page.getByTestId('mar-safety-strip').waitFor({ timeout: 30_000 });
      await x.page.waitForTimeout(5000);
      const t = (await x.page.getByTestId('mar-safety-strip').innerText()).replace(/\s+/g, ' ');
      await sh(x.page, `E2-allergy-${how}`);
      rec('E', `allergies never recorded, due list ${how} (browser block): the strip does not say "No known allergies"`, !/No known allergies/.test(t), t);
      await x.page.goto(`${SPA}/patient/${FX.P.uuid}/medicines?view=due`);
      await x.page.getByTestId('mar-safety-strip').waitFor({ timeout: 30_000 });
      await x.page.waitForTimeout(4000);
      const t2 = (await x.page.getByTestId('mar-safety-strip').innerText()).replace(/\s+/g, ' ');
      rec('E', `recorded allergy, due list ${how}: still shown`, /Amoxicillin/.test(t2), t2);
      await x.ctx.close();
    }
    const y = await ctxFor(browser, 'login-nurse');
    await summary(y.page, S.none.uuid);
    await y.page.waitForTimeout(2500);
    rec('E', 'same patient, summary: "Allergies not recorded"', /Allergies not recorded/.test(await y.page.locator('body').innerText()), '');
    await y.ctx.close();
  });
  test.afterAll(() => append('v33-summary.jsonl', { spec: 'probes', cfg: CFG, failures: failed() }));
});
void dueReady; void row;
