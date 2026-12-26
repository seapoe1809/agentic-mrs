/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * ui-tester VERIFY28 (TASK-0070 cycle 4, module 1.4.1, roles v8, bundle a751de616539): cosign end to end in the phone UI.
 *  @cosign  one run per config (V28_VP / V28_THEME, default 390x844 light). Generated patients "Ivo Zzwa…8" (admin REST:
 *           visit + an empty encounter with the doctor login as provider, so "Doctor on this visit" pre-fills).
 *    A  nurse: New order -> CBC -> Review: "Review and send", no Sign, cosigner pre-filled. Change -> the kit combobox:
 *       ARIA (combobox / listbox / options / aria-activedescendant / live region), 1 letter = no request, debounce,
 *       matched part in <mark>, 48 px rows, arrows (wrap) / Enter / Escape x2, empty, offline, error + Try again;
 *       style vs the patient search field. Send with a lost reply (response dropped) -> Send again = one row.
 *       Orders "Awaiting cosign", active list unchanged, Tasks "Sent for cosign".
 *    B  doctor: Today tile -> /cosign -> request -> Cosign: COSIGNED, orderer = doctor, providers [doctor, nurse].
 *    C  return / resend / edit and cosign (drug): Return with no reason blocked; reason -> nurse alert + reason ->
 *       Edit and resend (previousPendingOrder) -> doctor Edit and cosign (dose 1 -> 2) -> Cosign -> active, dose 2, EDITED.
 *    D  midlevel: nurse picks the midlevel in the combobox; midlevel cosigns. Midlevel New order still ends in Sign.
 *    E  super_admin: override from the patient's Orders (request sent to the doctor).
 *    F  nurse: own request read-only; ineligible cosigner (body rewritten to the pharmacist) = server 400 shown; withdraw.
 *    G  REST: the type-ahead never lists ineligible people or yourself (nurse, doctor, midlevel searches).
 * Created pending orders / patients are listed in results/cosign-created.jsonl; patients are voided at the end,
 * pending-order rows + lastCosigner are removed afterwards by tools/verify28_cleanup.py (SQL by uuid, like smoke_v8).
 * Run: V28_VP=390x844 V28_THEME=light npx playwright test specs/cosign.spec.ts --project=phone-390x844-light
 */
import { LOCATION as LOCATION_UUID, REST, SPA, expect, test, type BrowserContext, type Page } from '../fixtures';
import { append, axe, newCtx, shot } from './persona-lib';
import { CLINICIAN_ROLE, ORDER_ET, adminApi, controlNames, fillDrug, go, j, restPatient, sweep, tapNamed, textMark, textsSince, watchTexts, type Pt } from './writes-lib';

const VP = (process.env.V28_VP ?? '390x844').split('x').map(Number);
const THEME = (process.env.V28_THEME ?? 'light') as 'light' | 'dark';
const CFG = `${VP[0]}x${VP[1]}-${THEME}`;
const ONLY = (process.env.V28_ONLY ?? '').split(',').filter(Boolean);
const want = (k: string) => !ONLY.length || ONLY.includes(k);

// the submit URL (with or without a query string), not /pendingorder/{uuid}/…
const PO_RE = /\/ws\/rest\/v1\/agenticmrs\/pendingorder(\?|$)/;

type Step = { part: string; name: string; verdict: 'PASS' | 'FAIL' | 'INFO'; detail?: unknown; shot?: string };

test(`@cosign ${CFG}`, async ({ browser }) => {
  test.setTimeout(3_600_000);
  const api = await adminApi();
  const steps: Array<Step> = [];
  const rec = async (part: string, name: string, fn: () => Promise<unknown>, page?: Page) => {
    try {
      const d = await fn();
      const ok = !(d && typeof d === 'object' && (d as any).__fail);
      const s: Step = { part, name, verdict: ok ? 'PASS' : 'FAIL', detail: d };
      if (!ok && page) s.shot = await shot(page, `cosign-${CFG}-${part}-${name.replace(/\W+/g, '_').slice(0, 40)}`);
      steps.push(s);
      append('cosign.jsonl', { cfg: CFG, ...s });
      return d;
    } catch (e) {
      const s: Step = { part, name, verdict: 'FAIL', detail: String((e as Error).message).split('\n').slice(0, 3).join(' | ').slice(0, 400) };
      if (page) {
        s.shot = await shot(page, `cosign-${CFG}-${part}-${name.replace(/\W+/g, '_').slice(0, 40)}`).catch(() => '');
        (s as any).controls = (await controlNames(page).catch(() => [])).slice(0, 40);
      }
      steps.push(s);
      append('cosign.jsonl', { cfg: CFG, ...s });
      return undefined;
    }
  };
  const fail = (why: string, extra: Record<string, unknown> = {}) => ({ __fail: true, why, ...extra });
  const info = (part: string, name: string, detail: unknown) => {
    steps.push({ part, name, verdict: 'INFO', detail });
    append('cosign.jsonl', { cfg: CFG, part, name, verdict: 'INFO', detail });
  };

  // ---------------- who is who (admin REST)
  const user = async (u: string) => (await j(api, `${REST}/user?username=${u}&v=custom:(uuid,person:(display))`)).results[0];
  const prov = async (userUuid: string) => (await j(api, `${REST}/provider?user=${userUuid}&v=custom:(uuid)`)).results[0]?.uuid as string;
  const U: Record<string, { uuid: string; name: string; provider: string }> = {};
  for (const k of ['doctor', 'nurse', 'midlevel', 'pharmacist', 'lab_tech', 'clerk', 'super_admin']) {
    const u = await user(k);
    U[k] = { uuid: u.uuid, name: u.person.display, provider: await prov(u.uuid) };
  }
  info('setup', 'logins', Object.fromEntries(Object.entries(U).map(([k, v]) => [k, `${v.name} provider=${v.provider ? 'yes' : 'no'}`])));

  const patient = async (label: string): Promise<Pt> => {
    const p = await restPatient(api, { visit: true });
    // the doctor login on the visit -> cosigners/default?visit= answers "visit"
    const e = await api.post(`${REST}/encounter`, {
      data: { patient: p.uuid, encounterType: ORDER_ET, location: LOCATION_UUID, visit: p.visit, encounterProviders: [{ provider: U.doctor.provider, encounterRole: CLINICIAN_ROLE }] },
    });
    append('cosign-created.jsonl', { cfg: CFG, kind: 'patient', label, uuid: p.uuid, name: p.name, visit: p.visit, docEncounter: e.status() });
    return p;
  };
  const pendingOf = async (p: Pt) => (await j(api, `${REST}/agenticmrs/pendingorder?patient=${p.uuid}`)) as { results: Array<any>; totalCount: number };
  const pendingOne = async (uuid: string) => j(api, `${REST}/agenticmrs/pendingorder/${uuid}`);
  const created = (uuid: string, label: string) => append('cosign-created.jsonl', { cfg: CFG, kind: 'pending', label, uuid });

  // ---------------- browser contexts (writes allowed)
  const open = async (login: string) => {
    const r = await newCtx(browser, `login-${login}`, { width: VP[0], height: VP[1] }, THEME, false);
    await watchTexts(r.page);
    const errs: Array<string> = [];
    r.page.on('pageerror', (e) => errs.push(e.message.slice(0, 200)));
    return { ...r, errs };
  };
  const N = await open('nurse');
  const D = await open('doctor');
  const nurse = N.page;
  const doctor = D.page;
  const axeAll: Record<string, unknown> = {};
  const ax = async (page: Page, name: string) => {
    const v = await axe(page).catch((e) => [{ id: 'axe-error', impact: 'critical', n: 0, targets: [String(e).slice(0, 120)] }]);
    axeAll[name] = v;
    for (const x of v as Array<any>) {
      x.html = await page.evaluate((sel) => document.querySelector(sel)?.outerHTML.slice(0, 300) ?? null, x.targets?.[0] ?? 'none').catch(() => null);
    }
    append('cosign-axe.jsonl', { cfg: CFG, screen: name, violations: v, shot: await shot(page, `cosign-${CFG}-axe-${name.replace(/\W+/g, '_')}`) });
    return v;
  };
  const waitText = async (page: Page, t0: number, re: RegExp, ms = 20_000) => {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      const hit = (await textsSince(page, t0)).find((t) => t.length < 400 && re.test(t));
      if (hit) return hit;
      await page.waitForTimeout(300);
    }
    return '';
  };
  const bodyText = async (page: Page) => (await page.locator('body').innerText().catch(() => '')).replace(/\s+/g, ' ');

  /** Nurse: New order on P with one item, up to the Review step. kind: cbc | hb | drug. */
  const build = async (page: Page, p: Pt, kind: 'cbc' | 'hb' | 'drug') => {
    await go(page, `/patient/${p.uuid}/orders`);
    if (!(await tapNamed(page, /^(New order|Place an order)$/))) throw new Error('no New order on Orders');
    await page.getByRole('searchbox', { name: /^Search (tests|medicines)$/ }).first().waitFor({ timeout: 20_000 });
    if (kind === 'drug') {
      await page.getByRole('radio', { name: 'Meds' }).click();
      await fillDrug({ page } as any, 'Paracetamol 500', /^Paracetamol 500mg\b/);
    } else {
      await expect(page.getByRole('radio', { name: 'Labs' })).toBeChecked({ timeout: 20_000 });
      if (kind === 'cbc') {
        await page.getByRole('searchbox', { name: 'Search tests' }).fill('complete blood');
        await page.getByRole('radio', { name: 'Complete blood count panel', exact: true }).click();
      } else {
        await page.getByRole('searchbox', { name: 'Search tests' }).fill('haemoglobin');
        await page.waitForTimeout(1200);
        const r = page.getByRole('radio', { name: /^(Haemoglobin|Hemoglobin)\b/ }).first();
        if (!(await r.isVisible().catch(() => false))) {
          await page.getByRole('searchbox', { name: 'Search tests' }).fill('hemoglobin');
          await page.waitForTimeout(1200);
        }
        await page.getByRole('radio', { name: /^(Haemoglobin|Hemoglobin)\b/ }).first().click();
      }
    }
    if (!(await tapNamed(page, /^Review/))) throw new Error('no Review');
    await page.getByText('Review and send').first().waitFor({ timeout: 15_000 });
  };
  const sendBtn = (page: Page) => page.getByRole('button', { name: /^Send (for cosign|\d+ orders? for cosign)$/ });
  /** Picks a cosigner by typing `q` into the combobox and choosing the option named `name` with the keyboard. */
  const pickCosigner = async (page: Page, q: string, name: string) => {
    const change = page.getByRole('button', { name: /^Change cosigning doctor/ });
    if (await change.isVisible().catch(() => false)) await change.click();
    const cb = page.getByRole('combobox', { name: 'Cosigning doctor' });
    await cb.fill('');
    await cb.pressSequentially(q, { delay: 60 });
    await page.getByRole('listbox', { name: 'Who can cosign' }).getByRole('option').first().waitFor({ timeout: 10_000 });
    const names = await page.getByRole('option').allInnerTexts();
    const idx = names.findIndex((x) => x.includes(name));
    if (idx < 0) throw new Error(`${name} not in ${names.join(' | ')}`);
    for (let i = 0; i <= idx; i++) await cb.press('ArrowDown');
    await cb.press('Enter');
    await expect(page.getByTestId('cosigner-chosen')).toContainText(name, { timeout: 5000 });
  };
  /** Doctor-like login: open the request for patient p from /cosign (via the Today tile when today=true). */
  const openFromInbox = async (page: Page, p: Pt, today: boolean) => {
    if (today) {
      await go(page, '/today');
      const tile = page.getByRole('button', { name: /orders? awaiting your cosign\. Open the list\.$/ });
      await tile.first().waitFor({ timeout: 20_000 });
      const label = await tile.first().getAttribute('aria-label');
      await tile.first().click();
      await page.waitForURL(/\/cosign$/, { timeout: 15_000 });
      await page.waitForTimeout(1500);
      if (!(await tapNamed(page, new RegExp(`^${p.name},`)))) throw new Error(`no row for ${p.name} on /cosign`);
      await page.waitForURL(/\/cosign\/[0-9a-f-]{36}/, { timeout: 15_000 });
      await page.waitForTimeout(1500);
      return label;
    }
    await go(page, '/cosign');
    if (!(await tapNamed(page, new RegExp(`^${p.name},`)))) throw new Error(`no row for ${p.name} on /cosign`);
    await page.waitForURL(/\/cosign\/[0-9a-f-]{36}/, { timeout: 15_000 });
    await page.waitForTimeout(1500);
    return null;
  };

  const posts: Array<{ url: string; body: any; status?: number; at: number }> = [];
  for (const pg of [nurse, doctor]) {
    pg.on('request', (r) => {
      if (r.method() === 'POST' && /\/agenticmrs\/pendingorder/.test(r.url())) {
        let body: any = null;
        try {
          body = r.postDataJSON();
        } catch {
          body = r.postData();
        }
        posts.push({ url: r.url().replace(/^.*\/ws\/rest\/v1\//, ''), body, at: Date.now() });
      }
    });
  }

  // =====================================================================================================================
  // A. nurse: review, combobox, send
  const PA = await patient('A cosign');
  let reqA = '';
  if (want('A')) {
    await rec('A', 'review shows "Review and send", no Sign, cosigner pre-filled (Doctor on this visit)', async () => {
      await build(nurse, PA, 'cbc');
      await nurse.getByTestId('cosigner-chosen').waitFor({ timeout: 15_000 });
      const chosen = (await nurse.getByTestId('cosigner-chosen').innerText()).replace(/\s+/g, ' ');
      const sign = await nurse.getByRole('button', { name: /^Sign/ }).count();
      const send = await sendBtn(nurse).isVisible();
      const noteBox = await nurse.getByLabel('Note for the cosigner (optional)').isVisible().catch(() => false);
      const s = await shot(nurse, `cosign-${CFG}-A-review-send`);
      await ax(nurse, 'nurse New order review (send)');
      const ok = chosen.includes(U.doctor.name) && /Doctor on this visit/.test(chosen) && sign === 0 && send && noteBox;
      return ok ? { chosen, signButtons: sign, send, noteBox, shot: s } : fail('review', { chosen, signButtons: sign, send, noteBox, shot: s });
    }, nurse);

    // ---- combobox
    const cosReq: Array<{ q: string; at: number; aborted?: boolean }> = [];
    nurse.on('request', (r) => {
      const m = r.url().match(/pendingorder\/cosigners\?q=([^&]*)/);
      if (m) cosReq.push({ q: decodeURIComponent(m[1]), at: Date.now() });
    });
    nurse.on('requestfailed', (r) => {
      const m = r.url().match(/pendingorder\/cosigners\?q=([^&]*)/);
      if (m) cosReq.push({ q: decodeURIComponent(m[1]), at: Date.now(), aborted: true });
    });
    const cb = nurse.getByRole('combobox', { name: 'Cosigning doctor' });
    const attrs = async () =>
      cb.evaluate((el) => {
        const lb = document.getElementById(el.getAttribute('aria-controls') ?? '');
        const ad = el.getAttribute('aria-activedescendant');
        const act = ad ? document.getElementById(ad) : null;
        const live = document.querySelector('[data-testid="combobox-live"]');
        return {
          role: el.getAttribute('role'),
          autocomplete: el.getAttribute('aria-autocomplete'),
          expanded: el.getAttribute('aria-expanded'),
          controls: Boolean(lb),
          listRole: lb?.getAttribute('role'),
          listLabel: lb?.getAttribute('aria-label'),
          listHidden: lb?.hidden,
          activedescendant: ad,
          activeRole: act?.getAttribute('role') ?? null,
          activeSelected: act?.getAttribute('aria-selected') ?? null,
          activeText: (act?.textContent ?? '').trim(),
          selectedCount: lb ? lb.querySelectorAll('[aria-selected="true"]').length : -1,
          focused: document.activeElement === el,
          value: (el as HTMLInputElement).value,
          describedBy: (el.getAttribute('aria-describedby') ?? '').split(' ').filter(Boolean).map((id) => (document.getElementById(id)?.textContent ?? '').trim()),
          live: { role: live?.getAttribute('role'), ariaLive: live?.getAttribute('aria-live'), text: (live?.textContent ?? '').trim() },
          autocapitalize: el.getAttribute('autocapitalize'),
          autocorrect: el.getAttribute('autocorrect'),
          fontSize: getComputedStyle(el).fontSize,
        };
      });
    await rec('A', 'Change: focus moves to the combobox; ARIA at rest', async () => {
      const change = nurse.getByRole('button', { name: /^Change cosigning doctor, now / });
      const changeH = (await change.boundingBox())?.height;
      await change.click();
      await nurse.waitForTimeout(400);
      const a = await attrs();
      const keep = await nurse.getByRole('button', { name: `Keep ${U.doctor.name}` }).isVisible().catch(() => false);
      const ok = a.role === 'combobox' && a.autocomplete === 'list' && a.expanded === 'false' && a.controls && a.listRole === 'listbox' && a.listLabel === 'Who can cosign' && a.focused && keep;
      return ok ? { ...a, keepButton: keep, changeButtonHeight: changeH } : fail('aria at rest', { ...a, keepButton: keep });
    }, nurse);
    await rec('A', '1 letter: no request, hint says 2 letters', async () => {
      const n0 = cosReq.length;
      await cb.pressSequentially('L');
      await nurse.waitForTimeout(900);
      const a = await attrs();
      const sent = cosReq.slice(n0);
      const ok = sent.length === 0 && a.expanded === 'false' && a.describedBy.some((x) => /2 or more letters/.test(x));
      return ok ? { requests: sent, hint: a.describedBy } : fail('1 letter', { requests: sent, a });
    }, nurse);
    await rec('A', '2 letters ("Lo"): one request ~250 ms after the last key, rows with <mark>, 48 px, sub line', async () => {
      const n0 = cosReq.length;
      const tKey = Date.now();
      await cb.press('o');
      const lb = nurse.getByRole('listbox', { name: 'Who can cosign' });
      await lb.getByRole('option').first().waitFor({ timeout: 10_000 });
      const tRows = Date.now();
      const sent = cosReq.slice(n0).filter((x) => !x.aborted);
      const opts = await lb.getByRole('option').evaluateAll((els) =>
        els.map((e) => {
          const r = (e as HTMLElement).getBoundingClientRect();
          const mk = e.querySelector('mark');
          const ms = mk ? getComputedStyle(mk) : null;
          return {
            text: (e as HTMLElement).innerText.replace(/\s+/g, ' ').trim(),
            h: Math.round(r.height),
            mark: mk?.textContent ?? null,
            markWeight: ms?.fontWeight ?? null,
            markUnderline: ms?.textDecorationLine ?? null,
            markBg: ms?.backgroundColor ?? null,
            selected: e.getAttribute('aria-selected'),
            id: e.id,
          };
        }),
      );
      await nurse.waitForTimeout(500);
      const a = await attrs();
      const s = await shot(nurse, `cosign-${CFG}-A-combobox-rows`);
      await ax(nurse, 'nurse cosigner combobox open');
      const delay = sent.length ? sent[0].at - tKey : null;
      const names = opts.map((o) => o.text);
      const bad = names.filter((x) => [U.nurse.name, U.pharmacist.name, U.lab_tech.name, U.clerk.name].some((n) => x.includes(n)));
      const ok =
        sent.length === 1 && sent[0].q === 'Lo' && delay !== null && delay >= 200 && delay <= 700 && opts.length > 0 && opts.every((o) => o.h >= 44 && /^Lo$/i.test(o.mark ?? '') && Number(o.markWeight) >= 600 && /underline/.test(o.markUnderline ?? '')) &&
        bad.length === 0 && a.expanded === 'true' && a.activedescendant === null && /people found|person found/.test(a.live.text) && a.live.ariaLive === 'polite';
      return ok
        ? { debounceMs: delay, rowsAfterMs: tRows - tKey, requests: sent, options: opts, live: a.live, shot: s }
        : fail('type-ahead', { debounceMs: delay, requests: cosReq.slice(n0), options: opts, ineligibleOrSelf: bad, a, shot: s });
    }, nurse);
    await rec('A', 'fast typing "Log" (60 ms apart): earlier requests aborted / not sent, the last answer wins', async () => {
      await cb.fill('');
      await nurse.waitForTimeout(400);
      const n0 = cosReq.length;
      await cb.pressSequentially('Log', { delay: 60 });
      await nurse.waitForTimeout(1500);
      const sent = cosReq.slice(n0);
      const done = sent.filter((x) => !x.aborted).map((x) => x.q);
      const opts = await nurse.getByRole('option').allInnerTexts();
      const marks = await nurse.locator('[role="option"] mark').allInnerTexts();
      const ok = done[done.length - 1] === 'Log' && done.filter((q) => q === 'Lo').length <= 1 && marks.every((m) => /^Log$/i.test(m));
      return ok ? { requests: sent, options: opts.length, marks: [...new Set(marks)] } : fail('debounce', { requests: sent, marks });
    }, nurse);
    await rec('A', 'keyboard: Down / Down / Up / Up wraps, aria-activedescendant + aria-selected follow; focus stays in the box', async () => {
      const n = await nurse.getByRole('option').count();
      const seq: Array<unknown> = [];
      for (const k of ['ArrowDown', 'ArrowDown', 'ArrowUp', 'ArrowUp']) {
        await cb.press(k);
        await nurse.waitForTimeout(150);
        const a = await attrs();
        seq.push({ key: k, active: a.activedescendant, activeRole: a.activeRole, selected: a.activeSelected, selectedCount: a.selectedCount, text: a.activeText.slice(0, 50), focused: a.focused });
      }
      const ids = (seq as Array<any>).map((x) => x.active);
      const optIds = await nurse.getByRole('option').evaluateAll((els) => els.map((e) => e.id));
      const expected = n >= 2 ? [optIds[0], optIds[1], optIds[0], optIds[n - 1]] : [optIds[0], optIds[0], optIds[0], optIds[0]];
      const ok = JSON.stringify(ids) === JSON.stringify(expected) && (seq as Array<any>).every((x) => x.selected === 'true' && x.selectedCount === 1 && x.focused && x.activeRole === 'option');
      return ok ? { options: n, seq } : fail('keys', { options: n, seq, expected });
    }, nurse);
    await rec('A', 'Escape closes the list (text kept); a second Escape clears the text; the page stays', async () => {
      const url0 = nurse.url();
      await cb.press('Escape');
      await nurse.waitForTimeout(200);
      const a1 = await attrs();
      await cb.press('Escape');
      await nurse.waitForTimeout(200);
      const a2 = await attrs();
      const stillReview = await nurse.getByText('Review and send').first().isVisible();
      const ok = a1.expanded === 'false' && a1.value === 'Log' && a1.activedescendant === null && a2.value === '' && stillReview && nurse.url() === url0;
      return ok ? { first: { expanded: a1.expanded, value: a1.value }, second: { value: a2.value }, stillReview } : fail('escape', { a1, a2, stillReview });
    }, nurse);
    await rec('A', 'empty state: "Zzq" -> "No one found who can cosign…" under the box, announced', async () => {
      await cb.pressSequentially('Zzq', { delay: 40 });
      const st = nurse.getByTestId('combobox-state');
      await st.waitFor({ timeout: 10_000 });
      await nurse.waitForTimeout(1200);
      const state = await st.getAttribute('data-state');
      const text = (await st.innerText()).trim();
      const a = await attrs();
      const s = await shot(nurse, `cosign-${CFG}-A-combobox-empty`);
      const ok = state === 'empty' && /No one found who can cosign/.test(text) && a.expanded === 'false' && /No one found/.test(a.live.text);
      return ok ? { state, text, live: a.live.text, shot: s } : fail('empty', { state, text, a, shot: s });
    }, nurse);
    await rec('A', 'offline: "Offline. Connect to find a cosigning doctor." and no request', async () => {
      await cb.fill('');
      await N.ctx.setOffline(true);
      await nurse.waitForTimeout(600);
      const n0 = cosReq.length;
      await cb.pressSequentially('Lo', { delay: 60 });
      await nurse.waitForTimeout(1500);
      const st = nurse.getByTestId('combobox-state');
      const state = await st.getAttribute('data-state').catch(() => null);
      const text = (await st.innerText().catch(() => '')).trim();
      const sent = cosReq.slice(n0);
      const s = await shot(nurse, `cosign-${CFG}-A-combobox-offline`);
      const sendDisabled = await sendBtn(nurse).isDisabled().catch(() => null);
      const page = await bodyText(nurse);
      await N.ctx.setOffline(false);
      await nurse.waitForTimeout(1200);
      const ok = state === 'offline' && /Offline\. Connect to find a cosigning doctor\./.test(text) && sent.filter((x) => !x.aborted).length === 0;
      return ok ? { state, text, requests: sent, sendDisabled, offlineLine: /Offline\. Connect to send for cosign/.test(page), shot: s } : fail('offline', { state, text, requests: sent, shot: s });
    }, nurse);
    await rec('A', 'error: a failed search shows "The search didn\'t work…" + Try again, which recovers', async () => {
      await cb.fill('');
      await nurse.waitForTimeout(400);
      await nurse.route('**/agenticmrs/pendingorder/cosigners?q=**', (r) => r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":{"message":"test"}}' }));
      await cb.pressSequentially('Lo', { delay: 60 });
      const st = nurse.getByTestId('combobox-state');
      await nurse.waitForFunction(() => document.querySelector('[data-testid="combobox-state"]')?.getAttribute('data-state') === 'error', undefined, { timeout: 10_000 }).catch(() => undefined);
      const state = await st.getAttribute('data-state').catch(() => null);
      const text = (await st.innerText().catch(() => '')).trim();
      const s = await shot(nurse, `cosign-${CFG}-A-combobox-error`);
      await nurse.unroute('**/agenticmrs/pendingorder/cosigners?q=**');
      await st.getByRole('button', { name: 'Try again' }).click().catch(() => undefined);
      const back = await nurse.getByRole('option').first().waitFor({ timeout: 10_000 }).then(() => true).catch(() => false);
      const focusAfter = (await attrs()).focused;
      const ok = state === 'error' && /The search didn't work/.test(text) && back;
      return ok ? { state, text, recovered: back, focusAfterRetry: focusAfter, shot: s } : fail('error state', { state, text, recovered: back, shot: s });
    }, nurse);
    await rec('A', 'Enter picks the active row; chosen row shows name + role line; Keep goes away', async () => {
      await pickCosigner(nurse, 'Lo', U.doctor.name);
      const chosen = (await nurse.getByTestId('cosigner-chosen').innerText()).replace(/\s+/g, ' ');
      const keep = await nurse.getByRole('button', { name: /^Keep / }).isVisible().catch(() => false);
      return chosen.includes(U.doctor.name) && /Doctor/.test(chosen) && !keep ? { chosen } : fail('pick', { chosen, keep });
    }, nurse);
    await rec('A', 'design: combobox field vs the patient search field (same kit look), option rows vs patient rows', async () => {
      const style = (sel: string) =>
        nurse.locator(sel).first().evaluate((el) => {
          const s = getComputedStyle(el);
          const box = el.parentElement ? getComputedStyle(el.parentElement) : null;
          const r = el.getBoundingClientRect();
          return { h: Math.round(r.height), fontSize: s.fontSize, fontFamily: s.fontFamily.split(',')[0], radius: s.borderRadius, border: `${s.borderTopWidth} ${s.borderTopStyle}`, bg: s.backgroundColor, color: s.color, padL: s.paddingLeft, boxRadius: box?.borderRadius, boxBg: box?.backgroundColor, boxBorder: box ? `${box.borderTopWidth} ${box.borderTopStyle} ${box.borderTopColor}` : null, cls: el.className.toString().replace(/__[A-Za-z0-9_-]+/g, '').slice(0, 80) };
        });
      const change = nurse.getByRole('button', { name: /^Change cosigning doctor/ });
      await change.click();
      await nurse.getByRole('combobox', { name: 'Cosigning doctor' }).pressSequentially('Lo', { delay: 60 });
      await nurse.getByRole('option').first().waitFor({ timeout: 10_000 });
      const combo = await style('[role="combobox"]');
      const rowH = await nurse.getByRole('option').evaluateAll((els) => els.map((e) => Math.round((e as HTMLElement).getBoundingClientRect().height)));
      const rowCls = await nurse.getByRole('option').first().evaluate((e) => e.className.toString().replace(/__[A-Za-z0-9_-]+/g, '').slice(0, 120));
      // put the doctor back (keyboard), so the request goes to the doctor
      await nurse.getByRole('combobox', { name: 'Cosigning doctor' }).press('Escape');
      await nurse.getByRole('combobox', { name: 'Cosigning doctor' }).press('Escape');
      await nurse.getByRole('button', { name: `Keep ${U.doctor.name}` }).click();
      // the family link search field (same kit Field, labelled, in a form) and the patient search dock, in a second tab
      const p2 = await N.ctx.newPage();
      await go(p2, `/patient/${PA.uuid}/summary`);
      const css = (el: Element) => {
        const s = getComputedStyle(el);
        const box = el.parentElement ? getComputedStyle(el.parentElement) : null;
        const r = el.getBoundingClientRect();
        return { h: Math.round(r.height), fontSize: s.fontSize, fontFamily: s.fontFamily.split(',')[0], radius: s.borderRadius, border: `${s.borderTopWidth} ${s.borderTopStyle}`, bg: s.backgroundColor, color: s.color, padL: s.paddingLeft, boxRadius: box?.borderRadius, boxBg: box?.backgroundColor, boxBorder: box ? `${box.borderTopWidth} ${box.borderTopStyle} ${box.borderTopColor}` : null, shadow: s.boxShadow.slice(0, 80) };
      };
      let family: any = null;
      if (await tapNamed(p2, /^Link (family member|guardian)$/)) {
        const f = p2.getByLabel('Find the family member (name or ID)');
        if (await f.isVisible().catch(() => false)) {
          await f.fill('Shamika');
          await p2.waitForTimeout(2500);
          family = await f.evaluate(css);
          family.rows = await p2.getByRole('dialog').last().locator('li').evaluateAll((els) => els.slice(0, 4).map((e) => Math.round((e as HTMLElement).getBoundingClientRect().height)));
          await shot(p2, `cosign-${CFG}-A-family-search-compare`);
        }
      }
      await go(p2, '/patients');
      const sb = p2.getByRole('searchbox').first();
      await sb.fill('Shamika');
      await p2.waitForTimeout(2500);
      const search = await sb.evaluate((el) => {
        const s = getComputedStyle(el);
        const box = el.parentElement ? getComputedStyle(el.parentElement) : null;
        const r = el.getBoundingClientRect();
        return { h: Math.round(r.height), fontSize: s.fontSize, fontFamily: s.fontFamily.split(',')[0], radius: s.borderRadius, border: `${s.borderTopWidth} ${s.borderTopStyle}`, bg: s.backgroundColor, color: s.color, padL: s.paddingLeft, boxRadius: box?.borderRadius, boxBg: box?.backgroundColor, boxBorder: box ? `${box.borderTopWidth} ${box.borderTopStyle} ${box.borderTopColor}` : null, cls: el.className.toString().replace(/__[A-Za-z0-9_-]+/g, '').slice(0, 80) };
      });
      const pRows = await p2.locator('main li, main [role="option"]').evaluateAll((els) => els.slice(0, 5).map((e) => ({ h: Math.round((e as HTMLElement).getBoundingClientRect().height), cls: e.className.toString().replace(/__[A-Za-z0-9_-]+/g, '').slice(0, 80) })));
      const s2 = await shot(p2, `cosign-${CFG}-A-patient-search-compare`);
      await p2.close();
      const keys = ['fontSize', 'fontFamily', 'radius', 'border', 'bg', 'color', 'boxRadius', 'boxBg', 'boxBorder'];
      const vsFamily = family ? keys.filter((k) => (combo as any)[k] !== family[k]) : ['(family link field not reached)'];
      const vsDock = keys.filter((k) => (combo as any)[k] !== (search as any)[k]);
      const ok = vsFamily.length === 0 && Math.abs(combo.h - (family?.h ?? 0)) <= 2 && rowH.every((h) => h >= 48);
      const d = { vsFamilyLink: vsFamily, vsPatientDock: vsDock, combo, family, patientDock: search, optionRowHeights: rowH, optionRowClass: rowCls, patientRows: pRows, shot: s2 };
      return ok ? d : fail('design', d);
    }, nurse);

    // ---- send with a lost reply
    await rec('A', 'Send with the reply lost (server stores it, the phone never hears back) -> read back -> one row, toast', async () => {
      await expect(nurse.getByTestId('cosigner-chosen')).toContainText(U.doctor.name);
      await nurse.getByLabel('Note for the cosigner (optional)').fill('please review (VERIFY28 synthetic)');
      let dropped = 0;
      await nurse.route(PO_RE, async (r) => {
        if (r.request().method() === 'POST' && dropped === 0) {
          dropped++;
          await r.fetch().catch(() => undefined); // the server stores it, the phone never hears back
          return r.abort('failed');
        }
        return r.continue();
      });
      const reads: Array<string> = [];
      const onReq = (r: any) => /agenticmrs\/pendingorder(\/[0-9a-f-]{36})?(\?|$)/.test(r.url()) && reads.push(`${r.method()} ${r.url().replace(/^.*\/ws\/rest\/v1\//, '').slice(0, 90)}`);
      nurse.on('request', onReq);
      const p0 = posts.length;
      const t0 = await textMark(nurse);
      await sendBtn(nurse).click();
      // ADR 0014 saveOnce: an unknown outcome is read back (GET /pendingorder/{uuid}) before anything is sent again
      // VERIFY29: the cosign retry words "Sent to {name}. It reached the server the first time. Nothing is ordered until they cosign."
      const first = await waitText(nurse, t0, /(Not sent\.|Sent to .* for cosign|Sent to .*\. It reached the server the first time\.|already saved|was saved|reached the server|Already sent)/i, 25_000);
      const textsAfter = [...new Set((await textsSince(nurse, t0)).filter((x) => x.length < 200 && /sent|saved|cosign|connection|answer/i.test(x)))].slice(0, 8);
      const s1 = await shot(nurse, `cosign-${CFG}-A-send-lost`);
      let second = '';
      if (/^Not sent/.test(first)) {
        const t1 = await textMark(nurse);
        await sendBtn(nurse).click();
        second = await waitText(nurse, t1, /Sent to .* for cosign\. Nothing is ordered until they cosign\./, 25_000);
      }
      nurse.off('request', onReq);
      await nurse.unroute(PO_RE);
      const mine = posts.slice(p0).filter((x) => /pendingorder$/.test(x.url.split('?')[0]));
      const uuids = [...new Set(mine.map((x) => x.body?.uuid))];
      const list = await pendingOf(PA);
      reqA = list.results[0]?.uuid ?? uuids[0] ?? '';
      if (reqA) created(reqA, 'A');
      const row = list.results[0] ?? {};
      const readBack = reads.some((x) => x.startsWith('GET') && x.includes(uuids[0] ?? 'none'));
      const toast = /^Not sent/.test(first) ? second : first;
      const ok = dropped === 1 && Boolean(toast) && uuids.length === 1 && /^[0-9a-f-]{36}$/.test(uuids[0] ?? '') && list.totalCount === 1 && row.uuid === uuids[0] && row.status === 'PENDING' && row.cosigner?.uuid === U.doctor.provider;
      const retryWords = /Sent to .+\. It reached the server the first time\. Nothing is ordered until they cosign\./.test(first);
      const d = { firstOutcome: first, retryWordsCosign: retryWords, texts: textsAfter, secondOutcome: second || null, autoRecovered: !/^Not sent/.test(first) && Boolean(first), posts: mine.length, uuid: uuids[0], requests: reads, readBack, serverRows: list.totalCount, status: row.status, cosigner: row.cosigner?.display, note: row.note, lines: row.lines?.map((l: any) => l.name), shot: s1 };
      return ok ? d : fail('send', d);
    }, nurse);
    await rec('A', 'Orders: "Awaiting cosign" with the request; active list unchanged (no active order on the server)', async () => {
      await go(nurse, `/patient/${PA.uuid}/orders`);
      await nurse.waitForTimeout(1500);
      const t = await bodyText(nurse);
      const active = ((await j(api, `${REST}/order?patient=${PA.uuid}&v=custom:(uuid,display)`)).results ?? []).length;
      const s = await shot(nurse, `cosign-${CFG}-A-orders-awaiting`);
      await ax(nurse, 'nurse chart Orders (Awaiting cosign)');
      const ok = /Awaiting cosign/.test(t) && /Complete blood count/i.test(t) && /Not active yet/.test(t) && active === 0;
      return ok ? { section: true, activeOrdersOnServer: active, shot: s } : fail('orders', { text: t.slice(0, 500), active, shot: s });
    }, nurse);
    await rec('A', 'Tasks: "Sent for cosign" lists it; Today tile "Sent for cosign"', async () => {
      await go(nurse, '/tasks');
      await nurse.waitForTimeout(1500);
      const t = await bodyText(nurse);
      const row = await nurse.getByRole('button', { name: new RegExp(`^${PA.name},`) }).count();
      const s = await shot(nurse, `cosign-${CFG}-A-nurse-tasks`);
      await ax(nurse, 'nurse Tasks (Sent for cosign)');
      await go(nurse, '/today');
      const tile = await nurse.getByRole('button', { name: /^Sent for cosign: \d+ waiting, \d+ returned\. Open tasks\.$/ }).getAttribute('aria-label').catch(() => null);
      const s2 = await shot(nurse, `cosign-${CFG}-A-nurse-today`);
      await ax(nurse, 'nurse Today');
      const ok = /Sent for cosign/.test(t) && row >= 1 && Boolean(tile);
      return ok ? { rowForPatient: row, todayTile: tile, shots: [s, s2] } : fail('tasks', { row, tile, text: t.slice(0, 400), shots: [s, s2] });
    }, nurse);
  }

  // =====================================================================================================================
  // B. doctor cosigns A
  if (want('B') && reqA) {
    await rec('B', 'Today tile "Awaiting your cosign" -> /cosign -> the request (lines, note, sender)', async () => {
      const tile = await openFromInbox(doctor, PA, true);
      const t = await bodyText(doctor);
      const s = await shot(doctor, `cosign-${CFG}-B-request`);
      await ax(doctor, 'doctor /cosign/:uuid');
      const ok = /Complete blood count/i.test(t) && /please review/.test(t) && t.includes(U.nurse.name) && (await doctor.getByRole('button', { name: 'Cosign', exact: true }).isVisible());
      return ok ? { tile, url: doctor.url().replace(SPA, ''), shot: s } : fail('request', { tile, text: t.slice(0, 500), shot: s });
    }, doctor);
    await rec('B', 'axe: doctor /cosign, Today, Tasks', async () => {
      const p2 = await D.ctx.newPage();
      await go(p2, '/cosign');
      const v1 = await ax(p2, 'doctor /cosign');
      await go(p2, '/today');
      const v2 = await ax(p2, 'doctor Today');
      await go(p2, '/tasks');
      const v3 = await ax(p2, 'doctor Tasks');
      const tasks = /Awaiting your cosign/.test(await bodyText(p2));
      await p2.close();
      const n = [v1, v2, v3].flat().length;
      return n === 0 && tasks ? { tasksSection: tasks } : fail('axe or tasks', { v1, v2, v3, tasks });
    });
    await rec('B', 'Cosign -> toast; COSIGNED; orderer = doctor; encounter providers = [doctor, nurse]; Orders shows it active', async () => {
      const t0 = await textMark(doctor);
      await doctor.getByRole('button', { name: 'Cosign', exact: true }).click();
      const toast = await waitText(doctor, t0, /order(s)? cosigned\. (It is|They are) active now, under your name\./);
      const po = await pendingOne(reqA);
      const ords = await Promise.all((po.orders ?? []).map(async (o: any) => j(api, `${REST}/order/${o.uuid ?? o}?v=custom:(uuid,display,orderer:(uuid,display),encounter:(uuid))`)));
      const enc = po.cosignedEncounter?.uuid ? await j(api, `${REST}/encounter/${po.cosignedEncounter.uuid}?v=custom:(encounterProviders:(provider:(uuid,display),encounterRole:(display)))`) : {};
      const provs = (enc.encounterProviders ?? []).map((x: any) => x.provider.uuid);
      await go(doctor, `/patient/${PA.uuid}/orders`);
      const t = await bodyText(doctor);
      const s = await shot(doctor, `cosign-${CFG}-B-orders-active`);
      const ok = Boolean(toast) && po.status === 'COSIGNED' && ords.length >= 1 && ords.every((o: any) => o.orderer?.uuid === U.doctor.provider) && provs.includes(U.doctor.provider) && provs.includes(U.nurse.provider) && /Complete blood count/i.test(t);
      return ok
        ? { toast, status: po.status, orders: ords.map((o: any) => `${o.display} orderer=${o.orderer?.display}`), encounterProviders: (enc.encounterProviders ?? []).map((x: any) => `${x.provider.display} (${x.encounterRole?.display})`), shot: s }
        : fail('cosign', { toast, status: po.status, orders: ords, enc, shot: s });
    }, doctor);
    await rec('B', 'nurse: the Sent list no longer lists A', async () => {
      await go(nurse, '/tasks');
      await nurse.waitForTimeout(1500);
      const row = await nurse.getByRole('button', { name: new RegExp(`^${PA.name},`) }).count();
      return row === 0 ? { rows: row } : fail('still listed', { rows: row });
    }, nurse);
  }

  // =====================================================================================================================
  // C. return (reason required) -> nurse alert -> edit and resend -> doctor edit and cosign (dose)
  const PC = await patient('C return/edit');
  let reqC = '';
  let reqC2 = '';
  if (want('C')) {
    await rec('C', 'nurse sends Paracetamol 500 for cosign (doctor pre-filled)', async () => {
      await build(nurse, PC, 'drug');
      await expect(nurse.getByTestId('cosigner-chosen')).toContainText(U.doctor.name, { timeout: 15_000 });
      const t0 = await textMark(nurse);
      await sendBtn(nurse).click();
      const toast = await waitText(nurse, t0, /Sent to .* for cosign/);
      reqC = (await pendingOf(PC)).results[0]?.uuid ?? '';
      if (reqC) created(reqC, 'C');
      return toast && reqC ? { toast, uuid: reqC } : fail('send C', { toast });
    }, nurse);
    await rec('C', 'doctor: Return with no reason is blocked (no request), with a reason -> RETURNED + toast', async () => {
      await openFromInbox(doctor, PC, false);
      await doctor.getByRole('button', { name: new RegExp(`^Return to ${U.nurse.name}`) }).click();
      const dlg = doctor.getByRole('dialog', { name: 'Return this order?' });
      await dlg.waitFor({ timeout: 10_000 });
      const p0 = posts.length;
      await dlg.getByRole('button', { name: 'Return', exact: true }).click();
      await doctor.waitForTimeout(1200);
      const blockedText = (await dlg.innerText()).replace(/\s+/g, ' ');
      const blocked = /Write why you are returning it/.test(blockedText) && !posts.slice(p0).some((x) => /\/return/.test(x.url));
      const s1 = await shot(doctor, `cosign-${CFG}-C-return-noreason`);
      await ax(doctor, 'doctor Return sheet (error)');
      await dlg.getByLabel('Reason (required)').fill('Dose too high for weight (VERIFY28 synthetic)');
      const t0 = await textMark(doctor);
      await dlg.getByRole('button', { name: 'Return', exact: true }).click();
      const toast = await waitText(doctor, t0, /Returned to .* with your reason\./);
      const po = await pendingOne(reqC);
      const ok = blocked && Boolean(toast) && po.status === 'RETURNED' && /Dose too high/.test(po.returnReason ?? '');
      return ok ? { blocked, toast, status: po.status, reason: po.returnReason, shot: s1 } : fail('return', { blocked, blockedText: blockedText.slice(0, 300), toast, status: po.status, shot: s1 });
    }, doctor);
    await rec('C', 'nurse: Tasks top alert + row "Reason: …" -> Edit and resend -> Review with the reason -> Send (previousPendingOrder)', async () => {
      await go(nurse, '/tasks');
      await nurse.waitForTimeout(1500);
      const t = await bodyText(nurse);
      const alert = new RegExp(`An order for ${PC.name} was returned to you\\. It was not placed\\.`).test(t) || /orders? (was|were) returned to you/.test(t);
      const reason = /Reason: Dose too high for weight/.test(t);
      const s1 = await shot(nurse, `cosign-${CFG}-C-nurse-returned`);
      await ax(nurse, 'nurse Tasks (returned alert)');
      await nurse.getByRole('button', { name: `Edit and resend the order for ${PC.name}` }).click();
      await nurse.getByText('Review and send').first().waitFor({ timeout: 20_000 });
      const rv = await bodyText(nurse);
      const reviewReason = /Returned by/.test(rv) && /Dose too high for weight/.test(rv);
      const s2 = await shot(nurse, `cosign-${CFG}-C-resend-review`);
      const p0 = posts.length;
      const t0 = await textMark(nurse);
      await sendBtn(nurse).click();
      const toast = await waitText(nurse, t0, /Sent to .* for cosign/);
      const sent = posts.slice(p0).find((x) => /pendingorder$/.test(x.url.split('?')[0]));
      reqC2 = sent?.body?.uuid ?? '';
      if (reqC2) created(reqC2, 'C2');
      const ok = alert && reason && reviewReason && Boolean(toast) && sent?.body?.previousPendingOrder === reqC && reqC2 !== reqC;
      return ok ? { alert, reason, reviewReason, toast, previousPendingOrder: sent?.body?.previousPendingOrder, shots: [s1, s2] } : fail('resend', { alert, reason, reviewReason, toast, previous: sent?.body?.previousPendingOrder, shots: [s1, s2] });
    }, nurse);
    await rec('C', 'doctor: Edit and cosign -> "Review and cosign" -> Edit dose 1 -> 2 -> Cosign -> active with dose 2, history "Changed by the cosigner"', async () => {
      await openFromInbox(doctor, PC, false);
      await doctor.getByRole('button', { name: 'Edit and cosign', exact: true }).click();
      await doctor.getByText('Review and cosign').first().waitFor({ timeout: 20_000 });
      const s1 = await shot(doctor, `cosign-${CFG}-C-review-cosign`);
      await ax(doctor, 'doctor Review and cosign');
      await doctor.getByRole('button', { name: /^Edit Paracetamol/ }).click();
      const dose = doctor.getByLabel('Dose', { exact: true });
      await dose.waitFor({ timeout: 10_000 });
      await dose.fill('2');
      const qty = doctor.getByLabel('Quantity to dispense', { exact: true });
      if (await qty.count()) await qty.first().fill('6').catch(() => undefined);
      if (!(await tapNamed(doctor, /^Review/))) throw new Error('no Review after edit');
      const btn = doctor.getByRole('button', { name: /^Cosign (order|\d+ orders?)$/ });
      await btn.waitFor({ timeout: 15_000 });
      const btnName = await btn.innerText();
      const t0 = await textMark(doctor);
      await btn.click();
      const toast = await waitText(doctor, t0, /order(s)? cosigned\./);
      const po = await pendingOne(reqC2);
      const ords = await Promise.all((po.orders ?? []).map(async (o: any) => j(api, `${REST}/order/${o.uuid ?? o}?v=custom:(display,dose,orderer:(uuid))`)));
      const evs = (po.events ?? []).map((e: any) => e.action);
      await go(doctor, `/cosign/${reqC2}`);
      const hist = await bodyText(doctor);
      const s2 = await shot(doctor, `cosign-${CFG}-C-history`);
      const ok = Boolean(toast) && po.status === 'COSIGNED' && ords.some((o: any) => Number(o.dose) === 2 && o.orderer?.uuid === U.doctor.provider) && evs.includes('EDITED') && /changed the orders|Changed by the cosigner/.test(hist);
      return ok
        ? { button: btnName, toast, status: po.status, changes: po.changes, orders: ords.map((o: any) => `${o.display} dose=${o.dose}`), events: evs, shots: [s1, s2] }
        : fail('edit and cosign', { button: btnName, toast, status: po.status, changes: po.changes, orders: ords, events: evs, shots: [s1, s2] });
    }, doctor);
  }

  // =====================================================================================================================
  // D. midlevel
  const PD = await patient('D midlevel');
  if (want('D')) {
    const M = await open('midlevel');
    let reqD = '';
    // TASK-0071: a mid-level signs and cosigns only with a supervising doctor chosen; set here, cleared at the end of the part
    const setSup = (supervisor: string | null) => M.page.request.post(`${REST}/agenticmrs/me/supervisor`, { data: { supervisor } });
    await setSup(U.doctor.provider);
    await rec('D', 'nurse picks the midlevel in the combobox and sends', async () => {
      await build(nurse, PD, 'hb');
      await nurse.getByTestId('cosigner-chosen').waitFor({ timeout: 15_000 });
      await pickCosigner(nurse, 'Lo', U.midlevel.name);
      const chosen = (await nurse.getByTestId('cosigner-chosen').innerText()).replace(/\s+/g, ' ');
      const t0 = await textMark(nurse);
      await sendBtn(nurse).click();
      const toast = await waitText(nurse, t0, /Sent to .* for cosign/);
      const row = (await pendingOf(PD)).results[0] ?? {};
      reqD = row.uuid ?? '';
      if (reqD) created(reqD, 'D');
      return toast && row.cosigner?.uuid === U.midlevel.provider ? { chosen, toast, cosigner: row.cosigner?.display } : fail('send D', { chosen, toast, cosigner: row.cosigner });
    }, nurse);
    await rec('D', 'midlevel: Today tile -> request -> Cosign; orderer = midlevel', async () => {
      const tile = await openFromInbox(M.page, PD, true);
      const t0 = await textMark(M.page);
      await M.page.getByRole('button', { name: 'Cosign', exact: true }).click();
      const toast = await waitText(M.page, t0, /cosigned\./);
      const po = await pendingOne(reqD);
      const ords = await Promise.all((po.orders ?? []).map(async (o: any) => j(api, `${REST}/order/${o.uuid ?? o}?v=custom:(display,orderer:(uuid,display))`)));
      const ok = Boolean(toast) && po.status === 'COSIGNED' && ords.length > 0 && ords.every((o: any) => o.orderer?.uuid === U.midlevel.provider);
      return ok ? { tile, toast, orders: ords.map((o: any) => `${o.display} orderer=${o.orderer?.display}`) } : fail('midlevel cosign', { tile, toast, status: po.status, ords });
    }, M.page);
    await rec('D', 'midlevel: own New order still ends in Sign (no cosigner box, no Send for cosign)', async () => {
      await go(M.page, `/patient/${PD.uuid}/orders/new`);
      await expect(M.page.getByRole('radio', { name: 'Labs' })).toBeChecked({ timeout: 20_000 });
      await M.page.getByRole('searchbox', { name: 'Search tests' }).fill('complete blood');
      await M.page.getByRole('radio', { name: 'Complete blood count panel', exact: true }).click();
      await tapNamed(M.page, /^Review/);
      await M.page.waitForTimeout(1500);
      const sign = await M.page.getByRole('button', { name: /^Sign (order|\d+ orders?)$/ }).isVisible().catch(() => false);
      const box = await M.page.getByTestId('cosign-box').count();
      const send = await sendBtn(M.page).count();
      return sign && !box && !send ? { sign, cosignBox: box, send } : fail('midlevel review', { sign, box, send });
    }, M.page);
    append('cosign-errors.jsonl', { cfg: CFG, login: 'midlevel', pageErrors: M.errs });
    await setSup(null);
    await M.ctx.close();
  }

  // =====================================================================================================================
  // E. super_admin override from the patient's Orders
  const PE = await patient('E admin override');
  if (want('E')) {
    const A = await open('super_admin');
    let reqE = '';
    await rec('E', 'nurse sends CBC to the doctor', async () => {
      await build(nurse, PE, 'cbc');
      await expect(nurse.getByTestId('cosigner-chosen')).toContainText(U.doctor.name, { timeout: 15_000 });
      const t0 = await textMark(nurse);
      await sendBtn(nurse).click();
      const toast = await waitText(nurse, t0, /Sent to .* for cosign/);
      reqE = (await pendingOf(PE)).results[0]?.uuid ?? '';
      if (reqE) created(reqE, 'E');
      return toast && reqE ? { toast } : fail('send E', { toast });
    }, nurse);
    await rec('E', 'super_admin: /cosign lists only its own + the admin note', async () => {
      await go(A.page, '/cosign');
      const t = await bodyText(A.page);
      const listed = await A.page.getByRole('button', { name: new RegExp(`^${PE.name},`) }).count();
      const s = await shot(A.page, `cosign-${CFG}-E-admin-inbox`);
      return /As a clinic admin you can also cosign orders sent to another doctor/.test(t) && listed === 0 ? { adminNote: true, listedOther: listed, shot: s } : fail('admin inbox', { text: t.slice(0, 300), listed, shot: s });
    }, A.page);
    await rec('E', 'super_admin: patient Orders -> "Awaiting cosign" -> request -> Cosign (override); orderer = super_admin', async () => {
      await go(A.page, `/patient/${PE.uuid}/orders`);
      await A.page.getByText('Awaiting cosign').first().waitFor({ timeout: 20_000 });
      const s1 = await shot(A.page, `cosign-${CFG}-E-admin-orders`);
      await ax(A.page, 'super_admin chart Orders (Awaiting cosign)');
      if (!(await tapNamed(A.page, new RegExp(`To ${U.doctor.name}`)))) throw new Error('no pending row on Orders');
      await A.page.waitForURL(/\/cosign\/[0-9a-f-]{36}/, { timeout: 15_000 });
      await A.page.waitForTimeout(1500);
      const t0 = await textMark(A.page);
      await A.page.getByRole('button', { name: 'Cosign', exact: true }).click();
      const toast = await waitText(A.page, t0, /cosigned\./);
      const po = await pendingOne(reqE);
      const ords = await Promise.all((po.orders ?? []).map(async (o: any) => j(api, `${REST}/order/${o.uuid ?? o}?v=custom:(display,orderer:(uuid,display))`)));
      const ok = Boolean(toast) && po.status === 'COSIGNED' && ords.every((o: any) => o.orderer?.uuid === U.super_admin.provider) && ords.length > 0;
      return ok ? { toast, decidedBy: po.decidedBy?.display, orders: ords.map((o: any) => `${o.display} orderer=${o.orderer?.display}`), shot: s1 } : fail('override', { toast, status: po.status, ords, shot: s1 });
    }, A.page);
    append('cosign-errors.jsonl', { cfg: CFG, login: 'super_admin', pageErrors: A.errs });
    await A.ctx.close();
  }

  // =====================================================================================================================
  // F. nurse: own request read-only, ineligible cosigner (server 400 on screen), withdraw
  const PF = await patient('F ineligible/withdraw');
  if (want('F')) {
    let reqF = '';
    await rec('F', 'ineligible cosigner (POST body rewritten to the pharmacist): the server\'s 400 words on screen, nothing stored', async () => {
      await build(nurse, PF, 'cbc');
      await expect(nurse.getByTestId('cosigner-chosen')).toContainText(U.doctor.name, { timeout: 15_000 });
      await nurse.route(PO_RE, async (r) => {
        if (r.request().method() !== 'POST') return r.continue();
        const b = r.request().postDataJSON();
        b.cosigner = U.pharmacist.provider;
        return r.continue({ postData: JSON.stringify(b) });
      });
      const t0 = await textMark(nurse);
      await sendBtn(nurse).click();
      const msg = await waitText(nurse, t0, /Not sent\. The server said:/);
      await nurse.unroute(PO_RE);
      const rows = (await pendingOf(PF)).totalCount;
      const s = await shot(nurse, `cosign-${CFG}-F-ineligible`);
      const ok = /cannot cosign orders/.test(msg) && rows === 0;
      return ok ? { message: msg, rowsStored: rows, shot: s } : fail('ineligible', { message: msg, rows, shot: s });
    }, nurse);
    await rec('F', 'Send again (doctor) works; the nurse\'s own request has no Cosign / Return, says who may', async () => {
      const t0 = await textMark(nurse);
      await sendBtn(nurse).click();
      const toast = await waitText(nurse, t0, /Sent to .* for cosign/);
      reqF = (await pendingOf(PF)).results[0]?.uuid ?? '';
      if (reqF) created(reqF, 'F');
      await go(nurse, `/cosign/${reqF}`);
      const t = await bodyText(nurse);
      const cos = await nurse.getByRole('button', { name: 'Cosign', exact: true }).count();
      const ret = await nurse.getByRole('button', { name: /^Return to / }).count();
      const wd = await nurse.getByRole('button', { name: 'Withdraw', exact: true }).isVisible().catch(() => false);
      const s = await shot(nurse, `cosign-${CFG}-F-own-request`);
      await ax(nurse, 'nurse /cosign/:uuid (own)');
      // server: the nurse cannot cosign it
      const r403 = await N.ctx.request.post(`${REST}/agenticmrs/pendingorder/${reqF}/cosign`, { data: {} });
      const ok = Boolean(toast) && cos === 0 && ret === 0 && wd && r403.status() === 403;
      return ok ? { toast, cosignButtons: cos, returnButtons: ret, withdraw: wd, serverOwnCosign: r403.status(), text: t.slice(0, 200), shot: s } : fail('own', { toast, cos, ret, wd, server: r403.status(), shot: s });
    }, nurse);
    await rec('F', 'Withdraw -> toast; gone from the doctor\'s list', async () => {
      await nurse.getByRole('button', { name: 'Withdraw', exact: true }).click();
      const dlg = nurse.getByRole('dialog', { name: 'Withdraw this order?' });
      await dlg.waitFor({ timeout: 10_000 });
      const t0 = await textMark(nurse);
      await dlg.getByRole('button', { name: 'Withdraw', exact: true }).click();
      const toast = await waitText(nurse, t0, /Withdrawn\. The orders were not placed\./);
      const po = await pendingOne(reqF);
      await go(doctor, '/cosign');
      const listed = await doctor.getByRole('button', { name: new RegExp(`^${PF.name},`) }).count();
      return toast && po.status === 'WITHDRAWN' && listed === 0 ? { toast, status: po.status } : fail('withdraw', { toast, status: po.status, listed });
    }, nurse);
  }

  // =====================================================================================================================
  // G. the type-ahead never lists ineligible people or yourself (REST as each login)
  if (want('G')) {
    await rec('G', 'cosigners?q= as nurse / doctor / midlevel: only Cosign Orders + Add Orders holders, never yourself', async () => {
      const eligible = new Set([U.doctor.provider, U.midlevel.provider, U.super_admin.provider]);
      const out: Record<string, unknown> = {};
      const bad: Array<string> = [];
      for (const [login, ctx] of [['nurse', N.ctx], ['doctor', D.ctx]] as Array<[string, BrowserContext]>) {
        for (const q of ['Lo', 'Te', 'Test', 'login']) {
          const r = await ctx.request.get(`${REST}/agenticmrs/pendingorder/cosigners?q=${q}&limit=20`);
          const res = ((await r.json().catch(() => ({}))).results ?? []) as Array<any>;
          out[`${login} q=${q}`] = res.map((x) => `${x.display} [${x.label}]`);
          for (const x of res) {
            if (x.uuid === U[login].provider) bad.push(`${login} sees self (${q})`);
            if ([U.nurse.provider, U.pharmacist.provider, U.lab_tech.provider, U.clerk.provider].includes(x.uuid)) bad.push(`${login} sees ineligible ${x.display}`);
            if (x.person?.uuid && !eligible.has(x.uuid)) out[`other ${x.display}`] = x.label;
          }
        }
      }
      return bad.length ? fail('listed', { bad, out }) : out;
    });
  }

  // ---------------- wrap up
  append('cosign-errors.jsonl', { cfg: CFG, login: 'nurse', pageErrors: N.errs });
  append('cosign-errors.jsonl', { cfg: CFG, login: 'doctor', pageErrors: D.errs });
  append('cosign-summary.jsonl', { cfg: CFG, pass: steps.filter((s) => s.verdict === 'PASS').length, fail: steps.filter((s) => s.verdict === 'FAIL').map((s) => `${s.part}: ${s.name}`), axe: Object.fromEntries(Object.entries(axeAll).map(([k, v]) => [k, (v as Array<unknown>).length])) });
  await N.ctx.close();
  await D.ctx.close();
  const left = await sweep(api, `cosign ${CFG}`);
  append('cosign-created.jsonl', { cfg: CFG, kind: 'sweep', left });
  await api.dispose();
  expect(steps.filter((s) => s.verdict === 'FAIL').map((s) => `${s.part}: ${s.name}`)).toEqual([]);
});
