/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * Independent ui-tester review of TASK-0027 (clinical-standards pass). Complements the author's 16-lab / 11-vitals-plus:
 * - lab flag while typing against SWAPPED server ranges (mocked /conceptreferencerange): every band edge, one-sided
 *   ranges, no range; accessible name; arrow + word; no write while typing; axe with a flag shown,
 * - Vitals+ limits / BMI standard / adult age / I/O confirm from a SWAPPED knowledgebase config (mocked
 *   agenticmrs-config.json): the screen must follow the config, not code,
 * - deceased (mocked FHIR Patient): badge with date/time, Record vitals / Start visit hidden,
 * - allergy words (mocked FHIR AllergyIntolerance).
 * Synthea patients only; the one order placed is voided (cleanup). No AI calls.
 */
import { AxeBuilder, LOCATION, REST, expect, test, type APIRequestContext, type Page } from '../fixtures';
import { assertSynthetic, patientsWithActiveVisit } from '../data';

const ORDER_ENCOUNTER_TYPE = '39da3525-afe4-45ff-8977-c53b7b359158';
const CLINICIAN_ROLE = '240b26f9-dd88-4172-823d-4a8bfeb7841f';
const OUTPATIENT = '6f0c9a92-6f24-11e3-af88-005056821db0';
const WARD = 'ba685651-ed3b-4e63-9b35-78893060758a';
const WBC = '678AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const K_UUID = '1133AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const note = (kind: string, what: string) => console.log(`UT-NOTE ${kind} ${what}`);
const WRITE_PROJECTS = new Set(['phone-360x800-light', 'phone-360x800-dark', 'phone-390x844-light']);

async function axe(page: Page, what: string) {
  // let colour transitions (--dur 260 ms) finish: axe otherwise samples a mid-fade colour (4.14:1 instead of 4.95:1)
  await page.waitForTimeout(400);
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  const bad = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(bad.map((v) => `${v.id}: ${v.nodes.map((n) => `${n.target.join(' ')} ${n.any?.[0]?.message ?? ''}`).slice(0, 3).join(' | ')}`), `axe on ${what}`).toEqual([]);
}

async function patientFor(api: APIRequestContext, project: string) {
  const all = await patientsWithActiveVisit(api);
  const i = ['phone-360x800-light', 'phone-360x800-dark', 'phone-390x844-light', 'phone-390x844-dark'].indexOf(project);
  const p = all[(3 + i) % Math.max(all.length, 1)];
  if (p) {
    assertSynthetic(p);
  }
  return p;
}

async function labOrderInProgress(api: APIRequestContext, p: { uuid: string; visitUuid: string }) {
  const session = await (await api.get(`${REST}/session?v=custom:(user:(uuid))`)).json();
  const provider = (await (await api.get(`${REST}/provider?user=${session.user.uuid}&v=custom:(uuid)`)).json()).results[0].uuid;
  const enc = await api.post(`${REST}/encounter`, {
    data: {
      patient: p.uuid,
      encounterType: ORDER_ENCOUNTER_TYPE,
      location: LOCATION,
      visit: p.visitUuid,
      encounterProviders: [{ provider, encounterRole: CLINICIAN_ROLE }],
      orders: [{ type: 'testorder', patient: p.uuid, concept: WBC, careSetting: OUTPATIENT, orderer: provider, urgency: 'ROUTINE' }],
    },
  });
  expect(enc.ok()).toBeTruthy();
  const e = await enc.json();
  const order = (await (await api.get(`${REST}/encounter/${e.uuid}?v=custom:(orders:(uuid))`)).json()).orders[0].uuid;
  expect((await api.post(`${REST}/order/${order}/fulfillerdetails/`, { data: { fulfillerStatus: 'IN_PROGRESS' } })).ok()).toBeTruthy();
  return e.uuid as string;
}

/** Mocked config: deep-edits the served agenticmrs-config.json module config. */
async function editConfig(page: Page, edit: (mod: any) => void) {
  await page.route('**/agenticmrs-config.json*', async (route) => {
    const res = await route.fetch();
    const cfg = await res.json();
    edit(cfg['@agenticmrs/esm-agenticmrs-ui']);
    await route.fulfill({ response: res, json: cfg });
  });
}
const field = (mod: any, id: string) => mod.flowsheet.groups.flatMap((g: any) => g.fields).find((f: any) => f.id === id);

test.describe('ui-tester TASK-0027 lab flags @uitester @t27', () => {
  test('flag while typing follows swapped server ranges: every edge, one-sided, none; a11y; no write', async ({ app, page, api, cleanup }, info) => {
    test.skip(!WRITE_PROJECTS.has(info.project.name), 'places an order: 360 light/dark + 390 light');
    const p = await patientFor(api, info.project.name);
    test.skip(!p, 'no seeded visit today');
    const enc = await labOrderInProgress(api, p);
    cleanup.push(() => api.delete(`${REST}/encounter/${enc}`));

    let range: Record<string, number | string> = { lowNormal: 10, hiNormal: 20, lowCritical: 5, hiCritical: 40, lowAbsolute: 1, hiAbsolute: 100, units: 'zz' };
    await page.route('**/ws/rest/v1/conceptreferencerange?*', (r) => r.fulfill({ json: { results: [{ concept: WBC, ...range }] } }));
    await page.route(`**/ws/rest/v1/concept/${WBC}?*`, async (r) => {
      const res = await r.fetch();
      const json = await res.json();
      await r.fulfill({ response: res, json: { ...json, units: 'zz', lowNormal: 10, hiNormal: 20, lowCritical: 5, hiCritical: 40, lowAbsolute: 1, hiAbsolute: 100 } });
    });
    const open = async () => {
      await app.goto('/lab');
      await app.tap(page.getByRole('group', { name: 'Lab request status' }).getByRole('button', { name: /^In progress/ }));
      await app.tap(page.getByRole('button', { name: `Open White blood cells for ${p.name}` }).first());
      await app.tap(page.getByRole('dialog', { name: 'White blood cells' }).getByRole('button', { name: 'Enter results' }));
      return page.getByRole('dialog', { name: 'Results: White blood cells' });
    };
    let sheet = await open();
    const input = () => sheet.getByLabel('White blood cells', { exact: true });
    const flag = () => sheet.getByRole('button', { name: /Show White blood cells trend$/ });
    const expectFlag = async (v: string, name: string, text: string) => {
      await input().fill(v);
      await expect(flag(), `value ${v}`).toHaveAccessibleName(`${name}. Show White blood cells trend`);
      await expect(flag(), `value ${v}`).toContainText(text);
    };
    const w0 = app.writes.length;
    await input().fill('150');
    await expect(sheet.getByText(/Check the value\. The system accepts 1–100/)).toBeVisible();
    await expect(flag()).toHaveCount(0);
    await input().fill('0.5');
    await expect(sheet.getByText(/Check the value\. The system accepts 1–100/)).toBeVisible();
    await expectFlag('100', 'Critical high', '↑↑ Critical high');
    await expectFlag('40', 'Critical high', '↑↑ Critical high');
    await expectFlag('39.9', 'High', '↑ High');
    await expectFlag('20.1', 'High', '↑ High');
    await expectFlag('20', 'Normal', 'Normal');
    await expectFlag('10', 'Normal', 'Normal');
    await expectFlag('9.9', 'Low', '↓ Low');
    await expectFlag('5.1', 'Low', '↓ Low');
    await expectFlag('5', 'Critical low', '↓↓ Critical low');
    await expectFlag('1', 'Critical low', '↓↓ Critical low');
    // arrow is decorative
    const arrowHidden = await flag().evaluate((el) => Array.from(el.querySelectorAll('[aria-hidden="true"]')).map((x) => x.textContent).join(''));
    note('arrow-aria-hidden', JSON.stringify(arrowHidden));
    // colour differs between critical and normal (not the only signal, but present)
    const colourOf = async (v: string) => {
      await input().fill(v);
      await expect(flag()).toBeVisible();
      await page.waitForTimeout(400);
      return flag().evaluate((el) => {
        const s = getComputedStyle(el.querySelector('*') ?? el);
        return `${s.color}|${s.backgroundColor}`;
      });
    };
    const cCrit = await colourOf('45');
    const cNorm = await colourOf('15');
    note('flag-colours', `${cCrit} vs ${cNorm}`);
    expect(cCrit).not.toBe(cNorm);
    await input().fill('45');
    await expect(flag()).toBeVisible();
    await axe(page, 'lab entry with critical flag');
    expect(app.writes.length, 'typing writes nothing').toBe(w0);
    await app.tap(sheet.getByRole('button', { name: 'Cancel' }));

    // one-sided (upper only): low values must not flag low
    range = { hiNormal: 20, units: 'zz' };
    await page.unroute(`**/ws/rest/v1/concept/${WBC}?*`);
    await page.route(`**/ws/rest/v1/concept/${WBC}?*`, async (r) => {
      const res = await r.fetch();
      const json = await res.json();
      for (const k of ['lowNormal', 'lowCritical', 'lowAbsolute', 'hiCritical', 'hiAbsolute']) {
        json[k] = null;
      }
      await r.fulfill({ response: res, json: { ...json, hiNormal: 20, units: 'zz' } });
    });
    sheet = await open();
    await expectFlag('0.1', 'Normal', 'Normal');
    await expectFlag('21', 'High', '↑ High');
    await app.tap(sheet.getByRole('button', { name: 'Cancel' }));

    // no range at all
    range = { units: 'zz' };
    await page.unroute(`**/ws/rest/v1/concept/${WBC}?*`);
    await page.route(`**/ws/rest/v1/concept/${WBC}?*`, async (r) => {
      const res = await r.fetch();
      const json = await res.json();
      for (const k of ['lowNormal', 'hiNormal', 'lowCritical', 'lowAbsolute', 'hiCritical', 'hiAbsolute']) {
        json[k] = null;
      }
      await r.fulfill({ response: res, json });
    });
    sheet = await open();
    await input().fill('9999');
    await expect(sheet.getByText('No reference range').first()).toBeVisible();
    await expect(sheet.getByText(/↑|↓|High|Low|Critical/)).toHaveCount(0);
    await app.shot('ut27-lab-no-range');
    expect(app.writes.length).toBe(w0);
  });
});

test.describe('ui-tester TASK-0027 Vitals+ from swapped knowledgebase @uitester @t27', () => {
  test.use({ sessionLocation: WARD });

  test('limits, systolic>diastolic, I/O confirm, BMI standard + adult age follow config; nothing written', async ({ app, page, api }, info) => {
    const p = await patientFor(api, info.project.name);
    test.skip(!p, 'no active visit');
    await editConfig(page, (mod) => {
      field(mod, 'systolicBloodPressure').max = 150;
      mod.flowsheet.bmi.activeStandard = 'who';
    });
    await app.goto(`/patient/${p.uuid}/vitals`);
    await expect(page.getByRole('heading', { level: 1, name: 'Record vitals' })).toBeVisible();
    await page.getByLabel(/^Systolic/).fill('160');
    await expect(page.getByText(/160( mmHg)? can't be right/)).toBeVisible();
    await page.getByLabel(/^Systolic/).fill('90');
    await page.getByLabel(/^Diastolic/).fill('90');
    await expect(page.getByText('Systolic must be higher than diastolic. Check the order.')).toBeVisible();
    await page.getByRole('button', { name: 'Save vitals' }).click();
    await page.waitForTimeout(800);
    expect(app.writes, 'equal BP blocks save').toHaveLength(0);
    await page.getByLabel(/^Systolic/).fill('120');
    await page.getByLabel(/^Diastolic/).fill('80');
    await page.getByLabel(/^Weight/).fill('70');
    await page.getByLabel(/^Height/).fill('170');
    const bmi = page.getByTestId('bmi-line');
    await expect(bmi).toContainText('BMI 24.2');
    const bmiText = (await bmi.innerText()).replace(/\s+/g, ' ');
    note('bmi-who', bmiText);
    // WHO: 24.2 is Normal (Asian-Indian would say Overweight) — or no category if the Synthea patient is a child
    expect(bmiText).toMatch(/WHO cut-offs|No adult BMI category|Age unknown/);
    if (/WHO/.test(bmiText)) {
      expect(bmiText).toMatch(/Normal/);
      expect(bmiText).not.toMatch(/Overweight/);
    }

    // I/O confirm above 2000 (knowledgebase confirmAbove)
    await page.getByRole('button', { name: /^Intake & output/ }).click();
    await page.getByLabel('Urine, mL').fill('2500');
    // TASK-0039 #3 replaced the per-field "Are you sure?" with an "Out of usual range" flag + one "Check N values" on Save
    await expect(page.getByText(/Out of usual range/i).first()).toBeVisible();
    await page.getByLabel('Urine, mL').fill('5001');
    await expect(page.getByText(/can't be right/).first()).toBeVisible();
    await page.getByLabel('Urine, mL').fill('');

    // GCS NT: no total (TASK-0030: GCS is its own section; the mocked config may still nest it under Mental status)
    await page.getByRole('button', { name: /^(Glasgow Coma Scale|Mental status)/ }).first().click();
    await page.getByRole('radio', { name: '4, Spontaneous' }).click();
    await page.getByRole('group', { name: 'Verbal response (V)' }).getByRole('radio', { name: 'Not testable (NT)' }).click();
    await page.getByRole('radio', { name: '6, Obeys commands' }).click();
    await expect(page.getByText('GCS E4 V NT M6')).toBeVisible();
    await expect(page.getByText(/GCS 1\d \(/)).toHaveCount(0);
    await axe(page, 'vitals+ with I/O + GCS NT');
    await app.shot('ut27-vitals-config-swapped');
    expect(app.writes).toHaveLength(0);
  });

  test('adult age from config: no adult BMI category below adultAgeYears; Asian-Indian names itself', async ({ app, page, api }, info) => {
    const p = await patientFor(api, info.project.name);
    test.skip(!p, 'no active visit');
    await editConfig(page, (mod) => {
      mod.flowsheet.bmi.adultAgeYears = 200;
    });
    await app.goto(`/patient/${p.uuid}/vitals`);
    await page.getByLabel(/^Weight/).fill('70');
    await page.getByLabel(/^Height/).fill('170');
    const bmi = page.getByTestId('bmi-line');
    await expect(bmi).toContainText('BMI 24.2');
    const t = (await bmi.innerText()).replace(/\s+/g, ' ');
    note('bmi-age200', t);
    expect(t).not.toMatch(/Overweight|Normal|Underweight|Obese/);
    expect(t).toMatch(/No adult BMI category|Age unknown|growth chart/);
    expect(app.writes).toHaveLength(0);
  });

  test('CIWA-Ar: anchors are full text with a prompt; "<10" is help only', async ({ app, page, api }, info) => {
    const p = await patientFor(api, info.project.name);
    test.skip(!p, 'no active visit');
    await app.goto(`/patient/${p.uuid}/vitals`);
    await page.getByRole('button', { name: /^CIWA-Ar/ }).click();
    const nausea = page.getByRole('group', { name: /Nausea/ }).first();
    await expect(nausea).toBeVisible();
    const txt = (await nausea.innerText()).replace(/\s+/g, ' ');
    note('ciwa-nausea', txt.slice(0, 400));
    expect(txt).toMatch(/Ask/);
    const names: Array<string> = [];
    for (const r of await nausea.getByRole('radio').all()) {
      names.push((await r.getAttribute('aria-label')) ?? (await r.evaluate((el) => (el as HTMLInputElement).labels?.[0]?.textContent ?? el.textContent ?? '')));
    }
    note('ciwa-radio-names', JSON.stringify(names));
    await nausea.getByRole('radio', { name: /^7/ }).click();
    const after = (await nausea.innerText()).replace(/\s+/g, ' ');
    note('ciwa-after-7', after.slice(0, 300));
    expect(after + names.join(' ')).toMatch(/constant nausea, frequent dry heaves and vomiting/i);
    await nausea.getByRole('radio', { name: /^0/ }).click();
    expect((await nausea.innerText()) + names.join(' ')).toMatch(/no nausea and no vomiting/i);
    const radios = await nausea.getByRole('radio').count();
    expect(radios, 'nausea 0..7').toBe(8);
    await axe(page, 'CIWA-Ar open');
  });
});

test.describe('ui-tester TASK-0027 deceased + allergy words (mocked FHIR) @uitester @t27', () => {
  test('deceased: header badge with date/time; Record vitals and Start visit hidden; Notes kept', async ({ app, page, api }, info) => {
    const p = await patientFor(api, info.project.name);
    test.skip(!p, 'no patient');
    const death = '2026-12-03T14:20:00+00:00';
    await page.route(`**/ws/fhir2/R4/Patient/${p.uuid}*`, async (r) => {
      const res = await r.fetch();
      const json = await res.json();
      await r.fulfill({ response: res, json: { ...json, deceasedDateTime: death } });
    });
    await page.route(`**/ws/rest/v1/patient/${p.uuid}*`, async (r) => {
      const res = await r.fetch();
      let json = await res.json();
      if (json?.person) {
        json = { ...json, person: { ...json.person, dead: true, deathDate: death } };
      }
      await r.fulfill({ response: res, json });
    });
    await app.goto(`/patient/${p.uuid}/summary`);
    const badge = page.getByText(/^Deceased/).first();
    await expect(badge).toBeVisible();
    note('deceased-badge', (await badge.innerText()).replace(/\s+/g, ' '));
    await expect(badge).toContainText(/3 Dec 2026/);
    await app.settle();
    await expect(page.getByRole('button', { name: /^Record vitals/ }).or(page.getByRole('link', { name: /^Record vitals/ }))).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^Start visit/ }).or(page.getByRole('link', { name: /^Start visit/ }))).toHaveCount(0);
    await app.shot('ut27-deceased-summary');
    await app.goto(`/patient/${p.uuid}/vitals`);
    await expect(page.getByText(/recorded as deceased/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Save vitals' })).toHaveCount(0);
    for (const route of ['vitals/history', 'notes', 'forms']) {
      await app.goto(`/patient/${p.uuid}/${route}`);
      await app.settle();
      const n = await page.getByRole('button', { name: /^(Record vitals|Start visit)/ }).or(page.getByRole('link', { name: /^(Record vitals|Start visit)/ })).count();
      note('deceased-hidden', `${route}: ${n}`);
      expect(n, route).toBe(0);
    }
    expect(app.writes).toHaveLength(0);
  });

  test('allergy words: Allergy alert, Severe reaction, High risk only for criticality high; empty state', async ({ app, page, api }, info) => {
    const p = await patientFor(api, info.project.name);
    test.skip(!p, 'no patient');
    const ai = (id: string, text: string, criticality: string, severity: string) => ({
      resource: {
        resourceType: 'AllergyIntolerance',
        id,
        clinicalStatus: { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical', code: 'active' }] },
        verificationStatus: { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/allergyintolerance-verification', code: 'confirmed' }] },
        type: 'allergy',
        category: ['medication'],
        criticality,
        code: { text, coding: [{ code: '1', display: text }] },
        patient: { reference: `Patient/${p.uuid}` },
        recordedDate: '2026-11-01T10:00:00+00:00',
        reaction: [{ manifestation: [{ text: 'Rash', coding: [{ display: 'Rash' }] }], severity }],
      },
    });
    let entries: Array<unknown> = [ai('ut-a1', 'Zzpenicillin', 'high', 'severe'), ai('ut-a2', 'Zzaspirin', 'low', 'moderate')];
    await page.route('**/ws/fhir2/R4/AllergyIntolerance?*', (r) => r.fulfill({ json: { resourceType: 'Bundle', type: 'searchset', total: entries.length, entry: entries } }));
    await app.goto(`/patient/${p.uuid}/summary`);
    await expect(page.getByText('Zzpenicillin').first()).toBeVisible();
    const body = (await page.locator('body').innerText()).replace(/\s+/g, ' ');
    note('allergy-summary', body.slice(Math.max(0, body.indexOf('Allerg') - 20), body.indexOf('Allerg') + 260));
    await expect(page.getByText('Allergy alert').first()).toBeVisible();
    await expect(page.getByText(/^Severe( reaction)?$/).first()).toBeVisible(); // TASK-0036 #2: chip word "Severe"
    expect(await page.getByText(/High risk/).count(), 'High risk once (penicillin only)').toBeGreaterThan(0);
    const aspirinLine = await page.getByText(/Zzaspirin/).first().locator('xpath=ancestor::*[self::li or self::div][1]').innerText();
    note('aspirin-line', aspirinLine.replace(/\s+/g, ' '));
    expect(aspirinLine).not.toMatch(/High risk/);
    // "Critical" must not be used for allergies (lab criticals of this Synthea patient may still show elsewhere)
    const strip = page.getByText('Allergy alert').first().locator('xpath=ancestor::*[self::section or self::div][2]');
    expect((await strip.innerText()).toString()).not.toMatch(/\bCritical\b/);
    await axe(page, 'summary with allergy alert');
    await app.shot('ut27-allergy-words');

    entries = [];
    await app.goto(`/patient/${p.uuid}/summary`);
    await app.settle();
    const nka = await page.getByText('No known allergies').count();
    const nr = await page.getByText('Allergies not recorded').count();
    note('allergy-empty', `NKA ${nka} notRecorded ${nr}`);
    expect(nka + nr).toBeGreaterThan(0);
    expect(nka > 0 && nr > 0, 'not both').toBeFalsy();
  });
});

// ============================================================ P6 forms + BUG-0005 (read only) ============================================================
const HOST = '[data-testid="form-engine-host"]';

test.describe('ui-tester TASK-0026 P6 clinical forms @uitester @forms', () => {
  test('list + open form: axe, no sideways scroll, out-of-range input refused without a write', async ({ app, page, api }, info) => {
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, 'no seeded visit today');
    await app.goto(`/patient/${p.uuid}/forms`);
    await expect(page.getByRole('button', { name: /^Fill / }).first()).toBeVisible();
    await axe(page, 'forms list');
    const r = (await (await api.get(`${REST}/form?q=${encodeURIComponent('Test Form 1')}&v=custom:(uuid,name,published,retired)`)).json()).results ?? [];
    const form = r.find((f: any) => f.name === 'Test Form 1' && f.published && !f.retired);
    test.skip(!form, 'no Test Form 1');
    await app.goto(`/patient/${p.uuid}/forms/${form.uuid}`);
    const field = page.locator(`${HOST} input[type="number"]`).first();
    await expect(field).toBeVisible({ timeout: 30_000 });
    const sideways = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    note('forms-sideways-px', String(sideways));
    expect(sideways).toBeLessThanOrEqual(1);
    await axe(page, 'form fill (engine embedded)');
    await field.fill('99999');
    const save = page.getByRole('button', { name: /^Save/ }).first();
    if (await save.count()) {
      await save.click();
      await page.waitForTimeout(1500);
      note('forms-bad-input-writes', JSON.stringify(app.writes.map((w) => `${w.method} ${w.url.replace(/[0-9a-f-]{36}/g, ':id')}`)));
      const errText = (await page.locator(HOST).innerText()).replace(/\s+/g, ' ');
      note('forms-bad-input-text', errText.slice(0, 300));
      // the server refuses the value (no encounter is created, checked in the DB on 2026-12-05); the phone must say so in words
      expect(app.writes.length, 'at most one attempt').toBeLessThanOrEqual(1);
      await expect(page.getByText(/error\.value\.outOfRange/), 'BUG-0016: raw message key shown').toHaveCount(0);
    }
    await app.shot('ut26-p6-form-bad-input');
  });
});

test.describe('ui-tester TASK-0027 BUG-0005 72 h rule @uitester @t27', () => {
  test('summary / results flagged / today use one window text (read only)', async ({ app, page, api }) => {
    const hit = (await (await api.get(`${REST}/patient?q=10005A4&v=custom:(uuid)`)).json()).results[0];
    test.skip(!hit, 'seed patient missing');
    await app.goto(`/patient/${hit.uuid}/summary`);
    await app.settle();
    const body = (await page.locator('body').innerText()).replace(/\s+/g, ' ');
    const i = body.indexOf('Critical results');
    note('bug5-summary', body.slice(i, i + 300));
    expect(body).not.toMatch(/critical results? today/i);
    await app.goto(`/patient/${hit.uuid}/results`);
    await app.settle();
    const rb = (await page.locator('body').innerText()).replace(/\s+/g, ' ');
    note('bug5-results', rb.slice(0, 500));
    await app.goto('/today');
    await app.settle();
    const tb = (await page.locator('body').innerText()).replace(/\s+/g, ' ');
    const j = tb.search(/CRITICAL RESULTS|Critical results/);
    note('bug5-today', tb.slice(j, j + 160));
    expect(tb.slice(j, j + 200)).toMatch(/72 h/);
    expect(app.writes).toHaveLength(0);
  });
});

test.describe('ui-tester TASK-0027 trend (mocked FHIR Observation) @uitester @t27', () => {
  test('x axis scaled by time; band only with a range; Show all asks for more; list is newest first', async ({ app, page, api }) => {
    const hit = (await (await api.get(`${REST}/patient?q=10005A4&v=custom:(uuid)`)).json()).results[0];
    test.skip(!hit, 'seed patient missing');
    const now = Date.now();
    const H = 3600_000;
    // 4 synthetic results: 3 within 2 h, one 30 days earlier → time-scaled x must cluster the 3 recent points
    const times = [now - 1 * H, now - 2 * H, now - 3 * H, now - 30 * 24 * H];
    const vals = [5.5, 7.3, 4.0, 3.0];
    let urls: Array<string> = [];
    let withRange = true;
    await page.route('**/ws/fhir2/R4/Observation?*', async (r) => {
      const u = r.request().url();
      if (!/_sort=-date/.test(u)) {
        return r.fallback();
      }
      urls.push(u);
      const code = new URL(u).searchParams.get('code') ?? K_UUID;
      await r.fulfill({
        json: {
          resourceType: 'Bundle',
          type: 'searchset',
          total: 4,
          entry: times.map((t, i) => ({
            resource: {
              resourceType: 'Observation',
              id: `ut-o${i}`,
              status: 'final',
              code: { coding: [{ code }], text: 'Serum potassium' },
              effectiveDateTime: new Date(t).toISOString(),
              valueQuantity: { value: vals[i], unit: 'mmol/L' },
              ...(withRange ? { referenceRange: [{ low: { value: 3.5 }, high: { value: 5.1 }, type: { coding: [{ code: 'normal' }] } }] } : {}),
              interpretation: vals[i] > 6.5 ? [{ coding: [{ system: 'http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation', code: 'HH' }] }] : vals[i] > 5.1 ? [{ coding: [{ system: 'http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation', code: 'H' }] }] : vals[i] < 3.5 ? [{ coding: [{ code: 'L' }] }] : [{ coding: [{ code: 'N' }] }],
            },
          })),
        },
      });
    });
    const openTrend = async () => {
      await app.goto(`/patient/${hit.uuid}/results`);
      await app.settle();
      note('results-buttons', JSON.stringify(await page.getByRole('button').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') ?? (e.textContent ?? '').trim()).filter((x) => /potassium/i.test(x)))));
      await app.tap(page.getByRole('button', { name: /Show Serum potassium trend$/ }).first());
      return page.getByRole('dialog', { name: 'Trend: Serum potassium' });
    };
    let dialog = await openTrend();
    await expect(dialog.getByTestId('time-chart')).toBeVisible();
    const xs = await dialog.locator('[data-testid="time-chart"] circle').evaluateAll((els) =>
      els.filter((e) => Number(e.getAttribute('r')) < 6).map((e) => Number(e.getAttribute('cx'))),
    );
    note('trend-xs', JSON.stringify(xs));
    const sorted = [...xs].sort((a, b) => a - b);
    const span = sorted[sorted.length - 1] - sorted[0];
    const gapOld = sorted[1] - sorted[0];
    expect(gapOld / span, 'oldest point far left: time scaled, not even').toBeGreaterThan(0.8);
    const items = await dialog.getByRole('list', { name: /newest first/ }).getByRole('listitem').allInnerTexts();
    note('trend-list', JSON.stringify(items.map((s) => s.replace(/\s+/g, ' '))));
    expect(items[0]).toMatch(/5\.5/);
    await expect(dialog.getByTestId('mark-critical').first()).toBeVisible();
    const band = await dialog.getByTestId('normal-band').count();
    note('trend-band-with-range', String(band));
    await axe(page, 'trend sheet');
    const nBefore = urls.length;
    const showAll = dialog.getByRole('button', { name: 'Show all' });
    if (await showAll.count()) {
      await app.tap(showAll);
      await expect.poll(() => urls.length).toBeGreaterThan(nBefore);
      note('trend-showall-url', urls[urls.length - 1].replace(/patient=[^&]+/, 'patient=:id'));
      expect(urls[urls.length - 1]).toMatch(/_count=100/);
    } else {
      note('trend-showall', 'no Show all button with 4 results');
    }
    await app.shot('ut27-trend-time-scaled');

    // no range anywhere → no band
    withRange = false;
    await page.route('**/ws/rest/v1/conceptreferencerange?*', (r) => r.fulfill({ json: { results: [] } }));
    await page.route('**/ws/rest/v1/concept/*', async (r) => {
      const res = await r.fetch();
      const json = await res.json().catch(() => null);
      if (!json || typeof json !== 'object') {
        return r.fulfill({ response: res });
      }
      for (const k of ['lowNormal', 'hiNormal', 'lowCritical', 'hiCritical', 'lowAbsolute', 'hiAbsolute']) {
        if (k in json) {
          json[k] = null;
        }
      }
      await r.fulfill({ response: res, json });
    });
    dialog = await openTrend();
    await expect(dialog.getByTestId('time-chart')).toBeVisible();
    const band2 = await dialog.getByTestId('normal-band').count();
    note('trend-band-without-range', String(band2));
    expect(band2, 'no band without a range').toBe(0);
    expect(app.writes).toHaveLength(0);
  });
});

test.describe('ui-tester TASK-0027 AI-drafted label (read only) @uitester @t27ai', () => {
  test('a note stored with the AIAST marker shows "Drafted with AI assistant · reviewed and signed by"', async ({ app, page, api }) => {
    const p = (await (await api.get(`${REST}/patient/aebf64b8-5f89-44f4-bf5d-d8ff5d742d22?v=custom:(uuid,display)`)).json()) as { uuid?: string; display?: string };
    test.skip(!p?.uuid, 'no patient with an AI-drafted note on this server');
    await app.goto(`/patient/${p.uuid}/notes`);
    await app.settle();
    const line = page.getByText(/Drafted with AI assistant · reviewed and signed by/).first();
    await expect(line).toBeVisible();
    note('ai-line', (await line.innerText()).replace(/\s+/g, ' '));
    await expect(page.getByText(/^AIAST:/)).toHaveCount(0); // the raw marker is not shown as note text
    await axe(page, 'notes list with AI label');
    expect(app.writes).toHaveLength(0);
  });
});
