/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * ui-tester VERIFY45 (episodes 1.9.4, roles v13, bundle 803808e5aa27). SYNTHETIC only; passwords in memory only.
 *  PW  TASK-0088 first sign-in "Set a new password"      B396 unknown refusal code on Add staff member (mocked reply)
 *  D   BUG-0397 dose notice (order form, review, template form, chip, renew, cosign), no false alarms; nothing signed
 *  VF  BUG-0395 refused / check wording (mocked gateway reply)      SM short smoke, one persona each
 * env: V45_TAG (dose-<tag>.json of tools/verify45_data.py), V45_ONLY="PW B396 D VF SM"
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { BASE, REST, RUN_OUT, personaPassword, test, type BrowserContext, type Locator, type Page } from '../fixtures';
import { CFG, THEME, VP, ax, ctxFor, rec, sh } from './verify33-lib';

const TAG = process.env.V45_TAG ?? 'd390';
const ONLY = (process.env.V45_ONLY ?? '').split(/\s+/).filter(Boolean);
const on = (k: string) => !ONLY.length || ONLY.includes(k);
const SPA = `${BASE}/spa/agenticmrs`;
const SFX = Date.now().toString(36).slice(-4).toUpperCase();
const F = JSON.parse(fs.readFileSync(path.join(RUN_OUT, `dose-${TAG}.json`), 'utf8'));
const basic = (u: string, p: string) => 'Basic ' + Buffer.from(`${u}:${p}`).toString('base64');
const text = async (l: Locator) => ((await l.innerText().catch(() => '')) || '').replace(/\s+/g, ' ').trim();
const strong = () => 'Zz' + crypto.randomBytes(9).toString('hex') + 'A47';

function reg(kind: string, uuid?: string) {
  if (!uuid) return;
  const f = path.join(RUN_OUT, `created-43-v45-${TAG}.json`);
  const d = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : {};
  d[kind] = [...new Set([...(d[kind] ?? []), uuid])];
  fs.writeFileSync(f, JSON.stringify(d, null, 1));
}
async function go(page: Page, p: string, wait?: RegExp) {
  await page.goto(`${SPA}${p}`);
  await page.locator('[data-amrs-shell-root], main').first().waitFor({ timeout: 45_000 }).catch(() => undefined);
  await page.waitForFunction(() => !document.querySelector('[data-testid="skeleton-list"], [data-testid="skeleton-tiles"]'), undefined, { timeout: 25_000 }).catch(() => undefined);
  if (wait) await page.getByText(wait).first().waitFor({ timeout: 30_000 }).catch(() => undefined);
  await page.waitForTimeout(1500);
}
async function step(page: Page, flow: string, check: string, fn: () => Promise<{ ok: boolean; detail?: unknown }>) {
  try {
    const r = await fn();
    rec(flow, check, r.ok, r.detail ?? '');
  } catch (e) {
    await sh(page, `${flow}-error-${check.slice(0, 30).replace(/[^a-z0-9]+/gi, '-')}`);
    rec(flow, check, false, { error: String(e).split('\n')[0].slice(0, 300) });
  }
}
async function pick(scope: Page | Locator, group: string | RegExp, re: RegExp) {
  const rg = scope.getByRole('radiogroup', { name: group }).first();
  if (await rg.isVisible().catch(() => false)) return rg.getByRole('radio', { name: re }).first().click();
  const g = scope.getByRole('group', { name: group }).first();
  const b = g.getByRole('button', { name: re }).first();
  if (await b.isVisible().catch(() => false)) return b.click();
  const sel = g.locator('select').first();
  const opts = await sel.locator('option').evaluateAll((os) => os.map((o) => ({ v: (o as HTMLOptionElement).value, t: o.textContent ?? '' })));
  const hit = opts.find((o) => re.test(o.t));
  if (!hit) throw new Error(`no option ${re} in ${group}`);
  await sel.selectOption(hit.v);
}
async function chosen(scope: Page | Locator, group: string) {
  const g = scope.getByRole('group', { name: group }).first();
  if (!(await g.isVisible().catch(() => false))) return '';
  const p = await g.getByRole('button', { pressed: true }).allInnerTexts().catch(() => []);
  if (p.length) return p.join(' ').replace(/[✓\s]+/g, ' ').trim();
  const sel = g.locator('select').first();
  return (await sel.count()) ? sel.evaluate((e) => { const s = e as HTMLSelectElement; return s.value ? (s.options[s.selectedIndex]?.textContent ?? '').trim() : ''; }) : '';
}

test.describe(`VERIFY45 ${CFG}`, () => {
  test.setTimeout(900_000);

  // ------------------------------------------------------------------------------------------------ PW first sign-in
  test('PW first sign-in: Set a new password', async ({ browser }) => {
    test.skip(!on('PW'));
    const add = await fetch(`${REST}/agenticmrs/credentialing/provider`, {
      method: 'POST', headers: { Authorization: basic('persona-credentialer', personaPassword()), 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ uuid: crypto.randomUUID(), givenName: 'Zzstaff', familyName: `Fortyfivefirst${SFX}`, identifier: `ZZV45-${TAG}-${SFX}`, persona: 'nurse', birthdate: '1980-02-02' }),
    });
    const b: any = await add.json();
    reg('provider', b.provider?.uuid); reg('user', b.account?.uuid); reg('person', b.person?.uuid);
    const user: string = b.account.username;
    const temp: string = b.account.temporaryPassword;
    const good = strong();
    const secrets = [temp, good];
    const ctx: BrowserContext = await browser.newContext({ viewport: { width: VP[0], height: VP[1] }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, locale: 'en-US', colorScheme: THEME });
    await ctx.addInitScript((th) => { try { localStorage.setItem('agenticmrs.theme', th); } catch { /* off */ } }, THEME);
    const page = await ctx.newPage();
    const leaks: Array<string> = [];
    page.on('console', (m) => { if (secrets.some((s) => m.text().includes(s))) leaks.push('console'); });
    page.on('request', (r) => { if (secrets.some((s) => decodeURIComponent(r.url()).includes(s))) leaks.push('url'); });
    const pw: Array<{ status: number; message?: string }> = [];
    page.on('response', async (r) => { if (r.request().method() === 'POST' && /\/ws\/rest\/v1\/password$/.test(r.url())) pw.push({ status: r.status(), message: (await r.json().catch(() => null))?.message }); });
    const H = page.getByRole('heading', { name: 'Set a new password' });
    const cur = page.getByLabel('Temporary password', { exact: true });
    const nw = page.getByLabel('New password', { exact: true });
    const again = page.getByLabel('Type the new password again', { exact: true });
    const save = page.getByRole('button', { name: 'Save new password' });
    const signInUi = async (p: string) => {
      await page.goto(`${SPA}/login`);
      await page.getByLabel('Username').fill(user);
      await page.getByLabel('Password', { exact: true }).fill(p);
      await page.getByRole('button', { name: 'Sign in' }).click();
    };
    const fill = async (a: string, n: string, c: string) => { await cur.fill(a); await nw.fill(n); await again.fill(c); };
    const stored = () => page.evaluate((ss) => {
      const all = JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }) + JSON.stringify(history.state ?? {}) + location.href + document.cookie;
      return ss.some((s) => all.includes(s));
    }, secrets);

    await step(page, 'V45-PW', 'new login signs in with the temporary password: "Set a new password" first; no Today, tabs, assistant or skip; axe', async () => {
      await signInUi(temp);
      await H.waitFor({ timeout: 30_000 });
      await page.waitForTimeout(1500);
      const buttons = (await page.getByRole('button').allInnerTexts()).map((x) => x.trim()).filter(Boolean);
      const links = await page.getByRole('link').count();
      await sh(page, 'V45-PW-screen');
      await ax(page, 'V45-PW', 'Set a new password');
      return { ok: !buttons.some((x) => /skip|later|not now|today|assistant/i.test(x)) && buttons.includes('Sign out') && links === 0 && (await page.getByRole('navigation').count()) === 0, detail: { buttons, links, body: (await text(page.locator('main'))).slice(0, 700) } };
    });
    await step(page, 'V45-PW', 'deep links (/today, a chart, /settings) and reload still show only the step', async () => {
      const seen: Record<string, boolean> = {};
      for (const p of ['/today', `/patient/${F.N.uuid}/summary`, '/settings']) {
        await page.goto(`${SPA}${p}`);
        await H.waitFor({ timeout: 30_000 });
        await page.waitForTimeout(1500);
        seen[p] = (await H.isVisible()) && (await page.getByRole('navigation').count()) === 0;
      }
      await page.reload();
      await H.waitFor({ timeout: 30_000 });
      return { ok: Object.values(seen).every(Boolean), detail: seen };
    });
    await step(page, 'V45-PW', 'Sign out works: login page, session ended; signing in again shows the step again', async () => {
      await page.getByRole('button', { name: 'Sign out' }).click();
      await page.getByLabel('Username').waitFor({ timeout: 30_000 });
      const s: any = await (await ctx.request.get(`${REST}/session`)).json();
      await signInUi(temp);
      await H.waitFor({ timeout: 30_000 });
      return { ok: s.authenticated === false, detail: { authenticated: s.authenticated } };
    });
    const refusal = async (name: string, a: string, n: string, c: string, re: RegExp, sent: number, shot: string) =>
      step(page, 'V45-PW', name, async () => {
        const k = pw.length;
        await fill(a, n, c);
        await save.click();
        await page.waitForTimeout(3000);
        const t = await text(page.locator('main'));
        const alerts = (await page.getByRole('alert').allInnerTexts()).map((x) => x.replace(/\s+/g, ' ').trim()).filter(Boolean);
        const focus = await page.evaluate(() => (document.activeElement as HTMLElement)?.id || document.activeElement?.tagName);
        const focusLabel = await page.evaluate(() => { const e = document.activeElement as HTMLInputElement; return e?.labels?.[0]?.textContent ?? (e?.innerText ?? '').slice(0, 120); });
        await sh(page, `V45-PW-${shot}`);
        await ax(page, 'V45-PW', shot);
        return { ok: re.test(t) && pw.length - k === sent && (await H.isVisible()), detail: { alerts, sent: pw.slice(k), focus, focusLabel } };
      });
    await refusal('empty form: refused on the phone', '', '', '', /Enter the temporary password you were given\./, 0, 'empty');
    await refusal('mismatched: refused on the phone, plain words', temp, good, `${good}x`, /The two new passwords don't match\. Type it again\./, 0, 'mismatch');
    await refusal('same as old: refused on the phone', temp, temp, temp, /The new password must be different from the temporary one\./, 0, 'same');
    await refusal('too short: refused on the phone', temp, 'Aa1x', 'Aa1x', /The new password does not meet the rules below yet\./, 0, 'short');
    await refusal('wrong temporary password: "The temporary password is wrong…" (known: generic line until the humanizer fix)', `${temp}x`, good, good, /The temporary password is wrong\. Enter it again/, 1, 'wrong-old');
    await step(page, 'V45-PW', 'success: 200, toast, (location step,) Today', async () => {
      const k = pw.length;
      await fill(temp, good, good);
      const toastP = page.getByText(/^Password changed\./).first().waitFor({ timeout: 12_000 }).then(() => true).catch(() => false);
      await save.dblclick();
      const loc = page.getByRole('heading', { name: 'Where are you working?' });
      const today = page.getByRole('heading', { name: 'Today', level: 1 });
      await loc.or(today).first().waitFor({ timeout: 30_000 });
      const hadLoc = await loc.isVisible().catch(() => false);
      if (hadLoc) {
        const s = page.getByRole('searchbox', { name: 'Find a location' });
        if (await s.isVisible().catch(() => false)) await s.fill('outpat');
        await page.getByRole('button', { name: 'Outpatient Clinic', exact: true }).click();
      }
      await today.waitFor({ timeout: 30_000 });
      await page.waitForTimeout(2000);
      await sh(page, 'V45-PW-today');
      const toast = await toastP;
      rec('V45-PW', 'success from the sign-in page: "Password changed. Use it next time you sign in." is seen', toast, { toast, hadLoc });
      return { ok: pw.length - k === 1 && pw[k].status === 200, detail: { toast, hadLoc, sent: pw.slice(k).map((x) => x.status), url: page.url().replace(BASE, '') } };
    });
    await step(page, 'V45-PW', 'reload + /settings: the step does not come back; no password in storage / URL / cookie / console', async () => {
      await page.reload();
      await page.getByRole('heading', { name: 'Today', level: 1 }).waitFor({ timeout: 30_000 });
      await page.waitForTimeout(2000);
      const back = await H.count();
      await go(page, '/settings');
      const back2 = await H.count();
      const st = await stored();
      return { ok: back === 0 && back2 === 0 && !st && leaks.length === 0, detail: { back, back2, stored: st, leaks } };
    });
    await step(page, 'V45-PW', 'old password refused, new one signs in (login page), no step', async () => {
      await ctx.clearCookies();
      await signInUi(temp);
      await page.waitForTimeout(4000);
      const line = (await page.getByRole('alert').allInnerTexts()).join(' ').replace(/\s+/g, ' ');
      const onLogin = await page.getByLabel('Username').isVisible();
      await signInUi(good);
      await page.getByRole('heading', { name: /^(Today|Where are you working\?)$/ }).first().waitFor({ timeout: 30_000 });
      await page.waitForTimeout(1500);
      return { ok: onLogin && Boolean(line) && (await H.count()) === 0, detail: { onLogin, line } };
    });
    await ctx.close();
    // rules not readable: the server's own refusals reach the user
    const add2 = await fetch(`${REST}/agenticmrs/credentialing/provider`, {
      method: 'POST', headers: { Authorization: basic('persona-credentialer', personaPassword()), 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ uuid: crypto.randomUUID(), givenName: 'Zzstaff', familyName: `Fortyfiverules${SFX}`, identifier: `ZZV45R-${TAG}-${SFX}`, persona: 'clerk', birthdate: '1981-02-02' }),
    });
    const b2: any = await add2.json();
    reg('provider', b2.provider?.uuid); reg('user', b2.account?.uuid); reg('person', b2.person?.uuid);
    const c2 = await browser.newContext({ viewport: { width: VP[0], height: VP[1] }, isMobile: true, hasTouch: true, locale: 'en-US', colorScheme: THEME });
    const p2 = await c2.newPage();
    let real = 0;
    p2.on('response', (r) => { if (/systemsetting\?q=security/.test(r.url())) real = r.status(); });
    await c2.request.get(`${REST}/session`, { headers: { Authorization: basic(b2.account.username, b2.account.temporaryPassword) } });
    await p2.goto(`${SPA}/today`);
    await p2.getByRole('heading', { name: 'Set a new password' }).waitFor({ timeout: 30_000 });
    await p2.waitForTimeout(2000);
    rec('V45-PW', 'clerk login: password rules readable (info)', true, { status: real, rules: (await text(p2.locator('section'))).slice(0, 300) });
    await p2.route('**/systemsetting?q=security*', (r) => r.fulfill({ status: 403, json: { error: { message: 'Privileges required' } } }));
    await p2.reload();
    await p2.getByRole('heading', { name: 'Set a new password' }).waitFor({ timeout: 30_000 });
    await p2.waitForTimeout(1500);
    for (const [n, val] of [['too short', 'Aa1x'], ['no upper case', 'zzabcdefgh47'], ['no digit', 'ZzAbcdefghij']] as const) {
      await p2.getByLabel('Temporary password', { exact: true }).fill(b2.account.temporaryPassword);
      await p2.getByLabel('New password', { exact: true }).fill(val);
      await p2.getByLabel('Type the new password again', { exact: true }).fill(val);
      await p2.getByRole('button', { name: 'Save new password' }).click();
      await p2.waitForTimeout(3000);
      const al = (await p2.getByRole('alert').allInnerTexts()).join(' | ').replace(/\s+/g, ' ');
      rec('V45-PW', `rules hidden (mocked 403), server refuses "${n}": a specific line (known: generic until the fix)`, /at least 8|upper- and lower|one number/i.test(al), { al });
    }
    {
      const g2 = strong();
      await p2.getByLabel('Temporary password', { exact: true }).fill(b2.account.temporaryPassword);
      await p2.getByLabel('New password', { exact: true }).fill(g2);
      await p2.getByLabel('Type the new password again', { exact: true }).fill(g2);
      const seen = p2.getByText(/^Password changed\./).first().waitFor({ timeout: 12_000 }).then(() => true).catch(() => false);
      await p2.getByRole('button', { name: 'Save new password' }).click();
      const toast = await seen;
      await p2.waitForTimeout(1500);
      rec('V45-PW', 'success from /today (session already open): toast seen, lands on Today or the location step', toast && (await p2.getByRole('heading', { name: 'Set a new password' }).count()) === 0, { toast, url: p2.url().replace(BASE, ''), h1: await p2.getByRole('heading', { level: 1 }).allInnerTexts() });
    }
    await c2.close();
    // an existing persona login never sees the step
    const s = await ctxFor(browser, 'login-nurse');
    await go(s.page, '/today', /Today/);
    rec('V45-PW', 'existing persona login (nurse) never sees the step', (await s.page.getByRole('heading', { name: 'Set a new password' }).count()) === 0 && (await s.page.getByRole('heading', { name: 'Today', level: 1 }).count()) === 1);
    await s.ctx.close();
  });

  // ------------------------------------------------------------------------------------------------ B396
  test('B396 unknown refusal code: plain words, in view, focused', async ({ browser }) => {
    test.skip(!on('B396'));
    const s = await ctxFor(browser, 'login-credentialer');
    const page = s.page;
    const RAW = '[You must have the following privileges in order to assign them: Add Allergies, Add Encounters, Add Observations]';
    let reply: any;
    let posts = 0;
    await page.route(/\/agenticmrs\/credentialing\/provider(\?.*)?$/, async (r) => {
      if (r.request().method() !== 'POST') return r.fallback();
      posts++;
      return r.fulfill({ status: reply.status, json: reply.json });
    });
    const cases: Array<[string, any]> = [
      ['agenticmrs.error (the VERIFY44 reply)', { status: 400, json: { error: { message: RAW, code: 'x', globalErrors: [{ code: 'agenticmrs.error', message: RAW }] } } }],
      ['unknown contract code', { status: 400, json: { error: { message: 'raw', globalErrors: [{ code: 'agenticmrs.credentialing.somethingNew', message: 'java.lang.IllegalStateException: raw text' }] } } }],
      ['saveFailed', { status: 400, json: { error: { message: 'raw', globalErrors: [{ code: 'agenticmrs.credentialing.saveFailed', message: 'raw server words' }] } } }],
      ['500 without a body', { status: 500, json: {} }],
    ];
    for (const [i, [name, r]] of cases.entries()) {
      await step(page, 'V45-B396', `${name}: plain copy, no raw text, alert in view and focused`, async () => {
        reply = r;
        await go(page, '/settings/credentialing');
        await page.getByRole('button', { name: 'Add staff member' }).first().click();
        const d = page.getByRole('dialog', { name: 'Add staff member' }).last();
        await d.getByRole('group', { name: 'Role' }).first().waitFor({ timeout: 20_000 });
        await d.getByLabel('First name', { exact: true }).fill('Zzstaff');
        await d.getByLabel('Last name', { exact: true }).fill(`Mocked${SFX}`);
        await d.getByLabel('Staff ID', { exact: true }).fill(`ZZV45-M-${SFX}`);
        await page.waitForTimeout(1500);
        await d.getByRole('group', { name: 'Role' }).getByRole('button', { name: /^Nurse/ }).first().click();
        const n = posts;
        await d.getByRole('button', { name: 'Add staff member', exact: true }).last().click();
        const al = d.getByRole('alert').first();
        await al.waitFor({ timeout: 15_000 });
        await page.waitForTimeout(1200);
        const t = await text(al);
        const box = await al.boundingBox();
        const inView = Boolean(box && box.y >= 0 && box.y + box.height <= VP[1]);
        const focused = await al.evaluate((e) => e === document.activeElement || e.contains(document.activeElement) || Boolean(document.activeElement?.contains(e) && document.activeElement?.tagName !== 'BODY' && document.activeElement?.getAttribute('role') !== 'dialog'));
        const nAlerts = await d.getByRole('alert').count();
        await sh(page, `V45-B396-${i}`);
        await ax(page, 'V45-B396', name);
        return { ok: posts - n === 1 && t.length > 20 && !/privilege|Allergies|agenticmrs\.|Exception|raw|\[/.test(t) && inView && focused, detail: { t, box, inView, focused, nAlerts } };
      });
    }
    await step(page, 'V45-B396', 'empty form: focus goes to First name, nothing sent', async () => {
      await go(page, '/settings/credentialing');
      await page.getByRole('button', { name: 'Add staff member' }).first().click();
      const d = page.getByRole('dialog', { name: 'Add staff member' }).last();
      await d.getByRole('group', { name: 'Role' }).first().waitFor({ timeout: 20_000 });
      const n = posts;
      await d.getByRole('button', { name: 'Add staff member', exact: true }).last().click();
      await page.waitForTimeout(1200);
      const f = await d.getByLabel('First name', { exact: true }).evaluate((e) => e === document.activeElement);
      return { ok: f && posts === n, detail: { f } };
    });
    await s.ctx.close();
  });

  // ------------------------------------------------------------------------------------------------ D BUG-0397
  test('D BUG-0397 dose notice', async ({ browser }) => {
    test.skip(!on('D'));
    const s = await ctxFor(browser, 'login-doctor');
    const page = s.page;
    const writes: Array<string> = [];
    page.on('request', (r) => { if (r.method() !== 'GET' && /\/ws\/rest\/v1\/(encounter|order|agenticmrs\/pendingorder)/.test(r.url())) writes.push(`${r.method()} ${r.url().split('/v1/')[1]}`); });
    const drugReads: Array<string> = [];
    page.on('response', (r) => { if (/\/ws\/rest\/v1\/drug\/[0-9a-f-]+/.test(r.url())) drugReads.push(`${r.status()}`); });
    const note = page.getByText(/^500 tablets per dose\?$/);
    const one = page.getByRole('button', { name: 'Change to 1 Tablet', exact: true });
    const mg = page.getByRole('button', { name: 'Change to 500 Milligram', exact: true });
    const main = page.locator('main');
    const qty = () => page.getByLabel(/^Quantity/).first().inputValue().catch(() => '(no field)');
    const review = page.getByRole('button', { name: /^Review (order|\d+ orders?)$/ }).first();
    const sign = page.getByRole('button', { name: /^Sign (order|\d+ orders?)$/ }).first();
    const newMed = async (q: string, re: RegExp, dose: string, how = true) => {
      await go(page, `/patient/${F.N.uuid}/orders/new`);
      await page.getByRole('radio', { name: 'Meds' }).click({ timeout: 45_000 });
      await page.getByRole('searchbox', { name: 'Search medicines' }).fill(q);
      await page.getByRole('radio', { name: re }).first().click();
      await page.waitForTimeout(1500);
      await page.getByLabel('Dose', { exact: true }).fill(dose);
      if (how) {
        await pick(page, 'How often', /(Thrice daily|Three times|TID)/i);
        await pick(page, 'For how long', /^5 days$/);
      }
      await page.waitForTimeout(1000);
    };
    await step(page, 'V45-D', 'order form: Amoxicillin 500mg, dose 500: notice under Unit, both corrections >= 48 px and inside the screen; Review enabled', async () => {
      await newMed('Amoxicillin 500', /^Amoxicillin 500mg/, '500');
      const unit = await chosen(page, 'Unit');
      const boxes = [await one.boundingBox(), await mg.boundingBox()];
      const q = await qty();
      const body = (await text(main)).match(/This medicine is [^.]*\. Check the dose and unit\./)?.[0];
      await one.scrollIntoViewIfNeeded();
      await sh(page, 'V45-D-form-notice');
      await ax(page, 'V45-D', 'order form with the notice');
      return { ok: unit === 'Tablet' && (await note.isVisible()) && Boolean(body) && boxes.every((b) => b && b.height >= 47.5 && b.x >= 0 && b.x + b.width <= VP[0]) && (await review.isEnabled()), detail: { unit, q, body, boxes } };
    });
    await step(page, 'V45-D', 'form › Change to 1 Tablet: dose 1, quantity 15, notice gone, changed line focused', async () => {
      await one.click();
      await page.waitForTimeout(800);
      const d = { dose: await page.getByLabel('Dose', { exact: true }).inputValue(), unit: await chosen(page, 'Unit'), q: await qty(), note: await note.count(), focus: await page.evaluate(() => (document.activeElement as HTMLElement)?.innerText?.slice(0, 120)) };
      await sh(page, 'V45-D-form-fixed-1');
      return { ok: d.dose === '1' && d.unit === 'Tablet' && d.q === '15' && d.note === 0 && /Dose changed to 1 Tablet/.test(d.focus), detail: d };
    });
    await step(page, 'V45-D', 'form › Change to 500 Milligram: unit Milligram, the 7500 is not kept', async () => {
      await newMed('Amoxicillin 500', /^Amoxicillin 500mg/, '500');
      const before = await qty();
      await mg.click();
      await page.waitForTimeout(800);
      const d = { before, dose: await page.getByLabel('Dose', { exact: true }).inputValue(), unit: await chosen(page, 'Unit'), q: await qty(), note: await note.count() };
      return { ok: d.dose === '500' && d.unit === 'Milligram' && d.q !== '7500' && d.q !== '500' && d.note === 0, detail: d };
    });
    await step(page, 'V45-D', 'form: a typed quantity (15) stays after Change to 1 Tablet', async () => {
      await newMed('Amoxicillin 500', /^Amoxicillin 500mg/, '500');
      await page.getByLabel(/^Quantity/).first().fill('15');
      await one.click();
      await page.waitForTimeout(800);
      const q = await qty();
      return { ok: q === '15', detail: { q } };
    });
    await step(page, 'V45-D', 'review: notice again, Sign enabled; Change to 1 Tablet stays on the review with quantity 15', async () => {
      await newMed('Amoxicillin 500', /^Amoxicillin 500mg/, '500');
      await review.click();
      await sign.waitFor({ timeout: 15_000 });
      await page.waitForTimeout(1500);
      const t0 = await text(main);
      const en = await sign.isEnabled();
      const n0 = await note.count();
      await sh(page, 'V45-D-review-notice');
      await ax(page, 'V45-D', 'review with the notice');
      await one.click();
      await page.waitForTimeout(1000);
      const t1 = await text(main);
      await sh(page, 'V45-D-review-fixed-1');
      return { ok: n0 === 1 && en && /7500 Tablet/.test(t0) && (await sign.isVisible()) && /Dose 1 Tablet/.test(t1) && /15 Tablet/.test(t1) && !/7500/.test(t1) && (await note.count()) === 0, detail: { en, t0: t0.slice(0, 500), t1: t1.slice(0, 500) } };
    });
    await step(page, 'V45-D', 'review › Change to 500 Milligram: back on the form, Quantity empty and focused', async () => {
      await newMed('Amoxicillin 500', /^Amoxicillin 500mg/, '500');
      await review.click();
      await sign.waitFor({ timeout: 15_000 });
      await mg.click();
      await page.waitForTimeout(1500);
      const f = await page.getByLabel(/^Quantity/).first().evaluate((e) => e === document.activeElement).catch(() => false);
      const d = { unit: await chosen(page, 'Unit'), dose: await page.getByLabel('Dose', { exact: true }).inputValue(), q: await qty(), f };
      await sh(page, 'V45-D-review-to-mg');
      return { ok: d.unit === 'Milligram' && d.dose === '500' && d.q === '' && f, detail: d };
    });
    // false alarms
    const quiet: Array<[string, RegExp, string, string]> = [
      ['Amoxicillin 500', /^Amoxicillin 500mg/, '1', 'dose 1'],
      ['Amoxicillin 500', /^Amoxicillin 500mg/, '2', 'dose 2'],
      ['Amoxicillin 250mg/5', /^Amoxicillin 250mg\/5ml/, '250', 'ratio strength, dose 250'],
      ['Proscar 1mg', /^Proscar 1mg/, '1', 'strength 1, dose 1'],
    ];
    for (const [q, re, dose, why] of quiet) {
      await step(page, 'V45-D', `no notice: ${q} ${why}`, async () => {
        await newMed(q, re, dose, false);
        const t = await text(main);
        return { ok: !/per dose\?|Check the dose and unit|^Dose: .*\?/.test(t), detail: { unit: await chosen(page, 'Unit') } };
      });
    }
    // small strengths where the count can be right: which ones show it (info for the clinical owner)
    for (const [q, re, dose] of [['Glyburide 3mg', /^Glyburide 3mg/, '3'], ['Salbutamol Co 4', /^Salbutamol Co 4mg/, '4'], ['Lisinopril 2.5', /^Lisinopril 2\.5/, '2.5'], ['Amoxicillin 500', /^Amoxicillin 500mg/, '250'], ['Amoxicillin 500', /^Amoxicillin 500mg/, '1000']] as const) {
      await step(page, 'V45-D', `info: ${q}, dose ${dose} Tablet: notice shown?`, async () => {
        await newMed(q, re, dose, false);
        const t = await text(main);
        return { ok: true, detail: { unit: await chosen(page, 'Unit'), notice: t.match(/[^.?]{0,20}per dose\?/)?.[0] ?? 'none' } };
      });
    }
    // renew + change dose of a stored 500 Tablet order (GET /drug)
    for (const act of [/^Renew Amoxicillin/, /^Change dose/] as const) {
      await step(page, 'V45-D', `stored order "500 Tablet" › ${act.source}: notice (strength read by GET /drug), review not blocked`, async () => {
        drugReads.length = 0;
        await go(page, `/patient/${F.R.uuid}/orders`, /Amoxicillin/);
        if (/Change/.test(act.source)) { await page.getByRole('button', { name: /^(Actions|More actions) for Amoxicillin/ }).first().click(); await page.waitForTimeout(800); }
        await page.getByRole('button', { name: act }).first().click();
        await page.waitForTimeout(4000);
        const where = (await sign.isVisible().catch(() => false)) ? 'review' : 'form';
        const n = await note.count();
        await sh(page, `V45-D-stored-${/Renew/.test(act.source) ? 'renew' : 'change'}`);
        await ax(page, 'V45-D', `stored order ${act.source}`);
        const btn = where === 'review' ? sign : review;
        return { ok: n === 1 && (await btn.isEnabled()), detail: { where, n, drugReads: [...drugReads], t: (await text(main)).slice(0, 400) } };
      });
    }
    await step(page, 'V45-D', 'cosign: nurse request "500 Tablet" › Edit and cosign: notice on the review; Change to 1 Tablet; Cosign not blocked', async () => {
      drugReads.length = 0;
      await go(page, `/cosign/${F.C.pending}`, /Amoxicillin/);
      const t0 = await text(main);
      const onList = await note.count();
      const plain = await page.getByRole('button', { name: 'Cosign', exact: true }).isEnabled().catch(() => null);
      await sh(page, 'V45-D-cosign-request');
      await page.getByRole('button', { name: 'Edit and cosign' }).click();
      await page.waitForTimeout(4000);
      const n = await note.count();
      const btns = await page.getByRole('button', { name: /^(Sign|Cosign)/ }).allInnerTexts();
      const last = page.getByRole('button', { name: /^(Sign|Cosign)/ }).last();
      const en = await last.isEnabled().catch(() => false);
      await sh(page, 'V45-D-cosign-review');
      await ax(page, 'V45-D', 'cosign review');
      if (await one.isVisible().catch(() => false)) await one.click();
      await page.waitForTimeout(1000);
      const t1 = await text(main);
      return { ok: n === 1 && en && /Dose 1 Tablet/.test(t1) && !/5000/.test(t1), detail: { noticeOnRequestScreen: onList, plainCosignEnabled: plain, n, btns, en, drugReads: [...drugReads], t0: t0.slice(0, 250), t1: t1.slice(0, 400) } };
    });
    rec('V45-D', 'nothing was signed, sent or cosigned by the doctor', writes.length === 0, writes);
    // template
    const a = await ctxFor(browser, 'login-super_admin');
    const ap = a.page;
    const name = `ZZ V45 Amoxicillin ${SFX} (synthetic)`;
    let tpl = '';
    ap.on('response', async (r) => { if (/ordertemplates\/orderTemplate/.test(r.url()) && r.request().method() === 'POST') { const j = await r.json().catch(() => null); if (j?.uuid) { tpl = j.uuid; reg('ordertemplate', tpl); } } });
    await step(ap, 'V45-D', 'template form: 500 Tablet shows the notice, still saves (201)', async () => {
      await go(ap, '/settings/order-templates', /Order templates/);
      await ap.getByRole('button', { name: /^(New template|Add the first template)$/ }).first().click();
      const dlg = ap.getByRole('dialog', { name: 'New template' });
      await pick(dlg, /What is it for/, /^Medicine$/);
      await dlg.getByRole('searchbox', { name: 'Search medicines' }).or(dlg.getByLabel('Search medicines')).first().fill('Amoxicillin 500');
      await dlg.getByRole('radio', { name: /^Amoxicillin 500mg/ }).first().click();
      await dlg.getByLabel('Dose', { exact: true }).fill('500');
      await pick(dlg, 'How often', /(Thrice daily|Three times|TID)/i);
      await pick(dlg, 'For how long', /^5 days$/);
      await dlg.getByLabel('Template name').fill(name);
      await ap.waitForTimeout(800);
      const n = await dlg.getByText(/^500 tablets per dose\?$/).count();
      await dlg.getByRole('button', { name: 'Change to 1 Tablet' }).scrollIntoViewIfNeeded();
      await sh(ap, 'V45-D-template-notice');
      await ax(ap, 'V45-D', 'template form with the notice');
      await dlg.getByRole('button', { name: 'Save template' }).click();
      const saved = await ap.getByText(/^Template saved\./).first().waitFor({ timeout: 20_000 }).then(() => true).catch(() => false);
      await ap.waitForTimeout(2500);
      return { ok: n === 1 && saved && (await text(ap.locator('main'))).includes(name), detail: { n, saved, tpl } };
    });
    await step(ap, 'V45-D', 'Edit template: notice on opening; both corrections work there (not saved)', async () => {
      const esc = new RegExp(name.replace(/[()]/g, '.'));
      const res: Record<string, unknown> = {};
      for (const [lbl, dose, unit] of [['Change to 1 Tablet', '1', 'Tablet'], ['Change to 500 Milligram', '500', 'Milligram']] as const) {
        await go(ap, '/settings/order-templates', /Order templates/);
        await ap.getByRole('button', { name: esc }).or(ap.getByRole('link', { name: esc })).first().click();
        await ap.getByRole('button', { name: 'Edit', exact: true }).first().click();
        const dlg = ap.getByRole('dialog', { name: 'Edit template' });
        await dlg.waitFor({ timeout: 10_000 });
        await ap.waitForTimeout(2500);
        const n = await dlg.getByText(/^500 tablets per dose\?$/).count();
        await dlg.getByRole('button', { name: lbl }).click();
        await ap.waitForTimeout(800);
        res[lbl] = { n, dose: await dlg.getByLabel('Dose', { exact: true }).inputValue(), unit: await chosen(dlg, 'Unit'), q: await dlg.getByLabel(/^Quantity/).first().inputValue({ timeout: 2000 }).catch(() => '(none)'), ok: n === 1 && (await dlg.getByLabel('Dose', { exact: true }).inputValue()) === dose && (await chosen(dlg, 'Unit')) === unit };
      }
      return { ok: Object.values(res).every((x: any) => x.ok), detail: res };
    });
    await a.ctx.close();
    await step(page, 'V45-D', 'doctor taps the saved template chip: notice at once; correction; quantity', async () => {
      await go(page, `/patient/${F.N.uuid}/orders/new`);
      await page.getByRole('radio', { name: 'Meds' }).click({ timeout: 45_000 });
      await page.waitForTimeout(2500);
      const search = page.getByRole('searchbox', { name: 'Search medicines' });
      const chip = page.getByRole('button', { name: new RegExp(`ZZ V45 Amoxicillin ${SFX}`) }).or(page.getByRole('radio', { name: new RegExp(`ZZ V45 Amoxicillin ${SFX}`) })).first();
      if (!(await chip.isVisible().catch(() => false))) { await search.fill('Amoxicillin 500'); await page.waitForTimeout(2000); }
      if (!(await chip.isVisible().catch(() => false))) { await page.getByRole('radio', { name: /^Amoxicillin 500mg/ }).first().click(); await page.waitForTimeout(1500); }
      await chip.click();
      await page.waitForTimeout(2500);
      const n = await note.count();
      const q0 = await qty();
      await sh(page, 'V45-D-chip-notice');
      await one.first().click();
      await page.waitForTimeout(1000);
      const t = await text(main);
      return { ok: n === 1 && (await note.count()) === 0, detail: { n, q0, q1: await qty(), t: t.slice(0, 500) } };
    });
    rec('V45-D', 'nothing signed (end)', writes.length === 0, writes);
    if (tpl) {
      const r = await fetch(`${REST}/ordertemplates/orderTemplate/${tpl}?reason=VERIFY45%20cleanup`, { method: 'DELETE', headers: { Authorization: basic('super_admin', personaPassword()) } });
      rec('V45-D', 'synthetic template retired', r.status === 204 || r.status === 200, r.status);
    }
    await s.ctx.close();
  });

  // ------------------------------------------------------------------------------------------------ VF voice flags
  test('VF refused / check wording (mocked gateway reply)', async ({ playwright }) => {
    test.skip(!on('VF'));
    const browser = await playwright.chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
    try {
      const s = await ctxFor(browser, 'login-doctor');
      const page = s.page;
      let reply: any = {};
      await page.route('**/agenticmrs-ai/v1/transcribe', (r) => r.fulfill({ status: 200, json: { engine: 'asr', local: true, check: false, checkReasons: [], refused: false, reason: null, ...reply } }));
      const sent: Array<string> = [];
      page.on('request', (r) => { if (r.method() !== 'GET' && (/\/agenticmrs-ai\/v1\/(?!transcribe)/.test(r.url()) || /\/ws\/rest\/v1\/(encounter|obs)/.test(r.url()))) sent.push(r.url()); });
      const R = { refused: true, reason: 'too_many_words', text: 'invented 120 over 80' };
      const N = { text: 'give aspirin 75 mg', check: true, checkReasons: ['numbers'] };
      const L = { text: 'no cast pain', check: true, checkReasons: ['low_confidence'] };
      const U = { text: 'what is due', check: true, checkReasons: ['unverified'] };
      const P = { text: 'what is waiting' };
      await go(page, `/patient/${F.N.uuid}/summary`);
      await page.getByRole('button', { name: /^Ask the assistant/ }).first().click();
      const dlg = page.getByRole('dialog', { name: /Assistant/ }).last();
      await dlg.waitFor({ timeout: 20_000 });
      await page.waitForTimeout(1500);
      const box = dlg.getByLabel(/^Ask the assistant/).first();
      for (const [k, r, want, val] of [
        ['refused', R, "The words weren't clear enough to use. Nothing was added. Tap the mic to try again, or type.", ''],
        ['numbers', N, 'Check numbers and drug names, then tap Send.', N.text],
        ['low confidence', L, 'Some words were unclear. Check numbers and drug names, then tap Send.', L.text],
        ['unverified', U, 'Speech-to-text could not be checked. Read every word, number and drug name, then tap Send.', U.text],
        ['no flag', P, 'Check the words, then tap Send.', P.text],
      ] as const) {
        await step(page, 'V45-VF', `assistant ${k}: "${want}"; box "${val}"; nothing sent`, async () => {
          reply = r;
          await box.fill('');
          const n = sent.length;
          await dlg.getByRole('button', { name: /^Speak instead of typing$/ }).click();
          await page.waitForTimeout(1500);
          await dlg.getByRole('button', { name: /^Stop recording/ }).click();
          await dlg.getByText(want, { exact: true }).waitFor({ timeout: 15_000 });
          await page.waitForTimeout(500);
          const v = await box.inputValue();
          await sh(page, `V45-VF-assistant-${k.replace(' ', '-')}`);
          if (k !== 'no flag') await ax(page, 'V45-VF', `assistant ${k}`);
          return { ok: v === val && sent.length === n, detail: { v, sent: sent.slice(n) } };
        });
      }
      await go(page, `/patient/${F.N.uuid}/notes/new`);
      const nb = page.getByLabel('A few words', { exact: true });
      for (const [k, r, want, val] of [
        ['refused', R, "The words weren't clear enough to use. Nothing was added. Try again, or type.", ''],
        ['numbers', N, 'Check numbers and drug names before you save.', N.text],
        ['low confidence', L, 'Some words were unclear. Check numbers and drug names before you save.', L.text],
        ['no flag', P, '', P.text],
      ] as const) {
        await step(page, 'V45-VF', `note dictation ${k}: "${want}"; box "${val}"; nothing saved`, async () => {
          reply = r;
          await nb.fill('');
          const n = sent.length;
          await page.getByRole('button', { name: 'Dictate into A few words' }).click();
          await page.waitForTimeout(1500);
          await page.getByRole('button', { name: /^Stop dictation/ }).click();
          if (want) await page.getByText(want, { exact: true }).first().waitFor({ timeout: 15_000 });
          await page.waitForTimeout(1500);
          const v = (await nb.inputValue()).trim();
          const stale = want ? 0 : await page.getByText(/before you save\./).count();
          await sh(page, `V45-VF-note-${k.replace(' ', '-')}`);
          if (want) await ax(page, 'V45-VF', `note ${k}`);
          return { ok: v === val && sent.length === n && stale === 0, detail: { v, stale, sent: sent.slice(n) } };
        });
      }
      await s.ctx.close();
    } finally {
      await browser.close();
    }
  });

  // ------------------------------------------------------------------------------------------------ SM smoke
  test('SM login page, Today, chart, New order, Messages per persona', async ({ browser }) => {
    test.skip(!on('SM'));
    const NEW_ORDER = ['login-doctor', 'login-midlevel', 'login-nurse'];
    for (const login of ['login-doctor', 'login-nurse', 'login-midlevel', 'login-pharmacist', 'login-lab_tech', 'login-clerk', 'login-credentialer', 'login-super_admin']) {
      const s = await ctxFor(browser, login);
      const errs: Array<string> = [];
      s.page.on('pageerror', (e) => errs.push(e.message.slice(0, 200)));
      s.page.on('response', (r) => { if (r.status() >= 500) errs.push(`${r.status()} ${r.url().split('/openmrs/')[1]?.slice(0, 120)}`); });
      for (const [name, p, re] of [...(login === 'login-lab_tech' ? [['Lab', '/lab', /To do/]] : [['Today', '/today', /Today/], ['chart', `/patient/${F.R.uuid}/summary`, /Zzvkfortyfive/]]), ...(NEW_ORDER.includes(login) ? [['New order', `/patient/${F.N.uuid}/orders/new`, /Meds/]] : []), ['Messages', '/messages', /Messages/]] as Array<[string, string, RegExp]>) {
        await step(s.page, 'V45-SM', `${login} ${name}: opens, no error, axe`, async () => {
          errs.length = 0;
          await go(s.page, p, re);
          const t = await text(s.page.locator('main'));
          await sh(s.page, `V45-SM-${login}-${name.replace(' ', '')}`);
          await ax(s.page, 'V45-SM', `${login} ${name}`);
          return { ok: re.test(await text(s.page.locator('body'))) && t.length > 40 && errs.length === 0 && !/didn't load|Something went wrong/i.test(t), detail: { errs, t: t.slice(0, 160) } };
        });
      }
      await s.ctx.close();
    }
  });
});
