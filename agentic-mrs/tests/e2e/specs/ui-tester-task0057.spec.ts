/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * TASK-0057 (ui-tester, 2026-12-17): owner condition "the ui-tester re-runs every persona journey before the change is
 * kept". The journeys themselves run in ui-tester-personas.spec.ts (non-clinicians), ui-tester-full-visit.spec.ts
 * (physician + the hand-offs) and 12-personas.spec.ts (landing). This spec adds the humanizer handoff checks:
 *   A. per persona, on one fresh synthetic patient ("Una Zzps<base36>7", active visit, one STAT WBC order): which write
 *      buttons are shown / hidden (shell/button-privileges.ts, TASK-0057 handoff list) on the summary, /register,
 *      /patient/:p/vitals, /patient/:p/orders/new, /lab, /patient/:p/results; summary reads refused by role show
 *      "Not available for your role." and never "didn't load".
 *   B. a Save the server refuses for lack of a privilege keeps the entries and says "You don't have access to …".
 *      The phone hides every button the session cannot use, so a refused Save cannot be reached by a normal tap. To get a
 *      GENUINE server 403 (body = the server's own "Privileges required: …"), the test replays the phone's save request
 *      as persona-cashier (separate cookie-less request context, Basic auth) and hands that real response back to the
 *      page. Nothing else is mocked; the refused request writes nothing.
 * Env: T57_PREFIX (default Zzps), T57_OUT (default ut-personas2-results). Run with --project=phone-390x844-light.
 * Everything created is voided at the end (and a search for the prefix must come back empty).
 */
import * as fs from 'fs';
import * as path from 'path';
import { request as pwRequest } from '@playwright/test';
import { ARTIFACTS, BASE, FHIR, LOCATION, REST, SPA, credentials, expect, signIn, test, type APIRequestContext, type Browser, type Page } from '../fixtures';
import { assertSynthetic } from '../data';

const PREFIX = process.env.T57_PREFIX ?? 'Zzps';
const OUT = path.join(ARTIFACTS, process.env.T57_OUT ?? 'ut-personas2-results');
const LOG = path.join(OUT, 'task0057.jsonl');
const RUN = new Date().toISOString().slice(0, 19);
const IDGEN_SOURCE = '8549f706-7e85-4c1d-9424-217d50a2988b';
const OPENMRS_ID = '05a29f94-c0ed-11e2-94be-8c13b969e334';
const FACILITY_VISIT = '7b0f5697-27e3-40c4-8bae-f4049abfb4ed';
const ORDER_ET = '39da3525-afe4-45ff-8977-c53b7b359158';
const CLINICIAN_ROLE = '240b26f9-dd88-4172-823d-4a8bfeb7841f';
const OUTPATIENT = '6f0c9a92-6f24-11e3-af88-005056821db0';
const WBC_CONCEPT = '678AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const WBC = 'White blood cells';

const VP = { width: 390, height: 844 };

function log(row: Record<string, unknown>) {
  fs.mkdirSync(OUT, { recursive: true });
  fs.appendFileSync(LOG, JSON.stringify({ run: RUN, at: new Date().toISOString(), ...row }) + '\n');
}

async function j(api: APIRequestContext, u: string) {
  const r = await api.get(u);
  try {
    return JSON.parse(await r.text());
  } catch {
    return {};
  }
}

async function phone(browser: Browser, persona: string) {
  const ctx = await browser.newContext({ viewport: VP, isMobile: true, hasTouch: true, deviceScaleFactor: 2, colorScheme: 'light', locale: 'en-US', serviceWorkers: 'block' });
  await ctx.addInitScript(() => {
    try {
      window.localStorage.setItem('agenticmrs.theme', 'light');
    } catch {
      /* storage off */
    }
  });
  const sess = await signIn(ctx, persona, LOCATION);
  const page = await ctx.newPage();
  const errors: Array<string> = [];
  page.on('pageerror', (e) => errors.push(e.message));
  return { ctx, page, errors, privilegeCount: (sess.user?.privileges ?? []).length as number, roles: (sess.user?.roles ?? []).map((r: { display: string }) => r.display) as Array<string> };
}

async function go(page: Page, p: string) {
  await page.goto(`${SPA}${p}`);
  await page.locator('[data-amrs-shell-root], main').first().waitFor({ timeout: 30_000 });
  await page.waitForFunction(() => !document.querySelector('[data-testid="skeleton-list"], [data-testid="skeleton-tiles"]'), undefined, { timeout: 20_000 }).catch(() => undefined);
  await page.waitForTimeout(1500);
}

/** Scrolls the whole screen (lazy sections load near the viewport), then returns every visible button / link name. */
async function controls(page: Page) {
  for (let i = 0; i < 8; i++) {
    await page.mouse.wheel(0, 900);
    await page.waitForTimeout(500);
  }
  await page.waitForTimeout(1500);
  const names = await page.evaluate(() => {
    const out: Array<string> = [];
    document.querySelectorAll('button, a[href], [role=button], [role=link]').forEach((el) => {
      const s = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      if (!(r.width > 0 && r.height > 0) || s.visibility === 'hidden' || s.display === 'none' || el.closest('[aria-hidden="true"], [inert]')) return;
      const n = (el.getAttribute('aria-label') || (el as HTMLElement).innerText || '').replace(/\s+/g, ' ').trim();
      if (n) out.push(n);
    });
    return out;
  });
  const text = await page.locator('body').innerText();
  return {
    names: [...new Set(names)],
    notAvailable: (text.match(/Not available for your role\./g) ?? []).length,
    didntLoad: (text.match(/didn't load/g) ?? []).length,
    didntLoadLines: [...new Set(text.match(/[^\n]*didn't load[^\n]*/g) ?? [])],
    accessLines: [...new Set(text.match(/You don't have access to[^.\n]*\./g) ?? [])],
  };
}

const has = (names: Array<string>, re: RegExp) => names.some((n) => re.test(n));

interface Expect {
  show: Record<string, RegExp>;
  hide: Record<string, RegExp>;
}

// Labels from the screens (t() defaults); ids from shell/button-privileges.ts; who may: TASK-0057 effective sets.
const L = {
  'medicine.add': /^Add medicine/,
  'order.new (labs)': /^Order a lab/,
  'diagnosis.add': /^Add diagnoses/,
  'vitals.record': /^Record vitals/,
  'note.write': /^Write( note)?$/,
  'immunization.add': /^Add immunization/,
  'allergy.add': /^(Record allergies|Add allergy)/,
  'queue.add': /^Add to queue/,
  'visit.end': /^Finish visit/,
  'record.add': /^Add record/,
  'carePlan.add': /^Add care plan/,
  'family.link': /^Link family member/,
  'episode.start': /^Start (episode|a new episode)/,
  'checkout': /^Checkout$/,
};
const pick = (keys: Array<keyof typeof L>) => Object.fromEntries(keys.map((k) => [k, L[k]]));

const SUMMARY: Record<string, Expect> = {
  physician: { show: pick(['medicine.add', 'order.new (labs)', 'diagnosis.add', 'vitals.record', 'note.write', 'immunization.add', 'queue.add', 'visit.end']), hide: {} },
  nurse: { show: pick(['vitals.record', 'note.write', 'immunization.add', 'queue.add', 'visit.end']), hide: pick(['medicine.add', 'order.new (labs)', 'diagnosis.add']) },
  therapist: { show: pick(['note.write', 'vitals.record', 'immunization.add', 'visit.end']), hide: pick(['medicine.add', 'order.new (labs)', 'diagnosis.add', 'allergy.add', 'queue.add', 'carePlan.add', 'family.link', 'episode.start']) },
  frontdesk: {
    show: pick(['queue.add', 'visit.end']),
    hide: pick(['medicine.add', 'order.new (labs)', 'diagnosis.add', 'vitals.record', 'note.write', 'immunization.add', 'allergy.add', 'record.add', 'carePlan.add', 'episode.start']),
  },
  cashier: {
    show: {},
    hide: pick(['medicine.add', 'order.new (labs)', 'diagnosis.add', 'vitals.record', 'note.write', 'immunization.add', 'allergy.add', 'queue.add', 'visit.end', 'record.add', 'carePlan.add', 'family.link', 'episode.start']),
  },
};

// ---------------- setup / cleanup (admin REST, synthetic prefix only) ----------------
async function makePatient(api: APIRequestContext, family: string) {
  const oid = (await (await api.post(`${REST}/idgen/identifiersource/${IDGEN_SOURCE}/identifier`, { data: {} })).json()).identifier;
  const pr = await api.post(`${REST}/patient`, {
    data: {
      person: { names: [{ givenName: 'Una', familyName: family }], gender: 'F', birthdate: '1979-05-04' },
      identifiers: [{ identifier: oid, identifierType: OPENMRS_ID, location: LOCATION, preferred: true }],
    },
  });
  expect(pr.ok(), `patient ${pr.status()}`).toBeTruthy();
  const uuid = (await pr.json()).uuid as string;
  const v = await api.post(`${REST}/visit`, { data: { patient: uuid, visitType: FACILITY_VISIT, location: LOCATION, startDatetime: new Date(Date.now() - 60_000).toISOString().replace('Z', '+0000') } });
  expect(v.ok(), `visit ${v.status()}`).toBeTruthy();
  const visit = (await v.json()).uuid as string;
  const s = await j(api, `${REST}/session?v=custom:(user:(uuid))`);
  const provider = (await j(api, `${REST}/provider?user=${s.user.uuid}&v=custom:(uuid)`)).results[0].uuid as string;
  const e = await api.post(`${REST}/encounter`, {
    data: {
      patient: uuid, encounterType: ORDER_ET, location: LOCATION, visit,
      encounterProviders: [{ provider, encounterRole: CLINICIAN_ROLE }],
      orders: [{ type: 'testorder', patient: uuid, concept: WBC_CONCEPT, careSetting: OUTPATIENT, orderer: provider, urgency: 'STAT' }],
    },
  });
  expect(e.ok(), `order encounter ${e.status()}`).toBeTruthy();
  return uuid;
}

async function voidPatient(api: APIRequestContext, uuid: string): Promise<Array<string>> {
  const done: Array<string> = [];
  const p = await j(api, `${REST}/patient/${uuid}?v=custom:(person:(display))`);
  if (!/\d/.test(p?.person?.display ?? '') || !(p.person.display as string).includes(PREFIX)) return [`refused: ${p?.person?.display} is not a ${PREFIX} test patient`];
  for (const e of (await j(api, `${REST}/queue-entry?isEnded=false&patient=${uuid}&v=custom:(uuid)`)).results ?? []) {
    done.push(`end queue ${(await api.post(`${REST}/queue-entry/${e.uuid}`, { data: { endedAt: new Date().toISOString() } })).status()}`);
  }
  const appts = await (await api.post(`${REST}/appointments/search`, { data: { patientUuid: uuid, startDate: new Date(Date.now() - 86400_000).toISOString() } })).json().catch(() => []);
  for (const a of Array.isArray(appts) ? appts : []) {
    if (a.status !== 'Cancelled') done.push(`cancel appt ${(await api.post(`${REST}/appointments/${a.uuid}/status-change`, { data: { toStatus: 'Cancelled', onDate: new Date().toISOString() } })).status()}`);
  }
  for (const a of (await j(api, `${REST}/patient/${uuid}/allergy?v=custom:(uuid)`)).results ?? []) done.push(`void allergy ${(await api.delete(`${REST}/patient/${uuid}/allergy/${a.uuid}`)).status()}`);
  for (const o of (await j(api, `${REST}/order?patient=${uuid}&v=custom:(uuid,voided)`)).results ?? []) {
    const md = await j(api, `${FHIR}/MedicationDispense?prescription=${o.uuid}`);
    for (const x of md.entry ?? []) done.push(`delete dispense ${(await api.delete(`${FHIR}/MedicationDispense/${x.resource.id}`)).status()}`);
    if (!o.voided) done.push(`void order ${(await api.delete(`${REST}/order/${o.uuid}`)).status()}`);
  }
  const visits = (await j(api, `${REST}/visit?patient=${uuid}&includeInactive=true&v=custom:(uuid,stopDatetime,encounters:(uuid))`)).results ?? [];
  for (const v of visits) {
    for (const e of v.encounters ?? []) done.push(`void encounter ${(await api.delete(`${REST}/encounter/${e.uuid}`)).status()}`);
    if (!v.stopDatetime) done.push(`end visit ${(await api.post(`${REST}/visit/${v.uuid}`, { data: { stopDatetime: new Date().toISOString().replace('Z', '+0000') } })).status()}`);
    done.push(`void visit ${(await api.delete(`${REST}/visit/${v.uuid}`)).status()}`);
  }
  for (const e of (await j(api, `${REST}/encounter?patient=${uuid}&v=custom:(uuid)`)).results ?? []) done.push(`void encounter ${(await api.delete(`${REST}/encounter/${e.uuid}`)).status()}`);
  done.push(`void patient ${(await api.delete(`${REST}/patient/${uuid}`)).status()}`);
  return done;
}

/** Replays the phone's save as persona-cashier (cookie-less, Basic auth): the server's real refusal goes back to the page. */
async function refuseAsCashier(page: Page, urlRe: RegExp, sink: Array<{ url: string; status: number; body: string }>) {
  const { user, pass } = credentials('cashier');
  const cashier = await pwRequest.newContext({ extraHTTPHeaders: { Authorization: 'Basic ' + Buffer.from(`${user}:${pass}`).toString('base64'), Accept: 'application/json' } });
  await page.route(urlRe, async (route) => {
    const req = route.request();
    if (req.method() !== 'POST') return route.continue();
    const res = await cashier.fetch(req.url(), { method: 'POST', headers: { 'Content-Type': req.headers()['content-type'] ?? 'application/json' }, data: req.postDataBuffer() ?? undefined });
    const body = await res.text();
    sink.push({ url: req.url().replace(BASE, ''), status: res.status(), body: body.slice(0, 400) });
    await route.fulfill({ status: res.status(), headers: { 'content-type': res.headers()['content-type'] ?? 'application/json' }, body });
  });
  return cashier;
}

/** A privilege refusal as this server sends it: 403, or RESTWS 400 ConversionException "Privileges required: …". */
const refusal = (x: { status: number; body: string }) => x.status === 403 || (x.status >= 400 && x.status < 500 && /Privileges required/i.test(x.body));

// ================================================================================================================
test.describe('TASK-0057 roles v2: buttons per persona + refused save @task0057', () => {
  // not serial: one failing persona must not skip the others or the cleanup. The patient is shared through a state file
  // (a failed test restarts the worker, which drops module state).
  const STATE = path.join(OUT, 'state.json');
  let patient = '';
  let name = '';
  test.beforeEach(() => {
    if (!patient && fs.existsSync(STATE)) ({ patient, name } = JSON.parse(fs.readFileSync(STATE, 'utf8')));
  });

  test.beforeAll(async ({}, info) => {
    test.skip(info.project.name !== 'phone-390x844-light', 'run with --project=phone-390x844-light');
  });

  test('setup: fresh synthetic patient + visit + STAT WBC order', async ({ api }, info) => {
    test.skip(info.project.name !== 'phone-390x844-light', 'runs once');
    const family = `${PREFIX}${Date.now().toString(36)}7`;
    name = `Una ${family}`;
    assertSynthetic({ name });
    patient = await makePatient(api, family);
    fs.mkdirSync(OUT, { recursive: true });
    fs.writeFileSync(STATE, JSON.stringify({ patient, name }));
    log({ step: 'setup', patient, name });
  });

  for (const persona of ['physician', 'nurse', 'therapist', 'frontdesk', 'cashier']) {
    test(`A ${persona}: buttons shown / hidden`, async ({ browser }, info) => {
      test.skip(info.project.name !== 'phone-390x844-light' || !patient, 'runs once, needs setup');
      test.setTimeout(180_000);
      const ph = await phone(browser, persona);
      const row: Record<string, unknown> = { step: 'buttons', persona, roles: ph.roles, privilegeCount: ph.privilegeCount };
      const fails: Array<string> = [];
      try {
        await go(ph.page, `/patient/${patient}/summary`);
        await expect(ph.page.getByRole('heading', { name, level: 2 })).toBeVisible({ timeout: 30_000 });
        const s = await controls(ph.page);
        await ph.page.screenshot({ path: path.join(OUT, `A-${persona}-summary.png`), fullPage: true });
        row.summary = s;
        const exp = SUMMARY[persona];
        for (const [id, re] of Object.entries(exp.show)) if (!has(s.names, re)) fails.push(`summary: ${id} should show`);
        for (const [id, re] of Object.entries(exp.hide)) if (has(s.names, re)) fails.push(`summary: ${id} should be hidden`);
        if (s.didntLoad) fails.push(`summary: ${s.didntLoad} "didn't load" (a refused read must say "Not available for your role.")`);
        if (persona === 'frontdesk' && !s.notAvailable) fails.push('summary: front desk clinical reads should show "Not available for your role."');

        // /register: patient.register (Add Patients) = front desk only
        await go(ph.page, '/register');
        const regBtn = await ph.page.getByRole('button', { name: 'Register patient' }).count();
        row.registerButton = regBtn;
        row.registerText = (await ph.page.locator('main').innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 200);
        if (persona === 'frontdesk' ? !regBtn : regBtn) fails.push(`/register: Register patient ${regBtn ? 'shown' : 'hidden'}`);

        // vitals screen: vitals.save (Add Encounters + Add Observations)
        await go(ph.page, `/patient/${patient}/vitals`);
        const saveVitals = await ph.page.getByRole('button', { name: 'Save vitals' }).count();
        row.saveVitals = saveVitals;
        row.vitalsText = (await ph.page.locator('main').innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 200);
        if (/didn't load/.test(row.vitalsText as string)) fails.push('vitals screen: a refused read shows "didn\'t load. Try again"');
        const vitalsAllowed =['physician', 'nurse', 'therapist'].includes(persona);
        if (vitalsAllowed ? !saveVitals : saveVitals) fails.push(`vitals: Save vitals ${saveVitals ? 'shown' : 'hidden'}`);
        const addMetric = await ph.page.getByRole('button', { name: /Add (a )?(metric|measurement)/i }).count();
        row.addMetric = addMetric;
        if (addMetric) fails.push('vitals: vitals.addMetric shown (Manage Concepts: admins only)');

        // orders/new: order.new / order.sign (Add Orders) = physician only
        await go(ph.page, `/patient/${patient}/orders/new`);
        const c = await controls(ph.page);
        // deep link only: the composer itself is recorded; the tap entry points are checked on the summary + Orders tab
        row.ordersNew = { names: c.names.filter((n) => /Review|Sign|Add another|Order/i.test(n)), accessLines: c.accessLines };
        const orderWrite = has(c.names, /^(Review \d|Sign|Add another)/);
        await go(ph.page, `/patient/${patient}/orders`);
        const ot = await controls(ph.page);
        row.ordersTab = { url: new URL(ph.page.url()).pathname.replace('/openmrs/spa/agenticmrs', ''), names: ot.names, didntLoadLines: ot.didntLoadLines, notAvailable: ot.notAvailable, accessLines: ot.accessLines };
        const newOrderEntry = has(ot.names, /^(New order|Add order|Order a lab|Add medicine|Order again|Order)$/);
        if (persona === 'physician' && !newOrderEntry) fails.push('Orders tab: no new-order entry for the physician');
        if (persona !== 'physician' && newOrderEntry) fails.push(`Orders tab: new-order entry shown (${ot.names.filter((n) => /^(New order|Add order|Order a lab|Add medicine|Order again|Order)$/.test(n)).join(', ')})`);
        await ph.page.screenshot({ path: path.join(OUT, `A-${persona}-orders-tab.png`), fullPage: true });
        const typeable = await ph.page.getByRole('searchbox').count();
        row.ordersNewSearchbox = typeable;
        row.ordersNewWriteControl = orderWrite;
        await ph.page.screenshot({ path: path.join(OUT, `A-${persona}-orders-new.png`) });
      } catch (e) {
        fails.push(`stopped: ${(e as Error).message.split('\n')[0].replace(/\x1b\[[0-9;]*m/g, '').slice(0, 300)}`);
        await ph.page.screenshot({ path: path.join(OUT, `A-${persona}-failure.png`) }).catch(() => undefined);
      } finally {
        row.pageErrors = ph.errors;
        row.fails = fails;
        row.result = fails.length ? 'fail' : 'pass';
        log(row);
        console.log(`T57 A ${persona} ${row.result} privileges=${ph.privilegeCount} ${fails.join(' / ')}`);
        await ph.ctx.close();
      }
      expect(fails).toEqual([]);
    });
  }

  test('A labtech: lab-only mode, lab buttons shown, everything else redirected', async ({ browser }, info) => {
    test.skip(info.project.name !== 'phone-390x844-light' || !patient, 'runs once, needs setup');
    test.setTimeout(180_000);
    const ph = await phone(browser, 'labtech');
    const row: Record<string, unknown> = { step: 'buttons', persona: 'labtech', roles: ph.roles, privilegeCount: ph.privilegeCount };
    const fails: Array<string> = [];
    try {
      for (const p of ['/today', `/patient/${patient}/summary`, `/patient/${patient}/orders/new`, `/patient/${patient}/vitals`, '/register', '/queue']) {
        await go(ph.page, p);
        const url = new URL(ph.page.url()).pathname.replace('/openmrs/spa/agenticmrs', '');
        if (!url.startsWith('/lab')) fails.push(`deep link ${p} -> ${url} (expected /lab)`);
      }
      await go(ph.page, '/lab');
      await expect(ph.page.getByRole('heading', { level: 1, name: 'Laboratory' })).toBeVisible();
      const req = ph.page.getByRole('button', { name: `Open ${WBC} for ${name}` }).first();
      await expect(req).toBeVisible({ timeout: 30_000 });
      await req.click();
      const sheet = ph.page.getByRole('dialog', { name: WBC });
      await expect(sheet).toBeVisible();
      const names = await sheet.getByRole('button').allInnerTexts();
      row.labSheet = names.map((n) => n.replace(/\s+/g, ' ').trim());
      for (const want of [/^Start test/, /^Decline/, /^Enter results/]) if (!has(row.labSheet as Array<string>, want)) fails.push(`lab sheet: ${want} missing`);
      await ph.page.screenshot({ path: path.join(OUT, 'A-labtech-lab-sheet.png') });
      expect((await sheet.getByRole('button').allInnerTexts()).length).toBeGreaterThan(0);
      await ph.page.keyboard.press('Escape');
      await go(ph.page, `/patient/${patient}/results`);
      const c = await controls(ph.page);
      row.results = { url: new URL(ph.page.url()).pathname, names: c.names.filter((n) => /result|record|order/i.test(n)), didntLoad: c.didntLoad };
      if (!has(c.names, /^Add (a )?result/)) fails.push('results: result.add (Add a result) missing');
      if (c.didntLoad) fails.push(`results: ${c.didntLoad} "didn't load"`);
      await ph.page.screenshot({ path: path.join(OUT, 'A-labtech-results.png'), fullPage: true });
    } catch (e) {
      fails.push(`stopped: ${(e as Error).message.split('\n')[0].replace(/\x1b\[[0-9;]*m/g, '').slice(0, 300)}`);
      await ph.page.screenshot({ path: path.join(OUT, 'A-labtech-failure.png') }).catch(() => undefined);
    } finally {
      row.pageErrors = ph.errors;
      row.fails = fails;
      row.result = fails.length ? 'fail' : 'pass';
      log(row);
      console.log(`T57 A labtech ${row.result} privileges=${ph.privilegeCount} ${fails.join(' / ')}`);
      await ph.ctx.close();
    }
    expect(fails).toEqual([]);
  });

  test('B therapist note: server refuses the save -> text kept + "You don\'t have access to write notes"', async ({ browser, api }, info) => {
    test.skip(info.project.name !== 'phone-390x844-light' || !patient, 'runs once, needs setup');
    test.setTimeout(180_000);
    const ph = await phone(browser, 'therapist');
    const seen: Array<{ url: string; status: number; body: string }> = [];
    const cashier = await refuseAsCashier(ph.page, /\/ws\/rest\/v1\/encounter(\?|$)/, seen);
    const row: Record<string, unknown> = { step: 'refused-save', persona: 'therapist', screen: 'clinician note' };
    const fails: Array<string> = [];
    const S = 'Synthetic: shoulder stiffness, refused-save probe.';
    const P = 'Synthetic: plan text must survive the refusal.';
    try {
      const before = ((await j(api, `${REST}/encounter?patient=${patient}&v=custom:(uuid)`)).results ?? []).length;
      await go(ph.page, `/patient/${patient}/notes/new`);
      const clin = ph.page.getByRole('radio', { name: 'Clinician note' });
      if (await clin.isVisible().catch(() => false)) await clin.click();
      await ph.page.getByLabel('Subjective', { exact: true }).fill(S);
      await ph.page.getByLabel('Plan', { exact: true }).fill(P);
      await ph.page.getByRole('button', { name: 'Save note' }).click();
      const msg = ph.page.getByText(/You don't have access to write notes/);
      await expect(msg).toBeVisible({ timeout: 20_000 });
      row.message = await msg.first().innerText();
      row.kept = { subjective: await ph.page.getByLabel('Subjective', { exact: true }).inputValue(), plan: await ph.page.getByLabel('Plan', { exact: true }).inputValue() };
      if ((row.kept as { subjective: string }).subjective !== S || (row.kept as { plan: string }).plan !== P) fails.push('entries not kept after the refusal');
      const saved = await ph.page.getByText('Note saved.').count();
      if (saved) fails.push('"Note saved." shown after a refusal');
      const after = ((await j(api, `${REST}/encounter?patient=${patient}&v=custom:(uuid)`)).results ?? []).length;
      row.encountersWritten = after - before;
      if (after !== before) fails.push(`refused save wrote ${after - before} encounter(s)`);
      await ph.page.screenshot({ path: path.join(OUT, 'B-therapist-note-refused.png') });
    } catch (e) {
      fails.push(`stopped: ${(e as Error).message.split('\n')[0].replace(/\x1b\[[0-9;]*m/g, '').slice(0, 300)}`);
      await ph.page.screenshot({ path: path.join(OUT, 'B-therapist-note-failure.png') }).catch(() => undefined);
    } finally {
      row.server = seen;
      if (!seen.some(refusal)) fails.push(`no privilege refusal from the server (got ${seen.map((x) => x.status).join(',') || 'no request'})`);
      row.fails = fails;
      row.result = fails.length ? 'fail' : 'pass';
      log(row);
      console.log(`T57 B therapist-note ${row.result} server=${seen.map((x) => `${x.status} ${x.body.slice(0, 120)}`).join(' | ')} ${fails.join(' / ')}`);
      await cashier.dispose();
      await ph.ctx.close();
    }
    expect(fails).toEqual([]);
  });

  test('B nurse vitals: server refuses the save -> values kept + "You don\'t have access to record vitals"', async ({ browser, api }, info) => {
    test.skip(info.project.name !== 'phone-390x844-light' || !patient, 'runs once, needs setup');
    test.setTimeout(180_000);
    const ph = await phone(browser, 'nurse');
    const seen: Array<{ url: string; status: number; body: string }> = [];
    const cashier = await refuseAsCashier(ph.page, /\/ws\/(rest\/v1\/encounter|fhir2\/R4\/(Observation|Encounter|Bundle))(\?|$|\/?$)/, seen);
    const row: Record<string, unknown> = { step: 'refused-save', persona: 'nurse', screen: 'vitals' };
    const fails: Array<string> = [];
    try {
      const before = ((await j(api, `${REST}/encounter?patient=${patient}&v=custom:(uuid)`)).results ?? []).length;
      await go(ph.page, `/patient/${patient}/vitals`);
      await ph.page.getByLabel('Systolic, mmHg').fill('131');
      await ph.page.getByLabel('Diastolic, mmHg').fill('83');
      await ph.page.getByLabel('Pulse, bpm').fill('77');
      await ph.page.getByRole('button', { name: 'Save vitals' }).click();
      const msg = ph.page.getByText(/You don't have access to record vitals/);
      await expect(msg).toBeVisible({ timeout: 20_000 });
      row.message = await msg.first().innerText();
      row.kept = [await ph.page.getByLabel('Systolic, mmHg').inputValue(), await ph.page.getByLabel('Diastolic, mmHg').inputValue(), await ph.page.getByLabel('Pulse, bpm').inputValue()];
      if ((row.kept as Array<string>).join(',') !== '131,83,77') fails.push(`values not kept: ${(row.kept as Array<string>).join(',')}`);
      if (await ph.page.getByRole('heading', { level: 1, name: 'Vitals saved' }).count()) fails.push('"Vitals saved" shown after a refusal');
      const after = ((await j(api, `${REST}/encounter?patient=${patient}&v=custom:(uuid)`)).results ?? []).length;
      row.encountersWritten = after - before;
      if (after !== before) fails.push(`refused save wrote ${after - before} encounter(s)`);
      await ph.page.screenshot({ path: path.join(OUT, 'B-nurse-vitals-refused.png') });
    } catch (e) {
      fails.push(`stopped: ${(e as Error).message.split('\n')[0].replace(/\x1b\[[0-9;]*m/g, '').slice(0, 300)}`);
      await ph.page.screenshot({ path: path.join(OUT, 'B-nurse-vitals-failure.png') }).catch(() => undefined);
    } finally {
      row.server = seen;
      if (!seen.some(refusal)) fails.push(`no privilege refusal from the server (got ${seen.map((x) => x.status).join(',') || 'no request'})`);
      row.fails = fails;
      row.result = fails.length ? 'fail' : 'pass';
      log(row);
      console.log(`T57 B nurse-vitals ${row.result} server=${seen.map((x) => `${x.status} ${x.body.slice(0, 120)}`).join(' | ')} ${fails.join(' / ')}`);
      await cashier.dispose();
      await ph.ctx.close();
    }
    expect(fails).toEqual([]);
  });

  test('B nurse allergy sheet (edit-common toSaveError): server refuses -> entries kept + "You don\'t have access to record allergies"', async ({ browser, api }, info) => {
    test.skip(info.project.name !== 'phone-390x844-light' || !patient, 'runs once, needs setup');
    test.setTimeout(180_000);
    const ph = await phone(browser, 'nurse');
    const seen: Array<{ url: string; status: number; body: string }> = [];
    const cashier = await refuseAsCashier(ph.page, /\/ws\/rest\/v1\/patient\/[0-9a-f-]{36}\/allergy(\?|$)/, seen);
    const row: Record<string, unknown> = { step: 'refused-save', persona: 'nurse', screen: 'allergy sheet' };
    const fails: Array<string> = [];
    const C = 'Synthetic refused-save probe comment';
    try {
      await go(ph.page, `/patient/${patient}/summary`);
      await expect(ph.page.getByRole('heading', { name, level: 2 })).toBeVisible({ timeout: 30_000 });
      const open = ph.page.getByTestId('dock-record-allergy').or(ph.page.getByRole('button', { name: /^Record allergies/ })).first();
      await open.click();
      const sheet = ph.page.getByRole('dialog', { name: 'Add allergy' });
      await expect(sheet).toBeVisible({ timeout: 15_000 });
      await sheet.getByLabel('Search allergens').fill('Penicillin');
      const match = sheet.getByRole('group', { name: 'Matching allergens' }).getByRole('radio').first().or(sheet.getByRole('radio', { name: /Penicillin/ }).first());
      if (await match.isVisible({ timeout: 8000 }).catch(() => false)) await match.click();
      else await sheet.getByRole('button', { name: /^Use "Penicillin" as written/ }).click();
      const cat = sheet.getByRole('radiogroup', { name: 'Category' });
      if (await cat.isVisible().catch(() => false) && !(await cat.getByRole('radio', { checked: true }).count())) await cat.getByRole('radio').first().click();
      await sheet.getByRole('radio', { name: 'Moderate' }).click();
      await sheet.getByLabel('Comment (optional)').fill(C);
      await sheet.getByRole('button', { name: 'Save', exact: true }).click();
      const msg = ph.page.getByText(/You don't have access to record allergies/);
      await expect(msg).toBeVisible({ timeout: 20_000 });
      row.message = await msg.first().innerText();
      row.keptComment = await sheet.getByLabel('Comment (optional)').inputValue();
      row.sheetStillOpen = await sheet.isVisible();
      if (row.keptComment !== C || !row.sheetStillOpen) fails.push('entries not kept after the refusal');
      const n = ((await j(api, `${REST}/patient/${patient}/allergy?v=custom:(uuid)`)).results ?? []).length;
      row.allergiesStored = n;
      if (n) fails.push(`refused save stored ${n} allergy`);
      await ph.page.screenshot({ path: path.join(OUT, 'B-nurse-allergy-refused.png') });
    } catch (e) {
      fails.push(`stopped: ${(e as Error).message.split('\n')[0].replace(/\x1b\[[0-9;]*m/g, '').slice(0, 300)}`);
      await ph.page.screenshot({ path: path.join(OUT, 'B-nurse-allergy-failure.png') }).catch(() => undefined);
    } finally {
      row.server = seen;
      if (!seen.some(refusal)) fails.push(`no privilege refusal from the server (got ${seen.map((x) => x.status).join(',') || 'no request'})`);
      row.fails = fails;
      row.result = fails.length ? 'fail' : 'pass';
      log(row);
      console.log(`T57 B nurse-allergy ${row.result} server=${seen.map((x) => `${x.status} ${x.body.slice(0, 120)}`).join(' | ')} ${fails.join(' / ')}`);
      await cashier.dispose();
      await ph.ctx.close();
    }
    expect(fails).toEqual([]);
  });

  test('cleanup: void the patient, nothing with the prefix left', async ({ api }, info) => {
    test.skip(info.project.name !== 'phone-390x844-light', 'runs once');
    // this spec's patients only ("Una <prefix>…", incl. leftovers of an interrupted run)
    const mine = (await j(api, `${REST}/patient?q=${PREFIX}&v=custom:(uuid,person:(display))&limit=50`)).results ?? [];
    for (const p of mine) {
      if ((p.person.display as string).startsWith(`Una ${PREFIX}`)) log({ step: 'cleanup', patient: p.uuid, done: await voidPatient(api, p.uuid) });
    }
    if (fs.existsSync(STATE)) fs.unlinkSync(STATE);
    const r = await j(api, `${REST}/patient?q=${PREFIX}&v=custom:(uuid,person:(display))&limit=50`);
    const left = (r.results ?? []).map((p: { person: { display: string } }) => p.person.display).filter((d: string) => d.includes(PREFIX) && d.startsWith('Una '));
    log({ step: 'cleanup-check', left });
    expect(left).toEqual([]);
  });
});
