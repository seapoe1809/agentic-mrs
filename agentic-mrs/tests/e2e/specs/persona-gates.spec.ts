/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// Maintained spec (TASK-0068): was ui-tester-verify22-fixes.spec.ts. Output: tests/e2e/artifacts/$E2E_RUN (default latest), see fixtures RUN_OUT.
/**
 * ui-tester VERIFY22 (bundle agenticmrs-esm-agenticmrs-ui-12714b405a2b, 2026-12-18): persona cycle 1 close-out fixes.
 *  @gate     BUG-0170: role screen on the gated routes (New order, ?kind=referral, New note, Register, Edit patient, Fill
 *            form) per persona login; expected from knowledgebase/ui/<persona>.json (SCREEN_SWITCHES rule); Back target.
 *  @framing  BUG-0171: New note title / tabs / placeholder / save hint per login (read-only, nothing saved).
 *  @msg      BUG-0172: Messages for lab_tech and clerk. ONLY these 2 logins, ONLY the first-open identity writes
 *            (POST /agenticmrs/me/userproperty, /agenticmrs/me/npub) are let through; every other write is aborted.
 *  @lab      BUG-0173: lab_tech bottom bar, menu, Queue (Call in / Call next / Done), queue row -> Results, Ask, Messages.
 * Synthetic patients only (Shamika26 Nikolaus26, Synthea). Results: artifacts/ut-verify22/results/fixes.jsonl.
 */
import { BASE, REST, isChartWrite, test } from '../fixtures';
import { LOGINS, SHAMIKA, append, axe, controls, go, newCtx, personaFile, shot } from './persona-lib';

const ONLY = (process.env.V22_LOGINS ?? '').split(',').filter(Boolean);
const RUN_LOGINS = ONLY.length ? LOGINS.filter((l) => ONLY.includes(l.key)) : LOGINS;
const S = `/patient/${SHAMIKA}`;
const rec = (check: string, data: Record<string, unknown>) => append('fixes.jsonl', { at: new Date().toISOString(), check, ...data });
const at = (page: any) => new URL(page.url()).pathname.replace(/^\/openmrs\/spa\/agenticmrs/, '').replace(/[0-9a-f]{8}-[0-9a-f-]{27}/, 'S') + new URL(page.url()).search;
const mainText = async (page: any) => ((await page.locator('main').first().innerText().catch(() => '')) as string).replace(/\s+/g, ' ').slice(0, 300);

for (const login of RUN_LOGINS) {
  test(`@gate ${login.key}`, async ({ browser }) => {
    test.setTimeout(600_000);
    const pf: any = personaFile(login.file);
    const sh = (id: string) => pf.show[id] === 1;
    // VERIFY27: sign = cosign personas have no order entry until cycle 4 is deployed (BUG-0225, COSIGN_BUILT false live);
    // when TASK-0070 goes live, set V27_COSIGN_LIVE=1 so the nurse's New order is expected open (Send for cosign)
    const signs = pf.order_policy?.sign === 'direct' || (pf.order_policy?.sign === 'cosign' && process.env.V27_COSIGN_LIVE === '1');
    const { ctx, page, aborted } = await newCtx(browser, login.key);
    const forms = await (await ctx.request.get(`${REST}/form?v=custom:(uuid,name,published,retired)&limit=100`)).json().catch(() => ({ results: [] }));
    const form = (forms.results ?? []).find((f: any) => f.published && !f.retired) ?? (forms.results ?? [])[0];
    const routes: Array<{ id: string; path: string; expected: boolean; back: string }> = [
      { id: 'newOrder', path: `${S}/orders/new`, expected: signs && (sh('order.new') || sh('medicine.add') || sh('referral.save')), back: 'S/orders' },
      { id: 'newOrder ?kind=referral', path: `${S}/orders/new?kind=referral`, expected: signs && (sh('order.new') || sh('medicine.add') || sh('referral.save')), back: 'S/orders' },
      { id: 'newNote', path: `${S}/notes/new`, expected: sh('note.write'), back: 'S/notes' },
      { id: 'register', path: '/register', expected: sh('patient.register'), back: '/patients' },
      { id: 'editPatient', path: `${S}/edit`, expected: sh('patient.edit'), back: 'S/summary' },
      { id: 'formFill', path: `${S}/forms/${form?.uuid ?? 'none'}`, expected: sh('form.fill'), back: 'S/forms' },
    ];
    for (const r of routes) {
      await go(page, r.path);
      const landed = at(page);
      const roleScreen = (await page.getByText('Not available for your role.').count()) > 0;
      const c = (await controls(page)).map((x) => x.name);
      const formish = c.filter((x) => /^(Review order|Save note|Labs|Meds|Refer|Register|Save|Save changes|Submit)/.test(x)).slice(0, 8);
      const providerLine = /no provider record/i.test(await mainText(page));
      let backTo: string | null = null;
      if (roleScreen) {
        const b = page.getByTestId('not-for-role-back');
        const backLabel = await b.innerText().catch(() => '');
        await b.click().catch(() => undefined);
        await page.waitForTimeout(1500);
        backTo = `${backLabel} -> ${at(page).replace(/^\/patient\//, '')}`;
      }
      const redirected = landed.split('?')[0].replace(/\/$/, '') !== r.path.replace(SHAMIKA, 'S').split('?')[0].replace(/\/$/, '');
      const opened = !roleScreen && !redirected;
      let verdict: string;
      if (r.expected) verdict = opened ? 'PASS' : `FAIL (expected open; ${roleScreen ? 'role screen' : `-> ${landed}`})`;
      else verdict = roleScreen ? (backTo && backTo.includes(r.back.replace(/^S\//, '')) ? 'PASS' : `CHECK back ${backTo}`) : redirected ? `PASS (redirected ${landed}, limited mode)` : 'FAIL (form opened)';
      rec('gate', { login: login.key, route: r.id, expected: r.expected ? 'open' : 'role screen', landed, roleScreen, formish, providerLine, backTo, verdict, form: form?.name ?? null, shot: await shot(page, `gate-${login.key}-${r.id.replace(/[^a-z]/gi, '')}`) });
    }
    append('aborted.jsonl', { login: login.key, test: 'gate', aborted });
    await ctx.close();
  });

  test(`@framing ${login.key}`, async ({ browser }) => {
    test.setTimeout(300_000);
    const pf: any = personaFile(login.file);
    const { ctx, page, aborted } = await newCtx(browser, login.key);
    await go(page, `${S}/notes/new`);
    const landed = at(page);
    const full = async () => ((await page.locator('main').first().innerText().catch(() => '')) as string).replace(/\s+/g, ' ');
    const read = async () => ({
      title: ((await page.locator('h1').first().innerText().catch(() => '')) as string).trim(),
      tabs: (await page.locator('main [role="radiogroup"]').first().locator('[role="radio"]').allInnerTexts().catch(() => [])).map((x: string) => x.trim()),
      selected: ((await page.locator('main [role="radiogroup"]').first().locator('[role="radio"][aria-checked="true"]').first().innerText({ timeout: 1000 }).catch(() => '')) as string).trim(),
      placeholders: await page.locator('main textarea').evaluateAll((els) => els.map((e) => e.getAttribute('placeholder') ?? '')),
      hint: (await full()).match(/Saved as [^.]*\./)?.[0] ?? null,
      diagnoses: /Visit diagnos|Diagnoses for this visit/i.test(await full()) || (await controls(page)).some((x) => /to this visit$/.test(x.name)),
    });
    const views: Array<any> = [];
    const first = await read();
    views.push({ tab: first.selected || '(none)', ...first, shot: await shot(page, `framing-${login.key}-0`) });
    for (const tab of first.tabs) {
      if (tab === first.selected) continue;
      await page.locator('main [role="radiogroup"]').first().getByRole('radio', { name: tab, exact: true }).click().catch(() => undefined);
      await page.waitForTimeout(800);
      views.push({ tab, ...(await read()), shot: await shot(page, `framing-${login.key}-${tab.replace(/[^a-z]/gi, '')}`) });
    }
    rec('framing', { login: login.key, landed, note_types: pf.note_policy?.note_types, visit_diagnoses: pf.note_policy?.visit_diagnoses, views, shot: await shot(page, `framing-${login.key}`) });
    append('aborted.jsonl', { login: login.key, test: 'framing', aborted });
    await ctx.close();
  });
}

// BUG-0172: only lab_tech + clerk, only the identity writes
for (const key of (process.env.V22_MSG ?? 'login-lab_tech,login-clerk').split(',')) {
  test(`@msg ${key}`, async ({ browser }) => {
    test.setTimeout(300_000);
    const { ctx, page } = await newCtx(browser, key, { width: 390, height: 844 }, 'light', false);
    const allowed: Array<string> = [];
    const aborted: Array<string> = [];
    await ctx.route('**/ws/**', (route) => {
      const r = route.request();
      if (!isChartWrite(r)) return route.continue();
      const u = r.url().replace(BASE, '');
      if (r.method() === 'POST' && /\/ws\/rest\/v1\/agenticmrs\/me\/(userproperty|npub)(\?|$)/.test(u)) {
        allowed.push(`${r.method()} ${u}`);
        return route.continue();
      }
      aborted.push(`${r.method()} ${u}`);
      return route.abort('failed');
    });
    const statuses: Array<string> = [];
    page.on('response', (res) => {
      if (/\/agenticmrs\/me\/(userproperty|npub)/.test(res.url()) && res.request().method() === 'POST') statuses.push(`${res.status()} ${res.url().replace(BASE, '')}`);
    });
    const session = await (await ctx.request.get(`${REST}/session?v=custom:(user:(username),currentProvider:(uuid,display))`)).json().catch(() => ({}));
    await go(page, '/messages');
    await page.waitForTimeout(6000);
    const first = { text: await mainText(page), controls: (await controls(page)).map((x) => x.name), shot: await shot(page, `msg-${key}-first-open`) };
    // reopen in a fresh page: the identity must now be found (no write needed)
    const p2 = await ctx.newPage();
    await go(p2, '/messages');
    await p2.waitForTimeout(5000);
    const second = { text: await mainText(p2), controls: (await controls(p2)).map((x) => x.name) };
    const nm = p2.getByRole('button', { name: /^(New message|Message a colleague)$/ }).first();
    let composer: Record<string, unknown> = { opened: false };
    if (await nm.isVisible().catch(() => false)) {
      await nm.click();
      await p2.waitForTimeout(2500);
      const c = (await controls(p2)).map((x) => x.name);
      composer = { opened: true, controls: c.slice(0, 30), text: ((await p2.locator('[role="dialog"], main').last().innerText().catch(() => '')) as string).replace(/\s+/g, ' ').slice(0, 300), axe: await axe(p2), shot: await shot(p2, `msg-${key}-new-message`) };
      await p2.keyboard.press('Escape');
    }
    const ok = second.controls.some((x) => /^(New message|Message a colleague)$/.test(x)) && !/provider record/i.test(second.text);
    rec('messages', { login: key, provider: session?.currentProvider?.display ?? null, allowed, statuses, aborted, first, second, composer, verdict: ok ? 'PASS' : 'FAIL' });
    await ctx.close();
  });
}

test('@lab login-lab_tech', async ({ browser }) => {
  test.setTimeout(600_000);
  for (const [vp, theme] of [[{ width: 390, height: 844 }, 'light'], [{ width: 360, height: 800 }, 'dark']] as const) {
    const cfg = `${vp.width}x${vp.height}-${theme}`;
    const { ctx, page, aborted } = await newCtx(browser, 'login-lab_tech', vp, theme);
    await go(page, '/lab');
    const bar = (await page.locator('nav[aria-label="Main navigation"], nav[aria-label="Patient navigation"]').last().locator('a, button').allInnerTexts().catch(() => [])).map((x: string) => x.replace(/\s+/g, ' ').trim()).filter(Boolean);
    const barLabels = await page.locator('nav[aria-label="Main navigation"] a, nav[aria-label="Main navigation"] button').evaluateAll((els) => els.map((e) => (e.getAttribute('aria-label') || (e as HTMLElement).innerText || '').replace(/\s+/g, ' ').trim()));
    await page.getByTestId('menu-button').click().catch(() => undefined);
    await page.waitForTimeout(900);
    const menu = await page.locator('nav[aria-label="Menu"] a, nav[aria-label="Menu"] button').evaluateAll((els) => els.map((e) => ((e as HTMLElement).innerText || e.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim()));
    const menuShot = await shot(page, `lab-${cfg}-menu`);
    // Messages from the menu
    let msgFromMenu: string | null = null;
    const mi = page.locator('nav[aria-label="Menu"]').getByRole('link', { name: /^Messages/ }).or(page.locator('nav[aria-label="Menu"]').getByRole('button', { name: /^Messages/ })).first();
    if (await mi.isVisible().catch(() => false)) {
      await mi.click();
      await page.waitForTimeout(2500);
      msgFromMenu = `${at(page)} | ${(await mainText(page)).slice(0, 120)}`;
    } else {
      await page.keyboard.press('Escape');
    }
    // Queue
    await go(page, '/queue');
    const queueAt = at(page);
    const qc = (await controls(page)).map((x) => x.name);
    const queueCtl = { callIn: qc.some((x) => /^Call in /.test(x)), callNext: qc.includes('Call next'), done: qc.some((x) => /^Done with /.test(x)) };
    const queueShot = await shot(page, `lab-${cfg}-queue`);
    const queueAxe = await axe(page);
    const row = qc.find((x) => /, [FM] · \d+ y · /.test(x));
    let rowTo: string | null = null;
    if (row) {
      const esc = row.slice(0, 40).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      await page.getByRole('button', { name: new RegExp(`^${esc}`) }).first().click().catch(() => undefined);
      await page.waitForTimeout(3000);
      rowTo = at(page);
    }
    const rowShot = await shot(page, `lab-${cfg}-queue-row`);
    // Ask
    await go(page, '/lab');
    const ask = page.locator('nav[aria-label="Main navigation"]').getByRole('button', { name: /Ask/ }).or(page.locator('nav[aria-label="Main navigation"]').getByRole('link', { name: /Ask/ })).first();
    let askOpened = false;
    if (await ask.isVisible().catch(() => false)) {
      await ask.click();
      await page.waitForTimeout(2000);
      askOpened = await page.getByRole('textbox', { name: 'Ask the assistant' }).isVisible().catch(() => false);
    }
    const voice = (await controls(page)).some((x) => /^Voice input$/.test(x.name));
    const askShot = await shot(page, `lab-${cfg}-ask`);
    const askAxe = await axe(page);
    await page.keyboard.press('Escape');
    // still limited
    const stays: Record<string, string> = {};
    for (const p of ['/today', '/patients', `${S}/summary`, '/ward', '/dispensing']) {
      await go(page, p);
      stays[p.replace(SHAMIKA, 'S')] = at(page);
    }
    rec('lab_tech', { cfg, voice, bar, barLabels, menu, menuShot, msgFromMenu, queueAt, queueCtl, queueRow: row ?? null, rowTo, queueShot, rowShot, queueAxe, askOpened, askShot, askAxe, stays, aborted });
    await ctx.close();
  }
});
