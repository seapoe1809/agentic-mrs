/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// TASK-0028 phone shell: brand logo + favicon, location dropdown (+ default location, admin Add location), Add to
// queue from the Patients row and the chart menu, patient chart background, desktop only via "Full system", the
// assistant locked to the chart's patient (gateway MOCKED: no engine is called). Synthea patients and generated
// names only; each write is one explicit tap, checked over REST, and undone (location retired, queue entry voided,
// default location restored).
import { AxeBuilder, BASE, LOCATION, REST, SPA, credentials, expect, test } from '../fixtures';
import { assertSynthetic, patientsWithActiveVisit, setDefaultLocation, userWithProps } from '../data';

const ONCE = 'phone-390x844-light';
const P_ACTIONS = (patientUuid: string) => [
  { id: 'a1', tool: 'open_patient', args: { query: 'Other Patient 9' }, summary: 'Open patient: Other Patient 9', confirm: 'auto' },
  { id: 'a2', tool: 'record_vitals', args: { patientUuid, values: { systolic: 118 } }, summary: 'Record vitals (review): BP 118', confirm: 'review' },
];

test.describe('TASK-0028 brand @t28', () => {
  test.use({ persona: 'anonymous' });

  test('favicon is the AgenticMRS icon; sign-in shows the logo (light or dark file by theme)', async ({ page, theme, request }) => {
    await page.goto(`${SPA}/login`);
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible({ timeout: 30_000 });
    const icon = await page.locator('link[rel="icon"]').getAttribute('href');
    expect(icon).toMatch(/^\/openmrs\/spa\/agenticmrs-logo\.ico\?v=/);
    expect(await page.locator('link[rel="shortcut icon"]').count()).toBe(0);
    const ico = await request.get(`${BASE.replace(/\/openmrs$/, '')}${icon}`);
    expect(ico.status()).toBe(200);
    expect(ico.headers()['content-type']).toContain('image/x-icon');
    const logo = page.getByRole('img', { name: 'AgenticMRS' });
    await expect(logo).toBeVisible();
    const shown = await logo.locator('svg').evaluateAll((els) =>
      els.filter((e) => getComputedStyle(e).display !== 'none').map((e) => e.querySelector('image')?.getAttribute('href')),
    );
    expect(shown).toEqual([`/openmrs/spa/agenticmrs-logo-on-${theme === 'dark' ? 'dark' : 'light'}.svg`]);
    const box = await logo.boundingBox();
    expect(box!.height).toBeGreaterThanOrEqual(30); // readable mark, not the full 1408 x 768 canvas shrunk
  });
});

test.describe('TASK-0028 location @t28', () => {
  test.use({ persona: 'anonymous' });

  test('sign-in: dropdown open with search (long list), one tap picks; saved as default; next sign-in skips the step', async ({ app, page, context, api, cleanup }, info) => {
    test.skip(info.project.name !== ONCE, 'changes the admin default location: runs once (390x844 light)');
    const { user, pass } = credentials('admin');
    await setDefaultLocation(api, user, null);
    cleanup.push(() => setDefaultLocation(api, user, null));

    await page.goto(`${SPA}/login`);
    await page.getByLabel('Username').fill(user);
    await page.getByLabel('Password', { exact: true }).fill(pass);
    await app.tap(page.getByRole('button', { name: 'Sign in' }));
    await expect(page.getByRole('heading', { name: 'Where are you working?' })).toBeVisible({ timeout: 30_000 });
    const trigger = page.getByRole('button', { name: /^Work location/ });
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    const search = page.getByRole('searchbox', { name: 'Find a location' });
    await expect(search).toBeVisible(); // the distro has > 8 sign-in locations
    const row = page.getByRole('button', { name: 'Outpatient Clinic', exact: true });
    const h = (await row.boundingBox())!.height;
    expect(h).toBeGreaterThanOrEqual(47.5);
    await search.fill('outpat');
    await expect(page.getByRole('button', { name: 'Ward 1', exact: true })).toHaveCount(0);
    await app.tap(row);
    await expect(page.getByRole('heading', { name: 'Today', level: 1 })).toBeVisible({ timeout: 30_000 });
    expect(app.taps, 'J1.3: Sign in + location').toBeLessThanOrEqual(2);
    await expect.poll(async () => (await userWithProps(api, user)).props.defaultLocation).toBe(LOCATION);

    // Next sign-in: the default is used, no location step (J1.4).
    await context.clearCookies();
    app.resetTaps();
    await page.goto(`${SPA}/login`);
    await page.getByLabel('Username').fill(user);
    await page.getByLabel('Password', { exact: true }).fill(pass);
    await app.tap(page.getByRole('button', { name: 'Sign in' }));
    await expect(page.getByRole('heading', { name: 'Today', level: 1 })).toBeVisible({ timeout: 30_000 });
    expect(app.taps).toBe(1);
    const s = await (await page.request.get(`${REST}/session?v=custom:(sessionLocation:(uuid))`)).json();
    expect(s.sessionLocation?.uuid).toBe(LOCATION);
  });
});

test.describe('TASK-0028 More: location dropdown and Add location @t28', () => {
  test('dropdown shows the current place; admin "Add location" creates it (tags), chooses it and saves it as default', async ({ app, page, api, cleanup }, info) => {
    test.skip(info.project.name !== ONCE, 'creates a location: runs once (390x844 light)');
    const { user } = credentials('admin');
    const before = (await userWithProps(api, user)).props.defaultLocation ?? null;
    cleanup.push(() => setDefaultLocation(api, user, before));
    const name = `T28 Test Location ${Date.now().toString(36)}`;
    cleanup.push(async () => {
      const r = await (await api.get(`${REST}/location?q=${encodeURIComponent(name)}&v=custom:(uuid,name)`)).json();
      for (const l of r.results ?? []) {
        await api.delete(`${REST}/location/${l.uuid}?reason=TASK-0028%20e2e`); // retire
      }
    });

    await app.goto('/more');
    const trigger = page.getByRole('button', { name: /^Location Outpatient Clinic/ });
    await expect(trigger).toBeVisible();
    await app.tap(trigger);
    await expect(page.getByRole('button', { name: /^Outpatient Clinic\s*Current/ })).toHaveAttribute('aria-current', 'true');
    await app.tap(page.getByRole('button', { name: 'Add location' }));
    const sheet = page.getByRole('dialog', { name: 'Add location' });
    await expect(sheet.getByRole('button', { name: 'Login Location' })).toHaveAttribute('aria-pressed', 'true');
    await page.waitForTimeout(100); // the sheet takes focus 30 ms after opening
    await sheet.getByLabel('Name').fill(name);
    await app.tap(sheet.getByRole('button', { name: 'Visit Location' }));
    expect(app.writesTo(/\/location$/)).toHaveLength(0);
    await app.tap(sheet.getByRole('button', { name: 'Add and use' }));
    await expect(page.getByText(`Location changed to ${name}.`)).toBeVisible({ timeout: 20_000 });
    expect(app.writesTo(/\/ws\/rest\/v1\/location$/)).toHaveLength(1);

    const created = (await (await api.get(`${REST}/location?q=${encodeURIComponent(name)}&v=custom:(uuid,name,tags:(display))`)).json()).results[0];
    expect(created.name).toBe(name);
    expect(created.tags.map((t: { display: string }) => t.display).sort()).toEqual(['Login Location', 'Visit Location']);
    await expect.poll(async () => (await userWithProps(api, user)).props.defaultLocation).toBe(created.uuid);
    await expect(page.getByRole('button', { name: new RegExp(`^Location ${name}`) })).toBeVisible();
  });
});

test.describe('TASK-0028 Add to queue from the patient @t28', () => {
  test('Patients row "Queue": sheet, queue + priority, exactly one POST /visit-queue-entry', async ({ app, page, api, cleanup }, info) => {
    test.skip(info.project.name !== ONCE, 'writes a queue entry: runs once (390x844 light)');
    let target: { uuid: string; name: string } | undefined;
    for (const p of await patientsWithActiveVisit(api)) {
      const r = await api.get(`${REST}/queue-entry?isEnded=false&patient=${p.uuid}&v=custom:(uuid)`);
      if (((await r.json()).results ?? []).length === 0) {
        target = p;
        break;
      }
    }
    test.skip(!target, 'every seeded visit patient is already queued');
    assertSynthetic(target!);
    cleanup.push(async () => {
      const r = await api.get(`${REST}/queue-entry?isEnded=false&patient=${target!.uuid}&v=custom:(uuid,startedAt)`);
      for (const e of (await r.json()).results ?? []) {
        if (Date.now() - new Date(e.startedAt).getTime() < 30 * 60_000) {
          await api.delete(`${REST}/queue-entry/${e.uuid}`); // void what this test added
        }
      }
    });

    await app.goto('/patients');
    const btn = page.getByRole('button', { name: `Add ${target!.name} to queue` }).first();
    await expect(btn).toBeVisible();
    const box = (await btn.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(48);
    await app.tap(btn);
    await expect(page).toHaveURL(/\/patients/); // the row did not open
    const sheet = page.getByRole('dialog', { name: 'Add to queue' });
    await expect(sheet.getByRole('radiogroup', { name: 'Queue' })).toBeVisible();
    const prio = sheet.getByRole('radiogroup', { name: 'Priority' });
    if (!(await prio.getByRole('radio', { checked: true }).count())) {
      await prio.getByRole('radio').first().click();
    }
    expect(app.writes).toHaveLength(0);
    await app.tap(sheet.getByRole('button', { name: 'Add to queue' }));
    await expect(page.getByText(/^Added to /)).toBeVisible();
    expect(app.writesTo(/\/visit-queue-entry$/)).toHaveLength(1);
    const r = await (await api.get(`${REST}/queue-entry?isEnded=false&patient=${target!.uuid}&v=custom:(uuid)`)).json();
    expect(r.results).toHaveLength(1);

    // Chart menu: already queued -> the hand-off sheet (TASK-0039 #4) says where the patient is; no second entry.
    await app.goto(`/patient/${target!.uuid}/vitals`);
    const menu = await app.openMenu();
    await app.tap(menu.getByRole('link', { name: /^Add to queue/ }));
    await expect(page.getByRole('dialog', { name: 'Send to another queue' }).getByText(/^Now: .+ · Waiting/)).toBeVisible();
    expect(app.writesTo(/\/visit-queue-entry$/)).toHaveLength(1);
  });
});

test.describe('TASK-0028 chart background, desktop links, chart assistant @t28', () => {
  test('inside a chart the page is sage (dark: deep moss), outside it is cream; text contrast holds (axe)', async ({ app, page, api, theme }) => {
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, 'no seeded visit today');
    const bg = () => page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
    await app.goto('/today');
    const outside = await bg();
    await app.goto(`/patient/${p.uuid}/summary`);
    await expect(page.locator('[data-amrs-shell-root][data-amrs-chart]')).toHaveCount(1);
    const inside = await bg();
    expect(inside).not.toBe(outside);
    expect(inside).toBe(theme === 'dark' ? 'rgb(19, 28, 18)' : 'rgb(230, 234, 219)');
    const r = await new AxeBuilder({ page }).withRules(['color-contrast']).analyze();
    expect(r.violations.flatMap((v) => v.nodes.map((n) => n.target.join(' ')))).toEqual([]);
  });

  test('desktop only via the top-right "Full system": none in the app menu or More; one in the chart menu', async ({ app, page, api }) => {
    await app.goto('/today');
    let menu = await app.openMenu();
    await expect(menu.getByRole('link', { name: /full desktop view|Open full chart|Implementer tools/ })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await app.goto('/more');
    await expect(page.getByRole('button', { name: /desktop/i })).toHaveCount(0);
    await page.getByRole('button', { name: /^Account menu/ }).click();
    await expect(page.getByRole('menuitem', { name: 'Full system (full desktop view)' })).toBeVisible();
    await page.keyboard.press('Escape');
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, 'no seeded visit today');
    await app.goto(`/patient/${p.uuid}/summary`);
    menu = await app.openMenu();
    const desktop = menu.getByRole('link', { name: /full desktop view/ });
    await expect(desktop).toHaveCount(1);
    await expect(desktop).toHaveAccessibleName(/^Full system/);
    await expect(page.getByRole('link', { name: /Open full chart/ })).toHaveCount(0);
    await app.tap(desktop);
    await expect(page).toHaveURL(/\/spa\/home/, { timeout: 30_000 });
  });

  test('assistant in a chart acts only on that patient: scope line, cross-patient step refused (gateway mocked)', async ({ app, page, api }) => {
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, 'no seeded visit today');
    await page.route('**/agenticmrs-ai/v1/status', (r) => r.fulfill({ json: { mode: 'local', provider: null, model: null, features: { assistant: true } } }));
    let sent: { context?: { patientUuid?: string } } | undefined;
    await page.route('**/agenticmrs-ai/v1/assist', async (r) => {
      sent = r.request().postDataJSON();
      await r.fulfill({ json: { contractVersion: 2, source: 'llm', reply: 'Here you go.', actions: P_ACTIONS(p.uuid) } });
    });
    await app.goto(`/patient/${p.uuid}/summary`);
    await app.openAssistant('patient');
    await expect(page.getByTestId('assistant-scope')).toContainText('while this chart is open');
    await page.getByLabel('Ask the assistant').fill('open Other Patient 9 and bp 118');
    await app.tap(page.getByRole('button', { name: 'Send', exact: true }));
    await expect(page.getByText(/In this chart I only work on/)).toBeVisible();
    expect(sent?.context?.patientUuid).toBe(p.uuid);
    await expect(page.getByRole('group', { name: 'Record vitals (review): BP 118' })).toBeVisible();
    await expect(page.getByRole('group', { name: 'Open patient: Other Patient 9' })).toHaveCount(0);
    expect(app.writes).toHaveLength(0);
  });
});
