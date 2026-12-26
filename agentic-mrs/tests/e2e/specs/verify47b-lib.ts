/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/** ui-tester VERIFY47-B helpers: a context whose pages blur every place that can show a password, and records that mask them. */
import { LOCATION, REST, signIn, type BrowserContext, type Page } from '../fixtures';
import { append, axe, shot } from './persona-lib';

export const VP = (process.env.V33_VP ?? '390x844').split('x').map(Number);
export const THEME = (process.env.V33_THEME ?? 'light') as 'light' | 'dark';
export const CFG = `${VP[0]}x${VP[1]}-${THEME}`;
export const append47 = append;
const secrets = new Set<string>();
export const secret = (s: string) => { if (s && s.length > 5) secrets.add(s); return s; };
export function mask(s: string) {
  let o = s;
  for (const x of secrets) o = o.split(x).join('<pwd>');
  return o.replace(/(temporary password\s+)(?=\S*\d)(?=\S*[A-Z])\S{8,}/gi, '$1<pwd>');
}
export function rec(flow: string, check: string, pass: boolean, detail: unknown = '') {
  const d = mask(JSON.stringify(detail) ?? '""');
  append('v47b.jsonl', { cfg: CFG, flow, check, pass, detail: JSON.parse(d) });
  console.log(`${pass ? 'ok  ' : 'FAIL'} [${CFG}] ${flow}: ${check} ${d.slice(0, 700)}`);
}
export const sh = (page: Page, name: string) => shot(page, `${CFG}-${name}`).catch(() => '');
export async function ax(page: Page, flow: string, where: string) {
  const v = await axe(page).catch((e) => [{ id: 'axe-error', impact: 'critical', n: 0, targets: [String(e).slice(0, 200)] }]);
  rec(flow, `axe ${where}: 0 serious/critical`, v.length === 0, v);
}
export const taps = (page: Page) => page.evaluate(() => (window as any).__taps as number);
export const zero = (page: Page) => page.evaluate(() => { (window as any).__taps = 0; });

/** `who`: a standing test login, an own { user, pass }, or null (signed out). */
export async function ctxFor(browser: any, who: string | { user: string; pass: string } | null, args: { clock?: boolean } = {}) {
  const ctx: BrowserContext = await browser.newContext({ viewport: { width: VP[0], height: VP[1] }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, locale: 'en-US', colorScheme: THEME });
  await ctx.addInitScript((th) => {
    try { window.localStorage.setItem('agenticmrs.theme', th); } catch { /* storage off */ }
    const w = window as any;
    w.__taps = 0;
    document.addEventListener('pointerdown', (e) => { if (e.isTrusted) w.__taps++; }, true);
    const css = new CSSStyleSheet();
    css.replaceSync('[data-private], input[autocomplete*="password"] { filter: blur(9px) !important; }');
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, css];
  }, THEME);
  if (typeof who === 'string') await signIn(ctx, who, LOCATION);
  else if (who) {
    secret(who.pass);
    await ctx.request.get(`${REST}/session`, { headers: { Authorization: 'Basic ' + Buffer.from(`${who.user}:${who.pass}`).toString('base64') } });
    await ctx.request.post(`${REST}/session`, { data: { sessionLocation: LOCATION } });
  }
  const page = await ctx.newPage();
  return { ctx, page };
}
