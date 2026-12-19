/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// Maintained spec (TASK-0068): was ui-tester-verify21-queues.spec.ts. Output: tests/e2e/artifacts/$E2E_RUN (default latest), see fixtures RUN_OUT.
/**
 * ui-tester VERIFY21, TASK-0059 queue admin live check as `super_admin` (bundle 567f3398d3d7):
 * add / edit / retire a "ZZ UI test queue", duplicate-name block, double-tap save, new queue on the Queue board and in
 * Add to queue without reload, retire blocked while patients wait (confirm step only, real queues are never retired:
 * every DELETE except the test queue's is aborted), offline, 44 px targets + axe at 360x800 light and dark.
 * Writes: only POST/DELETE /queue for the ZZ test queue; every other write is aborted. The test queue is retired at the end
 * (and again in afterAll by admin REST if a step failed).
 */
import { REST, adminApi, expect, isChartWrite, test, type Page } from '../fixtures';
import { GIGI, append, axe, controls, go, newCtx, shot } from './persona-lib';

const NAME = 'ZZ UI test queue';
const NAME2 = 'ZZ UI test queue edited';
const created: Array<string> = [];

async function press(l: import('@playwright/test').Locator): Promise<string> {
  if (await l.isDisabled().catch(() => false)) {
    return 'disabled';
  }
  await l.click({ timeout: 5000 }).catch(() => undefined);
  return 'clicked';
}

async function small(page: Page) {
  return (await controls(page)).filter((c) => c.h < 44 || c.w < 44).map((c) => `${c.name || c.testid} ${c.w}x${c.h}`);
}

test.afterAll(async () => {
  const api = await adminApi();
  const r = await api.get(`${REST}/queue?v=custom:(uuid,name)`);
  const list = ((await r.json()).results ?? []) as Array<{ uuid: string; name: string }>;
  for (const q of list.filter((x) => x.name.startsWith('ZZ UI test queue'))) {
    const d = await api.delete(`${REST}/queue/${q.uuid}?reason=VERIFY21%20cleanup`);
    append('queues.jsonl', { step: 'cleanup', uuid: q.uuid, name: q.name, status: d.status() });
  }
  await api.dispose();
});

test('@queues super_admin', async ({ browser }) => {
  test.setTimeout(900_000);
  const { ctx, page } = await newCtx(browser, 'login-super_admin', { width: 360, height: 800 }, 'light', false);
  const writes: Array<string> = [];
  const blocked: Array<string> = [];
  await ctx.route('**/ws/**', async (route) => {
    const r = route.request();
    if (!isChartWrite(r)) {
      return route.continue();
    }
    const u = r.url().replace(/^.*\/ws\//, '/ws/');
    const isQueue = /\/ws\/rest\/v1\/queue(\/[0-9a-f-]+)?(\?|$)/.test(u);
    const body = r.postData() ?? '';
    const ours = isQueue && (body.includes('ZZ UI test queue') || created.some((c) => u.includes(c)));
    if (ours) {
      writes.push(`${r.method()} ${u} ${body.slice(0, 160)}`);
      return route.continue();
    }
    blocked.push(`${r.method()} ${u}`);
    return route.abort('failed');
  });
  const rec = (step: string, data: Record<string, unknown>) => append('queues.jsonl', { step, ...data });
  const names = async () => (await controls(page)).map((c) => c.name);

  // list
  await go(page, '/queue/manage');
  rec('list', { controls: await names(), text: (await page.locator('main').innerText()).replace(/\s+/g, ' ').slice(0, 500), small: await small(page), axe: await axe(page), shot: await shot(page, 'q-360-light-list') });

  // add
  await page.getByRole('button', { name: /^Add queue$/ }).first().click();
  await page.waitForTimeout(1000);
  const sheet = page.getByRole('dialog').last();
  rec('add sheet', { controls: await names(), small: await small(page), axe: await axe(page), shot: await shot(page, 'q-360-light-add-sheet') });
  // empty save: field errors
  const emptyPress = await press(sheet.getByRole('button', { name: /^Add queue$/ }));
  await page.waitForTimeout(600);
  rec('add empty', { press: emptyPress, text: (await sheet.innerText()).replace(/\s+/g, ' ').slice(0, 500), writes: [...writes] });
  await sheet.getByLabel(/^Name/).fill(NAME);
  await sheet.getByLabel(/Description/).fill('VERIFY21 test, retire me');
  await sheet.getByText(/^Triage$/).first().click();
  const before = writes.length;
  const save = sheet.getByRole('button', { name: /^Add queue$/ });
  await save.dblclick().catch(() => undefined); // double tap: one queue only
  await page.waitForTimeout(3000);
  const posts = writes.slice(before);
  const toast = (await page.locator('[role="status"], [role="alert"]').allInnerTexts().catch(() => [])).join(' | ');
  const api = await adminApi();
  const list = ((await (await api.get(`${REST}/queue?v=custom:(uuid,name,description,location:(display),service:(display))`)).json()).results ?? []) as Array<any>;
  const mine = list.filter((q) => q.name === NAME);
  created.push(...mine.map((q) => q.uuid));
  rec('add', { posts, toast, serverCopies: mine.length, server: mine, rowShown: (await names()).includes(`Edit ${NAME}`), shot: await shot(page, 'q-360-light-added') });

  // shows on the Queue board and in Add to queue without reload (in-app navigation)
  await page.getByRole('link', { name: /^Queue$/ }).first().click().catch(() => undefined);
  await page.waitForTimeout(2000);
  const board = (await names()).filter((x) => x.startsWith('ZZ UI'));
  rec('queue board', { at: page.url().split('agenticmrs')[1], chips: board, shot: await shot(page, 'q-360-light-board') });
  await page.evaluate((p) => {
    window.history.pushState({}, '', p);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, `/openmrs/spa/agenticmrs/patient/${GIGI}/summary`);
  await page.waitForTimeout(4000);
  const addBtn = page.getByRole('button', { name: /^Add to queue$/ }).first();
  let inSheet: Array<string> = [];
  if (await addBtn.isVisible().catch(() => false)) {
    await addBtn.click();
    await page.waitForTimeout(1500);
    inSheet = (await page.getByRole('dialog').last().innerText().catch(() => '')).split('\n').filter((l) => /ZZ UI|Triage|Consultation|^Test/.test(l));
    await shot(page, 'q-360-light-addtoqueue-sheet');
    await page.keyboard.press('Escape');
  }
  rec('add to queue sheet', { at: page.url().split('agenticmrs')[1], options: inSheet });

  // duplicate name at the same location: blocked on the phone
  await go(page, '/queue/manage');
  await page.getByRole('button', { name: /^Add queue$/ }).first().click();
  await page.waitForTimeout(800);
  const s2 = page.getByRole('dialog').last();
  await s2.getByLabel(/^Name/).fill(NAME);
  await s2.getByText(/^Triage$/).first().click();
  const b2 = writes.length;
  const dupPress = await press(s2.getByRole('button', { name: /^Add queue$/ }));
  await page.waitForTimeout(1500);
  rec('duplicate', { press: dupPress, text: (await s2.innerText()).replace(/\s+/g, ' ').slice(0, 400), posts: writes.slice(b2), shot: await shot(page, 'q-360-light-duplicate') });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(600);
  // case / spacing variant
  await go(page, '/queue/manage');
  await page.getByRole('button', { name: /^Add queue$/ }).first().click();
  await page.waitForTimeout(800);
  const s2b = page.getByRole('dialog').last();
  await s2b.getByLabel(/^Name/).fill('  zz ui TEST queue ');
  await s2b.getByText(/^Triage$/).first().click();
  const b2b = writes.length;
  const dupPress2 = await press(s2b.getByRole('button', { name: /^Add queue$/ }));
  await page.waitForTimeout(1500);
  rec('duplicate case', { press: dupPress2, text: (await s2b.innerText()).replace(/\s+/g, ' ').slice(0, 300), posts: writes.slice(b2b) });
  const extra = ((await (await api.get(`${REST}/queue?v=custom:(uuid,name)`)).json()).results ?? []).filter((q: any) => /zz ui test queue/i.test(q.name) && !created.includes(q.uuid));
  created.push(...extra.map((q: any) => q.uuid));
  await page.keyboard.press('Escape');

  // edit
  await go(page, '/queue/manage');
  await page.getByRole('button', { name: `Edit ${NAME}` }).click();
  await page.waitForTimeout(1000);
  const s3 = page.getByRole('dialog').last();
  rec('edit sheet', { controls: await names(), small: await small(page), axe: await axe(page), shot: await shot(page, 'q-360-light-edit-sheet') });
  await s3.getByLabel(/^Name/).fill(NAME2);
  const b3 = writes.length;
  await s3.getByRole('button', { name: /^Save changes$/ }).click();
  await page.waitForTimeout(2500);
  const after = ((await (await api.get(`${REST}/queue/${created[0]}?v=custom:(uuid,name,description)`)).json()) ?? {}) as any;
  rec('edit', { posts: writes.slice(b3), toast: (await page.locator('[role="status"], [role="alert"]').allInnerTexts().catch(() => [])).join(' | '), server: after, rowShown: (await names()).includes(`Edit ${NAME2}`) });

  // retire blocked while patients wait: open the confirm step on a real queue, never confirm (DELETE aborted anyway)
  await go(page, '/queue/manage');
  await page.getByRole('button', { name: 'Edit Outpatient Consultation' }).click();
  await page.waitForTimeout(800);
  await page.getByRole('button', { name: /^Retire queue…$/ }).click();
  await page.waitForTimeout(2500);
  const conf = page.getByRole('dialog').last();
  const retireBtn = conf.getByRole('button', { name: /^Retire queue$/ });
  rec('retire blocked', {
    text: (await conf.innerText()).replace(/\s+/g, ' ').slice(0, 400),
    retireVisible: await retireBtn.isVisible().catch(() => false),
    retireDisabled: await retireBtn.isDisabled().catch(() => null),
    blockedWrites: [...blocked],
    shot: await shot(page, 'q-360-light-retire-blocked'),
  });
  const keep = conf.getByRole('button', { name: /^Keep queue$/ });
  if (await keep.isVisible().catch(() => false)) {
    await keep.click();
  } else {
    await page.keyboard.press('Escape');
  }

  // offline
  await go(page, '/queue/manage');
  await ctx.setOffline(true);
  await page.waitForTimeout(1500);
  const offTxt = (await page.locator('main').innerText()).replace(/\s+/g, ' ').slice(0, 300);
  const addOff = page.getByRole('button', { name: /^Add queue$/ }).first();
  const addOffDisabled = await addOff.isDisabled().catch(() => null);
  let offSheet = '';
  if (!addOffDisabled && (await addOff.isVisible().catch(() => false))) {
    await addOff.click();
    await page.waitForTimeout(800);
    offSheet = (await page.getByRole('dialog').last().innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 300);
    await page.keyboard.press('Escape');
  }
  rec('offline', { text: offTxt, addDisabled: addOffDisabled, sheet: offSheet, shot: await shot(page, 'q-360-light-offline') });
  await ctx.setOffline(false);
  await page.waitForTimeout(1500);

  // retire the test queue (the only real retire)
  await go(page, '/queue/manage');
  await page.getByRole('button', { name: `Edit ${NAME2}` }).click();
  await page.waitForTimeout(800);
  await page.getByRole('button', { name: /^Retire queue…$/ }).click();
  await page.waitForTimeout(2000);
  const c2 = page.getByRole('dialog').last();
  const t2 = (await c2.innerText()).replace(/\s+/g, ' ').slice(0, 300);
  await shot(page, 'q-360-light-retire-confirm');
  const b4 = writes.length;
  await c2.getByRole('button', { name: /^Retire queue$/ }).click();
  await page.waitForTimeout(2500);
  const g = await api.get(`${REST}/queue/${created[0]}`);
  rec('retire', { confirmText: t2, deletes: writes.slice(b4), toast: (await page.locator('[role="status"], [role="alert"]').allInnerTexts().catch(() => [])).join(' | '), rowGone: !(await names()).some((x) => x.startsWith('Edit ZZ UI')), serverGet: g.status() });
  rec('write log', { writes, blocked });
  await api.dispose();
  await ctx.close();
  expect(created.length).toBeGreaterThan(0);
});

for (const theme of ['light', 'dark'] as const) {
  test(`@queues-targets 360x800 ${theme}`, async ({ browser }) => {
    const { ctx, page } = await newCtx(browser, 'login-super_admin', { width: 360, height: 800 }, theme);
    await go(page, '/queue/manage');
    const list = { small: await small(page), axe: await axe(page), shot: await shot(page, `q-360-${theme}-list`) };
    await page.getByRole('button', { name: /^Add queue$/ }).first().click();
    await page.waitForTimeout(1000);
    const add = { small: await small(page), axe: await axe(page), shot: await shot(page, `q-360-${theme}-add-sheet`) };
    await page.keyboard.press('Escape');
    await page.waitForTimeout(600);
    await page.getByRole('button', { name: 'Edit Test' }).click();
    await page.waitForTimeout(800);
    await page.getByRole('button', { name: /^Retire queue…$/ }).click();
    await page.waitForTimeout(2000);
    const confirm = { small: await small(page), axe: await axe(page), shot: await shot(page, `q-360-${theme}-retire-confirm`) };
    append('queues.jsonl', { step: `targets ${theme}`, list, add, confirm });
    await ctx.close();
  });
}
