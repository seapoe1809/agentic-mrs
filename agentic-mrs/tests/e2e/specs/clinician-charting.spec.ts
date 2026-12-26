/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * Clinician charting (TASK-0017 review of TASK-0022 / 0023 / 0024), as the dev-only synthetic user "Test Clinician A".
 * Journey at 390x844 light: patient bottom bar, summary editing (allergy, several diagnoses in one sheet, immunization,
 * add + stop a medicine, notes timeline), Notes AI charting (Draft with AI, suggested diagnosis saved only on Save,
 * Dictate with a synthetic TTS clip through Chromium's fake microphone, Records upload PNG + PDF, .txt refused) and
 * Vitals+ (glucose unit switch, intake/output balance, GCS, CIWA-Ar, out-of-range block, one encounter with obs groups,
 * summary tiles). Every Save is checked for exactly one write (and for a double tap), verified through REST, and the
 * list on screen must refresh without a reload. Spot checks: 360x800 light/dark + 390x844 dark (overflow, axe, targets).
 *
 * Synthetic data only (Synthea patient, default 100009C, env CHARTING_PATIENT). Everything written is voided/stopped in
 * afterAll (ids logged to artifacts/clinician-charting-created.jsonl so a crashed worker's writes are cleaned too).
 * Dictation needs the system libespeak-ng (tests/e2e/tools/tts_wav.py); without it the dictation test is skipped.
 *
 * Run: cd tests/e2e && npx playwright test specs/clinician-charting.spec.ts --project=phone-390x844-light \
 *        --project=phone-360x800-light --project=phone-360x800-dark --project=phone-390x844-dark
 */
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { App, ARTIFACTS, AxeBuilder, FHIR, LOCATION, REST, expect, personaPassword, test, type Browser, type Locator, type Page } from '../fixtures';
import { VISIT_NOTE_ENCOUNTER_TYPE, VITALS_ENCOUNTER_TYPE, assertSynthetic, voidEncounter } from '../data';

const OUT = path.join(ARTIFACTS, 'clinician-charting');
const JOURNEY = 'phone-390x844-light';
const SPOT = ['phone-360x800-light', 'phone-360x800-dark', 'phone-390x844-dark'];
const ROOT = path.join(__dirname, '..', '..', '..');
const PATIENT_ID = process.env.CHARTING_PATIENT ?? '100009C';
const USER_A = 'test-clinician-a';
const STAMP = new Date().toISOString().slice(11, 19);
const TAG = `[synthetic e2e charting ${STAMP}]`;
const RUN = String(process.env.CHARTING_RUN ?? process.ppid);
const LOG = path.join(ARTIFACTS, 'clinician-charting.jsonl');
const CREATED = path.join(ARTIFACTS, 'clinician-charting-created.jsonl');
const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

interface KbField {
  id: string;
  label: string;
  concept?: string;
  unit?: string;
  min?: number;
  max?: number;
  unitOptions?: Array<{ unit: string; concept: string; min: number; max: number }>;
}
interface KbScore {
  id: string;
  label: string;
  items: Array<string>;
  totalConcept: string;
  groupConcept: string;
  bands: Array<{ min: number; max: number; label: string; level: string }>;
}
interface KbGroup {
  id: string;
  label: string;
  groupConcept?: string;
  fields: Array<KbField>;
  scores?: Array<KbScore>;
}
const KB = JSON.parse(fs.readFileSync(path.join(ROOT, 'knowledgebase', 'clinical', 'flowsheet-fields.json'), 'utf8')) as { groups: Array<KbGroup>; presets: Array<{ locations: Array<string>; groups: Array<string> }> };
const kbField = (id: string) => KB.groups.flatMap((g) => g.fields).find((f) => f.id === id)!;
const kbScore = (id: string) => KB.groups.flatMap((g) => g.scores ?? []).find((s) => s.id === id)!;
const kbGroup = (id: string) => KB.groups.find((g) => g.id === id)!;
const bandOf = (s: KbScore, total: number) => s.bands.find((b) => total >= b.min && total <= b.max)!;

interface StepRow {
  step: string;
  result: 'pass' | 'fail';
  taps: number;
  budget?: string;
  notes: Array<string>;
  shots: Array<string>;
}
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

type Created = { kind: 'allergy' | 'condition' | 'immunization' | 'attachment' | 'encounter' | 'order'; id: string; patient?: string };
function created(c: Created) {
  fs.mkdirSync(ARTIFACTS, { recursive: true });
  fs.appendFileSync(CREATED, JSON.stringify({ run: RUN, ...c }) + '\n');
}

const basic = (u: string, p: string) => 'Basic ' + Buffer.from(`${u}:${p}`).toString('base64');
const uuidless = (u: string) => u.replace(/\/[0-9a-f-]{36}/g, '/{uuid}').replace(/\?.*$/, '');

async function phone(browser: Browser, opts: { w?: number; h?: number; dark?: boolean; location?: string; mic?: boolean } = {}) {
  const ctx = await browser.newContext({
    viewport: { width: opts.w ?? 390, height: opts.h ?? 844 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 2,
    colorScheme: opts.dark ? 'dark' : 'light',
    locale: 'en-US',
    permissions: opts.mic ? ['microphone'] : [],
  });
  await ctx.addInitScript((th) => {
    try {
      window.localStorage.setItem('agenticmrs.theme', th);
    } catch {
      /* storage off */
    }
  }, opts.dark ? 'dark' : 'light');
  const r = await ctx.request.get(`${REST}/session`, { headers: { Authorization: basic(USER_A, personaPassword()) } });
  expect(r.ok(), 'clinician A session').toBeTruthy();
  await ctx.request.post(`${REST}/session`, { data: { sessionLocation: opts.location ?? LOCATION } });
  const page = await ctx.newPage();
  return { ctx, page, app: new App(page) };
}

async function shot(page: Page, name: string, row?: StepRow, fullPage = false) {
  const file = path.join(OUT, `${name}.png`);
  fs.mkdirSync(OUT, { recursive: true });
  await page.screenshot({ path: file, fullPage });
  const rel = path.relative(ROOT, file);
  row?.shots.push(rel);
  return rel;
}

async function axe(page: Page, screen: string, theme = 'light', viewport = '390x844') {
  const r = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
  // Not axe: literal HTML entities in visible text (i18next double escaping, BUG-0002 class) are read aloud too.
  const text = await page.evaluate(() => document.body.innerText);
  const entities = [...new Set(text.match(/[^\n]{0,40}&(lt|gt|amp|quot|#x2F|#39|#x27);[^\n]{0,20}/g) ?? [])];
  const entry = {
    screen,
    theme,
    viewport,
    violations: r.violations.map((v) => ({ id: v.id, impact: v.impact ?? null, nodes: v.nodes.length, help: v.help, target: v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ') })),
    entities,
  };
  log('a11y', entry);
  return entry.violations;
}

async function step(app: App, name: string, budget: string | undefined, body: (row: StepRow) => Promise<void>) {
  const row: StepRow = { step: name, result: 'fail', taps: 0, budget, notes: [], shots: [] };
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
    if (test.info().errors.length > e0) {
      row.result = 'fail';
    }
    log('step', row);
  }
}

/** One counted tap that also tries a second quick tap (double-submit guard). The second tap is not counted. */
async function doubleTap(app: App, l: Locator) {
  await app.tap(l);
  await l.click({ force: true, timeout: 600 }).catch(() => undefined);
}

/** Section must show the result of a write without a reload; if not, record it (soft), reload and check again. */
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

const writesSince = (app: App, n: number) => app.writes.slice(n).map((w) => `${w.method} ${uuidless(w.url)}`);

async function adminJson<T>(api: import('@playwright/test').APIRequestContext, url: string): Promise<T> {
  const r = await api.get(url);
  expect(r.ok(), `GET ${url} -> ${r.status()}`).toBeTruthy();
  return (await r.json()) as T;
}

/** Medicine form (shared order flow): Amoxicillin 500mg, 500 mg oral TID 5 days, 15 tablets. Selects count 2 taps. */
async function fillAmoxicillin(app: App) {
  const { page } = app;
  const search = page.getByRole('searchbox', { name: 'Search medicines' });
  await app.tap(search);
  await search.fill('Amoxicillin 500');
  await app.tap(page.getByRole('radio', { name: /^Amoxicillin 500mg\b/ }).first());
  await page.getByLabel('Dose', { exact: true }).fill('500');
  const choose = async (sel: Locator, re: RegExp) => {
    const opts = await sel.locator('option').evaluateAll((os) => os.map((o) => ({ v: (o as HTMLOptionElement).value, t: o.textContent ?? '' })));
    const hit = opts.find((o) => re.test(o.t));
    expect(hit, `option ${re} in [${opts.map((o) => o.t).join(', ')}]`).toBeTruthy();
    app.taps += 2;
    await sel.selectOption(hit!.v);
  };
  const units = page.getByLabel('Unit', { exact: true });
  await choose(units.nth(0), /^(Milligram|mg)/i);
  await choose(page.getByLabel('Route', { exact: true }), /^Oral/i);
  await choose(page.getByLabel('How often', { exact: true }), /(Thrice daily|Three times|TID)/i);
  await page.getByLabel('For', { exact: true }).fill('5');
  await choose(units.nth(1), /^Days?$/i);
  await page.getByLabel('Quantity to dispense', { exact: true }).fill('15');
  await choose(units.nth(2), /^(Tablet|Capsule)/i);
}

/** Tiny synthetic files for Records (no patient content). */
/** 32x32 solid-colour PNG (valid zlib/CRC). */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAKklEQVR4nGM4URFAU8QwasGoBaMWjFowasGoBaMWjFowasGoBaMWDBULACS4QFvN41q3AAAAAElFTkSuQmCC', 'base64');
/** Same header, broken image data: the server must refuse it and the sheet must say so. */
const PNG_CORRUPT = Buffer.concat([PNG.subarray(0, 40), Buffer.from('not image data, synthetic'), PNG.subarray(PNG.length - 12)]);
function pdf(text: string) {
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${`BT /F1 12 Tf 20 100 Td (${text}) Tj ET`.length} >>\nstream\nBT /F1 12 Tf 20 100 Td (${text}) Tj ET\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let body = '%PDF-1.4\n';
  const offs: Array<number> = [];
  objs.forEach((o, i) => {
    offs.push(body.length);
    body += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = body.length;
  body += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  body += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}

/** Medicine words that must not appear in an AI draft unless the chart has them (curated + common INN stems). */
const DRUG_RE =
  /\b(\w*(cillin|mycin|floxacin|cycline|sartan|pril|olol|dipine|statin|prazole|azole|triptan|parin|gliptin|gliflozin|semide|thiazide|oxetine|azepam|codone|morphine)|metformin|insulin|ibuprofen|paracetamol|acetaminophen|aspirin|nitrofurantoin|trimethoprim|sulfamethoxazole|fosfomycin|cephalexin|cefalexin|ceftriaxone|prednisolone|prednisone|warfarin|amlodipine|losartan|lisinopril|salbutamol|albuterol|diclofenac|tramadol|phenazopyridine)\b/gi;

async function cleanupAll(api: import('@playwright/test').APIRequestContext) {
  if (!fs.existsSync(CREATED)) {
    return [];
  }
  const done: Array<string> = [];
  const items = fs
    .readFileSync(CREATED, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Created & { run: string; cleaned?: boolean });
  const cleaned = new Set(items.filter((i) => i.cleaned).map((i) => `${i.kind}:${i.id}`));
  for (const c of items.filter((i) => !i.cleaned && !cleaned.has(`${i.kind}:${i.id}`)).reverse()) {
    let status = 0;
    if (c.kind === 'allergy') {
      status = (await api.delete(`${REST}/patient/${c.patient}/allergy/${c.id}`)).status();
    } else if (c.kind === 'condition') {
      status = (await api.delete(`${REST}/condition/${c.id}`)).status();
      if (status >= 400) {
        status = (await api.delete(`${FHIR}/Condition/${c.id}`)).status();
      }
    } else if (c.kind === 'immunization') {
      status = (await api.delete(`${FHIR}/Immunization/${c.id}`)).status();
    } else if (c.kind === 'attachment') {
      status = (await api.delete(`${REST}/attachment/${c.id}`)).status();
    } else if (c.kind === 'encounter') {
      status = (await voidEncounter(api, c.id)).status();
    } else if (c.kind === 'order') {
      const o = await api.get(`${REST}/order/${c.id}?v=full`).then((r) => (r.ok() ? r.json() : null));
      if (!o || o.dateStopped) {
        status = 200;
      } else {
        const body: Record<string, unknown> = {
          type: o.drug ? 'drugorder' : 'testorder',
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
        status = (await api.post(`${REST}/order`, { data: body })).status();
      }
    }
    done.push(`${c.kind} ${c.id.slice(0, 8)}: HTTP ${status}`);
    if (status < 400) {
      fs.appendFileSync(CREATED, JSON.stringify({ ...c, cleaned: true }) + '\n');
    }
  }
  return done;
}

const STARTED = new Date(Date.now() - 60_000);
/**
 * Sweep: void every non-voided encounter on the patient that Test Clinician A created since this worker started (order
 * encounters of signed/stopped orders, the encounter the FHIR Immunization POST adds, notes, vitals).
 */
async function sweepEncounters(api: import('@playwright/test').APIRequestContext, patientUuid: string, since: Date, user = USER_A) {
  const day = since.toISOString().slice(0, 10);
  const r = await api.get(`${REST}/encounter?patient=${patientUuid}&fromdate=${day}&v=custom:(uuid,encounterType:(display),auditInfo)`);
  if (!r.ok()) {
    return [`sweep: HTTP ${r.status()}`];
  }
  const out: Array<string> = [];
  for (const e of ((await r.json()) as { results: Array<{ uuid: string; encounterType: { display: string }; auditInfo: { creator?: { display?: string }; dateCreated: string } }> }).results) {
    if ((e.auditInfo.creator?.display ?? '').includes(user) && new Date(e.auditInfo.dateCreated) >= since) {
      out.push(`sweep ${e.encounterType.display} ${e.uuid.slice(0, 8)}: HTTP ${(await voidEncounter(api, e.uuid)).status()}`);
    }
  }
  return out;
}

async function resolvePatient(api: import('@playwright/test').APIRequestContext) {
  const r = await adminJson<{ results: Array<{ uuid: string; display: string }> }>(api, `${REST}/patient?identifier=${PATIENT_ID}&v=custom:(uuid,display)`);
  let p = r.results[0];
  if (!p) {
    const v = await adminJson<{ results: Array<{ patient: { uuid: string; display: string } }> }>(api, `${REST}/visit?includeInactive=false&limit=50&v=custom:(patient:(uuid,display))`);
    p = v.results.map((x) => x.patient).find((x) => /\d/.test(x.display.replace(/^[^-]+ - /, '')))!;
  }
  const name = p.display.replace(/^[^-]+ - /, '').trim();
  assertSynthetic({ name });
  const visit = await adminJson<{ results: Array<{ uuid: string }> }>(api, `${REST}/visit?patient=${p.uuid}&includeInactive=false&v=custom:(uuid)`);
  expect(visit.results.length, `${name} needs an active visit (make seed-workflow)`).toBeGreaterThan(0);
  return { uuid: p.uuid, name };
}

/** A login location with no flowsheet preset: every configured group shows there (I/O, mental status, CIWA-Ar). */
async function locationWithoutPreset(api: import('@playwright/test').APIRequestContext) {
  const inPreset = new Set(KB.presets.flatMap((p) => p.locations));
  const r = await adminJson<{ results: Array<{ uuid: string; display: string }> }>(api, `${REST}/location?tag=Login%20Location&v=custom:(uuid,display)`);
  const loc = r.results.find((l) => !inPreset.has(l.uuid));
  expect(loc, 'a login location without a flowsheet preset').toBeTruthy();
  return loc!;
}

async function bottomBarCheck(page: Page) {
  const nav = page.getByRole('navigation', { name: 'Patient navigation' });
  await expect(nav).toBeVisible();
  return nav.locator('a, button').evaluateAll((els) =>
    els.map((e) => {
      const r = e.getBoundingClientRect();
      return { name: (e.getAttribute('aria-label') ?? e.textContent ?? '').trim(), w: Math.round(r.width), h: Math.round(r.height), clipped: e.scrollWidth > e.clientWidth + 1, right: Math.round(r.right) };
    }),
  );
}

test.describe('clinician charting @clinician-charting', () => {
  let api: import('@playwright/test').APIRequestContext;
  let A: Awaited<ReturnType<typeof phone>>;
  let P = { uuid: '', name: '' };

  test.beforeAll(async ({ browser, playwright }, info) => {
    test.skip(info.project.name !== JOURNEY, `journey runs once, on ${JOURNEY}`);
    try {
      personaPassword();
    } catch {
      test.skip(true, 'clinician users not seeded: make seed-personas PERSONAS=clinicianA,clinicianB');
    }
    api = await playwright.request.newContext({ extraHTTPHeaders: { Authorization: basic('admin', 'Admin123'), Accept: 'application/json' } });
    P = await resolvePatient(api);
    A = await phone(browser);
    fs.mkdirSync(OUT, { recursive: true });
  });

  test.afterAll(async () => {
    if (!api) {
      return;
    }
    const done = await cleanupAll(api);
    if (P.uuid) {
      done.push(...(await sweepEncounters(api, P.uuid, STARTED)));
    }
    log('step', { step: 'cleanup', result: done.some((d) => /HTTP [45]/.test(d)) ? 'fail' : 'pass', taps: 0, notes: done, shots: [] });
    fs.writeFileSync(path.join(ARTIFACTS, 'clinician-charting.json'), JSON.stringify({ at: new Date().toISOString(), run: RUN, patient: P.name, rows: logged('step'), a11y: logged('a11y') }, null, 2));
    await A?.ctx.close();
    await api.dispose();
  });

  const summary = async () => {
    await A.app.goto(`/patient/${P.uuid}/summary`);
    A.app.resetTaps();
  };

  test('1 bottom bar: order, tap targets >= 44 px, no overflow at 390 and 360', async () => {
    const { page, app } = A;
    await summary();
    await step(app, '1 bottom bar', 'J3.1 = 0', async (row) => {
      for (const vp of [
        { width: 390, height: 844 },
        { width: 360, height: 800 },
      ]) {
        await page.setViewportSize(vp);
        await page.waitForTimeout(400);
        const items = await bottomBarCheck(page);
        row.notes.push(`${vp.width}: ${items.map((i) => `${i.name} ${i.w}x${i.h}${i.clipped ? ' CLIPPED' : ''}`).join(' · ')}`);
        expect(items.map((i) => i.name)).toEqual(['Summary', 'Vitals', 'Results', 'Ask the assistant', 'Orders', 'Notes']);
        for (const i of items) {
          expect.soft(Math.min(i.w, i.h), `${vp.width}px: ${i.name} target ${i.w}x${i.h} >= 44`).toBeGreaterThanOrEqual(44);
          expect.soft(i.clipped, `${vp.width}px: ${i.name} label not clipped`).toBe(false);
          expect.soft(i.right, `${vp.width}px: ${i.name} inside the viewport`).toBeLessThanOrEqual(vp.width);
        }
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        expect.soft(overflow, `${vp.width}px: no horizontal overflow`).toBeLessThanOrEqual(1);
        await shot(page, `01-summary-${vp.width}`, row);
      }
      await page.setViewportSize({ width: 390, height: 844 });
      const v = await axe(page, 'summary (TASK-0022 sections)');
      row.notes.push(`axe summary: ${v.length} violations`);
      expect(app.taps).toBe(0);
    });
  });

  test('2 summary: add allergy (validation, one write, refresh)', async () => {
    const { page, app } = A;
    await summary();
    await step(app, '2 add allergy', 'none set (measured)', async (row) => {
      const safety = page.getByRole('region', { name: 'Safety alerts' });
      const w0 = app.writes.length;
      await app.tap(safety.getByRole('button', { name: /^(Record|Add allergy)/ }).first());
      const dlg = page.getByRole('dialog', { name: 'Add allergy' });
      await expect(dlg).toBeVisible();
      await axe(page, 'allergy sheet (empty)');
      // Required: Save with nothing chosen shows errors, writes nothing.
      await app.tap(dlg.getByRole('button', { name: 'Save', exact: true }));
      await expect(dlg.getByText('Choose an allergen, or use what you typed.')).toBeVisible();
      expect(app.writes.length - w0, 'empty Save writes nothing').toBe(0);
      await shot(page, '02a-allergy-required', row);
      await app.tap(dlg.getByRole('searchbox', { name: 'Search allergens' }));
      await dlg.getByRole('searchbox', { name: 'Search allergens' }).fill('peni');
      await app.tap(dlg.getByRole('radio', { name: /^Penicillins/ }));
      const rash = dlg.getByRole('button', { name: 'Rash', exact: true });
      await app.tap(rash);
      row.notes.push(`Rash chip aria-pressed=${await rash.getAttribute('aria-pressed')}`);
      await app.tap(dlg.getByRole('radio', { name: 'Moderate' }));
      await dlg.getByLabel('Comment (optional)').fill(TAG);
      await axe(page, 'allergy sheet (filled)');
      await shot(page, '02b-allergy-filled', row);
      expect(app.writes.length - w0, 'nothing written before Save').toBe(0);
      await doubleTap(app, dlg.getByRole('button', { name: 'Save', exact: true }));
      await expect(dlg).toBeHidden({ timeout: 15_000 });
      await page.waitForTimeout(1000);
      const w = writesSince(app, w0);
      row.notes.push(`writes: ${w.join(', ')}`);
      expect(w, 'exactly one write per Save (double tap included)').toEqual(['POST /ws/rest/v1/patient/{uuid}/allergy']);
      const al = await adminJson<{ results: Array<{ uuid: string; display: string; severity?: { display: string }; reactions: Array<{ reaction: { display: string } }>; comment?: string }> }>(
        api,
        `${REST}/patient/${P.uuid}/allergy?v=full`,
      );
      const mine = al.results.find((x) => /penicillin/i.test(x.display) && (x.comment ?? '').includes(TAG));
      expect(mine, 'allergy via REST').toBeTruthy();
      created({ kind: 'allergy', id: mine!.uuid, patient: P.uuid });
      row.notes.push(`REST: ${mine!.display}, severity ${mine!.severity?.display}, reactions ${mine!.reactions.map((r) => r.reaction.display).join('/')}`);
      expect(mine!.severity?.display ?? '').toMatch(/moderate/i);
      expect(mine!.reactions.map((r) => r.reaction.display).join(' ')).toMatch(/rash/i);
      await freshOrReload(app, row, () => expect(safety).toContainText('Penicillins', { timeout: 8_000 }), 'Safety alerts after Save allergy');
      await shot(page, '02c-allergy-on-summary', row);
    });
  });

  test('3 summary: add 2 diagnoses in one sheet (coded + free text)', async () => {
    const { page, app } = A;
    await summary();
    await step(app, '3 add 2 diagnoses', 'none set (measured)', async (row) => {
      const region = page.getByRole('region', { name: /^Active problems/ });
      const n0 = Number(/\((\d+)\)/.exec((await region.getByRole('heading', { level: 2 }).textContent()) ?? '')?.[1] ?? '0');
      const fhirBefore = await adminJson<{ total?: number; entry?: Array<{ resource: { id: string } }> }>(api, `${FHIR}/Condition?patient=${P.uuid}&_count=200`);
      const before = new Set((fhirBefore.entry ?? []).map((e) => e.resource.id));
      const w0 = app.writes.length;
      await app.tap(region.getByRole('button', { name: 'Add diagnoses' }));
      const dlg = page.getByRole('dialog', { name: 'Add diagnoses' });
      await expect(dlg).toBeVisible();
      const d1 = dlg.getByRole('group', { name: 'Diagnosis 1' });
      await app.tap(d1.getByRole('searchbox', { name: 'Search diagnoses' }));
      await d1.getByRole('searchbox', { name: 'Search diagnoses' }).fill('diabetes mellitus, type 2');
      await app.tap(d1.getByRole('radio', { name: 'Diabetes mellitus, type 2', exact: true }));
      // Bad input: onset in the future blocks Save.
      const onset = d1.getByLabel('Onset date (optional)', { exact: true });
      await onset.fill('2099-01-01');
      await app.tap(dlg.getByRole('button', { name: 'Add another' }));
      const d2 = dlg.getByRole('group', { name: 'Diagnosis 2' });
      await app.tap(d2.getByRole('searchbox', { name: 'Search diagnoses' }));
      const freeText = `Synthetic e2e itch ${STAMP}`;
      await d2.getByRole('searchbox', { name: 'Search diagnoses' }).fill(freeText);
      await app.tap(d2.getByRole('button', { name: `Use "${freeText}" as written` }));
      const save = dlg.getByRole('button', { name: 'Save 2 diagnoses' });
      await expect(save).toBeVisible();
      await app.tap(save);
      const futureErr = await dlg.getByText('The date cannot be in the future.').isVisible().catch(() => false);
      row.notes.push(`future onset: ${futureErr ? 'blocked with "The date cannot be in the future."' : 'NOT blocked'}`);
      expect.soft(futureErr, 'future onset date blocks Save').toBeTruthy();
      expect(app.writes.length - w0, 'blocked Save writes nothing').toBe(0);
      await onset.fill('');
      await axe(page, 'diagnoses sheet (2 rows)');
      await shot(page, '03a-diagnoses-two', row);
      await doubleTap(app, save);
      await expect(dlg).toBeHidden({ timeout: 20_000 });
      await page.waitForTimeout(1000);
      const w = writesSince(app, w0);
      row.notes.push(`writes: ${w.join(', ')}`);
      expect(w.length, 'one write per diagnosis (2), none extra from the double tap').toBe(2);
      // REST/FHIR: both are on the patient.
      const rest = await adminJson<{ results: Array<{ uuid: string; display?: string; condition?: { coded?: { display: string }; nonCoded?: string }; clinicalStatus?: string }> }>(
        api,
        `${REST}/condition?patientUuid=${P.uuid}&v=full`,
      );
      const coded = rest.results.find((c) => /diabetes mellitus, type 2/i.test(c.condition?.coded?.display ?? c.display ?? ''));
      const free = rest.results.find((c) => (c.condition?.nonCoded ?? c.display ?? '').includes(freeText));
      expect(coded, 'coded diagnosis via REST').toBeTruthy();
      expect(free, 'free-text diagnosis via REST').toBeTruthy();
      for (const c of [coded!, free!]) {
        created({ kind: 'condition', id: c.uuid });
      }
      const fhirAfter = await adminJson<{ entry?: Array<{ resource: { id: string } }> }>(api, `${FHIR}/Condition?patient=${P.uuid}&_count=200`);
      row.notes.push(`REST: "${coded!.condition?.coded?.display}" ${coded!.clinicalStatus}; free text "${free!.condition?.nonCoded}" ${free!.clinicalStatus}; FHIR new ids ${(fhirAfter.entry ?? []).filter((e) => !before.has(e.resource.id)).length}`);
      await freshOrReload(app, row, () => expect(region.getByRole('heading', { level: 2 })).toHaveText(new RegExp(`\\(${n0 + 2}\\)`), { timeout: 8_000 }), 'Active problems after Save diagnoses');
      await expect(region).toContainText('Diabetes mellitus, type 2');
      await expect(region).toContainText(freeText);
      await shot(page, '03b-diagnoses-on-summary', row);
    });
  });

  test('4 summary: add immunization (dose validation, one write)', async () => {
    const { page, app } = A;
    await summary();
    await step(app, '4 add immunization', 'none set (measured)', async (row) => {
      const region = page.getByRole('region', { name: 'Immunizations' });
      const w0 = app.writes.length;
      await app.tap(region.getByRole('button', { name: 'Add immunization' }));
      const dlg = page.getByRole('dialog', { name: 'Add immunization' });
      await expect(dlg).toBeVisible();
      await axe(page, 'immunization sheet');
      await app.tap(dlg.getByRole('searchbox', { name: 'Filter vaccines' }));
      await dlg.getByRole('searchbox', { name: 'Filter vaccines' }).fill('tetanus');
      await app.tap(dlg.getByRole('radio', { name: 'Tetanus toxoid', exact: true }));
      // the phone records the clinic's local day; after local evening the UTC date is already tomorrow
      const today = new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
      row.notes.push(`Date given default: ${await dlg.getByLabel('Date given').inputValue()}`);
      await dlg.getByLabel('Dose number').fill('0');
      await app.tap(dlg.getByRole('button', { name: 'Save', exact: true }));
      await expect(dlg.getByText('Use a whole number from 1 to 20.')).toBeVisible();
      expect(app.writes.length - w0, 'dose 0 blocked, nothing written').toBe(0);
      await dlg.getByLabel('Dose number').fill('1');
      await dlg.getByLabel('Lot number (optional)').fill(`E2E-${STAMP.replace(/:/g, '')}`);
      await shot(page, '04a-immunization-filled', row);
      await doubleTap(app, dlg.getByRole('button', { name: 'Save', exact: true }));
      await expect(dlg).toBeHidden({ timeout: 15_000 });
      await page.waitForTimeout(1000);
      const w = writesSince(app, w0);
      row.notes.push(`writes: ${w.join(', ')}`);
      expect(w).toEqual(['POST /ws/fhir2/R4/Immunization']);
      const b = await adminJson<{ entry?: Array<{ resource: { id: string; vaccineCode: { text?: string; coding?: Array<{ display?: string }> }; occurrenceDateTime?: string; lotNumber?: string; protocolApplied?: Array<{ doseNumberPositiveInt?: number }> } }> }>(
        api,
        `${FHIR}/Immunization?patient=${P.uuid}&_count=100`,
      );
      const mine = (b.entry ?? []).map((e) => e.resource).find((r) => r.lotNumber === `E2E-${STAMP.replace(/:/g, '')}`);
      expect(mine, 'immunization via FHIR').toBeTruthy();
      created({ kind: 'immunization', id: mine!.id });
      row.notes.push(`FHIR: ${mine!.vaccineCode.text ?? mine!.vaccineCode.coding?.[0]?.display} on ${mine!.occurrenceDateTime} dose ${mine!.protocolApplied?.[0]?.doseNumberPositiveInt} lot ${mine!.lotNumber}`);
      expect(mine!.occurrenceDateTime ?? '').toContain(today);
      await freshOrReload(app, row, () => expect(region).toContainText('Tetanus toxoid', { timeout: 8_000 }), 'Immunizations after Save');
      await shot(page, '04b-immunization-on-summary', row);
    });
  });

  test('5 summary: add a medicine (order flow) then stop it from the summary', async () => {
    const { page, app } = A;
    await summary();
    const orderWrites = () => app.writes.filter((w) => /\/ws\/rest\/v1\/(encounter|order)(\?|$)/.test(w.url)).length;
    let amox: { uuid: string; display: string } | undefined;
    await step(app, '5a add medicine', 'none set (measured)', async (row) => {
      const meds = page.getByRole('region', { name: 'Active medicines' });
      await app.tap(meds.getByRole('button', { name: 'Add medicine' }));
      await page.waitForURL(/\/orders\/new\?kind=drug/);
      await expect(page.getByRole('radio', { name: 'Meds' })).toBeChecked();
      await fillAmoxicillin(app);
      const p0 = orderWrites();
      await app.tap(page.getByRole('button', { name: 'Review order' }));
      await expect(page.getByRole('heading', { level: 1, name: 'Review and sign' })).toBeVisible();
      expect(orderWrites() - p0).toBe(0);
      // TASK-0039 #1: step 2 recorded a penicillin allergy, so amoxicillin needs an override reason before Sign
      const reasons = page.getByRole('radiogroup', { name: /Reason to order despite the allergy/ });
      if (await reasons.isVisible().catch(() => false)) await app.tap(reasons.getByRole('radio', { name: /monitoring/ }));
      await doubleTap(app, page.getByRole('button', { name: 'Sign order' }));
      await expect(page.getByText('Order signed.')).toBeVisible();
      await page.waitForTimeout(800);
      expect(orderWrites() - p0, 'exactly one POST for Sign order (double tap included)').toBe(1);
      await expect
        .poll(async () => {
          const o = await adminJson<{ results: Array<{ uuid: string; display: string }> }>(api, `${REST}/order?patient=${P.uuid}&status=ACTIVE&v=custom:(uuid,display)`);
          amox = o.results.find((x) => /amoxicillin/i.test(x.display));
          return Boolean(amox);
        }, { timeout: 10_000 })
        .toBe(true);
      created({ kind: 'order', id: amox!.uuid });
      row.notes.push(`REST: ${amox!.display}; landed on ${new URL(page.url()).pathname.replace(/.*\/patient\/[^/]+/, '…')}`);
      await app.tap(app.patientNav().getByRole('link', { name: 'Summary' }));
      await page.waitForURL(/\/summary$/);
      // TASK-0036 follow-up: a row's actions (Renew / Change dose / Stop) sit in the "Actions for …" (⋮) sheet
      await freshOrReload(app, row, () => expect(meds.getByRole('button', { name: /^Actions for Amoxicillin/ })).toBeVisible({ timeout: 8_000 }), 'Active medicines after Sign order');
      await shot(page, '05a-med-on-summary', row);
    });
    await step(app, '5b stop medicine from summary', 'none set (measured)', async (row) => {
      const meds = page.getByRole('region', { name: 'Active medicines' });
      const p0 = orderWrites();
      await app.tap(meds.getByRole('button', { name: /^Actions for Amoxicillin/ }).first());
      await app.tap(page.getByRole('dialog').getByRole('button', { name: /^Stop Amoxicillin/ }));
      const dlg = page.getByRole('dialog').filter({ hasText: 'Stop this medicine?' });
      await expect(dlg).toBeVisible();
      await axe(page, 'stop medicine dialog');
      await shot(page, '05b-stop-med', row);
      await dlg.getByLabel('Reason (optional)').fill(`e2e ${TAG}`);
      expect(orderWrites() - p0).toBe(0);
      await doubleTap(app, dlg.getByRole('button', { name: 'Stop medicine' }));
      await expect(dlg).toBeHidden({ timeout: 15_000 });
      await page.waitForTimeout(800);
      expect(orderWrites() - p0, 'one POST to stop (double tap included)').toBe(1);
      await freshOrReload(app, row, () => expect(meds.getByRole('button', { name: /^Actions for Amoxicillin/ })).toHaveCount(0, { timeout: 8_000 }), 'Active medicines after Stop');
      const active = await adminJson<{ results: Array<{ display: string }> }>(api, `${REST}/order?patient=${P.uuid}&status=ACTIVE&v=custom:(display)`);
      expect(active.results.some((x) => /amoxicillin/i.test(x.display)), 'no longer active via REST').toBeFalsy();
      row.notes.push(`after stop the section shows: "${((await meds.textContent()) ?? '').replace(/\s+/g, ' ').slice(0, 120)}"`);
      await shot(page, '05c-med-stopped', row);
    });
  });

  test('6 notes: quick note, Draft with AI (grounded, no write), suggested diagnosis saved only on Save, timeline', async () => {
    const { page, app } = A;
    await summary();
    let quickText = '';
    await step(app, '6a quick note', 'none set (measured)', async (row) => {
      await app.tap(app.patientNav().getByRole('link', { name: 'Notes' }));
      await page.waitForURL(/\/notes$/);
      await app.tap(page.getByRole('button', { name: 'Write note', exact: true }));
      await page.waitForURL(/\/notes\/new$/);
      await app.tap(page.getByRole('radio', { name: 'Quick note' }));
      quickText = `Quick check-in, no new complaints. ${TAG}`;
      await page.getByLabel('Note', { exact: true }).fill(quickText);
      const w0 = app.writes.length;
      await doubleTap(app, page.getByRole('button', { name: 'Save note' }));
      await expect(page.getByText('Note saved.')).toBeVisible();
      await page.waitForURL(/\/notes$/);
      await page.waitForTimeout(800);
      expect(writesSince(app, w0), 'one POST /encounter (double tap included)').toEqual(['POST /ws/rest/v1/encounter']);
      const e = await adminJson<{ results: Array<{ uuid: string }> }>(api, `${REST}/encounter?patient=${P.uuid}&encounterType=${VISIT_NOTE_ENCOUNTER_TYPE}&order=desc&limit=1&v=custom:(uuid)`);
      created({ kind: 'encounter', id: e.results[0].uuid });
      await freshOrReload(app, row, () => expect(page.getByRole('list', { name: 'Recent notes' })).toContainText('Quick check-in', { timeout: 8_000 }), 'Notes list after Save (BUG-0001 notes part)');
      await shot(page, '06a-notes-list', row);
    });
    let aiSubjective = '';
    await step(app, '6b Draft with AI + tick a suggested diagnosis + Save', 'none set (measured)', async (row) => {
      await app.tap(page.getByRole('button', { name: 'Write note', exact: true }));
      await page.waitForURL(/\/notes\/new$/);
      await expect(page.getByRole('radio', { name: 'Clinician note' })).toBeChecked();
      const w0 = app.writes.length;
      const words = 'burning urination 3 days, no fever';
      await app.tap(page.getByLabel('A few words', { exact: true }));
      await page.getByLabel('A few words', { exact: true }).fill(words);
      const resp = page.waitForResponse((r) => r.url().includes('/agenticmrs-ai/v1/chart-assist') && r.request().method() === 'POST', { timeout: 90_000 });
      await app.tap(page.getByRole('button', { name: 'Draft with AI' }));
      const r = await resp;
      const body = (await r.json()) as { engine?: string; provider?: string; draft?: boolean; sections: Record<string, string>; suggestedDiagnoses: Array<{ name: string }>; dropped?: Array<unknown>; latencyMs?: number };
      const sent = JSON.parse(r.request().postData() ?? '{}') as { context?: { medications?: Array<string> } };
      row.notes.push(`chart-assist ${r.status()} engine=${body.engine} draft=${body.draft} ${body.latencyMs} ms; dropped ${body.dropped?.length ?? 0}; suggested: ${body.suggestedDiagnoses.map((d) => d.name).join(' | ')}`);
      expect(r.status()).toBe(200);
      const banner = page.getByRole('status').filter({ hasText: /AI draft/ });
      await expect(banner).toBeVisible();
      await expect(banner).toContainText('Nothing is saved until you tap Save note.');
      const marks = await page.locator('main').getByText('AI draft', { exact: true }).count();
      row.notes.push(`"AI draft" field marks: ${marks}; banner: "${((await banner.textContent()) ?? '').trim().slice(0, 90)}"`);
      expect(marks, 'each AI-filled section marked "AI draft"').toBeGreaterThanOrEqual(3);
      aiSubjective = await page.getByLabel('Subjective', { exact: true }).inputValue();
      expect(aiSubjective.length).toBeGreaterThan(10);
      const draftText = ['Subjective', 'Objective', 'Assessment', 'Clinical reasoning', 'Plan'];
      let all = '';
      for (const l of draftText) {
        all += ` ${await page.getByLabel(l, { exact: true }).inputValue()}`;
      }
      const chartMeds = (sent.context?.medications ?? []).join(' ').toLowerCase();
      const meds = [...new Set((all.match(DRUG_RE) ?? []).map((m) => m.toLowerCase()))].filter((m) => !chartMeds.includes(m));
      row.notes.push(`chart medicines sent: [${sent.context?.medications?.join(', ') ?? ''}]; medicine words in draft not on chart: [${meds.join(', ')}]`);
      expect.soft(meds, 'no medicine in the AI draft beyond the chart').toEqual([]);
      expect(app.writes.length - w0, 'Draft with AI writes nothing').toBe(0);
      await axe(page, 'notes compose (AI draft + suggested diagnoses)');
      await shot(page, '06b-ai-draft', row, true);
      // Suggested diagnoses: tick one coded if any ("Saved as: …"), else the first.
      const group = page.getByRole('group', { name: /Suggested diagnoses/ });
      await expect(group).toBeVisible();
      const boxes = group.getByRole('checkbox');
      const names = await boxes.evaluateAll((bs) => bs.map((b) => b.getAttribute('aria-label') ?? (b as HTMLInputElement).labels?.[0]?.textContent ?? ''));
      let idx = names.findIndex((n) => /Saved as:/.test(n));
      idx = idx < 0 ? 0 : idx;
      const picked = names[idx];
      const pickedName = picked.split(' · ')[0].trim();
      const savedAs = /Saved as: (.+)$/.exec(picked)?.[1]?.trim() ?? pickedName;
      for (const n of names) {
        expect(await boxes.nth(names.indexOf(n)).isChecked(), `"${n}" not pre-ticked`).toBe(false);
      }
      await app.tap(boxes.nth(idx));
      await expect(boxes.nth(idx)).toBeChecked();
      row.notes.push(`ticked "${picked}"`);
      const condBefore = await adminJson<{ results: Array<{ uuid: string }> }>(api, `${REST}/condition?patientUuid=${P.uuid}&v=custom:(uuid)`);
      expect(app.writes.length - w0, 'ticking writes nothing').toBe(0);
      const condMid = await adminJson<{ results: Array<{ uuid: string }> }>(api, `${REST}/condition?patientUuid=${P.uuid}&v=custom:(uuid)`);
      expect(condMid.results.length, 'no condition before Save').toBe(condBefore.results.length);
      await doubleTap(app, page.getByRole('button', { name: 'Save note' }));
      await expect(page.getByText('Note saved.')).toBeVisible({ timeout: 20_000 });
      await page.waitForURL(/\/notes$/);
      await page.waitForTimeout(1000);
      const w = writesSince(app, w0);
      row.notes.push(`writes on Save: ${w.join(', ')}`);
      expect(w[0], 'note first').toBe('POST /ws/rest/v1/encounter');
      expect(w.length, 'note + one condition, no duplicates from a double tap').toBe(2);
      expect(w[1]).toMatch(/Condition|condition/);
      const e = await adminJson<{ results: Array<{ uuid: string; obs: Array<{ display: string }> }> }>(api, `${REST}/encounter?patient=${P.uuid}&encounterType=${VISIT_NOTE_ENCOUNTER_TYPE}&order=desc&limit=1&v=custom:(uuid,obs:(display))`);
      created({ kind: 'encounter', id: e.results[0].uuid });
      const condAfter = await adminJson<{ results: Array<{ uuid: string; display?: string; condition?: { coded?: { display: string }; nonCoded?: string } }> }>(
        api,
        `${REST}/condition?patientUuid=${P.uuid}&v=full`,
      );
      const before = new Set(condBefore.results.map((c) => c.uuid));
      const added = condAfter.results.filter((c) => !before.has(c.uuid));
      for (const c of added) {
        created({ kind: 'condition', id: c.uuid });
      }
      row.notes.push(`REST: new conditions ${added.map((c) => c.condition?.coded?.display ?? c.condition?.nonCoded ?? c.display).join(', ')}`);
      expect(added.length).toBe(1);
      expect((added[0].condition?.coded?.display ?? added[0].condition?.nonCoded ?? added[0].display ?? '').toLowerCase()).toContain(savedAs.toLowerCase().slice(0, 6));
      await freshOrReload(app, row, () => expect(page.getByRole('list', { name: 'Recent notes' }).getByRole('listitem')).toHaveCount(2, { timeout: 8_000 }), 'Notes list after Save (AI note)');
      await app.tap(app.patientNav().getByRole('link', { name: 'Summary' }));
      await freshOrReload(app, row, () => expect(page.getByRole('region', { name: /^Active problems/ })).toContainText(savedAs, { timeout: 8_000 }), 'Active problems after the ticked AI diagnosis');
    });
    await step(app, '6c notes timeline on summary (newest first, tap to read)', 'J3.2 = 1', async (row) => {
      const region = page.getByRole('region', { name: 'Notes' });
      const items = region.getByRole('listitem');
      await expect(items.first()).toBeVisible();
      const texts = (await items.allTextContents()).map((t) => t.replace(/\s+/g, ' ').trim());
      row.notes.push(`timeline: ${texts.map((t) => t.slice(0, 70)).join(' | ')}`);
      const iAi = texts.findIndex((t) => t.includes(aiSubjective.slice(0, 25)) || /Clinician note/.test(t));
      const iQuick = texts.findIndex((t) => t.includes('Quick check-in'));
      expect(iQuick, 'quick note listed').toBeGreaterThanOrEqual(0);
      expect(iAi, 'AI note listed').toBeGreaterThanOrEqual(0);
      expect(iAi, 'newest (AI note) before the older quick note').toBeLessThan(iQuick);
      app.resetTaps();
      await app.tap(region.getByRole('button', { name: /^Read note from/ }).first());
      const dlg = page.getByRole('dialog');
      await expect(dlg).toBeVisible();
      await axe(page, 'note reader (summary timeline)');
      await shot(page, '06c-note-reader', row);
      expect(app.taps).toBe(1);
      await app.page.keyboard.press('Escape');
    });
  });

  test('7 records: PNG from summary, PDF from a note, .txt refused', async () => {
    const { page, app } = A;
    await summary();
    await step(app, '7a records from summary: .txt refused, PNG uploaded', 'none set (measured)', async (row) => {
      const region = page.getByRole('region', { name: /^Records/ });
      const n0 = Number(/\((\d+)\)/.exec((await region.getByRole('heading', { level: 2 }).textContent()) ?? '')?.[1] ?? '0');
      const w0 = app.writes.length;
      await app.tap(region.getByRole('button', { name: 'Add record' }));
      const dlg = page.getByRole('dialog', { name: 'Add scanned record or photo' });
      await expect(dlg).toBeVisible();
      await axe(page, 'records sheet');
      await page.getByTestId('attach-file').setInputFiles({ name: 'e2e-synthetic.txt', mimeType: 'text/plain', buffer: Buffer.from('synthetic e2e text, not allowed') });
      await expect(dlg.getByText('Only photos (JPG, PNG) and PDF files can be added.')).toBeVisible();
      await expect(dlg.getByRole('button', { name: 'Upload' })).toBeDisabled();
      expect(app.writes.length - w0, '.txt: nothing uploaded').toBe(0);
      await shot(page, '07a-records-txt-refused', row);
      // Error state: a corrupt PNG passes the client type check; the server refuses it and the sheet keeps the entry.
      await page.getByTestId('attach-file').setInputFiles({ name: 'e2e-corrupt.png', mimeType: 'image/png', buffer: PNG_CORRUPT });
      await dlg.getByLabel('Description').fill(`Synthetic corrupt image ${TAG}`);
      const wc = app.writes.length;
      await app.tap(dlg.getByRole('button', { name: 'Upload' }));
      await expect(dlg.getByText('Not uploaded. The file could not be read. Save it again as a JPG, PNG or PDF, then try again.')).toBeVisible({ timeout: 20_000 });
      row.notes.push(`corrupt PNG: ${writesSince(app, wc).join(', ')} -> "Not uploaded…" shown, sheet stays open`);
      await shot(page, '07a2-records-corrupt-refused', row);
      await page.getByTestId('attach-file').setInputFiles({ name: 'e2e-synthetic.png', mimeType: 'image/png', buffer: PNG });
      await dlg.getByLabel('Description').fill(`Synthetic test image ${TAG}`);
      const wOk = app.writes.length;
      await doubleTap(app, dlg.getByRole('button', { name: 'Upload' }));
      await expect(page.getByText('Record added to the patient.')).toBeVisible({ timeout: 20_000 });
      await page.waitForTimeout(800);
      const w = writesSince(app, wOk);
      row.notes.push(`writes: ${w.join(', ')}`);
      expect(w, 'one POST per Upload (double tap included)').toEqual(['POST /ws/rest/v1/attachment']);
      const at = await adminJson<{ results: Array<{ uuid: string; comment?: string; filename?: string; bytesContentFamily?: string }> }>(api, `${REST}/attachment?patient=${P.uuid}&includeEncounterless=true&v=full`);
      const mine = at.results.find((a) => (a.comment ?? '').includes(TAG) && /image/i.test(a.bytesContentFamily ?? 'image'));
      expect(mine, 'PNG attachment via REST').toBeTruthy();
      created({ kind: 'attachment', id: mine!.uuid });
      await freshOrReload(app, row, () => expect(region.getByRole('heading', { level: 2 })).toHaveText(new RegExp(`\\(${n0 + 1}\\)`), { timeout: 8_000 }), 'Records count after upload');
      await shot(page, '07b-records-png', row);
    });
    await step(app, '7b record (PDF) from the note compose screen', 'none set (measured)', async (row) => {
      await app.goto(`/patient/${P.uuid}/notes/new`);
      app.resetTaps();
      const w0 = app.writes.length;
      await app.tap(page.getByRole('main').getByRole('button', { name: 'Add record' }));
      const dlg = page.getByRole('dialog', { name: 'Add scanned record or photo' });
      await expect(dlg).toBeVisible();
      await page.getByTestId('attach-file').setInputFiles({ name: 'e2e-synthetic.pdf', mimeType: 'application/pdf', buffer: pdf('Synthetic e2e referral letter') });
      await dlg.getByLabel('Description').fill(`Synthetic test PDF ${TAG}`);
      await doubleTap(app, dlg.getByRole('button', { name: 'Upload' }));
      await expect(page.getByText('Record added to the patient.')).toBeVisible({ timeout: 20_000 });
      await page.waitForTimeout(800);
      const w = writesSince(app, w0);
      row.notes.push(`writes: ${w.join(', ')}`);
      expect(w).toEqual(['POST /ws/rest/v1/attachment']);
      const at = await adminJson<{ results: Array<{ uuid: string; comment?: string }> }>(api, `${REST}/attachment?patient=${P.uuid}&includeEncounterless=true&v=full`);
      const mine = at.results.find((a) => (a.comment ?? '').includes(`Synthetic test PDF ${TAG}`));
      expect(mine, 'PDF attachment via REST').toBeTruthy();
      created({ kind: 'attachment', id: mine!.uuid });
      await freshOrReload(app, row, () => expect(page.getByRole('list', { name: 'Records' }).getByRole('button', { name: /Synthetic test PDF/ }) /* TASK-0041 #9: in-app viewer, no link */).toBeVisible({ timeout: 8_000 }), 'Records card in the note after upload');
      await shot(page, '07c-note-record-pdf', row);
      // Leave without saving a note: Cancel (and Discard if asked). The upload stays; no encounter is written.
      const n = app.writes.length;
      await app.tap(page.getByRole('button', { name: 'Cancel', exact: true }).last());
      const discard = page.getByRole('button', { name: 'Discard' });
      if (await discard.isVisible({ timeout: 1500 }).catch(() => false)) {
        await app.tap(discard);
      }
      expect(app.writes.length - n, 'Cancel writes nothing').toBe(0);
    });
  });

  test('8 dictation: synthetic clip via fake microphone lands in the box', async ({ playwright }) => {
    const wav = path.join(OUT, 'dictation-synthetic.wav');
    const words = 'Patient reports burning on urination for three days. No fever. Plan urine culture.';
    fs.mkdirSync(OUT, { recursive: true });
    let tts = '';
    try {
      tts = execFileSync('python3', ['-I', path.join(__dirname, '..', 'tools', 'tts_wav.py'), wav, words], { encoding: 'utf8' }).trim();
    } catch (e) {
      test.skip(true, `no TTS (libespeak-ng) for the synthetic clip: ${(e as Error).message.split('\n')[0]}`);
    }
    const browser = await playwright.chromium.launch({
      args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${wav}%noloop`],
    });
    const D = await phone(browser, { mic: true });
    try {
      await step(D.app, '8 dictate into "A few words"', 'none set (measured)', async (row) => {
        row.notes.push(`clip: espeak-ng ${tts}: "${words}"`);
        await D.app.goto(`/patient/${P.uuid}/notes/new`);
        D.app.resetTaps();
        const w0 = D.app.writes.length;
        const box = D.page.getByLabel('A few words', { exact: true });
        await D.app.tap(D.page.getByRole('button', { name: 'Dictate into A few words' }));
        await expect(D.page.getByText(/^Recording \d+:\d\d of 1:50\. Speak, then tap Stop\.$/)).toBeVisible();
        await axe(D.page, 'notes compose (recording)');
        await shot(D.page, '08a-recording', row);
        await D.page.waitForTimeout(7500);
        const resp = D.page.waitForResponse((r) => r.url().includes('/agenticmrs-ai/v1/transcribe'), { timeout: 60_000 });
        await D.app.tap(D.page.getByRole('button', { name: /^Stop dictation/ }));
        const r = await resp;
        const sentWav = r.request().postDataBuffer();
        if (sentWav) {
          fs.writeFileSync(path.join(OUT, 'dictation-from-browser.wav'), sentWav);
        }
        const body = (await r.json().catch(() => ({}))) as { text?: string; model?: string; local?: boolean; audioSeconds?: number; latencyMs?: number };
        if (/\[[A-Za-z ]+\]/.test(body.text ?? '')) {
          row.notes.push(`transcript contains a bracketed placeholder that was not spoken: ${(body.text ?? '').match(/\[[A-Za-z ]+\]/g)?.join(', ')}`);
        }
        expect.soft(body.text ?? '', 'transcript adds nothing that was not spoken (no [placeholders])').not.toMatch(/\[[A-Za-z ]+\]/);
        row.notes.push(`transcribe ${r.status()} model=${body.model} local=${body.local} audio ${body.audioSeconds}s ${body.latencyMs} ms content-type=${r.request().headers()['content-type']}: "${body.text}"`);
        expect(r.status()).toBe(200);
        expect(body.local, 'speech-to-text is local').toBe(true);
        await expect(box).toHaveValue(/urin|fever|culture/i, { timeout: 15_000 });
        row.notes.push(`box: "${await box.inputValue()}"`);
        await shot(D.page, '08b-dictated', row);
        expect(D.app.writes.length - w0, 'dictation writes nothing to the chart').toBe(0);
      });
    } finally {
      await D.ctx.close();
      await browser.close();
    }
  });

  test('9 vitals+: groups, glucose unit, I/O balance, GCS, CIWA-Ar, range block, one encounter, summary tiles', async ({ browser }) => {
    const ward = await locationWithoutPreset(api);
    // At the preset location (Outpatient Clinic) only the preset groups show.
    await A.app.goto(`/patient/${P.uuid}/vitals`);
    const presetGroups = await A.page.getByRole('main').getByRole('heading', { level: 2 }).allTextContents();
    const V = await phone(browser, { location: ward.uuid });
    try {
      await V.app.goto(`/patient/${P.uuid}/summary`);
      const { page, app } = V;
      app.resetTaps();
      const glucoseF = kbField('glucose');
      const gcs = kbScore('gcs');
      const ciwa = kbScore('ciwa');
      const gcsPick = { gcsEye: 3, gcsVerbal: 4, gcsMotor: 5 };
      const ciwaPick = [1, 2, 1, 1, 1, 0, 0, 0, 2, 0];
      const gcsTotal = 12;
      const ciwaTotal = ciwaPick.reduce((a, b) => a + b, 0);
      let encUuid = '';
      await step(app, '9a vitals+ entry and Save', 'J4 2 + 1/group opened + 1/score item + 1/choice', async (row) => {
        row.notes.push(`groups at ${LOCATION === '44c3efb0-2583-4c80-a79e-1f756a03c0a1' ? 'Outpatient Clinic' : 'session'} (preset): ${presetGroups.join(', ')}; journey at ${ward.display} (no preset)`);
        await app.tap(app.patientNav().getByRole('link', { name: 'Vitals' }));
        await expect(page.getByRole('heading', { level: 1, name: 'Record vitals' })).toBeVisible();
        const main = page.getByRole('main');
        // groups this journey uses: glucose, I/O, GCS (own section since TASK-0030), mental status, CIWA-Ar = 5
        const GROUPS_USED = 5;
        const open = async (label: string) => {
          const b = main.getByRole('button', { name: label, exact: true });
          if ((await b.getAttribute('aria-expanded')) !== 'true') {
            await app.tap(b);
          }
          await expect(b).toHaveAttribute('aria-expanded', 'true');
        };
        let choices = 0;
        await page.getByLabel('Pulse, bpm').fill('88');
        // Glucose: mg/dL -> mmol/L switch, out-of-range value first.
        await open(kbGroup('glucose').label);
        const g = main.getByRole('region', { name: kbGroup('glucose').label });
        await g.getByLabel(`${glucoseF.label}, mg/dL`).fill('110');
        await app.tap(g.getByRole('radiogroup', { name: `Unit for ${glucoseF.label}` }).getByRole('radio', { name: 'mmol/L' }));
        choices++;
        const gBox = g.getByLabel(`${glucoseF.label}, mmol/L`);
        await expect(gBox).toBeVisible();
        row.notes.push(`unit switch mg/dL -> mmol/L: field now "${await gBox.inputValue()}" (spec: no conversion)`);
        const mmol = glucoseF.unitOptions!.find((u) => u.unit === 'mmol/L')!;
        await gBox.fill(String(mmol.max + 5));
        await app.tap(g.getByRole('radio', { name: 'Fasting' }));
        choices++;
        // Intake & output with steppers.
        await open(kbGroup('intakeOutput').label);
        const io = main.getByRole('region', { name: kbGroup('intakeOutput').label });
        await io.getByLabel('Oral, mL').fill('500');
        const plusIv = io.getByRole('button', { name: /^More IV fluids, plus/ });
        await app.tap(plusIv);
        await app.tap(plusIv);
        await expect(io.getByLabel('IV fluids, mL')).toHaveValue('100');
        await io.getByLabel('Urine, mL').fill('300');
        const ioStatus = io.getByRole('status');
        await expect(ioStatus).toContainText(/In \d+ · Out \d+ · Balance [+−-]?\d+/);
        const ioText = ((await ioStatus.textContent()) ?? '').replace(/\s+/g, ' ');
        const m = /In (\d+) · Out (\d+) · Balance ([+−-]?\d+)/.exec(ioText)!;
        m[3] = m[3].replace('−', '-').replace('+', '');
        row.notes.push(`I/O: "${ioText}"`);
        expect(Number(m[3]), 'balance = in - out').toBe(Number(m[1]) - Number(m[2]));
        expect(Number(m[1])).toBeGreaterThanOrEqual(600);
        expect(Number(m[2])).toBeGreaterThanOrEqual(300);
        // GCS (TASK-0030: its own section) E/V/M, then Mental status: AVPU + oriented.
        await open(kbGroup('gcs').label);
        const gcsRegion = main.getByRole('region', { name: kbGroup('gcs').label });
        for (const [id, v] of Object.entries(gcsPick)) {
          const f = kbField(id);
          await app.tap(gcsRegion.getByRole('radiogroup', { name: f.label }).getByRole('radio', { name: new RegExp(`^${v}(,|$)`) }));
        }
        await open(kbGroup('mentalStatus').label);
        const ms = main.getByRole('region', { name: kbGroup('mentalStatus').label });
        await app.tap(ms.getByRole('radiogroup', { name: 'AVPU' }).getByRole('radio', { name: 'Voice' }));
        await app.tap(ms.getByRole('radiogroup', { name: 'Oriented to person' }).getByRole('radio', { name: 'Yes' }));
        choices += 2;
        const gBand = bandOf(gcs, gcsTotal);
        const msStatus = gcsRegion.getByRole('status');
        await expect(msStatus).toContainText(String(gcsTotal));
        await expect(gcsRegion).toContainText(gBand.label);
        row.notes.push(`GCS: "${((await msStatus.textContent()) ?? '').trim()}" band ${gBand.label} (KB ${gBand.min}-${gBand.max})`);
        // CIWA-Ar: 10 items.
        await open(kbGroup('ciwa').label);
        const cw = main.getByRole('region', { name: kbGroup('ciwa').label });
        const cwStatus = cw.getByRole('status');
        for (const [i, id] of ciwa.items.entries()) {
          await app.tap(cw.getByRole('radiogroup', { name: kbField(id).label }).getByRole('radio', { name: new RegExp(`^${ciwaPick[i]}(,|$)`) }));
          if (i === 4) {
            await expect(cwStatus).toContainText('5 of 10 scored');
          }
        }
        const cBand = bandOf(ciwa, ciwaTotal);
        await expect(cwStatus).toContainText(String(ciwaTotal));
        await expect(cw).toContainText(cBand.label);
        row.notes.push(`CIWA-Ar: "${((await cwStatus.textContent()) ?? '').trim()}" band ${cBand.label} (KB ${cBand.min}-${cBand.max})`);
        await axe(page, 'vitals+ (all groups open, at a ward)');
        await shot(page, '09a-vitals-plus', row, true);
        // Out-of-range glucose blocks Save.
        const w0 = app.writes.length;
        await app.tap(page.getByRole('button', { name: 'Save vitals' }));
        await expect(page.getByText(/can't be right/).first()).toBeVisible();
        const blockMsg = ((await page.getByText(/can't be right/).first().textContent()) ?? '').trim();
        row.notes.push(`range block: "${blockMsg}"`);
        expect.soft(blockMsg, 'range message has no literal HTML entities (e.g. &#x2F; for "/")').not.toMatch(/&(#x2F|lt|gt|amp|#39);/);
        await axe(page, 'vitals+ (range error shown)');
        await page.waitForTimeout(500);
        expect(app.writes.length - w0, 'out-of-range value blocks Save').toBe(0);
        await shot(page, '09b-vitals-range-block', row);
        await gBox.fill('6.1');
        await doubleTap(app, page.getByRole('button', { name: 'Save vitals' }));
        const confirm = page.getByRole('button', { name: 'Values checked, save' });
        if (await confirm.first().isVisible({ timeout: 1500 }).catch(() => false)) {
          row.notes.push('critical-value confirm shown (unexpected for these values)');
          await app.tap(confirm.first());
        }
        await expect(page.getByText(/^Vitals saved( at \d{1,2}:\d{2})?\.$/).first()).toBeVisible({ timeout: 20_000 });
        await page.waitForTimeout(800);
        const w = writesSince(app, w0);
        row.notes.push(`writes: ${w.join(', ')}`);
        expect(w, 'one POST /encounter (double tap included)').toEqual(['POST /ws/rest/v1/encounter']);
        const budget = 2 + GROUPS_USED + (Object.keys(gcsPick).length + ciwa.items.length) + choices + 2 /* IV steppers */ + 1; /* blocked Save retry */
        row.budget = `${budget} (2 J4 + ${GROUPS_USED} groups + ${Object.keys(gcsPick).length + ciwa.items.length} score items + ${choices} choices + 2 steppers + 1 blocked Save)`;
        expect(app.taps, 'tap budget').toBeLessThanOrEqual(budget);
        const e = await adminJson<{ results: Array<{ uuid: string }> }>(api, `${REST}/encounter?patient=${P.uuid}&encounterType=${VITALS_ENCOUNTER_TYPE}&order=desc&limit=1&v=custom:(uuid)`);
        encUuid = e.results[0].uuid;
        created({ kind: 'encounter', id: encUuid });
      });
      await step(app, '9b REST: one encounter with obs groups', undefined, async (row) => {
        type Obs = { uuid: string; concept: { uuid: string; display: string }; value: unknown; groupMembers?: Array<Obs> | null };
        const enc = await adminJson<{ uuid: string; location?: { display: string }; encounterType: { display: string }; obs: Array<Obs> }>(
          api,
          `${REST}/encounter/${encUuid}?v=custom:(uuid,location:(display),encounterType:(display),obs:(uuid,concept:(uuid,display),value,groupMembers:(uuid,concept:(uuid,display),value)))`,
        );
        const top = enc.obs.filter((o) => !enc.obs.some((p) => p.groupMembers?.some((g) => g.uuid === o.uuid)));
        const groupOf = (c: string) => top.find((o) => o.concept.uuid === c);
        const val = (o: Obs | undefined) => (o ? (typeof o.value === 'object' && o.value ? (o.value as { display: string }).display : o.value) : undefined);
        const members = (c: string) => groupOf(c)?.groupMembers ?? [];
        row.notes.push(`encounter ${enc.encounterType.display} at ${enc.location?.display}: ${top.length} top-level obs: ${top.map((o) => `${o.concept.display}${o.groupMembers?.length ? `[${o.groupMembers.length}]` : `=${val(o)}`}`).join('; ')}`);
        const gPanel = members(kbGroup('glucose').groupConcept!);
        const mmolConcept = glucoseF.unitOptions!.find((u) => u.unit === 'mmol/L')!.concept;
        expect(gPanel.find((o) => o.concept.uuid === mmolConcept)?.value, 'glucose 6.1 mmol/L in the glucose panel').toBe(6.1);
        const gcsMembers = members(gcs.groupConcept);
        expect(gcsMembers.find((o) => o.concept.uuid === gcs.totalConcept)?.value ?? groupOf(gcs.totalConcept)?.value, 'GCS total').toBe(gcsTotal);
        for (const id of gcs.items) {
          expect(gcsMembers.some((o) => o.concept.uuid === kbField(id).concept), `GCS item ${id} in the group`).toBeTruthy();
        }
        const cMembers = members(ciwa.groupConcept);
        expect(cMembers.find((o) => o.concept.uuid === ciwa.totalConcept)?.value ?? groupOf(ciwa.totalConcept)?.value, 'CIWA-Ar total').toBe(ciwaTotal);
        expect(cMembers.filter((o) => ciwa.items.some((id) => kbField(id).concept === o.concept.uuid)).length, 'CIWA-Ar 10 items').toBe(10);
        expect(groupOf(kbField('oralIntake').concept!)?.value ?? null).toBe(500);
        expect(groupOf(kbField('ivIntake').concept!)?.value ?? null).toBe(100);
        expect(groupOf(kbField('urineOutput').concept!)?.value ?? null).toBe(300);
      });
      await step(app, '9c summary tiles show the new values (no reload)', 'J3.1 = 0', async (row) => {
        if (!/\/summary$/.test(page.url())) {
          row.notes.push(`after Save the app is on ${new URL(page.url()).pathname.replace(/.*\/patient\/[^/]+/, '…')}; tapping Summary`);
          // TASK-0041 #6: a queued patient stays on the "Vitals saved" screen (no patient tab bar); its Back opens the summary
          if (/\/vitals$/.test(page.url())) await app.tap(page.getByRole('button', { name: 'Back to summary' }).or(page.getByRole('link', { name: 'Back to summary' })).first());
          else await app.tap(app.patientNav().getByRole('link', { name: 'Summary' }));
        }
        const tiles = page.getByTestId('flowsheet-tiles');
        await freshOrReload(app, row, () => expect(tiles).toContainText('6.1', { timeout: 8_000 }), 'Summary flowsheet tiles after Save vitals');
        const labels = await tiles.locator('[aria-label]').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') ?? ''));
        row.notes.push(`tiles: ${labels.join(' | ') || ((await tiles.textContent()) ?? '').replace(/\s+/g, ' ')}`);
        const text = `${labels.join(' ')} ${(await tiles.textContent()) ?? ''}`;
        expect.soft(text).toMatch(/6\.1/);
        expect.soft(text).toMatch(/I\/O 24 h/);
        expect.soft(text).toContain(bandOf(gcs, gcsTotal).label);
        expect.soft(text).toContain(String(ciwaTotal));
        expect.soft(text).toContain(bandOf(ciwa, ciwaTotal).label);
        await axe(page, 'summary with flowsheet tiles');
        await shot(page, '09c-summary-tiles', row, true);
      });
    } finally {
      await V.ctx.close();
    }
  });

  test('10 a11y: zero serious/critical WCAG 2.2 AA violations on the journey screens', async () => {
    const serious = logged<{ screen: string; violations: Array<{ id: string; impact: string | null; nodes: number; target: string }> }>('a11y').flatMap((s) =>
      s.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${s.screen}: ${v.id} (${v.impact}, ${v.nodes}) ${v.target}`),
    );
    log('step', { step: '10 axe (journey screens)', result: serious.length ? 'fail' : 'pass', taps: 0, notes: serious, shots: [] });
    expect(serious).toEqual([]);
  });
});

/** Spot checks at 360x800 light/dark and 390x844 dark: sheets + screens render, no overflow, bottom bar targets, axe. No writes. */
test.describe('clinician charting spot-check @clinician-charting', () => {
  test('render, no overflow, targets, axe', async ({ browser, playwright }, info) => {
    test.skip(!SPOT.includes(info.project.name), 'spot checks only');
    try {
      personaPassword();
    } catch {
      test.skip(true, 'clinician users not seeded');
    }
    const api = await playwright.request.newContext({ extraHTTPHeaders: { Authorization: basic('admin', 'Admin123'), Accept: 'application/json' } });
    const p = await resolvePatient(api);
    const ward = await locationWithoutPreset(api);
    await api.dispose();
    const vp = info.project.use.viewport!;
    const theme = (info.project.metadata as { theme: string }).theme;
    const S = await phone(browser, { w: vp.width, h: vp.height, dark: theme === 'dark', location: ward.uuid });
    const found: Array<string> = [];
    const check = async (name: string) => {
      await S.page.waitForTimeout(800);
      const overflow = await S.page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      if (overflow > 1) {
        found.push(`${name}: horizontal overflow ${overflow}px`);
      }
      const file = path.join(OUT, `spot-${info.project.name}-${name.replace(/\W+/g, '-')}.png`);
      fs.mkdirSync(OUT, { recursive: true });
      await S.page.screenshot({ path: file, fullPage: true });
      const v = await axe(S.page, name, theme, `${vp.width}x${vp.height}`);
      for (const x of v) {
        found.push(`${name}: ${x.id} (${x.impact}, ${x.nodes}) ${x.target}`);
      }
    };
    try {
      await S.app.goto(`/patient/${p.uuid}/summary`);
      for (const i of await bottomBarCheck(S.page)) {
        if (Math.min(i.w, i.h) < 44 || i.clipped || i.right > vp.width) {
          found.push(`bottom bar: ${i.name} ${i.w}x${i.h}${i.clipped ? ' clipped' : ''} right=${i.right}`);
        }
      }
      await check('summary');
      const sheets: Array<[string, string, RegExp | string]> = [
        ['allergy sheet', 'Add allergy', /^(Record|Add allergy)/],
        ['diagnoses sheet', 'Add diagnoses', 'Add diagnoses'],
        ['immunization sheet', 'Add immunization', 'Add immunization'],
        ['records sheet', 'Add scanned record or photo', 'Add record'],
      ];
      for (const [name, title, btn] of sheets) {
        await S.page.getByRole('main').getByRole('button', { name: btn }).first().click();
        const dlg = S.page.getByRole('dialog', { name: title });
        await expect(dlg).toBeVisible();
        await check(name);
        await dlg.getByRole('button', { name: 'Close' }).click();
        await expect(dlg).toBeHidden();
      }
      await S.app.goto(`/patient/${p.uuid}/notes/new`);
      await check('notes compose (AI panel)');
      await S.app.goto(`/patient/${p.uuid}/vitals`);
      for (const g of ['glucose', 'intakeOutput', 'gcs', 'mentalStatus', 'ciwa']) {
        const b = S.page.getByRole('main').getByRole('button', { name: kbGroup(g).label, exact: true });
        if ((await b.getAttribute('aria-expanded')) !== 'true') {
          await b.click();
        }
      }
      await check('vitals+ (all groups open)');
      expect(S.app.writes, 'spot checks write nothing').toEqual([]);
    } finally {
      fs.writeFileSync(path.join(OUT, `spot-${info.project.name}.json`), JSON.stringify(found, null, 2));
      await S.ctx.close();
    }
    expect(found.filter((f) => /overflow|bottom bar|\((serious|critical)/.test(f))).toEqual([]);
  });
});
