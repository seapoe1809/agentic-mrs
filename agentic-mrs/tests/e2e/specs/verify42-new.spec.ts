/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * ui-tester VERIFY42 (episodes 1.8.4, bundle 6e3baafcca57, roles v12, ai-gateway 2 s session cache, gateway auth_request
 * pre-checks). Base: verify41-new.spec.ts.
 *  R  revocation: a generated SYNTHETIC user is MOVED (roles changed) then RETIRED by super_admin; after each the phone's next
 *     read is 401 agenticmrs.session.revoked at once, the "Sign in again" sheet shows, and the ai-gateway refuses the same
 *     cookie within 2 s (GET /agenticmrs-ai/v1/status, the cached path; /v1/settings polled too). Move: sign in again works.
 *     Retire: sign in again fails (wording recorded). Cleanup: user retired, person voided (never purged).
 *  U  revoked upload: a generated user with Organizational: System Administrator (View + Manage Credentials) on a staff page;
 *     its sessions are revoked; "Upload letter" posts the file: the gateway pre-check answers 401 {"error":"unauthenticated"}
 *     (nginx, not the module) and the phone must show the "Sign in again" sheet; the wording is recorded. Fixture:
 *     verify42_data.py upfx <tag> (V42_UTAG).
 *  M  messages for the 3 rotated logins (admin, clerk, persona-therapist) with test-clinician-a, both ways: send, receive, badge,
 *     no key in /session or /user replies (the key value is only compared in memory / by sha256, never logged), no new key
 *     created (no POST me/userproperty / me/npub, stored keys' sha256 unchanged).
 * Env: V42_ONLY (R,U,M), V42_UTAG, V33_VP, V33_THEME. Rows -> results/v33.jsonl (flows V42-*) via rec().
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { BASE, LOCATION, REST, RUN_OUT, SPA, credentials, test, type BrowserContext, type Page } from '../fixtures';
import { CFG, THEME, VP, ax, ctxFor, failed, rec, sh } from './verify33-lib';

const ONLY = (process.env.V42_ONLY ?? '').split(',').filter(Boolean);
const on = (id: string) => !ONLY.length || ONLY.includes(id);
const PW = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '.personas.local'), 'utf8')).password as string;
const basic = (u: string, p = PW) => 'Basic ' + Buffer.from(`${u}:${p}`).toString('base64');
const SAH = { Authorization: basic('super_admin'), Accept: 'application/json' };
const AI = `${BASE}/agenticmrs-ai/v1`;
const KEY_RE = /\/ws\/rest\/v1\/agenticmrs\/me\/messaging-key/;
const OWN_WRITE_RE = /\/ws\/rest\/v1\/agenticmrs\/me\/(userproperty|npub)(\?|$)/;
const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const SIZE = `${CFG.startsWith("360") ? "b" : "a"}${Date.now().toString(36).slice(-4)}`;

async function roleUuid(display: string) {
  const roles = (await (await fetch(`${REST}/role?v=custom:(uuid,display)&limit=100`, { headers: SAH })).json()) as any;
  return roles.results.find((x: any) => x.display === display)?.uuid as string;
}
async function makeUser(uname: string, role: string, family: string) {
  const upw = crypto.randomBytes(12).toString('base64url') + 'Aa1';
  const mk = await fetch(`${REST}/user`, { method: 'POST', headers: { ...SAH, 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: uname, password: upw, roles: [await roleUuid(role)], person: { names: [{ givenName: 'Test', familyName: family }], gender: 'F', birthdate: '1982-04-04' } }) });
  const u: any = await mk.json().catch(() => ({}));
  return { status: mk.status, uuid: u.uuid as string, person: u.person?.uuid as string, upw };
}
async function retireAndVoid(u: { uuid: string; person: string }) {
  const ru = await fetch(`${REST}/user/${u.uuid}?reason=VERIFY42%20cleanup`, { method: 'DELETE', headers: SAH });
  const chk: any = await (await fetch(`${REST}/user/${u.uuid}?v=custom:(retired)`, { headers: SAH })).json().catch(() => ({}));
  const vp = await fetch(`${REST}/person/${u.person}?reason=VERIFY42%20cleanup`, { method: 'DELETE', headers: SAH });
  return { retire: ru.status, retired: chk.retired, personVoid: vp.status };
}
async function phoneCtx(browser: any) {
  const ctx: BrowserContext = await browser.newContext({ viewport: { width: VP[0], height: VP[1] }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, locale: 'en-US', colorScheme: THEME });
  await ctx.addInitScript((th) => { try { window.localStorage.setItem('agenticmrs.theme', th); } catch { /* off */ } }, THEME);
  return ctx;
}
async function signInCtx(ctx: BrowserContext, uname: string, upw: string) {
  const s = await ctx.request.get(`${REST}/session`, { headers: { Authorization: basic(uname, upw) } });
  await ctx.request.post(`${REST}/session`, { data: { sessionLocation: LOCATION } });
  return s.status();
}
/** Polls the phone read + the two ai-gateway reads with the context's cookie until refused; ms after t0 for each. */
async function refusedWithin(ctx: BrowserContext, t0: number, maxMs = 6000, withRest = true) {
  const out: { rest?: number; restStatus?: number; restCode?: string; status?: number; settings?: number; polls: number; trail: Array<string> } = { polls: 0, trail: [] };
  if (!withRest) out.rest = -1;
  while (Date.now() - t0 < maxMs && (out.rest === undefined || out.status === undefined || out.settings === undefined)) {
    out.polls++;
    const [a, b, c] = await Promise.all([
      out.rest === undefined ? ctx.request.get(`${REST}/agenticmrs/pendingorder`) : null,
      out.status === undefined ? ctx.request.get(`${AI}/status`) : null,
      out.settings === undefined ? ctx.request.get(`${AI}/settings`) : null,
    ]);
    const ms = Date.now() - t0;
    if (a) {
      out.trail.push(`${ms} rest ${a.status()}`);
      if (a.status() === 401) { out.rest = ms; out.restStatus = 401; out.restCode = ((await a.text().catch(() => '')).match(/agenticmrs\.session\.[a-z]+/) ?? [''])[0]; }
    }
    if (b) { out.trail.push(`${ms} ai/status ${b.status()}`); if (b.status() === 401) out.status = ms; }
    if (c) { out.trail.push(`${ms} ai/settings ${c.status()}`); if (c.status() === 401) out.settings = ms; }
    await new Promise((r) => setTimeout(r, 100));
  }
  out.trail = out.trail.slice(0, 30);
  return out;
}

test.describe(`VERIFY42 1.8.4 phone ${CFG}`, () => {
  test.setTimeout(900_000);

  test('R revocation: move then retire a generated user: phone read 401 at once, ai-gateway refused within 2 s', async ({ browser }) => {
    test.skip(!on('R'));
    const uname = `test-v42-revoke-${SIZE}`;
    const u = await makeUser(uname, 'Organizational: Nurse', 'Revoke-FortyTwo');
    rec('V42-R', `setup: generated user ${uname} (Organizational: Nurse) created`, u.status === 201, { status: u.status });
    if (u.status !== 201) return;
    try {
      const ctx = await phoneCtx(browser);
      const s0 = await signInCtx(ctx, uname, u.upw);
      const page = await ctx.newPage();
      const unauth: Array<{ url: string; body: string; at: number }> = [];
      page.on('response', async (r) => {
        if (r.status() === 401) unauth.push({ url: r.url().replace(/^.*\/openmrs/, ''), body: (await r.text().catch(() => '')).slice(0, 160), at: Date.now() });
      });
      await page.goto(`${SPA}/today`);
      await page.getByRole('heading', { name: 'Today', level: 1 }).waitFor({ timeout: 45_000 });
      await page.waitForTimeout(3000);
      const ai0 = (await ctx.request.get(`${AI}/status`)).status();
      rec('V42-R', 'signed in on the phone (Today); ai-gateway /v1/status = 200 with the cookie', s0 === 200 && ai0 === 200, { s0, ai0 });

      // ---- move (roles change)
      const pharm = await roleUuid('Organizational: Pharmacist');
      const t0 = Date.now();
      const mv = await fetch(`${REST}/user/${u.uuid}`, { method: 'POST', headers: { ...SAH, 'Content-Type': 'application/json' }, body: JSON.stringify({ roles: [pharm] }) });
      const tm = Date.now();
      const n401 = unauth.length;
      const aiPoll = refusedWithin(ctx, tm, 6000, false);
      await page.getByRole('link', { name: 'More', exact: true }).or(page.getByRole('button', { name: 'More', exact: true })).first().click();
      const sheet = page.getByRole('dialog').filter({ hasText: /Sign in again/ });
      const shown = await sheet.waitFor({ timeout: 30_000 }).then(() => true).catch(() => false);
      const w1 = await aiPoll;
      const first = unauth.slice(n401).find((x) => /\/ws\/rest\//.test(x.url));
      w1.rest = first ? first.at - tm : undefined;
      w1.restStatus = first ? 401 : undefined;
      w1.restCode = ((first?.body ?? '').match(/agenticmrs\.session\.[a-z]+/) ?? [''])[0];
      rec('V42-R', `move: POST /user/{uuid} roles = Organizational: Pharmacist ${mv.status}; the phone's next read (More) = 401 ${w1.restCode} at once (${w1.rest} ms after the reply)`,
        mv.status === 200 && w1.restStatus === 401 && w1.restCode === 'agenticmrs.session.revoked' && (w1.rest ?? 9999) < 3000, { mv: mv.status, w1, first, sinceMoveSent: Date.now() - t0 });
      rec('V42-R', `move: ai-gateway refuses the cookie within 2 s (/v1/status ${w1.status} ms, /v1/settings ${w1.settings} ms)`,
        (w1.status ?? 9999) <= 2000 && (w1.settings ?? 9999) <= 2000, { status: w1.status, settings: w1.settings, polls: w1.polls });
      const sTxt = (await sheet.innerText().catch(() => '')).replace(/\s+/g, ' ');
      await sh(page, 'V42-R-moved-sheet');
      await ax(page, 'V42-R', '"Sign in again" after a move');
      rec('V42-R', 'move: the phone shows "Sign in again" with "You were signed out. Sign in again.", no raw code',
        shown && sTxt.includes('You were signed out. Sign in again.') && !/(Exception|agenticmrs\.session|401|unauthenticated)/.test(sTxt), { sTxt: sTxt.slice(0, 300) });
      await sheet.getByLabel('Username').fill(uname);
      await sheet.getByLabel('Password', { exact: true }).fill(u.upw);
      await sheet.getByRole('button', { name: 'Sign in', exact: true }).click();
      const back = await page.getByText('Signed in. You can carry on.').first().waitFor({ timeout: 30_000 }).then(() => true).catch(() => false);
      await page.waitForTimeout(2500);
      const aj: any = await (await ctx.request.get(`${REST}/session?v=custom:(authenticated,user:(username,roles:(display)))`)).json().catch(() => ({}));
      const ai1 = (await ctx.request.get(`${AI}/status`)).status();
      await sh(page, 'V42-R-moved-signed-in');
      rec('V42-R', 'move: signing in again works ("Signed in. You can carry on."), now Organizational: Pharmacist, ai-gateway 200 again',
        back && aj.authenticated === true && (aj.user?.roles ?? []).some((r: any) => r.display === 'Organizational: Pharmacist') && ai1 === 200, { back, roles: (aj.user?.roles ?? []).map((r: any) => r.display), ai1 });

      // ---- retire
      const t1 = Date.now();
      const rt = await fetch(`${REST}/user/${u.uuid}?reason=VERIFY42%20retire%20test`, { method: 'DELETE', headers: SAH });
      const w2 = await refusedWithin(ctx, Date.now());
      rec('V42-R', `retire: DELETE /user/{uuid}?reason= ${rt.status}; next read 401 ${w2.restCode} at once (${w2.rest} ms after the reply)`,
        rt.status === 204 && w2.restStatus === 401 && w2.restCode === 'agenticmrs.session.revoked' && (w2.rest ?? 9999) < 1000, { rt: rt.status, w2, sinceRetireSent: Date.now() - t1 });
      rec('V42-R', `retire: ai-gateway refuses the cookie within 2 s (/v1/status ${w2.status} ms, /v1/settings ${w2.settings} ms)`,
        (w2.status ?? 9999) <= 2000 && (w2.settings ?? 9999) <= 2000, { status: w2.status, settings: w2.settings, polls: w2.polls });
      await page.goto(`${SPA}/today`).catch(() => undefined);
      await page.waitForTimeout(3000);
      const login = page.getByRole('heading', { name: /Sign in/ });
      const sheet2 = page.getByRole('dialog').filter({ hasText: /Sign in again/ });
      const where = (await sheet2.isVisible().catch(() => false)) ? 'sheet' : (await login.first().isVisible().catch(() => false)) ? 'sign-in page' : 'other';
      await sh(page, 'V42-R-retired');
      const form = where === 'sheet' ? sheet2 : page;
      let failTxt = '';
      if (where !== 'other') {
        await form.getByLabel('Username').fill(uname);
        await form.getByLabel('Password', { exact: true }).fill(u.upw);
        await form.getByRole('button', { name: 'Sign in', exact: true }).click();
        await page.waitForTimeout(4000);
        failTxt = (await page.locator('[role="alert"], [aria-live]').allInnerTexts().catch(() => [])).join(' | ').replace(/\s+/g, ' ').trim();
      }
      const aj2: any = await (await ctx.request.get(`${REST}/session`)).json().catch(() => ({}));
      await sh(page, 'V42-R-retired-signin-refused');
      await ax(page, 'V42-R', 'sign-in refused after retire');
      rec('V42-R', `retire: the phone asks to sign in (${where}); signing in again is refused, in words ("${failTxt.slice(0, 120)}"), still not authenticated`,
        where !== 'other' && aj2.authenticated !== true && failTxt.length > 0 && !/(Exception|401|unauthenticated|agenticmrs\.)/.test(failTxt), { where, failTxt: failTxt.slice(0, 300), unauth: unauth.slice(-4) });
      await ctx.close();
    } finally {
      const c = await retireAndVoid(u);
      rec('V42-R', 'cleanup: generated user retired (not purged), person voided', c.retired === true && c.personVoid === 204, c);
    }
  });

  test('U revoked session: an upload refused by the gateway pre-check shows the sign-in sheet', async ({ browser }) => {
    test.skip(!on('U'));
    const F = JSON.parse(fs.readFileSync(path.join(RUN_OUT, `v40-${process.env.V42_UTAG ?? `u${VP[0]}`}.json`), 'utf8'));
    const X = F.X as { provider: string; name: string };
    const uname = `test-v42-upload-${SIZE}`;
    const u = await makeUser(uname, 'Organizational: System Administrator', 'Upload-FortyTwo');
    rec('V42-U', `setup: generated user ${uname} (Organizational: System Administrator: View + Manage Credentials) created`, u.status === 201, { status: u.status });
    if (u.status !== 201) return;
    try {
      const ctx = await phoneCtx(browser);
      await signInCtx(ctx, uname, u.upw);
      const page = await ctx.newPage();
      const resp: Array<{ m: string; url: string; status: number; body: string }> = [];
      page.on('response', async (r) => {
        if (/\/credentialing\/|\/session/.test(r.url()) && (r.request().method() !== 'GET' || r.status() === 401)) {
          resp.push({ m: r.request().method(), url: r.url().replace(/^.*\/openmrs/, ''), status: r.status(), body: (await r.text().catch(() => '')).slice(0, 120) });
        }
      });
      await page.goto(`${SPA}/settings/credentialing/${X.provider}`);
      const up = page.getByRole('button', { name: 'Upload letter from Test Referee-FortyTwo' });
      await up.waitFor({ timeout: 45_000 });
      await page.waitForTimeout(2000);
      await sh(page, 'V42-U-before');
      const rv = await fetch(`${REST}/agenticmrs/accounts/${u.uuid}/revoke-sessions`, { method: 'POST', headers: { ...SAH, 'Content-Type': 'application/json' }, body: '{}' });
      const n0 = resp.length;
      const fc = page.waitForEvent('filechooser', { timeout: 10_000 });
      await up.click();
      await (await fc).setFiles(path.join(RUN_OUT, 'cred-docs', 'letter.pdf'));
      const sheet = page.getByRole('dialog').filter({ hasText: /Sign in again/ });
      const shown = await sheet.waitFor({ timeout: 30_000 }).then(() => true).catch(() => false);
      await page.waitForTimeout(1500);
      const sTxt = (await sheet.innerText().catch(() => '')).replace(/\s+/g, ' ');
      const inline = (await page.locator('[role="alert"], [aria-live="assertive"], [aria-live="polite"]').allInnerTexts().catch(() => [])).join(' | ').replace(/\s+/g, ' ').trim();
      await sh(page, 'V42-U-revoked-upload');
      await ax(page, 'V42-U', 'revoked upload');
      const after = resp.slice(n0);
      const upload = after.find((x) => x.m === 'POST' && /\/credentialing\/document/.test(x.url));
      const ref: any = await (await fetch(`${REST}/agenticmrs/credentialing/reference?provider=${X.provider}`, { headers: SAH })).json().catch(() => ({}));
      rec('V42-U', `revoke-sessions ${rv.status}; the upload POST = gateway 401 {"error":"unauthenticated"}; nothing stored (reference still not received, no document)`,
        [200, 204].includes(rv.status) && upload?.status === 401 && /"unauthenticated"/.test(upload?.body ?? '') && (ref.results?.[0]?.documents ?? []).length === 0 && ref.results?.[0]?.status !== 'received',
        { rv: rv.status, after, refStatus: ref.results?.[0]?.status });
      rec('V42-U', `the phone shows the "Sign in again" sheet (wording: "${sTxt.slice(0, 160)}"), no raw "unauthenticated" / 401 / JSON on screen`,
        shown && !/(unauthenticated|\b401\b|[{}]|Exception)/.test(sTxt + ' ' + inline), { sTxt: sTxt.slice(0, 400), inline: inline.slice(0, 400) });
      if (shown) {
        await sheet.getByLabel('Username').fill(uname);
        await sheet.getByLabel('Password', { exact: true }).fill(u.upw);
        await sheet.getByRole('button', { name: 'Sign in', exact: true }).click();
        const back = await page.getByText(/^Signed in\. (You can carry on\.|Tap Save again\.|Pick the file again to upload it\.)/) /* VERIFY44: BUG-0385 upload wording */.first().waitFor({ timeout: 30_000 }).then(() => true).catch(() => false);
        const backTxt = back ? (await page.getByText(/^Signed in\./).first().innerText().catch(() => '')) : '';
        rec('V42-U', `signing in again in the sheet: "${backTxt}"`, back, { backTxt });
        await page.waitForTimeout(2000);
        const fc2 = page.waitForEvent('filechooser', { timeout: 10_000 });
        await up.click();
        await (await fc2).setFiles(path.join(RUN_OUT, 'cred-docs', 'letter.pdf'));
        const saved = await page.getByText('Letter saved. Marked as received.').first().waitFor({ timeout: 20_000 }).then(() => true).catch(() => false);
        await page.waitForTimeout(1500);
        const ref2: any = await (await fetch(`${REST}/agenticmrs/credentialing/reference?provider=${X.provider}`, { headers: SAH })).json().catch(() => ({}));
        await sh(page, 'V42-U-after-signin');
        rec('V42-U', 'after signing in again, the same Upload letter works: "Letter saved. Marked as received.", 1 document, received',
          saved && (ref2.results?.[0]?.documents ?? []).length === 1 && ref2.results?.[0]?.status === 'received', { back, saved, status: ref2.results?.[0]?.status });
      }
      await ctx.close();
    } finally {
      const c = await retireAndVoid(u);
      rec('V42-U', 'cleanup: generated user retired (not purged), person voided', c.retired === true && c.personVoid === 204, c);
    }
  });

  test('M messages: admin, clerk, persona-therapist (rotated keys) <-> test-clinician-a, both ways', async ({ browser }) => {
    test.skip(!on('M'));
    const logins: Array<[string, string]> = [['admin', 'admin'], ['login-clerk', 'clerk'], ['therapist', 'persona-therapist'], ['clinicianA', 'test-clinician-a']];
    const keys: Record<string, { status: number; set?: boolean; sha?: string; cache?: string | null; leak?: boolean }> = {};
    const secret: Record<string, string> = {}; // in memory only, never logged
    for (const [key, user] of logins) {
      const c = credentials(key);
      const h = { Authorization: basic(c.user, c.pass), Accept: 'application/json' };
      const r = await fetch(`${REST}/agenticmrs/me/messaging-key`, { headers: h });
      const j: any = await r.json().catch(() => ({}));
      if (typeof j.nsec === 'string') secret[user] = j.nsec;
      const sess = await (await fetch(`${REST}/session?v=full`, { headers: h })).text();
      const me: any = JSON.parse(sess);
      const usr = me.user?.uuid ? await (await fetch(`${REST}/user/${me.user.uuid}?v=full`, { headers: h })).text() : '';
      const leak = /nostr\.nsec|nsec1/.test(sess + usr) || (secret[user] ? (sess + usr).includes(secret[user]) : false);
      keys[user] = { status: r.status, set: j.set, sha: typeof j.nsec === 'string' ? sha(j.nsec) : undefined, cache: r.headers.get('cache-control'), leak };
    }
    rec('V42-M', 'all 4 hold a key: me/messaging-key 200 set true no-store; no key (nostr.nsec / nsec1 / the key value) in /session?v=full or /user/{uuid}?v=full',
      Object.values(keys).every((k) => k.status === 200 && k.set === true && Boolean(k.sha) && /no-store/.test(k.cache ?? '') && !k.leak),
      Object.fromEntries(Object.entries(keys).map(([u, k]) => [u, { status: k.status, set: k.set, cache: k.cache, leak: k.leak, sha8: k.sha?.slice(0, 8) }])));
    rec('V42-M', 'the 3 rotated keys and test-clinician-a\'s are 4 different keys (sha256)', new Set(Object.values(keys).map((k) => k.sha)).size === 4);
    const watch = (p: Page, who: string) => {
      const w = { keyReads: [] as Array<{ status?: number; cache?: string }>, ownWrites: [] as Array<string>, leak: 0 };
      p.on('request', (r) => { if (OWN_WRITE_RE.test(r.url()) && r.method() !== 'GET') w.ownWrites.push(`${r.method()} ${r.url().replace(/^.*\/openmrs/, '')}`); });
      p.on('response', async (r) => {
        if (KEY_RE.test(r.url())) w.keyReads.push({ status: r.status(), cache: r.headers()['cache-control'] });
        if (/\/ws\/rest\/v1\/(session|user)(\?|\/|$)/.test(r.url())) {
          const t = await r.text().catch(() => '');
          if (/nostr\.nsec|nsec1/.test(t) || (secret[who] ? t.includes(secret[who]) : false)) w.leak++;
        }
      });
      return w;
    };
    const B = await ctxFor(browser, 'clinicianA');
    const wb = watch(B.page, 'test-clinician-a');
    const badgeCount = async () => {
      const n = await B.page.getByRole('button', { name: /^Menu, \d+ unread messages?$/ }).first().getAttribute('aria-label', { timeout: 1500 }).catch(() => null);
      return n ? Number(n.match(/\d+/)![0]) : 0;
    };
    const writesAll: Array<string> = [];
    let leaks = 0;
    for (const [key, user] of logins.slice(0, 3)) {
      const A = await ctxFor(browser, key);
      const wa = watch(A.page, user);
      await B.page.goto(`${SPA}/today`);
      await B.page.getByRole('heading', { name: 'Today', level: 1 }).waitFor({ timeout: 45_000 });
      await B.page.waitForTimeout(9000);
      let n0 = await badgeCount();
      await B.page.waitForTimeout(3000);
      n0 = Math.max(n0, await badgeCount());
      await A.page.goto(`${SPA}/messages`);
      const fab = A.page.getByRole('button', { name: 'New message' }).first();
      const ready = await fab.waitFor({ timeout: 40_000 }).then(() => true).catch(() => false);
      await A.page.getByText('Connecting to messages…').waitFor({ state: 'hidden', timeout: 30_000 }).catch(() => undefined);
      await sh(A.page, `V42-M-${user}-inbox`);
      await ax(A.page, 'V42-M', `Messages inbox (${user})`);
      rec('V42-M', `${user}: Messages ready (New message), key read from me/messaging-key 200 no-store, no "couldn't be set up"`,
        ready && wa.keyReads.some((x) => x.status === 200 && /no-store/.test(x.cache ?? '')) && !(await A.page.getByText("Messaging couldn't be set up for your account.").isVisible().catch(() => false)), { keyReads: wa.keyReads });
      if (!ready) { await A.ctx.close(); continue; }
      const text = `VERIFY42 synthetic test message ${user} ${CFG} ${Date.now().toString(36)}`;
      await fab.click();
      const picker = A.page.getByRole('dialog').filter({ hasText: 'Choose a colleague' });
      await picker.waitFor({ timeout: 15_000 });
      await picker.getByLabel('Search colleagues').fill('DEV-PERSONA-CLINICIANA');
      await picker.getByRole('button', { name: /Test Clinician A/ }).first().click();
      const box = A.page.getByLabel('Message to Test Clinician A');
      await box.waitFor({ timeout: 20_000 });
      await box.fill(text);
      const send = A.page.getByRole('button', { name: 'Send', exact: true });
      await A.page.waitForFunction(() => { const b = [...document.querySelectorAll('button[aria-label="Send"]')] as HTMLButtonElement[]; return b.some((x) => !x.disabled); }, undefined, { timeout: 30_000 }).catch(() => undefined);
      await send.click();
      const sentOk = await A.page.getByRole('list', { name: 'Conversation with Test Clinician A' }).getByText(text).waitFor({ timeout: 20_000 }).then(() => true).catch(() => false);
      const notSent = await A.page.getByText('Not sent. Your text is kept. Try again.').isVisible().catch(() => false);
      await sh(A.page, `V42-M-${user}-sent`);
      rec('V42-M', `${user} → Test Clinician A: the text shows in the thread, no "Not sent"`, sentOk && !notSent, { notSent });
      const want = `Menu, ${n0 + 1} unread message${n0 + 1 === 1 ? '' : 's'}`;
      const badge = await B.page.getByRole('button', { name: want, exact: true }).first().waitFor({ timeout: 45_000 }).then(() => true).catch(() => false);
      const badgeName = await B.page.getByRole('button', { name: /^Menu, \d+ unread/ }).first().getAttribute('aria-label').catch(() => null);
      await sh(B.page, `V42-M-${user}-badge`);
      rec('V42-M', `Test Clinician A (on Today): the menu badge goes up by one ("${want}"; before: ${n0})`, badge, { badgeName, n0 });
      await B.page.goto(`${SPA}/messages`);
      await B.page.getByText('Connecting to messages…').waitFor({ state: 'hidden', timeout: 30_000 }).catch(() => undefined);
      const row = B.page.getByRole('button', { name: new RegExp(`unread.*${text.slice(-24).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`) }).first();
      const rowOk = await row.waitFor({ timeout: 40_000 }).then(() => true).catch(() => false);
      const rowName = rowOk ? (await row.getAttribute('aria-label')) ?? '' : '';
      const from = (rowName.match(/^(.+?), \d+ unread/) ?? [])[1] ?? '';
      await sh(B.page, `V42-M-${user}-inbox-unread`);
      if (user === 'admin') await ax(B.page, 'V42-M', 'inbox with an unread thread');
      rec('V42-M', `Test Clinician A inbox: a thread from "${from}" with "N unread" and the new text as preview`, rowOk && Boolean(from), { rowName: rowName.slice(0, 200) });
      if (rowOk) await row.click();
      const got = await B.page.getByRole('list', { name: `Conversation with ${from}` }).getByText(text).waitFor({ timeout: 20_000 }).then(() => true).catch(() => false);
      const reply = `VERIFY42 synthetic reply to ${user} ${CFG} ${Date.now().toString(36)}`;
      const boxB = B.page.getByLabel(`Message to ${from}`);
      await boxB.fill(reply).catch(() => undefined);
      await B.page.waitForFunction(() => { const b = [...document.querySelectorAll('button[aria-label="Send"]')] as HTMLButtonElement[]; return b.some((x) => !x.disabled); }, undefined, { timeout: 30_000 }).catch(() => undefined);
      await B.page.getByRole('button', { name: 'Send', exact: true }).click().catch(() => undefined);
      const replyShown = await B.page.getByRole('list', { name: `Conversation with ${from}` }).getByText(reply).waitFor({ timeout: 20_000 }).then(() => true).catch(() => false);
      await sh(B.page, `V42-M-${user}-reply-sent`);
      const gotA = await A.page.getByRole('list', { name: 'Conversation with Test Clinician A' }).getByText(reply).waitFor({ timeout: 45_000 }).then(() => true).catch(() => false);
      await sh(A.page, `V42-M-${user}-reply-received`);
      await B.page.goto(`${SPA}/today`);
      await B.page.getByRole('heading', { name: 'Today', level: 1 }).waitFor({ timeout: 45_000 });
      await B.page.waitForTimeout(9000);
      const n2 = await badgeCount();
      const threadUnread = Number((rowName.match(/, (\d+) unread/) ?? [])[1] ?? 0);
      rec('V42-M', `Test Clinician A reads it in the thread and replies; the reply reaches ${user}'s open thread; badge drops by that thread's unread (${n0} + 1 - ${threadUnread})`,
        got && replyShown && gotA && threadUnread >= 1 && n2 === n0 + 1 - threadUnread, { got, replyShown, gotA, n0, threadUnread, after: n2 });
      writesAll.push(...wa.ownWrites);
      leaks += wa.leak;
      await A.ctx.close();
    }
    writesAll.push(...wb.ownWrites);
    leaks += wb.leak;
    const same: Record<string, boolean> = {};
    for (const [key, user] of logins) {
      const c = credentials(key);
      const r = await fetch(`${REST}/agenticmrs/me/messaging-key`, { headers: { Authorization: basic(c.user, c.pass), Accept: 'application/json' } });
      const j: any = await r.json().catch(() => ({}));
      same[user] = typeof j.nsec === 'string' && sha(j.nsec) === keys[user].sha;
    }
    rec('V42-M', 'no key created or changed: no POST me/userproperty / me/npub from any phone, all 4 stored keys unchanged (sha256), no key in any /session or /user reply the phones got',
      writesAll.length === 0 && Object.values(same).every(Boolean) && leaks === 0, { ownWrites: writesAll, same, leaks });
    await B.ctx.close();
  });

  test.afterAll(() => {
    console.log(`VERIFY42 new-behaviour failures: ${failed()}`);
  });
});
