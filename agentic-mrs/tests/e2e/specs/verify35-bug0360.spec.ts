/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * ui-tester VERIFY35 (episodes 1.7.7, bundle cca9011d0093): BUG-0360, missed doses of an order that is then renewed or changed.
 * Fixtures: tests/e2e/tools/verify35_data.py setup <tag> (rn, cd, ha, prn, old, stop; synthetic "Ivo Zzvk..." patients).
 * Env: V35_TAG (t390 | t360), V35_ONLY (R,C,L,N), V33_VP, V33_THEME, V33_TAG (verify32 fixture tag, for the labels and ward).
 * Rows go to results/v33.jsonl (flow, check, pass, detail) via verify33-lib rec().
 */
import * as path from 'path';
import { REST, RUN_OUT, SPA, test, type Page } from '../fixtures';
import { append } from './persona-lib';
import { CFG, ax, ctxFor, failed, get, goDue, line, load, rec, saveBtn, sh, sheet, summary, taps, timing, toast, zero } from './verify33-lib';

const F = load(`v33-${process.env.V35_TAG ?? 't390'}.json`);
const PT = F.patients;
const WARD = F.ward as string;
const ONLY = (process.env.V35_ONLY ?? '').split(',').filter(Boolean);
const on = (id: string) => !ONLY.length || ONLY.includes(id);
const LABELS = path.join(RUN_OUT, 'labels');
const OUTPATIENT = '44c3efb0-2583-4c80-a79e-1f756a03c0a1';
const C = '3a7d0174-0000-4000-8000-000000000';
const hm = (iso: string) => new Date(iso).toISOString().slice(11, 16);
const txt = async (page: Page, sel = 'main') => (await page.locator(sel).first().innerText().catch(() => '')).replace(/\s+/g, ' ');
type Ctx = Awaited<ReturnType<typeof ctxFor>>;

const from24 = () => encodeURIComponent(new Date(Date.now() - 24 * 3600_000).toISOString());
const mar = async (patient: string) => get(`agenticmrs/mar?patient=${patient}&from=${from24()}`);
const carriedOf = (it: any) => (it?.slots ?? []).filter((s: any) => s.earlierOrder === true);
const brief = (j: any) => ({ counts: j.counts, items: (j.results ?? []).map((x: any) => ({ order: x.order?.slice(0, 8), kind: x.kind, dose: x.dose, slots: (x.slots ?? []).filter((s: any) => s.status !== 'later').map((s: any) => `${hm(s.scheduled)} ${s.status}${s.notRecorded ? ' NR' : ''}${s.earlierOrder ? ` E:${String(s.order).slice(0, 8)}` : ''}`) })) });
/** Stored dose: obs order + every member value, flat text (warnings, outcome, label result). */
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
  const reviewText = await txt(page);
  if (!ok) {
    await sh(page, `sign-missing-${Date.now()}`);
    return { reviewText, signed: '', at: '' };
  }
  await signBtn.click();
  const signed = await toast(page, /signed/i, 20_000);
  return { reviewText, signed, at: new Date().toISOString() };
}
/** The Overdue row of a carried slot (its own "HH:MM · ... · earlier order" line). */
const slotRow = (page: Page, drug: RegExp, at: string) =>
  page.locator('[data-testid="medicines-due"] li').filter({ hasText: drug }).filter({ has: page.getByTestId('mar-earlier-slot-line').filter({ hasText: new RegExp(`^${at} ·`) }) }).first();
async function openSlot(n: Ctx, drug: RegExp, name: string, at: string, mode: 'Given' | 'Not given') {
  const r = slotRow(n.page, drug, at);
  await r.scrollIntoViewIfNeeded().catch(() => undefined);
  const b = r.getByRole('button', { name: `${mode}: ${name}`, exact: true });
  if (!(await b.isVisible().catch(() => false))) return false;
  await b.click();
  await sheet(n.page).waitFor({ timeout: 15_000 });
  return true;
}
async function lastSave(n: Ctx, k: number) {
  for (let i = 0; i < 60 && n.saves.length === k; i++) await n.page.waitForTimeout(250);
  await n.page.waitForTimeout(800);
  return n.saves[n.saves.length - 1];
}
const dueText = (n: Ctx) => txt(n.page, '[data-testid="medicines-due"]');
/** Not given (or Held) on a carried slot, then the stored record. */
async function notGiven(n: Ctx, drug: RegExp, name: string, at: string, held: boolean) {
  if (!(await openSlot(n, drug, name, at, 'Not given'))) return { opened: false } as any;
  const sheetLine = await sheet(n.page).getByTestId('mar-sheet-earlier-slot').innerText().catch(() => '');
  if (held) {
    await sheet(n.page).getByRole('button', { name: 'Held (clinical decision) instead' }).click();
    await n.page.waitForTimeout(400);
    await sheet(n.page).getByRole('button', { name: 'Prescriber asked to hold', exact: true }).click();
  } else {
    await sheet(n.page).getByRole('button', { name: 'Missed', exact: true }).click();
  }
  const k = n.saves.length;
  await saveBtn(n.page).click();
  const t = await toast(n.page, /^Recorded: /);
  const save = await lastSave(n, k);
  const due = await dueText(n);
  const st = save?.uuid && save.status === 201 ? await stored(save.uuid) : null;
  return { opened: true, sheetLine, toast: t, save, st, due };
}
/** Given on a carried slot, the time changed to `atIso` (a dose given before the renewal), or now when null. */
async function given(n: Ctx, drug: RegExp, name: string, at: string, atIso: string | null, photo?: string) {
  if (!(await openSlot(n, drug, name, at, 'Given'))) return { opened: false } as any;
  const sheetText0 = (await sheet(n.page).innerText()).replace(/\s+/g, ' ');
  if (atIso) {
    await sheet(n.page).getByRole('button', { name: 'Change the time' }).click();
    await sheet(n.page).locator('input[type="datetime-local"]').fill(atIso.slice(0, 16));
    await n.page.waitForTimeout(300);
  }
  const tm = await timing(n.page);
  if (photo) {
    const chooser = n.page.waitForEvent('filechooser', { timeout: 10_000 });
    await sheet(n.page).getByRole('button', { name: /^Check the label|^Retake photo$/ }).first().click();
    await (await chooser).setFiles(path.join(LABELS, photo));
    await n.page.waitForFunction(() => !/Reading the label/.test(document.querySelector('[data-testid="mar-label-step"]')?.textContent ?? ''), undefined, { timeout: 70_000 }).catch(() => undefined);
  }
  const k = n.saves.length;
  await saveBtn(n.page).click();
  const t = await toast(n.page, /^Recorded: /, 12_000);
  const save = await lastSave(n, k);
  const st = save?.uuid && save.status === 201 ? await stored(save.uuid) : null;
  return { opened: true, sheetText0, tm, toast: t, save, st };
}

test.describe(`VERIFY35 BUG-0360 ${CFG}`, () => {
  test.setTimeout(600_000);

  test('R Renew with missed doses: kept, counted, recorded on the earlier order', async ({ browser }) => {
    test.skip(!on('R'));
    const p = PT.rn;
    const DRUG = /^Acetaminophen 325 mg/;
    const NAME = 'Acetaminophen 325 mg';
    const before = await mar(p.uuid);
    const od0 = ((before.results ?? [])[0]?.slots ?? []).filter((s: any) => s.status === 'overdue');
    rec('R', `precondition: ${od0.length} overdue, unrecorded slots before the renewal`, od0.length >= 4, brief(before));
    const n = await ctxFor(browser, 'login-nurse');
    await summary(n.page, p.uuid);
    await n.page.waitForTimeout(2500);
    const l0 = await line(n.page);
    await goDue(n.page, p.uuid);
    await sh(n.page, 'R-due-before-renew');
    const d = await ctxFor(browser, 'login-doctor');
    await allMeds(d.page, p.uuid);
    await d.page.getByRole('button', { name: /^Renew Acetaminophen/ }).first().click();
    const s = await sign(d.page);
    await sh(d.page, 'R-renew-signed');
    await d.ctx.close();
    const after = await mar(p.uuid);
    const it = (after.results ?? []).find((x: any) => x.order !== p.orders.acet);
    const car = carriedOf(it);
    const same = od0.every((o: any) => car.some((c: any) => c.scheduled === o.scheduled && c.order === p.orders.acet && c.status === 'overdue'));
    rec('R', 'server: the renewed item lists every missed slot as overdue, earlierOrder + order = the earlier order', Boolean(s.signed) && Boolean(it) && same && car.length === od0.length, { signed: s.signed, renewWords: s.reviewText.match(/[^.]*(overdue|not recorded|missed)[^.]*\./i)?.[0] ?? null, after: brief(after) });
    rec('R', 'server: counts.overdue kept after the renewal', (after.counts?.overdue ?? 0) >= od0.length, { before: before.counts, after: after.counts });
    await summary(n.page, p.uuid);
    await n.page.waitForTimeout(2500);
    const l1 = await line(n.page);
    rec('R', `summary row keeps "${od0.length} overdue"`, new RegExp(`\\b${after.counts?.overdue} overdue`).test(l1), { before: l0, after: l1 });
    await goDue(n.page, p.uuid);
    const d1 = await dueText(n);
    const lines = await n.page.getByTestId('mar-earlier-slot-line').allInnerTexts();
    await sh(n.page, 'R-due-after-renew');
    await ax(n.page, 'R', 'Due with carried slots');
    rec('R', 'Due: Overdue group lists the carried slots, each "HH:MM · Not recorded · earlier order"', /Overdue/.test(d1) && lines.length === od0.length && lines.every((x) => /^\d\d:\d\d · (Not recorded|Overdue) · earlier order$/.test(x.trim())) && od0.every((o: any) => lines.some((x) => x.startsWith(hm(o.scheduled)))), { lines, due: d1.slice(0, 600) });
    const label0 = await slotRow(n.page, DRUG, hm(od0[0].scheduled)).getAttribute('aria-label').catch(() => null);
    const btnLabel = await slotRow(n.page, DRUG, hm(od0[0].scheduled)).locator('[aria-label*="earlier order"]').first().getAttribute('aria-label').catch(() => null);
    rec('R', 'carried row: spoken label says "earlier order"', /earlier order/.test(`${label0 ?? ''} ${btnLabel ?? ''}`), { label0, btnLabel });

    // ward Medicines + Tasks (Ward 1)
    const w = await ctxFor(browser, 'login-nurse', { location: WARD });
    const findRow = async (where: string) => {
      const btn = w.page.getByRole('button', { name: new RegExp(`^Open medicines due for ${p.name}`) }).first();
      await btn.waitFor({ timeout: 30_000 }).catch(() => undefined);
      const nm = (await btn.getAttribute('aria-label').catch(() => null)) ?? '(no row)';
      await sh(w.page, `R-${where.replace(/\s+/g, '-')}`);
      rec('R', `${where}: the patient's row counts ${after.counts?.overdue} overdue`, new RegExp(`\\b${after.counts?.overdue} overdue`).test(nm), nm);
    };
    await w.page.goto(`${SPA}/ward/${WARD}`);
    await w.page.getByRole('button', { name: /^Medicines/ }).or(w.page.getByRole('tab', { name: /^Medicines/ })).or(w.page.getByRole('radio', { name: /^Medicines/ })).first().click({ timeout: 30_000 }).catch(() => undefined);
    await findRow('ward Medicines');
    await ax(w.page, 'R', 'ward Medicines with carried slots');
    await w.page.goto(`${SPA}/tasks`);
    await findRow('Tasks');
    await ax(w.page, 'R', 'Tasks with carried slots');
    await w.ctx.close();

    // records: oldest = Not given, next = Held, next = late Given (given before the renewal), next = Given now (refused)
    const [a, b, c, e] = od0;
    const ng = await notGiven(n, DRUG, NAME, hm(a.scheduled), false);
    await sh(n.page, 'R-not-given-saved');
    const ok = (x: any) => x.save?.status === 201 && x.st?.order === p.orders.acet && /SLOT_OF_RENEWED_ORDER/.test(x.st?.flat ?? '');
    rec('R', 'late Not given: 201, stored on the earlier order, warning SLOT_OF_RENEWED_ORDER', ok(ng), { sheetLine: ng.sheetLine, toast: ng.toast, save: ng.save, st: ng.st });
    rec('R', 'late Not given: "Saved on the earlier order." line, no "another order" line', /Saved on the earlier order\./.test(ng.due ?? '') && !/another order for this patient/.test(ng.due ?? ''), (ng.due ?? '').slice(0, 400));
    await ax(n.page, 'R', 'Due after a save on the earlier order');
    const hd = await notGiven(n, DRUG, NAME, hm(b.scheduled), true);
    rec('R', 'Held: 201, stored on the earlier order (outcome 013), SLOT_OF_RENEWED_ORDER, no "another order" line', ok(hd) && hd.st?.m?.['101'] === '013' && !/another order for this patient/.test(hd.due ?? ''), { toast: hd.toast, save: hd.save, st: hd.st });
    const gAt = new Date(Date.parse(c.scheduled) + 5 * 60_000).toISOString();
    const gl = await given(n, DRUG, NAME, hm(c.scheduled), gAt);
    await sh(n.page, 'R-late-given-saved');
    rec('R', `late Given for a dose given before the renewal (${hm(gAt)}): accepted, stored on the earlier order`, ok(gl) && /RECORDED_LATE/.test(gl.st?.flat ?? ''), { tm: gl.tm, toast: gl.toast, save: gl.save, st: gl.st });
    // Given now for a carried slot: refused with words, one tap to Not given
    await zero(n.page);
    const opened = await openSlot(n, DRUG, NAME, hm(e.scheduled), 'Given');
    await timing(n.page);
    const k = n.saves.length;
    await saveBtn(n.page).click();
    const rf = await lastSave(n, k);
    await n.page.waitForTimeout(800);
    const open = await sheet(n.page).isVisible().catch(() => false);
    const words = open ? (await sheet(n.page).innerText()).replace(/\s+/g, ' ') : '';
    await sh(n.page, 'R-given-after-renew-refused');
    await ax(n.page, 'R', 'Given refused on a carried slot');
    const sw = sheet(n.page).getByTestId('mar-switch-not-given');
    rec('R', 'Given after the renewal: 400 orderNotActive, sheet stays open with words, "Record as Not given" shown', opened && rf?.status === 400 && /orderNotActive/.test(rf?.code ?? '') && open && /(Record it as Not given|Not recorded)/.test(words) && (await sw.isVisible().catch(() => false)), { rf, words: words.match(/Not recorded[^]*?prescriber\./)?.[0] ?? words.slice(0, 500) });
    const vh = n.page.viewportSize()?.height ?? 0;
    const inView = async (l: any) => { const bb = await l.boundingBox().catch(() => null); return bb ? { top: Math.round(bb.y), bottom: Math.round(bb.y + bb.height), inView: bb.y >= 0 && bb.y + bb.height <= vh } : null; };
    const alertBox = await inView(sheet(n.page).getByRole('alert').last());
    const switchBox = await inView(sw);
    const saveBox = await inView(saveBtn(n.page));
    append('v33.jsonl', { cfg: CFG, flow: 'R', check: 'info: after the refused Save, where the refusal and "Record as Not given" are (viewport height)', pass: true, detail: { vh, alertBox, switchBox, saveBox } });
    console.log('info R refusal position', JSON.stringify({ vh, alertBox, switchBox, saveBox }));
    await sw.scrollIntoViewIfNeeded().catch(() => undefined);
    await sh(n.page, 'R-given-refused-switch-in-view');
    const t0 = await taps(n.page);
    await sw.click();
    await n.page.waitForTimeout(500);
    const t1 = await taps(n.page);
    const ngWords = open ? (await sheet(n.page).innerText().catch(() => '')).replace(/\s+/g, ' ') : '';
    rec('R', '"Record as Not given" opens the Not given sheet for the same dose in one tap', t1 - t0 === 1 && /Save: not given/i.test(ngWords) && new RegExp(hm(e.scheduled)).test(ngWords), { taps: t1 - t0, ngWords: ngWords.slice(0, 300) });
    await sheet(n.page).getByRole('button', { name: 'Missed', exact: true }).click();
    const k2 = n.saves.length;
    await saveBtn(n.page).click();
    const sv = await lastSave(n, k2);
    const tTotal = (await taps(n.page)) + 1; // + the Medicines tap from the summary
    append('taps.jsonl', { cfg: CFG, journey: 'BUG-0360 missed dose, Given refused -> Not given', taps: tTotal, budget: 7, note: 'Medicines → Given → late reason → Save → Record as Not given → reason → Save' });
    rec('R', `tap budget: Given refused → Not given = ${tTotal} (budget 7)`, tTotal <= 7, { tTotal });
    const stSv = sv?.status === 201 ? await stored(sv.uuid) : null;
    rec('R', 'after the switch: Not given saved on the earlier order', sv?.status === 201 && stSv?.order === p.orders.acet, { sv, st: stSv });
    const fin = await mar(p.uuid);
    const it2 = (fin.results ?? []).find((x: any) => x.order === it?.order);
    const recs = (it2?.records ?? []).filter((r: any) => r.earlierOrder === true);
    const left = carriedOf(it2).map((x: any) => hm(x.scheduled));
    rec('R', 'records[]: the 4 doses appear with earlierOrder: true; their slots leave the list', recs.length >= 4 && [a, b, c, e].every((x: any) => !left.includes(hm(x.scheduled))), { recs: recs.map((r: any) => ({ outcome: r.outcome ?? r.status, sched: r.scheduled, order: String(r.order).slice(0, 8), earlier: r.earlierOrder })), left, counts: fin.counts });
    await summary(n.page, p.uuid);
    await n.page.waitForTimeout(2500);
    rec('R', 'summary after the late entries counts what is left', new RegExp(`\\b${fin.counts?.overdue} overdue`).test(await line(n.page)) || fin.counts?.overdue === 0, { line: await line(n.page), counts: fin.counts });
    await n.ctx.close();
  });

  test('C Change dose with missed doses', async ({ browser }) => {
    test.skip(!on('C'));
    const p = PT.cd;
    const DRUG = /^Acetaminophen 325 mg/;
    const NAME = 'Acetaminophen 325 mg';
    const before = await mar(p.uuid);
    const od0 = ((before.results ?? [])[0]?.slots ?? []).filter((s: any) => s.status === 'overdue');
    rec('C', `precondition: ${od0.length} overdue slots`, od0.length >= 2, brief(before));
    const d = await ctxFor(browser, 'login-doctor');
    await allMeds(d.page, p.uuid);
    await d.page.getByRole('button', { name: /^Actions for Acetaminophen/ }).first().click();
    await d.page.getByRole('button', { name: /^Change dose of Acetaminophen/ }).first().click();
    await d.page.getByLabel('Dose', { exact: true }).fill('2');
    const s = await sign(d.page);
    await sh(d.page, 'C-change-dose-signed');
    await d.ctx.close();
    const after = await mar(p.uuid);
    const it = (after.results ?? []).find((x: any) => x.order !== p.orders.acet);
    const car = carriedOf(it);
    rec('C', 'server: after Change dose the missed slots stay (earlierOrder, order = the earlier order), new dose 2', Boolean(s.signed) && it?.dose === 2 && car.length === od0.length && car.every((c: any) => c.order === p.orders.acet), { signed: s.signed, after: brief(after) });
    const n = await ctxFor(browser, 'login-nurse');
    await goDue(n.page, p.uuid);
    const lines = await n.page.getByTestId('mar-earlier-slot-line').allInnerTexts();
    await sh(n.page, 'C-due-after-change');
    rec('C', 'Due: carried slots "· earlier order"', lines.length === od0.length && lines.every((x) => /earlier order$/.test(x.trim())), lines);
    const [a, b] = od0;
    const ng = await notGiven(n, DRUG, NAME, hm(a.scheduled), false);
    rec('C', 'late Not given after Change dose: stored on the earlier order, SLOT_OF_RENEWED_ORDER, no "another order" line', ng.save?.status === 201 && ng.st?.order === p.orders.acet && /SLOT_OF_RENEWED_ORDER/.test(ng.st?.flat ?? '') && /Saved on the earlier order\./.test(ng.due ?? '') && !/another order for this patient/.test(ng.due ?? ''), { save: ng.save, st: ng.st });
    // a dose given before the change, recorded late: the old order's dose was 1 tablet
    const gAt = new Date(Date.parse(b.scheduled) + 5 * 60_000).toISOString();
    const gl = await given(n, DRUG, NAME, hm(b.scheduled), gAt);
    const sent = gl.save ? n.saves[n.saves.length - 1] : null;
    await sh(n.page, 'C-late-given-before-change');
    const sheetAfter = (await sheet(n.page).innerText().catch(() => '')).replace(/\s+/g, ' ');
    rec('C', `late Given for a dose given before the change (${hm(gAt)}, old dose 1 tablet): accepted on the earlier order`, gl.save?.status === 201 && gl.st?.order === p.orders.acet, { sheetDose: gl.sheetText0?.match(/Dose[^A-Z]{0,40}/)?.[0] ?? gl.sheetText0?.slice(0, 300), tm: gl.tm, save: gl.save ?? sent, st: gl.st, sheetAfter: sheetAfter.slice(0, 400) });
    if (await sheet(n.page).isVisible().catch(() => false)) await n.page.keyboard.press('Escape');
    await n.ctx.close();
  });

  test('L label photo on a carried high-alert slot', async ({ browser }) => {
    test.skip(!on('L'));
    const p = PT.ha;
    const DRUG = /^Oxycodone 5mg/;
    const NAME = 'Oxycodone 5mg';
    const before = await mar(p.uuid);
    const od0 = ((before.results ?? [])[0]?.slots ?? []).filter((s: any) => s.status === 'overdue');
    const d = await ctxFor(browser, 'login-doctor');
    await allMeds(d.page, p.uuid);
    await d.page.getByRole('button', { name: /^Renew Oxycodone/ }).first().click();
    const s = await sign(d.page);
    await d.ctx.close();
    const after = await mar(p.uuid);
    const it = (after.results ?? []).find((x: any) => x.order !== p.orders.oxy5);
    rec('L', 'precondition: high-alert renewed, missed slots carried', Boolean(s.signed) && it?.highAlert !== false && carriedOf(it).length === od0.length && od0.length >= 1, brief(after));
    const n = await ctxFor(browser, 'login-nurse');
    const ml: Array<any> = [];
    n.page.on('response', async (r) => {
      if (/med-label/.test(r.url()) && r.request().method() === 'POST') {
        const q = new URL(r.url()).searchParams;
        const tok = (await r.json().catch(() => null))?.token ?? null;
        let pl: any = null;
        try { pl = JSON.parse(Buffer.from(String(tok).split('.')[0], 'base64url').toString('utf8')); } catch { /* none */ }
        ml.push({ status: r.status(), qOrder: q.get('order'), qPatient: q.get('patient'), tokOrder: pl?.order, tokPatient: pl?.patient, v: pl?.v });
      }
    });
    await goDue(n.page, p.uuid);
    await zero(n.page);
    const a = od0[od0.length - 1];
    const gAt = new Date(Date.parse(a.scheduled) + 5 * 60_000).toISOString();
    const gl = await given(n, DRUG, NAME, hm(a.scheduled), gAt, 'oxycodone-5mg.png');
    const tp = (await taps(n.page)) + 1;
    await sh(n.page, 'L-label-carried-saved');
    await ax(n.page, 'L', 'Due after a labelled dose on a carried slot');
    const m = ml[ml.length - 1];
    rec('L', 'photo sent for the earlier order (?order = slots[].order) + patient; token bound to them', m?.status === 200 && m?.qOrder === p.orders.oxy5 && m?.qPatient === p.uuid && m?.tokOrder === p.orders.oxy5, { ml });
    const due = await dueText(n);
    rec('L', 'saved: 201 on the earlier order, label match counted (116 = 061, LABEL_MATCH), SLOT_OF_RENEWED_ORDER', gl.save?.status === 201 && gl.st?.order === p.orders.oxy5 && gl.st?.m?.['116'] === '061' && /LABEL_MATCH/.test(gl.st?.flat ?? '') && /SLOT_OF_RENEWED_ORDER/.test(gl.st?.flat ?? '') && !/not counted/i.test(due), { toast: gl.toast, save: gl.save, st: gl.st, due: due.slice(0, 300) });
    append('taps.jsonl', { cfg: CFG, journey: 'BUG-0360 high-alert carried slot, late Given + label photo', taps: tp, budget: 7, note: 'Medicines → Given → Change → (time) → Check the label → Save (+ OS confirm); label photo budget 5 + 1 for the changed time' });
    rec('L', `taps: ${tp} (label photo budget 5, +2 for Change the time on a late entry)`, tp <= 7, { tp });
    await n.ctx.close();
  });

  test('N nothing carried: change to as needed, older than 24 h, stopped without successor', async ({ browser }) => {
    test.skip(!on('N'));
    const n = await ctxFor(browser, 'login-nurse');
    const d = await ctxFor(browser, 'login-doctor');
    const post = async (order: string, sched: string, outcome: 'given' | 'not_given', patient: any) => {
      const members: Array<any> = [{ concept: `${C}101`, value: `${C}0${outcome === 'given' ? '11' : '12'}` }, { concept: `${C}106`, value: sched.replace('Z', '').replace(/(\.\d+)?$/, '.000+0000') }];
      if (outcome === 'given') members.push({ concept: `${C}103`, value: 1 }, { concept: `${C}108`, value: 'Recorded after downtime' });
      else members.push({ concept: `${C}102`, value: `${C}021` });
      const body = { patient: patient.uuid, visit: patient.visit, location: OUTPATIENT, encounterType: '5c0a1f57-0074-4a10-9a01-000000000001', encounterDatetime: new Date().toISOString().replace('Z', '+0000'), obs: [{ concept: `${C}100`, order, groupMembers: members }] };
      const r = await n.ctx.request.post(`${REST}/encounter`, { data: body, headers: { Accept: 'application/json' } });
      const j = await r.json().catch(() => null);
      return { status: r.status(), code: j?.error?.globalErrors?.[0]?.code ?? j?.error?.code, message: (j?.error?.globalErrors?.[0]?.message ?? j?.error?.message ?? '').slice(0, 300), uuid: j?.uuid };
    };
    // 1. Change dose to as needed
    const p = PT.prn;
    const b1 = await mar(p.uuid);
    const od1 = ((b1.results ?? [])[0]?.slots ?? []).filter((s: any) => s.status === 'overdue');
    await allMeds(d.page, p.uuid);
    await d.page.getByRole('button', { name: /^Actions for Acetaminophen/ }).first().click();
    await d.page.getByRole('button', { name: /^Change dose of Acetaminophen/ }).first().click();
    const cb = d.page.getByLabel('As needed (PRN)');
    await cb.check({ force: true }).catch(async () => d.page.getByText('As needed (PRN)', { exact: true }).click());
    const s1 = await sign(d.page);
    await sh(d.page, 'N-change-to-prn-signed');
    const a1 = await mar(p.uuid);
    const it1 = (a1.results ?? []).find((x: any) => x.order !== p.orders.acet);
    const anyCarried = (a1.results ?? []).some((x: any) => carriedOf(x).length > 0);
    rec('N', 'change to as needed: the new item is PRN, no slot carried, no overdue', Boolean(s1.signed) && it1?.kind === 'PRN' && !anyCarried && (a1.counts?.overdue ?? 0) === 0, { signed: s1.signed, before: brief(b1), after: brief(a1) });
    await goDue(n.page, p.uuid);
    const dt1 = await dueText(n);
    await sh(n.page, 'N-due-after-change-to-prn');
    rec('N', 'change to as needed: Due shows no Overdue / earlier order line', !/earlier order/.test(dt1) && !/Overdue \d/.test(dt1), dt1.slice(0, 300));
    if (it1 && od1.length) {
      const r = await post(it1.order, od1[od1.length - 1].scheduled, 'not_given', p);
      append('v33.jsonl', { cfg: CFG, flow: 'N', check: 'info: late Not given for a missed slot after a change to as needed (REST, obs.order = the PRN order)', pass: true, detail: r });
      console.log('info N prn late entry', JSON.stringify(r));
    }
    // 2. older than 24 h (q4h from 30 h ago), Renew
    const q = PT.old;
    const b2 = await mar(q.uuid);
    await allMeds(d.page, q.uuid);
    await d.page.getByRole('button', { name: /^Renew Acetaminophen/ }).first().click();
    const s2 = await sign(d.page);
    const a2 = await mar(q.uuid);
    const now = Date.now();
    const it2 = (a2.results ?? []).find((x: any) => x.order !== q.orders.acet);
    const c2 = carriedOf(it2);
    const od2 = ((b2.results ?? [])[0]?.slots ?? []).filter((s: any) => s.status === 'overdue' && Date.parse(s.scheduled) >= now - 24 * 3600_000);
    rec('N', 'older than 24 h: only slots inside the 24 h look-back are carried', Boolean(s2.signed) && c2.length > 0 && c2.every((x: any) => Date.parse(x.scheduled) >= now - 24 * 3600_000 - 60_000) && c2.length === od2.length, { signed: s2.signed, before: brief(b2), after: brief(a2) });
    const act = Date.parse(q.activated);
    const old = new Date(Math.ceil((act - 30 * 60_000) / (4 * 3600_000)) * 4 * 3600_000 + 30 * 60_000); // first q4h slot (hh:30 grid) after activation
    while (old.getTime() < act) old.setTime(old.getTime() + 4 * 3600_000);
    if (it2 && now - old.getTime() > 24 * 3600_000) {
      const r = await post(it2.order, old.toISOString(), 'not_given', q);
      rec('N', `older than 24 h: a late Not given for the ${hm(old.toISOString())} slot (${((now - old.getTime()) / 3600_000).toFixed(1)} h old) is refused`, r.status === 400, r);
    }
    // 3. stopped, no successor
    const z = PT.stop;
    const b3 = await mar(z.uuid);
    const od3 = ((b3.results ?? [])[0]?.slots ?? []).filter((s: any) => s.status === 'overdue');
    await allMeds(d.page, z.uuid);
    await d.page.getByRole('button', { name: /^Actions for Acetaminophen/ }).first().click();
    await d.page.getByRole('button', { name: /^Stop Acetaminophen/ }).first().click();
    await d.page.getByRole('button', { name: 'Stop medicine', exact: true }).click();
    const stopped = await toast(d.page, /Medicine stopped/i, 20_000);
    const a3 = await mar(z.uuid);
    rec('N', 'stopped without successor: nothing carried, no overdue', Boolean(stopped) && !(a3.results ?? []).some((x: any) => carriedOf(x).length > 0) && (a3.counts?.overdue ?? 0) === 0, { stopped, before: brief(b3), after: brief(a3) });
    if (od3.length) {
      const r = await post(z.orders.acet, od3[od3.length - 1].scheduled, 'not_given', z);
      rec('N', 'stopped without successor: a late Not given on the stopped order is refused (R1 orderNotActive)', r.status === 400 && /orderNotActive/.test(r.code ?? ''), r);
    }
    await summary(n.page, z.uuid);
    await n.page.waitForTimeout(2500);
    rec('N', 'stopped: summary row has no overdue', !/overdue/.test(await line(n.page)), await line(n.page));
    await n.ctx.close();
    await d.ctx.close();
  });

  test.afterAll(() => append('v35-summary.jsonl', { spec: 'bug0360', cfg: CFG, failures: failed() }));
});
