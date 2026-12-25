/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * ui-tester VERIFY34 (episodes 1.7.6, bundle 72927b7818fc): BUG-0351 / 0352 / 0353 / 0354 / 0355 / 0356 against their Expected.
 * BUG-0350 is the H check of verify33-taps. Fixtures: verify32_data / verify33_data (setup, orders extra*, lis), verify34_data missed.
 * Env: V33_TAG (c390 | c360), V33_X (extra | extra360), V33_VP, V33_THEME, V34_ONLY (comma list of P1..P5).
 */
import { REST, SPA, test, type Page } from '../fixtures';
import { append } from './persona-lib';
import { fillDrug } from './writes-lib';
import { CFG, MAR_RE, TAG, ax, ctxFor, failed, get, goDue, line, load, rec, saveBtn, sh, sheet, summary, timing, toast } from './verify33-lib';

const X = load(`v33-${process.env.V33_X ?? 'extra'}.json`).patients;
const S = load(`v33-${TAG}.json`).patients;
const FX = load(`fixtures-${TAG}.json`);
const ONLY = (process.env.V34_ONLY ?? '').split(',').filter(Boolean);
const on = (id: string) => !ONLY.length || ONLY.includes(id);
const txt = async (page: Page, sel = 'main') => (await page.locator(sel).first().innerText().catch(() => '')).replace(/\s+/g, ' ');

type Ctx = Awaited<ReturnType<typeof ctxFor>>;

/** Keeps the request body of each dose save, so a second save of the same dose can be sent on the renewed order. */
function keepBodies(c: Ctx) {
  const bodies: Array<any> = [];
  c.page.on('request', (r) => {
    if (r.method() === 'POST' && /\/ws\/rest\/v1\/encounter(\?|$)/.test(r.url())) bodies.push(r.postDataJSON?.() ?? null);
  });
  return bodies;
}
/** The same dose again, on another order: new uuids, the order uuid swapped. */
async function replay(c: Ctx, body: any, from: string, to: string) {
  const strip = (o: any): any => (Array.isArray(o) ? o.map(strip) : o && typeof o === 'object' ? Object.fromEntries(Object.entries(o).filter(([k]) => k !== 'uuid').map(([k, x]) => [k, strip(x)])) : o);
  const data = JSON.parse(JSON.stringify(strip(body)).split(from).join(to));
  if (data.encounterDatetime) data.encounterDatetime = new Date().toISOString().replace('Z', '+0000'); // the renewed order starts after the first save
  const r = await c.ctx.request.post(`${REST}/encounter`, { data, headers: { 'Content-Type': 'application/json', Accept: 'application/json' } });
  const b = await r.json().catch(() => null);
  return { status: r.status(), code: b?.error?.globalErrors?.[0]?.code ?? b?.error?.code, message: b?.error?.globalErrors?.[0]?.message ?? b?.error?.message, uuid: b?.uuid, sent: JSON.stringify(data).slice(0, 900) };
}
const marItems = async (patient: string, re: RegExp) => ((await get(`agenticmrs/mar?patient=${patient}`)).results ?? []).filter((x: any) => re.test(x.drug?.display ?? ''));
async function allMeds(page: Page, patient: string) {
  await page.goto(`${SPA}/patient/${patient}/medicines`);
  await page.getByRole('radio', { name: 'All medicines', exact: true }).or(page.getByRole('button', { name: 'All medicines', exact: true })).first().click({ timeout: 30_000 });
  await page.waitForTimeout(3500);
}
async function sign(page: Page) {
  const signBtn = page.getByRole('button', { name: /^Sign (order|\d+ orders?)$/ }).last();
  const review = page.getByRole('button', { name: /^Review (order|\d+ orders?)$/ }).last();
  await signBtn.or(review).first().waitFor({ timeout: 20_000 }).catch(() => undefined);
  if (!(await signBtn.isVisible().catch(() => false)) && (await review.isVisible().catch(() => false))) await review.click();
  const ok = await signBtn.waitFor({ timeout: 20_000 }).then(() => true).catch(() => false);
  const reviewText = await txt(page);
  if (!ok) {
    await sh(page, `sign-missing-${Date.now()}`);
    const names = await page.getByRole('button').evaluateAll((bs) => bs.map((b) => b.getAttribute('aria-label') || (b as HTMLElement).innerText).slice(0, 40));
    return { reviewText, signed: '', names, url: page.url() };
  }
  await signBtn.click();
  return { reviewText, signed: await toast(page, /signed/i, 20_000) };
}
const prnRow = (page: Page) => page.locator('[data-testid="medicines-due"] li').filter({ hasText: /^Paracetamol 500mg/ }).first();
async function givePrn(n: Ctx, patient: string) {
  await goDue(n.page, patient);
  const b = n.page.getByRole('button', { name: 'Give: Paracetamol 500mg' }).first();
  const words = (await prnRow(n.page).innerText().catch(() => '')).replace(/\s+/g, ' ');
  if (!(await b.isEnabled().catch(() => false))) return { enabled: false, words };
  await b.click();
  await sheet(n.page).waitFor();
  await sheet(n.page).getByRole('button', { name: /^pain$/i }).first().click().catch(() => undefined);
  const sheetWords = (await sheet(n.page).innerText()).replace(/\s+/g, ' ');
  const k = n.saves.length;
  await saveBtn(n.page).click();
  const ok = await toast(n.page, /^Recorded: Paracetamol/);
  for (let i = 0; i < 40 && n.saves.length === k; i++) await n.page.waitForTimeout(250);
  await n.page.waitForTimeout(1200);
  return { enabled: true, words, sheetWords, ok, save: n.saves[n.saves.length - 1] };
}
const dbAsNeeded = async (order: string) => {
  const o = await get(`order/${order}?v=custom:(uuid,action,asNeeded,asNeededCondition,previousOrder:(uuid),dateStopped)`);
  return { action: o.action, asNeeded: o.asNeeded, asNeededCondition: o.asNeededCondition ?? null, previous: o.previousOrder?.uuid ?? null };
};

test.describe(`VERIFY34 bugs ${CFG}`, () => {
  test.setTimeout(600_000);

  test('P1 BUG-0352 as-needed renew + BUG-0354 reason kept', async ({ browser }) => {
    test.skip(!on('P1'));
    const p = X.phone;
    const n = await ctxFor(browser, 'login-nurse');
    const bodies = keepBodies(n);
    const a = await givePrn(n, p.uuid);
    await goDue(n.page, p.uuid);
    const blockedBefore = await n.page.getByRole('button', { name: 'Give: Paracetamol 500mg' }).isDisabled().catch(() => null);
    const firstBody = bodies[bodies.length - 1];
    const d = await ctxFor(browser, 'login-doctor');
    await allMeds(d.page, p.uuid);
    await d.page.getByRole('button', { name: /^Renew Paracetamol/ }).first().click();
    const s = await sign(d.page);
    await sh(d.page, 'P1-renew-signed');
    rec('BUG-0354', 'Renew review shows "As needed for: pain"', /As needed for:? pain/i.test(s.reviewText), s.reviewText.match(/[^.]{0,40}[Aa]s needed[^.]{0,60}/)?.[0] ?? s.reviewText.slice(0, 300));
    await d.ctx.close();
    const items = await marItems(p.uuid, /Paracetamol/);
    const renewed = items.find((x: any) => x.order !== p.orders.para);
    rec('BUG-0352', 'as-needed renew: the renewed order is on the list (precondition)', Boolean(renewed) && Boolean(s.signed), { signed: s.signed, items: items.map((x: any) => x.order) });
    if (renewed) {
      const o = await dbAsNeeded(renewed.order);
      rec('BUG-0354', 'renewed order keeps as_needed_condition "pain"', o.asNeeded === true && /pain/i.test(o.asNeededCondition ?? ''), o);
      rec('BUG-0352', 'server: renewed item carries the earlier dose (prn.last earlierOrder / nextAllowedAt)', Boolean(renewed.prn?.nextAllowedAt) && (renewed.records ?? []).some((r: any) => r.earlierOrder === true), { prn: renewed.prn, records: (renewed.records ?? []).map((r: any) => ({ s: r.status, earlier: r.earlierOrder, order: r.order })) });
    }
    await goDue(n.page, p.uuid);
    await prnRow(n.page).scrollIntoViewIfNeeded().catch(() => undefined);
    const words = (await prnRow(n.page).innerText().catch(() => '')).replace(/\s+/g, ' ');
    const disabled = await n.page.getByRole('button', { name: 'Give: Paracetamol 500mg' }).isDisabled().catch(() => null);
    await sh(n.page, 'P1-prn-after-renew');
    await ax(n.page, 'BUG-0352', 'Due after as-needed renew');
    rec('BUG-0352', 'as-needed renew: Give disabled, row names the earlier dose', a.enabled === true && Boolean(a.ok) && blockedBefore === true && disabled === true && /earlier order/.test(words) && /next allowed/i.test(words), { first: { ok: a.ok, status: a.save?.status }, blockedBefore, disabled, words });
    if (renewed && firstBody) {
      const r = await replay(n, firstBody, p.orders.para, renewed.order);
      rec('BUG-0352', 'as-needed renew: a second save on the renewed order is refused, words name the earlier order', r.status === 400 && /agenticmrs\.mar\.(tooSoon|duplicate)/.test(r.code ?? '') && /earlier order/i.test(r.message ?? ''), r);
      // the phone's words for that refusal (MOCKED list: the hold removed, so Give is enabled; the server is real)
      await n.page.route(MAR_RE, async (rt) => {
        const res = await rt.fetch();
        const j = await res.json().catch(() => null);
        for (const it of j?.results ?? []) if (/Paracetamol/.test(it.drug?.display ?? '') && it.prn) { it.prn.nextAllowedAt = null; it.prn.limitReached = false; }
        await rt.fulfill({ response: res, json: j });
      });
      const m = await givePrn(n, p.uuid);
      const note = (await n.page.getByTestId('medicines-due').innerText().catch(() => '')).replace(/\s+/g, ' ');
      await sh(n.page, 'P1-prn-refused-mocked');
      rec('BUG-0352', 'MOCKED hold removed: Save is refused on the phone with the server words naming the earlier order', m.enabled === true && !m.ok && m.save?.status === 400 && /earlier order/i.test(note), { save: m.save, note: note.match(/Not recorded[^]*?\)\.?|[^.]*earlier order[^.]*\./)?.[0] ?? note.slice(0, 300) });
      await n.page.unroute(MAR_RE);
    }
    await n.ctx.close();
  });

  test('P2 BUG-0352 scheduled renew: the slot reads given', async ({ browser }) => {
    test.skip(!on('P2'));
    const p = X.phone;
    const n = await ctxFor(browser, 'login-nurse');
    const bodies = keepBodies(n);
    await goDue(n.page, p.uuid);
    // case 2 of the bug: the slot whose time is still ahead but whose window is open (given before its time)
    const pre = (await marItems(p.uuid, /Acetaminophen/))[0];
    const ahead = pre?.slots?.find((x: any) => Date.parse(x.scheduled) > Date.now() && Date.parse(x.windowStart) <= Date.now() && !x.record);
    const at = ahead ? new Date(ahead.scheduled).toISOString().slice(11, 16) : 'none';
    rec('BUG-0352', `precondition: a slot ahead of now with its window open (${at})`, Boolean(ahead), ahead ?? pre?.slots?.slice(0, 3));
    const b = n.page.locator('[data-testid="medicines-due"] li').filter({ hasText: /^Acetaminophen 325 mg/ }).filter({ hasText: at }).getByRole('button', { name: 'Given: Acetaminophen 325 mg' }).first();
    const shown = await b.isVisible().catch(() => false);
    let first: any = { shown };
    if (shown) {
      await b.click();
      await sheet(n.page).waitFor();
      const tm = await timing(n.page);
      await saveBtn(n.page).click();
      first = { shown, tm, ok: await toast(n.page, /^Recorded: Acetaminophen/), save: n.saves[n.saves.length - 1] };
      await n.page.waitForTimeout(1500);
    }
    const body = bodies[bodies.length - 1];
    const slotAt = body ? (JSON.stringify(body).match(/"(\d{4}-\d\d-\d\dT\d\d:\d\d[^"]*)"/g) ?? []).slice(0, 4) : [];
    const before = (await marItems(p.uuid, /Acetaminophen/))[0];
    const givenSlot = before?.slots?.find((x: any) => x.record && x.record.uuid === first.save?.uuid) ?? before?.slots?.find((x: any) => /given/i.test(x.status ?? ''));
    const d = await ctxFor(browser, 'login-doctor');
    await allMeds(d.page, p.uuid);
    await d.page.getByRole('button', { name: /^Renew Acetaminophen/ }).first().click();
    const s = await sign(d.page);
    await d.ctx.close();
    const after = await marItems(p.uuid, /Acetaminophen/);
    const renewed = after.find((x: any) => x.order !== before?.order);
    const same = renewed?.slots?.find((x: any) => x.scheduled === givenSlot?.scheduled);
    rec('BUG-0352', 'scheduled renew: server slot of the renewed order reads given (earlier order record)', Boolean(first.ok) && Boolean(s.signed) && Boolean(same) && /given/i.test(same?.status ?? '') && same?.record?.earlierOrder === true, { first: { ok: first.ok, tm: first.tm }, signed: s.signed, givenSlot, same, slotsAfter: renewed?.slots?.slice(0, 4).map((x: any) => `${x.scheduled} ${x.status}`) });
    await summary(n.page, p.uuid);
    await n.page.waitForTimeout(2500);
    const l = await line(n.page);
    await goDue(n.page, p.uuid);
    const due = await txt(n.page, '[data-testid="medicines-due"]');
    await sh(n.page, 'P2-due-after-renew');
    await ax(n.page, 'BUG-0352', 'Due after scheduled renew');
    const hhmm = givenSlot?.scheduled ? new Date(givenSlot.scheduled).toISOString().slice(11, 16) : '??';
    const slotRow = n.page.locator('[data-testid="medicines-due"] li').filter({ hasText: /^Acetaminophen 325 mg/ }).filter({ hasText: hhmm }).filter({ has: n.page.getByRole("button", { name: /^Given: / }) });
    const offered = await slotRow.count();
    rec('BUG-0352', `scheduled renew: Due does not offer the ${hhmm} slot again (no Given button on it)`, offered === 0, { offered, summary: l, due: due.slice(0, 700) });
    if (renewed && body) {
      const r = await replay(n, body, before.order, renewed.order);
      rec('BUG-0352', 'scheduled renew: Given again for that slot on the renewed order is refused (duplicate), words name the earlier order', r.status === 400 && /agenticmrs\.mar\.duplicate/.test(r.code ?? '') && /earlier order/i.test(r.message ?? ''), { ...r, slotAt });
    }
    await n.ctx.close();
  });

  test('P3 BUG-0353 inpatient; BUG-0355 sign again; BUG-0352 Change dose; stop + order again', async ({ browser }) => {
    test.skip(!on('P3'));
    const d = await ctxFor(browser, 'login-doctor');
    await allMeds(d.page, S.none.uuid);
    const t = await txt(d.page);
    await sh(d.page, 'P3-all-medicines-inpatient');
    await ax(d.page, 'BUG-0353', 'All medicines with inpatient orders');
    const nInp = (t.match(/Inpatient order/g) ?? []).length;
    rec('BUG-0353', 'two inpatient orders: listed, marked "Inpatient order", read-only line, no Renew', !/No medicines ordered/.test(t) && /Vitamin C|Ascorbic/i.test(t) && /Paracetamol/.test(t) && nInp >= 2 && /can't be renewed, changed or stopped here/.test(t) && (await d.page.getByRole('button', { name: /^Renew / }).count()) === 0, { nInp, t: t.slice(0, 500) });

    const p = X.full;
    const n = await ctxFor(browser, 'login-nurse');
    const a = await givePrn(n, p.uuid);
    rec('BUG-0352', 'Change dose precondition: as-needed dose given', Boolean(a.ok), a);
    // BUG-0355
    await allMeds(d.page, p.uuid);
    await d.page.getByRole('button', { name: 'Add medicine', exact: true }).or(d.page.getByRole('link', { name: 'Add medicine', exact: true })).first().click();
    const m = d.page.getByRole('radio', { name: 'Meds' });
    if (await m.isVisible({ timeout: 5000 }).catch(() => false)) await m.click();
    await fillDrug({ page: d.page } as any, 'Paracetamol 500', /^Paracetamol 500mg\b/);
    await d.page.getByRole('button', { name: /^Review (order|\d+ orders?)$/ }).last().click();
    await d.page.getByRole('button', { name: /^Sign (order|\d+ orders?)$/ }).last().click();
    await d.page.waitForTimeout(5000);
    const r = await txt(d.page);
    await sh(d.page, 'P3-sign-already-active');
    await ax(d.page, 'BUG-0355', 'Order not signed, already active');
    const renewBtn = await d.page.getByRole('button', { name: /^Renew/ }).count();
    const changeBtn = await d.page.getByRole('button', { name: /^Change dose/ }).count();
    rec('BUG-0355', 'sign a medicine already active: words say so, Renew / Change dose offered', /already an active order for this patient/.test(r) && !/did not respond/.test(r) && renewBtn > 0 && changeBtn > 0, { words: r.match(/Order not signed[^]*?instead\./)?.[0] ?? r.slice(-400), renewBtn, changeBtn });
    // BUG-0352 Change dose (from the All medicines list, a fresh page)
    await allMeds(d.page, p.uuid);
    await d.page.getByRole('button', { name: /^Actions for Paracetamol/ }).first().click();
    await d.page.getByRole('button', { name: /^Change dose of Paracetamol/ }).first().click();
    await d.page.getByLabel('Dose', { exact: true }).fill('2');
    const c = await sign(d.page);
    await sh(d.page, 'P3-change-dose-signed');
    const basket = /\b2 orders\b/.test(c.reviewText);
    rec('BUG-0354', 'Change dose review keeps "As needed for: pain"', /As needed for:? pain/i.test(c.reviewText), c.reviewText.match(/[^.]{0,40}[Aa]s needed[^.]{0,60}/)?.[0] ?? '');
    await goDue(n.page, p.uuid);
    await prnRow(n.page).scrollIntoViewIfNeeded().catch(() => undefined);
    const words = (await prnRow(n.page).innerText().catch(() => '')).replace(/\s+/g, ' ');
    const disabled = await n.page.getByRole('button', { name: 'Give: Paracetamol 500mg' }).isDisabled().catch(() => null);
    await sh(n.page, 'P3-after-change-dose');
    rec('BUG-0352', 'as-needed dose given, then Change dose: Give still disabled, row names the earlier order', Boolean(c.signed) && disabled === true && /earlier order/.test(words), { signed: c.signed, basketOf2: basket, words, disabled });
    // stop + order again
    await allMeds(d.page, p.uuid);
    await d.page.getByRole('button', { name: /^Actions for Paracetamol/ }).first().click();
    await d.page.getByRole('button', { name: /^Stop Paracetamol/ }).first().click();
    await d.page.getByRole('button', { name: 'Stop medicine', exact: true }).click();
    const stopped = await toast(d.page, /Medicine stopped/i, 20_000);
    await allMeds(d.page, p.uuid);
    await d.page.getByRole('button', { name: /^Order Paracetamol.* again$/ }).first().click();
    const g = await sign(d.page);
    await sh(d.page, 'P3-order-again-signed');
    rec('BUG-0354', 'Order again review keeps "As needed for: pain"', /As needed for:? pain/i.test(g.reviewText), g.reviewText.match(/[^.]{0,40}[Aa]s needed[^.]{0,60}/)?.[0] ?? '');
    const items = await marItems(p.uuid, /Paracetamol/);
    rec('BUG-0352', 'stop + order again: server marks the new item SAME_DRUG_OTHER_ORDER', items.some((x: any) => JSON.stringify(x.warnings ?? x.warning ?? x).includes('SAME_DRUG_OTHER_ORDER')), { stopped, signed: g.signed, items: items.map((x: any) => ({ order: x.order, warnings: x.warnings, prn: x.prn })) });
    await goDue(n.page, p.uuid);
    await prnRow(n.page).scrollIntoViewIfNeeded().catch(() => undefined);
    const w2 = (await prnRow(n.page).innerText().catch(() => '')).replace(/\s+/g, ' ');
    await sh(n.page, 'P3-order-again-due');
    const g2 = await givePrn(n, p.uuid);
    const after = await txt(n.page, '[data-testid="medicines-due"]');
    await sh(n.page, 'P3-order-again-saved');
    rec('BUG-0352', 'stop + order again: row badge "Check other order"', /Check other order/.test(w2), w2);
    rec('BUG-0352', 'stop + order again: sheet warns before Save (given at ... on another order / has another order)', /(was given .* on another order|has another order for this patient)/.test(g2.sheetWords ?? ''), (g2.sheetWords ?? '').match(/[^.]*another order[^.]*\.[^.]*\./)?.[0] ?? g2);
    rec('BUG-0352', 'stop + order again: Save still allowed (201), saved line warns', g2.save?.status === 201 && Boolean(g2.ok) && /another order for this patient/.test(after), { save: g2.save, ok: g2.ok, after: after.match(/[^.]*another order for this patient[^.]*\./)?.[0] ?? '' });
    await ax(n.page, 'BUG-0352', 'Due after stop + order again save');
    await n.ctx.close();
    await d.ctx.close();
  });

  test('P4 BUG-0351 allergy line while the due list is loading or failed', async ({ browser }) => {
    test.skip(!on('P4'));
    for (const how of ['failed', 'loading'] as const) {
      const x = await ctxFor(browser, 'login-nurse');
      await x.page.route(MAR_RE, (r) => (how === 'failed' ? r.fulfill({ status: 500, contentType: 'application/json', body: '{}' }) : undefined));
      await x.page.goto(`${SPA}/patient/${S.none.uuid}/medicines?view=due`);
      await x.page.getByTestId('mar-safety-strip').waitFor({ timeout: 30_000 });
      await x.page.waitForTimeout(how === 'failed' ? 5000 : 200);
      const t = await txt(x.page, '[data-testid="mar-safety-strip"]');
      await sh(x.page, `P4-allergy-${how}`);
      if (how === 'failed') await ax(x.page, 'BUG-0351', 'Due, list failed');
      rec('BUG-0351', `allergies never recorded, due list ${how}: "Allergies not recorded. Ask the patient..." (or loading), never "No known allergies"`, !/No known allergies/.test(t) && /(Allergies not recorded\. Ask the patient before you give a medicine\.|Loading allergies|couldn't be checked)/.test(t), t);
      await x.page.waitForTimeout(4000);
      const later = await txt(x.page, '[data-testid="mar-safety-strip"]');
      rec('BUG-0351', `allergies never recorded, due list ${how}, settled: never "No known allergies"`, !/No known allergies/.test(later), later);
      await x.page.goto(`${SPA}/patient/${FX.P.uuid}/medicines?view=due`);
      await x.page.getByTestId('mar-safety-strip').waitFor({ timeout: 30_000 });
      await x.page.waitForTimeout(4000);
      const t2 = await txt(x.page, '[data-testid="mar-safety-strip"]');
      rec('BUG-0351', `recorded allergy, due list ${how}: still shown`, /Amoxicillin/.test(t2), t2);
      await x.ctx.close();
    }
    // slow allergy read: the strip says it is loading, never "No known allergies"
    const z = await ctxFor(browser, 'login-nurse');
    await z.page.route(/\/allergy(\?|\/|$)|AllergyIntolerance/, async (r) => { await new Promise((res) => setTimeout(res, 6000)); await r.continue().catch(() => undefined); });
    await z.page.goto(`${SPA}/patient/${S.none.uuid}/medicines?view=due`);
    await z.page.getByTestId('mar-safety-strip').waitFor({ timeout: 30_000 });
    const early = await txt(z.page, '[data-testid="mar-safety-strip"]');
    await sh(z.page, 'P4-allergy-read-slow');
    rec('BUG-0351', 'allergy read held 6 s: never "No known allergies" meanwhile', !/No known allergies/.test(early), early);
    await z.ctx.close();
    const y = await ctxFor(browser, 'login-nurse');
    await summary(y.page, S.none.uuid);
    await y.page.waitForTimeout(2500);
    rec('BUG-0351', 'same patient, summary: "Allergies not recorded"', /Allergies not recorded/.test(await y.page.locator('body').innerText()), '');
    await y.ctx.close();
  });

  test('P5 BUG-0356 a dose missed 12-24 h ago: summary, Due, ward, Tasks', async ({ browser }) => {
    test.skip(!on('P5'));
    const p = load('v33-missed.json').patients.missed;
    const slot = (await get(`agenticmrs/mar?patient=${p.uuid}&from=${encodeURIComponent(new Date(Date.now() - 23 * 3600_000).toISOString())}`)).results?.[0]?.slots ?? [];
    const missed = slot.find((s: any) => /overdue/i.test(s.status ?? ''));
    const ageH = missed ? (Date.now() - Date.parse(missed.scheduled)) / 3600_000 : -1;
    rec('BUG-0356', 'precondition: the missed slot is between 12 and 24 h old', ageH > 12 && ageH < 24, { ageH: Number(ageH.toFixed(2)), missed });
    const x = await ctxFor(browser, 'login-nurse', { location: FX.ward });
    await summary(x.page, p.uuid);
    await x.page.waitForTimeout(3000);
    const l = await line(x.page);
    await sh(x.page, 'P5-summary');
    rec('BUG-0356', 'summary row counts it overdue, not "No doses due now."', /overdue/i.test(l) && !/No doses due now/.test(l), l);
    await goDue(x.page, p.uuid);
    const due = await txt(x.page, '[data-testid="medicines-due"]');
    await sh(x.page, 'P5-due');
    await ax(x.page, 'BUG-0356', 'Due with an old missed dose');
    // proposal 5.3: "Not recorded" only once the next slot has come (once daily: tomorrow); before that the slot is "Overdue"
    const nr = missed?.notRecorded === true;
    rec('BUG-0356', `Due: Amlodipine in the Overdue group${nr ? ', "Not recorded"' : ' (next slot not come yet, so no "Not recorded" label)'}`, /Overdue 1 Amlodipine/.test(due) && (nr ? /Not recorded/.test(due) : true), due.slice(0, 500));
    const reqs = x.mar.map((m) => m.url).filter((u) => /patient=/.test(u));
    rec('BUG-0356', 'phone sends from = now - 24 h (late_entry_max_hours), no to', reqs.some((u) => /from=/.test(u) && !/[?&]to=/.test(u)), reqs.slice(-3));
    const findRow = async (where: string) => {
      const btn = x.page.getByRole('button', { name: new RegExp(`^Open medicines due for ${p.name}`) }).first();
      await btn.waitFor({ timeout: 30_000 }).catch(() => undefined);
      const name = (await btn.getAttribute('aria-label').catch(() => null)) ?? '(no row)';
      await sh(x.page, `P5-${where}`);
      rec('BUG-0356', `${where}: the patient's row counts 1 overdue`, /1 overdue/.test(name), name);
    };
    await x.page.goto(`${SPA}/ward/${FX.ward}`);
    await x.page.getByRole('button', { name: /^Medicines/ }).or(x.page.getByRole('tab', { name: /^Medicines/ })).or(x.page.getByRole('radio', { name: /^Medicines/ })).first().click({ timeout: 30_000 });
    await findRow('ward Medicines');
    await ax(x.page, 'BUG-0356', 'ward Medicines');
    await x.page.goto(`${SPA}/tasks`);
    await findRow('Tasks');
    await ax(x.page, 'BUG-0356', 'Tasks');
    await x.ctx.close();
  });
  test('P6 probe: missed slots of an order that is then renewed', async ({ browser }) => {
    test.skip(!on('P6'));
    const p = load(`v33-${process.env.V34_RM ?? 'rm390'}.json`).patients.rm;
    const from = encodeURIComponent(new Date(Date.now() - 24 * 3600_000).toISOString());
    const before = (await get(`agenticmrs/mar?patient=${p.uuid}&from=${from}`));
    const n = await ctxFor(browser, 'login-nurse');
    await summary(n.page, p.uuid);
    await n.page.waitForTimeout(2500);
    const l0 = await line(n.page);
    await goDue(n.page, p.uuid);
    const d0 = await txt(n.page, '[data-testid="medicines-due"]');
    await sh(n.page, 'P6-due-before-renew');
    const d = await ctxFor(browser, 'login-doctor');
    await allMeds(d.page, p.uuid);
    const renewForm = await txt(d.page);
    await d.page.getByRole('button', { name: /^Renew Acetaminophen/ }).first().click();
    const s = await sign(d.page);
    await d.ctx.close();
    const after = (await get(`agenticmrs/mar?patient=${p.uuid}&from=${from}`));
    await summary(n.page, p.uuid);
    await n.page.waitForTimeout(2500);
    const l1 = await line(n.page);
    await goDue(n.page, p.uuid);
    const d1 = await txt(n.page, '[data-testid="medicines-due"]');
    await sh(n.page, 'P6-due-after-renew');
    const slots = (r: any) => (r.results ?? []).map((x: any) => ({ order: x.order, slots: x.slots.slice(0, 4).map((y: any) => `${y.scheduled.slice(11, 16)} ${y.status}${y.notRecorded ? ' notRecorded' : ''}`) }));
    rec('P6', 'unrecorded overdue slots before a renewal stay visible after it (Overdue, "Not recorded")', (before.counts?.overdue ?? 0) > 0 && (after.counts?.overdue ?? 0) >= (before.counts?.overdue ?? 0) && /Overdue/.test(d1), { signed: s.signed, before: { counts: before.counts, slots: slots(before), summary: l0, due: d0.slice(0, 300) }, after: { counts: after.counts, slots: slots(after), summary: l1, due: d1.slice(0, 300) }, renewWarns: renewForm.match(/[^.]*(overdue|not recorded|missed)[^.]*\./i)?.[0] ?? null });
    // can the missed dose still be recorded anywhere? Try the old order (stopped) for the newest overdue slot
    const od = (before.results ?? [])[0]?.slots?.filter((y: any) => y.status === 'overdue').pop();
    if (od) {
      const body = { patient: p.uuid, visit: p.visit, location: '44c3efb0-2583-4c80-a79e-1f756a03c0a1', encounterType: '5c0a1f57-0074-4a10-9a01-000000000001', encounterDatetime: new Date().toISOString().replace('Z', '+0000'),
        obs: [{ concept: '3a7d0174-0000-4000-8000-000000000100', order: p.orders.acet, groupMembers: [{ concept: '3a7d0174-0000-4000-8000-000000000101', value: '3a7d0174-0000-4000-8000-000000000011' }, { concept: '3a7d0174-0000-4000-8000-000000000106', value: od.scheduled.replace('Z', '.000+0000') }, { concept: '3a7d0174-0000-4000-8000-000000000103', value: 1 }, { concept: '3a7d0174-0000-4000-8000-000000000108', value: 'Recorded after downtime' }] }] };
      const r = await n.ctx.request.post(`${REST}/encounter`, { data: body, headers: { Accept: 'application/json' } });
      const j = await r.json().catch(() => null);
      append('v33.jsonl', { cfg: CFG, flow: 'P6', check: 'info: late entry of the missed slot on the old (renewed) order', pass: true, detail: { slot: od.scheduled, status: r.status(), code: j?.error?.globalErrors?.[0]?.code, message: j?.error?.globalErrors?.[0]?.message ?? j?.error?.message, uuid: j?.uuid } });
      console.log('info P6 late entry on old order', r.status(), JSON.stringify(j?.error?.globalErrors?.[0] ?? j?.uuid ?? '').slice(0, 300));
    }
    await n.ctx.close();
  });
  test.afterAll(() => append('v34-summary.jsonl', { spec: 'bugs', cfg: CFG, failures: failed() }));
});
