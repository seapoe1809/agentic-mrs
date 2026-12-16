/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * ui-tester, independent live review of TASK-0048 (guardian relationship + guardian phone + consent, ADR 0012), phone side.
 *
 * READ ONLY on shared seeded patients (another ui-tester lane runs in parallel):
 *  - Test Scenario-Child (seeded Guardian/Ward, Test Scenario-Guardian, 555-0197, consent care = given),
 *  - Lynn917 Halvorson124 (seeded Parent/Child, Test Scenario-Parent, M -> "Father", 555-0198, no consent),
 *  - an adult (Test Scenario-DMHTN): no guardian line, no guardian block.
 *  Checks: header line (role, name, tel: link >= 48 px), Family "Parent or guardian" block, consent list per scope,
 *  Draft tag; axe serious/critical = 0, targets >= 48 px, no sideways scroll; 200 % text on the header + block.
 *
 * WRITES only on a fresh synthetic child made by this spec ("Ut48 Kid<digits>"), 390x844 light: link a NEW guardian
 * (phone required: Save without it writes nothing), change the phone, record consent, unlink with a reason. Every REST
 * payload is checked: relationship with the guardian on side A, consent obs group with NO encounter, uuids from the
 * knowledgebase-generated config. Everything created is voided afterwards.
 */
import * as fs from 'fs';
import * as path from 'path';
import { ARTIFACTS, AxeBuilder, LOCATION, REST, expect, test, type APIRequestContext, type Page } from '../fixtures';
import { assertSynthetic } from '../data';

const REPO = path.join(__dirname, '..', '..', '..');
const KB = JSON.parse(fs.readFileSync(path.join(REPO, 'knowledgebase', 'sync', 'generated', 'frontend', 'agenticmrs-config.json'), 'utf8'));
function findKey(o: any, k: string): any {
  if (o && typeof o === 'object') {
    if (k in o) return o[k];
    for (const v of Object.values(o)) {
      const r = findKey(v, k);
      if (r) return r;
    }
  }
  return undefined;
}
const G = findKey(KB, 'guardian');
const TYPE = Object.fromEntries(G.relationshipTypes.map((x: any) => [x.id, x]));
const C = G.consent;
const byId = (list: Array<any>, id: string) => list.find((x) => x.id === id).uuid as string;

const CHILD = { uuid: 'c6f58bbd-cf47-4cc6-a47b-05e5c20c8d3a', name: 'Test Scenario-Child', guardian: 'Test Scenario-Guardian', phone: '555-0197', role: 'Guardian' };
const LYNN = { uuid: '98d72e20-7b10-445c-89db-99b42c20a11c', name: 'Lynn917 Halvorson124', guardian: 'Test Scenario-Parent', phone: '555-0198', role: 'Father' };
const ADULT = { uuid: 'cac64717-ad19-4485-a50d-519f95e886c2', name: 'Test Scenario-DMHTN' };
const IDGEN_SOURCE = '8549f706-7e85-4c1d-9424-217d50a2988b';
const OPENMRS_ID = '05a29f94-c0ed-11e2-94be-8c13b969e334';
const MAIN = 'phone-390x844-light';

const RESULTS = path.join(ARTIFACTS, 'ui-tester-t48.jsonl');
const record = (row: Record<string, unknown>) => {
  fs.mkdirSync(ARTIFACTS, { recursive: true });
  fs.appendFileSync(RESULTS, JSON.stringify({ at: new Date().toISOString(), ...row }) + '\n');
};
const note = (k: string, v: unknown) => console.log(`UT48 ${k} ${typeof v === 'string' ? v : JSON.stringify(v)}`);

async function shot(page: Page, name: string) {
  const file = path.join(ARTIFACTS, 'screens', 'ut48', `${name}.png`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await page.screenshot({ path: file });
  return path.relative(REPO, file);
}

/** axe serious/critical + visible controls < 48 px + sideways scroll. */
async function looks(page: Page, what: string, project: string) {
  await page.waitForTimeout(450);
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  const serious = r.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`);
  const audit = await page.evaluate(() => {
    const out: Array<string> = [];
    if (document.documentElement.scrollWidth > window.innerWidth + 1) out.push(`sideways ${document.documentElement.scrollWidth}>${window.innerWidth}`);
    const px = (v: string) => (v.endsWith('px') ? parseFloat(v) : 0);
    document.querySelectorAll<HTMLElement>('main a[href], main button, main [role=button], main [role=radio], [role=dialog] a[href], [role=dialog] button, [role=dialog] [role=radio], [role=dialog] input:not([type=hidden])').forEach((el) => {
      const b = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      if (!b.width || !b.height || s.visibility === 'hidden' || el.closest('[aria-hidden="true"], [inert]') || (b.width <= 1 && b.height <= 1)) return;
      let h = b.height;
      let w = b.width;
      for (const pseudo of ['::after', '::before']) {
        const ps = getComputedStyle(el, pseudo);
        if (ps.content !== 'none' && ps.position === 'absolute') {
          h = Math.max(h, b.height - px(ps.top) - px(ps.bottom));
          w = Math.max(w, b.width - px(ps.left) - px(ps.right));
        }
      }
      if (h < 47.5 || w < 47.5) out.push(`target ${el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') || el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 40)}" ${Math.round(w)}x${Math.round(h)}`);
    });
    return [...new Set(out)];
  });
  record({ kind: 'looks', what, project, serious, audit });
  if (serious.length || audit.length) note(`looks-${what}-${project}`, { serious, audit });
  expect.soft(serious, `axe serious/critical on ${what}`).toEqual([]);
  expect.soft(audit, `targets/sideways on ${what}`).toEqual([]);
}

async function doubleText(page: Page) {
  await page.evaluate(() => {
    const els = [...document.querySelectorAll<HTMLElement>('body *')];
    const sizes = els.map((e) => parseFloat(getComputedStyle(e).fontSize));
    els.forEach((e, i) => e.style.setProperty('font-size', `${sizes[i] * 2}px`, 'important'));
  });
  await page.waitForTimeout(700);
}

type Req = { method: string; url: string; body: any };
function watch(page: Page): Array<Req> {
  const all: Array<Req> = [];
  page.on('request', (r) => {
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(r.method())) return;
    if (!/\/ws\//.test(r.url()) || /\/ws\/rest\/v1\/session(\?|$)|\/appointments\/search|\/conceptreferences/.test(r.url())) return;
    let body: any = r.postData();
    try {
      body = JSON.parse(r.postData() ?? '');
    } catch {
      /* text */
    }
    all.push({ method: r.method(), url: r.url().replace(/^https?:\/\/[^/]+\/openmrs/, ''), body });
  });
  return all;
}
const shape = (w: Array<Req>) => w.map((x) => `${x.method} ${x.url.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ':id').replace(/\?.*$/, '')}`);

async function openSummary(page: Page, uuid: string) {
  await page.goto(`spa/agenticmrs/patient/${uuid}/summary`);
  await page.locator('main').first().waitFor();
  await page.waitForLoadState('networkidle').catch(() => undefined);
}

const today = () => new Date().toISOString().slice(0, 10);

// ======================================================================================================== read only
test.describe('ui-tester TASK-0048 guardian, read only (shared seeded patients) @uitester @t48', () => {
  test('header line: Test Scenario-Child (Guardian 555-0197), Lynn917 (Father 555-0198), adult none; looks', async ({ page, app }, info) => {
    const pj = info.project.name;
    // ---- child
    await openSummary(page, CHILD.uuid);
    const line = page.getByTestId('header-guardian');
    await expect(line).toBeVisible({ timeout: 30_000 });
    const lineText = (await line.innerText()).replace(/\s+/g, ' ');
    note(`child-line-${pj}`, lineText);
    expect(lineText).toContain(CHILD.role);
    expect(lineText).toContain(CHILD.guardian);
    const call = line.getByRole('link', { name: `Call ${CHILD.guardian} (${CHILD.role}) on ${CHILD.phone}` });
    await expect(call).toBeVisible();
    await expect(call).toHaveText(CHILD.phone);
    await expect(call).toHaveAttribute('href', 'tel:5550197');
    const cb = await call.boundingBox();
    note(`child-call-box-${pj}`, cb);
    expect(cb!.height, 'tel: link >= 48 px high').toBeGreaterThanOrEqual(47.5);
    expect(cb!.width, 'tel: link >= 48 px wide').toBeGreaterThanOrEqual(47.5);
    // the name opens Family (guardian is not a patient), not the call
    await expect(line.getByRole('button', { name: `${CHILD.role}: ${CHILD.guardian}. Go to Family.` })).toBeVisible();
    await looks(page, 'child-header', pj);
    await shot(page, `child-header-${pj}`);
    // 200 % text: the line keeps role + name + call, no sideways scroll
    await doubleText(page);
    const sw = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    const cb2 = await call.boundingBox();
    const overlap = await line.evaluate((el) => {
      const btn = el.querySelector('button')!.getBoundingClientRect();
      const a = el.querySelector('a')!.getBoundingClientRect();
      return Math.min(btn.right, a.right) - Math.max(btn.left, a.left) > 2 && Math.min(btn.bottom, a.bottom) - Math.max(btn.top, a.top) > 2;
    });
    note(`child-line-200-${pj}`, { sw, cb2, overlap });
    expect.soft(sw, '200 %: no sideways scroll').toBe(false);
    expect.soft(overlap, '200 %: name button and call link do not overlap').toBe(false);
    expect.soft(cb2 && cb2.x >= 0 && cb2.x + cb2.width <= (page.viewportSize()?.width ?? 390) + 1, '200 %: call link inside the screen').toBe(true);
    await shot(page, `child-header-200-${pj}`);

    // ---- Lynn917: Parent/Child, male -> Father
    await openSummary(page, LYNN.uuid);
    const l2 = page.getByTestId('header-guardian');
    await expect(l2).toBeVisible({ timeout: 30_000 });
    const l2Text = (await l2.innerText()).replace(/\s+/g, ' ');
    note(`lynn-line-${pj}`, l2Text);
    expect(l2Text).toContain(LYNN.role);
    expect(l2Text).toContain(LYNN.guardian);
    expect(l2Text.replace(LYNN.guardian, '')).not.toMatch(/\bParent\b/); // the role word is Father, not Parent ("Test Scenario-Parent" is the name)
    const call2 = l2.getByRole('link', { name: `Call ${LYNN.guardian} (${LYNN.role}) on ${LYNN.phone}` });
    await expect(call2).toHaveAttribute('href', 'tel:5550198');
    expect((await call2.boundingBox())!.height).toBeGreaterThanOrEqual(47.5);
    await shot(page, `lynn-header-${pj}`);

    // ---- adult: no line
    await openSummary(page, ADULT.uuid);
    await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(1500);
    await expect(page.getByTestId('header-guardian')).toHaveCount(0);
    await expect(page.getByTestId('guardian-block')).toHaveCount(0);
    expect(app.writes, 'read only').toEqual([]);
    expect(app.pageErrors).toEqual([]);
    record({ kind: 'header', project: pj, lineText, l2Text });
  });

  test('Family "Parent or guardian" block + consent list + Draft tag; consent sheet opens and Cancel writes nothing', async ({ page, app }, info) => {
    const pj = info.project.name;
    await openSummary(page, CHILD.uuid);
    const block = page.getByTestId('guardian-block');
    await expect(block).toBeAttached({ timeout: 30_000 });
    await block.scrollIntoViewIfNeeded();
    await expect(block).toContainText('Parent or guardian');
    await expect(block).toContainText(CHILD.guardian);
    await expect(block).toContainText(`${CHILD.role} · ${CHILD.phone}`);
    await expect(block.getByRole('link', { name: `Call ${CHILD.guardian} (${CHILD.role}) on ${CHILD.phone}` })).toHaveAttribute('href', 'tel:5550197');
    await expect(block.getByRole('button', { name: 'Change phone' })).toBeVisible();
    await expect(block.getByRole('button', { name: `Unlink ${CHILD.guardian}` })).toBeVisible();
    await expect(block).toContainText('Consent from parent or guardian');
    await expect(block.getByText('Draft', { exact: true }).first(), 'Draft tag while guardian.status = draft').toBeVisible();
    // consent list: care given (seeded), the other three not recorded
    const care = block.getByRole('button', { name: 'Care and health record: Given. Record consent.' });
    await expect(care).toBeVisible();
    await expect(care).toContainText(`by ${CHILD.guardian}`);
    for (const s of ['Messages and reminders', 'Sharing with other providers', 'Research and AI (de-identified)']) {
      await expect(block.getByRole('button', { name: `${s}: Not recorded. Record consent.` })).toBeVisible();
    }
    // guardian is not repeated in the Family list below
    const famText = (await page.locator('#amrs-family').innerText()).replace(/\s+/g, ' ');
    const blockText = (await block.innerText()).replace(/\s+/g, ' ');
    note(`family-text-${pj}`, famText.slice(0, 400));
    expect(famText.replace(blockText, ''), 'guardian not repeated in the Family list below the block').not.toContain(CHILD.guardian);
    await looks(page, 'child-guardian-block', pj);
    await shot(page, `child-guardian-block-${pj}`);

    // consent sheet (read: current record; Cancel = no write)
    await care.click();
    const sheet = page.getByRole('dialog', { name: 'Consent: Care and health record' });
    await expect(sheet).toBeVisible();
    const cur = (await sheet.getByTestId('consent-current').innerText()).replace(/\s+/g, ' ');
    note(`consent-current-${pj}`, cur);
    expect(cur).toMatch(/^Now: Given on \d{1,2} \w{3} \d{4}/);
    expect(cur).toContain(`by ${CHILD.guardian}`);
    expect(cur).toContain('Checked in person');
    await expect(sheet.getByText('Draft', { exact: true })).toBeVisible();
    await expect(sheet.getByRole('button', { name: 'Save' })).toBeDisabled(); // no decision chosen yet
    await looks(page, 'consent-sheet', pj);
    await shot(page, `consent-sheet-${pj}`);
    await doubleText(page);
    const sw = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    const saveBox = await sheet.getByRole('button', { name: 'Save' }).boundingBox();
    note(`consent-sheet-200-${pj}`, { sw, saveBox });
    expect.soft(sw, 'consent sheet 200 %: no sideways').toBe(false);
    // the consent sheet is not a full sheet: its footer scrolls with the body. At 200 % Save must be reachable by scrolling.
    const saveBtn = sheet.getByRole('button', { name: 'Save' });
    await saveBtn.scrollIntoViewIfNeeded();
    const saveBox2 = await saveBtn.boundingBox();
    const vh = page.viewportSize()?.height ?? 844;
    note(`consent-sheet-200-scrolled-${pj}`, { docked: Boolean(saveBox && saveBox.y + saveBox.height <= vh + 1), saveBox2 });
    record({ kind: 'consent-200', project: pj, docked: Boolean(saveBox && saveBox.y + saveBox.height <= vh + 1), saveBox, saveBox2 });
    expect.soft(saveBox2 && saveBox2.y >= 0 && saveBox2.y + saveBox2.height <= vh + 1, 'consent sheet 200 %: Save reachable by scrolling').toBe(true);
    await shot(page, `consent-sheet-200-${pj}`);
    await sheet.getByRole('button', { name: 'Cancel' }).click();
    await expect(sheet).toBeHidden();

    // Lynn917: Father, no consent at all
    await openSummary(page, LYNN.uuid);
    const b2 = page.getByTestId('guardian-block');
    await expect(b2).toBeAttached({ timeout: 30_000 });
    await b2.scrollIntoViewIfNeeded();
    await expect(b2).toContainText(`${LYNN.role} · ${LYNN.phone}`);
    for (const s of ['Care and health record', 'Messages and reminders', 'Sharing with other providers', 'Research and AI (de-identified)']) {
      await expect(b2.getByRole('button', { name: `${s}: Not recorded. Record consent.` })).toBeVisible();
    }
    await shot(page, `lynn-guardian-block-${pj}`);
    expect(app.writes, 'read only').toEqual([]);
    expect(app.pageErrors).toEqual([]);
  });
});

// ======================================================================================================== writes
test.describe('ui-tester TASK-0048 guardian, write flows on a fresh synthetic child @uitester @t48', () => {
  test('link a NEW guardian (phone required) -> change phone -> record consent -> unlink with a reason; REST payloads', async ({ page, api, cleanup }, info) => {
    test.skip(info.project.name !== MAIN, 'live writes: 390x844 light only');
    test.setTimeout(240_000);
    const tag = String(Date.now()).slice(-6);
    // ---- the child (synthetic, voided after)
    const oid = (await (await api.post(`${REST}/idgen/identifiersource/${IDGEN_SOURCE}/identifier`, { data: {} })).json()).identifier;
    const family = `Kid${tag}`;
    const pr = await api.post(`${REST}/patient`, {
      data: {
        person: { names: [{ givenName: 'Ut48', familyName: family }], gender: 'M', birthdate: '2021-05-06' },
        identifiers: [{ identifier: oid, identifierType: OPENMRS_ID, location: LOCATION, preferred: true }],
      },
    });
    expect(pr.ok(), `patient ${pr.status()}`).toBeTruthy();
    const kid = { uuid: (await pr.json()).uuid as string, name: `Ut48 ${family}` };
    assertSynthetic(kid);
    const created: { person?: string; rel?: string; obs: Array<string> } = { obs: [] };
    cleanup.push(async () => {
      for (const o of created.obs) await api.delete(`${REST}/obs/${o}?reason=ui-tester+cleanup`).catch(() => undefined);
      if (created.rel) await api.delete(`${REST}/relationship/${created.rel}?reason=ui-tester+cleanup`).catch(() => undefined);
      if (created.person) await api.delete(`${REST}/person/${created.person}?reason=ui-tester+cleanup`).catch(() => undefined);
      await api.delete(`${REST}/patient/${kid.uuid}?reason=ui-tester+cleanup`);
    });
    note('kid', kid);

    const reqs = watch(page);
    await openSummary(page, kid.uuid);
    // header: no guardian yet -> link line
    const head = page.getByTestId('header-guardian');
    await expect(head).toBeVisible({ timeout: 30_000 });
    await expect(head.getByRole('button', { name: 'No parent or guardian linked. Go to Family to link one.' })).toBeVisible();
    await expect(head).toContainText('No parent or guardian linked.');
    const block = page.getByTestId('guardian-block');
    await block.scrollIntoViewIfNeeded();
    await expect(block).toContainText(`${kid.name} is under 18. No parent or guardian is linked yet`);
    // consent with no guardian: the sheet asks to link first, no Save
    await block.getByRole('button', { name: 'Care and health record: Not recorded. Record consent.' }).click();
    const cs0 = page.getByRole('dialog', { name: 'Consent: Care and health record' });
    await expect(cs0.getByText('Link the parent or guardian first. Consent is recorded as given by them.')).toBeVisible();
    await expect(cs0.getByRole('button', { name: 'Save' })).toHaveCount(0);
    await cs0.getByRole('button', { name: 'Cancel' }).click();
    expect(reqs, 'nothing written yet').toEqual([]);

    // ---- link: new person, phone required
    await block.getByRole('button', { name: 'Link guardian' }).click();
    const link = page.getByRole('dialog', { name: 'Link a parent or guardian' });
    await expect(link).toBeVisible();
    await link.getByRole('button', { name: 'Not in the record? Add name and phone' }).click();
    const add = page.getByRole('dialog', { name: 'Add a parent or guardian' });
    await expect(add).toBeVisible();
    await looks(page, 'link-add-sheet', info.project.name);
    const gGiven = 'Ut48';
    const gFamily = `Guardmom${tag}`;
    await add.getByLabel('First name').fill(gGiven);
    await add.getByLabel('Family name').fill(gFamily);
    await add.getByRole('radio', { name: 'Female' }).click();
    await add.getByRole('radio', { name: /^Guardian/ }).click();
    // Save without a phone: error, nothing sent
    await add.getByRole('button', { name: 'Save' }).click();
    await expect(add.getByText('Enter a phone number.')).toBeVisible();
    await page.waitForTimeout(800);
    expect(reqs, 'BUG check: Save without phone writes nothing').toEqual([]);
    await shot(page, 'w-link-phone-required');
    await add.getByLabel('Phone', { exact: true }).fill('555-0148');
    const n0 = reqs.length;
    await add.getByRole('button', { name: 'Save' }).dblclick();
    await expect(add).toBeHidden({ timeout: 20_000 });
    await page.waitForTimeout(1500);
    const linkW = reqs.slice(n0);
    note('link-writes', linkW);
    expect(shape(linkW), 'one POST /person then one POST /relationship (double tap)').toEqual(['POST /ws/rest/v1/person', 'POST /ws/rest/v1/relationship']);
    const personBody = linkW[0].body;
    expect(personBody.names[0]).toMatchObject({ givenName: gGiven, familyName: gFamily });
    expect(personBody.gender).toBe('F');
    expect(personBody.attributes, 'phone on the guardian person, config attribute type').toEqual([{ attributeType: G.phoneAttributeType, value: '555-0148' }]);
    const relBody = linkW[1].body;
    // find the guardian person created
    const rels = (await (await api.get(`${REST}/relationship?person=${kid.uuid}&v=custom:(uuid,startDate,endDate,relationshipType:(uuid),personA:(uuid,display,attributes:(uuid,attributeType:(uuid),value,voided)),personB:(uuid))`)).json()).results;
    expect(rels.length).toBe(1);
    created.rel = rels[0].uuid;
    created.person = rels[0].personA.uuid;
    expect(relBody, 'guardian on side A, child on side B, Guardian/Ward uuid from config, start today').toEqual({
      personA: created.person,
      relationshipType: TYPE.guardian.uuid,
      personB: kid.uuid,
      startDate: today(),
    });
    expect(rels[0].relationshipType.uuid).toBe(TYPE.guardian.uuid);
    expect(rels[0].personB.uuid).toBe(kid.uuid);
    // phone NOT copied to the child
    const kidAttrs = (await (await api.get(`${REST}/person/${kid.uuid}?v=custom:(attributes:(attributeType:(uuid),value))`)).json()).attributes;
    expect(kidAttrs.filter((a: any) => a.attributeType.uuid === G.phoneAttributeType), 'phone never copied to the child').toEqual([]);
    const gName = `${gGiven} ${gFamily}`;
    await expect(head.getByRole('link', { name: `Call ${gName} (Guardian) on 555-0148` })).toHaveAttribute('href', 'tel:5550148', { timeout: 15_000 });
    await expect(block).toContainText(`Guardian · 555-0148`);
    await shot(page, 'w-linked');

    // ---- change phone
    await block.getByRole('button', { name: 'Change phone' }).click();
    const ph = page.getByRole('dialog', { name: `Phone for ${gName}` });
    await expect(ph).toBeVisible();
    await expect(ph.getByRole('button', { name: 'Save' }), 'unchanged phone: Save off').toBeDisabled();
    await ph.getByLabel('Phone').fill('ab');
    await expect(ph.getByRole('button', { name: 'Save' }), 'no digits: Save off').toBeDisabled();
    await ph.getByLabel('Phone').fill('555-0149');
    const n1 = reqs.length;
    await ph.getByRole('button', { name: 'Save' }).dblclick();
    await expect(ph).toBeHidden({ timeout: 20_000 });
    await page.waitForTimeout(1200);
    const phW = reqs.slice(n1);
    note('phone-writes', phW);
    const attrUuid = rels[0].personA.attributes.find((a: any) => a.attributeType.uuid === G.phoneAttributeType && !a.voided).uuid;
    expect(phW.map((w) => `${w.method} ${w.url}`), 'one POST to the existing attribute (double tap)').toEqual([`POST /ws/rest/v1/person/${created.person}/attribute/${attrUuid}`]);
    expect(phW[0].body).toEqual({ value: '555-0149' });
    await expect(head.getByRole('link', { name: `Call ${gName} (Guardian) on 555-0149` })).toBeVisible({ timeout: 15_000 });

    // ---- record consent (messages: given; verification default in person)
    await block.getByRole('button', { name: 'Messages and reminders: Not recorded. Record consent.' }).click();
    const cs = page.getByRole('dialog', { name: 'Consent: Messages and reminders' });
    await expect(cs).toBeVisible();
    await expect(cs.getByRole('radio', { name: new RegExp(`^${gName}`) }), 'only guardian preselected').toHaveAttribute('aria-checked', 'true');
    await expect(cs.getByRole('radio', { name: 'Checked in person' })).toHaveAttribute('aria-checked', 'true');
    await expect(cs.getByRole('button', { name: 'Save' }), 'no decision: Save off').toBeDisabled();
    await cs.getByRole('radio', { name: 'Given' }).click();
    await cs.getByLabel('Note (optional)').fill('Synthetic ui-tester consent');
    await looks(page, 'consent-sheet-filled', info.project.name);
    const n2 = reqs.length;
    const tapAt = Date.now();
    await cs.getByRole('button', { name: 'Save' }).dblclick();
    await expect(cs).toBeHidden({ timeout: 20_000 });
    await page.waitForTimeout(1200);
    const cW = reqs.slice(n2);
    note('consent-writes', cW);
    expect(shape(cW), 'one POST /obs (double tap)').toEqual(['POST /ws/rest/v1/obs']);
    const ob = cW[0].body;
    expect(ob.encounter, 'consent group has NO encounter').toBeUndefined();
    expect(ob).toMatchObject({ person: kid.uuid, concept: C.groupConcept });
    expect(Date.parse(ob.obsDatetime)).toBeLessThanOrEqual(tapAt + 2000);
    const m = Object.fromEntries(ob.groupMembers.map((x: any) => [x.concept, x]));
    expect(Object.keys(m).sort()).toEqual([C.decisionConcept, C.scopeConcept, C.givenByConcept, C.verificationConcept, C.noteConcept].sort());
    for (const x of ob.groupMembers) {
      expect(x.person).toBe(kid.uuid);
      expect(x.encounter).toBeUndefined();
    }
    expect(m[C.decisionConcept].value).toBe(byId(C.decisions, 'given'));
    expect(m[C.scopeConcept].value).toBe(byId(C.scopes, 'messages'));
    expect(m[C.givenByConcept].value).toBe(created.person);
    expect(m[C.verificationConcept].value).toBe(byId(C.verificationMethods, 'in-person'));
    expect(m[C.noteConcept].value).toBe('Synthetic ui-tester consent');
    const stored = (await (await api.get(`${REST}/obs?patient=${kid.uuid}&concept=${C.groupConcept}&v=custom:(uuid,encounter,groupMembers:(uuid))`)).json()).results;
    created.obs = stored.map((o: any) => o.uuid);
    expect(stored.length).toBe(1);
    expect(stored[0].encounter).toBeNull();
    await expect(block.getByRole('button', { name: 'Messages and reminders: Given. Record consent.' })).toBeVisible({ timeout: 15_000 });
    await expect(block.getByRole('button', { name: 'Messages and reminders: Given. Record consent.' })).toContainText(`by ${gName}`);
    await shot(page, 'w-consent-saved');

    // ---- unlink with a reason (ended: POST endDate, history kept)
    await block.getByRole('button', { name: `Unlink ${gName}` }).click();
    const un = page.getByRole('dialog', { name: `Unlink ${gName}?` });
    await expect(un).toBeVisible();
    await expect(un.getByRole('button', { name: 'Unlink' }), 'no reason: Unlink off').toBeDisabled();
    await expect(un.getByText('Choose why to unlink.')).toBeVisible();
    await looks(page, 'unlink-sheet', info.project.name);
    await un.getByRole('radio', { name: /^No longer their parent or guardian/ }).click();
    const n3 = reqs.length;
    await un.getByRole('button', { name: 'Unlink' }).dblclick();
    await expect(un).toBeHidden({ timeout: 20_000 });
    await page.waitForTimeout(1200);
    const uW = reqs.slice(n3);
    note('unlink-writes', uW);
    expect(uW.map((w) => `${w.method} ${w.url}`), 'one POST endDate (double tap)').toEqual([`POST /ws/rest/v1/relationship/${created.rel}`]);
    expect(uW[0].body).toEqual({ endDate: today() });
    const after = (await (await api.get(`${REST}/relationship/${created.rel}?v=custom:(endDate,voided)`)).json());
    expect(after.voided).toBe(false);
    expect(after.endDate).toMatch(new RegExp(`^${today()}`));
    // the line and block go back to "no guardian"; consent record stays (with the given-by name or the removed note)
    await expect(head.getByRole('button', { name: 'No parent or guardian linked. Go to Family to link one.' })).toBeVisible({ timeout: 15_000 });
    await expect(block).toContainText('No parent or guardian is linked yet');
    const msgRow = block.getByRole('button', { name: 'Messages and reminders: Given. Record consent.' });
    await expect(msgRow).toBeVisible();
    note('consent-row-after-unlink', (await msgRow.innerText()).replace(/\s+/g, ' '));
    await shot(page, 'w-unlinked');
    expect(reqs.length, 'total writes: person, relationship, phone, obs, unlink').toBe(5);
    record({ kind: 'writes', kid: kid.name, writes: reqs.map((r) => `${r.method} ${r.url}`) });
  });
});
