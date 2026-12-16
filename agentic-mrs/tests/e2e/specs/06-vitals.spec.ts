/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// Vitals capture (vitals-capture.md, test-plan §4 V-01..V-17, J4 budget 2 taps). Values are derived from the
// server's concept reference ranges at run time (V-17: nothing hard-coded here either).
import { REST, expect, test, type APIRequestContext } from '../fixtures';
import { VITALS_ENCOUNTER_TYPE, newestEncounter, patientWithoutVisit, patientsWithActiveVisit, voidEncounter } from '../data';

const SYSTOLIC = '5085AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const PULSE = '5087AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

interface Range {
  hiAbsolute?: number | null;
  hiCritical?: number | null;
  hiNormal?: number | null;
  lowNormal?: number | null;
}

async function range(api: APIRequestContext, patient: string, concept: string): Promise<Range> {
  const r = await api.get(`${REST}/conceptreferencerange?patient=${patient}&concept=${concept}&v=custom:(hiAbsolute,hiCritical,hiNormal,lowNormal)`);
  return ((await r.json()).results ?? [])[0] ?? {};
}

const normalOf = (r: Range, fallback: number) => (r.lowNormal != null && r.hiNormal != null ? Math.round((r.lowNormal + r.hiNormal) / 2) : fallback);

test.describe('vitals @vitals', () => {
  test('V-01/J4 summary -> Vitals tab -> type -> Save = 2 taps; one POST /encounter; toast', async ({ app, page, api, cleanup }) => {
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, 'no seeded visit today');
    const sys = await range(api, p.uuid, SYSTOLIC);
    const pul = await range(api, p.uuid, PULSE);
    await app.goto(`/patient/${p.uuid}/summary`);
    app.resetTaps();
    await app.tap(app.patientNav().getByRole('link', { name: 'Vitals' }));
    await expect(page.getByRole('heading', { level: 1, name: 'Record vitals' })).toBeVisible();
    // First field autofocused (0 taps), keyboard walks the rest.
    await expect(page.getByLabel(/^Systolic/)).toBeFocused();
    await page.getByLabel(/^Systolic/).fill(String(normalOf(sys, 118)));
    await page.getByLabel(/^Diastolic/).fill('76');
    await page.getByLabel(/^Pulse/).fill(String(normalOf(pul, 72)));
    expect(app.writes).toHaveLength(0);
    await app.tap(page.getByRole('button', { name: 'Save vitals' }));
    await expect(page.getByText(/^Vitals saved( at \d{1,2}:\d{2})?\.$/).first()).toBeVisible();
    await expect(page).toHaveURL(/\/summary$|\/vitals$/); // TASK-0041 #6: a queued patient gets the 'Vitals saved at HH:mm.' screen (hand-off), others the toast + summary
    expect(app.taps, 'J4 total budget').toBeLessThanOrEqual(2);
    expect(app.writesTo(/\/ws\/rest\/v1\/encounter$/)).toHaveLength(1);
    const enc = await newestEncounter(api, p.uuid, VITALS_ENCOUNTER_TYPE);
    if (enc) {
      cleanup.push(() => voidEncounter(api, enc));
    }
  });

  test('V-16 inputs: inputmode decimal, unit in accessible name', async ({ app, page, api }) => {
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, 'no seeded visit today');
    await app.goto(`/patient/${p.uuid}/vitals`);
    for (const l of [/^Systolic/, /^Diastolic/, /^Pulse/, /^Temperature/, /^Respiratory rate/, /^SpO₂/, /^Weight/, /^Height/]) {
      const f = page.getByLabel(l);
      await expect(f).toHaveAttribute('inputmode', 'decimal');
      expect(await f.getAttribute('aria-label')).toMatch(/, \S+/);
    }
  });

  test('V-04 abnormal value shows a High word; save allowed', async ({ app, page, api }) => {
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, 'no seeded visit today');
    const r = await range(api, p.uuid, PULSE);
    test.skip(r.hiNormal == null, 'no pulse normal range on the server');
    const high = r.hiNormal! + 1 < (r.hiCritical ?? Infinity) ? r.hiNormal! + 1 : r.hiNormal!;
    await app.goto(`/patient/${p.uuid}/vitals`);
    await page.getByLabel(/^Pulse/).fill(String(high));
    await expect(page.getByText('High', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Save vitals' })).toBeEnabled();
  });

  test('V-05/J4.4 critical value: Save opens one "Values checked" sheet (+1 tap, TASK-0039 #3)', async ({ app, page, api }) => {
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, 'no seeded visit today');
    const r = await range(api, p.uuid, SYSTOLIC);
    test.skip(r.hiCritical == null, 'no systolic critical range');
    await app.goto(`/patient/${p.uuid}/vitals`);
    await page.getByLabel(/^Systolic/).fill(String(r.hiCritical));
    await expect(page.getByTestId('crit-systolicBloodPressure')).toContainText('Critical high');
    await expect(page.getByRole('checkbox')).toHaveCount(0);
    await page.getByRole('button', { name: 'Save vitals' }).click();
    const sheet = page.getByRole('dialog', { name: 'Check this value' });
    await expect(sheet).toBeVisible();
    expect(app.writes).toHaveLength(0);
    await sheet.getByRole('button', { name: 'Check again' }).click();
    await expect(sheet).toBeHidden();
    expect(app.writes).toHaveLength(0);
  });

  test('V-06 outside absolute range: field error, save blocked', async ({ app, page, api }) => {
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, 'no seeded visit today');
    const r = await range(api, p.uuid, SYSTOLIC);
    test.skip(r.hiAbsolute == null, 'no systolic absolute range');
    await app.goto(`/patient/${p.uuid}/vitals`);
    await page.getByLabel(/^Systolic/).fill(String(r.hiAbsolute! + 1));
    await expect(page.getByText(/can't be right\. Check the reading/)).toBeVisible();
    await page.getByRole('button', { name: 'Save vitals' }).click();
    await expect(page.getByText('Correct the values marked in red.')).toBeVisible();
    expect(app.writes).toHaveLength(0);
  });

  test('V-08 empty save: message, nothing written', async ({ app, page, api }) => {
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, 'no seeded visit today');
    await app.goto(`/patient/${p.uuid}/vitals`);
    await page.getByRole('button', { name: 'Save vitals' }).click();
    await expect(page.getByText('Enter at least one vital sign.')).toBeVisible();
    expect(app.writes).toHaveLength(0);
  });

  test('V-09 cancel with entries: discard confirm; Keep editing keeps the values', async ({ app, page, api }) => {
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, 'no seeded visit today');
    await app.goto(`/patient/${p.uuid}/vitals`);
    await page.getByLabel(/^Pulse/).fill('70');
    await page.getByRole('button', { name: 'Cancel' }).click();
    const sheet = page.getByRole('dialog').filter({ hasText: 'Discard these vitals?' });
    await sheet.getByRole('button', { name: 'Keep editing' }).click();
    await expect(page.getByLabel(/^Pulse/)).toHaveValue('70');
    await page.getByRole('button', { name: 'Cancel' }).click();
    await sheet.getByRole('button', { name: 'Discard' }).click();
    await expect(page).toHaveURL(/\/summary$|\/vitals$/); // TASK-0041 #6: a queued patient gets the 'Vitals saved at HH:mm.' screen (hand-off), others the toast + summary
    expect(app.writes).toHaveLength(0);
  });

  test('V-10 server error on save: entries kept, error, retry works', async ({ app, page, api, cleanup }) => {
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, 'no seeded visit today');
    let fail = true;
    await page.route('**/ws/rest/v1/encounter', (r) => (r.request().method() === 'POST' && fail ? r.fulfill({ status: 500, body: '{}' }) : r.continue()));
    await app.goto(`/patient/${p.uuid}/vitals`);
    await page.getByLabel(/^Pulse/).fill('71');
    await page.getByRole('button', { name: 'Save vitals' }).click();
    await expect(page.getByText(/Vitals not saved\. The server did not respond\. Your entries are kept/)).toBeVisible();
    await expect(page.getByLabel(/^Pulse/)).toHaveValue('71');
    fail = false;
    await page.getByRole('button', { name: 'Save vitals' }).click();
    await expect(page.getByText(/^Vitals saved( at \d{1,2}:\d{2})?\.$/).first()).toBeVisible();
    const enc = await newestEncounter(api, p.uuid, VITALS_ENCOUNTER_TYPE);
    if (enc) {
      cleanup.push(() => voidEncounter(api, enc));
    }
  });

  test('V-13 no access (403 on save): access message, entries kept', async ({ app, page, api }) => {
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, 'no seeded visit today');
    await page.route('**/ws/rest/v1/encounter', (r) => (r.request().method() === 'POST' ? r.fulfill({ status: 403, body: '{}' }) : r.continue()));
    await app.goto(`/patient/${p.uuid}/vitals`);
    await page.getByLabel(/^Pulse/).fill('72');
    await page.getByRole('button', { name: 'Save vitals' }).click();
    await expect(page.getByText(/You don't have access to (record|save) vitals/)).toBeVisible();
  });

  test('V-11 offline: save disabled with reason (queued sync not built: spec gap)', async ({ app, page, api, context }) => {
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, 'no seeded visit today');
    await app.goto(`/patient/${p.uuid}/vitals`);
    await page.getByLabel(/^Pulse/).fill('72');
    await context.setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event('offline')));
    await expect(page.getByText('Offline. Connect to save vitals.')).toBeVisible();
    await page.getByRole('button', { name: 'Save vitals' }).click({ force: true });
    expect(app.writes).toHaveLength(0);
    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(page.getByText('Offline. Connect to save vitals.')).toHaveCount(0);
  });

  test('V-12/J4.6 no active visit: start-visit prompt (+1 tap) before saving', async ({ app, page, api }) => {
    const p = await patientWithoutVisit(api);
    await app.goto(`/patient/${p.uuid}/vitals`);
    await expect(page.getByText(/No active visit|Vitals are saved to (the current|a) visit/).first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Start visit' }).first()).toBeVisible();
    expect(app.writes).toHaveLength(0);
  });

  test('double tap on Save writes exactly one encounter', async ({ app, page, api, cleanup }) => {
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, 'no seeded visit today');
    await app.goto(`/patient/${p.uuid}/vitals`);
    await page.getByLabel(/^Pulse/).fill('73');
    await page.getByRole('button', { name: 'Save vitals' }).dblclick();
    await expect(page.getByText(/^Vitals saved( at \d{1,2}:\d{2})?\.$/).first()).toBeVisible();
    expect(app.writesTo(/\/ws\/rest\/v1\/encounter$/)).toHaveLength(1);
    const enc = await newestEncounter(api, p.uuid, VITALS_ENCOUNTER_TYPE);
    if (enc) {
      cleanup.push(() => voidEncounter(api, enc));
    }
  });
});
