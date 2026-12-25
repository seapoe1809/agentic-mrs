/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/** ui-tester VERIFY33 item 5 (security check 14, browser part): sign, renew, stop a medicine, also one with doses; phone + full system. */
import { BASE, SPA, test, type Page } from '../fixtures';
import { append } from './persona-lib';
import { fillDrug } from './writes-lib';
import { CFG, TAG, ctxFor, failed, get, goDue, load, rec, saveBtn, sh, sheet, timing, toast } from './verify33-lib';

const S = load(`v33-${process.env.V33_O ?? TAG}.json`).patients;
const OUT_CARE = '6f0c9a92-6f24-11e3-af88-005056821db0';
const orders = async (p: string) => ((await get(`order?patient=${p}&careSetting=${OUT_CARE}&status=any&v=custom:(uuid,action,display,dateActivated,dateStopped,previousOrder:(uuid),orderer:(display),encounter:(uuid,encounterType:(display)))&limit=100`)).results ?? []) as Array<any>;
const doses = async (p: string, order: string) => {
  const d = await get(`agenticmrs/mar?patient=${p}&from=${encodeURIComponent(new Date(Date.now() - 24 * 3600_000).toISOString())}&to=${encodeURIComponent(new Date(Date.now() + 60_000).toISOString())}`);
  return ((d.results ?? []).find((x: any) => x.order === order)?.records ?? []) as Array<any>;
};
const encOf = async (uuid: string) => get(`encounter/${uuid}?v=custom:(uuid,voided,obs:(uuid))`);

async function giveDose(browser: any, key: string) {
  const { ctx, page, saves } = await ctxFor(browser, 'login-nurse');
  await goDue(page, S[key].uuid);
  await page.getByRole('button', { name: 'Given: Acetaminophen 325 mg' }).first().click();
  await sheet(page).waitFor();
  await timing(page);
  await saveBtn(page).click();
  await toast(page, /^Recorded: Acetaminophen/);
  await ctx.close();
  return saves[saves.length - 1]?.uuid as string;
}
async function checks(where: string, key: string, before: Array<any>, dose: string) {
  const p = S[key];
  const now = await orders(p.uuid);
  const fresh = now.filter((o) => !before.some((b) => b.uuid === o.uuid));
  const by = (id: string) => now.find((o) => o.uuid === id);
  const signed = fresh.find((o) => o.action === 'NEW' && /paracetamol/i.test(o.display));
  const renewed = fresh.find((o) => ['RENEW', 'NEW', 'REVISE'].includes(o.action) && /amlodipine/i.test(o.display));
  rec('O', `${where}: sign a new medicine`, Boolean(signed), signed ?? fresh.map((o) => `${o.action} ${o.display}`));
  rec('O', `${where}: renew`, Boolean(renewed), { renewed, oldOrderStopped: by(p.orders.aml)?.dateStopped ?? null });
  rec('O', `${where}: stop a medicine without doses`, Boolean(by(p.orders.ome)?.dateStopped), { stopped: by(p.orders.ome)?.dateStopped });
  const e = await encOf(dose);
  const d = await doses(p.uuid, p.orders.acet);
  rec('O', `${where}: stop a medicine that has doses; the dose record stays`, Boolean(by(p.orders.acet)?.dateStopped) && e.voided === false, { stopped: by(p.orders.acet)?.dateStopped, doseVoided: e.voided, doseInList: d.map((x) => x.outcome) });
  rec('O', `${where}: no order sits on a dose encounter`, now.every((o) => o.encounter?.encounterType?.display !== 'Medication administration'), [...new Set(now.map((o) => o.encounter?.encounterType?.display))]);
}

test.describe(`VERIFY33 orders ${CFG}`, () => {
  test.setTimeout(600_000);
  test('phone', async ({ browser }) => {
    test.skip((process.env.V33_WHERE ?? 'phone') !== 'phone' && process.env.V33_WHERE !== 'both');
    const p = S.phone;
    const dose = await giveDose(browser, 'phone');
    const before = await orders(p.uuid);
    const { ctx, page } = await ctxFor(browser, 'login-doctor');
    const errs: Array<string> = [];
    page.on('response', (r) => { if (r.status() >= 400 && r.request().method() !== 'GET') errs.push(`${r.status()} ${r.request().method()} ${r.url().split('/ws/')[1]}`); });
    const c = { page } as any;
    const review = async () => {
      const rv = page.getByRole('button', { name: /^Review (order|\d+ orders?)$/ }).last();
      const go = page.getByRole('button', { name: /^Sign (order|\d+ orders?)$/ }).last();
      await rv.or(go).first().waitFor({ timeout: 15_000 });
      if (!(await go.isVisible().catch(() => false))) await rv.click(); // Renew opens on the review itself
      const sign = page.getByRole('button', { name: /^Sign (order|\d+ orders?)$/ }).last();
      await sign.waitFor({ timeout: 15_000 });
      await sign.click();
      return toast(page, /signed|sent|placed|saved/i, 20_000);
    };
    const step = async (name: string, f: () => Promise<unknown>) => {
      const r = await f().catch((e) => `ERROR ${String(e).slice(0, 300)}`);
      append('v33.jsonl', { cfg: CFG, flow: 'O', check: `phone step ${name}`, pass: !String(r).startsWith('ERROR'), detail: r });
      console.log('step', name, r);
      await sh(page, `O-phone-${name}`);
    };
    const meds = async () => {
      await page.goto(`${SPA}/patient/${p.uuid}/medicines`);
      const all = page.getByRole('radio', { name: 'All medicines', exact: true }).or(page.getByRole('button', { name: 'All medicines', exact: true })).first();
      await all.click({ timeout: 30_000 });
      await page.waitForTimeout(1500);
    };
    await step('sign', async () => {
      await meds();
      await page.getByRole('button', { name: 'Add medicine', exact: true }).or(page.getByRole('link', { name: 'Add medicine', exact: true })).first().click();
      const m = page.getByRole('radio', { name: 'Meds' });
      if (await m.isVisible({ timeout: 5000 }).catch(() => false)) await m.click();
      await fillDrug(c, 'Paracetamol 500', /^Paracetamol 500mg\b/);
      return review();
    });
    await step('renew', async () => {
      await meds();
      await page.getByRole('button', { name: /^Renew Amlodipine/ }).first().click();
      await page.waitForTimeout(2000);
      return review();
    });
    const stop = async (drug: string) => {
      await meds();
      await page.getByRole('button', { name: new RegExp(`^Actions for ${drug}`) }).first().click();
      await page.getByRole('button', { name: new RegExp(`^Stop ${drug}`) }).or(page.getByRole('menuitem', { name: new RegExp(`^Stop ${drug}`) })).first().click();
      await page.waitForTimeout(1000);
      const d = page.getByRole('dialog').last();
      const chip = d.getByRole('radio').first();
      if (await chip.isVisible().catch(() => false)) await chip.click();
      await d.getByRole('button', { name: /^Stop/ }).last().click();
      await page.waitForTimeout(2500);
      return toast(page, /^.*(stopped|discontinued).*$/i, 20_000);
    };
    await step('stop-no-doses', () => stop('Omeprazole'));
    await step('stop-with-doses', () => stop('Acetaminophen'));
    await page.waitForTimeout(1500);
    await checks('phone', 'phone', before, dose);
    rec('O', 'phone: no failed write', errs.length === 0, errs);
    await ctx.close();
  });

  test('full system', async ({ browser }) => {
    test.skip((process.env.V33_WHERE ?? 'full') !== 'full' && process.env.V33_WHERE !== 'both');
    const p = S.full;
    const dose = await giveDose(browser, 'full');
    const before = await orders(p.uuid);
    const { ctx, page } = await ctxFor(browser, 'login-doctor', { vp: [1366, 900], desktop: true });
    const errs: Array<string> = [];
    page.on('response', async (r) => { if (r.status() >= 400 && r.request().method() !== 'GET') errs.push(`${r.status()} ${r.request().method()} ${r.url().split('/ws/')[1]} ${(await r.text().catch(() => '')).slice(0, 200)}`); });
    const names = async (l: string) => console.log('##', l, JSON.stringify(await page.evaluate(() => [...document.querySelectorAll('button, [role=option], input, textarea, [role=combobox]')].filter((e) => (e as HTMLElement).getClientRects().length && e.getBoundingClientRect().x > 880).map((e) => `${e.tagName}#${e.id}:${(e.getAttribute('aria-label') || (e as HTMLElement).innerText || e.getAttribute('placeholder') || (e as any).labels?.[0]?.innerText || '').replace(/\s+/g, ' ').slice(0, 50)}`))));
    const step = async (name: string, f: () => Promise<unknown>) => {
      const r = await f().catch((e) => `ERROR ${String(e).slice(0, 300)}`);
      append('v33.jsonl', { cfg: CFG, flow: 'O', check: `full system step ${name}`, pass: !String(r).startsWith('ERROR'), detail: r });
      console.log('step', name, r);
      if (process.env.V33_NAMES) await names(name);
      await sh(page, `O-full-${name}`);
    };
    const chart = async () => {
      await page.goto(`${BASE}/spa/patient/${p.uuid}/chart/Medications`);
      await page.locator('table').first().getByText(/Acetaminophen|Omeprazole|Amlodipine|Paracetamol/i).first().waitFor({ timeout: 45_000 });
      await page.waitForTimeout(1500);
    };
    const signBasket = async () => {
      const b = page.getByRole('button', { name: /^Sign and close$/ }).last();
      await b.waitFor({ timeout: 15_000 });
      await b.click();
      const t = await toast(page, /(order.*(placed|updated|discontinued|renewed|ordered)|(placed|updated|discontinued|renewed) order|Discontinued|Ordered|Placed)/i, 15_000);
      await page.waitForTimeout(2500);
      return t || '(signed, no toast text caught)';
    };
    const menu = async (drug: string, action: string) => {
      await chart();
      await page.locator('table').first().locator('tbody tr').filter({ hasText: new RegExp(drug, 'i') }).getByRole('button').last().click();
      await page.locator(`#${action}`).click();
      await page.waitForTimeout(3000);
    };
    await step('sign', async () => {
      await chart();
      await page.getByRole('button', { name: 'Order basket' }).click();
      await page.getByRole('button', { name: /^Add/ }).filter({ hasNotText: 'patient' }).last().waitFor({ timeout: 10_000 });
      await page.waitForTimeout(1500);
      await page.locator('div').filter({ hasText: /^Drug orders \(0\)/ }).last().locator('xpath=ancestor-or-self::div[.//button][1]').getByRole('button', { name: /Add/ }).first().click();
      await page.getByRole('searchbox').last().fill('Paracetamol 500');
      await page.waitForTimeout(4000);
      await sh(page, 'O-full-search');
      if (process.env.V33_NAMES) await names('search');
      await page.getByRole('button', { name: /Order form/i }).or(page.getByText(/^Order form$/)).first().click();
      await page.waitForTimeout(3000);
      await sh(page, 'O-full-form');
      if (process.env.V33_NAMES) await names('form');
      const fill = async (sel: string, v: string) => { const f = page.locator(sel).first(); if (await f.isVisible().catch(() => false)) await f.fill(v); };
      const pick = async (sel: string, v: string) => { const f = page.locator(sel).first(); if (!(await f.isVisible().catch(() => false))) return; if (await f.inputValue().catch(() => '')) return; await f.click(); await f.fill(v); await page.getByRole('option', { name: new RegExp(v, 'i') }).first().click({ timeout: 5000 }).catch(() => undefined); };
      await fill('#doseSelection', '1');
      await pick('#dosingUnits', 'Tablet');
      await pick('#editRoute', 'Oral');
      await pick('#editFrequency', 'Once daily');
      await fill('#durationInput', '3');
      await pick('#durationUnitPlaceholder', 'Days');
      await fill('#quantityDispensed', '3');
      await pick('#dispensingUnits', 'Tablet');
      await fill('#prescriptionRefills', '0');
      await fill('#indication', 'Fever (VERIFY33 synthetic)');
      await sh(page, 'O-full-form-filled');
      await page.getByRole('button', { name: /^Save order$/ }).click();
      await page.waitForTimeout(2000);
      return signBasket();
    });
    await step('renew', async () => {
      await menu('Amlodipine', 'renew');
      await sh(page, 'O-full-renew-basket');
      if (process.env.V33_NAMES) await names('renew-basket');
      const save = page.getByRole('button', { name: /^Save order$/ });
      if (await save.isVisible().catch(() => false)) await save.click();
      return signBasket();
    });
    await step('stop-no-doses', async () => { await menu('Omeprazole', 'discontinue'); return signBasket(); });
    await step('stop-with-doses', async () => { await menu('Acetaminophen', 'discontinue'); return signBasket(); });
    await checks('full system', 'full', before, dose);
    rec('O', 'full system: no failed write', errs.length === 0, errs);
    await ctx.close();
  });
  test.afterAll(() => append('v33-summary.jsonl', { spec: 'orders', cfg: CFG, failures: failed() }));
});
