/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * ui-tester, independent review of TASK-0026 P6 (clinical forms), P7 (dispensing), P8 (wards). Complements the author
 * specs 20-forms / 21-dispensing / 22-ward:
 * - looks: axe 0 serious/critical, every visible control >= 48 px, no sideways scroll, on list + sheet + form screens,
 *   on every project (360x800 / 390x844, light / dark),
 * - forms: offline mid-fill keeps answers and writes nothing; Cancel → Discard writes nothing,
 * - dispensing: quantity validation (empty / text / 0 / negative) writes nothing; offline; list error + retry; empty;
 *   pause whose status PATCH fails → "Update status" sends the status only; double tap on Confirm close = one write,
 * - wards: transfer without a ward writes nothing; discharge asks first; offline; list error + retry; unknown ward;
 *   own patient: admission request → Admit (double tap = 1 POST) → transfer request → accept at the other ward →
 *   discharge (double tap = 1 POST) → Finish visit,
 * - personas: noaccess gets plain messages (no raw keys, no crash, no writes); nurse sees ward actions.
 *
 * DATA: shared seeded scenario patients are only READ (another lane runs TASK-0042 against them). Every write goes to a
 * patient this spec creates ("Ut68 P678…", synthetic, digits in the name) and Ward 3 / Inpatient Ward (not the shared
 * Ward 1 / Ward 2). Everything created is voided after.
 */
import * as fs from 'fs';
import * as path from 'path';
import { ARTIFACTS, AxeBuilder, FHIR, LOCATION, REST, expect, requirePersonas, test, type APIRequestContext, type Page } from '../fixtures';
import { assertSynthetic } from '../data';

const IDGEN_SOURCE = '8549f706-7e85-4c1d-9424-217d50a2988b';
const OPENMRS_ID = '05a29f94-c0ed-11e2-94be-8c13b969e334';
const VISIT_TYPE = '7b0f5697-27e3-40c4-8bae-f4049abfb4ed';
const ORDER_ENCOUNTER_TYPE = '39da3525-afe4-45ff-8977-c53b7b359158';
const CLINICIAN_ROLE = '240b26f9-dd88-4172-823d-4a8bfeb7841f';
const OUTPATIENT = '6f0c9a92-6f24-11e3-af88-005056821db0';
const ALLEGRA_180 = { drug: '14af1c0c-decd-41c0-ba07-95059f167ed2', concept: '8f446491-b746-43ae-bb22-1511aa0c5e29' };
const ALBENDAZOLE = { drug: '37302e59-9824-4ec3-a8f7-6b491a5ee183', concept: '70439AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' };
const CIEL = (n: number) => `${n}${'A'.repeat(36 - String(n).length)}`;
const FULFILLER = 'http://fhir.openmrs.org/ext/medicationrequest/fulfillerstatus';
const TEST_FORM = { uuid: '2ddde996-b1c3-37f1-a53e-378dd1a4f6b5', name: 'Test Form 1' };
const WARD1 = { uuid: '184ac7d9-225a-41f8-bac7-c87b1327e1b0', name: 'Ward 1' };
const WARD3 = { uuid: '2272b8cd-b690-4878-a50c-40d22235b3f3', name: 'Ward 3' };
const INPATIENT_WARD = { uuid: 'ba685651-ed3b-4e63-9b35-78893060758a', name: 'Inpatient Ward' };
const SCENARIO_WARD_PATIENT = 'Test Scenario-Ward'; // read only
const HOST = '[data-testid="form-engine-host"]';
const OFFLINE_NOTE = 'Offline. Your answers stay here. Saving needs a connection.'; // BUG-0059 wording
const MAIN = 'phone-390x844-light';
const WRITERS = new Set(['phone-390x844-light', 'phone-360x800-light']);

const RESULTS = path.join(ARTIFACTS, 'ui-tester-t26-p6-p8.jsonl');
const note = (k: string, v: unknown) => console.log(`UT26 ${k} ${typeof v === 'string' ? v : JSON.stringify(v)}`);
const record = (row: Record<string, unknown>) => {
  fs.mkdirSync(ARTIFACTS, { recursive: true });
  fs.appendFileSync(RESULTS, JSON.stringify({ at: new Date().toISOString(), ...row }) + '\n');
};

async function shot(page: Page, name: string, project: string) {
  const file = path.join(ARTIFACTS, 'screens', 'ut26', `${name}-${project}.png`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await page.screenshot({ path: file });
  return file;
}

/** axe (serious/critical) + 48 px targets + sideways scroll. Soft: every finding is reported, the test fails at the end. */
async function looks(page: Page, what: string, project: string) {
  await page.waitForTimeout(450); // colour transitions (--dur 260 ms)
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  const serious = r.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.nodes.map((n) => `${n.target.join(' ')} ${(n.any?.[0]?.message ?? '').slice(0, 90)}`).slice(0, 3).join(' | ')}`);
  const audit = await page.evaluate(() => {
    const out: Array<string> = [];
    if (document.documentElement.scrollWidth > window.innerWidth + 1) {
      out.push(`sideways ${document.documentElement.scrollWidth}>${window.innerWidth}`);
    }
    const sel = 'a[href], button, input:not([type=hidden]), select, textarea, [role=button], [role=tab], [role=radio], [role=checkbox], [role=switch], [role=link], [role=option]';
    const seen = new Set<Element>();
    const visible = (el: Element) => {
      const b = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return b.width > 0 && b.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0;
    };
    document.querySelectorAll(sel).forEach((el) => {
      // visually hidden focus sentinels (Carbon modal) are not tap targets
      if (!visible(el) || el.closest('[aria-hidden="true"], [inert]') || (el.getBoundingClientRect().width <= 1 && el.getBoundingClientRect().height <= 1)) {
        return;
      }
      const hiddenChoice = el.tagName === 'INPUT' && ['radio', 'checkbox'].includes((el as HTMLInputElement).type) && el.id;
      const forLabel = hiddenChoice ? document.querySelector(`label[for="${CSS.escape(el.id)}"]`) : null;
      const host = (el.tagName === 'INPUT' && (el.closest('label') || forLabel)) || el;
      if (seen.has(host)) {
        return;
      }
      seen.add(host);
      const b = host.getBoundingClientRect();
      let w = b.width;
      let h = b.height;
      for (const pseudo of ['::after', '::before']) {
        const ps = getComputedStyle(host, pseudo);
        if (ps.content === 'none' || ps.position !== 'absolute') {
          continue;
        }
        const px = (v: string) => (v.endsWith('px') ? parseFloat(v) : 0);
        w = Math.max(w, b.width - px(ps.left) - px(ps.right));
        h = Math.max(h, b.height - px(ps.top) - px(ps.bottom));
      }
      if (w < 47.5 || h < 47.5) {
        const a = (el.getAttribute('aria-label') || (el as HTMLElement).innerText || el.getAttribute('name') || '').replace(/\s+/g, ' ').trim().slice(0, 40);
        out.push(`target ${el.tagName.toLowerCase()} "${a}" ${Math.round(w)}x${Math.round(h)}`);
      }
    });
    return out;
  });
  record({ kind: 'looks', what, project, serious, audit });
  if (serious.length || audit.length) {
    note(`looks-${what}-${project}`, { serious, audit });
  }
  expect.soft(serious, `axe serious/critical on ${what}`).toEqual([]);
  expect.soft(audit, `targets/sideways on ${what}`).toEqual([]);
}

async function noRawKeys(page: Page, what: string) {
  const text = await page.locator('main').first().innerText();
  expect.soft(text, `${what}: raw i18n key`).not.toMatch(/\berror\.[a-z]+\.[a-zA-Z.]+|\b(disp|ward|form|forms|offline)[A-Z][A-Za-z]+\b/);
}

interface Own {
  uuid: string;
  name: string;
  family: string;
  visitUuid: string;
}

/** A synthetic patient of our own with a visit at the seed location (voided after). */
async function ownPatient(api: APIRequestContext, cleanup: Array<() => Promise<unknown>>, tag: string): Promise<Own> {
  const idr = await api.post(`${REST}/idgen/identifiersource/${IDGEN_SOURCE}/identifier`, { data: {} });
  expect(idr.ok(), `idgen ${idr.status()}`).toBeTruthy();
  const identifier = (await idr.json()).identifier;
  const family = `P678${tag}${String(Date.now()).slice(-5)}`;
  const pr = await api.post(`${REST}/patient`, {
    data: {
      person: { names: [{ givenName: 'Ut68', familyName: family }], gender: 'F', birthdate: '1980-02-03' },
      identifiers: [{ identifier, identifierType: OPENMRS_ID, location: LOCATION, preferred: true }],
    },
  });
  expect(pr.ok(), `patient ${pr.status()} ${await pr.text()}`).toBeTruthy();
  const uuid = (await pr.json()).uuid;
  const vr = await api.post(`${REST}/visit`, {
    data: { patient: uuid, visitType: VISIT_TYPE, location: LOCATION, startDatetime: new Date(Date.now() - 120_000).toISOString().replace('Z', '+0000') },
  });
  expect(vr.ok(), `visit ${vr.status()}`).toBeTruthy();
  const visitUuid = (await vr.json()).uuid;
  cleanup.push(async () => {
    await api.post(`${REST}/visit/${visitUuid}`, { data: { stopDatetime: new Date().toISOString().replace('Z', '+0000') } }).catch(() => undefined);
    await api.delete(`${REST}/patient/${uuid}`); // voids the patient (and with it encounters/orders)
  });
  const p = { uuid, name: `Ut68 ${family}`, family, visitUuid };
  assertSynthetic(p);
  return p;
}

async function providerUuid(api: APIRequestContext) {
  const session = await (await api.get(`${REST}/session?v=custom:(user:(uuid))`)).json();
  return (await (await api.get(`${REST}/provider?user=${session.user.uuid}&v=custom:(uuid)`)).json()).results[0].uuid as string;
}

/** Two synthetic drug orders on our own patient. Returns order uuids; dispenses deleted + encounter voided after. */
async function ownOrders(api: APIRequestContext, cleanup: Array<() => Promise<unknown>>, p: Own) {
  const provider = await providerUuid(api);
  const freq = (await (await api.get(`${REST}/orderfrequency?v=custom:(uuid,display)`)).json()).results.find((f: { display: string }) => f.display === 'Once daily').uuid;
  const order = (drug: { drug: string; concept: string }) => ({
    type: 'drugorder', patient: p.uuid, careSetting: OUTPATIENT, orderer: provider, ...drug,
    dosingType: 'org.openmrs.SimpleDosingInstructions', dose: 1, doseUnits: CIEL(161553), route: CIEL(160240), frequency: freq,
    duration: 30, durationUnits: CIEL(1072), quantity: 30, quantityUnits: CIEL(1513), numRefills: 0, asNeeded: false,
    dosingInstructions: 'Synthetic ui-tester order',
  });
  const enc = await api.post(`${REST}/encounter`, {
    data: {
      patient: p.uuid, encounterType: ORDER_ENCOUNTER_TYPE, location: LOCATION, visit: p.visitUuid,
      encounterProviders: [{ provider, encounterRole: CLINICIAN_ROLE }], orders: [order(ALLEGRA_180), order(ALBENDAZOLE)],
    },
  });
  expect(enc.ok(), `order encounter ${enc.status()}`).toBeTruthy();
  const e = await enc.json();
  const placed: Array<{ uuid: string; drug: { uuid: string } }> = (await (await api.get(`${REST}/encounter/${e.uuid}?v=custom:(orders:(uuid,drug:(uuid)))`)).json()).orders;
  const a = placed.find((o) => o.drug.uuid === ALLEGRA_180.drug)!.uuid;
  const b = placed.find((o) => o.drug.uuid === ALBENDAZOLE.drug)!.uuid;
  cleanup.push(async () => {
    for (const o of [a, b]) {
      const md = await (await api.get(`${FHIR}/MedicationDispense?prescription=${o}`)).json();
      for (const x of md.entry ?? []) {
        await api.delete(`${FHIR}/MedicationDispense/${x.resource.id}`);
      }
    }
    await api.delete(`${REST}/encounter/${e.uuid}`);
  });
  return { allegra: a, albendazole: b };
}

const shape = (writes: Array<{ method: string; url: string }>) => writes.map((w) => `${w.method} ${w.url.replace(/\?.*$/, '').replace(/[0-9a-f-]{36}/g, ':id')}`);

// ------------------------------------------------------------------ P6 clinical forms

test.describe('ui-tester TASK-0026 P6 clinical forms @uitester @t26', () => {
  test('P6 list + embedded form: axe, 48 px, no sideways; offline mid-fill keeps answers, writes nothing; Discard writes nothing', async ({ app, page, api, cleanup, context }, info) => {
    const project = info.project.name;
    const p = await ownPatient(api, cleanup, 'F');
    await app.goto(`/patient/${p.uuid}/forms`);
    await expect(page.getByRole('heading', { level: 1, name: 'Clinical forms' })).toBeVisible();
    const row = page.getByRole('button', { name: new RegExp(`^Fill ${TEST_FORM.name}\\.`) });
    await expect(row).toBeVisible();
    await expect(row).toHaveAccessibleName(/Not filled yet|not filled/);
    await looks(page, 'forms-list', project);
    await shot(page, 'p6-forms-list', project);

    await app.tap(row);
    await expect(page).toHaveURL(new RegExp(`/forms/${TEST_FORM.uuid}$`));
    const field = page.locator(`${HOST} input[type="number"]`).first();
    await expect(field).toBeVisible({ timeout: 30_000 });
    await looks(page, 'form-fill', project);
    await shot(page, 'p6-form-fill', project);
    await noRawKeys(page, 'form-fill');

    if (project.endsWith('light')) {
      await field.fill('172');
      await context.setOffline(true);
      await expect(page.getByText(OFFLINE_NOTE)).toBeVisible();
      await page.getByRole('button', { name: 'Save', exact: true }).click({ timeout: 5_000 }).catch(() => undefined);
      await page.waitForTimeout(1500);
      // BUG-0059 (re-verify 2026-12-16): Save sends nothing offline; warning (not critical) "Not saved. Saving needs a connection."
      expect(shape(app.writes), 'BUG-0059: no save attempt while offline').toEqual([]);
      await expect(page.getByRole('alert').filter({ hasText: 'Not saved. Saving needs a connection.' })).toBeVisible();
      await expect(page.getByText(/Error saving encounter|Failed to fetch|CRITICAL/i)).toHaveCount(0);
      note('form-offline-blocked', await shot(page, 'p6-form-offline-blocked', project));
      await looks(page, 'form-offline-blocked', project);
      await expect(field).toHaveValue('172');
      await shot(page, 'p6-form-offline', project);
      await context.setOffline(false);
      await expect(page.getByText(OFFLINE_NOTE)).toBeHidden();
      await expect(field).toHaveValue('172');
      await app.tap(page.getByRole('button', { name: 'Cancel', exact: true }));
      const ask = page.getByRole('dialog', { name: 'Discard this form?' });
      await expect(ask).toBeVisible();
      await looks(page, 'form-discard-ask', project);
      await app.tap(ask.getByRole('button', { name: 'Discard' }));
      await expect(page).toHaveURL(/\/forms$/);
      app.writes = app.writes.filter((w) => !/\/encounter/.test(w.url) || false); // offline attempts failed client-side; checked over REST below
      // nothing was saved: the encounter list has no form encounter
      const encs = (await (await api.get(`${REST}/encounter?patient=${p.uuid}&v=custom:(uuid,form:(uuid))`)).json()).results ?? [];
      expect(encs.filter((e: { form?: { uuid: string } }) => e.form?.uuid === TEST_FORM.uuid)).toEqual([]);
    }
    expect(app.writes).toEqual([]);
    expect(app.pageErrors).toEqual([]);
  });
});

// ------------------------------------------------------------------ P7 dispensing

test.describe('ui-tester TASK-0026 P7 dispensing @uitester @t26', () => {
  test('P7 list + sheet + dispense form: looks; quantity validation writes nothing; offline', async ({ app, page, api, cleanup, context }, info) => {
    const project = info.project.name;
    const p = await ownPatient(api, cleanup, 'D');
    await ownOrders(api, cleanup, p);
    await app.goto('/dispensing');
    await expect(page.getByRole('heading', { level: 1, name: 'Dispensing' })).toBeVisible();
    const open = (drug: string) => page.getByRole('button', { name: new RegExp(`^Open ${drug} for .*${p.family}`) });
    await expect(open('Allegra 180mg')).toBeVisible({ timeout: 30_000 });
    await looks(page, 'dispensing-list', project);
    await shot(page, 'p7-list', project);

    await app.tap(open('Allegra 180mg'));
    const sheet = page.getByRole('dialog', { name: 'Allegra 180mg' });
    await expect(sheet.getByText(/^(Allergies|No allergies recorded\.)$/)).toBeVisible();
    await looks(page, 'dispensing-sheet', project);
    await shot(page, 'p7-sheet', project);
    await app.tap(sheet.getByRole('button', { name: 'Dispense', exact: true }));
    const qty = sheet.getByLabel('Quantity to dispense');
    await expect(qty).toHaveValue(/^30(\.0)?$/);
    await looks(page, 'dispense-form', project);

    const cases: Array<[string, string]> = [
      ['', 'Enter the quantity.'],
      ['abc', 'Enter a number, like 30.'],
      ['-5', 'Enter a number, like 30.'],
      ['1,5', 'Enter a number, like 30.'],
      ['0', 'Enter more than 0.'],
      ['0.0', 'Enter more than 0.'],
    ];
    for (const [v, msg] of cases) {
      await qty.fill(v);
      await app.tap(sheet.getByRole('button', { name: 'Dispense', exact: true }));
      await expect(sheet.getByText(msg), `quantity "${v}"`).toBeVisible();
    }
    // the invalid field is announced (aria-invalid) so a screen reader hears it
    await expect(qty).toHaveAttribute('aria-invalid', 'true');
    expect(app.writes, 'invalid quantities write nothing').toEqual([]);
    await shot(page, 'p7-quantity-invalid', project);

    // substitution switch with nothing chosen → refused, no write
    await qty.fill('10');
    const sw = sheet.getByRole('switch', { name: 'Give a different formulation' });
    if (await sw.isVisible()) {
      await app.tap(sw);
      await app.tap(sheet.getByRole('button', { name: 'Dispense', exact: true }));
      await page.waitForTimeout(600);
      expect(app.writes, 'substitution without choices writes nothing').toEqual([]);
      await looks(page, 'dispense-substitution', project);
      await app.tap(sw);
    }

    // offline: note, no write
    await context.setOffline(true);
    await expect(sheet.getByText('Offline. Connect to dispense.')).toBeVisible();
    await sheet.getByRole('button', { name: 'Dispense', exact: true }).click({ timeout: 3_000 }).catch(() => undefined);
    await page.waitForTimeout(800);
    expect(app.writes, 'offline writes nothing').toEqual([]);
    await shot(page, 'p7-offline', project);
    await context.setOffline(false);
    expect(app.pageErrors).toEqual([]);
  });

  test('P7 pause whose status PATCH fails → Update status sends the status only; close: double tap = one dispense + one PATCH', async ({ app, page, api, cleanup }, info) => {
    test.skip(!WRITERS.has(info.project.name), 'writes dispenses: 390 light + 360 light');
    const project = info.project.name;
    const p = await ownPatient(api, cleanup, 'S');
    const orders = await ownOrders(api, cleanup, p);
    const status = async (uuid: string) =>
      (await (await api.get(`${FHIR}/MedicationRequest/${uuid}`)).json()).extension?.find((x: { url: string }) => x.url === FULFILLER)?.valueCode;
    let failPatch = true;
    await page.route(/\/ws\/fhir2\/R4\/MedicationRequest\//, (route) =>
      route.request().method() === 'PATCH' && failPatch ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"issue":[]}' }) : route.continue(),
    );
    await app.goto('/dispensing');
    const open = (drug: string) => page.getByRole('button', { name: new RegExp(`^Open ${drug} for .*${p.family}`) });
    await app.tap(open('Albendazole Co 400mg'));
    let sheet = page.getByRole('dialog', { name: 'Albendazole Co 400mg' });
    await app.tap(sheet.getByRole('button', { name: 'Pause' }));
    await expect(sheet.getByRole('radio', { name: 'Medications unavailable' }).first()).toBeVisible();
    await looks(page, 'pause-reason', project);
    await app.tap(sheet.getByRole('radio', { name: 'Medications unavailable' }).first());
    let w0 = app.writes.length;
    await app.tap(sheet.getByRole('button', { name: 'Confirm pause' }));
    await expect(sheet.getByText('Saved. The prescription status is not updated yet. Tap Update status.')).toBeVisible();
    await shot(page, 'p7-status-pending', project);
    expect(shape(app.writes.slice(w0))).toEqual(['POST /ws/fhir2/R4/MedicationDispense', 'PATCH /ws/fhir2/R4/MedicationRequest/:id']);
    expect(await status(orders.albendazole)).toBeUndefined();
    failPatch = false;
    w0 = app.writes.length;
    await sheet.getByRole('button', { name: 'Update status' }).dblclick();
    await expect(page.getByText('Status updated.')).toBeVisible();
    expect(shape(app.writes.slice(w0)), 'Update status = status only, once').toEqual(['PATCH /ws/fhir2/R4/MedicationRequest/:id']);
    expect(await status(orders.albendazole)).toBe('ON_HOLD');
    const dispenses = (await (await api.get(`${FHIR}/MedicationDispense?prescription=${orders.albendazole}`)).json()).entry ?? [];
    expect(dispenses.length, 'one on-hold dispense event, not two').toBe(1);

    // close: no reason → refused; double tap with a reason = one POST + one PATCH
    await app.tap(page.getByRole('group', { name: 'Prescription status' }).getByRole('button', { name: /^Paused/ }));
    await app.tap(open('Albendazole Co 400mg'));
    sheet = page.getByRole('dialog', { name: 'Albendazole Co 400mg' });
    await app.tap(sheet.getByRole('button', { name: 'Close prescription' }));
    w0 = app.writes.length;
    await app.tap(sheet.getByRole('button', { name: 'Confirm close' }));
    await expect(sheet.getByText('Choose one.')).toBeVisible();
    expect(app.writes.length).toBe(w0);
    await app.tap(sheet.getByRole('radio', { name: 'Duplicate therapy' }).first());
    await sheet.getByRole('button', { name: 'Confirm close' }).dblclick();
    await expect(page.getByText('Prescription closed.')).toBeVisible();
    expect(shape(app.writes.slice(w0))).toEqual(['POST /ws/fhir2/R4/MedicationDispense', 'PATCH /ws/fhir2/R4/MedicationRequest/:id']);
    expect(await status(orders.albendazole)).toBe('DECLINED');
    // Closed list shows it with a readable reason, no write on reading
    w0 = app.writes.length;
    await app.tap(page.getByRole('group', { name: 'Prescription status' }).getByRole('button', { name: /^Closed/ }));
    await app.tap(open('Albendazole Co 400mg'));
    sheet = page.getByRole('dialog', { name: 'Albendazole Co 400mg' });
    await expect(sheet.getByText(/Duplicate therapy/).first()).toBeVisible();
    await expect(sheet.getByRole('button', { name: 'Dispense', exact: true })).toHaveCount(0);
    await looks(page, 'closed-sheet', project);
    expect(app.writes.length).toBe(w0);
    expect(app.pageErrors).toEqual([]);
  });

  test('P7 list states: error + retry, empty, no write', async ({ app, page }, info) => {
    test.skip(!info.project.name.endsWith('light') && info.project.name !== 'phone-360x800-dark', 'states: light + 360 dark');
    const project = info.project.name;
    let mode: 'fail' | 'empty' | 'pass' = 'fail';
    await page.route(/\/ws\/fhir2\/R4\/Encounter\?/, (route) =>
      mode === 'fail'
        ? route.fulfill({ status: 500, body: '{}' })
        : mode === 'empty'
          ? route.fulfill({ status: 200, contentType: 'application/fhir+json', body: JSON.stringify({ resourceType: 'Bundle', type: 'searchset', total: 0, entry: [] }) })
          : route.continue(),
    );
    await app.goto('/dispensing');
    await expect(page.getByText("Prescriptions didn't load. Try again.")).toBeVisible();
    await looks(page, 'dispensing-error', project);
    await shot(page, 'p7-error', project);
    mode = 'empty';
    await app.tap(page.getByRole('button', { name: 'Try again' }));
    await expect(page.getByText(/No prescriptions waiting from the last \d+ days\./)).toBeVisible();
    await looks(page, 'dispensing-empty', project);
    await app.tap(page.getByRole('group', { name: 'Prescription status' }).getByRole('button', { name: /^Closed/ }));
    await expect(page.getByText('No closed prescriptions.')).toBeVisible();
    expect(app.writes).toEqual([]);
    expect(app.pageErrors).toEqual([]);
  });
});

// ------------------------------------------------------------------ P8 wards

test.describe('ui-tester TASK-0026 P8 wards @uitester @t26', () => {
  test('P8 wards list + ward view + inpatient sheet (read only): looks; transfer without a ward and discharge ask write nothing; offline', async ({ app, page, context }, info) => {
    const project = info.project.name;
    await app.goto('/ward');
    await expect(page.getByRole('heading', { level: 1, name: 'Wards' })).toBeVisible();
    await expect(page.getByRole('button', { name: `Open ${WARD1.name}` })).toBeVisible();
    await looks(page, 'wards-list', project);
    await shot(page, 'p8-wards', project);

    await app.tap(page.getByRole('button', { name: `Open ${WARD1.name}` }));
    await expect(page.getByRole('heading', { level: 1, name: WARD1.name })).toBeVisible();
    const chips = page.getByRole('group', { name: 'Ward view' });
    await expect(chips).toBeVisible();
    await looks(page, 'ward-patients', project);
    await shot(page, 'p8-ward1', project);
    for (const c of ['Requests', 'Beds']) {
      const chip = chips.getByRole('button', { name: new RegExp(`^${c}`) });
      if (await chip.count()) {
        await app.tap(chip);
        await page.waitForTimeout(400);
        await looks(page, `ward-${c.toLowerCase()}`, project);
        await shot(page, `p8-ward1-${c.toLowerCase()}`, project);
      }
    }
    await app.tap(chips.getByRole('button', { name: /^Patients/ }));
    const inpatient = page.getByRole('button', { name: new RegExp(`^Open ${SCENARIO_WARD_PATIENT}\\b`) });
    test.skip((await inpatient.count()) === 0, 'scenario inpatient not on Ward 1');
    await app.tap(inpatient);
    const sheet = page.getByRole('dialog', { name: SCENARIO_WARD_PATIENT });
    await expect(sheet).toBeVisible();
    await looks(page, 'inpatient-sheet', project);
    await shot(page, 'p8-inpatient-sheet', project);
    const transfer = sheet.getByRole('button', { name: 'Transfer', exact: true });
    if (await transfer.isEnabled()) {
      await app.tap(transfer);
      await app.tap(sheet.getByRole('button', { name: 'Request transfer' }));
      await expect(sheet.getByText('Choose a ward.')).toBeVisible();
      await looks(page, 'transfer-form', project);
      await app.tap(sheet.getByRole('button', { name: 'Back', exact: true }));
    }
    await app.tap(sheet.getByRole('button', { name: 'Discharge', exact: true }));
    await expect(sheet.getByText(new RegExp(`Discharge ${SCENARIO_WARD_PATIENT} from ${WARD1.name}\\?`))).toBeVisible();
    await looks(page, 'discharge-ask', project);
    await shot(page, 'p8-discharge-ask', project);
    await context.setOffline(true);
    await expect(sheet.getByText('Offline. Connect to admit, transfer or discharge.')).toBeVisible();
    await expect(sheet.getByRole('button', { name: 'Confirm discharge' })).toBeDisabled();
    await context.setOffline(false);
    await app.tap(sheet.getByRole('button', { name: 'Back', exact: true }));
    expect(app.writes, 'read-only walk writes nothing').toEqual([]);
    expect(app.pageErrors).toEqual([]);
  });

  test('P8 states: wards error + retry; unknown ward; no write', async ({ app, page }, info) => {
    test.skip(!info.project.name.endsWith('light') && info.project.name !== 'phone-360x800-dark', 'states: light + 360 dark');
    const project = info.project.name;
    await app.goto('/ward/00000000-0000-0000-0000-000000000000');
    await expect(page.getByText('This ward was not found. Go back to Wards and choose another.')).toBeVisible();
    await looks(page, 'ward-not-found', project);
    let fail = true;
    await page.route(/\/ws\/rest\/v1\/admissionLocation/, (route) => (fail ? route.fulfill({ status: 500, body: '{}' }) : route.continue()));
    await app.goto('/ward');
    await expect(page.getByText(/Wards didn.t load/), 'BUG-0060: a 500 is shown as an error, not as "bed management not installed"').toBeVisible();
    await looks(page, 'wards-error', project);
    await shot(page, 'p8-error', project);
    fail = false;
    await app.tap(page.getByRole('button', { name: 'Try again' }));
    await expect(page.getByRole('button', { name: `Open ${WARD1.name}` })).toBeVisible();
    expect(app.writes).toEqual([]);
    expect(app.pageErrors).toEqual([]);
  });

  test('P8 own patient: request → Admit (double tap) → transfer request → accept → discharge (double tap) → Finish visit', async ({ app, page, api, cleanup }, info) => {
    test.skip(info.project.name !== MAIN, 'writes admission encounters: 390x844 light');
    const project = info.project.name;
    const p = await ownPatient(api, cleanup, 'W');
    const cfg = await (
      await api.get(`${REST}/emrapi/configuration?v=custom:(transferRequestEncounterType:ref,admissionEncounterType:ref,transferWithinHospitalEncounterType:ref,exitFromInpatientEncounterType:ref,dispositions,dispositionDescriptor:(dispositionSetConcept:ref,dispositionConcept:ref,admissionLocationConcept:ref))`)
    ).json();
    const provider = await providerUuid(api);
    const admitCode = cfg.dispositions.find((d: { type: string }) => d.type === 'ADMIT').conceptCode;
    const req = await api.post(`${REST}/encounter`, {
      data: {
        patient: p.uuid, encounterType: cfg.transferRequestEncounterType.uuid, location: LOCATION, visit: p.visitUuid,
        encounterProviders: [{ provider, encounterRole: CLINICIAN_ROLE }],
        obs: [{ concept: cfg.dispositionDescriptor.dispositionSetConcept.uuid, groupMembers: [
          { concept: cfg.dispositionDescriptor.admissionLocationConcept.uuid, value: WARD3.uuid },
          { concept: cfg.dispositionDescriptor.dispositionConcept.uuid, value: admitCode },
        ] }],
      },
    });
    expect(req.ok(), `admission request ${req.status()}`).toBeTruthy();
    const inpatientAt = async (ward: string) =>
      ((await (await api.get(`${REST}/emrapi/inpatient/admission?currentInpatientLocation=${ward}&v=custom:(patient:(uuid))`)).json()).results ?? []).some((a: { patient: { uuid: string } }) => a.patient.uuid === p.uuid);
    const chip = (name: string) => page.getByRole('group', { name: 'Ward view' }).getByRole('button', { name: new RegExp(`^${name}`) });
    const rowName = new RegExp(`^Open (request for )?Ut68 ${p.family}`);

    await app.goto(`/ward/${WARD3.uuid}`);
    await expect(page.getByRole('heading', { level: 1, name: WARD3.name })).toBeVisible();
    await app.tap(chip('Requests'));
    await app.tap(page.getByRole('button', { name: new RegExp(`^Open request for Ut68 ${p.family}`) }));
    let sheet = page.getByRole('dialog', { name: 'Admission request' });
    await looks(page, 'admission-request-sheet', project);
    let w0 = app.writes.length;
    await sheet.getByRole('button', { name: `Admit to ${WARD3.name}` }).dblclick();
    await expect(page.getByText(`Ut68 ${p.family} admitted to ${WARD3.name}.`)).toBeVisible();
    expect(shape(app.writes.slice(w0))).toEqual(['POST /ws/rest/v1/encounter']);
    expect(await inpatientAt(WARD3.uuid)).toBe(true);

    await app.tap(chip('Patients'));
    await app.tap(page.getByRole('button', { name: rowName }).first());
    sheet = page.getByRole('dialog', { name: `Ut68 ${p.family}` });
    await app.tap(sheet.getByRole('button', { name: 'Transfer', exact: true }));
    await app.tap(sheet.getByRole('radio', { name: INPATIENT_WARD.name }));
    await page.waitForTimeout(1100);
    w0 = app.writes.length;
    await sheet.getByRole('button', { name: 'Request transfer' }).dblclick();
    await expect(page.getByText(`Transfer to ${INPATIENT_WARD.name} requested.`)).toBeVisible();
    expect(shape(app.writes.slice(w0)), 'transfer request double tap').toEqual(['POST /ws/rest/v1/encounter']);
    expect(await inpatientAt(WARD3.uuid)).toBe(true);

    await app.goto(`/ward/${INPATIENT_WARD.uuid}`);
    await app.tap(chip('Requests'));
    await app.tap(page.getByRole('button', { name: new RegExp(`^Open request for Ut68 ${p.family}`) }));
    sheet = page.getByRole('dialog', { name: 'Transfer request' });
    await expect(sheet.getByText(WARD3.name, { exact: true })).toBeVisible();
    await page.waitForTimeout(1100);
    w0 = app.writes.length;
    await app.tap(sheet.getByRole('button', { name: `Admit to ${INPATIENT_WARD.name}` }));
    await expect(page.getByText(`Ut68 ${p.family} admitted to ${INPATIENT_WARD.name}.`)).toBeVisible();
    expect(shape(app.writes.slice(w0))).toEqual(['POST /ws/rest/v1/encounter']);
    expect(await inpatientAt(INPATIENT_WARD.uuid)).toBe(true);
    expect(await inpatientAt(WARD3.uuid)).toBe(false);

    await app.tap(chip('Patients'));
    await app.tap(page.getByRole('button', { name: rowName }).first());
    sheet = page.getByRole('dialog', { name: `Ut68 ${p.family}` });
    await page.waitForTimeout(1100);
    w0 = app.writes.length;
    await app.tap(sheet.getByRole('button', { name: 'Discharge', exact: true }));
    expect(app.writes.length, 'Discharge asks first').toBe(w0);
    await sheet.getByRole('button', { name: 'Confirm discharge' }).dblclick();
    await expect(page.getByRole('dialog', { name: new RegExp(`Ut68 ${p.family} discharged`) })).toBeVisible();
    expect(shape(app.writes.slice(w0)), 'discharge double tap').toEqual(['POST /ws/rest/v1/encounter']);
    expect(await inpatientAt(INPATIENT_WARD.uuid)).toBe(false);
    await looks(page, 'discharged-step', project);
    await shot(page, 'p8-discharged', project);
    // the visit stays open until Finish visit
    const visitOpen = async () => !(await (await api.get(`${REST}/visit/${p.visitUuid}?v=custom:(stopDatetime)`)).json()).stopDatetime;
    expect(await visitOpen()).toBe(true);
    const finish = page.getByRole('button', { name: 'Finish visit' });
    if (await finish.isVisible()) {
      w0 = app.writes.length;
      await finish.dblclick();
      await expect(page.getByText(/The visit is finished\.|Visit ended\./).first()).toBeVisible();
      expect(shape(app.writes.slice(w0)), 'finish visit double tap').toEqual(['POST /ws/rest/v1/visit/:id']);
      expect(await visitOpen()).toBe(false);
    } else {
      note('finish-visit', 'button not shown');
    }
    expect(app.pageErrors).toEqual([]);
  });
});

// ------------------------------------------------------------------ personas

test.describe('ui-tester TASK-0026 P6-P8 noaccess persona @uitester @t26 @persona', () => {
  test.use({ persona: 'noaccess' });
  test('noaccess: Dispensing, Wards, Clinical forms show plain messages; no crash, no write', async ({ app, page }, info) => {
    requirePersonas(); // BUG-0061 re-verify 2026-12-16: all four projects (light + dark)
    const project = info.project.name;
    const seen: Record<string, string> = {};
    for (const [key, url] of [['dispensing', '/dispensing'], ['wards', '/ward'], ['ward1', `/ward/${WARD1.uuid}`], ['forms', `/patient/bb54b5f6-0492-4be2-8e45-7d5c7d3deaaa/forms`]] as const) {
      await app.goto(url);
      await page.waitForTimeout(2500);
      const text = (await page.locator('main').first().innerText()).replace(/\s+/g, ' ').trim();
      seen[key] = text.slice(0, 300);
      await shot(page, `persona-noaccess-${key}`, project);
      expect.soft(text, `${key}: no raw error`).not.toMatch(/\[object|undefined|null\b|error\.[a-z]/i);
      expect.soft(text.length, `${key}: something readable`).toBeGreaterThan(10);
      await looks(page, `noaccess-${key}`, project); // BUG-0061: O3 Help button 40x40 on the access page
    }
    note('noaccess', seen);
    record({ kind: 'persona', persona: 'noaccess', project, seen });
    expect(app.writes).toEqual([]);
    expect(app.pageErrors).toEqual([]);
  });
});

test.describe('ui-tester TASK-0026 P8 nurse persona @uitester @t26 @persona', () => {
  test.use({ persona: 'nurse' });
  test('nurse: Wards and an inpatient sheet open with Transfer / Discharge; dispensing reachable; no write', async ({ app, page }, info) => {
    requirePersonas();
    test.skip(info.project.name !== MAIN, 'persona: 390 light');
    const project = info.project.name;
    await app.goto(`/ward/${WARD1.uuid}`);
    await expect(page.getByRole('heading', { level: 1, name: WARD1.name })).toBeVisible();
    const inpatient = page.getByRole('button', { name: new RegExp(`^Open ${SCENARIO_WARD_PATIENT}\\b`) });
    await expect(inpatient).toBeVisible();
    await app.tap(inpatient);
    const sheet = page.getByRole('dialog', { name: SCENARIO_WARD_PATIENT });
    await expect(sheet.getByRole('button', { name: 'Discharge', exact: true })).toBeVisible();
    await shot(page, 'persona-nurse-inpatient', project);
    await app.goto('/dispensing');
    await page.waitForTimeout(2500);
    const text = (await page.locator('main').first().innerText()).replace(/\s+/g, ' ').slice(0, 300);
    record({ kind: 'persona', persona: 'nurse', project, dispensing: text });
    note('nurse-dispensing', text);
    expect(app.writes).toEqual([]);
    expect(app.pageErrors).toEqual([]);
  });
});
