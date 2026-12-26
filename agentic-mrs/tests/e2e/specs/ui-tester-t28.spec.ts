/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * Independent ui-tester review of TASK-0028 (phone shell). Complements the author's t28-shell.spec.ts:
 * - default location as a NON-admin persona (nurse): saved, next sign-in skips the step, every other user property
 *   survives the re-post; a stale default (retired location) does not sign in to a dead place,
 * - dropdown: no-match words, Escape closes, every row 48 px, list scrolls inside, axe with the list open,
 * - Add location: empty name blocked, double tap = 1 POST, 403 words, location.add = 0 hides it,
 * - Add to queue: double tap = 1 entry, offline hides the row button, queue.add = 0 hides row + chart menu entries,
 * - chart background: axe (all rules) on every chart screen, light + dark,
 * - no desktop links anywhere but the top-right "Full system" (main + patient screens scanned),
 * - assistant in a chart: other patient uuid, app-wide list, non-patient screen dropped; outside a chart kept
 *   (gateway mocked: no engine is called).
 * Synthea patients and generated names only; writes undone in cleanup.
 */
import { AxeBuilder, REST, SPA, credentials, expect, test, type Page } from '../fixtures';
import { assertSynthetic, patientsWithActiveVisit, userWithProps } from '../data';

const ONCE = 'phone-390x844-light';
const note = (kind: string, what: string) => console.log(`UT-NOTE ${kind} ${what}`);
const OUTPATIENT_LOC = '44c3efb0-2583-4c80-a79e-1f756a03c0a1';

async function axe(page: Page, what: string, rules?: Array<string>) {
  let b = new AxeBuilder({ page });
  b = rules ? b.withRules(rules) : b.withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']);
  const r = await b.analyze();
  const bad = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  for (const v of bad) {
    note(`axe-detail ${what}`, `${v.id} ${v.nodes.map((n) => `${n.html.slice(0, 120)} :: ${(n.failureSummary ?? '').replace(/\s+/g, ' ').slice(0, 200)}`).slice(0, 3).join(' | ')}`);
  }
  expect.soft(bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`), `axe on ${what}`).toEqual([]);
}

async function signInUi(page: Page, user: string, pass: string) {
  await page.goto(`${SPA}/login`);
  await page.getByLabel('Username').fill(user);
  await page.getByLabel('Password', { exact: true }).fill(pass);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

const t28Buttons = async (page: Page, values: Record<string, 0 | 1>) =>
  page.route('**/agenticmrs-config.json*', async (route) => {
    const res = await route.fetch();
    const cfg = await res.json();
    const mod = cfg['@agenticmrs/esm-agenticmrs-ui'];
    mod.buttons.personas = (mod.buttons.personas ?? []).map((x: { show: Record<string, number> }) => ({ ...x, show: { ...x.show, ...values } }));
    await route.fulfill({ response: res, json: cfg });
  });

test.describe('ui-tester t28 default location (non-admin) @uitester @t28', () => {
  test.use({ persona: 'anonymous' });

  test('nurse: pick once, saved; other properties survive; next sign-in skips; stale default asks again', async ({ page, context, api, cleanup }, info) => {
    test.skip(info.project.name !== ONCE, 'changes a persona user property: once');
    let nurse: { user: string; pass: string };
    try {
      nurse = credentials('nurse');
    } catch {
      test.skip(true, 'personas not seeded');
      return;
    }
    const before = await userWithProps(api, nurse.user);
    const keep = { ...before.props, 'agenticmrs.uiTesterProbe': 'keep-me' };
    delete (keep as Record<string, string>).defaultLocation;
    expect((await api.post(`${REST}/user/${before.uuid}`, { data: { userProperties: keep } })).ok()).toBe(true);
    cleanup.push(() => api.post(`${REST}/user/${before.uuid}`, { data: { userProperties: before.props } }));

    await signInUi(page, nurse.user, nurse.pass);
    await expect(page.getByRole('heading', { name: 'Where are you working?' })).toBeVisible({ timeout: 30_000 });
    const list = page.getByRole('searchbox', { name: 'Find a location' });
    await list.fill('zzz-no-such-place');
    await expect(page.getByText("No location matches 'zzz-no-such-place'.").or(page.getByText(/No location matches/))).toBeVisible();
    await list.fill('');
    // every row 48 px, the list scrolls inside, no sideways page scroll
    const rows = page.locator('[aria-current], button').filter({ hasText: /Clinic|Ward|Pharmacy|Laboratory|Registration|Inpatient|Outpatient|Isolation|Desk/ });
    const heights = await rows.evaluateAll((bs) => bs.map((b) => Math.round(b.getBoundingClientRect().height)).filter((h) => h > 0));
    note('location-row-heights', JSON.stringify(heights));
    expect(Math.min(...heights)).toBeGreaterThanOrEqual(48);
    const scroll = await page.evaluate(() => {
      const el = [...document.querySelectorAll('*')].find((e) => {
        const s = getComputedStyle(e);
        return /(auto|scroll)/.test(s.overflowY) && e.scrollHeight > e.clientHeight + 4 && e.querySelectorAll('button').length > 5;
      });
      return { inner: Boolean(el), sideways: document.documentElement.scrollWidth - window.innerWidth };
    });
    note('location-list-scroll', JSON.stringify(scroll));
    expect(scroll.sideways).toBeLessThanOrEqual(1);
    await axe(page, 'sign-in location list open');
    await page.getByRole('button', { name: 'Outpatient Clinic', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Today', level: 1 })).toBeVisible({ timeout: 30_000 });
    await expect.poll(async () => (await userWithProps(api, nurse.user)).props.defaultLocation, { message: 'nurse default saved' }).toBe(OUTPATIENT_LOC);
    const after = (await userWithProps(api, nurse.user)).props;
    const lost = Object.keys(keep).filter((k) => k !== 'lastLoginTimestamp' && after[k] !== keep[k]);
    note('nurse-props-lost', JSON.stringify(lost));
    expect(lost, 'other user properties survive').toEqual([]);

    // next sign-in skips the step
    await context.clearCookies();
    await signInUi(page, nurse.user, nurse.pass);
    await expect(page.getByRole('heading', { name: 'Today', level: 1 })).toBeVisible({ timeout: 30_000 });

    // stale default: a retired location must not be used silently
    const loc = await (await api.post(`${REST}/location`, { data: { name: `UT28 stale ${Date.now().toString(36)}`, tags: ['b8bbf83e-645f-451f-8efe-a0db56f09676'] } })).json();
    expect(loc.uuid, 'test location created').toBeTruthy();
    cleanup.push(() => api.delete(`${REST}/location/${loc.uuid}?purge=true`));
    expect((await api.post(`${REST}/user/${before.uuid}`, { data: { userProperties: { ...after, defaultLocation: loc.uuid } } })).ok()).toBe(true);
    await api.delete(`${REST}/location/${loc.uuid}?reason=ui-tester`);
    await context.clearCookies();
    await signInUi(page, nurse.user, nurse.pass);
    await page.waitForTimeout(4000);
    const askedAgain = await page.getByRole('heading', { name: 'Where are you working?' }).count();
    const s = await (await page.request.get(`${REST}/session?v=custom:(sessionLocation:(uuid))`)).json();
    note('stale-default', `asked=${askedAgain} session=${s.sessionLocation?.uuid ?? 'none'}`);
    // the phone must ask again (core sets the session to the saved default at authentication; the pick replaces it)
    expect(askedAgain, 'a retired default asks for the place again').toBe(1);
  });
});

test.describe('ui-tester t28 Add location @uitester @t28', () => {
  test('empty name blocked; 403 words; double tap = 1 POST; location.add = 0 hides', async ({ app, page, api, cleanup }, info) => {
    const { user } = credentials('admin');
    const before = (await userWithProps(api, user)).props;
    cleanup.push(async () => api.post(`${REST}/user/${(await userWithProps(api, user)).uuid}`, { data: { userProperties: before } }));
    let status = 403;
    await page.route('**/ws/rest/v1/location', (r) => (r.request().method() === 'POST' ? r.fulfill({ status, json: { error: { message: null } } }) : r.fallback()));
    await app.goto('/more');
    await app.tap(page.getByRole('button', { name: /^Location / }));
    await axe(page, 'More location list open');
    await page.keyboard.press('Escape');
    const escTrigger = await page.getByRole('button', { name: /^Location / }).getAttribute('aria-expanded');
    const focusOnTrigger = await page.getByRole('button', { name: /^Location / }).evaluate((el) => el === document.activeElement);
    note('more-dropdown-escape-focus', `focus on trigger after Escape: ${focusOnTrigger}`);
    expect.soft(focusOnTrigger, 'focus stays on the trigger after Escape').toBe(true);
    if (escTrigger === 'false') {
      await page.getByRole('button', { name: /^Location / }).click();
    }
    await page.getByRole('button', { name: /Outpatient Clinic/ }).last().focus();
    await page.keyboard.press('Escape');
    const escRow = await page.getByRole('button', { name: /^Location / }).getAttribute('aria-expanded');
    note('more-dropdown-escape', `focus on trigger -> expanded=${escTrigger}; focus on a row -> expanded=${escRow}`);
    expect.soft(escRow, 'Escape closes the list').toBe('false');
    expect.soft(escTrigger, 'Escape with focus on the trigger closes the list (BUG-0025)').toBe('false');
    if ((await page.getByRole('button', { name: /^Location / }).getAttribute('aria-expanded')) === 'true') {
      await page.getByRole('button', { name: /^Location / }).click();
    }
    await app.tap(page.getByRole('button', { name: /^Location / }));
    await app.tap(page.getByRole('button', { name: 'Add location' }));
    const sheet = page.getByRole('dialog', { name: 'Add location' });
    await expect(sheet).toBeVisible();
    // let the sheet's slide/fade-in finish: axe colour contrast measured mid-transition is not meaningful
    await page.waitForTimeout(500);
    await axe(page, 'Add location sheet');
    const add = sheet.getByRole('button', { name: 'Add and use' });
    await expect(add).toBeDisabled();
    await page.waitForTimeout(100);
    await sheet.getByLabel('Name').fill('   ');
    await expect(add).toBeDisabled();
    await sheet.getByLabel('Name').fill(`UT28 never saved ${info.project.name}`);
    await add.dblclick();
    await expect(sheet.getByText("You don't have access to add locations. Ask your clinic admin.")).toBeVisible();
    const posts = app.writesTo(/\/ws\/rest\/v1\/location$/).length;
    note('add-location-403-posts', String(posts));
    expect(posts, 'double tap = one POST').toBe(1);
    status = 500;
    await app.tap(add);
    await expect(sheet.getByText("The location wasn't added. Check your connection and try again.")).toBeVisible();
    await expect(sheet.getByText(/CRITICAL|\[null\]/)).toHaveCount(0);
    await page.keyboard.press('Escape');

    await t28Buttons(page, { 'location.add': 0 });
    await app.goto('/more');
    await app.tap(page.getByRole('button', { name: /^Location / }));
    await expect(page.getByRole('button', { name: 'Add location' })).toHaveCount(0);
  });
});

test.describe('ui-tester t28 Add to queue @uitester @t28', () => {
  test('double tap = one entry; offline hides row buttons', async ({ app, page, api, context, cleanup }, info) => {
    test.skip(info.project.name !== ONCE, 'writes a queue entry: once');
    let target: { uuid: string; name: string } | undefined;
    const all = await patientsWithActiveVisit(api);
    for (const p of all.slice(3)) {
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
          await api.delete(`${REST}/queue-entry/${e.uuid}`);
        }
      }
    });
    await app.goto('/patients');
    const btn = page.getByRole('button', { name: `Add ${target!.name} to queue` }).first();
    await expect(btn).toBeVisible();
    await axe(page, 'patients with queue buttons');
    await app.tap(btn);
    const sheet = page.getByRole('dialog', { name: 'Add to queue' });
    const prio = sheet.getByRole('radiogroup', { name: 'Priority' });
    if (!(await prio.getByRole('radio', { checked: true }).count())) {
      await prio.getByRole('radio').first().click();
    }
    await axe(page, 'add to queue sheet');
    await sheet.getByRole('button', { name: 'Add to queue' }).dblclick();
    await expect(page.getByText(/^Added to /)).toBeVisible();
    await page.waitForTimeout(1000);
    expect(app.writesTo(/\/visit-queue-entry$/), 'double tap = one POST').toHaveLength(1);
    const r = await (await api.get(`${REST}/queue-entry?isEnded=false&patient=${target!.uuid}&v=custom:(uuid)`)).json();
    expect(r.results).toHaveLength(1);
    await context.setOffline(true);
    await page.waitForTimeout(800);
    const offlineButtons = await page.getByRole('button', { name: /^Add .+ to queue$/ }).count();
    note('queue-buttons-offline', String(offlineButtons));
    expect(offlineButtons).toBe(0);
    await context.setOffline(false);
  });

  test('queue.add = 0 hides the row button and the chart menu entry', async ({ app, page, api }) => {
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, 'no seeded visit');
    await t28Buttons(page, { 'queue.add': 0 });
    await app.goto('/patients');
    await page.waitForTimeout(1500);
    await expect(page.getByRole('button', { name: /^Add .+ to queue$/ })).toHaveCount(0);
    await app.goto(`/patient/${p.uuid}/vitals`);
    const menu = await app.openMenu();
    await expect(menu.getByRole('link', { name: /^Add to queue/ })).toHaveCount(0);
  });
});

test.describe('ui-tester t28 chart background + desktop links @uitester @t28', () => {
  test('every chart screen: full axe on the chart background (light/dark)', async ({ app, page, api }) => {
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, 'no seeded visit');
    for (const s of ['summary', 'vitals', 'results', 'orders', 'notes']) {
      await app.goto(`/patient/${p.uuid}/${s}`);
      await page.waitForTimeout(800);
      await expect(page.locator('[data-amrs-shell-root][data-amrs-chart]')).toHaveCount(1);
      await axe(page, `chart ${s}`);
    }
    expect(app.writes).toEqual([]);
  });

  test('no desktop links on main or patient screens; only the top-right Full system', async ({ app, page, api }) => {
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, 'no seeded visit');
    const found: Array<string> = [];
    const screens = ['/today', '/patients', '/tasks', '/queue', '/messages', '/more', '/lab', ...['summary', 'vitals', 'results', 'orders', 'notes', 'appointments', 'visits', 'programs', 'forms'].map((s) => `/patient/${p.uuid}/${s}`)];
    for (const s of screens) {
      await app.goto(s);
      await page.waitForTimeout(600);
      const bad = await page.evaluate(() =>
        [...document.querySelectorAll('a[href], button')]
          .filter((e) => {
            const h = e.getAttribute('href') ?? '';
            const t = (e.textContent ?? '') + (e.getAttribute('aria-label') ?? '');
            const r = e.getBoundingClientRect();
            if (!(r.width > 0 && r.height > 0) || getComputedStyle(e).visibility === 'hidden' || e.closest('[aria-hidden="true"],[hidden],[inert]')) {
              return false; // the stock O3 navbar (hidden on the phone) keeps its logo link to /spa/home
            }
            return /\/spa\/(home|patient\/[^/]+\/chart)|\/openmrs\/(index|admin)/.test(h) || /↗|full chart|desktop view/i.test(t);
          })
          .map((e) => {
            const r = e.getBoundingClientRect();
            const vis = r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden' && !e.closest('[aria-hidden="true"],[hidden],[inert]');
            return `${e.tagName} ${(e.getAttribute('aria-label') ?? e.textContent ?? '').trim().slice(0, 40)} ${e.getAttribute('href') ?? ''} visible=${vis} ${e.outerHTML.slice(0, 160)}`;
          }),
      );
      for (const b of bad) {
        found.push(`${s.replace(p.uuid, ':p')}: ${b}`);
      }
    }
    note('desktop-links', JSON.stringify(found));
    expect(found).toEqual([]);
  });
});

test.describe('ui-tester t28 assistant scope @uitester @t28', () => {
  const OTHER = '00000000-1111-2222-3333-444444444444';
  const actions = (pu: string) => [
    { id: 'b1', tool: 'record_vitals', args: { patientUuid: OTHER, values: { systolic: 120 } }, summary: 'Record vitals (review): other BP 120', confirm: 'review' },
    { id: 'b2', tool: 'show_tasks', args: {}, summary: 'Show tasks', confirm: 'auto' },
    { id: 'b3', tool: 'open_screen', args: { screen: 'today' }, summary: 'Open Today', confirm: 'auto' },
    { id: 'b4', tool: 'record_vitals', args: { patientUuid: pu, values: { pulse: 72 } }, summary: 'Record vitals (review): pulse 72', confirm: 'review' },
    { id: 'b5', tool: 'search_by_phone', args: { phone: '5550100' }, summary: 'Find by phone 5550100', confirm: 'auto' },
  ];
  test('in a chart: other uuid / list / non-patient screen / phone search dropped; outside a chart kept; no engine', async ({ app, page, api }) => {
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, 'no seeded visit');
    const external: Array<string> = [];
    page.on('request', (r) => {
      if (!r.url().startsWith('http://localhost') && !/^(data|blob):/.test(r.url())) {
        external.push(r.url());
      }
    });
    await page.route('**/agenticmrs-ai/**', async (r) => {
      const u = r.request().url();
      if (/\/v1\/status$/.test(u)) {
        return r.fulfill({ json: { mode: 'local', provider: null, model: null, features: { assistant: true } } });
      }
      if (/\/v1\/assist$/.test(u)) {
        return r.fulfill({ json: { contractVersion: 2, source: 'llm', reply: 'Done.', actions: actions(p.uuid) } });
      }
      return r.abort();
    });
    await app.goto(`/patient/${p.uuid}/summary`);
    await app.openAssistant('patient');
    await axe(page, 'chart assistant');
    await page.getByRole('textbox', { name: 'Ask the assistant' }).fill('synthetic mixed request');
    await app.tap(page.getByRole('button', { name: 'Send', exact: true }));
    await expect(page.getByText(/In this chart I only work on/)).toBeVisible();
    const kept = await page.locator('[data-tier]').evaluateAll((xs) => xs.map((x) => x.getAttribute('aria-label') ?? (x.textContent ?? '').slice(0, 50)));
    note('chart-kept', JSON.stringify(kept));
    await expect(page.getByRole('group', { name: 'Record vitals (review): pulse 72' })).toBeVisible();
    for (const n of ['Record vitals (review): other BP 120', 'Show tasks', 'Open Today', 'Find by phone 5550100']) {
      await expect(page.getByRole('group', { name: n })).toHaveCount(0);
    }
    // outside a chart: the same answer keeps the app-wide steps
    await app.goto('/today');
    await app.openAssistant('main');
    await page.getByRole('textbox', { name: 'Ask the assistant' }).fill('synthetic mixed request');
    await app.tap(page.getByRole('button', { name: 'Send', exact: true }));
    await expect(page.getByRole('group', { name: 'Show tasks' })).toBeVisible();
    await expect(page.getByText(/In this chart I only work on/)).toHaveCount(0);
    expect(external).toEqual([]);
    expect(app.writes.filter((w) => !/agenticmrs-ai/.test(w.url))).toEqual([]);
  });
});
