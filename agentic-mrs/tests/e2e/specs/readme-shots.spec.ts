/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * README screenshots from docs/readme-draft/shots.yaml (run by tests/e2e/tools/readme_shots.sh, which converts the YAML to
 * $RUN/shots.json and makes the fixtures with tools/readme_shots_data.py). One test per PNG; a shot whose fixture is missing or
 * whose action fails is recorded and skipped, never saved half-done. Synthetic data only (Synthea / "Test Scenario-*" / generated
 * staff). Secrets never reach a PNG: password inputs with a value, Nostr secret / public keys, 64-hex strings, JWT-like tokens and
 * "Temporary password" values are masked (solid grey box) before the screenshot; the Add staff sheet is captured before any save,
 * so no temporary password exists. Read-only contexts (every REST/FHIR write aborted) unless the shot says writes: true.
 *
 * Env: E2E_RUN (run folder, default readme-shots), READMESHOTS_OUT (default docs/readme-draft/screenshots),
 *      READMESHOTS_ONLY ("login/01-sign-in,chart/*,agenticmrs/light-01-today"), READMESHOTS_THEMES ("light" / "dark"),
 *      READMESHOTS_UNBLOCK=1 (capture shots marked blocked_until), READMESHOTS_NAMING=suffix (<id>-<theme>.png instead of
 *      shots.yaml's <theme>-<id>.png).
 * Output: $READMESHOTS_OUT/<module>/<file>.png; manifest rows -> $RUN/results/readme-shots.jsonl.
 */
import * as fs from 'fs';
import * as path from 'path';
import { BASE, LOCATION, REST, RUN_OUT, SPA, credentials, personaPassword, test, type BrowserContext, type Page } from '../fixtures';
import { append, go, newCtx } from './persona-lib';

// SEC[P3|PHI-AT-REST|SEC-0491]: writes screenshots into the repo (docs/); safe only on the Synthea dev stack
const ROOT = path.resolve(__dirname, '..', '..', '..');
const OUT = path.resolve(ROOT, process.env.READMESHOTS_OUT ?? 'docs/readme-draft/screenshots');
const SHOTS = JSON.parse(fs.readFileSync(path.join(RUN_OUT, 'shots.json'), 'utf8'));
const FXF = path.join(RUN_OUT, 'readme-fixture.json');
const FX: any = fs.existsSync(FXF) ? JSON.parse(fs.readFileSync(FXF, 'utf8')) : {};
const ONLY = (process.env.READMESHOTS_ONLY ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const THEMES = (process.env.READMESHOTS_THEMES ?? 'light,dark').split(',');
const SUFFIX = process.env.READMESHOTS_NAMING === 'suffix';

type Shot = { id: string; login: string; route: string; themes: Array<'light' | 'dark'>; setup?: string; action?: string; note?: string; writes?: boolean; blocked_until?: string };
type Ctx = { ctx: BrowserContext; page: Page; aborted: Array<string> };

const wanted = (mod: string, id: string) => !ONLY.length || ONLY.some((o) => o === `${mod}/${id}` || o === `${mod}/*` || o === mod);
const fileOf = (id: string, theme: string) => (/^(light|dark)-/.test(id) ? id : SUFFIX ? `${id}-${theme}` : `${theme}-${id}`);

// ------------------------------------------------------------------------------------------------ data
async function patientUuid(name: string): Promise<string | undefined> {
  const { user, pass } = credentials('login-super_admin');
  const r = await fetch(`${REST}/patient?q=${encodeURIComponent(name)}&v=custom:(uuid,display)&limit=10`, {
    headers: { Authorization: 'Basic ' + Buffer.from(`${user}:${pass}`).toString('base64'), Accept: 'application/json' },
  });
  const j: any = r.ok ? await r.json() : {};
  return (j.results ?? []).find((p: any) => String(p.display).endsWith(` - ${name}`))?.uuid;
}
/** A Synthea patient with a PENDING bill of today's seed-workflow day (the checkout shot). */
async function billPatient() {
  const { user, pass } = credentials('login-super_admin');
  const [given, family] = (process.env.READMESHOTS_BILL_PATIENT ?? 'Nick779 Hermiston71').split(' ');
  const r = await fetch(`${REST}/patient?q=${family}&v=custom:(uuid,display)&limit=20`, { headers: { Authorization: 'Basic ' + Buffer.from(`${user}:${pass}`).toString('base64'), Accept: 'application/json' } });
  const j: any = r.ok ? await r.json() : {};
  return (j.results ?? []).find((p: any) => String(p.display).includes(given))?.uuid as string | undefined;
}
async function resolve(route: string, mod = ''): Promise<{ url?: string; missing?: string }> {
  const keys = Array.from(route.matchAll(/\{(\w+)\}/g)).map((m) => m[1]);
  let url = route;
  for (const k of keys) {
    let val: string | undefined;
    const pname = SHOTS.patients?.[k];
    if (mod === 'billing' && k === 'DMHTN') val = await billPatient(); // DMHTN has no bill: the same screen on a seeded patient who has one
    else if (k === 'MAR') val = FX.mar?.P;
    else if (pname) val = FX.patients?.[k]?.uuid ?? (await patientUuid(pname));
    else if (k === 'providerUuid') val = FX.cred?.A?.provider;
    else if (k === 'pendingStopUuid') val = FX.pendingStop;
    else if (k === 'consultUuid') val = FX.consult;
    else if (k === 'nurseNpub') {
      val = FX.npub?.nurse;
      if (!val) return { url: '/messages' }; // persona logins have no npub attribute: open the inbox, the action taps the nurse's thread
    }
    if (!val) return { missing: k };
    url = url.replace(`{${k}}`, val);
  }
  return { url };
}

// ------------------------------------------------------------------------------------------------ contexts
async function bare(browser: any, vp: { width: number; height: number }, theme: 'light' | 'dark'): Promise<Ctx> {
  const ctx: BrowserContext = await browser.newContext({ viewport: vp, isMobile: true, hasTouch: true, deviceScaleFactor: 2, locale: 'en-US', colorScheme: theme, ignoreHTTPSErrors: true });
  await ctx.addInitScript((th) => {
    try {
      window.localStorage.setItem('agenticmrs.theme', th);
    } catch {
      /* storage off */
    }
  }, theme);
  return { ctx, page: await ctx.newPage(), aborted: [] };
}
/** A synthetic login that is not in personas.json (the blocked orderer): REST session with the dev persona password. */
async function asUser(browser: any, username: string, vp: { width: number; height: number }, theme: 'light' | 'dark'): Promise<Ctx> {
  const c = await bare(browser, vp, theme);
  const r = await c.ctx.request.get(`${REST}/session`, { headers: { Authorization: 'Basic ' + Buffer.from(`${username}:${personaPassword()}`).toString('base64') } });
  if (!r.ok() || !(await r.json()).authenticated) throw new Error(`session for ${username}`);
  await c.ctx.request.post(`${REST}/session`, { data: { sessionLocation: LOCATION } });
  return c;
}
/** The phone's own sign-in screen (supervisor sheet shot). */
async function uiSignIn(page: Page, key: string) {
  const { user, pass } = credentials(key);
  await page.goto(`${SPA}/login`);
  await page.getByLabel('Username').fill(user);
  await page.getByLabel('Password', { exact: true }).fill(pass);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  const sup = page.getByRole('heading', { name: 'Who is supervising you today?' });
  const t0 = Date.now();
  while (Date.now() - t0 < 30_000) {
    if (await sup.isVisible().catch(() => false)) return true;
    const loc = page.getByRole('button', { name: /^Outpatient Clinic/ }).first();
    if (await page.getByRole('heading', { name: 'Where are you working?' }).isVisible().catch(() => false) && (await loc.isVisible().catch(() => false))) await loc.click({ timeout: 3000 }).catch(() => undefined);
    await page.waitForTimeout(300);
  }
  return false;
}

// ------------------------------------------------------------------------------------------------ helpers for actions
const tapFirst = async (page: Page, ...ls: Array<ReturnType<Page['getByRole']>>) => {
  for (const l of ls) {
    if (await l.first().isVisible().catch(() => false)) {
      await l.first().click();
      return true;
    }
  }
  throw new Error('no control to tap');
};
const settle = (page: Page, ms = 1500) => page.waitForTimeout(ms);
async function scrollTo(page: Page, re: RegExp) {
  const el = page.getByText(re).first();
  await el.waitFor({ timeout: 20_000 });
  await el.evaluate((e) => e.scrollIntoView({ block: 'center' }));
  await settle(page, 600);
}

/** A section heading just under the sticky header (and patient strip). */
async function scrollTop(page: Page, re: RegExp, header = 100) {
  const el = page.getByRole('heading', { name: re }).first();
  await el.waitFor({ timeout: 20_000 });
  // instant (the app scrolls smoothly) and on whichever element really scrolls
  await el.evaluate((e, h) => {
    e.scrollIntoView({ block: 'start', behavior: 'instant' as ScrollBehavior });
    const gap = h - e.getBoundingClientRect().top;
    let p: HTMLElement | null = e.parentElement;
    while (p && !(p.scrollHeight > p.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(p).overflowY))) p = p.parentElement;
    if (gap > 0) (p ?? window).scrollBy({ top: -gap, behavior: 'instant' as ScrollBehavior });
  }, header);
  await settle(page, 600);
}

/** Per-shot actions after the route opened (key = module/id). Each one must leave the screen as the shot describes; none saves. */
const ACTIONS: Record<string, (page: Page) => Promise<void>> = {
  'login/03-account-menu': async (p) => {
    await tapFirst(p, p.getByRole('button', { name: 'Account menu' }), p.getByTestId('menu-button') as any);
    await p.getByRole('menuitem', { name: /Full system/ }).or(p.getByRole('link', { name: /Full system/ })).or(p.getByRole('button', { name: /Full system/ })).first().waitFor({ timeout: 10_000 });
  },
  'site/03-location': async (p) => {
    await p.getByRole('button', { name: /^Location/ }).first().click();
    await p.getByRole('searchbox', { name: 'Find a location' }).or(p.getByPlaceholder('Find a location')).or(p.getByLabel('Find a location')).first().waitFor({ timeout: 15_000 });
  },
  // rule 2 of shots.next.md: at 390 px the edge of a third queue chip shows; the queue rows are the picture, the chip row is scrolled away
  'queue/01-queue': async (p) => {
    if ((p.viewportSize()?.width ?? 0) >= 390) {
      await scrollTop(p, /^With staff/);
      // a scroll down shrinks "Call next" to a clipped circle (BUG-0533); a small scroll back up restores it
      await settle(p, 400);
      for (const top of [-6, 3, 3]) {
        await p.evaluate((t) => window.scrollBy({ top: t, behavior: 'instant' as ScrollBehavior }), top);
        await settle(p, 300);
      }
      await settle(p, 1200);
    }
  },
  'queue/02-add-to-queue': async (p) => {
    const box = p.getByRole('searchbox').first();
    await box.fill('Test Scenario');
    await p.getByText(/Test Scenario-/).first().waitFor({ timeout: 20_000 });
    await settle(p);
    await p.getByRole('button', { name: /(add|to) .*queue/i }).first().click();
    await p.getByRole('dialog').last().waitFor({ timeout: 15_000 });
  },
  'clinician/01-order-templates-pick': async (p) => {
    const g = p.getByRole('group', { name: 'Templates (tap to fill in)' });
    if (!(await g.isVisible().catch(() => false))) {
      await p.getByRole('radio', { name: 'Meds' }).click().catch(() => undefined);
      await p.getByRole('searchbox', { name: 'Search medicines' }).fill('Paracetamol 500');
      await p.getByRole('radio', { name: /^Paracetamol 500mg/ }).first().click();
    }
    await g.waitFor({ timeout: 20_000 });
    await g.evaluate((e) => e.scrollIntoView({ block: 'center' }));
  },
  'clinician/03-ordering-blocked': async (p) => {
    await p.getByText(/Ordering off|not credentialed|can't sign orders|cannot sign/i).first().waitFor({ timeout: 20_000 });
  },
  'clinician/05-stop-request-cosign': async (p) => {
    await p.getByRole('button', { name: 'Cosign stop', exact: true }).waitFor({ timeout: 20_000 });
  },
  'clinician/07-acknowledged-by': async (p) => scrollTo(p, /^Acknowledged by .*\(nurse\)/),
  'nursing/02-give-dose': async (p) => {
    await p.getByRole('button', { name: 'Given: Oxycodone 5mg' }).first().click();
    const sheet = p.getByRole('dialog').filter({ has: p.getByTestId('dose-sheet') });
    await sheet.waitFor();
    await settle(p, 1200);
    await sheet.getByTestId('mar-label-step').evaluate((el) => el.scrollIntoView({ block: 'end' }));
  },
  'nursing/03-mark-done': async (p) => {
    const row = p.locator('li').filter({ hasText: 'Dressing change left forearm' }).first();
    await row.waitFor({ timeout: 30_000 });
    const mark = row.getByRole('button', { name: /^Mark .+ done$/ });
    if (await mark.isVisible().catch(() => false)) {
      await mark.click(); // writes: true (the MAR fixture order; voided by readme_shots_data.py cleanup)
      await p.getByText(/^Marked done\./).first().waitFor({ timeout: 15_000 }).catch(() => undefined);
      await settle(p);
    }
    await p.reload();
    await settle(p, 6000);
    await p.locator('li').filter({ hasText: 'Dressing change left forearm' }).first().evaluate((el) => el.scrollIntoView({ block: 'center' }));
  },
  'nursing/04-request-stop': async (p) => {
    await p.getByRole('button', { name: /^Request stop for / }).first().click();
    await p.getByRole('dialog', { name: 'Request stop' }).waitFor({ timeout: 15_000 });
  },
  'nursing/05-orders-to-acknowledge': async (p) => scrollTop(p, /^Orders to acknowledge/),
  'nursing/06-send-for-cosign': async (p) => {
    await p.getByRole('radio', { name: 'Labs' }).click().catch(() => undefined);
    await p.getByRole('searchbox', { name: 'Search tests' }).fill('complete blood');
    await p.getByRole('radio', { name: 'Complete blood count panel', exact: true }).click();
    await p.getByRole('button', { name: /^Review/ }).last().click();
    await p.getByText('Review and send').first().waitFor({ timeout: 15_000 });
    await p.getByRole('button', { name: /^Send (for cosign|\d+ orders? for cosign)$/ }).first().evaluate((e) => e.scrollIntoView({ block: 'end' }));
  },
  'assistant/01-assistant': async (p) => {
    await p.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Assistant' }).click();
    await p.getByLabel('Ask the assistant').waitFor({ timeout: 15_000 });
  },
  'assistant/02-chart-assistant': async (p) => {
    await p.getByRole('navigation', { name: 'Patient navigation' }).getByRole('button', { name: /assistant/i }).click();
    await p.getByRole('textbox', { name: 'Ask the assistant' }).waitFor({ timeout: 15_000 });
  },
  'assistant/03-voice': async (p) => {
    await p.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Assistant' }).click();
    // the recording state, with a silent synthetic audio stream instead of a microphone; stopped by closing the page, so nothing is transcribed
    await p.evaluate(() => {
      const ac = new AudioContext();
      const out = ac.createMediaStreamDestination();
      navigator.mediaDevices.getUserMedia = async () => out.stream;
    });
    await p.getByRole('button', { name: 'Speak instead of typing' }).first().click({ timeout: 15_000 });
    await p.getByRole('button', { name: /^Stop recording/ }).first().waitFor({ timeout: 15_000 });
    await p.getByText(/^Recording 0:0[3-9] of/).first().waitFor({ timeout: 15_000 });
  },
  'messenger/02-thread': async (p) => {
    await p.getByText('Connecting to messages…').waitFor({ state: 'hidden', timeout: 30_000 }).catch(() => undefined);
    if (/\/messages\/?$/.test(new URL(p.url()).pathname)) {
      await p.getByRole('button', { name: /Test Nurse Login/ }).first().click({ timeout: 40_000 });
    }
    await p.getByText('Synthetic test: bed 4 vitals done').first().waitFor({ timeout: 30_000 });
  },
  // the Beds tab: the Patients tab also lists a patient left by an old test (not a Synthea name)
  'lab-pharmacy-ward/03-ward': async (p) => {
    const ward = SHOTS.patients.WARD as string;
    const beds = async () => {
      await p.getByRole('tab', { name: /^Beds/ }).or(p.getByRole('radio', { name: /^Beds/ })).or(p.getByRole('button', { name: /^Beds/ })).first().click();
      await p.getByText(ward).first().waitFor({ timeout: 15_000 });
      await settle(p, 1000);
    };
    if (await p.getByText(ward).first().isVisible().catch(() => false)) return beds();
    const rows = p.getByRole('button', { name: /Ward|ward/ });
    const n = await rows.count();
    for (let i = 0; i < n; i++) {
      await rows.nth(i).click();
      await settle(p, 2500);
      if (await p.getByText(ward).first().isVisible().catch(() => false)) return beds();
      await p.goBack();
      await settle(p, 1500);
    }
    throw new Error(`no ward lists ${ward}`);
  },
  'credentialing/02-staff-detail': async (p) => scrollTop(p, /^Licences/),
  'credentialing/03-ordering-state': async (p) => scrollTo(p, /^Ordering/),
  'credentialing/04-add-staff': async (p) => {
    await p.getByRole('button', { name: 'Add staff member' }).click();
    await p.getByRole('dialog').last().waitFor({ timeout: 15_000 });
  },
};

/** Fixture prerequisites per shot (readme_shots_data.py parts). */
const NEEDS: Record<string, string> = {
  'clinician/01-order-templates-pick': 'templates', 'clinician/02-order-templates-admin': 'templates', 'clinician/03-ordering-blocked': 'blocked',
  'clinician/04-awaiting-cosign': 'cosign', 'clinician/05-stop-request-cosign': 'stop', 'clinician/06-supervised-list': 'supervised',
  'clinician/07-acknowledged-by': 'ack', 'documentation/03-consult': 'consult', 'credentialing/01-home': 'cred', 'credentialing/02-staff-detail': 'cred',
  'credentialing/03-ordering-state': 'cred', 'nursing/01-medicines-due': 'mar', 'nursing/02-give-dose': 'mar', 'nursing/03-mark-done': 'mar',
};

// ------------------------------------------------------------------------------------------------ secrets out of the picture
const SECRET_RE = String.raw`\b(nsec1|npub1)[02-9ac-hj-np-z]{20,}|\b[0-9a-f]{64}\b|\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}|\bBearer\s+\S{12,}`;
async function markSecrets(page: Page) {
  return page.evaluate((src) => {
    const re = new RegExp(src);
    const hits: Array<string> = [];
    const mark = (el: Element, why: string) => {
      if (!(el as HTMLElement).hasAttribute('data-readme-mask')) {
        (el as HTMLElement).setAttribute('data-readme-mask', why);
        hits.push(why);
      }
    };
    document.querySelectorAll('input').forEach((i) => {
      const inp = i as HTMLInputElement;
      const lbl = `${inp.type} ${inp.name} ${inp.id} ${inp.getAttribute('aria-label') ?? ''} ${inp.labels?.[0]?.textContent ?? ''}`;
      if (inp.value && (inp.type === 'password' || /password|secret|token|nsec|private key/i.test(lbl))) mark(inp, 'input');
      else if (inp.value && re.test(inp.value)) mark(inp, 'input-value');
    });
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const t = n.textContent ?? '';
      if (re.test(t) && n.parentElement) mark(n.parentElement, 'text');
    }
    // a "Temporary password" label: mask the value next to it (TASK-0088 Add staff result; not reached when nothing is saved)
    document.querySelectorAll('dt, label, span, p, div').forEach((el) => {
      if (/^\s*temporary password\s*:?\s*$/i.test(el.textContent ?? '')) {
        const sib = el.nextElementSibling;
        if (sib) mark(sib, 'temp-password');
      }
    });
    return hits;
  }, SECRET_RE);
}

/** Never on a published picture. Test names, the queues of rule 2 (whole text of an element), real-looking secrets and addresses. */
const FORBIDDEN = /\bZ[zq][a-z]|Uitest|VERIFY|The best queue|TestingA|\bbest queue|\b(?!127\.0\.0\.1)\d{1,3}(\.\d{1,3}){3}\b|nsec1|npub1|temporary password|one-time password|[\w.+-]+@(?!example\.(org|com))[\w-]+\.\w+/i;
const QUEUE = /^Test(\s*[(·\d].*)?$/;
const NOT_READY = /Loading|Updating…|not up to date|Not confirmed|didn['’]t load|couldn['’]t|Try again|Connecting to|Saving…/i;
/** What the picture shows (any text whose box touches the screen, also half a word at the edge) and all text of the page. */
async function pageText(page: Page) {
  return page.evaluate(() => {
    const seen: string[] = [];
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      const t = (n.textContent ?? '').replace(/\s+/g, ' ').trim();
      const el = n.parentElement;
      if (!t || !el || /^(SCRIPT|STYLE|NOSCRIPT)$/.test(el.tagName) || !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true } as any)) continue;
      const r = document.createRange();
      r.selectNodeContents(n);
      if (Array.from(r.getClientRects()).some((b) => b.width > 1 && b.height > 1 && b.right > 0 && b.left < innerWidth && b.bottom > 0 && b.top < innerHeight)) seen.push(t);
    }
    document.querySelectorAll('input, textarea').forEach((i) => { const x = i as HTMLInputElement; if (x.value && x.type !== 'password') seen.push(`[field] ${x.value}`); });
    return { seen, all: document.body.innerText, toast: (document.querySelector('[data-testid="toast-place"]') as HTMLElement | null)?.innerText?.trim() ?? '' };
  });
}

async function save(page: Page, mod: string, file: string, free = false) {
  let tx = await pageText(page);
  for (let i = 0; i < 30 && (tx.toast || (!free && tx.seen.some((t) => NOT_READY.test(t)))); i++) {
    await page.waitForTimeout(500);
    tx = await pageText(page);
  }
  const tf = path.join(RUN_OUT, 'results', 'text', `${mod}-${file}.txt`);
  fs.mkdirSync(path.dirname(tf), { recursive: true });
  fs.writeFileSync(tf, `${tx.seen.join('\n')}\n\n===== whole page =====\n${tx.all}\n`);
  const bad = tx.seen.filter((t) => FORBIDDEN.test(t) || (QUEUE.test(t) && file !== 'light-06-send-for-cosign')); // there "Test" is the label of the ordered lab test
  if (bad.length) throw new Error(`forbidden text on the picture: ${JSON.stringify(bad)}`);
  if (tx.toast) throw new Error(`a message is still on the screen: ${tx.toast}`);
  const wait = free ? [] : tx.seen.filter((t) => NOT_READY.test(t));
  if (wait.length) throw new Error(`not ready: ${JSON.stringify(wait)}`);
  const masked = await markSecrets(page);
  const target = path.join(OUT, mod, `${file}.png`);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  await page.screenshot({ path: target, fullPage: false, animations: 'disabled', caret: 'hide', mask: [page.locator('[data-readme-mask]')], maskColor: '#8d8d8d' });
  return { target: path.relative(ROOT, target), masked };
}

// ------------------------------------------------------------------------------------------------ tests
// One worker, file order (playwright.config.ts): the message fixture runs first; a failed shot never stops the next one.
// Blur as on a phone: the default headless shell draws scrolled text sharp under the glass bars (BUG-0401), GPU drawing does not.
test.use({ channel: 'chromium', launchOptions: { args: ['--use-angle=swiftshader', '--enable-gpu-rasterization', '--ignore-gpu-blocklist'] } });

/** One-time write before the messenger shots: nurse -> doctor synthetic message (skipped when the doctor already has it). */
test.describe('README fixtures in the phone @readme-shots', () => {
  test.skip(!wanted('messenger', '02-thread') || process.env.READMESHOTS_SEND_MESSAGE !== '1', 'set READMESHOTS_SEND_MESSAGE=1 to send the synthetic message');
  test('nurse sends "Synthetic test: bed 4 vitals done" to the doctor', async ({ browser }) => {
    const n = await newCtx(browser, 'login-nurse', { width: 390, height: 844 }, 'light', false);
    try {
      await n.page.goto(`${SPA}/messages`);
      const fab = n.page.getByRole('button', { name: 'New message' }).first();
      await fab.waitFor({ timeout: 40_000 });
      await n.page.getByText('Connecting to messages…').waitFor({ state: 'hidden', timeout: 30_000 }).catch(() => undefined);
      await fab.click();
      const picker = n.page.getByRole('dialog').filter({ hasText: 'Choose a colleague' });
      await picker.getByLabel('Search colleagues').fill('DEV-PERSONA-LOGIN-DOCTOR');
      await picker.getByRole('button', { name: /Test Doctor Login/ }).first().click();
      const box = n.page.getByLabel('Message to Test Doctor Login');
      await box.waitFor({ timeout: 20_000 });
      await box.fill('Synthetic test: bed 4 vitals done');
      await n.page.waitForFunction(() => [...document.querySelectorAll('button[aria-label="Send"]')].some((x) => !(x as HTMLButtonElement).disabled), undefined, { timeout: 30_000 });
      await n.page.getByRole('button', { name: 'Send', exact: true }).click();
      await n.page.getByText('Synthetic test: bed 4 vitals done').first().waitFor({ timeout: 20_000 });
      append('readme-shots.jsonl', { shot: 'fixture/message', status: 'ok', note: 'Nostr relay event (cannot be voided; synthetic text only)' });
    } finally {
      await n.ctx.close();
    }
  });
});

test.describe('README screenshots @readme-shots', () => {
  test.setTimeout(180_000);
  for (const [mod, shots] of Object.entries(SHOTS.modules as Record<string, Array<Shot>>)) {
    for (const s of shots) {
      for (const theme of s.themes.filter((t) => THEMES.includes(t))) {
        if (!wanted(mod, s.id)) continue;
        const file = fileOf(s.id, theme);
        test(`${mod}/${file}`, async ({ browser }) => {
          const key = `${mod}/${s.id}`;
          const row: any = { shot: key, theme, file: `${mod}/${file}.png`, login: s.login, at: new Date().toISOString() };
          const done = (extra: object) => append('readme-shots.jsonl', { ...row, ...extra });
          if (s.blocked_until && !process.env.READMESHOTS_UNBLOCK) {
            done({ status: 'skipped', why: `blocked_until ${s.blocked_until}` });
            test.skip(true, `blocked until ${s.blocked_until}`);
          }
          const need = NEEDS[key];
          if (need && !FX[`ok_${need}`]) {
            done({ status: 'skipped', why: `fixture '${need}' missing (readme_shots_data.py setup)` });
            test.skip(true, `fixture ${need} missing`);
          }
          const r = await resolve(s.route, mod);
          if (!r.url) {
            done({ status: 'skipped', why: `route placeholder {${r.missing}} unresolved` });
            test.skip(true, `no ${r.missing}`);
          }
          const vp = { width: SHOTS.viewports[theme].width, height: SHOTS.viewports[theme].height };
          let c: Ctx | undefined;
          try {
            if (s.login === 'none') {
              c = await bare(browser, vp, theme);
              await c.page.goto(`${SPA}${r.url}`);
              await c.page.getByLabel('Username').waitFor({ timeout: 30_000 });
              await settle(c.page);
            } else if (key === 'login/02-supervisor-pick') {
              c = await bare(browser, vp, theme);
              if (!(await uiSignIn(c.page, s.login))) throw new Error('supervisor sheet did not appear (a supervisor is already saved for today?)');
              await settle(c.page);
            } else {
              if (key === 'clinician/03-ordering-blocked') c = await asUser(browser, FX.blocked.login, vp, theme);
              else c = await newCtx(browser, s.login, vp, theme, !s.writes);
              await go(c.page, r.url!);
              await ACTIONS[key]?.(c.page);
              await settle(c.page, 1200);
            }
            const out = await save(c.page, mod, file, /design-alerts/.test(key));
            done({ status: 'ok', url: c.page.url().replace(BASE, ''), ...out, aborted: c.aborted });
          } catch (e) {
            const dbg = path.join(RUN_OUT, 'results', 'failed', `${mod}-${file}.png`);
            fs.mkdirSync(path.dirname(dbg), { recursive: true });
            await c?.page.screenshot({ path: dbg }).catch(() => undefined);
            done({ status: 'failed', why: String(e).slice(0, 300), debug: path.relative(ROOT, dbg), url: c?.page.url().replace(BASE, '') });
            throw e;
          } finally {
            await c?.ctx.close();
          }
        });
      }
    }
  }
});

