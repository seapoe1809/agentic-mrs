/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * ui-tester VERIFY44 (episodes 1.9.3, roles v13, bundle abbd1cd2c024, ai-gateway local ASR faster-whisper): copy of
 * verify43-new.spec.ts with the retests: V = BUG-0395 (verbatim transcript, extra synthetic clips with numbers / drug names
 * made on the host in <run>/voice/*.wav, note dictation), T = BUG-0386 (Edit keeping the name, New with a retired name, active
 * clash), BUG-0387 (list after the 1st and 2nd Save), BUG-0388b (8 taps, unit prefilled; order form Amoxicillin 500mg unit,
 * ratio strength no unit, unit changeable), O = BUG-0388a (Reactivate 6 taps, no Inactive filter). Flows V44-*.
 * VERIFY43 header follows.
 * ui-tester VERIFY43 (episodes 1.9.2, roles v13, bundle a05eec76249b): cycle 8 on the phone. SYNTHETIC data only: the
 * verify43_data.py setup <tag> fixture (patient "Ivo Zzvkfortythree<TAG>", synthetic doctor X "Test Orderer-FortyThree<TAG>"
 * with login test-v43-x-<tag>), templates named "ZZ V44 … (synthetic)".
 *  A  TASK-0080/0080b read-only "Acknowledged by …" lines for doctor / mid-level on chart Orders, Medicines, Summary; one
 *     GET orderack?order= per visible order; undone ack not shown; nurse keeps the control.
 *  V  TASK-0081 assistant mic (fake microphone + espeak-ng clip): shown only with features.transcribe, fills the box, never
 *     sends, 30 s limit, discard on close, gateway down, denied microphone.
 *  S  TASK-0079/0079b nurse Request stop on Orders / Medicines ⋮ / Summary ⋮, doctor Cosign stops it, Return / Withdraw keep it
 *     active; nobody sees both Stop and Request stop (6 logins, read-only).
 *  P  TASK-0083 Signed under my supervision: X vs doctor, 7 / 30 / 90 chips, row opens the chart; nurse / clerk / mid-level no row.
 *  T  TASK-0084 Settings › Order templates (super_admin): medicine + lab template, picks on New order (nothing preselected,
 *     allergy stop still shown), Sign; Edit same name (known BUG-0386, recorded); retire = gone from picks; doctor no entry.
 *  O  TASK-0085b admin ordering controls (6 taps each) and the blocked clinician's New order / Stop / cosign screens.
 *  C  TASK-0086 persona-credentialer: Settings rows, chart read, no write buttons, no admin settings.
 *  B  BUG-0385 upload after revoked session: the upload wording (fixture verify42_data.py upfx <V43_UTAG>).
 * Env: V43_TAG, V43_ONLY, V43_UTAG, V33_VP, V33_THEME. Rows -> results/v33.jsonl (flows V44-*) via rec().
 */
import { execFileSync } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { BASE, LOCATION, REST, RUN_OUT, SPA, test, type BrowserContext, type Locator, type Page } from '../fixtures';
import { CFG, THEME, VP, ax, ctxFor, rec, sh } from './verify33-lib';

const ONLY = (process.env.V43_ONLY ?? '').split(',').filter(Boolean);
const on = (id: string) => !ONLY.length || ONLY.includes(id);
const TAG = process.env.V43_TAG ?? 'a390';
const F = JSON.parse(fs.readFileSync(path.join(RUN_OUT, `v43-${TAG}.json`), 'utf8'));
const P = F.P as { uuid: string; name: string; identifier: string; visit: string };
const X = F.X as { provider: string; name: string; login: string; order: string; pending: string; user: string };
const O = F.orders as Record<string, string>;
const PW = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '.personas.local'), 'utf8')).password as string;
const basic = (u: string, p = PW) => 'Basic ' + Buffer.from(`${u}:${p}`).toString('base64');
const SAH = { Authorization: basic('super_admin'), Accept: 'application/json' };
const AI = `${BASE}/agenticmrs-ai/v1`;
const SFX = `${TAG.toUpperCase()}-${Date.now().toString(36).slice(-4)}`;

async function j(url: string, init: any = {}) {
  await new Promise((r) => setTimeout(r, 150)); // shared rate limit
  const r = await fetch(url.startsWith('http') ? url : `${REST}/${url}`, { ...init, headers: { ...SAH, ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...(init.headers ?? {}) } });
  const t = await r.text();
  try {
    return { status: r.status, body: t ? JSON.parse(t) : null };
  } catch {
    return { status: r.status, body: t.slice(0, 300) };
  }
}
/** A phone context for any username (dev persona password), same init as verify33-lib ctxFor (theme, trusted tap counter). */
async function ctxUser(browser: any, username: string) {
  const ctx: BrowserContext = await browser.newContext({ viewport: { width: VP[0], height: VP[1] }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, locale: 'en-US', colorScheme: THEME });
  await ctx.addInitScript((th) => {
    try { window.localStorage.setItem('agenticmrs.theme', th); } catch { /* off */ }
    (window as any).__taps = 0;
    document.addEventListener('pointerdown', (e) => { if (e.isTrusted) (window as any).__taps++; }, true);
  }, THEME);
  const s = await ctx.request.get(`${REST}/session`, { headers: { Authorization: basic(username) } });
  await ctx.request.post(`${REST}/session`, { data: { sessionLocation: LOCATION } });
  const page = await ctx.newPage();
  return { ctx, page, status: s.status() };
}
const taps = (page: Page) => page.evaluate(() => (window as any).__taps as number);
const zero = (page: Page) => page.evaluate(() => { (window as any).__taps = 0; });
const text = async (l: Locator) => ((await l.innerText().catch(() => '')) || '').replace(/\s+/g, ' ').trim();
async function go(page: Page, p: string, wait?: RegExp) {
  await page.goto(`${SPA}${p}`);
  await page.locator('[data-amrs-shell-root], main').first().waitFor({ timeout: 45_000 }).catch(() => undefined);
  await page.waitForFunction(() => !document.querySelector('[data-testid="skeleton-list"], [data-testid="skeleton-tiles"]'), undefined, { timeout: 25_000 }).catch(() => undefined);
  if (wait) await page.getByText(wait).first().waitFor({ timeout: 30_000 }).catch(() => undefined);
  await page.waitForTimeout(1500);
}
/** One check that never throws: a thrown locator wait is a FAIL row with the error + a screenshot. */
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
/** A chip in a fieldset group (ChipPick / ChipChoices) by its button words, else the More… select option. */
async function pick(scope: Page | Locator, group: string | RegExp, re: RegExp) {
  const rg = scope.getByRole('radiogroup', { name: group }).first(); // Segmented
  if (await rg.isVisible().catch(() => false)) {
    await rg.getByRole('radio', { name: re }).first().click();
    return 'radio';
  }
  const g = scope.getByRole('group', { name: group }).first();
  const b = g.getByRole('button', { name: re }).first();
  if (await b.isVisible().catch(() => false)) {
    await b.click();
    return 'chip';
  }
  const sel = g.locator('select').first();
  const opts = await sel.locator('option').evaluateAll((os) => os.map((o) => ({ v: (o as HTMLOptionElement).value, t: o.textContent ?? '' })));
  const hit = opts.find((o) => re.test(o.t));
  if (!hit) throw new Error(`no option ${re} in ${group}: ${opts.map((o) => o.t).join(', ').slice(0, 200)}`);
  await sel.selectOption(hit.v);
  return 'select';
}
/** Summary › Active medicines as one text per medicine (the ack line sits after the row button, not inside an li). */
async function summaryRows(page: Page) {
  const sec = await page.evaluate(() => {
    const h = [...document.querySelectorAll('h2,h3')].find((e) => /Active medicines/.test(e.textContent ?? ''));
    const s = h && (h.closest('section') || h.parentElement?.parentElement);
    return s ? (s as HTMLElement).innerText.replace(/\s+/g, ' ') : '';
  });
  return sec.split(/(?=\b(?:Amlodipine|Esomeprazole|Omeprazole|Acetaminophen|Metformin|Ibuprofen|Vitamin C|Paracetamol|Amoxicillin|Ondansetron|Show all)\b)/).map((x) => x.trim());
}
/** The chosen option of a ChipPick / ChipChoices group: the pressed chip, else the More… select's chosen option ('' = none). */
async function chosen(scope: Page | Locator, group: string | RegExp) {
  const g = scope.getByRole('group', { name: group }).first();
  if (!(await g.isVisible().catch(() => false))) return '';
  const p = await g.getByRole('button', { pressed: true }).allInnerTexts().catch(() => []);
  if (p.length) return p.join(' ').trim();
  const sel = g.locator('select').first();
  if (await sel.count()) {
    const t = await sel.evaluate((e) => { const s = e as HTMLSelectElement; return s.value ? (s.options[s.selectedIndex]?.textContent ?? '') : ''; }).catch(() => '');
    return t.trim();
  }
  return '';
}
// ---- BUG-0395 transcript checks: words only, number words as digits, no punctuation
const NUMW: Record<string, string> = { zero: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9', ten: '10', twice: 'twice' };
const toks = (s: string) => (s || '').toLowerCase().replace(/(\d),(\d)/g, '$1$2').replace(/[^a-z0-9. ]+/g, ' ').replace(/\.(?!\d)/g, ' ').split(/\s+/).filter(Boolean).map((w) => NUMW[w] ?? w);
/** Compares a transcript with the words spoken: verbatim (same tokens in order), inserted tokens, numbers not spoken. */
function verbatim(ref: string, hyp: string) {
  const r = toks(ref), h = toks(hyp);
  const pool = [...r];
  const inserted = h.filter((w) => { const i = pool.indexOf(w); if (i >= 0) { pool.splice(i, 1); return false; } return true; });
  const nums = (a: string[]) => a.filter((w) => /^\d/.test(w));
  const addedNumbers = nums(h).filter((n) => !nums(r).includes(n));
  return { exact: r.join(' ') === h.join(' '), inserted, addedNumbers, missing: pool };
}
const ackLines = (s: string) => (s.match(/Acknowledged by [^·]+·[^A]*/g) ?? []).map((x) => x.trim());

test.describe(`VERIFY44 cycle 8 + 9 phone ${CFG}`, () => {
  test.setTimeout(1_500_000);

  // ------------------------------------------------------------------------------------------------ A acknowledged-by lines
  test('A acknowledged-by lines (read only) for doctor and mid-level', async ({ browser }) => {
    test.skip(!on('A'));
    for (const login of ['login-doctor', 'login-midlevel', 'login-nurse']) {
      const s = await ctxFor(browser, login);
      const page = s.page;
      const ackReq: Array<string> = [];
      // the availability probe (order=00000000-…, limit=1) is counted apart: it is not a per-order read
      page.on('request', (r) => { const m = r.url().match(/\/agenticmrs\/orderack\?order=([0-9a-f-]+)/); if (m && r.method() === 'GET' && !/^0{8}-/.test(m[1])) ackReq.push(m[1]); });
      for (const screen of ['orders', 'medicines', 'summary'] as const) {
        ackReq.length = 0;
        await go(page, `/patient/${P.uuid}/${screen}`, /Acetaminophen/);
        if (screen === 'medicines') {
          const all = page.getByRole('button', { name: /^All medicines$/ }).or(page.getByRole('radio', { name: /^All medicines$/ })).first();
          if (await all.isVisible().catch(() => false)) { await all.click(); await page.waitForTimeout(2500); }
        }
        await page.waitForTimeout(2500);
        let rows = await page.locator('li').evaluateAll((els) => els.map((e) => (e as HTMLElement).innerText.replace(/\s+/g, ' ').trim()).filter((t) => t.length < 600));
        if (screen === 'summary') rows = await summaryRows(page);
        const row = (re: RegExp) => rows.filter((r) => re.test(r)).sort((a, b) => a.length - b.length)[0] ?? '';
        const acet = row(/Acetaminophen 325/), met = row(/^Metformin 1000|Metformin 1000mg/), ibu = row(/Ibuprofen Co/), aml = row(/Amlodipine 5/), wbc = row(/White blood cells/);
        const ackBtns = await page.getByRole('button', { name: /^Acknowledge / }).count();
        const dup = ackReq.filter((u, i) => ackReq.indexOf(u) !== i);
        const activeHere = rows.filter((r) => /Ordered by|1 Tab|STAT|Routine/.test(r) && !/Waiting for cosign/.test(r)).length; // visible order rows
        const ctrl = await page.locator('[data-testid="order-ack"]').count();
        const both = await page.locator('li').evaluateAll((els) => els.filter((e) => e.querySelector('[data-testid="order-ack"]') && e.querySelector('[data-testid="order-ack-lines"]')).length);
        await sh(page, `V44-A-${login}-${screen}`);
        if (login !== 'login-nurse') {
          const want = screen === 'orders' ? { acet: true, met: true, wbc: true } : { acet: true, met: true, wbc: false };
          rec('V44-A', `${login} ${screen}: "Acknowledged by …" lines on Acetaminophen (nurse) + Metformin (pharmacist)${screen === 'orders' ? ' + WBC (lab)' : ''}; none on Ibuprofen (undone) / Amlodipine (no ack); no Acknowledge button`,
            (screen === 'summary' || (/Acknowledged by .+\(/.test(acet) === want.acet && /Acknowledged by .+\(/.test(met) === want.met && (!want.wbc || /Acknowledged by .+\(/.test(wbc)))) && !/Acknowledged by/.test(ibu) && !/Acknowledged by/.test(aml) && ackBtns === 0 && ctrl === 0,
            { acet: ackLines(acet), met: ackLines(met), wbc: ackLines(wbc), ibu: ackLines(ibu), aml: ackLines(aml), ackBtns, ctrl, note: screen === 'summary' ? 'Summary shows the first rows only: checked below with a fresh ack on a shown row' : '' });
          const act = ((await j(`order?patient=${P.uuid}&status=ACTIVE&v=custom:(uuid,display)&limit=100`)).body?.results ?? []) as Array<{ uuid: string; display: string }>;
          const actSet = new Set(act.map((x) => x.uuid));
          const extra = await Promise.all(ackReq.filter((u) => !actSet.has(u)).map(async (u) => { const b = (await j(`order/${u}?v=custom:(display,action,dateStopped,voided,patient:(uuid))`)).body; return { u, display: b?.display, action: b?.action, stopped: b?.dateStopped, voided: b?.voided, samePatient: b?.patient?.uuid === P.uuid }; }));
          rec('V44-A', `${login} ${screen}: one GET orderack?order= per visible active order (${ackReq.length} requests, ${new Set(ackReq).size} orders, ${act.length} active on the server, no duplicate)`,
            dup.length === 0 && extra.length === 0 && (screen === 'orders' ? ackReq.length >= 4 : true), { n: ackReq.length, dup, active: act.length, rowsSeen: activeHere, extra });
          if (screen === 'summary' && login === 'login-doctor') {
            // a nurse acknowledges a SHOWN row (Esomeprazole) -> the doctor's Summary + Orders show the line; nurse Undo -> gone on refresh
            // the shown rows differ per fixture (same activation time): ack the first SHOWN row with no ack yet
            const MAP: Array<[RegExp, string]> = [[/^Amlodipine/, O.aml], [/^Esomeprazole/, O.eso], [/^Omeprazole Co/, O.ome], [/^Vitamin C/, O.vitc], [/^Ibuprofen Co/, O.ibu]];
            const shown = (await summaryRows(page)).filter((r) => MAP.some(([re]) => re.test(r)));
            const hit = MAP.find(([re]) => shown.length && re.test(shown[0])) ?? MAP[1];
            const rx = hit[0];
            const au = crypto.randomUUID();
            const na = await fetch(`${REST}/agenticmrs/orderack`, { method: 'POST', headers: { Authorization: basic('nurse'), Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify({ order: hit[1], scope: 'nurse', uuid: au }) });
            await go(page, `/patient/${P.uuid}/summary`, /Active medicines/);
            await page.waitForTimeout(3000);
            const eso1 = (await summaryRows(page)).find((r) => rx.test(r)) ?? '';
            await go(page, `/patient/${P.uuid}/orders`, /Amlodipine/);
            await page.waitForTimeout(2500);
            const eso1o = await text(page.locator('li').filter({ hasText: new RegExp(rx.source.slice(1)) }).filter({ hasText: /Ordered by/ }).first());
            await sh(page, 'V44-A-doctor-orders-after-nurse-ack');
            const nu = await fetch(`${REST}/agenticmrs/orderack/${au}?reason=VERIFY43%20undo`, { method: 'DELETE', headers: { Authorization: basic('nurse'), Accept: 'application/json' } });
            await go(page, `/patient/${P.uuid}/summary`, /Active medicines/);
            await page.waitForTimeout(3000);
            const eso2 = (await summaryRows(page)).find((r) => rx.test(r)) ?? '';
            rec('V44-A', `doctor Summary: nurse acknowledges a shown row (${na.status}) -> "Acknowledged by … (nurse)" on Summary and Orders; nurse Undo (${nu.status}) -> gone on refresh`,
              na.status === 201 && /Acknowledged by .+\(nurse\)/i.test(eso1) && /Acknowledged by .+\(nurse\)/i.test(eso1o) && !/Acknowledged by/.test(eso2), { row: rx.source, shown: shown.map((x) => x.slice(0, 40)), eso1: ackLines(eso1), eso1o: ackLines(eso1o), eso2: ackLines(eso2) });
          }
          rec('V44-A', `${login} ${screen}: line words "Acknowledged by {name} ({role}) · {time}", no uuid / raw scope key`,
            [...ackLines(acet), ...ackLines(met)].every((l) => /^Acknowledged by [A-Z][^()]+ \([A-Za-z ]+\) · /.test(l) && !/[0-9a-f]{8}-[0-9a-f]{4}/.test(l)), { lines: [...ackLines(acet), ...ackLines(met)] });
        } else if (screen === 'orders') {
          rec('V44-A', 'nurse chart Orders keeps the control (Acknowledge buttons, data-testid order-ack), no row with both the control and the read-only lines',
            ackBtns >= 1 && ctrl >= 1 && both === 0, { ackBtns, ctrl, both });
        }
        if (screen === 'orders' || login !== 'login-nurse') await ax(page, 'V44-A', `${login} ${screen}`);
      }
      // 360: the line wraps without truncating the title (no horizontal overflow on the row)
      if (login === 'login-doctor') {
        await go(page, `/patient/${P.uuid}/orders`, /Acetaminophen/);
        await page.waitForTimeout(2500);
        const ov = await page.evaluate(() => [...document.querySelectorAll('li')].filter((li) => /Acknowledged by/.test((li as HTMLElement).innerText))
          .map((li) => ({ sw: li.scrollWidth, cw: li.clientWidth, ell: [...li.querySelectorAll('*')].some((e) => getComputedStyle(e).textOverflow === 'ellipsis' && (e as HTMLElement).scrollWidth > (e as HTMLElement).clientWidth) })));
        rec('V44-A', `doctor Orders at ${CFG}: ack rows do not overflow / truncate (${ov.length} rows)`, ov.length >= 2 && ov.every((x) => x.sw <= x.cw + 1 && !x.ell), ov);
      }
      await s.ctx.close();
    }
  });

  // ------------------------------------------------------------------------------------------------ V voice
  test('V assistant voice (fake microphone, synthetic clip)', async ({ playwright }) => {
    test.skip(!on('V'));
    const wav = path.join(RUN_OUT, 'voice', 'q.wav'); // made on the host (tts_wav.py; no libespeak-ng in the image)
    const words = 'What is the latest blood pressure for this patient';
    const haveWav = fs.existsSync(wav);
    rec('V44-V', 'synthetic clip present (espeak-ng, host)', haveWav, { wav: path.basename(wav) });
    const browser = await playwright.chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', ...(haveWav ? [`--use-file-for-fake-audio-capture=${wav}%noloop`] : [])] });
    try {
      for (const [login, where] of [['login-doctor', 'chart'], ['login-doctor', 'global'], ['login-nurse', 'global'], ['login-nurse', 'chart']] as const) {
        const s = await ctxFor(browser, login);
        const page = s.page;
        const ai: Array<{ m: string; url: string; status?: number }> = [];
        page.on('request', (r) => { if (/\/agenticmrs-ai\/v1\//.test(r.url()) && r.method() !== 'GET') ai.push({ m: r.method(), url: r.url().split('/v1/')[1] }); });
        const open = async () => {
          await go(page, where === 'chart' ? `/patient/${P.uuid}/summary` : '/today');
          await page.getByRole('button', { name: /^Ask the assistant/ }).first().click();
          const dlg = page.getByRole('dialog', { name: /Assistant/ }).last();
          await dlg.waitFor({ timeout: 20_000 });
          await page.waitForTimeout(1500);
          return dlg;
        };
        const id = `${login.replace('login-', '')} ${where}`;
        let dlg = await open();
        const mic = dlg.getByRole('button', { name: /^Speak instead of typing$/ });
        const box = dlg.getByLabel(/^Ask the assistant/).first();
        await step(page, 'V44-V', `${id}: mic shown (transcribe on), 44 px, aria-pressed false, no "coming soon"`, async () => {
          const bb = await mic.boundingBox();
          const pressed = await mic.getAttribute('aria-pressed');
          const soon = await dlg.getByText(/coming soon/i).count();
          return { ok: Boolean(bb && bb.width >= 44 && bb.height >= 44) && pressed === 'false' && soon === 0, detail: { bb, pressed, soon } };
        });
        await zero(page);
        const n0 = ai.length;
        await mic.click();
        await step(page, 'V44-V', `${id}: recording state: timer "Recording 0:0x of 0:30", Stop button aria-pressed true`, async () => {
          const st = dlg.getByText(/^Recording \d+:\d\d of 0:30\. Speak, then tap Stop\.$/);
          await st.waitFor({ timeout: 10_000 });
          const stopB = dlg.getByRole('button', { name: /^Stop recording \(/ });
          return { ok: (await stopB.getAttribute('aria-pressed')) === 'true', detail: await text(st) };
        });
        if (where === 'chart') { await sh(page, `V44-V-${id.replace(' ', '-')}-recording`); await ax(page, 'V44-V', `${id} recording`); }
        await page.waitForTimeout(6000);
        const tr = page.waitForResponse((r) => /\/agenticmrs-ai\/v1\/transcribe/.test(r.url()), { timeout: 60_000 }).catch(() => null);
        await dlg.getByRole('button', { name: /^Stop recording \(/ }).click();
        const r = await tr;
        const tb: any = r ? await r.json().catch(() => ({})) : {};
        await step(page, 'V44-V', `${id}: Stop -> transcribe 200 -> text in the box, nothing sent (taps 2, then Send = 3)`, async () => {
          await page.waitForFunction((el) => (el as HTMLTextAreaElement).value.length > 3, await box.elementHandle(), { timeout: 20_000 }).catch(() => undefined);
          await page.waitForTimeout(2500);
          const val = await box.inputValue().catch(() => '');
          const sent = ai.slice(n0).filter((x) => !/^transcribe/.test(x.url));
          const line = await text(dlg.getByText(/^Check the words, then tap Send\.$/));
          return { ok: r?.status() === 200 && /blood|pressure|patient|latest/i.test(val) && sent.length === 0 && (await taps(page)) === 2, detail: { status: r?.status(), text: tb.text, engine: tb.engine, local: tb.local, val, sent, line, taps: await taps(page) } };
        });
        {
          const val = await box.inputValue().catch(() => '');
          const vb = verbatim(words, val);
          rec('V44-V', `${id}: BUG-0395 transcript verbatim ("${words}"), no added number / word, engine asr, local`,
            vb.exact && vb.addedNumbers.length === 0 && vb.inserted.length === 0 && tb.engine === 'asr' && tb.local === true, { val, text: tb.text, engine: tb.engine, model: tb.model, check: tb.check, checkReasons: tb.checkReasons, ...vb });
        }
        if (where === 'chart') { await sh(page, `V44-V-${id.replace(' ', '-')}-filled`); await ax(page, 'V44-V', `${id} filled`); }
        // discard on close: record, close the sheet -> no transcribe, reopen = idle and empty
        if (login === 'login-doctor' && where === 'global') {
          await box.fill('');
          const n1 = ai.length;
          await mic.click();
          await dlg.getByRole('button', { name: /^Stop recording \(/ }).waitFor({ timeout: 10_000 });
          await page.waitForTimeout(2500);
          await page.keyboard.press('Escape');
          await page.waitForTimeout(1000);
          if (await dlg.isVisible().catch(() => false)) await dlg.getByRole('button', { name: /^Close/ }).first().click().catch(() => undefined);
          await page.waitForTimeout(4000);
          const live = await page.evaluate(() => (window as any).__amrsTracks ?? null);
          dlg = page.getByRole('dialog', { name: /Assistant/ }).last();
          await page.getByRole('button', { name: /^Ask the assistant/ }).first().click();
          await dlg.waitFor({ timeout: 15_000 });
          await page.waitForTimeout(1500);
          const pressed = await dlg.getByRole('button', { name: /^Speak instead of typing$/ }).getAttribute('aria-pressed').catch(() => null);
          const val = await dlg.getByLabel(/^Ask the assistant/).first().inputValue().catch(() => '?');
          rec('V44-V', 'discard on close: recording closed with the sheet, no transcribe sent, reopened mic idle, box empty',
            ai.slice(n1).length === 0 && pressed === 'false' && val === '', { after: ai.slice(n1), pressed, val, live });
          // 30 s limit: auto-stop + transcribe without a tap
          const n2 = ai.length;
          const tr2 = page.waitForResponse((x) => /\/agenticmrs-ai\/v1\/transcribe/.test(x.url()), { timeout: 70_000 }).catch(() => null);
          const t0 = Date.now();
          await dlg.getByRole('button', { name: /^Speak instead of typing$/ }).click();
          const r2 = await tr2;
          rec('V44-V', `30 s limit: auto-stop and transcribe at ${Math.round((Date.now() - t0) / 1000)} s without a tap, nothing sent`,
            Boolean(r2) && Date.now() - t0 >= 29_000 && Date.now() - t0 <= 40_000 && ai.slice(n2).filter((x) => !/^transcribe/.test(x.url)).length === 0, { s: (Date.now() - t0) / 1000, status: r2?.status() });
          await page.waitForTimeout(2000);
          // gateway down: transcribe aborted -> plain failure line, box unchanged
          await dlg.getByLabel(/^Ask the assistant/).first().fill('');
          await page.route('**/agenticmrs-ai/v1/transcribe', (rt) => rt.abort('failed'));
          await dlg.getByRole('button', { name: /^Speak instead of typing$/ }).click();
          await page.waitForTimeout(3000);
          await dlg.getByRole('button', { name: /^Stop recording \(/ }).click();
          const fl = await dlg.getByText(/^Voice didn't work this time\. Tap the mic to try again, or type\.$/).waitFor({ timeout: 20_000 }).then(() => true).catch(() => false);
          await sh(page, 'V44-V-gateway-down');
          await ax(page, 'V44-V', 'gateway down');
          rec('V44-V', 'gateway down (transcribe refused): "Voice didn\'t work this time. Tap the mic to try again, or type.", box empty, no raw error',
            fl && (await dlg.getByLabel(/^Ask the assistant/).first().inputValue()) === '' && !/(Error|fetch|50\d)/.test(await text(dlg)), { fl });
          await page.unroute('**/agenticmrs-ai/v1/transcribe');
        }
        await s.ctx.close();
      }
      // transcribe off in the gateway features -> no mic, no "coming soon"
      const s = await ctxFor(browser, 'login-doctor');
      await s.page.route('**/agenticmrs-ai/v1/status', async (rt) => {
        const r = await rt.fetch();
        const b = await r.json().catch(() => ({}));
        b.features = { ...(b.features ?? {}), transcribe: false };
        await rt.fulfill({ response: r, json: b });
      });
      await go(s.page, '/today');
      await s.page.getByRole('button', { name: /^Ask the assistant/ }).first().click();
      const d2 = s.page.getByRole('dialog', { name: /Assistant/ }).last();
      await d2.waitFor({ timeout: 15_000 });
      await s.page.waitForTimeout(2000);
      rec('V44-V', 'features.transcribe false: no mic button and no "Voice coming soon" line', (await d2.getByRole('button', { name: /^Speak instead of typing$/ }).count()) === 0 && (await d2.getByText(/coming soon/i).count()) === 0);
      await s.ctx.close();
    } finally {
      await browser.close();
    }
    // denied microphone: a browser without the fake-UI flag and no permission
    const b2 = await playwright.chromium.launch({ args: ['--use-fake-device-for-media-stream'] });
    try {
      const s = await ctxFor(b2, 'login-doctor');
      await go(s.page, '/today');
      await s.page.getByRole('button', { name: /^Ask the assistant/ }).first().click();
      const d = s.page.getByRole('dialog', { name: /Assistant/ }).last();
      await d.waitFor({ timeout: 15_000 });
      await s.page.waitForTimeout(1500);
      const mic = d.getByRole('button', { name: /^Speak instead of typing$/ });
      if (await mic.isVisible().catch(() => false)) {
        await mic.click();
        await s.page.waitForTimeout(4000);
        const t = await text(d);
        await sh(s.page, 'V44-V-denied');
        rec('V44-V', `microphone not allowed: plain line (${(t.match(/Microphone is blocked[^.]*\.|Voice didn't work[^.]*\./) ?? ['?'])[0]}), not recording, nothing sent`,
          /Microphone is blocked\. Allow it in the browser settings, or type\.|Voice didn't work this time/.test(t) && (await d.getByRole('button', { name: /^Stop recording/ }).count()) === 0, { t: t.slice(0, 300) });
      } else {
        rec('V44-V', 'microphone not allowed: mic hidden (canRecord false) - info', true, 'hidden');
      }
      await s.ctx.close();
    } finally {
      await b2.close();
    }
  });

  // ------------------------------------------------------------------------------------------------ V2 BUG-0395 more clips
  test('V2 BUG-0395: synthetic clips with numbers and drug names, assistant + note dictation, verbatim', async ({ playwright }) => {
    test.skip(!on('V2'));
    const CLIPS: Array<{ f: string; words: string; drugs: Array<string>; where: 'assistant' | 'note'; info?: boolean }> = [
      { f: 'c1b', words: 'Please start amoxicillin 500 milligrams three times a day for seven days', drugs: ['amoxicillin'], where: 'assistant' },
      { f: 'c2', words: 'Blood pressure 142 over 91, pulse 88, temperature 37.8', drugs: [], where: 'assistant' },
      { f: 'c3', words: 'Give metformin 1000 milligrams twice daily and recheck potassium tomorrow', drugs: ['metformin', 'potassium'], where: 'note' },
      { f: 'd1', words: 'Patient reports cough for three days. Plan paracetamol 500 milligrams as needed.', drugs: ['paracetamol'], where: 'note' },
      { f: 'c1', words: 'Start amoxicillin 500 milligrams three times a day for seven days', drugs: ['amoxicillin'], where: 'assistant', info: true },
    ];
    for (const c of CLIPS) {
      const wav = path.join(RUN_OUT, 'voice', `${c.f}.wav`);
      if (!fs.existsSync(wav)) { rec('V44-V2', `clip ${c.f} present (host espeak-ng)`, false, wav); continue; }
      const secs = (fs.statSync(wav).size - 44) / 2 / 22050;
      const browser = await playwright.chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${wav}%noloop`] });
      try {
        const s = await ctxFor(browser, 'login-doctor');
        const page = s.page;
        const writes: Array<string> = [];
        page.on('request', (r) => { if (r.method() !== 'GET' && /\/ws\/rest\/v1\/(encounter|obs|visit)/.test(r.url())) writes.push(r.url()); });
        const ai: Array<string> = [];
        page.on('request', (r) => { if (/\/agenticmrs-ai\/v1\//.test(r.url()) && r.method() !== 'GET') ai.push(r.url().split('/v1/')[1]); });
        let box: Locator;
        let stopBtn: () => Locator;
        if (c.where === 'assistant') {
          await go(page, `/patient/${P.uuid}/summary`);
          await page.getByRole('button', { name: /^Ask the assistant/ }).first().click();
          const dlg = page.getByRole('dialog', { name: /Assistant/ }).last();
          await dlg.waitFor({ timeout: 20_000 });
          await page.waitForTimeout(1500);
          box = dlg.getByLabel(/^Ask the assistant/).first();
          await dlg.getByRole('button', { name: /^Speak instead of typing$/ }).click();
          stopBtn = () => dlg.getByRole('button', { name: /^Stop recording \(/ });
        } else {
          await go(page, `/patient/${P.uuid}/notes/new`);
          box = page.getByLabel('A few words', { exact: true });
          await page.getByRole('button', { name: 'Dictate into A few words' }).click();
          await page.getByText('Recording. Speak, then tap Stop.').waitFor({ timeout: 10_000 });
          stopBtn = () => page.getByRole('button', { name: /^Stop dictation/ });
        }
        await page.waitForTimeout(Math.ceil(secs * 1000) + 1500);
        const tr = page.waitForResponse((r) => /\/agenticmrs-ai\/v1\/transcribe/.test(r.url()), { timeout: 60_000 }).catch(() => null);
        await stopBtn().click();
        const r = await tr;
        const tb: any = r ? await r.json().catch(() => ({})) : {};
        await page.waitForFunction((el) => (el as HTMLTextAreaElement).value.length > 3, await box.elementHandle(), { timeout: 20_000 }).catch(() => undefined);
        await page.waitForTimeout(1500);
        const val = await box.inputValue().catch(() => '');
        const vb = verbatim(c.words, val);
        const refNums = toks(c.words).filter((w) => /^\d/.test(w));
        const numsKept = refNums.every((n) => toks(val).includes(n));
        const drugsOk = c.drugs.every((d) => toks(val).includes(d));
        await sh(page, `V44-V2-${c.f}-${c.where}`);
        if (c.f === 'c3' || c.f === 'c2') await ax(page, 'V44-V2', `${c.where} after transcript (${c.f})`);
        const ok = r?.status() === 200 && vb.addedNumbers.length === 0 && vb.inserted.length <= 1 && numsKept && drugsOk && writes.length === 0 && ai.filter((x) => !/^transcribe/.test(x)).length === 0;
        rec('V44-V2', `${c.info ? 'info (espeak runs "start amoxicillin" together) ' : ''}${c.where} clip ${c.f} "${c.words}": no added number, <= 1 inserted word, spoken numbers + drug names kept, nothing sent / saved`,
          c.info ? true : ok, { ok, val, text: tb.text, engine: tb.engine, check: tb.check, checkReasons: tb.checkReasons, exact: vb.exact, inserted: vb.inserted, addedNumbers: vb.addedNumbers, missing: vb.missing, numsKept, drugsOk, writes, ai });
        await s.ctx.close();
      } finally {
        await browser.close();
      }
    }
  });

  // ------------------------------------------------------------------------------------------------ S request stop
  test('S nurse Request stop, doctor cosign / return, nurse withdraw, nobody sees both', async ({ browser }) => {
    test.skip(!on('S'));
    const n = await ctxFor(browser, 'login-nurse');
    const page = n.page;
    const posts: Array<{ status: number; url: string }> = [];
    page.on('response', (r) => { if (r.request().method() === 'POST' && /\/agenticmrs\/pendingorder(\?|$)/.test(r.url())) posts.push({ status: r.status(), url: r.url() }); });
    const sendStop = async (where: string, open: () => Promise<void>, name: RegExp) => {
      await zero(page);
      const p0 = posts.length;
      await open();
      const dlg = page.getByRole('dialog', { name: 'Request stop' });
      await dlg.waitFor({ timeout: 15_000 });
      const cos = await text(dlg.getByRole('button', { name: /^Change cosign|cosign/i }).first());
      await sh(page, `V44-S-${where}-sheet`);
      await ax(page, 'V44-S', `Request stop sheet (${where})`);
      // required reason: Send without a chip shows "Choose a reason." and sends nothing
      await dlg.getByRole('button', { name: 'Send for cosign' }).click();
      const need = await dlg.getByText('Choose a reason.').isVisible().catch(() => false);
      await dlg.getByRole('button', { name: 'Side effect' }).click();
      await dlg.getByRole('button', { name: 'Send for cosign' }).dblclick(); // double tap safe
      const toast = await page.getByText(/^Stop request sent to /).first().waitFor({ timeout: 20_000 }).then(() => page.getByText(/^Stop request sent to /).first().innerText()).catch(() => '');
      await page.waitForTimeout(2500);
      const tp = await taps(page);
      const sent = posts.slice(p0);
      rec('V44-S', `${where}: reason required ("Choose a reason." before a chip), Send for cosign -> ONE POST pendingorder (double tap) ${sent.map((x) => x.status)}, toast "${toast}"`,
        need && sent.length === 1 && sent[0].status === 200 && /^Stop request sent to /.test(toast), { need, sent, cos, toast });
      return tp;
    };
    // 1 Orders
    await go(page, `/patient/${P.uuid}/orders`, /Omeprazole/);
    await step(page, 'V44-S', 'nurse chart Orders: Request stop on active drug rows, never Stop', async () => {
      const rq = await page.getByRole('button', { name: /^Request stop for / }).count();
      const st = await page.getByRole('button', { name: /^Stop / }).count();
      return { ok: rq >= 4 && st === 0, detail: { rq, st } };
    });
    // Orders: the cosigner is changed to the doctor (the prefilled default is the visit's last clinician); Medicines / Summary keep the default
    const t1 = await sendStop('Orders', async () => {
      await page.getByRole('button', { name: /^Request stop for Omeprazole Co/ }).click();
      const dlg = page.getByRole('dialog', { name: 'Request stop' });
      await dlg.waitFor({ timeout: 15_000 });
      const ch = dlg.getByRole('button', { name: /^Change cosign/ }).first();
      if (await ch.isVisible().catch(() => false)) await ch.click();
      const cb = page.getByRole('combobox', { name: /Cosigning doctor|cosign/i }).first();
      await cb.pressSequentially('Lo', { delay: 60 }); // the type-ahead matches given / family names ("Doctor" is a middle name)
      await page.getByRole('option', { name: /Test Doctor Login/ }).first().click();
      await page.waitForTimeout(800);
    }, /Omeprazole/);
    rec('V44-S', `Orders (cosigner changed to the doctor): ${t1} pointer taps incl. the cosigner change, 1 refused Send and the double tap (info)`, true, { t1 });
    await step(page, 'V44-S', 'Orders row: "Stop requested · waiting for {doctor}", no second Request stop for that order', async () => {
      const row = page.locator('li').filter({ hasText: /Omeprazole Co/ }).filter({ hasText: /Ordered by/ }).first();
      const t = await text(row);
      const again = await page.getByRole('button', { name: /^Request stop for Omeprazole Co/ }).count();
      await sh(page, 'V44-S-Orders-requested');
      await ax(page, 'V44-S', 'Orders after the request');
      return { ok: /Stop requested · waiting for [A-Z]/.test(t) && again === 0, detail: { t: t.slice(0, 300), again } };
    });
    // 2 Medicines ⋮
    await go(page, `/patient/${P.uuid}/medicines`);
    const all = page.getByRole('button', { name: /^All medicines$/ }).or(page.getByRole('radio', { name: /^All medicines$/ })).first();
    if (await all.isVisible().catch(() => false)) { await all.click(); await page.waitForTimeout(2500); }
    let t2 = 0;
    await step(page, 'V44-S', 'nurse chart Medicines ⋮ -> Request stop for Esomeprazole -> sent', async () => {
      t2 = await sendStop('Medicines', async () => {
        await page.getByRole('button', { name: /^Actions for Esomeprazole/ }).first().click();
        await page.getByRole('button', { name: /^Request stop for Esomeprazole/ }).first().click();
      }, /Esomeprazole/);
      const t = await text(page.locator('li').filter({ hasText: /Esomeprazole/ }).first());
      await sh(page, 'V44-S-Medicines-requested');
      return { ok: /Stop requested · waiting for/.test(t), detail: { t: t.slice(0, 300), taps: t2 } };
    });
    rec('V44-S', `Medicines: ${t2 - 2} taps (budget 4: ⋮, Request stop, chip, Send; measured ${t2} minus the refused Send and the second click of the double tap)`, t2 > 0 && t2 - 2 <= 4, { t2 });
    // 3 Summary ⋮
    await go(page, `/patient/${P.uuid}/summary`, /Active medicines/);
    let t3 = 0;
    let s3name = '';
    await step(page, 'V44-S', 'nurse Summary Active medicines ⋮ -> Request stop on the first shown row not yet requested -> sent', async () => {
      const names = (await page.getByRole('button', { name: /^Actions for / }).evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') ?? ''))).map((x) => x.replace(/^Actions for /, ''));
      s3name = names.find((x) => !/Omeprazole|Esomeprazole/.test(x)) ?? '';
      const esc = s3name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      t3 = await sendStop('Summary', async () => {
        await page.getByRole('button', { name: new RegExp(`^Actions for ${esc}`) }).first().click();
        await page.getByRole('button', { name: new RegExp(`^Request stop for ${esc}`) }).first().click();
      }, /./);
      await page.waitForTimeout(1500);
      const t = await text(page.locator('li').filter({ hasText: s3name.split(' ')[0] }).first());
      await sh(page, 'V44-S-Summary-requested');
      await ax(page, 'V44-S', 'Summary after the request');
      return { ok: /Stop requested · waiting for/.test(t) && t3 - 2 <= 4, detail: { names, s3name, t: t.slice(0, 300), taps: t3 - 2 } };
    });
    // duplicate refused through REST (the phone offers no second request); orders still active
    const pend = (await j(`agenticmrs/pendingorder?patient=${P.uuid}&status=PENDING`)).body?.results ?? [];
    const stopOf = (ord: string) => pend.find((p: any) => JSON.stringify(p).includes(ord));
    const actOrders = ((await j(`order?patient=${P.uuid}&status=ACTIVE&v=custom:(uuid,display)&limit=100`)).body?.results ?? []) as Array<{ uuid: string; display: string }>;
    const s3order = actOrders.find((x) => s3name && x.display.includes(s3name.split(' ')[0]))?.uuid ?? 'none';
    const ps1 = pend.find((p: any) => /Omeprazole Co/.test(JSON.stringify(p.lines ?? p))), ps2 = pend.find((p: any) => /stops Esomeprazole/.test(JSON.stringify(p.lines ?? p)));
    const ps3 = pend.find((p: any) => s3name && p !== ps1 && p !== ps2 && new RegExp(`stops ${s3name.split(' ')[0]}`).test(JSON.stringify(p.lines ?? p)));
    void stopOf;
    const act = async (o: string) => !(await j(`order/${o}?v=custom:(dateStopped)`)).body?.dateStopped;
    rec('V44-S', '3 stop requests PENDING on the server, the 3 orders still active (held until cosign)', Boolean(ps1 && ps2 && ps3) && (await act(O.ome)) && (await act(O.eso)) && (await act(s3order)),
      { ps1: ps1?.uuid, ps2: ps2?.uuid, ps3: ps3?.uuid, lines: pend.map((p: any) => (p.lines ?? []).map((l: any) => l.detail ?? l.display).join(' | ')).slice(0, 4) });
    // offline: the sheet says so and sends nothing
    await go(page, `/patient/${P.uuid}/orders`, /Amlodipine/);
    await step(page, 'V44-S', 'offline: Request stop sheet says "Offline. Connect to send a stop request." and sends nothing', async () => {
      // any active row without a request yet (the Summary step picked the first shown row)
      const free = (await page.getByRole('button', { name: /^Request stop for / }).evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') ?? '')))
        .filter((x) => !/Omeprazole|Esomeprazole/.test(x) && !(s3name && x.includes(s3name.split(' ')[0])));
      await page.getByRole('button', { name: free[0] ?? 'none', exact: true }).first().click();
      const dlg = page.getByRole('dialog', { name: 'Request stop' });
      await dlg.waitFor({ timeout: 10_000 });
      const p0 = posts.length;
      await n.ctx.setOffline(true);
      await page.waitForTimeout(1500);
      await dlg.getByRole('button', { name: 'Patient refused' }).click().catch(() => undefined);
      await dlg.getByRole('button', { name: 'Send for cosign' }).click({ timeout: 3000 }).catch(() => undefined);
      await page.waitForTimeout(1500);
      const off = await dlg.getByText('Offline. Connect to send a stop request.').isVisible().catch(() => false);
      await sh(page, 'V44-S-offline');
      await n.ctx.setOffline(false);
      await dlg.getByRole('button', { name: 'Keep order' }).click().catch(() => page.keyboard.press('Escape'));
      return { ok: off && posts.length === p0, detail: { off, posts: posts.slice(p0) } };
    });
    // 4 doctor cosigns S1, returns S2
    const d = await ctxFor(browser, 'login-doctor');
    const dp = d.page;
    await step(dp, 'V44-S', 'doctor Awaiting cosign: "Stop Omeprazole…" line with the reason and requester; Cosign stops it (3 taps from the list row)', async () => {
      await go(dp, '/cosign', /Stop /);
      const li = await dp.getByText(/Stop Omeprazole Co/).count();
      await sh(dp, 'V44-S-doctor-inbox');
      await ax(dp, 'V44-S', 'doctor Awaiting cosign (stop lines)');
      await go(dp, `/cosign/${ps1.uuid}`, /Omeprazole/);
      const body = await text(dp.locator('main'));
      const edit = await dp.getByRole('button', { name: 'Edit and cosign' }).count();
      await sh(dp, 'V44-S-doctor-stop-request');
      await ax(dp, 'V44-S', 'doctor stop request screen');
      await dp.getByRole('button', { name: 'Cosign', exact: true }).click();
      const toast = await dp.getByText(/^Cosigned\. The order is stopped now, under your name\./).first().waitFor({ timeout: 20_000 }).then(() => true).catch(() => false);
      await dp.waitForTimeout(2000);
      const stopped = !(await act(O.ome));
      const st = (await j(`agenticmrs/pendingorder/${ps1.uuid}`)).body?.status;
      return { ok: li >= 1 && /Side effect/.test(body) && /Stop request\. The order stays active until you cosign/.test(body) && edit === 0 && toast && stopped && st === 'COSIGNED', detail: { li, edit, toast, stopped, st, body: body.slice(0, 400) } };
    });
    const retLogin = /Midlevel/.test(JSON.stringify(ps2?.cosigner ?? ps2 ?? '')) ? 'login-midlevel' : 'login-doctor';
    const rc = retLogin === 'login-doctor' ? d : await ctxFor(browser, retLogin);
    await step(rc.page, 'V44-S', `${retLogin} (the prefilled cosigner) Return of the Medicines stop request: RETURNED, order stays active`, async () => {
      const dp = rc.page;
      await go(dp, `/cosign/${ps2.uuid}`, /Esomeprazole/);
      await dp.getByRole('button', { name: /^Return to / }).click();
      const dlg = dp.getByRole('dialog', { name: 'Return this stop request?' });
      await dlg.waitFor({ timeout: 10_000 });
      const hint = await text(dlg);
      await dlg.getByLabel('Reason (required)').fill('Keep it for now (VERIFY44 synthetic)');
      await dlg.getByRole('button', { name: 'Return', exact: true }).click();
      await dp.waitForTimeout(2500);
      const st = (await j(`agenticmrs/pendingorder/${ps2.uuid}`)).body?.status;
      return { ok: st === 'RETURNED' && (await act(O.eso)) && /The order stays active/.test(hint), detail: { st, hint: hint.slice(0, 200) } };
    });
    if (rc !== d) await rc.ctx.close();
    // 5 nurse withdraws S3
    await step(page, 'V44-S', 'nurse Withdraw of the Summary stop request: WITHDRAWN, order stays active; the row offers Request stop again', async () => {
      await go(page, `/cosign/${ps3.uuid}`, new RegExp(s3name.split(' ')[0]));
      await page.getByRole('button', { name: 'Withdraw', exact: true }).first().click();
      const dlg = page.getByRole('dialog', { name: 'Withdraw this stop request?' });
      await dlg.waitFor({ timeout: 10_000 });
      const hint = await text(dlg);
      await dlg.getByRole('button', { name: 'Withdraw', exact: true }).click();
      await page.waitForTimeout(2500);
      const st = (await j(`agenticmrs/pendingorder/${ps3.uuid}`)).body?.status;
      await go(page, `/patient/${P.uuid}/orders`, /Amlodipine/);
      const again = await page.getByRole('button', { name: new RegExp(`^Request stop for ${s3name.split(' ')[0]}`) }).count();
      const esoAgain = await page.getByRole('button', { name: /^Request stop for Esomeprazole/ }).count();
      const omeGone = await page.getByRole('button', { name: /^Request stop for Omeprazole Co/ }).count();
      await sh(page, 'V44-S-after-cosign-return-withdraw');
      return { ok: st === 'WITHDRAWN' && (await act(s3order)) && /stays active/.test(hint) && again >= 1 && esoAgain === 1 && omeGone === 0, detail: { st, again, esoAgain, omeGone, s3name } };
    });
    await n.ctx.close();
    await d.ctx.close();
    // 6 nobody sees both (read-only contexts)
    for (const login of ['login-doctor', 'login-midlevel', 'login-pharmacist', 'login-nurse', 'login-clerk', 'login-lab_tech', 'login-super_admin', 'login-credentialer']) {
      const c = await ctxFor(browser, login);
      await go(c.page, `/patient/${P.uuid}/orders`, /Amlodipine/);
      await c.page.waitForTimeout(1500);
      const st = await c.page.getByRole('button', { name: /^Stop (?!requested)/ }).count();
      const rq = await c.page.getByRole('button', { name: /^Request stop for / }).count();
      const want = login === 'login-nurse' ? 'request' : ['login-doctor', 'login-midlevel', 'login-pharmacist', 'login-super_admin'].includes(login) ? 'stop' : 'none';
      const got = st && rq ? 'both' : st ? 'stop' : rq ? 'request' : 'none';
      rec('V44-S', `${login}: chart Orders shows ${got} (want ${want}); never both`, got === want, { st, rq });
      await c.ctx.close();
    }
  });

  // ------------------------------------------------------------------------------------------------ P supervised list
  test('P Signed under my supervision', async ({ browser }) => {
    test.skip(!on('P'));
    const sup = F.supervised as Record<string, { order: string; note: string }>;
    const x = await ctxUser(browser, X.login);
    const page = x.page;
    const reqs: Array<string> = [];
    page.on('request', (r) => { if (/\/supervisor\/signed/.test(r.url())) reqs.push(r.url().split('/agenticmrs/')[1]); });
    await go(page, '/today');
    await zero(page);
    await step(page, 'V44-P', 'X (synthetic doctor): More -> Signed under my supervision = 2 taps; X\'s order + note listed, newest first, read only', async () => {
      await page.getByRole('link', { name: 'More', exact: true }).or(page.getByRole('button', { name: 'More', exact: true })).first().click();
      await page.getByRole('button', { name: /^Signed under my supervision/ }).or(page.getByRole('link', { name: /^Signed under my supervision/ })).first().click();
      await page.getByRole('heading', { name: 'Signed under my supervision' }).waitFor({ timeout: 20_000 });
      await page.waitForTimeout(3000);
      const tp = await taps(page);
      const main = await text(page.locator('main'));
      const rows = await page.locator('main li').allInnerTexts();
      await sh(page, 'V44-P-X-list');
      await ax(page, 'V44-P', 'X list');
      const hasOrder = rows.some((r) => /Metformin Co/.test(r) && r.includes(P.name));
      const hasNote = rows.some((r) => /Visit Note|Note/.test(r) && r.includes(P.name) && !/Metformin/.test(r));
      const notDoctor = !rows.some((r) => /Amoxicillin/.test(r));
      const actions = await page.locator('main').getByRole('button', { name: /^(Cosign|Stop|Edit|Delete|Return)/ }).count();
      return { ok: tp === 2 && hasOrder && hasNote && notDoctor && /Signed by /.test(main) && actions === 0, detail: { tp, rows: rows.map((r) => r.replace(/\s+/g, ' ').slice(0, 160)).slice(0, 6), actions } };
    });
    await step(page, 'V44-P', 'period chips 7 / 30 / 90: 30 and 90 ask with since, 7 without; one chip pressed', async () => {
      const r0 = reqs.length;
      await pick(page, /How far back/, /^30 days$/);
      await page.waitForTimeout(2500);
      await pick(page, /How far back/, /^90 days$/);
      await page.waitForTimeout(2500);
      await pick(page, /How far back/, /^7 days$/);
      await page.waitForTimeout(2500);
      const q = reqs.slice(r0);
      const pressed = await page.getByRole('group', { name: /How far back/ }).getByRole('button', { pressed: true }).allInnerTexts();
      return { ok: q.filter((u) => /since=/.test(u)).length >= 2 && q.some((u) => !/since=/.test(u)) && pressed.length === 1 && /7 days/.test(pressed[0]), detail: { q, pressed } };
    });
    await step(page, 'V44-P', 'row tap opens the patient chart (Orders for an order row, Visit notes for a note row)', async () => {
      await zero(page);
      await page.locator('main li').filter({ hasText: /Metformin Co/ }).first().getByRole('button').or(page.locator('main li').filter({ hasText: /Metformin Co/ }).first().getByRole('link')).first().click();
      await page.waitForURL(/\/patient\/[0-9a-f-]+\/(orders|notes)/, { timeout: 20_000 });
      const u1 = page.url().replace(/^.*\/spa\/agenticmrs/, '');
      await page.goBack();
      await page.getByRole('heading', { name: 'Signed under my supervision' }).waitFor({ timeout: 20_000 });
      await page.waitForTimeout(2000);
      await page.locator('main li').filter({ hasNotText: /Metformin/ }).filter({ hasText: P.name }).first().getByRole('button').or(page.locator('main li').filter({ hasNotText: /Metformin/ }).filter({ hasText: P.name }).first().getByRole('link')).first().click();
      await page.waitForURL(/\/patient\/[0-9a-f-]+\/(orders|notes|summary)/, { timeout: 20_000 });
      const u2 = page.url().replace(/^.*\/spa\/agenticmrs/, '');
      return { ok: u1.includes(`/patient/${P.uuid}/orders`) && u2.includes(`/patient/${P.uuid}/notes`), detail: { u1, u2 } };
    });
    await x.ctx.close();
    // doctor (Y) sees its own, not X's
    const d = await ctxFor(browser, 'login-doctor');
    await go(d.page, '/supervised', /Signed under my supervision/);
    await d.page.waitForTimeout(3000);
    const drows = (await d.page.locator('main li').allInnerTexts()).filter((r) => r.includes(P.name));
    await sh(d.page, 'V44-P-doctor-list');
    rec('V44-P', 'doctor (persona): sees the mid-level order under the doctor (Amoxicillin), not X\'s Metformin Co', drows.some((r) => /Amoxicillin/.test(r)) && !drows.some((r) => /Metformin Co/.test(r)),
      { drows: drows.map((r) => r.replace(/\s+/g, ' ').slice(0, 140)) });
    await d.ctx.close();
    for (const login of ['login-nurse', 'login-clerk', 'login-midlevel', 'login-credentialer']) {
      const c = await ctxFor(browser, login);
      const lr: Array<string> = [];
      c.page.on('request', (r) => { if (/\/supervisor\/signed/.test(r.url())) lr.push(r.url()); });
      await go(c.page, '/more');
      const row = await c.page.getByText(/^Signed under my supervision/).count();
      await go(c.page, '/supervised');
      const words = await text(c.page.locator('main'));
      rec('V44-P', `${login}: no More row; direct /supervised says "Not available for your role." and asks no list`, row === 0 && /Not available for your role\./.test(words) && lr.length === 0, { row, words: words.slice(0, 160), lr });
      await c.ctx.close();
    }
  });

  // ------------------------------------------------------------------------------------------------ T order templates
  test('T order templates: super_admin builds, doctor uses, retire', async ({ browser }) => {
    test.skip(!on('T'));
    const a = await ctxFor(browser, 'login-super_admin');
    const page = a.page;
    const tw: Array<{ m: string; status: number; url: string }> = [];
    page.on('response', (r) => { if (/ordertemplates\/orderTemplate/.test(r.url()) && r.request().method() !== 'GET') tw.push({ m: r.request().method(), status: r.status(), url: r.url().split('orderTemplate')[1] }); });
    const medName = `ZZ V44 Amoxicillin ${SFX} (synthetic)`;
    const labName = `ZZ V44 WBC STAT ${SFX} (synthetic)`;
    const esc = (n: string) => new RegExp(n.replace(/[()]/g, '.'));
    const listText = async (p: Page) => text(p.locator('main'));
    const nameCount = (t: string, n: string) => t.split(n).length - 1;
    await go(page, '/more');
    await zero(page);
    await step(page, 'V44-T', 'BUG-0388b: super_admin More › Settings › Order templates › New › Medicine › Amoxicillin 500mg › dose › How often › For how long › Save = 8 taps (+ typing), unit prefilled Milligram; 201', async () => {
      await page.getByRole('link', { name: /^Settings/ }).or(page.getByRole('button', { name: /^Settings/ })).first().click();
      await page.getByRole('link', { name: /^Order templates/ }).or(page.getByRole('button', { name: /^Order templates/ })).first().click();
      await page.getByRole('heading', { name: 'Order templates', level: 1 }).waitFor({ timeout: 20_000 });
      await page.waitForTimeout(1500);
      await sh(page, 'V44-T-home');
      await ax(page, 'V44-T', 'Order templates home');
      await page.getByRole('button', { name: /^(New template|Add the first template)$/ }).first().click();
      const dlg = page.getByRole('dialog', { name: 'New template' });
      await dlg.waitFor({ timeout: 10_000 });
      await pick(dlg, /What is it for/, /^Medicine$/);
      await dlg.getByRole('searchbox', { name: 'Search medicines' }).or(dlg.getByLabel('Search medicines')).first().fill('Amoxicillin 500');
      await dlg.getByRole('radio', { name: /^Amoxicillin 500mg/ }).first().click();
      await dlg.getByLabel('Dose', { exact: true }).fill('500');
      await page.waitForTimeout(800);
      const unit = await chosen(dlg, 'Unit');
      const unitTap = !unit;
      if (unitTap) await pick(dlg, 'Unit', /^(Milligram|mg)/i);
      const route = await chosen(dlg, 'Route');
      if (!route) await pick(dlg, 'Route', /^Oral/i);
      await pick(dlg, 'How often', /(Thrice daily|Three times|TID)/i);
      await pick(dlg, 'For how long', /^5 days$/);
      const nameBox = dlg.getByLabel('Template name');
      const suggested = await nameBox.inputValue();
      await nameBox.fill(medName); // typing, not counted
      await sh(page, 'V44-T-medicine-form');
      await ax(page, 'V44-T', 'medicine template form');
      await dlg.getByRole('button', { name: 'Save template' }).click();
      const saved = await page.getByText(/^Template saved\. Clinicians see it when they order\./).first().waitFor({ timeout: 20_000 }).then(() => true).catch(() => false);
      const tp = await taps(page);
      await page.waitForTimeout(3000);
      const listNow = await listText(page);
      await sh(page, 'V44-T-home-after-save');
      rec('V44-T', 'BUG-0387: the home list shows the new template right after the FIRST Save (no reload)', listNow.includes(medName), { listNow: listNow.slice(0, 300) });
      return { ok: saved && tw.some((x) => x.m === 'POST' && x.status === 201) && tp === 8 && /Milligram|^mg/i.test(unit) && Boolean(route), detail: { tp, unit, unitTap, route, suggested, tw } };
    });
    await step(page, 'V44-T', 'super_admin: New › Test › White blood cells › STAT › Save = 201; BUG-0387 second Save shows both at once', async () => {
      await page.getByRole('button', { name: /^(New template|Add the first template)$/ }).first().click();
      const dlg = page.getByRole('dialog', { name: 'New template' });
      await dlg.waitFor({ timeout: 10_000 });
      await pick(dlg, /What is it for/, /^Test$/);
      await dlg.getByRole('searchbox', { name: 'Search tests' }).or(dlg.getByLabel('Search tests')).first().fill('white blood');
      await dlg.getByRole('radio', { name: /^White blood cells$/ }).first().click();
      await pick(dlg, 'Urgency', /^STAT$/);
      await dlg.getByLabel('Template name').fill(labName);
      await dlg.getByRole('button', { name: 'Save template' }).click();
      const saved = await page.getByText(/^Template saved\./).first().waitFor({ timeout: 20_000 }).then(() => true).catch(() => false);
      await page.waitForTimeout(3000);
      const home0 = await listText(page);
      await sh(page, 'V44-T-home-2');
      rec('V44-T', 'BUG-0387: the SECOND Save (list not empty before) shows the new template without a reload, first still listed', home0.includes(labName) && home0.includes(medName), { home0: home0.slice(0, 400) });
      return { ok: saved && /Medicines/.test(home0) && /Tests/.test(home0), detail: { home: home0.slice(0, 400) } };
    });
    await step(page, 'V44-T', 'BUG-0386: New with an ACTIVE template name: "Another template already has this name. Choose a different name.", nothing sent', async () => {
      await page.getByRole('button', { name: /^(New template|Add the first template)$/ }).first().click();
      const dlg = page.getByRole('dialog', { name: 'New template' });
      await dlg.waitFor({ timeout: 10_000 });
      await pick(dlg, /What is it for/, /^Test$/);
      await dlg.getByRole('searchbox', { name: 'Search tests' }).or(dlg.getByLabel('Search tests')).first().fill('white blood');
      await dlg.getByRole('radio', { name: /^White blood cells$/ }).first().click();
      await dlg.getByLabel('Template name').fill(medName.toUpperCase());
      await page.waitForTimeout(800);
      const live = await text(dlg);
      const before = tw.length;
      await dlg.getByRole('button', { name: 'Save template' }).click();
      await page.waitForTimeout(2500);
      const after = await text(dlg);
      await sh(page, 'V44-T-name-clash');
      await ax(page, 'V44-T', 'name clash');
      const sent = tw.slice(before).filter((x) => x.m === 'POST');
      await dlg.getByRole('button', { name: /^Cancel$/ }).first().click().catch(() => page.keyboard.press('Escape'));
      await page.waitForTimeout(800);
      const discard = page.getByRole('button', { name: /^(Discard|Discard changes|Leave)/ }).first();
      if (await discard.isVisible().catch(() => false)) await discard.click();
      return { ok: /Another template already has this name\. Choose a different name\./.test(after) && sent.length === 0 && !/connection/i.test(after), detail: { live: /Another template/.test(live), sent, after: after.slice(0, 300) } };
    });
    await step(page, 'V44-T', 'BUG-0386: Edit the medicine template keeping its name (7 days): saved, no 500, list shows it once at once with 7 days', async () => {
      await go(page, '/settings/order-templates', /Order templates/);
      await page.getByRole('button', { name: esc(medName) }).or(page.getByRole('link', { name: esc(medName) })).first().click();
      await page.getByRole('button', { name: 'Edit', exact: true }).first().click();
      const dlg = page.getByRole('dialog', { name: 'Edit template' });
      await dlg.waitFor({ timeout: 10_000 });
      const nm = await dlg.getByLabel('Template name').inputValue();
      await pick(dlg, 'For how long', /^7 days$/).catch(() => pick(dlg, 'For how long', /days$/));
      const before = tw.length;
      await dlg.getByRole('button', { name: 'Save template' }).click();
      const saved = await page.getByText(/^Template saved\./).first().waitFor({ timeout: 20_000 }).then(() => true).catch(() => false);
      await page.waitForTimeout(3000);
      const res = tw.slice(before);
      const shown = (await page.locator('[role="alert"], [role="status"]').allInnerTexts()).join(' | ').replace(/\s+/g, ' ').slice(0, 300);
      await page.keyboard.press('Escape').catch(() => undefined);
      await page.waitForTimeout(800);
      const listNow = await listText(page);
      await sh(page, 'V44-T-edit-same-name');
      await go(page, '/settings/order-templates', /Order templates/);
      const listReload = await listText(page);
      return { ok: saved && nm === medName && !res.some((x) => x.status >= 500) && res.some((x) => x.m === 'POST' && x.status === 201) && nameCount(listReload, medName) === 1 && listNow.includes(medName),
        detail: { nm, res, shown, now: listNow.slice(0, 300), reload: listReload.slice(0, 400) } };
    });
    await a.ctx.close();
    // doctor uses them; BUG-0388b order form unit prefill
    const d = await ctxFor(browser, 'login-doctor');
    const dp = d.page;
    const enc: Array<{ status: number }> = [];
    dp.on('response', (r) => { if (r.request().method() === 'POST' && /\/ws\/rest\/v1\/encounter(\?|$)/.test(r.url())) enc.push({ status: r.status() }); });
    await step(dp, 'V44-T', 'BUG-0388b order form: Amoxicillin 500mg prefills unit Milligram; the clinician can change it (Tablet / another chip)', async () => {
      await go(dp, `/patient/${P.uuid}/orders/new`);
      await dp.getByRole('radio', { name: 'Meds' }).click();
      await dp.getByRole('searchbox', { name: 'Search medicines' }).fill('Amoxicillin 500');
      await dp.getByRole('radio', { name: /^Amoxicillin 500mg/ }).first().click();
      await dp.waitForTimeout(1500);
      const unit0 = await chosen(dp, 'Unit');
      await sh(dp, 'V44-T-orderform-amox500-unit');
      const g = dp.getByRole('group', { name: 'Unit' }).first();
      const other = g.getByRole('button', { pressed: false }).first();
      let unit1 = '';
      if (await other.isVisible().catch(() => false)) { await other.click(); await dp.waitForTimeout(500); unit1 = await chosen(dp, 'Unit'); }
      else { const sel = g.locator('select').first(); const v = await sel.locator('option').nth(2).getAttribute('value'); if (v) await sel.selectOption(v); unit1 = await chosen(dp, 'Unit'); }
      return { ok: /^(Milligram|mg)/i.test(unit0) && Boolean(unit1) && unit1 !== unit0, detail: { unit0, unit1 } };
    });
    await step(dp, 'V44-T', 'BUG-0388b order form: ratio strength Amoxicillin 250mg/5ml prefills NO unit', async () => {
      await go(dp, `/patient/${P.uuid}/orders/new`);
      await dp.getByRole('radio', { name: 'Meds' }).click();
      await dp.getByRole('searchbox', { name: 'Search medicines' }).fill('Amoxicillin 250mg/5ml');
      await dp.getByRole('radio', { name: /^Amoxicillin 250mg\/5ml/ }).first().click();
      await dp.waitForTimeout(1500);
      const unit = await chosen(dp, 'Unit');
      await sh(dp, 'V44-T-orderform-ratio-unit');
      // second ratio: Augmentin 250mg+62.5mg/5ml (combination) fills nothing either
      await go(dp, `/patient/${P.uuid}/orders/new`);
      await dp.getByRole('radio', { name: 'Meds' }).click();
      await dp.getByRole('searchbox', { name: 'Search medicines' }).fill('Augmentin 250');
      const aug = dp.getByRole('radio', { name: /^Augmentin 250mg\+62\.5mg\/5ml/ }).first();
      let unit2 = '(not listed)';
      if (await aug.isVisible({ timeout: 8000 }).catch(() => false)) { await aug.click(); await dp.waitForTimeout(1500); unit2 = await chosen(dp, 'Unit'); }
      return { ok: unit === '' && (unit2 === '' || unit2 === '(not listed)'), detail: { unit, unit2 } };
    });
    await step(dp, 'V44-T', 'doctor New order › Meds › Amoxicillin: template chip shown (labelled group), nothing preselected; tap fills dose 500 + "Filled in from the template"; allergy stop still shown', async () => {
      await go(dp, `/patient/${P.uuid}/orders/new`);
      await dp.getByRole('radio', { name: 'Meds' }).click();
      await dp.getByRole('searchbox', { name: 'Search medicines' }).fill('Amoxicillin 500');
      await dp.getByRole('radio', { name: /^Amoxicillin 500mg/ }).first().click();
      const g = dp.getByRole('group', { name: 'Templates (tap to fill in)' });
      await g.waitFor({ timeout: 20_000 });
      const chips = await g.getByRole('button').allInnerTexts();
      const pressed0 = await g.getByRole('button', { pressed: true }).count();
      const dose0 = await dp.getByLabel('Dose', { exact: true }).inputValue().catch(() => '?');
      await sh(dp, 'V44-T-doctor-picks');
      await g.getByRole('button', { name: esc(medName) }).click();
      await dp.waitForTimeout(1000);
      const dose1 = await dp.getByLabel('Dose', { exact: true }).inputValue().catch(() => '?');
      const filled = await text(dp.getByText(/^Filled in from the template/).first());
      const allergy = await dp.getByText(/patient is allergic to/i).first().isVisible().catch(() => false);
      const dur = await chosen(dp, 'For how long').catch(() => '');
      await dp.getByLabel('Dose', { exact: true }).fill('250');
      const dose2 = await dp.getByLabel('Dose', { exact: true }).inputValue();
      await sh(dp, 'V44-T-doctor-applied-allergy');
      await ax(dp, 'V44-T', 'doctor New order with template applied');
      return { ok: chips.filter((c) => c.includes(medName)).length === 1 && pressed0 === 0 && dose0 === '' && dose1 === '500' && /Filled in from the template/.test(filled) && allergy && dose2 === '250', detail: { chips, pressed0, dose0, dose1, filled, allergy, dur } };
    });
    await step(dp, 'V44-T', 'doctor New order › Labs › White blood cells: template chip, nothing preselected; tap = STAT; Review -> Sign = 201 (template only prefilled)', async () => {
      await go(dp, `/patient/${P.uuid}/orders/new`);
      const labs = dp.getByRole('radio', { name: 'Labs' });
      if (!(await labs.isChecked().catch(() => false))) await labs.click();
      await dp.getByRole('searchbox', { name: 'Search tests' }).fill('white blood');
      await dp.getByRole('radio', { name: /^White blood cells$/ }).first().click();
      const g = dp.getByRole('group', { name: 'Templates (tap to fill in)' });
      await g.waitFor({ timeout: 20_000 });
      const pressed0 = await g.getByRole('button', { pressed: true }).count();
      await g.getByRole('button', { name: esc(labName) }).click();
      await dp.waitForTimeout(800);
      const stat = [...(await dp.getByRole('radiogroup', { name: 'Urgency' }).getByRole('radio', { checked: true }).allInnerTexts().catch(() => [])),
        ...(await dp.getByRole('group', { name: 'Urgency' }).getByRole('button', { pressed: true }).allInnerTexts().catch(() => []))];
      const e0 = enc.length;
      await dp.getByRole('button', { name: /^Review (order|\d+ orders?)$/ }).first().click();
      await dp.getByRole('button', { name: /^Sign (order|\d+ orders?)$/ }).first().click();
      await dp.waitForTimeout(4000);
      await sh(dp, 'V44-T-doctor-lab-signed');
      return { ok: pressed0 === 0 && /STAT/.test(stat.join(' ')) && enc.slice(e0).some((x) => x.status === 201), detail: { pressed0, stat, enc: enc.slice(e0) } };
    });
    await step(dp, 'V44-T', 'doctor: Settings has no Order templates row; /settings/order-templates says only a system administrator', async () => {
      await go(dp, '/settings');
      const row = await dp.getByText(/^Order templates/).count();
      await go(dp, '/settings/order-templates');
      const w = await text(dp.locator('main'));
      return { ok: row === 0 && /Only a system administrator can manage order templates\./.test(w), detail: { row, w: w.slice(0, 200) } };
    });
    // retire both (super_admin, 4 taps each from the list) -> gone from picks
    const a2 = await ctxFor(browser, 'login-super_admin');
    const tw2: Array<{ m: string; status: number }> = [];
    a2.page.on('response', (r) => { if (/ordertemplates\/orderTemplate/.test(r.url()) && r.request().method() !== 'GET') tw2.push({ m: r.request().method(), status: r.status() }); });
    const retire = async (nm: string, label: string) => step(a2.page, 'V44-T', `super_admin retire "${nm.slice(0, 26)}…" ${label}: row › Retire › reason chip › Confirm = 4 taps; gone from the list at once`, async () => {
      await go(a2.page, '/settings/order-templates', /Order templates/);
      await zero(a2.page);
      await a2.page.getByRole('button', { name: esc(nm) }).first().click();
      await a2.page.getByRole('button', { name: 'Retire', exact: true }).first().click();
      const dlg = a2.page.getByRole('dialog').filter({ hasText: /^Retire / }).last();
      await dlg.waitFor({ timeout: 10_000 });
      await dlg.getByRole('button', { name: 'No longer used' }).click();
      await dlg.getByRole('button', { name: 'Retire template' }).click();
      const ok = await a2.page.getByText(/retired\. Clinicians no longer see it\./).first().waitFor({ timeout: 20_000 }).then(() => true).catch(() => false);
      const tp = await taps(a2.page);
      await a2.page.waitForTimeout(2500);
      const lst = await listText(a2.page);
      return { ok: ok && tp === 4 && !lst.includes(nm), detail: { tp, gone: !lst.includes(nm) } };
    });
    await retire(labName, '(lab)');
    await retire(medName, '(medicine, 2nd version)');
    await sh(a2.page, 'V44-T-after-retire');
    await step(a2.page, 'V44-T', 'BUG-0386: New medicine template with the RETIRED name: saved (201, no 500), listed once', async () => {
      await go(a2.page, '/settings/order-templates', /Order templates/);
      await a2.page.getByRole('button', { name: /^(New template|Add the first template)$/ }).first().click();
      const dlg = a2.page.getByRole('dialog', { name: 'New template' });
      await dlg.waitFor({ timeout: 10_000 });
      await pick(dlg, /What is it for/, /^Medicine$/);
      await dlg.getByRole('searchbox', { name: 'Search medicines' }).or(dlg.getByLabel('Search medicines')).first().fill('Amoxicillin 500');
      await dlg.getByRole('radio', { name: /^Amoxicillin 500mg/ }).first().click();
      await dlg.getByLabel('Dose', { exact: true }).fill('500');
      await a2.page.waitForTimeout(600);
      if (!(await chosen(dlg, 'Unit'))) await pick(dlg, 'Unit', /^(Milligram|mg)/i);
      if (!(await chosen(dlg, 'Route'))) await pick(dlg, 'Route', /^Oral/i);
      await pick(dlg, 'How often', /(Thrice daily|Three times|TID)/i);
      await pick(dlg, 'For how long', /^5 days$/);
      await dlg.getByLabel('Template name').fill(medName);
      const before = tw2.length;
      await dlg.getByRole('button', { name: 'Save template' }).click();
      const saved = await a2.page.getByText(/^Template saved\./).first().waitFor({ timeout: 20_000 }).then(() => true).catch(() => false);
      await a2.page.waitForTimeout(3000);
      const res = tw2.slice(before);
      const lst = await listText(a2.page);
      const err = await text(dlg).catch(() => '');
      await sh(a2.page, 'V44-T-new-retired-name');
      return { ok: saved && !res.some((x) => x.status >= 500) && nameCount(lst, medName) === 1, detail: { res, list: lst.slice(0, 300), err: err.slice(0, 200) } };
    });
    await retire(medName, '(re-created)');
    await a2.ctx.close();
    await step(dp, 'V44-T', 'after retire: no template chips on Amoxicillin / WBC for the doctor', async () => {
      await go(dp, `/patient/${P.uuid}/orders/new`);
      const labs = dp.getByRole('radio', { name: 'Labs' });
      if (!(await labs.isChecked().catch(() => false))) await labs.click();
      await dp.getByRole('searchbox', { name: 'Search tests' }).fill('white blood');
      await dp.getByRole('radio', { name: /^White blood cells$/ }).first().click();
      await dp.waitForTimeout(3000);
      const g1 = await dp.getByRole('group', { name: 'Templates (tap to fill in)' }).getByRole('button', { name: esc(labName) }).count();
      await go(dp, `/patient/${P.uuid}/orders/new`);
      await dp.getByRole('radio', { name: 'Meds' }).click();
      await dp.getByRole('searchbox', { name: 'Search medicines' }).fill('Amoxicillin 500');
      await dp.getByRole('radio', { name: /^Amoxicillin 500mg/ }).first().click();
      await dp.waitForTimeout(3000);
      const g2 = await dp.getByRole('group', { name: 'Templates (tap to fill in)' }).getByRole('button', { name: esc(medName) }).count();
      return { ok: g1 === 0 && g2 === 0, detail: { g1, g2 } };
    });
    await d.ctx.close();
  });

  // ------------------------------------------------------------------------------------------------ O ordering turned off
  test('O admin turns ordering off / deactivates / reactivates; blocked clinician screens', async ({ browser }) => {
    test.skip(!on('O'));
    const a = await ctxFor(browser, 'login-super_admin');
    const ap = a.page;
    const ordW: Array<{ url: string; status: number }> = [];
    ap.on('response', (r) => { if (r.request().method() === 'POST' && /\/credentialing\/provider\/[^/]+\/(ordering|deactivate|reactivate)/.test(r.url())) ordW.push({ url: r.url().split('/provider/')[1], status: r.status() }); });
    const xp = await ctxUser(browser, X.login);
    const xg = xp.page;
    const statusReads: Array<string> = [];
    xg.on('request', (r) => { if (/\/agenticmrs\/ordering\/status/.test(r.url())) statusReads.push(r.url()); });
    const signBtn = (p: Page) => p.getByRole('button', { name: /^Sign (order|\d+ orders?)$/ }).first();
    const toReview = async () => {
      await go(xg, `/patient/${P.uuid}/orders/new`);
      const labs = xg.getByRole('radio', { name: 'Labs' });
      if (!(await labs.isChecked().catch(() => false))) await labs.click();
      await xg.getByRole('searchbox', { name: 'Search tests' }).fill('white blood');
      await xg.getByRole('radio', { name: /^White blood cells$/ }).first().click();
      await xg.waitForTimeout(800);
      await xg.getByRole('button', { name: /^Review (order|\d+ orders?)$/ }).first().click();
      await xg.waitForTimeout(1500);
    };
    // before: expired licence + DEA = an info note only, Sign enabled
    await step(xg, 'V44-O', 'X active with expired licence + expired DEA: info note only (never blocks), no "Ordering off" banner, Sign enabled', async () => {
      await toReview();
      const note = await text(xg.getByTestId('ordering-notices'));
      const banner = await xg.getByTestId('ordering-blocked').count();
      const en = await signBtn(xg).isEnabled();
      await sh(xg, 'V44-O-expired-note');
      await ax(xg, 'V44-O', 'New order with the expired-licence note');
      return { ok: /licence expired on/i.test(note) && /DEA registration expired on/.test(note) && /This doesn't stop ordering\./.test(note) && banner === 0 && en, detail: { note, banner, en } };
    });
    const adminDo = async (label: string, action: RegExp, chip: RegExp | null) => {
      await go(ap, '/more');
      await zero(ap);
      await ap.getByRole('link', { name: /^Settings/ }).or(ap.getByRole('button', { name: /^Settings/ })).first().click();
      await ap.getByRole('link', { name: /^Credentialing/ }).or(ap.getByRole('button', { name: /^Credentialing/ })).first().click();
      await ap.getByRole('heading', { name: /^Credentialing/, level: 1 }).waitFor({ timeout: 20_000 });
      await ap.waitForTimeout(2000);
      // BUG-0388a (VERIFY44): no Inactive filter tap: with a search term the default Active filter lists deactivated staff too
      const search = ap.getByRole('searchbox').first();
      if (await search.isVisible().catch(() => false)) { await search.fill(X.name.split(' ')[1]); await ap.waitForTimeout(1500); }
      const tapsBeforeRow = await taps(ap);
      await ap.getByRole('button', { name: new RegExp(X.name) }).or(ap.getByRole('link', { name: new RegExp(X.name) })).first().click();
      await ap.getByRole('button', { name: action }).first().waitFor({ timeout: 20_000 });
      await ap.getByRole('button', { name: action }).first().evaluate((e) => e.scrollIntoView({ block: 'center' })); // not under the sticky header
      await ap.waitForTimeout(400);
      await ap.getByRole('button', { name: action }).first().click();
      const dlg = ap.getByRole('dialog').filter({ hasText: new RegExp(`(Mark|Deactivate|Reactivate) ${X.name}.*\\?`) }).last();
      await dlg.waitFor({ timeout: 10_000 });
      const say = await text(dlg);
      const reasons = dlg.getByRole('group', { name: 'Reason' }).getByRole('button');
      if (chip) await dlg.getByRole('button', { name: chip }).first().click();
      else await reasons.first().click();
      await sh(ap, `V44-O-confirm-${label}`);
      await ax(ap, 'V44-O', `confirm sheet ${label}`);
      const w0 = ordW.length;
      await dlg.getByRole('button', { name: 'Confirm', exact: true }).click();
      await ap.waitForTimeout(3000);
      const tp = await taps(ap);
      const card = await text(ap.locator('main'));
      return { tp, tapsBeforeRow, say, w: ordW.slice(w0), card };
    };
    let r1: any;
    await step(ap, 'V44-O', 'admin Mark not credentialed: Settings › Credentialing › row › Mark not credentialed › reason chip › Confirm = 6 taps (+ search typing); 200; card "Not credentialed"', async () => {
      r1 = await adminDo('not-credentialed', /^Mark not credentialed$/, null);
      await sh(ap, 'V44-O-card-not-credentialed');
      return { ok: r1.tp === 6 && r1.w.some((x: any) => x.status === 200) && /Not credentialed/.test(r1.card) && /Expired licences don't do this|can't sign or send orders/.test(r1.say), detail: { tp: r1.tp, w: r1.w, say: r1.say.slice(0, 300) } };
    });
    await step(xg, 'V44-O', 'blocked X New order: "Ordering off" banner (0 taps), why + reason, Sign disabled', async () => {
      await toReview();
      const b = await text(xg.getByTestId('ordering-blocked'));
      const en = await signBtn(xg).isEnabled().catch(() => null);
      await sh(xg, 'V44-O-banner-not-credentialed');
      await ax(xg, 'V44-O', 'New order blocked (not credentialed)');
      return { ok: /Ordering off/i.test(b) && /You can't sign new orders/.test(b) && /marked you not credentialed/.test(b) && /Stopping an order still works/.test(b) && en === false, detail: { b, en } };
    });
    await step(xg, 'V44-O', 'blocked X: Stop of X\'s own Paracetamol works (DISCONTINUE 201, order stopped)', async () => {
      await go(xg, `/patient/${P.uuid}/orders`, /Paracetamol/);
      await xg.getByRole('button', { name: /^Stop Paracetamol/ }).first().click();
      const dlg = xg.getByRole('dialog', { name: 'Stop this order?' });
      await dlg.waitFor({ timeout: 10_000 });
      const st = xg.waitForResponse((r) => r.request().method() === 'POST' && /\/ws\/rest\/v1\/encounter(\?|$)/.test(r.url()), { timeout: 20_000 }).catch(() => null);
      await dlg.getByRole('button', { name: 'Stop order' }).click();
      const r = await st;
      await xg.waitForTimeout(2000);
      const stopped = Boolean((await j(`order/${X.order}?v=custom:(dateStopped)`)).body?.dateStopped);
      return { ok: r?.status() === 201 && stopped, detail: { status: r?.status(), stopped } };
    });
    await step(xg, 'V44-O', 'blocked X cosign screen: Cosign disabled with the message; Return works (RETURNED)', async () => {
      await go(xg, `/cosign/${X.pending}`, /Ondansetron/);
      const cos = xg.getByRole('button', { name: 'Cosign', exact: true });
      const en = await cos.isEnabled().catch(() => null);
      const b = await text(xg.getByTestId('ordering-blocked').or(xg.getByText(/You can't cosign orders now/)).first());
      await sh(xg, 'V44-O-cosign-blocked');
      await ax(xg, 'V44-O', 'cosign blocked');
      await xg.getByRole('button', { name: /^Return to / }).click();
      const dlg = xg.getByRole('dialog', { name: 'Return this order?' });
      await dlg.waitFor({ timeout: 10_000 });
      await dlg.getByLabel('Reason (required)').fill('Ordering off for me (VERIFY44 synthetic)');
      await dlg.getByRole('button', { name: 'Return', exact: true }).click();
      await xg.waitForTimeout(2500);
      const st = (await j(`agenticmrs/pendingorder/${X.pending}`)).body?.status;
      return { ok: en === false && /can't cosign orders now/.test(b) && /still return it/.test(b) && st === 'RETURNED', detail: { en, b, st } };
    });
    await step(ap, 'V44-O', 'admin Mark credentialed (6 taps) then Deactivate (6 taps): 200s; X banner says deactivated', async () => {
      const r2 = await adminDo('credentialed', /^Mark credentialed$/, null);
      const r3 = await adminDo('deactivate', /^Deactivate$/, null);
      await toReview();
      const b = await text(xg.getByTestId('ordering-blocked'));
      await sh(xg, 'V44-O-banner-deactivated');
      await ax(xg, 'V44-O', 'New order blocked (deactivated)');
      return { ok: r2.tp === 6 && r3.tp === 6 && r2.w.some((x: any) => x.status === 200) && r3.w.some((x: any) => x.status === 200) && /deactivated your provider record/.test(b) && (await signBtn(xg).isEnabled().catch(() => null)) === false,
        detail: { t2: r2.tp, t3: r3.tp, b, before: [r2.tapsBeforeRow, r3.tapsBeforeRow] } };
    });
    await step(ap, 'V44-O', 'BUG-0388a admin Reactivate = 6 taps (default filter + search finds the deactivated person, no Inactive tap): 200; X New order back to normal (no banner, Sign enabled); history lines in words', async () => {
      const r4 = await adminDo('reactivate', /^Reactivate$/, null);
      await sh(ap, 'V44-O-card-reactivated');
      const hist = await (async () => {
        const hb = ap.getByRole('button', { name: /^Ordering history/ }).first();
        if (!(await hb.isVisible().catch(() => false))) return '';
        await hb.click();
        const h = ap.getByRole('dialog').last();
        await h.waitFor({ timeout: 10_000 });
        await ap.waitForTimeout(1500);
        const t = await text(h);
        await sh(ap, 'V44-O-ordering-history');
        await ax(ap, 'V44-O', 'ordering history');
        await ap.keyboard.press('Escape');
        return t;
      })();
      await toReview();
      const banner = await xg.getByTestId('ordering-blocked').count();
      const en = await signBtn(xg).isEnabled().catch(() => null);
      return { ok: r4.tp === 6 && r4.w.some((x: any) => x.status === 200) && banner === 0 && en === true && !/[0-9a-f]{8}-[0-9a-f]{4}/.test(hist) && !/not_credentialed|orderingPrivileges/.test(hist),
        detail: { t4: r4.tp, banner, en, hist: hist.slice(0, 600) } };
    });
    rec('V44-O', `X read GET /ordering/status on screen opens only (${statusReads.length} reads)`, statusReads.length >= 4 && statusReads.length <= 30, { n: statusReads.length });
    const fin = (await j(`agenticmrs/credentialing/provider/${X.provider}`)).body?.ordering;
    rec('V44-O', 'X ends active + credentialed (restore)', fin?.state === 'active' && fin?.canOrder === true, fin);
    await a.ctx.close();
    await xp.ctx.close();
  });

  // ------------------------------------------------------------------------------------------------ C credentialer
  test('C persona-credentialer: credentialing yes, chart read, no writes, no admin settings', async ({ browser }) => {
    test.skip(!on('C'));
    const c = await ctxFor(browser, 'login-credentialer');
    const page = c.page;
    const writes: Array<string> = [];
    page.on('request', (r) => { if (!['GET', 'HEAD', 'OPTIONS'].includes(r.method()) && /\/ws\//.test(r.url()) && !/\/session(\?|$)|appointments\/search|conceptreferences/.test(r.url())) writes.push(`${r.method()} ${r.url().split('/ws/rest/v1/')[1]}`); });
    await go(page, '/settings');
    const settings = await text(page.locator('main'));
    await sh(page, 'V44-C-settings');
    await ax(page, 'V44-C', 'credentialer Settings');
    rec('V44-C', 'Settings: Credentialing row; no Order templates / users / roles / AI provider / locations admin rows',
      /Credentialing/.test(settings) && !/Order templates/.test(settings) && !/(Users|Roles|Manage users|AI provider|AI settings|Queues|Locations)/.test(settings), { settings: settings.slice(0, 500) });
    for (const [scr, wait] of [['summary', /Ivo|Allerg/], ['orders', /Acetaminophen/], ['medicines', /Acetaminophen/], ['vitals', /Vital/], ['notes', /note/i], ['allergies', /Amoxicillin|amoxicillin/]] as const) {
      await go(page, `/patient/${P.uuid}/${scr}`, wait);
      const t = await text(page.locator('main'));
      const btns = (await page.locator('main button, main a').allInnerTexts()).map((x) => x.replace(/\s+/g, ' ').trim());
      const writeBtn = btns.filter((b) => /^(New order|Place an order|Add order|Add medicine|Record vitals|Save vitals|Write note|Add allergy|Record|Record allergies|Add diagnoses|Start visit|Finish visit|Stop |Request stop|Renew |Acknowledge |Given|Give|Add record|Add to queue|Edit contact|Sign)/.test(b));
      await sh(page, `V44-C-chart-${scr}`);
      await ax(page, 'V44-C', `credentialer chart ${scr}`);
      rec('V44-C', `chart ${scr}: reads (${P.name} visible), no chart-write buttons`, t.length > 40 && !/Not available for your role|went wrong/.test(t) && writeBtn.length === 0, { writeBtn, head: t.slice(0, 160) });
    }
    await go(page, `/patient/${P.uuid}/orders/new`);
    const on1 = await text(page.locator('main'));
    rec('V44-C', 'direct /orders/new: no order entry (no Sign / Send for cosign)', (await page.getByRole('button', { name: /^(Sign|Send|Review)/ }).count()) === 0, { w: on1.slice(0, 200) });
    await go(page, '/settings/order-templates');
    rec('V44-C', '/settings/order-templates: "Only a system administrator…"', /Only a system administrator can manage order templates\./.test(await text(page.locator('main'))));
    await go(page, `/settings/credentialing/${X.provider}`, new RegExp(X.name));
    const det = await text(page.locator('main'));
    await sh(page, 'V44-C-staff-detail');
    await ax(page, 'V44-C', 'credentialer staff detail');
    rec('V44-C', 'credentialing staff detail opens with the Ordering card and its actions (Manage Credentials)', /Ordering/.test(det) && /(Mark not credentialed|Deactivate)/.test(det), { det: det.slice(0, 300) });
    await go(page, '/more');
    const more = await text(page.locator('main'));
    rec('V44-C', `More: no Signed under my supervision, no cosign inbox; no chart write sent during the lane (${writes.length})`, !/Signed under my supervision|Awaiting cosign/.test(more) && writes.length === 0, { writes, more: more.slice(0, 300) });
    await c.ctx.close();
  });

  // ------------------------------------------------------------------------------------------------ B BUG-0385
  test('B BUG-0385: upload after a revoked session uses the upload wording', async ({ browser }) => {
    test.skip(!on('B'));
    const FU = JSON.parse(fs.readFileSync(path.join(RUN_OUT, `v40-${process.env.V43_UTAG ?? `u${VP[0]}`}.json`), 'utf8'));
    const XU = FU.X as { provider: string; name: string };
    const uname = `test-v43-upload-${SFX.toLowerCase()}`;
    const roles: any = (await j('role?v=custom:(uuid,display)&limit=100')).body;
    const upw = crypto.randomBytes(12).toString('base64url') + 'Aa1';
    const mk = await j('user', { method: 'POST', body: JSON.stringify({ username: uname, password: upw, roles: [roles.results.find((x: any) => x.display === 'Organizational: System Administrator').uuid],
      person: { names: [{ givenName: 'Test', familyName: 'Upload-FortyThree' }], gender: 'F', birthdate: '1982-04-04' } }) });
    const u = { uuid: mk.body?.uuid, person: mk.body?.person?.uuid };
    rec('V44-B', `setup: generated user ${uname} (System Administrator) = ${mk.status}`, mk.status === 201);
    if (mk.status !== 201) return;
    try {
      const ctx: BrowserContext = await browser.newContext({ viewport: { width: VP[0], height: VP[1] }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, locale: 'en-US', colorScheme: THEME });
      await ctx.addInitScript((th) => { try { window.localStorage.setItem('agenticmrs.theme', th); } catch { /* off */ } }, THEME);
      await ctx.request.get(`${REST}/session`, { headers: { Authorization: basic(uname, upw) } });
      await ctx.request.post(`${REST}/session`, { data: { sessionLocation: LOCATION } });
      const page = await ctx.newPage();
      const resp: Array<{ m: string; url: string; status: number; body: string }> = [];
      page.on('response', async (r) => { if (/\/credentialing\/document/.test(r.url()) && r.request().method() === 'POST') resp.push({ m: 'POST', url: 'document', status: r.status(), body: (await r.text().catch(() => '')).slice(0, 120) }); });
      await page.goto(`${SPA}/settings/credentialing/${XU.provider}`);
      const up = page.getByRole('button', { name: /^Upload letter from / }).first();
      await up.waitFor({ timeout: 45_000 });
      await page.waitForTimeout(2000);
      const rv = await j(`agenticmrs/accounts/${u.uuid}/revoke-sessions`, { method: 'POST', body: '{}' });
      const fc = page.waitForEvent('filechooser', { timeout: 10_000 });
      await up.click();
      await (await fc).setFiles(path.join(RUN_OUT, 'cred-docs', 'letter.pdf'));
      const sheet = page.getByRole('dialog').filter({ hasText: /Sign in again/ });
      const shown = await sheet.waitFor({ timeout: 30_000 }).then(() => true).catch(() => false);
      await page.waitForTimeout(1500);
      const sTxt = await text(sheet);
      const toastT = (await page.locator('[role="alert"], [role="status"], [aria-live]').allInnerTexts().catch(() => [])).join(' | ').replace(/\s+/g, ' ');
      await sh(page, 'V44-B-revoked-upload');
      await ax(page, 'V44-B', 'revoked upload sheet');
      rec('V44-B', `revoke ${rv.status}; upload POST 401 at the gateway; sheet "Sign in again to upload" + "…the file wasn't uploaded. Sign in, then pick the file again." (no "tap Save")`,
        shown && resp.some((x) => x.status === 401) && /Sign in again to upload/.test(sTxt) && /wasn't uploaded/.test(sTxt) && /pick the file again/.test(sTxt) && !/Save again|tap Save|Sign in again to save/.test(sTxt),
        { sTxt: sTxt.slice(0, 400), resp });
      rec('V44-B', 'toast / inline words match the upload (no raw 401 / unauthenticated / JSON)', !/(unauthenticated|\b401\b|[{}]|Exception)/.test(toastT + sTxt), { toastT: toastT.slice(0, 300) });
      if (shown) {
        await sheet.getByLabel('Username').fill(uname);
        await sheet.getByLabel('Password', { exact: true }).fill(upw);
        await sheet.getByRole('button', { name: 'Sign in', exact: true }).click();
        const back = await page.getByText(/^Signed in\./).first().waitFor({ timeout: 30_000 }).then(() => page.getByText(/^Signed in\./).first().innerText()).catch(() => '');
        await sh(page, 'V44-B-after-signin');
        rec('V44-B', `after sign-in: "${back}" (want "Signed in. Pick the file again to upload it.")`, /^Signed in\. Pick the file again to upload it\./.test(back), { back });
        await page.waitForTimeout(2000);
        const fc2 = page.waitForEvent('filechooser', { timeout: 10_000 });
        await up.click();
        await (await fc2).setFiles(path.join(RUN_OUT, 'cred-docs', 'letter.pdf'));
        const saved = await page.getByText('Letter saved. Marked as received.').first().waitFor({ timeout: 20_000 }).then(() => true).catch(() => false);
        rec('V44-B', 'the upload then works ("Letter saved. Marked as received.")', saved);
      }
      await ctx.close();
    } finally {
      const ru = await j(`user/${u.uuid}?reason=VERIFY43%20cleanup`, { method: 'DELETE' });
      const vp = await j(`person/${u.person}?reason=VERIFY43%20cleanup`, { method: 'DELETE' });
      rec('V44-B', 'cleanup: generated user retired, person voided (never purged)', [204, 200].includes(ru.status) && [204, 200].includes(vp.status), { ru: ru.status, vp: vp.status });
    }
  });
});
