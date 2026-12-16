/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * Independent ui-tester review of TASK-0036 Lane B (adopted and extended from the author's smoke,
 * tests/e2e/artifacts/t36b-smoke/t36b-smoke.spec.ts). Every project (360x800 / 390x844, light / dark):
 *  writes: #10 readable rows, #3 Renew (REVISE, previousOrder, one POST, no write before Sign), #7 Change dose
 *          (Was / Now, old order stopped), Stop, #18 Past + Order again (NEW, same fields), #11 already active
 *          (never blocks, plain duplicate refusal), Renew from Medicines + summary (review only), #16 note +
 *          visit diagnosis (one encounter), S4 single "No reference range".
 *  reads:  #6 Results chips + "1 test", #8 trend includes the tapped value, #15 Allergies severity / reactions,
 *          #20 procedures absent, #10 Medicines "×2", #19 assistant read chips (no AI call, no write).
 * Plus axe (serious/critical = 0), 48 px hit areas, no sideways scroll, no page errors / console errors.
 * Synthea patients only; every order, encounter and allergy written is voided in cleanup and the active order list
 * is checked equal to before.
 */
import { AxeBuilder, BASE, REST, expect, test, type Locator, type Page } from '../fixtures';
import { assertSynthetic } from '../data';

const A = { uuid: '0ceb91f9-6246-44d9-a80c-503588e65f9d', name: 'Ramón841 Guillen740' }; // active visit
const B = { uuid: '1292fc13-1c97-43d2-a116-0d06061c08ed', name: 'Antonio44 Angelita915 Lubowitz58' }; // Acetaminophen twice in the past
const C = { uuid: '557d1efa-b28b-4fd4-a2d3-c884aab64546', name: 'Ernie189 Fletcher87 Tremblay80' }; // old flagged Haemoglobin, no visit
const CS = '6f0c9a92-6f24-11e3-af88-005056821db0';
const ACET = 'dfd36a48-1946-454c-bc04-8dc7cada7120'; // Acetaminophen 325 mg
const ORDER_ENC = '39da3525-afe4-45ff-8977-c53b7b359158';
const CLINICIAN = '240b26f9-dd88-4172-823d-4a8bfeb7841f';
const OTHER = '5622AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const MILD = '1498AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const SEVERE = '1500AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const ANAPHYLAXIS = '148888AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const HEADACHE = '139084AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const note = (kind: string, what: string) => console.log(`UT-NOTE ${kind} ${what}`);
const ENC_POST = /\/ws\/rest\/v1\/encounter(\?|$)/;

async function axe(page: Page, what: string) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  const bad = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect.soft(bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`), `axe on ${what}`).toEqual([]);
}

async function noSideways(page: Page, what: string) {
  const r = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, w: window.innerWidth }));
  expect.soft(r.sw, `${what}: sideways scroll`).toBeLessThanOrEqual(r.w + 1);
}

/** 48 px hit area (ADR 0008): box grown by an absolute ::after, clipped by overflow ancestors. */
async function hit48(l: Locator, what: string) {
  await l.scrollIntoViewIfNeeded();
  await l.click({ trial: true });
  const r = await l.evaluate((el) => {
    const target = (el.closest('label') as HTMLElement | null) ?? (el as HTMLElement);
    const b = target.getBoundingClientRect();
    let [top, bottom, left, right] = [b.top, b.bottom, b.left, b.right];
    const a = getComputedStyle(target, '::after');
    if (a.content !== 'none' && a.position === 'absolute') {
      const px = (v: string) => (v.endsWith('px') ? parseFloat(v) : NaN);
      const [t, bo, le, ri] = [px(a.top), px(a.bottom), px(a.left), px(a.right)];
      if (!isNaN(t)) top = Math.min(top, b.top + t);
      if (!isNaN(bo)) bottom = Math.max(bottom, b.bottom - bo);
      if (!isNaN(le)) left = Math.min(left, b.left + le);
      if (!isNaN(ri)) right = Math.max(right, b.right - ri);
    }
    for (let p = target.parentElement; p; p = p.parentElement) {
      const cs = getComputedStyle(p);
      const pb = p.getBoundingClientRect();
      if (/(hidden|auto|scroll|clip)/.test(cs.overflowY)) {
        top = Math.max(top, pb.top);
        bottom = Math.min(bottom, pb.bottom);
      }
      if (/(hidden|auto|scroll|clip)/.test(cs.overflowX)) {
        left = Math.max(left, Math.min(pb.left, b.left));
        right = Math.min(right, Math.max(pb.right, b.right));
      }
    }
    return { w: Math.round(right - left), h: Math.round(bottom - top), box: `${Math.round(b.width)}x${Math.round(b.height)}` };
  });
  note('hit', `${what}: visual ${r.box}, hit ${r.w}x${r.h}`);
  expect.soft(Math.min(r.w, r.h), `${what} (visual ${r.box}, hit ${r.w}x${r.h}): 48 px hit area`).toBeGreaterThanOrEqual(47.5);
}

/**
 * A summary Active-medicines action: inline button (Lane B build) or behind the row's "Actions for <name>" sheet
 * (Lane A section pattern, bundle b5849ac45de8 on). Returns the action button.
 */
async function summaryMedAction(page: Page, name: RegExp, medName: RegExp) {
  const meds = page.locator('#amrs-meds');
  await meds.scrollIntoViewIfNeeded();
  const inline = meds.getByRole('button', { name }).first();
  if (await inline.isVisible().catch(() => false)) return inline;
  await meds.getByRole('button', { name: new RegExp(`^Actions for ${medName.source}`) }).first().click();
  return page.getByRole('dialog').getByRole('button', { name }).first();
}

function errorsOf(app: { console: Array<string>; pageErrors: Array<string> }) {
  // the stock shell logs a few known non-app warnings as errors; we keep everything and report it
  return { page: app.pageErrors, console: app.console.filter((c) => c.startsWith('error')) };
}

test.describe('ui-tester TASK-0036 Lane B @uitester @t36b', () => {
  test.describe.configure({ timeout: 480_000 });

  test('orders: renew, change dose, stop, past + order again, already active, note with diagnosis', async ({ app, page, api, cleanup }, info) => {
    assertSynthetic(A);
    const tag = `UT36B ${info.project.name.slice(6)} ${Date.now().toString(36).slice(-4)}`;
    const bundle = /agenticmrs-esm-agenticmrs-ui-[0-9a-f]+/.exec(await (await api.get(`${BASE}/spa/importmap.json`)).text().catch(() => ''))?.[0];
    note('bundle', bundle ?? 'unknown');
    const activeOf = async () =>
      (await (await api.get(`${REST}/order?patient=${A.uuid}&careSetting=${CS}&status=ACTIVE&v=custom:(uuid)`)).json()).results.map((o: { uuid: string }) => o.uuid).sort();
    const activeBefore = await activeOf();
    const created: Array<string> = [];
    page.on('response', async (r) => {
      if (r.request().method() === 'POST' && ENC_POST.test(r.url()) && r.ok()) {
        const u = (await r.json().catch(() => ({})))?.uuid;
        if (u && !created.includes(u)) created.push(u);
      }
    });
    const bad: Array<string> = [];
    page.on('response', (r) => r.status() >= 400 && bad.push(`${r.status()} ${r.request().method()} ${r.url().replace(/\?.*$/, '')}`));
    cleanup.push(async () => {
      for (const e of [...created].reverse()) await api.delete(`${REST}/encounter/${e}?reason=ui-tester-t36b`);
      created.length = 0;
    });
    const encPosts = () => app.writes.filter((w) => w.method === 'POST' && ENC_POST.test(w.url));

    // ---- setup (admin REST): one active synthetic Acetaminophen order, 650 mg, 30 days ----
    const session = await (await api.get(`${REST}/session?v=custom:(user:(uuid))`)).json();
    const provider = (await (await api.get(`${REST}/provider?user=${session.user.uuid}&v=custom:(uuid)`)).json()).results[0].uuid;
    const visit = (await (await api.get(`${REST}/visit?patient=${A.uuid}&includeInactive=false&v=custom:(uuid)`)).json()).results[0]?.uuid;
    test.skip(!visit, 'patient A has no active visit (make seed-workflow)');
    const base = {
      type: 'drugorder', drug: ACET, dosingType: 'org.openmrs.SimpleDosingInstructions', dose: 650, doseUnits: '161553AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      route: '160240AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', frequency: '136ebdb7-e989-47cf-8ec6-4e8b2ffe0ab5', asNeeded: false, duration: 30,
      durationUnits: '1072AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', quantity: 90, quantityUnits: '1513AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', numRefills: 0, instructions: `${tag} after food`,
    };
    const r0 = await api.post(`${REST}/encounter`, {
      data: { patient: A.uuid, encounterType: ORDER_ENC, visit, encounterProviders: [{ provider, encounterRole: CLINICIAN }], obs: [], orders: [{ ...base, action: 'NEW', patient: A.uuid, careSetting: CS, orderer: provider }] },
    });
    expect(r0.ok(), await r0.text()).toBeTruthy();
    const setupEnc = await r0.json();
    created.push(setupEnc.uuid);
    const firstOrder = (await (await api.get(`${REST}/encounter/${setupEnc.uuid}?v=custom:(orders:(uuid))`)).json()).orders[0].uuid as string;
    const LINE = '650 mg · oral · thrice daily · 30 days';
    const rowOf = () => page.getByRole('listitem').filter({ hasText: `${tag} after food` }).first();

    // ---- #10 readable rows ----
    await app.goto(`/patient/${A.uuid}/orders`);
    await expect(rowOf().getByText(LINE)).toBeVisible();
    await expect(rowOf().getByText(`${tag} after food`)).toBeVisible();
    await expect(rowOf().getByText(/^Ordered by /)).toBeVisible();
    await expect(page.getByText(/\d\.0 Milligram|Milligram Oral|Thrice daily/)).toHaveCount(0);
    await expect(page.getByText('To change a dose, stop the order and place a new one.')).toHaveCount(0);
    // TASK-0038 #8: Renew + ⋮ on the row; Change dose and Stop in the shared ⋮ sheet
    for (const n of ['Renew Acetaminophen 325 mg', 'Actions for Acetaminophen 325 mg']) await hit48(rowOf().getByRole('button', { name: n }), n);
    // 360 px: how the row actions wrap
    const tops = await rowOf().evaluate((li) =>
      [...li.querySelectorAll('button')].map((b) => ({ t: (b.textContent ?? '').trim(), top: Math.round(b.getBoundingClientRect().top), left: Math.round(b.getBoundingClientRect().left) })),
    );
    note('row-actions', JSON.stringify(tops));
    await rowOf().evaluate((e) => e.scrollIntoView({ block: 'center' }));
    await app.shot(`ut36b-orders-row-${info.project.name}`);
    await axe(page, 'Orders (active)');
    await noSideways(page, 'Orders');

    // ---- #3 Renew: Review with the same values, Sign = one POST, REVISE + previousOrder ----
    app.resetTaps();
    const w0 = app.writes.length;
    await app.tap(rowOf().getByRole('button', { name: 'Renew Acetaminophen 325 mg' }));
    await expect(page.getByRole('heading', { name: 'Check before you sign' })).toBeVisible();
    await expect(page.getByText('Renews Acetaminophen 325 mg')).toBeVisible();
    await expect(page.getByText(LINE).first()).toBeVisible();
    await expect(page.getByText(/stops when you sign/).first()).toBeVisible();
    await app.shot(`ut36b-renew-review-${info.project.name}`);
    await axe(page, 'Renew review');
    await noSideways(page, 'Renew review');
    await hit48(page.getByRole('button', { name: 'Sign order' }), 'Sign order');
    expect(app.writes.length, 'no write before Sign').toBe(w0);
    let resp = page.waitForResponse((r) => ENC_POST.test(r.url()) && r.request().method() === 'POST');
    await app.tap(page.getByRole('button', { name: 'Sign order' }));
    const renewEnc = await (await resp).json();
    note('renew-taps', String(app.taps));
    expect(app.taps, 'Renew taps from the Orders list (budget 3)').toBeLessThanOrEqual(3);
    expect(encPosts(), 'one POST /encounter').toHaveLength(1);
    expect(app.writes.length - w0, 'only the encounter POST').toBe(1);
    const renewOrder = (await (await api.get(`${REST}/encounter/${renewEnc.uuid}?v=custom:(orders:(uuid,action,dose,duration,drug:(uuid),route:(uuid),frequency:(uuid),previousOrder:(uuid)))`)).json()).orders;
    note('renew-order', JSON.stringify(renewOrder));
    expect(renewOrder).toHaveLength(1);
    expect(renewOrder[0]).toMatchObject({ action: 'REVISE', dose: 650, duration: 30, drug: { uuid: ACET }, route: { uuid: base.route }, frequency: { uuid: base.frequency }, previousOrder: { uuid: firstOrder } });
    await expect(page.getByText('Order signed.').first()).toBeVisible();
    const afterRenew = await activeOf();
    expect(afterRenew, 'old order no longer active').not.toContain(firstOrder);
    expect(afterRenew).toContain(renewOrder[0].uuid);
    expect(afterRenew.length, 'exactly one active order replaces the old one').toBe(activeBefore.length + 1); // the set-up order, replaced by the renewal

    // ---- #7 Change dose: prefilled, Was / Now, one POST REVISE, old stopped ----
    await app.settle();
    await expect(rowOf().getByText(LINE)).toBeVisible();
    app.resetTaps();
    const w1 = app.writes.length;
    await app.tap(rowOf().getByRole('button', { name: 'Actions for Acetaminophen 325 mg' }));
    await app.tap(page.getByRole('dialog').getByRole('button', { name: 'Change dose of Acetaminophen 325 mg' }));
    const dose = page.getByLabel('Dose');
    await expect(dose).toHaveValue('650');
    await expect(dose).toBeFocused().catch(() => note('change-dose', 'Dose not focused'));
    await axe(page, 'Change dose form');
    await noSideways(page, 'Change dose form');
    await dose.fill('1000');
    await app.tap(page.getByRole('button', { name: 'Review order' }));
    await expect(page.getByText('Changes the dose of Acetaminophen 325 mg')).toBeVisible();
    const review = page.getByRole('main');
    await expect(review.getByText('Was', { exact: true })).toBeVisible();
    await expect(review.getByText('Now', { exact: true })).toBeVisible();
    await expect(review.getByText(LINE).first()).toBeVisible();
    await expect(review.getByText('1000 mg · oral · thrice daily · 30 days').first()).toBeVisible();
    await app.shot(`ut36b-change-review-${info.project.name}`);
    await axe(page, 'Change dose review');
    expect(app.writes.length, 'no write before Sign').toBe(w1);
    resp = page.waitForResponse((r) => ENC_POST.test(r.url()) && r.request().method() === 'POST');
    await app.tap(page.getByRole('button', { name: 'Sign order' }));
    const changeEnc = await (await resp).json();
    // ui-tester 2026-12-10: the app returns to the list only after the chart revalidates; wait for it before reloading
    const tSigned = Date.now();
    const formAfter = await page.locator('main').innerText().catch(() => '');
    await expect(page).toHaveURL(/\/orders$/, { timeout: 30_000 });
    note('change-sign-to-list-ms', String(Date.now() - tSigned));
    note('change-form-while-waiting', formAfter.replace(/\s+/g, ' ').slice(0, 200));
    note('change-taps', String(app.taps));
    expect(app.writes.length - w1).toBe(1);
    const changeOrder = (await (await api.get(`${REST}/encounter/${changeEnc.uuid}?v=custom:(orders:(uuid,action,dose,previousOrder:(uuid)))`)).json()).orders;
    expect(changeOrder).toHaveLength(1);
    expect(changeOrder[0]).toMatchObject({ action: 'REVISE', dose: 1000, previousOrder: { uuid: renewOrder[0].uuid } });
    expect((await (await api.get(`${REST}/order/${renewOrder[0].uuid}?v=custom:(dateStopped)`)).json()).dateStopped).toBeTruthy();
    await page.reload();
    await app.settle();
    await expect(rowOf().getByText('1000 mg · oral · thrice daily · 30 days')).toBeVisible();
    await expect(page.getByText(LINE)).toHaveCount(0);

    // ---- Stop the changed order (so Order again can place a NEW one) ----
    await app.tap(rowOf().getByRole('button', { name: /^Actions for / }));
    await app.tap(page.getByRole('dialog').getByRole('button', { name: /^Stop/ }));
    const stopSheet = page.getByRole('dialog', { name: 'Stop this order?' });
    await axe(page, 'Stop sheet');
    resp = page.waitForResponse((r) => ENC_POST.test(r.url()) && r.request().method() === 'POST');
    await app.tap(stopSheet.getByRole('button', { name: /^Stop/ }).last());
    await resp;
    await expect(page.getByText('Order stopped.').first()).toBeVisible();

    // ---- #18 Past segment: Replaced / Stopped, Order again = NEW, same fields ----
    await app.goto(`/patient/${A.uuid}/orders`);
    await app.tap(page.getByRole('radio', { name: /^Past/ }) /* TASK-0041 #12: "Past" + Show older */);
    await app.settle();
    await hit48(page.getByRole('radio', { name: /^Past/ }) /* TASK-0041 #12: "Past" + Show older */, 'Past segment');
    const pastRows = page.getByRole('listitem').filter({ hasText: `${tag} after food` });
    await expect(pastRows.filter({ hasText: /Replaced / }).first()).toBeVisible();
    await expect(pastRows.filter({ hasText: /Stopped / }).first()).toBeVisible();
    await app.shot(`ut36b-orders-past-${info.project.name}`);
    await axe(page, 'Orders (past)');
    await noSideways(page, 'Orders past');
    const again = pastRows.filter({ hasText: /Stopped / }).first().getByRole('button', { name: 'Order Acetaminophen 325 mg again' });
    await hit48(again, 'Order again');
    app.resetTaps();
    const w2 = app.writes.length;
    await app.tap(again);
    await expect(page.getByRole('heading', { name: 'Check before you sign' })).toBeVisible();
    await expect(page.getByText('1000 mg', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('30 Days', { exact: true }).first()).toBeVisible();
    await expect(page.getByText(`${tag} after food`).first()).toBeVisible();
    await expect(page.getByText(/^Renews |^Changes the dose/)).toHaveCount(0);
    await app.shot(`ut36b-again-review-${info.project.name}`);
    expect(app.writes.length).toBe(w2);
    resp = page.waitForResponse((r) => ENC_POST.test(r.url()) && r.request().method() === 'POST');
    await app.tap(page.getByRole('button', { name: 'Sign order' }));
    const againEnc = await (await resp).json();
    const againOrder = (await (await api.get(`${REST}/encounter/${againEnc.uuid}?v=custom:(orders:(uuid,action,dose,duration,instructions,previousOrder))`)).json()).orders;
    note('again-order', JSON.stringify(againOrder));
    expect(againOrder[0]).toMatchObject({ action: 'NEW', dose: 1000, duration: 30, instructions: `${tag} after food` });

    // ---- #11 already active: informs, never blocks; duplicate refusal in plain words ----
    await app.goto(`/patient/${A.uuid}/orders/new?kind=drug`);
    const w3 = app.writes.length;
    await page.getByLabel('Search medicines').fill('acetaminophen 325');
    await app.tap(page.getByRole('radio', { name: /^Acetaminophen 325 mg/ }).first());
    await expect(page.getByText('Already active', { exact: true })).toBeVisible();
    await expect(page.getByText(/is already active \(since .*\)\. Renew or change the dose instead\?/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Review order' })).toBeEnabled();
    expect(app.writes.length, 'already-active check writes nothing').toBe(w3);
    await app.shot(`ut36b-already-active-${info.project.name}`);
    await axe(page, 'New order with already-active note');
    await noSideways(page, 'New order');

    // ---- Renew from Medicines and from the summary: review only, no write ----
    await app.goto(`/patient/${A.uuid}/medicines`);
    await axe(page, 'Medicines (A)');
    await noSideways(page, 'Medicines (A)');
    await app.tap(page.getByRole('button', { name: 'Renew Acetaminophen 325 mg' }).first());
    await expect(page.getByText('Renews Acetaminophen 325 mg')).toBeVisible();
    await app.goto(`/patient/${A.uuid}/summary`);
    const sumRenew = await summaryMedAction(page, /^Renew Acetaminophen 325 mg/, /Acetaminophen 325 mg/);
    await hit48(sumRenew, 'Renew (summary)');
    await app.shot(`ut36b-summary-meds-${info.project.name}`);
    // tapping it: see the BUG-0033 test below
    expect(app.writes.length, 'renew entry points write nothing').toBe(w3);

    // ---- #16 note + visit diagnosis: one POST, note obs + diagnosis, in the active visit ----
    await app.goto(`/patient/${A.uuid}/notes/new`);
    await page.getByLabel('Assessment', { exact: true }).fill(`${tag}: BP raised today.`);
    await page.getByLabel('Search diagnoses').fill('hypertension');
    await app.tap(page.getByRole('radio', { name: /^Hypertension$/ }).first());
    const dxList = page.getByRole('list', { name: 'Diagnoses for this visit' });
    await expect(dxList.getByText('Primary')).toBeVisible();
    await expect(dxList.getByText('Provisional')).toBeVisible();
    await hit48(dxList.getByRole('button', { name: /Mark Hypertension confirmed/ }), 'Mark confirmed');
    await app.tap(dxList.getByRole('button', { name: /Mark Hypertension confirmed/ }));
    await expect(dxList.getByText('Confirmed', { exact: true })).toBeVisible();
    await dxList.scrollIntoViewIfNeeded();
    await app.shot(`ut36b-note-dx-${info.project.name}`);
    await axe(page, 'Note composer with diagnosis');
    await noSideways(page, 'Note composer');
    const w4 = app.writes.length;
    resp = page.waitForResponse((r) => ENC_POST.test(r.url()) && r.request().method() === 'POST');
    await app.tap(page.getByRole('button', { name: 'Save note' }));
    const noteEnc = await (await resp).json();
    await expect(page.getByText('Note saved.').first()).toBeVisible();
    expect(app.writes.length - w4, 'Save = one write').toBe(1);
    const ne = await (await api.get(`${REST}/encounter/${noteEnc.uuid}?v=custom:(visit:(uuid),obs:(uuid,value),diagnoses:(display,rank,certainty))`)).json();
    note('note-encounter', JSON.stringify(ne.diagnoses));
    expect(ne.visit?.uuid).toBe(visit);
    expect(ne.diagnoses).toEqual([expect.objectContaining({ display: 'Hypertension', rank: 1, certainty: 'CONFIRMED' })]);
    expect(JSON.stringify(ne.obs)).toContain(`${tag}: BP raised today.`);

    // ---- S4 (TASK-0034): "No reference range" said once on the typed-result sheet ----
    await app.goto(`/patient/${A.uuid}/results`);
    await app.tap(page.getByRole('button', { name: /^Add (a )?result$/ }).first());
    await app.tap(page.getByRole('dialog', { name: 'Add a result' }).getByRole('radio', { name: /Type the values/ }));
    const pick = page.getByRole('dialog', { name: 'Which test?' });
    await pick.getByRole('searchbox').fill('C-reactive');
    await app.tap(pick.getByRole('radio', { name: /^C-reactive protein/ }).last());
    const sheet = page.getByRole('dialog', { name: 'Results: C-reactive protein' });
    await expect(sheet.getByText('No reference range')).toHaveCount(1);
    await sheet.getByLabel(/C-reactive protein/).fill('3');
    await expect(sheet.getByText('No reference range')).toHaveCount(1);
    await app.shot(`ut36b-no-range-${info.project.name}`);
    await axe(page, 'typed-result sheet');
    await app.tap(sheet.getByRole('button', { name: 'Cancel' }));
    expect(app.writes.length, 'cancelled sheet writes nothing').toBe(w4 + 1);

    // ---- errors, cleanup, active list back to before ----
    const errs = errorsOf(app);
    note('errors', JSON.stringify(errs));
    note('http>=400', JSON.stringify(bad));
    expect.soft(errs.page).toEqual([]);
    expect.soft(errs.console).toEqual([]);
    expect.soft(bad).toEqual([]);
    for (const e of [...created].reverse()) expect((await api.delete(`${REST}/encounter/${e}?reason=ui-tester-t36b`)).status()).toBe(204);
    created.length = 0;
    expect(await activeOf(), 'active orders back to before').toEqual(activeBefore);
  });

  test('reads: results chips + trend, allergies, procedures, medicines ×2, assistant chips', async ({ app, page, api, cleanup }, info) => {
    assertSynthetic(B);
    assertSynthetic(C);
    const bad: Array<string> = [];
    page.on('response', (r) => r.status() >= 400 && bad.push(`${r.status()} ${r.request().method()} ${r.url().replace(/\?.*$/, '')}`));
    const procReq: Array<string> = [];
    const aiCalls: Array<string> = [];
    page.on('request', (r) => {
      if (r.url().includes('/Procedure')) procReq.push(r.url());
      if (/\/v1\/assist|ai-gateway/.test(r.url())) aiCalls.push(r.url());
    });

    // ---- #6 Results chips, "1 test", no "Showing n of n" ----
    await app.goto(`/patient/${C.uuid}/results`);
    const chips = page.getByRole('group', { name: 'Show' }).or(page.getByRole('radiogroup', { name: 'Show' })).first();
    const all = page.getByRole('button', { name: /^All tests/ });
    const fresh = page.getByRole('button', { name: /^New/ });
    const flagged = page.getByRole('button', { name: /^Flagged only/ });
    for (const [l, n] of [[all, 'All chip'], [fresh, 'New chip'], [flagged, 'Flagged chip']] as const) {
      await expect(l).toBeVisible();
      await hit48(l, n);
    }
    note('chips', JSON.stringify(await chips.textContent().catch(() => '')));
    await expect(all).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByText(/^1 tests$/)).toHaveCount(0);
    await expect(page.getByText('1 test', { exact: true }).first()).toBeVisible();
    await expect(page.getByText(/^Showing (\d+) of \1$/)).toHaveCount(0);
    await axe(page, 'Results (All)');
    await noSideways(page, 'Results');
    await app.tap(fresh);
    await expect(fresh).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByText(/^Results since the previous visit \(.*\), newest first\.$/)).toBeVisible();
    const newList = page.getByRole('list', { name: 'New' });
    await expect(newList).toBeVisible();
    const newText = (await newList.innerText()).replace(/\s+/g, ' ');
    note('new-list', newText.slice(0, 400));
    expect(newText, 'New excludes the Sep 2025 Haemoglobin (before the previous visit, 13 Jan 2026)').not.toMatch(/2 Sep 2025/);
    await app.shot(`ut36b-results-new-${info.project.name}`);
    await axe(page, 'Results (New)');
    await app.tap(flagged);
    await expect(flagged).toHaveAttribute('aria-pressed', 'true');
    await page.waitForTimeout(600); // chip colour transition
    note('chip-colours', JSON.stringify(await page.locator('[class*=chipText]').evaluateAll((els) => els.map((e) => { const b = e.closest('button')!; return [e.textContent, getComputedStyle(e).color, getComputedStyle(b).backgroundColor, b.getAttribute('aria-pressed')]; }))));
    await axe(page, 'Results (Flagged)');

    // ---- #8 trend includes the tapped value (2 Sep 2025), "Showing since", 48 px ----
    await app.tap(all);
    const trend = page.getByRole('button', { name: /Show Ha?emoglobin trend/ }).first();
    note('trend-buttons', JSON.stringify(await page.getByRole('button', { name: /trend/i }).evaluateAll((b) => b.map((x) => x.getAttribute('aria-label') ?? x.textContent))));
    await expect(trend).toBeVisible();
    await hit48(trend, 'Trend (Haemoglobin)');
    await app.tap(trend);
    const ts = page.getByTestId('lab-trend');
    await expect(ts).toBeVisible();
    await expect(ts.getByText(/2 Sep 2025/).first()).toBeVisible();
    await expect(ts.getByText(/^Showing since [A-Z][a-z]{2} 2025$/)).toBeVisible();
    await expect(page.getByText(/No results for .* in the last/)).toHaveCount(0);
    await expect(ts.getByRole('button', { name: /Show all/i })).toHaveCount(0).catch(() => note('trend', 'Show all present'));
    await app.shot(`ut36b-trend-${info.project.name}`);
    await axe(page, 'Trend sheet');
    await page.keyboard.press('Escape');

    // ---- #15 Allergies: severe first, severity word, reactions (synthetic free-text allergens, removed after) ----
    const mk = async (name: string, sev: string, reaction: string) => {
      const r = await api.post(`${REST}/patient/${C.uuid}/allergy`, {
        data: { allergen: { allergenType: 'DRUG', codedAllergen: { uuid: OTHER }, nonCodedAllergen: name }, severity: { uuid: sev }, reactions: [{ reaction: { uuid: reaction } }], comment: 'UT36B synthetic' },
      });
      expect(r.ok(), await r.text()).toBeTruthy();
      const u = (await r.json()).uuid;
      cleanup.push(() => api.delete(`${REST}/patient/${C.uuid}/allergy/${u}`));
    };
    const stamp = Date.now().toString(36).slice(-4);
    await mk(`Zzut mild ${stamp}`, MILD, HEADACHE);
    await mk(`Zzut severe ${stamp}`, SEVERE, ANAPHYLAXIS);
    await app.goto(`/patient/${C.uuid}/allergies`);
    const rows = page.getByRole('list', { name: 'Allergies' }).getByRole('listitem');
    await expect(rows.first()).toContainText(`Zzut severe ${stamp}`);
    await expect(rows.first()).toContainText('Severe reaction');
    await expect(rows.first()).toContainText('Reactions: Anaphylaxis');
    const mildRow = rows.filter({ hasText: `Zzut mild ${stamp}` });
    await expect(mildRow).toContainText('Mild');
    await expect(mildRow).toContainText('Reactions: Headache');
    await expect(rows.filter({ hasText: 'Bee stings' })).toContainText('Severity not recorded');
    const sevAria = await rows.first().locator('[aria-label]').first().getAttribute('aria-label').catch(() => null);
    note('allergy-aria', String(sevAria));
    await app.shot(`ut36b-allergies-${info.project.name}`);
    await axe(page, 'Allergies');
    await noSideways(page, 'Allergies');

    // ---- #20 Procedures absent cleanly ----
    await app.goto(`/patient/${C.uuid}/problems`);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByRole('list', { name: 'Procedures' })).toHaveCount(0);
    await expect(page.getByText(/Procedures/)).toHaveCount(0);
    expect(procReq, 'no Procedure request').toEqual([]);
    await axe(page, 'Problems');

    // ---- #10 Medicines: one "Acetaminophen ×2" row for B ----
    await app.goto(`/patient/${B.uuid}/medicines`);
    const acet = page.getByRole('listitem').filter({ hasText: /^Acetaminophen/ });
    note('b-medicines', JSON.stringify(await page.getByRole('main').innerText().then((t) => t.replace(/\s+/g, ' ').slice(0, 500))));
    await expect(acet).toHaveCount(1);
    await expect(acet.getByText(/Ordered 2 times/)).toBeVisible(); // TASK-0038 #13: meta text, not a "×2" badge
    await expect(page.getByText(/\d\.0 Milligram|Milligram Oral|Thrice daily/)).toHaveCount(0);
    await hit48(acet.getByRole('button', { name: /^Order .* again$/ }), 'Order again (Medicines)');
    await app.shot(`ut36b-medicines-${info.project.name}`);
    await axe(page, 'Medicines (B)');
    await noSideways(page, 'Medicines (B)');

    // ---- #19 assistant read chips: only in a chart, open filtered Results, no AI call, no write ----
    const w0 = app.writes.length;
    await app.goto('/home');
    await app.openAssistant('main');
    await expect(page.getByRole('button', { name: 'New since the last visit' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Review the latest labs' })).toHaveCount(0);
    await app.goto(`/patient/${C.uuid}/summary`);
    await app.openAssistant('patient');
    const c1 = page.getByRole('button', { name: 'New since the last visit' });
    const c2 = page.getByRole('button', { name: 'Review the latest labs' });
    await expect(c1).toBeVisible();
    await expect(c2).toBeVisible();
    // 48 px of the suggestion chips: see the BUG-0034 test below
    await app.shot(`ut36b-assistant-chips-${info.project.name}`);
    await axe(page, 'Assistant sheet (chart)');
    await app.tap(c1);
    await expect(page).toHaveURL(new RegExp(`/patient/${C.uuid}/results\\?new=1`));
    await expect(page.getByRole('button', { name: /^New/ })).toHaveAttribute('aria-pressed', 'true');
    await app.goto(`/patient/${C.uuid}/summary`);
    await app.openAssistant('patient');
    await app.tap(page.getByRole('button', { name: 'Review the latest labs' }));
    await expect(page).toHaveURL(new RegExp(`/patient/${C.uuid}/results\\?flagged=1`));
    await expect(page.getByRole('button', { name: /^Flagged only/ })).toHaveAttribute('aria-pressed', 'true');
    expect(app.writes.length, 'chips write nothing').toBe(w0);
    expect(aiCalls, 'chips call no AI').toEqual([]);

    const errs = errorsOf(app);
    note('errors', JSON.stringify(errs));
    note('http>=400', JSON.stringify(bad));
    expect.soft(errs.page).toEqual([]);
    expect.soft(errs.console).toEqual([]);
    expect.soft(bad).toEqual([]);
  });

  // BUG-0033 (fixed, verified by ui-tester 2026-12-07): phone links built with phonePatientPath ('${openmrsSpaBase}agenticmrs/…') lose the slash after "spa"
  // because the framework's interpolateUrl trims the trailing slash of openmrsSpaBase -> /openmrs/spaagenticmrs/… (blank page).
  test('summary Renew / Change dose and the compact banner stay in the phone app @bug0033', async ({ app, page, api }) => {
    assertSynthetic(A);
    const active = (await (await api.get(`${REST}/order?patient=${A.uuid}&careSetting=${CS}&status=ACTIVE&v=default`)).json()).results.filter((o: { type: string }) => o.type === 'drugorder');
    test.skip(!active.length, 'patient A has no active medicine');
    await app.goto(`/patient/${A.uuid}/summary`);
    await app.tap(await summaryMedAction(page, /^Renew /, /\S/));
    await page.waitForTimeout(2_000);
    note('bug0033-url', page.url());
    await app.shot('bug0033-summary-renew-blank');
    await expect(page).toHaveURL(/\/spa\/agenticmrs\/patient\/[^/]+\/orders\/new\?renew=/, { timeout: 5_000 });
    await expect(page.getByRole('heading', { name: 'Check before you sign' })).toBeVisible();
    await app.goto(`/patient/${A.uuid}/summary`);
    await app.tap(await summaryMedAction(page, /^Change dose of /, /\S/));
    await expect(page).toHaveURL(/\/spa\/agenticmrs\/patient\/[^/]+\/orders\/new\?change=/, { timeout: 5_000 });
    for (const screen of ['summary', 'orders', 'medicines', 'allergies']) {
      await app.goto(`/patient/${A.uuid}/${screen}`);
      const broken = await page.evaluate(() => [...document.querySelectorAll('a[href]')].map((a) => a.getAttribute('href')!).filter((h) => /\/spa[a-z]/.test(h)));
      expect.soft(broken, `${screen}: hrefs without the slash after /spa`).toEqual([]);
    }
    expect(app.writes).toEqual([]);
  });

  // BUG-0034 (fixed, verified by ui-tester 2026-12-07): the assistant suggestion chips (incl. the two new read chips) have a 36 px hit height: the chip's ::after
  // (inset -6px) is clipped by the horizontally scrolling group (overflow-x auto forces overflow-y auto).
  test('assistant suggestion chips have a 48 px hit area @bug0034', async ({ app, page }) => {
    assertSynthetic(C);
    await app.goto(`/patient/${C.uuid}/summary`);
    await app.openAssistant('patient');
    await page.waitForTimeout(1_000); // sheet slide-in
    for (const n of ['New since the last visit', 'Review the latest labs']) {
      const chip = page.getByRole('button', { name: n });
      await hit48(chip, `assistant chip ${n}`);
      // probe at the chip's horizontal centre after scrolling THIS chip into view (the chip row scrolls sideways at
      // 360 px, so a fixed left offset can land outside the row once another chip was scrolled into view)
      await chip.scrollIntoViewIfNeeded();
      const r = await chip.evaluate((b) => {
        const x = b.getBoundingClientRect();
        const cx = x.left + x.width / 2;
        const at = (y: number) => b.contains(document.elementFromPoint(cx, y));
        return { above: at(x.top - 4), below: at(x.bottom + 4), centreX: Math.round(cx) };
      });
      note('bug0034-probe', `${n}: ${JSON.stringify(r)}`);
      expect.soft({ above: r.above, below: r.below }, `${n}: a tap 4 px above / below the chip still lands on it`).toEqual({ above: true, below: true });
    }
  });
});
