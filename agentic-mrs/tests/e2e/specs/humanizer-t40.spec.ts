/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * TASK-0040 phone part (humanizer), every project (360x800 / 390x844, light / dark). WRITE-FREE: every REST/FHIR write
 * and the assistant call are answered by the test (never reach the server), so 0 rows are left behind.
 * #1 Today tile = unacknowledged critical results (module list, this location) -> Tasks -> Results -> Acknowledge (4 taps)
 * #3 lab search without unit duplicates; "Diabetes review" set (Draft, urine ACR not orderable)
 * #4 vaccines: Pentavalent + JE offered and mapped by the schedule; misleading names hidden
 * #5 chart context carries the queue state.
 * Synthetic patients only (the seeded "Test Scenario-*" patients).
 */
import { AxeBuilder, LOCATION, REST, expect, test, type Page } from '../fixtures';

const CRITK = { uuid: 'e508fa15-1060-4ba9-94cf-405d743e17e4', name: 'Test Scenario-CritK' };
const CHILD = { uuid: 'c6f58bbd-cf47-4cc6-a47b-05e5c20c8d3a', name: 'Test Scenario-Child' };
const DMHTN = { uuid: 'cac64717-ad19-4485-a50d-519f95e886c2', name: 'Test Scenario-DMHTN' };
const TRIAGE = { uuid: '15ebfa74-0fbf-48ae-a9f1-6517315c0072', name: 'Test Scenario-Triage' };
const VITALS = ['5085', '5086', '5087', '5088', '5242', '5092', '5089', '5090', '1342'].map((c) => `${c}${'A'.repeat(36 - c.length)}`);

function synthetic(p: { name: string }) {
  expect(p.name, 'synthetic patients only').toMatch(/^Test Scenario-/);
}

type Sent = { method: string; url: string; body: unknown };
async function captureWrites(page: Page, withAssist = true): Promise<Array<Sent>> {
  const sent: Array<Sent> = [];
  await page.route(withAssist ? /\/ws\/(rest|fhir2)\/|\/agenticmrs-ai\/v1\/assist/ : /\/ws\/(rest|fhir2)\//, async (route) => {
    const r = route.request();
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(r.method()) || /\/session(\?|$)|\/appointments\/search|\/conceptreferences/.test(r.url())) {
      return route.fallback();
    }
    let body: unknown = r.postData();
    try {
      body = JSON.parse(r.postData() ?? '');
    } catch {
      /* keep text */
    }
    sent.push({ method: r.method(), url: r.url(), body });
    return route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":{"message":"e2e: not sent"}}' });
  });
  return sent;
}
async function axe(page: Page, what: string) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  expect.soft(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`), `axe on ${what}`).toEqual([]);
}
const noSidewaysScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

test.describe('TASK-0040 phone @t40', () => {
  test('#1 Today tile = unacknowledged criticals here -> Tasks -> Results -> Acknowledge: 4 taps, words and plurals right', async ({ app, page, api }, info) => {
    synthetic(CRITK);
    // what the server says is open for this location (one row per patient + test, vital signs left out)
    const raw = await (await api.get(`${REST}/agenticmrs/criticalresult?unacknowledged=true&location=${LOCATION}&windowHours=72&limit=100&v=default`)).json();
    const keys = new Set<string>();
    for (const r of raw.results as Array<{ patient: { uuid: string }; obs: { concept: { uuid: string } } }>) {
      if (!VITALS.includes(r.obs.concept.uuid)) {
        keys.add(`${r.patient.uuid}|${r.obs.concept.uuid}`);
      }
    }
    const n = keys.size;
    expect(n, 'seeded CritK has an open critical potassium').toBeGreaterThan(0);
    const sent = await captureWrites(page);
    await app.goto('/today');
    const tile = page.getByRole('button', { name: n === 1 ? /^1 critical result not acknowledged yet, for 1 patient\./ : new RegExp(`^${n} critical results not acknowledged yet, for \\d+ patients?\\.`) });
    await expect(tile).toBeVisible();
    await expect(tile).toContainText('Not acknowledged · last 72 h');
    await axe(page, 'today');
    await app.shot(`t40-today-${info.project.name}`);
    app.resetTaps();
    await app.tap(tile);
    await expect(page).toHaveURL(/\/tasks#critical$/);
    await expect(page.getByRole('heading', { name: 'Critical results to acknowledge' })).toBeVisible();
    await expect(page.locator('#amrs-critical').getByRole('listitem')).toHaveCount(n);
    const row = page.getByRole('button', { name: new RegExp(`^${CRITK.name}, .*potassium.*Critical high`, 'i') }).first();
    await expect(row).toBeVisible();
    await expect(row).toContainText(/mmol\/L/); // the unit, looked up per test
    await axe(page, 'tasks');
    await app.shot(`t40-tasks-${info.project.name}`);
    expect(await noSidewaysScroll(page)).toBe(true);
    await app.tap(row);
    await expect(page).toHaveURL(new RegExp(`/patient/${CRITK.uuid}/results`));
    const ack = page.getByRole('button', { name: /^Acknowledge .*potassium/i }).first();
    await expect(ack).toBeVisible();
    const box = await ack.boundingBox();
    expect(Math.round(box!.height)).toBeGreaterThanOrEqual(36); // sm pill, 48 px hit area via ::after (kit.scss)
    await axe(page, 'results with Acknowledge');
    await app.shot(`t40-results-${info.project.name}`);
    await app.tap(ack);
    const sheet = page.getByRole('dialog', { name: 'Acknowledge this critical result?' });
    await expect(sheet).toContainText(/stays here and leaves the safety alerts and the Today count/);
    await axe(page, 'acknowledge sheet');
    await app.tap(sheet.getByRole('button', { name: 'Acknowledge', exact: true }));
    await expect.poll(() => sent.filter((s) => /criticalresultack/.test(s.url)).length).toBeGreaterThan(0);
    expect(app.taps).toBe(4);
    expect((sent.find((s) => /criticalresultack/.test(s.url))!.body as { action: string }).action).toBe('REVIEWED');
    await expect(sheet.getByRole('alert')).toContainText("Not acknowledged. The server didn't take it."); // answered 500 here
  });

  test('#2 acknowledged results name the person (module person.display), never the login', async ({ app, page }, info) => {
    synthetic(CRITK);
    // the module row as served today, with one acknowledgement added by the test (read-only: GET answered here)
    await page.route(/\/agenticmrs\/criticalresult\?patient=/, async (route) => {
      const res = await route.fetch();
      const body = await res.json();
      // every critical of the patient acknowledged once (a test leaves "Not acknowledged" only when all its values are)
      for (const row of body.results ?? []) {
        row.acknowledged = true;
        row.acknowledgements = [
          { uuid: `e2e-${row.uuid}`, acknowledgedBy: { uuid: 'u', display: 'persona-physician', person: { uuid: 'p', display: 'Test Physician Persona' } }, dateAcknowledged: new Date().toISOString(), action: 'ACTION_TAKEN' },
        ];
      }
      await route.fulfill({ response: res, json: body });
    });
    await app.goto(`/patient/${CRITK.uuid}/results`);
    await expect(page.getByText(/Acknowledged by Test Physician Persona · Today \d\d:\d\d · Action taken/).first()).toBeVisible();
    await expect(page.locator('main')).not.toContainText('persona-physician');
    await app.shot(`t40-acked-${info.project.name}`);
  });

  test('#3 lab search without unit duplicates; Diabetes review set: Draft, 4 tests, eGFR calculated, urine ACR not orderable', async ({ app, page }, info) => {
    synthetic(DMHTN);
    const sent = await captureWrites(page);
    await app.goto(`/patient/${DMHTN.uuid}/orders/new`);
    // no active visit: the form offers Start visit first; close it (ordering is checked up to the basket, no write)
    const startVisit = page.getByRole('dialog', { name: 'Start a visit to place an order?' });
    if (await startVisit.isVisible().catch(() => false)) {
      await startVisit.getByRole('button', { name: 'Cancel' }).click();
    }
    const search = page.getByRole('searchbox').or(page.getByLabel(/Search tests|Find a test|Search/)).first();
    await search.fill('creat');
    await expect(page.getByRole('radio', { name: /Serum creatinine/i }).first()).toBeVisible();
    await expect(page.getByRole('radio', { name: /mg\/dL/i })).toHaveCount(0);
    await search.fill('');
    await app.tap(page.getByRole('radio', { name: 'Sets' }));
    // TASK-0042 #9 (ui-tester update): urine ACR moved into the set's tests, so 5 items and no "not orderable" line
    const set = page.getByRole('radio', { name: /Diabetes review.*5 items · Draft/ });
    await expect(set).toBeVisible();
    await app.tap(set);
    await expect(page.getByText('Draft', { exact: true })).toBeVisible();
    await expect(page.getByText('Calculated from Serum creatinine, no order')).toBeVisible();
    await expect(page.getByText('Not orderable here yet')).toHaveCount(0);
    await axe(page, 'diabetes review set');
    await app.shot(`t40-set-${info.project.name}`);
    expect(await noSidewaysScroll(page)).toBe(true);
    await app.tap(page.getByRole('button', { name: 'Add 5 to basket' }));
    await expect(page.getByRole('heading', { name: 'Basket (5)' })).toBeVisible();
    expect(sent.length).toBe(0);
  });

  test('#4 vaccines: Pentavalent + JE offered under clear names, mapped by the schedule; misleading names hidden', async ({ app, page }, info) => {
    synthetic(CHILD);
    await captureWrites(page);
    await app.goto(`/patient/${CHILD.uuid}/immunizations`);
    await expect(page.getByText(/JE/).first()).toBeVisible();
    await expect(page.locator('main')).not.toContainText('not set up on this server'); // JE now recordable
    const give = page.getByTestId('give-vaccines');
    if (await give.isEnabled()) {
      await app.tap(give);
      const sheet = page.getByRole('dialog', { name: 'Give vaccines' });
      await expect(sheet).toBeVisible();
      await expect(sheet.getByText(/JE \(Japanese encephalitis\)/).first()).toBeVisible();
      await expect(sheet.getByText(/Pentavalent \(DTP-HepB-Hib\)|Diphtheria tetanus and pertussis/).first()).toBeVisible();
      await expect(sheet).not.toContainText('Pentavalent pneumovax');
      await expect(sheet.getByRole('checkbox', { name: /^None$|^Other$/ })).toHaveCount(0);
      await axe(page, 'give vaccines');
      await app.shot(`t40-vaccines-${info.project.name}`);
    }
  });

  test('#5 the chart assistant request carries the queue state (queue, status, priority)', async ({ app, page }) => {
    synthetic(TRIAGE);
    const sent = await captureWrites(page);
    await app.goto(`/patient/${TRIAGE.uuid}/summary`);
    await expect(page.getByText(/Waiting · Outpatient Triage/)).toBeVisible();
    await app.openAssistant('patient');
    await page.getByLabel('Ask the assistant').fill('send her to the doctor now, urgent');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect.poll(() => sent.filter((s) => /\/assist/.test(s.url)).length, { timeout: 30_000 }).toBeGreaterThan(0);
    const body = sent.find((s) => /\/assist/.test(s.url))!.body as { context: { chart?: { queue?: Record<string, string> | null } } };
    expect(body.context.chart?.queue).toMatchObject({ queue: 'Outpatient Triage', status: 'Waiting' });
  });

  test('#5 live gateway: hand-off -> "Open Send to…" prefilled (Consultation, Urgent); vaccines -> "Open Give vaccines" ticked; 0 writes @live-ai', async ({ app, page }, info) => {
    test.skip(info.project.name !== 'phone-390x844-light', 'live gateway check runs once, on 390x844 light');
    test.setTimeout(240_000);
    synthetic(TRIAGE);
    synthetic(CHILD);
    const sent = await captureWrites(page, false); // REST/FHIR writes answered here; the assistant call is real
    await app.goto(`/patient/${TRIAGE.uuid}/summary`);
    await expect(page.getByText(/Waiting · Outpatient Triage/)).toBeVisible();
    await app.openAssistant('patient');
    await page.getByLabel('Ask the assistant').fill('send her to the doctor now, urgent');
    const r1 = page.waitForResponse((r) => /\/agenticmrs-ai\/v1\/assist/.test(r.url()) && r.request().method() === 'POST', { timeout: 120_000 });
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    const req1 = (await r1).request().postDataJSON() as { context: { chart?: { queue?: unknown; immunizations?: unknown } } };
    expect(req1.context.chart?.queue).toMatchObject({ queue: 'Outpatient Triage', status: 'Waiting' });
    expect(Array.isArray(req1.context.chart?.immunizations)).toBe(true);
    const open = page.getByRole('button', { name: 'Open Send to…' });
    await expect(open).toBeVisible({ timeout: 60_000 });
    await app.shot(`t40-ai-sendto-card-${info.project.name}`);
    await open.click();
    const sheet = page.getByRole('dialog', { name: 'Send to another queue' });
    await expect(sheet.getByRole('radio', { name: /Consultation/ })).toHaveAttribute('aria-checked', 'true');
    await expect(sheet.getByRole('radio', { name: 'Urgent', exact: true })).toHaveAttribute('aria-checked', 'true');
    await expect(sheet.getByTestId('send-to-assist')).toBeVisible();
    await axe(page, 'send-to from assistant');
    await app.shot(`t40-ai-sendto-sheet-${info.project.name}`);
    await sheet.getByRole('button', { name: 'Cancel' }).click();

    await app.goto(`/patient/${CHILD.uuid}/summary`);
    await app.openAssistant('patient');
    await page.getByLabel('Ask the assistant').fill('give penta 3, OPV 3 and fIPV today');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    const give = page.getByRole('button', { name: 'Open Give vaccines' });
    await expect(give).toBeVisible({ timeout: 120_000 });
    await app.shot(`t40-ai-give-card-${info.project.name}`);
    await give.click();
    await expect(page).toHaveURL(new RegExp(`/patient/${CHILD.uuid}/immunizations`));
    const gsheet = page.getByRole('dialog', { name: 'Give vaccines' });
    await expect(gsheet.getByTestId('give-assist')).toBeVisible({ timeout: 30_000 });
    const ticked = await gsheet.locator('[role="checkbox"][aria-checked="true"]').count();
    expect(ticked).toBeGreaterThanOrEqual(2);
    await expect(gsheet.getByRole('checkbox', { name: /^Pentavalent-3/ })).toHaveAttribute('aria-checked', 'true');
    await expect(gsheet.getByRole('checkbox', { name: /^OPV-3/ })).toHaveAttribute('aria-checked', 'true');
    await axe(page, 'give vaccines from assistant');
    await app.shot(`t40-ai-give-sheet-${info.project.name}`);
    expect(sent.length, 'nothing written').toBe(0);
  });
});

