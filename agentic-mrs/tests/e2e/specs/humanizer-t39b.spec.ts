/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * TASK-0039 Lane B (humanizer), every project (360x800 / 390x844, light / dark). WRITE-FREE: every REST/FHIR write is
 * answered by the test (never reaches the server) and its body is kept, so the request shape is asserted with 0 rows
 * left behind. #2 per-vital dates · #3 one "Values checked" for a critical set, 200 % · #4 Send to (2 taps, one
 * transition with newQueue + newPriority) · #6 Immunizations schedule + 3 vaccines in one Save · #7 Book from the
 * summary, "In 3 months", 09:00, provider = me, chips wrap at 200 % · #10 visit cards.
 * Synthetic patients only (Synthea names with digits, or the seeded "Test Scenario-*" patients).
 */
import { AxeBuilder, expect, test, type Page } from '../fixtures';

const TRIAGE = { uuid: '15ebfa74-0fbf-48ae-a9f1-6517315c0072', name: 'Test Scenario-Triage' };
const CHILD = { uuid: 'c6f58bbd-cf47-4cc6-a47b-05e5c20c8d3a', name: 'Test Scenario-Child' };
const DMHTN = { uuid: 'cac64717-ad19-4485-a50d-519f95e886c2', name: 'Test Scenario-DMHTN' };
const D = { uuid: '04719978-b3c0-4520-ace1-7976fb167e42', name: 'Shamika26 Nikolaus26' };
const CONSULT = '13b656d3-e141-11ee-bad2-0242ac120002';
const URGENT = 'dc3492ef-24a5-4fd9-b58d-4fd2acf7071f';

function synthetic(p: { name: string }) {
  expect(p.name, 'synthetic patients only').toMatch(/\d|^Test Scenario-/);
}

type Sent = { method: string; url: string; body: unknown };
async function captureWrites(page: Page): Promise<Array<Sent>> {
  const sent: Array<Sent> = [];
  await page.route(/\/ws\/(rest|fhir2)\//, async (route) => {
    const r = route.request();
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(r.method()) || /\/session(\?|$)|\/appointments\/search|\/conceptreferences/.test(r.url())) {
      return route.fallback();
    }
    let body: unknown = r.postData();
    try {
      body = JSON.parse(r.postData() ?? '');
    } catch {
      /* keep text */
    }
    sent.push({ method: r.method(), url: r.url(), body });
    // answered here (never sent): the screens then show their own error, which is fine for a write-free check
    return route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":{"message":"e2e: not sent"}}' });
  });
  return sent;
}
async function axe(page: Page, what: string) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  expect.soft(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`), `axe on ${what}`).toEqual([]);
}
async function doubleText(page: Page) {
  await page.evaluate(() => {
    const els = [...document.querySelectorAll<HTMLElement>('body *')];
    const sizes = els.map((e) => parseFloat(getComputedStyle(e).fontSize));
    els.forEach((e, i) => e.style.setProperty('font-size', `${sizes[i] * 2}px`, 'important'));
  });
  await page.waitForTimeout(600);
}
const noSidewaysScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

test.describe('TASK-0039 Lane B @t39b', () => {
  test('#4 hand-off from the chart: Send to… -> Send = 2 taps, one transition, Urgent suggested by critical vitals', async ({ app, page }, info) => {
    synthetic(TRIAGE);
    const sent = await captureWrites(page);
    await app.goto(`/patient/${TRIAGE.uuid}/summary`);
    await expect(page.getByText(/Waiting · Outpatient Triage/)).toBeVisible();
    app.resetTaps();
    await app.tap(page.getByTestId('chart-send-to'));
    const sheet = page.getByRole('dialog', { name: 'Send to another queue' });
    await expect(sheet.getByRole('radio', { name: 'Outpatient Consultation' })).toHaveAttribute('aria-checked', 'true');
    await expect(sheet.getByRole('radio', { name: 'Urgent', exact: true })).toHaveAttribute('aria-checked', 'true');
    await expect(sheet.getByTestId('urgent-suggested')).toBeVisible();
    await axe(page, 'send-to sheet');
    await app.shot(`t39b-send-to-${info.project.name}`);
    await app.tap(sheet.getByRole('button', { name: 'Send to Outpatient Consultation' }));
    await expect.poll(() => sent.filter((s) => /queue-entry\/transition/.test(s.url)).length).toBe(1);
    expect(app.taps).toBe(2);
    const body = sent.find((s) => /queue-entry\/transition/.test(s.url))!.body as Record<string, string>;
    expect(body).toMatchObject({ newQueue: CONSULT, newPriority: URGENT });
    expect(body.queueEntryToTransition).toBeTruthy();
    await expect(sheet.getByRole('alert')).toContainText('still in Outpatient Triage'); // the answered-500 path says what happened
  });

  test('#3 six critical vitals: badges with words, one "Values checked", 2 taps after typing; 200 % full-width flags', async ({ app, page }, info) => {
    synthetic(TRIAGE);
    const sent = await captureWrites(page);
    await app.goto(`/patient/${TRIAGE.uuid}/vitals`);
    for (const [label, v] of [
      ['Systolic', '84'],
      ['Diastolic', '50'],
      ['Pulse', '128'],
      ['Temperature', '39.4'],
      ['Respiratory rate', '28'],
      ['SpO₂', '88'],
    ]) {
      await page.getByLabel(new RegExp(`^${label}`)).first().fill(v);
    }
    await expect(page.locator('main')).not.toContainText(/\bERROR\b/);
    expect(await page.getByRole('checkbox').count()).toBe(0);
    const flagged = await page.locator('[data-testid^="crit-"]').count();
    expect(flagged).toBeGreaterThan(0);
    app.resetTaps();
    await app.tap(page.getByRole('button', { name: 'Save vitals' }));
    const sheet = page.getByRole('dialog', { name: /^Check (this value|\d+ values)$/ });
    await expect(sheet).toBeVisible();
    expect(await sheet.getByTestId('check-values-list').locator('li').count()).toBe(flagged);
    await axe(page, 'values-checked sheet');
    await app.shot(`t39b-values-checked-${info.project.name}`);
    await app.tap(sheet.getByRole('button', { name: 'Values checked, save' }));
    await expect.poll(() => sent.length).toBeGreaterThan(0);
    expect(app.taps).toBe(2);
    // 200 %: the BP flags span the row (audit: one-word columns)
    await doubleText(page);
    const widths = await page.locator('[data-testid^="crit-"]').evaluateAll((els) => els.map((e) => (e.parentElement as HTMLElement).getBoundingClientRect().width));
    const vw = page.viewportSize()!.width;
    expect(Math.min(...widths), 'no flag column narrower than half the screen').toBeGreaterThanOrEqual(vw / 2 - 40);
    expect(await noSidewaysScroll(page)).toBe(true);
  });

  test('#7 Book from the summary: sheet at once, "In 3 months", 09:00, provider = me; chips wrap at 200 %', async ({ app, page }, info) => {
    synthetic(DMHTN);
    const sent = await captureWrites(page);
    await app.goto(`/patient/${DMHTN.uuid}/summary`);
    const book = page.getByRole('button', { name: 'Book appointment' }).first();
    await book.scrollIntoViewIfNeeded();
    app.resetTaps();
    await app.tap(book);
    const sheet = page.getByRole('dialog', { name: 'Book appointment' });
    await expect(sheet).toBeVisible();
    expect(page.url()).toContain('/summary'); // no detour through the list
    const svc = sheet.getByRole('radio', { name: 'Outpatient Department' });
    if ((await svc.getAttribute('aria-checked')) !== 'true') {
      await app.tap(svc);
    }
    await app.tap(sheet.getByRole('button', { name: 'In 3 months' }));
    await expect(sheet.getByTestId('book-date-words')).toBeVisible();
    await expect(sheet.getByLabel('Time')).toHaveValue('09:00');
    await expect(sheet.getByRole('radio', { name: /^Me/ })).toHaveAttribute('aria-checked', 'true');
    await axe(page, 'booking sheet');
    await app.shot(`t39b-book-${info.project.name}`);
    await app.tap(sheet.getByRole('button', { name: 'Book', exact: true }));
    await expect.poll(() => sent.filter((s) => /\/appointment$/.test(s.url)).length).toBe(1);
    const body = sent.find((s) => /\/appointment$/.test(s.url))!.body as { providers: Array<{ uuid: string }>; startDateTime: string };
    expect(body.providers.length).toBe(1);
    const start = await page.evaluate((iso) => {
      const d = new Date(iso);
      return [d.getHours(), d.getMinutes(), Math.round((d.getTime() - Date.now()) / 86_400_000)];
    }, body.startDateTime);
    expect(start[0]).toBe(9);
    expect(start[1]).toBe(0);
    expect(start[2]).toBeGreaterThan(85);
    expect(start[2]).toBeLessThan(95);
    expect(app.taps).toBeLessThanOrEqual(4);
    await doubleText(page);
    const overflow = await sheet.getByRole('group', { name: 'Day' }).evaluate((g) => g.scrollWidth > g.clientWidth + 1);
    expect(overflow, 'Day chips wrap at 200 %').toBe(false);
  });

  test('#6 child: Immunizations from the menu, overdue from the schedule, 3 vaccines in one Save', async ({ app, page }, info) => {
    synthetic(CHILD);
    const sent = await captureWrites(page);
    await app.goto(`/patient/${CHILD.uuid}/summary`);
    await expect(page.getByTestId('imm-due-line')).toContainText('overdue');
    const menu = await app.openMenu();
    await app.tap(menu.getByRole('link', { name: /^Immunizations/ }));
    await expect(page).toHaveURL(/\/immunizations$/);
    await app.settle();
    await expect(page.getByTestId('imm-summary')).toContainText('overdue');
    await expect(page.locator('main')).toContainText('Pentavalent / DPT');
    await expect(page.getByTestId('imm-source')).toContainText('India UIP');
    await axe(page, 'immunizations screen');
    await app.shot(`t39b-immunizations-${info.project.name}`);
    // the seeded child has no visit today: the sheet says so and Save says why (no write)
    await app.tap(page.getByTestId('give-vaccines'));
    const blocked = page.getByRole('dialog', { name: 'Give vaccines' });
    await expect(blocked.getByText('Vaccines are saved to the current visit. Start a visit, then save.')).toBeVisible();
    await expect(blocked.getByRole('group', { name: 'Due now' })).toBeVisible();
    await axe(page, 'give sheet (no visit)');
    await app.shot(`t39b-give-novisit-${info.project.name}`);
    await expect(blocked.getByTestId('give-save')).toHaveText('Start a visit first');
    await expect(blocked.getByTestId('give-save')).toBeDisabled();
    expect(sent.length).toBe(0);
  });

  test('#6 three vaccines in one Save (patient with a visit today): 3 FHIR Immunization bodies, Clinician performer', async ({ app, page }) => {
    synthetic(TRIAGE);
    const sent = await captureWrites(page);
    await app.goto(`/patient/${TRIAGE.uuid}/immunizations`);
    app.resetTaps();
    await app.tap(page.getByTestId('give-vaccines'));
    const sheet = page.getByRole('dialog', { name: 'Give vaccines' });
    const boxes = sheet.getByRole('checkbox');
    await expect(boxes.first()).toBeVisible();
    for (let i = 0; i < 3; i++) {
      await app.tap(boxes.nth(i));
    }
    await app.tap(sheet.getByRole('button', { name: 'Save 3 vaccines' }));
    await expect.poll(() => sent.filter((s) => /\/fhir2\/R4\/Immunization(\?|$)/.test(s.url)).length, { message: JSON.stringify(sent.map((s) => s.url)) }).toBe(3);
    expect(app.taps).toBe(5); // Give + 3 ticks + Save
    for (const s of sent.filter((x) => /Immunization$/.test(x.url))) {
      const b = s.body as { resourceType: string; performer?: unknown; protocolApplied?: Array<{ doseNumberPositiveInt: number }> };
      expect(b.resourceType).toBe('Immunization');
      expect(b.performer, 'fhir2 needs a Clinician provider').toBeTruthy();
      expect(b.protocolApplied?.[0].doseNumberPositiveInt).toBeGreaterThan(0);
    }
    await expect(sheet.getByRole('alert')).toContainText('3 not saved'); // the answered-500 path keeps them ticked
  });

  test('#2 + #10: per-vital dates on the summary; visits show diagnoses, orders and counts', async ({ app, page }, info) => {
    synthetic(D);
    await captureWrites(page);
    await app.goto(`/patient/${D.uuid}/summary`);
    const vit = page.locator('#amrs-vitals');
    if (await vit.getByText('Mixed dates').count()) {
      await expect(vit.getByTestId('vital-date-older').first()).toBeVisible();
    }
    synthetic(DMHTN);
    await app.goto(`/patient/${DMHTN.uuid}/visits`);
    await expect(page.getByTestId('visit-diagnoses').first()).toBeVisible();
    await expect(page.getByTestId('visit-orders').first()).toContainText('Metformin');
    await expect(page.getByTestId('visit-counts').first()).toContainText(/results?|Vitals/);
    await expect(page.locator('main')).not.toContainText(/^Lab Results$/m);
    await axe(page, 'visits');
    await app.shot(`t39b-visits-${info.project.name}`);
    expect(await noSidewaysScroll(page)).toBe(true);
  });
});
