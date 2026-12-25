/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * ui-tester VERIFY37 (episodes 1.7.9, bundle 399877b39c3b): BUG-0364 on the phone. The doctor Renews / Changes the dose (1 -> 2) just
 * after a dose time while its window is open (hh:30-hh+1:00 for the hourly fixtures); the nurse gives that dose on time.
 * Expect: the slot is the new order's own row (no "earlier order" line, "2 Tablet" after Change dose), Given = 201 on the new order,
 * stored warning SLOT_OPEN_AT_RENEWAL, stored dose = the new dose; REST with the old dose is refused; closed-window slots stay carried
 * ("earlier order · 1 Tablet").
 * Fixtures: tests/e2e/tools/verify36_data.py setup <tag> (rn 290 min, cd 230 min; synthetic "Ivo Zzvk..." patients).
 * Env: V37_TAG, V37_ONLY (R,C), V33_VP, V33_THEME. Rows -> results/v33.jsonl via verify33-lib rec().
 */
import { REST, SPA, test, type Page } from '../fixtures';
import { append } from './persona-lib';
import { CFG, ax, ctxFor, failed, get, goDue, load, rec, saveBtn, sh, sheet, timing, toast } from './verify33-lib';

const F = load(`v33-${process.env.V37_TAG ?? 'v37a390'}.json`);
const PT = F.patients;
const BEFORE = process.env.V37_BEFORE === '1'; // renewal just before the dose time (hh:00-hh:30): same slot, own, no SLOT_OPEN_AT_RENEWAL
const ONLY = (process.env.V37_ONLY ?? '').split(',').filter(Boolean);
const on = (id: string) => !ONLY.length || ONLY.includes(id);
const C = '3a7d0174-0000-4000-8000-000000000';
const hm = (iso: string) => new Date(iso).toISOString().slice(11, 16);
const txt = async (page: Page, sel = 'main') => (await page.locator(sel).first().innerText().catch(() => '')).replace(/\s+/g, ' ');
type Ctx = Awaited<ReturnType<typeof ctxFor>>;
const from24 = () => encodeURIComponent(new Date(Date.now() - 24 * 3600_000).toISOString());
const mar = async (patient: string) => get(`agenticmrs/mar?patient=${patient}&from=${from24()}`);
const brief = (j: any) => (j.results ?? []).map((x: any) => ({ order: x.order?.slice(0, 8), dose: x.dose, slots: (x.slots ?? []).filter((s: any) => s.status !== 'later').map((s: any) => `${hm(s.scheduled)} ${s.status}${s.earlierOrder ? ` E:${String(s.order).slice(0, 8)}` : ''} d${s.dose}`) }));
async function stored(uuid: string) {
  const j = await get(`encounter/${uuid}?v=custom:(voided,obs:(order:(uuid),concept:(uuid),groupMembers:(concept:(uuid),value)))`);
  const g = (j.obs ?? []).find((o: any) => o.concept?.uuid === `${C}100`) ?? (j.obs ?? [])[0];
  const m: Record<string, unknown> = {};
  for (const x of g?.groupMembers ?? []) m[String(x.concept?.uuid).slice(-3)] = x.value && typeof x.value === 'object' ? String(x.value.uuid ?? x.value.display).replace(C, '') : x.value;
  return { order: g?.order?.uuid ?? null, m, flat: JSON.stringify(m) };
}
async function allMeds(page: Page, patient: string) {
  await page.goto(`${SPA}/patient/${patient}/medicines`);
  await page.getByRole('radio', { name: 'All medicines', exact: true }).or(page.getByRole('button', { name: 'All medicines', exact: true })).first().click({ timeout: 30_000 });
  await page.waitForTimeout(3500);
}
async function sign(page: Page) {
  const signBtn = page.getByRole('button', { name: /^Sign (order|\d+ orders?)$/ }).last();
  const review = page.getByRole('button', { name: /^Review (order|\d+ orders?)$/ }).last();
  await signBtn.or(review).first().waitFor({ timeout: 20_000 }).catch(() => undefined);
  if (!(await signBtn.isVisible().catch(() => false)) && (await review.isVisible().catch(() => false))) await review.click({ timeout: 5000 }).catch(() => undefined);
  const ok = await signBtn.waitFor({ timeout: 20_000 }).then(() => true).catch(() => false);
  if (!ok) return { signed: '', at: '' };
  await signBtn.click();
  const signed = await toast(page, /signed/i, 20_000);
  return { signed, at: new Date().toISOString() };
}
async function lastSave(n: Ctx, k: number) {
  for (let i = 0; i < 60 && n.saves.length === k; i++) await n.page.waitForTimeout(250);
  await n.page.waitForTimeout(800);
  return n.saves[n.saves.length - 1];
}
const dueRows = (page: Page, drug: RegExp) => page.locator('[data-testid="medicines-due"] li').filter({ hasText: drug })
  .evaluateAll((els) => els.map((e) => ({ carried: Boolean(e.querySelector('[data-testid="mar-earlier-slot-line"]')), text: (e as HTMLElement).innerText.replace(/\s+/g, ' ').trim() })));
/** The own (not carried) row of the slot at `at`. */
const ownRow = (page: Page, drug: RegExp, at: string) =>
  page.locator('[data-testid="medicines-due"] li').filter({ hasText: drug }).filter({ hasText: new RegExp(`Every hour\\s*${at}`) })
    .filter({ hasNot: page.getByTestId('mar-earlier-slot-line') }).first();

/** Renew / Change dose after the open slot's time, then the checks. `newDose` 1 = Renew. */
async function run(browser: any, flow: string, p: any, newDose: number) {
  const DRUG = /^Acetaminophen 325 mg/;
  const NAME = 'Acetaminophen 325 mg';
  const before = await mar(p.uuid);
  const slots0 = (before.results ?? [])[0]?.slots ?? [];
  const dn0 = slots0.find((s: any) => s.status === 'due_now');
  const od0 = slots0.filter((s: any) => s.status === 'overdue');
  const nowMs = Date.now();
  rec(flow, BEFORE ? 'precondition: a due-now slot whose time is still ahead (window open) + >= 2 closed overdue slots' : 'precondition: a due-now slot whose time has passed (window open) + >= 2 closed overdue slots', Boolean(dn0) && (Date.parse(dn0?.scheduled) < nowMs) !== BEFORE && od0.length >= 2, brief(before));
  if (!dn0) return;
  const at = hm(dn0.scheduled);
  const d = await ctxFor(browser, 'login-doctor');
  await allMeds(d.page, p.uuid);
  if (newDose === 1) await d.page.getByRole('button', { name: /^Renew Acetaminophen/ }).first().click();
  else {
    await d.page.getByRole('button', { name: /^Actions for Acetaminophen/ }).first().click();
    await d.page.getByRole('button', { name: /^Change dose of Acetaminophen/ }).first().click();
    await d.page.getByLabel('Dose', { exact: true }).fill(String(newDose));
  }
  const s = await sign(d.page);
  await sh(d.page, `${flow}-signed`);
  await d.ctx.close();
  const inWindow = Boolean(s.at) && (BEFORE ? Date.parse(s.at) < Date.parse(dn0.scheduled) && Date.parse(s.at) > Date.parse(dn0.scheduled) - 30 * 60_000
    : Date.parse(s.at) > Date.parse(dn0.scheduled) && Date.parse(s.at) < Date.parse(dn0.scheduled) + 30 * 60_000);
  rec(flow, `signed ${BEFORE ? 'before' : 'after'} the ${at} dose time, inside its window (${s.at.slice(11, 19)})`, Boolean(s.signed) && inWindow, s);

  const after = await mar(p.uuid);
  const it = (after.results ?? []).find((x: any) => x.order !== p.orders.acet);
  const same = (it?.slots ?? []).filter((x: any) => x.scheduled === dn0.scheduled);
  rec(flow, `server: the ${at} slot is listed once, on the new order (earlierOrder false, order = new, dose ${newDose}), due now`,
    Boolean(it) && same.length === 1 && same[0].earlierOrder === false && same[0].order === it.order && same[0].status === 'due_now' && Number(same[0].dose ?? it.dose) === newDose, brief(after));
  const car = (it?.slots ?? []).filter((x: any) => x.earlierOrder === true);
  rec(flow, 'server: the closed-window slots stay carried on the earlier order, dose 1', car.length === od0.length && car.every((c: any) => c.order === p.orders.acet && c.dose === 1 && c.status === 'overdue'), { carried: car.map((c: any) => `${hm(c.scheduled)} ${c.status} d${c.dose}`) });

  const n = await ctxFor(browser, 'login-nurse');
  const bodies: Array<any> = [];
  n.page.on('request', (r) => { if (r.method() === 'POST' && /\/ws\/rest\/v1\/encounter(\?|$)/.test(r.url())) bodies.push(r.postDataJSON?.() ?? null); });
  await goDue(n.page, p.uuid);
  const rows = await dueRows(n.page, DRUG);
  const lines = await n.page.getByTestId('mar-earlier-slot-line').allInnerTexts();
  await sh(n.page, `${flow}-due-after`);
  await ax(n.page, flow, 'Due after the renewal with the open slot taken over');
  const own = rows.filter((r) => !r.carried && new RegExp(`Every hour ${at}\\b`).test(r.text));
  rec(flow, `Due: the ${at} row is an own row reading "${newDose} Tablet · Oral · Every hour ${at}", no "earlier order" line`, own.length === 1 && own[0].text.includes(`${newDose} Tablet · Oral · Every hour ${at}`) && !lines.some((l) => l.startsWith(`${at} ·`)), { rows, lines });
  rec(flow, 'Due: the closed slots stay "HH:MM · Not recorded · earlier order · 1 Tablet"', lines.length === od0.length && lines.every((x) => /^\d\d:\d\d · ((Not recorded|Overdue) · )?earlier order · 1 Tablet$/.test(x.trim())), lines);
  if (newDose !== 1) rec(flow, 'Due: no "2 Tablet" on a carried row', rows.filter((r) => r.carried).every((r) => !/2 Tablet/.test(r.text)), rows.filter((r) => r.carried));

  // REST first with the old dose (Change dose): refused, nothing stored
  if (newDose !== 1) {
    for (const [shape, order] of [['obs.order = new order', it?.order], ['obs.order = earlier order', p.orders.acet]] as const) {
      const body = {
        patient: p.uuid, visit: p.visit, location: '44c3efb0-2583-4c80-a79e-1f756a03c0a1', encounterType: '5c0a1f57-0074-4a10-9a01-000000000001', encounterDatetime: new Date().toISOString().replace('Z', '+0000'),
        obs: [{ concept: `${C}100`, order, groupMembers: [{ concept: `${C}101`, value: `${C}011` }, { concept: `${C}106`, value: new Date(dn0.scheduled).toISOString().replace('Z', '+0000') }, { concept: `${C}103`, value: 1 }] }],
      };
      const r = await n.ctx.request.post(`${REST}/encounter`, { data: body, headers: { Accept: 'application/json' } });
      const j = await r.json().catch(() => null);
      const msg = (j?.error?.globalErrors?.[0]?.message ?? j?.error?.message ?? '').slice(0, 400);
      rec(flow, `REST old dose 1 for the ${at} slot (${shape}): refused 400`, r.status() === 400, { status: r.status(), code: j?.error?.globalErrors?.[0]?.code ?? j?.error?.code, msg, uuid: j?.uuid });
    }
  }

  // phone: Given on time on the own row
  const row = ownRow(n.page, DRUG, at);
  await row.scrollIntoViewIfNeeded().catch(() => undefined);
  const b = row.getByRole('button', { name: `Given: ${NAME}`, exact: true });
  const opened = await b.isVisible().catch(() => false);
  if (opened) { await b.click(); await sheet(n.page).waitFor({ timeout: 15_000 }); }
  const sheetText = opened ? (await sheet(n.page).innerText()).replace(/\s+/g, ' ') : '';
  const tm = opened ? await timing(n.page) : '';
  rec(flow, `Given sheet: "On time", "Dose: ${newDose} Tablet", no "earlier order"`, opened && /On time/i.test(sheetText) && new RegExp(`Dose: ${newDose} Tablet`).test(sheetText) && !/earlier order/.test(sheetText), { tm, sheet: sheetText.slice(0, 500) });
  await sh(n.page, `${flow}-given-sheet`);
  await ax(n.page, flow, 'Given sheet on the taken-over slot');
  const k = n.saves.length;
  const nb = bodies.length;
  if (opened) await saveBtn(n.page).click();
  const t = await toast(n.page, /^Recorded: /, 12_000);
  const sv = opened ? await lastSave(n, k) : null;
  const body = bodies.slice(nb).pop() ?? null;
  const st = sv?.uuid && sv.status === 201 ? await stored(sv.uuid) : null;
  await sh(n.page, `${flow}-given-saved`);
  rec(flow, `on-time Given: 201, stored on the new order, ON_TIME (041), ${BEFORE ? 'no SLOT_OPEN_AT_RENEWAL (own slot)' : 'SLOT_OPEN_AT_RENEWAL'}, stored dose (103) = ${newDose}`,
    sv?.status === 201 && st?.order === it?.order && st?.m?.['107'] === '041' && /SLOT_OPEN_AT_RENEWAL/.test(st?.flat ?? '') !== BEFORE && Number(st?.m?.['103']) === newDose, { toast: t, save: sv, st, sentOrder: body?.obs?.[0]?.order });
  const dueAfter = await txt(n.page, '[data-testid="medicines-due"]');
  rec(flow, 'after the save: no "another order" / "earlier order" line for it', !/another order for this patient/.test(dueAfter) && !/Saved on the earlier order/.test(dueAfter), dueAfter.slice(0, 500));
  const fin = await mar(p.uuid);
  const it2 = (fin.results ?? []).find((x: any) => x.order === it?.order);
  const sl2 = (it2?.slots ?? []).filter((x: any) => x.scheduled === dn0.scheduled);
  rec(flow, `the ${at} slot then reads given, once`, sl2.length === 1 && sl2[0].status === 'given', brief(fin));
  await goDue(n.page, p.uuid);
  const again = await ownRow(n.page, DRUG, at).getByRole('button', { name: `Given: ${NAME}`, exact: true }).isVisible().catch(() => false);
  await sh(n.page, `${flow}-due-after-given`);
  rec(flow, `Due: no Given button left for ${at}`, !again, { again });
  append('v33.jsonl', { cfg: CFG, flow, check: 'info: phone body of the on-time Given (synthetic patient)', pass: true, detail: body });
  await n.ctx.close();
}

test.describe(`VERIFY37 BUG-0364 ${CFG}`, () => {
  test.setTimeout(600_000);
  test('R Renew just after a dose time: the open slot is the renewed order\'s', async ({ browser }) => {
    test.skip(!on('R'));
    await run(browser, BEFORE ? 'R37b' : 'R37', PT.rn, 1);
  });
  test('C Change dose 1 -> 2 just after a dose time: the open slot takes the new dose', async ({ browser }) => {
    test.skip(!on('C'));
    await run(browser, BEFORE ? 'C37b' : 'C37', PT.cd, 2);
  });
  test('G a dose given before the renewal on the old order: the phone shows it given, no Given / Not given for it', async ({ browser }) => {
    test.skip(!on('G'));
    const G = load(`v33-${process.env.V37_GTAG ?? 'r1'}.json`).patients.gb;
    const j = await mar(G.uuid);
    const it = (j.results ?? []).find((x: any) => x.order === G.orders.new);
    const given = (it?.slots ?? []).filter((x: any) => x.status === 'given');
    rec('G37', 'server: the renewed item lists the slot given before the renewal as given, once', given.length === 1, brief(j));
    if (!given.length) return;
    const at = hm(given[0].scheduled);
    const n = await ctxFor(browser, 'login-nurse');
    await goDue(n.page, G.uuid);
    const DRUG = /^Acetaminophen 325 mg/;
    const rows = await dueRows(n.page, DRUG);
    const r = n.page.locator('[data-testid="medicines-due"] li').filter({ hasText: DRUG }).filter({ hasText: new RegExp(`${at}`) });
    const btns = await r.getByRole('button', { name: /^(Given|Not given): / }).count();
    const due = await txt(n.page, '[data-testid="medicines-due"]');
    await sh(n.page, 'G37-due-given-before-renewal');
    await ax(n.page, 'G37', 'Due with a slot given before the renewal');
    rec('G37', `Due: no Given / Not given button on a ${at} row, no "earlier order" line for ${at}`, btns === 0 && !(await n.page.getByTestId('mar-earlier-slot-line').allInnerTexts()).some((l) => l.startsWith(`${at} ·`)), { btns, rows, due: due.slice(0, 600) });
    await n.page.goto(`${SPA}/patient/${G.uuid}/medicines?view=given`).catch(() => undefined);
    await n.page.waitForTimeout(3000);
    const main = await txt(n.page);
    await sh(n.page, 'G37-given-list');
    append('v33.jsonl', { cfg: CFG, flow: 'G37', check: `info: Given view text (${at})`, pass: true, detail: main.slice(0, 800) });
    await n.ctx.close();
  });
  test('D frequency change (every hour -> every 3 h) with its own nearby slot: the old time is not listed on the phone', async ({ browser }) => {
    test.skip(!on('D'));
    const Q = load(`v33-${process.env.V37_GTAG ?? 'r1'}.json`).patients.fq;
    const at = hm(Q.sched);
    const n = await ctxFor(browser, 'login-nurse');
    await goDue(n.page, Q.uuid);
    const rows = await dueRows(n.page, /^Acetaminophen 325 mg/);
    const lines = await n.page.getByTestId('mar-earlier-slot-line').allInnerTexts();
    await sh(n.page, 'D37-due-after-frequency-change');
    await ax(n.page, 'D37', 'Due after a frequency change');
    rec('D37', `Due: no ${at} row (own or "earlier order"); the new order's own nearby slot is listed`, !rows.some((r) => r.text.includes(at)) && !lines.some((l) => l.startsWith(`${at} ·`)) && rows.some((r) => /Every 3 hours|every three hours/i.test(r.text)), { rows, lines });
    await n.ctx.close();
  });
  test.afterAll(() => {
    console.log(`VERIFY37 failures: ${failed().length}`, JSON.stringify(failed()).slice(0, 2000));
  });
});
