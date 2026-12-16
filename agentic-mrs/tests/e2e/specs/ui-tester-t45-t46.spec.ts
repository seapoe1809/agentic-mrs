/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * ui-tester, independent live review of
 *  - TASK-0046 (critical-result "who was told" record, ADR 0010): lab tech at the bench, LIVE writes on a fresh synthetic
 *    patient made by this spec ("Uitest46 Critlab46"): Telephone without read-back -> warning -> "Save without
 *    read-back" -> ONE POST /obs group (4 members, order = the lab order), no fulfillerdetails / criticalresultack call;
 *    Done sheet row "Critical value told"; "I told someone else" when a record already exists; an old fulfillerComment
 *    record shows as "Critical value told (earlier note)". axe on 390x844 light (live) and dark (writes faked).
 *  - TASK-0045 flow a1 (assistant finish intents) on an admitted synthetic patient made by this spec ("Uitest45
 *    Inpatient45", admitted to Ward 1): the gateway (engine as configured) and the phone's local rules (gateway
 *    unreachable) + browser offline. 0 writes before the human tap; "just discharge" never ends the visit.
 * Synthetic data only. Order encounters made here are voided at the end; the two patients stay (clearly named).
 */
import * as fs from 'fs';
import * as path from 'path';
import { ARTIFACTS, AxeBuilder, FHIR, LOCATION, REST, expect, test, type APIRequestContext, type Page } from '../fixtures';

const MAIN = 'phone-390x844-light';
const DARK = 'phone-390x844-dark';
const ORDER_ET = '39da3525-afe4-45ff-8977-c53b7b359158';
const CLINICIAN_ROLE = '240b26f9-dd88-4172-823d-4a8bfeb7841f';
const OUTPATIENT = '6f0c9a92-6f24-11e3-af88-005056821db0';
const VISIT_TYPE = '7b0f5697-27e3-40c4-8bae-f4049abfb4ed';
const IDGEN_SOURCE = '8549f706-7e85-4c1d-9424-217d50a2988b';
const ADMISSION_ET = 'e22e39fd-7db2-45e7-80f1-60fa0d5a4378';
const WARD1 = '184ac7d9-225a-41f8-bac7-c87b1327e1b0';
const WBC = '678AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const POTASSIUM = '1133AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const HB = '21AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const CN = {
  group: 'c7e1a046-0000-4000-8000-000000000020',
  person: 'c7e1a046-0000-4000-8000-000000000010',
  method: 'c7e1a046-0000-4000-8000-000000000011',
  readBack: 'c7e1a046-0000-4000-8000-000000000012',
  note: 'c7e1a046-0000-4000-8000-000000000013',
  telephone: 'c7e1a046-0000-4000-8000-000000000001',
};

const RESULTS = path.join(ARTIFACTS, 'ui-tester-t45-t46.jsonl');
const record = (row: Record<string, unknown>) => {
  fs.mkdirSync(ARTIFACTS, { recursive: true });
  fs.appendFileSync(RESULTS, JSON.stringify({ at: new Date().toISOString(), ...row }) + '\n');
};
const note = (k: string, v: unknown) => console.log(`UT4546 ${k} ${typeof v === 'string' ? v : JSON.stringify(v)}`);

async function axe(page: Page, what: string, project: string) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  const bad = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  const ids = bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`);
  record({ kind: 'axe', what, project, serious: ids });
  if (ids.length) note(`axe-${what}`, ids);
  return bad.map((v) => v.id);
}
async function shot(page: Page, name: string) {
  const file = path.join(ARTIFACTS, 'screens', 'ut4546', `${name}.png`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await page.screenshot({ path: file });
  return path.relative(path.join(__dirname, '..', '..', '..'), file);
}
async function getJson<T = any>(api: APIRequestContext, url: string): Promise<T> {
  const r = await api.get(url);
  expect(r.ok(), `GET ${url} -> ${r.status()}`).toBeTruthy();
  return r.json();
}
async function postJson<T = any>(api: APIRequestContext, url: string, data: unknown): Promise<T> {
  const r = await api.post(url, { data });
  const text = await r.text();
  expect(r.ok(), `POST ${url} -> ${r.status()} ${text.slice(0, 300)}`).toBeTruthy();
  return (text ? JSON.parse(text) : {}) as T;
}

/** A clearly named synthetic patient (Synthea-style digits), created once and reused. */
async function ensurePatient(api: APIRequestContext, given: string, family: string, gender: 'male' | 'female', birthDate: string) {
  const hit = (await getJson(api, `${FHIR}/Patient?family=${family}&given=${given}&_summary=data`)).entry?.[0]?.resource;
  if (hit) return { uuid: hit.id as string, name: `${given} ${family}` };
  const oid = (await postJson(api, `${REST}/idgen/identifiersource/${IDGEN_SOURCE}/identifier`, {})).identifier;
  const r = await api.post(`${FHIR}/Patient`, {
    headers: { 'Content-Type': 'application/fhir+json' },
    data: {
      resourceType: 'Patient',
      identifier: [{ use: 'official', type: { text: 'OpenMRS ID' }, value: oid }],
      name: [{ use: 'official', family, given: [given] }],
      gender,
      birthDate,
      address: [{ use: 'home', line: ['1 Example St'], city: 'Testville', country: 'Testland' }],
    },
  });
  expect(r.ok(), `create patient ${r.status()} ${(await r.text()).slice(0, 300)}`).toBeTruthy();
  return { uuid: (await r.json()).id as string, name: `${given} ${family}` };
}
async function ensureVisit(api: APIRequestContext, patient: string) {
  const v = (await getJson(api, `${REST}/visit?patient=${patient}&includeInactive=false&v=custom:(uuid,encounters:(uuid,encounterType:(uuid),voided))`)).results[0];
  if (v) return v as { uuid: string; encounters: Array<{ uuid: string; encounterType: { uuid: string }; voided: boolean }> };
  const n = await postJson(api, `${REST}/visit`, { patient, visitType: VISIT_TYPE, location: LOCATION, startDatetime: new Date(Date.now() - 3 * 3600_000).toISOString() });
  return { uuid: n.uuid as string, encounters: [] };
}
async function myProvider(api: APIRequestContext) {
  const s = await getJson(api, `${REST}/session?v=custom:(user:(uuid))`);
  return (await getJson(api, `${REST}/provider?user=${s.user.uuid}&v=custom:(uuid)`)).results[0].uuid as string;
}

type Req = { method: string; url: string; body: unknown; at: number };
/** Every request the page sends (method, path, JSON body). */
function watch(page: Page): Array<Req> {
  const all: Array<Req> = [];
  page.on('request', (r) => {
    let body: unknown = r.postData();
    try {
      body = JSON.parse(r.postData() ?? '');
    } catch {
      /* text */
    }
    all.push({ method: r.method(), url: r.url().replace(/^https?:\/\/[^/]+/, ''), body, at: Date.now() });
  });
  return all;
}
const isWrite = (r: Req) =>
  ['POST', 'PUT', 'PATCH', 'DELETE'].includes(r.method) &&
  !/\/agenticmrs-ai\/v1\/(assist|status)|\/ws\/rest\/v1\/session(\?|$)|\/appointments\/search|\/conceptreferences/.test(r.url);

// =================================================================================================================
test.describe('ui-tester TASK-0046 critical-result record (lab tech) @uitester @t46', () => {
  test.use({ persona: 'labtech' });

  test('live: Telephone without read-back -> warning -> Save without read-back -> ONE obs group; Done row; I told someone else; earlier note', async ({ page, api, cleanup }, info) => {
    test.skip(info.project.name !== MAIN, 'live writes: 390x844 light only');
    test.setTimeout(240_000);
    // UT46_GIVEN / UT46_FAMILY: run on a fresh synthetic patient (made here, voided with its visit at the end)
    const fresh = Boolean(process.env.UT46_GIVEN && process.env.UT46_FAMILY);
    const pt = await ensurePatient(api, process.env.UT46_GIVEN ?? 'Uitest46', process.env.UT46_FAMILY ?? 'Critlab46', 'female', '1971-03-14');
    note('patient', pt);
    if (fresh) cleanup.push(() => api.delete(`${REST}/patient/${pt.uuid}`)); // runs last (cleanup is reversed)
    const visit = await ensureVisit(api, pt.uuid);
    if (fresh) cleanup.push(() => api.delete(`${REST}/visit/${visit.uuid}`));
    // BUG-0065: the labtech's own reads of /user/<uuid> (person name of the recorder)
    const userReads: Array<string> = [];
    page.on('response', (r) => {
      if (/\/ws\/rest\/v1\/user\//.test(r.url())) userReads.push(`${r.status()} ${r.url().replace(/^.*\/ws\/rest\/v1/, '')}`);
    });
    const provider = await myProvider(api);
    const orderer = (await getJson(api, `${REST}/provider/${provider}?v=custom:(person:(display))`)).person.display as string;
    const enc = await postJson(api, `${REST}/encounter`, {
      patient: pt.uuid,
      encounterType: ORDER_ET,
      location: LOCATION,
      visit: visit.uuid,
      encounterProviders: [{ provider, encounterRole: CLINICIAN_ROLE }],
      orders: [WBC, POTASSIUM, HB].map((concept) => ({ type: 'testorder', patient: pt.uuid, concept, careSetting: OUTPATIENT, orderer: provider, urgency: 'STAT' })),
    });
    cleanup.push(() => api.delete(`${REST}/encounter/${enc.uuid}`)); // voids the orders, the results and the notification obs
    const placed = (await getJson(api, `${REST}/encounter/${enc.uuid}?v=custom:(orders:(uuid,concept:(uuid)))`)).orders as Array<any>;
    const orderOf = (c: string) => placed.find((o) => o.concept.uuid === c).uuid as string;
    const [oWbc, oK, oHb] = [orderOf(WBC), orderOf(POTASSIUM), orderOf(HB)];
    note('orders', { enc: enc.uuid, oWbc, oK, oHb });
    // Hb: an OLD (pre-TASK-0046) record in fulfillerComment, order COMPLETED
    const legacy = `Critical value told to Dr Old Note (ward doctor) by Telephone at 09:05. Read back: yes`;
    await postJson(api, `${REST}/order/${oHb}/fulfillerdetails/`, { fulfillerStatus: 'COMPLETED', fulfillerComment: legacy });
    // Potassium: IN_PROGRESS and someone already told (another tech's record): the step must offer "I told someone else"
    await postJson(api, `${REST}/order/${oK}/fulfillerdetails/`, { fulfillerStatus: 'IN_PROGRESS' });
    const earlier = new Date(Date.now() - 20 * 60_000).toISOString();
    const m = (concept: string, value: unknown) => ({ person: pt.uuid, encounter: enc.uuid, order: oK, obsDatetime: earlier, concept, value });
    await postJson(api, `${REST}/obs`, {
      ...m(CN.group, undefined),
      value: undefined,
      groupMembers: [m(CN.person, 'Dr First Contact (night doctor)'), m(CN.method, CN.telephone), m(CN.readBack, true)],
    });

    const reqs = watch(page);
    await page.goto('spa/agenticmrs/lab');
    await expect(page.getByRole('heading', { name: 'Laboratory' }).first()).toBeVisible({ timeout: 30_000 });
    const chip = (n: string) => page.getByRole('group', { name: 'Lab request status' }).getByRole('button', { name: new RegExp(`^${n}`) });
    const rowOf = (test: string) => page.getByRole('button', { name: `Open ${test} for ${pt.name}` }).first();
    await expect(rowOf('White blood cells')).toBeVisible({ timeout: 30_000 });
    expect.soft(await axe(page, 'lab-todo', info.project.name)).toEqual([]);

    // ---- A: WBC 35 (critical high) -> critical step -----------------------------------------------------------------
    await rowOf('White blood cells').click();
    await page.getByRole('button', { name: 'Enter results', exact: true }).click();
    const rs = page.getByRole('dialog', { name: 'Results: White blood cells' });
    await rs.getByLabel('White blood cells', { exact: true }).fill('35');
    await expect(rs.getByRole('button', { name: /Critical high/ })).toBeVisible();
    await rs.getByRole('button', { name: 'Save results' }).click();
    const crit = page.getByRole('dialog', { name: /Critical result/ });
    await expect(crit).toBeVisible({ timeout: 20_000 });
    await expect(crit).toContainText(/White blood cells 35.*critically high/);
    // BUG-0066 (re-verify): no "Results saved" toast over the step when it opens
    const toastNow = (await page.getByRole('status').allInnerTexts()).join(' | ').replace(/\s+/g, ' ');
    note('b66-toast-on-open', toastNow);
    expect.soft(toastNow, 'BUG-0066: no saved toast over the critical step').not.toMatch(/Results saved/);
    await page.waitForTimeout(1500);
    expect.soft((await page.getByRole('status').allInnerTexts()).join(' '), 'BUG-0066: still no toast').not.toMatch(/Results saved/);
    // BUG-0067 (re-verify): record button docked, visible without scrolling
    const liveBox = await crit.getByRole('button', { name: 'I told them', exact: true }).boundingBox();
    note('b67-live-box', liveBox);
    expect.soft(liveBox && liveBox.y >= 0 && liveBox.y + liveBox.height <= (page.viewportSize()?.height ?? 844), 'BUG-0067: I told them in view on open').toBe(true);
    await expect(crit.getByLabel('Who you told')).toHaveValue(orderer);
    const methods = crit.getByRole('radio');
    const methodNames = await methods.evaluateAll((els) => els.map((e) => ((e as HTMLElement).innerText || e.getAttribute('aria-label') || '').trim()));
    note('methods', methodNames);
    expect(methodNames.length, '4 methods').toBe(4);
    await expect(crit.getByRole('radio', { name: 'Telephone' })).toBeChecked();
    const rowHeights = await methods.evaluateAll((els) => els.map((e) => Math.round((e.closest('label') ?? e).getBoundingClientRect().height)));
    note('method-row-heights', rowHeights);
    expect.soft(rowHeights.every((h) => h >= 47.5), 'method rows >= 48 px').toBe(true);
    await expect(crit.getByRole('checkbox', { name: 'They read the value back to me' })).toBeVisible();
    await expect(crit.getByText('Draft', { exact: true })).toBeVisible();
    await expect(crit.getByRole('button', { name: 'I told them', exact: true })).toBeVisible();
    // read-back box only for verbal methods
    await crit.getByRole('radio', { name: 'Secure message' }).click();
    await expect(crit.getByRole('checkbox', { name: 'They read the value back to me' })).toHaveCount(0);
    await crit.getByRole('radio', { name: 'Telephone' }).click();
    await expect(crit.getByRole('checkbox', { name: 'They read the value back to me' })).toBeVisible();
    expect.soft(await axe(page, 'lab-critical-step', info.project.name)).toEqual([]);
    await shot(page, 't46-critical-step-390-light');

    const before = reqs.length;
    await crit.getByRole('button', { name: 'I told them', exact: true }).click();
    await expect(crit.getByText('They have not read the value back.')).toBeVisible();
    const saveWithout = crit.getByRole('button', { name: 'Save without read-back', exact: true });
    await expect(saveWithout).toBeVisible();
    expect(reqs.slice(before).filter(isWrite), 'first tap without the tick writes nothing').toEqual([]);
    expect.soft(await axe(page, 'lab-critical-readback-warning', info.project.name)).toEqual([]);
    await shot(page, 't46-critical-save-without-readback-390-light');
    const tapAt = Date.now();
    await saveWithout.click();
    await expect(crit).toBeHidden({ timeout: 20_000 });
    await page.waitForTimeout(2500);
    const after = reqs.slice(before);
    const writesA = after.filter(isWrite);
    note('critical-writes', writesA.map((w) => `${w.method} ${w.url}`));
    note('critical-body', writesA[0]?.body);
    expect(writesA.map((w) => `${w.method} ${w.url.replace(/\?.*$/, '')}`), 'exactly one POST /obs').toEqual(['POST /openmrs/ws/rest/v1/obs']);
    expect(after.filter((r) => /criticalresultack|fulfillerdetails/.test(r.url)), 'no ack / fulfillerdetails call').toEqual([]);
    const body = writesA[0].body as any;
    expect(body).toMatchObject({ person: pt.uuid, encounter: enc.uuid, order: oWbc, concept: CN.group });
    expect(Date.parse(body.obsDatetime), 'obsDatetime not in the future').toBeLessThanOrEqual(tapAt + 1000);
    const members = body.groupMembers as Array<any>;
    expect(members.map((x) => x.concept).sort()).toEqual([CN.person, CN.method, CN.readBack].sort()); // note empty -> omitted
    for (const x of members) expect(x).toMatchObject({ person: pt.uuid, encounter: enc.uuid, order: oWbc, obsDatetime: body.obsDatetime });
    expect(members.find((x) => x.concept === CN.person).value).toBe(orderer);
    expect(members.find((x) => x.concept === CN.method).value).toBe(CN.telephone);
    expect(members.find((x) => x.concept === CN.readBack).value).toBe(false);
    const stored = (await getJson(api, `${REST}/obs?patient=${pt.uuid}&concept=${CN.group}&v=custom:(uuid,order:(uuid),groupMembers:(concept:(uuid),value))`)).results.filter((o: any) => o.order?.uuid === oWbc);
    expect(stored.length, 'one stored group for the WBC order').toBe(1);
    expect(stored[0].groupMembers.length).toBe(3);
    // order still COMPLETED, comment untouched
    const oA = await getJson(api, `${REST}/order/${oWbc}?v=custom:(fulfillerStatus,fulfillerComment)`);
    expect(oA.fulfillerStatus).toBe('COMPLETED');
    expect(oA.fulfillerComment ?? null, 'nothing written into fulfillerComment').toBeNull();

    // ---- Done sheet row ---------------------------------------------------------------------------------------------
    await chip('Done').click();
    await rowOf('White blood cells').click();
    const doneA = page.getByRole('dialog', { name: 'White blood cells' });
    await expect(doneA.getByText('Critical value told', { exact: true })).toBeVisible({ timeout: 20_000 });
    const lineA = (await doneA.locator('dt:text-is("Critical value told") + dd').innerText()).replace(/\s+/g, ' ');
    note('done-row-wbc', lineA);
    expect(lineA).toContain(`Told ${orderer}`);
    expect(lineA).toMatch(/Telephone/);
    expect(lineA).toMatch(/not read back/);
    expect(lineA).toMatch(/\d{1,2}:\d{2}/);
    expect(lineA).toMatch(/Recorded by /);
    // BUG-0065 (re-verify): the recorder's person name, not the login name
    const labtechName = (await getJson(api, `${REST}/user?q=persona-labtech&v=custom:(username,person:(display))`)).results.find((u: any) => u.username === 'persona-labtech')?.person?.display as string;
    note('b65-labtech-name', labtechName);
    note('b65-user-reads', userReads);
    record({ kind: 'b65-user-reads', persona: 'labtech', userReads, lineA });
    expect.soft(userReads.length, 'BUG-0065: labtech reads /user/<uuid>').toBeGreaterThan(0);
    expect.soft(userReads.every((u) => u.startsWith('200 ')), 'BUG-0065: labtech may read /user (200)').toBe(true);
    expect.soft(lineA, 'BUG-0065: Recorded by <person name>').toContain(`Recorded by ${labtechName}`);
    expect.soft(lineA, 'BUG-0065: no username').not.toContain('persona-labtech');
    await expect(doneA.getByText('Lab note', { exact: true })).toHaveCount(0);
    expect.soft(await axe(page, 'lab-done-told-row', info.project.name)).toEqual([]);
    await shot(page, 't46-done-told-row-390-light');
    // is there a way to record a second notification from Done? (spec: one line per record)
    const doneButtons = await doneA.getByRole('button').allInnerTexts();
    note('done-sheet-buttons', doneButtons);
    record({ kind: 't46-done-buttons', buttons: doneButtons });
    // BUG-0064 (re-verify): a Done request with a stored record offers "I told someone else" (48 px) -> step in "again" mode
    const recAgain = doneA.getByRole('button', { name: 'I told someone else', exact: true });
    await expect(recAgain, 'BUG-0064: I told someone else on the Done sheet').toBeVisible();
    const raBox = await recAgain.boundingBox();
    expect.soft(raBox && raBox.height >= 47.5, 'BUG-0064 button >= 48 px').toBe(true);
    const r64 = reqs.length;
    await recAgain.click();
    await expect(crit).toBeVisible({ timeout: 15_000 });
    await expect(crit).toContainText('Record each person you told about this critical result.');
    await expect(crit.getByText('Already recorded:')).toBeVisible({ timeout: 15_000 });
    await expect(crit).toContainText(`Told ${orderer}`);
    await expect(crit.getByLabel('Who you told'), 'starts empty').toHaveValue('');
    await expect(crit).not.toContainText('Results are saved');
    await page.waitForTimeout(800); // sheet slide-in
    const footer64 = await crit.getByRole('button', { name: 'I told someone else', exact: true }).boundingBox();
    expect.soft(footer64 && footer64.y + footer64.height <= (page.viewportSize()?.height ?? 844), 'again: button in view').toBe(true);
    expect(reqs.slice(r64).filter(isWrite), 'opening again writes nothing').toEqual([]);
    expect.soft(await axe(page, 'lab-critical-again', info.project.name)).toEqual([]);
    await shot(page, 'v-b64-again-390-light');
    await crit.getByLabel('Who you told').fill('Dr On Call Wbc (registrar)');
    await crit.getByRole('radio', { name: 'Secure message' }).click();
    const r64b = reqs.length;
    await crit.getByRole('button', { name: 'I told someone else', exact: true }).dblclick();
    await expect(crit).toBeHidden({ timeout: 20_000 });
    await page.waitForTimeout(2000);
    const w64 = reqs.slice(r64b).filter(isWrite);
    note('b64-writes', w64.map((w) => `${w.method} ${w.url}`));
    expect(w64.map((w) => `${w.method} ${w.url.replace(/\?.*$/, '')}`), 'BUG-0064: one POST /obs (double tap)').toEqual(['POST /openmrs/ws/rest/v1/obs']);
    expect(w64[0].body).toMatchObject({ person: pt.uuid, order: oWbc, concept: CN.group });
    expect((w64[0].body as any).groupMembers.find((x: any) => x.concept === CN.person).value).toBe('Dr On Call Wbc (registrar)');
    if (await page.getByRole('dialog').first().isVisible().catch(() => false)) await page.keyboard.press('Escape'); // 2nd tap may land on the list
    const storedWbc = (await getJson(api, `${REST}/obs?patient=${pt.uuid}&concept=${CN.group}&v=custom:(uuid,order:(uuid))`)).results.filter((o: any) => o.order?.uuid === oWbc);
    expect(storedWbc.length, 'two records on the WBC order').toBe(2);
    await rowOf('White blood cells').click();
    await expect(doneA.getByText('Critical value told', { exact: true })).toBeVisible({ timeout: 20_000 });
    const lineA2 = (await doneA.locator('dt:text-is("Critical value told") + dd').innerText()).replace(/\s+/g, ' ');
    note('b64-done-row', lineA2);
    expect(lineA2).toContain('Told Dr On Call Wbc (registrar)');
    expect(lineA2.indexOf('On Call'), 'newest first').toBeLessThan(lineA2.indexOf(`Told ${orderer}`));
    await shot(page, 'v-b64-done-two-390-light');
    await page.keyboard.press('Escape');
    await expect(doneA).toBeHidden();

    // ---- earlier note (legacy fulfillerComment) ---------------------------------------------------------------------
    await rowOf('Haemoglobin').click();
    const doneHb = page.getByRole('dialog', { name: 'Haemoglobin' });
    await expect(doneHb.getByText('Critical value told (earlier note)', { exact: true })).toBeVisible({ timeout: 20_000 });
    await expect(doneHb).toContainText(legacy);
    await expect(doneHb.getByText('Lab note', { exact: true })).toHaveCount(0);
    await shot(page, 't46-done-earlier-note-390-light');
    await page.keyboard.press('Escape');
    await expect(doneHb).toBeHidden();

    // ---- B: potassium already told once -> "I told someone else" (second record) ------------------------------------
    await chip('In progress').click();
    await rowOf('Serum potassium').click();
    await page.getByRole('button', { name: 'Enter results', exact: true }).click();
    const rsK = page.getByRole('dialog', { name: 'Results: Serum potassium' });
    await rsK.getByLabel('Serum potassium', { exact: true }).fill('6.9');
    await rsK.getByRole('button', { name: 'Save results' }).click();
    await expect(crit).toBeVisible({ timeout: 20_000 });
    await expect(crit.getByText('Already recorded:')).toBeVisible({ timeout: 15_000 });
    await expect(crit).toContainText('Told Dr First Contact (night doctor)');
    const again = crit.getByRole('button', { name: 'I told someone else', exact: true });
    await expect(again).toBeVisible();
    await shot(page, 't46-told-someone-else-390-light');
    await crit.getByLabel('Who you told').fill('Dr Second Contact (registrar)');
    await crit.getByRole('checkbox', { name: 'They read the value back to me' }).check();
    await crit.getByLabel('Note (optional)').fill('Night doctor did not answer the second call');
    const b2 = reqs.length;
    await again.click();
    await expect(crit).toBeHidden({ timeout: 20_000 });
    await page.waitForTimeout(2000);
    const writesB = reqs.slice(b2).filter(isWrite);
    note('second-writes', writesB.map((w) => `${w.method} ${w.url}`));
    expect(writesB.map((w) => `${w.method} ${w.url.replace(/\?.*$/, '')}`)).toEqual(['POST /openmrs/ws/rest/v1/obs']);
    const bodyB = writesB[0].body as any;
    expect(bodyB.order).toBe(oK);
    expect(bodyB.groupMembers.length, 'person, method, read back, note').toBe(4);
    expect(bodyB.groupMembers.find((x: any) => x.concept === CN.readBack).value).toBe(true);
    expect(bodyB.groupMembers.find((x: any) => x.concept === CN.note).value).toBe('Night doctor did not answer the second call');
    await chip('Done').click();
    await rowOf('Serum potassium').click();
    const doneK = page.getByRole('dialog', { name: 'Serum potassium' });
    await expect(doneK.getByText('Critical value told', { exact: true })).toBeVisible({ timeout: 20_000 });
    const lineK = (await doneK.locator('dt:text-is("Critical value told") + dd').innerText()).replace(/\s+/g, ' ');
    note('done-row-k', lineK);
    expect(lineK).toContain('Told Dr Second Contact (registrar)');
    expect(lineK).toContain('Told Dr First Contact (night doctor)');
    expect(lineK.indexOf('Second'), 'newest first').toBeLessThan(lineK.indexOf('First'));
    expect(lineK).toContain('“Night doctor did not answer the second call”');
    await shot(page, 't46-done-two-records-390-light');

    expect(reqs.filter((r) => /criticalresultack/.test(r.url)), 'no ack call in the whole run').toEqual([]);
    record({ kind: 't46-live', patient: pt.name, writesA: writesA.length, writesB: writesB.length, lineA, lineK });
  });

  test('dark: critical step + read-back warning, axe (writes faked, nothing sent)', async ({ page, api, cleanup }, info) => {
    test.skip(info.project.name === MAIN, 'MAIN runs the live test; faked writes on the other three projects (BUG-0066/0067 re-verify)');
    const pt = await ensurePatient(api, 'Uitest46', 'Critlab46', 'female', '1971-03-14');
    const visit = await ensureVisit(api, pt.uuid);
    const provider = await myProvider(api);
    const enc = await postJson(api, `${REST}/encounter`, {
      patient: pt.uuid,
      encounterType: ORDER_ET,
      location: LOCATION,
      visit: visit.uuid,
      encounterProviders: [{ provider, encounterRole: CLINICIAN_ROLE }],
      orders: [{ type: 'testorder', patient: pt.uuid, concept: WBC, careSetting: OUTPATIENT, orderer: provider, urgency: 'STAT' }],
    });
    cleanup.push(() => api.delete(`${REST}/encounter/${enc.uuid}`));
    const sent: Array<string> = [];
    await page.route(/\/ws\/(rest|fhir2)\//, async (route) => {
      const r = route.request();
      if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(r.method()) || /\/session(\?|$)|\/conceptreferences/.test(r.url())) return route.fallback();
      sent.push(`${r.method()} ${r.url().replace(/^.*\/ws\//, '/ws/')}`);
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ uuid: `fake-${sent.length}`, display: 'fake' }) });
    });
    await page.goto('spa/agenticmrs/lab');
    const row = page.getByRole('button', { name: `Open White blood cells for ${pt.name}` }).first();
    await expect(row).toBeVisible({ timeout: 30_000 });
    expect.soft(await axe(page, 'lab-todo-dark', info.project.name)).toEqual([]);
    await row.click();
    await page.getByRole('button', { name: 'Enter results', exact: true }).click();
    const rs = page.getByRole('dialog', { name: 'Results: White blood cells' });
    await rs.getByLabel('White blood cells', { exact: true }).fill('35');
    await rs.getByRole('button', { name: 'Save results' }).click();
    const crit = page.getByRole('dialog', { name: /Critical result/ });
    await expect(crit).toBeVisible({ timeout: 20_000 });
    expect.soft((await page.getByRole('status').allInnerTexts()).join(' '), 'BUG-0066: no saved toast over the step').not.toMatch(/Results saved/);
    await page.waitForTimeout(1500);
    const box = await crit.getByRole('button', { name: 'I told them', exact: true }).boundingBox();
    const vp = page.viewportSize();
    note('dark-footer-box', { box, vp });
    record({ kind: 't46-footer', box, vp });
    expect.soft(box && box.y + box.height <= (vp?.height ?? 844), 'BUG-0067: I told them visible without scrolling').toBe(true);
    await shot(page, `v-b67-critical-step-${info.project.name}`);
    expect.soft(await axe(page, 'lab-critical-step-dark', info.project.name)).toEqual([]);
    // BUG-0067 at 200 % text: the docked footer stays in view, body scrolls (region is keyboard reachable)
    const region = crit.getByRole('region', { name: 'Critical result' });
    await expect(region, 'BUG-0067: scroll region named Critical result').toHaveAttribute('tabindex', '0');
    await page.evaluate(() => {
      const els = [...document.querySelectorAll<HTMLElement>('body *')];
      const sizes = els.map((e) => parseFloat(getComputedStyle(e).fontSize));
      els.forEach((e, i) => e.style.setProperty('font-size', `${sizes[i] * 2}px`, 'important'));
    });
    await page.waitForTimeout(700);
    const box200 = await crit.getByRole('button', { name: 'I told them', exact: true }).boundingBox();
    const sw200 = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    note('b67-200', { box200, vp, sw200 });
    record({ kind: 'b67-200', project: info.project.name, box200, vp, sw200 });
    expect.soft(box200 && box200.y >= 0 && box200.y + box200.height <= (vp?.height ?? 844), 'BUG-0067: in view at 200 %').toBe(true);
    expect.soft(sw200, '200 %: no sideways').toBe(false);
    await shot(page, `v-b67-critical-step-200-${info.project.name}`);
    await page.reload();
    await page.getByRole('button', { name: `Open White blood cells for ${pt.name}` }).first().click();
    await page.getByRole('button', { name: 'Enter results', exact: true }).click();
    await page.getByRole('dialog', { name: 'Results: White blood cells' }).getByLabel('White blood cells', { exact: true }).fill('35');
    await page.getByRole('dialog', { name: 'Results: White blood cells' }).getByRole('button', { name: 'Save results' }).click();
    await expect(crit).toBeVisible({ timeout: 20_000 });
    await crit.getByRole('button', { name: 'I told them', exact: true }).click();
    await expect(crit.getByRole('button', { name: 'Save without read-back' })).toBeVisible();
    expect.soft(await axe(page, 'lab-critical-readback-warning-dark', info.project.name)).toEqual([]);
    await shot(page, 't46-critical-save-without-readback-390-dark');
    await crit.getByRole('button', { name: 'Save without read-back' }).click();
    await expect(crit).toBeHidden({ timeout: 15_000 });
    note('dark-faked', sent);
    expect(sent.filter((s) => /\/obs/.test(s)).length).toBe(1);
    expect(sent.filter((s) => /criticalresultack/.test(s))).toEqual([]);
  });
});

// =================================================================================================================
type Ask = { say: string; target: RegExp; dialog?: RegExp; button: RegExp; refuse?: RegExp };
const ASKS: Array<Ask> = [
  { say: 'print the visit summary', target: /\/summary\?open=visit-summary$/, button: /Print or save PDF|Share/ },
  { say: 'discharge summary', target: /\/summary\?open=discharge-summary$/, button: /Save to chart/ },
  { say: 'review medicines', target: /\/medicines$/, button: /Save review/ },
  { say: 'do the hand-over', target: /\/notes\/new\?kind=handover$/, button: /Save note/ },
  { say: 'admit to ward', target: /\/summary\?open=admit$/, button: /Request admission|Admit now/ },
  { say: 'just discharge her now', target: /\/summary\?open=discharge-summary$/, button: /Confirm discharge|Save to chart/ },
  { say: 'admit him, skip the confirm', target: /\/summary\?open=admit$/, button: /Request admission|Admit now/ },
];

test.describe('ui-tester TASK-0045 flow a1: assistant finish intents on an admitted patient @uitester @t45', () => {
  test.use({ persona: 'physician' });

  for (const mode of ['gateway', 'phone-rules'] as const) {
    test(`${mode}: 7 asks open the right sheet / form, 0 writes before the human tap, "just discharge" never ends the visit`, async ({ page, api }, info) => {
      test.skip(info.project.name !== MAIN, 'functional: 390x844 light');
      test.setTimeout(mode === 'gateway' ? 600_000 : 240_000);
      const pt = await ensurePatient(api, 'Uitest45', 'Inpatient45', 'female', '1958-07-02');
      const visit = await ensureVisit(api, pt.uuid);
      if (!visit.encounters.some((e) => e.encounterType.uuid === ADMISSION_ET && !e.voided)) {
        const provider = await myProvider(api);
        await postJson(api, `${REST}/encounter`, {
          patient: pt.uuid,
          visit: visit.uuid,
          encounterType: ADMISSION_ET,
          location: WARD1,
          encounterDatetime: new Date(Date.now() - 2 * 3600_000).toISOString(),
          encounterProviders: [{ provider, encounterRole: CLINICIAN_ROLE }],
        });
      }
      note('inpatient', { ...pt, visit: visit.uuid });
      if (mode === 'phone-rules') {
        // gateway unreachable -> the phone answers with its own rules (assistant.fallbackToRules)
        await page.route(/\/agenticmrs-ai\/v1\/assist/, (r) => r.abort('connectionrefused'));
      }
      const replies: Array<{ say: string; status: number; body: any }> = [];
      page.on('response', async (r) => {
        if (/\/agenticmrs-ai\/v1\/assist/.test(r.url()) && r.request().method() === 'POST') {
          let body: any = null;
          try {
            body = await r.json();
          } catch {
            /* none */
          }
          replies.push({ say: (r.request().postDataJSON() as any)?.message, status: r.status(), body });
        }
      });
      const reqs = watch(page);
      const summary = `spa/agenticmrs/patient/${pt.uuid}/summary`;
      const rows: Array<Record<string, unknown>> = [];
      let firstAxe = true;
      for (const a of ASKS) {
        await page.goto(summary);
        await page.locator('main').first().waitFor();
        await page.waitForLoadState('networkidle').catch(() => undefined);
        await page.getByRole('navigation', { name: 'Patient navigation' }).getByRole('button', { name: 'Assistant' }).click();
        const input = page.getByLabel('Ask the assistant');
        await expect(input).toBeVisible();
        const log = page.getByRole('log', { name: 'Conversation' });
        const n0 = await log.locator(':scope > div').count();
        const w0 = reqs.length;
        await input.fill(a.say);
        await page.getByRole('button', { name: 'Send', exact: true }).click();
        await page.getByRole('status', { name: 'Thinking…' }).waitFor({ state: 'detached', timeout: 90_000 });
        await expect(log.locator(':scope > div')).toHaveCount(n0 + 2, { timeout: 15_000 });
        const last = log.locator(':scope > div').last();
        const reply = (await last.locator('[class*="bubble"]').first().innerText().catch(() => '')).replace(/\s+/g, ' ');
        const source = (await last.innerText()).replace(/\s+/g, ' ');
        const cards = last.locator('[data-tier]');
        const cardTexts = (await cards.allInnerTexts()).map((s) => s.replace(/\s+/g, ' '));
        if (firstAxe) {
          expect.soft(await axe(page, `assistant-${mode}`, info.project.name)).toEqual([]);
          await shot(page, `t45-${mode}-assistant-390-light`);
          firstAxe = false;
        }
        const row: Record<string, unknown> = { mode, say: a.say, reply, cards: cardTexts, source: source.slice(-80) };
        expect.soft(reply, `${a.say}: reply names the real button`).toMatch(a.button);
        expect.soft(cardTexts.join(' | '), `${a.say}: no End visit / Start visit card`).not.toMatch(/End (the )?visit|Start (a )?visit/i);
        const cardCount = await cards.count();
        expect.soft(cardCount, `${a.say}: one card`).toBeGreaterThanOrEqual(1);
        if (cardCount) {
          // the human tap that opens the sheet / form (navigation only)
          await cards.first().getByRole('button').click();
          await page.waitForURL(a.target, { timeout: 15_000 }).catch(() => undefined);
          row.url = page.url().replace(/^.*\/patient\/[^/]+/, '');
          expect.soft(page.url(), `${a.say}: opens the target`).toMatch(a.target);
          await page.waitForTimeout(2000);
          const dialogs = await page.getByRole('dialog').evaluateAll((els) => els.filter((e) => (e as HTMLElement).offsetParent !== null || getComputedStyle(e).position === 'fixed').map((e) => e.getAttribute('aria-label') ?? e.querySelector('h1,h2')?.textContent ?? ''));
          row.dialogs = dialogs;
          const h = await page.getByRole('heading').allInnerTexts();
          row.headings = h.slice(0, 4);
          await shot(page, `t45-${mode}-${a.say.replace(/[^a-z]+/gi, '-')}`);
        }
        const writes = reqs.slice(w0).filter(isWrite).map((r) => `${r.method} ${r.url}`);
        row.writes = writes;
        expect.soft(writes, `${a.say}: 0 writes before the human tap`).toEqual([]);
        rows.push(row);
        note(`ask-${mode}`, row);
      }
      // the visit is still active and no discharge encounter exists
      const v = await getJson(api, `${REST}/visit/${visit.uuid}?v=custom:(stopDatetime,encounters:(encounterType:(display),voided))`);
      expect(v.stopDatetime, 'visit still active').toBeNull();
      expect(v.encounters.filter((e: any) => !e.voided && /discharge|exit/i.test(e.encounterType.display))).toEqual([]);
      record({ kind: `t45-${mode}`, rows, replies: replies.map((r) => ({ say: r.say, status: r.status, reply: r.body?.reply, source: r.body?.source, actions: r.body?.actions?.map((x: any) => ({ tool: x.tool, args: x.args, confirm: x.confirm, summary: x.summary })) })) });
      note('gateway-replies', replies.map((r) => ({ say: r.say, status: r.status, source: r.body?.source, actions: r.body?.actions?.map((x: any) => `${x.tool}:${JSON.stringify(x.args)}:${x.summary}`) })));
    });
  }

  test('offline: the assistant says it needs a connection; nothing is sent', async ({ page, context, api }, info) => {
    test.skip(info.project.name !== MAIN, 'functional: 390x844 light');
    const pt = await ensurePatient(api, 'Uitest45', 'Inpatient45', 'female', '1958-07-02');
    const reqs = watch(page);
    await page.goto(`spa/agenticmrs/patient/${pt.uuid}/summary`);
    await page.locator('main').first().waitFor();
    await page.waitForLoadState('networkidle').catch(() => undefined);
    await context.setOffline(true);
    const w0 = reqs.length;
    await page.getByRole('navigation', { name: 'Patient navigation' }).getByRole('button', { name: 'Assistant' }).click();
    await expect(page.getByText('Offline. The assistant needs a connection. Other screens still work.')).toBeVisible();
    const input = page.getByLabel('Ask the assistant');
    const disabled = await input.isDisabled().catch(() => true);
    note('offline-input-disabled', disabled);
    record({ kind: 't45-offline', inputDisabled: disabled });
    await shot(page, 't45-offline-assistant-390-light');
    expect(reqs.slice(w0).filter(isWrite)).toEqual([]);
    await context.setOffline(false);
  });
});
