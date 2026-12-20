/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * ui-tester VERIFY30 (TASK-0071 cycle 5, episodes 1.5.1, bundle 5e387e5590ab): the supervising doctor, as the midlevel login.
 * Per config (V30_VP / V30_THEME, default 390x844 light). Generated "Ivo Zzwa…8" patients only.
 *  A  sign-in UI (none saved): "Who is supervising you today?", combobox ARIA, type-ahead (1 letter = no request, 2 letters =
 *     one request, only doctors, never the midlevel), keys, live region, axe, Not now (0 POST).
 *  B  blocked: New note Save off + gate; vitals not blocked (1 provider); New order review Sign off + gate -> sheet over the
 *     form -> pick -> Save (1 POST) -> basket kept, Sign on -> Sign -> encounter with 2 providers (REST read); note -> 2 providers.
 *  C  sign-in UI (saved): chosen row + "The doctor you chose last time", Keep Dr X (1 tap, 0 POST), Change -> picker Keep;
 *     Change -> another doctor -> Continue with … (1 POST).
 *  D  More: Supervising doctor section, Change -> doctor -> Save (1 POST); offline state; POST refused (own provider) words.
 *  E  save refused by the server (body rewritten in the browser): order .required / .ineligible, note .required + "Your text is kept."
 *  F  midlevel cosign: gate (Cosign / Edit and cosign off, Return on) -> sheet -> Cosign -> 3 providers; refusal words
 *     (supervisor cleared on the server after the app read it).
 *  G  doctor (UI sign-in) + the other logins: no /me/supervisor request, no gate, Sign on.
 *  H  BUG-0300: chart Orders "Awaiting cosign" list failure shows the list text (the patient text: verify29-banner spec).
 * Results: results/v30-supervisor.jsonl. Pending rows: tools/verify28_cleanup.py <run dir> (cosign-created.jsonl).
 * The midlevel's agenticmrs.defaultSupervisor is cleared at the start and at the end.
 */
import { request as pwRequest } from '@playwright/test';
import { LOCATION, REST, SPA, credentials, test, type APIRequestContext, type BrowserContext, type Page } from '../fixtures';
import { LOGINS, append, axe, newCtx, shot } from './persona-lib';
import { CLINICIAN_ROLE, ORDER_ET, OUTPATIENT, adminApi, go, j, restPatient, sweep, tapNamed } from './writes-lib';

const VP = (process.env.V30_VP ?? '390x844').split('x').map(Number);
const THEME = (process.env.V30_THEME ?? 'light') as 'light' | 'dark';
const CFG = `${VP[0]}x${VP[1]}-${THEME}`;
const ONLY = (process.env.V30_ONLY ?? '').split(',').filter(Boolean);
const want = (k: string) => !ONLY.length || ONLY.includes(k);
const SUP_ROLE = '5c0a1f57-0071-4a10-9a05-000000000001';
const ME_SUP = /\/ws\/rest\/v1\/agenticmrs\/me\/supervisor/;
const CANDS = /\/ws\/rest\/v1\/agenticmrs\/supervisor\/candidates/;
const ENC_POST = /\/ws\/rest\/v1\/encounter(\?|$)/;
const basic = (u: string, p: string) => 'Basic ' + Buffer.from(`${u}:${p}`).toString('base64');

async function personaApi(key: string): Promise<APIRequestContext> {
  const { user, pass } = credentials(key);
  return pwRequest.newContext({ extraHTTPHeaders: { Authorization: basic(user, pass), Accept: 'application/json' } });
}

interface Net {
  me: Array<string>;
  cands: Array<string>;
  encPosts: Array<{ body: any; status?: number; uuid?: string }>;
  all: Array<string>;
}
function watch(page: Page): Net {
  const n: Net = { me: [], cands: [], encPosts: [], all: [] };
  page.on('request', (r) => {
    const u = r.url();
    if (ME_SUP.test(u)) n.me.push(`${r.method()} ${u.replace(/^.*\/ws\//, '')}${r.method() === 'POST' ? ' ' + (r.postData() ?? '') : ''}`);
    if (CANDS.test(u)) n.cands.push(`${r.method()} ${u.replace(/^.*\/ws\//, '')}`);
    if (/\/ws\//.test(u) && r.method() !== 'GET') n.all.push(`${r.method()} ${u.replace(/^.*\/ws\//, '').slice(0, 90)}`);
  });
  page.on('response', async (r) => {
    if (r.request().method() === 'POST' && ENC_POST.test(r.url())) {
      let body: any = null;
      try {
        body = JSON.parse(r.request().postData() ?? 'null');
      } catch {
        /* not json */
      }
      let uuid: string | undefined;
      try {
        uuid = (await r.json())?.uuid;
      } catch {
        /* no body */
      }
      n.encPosts.push({ body, status: r.status(), uuid });
    }
  });
  return n;
}

async function freshCtx(browser: any): Promise<BrowserContext> {
  const ctx: BrowserContext = await browser.newContext({ viewport: { width: VP[0], height: VP[1] }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, locale: 'en-US', colorScheme: THEME });
  await ctx.addInitScript((th) => {
    try {
      window.localStorage.setItem('agenticmrs.theme', th);
    } catch {
      /* storage off */
    }
  }, THEME);
  return ctx;
}

/** The phone's own sign-in: credentials, location (picked or remembered), then whatever comes next. */
async function uiSignIn(page: Page, key: string) {
  const { user, pass } = credentials(key);
  await page.goto(`${SPA}/login`);
  await page.getByLabel('Username').fill(user);
  await page.getByLabel('Password', { exact: true }).fill(pass);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  const where = page.getByRole('heading', { name: 'Where are you working?' });
  const sup = page.getByRole('heading', { name: 'Who is supervising you today?' });
  const t0 = Date.now();
  let pickedLocation = false;
  while (Date.now() - t0 < 30_000) {
    if (/\/today/.test(page.url()) || (await sup.isVisible().catch(() => false))) break;
    if (!pickedLocation && (await where.isVisible().catch(() => false))) {
      const b = page.getByRole('button', { name: /^Outpatient Clinic/ }).first();
      if (await b.isVisible().catch(() => false)) {
        await b.click();
        pickedLocation = true;
      }
    }
    await page.waitForTimeout(250);
  }
  return { pickedLocation, at: new URL(page.url()).pathname.replace(/^\/openmrs\/spa\/agenticmrs/, ''), step: (await sup.isVisible().catch(() => false)) ? 'supervisor' : 'other' };
}

const bodyText = async (page: Page) => (await page.locator('body').innerText().catch(() => '')).replace(/\s+/g, ' ');
const btnState = async (page: Page, re: RegExp) => {
  const b = page.getByRole('button', { name: re }).last();
  if (!(await b.count()) || !(await b.isVisible().catch(() => false))) return 'absent';
  return (await b.isDisabled()) ? 'disabled' : 'enabled';
};

async function comboAria(page: Page, scope?: string) {
  return page.evaluate((sc) => {
    const root = sc ? (Array.from(document.querySelectorAll(sc)).pop() as HTMLElement | undefined) ?? document.body : document.body;
    const cb = root.querySelector('[role="combobox"]') as HTMLInputElement | null;
    if (!cb) return null;
    const lb = cb.getAttribute('aria-controls') ? document.getElementById(cb.getAttribute('aria-controls')!) : null;
    const lbl = cb.id ? document.querySelector(`label[for="${cb.id}"]`) : null;
    const desc = (cb.getAttribute('aria-describedby') ?? '').split(' ').filter(Boolean).map((id) => document.getElementById(id)?.textContent?.trim()).filter(Boolean);
    const live = root.querySelector('[data-testid="combobox-live"]') as HTMLElement | null;
    return {
      role: cb.getAttribute('role'),
      label: lbl?.textContent?.trim() ?? cb.getAttribute('aria-label'),
      autocomplete: cb.getAttribute('aria-autocomplete'),
      expanded: cb.getAttribute('aria-expanded'),
      controlsListbox: lb?.getAttribute('role') ?? null,
      listboxLabel: lb?.getAttribute('aria-label') ?? null,
      activedescendant: cb.getAttribute('aria-activedescendant'),
      describedBy: desc,
      fontPx: getComputedStyle(cb).fontSize,
      heightPx: Math.round(cb.getBoundingClientRect().height),
      live: live ? { role: live.getAttribute('role'), ariaLive: live.getAttribute('aria-live'), text: live.textContent?.trim(), insideListbox: Boolean(lb && lb.contains(live)) } : null,
      options: lb ? Array.from(lb.querySelectorAll('[role="option"]')).map((o) => ({ id: o.id, text: (o as HTMLElement).innerText.replace(/\s+/g, ' ').trim(), selected: o.getAttribute('aria-selected'), h: Math.round(o.getBoundingClientRect().height), mark: (() => { const m = o.querySelector('mark'); if (!m) return null; const s = getComputedStyle(m); return { text: m.textContent, weight: s.fontWeight, underline: s.textDecorationLine }; })() })) : [],
    };
  }, scope ?? '');
}

test(`@v30sup ${CFG}`, async ({ browser }) => {
  test.setTimeout(1_500_000);
  const api = await adminApi();
  const MID = await personaApi('login-midlevel');
  const NUR = await personaApi('login-nurse');
  // VERIFY30: a fresh session per call. A long-lived session keeps its own copy of the user (and its properties), so a
  // change made in another session is not seen there (BUG-0311); MID is only used for that check.
  const fresh = async <T>(fn: (a: APIRequestContext) => Promise<T>) => {
    const a = await personaApi('login-midlevel');
    try {
      return await fn(a);
    } finally {
      await a.dispose();
    }
  };
  const clearSup = async () => fresh(async (a) => (await a.post(`${REST}/agenticmrs/me/supervisor`, { data: { supervisor: null } })).status());
  const setSup = async (p: string) => fresh(async (a) => (await a.post(`${REST}/agenticmrs/me/supervisor`, { data: { supervisor: p } })).status());
  const supNow = async () => fresh(async (a) => ((await (await a.get(`${REST}/agenticmrs/me/supervisor`)).json().catch(() => ({}))) as any)?.supervisor ?? null);
  const prov = async (u: string) => (await j(api, `${REST}/provider?user=${(await j(api, `${REST}/user?username=${u}&v=custom:(uuid)`)).results[0].uuid}&v=custom:(uuid,display)`)).results[0];
  const doc = await prov('doctor');
  const mid = await prov('midlevel');
  const nurse = await prov('nurse');
  const out = (row: Record<string, unknown>) => append('v30-supervisor.jsonl', { cfg: CFG, at: new Date().toISOString(), ...row });
  const rec = async (part: string, name: string, fn: () => Promise<any>) => {
    try {
      const d = await fn();
      const ok = !(d && typeof d === 'object' && d.__fail);
      out({ part, name, verdict: ok ? 'PASS' : 'FAIL', detail: d });
      return d;
    } catch (e) {
      out({ part, name, verdict: 'FAIL', error: String((e as Error).message).split('\n').slice(0, 4).join(' | ').slice(0, 500) });
      return undefined;
    }
  };
  const fail = (o: Record<string, unknown>, ok: boolean) => (ok ? o : { __fail: true, ...o });
  const encProviders = async (encUuid: string) =>
    ((await j(api, `${REST}/encounter/${encUuid}?v=custom:(uuid,encounterType:(display),encounterProviders:(voided,provider:(uuid,display),encounterRole:(uuid,display)))`)).encounterProviders ?? [])
      .filter((x: any) => !x.voided)
      .map((x: any) => ({ provider: x.provider.display, providerUuid: x.provider.uuid, role: x.encounterRole.display, roleUuid: x.encounterRole.uuid }));
  const latestEnc = async (patient: string, typeRe: RegExp) => {
    const rs = (await j(api, `${REST}/encounter?patient=${patient}&v=custom:(uuid,encounterType:(display),encounterDatetime,voided)&limit=50`)).results ?? [];
    return rs.filter((e: any) => !e.voided && typeRe.test(e.encounterType.display)).map((e: any) => e.uuid);
  };
  const twoProviders = (ps: Array<any>) => ps.length === 2 && ps.some((p) => p.providerUuid === mid.uuid) && ps.some((p) => p.providerUuid === doc.uuid && p.roleUuid === SUP_ROLE);

  out({ part: 'setup', doctor: doc, midlevel: mid, nurse: nurse.uuid, clearAtStart: await clearSup() });
  const P = await restPatient(api, { visit: true });
  out({ part: 'setup', patient: P.name, uuid: P.uuid, visit: P.visit });

  // ------------------------------------------------------------------ A: sign-in, none saved
  const ctxA = await freshCtx(browser);
  const pageA = await ctxA.newPage();
  const netA = watch(pageA);
  if (want('A')) {
    await rec('A', 'sign-in step shown after location (none saved)', async () => {
      const s = await uiSignIn(pageA, 'login-midlevel');
      await pageA.getByRole('combobox', { name: 'Supervising doctor' }).waitFor({ timeout: 20_000 });
      const txt = await bodyText(pageA);
      const why = /Your orders and notes are saved with your supervising doctor’s name\. They are not asked to approve them\./.test(txt);
      const notNow = await btnState(pageA, /^Not now$/);
      const hint = /Without one you cannot sign orders or save notes\. You can choose later on More\./.test(txt);
      const keep = await btnState(pageA, /^Keep /);
      const cont = await btnState(pageA, /^Continue/);
      const aria = await comboAria(pageA);
      const v = await axe(pageA);
      return fail({ ...s, why, notNow, hint, keep, cont, aria, meGets: netA.me, axe: v, shot: await shot(pageA, `v30-${CFG}-A-signin-none`) }, s.step === 'supervisor' && why && notNow === 'enabled' && hint && keep === 'absent' && aria?.role === 'combobox' && aria.autocomplete === 'list' && aria.expanded === 'false' && aria.controlsListbox === 'listbox' && aria.listboxLabel === 'Doctors who can supervise you' && v.length === 0);
    });
    await rec('A', 'type-ahead: 1 letter no request, 2 letters one request, doctors only, mark, keys, live region', async () => {
      const cb = pageA.getByRole('combobox', { name: 'Supervising doctor' });
      const c0 = netA.cands.length;
      await cb.pressSequentially('L', { delay: 60 });
      await pageA.waitForTimeout(900);
      const afterOne = netA.cands.length - c0;
      const t0 = Date.now();
      await cb.pressSequentially('o', { delay: 60 });
      await pageA.getByRole('option').first().waitFor({ timeout: 10_000 });
      const rowsMs = Date.now() - t0;
      await pageA.waitForTimeout(600);
      const afterTwo = netA.cands.slice(c0);
      const aria1 = await comboAria(pageA);
      const opts = aria1?.options ?? [];
      const allDoctors = opts.length > 0 && opts.every((o: any) => /Doctor ·|Can supervise/.test(o.text));
      const midListed = opts.some((o: any) => /Mid-?level|midlevel/i.test(o.text));
      const docListed = opts.some((o: any) => o.text.includes(doc.display.replace(/ - .*$/, '').split(' ').slice(-1)[0]) || /Test Doctor Login/.test(o.text));
      const keys: Array<string | null> = [];
      for (const k of ['ArrowDown', 'ArrowDown', 'ArrowUp']) {
        await cb.press(k);
        await pageA.waitForTimeout(150);
        keys.push((await comboAria(pageA))?.activedescendant ?? null);
      }
      const selectedCount = ((await comboAria(pageA))?.options ?? []).filter((o: any) => o.selected === 'true').length;
      const v = await axe(pageA);
      const s = await shot(pageA, `v30-${CFG}-A-signin-list`);
      // Escape closes, text kept
      await cb.press('Escape');
      await pageA.waitForTimeout(300);
      const afterEsc = { expanded: await cb.getAttribute('aria-expanded'), value: await cb.inputValue() };
      return fail(
        { afterOneLetter: afterOne, requests: afterTwo, rowsMs, options: opts, allDoctors, midListed, docListed, keys, selectedCount, live: aria1?.live, describedBy: aria1?.describedBy, fontPx: aria1?.fontPx, heightPx: aria1?.heightPx, afterEsc, axe: v, shot: s },
        afterOne === 0 && afterTwo.length === 1 && !midListed && docListed && opts.every((o: any) => o.h >= 48) && opts.some((o: any) => o.mark && Number(o.mark.weight) >= 600 && /underline/.test(o.mark.underline)) && aria1?.live?.ariaLive === 'polite' && !aria1?.live?.insideListbox && /found/.test(aria1?.live?.text ?? '') && selectedCount === 1 && v.length === 0 && afterEsc.expanded === 'false' && afterEsc.value === 'Lo',
      );
    });
    await rec('A', 'only doctors listed (label "Doctor" on every row)', async () => {
      const r = await fresh(async (a) => (await (await a.get(`${REST}/agenticmrs/supervisor/candidates?q=Lo&limit=20`)).json()).results ?? []);
      const r2 = await fresh(async (a) => (await (await a.get(`${REST}/agenticmrs/supervisor/candidates?q=Te&limit=20`)).json()).results ?? []);
      const rows = [...r, ...r2].map((x: any) => `${x.display} · ${x.label} · ${x.identifier}`);
      const nonDoctor = rows.filter((x) => !/ · Doctor · /.test(x));
      return fail({ rows: [...new Set(rows)], nonDoctor: [...new Set(nonDoctor)] }, nonDoctor.length === 0);
    });
    await rec('A', 'empty search words', async () => {
      const cb = pageA.getByRole('combobox', { name: 'Supervising doctor' });
      await cb.fill('');
      await cb.pressSequentially('Zzq', { delay: 60 });
      await pageA.waitForTimeout(1500);
      const txt = await bodyText(pageA);
      const ok = /No doctor found who can supervise you\. Check the spelling, or ask your clinic admin\./.test(txt);
      const s = await shot(pageA, `v30-${CFG}-A-signin-empty`);
      await cb.fill('');
      return fail({ ok, shot: s }, ok);
    });
    await rec('A', 'Not now: goes to Today, writes nothing', async () => {
      const posts0 = netA.me.filter((x) => x.startsWith('POST')).length;
      await pageA.getByRole('button', { name: /^Not now$/ }).click();
      await pageA.waitForURL(/\/today/, { timeout: 20_000 });
      await pageA.waitForTimeout(1200);
      const posts = netA.me.filter((x) => x.startsWith('POST')).length - posts0;
      return fail({ at: pageA.url().replace(/^.*agenticmrs/, ''), postsMeSupervisor: posts, me: netA.me }, posts === 0);
    });
  }

  // ------------------------------------------------------------------ B: blocked saves, vitals, sheet, recording
  if (want('B')) {
    const pageB = pageA;
    const netB = netA;
    await rec('B', 'New note: Save note off + gate (no supervisor)', async () => {
      await go(pageB, `/patient/${P.uuid}/notes/new`);
      const area = pageB.locator('main textarea').first();
      await area.fill('Zzwa VERIFY30 note text (synthetic)');
      const areas = pageB.locator('main textarea');
      for (let i = 1; i < Math.min(await areas.count(), 6); i++) {
        const a = areas.nth(i);
        if ((await a.isVisible().catch(() => false)) && !(await a.inputValue().catch(() => 'x'))) await a.fill('Zzwa VERIFY30 part');
      }
      await pageB.waitForTimeout(800);
      const save = await btnState(pageB, /^(Save note|Save)$/);
      const txt = await bodyText(pageB);
      const gate = /Choose your supervising doctor first/.test(txt);
      const gateBtn = await pageB.getByTestId('supervisor-gate-open').isVisible().catch(() => false);
      const note = /Choose your supervising doctor first\./.test(txt);
      const v = await axe(pageB);
      const e0 = netB.encPosts.length;
      await pageB.getByRole('button', { name: /^(Save note|Save)$/ }).last().click({ force: true, timeout: 2000 }).catch(() => undefined);
      await pageB.waitForTimeout(800);
      return fail({ save, gate, gateBtn, note, axe: v, encPostsFromForcedTap: netB.encPosts.length - e0, shot: await shot(pageB, `v30-${CFG}-B-note-blocked`) }, save === 'disabled' && gate && gateBtn && netB.encPosts.length === e0 && v.length === 0);
    });
    await rec('B', 'vitals not blocked (201, no Supervising provider)', async () => {
      await go(pageB, `/patient/${P.uuid}/vitals`);
      const save = pageB.getByRole('button', { name: 'Save vitals' });
      await pageB.getByLabel(/^Systolic/).fill('121');
      await pageB.getByLabel(/^Diastolic/).fill('79');
      await pageB.getByLabel(/^Pulse/).fill('71');
      const st = (await save.isDisabled()) ? 'disabled' : 'enabled';
      const gate = /Choose your supervising doctor first/.test(await bodyText(pageB));
      const e0 = netB.encPosts.length;
      await save.click();
      await pageB.getByText(/Vitals saved/i).first().waitFor({ timeout: 20_000 }).catch(() => undefined);
      await pageB.waitForTimeout(1500);
      const posts = netB.encPosts.slice(e0);
      const vit = posts.filter((p) => p.status === 201 && p.uuid).map((p) => p.uuid as string);
      const ps = vit[0] ? await encProviders(vit[0]) : [];
      const vType = vit[0] ? (await j(api, `${REST}/encounter/${vit[0]}?v=custom:(encounterType:(display))`)).encounterType?.display : null;
      const supInBody = posts.some((p) => JSON.stringify(p.body ?? '').includes(SUP_ROLE));
      return fail({ saveState: st, gate, posts: posts.map((p) => p.status), supervisorInBody: supInBody, encounterType: vType, providers: ps, shot: await shot(pageB, `v30-${CFG}-B-vitals`) }, st === 'enabled' && !gate && !supInBody && !ps.some((p) => p.roleUuid === SUP_ROLE) && posts.some((p) => p.status === 201));
    });
    let orderEnc: string | undefined;
    await rec('B', 'New order review: Sign off + gate -> sheet over the form -> pick -> Save (1 POST) -> basket kept, Sign on', async () => {
      await go(pageB, `/patient/${P.uuid}/orders`);
      if (!(await tapNamed(pageB, /^(New order|Place an order)$/))) return { __fail: true, why: 'no New order' };
      await pageB.getByRole('searchbox', { name: 'Search tests' }).fill('complete blood');
      await pageB.getByRole('radio', { name: 'Complete blood count panel', exact: true }).click();
      if (!(await tapNamed(pageB, /^Review/))) return { __fail: true, why: 'no Review' };
      await pageB.waitForTimeout(1500);
      const sign = await btnState(pageB, /^Sign (order|\d+ orders?)$/);
      const txt = await bodyText(pageB);
      const gate = /Choose your supervising doctor first/.test(txt);
      const gateRole = await pageB.evaluate(() => { const b = document.querySelector('[data-testid="supervisor-gate-open"]'); const a = b?.closest('[role="status"]'); return a ? 'status' : null; });
      const vGate = await axe(pageB);
      const s1 = await shot(pageB, `v30-${CFG}-B-order-blocked`);
      const posts0 = netB.me.filter((x) => x.startsWith('POST')).length;
      await pageB.getByTestId('supervisor-gate-open').click();
      const sheet = pageB.getByRole('dialog', { name: 'Who is supervising you today?' });
      await sheet.waitFor({ timeout: 10_000 });
      await pageB.waitForTimeout(800);
      const focusInSheet = await pageB.evaluate(() => ({ inDialog: Boolean(document.activeElement?.closest('[role="dialog"]')), el: `${document.activeElement?.tagName} ${document.activeElement?.getAttribute('role') ?? ''} ${(document.activeElement?.getAttribute('aria-label') ?? (document.activeElement as HTMLElement | null)?.innerText ?? '').slice(0, 40)}` }));
      const cb = sheet.getByRole('combobox', { name: 'Supervising doctor' });
      await cb.pressSequentially('Lo', { delay: 60 });
      await sheet.getByRole('option', { name: /Test Doctor Login/ }).first().click();
      const vSheet = await axe(pageB);
      const s2 = await shot(pageB, `v30-${CFG}-B-order-sheet`);
      await sheet.getByRole('button', { name: 'Save supervising doctor' }).click();
      await sheet.waitFor({ state: 'detached', timeout: 15_000 }).catch(() => undefined);
      await pageB.waitForTimeout(1200);
      const posts = netB.me.filter((x) => x.startsWith('POST')).slice(posts0);
      const sheetGone = !(await sheet.isVisible().catch(() => false));
      const txt2 = await bodyText(pageB);
      const basketKept = /Complete blood count/.test(txt2);
      const sign2 = await btnState(pageB, /^Sign (order|\d+ orders?)$/);
      const gate2 = /Choose your supervising doctor first/.test(txt2);
      const toast = /Supervising doctor: .*Your orders and notes record them\./.test(txt2);
      const s3 = await shot(pageB, `v30-${CFG}-B-order-unblocked`);
      return fail({ sign, gate, gateRole, axeGate: vGate, focusInSheet, axeSheet: vSheet, postsMeSupervisor: posts, sheetGone, basketKept, signAfter: sign2, gateAfter: gate2, toast, shots: [s1, s2, s3] }, sign === 'disabled' && gate && gateRole === 'status' && posts.length === 1 && posts[0].includes(doc.uuid) && sheetGone && basketKept && sign2 === 'enabled' && !gate2 && vGate.length === 0 && vSheet.length === 0);
    });
    await rec('B', 'Sign order: encounter has the midlevel + doctor as "Supervising provider" (REST read)', async () => {
      const e0 = netB.encPosts.length;
      await pageB.getByRole('button', { name: /^Sign (order|\d+ orders?)$/ }).last().click();
      await pageB.waitForTimeout(4000);
      const posts = netB.encPosts.slice(e0);
      const body = posts[0]?.body;
      const ids = (await latestEnc(P.uuid, /^Order$/));
      orderEnc = ids[0];
      const ps = orderEnc ? await encProviders(orderEnc) : [];
      return fail({ postStatus: posts.map((p) => p.status), bodyProviders: body?.encounterProviders, encounter: orderEnc, providers: ps, txt: (await bodyText(pageB)).slice(0, 200), shot: await shot(pageB, `v30-${CFG}-B-order-signed`) }, posts.length === 1 && posts[0].status === 201 && twoProviders(ps));
    });
    await rec('B', 'Save note: encounter has 2 providers', async () => {
      const e0 = netB.encPosts.length;
      await go(pageB, `/patient/${P.uuid}/notes/new`);
      await pageB.locator('main textarea').first().fill('Zzwa VERIFY30 note text (synthetic)');
      const areas = pageB.locator('main textarea');
      for (let i = 1; i < Math.min(await areas.count(), 6); i++) {
        const a = areas.nth(i);
        if ((await a.isVisible().catch(() => false)) && !(await a.inputValue().catch(() => 'x'))) await a.fill('Zzwa VERIFY30 part');
      }
      const gate = /Choose your supervising doctor first/.test(await bodyText(pageB));
      await pageB.getByRole('button', { name: /^(Save note|Save)$/ }).last().click();
      await pageB.getByText(/Note saved|saved/i).first().waitFor({ timeout: 20_000 }).catch(() => undefined);
      await pageB.waitForTimeout(1500);
      const posts = netB.encPosts.slice(e0);
      const ids = await latestEnc(P.uuid, /Visit Note|Hand-over/);
      const ps = ids[0] ? await encProviders(ids[0]) : [];
      return fail({ gate, postStatus: posts.map((p) => p.status), providers: ps, shot: await shot(pageB, `v30-${CFG}-B-note-saved`) }, !gate && posts.some((p) => p.status === 201) && twoProviders(ps));
    });
  }
  await ctxA.close();

  // ------------------------------------------------------------------ C: sign-in with a saved doctor
  if (want('C')) {
    if (!want('B')) await setSup(doc.uuid);
    const ctxC = await freshCtx(browser);
    const pageC = await ctxC.newPage();
    const netC = watch(pageC);
    await rec('C', 'saved doctor: chosen row, "The doctor you chose last time", Keep Dr X, no Not now, Change label', async () => {
      const s = await uiSignIn(pageC, 'login-midlevel');
      await pageC.getByTestId('supervisor-chosen').waitFor({ timeout: 20_000 });
      const chosen = (await pageC.getByTestId('supervisor-chosen').innerText()).replace(/\s+/g, ' ');
      const chosenRole = await pageC.getByTestId('supervisor-chosen').getAttribute('role');
      const keep = await btnState(pageC, /^Keep Dr /);
      const keepName = await pageC.getByRole('button', { name: /^Keep Dr / }).first().innerText().catch(() => '');
      const notNow = await btnState(pageC, /^Not now$/);
      const change = await pageC.getByRole('button', { name: /^Change supervising doctor, now / }).getAttribute('aria-label').catch(() => null);
      const v = await axe(pageC);
      return fail({ ...s, chosen, chosenRole, keep, keepName, notNow, change, axe: v, shot: await shot(pageC, `v30-${CFG}-C-signin-saved`) }, s.step === 'supervisor' && /Test Doctor Login/.test(chosen) && /The doctor you chose last time/.test(chosen) && chosenRole === 'group' && keep === 'enabled' && notNow === 'absent' && /^Change supervising doctor, now Test Doctor Login/.test(change ?? '') && v.length === 0);
    });
    await rec('C', 'Change opens the box, hides the step Keep / Continue, picker Keep restores', async () => {
      await pageC.getByRole('button', { name: /^Change supervising doctor, now / }).click();
      await pageC.waitForTimeout(500);
      const focused = await pageC.evaluate(() => document.activeElement?.getAttribute('role'));
      const stepKeep = await pageC.getByRole('button', { name: /^Keep Dr / }).count();
      const pickerKeep = await btnState(pageC, /^Keep Test Doctor Login$/);
      const cont = await pageC.getByRole('button', { name: /^Continue/ }).count();
      const s = await shot(pageC, `v30-${CFG}-C-change-open`);
      await pageC.getByRole('button', { name: /^Keep Test Doctor Login$/ }).click();
      await pageC.waitForTimeout(400);
      const back = await btnState(pageC, /^Keep Dr /);
      return fail({ focused, stepKeep, pickerKeep, cont, back, shot: s }, focused === 'combobox' && stepKeep === 0 && pickerKeep === 'enabled' && cont === 0 && back === 'enabled');
    });
    await rec('C', 'Keep Dr X: 1 tap to Today, 0 POST', async () => {
      const p0 = netC.me.filter((x) => x.startsWith('POST')).length;
      await pageC.getByRole('button', { name: /^Keep Dr / }).click();
      await pageC.waitForURL(/\/today/, { timeout: 20_000 });
      await pageC.waitForTimeout(800);
      const posts = netC.me.filter((x) => x.startsWith('POST')).length - p0;
      return fail({ taps: 1, postsMeSupervisor: posts, gets: netC.me.filter((x) => x.startsWith('GET')).length }, posts === 0);
    });
    await ctxC.close();
    const ctxC2 = await freshCtx(browser);
    const pageC2 = await ctxC2.newPage();
    const netC2 = watch(pageC2);
    await rec('C', 'Change -> another doctor -> "Continue with …" = 1 POST', async () => {
      await uiSignIn(pageC2, 'login-midlevel');
      await pageC2.getByRole('button', { name: /^Change supervising doctor, now / }).click();
      const cb = pageC2.getByRole('combobox', { name: 'Supervising doctor' });
      // another eligible row (not Test Doctor Login): "Te" lists Test * doctors
      await cb.pressSequentially('Te', { delay: 60 });
      await pageC2.getByRole('option').first().waitFor({ timeout: 10_000 });
      const opts = (await comboAria(pageC2))?.options ?? [];
      const other = pageC2.getByRole('option').filter({ hasNotText: 'Test Doctor Login' }).filter({ hasText: /Doctor ·/ }).first();
      const otherText = (await other.innerText().catch(() => '')).replace(/\s+/g, ' ');
      if (!(await other.count())) return { __fail: true, why: 'no second doctor', opts };
      await other.click();
      const contName = await pageC2.getByRole('button', { name: /^Continue with / }).innerText().catch(() => '');
      const p0 = netC2.me.filter((x) => x.startsWith('POST')).length;
      await pageC2.getByRole('button', { name: /^Continue with / }).click();
      await pageC2.waitForURL(/\/today/, { timeout: 20_000 }).catch(() => undefined);
      await pageC2.waitForTimeout(800);
      const posts = netC2.me.filter((x) => x.startsWith('POST')).slice(p0);
      const server = await supNow();
      return fail({ options: opts.map((o: any) => o.text), picked: otherText, contName, posts, serverNow: server?.display ?? server?.uuid }, posts.length === 1 && /\/today/.test(pageC2.url()) && /^Continue with /.test(contName));
    });
    // ---------------------------------------------------------------- D: More
    if (want('D')) {
      await rec('D', 'More: Supervising doctor section, Change -> Test Doctor Login -> Save (1 POST)', async () => {
        await go(pageC2, '/more');
        const txt = await bodyText(pageC2);
        const section = /Supervising doctor/.test(txt) && /Recorded on every order and note you save\. Also your default at the next sign-in\./.test(txt);
        const saveBefore = await pageC2.getByRole('button', { name: 'Save supervising doctor' }).count();
        const v = await axe(pageC2);
        const s1 = await shot(pageC2, `v30-${CFG}-D-more`);
        await pageC2.getByRole('button', { name: /^Change supervising doctor, now / }).click();
        const cb = pageC2.getByRole('combobox', { name: 'Supervising doctor' });
        await cb.pressSequentially('Lo', { delay: 60 });
        await pageC2.getByRole('option', { name: /Test Doctor Login/ }).first().click();
        const p0 = netC2.me.filter((x) => x.startsWith('POST')).length;
        const save = pageC2.getByRole('button', { name: 'Save supervising doctor' });
        const saveShown = await save.isVisible().catch(() => false);
        await save.click();
        await pageC2.waitForTimeout(2000);
        const posts = netC2.me.filter((x) => x.startsWith('POST')).slice(p0);
        const after = await pageC2.getByRole('button', { name: /^Change supervising doctor, now Test Doctor Login/ }).count();
        const saveAfter = await pageC2.getByRole('button', { name: 'Save supervising doctor' }).count();
        return fail({ section, saveBefore, axe: v, saveShown, posts, changeNowDoctor: after, saveAfter, shots: [s1, await shot(pageC2, `v30-${CFG}-D-more-saved`)] }, section && saveBefore === 0 && saveShown && posts.length === 1 && posts[0].includes(doc.uuid) && after === 1 && saveAfter === 0 && v.length === 0);
      });
      await rec('D', 'More: offline state', async () => {
        await pageC2.getByRole('button', { name: /^Change supervising doctor, now / }).click();
        await ctxC2.setOffline(true);
        await pageC2.waitForTimeout(800);
        const c0 = netC2.cands.length;
        const cb = pageC2.getByRole('combobox', { name: 'Supervising doctor' });
        await cb.pressSequentially('Lo', { delay: 60 });
        await pageC2.waitForTimeout(1200);
        const txt = await bodyText(pageC2);
        const words = /Offline\. Connect to find a supervising doctor\./.test(txt);
        const saveWords = /Offline\. Connect to save your supervising doctor\./.test(txt);
        const s = await shot(pageC2, `v30-${CFG}-D-more-offline`);
        const offlineReqs = netC2.cands.length - c0;
        await ctxC2.setOffline(false);
        await pageC2.waitForTimeout(800);
        await cb.fill('');
        await pageC2.getByRole('button', { name: /^Keep Test Doctor Login$/ }).click().catch(() => undefined);
        return fail({ words, saveWords, requestsWhileOffline: offlineReqs, shot: s }, words && saveWords && offlineReqs === 0);
      });
      await rec('D', 'More: POST refused (own provider) shows the server words', async () => {
        await go(pageC2, '/more');
        await pageC2.route(ME_SUP, async (rt) => {
          if (rt.request().method() === 'POST') return rt.continue({ postData: JSON.stringify({ supervisor: mid.uuid }) });
          return rt.continue();
        });
        await pageC2.getByRole('button', { name: /^Change supervising doctor, now / }).click();
        const cb = pageC2.getByRole('combobox', { name: 'Supervising doctor' });
        await cb.pressSequentially('Te', { delay: 60 });
        await pageC2.getByRole('option').filter({ hasNotText: 'Test Doctor Login' }).filter({ hasText: /Doctor ·/ }).first().click();
        await pageC2.getByRole('button', { name: 'Save supervising doctor' }).click();
        await pageC2.waitForTimeout(2000);
        const alertText = (await pageC2.getByRole('alert').allInnerTexts().catch(() => [])).join(' | ');
        const ok = /cannot be your own supervising doctor/i.test(alertText);
        const s = await shot(pageC2, `v30-${CFG}-D-more-refused`);
        await pageC2.unroute(ME_SUP);
        const server = await supNow();
        return fail({ alertText, serverStill: server?.uuid === doc.uuid, shot: s }, ok && server?.uuid === doc.uuid);
      });
    }
    await ctxC2.close();
  }

  // ------------------------------------------------------------------ E: save refused by the server
  if (want('E')) {
    await setSup(doc.uuid);
    const { ctx: ctxE, page: pageE } = await newCtx(browser, 'login-midlevel', { width: VP[0], height: VP[1] }, THEME, false);
    const netE = watch(pageE);
    const rewrite = async (mode: 'strip' | 'nurse') =>
      pageE.route(ENC_POST, async (rt) => {
        const r = rt.request();
        if (r.method() !== 'POST') return rt.continue();
        const b = JSON.parse(r.postData() ?? '{}');
        const eps = (b.encounterProviders ?? []) as Array<any>;
        b.encounterProviders = mode === 'strip' ? eps.filter((x) => x.encounterRole !== SUP_ROLE) : eps.map((x) => (x.encounterRole === SUP_ROLE ? { ...x, provider: nurse.uuid } : x));
        return rt.continue({ postData: JSON.stringify(b) });
      });
    const orderToReview = async () => {
      await go(pageE, `/patient/${P.uuid}/orders/new`);
      await pageE.getByRole('searchbox', { name: 'Search tests' }).fill('haemoglobin');
      await pageE.getByRole('radio', { name: /^Ha?emoglobin/ }).first().click();
      await tapNamed(pageE, /^Review/);
      await pageE.waitForTimeout(1200);
    };
    for (const mode of ['strip', 'nurse'] as const) {
      await rec('E', `order Sign refused (${mode === 'strip' ? '.required' : '.ineligible'}): "Order not signed. The server refused it: …"`, async () => {
        await orderToReview();
        const before = await btnState(pageE, /^Sign (order|\d+ orders?)$/);
        await rewrite(mode);
        const e0 = netE.encPosts.length;
        const m0 = netE.me.length;
        await pageE.getByRole('button', { name: /^Sign (order|\d+ orders?)$/ }).last().click();
        await pageE.waitForTimeout(3500);
        await pageE.unroute(ENC_POST);
        const posts = netE.encPosts.slice(e0);
        const txt = await bodyText(pageE);
        const re = mode === 'strip' ? /Order not signed\. The server refused it: Choose your supervising doctor first\. As a mid-level provider/ : /Order not signed\. The server refused it: .*cannot be a supervising doctor/;
        const words = (txt.match(/Order not signed\.[^|]{0,300}/) ?? [''])[0];
        const reread = netE.me.slice(m0).filter((x) => x.startsWith('GET')).length;
        const still = /Ha?emoglobin/.test(txt);
        return fail({ signBefore: before, postStatus: posts.map((p) => p.status), words, rereadMeSupervisor: reread, basketKept: still, shot: await shot(pageE, `v30-${CFG}-E-order-${mode}`) }, before === 'enabled' && posts.length === 1 && posts[0].status === 400 && re.test(txt) && reread >= 1);
      });
    }
    await rec('E', 'note Save refused (.required): "Note not saved. The server said: …" + "Your text is kept."', async () => {
      await go(pageE, `/patient/${P.uuid}/notes/new`);
      await pageE.locator('main textarea').first().fill('Zzwa VERIFY30 refused note (synthetic)');
      const areas = pageE.locator('main textarea');
      for (let i = 1; i < Math.min(await areas.count(), 6); i++) {
        const a = areas.nth(i);
        if ((await a.isVisible().catch(() => false)) && !(await a.inputValue().catch(() => 'x'))) await a.fill('Zzwa VERIFY30 part');
      }
      await rewrite('strip');
      const e0 = netE.encPosts.length;
      await pageE.getByRole('button', { name: /^(Save note|Save)$/ }).last().click();
      await pageE.waitForTimeout(3500);
      await pageE.unroute(ENC_POST);
      const posts = netE.encPosts.slice(e0);
      const txt = await bodyText(pageE);
      const words = /Note not saved\. The server said: Choose your supervising doctor first\./.test(txt);
      const kept = /Your text is kept\./.test(txt);
      const textStill = (await pageE.locator('main textarea').first().inputValue().catch(() => '')).includes('refused note');
      const handoverFallback = posts.length > 1;
      return fail({ postStatus: posts.map((p) => p.status), words, kept, textStill, handoverFallback, shot: await shot(pageE, `v30-${CFG}-E-note-refused`) }, posts.length >= 1 && posts.every((p) => p.status === 400) && words && kept && textStill && !handoverFallback);
    });
    await ctxE.close();
  }

  // ------------------------------------------------------------------ F: midlevel cosign
  if (want('F')) {
    const submit = async (label: string) => {
      const r = await NUR.post(`${REST}/agenticmrs/pendingorder`, {
        data: {
          cosigner: mid.uuid,
          note: `VERIFY30 ${label} (synthetic)`,
          basket: { patient: P.uuid, encounterType: ORDER_ET, visit: P.visit, location: LOCATION, encounterProviders: [{ provider: nurse.uuid, encounterRole: CLINICIAN_ROLE }], obs: [], orders: [{ type: 'testorder', action: 'NEW', patient: P.uuid, careSetting: OUTPATIENT, orderer: nurse.uuid, concept: '678AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', urgency: 'ROUTINE' }] },
        },
      });
      const po = await r.json().catch(() => ({}));
      append('cosign-created.jsonl', { cfg: CFG, kind: 'pending', label: `v30 ${label}`, uuid: po.uuid });
      return { status: r.status(), uuid: po.uuid as string };
    };
    const po1 = await submit('mid cosign 1');
    const po2 = await submit('mid cosign 2');
    out({ part: 'F', setup: { po1, po2 } });
    await clearSup();
    const { ctx: ctxF, page: pageF } = await newCtx(browser, 'login-midlevel', { width: VP[0], height: VP[1] }, THEME, false);
    const netF = watch(pageF);
    await rec('F', 'cosign gate: Cosign + Edit and cosign off, Return on, alert + Choose supervising doctor', async () => {
      await pageF.goto(`${SPA}/cosign/${po1.uuid}`);
      await pageF.getByRole('button', { name: /^Cosign$/ }).first().waitFor({ timeout: 25_000 });
      await pageF.waitForTimeout(2500);
      const a = { cosign: await btnState(pageF, /^Cosign$/), edit: await btnState(pageF, /^Edit and cosign$/), ret: await btnState(pageF, /^Return to /) };
      const gate = await pageF.getByTestId('supervisor-gate-open').isVisible().catch(() => false);
      const v = await axe(pageF);
      return fail({ ...a, gate, axe: v, shot: await shot(pageF, `v30-${CFG}-F-cosign-gate`) }, a.cosign === 'disabled' && a.edit === 'disabled' && a.ret === 'enabled' && gate && v.length === 0);
    });
    await rec('F', 'sheet -> doctor -> Cosign -> COSIGNED with 3 encounter providers', async () => {
      await pageF.getByTestId('supervisor-gate-open').click();
      const sheet = pageF.getByRole('dialog', { name: 'Who is supervising you today?' });
      await sheet.getByRole('combobox', { name: 'Supervising doctor' }).pressSequentially('Lo', { delay: 60 });
      await sheet.getByRole('option', { name: /Test Doctor Login/ }).first().click();
      await sheet.getByRole('button', { name: 'Save supervising doctor' }).click();
      await sheet.waitFor({ state: 'detached', timeout: 15_000 }).catch(() => undefined);
      await pageF.waitForTimeout(1500);
      const on = await btnState(pageF, /^Cosign$/);
      await pageF.getByRole('button', { name: /^Cosign$/ }).first().click();
      await pageF.waitForTimeout(4000);
      const row = await (await MID.get(`${REST}/agenticmrs/pendingorder/${po1.uuid}`)).json().catch(() => ({}));
      const enc = row?.cosignedEncounter?.uuid ?? row?.encounter?.uuid;
      let ps: Array<any> = [];
      if (typeof enc === 'string') ps = await encProviders(enc);
      else {
        const ids = await latestEnc(P.uuid, /^Order$/);
        for (const id of ids) {
          const x = await encProviders(id);
          if (x.length === 3) {
            ps = x;
            break;
          }
        }
      }
      const ok3 = ps.length === 3 && ps.some((p) => p.providerUuid === mid.uuid) && ps.some((p) => p.providerUuid === nurse.uuid) && ps.some((p) => p.providerUuid === doc.uuid && p.roleUuid === SUP_ROLE);
      return fail({ cosignOn: on, status: row?.status, providers: ps, toast: (await bodyText(pageF)).match(/\d+ orders? cosigned[^.]*\./)?.[0], shot: await shot(pageF, `v30-${CFG}-F-cosigned`) }, on === 'enabled' && row?.status === 'COSIGNED' && ok3);
    });
    await rec('F', 'cosign refused by the server (supervisor cleared after the app read it): "Not done. The server said: …" + gate again', async () => {
      await go(pageF, `/cosign/${po2.uuid}`);
      await pageF.getByRole('button', { name: /^Cosign$/ }).first().waitFor({ timeout: 25_000 });
      await pageF.waitForTimeout(2000);
      const before = await btnState(pageF, /^Cosign$/);
      // clear in the phone's OWN session (pageF.request shares its cookie): a clear from another session is not seen (BUG-0311)
      const cleared = (await pageF.request.post(`${REST}/agenticmrs/me/supervisor`, { data: { supervisor: null } })).status();
      const m0 = netF.me.length;
      await pageF.getByRole('button', { name: /^Cosign$/ }).first().click();
      await pageF.waitForTimeout(3500);
      const txt = await bodyText(pageF);
      const words = (txt.match(/Not done\. The server said: [^|]{0,200}/) ?? [''])[0];
      const reread = netF.me.slice(m0).filter((x) => x.startsWith('GET')).length;
      const gateAgain = await pageF.getByTestId('supervisor-gate-open').isVisible().catch(() => false);
      const row = await (await MID.get(`${REST}/agenticmrs/pendingorder/${po2.uuid}`)).json().catch(() => ({}));
      return fail({ before, cleared, words, reread, gateAgain, status: row?.status, shot: await shot(pageF, `v30-${CFG}-F-cosign-refused`) }, before === 'enabled' && /Not done\. The server said: Choose your supervising doctor first/.test(txt) && row?.status === 'PENDING' && reread >= 1 && gateAgain);
    });
    await rec('F', 'BUG-0311 probe: a supervisor change made in another session is not seen by a signed-in session', async () => {
      const po3 = await submit('mid cosign 3 (stale session)');
      const set = (await pageF.request.post(`${REST}/agenticmrs/me/supervisor`, { data: { supervisor: doc.uuid } })).status();
      const phoneBefore = ((await (await pageF.request.get(`${REST}/agenticmrs/me/supervisor`)).json()) as any)?.supervisor?.uuid ?? null;
      const clearedElsewhere = await clearSup();
      const freshAfter = (await supNow())?.uuid ?? null;
      const phoneAfter = ((await (await pageF.request.get(`${REST}/agenticmrs/me/supervisor`)).json()) as any)?.supervisor?.uuid ?? null;
      const c = await pageF.request.post(`${REST}/agenticmrs/pendingorder/${po3.uuid}/cosign`, { data: {} });
      const cBody = await c.json().catch(() => ({}));
      let ps: Array<any> = [];
      const row3 = await (await MID.get(`${REST}/agenticmrs/pendingorder/${po3.uuid}`)).json().catch(() => ({}));
      const e3 = cBody?.cosignedEncounter?.uuid ?? row3?.cosignedEncounter?.uuid;
      if (e3) ps = await encProviders(e3);
      const stale = freshAfter === null && phoneAfter === doc.uuid;
      // PASS = the signed-in session sees the clear (expected); FAIL = stale copy used
      return fail({ set, phoneBefore, clearedElsewhere, freshSessionAfterClear: freshAfter, phoneSessionAfterClear: phoneAfter, cosignStatus: c.status(), cosignResult: cBody?.status ?? cBody?.error?.message, providers: ps }, !stale && c.status() === 400);
    });
    await ctxF.close();
    // return po2 so nothing is left pending (as nurse? only the cosigner returns): withdraw as nurse
    const w = await NUR.post(`${REST}/agenticmrs/pendingorder/${po2.uuid}/withdraw`, { data: {} }).catch(() => null);
    out({ part: 'F', cleanupWithdraw: w?.status() });
  }

  // ------------------------------------------------------------------ G: doctor + others unaffected
  if (want('G')) {
    await rec('G', 'doctor (UI sign-in): no supervisor step, no /me/supervisor request, Sign on, no gate', async () => {
      const ctx = await freshCtx(browser);
      const page = await ctx.newPage();
      const net = watch(page);
      const s = await uiSignIn(page, 'login-doctor');
      await page.waitForURL(/\/today/, { timeout: 20_000 }).catch(() => undefined);
      await go(page, `/patient/${P.uuid}/orders/new`);
      await page.getByRole('searchbox', { name: 'Search tests' }).fill('complete blood');
      await page.getByRole('radio', { name: 'Complete blood count panel', exact: true }).click();
      await tapNamed(page, /^Review/);
      await page.waitForTimeout(1500);
      const sign = await btnState(page, /^Sign (order|\d+ orders?)$/);
      await go(page, `/patient/${P.uuid}/notes/new`);
      await page.locator('main textarea').first().fill('x');
      const gate = /Choose your supervising doctor/.test(await bodyText(page));
      await go(page, '/more');
      const moreSection = /Supervising doctor/.test(await bodyText(page));
      await ctx.close();
      return fail({ ...s, sign, gate, moreSection, meRequests: net.me }, s.step !== 'supervisor' && net.me.length === 0 && sign === 'enabled' && !gate && !moreSection);
    });
    for (const l of LOGINS.filter((x) => !['login-doctor', 'login-midlevel'].includes(x.key))) {
      await rec('G', `${l.key}: no /me/supervisor request on Today, More, a chart`, async () => {
        const { ctx, page } = await newCtx(browser, l.key, { width: VP[0], height: VP[1] }, THEME, true);
        const net = watch(page);
        for (const r of ['/today', '/more', `/patient/${P.uuid}/summary`]) await go(page, r);
        const moreSection = false;
        await ctx.close();
        return fail({ meRequests: net.me, moreSection }, net.me.length === 0);
      });
    }
  }

  // ------------------------------------------------------------------ H: BUG-0300 list text
  if (want('H')) {
    await rec('H', 'BUG-0300: chart Orders "Awaiting cosign" list failure shows the list text', async () => {
      const r = await NUR.post(`${REST}/agenticmrs/pendingorder`, {
        data: { cosigner: doc.uuid, note: 'VERIFY30 list (synthetic)', basket: { patient: P.uuid, encounterType: ORDER_ET, visit: P.visit, location: LOCATION, encounterProviders: [{ provider: nurse.uuid, encounterRole: CLINICIAN_ROLE }], obs: [], orders: [{ type: 'testorder', action: 'NEW', patient: P.uuid, careSetting: OUTPATIENT, orderer: nurse.uuid, concept: '678AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', urgency: 'ROUTINE' }] } },
      });
      const po = await r.json().catch(() => ({}));
      append('cosign-created.jsonl', { cfg: CFG, kind: 'pending', label: 'v30 list', uuid: po.uuid });
      const { ctx, page } = await newCtx(browser, 'login-doctor', { width: VP[0], height: VP[1] }, THEME, true);
      let aborted = 0;
      let block = true;
      await page.route(/\/agenticmrs\/pendingorder\?patient=/, (rt) => {
        if (block) {
          aborted++;
          return rt.abort('failed');
        }
        return rt.continue();
      });
      await go(page, `/patient/${P.uuid}/orders`);
      await page.waitForTimeout(6000);
      const txt = await bodyText(page);
      const listWords = /Orders waiting for cosign didn't load\. Try again\./.test(txt);
      const patientWords = /The patient's name and ID didn't load/.test(txt);
      const s = await shot(page, `v30-${CFG}-H-list-failed`);
      const v = await axe(page);
      block = false;
      await page.getByRole('button', { name: /^Try again$/ }).first().click().catch(() => undefined);
      await page.waitForTimeout(3000);
      const recovered = /Not active yet\. Nothing goes to the lab or pharmacy until a doctor cosigns\./.test(await bodyText(page));
      await ctx.close();
      await NUR.post(`${REST}/agenticmrs/pendingorder/${po.uuid}/withdraw`, { data: {} }).catch(() => null);
      return fail({ aborted, listWords, patientWords, recovered, axe: v, shot: s }, aborted > 0 && listWords && !patientWords && recovered && v.length === 0);
    });
  }

  // ------------------------------------------------------------------ cleanup
  out({ part: 'cleanup', clearAtEnd: await clearSup(), serverAfter: await supNow() });
  await sweep(api, 'v30 supervisor');
  await MID.dispose();
  await NUR.dispose();
  await api.dispose();
});

/**
 * VERIFY30 part F2 (BUG-0311 re-test on episodes 1.5.2): two phone browser contexts signed in as the midlevel, A (signed in
 * first) and B. B clears / changes the supervisor; A must pick it up: server read in A's session, A's cosign refused with the
 * server words + the gate back while none is set, and the cosigned encounter records B's choice (the cosign body carries no
 * supervisor). B clears through its own session (the phone has no Clear control), B changes through its More screen (UI).
 */
test(`@v30f2 ${CFG}`, async ({ browser }) => {
  test.setTimeout(900_000);
  const api = await adminApi();
  const NUR = await personaApi('login-nurse');
  const fresh = async <T>(fn: (a: APIRequestContext) => Promise<T>) => {
    const a = await personaApi('login-midlevel');
    try {
      return await fn(a);
    } finally {
      await a.dispose();
    }
  };
  const clearSup = async () => fresh(async (a) => (await a.post(`${REST}/agenticmrs/me/supervisor`, { data: { supervisor: null } })).status());
  const supNow = async () => fresh(async (a) => ((await (await a.get(`${REST}/agenticmrs/me/supervisor`)).json().catch(() => ({}))) as any)?.supervisor ?? null);
  const prov = async (u: string) => (await j(api, `${REST}/provider?user=${(await j(api, `${REST}/user?username=${u}&v=custom:(uuid)`)).results[0].uuid}&v=custom:(uuid,display)`)).results[0];
  const doc = await prov('doctor');
  const mid = await prov('midlevel');
  const nurse = await prov('nurse');
  const out = (row: Record<string, unknown>) => append('v30f2-sessions.jsonl', { cfg: CFG, at: new Date().toISOString(), ...row });
  const rec = async (name: string, fn: () => Promise<any>) => {
    try {
      const d = await fn();
      const ok = !(d && typeof d === 'object' && d.__fail);
      out({ part: 'F2', name, verdict: ok ? 'PASS' : 'FAIL', detail: d });
      return d;
    } catch (e) {
      out({ part: 'F2', name, verdict: 'FAIL', error: String((e as Error).message).split('\n').slice(0, 4).join(' | ').slice(0, 500) });
      return undefined;
    }
  };
  const fail = (o: Record<string, unknown>, ok: boolean) => (ok ? o : { __fail: true, ...o });
  const encProviders = async (encUuid: string) =>
    ((await j(api, `${REST}/encounter/${encUuid}?v=custom:(uuid,encounterProviders:(voided,provider:(uuid,display),encounterRole:(uuid,display)))`)).encounterProviders ?? [])
      .filter((x: any) => !x.voided)
      .map((x: any) => ({ provider: x.provider.display, providerUuid: x.provider.uuid, role: x.encounterRole.display, roleUuid: x.encounterRole.uuid }));
  const poRow = async (u: string) => fresh(async (a) => ((await (await a.get(`${REST}/agenticmrs/pendingorder/${u}`)).json().catch(() => ({}))) as any));

  // a second eligible supervising doctor (label Doctor, not the doctor persona)
  const cands = await fresh(async (a) => (await (await a.get(`${REST}/agenticmrs/supervisor/candidates?q=Te&limit=20`)).json()).results ?? []);
  const otherRow = cands.find((x: any) => / ?Doctor/.test(String(x.label)) && (x.uuid ?? x.provider?.uuid) !== doc.uuid);
  const other = { uuid: (otherRow?.uuid ?? otherRow?.provider?.uuid) as string, display: String(otherRow?.display ?? '') };
  out({ part: 'setup', doctor: doc, midlevel: mid, nurse: nurse.uuid, other, candidates: cands.map((x: any) => `${x.display} · ${x.label}`), clearAtStart: await clearSup() });
  const P = await restPatient(api, { visit: true });
  out({ part: 'setup', patient: P.name, uuid: P.uuid, visit: P.visit });
  const submit = async (label: string) => {
    const r = await NUR.post(`${REST}/agenticmrs/pendingorder`, {
      data: {
        cosigner: mid.uuid,
        note: `VERIFY30F2 ${label} (synthetic)`,
        basket: { patient: P.uuid, encounterType: ORDER_ET, visit: P.visit, location: LOCATION, encounterProviders: [{ provider: nurse.uuid, encounterRole: CLINICIAN_ROLE }], obs: [], orders: [{ type: 'testorder', action: 'NEW', patient: P.uuid, careSetting: OUTPATIENT, orderer: nurse.uuid, concept: '678AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', urgency: 'ROUTINE' }] },
      },
    });
    const po = await r.json().catch(() => ({}));
    append('cosign-created.jsonl', { cfg: CFG, kind: 'pending', label: `v30f2 ${label}`, uuid: po.uuid });
    return { status: r.status(), uuid: po.uuid as string };
  };
  const po1 = await submit('A cosign after B clear / set');
  const po2 = await submit('A cosign after B change');
  out({ part: 'setup', po1, po2 });

  // A signs in first (its sign-in copy of the user = no supervisor), then B.
  const A = await newCtx(browser, 'login-midlevel', { width: VP[0], height: VP[1] }, THEME, false);
  const B = await newCtx(browser, 'login-midlevel', { width: VP[0], height: VP[1] }, THEME, false);
  const netA = watch(A.page);
  const netB = watch(B.page);
  const aGet = async () => ((await (await A.page.request.get(`${REST}/agenticmrs/me/supervisor`)).json()) as any) ?? {};
  const bChangeInUi = async (target: { uuid: string; display: string }, q: string) => {
    await go(B.page, '/more');
    const change = B.page.getByRole('button', { name: /^Change supervising doctor, now / });
    if (await change.isVisible().catch(() => false)) await change.click();
    const cb = B.page.getByRole('combobox', { name: 'Supervising doctor' });
    await cb.fill('');
    await cb.pressSequentially(q, { delay: 60 });
    const name = target.display.replace(/ - .*$/, '').replace(/^.*? · /, '').trim();
    await B.page.getByRole('option', { name: new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) }).first().click();
    const p0 = netB.me.filter((x) => x.startsWith('POST')).length;
    await B.page.getByRole('button', { name: 'Save supervising doctor' }).click();
    await B.page.waitForTimeout(2000);
    return netB.me.filter((x) => x.startsWith('POST')).slice(p0);
  };

  await rec('A sets the doctor (own session); A cosign screen: Cosign on, no gate', async () => {
    const set = (await A.page.request.post(`${REST}/agenticmrs/me/supervisor`, { data: { supervisor: doc.uuid } })).status();
    await go(A.page, `/cosign/${po1.uuid}`);
    await A.page.getByRole('button', { name: /^Cosign$/ }).first().waitFor({ timeout: 25_000 });
    await A.page.waitForTimeout(2000);
    const cosign = await btnState(A.page, /^Cosign$/);
    const gate = await A.page.getByTestId('supervisor-gate-open').isVisible().catch(() => false);
    const bSees = ((await (await B.page.request.get(`${REST}/agenticmrs/me/supervisor`)).json()) as any)?.supervisor?.uuid ?? null;
    return fail({ set, cosign, gate, bSessionSees: bSees, shot: await shot(A.page, `v30f2-${CFG}-1-A-cosign-on`) }, set === 200 && cosign === 'enabled' && !gate && bSees === doc.uuid);
  });

  await rec('B clears (B session) -> A session GET = null / notSet', async () => {
    const cleared = (await B.page.request.post(`${REST}/agenticmrs/me/supervisor`, { data: { supervisor: null } })).status();
    const a = await aGet();
    const f = await supNow();
    return fail({ cleared, aSupervisor: a?.supervisor?.uuid ?? null, aReason: a?.reason, freshSession: f?.uuid ?? null }, cleared === 200 && (a?.supervisor ?? null) === null && a?.reason === 'notSet' && f === null);
  });

  await rec('A taps Cosign (phone still shows the old doctor): refused with the server words, PENDING, re-read, gate shows', async () => {
    const before = await btnState(A.page, /^Cosign$/);
    const m0 = netA.me.length;
    const all0 = netA.all.length;
    await A.page.getByRole('button', { name: /^Cosign$/ }).first().click();
    await A.page.waitForTimeout(3500);
    const txt = await bodyText(A.page);
    const words = (txt.match(/Not done\. The server said: [^|]{0,200}/) ?? [''])[0];
    const reread = netA.me.slice(m0).filter((x) => x.startsWith('GET')).length;
    const gate = await A.page.getByTestId('supervisor-gate-open').isVisible().catch(() => false);
    const cosignAfter = await btnState(A.page, /^Cosign$/);
    const editAfter = await btnState(A.page, /^Edit and cosign$/);
    const row = await poRow(po1.uuid);
    const v = await axe(A.page);
    return fail({ before, posts: netA.all.slice(all0), words, reread, gate, cosignAfter, editAfter, status: row?.status, axe: v, shot: await shot(A.page, `v30f2-${CFG}-2-A-refused-gate`) }, before === 'enabled' && /Not done\. The server said: Choose your supervising doctor first/.test(txt) && reread >= 1 && gate && cosignAfter === 'disabled' && row?.status === 'PENDING' && v.length === 0);
  });

  await rec('A cosign over REST while none set (A session): 400 required words, still PENDING', async () => {
    const c = await A.page.request.post(`${REST}/agenticmrs/pendingorder/${po1.uuid}/cosign`, { data: {} });
    const b = await c.json().catch(() => ({}));
    const row = await poRow(po1.uuid);
    return fail({ status: c.status(), message: b?.error?.message, row: row?.status }, c.status() === 400 && /Choose your supervising doctor first/.test(String(b?.error?.message)) && row?.status === 'PENDING');
  });

  await rec(`B sets another doctor through its More screen (UI, 1 POST) -> A session GET = it`, async () => {
    if (!other.uuid) return { __fail: true, why: 'no second eligible doctor', cands };
    const posts = await bChangeInUi(other, 'Te');
    const a = await aGet();
    const bMore = (await B.page.getByRole('button', { name: /^Change supervising doctor, now / }).getAttribute('aria-label').catch(() => null)) ?? '';
    return fail({ posts, aSupervisor: a?.supervisor?.uuid ?? null, aDisplay: a?.supervisor?.display, bMore, shot: await shot(B.page, `v30f2-${CFG}-3-B-more-changed`) }, posts.length === 1 && posts[0].includes(other.uuid) && a?.supervisor?.uuid === other.uuid);
  });

  await rec('A reloads the cosign screen: gate gone, Cosign on -> COSIGNED, B\'s choice is the Supervising provider', async () => {
    await go(A.page, `/cosign/${po1.uuid}`);
    await A.page.getByRole('button', { name: /^Cosign$/ }).first().waitFor({ timeout: 25_000 });
    await A.page.waitForTimeout(2000);
    const gate = await A.page.getByTestId('supervisor-gate-open').isVisible().catch(() => false);
    const on = await btnState(A.page, /^Cosign$/);
    await A.page.getByRole('button', { name: /^Cosign$/ }).first().click();
    await A.page.waitForTimeout(4000);
    const row = await poRow(po1.uuid);
    const enc = row?.cosignedEncounter?.uuid;
    const ps = typeof enc === 'string' ? await encProviders(enc) : [];
    const ok = ps.length === 3 && ps.some((p) => p.providerUuid === mid.uuid) && ps.some((p) => p.providerUuid === nurse.uuid) && ps.some((p) => p.providerUuid === other.uuid && p.roleUuid === SUP_ROLE) && !ps.some((p) => p.providerUuid === doc.uuid);
    return fail({ gate, cosignOn: on, status: row?.status, encounter: enc, providers: ps, shot: await shot(A.page, `v30f2-${CFG}-4-A-cosigned-B-choice`) }, !gate && on === 'enabled' && row?.status === 'COSIGNED' && ok);
  });

  await rec('Change while A shows a supervisor: A opens po2 (phone has B\'s first choice), B changes to the doctor in More, A taps Cosign -> encounter records the doctor', async () => {
    await go(A.page, `/cosign/${po2.uuid}`);
    await A.page.getByRole('button', { name: /^Cosign$/ }).first().waitFor({ timeout: 25_000 });
    await A.page.waitForTimeout(2000);
    const onBefore = await btnState(A.page, /^Cosign$/);
    const posts = await bChangeInUi(doc, 'Lo');
    const a = await aGet();
    await A.page.getByRole('button', { name: /^Cosign$/ }).first().click();
    await A.page.waitForTimeout(4000);
    const row = await poRow(po2.uuid);
    const enc = row?.cosignedEncounter?.uuid;
    const ps = typeof enc === 'string' ? await encProviders(enc) : [];
    const ok = ps.length === 3 && ps.some((p) => p.providerUuid === doc.uuid && p.roleUuid === SUP_ROLE) && !ps.some((p) => p.providerUuid === other.uuid);
    return fail({ onBefore, bPosts: posts, aSessionNow: a?.supervisor?.uuid ?? null, status: row?.status, providers: ps, shot: await shot(A.page, `v30f2-${CFG}-5-A-cosigned-after-change`) }, onBefore === 'enabled' && posts.length === 1 && a?.supervisor?.uuid === doc.uuid && row?.status === 'COSIGNED' && ok);
  });

  await rec('A More shows B\'s latest choice after a reload', async () => {
    await go(A.page, '/more');
    const lbl = (await A.page.getByRole('button', { name: /^Change supervising doctor, now / }).getAttribute('aria-label').catch(() => null)) ?? '';
    const v = await axe(A.page);
    return fail({ aMore: lbl, axe: v, shot: await shot(A.page, `v30f2-${CFG}-6-A-more`) }, /now Test Doctor Login/.test(lbl) && v.length === 0);
  });

  await A.ctx.close();
  await B.ctx.close();
  for (const p of [po1, po2]) {
    const row = await poRow(p.uuid);
    if (row?.status === 'PENDING') out({ part: 'cleanup', withdraw: p.uuid, status: (await NUR.post(`${REST}/agenticmrs/pendingorder/${p.uuid}/withdraw`, { data: {} })).status() });
  }
  out({ part: 'cleanup', clearAtEnd: await clearSup(), serverAfter: await supNow() });
  await sweep(api, 'v30f2 sessions');
  await NUR.dispose();
  await api.dispose();
});

/** VERIFY30 helper: V30_SUP=doctor sets the midlevel's supervising doctor (for the regression writes), V30_SUP=clear clears it. */
test('@v30setsup', async () => {
  const mode = process.env.V30_SUP ?? 'clear';
  const api = await adminApi();
  const docProv = (await j(api, `${REST}/provider?user=${(await j(api, `${REST}/user?username=doctor&v=custom:(uuid)`)).results[0].uuid}&v=custom:(uuid)`)).results[0].uuid;
  const a = await personaApi('login-midlevel');
  const r = await a.post(`${REST}/agenticmrs/me/supervisor`, { data: { supervisor: mode === 'doctor' ? docProv : null } });
  const b = await personaApi('login-midlevel');
  const now = ((await (await b.get(`${REST}/agenticmrs/me/supervisor`)).json()) as any)?.supervisor?.display ?? null;
  append('v30-setsup.jsonl', { at: new Date().toISOString(), mode, status: r.status(), now });
  await a.dispose();
  await b.dispose();
  await api.dispose();
});
