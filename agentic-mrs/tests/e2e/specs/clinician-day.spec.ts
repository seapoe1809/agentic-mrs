/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * Clinician day (TASK-0017 review of TASK-0019/0020/0021): one physician's day on a phone, 390x844 light, as the
 * dev-only synthetic users "Test Clinician A" and "Test Clinician B" (`make seed-personas PERSONAS=clinicianA,clinicianB`
 * then `make seed-nostr`). Steps run in order in ONE signed-in browser context (A), plus a second context for B.
 * Every step asserts its outcome, counts taps (docs/journeys/tap-budgets.md rules) and screenshots to
 * tests/e2e/artifacts/clinician-day/. Results go to tests/e2e/artifacts/clinician-day.json for the report.
 *
 * Synthetic data only: the patient is the seed-workflow Synthea patient with a critical result. Everything the
 * journey writes is undone in afterAll (contact restored in-step, orders stopped, test notes voided). Nostr test
 * messages stay on the dev relay (it has no delete), they are synthetic text.
 *
 * Run: cd tests/e2e && npx playwright test specs/clinician-day.spec.ts --project=phone-390x844-light
 *      (spot checks: add --project=phone-360x800-light --project=phone-390x844-dark)
 */
import * as fs from 'fs';
import * as path from 'path';
import { App, ARTIFACTS, AxeBuilder, BASE, FHIR, REST, SPA, expect, personaPassword, test, type BrowserContext, type Page } from '../fixtures';
import { VISIT_NOTE_ENCOUNTER_TYPE, assertSynthetic, voidEncounter } from '../data';

const STARTED = new Date(Date.now() - 60_000);

const OUT = path.join(ARTIFACTS, 'clinician-day');
const JOURNEY_PROJECT = 'phone-390x844-light';
const GATEWAY = `${BASE}/agenticmrs-ai/v1`;
const KB_RANGES = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', '..', 'knowledgebase', 'labs', 'reference-ranges.json'), 'utf8')).ranges as Array<{
  test: string;
  ciel: number;
  units: string;
  normal: [number | null, number | null];
  critical: [number | null, number | null];
  status?: string;
}>;
const USER_A = 'test-clinician-a';
const USER_B = 'test-clinician-b';
const STAMP = new Date().toISOString().slice(11, 19);
const TAG = `[synthetic e2e clinician-day ${STAMP}]`;

interface StepRow {
  step: string;
  result: 'pass' | 'fail';
  taps: number;
  budget?: string;
  notes: Array<string>;
  shots: Array<string>;
}
const RUN = String(process.env.CLINICIAN_DAY_RUN ?? process.ppid);
const LOG = path.join(ARTIFACTS, 'clinician-day.jsonl');
/** Rows and axe results go to a jsonl (one run id per runner process) so they survive a worker restart after a failure. */
function log(kind: 'step' | 'a11y', data: unknown) {
  fs.mkdirSync(ARTIFACTS, { recursive: true });
  fs.appendFileSync(LOG, JSON.stringify({ run: RUN, kind, data }) + '\n');
}
function logged<T>(kind: 'step' | 'a11y'): Array<T> {
  if (!fs.existsSync(LOG)) {
    return [];
  }
  return fs
    .readFileSync(LOG, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .filter((r) => r.run === RUN && r.kind === kind)
    .map((r) => r.data as T);
}
const rows: Array<StepRow> = [];
const a11y: Array<{ screen: string; theme: string; viewport: string; violations: Array<{ id: string; impact: string | null; nodes: number; help: string; target: string }> }> = [];

/** Things to undo whatever happens. */
const undo = {
  orders: new Set<string>(),
  encounters: new Set<string>(),
  phone: null as null | { patient: string; value: string },
  engine: null as null | string,
};

const basic = (u: string, p: string) => 'Basic ' + Buffer.from(`${u}:${p}`).toString('base64');

async function newPhone(browser: import('@playwright/test').Browser, dark = false): Promise<{ ctx: BrowserContext; page: Page; app: App; sent: Array<string> }> {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 2,
    colorScheme: dark ? 'dark' : 'light',
    locale: 'en-US',
  });
  await ctx.addInitScript((th) => {
    try {
      window.localStorage.setItem('agenticmrs.theme', th);
    } catch {
      /* storage off */
    }
  }, dark ? 'dark' : 'light');
  const page = await ctx.newPage();
  const app = new App(page);
  // Nostr: count EVENT frames the phone publishes to the relay (a send). REQ/CLOSE are reads.
  const sent: Array<string> = [];
  page.on('websocket', (ws) => {
    ws.on('framesent', (f) => {
      const s = typeof f.payload === 'string' ? f.payload : f.payload.toString();
      if (s.startsWith('["EVENT"')) {
        sent.push(s);
      }
    });
  });
  return { ctx, page, app, sent };
}

async function shot(page: Page, name: string, row?: StepRow) {
  const file = path.join(OUT, `${name}.png`);
  fs.mkdirSync(OUT, { recursive: true });
  await page.screenshot({ path: file });
  const rel = path.relative(path.join(__dirname, '..', '..', '..'), file);
  row?.shots.push(rel);
  return rel;
}

async function axe(page: Page, screen: string, theme = 'light', viewport = '390x844') {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  const entry = {
    screen,
    theme,
    viewport,
    violations: r.violations.map((v) => ({ id: v.id, impact: v.impact ?? null, nodes: v.nodes.length, help: v.help, target: v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ') })),
  };
  a11y.push(entry);
  log('a11y', entry);
}

/** Wraps a step: counts taps from zero, records pass/fail with notes, never swallows the failure. */
async function step(app: App, name: string, budget: string | undefined, body: (row: StepRow) => Promise<void>) {
  const row: StepRow = { step: name, result: 'fail', taps: 0, budget, notes: [], shots: [] };
  rows.push(row);
  app.resetTaps();
  const e0 = test.info().errors.length;
  try {
    await body(row);
    row.result = test.info().errors.length > e0 ? 'fail' : 'pass';
  } catch (e) {
    row.notes.push(`FAILED: ${(e as Error).message.split('\n')[0]}`);
    await shot(app.page, `${name.replace(/\W+/g, '-')}-failure`, row).catch(() => undefined);
    throw e;
  } finally {
    row.taps = app.taps;
    if (row.result === 'pass' && test.info().errors.length > e0) {
      row.result = 'fail';
    }
    log('step', row);
  }
}

/** A list/section must show a write's result without a reload; if not, record it (soft), reload, and check again. */
async function freshOrReload(app: App, row: StepRow, check: () => Promise<void>, what: string) {
  const ok = await check().then(() => true, () => false);
  if (!ok) {
    row.notes.push(`${what}: not updated after the write (stale until reload)`);
    await shot(app.page, `${row.step.split(' ')[0]}-stale`, row);
    expect.soft(ok, `${what} updates without a reload`).toBeTruthy();
    await app.page.reload();
    await app.settle();
    await check();
  }
}

async function adminJson<T>(api: import('@playwright/test').APIRequestContext, url: string): Promise<T> {
  const r = await api.get(url);
  expect(r.ok(), `GET ${url} -> ${r.status()}`).toBeTruthy();
  return (await r.json()) as T;
}

async function signInUi(app: App, user: string, pass: string) {
  const { page } = app;
  await page.goto(`${SPA}/login`);
  await app.tap(page.getByLabel('Username'));
  await page.getByLabel('Username').fill(user);
  await page.getByLabel('Password', { exact: true }).fill(pass); // keyboard "Next" from username: not a tap
  await app.tap(page.getByRole('button', { name: 'Sign in' }));
  // TASK-0028: a saved default location skips this step (J1.4); otherwise the dropdown is open on arrival.
  const where = page.getByRole('heading', { level: 1, name: 'Where are you working?' });
  await expect(where.or(page.getByRole('heading', { level: 1, name: 'Today' }))).toBeVisible({ timeout: 30_000 });
  if (await where.isVisible()) {
    await app.tap(page.getByRole('button', { name: 'Outpatient Clinic', exact: true }));
  }
  await page.waitForURL(/\/today/);
  await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
}

async function askAssistant(app: App, text: string) {
  const { page } = app;
  const resp = page.waitForResponse((r) => r.url().includes('/agenticmrs-ai/v1/assist') && r.request().method() === 'POST', { timeout: 90_000 });
  await page.getByRole('textbox', { name: 'Ask the assistant' }).fill(text);
  await app.tap(page.getByRole('button', { name: 'Send', exact: true }));
  const r = await resp;
  await page.getByRole('status', { name: 'Thinking…' }).waitFor({ state: 'detached', timeout: 90_000 }).catch(() => undefined);
  return (await r.json()) as { reply: string; provider?: string; engine?: string; actions: Array<{ tool: string; confirm: string; args: Record<string, unknown>; summary?: string }> };
}

// Not serial: a soft failure in one step must not skip the rest of the day. After a failure Playwright starts a new
// worker; beforeAll signs A in again (ensureA) and each worker undoes what it wrote.

test.describe('clinician day @clinician-day', () => {
  let A: Awaited<ReturnType<typeof newPhone>>;
  let api: import('@playwright/test').APIRequestContext;
  let patient = { uuid: '', name: '', identifier: '' };
  let passwordAB = '';

  test.beforeAll(async ({ browser, playwright }, info) => {
    test.skip(info.project.name !== JOURNEY_PROJECT, `journey runs once, on ${JOURNEY_PROJECT}`);
    try {
      passwordAB = personaPassword();
    } catch {
      test.skip(true, 'clinician users not seeded: make seed-personas PERSONAS=clinicianA,clinicianB && make seed-nostr');
    }
    api = await playwright.request.newContext({ extraHTTPHeaders: { Authorization: basic('admin', 'Admin123'), Accept: 'application/json' } });
    const users = await adminJson<{ results: Array<{ username: string }> }>(api, `${REST}/user?q=test-clinician&v=custom:(username)`);
    test.skip(!users.results.some((u) => u.username === USER_B), 'clinician users not seeded');
    // The seed-workflow patient with a critical potassium (seed_workflow.py CRITICAL); fall back to any critical result.
    const bundle = await adminJson<{ entry?: Array<{ resource: { subject: { reference: string; display?: string } } }> }>(
      api,
      `${FHIR}/Observation?code=1133AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA&value-quantity=gt6.5&_count=5`,
    );
    const subj = bundle.entry?.[0]?.resource.subject;
    expect(subj, 'a seeded patient with a critical potassium (make seed-workflow)').toBeTruthy();
    const name = (subj!.display ?? '').replace(/\s*\(.*$/, '');
    patient = { uuid: subj!.reference.split('/')[1], name, identifier: /ID: (\w+)/.exec(subj!.display ?? '')?.[1] ?? '' };
    assertSynthetic(patient);
    A = await newPhone(browser);
    fs.mkdirSync(OUT, { recursive: true });
  });

  /** Steps 3-5 start on the patient's chart (where step 2 ended); after a worker restart, go there untapped. */
  async function onPatient() {
    if (!A.page.url().includes(patient.uuid)) {
      await A.app.goto(`/patient/${patient.uuid}/summary`);
    }
  }
  /** Steps after 1 need A signed in; after a worker restart the new context is blank. */
  async function ensureA() {
    if (!/\/agenticmrs\//.test(A.page.url())) {
      await signInUi(A.app, USER_A, passwordAB);
      A.app.resetTaps();
    }
  }
  test.beforeEach(async ({}, info) => {
    if (!/^1 /.test(info.title)) {
      await ensureA();
    }
  });

  test.afterAll(async () => {
    if (!api) {
      return;
    }
    // Tidy: stop every order the journey placed that is still active; void test notes; restore phone + engine.
    for (const uuid of undo.orders) {
      const o = await adminJson<{ uuid: string; dateStopped: string | null; action: string; concept: { uuid: string }; drug?: { uuid: string } | null; encounter: { uuid: string }; careSetting: { uuid: string }; orderer: { uuid: string }; patient: { uuid: string } }>(
        api,
        `${REST}/order/${uuid}?v=full`,
      ).catch(() => null);
      if (!o || o.dateStopped) {
        continue;
      }
      const type = o.drug ? 'drugorder' : 'testorder';
      const body: Record<string, unknown> = {
        type,
        action: 'DISCONTINUE',
        previousOrder: o.uuid,
        concept: o.concept.uuid,
        patient: o.patient.uuid,
        careSetting: o.careSetting.uuid,
        orderer: o.orderer.uuid,
        encounter: o.encounter.uuid,
        orderReasonNonCoded: 'e2e cleanup (synthetic)',
      };
      if (o.drug) {
        body.drug = o.drug.uuid;
      }
      const r = await api.post(`${REST}/order`, { data: body });
      log('step', { step: 'cleanup', result: r.ok() ? 'pass' : 'fail', taps: 0, notes: [`stop order ${uuid}: HTTP ${r.status()}`], shots: [] });
    }
    for (const enc of undo.encounters) {
      await voidEncounter(api, enc).catch(() => undefined);
    }
    // Sweep: order encounters of the (stopped) test orders that Test Clinician A created in this worker.
    if (patient.uuid) {
      const day = STARTED.toISOString().slice(0, 10);
      const r = await api.get(`${REST}/encounter?patient=${patient.uuid}&fromdate=${day}&v=custom:(uuid,encounterType:(display),auditInfo)`);
      if (r.ok()) {
        for (const e of ((await r.json()) as { results: Array<{ uuid: string; auditInfo: { creator?: { display?: string }; dateCreated: string } }> }).results) {
          if ((e.auditInfo.creator?.display ?? '').includes(USER_A) && new Date(e.auditInfo.dateCreated) >= STARTED) {
            await voidEncounter(api, e.uuid).catch(() => undefined);
          }
        }
      }
    }
    if (undo.phone) {
      const person = await adminJson<{ attributes: Array<{ uuid: string; attributeType: { display: string } }> }>(api, `${REST}/person/${undo.phone.patient}?v=custom:(attributes:(uuid,attributeType:(display)))`);
      const tel = person.attributes.find((a) => /telephone/i.test(a.attributeType.display));
      if (tel) {
        await api.post(`${REST}/person/${undo.phone.patient}/attribute/${tel.uuid}`, { data: { value: undo.phone.value } });
      }
    }
    if (undo.engine) {
      // Gateway PUT needs an OpenMRS session cookie (admin), not Basic.
      const s = await api.get(`${REST}/session`);
      expect(s.ok()).toBeTruthy();
      await api.put(`${GATEWAY}/settings`, { data: { engine: undo.engine } });
    }
    fs.mkdirSync(ARTIFACTS, { recursive: true });
    fs.writeFileSync(
      path.join(ARTIFACTS, 'clinician-day.json'),
      JSON.stringify({ at: new Date().toISOString(), run: RUN, patient: { name: patient.name, identifier: patient.identifier }, rows: logged('step'), a11y: logged('a11y') }, null, 2),
    );
    await A?.ctx.close();
    await api.dispose();
  });

  test('1 sign in as clinician A, pick location, Today', async () => {
    await step(A.app, '1 sign in + location + Today', 'J1.3 w/o biometric = 3', async (row) => {
      await signInUi(A.app, USER_A, passwordAB);
      await expect(A.page.getByRole('button', { name: /Account menu, Test Clinician A/ })).toBeVisible();
      await expect(A.page.getByText(/Outpatient Clinic · /)).toBeVisible();
      await shot(A.page, '01-today', row);
      // BUG-0006: waits are formatted ("2 h 5 min", "1 d 2 h"), never raw minutes >= 60.
      const mainText = await A.page.locator('main').innerText();
      const raw = (mainText.match(/\b(\d+) ?min/g) ?? []).filter((m) => Number(m.replace(/\D/g, '')) >= 60);
      const waits = mainText.match(/longest wait( \d+ (d|h|min))+/)?.[0];
      row.notes.push(`BUG-0006: ${waits ?? 'no "longest wait" line'}; raw >=60 min values: ${raw.length ? raw.join(', ') : 'none'}`);
      expect.soft(raw, 'BUG-0006: no raw minute counts >= 60').toEqual([]);
      expect(A.app.taps, 'J1.3 without biometric enrolment: username, Sign in, location').toBeLessThanOrEqual(3);
      expect(A.app.writes.filter((w) => !/appointments\/search/.test(w.url)), 'sign-in writes nothing but the session').toHaveLength(0);
    });
  });

  test('2 find patient with abnormal labs, summary, edit + restore phone', async () => {
    const { page, app } = A;
    await step(app, '2a find patient via Patients search', 'J2.2 = 2 (+1 tab)', async (row) => {
      await app.tap(app.mainNav().getByRole('link', { name: 'Patients' }));
      await app.tap(page.getByRole('searchbox', { name: 'Search name or ID' }));
      await page.getByRole('searchbox', { name: 'Search name or ID' }).fill(patient.name.split(' ')[0]);
      const hit = page.getByRole('button', { name: new RegExp(`^${patient.name}`) }).first();
      await expect(hit).toBeVisible({ timeout: 20_000 });
      await shot(page, '02a-search', row);
      await app.tap(hit);
      await page.waitForURL(new RegExp(`/patient/${patient.uuid}/summary`));
      row.notes.push('budget J2.2 counts search + result (2); the Patients tab from Today is +1');
      expect(app.taps).toBeLessThanOrEqual(3);
    });
    await step(app, '2b summary: critical result visible with 0 taps', 'J3.1 = 0', async (row) => {
      const crit = page.getByRole('alert').filter({ hasText: /critical result/i });
      await expect(crit).toBeVisible();
      await expect(crit).toContainText('Serum potassium');
      const box = await crit.boundingBox();
      expect(box && box.y + box.height <= 844, 'critical result above the fold at 390x844').toBeTruthy();
      await shot(page, '02b-summary', row);
      expect(app.taps).toBe(0);
      // TASK-0022 layout: bottom bar Summary · Vitals · Results · [Assistant] · Orders · Notes; Bill only in the menu.
      const bar = await app.patientNav().locator('a, button').evaluateAll((els) => els.map((e) => (e.getAttribute('aria-label') ?? e.textContent ?? '').trim()));
      row.notes.push(`bottom bar: ${bar.join(' · ')}`);
      expect(bar).toEqual(['Summary', 'Vitals', 'Results', 'Ask the assistant', 'Orders', 'Notes']);
    });
    await step(app, '2c edit phone then restore', undefined, async (row) => {
      const before = await adminJson<{ attributes: Array<{ value: string; attributeType: { display: string } }> }>(api, `${REST}/person/${patient.uuid}?v=custom:(attributes:(value,attributeType:(display)))`);
      const original = before.attributes.find((a) => /telephone/i.test(a.attributeType.display))?.value ?? '';
      expect(original, 'seeded synthetic phone').toMatch(/^555-01\d\d$/);
      undo.phone = { patient: patient.uuid, value: original };
      const newNo = original === '555-0199' ? '555-0198' : '555-0199';
      const edit = async (value: string, label: string) => {
        const w0 = app.writes.length;
        await app.tap(page.getByRole('button', { name: 'Edit contact details' }));
        const dlg = page.getByRole('dialog', { name: 'Edit contact details' });
        await expect(dlg).toBeVisible();
        if (label === 'edit') {
          await axe(page, 'contact edit (sheet)');
          await shot(page, '02c-contact-edit', row);
        }
        await dlg.getByLabel('Phone').fill(value);
        await app.tap(dlg.getByRole('button', { name: 'Save' }));
        await expect(dlg).toBeHidden({ timeout: 15_000 });
        const shown = page.getByRole('region', { name: 'Contact details' }).getByRole('link', { name: value });
        const fresh = await shown.waitFor({ timeout: 8_000 }).then(() => true, () => false);
        if (!fresh) {
          row.notes.push(`${label}: summary still shows the old phone after Save (stale until reload)`);
          await shot(page, `02c-contact-stale-${label}`, row);
          expect.soft(fresh, `${label}: Contact details shows ${value} after Save without a reload`).toBeTruthy();
          await page.reload();
          await app.settle();
          await expect(shown).toBeVisible();
        }
        const writes = app.writes.slice(w0);
        row.notes.push(`${label}: ${writes.map((w) => `${w.method} ${w.url.replace(/\/[0-9a-f-]{36}/g, '/{uuid}')}`).join(', ')}`);
        expect(writes.length, `${label}: one write`).toBe(1);
        const after = await adminJson<{ attributes: Array<{ value: string; attributeType: { display: string } }> }>(api, `${REST}/person/${patient.uuid}?v=custom:(attributes:(value,attributeType:(display)))`);
        expect(after.attributes.find((a) => /telephone/i.test(a.attributeType.display))?.value).toBe(value);
      };
      await edit(newNo, 'edit');
      await edit(original, 'restore');
      undo.phone = null;
    });
  });

  test('3 results: flagged first, trend, Flagged only, KB ranges', async () => {
    const { page, app } = A;
    await onPatient();
    await step(app, '3 results review', undefined, async (row) => {
      // TASK-0022: Results is in the patient bottom bar (no longer in the menu).
      await app.tap(app.patientNav().getByRole('link', { name: 'Results', exact: true }));
      await page.waitForURL(/\/results$/);
      await expect(page.getByRole('heading', { level: 1, name: 'Lab results' })).toBeVisible();
      // TASK-0030 (rewritten by ui-tester 2026-12-06): Results is "Critical" (never collapsed, each critical test listed
      // once) + collapsible groups from the "Result groups" concept set (Chemistry, Hematology, ... Other). The old single
      // "Lab tests" list is gone: open every group, then read Critical + groups in screen order.
      const main = page.getByRole('main');
      const openAll = async () => {
        const closed = main.locator('section[data-testid^="results-group-"] button[aria-expanded="false"]');
        while ((await closed.count()) > 0) {
          await closed.first().click();
        }
      };
      // wait for the result data (skeleton gone, groups rendered) before opening them: reading too early gave 0 rows
      await expect(main.locator('section[data-testid^="results-group-"]').first()).toBeVisible({ timeout: 20_000 });
      await app.settle();
      await openAll();
      const critList = main.getByRole('list', { name: /^Critical( results)?$/ });
      const groupLists = main.locator('section[data-testid^="results-group-"] ul, section[data-testid^="results-group-"] ol').filter({ has: page.locator(':scope > li') });
      // TASK-0040: the Critical group also carries an "Acknowledge …" button per row; it is not a result row
      const rowButtons = main.locator(['ul[aria-label="Critical"] > li > button', 'ul[aria-label="Critical results"] > li > button', 'section[data-testid^="results-group-"] [role="list"] > li > button', 'section[data-testid^="results-group-"] ul > li > button'].map((x) => `${x}:not([aria-label^="Acknowledge"])`).join(', '));
      const readLabels = () => rowButtons.evaluateAll((bs) => bs.map((b) => `${b.getAttribute('aria-label') ?? ''} || ${b.textContent ?? ''}`));
      await expect.poll(async () => (await readLabels()).length, { message: 'result rows under Critical + groups', timeout: 15_000 }).toBeGreaterThan(0);
      const labels = await readLabels();
      const groupNames = await main.locator('section[data-testid^="results-group-"]').evaluateAll((xs) => xs.map((x) => x.getAttribute('aria-label') ?? ''));
      row.notes.push(`critical ${await critList.locator(':scope > li').count().catch(() => 0)}; groups ${groupNames.join(' | ')}; group lists ${await groupLists.count()}`);
      // The visible "Earlier result critical" badge must also be in the accessible name (the aria-label replaces the content).
      const earlierHidden = labels.filter((l) => /Earlier result critical/i.test(l.split(' || ')[1]) && !/Earlier result critical|critical/i.test(l.split(' || ')[0])).map((l) => l.split(',')[0]);
      if (earlierHidden.length) {
        row.notes.push(`a11y: "Earlier result critical" is visible but not in the accessible name of: ${earlierHidden.join(', ')}`);
      }
      expect.soft(earlierHidden, 'earlier-critical badge is announced (in the row accessible name)').toEqual([]);
      // Critical first (its own list on top), then inside every group flagged before unflagged.
      const isFlagged = (s: string) => /\b(High|Low|Critical high|Critical low|Abnormal)\b/.test(s.split(', show history')[0].split(', last ')[0]) || /Earlier result critical/i.test(s);
      for (const name of groupNames) {
        const g = main.locator(`section[data-testid^="results-group-"][aria-label="${name}"] li > button`);
        const gl = await g.evaluateAll((bs) => bs.map((b) => `${b.getAttribute('aria-label') ?? ''} || ${b.textContent ?? ''}`));
        const firstUnflagged = gl.findIndex((x) => !isFlagged(x));
        const lastFlagged = gl.map(isFlagged).lastIndexOf(true);
        expect.soft(lastFlagged < firstUnflagged || firstUnflagged === -1, `${name}: flagged tests first: ${gl.map((l) => l.split(',')[0] + (isFlagged(l) ? '*' : '')).join(' | ')}`).toBeTruthy();
      }
      if (await critList.count()) {
        const critBox = await critList.boundingBox();
        const firstGroup = await main.locator('section[data-testid^="results-group-"]').first().boundingBox();
        expect.soft(!firstGroup || !critBox || critBox.y < firstGroup.y, 'Critical list above the groups').toBeTruthy();
      }
      row.notes.push(`order: ${labels.map((l) => l.split(',')[0] + (isFlagged(l) ? '*' : '')).slice(0, 4).join(' | ')} …`);
      await shot(page, '03a-results', row);
      await axe(page, 'results');
      // Trend: potassium history includes the critical 7.3 (K is under Critical or Chemistry).
      const k = rowButtons.filter({ hasText: /Serum potassium/ }).first();
      await expect(k).toHaveAccessibleName(/^Serum potassium,.*last \d+: /);
      await app.tap(k);
      const hist = page.getByRole('list', { name: 'History of Serum potassium' });
      await expect(hist).toBeVisible();
      await expect(hist.getByText(/Critical high/).first()).toBeVisible(); // seeded days accumulate: several critical K results
      await shot(page, '03b-potassium-trend', row);
      // KB range check: every test whose concept is in the KB shows exactly the KB normal + critical range and units.
      const raw = (await main.textContent()) ?? '';
      if (/&lt;|&gt;|&amp;/.test(raw)) {
        row.notes.push('ranges render HTML entities literally on screen: "Critical &lt; 2.5 or &gt; 6.5" (double-escaped i18n interpolation)');
      }
      expect.soft(raw, 'no literal HTML entities in the range text').not.toMatch(/&lt;|&gt;|&amp;/);
      const decode = (x: string) => x.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
      for (const kb of KB_RANGES.filter((r) => r.ciel && r.ciel !== 790 && r.status !== 'draft')) {
        const btn = rowButtons.filter({ hasText: new RegExp(`Normal ${kb.normal[0]}–${kb.normal[1]}`) });
        const n = await btn.count();
        if (!n) {
          row.notes.push(`KB ${kb.test}: no row with "Normal ${kb.normal[0]}–${kb.normal[1]}"`);
          expect.soft(n, `KB normal range for ${kb.test} shown`).toBeGreaterThan(0);
          continue;
        }
        const text = decode((await btn.first().textContent()) ?? '');
        const crit = kb.critical[0] != null && kb.critical[1] != null ? `Critical < ${kb.critical[0]} or > ${kb.critical[1]}` : kb.critical[1] != null ? `Critical > ${kb.critical[1]}` : `Critical < ${kb.critical[0]}`;
        expect.soft(text, `${kb.test}: critical range from KB`).toContain(crit);
        // TASK-0038 #12: display units ("10^3/uL" is shown as "×10³/µL"); compare in display form too
        const disp = (u: string) => u.replace(/10\^3\//, '×10³/').replace(/10\^6\//, '×10⁶/').replace(/uL\b/, 'µL').replace(/umol/, 'µmol').toLowerCase();
        const unitOk = text.toLowerCase().includes(kb.units.toLowerCase()) || text.toLowerCase().includes(disp(kb.units));
        if (!unitOk) {
          row.notes.push(`UNIT MISMATCH ${kb.test}: KB "${kb.units}" vs screen "${text.replace(/\s+/g, ' ').slice(-40)}"`);
        }
        expect.soft(unitOk, `${kb.test}: units shown match KB ${kb.units}`).toBeTruthy();
      }
      // Flagged only: the count on the chip = rows under Critical + groups once every group is open.
      const flaggedBtn = page.getByRole('group', { name: 'Show' }).getByRole('button', { name: /Flagged only/ });
      const flaggedCount = Number(/(\d+)/.exec((await flaggedBtn.textContent()) ?? '')?.[1] ?? '0');
      await app.tap(flaggedBtn);
      await expect(flaggedBtn).toHaveAttribute('aria-pressed', 'true');
      await openAll();
      const shown = await rowButtons.count();
      expect(shown).toBe(flaggedCount);
      const summaryCritical = 'Serum potassium';
      const kFlagged = await rowButtons.filter({ hasText: /Serum potassium/ }).count();
      if (!kFlagged) {
        row.notes.push(`"Flagged only" (${flaggedCount}) hides ${summaryCritical}: its critical 7.3 is not the newest value, while the summary still alerts "1 critical result: Serum potassium 7.3"`);
      } else {
        const earlier = await main.getByRole('listitem').filter({ hasText: 'Serum potassium' }).getByText(/Earlier result critical/i).count();
        row.notes.push(`BUG-0005 (Results part): Flagged only (${flaggedCount}) lists Serum potassium${earlier ? ' with "Earlier result critical"' : ''}`);
      }
      expect.soft(kFlagged, 'BUG-0005: Flagged only lists the potassium the summary alerts on').toBeGreaterThan(0);
      await shot(page, '03c-flagged-only', row);
    });
  });

  test('4 clinician note with clinical reasoning', async () => {
    const { page, app } = A;
    await onPatient();
    await step(app, '4 clinician note', undefined, async (row) => {
      const visit = await adminJson<{ results: Array<{ uuid: string }> }>(api, `${REST}/visit?patient=${patient.uuid}&includeInactive=false&v=custom:(uuid)`);
      if (!visit.results.length) {
        row.notes.push('no active visit: started from summary');
        await app.goto(`/patient/${patient.uuid}/summary`);
        await app.tap(page.getByRole('button', { name: /Start visit/ }).first());
        await app.tap(page.getByRole('dialog').getByRole('button', { name: /Start visit/ }));
      } else {
        row.notes.push('visit already active (seed-workflow)');
      }
      await app.tap(app.patientNav().getByRole('link', { name: 'Notes' }));
      await page.waitForURL(/\/notes$/);
      await app.tap(page.getByRole('button', { name: 'Write note', exact: true }));
      await page.waitForURL(/\/notes\/new$/);
      await expect(page.getByRole('heading', { level: 1, name: 'New clinician note' })).toBeVisible();
      await expect(page.getByRole('radio', { name: 'Clinician note' })).toBeChecked();
      const w0 = app.writes.length;
      await page.getByLabel('Subjective', { exact: true }).fill(`Feels tired, mild cramps. ${TAG}`);
      await page.getByLabel('Assessment', { exact: true }).fill('Hyperkalaemia on yesterday\'s panel, repeat normal (synthetic).');
      await page.getByLabel('Clinical reasoning', { exact: true }).fill('Isolated K 7.3 with normal repeat 30 min later suggests haemolysed sample; no ECG changes reported (synthetic).');
      await page.getByLabel('Plan', { exact: true }).fill('Repeat potassium, review in clinic (synthetic).');
      await axe(page, 'notes compose (clinician note)');
      await shot(page, '04a-note-compose', row);
      expect(app.writes.length - w0, 'nothing written while typing').toBe(0);
      await app.tap(page.getByRole('button', { name: 'Save note' }));
      await expect(page.getByText('Note saved.')).toBeVisible();
      await page.waitForURL(/\/notes$/);
      const posts = app.writes.slice(w0);
      expect(posts.map((w) => `${w.method} ${w.url}`), 'exactly one POST /encounter').toEqual([`POST /ws/rest/v1/encounter`]);
      const card = page.getByRole('list', { name: 'Recent notes' }).getByRole('listitem').filter({ hasText: 'Hyperkalaemia on yesterday' }).first();
      const fresh = await card.waitFor({ timeout: 8_000 }).then(() => true, () => false);
      if (!fresh) {
        row.notes.push('notes list still empty/stale after "Note saved." (new note appears only after a reload)');
        await shot(page, '04b-note-list-stale', row);
        expect.soft(fresh, 'new note listed after Save without a reload').toBeTruthy();
        await page.reload();
        await app.settle();
      }
      await expect(card).toBeVisible();
      await expect(card.getByText(/Clinician note/).first()).toBeVisible();
      await shot(page, '04b-note-list', row);
      const enc = await adminJson<{ results: Array<{ uuid: string; obs: Array<{ display: string; concept: { display: string } }>; encounterProviders: Array<{ display: string }> }> }>(
        api,
        `${REST}/encounter?patient=${patient.uuid}&encounterType=${VISIT_NOTE_ENCOUNTER_TYPE}&order=desc&limit=1&v=custom:(uuid,obs:(display,concept:(display)),encounterProviders:(display))`,
      );
      const e = enc.results[0];
      expect(e, 'visit note encounter via REST').toBeTruthy();
      undo.encounters.add(e.uuid);
      const all = e.obs.map((o) => o.display).join('\n');
      expect(all).toContain(TAG);
      expect(all).toMatch(/haemolysed sample/);
      row.notes.push(`REST encounter ${e.uuid.slice(0, 8)}…: ${e.obs.length} obs (${e.obs.map((o) => o.concept.display).join('; ')}); provider ${e.encounterProviders.map((p) => p.display).join(', ') || '(none)'}`);
      expect(e.encounterProviders.map((p) => p.display).join(' '), 'saved under the clinician').toMatch(/Test Clinician A/);
    });
  });

  test('5 orders: lab + drug, Sign order, one POST each, Stop one', async () => {
    const { page, app } = A;
    await onPatient();
    const orderPosts = () => app.writes.filter((w) => /\/ws\/rest\/v1\/(encounter|order)(\?|$)/.test(w.url));
    await step(app, '5a lab order (CBC)', undefined, async (row) => {
      // TASK-0022: Orders is in the patient bottom bar (no longer in the menu).
      await app.tap(app.patientNav().getByRole('link', { name: 'Orders', exact: true }));
      await page.waitForURL(/\/orders$/);
      await app.tap(page.getByRole('button', { name: 'New order' }));
      await page.waitForURL(/\/orders\/new$/);
      await expect(page.getByRole('radio', { name: 'Labs' })).toBeChecked();
      await app.tap(page.getByRole('searchbox', { name: 'Search tests' }));
      await page.getByRole('searchbox', { name: 'Search tests' }).fill('complete blood');
      await app.tap(page.getByRole('radio', { name: 'Complete blood count panel', exact: true }));
      await axe(page, 'order new (lab)');
      await shot(page, '05a-order-lab', row);
      const p0 = orderPosts().length;
      await app.tap(page.getByRole('button', { name: 'Review order' }));
      await expect(page.getByRole('heading', { level: 1, name: 'Review and sign' })).toBeVisible();
      await axe(page, 'order review (lab)');
      await shot(page, '05b-order-lab-review', row);
      expect(orderPosts().length - p0, 'review writes nothing').toBe(0);
      await app.tap(page.getByRole('button', { name: 'Sign order' }));
      await expect(page.getByText('Order signed.')).toBeVisible();
      expect(orderPosts().length - p0, 'exactly one POST for Sign order').toBe(1);
      row.notes.push(`sign: ${orderPosts().slice(p0).map((w) => `${w.method} ${w.url}`).join(', ')}`);
      const o = await adminJson<{ results: Array<{ uuid: string; display: string; orderNumber: string; orderer: { display: string } }> }>(api, `${REST}/order?patient=${patient.uuid}&status=ACTIVE&v=custom:(uuid,display,orderNumber,orderer:(display))`);
      const cbc = o.results.find((x) => /complete blood count/i.test(x.display) && !undo.orders.has(x.uuid));
      expect(cbc, 'CBC active via REST').toBeTruthy();
      undo.orders.add(cbc!.uuid);
      row.notes.push(`REST: ${cbc!.orderNumber} ${cbc!.display} by ${cbc!.orderer.display}`);
      await page.waitForURL(/\/orders$/);
      await freshOrReload(app, row, () => expect(page.getByRole('button', { name: /^Stop Complete blood count/ })).toBeVisible({ timeout: 8_000 }), 'Active orders list after Sign order');
    });
    await step(app, '5b drug order', undefined, async (row) => {
      await page.waitForURL(/\/orders$/);
      await app.tap(page.getByRole('button', { name: 'New order' }));
      await app.tap(page.getByRole('radio', { name: 'Meds' }));
      const search = page.getByRole('searchbox', { name: 'Search medicines' });
      await expect(search).toHaveValue('');
      await app.tap(search);
      await search.fill('Amoxicillin 500');
      await app.tap(page.getByRole('radio', { name: /^Amoxicillin 500mg\b/ }).first());
      await page.getByLabel('Dose', { exact: true }).fill('500');
      const pick = async (label: string, re: RegExp) => {
        const sel = page.getByLabel(label, { exact: true });
        const opts = await sel.locator('option').evaluateAll((os) => os.map((o) => ({ v: (o as HTMLOptionElement).value, t: o.textContent ?? '' })));
        const hit = opts.find((o) => re.test(o.t));
        expect(hit, `${label} option ${re} in [${opts.map((o) => o.t).join(', ')}]`).toBeTruthy();
        app.taps += 2; // open + choose
        await sel.selectOption(hit!.v);
      };
      const units = page.getByLabel('Unit', { exact: true });
      // Dose unit (first "Unit"), route, frequency, duration unit (second), dispense unit (third).
      const unitSel = async (i: number, re: RegExp) => {
        const sel = units.nth(i);
        const opts = await sel.locator('option').evaluateAll((os) => os.map((o) => ({ v: (o as HTMLOptionElement).value, t: o.textContent ?? '' })));
        const hit = opts.find((o) => re.test(o.t));
        expect(hit, `Unit[${i}] ${re} in [${opts.map((o) => o.t).join(', ')}]`).toBeTruthy();
        app.taps += 2;
        await sel.selectOption(hit!.v);
      };
      await unitSel(0, /^(Milligram|mg)/i);
      await pick('Route', /^Oral/i);
      await pick('How often', /(Thrice daily|Three times|TID)/i);
      await page.getByLabel('For', { exact: true }).fill('5');
      await unitSel(1, /^Days?$/i);
      await page.getByLabel('Quantity to dispense', { exact: true }).fill('15');
      await unitSel(2, /^(Tablet|Capsule)/i);
      await axe(page, 'order new (drug)');
      await shot(page, '05c-order-drug', row);
      const p0 = orderPosts().length;
      await app.tap(page.getByRole('button', { name: 'Review order' }));
      await expect(page.getByRole('heading', { level: 1, name: 'Review and sign' })).toBeVisible();
      await axe(page, 'order review (drug)');
      await shot(page, '05d-order-drug-review', row);
      expect(orderPosts().length - p0).toBe(0);
      await app.tap(page.getByRole('button', { name: 'Sign order' }));
      await expect(page.getByText('Order signed.')).toBeVisible();
      expect(orderPosts().length - p0, 'exactly one POST for Sign order').toBe(1);
      // Poll: dateActivated is stored to the second (rounded), so status=ACTIVE can miss an order signed in the same second.
      let amox: { uuid: string; display: string; orderNumber: string } | undefined;
      await expect
        .poll(async () => {
          const o = await adminJson<{ results: Array<{ uuid: string; display: string; orderNumber: string }> }>(api, `${REST}/order?patient=${patient.uuid}&status=ACTIVE&v=custom:(uuid,display,orderNumber)`);
          amox = o.results.find((x) => /amoxicillin/i.test(x.display) && !undo.orders.has(x.uuid));
          return Boolean(amox);
        }, { timeout: 10_000 })
        .toBe(true);
      expect(amox, 'drug order active via REST').toBeTruthy();
      undo.orders.add(amox!.uuid);
      row.notes.push(`REST: ${amox!.orderNumber} ${amox!.display}`);
    });
    await step(app, '5c stop the drug order', undefined, async (row) => {
      await page.waitForURL(/\/orders$/);
      // TASK-0038 #8: a medicine's Stop is in its ⋮ sheet
      const more = page.getByRole('button', { name: /^Actions for Amoxicillin/ });
      await freshOrReload(app, row, () => expect(more).toBeVisible({ timeout: 8_000 }), 'Active orders list after Sign order (drug)');
      await shot(page, '05e-orders-active', row);
      const p0 = orderPosts().length;
      await app.tap(more);
      await app.tap(page.getByRole('dialog').getByRole('button', { name: /^Stop Amoxicillin/ }));
      const dlg = page.getByRole('dialog').filter({ hasText: 'Stop this order?' });
      await expect(dlg).toBeVisible();
      await dlg.getByLabel('Reason (optional)').fill('e2e: synthetic test order');
      expect(orderPosts().length - p0).toBe(0);
      await app.tap(dlg.getByRole('button', { name: 'Stop order' }));
      await expect(page.getByText('Order stopped.')).toBeVisible();
      expect(orderPosts().length - p0, 'one POST to stop').toBe(1);
      await freshOrReload(app, row, () => expect(page.getByRole('button', { name: /^Actions for Amoxicillin/ })).toHaveCount(0, { timeout: 8_000 }), 'Active orders list after Stop');
      const active = await adminJson<{ results: Array<{ display: string }> }>(api, `${REST}/order?patient=${patient.uuid}&status=ACTIVE&v=custom:(display)`);
      expect(active.results.some((x) => /amoxicillin/i.test(x.display)), 'drug order no longer active').toBeFalsy();
    });
  });

  test('6 assistant: reads, drafts, nothing written or sent before the tap', async () => {
    const { page, app, sent } = A;
    const orderPosts = () => app.writes.filter((w) => /\/ws\/rest\/v1\/(encounter|order)(\?|$)/.test(w.url));
    await app.goto(`/patient/${patient.uuid}/summary`);
    await step(app, '6a "show abnormal labs" (review_labs)', undefined, async (row) => {
      await app.openAssistant('patient');
      const w0 = app.writes.length;
      const res = await askAssistant(app, 'show abnormal labs');
      row.notes.push(`engine ${res.engine}/${res.provider}; actions ${res.actions.map((a) => `${a.tool}:${a.confirm}`).join(', ')}`);
      // chart prompt v5: "abnormal/flagged results" = open_screen {results, flagged} (same place as review_labs); either is fine
      const read = res.actions.find((a) => a.tool === 'review_labs' || (a.tool === 'open_screen' && (a.args as { screen?: string })?.screen === 'results'));
      expect(read, `a read that opens Results: ${JSON.stringify(res.actions)}`).toBeTruthy();
      expect(['auto', 'tap', undefined]).toContain(read!.confirm);
      expect(app.writes.length - w0, 'a read writes nothing').toBe(0);
      const card = page.getByRole('log', { name: 'Conversation' }).locator(':scope > div').last();
      await expect(card.getByRole('button').first()).toBeVisible();
      await shot(page, '06a-assistant-labs', row);
      if (!/\/results/.test(page.url())) await app.tap(card.getByRole('button').last());
      await page.waitForURL(/\/results/);
      expect(app.writes.length - w0).toBe(0);
    });
    await step(app, '6b "draft a note" (draft_clinical_note) then Save', undefined, async (row) => {
      await app.goto(`/patient/${patient.uuid}/summary`);
      await app.openAssistant('patient');
      const w0 = app.writes.length;
      const res = await askAssistant(app, `draft a note: assessment possible spurious hyperkalaemia; reasoning K 7.3 then 4.7 on repeat suggests haemolysis; plan repeat K ${TAG}`);
      row.notes.push(`actions ${res.actions.map((a) => `${a.tool}:${a.confirm}`).join(', ')}`);
      expect(res.actions.map((a) => a.tool)).toContain('draft_clinical_note');
      expect(app.writes.length - w0, 'draft writes nothing').toBe(0);
      const card = page.locator('[data-tier]').last();
      await expect(card).toBeVisible();
      await shot(page, '06b-assistant-note-card', row);
      await app.tap(card.getByRole('button'));
      await page.waitForURL(/\/notes\/new/);
      await expect(page.getByText('Check and correct the text. Nothing is saved until you tap Save note.')).toBeVisible();
      const assess = await page.getByLabel('Assessment', { exact: true }).inputValue();
      const reason = await page.getByLabel('Clinical reasoning', { exact: true }).inputValue();
      row.notes.push(`prefilled assessment="${assess.slice(0, 60)}" reasoning="${reason.slice(0, 60)}"`);
      expect(assess.toLowerCase()).toContain('hyperkal');
      expect(reason.toLowerCase()).toMatch(/haemoly|hemoly/);
      await shot(page, '06c-assistant-note-prefilled', row);
      expect(app.writes.length - w0, 'still nothing written before Save note').toBe(0);
      await app.tap(page.getByRole('button', { name: 'Save note' }));
      await expect(page.getByText('Note saved.')).toBeVisible();
      expect(app.writes.slice(w0).map((w) => `${w.method} ${w.url}`)).toEqual(['POST /ws/rest/v1/encounter']);
      const enc = await adminJson<{ results: Array<{ uuid: string }> }>(api, `${REST}/encounter?patient=${patient.uuid}&encounterType=${VISIT_NOTE_ENCOUNTER_TYPE}&order=desc&limit=1&v=custom:(uuid)`);
      undo.encounters.add(enc.results[0].uuid);
    });
    await step(app, '6c "order a CBC" (draft_order) then Sign', undefined, async (row) => {
      await app.goto(`/patient/${patient.uuid}/summary`);
      await app.openAssistant('patient');
      const p0 = orderPosts().length;
      const w0 = app.writes.length;
      const res = await askAssistant(app, 'order a CBC');
      row.notes.push(`actions ${res.actions.map((a) => `${a.tool}:${a.confirm} ${JSON.stringify(a.args)}`).join(', ')}`);
      expect(res.actions.map((a) => a.tool)).toContain('draft_order');
      expect(app.writes.length - w0).toBe(0);
      const card = page.locator('[data-tier]').last();
      await shot(page, '06d-assistant-order-card', row);
      await app.tap(card.getByRole('button'));
      await page.waitForURL(/\/orders\/new/);
      await expect(page.getByText('Draft from Assistant: check every value')).toBeVisible();
      const resolved = await page.getByText(/Complete blood count/).first().waitFor({ timeout: 8_000 }).then(() => true, () => false);
      if (!resolved) {
        const q = await page.getByRole('searchbox', { name: 'Search tests' }).inputValue().catch(() => '');
        row.notes.push(`draft_order "${q}" not resolved to a test: form shows "${(await page.getByText(/No orderable test matches/).textContent().catch(() => '')) ?? ''}"; clinician must re-search`);
        await shot(page, '06e-assistant-order-unresolved', row);
        expect.soft(resolved, 'assistant draft "CBC" resolves to the orderable CBC test').toBeTruthy();
        await page.getByRole('searchbox', { name: 'Search tests' }).fill('complete blood');
        await app.tap(page.getByRole('radio', { name: 'Complete blood count panel', exact: true }));
      }
      await shot(page, '06e-assistant-order-prefilled', row);
      expect(orderPosts().length - p0, 'nothing ordered before Sign').toBe(0);
      await app.tap(page.getByRole('button', { name: 'Review order' }));
      await expect(page.getByRole('heading', { level: 1, name: 'Review and sign' })).toBeVisible();
      expect(orderPosts().length - p0).toBe(0);
      await app.tap(page.getByRole('button', { name: 'Sign order' }));
      await expect(page.getByText('Order signed.')).toBeVisible();
      expect(orderPosts().length - p0, 'one POST').toBe(1);
      const o = await adminJson<{ results: Array<{ uuid: string; display: string }> }>(api, `${REST}/order?patient=${patient.uuid}&status=ACTIVE&v=custom:(uuid,display)`);
      for (const x of o.results.filter((y) => /complete blood count/i.test(y.display))) {
        undo.orders.add(x.uuid);
      }
    });
    await step(app, '6d "message Dr Test Clinician B" (send_message) then Send', undefined, async (row) => {
      await app.goto(`/patient/${patient.uuid}/summary`);
      await app.openAssistant('patient');
      const s0 = sent.length;
      const res = await askAssistant(app, `message Dr Test Clinician B: please review the potassium result ${TAG}`);
      row.notes.push(`actions ${res.actions.map((a) => `${a.tool}:${a.confirm} ${JSON.stringify(a.args)}`).join(', ')}`);
      expect(res.actions.map((a) => a.tool)).toContain('send_message');
      const msg = res.actions.find((a) => a.tool === 'send_message')!;
      expect(JSON.stringify(msg.args), 'no patient name in the drafted message').not.toContain(patient.name.split(' ')[0]);
      const card = page.locator('[data-tier]').last();
      await shot(page, '06f-assistant-message-card', row);
      expect(sent.length - s0, 'nothing sent on the reply').toBe(0);
      await app.tap(card.getByRole('button'));
      await page.waitForURL(/\/messages\//, { timeout: 20_000 });
      await expect(page.getByText('Draft from Assistant: check it, then tap Send')).toBeVisible();
      await expect(page.getByRole('heading', { level: 1 })).toContainText('Test Clinician B');
      const box = page.getByLabel(/Message to Test Clinician B/);
      await expect(box).toHaveValue(/review the potassium/i);
      await shot(page, '06g-assistant-message-prefilled', row);
      expect(sent.length - s0, 'nothing sent before Send').toBe(0);
      await app.tap(page.getByRole('button', { name: 'Send', exact: true }));
      await expect(page.getByText('Sent.').first()).toBeVisible();
      await expect.poll(() => sent.length - s0, { message: 'Nostr EVENT frames published on Send' }).toBeGreaterThan(0);
      row.notes.push(`Send published ${sent.length - s0} EVENT frame(s) (NIP-17: recipient + self copy expected)`);
    });
  });

  test('7 messages A <-> B, unread, reply, Email mailto:, message about this patient', async ({ browser }) => {
    const { page, app, sent } = A;
    const B = await newPhone(browser);
    try {
      const textA = `Hello B, can you see clinic room 2 at 3pm? ${TAG}`;
      await step(app, '7a A composes to B from Messages', undefined, async (row) => {
        await app.tap(page.getByTestId('menu-button'));
        await app.tap(page.getByRole('navigation', { name: 'Menu' }).getByRole('link', { name: /^Messages/ }));
        await page.waitForURL(/\/messages$/);
        await expect(page.getByRole('heading', { level: 1, name: 'Messages' })).toBeVisible();
        await axe(page, 'messages inbox');
        await shot(page, '07a-inbox-A', row);
        await app.tap(page.getByRole('button', { name: 'New message' }));
        const dlg = page.getByRole('dialog', { name: 'New message' });
        await expect(dlg).toBeVisible();
        await axe(page, 'messages compose (colleague picker)');
        await shot(page, '07b-picker', row);
        await dlg.getByLabel('Search colleagues').fill('Clinician B');
        await app.tap(dlg.getByRole('button', { name: /Test Clinician B/ }));
        await page.waitForURL(/\/messages\/[^/]+$/);
        const box = page.getByLabel(/Message to Test Clinician B/);
        await app.tap(box);
        await box.fill(textA);
        await axe(page, 'messages thread (compose)');
        const s0 = sent.length;
        await app.tap(page.getByRole('button', { name: 'Send', exact: true }));
        const sentN = await page.getByText('Sent.', { exact: true }).count();
        if (sentN > 1) {
          row.notes.push(`"Sent." rendered ${sentN} times after one Send`);
        }
        await expect(page.getByText('Sent.').first()).toBeVisible();
        await expect(page.getByRole('list', { name: /Conversation with Test Clinician B/ }).getByText(textA)).toBeVisible();
        expect(sent.length - s0).toBeGreaterThan(0);
        // Email: mailto: with subject only.
        const email = page.getByRole('link', { name: /Email/ });
        if (await email.count()) {
          const href = (await email.first().getAttribute('href')) ?? '';
          row.notes.push(`Email href: ${href}`);
          expect(href).toMatch(/^mailto:[^?]+@[^?]+\?subject=/);
          expect(href, 'no body, no clinical text').not.toMatch(/body=|potassium|Shamika|10005A4/i);
          expect(decodeURIComponent(href)).not.toContain(patient.name.split(' ')[0]);
        } else {
          row.notes.push('Email: no Email link for Test Clinician B (seed-nostr gives providers a synthetic email)');
          expect.soft(await email.count(), 'Email link for B').toBeGreaterThan(0);
        }
        await shot(page, '07c-thread-A', row);
      });
      await step(B.app, '7b B sees it in inbox with unread count, replies', undefined, async (row) => {
        await signInUi(B.app, USER_B, passwordAB);
        B.app.resetTaps();
        await B.app.tap(B.page.getByTestId('menu-button'));
        await B.app.tap(B.page.getByRole('navigation', { name: 'Menu' }).getByRole('link', { name: /^Messages/ }));
        await B.page.waitForURL(/\/messages$/);
        const thread = B.page.getByRole('button', { name: /^Test Clinician A, \d+ unread/ });
        await expect(thread).toBeVisible({ timeout: 30_000 });
        row.notes.push(`inbox row: ${await thread.getAttribute('aria-label').catch(() => '')} | crumb: ${await B.page.getByText(/\d+ unread/).first().textContent()}`);
        await shot(B.page, '07d-inbox-B-unread', row);
        await B.app.tap(thread);
        await expect(B.page.getByText(textA)).toBeVisible();
        const box = B.page.getByLabel(/Message to Test Clinician A/);
        await B.app.tap(box);
        await box.fill(`Yes, 3pm works. ${TAG}`);
        await B.app.tap(B.page.getByRole('button', { name: 'Send', exact: true }));
        await expect(B.page.getByText('Sent.').first()).toBeVisible();
        await shot(B.page, '07e-thread-B', row);
      });
      await step(app, '7c A sees the reply', undefined, async (row) => {
        await app.goto('/messages');
        const thread = page.getByRole('button', { name: /^Test Clinician B/ });
        await expect(thread).toBeVisible({ timeout: 30_000 });
        await expect(thread).toHaveAccessibleName(/Yes, 3pm works/, { timeout: 30_000 });
        row.notes.push(`A inbox row: ${await thread.getAttribute('aria-label').catch(() => '')}`);
        await app.tap(thread);
        await expect(page.getByText(`Yes, 3pm works. ${TAG}`)).toBeVisible();
        await shot(page, '07f-thread-A-reply', row);
      });
      await step(app, '7d "Message about this patient" attaches only a chart link', undefined, async (row) => {
        await app.goto(`/patient/${patient.uuid}/summary`);
        await app.tap(page.getByTestId('menu-button'));
        // TASK-0022: Bill moved into the menu's "This patient" group; Results/Orders left it for the bottom bar.
        const thisPatient = page.getByRole('navigation', { name: 'Menu' }).getByRole('region', { name: 'This patient' });
        await expect(thisPatient.getByRole('link', { name: /^Bill and checkout/ })).toBeVisible();
        expect(await thisPatient.getByRole('link', { name: /^(Results|Orders)$/ }).count(), 'Results/Orders not duplicated in the menu').toBe(0);
        row.notes.push('menu "This patient": Bill and checkout present; Results/Orders not in the menu');
        await app.tap(page.getByRole('navigation', { name: 'Menu' }).getByRole('link', { name: /^Message about this patient/ }));
        const dlg = page.getByRole('dialog', { name: 'New message' });
        await expect(dlg).toBeVisible();
        await dlg.getByLabel('Search colleagues').fill('Clinician B');
        await app.tap(dlg.getByRole('button', { name: /Test Clinician B/ }));
        await expect(page.getByText('Patient chart link attached (link only, no chart details)')).toBeVisible();
        const box = page.getByLabel(/Message to Test Clinician B/);
        const prefilled = await box.inputValue();
        expect(prefilled, 'composer has no patient name / clinical text').not.toMatch(new RegExp(`${patient.name.split(' ')[0]}|potassium|${patient.identifier}`, 'i'));
        await box.fill(`Please see this patient when free. ${TAG}`);
        await shot(page, '07g-about-patient', row);
        const s0 = sent.length;
        await app.tap(page.getByRole('button', { name: 'Send', exact: true }));
        await expect(page.getByText('Sent.').first()).toBeVisible();
        expect(sent.length - s0).toBeGreaterThan(0);
        // What B receives: the typed text + an "Open patient chart" link; no name/ID/clinical text.
        await B.app.goto('/messages');
        await B.app.page.getByRole('button', { name: /^Test Clinician A/ }).click();
        const bubble = B.page.locator('li').filter({ hasText: 'Please see this patient when free.' }).last();
        await expect(bubble).toBeVisible({ timeout: 30_000 });
        await expect(bubble.getByRole('button', { name: 'Open patient chart' })).toBeVisible();
        const txt = (await bubble.textContent()) ?? '';
        row.notes.push(`B bubble: "${txt.replace(/\s+/g, ' ').slice(0, 160)}"`);
        expect(txt).not.toMatch(new RegExp(`${patient.name.split(' ')[0]}|${patient.identifier}|potassium`, 'i'));
        await shot(B.page, '07h-B-chart-link', row);
      });
    } finally {
      await B.ctx.close();
    }
  });

  test('8 settings: clinician read-only; admin switches to MedGemma and back', async ({ browser }) => {
    const { page, app } = A;
    await step(app, '8a clinician A: engine read-only', undefined, async (row) => {
      await app.goto('/more');
      await app.tap(page.getByRole('button', { name: /^Settings/ }));
      await page.waitForURL(/\/settings$/);
      await expect(page.getByText('Only a system administrator can change this.')).toBeVisible();
      const radios = page.getByRole('radiogroup', { name: 'Assistant engine' }).getByRole('radio');
      expect(await radios.count()).toBe(3);
      for (const r of await radios.all()) {
        await expect(r).toBeDisabled();
      }
      await axe(page, 'settings (clinician, read-only)');
      await shot(page, '08a-settings-clinician', row);
      // Server refuses too (SEC-0240): PUT as the clinician.
      const put = await page.request.put(`${GATEWAY}/settings`, { data: { engine: 'medgemma' } });
      row.notes.push(`clinician PUT /settings -> HTTP ${put.status()}`);
      expect(put.status()).toBe(403);
    });
    const Adm = await newPhone(browser);
    try {
      await step(Adm.app, '8b admin switches to MedGemma, asks, switches back', undefined, async (row) => {
        await signInUi(Adm.app, 'admin', 'Admin123');
        const cur = await (await Adm.page.request.get(`${GATEWAY}/settings`)).json();
        const original = cur.engine as string;
        undo.engine = original;
        row.notes.push(`engine before: ${original} (default ${cur.default}, saved ${cur.saved})`);
        Adm.app.resetTaps();
        await Adm.app.goto('/settings');
        const group = Adm.page.getByRole('radiogroup', { name: 'Assistant engine' });
        await expect(group.getByRole('radio', { name: /^MedGemma/ })).toBeEnabled();
        await axe(Adm.page, 'settings (admin)');
        await Adm.app.tap(group.getByRole('radio', { name: /^MedGemma/ }));
        await expect(group.getByRole('radio', { name: /^MedGemma/ })).toBeChecked({ timeout: 15_000 });
        await expect.poll(async () => (await (await Adm.page.request.get(`${GATEWAY}/settings`)).json()).engine).toBe('medgemma');
        await shot(Adm.page, '08b-settings-admin-medgemma', row);
        await Adm.app.goto(`/patient/${patient.uuid}/summary`);
        await Adm.app.openAssistant('patient');
        const res = await askAssistant(Adm.app, 'show abnormal labs');
        row.notes.push(`assist answered by provider=${res.provider} engine=${res.engine}`);
        expect(res.provider).toBe('medgemma');
        await expect(Adm.page.getByRole('log', { name: 'Conversation' }).getByText(/AI-generated · MedGemma/).last()).toBeVisible();
        await shot(Adm.page, '08c-assistant-medgemma', row);
        await Adm.page.keyboard.press('Escape');
        await Adm.app.goto('/settings');
        const back = original === 'claude-code' ? /^Claude Code/ : original === 'medgemma' ? /^MedGemma/ : /^Auto/;
        await Adm.app.tap(Adm.page.getByRole('radiogroup', { name: 'Assistant engine' }).getByRole('radio', { name: back }));
        await expect.poll(async () => (await (await Adm.page.request.get(`${GATEWAY}/settings`)).json()).engine).toBe(original);
        undo.engine = null;
        row.notes.push(`engine restored to ${original}`);
      });
    } finally {
      await Adm.ctx.close();
    }
  });

  test('9 a11y: zero serious/critical WCAG 2.2 AA violations on the new screens', async () => {
    const serious = logged<(typeof a11y)[number]>('a11y').flatMap((s) => s.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${s.screen}: ${v.id} (${v.impact}, ${v.nodes}) ${v.target}`));
    log('step', { step: '9 axe (journey screens, light)', result: serious.length ? 'fail' : 'pass', taps: 0, notes: serious, shots: [] });
    expect(serious, 'serious/critical axe violations').toEqual([]);
  });
});

/** Spot checks: 360x800 and dark mode. New screens render without horizontal overflow; axe in that theme. */
test.describe('clinician screens spot-check @clinician-day', () => {
  const screens = (p: string) => [
    ['results', `/patient/${p}/results`],
    ['notes compose', `/patient/${p}/notes/new`],
    ['order new', `/patient/${p}/orders/new`],
    ['orders', `/patient/${p}/orders`],
    ['messages inbox', '/messages'],
    ['settings', '/settings'],
  ];
  test('render, no overflow, axe', async ({ browser, playwright }, info) => {
    test.skip(!['phone-360x800-light', 'phone-390x844-dark', 'phone-360x800-dark'].includes(info.project.name), 'spot checks only');
    let pw = '';
    try {
      pw = personaPassword();
    } catch {
      test.skip(true, 'clinician users not seeded');
    }
    const api = await playwright.request.newContext({ extraHTTPHeaders: { Authorization: basic('admin', 'Admin123'), Accept: 'application/json' } });
    const bundle = await (await api.get(`${FHIR}/Observation?code=1133AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA&value-quantity=gt6.5&_count=1`)).json();
    const p = bundle.entry[0].resource.subject.reference.split('/')[1] as string;
    await api.dispose();
    const vp = info.project.use.viewport!;
    const theme = (info.project.metadata as { theme: string }).theme;
    const ctx = await browser.newContext({ viewport: vp, isMobile: true, hasTouch: true, deviceScaleFactor: 2, colorScheme: theme === 'dark' ? 'dark' : 'light' });
    await ctx.addInitScript((th) => window.localStorage.setItem('agenticmrs.theme', th), theme);
    const r = await ctx.request.get(`${REST}/session`, { headers: { Authorization: basic(USER_A, pw) } });
    expect(r.ok()).toBeTruthy();
    await ctx.request.post(`${REST}/session`, { data: { sessionLocation: '44c3efb0-2583-4c80-a79e-1f756a03c0a1' } });
    const page = await ctx.newPage();
    const app = new App(page);
    const found: Array<string> = [];
    for (const [name, url] of screens(p)) {
      await app.goto(url);
      await page.waitForTimeout(1500);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      if (overflow > 1) {
        found.push(`${name}: horizontal overflow ${overflow}px`);
      }
      const file = path.join(OUT, `spot-${info.project.name}-${name.replace(/\W+/g, '-')}.png`);
      fs.mkdirSync(OUT, { recursive: true });
      await page.screenshot({ path: file, fullPage: true });
      const res = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
      for (const v of res.violations) {
        found.push(`${name}: ${v.id} (${v.impact}, ${v.nodes.length}) ${v.nodes.map((n) => n.target.join(' ')).slice(0, 2).join(' | ')}`);
      }
    }
    fs.writeFileSync(path.join(OUT, `spot-${info.project.name}.json`), JSON.stringify(found, null, 2));
    await ctx.close();
    expect(found.filter((f) => /overflow|\((serious|critical)/.test(f))).toEqual([]);
  });
});
