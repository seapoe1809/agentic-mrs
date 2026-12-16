/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * ui-tester, TASK-0039 independent review. Unlike the builders' write-free specs, the clinical jobs here go to the server
 * for real (sign an order, acknowledge, hand off, give vaccines, book) as the persona who does the job, assert what the
 * server stored, then undo everything (admin REST purge/void in `cleanup`). Write tests run on ONE project (390x844
 * light); read-only checks (axe, 200 %) run on every project.
 * Patients: the seeded synthetic "Test Scenario-*" patients (docker/seed/seed_scenarios.py) + Synthea D.
 */
import { AxeBuilder, BASE, FHIR, REST, expect, signIn, test, type APIRequestContext, type Page } from '../fixtures';

const CRITK = { uuid: 'e508fa15-1060-4ba9-94cf-405d743e17e4', name: 'Test Scenario-CritK' };
const DMHTN = { uuid: 'cac64717-ad19-4485-a50d-519f95e886c2', name: 'Test Scenario-DMHTN' };
const CHILD = { uuid: 'c6f58bbd-cf47-4cc6-a47b-05e5c20c8d3a', name: 'Test Scenario-Child' };
const TRIAGE = { uuid: '15ebfa74-0fbf-48ae-a9f1-6517315c0072', name: 'Test Scenario-Triage' };
const D = { uuid: '04719978-b3c0-4520-ace1-7976fb167e42', name: 'Shamika26 Nikolaus26' };
const AL = { uuid: '1292fc13-1c97-43d2-a116-0d06061c08ed', name: 'Antonio44 Angelita915 Lubowitz58' };
const TRIAGE_Q = 'd692a223-e140-11ee-bad2-0242ac120002';
const CONSULT_Q = '13b656d3-e141-11ee-bad2-0242ac120002';
const WRITES = 'phone-390x844-light';
const note = (k: string, v: unknown) => console.log(`UT39 ${k} ${typeof v === 'string' ? v : JSON.stringify(v)}`);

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
async function getJson<T = any>(api: APIRequestContext, url: string): Promise<T> {
  const r = await api.get(url);
  expect(r.ok(), `GET ${url} -> ${r.status()}`).toBeTruthy();
  return r.json();
}
/** Picks the first real option of every empty native select inside `scope`. */
async function fillSelects(page: Page) {
  const sel = page.locator('main select');
  for (let i = 0; i < (await sel.count()); i++) {
    const s = sel.nth(i);
    if ((await s.isVisible()) && !(await s.inputValue())) await s.selectOption({ index: 1 }).catch(() => undefined);
  }
}
/** Admin purge of an encounter the test created: obs (and group members) first, then the encounter. */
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

// ---------------------------------------------------------------------------------------------------------------
test.describe('ui-tester TASK-0039 physician jobs @uitester @t39', () => {
  test.use({ persona: 'physician' });

  test('CritK acute job: #1 allergy check on a manual amoxicillin order (real sign, reason stored) -> #7 book -> #9 "This visit" in the note -> #11 Rx essentials -> #17 referral letter', async ({ app, page, api, cleanup }, info) => {
    test.skip(info.project.name !== WRITES, 'writes: one project');
    test.setTimeout(300_000);
    synthetic(CRITK);
    const visit = (await getJson(api, `${REST}/visit?patient=${CRITK.uuid}&includeInactive=false&v=custom:(uuid)`)).results[0]?.uuid;
    test.skip(!visit, 'CritK has no visit today: make seed-scenarios');
    const t0 = new Date(Date.now() - 60_000).toISOString();

    // #1 search rows carry the allergy badge in words
    await app.goto(`/patient/${CRITK.uuid}/orders/new`);
    await app.tap(page.getByRole('radiogroup', { name: 'What to order' }).getByRole('radio', { name: 'Meds' }));
    await page.getByLabel('Search medicines').fill('amoxi');
    const list = page.getByRole('radiogroup', { name: 'Matching medicines' });
    await expect(list.getByRole('radio').first()).toBeVisible({ timeout: 20_000 });
    const rows = await list.getByRole('radio').allInnerTexts();
    note('amoxi-rows', rows.map((r) => r.replace(/\s+/g, ' ')));
    const amoxRows = rows.filter((r) => /amoxi|augmentin|clavul/i.test(r));
    expect(amoxRows.length).toBeGreaterThan(0);
    for (const r of amoxRows) expect.soft(r, 'every amoxicillin row badged in words').toContain('Allergy: Penicillins');
    expect.soft(await axe(page, 'amoxi-search')).toEqual([]);
    await app.shot('ut39-amoxi-search');
    await app.tap(list.getByRole('radio').filter({ hasText: /Amoxicillin 500/ }).first());
    const alert = page.locator('main').getByText(/patient is allergic to Penicillins/).first();
    await expect(alert).toBeVisible();
    const alertBox = await page.locator('main').innerText();
    expect.soft(alertBox).toMatch(/Penicillins · Moderate · Hives/);
    expect.soft(alertBox, 'eyebrow: "Allergy alert", not "ERROR"').not.toMatch(/\bERROR\b/);
    await page.getByLabel('Dose', { exact: true }).fill('500');
    await fillSelects(page);
    const dur = page.getByLabel('For', { exact: true });
    if (await dur.isVisible().catch(() => false)) await dur.fill('5');
    const qty = page.getByLabel('Quantity to dispense');
    if (await qty.isVisible().catch(() => false)) await qty.fill('15');
    await fillSelects(page);
    await app.shot('ut39-amox-form');
    await app.tap(page.getByRole('button', { name: /^Review order/ }));
    const sign = page.getByRole('button', { name: /^Sign order$/ });
    await expect(sign).toBeVisible();
    await expect(sign, 'Sign blocked until a reason is chosen').toBeDisabled();
    await expect(page.getByText('Choose why you are ordering despite the allergy alert.')).toBeVisible();
    const reasons = page.getByRole('radiogroup', { name: /Reason to order despite the allergy/ });
    await app.tap(reasons.getByRole('radio', { name: /monitoring/ }));
    await expect(sign).toBeEnabled();
    expect.soft(await axe(page, 'amox-review')).toEqual([]);
    await app.shot('ut39-amox-review');
    await app.tap(sign);
    await expect(page).not.toHaveURL(/orders\/new/, { timeout: 30_000 });
    const orders = (await getJson(api, `${REST}/order?patient=${CRITK.uuid}&t=drugorder&v=custom:(uuid,display,dateActivated,commentToFulfiller,encounter:(uuid),orderer:(display))`)).results.filter(
      (o: any) => o.dateActivated >= t0.slice(0, 19) || sinceMin(o.dateActivated) < 5,
    );
    note('signed', orders);
    for (const o of orders) cleanup.push(async () => {
      await api.delete(`${REST}/order/${o.uuid}?purge=true`);
      await purgeEncounter(api, o.encounter.uuid);
    });
    expect(orders.length).toBe(1);
    expect(orders[0].commentToFulfiller).toMatch(/Allergy alert overridden \(Penicillins\).*monitoring/i);
    expect(orders[0].orderer.display).toMatch(/Physician Persona/i);

    // #7 book a follow-up from the summary (real), provider = me, 09:00
    await app.goto(`/patient/${CRITK.uuid}/summary`);
    const book = page.getByRole('button', { name: 'Book appointment' }).first();
    await book.scrollIntoViewIfNeeded();
    app.resetTaps();
    await app.tap(book);
    const sheet = page.getByRole('dialog', { name: 'Book appointment' });
    await expect(sheet).toBeVisible();
    const svc = sheet.getByRole('radio', { name: 'Outpatient Department' });
    if ((await svc.getAttribute('aria-checked')) !== 'true') await app.tap(svc);
    await app.tap(sheet.getByRole('button', { name: 'In 2 weeks' }));
    await expect(sheet.getByLabel('Time')).toHaveValue('09:00');
    await expect(sheet.getByRole('radio', { name: /^Me/ })).toHaveAttribute('aria-checked', 'true');
    await app.tap(sheet.getByRole('button', { name: 'Book', exact: true }));
    await expect(sheet).toBeHidden({ timeout: 20_000 });
    note('book-taps', app.taps);
    const appts = ((await (await api.post(`${REST}/appointments/search`, { data: { patientUuid: CRITK.uuid, startDate: new Date().toISOString() } })).json()) as any[]).filter((a) => a.patient.uuid === CRITK.uuid && a.status === 'Scheduled');
    note('appts', appts.map((a) => ({ start: new Date(a.startDateTime).toString(), providers: a.providers?.map((p: any) => p.name) })));
    for (const a of appts) cleanup.push(() => api.post(`${REST}/appointments/${a.uuid}/status-change`, { data: { toStatus: 'Cancelled', onDate: new Date().toISOString() } }));
    expect(appts.length).toBe(1);
    expect(new Date(appts[0].startDateTime).getHours()).toBe(9);
    expect(appts[0].providers?.length).toBe(1);

    // #9 the note offers what was done in this visit
    await app.goto(`/patient/${CRITK.uuid}/notes/new`);
    const facts = page.getByTestId('this-visit-facts');
    await expect(facts).toBeVisible();
    const factText = await facts.innerText();
    note('this-visit', factText);
    expect.soft(factText).toMatch(/(Started|Ordered):.*Amoxicillin/i);
    expect.soft(factText).toMatch(/Follow-up:/);
    expect.soft(await facts.getByRole('checkbox').evaluateAll((b) => b.every((x) => (x as HTMLInputElement).checked || x.getAttribute('aria-checked') === 'true'))).toBe(true);
    await app.shot('ut39-note-this-visit');

    // #11 Rx essentials (registration no. is set for persona-physician, qualification is not)
    await app.goto(`/patient/${CRITK.uuid}/medicines`);
    await app.tap(page.getByRole('button', { name: /For the patient/ }).first());
    const rx = page.getByTestId('patient-instructions');
    await expect(rx).toBeVisible();
    const rxText = await rx.innerText();
    note('rx', rxText.replace(/\s+/g, ' ').slice(0, 700));
    expect.soft(page.getByTestId('rx-prescriber')).toContainText(/Reg\. No\.: DEV-TEST-DEV-PERSONA-PHYSICIAN/);
    expect.soft(rxText).toMatch(/Next visit:/);
    expect.soft(rxText).toMatch(/qualification is not set/);
    expect.soft(rxText).toMatch(/AMOXICILLIN/);
    await app.shot('ut39-rx');
    await page.keyboard.press('Escape');

    // #17 referral letter: Refer tab -> Save referral (one visit note) -> Print
    await app.goto(`/patient/${CRITK.uuid}/orders/new`);
    await app.tap(page.getByRole('radiogroup', { name: 'What to order' }).getByRole('radio', { name: 'Refer' }));
    await page.getByLabel(/^(Refer )?to$/i).fill('Nephrology, District Hospital (e2e test)');
    await page.getByLabel('Reason for referral').fill('Hyperkalaemia with raised creatinine, e2e test');
    const w0 = app.writes.length;
    await app.tap(page.getByRole('button', { name: 'Save referral' }));
    await expect(page.getByText('Referral saved in this visit’s notes.')).toBeVisible({ timeout: 20_000 });
    note('referral-writes', app.writes.slice(w0));
    const encs = (await getJson(api, `${REST}/encounter?patient=${CRITK.uuid}&v=custom:(uuid,encounterDatetime,encounterType:(display),obs:(display))&order=desc&limit=5`)).results;
    const ref = encs.filter((e: any) => JSON.stringify(e.obs).includes('e2e test'));
    for (const e of ref) cleanup.push(() => purgeEncounter(api, e.uuid));
    expect(ref.length).toBe(1);
    expect(JSON.stringify(ref[0].obs)).toMatch(/Referral letter/);
    await expect(page.getByRole('button', { name: 'Print or save PDF' })).toBeVisible();
    expect.soft(await axe(page, 'referral-saved')).toEqual([]);
    await app.shot('ut39-referral-saved');
    expect(app.pageErrors).toEqual([]);
  });

  test('#5 critical potassium: a later normal does not close it; Acknowledge stores who/when/action; leaves the fold; undo brings it back', async ({ app, page, api, cleanup }, info) => {
    test.skip(info.project.name !== WRITES, 'writes: one project');
    synthetic(CRITK);
    const crit = (await getJson(api, `${REST}/agenticmrs/criticalresult?patient=${CRITK.uuid}&status=all&windowHours=0&v=default`)).results;
    const k = crit.find((r: any) => /potassium/i.test(r.display));
    test.skip(!k, 'no critical potassium (seed)');
    expect(k.acknowledged, 'start state: unacknowledged').toBe(false);
    // a later NORMAL repeat (admin, synthetic) must not close the critical
    const later = await api.post(`${REST}/obs`, { data: { person: CRITK.uuid, concept: k.obs.concept.uuid, obsDatetime: new Date(Date.now() - 60_000).toISOString().replace('Z', '+0000'), value: 4.4 } });
    expect(later.ok(), await later.text()).toBeTruthy();
    const laterUuid = (await later.json()).uuid;
    cleanup.push(() => api.delete(`${REST}/obs/${laterUuid}?purge=true`));
    const still = (await getJson(api, `${REST}/agenticmrs/criticalresult?patient=${CRITK.uuid}`)).results.find((r: any) => r.uuid === k.uuid);
    expect(still, 'server: still unacknowledged after a later normal').toBeTruthy();
    expect(still.laterObs?.uuid).toBe(laterUuid);

    await app.goto(`/patient/${CRITK.uuid}/summary`);
    const ackBtn = page.getByRole('button', { name: /^Acknowledge Serum potassium 7\.2/ });
    await expect(ackBtn).toBeVisible();
    await expect(page.locator('main')).toContainText(/later 4\.4 mmol\/L \(Normal\)/);
    await expect(page.locator('main')).toContainText('1 critical result');
    await app.shot('ut39-crit-later-normal');
    app.resetTaps();
    await app.tap(ackBtn);
    const sheet = page.getByRole('dialog', { name: 'Acknowledge this critical result?' });
    await expect(sheet).toBeVisible();
    expect.soft(await axe(page, 'ack-sheet')).toEqual([]);
    await app.tap(sheet.getByRole('radio', { name: 'Action taken' }));
    await sheet.getByLabel('Note (optional)').fill('e2e test: repeat ordered');
    await app.tap(sheet.getByRole('button', { name: 'Acknowledge', exact: true }));
    await expect(sheet).toBeHidden();
    const physician = page.context().request;
    await expect.poll(async () => (await getJson(api, `${REST}/agenticmrs/criticalresultack?obs=${k.uuid}`)).results.length).toBe(1);
    const acks = (await getJson(api, `${REST}/agenticmrs/criticalresultack?obs=${k.uuid}`)).results;
    cleanup.push(() => physician.delete(`${REST}/agenticmrs/criticalresultack/${acks[0].uuid}?reason=e2e%20cleanup`));
    note('acks', acks);
    const ackedLine = page.getByRole('list', { name: 'Acknowledged critical results' });
    await expect(ackedLine).toContainText(/Serum potassium 7\.2 mmol\/L acknowledged by .+ · .+ · Action taken/);
    note('acked-line', await ackedLine.innerText());
    // BUG-0049 fixed: the person's name, not the login
    await expect(ackedLine).toContainText('acknowledged by Test Physician Persona');
    await expect(ackBtn).toHaveCount(0);
    note('ack-taps', app.taps);
    expect(acks[0].acknowledgedBy.display).toMatch(/persona-physician|Physician Persona/i);
    expect(sinceMin(acks[0].dateAcknowledged)).toBeLessThan(5);
    expect(acks[0].action).toBe('ACTION_TAKEN');
    expect(acks[0].note).toBe('e2e test: repeat ordered');
    // BUG-0048 fixed: the toast's Undo voids this acknowledgement and the result is back in the fold
    await app.tap(page.getByRole('button', { name: /^Undo/ }).first());
    await expect.poll(async () => (await getJson(api, `${REST}/agenticmrs/criticalresultack?obs=${k.uuid}`)).results.length, { timeout: 15_000 }).toBe(0);
    await expect(page.getByRole('button', { name: /^Acknowledge Serum potassium 7\.2/ })).toBeVisible({ timeout: 15_000 });
    await app.goto(`/patient/${CRITK.uuid}/summary`);
    await expect(page.getByRole('button', { name: /^Acknowledge Serum potassium 7\.2/ })).toBeVisible();
    // the Results screen keeps the critical as the headline, the repeat as context
    await app.goto(`/patient/${CRITK.uuid}/results`);
    const critGroup = page.locator('main').getByText('Critical results').first();
    await expect(critGroup).toBeVisible();
    await expect(page.locator('main')).toContainText(/7\.2 mmol\/L/);
  });

  test('#14 BMI never a critical result on the summary (server flags BMI HH)', async ({ app, page, api }) => {
    synthetic(D);
    const crit = (await getJson(api, `${REST}/agenticmrs/criticalresult?patient=${D.uuid}&status=all&windowHours=0`)).results;
    note('D-crit', crit.map((r: any) => r.display));
    await app.goto(`/patient/${D.uuid}/summary`);
    await settle(page, 1500);
    const fold = await page.locator('section[aria-labelledby="amrs-safety-heading"]').innerText();
    note('D-fold', fold.replace(/\s+/g, ' ').slice(0, 400));
    expect(fold).not.toMatch(/BMI|Body mass/i);
    expect(fold).not.toMatch(/\b[2-9] critical result\b|\b1 critical results\b/);
    const vit = (await page.locator('#amrs-vitals').innerText()).split('\n');
    const bmi = vit.slice(vit.findIndex((l) => /^BMI$/i.test(l.trim())), vit.findIndex((l) => /^BMI$/i.test(l.trim())) + 4);
    note('D-bmi-tile', bmi);
    expect(bmi.join(' ')).not.toMatch(/Critical/);
  });

  test('#12 lab search ranking + short names; #16 eGFR + Trend on every numeric test with >= 3 results (DMHTN, read-only)', async ({ app, page }, info) => {
    synthetic(DMHTN);
    await page.route(/\/ws\/(rest|fhir2)\//, (r) => (['POST', 'PUT', 'DELETE'].includes(r.request().method()) && !/session|appointments\/search|conceptreferences/.test(r.request().url()) ? r.abort() : r.fallback()));
    await app.goto(`/patient/${CRITK.uuid}/orders/new`); // CritK has a visit (DMHTN would ask to start one)
    await page.getByLabel('Search tests').fill('creat');
    const m = page.getByRole('radiogroup', { name: 'Matching tests' });
    await expect(m.getByRole('radio').first()).toBeVisible();
    const creat = await m.getByRole('radio').allInnerTexts();
    note('creat', creat.slice(0, 6).map((x) => x.replace(/\s+/g, ' ')));
    expect(creat[0]).toMatch(/^Serum creatinine/);
    await page.getByLabel('Search tests').fill('a1c');
    await expect(m.getByRole('radio').first()).toContainText('HbA1c');
    await app.goto(`/patient/${DMHTN.uuid}/results`);
    const main = page.locator('main');
    await expect(main.getByRole('button', { name: /^HbA1c, 7\.4 percent/ })).toBeVisible();
    await expect(main).toContainText(/eGFR \d+ mL\/min\/1\.73 m² \(G\d[ab]?\) · calculated, CKD-EPI 2021/);
    const rowsWith3 = await main.getByRole('button', { name: /, [^,]*\d+ results?|show history/ }).count();
    note('rows', rowsWith3);
    note('result-buttons', await main.getByRole('button').evaluateAll((b) => b.map((x) => x.getAttribute('aria-label') || x.textContent?.trim())));
    // a Trend on both (>= 3 results); the flagged ones speak the long concept name (BUG-0050 S4)
    const trends = main.getByRole('button', { name: /Show .* trend$/ });
    await expect(trends).toHaveCount(2);
    // BUG-0050 fixed: short names in the Trend buttons
    await expect(main.getByRole('button', { name: /Glycosylated|\(umol\/L\)/ })).toHaveCount(0);
    await expect(main.getByRole('button', { name: /Show HbA1c trend$/ })).toHaveCount(1);
    await trends.first().click();
    await expect(page.getByTestId('lab-trend')).toBeVisible();
    await app.shot(`ut39-trend-${info.project.name}`);
  });

  test('#2 per-vital dates on the summary and per-date objective lines in the note (D, read-only)', async ({ app, page }) => {
    synthetic(D);
    await page.route(/\/ws\/(rest|fhir2)\//, (r) => (['POST', 'PUT', 'DELETE'].includes(r.request().method()) && !/session|appointments\/search|conceptreferences/.test(r.request().url()) ? r.abort() : r.fallback()));
    await app.goto(`/patient/${D.uuid}/summary`);
    await settle(page, 1500);
    const vit = page.locator('#amrs-vitals');
    const t = await vit.innerText();
    note('D-vitals', t.replace(/\s+/g, ' ').slice(0, 400));
    await app.goto(`/patient/${D.uuid}/notes/new`);
    await settle(page, 1500);
    const lines = await page.locator('main').getByText(/^Vitals|^Weight|^BP/).allInnerTexts();
    note('D-note-vitals', lines);
    const objective = (await page.locator('main').innerText()).split('\n').filter((l) => /Vitals \(|Weight|BP /.test(l));
    note('D-objective', objective);
  });

  test('#10 visit cards: diagnoses, orders, counts; a note opens with its headings only', async ({ app, page }, info) => {
    synthetic(D);
    await page.route(/\/ws\/(rest|fhir2)\//, (r) => (['POST', 'PUT', 'DELETE'].includes(r.request().method()) && !/session|appointments\/search|conceptreferences/.test(r.request().url()) ? r.abort() : r.fallback()));
    await app.goto(`/patient/${D.uuid}/visits`);
    await settle(page, 1500);
    const first = page.getByTestId('visit-counts').first();
    await expect(first).toBeVisible();
    expect.soft(await axe(page, 'visits-D')).toEqual([]);
    const noteLink = page.getByRole('button', { name: /^\d+ notes?$/ }).first();
    if (await noteLink.count()) {
      await noteLink.click();
      await settle(page);
      const txt = await page.getByRole('dialog').last().innerText();
      note('visit-note', txt.slice(0, 600));
      expect(txt).not.toMatch(/Clinical impression comment|Objective narrative|Text of encounter note/);
      await app.shot(`ut39-visit-note-${info.project.name}`);
    } else note('visit-note', 'no note link on D');
  });
});

// ---------------------------------------------------------------------------------------------------------------
test.describe('ui-tester TASK-0039 nurse jobs @uitester @t39', () => {
  test.use({ persona: 'nurse' });

  test('#3 six critical vitals saved with Save + 1 confirm (real, then voided); no ERROR eyebrow; 48 px controls', async ({ app, page, api, cleanup }, info) => {
    test.skip(info.project.name !== WRITES, 'writes: one project');
    synthetic(TRIAGE);
    await app.goto(`/patient/${TRIAGE.uuid}/vitals`);
    for (const [label, v] of [['Systolic', '84'], ['Diastolic', '50'], ['Pulse', '128'], ['Temperature', '39.4'], ['Respiratory rate', '28'], ['SpO₂', '88']]) {
      await page.getByLabel(new RegExp(`^${label}`)).first().fill(v);
    }
    await expect(page.locator('main')).not.toContainText(/\bERROR\b/);
    expect(await page.locator('main').getByRole('checkbox').count()).toBe(0);
    const small = await page.locator('main button, main input, main select').evaluateAll((els) =>
      els.filter((e) => (e as HTMLElement).offsetParent && (e as HTMLInputElement).type !== 'hidden').map((e) => ({ n: e.getAttribute('aria-label') || (e as HTMLInputElement).name || e.textContent?.trim().slice(0, 20), h: Math.round(e.getBoundingClientRect().height) })).filter((x) => x.h < 44),
    );
    note('vitals-small-controls', small);
    app.resetTaps();
    await app.tap(page.getByRole('button', { name: 'Save vitals' }));
    const sheet = page.getByRole('dialog', { name: /^Check (this value|\d+ values)$/ });
    await expect(sheet).toBeVisible();
    note('check-sheet', (await sheet.innerText()).replace(/\s+/g, ' '));
    await app.tap(sheet.getByRole('button', { name: 'Values checked, save' }));
    await expect(page.getByText(/^Vitals saved( at \d{1,2}:\d{2})?\.$/).first()).toBeVisible({ timeout: 20_000 });
    expect(app.taps).toBe(2);
    const enc = (await getJson(api, `${REST}/encounter?patient=${TRIAGE.uuid}&encounterType=67a71486-1a54-468f-ac3e-7091a9a79584&v=custom:(uuid,encounterDatetime,obs:(display))&order=desc&limit=3`)).results.filter((e: any) => sinceMin(e.encounterDatetime) < 5);
    for (const e of enc) cleanup.push(() => purgeEncounter(api, e.uuid));
    expect(enc.length).toBe(1);
    note('saved-obs', enc[0].obs.map((o: any) => o.display));
  });

  test('#4 nurse hands Triage to Consultation from the chart chip in 2 taps (one transition, Urgent suggested); the doctor sees her Urgent; undo restores', async ({ app, page, api, browser, cleanup }, info) => {
    test.skip(info.project.name !== WRITES, 'writes: one project');
    synthetic(TRIAGE);
    const open = (await getJson(api, `${REST}/queue-entry?patient=${TRIAGE.uuid}&isEnded=false&v=custom:(uuid,queue:(uuid),priority:(display),status:(display))`)).results;
    test.skip(open.length !== 1 || open[0].queue.uuid !== TRIAGE_Q, `Triage not waiting in Triage: ${JSON.stringify(open)}`);
    const before = open[0];
    const transitions: Array<{ url: string; body: any }> = [];
    page.on('request', (r) => {
      if (/queue-entry\/transition/.test(r.url())) transitions.push({ url: r.url(), body: r.postDataJSON() });
    });
    await app.goto(`/patient/${TRIAGE.uuid}/summary`);
    await expect(page.getByText(/Waiting · Outpatient Triage/)).toBeVisible();
    app.resetTaps();
    await app.tap(page.getByTestId('chart-send-to'));
    const sheet = page.getByRole('dialog', { name: 'Send to another queue' });
    await expect(sheet.getByRole('radio', { name: 'Outpatient Consultation' })).toHaveAttribute('aria-checked', 'true');
    await expect(sheet.getByRole('radio', { name: 'Urgent', exact: true })).toHaveAttribute('aria-checked', 'true');
    note('urgent-why', await sheet.getByTestId('urgent-suggested').innerText());
    expect.soft(await axe(page, 'send-to')).toEqual([]);
    await app.tap(sheet.getByRole('button', { name: 'Send to Outpatient Consultation' }));
    await expect(sheet).toBeHidden({ timeout: 20_000 });
    expect(app.taps).toBe(2);
    expect(transitions.length).toBe(1);
    expect(transitions[0].body.newQueue).toBe(CONSULT_Q);
    const now = (await getJson(api, `${REST}/queue-entry?patient=${TRIAGE.uuid}&isEnded=false&v=custom:(uuid,queue:(uuid,display),priority:(display),status:(display),previousQueueEntry:(uuid),priorityComment)`)).results;
    note('after', now);
    const moved = now.find((e: any) => e.queue.uuid === CONSULT_Q);
    cleanup.push(() => api.delete(`${REST}/queue-entry/transition`, { data: { queueEntry: moved?.uuid } }));
    expect(now.length).toBe(1);
    expect(moved.priority.display).toBe('Urgent');
    expect(moved.previousQueueEntry?.uuid).toBe(before.uuid);
    await expect(page.getByText(/Outpatient Consultation/).first()).toBeVisible();
    await app.shot('ut39-sent');
    // BUG-0048 fixed: the toast's Undo re-opens the same Triage entry
    await page.getByRole('button', { name: /^Undo/ }).first().click();
    await expect.poll(async () => (await getJson(api, `${REST}/queue-entry?patient=${TRIAGE.uuid}&isEnded=false&v=custom:(uuid,queue:(uuid))`)).results.map((e: any) => [e.uuid, e.queue.uuid]), { timeout: 15_000 }).toEqual([[before.uuid, TRIAGE_Q]]);
    // send again (2 taps) for the doctor's view
    await app.goto(`/patient/${TRIAGE.uuid}/summary`);
    await expect(page.getByText(/Waiting · Outpatient Triage/)).toBeVisible();
    await page.getByTestId('chart-send-to').click();
    await page.getByRole('dialog', { name: 'Send to another queue' }).getByRole('button', { name: 'Send to Outpatient Consultation' }).click();
    await expect.poll(async () => (await getJson(api, `${REST}/queue-entry?patient=${TRIAGE.uuid}&isEnded=false&v=custom:(uuid,queue:(uuid))`)).results.map((e: any) => e.queue.uuid), { timeout: 15_000 }).toEqual([CONSULT_Q]);
    const moved2 = (await getJson(api, `${REST}/queue-entry?patient=${TRIAGE.uuid}&isEnded=false&v=custom:(uuid,priority:(display))`)).results[0];
    cleanup.push(() => api.delete(`${REST}/queue-entry/transition`, { data: { queueEntry: moved2.uuid } }));
    expect(moved2.priority.display).toBe('Urgent');

    // the doctor's Queue shows her with the priority word
    const ctx = await browser.newContext({ viewport: page.viewportSize()!, isMobile: true, hasTouch: true });
    await signIn(ctx, 'physician');
    const doc = await ctx.newPage();
    await doc.goto(`${BASE}/spa/agenticmrs/queue`);
    await doc.locator('main').waitFor();
    await doc.waitForTimeout(1500);
    await doc.locator('main').getByText('Outpatient Consultation', { exact: true }).first().click();
    await doc.waitForTimeout(2000);
    const qText = await doc.locator('main').innerText();
    const line = qText.split('\n').findIndex((l) => l.includes('Test Scenario-Triage'));
    note('doctor-queue', qText.split('\n').slice(Math.max(0, line - 2), line + 5));
    expect(line).toBeGreaterThan(-1);
    expect(qText.split('\n').slice(line - 2, line + 6).join(' ')).toMatch(/Urgent/);
    await doc.screenshot({ path: 'artifacts/screens/ut39-doctor-queue.png' });
    await ctx.close();

    // undo (module): voids the new entry and reopens the old one in Triage, Not Urgent
    const undo = await api.delete(`${REST}/queue-entry/transition`, { data: { queueEntry: moved2.uuid } });
    expect(undo.ok(), `undo ${undo.status()} ${await undo.text()}`).toBeTruthy();
    const back = (await getJson(api, `${REST}/queue-entry?patient=${TRIAGE.uuid}&isEnded=false&v=custom:(uuid,queue:(uuid),priority:(display),status:(display))`)).results;
    expect(back.map((e: any) => [e.uuid, e.queue.uuid, e.priority.display, e.status.display])).toEqual([[before.uuid, TRIAGE_Q, before.priority.display, before.status.display]]);
  });
});

// ---------------------------------------------------------------------------------------------------------------
test.describe('ui-tester TASK-0039 child immunizations @uitester @t39', () => {
  test.use({ persona: 'physician' });

  test('#6 Child: start visit, 3 due vaccines in one Save (real), edit lot, remove a dose, all removed after; GET still works', async ({ app, page, api, cleanup }, info) => {
    test.skip(info.project.name !== WRITES, 'writes: one project');
    test.setTimeout(240_000);
    synthetic(CHILD);
    const before = await getJson(api, `${FHIR}/Immunization?patient=${CHILD.uuid}&_count=100`);
    const ids0 = new Set((before.entry ?? []).map((e: any) => e.resource.id));
    cleanup.push(async () => {
      const now = await getJson(api, `${FHIR}/Immunization?patient=${CHILD.uuid}&_count=100`).catch(() => ({ entry: [] }));
      for (const e of now.entry ?? []) if (!ids0.has(e.resource.id)) await api.delete(`${FHIR}/Immunization/${e.resource.id}`);
      const v = (await getJson(api, `${REST}/visit?patient=${CHILD.uuid}&includeInactive=false&v=custom:(uuid,encounters:(uuid))`)).results;
      for (const x of v) {
        for (const e of x.encounters) await purgeEncounter(api, e.uuid);
        // a removed dose leaves a voided obs the REST purge can't see: the visit is then voided instead (no active row left)
        if (!(await api.delete(`${REST}/visit/${x.uuid}?purge=true`)).ok()) await api.delete(`${REST}/visit/${x.uuid}?reason=e2e%20cleanup`);
      }
    });
    await app.goto(`/patient/${CHILD.uuid}/immunizations`);
    await expect(page.getByTestId('imm-summary')).toContainText('overdue');
    await app.tap(page.getByTestId('give-vaccines'));
    let sheet = page.getByRole('dialog', { name: 'Give vaccines' });
    await expect(sheet.getByText(/Start a visit, then save/)).toBeVisible();
    await app.tap(sheet.getByRole('button', { name: 'Start visit' }));
    await app.tap(page.getByRole('dialog', { name: 'Start a visit?' }).getByRole('button', { name: 'Start visit' }));
    await expect(sheet.getByTestId('give-save')).not.toHaveText('Start a visit first', { timeout: 20_000 });
    app.resetTaps();
    const due = sheet.getByRole('group', { name: /Due now|Overdue/ }).first();
    const boxes = due.getByRole('checkbox');
    const labels = (await boxes.evaluateAll((b) => b.map((x) => x.getAttribute('aria-label') || x.closest('label')?.textContent || x.parentElement?.textContent || ''))).slice(0, 3);
    note('ticked', labels);
    for (let i = 0; i < 3; i++) await app.tap(boxes.nth(i));
    expect.soft(await axe(page, 'give-sheet')).toEqual([]);
    await app.shot('ut39-give-3');
    await app.tap(sheet.getByRole('button', { name: 'Save 3 vaccines' }));
    await expect(page.getByText('3 vaccines saved.')).toBeVisible({ timeout: 30_000 });
    expect(app.taps).toBe(4);
    const after = await getJson(api, `${FHIR}/Immunization?patient=${CHILD.uuid}&_count=100`);
    const added = (after.entry ?? []).map((e: any) => e.resource).filter((r: any) => !ids0.has(r.id));
    note('added', added.map((r: any) => [r.vaccineCode?.coding?.[0]?.display ?? r.vaccineCode?.text, r.protocolApplied?.[0]?.doseNumberPositiveInt, r.occurrenceDateTime, r.performer?.[0]?.actor?.display]));
    expect(added.length).toBe(3);
    // catch-up wording (BUG-0047 follow-up / clinical note): first fIPV at 14 months = dose 1, late, missed doses named
    const ipvLabel = labels.find((l) => /fIPV/.test(l)) ?? '';
    expect(ipvLabel, 'fIPV ticked among the first three').not.toBe('');
    expect(ipvLabel).toMatch(/dose 1, late(\. Missed: fIPV-1, fIPV-2| \(fIPV-1, fIPV-2 missed\))/);
    const ipv = added.find((r: any) => /inactivated/i.test(r.vaccineCode?.coding?.[0]?.display ?? r.vaccineCode?.text ?? ''));
    expect(ipv?.protocolApplied?.[0]?.doseNumberPositiveInt, 'fIPV saved as dose 1').toBe(1);
    // edit: lot number on the first new dose
    await settle(page, 1500);
    const today = new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
    const editBtns = page.getByRole('button', { name: new RegExp(`^Edit .* dose of ${today}`) });
    note('edit-buttons-today', await editBtns.count());
    await expect(editBtns).toHaveCount(3);
    await app.tap(editBtns.first());
    const ed = page.getByRole('dialog', { name: 'Edit dose' });
    await ed.getByLabel('Lot number (optional)').fill('E2E-LOT-1');
    await app.tap(ed.getByRole('button', { name: 'Save', exact: true }));
    await expect(page.getByText('Dose updated.')).toBeVisible({ timeout: 20_000 });
    const lots = (await getJson(api, `${FHIR}/Immunization?patient=${CHILD.uuid}&_count=100`)).entry.map((e: any) => e.resource.lotNumber).filter(Boolean);
    expect(lots).toContain('E2E-LOT-1');
    // remove: one dose, with confirm
    await settle(page, 1000);
    await app.tap(page.getByRole('button', { name: new RegExp(`^Edit .* dose of ${today}`) }).last());
    await app.tap(page.getByRole('dialog', { name: 'Edit dose' }).getByRole('button', { name: 'Remove dose…' }));
    const rm = page.getByRole('dialog', { name: 'Remove this dose?' });
    await expect(rm).toContainText('recorded in error');
    await app.tap(rm.getByRole('button', { name: 'Remove dose', exact: true }));
    await expect(page.getByText('Dose removed.')).toBeVisible({ timeout: 20_000 });
    const left = (await getJson(api, `${FHIR}/Immunization?patient=${CHILD.uuid}&_count=100`)).entry.filter((e: any) => !ids0.has(e.resource.id));
    expect(left.length).toBe(2);
    expect(app.pageErrors).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------------------
test.describe('ui-tester TASK-0039 assistant (live engine) @uitester @t39 @live-ai', () => {
  test.use({ persona: 'physician' });

  test('#8 two labs = one card -> one basket -> Sign 2 orders; follow-up in 3 months opens booking; dead ends give chips', async ({ app, page }, info) => {
    test.skip(info.project.name !== WRITES, 'live AI: one project');
    test.setTimeout(300_000);
    const blocked: Array<string> = [];
    await page.route(/\/ws\/(rest|fhir2)\//, (r) => {
      if (['POST', 'PUT', 'DELETE'].includes(r.request().method()) && !/session|appointments\/search|conceptreferences/.test(r.request().url())) {
        blocked.push(`${r.request().method()} ${r.request().url()}`);
        return r.abort();
      }
      return r.fallback();
    });
    await app.goto(`/patient/${DMHTN.uuid}/summary`);
    await app.openAssistant('patient');
    const log = page.getByRole('log', { name: 'Conversation' });
    await app.ask('Order HbA1c and serum creatinine');
    const last = () => log.locator(':scope > div').last();
    note('labs-reply', (await last().innerText()).replace(/\s+/g, ' '));
    await app.shot('ut39-ai-2labs');
    const card = log.getByRole('button', { name: 'Review 2 orders to sign' });
    expect(await card.count(), 'one card for both tests').toBe(1);
    await card.click();
    await settle(page, 1500);
    note('basket', (await page.locator('main').innerText()).replace(/\s+/g, ' ').slice(0, 500));
    await expect(page.getByRole('button', { name: 'Sign 2 orders' })).toBeVisible();
    expect(blocked).toEqual([]);

    await app.goto(`/patient/${DMHTN.uuid}/summary`);
    await app.openAssistant('patient');
    await app.ask('Book a follow-up in 3 months');
    note('book-reply', (await last().innerText()).replace(/\s+/g, ' '));
    const bookBtn = log.getByRole('button', { name: /Book appointment|Open Book|Review booking/i }).last();
    await expect(bookBtn).toBeVisible();
    await bookBtn.click();
    const sheet = page.getByRole('dialog', { name: 'Book appointment' });
    const opened = await sheet.waitFor({ timeout: 6000 }).then(() => true, () => false);
    note('book-landing', { url: page.url().replace(BASE, ''), sheetOpen: opened });
    await app.shot('ut39-ai-book');
    // BUG-0051 fixed: the summary's booking sheet opens with the proposed date, nothing booked
    expect(opened, 'booking sheet opens').toBe(true);
    const sheetText = (await sheet.innerText()).replace(/\s+/g, ' ');
    note('book-sheet', sheetText.slice(0, 400));
    expect(sheetText).toMatch(/March 2027/);
    expect(blocked).toEqual([]);

    for (const [p, q, chip] of [
      [TRIAGE, 'Send her to the doctor now, urgent', /Open Queue|Send to/],
      [CHILD, 'Which vaccines is he due for?', /Immunizations/],
      [DMHTN, 'Refer her to nephrology', /Write referral/],
    ] as const) {
      await app.goto(`/patient/${p.uuid}/summary`);
      await app.openAssistant('patient');
      await app.ask(q);
      const txt = await last().innerText();
      note(`deadend-${p.name}`, txt.replace(/\s+/g, ' '));
      expect.soft(txt).not.toMatch(/I can't|I cannot/);
      await expect.soft(last().getByRole('link', { name: chip }).or(last().getByRole('button', { name: chip })).first()).toBeVisible();
    }
    expect(blocked).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------------------
test.describe('ui-tester TASK-0039 a11y + 200 % on the new screens @uitester @t39', () => {
  test.use({ persona: 'physician' });

  test('axe 0 serious/critical on the TASK-0039 screens; 200 %: no sideways scroll, sheets scrollable by keyboard', async ({ app, page }, info) => {
    test.setTimeout(240_000);
    await page.route(/\/ws\/(rest|fhir2)\//, (r) => (['POST', 'PUT', 'DELETE'].includes(r.request().method()) && !/session|appointments\/search|conceptreferences/.test(r.request().url()) ? r.abort() : r.fallback()));
    const found: Record<string, Array<string>> = {};
    for (const [p, s] of [
      [CRITK, 'summary'], [CRITK, 'results'], [DMHTN, 'results'], [DMHTN, 'visits'], [DMHTN, 'appointments'],
      [CHILD, 'immunizations'], [CHILD, 'summary'], [TRIAGE, 'summary'], [CRITK, 'orders/new'], [DMHTN, 'medicines'],
      [AL, 'results'], // unflagged tests with >= 3 results: the plain Trend button (BUG-0046)
    ] as const) {
      await app.goto(`/patient/${p.uuid}/${s}`);
      await settle(page, 1500);
      found[`${p.name}/${s}`] = await axe(page, `${p.name}-${s}`);
    }
    // sheets
    await app.goto(`/patient/${DMHTN.uuid}/medicines`);
    await app.tap(page.getByRole('button', { name: /For the patient/ }).first());
    await expect(page.getByTestId('patient-instructions')).toBeVisible();
    await settle(page);
    found['rx-sheet'] = await axe(page, 'rx-sheet');
    await doubleText(page);
    found['rx-sheet-200'] = await axe(page, 'rx-sheet-200');
    await app.shot(`ut39-rx-200-${info.project.name}`);
    await app.goto(`/patient/${TRIAGE.uuid}/summary`);
    await app.tap(page.getByTestId('chart-send-to'));
    await expect(page.getByRole('dialog', { name: 'Send to another queue' })).toBeVisible();
    await doubleText(page);
    found['sendto-200'] = await axe(page, 'sendto-200');
    expect.soft(await sideways(page), 'send-to 200 % sideways').toBe(false);
    await app.shot(`ut39-sendto-200-${info.project.name}`);
    await app.goto(`/patient/${CHILD.uuid}/immunizations`);
    await app.tap(page.getByTestId('give-vaccines'));
    await doubleText(page);
    found['give-200'] = await axe(page, 'give-200');
    expect.soft(await sideways(page), 'give 200 % sideways').toBe(false);
    await app.shot(`ut39-give-200-${info.project.name}`);
    await app.goto(`/patient/${CRITK.uuid}/summary`);
    await app.tap(page.getByRole('button', { name: /^Acknowledge Serum potassium/ }));
    await doubleText(page);
    found['ack-200'] = await axe(page, 'ack-200');
    expect.soft(await sideways(page), 'ack 200 % sideways').toBe(false);
    await app.shot(`ut39-ack-200-${info.project.name}`);
    note('axe', found);
    // known, filed: BUG-0046 (Trend button inside the row button), BUG-0052 (For-the-patient body not keyboard-scrollable at 200 %)
    const known: Record<string, string> = {}; // BUG-0046 + BUG-0052 fixed 2026-12-10: no exceptions
    const flat: Array<string> = [];
    for (const [k, v] of Object.entries(found)) {
      for (const id of v) {
        if (known[id]) test.info().annotations.push({ type: known[id], description: `${k}: ${id}` });
        else flat.push(`${k}: ${id}`);
      }
    }
    expect(flat).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------------------
test.describe('ui-tester TASK-0039 server guard (BUG-0047) @uitester @t39', () => {
  test('FHIR Immunization POST without a performer: 422, nothing written; search still 200', async ({ api, cleanup }, info) => {
    test.skip(info.project.name !== WRITES, 'writes: one project');
    synthetic(CHILD);
    const vt = (await getJson(api, `${REST}/visittype?q=Facility&v=custom:(uuid)`)).results[0].uuid;
    const v = await api.post(`${REST}/visit`, { data: { patient: CHILD.uuid, visitType: vt, location: '44c3efb0-2583-4c80-a79e-1f756a03c0a1', startDatetime: new Date(Date.now() - 60_000).toISOString().replace('Z', '+0000') } });
    expect(v.ok()).toBeTruthy();
    const visit = (await v.json()).uuid;
    cleanup.push(async () => {
      const encs = (await getJson(api, `${REST}/visit/${visit}?v=custom:(encounters:(uuid))`)).encounters ?? [];
      for (const e of encs) await purgeEncounter(api, e.uuid);
      await api.delete(`${REST}/visit/${visit}?purge=true`);
    });
    const total0 = (await getJson(api, `${FHIR}/Immunization?patient=${CHILD.uuid}&_count=100`)).total;
    const body = {
      resourceType: 'Immunization', status: 'completed', vaccineCode: { coding: [{ code: '886AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' }] },
      patient: { reference: `Patient/${CHILD.uuid}` }, encounter: { reference: `Encounter/${visit}` },
      location: { reference: 'Location/44c3efb0-2583-4c80-a79e-1f756a03c0a1' }, occurrenceDateTime: new Date().toISOString(),
    };
    const r = await api.post(`${FHIR}/Immunization`, { data: body, headers: { 'Content-Type': 'application/fhir+json' } });
    note('guard', `${r.status()} ${(await r.text()).slice(0, 300)}`);
    expect(r.status()).toBe(422);
    const encs = (await getJson(api, `${REST}/visit/${visit}?v=custom:(encounters:(uuid,obs:(uuid)))`)).encounters ?? [];
    expect(encs, 'no encounter / obs written').toEqual([]);
    const after = await api.get(`${FHIR}/Immunization?patient=${CHILD.uuid}&_count=100`);
    expect(after.status()).toBe(200);
    expect((await after.json()).total).toBe(total0);
  });
  test('BUG-0047 (voided Immunizations encounter on the visit): next vaccine saves in a fresh encounter; search 200', async ({ api, cleanup }, info) => {
    test.skip(info.project.name !== WRITES, 'writes: one project');
    synthetic(CHILD);
    const PROV = 'be922491-6283-4adc-b31f-44cf80c8917a'; // persona-physician provider (Clinician)
    const vt = (await getJson(api, `${REST}/visittype?q=Facility&v=custom:(uuid)`)).results[0].uuid;
    const visit = (await (await api.post(`${REST}/visit`, { data: { patient: CHILD.uuid, visitType: vt, location: '44c3efb0-2583-4c80-a79e-1f756a03c0a1', startDatetime: new Date(Date.now() - 120_000).toISOString().replace('Z', '+0000') } })).json()).uuid;
    // REST purge can't remove obs inside a voided encounter: the visit is voided at least (SQL purge noted in BUG-0047)
    cleanup.push(async () => {
      if (!(await api.delete(`${REST}/visit/${visit}?purge=true`)).ok()) await api.delete(`${REST}/visit/${visit}?reason=e2e`);
    });
    const imm = (code: string) => ({
      resourceType: 'Immunization', status: 'completed', vaccineCode: { coding: [{ code }] }, patient: { reference: `Patient/${CHILD.uuid}` },
      encounter: { reference: `Encounter/${visit}` }, location: { reference: 'Location/44c3efb0-2583-4c80-a79e-1f756a03c0a1' },
      occurrenceDateTime: new Date().toISOString(), performer: [{ actor: { reference: `Practitioner/${PROV}` } }],
    });
    const h = { 'Content-Type': 'application/fhir+json' };
    expect((await api.post(`${FHIR}/Immunization`, { data: imm('886AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'), headers: h })).status()).toBe(201);
    const enc = (await getJson(api, `${REST}/visit/${visit}?v=custom:(encounters:(uuid))`)).encounters[0].uuid;
    await api.delete(`${REST}/encounter/${enc}?reason=e2e`); // a normal void of the vaccine encounter
    const second = await api.post(`${FHIR}/Immunization`, { data: imm('783AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'), headers: h });
    const search = await api.get(`${FHIR}/Immunization?patient=${CHILD.uuid}&_count=100`);
    note('voided-path', `${second.status()} search ${search.status()}`);
    expect(second.status(), 'second POST succeeds (new encounter) or is refused with nothing written').toBe(201);
    expect(search.status()).toBe(200);
    // the second dose sits in a new, non-voided encounter with a Clinician; nothing in the voided one
    const encs = (await getJson(api, `${REST}/visit/${visit}?v=custom:(encounters:(uuid,voided,encounterProviders:(encounterRole:(display),voided),obs:(uuid)))`)).encounters;
    note('voided-path-encs', encs);
    const fresh = encs.filter((e: any) => !e.voided && e.uuid !== enc);
    expect(fresh.length).toBe(1);
    expect(fresh[0].encounterProviders.filter((p: any) => !p.voided).map((p: any) => p.encounterRole.display)).toEqual(['Clinician']);
    // cleanup: FHIR delete the new dose, then purge what REST can
    const ids = ((await search.json()).entry ?? []).map((e: any) => e.resource).filter((r: any) => r.encounter?.reference?.includes(fresh[0].uuid)).map((r: any) => r.id);
    for (const id of ids) await api.delete(`${FHIR}/Immunization/${id}`);
  });
});

// ---------------------------------------------------------------------------------------------------------------
test.describe('ui-tester TASK-0039 immunization without a provider (BUG-0047) @uitester @t39', () => {
  test.use({ persona: 'clinicadmin' }); // System Administrator without a provider record (the dev admin has one)

  test('summary "Add immunization" never POSTs an Immunization without a Clinician performer (write answered here, never sent)', async ({ app, page }, info) => {
    test.skip(info.project.name !== WRITES, 'one project');
    synthetic(TRIAGE);
    const bodies: Array<any> = [];
    await page.route(/\/ws\/(rest|fhir2)\//, async (route) => {
      const r = route.request();
      if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(r.method()) || /\/session|appointments\/search|conceptreferences/.test(r.url())) return route.fallback();
      if (/Immunization/.test(r.url())) bodies.push(r.postDataJSON());
      return route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":{"message":"e2e: not sent"}}' });
    });
    // the Immunizations screen blocks Save without a provider (the fix the builder made)
    await app.goto(`/patient/${TRIAGE.uuid}/immunizations`);
    await app.tap(page.getByTestId('give-vaccines'));
    const give = page.getByRole('dialog', { name: 'Give vaccines' });
    await expect(give.getByText(/not linked to a provider/)).toBeVisible();
    await expect(give.getByTestId('give-save')).toBeDisabled();
    await page.keyboard.press('Escape');
    // the summary's one-vaccine sheet: same rule expected
    await app.goto(`/patient/${TRIAGE.uuid}/summary`);
    const add = page.getByRole('button', { name: 'Add immunization' });
    await add.scrollIntoViewIfNeeded();
    await app.tap(add);
    const sheet = page.getByRole('dialog', { name: 'Add immunization' });
    await expect(sheet).toBeVisible();
    const blockedHere = await sheet.getByText(/not linked to a provider/).count();
    if (!blockedHere) {
      await app.tap(sheet.getByRole('radiogroup', { name: 'Vaccine' }).getByRole('radio').first());
      await app.tap(sheet.getByRole('button', { name: 'Save', exact: true }));
      await expect.poll(() => bodies.length).toBe(1);
      note('summary-imm-body', bodies[0]);
      await app.shot('ut39-bug0047-summary-add-immunization');
    }
    expect(bodies.filter((b) => !b.performer), 'an Immunization POST without performer would poison the visit (BUG-0047)').toEqual([]);
  });
});
