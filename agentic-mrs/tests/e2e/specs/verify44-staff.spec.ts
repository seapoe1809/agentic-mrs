/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * ui-tester VERIFY44 (episodes 1.9.3, roles v13, bundle abbd1cd2c024): TASK-0088 Settings › Credentialing › Add staff member on
 * the phone, as env V44_LOGIN (default login-super_admin). SYNTHETIC only: staff "Zzstaff Fortyfour<TAG>…", identifiers
 * "ZZV44-…", birth date 1980-02-02. Every created provider / user / person goes to <run>/created-43-staff-<tag>.json, so
 * `verify43_data.py cleanup <run> staff-<tag>` retires / voids them (never purges). The temporary password is held in memory
 * only: never logged, never written to a file (rows record its length and where it was NOT found).
 *  F  form: FAB, roles (no admin role), required fields, bad Staff ID, axe
 *  J  journey J7: More › Settings › Credentialing › Add staff member › role › Add › Copy › Done › Upload document › pick PDF (<= 10)
 *     one-time password sheet (shown once, Copy, Done), staff page (Next card, Add credential / Upload document, Ordering Not
 *     credentialed), password not in storage / URL / page after Done, the new login signs in (REST), its role only
 *  D  possible duplicate (same name + birth date) -> "Add anyway" -> added
 *  U  taken username -> "This username is already taken." + one-tap "Use <suggestion>" -> added; double tap = one POST
 *  K  persona-credentialer: plain failure line (known server bug until 1.9.4; no raw privilege text), nothing stored
 *  N  nurse / doctor: no Add staff member
 */
import * as fs from 'fs';
import * as path from 'path';
import { BASE, REST, RUN_OUT, test, type Locator, type Page } from '../fixtures';
import { CFG, ax, ctxFor, rec, sh, taps, zero } from './verify33-lib';

const TAG = process.env.V44_STAG ?? 's390';
const LOGIN = process.env.V44_LOGIN ?? 'login-super_admin';
const SFX = Date.now().toString(36).slice(-4).toUpperCase();
const FAM = `Fortyfour${TAG.toUpperCase()}${SFX}`.replace(/[^A-Za-z]/g, (c) => 'ABCDEFGHIJ'[Number(c)] ?? 'X');
const PDF = path.join(RUN_OUT, 'cred-docs', 'letter.pdf');
const REG = path.join(RUN_OUT, `created-43-staff-${TAG}.json`);
const ADMIN = 'Basic ' + Buffer.from('admin:Admin123').toString('base64');
const SPA = `${BASE}/spa/agenticmrs`;

function reg(kind: 'provider' | 'user' | 'person', uuid?: string) {
  if (!uuid) return;
  const d = fs.existsSync(REG) ? JSON.parse(fs.readFileSync(REG, 'utf8')) : { provider: [], user: [], person: [] };
  if (!d[kind].includes(uuid)) d[kind].push(uuid);
  fs.writeFileSync(REG, JSON.stringify(d, null, 1));
}
async function adminGet(url: string) {
  const r = await fetch(`${REST}/${url}`, { headers: { Authorization: ADMIN, Accept: 'application/json' } });
  return r.ok ? r.json() : { status: r.status };
}
/** Registers whatever the server stored for a family name (provider, its person, the person's logins), for cleanup. */
async function regByFamily(family: string) {
  const pr: any = await adminGet(`provider?q=${encodeURIComponent(family)}&v=custom:(uuid,person:(uuid))&includeAll=true`);
  for (const p of pr.results ?? []) {
    reg('provider', p.uuid);
    reg('person', p.person?.uuid);
  }
  const us: any = await adminGet(`user?q=${encodeURIComponent(family.toLowerCase())}&v=custom:(uuid,username,person:(uuid))&includeAll=true`);
  for (const u of us.results ?? []) { reg('user', u.uuid); reg('person', u.person?.uuid); }
  return { providers: (pr.results ?? []).length, users: (us.results ?? []).length };
}
const text = async (l: Locator) => ((await l.innerText().catch(() => '')) || '').replace(/\s+/g, ' ').trim();
async function go(page: Page, p: string) {
  await page.goto(`${SPA}${p}`);
  await page.locator('[data-amrs-shell-root], main').first().waitFor({ timeout: 45_000 }).catch(() => undefined);
  await page.waitForFunction(() => !document.querySelector('[data-testid="skeleton-list"], [data-testid="skeleton-tiles"]'), undefined, { timeout: 25_000 }).catch(() => undefined);
  await page.waitForTimeout(1500);
}
async function step(page: Page | null, flow: string, check: string, fn: () => Promise<{ ok: boolean; detail?: unknown }>) {
  try {
    const r = await fn();
    rec(flow, check, r.ok, r.detail ?? '');
    return r.ok;
  } catch (e) {
    if (page) await sh(page, `${flow}-error-${check.slice(0, 30).replace(/[^a-z0-9]+/gi, '-')}`);
    rec(flow, check, false, { error: String(e).split('\n')[0].slice(0, 300) });
    return false;
  }
}
const sheetOf = (page: Page) => page.getByRole('dialog', { name: 'Add staff member' }).last();
async function openSheet(page: Page) {
  await go(page, '/settings/credentialing');
  await page.getByRole('button', { name: 'Add staff member' }).first().click();
  const s = sheetOf(page);
  await s.waitFor({ timeout: 15_000 });
  await s.getByRole('group', { name: 'Role' }).first().waitFor({ timeout: 20_000 }).catch(() => undefined);
  return s;
}
async function fill(s: Locator, o: { given: string; family: string; id: string; birth?: string; username?: string }) {
  await s.getByLabel('First name', { exact: true }).fill(o.given);
  await s.getByLabel('Last name', { exact: true }).fill(o.family);
  await s.getByLabel('Staff ID', { exact: true }).fill(o.id);
  if (o.birth) await s.getByLabel('Date of birth', { exact: true }).fill(o.birth);
  await s.page().waitForTimeout(1500); // username suggestion
  if (o.username) await s.getByLabel('Username', { exact: true }).fill(o.username);
}
const addBtn = (s: Locator) => s.getByRole('button', { name: 'Add staff member', exact: true }).last();
const roleChip = (s: Locator, re: RegExp) => s.getByRole('group', { name: 'Role' }).getByRole('button', { name: re }).first();

test.describe(`VERIFY44 TASK-0088 add staff ${CFG} as ${LOGIN}`, () => {
  test.setTimeout(900_000);

  test('F J D U add staff member (journey, one-time password, duplicate, username taken)', async ({ browser }) => {
    const s = await ctxFor(browser, LOGIN);
    const page = s.page;
    await s.ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(BASE).origin });
    const posts: Array<{ status: number; created?: boolean; code?: string }> = [];
    page.on('response', async (r) => {
      if (r.request().method() === 'POST' && /\/agenticmrs\/credentialing\/provider(\?|$)/.test(r.url())) {
        const b = await r.json().catch(() => null);
        posts.push({ status: r.status(), created: b?.created, code: b?.error?.globalErrors?.[0]?.code ?? b?.error?.code });
        reg('provider', b?.provider?.uuid);
        reg('person', b?.person?.uuid);
        reg('user', b?.account?.uuid);
      }
    });
    const given = 'Zzstaff';
    const fam1 = `${FAM}a`;
    let username1 = '';
    let pwdLen = 0;
    let pwd = '';
    // ---------------------------------------------------------------- F form
    await step(page, 'V44-F', 'FAB "Add staff member" on Credentialing; sheet roles = the 7 staff personas, no admin role; axe', async () => {
      const sh0 = await openSheet(page);
      const chips = await sh0.getByRole('group', { name: 'Role' }).getByRole('button').allInnerTexts();
      await sh(page, 'V44-F-sheet');
      await ax(page, 'V44-F', 'add staff sheet');
      return { ok: chips.length === 7 && !chips.some((c) => /admin/i.test(c)), detail: { chips } };
    });
    await step(page, 'V44-F', 'required fields: Add with nothing typed -> "Fix the fields…", first / last name, Staff ID, role messages; nothing sent', async () => {
      const sh0 = sheetOf(page);
      const p0 = posts.length;
      await addBtn(sh0).click();
      await page.waitForTimeout(1200);
      const t = await text(sh0);
      await sh(page, 'V44-F-required');
      await ax(page, 'V44-F', 'required errors');
      return { ok: /Enter the first name\./.test(t) && /Enter the last name\./.test(t) && /Enter the staff ID\./.test(t) && /Choose a role\./.test(t) && posts.length === p0, detail: { t: t.slice(0, 500), sent: posts.length - p0 } };
    });
    await step(page, 'V44-F', 'bad input: Staff ID "-x<1" and username "9Bad" refused on the phone with plain words; nothing sent', async () => {
      const sh0 = sheetOf(page);
      await fill(sh0, { given, family: `${FAM}z`, id: '-x<1' });
      await roleChip(sh0, /^Nurse/).click();
      await sh0.getByLabel('Username', { exact: true }).fill('9Bad');
      const p0 = posts.length;
      await addBtn(sh0).click();
      await page.waitForTimeout(1500);
      const t = await text(sh0);
      return { ok: /Use letters, numbers, spaces and \. _ \/ - only/.test(t) && /3 to 50 lower-case letters/.test(t) && posts.length === p0, detail: { t: t.slice(0, 500), sent: posts.length - p0 } };
    });
    await page.keyboard.press('Escape');
    await page.waitForTimeout(800);
    const discard = page.getByRole('button', { name: /^(Discard|Discard changes|Leave|Yes, discard)/ }).first();
    if (await discard.isVisible().catch(() => false)) await discard.click();
    // ---------------------------------------------------------------- J journey (tap budget)
    await go(page, '/more');
    await zero(page);
    let journeyTaps = 0;
    await step(page, 'V44-J', 'J7: More › Settings › Credentialing › Add staff member › Doctor › Add staff member = 201; one-time sheet: username + temporary password, Copy, Done', async () => {
      await page.getByRole('link', { name: /^Settings/ }).or(page.getByRole('button', { name: /^Settings/ })).first().click();
      await page.getByRole('link', { name: /^Credentialing/ }).or(page.getByRole('button', { name: /^Credentialing/ })).first().click();
      await page.getByRole('heading', { name: /^Credentialing/, level: 1 }).waitFor({ timeout: 20_000 });
      await page.waitForTimeout(1500);
      await page.getByRole('button', { name: 'Add staff member' }).first().click();
      const sh0 = sheetOf(page);
      await sh0.waitFor({ timeout: 15_000 });
      await sh0.getByRole('group', { name: 'Role' }).first().waitFor({ timeout: 20_000 });
      await fill(sh0, { given, family: fam1, id: `ZZV44-${TAG}-${SFX}-A`, birth: '1980-02-02' });
      const suggested = await sh0.getByLabel('Username', { exact: true }).inputValue();
      await roleChip(sh0, /^Doctor/).click();
      const p0 = posts.length;
      await addBtn(sh0).click();
      const done = page.getByRole('dialog').filter({ hasText: /is added/ }).last();
      await done.waitFor({ timeout: 30_000 });
      await page.waitForTimeout(800);
      const t = await text(done);
      const m = t.match(/Temporary password ?(\S+)/);
      pwd = (await done.locator('[data-private]').first().innerText().catch(() => '')).trim() || (m ? m[1] : '');
      pwdLen = pwd.length;
      username1 = (t.match(/Username ?(\S+)/) ?? [])[1] ?? suggested;
      await page.evaluate(() => document.querySelectorAll('[data-private]').forEach((e) => ((e as HTMLElement).style.filter = 'blur(6px)'))); // the screenshot never shows the password
      await sh(page, 'V44-J-one-time-sheet');
      await page.evaluate(() => document.querySelectorAll('[data-private]').forEach((e) => ((e as HTMLElement).style.filter = '')));
      await ax(page, 'V44-J', 'one-time password sheet');
      await done.getByRole('button', { name: 'Copy password' }).click();
      await page.waitForTimeout(700);
      const copied = await done.getByRole('button', { name: 'Copied' }).isVisible().catch(() => false);
      const clip = await page.evaluate(() => navigator.clipboard.readText()).catch(() => '');
      const okText = /is added/.test(t) && /Give them this sign-in in person\./.test(t) && /They must change it at first sign-in\./.test(t) && /shown only this once/.test(t) && /Ordering: Not credentialed/.test(t);
      return { ok: posts.slice(p0).filter((x) => x.status === 201).length === 1 && posts.length - p0 === 1 && okText && pwdLen >= 8 && copied && clip === pwd && suggested.length > 2,
        detail: { posts: posts.slice(p0), suggested, username1, pwdLen, copied, clipMatches: clip === pwd, text: t.replace(pwd, '<pwd>').slice(0, 500) } };
    });
    await step(page, 'V44-J', 'Done, open their page: staff page with "Next: credentials and documents", Add credential + Upload document, Ordering "Not credentialed"', async () => {
      await page.getByRole('button', { name: 'Done, open their page' }).click();
      await page.getByText('Next: credentials and documents').first().waitFor({ timeout: 20_000 });
      await page.waitForTimeout(1500);
      const main = await text(page.locator('main'));
      await sh(page, 'V44-J-staff-page');
      await ax(page, 'V44-J', 'new staff page');
      return { ok: /Add credential/.test(main) && /Upload document/.test(main) && /Not credentialed/.test(main) && main.includes(fam1) && !main.includes(pwd),
        detail: { main: main.slice(0, 600) } };
    });
    await step(page, 'V44-J', 'the temporary password is not in localStorage / sessionStorage / URL / page HTML after Done', async () => {
      const where = await page.evaluate((p) => {
        const ls = Object.keys(localStorage).some((k) => (localStorage.getItem(k) ?? '').includes(p));
        const ss = Object.keys(sessionStorage).some((k) => (sessionStorage.getItem(k) ?? '').includes(p));
        return { ls, ss, url: location.href.includes(p), html: document.documentElement.outerHTML.includes(p), hist: JSON.stringify(history.state ?? {}).includes(p) };
      }, pwd);
      return { ok: !where.ls && !where.ss && !where.url && !where.html && !where.hist, detail: where };
    });
    await step(page, 'V44-J', 'Upload document › pick PDF -> "Document saved."; J7 taps <= 10 (pick counted as 1)', async () => {
      const fc = page.waitForEvent('filechooser', { timeout: 15_000 });
      await page.getByRole('button', { name: 'Upload document' }).first().click();
      const chooser = await fc;
      await chooser.setFiles(PDF);
      const ok = await page.getByText(/^Document saved\./).first().waitFor({ timeout: 30_000 }).then(() => true).catch(() => false);
      journeyTaps = (await taps(page)) + 1;
      await page.waitForTimeout(1500);
      await sh(page, 'V44-J-doc-saved');
      const main = await text(page.locator('main'));
      return { ok: ok && journeyTaps <= 10, detail: { taps: journeyTaps, budgetDoc: 'J7 8 from Settings; from More = 9', docs: /letter\.pdf|Document/.test(main) } };
    });
    await step(null, 'V44-J', 'the new login signs in with the temporary password (REST session authenticated, its persona role only)', async () => {
      const r = await fetch(`${REST}/session?v=custom:(authenticated,user:(username,roles:(display)))`, { headers: { Authorization: 'Basic ' + Buffer.from(`${username1}:${pwd}`).toString('base64'), Accept: 'application/json' } });
      const b: any = await r.json().catch(() => ({}));
      const roles = (b.user?.roles ?? []).map((x: any) => x.display);
      const bad = await fetch(`${REST}/session`, { headers: { Authorization: 'Basic ' + Buffer.from(`${username1}:wrong-${SFX}`).toString('base64'), Accept: 'application/json' } }).then((x) => x.json()).catch(() => ({}));
      return { ok: b.authenticated === true && b.user?.username === username1 && roles.length === 1 && /Doctor/.test(roles[0]) && bad.authenticated === false, detail: { status: r.status, username: b.user?.username, roles, wrongPw: bad.authenticated } };
    });
    pwd = '';
    // ---------------------------------------------------------------- D duplicate
    await step(page, 'V44-D', 'possible duplicate (same name + birth date, new ID): "This person may already be here" with the match, nothing added; "Add anyway" -> added', async () => {
      const sh0 = await openSheet(page);
      await fill(sh0, { given, family: fam1, id: `ZZV44-${TAG}-${SFX}-B`, birth: '1980-02-02' });
      await roleChip(sh0, /^Nurse/).click();
      const p0 = posts.length;
      await addBtn(sh0).click();
      const dup = sh0.getByRole('alert', { name: 'This person may already be here' });
      await dup.waitFor({ timeout: 20_000 });
      const dt = await text(dup);
      await sh(page, 'V44-D-duplicate');
      await ax(page, 'V44-D', 'possible duplicate');
      const first = posts.slice(p0);
      await dup.getByRole('button', { name: 'Add anyway' }).click();
      const done = page.getByRole('dialog').filter({ hasText: /is added/ }).last();
      const added = await done.waitFor({ timeout: 30_000 }).then(() => true).catch(() => false);
      const t = added ? (await text(done)).replace(/Temporary password ?\S+/, 'Temporary password <pwd>') : '';
      if (added) await done.getByRole('button', { name: 'Done, open their page' }).click();
      await page.waitForTimeout(1500);
      return { ok: first.length === 1 && first[0].status === 400 && /possibleDuplicate/.test(first[0].code ?? '') && dt.includes(fam1) && /born/.test(dt) && added && posts.slice(p0).filter((x) => x.status === 201).length === 1,
        detail: { first, dt: dt.slice(0, 300), t: t.slice(0, 200) } };
    });
    // ---------------------------------------------------------------- U username taken + double tap
    await step(page, 'V44-U', 'taken username: "This username is already taken." + one-tap "Use <suggestion>" -> added (double tap on Add = one POST)', async () => {
      const sh0 = await openSheet(page);
      await fill(sh0, { given, family: `${FAM}c`, id: `ZZV44-${TAG}-${SFX}-C`, username: username1 });
      await roleChip(sh0, /^Clerk|Registration|Front/).click().catch(() => roleChip(sh0, /./).click());
      const p0 = posts.length;
      await addBtn(sh0).click();
      await sh0.getByText('This username is already taken.').first().waitFor({ timeout: 20_000 });
      const use = sh0.getByRole('button', { name: /^Use / });
      const ul = await text(use);
      await sh(page, 'V44-U-taken');
      await ax(page, 'V44-U', 'username taken');
      const first = posts.slice(p0);
      await zero(page);
      await use.click();
      const un = await sh0.getByLabel('Username', { exact: true }).inputValue();
      const p1 = posts.length;
      await addBtn(sh0).dblclick();
      const done = page.getByRole('dialog').filter({ hasText: /is added|was already added/ }).last();
      const added = await done.waitFor({ timeout: 30_000 }).then(() => true).catch(() => false);
      await page.waitForTimeout(2500);
      const second = posts.slice(p1);
      if (added) await done.getByRole('button', { name: 'Done, open their page' }).click();
      await page.waitForTimeout(1500);
      return { ok: first.length === 1 && /usernameTaken/.test(first[0].code ?? '') && ul === `Use ${un}` && un !== username1 && added && second.length === 1 && second[0].status === 201,
        detail: { first, ul, un, second } };
    });
    await step(page, 'V44-U', 'Credentialing list shows the three new staff members right away (BUG-0387 sibling fix: revalidate)', async () => {
      await page.getByRole('button', { name: /^Credentialing/ }).or(page.getByRole('link', { name: /^Credentialing/ })).first().click().catch(() => page.goBack());
      await page.waitForTimeout(2000);
      const sb = page.getByRole('searchbox').first();
      if (await sb.isVisible().catch(() => false)) { await sb.fill(FAM); await page.waitForTimeout(1500); }
      const main = await text(page.locator('main'));
      const n = main.split(FAM).length - 1;
      await sh(page, 'V44-U-list');
      return { ok: n >= 3, detail: { n, main: main.slice(0, 400) } };
    });
    await s.ctx.close();
    rec('V44-J', `J7 tap count ${journeyTaps} (budget 10, typing excluded)`, journeyTaps > 0 && journeyTaps <= 10, { journeyTaps, pwdLen });
    await regByFamily(FAM);
  });

  test('K persona-credentialer: plain failure line (known server bug until 1.9.4), nothing stored; N nurse / doctor no Add', async ({ browser }) => {
    // since episodes 1.9.4 the credentialer CAN add staff (V44_LOGIN=login-credentialer covers it); the refusal copy is verify45-new B396
    if (process.env.V44_K === '1') {
    const s = await ctxFor(browser, 'login-credentialer');
    const page = s.page;
    const posts: Array<{ status: number; code?: string; message?: string }> = [];
    page.on('response', async (r) => {
      if (r.request().method() === 'POST' && /\/agenticmrs\/credentialing\/provider(\?|$)/.test(r.url())) {
        const b = await r.json().catch(() => null);
        posts.push({ status: r.status(), code: b?.error?.globalErrors?.[0]?.code ?? b?.error?.code, message: String(b?.error?.globalErrors?.[0]?.message ?? b?.error?.message ?? '').slice(0, 120) });
        reg('provider', b?.provider?.uuid); reg('person', b?.person?.uuid); reg('user', b?.account?.uuid);
      }
    });
    const fam = `${FAM}k`;
    for (const role of [/^Nurse/, /^Doctor/]) {
      await step(page, 'V44-K', `credentialer adds a ${String(role).slice(2, -1)}: a plain failure line, no raw server text (privilege list / codes), nothing stored`, async () => {
        const sh0 = await openSheet(page);
        await fill(sh0, { given: 'Zzstaff', family: fam, id: `ZZV44-${TAG}-${SFX}-K${String(role).slice(2, 3)}` });
        await roleChip(sh0, role).click();
        const p0 = posts.length;
        await addBtn(sh0).click();
        await page.waitForTimeout(4000);
        const t = await text(sh0);
        const alert = await text(sh0.getByRole('alert').first());
        await sh(page, `V44-K-credentialer-${String(role).slice(2, -1)}`);
        await ax(page, 'V44-K', 'credentialer add failure');
        const raw = /privilege|Add Allergies|Add Users|Edit Users|agenticmrs\.|Exception|\bnull\b|\[|\{/.test(alert);
        await page.keyboard.press('Escape');
        await page.waitForTimeout(600);
        const disc = page.getByRole('button', { name: /^(Discard|Discard changes|Leave|Yes, discard)/ }).first();
        if (await disc.isVisible().catch(() => false)) await disc.click();
        return { ok: posts.length - p0 === 1 && posts[posts.length - 1].status >= 400 && Boolean(alert) && !raw && !/is added/.test(t), detail: { post: posts.slice(p0), alert, raw } };
      });
    }
    const left = await regByFamily(fam);
    rec('V44-K', 'credentialer refusals stored nothing (0 providers / users for the family name)', left.providers === 0 && left.users === 0, left);
    await s.ctx.close();
    }
    for (const login of ['login-nurse', 'login-doctor']) {
      const n = await ctxFor(browser, login);
      const credReq: Array<string> = [];
      n.page.on('request', (r) => { if (/\/agenticmrs\/credentialing\/(provider|staff-personas)/.test(r.url())) credReq.push(`${r.method()} ${r.url().split('/credentialing/')[1]}`); });
      await step(n.page, 'V44-N', `${login}: no "Add staff member" (Settings and /settings/credentialing), no add-staff request`, async () => {
        await go(n.page, '/settings');
        const row = await n.page.getByText(/^Credentialing/).count();
        await go(n.page, '/settings/credentialing');
        const fab = await n.page.getByRole('button', { name: 'Add staff member' }).count();
        const w = await text(n.page.locator('main'));
        return { ok: fab === 0 && !credReq.some((x) => /^POST|staff-personas/.test(x)), detail: { row, fab, w: w.slice(0, 200), credReq } };
      });
      await n.ctx.close();
    }
  });
});
