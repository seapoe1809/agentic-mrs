/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/** ui-tester VERIFY33 helpers: contexts, real tap counter (trusted pointerdown), text timeline of the summary row. */
import * as fs from 'fs';
import * as path from 'path';
import { request as pwRequest } from '@playwright/test';
import { LOCATION, REST, RUN_OUT, SPA, signIn, type BrowserContext, type Page } from '../fixtures';
import { append, axe, shot } from './persona-lib';

export const VP = (process.env.V33_VP ?? '390x844').split('x').map(Number);
export const THEME = (process.env.V33_THEME ?? 'light') as 'light' | 'dark';
export const CFG = `${VP[0]}x${VP[1]}-${THEME}`;
export const TAG = process.env.V33_TAG ?? 'c390';
export const load = (f: string) => JSON.parse(fs.readFileSync(path.join(RUN_OUT, f), 'utf8'));
export const MAR_RE = /\/agenticmrs\/mar(\?|\/|$)/;

let failures = 0;
export const failed = () => failures;
export function rec(flow: string, check: string, pass: boolean, detail: unknown = '') {
  if (!pass) failures++;
  append('v33.jsonl', { cfg: CFG, flow, check, pass, detail });
  console.log(`${pass ? 'ok  ' : 'FAIL'} [${CFG}] ${flow}: ${check} ${JSON.stringify(detail).slice(0, 500)}`);
}
export const sh = (page: Page, name: string) => shot(page, `v33-${CFG}-${name}`).catch(() => '');
export async function ax(page: Page, flow: string, where: string) {
  const v = await axe(page).catch((e) => [{ id: 'axe-error', impact: 'critical', n: 0, targets: [String(e).slice(0, 200)] }]);
  rec(flow, `axe ${where}: 0 serious/critical`, v.length === 0, v);
}

export async function ctxFor(browser: any, login: string, o: { location?: string; vp?: number[]; desktop?: boolean } = {}) {
  const vp = o.vp ?? VP;
  const ctx: BrowserContext = await browser.newContext({
    viewport: { width: vp[0], height: vp[1] }, isMobile: !o.desktop, hasTouch: !o.desktop, deviceScaleFactor: o.desktop ? 1 : 2, locale: 'en-US', colorScheme: THEME,
  });
  await ctx.addInitScript((th) => {
    try {
      window.localStorage.setItem('agenticmrs.theme', th);
    } catch { /* storage off */ }
    const w = window as any;
    w.__taps = 0;
    w.__line = [] as Array<{ ms: number; text: string }>;
    w.__cls = [] as Array<any>;
    document.addEventListener('pointerdown', (e) => { if (e.isTrusted) w.__taps++; }, true);
    // every text the summary row ever had, with the time since page start
    const look = () => {
      const b = document.querySelector('#amrs-medicines-due button') as HTMLElement | null;
      // a held summary slot is display:none: not on screen, so not counted
      const text = b && b.getClientRects().length ? b.innerText.replace(/\s+/g, ' ').trim() : '(no row)';
      const last = w.__line[w.__line.length - 1];
      if (!last || last.text !== text) w.__line.push({ ms: Math.round(performance.now()), text });
    };
    new MutationObserver(look).observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
    try {
      new PerformanceObserver((l) => {
        for (const e of l.getEntries() as any) {
          w.__cls.push({ t: Math.round(e.startTime), v: Number(e.value.toFixed(4)), input: e.hadRecentInput, src: (e.sources ?? []).map((s: any) => `${s.node?.id || s.node?.parentElement?.id || s.node?.nodeName}:${String(s.node?.textContent ?? '').slice(0, 24)} y ${Math.round(s.previousRect.y)}->${Math.round(s.currentRect.y)} h ${Math.round(s.previousRect.height)}->${Math.round(s.currentRect.height)}`) });
        }
      }).observe({ type: 'layout-shift', buffered: true });
    } catch { /* not supported */ }
  }, THEME);
  await signIn(ctx, login, o.location ?? LOCATION);
  const page = await ctx.newPage();
  const mar: Array<{ url: string; status?: number; at: number }> = [];
  page.on('request', (r) => { if (MAR_RE.test(r.url())) mar.push({ url: r.url().split('/ws/rest/v1')[1], at: Date.now() }); });
  const ok: Array<{ url: string; at: number }> = [];
  page.on('response', (r) => { if (MAR_RE.test(r.url()) && r.status() === 200) ok.push({ url: r.url(), at: Date.now() }); });
  const saves: Array<any> = [];
  page.on('response', async (r) => {
    if (r.request().method() === 'POST' && /\/ws\/rest\/v1\/encounter(\?|$)/.test(r.url())) {
      const b = await r.json().catch(() => null);
      const req = r.request().postDataJSON?.() ?? null;
      saves.push({ status: r.status(), uuid: b?.uuid ?? req?.uuid, order: req?.obs?.[0]?.order, code: b?.error?.globalErrors?.[0]?.code, message: b?.error?.globalErrors?.[0]?.message ?? b?.error?.message });
    }
  });
  return { ctx, page, mar, ok, saves };
}
export const row = (page: Page) => page.getByRole('button', { name: /^Medicines due/ });
export const line = async (page: Page) => ((await row(page).innerText().catch(() => '(no row)')) || '').replace(/\s+/g, ' ').replace(/^Medicines due ?/, '').trim();
export const timeline = (page: Page) => page.evaluate(() => (window as any).__line as Array<{ ms: number; text: string }>);
export const taps = (page: Page) => page.evaluate(() => (window as any).__taps as number);
export const zero = (page: Page) => page.evaluate(() => { (window as any).__taps = 0; });
export async function summary(page: Page, patient: string) {
  await page.goto(`${SPA}/patient/${patient}/summary`);
  await row(page).waitFor({ timeout: 45_000 });
}
export async function dueReady(page: Page) {
  await page.getByTestId('medicines-due').waitFor({ timeout: 30_000 });
  await page.waitForFunction(() => !/Loading/.test((document.querySelector('[data-testid="medicines-due"]') as HTMLElement)?.innerText ?? 'Loading') && !document.querySelector('[data-testid="medicines-due"] [aria-busy="true"]'), undefined, { timeout: 30_000 }).catch(() => undefined);
}
export async function goDue(page: Page, patient: string) {
  await page.goto(`${SPA}/patient/${patient}/medicines?view=due`);
  await dueReady(page);
}
export const sheet = (page: Page) => page.getByRole('dialog').filter({ has: page.getByTestId('dose-sheet') });
export const saveBtn = (page: Page) => sheet(page).getByRole('button', { name: /^Save: / });
export async function toast(page: Page, re: RegExp, ms = 15_000) {
  const t = page.getByText(re).first();
  await t.waitFor({ timeout: ms }).catch(() => undefined);
  return (await t.isVisible().catch(() => false)) ? (await t.innerText()).trim() : '';
}
/** One extra tap only when the sheet says Late / Early. */
export async function timing(page: Page) {
  const tl = sheet(page).getByTestId('mar-timing');
  const txt = (await tl.isVisible().catch(() => false)) ? (await tl.innerText()).trim() : '';
  if (/^Late/.test(txt)) await sheet(page).getByRole('button', { name: 'Patient away' }).click();
  if (/^Early/.test(txt)) await sheet(page).getByRole('button', { name: "Patient's usual time" }).click();
  return txt;
}
export async function api(auth = 'admin:Admin123') {
  return pwRequest.newContext({ extraHTTPHeaders: { Authorization: 'Basic ' + Buffer.from(auth).toString('base64'), Accept: 'application/json' } });
}
export async function get(url: string) {
  const a = await api();
  const r = await a.get(`${REST}/${url}`);
  const j = r.ok() ? await r.json() : { status: r.status() };
  await a.dispose();
  return j;
}
