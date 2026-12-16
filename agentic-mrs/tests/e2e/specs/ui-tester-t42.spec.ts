/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * ui-tester, independent review of TASK-0042 (chart audit #5, Lanes A + B): ward discharge checklist + discharge summary,
 * inpatient header line, ward-round sheet, admit sheet, ward row facts, lab tech results entry + critical step,
 * Diabetes review ticks (urine ACR), Today critical tile category=laboratory, hand-over via notes/new?kind=handover,
 * Records Delete governed by record.delete, assistant open_screen targets.
 *
 * WRITE-FREE: every REST/FHIR write is answered in the browser (fake 200 or 500) and recorded, never sent; the assistant
 * gateway is mocked where it is used. Functional checks run on 390x844 light; axe on light + dark; 200 % at 360x800 dark.
 * Synthetic patients only (seeded "Test Scenario-*" patients, `make seed-scenarios`).
 */
import * as fs from 'fs';
import * as path from 'path';
import { ARTIFACTS, AxeBuilder, REST, expect, test, type APIRequestContext, type Page } from '../fixtures';

const WARD1 = { uuid: '184ac7d9-225a-41f8-bac7-c87b1327e1b0', name: 'Ward 1' };
const WARD = { uuid: 'bb54b5f6-0492-4be2-8e45-7d5c7d3deaaa', name: 'Test Scenario-Ward' };
const WTRANSFER = { uuid: 'a8c5d992-dbca-4a14-9caa-269254963ac3', name: 'Test Scenario-WardTransfer' };
const WADMIT = { uuid: 'dc38a897-9428-40a5-8573-e022500fa069', name: 'Test Scenario-WardAdmit' };
const DMHTN = { uuid: 'cac64717-ad19-4485-a50d-519f95e886c2', name: 'Test Scenario-DMHTN' };
const CRITK = { uuid: 'e508fa15-1060-4ba9-94cf-405d743e17e4', name: 'Test Scenario-CritK' };
const TRIAGE = { uuid: '15ebfa74-0fbf-48ae-a9f1-6517315c0072', name: 'Test Scenario-Triage' };
const CHILD = { uuid: 'c6f58bbd-cf47-4cc6-a47b-05e5c20c8d3a', name: 'Test Scenario-Child' };
const HANDOVER_ET = '4592c604-55b6-4bf0-b90b-edb176d3261b';
const MAIN = 'phone-390x844-light';
const LOOKS = ['phone-390x844-light', 'phone-360x800-dark'];
const ZOOM = 'phone-360x800-dark';

const note = (k: string, v: unknown) => console.log(`UT42 ${k} ${typeof v === 'string' ? v : JSON.stringify(v)}`);
const RESULTS = path.join(ARTIFACTS, 'ui-tester-t42.jsonl');
const record = (row: Record<string, unknown>) => {
  fs.mkdirSync(ARTIFACTS, { recursive: true });
  fs.appendFileSync(RESULTS, JSON.stringify({ at: new Date().toISOString(), ...row }) + '\n');
};

async function axe(page: Page, what: string, project: string) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  const bad = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  const ids = bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`);
  record({ kind: 'axe', what, project, serious: ids });
  if (ids.length) note(`axe-${what}`, ids);
  return bad.map((v) => v.id);
}
async function shot(page: Page, name: string) {
  const file = path.join(ARTIFACTS, 'screens', 'ut42', `${name}.png`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await page.screenshot({ path: file });
  return file;
}
async function settle(page: Page, ms = 900) {
  await page.locator('main').first().waitFor();
  await page.waitForLoadState('networkidle').catch(() => undefined);
  await page.waitForTimeout(ms);
}
async function doubleText(page: Page) {
  await page.evaluate(() => {
    const els = [...document.querySelectorAll<HTMLElement>('body *')];
    const sizes = els.map((e) => parseFloat(getComputedStyle(e).fontSize));
    els.forEach((e, i) => e.style.setProperty('font-size', `${sizes[i] * 2}px`, 'important'));
  });
  await page.waitForTimeout(700);
}
const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
/** Visible interactive elements inside `sel` lower than 48 px (name + height). */
const small = (page: Page, sel: string) =>
  page.evaluate((s) => {
    const out: Array<string> = [];
    document.querySelectorAll<HTMLElement>(s).forEach((root) =>
      root.querySelectorAll<HTMLElement>('button, a[href], input[type=checkbox], label, [role=radio], textarea').forEach((e) => {
        const r = e.getBoundingClientRect();
        if (!r.width || !e.offsetParent) return;
        // a checkbox inside a 48 px label row is covered by the label's height
        if (e.tagName === 'INPUT' && e.closest('label') && e.closest('label')!.getBoundingClientRect().height >= 47.5) return;
        if (e.tagName === 'LABEL' && !e.querySelector('input')) return;
        if (r.height < 47.5) out.push(`${e.tagName} "${(e.getAttribute('aria-label') ?? e.textContent ?? '').trim().slice(0, 40)}" h=${Math.round(r.height)}`);
      }),
    );
    return out;
  }, sel);

type Sent = { method: string; url: string; body: unknown };
/** Answers every REST/FHIR write in the browser (fake 200 when `fake` matches, else 500) and records it; nothing is sent. */
async function holdWrites(page: Page, fake?: RegExp): Promise<Array<Sent>> {
  const sent: Array<Sent> = [];
  await page.route(/\/ws\/(rest|fhir2)\//, async (route) => {
    const r = route.request();
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(r.method()) || /\/session(\?|$)|\/appointments\/search|\/conceptreferences/.test(r.url())) return route.fallback();
    let body: unknown = r.postData();
    try {
      body = JSON.parse(r.postData() ?? '');
    } catch {
      /* text */
    }
    sent.push({ method: r.method(), url: r.url().replace(/^.*\/ws\//, '/ws/'), body });
    if (fake && fake.test(r.url())) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ uuid: `fake-${sent.length}`, display: 'fake' }) });
    }
    return route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":{"message":"e2e: not sent"}}' });
  });
  return sent;
}
/** Counts window.print() in the page and in print iframes (srcdoc frames are same-origin). */
async function countPrints(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { print: () => void; top: { __prints?: number } };
    w.print = () => {
      try {
        w.top.__prints = (w.top.__prints ?? 0) + 1;
      } catch {
        /* cross-origin */
      }
    };
  });
}
const prints = (page: Page) => page.evaluate(() => (window as unknown as { __prints?: number }).__prints ?? 0);
async function getJson<T = any>(api: APIRequestContext, url: string): Promise<T> {
  const r = await api.get(url);
  expect(r.ok(), `GET ${url} -> ${r.status()}`).toBeTruthy();
  return r.json();
}
const go = async (page: Page, p: string) => {
  await page.goto(`spa/agenticmrs${p}`);
  await settle(page);
};
async function openWardPatient(page: Page, who: string) {
  await go(page, `/ward/${WARD1.uuid}`);
  const row = page.getByRole('button', { name: new RegExp(`^Open ${who}(\\.|$)`) });
  await expect(row).toBeVisible({ timeout: 20_000 });
  await row.click();
  const dlg = page.getByRole('dialog', { name: new RegExp(who) });
  await expect(dlg).toBeVisible();
  return dlg;
}

// =================================================================================================================
test.describe('ui-tester TASK-0042 Lane A (ward / inpatient / discharge / assistant) @uitester @t42', () => {
  test.use({ persona: 'physician' });

  test('#8 ward rows: vitals words + Needs vitals chip; #4 ward-round sheet: safety line + 4 actions (48 px); Hand-over opens the SBAR form', async ({ page }, info) => {
    test.skip(info.project.name !== MAIN, 'functional: one project');
    const sent = await holdWrites(page);
    await go(page, '/ward');
    await expect(page.getByRole('button', { name: /Open Ward 1/ })).toBeVisible();
    await page.getByRole('button', { name: /Open Ward 1/ }).click();
    await settle(page);
    await expect(page.getByRole('radio', { name: /^Needs vitals/ }).or(page.getByRole('button', { name: /^Needs vitals/ })).first()).toBeVisible();
    const rowFacts = await page.getByTestId('ward-row-vitals').allInnerTexts();
    note('row-vitals', rowFacts);
    expect(rowFacts.length, 'every ward row carries a vitals line').toBeGreaterThan(0);
    for (const f of rowFacts) expect(f).toMatch(/^(No vitals since yesterday|Vitals due · last \d+ h ago|Vitals \d\d:\d\d · \d+ h ago)$/);
    const wardRow = page.getByRole('button', { name: new RegExp(`^Open ${WARD.name}\\.`) });
    await expect(wardRow, 'spoken label carries the facts').toBeVisible();
    await shot(page, '01-ward-rows-390-light');
    await wardRow.click();
    const dlg = page.getByRole('dialog', { name: new RegExp(WARD.name) });
    await expect(dlg).toBeVisible();
    const facts = dlg.getByTestId('ward-round-facts');
    await expect(facts).toBeVisible();
    await expect(facts).toContainText(/Allergies|No known allergies|Allergies not recorded/);
    await expect(facts).toContainText(/Vitals .* h ago|No vitals recorded/);
    note('round-facts', await facts.innerText());
    await expect(dlg.getByText(/^Day \d+$/)).toBeVisible();
    const group = dlg.getByRole('group', { name: 'Ward round' });
    for (const n of ['Vitals', 'Note', 'Hand-over', 'Open chart']) await expect(group.getByRole('button', { name: n, exact: true })).toBeVisible();
    expect(await small(page, '[role=dialog] [role=group][aria-label="Ward round"]'), 'ward-round actions >= 48 px').toEqual([]);
    await shot(page, '02-ward-round-sheet-390-light');
    await group.getByRole('button', { name: 'Hand-over', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/patient/${WARD.uuid}/notes/new\\?kind=handover`));
    await expect(page.getByRole('radio', { name: 'Hand-over' })).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByLabel('Situation')).toBeVisible();
    await shot(page, '03-handover-from-ward-390-light');
    expect(sent, 'reading the ward writes nothing').toEqual([]);
  });

  test('#1 discharge: checklist (4 rows, never blocks) -> Discharge summary sheet prints once; Confirm (faked) -> Discharge summary + Finish visit', async ({ page }, info) => {
    test.skip(info.project.name !== MAIN, 'functional: one project');
    await countPrints(page);
    const sent = await holdWrites(page, /./);
    const dlg = await openWardPatient(page, WARD.name);
    await dlg.getByRole('button', { name: 'Discharge', exact: true }).click();
    const list = dlg.getByTestId('discharge-checklist');
    await expect(list).toBeVisible();
    for (const k of ['summary', 'pending', 'critical', 'meds']) await expect(list.getByTestId(`discharge-check-${k}`)).toBeVisible();
    await expect(list).toContainText('These are reminders. You can discharge');
    await page.waitForTimeout(2500);
    note('checklist', (await list.innerText()).replace(/\s+/g, ' '));
    expect(await small(page, '[data-testid=discharge-checklist]'), 'checklist actions >= 48 px').toEqual([]);
    await expect(dlg.getByRole('button', { name: 'Confirm discharge' })).toBeEnabled();
    await shot(page, '04-discharge-checklist-390-light');
    // the summary from the checklist
    await list.getByTestId('discharge-summary-open').click();
    const sum = page.getByRole('dialog', { name: /Discharge summary/ });
    await expect(sum).toBeVisible();
    await expect(sum.getByTestId('discharge-course')).toBeVisible();
    await expect(sum.getByText('Medicines to take at home')).toBeVisible();
    await expect(sum.getByText(/You stayed with us from/)).toBeVisible();
    await expect(sum.getByTestId('discharge-save'), 'Save to chart disabled while nothing typed').toBeDisabled();
    const printBtn = sum.getByRole('button', { name: 'Print or save PDF' });
    await expect(printBtn).toBeEnabled({ timeout: 20_000 });
    await shot(page, '05-discharge-summary-390-light');
    await printBtn.click();
    await page.waitForTimeout(2500);
    const n = await prints(page);
    note('prints', n);
    expect(n, 'one tap = one print').toBe(1);
    expect(sent, 'opening + printing the summary writes nothing').toEqual([]);
    // after print the focus sits in the print iframe, so Escape does not reach the sheet: use its close button
    await sum.getByRole('button', { name: /^Close/ }).first().click();
    await expect(sum).toBeHidden();
    // Confirm discharge (writes faked) -> done state, no dead end
    await dlg.getByRole('button', { name: 'Confirm discharge' }).click();
    const done = page.getByRole('dialog', { name: new RegExp(`${WARD.name} discharged`) });
    await expect(done).toBeVisible({ timeout: 15_000 });
    await expect(done.getByText('The visit is still open. Finish it when the patient leaves.')).toBeVisible();
    await expect(done.getByTestId('discharged-summary')).toBeVisible();
    await expect(done.getByTestId('discharged-finish-visit')).toBeVisible();
    note('discharge-writes', sent.map((s) => `${s.method} ${s.url}`));
    const dischargeWrites = sent.length;
    expect(dischargeWrites, 'Confirm discharge wrote (faked)').toBeGreaterThan(0);
    await shot(page, '06-discharged-next-steps-390-light');
    await done.getByTestId('discharged-finish-visit').click();
    await expect(done.getByText('The visit is finished.')).toBeVisible();
    const end = sent.slice(dischargeWrites);
    note('finish-writes', end.map((s) => `${s.method} ${s.url} ${JSON.stringify(s.body).slice(0, 120)}`));
    expect(end.length, 'Finish visit = one write').toBe(1);
    expect(end[0].url).toMatch(/\/ws\/rest\/v1\/visit\//);
    record({ kind: 'discharge', prints: n, writesFaked: sent.length });
  });

  test('#3 inpatient header line (48 px) -> ward sheet of that patient; outpatient has none; #15 summary GETs at fold', async ({ page }, info) => {
    test.skip(info.project.name !== MAIN, 'functional: one project');
    const sent = await holdWrites(page);
    const gets: Array<string> = [];
    page.on('request', (r) => r.method() === 'GET' && /\/ws\/(rest|fhir2)\//.test(r.url()) && gets.push(r.url().replace(/^.*\/ws\//, '')));
    await go(page, `/patient/${WARD.uuid}/summary`);
    const head = page.getByTestId('header-inpatient').getByRole('button');
    await expect(head).toBeVisible({ timeout: 20_000 });
    const label = (await head.getAttribute('aria-label')) ?? '';
    note('header-aria', label);
    expect(label).toMatch(/^Inpatient: Ward 1 · Bed W1-01 · day \d+ \(since \d+ \w+\)\. Open the ward\.$/);
    expect((await head.boundingBox())!.height).toBeGreaterThanOrEqual(47.5);
    await shot(page, '07-inpatient-header-390-light');
    note('summary-gets-fold', gets.length);
    note('summary-gets-encounter-limit50', gets.filter((g) => /encounter\?.*limit=50/.test(g)).length);
    record({ kind: 'summary-gets', patient: 'Ward', fold: gets.length, list: gets });
    await head.click();
    await expect(page).toHaveURL(new RegExp(`/ward/${WARD1.uuid}\\?patient=${WARD.uuid}`));
    await expect(page.getByRole('dialog', { name: new RegExp(WARD.name) })).toBeVisible();
    await go(page, `/patient/${DMHTN.uuid}/summary`);
    await expect(page.getByText(/^(Problems|Allergies)/).first()).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(1500);
    await expect(page.getByTestId('header-inpatient')).toHaveCount(0);
    expect(sent).toEqual([]);
  });

  test('#7 admit sheet: patient menu line; ward required; Request admission posts uuids (faked, never "CIEL:")', async ({ app, page }, info) => {
    test.skip(info.project.name !== MAIN, 'functional: one project');
    const sent = await holdWrites(page, /./);
    await go(page, `/patient/${WADMIT.uuid}/summary`);
    const menu = await app.openMenu();
    const line = menu.getByRole('link', { name: /Admit to ward/ }).or(menu.getByRole('button', { name: /Admit to ward/ })).first();
    await expect(line).toBeVisible();
    await line.click();
    await expect(page).toHaveURL(/summary\?open=admit/);
    const sheet = page.getByRole('dialog', { name: /Admit to ward/ });
    await expect(sheet).toBeVisible();
    await page.waitForTimeout(1500);
    note('admit-sheet', (await sheet.innerText()).replace(/\s+/g, ' ').slice(0, 400));
    await shot(page, '08-admit-sheet-390-light');
    const req = sheet.getByRole('button', { name: 'Request admission' }).or(page.getByRole('button', { name: 'Request admission' })).first();
    await expect(req).toBeVisible();
    expect(await small(page, '[role=dialog]'), 'admit sheet controls >= 48 px').toEqual([]);
    await req.click();
    await expect(page.getByText('Choose a ward.')).toBeVisible();
    expect(sent, 'no ward picked: nothing sent').toEqual([]);
    await sheet.getByRole('radio', { name: WARD1.name, exact: true }).click();
    await req.click();
    await page.waitForTimeout(2000);
    note('admit-writes', sent.map((s) => `${s.method} ${s.url} ${JSON.stringify(s.body).slice(0, 600)}`));
    expect(sent.length, 'one tap = one request').toBe(1);
    expect(JSON.stringify(sent[0].body), 'disposition answers are uuids').not.toMatch(/CIEL:/);
  });

  test('#16 assistant: inpatient chips; open_screen discharge-summary / handover open the sheet only after a tap; 0 writes', async ({ page }, info) => {
    test.skip(info.project.name !== MAIN, 'functional: one project');
    const sent = await holdWrites(page);
    let target = 'discharge-summary';
    await page.route('**/agenticmrs-ai/**', async (r) => {
      const u = r.request().url();
      if (/\/v1\/status$/.test(u)) return r.fulfill({ json: { mode: 'local', provider: null, model: null, features: { assistant: true } } });
      if (/\/v1\/assist$/.test(u)) {
        return r.fulfill({
          json: { contractVersion: 2, source: 'llm', reply: 'Here it is.', actions: [{ id: 'x1', tool: 'open_screen', args: { screen: target, patientUuid: WARD.uuid }, confirm: 'auto' }] },
        });
      }
      return r.fulfill({ json: {} });
    });
    await go(page, `/patient/${WARD.uuid}/summary`);
    await expect(page.getByTestId('header-inpatient')).toBeVisible({ timeout: 20_000 });
    await page.getByRole('navigation', { name: 'Patient navigation' }).getByRole('button', { name: 'Assistant' }).click();
    await expect(page.getByLabel('Ask the assistant')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Discharge summary', exact: true }), 'inpatient chip').toBeVisible();
    await expect(page.getByRole('button', { name: 'Hand-over', exact: true }), 'inpatient chip').toBeVisible();
    await shot(page, '09-assistant-inpatient-chips-390-light');
    for (const [tgt, card, url, check] of [
      ['discharge-summary', 'Open the discharge summary (review, save, print)', /summary\?open=discharge-summary/, () => page.getByRole('dialog', { name: /Discharge summary/ })],
      ['handover', 'Open the hand-over (SBAR) form', /notes\/new\?kind=handover/, () => page.getByRole('radio', { name: 'Hand-over' })],
    ] as const) {
      target = tgt;
      if (!(await page.getByLabel('Ask the assistant').isVisible().catch(() => false))) {
        await page.getByRole('navigation', { name: 'Patient navigation' }).getByRole('button', { name: 'Assistant' }).click();
      }
      const before = page.url();
      await page.getByLabel('Ask the assistant').fill(`synthetic ${tgt}`);
      await page.getByRole('button', { name: 'Send', exact: true }).click();
      const g = page.getByRole('group', { name: card });
      await expect(g).toBeVisible({ timeout: 20_000 });
      await page.waitForTimeout(800);
      expect(page.url(), 'nothing opens before the tap').toBe(before);
      await g.getByRole('button').first().click();
      await expect(page).toHaveURL(url);
      await expect(check()).toBeVisible();
      await shot(page, `10-assistant-${tgt}-390-light`);
      if (tgt === 'discharge-summary') {
        await check().getByRole('button', { name: /^Close/ }).first().click();
        await expect(check()).toBeHidden();
      }
    }
    expect(sent, 'assistant walk: 0 writes').toEqual([]);
  });
});

// =================================================================================================================
test.describe('ui-tester TASK-0042 Lane B (lab tech, orders, critical tile, hand-over, records) @uitester @t42', () => {
  test.describe('lab tech', () => {
    test.use({ persona: 'labtech' });

    test('#14 lands on Laboratory; #6 To do -> Enter results -> Save = 3 taps; #2 critical step names the ordering doctor (writes faked)', async ({ app, page, api }, info) => {
      test.skip(info.project.name !== MAIN, 'functional: one project');
      const orders = (await getJson(api, `${REST}/order?patient=${WTRANSFER.uuid}&orderTypes=52a447d3-a64a-11e3-9aeb-50e549534c5e&v=custom:(uuid,display,fulfillerStatus,orderer:(person:(display)),dateStopped,action)`)).results as Array<any>;
      const k = orders.find((o) => /potassium/i.test(o.display) && !o.dateStopped && !o.fulfillerStatus);
      note('wtransfer-orders', orders.map((o) => `${o.display} ${o.fulfillerStatus} ${o.orderer?.person?.display}`));
      test.skip(!k, 'no ORDERED potassium on Test Scenario-WardTransfer: run make seed-scenarios');
      const orderer = k.orderer.person.display as string;
      const sent = await holdWrites(page, /\/encounter|fulfillerdetails|\/obs(\?|$)/);
      await app.goto('/today');
      await settle(page);
      await expect(page, 'lab tech lands on Laboratory').toHaveURL(/\/lab/);
      await expect(page.getByRole('heading', { name: 'Laboratory' }).first()).toBeVisible();
      const row = page.getByRole('button', { name: `Open Serum potassium for ${WTRANSFER.name}` }).first();
      await expect(row).toBeVisible({ timeout: 20_000 });
      await expect(row).toContainText(/ · [FM] \d+/);
      app.resetTaps();
      await app.tap(row);
      const req = page.getByRole('dialog').last();
      await expect(req.getByRole('button', { name: 'Start test' })).toBeVisible();
      // BUG-0058 (fixed 2026-12-16): Decline (moved into the sheet body by #6) was a 36 px "sm" button
      const decline = req.getByRole('button', { name: 'Decline', exact: true });
      await expect(decline).toBeVisible();
      const dh = (await decline.boundingBox())!.height;
      note('decline-height', dh);
      record({ kind: 'bug0058', declineHeight: dh });
      expect(dh, 'Decline >= 48 px (BUG-0058)').toBeGreaterThanOrEqual(47.5);
      expect(await small(page, '[role=dialog]'), 'request sheet >= 48 px (BUG-0058)').toEqual([]);
      await shot(page, '11-lab-request-todo-390-light');
      await app.tap(page.getByRole('button', { name: 'Enter results', exact: true }));
      const input = page.locator('[role=dialog] input[inputmode=decimal]').first();
      await expect(input).toBeVisible();
      await input.fill('6.9');
      await page.waitForTimeout(600);
      await app.tap(page.getByRole('button', { name: 'Save results', exact: true }));
      const crit = page.getByRole('dialog', { name: /Critical result/ });
      await expect(crit).toBeVisible({ timeout: 15_000 });
      expect(app.taps, 'row + Enter results + Save').toBe(3);
      await expect(crit).toContainText(`Ordered by ${orderer}`);
      await expect(crit.getByLabel('Who you told')).toHaveValue(orderer);
      await expect(crit).toContainText(/critically high/);
      expect(await small(page, '[role=dialog]'), 'critical step >= 48 px').toEqual([]);
      expect.soft(await axe(page, 'lab-critical-step', info.project.name)).toEqual([]);
      await shot(page, '12-lab-critical-step-390-light');
      await crit.getByRole('checkbox', { name: 'They read the value back to me' }).check();
      await crit.getByRole('button', { name: 'I told them', exact: true }).click();
      await page.waitForTimeout(1500);
      note('lab-writes', sent.map((s) => `${s.method} ${s.url} ${JSON.stringify(s.body).slice(0, 300)}`));
      // TASK-0046 (deployed 2026-12-16): "who was told" is one obs group (POST /obs, groupMembers: person, method,
      // read-back true), no longer a fulfillerComment line
      const told = sent.filter((s) => s.method === 'POST' && /\/ws\/rest\/v1\/obs(\?|$)/.test(s.url) && Array.isArray((s.body as { groupMembers?: unknown })?.groupMembers));
      expect(told.length, 'one notified record').toBe(1);
      const members = (told[0].body as { groupMembers: Array<{ value: unknown }> }).groupMembers;
      expect(members.some((m) => m.value === orderer), 'person told = ordering doctor').toBe(true);
      expect(members.some((m) => m.value === true), 'read back = true').toBe(true);
      expect(sent.filter((s) => /fulfillerdetails/.test(s.url) && /Critical value told to/.test(JSON.stringify(s.body))), 'no fulfillerComment record any more').toEqual([]);
      record({ kind: 'lab', taps: 3, faked: sent.length });
    });
  });

  test.describe('physician', () => {
    test.use({ persona: 'physician' });

    test('#9 Diabetes review: tick rows incl. urine ACR, untick = Add 4; no "not orderable" line (write-free)', async ({ page }, info) => {
      test.skip(info.project.name !== MAIN, 'functional: one project');
      const sent = await holdWrites(page);
      await go(page, `/patient/${DMHTN.uuid}/orders/new`);
      const startVisit = page.getByRole('dialog', { name: 'Start a visit to place an order?' });
      if (await startVisit.isVisible().catch(() => false)) await startVisit.getByRole('button', { name: 'Cancel' }).click();
      await page.getByRole('radio', { name: 'Sets' }).click();
      await page.getByRole('radio', { name: /Diabetes review/ }).click();
      const boxes = page.getByRole('checkbox');
      await expect(boxes.first()).toBeVisible();
      const names = await page.locator('label:has(input[type=checkbox])').allInnerTexts();
      note('set-rows', names.map((n) => n.replace(/\s+/g, ' ')));
      expect(names.length).toBe(5);
      const acr = page.getByRole('checkbox', { name: /urine|albumin/i });
      await expect(acr).toBeVisible();
      await expect(acr).toBeChecked();
      await expect(page.getByText('Not orderable here yet')).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Add 5 to basket' })).toBeVisible();
      expect(await small(page, 'fieldset'), 'set rows >= 48 px').toEqual([]);
      await shot(page, '13-diabetes-review-set-390-light');
      await acr.uncheck();
      await page.getByRole('button', { name: 'Add 4 to basket' }).click();
      await expect(page.getByRole('heading', { name: 'Basket (4)' })).toBeVisible();
      expect(sent).toEqual([]);
    });

    test('#10 Today critical tile asks the server for category=laboratory', async ({ page }, info) => {
      test.skip(info.project.name !== MAIN, 'functional: one project');
      const urls: Array<string> = [];
      page.on('request', (r) => /agenticmrs\/criticalresult/.test(r.url()) && urls.push(decodeURIComponent(r.url().replace(/^.*\/ws\//, ''))));
      const resp: Array<number> = [];
      page.on('response', (r) => /agenticmrs\/criticalresult/.test(r.url()) && resp.push(r.status()));
      await go(page, '/today');
      await page.waitForTimeout(2500);
      note('critical-urls', urls);
      note('critical-status', resp);
      expect(urls.length).toBeGreaterThan(0);
      const cross = urls.filter((u) => !/patient=/.test(u));
      expect(cross.length).toBeGreaterThan(0);
      for (const u of cross) expect(u).toMatch(/category=laboratory/);
      expect(resp.every((s) => s === 200), 'server accepts the parameter').toBe(true);
    });

    test('#11 notes/new?kind=handover opens SBAR; Save posts under the Hand-over (SBAR) encounter type (faked)', async ({ page }, info) => {
      test.skip(info.project.name !== MAIN, 'functional: one project');
      const sent = await holdWrites(page, /\/encounter/);
      await go(page, `/patient/${WARD.uuid}/notes/new?kind=handover`);
      await expect(page.getByRole('radio', { name: 'Hand-over' })).toHaveAttribute('aria-checked', 'true');
      for (const l of ['Situation', 'Background', 'Assessment', 'Recommendation']) await expect(page.getByLabel(l, { exact: true })).toBeVisible();
      await page.getByLabel('Situation', { exact: true }).fill('Synthetic test: stable, handing over at shift end');
      await page.getByRole('button', { name: 'Save note' }).first().click();
      await page.waitForTimeout(2500);
      note('handover-writes', sent.map((s) => `${s.method} ${s.url} ${JSON.stringify(s.body).slice(0, 400)}`));
      const enc = sent.filter((s) => s.method === 'POST' && /\/encounter/.test(s.url));
      expect(enc.length, 'one encounter POST').toBe(1);
      expect(JSON.stringify(enc[0].body)).toContain(HANDOVER_ET);
      // unknown kind falls back to the default composer
      await go(page, `/patient/${WARD.uuid}/notes/new?kind=nonsense`);
      await expect(page.getByRole('radio', { name: 'Hand-over' })).toHaveAttribute('aria-checked', 'false');
    });

    test('#12 Records Delete follows record.delete (config 0 hides Delete, Add stays)', async ({ page, api }, info) => {
      test.skip(info.project.name !== MAIN, 'functional: one project');
      let who: { uuid: string; name: string } | undefined;
      for (const p of [WARD, DMHTN, CRITK, TRIAGE, CHILD, WTRANSFER, WADMIT]) {
        const r = await api.get(`${REST}/attachment?patient=${p.uuid}&includeEncounterless=true`);
        if (r.ok() && ((await r.json()).results ?? []).length) {
          who = p;
          break;
        }
      }
      test.skip(!who, 'no scenario patient has an attachment (would need a write); record.delete covered by jest only');
      const sent = await holdWrites(page);
      await go(page, `/patient/${who!.uuid}/records`);
      const firstRecord = page.locator('main [role=list] button, main ul li button').first();
      await firstRecord.click();
      await expect(page.getByRole('button', { name: 'Delete record…' })).toBeVisible();
      let routed = 0;
      await page.route('**/agenticmrs-config.json*', async (route) => {
        routed += 1;
        const res = await route.fetch();
        const cfg = await res.json();
        const mod = cfg['@agenticmrs/esm-agenticmrs-ui'];
        note('served-buttons', (mod.buttons.personas ?? []).map((x: { id: string; roles: Array<string>; show: Record<string, number> }) => `${x.id} [${x.roles.join('|')}] add=${x.show['record.add']} delete=${x.show['record.delete']}`));
        // the served config has only an admin entry; the physician (Organizational: Doctor) falls to `default`, so add a
        // persona row for this role with record.delete 0 (record.add stays 1)
        mod.buttons.personas = [...(mod.buttons.personas ?? []), { id: 'ut42-doctor', roles: ['Organizational: Doctor'], show: { 'record.add': 1, 'record.delete': 0 } }];
        await route.fulfill({ response: res, json: cfg });
      });
      await go(page, `/patient/${who!.uuid}/records`);
      await page.locator('main [role=list] button, main ul li button').first().click();
      await page.waitForTimeout(800);
      const roles = await page.evaluate(async () => (await (await fetch('/openmrs/ws/rest/v1/session?v=custom:(user:(roles:(display)))')).json()).user.roles.map((r: { display: string }) => r.display));
      note('routed', routed);
      note('physician-roles', roles);
      await expect(page.getByRole('button', { name: 'Delete record…' })).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(page.getByRole('button', { name: /^(Add|Attach)/ }).first()).toBeVisible();
      expect(sent).toEqual([]);
    });
  });
});

// =================================================================================================================
// Looks: axe light + dark on every changed screen; 200 % at 360x800 dark.
test.describe('ui-tester TASK-0042 looks @uitester @t42', () => {
  test.describe('physician screens', () => {
    test.use({ persona: 'physician' });
    test('axe + 200 %: wards, ward, round sheet, discharge checklist, discharge summary, inpatient header, admit sheet, set, hand-over', async ({ page }, info) => {
      test.skip(!LOOKS.includes(info.project.name), 'looks: 390 light + 360 dark');
      const pj = info.project.name;
      const sent = await holdWrites(page);
      const bad: Record<string, Array<string>> = {};
      const check = async (what: string, zoom = true) => {
        bad[what] = await axe(page, what, pj);
        await shot(page, `z-${what}-${pj}`);
        if (pj === ZOOM && zoom) {
          await doubleText(page);
          const sw = await sideways(page);
          record({ kind: 'zoom200', what, project: pj, sideways: sw });
          if (sw) bad[`${what}@200`] = ['sideways-scroll'];
          await shot(page, `z-${what}-200-${pj}`);
        }
      };
      await go(page, '/ward');
      await check('wards');
      await go(page, `/ward/${WARD1.uuid}`);
      await check('ward');
      let dlg = await openWardPatient(page, WARD.name);
      await page.waitForTimeout(1500);
      await check('round-sheet');
      dlg = await openWardPatient(page, WARD.name);
      await dlg.getByRole('button', { name: 'Discharge', exact: true }).click();
      await page.waitForTimeout(2500);
      await check('discharge-checklist');
      dlg = await openWardPatient(page, WARD.name);
      await dlg.getByRole('button', { name: 'Discharge', exact: true }).click();
      await dlg.getByTestId('discharge-summary-open').click();
      await expect(page.getByRole('button', { name: 'Print or save PDF' })).toBeEnabled({ timeout: 20_000 });
      await check('discharge-summary');
      await go(page, `/patient/${WARD.uuid}/summary`);
      await expect(page.getByTestId('header-inpatient')).toBeVisible({ timeout: 20_000 });
      await check('inpatient-summary');
      await go(page, `/patient/${WADMIT.uuid}/summary?open=admit`);
      await expect(page.getByRole('dialog', { name: /Admit to ward/ })).toBeVisible();
      await page.waitForTimeout(1500);
      await check('admit-sheet');
      await go(page, `/patient/${DMHTN.uuid}/orders/new`);
      const sv = page.getByRole('dialog', { name: 'Start a visit to place an order?' });
      if (await sv.isVisible().catch(() => false)) await sv.getByRole('button', { name: 'Cancel' }).click();
      await page.getByRole('radio', { name: 'Sets' }).click();
      await page.getByRole('radio', { name: /Diabetes review/ }).click();
      await check('diabetes-set');
      await go(page, `/patient/${WARD.uuid}/notes/new?kind=handover`);
      await check('handover');
      note(`looks-${pj}`, bad);
      expect(sent).toEqual([]);
      for (const [k, v] of Object.entries(bad)) expect.soft(v, k).toEqual([]);
    });
  });

  test.describe('lab screens', () => {
    test.use({ persona: 'labtech' });
    test('axe + 200 %: Laboratory, request sheet, results entry', async ({ page }, info) => {
      test.skip(!LOOKS.includes(info.project.name), 'looks: 390 light + 360 dark');
      const pj = info.project.name;
      const sent = await holdWrites(page);
      const bad: Record<string, Array<string>> = {};
      const check = async (what: string) => {
        bad[what] = await axe(page, what, pj);
        await shot(page, `z-${what}-${pj}`);
        if (pj === ZOOM) {
          await doubleText(page);
          if (await sideways(page)) bad[`${what}@200`] = ['sideways-scroll'];
          await shot(page, `z-${what}-200-${pj}`);
        }
      };
      await go(page, '/lab');
      await check('lab');
      await go(page, '/lab');
      const row = page.getByRole('button', { name: `Open Serum potassium for ${WTRANSFER.name}` }).first();
      if (await row.isVisible({ timeout: 15_000 }).catch(() => false)) {
        await row.click();
        await page.waitForTimeout(800);
        await check('lab-request');
        await go(page, '/lab');
        await page.getByRole('button', { name: `Open Serum potassium for ${WTRANSFER.name}` }).first().click();
        await page.getByRole('button', { name: 'Enter results', exact: true }).click();
        await page.waitForTimeout(1200);
        await check('lab-results-entry');
      } else note('lab-row', 'potassium To do row not found');
      note(`looks-lab-${pj}`, bad);
      expect(sent).toEqual([]);
      for (const [k, v] of Object.entries(bad)) expect.soft(v, k).toEqual([]);
    });
  });
});

// =================================================================================================================
// Close-out (2026-12-15): dark mode at 390x844 + 200 % text on the six remaining screens. Per screen: axe serious /
// critical = 0 (dark, 100 %), every control in the screen's container >= 48 px, and at 200 % text: no sideways scroll,
// no text clipped by an overflow-hidden box or the viewport, no text boxes overlapping in the same layer.
const DARK390 = 'phone-390x844-dark';

/** Text clipped (by an overflow-hidden/clip ancestor, by its own box, or off the viewport) + overlapping text pairs, inside `sel`. */
const layoutProblems = (page: Page, sel: string) =>
  page.evaluate((s) => {
    const clipped: Array<string> = [];
    const overlaps: Array<string> = [];
    const roots = [...document.querySelectorAll<HTMLElement>(s)];
    const label = (e: Element) => `${e.tagName.toLowerCase()}${e.getAttribute('data-testid') ? `[${e.getAttribute('data-testid')}]` : ''} "${(e.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 40)}"`;
    const visuallyHidden = (e: HTMLElement) => {
      const cs = getComputedStyle(e);
      const r = e.getBoundingClientRect();
      return cs.visibility === 'hidden' || cs.opacity === '0' || (r.width <= 1 && r.height <= 1) || /rect\(0/.test(cs.clip) || cs.clipPath === 'inset(50%)';
    };
    const layer = (e: HTMLElement) => {
      for (let a: HTMLElement | null = e; a; a = a.parentElement) {
        const p = getComputedStyle(a).position;
        if (p === 'fixed' || p === 'sticky') return a;
      }
      return null;
    };
    type T = { el: HTMLElement; rects: Array<DOMRect>; layer: HTMLElement | null };
    const texts: Array<T> = [];
    for (const root of roots) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      const seen = new Set<HTMLElement>();
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (!n.textContent || !n.textContent.trim()) continue;
        const el = n.parentElement as HTMLElement;
        if (!el || seen.has(el) || !el.offsetParent && getComputedStyle(el).position !== 'fixed') continue;
        if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'OPTION'].includes(el.tagName)) continue;
        let hidden = false;
        for (let a: HTMLElement | null = el; a && a !== document.body; a = a.parentElement) if (visuallyHidden(a)) { hidden = true; break; }
        if (hidden) continue;
        seen.add(el);
        const range = document.createRange();
        range.selectNodeContents(n);
        const rects = [...range.getClientRects()].filter((r) => r.width > 2 && r.height > 2);
        if (!rects.length) continue;
        let sc: HTMLElement | null = el.parentElement;
        while (sc && sc !== document.documentElement && !['auto', 'scroll'].includes(getComputedStyle(sc).overflowY) && !['auto', 'scroll', 'hidden', 'clip'].includes(getComputedStyle(sc).overflowX)) sc = sc.parentElement;
        const box = sc && sc !== document.documentElement && sc !== document.body ? sc.getBoundingClientRect() : new DOMRect(-1e5, -1e5, 2e5, 2e5);
        const vis = rects
          .map((r) => DOMRect.fromRect({ x: Math.max(r.left, box.left), y: Math.max(r.top, box.top), width: Math.min(r.right, box.right) - Math.max(r.left, box.left), height: Math.min(r.bottom, box.bottom) - Math.max(r.top, box.top) }))
          .filter((r) => r.width > 2 && r.height > 2);
        if (vis.length) texts.push({ el, rects: vis, layer: layer(el) });
        // own box clips (ellipsis or hidden overflow)
        const cs = getComputedStyle(el);
        if ((cs.overflowX === 'hidden' || cs.overflowX === 'clip') && el.scrollWidth > el.clientWidth + 1) clipped.push(`${label(el)} own-x ${el.scrollWidth}>${el.clientWidth}`);
        else if ((cs.overflowY === 'hidden' || cs.overflowY === 'clip') && el.scrollHeight > el.clientHeight + 2 && cs.webkitLineClamp === 'none') clipped.push(`${label(el)} own-y ${el.scrollHeight}>${el.clientHeight}`);
        else if (cs.webkitLineClamp !== 'none' && el.scrollHeight > el.clientHeight + 2) clipped.push(`${label(el)} line-clamp`);
        // clipped by an ancestor
        for (const r of rects) {
          let anc: HTMLElement | null = el.parentElement;
          let hit = '';
          let xScroller = false;
          for (; anc && anc !== document.documentElement; anc = anc.parentElement) {
            const a = getComputedStyle(anc);
            const ar = anc.getBoundingClientRect();
            if (['auto', 'scroll'].includes(a.overflowX)) xScroller = true;
            if (['auto', 'scroll'].includes(a.overflowX) || ['auto', 'scroll'].includes(a.overflowY)) break;
            if ((a.overflowX === 'hidden' || a.overflowX === 'clip') && (r.right > ar.right + 2 || r.left < ar.left - 2)) { hit = `x by ${label(anc).slice(0, 30)}`; break; }
            if ((a.overflowY === 'hidden' || a.overflowY === 'clip') && (r.bottom > ar.bottom + 2 || r.top < ar.top - 2)) { hit = `y by ${label(anc).slice(0, 30)}`; break; }
          }
          if (hit) { clipped.push(`${label(el)} ${hit}`); break; }
          if (!xScroller && (r.right > window.innerWidth + 1 || r.left < -1)) { clipped.push(`${label(el)} off-viewport x=${Math.round(r.left)}..${Math.round(r.right)}`); break; }
        }
      }
    }
    // overlapping text from different elements in the same layer (sticky/fixed bars over scrolled content are layering, not a bug)
    for (let i = 0; i < texts.length; i++) {
      for (let j = i + 1; j < texts.length; j++) {
        const A = texts[i];
        const B = texts[j];
        if (A.layer !== B.layer || A.el.contains(B.el) || B.el.contains(A.el)) continue;
        let found = false;
        for (const a of A.rects) {
          for (const b of B.rects) {
            const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
            const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
            if (w > 3 && h > 3) { A.el.setAttribute('data-ut42-overlap', '1'); overlaps.push(`${label(A.el)} x ${label(B.el)} (${Math.round(w)}x${Math.round(h)})`); found = true; break; }
          }
          if (found) break;
        }
      }
    }
    return { clipped: [...new Set(clipped)], overlaps: [...new Set(overlaps)] };
  }, sel);

/** Controls whose hit area (box + absolute ::after/::before, ADR 0008) is under 48 px high, inside `sel`. */
const hitSmall = (page: Page, sel: string) =>
  page.evaluate((s) => {
    const out: Array<string> = [];
    const px = (v: string) => (v.endsWith('px') ? parseFloat(v) : 0);
    document.querySelectorAll<HTMLElement>(s).forEach((root) =>
      root.querySelectorAll<HTMLElement>('button, a[href], input[type=checkbox], input[type=radio], [role=radio], [role=tab], textarea').forEach((e) => {
        if (!e.offsetParent || e.closest('[aria-hidden="true"], [inert]')) return;
        const host = (e.tagName === 'INPUT' && e.closest('label')) || e;
        const r = host.getBoundingClientRect();
        if (!r.width) return;
        let h = r.height;
        for (const pseudo of ['::after', '::before']) {
          const ps = getComputedStyle(host, pseudo);
          if (ps.content !== 'none' && ps.position === 'absolute') h = Math.max(h, r.height - px(ps.top) - px(ps.bottom));
        }
        if (h < 47.5) out.push(`${e.tagName} "${(e.getAttribute('aria-label') ?? e.textContent ?? '').trim().slice(0, 40)}" hit=${Math.round(h)} box=${Math.round(r.height)}`);
      }),
    );
    return [...new Set(out)];
  }, sel);

test.describe('ui-tester TASK-0042 close-out: dark 390x844 + 200 % @uitester @t42 @t42-dark', () => {
  type Row = { axe: Array<string>; small: Array<string>; visual36: Array<string>; sideways200: boolean; clipped200: Array<string>; overlaps200: Array<string>; shots: Array<string> };
  const runCheck = async (page: Page, what: string, sel: string, out: Record<string, Row>) => {
    const pj = DARK390;
    const row: Row = { axe: await axe(page, `dark390-${what}`, pj), small: await hitSmall(page, sel), visual36: await small(page, sel), sideways200: false, clipped200: [], overlaps200: [], shots: [] };
    row.shots.push(await shot(page, `d-${what}-${pj}`));
    await doubleText(page);
    row.sideways200 = await sideways(page);
    const lp = await layoutProblems(page, sel);
    row.clipped200 = lp.clipped;
    row.overlaps200 = lp.overlaps;
    row.shots.push(await shot(page, `d-${what}-200-${pj}`));
    if (lp.overlaps.length) {
      await page.locator('[data-ut42-overlap]').first().scrollIntoViewIfNeeded();
      await page.waitForTimeout(300);
      row.shots.push(await shot(page, `d-${what}-200-overlap-${pj}`));
    }
    // the bottom of a long sheet at 200 %: scroll the scrollable container to its end and look again
    await page.evaluate((s) => {
      document.querySelectorAll<HTMLElement>(`${s}, ${s} *`).forEach((e) => {
        const o = getComputedStyle(e).overflowY;
        if ((o === 'auto' || o === 'scroll') && e.scrollHeight > e.clientHeight) e.scrollTop = e.scrollHeight;
      });
      window.scrollTo(0, document.documentElement.scrollHeight);
    }, sel);
    await page.waitForTimeout(400);
    const lp2 = await layoutProblems(page, sel);
    row.clipped200 = [...new Set([...row.clipped200, ...lp2.clipped])];
    row.overlaps200 = [...new Set([...row.overlaps200, ...lp2.overlaps])];
    row.shots.push(await shot(page, `d-${what}-200-end-${pj}`));
    out[what] = row;
    record({ kind: 'dark390-200', what, project: pj, ...row });
    note(`dark390-${what}`, row);
  };
  const verdict = (out: Record<string, Row>) => {
    for (const [k, r] of Object.entries(out)) {
      expect.soft(r.axe, `${k}: axe serious/critical`).toEqual([]);
      expect.soft(r.small, `${k}: targets >= 48 px`).toEqual([]);
      expect.soft(r.sideways200, `${k}: 200 % sideways scroll`).toBe(false);
      expect.soft(r.clipped200, `${k}: 200 % clipped text`).toEqual([]);
      expect.soft(r.overlaps200, `${k}: 200 % overlapping text (BUG-0063 on the summary vitals tiles)`).toEqual([]);
    }
  };

  test.describe('physician', () => {
    test.use({ persona: 'physician' });
    test('dark 390 + 200 %: discharge summary, inpatient summary, admit sheet, order set, hand-over', async ({ page }, info) => {
      test.skip(info.project.name !== DARK390, 'close-out: 390x844 dark only');
      const sent = await holdWrites(page);
      const out: Record<string, Row> = {};
      // discharge summary (from the ward discharge checklist)
      let dlg = await openWardPatient(page, WARD.name);
      await dlg.getByRole('button', { name: 'Discharge', exact: true }).click();
      await dlg.getByTestId('discharge-summary-open').click();
      await expect(page.getByRole('button', { name: 'Print or save PDF' })).toBeEnabled({ timeout: 20_000 });
      await page.waitForTimeout(800);
      await runCheck(page, 'discharge-summary', '[role=dialog]', out);
      // inpatient summary (header line + summary)
      await go(page, `/patient/${WARD.uuid}/summary`);
      await expect(page.getByTestId('header-inpatient')).toBeVisible({ timeout: 20_000 });
      await page.waitForTimeout(1200);
      await runCheck(page, 'inpatient-summary', 'main', out);
      // admit sheet
      await go(page, `/patient/${WADMIT.uuid}/summary?open=admit`);
      await expect(page.getByRole('dialog', { name: /Admit to ward/ })).toBeVisible();
      await page.waitForTimeout(1500);
      await runCheck(page, 'admit-sheet', '[role=dialog]', out);
      // order set (Diabetes review)
      await go(page, `/patient/${DMHTN.uuid}/orders/new`);
      const sv = page.getByRole('dialog', { name: 'Start a visit to place an order?' });
      if (await sv.isVisible().catch(() => false)) await sv.getByRole('button', { name: 'Cancel' }).click();
      await page.getByRole('radio', { name: 'Sets' }).click();
      await page.getByRole('radio', { name: /Diabetes review/ }).click();
      await expect(page.getByRole('checkbox').first()).toBeVisible();
      await runCheck(page, 'order-set', 'main', out);
      // hand-over (SBAR)
      await go(page, `/patient/${WARD.uuid}/notes/new?kind=handover`);
      await expect(page.getByLabel('Situation', { exact: true })).toBeVisible();
      await runCheck(page, 'handover', 'main', out);
      expect(sent, 'looking writes nothing').toEqual([]);
      verdict(out);
    });
  });

  test.describe('lab tech', () => {
    test.use({ persona: 'labtech' });
    test('dark 390 + 200 %: Laboratory, request sheet, results entry, critical step (writes faked)', async ({ page }, info) => {
      test.skip(info.project.name !== DARK390, 'close-out: 390x844 dark only');
      const sent = await holdWrites(page, /\/encounter|fulfillerdetails|\/order/);
      const out: Record<string, Row> = {};
      await go(page, '/lab');
      await runCheck(page, 'lab', 'main', out);
      const rowName = `Open Serum potassium for ${WTRANSFER.name}`;
      await go(page, '/lab');
      await expect(page.getByRole('button', { name: rowName }).first()).toBeVisible({ timeout: 20_000 });
      await page.getByRole('button', { name: rowName }).first().click();
      await expect(page.getByRole('button', { name: 'Start test' })).toBeVisible();
      await page.waitForTimeout(800);
      await runCheck(page, 'lab-request', '[role=dialog]', out);
      await go(page, '/lab');
      await page.getByRole('button', { name: rowName }).first().click();
      await page.getByRole('button', { name: 'Enter results', exact: true }).click();
      const input = page.locator('[role=dialog] input[inputmode=decimal]').first();
      await expect(input).toBeVisible();
      await page.waitForTimeout(800);
      await runCheck(page, 'lab-results-entry', '[role=dialog]', out);
      await go(page, '/lab');
      await page.getByRole('button', { name: rowName }).first().click();
      await page.getByRole('button', { name: 'Enter results', exact: true }).click();
      await page.locator('[role=dialog] input[inputmode=decimal]').first().fill('6.9');
      await page.waitForTimeout(600);
      await page.getByRole('button', { name: 'Save results', exact: true }).click();
      await expect(page.getByRole('dialog', { name: /Critical result/ })).toBeVisible({ timeout: 15_000 });
      await page.waitForTimeout(600);
      await runCheck(page, 'lab-critical-step', '[role=dialog]', out);
      note('lab-dark-writes-faked', sent.map((s) => `${s.method} ${s.url}`));
      verdict(out);
    });
  });
});

// BUG-0063 re-verify (2026-12-16, bundle 01:21Z): Summary "Latest vitals" tiles at 200 % text on every project
// (360x800 + 390x844, light + dark). Read only.
test.describe('ui-tester BUG-0063 re-verify: vitals tiles at 200 % @uitester @t42 @bug0063', () => {
  test.use({ persona: 'physician' });
  test('Latest vitals tiles: no overlap, no clipping, no sideways at 200 %', async ({ page }, info) => {
    const pj = info.project.name;
    const sent = await holdWrites(page);
    await go(page, `/patient/${WARD.uuid}/summary`);
    const tiles = page.getByTestId('vitals-tiles');
    await expect(tiles).toBeVisible({ timeout: 30_000 });
    await tiles.scrollIntoViewIfNeeded();
    await page.waitForTimeout(800);
    const before = await layoutProblems(page, '[data-testid="vitals-tiles"]');
    await shot(page, `b63-vitals-${pj}`);
    await doubleText(page);
    await tiles.scrollIntoViewIfNeeded();
    await page.waitForTimeout(400);
    const lp = await layoutProblems(page, '[data-testid="vitals-tiles"]');
    const sw = await sideways(page);
    const cols = await tiles.evaluate((e) => getComputedStyle(e).gridTemplateColumns.split(' ').length);
    const file = await shot(page, `b63-vitals-200-${pj}`);
    note(`b63-${pj}`, { before, lp, sw, cols, file });
    record({ kind: 'bug0063', project: pj, before, ...lp, sideways: sw, cols });
    expect.soft(before.overlaps, '100 %: no overlap').toEqual([]);
    expect.soft(lp.overlaps, 'BUG-0063: 200 % no overlapping text').toEqual([]);
    expect.soft(lp.clipped, 'BUG-0063: 200 % no clipped text').toEqual([]);
    expect.soft(sw, '200 %: no sideways scroll').toBe(false);
    expect(sent).toEqual([]);
  });
});
