/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/** ui-tester VERIFY47-A probe: how much text enlargement Review survives; where Review opens. Read only (nothing is signed). */
import * as fs from 'fs';
import * as path from 'path';
import { REST, RUN_OUT, SPA, personaPassword, test } from '../fixtures';
import { CFG, THEME, VP, rec, sh } from './verify33-lib';
const F = JSON.parse(fs.readFileSync(path.join(RUN_OUT, `v47a-${process.env.V47_TAG}.json`), 'utf8'));
test('probe', async ({ browser }) => {
  test.setTimeout(400_000);
  const ctx = await browser.newContext({ viewport: { width: VP[0], height: VP[1] }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, colorScheme: THEME });
  await ctx.addInitScript((t) => window.localStorage.setItem('agenticmrs.theme', t), THEME);
  await ctx.request.get(`${REST}/session`, { headers: { Authorization: 'Basic ' + Buffer.from(`${F.D.login}:${personaPassword()}`).toString('base64') } });
  await ctx.request.post(`${REST}/session`, { data: { sessionLocation: '44c3efb0-2583-4c80-a79e-1f756a03c0a1' } });
  const p = await ctx.newPage();
  for (const k of [1, 1.3, 1.5, 2]) {
    await p.goto(`${SPA}/patient/${F.OR.uuid}/orders/new`);
    await p.getByRole('radio', { name: 'Meds' }).click({ timeout: 45_000 });
    await p.getByRole('searchbox', { name: 'Search medicines' }).fill('Esomeprazole');
    await p.getByRole('radio', { name: /^Esomeprazole 20mg/ }).first().click();
    await p.waitForTimeout(1500);
    await p.getByLabel('Dose', { exact: true }).fill('1');
    await p.getByRole('group', { name: 'How often' }).getByRole('button', { name: /Twice daily/ }).click();
    await p.getByRole('group', { name: 'For how long' }).getByRole('button', { name: '5 days' }).click();
    const y0 = await p.evaluate(() => window.scrollY);
    await p.getByRole('button', { name: /^Review (order|\d+ orders?)$/ }).first().click();
    await p.getByRole('button', { name: /^Sign order$/ }).first().waitFor();
    await p.waitForTimeout(1500);
    const y1 = await p.evaluate(() => window.scrollY);
    const note = await p.getByTestId('allergy-state').boundingBox();
    const head = await p.getByText(/^Allergies not recorded$/).first().boundingBox();
    await p.evaluate((f) => {
      const els = Array.from(document.querySelectorAll<HTMLElement>('body *'));
      const px = els.map((e) => [parseFloat(getComputedStyle(e).fontSize), parseFloat(getComputedStyle(e).lineHeight)]);
      els.forEach((e, i) => { e.style.setProperty('font-size', `${px[i][0] * f}px`, 'important'); if (Number.isFinite(px[i][1])) e.style.setProperty('line-height', `${px[i][1] * f}px`, 'important'); });
    }, k);
    await p.waitForTimeout(500);
    const v = p.locator('main').getByText('Esomeprazole 20mg', { exact: true }).last();
    const b = await v.boundingBox();
    await v.scrollIntoViewIfNeeded();
    await sh(p, `P-review-text-${k * 100}`);
    rec('P', `Review at ${k * 100}% text: medicine value column width`, Boolean(b && b.width >= 120), { b, y0, y1, noteTop: note?.y, headerChipBottom: head ? head.y + head.height : null, cfg: CFG });
  }
  await ctx.close();
});

/** BUG-0415: the allergy request never answers (held in the browser). Sign / Cosign save on the server; does the screen say so? Writes 1 order + 1 cosign on generated patients. */
test('held', async ({ browser }) => {
  test.setTimeout(400_000);
  const ctx = await browser.newContext({ viewport: { width: VP[0], height: VP[1] }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, colorScheme: THEME });
  await ctx.addInitScript((t) => window.localStorage.setItem('agenticmrs.theme', t), THEME);
  await ctx.request.get(`${REST}/session`, { headers: { Authorization: 'Basic ' + Buffer.from(`${F.D.login}:${personaPassword()}`).toString('base64') } });
  await ctx.request.post(`${REST}/session`, { data: { sessionLocation: '44c3efb0-2583-4c80-a79e-1f756a03c0a1' } });
  const p = await ctx.newPage();
  const posts: Array<{ url: string; status: number }> = [];
  p.on('response', (r) => { if (r.request().method() === 'POST' && /rest\/v1\/(encounter|agenticmrs\/pendingorder)/.test(r.url())) posts.push({ url: r.url().split('/rest/v1/')[1], status: r.status() }); });
  const state = async (saving: RegExp, done: RegExp) => ({ saving: await p.getByRole('button', { name: saving }).isVisible().catch(() => false), done: await p.getByText(done).first().isVisible().catch(() => false), url: p.url().split('/agenticmrs/')[1] });
  await p.route(/AllergyIntolerance/, () => undefined);
  await p.goto(`${SPA}/patient/${F.CH.uuid}/orders/new`);
  await p.getByRole('radio', { name: 'Meds' }).click({ timeout: 45_000 });
  await p.getByRole('searchbox', { name: 'Search medicines' }).fill('Paracetamol 500');
  await p.getByRole('radio', { name: /^Paracetamol 500mg/ }).first().click();
  await p.waitForTimeout(1500);
  await p.getByLabel('Dose', { exact: true }).fill('1');
  await p.getByRole('group', { name: 'How often' }).getByRole('button', { name: /Twice daily/ }).click();
  await p.getByRole('group', { name: 'For how long' }).getByRole('button', { name: '5 days' }).click();
  await p.getByRole('button', { name: /^Review (order|\d+ orders?)$/ }).first().click();
  await p.getByRole('button', { name: /^Sign order$/ }).first().click();
  for (const s of [3, 30]) {
    await p.waitForTimeout(s * 1000);
    const x = await state(/^Signing/, /^Order signed/);
    await sh(p, `P-held-sign-${s}s`);
    rec('P2', `Sign, allergy request never answers, +${s} s: the screen says it is signed`, !x.saving, { x, posts });
  }
  posts.length = 0;
  await p.goto(`${SPA}/cosign/${F.NR.pend.eso}`);
  await p.getByRole('button', { name: 'Cosign', exact: true }).click({ timeout: 45_000 });
  for (const s of [3, 30]) {
    await p.waitForTimeout(s * 1000);
    const x = await state(/^Cosigning/, /cosigned\./i);
    await sh(p, `P-held-cosign-${s}s`);
    rec('P2', `Cosign, allergy request never answers, +${s} s: the screen says it is cosigned`, !x.saving, { x, posts });
  }
  await ctx.close();
});

/** Cosign refused by the server (the medicine is already active): is the reason in sight? Nothing is written. */
test('refused', async ({ browser }) => {
  test.setTimeout(200_000);
  const ctx = await browser.newContext({ viewport: { width: VP[0], height: VP[1] }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, colorScheme: THEME });
  await ctx.addInitScript((t) => window.localStorage.setItem('agenticmrs.theme', t), THEME);
  await ctx.request.get(`${REST}/session`, { headers: { Authorization: 'Basic ' + Buffer.from(`${F.D.login}:${personaPassword()}`).toString('base64') } });
  await ctx.request.post(`${REST}/session`, { data: { sessionLocation: '44c3efb0-2583-4c80-a79e-1f756a03c0a1' } });
  const p = await ctx.newPage();
  const res: Array<unknown> = [];
  p.on('response', async (r) => { if (r.request().method() === 'POST' && /pendingorder/.test(r.url())) res.push([r.status(), (await r.text().catch(() => '')).slice(0, 300)]); });
  await p.goto(`${SPA}/cosign/${F.AL.pend.amox}`);
  await p.getByRole('button', { name: 'Cosign', exact: true }).click({ timeout: 45_000 });
  await p.waitForTimeout(4000);
  const a = await p.getByRole('alert').evaluateAll((els) => els.map((e) => { const b = e.getBoundingClientRect(); return { t: (e as HTMLElement).innerText.slice(0, 200), top: Math.round(b.top), bottom: Math.round(b.bottom) }; }));
  await sh(p, 'P-refused');
  const seen = a.some((x) => /cosign|order|active/i.test(x.t) && x.top >= 0 && x.bottom <= VP[1] - 70 && !/allerg/i.test(x.t));
  rec('P3', 'Cosign refused by the server: the reason is on the screen without scrolling', seen, { res, a });
  await ctx.close();
});

/** Landscape phone, Medicines due with one overdue dose and a long name: can "Given" be reached by scrolling, does the header stay at the top? Read only. */
test('landscape', async ({ browser }) => {
  test.setTimeout(200_000);
  const ctx = await browser.newContext({ viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, colorScheme: THEME });
  await ctx.request.get(`${REST}/session`, { headers: { Authorization: 'Basic ' + Buffer.from(`${F.N.login}:${personaPassword()}`).toString('base64') } });
  await ctx.request.post(`${REST}/session`, { data: { sessionLocation: '44c3efb0-2583-4c80-a79e-1f756a03c0a1' } });
  const p = await ctx.newPage();
  await p.goto(`${SPA}/patient/${F.SM.uuid}/medicines?view=due`);
  const g = p.getByRole('button', { name: /^Given: / }).first();
  await g.waitFor({ timeout: 45_000 });
  await p.waitForTimeout(1500);
  const out: Array<unknown> = [];
  let reach = false;
  await sh(p, 'P-landscape-top');
  out.push(await p.evaluate(() => {
    const n = document.getElementById('omrs-top-nav-app-container');
    const c = n && getComputedStyle(n);
    const inner = n?.querySelector('header');
    return { nav: n && JSON.stringify(n.getBoundingClientRect()), position: c?.position, visibility: c?.visibility, opacity: c?.opacity, header: inner && getComputedStyle(inner).position + ' ' + getComputedStyle(inner).visibility + ' ' + getComputedStyle(inner).display, text: (n?.textContent ?? '').slice(0, 80), var: document.documentElement.style.getPropertyValue('--amrs-nav-h') };
  }));
  for (let i = 0; i < 14; i++) {
    const x = await g.evaluate((e) => {
      const b = e.getBoundingClientRect();
      const t = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
      const title = Array.from(document.querySelectorAll('h1')).pop()?.getBoundingClientRect();
      return { win: Math.round(window.scrollY), max: document.documentElement.scrollHeight - innerHeight, top: Math.round(b.top), hit: Boolean(t && e.contains(t)), titleTop: title && Math.round(title.top), scrollers: Array.from(document.querySelectorAll('*')).filter((q) => q.scrollTop > 0).map((q) => `${q.tagName}:${Math.round(q.scrollTop)}`).slice(0, 3) };
    });
    reach = reach || x.hit;
    out.push(x);
    if (i === 5 || i === 12) await sh(p, `P-landscape-${i}`);
    if (i < 7) await p.mouse.wheel(0, 90);
    else await p.evaluate((y) => window.scrollTo(0, y), (i - 6) * 90);
    await p.waitForTimeout(500);
  }
  rec('P4', 'landscape: Given reachable by scrolling (wheel, then script)', reach, out);
  await ctx.close();
});
