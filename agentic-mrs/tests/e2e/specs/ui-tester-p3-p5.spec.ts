/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * Independent ui-tester review of TASK-0026 P3 (programs), P4 (lab worklist), P5 (allergies / problems / medicines)
 * and vitals history. Complements the author's 15/16/17/19 specs with what they do not cover:
 * - form validation (required, bad input, out-of-range, dates before/after), with NO write on a refused tap,
 * - double-tap on every confirm button = exactly one write (dblclick = two separate taps),
 * - loading / empty / error (+ retry) / offline states (network mocked; nothing written),
 * - ranges and units come from the server, not code: the server responses are swapped for synthetic values and the
 *   screen must show those values,
 * - persona buttons 1/0 (knowledgebase/ui/buttons.json via config `buttons`): hidden when 0, shown when 1,
 * - axe (serious/critical) on every new screen and sheet.
 * Writes run on 360x800 light + dark and 390x844 light (skipped on 390 dark). Synthea patients only; every record
 * created is voided (cleanup). No AI calls.
 */
import { App, AxeBuilder, LOCATION, REST, expect, requirePersonas, signIn, test, type APIRequestContext, type Page } from '../fixtures';
import { assertSynthetic, patientsWithActiveVisit } from '../data';

const ORDER_ENCOUNTER_TYPE = '39da3525-afe4-45ff-8977-c53b7b359158';
const CLINICIAN_ROLE = '240b26f9-dd88-4172-823d-4a8bfeb7841f';
const OUTPATIENT = '6f0c9a92-6f24-11e3-af88-005056821db0';
const WBC = '678AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const GLUCOSE = '887AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const OTHER = '5622AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const MILD = '1498AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const NEW_BUTTONS = [
  'program.enrol',
  'program.complete',
  'program.changeState',
  'lab.start',
  'lab.decline',
  'lab.enterResults',
  'allergy.edit',
  'allergy.delete',
  'condition.edit',
  'condition.delete',
];

/** Findings for the report (stdout; grep UT-NOTE). */
const note = (kind: string, what: string) => console.log(`UT-NOTE ${kind} ${what}`);
const ids = (w: Array<{ method: string; url: string }>) => w.map((x) => `${x.method} ${x.url.replace(/[0-9a-f-]{36}/g, ':id').replace(/\?.*$/, '')}`);
const WRITE_PROJECTS = new Set(['phone-360x800-light', 'phone-360x800-dark', 'phone-390x844-light']);
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const daysFromToday = (n: number) => iso(new Date(Date.now() + n * 86400000));

/** axe: zero serious/critical (WCAG 2.2 AA tags). Returns the violations for the message. */
async function axe(page: Page, what: string) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  const bad = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(
    bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`),
    `axe serious/critical on ${what}`,
  ).toEqual([]);
}

/** A Synthea patient with an active visit today, distinct per project so parallel-in-time runs don't collide. */
async function patientFor(api: APIRequestContext, project: string) {
  const all = await patientsWithActiveVisit(api);
  const i = ['phone-360x800-light', 'phone-360x800-dark', 'phone-390x844-light', 'phone-390x844-dark'].indexOf(project);
  const p = all[(2 + i) % Math.max(all.length, 1)];
  if (p) {
    assertSynthetic(p);
  }
  return p;
}

async function placeLabOrders(api: APIRequestContext, p: { uuid: string; visitUuid: string }, concepts: Array<string>) {
  const session = await (await api.get(`${REST}/session?v=custom:(user:(uuid))`)).json();
  const provider = (await (await api.get(`${REST}/provider?user=${session.user.uuid}&v=custom:(uuid)`)).json()).results[0].uuid;
  const enc = await api.post(`${REST}/encounter`, {
    data: {
      patient: p.uuid,
      encounterType: ORDER_ENCOUNTER_TYPE,
      location: LOCATION,
      visit: p.visitUuid,
      encounterProviders: [{ provider, encounterRole: CLINICIAN_ROLE }],
      orders: concepts.map((concept) => ({ type: 'testorder', patient: p.uuid, concept, careSetting: OUTPATIENT, orderer: provider, urgency: 'ROUTINE' })),
    },
  });
  expect(enc.ok(), `order encounter ${enc.status()}`).toBeTruthy();
  const e = await enc.json();
  const placed = (await (await api.get(`${REST}/encounter/${e.uuid}?v=custom:(orders:(uuid,concept:(uuid)))`)).json()).orders as Array<{ uuid: string; concept: { uuid: string } }>;
  return { encounter: e.uuid as string, order: (c: string) => placed.find((o) => o.concept.uuid === c)!.uuid };
}

/** Serves the agenticmrs frontend config with an extra persona for `role` that shows/hides the new buttons. */
async function personaButtons(page: Page, role: string, value: 0 | 1) {
  await page.route('**/agenticmrs-config.json*', async (route) => {
    const res = await route.fetch();
    const cfg = await res.json();
    const mod = cfg['@agenticmrs/esm-agenticmrs-ui'];
    mod.buttons.personas = [
      ...(mod.buttons.personas ?? []),
      { id: 'ui-tester', label: 'ui-tester synthetic persona', roles: [role], show: Object.fromEntries(NEW_BUTTONS.map((b) => [b, value])) },
    ];
    await route.fulfill({ response: res, json: cfg });
  });
}

// ============================================================ P4 laboratory ============================================================

test.describe('ui-tester lab worklist @uitester @lab', () => {
  test('validation, double-tap = one write, decline needs a reason; axe on list + sheets', async ({ app, page, api, cleanup }, info) => {
    test.skip(!WRITE_PROJECTS.has(info.project.name), 'writes: 360 light/dark + 390 light');
    const p = await patientFor(api, info.project.name);
    test.skip(!p, 'no seeded visit today');
    const o = await placeLabOrders(api, p, [WBC, GLUCOSE]);
    cleanup.push(() => api.delete(`${REST}/encounter/${o.encounter}`));

    await app.goto('/lab');
    await expect(page.getByRole('heading', { level: 1, name: 'Laboratory' })).toBeVisible();
    const chip = (name: string) => page.getByRole('group', { name: 'Lab request status' }).getByRole('button', { name: new RegExp(`^${name}`) });
    const row = (test: string) => page.getByRole('button', { name: `Open ${test} for ${p.name}` });
    await expect(row('White blood cells')).toHaveCount(1);
    await axe(page, 'lab worklist');

    // Start: double tap = one write
    await app.tap(row('White blood cells'));
    let sheet = page.getByRole('dialog', { name: 'White blood cells' });
    await axe(page, 'lab request sheet');
    await sheet.getByRole('button', { name: 'Start test' }).dblclick();
    await expect(page.getByText('Test started. It is under In progress.')).toBeVisible();
    await page.waitForTimeout(800);
    expect(ids(app.writes), 'double tap on Start test').toEqual(['POST /ws/rest/v1/order/:id/fulfillerdetails/']);
    await expect(page.getByRole('dialog', { name: 'White blood cells' })).toHaveCount(0);

    // Results: empty, not a number, beyond the server's absolute limit -> refused, nothing written
    await app.tap(chip('In progress'));
    await app.tap(row('White blood cells'));
    await app.tap(page.getByRole('dialog', { name: 'White blood cells' }).getByRole('button', { name: 'Enter results' }));
    sheet = page.getByRole('dialog', { name: 'Results: White blood cells' });
    const field = sheet.getByLabel('White blood cells', { exact: true });
    const save = sheet.getByRole('button', { name: 'Save results' });
    const w0 = app.writes.length;
    await app.tap(save);
    await expect(sheet.getByText('Enter at least one result.')).toBeVisible();
    await field.fill('7,2');
    await app.tap(save);
    await expect(sheet.getByText('Enter a number, like 7.2.')).toBeVisible();
    await field.fill('abc');
    await expect(sheet.getByText('Enter a number, like 7.2.')).toBeVisible();
    await field.fill('600'); // knowledgebase absolute high for WBC is 500
    await app.tap(save);
    await expect(sheet.getByText(/^Check the value\. The system accepts 0–500/)).toBeVisible();
    await axe(page, 'results sheet with errors');
    expect(app.writes.length, 'refused saves write nothing').toBe(w0);

    // Valid value, double tap = the two calls of ONE save (results, then status)
    await field.fill('6.1');
    await save.dblclick();
    await expect(page.getByText('Results saved.', { exact: true })).toBeVisible();
    await page.waitForTimeout(800);
    expect(ids(app.writes.slice(w0)), 'double tap on Save results').toEqual(['POST /ws/rest/v1/encounter/:id', 'POST /ws/rest/v1/order/:id/fulfillerdetails/']);
    const obs = (await (await api.get(`${REST}/obs?patient=${p.uuid}&concept=${WBC}&limit=10&v=custom:(value,order:(uuid))`)).json()).results.filter(
      (x: { order?: { uuid: string } }) => x.order?.uuid === o.order(WBC),
    );
    expect(obs.map((x: { value: number }) => x.value), 'one result stored').toEqual([6.1]);

    // Decline: reason required (empty and spaces refused), double tap = one write
    await app.tap(chip('To do'));
    await app.tap(row('Serum glucose'));
    sheet = page.getByRole('dialog', { name: 'Serum glucose' });
    await app.tap(sheet.getByRole('button', { name: 'Decline' }));
    const w1 = app.writes.length;
    const confirm = sheet.getByRole('button', { name: 'Decline request' });
    await app.tap(confirm);
    await expect(sheet.getByText(/^Enter the reason/)).toBeVisible();
    await sheet.getByLabel('Why is it declined?').fill('   ');
    await app.tap(confirm);
    await expect(sheet.getByText(/^Enter the reason/)).toBeVisible();
    expect(app.writes.length, 'no write without a reason').toBe(w1);
    await sheet.getByLabel('Why is it declined?').fill('Synthetic ui-tester: sample not received');
    await confirm.dblclick();
    await expect(page.getByText('Request declined.', { exact: true })).toBeVisible();
    await page.waitForTimeout(800);
    expect(app.writes.length - w1, 'double tap on Decline request').toBe(1);
    expect(app.pageErrors).toEqual([]);
  });

  test('ranges and units are the server\'s, not code (server values swapped, screen follows)', async ({ app, page, api, cleanup }, info) => {
    test.skip(!WRITE_PROJECTS.has(info.project.name), 'places an order: 360 light/dark + 390 light');
    const p = await patientFor(api, info.project.name);
    test.skip(!p, 'no seeded visit today');
    const o = await placeLabOrders(api, p, [WBC]);
    cleanup.push(() => api.delete(`${REST}/encounter/${o.encounter}`));
    expect((await api.post(`${REST}/order/${o.order(WBC)}/fulfillerdetails/`, { data: { fulfillerStatus: 'IN_PROGRESS' } })).ok()).toBeTruthy();

    await page.route('**/ws/rest/v1/conceptreferencerange?*', (r) =>
      r.fulfill({ json: { results: [{ concept: WBC, lowNormal: 1.5, hiNormal: 2.5, lowAbsolute: 1, hiAbsolute: 3, units: 'zz-range' }] } }),
    );
    await page.route(`**/ws/rest/v1/concept/${WBC}?*`, async (r) => {
      const res = await r.fetch();
      const json = await res.json();
      await r.fulfill({ response: res, json: { ...json, units: 'zz-units' } });
    });
    await app.goto('/lab');
    await app.tap(page.getByRole('group', { name: 'Lab request status' }).getByRole('button', { name: /^In progress/ }));
    await app.tap(page.getByRole('button', { name: `Open White blood cells for ${p.name}` }));
    await app.tap(page.getByRole('dialog', { name: 'White blood cells' }).getByRole('button', { name: 'Enter results' }));
    const sheet = page.getByRole('dialog', { name: 'Results: White blood cells' });
    await expect(sheet.getByText('Normal 1.5–2.5 zz-units')).toBeVisible();
    await sheet.getByLabel('White blood cells', { exact: true }).fill('4');
    await app.tap(sheet.getByRole('button', { name: 'Save results' }));
    await expect(sheet.getByText('Check the value. The system accepts 1–3 zz-units.')).toBeVisible();
    expect(app.writes, 'nothing written').toHaveLength(0);
  });

  test('states: loading, empty, error + retry, offline (mocked network, nothing written)', async ({ app, page, context }) => {
    // error, then retry against the real server
    let fail = true;
    await page.route('**/ws/rest/v1/order?*', (r) => (fail ? r.fulfill({ status: 500, json: { error: { message: 'synthetic failure' } } }) : r.fallback()));
    await app.goto('/lab');
    await expect(page.getByText("Lab requests didn't load. Try again.")).toBeVisible();
    await axe(page, 'lab error state');
    fail = false;
    await app.tap(page.getByRole('button', { name: /Try again|Retry/ }).first());
    await expect(page.getByText("Lab requests didn't load. Try again.")).toHaveCount(0);
    await expect(page.getByRole('group', { name: 'Lab request status' })).toBeVisible();

    // empty
    await page.unroute('**/ws/rest/v1/order?*');
    await page.route('**/ws/rest/v1/order?*', (r) => r.fulfill({ json: { results: [], totalCount: 0 } }));
    await app.goto('/lab');
    await expect(page.getByText(/^No test requests waiting from the last \d+ days\.$/)).toBeVisible();
    await app.tap(page.getByRole('group', { name: 'Lab request status' }).getByRole('button', { name: /^Declined/ }));
    await expect(page.getByText('No declined requests.')).toBeVisible();
    await axe(page, 'lab empty state');

    // offline: a (mocked) request cannot be started; the sheet says why
    await page.unroute('**/ws/rest/v1/order?*');
    await page.route('**/ws/rest/v1/order?*', (r) =>
      r.fulfill({
        json: {
          results: [
            {
              uuid: '00000000-0000-4000-8000-0000000000aa',
              orderNumber: 'ORD-UT-1',
              dateActivated: new Date().toISOString(),
              fulfillerStatus: null,
              urgency: 'STAT',
              action: 'NEW',
              voided: false,
              patient: { uuid: '00000000-0000-4000-8000-0000000000bb', display: '100UT - Synthea111 Tester222' },
              concept: { uuid: WBC, display: 'White blood cells' },
              encounter: { uuid: '00000000-0000-4000-8000-0000000000cc' },
              orderer: { display: 'UT - Test Clinician' },
            },
          ],
          totalCount: 1,
        },
      }),
    );
    await app.goto('/lab');
    await app.tap(page.getByRole('button', { name: 'Open White blood cells for Synthea111 Tester222' }));
    const sheet = page.getByRole('dialog', { name: 'White blood cells' });
    await expect(sheet.getByText('STAT', { exact: true })).toBeVisible();
    await context.setOffline(true);
    await expect(sheet.getByText('Offline. Connect to update lab requests.')).toBeVisible();
    await expect(sheet.getByRole('button', { name: 'Start test' })).toBeDisabled();
    await context.setOffline(false);
    await expect(sheet.getByRole('button', { name: 'Start test' })).toBeEnabled();
    expect(app.writes).toHaveLength(0);
  });

  test('status call fails after results saved → Mark done retries the status only; 403 → access message', async ({ app, page, api, cleanup }, info) => {
    test.skip(!WRITE_PROJECTS.has(info.project.name), 'writes: 360 light/dark + 390 light');
    const p = await patientFor(api, info.project.name);
    test.skip(!p, 'no seeded visit today');
    const o = await placeLabOrders(api, p, [WBC, GLUCOSE]);
    cleanup.push(() => api.delete(`${REST}/encounter/${o.encounter}`));
    expect((await api.post(`${REST}/order/${o.order(WBC)}/fulfillerdetails/`, { data: { fulfillerStatus: 'IN_PROGRESS' } })).ok()).toBeTruthy();
    let failStatus = true;
    await page.route('**/fulfillerdetails/', (r) => (failStatus ? r.fulfill({ status: 500, json: { error: { message: 'synthetic status failure' } } }) : r.fallback()));
    await app.goto('/lab');
    await app.tap(page.getByRole('group', { name: 'Lab request status' }).getByRole('button', { name: /^In progress/ }));
    await app.tap(page.getByRole('button', { name: `Open White blood cells for ${p.name}` }));
    await app.tap(page.getByRole('dialog', { name: 'White blood cells' }).getByRole('button', { name: 'Enter results' }));
    const sheet = page.getByRole('dialog', { name: 'Results: White blood cells' });
    await sheet.getByLabel('White blood cells', { exact: true }).fill('8.4');
    await app.tap(sheet.getByRole('button', { name: 'Save results' }));
    await expect(sheet.getByText('Results saved. The request is not marked done yet. Tap Mark done.')).toBeVisible();
    await expect(sheet.getByLabel('White blood cells', { exact: true })).toBeDisabled();
    await axe(page, 'results saved, status pending');
    failStatus = false;
    await app.tap(sheet.getByRole('button', { name: 'Mark done' }));
    await expect(page.getByText('Marked done.', { exact: true })).toBeVisible();
    expect(ids(app.writes)).toEqual(['POST /ws/rest/v1/encounter/:id', 'POST /ws/rest/v1/order/:id/fulfillerdetails/', 'POST /ws/rest/v1/order/:id/fulfillerdetails/']);
    const obs = (await (await api.get(`${REST}/encounter/${o.encounter}?v=custom:(obs:(concept:(uuid),value))`)).json()).obs.filter((x: { concept: { uuid: string } }) => x.concept.uuid === WBC);
    expect(obs, 'results stored once').toHaveLength(1);
    expect((await (await api.get(`${REST}/order/${o.order(WBC)}?v=custom:(fulfillerStatus)`)).json()).fulfillerStatus).toBe('COMPLETED');

    // 403 on start → the access message, sheet stays, nothing else
    await page.route('**/fulfillerdetails/', (r) => r.fulfill({ status: 403, json: { error: { message: 'Privileges required: Edit Orders' } } }));
    await app.tap(page.getByRole('group', { name: 'Lab request status' }).getByRole('button', { name: /^To do/ }));
    await app.tap(page.getByRole('button', { name: `Open Serum glucose for ${p.name}` }));
    const req = page.getByRole('dialog', { name: 'Serum glucose' });
    await app.tap(req.getByRole('button', { name: 'Start test' }));
    await expect(req.getByText("You don't have access to update lab requests. Ask your clinic admin if you need it.")).toBeVisible();
    await expect(req.getByRole('button', { name: 'Start test' })).toBeEnabled();
  });

  test('panel (CBC, obs group) and coded (Malarial smear) results entry', async ({ app, page, api, cleanup }, info) => {
    test.skip(!WRITE_PROJECTS.has(info.project.name), 'writes: 360 light/dark + 390 light');
    const p = await patientFor(api, info.project.name);
    test.skip(!p, 'no seeded visit today');
    const CBC = '1019AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
    const SMEAR = '32AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
    const o = await placeLabOrders(api, p, [CBC, SMEAR]);
    cleanup.push(() => api.delete(`${REST}/encounter/${o.encounter}`));
    for (const c of [CBC, SMEAR]) {
      expect((await api.post(`${REST}/order/${o.order(c)}/fulfillerdetails/`, { data: { fulfillerStatus: 'IN_PROGRESS' } })).ok()).toBeTruthy();
    }
    await app.goto('/lab');
    const inProg = page.getByRole('group', { name: 'Lab request status' }).getByRole('button', { name: /^In progress/ });
    await app.tap(inProg);
    await app.tap(page.getByRole('button', { name: `Open Complete blood count for ${p.name}` }));
    await app.tap(page.getByRole('dialog', { name: 'Complete blood count' }).getByRole('button', { name: 'Enter results' }));
    let sheet = page.getByRole('dialog', { name: 'Results: Complete blood count' });
    await expect(sheet.getByLabel('White blood cells', { exact: true })).toBeVisible();
    await expect(sheet.getByText(/^Normal 4–11/)).toBeVisible();
    await axe(page, 'panel results sheet');
    await sheet.getByLabel('White blood cells', { exact: true }).fill('5.5');
    await sheet.getByLabel('Haemoglobin', { exact: true }).fill('13.2');
    await app.tap(sheet.getByRole('button', { name: 'Save results' }));
    await expect(page.getByText('Results saved.', { exact: true })).toBeVisible();
    const grp = (await (await api.get(`${REST}/encounter/${o.encounter}?v=custom:(obs:(uuid,concept:(uuid),order:(uuid),groupMembers:(concept:(display),value,order:(uuid))))`)).json()).obs.filter(
      (x: { concept: { uuid: string } }) => x.concept.uuid === CBC,
    );
    expect(grp, 'one CBC group').toHaveLength(1);
    expect(grp[0].order?.uuid).toBe(o.order(CBC));
    expect(grp[0].groupMembers.map((m: { concept: { display: string }; value: number }) => `${m.concept.display}=${m.value}`).sort()).toEqual(['Haemoglobin=13.2', 'White blood cells=5.5']);

    await app.tap(inProg);
    await app.tap(page.getByRole('button', { name: `Open Malarial smear for ${p.name}` }));
    await app.tap(page.getByRole('dialog', { name: 'Malarial smear' }).getByRole('button', { name: 'Enter results' }));
    sheet = page.getByRole('dialog', { name: 'Results: Malarial smear' });
    await app.tap(sheet.getByRole('radio', { name: 'Negative' }));
    await axe(page, 'coded results sheet');
    await app.tap(sheet.getByRole('button', { name: 'Save results' }));
    await expect(page.getByRole('dialog', { name: 'Results: Malarial smear' })).toHaveCount(0);
    await expect.poll(() => app.writes.length).toBe(4);
    const sm = (await (await api.get(`${REST}/encounter/${o.encounter}?v=custom:(obs:(concept:(uuid),value:(display),order:(uuid)))`)).json()).obs.filter(
      (x: { concept: { uuid: string } }) => x.concept.uuid === SMEAR,
    );
    note('smear-obs', JSON.stringify(sm));
    expect(sm.map((x: { value: { display: string } }) => x.value.display)).toEqual(['Negative']);
    expect(ids(app.writes)).toEqual([
      'POST /ws/rest/v1/encounter/:id',
      'POST /ws/rest/v1/order/:id/fulfillerdetails/',
      'POST /ws/rest/v1/encounter/:id',
      'POST /ws/rest/v1/order/:id/fulfillerdetails/',
    ]);
  });
});

// ============================================================ P3 programs ============================================================

test.describe('ui-tester programs @uitester @programs', () => {
  test('enrol (no first status) → change status → complete: validation, double-tap = one write each; axe', async ({ app, page, api, cleanup }, info) => {
    test.skip(!WRITE_PROJECTS.has(info.project.name), 'writes: 360 light/dark + 390 light');
    const p = await patientFor(api, info.project.name);
    test.skip(!p, 'no seeded visit today');
    const enrolled = async () =>
      (await (await api.get(`${REST}/programenrollment?patient=${p.uuid}&v=custom:(uuid,dateEnrolled,dateCompleted,program:(uuid,display),states:(startDate,endDate,voided,state:(concept:(display))))`)).json())
        .results as Array<{ uuid: string; dateCompleted: string | null; program: { uuid: string; display: string }; states: Array<{ endDate: string | null; voided: boolean; state: { concept: { display: string } } }> }>;
    const before = new Set((await enrolled()).map((e) => e.uuid));
    cleanup.push(async () => {
      for (const e of await enrolled()) {
        if (!before.has(e.uuid)) {
          await api.delete(`${REST}/programenrollment/${e.uuid}`);
        }
      }
    });

    await app.goto(`/patient/${p.uuid}/programs`);
    await expect(page.getByRole('heading', { level: 1, name: 'Programs' })).toBeVisible();
    await axe(page, 'programs screen');
    await app.tap(page.getByRole('button', { name: 'Enrol in a program' }).first());
    const sheet = page.getByRole('dialog', { name: 'Enrol in a program' });
    await expect(sheet.getByRole('radiogroup', { name: 'Program' })).toBeVisible();
    await axe(page, 'enrol sheet');
    const enrol = sheet.getByRole('button', { name: 'Enrol', exact: true });
    await app.tap(enrol);
    await expect(sheet.getByText('Choose a program.')).toBeVisible();
    // a program with an active workflow (the status steps below need one); since TASK-0031 the first radio can be
    // "Episode of care" / care plans, which have no workflow
    const progs = ((await (await api.get(`${REST}/program?v=custom:(display,retired,allWorkflows:(retired))`)).json()).results ?? []) as Array<{ display: string; retired: boolean; allWorkflows: Array<{ retired: boolean }> }>;
    const withWf = progs.filter((x) => !x.retired && x.allWorkflows.some((w) => !w.retired)).map((x) => x.display);
    test.skip(withWf.length === 0, 'no program with a workflow');
    const choice = sheet.getByRole('radiogroup', { name: 'Program' }).getByRole('radio', { name: new RegExp(`^${withWf[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`) }).first();
    const program = (await choice.innerText()).trim();
    await app.tap(choice);
    await sheet.getByLabel('Date enrolled').fill(daysFromToday(1));
    await app.tap(enrol);
    await expect(sheet.getByText("The date can't be in the future.")).toBeVisible();
    await sheet.getByLabel('Date enrolled').fill('');
    await app.tap(enrol);
    await expect(sheet.getByText('Enter the date.')).toBeVisible();
    expect(app.writes, 'refused enrol taps write nothing').toHaveLength(0);
    const start = daysFromToday(-3);
    await sheet.getByLabel('Date enrolled').fill(start);
    await enrol.dblclick();
    await expect(page.getByText('Enrolled.', { exact: true })).toBeVisible();
    await page.waitForTimeout(800);
    expect(ids(app.writes), 'double tap on Enrol').toEqual(['POST /ws/rest/v1/programenrollment']);
    const rec = (await enrolled()).find((e) => !before.has(e.uuid))!;
    expect(rec.program.display).toBe(program);

    // change status: no state yet → only initial states offered; date before enrolment refused
    await app.tap(page.getByRole('button', { name: `Change status, ${program}` }));
    const cs = page.getByRole('dialog', { name: 'Change status' });
    await axe(page, 'change status sheet');
    const csBtn = cs.getByRole('button', { name: 'Change status' });
    await app.tap(csBtn);
    await expect(cs.getByText('Choose the new status.')).toBeVisible();
    const st = cs.getByRole('radiogroup', { name: 'New status' }).getByRole('radio').first();
    const stateName = (await st.locator('span span').first().innerText()).trim();
    await app.tap(st);
    await cs.getByLabel('From').fill(daysFromToday(-10));
    await app.tap(csBtn);
    await expect(cs.getByText(/^The date can't be before /)).toBeVisible();
    expect(app.writes).toHaveLength(1);
    await cs.getByLabel('From').fill(daysFromToday(-1));
    await csBtn.dblclick();
    await expect(page.getByText('Status changed.', { exact: true })).toBeVisible();
    await page.waitForTimeout(800);
    expect(ids(app.writes.slice(1)), 'double tap on Change status').toEqual(['POST /ws/rest/v1/programenrollment/:id']);
    const afterState = (await enrolled()).find((e) => e.uuid === rec.uuid)!;
    expect(afterState.states.filter((s) => !s.voided && !s.endDate).map((s) => s.state.concept.display)).toEqual([stateName]);

    // complete: date before enrolment refused; double tap = one write
    await app.tap(page.getByRole('button', { name: `Complete, ${program}` }));
    const done = page.getByRole('dialog', { name: `Complete ${program}?` });
    await done.getByLabel('Date completed').fill(daysFromToday(-5));
    await app.tap(done.getByRole('button', { name: 'Complete program' }));
    await expect(done.getByText(/^The date can't be before /)).toBeVisible();
    expect(app.writes).toHaveLength(2);
    await done.getByLabel('Date completed').fill(iso(new Date()));
    await done.getByRole('button', { name: 'Complete program' }).dblclick();
    await expect(page.getByText('Program completed.', { exact: true })).toBeVisible();
    await page.waitForTimeout(800);
    expect(app.writes, 'double tap on Complete program').toHaveLength(3);
    const fin = (await enrolled()).find((e) => e.uuid === rec.uuid)!;
    expect(fin.dateCompleted).toBeTruthy();
    await expect(page.getByRole('heading', { name: /Past programs/ })).toBeVisible();
    await axe(page, 'programs with past');
    expect(app.pageErrors).toEqual([]);
  });

  test('states: empty, error + retry, offline (mocked, nothing written)', async ({ app, page, api, context }, info) => {
    const p = await patientFor(api, info.project.name);
    test.skip(!p, 'no seeded visit today');
    let mode: 'fail' | 'empty' = 'fail';
    await page.route('**/ws/rest/v1/programenrollment?*', (r) =>
      mode === 'fail' ? r.fulfill({ status: 500, json: { error: { message: 'synthetic' } } }) : r.fulfill({ json: { results: [] } }),
    );
    await app.goto(`/patient/${p.uuid}/programs`);
    await expect(page.getByText("Programs didn't load. Try again.")).toBeVisible();
    await axe(page, 'programs error');
    mode = 'empty';
    await app.tap(page.getByRole('button', { name: /Try again|Retry/ }).first());
    await expect(page.getByText('Not enrolled in any program.')).toBeVisible();
    await axe(page, 'programs empty');
    await app.tap(page.getByRole('button', { name: 'Enrol in a program' }));
    const sheet = page.getByRole('dialog', { name: 'Enrol in a program' });
    await context.setOffline(true);
    await expect(sheet.getByText('Offline. Connect to change programs.')).toBeVisible();
    await expect(sheet.getByRole('button', { name: 'Enrol', exact: true })).toBeDisabled();
    await context.setOffline(false);
    expect(app.writes).toHaveLength(0);
  });
});

// ============================================================ P5 allergies / problems / medicines ============================================================

test.describe('ui-tester allergies, problems, medicines @uitester @p5', () => {
  test('allergy: edit is prefilled, cancel writes nothing, double-tap delete = one write', async ({ app, page, api, cleanup }, info) => {
    test.skip(!WRITE_PROJECTS.has(info.project.name), 'writes: 360 light/dark + 390 light');
    const p = await patientFor(api, info.project.name);
    test.skip(!p, 'no seeded visit today');
    const name = `Zzuitest allergen ${Date.now().toString(36)}`;
    const r = await api.post(`${REST}/patient/${p.uuid}/allergy`, {
      data: { allergen: { allergenType: 'FOOD', codedAllergen: { uuid: OTHER }, nonCodedAllergen: name }, severity: { uuid: MILD }, reactions: [], comment: 'synthetic ui-tester' },
    });
    expect(r.ok()).toBeTruthy();
    const a = await r.json();
    cleanup.push(() => api.delete(`${REST}/patient/${p.uuid}/allergy/${a.uuid}`));

    await app.goto(`/patient/${p.uuid}/allergies`);
    await expect(page.getByRole('heading', { level: 1, name: 'Allergies' })).toBeVisible();
    await axe(page, 'allergies screen');
    await app.tap(page.getByRole('button', { name: `Open ${name}, Mild` }));
    await axe(page, 'allergy detail sheet');
    await app.tap(page.getByRole('dialog', { name }).getByRole('button', { name: 'Edit' }));
    const sheet = page.getByRole('dialog', { name: 'Edit allergy' });
    await expect(sheet.getByText(name)).toBeVisible();
    await expect(sheet.getByRole('radio', { name: 'Mild' })).toHaveAttribute('aria-checked', 'true');
    await axe(page, 'edit allergy sheet');
    await app.tap(sheet.getByRole('button', { name: 'Cancel' }));
    expect(app.writes, 'cancel writes nothing').toHaveLength(0);

    await app.tap(page.getByRole('button', { name: `Open ${name}, Mild` }));
    const detail = page.getByRole('dialog', { name });
    await app.tap(detail.getByRole('button', { name: 'Delete' }));
    await expect(detail.getByText(/recorded in error/)).toBeVisible();
    expect(app.writes, 'Delete only asks').toHaveLength(0);
    await detail.getByRole('button', { name: 'Delete allergy' }).dblclick();
    await expect(page.getByText('Allergy deleted.', { exact: true })).toBeVisible();
    await page.waitForTimeout(800);
    expect(ids(app.writes), 'double tap on Delete allergy').toEqual(['DELETE /ws/rest/v1/patient/:id/allergy/:id']);
    expect((await (await api.get(`${REST}/patient/${p.uuid}/allergy/${a.uuid}?v=custom:(voided)`)).json()).voided).toBe(true);
  });

  test('allergy: Save on an unchanged edit', async ({ app, page, api, cleanup }, info) => {
    test.skip(!WRITE_PROJECTS.has(info.project.name), 'writes: 360 light/dark + 390 light');
    const p = await patientFor(api, info.project.name);
    test.skip(!p, 'no seeded visit today');
    const name = `Zzuitest allergen ${Date.now().toString(36)}`;
    const a = await (
      await api.post(`${REST}/patient/${p.uuid}/allergy`, {
        data: { allergen: { allergenType: 'FOOD', codedAllergen: { uuid: OTHER }, nonCodedAllergen: name }, severity: { uuid: MILD }, reactions: [] },
      })
    ).json();
    cleanup.push(() => api.delete(`${REST}/patient/${p.uuid}/allergy/${a.uuid}`));
    await app.goto(`/patient/${p.uuid}/allergies`);
    await app.tap(page.getByRole('button', { name: `Open ${name}, Mild` }));
    await app.tap(page.getByRole('dialog', { name }).getByRole('button', { name: 'Edit' }));
    const sheet = page.getByRole('dialog', { name: 'Edit allergy' });
    await sheet.getByRole('button', { name: 'Save', exact: true }).dblclick();
    await page.waitForTimeout(1500);
    // record what happens; at most one write either way
    note('unchanged-edit-writes', JSON.stringify(ids(app.writes)));
    expect(app.writes.length, 'double tap on Save (edit) is at most one write').toBeLessThanOrEqual(1);
  });

  test('problem: resolve date checks, double-tap resolve / active again / delete = one write each', async ({ app, page, api, cleanup }, info) => {
    test.skip(!WRITE_PROJECTS.has(info.project.name), 'writes: 360 light/dark + 390 light');
    const p = await patientFor(api, info.project.name);
    test.skip(!p, 'no seeded visit today');
    const name = `Zzuitest problem ${Date.now().toString(36)}`;
    const onset = daysFromToday(-20);
    expect((await api.post(`${REST}/condition`, { data: { patient: p.uuid, condition: { nonCoded: name }, clinicalStatus: 'ACTIVE', onsetDate: onset } })).ok()).toBeTruthy();
    const current = async () =>
      (await (await api.get(`${REST}/condition?patientUuid=${p.uuid}&includeInactive=true&v=custom:(uuid,clinicalStatus,endDate,condition:(nonCoded))`)).json()).results.filter(
        (x: { condition?: { nonCoded?: string } }) => x.condition?.nonCoded === name,
      ) as Array<{ uuid: string; clinicalStatus: string; endDate: string | null }>;
    cleanup.push(async () => {
      for (const c of await current()) {
        await api.delete(`${REST}/condition/${c.uuid}`);
      }
    });

    await app.goto(`/patient/${p.uuid}/problems`);
    await expect(page.getByRole('heading', { level: 1, name: 'Problems' })).toBeVisible();
    await axe(page, 'problems screen');
    await app.tap(page.getByRole('button', { name: `Open ${name}` }));
    let sheet = page.getByRole('dialog', { name });
    await app.tap(sheet.getByRole('button', { name: 'Mark resolved…' }));
    await axe(page, 'resolve sheet');
    const resolve = sheet.getByRole('button', { name: 'Mark resolved', exact: true });
    await sheet.getByLabel('Resolved on').fill(daysFromToday(2));
    await app.tap(resolve);
    await expect(sheet.getByText("The date can't be in the future.")).toBeVisible();
    await sheet.getByLabel('Resolved on').fill(daysFromToday(-30));
    await app.tap(resolve);
    await expect(sheet.getByText(/^The date can't be before /)).toBeVisible();
    expect(app.writes, 'refused resolve writes nothing').toHaveLength(0);
    await sheet.getByLabel('Resolved on').fill(daysFromToday(-1));
    await resolve.dblclick();
    await expect(page.getByText('Marked resolved.', { exact: true })).toBeVisible();
    await page.waitForTimeout(800);
    expect(ids(app.writes), 'double tap on Mark resolved').toEqual(['POST /ws/rest/v1/condition/:id']);
    let cur = await current();
    expect(cur).toHaveLength(1);
    expect(cur[0].clinicalStatus).toBe('INACTIVE');
    expect(cur[0].endDate?.slice(0, 10)).toBe(daysFromToday(-1));

    // "Mark active again" writes on the first tap (no second step): a double tap must still be one write
    await app.tap(page.getByRole('button', { name: `Open ${name}` }));
    await page.getByRole('dialog', { name }).getByRole('button', { name: 'Mark active again' }).dblclick();
    await expect(page.getByText('Marked active again.', { exact: true })).toBeVisible();
    await page.waitForTimeout(800);
    expect(app.writes.length, 'double tap on Mark active again').toBe(2);
    cur = await current();
    expect(cur).toHaveLength(1);
    expect(cur[0]).toMatchObject({ clinicalStatus: 'ACTIVE', endDate: null });

    await app.tap(page.getByRole('button', { name: `Open ${name}` }));
    sheet = page.getByRole('dialog', { name });
    await app.tap(sheet.getByRole('button', { name: 'Delete' }));
    await sheet.getByRole('button', { name: 'Delete problem' }).dblclick();
    await expect(page.getByText('Problem deleted.', { exact: true })).toBeVisible();
    await page.waitForTimeout(800);
    expect(ids(app.writes.slice(2)), 'double tap on Delete problem').toEqual(['DELETE /ws/rest/v1/condition/:id']);
    expect(await current()).toHaveLength(0);
    expect(app.pageErrors).toEqual([]);
  });

  test('states: allergies / problems / medicines error + retry and empty; offline delete disabled; axe', async ({ app, page, api, context }, info) => {
    const p = await patientFor(api, info.project.name);
    test.skip(!p, 'no seeded visit today');
    // allergies
    let mode: 'fail' | 'empty' = 'fail';
    const answer = (r: import('@playwright/test').Route, empty: unknown) =>
      mode === 'fail' ? r.fulfill({ status: 500, json: { error: { message: 'synthetic' } } }) : r.fulfill({ json: empty });
    await page.route(`**/ws/rest/v1/patient/${p.uuid}/allergy?*`, (r) => answer(r, { results: [] }));
    await page.route(`**/ws/rest/v1/condition?patientUuid=*`, (r) => answer(r, { results: [] }));
    await page.route(`**/ws/rest/v1/order?patient=*`, (r) => answer(r, { results: [], totalCount: 0 }));
    for (const [path, failed, empty] of [
      ['allergies', "Allergies didn't load. Try again.", /^(No known allergies|Allergies not recorded)$/], // TASK-0027: the recorded status decides
      ['problems', "Problems didn't load. Try again.", 'Problems not recorded.'],
      ['medicines', "Medicines didn't load. Try again.", 'No medicines ordered for this patient.'],
    ] as const) {
      mode = 'fail';
      await app.goto(`/patient/${p.uuid}/${path}`);
      await expect(page.getByText(failed), `${path} error`).toBeVisible();
      await axe(page, `${path} error`);
      mode = 'empty';
      await app.tap(page.getByRole('button', { name: /Try again|Retry/ }).first());
      await expect(page.getByText(empty), `${path} empty`).toBeVisible();
      await axe(page, `${path} empty`);
    }
    await page.unroute(`**/ws/rest/v1/order?patient=*`);
    await app.goto(`/patient/${p.uuid}/medicines`);
    await expect(page.getByRole('heading', { level: 1, name: 'Medicines' })).toBeVisible();
    await expect(page.getByRole('heading', { name: /Past medicines/ }).or(page.getByText('No medicines ordered for this patient.'))).toBeVisible();
    // TASK-0036 Lane B / TASK-0037: Medicines has Add medicine + Stop on ACTIVE rows (each behind its own sheet /
    // confirm); this empty-state patient has no active medicine, so no Stop and nothing to delete
    await expect(page.getByRole('button', { name: /^Stop |Delete/ })).toHaveCount(0);
    await axe(page, 'medicines');
    expect(app.writes).toHaveLength(0);
    void context;
  });
});

// ============================================================ vitals history ============================================================

test.describe('ui-tester vitals history @uitester @vitals-history', () => {
  test('range shown is the server\'s (swapped), error + retry, empty with Record vitals; axe; read only', async ({ app, page, api }, info) => {
    const p = await patientFor(api, info.project.name);
    test.skip(!p, 'no seeded visit today');
    await page.route('**/ws/rest/v1/conceptreferencerange?*', (r) =>
      r.fulfill({ json: { results: [{ concept: '5087AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', lowNormal: 11, hiNormal: 22, units: 'zz/min' }] } }),
    );
    let mode: 'real' | 'fail' | 'empty' = 'fail';
    await page.route('**/ws/fhir2/R4/Observation?*', (r) =>
      mode === 'fail'
        ? r.fulfill({ status: 500, json: { resourceType: 'OperationOutcome' } })
        : mode === 'empty'
          ? r.fulfill({ json: { resourceType: 'Bundle', type: 'searchset', total: 0, entry: [] } })
          : r.fallback(),
    );
    await app.goto(`/patient/${p.uuid}/vitals/history?vital=pulse`);
    await expect(page.getByText("Vitals history didn't load. Try again.")).toBeVisible();
    await axe(page, 'vitals history error');
    mode = 'empty';
    await app.tap(page.getByRole('button', { name: /Try again|Retry/ }).first());
    await expect(page.getByText('No vitals recorded for this patient yet.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Record vitals' })).toBeVisible();
    await axe(page, 'vitals history empty');
    mode = 'real';
    await app.goto(`/patient/${p.uuid}/vitals/history?vital=pulse`);
    const list = page.getByRole('list', { name: 'Heart rate' });
    test.skip((await list.count().catch(() => 0)) === 0 && !(await page.getByText('Normal 11–22 zz/min').isVisible().catch(() => false)) && !(await list.isVisible({ timeout: 8000 }).catch(() => false)), 'patient has no pulse readings');
    await expect(page.getByText('Normal 11–22 zz/min')).toBeVisible();
    await axe(page, 'vitals history list');
    expect(app.writes).toHaveLength(0);
  });
});

// ============================================================ persona buttons 1/0 ============================================================

test.describe('ui-tester persona buttons @uitester @persona', () => {
  for (const value of [0, 1] as const) {
    test(`physician (Organizational: Doctor) with the new buttons = ${value}`, async ({ browser, api, cleanup }, info) => {
      test.skip(info.project.name !== 'phone-360x800-light', 'one viewport is enough for visibility');
      requirePersonas();
      const p = await patientFor(api, info.project.name);
      test.skip(!p, 'no seeded visit today');
      // synthetic data to look at (admin), voided after
      const o = await placeLabOrders(api, p, [WBC, GLUCOSE]);
      cleanup.push(() => api.delete(`${REST}/encounter/${o.encounter}`));
      await api.post(`${REST}/order/${o.order(GLUCOSE)}/fulfillerdetails/`, { data: { fulfillerStatus: 'IN_PROGRESS' } });
      const aname = `Zzuitest allergen ${Date.now().toString(36)}`;
      const a = await (
        await api.post(`${REST}/patient/${p.uuid}/allergy`, { data: { allergen: { allergenType: 'FOOD', codedAllergen: { uuid: OTHER }, nonCodedAllergen: aname }, severity: { uuid: MILD }, reactions: [] } })
      ).json();
      cleanup.push(() => api.delete(`${REST}/patient/${p.uuid}/allergy/${a.uuid}`));
      const cname = `Zzuitest problem ${Date.now().toString(36)}`;
      const c = await (await api.post(`${REST}/condition`, { data: { patient: p.uuid, condition: { nonCoded: cname }, clinicalStatus: 'ACTIVE', onsetDate: daysFromToday(-5) } })).json();
      cleanup.push(() => api.delete(`${REST}/condition/${c.uuid}`));
      const progs = (await (await api.get(`${REST}/program?v=custom:(uuid,display)`)).json()).results;
      const mine = (await (await api.get(`${REST}/programenrollment?patient=${p.uuid}&v=custom:(dateCompleted,program:(uuid))`)).json()).results;
      const busy = new Set(mine.filter((e: { dateCompleted: string | null }) => !e.dateCompleted).map((e: { program: { uuid: string } }) => e.program.uuid));
      const prog = progs.find((x: { uuid: string }) => !busy.has(x.uuid));
      let progName: string | undefined;
      if (prog) {
        const en = await (await api.post(`${REST}/programenrollment`, { data: { patient: p.uuid, program: prog.uuid, dateEnrolled: daysFromToday(-2) } })).json();
        cleanup.push(() => api.delete(`${REST}/programenrollment/${en.uuid}`));
        progName = prog.display;
      }

      const context = await browser.newContext({ ...info.project.use, isMobile: true, hasTouch: true });
      cleanup.push(() => context.close());
      await signIn(context, 'physician');
      const page = await context.newPage();
      const app = new App(page);
      await personaButtons(page, 'Organizational: Doctor', value);
      const seen = async (l: import('@playwright/test').Locator) => (value ? expect(l).toBeVisible() : expect(l).toHaveCount(0));

      await app.goto('/lab');
      await page.getByRole('button', { name: `Open White blood cells for ${p.name}` }).click();
      let sheet = page.getByRole('dialog', { name: 'White blood cells' });
      await expect(sheet).toBeVisible();
      await seen(sheet.getByRole('button', { name: 'Start test' }));
      await seen(sheet.getByRole('button', { name: 'Decline' }));
      await page.keyboard.press('Escape');
      await page.getByRole('group', { name: 'Lab request status' }).getByRole('button', { name: /^In progress/ }).click();
      await page.getByRole('button', { name: `Open Serum glucose for ${p.name}` }).click();
      sheet = page.getByRole('dialog', { name: 'Serum glucose' });
      await seen(sheet.getByRole('button', { name: 'Enter results' }));

      if (progName) {
        await app.goto(`/patient/${p.uuid}/programs`);
        await expect(page.getByText(progName).first()).toBeVisible();
        await seen(page.getByRole('button', { name: 'Enrol in a program' }));
        await seen(page.getByRole('button', { name: `Complete, ${progName}` }));
      }

      await app.goto(`/patient/${p.uuid}/allergies`);
      await page.getByRole('button', { name: `Open ${aname}, Mild` }).click();
      sheet = page.getByRole('dialog', { name: aname });
      await expect(sheet).toBeVisible();
      await seen(sheet.getByRole('button', { name: 'Edit' }));
      await seen(sheet.getByRole('button', { name: 'Delete' }));

      await app.goto(`/patient/${p.uuid}/problems`);
      await page.getByRole('button', { name: `Open ${cname}` }).click();
      sheet = page.getByRole('dialog', { name: cname });
      await expect(sheet).toBeVisible();
      await seen(sheet.getByRole('button', { name: 'Mark resolved…' }));
      await seen(sheet.getByRole('button', { name: 'Delete' }));
      expect(app.writes, 'looking writes nothing').toHaveLength(0);
    });
  }

  // Server side: each persona opens the new screens. A screen either works or says the persona has no access; a 403
  // must never read as "didn't load. Try again." (the 12-personas rule). Results recorded per persona.
  for (const persona of ['nurse', 'therapist', 'frontdesk', 'labtech', 'clinicadmin']) {
    test(`persona ${persona}: new screens load or say "no access"`, async ({ browser, api }, info) => {
      test.skip(info.project.name !== 'phone-360x800-light', 'one viewport');
      requirePersonas();
      const p = await patientFor(api, info.project.name);
      test.skip(!p, 'no seeded visit today');
      const context = await browser.newContext({ ...info.project.use, isMobile: true, hasTouch: true });
      try {
        await signIn(context, persona);
        const page = await context.newPage();
        const app = new App(page);
        const status: Record<string, number> = {};
        page.on('response', (r) => {
          const u = r.url();
          for (const k of ['/order?', '/programenrollment?', '/allergy', '/condition?', '/Observation?']) {
            if (u.includes(k) && r.request().method() === 'GET') {
              status[k] = Math.max(status[k] ?? 0, r.status());
            }
          }
        });
        const problems: Array<string> = [];
        for (const path of ['/lab', `/patient/${p.uuid}/programs`, `/patient/${p.uuid}/allergies`, `/patient/${p.uuid}/problems`, `/patient/${p.uuid}/medicines`, `/patient/${p.uuid}/vitals/history`]) {
          await app.goto(path);
          await page.waitForTimeout(1500);
          const failed = await page.getByText(/didn't load\. Try again\./).allTextContents();
          if (failed.length) {
            problems.push(`${path}: ${failed.join(' / ')}`);
          }
        }
        note('get-status', JSON.stringify(status));
        expect(problems, `${persona}: a load failure (or a 403 shown as a load failure)`).toEqual([]);
        expect(app.writes).toHaveLength(0);
        expect(app.pageErrors).toEqual([]);
      } finally {
        await context.close();
      }
    });
  }

  // Server side writes: a persona whose role should not do the action taps the (default-shown) button. The server
  // must refuse, and the phone must say "no access" (not a generic failure); whatever got written is voided.
  for (const [persona, action] of [
    ['frontdesk', 'lab.start'],
    ['labtech', 'lab.start'],
    ['frontdesk', 'allergy.delete'],
    ['therapist', 'condition.delete'],
    ['frontdesk', 'program.enrol'],
  ] as const) {
    test(`persona ${persona} taps ${action}: server decides, phone explains`, async ({ browser, api, cleanup }, info) => {
      test.skip(info.project.name !== 'phone-360x800-light', 'one viewport');
      requirePersonas();
      const p = await patientFor(api, info.project.name);
      test.skip(!p, 'no seeded visit today');
      const context = await browser.newContext({ ...info.project.use, isMobile: true, hasTouch: true });
      cleanup.push(() => context.close());
      await signIn(context, persona);
      const page = await context.newPage();
      const app = new App(page);
      const statuses: Array<string> = [];
      page.on('response', (r) => {
        if (['POST', 'DELETE'].includes(r.request().method()) && r.url().includes('/ws/')) {
          statuses.push(`${r.request().method()} ${r.status()}`);
        }
      });
      let outcome: 'forbidden-shown' | 'saved' | 'other' = 'other';
      const forbidden = page.getByText(/You don't have access to/);
      if (action === 'lab.start') {
        const o = await placeLabOrders(api, p, [WBC]);
        cleanup.push(() => api.delete(`${REST}/encounter/${o.encounter}`));
        await app.goto('/lab');
        await page.getByRole('button', { name: `Open White blood cells for ${p.name}` }).click();
        await page.getByRole('dialog', { name: 'White blood cells' }).getByRole('button', { name: 'Start test' }).click();
        await expect(forbidden.or(page.getByText('Test started. It is under In progress.')).first()).toBeVisible();
        outcome = (await forbidden.count()) ? 'forbidden-shown' : 'saved';
      } else if (action === 'allergy.delete') {
        const name = `Zzuitest allergen ${Date.now().toString(36)}`;
        const a = await (
          await api.post(`${REST}/patient/${p.uuid}/allergy`, { data: { allergen: { allergenType: 'FOOD', codedAllergen: { uuid: OTHER }, nonCodedAllergen: name }, severity: { uuid: MILD }, reactions: [] } })
        ).json();
        cleanup.push(() => api.delete(`${REST}/patient/${p.uuid}/allergy/${a.uuid}`));
        await app.goto(`/patient/${p.uuid}/allergies`);
        await page.getByRole('button', { name: `Open ${name}, Mild` }).click();
        const d = page.getByRole('dialog', { name });
        await d.getByRole('button', { name: 'Delete' }).click();
        await d.getByRole('button', { name: 'Delete allergy' }).click();
        await expect(forbidden.or(page.getByText('Allergy deleted.', { exact: true })).or(d.getByRole('alert')).first()).toBeVisible();
        outcome = (await forbidden.count()) ? 'forbidden-shown' : (await page.getByText('Allergy deleted.', { exact: true }).count()) ? 'saved' : 'other';
      } else if (action === 'condition.delete') {
        const name = `Zzuitest problem ${Date.now().toString(36)}`;
        const c = await (await api.post(`${REST}/condition`, { data: { patient: p.uuid, condition: { nonCoded: name }, clinicalStatus: 'ACTIVE', onsetDate: daysFromToday(-5) } })).json();
        cleanup.push(() => api.delete(`${REST}/condition/${c.uuid}`));
        await app.goto(`/patient/${p.uuid}/problems`);
        await page.getByRole('button', { name: `Open ${name}` }).click();
        const d = page.getByRole('dialog', { name });
        await d.getByRole('button', { name: 'Delete' }).click();
        await d.getByRole('button', { name: 'Delete problem' }).click();
        await expect(forbidden.or(page.getByText('Problem deleted.', { exact: true })).or(d.getByRole('alert')).first()).toBeVisible();
        outcome = (await forbidden.count()) ? 'forbidden-shown' : (await page.getByText('Problem deleted.', { exact: true }).count()) ? 'saved' : 'other';
      } else {
        const before = new Set(
          ((await (await api.get(`${REST}/programenrollment?patient=${p.uuid}&v=custom:(uuid)`)).json()).results as Array<{ uuid: string }>).map((e) => e.uuid),
        );
        cleanup.push(async () => {
          for (const e of (await (await api.get(`${REST}/programenrollment?patient=${p.uuid}&v=custom:(uuid)`)).json()).results as Array<{ uuid: string }>) {
            if (!before.has(e.uuid)) {
              await api.delete(`${REST}/programenrollment/${e.uuid}`);
            }
          }
        });
        await app.goto(`/patient/${p.uuid}/programs`);
        await page.getByRole('button', { name: 'Enrol in a program' }).first().click();
        const d = page.getByRole('dialog', { name: 'Enrol in a program' });
        await d.getByRole('radiogroup', { name: 'Program' }).getByRole('radio').first().click();
        await d.getByRole('button', { name: 'Enrol', exact: true }).click();
        await expect(forbidden.or(page.getByText('Enrolled.', { exact: true })).or(d.getByRole('alert')).first()).toBeVisible();
        outcome = (await forbidden.count()) ? 'forbidden-shown' : (await page.getByText('Enrolled.', { exact: true }).count()) ? 'saved' : 'other';
      }
      const alertText = await page.getByRole('alert').allInnerTexts().catch(() => []);
      note('persona-write', JSON.stringify({ persona, action, outcome, statuses, alertText }));
      expect(outcome, `${persona} ${action}: ${JSON.stringify({ statuses, alertText })}`).not.toBe('other');
    });
  }
});

// ============================================================ sheets: 48 px targets, no sideways scroll ============================================================

/** Controls inside the open dialog smaller than 48 px (hit area incl. ::after), and sideways overflow. */
async function sheetAudit(page: Page): Promise<Array<string>> {
  return page.evaluate(() => {
    const out: Array<string> = [];
    const d = document.querySelector('[role="dialog"]');
    if (!d) {
      return ['no dialog'];
    }
    if (document.documentElement.scrollWidth > window.innerWidth + 1 || d.scrollWidth > (d as HTMLElement).clientWidth + 1) {
      out.push(`overflow ${d.scrollWidth}>${(d as HTMLElement).clientWidth}`);
    }
    d.querySelectorAll('button, input:not([type=hidden]), select, textarea, a[href], [role=radio]').forEach((el) => {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) {
        return;
      }
      let w = r.width;
      let h = r.height;
      for (const pseudo of ['::after', '::before']) {
        const ps = getComputedStyle(el, pseudo);
        if (ps.content !== 'none' && ps.position === 'absolute') {
          const px = (v: string) => (v.endsWith('px') ? parseFloat(v) : 0);
          w = Math.max(w, r.width - px(ps.left) - px(ps.right));
          h = Math.max(h, r.height - px(ps.top) - px(ps.bottom));
        }
      }
      if (w < 47.5 || h < 47.5) {
        out.push(`${el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') || (el as HTMLElement).innerText || '').trim().slice(0, 30)}" ${Math.round(w)}x${Math.round(h)}`);
      }
    });
    return out;
  });
}

test.describe('ui-tester sheets @uitester @screens', () => {
  test('new sheets: 48 px targets, nothing scrolls sideways (read only)', async ({ app, page, api }, info) => {
    const p = await patientFor(api, info.project.name);
    test.skip(!p, 'no seeded visit today');
    const found: Record<string, Array<string>> = {};
    await app.goto(`/patient/${p.uuid}/programs`);
    await page.getByRole('button', { name: 'Enrol in a program' }).first().click();
    await expect(page.getByRole('dialog', { name: 'Enrol in a program' }).getByRole('radiogroup', { name: 'Program' })).toBeVisible();
    await page.getByRole('dialog').getByRole('radio').first().click();
    found.enrol = await sheetAudit(page);
    // lab sheets on a mocked request (nothing written)
    await page.route('**/ws/rest/v1/order?*', (r) =>
      r.fulfill({
        json: {
          results: [
            {
              uuid: '00000000-0000-4000-8000-0000000000aa', orderNumber: 'ORD-UT-1', dateActivated: new Date().toISOString(), fulfillerStatus: 'IN_PROGRESS', urgency: 'ROUTINE', action: 'NEW', voided: false,
              patient: { uuid: p.uuid, display: `100UT - ${p.name}` }, concept: { uuid: '1019AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', display: 'Complete blood count' }, encounter: { uuid: '00000000-0000-4000-8000-0000000000cc' }, orderer: { display: 'UT - Test Clinician' },
            },
          ],
          totalCount: 1,
        },
      }),
    );
    await app.goto('/lab');
    await page.getByRole('group', { name: 'Lab request status' }).getByRole('button', { name: /^In progress/ }).click();
    await page.getByRole('button', { name: `Open Complete blood count for ${p.name}` }).click();
    found.labRequest = await sheetAudit(page);
    await page.getByRole('dialog').getByRole('button', { name: 'Enter results' }).click();
    await expect(page.getByRole('dialog', { name: 'Results: Complete blood count' }).getByLabel('White blood cells', { exact: true })).toBeVisible();
    found.labResults = await sheetAudit(page);
    note('sheet-audit', `${info.project.name} ${JSON.stringify(found)}`);
    expect(found).toEqual({ enrol: [], labRequest: [], labResults: [] });
    expect(app.writes).toHaveLength(0);
  });
});
