/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * ui-tester VERIFY28 (TASK-0065 / TASK-0066 live: module 1.4.1, roles v8): order acknowledgement per persona login.
 *  @orderack  per login, on a generated patient (admin REST: visit at the session location, WBC + Hb test orders and an
 *             Albendazole drug order):
 *     nurse / pharmacist / lab_tech / super_admin (switch 1):
 *       Tasks "Orders to acknowledge" (admin: scope chips) -> the row for the test patient -> Acknowledge -> toast with Undo ->
 *       server has 1 ack in the persona's scope -> Undo -> 0 -> the row is back. Then the work screen (chart Orders for the
 *       nurse / admin, Laboratory for the lab tech, Dispensing for the pharmacist): Acknowledge -> "Acknowledged by … (scope)".
 *       Lost reply (response dropped after the server stored it): "Not confirmed…" -> Try again = the same uuid, one row.
 *       Pharmacist: the Dispense sheet warns "Not verified by a pharmacist yet." (Dispense still enabled) until acknowledged.
 *     doctor / midlevel / clerk (switch 0): no Acknowledge control, no ack line, no Tasks section, no orderack write.
 * Ack rows created are listed in results/ack-created.jsonl and deleted by their own login at the end; tools/verify28_cleanup.py
 * removes anything left on the "Zzwa" test orders. Results: results/orderack.jsonl.
 * Run: V28_VP=390x844 V28_THEME=light npx playwright test specs/order-ack.spec.ts --project=phone-390x844-light
 */
import { REST, expect, test, type Page } from '../fixtures';
import { LOGINS, append, axe, newCtx, personaFile, shot } from './persona-lib';
import { adminApi, controlNames, go, j, restPatient, sweep, tapNamed, textMark, textsSince, watchTexts } from './writes-lib';

const VP = (process.env.V28_VP ?? '390x844').split('x').map(Number);
const THEME = (process.env.V28_THEME ?? 'light') as 'light' | 'dark';
const CFG = `${VP[0]}x${VP[1]}-${THEME}`;
const ONLY = (process.env.V28_LOGINS ?? '').split(',').filter(Boolean);
const RUN_LOGINS = ONLY.length ? LOGINS.filter((l) => ONLY.includes(l.key)) : LOGINS;
const ACK_RE = /\/ws\/rest\/v1\/agenticmrs\/orderack(\?|$)/;

for (const login of RUN_LOGINS) {
  test(`@orderack ${login.key} ${CFG}`, async ({ browser }) => {
    test.setTimeout(900_000);
    const pf = personaFile(login.file) as any;
    const on = pf.show['order.acknowledge'] === 1;
    const scopes: Array<string> = pf.acknowledge_scope_keys ?? [];
    const api = await adminApi();
    const P = await restPatient(api, { visit: true, orders: true });
    const names = { wbc: 'White blood cells', hb: /^(Haemoglobin|Hemoglobin)/, drug: 'Albendazole' };
    const { ctx, page } = await newCtx(browser, login.key, { width: VP[0], height: VP[1] }, THEME, false);
    await watchTexts(page);
    const errs: Array<string> = [];
    page.on('pageerror', (e) => errs.push(e.message.slice(0, 200)));
    const reqs: Array<string> = [];
    const acks: Array<string> = [];
    const postedUuids: Array<string> = [];
    page.on('request', (r) => {
      if (/\/orderack/.test(r.url()) && r.method() === 'POST') {
        try {
          postedUuids.push(r.postDataJSON()?.uuid ?? '');
        } catch {
          postedUuids.push('');
        }
      }
    });
    page.on('response', async (r) => {
      if (!/\/orderack/.test(r.url())) return;
      reqs.push(`${r.request().method()} ${r.status()} ${r.url().replace(/^.*\/ws\/rest\/v1\//, '').replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ':id').slice(0, 90)}`);
      if (r.request().method() === 'POST' && r.status() < 300) {
        const u = (await r.json().catch(() => ({})))?.uuid;
        if (u) {
          acks.push(u);
          append('ack-created.jsonl', { cfg: CFG, login: login.key, uuid: u });
        }
      }
    });
    const steps: Array<Record<string, unknown>> = [];
    const rec = async (name: string, fn: () => Promise<Record<string, unknown>>) => {
      try {
        const d = await fn();
        const ok = !d.__fail;
        const row: Record<string, unknown> = { name, verdict: ok ? 'PASS' : 'FAIL', ...d };
        if (!ok) row.shot = await shot(page, `orderack-${CFG}-${login.key}-${name.replace(/\W+/g, '_').slice(0, 40)}`);
        steps.push(row);
      } catch (e) {
        steps.push({ name, verdict: 'FAIL', error: String((e as Error).message).split('\n').slice(0, 2).join(' | ').slice(0, 300), shot: await shot(page, `orderack-${CFG}-${login.key}-${name.replace(/\W+/g, '_').slice(0, 40)}`).catch(() => ''), controls: (await controlNames(page).catch(() => [])).slice(0, 30) });
      }
    };
    const waitText = async (t0: number, re: RegExp, ms = 15_000) => {
      const until = Date.now() + ms;
      while (Date.now() < until) {
        const hit = (await textsSince(page, t0)).find((t) => t.length < 300 && re.test(t));
        if (hit) return hit;
        await page.waitForTimeout(250);
      }
      return '';
    };
    const serverAcks = async (order: string) => ((await j(api, `${REST}/agenticmrs/orderack?order=${order}`)).results ?? []).map((a: any) => `${a.scope}:${a.user?.display ?? a.acknowledgedBy?.display ?? ''}`);
    const axeOut: Record<string, unknown> = {};
    /** The <li> of the Tasks row for the test patient (Show more until it is there). */
    const tasksRow = async (what: RegExp | string) => {
      for (let i = 0; i < 12; i++) {
        const row = page.locator('li').filter({ has: page.getByRole('button', { name: new RegExp(`^${P.name}, `) }) }).filter({ hasText: what });
        if (await row.count()) return row.first();
        const more = page.getByRole('button', { name: /^Show more \(\d+ of \d+\)$/ });
        if (!(await more.isVisible().catch(() => false))) break;
        await more.click();
        await page.waitForTimeout(1500);
      }
      return null;
    };

    if (on) {
      // ---------------- Tasks list: acknowledge + Undo
      const pick = scopes.includes('pharmacist') && !scopes.includes('nurse') ? 'drug' : scopes.includes('lab') && !scopes.includes('nurse') ? 'wbc' : 'wbc';
      await rec('Tasks: "Orders to acknowledge" -> Acknowledge on the test patient\'s row -> toast + Undo -> undone', async () => {
        await go(page, '/tasks');
        const at = new URL(page.url()).pathname.replace(/^\/openmrs\/spa\/agenticmrs/, '');
        if (at.startsWith('/lab')) {
          // lab-only mode (VERIFY26/27): /tasks opens Laboratory; its To do rows carry Acknowledge (checked below)
          const rowAcks = (await controlNames(page)).filter((x) => /^Acknowledge /.test(x)).length;
          return { ...(rowAcks ? {} : { __fail: true }), note: 'lab-only mode: /tasks -> /lab, no Tasks section; the Laboratory To do list is the lab pending list', redirectedTo: at, laboratoryAcknowledgeButtons: rowAcks };
        }
        await page.getByText('Orders to acknowledge').first().waitFor({ timeout: 20_000 });
        const chips = await page.getByRole('group', { name: 'Whose orders to acknowledge' }).getByRole('button').allInnerTexts().catch(() => []);
        let clerkEmpty: string | null = null;
        if (chips.length) {
          // admin: the front desk list is empty with the "saved as letters" line; then the nurse list
          await page.getByRole('group', { name: 'Whose orders to acknowledge' }).getByRole('button', { name: /^Front desk/ }).click();
          await page.waitForTimeout(2000);
          clerkEmpty = /saved as letters/.test(await page.locator('main').innerText()) ? 'saved as letters line' : 'no line';
          await page.getByRole('group', { name: 'Whose orders to acknowledge' }).getByRole('button', { name: /^Nurse/ }).click();
          await page.waitForTimeout(2000);
        }
        const target = pick === 'drug' ? names.drug : names.wbc;
        const row = await tasksRow(target);
        if (!row) return { __fail: true, why: 'test patient row not on the list', chips };
        const s0 = await shot(page, `orderack-${CFG}-${login.key}-tasks`);
        axeOut.tasks = await axe(page);
        const t0 = await textMark(page);
        const n0 = acks.length;
        await row.getByRole('button', { name: /^Acknowledge / }).click();
        const toast = await waitText(t0, /^Acknowledged\. Saved with your name and the time\./);
        const order = pick === 'drug' ? P.orders.drug : P.orders.wbc;
        const after = await serverAcks(order);
        const badge = await row.getByText('Acknowledged', { exact: true }).isVisible().catch(() => false);
        const undo = page.getByRole('button', { name: /^Undo acknowledgement of / });
        const undoShown = await undo.isVisible().catch(() => false);
        const t1 = await textMark(page);
        if (undoShown) await undo.click();
        const undone = await waitText(t1, /^Acknowledgement undone\./);
        const afterUndo = await serverAcks(order);
        await go(page, '/tasks');
        if (chips.length) {
          await page.getByRole('group', { name: 'Whose orders to acknowledge' }).getByRole('button', { name: /^Nurse/ }).click();
          await page.waitForTimeout(1500);
        }
        const back = Boolean(await tasksRow(target));
        const ok = Boolean(toast) && acks.length === n0 + 1 && after.length === 1 && badge && undoShown && Boolean(undone) && afterUndo.length === 0 && back;
        return { ...(ok ? {} : { __fail: true }), chips, clerkEmpty, toast, serverAfter: after, badge, undoShown, undone, serverAfterUndo: afterUndo, rowBack: back, shot: s0 };
      });

      // ---------------- work screen
      if (scopes.includes('nurse')) {
        await rec('chart Orders: every active row has Acknowledge / a line; Acknowledge -> "Acknowledged by … (scope)"', async () => {
          await go(page, `/patient/${P.uuid}/orders`);
          await page.waitForTimeout(1500);
          const buttons = (await controlNames(page)).filter((x) => /^Acknowledge /.test(x));
          await page.getByRole('button', { name: 'Acknowledge White blood cells' }).click();
          await page.waitForTimeout(2500);
          const lines = await page.getByTestId('order-ack-line').allInnerTexts();
          const s = await shot(page, `orderack-${CFG}-${login.key}-orders`);
          axeOut.orders = await axe(page);
          const ok = buttons.length >= 3 && lines.some((l) => /^Acknowledged by .*\((nurse|lab)\)/.test(l.trim()));
          return { ...(ok ? {} : { __fail: true }), buttons, lines, server: await serverAcks(P.orders.wbc), shot: s };
        });
        if (login.key === 'login-super_admin') {
          await rec('admin chart Orders: drug row = pharmacist scope', async () => {
            await go(page, `/patient/${P.uuid}/orders`);
            const b = page.getByRole('button', { name: /^Acknowledge Albendazole/ });
            await b.first().click();
            await page.waitForTimeout(2500);
            const server = await serverAcks(P.orders.drug);
            const lines = await page.getByTestId('order-ack-line').allInnerTexts();
            return { ...(server.some((x: string) => x.startsWith('pharmacist')) ? {} : { __fail: true }), server, lines };
          });
        }
        await rec('lost reply: "Not confirmed…" -> Try again = same uuid, one row', async () => {
          await go(page, `/patient/${P.uuid}/orders`);
          let dropped = 0;
          await page.route(ACK_RE, async (r) => {
            if (r.request().method() === 'POST' && dropped === 0) {
              dropped++;
              await r.fetch().catch(() => undefined);
              return r.abort('failed');
            }
            return r.continue();
          });
          const p0 = postedUuids.length;
          const t0 = await textMark(page);
          const btn = page.getByRole('button', { name: /^Acknowledge (Haemoglobin|Hemoglobin)/ });
          await btn.first().click();
          const notConfirmed = await waitText(t0, /(Not confirmed\.|Acknowledged\. Saved)/);
          const s = await shot(page, `orderack-${CFG}-${login.key}-lost`);
          let retried = false;
          const tryAgain = page.getByRole('button', { name: /^Try again: acknowledge / });
          if (await tryAgain.isVisible().catch(() => false)) {
            retried = true;
            await tryAgain.click();
            await page.waitForTimeout(2500);
          }
          await page.unroute(ACK_RE);
          const sent = postedUuids.slice(p0);
          const server = await serverAcks(P.orders.hb);
          const ok = dropped === 1 && server.length === 1 && new Set(sent).size === 1;
          return { ...(ok ? {} : { __fail: true }), firstOutcome: notConfirmed, tryAgainShown: retried, postedUuids: sent.length, sameUuid: new Set(sent).size === 1, server, shot: s };
        });
      }
      if (scopes.includes('lab') && !scopes.includes('nurse')) {
        await rec('Laboratory: To do row Acknowledge (next to Start test) -> request sheet "Acknowledged by … (lab)"', async () => {
          await go(page, '/lab');
          await page.waitForTimeout(1500);
          for (let k = 0; k < 6; k++) {
            await page.mouse.wheel(0, 900);
            await page.waitForTimeout(300);
          }
          const row = page.locator('li').filter({ has: page.getByRole('button', { name: new RegExp(`for ${P.name}`) }) }).filter({ hasText: 'White blood cells' });
          if (!(await row.count())) return { __fail: true, why: 'no lab row for the test patient', controls: (await controlNames(page)).slice(0, 30) };
          const ackBtn = row.first().getByRole('button', { name: /^Acknowledge / });
          const shown = await ackBtn.isVisible().catch(() => false);
          const s0 = await shot(page, `orderack-${CFG}-${login.key}-lab`);
          axeOut.lab = await axe(page);
          await ackBtn.click();
          await page.waitForTimeout(2500);
          await tapNamed(page, new RegExp(`^Open White blood cells for ${P.name}`));
          await page.waitForTimeout(2000);
          const sheet = (await page.getByRole('dialog').last().innerText().catch(() => '')).replace(/\s+/g, ' ');
          const startTest = await page.getByRole('dialog').last().getByRole('button', { name: 'Start test' }).isVisible().catch(() => false);
          const s1 = await shot(page, `orderack-${CFG}-${login.key}-lab-sheet`);
          axeOut.labSheet = await axe(page);
          await page.keyboard.press('Escape');
          const server = await serverAcks(P.orders.wbc);
          const ok = shown && /Acknowledged by .*\(lab\)/.test(sheet) && server.some((x: string) => x.startsWith('lab'));
          return { ...(ok ? {} : { __fail: true }), rowAcknowledge: shown, sheetLine: (sheet.match(/Acknowledged by [^·]*\(lab\)[^A-Z]*/) ?? [''])[0], startTestStillThere: startTest, server, shots: [s0, s1] };
        });
        await rec('lost reply on Laboratory: Try again = same uuid, one row', async () => {
          await go(page, '/lab');
          for (let k = 0; k < 6; k++) {
            await page.mouse.wheel(0, 900);
            await page.waitForTimeout(300);
          }
          let dropped = 0;
          await page.route(ACK_RE, async (r) => {
            if (r.request().method() === 'POST' && dropped === 0) {
              dropped++;
              await r.fetch().catch(() => undefined);
              return r.abort('failed');
            }
            return r.continue();
          });
          const p0 = postedUuids.length;
          const t0 = await textMark(page);
          const row = page.locator('li').filter({ has: page.getByRole('button', { name: new RegExp(`for ${P.name}`) }) }).filter({ hasText: /(Haemoglobin|Hemoglobin)/ });
          await row.first().getByRole('button', { name: /^Acknowledge / }).click();
          const first = await waitText(t0, /(Not confirmed\.|Acknowledged\. Saved)/);
          const tryAgain = page.getByRole('button', { name: /^Try again: acknowledge / });
          const retried = await tryAgain.isVisible().catch(() => false);
          if (retried) await tryAgain.click();
          await page.waitForTimeout(2500);
          await page.unroute(ACK_RE);
          const sent = postedUuids.slice(p0);
          const server = await serverAcks(P.orders.hb);
          const ok = dropped === 1 && server.length === 1 && new Set(sent).size === 1;
          return { ...(ok ? {} : { __fail: true }), firstOutcome: first, tryAgainShown: retried, posted: sent.length, server };
        });
      }
      if (scopes.includes('pharmacist') && !scopes.includes('nurse')) {
        await rec('Dispensing: row Acknowledge; sheet warns "Not verified by a pharmacist yet." (Dispense enabled) -> Acknowledge -> line (pharmacist)', async () => {
          await go(page, '/dispensing');
          await page.waitForTimeout(1500);
          for (let k = 0; k < 6; k++) {
            await page.mouse.wheel(0, 900);
            await page.waitForTimeout(300);
          }
          const rowAck = await page.locator('li').filter({ has: page.getByRole('button', { name: new RegExp(`for ${P.name}`) }) }).getByRole('button', { name: /^Acknowledge / }).count();
          const s0 = await shot(page, `orderack-${CFG}-${login.key}-dispensing`);
          await tapNamed(page, new RegExp(`^Open Albendazole Co 400mg for ${P.name}`));
          await page.waitForTimeout(2000);
          const dlg = page.getByRole('dialog').last();
          const before = (await dlg.innerText().catch(() => '')).replace(/\s+/g, ' ');
          const warn = /Not verified by a pharmacist yet\./.test(before);
          const dispenseEnabled = await dlg.getByRole('button', { name: 'Dispense', exact: true }).isEnabled().catch(() => false);
          const s1 = await shot(page, `orderack-${CFG}-${login.key}-dispense-warning`);
          axeOut.dispenseSheet = await axe(page);
          await dlg.getByRole('button', { name: /as verified$/ }).click();
          await page.waitForTimeout(2500);
          const after = (await dlg.innerText().catch(() => '')).replace(/\s+/g, ' ');
          const s2 = await shot(page, `orderack-${CFG}-${login.key}-dispense-verified`);
          await page.keyboard.press('Escape');
          const server = await serverAcks(P.orders.drug);
          const ok = rowAck >= 1 && warn && dispenseEnabled && /Acknowledged by .*\(pharmacist\)/.test(after) && !/Not verified by a pharmacist yet\./.test(after) && server.some((x: string) => x.startsWith('pharmacist'));
          return { ...(ok ? {} : { __fail: true }), rowAcknowledge: rowAck, warning: warn, dispenseEnabled, afterLine: (after.match(/Acknowledged by [^.]*\(pharmacist\)/) ?? [''])[0], server, shots: [s0, s1, s2] };
        });
        await rec('chart Orders (pharmacist): Acknowledge on drug rows only', async () => {
          await go(page, `/patient/${P.uuid}/orders`);
          await page.waitForTimeout(1500);
          const buttons = (await controlNames(page)).filter((x) => /^Acknowledge /.test(x));
          const lines = await page.getByTestId('order-ack-line').allInnerTexts();
          const testRow = buttons.filter((x) => /White blood|Haemoglobin|Hemoglobin/.test(x));
          const ok = testRow.length === 0 && lines.some((l) => /\(pharmacist\)/.test(l));
          return { ...(ok ? {} : { __fail: true }), buttons, lines };
        });
      }
    } else {
      // ---------------- switch 0: nothing anywhere
      await rec('no Acknowledge control / ack line / Tasks section / orderack write', async () => {
        const seen: Record<string, unknown> = {};
        for (const r of ['/tasks', `/patient/${P.uuid}/orders`, '/lab', '/dispensing']) {
          await go(page, r);
          const n = (await controlNames(page)).filter((x) => /^(Acknowledge|Try again: acknowledge|Undo acknowledgement)/.test(x));
          const lines = await page.getByTestId('order-ack-line').count();
          const txt = await page.locator('main').innerText().catch(() => '');
          seen[r.replace(P.uuid, 'P')] = { buttons: n, lines, section: /Orders to acknowledge/.test(txt), notVerified: /Not verified by a pharmacist/.test(txt) };
        }
        const any = Object.values(seen).some((x: any) => x.buttons.length || x.lines || x.section);
        const writes = reqs.filter((x) => !x.startsWith('GET'));
        return { ...(any || writes.length ? { __fail: true } : {}), seen, orderackRequests: reqs };
      });
    }
    // delete this login's acks (own login; the server refuses another user's delete)
    const del: Array<string> = [];
    for (const u of acks) del.push(`${u.slice(0, 8)} ${(await ctx.request.delete(`${REST}/agenticmrs/orderack/${u}?reason=VERIFY28%20cleanup`)).status()}`);
    append('orderack.jsonl', { cfg: CFG, login: login.key, switch: pf.show['order.acknowledge'], scopes, steps, orderackRequests: reqs, axe: axeOut, pageErrors: errs, cleanupDeletes: del });
    await ctx.close();
    const left = await sweep(api, `orderack ${login.key} ${CFG}`);
    await api.dispose();
    expect(left).toBe(0);
    expect(steps.filter((s) => s.verdict !== 'PASS').map((s) => s.name)).toEqual([]);
  });
}
