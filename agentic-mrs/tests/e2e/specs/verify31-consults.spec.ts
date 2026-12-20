/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * ui-tester VERIFY31 (TASK-0072 cycle 6 consults, episodes 1.6.1, roles v9, bundle bc8692355d86). Per config (V31_VP /
 * V31_THEME, default 390x844 light). Generated "Ivo Zzwa…8" patients only. Every persona in a NEW browser context.
 *  A  doctor requests: summary Consults "Request" (tap path), empty Send (0 POST), service chips from the server, Clinical
 *     pharmacy + Urgent + context, double tap Send (1 row), toast, chart section row; colleague type-ahead (combobox ARIA,
 *     1 letter = no request, 2 = one, never self / nurse) -> the midlevel; axe on the form + listbox.
 *  B  pharmacist: Today tile + inbox, banner gate (patient read delayed: actions off + "Loading the patient's name"),
 *     Accept, Write answer -> note with the consult card -> Save and answer -> "Answered by" + CLOSED (REST).
 *  C  decline: empty reason refused in the sheet (0 POST), with a reason DECLINED.
 *  D  second member accepting (midlevel given a temporary Clinical pharmacy membership) -> pharmacist taps Accept -> words.
 *  E  doctor (requester): Today tile + Tasks news alert, answered consult ("Answered by", Read the consult note), Withdraw.
 *  F  midlevel answers the colleague consult: supervisor gate on Save and answer -> sheet -> 2 providers on the note.
 *  G  super_admin: request (General medicine; the doctor's inbox lists it) + withdraw; answer a consult sent to the admin.
 *  H  nurse / clerk / lab_tech: no consult UI and no /consult request; pharmacist: no request UI.
 *  N  negatives: SEC-1503 through the UI (the /answer body rewritten in the browser to a colleague's note the doctor was added
 *     to as encounter provider) = 400 + "Mark answered with your note" recovers; parallel answers with one note = 200 + 400;
 *     uuid "c1" = 400; requester accept 403; nurse POST 403; voided patient: UI Send shows the 400, accept 400, lists omit it.
 * Results: results/v31-consults.jsonl; created consult uuids: results/consult-created.jsonl (tools/verify31_cleanup.py).
 */
import { randomUUID } from 'crypto';
import { request as pwRequest } from '@playwright/test';
import { LOCATION, REST, SPA, credentials, test, type APIRequestContext, type BrowserContext, type Page } from '../fixtures';
import { append, axe, newCtx, shot } from './persona-lib';
import { CLINICIAN_ROLE, adminApi, go, j, restPatient, sweep } from './writes-lib';

const VP = (process.env.V31_VP ?? '390x844').split('x').map(Number);
const THEME = (process.env.V31_THEME ?? 'light') as 'light' | 'dark';
const CFG = `${VP[0]}x${VP[1]}-${THEME}`;
const ONLY = (process.env.V31_ONLY ?? '').split(',').filter(Boolean);
const want = (k: string) => !ONLY.length || ONLY.includes(k);
const PHARMACY = 'a9e1c072-0000-4000-8000-00000000001b';
const GENMED = 'a9e1c072-0000-4000-8000-000000000011';
const SVC_ATTR = 'a9e1c072-0000-4000-8000-000000000002';
const SUP_ROLE = '5c0a1f57-0071-4a10-9a05-000000000001';
const C = `${REST}/agenticmrs/consult`;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const basic = (u: string, p: string) => 'Basic ' + Buffer.from(`${u}:${p}`).toString('base64');

async function personaApi(key: string): Promise<APIRequestContext> {
  const { user, pass } = credentials(key);
  return pwRequest.newContext({ extraHTTPHeaders: { Authorization: basic(user, pass), Accept: 'application/json' } });
}
/** A fresh session per call (BUG-0311: a long-lived session keeps a stale copy of the user). */
async function as<T>(key: string, fn: (a: APIRequestContext) => Promise<T>): Promise<T> {
  const a = await personaApi(key);
  try {
    return await fn(a);
  } finally {
    await a.dispose();
  }
}
async function call(key: string, method: 'GET' | 'POST', url: string, data?: unknown) {
  return as(key, async (a) => {
    const r = method === 'GET' ? await a.get(url) : await a.post(url, { data: data ?? {} });
    let body: any = null;
    try {
      body = await r.json();
    } catch {
      body = null;
    }
    return { status: r.status(), body, message: body?.error?.message as string | undefined };
  });
}

interface Net {
  consult: Array<{ method: string; url: string; body: any; status?: number }>;
}
function watch(ctx: BrowserContext): Net {
  const n: Net = { consult: [] };
  ctx.on('request', (r) => {
    if (/\/ws\/rest\/v1\/agenticmrs\/consult/.test(r.url())) {
      let body: any = null;
      try {
        body = JSON.parse(r.postData() ?? 'null');
      } catch {
        body = r.postData();
      }
      n.consult.push({ method: r.method(), url: r.url().replace(/^.*\/ws\/rest\/v1\//, ''), body });
    }
  });
  ctx.on('response', (r) => {
    if (/\/ws\/rest\/v1\/agenticmrs\/consult/.test(r.url())) {
      const u = r.url().replace(/^.*\/ws\/rest\/v1\//, '');
      const row = [...n.consult].reverse().find((x) => x.url === u && x.method === r.request().method() && x.status === undefined);
      if (row) row.status = r.status();
    }
  });
  return n;
}

const bodyText = async (page: Page) => (await page.locator('body').innerText().catch(() => '')).replace(/\s+/g, ' ');
const btnState = async (page: Page, re: RegExp, scope?: string) => {
  const root = scope ? page.locator(scope).last() : page;
  const b = root.getByRole('button', { name: re }).last();
  if (!(await b.count()) || !(await b.isVisible().catch(() => false))) return 'absent';
  return (await b.isDisabled()) ? 'disabled' : 'enabled';
};
async function waitText(page: Page, re: RegExp, ms = 15_000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (re.test(await bodyText(page))) return true;
    await page.waitForTimeout(300);
  }
  return false;
}
async function notNow(page: Page) {
  // a midlevel signed in by cookie may get the supervisor question; this verify only wants it on Save
  const nn = page.getByRole('button', { name: /^Not now$/ });
  if (await nn.isVisible().catch(() => false)) await nn.click();
}

async function comboAria(page: Page) {
  return page.evaluate(() => {
    const cb = document.querySelector('[role="combobox"]') as HTMLInputElement | null;
    if (!cb) return null;
    const lb = cb.getAttribute('aria-controls') ? document.getElementById(cb.getAttribute('aria-controls')!) : null;
    const lbl = cb.id ? document.querySelector(`label[for="${cb.id}"]`) : null;
    const desc = (cb.getAttribute('aria-describedby') ?? '').split(' ').filter(Boolean).map((id) => document.getElementById(id)?.textContent?.trim()).filter(Boolean);
    const live = document.querySelector('[data-testid="combobox-live"]') as HTMLElement | null;
    return {
      label: lbl?.textContent?.trim() ?? cb.getAttribute('aria-label'),
      autocomplete: cb.getAttribute('aria-autocomplete'),
      expanded: cb.getAttribute('aria-expanded'),
      controlsListbox: lb?.getAttribute('role') ?? null,
      listboxLabel: lb?.getAttribute('aria-label') ?? null,
      activedescendant: cb.getAttribute('aria-activedescendant'),
      describedBy: desc,
      fontPx: getComputedStyle(cb).fontSize,
      heightPx: Math.round(cb.getBoundingClientRect().height),
      live: live ? { role: live.getAttribute('role'), ariaLive: live.getAttribute('aria-live'), text: live.textContent?.trim() } : null,
      options: lb ? Array.from(lb.querySelectorAll('[role="option"]')).map((o) => ({ id: o.id, text: (o as HTMLElement).innerText.replace(/\s+/g, ' ').trim(), selected: o.getAttribute('aria-selected'), h: Math.round(o.getBoundingClientRect().height), mark: (() => { const m = o.querySelector('mark'); if (!m) return null; const s = getComputedStyle(m); return { text: m.textContent, weight: s.fontWeight, underline: s.textDecorationLine }; })() })) : [],
    };
  });
}

async function fillNote(page: Page, text: string) {
  const areas = page.locator('main textarea');
  await areas.first().waitFor({ timeout: 20_000 });
  await areas.first().fill(text);
  for (let i = 1; i < Math.min(await areas.count(), 6); i++) {
    const a = areas.nth(i);
    if ((await a.isVisible().catch(() => false)) && !(await a.inputValue().catch(() => 'x'))) await a.fill('Zzwa VERIFY31 part (synthetic)');
  }
}

test(`@v31consult ${CFG}`, async ({ browser }) => {
  test.setTimeout(2_400_000);
  const api = await adminApi();
  const out = (row: Record<string, unknown>) => append('v31-consults.jsonl', { cfg: CFG, at: new Date().toISOString(), ...row });
  const created = (uuid: string | undefined, what: string) => uuid && append('consult-created.jsonl', { cfg: CFG, uuid, what });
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
  const row = async (u: string) => (await j(api, `${C}/${u}`)) as any;
  const prov = async (u: string) => (await j(api, `${REST}/provider?user=${(await j(api, `${REST}/user?username=${u}&v=custom:(uuid)`)).results[0].uuid}&v=custom:(uuid,display,person:(display))`)).results[0];
  const doc = await prov('doctor');
  const mid = await prov('midlevel');
  const pha = await prov('pharmacist');
  const adm = await prov('super_admin');
  const nur = await prov('nurse');
  const name = (p: any) => p.person.display as string;
  const visitNoteType = ((await j(api, `${REST}/encountertype?q=Visit%20Note&v=custom:(uuid,display)`)).results ?? []).find((x: any) => x.display === 'Visit Note')?.uuid;
  const encProviders = async (encUuid: string) =>
    ((await j(api, `${REST}/encounter/${encUuid}?v=custom:(uuid,encounterProviders:(voided,provider:(uuid,display),encounterRole:(uuid,display)))`)).encounterProviders ?? [])
      .filter((x: any) => !x.voided)
      .map((x: any) => ({ provider: x.provider.display, providerUuid: x.provider.uuid, role: x.encounterRole.display, roleUuid: x.encounterRole.uuid }));
  const request = async (key: string, body: Record<string, unknown>, what: string) => {
    const uuid = randomUUID();
    const r = await call(key, 'POST', C, { uuid, ...body });
    if (r.status === 201 || r.status === 200) created(uuid, what);
    return { uuid, ...r };
  };
  const clearSup = () => as('login-midlevel', async (a) => (await a.post(`${REST}/agenticmrs/me/supervisor`, { data: { supervisor: null } })).status());
  const tempAttrs: Array<{ prov: string; attr: string }> = [];

  out({ part: 'setup', doctor: doc.uuid, midlevel: mid.uuid, pharmacist: pha.uuid, admin: adm.uuid, nurse: nur.uuid, visitNoteType, clearSupervisor: await clearSup() });
  const P = await restPatient(api, { visit: true });
  out({ part: 'setup', patient: P.name, uuid: P.uuid, visit: P.visit });

  let C1: string | undefined; // doctor -> Clinical pharmacy (UI), answered by the pharmacist (UI)
  let C2: string | undefined; // doctor -> the midlevel (UI colleague), answered by the midlevel (UI, supervisor gate)

  // ------------------------------------------------------------------ A: doctor requests
  if (want('A')) {
    const D = await newCtx(browser, 'login-doctor', { width: VP[0], height: VP[1] }, THEME, false);
    const net = watch(D.ctx);
    const page = D.page;
    await rec('A', 'summary Consults section: Request (1 tap) opens Request a consult', async () => {
      await go(page, `/patient/${P.uuid}/summary`);
      const sec = page.locator('#amrs-consults-chart');
      await sec.scrollIntoViewIfNeeded({ timeout: 20_000 }).catch(() => undefined);
      await page.waitForTimeout(2500);
      const secText = ((await sec.innerText().catch(() => '')) || '').replace(/\s+/g, ' ').slice(0, 200);
      const req = sec.getByRole('button', { name: /^Request$/ });
      const has = await req.isVisible().catch(() => false);
      if (has) await req.click();
      await page.waitForTimeout(2000);
      const at = new URL(page.url()).pathname.replace(/^\/openmrs\/spa\/agenticmrs/, '');
      return fail({ secText, request: has, at, shot: await shot(page, `v31-${CFG}-A-summary-section`) }, has && /\/consults\/new$/.test(at) && /No consults for this patient/.test(secText));
    });
    await rec('A', 'form: Ask = A service, 13 service chips from the server, visit line; empty Send = errors + 0 POST; axe', async () => {
      if (!/\/consults\/new/.test(page.url())) await go(page, `/patient/${P.uuid}/consults/new`);
      await page.getByRole('radiogroup', { name: 'Ask' }).waitFor({ timeout: 20_000 });
      const svc = await page.getByRole('radio', { name: 'A service' }).getAttribute('aria-checked');
      const chips = await page.getByRole('group', { name: 'Service' }).getByRole('button').allInnerTexts();
      const servedSvcs = (((await call('login-doctor', 'GET', `${C}/services`)).body?.results ?? []) as Array<any>).map((x) => x.display);
      const txt = await bodyText(page);
      const posts0 = net.consult.filter((x) => x.method === 'POST').length;
      await page.getByRole('button', { name: 'Send consult request' }).last().click();
      await page.waitForTimeout(1200);
      const txt2 = await bodyText(page);
      const v = await axe(page);
      const posts = net.consult.filter((x) => x.method === 'POST').length - posts0;
      return fail({ serviceChecked: svc, chips: chips.map((c) => c.trim()), served: servedSvcs, visitLine: /Linked to the current visit/.test(txt), errors: { service: /Choose a service\./.test(txt2), question: /Write the question you want answered/.test(txt2) }, posts, axe: v, shot: await shot(page, `v31-${CFG}-A-form-empty`) },
        svc === 'true' && chips.length === 13 && servedSvcs.length === 13 && chips.every((c) => servedSvcs.includes(c.replace('✓', '').trim())) && /Choose a service\./.test(txt2) && /Write the question/.test(txt2) && posts === 0 && v.length === 0);
    });
    await rec('A', 'service request: Clinical pharmacy + Urgent + context, double tap Send = 1 row, toast, UUID v4 body', async () => {
      await page.getByRole('group', { name: 'Service' }).getByRole('button', { name: 'Clinical pharmacy' }).click();
      await page.getByLabel('Question (required)').fill('Zzwa VERIFY31: interaction check with the current medicines? (synthetic)');
      await page.getByRole('group', { name: 'Urgency' }).getByRole('button', { name: 'Urgent' }).click();
      await page.getByLabel('Context (optional)').fill('Zzwa synthetic context line');
      const v = await axe(page);
      const s1 = await shot(page, `v31-${CFG}-A-form-filled`);
      const p0 = net.consult.length;
      const send = page.getByRole('button', { name: 'Send consult request' }).last();
      await send.dblclick({ timeout: 8000 }).catch(async () => send.click());
      const toast = await waitText(page, /Consult request sent to Clinical pharmacy\./);
      await page.waitForTimeout(1500);
      const posts = net.consult.slice(p0).filter((x) => x.method === 'POST' && /consult$/.test(x.url));
      const b = posts[0]?.body ?? {};
      C1 = b.uuid;
      created(C1, 'A doctor -> Clinical pharmacy (UI)');
      const rows = ((await j(api, `${C}?patient=${P.uuid}`)).results ?? []) as Array<any>;
      const r1 = C1 ? await row(C1) : null;
      const at = new URL(page.url()).pathname.replace(/^\/openmrs\/spa\/agenticmrs/, '');
      return fail({ posts: posts.map((p) => ({ status: p.status, uuid: p.body?.uuid })), body: b, uuidIsV4: UUID_RE.test(String(b.uuid)), stringRefs: [b.patient, b.service, b.visit].every((x) => typeof x === 'string'), toast, rowsForPatient: rows.length, server: r1 && { status: r1.status, urgency: r1.urgency, service: r1.service?.display, visit: r1.visit?.uuid, context: r1.context }, at, axe: v, shots: [s1, await shot(page, `v31-${CFG}-A-sent`)] },
        posts.length >= 1 && new Set(posts.map((p) => p.body?.uuid)).size === 1 && UUID_RE.test(String(b.uuid)) && b.service === PHARMACY && b.urgency === 'URGENT' && b.visit === P.visit && toast && rows.length === 1 && r1?.status === 'REQUESTED' && v.length === 0);
    });
    await rec('A', 'chart: summary section + /patient/:uuid/consults list the consult', async () => {
      await go(page, `/patient/${P.uuid}/summary`);
      const sec = page.locator('#amrs-consults-chart');
      await sec.scrollIntoViewIfNeeded({ timeout: 20_000 }).catch(() => undefined);
      await page.waitForTimeout(2500);
      const secText = ((await sec.innerText().catch(() => '')) || '').replace(/\s+/g, ' ').slice(0, 300);
      await go(page, `/patient/${P.uuid}/consults`);
      const txt = await bodyText(page);
      const v = await axe(page);
      return fail({ secText, chartList: txt.slice(0, 400), docked: await btnState(page, /^Request a consult$/), axe: v, shot: await shot(page, `v31-${CFG}-A-chart-consults`) }, /Clinical pharmacy/.test(secText) && /Clinical pharmacy/.test(txt) && v.length === 0);
    });
    await rec('A', 'colleague type-ahead: combobox ARIA, 1 letter = no request, 2 letters = 1, never self / nurse; keys; axe with listbox', async () => {
      await go(page, `/patient/${P.uuid}/consults/new`);
      await page.getByRole('radio', { name: 'A colleague' }).click();
      const cb = page.getByRole('combobox', { name: 'Colleague' });
      await cb.waitFor({ timeout: 10_000 });
      const before = await comboAria(page);
      const q0 = net.consult.filter((x) => /consultants/.test(x.url)).length;
      await cb.pressSequentially('L', { delay: 60 });
      await page.waitForTimeout(900);
      const q1 = net.consult.filter((x) => /consultants/.test(x.url)).length - q0;
      await cb.pressSequentially('o', { delay: 60 });
      await page.getByRole('option').first().waitFor({ timeout: 10_000 }).catch(() => undefined);
      await page.waitForTimeout(800);
      const q2 = net.consult.filter((x) => /consultants/.test(x.url)).slice(q0).map((x) => x.url);
      const open = await comboAria(page);
      await cb.press('ArrowDown');
      await page.waitForTimeout(200);
      const afterDown = (await comboAria(page))?.activedescendant;
      const v = await axe(page);
      const s = await shot(page, `v31-${CFG}-A-colleague-list`);
      await cb.press('Escape');
      await page.waitForTimeout(300);
      const afterEsc = (await comboAria(page))?.expanded;
      await cb.press('ArrowDown');
      await page.waitForTimeout(400);
      const names = (open?.options ?? []).map((o) => o.text);
      return fail({ before, q1, q2, open, afterDown, afterEsc, axe: v, shot: s },
        before?.label === 'Colleague' && q1 === 0 && q2.length === 1 && /q=Lo/.test(q2[0]) && open?.expanded === 'true' && open?.controlsListbox === 'listbox' && names.some((n) => /Test Midlevel Login/.test(n)) && !names.some((n) => /Test Doctor Login|Test Nurse Login/.test(n)) && (open?.options ?? []).every((o) => o.h >= 44) && Boolean(afterDown) && afterEsc === 'false' && v.length === 0);
    });
    await rec('A', 'colleague request: pick the midlevel -> chosen row + Change, Send, toast', async () => {
      const opt = page.getByRole('option', { name: /Test Midlevel Login/ }).first();
      if (!(await opt.isVisible().catch(() => false))) {
        await page.getByRole('combobox', { name: 'Colleague' }).fill('Lo');
        await opt.waitFor({ timeout: 10_000 });
      }
      await opt.click();
      await page.waitForTimeout(500);
      const chosen = ((await page.getByTestId('consultant-chosen').innerText().catch(() => '')) || '').replace(/\s+/g, ' ');
      const change = await page.getByRole('button', { name: /^Change colleague, now Test Midlevel Login/ }).isVisible().catch(() => false);
      await page.getByLabel('Question (required)').fill('Zzwa VERIFY31: please review the plan (synthetic)');
      const v = await axe(page);
      const p0 = net.consult.length;
      await page.getByRole('button', { name: 'Send consult request' }).last().click();
      const toast = await waitText(page, /Consult request sent to Test Midlevel Login\./);
      const post = net.consult.slice(p0).find((x) => x.method === 'POST' && /consult$/.test(x.url));
      C2 = post?.body?.uuid;
      created(C2, 'A doctor -> midlevel colleague (UI)');
      const r2 = C2 ? await row(C2) : null;
      return fail({ chosen, change, body: post?.body, status: post?.status, toast, server: r2 && { status: r2.status, consultant: r2.consultant?.display, assignee: r2.assignee?.display, urgency: r2.urgency }, axe: v, shot: await shot(page, `v31-${CFG}-A-colleague-sent`) },
        /Test Midlevel Login/.test(chosen) && change && post?.body?.consultant === mid.uuid && toast && r2?.status === 'REQUESTED' && r2?.urgency === 'ROUTINE' && v.length === 0);
    });
    out({ part: 'A', net: net.consult.map((x) => `${x.method} ${x.status ?? '-'} ${x.url.slice(0, 80)}`) });
    await D.ctx.close();
  }

  // ------------------------------------------------------------------ B/C/D: pharmacist
  if (want('B')) {
    const C3 = await request('login-doctor', { patient: P.uuid, visit: P.visit, service: PHARMACY, question: 'Zzwa VERIFY31 C3 second-member check (synthetic)' }, 'D doctor -> Clinical pharmacy (REST)');
    const C4 = await request('login-doctor', { patient: P.uuid, service: PHARMACY, question: 'Zzwa VERIFY31 C4 decline check (synthetic)', urgency: 'EMERGENCY' }, 'C doctor -> Clinical pharmacy EMERGENCY (REST)');
    out({ part: 'B', setup: { C3: C3.status, C4: C4.status } });
    const Ph = await newCtx(browser, 'login-pharmacist', { width: VP[0], height: VP[1] }, THEME, false);
    const net = watch(Ph.ctx);
    const page = Ph.page;
    await rec('B', 'Today tile "Consults for me" + inbox: emergency first; no request UI for the pharmacist', async () => {
      await go(page, '/today');
      await page.waitForTimeout(2000);
      const tile = await page.evaluate(() => Array.from(document.querySelectorAll('button, a, [role="button"]')).map((b) => b.getAttribute('aria-label') ?? '').find((l) => /waiting for you|Consults for me\./.test(l)) ?? null);
      await go(page, '/consults');
      const txt = await bodyText(page);
      const v = await axe(page);
      const s = await shot(page, `v31-${CFG}-B-inbox`);
      const iE = txt.indexOf('C4 decline'), iU = txt.indexOf('interaction check');
      const order = (await page.locator('main li, main [role="listitem"]').allInnerTexts().catch(() => [])).map((x) => x.replace(/\s+/g, ' ').slice(0, 90));
      await go(page, `/patient/${P.uuid}/consults`);
      const reqBtn = await btnState(page, /^Request a consult$/);
      const reqNet = net.consult.filter((x) => x.method === 'POST').length;
      return fail({ tile, order, idxEmergencyVsUrgent: [iE, iU], requestButton: reqBtn, posts: reqNet, axe: v, shot: s }, Boolean(tile && /3 consults waiting for you, 1 emergency, 1 urgent/.test(tile)) && /Test Doctor Login|Clinical pharmacy/.test(txt) && reqBtn === 'absent' && v.length === 0);
    });
    await rec('B', 'one consult: banner gate (patient read delayed 5 s): actions off + loading words, then on', async () => {
      let delayed = 0;
      const delay = async (route: any) => {
        delayed++;
        await new Promise((r) => setTimeout(r, 5000));
        await route.continue();
      };
      await page.route(new RegExp(`/ws/fhir2/R4/Patient/${P.uuid}`), delay);
      await page.route(new RegExp(`/ws/rest/v1/patient/${P.uuid}`), delay);
      await page.goto(`${SPA}/consult/${C1}`);
      await page.getByRole('button', { name: /^Accept$/ }).last().waitFor({ timeout: 20_000 }).catch(() => undefined);
      const early = { accept: await btnState(page, /^Accept$/), answer: await btnState(page, /^Write answer$/), decline: await btnState(page, /^Decline…$/), loading: /Loading the patient's name and ID/.test(await bodyText(page)) };
      const sEarly = await shot(page, `v31-${CFG}-B-banner-loading`);
      await page.unroute(new RegExp(`/ws/fhir2/R4/Patient/${P.uuid}`));
      await page.unroute(new RegExp(`/ws/rest/v1/patient/${P.uuid}`));
      await waitText(page, new RegExp(P.family), 20_000);
      await page.waitForTimeout(1000);
      const late = { accept: await btnState(page, /^Accept$/), answer: await btnState(page, /^Write answer$/), decline: await btnState(page, /^Decline…$/), name: new RegExp(P.family).test(await bodyText(page)) };
      const txt = await bodyText(page);
      const v = await axe(page);
      return fail({ delayed, early, late, card: { question: /interaction check/.test(txt), context: /synthetic context line/.test(txt), urgent: /Urgent/.test(txt), nobodyYet: /Nobody yet/.test(txt) }, axe: v, shots: [sEarly, await shot(page, `v31-${CFG}-B-consult`)] },
        delayed > 0 && early.accept === 'disabled' && early.answer === 'disabled' && early.loading && late.accept === 'enabled' && late.answer === 'enabled' && late.name && v.length === 0);
    });
    await rec('B', 'Accept (1 tap): toast, ACCEPTED, assignee = pharmacist', async () => {
      await page.getByRole('button', { name: /^Accept$/ }).last().click();
      const toast = await waitText(page, /Accepted\. Test Doctor Login can see that you are on it\./);
      const r = await row(C1!);
      return fail({ toast, status: r.status, assignee: r.assignee?.display, allowed: r.allowedActions }, toast && r.status === 'ACCEPTED' && r.assignee?.uuid === pha.uuid);
    });
    await rec('B', 'Write answer -> note with consult card -> Save and answer -> back, "Answered by", CLOSED, creator = pharmacist', async () => {
      await page.getByRole('button', { name: /^Write answer$/ }).last().click();
      await page.waitForURL(/notes\/new\?consult=/, { timeout: 20_000 });
      // the card label is upper-cased by CSS (innerText follows text-transform): read textContent of the card
      await page.getByTestId('consult-answering').waitFor({ timeout: 15_000 }).catch(() => undefined);
      const cardText = ((await page.getByTestId('consult-answering').textContent().catch(() => null)) ?? '').replace(/\s+/g, ' ').slice(0, 160) || null;
      const card = /Answering a consult from Test Doctor Login/.test(String(cardText));
      await fillNote(page, 'Zzwa VERIFY31 consult answer from pharmacy (synthetic).');
      const v = await axe(page);
      const s1 = await shot(page, `v31-${CFG}-B-answer-note`);
      const save = await btnState(page, /^Save and answer$/);
      await page.getByRole('button', { name: /^Save and answer$/ }).last().click();
      const toast = await waitText(page, /Note saved\. Consult answered and closed\./, 25_000);
      await page.waitForURL(new RegExp(`/consult/${C1}`), { timeout: 20_000 }).catch(() => undefined);
      await page.waitForTimeout(2000);
      const tA = Date.now();
      let txt = await bodyText(page);
      const staleAtReturn = !/Answered by/.test(txt);
      while (!/Answered by/.test(txt) && Date.now() - tA < 15_000) {
        await page.waitForTimeout(500);
        txt = await bodyText(page);
      }
      const answeredShownAfterMs = /Answered by/.test(txt) ? Date.now() - tA : null;
      const bannerAfterReturn = { name: new RegExp(P.family).test(txt), loading: /Loading the patient's name and ID/.test(txt) };
      out({ part: 'B', name: 'return from Save and answer: consult screen shows the answer (BUG-0321) and the patient banner (BUG-0320)', verdict: !staleAtReturn && bannerAfterReturn.name ? 'PASS' : 'FAIL', detail: { staleAtReturn, answeredShownAfterMs, bannerAfterReturn, shot: await shot(page, `v31-${CFG}-B-return-state`) } });
      const r = await row(C1!);
      const answers = net.consult.filter((x) => /\/answer$/.test(x.url));
      return fail({ card, cardText, bannerAfterReturn, staleAtReturn, answeredShownAfterMs, save, toast, at: new URL(page.url()).pathname.slice(-50), answeredBy: (txt.match(/Answered by [^·]+/) ?? [])[0], status: r.status, creator: r.responseEncounter?.creator?.display, answers: answers.map((a) => ({ status: a.status, body: a.body })), axe: v, shots: [s1, await shot(page, `v31-${CFG}-B-answered`)] },
        card && save === 'enabled' && toast && r.status === 'CLOSED' && /Pharmacist/.test(String(r.responseEncounter?.creator?.display)) && answers.length === 1 && answers[0].body?.close === true && v.length === 0);
    });
    await rec('B', 'in-app: inbox row tap -> consult screen, banner shows the patient, actions on', async () => {
      await go(page, '/consults');
      const rowEl = page.getByRole('button', { name: /C4 decline check/ }).first();
      const viaBtn = await rowEl.isVisible().catch(() => false);
      if (viaBtn) await rowEl.click();
      else await page.getByText(/C4 decline check/).first().click();
      await page.waitForURL(new RegExp(`/consult/${C4.uuid}`), { timeout: 15_000 }).catch(() => undefined);
      const t0 = Date.now();
      const name = await waitText(page, new RegExp(P.family), 20_000);
      const ms = Date.now() - t0;
      const loading = /Loading the patient's name and ID/.test(await bodyText(page));
      const decline = await btnState(page, /^Decline…$/);
      return fail({ viaBtn, at: new URL(page.url()).pathname.slice(-44), name, ms, loading, decline, shot: await shot(page, `v31-${CFG}-B-inapp-row`) }, name && !loading && decline === 'enabled');
    });
    await rec('C', 'Decline: sheet, empty reason refused (0 POST), with a reason -> DECLINED, toast', async () => {
      if (!new RegExp(`/consult/${C4.uuid}`).test(page.url())) await go(page, `/consult/${C4.uuid}`);
      await waitText(page, new RegExp(P.family), 20_000);
      await page.getByRole('button', { name: /^Decline…$/ }).last().click();
      const sheet = page.getByRole('dialog', { name: 'Decline this consult?' });
      await sheet.waitFor({ timeout: 10_000 });
      const d0 = net.consult.filter((x) => /\/decline$/.test(x.url)).length;
      await sheet.getByRole('button', { name: /^Decline$/ }).click();
      await page.waitForTimeout(1000);
      const err = /Write why you are declining \(at least 3 letters\)\./.test(await sheet.innerText());
      const d1 = net.consult.filter((x) => /\/decline$/.test(x.url)).length - d0;
      const v = await axe(page);
      const s1 = await shot(page, `v31-${CFG}-C-decline-empty`);
      await sheet.getByLabel('Reason (required)').fill('Zzwa not my area, please ask general medicine (synthetic)');
      await sheet.getByRole('button', { name: /^Decline$/ }).click();
      const toast = await waitText(page, /Declined\. Test Doctor Login sees your reason\./);
      const r = await row(C4.uuid);
      return fail({ err, postsWithEmpty: d1, toast, status: r.status, reason: r.declineReason, axe: v, shots: [s1, await shot(page, `v31-${CFG}-C-declined`)] }, err && d1 === 0 && toast && r.status === 'DECLINED' && /not my area/.test(String(r.declineReason)) && v.length === 0);
    });
    await rec('B', 'in-app re-open of a consult already read (back, tap the same row): banner + actions', async () => {
      await go(page, '/consults');
      await page.getByRole('button', { name: /C3 second-member check/ }).first().click();
      await page.waitForURL(new RegExp(`/consult/${C3.uuid}`), { timeout: 15_000 }).catch(() => undefined);
      const first = await waitText(page, new RegExp(P.family), 20_000);
      await page.goBack();
      await page.getByRole('button', { name: /C3 second-member check/ }).first().waitFor({ timeout: 15_000 });
      await page.getByRole('button', { name: /C3 second-member check/ }).first().click();
      await page.waitForURL(new RegExp(`/consult/${C3.uuid}`), { timeout: 15_000 }).catch(() => undefined);
      const second = await waitText(page, new RegExp(P.family), 15_000);
      const txt = await bodyText(page);
      return fail({ first, second, loading: /Loading the patient's name and ID/.test(txt), accept: await btnState(page, /^Accept$/), shot: await shot(page, `v31-${CFG}-B-reopen`) }, first && second && (await btnState(page, /^Accept$/)) === 'enabled');
    });
    await rec('D', 'second member: midlevel joins Clinical pharmacy + accepts; pharmacist taps Accept -> server words, nothing changes', async () => {
      await go(page, `/consult/${C3.uuid}`);
      await waitText(page, new RegExp(P.family), 20_000);
      const before = await btnState(page, /^Accept$/);
      const at = await api.post(`${REST}/provider/${mid.uuid}/attribute`, { data: { attributeType: SVC_ATTR, value: PHARMACY } });
      const attr = (await at.json().catch(() => ({})))?.uuid;
      if (attr) tempAttrs.push({ prov: mid.uuid, attr });
      const midAccept = await call('login-midlevel', 'POST', `${C}/${C3.uuid}/accept`, {});
      await page.getByRole('button', { name: /^Accept$/ }).last().click();
      const words = await waitText(page, /already accepted by Test Midlevel Login/);
      const txt = await bodyText(page);
      const rest = await call('login-pharmacist', 'POST', `${C}/${C3.uuid}/accept`, {});
      const r = await row(C3.uuid);
      return fail({ before, attrStatus: at.status(), midAccept: midAccept.status, uiWords: (txt.match(/Not done\.[^.]*\.[^.]*\./) ?? [])[0], restStatus: rest.status, restMessage: rest.message, status: r.status, assignee: r.assignee?.display, shot: await shot(page, `v31-${CFG}-D-second-member`) },
        before === 'enabled' && at.status() === 201 && midAccept.status === 200 && words && rest.status === 400 && /already accepted by/.test(String(rest.message)) && r.assignee?.uuid === mid.uuid);
    });
    for (const t of tempAttrs.splice(0)) out({ part: 'D', removeTempAttribute: (await api.delete(`${REST}/provider/${t.prov}/attribute/${t.attr}?reason=VERIFY31`)).status() });
    out({ part: 'B', net: net.consult.map((x) => `${x.method} ${x.status ?? '-'} ${x.url.slice(0, 80)}`) });
    await Ph.ctx.close();
  }

  // ------------------------------------------------------------------ E: doctor sees the outcome, withdraws
  if (want('E')) {
    const C5 = await request('login-doctor', { patient: P.uuid, service: PHARMACY, question: 'Zzwa VERIFY31 C5 withdraw check (synthetic)' }, 'E doctor -> Clinical pharmacy (REST, withdrawn)');
    const D = await newCtx(browser, 'login-doctor', { width: VP[0], height: VP[1] }, THEME, false);
    const net = watch(D.ctx);
    const page = D.page;
    await rec('E', 'Today "My consult requests" tile + Tasks news alert (answered / declined)', async () => {
      await go(page, '/today');
      await page.waitForTimeout(2000);
      const tile = await page.evaluate(() => Array.from(document.querySelectorAll('button, a, [role="button"]')).map((b) => b.getAttribute('aria-label') ?? '').find((l) => /^My consult requests:/.test(l)) ?? null);
      await go(page, '/tasks');
      await page.waitForTimeout(2000);
      const txt = await bodyText(page);
      const alert = (txt.match(/\d+ of your consults (were|was) answered or declined\.|[^.]* (answered|declined) your consult for [^.]*\./) ?? [])[0] ?? null;
      const v = await axe(page);
      return fail({ tile, alert, seeThem: /See them|Read the answer|See why/.test(txt), axe: v, shot: await shot(page, `v31-${CFG}-E-tasks-news`) }, Boolean(tile && /answered or declined/.test(tile) && !/0 answered/.test(tile)) && Boolean(alert) && v.length === 0);
    });
    await rec('E', 'answered consult as the requester: "Answered by", Read the consult note, no consultant buttons', async () => {
      await go(page, `/consult/${C1}`);
      await waitText(page, /Answered by/, 20_000);
      const txt = await bodyText(page);
      const v = await axe(page);
      return fail({ answeredBy: (txt.match(/Answered by [^·]+/) ?? [])[0], readNote: await btnState(page, /^Read the consult note$/), accept: await btnState(page, /^Accept$/), answer: await btnState(page, /^Write answer$/), axe: v, shot: await shot(page, `v31-${CFG}-E-answered`) },
        /Answered by Test Pharmacist Login/.test(txt) && (await btnState(page, /^Read the consult note$/)) === 'enabled' && (await btnState(page, /^Accept$/)) === 'absent' && v.length === 0);
    });
    await rec('E', 'declined consult as the requester: reason shown', async () => {
      const rows = ((await call('login-doctor', 'GET', `${C}?requester=me`)).body?.results ?? []) as Array<any>;
      const dec = rows.find((r) => r.status === 'DECLINED' && r.patient?.uuid === P.uuid);
      if (!dec) return { __fail: true, why: 'no declined row' };
      await go(page, `/consult/${dec.uuid}`);
      await waitText(page, /Declined by/, 20_000);
      const txt = await bodyText(page);
      return fail({ declinedBy: (txt.match(/Declined by [^·]+/) ?? [])[0], reason: (txt.match(/Reason: [^.]+/) ?? [])[0], shot: await shot(page, `v31-${CFG}-E-declined`) }, /Declined by Test Pharmacist Login/.test(txt) && /Reason: Zzwa not my area/.test(txt));
    });
    await rec('E', 'Withdraw (sheet, reason optional) -> WITHDRAWN, toast; consultant can no longer accept', async () => {
      await go(page, `/consult/${C5.uuid}`);
      await waitText(page, new RegExp(P.family), 20_000);
      const hint = /Waiting for Clinical pharmacy\. You can withdraw it while it is open\./.test(await bodyText(page));
      await page.getByRole('button', { name: /^Withdraw$/ }).last().click();
      const sheet = page.getByRole('dialog', { name: 'Withdraw this consult?' });
      await sheet.waitFor({ timeout: 10_000 });
      const v = await axe(page);
      const s1 = await shot(page, `v31-${CFG}-E-withdraw-sheet`);
      await sheet.getByRole('button', { name: /^Withdraw$/ }).click();
      const toast = await waitText(page, /Consult withdrawn\./);
      const r = await row(C5.uuid);
      const late = await call('login-pharmacist', 'POST', `${C}/${C5.uuid}/accept`, {});
      return fail({ hint, toast, status: r.status, pharmacistAcceptAfter: late.status, message: late.message, axe: v, shots: [s1, await shot(page, `v31-${CFG}-E-withdrawn`)] }, hint && toast && r.status === 'WITHDRAWN' && late.status === 400 && v.length === 0);
    });
    out({ part: 'E', net: net.consult.map((x) => `${x.method} ${x.status ?? '-'} ${x.url.slice(0, 80)}`) });
    await D.ctx.close();
  }

  // ------------------------------------------------------------------ F: midlevel answers with the supervisor gate
  if (want('F') && C2) {
    await clearSup();
    const M = await newCtx(browser, 'login-midlevel', { width: VP[0], height: VP[1] }, THEME, false);
    const net = watch(M.ctx);
    const page = M.page;
    await rec('F', 'midlevel: inbox lists the colleague consult; Accept', async () => {
      await go(page, '/consults');
      await notNow(page);
      const txt = await bodyText(page);
      await go(page, `/consult/${C2}`);
      await notNow(page);
      await waitText(page, new RegExp(P.family), 20_000);
      await page.getByRole('button', { name: /^Accept$/ }).last().click();
      const toast = await waitText(page, /Accepted\./);
      const r = await row(C2!);
      return fail({ inboxHasIt: /please review the plan/.test(txt), toast, status: r.status }, /please review the plan/.test(txt) && toast && r.status === 'ACCEPTED');
    });
    await rec('F', 'Write answer: supervisor gate (Save and answer off) -> sheet -> doctor -> Save and answer -> CLOSED, note has 2 providers', async () => {
      await page.getByRole('button', { name: /^Write answer$/ }).last().click();
      await page.waitForURL(/notes\/new\?consult=/, { timeout: 20_000 });
      await notNow(page);
      await fillNote(page, 'Zzwa VERIFY31 midlevel consult answer (synthetic).');
      await page.waitForTimeout(800);
      const save0 = await btnState(page, /^Save and answer$/);
      const gate = /Choose your supervising doctor first/.test(await bodyText(page));
      const gateBtn = await page.getByTestId('supervisor-gate-open').isVisible().catch(() => false);
      const v0 = await axe(page);
      const s0 = await shot(page, `v31-${CFG}-F-gate`);
      if (gateBtn) {
        await page.getByTestId('supervisor-gate-open').click();
        const sheet = page.getByRole('dialog', { name: 'Who is supervising you today?' });
        await sheet.waitFor({ timeout: 10_000 });
        await sheet.getByRole('combobox', { name: 'Supervising doctor' }).pressSequentially('Lo', { delay: 60 });
        await sheet.getByRole('option', { name: /Test Doctor Login/ }).first().click();
        await sheet.getByRole('button', { name: 'Save supervising doctor' }).click();
        await sheet.waitFor({ state: 'detached', timeout: 15_000 }).catch(() => undefined);
        await page.waitForTimeout(1200);
      }
      const save1 = await btnState(page, /^Save and answer$/);
      const kept = /midlevel consult answer/.test(await page.locator('main textarea').first().inputValue().catch(() => ''));
      await page.getByRole('button', { name: /^Save and answer$/ }).last().click();
      const toast = await waitText(page, /Note saved\. Consult answered and closed\./, 25_000);
      await page.waitForTimeout(2000);
      const r = await row(C2!);
      const enc = r.responseEncounter?.uuid;
      const ps = enc ? await encProviders(enc) : [];
      return fail({ save0, gate, gateBtn, save1, textKept: kept, toast, status: r.status, creator: r.responseEncounter?.creator?.display, providers: ps, axeGate: v0, shots: [s0, await shot(page, `v31-${CFG}-F-answered`)] },
        save0 === 'disabled' && gate && gateBtn && save1 === 'enabled' && kept && toast && r.status === 'CLOSED' && ps.length === 2 && ps.some((p: any) => p.providerUuid === doc.uuid && p.roleUuid === SUP_ROLE) && ps.some((p: any) => p.providerUuid === mid.uuid) && v0.length === 0);
    });
    out({ part: 'F', net: net.consult.map((x) => `${x.method} ${x.status ?? '-'} ${x.url.slice(0, 80)}`), clearSupervisor: await clearSup() });
    await M.ctx.close();
  }

  // ------------------------------------------------------------------ G: super_admin both sides
  if (want('G')) {
    const C6 = await request('login-doctor', { patient: P.uuid, consultant: adm.uuid, question: 'Zzwa VERIFY31 C6 for the admin (synthetic)' }, 'G doctor -> admin colleague (REST)');
    const A = await newCtx(browser, 'login-super_admin', { width: VP[0], height: VP[1] }, THEME, false);
    const net = watch(A.ctx);
    const page = A.page;
    let GA: string | undefined;
    await rec('G', 'admin requests General medicine (UI); the doctor (member) sees it in Consults for me', async () => {
      await go(page, `/patient/${P.uuid}/consults/new`);
      await page.getByRole('group', { name: 'Service' }).getByRole('button', { name: 'General medicine' }).click();
      await page.getByLabel('Question (required)').fill('Zzwa VERIFY31 admin asks general medicine (synthetic)');
      const p0 = net.consult.length;
      await page.getByRole('button', { name: 'Send consult request' }).last().click();
      const toast = await waitText(page, /Consult request sent to General medicine\./);
      GA = net.consult.slice(p0).find((x) => x.method === 'POST' && /consult$/.test(x.url))?.body?.uuid;
      created(GA, 'G admin -> General medicine (UI)');
      const docInbox = ((await call('login-doctor', 'GET', `${C}?assignee=me&status=REQUESTED,ACCEPTED`)).body?.results ?? []).map((x: any) => x.uuid);
      return fail({ toast, uuid: GA, doctorInboxHasIt: docInbox.includes(GA) }, toast && Boolean(GA) && docInbox.includes(GA));
    });
    await rec('G', 'admin withdraws own request (UI)', async () => {
      await go(page, `/consult/${GA}`);
      await waitText(page, new RegExp(P.family), 20_000);
      await page.getByRole('button', { name: /^Withdraw$/ }).last().click();
      const sheet = page.getByRole('dialog', { name: 'Withdraw this consult?' });
      await sheet.waitFor({ timeout: 10_000 });
      await sheet.getByRole('button', { name: /^Withdraw$/ }).click();
      const toast = await waitText(page, /Consult withdrawn\./);
      return fail({ toast, status: (await row(GA!)).status }, toast && (await row(GA!)).status === 'WITHDRAWN');
    });
    await rec('G', 'admin answers a consult sent to them: Accept, Write answer, Save and answer (no supervisor gate) -> CLOSED', async () => {
      await go(page, '/today');
      await page.waitForTimeout(1500);
      const tile = await page.evaluate(() => Array.from(document.querySelectorAll('button, a, [role="button"]')).map((b) => b.getAttribute('aria-label') ?? '').find((l) => /waiting for you/.test(l)) ?? null);
      await go(page, `/consult/${C6.uuid}`);
      await waitText(page, new RegExp(P.family), 20_000);
      await page.getByRole('button', { name: /^Accept$/ }).last().click();
      await waitText(page, /Accepted\./);
      await page.getByRole('button', { name: /^Write answer$/ }).last().click();
      await page.waitForURL(/notes\/new\?consult=/, { timeout: 20_000 });
      await fillNote(page, 'Zzwa VERIFY31 admin consult answer (synthetic).');
      const gate = /Choose your supervising doctor first/.test(await bodyText(page));
      await page.getByRole('button', { name: /^Save and answer$/ }).last().click();
      const toast = await waitText(page, /Note saved\. Consult answered and closed\./, 25_000);
      const r = await row(C6.uuid);
      return fail({ tile, gate, toast, status: r.status, creator: r.responseEncounter?.creator?.display, shot: await shot(page, `v31-${CFG}-G-admin-answered`) }, Boolean(tile) && !gate && toast && r.status === 'CLOSED');
    });
    out({ part: 'G', net: net.consult.map((x) => `${x.method} ${x.status ?? '-'} ${x.url.slice(0, 80)}`) });
    await A.ctx.close();
  }

  // ------------------------------------------------------------------ H: personas without consults
  if (want('H')) {
    for (const key of ['login-nurse', 'login-clerk', 'login-lab_tech']) {
      await rec('H', `${key}: no consult UI, no /agenticmrs/consult request`, async () => {
        const X = await newCtx(browser, key, { width: VP[0], height: VP[1] }, THEME, true);
        const reqs: Array<string> = [];
        X.ctx.on('request', (r) => /\/ws\/rest\/v1\/agenticmrs\/consult/.test(r.url()) && reqs.push(`${r.method()} ${r.url().replace(/^.*\/ws\//, '')}`));
        const seen: Record<string, unknown> = {};
        for (const r of ['/today', '/tasks', `/patient/${P.uuid}/summary`, `/patient/${P.uuid}/consults`, '/consults', `/consult/${C1}`]) {
          await go(X.page, r);
          if (/summary/.test(r)) {
            await X.page.locator('main').evaluate((m) => window.scrollTo(0, m.scrollHeight)).catch(() => undefined);
            await X.page.waitForTimeout(2500);
          }
          const txt = await bodyText(X.page);
          seen[r.replace(P.uuid, 'P').replace(String(C1), 'C1')] = {
            consultWords: (txt.match(/Consults for me|My consult requests|Request a consult|Consult request|Clinical pharmacy|interaction check/g) ?? []).slice(0, 4),
            notAvailable: /Not available for your role|Consults are not set up/.test(txt),
            at: new URL(X.page.url()).pathname.replace(/^\/openmrs\/spa\/agenticmrs/, '').replace(P.uuid, 'P'),
            head: txt.slice(0, 120),
            section: await X.page.locator('#amrs-consults-chart').count(),
          };
        }
        await go(X.page, '/today');
        await X.page.getByTestId('menu-button').click().catch(() => undefined);
        await X.page.waitForTimeout(900);
        const menu = await bodyText(X.page);
        const menuHits = (menu.match(/Consults for me|My consult requests/g) ?? []);
        const s = await shot(X.page, `v31-${CFG}-H-${key}-menu`);
        await X.ctx.close();
        // a direct link may show the not-available screen (its title names the screen); any consult content or action is a leak
        const leaked = Object.values(seen).some((x: any) => x.section > 0 || x.consultWords.some((w: string) => /Clinical pharmacy|interaction check|Request a consult/.test(w)) || (!x.notAvailable && x.consultWords.length > 0));
        return fail({ requests: reqs, seen, menuHits, aborted: X.aborted, shot: s }, reqs.length === 0 && menuHits.length === 0 && !leaked);
      });
    }
  }

  // ------------------------------------------------------------------ N: negatives
  if (want('N')) {
    await rec('N', 'SEC-1503 via the UI: doctor added as provider to a colleague note; /answer rewritten to it = 400, server words shown, consult stays ACCEPTED', async () => {
      const C7 = await request('login-midlevel', { patient: P.uuid, consultant: doc.uuid, question: 'Zzwa VERIFY31 C7 SEC-1503 probe (synthetic)' }, 'N midlevel -> doctor (REST, SEC-1503)');
      if (C7.status !== 201 && C7.status !== 200) return { __fail: true, why: 'C7 not created', C7 };
      await new Promise((r) => setTimeout(r, 1500));
      const colleague = await as('login-pharmacist', async (a) => {
        const r = await a.post(`${REST}/encounter`, { data: { patient: P.uuid, encounterType: visitNoteType, location: LOCATION, visit: P.visit, encounterDatetime: new Date(Date.now() - 5_000).toISOString().replace('Z', '+0000'), encounterProviders: [{ provider: pha.uuid, encounterRole: CLINICIAN_ROLE }] } });
        return { status: r.status(), uuid: (await r.json().catch(() => ({})))?.uuid as string | undefined };
      });
      // doctor adds themself as an encounter provider of the colleague's note
      const addSelf = await as('login-doctor', async (a) => (await a.post(`${REST}/encounter/${colleague.uuid}`, { data: { encounterProviders: [{ provider: doc.uuid, encounterRole: CLINICIAN_ROLE }] } })).status());
      let addedBy = 'doctor';
      let providers = colleague.uuid ? await encProviders(colleague.uuid) : [];
      if (!providers.some((p: any) => p.providerUuid === doc.uuid)) {
        addedBy = `admin (doctor got ${addSelf})`;
        await api.post(`${REST}/encounter/${colleague.uuid}`, { data: { encounterProviders: [{ provider: doc.uuid, encounterRole: CLINICIAN_ROLE }] } });
        providers = await encProviders(colleague.uuid!);
      }
      const D = await newCtx(browser, 'login-doctor', { width: VP[0], height: VP[1] }, THEME, false);
      const net = watch(D.ctx);
      const page = D.page;
      let rewritten = 0;
      await page.route(new RegExp(`/agenticmrs/consult/${C7.uuid}/answer`), async (route) => {
        if (rewritten++ === 0) {
          const b = JSON.parse(route.request().postData() ?? '{}');
          return route.continue({ postData: JSON.stringify({ ...b, encounter: colleague.uuid }) });
        }
        return route.continue();
      });
      await go(page, `/consult/${C7.uuid}`);
      await waitText(page, new RegExp(P.family), 20_000);
      await page.getByRole('button', { name: /^Accept$/ }).last().click();
      await waitText(page, /Accepted\./);
      await page.getByRole('button', { name: /^Write answer$/ }).last().click();
      await page.waitForURL(/notes\/new\?consult=/, { timeout: 20_000 });
      await fillNote(page, 'Zzwa VERIFY31 doctor answer, SEC-1503 probe (synthetic).');
      await page.getByRole('button', { name: /^Save and answer$/ }).last().click();
      const words = await waitText(page, /must be one you wrote/, 25_000);
      const txt1 = await bodyText(page);
      const s1 = await shot(page, `v31-${CFG}-N-sec1503-refused`);
      const r1 = await row(C7.uuid);
      const ans = net.consult.filter((x) => /\/answer$/.test(x.url));
      await page.unroute(new RegExp(`/agenticmrs/consult/${C7.uuid}/answer`));
      if (!new RegExp(`/consult/${C7.uuid}$`).test(page.url())) await go(page, `/consult/${C7.uuid}`);
      await waitText(page, /Your consult note is saved, but the consult is not marked answered yet\./, 15_000);
      const savedLine = /Your consult note is saved, but the consult is not marked answered yet\./.test(await bodyText(page));
      const markAtOnce = await btnState(page, /^Mark answered with your note$/);
      // the action stays off until the banner shows the patient (BUG-0280 gate): wait up to 30 s, record how long
      const tm = Date.now();
      let mark = markAtOnce;
      while (mark !== 'enabled' && Date.now() - tm < 30_000) {
        await page.waitForTimeout(500);
        mark = await btnState(page, /^Mark answered with your note$/);
      }
      const markWaitMs = Date.now() - tm;
      const bannerName = new RegExp(P.family).test(await bodyText(page));
      const bannerLoading = /Loading the patient's name and ID/.test(await bodyText(page));
      const sStuck = await shot(page, `v31-${CFG}-N-sec1503-mark-state`);
      let afterReload: Record<string, unknown> | undefined;
      if (mark !== 'enabled') {
        // in-app arrival from the note kept the banner loading: does a reload (which drops the in-memory link) differ?
        await go(page, `/consult/${C7.uuid}`);
        await page.waitForTimeout(3000);
        const t2 = await bodyText(page);
        afterReload = { name: new RegExp(P.family).test(t2), loading: /Loading the patient's name and ID/.test(t2), savedLine: /Your consult note is saved/.test(t2), mark: await btnState(page, /^Mark answered with your note$/), answer: await btnState(page, /^Write answer$/) };
      }
      if (mark === 'enabled') await page.getByRole('button', { name: /^Mark answered with your note$/ }).last().click();
      await page.waitForTimeout(3000);
      const r2 = await row(C7.uuid);
      const s2 = await shot(page, `v31-${CFG}-N-sec1503-recovered`);
      await D.ctx.close();
      out({ part: 'N', name: 'after a refused /answer: "Mark answered with your note" recovers (BUG-0320)', verdict: mark === 'enabled' && r2.status === 'CLOSED' ? 'PASS' : 'FAIL', detail: { markAtOnce, markWaitMs, bannerName, bannerLoading, afterReload, statusAfterMark: r2.status, shot: sStuck } });
      return fail({ markAtOnce, markWaitMs, bannerName, bannerLoading, afterReload, stuckShot: sStuck, colleagueNote: colleague, addSelfStatus: addSelf, addedBy, providers, firstAnswer: ans[0] && { status: ans[0].status }, uiWords: (txt1.match(/Note saved\. The consult was not marked answered[^]*?wrote[^.]*\.?/) ?? [])[0]?.slice(0, 200), statusAfterRefusal: r1.status, savedLine, mark, statusAfterMark: r2.status, answerEncounter: r2.responseEncounter?.uuid, notColleague: r2.responseEncounter?.uuid !== colleague.uuid, shots: [s1, s2] },
        providers.some((p: any) => p.providerUuid === doc.uuid) && ans[0]?.status === 400 && words && r1.status === 'ACCEPTED' && savedLine && r2.responseEncounter?.uuid !== colleague.uuid);
    });
    await rec('N', 'parallel /answer: one note for two consults = one 200, one 400 "already answers another consult"', async () => {
      const a = await request('login-doctor', { patient: P.uuid, service: PHARMACY, question: 'Zzwa VERIFY31 C8 parallel (synthetic)' }, 'N parallel 1');
      const b = await request('login-doctor', { patient: P.uuid, service: PHARMACY, question: 'Zzwa VERIFY31 C9 parallel (synthetic)' }, 'N parallel 2');
      await new Promise((r) => setTimeout(r, 1500));
      const enc = await as('login-pharmacist', async (x) => (await (await x.post(`${REST}/encounter`, { data: { patient: P.uuid, encounterType: visitNoteType, location: LOCATION, visit: P.visit, encounterDatetime: new Date(Date.now() - 1_000).toISOString().replace('Z', '+0000'), encounterProviders: [{ provider: pha.uuid, encounterRole: CLINICIAN_ROLE }] } })).json())?.uuid);
      const [x, y] = await Promise.all([call('login-pharmacist', 'POST', `${C}/${a.uuid}/answer`, { encounter: enc, close: true }), call('login-pharmacist', 'POST', `${C}/${b.uuid}/answer`, { encounter: enc, close: true })]);
      const st = [x.status, y.status].sort();
      return fail({ enc, statuses: [x.status, y.status], messages: [x.message, y.message] }, st[0] === 200 && st[1] === 400 && /already answers another consult/.test(String(x.message ?? y.message)));
    });
    await rec('N', 'client uuid "c1" = 400; requester accept = 403; nurse POST = 403 (nothing stored)', async () => {
      const bad = await call('login-doctor', 'POST', C, { uuid: 'c1', patient: P.uuid, service: PHARMACY, question: 'Zzwa VERIFY31 bad uuid (synthetic)' });
      const own = ((await call('login-doctor', 'GET', `${C}?requester=me&status=REQUESTED,ACCEPTED`)).body?.results ?? []).find((r: any) => r.patient?.uuid === P.uuid);
      const ownAccept = own ? await call('login-doctor', 'POST', `${C}/${own.uuid}/accept`, {}) : { status: -1 };
      const nu = randomUUID();
      const nurse = await call('login-nurse', 'POST', C, { uuid: nu, patient: P.uuid, service: PHARMACY, question: 'Zzwa VERIFY31 nurse (synthetic)' });
      const stored = (await api.get(`${C}/${nu}`)).status();
      return fail({ bad: [bad.status, bad.message], ownAccept: ownAccept.status, nurse: nurse.status, nurseRowStatus: stored }, bad.status === 400 && /uuid/i.test(String(bad.message)) && ownAccept.status === 403 && nurse.status === 403 && stored === 404);
    });
    await rec('N', 'voided patient: UI Send shows the server 400; accept 400; inbox omits it; consult screen words', async () => {
      const Q = await restPatient(api, { visit: true });
      const CQ = await request('login-doctor', { patient: Q.uuid, service: PHARMACY, question: 'Zzwa VERIFY31 CQ voided patient (synthetic)' }, 'N voided patient');
      const D = await newCtx(browser, 'login-doctor', { width: VP[0], height: VP[1] }, THEME, false);
      const net = watch(D.ctx);
      await go(D.page, `/patient/${Q.uuid}/consults/new`);
      await D.page.getByRole('group', { name: 'Service' }).getByRole('button', { name: 'Clinical pharmacy' }).click();
      await D.page.getByLabel('Question (required)').fill('Zzwa VERIFY31 voided patient UI (synthetic)');
      const voidSt = (await api.delete(`${REST}/patient/${Q.uuid}?reason=VERIFY31%20voided-patient%20probe`)).status();
      await D.page.getByRole('button', { name: 'Send consult request' }).last().click();
      const words = await waitText(D.page, /Not sent\. The server said:/, 15_000);
      const txt = await bodyText(D.page);
      const post = net.consult.find((x) => x.method === 'POST' && /consult$/.test(x.url));
      const s = await shot(D.page, `v31-${CFG}-N-voided-send`);
      await D.ctx.close();
      const acc = await call('login-pharmacist', 'POST', `${C}/${CQ.uuid}/accept`, {});
      const inbox = ((await call('login-pharmacist', 'GET', `${C}?assignee=me`)).body?.results ?? []).map((x: any) => x.uuid);
      const P2 = await newCtx(browser, 'login-pharmacist', { width: VP[0], height: VP[1] }, THEME, true);
      await go(P2.page, `/consult/${CQ.uuid}`);
      await P2.page.waitForTimeout(2500);
      const ptxt = (await bodyText(P2.page)).slice(0, 300);
      const pAccept = await btnState(P2.page, /^Accept$/);
      const s2 = await shot(P2.page, `v31-${CFG}-N-voided-consult`);
      await P2.ctx.close();
      return fail({ voidStatus: voidSt, uiPost: post && { status: post.status }, uiWords: (txt.match(/Not sent\. The server said:[^.]*\./) ?? [])[0], acceptStatus: acc.status, acceptMessage: acc.message, inboxHasIt: inbox.includes(CQ.uuid), consultScreen: ptxt, pharmacistAccept: pAccept, shots: [s, s2] },
        post?.status === 400 && words && acc.status === 400 && !inbox.includes(CQ.uuid) && pAccept !== 'enabled');
    });
  }

  // ------------------------------------------------------------------ cleanup (consult rows: tools/verify31_cleanup.py)
  for (const t of tempAttrs) out({ part: 'cleanup', removeTempAttribute: (await api.delete(`${REST}/provider/${t.prov}/attribute/${t.attr}?reason=VERIFY31`)).status() });
  out({ part: 'cleanup', clearSupervisor: await clearSup(), left: await sweep(api, `verify31 ${CFG}`) });
});
