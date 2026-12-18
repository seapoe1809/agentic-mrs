/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * TASK-0057 (ui-tester, 2026-12-17): records the server's answer (status + body = the failing privilege) for the
 * journey saves that the persona re-run saw refused. Real UI taps as the persona; the request/response is only
 * observed. One synthetic patient "Pia Zzps<base36>7": first without a visit (Start visit per persona; each visit is
 * voided by admin), then admin adds a visit + STAT WBC order for the lab tech. Everything is voided.
 * Run: --project=phone-390x844-light. Rows -> artifacts/<T57_OUT>/probe.jsonl
 */
import * as fs from 'fs';
import * as path from 'path';
import { ARTIFACTS, BASE, LOCATION, REST, SPA, expect, signIn, test, type APIRequestContext, type Page, type Response } from '../fixtures';
import { assertSynthetic } from '../data';

const PREFIX = process.env.T57_PREFIX ?? 'Zzps';
const OUT = path.join(ARTIFACTS, process.env.T57_OUT ?? 'ut-personas2-results');
const IDGEN_SOURCE = '8549f706-7e85-4c1d-9424-217d50a2988b';
const OPENMRS_ID = '05a29f94-c0ed-11e2-94be-8c13b969e334';
const FACILITY_VISIT = '7b0f5697-27e3-40c4-8bae-f4049abfb4ed';
const ORDER_ET = '39da3525-afe4-45ff-8977-c53b7b359158';
const CLINICIAN_ROLE = '240b26f9-dd88-4172-823d-4a8bfeb7841f';
const OUTPATIENT = '6f0c9a92-6f24-11e3-af88-005056821db0';
const WBC_CONCEPT = '678AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const WBC = 'White blood cells';

const log = (row: Record<string, unknown>) => {
  fs.mkdirSync(OUT, { recursive: true });
  fs.appendFileSync(path.join(OUT, 'probe.jsonl'), JSON.stringify({ at: new Date().toISOString(), ...row }) + '\n');
  console.log(`T57P ${JSON.stringify(row).slice(0, 1500)}`);
};
const j = async (api: APIRequestContext, u: string) => JSON.parse((await (await api.get(u)).text()) || '{}');

function watch(page: Page) {
  const seen: Array<Record<string, unknown>> = [];
  page.on('response', async (r: Response) => {
    const m = r.request().method();
    if (!['POST', 'PUT', 'DELETE'].includes(m) || !r.url().includes('/ws/')) return;
    if (/\/session|appointments\/search|conceptreferences/.test(r.url())) return;
    seen.push({ method: m, url: r.url().replace(BASE, '').replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ':id'), status: r.status(), request: (r.request().postData() ?? '').replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ':id').slice(0, 400), body: (await r.text().catch(() => '')).slice(0, 300) });
  });
  return seen;
}

test('TASK-0057 probe: front desk Start visit + lab tech Save results (server answers)', async ({ browser, api }, info) => {
  test.skip(info.project.name !== 'phone-390x844-light', 'runs once');
  test.setTimeout(300_000);
  const family = `${PREFIX}${Date.now().toString(36)}7`;
  const name = `Pia ${family}`;
  assertSynthetic({ name });
  const oid = (await (await api.post(`${REST}/idgen/identifiersource/${IDGEN_SOURCE}/identifier`, { data: {} })).json()).identifier;
  const pr = await api.post(`${REST}/patient`, { data: { person: { names: [{ givenName: 'Pia', familyName: family }], gender: 'F', birthdate: '1990-02-03' }, identifiers: [{ identifier: oid, identifierType: OPENMRS_ID, location: LOCATION, preferred: true }] } });
  expect(pr.ok()).toBeTruthy();
  const patient = (await pr.json()).uuid as string;
  try {
    for (const persona of ['frontdesk', 'nurse', 'therapist', 'physician']) {
      // Start visit from the summary dock (visit.start = Add Visits), the visit is ended + voided by admin after each try
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
      await signIn(ctx, persona, LOCATION);
      const page = await ctx.newPage();
      const seen = watch(page);
      await page.goto(`${SPA}/patient/${patient}/summary`);
      const dockStart = page.getByRole('group', { name: 'Visit actions' }).getByRole('button', { name: 'Start visit', exact: true });
      const shown = await dockStart.waitFor({ timeout: 30_000 }).then(() => true).catch(() => false);
      let msg = '';
      if (shown) {
        await page.waitForFunction(() => !document.querySelector('[data-testid="action-dock"][data-settling]'), null, { timeout: 10_000 }).catch(() => undefined);
        await page.waitForTimeout(1500);
        const dlg = page.getByRole('dialog', { name: 'Start a visit?' });
        await dockStart.click();
        if (!(await dlg.waitFor({ timeout: 5000 }).then(() => true).catch(() => false))) await dockStart.click();
        await expect(dlg).toBeVisible();
        await dlg.getByRole('button', { name: 'Start visit' }).click();
        await page.waitForTimeout(4000);
        msg = (await dlg.getByRole('alert').allInnerTexts().catch(() => [])).join(' | ');
      }
      log({ probe: 'start visit', persona, dockStartShown: shown, message: msg, writes: seen });
      for (const v of (await j(api, `${REST}/visit?patient=${patient}&includeInactive=true&v=custom:(uuid,stopDatetime)`)).results ?? []) {
        if (!v.stopDatetime) await api.post(`${REST}/visit/${v.uuid}`, { data: { stopDatetime: new Date().toISOString().replace('Z', '+0000') } });
        await api.delete(`${REST}/visit/${v.uuid}`);
      }
      await ctx.close();
    }

    // lab: admin visit + STAT WBC order, lab tech enters a normal value
    const v = await api.post(`${REST}/visit`, { data: { patient, visitType: FACILITY_VISIT, location: LOCATION, startDatetime: new Date(Date.now() - 60_000).toISOString().replace('Z', '+0000') } });
    const visit = (await v.json()).uuid as string;
    const s = await j(api, `${REST}/session?v=custom:(user:(uuid))`);
    const provider = (await j(api, `${REST}/provider?user=${s.user.uuid}&v=custom:(uuid)`)).results[0].uuid as string;
    const e = await api.post(`${REST}/encounter`, { data: { patient, encounterType: ORDER_ET, location: LOCATION, visit, encounterProviders: [{ provider, encounterRole: CLINICIAN_ROLE }], orders: [{ type: 'testorder', patient, concept: WBC_CONCEPT, careSetting: OUTPATIENT, orderer: provider, urgency: 'STAT' }] } });
    expect(e.ok()).toBeTruthy();
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
    await signIn(ctx, 'labtech', LOCATION);
    const page = await ctx.newPage();
    const seen = watch(page);
    await page.goto(`${SPA}/lab`);
    const req = page.getByRole('button', { name: `Open ${WBC} for ${name}` }).first();
    await expect(req).toBeVisible({ timeout: 30_000 });
    await req.click();
    const sheet = page.getByRole('dialog', { name: WBC });
    // same path as the journey (LT1): To do -> Enter results (Start test = fulfiller status only, 201 seen in run 1)
    await sheet.getByRole('button', { name: 'Enter results' }).click();
    const rs = page.getByRole('dialog', { name: `Results: ${WBC}` });
    await rs.getByLabel(WBC, { exact: true }).fill('7');
    await rs.getByRole('button', { name: 'Save results' }).click();
    await page.waitForTimeout(5000);
    log({ probe: 'lab save results', persona: 'labtech', message: (await rs.getByRole('alert').allInnerTexts().catch(() => [])).join(' | '), writes: seen });
    await page.screenshot({ path: path.join(OUT, 'P-labtech-save-results.png') });
    await ctx.close();

    // front desk on the EXISTING visit: Add to queue (Manage Queue Entries) + Book appointment (Manage Appointments)
    {
      const c3 = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
      await signIn(c3, 'frontdesk', LOCATION);
      const p3 = await c3.newPage();
      const w3 = watch(p3);
      await p3.goto(`${SPA}/patient/${patient}/summary`);
      const add = p3.getByRole('group', { name: 'Visit actions' }).getByRole('button', { name: 'Add to queue', exact: true });
      await add.waitFor({ timeout: 30_000 });
      await p3.waitForFunction(() => !document.querySelector('[data-testid="action-dock"][data-settling]'), null, { timeout: 10_000 }).catch(() => undefined);
      await p3.waitForTimeout(1500);
      const qd = p3.getByRole('dialog', { name: 'Add to queue' });
      await add.click();
      if (!(await qd.waitFor({ timeout: 5000 }).then(() => true).catch(() => false))) await add.click();
      await qd.getByRole('button', { name: 'Add to queue' }).click();
      await p3.waitForTimeout(4000);
      log({ probe: 'front desk add to queue (existing visit)', persona: 'frontdesk', message: (await p3.getByRole('alert').allInnerTexts().catch(() => [])).join(' | '), waiting: await p3.getByText(/Waiting · /).count(), writes: w3.splice(0) });
      await p3.goto(`${SPA}/patient/${patient}/summary`);
      const book = p3.getByRole('button', { name: /^Book( appointment)?$/ }).first();
      await book.waitFor({ timeout: 30_000 });
      await book.scrollIntoViewIfNeeded();
      await book.click();
      const sheet = p3.getByRole('dialog').filter({ hasText: 'Book appointment' });
      await expect(sheet).toBeVisible({ timeout: 15_000 });
      const services = sheet.getByRole('radiogroup', { name: 'Service' });
      if (!(await services.getByRole('radio', { checked: true }).count())) await services.getByRole('radio').first().click();
      await sheet.getByRole('button', { name: 'Tomorrow' }).click();
      await sheet.getByLabel('Time').fill('10:30');
      await sheet.getByRole('button', { name: 'Book', exact: true }).click();
      await p3.waitForTimeout(4000);
      log({ probe: 'front desk book appointment', persona: 'frontdesk', booked: await p3.getByText('Appointment booked.').count(), message: (await p3.getByRole('alert').allInnerTexts().catch(() => [])).join(' | '), writes: w3.splice(0) });
      await c3.close();
      // cancel what was booked / end the queue entry (admin)
      const appts = await (await api.post(`${REST}/appointments/search`, { data: { patientUuid: patient, startDate: new Date(Date.now() - 86400_000).toISOString() } })).json().catch(() => []);
      for (const a of Array.isArray(appts) ? appts : []) await api.post(`${REST}/appointments/${a.uuid}/status-change`, { data: { toStatus: 'Cancelled', onDate: new Date().toISOString() } });
      for (const q of (await j(api, `${REST}/queue-entry?isEnded=false&patient=${patient}&v=custom:(uuid)`)).results ?? []) await api.post(`${REST}/queue-entry/${q.uuid}`, { data: { endedAt: new Date().toISOString() } });
    }

    // Finish visit (visit.end = Edit Visits) per persona; admin re-opens a visit before each try
    for (const persona of ['physician', 'nurse', 'frontdesk', 'therapist']) {
      const open = (await j(api, `${REST}/visit?patient=${patient}&includeInactive=false&v=custom:(uuid)`)).results ?? [];
      if (!open.length) await api.post(`${REST}/visit`, { data: { patient, visitType: FACILITY_VISIT, location: LOCATION, startDatetime: new Date(Date.now() - 30_000).toISOString().replace('Z', '+0000') } });
      const c4 = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
      await signIn(c4, persona, LOCATION);
      const p4 = await c4.newPage();
      const w4 = watch(p4);
      await p4.goto(`${SPA}/patient/${patient}/summary`);
      const fin = p4.getByRole('group', { name: 'Visit actions' }).getByRole('button', { name: 'Finish visit', exact: true });
      const shown = await fin.waitFor({ timeout: 30_000 }).then(() => true).catch(() => false);
      let msg = '';
      if (shown) {
        await p4.waitForFunction(() => !document.querySelector('[data-testid="action-dock"][data-settling]'), null, { timeout: 10_000 }).catch(() => undefined);
        await p4.waitForTimeout(1500);
        const dlg = p4.getByRole('dialog', { name: 'Finish visit' });
        await fin.click();
        if (!(await dlg.waitFor({ timeout: 5000 }).then(() => true).catch(() => false))) await fin.click();
        await dlg.getByRole('button', { name: 'Finish visit', exact: true }).click();
        await p4.waitForTimeout(5000);
        msg = (await p4.getByRole('alert').allInnerTexts().catch(() => [])).join(' | ');
      }
      log({ probe: 'finish visit', persona, dockFinishShown: shown, message: msg, writes: w4 });
      await c4.close();
    }

    // therapist + front desk: a note / encounter into the EXISTING visit (no visit start needed)
    for (const persona of ['therapist']) {
      if (!((await j(api, `${REST}/visit?patient=${patient}&includeInactive=false&v=custom:(uuid)`)).results ?? []).length) {
        await api.post(`${REST}/visit`, { data: { patient, visitType: FACILITY_VISIT, location: LOCATION, startDatetime: new Date(Date.now() - 30_000).toISOString().replace('Z', '+0000') } });
      }
      const c2 =await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
      await signIn(c2, persona, LOCATION);
      const p2 = await c2.newPage();
      const w2 = watch(p2);
      await p2.goto(`${SPA}/patient/${patient}/notes/new`);
      await p2.getByLabel('Subjective', { exact: true }).fill('Synthetic probe: note into an existing visit.');
      await p2.getByLabel('Plan', { exact: true }).fill('Synthetic probe plan.');
      await p2.getByRole('button', { name: 'Save note' }).click();
      await p2.waitForTimeout(5000);
      log({ probe: 'note into existing visit', persona, message: (await p2.getByRole('alert').allInnerTexts().catch(() => [])).join(' | '), saved: await p2.getByText('Note saved.').count(), writes: w2 });
      await p2.screenshot({ path: path.join(OUT, `P-${persona}-note-existing-visit.png`) });
      await c2.close();
    }
  } finally {
    const done: Array<string> = [];
    for (const o of (await j(api, `${REST}/order?patient=${patient}&v=custom:(uuid,voided)`)).results ?? []) if (!o.voided) done.push(`void order ${(await api.delete(`${REST}/order/${o.uuid}`)).status()}`);
    for (const v of (await j(api, `${REST}/visit?patient=${patient}&includeInactive=true&v=custom:(uuid,stopDatetime,encounters:(uuid))`)).results ?? []) {
      for (const e of v.encounters ?? []) done.push(`void encounter ${(await api.delete(`${REST}/encounter/${e.uuid}`)).status()}`);
      if (!v.stopDatetime) await api.post(`${REST}/visit/${v.uuid}`, { data: { stopDatetime: new Date().toISOString().replace('Z', '+0000') } });
      done.push(`void visit ${(await api.delete(`${REST}/visit/${v.uuid}`)).status()}`);
    }
    for (const e of (await j(api, `${REST}/encounter?patient=${patient}&v=custom:(uuid)`)).results ?? []) done.push(`void encounter ${(await api.delete(`${REST}/encounter/${e.uuid}`)).status()}`);
    done.push(`void patient ${(await api.delete(`${REST}/patient/${patient}`)).status()}`);
    log({ probe: 'cleanup', done });
  }
});
