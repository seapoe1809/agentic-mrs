/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * ui-tester, independent verification round 3 (bundle live 2026-12-16T01:53Z): BUG-0068 (second fix: single-spa
 * before-routing-event + exitForm), BUG-0073 (offline banner under the fixed patient banner), BUG-0074 (हिन्दी lang +
 * Hindi unit words), BUG-0065 consent sheet "recorded by" (labtech Done row: ui-tester-t45-t46.spec.ts live test on a
 * fresh patient), TASK-0049 early safety reads probe (navigator.connection under slow-3G emulation).
 *
 * READ-ONLY: every REST/FHIR write is answered in the browser (500, or a MOCKED 201 for the "after Save" history
 * checks) and recorded, never sent. All four projects (360x800 + 390x844, light + dark). Synthetic patients only.
 */
import * as fs from 'fs';
import * as path from 'path';
import { ARTIFACTS, AxeBuilder, REST, expect, signIn, test, type Page } from '../fixtures';

const L = { uuid: '04719978-b3c0-4520-ace1-7976fb167e42', name: 'Shamika26 Nikolaus26' };
const K = { uuid: 'c6f58bbd-cf47-4cc6-a47b-05e5c20c8d3a', name: 'Test Scenario-Child' };
const C10 = { uuid: 'aebf64b8-5f89-44f4-bf5d-d8ff5d742d22', name: 'Abel832 Leonel449 Streich926' };
const GIGI = { uuid: 'fa48f468-eb4e-475a-80db-7678adc2e2c7', name: 'Gigi364 Wisozk929' };
const MAIN = 'phone-390x844-light';
const SPA_PATH = '/openmrs/spa/agenticmrs';
const OUT = path.join(ARTIFACTS, 'ut-verify3');

test.use({ serviceWorkers: 'block' });

const note = (k: string, v: unknown) => console.log(`UTV3 ${k} ${typeof v === 'string' ? v : JSON.stringify(v)}`);
const record = (row: Record<string, unknown>) => {
  fs.mkdirSync(OUT, { recursive: true });
  fs.appendFileSync(path.join(OUT, 'results.jsonl'), JSON.stringify({ at: new Date().toISOString(), ...row }) + '\n');
};
async function axe(page: Page, what: string, project: string) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  const bad = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  const ids = bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`);
  record({ kind: 'axe', what, project, serious: ids });
  if (ids.length) note(`axe-${what}-${project}`, ids);
  return ids;
}
async function shot(page: Page, name: string, project: string) {
  const file = path.join(OUT, 'screens', `${name}-${project.replace('phone-', '')}.png`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await page.screenshot({ path: file });
  return file;
}
async function settle(page: Page, ms = 900) {
  await page.locator('main').first().waitFor();
  await page.waitForLoadState('networkidle').catch(() => undefined);
  await page.waitForTimeout(ms);
}
const go = async (page: Page, p: string) => {
  await page.goto(`spa/agenticmrs${p}`);
  await settle(page);
};
/** In-app navigation the way react-router's navigate() pushes (state carries idx), no document load. */
const spaNav = async (page: Page, p: string) => {
  await page.evaluate((u) => {
    const idx = ((window.history.state as { idx?: number } | null)?.idx ?? 0) + 1;
    window.history.pushState({ usr: null, key: Math.random().toString(36).slice(2, 10), idx }, '', u);
    window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
  }, `${SPA_PATH}${p}`);
  await page.waitForTimeout(400);
};
const hist = (page: Page) => page.evaluate(() => ({ len: window.history.length, idx: (window.history.state as { idx?: number } | null)?.idx ?? null }));
const here = (page: Page) => page.url().replace(/^.*agenticmrs/, '').replace(L.uuid, 'L').replace(C10.uuid, 'C10');
const small = (page: Page, sel: string) =>
  page.evaluate((s) => {
    const out: Array<string> = [];
    document.querySelectorAll<HTMLElement>(s).forEach((root) =>
      root.querySelectorAll<HTMLElement>('button, a[href], [role=radio], [role=switch]').forEach((e) => {
        const r = e.getBoundingClientRect();
        if (!r.width || !e.offsetParent) return;
        const after = getComputedStyle(e, '::after');
        const hit = after.position === 'absolute' && after.content !== 'none' ? parseFloat(after.height) || 0 : 0;
        if (Math.max(r.height, hit) < 47.5) out.push(`${e.tagName} "${(e.getAttribute('aria-label') ?? e.textContent ?? '').trim().slice(0, 40)}" h=${Math.round(r.height)}`);
      }),
    );
    return out;
  }, sel);
const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);

type Sent = { method: string; url: string };
async function holdWrites(page: Page, mockOk = false): Promise<Array<Sent>> {
  const sent: Array<Sent> = [];
  await page.route(/\/ws\/(rest|fhir2)\//, async (route) => {
    const r = route.request();
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(r.method()) || /\/session(\?|$)|\/appointments\/search|\/conceptreferences/.test(r.url())) return route.fallback();
    sent.push({ method: r.method(), url: r.url().replace(/^.*\/ws\//, '/ws/') });
    if (mockOk) {
      const fhir = /\/fhir2\//.test(r.url());
      let body: Record<string, unknown> = { uuid: '00000000-0000-4000-8000-0000000e2e01', display: 'e2e mock' };
      try {
        const req = JSON.parse(r.postData() ?? '{}');
        body = fhir ? { ...req, id: '00000000-0000-4000-8000-0000000e2e01' } : { ...req, ...body };
      } catch {
        /* keep */
      }
      return route.fulfill({ status: 201, contentType: fhir ? 'application/fhir+json' : 'application/json', body: JSON.stringify(body) });
    }
    return route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":{"message":"e2e: not sent"}}' });
  });
  return sent;
}
async function cancelStartVisit(page: Page) {
  const sv = page.getByRole('dialog', { name: /Start a visit/ });
  await page.waitForTimeout(800);
  if (await sv.isVisible().catch(() => false)) await sv.getByRole('button', { name: 'Cancel' }).click();
}

type FormCase = {
  name: 'note' | 'vitals' | 'order';
  origin: string;
  form: string;
  sheet: string;
  chevron: string;
  ready: (page: Page) => Promise<void>;
  type: (page: Page) => Promise<void>;
  value: (page: Page) => Promise<string>;
  want: string;
};
const CASES: Array<FormCase> = [
  {
    name: 'note',
    origin: `/patient/${L.uuid}/notes`,
    form: `/patient/${L.uuid}/notes/new`,
    sheet: 'Discard this note?',
    chevron: 'Back to notes',
    ready: async (page) => expect(page.getByLabel('Subjective', { exact: true })).toBeVisible({ timeout: 20_000 }),
    type: async (page) => page.getByLabel('Subjective', { exact: true }).fill('e2e system-back text, never saved'),
    value: async (page) => page.getByLabel('Subjective', { exact: true }).inputValue({ timeout: 2000 }).catch(() => '<gone>'),
    want: 'e2e system-back text, never saved',
  },
  {
    name: 'vitals',
    origin: `/patient/${L.uuid}/summary`,
    form: `/patient/${L.uuid}/vitals`,
    sheet: 'Discard these vitals?',
    chevron: 'Back to summary',
    ready: async (page) => expect(page.getByLabel(/^Pulse/)).toBeVisible({ timeout: 20_000 }),
    type: async (page) => page.getByLabel(/^Pulse/).fill('72'),
    value: async (page) => page.getByLabel(/^Pulse/).inputValue({ timeout: 2000 }).catch(() => '<gone>'),
    want: '72',
  },
  {
    name: 'order',
    origin: `/patient/${C10.uuid}/orders`,
    form: `/patient/${C10.uuid}/orders/new`,
    sheet: 'Discard this order?',
    chevron: 'Back to orders',
    ready: async (page) => expect(page.getByRole('radiogroup', { name: 'What to order' })).toBeVisible({ timeout: 20_000 }),
    type: async (page) => {
      await page.getByRole('radiogroup', { name: 'What to order' }).getByRole('radio', { name: 'Meds' }).click();
      await page.getByLabel('Search medicines').fill('paracetamol');
      const list = page.getByRole('radiogroup', { name: 'Matching medicines' });
      await expect(list.getByRole('radio').first()).toBeVisible({ timeout: 20_000 });
      await list.getByRole('radio').filter({ hasText: /Paracetamol 500/ }).first().click();
      await page.getByLabel('Dose', { exact: true }).fill('250');
    },
    value: async (page) => page.getByLabel('Dose', { exact: true }).inputValue({ timeout: 2000 }).catch(() => '<gone>'),
    want: '250',
  },
];

// =================================================================================================================
test.describe('ui-tester verify3 BUG-0068 system back @uitester @verify3', () => {
  for (const c of CASES) {
    test(`BUG-0068 ${c.name}: system back typed -> sheet, text kept; Keep editing; second Back; Discard; empty leaves; forward/back no trap`, async ({ page }, info) => {
      test.setTimeout(240_000);
      const pj = info.project.name;
      const sent = await holdWrites(page);
      const dialogs: Array<string> = [];
      page.on('dialog', (d) => {
        dialogs.push(d.type());
        void d.dismiss();
      });
      const dlg = page.getByRole('dialog', { name: c.sheet });
      const row: Record<string, unknown> = { case: c.name, project: pj };
      // start on Today so there is a screen before the origin (no about:blank)
      await go(page, '/today');
      await spaNav(page, c.origin);
      await settle(page, 600);
      const hO = await hist(page);
      // 1. nothing typed: Back leaves at once; Forward returns to an empty form; Back leaves; Back -> Today
      await spaNav(page, c.form);
      await c.ready(page);
      await cancelStartVisit(page);
      await page.goBack({ timeout: 5000 }).catch(() => undefined);
      await page.waitForTimeout(1200);
      row.empty = { url: here(page), sheet: await dlg.isVisible().catch(() => false), h: await hist(page) };
      expect.soft(page.url(), 'nothing typed -> Back leaves at once').toMatch(new RegExp(`${c.origin}$`));
      expect.soft(await dlg.isVisible().catch(() => false)).toBe(false);
      await page.goForward({ timeout: 5000 }).catch(() => undefined);
      await page.waitForTimeout(1200);
      row.emptyFwd = { url: here(page), h: await hist(page) };
      expect.soft(page.url(), 'Forward returns to the form').toContain(c.form);
      await c.ready(page);
      await cancelStartVisit(page);
      // 2. typed: Back asks, text + URL + history kept
      await c.type(page);
      const h1 = await hist(page);
      await page.goBack({ timeout: 5000 }).catch(() => undefined);
      const asked = await dlg.waitFor({ state: 'visible', timeout: 5000 }).then(() => true).catch(() => false);
      await page.waitForTimeout(600);
      const h2 = await hist(page);
      row.typedBack = { asked, url: here(page), value: await c.value(page), h1, h2 };
      expect.soft(asked, `system back asks "${c.sheet}"`).toBe(true);
      expect.soft(page.url(), 'URL stays on the form').toContain(c.form);
      expect.soft(await c.value(page), 'typed text kept').toBe(c.want);
      expect.soft(h2, 'history position + length unchanged').toEqual(h1);
      if (asked) {
        await shot(page, `0068-${c.name}-system-back-sheet`, pj);
        row.focus = await page.evaluate(() => {
          const a = document.activeElement as HTMLElement | null;
          return { name: (a?.textContent ?? '').trim().slice(0, 30), inDialog: Boolean(a?.closest('[role=dialog]')) };
        });
        expect.soft(await small(page, '[role=dialog]'), 'sheet buttons >= 48 px').toEqual([]);
        expect.soft(await axe(page, `0068-${c.name}-sheet`, pj)).toEqual([]);
        // Keep editing: stays
        await dlg.getByRole('button', { name: 'Keep editing' }).click();
        await expect(dlg).toBeHidden();
        await page.waitForTimeout(1000);
        row.keep = { url: here(page), value: await c.value(page), h: await hist(page), sheetAgain: await dlg.isVisible().catch(() => false) };
        expect.soft(page.url(), 'Keep editing stays').toContain(c.form);
        expect.soft(await c.value(page), 'Keep editing: text kept').toBe(c.want);
        expect.soft(await hist(page), 'Keep editing: history unchanged').toEqual(h1);
        // edit more after Keep editing, then the second Back asks again
        await page.goBack({ timeout: 5000 }).catch(() => undefined);
        const asked2 = await dlg.waitFor({ state: 'visible', timeout: 5000 }).then(() => true).catch(() => false);
        row.asked2 = { asked2, value: await c.value(page), h: await hist(page) };
        expect.soft(asked2, 'second Back asks again').toBe(true);
        expect.soft(await c.value(page), 'second Back: text kept').toBe(c.want);
        // a forward press while the sheet is open: nothing to go forward to (form is the newest entry) -> no change
        if (asked2) {
          await page.goForward({ timeout: 3000 }).catch(() => undefined);
          await page.waitForTimeout(800);
          row.fwdWhileSheet = { url: here(page), sheet: await dlg.isVisible().catch(() => false), value: await c.value(page), h: await hist(page) };
          expect.soft(page.url(), 'Forward with the sheet open: still the form').toContain(c.form);
          if (!(await dlg.isVisible().catch(() => false))) {
            await page.goBack({ timeout: 5000 }).catch(() => undefined);
            await dlg.waitFor({ state: 'visible', timeout: 5000 }).catch(() => undefined);
          }
          await dlg.getByRole('button', { name: 'Discard', exact: true }).click();
          await page.waitForTimeout(1500);
          const h3 = await hist(page);
          row.discard = { url: here(page), h3 };
          expect.soft(page.url(), 'Discard leaves to where Back was going').toMatch(new RegExp(`${c.origin}$`));
          expect.soft(h3.len, 'no extra history entry after Discard').toBe(h1.len);
          expect.soft(h3.idx, 'one step back from the form').toBe(hO.idx);
          // Forward after Discard -> the (now empty) form, nothing typed: Back leaves at once
          await page.goForward({ timeout: 5000 }).catch(() => undefined);
          await page.waitForTimeout(1200);
          row.fwdAfterDiscard = { url: here(page), value: await c.value(page) };
          await page.goBack({ timeout: 5000 }).catch(() => undefined);
          await page.waitForTimeout(1200);
          row.backAgain = { url: here(page), sheet: await dlg.isVisible().catch(() => false) };
          expect.soft(page.url(), 'empty form after Discard: Back leaves at once').toMatch(new RegExp(`${c.origin}$`));
          // one more Back: Today (no trap)
          await page.goBack({ timeout: 5000 }).catch(() => undefined);
          await page.waitForTimeout(1200);
          row.backToToday = { url: here(page), h: await hist(page) };
          expect.soft(page.url(), 'Back from the origin goes to Today (no trap)').toMatch(/\/today$/);
          const n0 = dialogs.length;
          await page.reload({ timeout: 8000 }).catch(() => undefined);
          await page.waitForTimeout(500);
          expect.soft(dialogs.slice(n0), 'no leave prompt once discarded').toEqual([]);
        }
      }
      note(`0068-${c.name}-${pj}`, row);
      record({ kind: '0068', ...row });
      expect(sent, 'nothing sent').toEqual([]);
    });
  }

  for (const c of CASES) {
    test(`BUG-0068 ${c.name}: chevron Discard -> next Back goes to the screen before the form (not an empty form)`, async ({ page }, info) => {
      test.skip(info.project.name !== MAIN, 'functional: one project');
      test.setTimeout(120_000);
      const sent = await holdWrites(page);
      page.on('dialog', (d) => void d.dismiss());
      await go(page, '/today');
      await spaNav(page, c.origin);
      await settle(page, 600);
      const h0 = await hist(page);
      if (c.name === 'note') await page.getByRole('button', { name: 'Write note' }).first().click();
      else if (c.name === 'vitals') await page.getByRole('button', { name: 'Record vitals' }).first().click();
      else await spaNav(page, c.form);
      await c.ready(page);
      await cancelStartVisit(page);
      const h1 = await hist(page);
      await c.type(page);
      await page.locator('header').getByRole('button', { name: c.chevron }).or(page.locator('header').getByRole('link', { name: c.chevron })).first().click();
      const dlg = page.getByRole('dialog', { name: c.sheet });
      await expect(dlg).toBeVisible();
      await dlg.getByRole('button', { name: 'Discard', exact: true }).click();
      await page.waitForTimeout(1500);
      const left = { url: here(page), h: await hist(page) };
      expect.soft(page.url(), 'chevron Discard -> origin').toMatch(new RegExp(`${c.origin}$`));
      await page.goBack({ timeout: 5000 }).catch(() => undefined);
      await page.waitForTimeout(1500);
      const afterBack = { url: here(page), h: await hist(page), sheet: await dlg.isVisible().catch(() => false) };
      const row = { case: c.name, tapped: c.name !== 'order', h0, h1, left, afterBack };
      note(`0068-chevron-${c.name}`, row);
      record({ kind: '0068-chevron', ...row });
      expect.soft(h1.len, 'opening the form pushed one entry').toBe(h0.len + 1);
      expect.soft(left.h.len, 'no extra entry after chevron Discard').toBe(h1.len);
      expect.soft(left.h.idx, 'back at the origin entry').toBe(h0.idx);
      expect.soft(afterBack.url, 'next Back: Today, not an empty form').toMatch(/\/today$/);
      expect(sent).toEqual([]);
    });
  }

  test('BUG-0068 note + vitals: after Save (MOCKED 201) and Cancel (nothing typed), the next Back goes to the screen before the form', async ({ page }, info) => {
    test.skip(info.project.name !== MAIN, 'functional: one project');
    test.setTimeout(180_000);
    const sent = await holdWrites(page, true);
    page.on('dialog', (d) => void d.dismiss());
    const rows: Array<Record<string, unknown>> = [];
    // ---- note Save
    {
      await go(page, '/today');
      await spaNav(page, `/patient/${L.uuid}/notes`);
      await settle(page, 600);
      const h0 = await hist(page);
      await page.getByRole('button', { name: 'Write note' }).first().click();
      await expect(page.getByLabel('Subjective', { exact: true })).toBeVisible({ timeout: 20_000 });
      await cancelStartVisit(page);
      const h1 = await hist(page);
      await page.getByLabel('Subjective', { exact: true }).fill('e2e mocked save text');
      await page.getByRole('button', { name: /^(Save note|Save)/ }).last().click();
      await page.waitForTimeout(800);
      const confirm = page.getByRole('dialog').getByRole('button', { name: /^(Save|Sign|Confirm|Yes|Start visit)/ });
      if (await confirm.first().isVisible().catch(() => false)) await confirm.first().click();
      const left = await page.waitForURL(/\/notes$/, { timeout: 15_000 }).then(() => true).catch(() => false);
      await page.waitForTimeout(1000);
      const h2 = await hist(page);
      await page.goBack({ timeout: 5000 }).catch(() => undefined);
      await page.waitForTimeout(1500);
      const row = { case: 'note-save', left, h0, h1, h2, afterBack: here(page), sheet: await page.getByRole('dialog', { name: 'Discard this note?' }).isVisible().catch(() => false), sent: sent.map((s) => `${s.method} ${s.url.slice(0, 70)}`) };
      rows.push(row);
      note('0068-save-note', row);
      expect.soft(left, 'note Save left the form').toBe(true);
      expect.soft(h2.len, 'note Save: no extra entry').toBe(h1.len);
      expect.soft(h2.idx, 'note Save: back at the list entry').toBe(h0.idx);
      expect.soft(row.afterBack, 'note Save: next Back -> Today').toMatch(/\/today$/);
      expect.soft(row.sheet).toBe(false);
      if (left) await shot(page, '0068-back-after-note-save', info.project.name);
    }
    // ---- vitals Save. Patient L is in the queue, so Save shows the "Vitals saved" next-step screen on the same URL.
    //      How the user leaves it: system Back, the app-bar chevron, Next patient. Then one more Back.
    for (const exit of ['systemBack', 'chevron', 'nextPatient'] as const) {
      sent.length = 0;
      await go(page, '/today');
      await spaNav(page, `/patient/${L.uuid}/summary`);
      await settle(page, 600);
      const h0 = await hist(page);
      await page.getByRole('button', { name: 'Record vitals' }).first().click();
      await expect(page.getByLabel(/^Pulse/)).toBeVisible({ timeout: 20_000 });
      await cancelStartVisit(page);
      const h1 = await hist(page);
      await page.getByLabel(/^Pulse/).fill('72');
      await page.getByRole('button', { name: 'Save vitals' }).click();
      await page.waitForTimeout(800);
      const confirm = page.getByRole('dialog').getByRole('button', { name: /^(Save|Confirm|Yes|Start visit)/ });
      if (await confirm.first().isVisible().catch(() => false)) await confirm.first().click();
      const savedScreen = await page.getByRole('heading', { name: 'Vitals saved' }).first().waitFor({ timeout: 15_000 }).then(() => true).catch(() => false);
      const direct = /\/summary$/.test(page.url());
      const hSaved = await hist(page);
      if (savedScreen && exit === 'systemBack') await page.goBack({ timeout: 5000 }).catch(() => undefined);
      if (savedScreen && exit === 'chevron') await page.locator('header').getByRole('button', { name: /Back/ }).or(page.locator('header').getByRole('link', { name: /Back/ })).first().click();
      if (savedScreen && exit === 'nextPatient') await page.getByTestId('next-patient').click();
      await page.waitForTimeout(1500);
      const left = { url: here(page), h: await hist(page) };
      await page.goBack({ timeout: 5000 }).catch(() => undefined);
      await page.waitForTimeout(1500);
      const pulseAfterBack = await page.getByLabel(/^Pulse/).inputValue({ timeout: 2000 }).catch(() => null);
      const row = { case: `vitals-save-${exit}`, savedScreen, direct, h0, h1, hSaved, left, afterBack: here(page), afterBackH: await hist(page), emptyFormAfterBack: pulseAfterBack !== null, sent: sent.map((s) => `${s.method} ${s.url.slice(0, 70)}`) };
      rows.push(row);
      note(`0068-save-vitals-${exit}`, row);
      if (pulseAfterBack !== null) await shot(page, `0068-vitals-saved-${exit}-then-back-empty-form`, info.project.name);
      expect.soft(savedScreen || direct, 'vitals Save: saved screen or summary').toBe(true);
      expect.soft(pulseAfterBack, `vitals Save -> ${exit} -> Back: not an empty vitals form`).toBeNull();
    }
    // ---- Cancel, nothing typed (note + order)
    for (const c of [CASES[0], CASES[2]]) {
      await go(page, '/today');
      await spaNav(page, c.origin);
      await settle(page, 600);
      const h0 = await hist(page);
      await spaNav(page, c.form);
      await c.ready(page);
      await cancelStartVisit(page);
      await page.getByRole('button', { name: 'Cancel', exact: true }).last().click();
      await page.waitForTimeout(1200);
      const h2 = await hist(page);
      const at = here(page);
      await page.goBack({ timeout: 5000 }).catch(() => undefined);
      await page.waitForTimeout(1500);
      const row = { case: `${c.name}-cancel`, h0, at, h2, afterBack: here(page) };
      rows.push(row);
      note(`0068-cancel-${c.name}`, row);
      expect.soft(at, `${c.name} Cancel -> origin`).toContain(c.origin.replace(L.uuid, 'L').replace(C10.uuid, 'C10'));
      expect.soft(h2.idx, `${c.name} Cancel: back at the origin entry`).toBe(h0.idx);
      expect.soft(row.afterBack, `${c.name} Cancel: next Back -> Today`).toMatch(/\/today$/);
    }
    record({ kind: '0068-save-cancel', rows });
  });
});

// =================================================================================================================
test.describe('ui-tester verify3 BUG-0073 offline banner below the patient banner @uitester @verify3', () => {
  test('offline: banner fully visible below the fixed patient banner (summary, notes, medicines, results, programs)', async ({ page, context }, info) => {
    test.setTimeout(180_000);
    const pj = info.project.name;
    const sent = await holdWrites(page);
    await go(page, `/patient/${L.uuid}/summary`);
    await page.waitForTimeout(6000); // idle prefetch of chart screens
    await context.setOffline(true);
    const rows: Array<Record<string, unknown>> = [];
    for (const scr of ['summary', 'notes', 'medicines', 'results', 'programs']) {
      if (scr !== 'summary') await spaNav(page, `/patient/${L.uuid}/${scr}`);
      const ob = page.getByRole('status').filter({ hasText: /Offline/ }).first();
      const seen = await ob.waitFor({ state: 'visible', timeout: 20_000 }).then(() => true).catch(() => false);
      await page.waitForTimeout(800);
      const m = await page.evaluate(() => {
        const box = (e: Element | null) => {
          if (!e) return null;
          const r = e.getBoundingClientRect();
          return { top: Math.round(r.top), bottom: Math.round(r.bottom), h: Math.round(r.height) };
        };
        const header = document.querySelector('header');
        const pb = document.querySelector('[data-testid="patient-banner-compact"]');
        const off = [...document.querySelectorAll('[role=status]')].find((e) => /Offline/.test((e as HTMLElement).innerText)) ?? null;
        let hit: string | null = null;
        let hitInside = false;
        let firstLine: string | null = null;
        if (off) {
          const r = off.getBoundingClientRect();
          // the first text line of the banner: the title text node's first client rect
          const walker = document.createTreeWalker(off, NodeFilter.SHOW_TEXT);
          let n: Node | null;
          let y = r.top + 12;
          let x = r.left + r.width / 2;
          while ((n = walker.nextNode())) {
            if (/Offline/.test(n.textContent ?? '')) {
              const range = document.createRange();
              range.selectNodeContents(n);
              const rects = range.getClientRects();
              if (rects.length) {
                y = rects[0].top + rects[0].height / 2;
                x = rects[0].left + Math.min(20, rects[0].width / 2);
              }
              firstLine = (n.textContent ?? '').slice(0, 40);
              break;
            }
          }
          const el = document.elementFromPoint(x, y);
          hit = el ? `${el.tagName}.${(el.getAttribute('class') ?? '').slice(0, 40)} ${el.getAttribute('data-testid') ?? ''}` : null;
          hitInside = Boolean(el && off.contains(el));
        }
        return { header: box(header), patientBanner: box(pb), offline: box(off), hit, hitInside, firstLine, scrollY: Math.round(window.scrollY) };
      });
      const gap = m.offline && m.patientBanner ? m.offline.top - m.patientBanner.bottom : m.offline && m.header ? m.offline.top - m.header.bottom : null;
      const row = { screen: scr, seen, ...m, gap };
      rows.push(row);
      note(`0073-${scr}-${pj}`, row);
      expect.soft(seen, `${scr}: offline banner shown`).toBe(true);
      expect.soft(m.hitInside, `${scr}: first line of the offline banner is on top (elementFromPoint)`).toBe(true);
      if (m.offline && m.patientBanner) expect.soft(m.offline.top, `${scr}: offline banner top >= patient banner bottom`).toBeGreaterThanOrEqual(m.patientBanner.bottom);
      if (m.offline && m.header) expect.soft(m.offline.top, `${scr}: offline banner top >= app bar bottom`).toBeGreaterThanOrEqual(m.header.bottom);
      expect.soft(await sideways(page), `${scr}: no sideways scroll`).toBe(false);
      if (scr === 'summary' || scr === 'notes' || scr === 'programs') {
        expect.soft(await axe(page, `0073-${scr}-offline`, pj)).toEqual([]);
        await shot(page, `0073-${scr}-offline`, pj);
      }
      // scrolled: the banner scrolls under the patient banner (in-flow), but at the top it must be clear
    }
    record({ kind: '0073', project: pj, rows });
    await context.setOffline(false);
    expect(sent).toEqual([]);
  });
});

// =================================================================================================================
test.describe('ui-tester verify3 BUG-0074 हिन्दी lang + Hindi unit words @uitester @verify3', () => {
  test('For the patient: हिन्दी option lang="hi"; Hindi Total line uses Hindi unit words; every Devanagari text inside lang="hi"', async ({ page }, info) => {
    const pj = info.project.name;
    const sent = await holdWrites(page);
    await go(page, `/patient/${L.uuid}/medicines`);
    await page.getByRole('button', { name: /For the patient/ }).first().click();
    const sheet = page.getByTestId('patient-instructions');
    await expect(sheet).toBeVisible();
    await page.waitForTimeout(2000);
    const controls = page.getByTestId('patient-print-controls');
    const hiOpt = controls.getByRole('radio', { name: 'हिन्दी' }).or(controls.getByRole('button', { name: 'हिन्दी' })).first();
    const optLang = await hiOpt.evaluate((e) => ({ own: e.getAttribute('lang'), closest: e.closest('[lang]')?.getAttribute('lang') ?? null, textLang: [...e.querySelectorAll('*')].find((x) => /हिन्दी/.test(x.textContent ?? ''))?.closest('[lang]')?.getAttribute('lang') ?? null }));
    const enOpt = await controls.getByRole('radio', { name: 'English' }).or(controls.getByRole('button', { name: 'English' })).first().evaluate((e) => e.closest('[lang]')?.getAttribute('lang') ?? null).catch(() => 'missing');
    const enTotals = await sheet.evaluate((root) => ((root as HTMLElement).innerText.match(/Total:[^\n]*/g) ?? []).slice(0, 6));
    await hiOpt.click();
    await page.waitForTimeout(900);
    const r = await sheet.evaluate((root) => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      const bad: Array<string> = [];
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const t = n.textContent ?? '';
        if (!/[ऀ-ॿ]/.test(t)) continue;
        const el = n.parentElement;
        if (!el || el.offsetParent === null) continue;
        const lang = el.closest('[lang]')?.getAttribute('lang');
        if (lang !== 'hi') bad.push(`${lang}: ${t.trim().slice(0, 50)}`);
      }
      const totals = ((root as HTMLElement).innerText.match(/कुल:[^\n]*/g) ?? []).slice(0, 8);
      return { bad, totals };
    });
    const row = { project: pj, optLang, enOpt, enTotals, ...r };
    note(`0074-${pj}`, row);
    record({ kind: '0074', ...row });
    expect.soft(optLang.own ?? optLang.textLang ?? optLang.closest, 'हिन्दी option lang="hi"').toBe('hi');
    expect.soft(enOpt, 'English option not marked hi').not.toBe('hi');
    expect.soft(r.bad, 'every visible Devanagari text inside lang="hi"').toEqual([]);
    expect.soft(r.totals.length, 'Hindi Total lines present').toBeGreaterThan(0);
    for (const t of r.totals) expect.soft(t, 'Hindi Total line: no English pack unit').not.toMatch(/\b(tablets?|boxes|box|capsules?|bottles?|strips?)\b/i);
    expect.soft(r.totals.join(' | '), 'a Hindi unit word (e.g. 30 गोलियाँ)').toMatch(/गोलियाँ|गोली|डिब्बा|डिब्बे|बोतल|पत्ते|पत्ता/);
    expect.soft(enTotals.join(' | '), 'English Total lines unchanged (English unit)').not.toMatch(/[ऀ-ॿ]/);
    expect.soft(await sideways(page)).toBe(false);
    expect.soft(await axe(page, '0074-rx-hi', pj)).toEqual([]);
    await shot(page, '0074-rx-hindi', pj);
    expect(sent).toEqual([]);
  });
});

// =================================================================================================================
async function consentCheck(page: Page, pj: string, who: string, expectName: string) {
  const sent = await holdWrites(page);
  const userReads: Array<string> = [];
  page.on('response', (r) => {
    if (/\/ws\/rest\/v1\/user\//.test(r.url())) userReads.push(`${r.status()} ${r.url().replace(/^.*\/ws\/rest\/v1/, '')}`);
  });
  await go(page, `/patient/${K.uuid}/summary`);
  const block = page.getByTestId('guardian-block');
  await expect(block).toBeAttached({ timeout: 30_000 });
  await block.scrollIntoViewIfNeeded();
  const care = block.getByRole('button', { name: /^Care and health record: Given\. Record consent\./ });
  await care.click();
  const sheet = page.getByRole('dialog', { name: 'Consent: Care and health record' });
  await expect(sheet).toBeVisible();
  await page.waitForTimeout(1500);
  const cur = (await sheet.getByTestId('consent-current').innerText()).replace(/\s+/g, ' ');
  const row = { project: pj, persona: who, cur, userReads };
  note(`0065-consent-${who}-${pj}`, row);
  record({ kind: '0065-consent', ...row });
  expect.soft(cur, `consent sheet: recorded by ${expectName}`).toContain(`recorded by ${expectName}`);
  expect.soft(cur, 'no username').not.toMatch(/recorded by (admin|persona-)/);
  expect.soft(userReads.length, 'one /user read').toBeGreaterThanOrEqual(1);
  expect.soft(new Set(userReads).size, 'each /user url once').toBe(userReads.length);
  if (pj !== MAIN || who === 'admin') {
    expect.soft(await axe(page, `0065-consent-${who}`, pj)).toEqual([]);
    await shot(page, `0065-consent-sheet-${who}`, pj);
  }
  await sheet.getByRole('button', { name: 'Cancel' }).click();
  await expect(sheet).toBeHidden();
  expect(sent).toEqual([]);
}
test.describe('ui-tester verify3 BUG-0065 consent sheet recorded by (admin) @uitester @verify3', () => {
  test('consent sheet "recorded by <person name>" (read only, Test Scenario-Child)', async ({ page, api }, info) => {
    const obs = await (await api.get(`${REST}/obs?patient=${K.uuid}&limit=100&v=custom:(uuid,concept:(uuid),auditInfo:(creator:(uuid,display)))`)).json();
    const creators = [...new Set((obs.results as Array<any>).map((o) => o.auditInfo?.creator?.uuid).filter(Boolean))];
    const names: Record<string, string> = {};
    for (const u of creators) names[u as string] = (await (await api.get(`${REST}/user/${u}?v=custom:(username,person:(display))`)).json()).person?.display;
    note('0065-k-obs-creators', names);
    // the seeded care consent was made by admin (Super User)
    await consentCheck(page, info.project.name, 'admin', 'Super User');
  });
});
for (const persona of ['physician', 'nurse', 'frontdesk']) {
  test.describe(`ui-tester verify3 BUG-0065 consent sheet as ${persona} @uitester @verify3`, () => {
    test.use({ persona });
    test(`consent sheet "recorded by" as ${persona} (can the role read /user?)`, async ({ page }, info) => {
      test.skip(info.project.name !== MAIN, 'one project');
      await consentCheck(page, info.project.name, persona, 'Super User');
    });
  });
}

// =================================================================================================================
test('TASK-0049 probe: navigator.connection under the slow-3G emulation; early safety reads with effectiveType 3g', async ({ browser }, info) => {
  test.skip(info.project.name !== MAIN, 'one project');
  test.setTimeout(300_000);
  const out: Record<string, unknown> = {};
  for (const variant of ['as-is', 'effectiveType-3g'] as const) {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, serviceWorkers: 'block', baseURL: info.project.use.baseURL });
    await signIn(ctx, 'admin');
    if (variant === 'effectiveType-3g') {
      await ctx.addInitScript(() => {
        const c = (navigator as any).connection;
        if (c) Object.defineProperty(c, 'effectiveType', { get: () => '3g', configurable: true });
      });
    }
    const page = await ctx.newPage();
    await page.route('**/ws/**', (r) => {
      const read = r.request().method() === 'GET' || /\/session(\?|$)|appointments\/search|conceptreferences/.test(r.request().url());
      return read ? r.continue() : r.abort();
    });
    await page.goto(`${SPA_PATH}/today`);
    await page.locator('main').first().waitFor({ timeout: 60_000 });
    await page.waitForLoadState('networkidle').catch(() => undefined);
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 2000, downloadThroughput: (400 * 1024) / 8, uploadThroughput: (400 * 1024) / 8 });
    await page.waitForTimeout(500);
    const conn = await page.evaluate(() => {
      const c = (navigator as any).connection;
      return c ? { effectiveType: c.effectiveType, rtt: c.rtt, downlink: c.downlink, saveData: c.saveData } : null;
    });
    const calls: Array<{ url: string; start: number; end?: number }> = [];
    const byReq = new Map<object, { url: string; start: number; end?: number }>();
    let t0 = 0;
    page.on('request', (r) => {
      if (!r.url().includes('/ws/')) return;
      const c = { url: r.url().replace(/^.*\/ws\//, '').replace(GIGI.uuid, 'G'), start: Date.now() - t0 };
      byReq.set(r, c);
      calls.push(c);
    });
    const fin = (r: object) => {
      const c = byReq.get(r);
      if (c) c.end = Date.now() - t0;
    };
    page.on('requestfinished', fin);
    page.on('requestfailed', fin);
    await page.evaluate(() => document.querySelector('main')?.setAttribute('data-old', '1'));
    t0 = Date.now();
    await spaNav(page, `/patient/${GIGI.uuid}/summary`);
    await page.waitForFunction(() => {
      const s = document.querySelector('main:not([data-old]) section[aria-labelledby="amrs-safety-heading"]');
      return Boolean(s && !s.querySelector('[data-testid="section-skeleton"]') && (s as HTMLElement).innerText.trim().length > 0);
    }, null, { timeout: 240_000, polling: 50 });
    const allergiesOnScreenMs = Date.now() - t0;
    await page.waitForTimeout(20_000);
    const urls: Record<string, number> = {};
    calls.forEach((c) => (urls[c.url] = (urls[c.url] ?? 0) + 1));
    out[variant] = {
      conn,
      allergiesOnScreenMs,
      first12: calls.slice(0, 12).map((c) => `${c.start}-${c.end ?? '?'} ${c.url.slice(0, 80)}`),
      dupes: Object.entries(urls).filter(([, n]) => n > 1),
      calls: calls.length,
    };
    note(`t49-probe-${variant}`, out[variant]);
    await ctx.close();
  }
  record({ kind: 't49-probe', ...out });
});

// =================================================================================================================
// ui-tester verify round 4 (bundle live 2026-12-16T02:35Z): BUG-0075 (post-save / done screens leave no form entry
// behind: exitFormTo / replace) and BUG-0076 (early safety reads on a "2g" line, summary chunk prefetched from rows).
// Artifacts: artifacts/ut-verify4 (results.jsonl, screens/). Vitals Save is MOCKED (201 in the browser, nothing sent).
// Register + Edit patient details are REAL writes on a fresh synthetic patient ("Zzut4 ..."), voided afterwards.
// =================================================================================================================
const OUT4 = path.join(ARTIFACTS, 'ut-verify4');
const note4 = (k: string, v: unknown) => console.log(`UTV4 ${k} ${typeof v === 'string' ? v : JSON.stringify(v)}`);
const record4 = (row: Record<string, unknown>) => {
  fs.mkdirSync(OUT4, { recursive: true });
  fs.appendFileSync(path.join(OUT4, 'results.jsonl'), JSON.stringify({ at: new Date().toISOString(), ...row }) + '\n');
};
async function shot4(page: Page, name: string, project: string) {
  const file = path.join(OUT4, 'screens', `${name}-${project.replace('phone-', '')}.png`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await page.screenshot({ path: file });
  return file;
}
async function axe4(page: Page, what: string, project: string) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  const ids = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`);
  record4({ kind: 'axe', what, project, serious: ids });
  if (ids.length) note4(`axe-${what}-${project}`, ids);
  return ids;
}
const anyForm = async (page: Page) =>
  page.evaluate(() => {
    const h1 = (document.querySelector('main h1, header h1, h1') as HTMLElement | null)?.innerText?.trim() ?? '';
    const pulse = Boolean([...document.querySelectorAll('label')].find((l) => /^Pulse/.test((l as HTMLElement).innerText.trim())));
    return { h1, pulse, registerForm: /Register patient|Edit patient details/.test(h1) };
  });

test.describe('ui-tester verify4 BUG-0075 post-save screens leave no form entry @uitester @verify4', () => {
  test('BUG-0075 vitals Saved (queue, MOCKED 201): chevron / Next patient -> Back never lands on an empty vitals form', async ({ page, theme }, info) => {
    test.setTimeout(240_000);
    const pj = info.project.name;
    const sent = await holdWrites(page, true);
    page.on('dialog', (d) => void d.dismiss());
    const rows: Array<Record<string, unknown>> = [];
    for (const exit of ['chevron', 'nextPatient', 'systemBack'] as const) {
      sent.length = 0;
      await go(page, '/today');
      const hT = await hist(page);
      await spaNav(page, `/patient/${L.uuid}/summary`);
      await settle(page, 600);
      const h0 = await hist(page);
      await page.getByRole('button', { name: 'Record vitals' }).first().click();
      await expect(page.getByLabel(/^Pulse/)).toBeVisible({ timeout: 20_000 });
      await cancelStartVisit(page);
      const h1 = await hist(page);
      await page.getByLabel(/^Pulse/).fill('72');
      await page.getByRole('button', { name: 'Save vitals' }).click();
      await page.waitForTimeout(800);
      const confirm = page.getByRole('dialog').getByRole('button', { name: /^(Save|Confirm|Yes|Start visit)/ });
      if (await confirm.first().isVisible().catch(() => false)) await confirm.first().click();
      const savedScreen = await page.getByRole('heading', { name: 'Vitals saved' }).first().waitFor({ timeout: 15_000 }).then(() => true).catch(() => false);
      const hSaved = await hist(page);
      if (savedScreen && exit === 'chevron') {
        await shot4(page, `0075-vitals-saved-screen-${theme}`, pj);
        expect.soft(await axe4(page, '0075-vitals-saved', pj)).toEqual([]);
      }
      if (savedScreen && exit === 'systemBack') await page.goBack({ timeout: 5000 }).catch(() => undefined);
      if (savedScreen && exit === 'chevron') await page.locator('header').getByRole('button', { name: 'Back to summary' }).or(page.locator('header').getByRole('link', { name: 'Back to summary' })).first().click();
      if (savedScreen && exit === 'nextPatient') await page.getByTestId('next-patient').click();
      await page.waitForTimeout(1800);
      const left = { url: here(page), h: await hist(page) };
      await page.goBack({ timeout: 5000 }).catch(() => undefined);
      await page.waitForTimeout(1800);
      const pulseAfterBack = await page.getByLabel(/^Pulse/).inputValue({ timeout: 2000 }).catch(() => null);
      const afterBack = { url: here(page), h: await hist(page), form: await anyForm(page) };
      // and one more Back: never a vitals form either
      await page.goBack({ timeout: 5000 }).catch(() => undefined);
      await page.waitForTimeout(1500);
      const afterBack2 = { url: here(page), h: await hist(page), pulse: await page.getByLabel(/^Pulse/).isVisible().catch(() => false) };
      const row = { case: `vitals-saved-${exit}`, project: pj, savedScreen, hT, h0, h1, hSaved, left, afterBack, afterBack2, emptyFormAfterBack: pulseAfterBack !== null, sent: sent.map((s) => `${s.method} ${s.url.slice(0, 70)}`) };
      rows.push(row);
      note4(`0075-vitals-${exit}-${pj}`, row);
      if (pulseAfterBack !== null) await shot4(page, `0075-vitals-${exit}-then-back-EMPTY-FORM`, pj);
      expect.soft(savedScreen, 'patient L is in the queue: "Vitals saved" screen').toBe(true);
      expect.soft(pulseAfterBack, `vitals Saved -> ${exit} -> Back: not an empty vitals form`).toBeNull();
      expect.soft(afterBack2.pulse, `vitals Saved -> ${exit} -> Back -> Back: not a vitals form`).toBe(false);
      if (exit === 'chevron') {
        expect.soft(left.url, 'chevron -> summary').toBe('/patient/L/summary');
        expect.soft(left.h.idx, 'chevron: back on the summary entry (form idx - 1)').toBe(h0.idx);
        expect.soft(left.h.len, 'chevron: no extra entry').toBe(h1.len);
        expect.soft(afterBack.url, 'chevron -> Back: Today').toMatch(/\/today$/);
      }
      if (exit === 'nextPatient') {
        expect.soft(left.url, 'Next patient -> queue').toMatch(/\/queue$/);
        expect.soft(left.h.idx, 'Next patient replaces the form entry').toBe(h1.idx);
        expect.soft(afterBack.url, 'Next patient -> Back: previous patient summary').toBe('/patient/L/summary');
      }
      if (exit === 'systemBack') expect.soft(afterBack.url, 'system Back -> Back: Today').toMatch(/\/today$/);
    }
    record4({ kind: '0075-vitals', project: pj, rows });
  });

  test('BUG-0075 Register (REAL, fresh synthetic patient, voided) -> Back; Edit details Save -> Back; Edit Cancel -> Back', async ({ page, app, api, cleanup, theme }, info) => {
    test.setTimeout(240_000);
    const pj = info.project.name;
    page.on('dialog', (d) => void d.dismiss());
    const family = `Zzut4${Date.now().toString(36)}`;
    const rows: Record<string, unknown> = { project: pj, family };
    await go(page, '/today');
    await spaNav(page, '/patients');
    await settle(page, 600);
    const hP = await hist(page);
    await page.getByRole('search').getByLabel('Search name or ID').fill(`Ezra ${family}`);
    await page.getByRole('button', { name: 'Register new patient' }).click();
    await expect(page).toHaveURL(/\/register\?name=/);
    const hR = await hist(page);
    await page.getByRole('radio', { name: 'Male', exact: true }).click();
    await page.getByRole('radio', { name: 'Estimated age' }).click();
    await page.getByLabel('Years').fill('41');
    await page.getByRole('button', { name: 'Register patient' }).click();
    await expect(page).toHaveURL(/\/patient\/[0-9a-f-]{36}\/summary$/, { timeout: 30_000 });
    const uuid = page.url().match(/patient\/([0-9a-f-]{36})\//)![1];
    cleanup.push(() => api.delete(`${REST}/patient/${uuid}?reason=${encodeURIComponent('ui-tester verify4 synthetic')}`));
    await settle(page, 800);
    const hS = await hist(page);
    await page.goBack({ timeout: 5000 }).catch(() => undefined);
    await page.waitForTimeout(1800);
    const regBack = { url: page.url().replace(/^.*agenticmrs/, ''), h: await hist(page), form: await anyForm(page) };
    rows.register = { hP, hR, hS, regBack };
    note4(`0075-register-${pj}`, rows.register);
    if (regBack.form.registerForm) await shot4(page, '0075-register-then-back-FORM', pj);
    expect.soft(hS.idx, 'Register replaces the form entry (summary at the form idx)').toBe(hR.idx);
    expect.soft(hS.len, 'Register: no extra entry').toBe(hR.len);
    expect.soft(regBack.form.registerForm, 'Register -> Back: not the register form').toBe(false);
    expect.soft(regBack.url, 'Register -> Back: the patient search').toMatch(/^\/patients/);
    // Edit details: back to the new patient's summary, Edit -> Save -> Back
    await page.goForward({ timeout: 5000 }).catch(() => undefined);
    await page.waitForTimeout(1500);
    if (!page.url().includes(uuid)) await spaNav(page, `/patient/${uuid}/summary`);
    await settle(page, 600);
    const hS2 = await hist(page);
    const menu = await app.openMenu();
    await menu.getByRole('link', { name: /^Edit patient details/ }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Edit patient details' })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByLabel('Family name')).toHaveValue(family);
    const hE = await hist(page);
    await page.getByLabel('Family name').fill(`${family}x`);
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText('Patient details saved.')).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(1500);
    const editLeft = { url: here(page).replace(uuid, 'NEW'), h: await hist(page) };
    await shot4(page, `0075-edit-saved-summary-${theme}`, pj);
    await page.goBack({ timeout: 5000 }).catch(() => undefined);
    await page.waitForTimeout(1800);
    const editBack = { url: page.url().replace(/^.*agenticmrs/, '').replace(uuid, 'NEW'), h: await hist(page), form: await anyForm(page) };
    rows.edit = { hS2, hE, editLeft, editBack };
    note4(`0075-edit-save-${pj}`, rows.edit);
    if (editBack.form.registerForm) await shot4(page, '0075-edit-save-then-back-FORM', pj);
    expect.soft(editLeft.url, 'Edit Save -> summary').toBe('/patient/NEW/summary');
    expect.soft(editLeft.h.idx, 'Edit Save: back on the summary entry').toBe(hS2.idx);
    expect.soft(editBack.form.registerForm, 'Edit Save -> Back: not the edit form').toBe(false);
    // Edit Cancel (nothing typed) -> Back
    await page.goForward({ timeout: 5000 }).catch(() => undefined);
    await page.waitForTimeout(1200);
    if (!/\/summary$/.test(page.url())) await spaNav(page, `/patient/${uuid}/summary`);
    await settle(page, 600);
    const hS3 = await hist(page);
    const menu2 = await app.openMenu();
    await menu2.getByRole('link', { name: /^Edit patient details/ }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Edit patient details' })).toBeVisible({ timeout: 20_000 });
    await page.getByRole('button', { name: 'Cancel', exact: true }).last().click();
    await page.waitForTimeout(1500);
    const cancelLeft = { url: here(page).replace(uuid, 'NEW'), h: await hist(page) };
    await page.goBack({ timeout: 5000 }).catch(() => undefined);
    await page.waitForTimeout(1500);
    const cancelBack = { url: page.url().replace(/^.*agenticmrs/, '').replace(uuid, 'NEW'), form: await anyForm(page) };
    rows.cancel = { hS3, cancelLeft, cancelBack };
    note4(`0075-edit-cancel-${pj}`, rows.cancel);
    expect.soft(cancelLeft.h.idx, 'Edit Cancel: back on the summary entry').toBe(hS3.idx);
    expect.soft(cancelBack.form.registerForm, 'Edit Cancel -> Back: not the edit form').toBe(false);
    const rec = await (await api.get(`${REST}/patient/${uuid}?v=custom:(person:(display))`)).json();
    rows.saved = rec.person?.display;
    expect.soft(rec.person?.display, 'the edit was saved').toBe(`Ezra ${family}x`);
    record4({ kind: '0075-register-edit', uuid, ...rows });
  });

  test('BUG-0075 Checkout Done (fully paid) / Back to summary (pending) -> Back', async ({ page, api, theme }, info) => {
    test.setTimeout(240_000);
    const pj = info.project.name;
    const sent = await holdWrites(page);
    const rows: Array<Record<string, unknown>> = [];
    const paid = (await (await api.get(`${REST}/billing/bill?status=PAID&v=custom:(uuid,patient:(uuid))&limit=20`)).json()).results as Array<any>;
    const pending = (await (await api.get(`${REST}/billing/bill?status=PENDING&v=custom:(uuid,patient:(uuid))&limit=20`)).json()).results as Array<any>;
    for (const kind of ['done', 'pending'] as const) {
      const pool = [...new Set((kind === 'done' ? paid : pending).map((b) => b.patient?.uuid).filter(Boolean))].slice(0, 8) as Array<string>;
      let found = false;
      for (const p of pool) {
        await go(page, '/today');
        await spaNav(page, `/patient/${p}/summary`);
        await settle(page, 400);
        const h0 = await hist(page);
        await spaNav(page, `/patient/${p}/checkout`);
        await settle(page, 800);
        const isPaid = await page.getByText('This bill is fully paid.').isVisible().catch(() => false);
        const btn = page.locator('footer, [data-testid="bottom-action-bar"], main').getByRole('button', { name: kind === 'done' ? 'Done' : 'Back to summary', exact: true }).last();
        if ((kind === 'done') !== isPaid || !(await btn.isVisible().catch(() => false))) continue;
        found = true;
        const hC = await hist(page);
        await shot4(page, `0075-checkout-${kind}-${theme}`, pj);
        await btn.click();
        await page.waitForTimeout(1800);
        const left = { url: page.url().replace(/^.*agenticmrs/, '').replace(p, 'P'), h: await hist(page) };
        await page.goBack({ timeout: 5000 }).catch(() => undefined);
        await page.waitForTimeout(1500);
        const afterBack = { url: page.url().replace(/^.*agenticmrs/, '').replace(p, 'P'), h: await hist(page) };
        // app-bar chevron on checkout (no onBack: pushes the summary) - observation only
        await page.goForward({ timeout: 5000 }).catch(() => undefined);
        await page.waitForTimeout(800);
        await spaNav(page, `/patient/${p}/checkout`);
        await settle(page, 600);
        const hC2 = await hist(page);
        await page.locator('header').getByRole('button', { name: 'Back to summary' }).or(page.locator('header').getByRole('link', { name: 'Back to summary' })).first().click();
        await page.waitForTimeout(1500);
        const chevron = { url: page.url().replace(/^.*agenticmrs/, '').replace(p, 'P'), h: await hist(page), hC2 };
        await page.goBack({ timeout: 5000 }).catch(() => undefined);
        await page.waitForTimeout(1500);
        const chevronBack = page.url().replace(/^.*agenticmrs/, '').replace(p, 'P');
        const row = { kind, project: pj, patient: p, h0, hC, left, afterBack, chevron, chevronBack };
        rows.push(row);
        note4(`0075-checkout-${kind}-${pj}`, row);
        expect.soft(left.url, `checkout ${kind} -> summary`).toBe('/patient/P/summary');
        expect.soft(left.h.idx, `checkout ${kind}: back on the summary entry`).toBe(h0.idx);
        expect.soft(afterBack.url, `checkout ${kind} -> Back: Today, not checkout`).toMatch(/\/today$/);
        break;
      }
      if (!found) {
        rows.push({ kind, project: pj, skipped: 'no patient with that bill state on checkout' });
        note4(`0075-checkout-${kind}-${pj}`, 'no patient found');
      }
      expect.soft(found, `a ${kind} checkout found`).toBe(true);
    }
    record4({ kind: '0075-checkout', project: pj, rows });
    expect(sent).toEqual([]);
  });
});

// BUG-0076: the 8 TASK-0049 safety reads (safetyReadsToStart order)
const SAFETY = [
  ['allergies', /AllergyIntolerance\?patient=/],
  ['allergyStatus', /\/patient\/(G|[0-9a-f-]{36})\?v=custom:\(uuid,allergyStatus\)/],
  ['critical', /Observation\?patient=[^&]+&category=laboratory&_sort=-date/],
  ['meds', /MedicationRequest\?patient=/],
  ['flags', /patientflags\/patientflag\?patient=/],
  ['vitals', /(\$|%24)lastn/],
  ['conditions', /\/condition\?patientUuid=/],
  ['visit', /\/visit\?patient=[^&]+&includeInactive=false/],
] as const;
test.describe('ui-tester verify4 BUG-0076 slow 3G (no effectiveType override) @uitester @verify4', () => {
  test('BUG-0076: Today rows on screen -> summary chunk prefetched; 8 safety reads start early, once each; allergies on screen', async ({ browser }, info) => {
    test.skip(info.project.name !== MAIN, 'one project (timing)');
    test.setTimeout(600_000);
    const out: Record<string, unknown> = {};
    // warm: Today on LAN, throttle after (TASK-0049 profile). slowToday: throttle before Today loads (whole session on the slow line).
    for (const variant of ['warm', 'slowToday'] as const) {
      for (let run = 1; run <= 2; run++) {
        const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, serviceWorkers: 'block', baseURL: info.project.use.baseURL });
        await signIn(ctx, 'admin');
        const page = await ctx.newPage();
        let writes = 0;
        await page.route('**/ws/**', (r) => {
          const read = r.request().method() === 'GET' || /\/session(\?|$)|appointments\/search|conceptreferences/.test(r.request().url());
          if (!read) writes++;
          return read ? r.continue() : r.abort();
        });
        const cdp = await ctx.newCDPSession(page);
        await cdp.send('Network.enable');
        await cdp.send('Network.setCacheDisabled', { cacheDisabled: false });
        const throttle = () => cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 2000, downloadThroughput: (400 * 1024) / 8, uploadThroughput: (400 * 1024) / 8 });
        if (variant === 'slowToday') {
          await page.goto(`${SPA_PATH}/today`);
          await throttle();
          await page.goto(`${SPA_PATH}/today`, { timeout: 240_000 });
        } else {
          await page.goto(`${SPA_PATH}/today`);
        }
        await page.locator('main').first().waitFor({ timeout: 240_000 });
        const jsBefore: Array<string> = [];
        page.on('request', (r) => {
          if (/\.js(\?|$)/.test(r.url())) jsBefore.push(r.url().replace(/^.*\//, ''));
        });
        // PatientRow = a ListRow button whose spoken label starts with the (Synthea, digit-bearing) name
        const rowsSeen = await page.waitForFunction(() => [...document.querySelectorAll('main button[aria-label]')].some((b) => /^[A-Za-z' -]+\d+ /.test(b.getAttribute('aria-label') ?? '')), null, { timeout: 90_000 }).then(() => true).catch(() => false);
        const rowCount = await page.evaluate(() => [...document.querySelectorAll('main button[aria-label]')].filter((b) => /^[A-Za-z' -]+\d+ /.test(b.getAttribute('aria-label') ?? '')).length);
        await page.waitForLoadState('networkidle', { timeout: 60_000 }).catch(() => undefined);
        await page.waitForTimeout(variant === 'slowToday' ? 12_000 : 4000);
        if (variant === 'warm') await throttle();
        await page.waitForTimeout(500);
        const conn = await page.evaluate(() => {
          const c = (navigator as any).connection;
          return c ? { effectiveType: c.effectiveType, rtt: c.rtt, downlink: c.downlink, saveData: c.saveData } : null;
        });
        const calls: Array<{ url: string; start: number; end?: number }> = [];
        const js: Array<string> = [];
        const byReq = new Map<object, { url: string; start: number; end?: number }>();
        let t0 = 0;
        page.on('request', (r) => {
          if (t0 && /\.js(\?|$)/.test(r.url())) js.push(`${Date.now() - t0} ${r.url().replace(/^.*\//, '')}`);
          if (!r.url().includes('/ws/') || !t0) return;
          const c = { url: r.url().replace(/^.*\/ws\//, '').replace(new RegExp(GIGI.uuid, 'g'), 'G'), start: Date.now() - t0 };
          byReq.set(r, c);
          calls.push(c);
        });
        const fin = (r: object) => {
          const c = byReq.get(r);
          if (c) c.end = Date.now() - t0;
        };
        page.on('requestfinished', fin);
        page.on('requestfailed', fin);
        await page.evaluate(() => document.querySelector('main')?.setAttribute('data-old', '1'));
        const jsBeforeNav = [...jsBefore];
        const jsLoadedBeforeNav = await page.evaluate(() => performance.getEntriesByType('resource').filter((e) => /agenticmrs.*\.js(\?|$)/.test(e.name)).map((e) => `${Math.round(e.startTime)} ${e.name.replace(/^.*\//, '')}`));
        t0 = Date.now();
        await spaNav(page, `/patient/${GIGI.uuid}/summary`);
        await page.waitForFunction(() => {
          const s = document.querySelector('main:not([data-old]) section[aria-labelledby="amrs-safety-heading"]');
          return Boolean(s && !s.querySelector('[data-testid="section-skeleton"]') && (s as HTMLElement).innerText.trim().length > 0);
        }, null, { timeout: 240_000, polling: 50 });
        const allergiesOnScreenMs = Date.now() - t0;
        await page.waitForTimeout(20_000);
        const urls: Record<string, number> = {};
        calls.forEach((c) => (urls[c.url] = (urls[c.url] ?? 0) + 1));
        const safety = SAFETY.map(([k, re]) => {
          const hits = calls.filter((c) => re.test(c.url));
          return { k, n: hits.length, start: hits[0]?.start ?? null, end: hits[0]?.end ?? null };
        });
        const patientRead = calls.find((c) => /fhir2\/R4\/Patient\/G/.test(c.url));
        const row = {
          variant,
          run,
          conn,
          rowsSeen,
          rowCount,
          jsBeforeNav: jsBeforeNav.length,
          jsLoadedBeforeNav: jsLoadedBeforeNav.length,
          jsLoadedBeforeNavLast: jsLoadedBeforeNav.slice(-12),
          jsBeforeAllergies: js.filter((x) => Number(x.split(' ')[0]) < allergiesOnScreenMs),
          jsAfterNav: js,
          allergiesOnScreenMs,
          patientRead: patientRead ? `${patientRead.start}-${patientRead.end}` : null,
          safety,
          safetyStartMax: Math.max(...safety.map((s) => s.start ?? 99999)),
          dupes: Object.entries(urls).filter(([, n]) => n > 1),
          calls: calls.length,
          writes,
          first14: calls.slice(0, 14).map((c) => `${c.start}-${c.end ?? '?'} ${c.url.slice(0, 90)}`),
        };
        out[`${variant}-${run}`] = row;
        note4(`0076-${variant}-${run}`, row);
        expect.soft(safety.every((s) => s.n === 1), `${variant}: each safety URL once`).toBe(true);
        expect.soft(row.safetyStartMax, `${variant}: 8 safety reads start early (< 1 s, before the chunk-gated ~2.07 s)`).toBeLessThan(1000);
        expect.soft(row.dupes, `${variant}: no duplicate /ws/ calls`).toEqual([]);
        expect(writes).toBe(0);
        await ctx.close();
      }
    }
    record4({ kind: '0076-probe', ...out });
  });
});
test.describe('ui-tester verify4 BUG-0076 cold chunk on slow 3G @uitester @verify4', () => {
  test('BUG-0076 cold chunk: summary chunk held 6 s (> EARLY_TTL_MS 5 s) on a "2g" line -> loading shell starts the 8 reads early, each URL once', async ({ browser }, info) => {
    test.skip(info.project.name !== MAIN, 'one project (timing)');
    test.setTimeout(300_000);
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, serviceWorkers: 'block', baseURL: info.project.use.baseURL });
    await signIn(ctx, 'admin');
    const page = await ctx.newPage();
    let writes = 0;
    await page.route('**/ws/**', (r) => {
      const read = r.request().method() === 'GET' || /\/session(\?|$)|appointments\/search|conceptreferences/.test(r.request().url());
      if (!read) writes++;
      return read ? r.continue() : r.abort();
    });
    // hold every app JS chunk asked for after Today is on screen (the idle chart prefetch included) until t0 + 6 s
    let holding = false;
    let release: () => void = () => undefined;
    const released = new Promise<void>((res) => (release = res));
    const held: Array<string> = [];
    await page.route(/agenticmrs-esm-agenticmrs-ui-[^/]+\/.+\.js(\?|$)/, async (r) => {
      if (holding) {
        held.push(r.request().url().replace(/^.*\//, ''));
        await released;
      }
      return r.continue();
    });
    await page.goto(`${SPA_PATH}/settings`);
    await page.locator('main').first().waitFor({ timeout: 60_000 });
    holding = true;
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 2000, downloadThroughput: (400 * 1024) / 8, uploadThroughput: (400 * 1024) / 8 });
    await page.waitForTimeout(3000);
    const conn = await page.evaluate(() => (navigator as any).connection?.effectiveType ?? null);
    const calls: Array<{ url: string; start: number; end?: number }> = [];
    const byReq = new Map<object, { url: string; start: number; end?: number }>();
    let t0 = 0;
    page.on('request', (r) => {
      if (!r.url().includes('/ws/') || !t0) return;
      const c = { url: r.url().replace(/^.*\/ws\//, '').replace(new RegExp(GIGI.uuid, 'g'), 'G'), start: Date.now() - t0 };
      byReq.set(r, c);
      calls.push(c);
    });
    const fin = (r: object) => {
      const c = byReq.get(r);
      if (c) c.end = Date.now() - t0;
    };
    page.on('requestfinished', fin);
    page.on('requestfailed', fin);
    await page.evaluate(() => document.querySelector('main')?.setAttribute('data-old', '1'));
    const heldBeforeNav = [...held];
    t0 = Date.now();
    setTimeout(() => release(), 6000);
    await spaNav(page, `/patient/${GIGI.uuid}/summary`);
    const shell = await page.locator('main:not([data-old])').first().isVisible().catch(() => false);
    await page.waitForFunction(() => {
      const s = document.querySelector('main:not([data-old]) section[aria-labelledby="amrs-safety-heading"]');
      return Boolean(s && !s.querySelector('[data-testid="section-skeleton"]') && (s as HTMLElement).innerText.trim().length > 0);
    }, null, { timeout: 240_000, polling: 50 });
    const allergiesOnScreenMs = Date.now() - t0;
    await page.waitForTimeout(20_000);
    const urls: Record<string, number> = {};
    calls.forEach((c) => (urls[c.url] = (urls[c.url] ?? 0) + 1));
    const safety = SAFETY.map(([k, re]) => {
      const hits = calls.filter((c) => re.test(c.url));
      return { k, n: hits.length, start: hits[0]?.start ?? null, end: hits[0]?.end ?? null };
    });
    const row = {
      conn,
      heldBeforeNav,
      held,
      shell,
      allergiesOnScreenMs,
      safety,
      safetyStartMax: Math.max(...safety.map((s) => s.start ?? 99999)),
      dupes: Object.entries(urls).filter(([, n]) => n > 1),
      calls: calls.length,
      writes,
      first14: calls.slice(0, 14).map((c) => `${c.start}-${c.end ?? '?'} ${c.url.slice(0, 90)}`),
    };
    note4('0076-coldChunk', row);
    record4({ kind: '0076-coldChunk', ...row });
    expect.soft(held.length, 'a chunk was really held (cold path exercised)').toBeGreaterThan(0);
    expect.soft(safety.every((s) => s.n === 1), 'each safety URL once').toBe(true);
    expect.soft(row.safetyStartMax, '8 safety reads start from the loading shell (< 1 s)').toBeLessThan(1000);
    expect.soft(row.dupes, 'no duplicate /ws/ calls with a chunk slower than EARLY_TTL_MS').toEqual([]);
    expect(writes).toBe(0);
    await ctx.close();
  });
});
