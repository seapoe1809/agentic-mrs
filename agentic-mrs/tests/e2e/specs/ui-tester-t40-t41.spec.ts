/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * ui-tester, independent review of TASK-0040 (cross-patient critical list, ack person name, lab catalog, pentavalent /
 * JE, assistant send / give vaccines) and TASK-0041 Lanes A + B (chart, fourth audit). Clinical jobs go to the server
 * for real as the persona who does the job, the stored rows are asserted, then everything is undone (admin REST in
 * `cleanup`). Writes run on ONE project (390x844 light); read-only checks (axe, 200 %) run on every project.
 * Assistant checks are tagged @live-ai (the gateway engine as set; never changed here) and write nothing.
 * Synthetic patients only: the seeded "Test Scenario-*" patients and Synthea patients (digits in the name).
 */
import { AxeBuilder, LOCATION, REST, SPA, expect, test, type APIRequestContext, type App, type Page } from '../fixtures';

const CRITK = { uuid: 'e508fa15-1060-4ba9-94cf-405d743e17e4', name: 'Test Scenario-CritK' };
const DMHTN = { uuid: 'cac64717-ad19-4485-a50d-519f95e886c2', name: 'Test Scenario-DMHTN' };
const CHILD = { uuid: 'c6f58bbd-cf47-4cc6-a47b-05e5c20c8d3a', name: 'Test Scenario-Child' };
const TRIAGE = { uuid: '15ebfa74-0fbf-48ae-a9f1-6517315c0072', name: 'Test Scenario-Triage' };
const AL = { uuid: '1292fc13-1c97-43d2-a116-0d06061c08ed', name: 'Antonio44 Angelita915 Lubowitz58' };
const TRIAGE_Q = 'd692a223-e140-11ee-bad2-0242ac120002';
const CONSULT_Q = '13b656d3-e141-11ee-bad2-0242ac120002';
const VITALS_ET = '67a71486-1a54-468f-ac3e-7091a9a79584';
const VITAL_CONCEPTS = ['5085', '5086', '5087', '5088', '5242', '5092', '5089', '5090', '1342'].map((c) => `${c}${'A'.repeat(36 - c.length)}`);
const WRITES = 'phone-390x844-light';
const note = (k: string, v: unknown) => console.log(`UT41 ${k} ${typeof v === 'string' ? v : JSON.stringify(v)}`);

function synthetic(p: { name: string }) {
  expect(p.name, 'synthetic patients only').toMatch(/\d|^Test Scenario-/);
}
async function axe(page: Page, what: string) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  const bad = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  const ids = bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 2).join(' | ')}`);
  if (ids.length) note(`axe-${what}`, ids);
  return bad.map((v) => v.id);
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
/** Elements (visible, inside `sel`) whose right edge runs past the viewport. */
const clipped = (page: Page, sel: string) =>
  page.evaluate((s) => {
    const root = document.querySelector(s);
    if (!root) return ['(no root)'];
    return [...root.querySelectorAll<HTMLElement>('*')]
      .filter((e) => e.offsetParent && e.getBoundingClientRect().width > 0 && e.getBoundingClientRect().right > window.innerWidth + 1)
      .filter((e) => !e.closest('[data-scroll-x], [role="radiogroup"][aria-orientation="horizontal"]'))
      .map((e) => `${e.tagName}.${(e.className || '').toString().slice(0, 30)} "${(e.textContent || '').trim().slice(0, 30)}" r=${Math.round(e.getBoundingClientRect().right)}`)
      .slice(0, 6);
  }, sel);
async function getJson<T = any>(api: APIRequestContext, url: string): Promise<T> {
  const r = await api.get(url);
  expect(r.ok(), `GET ${url} -> ${r.status()}`).toBeTruthy();
  return r.json();
}
async function purgeEncounter(api: APIRequestContext, uuid: string) {
  const e = await api.get(`${REST}/encounter/${uuid}?v=custom:(obs:(uuid,groupMembers:(uuid)))`);
  if (!e.ok()) return;
  for (const o of (await e.json()).obs ?? []) {
    for (const g of o.groupMembers ?? []) await api.delete(`${REST}/obs/${g.uuid}?purge=true`);
    await api.delete(`${REST}/obs/${o.uuid}?purge=true`);
  }
  const r = await api.delete(`${REST}/encounter/${uuid}?purge=true`);
  if (!r.ok()) await api.delete(`${REST}/encounter/${uuid}`);
}
const sinceMin = (iso: string) => (Date.now() - new Date(iso).getTime()) / 60_000;
const openEntries = async (api: APIRequestContext, patient: string) =>
  (await getJson(api, `${REST}/queue-entry?patient=${patient}&isEnded=false&v=custom:(uuid,queue:(uuid,display),priority:(display),status:(display),startedAt)`)).results as Array<any>;
/** Undo module transitions until `original` is the patient's one open entry again (Call in + Send = 2 undos). */
async function restoreQueue(api: APIRequestContext, patient: string, original: string) {
  for (let i = 0; i < 4; i++) {
    const open = await openEntries(api, patient);
    if (open.length === 1 && open[0].uuid === original) return;
    const newest = open.sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1))[0];
    if (!newest) break;
    const r = await api.delete(`${REST}/queue-entry/transition`, { data: { queueEntry: newest.uuid } });
    note('undo-transition', `${newest.uuid} -> ${r.status()}`);
    if (!r.ok()) break;
  }
}
/** Every REST/FHIR (and optionally assistant) write is answered here with 500 and recorded: nothing reaches the server. */
type Sent = { method: string; url: string; body: unknown };
async function captureWrites(page: Page, withAssist = false): Promise<Array<Sent>> {
  const sent: Array<Sent> = [];
  await page.route(withAssist ? /\/ws\/(rest|fhir2)\/|\/agenticmrs-ai\/v1\/assist/ : /\/ws\/(rest|fhir2)\//, async (route) => {
    const r = route.request();
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(r.method()) || /\/session(\?|$)|\/appointments\/search|\/conceptreferences/.test(r.url())) return route.fallback();
    let body: unknown = r.postData();
    try {
      body = JSON.parse(r.postData() ?? '');
    } catch {
      /* text */
    }
    sent.push({ method: r.method(), url: r.url(), body });
    return route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":{"message":"e2e: not sent"}}' });
  });
  return sent;
}
/** Critical results open at this location, one per patient + test, vital signs left out (= the Today tile count). */
async function openCriticalKeys(api: APIRequestContext) {
  const raw = await getJson(api, `${REST}/agenticmrs/criticalresult?unacknowledged=true&location=${LOCATION}&windowHours=72&limit=100&v=default`);
  const keys = new Set<string>();
  const patients = new Set<string>();
  for (const r of raw.results as Array<any>) {
    if (!VITAL_CONCEPTS.includes(r.obs.concept.uuid)) {
      keys.add(`${r.patient.uuid}|${r.obs.concept.uuid}`);
      patients.add(r.patient.uuid);
    }
  }
  return { n: keys.size, p: patients.size };
}
const tileName = (n: number, p: number) =>
  n === 0 ? /^No critical results waiting/ : new RegExp(`^${n} critical results? not acknowledged yet, for ${p} patients?\\.`);

// =================================================================================================================
// TASK-0040
// =================================================================================================================
test.describe('ui-tester TASK-0040 @uitester @t40', () => {
  test.use({ persona: 'physician' });

  test('#1/#2 Today tile across patients -> Tasks -> Results -> Acknowledge (real): person name shown, tile drops by 1; Undo restores', async ({ app, page, api, cleanup }, info) => {
    test.skip(info.project.name !== WRITES, 'writes: one project');
    synthetic(CRITK);
    const before = await openCriticalKeys(api);
    note('server-open', before);
    const crit = (await getJson(api, `${REST}/agenticmrs/criticalresult?patient=${CRITK.uuid}&windowHours=0&v=default`)).results;
    const k = crit.find((r: any) => /potassium/i.test(r.display));
    test.skip(!k, 'CritK has no open critical potassium (seed)');
    // cross-patient list: more than one patient, each row names its patient
    expect(before.p, 'tile covers several patients').toBeGreaterThan(1);
    await app.goto('/today');
    const tile = page.getByRole('button', { name: tileName(before.n, before.p) });
    await expect(tile).toBeVisible();
    await app.shot('ut41-today-tile');
    app.resetTaps();
    await app.tap(tile);
    await expect(page).toHaveURL(/\/tasks#critical$/);
    const list = page.locator('#amrs-critical');
    await expect(list.getByRole('listitem')).toHaveCount(before.n);
    const rowsText = await list.innerText();
    note('tasks-rows', rowsText.replace(/\s+/g, ' ').slice(0, 600));
    expect.soft(rowsText).not.toMatch(/Pulse|Temperature|Respiratory/); // vital signs are left out of this list
    expect.soft(await axe(page, 'tasks-critical')).toEqual([]);
    await app.tap(page.getByRole('button', { name: new RegExp(`^${CRITK.name}, .*potassium`, 'i') }).first());
    await expect(page).toHaveURL(new RegExp(`/patient/${CRITK.uuid}/results`));
    const ack = page.getByRole('button', { name: /^Acknowledge .*potassium/i }).first();
    await app.tap(ack);
    const sheet = page.getByRole('dialog', { name: 'Acknowledge this critical result?' });
    await expect(sheet).toBeVisible();
    await app.tap(sheet.getByRole('button', { name: 'Acknowledge', exact: true }));
    await expect(sheet).toBeHidden({ timeout: 20_000 });
    note('ack-taps', app.taps);
    expect(app.taps, 'tile -> row -> Acknowledge -> confirm').toBeLessThanOrEqual(4);
    await expect.poll(async () => (await getJson(api, `${REST}/agenticmrs/criticalresultack?obs=${k.uuid}`)).results.length).toBe(1);
    const acks = (await getJson(api, `${REST}/agenticmrs/criticalresultack?obs=${k.uuid}&v=default`)).results;
    const physician = page.context().request;
    cleanup.push(() => physician.delete(`${REST}/agenticmrs/criticalresultack/${acks[0].uuid}?reason=e2e%20cleanup`));
    note('ack', acks[0]);
    expect(acks[0].acknowledgedBy?.person?.display, 'rep carries the person name').toBe('Test Physician Persona');
    await expect(page.locator('main')).toContainText(/Acknowledged by Test Physician Persona/);
    await expect(page.locator('main')).not.toContainText('persona-physician');
    await app.shot('ut41-acked');
    // Undo from the toast voids it; the result is back
    await app.tap(page.getByRole('button', { name: /^Undo acknowledgement/ }).first());
    await expect.poll(async () => (await getJson(api, `${REST}/agenticmrs/criticalresultack?obs=${k.uuid}`)).results.length, { timeout: 15_000 }).toBe(0);
    await expect(page.getByRole('button', { name: /^Acknowledge .*potassium/i }).first()).toBeVisible({ timeout: 15_000 });
    // ack again (real), then the Today tile is one lower; undo via cleanup
    await app.tap(page.getByRole('button', { name: /^Acknowledge .*potassium/i }).first());
    await app.tap(page.getByRole('dialog', { name: 'Acknowledge this critical result?' }).getByRole('button', { name: 'Acknowledge', exact: true }));
    await expect.poll(async () => (await getJson(api, `${REST}/agenticmrs/criticalresultack?obs=${k.uuid}`)).results.length).toBe(1);
    const acks2 = (await getJson(api, `${REST}/agenticmrs/criticalresultack?obs=${k.uuid}`)).results;
    cleanup.push(() => physician.delete(`${REST}/agenticmrs/criticalresultack/${acks2[0].uuid}?reason=e2e%20cleanup`));
    await expect.poll(async () => (await openCriticalKeys(api)).n, { timeout: 15_000 }).toBe(before.n - 1);
    const after = await openCriticalKeys(api);
    note('server-after', after);
    await app.goto('/today');
    await expect(page.getByRole('button', { name: tileName(after.n, after.p) })).toBeVisible();
    expect(after.n).toBe(before.n - 1);
  });

  test('#3 lab catalog: unit duplicates hidden; Diabetes review = Draft set, urine ACR orderable since TASK-0042 (write-free)', async ({ app, page }, info) => {
    synthetic(CRITK);
    const sent = await captureWrites(page);
    await app.goto(`/patient/${CRITK.uuid}/orders/new`);
    const search = page.getByLabel('Search tests');
    for (const [q, want, never] of [
      ['creat', /^Serum creatinine/i, /mg\/dL|umol/i],
      ['glucose', /^Serum glucose/i, /mg\/dL|mmol\/L/i],
      ['hba1c', /^HbA1c/i, /%|percent/i],
    ] as const) {
      await search.fill(q);
      const m = page.getByRole('radiogroup', { name: 'Matching tests' });
      await expect(m.getByRole('radio').first()).toBeVisible();
      const rows = (await m.getByRole('radio').allInnerTexts()).map((r) => r.split('\n')[0].trim());
      note(`lab-${q}`, rows.slice(0, 8));
      expect.soft(rows[0], `${q}: first row`).toMatch(want);
      // the kept test is listed once under its short name; the hidden unit variant (e.g. "(mg/dL)") never as its own row
      expect.soft(rows.filter((r) => want.test(r) && never.test(r)), `${q}: no unit duplicates`).toEqual([]);
      const names = rows.map((r) => r.toLowerCase());
      expect.soft(names.length - new Set(names).size, `${q}: no duplicate names`).toBe(0);
    }
    await search.fill('');
    await app.tap(page.getByRole('radio', { name: 'Sets' }));
    await app.tap(page.getByRole('radio', { name: /Diabetes review.*Draft/ }));
    await expect(page.getByText('Calculated from Serum creatinine, no order')).toBeVisible();
    // TASK-0042 #9 / TASK-0043: urine ACR is orderable now (a ticked row), no "not orderable here yet" line
    await expect(page.getByText('Not orderable here yet')).toHaveCount(0);
    await expect(page.getByRole('checkbox', { name: /urine|albumin/i })).toBeChecked();
    expect.soft(await axe(page, 'diabetes-set')).toEqual([]);
    expect(await sideways(page)).toBe(false);
    await app.shot(`ut41-dm-set-${info.project.name}`);
    expect(sent.length).toBe(0);
  });

  test('#4 vaccines: Pentavalent + JE offered; schedule maps DTP doses to Pentavalent (write-free)', async ({ app, page, api }, info) => {
    synthetic(CHILD);
    const sent = await captureWrites(page);
    const set = await getJson(api, `${REST}/concept?references=CIEL:984&v=custom:(uuid,answers:(uuid,display))`);
    const answers = set.results[0].answers.map((a: any) => a.uuid);
    expect(answers).toContain('1686AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA');
    expect(answers).toContain('496c0c4c-d7fb-448e-b3d6-f7fca89cf4f7');
    await app.goto(`/patient/${CHILD.uuid}/immunizations`);
    await settle(page, 1200);
    const main = await page.locator('main').innerText();
    note('child-schedule', main.replace(/\s+/g, ' ').slice(0, 900));
    expect.soft(main).toMatch(/Pentavalent/);
    expect.soft(main).toMatch(/\bJE\b/);
    expect.soft(main).not.toContain('not set up on this server');
    // the child's 6 w + 10 w doses are stored as DTP (CIEL 781): they count towards the pentavalent series
    expect.soft(main).toMatch(/Pentavalent[^\n]*\n?[^\n]*2 of 3|Pentavalent-3/);
    expect.soft(await axe(page, 'immunizations')).toEqual([]);
    await app.tap(page.getByTestId('give-vaccines'));
    const sheet = page.getByRole('dialog', { name: 'Give vaccines' });
    await expect(sheet).toBeVisible();
    const txt = await sheet.innerText();
    expect.soft(txt).toMatch(/Pentavalent \(DTP-HepB-Hib\)/);
    expect.soft(txt).toMatch(/JE \(Japanese encephalitis\)/);
    expect.soft(txt).not.toMatch(/Pentavalent pneumovax|\bVitamin A\b.*vaccin/);
    await expect(sheet.getByRole('checkbox', { name: /^None$|^Other$/ })).toHaveCount(0);
    expect.soft(await axe(page, 'give-vaccines')).toEqual([]);
    await app.shot(`ut41-give-${info.project.name}`);
    expect(sent.length).toBe(0);
  });

  test('#5 assistant (phone side, gateway answer stubbed): send with priority "normal" never lowers the Urgent suggestion; add_immunization ticks only the named', async ({ app, page }, info) => {
    test.skip(info.project.name !== WRITES, 'one project');
    synthetic(TRIAGE);
    const sent = await captureWrites(page);
    // the real gateway answer, with the priority lowered to "normal" (what a model could return)
    await page.route(/\/agenticmrs-ai\/v1\/assist/, async (route) => {
      const res = await route.fetch();
      const body = await res.json();
      for (const a of body.actions ?? []) if (a.tool === 'queue_transition') a.args.priority = 'normal';
      note('stub-actions', body.actions);
      await route.fulfill({ response: res, json: body });
    });
    await app.goto(`/patient/${TRIAGE.uuid}/summary`);
    await expect(page.getByText(/Waiting · Outpatient Triage/)).toBeVisible();
    await app.openAssistant('patient');
    await app.ask('send her to the doctor');
    const open = page.getByRole('button', { name: 'Open Send to…' });
    test.skip(!(await open.isVisible({ timeout: 60_000 }).catch(() => false)), 'gateway did not propose send');
    await open.click();
    const sheet = page.getByRole('dialog', { name: 'Send to another queue' });
    await expect(sheet.getByRole('radio', { name: /Consultation/ })).toHaveAttribute('aria-checked', 'true');
    await expect(sheet.getByRole('radio', { name: 'Urgent', exact: true }), 'critical vitals keep Urgent; the assistant never lowers').toHaveAttribute('aria-checked', 'true');
    await sheet.getByRole('button', { name: 'Cancel' }).click();
    expect(sent.length).toBe(0);
  });

  test('BUG-0054 live assistant, every project: unqueued "send her to the doctor, urgent" -> Add to queue on Consultation + Urgent; 0 writes @live-ai', async ({ app, page }, info) => {
    test.skip(info.project.name === WRITES, 'covered by the full live test on this project');
    test.setTimeout(180_000);
    synthetic(CRITK);
    const sent = await captureWrites(page);
    await app.goto(`/patient/${CRITK.uuid}/summary`);
    await app.openAssistant('patient');
    await app.ask('send her to the doctor, urgent');
    const openAdd = page.getByRole('button', { name: 'Open Add to queue' });
    await expect(openAdd).toBeVisible({ timeout: 60_000 });
    await openAdd.click();
    const addSheet = page.getByRole('dialog', { name: /Add to queue/ });
    await expect(addSheet.getByRole('radio', { name: 'Outpatient Consultation' })).toHaveAttribute('aria-checked', 'true');
    await expect(addSheet.getByRole('radio', { name: 'Urgent', exact: true })).toHaveAttribute('aria-checked', 'true');
    expect.soft(await axe(page, 'add-to-queue-assist')).toEqual([]);
    await app.shot(`ut41-bug0054-${info.project.name}`);
    await addSheet.getByRole('button', { name: 'Cancel' }).click();
    expect(sent.length).toBe(0);
  });

  test('#5 live assistant: queued -> Send to… prefilled (Urgent); unqueued -> Add to queue; "give penta and BCG" -> only those ticked; nothing saved @live-ai', async ({ app, page }, info) => {
    test.skip(info.project.name !== WRITES, 'live gateway: one project');
    test.setTimeout(400_000);
    const sent = await captureWrites(page); // REST/FHIR writes answered here; the assistant call is real
    // queued patient
    await app.goto(`/patient/${TRIAGE.uuid}/summary`);
    await expect(page.getByText(/Waiting · Outpatient Triage/)).toBeVisible();
    await app.openAssistant('patient');
    await app.ask('send her to the doctor, urgent');
    const conv = page.getByRole('log', { name: 'Conversation' });
    note('reply-queued', (await conv.innerText()).replace(/\s+/g, ' ').slice(-400));
    const openSend = page.getByRole('button', { name: 'Open Send to…' });
    await expect(openSend).toBeVisible({ timeout: 60_000 });
    await app.shot('ut41-ai-send-card');
    await openSend.click();
    const sheet = page.getByRole('dialog', { name: 'Send to another queue' });
    await expect(sheet.getByRole('radio', { name: /Consultation/ })).toHaveAttribute('aria-checked', 'true');
    await expect(sheet.getByRole('radio', { name: 'Urgent', exact: true })).toHaveAttribute('aria-checked', 'true');
    await expect(sheet.getByTestId('send-to-assist')).toBeVisible();
    await app.shot('ut41-ai-send-sheet');
    await sheet.getByRole('button', { name: 'Cancel' }).click();
    expect(sent.length, 'Send to: nothing sent before the Send tap').toBe(0);

    // unqueued patient (CritK has a visit, no queue entry)
    await app.goto(`/patient/${CRITK.uuid}/summary`);
    await app.openAssistant('patient');
    await app.ask('send her to the doctor, urgent');
    note('reply-unqueued', (await conv.innerText()).replace(/\s+/g, ' ').slice(-400));
    const openAdd = page.getByRole('button', { name: 'Open Add to queue' });
    await expect(openAdd).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole('button', { name: 'Open Send to…' })).toHaveCount(0);
    await app.shot('ut41-ai-addq-card');
    await openAdd.click();
    const addSheet = page.getByRole('dialog', { name: /Add to queue/ });
    await expect(addSheet).toBeVisible();
    note('addq-sheet', (await addSheet.innerText()).replace(/\s+/g, ' ').slice(0, 400));
    const urgent = addSheet.getByRole('radio', { name: 'Urgent', exact: true });
    // BUG-0054: the card says "Add to Consultation (urgent)" but the sheet opens on its defaults
    // BUG-0054 fixed: the sheet opens on what the card says
    await expect(addSheet.getByRole('radio', { name: 'Outpatient Consultation' })).toHaveAttribute('aria-checked', 'true');
    await expect(urgent).toHaveAttribute('aria-checked', 'true');
    await app.shot('ut41-ai-addq-sheet');
    await addSheet.getByRole('button', { name: 'Cancel' }).click();
    expect(sent.length, 'Add to queue: nothing sent').toBe(0);

    // vaccines
    await app.goto(`/patient/${CHILD.uuid}/summary`);
    await app.openAssistant('patient');
    await app.ask('give penta and BCG');
    note('reply-vacc', (await conv.innerText()).replace(/\s+/g, ' ').slice(-400));
    const give = page.getByRole('button', { name: 'Open Give vaccines' });
    await expect(give).toBeVisible({ timeout: 90_000 });
    await give.click();
    await expect(page).toHaveURL(new RegExp(`/patient/${CHILD.uuid}/immunizations`));
    const g = page.getByRole('dialog', { name: 'Give vaccines' });
    await expect(g.getByTestId('give-assist')).toBeVisible({ timeout: 30_000 });
    const ticked = await g.locator('[role="checkbox"][aria-checked="true"]').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') || e.textContent?.trim()));
    note('ticked', ticked);
    expect(ticked.length, 'exactly the two named vaccines').toBe(2);
    expect(ticked.some((x) => /Pentavalent|DTP/i.test(x ?? ''))).toBe(true);
    expect(ticked.some((x) => /BCG|Calmette/i.test(x ?? ''))).toBe(true);
    await app.shot('ut41-ai-give-sheet');
    expect(sent.length, 'nothing saved').toBe(0);
  });
});

// =================================================================================================================
// TASK-0041 Lane A
// =================================================================================================================
test.describe('ui-tester TASK-0041 Lane A, nurse @uitester @t41', () => {
  test.use({ persona: 'nurse' });

  test('#1 Rx printed by the nurse: header = ordering doctor, nurse only in "Printed by"', async ({ app, page }, info) => {
    synthetic(DMHTN);
    await captureWrites(page);
    await page.addInitScript(() => {
      (window as any).__prints = 0;
      window.print = () => {
        (window as any).__prints += 1;
      };
    });
    await app.goto(`/patient/${DMHTN.uuid}/medicines`);
    await app.tap(page.getByRole('button', { name: /For the patient/ }).first());
    await expect(page.getByTestId('patient-instructions')).toBeVisible();
    await expect(page.getByTestId('rx-prescriber').first()).toContainText('Reg. No.', { timeout: 10_000 }); // provider record loads after the names
    const pres = await page.getByTestId('rx-prescriber').allInnerTexts();
    const printed = await page.getByTestId('rx-printed-by').innerText();
    note('rx-prescriber', pres);
    note('rx-printed-by', printed);
    expect(pres.join(' ')).toMatch(/Test Doctor-One/);
    expect(pres.join(' ')).toMatch(/Reg\. No\.: TEST-MED-000001/);
    expect(pres.join(' '), 'the printer never heads the prescription').not.toMatch(/Nurse/);
    expect(printed).toMatch(/Printed by Test Nurse Persona/);
    expect.soft(await axe(page, 'rx-nurse')).toEqual([]);
    await app.shot(`ut41-rx-nurse-${info.project.name}`);
  });

  test('#1 Print tapped at once: printed Rx still carries the prescriber reg. no. (write-free)', async ({ app, page }, info) => {
    test.skip(info.project.name !== WRITES, 'one project');
    synthetic(DMHTN);
    await captureWrites(page);
    await page.addInitScript(() => {
      window.print = () => undefined;
    });
    await app.goto(`/patient/${DMHTN.uuid}/medicines`);
    await app.tap(page.getByRole('button', { name: /For the patient/ }).first());
    await expect(page.getByTestId('patient-instructions')).toBeVisible();
    await page.getByRole('button', { name: 'Print or save PDF' }).click();
    await page.waitForTimeout(1500);
    const html = (await Promise.all(page.frames().map((f) => f.evaluate(() => document.body?.innerText ?? '').catch(() => '')))).find((x) => /Your medicines/.test(x) && /signature/i.test(x)) ?? '';
    note('rx-print-fast', html.replace(/\s+/g, ' ').slice(0, 400));
    expect(html).toMatch(/Test Doctor-One/);
    expect(html, 'reg. no. in the printed prescription').toMatch(/Reg\. No\.: TEST-MED-000001/);
  });

  test('#16 Hand-over (SBAR) note: four headings, saved as a visit note (real, then purged)', async ({ app, page, api, cleanup }, info) => {
    test.skip(info.project.name !== WRITES, 'writes: one project');
    synthetic(CRITK);
    await app.goto(`/patient/${CRITK.uuid}/notes/new`);
    await app.tap(page.getByRole('radio', { name: 'Hand-over' }).or(page.getByRole('button', { name: 'Hand-over' })).first());
    const main = page.locator('main');
    for (const h of ['Situation', 'Background', 'Assessment', 'Recommendation']) await expect(main.getByLabel(new RegExp(`^${h}`)).first()).toBeVisible();
    await main.getByLabel(/^Situation/).first().fill('e2e test: K 7.2 this morning');
    await main.getByLabel(/^Background/).first().fill('e2e test: CKD, on ACE inhibitor');
    await main.getByLabel(/^Assessment/).first().fill('e2e test: stable');
    await main.getByLabel(/^Recommendation/).first().fill('e2e test: repeat K in 2 h');
    expect.soft(await axe(page, 'handover')).toEqual([]);
    await app.shot('ut41-handover');
    const t0 = Date.now();
    await app.tap(page.getByRole('button', { name: /^Save( note| hand-over)?$/i }).first());
    await expect(page).not.toHaveURL(/notes\/new/, { timeout: 20_000 });
    const encs = (await getJson(api, `${REST}/encounter?patient=${CRITK.uuid}&v=custom:(uuid,encounterDatetime,obs:(display))&order=desc&limit=5`)).results.filter(
      (e: any) => JSON.stringify(e.obs).includes('e2e test: repeat K'),
    );
    for (const e of encs) cleanup.push(() => purgeEncounter(api, e.uuid));
    expect(encs.length).toBe(1);
    const text = JSON.stringify(encs[0].obs);
    note('sbar-obs', text.slice(0, 600));
    expect(text).toMatch(/Hand-over \(SBAR\)/);
    for (const h of ['Situation', 'Background', 'Assessment', 'Recommendation']) expect(text).toContain(h);
    note('sbar-ms', Date.now() - t0);
  });
});

test.describe('ui-tester TASK-0041 Lane A, physician @uitester @t41', () => {
  test.use({ persona: 'physician' });

  test('#2/#3/#4 problems: header line, codes, recorded by, code search, Edit onset (real, reverted)', async ({ app, page, api, cleanup }, info) => {
    synthetic(DMHTN);
    await app.goto(`/patient/${DMHTN.uuid}/summary`);
    const head = page.getByRole('button', { name: /^Problems: .*Diabetes mellitus, type 2.*Essential hypertension/ });
    await expect(head).toBeVisible();
    const box = await head.boundingBox();
    note('head-box', box);
    expect(box!.y + box!.height, 'header problem line above the fold').toBeLessThan(page.viewportSize()!.height);
    expect(box!.height).toBeGreaterThanOrEqual(44);
    expect.soft(await page.locator('main').innerText()).toMatch(/Since 10 Dec 2020/);
    expect.soft(await page.locator('main').innerText()).not.toMatch(/Since 9 Dec 2020/);
    await app.tap(head);
    await expect(page).toHaveURL(new RegExp(`/patient/${DMHTN.uuid}/problems`));
    const main = page.locator('main');
    await expect(main).toContainText(/E11\.9 · Since 10 Dec 2020/);
    await expect(main).toContainText(/I10/);
    expect.soft(await axe(page, 'problems')).toEqual([]);
    await app.shot(`ut41-problems-${info.project.name}`);
    await app.tap(page.getByRole('button', { name: 'Open Diabetes mellitus, type 2' }));
    const d = page.getByRole('dialog').last();
    const dt = await d.innerText();
    note('problem-detail', dt.replace(/\s+/g, ' '));
    expect(dt).toMatch(/E11\.9/);
    expect(dt).toMatch(/SNOMED/);
    expect(dt).toMatch(/Recorded/);
    expect.soft(await axe(page, 'problem-detail')).toEqual([]);
    await page.keyboard.press('Escape');
    // code search
    await app.tap(page.getByRole('button', { name: 'Add diagnoses' }).first());
    const add = page.getByRole('dialog', { name: /Add diagnoses/ });
    for (const [q, want] of [
      ['E11.9', /Diabetes mellitus, type 2 · E11\.9/],
      ['E11', /Diabetes mellitus, type 2 · E11/],
      ['I10', /hypertension · I10/i],
    ] as const) {
      await add.getByLabel('Search diagnoses').fill(q);
      await expect(add.getByText(want).first()).toBeVisible({ timeout: 15_000 });
    }
    expect.soft(await axe(page, 'code-search')).toEqual([]);
    await app.shot(`ut41-code-search-${info.project.name}`);
    await add.getByRole('button', { name: 'Cancel' }).click();
    if (info.project.name !== WRITES) return;
    // Edit onset: one POST /condition/{uuid}; revert after
    const conds = await getJson(api, `${REST}/condition?patientUuid=${DMHTN.uuid}&v=full`);
    const dm = (conds.results ?? []).find((c: any) => /Diabetes mellitus, type 2/.test(c.display ?? c.condition?.coded?.display ?? ''));
    note('dm-before', dm && { uuid: dm.uuid, onset: dm.onsetDate, status: dm.clinicalStatus });
    test.skip(!dm, 'DMHTN condition not found over REST');
    // core versions a condition on edit (old one voided, new uuid): revert on the newest active DM row
    cleanup.push(async () => {
      const cur = ((await getJson(api, `${REST}/condition?patientUuid=${DMHTN.uuid}&v=custom:(uuid,display,onsetDate)`)).results ?? []).find((c: any) => /Diabetes mellitus, type 2/.test(c.display));
      if (cur && !String(cur.onsetDate).startsWith('2020-12-10')) await api.post(`${REST}/condition/${cur.uuid}`, { data: { onsetDate: '2020-12-10', clinicalStatus: 'ACTIVE' } });
    });
    const posts: Array<{ url: string; body: any }> = [];
    page.on('request', (r) => {
      if (/\/condition\//.test(r.url()) && r.method() === 'POST') posts.push({ url: r.url(), body: r.postDataJSON() });
    });
    await app.tap(page.getByRole('button', { name: 'Open Diabetes mellitus, type 2' }));
    await app.tap(page.getByRole('dialog').last().getByRole('button', { name: /^Edit/ }));
    const edit = page.getByRole('dialog').last();
    await app.tap(edit.getByRole('radio', { name: /Year only/ }).or(edit.getByRole('checkbox', { name: /Year only/ })).or(edit.getByRole('button', { name: /Year only/ })).first());
    await edit.getByRole('textbox', { name: /Onset: year/i }).or(edit.getByRole('spinbutton', { name: /Onset: year/i })).first().fill('2019');
    await app.shot('ut41-problem-edit');
    await app.tap(edit.getByRole('button', { name: 'Save changes' }));
    await expect(page.getByText('Problem updated.')).toBeVisible({ timeout: 15_000 });
    note('edit-posts', posts);
    expect(posts.length).toBe(1);
    const now = ((await getJson(api, `${REST}/condition?patientUuid=${DMHTN.uuid}&v=full`)).results ?? []).find((c: any) => /Diabetes mellitus, type 2/.test(c.display));
    note('dm-after', { onset: now.onsetDate, status: now.clinicalStatus });
    expect(now.onsetDate).toMatch(/^2019-07-01/);
    await expect(page.locator('main')).toContainText(/Since 2019/);
  });

  test('#5 medicine review (real): supply line, 2 marks + outside medicine + Save = one POST /agenticmrs/medreview; stamp shown; voided after', async ({ app, page, api, cleanup }, info) => {
    test.skip(info.project.name !== WRITES, 'writes: one project');
    synthetic(DMHTN);
    let visit = (await getJson(api, `${REST}/visit?patient=${DMHTN.uuid}&includeInactive=false&v=custom:(uuid)`)).results[0]?.uuid;
    if (!visit) {
      const vt = (await getJson(api, `${REST}/visittype?v=custom:(uuid,display)`)).results[0].uuid;
      const r = await api.post(`${REST}/visit`, { data: { patient: DMHTN.uuid, visitType: vt, location: LOCATION, startDatetime: new Date(Date.now() - 120_000).toISOString().replace('Z', '+0000') } });
      expect(r.ok(), await r.text()).toBeTruthy();
      visit = (await r.json()).uuid;
      cleanup.push(async () => { const r = await api.delete(`${REST}/visit/${visit}?purge=true`); if (!r.ok()) await api.delete(`${REST}/visit/${visit}`); }); // purge refused while the voided review points at it: void
    }
    const posts: Array<any> = [];
    page.on('request', (r) => {
      if (/\/agenticmrs\/medreview/.test(r.url()) && r.method() === 'POST') posts.push(r.postDataJSON());
    });
    await app.goto(`/patient/${DMHTN.uuid}/medicines`);
    const strip = page.getByTestId('med-review-strip');
    await expect(strip).toBeVisible();
    note('strip-before', await strip.innerText());
    app.resetTaps();
    await app.tap(strip.getByRole('button', { name: 'Review medicines' }));
    const sheet = page.getByTestId('med-review-sheet');
    await expect(sheet).toBeVisible();
    const supply = await sheet.getByTestId('med-supply').allInnerTexts();
    note('supply', supply);
    expect(supply.join(' ')).toMatch(/90 tablets from 10 Sep 2026 · would have run out about 25 Oct 2026/);
    const groups = sheet.getByRole('group', { name: /^Is the patient taking / });
    const gn = await groups.count();
    note('med-count', gn);
    expect(gn).toBeGreaterThanOrEqual(2);
    await app.tap(sheet.getByRole('group', { name: /Metformin/ }).getByRole('button', { name: 'Not taking' }).or(sheet.getByRole('group', { name: /Metformin/ }).getByRole('radio', { name: 'Not taking' })).first());
    await app.tap(sheet.getByRole('group', { name: /Amlodipine/ }).getByRole('button', { name: 'Taking', exact: true }).or(sheet.getByRole('group', { name: /Amlodipine/ }).getByRole('radio', { name: 'Taking', exact: true })).first());
    await app.tap(sheet.getByRole('button', { name: 'Add outside medicine' }));
    await sheet.getByLabel('Medicine name').last().fill('Ashwagandha churna (e2e test)');
    await app.tap(sheet.getByRole('button', { name: 'AYUSH' }).or(sheet.getByRole('radio', { name: 'AYUSH' })).last());
    expect.soft(await axe(page, 'med-review')).toEqual([]);
    await app.shot('ut41-medreview-filled');
    await app.tap(page.getByRole('button', { name: 'Save review' }));
    await expect(page.getByText('Medicine review saved.')).toBeVisible({ timeout: 20_000 });
    note('review-taps', app.taps);
    expect(posts.length, 'one POST').toBe(1);
    note('review-body', posts[0]);
    const reviews = (await getJson(api, `${REST}/agenticmrs/medreview?patient=${DMHTN.uuid}&limit=1&v=default`)).results;
    cleanup.push(() => api.delete(`${REST}/agenticmrs/medreview/${reviews[0].uuid}?reason=e2e%20cleanup`));
    expect(sinceMin(reviews[0].dateReviewed)).toBeLessThan(5);
    expect(reviews[0].reviewedBy.person.display).toBe('Test Physician Persona');
    const items = reviews[0].items as Array<any>;
    expect(items.find((i) => /Metformin/i.test(i.order?.display ?? i.order?.drug?.display ?? ''))?.status).toBe('NOT_TAKING');
    expect(items.find((i) => /Amlodipine/i.test(i.order?.display ?? i.order?.drug?.display ?? ''))?.status).toBe('TAKING');
    const outside = items.find((i) => i.outside);
    expect(outside?.medicineName).toMatch(/Ashwagandha/);
    expect(outside?.order).toBeFalsy();
    await expect(page.getByTestId('med-review-strip').first()).toContainText(/Medicines reviewed by Test Physician Persona today/);
    await app.goto(`/patient/${DMHTN.uuid}/summary`);
    // BUG-0057: on the summary the stamp is one small head button, full stamp in its spoken name
    await expect(page.getByTestId('med-review-head')).toHaveAccessibleName(/Medicines reviewed by Test Physician Persona today/);
    await app.shot('ut41-medreview-stamp');
    // no new order was created by the review
    const ords = (await getJson(api, `${REST}/order?patient=${DMHTN.uuid}&t=drugorder&v=custom:(uuid,dateActivated)`)).results.filter((o: any) => sinceMin(o.dateActivated) < 5);
    expect(ords.length).toBe(0);
  });

  test('#9/#15 Records: cold #records lands on Records; viewer in-app; upload asks type (real) and delete voids it', async ({ app, page, api, cleanup }, info) => {
    synthetic(AL);
    await page.goto(`${SPA}/patient/${AL.uuid}/summary#records`);
    await app.settle();
    await expect(page).toHaveURL(new RegExp(`/patient/${AL.uuid}/records`));
    const scr = page.getByTestId('records-screen');
    await expect(scr).toBeVisible();
    await settle(page);
    expect(await page.locator('a[target="_blank"]').count(), 'no new-tab links').toBe(0);
    expect.soft(await axe(page, 'records')).toEqual([]);
    await app.shot(`ut41-records-${info.project.name}`);
    const popups: Array<string> = [];
    page.on('popup', (p) => popups.push(p.url()));
    await app.tap(page.getByRole('button', { name: /^Open Synthetic referral/ }).first());
    await expect(page.getByText('Open in another app', { exact: true }).last()).toBeVisible(); // Share needs Web Share files (not headless)
    expect.soft(await axe(page, 'record-viewer')).toEqual([]);
    await app.shot(`ut41-record-viewer-${info.project.name}`);
    expect(popups).toEqual([]);
    await page.keyboard.press('Escape');
    if (info.project.name !== WRITES) return;
    // upload a tiny synthetic PNG with a type, then delete it from the viewer
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    await app.tap(page.getByRole('button', { name: 'Add record' }).first());
    const add = page.getByRole('dialog', { name: 'Add scanned record or photo' });
    await expect(add).toBeVisible();
    await add.getByTestId('attach-file').setInputFiles({ name: 'e2e-test.png', mimeType: 'image/png', buffer: png });
    await app.tap(add.getByRole('radio', { name: 'Lab report' }).or(add.getByRole('button', { name: 'Lab report' })).first());
    await add.getByLabel('Description').fill('e2e test record');
    expect.soft(await axe(page, 'add-record')).toEqual([]);
    await app.tap(add.getByRole('button', { name: 'Upload' }));
    await expect(page.getByText('Record added to the patient.')).toBeVisible({ timeout: 20_000 });
    const atts = (await getJson(api, `${REST}/attachment?patient=${AL.uuid}&includeEncounterless=true&v=custom:(uuid,comment)`)).results.filter((a: any) => /e2e test record/.test(a.comment));
    note('uploaded', atts);
    for (const a of atts) cleanup.push(() => api.delete(`${REST}/attachment/${a.uuid}?purge=true`));
    expect(atts.length).toBe(1);
    expect(atts[0].comment).toMatch(/^\[Lab report/);
    await app.tap(page.getByRole('radio', { name: 'Lab report' }).or(page.getByRole('button', { name: 'Lab report' })).first().or(page.locator('#__none')).first()).catch(() => undefined);
    await app.tap(page.getByRole('button', { name: /^Open e2e test record/ }).first());
    await app.tap(page.getByRole('dialog').last().getByRole('button', { name: 'Delete record…' }));
    const confirm = page.getByRole('dialog').last();
    note('delete-confirm', (await confirm.innerText()).replace(/\s+/g, ' '));
    await app.tap(confirm.getByRole('button', { name: 'Delete record' }));
    await expect(page.getByText('Record deleted.')).toBeVisible({ timeout: 15_000 });
    const left = (await getJson(api, `${REST}/attachment?patient=${AL.uuid}&includeEncounterless=true&v=custom:(uuid,comment)`)).results.filter((a: any) => /e2e test record/.test(a.comment));
    expect(left.length, 'deleted (voided)').toBe(0);
  });

  test('#9/#10 seeded DMHTN: Records type chips filter; header Programs line opens Programs (read-only)', async ({ app, page }, info) => {
    synthetic(DMHTN);
    await captureWrites(page);
    await app.goto(`/patient/${DMHTN.uuid}/summary`);
    const prog = page.getByRole('button', { name: /^Programs: / });
    await expect(prog).toBeVisible();
    note('programs-line', await prog.getAttribute('aria-label'));
    await expect(prog).toContainText(/enrolled/i);
    await app.tap(prog);
    await expect(page).toHaveURL(new RegExp(`/patient/${DMHTN.uuid}/programs`));
    await app.goto(`/patient/${DMHTN.uuid}/records`);
    await settle(page);
    const chips = page.getByRole('group', { name: 'Show records of type' });
    await expect(chips).toBeVisible();
    const labels = await chips.getByRole('button').allInnerTexts();
    note('record-types', labels);
    for (const l of ['Lab report', 'Referral', 'Photo']) expect.soft(labels.join('|')).toContain(l);
    const all = await page.getByRole('button', { name: /^Open / }).count();
    await app.tap(chips.getByRole('button', { name: /^Lab report/ }));
    const lab = await page.getByRole('button', { name: /^Open / }).count();
    note('records-filter', { all, lab });
    expect.soft(lab).toBeLessThan(all);
    expect.soft(lab).toBeGreaterThan(0);
    await page.waitForTimeout(600); // chip colour transition
    expect.soft(await axe(page, 'records-dmhtn')).toEqual([]);
    await app.shot(`ut41-records-dmhtn-${info.project.name}`);
  });

  test('#8 visit summary from a visit card; print called once; #10 Enrol hides internal programs; #13 note offers active problems as chips (write-free)', async ({ app, page }, info) => {
    synthetic(DMHTN);
    const sent = await captureWrites(page);
    await page.addInitScript(() => {
      (window as any).__prints = 0;
      window.print = () => {
        (window as any).__prints += 1;
      };
    });
    await app.goto(`/patient/${DMHTN.uuid}/visits`);
    const card = page.locator('article, li, section').filter({ hasText: /10 Sep 2026/ }).filter({ has: page.getByRole('button', { name: 'Visit summary' }) }).last();
    await app.tap(card.getByRole('button', { name: 'Visit summary' }).first());
    const vs = page.getByTestId('visit-summary');
    await expect(vs).toContainText('For you');
    await page.waitForTimeout(400);
    const vt = await vs.innerText();
    note('visit-summary', vt.replace(/\s+/g, ' ').slice(0, 700));
    expect(vt).toMatch(/For you/);
    expect(vt).toMatch(/You came to .* on \d+ \w+ 20\d\d\./);
    // seeded since round 4: coded diagnoses + a signed note with Plan on every DMHTN visit
    expect.soft(vt).toMatch(/Diabetes mellitus, type 2/);
    expect.soft(vt).toMatch(/hypertension/i);
    expect.soft(vt).toMatch(/Plan/);
    expect.soft(vt).toMatch(/Metformin|Amlodipine/);
    // BUG-0056 fixed: short names, unit after the value, BP as one value
    expect(vt).toMatch(/HbA1c 7\.4 %, high/);
    expect(vt).toMatch(/Serum creatinine 118 µmol\/L, high/);
    expect(vt).not.toMatch(/Glycosylated|\(umol\/L\)|Weight \(kg\)/);
    expect(vt).toMatch(/Blood pressure 138\/88 mmHg, high/);
    expect.soft(await axe(page, 'visit-summary')).toEqual([]);
    await app.shot(`ut41-visit-summary-${info.project.name}`);
    const frames = page.frames().length;
    await app.tap(page.getByRole('button', { name: 'Print or save PDF' }));
    await page.waitForTimeout(1500);
    const prints = await page.evaluate(() => (window as any).__prints + [...document.querySelectorAll('iframe')].reduce((n, f) => n + (((f as HTMLIFrameElement).contentWindow as any)?.__prints ?? 0), 0));
    const html = (await Promise.all(page.frames().map((f) => f.evaluate(() => document.body?.innerText ?? '').catch(() => '')))).find((x) => /Visit summary/.test(x) && /Signature/.test(x)) ?? '';
    note('prints', { prints, frames, after: page.frames().length, html: html.replace(/\s+/g, ' ').slice(0, 900) });
    expect.soft(html, 'printed document').toMatch(/Signature and stamp/);
    expect.soft(html).toMatch(/Printed by Test Physician Persona/);
    expect.soft(html).toMatch(/Diabetes mellitus, type 2/);
    await page.keyboard.press('Escape');
    // #10 Enrol list
    await app.goto(`/patient/${DMHTN.uuid}/programs`);
    await app.tap(page.getByRole('button', { name: 'Enrol' }).first());
    const enrol = page.getByRole('dialog').last();
    const et = await enrol.innerText();
    note('enrol', et.replace(/\s+/g, ' '));
    expect(et).not.toMatch(/Episode of care|General care plan|Oncology care plan/);
    await page.keyboard.press('Escape');
    // #13 note diagnosis chips
    const vSent = sent.length;
    await app.goto(`/patient/${CRITK.uuid}/notes/new`);
    await app.goto(`/patient/${DMHTN.uuid}/notes/new`);
    const sv = page.getByRole('dialog', { name: /Start a visit/ });
    if (await sv.isVisible().catch(() => false)) await sv.getByRole('button', { name: 'Cancel' }).click();
    const chips = page.getByTestId('dx-problem-chips');
    await expect(chips).toBeVisible();
    const ct = await chips.innerText();
    note('dx-chips', ct);
    expect(ct).toMatch(/Diabetes mellitus, type 2/);
    expect(ct).toMatch(/Essential hypertension/);
    expect.soft(await axe(page, 'note-dx-chips')).toEqual([]);
    await app.shot(`ut41-note-chips-${info.project.name}`);
    expect(sent.length).toBe(vSent);
  });
});

// =================================================================================================================
// TASK-0041 Lane B
// =================================================================================================================
test.describe('ui-tester TASK-0041 Lane B nurse loop @uitester @t41', () => {
  test.use({ persona: 'nurse' });

  test('#6 nurse loop (real): Call in -> chart -> Vitals -> Save (+critical confirm) -> Send to Consultation -> Next patient <= 5 taps + 1; undone', async ({ app, page, api, cleanup }, info) => {
    const urls: Array<string> = [];
    test.setTimeout(240_000); // BUG-0055 re-check: every project, real writes undone after each
    synthetic(TRIAGE);
    const open = await openEntries(api, TRIAGE.uuid);
    test.skip(open.length !== 1 || open[0].queue.uuid !== TRIAGE_Q || open[0].status.display !== 'Waiting', `Triage not waiting in Triage: ${JSON.stringify(open)}`);
    const original = open[0].uuid;
    cleanup.push(() => restoreQueue(api, TRIAGE.uuid, original));
    const transitions: Array<any> = [];
    page.on('request', (r) => {
      if (/queue-entry\/transition/.test(r.url()) && r.method() === 'POST') transitions.push(r.postDataJSON());
    });
    await app.goto('/queue');
    const qsel = page.getByRole('button', { name: /^Outpatient Triage/ }).first();
    if ((await qsel.getAttribute('aria-pressed')) !== 'true') await qsel.click(); // queue choice, remembered per user
    await settle(page);
    const row = page.getByRole('button', { name: `Call in ${TRIAGE.name}` });
    await expect(row).toBeVisible();
    const rowLine = await page.locator('li', { has: row }).first().innerText();
    note('triage-row', rowLine.replace(/\s+/g, ' '));
    expect.soft(rowLine, '#11 row shows the critical vitals in words').toMatch(/Critical: .*(HR|Temp|RR)/);
    app.resetTaps();
    const t0 = Date.now();
    await app.tap(row);
    await expect(page).toHaveURL(new RegExp(`/patient/${TRIAGE.uuid}/`), { timeout: 20_000 });
    await app.tap(page.getByRole('navigation', { name: 'Patient navigation' }).getByRole('link', { name: 'Vitals' }).or(page.getByRole('navigation', { name: 'Patient navigation' }).getByRole('button', { name: 'Vitals' })).first());
    for (const [label, v] of [['Systolic', '118'], ['Diastolic', '76'], ['Pulse', '138'], ['Temperature', '37.0']]) {
      await page.getByLabel(new RegExp(`^${label}`)).first().fill(v);
    }
    await app.tap(page.getByRole('button', { name: 'Save vitals' }));
    const chk = page.getByRole('dialog', { name: /^Check (this value|\d+ values)$/ });
    await expect(chk).toBeVisible();
    await app.tap(chk.getByRole('button', { name: 'Values checked, save' }));
    await expect(page.getByText(/Vitals saved/).first()).toBeVisible({ timeout: 20_000 });
    const enc = (await getJson(api, `${REST}/encounter?patient=${TRIAGE.uuid}&encounterType=${VITALS_ET}&v=custom:(uuid,encounterDatetime)&order=desc&limit=3`)).results.filter((e: any) => sinceMin(e.encounterDatetime) < 5);
    for (const e of enc) cleanup.push(() => purgeEncounter(api, e.uuid));
    expect(enc.length).toBe(1);
    const send = page.getByTestId('after-vitals-send');
    await expect(send).toBeVisible();
    note('after-vitals', (await page.locator('main').innerText()).replace(/\s+/g, ' ').slice(0, 500));
    await expect(send).toContainText('Send to Outpatient Consultation');
    expect.soft(await axe(page, 'after-vitals')).toEqual([]);
    await app.shot(`ut41-after-vitals-${info.project.name}`);
    page.on('framenavigated', (f) => f === page.mainFrame() && urls.push(`${Date.now() - t0} ${f.url().replace(/.*agenticmrs/, '')}`));
    const nextBefore = await page.getByTestId('next-patient').first().boundingBox();
    await app.tap(send);
    await expect.poll(() => transitions.filter((x) => x.newQueue === CONSULT_Q).length, { timeout: 15_000 }).toBe(1);
    await expect(page.getByTestId('after-vitals-now')).toContainText('Outpatient Consultation', { timeout: 15_000 });
    const nextAfter = await page.getByTestId('next-patient').first().boundingBox();
    note('next-slot', { nextBefore, nextAfter });
    expect(Math.abs(nextAfter!.x - nextBefore!.x), 'BUG-0055: Next patient keeps its slot').toBeLessThan(2);
    await app.shot(`ut41-after-send-${info.project.name}`);
    await app.tap(page.getByTestId('next-patient').first());
    await expect(page).toHaveURL(/\/queue/);
    note('nurse-loop', { taps: app.taps, ms: Date.now() - t0, transitions });
    expect(app.taps, '5 taps + 1 critical confirm').toBeLessThanOrEqual(6);
    const now = await openEntries(api, TRIAGE.uuid);
    note('triage-after', now);
    expect(now.length).toBe(1);
    expect(now[0].queue.uuid).toBe(CONSULT_Q);
    expect(now[0].priority.display).toBe('Urgent');
    await app.shot('ut41-next-patient');
  });
});

test.describe('ui-tester TASK-0041 Lane B doctor @uitester @t41', () => {
  test.use({ persona: 'physician' });

  test('#7 doctor: last queue remembered; Call next -> chart in 2 taps; Finish visit checklist never blocks; one confirm ends visit + queue entry (real, undone)', async ({ app, page, api, cleanup }, info) => {
    test.skip(info.project.name !== WRITES, 'writes: one project');
    test.setTimeout(240_000);
    // pick the queue first (remembered per user), then reload: it must come back
    await app.goto('/queue');
    const cons = page.getByRole('button', { name: /^Outpatient Consultation/ }).first();
    if ((await cons.getAttribute('aria-pressed')) !== 'true') await cons.click();
    await app.goto('/today');
    await app.goto('/queue');
    await expect(page.getByRole('button', { name: /^Outpatient Consultation/ }).first()).toHaveAttribute('aria-pressed', 'true');
    await settle(page);
    // who is next (the sheet names her)
    app.resetTaps();
    await app.tap(page.getByRole('button', { name: 'Call next' }).first());
    const confirm = page.getByRole('dialog', { name: /^Call .*\?$/ });
    await expect(confirm).toBeVisible();
    const title = (await confirm.getAttribute('aria-label')) ?? (await confirm.locator('h2, h1').first().innerText());
    const nextName = title.replace(/^Call /, '').replace(/\?$/, '').trim();
    note('call-next', nextName);
    synthetic({ name: nextName });
    const pats = (await getJson(api, `${REST}/queue-entry?isEnded=false&v=custom:(uuid,patient:(uuid,display),queue:(uuid),status:(display))`)).results.filter((e: any) => e.queue.uuid === CONSULT_Q && e.patient.display.includes(nextName));
    expect(pats.length).toBe(1);
    const patient = pats[0].patient.uuid;
    const original = pats[0].uuid;
    const visitBefore = (await getJson(api, `${REST}/visit?patient=${patient}&includeInactive=false&v=custom:(uuid)`)).results[0]?.uuid;
    cleanup.push(async () => {
      // reopen the visit, re-open the original queue entry (the module ended it with the visit), drop the In Service one
      if (visitBefore) await api.post(`${REST}/visit/${visitBefore}`, { data: { stopDatetime: null } });
      // the In Service entry (open, or ended with the visit): undoing that transition voids it and reopens the original
      const all = (await getJson(api, `${REST}/queue-entry?patient=${patient}&isEnded=true&v=custom:(uuid,startedAt,endedAt)`)).results as Array<any>;
      const open = await openEntries(api, patient);
      const called = [...open, ...all].filter((x) => x.uuid !== original && sinceMin(x.startedAt) < 15);
      for (const e of called) {
        if (e.endedAt) await api.post(`${REST}/queue-entry/${e.uuid}`, { data: { endedAt: null } }); // the module refuses to undo an ended entry
        const r = await api.delete(`${REST}/queue-entry/transition`, { data: { queueEntry: e.uuid } });
        note('undo-callin', `${e.uuid} ${r.status()} ${(await r.text()).slice(0, 160)}`);
      }
      note('restored', await openEntries(api, patient));
    });
    await app.tap(confirm.getByRole('button', { name: 'Call in and open chart' }));
    await expect(page).toHaveURL(new RegExp(`/patient/${patient}/`), { timeout: 20_000 });
    note('call-next-taps', app.taps);
    expect(app.taps, 'Call next -> chart in 2 taps').toBe(2);
    // Finish visit
    await app.goto(`/patient/${patient}/summary`);
    const fin = page.getByRole('button', { name: /^(End|Finish) visit$/ });
    await expect(fin).toBeVisible();
    const headerLabel = (await fin.innerText()).trim();
    note('header-label', headerLabel);
    expect(headerLabel, 'header renamed').toBe('Finish visit');
    app.resetTaps();
    await app.tap(fin);
    const sheet = page.getByRole('dialog', { name: /Finish visit/ });
    await expect(sheet).toBeVisible();
    const list = page.getByTestId('finish-checklist');
    await expect(list).not.toContainText('Checking…', { timeout: 15_000 });
    note('checklist', (await list.innerText()).replace(/\s+/g, ' '));
    for (const w of ['Note', 'Diagnoses', 'Follow-up', 'Prescription', 'Medicines reviewed']) await expect(list).toContainText(w);
    await expect(page.getByRole('dialog', { name: /Finish visit/ }).getByRole('button', { name: /Print visit summary/ })).toBeVisible();
    await expect(page.getByTestId('finish-skip')).toContainText('You can finish without these');
    expect.soft(await axe(page, 'finish-visit')).toEqual([]);
    await app.shot('ut41-finish-visit');
    const ok = page.getByTestId('finish-visit');
    await expect(ok, 'never blocks').toBeEnabled();
    await app.tap(ok);
    await expect(page.getByText(/Visit ended|Visit finished/).first()).toBeVisible({ timeout: 20_000 });
    expect(app.taps).toBe(2);
    const toast = (await page.getByText(/Visit ended|Visit finished/).first().innerText()).trim();
    note('finish-toast', toast);
    expect.soft(toast, 'no "queue entry still open" fallback').not.toMatch(/still open/);
    expect((await getJson(api, `${REST}/visit?patient=${patient}&includeInactive=false&v=custom:(uuid)`)).results.length, 'visit stopped').toBe(0);
    expect((await openEntries(api, patient)).length, 'queue entry closed').toBe(0);
  });
});

// =================================================================================================================
// TASK-0041 read-only checks on every project: 200 % text, past orders, queue rows
// =================================================================================================================
test.describe('ui-tester TASK-0041 200 % and lists @uitester @t41', () => {
  test.use({ persona: 'nurse' });

  test('#14 200 %: Send to sheet and Queue: nothing clipped, Call next does not cover a row (write-free)', async ({ app, page }, info) => {
    test.skip(!/360x800/.test(info.project.name), '200 % at 360x800');
    synthetic(TRIAGE);
    await captureWrites(page);
    await app.goto(`/patient/${TRIAGE.uuid}/summary`);
    await expect(page.getByText(/Waiting · Outpatient Triage/)).toBeVisible();
    await page.getByTestId('chart-send-to').click();
    const sheet = page.getByRole('dialog', { name: 'Send to another queue' });
    await expect(sheet).toBeVisible();
    await doubleText(page);
    const c1 = await clipped(page, '[role="dialog"]');
    note('sendto-200-clipped', c1);
    expect.soft(c1).toEqual([]);
    await app.shot(`ut41-sendto-200-${info.project.name}`);
    await sheet.getByRole('button', { name: 'Cancel' }).click();
    await app.goto('/queue');
    await settle(page);
    await doubleText(page);
    const fab = await page.getByRole('button', { name: 'Call next' }).first().boundingBox();
    const calls = await page.getByRole('button', { name: /^Call in / }).evaluateAll((els) => els.map((e) => e.getBoundingClientRect()).map((r) => ({ top: r.top, bottom: r.bottom, left: r.left, right: r.right })));
    const covered = calls.filter((r) => fab && r.bottom > fab.y && r.top < fab.y + fab.height && r.right > fab.x && r.left < fab.x + fab.width);
    note('queue-200', { fab, covered: covered.length });
    expect.soft(covered.length).toBe(0);
    expect.soft(await sideways(page)).toBe(false);
    await app.shot(`ut41-queue-200-${info.project.name}`);
  });

  test('#12 Past orders: 30 d -> 90 d -> 1 y, month groups (DMHTN seeded ended orders, read-only)', async ({ app, page }, info) => {
    synthetic(DMHTN);
    await captureWrites(page);
    await app.goto(`/patient/${DMHTN.uuid}/orders`);
    await app.tap(page.getByRole('radio', { name: /^Past/ }).or(page.getByRole('button', { name: /^Past/ })).first());
    await settle(page);
    const main = page.locator('main');
    note('past-30', (await main.innerText()).replace(/\s+/g, ' ').slice(0, 400));
    expect.soft(await main.innerText()).not.toMatch(/Glibenclamide|Glybenclamide|Atenolol/i);
    await app.tap(page.getByTestId('show-older'));
    await settle(page);
    note('past-90', (await main.innerText()).replace(/\s+/g, ' ').slice(0, 600));
    expect.soft(await main.innerText()).toMatch(/Glibenclamide|Glybenclamide/i);
    expect.soft(await main.innerText()).not.toMatch(/Atenolol/i);
    await app.tap(page.getByTestId('show-older'));
    await settle(page);
    const y = await main.innerText();
    note('past-365', y.replace(/\s+/g, ' ').slice(0, 800));
    expect.soft(y).toMatch(/Atenolol/i);
    expect.soft(y).toMatch(/Amoxicillin/i);
    expect.soft(y).toMatch(/June 2026|September 2026/);
    expect.soft(y).toMatch(/Order again/);
    expect.soft(await axe(page, 'past-orders')).toEqual([]);
    await app.shot(`ut41-past-orders-${info.project.name}`);
  });
});

// =================================================================================================================
// BUG-0057: safety fold on the four scenario patients, every project (read-only)
// =================================================================================================================
test.describe('ui-tester BUG-0057 fold @uitester @t41', () => {
  const pats = [
    { uuid: '0ff1d54c-091e-4d01-9df2-ca1369f23f3e', name: 'Dennis979 Keturah238 Stiedemann542' },
    DMHTN,
    CRITK,
    TRIAGE,
  ];
  for (const p of pats) {
    test(`fold: ${p.name}: allergies, criticals, medicines head, Latest vitals head above the tab bar`, async ({ app, page }, info) => {
      synthetic(p);
      await captureWrites(page);
      await app.goto(`/patient/${p.uuid}/summary`);
      await settle(page, 1500);
      const m = await page.evaluate(() => {
        const tab = document.querySelector('nav[aria-label="Patient navigation"]')?.getBoundingClientRect();
        const v = document.getElementById('amrs-vitals-heading')?.getBoundingClientRect();
        const safety = document.querySelector('section[aria-labelledby="amrs-safety-heading"]')?.getBoundingClientRect();
        return { tabTop: Math.round(tab?.top ?? window.innerHeight), vitals: Math.round(v?.bottom ?? 9999), safety: Math.round(safety?.bottom ?? 9999), y: window.scrollY };
      });
      note(`fold-${p.name}-${info.project.name}`, m);
      await app.shot(`ut41-fold-${p.name.split(' ')[0]}-${info.project.name}`);
      expect(m.y).toBe(0);
      expect(m.safety).toBeLessThanOrEqual(m.tabTop);
      expect(m.vitals, 'Latest vitals head above the tab bar').toBeLessThanOrEqual(m.tabTop);
      expect.soft(await axe(page, `fold-${p.name}`)).toEqual([]);
    });
  }
});

// =================================================================================================================
// 200 % spot checks + dark pass of Lane A screens (read-only, every project; doubled text only at 360x800)
// =================================================================================================================
test.describe('ui-tester TASK-0041 Lane A screens, all projects @uitester @t41', () => {
  test.use({ persona: 'physician' });
  const screens: Array<[string, string]> = [
    ['summary', `/patient/${DMHTN.uuid}/summary`],
    ['problems', `/patient/${DMHTN.uuid}/problems`],
    ['records', `/patient/${AL.uuid}/records`],
    ['visits', `/patient/${DMHTN.uuid}/visits`],
    ['medicines', `/patient/${DMHTN.uuid}/medicines`],
    ['programs', `/patient/${DMHTN.uuid}/programs`],
  ];
  for (const [name, path] of screens) {
    test(`${name}: axe 0 serious, no sideways scroll; 200 % at 360x800`, async ({ app, page }, info) => {
      await captureWrites(page);
      await app.goto(path);
      await settle(page, 1200);
      expect.soft(await axe(page, `${name}-${info.project.name}`)).toEqual([]);
      expect.soft(await sideways(page)).toBe(false);
      await app.shot(`ut41-${name}-${info.project.name}`);
      if (/360x800/.test(info.project.name)) {
        await doubleText(page);
        expect.soft(await sideways(page), `${name} 200 %`).toBe(false);
        await app.shot(`ut41-${name}-200-${info.project.name}`);
      }
      expect(app.pageErrors).toEqual([]);
    });
  }
});

export type { App };
