/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// Maintained spec (TASK-0068): was ui-tester-verify26-writes.spec.ts. Output: tests/e2e/artifacts/$E2E_RUN (default latest), see fixtures RUN_OUT.
// ui-tester VERIFY26 (bundle ed2b9ecfefe4, v6 roles): copy of the VERIFY25 file, prefix Zzwa, output artifacts/ut-verify26.
// Adds: V26_VP / V26_THEME (writes, routes, didntload), program.complete on a REST enrolment with a time (BUG-0221),
// family.link by search when Add as a person is not offered (BUG-0223), nurse / pharmacist order-entry scan + order
// routes (BUG-0225), Today bill / critical requests counted (BUG-0227).
/**
 * ui-tester VERIFY25 (bundle 13cb720079a1, narrow v5 roles, TASK-0064 runbook step 9): every `show: 1` write button
 * WORKS when used, per persona login (username = persona id).
 *  @writes  signs in AS each login (real browser, writes allowed), on fresh generated patients ("Ivo Zzwa<b36><n>8",
 *           admin REST: one with an open visit + a drug order + 2 lab orders, one without a visit), and for every write
 *           switch with show = 1 in knowledgebase/ui/<persona>.json taps the real button and saves. Verdict per button:
 *             WORKS    success copy seen, no refused write (403 / 4xx / 5xx), no error alert;
 *             REFUSED  a write came back 403 or wrapped "Privileges required" (the mismatch this run looks for);
 *             FAILED   an error alert / non-privilege 4xx-5xx;
 *             HIDDEN   the entry button is not on screen (show = 1 but hidden: a matrix mismatch);
 *             STEP     the test could not drive the screen (inconclusive, look at the shot).
 *           Midlevel: every text seen during order sign + note save is scanned for a supervisor / cosign step.
 *  @routes  gated routes a persona must not open show "Not available for your role." (no crash, no page error).
 * Everything created is voided / deleted at the end (admin REST) and a search for the prefix must come back empty.
 * Env: V25_LOGINS=login-doctor,... (default all 7), V25_ONLY=id,id (only these buttons).
 * Run: npx playwright test specs/writes.spec.ts --project=phone-390x844-light --output artifacts/latest/pw-writes
 * Results: tests/e2e/artifacts/$E2E_RUN/results/ (default latest) writes.jsonl, routes.jsonl, cleanup.jsonl, screens/writes-*.png.
 */
import * as fs from 'fs';
import * as path from 'path';
import { BASE, FHIR, LOCATION, REST, RUN_OUT, SPA, expect, test, type APIRequestContext, type Locator, type Page } from '../fixtures';
import { LOGINS, OUT, append, newCtx, personaFile, shot } from './persona-lib';
import {
  ALBENDAZOLE,
  CFG26,
  CIEL,
  CLINICIAN_ROLE,
  DIALOG,
  ERR,
  FACILITY_VISIT,
  FLOWS,
  Flow,
  HB,
  HiddenError,
  IDGEN_SOURCE,
  NOT_EXERCISED,
  ONLY,
  ONLY_LOGINS,
  OPENMRS_ID,
  ORDER_ET,
  OUTPATIENT,
  PNG,
  PREFIX,
  RUN,
  RUN_LOGINS,
  SUMMARY,
  SUPERVISOR,
  StepError,
  THEME26,
  VP26,
  WBC,
  accepted,
  adminApi,
  controlNames,
  dlg,
  entry,
  go,
  isPrivilege,
  j,
  need,
  openEntries,
  pickDefaults,
  providerOf,
  putInQueue,
  queuesHere,
  restPatient,
  seq,
  sweep,
  tapNamed,
  textMark,
  textsSince,
  toClean,
  voidPatient,
  watchHttp,
  watchTexts,
  type Ctx,
  type Fail,
  type Pt,
} from './writes-lib';

for (const login of RUN_LOGINS) {
  test(`@writes ${login.key}`, async ({ browser }) => {
    test.setTimeout(3_000_000);
    const pf = personaFile(login.file);
    const api = await adminApi();
    const P = await restPatient(api, { visit: true, orders: true });
    const Q = await restPatient(api, {});
    const { ctx, page } = await newCtx(browser, login.key, { width: VP26[0], height: VP26[1] }, THEME26, false);
    await watchTexts(page);
    const fails = watchHttp(page);
    const pageErrors: Array<string> = [];
    page.on('pageerror', (e) => pageErrors.push(e.message.slice(0, 200)));
    const c: Ctx = { page, api, P, Q, login: login.key, state: {} };
    const show = pf.show;
    for (const id of Object.keys(show).filter((k) => show[k] === 1 && NOT_EXERCISED[k])) {
      append('writes.jsonl', { run: RUN, login: login.key, id, verdict: 'not exercised', why: NOT_EXERCISED[id] });
    }
    for (const f of FLOWS) {
      if (show[f.gate ?? f.id] !== 1 || (ONLY.length && !ONLY.includes(f.id) && !ONLY.includes(f.gate ?? ''))) continue;
      const f0 = fails.length;
      const a0 = accepted.length;
      const t0 = await textMark(page);
      const e0 = pageErrors.length;
      let verdict = 'STEP';
      let detail = '';
      let okSeen = '';
      let errSeen: Array<string> = [];
      let server: unknown = null;
      let note: string | undefined;
      try {
        const r = await f.run(c);
        note = r.note;
        const until = Date.now() + 15_000;
        while (Date.now() < until) {
          const tx = await textsSince(page, t0);
          const ok = tx.find((t) => t.length < 200 && r.ok.test(t));
          errSeen = [...new Set(tx.filter((t) => t.length < 300 && ERR.test(t)))].slice(0, 4);
          if (ok) okSeen = ok;
          if (ok || errSeen.length || fails.length > f0 || accepted.length > a0) break;
          await page.waitForTimeout(500);
        }
        await page.waitForTimeout(1500);
        errSeen = [...new Set((await textsSince(page, t0)).filter((t) => t.length < 300 && ERR.test(t)))].slice(0, 4);
        if (!okSeen) okSeen = (await textsSince(page, t0)).find((t) => t.length < 200 && r.ok.test(t)) ?? '';
        server = r.server ? await r.server().catch((e) => `server read failed ${e}`) : null;
        // a refused WRITE decides; reads refused by role (clerk summary sections) are listed, not counted
        const newFails = fails.slice(f0).filter((x) => x.m !== 'GET');
        const errs = errSeen.filter((t) => !/^Not available for your role\.$/.test(t));
        if (newFails.some(isPrivilege) || errs.some((t) => /don't have access|Privileges required/i.test(t))) verdict = 'REFUSED';
        else if (newFails.length || errs.length) verdict = 'FAILED';
        else if (accepted.length > a0) verdict = 'WORKS';
        else if (r.note) verdict = 'WORKS (hand-off, no write)';
        else verdict = okSeen ? 'NO-WRITE (copy seen)' : 'NO-WRITE';
      } catch (e) {
        if (e instanceof HiddenError) verdict = 'HIDDEN';
        detail = String((e as Error).message).split('\n')[0].slice(0, 200);
      }
      const newFails = fails.slice(f0);
      const row: Record<string, unknown> = {
        run: RUN, login: login.key, id: f.id, verdict, detail, okSeen: okSeen.slice(0, 120), errSeen, server, note, writes: accepted.slice(a0),
        http: newFails.filter((x) => x.m !== 'GET'), readsRefused: newFails.filter((x) => x.m === 'GET').map((x) => `${x.status} ${x.url.slice(0, 70)} ${(x.body.match(/Privileges required: [^<\]"]*/) ?? [''])[0]}`), pageErrors: pageErrors.slice(e0),
        ...(f.id.startsWith('ward.') ? { wardTexts: [...new Set((await textsSince(page, t0)).filter((t) => t.length < 200 && /admit|transfer|discharg/i.test(t)))].slice(0, 8) } : {}),
        ...(login.file === 'midlevel' && ['order.new', 'order.sign', 'medicine.add', 'note.save'].includes(f.id)
          ? { supervisorText: [...new Set((await textsSince(page, t0)).filter((t) => t.length < 300 && SUPERVISOR.test(t)))].slice(0, 4) }
          : {}),
      };
      if (verdict !== 'WORKS') {
        row.shot = await shot(page, `writes-${CFG26}-${login.key}-${f.id}`);
        row.controls = (await controlNames(page)).slice(0, 40);
        row.dialog = (await page.getByRole('dialog').last().innerText({ timeout: 1000 }).catch(() => '')).replace(/\s+/g, ' ').slice(0, 300);
      }
      append('writes.jsonl', row);
      await page.keyboard.press('Escape').catch(() => undefined);
      await page.waitForTimeout(400);
    }
    await go(page, `/patient/${P.uuid}/summary`);
    for (let k = 0; k < 10; k++) {
      await page.mouse.wheel(0, 900);
      await page.waitForTimeout(400);
    }
    c.state.summaryTryAgain = await page.evaluate(() =>
      Array.from(document.querySelectorAll('button'))
        .filter((b) => /^Try again$/.test((b as HTMLElement).innerText.trim()))
        .map((b) => ((b.closest('section, [role="region"]') as HTMLElement | null)?.innerText ?? (b.parentElement?.parentElement as HTMLElement | null)?.innerText ?? '').replace(/\s+/g, ' ').slice(0, 140)),
    );
    append('writes.jsonl', { run: RUN, login: login.key, id: '_state', state: c.state, pageErrors });
    await ctx.close();
    const left = await sweep(api, login.key);
    expect(left, 'no Zzwa person left').toBe(0);
    await api.dispose();
  });
}

// ---------------------------------------------------------------- gated routes: "Not available for your role."
const ROUTES: Record<string, Array<string>> = {
  'login-doctor': ['/register', 'S:edit'],
  'login-midlevel': ['/register', 'S:edit'],
  'login-nurse': ['/register', 'S:edit'],
  'login-pharmacist': ['/register', 'S:edit'],
  'login-lab_tech': ['S:notes/new', 'S:orders/new', '/register'],
  'login-clerk': ['S:orders/new', 'S:orders/new?kind=referral'],
};
// VERIFY26 BUG-0225: sign = cosign personas get no order entry until cycle 4
// VERIFY28 (TASK-0070 live, V27_COSIGN_LIVE=1): the nurse opens New order (Send for cosign); only the referral deep link is checked
if (process.env.V27_COSIGN_LIVE === '1') ROUTES['login-nurse'].push('S:orders/new?kind=referral');
else ROUTES['login-nurse'].push('S:orders/new', 'S:orders/new?kind=referral');
// VERIFY27 (TASK-0067): the pharmacist signs drug orders directly; New order = Medicines only (checked in persona-matrix @ordertypes)
const SHAMIKA = '04719978-b3c0-4520-ace1-7976fb167e42';
for (const login of RUN_LOGINS.filter((l) => ROUTES[l.key])) {
  test(`@routes ${login.key}`, async ({ browser }) => {
    test.setTimeout(300_000);
    const { ctx, page, aborted } = await newCtx(browser, login.key, { width: VP26[0], height: VP26[1] }, THEME26, true);
    const errs: Array<string> = [];
    page.on('pageerror', (e) => errs.push(e.message.slice(0, 200)));
    for (const r of ROUTES[login.key]) {
      const want = r.replace(/^S:/, `/patient/${SHAMIKA}/`);
      const e0 = errs.length;
      await go(page, want);
      const at = new URL(page.url()).pathname.replace(/^\/openmrs\/spa\/agenticmrs/, '');
      const body = (await page.locator('body').innerText().catch(() => '')).replace(/\s+/g, ' ');
      const notFor = /Not available for your role\./.test(body);
      const crash = /went wrong|Something went wrong|Error:|Cannot read|undefined is not/i.test(body);
      append('routes.jsonl', {
        login: login.key, route: r, at: at.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/, 'S'), notForRole: notFor, crash, pageErrors: errs.slice(e0),
        cfg: CFG26, backLink: (await page.getByRole('link', { name: /^Back to / }).or(page.getByRole('button', { name: /^Back to / })).allInnerTexts().catch(() => [])).slice(0, 3),
        verdict: notFor && !crash && errs.length === e0 ? 'PASS' : `CHECK (${notFor ? '' : 'no not-for-role copy; '}${crash ? 'crash text; ' : ''}${errs.length > e0 ? 'page error' : ''})`,
        text: body.slice(0, 200), shot: await shot(page, `routes-${CFG26}-${login.key}-${r.replace(/[/:?=]/g, '_')}`),
      });
    }
    append('routes.jsonl', { login: login.key, aborted });
    await ctx.close();
  });
}

// ---------------------------------------------------------------- R2: pharmacist dispensing (dispense + substitute, pause, close)
const ALLEGRA_180 = { drug: '14af1c0c-decd-41c0-ba07-95059f167ed2', concept: '8f446491-b746-43ae-bb22-1511aa0c5e29' };
const FULFILLER = 'http://fhir.openmrs.org/ext/medicationrequest/fulfillerstatus';
for (const login of RUN_LOGINS.filter((l) => ['login-pharmacist', 'login-super_admin'].includes(l.key))) {
  test(`@dispense ${login.key}`, async ({ browser }) => {
    test.setTimeout(600_000);
    const api = await adminApi();
    const p = await restPatient(api, { visit: true });
    const provider = await providerOf(api);
    const freq = (await j(api, `${REST}/orderfrequency?v=custom:(uuid,display)`)).results.find((f: { display: string }) => f.display === 'Once daily').uuid;
    const order = (drug: { drug: string; concept: string }) => ({
      type: 'drugorder', patient: p.uuid, careSetting: OUTPATIENT, orderer: provider, ...drug, dosingType: 'org.openmrs.SimpleDosingInstructions', dose: 1, doseUnits: CIEL(161553), route: CIEL(160240),
      frequency: freq, duration: 30, durationUnits: CIEL(1072), quantity: 30, quantityUnits: CIEL(1513), numRefills: 0, asNeeded: false, dosingInstructions: 'Synthetic VERIFY25 order',
    });
    const enc = await api.post(`${REST}/encounter`, { data: { patient: p.uuid, encounterType: ORDER_ET, location: LOCATION, visit: p.visit, encounterProviders: [{ provider, encounterRole: CLINICIAN_ROLE }], orders: [order(ALLEGRA_180), order(ALBENDAZOLE)] } });
    expect(enc.ok(), `order encounter ${enc.status()}`).toBeTruthy();
    const placed = (await j(api, `${REST}/encounter/${(await enc.json()).uuid}?v=custom:(orders:(uuid,drug:(uuid)))`)).orders;
    const orderA = placed.find((o: any) => o.drug.uuid === ALLEGRA_180.drug).uuid;
    const orderB = placed.find((o: any) => o.drug.uuid === ALBENDAZOLE.drug).uuid;
    const { ctx, page } = await newCtx(browser, login.key, { width: 390, height: 844 }, 'light', false);
    const fails = watchHttp(page);
    const errs: Array<string> = [];
    page.on('pageerror', (e) => errs.push(e.message.slice(0, 200)));
    const session = await (await ctx.request.get(`${REST}/session?v=custom:(user:(roles:(display),privileges:(display)))`)).json();
    const privs: Array<string> = (session.user?.privileges ?? []).map((x: any) => x.display);
    const status = async (u: string) => (await j(api, `${FHIR}/MedicationRequest/${u}`)).extension?.find((x: { url: string }) => x.url === FULFILLER)?.valueCode;
    const dispensesOf = async (u: string) => ((await j(api, `${FHIR}/MedicationDispense?prescription=${u}`)).entry ?? []).map((x: any) => x.resource);
    const steps: Array<Record<string, unknown>> = [];
    const step = async (name: string, fn: () => Promise<unknown>) => {
      const f0 = fails.length;
      let ok = true;
      let detail: unknown = '';
      try {
        detail = await fn();
      } catch (e) {
        ok = false;
        detail = String((e as Error).message).split('\n')[0].slice(0, 240);
      }
      const http = fails.slice(f0);
      const row = { name, verdict: ok && !http.some((x) => x.m !== 'GET' || x.status === 403) ? 'WORKS' : http.some(isPrivilege) ? 'REFUSED' : 'FAILED', detail, http };
      steps.push(row);
      if (row.verdict !== 'WORKS') (row as any).shot = await shot(page, `dispense-${login.key}-${name.replace(/\W+/g, '_')}`);
    };
    const chip = (name: string) => page.getByRole('group', { name: 'Prescription status' }).getByRole('button', { name: new RegExp(`^${name}`) });
    const open = (drug: string) => page.getByRole('button', { name: `Open ${drug} for ${p.name}` });
    await step('dispensing mode loads', async () => {
      await go(page, '/dispensing');
      await expect(page.getByRole('heading', { level: 1, name: 'Dispensing' })).toBeVisible();
      await expect(open('Allegra 180mg')).toBeVisible({ timeout: 30_000 });
      return { at: new URL(page.url()).pathname.replace(/^\/openmrs\/spa\/agenticmrs/, ''), denied: await page.getByText("You don't have access to prescriptions.").isVisible().catch(() => false) };
    });
    await step('dispense with a substitution (Allegra 180 -> 60)', async () => {
      await open('Allegra 180mg').click();
      const sheet = page.getByRole('dialog', { name: 'Allegra 180mg' });
      await sheet.getByRole('button', { name: 'Dispense', exact: true }).click();
      await sheet.getByLabel('Quantity to dispense').fill('20');
      await sheet.getByRole('switch', { name: 'Give a different formulation' }).click();
      await sheet.getByRole('radio', { name: 'Allegra 60mg' }).click();
      await sheet.getByRole('radio', { name: 'Generic composition substitution' }).first().click();
      await sheet.getByRole('radio', { name: 'Supplies not available' }).first().click();
      await sheet.getByRole('button', { name: 'Dispense', exact: true }).click();
      await expect(page.getByText('Dispensed. It is under Dispensed.')).toBeVisible({ timeout: 20_000 });
      const [d] = await dispensesOf(orderA);
      expect(d?.substitution?.wasSubstituted).toBe(true);
      return { dispense: `${d.status} ${d.quantity?.value} ${d.quantity?.unit} substituted=${d.substitution?.wasSubstituted}` };
    });
    await step('pause (Albendazole)', async () => {
      await page.keyboard.press('Escape');
      await go(page, '/dispensing');
      await chip('To dispense').click().catch(() => undefined);
      await open('Albendazole Co 400mg').click();
      const sheet = page.getByRole('dialog', { name: 'Albendazole Co 400mg' });
      await sheet.getByRole('button', { name: 'Pause' }).click();
      await sheet.getByRole('radio', { name: 'Medications unavailable' }).first().click();
      await sheet.getByRole('button', { name: 'Confirm pause' }).click();
      await expect(page.getByText('Prescription paused.')).toBeVisible({ timeout: 20_000 });
      return { fulfillerStatus: await status(orderB) };
    });
    await step('dispense a paused order (resumes)', async () => {
      await go(page, '/dispensing');
      await chip('Paused').click();
      await open('Albendazole Co 400mg').click();
      const sheet = page.getByRole('dialog', { name: 'Albendazole Co 400mg' });
      await sheet.getByRole('button', { name: 'Dispense', exact: true }).click();
      await sheet.getByRole('button', { name: 'Dispense', exact: true }).click();
      await expect(page.getByText('Dispensed. It is under Dispensed.')).toBeVisible({ timeout: 20_000 });
      return { fulfillerStatus: (await status(orderB)) ?? '(cleared)' };
    });
    await step('close prescription', async () => {
      await go(page, '/dispensing');
      await chip('Dispensed').click();
      await open('Albendazole Co 400mg').click();
      const sheet = page.getByRole('dialog', { name: 'Albendazole Co 400mg' });
      await sheet.getByRole('button', { name: 'Close prescription' }).click();
      await sheet.getByRole('radio', { name: 'Duplicate therapy' }).first().click();
      await sheet.getByRole('button', { name: 'Confirm close' }).click();
      await expect(page.getByText('Prescription closed.')).toBeVisible({ timeout: 20_000 });
      return { fulfillerStatus: await status(orderB), dispenses: (await dispensesOf(orderB)).map((d: any) => d.status).sort() };
    });
    append('dispense.jsonl', { run: RUN, login: login.key, roles: (session.user?.roles ?? []).map((r: any) => r.display), privileges: privs.length, getUsers: privs.includes('Get Users'), inventoryDispensing: (session.user?.roles ?? []).some((r: any) => /Inventory Dispensing/.test(r.display)), steps, pageErrors: errs });
    await ctx.close();
    // cleanup: dispenses, then the patient (orders, encounters, visit)
    const left = await sweep(api, `dispense ${login.key}`);
    append('cleanup.jsonl', { run: RUN, tag: `dispense ${login.key}`, dispensesLeft: [...(await dispensesOf(orderA)), ...(await dispensesOf(orderB))].length });
    expect(left).toBe(0);
    await api.dispose();
  });
}

// ---------------------------------------------------------------- role refusals shown as failures ("didn't load" / Try again)
for (const login of RUN_LOGINS) {
  test(`@didntload ${login.key}`, async ({ browser }) => {
    test.setTimeout(400_000);
    const { ctx, page, aborted } = await newCtx(browser, login.key, { width: VP26[0], height: VP26[1] }, THEME26, true);
    const reqs: Array<string> = [];
    const console403: Array<string> = [];
    page.on('response', (x) => {
      if (/\/billing\/bill|\/criticalresult/.test(x.url())) reqs.push(`${x.status()} ${x.url().replace(BASE, '').split('?')[0]} @${new URL(page.url()).pathname.replace(/^\/openmrs\/spa\/agenticmrs/, '').replace(/[0-9a-f]{8}-[0-9a-f-]{27}/, 'S')}`);
    });
    page.on('console', (m) => {
      if (m.type() === 'error' && /403|Forbidden/i.test(m.text())) console403.push(m.text().slice(0, 160));
    });
    const tiles: Record<string, string> = {};
    for (const r of ['/today', '/tasks', '/queue', '/patients', '/lab', '/dispensing', '/ward', `/patient/${SHAMIKA}/summary`, `/patient/${SHAMIKA}/results`, `/patient/${SHAMIKA}/orders`, `/patient/${SHAMIKA}/records`, `/patient/${SHAMIKA}/visits`]) {
      await go(page, r);
      for (let k = 0; k < 8; k++) {
        await page.mouse.wheel(0, 900);
        await page.waitForTimeout(300);
      }
      await page.waitForTimeout(1500);
      const at = new URL(page.url()).pathname.replace(/^\/openmrs\/spa\/agenticmrs/, '').replace(/[0-9a-f]{8}-[0-9a-f-]{27}/, 'S');
      const found = await page.evaluate(() => {
        const out: Array<string> = [];
        document.querySelectorAll('main *').forEach((e) => {
          const el = e as HTMLElement;
          if (el.children.length > 3) return;
          const t = (el.innerText || '').replace(/\s+/g, ' ').trim();
          if (t.length < 160 && /didn't load|Try again|couldn't load|could not load/i.test(t)) {
            const sec = (el.closest('section, [role="region"], article') as HTMLElement | null)?.innerText.replace(/\s+/g, ' ').slice(0, 90) ?? '';
            out.push(`${t} || ${sec}`);
          }
        });
        return [...new Set(out)].slice(0, 8);
      });
      const mainTx = (await page.locator('main').innerText().catch(() => '')).replace(/\s+/g, ' ');
      if (r === '/today' || r === '/tasks') tiles[r] = (mainTx.match(/(TO BILL|To bill|CRITICAL RESULTS|Critical results).{0,80}/gi) ?? []).join(' | ').slice(0, 300);
      append('didntload.jsonl', { cfg: CFG26, login: login.key, route: r.replace(SHAMIKA, 'S'), at, found, notForRole: (mainTx.match(/Not available for your role\./g) ?? []).length });
    }
    append('didntload.jsonl', { cfg: CFG26, login: login.key, tiles, billCriticalRequests: reqs, console403, aborted });
    await ctx.close();
  });
}

// ---------------------------------------------------------------- VERIFY26 BUG-0225: no order entry for sign = cosign personas
const ORDER_ENTRY = /^(New order|Place an order|Add order|Add medicine|Renew |Change dose|Order .* again|Prescribe|Review (order|\d+ orders?)$|Sign (order|\d+ orders?)$|Stop (Albendazole|Complete blood|Haemoglobin|Hemoglobin|White blood))/;
for (const login of RUN_LOGINS.filter((l) => ['login-nurse', 'login-pharmacist', 'login-doctor'].includes(l.key))) {
  test(`@noorder ${login.key}`, async ({ browser }) => {
    test.setTimeout(600_000);
    const api = await adminApi();
    const p = await restPatient(api, { visit: true, orders: true });
    const { ctx, page, aborted } = await newCtx(browser, login.key, { width: VP26[0], height: VP26[1] }, THEME26, true);
    const errs: Array<string> = [];
    page.on('pageerror', (e) => errs.push(e.message.slice(0, 200)));
    const found: Record<string, Array<string>> = {};
    for (const r of ['orders', 'medicines', 'summary', 'results']) {
      await go(page, `/patient/${p.uuid}/${r}`);
      for (let k = 0; k < 8; k++) {
        await page.mouse.wheel(0, 900);
        await page.waitForTimeout(300);
      }
      const names = await controlNames(page);
      // Actions menus on medicine rows hold Renew / Change dose
      if (await tapNamed(page, /^Actions for Albendazole/)) names.push(...(await controlNames(page)).map((x) => `[actions] ${x}`));
      await page.keyboard.press('Escape').catch(() => undefined);
      found[r] = [...new Set(names.filter((x) => ORDER_ENTRY.test(x.replace(/^\[actions\] /, ''))))];
    }
    await go(page, `/patient/${p.uuid}/summary`);
    if (await tapNamed(page, /^Finish visit$/)) {
      await page.waitForTimeout(2500);
      found['finish visit sheet'] = [...new Set((await controlNames(page)).filter((x) => /Prescri|New order|Add medicine/.test(x)))];
      await page.keyboard.press('Escape').catch(() => undefined);
    } else found['finish visit sheet'] = ['(no Finish visit button)'];
    const any = Object.values(found).some((v) => v.length && !v[0].startsWith('(no'));
    // VERIFY27: the pharmacist (order_types ["drug"]) has drug order entry, never on the CBC / Hb test rows
    const TEST_ROW = /^(\[actions\] )?(Stop|Renew|Order) (Complete blood|Haemoglobin|Hemoglobin|White blood)/;
    const testRows = Object.values(found).flat().filter((x) => TEST_ROW.test(x));
    const drugEntry = Object.values(found).flat().filter((x) => /Albendazole|^(\[actions\] )?(New order|Add medicine|Place an order)$/.test(x));
    const verdict =
      login.key === 'login-doctor'
        ? any ? 'PASS (control: doctor sees order entry)' : 'CHECK (doctor sees none)'
        : login.key === 'login-pharmacist'
          ? testRows.length ? 'FAIL (pharmacist: order action on a test row)' : drugEntry.length ? 'PASS (pharmacist: drug order entry only)' : 'FAIL (pharmacist: no drug order entry)'
          : process.env.V27_COSIGN_LIVE === '1'
            ? Object.values(found).flat().some((x) => /^(\[actions\] )?(Sign (order|\d+ orders?)$|Stop )/.test(x))
              ? 'FAIL (cosign persona: a direct Sign / Stop is shown)'
              : drugEntry.length
                ? 'PASS (cosign persona: order entry ending in Send for cosign, no Sign / Stop)'
                : 'CHECK (cosign persona: no order entry)'
            : any ? 'FAIL (order entry visible)' : 'PASS (no order entry)';
    append('noorder.jsonl', { run: RUN, cfg: CFG26, login: login.key, found, testRows, drugEntry, verdict, pageErrors: errs, aborted, shot: await shot(page, `noorder-${CFG26}-${login.key}`) });
    await ctx.close();
    const left = await sweep(api, `noorder ${login.key}`);
    expect(left).toBe(0);
    await api.dispose();
  });
}
