/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * ui-tester VERIFY41 (episodes 1.8.2, bundle 450426048f38, roles v12): the new 1.8.2 phone behaviour outside credentialing.
 *  S  SEC-1624: an admin revokes a SYNTHETIC user's sessions (POST accounts/{uuid}/revoke-sessions); the phone shows "Sign in
 *     again" with "You were signed out. Sign in again."; signing in again carries on. The generated user is retired + purged after.
 *  M  SEC-1786: messaging for key holders (persona-therapist <-> test-clinician-a): the key loads from me/messaging-key (no-store),
 *     /session carries no key, a message is sent and received, the unread badge shows and clears, no key is created.
 *  K  the key read fails (request blocked): "Messaging couldn't be set up" + Try again, NO new key is created (no POST
 *     me/userproperty / me/npub), the stored key is unchanged; Try again after unblocking reads it.
 *  D  default location: sign-in form with a saved default goes straight on (GET me/userproperty?key=defaultLocation, no picker,
 *     no write); More › Location change saves ONE key (POST me/userproperty {key, value}); restored after; the key is unchanged.
 * Synthetic only (generated user "test-v41-revoke-*", relay texts "VERIFY41 synthetic …"). Env: V41_ONLY (S,M,K,D), V33_VP, V33_THEME.
 * Rows -> results/v33.jsonl (flows V41-*) via rec(). The key itself is never logged: only its sha256 is compared.
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { LOCATION, REST, SPA, test, type Page } from '../fixtures';
import { CFG, THEME, VP, ax, ctxFor, failed, rec, sh } from './verify33-lib';

const ONLY = (process.env.V41_ONLY ?? '').split(',').filter(Boolean);
const on = (id: string) => !ONLY.length || ONLY.includes(id);
const PW = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '.personas.local'), 'utf8')).password as string;
const basic = (u: string, p = PW) => 'Basic ' + Buffer.from(`${u}:${p}`).toString('base64');
const SAH = { Authorization: basic('super_admin'), Accept: 'application/json' };
const KEY_RE = /\/ws\/rest\/v1\/agenticmrs\/me\/messaging-key/;
const OWN_WRITE_RE = /\/ws\/rest\/v1\/agenticmrs\/me\/(userproperty|npub)(\?|$)/;
const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const words = async (page: Page, sel = 'body') => (await page.locator(sel).first().innerText().catch(() => '')).replace(/\s+/g, ' ');

async function keySha(user: string): Promise<{ status: number; set?: boolean; sha?: string; cache?: string | null }> {
  const r = await fetch(`${REST}/agenticmrs/me/messaging-key`, { headers: { Authorization: basic(user), Accept: 'application/json' } });
  const j: any = await r.json().catch(() => ({}));
  return { status: r.status, set: j.set, sha: typeof j.nsec === 'string' ? sha(j.nsec) : undefined, cache: r.headers.get('cache-control') };
}
async function defaultLoc(user: string) {
  const r = await fetch(`${REST}/agenticmrs/me/userproperty?key=defaultLocation`, { headers: { Authorization: basic(user), Accept: 'application/json' } });
  return ((await r.json().catch(() => ({}))) as any).value ?? null;
}

test.describe(`VERIFY41 1.8.2 phone ${CFG}`, () => {
  test.setTimeout(600_000);

  test('S revoked session: "You were signed out. Sign in again."', async ({ browser }) => {
    test.skip(!on('S'));
    const uname = `test-v41-revoke-${CFG.startsWith('360') ? 'b' : 'a'}`;
    const upw = crypto.randomBytes(12).toString('base64url') + 'Aa1';
    const roles = (await (await fetch(`${REST}/role?v=custom:(uuid,display)&limit=100`, { headers: SAH })).json()) as any;
    const nurse = roles.results.find((x: any) => x.display === 'Organizational: Nurse').uuid;
    const mk = await fetch(`${REST}/user`, { method: 'POST', headers: { ...SAH, 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: uname, password: upw, roles: [nurse], person: { names: [{ givenName: 'Test', familyName: 'Revoke-FortyOne' }], gender: 'F', birthdate: '1982-04-04' } }) });
    const u: any = await mk.json().catch(() => ({}));
    rec('V41-S', `setup: generated user ${uname} (Organizational: Nurse) created`, mk.status === 201, { status: mk.status });
    if (mk.status !== 201) return;
    try {
      const ctx = await browser.newContext({ viewport: { width: VP[0], height: VP[1] }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, locale: 'en-US', colorScheme: THEME });
      await ctx.addInitScript((th) => { try { window.localStorage.setItem('agenticmrs.theme', th); } catch { /* off */ } }, THEME);
      const s0 = await ctx.request.get(`${REST}/session`, { headers: { Authorization: basic(uname, upw) } });
      await ctx.request.post(`${REST}/session`, { data: { sessionLocation: LOCATION } });
      const page = await ctx.newPage();
      const unauth: Array<{ url: string; body: string }> = [];
      page.on('response', async (r) => {
        if (r.status() === 401) unauth.push({ url: r.url().replace(/^.*\/openmrs/, ''), body: (await r.text().catch(() => '')).slice(0, 200) });
      });
      await page.goto(`${SPA}/today`);
      await page.getByRole('heading', { name: 'Today', level: 1 }).waitFor({ timeout: 45_000 });
      await page.waitForTimeout(4000);
      rec('V41-S', 'the generated user is signed in on the phone (Today)', s0.ok() && (await page.getByRole('heading', { name: 'Today', level: 1 }).isVisible()), { session: s0.status() });
      const rv = await fetch(`${REST}/agenticmrs/accounts/${u.uuid}/revoke-sessions`, { method: 'POST', headers: { ...SAH, 'Content-Type': 'application/json' }, body: '{}' });
      rec('V41-S', 'admin: POST accounts/{uuid}/revoke-sessions = 200 / 204', [200, 204].includes(rv.status), { status: rv.status });
      // the next read: open More (any guarded read)
      await page.getByRole('link', { name: 'More', exact: true }).or(page.getByRole('button', { name: 'More', exact: true })).first().click();
      const sheet = page.getByRole('dialog').filter({ hasText: 'You were signed out. Sign in again.' });
      const shown = await sheet.waitFor({ timeout: 30_000 }).then(() => true).catch(() => false);
      const sTxt = (await sheet.innerText().catch(() => '')).replace(/\s+/g, ' ');
      await sh(page, 'V41-revoked-sheet');
      await ax(page, 'V41-S', '"Sign in again" after a revoke');
      const revoked = unauth.find((x) => /agenticmrs\.session\.revoked/.test(x.body));
      rec('V41-S', 'next read = 401 agenticmrs.session.revoked; the "Sign in again" sheet says "You were signed out. Sign in again." over the screen',
        shown && Boolean(revoked) && /Sign in again/.test(sTxt) && !/(Exception|agenticmrs\.session|401)/.test(sTxt), { sTxt: sTxt.slice(0, 300), revoked, unauth: unauth.slice(0, 4) });
      await sheet.getByLabel('Username').fill(uname);
      await sheet.getByLabel('Password', { exact: true }).fill(upw);
      await sheet.getByRole('button', { name: 'Sign in', exact: true }).click();
      const back = await page.getByText('Signed in. You can carry on.').first().waitFor({ timeout: 30_000 }).then(() => true).catch(() => false);
      await page.waitForTimeout(2500);
      const after = await ctx.request.get(`${REST}/session?v=custom:(authenticated,user:(username),sessionLocation:(uuid))`);
      const aj: any = await after.json().catch(() => ({}));
      await sh(page, 'V41-revoked-signed-in');
      rec('V41-S', 'signing in again in the sheet: "Signed in. You can carry on.", session authenticated as the same user, location kept, sheet gone',
        back && aj.authenticated === true && aj.user?.username === uname && aj.sessionLocation?.uuid === LOCATION && !(await sheet.isVisible().catch(() => false)), { back, session: aj });
      await ctx.close();
    } finally {
      await fetch(`${REST}/user/${u.uuid}?reason=VERIFY41%20cleanup`, { method: 'DELETE', headers: SAH });
      const pu = await fetch(`${REST}/user/${u.uuid}?purge=true`, { method: 'DELETE', headers: SAH });
      const pp = await fetch(`${REST}/person/${u.person?.uuid}?purge=true`, { method: 'DELETE', headers: SAH });
      const pv = pp.status === 204 ? pp.status : (await fetch(`${REST}/person/${u.person?.uuid}?reason=VERIFY41%20cleanup`, { method: 'DELETE', headers: SAH })).status;
      rec('V41-S', 'cleanup: generated user purged (or retired), person purged or voided', [204, 404].includes(pu.status) || pu.status < 500, { user: pu.status, person: pp.status, personVoid: pv });
    }
  });

  test('M messages for key holders: key from me/messaging-key, send, receive, unread badge, no new key', async ({ browser }) => {
    test.skip(!on('M'));
    const k0a = await keySha('persona-therapist');
    const k0b = await keySha('test-clinician-a');
    rec('V41-M', 'both logins hold a key: me/messaging-key 200 set true, Cache-Control no-store', k0a.status === 200 && k0a.set === true && Boolean(k0a.sha) && /no-store/.test(k0a.cache ?? '') && k0b.status === 200 && k0b.set === true,
      { a: { status: k0a.status, set: k0a.set, cache: k0a.cache }, b: { status: k0b.status, set: k0b.set } });
    const A = await ctxFor(browser, 'therapist');
    const B = await ctxFor(browser, 'clinicianA');
    const watch = (p: Page) => {
      const w = { keyReads: [] as Array<{ status?: number; cache?: string }>, ownWrites: [] as Array<string>, sessionLeak: 0 };
      p.on('request', (r) => { if (OWN_WRITE_RE.test(r.url()) && r.method() !== 'GET') w.ownWrites.push(`${r.method()} ${r.url().replace(/^.*\/openmrs/, '')}`); });
      p.on('response', async (r) => {
        if (KEY_RE.test(r.url())) w.keyReads.push({ status: r.status(), cache: r.headers()['cache-control'] });
        if (/\/ws\/rest\/v1\/(session|user)(\?|\/|$)/.test(r.url())) {
          const t = await r.text().catch(() => '');
          if (/nostr\.nsec|nsec1/.test(t)) w.sessionLeak++;
        }
      });
      return w;
    };
    const wa = watch(A.page);
    const wb = watch(B.page);
    // B waits on Today (the shell's relay connector reads the key after ~3 s + idle)
    await B.page.goto(`${SPA}/today`);
    await B.page.getByRole('heading', { name: 'Today', level: 1 }).waitFor({ timeout: 45_000 });
    // the badge count BEFORE the test message (a fresh phone counts older relay texts as unread too)
    const badgeCount = async () => {
      const n = await B.page.getByRole('button', { name: /^Menu, \d+ unread messages?$/ }).first().getAttribute('aria-label', { timeout: 1500 }).catch(() => null);
      return n ? Number(n.match(/\d+/)![0]) : 0;
    };
    await B.page.waitForTimeout(9000);
    let n0 = await badgeCount();
    await B.page.waitForTimeout(3000);
    n0 = Math.max(n0, await badgeCount());
    await A.page.goto(`${SPA}/messages`);
    const fab = A.page.getByRole('button', { name: 'New message' }).first();
    const ready = await fab.waitFor({ timeout: 40_000 }).then(() => true).catch(() => false);
    await A.page.getByText('Connecting to messages…').waitFor({ state: 'hidden', timeout: 30_000 }).catch(() => undefined);
    await sh(A.page, 'V41-messages-inbox');
    await ax(A.page, 'V41-M', 'Messages inbox (key holder)');
    rec('V41-M', 'therapist: Messages ready (New message), key read from me/messaging-key 200 no-store, no "couldn\'t be set up"',
      ready && wa.keyReads.some((x) => x.status === 200 && /no-store/.test(x.cache ?? '')) && !(await A.page.getByText("Messaging couldn't be set up for your account.").isVisible().catch(() => false)), { keyReads: wa.keyReads });
    const text = `VERIFY41 synthetic test message ${CFG} ${Date.now().toString(36)}`;
    await fab.click();
    const picker = A.page.getByRole('dialog').filter({ hasText: 'Choose a colleague' });
    await picker.waitFor({ timeout: 15_000 });
    await picker.getByLabel('Search colleagues').fill('DEV-PERSONA-CLINICIANA');
    await picker.getByRole('button', { name: /Test Clinician A/ }).first().click();
    const box = A.page.getByLabel('Message to Test Clinician A');
    await box.waitFor({ timeout: 20_000 });
    await box.fill(text);
    const send = A.page.getByRole('button', { name: 'Send', exact: true });
    await send.waitFor({ timeout: 20_000 });
    await A.page.waitForFunction(() => { const b = [...document.querySelectorAll('button[aria-label="Send"]')] as HTMLButtonElement[]; return b.some((x) => !x.disabled); }, undefined, { timeout: 30_000 }).catch(() => undefined);
    await send.click();
    const bubble = A.page.getByRole('list', { name: 'Conversation with Test Clinician A' }).getByText(text);
    const sentOk = await bubble.waitFor({ timeout: 20_000 }).then(() => true).catch(() => false);
    const notSent = await A.page.getByText('Not sent. Your text is kept. Try again.').isVisible().catch(() => false);
    await sh(A.page, 'V41-messages-sent');
    await ax(A.page, 'V41-M', 'thread after Send');
    rec('V41-M', 'therapist → Test Clinician A: the text shows in the thread, no "Not sent"', sentOk && !notSent, { notSent });
    // B: unread badge on the menu, then the thread
    const want = `Menu, ${n0 + 1} unread message${n0 + 1 === 1 ? '' : 's'}`;
    const badge = await B.page.getByRole('button', { name: want, exact: true }).first().waitFor({ timeout: 45_000 }).then(() => true).catch(() => false);
    const badgeName = await B.page.getByRole('button', { name: /^Menu, \d+ unread/ }).first().getAttribute('aria-label').catch(() => null);
    await sh(B.page, 'V41-messages-badge');
    rec('V41-M', `Test Clinician A (on Today): the menu badge goes up by one ("${want}"; before: ${n0})`, badge, { badgeName, n0, keyReads: wb.keyReads });
    await B.page.goto(`${SPA}/messages`);
    const row = B.page.getByRole('button', { name: /Test Therapist Persona, \d+ unread/ }).first();
    const rowOk = await row.waitFor({ timeout: 40_000 }).then(() => true).catch(() => false);
    const rowName = rowOk ? await row.getAttribute('aria-label') : '';
    await sh(B.page, 'V41-messages-inbox-unread');
    await ax(B.page, 'V41-M', 'inbox with an unread thread');
    rec('V41-M', 'Test Clinician A inbox: the thread from Test Therapist Persona with "N unread" and the new text as preview', rowOk && (rowName ?? '').includes(text), { rowName });
    if (rowOk) await row.click();
    const got = await B.page.getByRole('list', { name: 'Conversation with Test Therapist Persona' }).getByText(text).waitFor({ timeout: 20_000 }).then(() => true).catch(() => false);
    const reply = `VERIFY41 synthetic reply ${CFG} ${Date.now().toString(36)}`;
    const boxB = B.page.getByLabel('Message to Test Therapist Persona');
    await boxB.fill(reply);
    await B.page.waitForFunction(() => { const b = [...document.querySelectorAll('button[aria-label="Send"]')] as HTMLButtonElement[]; return b.some((x) => !x.disabled); }, undefined, { timeout: 30_000 }).catch(() => undefined);
    await B.page.getByRole('button', { name: 'Send', exact: true }).click();
    await B.page.waitForTimeout(2500);
    await B.page.goto(`${SPA}/today`);
    await B.page.getByRole('heading', { name: 'Today', level: 1 }).waitFor({ timeout: 45_000 });
    await B.page.waitForTimeout(9000);
    const n2 = await badgeCount();
    const threadUnread = Number(((rowName ?? '').match(/, (\d+) unread/) ?? [])[1] ?? 0);
    rec('V41-M', `received in the thread; after reading it the badge drops by that thread's unread count (${n0} + 1 - ${threadUnread})`, got && threadUnread >= 1 && n2 === n0 + 1 - threadUnread, { got, n0, threadUnread, after: n2 });
    const gotA = await A.page.getByRole('list', { name: 'Conversation with Test Clinician A' }).getByText(reply).waitFor({ timeout: 30_000 }).then(() => true).catch(() => false);
    await sh(A.page, 'V41-messages-reply');
    rec('V41-M', 'the reply reaches the therapist\'s open thread', gotA);
    const k1a = await keySha('persona-therapist');
    const k1b = await keySha('test-clinician-a');
    rec('V41-M', 'no key created or changed: no POST me/userproperty / me/npub from either phone, both stored keys unchanged (sha256), no key in any /session or /user reply',
      wa.ownWrites.length === 0 && wb.ownWrites.length === 0 && k1a.sha === k0a.sha && k1b.sha === k0b.sha && wa.sessionLeak === 0 && wb.sessionLeak === 0,
      { ownWrites: [...wa.ownWrites, ...wb.ownWrites], sameA: k1a.sha === k0a.sha, sameB: k1b.sha === k0b.sha, leak: wa.sessionLeak + wb.sessionLeak });
    await A.ctx.close();
    await B.ctx.close();
  });

  test('K key read fails: no new key is made', async ({ browser }) => {
    test.skip(!on('K'));
    const k0 = await keySha('persona-therapist');
    const A = await ctxFor(browser, 'therapist');
    const ownWrites: Array<string> = [];
    let blocked = 0;
    A.page.on('request', (r) => { if (OWN_WRITE_RE.test(r.url()) && r.method() !== 'GET') ownWrites.push(`${r.method()} ${r.url().replace(/^.*\/openmrs/, '')}`); });
    await A.page.route(KEY_RE, (r) => { blocked++; return r.abort('failed'); });
    await A.page.goto(`${SPA}/messages`);
    const fail = A.page.getByText("Messaging couldn't be set up for your account.");
    const shown = await fail.waitFor({ timeout: 40_000 }).then(() => true).catch(() => false);
    await A.page.waitForTimeout(8000); // the shell connector's own read too (3 s + idle)
    const fab = await A.page.getByRole('button', { name: 'New message' }).count();
    await sh(A.page, 'V41-messages-key-read-failed');
    await ax(A.page, 'V41-K', 'Messages, key read failed');
    const k1 = await keySha('persona-therapist');
    rec('V41-K', 'key read blocked: "Messaging couldn\'t be set up for your account." + Try again, no New message, NO POST me/userproperty or me/npub, stored key unchanged',
      shown && blocked >= 1 && fab === 0 && ownWrites.length === 0 && k1.sha === k0.sha && (await A.page.getByRole('button', { name: 'Try again' }).count()) > 0, { blocked, fab, ownWrites, same: k1.sha === k0.sha });
    await A.page.unroute(KEY_RE);
    await A.page.getByRole('button', { name: 'Try again' }).first().click();
    const ready = await A.page.getByRole('button', { name: 'New message' }).first().waitFor({ timeout: 40_000 }).then(() => true).catch(() => false);
    await A.page.waitForTimeout(3000);
    const k2 = await keySha('persona-therapist');
    await sh(A.page, 'V41-messages-key-retry');
    rec('V41-K', 'Try again after unblocking reads the key: Messages ready, still no write, key unchanged', ready && ownWrites.length === 0 && k2.sha === k0.sha, { ready, ownWrites });
    await A.ctx.close();
  });

  test('D default location: remembered at sign-in, More › Location saves one key', async ({ browser }) => {
    test.skip(!on('D'));
    const user = 'persona-therapist';
    const d0 = await defaultLoc(user);
    const k0 = await keySha(user);
    const ctx = await browser.newContext({ viewport: { width: VP[0], height: VP[1] }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, locale: 'en-US', colorScheme: THEME });
    await ctx.addInitScript((th) => { try { window.localStorage.setItem('agenticmrs.theme', th); } catch { /* off */ } }, THEME);
    const page = await ctx.newPage();
    const reqs: Array<{ m: string; url: string; body?: string; status?: number }> = [];
    page.on('request', (r) => { if (/\/agenticmrs\/me\/userproperty/.test(r.url())) reqs.push({ m: r.method(), url: r.url().replace(/^.*\/openmrs/, ''), body: r.postData() ?? undefined }); });
    page.on('response', (r) => { if (/\/agenticmrs\/me\/userproperty/.test(r.url())) { const x = [...reqs].reverse().find((q) => !q.status && r.url().endsWith(q.url.split('/openmrs').pop()!)); if (x) x.status = r.status(); } });
    let where = 0;
    page.on('framenavigated', () => undefined);
    await page.goto(`${SPA}/login`);
    await page.getByLabel('Username').fill(user);
    await page.getByLabel('Password', { exact: true }).fill(PW);
    await page.getByRole('button', { name: 'Sign in' }).click();
    const today = page.getByRole('heading', { name: 'Today', level: 1 });
    const t0 = Date.now();
    while (Date.now() - t0 < 40_000) {
      if (await page.getByRole('heading', { name: 'Where are you working?' }).isVisible().catch(() => false)) where++;
      if (await today.isVisible().catch(() => false)) break;
      await page.waitForTimeout(150);
    }
    const sess: any = await (await ctx.request.get(`${REST}/session?v=custom:(sessionLocation:(uuid,display))`)).json().catch(() => ({}));
    await sh(page, 'V41-login-default');
    rec('V41-D', `sign-in with a saved default (${d0?.slice(0, 8)}): straight to Today, no location picker tap, GET me/userproperty?key=defaultLocation 200, nothing written`,
      (await today.isVisible()) && sess.sessionLocation?.uuid === d0 && reqs.some((q) => q.m === 'GET' && /key=defaultLocation/.test(q.url) && q.status === 200) && !reqs.some((q) => q.m === 'POST'),
      { location: sess.sessionLocation, reqs, pickerSeenPolls: where });
    // More › Location: Mobile Clinic, then back
    await page.goto(`${SPA}/more`);
    const trigger = page.locator('button[aria-expanded]').filter({ hasText: /Outpatient Clinic|Mobile Clinic/ }).first();
    await trigger.waitFor({ timeout: 30_000 });
    const n0 = reqs.length;
    await trigger.click();
    await page.getByRole('button', { name: 'Mobile Clinic', exact: true }).first().click();
    const t1 = await page.getByText('Location changed to Mobile Clinic.').first().waitFor({ timeout: 15_000 }).then(() => true).catch(() => false);
    await page.waitForTimeout(1500);
    const d1 = await defaultLoc(user);
    const posts = reqs.slice(n0).filter((q) => q.m === 'POST');
    let bodyOk = false;
    try {
      const b = JSON.parse(posts[0]?.body ?? '{}');
      bodyOk = Object.keys(b).sort().join(',') === 'key,value' && b.key === 'defaultLocation' && b.value === d1;
    } catch { bodyOk = false; }
    await sh(page, 'V41-more-location');
    await ax(page, 'V41-D', 'More after a location change');
    rec('V41-D', 'More › Location › Mobile Clinic: toast, ONE POST me/userproperty {key: defaultLocation, value} 200 (no map), stored default = Mobile Clinic',
      t1 && posts.length === 1 && posts[0].status === 200 && bodyOk && d1 !== d0 && Boolean(d1), { posts, d1 });
    await trigger.click();
    await page.getByRole('button', { name: 'Outpatient Clinic', exact: true }).first().click();
    await page.getByText('Location changed to Outpatient Clinic.').first().waitFor({ timeout: 15_000 }).catch(() => undefined);
    await page.waitForTimeout(1500);
    const d2 = await defaultLoc(user);
    const k1 = await keySha(user);
    rec('V41-D', 'changed back: default restored to the original, the messaging key unchanged (sha256)', d2 === d0 && k1.sha === k0.sha, { restored: d2 === d0 });
    await ctx.close();
  });

  test.afterAll(() => {
    console.log(`VERIFY41 new-behaviour failures: ${failed()}`);
  });
});
