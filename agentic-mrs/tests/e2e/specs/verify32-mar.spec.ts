/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * ui-tester VERIFY32 (TASK-0074 / TASK-0075 MAR "Medicines due", BUG-0330 Mark done), live episodes 1.7.4 (SEC-1563 token bound
 * to order + patient), roles v11, bundle 7ae0db5b897d (was 1.7.3 / c8a4cfb5fc7c). Fixtures: tests/e2e/tools/verify32_data.py setup <tag> (synthetic / Synthea only).
 * VERIFY33 (2026-12-22, episodes 1.7.5, bundle 543bef9615be): medicinesFromSummary uses the new summary row; strip check follows BUG-0341.
 * Env: E2E_RUN (artifacts/<run>), V32_TAG (fixture tag), V32_VP (390x844), V32_THEME (light|dark), V32_ONLY (A,B,...).
 * Writes: rows to results/mar.jsonl (flow, check, pass, detail), taps to results/taps.jsonl, axe to results/axe.jsonl.
 * Every save is a real dose on the dev server (the fixture patient); cleanup voids them all.
 */
import * as fs from 'fs';
import * as path from 'path';
import { request as pwRequest } from '@playwright/test';
import { BASE, REST, RUN_OUT, SPA, signIn, test, expect, type BrowserContext, type Page } from '../fixtures';
import { append, axe, shot } from './persona-lib';

const TAG = process.env.V32_TAG ?? 'c390';
const VP = (process.env.V32_VP ?? '390x844').split('x').map(Number);
const THEME = (process.env.V32_THEME ?? 'light') as 'light' | 'dark';
const CFG = `${VP[0]}x${VP[1]}-${THEME}`;
const ONLY = (process.env.V32_ONLY ?? '').split(',').filter(Boolean);
const FX = JSON.parse(fs.readFileSync(path.join(RUN_OUT, `fixtures-${TAG}.json`), 'utf8'));
const LABELS = path.join(RUN_OUT, 'labels');
const P = FX.P.uuid as string;
const K = FX.K.uuid as string;
const O = FX.orders as Record<string, string>;
const OUTPATIENT = '44c3efb0-2583-4c80-a79e-1f756a03c0a1';
const MAR = '3a7d0174-0000-4000-8000-000000000';
const ML_RE = /\/agenticmrs-ai\/v1\/med-label(\?|$)/;
/** Payload of a gateway label token (b64url(json).mac); read only, the MAC is the module's job. */
function tokPayload(tok: string | null | undefined): any {
  try {
    return JSON.parse(Buffer.from(String(tok).split('.')[0], 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

let failures = 0;
function rec(flow: string, check: string, pass: boolean, detail: unknown = '') {
  if (!pass) {
    failures++;
  }
  append('mar.jsonl', { cfg: CFG, flow, check, pass, detail });
}
function taps(journey: string, n: number, budget: number, note = '') {
  append('taps.jsonl', { cfg: CFG, journey, taps: n, budget, note });
}
async function ax(page: Page, where: string) {
  const v = await axe(page).catch((e) => [{ id: 'axe-error', impact: 'critical', n: 0, targets: [String(e).slice(0, 200)] }]);
  append('axe.jsonl', { cfg: CFG, where, violations: v });
  return v;
}
const sh = (page: Page, name: string) => shot(page, `v32-${CFG}-${name}`).catch(() => '');

async function ctxFor(browser: any, login: string, location = OUTPATIENT): Promise<{ ctx: BrowserContext; page: Page; log: Array<any> }> {
  const ctx: BrowserContext = await browser.newContext({
    viewport: { width: VP[0], height: VP[1] },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 2,
    locale: 'en-US',
    colorScheme: THEME,
  });
  await ctx.addInitScript((th) => {
    try {
      window.localStorage.setItem('agenticmrs.theme', th);
    } catch {
      /* storage off */
    }
  }, THEME);
  await signIn(ctx, login, location);
  const page = await ctx.newPage();
  const log: Array<any> = [];
  page.on('response', async (r) => {
    const u = r.url();
    if (r.request().method() === 'POST' && /\/ws\/rest\/v1\/encounter(\?|$)/.test(u)) {
      let body: any = null;
      try {
        body = await r.json();
      } catch {
        /* no body */
      }
      const req = r.request().postDataJSON?.() ?? null;
      log.push({ status: r.status(), uuid: body?.uuid ?? req?.uuid, code: body?.error?.globalErrors?.[0]?.code, message: body?.error?.globalErrors?.[0]?.message ?? body?.error?.message, order: req?.obs?.[0]?.order, members: (req?.obs?.[0]?.groupMembers ?? []).map((m: any) => [String(m.concept).slice(-3), typeof m.value === 'string' ? m.value.slice(0, 80) : m.value]) });
    }
    if (/med-label/.test(u) && r.request().method() === 'POST') {
      let token: string | null = null;
      try {
        token = (await r.json())?.token ?? null;
      } catch {
        /* no body */
      }
      const q = new URL(u).searchParams;
      log.push({ medLabel: r.status(), qOrder: q.get('order'), qPatient: q.get('patient'), token });
    }
  });
  return { ctx, page, log };
}

async function admin() {
  return pwRequest.newContext({ extraHTTPHeaders: { Authorization: 'Basic ' + Buffer.from('admin:Admin123').toString('base64'), Accept: 'application/json' } });
}
/** Dose group members of a saved encounter: suffix -> value (coded = uuid suffix). */
async function stored(uuid: string) {
  const api = await admin();
  const r = await api.get(`${REST}/encounter/${uuid}?v=custom:(voided,auditInfo,obs:(concept:(uuid),groupMembers:(concept:(uuid),value)))&includeAll=true`);
  const j = r.ok() ? await r.json() : null;
  await api.dispose();
  const out: Record<string, unknown> = { _status: r.status(), _voided: j?.voided };
  for (const g of j?.obs ?? []) {
    for (const m of g.groupMembers ?? []) {
      const k = String(m.concept?.uuid ?? '').slice(-3);
      const v = m.value;
      out[k] = v && typeof v === 'object' ? String(v.uuid ?? v.display).replace(MAR, '') : v;
    }
  }
  return out;
}
async function voidReason(uuid: string) {
  const api = await admin();
  const r = await api.get(`${REST}/encounter/${uuid}?v=full&includeAll=true`);
  const j = r.ok() ? await r.json() : null;
  await api.dispose();
  return { voided: j?.voided, reason: j?.auditInfo?.voidReason ?? j?.voidReason ?? null };
}
async function restJson(url: string) {
  const api = await admin();
  const r = await api.get(url);
  const j = r.ok() ? await r.json() : { status: r.status() };
  await api.dispose();
  return j;
}

async function goDue(page: Page, patient = P) {
  await page.goto(`${SPA}/patient/${patient}/medicines`);
  await page.getByTestId('medicines-due').waitFor({ timeout: 30_000 });
  await page
    .waitForFunction(() => !document.querySelector('[data-testid="medicines-due"] [aria-busy="true"]'), undefined, { timeout: 20_000 })
    .catch(() => undefined);
  await page.waitForTimeout(800);
}
/** From the chart summary: the shortest real path into Medicines (BUG-0340 "Medicines due" row, else Menu → Medicines). Returns taps. */
async function medicinesFromSummary(page: Page, patient = P): Promise<{ via: string; taps: number }> {
  await page.goto(`${SPA}/patient/${patient}/summary`);
  await page.waitForTimeout(2500);
  // VERIFY33: the summary's row is a button named "Medicines due <counts>"; the older link is kept for personas without the review strip
  const direct = page.getByRole('button', { name: /^Medicines due/ }).or(page.getByRole('link', { name: /^(Medicines|View all \d+ medicines)$/ }));
  await page.getByRole('button', { name: /^Medicines due/ }).waitFor({ timeout: 15_000 }).catch(() => undefined);
  if (await direct.first().isVisible().catch(() => false)) {
    await direct.first().click();
    await page.getByTestId('medicines-due').waitFor({ timeout: 20_000 });
    await page.waitForTimeout(800);
    return { via: 'summary row Medicines due', taps: 1 };
  }
  await page.getByTestId('menu-button').click();
  await page.getByRole('link', { name: /^Medicines/ }).first().click();
  await page.getByTestId('medicines-due').waitFor({ timeout: 20_000 });
  await page.waitForTimeout(800);
  return { via: 'Menu → Medicines (no summary link: summary shows "Show all N medicines" inline)', taps: 2 };
}
const sheet = (page: Page) => page.getByRole('dialog').filter({ has: page.getByTestId('dose-sheet') });
const exact = (s: string) => new RegExp(`^${s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
async function saveBtn(page: Page) {
  return sheet(page).getByRole('button', { name: /^Save: / });
}
/** Picks a late / early reason when the sheet says the dose is outside its window (an extra tap; reported). */
async function timingIfAsked(page: Page): Promise<string> {
  const tl = sheet(page).getByTestId('mar-timing');
  const txt = (await tl.isVisible().catch(() => false)) ? (await tl.innerText()).trim() : '';
  if (/^Late/.test(txt)) {
    await sheet(page).getByRole('button', { name: 'Patient away' }).click();
    return txt;
  }
  if (/^Early/.test(txt)) {
    await sheet(page).getByRole('button', { name: "Patient's usual time" }).click();
    return txt;
  }
  return txt;
}
async function toastText(page: Page, re: RegExp, ms = 15_000) {
  const t = page.getByText(re).first();
  await t.waitFor({ timeout: ms }).catch(() => undefined);
  return (await t.isVisible().catch(() => false)) ? (await t.innerText()).trim() : '';
}
async function lastSaved(log: Array<any>) {
  return [...log].reverse().find((x) => x.status === 201);
}
async function photo(page: Page, file: string) {
  const chooser = page.waitForEvent('filechooser', { timeout: 10_000 });
  await sheet(page).getByRole('button', { name: /^Check the label|^Retake photo$/ }).first().click();
  const fc = await chooser;
  await fc.setFiles(path.join(LABELS, file));
}
async function waitRead(page: Page) {
  await page.waitForFunction(() => !/Reading the label/.test(document.querySelector('[data-testid="mar-label-step"]')?.textContent ?? ''), undefined, { timeout: 70_000 }).catch(() => undefined);
}
const want = (id: string) => !ONLY.length || ONLY.includes(id);


test.describe(`VERIFY32 MAR ${CFG}`, () => {
  test.setTimeout(900_000);

  test('A nurse: due list, late, Given 3 taps, Undo, next dose, Not given, Held, allergy, STAT, Entered in error', async ({ browser }) => {
    test.skip(!want('A'));
    const { ctx, page, log } = await ctxFor(browser, 'login-nurse');
    await page.clock.install();
    const via = await medicinesFromSummary(page);
    const M = via.taps;
    rec('A', 'chart → Medicines opens the Due view', await page.getByTestId('medicines-due').isVisible(), via);
    rec('A', 'chart → Medicines in 1 tap (tap budget assumes it)', M === 1, via);
    const seg = page.getByRole('button', { name: 'Due', exact: true });
    rec('A', 'Due segment selected', (await seg.getAttribute('aria-pressed').catch(() => null)) === 'true' || (await page.getByRole('radio', { name: 'Due' }).isChecked().catch(() => false)), await seg.getAttribute('aria-pressed').catch(() => 'n/a'));
    const strip = page.getByTestId('mar-safety-strip');
    const stripTxt = (await strip.innerText()).replace(/\s+/g, ' ');
    rec('A', 'safety strip: allergy Amoxicillin on top', /Amoxicillin/.test(stripTxt), stripTxt.slice(0, 200));
    const due = (await page.getByTestId('medicines-due').innerText()).replace(/\s+/g, ' ');
    for (const g of ['Overdue', 'Due now', 'Due soon', 'As needed', 'One-time / STAT']) {
      rec('A', `group "${g}" shown`, due.includes(g), '');
    }
    const order = ['Overdue', 'Due now', 'Due soon', 'As needed', 'One-time / STAT'].map((g) => due.indexOf(g));
    rec('A', 'groups in spec order', order.every((x, i) => i === 0 || x > order[i - 1]), order);
    rec('A', 'badges: High alert + Allergy match', /High alert/.test(due) && /Allergy match/.test(due), '');
    await sh(page, 'A-due');
    rec('A', 'axe Due list', (await ax(page, 'due list')).length === 0, '');

    // late (metformin BD, overdue slot); skipped when an earlier attempt on these fixtures already recorded it
    if (due.includes('Overdue')) {
    await page.getByRole('button', { name: 'Given: Metformin 1000mg' }).first().click();
    await sheet(page).waitFor();
    const tl = (await sheet(page).getByTestId('mar-timing').innerText().catch(() => '')).trim();
    rec('A', 'late dose shows "Late: due …, window closed …"', /^Late: due \d\d:\d\d, window closed \d\d:\d\d/.test(tl), tl);
    const s0 = await saveBtn(page);
    rec('A', 'late: Save off until a reason', await s0.isDisabled(), await sheet(page).getByTestId('mar-save-reason').innerText().catch(() => ''));
    for (const w of ['Patient away', 'Busy with another patient', 'Medicine came late from pharmacy', 'Recorded after downtime', 'Other']) {
      rec('A', `late chip "${w}"`, await sheet(page).getByRole('button', { name: w, exact: true }).isVisible(), '');
    }
    await sh(page, 'A-late-sheet');
    rec('A', 'axe late sheet', (await ax(page, 'confirm sheet late')).length === 0, '');
    await sheet(page).getByRole('button', { name: 'Busy with another patient' }).click();
    await s0.click();
    const tLate = await toastText(page, /^Recorded: Metformin 1000mg given at/);
    rec('A', 'late Given saved (toast)', Boolean(tLate), tLate);
    const late = await lastSaved(log);
    const stLate = late ? await stored(late.uuid) : {};
    rec('A', 'late stored: 108 reason + LATE warning', stLate['108'] === 'Busy with another patient' && /LATE/.test(String(stLate['111'] ?? '')), stLate);
    taps('Late dose (chart)', M + 3, 4, 'Medicines → Given → late reason → Save');
    await page.waitForTimeout(1500);
    } else {
      append('mar.jsonl', { cfg: CFG, flow: 'A', check: 'late dose (already recorded by an earlier attempt on these fixtures)', pass: true, detail: 'skipped' });
    }

    // Given 3 taps (acetaminophen q1h, due now)
    await page.getByRole('button', { name: 'Given: Acetaminophen 325 mg' }).first().click();
    await sheet(page).waitFor();
    const sTxt = (await sheet(page).innerText()).replace(/\s+/g, ' ');
    rec('A', 'confirm sheet: name + "Check the wristband" + dose as ordered + route', sTxt.includes(FX.P.name.split(' ')[0]) && /Check the wristband: name and ID\./.test(sTxt) && /Dose: 1 Tablet \(as ordered\)/.test(sTxt) && /Route: /.test(sTxt), sTxt.slice(0, 300));
    const tAcet = await timingIfAsked(page);
    rec('A', 'acetaminophen on time', /^On time/.test(tAcet), tAcet);
    await sh(page, 'A-given-sheet');
    rec('A', 'axe confirm sheet', (await ax(page, 'confirm sheet given')).length === 0, '');
    // keyboard / screen reader: focus is in the dialog, Save has a spoken name with the patient
    const saveName = (await (await saveBtn(page)).getAttribute('aria-label')) ?? '';
    rec('A', 'Save spoken name names drug + patient', /^Save: Acetaminophen 325 mg given to /.test(saveName), saveName);
    const focusIn = await page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]')));
    rec('A', 'focus moved into the sheet', focusIn, '');
    await (await saveBtn(page)).click();
    const tA1 = await toastText(page, /^Recorded: Acetaminophen 325 mg given at/);
    rec('A', 'Given saved, toast', Boolean(tA1), tA1);
    taps('Give one due dose as ordered (chart)', M + (/^On time/.test(tAcet) ? 2 : 3), 3, `Medicines → Given → Save${/^On time/.test(tAcet) ? '' : ' (+timing reason)'}`);
    const a1 = await lastSaved(log);
    // Undo from the toast (1 tap)
    const undoT = page.getByRole('button', { name: /^Undo: Acetaminophen 325 mg at / }).first();
    rec('A', 'toast Undo present with spoken name', await undoT.isVisible().catch(() => false), '');
    await undoT.click();
    const tU = await toastText(page, /^Undone\. Acetaminophen 325 mg at/);
    rec('A', 'Undo toast says undone', Boolean(tU), tU);
    await page.waitForTimeout(1500);
    const vA1 = a1 ? await voidReason(a1.uuid) : {};
    rec('A', 'Undo voided the dose on the server (reason "Undone by the recorder…")', vA1.voided === true && /Undone by the recorder within 10 minutes/.test(String(vA1.reason)), vA1);
    taps('Undo (toast)', 1, 1);
    await page.waitForTimeout(1500);
    // give again, then the 2-tap next dose
    await page.getByRole('button', { name: 'Given: Acetaminophen 325 mg' }).first().click();
    await sheet(page).waitFor();
    await timingIfAsked(page);
    await (await saveBtn(page)).click();
    await toastText(page, /^Recorded: Acetaminophen 325 mg given at/);
    const a2 = await lastSaved(log);
    const next = page.getByRole('button', { name: /^Next due: / });
    await next.waitFor({ timeout: 15_000 }).catch(() => undefined);
    const nextName = ((await next.innerText().catch(() => '')) || '').replace(/^Next due: /, '').trim();
    rec('A', 'success line offers Next due (expected Amlodipine 5mg, alphabetical due now)', nextName === 'Amlodipine 5mg', nextName);
    await sh(page, 'A-saved-line');
    let nextTaps = 0;
    if (nextName) {
      await next.click();
      nextTaps++;
      await sheet(page).waitFor();
      const tn = await timingIfAsked(page);
      const s = await saveBtn(page);
      const enabled = await s.isEnabled();
      rec('A', 'next dose sheet ready to save in 1 tap', enabled && /^On time/.test(tn), { tn, reason: await sheet(page).getByTestId('mar-save-reason').innerText().catch(() => '') });
      await s.click();
      nextTaps++;
      const tn2 = await toastText(page, new RegExp(`^Recorded: ${nextName} given at`));
      rec('A', 'next dose saved', Boolean(tn2), tn2);
    }
    taps('Next due dose, same patient', nextTaps, 2, 'Next due → Save');
    const aml = await lastSaved(log);
    // Undo from the success line
    const lineUndo = page.getByTestId('medicines-due').getByRole('alert').or(page.getByTestId('medicines-due').getByRole('status')).getByRole('button', { name: 'Undo', exact: true }).first();
    if (await lineUndo.isVisible().catch(() => false)) {
      await lineUndo.click();
      await toastText(page, /^Undone\./);
      await page.waitForTimeout(1500);
      const v = aml ? await voidReason(aml.uuid) : {};
      rec('A', 'Undo from the success line voids the dose', v.voided === true, v);
    } else {
      rec('A', 'Undo on the success line visible', false, 'not visible');
    }

    // Not given (Other needs a note; then refused)
    await page.getByRole('button', { name: 'Not given: Metformin Co 500mg' }).first().click();
    await sheet(page).waitFor();
    rec('A', 'Not given sheet title', (await sheet(page).getByText('Not given', { exact: true }).first().isVisible()), '');
    for (const w of ['Patient refused', 'Patient not on the ward', 'Nil by mouth', 'Unable to take it', 'Medicine not available', 'No IV access', 'Missed', 'Other']) {
      rec('A', `Not given chip "${w}"`, await sheet(page).getByRole('button', { name: w, exact: true }).isVisible(), '');
    }
    await sheet(page).getByRole('button', { name: 'Other', exact: true }).click();
    const rOther = await sheet(page).getByTestId('mar-save-reason').innerText().catch(() => '');
    rec('A', 'Other needs a note (Save off, "Add a note for Other.")', rOther === 'Add a note for Other.' && (await (await saveBtn(page)).isDisabled()), rOther);
    await sh(page, 'A-notgiven-other');
    rec('A', 'axe Not given sheet', (await ax(page, 'not given sheet')).length === 0, '');
    await sheet(page).getByRole('button', { name: 'Patient refused', exact: true }).click();
    await (await saveBtn(page)).click();
    const tNg = await toastText(page, /^Recorded: Metformin Co 500mg not given \(Patient refused\)/);
    rec('A', 'Not given saved', Boolean(tNg), tNg);
    const ng = await lastSaved(log);
    const stNg = ng ? await stored(ng.uuid) : {};
    rec('A', 'Not given stored outcome 012 + reason 021', stNg['101'] === '012' && stNg['102'] === '021', stNg);
    taps('Not given (refused)', M + 3, 4, 'Medicines → Not given → reason → Save (+Other tried)');
    await page.waitForTimeout(1200);

    // Held
    await page.getByRole('button', { name: 'Not given: Vitamin C Co 500mg' }).first().click();
    await sheet(page).waitFor();
    await sheet(page).getByRole('button', { name: 'Held (clinical decision) instead' }).click();
    await page.waitForTimeout(400);
    const hTxt = (await sheet(page).innerText()).replace(/\s+/g, ' ');
    rec('A', 'Held sheet: tell-the-prescriber line', /The prescriber is not told automatically\./.test(hTxt), '');
    await sheet(page).getByRole('button', { name: 'Prescriber asked to hold', exact: true }).click();
    await (await saveBtn(page)).click();
    const tH = await toastText(page, /^Recorded: Vitamin C Co 500mg held \(Prescriber asked to hold\)/);
    rec('A', 'Held saved', Boolean(tH), tH);
    const held = await lastSaved(log);
    const stH = held ? await stored(held.uuid) : {};
    rec('A', 'Held stored outcome 013 + reason 032', stH['101'] === '013' && stH['102'] === '032', stH);
    taps('Held', M + 4, 4, 'Medicines → Not given → Held instead → reason → Save (spec: +1 known)');
    await page.waitForTimeout(1200);

    // allergy soft stop
    await page.getByRole('button', { name: 'Given: Amoxicillin 500mg' }).first().click();
    await sheet(page).waitFor();
    const alert = sheet(page).getByRole('alert').first();
    const alTxt = (await alert.innerText().catch(() => '')).replace(/\s+/g, ' ');
    rec('A', 'allergy alert at the top of the sheet', /Allergy: .*Amoxicillin.*matches this allergy/.test(alTxt), alTxt);
    for (const w of ['Received before without reaction', 'Will monitor', 'Other']) {
      rec('A', `allergy choice "${w}"`, await sheet(page).getByRole('button', { name: w, exact: true }).isVisible(), '');
    }
    await timingIfAsked(page);
    await sheet(page).getByRole('button', { name: 'Other', exact: true }).first().click();
    await page.waitForTimeout(300);
    const focusLabel = await page.evaluate(() => {
      const a = document.activeElement as HTMLInputElement | null;
      return a?.labels?.[0]?.textContent ?? a?.getAttribute('aria-label') ?? a?.tagName ?? '';
    });
    rec('A', 'Other focuses "Say why (required)"', /Say why/.test(focusLabel), focusLabel);
    const rAl = await sheet(page).getByTestId('mar-save-reason').innerText().catch(() => '');
    rec('A', 'Other without text: Save off ("Add why you are giving it.")', rAl === 'Add why you are giving it.' && (await (await saveBtn(page)).isDisabled()), rAl);
    const sName = (await (await saveBtn(page)).getAttribute('aria-label')) ?? '';
    rec('A', 'Save spoken name says "with allergy warning"', /with allergy warning/.test(sName), sName);
    await sh(page, 'A-allergy');
    rec('A', 'axe allergy sheet', (await ax(page, 'allergy soft stop')).length === 0, '');
    await page.keyboard.type('Tolerated a test dose on the ward yesterday');
    await (await saveBtn(page)).click();
    const tAl = await toastText(page, /^Recorded: Amoxicillin 500mg given at/);
    rec('A', 'allergy Given saved', Boolean(tAl), tAl);
    const al = await lastSaved(log);
    const stAl = al ? await stored(al.uuid) : {};
    rec('A', 'allergy stored 114 = 053 Other + 115 text + ALLERGY_MATCH', stAl['114'] === '053' && /Tolerated/.test(String(stAl['115'])) && /ALLERGY_MATCH/.test(String(stAl['111'])), stAl);
    taps('Allergy match', M + 3, 4, 'Medicines → Given → Other → Save (+ typing)');
    await page.waitForTimeout(1200);

    // STAT
    await page.getByRole('button', { name: 'Given: Ondansetron' }).first().click();
    await sheet(page).waitFor();
    const tStat = await timingIfAsked(page);
    await (await saveBtn(page)).click();
    const tS = await toastText(page, /^Recorded: Ondansetron given at/);
    rec('A', 'STAT given', Boolean(tS), { tStat, tS });
    await page.waitForTimeout(1500);
    const dueAfter = (await page.getByTestId('medicines-due').innerText()).replace(/\s+/g, ' ');
    rec('A', 'STAT leaves the One-time group once given', !/One-time \/ STAT/.test(dueAfter), '');

    // Entered in error after the 10 min Undo window
    await page.clock.fastForward('11:00');
    await page.waitForTimeout(35_000); // the list re-renders on its 30 s tick
    const show = page.getByRole('button', { name: /^Show given and recorded/ });
    if (await show.isVisible().catch(() => false)) {
      await show.click();
    }
    await page.waitForTimeout(800);
    const acetRow = page.locator('li').filter({ hasText: /^Acetaminophen 325 mg/ }).filter({ hasText: /Given / }).first();
    const undoAfter = await acetRow.getByRole('button', { name: /^Undo/ }).count();
    const eie = acetRow.getByRole('button', { name: /^Entered in error: Acetaminophen 325 mg/ });
    rec('A', 'after 10 min: no Undo, Entered in error on the recorded row', undoAfter === 0 && (await eie.isVisible().catch(() => false)), { undoAfter });
    await sh(page, 'A-recorded-after-10min');
    // via the dose history (row tap)
    await acetRow.getByRole('button').first().click();
    const hist = page.getByRole('dialog').filter({ hasText: 'Dose history · last 3 days' });
    await hist.waitFor({ timeout: 10_000 }).catch(() => undefined);
    await page.waitForTimeout(1500);
    rec('A', 'dose history sheet opens', await hist.isVisible().catch(() => false), '');
    rec('A', 'axe dose history', (await ax(page, 'dose history')).length === 0, '');
    await sh(page, 'A-history');
    await hist.getByRole('button', { name: /^Entered in error: / }).first().click();
    const eieSheet = page.getByRole('dialog').filter({ hasText: 'Entered in error?' });
    await eieSheet.waitFor();
    rec('A', 'axe Entered in error sheet', (await ax(page, 'entered in error')).length === 0, '');
    await eieSheet.getByRole('button', { name: 'Recorded twice', exact: true }).click();
    await eieSheet.getByRole('button', { name: 'No', exact: true }).click();
    await sh(page, 'A-eie');
    await eieSheet.getByRole('button', { name: 'Mark as entered in error' }).click();
    const tE = await toastText(page, /^Marked as entered in error: Acetaminophen 325 mg/);
    rec('A', 'Entered in error toast', Boolean(tE), tE);
    await page.waitForTimeout(1500);
    const vE = a2 ? await voidReason(a2.uuid) : {};
    rec('A', 'Entered in error voids with reason + "actually given: no"', vE.voided === true && /Entered in error: Recorded twice\. Dose actually given: no\./.test(String(vE.reason)), vE);
    taps('Entered in error (Given record)', M + 6, 5, 'Medicines → Show given and recorded → row → Entered in error → reason → given? → Mark');
    append('log-A.json', log);
    await ctx.close();
  });

  test('B two phones: PRN indication + too soon, duplicate, doctor + midlevel record', async ({ browser }) => {
    test.skip(!want('B'));
    const A = await ctxFor(browser, 'login-nurse');
    const D = await ctxFor(browser, 'login-doctor');
    await goDue(A.page);
    await goDue(D.page);
    // doctor opens Give on the PRN first (stale), the nurse gives it
    await D.page.getByRole('button', { name: 'Give: Paracetamol 500mg' }).click();
    await sheet(D.page).waitFor();
    await sheet(D.page).getByRole('button', { name: 'Pain', exact: true }).click();
    await A.page.getByRole('button', { name: 'Give: Paracetamol 500mg' }).click();
    await sheet(A.page).waitFor();
    const prnTxt = (await sheet(A.page).innerText()).replace(/\s+/g, ' ');
    rec('B', 'PRN sheet: "Give as needed", Given for chips incl. the order\'s condition', /Give as needed/.test(prnTxt) && (await sheet(A.page).getByRole('button', { name: 'pain', exact: true }).isVisible()), prnTxt.slice(0, 200));
    const r0 = await sheet(A.page).getByTestId('mar-save-reason').innerText().catch(() => '');
    rec('B', 'PRN: Save off until "what it is for"', r0 === 'Choose what it is for.', r0);
    await sh(A.page, 'B-prn');
    rec('B', 'axe PRN sheet', (await ax(A.page, 'prn sheet')).length === 0, '');
    await sheet(A.page).getByRole('button', { name: 'pain', exact: true }).click();
    await (await saveBtn(A.page)).click();
    const tP = await toastText(A.page, /^Recorded: Paracetamol 500mg given at/);
    rec('B', 'PRN given (nurse)', Boolean(tP), tP);
    const prn = await lastSaved(A.log);
    const stP = prn ? await stored(prn.uuid) : {};
    rec('B', 'PRN stored 109 Given for = pain', stP['109'] === 'pain', stP);
    taps('As needed', 4, 4, 'Medicines → Give → indication → Save');
    await A.page.waitForTimeout(2500);
    const giveBtn = A.page.getByRole('button', { name: 'Give: Paracetamol 500mg' });
    rec('B', 'PRN Give disabled after a dose (next allowed later)', await giveBtn.isDisabled().catch(() => false), '');
    const prnRow = (await A.page.locator('li').filter({ hasText: /^Paracetamol 500mg/ }).first().innerText()).replace(/\s+/g, ' ');
    rec('B', 'PRN row: "Last given … · 1 in 24 h … next allowed from"', /Last given .*1 in 24 h.*next allowed from/.test(prnRow), prnRow);
    // doctor's stale sheet: too soon
    await (await saveBtn(D.page)).click();
    await D.page.waitForTimeout(3000);
    const dPrn = D.log.filter((x) => x.order === O.para).pop();
    const note = (await D.page.getByTestId('medicines-due').getByRole('alert').first().innerText().catch(() => '')).replace(/\s+/g, ' ');
    rec('B', 'second phone PRN: server tooSoon, sheet closed, server words on the list', dPrn?.code === 'agenticmrs.mar.tooSoon' && !(await sheet(D.page).isVisible().catch(() => false)) && note.length > 0, { code: dPrn?.code, message: dPrn?.message, note });
    await sh(D.page, 'B-prn-toosoon');

    // duplicate: doctor opens Given Esomeprazole, nurse saves it first
    await D.page.getByRole('button', { name: 'Given: Esomeprazole 20mg' }).first().click();
    await sheet(D.page).waitFor();
    await timingIfAsked(D.page);
    await A.page.getByRole('button', { name: 'Given: Esomeprazole 20mg' }).first().click();
    await sheet(A.page).waitFor();
    await timingIfAsked(A.page);
    await (await saveBtn(A.page)).click();
    const tEs = await toastText(A.page, /^Recorded: Esomeprazole 20mg given at/);
    rec('B', 'nurse gives Esomeprazole', Boolean(tEs), tEs);
    await (await saveBtn(D.page)).click();
    await D.page.waitForTimeout(3000);
    const dDup = D.log.filter((x) => x.order === O.eso).pop();
    const dupNote = (await D.page.getByTestId('medicines-due').getByRole('alert').first().innerText().catch(() => '')).replace(/\s+/g, ' ');
    rec('B', 'second phone: duplicate refused, server words shown (who + when), no "save anyway"', dDup?.code === 'agenticmrs.mar.duplicate' && dupNote.length > 0 && !(await D.page.getByRole('button', { name: /anyway/i }).count()), { code: dDup?.code, message: dDup?.message, dupNote });
    await sh(D.page, 'B-duplicate');
    rec('B', 'axe duplicate note', (await ax(D.page, 'duplicate list note')).length === 0, '');
    // doctor records
    await D.page.getByRole('button', { name: 'Given: Ibuprofen Co 400mg' }).first().click();
    await sheet(D.page).waitFor();
    await timingIfAsked(D.page);
    await (await saveBtn(D.page)).click();
    const tD = await toastText(D.page, /^Recorded: Ibuprofen Co 400mg given at/);
    rec('B', 'doctor can record a dose', Boolean(tD), tD);
    append('log-B-nurse.json', A.log);
    append('log-B-doctor.json', D.log);
    await A.ctx.close();
    await D.ctx.close();
    const M = await ctxFor(browser, 'login-midlevel');
    await goDue(M.page);
    await M.page.getByRole('button', { name: 'Given: Omeprazole Co 20mg' }).first().click();
    await sheet(M.page).waitFor();
    await timingIfAsked(M.page);
    await (await saveBtn(M.page)).click();
    const tM = await toastText(M.page, /^Recorded: Omeprazole Co 20mg given at/);
    rec('B', 'midlevel can record a dose', Boolean(tM), tM);
    append('log-B-midlevel.json', M.log);
    await M.ctx.close();
  });

  test('C high-alert: gateway down, token > 5 min, mismatch (LASA), match, child without weight', async ({ browser }) => {
    test.skip(!want('C'));
    const { ctx, page, log } = await ctxFor(browser, 'login-nurse');
    await goDue(page);
    // 1. gateway unavailable (503 on med-label) → reason path, saved as not_done
    await page.route(ML_RE, (r) => r.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"med_label_off"}' }));
    await page.getByRole('button', { name: 'Given: Oxycodone', exact: true }).first().click();
    await sheet(page).waitFor();
    await timingIfAsked(page);
    const ha = (await sheet(page).innerText()).replace(/\s+/g, ' ');
    rec('C', 'high-alert line + classes', /High-alert medicine\. Check the patient, drug, dose and route again before you give it\./.test(ha) && /opioids/.test(ha), '');
    const r1 = await sheet(page).getByTestId('mar-save-reason').innerText().catch(() => '');
    rec('C', 'high-alert: Save off "Check the label first"', /Check the label first/.test(r1), r1);
    const camBtn = sheet(page).getByRole('button', { name: 'Check the label', exact: true });
    const cam = { name: await camBtn.innerText().catch(() => ''), controls: await camBtn.getAttribute('aria-controls').catch(() => null) };
    const input = await page.evaluate((id) => {
      const el = id ? document.getElementById(id) : null;
      return el ? { type: el.getAttribute('type'), accept: el.getAttribute('accept'), capture: el.getAttribute('capture'), hidden: (el as HTMLInputElement).hidden, ariaHidden: el.getAttribute('aria-hidden'), tabIndex: (el as HTMLInputElement).tabIndex } : null;
    }, cam.controls);
    rec('C', 'camera a11y: named button, aria-controls the hidden file input (image/*, capture=environment, aria-hidden, no tab stop)', cam.name === 'Check the label' && input?.type === 'file' && input?.accept === 'image/*' && input?.capture === 'environment' && input?.ariaHidden === 'true' && input?.tabIndex === -1, { cam, input });
    await sh(page, 'C-highalert-sheet');
    rec('C', 'axe high-alert sheet', (await ax(page, 'high-alert sheet')).length === 0, '');
    await photo(page, 'oxycodone-5mg-b.png');
    await waitRead(page);
    const off = (await sheet(page).getByTestId('mar-label-step').innerText()).replace(/\s+/g, ' ');
    const notAvail = await sheet(page).getByRole('button', { name: 'Check not available', exact: true }).getAttribute('aria-pressed').catch(() => null);
    rec('C', 'gateway down: "isn\'t working right now" + Retake + reason chips ("Check not available" chosen)', /The label check isn't working right now\. Check the label yourself\./.test(off) && /Retake photo/.test(off) && notAvail === 'true', { off: off.slice(0, 220), notAvail });
    await sh(page, 'C-gateway-down');
    rec('C', 'axe gateway-down step', (await ax(page, 'label unavailable')).length === 0, '');
    await (await saveBtn(page)).click();
    const tG = await toastText(page, /^Recorded: Oxycodone given at/);
    rec('C', 'gateway down: dose saved with the reason', Boolean(tG), tG);
    const g = await lastSaved(log);
    const stG = g ? await stored(g.uuid) : {};
    rec('C', 'stored: label not_done + 121 "Check not available" + HIGH_ALERT', /Check not available/.test(String(stG['121'])) && /HIGH_ALERT/.test(String(stG['111'])), stG);
    await page.unroute(ML_RE);
    await page.waitForTimeout(1500);

    // 2. token older than 5 minutes (tramadol): read, age the clock 6 min (Date.now only), Save → retake prompt
    await page.getByRole('button', { name: 'Given: Tramadol 50mg' }).first().click();
    await sheet(page).waitFor();
    await timingIfAsked(page);
    await photo(page, 'tramadol-50mg.png');
    await waitRead(page);
    const read = (await sheet(page).getByTestId('mar-label-step').innerText()).replace(/\s+/g, ' ');
    rec('C', 'label read: "Label shows" fields + "Order:" + engine line + "server compares"', /Label shows/.test(read) && /traMADol/i.test(read) && /50 mg/.test(read) && /Order: Tramadol 50mg/.test(read) && /Read by/.test(read) && /The server compares the label with the order when you save/.test(read), read.slice(0, 400));
    await sh(page, 'C-label-read');
    rec('C', 'axe label read', (await ax(page, 'label read')).length === 0, '');
    await page.evaluate(() => {
      const real = Date.now.bind(Date);
      (window as any).__v32real = real;
      Date.now = () => real() + 6 * 60_000;
    });
    const posts0 = log.filter((x) => x.status).length;
    await (await saveBtn(page)).click();
    await page.waitForTimeout(1200);
    const exp = (await sheet(page).getByTestId('mar-label-step').innerText()).replace(/\s+/g, ' ');
    rec('C', 'token > 5 min: not sent, "more than 5 minutes old" + Retake + reasons', /The label photo is more than 5 minutes old\. Retake it, or add why it was not checked\./.test(exp) && /Retake photo/.test(exp) && log.filter((x) => x.status).length === posts0, exp.slice(0, 200));
    await sh(page, 'C-token-expired');
    await page.evaluate(() => {
      Date.now = (window as any).__v32real;
    });
    // 3. retake with a look-alike label (traZODone) → server mismatch
    await photo(page, 'trazodone-50mg.png');
    await waitRead(page);
    await (await saveBtn(page)).click();
    await page.waitForTimeout(2500);
    const mm = log.filter((x) => x.order === O.tram).pop();
    const mmTxt = (await sheet(page).getByTestId('mar-label-step').innerText()).replace(/\s+/g, ' ');
    rec('C', 'LASA label: server labelMismatch, its words + Retake / Don\'t give / I checked', mm?.code === 'agenticmrs.mar.labelMismatch' && /Retake photo/.test(mmTxt) && /Don't give/.test(mmTxt) && /I checked, it's correct/.test(mmTxt), { code: mm?.code, message: mm?.message, step: mmTxt.slice(0, 300) });
    await sh(page, 'C-mismatch');
    rec('C', 'axe mismatch', (await ax(page, 'label mismatch')).length === 0, '');
    await sheet(page).getByRole('button', { name: "Don't give" }).click();
    await page.waitForTimeout(600);
    const dg = (await sheet(page).innerText()).replace(/\s+/g, ' ');
    rec('C', "Don't give switches to Not given", /Why was it not given\?/i.test(dg) && /Save: not given/i.test(dg), dg.slice(-400));
    await sheet(page).getByRole('button', { name: 'Cancel' }).click();
    await page.waitForTimeout(600);
    // again: mismatch resolved with "I checked" + reason
    await page.getByRole('button', { name: 'Given: Tramadol 50mg' }).first().click();
    await sheet(page).waitFor();
    await timingIfAsked(page);
    await photo(page, 'trazodone-50mg-b.png');
    await waitRead(page);
    await (await saveBtn(page)).click();
    await page.waitForTimeout(2500);
    await sheet(page).getByRole('button', { name: "I checked, it's correct" }).click();
    const rMm = await sheet(page).getByTestId('mar-save-reason').innerText().catch(() => '');
    rec('C', 'I checked without a reason: Save off', /Retake the photo, choose/.test(rMm), rMm);
    await page.keyboard.type('Pharmacy confirmed the box is tramadol, outer label misprinted (test)');
    await (await saveBtn(page)).click();
    const tMm = await toastText(page, /^Recorded: Tramadol 50mg given at .*Label mismatch saved with your reason\./);
    rec('C', 'mismatch override saved, toast says so', Boolean(tMm), tMm);
    const mmS = await lastSaved(log);
    const stMm = mmS ? await stored(mmS.uuid) : {};
    rec('C', 'stored: 120 = 071 I checked + 121 reason + LABEL_MISMATCH', stMm['120'] === '071' && /Pharmacy confirmed/.test(String(stMm['121'])) && /LABEL_MISMATCH/.test(String(stMm['111'])), stMm);
    taps('High-alert, mismatch resolved', 7, 6, 'Medicines → Given → Check the label → shutter → Save → I checked → Save (+typing, + OS confirm); spec 7');
    await page.waitForTimeout(1500);

    // 4. match (Oxycodone 5mg)
    await page.getByRole('button', { name: 'Given: Oxycodone 5mg' }).first().click();
    await sheet(page).waitFor();
    await timingIfAsked(page);
    await photo(page, 'oxycodone-5mg.png');
    await waitRead(page);
    const rd = (await sheet(page).getByTestId('mar-label-step').innerText()).replace(/\s+/g, ' ');
    await (await saveBtn(page)).click();
    const tMa = await toastText(page, /^Recorded: Oxycodone 5mg given at .*Label matches the order\./);
    rec('C', 'label match: saved, toast "Label matches the order."', Boolean(tMa), { tMa, rd: rd.slice(0, 200) });
    const ma = await lastSaved(log);
    const stMa = ma ? await stored(ma.uuid) : {};
    rec('C', 'stored: 116 = 061 match + LABEL_MATCH, 118 is the signed label (no loose client fields)', stMa['116'] === '061' && /LABEL_MATCH/.test(String(stMa['111'])), stMa);
    const sent118 = (ma?.members ?? []).find((m: any) => m[0] === '118');
    rec('C', 'phone sent obs 118 = {"token": …} only', Boolean(sent118) && /^\{"token":"/.test(String(sent118[1])), sent118);
    const mlA = log.filter((x) => 'medLabel' in x).pop();
    const pA = tokPayload(mlA?.token);
    rec('C', 'SEC-1563: photo sent with ?order=<dose A order>&patient=<P>', mlA?.medLabel === 200 && mlA?.qOrder === O.oxy5 && mlA?.qPatient === P, { status: mlA?.medLabel, qOrder: mlA?.qOrder, qPatient: mlA?.qPatient });
    rec('C', 'SEC-1563: token payload v 2 bound to dose A order + P', pA?.v === 2 && pA?.order === O.oxy5 && pA?.patient === P, { v: pA?.v, order: pA?.order, patient: pA?.patient });
    rec('C', 'SEC-1563: the token saved on dose A is the one read on dose A', Boolean(sent118) && String(sent118[1]).includes(String(mlA?.token).slice(0, 60)), '');
    taps('High-alert, label photo', 5, 5, 'Medicines → Given → Check the label → shutter → Save (+ OS confirm)');
    await sh(page, 'C-match-saved');

    // 5. child without a recent weight, high-alert → refused
    await goDue(page, K);
    const ks = (await page.getByTestId('mar-safety-strip').innerText()).replace(/\s+/g, ' ');
    // BUG-0341: no weight, or one that is too old, must be a warning in the strip
    rec('C', 'child: strip warns (no weight, or weight N days old)', /(No weight recorded\.|Weight [\d.]+ kg · \d+ days old \(.+\)\.) Weigh the child before weight-based doses\./.test(ks), ks);
    await page.getByRole('button', { name: 'Given: Oxycodone', exact: true }).first().click();
    await sheet(page).waitFor();
    await timingIfAsked(page);
    const kTxt = (await sheet(page).innerText()).replace(/\s+/g, ' ');
    await sheet(page).getByRole('button', { name: 'Skip the photo' }).click();
    await sheet(page).getByRole('button', { name: 'Label damaged', exact: true }).click();
    await (await saveBtn(page)).click();
    await page.waitForTimeout(3000);
    const kr = log.filter((x) => x.order === O.oxy_k).pop();
    const kAlert = (await page.getByRole('alert').allInnerTexts()).join(' | ').replace(/\s+/g, ' ');
    rec('C', 'child high-alert without weight: refused (paediatricWeight), server words shown, nothing saved', kr?.code === 'agenticmrs.mar.paediatricWeight' && kr?.status === 400 && /weight/i.test(kAlert), { code: kr?.code, message: kr?.message, kAlert: kAlert.slice(0, 300), sheet: kTxt.slice(0, 700) });
    await sh(page, 'C-child-refused');
    rec('C', 'axe child sheet', (await ax(page, 'child refused')).length === 0, '');
    const kd = await restJson(`${REST}/agenticmrs/mar?patient=${K}`);
    const kItem = (kd.results ?? []).find((x: any) => x.order === O.oxy_k);
    rec('C', 'child: no dose stored', (kItem?.records ?? []).length === 0, { records: kItem?.records?.length });
    append('log-C.json', log.map((x) => ({ ...x, token: x.token ? '<token>' : x.token })));
    await ctx.close();
  });

  test('F label context (SEC-1563): other dose drops the photo, other patient, server LABEL_TOKEN_CONTEXT on the phone', async ({ browser }) => {
    test.skip(!want('F'));
    const { ctx, page, log } = await ctxFor(browser, 'login-nurse');
    await goDue(page);
    const step = async () => (await sheet(page).getByTestId('mar-label-step').innerText().catch(() => '')).replace(/\s+/g, ' ');
    // 1. photo on dose A (Amlodipine), Cancel, open dose B (Esomeprazole): no photo carried, fresh "Check the label" prompt
    await page.getByRole('button', { name: 'Given: Amlodipine 5mg' }).first().click();
    await sheet(page).waitFor();
    await timingIfAsked(page);
    await photo(page, 'oxycodone-5mg.png');
    await waitRead(page);
    const mlA = log.filter((x) => 'medLabel' in x).pop();
    const readA = await step();
    rec('F', 'dose A read: "Label shows", context = Amlodipine order + P', /Label shows/.test(readA) && mlA?.qOrder === O.aml && mlA?.qPatient === P && tokPayload(mlA?.token)?.order === O.aml, { qOrder: mlA?.qOrder, readA: readA.slice(0, 160) });
    await sheet(page).getByRole('button', { name: 'Cancel' }).click();
    await page.waitForTimeout(600);
    await page.getByRole('button', { name: 'Given: Esomeprazole 20mg' }).first().click();
    await sheet(page).waitFor();
    await timingIfAsked(page);
    const stB = await step();
    const camB = await sheet(page).getByRole('button', { name: /^Check the label/ }).first().isVisible().catch(() => false);
    rec('F', 'dose B: photo of dose A dropped, fresh "Check the label" prompt (no "Label shows", no Retake)', camB && !/Label shows/.test(stB) && !/Retake photo/.test(stB), stB.slice(0, 200));
    await sh(page, 'F-otherdose-fresh');
    rec('F', 'axe dose B fresh label step', (await ax(page, 'label other dose fresh')).length === 0, '');
    await (await saveBtn(page)).click();
    const tB = await toastText(page, /^Recorded: Esomeprazole 20mg given at/);
    const sB = await lastSaved(log);
    const sent118B = (sB?.members ?? []).find((m: any) => m[0] === '118');
    rec('F', 'dose B saved without dose A\'s token (no obs 118 token sent)', Boolean(tB) && sB?.order === O.eso && !(sent118B && String(sent118B[1]).includes(String(mlA?.token).slice(0, 40))), { tB, sent118B });
    const stBs = sB ? await stored(sB.uuid) : {};
    rec('F', 'dose B stored: label not LABEL_MATCH (no photo counted)', !/LABEL_MATCH/.test(String(stBs['111'] ?? '')) && stBs['116'] !== '061', stBs);
    await page.waitForTimeout(1500);

    // 2. photo on P's dose, then the app navigates to child K's Medicines (in-app history) while the sheet is open
    await page.getByRole('button', { name: 'Given: Vitamin C Co 500mg' }).first().click();
    await sheet(page).waitFor();
    await timingIfAsked(page);
    await photo(page, 'oxycodone-5mg-b.png');
    await waitRead(page);
    const postsBefore = log.filter((x) => x.status).length;
    await page.evaluate((k) => {
      window.history.pushState(null, '', window.location.pathname.replace(/\/patient\/[^/]+\//, `/patient/${k}/`) + '?view=due');
      window.dispatchEvent(new PopStateEvent('popstate'));
    }, K);
    await page.waitForTimeout(3500);
    const open = await sheet(page).isVisible().catch(() => false);
    const sTxt = open ? (await sheet(page).innerText()).replace(/\s+/g, ' ') : '';
    const kStep = open ? await step() : '';
    const pFirst = String(FX.P.name ?? '').split(' ')[0];
    rec('F', 'patient change under the sheet: P\'s sheet closed, or it shows no P photo (fresh / "for another dose")', !open || (!/Label shows/.test(kStep) && (!/Vitamin C/.test(sTxt) || /another dose/.test(kStep))), { url: page.url().replace(BASE, ''), open, kStep: kStep.slice(0, 200), sheet: sTxt.slice(0, 300), pNameShown: pFirst ? sTxt.includes(pFirst) : null });
    rec('F', 'patient change: nothing saved by the navigation', log.filter((x) => x.status).length === postsBefore, '');
    await sh(page, 'F-patient-change');
    if (open) {
      await sheet(page).getByRole('button', { name: 'Cancel' }).click().catch(() => undefined);
    }

    // 3. server path: a genuine token read for Omeprazole is presented on Ibuprofen (request rewritten in the test) →
    //    module stores not_done + LABEL_TOKEN_CONTEXT; the phone shows "not counted"
    await goDue(page);
    await page.getByRole('button', { name: 'Given: Omeprazole Co 20mg' }).first().click();
    await sheet(page).waitFor();
    await timingIfAsked(page);
    await photo(page, 'tramadol-50mg-b.png');
    await waitRead(page);
    const mlO = log.filter((x) => 'medLabel' in x).pop();
    await sheet(page).getByRole('button', { name: 'Cancel' }).click();
    await page.waitForTimeout(600);
    await page.getByRole('button', { name: 'Given: Ibuprofen Co 400mg' }).first().click();
    await sheet(page).waitFor();
    await timingIfAsked(page);
    await photo(page, 'tramadol-50mg.png');
    await waitRead(page);
    let swapped = false;
    await page.route(/\/ws\/rest\/v1\/encounter(\?|$)/, async (r) => {
      const b = r.request().postDataJSON?.();
      const g = b?.obs?.[0];
      const m = (g?.groupMembers ?? []).find((x: any) => String(x.concept).endsWith('118'));
      if (r.request().method() === 'POST' && m && mlO?.token) {
        m.value = JSON.stringify({ token: mlO.token });
        swapped = true;
        return r.continue({ postData: JSON.stringify(b) });
      }
      return r.continue();
    });
    await (await saveBtn(page)).click();
    const tC = await toastText(page, /^Recorded: Ibuprofen Co 400mg given at/);
    await page.unroute(/\/ws\/rest\/v1\/encounter(\?|$)/);
    const nc = (await page.getByTestId('mar-label-not-counted').innerText().catch(() => '')).trim();
    rec('F', 'server context refusal shown: "taken for another dose or patient, so it was not counted" + toast "Label check not counted."', swapped && /Label check: not done\. The photo was taken for another dose or patient, so it was not counted\./.test(nc) && /Label check not counted\./.test(tC), { swapped, nc, tC });
    const sC = await lastSaved(log);
    const stC = sC ? await stored(sC.uuid) : {};
    rec('F', 'stored: not_done + LABEL_TOKEN_CONTEXT on Ibuprofen', sC?.order === O.ibu && /LABEL_TOKEN_CONTEXT/.test(String(stC['111'] ?? '')) && !/LABEL_MATCH/.test(String(stC['111'] ?? '')), stC);
    await sh(page, 'F-context-not-counted');
    rec('F', 'axe saved line (not counted)', (await ax(page, 'label not counted')).length === 0, '');
    append('log-F.json', log.map((x) => ({ ...x, token: x.token ? '<token>' : x.token })));
    await ctx.close();
  });

  test('D ward chip, Tasks, read-only personas, 200% text', async ({ browser }) => {
    test.skip(!want('D'));
    const W = await ctxFor(browser, 'login-nurse', FX.ward);
    await W.page.goto(`${SPA}/ward/${FX.ward}`);
    await W.page.waitForTimeout(4000);
    const chip = W.page.getByRole('button', { name: /^Medicines/ }).or(W.page.getByRole('tab', { name: /^Medicines/ })).or(W.page.getByRole('radio', { name: /^Medicines/ })).first();
    rec('D', 'ward: Medicines chip shown', await chip.isVisible().catch(() => false), await chip.innerText().catch(() => ''));
    await chip.click().catch(() => undefined);
    await W.page.waitForTimeout(2500);
    const row = W.page.getByRole('button', { name: new RegExp(`^Open medicines due for .*${FX.P.name}`) });
    const rowName = (await row.getAttribute('aria-label').catch(() => '')) ?? '';
    rec('D', 'ward Medicines: P listed with "n due" facts', await row.isVisible().catch(() => false), rowName);
    await sh(W.page, 'D-ward-medicines');
    rec('D', 'axe ward Medicines', (await ax(W.page, 'ward medicines')).length === 0, '');
    rec('D', 'ward list has no record buttons', (await W.page.getByRole('button', { name: /^(Given|Not given|Give):/ }).count()) === 0, '');
    await row.click().catch(() => undefined);
    await W.page.waitForTimeout(3000);
    rec('D', 'ward row opens /patient/P/medicines?view=due', /\/patient\/[^/]+\/medicines\?view=due/.test(W.page.url()) && (await W.page.getByTestId('medicines-due').isVisible().catch(() => false)), W.page.url().replace(BASE, ''));
    taps('From the ward', 4, 4, 'Medicines chip → patient → Given → Save');
    await W.page.goto(`${SPA}/tasks`);
    await W.page.waitForTimeout(5000);
    const tasks = W.page.getByRole('button', { name: new RegExp(`^Open medicines due for .*${FX.P.name}`) });
    const tasksSec = (await W.page.locator('body').innerText()).includes('Medicines due');
    rec('D', 'Tasks: "Medicines due" section with P', tasksSec && (await tasks.isVisible().catch(() => false)), '');
    await sh(W.page, 'D-tasks');
    rec('D', 'axe Tasks', (await ax(W.page, 'tasks')).length === 0, '');
    await tasks.click().catch(() => undefined);
    await W.page.waitForTimeout(3000);
    rec('D', 'Tasks row opens Due', /medicines\?view=due/.test(W.page.url()), W.page.url().replace(BASE, ''));
    taps('From Tasks', 3, 3, 'patient row → Given → Save');
    // 200 % text on the confirm sheet
    await goDue(W.page);
    await W.page.evaluate(() => (document.documentElement.style.fontSize = '200%'));
    await W.page.waitForTimeout(800);
    const g = W.page.getByRole('button', { name: /^Given: Vitamin C Co 500mg|^Given: Amlodipine 5mg/ }).first();
    if (await g.isVisible().catch(() => false)) {
      await g.click();
      await sheet(W.page).waitFor();
      const ov = await W.page.evaluate(() => ({ sw: document.scrollingElement?.scrollWidth ?? 0, iw: window.innerWidth }));
      const sv = await saveBtn(W.page);
      await sv.scrollIntoViewIfNeeded().catch(() => undefined);
      const box = await sv.boundingBox();
      rec('D', '200% text: no sideways scroll, Save reachable', ov.sw <= ov.iw + 1 && Boolean(box) && (box!.x + box!.width) <= VP[0] + 1, { ov, box });
      await sh(W.page, 'D-200pct-sheet');
      await sheet(W.page).getByRole('button', { name: 'Cancel' }).click();
    } else {
      rec('D', '200% text: a due row to open', false, 'no Given row');
    }
    await sh(W.page, 'D-200pct-list');
    await W.ctx.close();
    for (const login of ['login-pharmacist', 'login-clerk', 'login-lab_tech']) {
      const R = await ctxFor(browser, login);
      await R.page.goto(`${SPA}/patient/${P}/medicines?view=due`);
      await R.page.waitForTimeout(6000);
      const dueShown = await R.page.getByTestId('medicines-due').isVisible().catch(() => false);
      const n = await R.page.getByRole('button', { name: /^(Given|Not given|Give|Undo|Entered in error)\b/ }).count();
      rec('D', `${login}: no recording (Due read-only or hidden)`, n === 0 && R.log.length === 0, { dueShown, buttons: n });
      await sh(R.page, `D-${login}`);
      if (dueShown) {
        rec('D', `axe ${login} Due`, (await ax(R.page, `${login} due`)).length === 0, '');
      }
      await R.ctx.close();
    }
  });

  test('E Mark done (BUG-0330)', async ({ browser }) => {
    test.skip(!want('E'));
    const N = await ctxFor(browser, 'login-nurse');
    const page = N.page;
    await page.goto(`${SPA}/patient/${P}/orders`);
    await page.waitForTimeout(6000);
    const rowOf = (txt: string) => page.locator('li').filter({ hasText: txt }).first();
    const markIn = (txt: string) => rowOf(txt).getByRole('button', { name: /^Mark .+ done$/ });
    await sh(page, 'E-orders');
    rec('E', 'Mark done on Other orders (A, B, C)', (await markIn('Dressing change left forearm').isVisible().catch(() => false)) && (await markIn('Elevate the left arm').isVisible().catch(() => false)), '');
    const dRow = (await rowOf('Bladder scan').innerText().catch(() => '')).replace(/\s+/g, ' ');
    rec('E', 'lab-completed row (stock path): no Done-by line, no Mark done', !/Done by/.test(dRow) && (await markIn('Bladder scan').count()) === 0, dRow);
    rec('E', 'drug rows: no Mark done', (await page.locator('li').filter({ hasText: /Metformin|Oxycodone|Paracetamol/ }).getByRole('button', { name: /^Mark .+ done$/ }).count()) === 0, '');
    rec('E', 'axe orders', (await ax(page, 'orders mark done')).length === 0, '');
    // A: mark, Undo from the toast
    await markIn('Dressing change left forearm').click();
    const t1 = await toastText(page, /^Marked done\. Saved with your name and the time\./);
    rec('E', 'Mark done toast', Boolean(t1), t1);
    const evA = await restJson(`${REST}/agenticmrs/order/${O.otherA}/completion`);
    rec('E', 'server: A COMPLETED, event by the nurse', evA.fulfillerStatus === 'COMPLETED' && evA.event?.action === 'COMPLETED', { st: evA.fulfillerStatus, by: evA.event?.user?.display });
    const lineA = (await rowOf('Dressing change left forearm').getByTestId('order-done-line').innerText().catch(() => '')).trim();
    rec('E', '"Done by" from the server event', Boolean(evA.event?.user?.display) && lineA.includes(`Done by ${evA.event?.user?.display}`), { lineA, server: evA.event?.user?.display });
    await sh(page, 'E-marked');
    await page.getByRole('button', { name: /^Undo mark done for / }).first().click();
    const t2 = await toastText(page, /^Undone\. .* is not marked done\./);
    rec('E', 'Undo (toast) says undone', Boolean(t2), t2);
    await page.waitForTimeout(1500);
    const evA2 = await restJson(`${REST}/agenticmrs/order/${O.otherA}/completion`);
    const oA = await restJson(`${REST}/order/${O.otherA}?v=custom:(fulfillerStatus,fulfillerComment)`);
    rec('E', 'REST after toast Undo: order back to null status + comment', evA2.done === false && oA.fulfillerStatus == null && oA.fulfillerComment == null, { done: evA2.done, oA });
    taps('Mark done + Undo (toast)', 2, 2);
    // B: mark, Undo from the row
    await markIn('Elevate the left arm').click();
    await toastText(page, /^Marked done\./);
    await page.waitForTimeout(3500); // let the toast go
    const rowUndo = rowOf('Elevate the left arm').getByRole('button', { name: /^Undo mark done for / });
    rec('E', 'row Undo next to the Done-by line', await rowUndo.isVisible().catch(() => false), '');
    await rowUndo.click().catch(() => undefined);
    await toastText(page, /^Undone\./);
    await page.waitForTimeout(1500);
    const oB = await restJson(`${REST}/order/${O.otherB}?v=custom:(fulfillerStatus,fulfillerComment)`);
    rec('E', 'REST after row Undo: B null', oB.fulfillerStatus == null, oB);
    // C: marked by the nurse, seen by the doctor
    await markIn('Wound check right leg').click();
    await toastText(page, /^Marked done\./);
    await N.ctx.close();
    const Dr = await ctxFor(browser, 'login-doctor');
    await Dr.page.goto(`${SPA}/patient/${P}/orders`);
    await Dr.page.waitForTimeout(6000);
    const cRow = Dr.page.locator('li').filter({ hasText: 'Wound check right leg' }).first();
    const cLine = (await cRow.getByTestId('order-done-line').innerText().catch(() => '')).trim();
    const cUndo = await cRow.getByRole('button', { name: /^Undo/ }).count();
    rec('E', 'doctor sees "Done by <nurse>" and no Undo', /^Done by /.test(cLine) && cUndo === 0, { cLine, cUndo });
    const dRow2 = (await Dr.page.locator('li').filter({ hasText: 'Bladder scan' }).first().innerText().catch(() => '')).replace(/\s+/g, ' ');
    rec('E', 'doctor: lab-completed row has no Done-by line', !/Done by/.test(dRow2), dRow2);
    await sh(Dr.page, 'E-doctor-view');
    rec('E', 'axe doctor orders', (await ax(Dr.page, 'orders doctor')).length === 0, '');
    await Dr.ctx.close();
  });

  test.afterAll(() => {
    append('summary.jsonl', { cfg: CFG, tag: TAG, failures });
  });
});

void expect;
