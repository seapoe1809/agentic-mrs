/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * Independent ui-tester review of TASK-0035 (L-12 pharmacist limited mode) and the TASK-0038 gateway v4 items
 * (17: add_allergy category; 6: "what changed since the last visit"). Runs once on phone-390x844-light.
 * Read only: no allergy is saved (sheets are closed), the pharmacist makes 0 writes. Synthetic users, Synthea data.
 */
import * as fs from 'fs';
import * as path from 'path';
import { ARTIFACTS, BASE, FHIR, REST, SPA, credentials, expect, requirePersonas, signIn, test, type Page } from '../fixtures';
import { assertSynthetic } from '../data';

const ONLY = 'phone-390x844-light';
const AI = `${BASE}/agenticmrs-ai/v1`;
const P = { uuid: '0ceb91f9-6246-44d9-a80c-503588e65f9d', name: 'Ramón841 Guillen740' };
const note = (k: string, v: unknown) => console.log(`UT-NOTE ${k} ${typeof v === 'string' ? v : JSON.stringify(v)}`);

async function shot(page: Page, name: string) {
  const file = path.join(ARTIFACTS, 'screens', 'ut-t35-t38', `${name}.png`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await page.screenshot({ path: file });
}

test.describe('ui-tester TASK-0035 pharmacist @uitester @t35', () => {
  // BUG-0044 cases also run on 390x844 dark (the app's own theme is set per project).
  test.beforeEach(({}, info) =>
    test.skip(info.project.name !== ONLY && !(info.title.includes('BUG-0044') && info.project.name === 'phone-390x844-dark'), 'runs once, 390x844 light'),
  );

  test('form sign-in lands on Dispensing, no loop', async ({ browser }) => {
    requirePersonas();
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const page = await context.newPage();
    const navs: Array<string> = [];
    page.on('framenavigated', (f) => f === page.mainFrame() && navs.push(f.url()));
    const { user, pass } = credentials('pharmacist');
    await page.goto(`${SPA}/login`);
    await page.getByLabel('Username').fill(user);
    await page.getByLabel('Password', { exact: true }).fill(pass);
    await page.getByRole('button', { name: 'Sign in' }).click();
    const where = page.getByRole('heading', { name: 'Where are you working?' });
    const disp = page.getByRole('heading', { level: 1, name: 'Dispensing' });
    await expect(where.or(disp)).toBeVisible({ timeout: 30_000 });
    if (await where.isVisible()) {
      await page.getByRole('button', { name: 'Outpatient Clinic', exact: true }).click();
    }
    await expect(disp).toBeVisible({ timeout: 30_000 });
    await expect(page).toHaveURL(/\/agenticmrs\/dispensing$/);
    const n = navs.length;
    await page.waitForTimeout(5_000);
    note('login-navs', navs.map((u) => u.replace(BASE, '')));
    expect(navs.length - n, 'no further navigation after landing (no loop)').toBeLessThanOrEqual(1);
    await expect(page).toHaveURL(/\/agenticmrs\/dispensing$/);
    await expect(page.getByRole('heading', { name: "You don't have access to this app" })).toHaveCount(0);
    await context.close();
  });

  test.describe('signed in', () => {
    test.use({ persona: 'pharmacist' });

    test('typed URLs redirect to Dispensing; More/Settings stay; no Assistant anywhere', async ({ app, page }) => {
      requirePersonas();
      for (const p of ['/today', '/patients', '/tasks', '/queue', '/messages', '/lab', '/ward', `/patient/${P.uuid}/summary`, `/patient/${P.uuid}/allergies`, '/register', '/appointments']) {
        await page.goto(`${SPA}${p}`);
        await expect(page, p).toHaveURL(/\/agenticmrs\/dispensing$/, { timeout: 20_000 });
      }
      for (const p of ['/more', '/settings']) {
        await app.goto(p);
        await expect(page).toHaveURL(new RegExp(`/agenticmrs${p}$`));
        await expect(page.getByRole('button', { name: /assistant/i })).toHaveCount(0);
        await expect(page.getByText(/didn't load/)).toHaveCount(0);
      }
      expect(app.writes).toHaveLength(0);
    });

    test('REST/FHIR reads and writes with the pharmacist session are refused by the server', async ({ app, page }) => {
      requirePersonas();
      await app.goto('/dispensing');
      const out = await page.evaluate(
        async ({ REST, FHIR, uuid }) => {
          const call = async (url: string, method = 'GET', body?: unknown) => {
            const r = await fetch(url, { method, credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
            return { url: url.replace(/^.*\/(rest|R4)\//, ''), method, status: r.status };
          };
          return [
            await call(`${REST}/patient?q=a`),
            await call(`${REST}/patient/${uuid}`),
            await call(`${REST}/patient/${uuid}/allergy`),
            await call(`${REST}/encounter?patient=${uuid}`),
            await call(`${REST}/order?patient=${uuid}`),
            await call(`${REST}/obs?patient=${uuid}`),
            await call(`${FHIR}/MedicationRequest?_count=1`),
            await call(`${FHIR}/AllergyIntolerance?patient=${uuid}`),
            await call(`${FHIR}/Encounter?_query=encountersWithMedicationRequests&_count=1`),
            await call(`${REST}/patient/${uuid}/allergy`, 'POST', { allergen: { allergenType: 'FOOD', codedAllergen: { uuid: 'x' } } }),
            await call(`${REST}/role`, 'POST', { name: 'ut-t35-probe-role', description: 'probe' }),
          ];
        },
        { REST, FHIR, uuid: P.uuid },
      );
      note('pharmacist-rest', out);
      for (const r of out) {
        expect.soft(r.status, `${r.method} ${r.url}`).toBeGreaterThanOrEqual(400);
      }
    });

    // BUG-0044 (fixed by humanizer 2026-12-09): the role can't read People, so the session has no user.person and O3's
    // desktop sends it to /spa/login. The phone no longer offers that dead end: one plain line instead of "Full system".
    test('account menu: no Full system for the person-less session, a plain line says why (BUG-0044)', async ({ app, page }) => {
      requirePersonas();
      await app.goto('/dispensing');
      await page.getByRole('button', { name: /^Account menu/ }).click();
      const menu = page.getByRole('menu', { name: 'Account menu' });
      await expect(menu).toBeVisible();
      await menu.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)));
      await expect(menu.getByRole('menuitem', { name: /Full system/ })).toHaveCount(0);
      const line = menu.getByRole('note');
      await expect(line).toHaveText('Full system needs a staff profile on your account. Ask your clinic admin.');
      const box = await line.boundingBox();
      const mbox = await menu.boundingBox();
      expect(box && mbox && box.x + box.width <= mbox.x + mbox.width + 1, 'line wraps inside the menu').toBeTruthy();
      expect(mbox && mbox.x >= 0, 'menu stays on screen').toBeTruthy();
      await shot(page, `pharmacist-account-menu-${test.info().project.name.endsWith('dark') ? 'dark' : 'light'}`);
      await page.keyboard.press('Escape');
      await expect(menu).toHaveCount(0);
      await expect(page).toHaveURL(/\/agenticmrs\/dispensing$/);
      expect(app.writes).toHaveLength(0);
    });

    test('desktop width 1280 (BUG-0044): phone app account menu has the same line; direct desktop URL recorded', async ({ app, page }) => {
      requirePersonas();
      await page.setViewportSize({ width: 1280, height: 800 });
      await app.goto('/dispensing');
      await page.getByRole('button', { name: /^Account menu/ }).click();
      const menu = page.getByRole('menu', { name: 'Account menu' });
      await menu.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)));
      await expect(menu.getByRole('note')).toContainText('Full system needs a staff profile');
      await expect(menu.getByRole('menuitem', { name: /Full system/ })).toHaveCount(0);
      await shot(page, 'pharmacist-account-menu-1280');
      if (test.info().project.name !== ONLY) {
        return;
      }
      await page.goto(`${SPA}/home`);
      await page.waitForTimeout(4_000);
      // Not a phone defect: the stock desktop needs user.person (role option (a)/(b), owner). Recorded, not asserted.
      note('pharmacist-desktop-home-url', page.url().replace(BASE, ''));
      expect(page.url(), 'desktop home does not end on the sign-in page').not.toMatch(/\/spa\/login/);
      expect(app.writes).toHaveLength(0);
    });

    test('BUG-0044 re-check: desktop browser (1280, no touch) /spa/home and /spa/dispensing never end on sign-in', async ({ browser }) => {
      requirePersonas();
      test.skip(test.info().project.name !== ONLY, 'once');
      // BUG-0045 (deferred to the owner's pharmacist-role decision): a real desktop browser still ends on /spa/login.
      test.fail(true, 'BUG-0045');
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false });
      await signIn(context, 'pharmacist');
      const page = await context.newPage();
      for (const u of ['/home', '/dispensing']) {
        await page.goto(`${BASE}/spa${u}`);
        await page.waitForTimeout(6_000);
        note(`desktop-browser ${u}`, page.url().replace(BASE, ''));
        expect(page.url(), u).not.toMatch(/\/spa\/login/);
        await expect(page.getByRole('heading', { level: 1, name: 'Dispensing' })).toBeVisible();
      }
      await shot(page, 'pharmacist-desktop-1280');
      await context.close();
    });

    test('worklist rows (mocked: server refuses the reads) show plain states: no name, allergy warning, no Open patient', async ({ app, page, api }) => {
      requirePersonas();
      const since = new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10);
      const real = await (await api.get(`${FHIR}/Encounter?_query=encountersWithMedicationRequests&_count=5&date=ge${since}`)).json();
      const entry = (real.entry ?? []).map((e: { resource: Record<string, unknown> }) => {
        const r = { ...e.resource } as Record<string, unknown>;
        if (r.resourceType === 'MedicationRequest' && r.subject) {
          r.subject = { reference: (r.subject as { reference?: string }).reference }; // a person-less view: no display
        }
        return { ...e, resource: r };
      });
      test.skip(!entry.some((e: { resource: { resourceType: string } }) => e.resource.resourceType === 'MedicationRequest'), 'no prescriptions in the window');
      await page.route(/Encounter\?_query=encountersWithMedicationRequests/, (route) =>
        route.fulfill({ status: 200, contentType: 'application/fhir+json', body: JSON.stringify({ ...real, entry, link: [] }) }),
      );
      await app.goto('/dispensing');
      const row = page.getByRole('button', { name: /^Open .+ for Patient details not available/ }).first();
      const anyRow = row.or(page.getByText('Patient details not available').first());
      await expect(anyRow.first()).toBeVisible({ timeout: 20_000 });
      await shot(page, 'pharmacist-worklist-mock');
      await anyRow.first().click();
      await expect(page.getByText("You can't see this patient's allergies. Check them before you dispense.")).toBeVisible({ timeout: 20_000 });
      await expect(page.getByRole('button', { name: 'Open patient' })).toHaveCount(0);
      await expect(page.getByRole('link', { name: 'Open patient' })).toHaveCount(0);
      await shot(page, 'pharmacist-prescription-mock');
      expect(app.writes).toHaveLength(0);
    });
  });
});

test.describe('ui-tester TASK-0038 gateway v4 (admin, live claude-code) @uitester @t38 @live-ai', () => {
  test.beforeEach(({}, info) => test.skip(info.project.name !== ONLY, 'runs once, 390x844 light'));
  test.setTimeout(300_000);

  const cases = [
    { say: 'allergic to shrimp, hives', allergen: /shrimp/i, cat: 'Food', card: /Add allergy( \(review\))?: shrimp \(food\), hives/i },
    { say: 'penicillin rash', allergen: /penicillin/i, cat: 'Medicine', card: /Add allergy( \(review\))?: penicillin \(medicine\), rash/i },
    { say: 'she is allergic to latex, itchy skin', allergen: /latex/i, cat: 'Environment', card: /Add allergy( \(review\))?: latex \(environment\), itchy skin/i },
  ];
  for (const c of cases) {
    test(`"${c.say}" -> ${c.cat} preselected, nothing saved`, async ({ app, page }) => {
      assertSynthetic(P);
      await app.goto(`/patient/${P.uuid}/summary`);
      await app.openAssistant('patient');
      const w0 = app.writes.length;
      await page.getByLabel('Ask the assistant').fill(c.say);
      const resP = page.waitForResponse((r) => r.url().startsWith(`${AI}/assist`) && r.request().method() === 'POST', { timeout: 150_000 });
      await page.getByRole('button', { name: 'Send', exact: true }).click();
      const body = await (await resP).json();
      note(`actions ${c.cat}`, { engine: body.engine, reply: body.reply, actions: body.actions });
      const a = (body.actions ?? []).find((x: { tool: string }) => x.tool === 'add_allergy');
      expect(a, 'add_allergy proposed').toBeTruthy();
      expect.soft(a.args.category).toBe(c.cat);
      const card = page.getByRole('group').filter({ hasText: c.allergen }).last();
      await expect(card).toBeVisible();
      note(`card ${c.cat}`, (await card.innerText()).replace(/\s+/g, ' '));
      await expect.soft(card).toContainText(c.card);
      await shot(page, `card-${c.cat}`);
      expect(app.writes.length, 'card shown, nothing saved').toBe(w0);
      await card.getByRole('button').first().click();
      await expect(page).toHaveURL(/\/allergies/);
      const dialog = page.getByRole('dialog', { name: 'Add allergy' });
      await expect(dialog).toBeVisible();
      // a near coded allergen (penicillin -> "Penicillins, Medicine") stays a choice; else the draft's category is preselected
      const radio = dialog.getByRole('radiogroup', { name: 'Category' }).getByRole('radio', { name: new RegExp(c.cat) });
      const coded = dialog.getByText(new RegExp(`^${c.cat}$`)).first();
      await expect(radio.or(coded).first()).toBeVisible();
      if (await radio.isVisible()) {
        await expect(radio).toHaveAttribute('aria-checked', 'true');
      } else {
        note(`sheet ${c.cat}`, 'coded match offered as a choice (no category radio until chosen)');
      }
      await shot(page, `sheet-${c.cat}`);
      expect(app.writes.length, 'sheet open, nothing saved').toBe(w0);
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
      await page.waitForTimeout(1_000);
      expect(app.writes.length, 'closed without save').toBe(w0);
    });
  }

  test('"What changed since the last visit?" -> plain answer with display dates', async ({ app, page }) => {
    assertSynthetic(P);
    await app.goto(`/patient/${P.uuid}/summary`);
    await app.openAssistant('patient');
    await page.getByLabel('Ask the assistant').fill('What changed since the last visit?');
    // answered on the phone (TASK-0038 item 6): no gateway round trip needed
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    const log = page.getByRole('log', { name: 'Conversation' });
    await expect(log).toContainText(/since the last visit|couldn't read the changes|nothing new|no new/i, { timeout: 30_000 });
    const text = await log.innerText();
    expect(text, 'no ISO dates').not.toMatch(/\d{4}-\d{2}-\d{2}/);
    expect.soft(text, 'display date like 2 Nov 2026').toMatch(/\b\d{1,2} (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4}\b/);
    await shot(page, 'changes');
    expect(app.writes).toHaveLength(0);
    note('changes-reply', text.replace(/\s+/g, ' ').slice(0, 300));
  });
});


test.describe('ui-tester BUG-0044: admin keeps Full system @uitester @bug0044', () => {
  test('admin account menu: Full system opens the desktop with the header; Phone app returns', async ({ app, page }, info) => {
    test.skip(!['phone-390x844-light', 'phone-390x844-dark'].includes(info.project.name), '390x844 light + dark');
    await app.goto('/today');
    await page.getByRole('button', { name: /^Account menu/ }).click();
    const menu = page.getByRole('menu', { name: 'Account menu' });
    await expect(menu.getByRole('note')).toHaveCount(0);
    await menu.getByRole('menuitem', { name: /Full system/ }).click();
    await expect(page).toHaveURL(/\/spa\/home/, { timeout: 30_000 });
    await expect(page.locator('#omrs-top-nav-app-container header, header[aria-label]').first()).toBeVisible({ timeout: 30_000 });
    expect(page.url()).not.toMatch(/\/login/);
    const pill = page.locator('#agenticmrs-phone-app-pill');
    await expect(pill).toBeVisible({ timeout: 20_000 });
    await pill.click();
    await expect(page).toHaveURL(/\/agenticmrs\//, { timeout: 30_000 });
    expect(app.writes).toHaveLength(0);
  });
});
